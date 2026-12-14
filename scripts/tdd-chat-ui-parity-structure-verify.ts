// scripts/tdd-chat-ui-parity-structure-verify.ts
// 跨点结构契约卷（2026-11-23 chat-ui-parity 批次；用例正本 = docs/plans/2026-11-23-chat-ui-parity-translation-zh/
// 02-测试用例清单.md 附一 §1 第 5 行，断言口径以各节用例定义为准；实现事实见 01-实现细节.md 对应节）。
// 承载用例（全部源码契约形态——读产品源码文本断言，不起 Electron、不 import Electron）：
//   A1-G1（源码半边） 普通文本排版声明不变：.bubble__content 基块仍含 word-break: break-word 与 line-height: 1.5；
//                     .bubble--assistant .bubble__content 仍含 line-height: 1.75；
//                     .bubble--user .bubble__content 仍含 white-space: pre-wrap（页面半边归 CDP 链，不在本卷）。
//   A1-G2（负向）      .message-list__scroller / .message-list__inner / .bubble / .bubble__content 四选择器的
//                     规则块内零 overflow-x: hidden / overflow-x: clip / overflow: hidden
//                     （读 MessageList / MessageBubble / ThinkingBlock / TranslationViewport 四文件样式段）。
//   A1-G3（负向）      MessageBubble.vue 全文（剔注释后）零 overflow-wrap: anywhere（main.css 表格单元格既有
//                     声明不在本卷读取范围，天然不涉）。
//   A2-B9（回归钉）    切换行（.stream-group > .tr-chrome）、.turn-diff-error、.tool-stream 与文件改动卡片
//                     （TurnFileChangesCard.vue .turn-diff-card）的内边距 / 描边 / 底色声明逐字保留
//                     （max-width 一行除外——A2-5 已放开；切换行行规则无内边距/描边/底色声明，
//                     钉其现行全量声明防漂移；卡片根无内边距声明，内边距钉在卡片头 .turn-diff-card__head）。
//   A4-X2（负向）      MessageBubble.vue 样式段零 bottom: -26px 声明；.bubble::after 规则块不存在，
//                     或其 width、height 均为 0。
//   A5-S6（源码）      实现切换钮与重新翻译钮的组件（TranslationChrome.vue，.swap-pill / .swap-pill--* 修饰类）
//                     样式段：颜色相关声明只引用主题 token——只出现 var(--color-*) / color-mix(…) /
//                     currentColor / transparent，零 #hex、零 rgb() 字面。
//   B1-B7（源码半边）  SessionsPage.vue：.session-card__status 规则块仍 width: 6px; height: 6px;
//                     border-radius: 50%；模板仍含 v-if="displayStatus(session.id) !== 'idle'"
//                     （页面半边归 CDP 链，不在本卷）。
//   B2-B7（源码钉）    main.css：::-webkit-scrollbar 仍 width: 8px；滑块默认仍 background: transparent；
//                     *:hover::-webkit-scrollbar-thumb 仍 background: var(--color-border)。
//   登记自检           本脚本已登记 scripts/selftest-static-list.txt（路径原样成行）与
//                     tsconfig.tdd.json 的 include 数组。
// 本卷在全部功能点（A1/A2/A4/A5/B1/B2）落地之后编写，预期一次转绿——没有「改前红」阶段是本点的既定性质
// （02 附一 §1 / 03 §1.2 口径，留痕）。若出现红项 = 对应功能点实现标准未达成，只申报、不修产品代码。
// 运行：npx tsx scripts/tdd-chat-ui-parity-structure-verify.ts（已登记 scripts/selftest-static-list.txt 尾部）
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

