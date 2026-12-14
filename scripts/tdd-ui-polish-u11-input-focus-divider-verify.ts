// tdd-ui-polish-u11-input-focus-divider-verify.ts
// 点 U11（ui-polish-8items round-001）结构钉组：聊天输入框去内层聚焦框 + 附件草稿浅色分隔线。
//
// 用例正本 = docs/plans/2026-11-30-ui-polish-8items/02-test-cases-addon.md U11 节
//   （U11-TC1 ~ U11-TC11；实施计划 docs/plans/2026-11-30-ui-polish-8items-plan.md「点 U11」节，
//   裁决 D9 精准隔离：scoped 覆写零触碰全局 main.css + 附件分隔线独立元素零 border:）。
//
// 覆盖（TC1~TC5/TC8 结构断言 + 既有契约同步半边）：
//   U11-TC1 鼠标点击 :focus 内层无框：ChatInput.vue scoped 含 textarea:focus / textarea:focus-visible
//         覆写规则块（outline:none）+ base textarea 透明边契约不动（git-branch-verify:325）。
//   U11-TC2 键盘 Tab :focus-visible 内层无框：覆写块含 border-color:transparent + box-shadow:none，
//         且位于 base textarea 规则之后（「紧跟追加」序钉）。
//   U11-TC3 外层浮岛唯一聚焦反馈：ChatPage.vue .chat-composer:focus-within 柔晕在场（唯一承载），
//         覆写块零新增彩色值（仅 none/transparent，无 accent/#hex/rgb），覆写落在 <style scoped> 内。
//   U11-TC4 有附件细分隔线：模板逐字 divider 元素（aria-hidden）随 v-if 容器挂载、位于 v-for 卡片
//         之后；CSS flex:0 0 100% / height:1px / margin-top:0.25rem / linear-gradient(90deg)
//         color-mix + var(--color-border-strong) 语义 token；divider 规则块零 border:。
//   U11-TC5 无附件零占位：divider 全模板恰 1 处且无独立渲染路径（随容器 v-if 同步挂卸）；
//         容器规则块 padding 裁决值 + max-width:100% 不动（E6-S2）、零 border:（E6-S3）。
//   U11-TC8 全局焦点环不受影响（源码级）：两文件剥离注释后零 main.css 引用（「类
//         !includes('main.css')」源码级断言——计划注释文案含 main.css 字样，故以「注释外零引用」
//         口径钉死：字面只允许出现在说明注释，import/url/@import 全禁）+ main.css 全局
//         textarea:focus-visible 规则原样在场（设置页/弹窗焦点环不受损）+ 零 @import。
//
// 分层纪律：本脚本只钉**结构与源码契约字面**；CDP 真窗段（TC1~TC5 计算样式实渲、TC6 浅深主题、
//   TC7 0→1→N→0 增删、TC9 配额拦截、TC10 IM 桥接只读、TC11 会话快切/发送清空竞态）
//   归收口点 cdp-ui-polish-8items-e2e.mjs U11 段，本脚本零重复。
// 运行：node node_modules/tsx/dist/cli.mjs scripts/tdd-ui-polish-u11-input-focus-divider-verify.ts
//   （登记 scripts/selftest-static-list.txt 尾部 + tsconfig.tdd.json include 由收口点统一处理）。

import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const repoRoot = join(__dirname, '..');
// 读取统一折叠 CRLF→LF：切片与逐字断言对行尾不敏感（tdd-ui-polish-u10 同型）。
const read = (rel: string): string => readFileSync(join(repoRoot, rel), 'utf8').replace(/\r\n/g, '\n');

const chatInput = read('src/renderer/components/chat/ChatInput.vue');
const draftList = read('src/renderer/components/chat/AttachmentDraftList.vue');
const chatPage = read('src/renderer/pages/ChatPage.vue');
const mainCss = read('src/renderer/assets/styles/main.css');
const regressionTests = read('scripts/regression-tests.ts');

// ── 切片锚 ──
// ChatInput scoped 样式块。
const ciStyleAt = chatInput.indexOf('<style scoped>');
assert.ok(ciStyleAt !== -1, 'ChatInput.vue 缺 <style scoped>');
const ciStyle = chatInput.slice(ciStyleAt, chatInput.indexOf('</style>', ciStyleAt));

