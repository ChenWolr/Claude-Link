// scripts/lib/bg-disable-zero-guard.ts
// 共享纯 Node 扫描器（R3-P2-07，2026-12-11 独立评审 round3 F4 抽取；R4-P1-01 2026-12-12 重写）：
// CLAUDE_CODE_DISABLE_BACKGROUND_TASKS 禁用键零值（'0' / "0" / `0`）赋值检测。
// 供 tdd-a3-bg-subagent-backend-verify.ts（A3-09）与 tdd-bg-subagent-backend-r2-verify.ts
//（B1-10）共同导入直跑——两卷各自持有本地副本曾形成「副本自证」假绿面（改卷不互知），
// 统一单源后检测器行为一经本文件即两卷同步生效。无外部二进制依赖（剥离 grep 的 PATH 下可跑）。
//
// R4-P1-01 重写动机：旧手写字符状态机在 `${...}` 插值闭合时未回模板文本态，导致
// src/main/modules/sdk-backend.ts 经 stripSourceComments 后 7132 → 347 行（95.1% 代码行被抹空），
// 末尾注入违规赋值 0 命中；另有正则字面量含引号失步、方括号/引号键名被抹空两类漏检。
// 本实现改用仓库已安装的 typescript 包做真实 AST 解析（createSourceFile），据 AST 节点范围
// 精确收集注释与字符串/模板/正则字面量区间，重建「可执行代码串」后再跑匹配窗；.vue 文件在
// 调用方显式传 opts.sfc=true（按扩展名 .vue 分派）时用 @vue/compiler-sfc 提取 <script>/
// <script setup> 块再扫描。导出 API 签名兼容（新增可选 opts），语义不变。
// R5-P2-01 / R5-P2-02 / R5-M-01（2026-12-12 round4 修复组 A）：注释收集改全 token 遍历、
// SFC 提取改显式开关（不做内容嗅探）、保留键名收紧为赋值/键值对语境。

import * as ts from 'typescript';
import { createRequire } from 'node:module';

// @vue/compiler-sfc 为 CJS，沿用仓库既有 createRequire 惯例（tdd-a4/ux-frontend 同形）。
const nodeRequire = createRequire(import.meta.url);

/** 检测目标键名（唯一允许在字符串节点中保留其内容的关键字）。 */
const TARGET_KEY = 'CLAUDE_CODE_DISABLE_BACKGROUND_TASKS';

/**
 * 禁用键零值赋值匹配窗：
 *  - `[^;,=!]{0,80}?`：键与 `=`/`:` 之间允许空白/换行（分行书写形态必须命中），但不跨语句
 *    分号、逗号、比较符（`==`/`===`/`!=` 不误报）；
 *  - `[=:]` 覆盖 env 赋值与对象冒号两形态；
 *  - `['"\`]0['"\`]` 覆盖单引号 / 双引号 / 反引号模板三种零值字面。
 */
const DISABLE_ZERO_RE_SOURCE = `${TARGET_KEY}[^;,=!]{0,80}?[=:]\\s*['"\`]0['"\`]`;

/** 扫描选项：sfc=true 时按 Vue SFC 提取 <script>/<script setup> 块（由调用方按 .vue 扩展名分派）。 */
export interface StripOptions {
  sfc?: boolean;
}

/**
 * 取待扫描的可执行源码：仅当调用方显式声明 opts.sfc（.vue 文件）时才用 @vue/compiler-sfc
 * 提取 <script>/<script setup> 块内容（用换行拼接，保持行号近似以便定位）；其余一律原样返回。
 * 绝不以「内容含 <script> 字样」作嗅探依据——那会把含 HTML 串的 .ts 整文件替换成串内片段，
 * 块外代码全部失明（R5-P2-02）。compiler-sfc 不可用/解析失败兜底原样返回，宁可多扫绝不静默跳过。
 */
function extractExecutableSource(src: string): string {
  try {
    const sfc = nodeRequire('@vue/compiler-sfc') as typeof import('@vue/compiler-sfc');
    const { descriptor } = sfc.parse(src, { filename: 'inline.vue' });
    const blocks = [descriptor.scriptSetup, descriptor.script].filter(
      (b): b is NonNullable<typeof b> => Boolean(b && typeof b.content === 'string'),
    );
    if (blocks.length === 0) return src;
    return blocks.map((b) => b.content).join('\n');
  } catch {
    return src;
  }
}