let pass = 0;
let fail = 0;
function check(name: string, fn: () => void): void {
  try { fn(); pass++; console.log(`  ✅ ${name}`); }
  catch (e) { fail++; console.log(`  ❌ ${name} — ${(e as Error).message.split('\n')[0]}`); }
}

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
function read(rel: string): string {
  return readFileSync(`${repoRoot}/${rel}`, 'utf8');
}
/** 剔除块注释后的文本——断言只认声明本身，不认注释里的提及（如 MessageList 导出段注释提 overflow:hidden）。 */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '');
}
/** Vue SFC 首个 <style …>…</style> 段。 */
function styleSection(vueSrc: string): string {
  const m = /<style[^>]*>([\s\S]*?)<\/style>/.exec(vueSrc);
  assert.ok(m, '未找到 <style> 段');
  return m[1];
}
/** 从锚点下标起切配平的 {…} 块（tdd-bubble-width-parity-verify blockFrom 同口径）。 */
function blockFrom(src: string, startIdx: number): string {
  const open = src.indexOf('{', startIdx);
  assert.ok(open > -1, '锚点后未找到 {');
  let depth = 0;
  for (let i = open; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(open, i + 1);
    }
  }
  assert.fail('样式块花括号不配平');
}
/** 选择器字面 → 配平样式块（首个匹配；用前核对字面唯一性或次序稳定性）。 */
function ruleBlock(src: string, selector: string): string {
  const idx = src.indexOf(selector);
  assert.ok(idx > -1, `样式源中未找到选择器字面 ${selector}`);
  return blockFrom(src, idx);
}
function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
/** 选择器 token（后面不被 [A-Za-z0-9_-] 续接）在样式段里的全部规则块（按块起点去重）。
 *  .bubble 不命中 .bubble__meta / .bubble--user；.bubble__content 命中 .bubble__content :deep(…) 复合块。 */
function ruleBlocksForToken(styleSrc: string, token: string): string[] {
  const re = new RegExp(`${escapeRe(token)}(?![\\w-])`, 'g');
  const blocks: string[] = [];
  const seen = new Set<number>();
  let m: RegExpExecArray | null;
  while ((m = re.exec(styleSrc)) !== null) {
    const open = styleSrc.indexOf('{', m.index + m[0].length);
    if (open === -1) break;
    if (!seen.has(open)) {
      seen.add(open);
      blocks.push(blockFrom(styleSrc, open));
    }
  }
  return blocks;
}
/** 剥除 color-mix(…) 平衡段（其参数本身也是主题 token 引用，交由 var/color 检查无意义）。 */
function stripColorMix(value: string): string {
  let out = value;
  for (;;) {
    const start = out.indexOf('color-mix(');
    if (start === -1) break;
    let depth = 0;
    let end = -1;
    for (let i = start + 'color-mix'.length; i < out.length; i += 1) {
      if (out[i] === '(') depth += 1;
      else if (out[i] === ')') {
        depth -= 1;
        if (depth === 0) { end = i; break; }
      }
    }
    assert.ok(end > -1, `color-mix(…) 括号不配平：${value.trim()}`);
    out = `${out.slice(0, start)} ${out.slice(end + 1)}`;
  }
  return out;
}

const msgBubble = read('src/renderer/components/chat/MessageBubble.vue');
const msgList = read('src/renderer/components/chat/MessageList.vue');
const thinkingBlock = read('src/renderer/components/chat/ThinkingBlock.vue');
const trViewport = read('src/renderer/components/chat/TranslationViewport.vue');
const translationChrome = read('src/renderer/components/chat/TranslationChrome.vue');
const turnCard = read('src/renderer/components/chat/TurnFileChangesCard.vue');
const sessionsPage = read('src/renderer/pages/SessionsPage.vue');
const mainCss = read('src/renderer/assets/styles/main.css');

const mbStyle = stripComments(styleSection(msgBubble));
const mlStyle = stripComments(styleSection(msgList));
const tbStyle = stripComments(styleSection(thinkingBlock));
const tvStyle = stripComments(styleSection(trViewport));
const tcStyle = stripComments(styleSection(translationChrome));
const tfcStyle = stripComments(styleSection(turnCard));
const spStyle = stripComments(styleSection(sessionsPage));
const mainCssS = stripComments(mainCss);

// ── A1-G1（源码半边）普通文本排版声明不变 ───────────────────────────────────────
const contentBase = ruleBlock(mbStyle, '.bubble__content {'); // 基块在文件序上先于两角色复合块（459 < 465 < 479）
const contentAssistant = ruleBlock(mbStyle, '.bubble--assistant .bubble__content {');
const contentUser = ruleBlock(mbStyle, '.bubble--user .bubble__content {');