// base textarea 规则块（逐字 'textarea {' 只命中基础规则；focus 覆写为 'textarea:focus,' 不含该子串）。
const baseTaAt = ciStyle.indexOf('textarea {');
assert.ok(baseTaAt !== -1, 'ChatInput.vue 缺 base textarea 规则');
const baseTaBlock = ciStyle.slice(baseTaAt, ciStyle.indexOf('}', baseTaAt) + 1);

// U11 覆写规则块（计划形态：textarea:focus, textarea:focus-visible { ... }）。
const focusOverride = /textarea:focus\s*,\s*textarea:focus-visible\s*\{[^}]*\}/.exec(ciStyle)?.[0] ?? '';

// AttachmentDraftList 模板块。
const dlTplAt = draftList.indexOf('<template>');
const dlTemplate = draftList.slice(dlTplAt, draftList.indexOf('</template>', dlTplAt));

// 附件 v-if 容器开标签（逐字，E6 播种契约锚）。
const dlContainerOpen = '<div v-if="attachments.length" class="attachment-draft-list">';
// divider 元素逐字形态（计划/原型 1:1）。
const dlDividerEl = '<div class="attachment-draft-list__divider" aria-hidden="true"></div>';

// 容器规则块切片（tdd-ui-e-input-area-verify draftListStyleBlock 同口径：首个 '.attachment-draft-list {' → 首个 '}'）。
const dlStyleAt = draftList.indexOf('<style scoped>');
const dlContainerCssAt = draftList.indexOf('.attachment-draft-list {', dlStyleAt);
const dlContainerCss = dlContainerCssAt === -1 ? '' : draftList.slice(dlContainerCssAt, draftList.indexOf('}', dlContainerCssAt) + 1);

// divider 规则块切片。
const dlDividerCss = /\.attachment-draft-list__divider\s*\{[^}]*\}/.exec(draftList)?.[0] ?? '';

// 剥离三类注释（CSS /* */ / HTML <!-- --> / JS // 行注释）后的源码——「注释外零引用」断言基底。
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\/[^\n]*/g, '');
}

let pass = 0;
let fail = 0;
function check(name: string, fn: () => void): void {
  try { fn(); pass++; console.log(`  ✅ ${name}`); }
  catch (e) { fail++; console.log(`  ❌ ${name} — ${(e as Error).message.split('\n')[0]}`); }
}

console.log('=== U11-TC1 鼠标点击 :focus 内层无框（结构半边，真窗归收口点 CDP 段） ===');
check('TC1-① ChatInput scoped 含 textarea:focus / textarea:focus-visible 覆写规则块', () => {
  assert.ok(focusOverride !== '', 'ChatInput.vue scoped 缺 textarea:focus/focus-visible 覆写规则块');
});
check('TC1-② 覆写块含 outline: none（:focus/:focus-visible 双态 outline 全灭）', () => {
  assert.ok(/outline:\s*none/.test(focusOverride), '覆写块缺 outline: none');
});
check('TC1-③ base textarea 规则保留透明边 border: 1px solid transparent（git-branch-verify:325 契约不动）', () => {
  assert.ok(baseTaBlock.includes('border: 1px solid transparent'), 'base textarea 透明边被动（autosize 契约破坏）');
});

console.log('=== U11-TC2 键盘 Tab :focus-visible 内层无框（结构半边） ===');
check('TC2-① 覆写块含 border-color: transparent（灭掉全局 main.css accent 边框）', () => {
  assert.ok(/border-color:\s*transparent/.test(focusOverride), '覆写块缺 border-color: transparent');
});
check('TC2-② 覆写块含 box-shadow: none（灭掉全局 3px accent 柔晕）', () => {
  assert.ok(/box-shadow:\s*none/.test(focusOverride), '覆写块缺 box-shadow: none');
});
check('TC2-③ 覆写块位于 base textarea 规则之后（计划「紧跟追加」序钉）', () => {
  const overrideAt = ciStyle.indexOf(focusOverride);
  assert.ok(overrideAt > baseTaAt, `覆写块位置漂移：base=${baseTaAt} override=${overrideAt}`);
});

