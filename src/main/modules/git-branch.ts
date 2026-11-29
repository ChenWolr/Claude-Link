// git-branch.ts
// ZCode 风格分支切换器的主进程模块（P4a，01-实现细节.md §4.1(3)）：查分支 / 切分支 / 建分支。
//
// 执行契约（硬性，测试钉住）：全部 git 调用复用 changes-panel 的 runGitRaw——非 shell
// 子进程封装（路径/分支名作独立参数，杜绝 shell 注入）、不闪控制台窗、GIT_TERMINAL_PROMPT=0
// 杜绝凭证交互挂起（加固实现均在 runGitRaw，见 changes-panel.ts）。
// P2-12：读路径用默认超时；写路径（切/建分支）传 30s 超时并对 runGitRaw 调用 try/catch，
// spawn 级失败（git 缺失/超时）结构化为 git-error，拒绝穿透 IPC/WS 泄漏原始路径异常。
// P3-11：GIT_OPTIONAL_LOCKS=0 不再于模块加载时钉入 process.env（全局 env 污染，会波及
// 同进程其他模块的全部 git 子进程），改由 runGitRaw 的 optionalLocksZero 选项按调用注入。
//
// R1（03-实施计划.md §0.2）：对同一仓库路径的 switchGitBranch / createGitBranch 做
// 内存串行排队（Map<repoKey, Promise>），防快速连点或双端并发切分支损坏 .git/index.lock；
// 不同仓库互不阻塞。队列收尾按「仍是队尾才删」自清理，不随仓库数无限泄漏。
//
// Wave 边界（申报）：本模块只负责分支名校验、非 shell 执行与按仓库串行锁；
// IPC 通道接线、preload 暴露、网页版映射与 workingDir 工作区白名单校验全部归 Wave 2 P4b。

import * as fsp from 'node:fs/promises';
import { runGitRaw } from './changes-panel';
import {
  classifyGitCheckoutError,
  parseGitBranchList,
  validateGitBranchName,
} from '../../shared/git-branch';
import type {
  GitBranchListResult,
  GitBranchMutateResult,
} from '../../shared/git-branch';

// P2-12：写路径（切/建分支）专用 git 调用选项——checkout 在大仓上远超读路径默认 3s，30s 封顶；
// optionalLocksZero 沿用原全局加固（P3-11 收窄为按调用注入，见 runGitRaw 实现）。
const WRITE_GIT_OPTS = { timeoutMs: 30_000, optionalLocksZero: true } as const;
// 读路径（rev-parse / symbolic-ref / for-each-ref / show-ref 探测）：保持默认超时，
// 仅按调用注入 optionalLocksZero（原全局钉入的本模块等效范围）。
const READ_GIT_OPTS = { optionalLocksZero: true } as const;
// P2-12：写路径 runGitRaw spawn 级失败（git 缺失/超时）的统一结构化兜底文案。
const GIT_WRITE_FALLBACK_ERROR = '切换/新建分支超时或执行失败，请重试';
// P2-14：锁内核验未命中本地分支时的固定文案（与 classifyGitCheckoutError not-found 同文案）。
const GIT_BRANCH_NOT_FOUND_ERROR = '目标分支不存在，请刷新分支列表';
// R2-P3-2：读路径（查分支）spawn 级失败的统一固定兜底文案——原实现透传 spawn 原始错误
//（含宿主机绝对路径与命令行，属信息泄漏）；失败细节就地丢弃，对外固定中文。
const GIT_LIST_FALLBACK_ERROR = '查询分支超时或执行失败，请重试';

// ── R1 写互斥锁：按仓库路径串行排队 ─────────────────────────────────
const branchWriteLocks = new Map<string, Promise<unknown>>();

/** Windows 路径大小写不敏感：同一仓库的不同大小写写法归一为同一把锁。 */
function repoLockKey(repoRoot: string): string {
  return process.platform === 'win32' ? repoRoot.toLowerCase() : repoRoot;
}

/** 同仓库写操作链式排队：前一个完成（无论成败）才轮到下一个；不同仓库互不阻塞。
 *  队尾自清理：仅当 Map 中仍是自己时删除（后到者已换上新 Promise，不可误删），不引入竞态。
 *  导出供契约测试钉住串行语义（02-测试用例清单.md §4 P4-C2：真实 git 进程在小仓上错峰完成、
 *  不撞 index.lock，无法确定性咬合本锁，故直接断言排队序——移除登记行必红）。 */