check('A1-G1(1) .bubble__content 基块仍含 word-break: break-word', () => {
  assert.ok(contentBase.includes('word-break: break-word;'), '.bubble__content 基块 word-break: break-word 声明丢失');
});
check('A1-G1(2) .bubble__content 基块仍含 line-height: 1.5', () => {
  assert.ok(contentBase.includes('line-height: 1.5;'), '.bubble__content 基块 line-height: 1.5 声明丢失');
});
check('A1-G1(3) .bubble--assistant .bubble__content 仍含 line-height: 1.75', () => {
  assert.ok(contentAssistant.includes('line-height: 1.75;'), '助手正文 line-height: 1.75 声明丢失');
});
check('A1-G1(4) .bubble--user .bubble__content 仍含 white-space: pre-wrap', () => {
  assert.ok(contentUser.includes('white-space: pre-wrap;'), '用户正文 white-space: pre-wrap 声明丢失');
});

// ── A1-G2（负向）消息区四个选择器零「裁切式」overflow 声明 ─────────────────────
const A1_G2_BAD = ['overflow-x: hidden', 'overflow-x: clip', 'overflow: hidden'];
const A1_G2_SELECTORS = ['.message-list__scroller', '.message-list__inner', '.bubble', '.bubble__content'];
function assertNoForbiddenOverflow(styleSrc: string, fileLabel: string, tokens: string[]): void {
  for (const token of tokens) {
    const blocks = ruleBlocksForToken(styleSrc, token);
    assert.ok(blocks.length >= 1, `${fileLabel} 样式段中 ${token} 规则块零命中（选择器被删或提取器失灵）`);
    for (const block of blocks) {
      for (const bad of A1_G2_BAD) {
        assert.ok(!block.includes(bad), `${fileLabel} 的 ${token} 规则块出现「${bad}」（契约 §6：不得用裁切掩盖溢出）`);
      }
    }
  }
}
check('A1-G2(a) MessageList.vue：__scroller / __inner 规则块零裁切声明', () => {
  assertNoForbiddenOverflow(mlStyle, 'MessageList.vue', ['.message-list__scroller', '.message-list__inner']);
});
check('A1-G2(b) MessageBubble.vue：.bubble / .bubble__content 规则块零裁切声明', () => {
  assertNoForbiddenOverflow(mbStyle, 'MessageBubble.vue', ['.bubble', '.bubble__content']);
});
check('A1-G2(c) ThinkingBlock.vue：四选择器规则块（若有）零裁切声明', () => {
  for (const token of A1_G2_SELECTORS) {
    for (const block of ruleBlocksForToken(tbStyle, token)) {
      for (const bad of A1_G2_BAD) {
        assert.ok(!block.includes(bad), `ThinkingBlock.vue 的 ${token} 规则块出现「${bad}」`);
      }
    }
  }
});
check('A1-G2(d) TranslationViewport.vue：四选择器规则块（若有）零裁切声明', () => {
  for (const token of A1_G2_SELECTORS) {
    for (const block of ruleBlocksForToken(tvStyle, token)) {
      for (const bad of A1_G2_BAD) {
        assert.ok(!block.includes(bad), `TranslationViewport.vue 的 ${token} 规则块出现「${bad}」`);
      }
    }
  }
});

// ── A1-G3（负向）气泡不得加 overflow-wrap: anywhere ────────────────────────────
check('A1-G3 MessageBubble.vue 全文（剔注释）零 overflow-wrap: anywhere', () => {
  assert.ok(!/overflow-wrap\s*:\s*anywhere/.test(stripComments(msgBubble)),
    'MessageBubble.vue 出现 overflow-wrap: anywhere（原型已被否决的示意写法）');
});

// ── A2-B9（回归钉）四类行内元素的外观声明逐字保留 ─────────────────────────────
const chromeRow = ruleBlock(mlStyle, '.stream-group > .tr-chrome {');
const diffError = ruleBlock(mlStyle, '.turn-diff-error {');
const toolStream = ruleBlock(mlStyle, '.tool-stream {');
const diffCard = ruleBlock(tfcStyle, '.turn-diff-card {');
const diffCardHead = ruleBlock(tfcStyle, '.turn-diff-card__head {');