console.log('=== U11-TC3 外层浮岛唯一聚焦反馈（结构半边） ===');
check('TC3-① ChatPage .chat-composer:focus-within 柔晕在场（聚焦反馈唯一承载不动）', () => {
  const at = chatPage.indexOf('.chat-composer:focus-within');
  assert.ok(at !== -1, 'ChatPage 缺 .chat-composer:focus-within 规则（外层聚焦态被拆）');
  const block = chatPage.slice(at, chatPage.indexOf('}', at) + 1);
  assert.ok(/box-shadow:[^;]*color-mix[^;]*accent/.test(block), '外层 focus-within 柔晕非 accent color-mix 形态');
});
check('TC3-② 覆写块零新增彩色值：仅 outline:none/border-color:transparent/box-shadow:none', () => {
  assert.ok(focusOverride !== '', '覆写块缺失');
  assert.ok(!focusOverride.includes('var(--color'), '覆写块不得引入彩色 token（只允许灭色三件套）');
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(focusOverride), '覆写块出现 #hex 硬编码');
  assert.ok(!/rgba?\(/.test(focusOverride), '覆写块出现 rgb()/rgba() 硬编码');
  const decls = focusOverride.slice(focusOverride.indexOf('{') + 1, focusOverride.lastIndexOf('}')).split(';').map((s) => s.trim()).filter(Boolean);
  assert.ok(decls.length === 3, `覆写块声明数期望 3（outline/border-color/box-shadow），实为 ${decls.length}：${decls.join(' | ')}`);
});
check('TC3-③ 覆写落在 <style scoped> 块内（零全局样式注入）', () => {
  const overrideAt = ciStyle.indexOf(focusOverride);
  assert.ok(overrideAt > -1 && overrideAt < ciStyle.length, '覆写块不在 scoped 样式块内');
  assert.ok(chatInput.indexOf('<style>') === -1 || ciStyleAt < chatInput.indexOf('<style>'), 'ChatInput 出现非 scoped 样式块');
});