export function withBranchWriteLock<T>(repoRoot: string, op: () => Promise<T>): Promise<T> {
  const key = repoLockKey(repoRoot);
  const prev = branchWriteLocks.get(key) ?? Promise.resolve();
  const next = prev.then(op, op); // 前一个失败不阻断后一个（各自向调用方回报成败）
  // 关键（P4-C2 实测红→绿）：必须把 next 登记回 Map，后来者才能链到本次操作之后实现串行；
  // 只 get 不 set 时 Map 恒空，锁退化为并发直跑，git checkout 互踩 index.lock（退出码 128）。
  branchWriteLocks.set(key, next);
  const settle = (): void => {
    if (branchWriteLocks.get(key) === next) branchWriteLocks.delete(key);
  };
  next.then(settle, settle);
  return next;
}

/** 在途写锁计数（按仓库键，含排队中与执行中）：供契约测试断言队列收尾自清理、锁 Map 不随仓库数泄漏。 */
export function pendingBranchWriteLockCount(): number {
  return branchWriteLocks.size;
}

// ── git 子命令结果归一 ──────────────────────────────────────────────
// runGitRaw 只在 spawn 失败（git 缺失/超时）时 reject、其余按退出码 resolve；
// 统一归一成 { stdout, code } 便于分流：code===-1 即 spawn 级失败。R2-P3-2：spawn 失败细节
// 含宿主机绝对路径与命令行（信息泄漏），就地丢弃不透传——对外一律固定中文兜底。
interface GitOutcome {
  stdout: string;
  code: number;
}

function toOutcome(p: Promise<{ stdout: string; code: number }>): Promise<GitOutcome> {
  return p
    .then((r) => ({ stdout: r.stdout, code: r.code }))
    .catch(() => ({ stdout: '', code: -1 }));
}

// ── 仓库探测 ────────────────────────────────────────────────────────

/** 目录有效性：不存在或不是目录 → false（fs.promises.stat 抛错一律视为无效）。 */
async function isUsableDir(dir: string): Promise<boolean> {
  try {
    return (await fsp.stat(dir)).isDirectory();
  } catch {
    return false;
  }
}

// ── 查分支 ──────────────────────────────────────────────────────────

/** 列出 workingDir 的本地分支。目录无效/非仓库/git 缺失一律静默降级（isRepo:false），不抛错。 */
export async function listGitBranches(workingDir: string | null): Promise<GitBranchListResult> {
  const dir = typeof workingDir === 'string' ? workingDir.trim() : '';
  if (!dir) return { ok: true, isRepo: false, reason: 'no-dir' };
  if (!(await isUsableDir(dir))) return { ok: true, isRepo: false, reason: 'no-dir' };

  let root: string;
  try {
    const top = await runGitRaw(dir, ['rev-parse', '--show-toplevel'], READ_GIT_OPTS);
    if (top.code !== 0) return { ok: true, isRepo: false, reason: 'not-a-repo' };
    root = top.stdout.trim();
    if (!root) return { ok: true, isRepo: false, reason: 'not-a-repo' };
  } catch {
    // ENOENT（系统无 git）与其他 spawn 失败（超时）都按 git 不可用静默降级，
    // 语义归并不区分 err.code（fix-r2 M1：原 void isEnoent(err) 死代码删除）。
    return { ok: true, isRepo: false, reason: 'git-unavailable' };
  }

  // 并行取：当前分支（symbolic-ref；失败=detached 或空仓）、短 SHA（空仓为 null）、本地分支表
  const [cur, sha, refs] = await Promise.all([
    toOutcome(runGitRaw(root, ['symbolic-ref', '--quiet', '--short', 'HEAD'], READ_GIT_OPTS)),
    toOutcome(runGitRaw(root, ['rev-parse', '--short', 'HEAD'], READ_GIT_OPTS)),
    toOutcome(runGitRaw(root, ['for-each-ref', '--format=%(HEAD)%00%(refname:short)%00%(upstream:short)', 'refs/heads'], READ_GIT_OPTS)),
  ]);
  if (refs.code === -1) {
    // R2-P3-2：spawn 级失败不透传宿主路径/命令行（原始错误字符串信息泄漏封堵），固定中文兜底
    return { ok: false, error: GIT_LIST_FALLBACK_ERROR };
  }

  const detached = cur.code !== 0 && sha.code === 0;
  // 空仓 unborn：symbolic-ref 成功返回 unborn 分支名；若 symbolic-ref 失败且无提交，兜底 'main'
  const currentBranch = cur.code === 0
    ? (cur.stdout.trim() || 'main')
    : (detached ? null : 'main');
  const headShortSha = sha.code === 0 ? (sha.stdout.trim() || null) : null;
  const branches = parseGitBranchList(refs.stdout);
  return { ok: true, isRepo: true, root, currentBranch, detached, headShortSha, branches };
}

// ── 切分支 / 建分支 ─────────────────────────────────────────────────