check('A2-B9(1) 切换行 .stream-group > .tr-chrome 现行声明逐字保留', () => {
  assert.ok(chromeRow.includes('display: flex;'), '切换行 display: flex 声明被改');
  assert.ok(chromeRow.includes('align-items: center;'), '切换行 align-items: center 声明被改');
  assert.ok(chromeRow.includes('gap: 8px;'), '切换行 gap: 8px 声明被改（失败态两钮 8px 间距的承载面）');
});
check('A2-B9(2) .turn-diff-error 内边距/描边/底色声明逐字保留', () => {
  assert.ok(diffError.includes('padding: 6px 10px;'), '.turn-diff-error padding 被改');
  assert.ok(diffError.includes('border: 1px solid color-mix(in srgb, var(--color-danger) 35%, transparent);'),
    '.turn-diff-error 描边配方被改');
  assert.ok(diffError.includes('background: color-mix(in srgb, var(--color-danger) 8%, transparent);'),
    '.turn-diff-error 底色配方被改');
});
check('A2-B9(3) .tool-stream 内边距/描边/底色声明逐字保留', () => {
  assert.ok(toolStream.includes('padding: 10px 14px;'), '.tool-stream padding 被改');
  assert.ok(toolStream.includes('border: 1px solid var(--color-border);'), '.tool-stream 描边被改');
  assert.ok(toolStream.includes('background: var(--color-panel-soft);'), '.tool-stream 底色被改');
});
check('A2-B9(4) 文件改动卡片描边/底色逐字保留、头部内边距不变', () => {
  assert.ok(diffCard.includes('border: 1px solid var(--color-border);'), '.turn-diff-card 描边被改');
  assert.ok(diffCard.includes('background: var(--color-panel-soft);'), '.turn-diff-card 底色被改');
  assert.ok(diffCardHead.includes('padding: 8px 12px;'), '.turn-diff-card__head padding 被改');
});

// ── A4-X2（负向）气泡外不再有定位按钮 ─────────────────────────────────────────
check('A4-X2(1) MessageBubble.vue 样式段零 bottom: -26px 声明', () => {
  assert.ok(!/bottom\s*:\s*-26px\b/.test(mbStyle), '样式段残留 bottom: -26px（旧气泡外绝对定位写法）');
});
check('A4-X2(2) .bubble::after 规则块不存在，或 width/height 均为 0', () => {
  const idx = mbStyle.indexOf('.bubble::after');
  if (idx === -1) return; // 规则块不存在 = 通过（现状：悬停命中桥已整段删除）
  const block = blockFrom(mbStyle, idx);
  assert.ok(/(^|[{;\s])width\s*:\s*0\s*[;}]/.test(block), '.bubble::after 仍在但 width 不为 0');
  assert.ok(/(^|[{;\s])height\s*:\s*0\s*[;}]/.test(block), '.bubble::after 仍在但 height 不为 0');
});

// ── A5-S6（源码）切换钮/重新翻译钮颜色只引用主题 token ─────────────────────────
const COLOR_DECL_RE =
  /^[ \t]*(color|background(?:-color)?|border(?:-(?:top|right|bottom|left))?(?:-color)?|outline(?:-color)?|fill|stroke(?:-color)?)[ \t]*:([^;]+);/gm;
