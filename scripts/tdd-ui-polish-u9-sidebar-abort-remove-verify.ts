// tdd-ui-polish-u9-sidebar-abort-remove-verify.ts
// U9（2026-11-30 UI polish 八项追加点）契约脚本：移除左侧栏会话行的中断按钮（仅会话内保留中断入口）。
// 用例正本 = docs/plans/2026-11-30-ui-polish-8items-plan.md 点 U9 节 §3（U9-TC1~TC11）
// 行为规范 = docs/plans/2026-11-30-ui-polish-8items/00-behavior-spec.md §U9
// 实现稿 = docs/plans/2026-11-30-ui-polish-8items/01-impl-details.md（U8×U9 冲突以 U9 为准：
//   .session-card__ops 仅删除钮 ×，零置顶钮零中断钮；左侧状态圆点全保留；会话内
//   AbortHoldButton 长按 1s + ChatPage Esc 急停零触碰）。
//
// 覆盖形态（出卷隔离约定，形态对齐 tdd-ui-polish-u8-single-pin-slot-verify.ts）：
//   A 组 = AppSidebar.vue 中断链路清除负断言（零 session-card__interrupt / canInterrupt /
//          onInterruptPointerDown / onInterruptKeydown / ops--holding / holdTargetId /
//          interruptSession / interruptHolding / interruptHoldProgress / useHoldAction / useChat；
//          U7 时代 session-card--holding 行级死代码一并绝迹）——U9-TC1/TC2/TC3/TC7/TC9/TC10 结构侧。
//   B 组 = .session-card__ops 仅删除钮（按钮数 === 1、confirmDelete 接线、× 字面、批量守卫保留、
//          hover / focus-within 两路显隐保留且无第三路 --holding）——U9-TC4 结构侧 + TC9/TC11 结构侧。
//   C 组 = 左侧状态圆点完整保留（.session-card__status 基座 + 四态着色 + pulse keyframes +
//          completed/network_interrupted/idle 关停 + reduced-motion 降级 + role="img" 无障碍）——
//          U9-TC5 结构侧 + TC10 network_interrupted 圆点结构侧。
//   D 组 = 会话内中断入口契约完好（use-hold-action.ts 内容级契约：1000ms 常量与指针/键盘/
//          blur 八件套 API 在场；AbortHoldButton.vue 长按中断组件契约完好；ChatPage.vue
//          Esc 急停通道与 AbortHoldButton 挂载完好；preload abortChat IPC 通道完好）——U9-TC6/TC8 结构侧。
//   U9-TC1~TC11 的真窗 CDP 行为半（running/retrying 静息与 hover/focus 零中断钮 DOM、全分组
//   零中断钮、IM 桥接零中断钮、悬停竞态零闪现、后台会话点进立即可中断）由收口点
//   scripts/cdp-ui-polish-8items-e2e.mjs U9 段统一覆盖（本点不执行任何 CDP E2E）。
//   登记归收口点（selftest-static-list.txt / tsconfig.tdd.json 由收口点统一登记）。
// 运行：node node_modules/tsx/dist/cli.mjs scripts/tdd-ui-polish-u9-sidebar-abort-remove-verify.ts

import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';

