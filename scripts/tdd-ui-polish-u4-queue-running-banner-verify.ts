// tdd-ui-polish-u4-queue-running-banner-verify.ts
// U4（2026-11-30 UI polish 八项）契约脚本：移除发送消息后出现的「队列任务执行中」状态条。
// 用例正本 = docs/plans/2026-11-30-ui-polish-8items/02-test-cases.md §U4（U4-TC1~TC11）
// 实现基准 = docs/plans/2026-11-30-ui-polish-8items-plan.md 点 U4 节（裁决 D4：纯函数模块
//            src/renderer/utils/queue-status-strip.ts，ChatPage.vue queueStatusLine 委托）
// 行为规范 = docs/plans/2026-11-30-ui-polish-8items/00-behavior-spec.md §U4
//
// 覆盖形态（出卷隔离约定）：
//   A 组 = deriveQueueStatusStrip 纯函数 Node 行为直测（U4-TC3 countdown 正常 + percent clamp
//          边界 + intervalSeconds 缺省/0 防除零 + 负值 clamp（round-004 R3-M2）+ NaN 收窄兜底（round-005 R4-P1）/ TC4 halt 两分支 / TC5 paused 正常 + running+pausedTasks=3 显式 null 不穿透 /
//          TC7 recovering / TC8 !queueEnabled 与空闲 standby null / TC11 连续两任务
//          countdown→running→countdown 期 running null 序列语义）。
//   B 组 = 结构契约（U4-TC1 源码负断言 + 委托接线 / TC2 running 早退序（直发与出队共用
//          同一 status 源）/ TC6 主进程队列引擎状态契约与渲染提示条解耦 + 任务面板与
//          TurnTimer 解耦（内容级不变量）/ TC9 halt 分支保留 / TC10 sessionMatches 跨会话守卫）。
//   U4-TC1/TC2/TC9/TC10/TC11 的真窗 CDP 行为半由收口点 scripts/cdp-ui-polish-8items-e2e.mjs
//   U4 段统一覆盖（本点不执行任何 CDP E2E）。
//   登记归收口点（selftest-static-list.txt / tsconfig.tdd.json 由收口点统一登记）。
// 形态对齐 tdd-ui-polish-u2-single-send-slot-verify.ts / tdd-queue-restore-gate-verify.ts：
// async check/readRel、`结果：N 通过 / M 失败` 末行、fail>0 则 process.exit(1)。
// 运行：node node_modules/tsx/dist/cli.mjs scripts/tdd-ui-polish-u4-queue-running-banner-verify.ts

import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';

let pass = 0;
let fail = 0;
async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  try { await fn(); pass++; console.log(`  ✅ ${name}`); }
  catch (e) { fail++; console.log(`  ❌ ${name} — ${(e as Error).message.split('\n')[0]}`); }
}
function readRel(p: string): string {
  const abs = path.resolve(__dirname, '..', p);
  if (!fs.existsSync(abs)) return '';
  return fs.readFileSync(abs, 'utf8');
}
// ── 派生输入基线工厂（字段与计划 QueueStatusStripInput 一一对应）──
interface StripInputLike {
  queueEnabled: boolean;
  queueRecovering: boolean;
  sessionMatches: boolean;
  status: 'standby' | 'countdown' | 'running';
  standbyReason?: string | null;
  countdownRemaining?: number;
  intervalSeconds?: number | null;
  totalTasks: number;
  pausedTasks: number;
}
function baseInput(over: Partial<StripInputLike> = {}): StripInputLike {
  return {
    queueEnabled: true,
    queueRecovering: false,
    sessionMatches: true,
    status: 'standby',
    standbyReason: null,
    countdownRemaining: 0,
    intervalSeconds: 10,
    totalTasks: 0,
    pausedTasks: 0,
    ...over,
  };
}

const chatPageSrc = readRel('src/renderer/pages/ChatPage.vue');
const stripSrc = readRel('src/renderer/utils/queue-status-strip.ts');

// ── queue-status-strip 纯函数模块装载（形态对齐 U2「缺失不崩、逐条红」容错）──
type StripUi = typeof import('../src/renderer/utils/queue-status-strip');
let ui: StripUi | null | undefined;
async function loadStrip(): Promise<StripUi | null> {
  if (ui === undefined) {
    try { ui = await import('../src/renderer/utils/queue-status-strip'); }
    catch { ui = null; }
  }
  return ui;
}