console.log('=== U11-TC4 有附件草稿：附件区与输入区之间细分隔线（结构半边） ===');
check('TC4-① 模板逐字 divider 元素 <div class="attachment-draft-list__divider" aria-hidden="true"></div>', () => {
  assert.ok(dlTemplate.includes(dlDividerEl), '模板缺逐字 divider 元素（或 aria-hidden 缺失）');
});
check('TC4-② divider 位于 v-if 容器内部且在 v-for 卡片之后（容器内末尾挂载）', () => {
  const containerAt = dlTemplate.indexOf(dlContainerOpen);
  assert.ok(containerAt !== -1, '附件 v-if 容器开标签漂移');
  const dividerAt = dlTemplate.indexOf(dlDividerEl);
  assert.ok(dividerAt > containerAt, `divider 在容器开标签之前（divider=${dividerAt} ≤ container=${containerAt}）`);
  const lastCardAt = dlTemplate.lastIndexOf('@click.stop="removeAttachment(att)"');
  assert.ok(lastCardAt !== -1 && dividerAt > lastCardAt, `divider 未在 v-for 卡片之后（lastCard=${lastCardAt} divider=${dividerAt}）`);
});
check('TC4-③ divider CSS 在场：flex:0 0 100% / height:1px / margin-top:0.25rem / 渐变 color-mix + 语义 token', () => {
  assert.ok(dlDividerCss !== '', '缺 .attachment-draft-list__divider 规则块');
  assert.ok(dlDividerCss.includes('flex: 0 0 100%'), 'divider 缺 flex: 0 0 100%（未独占整行）');
  assert.ok(dlDividerCss.includes('height: 1px'), 'divider 高度非 1px（超出 ≤2px 柔细口径）');
  assert.ok(dlDividerCss.includes('margin-top: 0.25rem'), 'divider 缺 margin-top: 0.25rem 间距');
  assert.ok(/linear-gradient\(\s*90deg/.test(dlDividerCss), 'divider 背景非 90deg 线性渐变（左右渐隐缺失）');
  assert.ok(
    dlDividerCss.includes('color-mix(in srgb, var(--color-border-strong) 58%, transparent)'),
    'divider 渐变未用 color-mix + var(--color-border-strong) 58% 语义 token（浅深主题自适应缺失）',
  );
});
check('TC4-④ divider 规则块零 border:（独立渐变元素非边框，regression 红线同口径）', () => {
  assert.ok(dlDividerCss !== '', '缺 divider 规则块');
  assert.ok(!/border:/.test(dlDividerCss), 'divider 规则块出现 border 声明（红线）');
});

console.log('=== U11-TC5 无附件草稿：零渲染零占位（结构半边） ===');
check('TC5-① 容器开标签逐字 <div v-if="attachments.length" class="attachment-draft-list">（divider 随容器 v-if 同步挂卸）', () => {
  assert.ok(dlTemplate.includes(dlContainerOpen), '附件容器开标签形态漂移（v-if 门控被拆）');
});
check('TC5-② divider 全模板恰 1 处（无平行独立渲染路径 → 无附件时零占位）', () => {
  let n = 0;
  let i = dlTemplate.indexOf('attachment-draft-list__divider');
  while (i > -1) { n += 1; i = dlTemplate.indexOf('attachment-draft-list__divider', i + 1); }
  assert.strictEqual(n, 1, `模板 divider 类名出现次数期望 1，实为 ${n}`);
});
check('TC5-③ 容器规则块 padding 裁决值 + max-width:100% 不动（E6-S2 契约）', () => {
  assert.ok(dlContainerCss.includes('padding: 0.5rem var(--chat-bottom-pad-x) 0;'), '容器 padding 被 U11 改动（E6-S2 契约破坏）');
  assert.ok(dlContainerCss.includes('max-width: 100%;'), '容器 max-width:100% 被移除（E6-S2 契约破坏）');
});
check('TC5-④ 容器规则块零 border: + regression-tests:807 正则原样通过（满宽边框零出现）', () => {
  assert.ok(!/border:/.test(dlContainerCss), '容器规则块出现 border 声明（E6-S3 破坏）');
  assert.ok(
    !/\.attachment-draft-list\s*\{[^}]*border:/.test(draftList),
    'regression-tests:807 契约正则被破坏（.attachment-draft-list 规则块出现 border）',
  );
});

console.log('=== U11-TC8 全局焦点环不受影响（源码级：零触碰 main.css） ===');
check('TC8-① ChatInput.vue 剥离注释后零 main.css 引用（类 !includes 断言；字面仅允许存在于说明注释）', () => {
  const stripped = stripComments(chatInput);
  assert.ok(!stripped.includes('main.css'), 'ChatInput.vue 注释外出现 main.css 引用（触碰全局样式路径）');
});
check('TC8-② AttachmentDraftList.vue 剥离注释后零 main.css 引用', () => {
  const stripped = stripComments(draftList);
  assert.ok(!stripped.includes('main.css'), 'AttachmentDraftList.vue 注释外出现 main.css 引用（触碰全局样式路径）');
});
check('TC8-③ 两文件样式块零 @import（零全局样式引入路径）', () => {
  assert.ok(!ciStyle.includes('@import'), 'ChatInput 样式块出现 @import');
  const dlStyle = draftList.slice(draftList.indexOf('<style scoped>'));
  assert.ok(!dlStyle.includes('@import'), 'AttachmentDraftList 样式块出现 @import');
});
check('TC8-④ main.css 全局 textarea:focus-visible 规则原样在场（设置页/弹窗键盘焦点环不受损）', () => {
  const at = mainCss.indexOf('textarea:focus-visible,');
  assert.ok(at !== -1, 'main.css 全局 textarea:focus-visible 规则缺失（全局焦点环被误改）');
  const block = mainCss.slice(at, mainCss.indexOf('}', at) + 1);
  assert.ok(block.includes('border-color: var(--color-accent)'), '全局 textarea:focus-visible accent 边框被动');
  assert.ok(/box-shadow:\s*0 0 0 3px color-mix/.test(block), '全局 textarea:focus-visible 柔晕被动');
});

console.log('=== U11 既有契约钉（契约同步半边） ===');
check('钉-① regression-tests.ts「列表容器不得有自身 border」契约断言原样在场（本点零改契约文件）', () => {
  assert.ok(
    regressionTests.includes("assert.ok(!/\\.attachment-draft-list\\s*\\{[^}]*border:/.test(draftList), '列表容器不得有自身 border');"),
    'regression-tests.ts 807 契约断言字面漂移（契约文件被本点改动）',
  );
});
check('钉-② e-input-area draftListStyleBlock 首个 .attachment-draft-list { 切片仍为容器规则（E6-S* 切片锚不漂移）', () => {
  assert.ok(dlContainerCss !== '', '容器规则块切片失败（E6-S* 断言将失锚）');
  assert.ok(dlContainerCss.includes('padding: 0.5rem var(--chat-bottom-pad-x) 0;'), '首个 .attachment-draft-list { 不再是容器规则（divider 块被排到前面）');
  const dividerAt = draftList.indexOf('.attachment-draft-list__divider {');
  assert.ok(dividerAt > dlContainerCssAt, 'divider 规则块位于容器规则块之前（切片锚漂移）');
});

console.log(`\n=== U11 结构钉结果：${pass} 通过 / ${fail} 失败 ===`);
if (fail > 0) process.exit(1);