let pass = 0;
let fail = 0;
// 全部断言均为同步（零 CDP/零 IO 等待），check 用同步形态保证计数与末行汇总/退出码顺序正确
//（本仓 tsx 输出 CJS 顶层 await 不可用，不采用 async check）。
function check(name: string, fn: () => void): void {
  try { fn(); pass++; console.log(`  ✅ ${name}`); }
  catch (e) { fail++; console.log(`  ❌ ${name} — ${(e as Error).message.split('\n')[0]}`); }
}
function readRel(p: string): string {
  const abs = path.resolve(__dirname, '..', p);
  if (!fs.existsSync(abs)) return '';
  return fs.readFileSync(abs, 'utf8');
}
function countOccurrences(src: string, needle: string): number {
  if (!src) return 0;
  let n = 0;
  let i = src.indexOf(needle);
  while (i > -1) { n++; i = src.indexOf(needle, i + needle.length); }
  return n;
}
function cssBlock(src: string, selector: string, label: string): string {
  const m = new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`).exec(src);
  assert.ok(m, `${label}：样式规则 ${selector} 不存在`);
  return m[1];
}
const sidebar = readRel('src/renderer/components/layout/AppSidebar.vue');
const templateAt = sidebar.indexOf('<template>');
const templateEnd = sidebar.lastIndexOf('</template>');
const template = templateAt > -1 && templateEnd > templateAt ? sidebar.slice(templateAt, templateEnd) : '';
const styleAt = sidebar.indexOf('<style scoped>');
const style = styleAt > -1 ? sidebar.slice(styleAt) : '';
const opsIdx = template.indexOf('class="session-card__ops"');
const ops = opsIdx > -1 ? template.slice(opsIdx, template.indexOf('</div>', opsIdx)) : '';
const holdComposable = readRel('src/renderer/composables/use-hold-action.ts');
const abortButton = readRel('src/renderer/components/chat/AbortHoldButton.vue');
const chatPage = readRel('src/renderer/pages/ChatPage.vue');
const preload = readRel('src/preload/api.ts');

console.log('\n=== U9-A · 侧栏中断链路清除（负断言 · U9-TC1/TC2/TC3/TC7/TC9/TC10 结构侧） ===');

check('A1 零 session-card__interrupt（含 --holding / -fill 变体一并绝迹，全文件 0 处）', () => {
  assert.equal(countOccurrences(sidebar, 'session-card__interrupt'), 0,
    `实际 ${countOccurrences(sidebar, 'session-card__interrupt')} 处（U9 后侧栏中断钮类名应绝迹）`);
});
check('A2 零 canInterrupt（函数与 v-if 门控一并移除）', () => {
  assert.equal(countOccurrences(sidebar, 'canInterrupt'), 0,
    `实际 ${countOccurrences(sidebar, 'canInterrupt')} 处`);
});
check('A3 零 onInterruptPointerDown / onInterruptKeydown（写槽守卫函数一并移除）', () => {
  assert.equal(countOccurrences(sidebar, 'onInterruptPointerDown'), 0,
    `实际 ${countOccurrences(sidebar, 'onInterruptPointerDown')} 处`);
  assert.equal(countOccurrences(sidebar, 'onInterruptKeydown'), 0,
    `实际 ${countOccurrences(sidebar, 'onInterruptKeydown')} 处`);
});
check('A4 零 holdTargetId / interruptSession / interruptHold(Progress|ing)（委托式长按整段移除）', () => {
  for (const id of ['holdTargetId', 'interruptSession', 'interruptHold']) {
    assert.equal(countOccurrences(sidebar, id), 0, `仍残留 ${id} ${countOccurrences(sidebar, id)} 处`);
  }
});
check('A5 零 useHoldAction / useChat 导入与使用（侧栏不再消费长按 composable 与聊天 abort）', () => {
  assert.equal(countOccurrences(sidebar, 'useHoldAction'), 0,
    `实际 ${countOccurrences(sidebar, 'useHoldAction')} 处`);
  assert.equal(countOccurrences(sidebar, 'useChat'), 0,
    `实际 ${countOccurrences(sidebar, 'useChat')} 处`);
});
check('A6 零中断语义字面（title「长按 1 秒中断」/ aria「中断会话」不在侧栏）', () => {
  assert.ok(!sidebar.includes('长按 1 秒中断'), '侧栏仍残留中断钮 title 字面');
  assert.ok(!/aria-label="[^"]*中断会话/.test(sidebar), '侧栏仍残留中断钮 aria-label 字面');
});
check('A7 零 session-card--holding（U7 时代行级 holding 死代码一并绝迹）', () => {
  assert.equal(countOccurrences(sidebar, 'session-card--holding'), 0,
    `实际 ${countOccurrences(sidebar, 'session-card--holding')} 处`);
});

console.log('\n=== U9-B · ops 浮层仅删除钮（U9-TC4 结构侧 + TC9/TC11 结构侧） ===');

check('B1 ops 容器恰 1 处且内含恰 1 个 button = 删除钮（× 字面 + confirmDelete 接线 + title）', () => {
  assert.ok(opsIdx > -1, '缺 .session-card__ops 容器');
  assert.equal(countOccurrences(template, 'class="session-card__ops"'), 1,
    `ops 容器 ${countOccurrences(template, 'class="session-card__ops"')} 处（应恰 1 处）`);
  assert.equal(countOccurrences(ops, '<button'), 1,
    `ops 内按钮数 ${countOccurrences(ops, '<button')} ≠ 1（U9 后仅删除钮，零中断钮零置顶钮）`);
  assert.ok(ops.includes('class="session-card__delete"'), 'ops 内唯一按钮非删除钮');
  assert.ok(ops.includes('@click.stop="confirmDelete(session)"'), '删除钮缺 confirmDelete 接线或阻冒泡');
  assert.ok(ops.includes('title="删除会话"'), '删除钮缺 title');
  assert.ok(ops.includes('×'), '删除钮缺 × 字面');
});
check('B2 ops 容器批量守卫保留 v-if="!batchMode"（批量模式零残留，U9-TC9 结构侧）', () => {
  const guardIdx = template.indexOf('v-if="!batchMode"');
  assert.ok(guardIdx > -1 && guardIdx < opsIdx, 'ops 容器缺批量模式隐藏门控');
});
check('B3 显隐仅 hover / focus-within 两路且样式组无第三路 --holding（U9-TC11 结构侧：零 holding 闪现路径）', () => {
  assert.match(style, /\.session-card:hover \.session-card__ops/, '缺 hover 显隐分支');
  assert.match(style, /\.session-card:focus-within \.session-card__ops/, '缺 focus-within 显隐分支');
  const showIdx = style.indexOf('.session-card:hover .session-card__ops');
  const showGroup = style.slice(showIdx, style.indexOf('}', showIdx));
  assert.ok(!showGroup.includes('--holding'), '显隐规则组仍含 --holding 第三路（U9 后应绝迹）');
  assert.match(style, /opacity:\s*1;\s*pointer-events:\s*auto;/, '两路显隐组缺 opacity+pointer-events 双声明');
});

console.log('\n=== U9-C · 左侧状态圆点完整保留（U9-TC5 结构侧 + TC10 network_interrupted 圆点结构侧） ===');

check('C1 .session-card__status 基座保留（7px 圆点 + --session-status-color 着色 + pulse 动画）', () => {
  const base = cssBlock(style, '.session-card__status', '状态点基座');
  assert.match(base, /width:\s*7px;/, '状态点缺 7px 定形');
  assert.match(base, /background:\s*var\(--session-status-color/, '状态点缺 --session-status-color 着色');
  assert.match(base, /animation:\s*session-status-pulse 1\.2s ease-in-out infinite;/, '状态点缺呼吸动画');
});
check('C2 四态着色规则保留（running 黄 / retrying 红 / network_interrupted 红 / completed 绿）', () => {
  assert.match(style, /\.session-card--running\s*\{[^}]*--session-status-color:\s*var\(--color-warn\)/, '缺 running 黄着色');
  assert.match(style, /\.session-card--retrying,[^}]*--session-status-color:\s*var\(--color-danger\)/, '缺 retrying 红着色');
  assert.match(style, /\.session-card--network-interrupted\s*\{[^}]*--session-status-color:\s*var\(--color-danger\)/, '缺 network_interrupted 红着色（U9-TC10 圆点）');
  assert.match(style, /\.session-card--completed\s*\{[^}]*--session-status-color:\s*var\(--color-success\)/, '缺 completed 绿着色');
});
check('C3 pulse keyframes + completed/network_interrupted 静态关停 + idle 兜底关停保留', () => {
  assert.match(style, /@keyframes session-status-pulse\s*\{/, '缺 pulse keyframes');
  const staticOff = /\.session-card__status--completed,\s*\n\s*\.session-card__status--network_interrupted\s*\{([^}]*)\}/.exec(style);
  assert.ok(staticOff, '缺 completed/network_interrupted 静态关停规则');
  assert.ok(staticOff[1].includes('animation: none'), '静态关停缺 animation: none');
  const idleOff = cssBlock(style, '.session-card__status--idle', 'idle 兜底关停');
  assert.ok(idleOff.includes('animation: none') && idleOff.includes('box-shadow: none'), 'idle 关停规则不完整');
});
check('C4 reduced-motion 降级保留（.session-card__status animation: none 在媒体查询内）', () => {
  const mediaIdx = style.indexOf('@media (prefers-reduced-motion: reduce)');
  assert.ok(mediaIdx > -1, '缺 prefers-reduced-motion 块');
  const mediaBlock = style.slice(mediaIdx, style.indexOf('}', style.indexOf('.session-card__status', mediaIdx)));
  assert.match(mediaBlock, /\.session-card__status\s*\{\s*animation:\s*none;/, '媒体查询内缺状态点停转');
});
check('C5 模板状态点渲染链保留（session-card__status + 动态修饰类 + role="img" + aria/title）', () => {
  assert.equal(countOccurrences(template, 'class="session-card__status"'), 1, '状态点节点应恰 1 处');
  assert.match(template, /:class="\[`session-card__status--\$\{displayStatus\(session\.id\)\}`\]"/, '缺动态修饰类绑定');
  assert.match(template, /role="img"/, '缺 role="img"');
  assert.match(template, /:aria-label="statusLabel\(session\.id\)"/, '缺 aria-label');
  assert.match(template, /:title="statusLabel\(session\.id\)"/, '缺 title');
});

console.log('\n=== U9-D · 会话内中断入口零触碰（U9-TC6/TC8 结构侧） ===');

check('D1 use-hold-action.ts 内容级契约完好（1000ms 默认常量 + 指针/键盘/blur 八件套 API 在场·定义形态锚定）', () => {
  assert.ok(holdComposable.length > 0, 'src/renderer/composables/use-hold-action.ts 不存在或为空');
  assert.ok(holdComposable.includes('options.durationMs ?? 1000'), '长按阈值 ≠ 1000ms');
  for (const k of ['onPointerDown', 'onPointerUp', 'onPointerLeave', 'onPointerCancel', 'onKeydown', 'onKeyup', 'onBlur', 'resetHold']) {
    // R1（2026-12-01 round-002 备忘-存活 1）：includes() 子串可被注释文本满足（use-hold-action.ts
    //   :13 头注实含 onBlur 字样），改按真实定义形态 function onXxx(...): void { 锚定，防 API 被
    //   删而头注保留时假绿；`options.durationMs ?? 1000` 非本次发现对象，保持子串断言不动。
    assert.ok(new RegExp('function\\s+' + k + '\\s*\\(').test(holdComposable), `use-hold-action 缺 ${k} 定义（function 形态）`);
  }
});
check('D2 会话内 AbortHoldButton.vue 完好（useHoldAction 长按 + emit abort + ctl__btn--abort 模板）', () => {
  assert.ok(abortButton.includes("useHoldAction(() => emit('abort'))"), 'AbortHoldButton 缺长按中断接线');
  assert.ok(abortButton.includes('ctl__btn--abort'), 'AbortHoldButton 缺中断按钮模板');
  // A4（2026-12-05）裁决 R1 同步：title 改动态绑定 abortTitle computed（0 后台任务时输出与
  // 原静态字面「长按 1 秒中断」逐字一致）——钉动态绑定形态 + computed 单源。
  assert.ok(abortButton.includes(':title="abortTitle"'), 'AbortHoldButton 缺长按 title 动态绑定（:title="abortTitle"）');
  assert.ok(abortButton.includes("const abortTitle = computed(() => getAbortTitleText("), 'AbortHoldButton 缺 abortTitle computed（getAbortTitleText 单源）');
});
check('D3 ChatPage.vue Esc 急停通道完好（onGlobalKeydown Escape 守卫 → void abort()）+ AbortHoldButton 挂载', () => {
  const fnIdx = chatPage.indexOf('function onGlobalKeydown(e: KeyboardEvent)');
  assert.ok(fnIdx > -1, '缺 onGlobalKeydown（Esc 急停处理器漂移）');
  const body = chatPage.slice(fnIdx, chatPage.indexOf('}', chatPage.indexOf('void abort()', fnIdx)) + 1);
  assert.ok(body.includes("e.key !== 'Escape'"), 'Esc 急停缺 Escape 守卫');
  assert.ok(body.includes('void abort()'), 'Esc 急停缺 abort 触发');
  // R3-H1（2026-12-01，round-002 R2-P1a）：M4 后挂载增 :session-key="activeSessionId"（ChatPage.vue:733），
  //   契约锚同步至现形态（照 tdd-u2 同款），保留 :sending/@abort 绑定断言。
  // A4（2026-12-05）裁决 R1：挂载再增 :background-task-count="store.activeBackgroundTaskCount"。
  assert.match(chatPage, /<AbortHoldButton :sending="showAbortControl" :session-key="activeSessionId" :background-task-count="store\.activeBackgroundTaskCount" @abort="abort" \/>/, '会话内 AbortHoldButton 挂载漂移（须含 :session-key="activeSessionId" :background-task-count="store.activeBackgroundTaskCount"，M4 后台会话可中断 + A4 诚实提示）');
});
check('D4 preload abortChat IPC 通道完好（CHAT_ABORT 同通道，后台/活动会话中断共用底座）', () => {
  assert.match(preload, /abortChat: \(sessionId\) => ipcRenderer\.invoke\(IPC_CHANNELS\.CHAT_ABORT, sessionId\)/, 'preload abortChat 通道漂移');
});

console.log('\n=== U9-E · 全视图单一模板（U9-TC7 结构侧） ===');

check('E1 全部/项目/置顶共用单一行模板（v-for="group in renderGroups" 恰 1 处——负断言随模板生效于全分组）', () => {
  assert.equal(countOccurrences(template, 'v-for="group in renderGroups"'), 1,
    '行模板应恰 1 处（全视图共用，中断钮清除即全分组生效）');
});

console.log(`\n===== tdd-ui-polish-u9-sidebar-abort-remove-verify 结果：${pass} 通过 / ${fail} 失败 =====`);
if (fail > 0) process.exit(1);