async function main(): Promise<void> {
console.log('=== U4 · A 组 deriveQueueStatusStrip 行为直测（Node，U4-TC3/TC4/TC5/TC7/TC8/TC11） ===');

await check('U4-TC3① countdown 正常：5s/10s 队列 2 条 → 文案+percent=50（误删整条必红）', async () => {
  const m = await loadStrip();
  assert.ok(m, 'src/renderer/utils/queue-status-strip.ts 模块不存在或装载失败');
  assert.equal(typeof m.deriveQueueStatusStrip, 'function', 'deriveQueueStatusStrip 未导出');
  const line = m.deriveQueueStatusStrip(baseInput({
    status: 'countdown', countdownRemaining: 5, intervalSeconds: 10, totalTasks: 2,
  }) as never);
  assert.ok(line && line.kind === 'countdown', `countdown 态须返回 countdown 行，实际 ${JSON.stringify(line)}`);
  assert.equal(line.text, '队列倒计时 5s · 队列 2 条', 'countdown 文案不符');
  assert.equal(line.warn, false, 'countdown 非 warn 态');
  assert.equal(line.percent, 50, 'percent 须为 (10-5)/10=50');
});

await check('U4-TC3② percent clamp 边界：remaining>total → 0；remaining≤0 → 100（不越界）', async () => {
  const m = await loadStrip();
  assert.ok(m, '模块未装载');
  const over = m.deriveQueueStatusStrip(baseInput({ status: 'countdown', countdownRemaining: 15, intervalSeconds: 10, totalTasks: 1 }) as never);
  assert.ok(over && over.kind === 'countdown' && over.percent === 0, `remaining 15>10 须 clamp percent=0，实际 ${JSON.stringify(over)}`);
  const atZero = m.deriveQueueStatusStrip(baseInput({ status: 'countdown', countdownRemaining: 0, intervalSeconds: 10, totalTasks: 1 }) as never);
  assert.ok(atZero && atZero.kind === 'countdown' && atZero.percent === 100, 'remaining=0 须 percent=100（倒计时走完）');
  const negative = m.deriveQueueStatusStrip(baseInput({ status: 'countdown', countdownRemaining: -2, intervalSeconds: 10, totalTasks: 1 }) as never);
  assert.ok(negative && negative.kind === 'countdown' && negative.percent === 100, 'remaining 为负须 clamp percent=100');
});

await check('U4-TC3③ intervalSeconds 缺省/null 防除零：total 回落 1（remaining=0→100，remaining=1→0）', async () => {
  const m = await loadStrip();
  assert.ok(m, '模块未装载');
  const none = m.deriveQueueStatusStrip(baseInput({ status: 'countdown', countdownRemaining: 0, intervalSeconds: undefined, totalTasks: 1 }) as never);
  assert.ok(none && none.kind === 'countdown' && none.percent === 100, 'intervalSeconds undefined 须防除零（total=1，remaining=0→100）');
  const nullish = m.deriveQueueStatusStrip(baseInput({ status: 'countdown', countdownRemaining: 1, intervalSeconds: null, totalTasks: 1 }) as never);
  assert.ok(nullish && nullish.kind === 'countdown' && nullish.percent === 0, 'intervalSeconds null 须防除零（total=1，remaining=1→0）');
});

await check('U4-TC3④ 空队列边界：totalTasks=0 → 文案「队列 0 条」照常返回', async () => {
  const m = await loadStrip();
  assert.ok(m, '模块未装载');
  const line = m.deriveQueueStatusStrip(baseInput({ status: 'countdown', countdownRemaining: 3, intervalSeconds: 10, totalTasks: 0 }) as never);
  assert.ok(line && line.kind === 'countdown', '空队列 countdown 不得丢条');
  assert.equal(line.text, '队列倒计时 3s · 队列 0 条', '空队列文案须「队列 0 条」');
});

await check('U4-TC3⑤ intervalSeconds=0 防除零兜底：total 回落 1（percent 有限数非 NaN，remaining=0→100 / remaining=1→0）', async () => {
  const m = await loadStrip();
  assert.ok(m, '模块未装载');
  const atZero = m.deriveQueueStatusStrip(baseInput({ status: 'countdown', countdownRemaining: 0, intervalSeconds: 0, totalTasks: 1 }) as never);
  assert.ok(atZero && atZero.kind === 'countdown', `intervalSeconds=0 须照常返回 countdown 行，实际 ${JSON.stringify(atZero)}`);
  assert.equal(typeof atZero.percent, 'number', 'percent 须为 number（NaN 兜底缺失）');
  assert.ok(Number.isFinite(atZero.percent) && !Number.isNaN(atZero.percent), `percent 须为有限数非 NaN（除零未兜底），实际 ${atZero.percent}`);
  assert.equal(atZero.percent, 100, 'intervalSeconds=0 须兜底 total=1（remaining=0→percent=100）');
  const atOne = m.deriveQueueStatusStrip(baseInput({ status: 'countdown', countdownRemaining: 1, intervalSeconds: 0, totalTasks: 1 }) as never);
  assert.ok(atOne && atOne.kind === 'countdown' && Number.isFinite(atOne.percent) && atOne.percent === 0, 'intervalSeconds=0 须兜底 total=1（remaining=1→percent=0）');
});

await check('U4-TC3⑥ countdownRemaining=NaN 防御（round-002 R2-M4）：percent 须为有限数非 NaN（NaN ?? 0 不兜底，Number.isFinite 守卫）', async () => {
  const m = await loadStrip();
  assert.ok(m, '模块未装载');
  const nan = m.deriveQueueStatusStrip(baseInput({ status: 'countdown', countdownRemaining: NaN, intervalSeconds: 10, totalTasks: 1 }) as never);
  assert.ok(nan && nan.kind === 'countdown', `NaN remaining 须照常返回 countdown 行，实际 ${JSON.stringify(nan)}`);
  assert.ok(Number.isFinite(nan.percent) && !Number.isNaN(nan.percent), `countdownRemaining=NaN 须兜底为有限数 percent（NaN ?? 0 不兜底 NaN），实际 ${nan.percent}`);
  assert.ok(nan.percent >= 0 && nan.percent <= 100, `NaN 兜底后 percent 须在 clamp 域内 [0,100]，实际 ${nan.percent}`);
  // 文案侧同样不得出现「NaNs」读数（NaN 兜底须同时覆盖模板插值）。
  assert.ok(!nan.text.includes('NaN'), `文案不得含 NaN 读数，实际「${nan.text}」`);
});

await check('U4-TC3⑦ intervalSeconds 负值防御（round-004 R3-M2）：intervalSeconds=-3 须 clamp total=1（percent 有限数且在 [0,100]；remaining=0→100 / remaining=1→0，负 total 抬分穿透必红）', async () => {
  const m = await loadStrip();
  assert.ok(m, '模块未装载');
  const atZero = m.deriveQueueStatusStrip(baseInput({ status: 'countdown', countdownRemaining: 0, intervalSeconds: -3, totalTasks: 1 }) as never);
  assert.ok(atZero && atZero.kind === 'countdown', `intervalSeconds=-3 须照常返回 countdown 行，实际 ${JSON.stringify(atZero)}`);
  assert.equal(typeof atZero.percent, 'number', 'percent 须为 number');
  assert.ok(Number.isFinite(atZero.percent) && !Number.isNaN(atZero.percent), `intervalSeconds=-3 时 percent 须为有限数非 NaN，实际 ${atZero.percent}`);
  assert.ok(atZero.percent >= 0 && atZero.percent <= 100, `intervalSeconds=-3 时 percent 须在 clamp 域 [0,100]，实际 ${atZero.percent}`);
  const atOne = m.deriveQueueStatusStrip(baseInput({ status: 'countdown', countdownRemaining: 1, intervalSeconds: -3, totalTasks: 1 }) as never);
  assert.ok(atOne && atOne.kind === 'countdown' && Number.isFinite(atOne.percent), 'intervalSeconds=-3 + remaining=1 须照常返回 countdown 行且 percent 有限数');
  assert.equal(atOne.percent, 0, `intervalSeconds=-3 须 clamp total=1（remaining=1→percent=0；负值 truthy 穿透为 total=-3 时该值=100），实际 ${atOne.percent}`);
});

await check('U4-TC3⑧ intervalSeconds=NaN 防御（round-005 R4-P1）：intervalSeconds:NaN 须兜 total=1（percent 有限数非 NaN；Math.max(1,NaN) 透传必红）', async () => {
  const m = await loadStrip();
  assert.ok(m, '模块未装载');
  const atZero = m.deriveQueueStatusStrip(baseInput({ status: 'countdown', countdownRemaining: 0, intervalSeconds: NaN, totalTasks: 1 }) as never);
  assert.ok(atZero && atZero.kind === 'countdown', `intervalSeconds=NaN 须照常返回 countdown 行，实际 ${JSON.stringify(atZero)}`);
  assert.equal(typeof atZero.percent, 'number', 'percent 须为 number');
  assert.ok(Number.isFinite(atZero.percent) && !Number.isNaN(atZero.percent), `intervalSeconds=NaN 时 percent 须为有限数非 NaN（Math.max(1,NaN) 透传 NaN），实际 ${atZero.percent}`);
  assert.ok(atZero.percent >= 0 && atZero.percent <= 100, `intervalSeconds=NaN 时 percent 须在 clamp 域 [0,100]，实际 ${atZero.percent}`);
  assert.equal(atZero.percent, 100, 'intervalSeconds=NaN 须兜 total=1（remaining=0→percent=100；透传 NaN 时该值为 NaN）');
  const atOne = m.deriveQueueStatusStrip(baseInput({ status: 'countdown', countdownRemaining: 1, intervalSeconds: NaN, totalTasks: 1 }) as never);
  assert.ok(atOne && atOne.kind === 'countdown' && Number.isFinite(atOne.percent), 'intervalSeconds=NaN + remaining=1 须照常返回 countdown 行且 percent 有限数');
  assert.equal(atOne.percent, 0, 'intervalSeconds=NaN 须兜 total=1（remaining=1→percent=0）');
  // 文案侧同样不得出现 NaN 读数（NaN total 不得漏入模板插值）。
  assert.ok(!atZero.text.includes('NaN'), `文案不得含 NaN 读数，实际「${atZero.text}」`);
});

await check('U4-TC4① halt_failed：pausedTasks=0 → 「队列已熔断（回合失败）」warn:true 无暂停后缀', async () => {
  const m = await loadStrip();
  assert.ok(m, '模块未装载');
  const line = m.deriveQueueStatusStrip(baseInput({ status: 'standby', standbyReason: 'halt_failed', pausedTasks: 0 }) as never);
  assert.ok(line && line.kind === 'halt', `halt_failed 须返回 halt 行，实际 ${JSON.stringify(line)}`);
  assert.equal(line.text, '队列已熔断（回合失败）', 'halt_failed 文案不符');
  assert.equal(line.warn, true, 'halt 须 warn:true');
});

await check('U4-TC4② halt_failed + pausedTasks=3 → 「 · 3 条已暂停」后缀拼接', async () => {
  const m = await loadStrip();
  assert.ok(m, '模块未装载');
  const line = m.deriveQueueStatusStrip(baseInput({ status: 'standby', standbyReason: 'halt_failed', pausedTasks: 3 }) as never);
  assert.ok(line && line.kind === 'halt', 'halt_failed+暂停须返回 halt 行');
  assert.equal(line.text, '队列已熔断（回合失败） · 3 条已暂停', 'halt+暂停后缀文案不符');
});

await check('U4-TC4③ halt_interrupted：双因文案（0 暂停无后缀 / 2 暂停有后缀）', async () => {
  const m = await loadStrip();
  assert.ok(m, '模块未装载');
  const bare = m.deriveQueueStatusStrip(baseInput({ status: 'standby', standbyReason: 'halt_interrupted', pausedTasks: 0 }) as never);
  assert.ok(bare && bare.kind === 'halt' && bare.text === '队列已熔断（已中断）' && bare.warn === true, 'halt_interrupted 零暂停文案不符');
  const withPaused = m.deriveQueueStatusStrip(baseInput({ status: 'standby', standbyReason: 'halt_interrupted', pausedTasks: 2 }) as never);
  assert.ok(withPaused && withPaused.kind === 'halt' && withPaused.text === '队列已熔断（已中断） · 2 条已暂停', 'halt_interrupted 暂停后缀文案不符');
});

await check('U4-TC5① standby+pausedTasks=3 → 「3 条任务已暂停」warn:true（误删 paused 态必红）', async () => {
  const m = await loadStrip();
  assert.ok(m, '模块未装载');
  const line = m.deriveQueueStatusStrip(baseInput({ status: 'standby', standbyReason: null, pausedTasks: 3 }) as never);
  assert.ok(line && line.kind === 'paused', `standby+暂停须返回 paused 行，实际 ${JSON.stringify(line)}`);
  assert.equal(line.text, '3 条任务已暂停', 'paused 文案不符');
  assert.equal(line.warn, true, 'paused 须 warn:true');
});

await check('U4-TC5② running+pausedTasks=3 → 显式 null 不穿透 paused 分支（关键防穿透）', async () => {
  const m = await loadStrip();
  assert.ok(m, '模块未装载');
  const line = m.deriveQueueStatusStrip(baseInput({ status: 'running', pausedTasks: 3, totalTasks: 3 }) as never);
  assert.equal(line, null, `running 态须显式返回 null（不得穿透显「N 条任务已暂停」），实际 ${JSON.stringify(line)}`);
});

await check('U4-TC5③ running + 陈旧 standbyReason=halt_failed → null 不穿透 halt 分支', async () => {
  const m = await loadStrip();
  assert.ok(m, '模块未装载');
  const line = m.deriveQueueStatusStrip(baseInput({ status: 'running', standbyReason: 'halt_failed', pausedTasks: 1 }) as never);
  assert.equal(line, null, 'running 态即使残留 halt_failed reason 也须 null（显式早退先于 halt 分支）');
});

await check('U4-TC7① recovering：「队列状态恢复中…」warn:false（误删 recovering 分支必红）', async () => {
  const m = await loadStrip();
  assert.ok(m, '模块未装载');
  const line = m.deriveQueueStatusStrip(baseInput({ queueRecovering: true }) as never);
  assert.ok(line && line.kind === 'recovering', `queueRecovering 须返回 recovering 行，实际 ${JSON.stringify(line)}`);
  assert.equal(line.text, '队列状态恢复中…', 'recovering 文案不符');
  assert.equal(line.warn, false, 'recovering 非 warn 态');
});

await check('U4-TC7② recovering 优先级最高：recovering+running+暂停 5 条 → 仍 recovering', async () => {
  const m = await loadStrip();
  assert.ok(m, '模块未装载');
  const line = m.deriveQueueStatusStrip(baseInput({ queueRecovering: true, status: 'running', pausedTasks: 5, standbyReason: 'halt_interrupted' }) as never);
  assert.ok(line && line.kind === 'recovering', 'recovering 须优先于 running/halt/paused 全部分支');
});

await check('U4-TC8① !queueEnabled → null（running/countdown/halt 任意态均不渲染）', async () => {
  const m = await loadStrip();
  assert.ok(m, '模块未装载');
  for (const status of ['running', 'countdown', 'standby'] as const) {
    const line = m.deriveQueueStatusStrip(baseInput({ queueEnabled: false, status, standbyReason: 'halt_failed', pausedTasks: 2 }) as never);
    assert.equal(line, null, `queueEnabled=false + status=${status} 须 null，实际 ${JSON.stringify(line)}`);
  }
});

await check('U4-TC8② !sessionMatches → null（跨会话守卫，暂停/倒计时均不串显）', async () => {
  const m = await loadStrip();
  assert.ok(m, '模块未装载');
  const cd = m.deriveQueueStatusStrip(baseInput({ sessionMatches: false, status: 'countdown', countdownRemaining: 4, intervalSeconds: 10, totalTasks: 2 }) as never);
  assert.equal(cd, null, 'sessionMatches=false + countdown 须 null');
  const paused = m.deriveQueueStatusStrip(baseInput({ sessionMatches: false, status: 'standby', pausedTasks: 3 }) as never);
  assert.equal(paused, null, 'sessionMatches=false + pausedTasks=3 须 null（暂停计数不跨会话显）');
});

await check('U4-TC8③ 空闲 standby：pausedTasks=0 且 reason restart/switch_off/null → null 不渲染', async () => {
  const m = await loadStrip();
  assert.ok(m, '模块未装载');
  for (const standbyReason of [null, 'restart', 'switch_off'] as const) {
    const line = m.deriveQueueStatusStrip(baseInput({ status: 'standby', standbyReason, pausedTasks: 0 }) as never);
    assert.equal(line, null, `standby 空闲（reason=${standbyReason}）须 null，实际 ${JSON.stringify(line)}`);
  }
});

await check('U4-TC11① 连续两任务序列 countdown→running→countdown：running 期 null、二次 countdown 复现', async () => {
  const m = await loadStrip();
  assert.ok(m, '模块未装载');
  const t1Countdown = m.deriveQueueStatusStrip(baseInput({ status: 'countdown', countdownRemaining: 5, intervalSeconds: 10, totalTasks: 2 }) as never);
  assert.ok(t1Countdown && t1Countdown.kind === 'countdown' && t1Countdown.percent === 50, '任务1 countdown 须有值');
  const running = m.deriveQueueStatusStrip(baseInput({ status: 'running', totalTasks: 2 }) as never);
  assert.equal(running, null, '任务1 running 须 null（零闪烁执行中文案）');
  const t2Countdown = m.deriveQueueStatusStrip(baseInput({ status: 'countdown', countdownRemaining: 8, intervalSeconds: 10, totalTasks: 1 }) as never);
  assert.ok(t2Countdown && t2Countdown.kind === 'countdown' && t2Countdown.percent === 20, '任务2 countdown 须复现且 percent=(10-8)/10=20');
});

await check('U4-TC11② running 期连续采样恒 null（重复调用稳定，无单次泄漏）', async () => {
  const m = await loadStrip();
  assert.ok(m, '模块未装载');
  const input = baseInput({ status: 'running', totalTasks: 1, pausedTasks: 1 }) as never;
  for (let i = 0; i < 3; i++) {
    assert.equal(m.deriveQueueStatusStrip(input), null, `running 第 ${i + 1} 次采样须 null`);
  }
});

await check('U4-TC11③ 纯函数无状态：同输入重复调用结果恒同（无跨调用残影）', async () => {
  const m = await loadStrip();
  assert.ok(m, '模块未装载');
  const cdInput = baseInput({ status: 'countdown', countdownRemaining: 2, intervalSeconds: 10, totalTasks: 1 }) as never;
  const a = m.deriveQueueStatusStrip(cdInput);
  const b = m.deriveQueueStatusStrip(cdInput);
  assert.deepEqual(a, b, '同输入两次调用须 deepEqual（无内部状态）');
});

console.log('=== U4 · B 组 结构契约（U4-TC1/TC2/TC6/TC9/TC10 结构侧 + 组件委托断言） ===');

await check('U4-TC1① ChatPage.vue 负断言：全文件不含「队列任务执行中」字面量', async () => {
  assert.ok(chatPageSrc.length > 0, 'ChatPage.vue 读取失败');
  assert.ok(!chatPageSrc.includes('队列任务执行中'), 'ChatPage.vue 仍含「队列任务执行中」字面量');
});

await check('U4-TC1② ChatPage.vue 不再含 kind: running 形态（五态收窄四态）', async () => {
  assert.ok(!chatPageSrc.includes("kind: 'running'") && !chatPageSrc.includes("kind:'running'"), 'ChatPage.vue 仍含 kind running 形态');
  assert.ok(!/\|\s*\{\s*kind:\s*'running'/.test(chatPageSrc), 'ChatPage.vue 联合类型仍含 running 成员');
});

await check('U4-TC1③ queue-status-strip.ts 存在且导出三件（derive/Line/Input）', async () => {
  assert.ok(stripSrc.length > 0, 'src/renderer/utils/queue-status-strip.ts 不存在');
  assert.ok(stripSrc.includes('export type QueueStripLine'), '缺 export type QueueStripLine');
  assert.ok(stripSrc.includes('export interface QueueStatusStripInput'), '缺 export interface QueueStatusStripInput');
  assert.ok(stripSrc.includes('export function deriveQueueStatusStrip'), '缺 export function deriveQueueStatusStrip');
});

await check('U4-TC1④ QueueStripLine 联合恰四态（recovering/countdown/halt/paused），无 running 成员', async () => {
  assert.ok(stripSrc.length > 0, 'queue-status-strip.ts 不存在');
  for (const kind of ['recovering', 'countdown', 'halt', 'paused']) {
    assert.ok(stripSrc.includes(`kind: '${kind}'`), `QueueStripLine 缺 kind '${kind}'`);
  }
  assert.ok(!stripSrc.includes("kind: 'running'"), 'QueueStripLine 不得含 running 成员');
});

await check('U4-TC1⑤ running 显式早退存在：if (input.status === running) return null（防穿透）', async () => {
  assert.ok(stripSrc.includes("if (input.status === 'running') return null;"), '缺 running 显式早退 return null');
});

await check('U4-TC1⑥ ChatPage.vue 导入 deriveQueueStatusStrip 与 type QueueStripLine', async () => {
  assert.ok(chatPageSrc.includes("from '../utils/queue-status-strip'"), 'ChatPage.vue 缺 queue-status-strip 导入');
  assert.ok(chatPageSrc.includes('deriveQueueStatusStrip'), 'ChatPage.vue 缺 deriveQueueStatusStrip 引用');
  assert.ok(chatPageSrc.includes('QueueStripLine'), 'ChatPage.vue 缺 QueueStripLine 类型引用');
});

await check('U4-TC1⑦ queueStatusLine computed 委托 deriveQueueStatusStrip（不再内联五态逻辑）', async () => {
  const idx = chatPageSrc.indexOf('const queueStatusLine = computed');
  assert.ok(idx > -1, 'ChatPage 缺 queueStatusLine computed');
  const body = chatPageSrc.slice(idx, chatPageSrc.indexOf('\n}));', idx));
  assert.ok(body.includes('deriveQueueStatusStrip('), 'queueStatusLine 须委托 deriveQueueStatusStrip');
  assert.ok(!body.includes("kind: 'recovering'") && !body.includes("'队列状态恢复中…'"), 'computed 不得再内联文案（须单源委托）');
});

await check('U4-TC1⑧ 模板载体不变：v-if=queueStatusLine + testid + role=status + .chat-composer 之前', async () => {
  assert.ok(chatPageSrc.includes('data-testid="queue-status-strip"'), '缺 data-testid="queue-status-strip"');
  assert.ok(chatPageSrc.includes('class="queue-strip"'), '缺 .queue-strip 载体');
  const stripIdx = chatPageSrc.indexOf('data-testid="queue-status-strip"');
  assert.ok(chatPageSrc.slice(Math.max(0, stripIdx - 120), stripIdx).includes('v-if="queueStatusLine"'), '指示条须 v-if="queueStatusLine"');
  assert.ok(chatPageSrc.includes('role="status"'), '缺 role="status"');
  const composerIdx = chatPageSrc.indexOf('class="chat-composer"');
  assert.ok(stripIdx > -1 && composerIdx > stripIdx, '指示条须插在 .chat-composer 之前');
});

await check('U4-TC1⑨ pausedTasks 接线保留 tasks.filter(paused) 派生（暂停计数单源）', async () => {
  const idx = chatPageSrc.indexOf('const queueStatusLine = computed');
  assert.ok(idx > -1, 'ChatPage 缺 queueStatusLine computed');
  const body = chatPageSrc.slice(idx, chatPageSrc.indexOf('\n}));', idx));
  assert.ok(body.includes('.filter((t) => t.paused)'), 'queueStatusLine 接线须保留 .filter((t) => t.paused) 派生 pausedTasks');
});

await check('U4-TC2 running 早退序：countdown 分支 < running 早退 < halt 分支（直发/出队共用同一 status 源）', async () => {
  const atCountdown = stripSrc.indexOf("status === 'countdown'");
  const atRunning = stripSrc.indexOf("if (input.status === 'running') return null;");
  const atHalt = stripSrc.indexOf("standbyReason === 'halt_failed'");
  assert.ok(atCountdown > -1 && atRunning > -1 && atHalt > -1, '三锚点缺失');
  assert.ok(atCountdown < atRunning && atRunning < atHalt, `源码序错：countdown(${atCountdown}) < running(${atRunning}) < halt(${atHalt}) 须成立`);
});

await check('U4-TC6① 主进程队列引擎状态契约与渲染提示条解耦：内容级不变量', async () => {
  const engineSrc = readRel('src/main/modules/task-queue-engine.ts');
  assert.ok(engineSrc.length > 0, 'src/main/modules/task-queue-engine.ts 不存在或为空');
  // 状态机契约保留：standby/countdown/running 三态字面量在场（主进程队列状态机契约不变）。
  for (const st of ['running', 'countdown', 'standby'] as const) {
    assert.ok(engineSrc.includes(`'${st}'`), `task-queue-engine.ts 缺队列状态机契约字面量 '${st}'`);
  }
  // 主进程状态机不反向耦合渲染提示条：零引用 queue-status-strip / deriveQueueStatusStrip。
  assert.ok(!engineSrc.includes('queue-status-strip'), 'task-queue-engine.ts 不得引用渲染层 queue-status-strip（状态机与渲染提示条解耦）');
  assert.ok(!engineSrc.includes('deriveQueueStatusStrip'), 'task-queue-engine.ts 不得引用 deriveQueueStatusStrip（状态机与渲染提示条解耦）');
});

await check('U4-TC6② 任务队列面板与 TurnTimer 与渲染提示条解耦：内容级不变量', async () => {
  // 计时器与任务面板解耦不受 U4 影响：两文件存在且零引用 queue-status-strip / deriveQueueStatusStrip。
  for (const rel of ['src/renderer/components/task/TaskQueuePanel.vue', 'src/renderer/components/chat/TurnTimer.vue']) {
    const src = readRel(rel);
    assert.ok(src.length > 0, `${rel} 不存在或为空`);
    assert.ok(!src.includes('queue-status-strip') && !src.includes('deriveQueueStatusStrip'), `${rel} 不得引用 queue-status-strip/deriveQueueStatusStrip（与渲染提示条解耦）`);
  }
});

await check('U4-TC6③ queue-status-strip.ts 为纯派生模块：零主进程/引擎 import（不回写状态机）', async () => {
  assert.ok(stripSrc.length > 0, 'queue-status-strip.ts 不存在');
  assert.ok(!/from\s+'[^']*(main|engine|store)/.test(stripSrc), 'queue-status-strip.ts 不得 import 主进程/引擎/store 模块（纯函数）');
  // beginUserTurn 在 ChatPage 仅允许出现在注释行（HEAD 既有 handleSend 路由语义说明），
  // 不得出现代码级调用（路由单源在主进程/动作层，渲染层只读投影）。
  const codeLevelBegin = chatPageSrc.split('\n')
    .filter((l) => l.includes('beginUserTurn'))
    .filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*'));
  assert.equal(codeLevelBegin.length, 0, `beginUserTurn 出现代码级引用：${codeLevelBegin.join(' | ')}`);
});

await check('U4-TC9 halt 分支保留：双因判定 + warn:true（running 卸载监听类逻辑不存在，computed 纯派生）', async () => {
  assert.ok(stripSrc.includes("standbyReason === 'halt_failed'"), '缺 halt_failed 分支');
  assert.ok(stripSrc.includes("standbyReason === 'halt_interrupted'"), '缺 halt_interrupted 分支');
  assert.ok(stripSrc.includes('队列已熔断（回合失败）') && stripSrc.includes('队列已熔断（已中断）'), '缺熔断双因文案');
  assert.ok(chatPageSrc.includes('v-if="queueStatusLine"'), '载体 v-if 须保持响应式派生（无 running 短路卸载）');
});

await check('U4-TC10 sessionMatches 跨会话守卫：derive 内 null 早退 + ChatPage 接线派生自 queueState.sessionId 比对', async () => {
  assert.ok(stripSrc.includes('if (!input.sessionMatches) return null;'), 'derive 缺 sessionMatches 守卫');
  const idx = chatPageSrc.indexOf('const queueStatusLine = computed');
  assert.ok(idx > -1, 'ChatPage 缺 queueStatusLine computed');
  const body = chatPageSrc.slice(idx, chatPageSrc.indexOf('\n}));', idx));
  assert.ok(body.includes('sessionMatches'), '接线须显式传 sessionMatches');
  assert.ok(body.includes('taskStore.queueState.sessionId'), 'sessionMatches 须派生自 taskStore.queueState.sessionId 比对（会话隔离源）');
});

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
}

void main();