/** 内部工具：把 [start,end) 区间写入掩码。 */
function maskRange(mask: Uint8Array, start: number, end: number): void {
  const hi = Math.min(end, mask.length);
  for (let i = Math.max(0, start); i < hi; i += 1) mask[i] = 1;
}

/**
 * 收集全部注释范围（全 token 遍历，2026-12-12 R5-P2-01 修复）。
 * 用 AST 而非 scanner 收集：scanner 遇正则字面量含引号（如 /'&#39;/）会失步误进字符串态，
 * 导致后续注释与非字符串代码错位；AST 解析对此免疫。
 * 关键：任一条注释必位于「相邻两 token 之间」或文件首尾。容器节点（函数体/块）的 node.pos 落在
 * 左花括号之前，getLeadingCommentRanges 对「开括号之后、且后面再无兄弟节点」的注释不进入收集态
 * （iterateCommentRanges 的 collecting 仅由 pos===0 或遇换行置真），故只按 node.pos 遍历会漏。
 * 这里递归 node.getChildren(sf)（含 token 级子节点），在每个 token 的 end 处同时取
 * trailing 与其后的 leading（即 token 间隙的全部注释），并保留文件首的 leading 兜底。
 * 含模板插值表达式内的注释（表达式本身也是 AST 节点，其 token 参与同一遍历）。
 */
function collectCommentRanges(src: string, sf: ts.SourceFile): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  const seen = new Set<string>();
  const add = (list: readonly ts.CommentRange[] | undefined): void => {
    if (!list) return;
    for (const r of list) {
      const key = `${r.pos}:${r.end}`;
      if (seen.has(key)) continue;
      seen.add(key);
      ranges.push([r.pos, r.end]);
    }
  };
  add(ts.getLeadingCommentRanges(src, 0)); // 文件首（含 shebang 后）注释
  const walk = (node: ts.Node): void => {
    for (const child of node.getChildren(sf)) {
      add(ts.getTrailingCommentRanges(src, child.end));
      add(ts.getLeadingCommentRanges(src, child.end));
      walk(child);
    }
  };
  walk(sf);
  return ranges;
}

/**
 * 字符串/模板/正则字面量节点集合：
 *  - StringLiteral / NoSubstitutionTemplateLiteral：整串仅 '0'/'"/`0` 或目标键名时保留内容，
 *    其余长字符串内容置空（杜绝文档字符串内的键值形态误报）；
 *  - TemplateHead/Middle/Tail：按 `` ` `` 与 `${`/`}` 定界符精确切分文本段置空，保留定界符；
 *  - RegularExpressionLiteral：整体置空（防 /'/ 内引号令后续代码被误判为字符串）。
 */
function isStringLikeKind(kind: ts.SyntaxKind): boolean {
  return kind === ts.SyntaxKind.StringLiteral
    || kind === ts.SyntaxKind.NoSubstitutionTemplateLiteral
    || kind === ts.SyntaxKind.TemplateHead
    || kind === ts.SyntaxKind.TemplateMiddle
    || kind === ts.SyntaxKind.TemplateTail
    || kind === ts.SyntaxKind.RegularExpressionLiteral;
}

/**
 * 键名保留判定（2026-12-12 R5-M-01 修复）：仅当目标键名字符串处于「赋值/键值对」语境时保留
 * 其内容——`env['KEY'] = '0'` / `??=` / `||=` 的赋值左值、`{ KEY: '0' }` 与 `{ ['KEY']: '0' }`
 * 的键名。键名出现在比较、参数等非赋值语境时内容照常置空，杜绝「键名比较之后的无关 '0'
 * 被挂上」的误报（窗口 [^;,=!]{0,80}? 允许穿过 `)`、`{` 等字符属既有匹配窗设计）。
 */
