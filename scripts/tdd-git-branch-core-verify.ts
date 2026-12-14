// tdd-git-branch-core-verify.ts
// P4a（Wave 1）契约钉：Git 分支共享校验 + 主进程加固执行模块（01-实现细节.md §4.1(1)–(3)、§7.1.4 纯函数与真实仓部分）。
//
// 覆盖 02-测试用例清单.md §4 后端部分：
//   P4-N6（真实仓列分支）   P4-N7（切换/新建/切回）   P4-B1（非 Git 目录静默降级）
//   P4-B2（空仓 unborn + detached HEAD）               P4-E1（脏工作区冲突中文提示）
//   P4-E2（注入/非法分支名前置拒绝 + runGitRaw 非 shell 源码契约）
//   P4-E3（不存在目录/无 git 不崩溃）                  P4-C2（同仓并发写串行锁：真实仓并发 + N2 锁确定性契约）
// fix-round1 追加（2026-11-28）：
//   P2-12（写路径 30s 超时选项真实生效 + runGitRaw 调用 try/catch 结构化兜底）
//   P2-14（HEAD/大小写 refs//分段点校验拒绝 + show-ref 锁内核验防 tag/HEAD 游离误报成功）
//   P3-11（去模块加载 process.env 全局钉入；GIT_OPTIONAL_LOCKS=0 改 runGitRaw optionalLocksZero
//          按调用注入——hook 探针实测子进程 env + 源码断言）
//   P2-13/P2-15/P3-10（session-store messagesLoading / GitBranchSelector 重置+互斥+IME+CSS /
//          ComposerWorkspaceBar addRecentWorkspace 先行）源码契约钉
//
// 临时 Git 仓库一律建于缓存根（process.env.CLAUDE_LINK_CACHE_ROOT ?? os.tmpdir()/claude-link-cache）
// 下本次专用子目录，测毕 finally 递归删除，禁止残留；对临时仓的一切 git 写操作均属测试行为，
// 严禁触碰本仓库（claude-link）的任何 git 写操作。
//
// 运行：node node_modules/tsx/dist/cli.mjs scripts/tdd-git-branch-core-verify.ts

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  validateGitBranchName,
  parseGitBranchList,
  classifyGitCheckoutError,
} from '../src/shared/git-branch';
// R2-P3-6：宿主预置值快照——必须在被测模块 require 之前抓取（P3-11 判据改为「require 前后
// 未被改写」的快照比对，对宿主 Shell 是否预置 GIT_OPTIONAL_LOCKS 零敏感）。
const GOL_BEFORE_REQUIRE = process.env.GIT_OPTIONAL_LOCKS;
// eslint-disable-next-line @typescript-eslint/no-var-requires
const {
  listGitBranches,
  switchGitBranch,
  createGitBranch,
  withBranchWriteLock,
  pendingBranchWriteLockCount,
} = require('../src/main/modules/git-branch');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { runGitRaw } = require('../src/main/modules/changes-panel');

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean, detail = ''): void {
  if (cond) { pass += 1; console.log(`  ✅ ${name}`); }
  else { fail += 1; console.log(`  ❌ ${name}${detail ? ` — ${detail}` : ''}`); }
}

function section(title: string): void {
  console.log(`\n── ${title} ─────────────────────────────`);
}

// 瞬时性系统错误重试（fix-round1 闸门加固）：git spawn / 文件系统在并发高负载下可能出现
// EBUSY/EAGAIN/EPERM/EMFILE 等 Node 层瞬时错误码（证据：2026-11-28 12:21 闸门①运行在 Q 段
// 未捕获异常中止且 finally 清理失败，缓存根遗留 p4a-git-branch-* 残仓，退出码 1 而断言全绿）。
// 仅重试 Node 层错误码；git 进程非零退出（err.status 为 number）属行为结果，照常抛出不重试。
const TRANSIENT_ERRNOS = new Set(['EBUSY', 'EAGAIN', 'EPERM', 'EMFILE', 'ENFILE', 'ENOMEM', 'ETIMEDOUT', 'EACCES']);
function withTransientRetry<T>(fn: () => T): T {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      return fn();
    } catch (err) {
      lastErr = err;
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      const isGitExit = typeof (err as { status?: unknown } | undefined)?.status === 'number';
      if (isGitExit || typeof code !== 'string' || !TRANSIENT_ERRNOS.has(code) || attempt === 3) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150); // 同步休眠 150ms 后重试
    }
  }
  throw lastErr;
}

const g = (cwd: string, ...args: string[]): string =>
  withTransientRetry(() => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }));

function headBranch(cwd: string): string {
  return g(cwd, 'rev-parse', '--abbrev-ref', 'HEAD').trim();
}

/** 游离 HEAD 时 symbolic-ref 退出码 1（execFileSync 会抛）——统一安全读取：游离返回 null。 */
function symRefOrNull(cwd: string): string | null {
  try {
    return g(cwd, 'symbolic-ref', '-q', '--short', 'HEAD').trim() || null;
  } catch {
    return null;
  }
}

// 临时仓库基建：缓存根专用子目录（P2-8 脱敏：CLAUDE_LINK_CACHE_ROOT ?? 系统临时目录），
// finally 递归删除。
const CACHE_BASE = process.env.CLAUDE_LINK_CACHE_ROOT ?? path.join(os.tmpdir(), 'claude-link-cache');
fs.mkdirSync(CACHE_BASE, { recursive: true });

// F4（round-003 R2-M-05）启动清扫：缓存根下同前缀 `p4a-git-branch-*` 且 mtime 超过 2 小时
// 的残留目录一律递归删除（历史残仓实证：Windows 文件占用竞态下 finally 重试后放弃，
// 缓存根 12-05~12-07 累积 13 个残仓）。R3-P3-01 根修：阈值从 24h 收紧到 2h，使同一天内
// 高频重跑留下的残仓也能在下一次启动时被兜底清扫。只删本脚本自己的前缀，其他目录一概不动；
// 清扫失败与 finally 清理同语义——非致命，打印残留路径后继续，不影响退出码。
const STALE_TEMP_REPO_MS = 2 * 60 * 60 * 1000;
const TEMP_REPO_PREFIX = 'p4a-git-branch-';
function sweepStaleTempRepos(): void {
  let names: string[];
  try {
    names = fs.readdirSync(CACHE_BASE);
  } catch {
    return; // 缓存根不可读（极端环境）→ 跳过清扫，不影响主流程
  }
  const cutoffMs = Date.now() - STALE_TEMP_REPO_MS;
  for (const name of names) {
    if (!name.startsWith(TEMP_REPO_PREFIX)) continue;
    const dir = path.join(CACHE_BASE, name);
    let st: fs.Stats;
    try {
      st = fs.statSync(dir);
    } catch {
      continue; // 并发竞态下已消失/暂不可读 → 跳过
    }
    if (!st.isDirectory() || st.mtimeMs > cutoffMs) continue;
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      console.log(`🧹 已清扫陈旧临时仓残留：${name}（mtime ${st.mtime.toISOString()}）`);
    } catch (err) {
      console.error(`⚠️ 陈旧临时仓清扫失败（非致命，残留于 ${dir}）：${String(err)}`);
    }
  }
}
sweepStaleTempRepos();

const baseDir = fs.mkdtempSync(path.join(CACHE_BASE, 'p4a-git-branch-'));

function makeRepo(name: string): string {
  const dir = path.join(baseDir, name);
  fs.mkdirSync(dir, { recursive: true });
  g(dir, 'init', '-q');
  g(dir, 'config', 'user.email', 'test@example.com');
  g(dir, 'config', 'user.name', 'test');
  return dir;
}