/** 变更操作的前置校验共享段：名字合法 + 仓库有效。失败返回结构化错误，成功返回仓库根与归一名。 */
async function prepareMutate(
  workingDir: string,
  branchName: string,
  verb: string,
): Promise<{ error?: GitBranchMutateResult; root?: string; normalized?: string }> {
  const v = validateGitBranchName(branchName);
  if (!v.valid) return { error: { ok: false, code: 'invalid-name', error: v.error } };
  const root = await resolveRepoRoot(workingDir);
  if (root === 'GIT_UNAVAILABLE') {
    return { error: { ok: false, code: 'git-error', error: `未检测到 git，无法${verb}` } };
  }
  if (!root) {
    return { error: { ok: false, code: 'not-a-repo', error: '当前工作目录不是 Git 仓库，无法执行分支操作' } };
  }
  return { root, normalized: v.normalized };
}

/** 解析并校验可写仓库根：无效目录/非仓库 → null；git 不可用 → 'GIT_UNAVAILABLE'；否则返回根路径。 */
async function resolveRepoRoot(workingDir: string): Promise<string | null | 'GIT_UNAVAILABLE'> {
  const dir = typeof workingDir === 'string' ? workingDir.trim() : '';
  if (!dir || !(await isUsableDir(dir))) return null;
  try {
    const r = await runGitRaw(dir, ['rev-parse', '--show-toplevel'], READ_GIT_OPTS);
    if (r.code !== 0) return null; // 非 git 仓库（静默降级，不报错）
    const root = r.stdout.trim();
    return root || null;
  } catch {
    return 'GIT_UNAVAILABLE'; // spawn 失败（git 缺失/超时）：git 不可用
  }
}

/** 切换到既有本地分支。名字前置校验（拒 option 注入/HEAD/全限定 ref）；同仓写操作串行排队；
 *  锁内先 show-ref 核验本地分支存在（P2-14：杜绝 tag/HEAD/远端名 checkout 游离却误报成功）。 */
export async function switchGitBranch(workingDir: string, branchName: string): Promise<GitBranchMutateResult> {
  const pre = await prepareMutate(workingDir, branchName, '切换分支');
  if (pre.error) return pre.error;
  const normalized = pre.normalized as string;
  const root = pre.root as string;
  return withBranchWriteLock(root, async (): Promise<GitBranchMutateResult> => {
    try {
      // P2-14：锁内核验 refs/heads/<normalized> 存在（--quiet 仅看退出码）。tag/裸 HEAD/
      // origin/* 等非本地分支名在此拦截，不再 `git checkout <name> --` 静默游离。
      const refCheck = await runGitRaw(root, ['show-ref', '--verify', '--quiet', `refs/heads/${normalized}`], WRITE_GIT_OPTS);
      if (refCheck.code !== 0) return { ok: false, code: 'not-found', error: GIT_BRANCH_NOT_FOUND_ERROR };
      // normalized 已拒前导 '-'（杜绝 option 注入）；尾随 '--' 让 git 把其后视为 pathspec 边界
      const res = await runGitRaw(root, ['checkout', normalized, '--'], WRITE_GIT_OPTS);
      if (res.code === 0) return { ok: true, branch: normalized };
      const { code, message } = classifyGitCheckoutError(res.stderr ?? '', `切换分支失败（git 退出码 ${res.code}）`);
      return { ok: false, code, error: message };
    } catch {
      // P2-12：spawn 级失败（git 缺失/30s 超时）不穿透 IPC/WS，结构化兜底
      return { ok: false, code: 'git-error', error: GIT_WRITE_FALLBACK_ERROR };
    }
  });
}

/** 新建并切换到本地分支（git checkout -b）。名字前置校验；同仓写操作串行排队。 */
export async function createGitBranch(workingDir: string, branchName: string): Promise<GitBranchMutateResult> {
  const pre = await prepareMutate(workingDir, branchName, '新建分支');
  if (pre.error) return pre.error;
  const normalized = pre.normalized as string;
  const root = pre.root as string;
  return withBranchWriteLock(root, async (): Promise<GitBranchMutateResult> => {
    try {
      const res = await runGitRaw(root, ['checkout', '-b', normalized], WRITE_GIT_OPTS);
      if (res.code === 0) return { ok: true, branch: normalized };
      const { code, message } = classifyGitCheckoutError(res.stderr ?? '', `新建分支失败（git 退出码 ${res.code}）`);
      return { ok: false, code, error: message };
    } catch {
      // P2-12：spawn 级失败（git 缺失/30s 超时）不穿透 IPC/WS，结构化兜底
      return { ok: false, code: 'git-error', error: GIT_WRITE_FALLBACK_ERROR };
    }
  });
}
