// git-branch.ts
// Git 分支能力的共享纯逻辑单源：分支名合法校验、for-each-ref 输出解析、checkout 错误分类。
// 渲染层（分支下拉/输入校验）、主进程（modules/git-branch.ts）与契约测试脚本共用同一份判定。
//
// 纯模块零依赖：整个文件不含任何 import/require——主进程、渲染层与契约脚本 tsx 直测的前提。

/** 分支列表单条目：name=refname:short；current=HEAD 所在分支；upstream=upstream:short（无则 null）。 */
export interface GitBranchItem {
  name: string;
  current: boolean;
  upstream: string | null;
}

/** 查询分支列表的结构化结果：目录无效/非仓库/git 缺失均为静默降级（ok:true + isRepo:false），不报错。 */
export type GitBranchListResult =
  | {
      ok: true;
      isRepo: true;
      root: string;
      currentBranch: string | null;
      detached: boolean;
      headShortSha: string | null;
      branches: GitBranchItem[];
    }
  | {
      ok: true;
      isRepo: false;
      reason: 'no-dir' | 'not-a-repo' | 'git-unavailable';
    }
  | {
      ok: false;
      error: string;
    };

/** 切换/新建分支失败的结构化错误码。 */
export type GitBranchMutateErrorCode =
  | 'invalid-name'
  | 'dirty-conflict'
  | 'already-exists'
  | 'not-found'
  | 'not-a-repo'
  | 'git-error';

/** 切换/新建分支的结构化结果。 */
export type GitBranchMutateResult =
  | { ok: true; branch: string }
  | { ok: false; error: string; code: GitBranchMutateErrorCode };

/** 分支名长度上限（01-实现细节.md §4.1：≤200）。 */
export const GIT_BRANCH_NAME_MAX = 200;

/**
 * 校验 Git 分支名（01-实现细节.md §4.1(1)）：
 * - trim 后判空；长度 ≤ 200；
 * - **禁止前导 '-'**——彻底杜绝 git option/flag 注入（如 `--orphan`、`-f`）；
 * - **禁止 refs/ 全限定 ref 名**（fix-r2 F4）——UI 只收本地分支短名，`git checkout refs/heads/x --`
 *   会 detached HEAD；
 * - 遵循 git-check-ref-format：禁止 '..'、'@{'、空白字符、ASCII 控制字符、
 *   '~'、'^'、':'、'?'、'*'、'['、'\'、前导或尾随 '/' 或 '.'、连续 '//'、
 *   任一层级以 '.lock' 结尾（fix-r2 M2：按 '/' 分段全查，非仅整体结尾）、单字符 '@'；
 * - 额外拒绝 shell 特征字符（02-测试用例清单.md §4 P4-E2 硬性验收：`$(whoami)` 必须
 *   前置拒绝且零副作用）：'$'、'`'、'&'、'('、')'、';'、'<'、'>'、'|'、引号——
 *   这些在 git ref 语法里部分合法，但属 shell 注入惯用形，UI 提供的名字一律不放过。
 *
 * 通过返回 { valid: true, normalized }（normalized = trim 后的名字，即实际传给 git 的值）；
 * 不通过返回 { valid: false, error }（中文错误文案）。
 */