function collectColorDecls(styleSrc: string): string[] {
  const decls: string[] = [];
  for (const m of styleSrc.matchAll(COLOR_DECL_RE)) decls.push(`${m[1]}:${m[2]}`);
  assert.ok(decls.length >= 10, `颜色相关声明提取数异常（${decls.length} < 10，属性清单或组件漂移）`);
  return decls;
}
function assertThemeTokensOnly(decl: string): void {
  const colon = decl.indexOf(':');
  assert.ok(colon > -1, `声明形态异常：${decl}`);
  const rest = stripColorMix(decl.slice(colon + 1)).trim();
  // 整条声明值就是一个 color-mix(…)（如 border-color）时，剥除后 rest 为空串——拆分会得到 ['']，直接放行
  if (rest === '') return;
  for (const tok of rest.split(/\s+/)) {
    if (tok === '') continue;
    if (/^var\(--color-/.test(tok)) continue;
    if (['currentColor', 'transparent', 'none', 'inherit'].includes(tok)) continue;
    if (/^[0-9.]/.test(tok)) continue; // 几何成分：1px / 2px / 0
    if (['solid', 'dashed', 'dotted'].includes(tok)) continue;
    assert.fail(`颜色声明值出现非主题 token 字面「${tok}」（声明：${decl.trim()}）`);
  }
}
check('A5-S6(1) TranslationChrome.vue 样式段零 #hex、零 rgb() 字面', () => {
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(tcStyle), '样式段出现 #hex 色值（硬编码）');
  assert.ok(!/\brgba?\s*\(/.test(tcStyle), '样式段出现 rgb()/rgba() 字面（硬编码）');
});
check('A5-S6(2) 颜色相关声明值只含 var(--color-*) / color-mix / currentColor / transparent', () => {
  for (const decl of collectColorDecls(tcStyle)) assertThemeTokensOnly(decl);
});

// ── B1-B7（源码半边）会话总览页状态点零改动 ───────────────────────────────────
const overviewStatus = ruleBlock(spStyle, '.session-card__status {'); // 首个 = 主规则（其后 540 行是 reduced-motion 覆盖）
check('B1-B7(1) SessionsPage.vue .session-card__status 仍为 6px 圆点三声明', () => {
  assert.ok(overviewStatus.includes('width: 6px;'), '总览页状态点 width: 6px 被改（侧栏改动泄漏到总览页）');
  assert.ok(overviewStatus.includes('height: 6px;'), '总览页状态点 height: 6px 被改');
  assert.ok(overviewStatus.includes('border-radius: 50%;'), '总览页状态点 border-radius: 50% 被改');
});
check("B1-B7(2) 模板仍含 v-if=\"displayStatus(session.id) !== 'idle'\"", () => {
  assert.ok(sessionsPage.includes(`v-if="displayStatus(session.id) !== 'idle'"`),
    '总览页 idle 不渲染守卫被改（B1-6 明确不改总览页）');
});

// ── B2-B7（源码钉）全局滚动条规则未被改动 ─────────────────────────────────────
const sbBase = ruleBlock(mainCssS, '::-webkit-scrollbar {');
const sbThumbDefault = ruleBlock(mainCssS, '::-webkit-scrollbar-thumb {'); // 首个 = 默认滑块（其后是 *:hover 变体）
const sbThumbHover = ruleBlock(mainCssS, '*:hover::-webkit-scrollbar-thumb {');
check('B2-B7(1) ::-webkit-scrollbar 仍 width: 8px', () => {
  assert.ok(sbBase.includes('width: 8px;'), '全局滚动条 width: 8px 被改（靠改全局规则凑居中）');
});
check('B2-B7(2) 滑块默认仍 background: transparent', () => {
  assert.ok(sbThumbDefault.includes('background: transparent;'), '滑块默认透明被改（滚动条变常驻）');
});
check('B2-B7(3) *:hover::-webkit-scrollbar-thumb 仍 background: var(--color-border)', () => {
  assert.ok(sbThumbHover.includes('background: var(--color-border);'), '悬停显形规则被改');
});

// ── 登记自检：本脚本已登记两处 ────────────────────────────────────────────────
const SELF = 'scripts/tdd-chat-ui-parity-structure-verify.ts';
check('登记自检 selftest-static-list.txt 尾部含本脚本一行', () => {
  const lines = read('scripts/selftest-static-list.txt').split(/\r?\n/).map((l) => l.trim());
  assert.ok(lines.includes(SELF), 'selftest-static-list.txt 未登记本脚本');
});
check('登记自检 tsconfig.tdd.json include 数组含本脚本', () => {
  assert.ok(read('tsconfig.tdd.json').includes(`"${SELF}"`), 'tsconfig.tdd.json include 未收录本脚本');
});

const summary = `\n结果：${pass} 通过 / ${fail} 失败`;
console.log(summary);
process.exit(fail === 0 ? 0 : 1);