function isAssignmentOrKeyValueContext(node: ts.Node): boolean {
  const parent = node.parent;
  if (!parent) return false;
  if (ts.isPropertyAssignment(parent) && parent.name === node) return true;
  if (
    ts.isComputedPropertyName(parent)
    && ts.isPropertyAssignment(parent.parent)
    && parent.parent.name === parent
  ) return true;
  if (ts.isElementAccessExpression(parent) && parent.argumentExpression === node) {
    // 赋值左值，允许被括号包裹：`(env['KEY']) = '0'`。
    let lhs: ts.Node = parent;
    while (lhs.parent && ts.isParenthesizedExpression(lhs.parent)) lhs = lhs.parent;
    const outer = lhs.parent;
    // isAssignmentOperator 未进 typescript 公开 .d.ts，按同一 Runtime 判定用枚举区间表达
    //（typescript.js:20860 `token >= FirstAssignment && token <= LastAssignment`）。
    if (outer && ts.isBinaryExpression(outer) && outer.left === lhs
      && outer.operatorToken.kind >= ts.SyntaxKind.FirstAssignment
      && outer.operatorToken.kind <= ts.SyntaxKind.LastAssignment) return true;
  }
  return false;
}

/**
 * 字符串感知的注释剥离 + 非目标字符串内容置空（R4-P1-01 改用 typescript AST）：
 *  - 真注释整体置空白（保留换行便于定位；注释收集为全 token 遍历，含容器收尾位置）；
 *  - 字符串/模板文本内容置空白（保留引号定界符与换行），唯一例外：整段内容恰为单字符 `0`
 *    或恰为目标键名 CLAUDE_CODE_DISABLE_BACKGROUND_TASKS 且处于赋值/键值对语境时原样保留
 *    （前者是检测目标零值，后者是方括号键名/对象引号键名的必要形态）；
 *  - 正则字面量整体置空白（防其内引号失步）；
 *  - 全部置空白只朝「少报」方向偏，被吞的只有注释、非目标字符串与正则内容，均不构成真实赋值。
 *  - opts.sfc=true（仅 .vue 文件由调用方按扩展名分派）时先用 @vue/compiler-sfc 提取
 *    <script>/<script setup> 块再扫描；其余文本一律按 TS 扫描，不做内容嗅探。
 */
export function stripSourceComments(src: string, opts?: StripOptions): string {
  const source = opts?.sfc === true ? extractExecutableSource(src) : src;
  const n = source.length;
  const mask = new Uint8Array(n);
  const sf = ts.createSourceFile('inline.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  for (const [start, end] of collectCommentRanges(source, sf)) maskRange(mask, start, end);

  const walk = (node: ts.Node): void => {
    if (isStringLikeKind(node.kind)) {
      const start = Math.max(0, node.getStart(sf));
      const end = node.getEnd();
      if (node.kind === ts.SyntaxKind.RegularExpressionLiteral) {
        maskRange(mask, start, end);
      } else {
        // 定界符内侧的文本段：模板 token 的一侧是 `${` 或 `}` 双字符定界符。
        let cs = start + 1;
        let ce = end - 1;
        if (node.kind === ts.SyntaxKind.TemplateHead || node.kind === ts.SyntaxKind.TemplateMiddle) ce = end - 2;
        const text = (node as ts.StringLiteralLike).text;
        const keep = text === '0' || (text === TARGET_KEY && isAssignmentOrKeyValueContext(node));
        if (!keep && cs < ce) maskRange(mask, cs, ce);
      }
    }
    ts.forEachChild(node, walk);
  };
  walk(sf);

  const out: string[] = [];
  for (let i = 0; i < n; i += 1) {
    const c = source[i] as string;
    out.push(mask[i] ? (c === '\n' || c === '\r' ? c : ' ') : c);
  }
  return out.join('');
}

/** 返回全部命中窗（剥真注释与非零值字符串内容后）；无命中返回空数组。 */
export function findDisableZeroAssignments(src: string, opts?: StripOptions): string[] {
  const code = stripSourceComments(src, opts);
  const hits: string[] = [];
  const re = new RegExp(DISABLE_ZERO_RE_SOURCE, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(code)) !== null) {
    hits.push(m[0]);
    if (m.index === re.lastIndex) re.lastIndex += 1; // 防零长推进死循环（防御性）
  }
  return hits;
}