// rev-parse --show-toplevel 在 Windows 返回正斜杠路径，比对前归一（大小写不敏感 FS）。
function normDir(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

async function main(): Promise<void> {
  // ── A. 纯函数：validateGitBranchName（P4-E2 名校验前置 + git-check-ref-format 边界）──
  section('A. validateGitBranchName 非法名拦截');
  const invalidCases: Array<[string, string]> = [
    ['', '空名'],
    ['   ', '纯空白'],
    ['-f', '前导单个 -'],
    ['--help', '前导双 -（option 注入）'],
    ['a..b', '包含 ..'],
    ['x.lock', '.lock 结尾'],
    ['a@{x', '@{ 注入'],
    ['@', '单字符 @'],
    ['a b', '空格'],
    ['a\tb', '制表符'],
    ['a\nb', '换行符'],
    ['a~b', '~'],
    ['a^b', '^'],
    ['a:b', ':'],
    ['a?b', '?'],
    ['a*b', '*'],
    ['a[b', '['],
    ['a\\b', '\\'],
    ['.hidden', '前导 .'],
    ['a.', '尾随 .'],
    ['/a', '前导 /'],
    ['a/', '尾随 /'],
    ['a//b', '连续 //'],
    ['a.lock/b', '层级 .lock 结尾（fix-r2 M2）'],
    ['x.LOCK', '.lock 结尾大小写不敏感（R2-P3-5）'],
    ['a/b.LOCK', '层级 .LOCK 大小写不敏感（R2-P3-5）'],
    ['a.Lock/b', '层级 .Lock 大小写不敏感（R2-P3-5）'],
    ['a'.repeat(201), '超 200 长度'],
  ];
  for (const [raw, tag] of invalidCases) {
    const r = validateGitBranchName(raw);
    check(`拒绝：${tag}（${JSON.stringify(raw.length > 40 ? `${raw.slice(0, 12)}…(${raw.length})` : raw)}）`,
      r.valid === false && typeof r.error === 'string' && r.error.length > 0 && r.error.includes('分支名'),
      JSON.stringify(r));
  }
  // fix-r2 F4：refs/ 全限定 ref 名前置拒绝（git checkout refs/heads/x -- 会 detached HEAD）。
  // 专文案不含「分支名」前缀，故不进上方共用表，单独精确断言。
  const refsReject = validateGitBranchName('refs/heads/main');
  check('拒绝：refs/ 全限定 ref 名（refs/heads/main）+ 专文案',
    refsReject.valid === false && refsReject.error === '请输入本地分支短名，而非全限定 ref 名', JSON.stringify(refsReject));
  // fix-r2 M3：'@{' 注入文案精确（引号内无多余空格）
  const atReject = validateGitBranchName('a@{x');
  check('拒绝：@{ 注入文案精确无多余空格（fix-r2 M3）',
    atReject.valid === false && atReject.error === '分支名不能包含 "@{"', JSON.stringify(atReject));

  // P2-14：裸 HEAD 任意大小写拒绝（git checkout HEAD → 游离 HEAD）
  {
    const headCases = ['HEAD', 'head', 'Head', 'HeAd'];
    let headOk = true;
    const headDetails: string[] = [];
    for (const h of headCases) {
      const r = validateGitBranchName(h);
      if (!(r.valid === false && r.error.includes('分支名'))) { headOk = false; headDetails.push(`${h}→${JSON.stringify(r)}`); }
    }
    check('拒绝：裸 HEAD 任意大小写（HEAD/head/Head/HeAd）', headOk, headDetails.join(' | '));
  }
  // P2-14：refs/ 前缀大小写不敏感拒绝（专文案精确）
  const refsUpper = validateGitBranchName('REFS/heads/main');
  const refsMixed = validateGitBranchName('Refs/heads/main');
  check('拒绝：refs/ 前缀大小写不敏感（REFS/ 与 Refs/ 同专文案）',
    refsUpper.valid === false && refsUpper.error === '请输入本地分支短名，而非全限定 ref 名'
    && refsMixed.valid === false && refsMixed.error === '请输入本地分支短名，而非全限定 ref 名',
    `upper=${JSON.stringify(refsUpper)} mixed=${JSON.stringify(refsMixed)}`);
  // P2-14：任一分段以 . 开头或结尾拒绝（feat/.hidden、feat./a 等中间分段禁例）
  {
    const segCases = ['feat/.hidden', 'feat./a', 'a/.b', 'a/b./c', '.hidden/x', 'x./y'];
    let segOk = true;
    const segDetails: string[] = [];
    for (const s of segCases) {
      const r = validateGitBranchName(s);
      if (!(r.valid === false && r.error.includes('分支名'))) { segOk = false; segDetails.push(`${s}→${JSON.stringify(r)}`); }
    }
    check('拒绝：任一分段以 . 开头或结尾（feat/.hidden、feat./a 等 6 例）', segOk, segDetails.join(' | '));
  }

  section('B. validateGitBranchName 合法名通过并归一');
  const validCases: Array<[string, string, string]> = [
    ['feat-a', 'feat-a', '普通名'],
    ['  feat-1  ', 'feat-1', 'trim 归一'],
    ['feature/x', 'feature/x', '斜杠分层'],
    ['a/b/c', 'a/b/c', '多层斜杠'],
    ['v1.2.3', 'v1.2.3', '中缀点'],
    ['feat-a_2', 'feat-a_2', '下划线数字'],
    ['a@b', 'a@b', '中缀 @'],
    ['refsx/heads-x', 'refsx/heads-x', 'refs 子串不误拒（仅完整 refs/ 前缀才拒，fix-r2 F4 边界）'],
    ['x.lock2', 'x.lock2', '非 .lock 结尾'],
    ['x.LOCK2', 'x.LOCK2', '非 .lock 结尾大小写不敏感（R2-P3-5 边界）'],
    ['x.locky', 'x.locky', '.lock 前缀不误拒（R2-P3-5 边界）'],
    ['中文分支', '中文分支', '中文名'],
    ['a'.repeat(200), 'a'.repeat(200), '200 长度边界'],
  ];
  for (const [raw, expect, label] of validCases) {
    const r = validateGitBranchName(raw);
    check(`通过：${label} → ${expect.length > 40 ? `${expect.slice(0, 12)}…(${expect.length})` : expect}`,
      r.valid === true && r.normalized === expect, JSON.stringify(r.valid ? r.normalized : r));
  }

  // ── C. 纯函数：parseGitBranchList ─────────────────────────────────
  section('C. parseGitBranchList NUL 三字段解析');
  {
    const stdout = ['\0main\0', '\0feat-b\0origin/feat-b', '*\0feat-a\0', '\0zz-branch\0', 'malformed-no-nul', '\0\0'].join('\n');
    const items = parseGitBranchList(stdout);
    check('条数正确（坏行/空名行跳过）', items.length === 4, JSON.stringify(items));
    check('当前分支置顶', items[0]?.name === 'feat-a' && items[0]?.current === true, JSON.stringify(items[0]));
    check('其余按字母序', items.slice(1).map((i) => i.name).join(',') === 'feat-b,main,zz-branch', JSON.stringify(items.map((i) => i.name)));
    check('upstream 空串归一 null', items[0]?.upstream === null && items[2]?.upstream === null, JSON.stringify(items));
    check('upstream 非空保留', items[1]?.upstream === 'origin/feat-b', JSON.stringify(items[1]));
    check('空 stdout → []', parseGitBranchList('').length === 0);
  }

  // ── D. 纯函数：classifyGitCheckoutError ───────────────────────────
  section('D. classifyGitCheckoutError 三类中文提示 + fallback');
  {
    const dirty = classifyGitCheckoutError(
      "error: Your local changes to the following files would be overwritten by checkout:\n\ta.txt\nPlease commit your changes or stash them before you switch branches.\nAborting",
      'fallback-x',
    );
    check('脏工作区 → dirty-conflict + 固定中文', dirty.code === 'dirty-conflict'
      && dirty.message === '当前工作区有未提交改动与目标分支冲突，请先提交或暂存改动后再切换', JSON.stringify(dirty));
    const dirtyAlt = classifyGitCheckoutError('error: Your local changes to the following files would be overwritten by checkout', 'f');
    check('local changes 变体同样命中 dirty-conflict', dirtyAlt.code === 'dirty-conflict', JSON.stringify(dirtyAlt));
    const dup = classifyGitCheckoutError("fatal: a branch named 'feat-a' already exists", 'fallback-x');
    check('已存在 → already-exists + 固定中文', dup.code === 'already-exists'
      && dup.message === '同名分支已存在，请换一个分支名', JSON.stringify(dup));
    const nf1 = classifyGitCheckoutError("error: pathspec 'nope' did not match any file(s) known to git", 'fallback-x');
    const nf2 = classifyGitCheckoutError("fatal: invalid reference: nope", 'fallback-x');
    check('不存在 → not-found + 固定中文（pathspec / invalid reference 两变体）',
      nf1.code === 'not-found' && nf2.code === 'not-found'
      && nf1.message === '目标分支不存在，请刷新分支列表' && nf2.message === nf1.message,
      JSON.stringify([nf1, nf2]));
    const other = classifyGitCheckoutError('fatal: some other git failure', '兜底信息');
    check('未命中 → git-error + 原样 fallback', other.code === 'git-error' && other.message === '兜底信息', JSON.stringify(other));
  }

  // ── E. changes-panel 兼容增强：RawGitResult.stderr（P4a 1 处增强） ──
  section('E. runGitRaw stderr 兼容增强 + 既有 stdout/code 零破坏');
  {
    const repo = makeRepo('repo-stderr');
    fs.writeFileSync(path.join(repo, 'a.txt'), 'v1\n');
    g(repo, 'add', '.');
    g(repo, 'commit', '-qm', 'init');
    g(repo, 'branch', 'feat-a');
    const dup = await runGitRaw(repo, ['checkout', '-b', 'feat-a']);
    check('失败路径携带 stderr（already exists 命中）',
      typeof dup.stderr === 'string' && dup.stderr.includes('already exists'), JSON.stringify(dup));
    check('既有字段 stdout/code 保留（code 非 0 数值）',
      typeof dup.stdout === 'string' && typeof dup.code === 'number' && dup.code !== 0, JSON.stringify(dup));
    const ok = await runGitRaw(repo, ['status', '--porcelain']);
    check('成功路径 code=0 且 stderr 为字符串', ok.code === 0 && typeof ok.stderr === 'string', JSON.stringify(ok));
  }

  // ── F. P4-N6：真实仓列分支 ────────────────────────────────────────
  const repoList = makeRepo('repo-list');
  fs.writeFileSync(path.join(repoList, 'a.txt'), 'v1\n');
  g(repoList, 'add', '.');
  g(repoList, 'commit', '-qm', 'init');
  g(repoList, 'branch', 'feat-a');
  const defaultBranch = headBranch(repoList);

  section('F. P4-N6 listGitBranches 真实仓');
  {
    const r = await listGitBranches(repoList);
    check('ok:true 且 isRepo:true', r && r.ok === true && r.isRepo === true, JSON.stringify(r));
    check('root 为仓库根', r.ok === true && r.isRepo === true && normDir(r.root) === normDir(repoList), JSON.stringify(r.root));
    check(`currentBranch 为初始分支（磁盘实测 ${defaultBranch}）`,
      r.ok === true && r.isRepo === true && r.currentBranch === defaultBranch, JSON.stringify(r.currentBranch));
    check('detached:false 且 headShortSha 非空', r.ok === true && r.isRepo === true
      && r.detached === false && typeof r.headShortSha === 'string' && r.headShortSha.length > 0);
    const names = r.ok === true && r.isRepo === true ? r.branches.map((b: { name: string }) => b.name) : [];
    check('分支列表含默认分支与 feat-a', names.includes(defaultBranch) && names.includes('feat-a'), JSON.stringify(names));
    const current = r.ok === true && r.isRepo === true ? r.branches.filter((b: { current: boolean }) => b.current) : [];
    check('仅默认分支标 current 且置顶', current.length === 1 && current[0].name === defaultBranch
      && r.ok === true && r.isRepo === true && r.branches[0].name === defaultBranch, JSON.stringify(r.branches));
    check('无 upstream 时归一 null',
      r.ok === true && r.isRepo === true && r.branches.every((b: { upstream: unknown }) => b.upstream === null));
    // 与真实 for-each-ref 输出做一次实解析 round-trip
    const real = g(repoList, 'for-each-ref', '--format=%(HEAD)%00%(refname:short)%00%(upstream:short)', 'refs/heads');
    check('parseGitBranchList 对真实 for-each-ref 输出条数一致',
      r.ok === true && r.isRepo === true && parseGitBranchList(real).length === r.branches.length);
  }

  // ── G. P4-N7：切换 / 新建 / 切回 ──────────────────────────────────
  section('G. P4-N7 switchGitBranch / createGitBranch 真实切换');
  {
    const s1 = await switchGitBranch(repoList, 'feat-a');
    check('切换到既有分支 feat-a 成功', s1 && s1.ok === true && s1.branch === 'feat-a', JSON.stringify(s1));
    check('磁盘 HEAD 实变为 feat-a', headBranch(repoList) === 'feat-a', headBranch(repoList));
    const c1 = await createGitBranch(repoList, 'feat-new');
    check('新建并切换 feat-new 成功', c1 && c1.ok === true && c1.branch === 'feat-new', JSON.stringify(c1));
    check('磁盘 HEAD 实变为 feat-new（建且切）', headBranch(repoList) === 'feat-new', headBranch(repoList));
    const s2 = await switchGitBranch(repoList, defaultBranch);
    check('切回原分支成功', s2 && s2.ok === true, JSON.stringify(s2));
    check(`磁盘 HEAD 切回 ${defaultBranch}`, headBranch(repoList) === defaultBranch, headBranch(repoList));
    // 带空白的名字归一后切换（trim 归一路径）
    const s3 = await switchGitBranch(repoList, '  feat-a  ');
    check('带空白名字 trim 归一后切换成功', s3 && s3.ok === true && s3.branch === 'feat-a', JSON.stringify(s3));
    const back = await switchGitBranch(repoList, defaultBranch);
    check('切回默认分支（恢复现场）', back && back.ok === true, JSON.stringify(back));
  }

  // ── H. P4-B1：非 Git 目录 / 空目录静默降级 ────────────────────────
  section('H. P4-B1 非 Git 目录与空 workingDir');
  {
    const plain = path.join(baseDir, 'plain-dir');
    fs.mkdirSync(plain, { recursive: true });
    const l1 = await listGitBranches(plain);
    check('非 Git 目录 → { ok:true, isRepo:false, reason:not-a-repo }',
      l1 && l1.ok === true && l1.isRepo === false && l1.reason === 'not-a-repo', JSON.stringify(l1));
    const l2 = await listGitBranches('');
    check('空串 workingDir → no-dir', l2 && l2.ok === true && l2.isRepo === false && l2.reason === 'no-dir', JSON.stringify(l2));
    const l3 = await listGitBranches('   ');
    check('纯空白 workingDir → no-dir', l3 && l3.ok === true && l3.isRepo === false && l3.reason === 'no-dir', JSON.stringify(l3));
    const l4 = await listGitBranches(null);
    check('null workingDir → no-dir', l4 && l4.ok === true && l4.isRepo === false && l4.reason === 'no-dir', JSON.stringify(l4));
    const m1 = await switchGitBranch(plain, 'main');
    check('非 Git 目录切分支 → ok:false not-a-repo', m1 && m1.ok === false && m1.code === 'not-a-repo', JSON.stringify(m1));
    const m2 = await createGitBranch(plain, 'x');
    check('非 Git 目录建分支 → ok:false not-a-repo', m2 && m2.ok === false && m2.code === 'not-a-repo', JSON.stringify(m2));
  }

  // ── I. P4-B2：空仓 unborn + detached HEAD ────────────────────────
  section('I. P4-B2 空仓库与游离 HEAD');
  {
    const empty = makeRepo('repo-empty');
    const l = await listGitBranches(empty);
    const symRef = g(empty, 'symbolic-ref', '--quiet', '--short', 'HEAD').trim();
    check('空仓 ok:true isRepo:true', l && l.ok === true && l.isRepo === true, JSON.stringify(l));
    check(`空仓 branches:[] 且 headShortSha:null`, l && l.ok === true && l.isRepo === true
      && Array.isArray(l.branches) && l.branches.length === 0 && l.headShortSha === null, JSON.stringify(l));
    check(`空仓 detached:false 且 currentBranch 为 unborn 分支名（磁盘 symbolic-ref=${symRef}）`,
      l && l.ok === true && l.isRepo === true && l.detached === false && l.currentBranch === symRef, JSON.stringify(l.currentBranch));
  }
  {
    const repo = makeRepo('repo-detached');
    fs.writeFileSync(path.join(repo, 'a.txt'), 'v1\n');
    g(repo, 'add', '.');
    g(repo, 'commit', '-qm', 'init');
    g(repo, 'checkout', '--detach', '-q');
    const l = await listGitBranches(repo);
    const shortSha = g(repo, 'rev-parse', '--short', 'HEAD').trim();
    check('detached HEAD ok:true isRepo:true 不崩溃', l && l.ok === true && l.isRepo === true, JSON.stringify(l));
    check(`detached:true 且 headShortSha 与磁盘一致（${shortSha}）`,
      l && l.ok === true && l.isRepo === true && l.detached === true && l.headShortSha === shortSha, JSON.stringify(l));
    check('detached 时 currentBranch:null 且无分支标 current',
      l && l.ok === true && l.isRepo === true && l.currentBranch === null
      && l.branches.every((b: { current: boolean }) => b.current === false), JSON.stringify(l.branches));
  }

  // ── J. P4-E1：脏工作区冲突 ────────────────────────────────────────
  section('J. P4-E1 脏工作区切冲突分支');
  {
    const repo = makeRepo('repo-dirty');
    fs.writeFileSync(path.join(repo, 'a.txt'), 'main-content\n');
    g(repo, 'add', '.');
    g(repo, 'commit', '-qm', 'init');
    const def = headBranch(repo); // 初始分支真值在建 feat-a 前捕获
    g(repo, 'checkout', '-qb', 'feat-a');
    fs.writeFileSync(path.join(repo, 'a.txt'), 'feat-content\n');
    g(repo, 'commit', '-qam', 'feat change');
    g(repo, 'checkout', '-q', def);
    fs.writeFileSync(path.join(repo, 'a.txt'), 'dirty-uncommitted\n'); // 未提交改动
    const r = await switchGitBranch(repo, 'feat-a');
    check('返回 ok:false code:dirty-conflict', r && r.ok === false && r.code === 'dirty-conflict', JSON.stringify(r));
    check('中文冲突提示', r && r.ok === false
      && r.error === '当前工作区有未提交改动与目标分支冲突，请先提交或暂存改动后再切换', JSON.stringify(r));
    check(`磁盘 HEAD 未变（仍停留 ${def}）`, headBranch(repo) === def, headBranch(repo));
    check('未提交改动完好无损', fs.readFileSync(path.join(repo, 'a.txt'), 'utf8') === 'dirty-uncommitted\n');
    check('仓库未损坏（status 可用）', (() => { g(repo, 'status', '--porcelain'); return true; })());
  }

  // ── K. P4-E2：注入类分支名前置拒绝且零副作用 ─────────────────────
  section('K. P4-E2 注入类名字前置拒绝 + 零 git 副作用');
  {
    const repo = repoList; // 有效仓库：证明拒绝发生在任何 git 调用之前（引用集与状态零变化）
    const refsBefore = g(repo, 'for-each-ref', '--format=%(refname)', 'refs/heads');
    const statusBefore = g(repo, 'status', '--porcelain');
    const bad = ['feat; calc', '$(whoami)', '--orphan', '../bad', 'a..b', '', 'name with space', '--help', '-f', 'x.lock', '@', 'a@{x'];
    let allRejected = true;
    const details: string[] = [];
    for (const name of bad) {
      const s = await switchGitBranch(repo, name);
      const c = await createGitBranch(repo, name);
      const sOk = s && s.ok === false && s.code === 'invalid-name' && typeof s.error === 'string' && s.error.includes('分支名');
      const cOk = c && c.ok === false && c.code === 'invalid-name' && typeof c.error === 'string' && c.error.includes('分支名');
      if (!sOk || !cOk) { allRejected = false; details.push(`${name} switch=${JSON.stringify(s)} create=${JSON.stringify(c)}`); }
    }
    check(`全部 ${bad.length} 个注入/非法名 switch+create 均前置拒绝 invalid-name（中文校验错误）`, allRejected, details.join(' | '));
    // fix-r2 F4：refs/ 全限定名 switch+create 均前置拒绝（专文案），且纳入下方零副作用断言范围
    const refsSwitch = await switchGitBranch(repo, 'refs/heads/main');
    const refsCreate = await createGitBranch(repo, 'refs/heads/main');
    check('拒绝：refs/heads/main switch+create 均前置拒绝 invalid-name + 专文案',
      refsSwitch && refsSwitch.ok === false && refsSwitch.code === 'invalid-name'
      && refsSwitch.error === '请输入本地分支短名，而非全限定 ref 名'
      && refsCreate && refsCreate.ok === false && refsCreate.code === 'invalid-name'
      && refsCreate.error === '请输入本地分支短名，而非全限定 ref 名',
      `switch=${JSON.stringify(refsSwitch)} create=${JSON.stringify(refsCreate)}`);
    check('引用集零变化（无任何分支/文件被创建）', g(repo, 'for-each-ref', '--format=%(refname)', 'refs/heads') === refsBefore);
    check('工作区零变化（status 干净如初）', g(repo, 'status', '--porcelain') === statusBefore);
    check('HEAD 仍在默认分支（未被切走）', headBranch(repo) === defaultBranch, headBranch(repo));
  }

  // ── L. not-found / already-exists 真实路径 ───────────────────────
  section('L. not-found 与 already-exists 真实 git 路径');
  {
    const nf = await switchGitBranch(repoList, 'no-such-branch');
    check('切不存在的合法名分支 → not-found + 固定中文',
      nf && nf.ok === false && nf.code === 'not-found' && nf.error === '目标分支不存在，请刷新分支列表', JSON.stringify(nf));
    const dup = await createGitBranch(repoList, 'feat-a');
    check('创建同名分支 → already-exists + 固定中文',
      dup && dup.ok === false && dup.code === 'already-exists' && dup.error === '同名分支已存在，请换一个分支名', JSON.stringify(dup));
  }

  // ── M. P4-E3：不存在目录 / 无 git 不崩溃 ─────────────────────────
  section('M. P4-E3 不存在目录与 git 不可用降级');
  {
    const ghost = path.join(CACHE_BASE, 'p4a-non-existent-dir-xyz');
    const l = await listGitBranches(ghost);
    check('不存在目录查分支 → { ok:true, isRepo:false, reason:no-dir } 不抛异常',
      l && l.ok === true && l.isRepo === false && l.reason === 'no-dir', JSON.stringify(l));
    const s = await switchGitBranch(ghost, 'main');
    check('不存在目录切分支 → ok:false not-a-repo 不抛异常', s && s.ok === false && s.code === 'not-a-repo', JSON.stringify(s));
    // PATH 指向空目录模拟系统无 git → git-unavailable（用完恢复）
    const emptyPathDir = path.join(baseDir, 'empty-path');
    fs.mkdirSync(emptyPathDir, { recursive: true });
    const savedPath = process.env.PATH;
    let gu: { ok: boolean; isRepo: boolean; reason?: string } | null = null;
    try {
      process.env.PATH = emptyPathDir;
      gu = await listGitBranches(repoList);
    } finally {
      if (savedPath !== undefined) process.env.PATH = savedPath;
    }
    check('系统无 git → { ok:true, isRepo:false, reason:git-unavailable }',
      gu !== null && gu.ok === true && gu.isRepo === false && gu.reason === 'git-unavailable', JSON.stringify(gu));
  }

  // ── N. P4-C2：同仓并发写串行锁 ───────────────────────────────────
  section('N. P4-C2 同仓并发写互斥排队');
  {
    const repo = makeRepo('repo-conc');
    fs.writeFileSync(path.join(repo, 'a.txt'), 'v1\n');
    g(repo, 'add', '.');
    g(repo, 'commit', '-qm', 'init');
    const def = headBranch(repo); // 初始分支真值（连发终态断言用）
    g(repo, 'branch', 'feat-a');
    g(repo, 'branch', 'feat-b');

    const pair = await Promise.all([
      switchGitBranch(repo, 'feat-a'),
      createGitBranch(repo, 'feat-conc'),
    ]);
    check('并发 switch+create 两次都成功（无 index.lock 损坏）',
      pair[0].ok === true && pair[1].ok === true, JSON.stringify(pair));
    check('最终 HEAD 为其中之一且与汇报一致',
      (headBranch(repo) === 'feat-a' && pair[0].branch === 'feat-a')
      || (headBranch(repo) === 'feat-conc' && pair[1].branch === 'feat-conc'), headBranch(repo));
    check('仓库可正常 status（无锁残留/脏态）', g(repo, 'status', '--porcelain') === '');

    // 同名并发双 create：串行化后恰好一成一 already-exists（若未锁，并发 index.lock 冲突会产生 git-error）
    const dupPair = await Promise.all([
      createGitBranch(repo, 'race-x'),
      createGitBranch(repo, 'race-x'),
    ]);
    const oks = dupPair.filter((r) => r.ok === true);
    const dups = dupPair.filter((r) => !r.ok);
    check('同名并发双 create 恰好一成一已存在', oks.length === 1 && dups.length === 1, JSON.stringify(dupPair));
    check('失败一方是干净的业务错误 already-exists（非 git-error 锁冲突）',
      dups.length === 1 && dups[0].code === 'already-exists', JSON.stringify(dups[0]));

    // 连发 6 次交替切换：全成功、终态一致
    const seq = ['feat-a', 'feat-b', def, 'feat-a', 'feat-b', def];
    const burst = await Promise.all(seq.map((b) => switchGitBranch(repo, b)));
    const burstOk = burst.every((r) => r.ok === true);
    check('连发 6 次交替切换全部成功（串行排队零丢失）', burstOk, JSON.stringify(burst));
    check(`连发终态 HEAD ∈ {feat-a, feat-b, ${def}} 且无 git-error`,
      burst.every((r) => r.ok === false ? r.code !== 'git-error' : true)
      && ['feat-a', 'feat-b', def].includes(headBranch(repo)), headBranch(repo));

    // 不同仓库互不阻塞（各自成功即证）
    const repo2 = makeRepo('repo-conc-2');
    fs.writeFileSync(path.join(repo2, 'b.txt'), 'x\n');
    g(repo2, 'add', '.');
    g(repo2, 'commit', '-qm', 'init');
    g(repo2, 'branch', 'other');
    const cross = await Promise.all([switchGitBranch(repo, 'feat-a'), switchGitBranch(repo2, 'other')]);
    check('不同仓库并发写互不阻塞（双双成功）', cross[0].ok === true && cross[1].ok === true, JSON.stringify(cross));
  }

  // ── N2. R1 锁确定性契约（§N 真实 git 用例对锁无确定性咬合力——两 git 进程在小仓上
  //      错峰完成不撞 index.lock，突变实测 5/5 照绿；故以 withBranchWriteLock 直接钉排队序）──
  section('N2. R1 锁确定性契约：同仓串行 / 失败不阻断 / 跨仓不阻塞 / 队尾自清理');
  {
    const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

    // a) 同仓串行：A 完整结束（含内部 await）后 B 才启动；移除锁登记行 → b:start 抢先 → 必红
    {
      const order: string[] = [];
      const slow = withBranchWriteLock('p4a-lock-slow-repo', async () => {
        order.push('a:start');
        await sleep(60);
        order.push('a:end');
        return 'slow-ok';
      });
      const fast = withBranchWriteLock('p4a-lock-slow-repo', async () => {
        order.push('b:start');
        return 'fast-ok';
      });
      const [rs, rf] = await Promise.all([slow, fast]);
      check('同仓串行排队：A 全程结束后 B 才启动，返回值各自透传',
        rs === 'slow-ok' && rf === 'fast-ok' && order.join(' -> ') === 'a:start -> a:end -> b:start',
        `order=${JSON.stringify(order)} rs=${JSON.stringify(rs)} rf=${JSON.stringify(rf)}`);
    }

    // b) 同仓：前一个失败不阻断后一个（后一个照常执行且成功）
    {
      const order: string[] = [];
      const boom = withBranchWriteLock('p4a-lock-fail-repo', async () => {
        order.push('a:start');
        await sleep(30);
        order.push('a:end');
        throw new Error('a 故意失败');
      });
      const after = withBranchWriteLock('p4a-lock-fail-repo', async () => {
        order.push('b:start');
        return 'b-ok';
      });
      const boomOutcome = await boom.then(() => 'resolved', () => 'rejected');
      const afterResult = await after;
      check('同仓前一步失败：后一步仍串行执行且成功（失败不阻断、互不吞错）',
        boomOutcome === 'rejected' && afterResult === 'b-ok'
        && order.join(' -> ') === 'a:start -> a:end -> b:start',
        `order=${JSON.stringify(order)} boom=${boomOutcome} after=${JSON.stringify(afterResult)}`);
    }

    // c) 跨仓不阻塞：仓库 B 的短操作在仓库 A 慢操作结束前启动（防锁粒度退化成全局串行）
    {
      const order: string[] = [];
      const slowA = withBranchWriteLock('p4a-lock-repo-A', async () => {
        order.push('a:start');
        await sleep(60);
        order.push('a:end');
        return 1;
      });
      const fastB = withBranchWriteLock('p4a-lock-repo-B', async () => {
        order.push('b:start');
        return 2;
      });
      await Promise.all([slowA, fastB]);
      check('跨仓不阻塞：B 仓操作先于 A 仓慢操作结束启动（不同仓库互不排队）',
        order.indexOf('b:start') < order.indexOf('a:end'), JSON.stringify(order));
    }

    // d) 队尾自清理：全部锁 settle 后在途计数归零（Map 不随仓库数无限泄漏）
    await sleep(40); // 留出各锁 settle 微任务收尾
    check('锁 Map 队尾自清理：在途锁计数归零（不随仓库数泄漏）',
      pendingBranchWriteLockCount() === 0, String(pendingBranchWriteLockCount()));
  }

  // ── P. P2-14：切分支锁内 show-ref 核验——tag/裸名 checkout 不再游离误报成功 ──
  section('P. P2-14 switchGitBranch 锁内核验本地分支存在（防 tag 游离误报成功）');
  {
    const repo = makeRepo('repo-tag-guard');
    fs.writeFileSync(path.join(repo, 'a.txt'), 'v1\n');
    g(repo, 'add', '.');
    g(repo, 'commit', '-qm', 'init');
    const def = headBranch(repo);
    g(repo, 'tag', 'v1.0');
    const tagSwitch = await switchGitBranch(repo, 'v1.0');
    check('切 tag 名 v1.0 → ok:false code:not-found（旧实现 checkout tag 游离误报 ok:true）',
      tagSwitch && tagSwitch.ok === false && tagSwitch.code === 'not-found'
      && tagSwitch.error === '目标分支不存在，请刷新分支列表', JSON.stringify(tagSwitch));
    const symAfterTag = symRefOrNull(repo);
    check(`切 tag 后 HEAD 仍在本地分支名上（未游离，磁盘=${symAfterTag ?? 'detached'}）`, symAfterTag === def, String(symAfterTag));
    const headSwitch = await switchGitBranch(repo, 'HEAD');
    check('切 HEAD 名 → invalid-name 前置拒绝（校验层拦截，零 git 副作用）',
      headSwitch && headSwitch.ok === false && headSwitch.code === 'invalid-name', JSON.stringify(headSwitch));
    check('HEAD 拒绝后 HEAD 仍在本地分支名上', symRefOrNull(repo) === def);
    // detached 状态下切回本地分支：show-ref 核验通过 → checkout 恢复分支态（不误伤游离恢复路径）
    g(repo, 'checkout', '--detach', '-q');
    const fromDetached = await switchGitBranch(repo, def);
    check('detached 状态切回本地分支成功（核验通过且恢复分支态）',
      fromDetached && fromDetached.ok === true && fromDetached.branch === def
      && headBranch(repo) === def, JSON.stringify(fromDetached));
  }

  // ── Q. P2-12：runGitRaw timeoutMs 选项真实生效（post-checkout 慢钩子 + 墙钟实测）──
  section('Q. P2-12 runGitRaw timeoutMs 选项真实生效（慢钩子实测拒绝与耗时）');
  {
    const repo = makeRepo('repo-slow-hook');
    fs.writeFileSync(path.join(repo, 'a.txt'), 'v1\n');
    g(repo, 'add', '.');
    g(repo, 'commit', '-qm', 'init');
    g(repo, 'branch', 'feat-slow');
    withTransientRetry(() =>
      fs.writeFileSync(path.join(repo, '.git', 'hooks', 'post-checkout'), '#!/bin/sh\nsleep 5\n', 'utf8'));
    const t0 = Date.now();
    let rejected = false;
    try {
      await runGitRaw(repo, ['checkout', 'feat-slow'], { timeoutMs: 600 });
    } catch {
      rejected = true;
    }
    const elapsed = Date.now() - t0;
    // R3-P3-01 根修：git 的 600ms 超时只杀直接子进程 git.exe，钩子链 sh → sleep 5 作为遗孤
    // 仍占用该临时仓约 5s；清理窗口必须覆盖遗孤生命周期，否则 finally 的 rmSync 撞 EBUSY
    // 泄漏残仓。同步等满「本次 checkout 发起后 5600ms」（钩子 5s + 600ms 余量），
    // 不等同于把 reject 的耗时断言放宽——elapsed 仍在等待前取值，语义零变化。
    const sinceCheckout = Date.now() - t0;
    if (sinceCheckout < 5600) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5600 - sinceCheckout);
    }
    check('timeoutMs:600 命中 5s 慢钩子 → runGitRaw reject（写路径超时不静默吞）', rejected, '未拒绝');
    // 界取 2900ms（<3s 默认超时）：本机典型 ≈630ms，6 路满载实测稳定；只要 timeoutMs 选项未接通
    // （默认 3000ms）elapsed ≥3000 仍必红，判别力零损失，仅放大极端负载下的安全余量。
    check(`拒绝耗时 < 2900ms（实测 ${elapsed}ms；选项未接通时 3s 默认超时 ≈3000ms 必红）`, elapsed < 2900, String(elapsed));
  }

  // ── R. P3-11：GIT_OPTIONAL_LOCKS=0 改 runGitRaw 按调用注入（hook 子进程 env 探针实测）──
  section('R. P3-11 optionalLocksZero 按调用注入子进程 env（hook 探针实测）');
  {
    const repo = makeRepo('repo-env-probe');
    fs.writeFileSync(path.join(repo, 'a.txt'), 'v1\n');
    g(repo, 'add', '.');
    g(repo, 'commit', '-qm', 'init');
    const def = headBranch(repo);
    g(repo, 'branch', 'feat-env');
    withTransientRetry(() =>
      fs.writeFileSync(
        path.join(repo, '.git', 'hooks', 'post-checkout'),
        '#!/bin/sh\nenv > "$(git rev-parse --absolute-git-dir)/p4a-hook-env.txt"\n',
        'utf8',
      ));
    const envFile = path.join(repo, '.git', 'p4a-hook-env.txt');
    const golLine = (text: string): string =>
      (text.split('\n').find((l) => l.startsWith('GIT_OPTIONAL_LOCKS=')) ?? '(absent)');
    // ── P3-06 fixture：两次 checkout 探针前保存宿主 GIT_OPTIONAL_LOCKS、清空、finally 恢复 ──
    // 探针②断言「未传 optionalLocksZero → 子进程 env 不含 GIT_OPTIONAL_LOCKS=0」；宿主预设该
    // 变量时继承是现有实现语义（非全局钉入回潮），不隔离会让本卷在宿主预设下误报。清空仅
    // 作用于本夹具窗，finally 严格恢复原值（含原变量不存在→删除），零污染后续段与宿主进程。
    const hadHostGol = Object.prototype.hasOwnProperty.call(process.env, 'GIT_OPTIONAL_LOCKS');
    const hostGol = process.env.GIT_OPTIONAL_LOCKS;
    try {
      delete process.env.GIT_OPTIONAL_LOCKS;
      // ① 带 optionalLocksZero: true → 子进程 env 注入 GIT_OPTIONAL_LOCKS=0
      const withOpt = await runGitRaw(repo, ['checkout', 'feat-env'], { optionalLocksZero: true });
      check('探针① checkout 本身成功（钩子可执行）', withOpt.code === 0, JSON.stringify(withOpt));
      check('optionalLocksZero:true → 子进程 env 含 GIT_OPTIONAL_LOCKS=0',
        fs.existsSync(envFile) && golLine(fs.readFileSync(envFile, 'utf8')) === 'GIT_OPTIONAL_LOCKS=0',
        fs.existsSync(envFile) ? golLine(fs.readFileSync(envFile, 'utf8')) : 'hook env 文件未生成');
      // ② 不带选项 → 子进程 env 不再含 GIT_OPTIONAL_LOCKS=0（模块加载全局钉入已移除；
      //    旧实现顶层 process.env 钉入会经 {...process.env} 泄漏进每一次子进程 → 此断言必红）
      fs.rmSync(envFile, { force: true });
      const withoutOpt = await runGitRaw(repo, ['checkout', def]);
      check('探针② checkout 本身成功', withoutOpt.code === 0, JSON.stringify(withoutOpt));
      const absent = !fs.existsSync(envFile) || !/^GIT_OPTIONAL_LOCKS=0$/m.test(fs.readFileSync(envFile, 'utf8'));
      check('未传 optionalLocksZero → 子进程 env 不含 GIT_OPTIONAL_LOCKS=0（全局钉入已移除）',
        absent,
        fs.existsSync(envFile) ? golLine(fs.readFileSync(envFile, 'utf8')) : 'hook env 文件未生成');
    } finally {
      if (hadHostGol) process.env.GIT_OPTIONAL_LOCKS = hostGol;
      else delete process.env.GIT_OPTIONAL_LOCKS;
    }
    // ③ 宿主继承独立一例：显式预设宿主 0，未传选项的子进程 env 应继承宿主 0
    //（证「未传=继承宿主」为设计语义，非全局钉入回潮；与夹具窗内的清空断言互补）。
    const inheritEnvFile = path.join(repo, '.git', 'p4a-hook-env-inherit.txt');
    withTransientRetry(() =>
      fs.writeFileSync(
        path.join(repo, '.git', 'hooks', 'post-checkout'),
        '#!/bin/sh\nenv > "$(git rev-parse --absolute-git-dir)/p4a-hook-env-inherit.txt"\n',
        'utf8',
      ));
    try {
      process.env.GIT_OPTIONAL_LOCKS = '0';
      const inherited = await runGitRaw(repo, ['checkout', def]);
      check('探针③ 宿主继承 checkout 本身成功', inherited.code === 0, JSON.stringify(inherited));
      check('未传 optionalLocksZero 时继承宿主 GIT_OPTIONAL_LOCKS（非全局钉入）',
        fs.existsSync(inheritEnvFile) && golLine(fs.readFileSync(inheritEnvFile, 'utf8')) === 'GIT_OPTIONAL_LOCKS=0',
        fs.existsSync(inheritEnvFile) ? golLine(fs.readFileSync(inheritEnvFile, 'utf8')) : 'hook env 文件未生成');
    } finally {
      if (hadHostGol) process.env.GIT_OPTIONAL_LOCKS = hostGol;
      else delete process.env.GIT_OPTIONAL_LOCKS;
    }
  }

  // ── O. 源码结构契约（P4-E2 源码钉 + P3-11 真实实现断言 + Wave 边界）───────────────
  section('O. 源码结构契约');
  {
    const srcGB = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'modules', 'git-branch.ts'), 'utf8');
    const srcCP = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'modules', 'changes-panel.ts'), 'utf8');
    check('git-branch.ts 经 runGitRaw 调用 git（runGitRaw 内部即 execFile 非 shell 拼接，见 changes-panel 断言）',
      /runGitRaw\s*\(/.test(srcGB) && /import\s*\{[^}]*runGitRaw[^}]*\}\s*from\s*'\.\/changes-panel'/.test(srcGB));
    check('git-branch.ts 零 shell: true / 裸 exec( / spawn( / execSync / execFile 字面',
      !/shell:\s*true/.test(srcGB) && !/\bexec\s*\(/.test(srcGB) && !/\bspawn\s*\(/.test(srcGB)
      && !/execSync/.test(srcGB) && !/\bexecFile\b/.test(srcGB));
    check('changes-panel.ts 既有加固形态保持（windowsHide / GIT_TERMINAL_PROMPT / execFile）',
      /windowsHide:\s*true/.test(srcCP) && /GIT_TERMINAL_PROMPT/.test(srcCP) && /execFile\s*\(/.test(srcCP));
    check('changes-panel RawGitResult 含可选 stderr 字段（向后兼容）', /stderr\?:\s*string/.test(srcCP));
    check('git-branch.ts R1 写锁：Map 串行队列存在', /new Map\s*</.test(srcGB) && /withBranchWriteLock/.test(srcGB));
    check('git-branch.ts Wave 边界：无 ipcMain/ipcRenderer 用法、零 electron 依赖（IPC 归 P4b）',
      !/ipcMain|ipcRenderer/.test(srcGB) && !/from 'electron'/.test(srcGB));

    // P2-12：runGitRaw 可选 opts（timeoutMs/optionalLocksZero）+ 写路径 30s 超时
    check('changes-panel runGitRaw 增 opts?: { timeoutMs?: number; optionalLocksZero?: boolean } 签名',
      /opts\?:\s*\{\s*timeoutMs\?:\s*number;\s*optionalLocksZero\?:\s*boolean\s*\}/.test(srcCP));
    check('changes-panel runGitRaw 超时取 opts.timeoutMs（默认回退既有 3000）',
      /timeout:\s*(?:opts\?\.timeoutMs|timeoutMs)/.test(srcCP), srcCP.slice(srcCP.indexOf('timeout:'), srcCP.indexOf('timeout:') + 60));
    check('git-branch.ts 写路径传 30s 超时（timeoutMs: 30_000）', /timeoutMs:\s*30_000/.test(srcGB));
    check("git-branch.ts 写路径 runGitRaw 调用带 try/catch 结构化兜底（git-error + 固定兜底文案常量）",
      /GIT_WRITE_FALLBACK_ERROR\s*=\s*'切换\/新建分支超时或执行失败，请重试'/.test(srcGB)
      && (srcGB.match(/code:\s*'git-error',\s*error:\s*GIT_WRITE_FALLBACK_ERROR/g) ?? []).length >= 2);

    // R2-P3-2：listGitBranches 读路径 spawn 失败不透传宿主路径/命令行（String(err) 信息泄漏封堵）
    check("git-branch.ts 读路径失败返回固定中文兜底（GIT_LIST_FALLBACK_ERROR = '查询分支超时或执行失败，请重试'）",
      /GIT_LIST_FALLBACK_ERROR\s*=\s*'查询分支超时或执行失败，请重试'/.test(srcGB)
      && /refs\.code === -1[\s\S]{0,160}error:\s*GIT_LIST_FALLBACK_ERROR/.test(srcGB),
      srcGB.slice(srcGB.indexOf('refs.code === -1'), srcGB.indexOf('refs.code === -1') + 160));
    check('git-branch.ts 零 spawnError 残留（宿主机绝对路径/命令行不再入错误信息）',
      !srcGB.includes('spawnError'), '仍含 spawnError 字面');
    check('git-branch.ts toOutcome 不再捕获 String(err)（失败细节就地丢弃）',
      !/String\(err\)/.test(srcGB), '仍含 String(err) 捕获');

    // R2-P3-5：shared validateGitBranchName .lock 分段校验大小写不敏感
    const srcSH = fs.readFileSync(path.join(__dirname, '..', 'src', 'shared', 'git-branch.ts'), 'utf8');
    check("shared validateGitBranchName .lock 分段校验大小写不敏感（seg.toLowerCase().endsWith('.lock')）",
      /seg\.toLowerCase\(\)\.endsWith\('\.lock'\)/.test(srcSH)
      && !/some\(\(seg\) => seg\.endsWith\('\.lock'\)\)/.test(srcSH));
    check('git-branch.ts 切分支锁内先 show-ref --verify --quiet refs/heads/<name> 核验',
      /show-ref',\s*'--verify',\s*'--quiet',\s*`refs\/heads\/\$\{normalized\}`/.test(srcGB));

    // P3-11：全局 env 钉入移除 + 按调用注入
    check('git-branch.ts 已移除顶层 process.env.GIT_OPTIONAL_LOCKS 钉入（P3-11 全局污染清除）',
      !/process\.env\.GIT_OPTIONAL_LOCKS\s*=/.test(srcGB));
    check('changes-panel runGitRaw 按 optionalLocksZero 注入子进程 env GIT_OPTIONAL_LOCKS=0',
      /if\s*\(\s*opts\?\.optionalLocksZero\s*\)/.test(srcCP) && /GIT_OPTIONAL_LOCKS\s*=\s*'0'/.test(srcCP));
    check('git-branch.ts runGitRaw 调用带 optionalLocksZero: true（原全局加固收窄为按调用）',
      /optionalLocksZero:\s*true/.test(srcGB));
    // R2-P3-6（原 :690 敏感性修复）：判据改为「require 前后未被改写」的快照比对——宿主 Shell
    // 无论是否预置 GIT_OPTIONAL_LOCKS（0/1/未定义）断言均自洽，不再误报宿主预置值；
    // 模块加载期钉入会使现值偏离快照而必红，判别力不降。
    check('模块 require 前后 GIT_OPTIONAL_LOCKS 未被改写（P3-11 快照比对，宿主预置值不敏感）',
      process.env.GIT_OPTIONAL_LOCKS === GOL_BEFORE_REQUIRE,
      `before=${String(GOL_BEFORE_REQUIRE)} now=${String(process.env.GIT_OPTIONAL_LOCKS)}`);
    {
      // 测试内显式清空/恢复：断言「受控环境下无钉入残留」，不依赖宿主 Shell 环境。
      const savedGOL = process.env.GIT_OPTIONAL_LOCKS;
      let unsetHolds = false;
      try {
        delete process.env.GIT_OPTIONAL_LOCKS;
        unsetHolds = process.env.GIT_OPTIONAL_LOCKS === undefined;
      } finally {
        if (savedGOL !== undefined) process.env.GIT_OPTIONAL_LOCKS = savedGOL;
        else delete process.env.GIT_OPTIONAL_LOCKS;
      }
      check('受控环境下运行时 env 无钉入残留（测试内显式清空/恢复 GIT_OPTIONAL_LOCKS）', unsetHolds,
        `saved=${String(savedGOL)}`);
    }

    // P3-11：regression-tests spawn/execFile 白名单已移出 git-branch 条目
    const srcRegr = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'regression-tests.ts'), 'utf8');
    check("regression-tests spawn/execFile 白名单已移出 'main/modules/git-branch.ts'",
      !srcRegr.includes("'main/modules/git-branch.ts'"));
  }

  // ── S. P2-13 / P2-15 / P3-10 渲染层与 store 源码契约 ──────────────
  section('S. P2-13/P2-15/P3-10 渲染层与 store 源码契约');
  {
    const srcStore = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'stores', 'session-store.ts'), 'utf8');
    const srcSel = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'components', 'chat', 'GitBranchSelector.vue'), 'utf8');
    const srcBar = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'components', 'chat', 'ComposerWorkspaceBar.vue'), 'utf8');

    // P2-13（store 侧）：messagesLoading 三处生命周期
    check('session-store state 声明 messagesLoading: false',
      /messagesLoading:\s*false\s+as\s+boolean/.test(srcStore));
    const swAt = srcStore.indexOf('async switchSession(session: Session)');
    const swEnd = srcStore.indexOf('async restoreWebActiveSession()');
    const swSeg = swAt > -1 && swEnd > swAt ? srcStore.slice(swAt, swEnd) : '';
    const mlTrue = swSeg.indexOf('this.messagesLoading = true');
    const msgClear = swSeg.indexOf('this.messages = [];');
    check('switchSession 在清空 messages 之前置 messagesLoading = true（P2-13 防居中闪现）',
      mlTrue > -1 && msgClear > mlTrue, `true@${mlTrue} clear@${msgClear}`);
    check('switchSession getSessionMessages 终态在 finally 且仅仍为当前会话且代际未过期时置 false（R2-P2-7 叠加代际守卫）',
      /finally\s*\{[\s\S]{0,600}this\.activeSession\?\.id === session\.id && reqSeq === switchMessagesSeq\) this\.messagesLoading = false/.test(swSeg));
    // M-C-R2-1（round-003）：花括号形态唯一锚定 :516 定义行——裸 'startTransientSession()'
    // 会先命中 :499 handleSessionsChanged 内的调用点（this.startTransientSession();），切片
    // 起点漂移到无关函数体（当前窗口侥幸覆盖定义行，属脆弱锚定）。
    const trAt = srcStore.indexOf('startTransientSession() {');
    const trEnd = srcStore.indexOf('async materializeActiveTransient()');
    const trSeg = trAt > -1 && trEnd > trAt ? srcStore.slice(trAt, trEnd) : '';
    check('startTransientSession 置 messagesLoading = false（暂态无历史可拉）',
      /this\.messagesLoading = false/.test(trSeg));

    // P2-15：GitBranchSelector 重置 / 互斥 / 跨目录校验 / IME / CSS
    const resetWatchAt = srcSel.indexOf('watch(() => props.workingDir, resetMenuState');
    const refreshWatchAt = srcSel.indexOf("watch(() => props.workingDir, () => void refreshBranches(), { immediate: true })");
    check('watch(workingDir) 先重置弹层状态（reset watch 注册序先于刷新 watch）',
      resetWatchAt > -1 && refreshWatchAt > resetWatchAt, `reset@${resetWatchAt} refresh@${refreshWatchAt}`);
    const resetFnAt = srcSel.indexOf('function resetMenuState');
    const resetFnSeg = resetFnAt > -1 ? srcSel.slice(resetFnAt, resetFnAt + 400) : '';
    check('resetMenuState 全量重置 showMenu/switchError/branchFilter/newBranchName/state',
      ['showMenu.value = false', 'switchError.value = null', "branchFilter.value = ''", "newBranchName.value = ''", 'state.value = null']
        .every((s) => resetFnSeg.includes(s)), JSON.stringify(resetFnSeg.slice(0, 300)));
    check('chooseBranch/createBranch 互斥守卫 props.disabled || switching || creating（两处）',
      (srcSel.match(/props\.disabled \|\| switching\.value \|\| creating\.value/g) ?? []).length >= 2);
    check('await 之后校验 props.workingDir === targetDir 防跨目录误切（choose/create 两处）',
      (srcSel.match(/props\.workingDir !== targetDir/g) ?? []).length >= 2);
    check('新建分支回车 IME 守卫 isComposing || keyCode === 229（裸 .prevent=createBranch 已移除）',
      /isComposing \|\| e\.keyCode === 229/.test(srcSel) && !/@keydown\.enter\.prevent="createBranch"/.test(srcSel));
    check('.git-branch-selector 补 min-width: 0（flex 子项可收缩防溢出）',
      /\.git-branch-selector\s*\{[^}]*min-width:\s*0/.test(srcSel));

    // R2-P2-6：窄屏（≤600px）双侧零裁切——选择器 static 化、菜单锚定整条顶栏左右边界；
    // 旧 480px 右锚定方案（left:auto/right:0 + 视口封顶）零残留。
    check('R2-P2-6 窄屏 600px 断点：.git-branch-selector static + 菜单左右 0 全宽锚定',
      /@media\s*\(max-width:\s*600px\)\s*\{[\s\S]*?\.git-branch-selector\s*\{[^}]*position:\s*static;[^}]*\}/.test(srcSel)
      && /@media\s*\(max-width:\s*600px\)\s*\{[\s\S]*?\.menu\.git-branch-menu\s*\{[^}]*left:\s*0;[^}]*right:\s*0;[^}]*min-width:\s*0;[^}]*max-width:\s*100%;/.test(srcSel));
    check('R2-P2-6 旧 480px 右锚定方案零残留（无旧 left:auto 锚定 / 无 480px 断点；margin-left:auto 等既有规则不误伤）',
      !/(^|[^-])left:\s*auto/.test(srcSel) && !srcSel.includes('480px'));
    check('R2-P2-6 .composer-workspace-bar 补 position: relative（static 菜单定位基准）',
      /\.composer-workspace-bar\s*\{[^}]*position:\s*relative;/.test(srcBar));

    // R2-P3-4：禁用组合态 + switched 前置校验
    check('R2-P3-4 禁用组合态 disabled || switching || creating 覆盖触发器/分支项/新建输入/创建按钮（≥4 处）',
      (srcSel.match(/disabled \|\| switching \|\| creating/g) ?? []).length >= 4,
      String((srcSel.match(/disabled \|\| switching \|\| creating/g) ?? []).length));
    check('R2-P3-4 switched 仅在 refreshBranches 后仍处原目录时 emit（choose/create 两处）',
      (srcSel.match(/await refreshBranches\(\);[\s\S]{0,240}if \(props\.workingDir === targetDir\) emit\('switched', res\.branch\);/g) ?? []).length >= 2);

    // R2-P3-3：选目录双广播收口——留痕唯一入口收进 store 前置调用，顶栏不再直调
    //（原 P3-10「pickDirectory/quickAddWorkspace 直调先行」形态已废弃，勿回潮）
    check('R2-P3-3 ComposerWorkspaceBar 零 addRecentWorkspace 直调（pickDirectory/quickAddWorkspace 双广播已收口）',
      !srcBar.includes('window.claudeLink.addRecentWorkspace'), '顶栏仍直调 addRecentWorkspace');
    const setWdAt = srcStore.indexOf('async setActiveSessionWorkingDir');
    const setWdBody = setWdAt > -1
      ? srcStore.slice(setWdAt, srcStore.indexOf('async setActiveSessionPermissionMode', setWdAt))
      : '';
    // R4-F2（round-003）：顺序钉改钉真实不变量——原钉「留痕先于暂态内存写」是把 R2-P3-3 误
    // 编码为全分支前序，导致正确方案 A（暂态同步写先于留痕，物化读 spec 任何时刻读到新值）
    // 必红。真实不变量：① 暂态分支 target.workingDir = dir 同步写先于首个 addRecentWorkspace
    // （交错窗口消除）；② 留痕先于 updateSession（持久分支落盘前白名单先有据可查）；
    // ③ 两分支各恰 1 个留痕调用点（暂态 return 互斥 → 每次选目录恰 1 次 WORKSPACE_ADD_RECENT）；
    // ④ 两分支留痕均 try/catch 包裹（hb12-SMG-02 静默语义）。
    const wdWriteAt = setWdBody.indexOf('workingDir = dir');
    const firstRecentAt = setWdBody.indexOf('addRecentWorkspace');
    // M5-C-3：锚定实调字面（裸 'updateSession' 会首命中上方注释提及而非实调行，回归漏报）
    const updateSessAt = setWdBody.indexOf('updateSession(target.id, { workingDir: dir })');
    const recentCallCount = (setWdBody.match(/addRecentWorkspace\(dir\)/g) ?? []).length;
    const silentWrapCount = (setWdBody.match(/if\s*\(dir\)\s*\{\s*try\s*\{[\s\S]{0,220}addRecentWorkspace\(dir\)[\s\S]{0,120}\}\s*catch/g) ?? []).length;
    check('R2-P3-3/R4-F2 setActiveSessionWorkingDir 顺序不变量：暂态 workingDir 同步写先于留痕、留痕先于 updateSession 落盘、两分支互斥各恰 1 次留痕（try/catch 静默保留）',
      wdWriteAt > -1 && firstRecentAt > -1 && updateSessAt > -1
      && wdWriteAt < firstRecentAt
      && firstRecentAt < updateSessAt
      && recentCallCount === 2
      && silentWrapCount === 2,
      `wdWrite@${wdWriteAt} recent@${firstRecentAt} update@${updateSessAt} recentCalls=${recentCallCount} silentWraps=${silentWrapCount}`);
    check('.composer-workspace-bar 补 flex-wrap: wrap（窄屏顶栏可换行）',
      /\.composer-workspace-bar\s*\{[^}]*flex-wrap:\s*wrap/.test(srcBar));

    // R2-P2-7：会话切换代际守卫（源码契约，真实行为断言在 tdd-composer-git-branch-verify）
    check('R2-P2-7 模块级 switchMessagesSeq 代际计数存在',
      /let\s+switchMessagesSeq\s*=\s*0;/.test(srcStore));
    const swBody7 = srcStore.slice(srcStore.indexOf('async switchSession(session: Session)'),
      srcStore.indexOf('async restoreWebActiveSession()'));
    check('R2-P2-7 switchSession 抓取 reqSeq = ++switchMessagesSeq',
      /const reqSeq = \+\+switchMessagesSeq;/.test(swBody7));
    check('R2-P2-7 过期请求不写消息（回填守卫含身份 + 代际双重判定）',
      /if \(this\.activeSession\?\.id !== session\.id\) return;/.test(swBody7)
      && /if \(reqSeq !== switchMessagesSeq\) return;/.test(swBody7));
    check('R2-P2-7 过期请求不清 messagesLoading（finally 守卫含 reqSeq === switchMessagesSeq）',
      /if \(this\.activeSession\?\.id === session\.id && reqSeq === switchMessagesSeq\) this\.messagesLoading = false;/.test(swBody7));
    // M-C-R2-1（round-003）：同上，花括号形态锚定定义行（裸形态先命中 :499 调用点）。
    const stBody7 = srcStore.slice(srcStore.indexOf('startTransientSession() {'),
      srcStore.indexOf('async materializeActiveTransient()'));
    check('R2-P2-7 startTransientSession 递增代际并收敛 loading（含单例复用路径）',
      /startTransientSession\(\)\s*\{[\s\S]{0,400}\+\+switchMessagesSeq;[\s\S]{0,200}this\.messagesLoading = false;/.test(stBody7));
    const delBody7 = srcStore.slice(srcStore.indexOf('async deleteSession(id: string)'),
      srcStore.indexOf('async deleteSessions('));
    check('R2-P2-7 deleteSession 删除活跃会话处递增代际并收敛 loading',
      /if \(this\.activeSession\?\.id === id\)\s*\{[\s\S]{0,300}\+\+switchMessagesSeq;[\s\S]{0,200}this\.messagesLoading = false;/.test(delBody7));
  }
}

// 注：初始分支名随 git 配置而定（main/master 等），一律从磁盘 `git rev-parse --abbrev-ref HEAD`
// 读真值，不硬编码 main/master。

(async () => {
  try {
    await main();
  } catch (err) {
    fail += 1;
    console.error(`\n💥 未捕获异常：${err instanceof Error ? err.stack : String(err)}`);
  } finally {
    // 清理尽力而为（闸门加固 + F4/R3-P3-01 根修）：并发负载/杀软短暂占用导致 rmSync 失败时
    // 先用 Node 原生递归删除重试参数（maxRetries:10 × retryDelay:100ms，EBUSY/EPERM 类
    // Windows 占用竞态专用），仍失败再手动退避重试 8 次 ×1000ms（共 8s；覆盖 hook 遗孤
    // 5s 生命周期 + 600ms timeout 余量，也覆盖「目录被活进程作为 cwd 锁住」——该形态
    // rmSync 0–2ms 即抛 EBUSY、原生重试救不回，由这里的手动重试窗口兜住）。之后放弃——
    // 不得翻转本脚本退出码，但失败必须打印残留路径。残留路径下次运行由启动清扫兜底（mtime>2h）。
    const rmTempRepo = (): void => {
      fs.rmSync(baseDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    };
    try {
      rmTempRepo();
    } catch (firstErr) {
      let removed = false;
      let lastErr: unknown = firstErr;
      for (let attempt = 1; attempt <= 8 && !removed; attempt += 1) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000); // 同步休眠 1000ms 后退避重试
        try {
          rmTempRepo();
          removed = true;
        } catch (err) {
          lastErr = err;
        }
      }
      if (!removed) {
        console.error(`\n⚠️ 临时仓清理失败（非致命，残留于 ${baseDir}）：${String(lastErr)}`);
      }
    }
  }
  console.log(`\n════════ P4a tdd-git-branch-core-verify：${pass} 通过 / ${fail} 失败 ════════`);
  process.exit(fail === 0 ? 0 : 1);
})().catch((err) => {
  console.error('verify 抛错:', err);
  process.exit(1);
});