export function validateGitBranchName(raw: string): { valid: true; normalized: string } | { valid: false; error: string } {
  const name = typeof raw === 'string' ? raw.trim() : '';
  if (!name) return { valid: false, error: '分支名不能为空' };
  if (name.length > GIT_BRANCH_NAME_MAX) {
    return { valid: false, error: `分支名过长（最多 ${GIT_BRANCH_NAME_MAX} 个字符）` };
  }
  if (name.startsWith('-')) return { valid: false, error: '分支名不能以 - 开头' };
  if (name.includes('..')) return { valid: false, error: '分支名不能包含 ".."' };
  if (name.includes('@{')) return { valid: false, error: '分支名不能包含 "@{"' };
  if (name === '@') return { valid: false, error: '分支名不能为单个 @' };
  // P2-14：拒绝裸 HEAD（任意大小写）——`git checkout HEAD` 直接进入游离 HEAD 态。
  if (name.toUpperCase() === 'HEAD') return { valid: false, error: '分支名不能为 HEAD（会进入游离 HEAD 态）' };
  if (/\s/.test(name)) return { valid: false, error: '分支名不能包含空白字符' };
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f]/.test(name)) return { valid: false, error: '分支名不能包含控制字符' };
  if (/[~^:?*[\]\\]/.test(name)) return { valid: false, error: '分支名包含非法字符：~ ^ : ? * [ \\' };
  // P4-E2 硬性验收（$(whoami) 前置拒绝）：shell 特征字符一律不放行
  if (/[`$&();<>|"']/.test(name)) return { valid: false, error: '分支名包含 shell 特殊字符：$ & ( ) ; < > | ` 及引号' };
  if (name.startsWith('/') || name.startsWith('.') || name.endsWith('/') || name.endsWith('.')) {
    return { valid: false, error: '分支名不能以 / 或 . 开头或结尾' };
  }
  if (name.includes('//')) return { valid: false, error: '分支名不能包含连续的 /' };
  // fix-r2 F4：拒绝 refs/ 全限定 ref 名——`git checkout refs/heads/x --` 会 detached HEAD，
  // 分支下拉/输入框只应接收本地分支短名（for-each-ref refname:short 同口径）。
  // P2-14：大小写不敏感（REFS/heads/main 在大小写不敏感文件系统上同样命中 ref 文件名边界）。
  if (name.toLowerCase().startsWith('refs/')) return { valid: false, error: '请输入本地分支短名，而非全限定 ref 名' };
  // P2-14：任一分段不得以 . 开头或结尾（git-check-ref-format 禁例：feat/.hidden、feat./a
  // 会触碰 .git 下 ref 文件名边界；整名首尾已在上方整名分支覆盖，这里补齐中间分段）。
  if (name.split('/').some((seg) => seg.startsWith('.') || seg.endsWith('.'))) {
    return { valid: false, error: '分支名任一层级不能以 . 开头或结尾' };
  }
  // fix-r2 M2 + R2-P3-5：任一层级不得以 .lock 结尾（前导/尾随/连续 '/' 已在上方被拒，分段必非空）；
  // 大小写不敏感识别（.LOCK/.Lock 同样命中 ref 文件名边界，Windows 大小写不敏感 FS 上一致）。
  if (name.split('/').some((seg) => seg.toLowerCase().endsWith('.lock'))) {
    return { valid: false, error: '分支名任一层级不能以 .lock 结尾' };
  }
  return { valid: true, normalized: name };
}

/**
 * 解析 `git for-each-ref --format="%(HEAD)%00%(refname:short)%00%(upstream:short)" refs/heads`
 * 的输出：每行 NUL(\0) 分隔三字段（HEAD 标记 / 分支名 / upstream）。
 * - HEAD 标记 `*` → current:true 且置顶；其余按分支名字母序排列；
 * - upstream 空串归一为 null；
 * - 字段缺失或分支名为空的坏行静默跳过（防御格式漂移）。
 */
export function parseGitBranchList(stdout: string): GitBranchItem[] {
  const items: GitBranchItem[] = [];
  for (const rawLine of stdout.split('\n')) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (!line) continue;
    const parts = line.split('\0');
    if (parts.length < 3) continue;
    const marker = parts[0];
    const name = parts[1];
    const upstream = parts[2];
    if (!name) continue;
    items.push({ name, current: marker === '*', upstream: upstream || null });
  }
  const current = items.filter((i) => i.current);
  const rest = items
    .filter((i) => !i.current)
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return [...current, ...rest];
}

/**
 * 分类 git checkout / checkout -b 的失败 stderr（01-实现细节.md §4.1(1)）：
 * - 脏工作区冲突 → dirty-conflict（中文固定文案）；
 * - 同名分支已存在 → already-exists；
 * - 分支不存在 → not-found；
 * - 其余 → git-error + 调用方提供的 fallback 文案。
 */
export function classifyGitCheckoutError(
  stderr: string,
  fallback: string,
): { code: GitBranchMutateErrorCode; message: string } {
  const s = typeof stderr === 'string' ? stderr : '';
  if (
    s.includes('would be overwritten by checkout')
    || s.includes('Please commit your changes or stash them')
    || s.includes('local changes to the following files')
  ) {
    return { code: 'dirty-conflict', message: '当前工作区有未提交改动与目标分支冲突，请先提交或暂存改动后再切换' };
  }
  if (s.includes('already exists')) {
    return { code: 'already-exists', message: '同名分支已存在，请换一个分支名' };
  }
  if (s.includes('did not match any file') || s.includes('invalid reference') || s.includes('pathspec')) {
    return { code: 'not-found', message: '目标分支不存在，请刷新分支列表' };
  }
  return { code: 'git-error', message: fallback };
}
