// tdd-composer-queue-toggle-route-verify.ts
// P4（2026-12-01 五项增强）契约脚本：输入框【队列】显式开关按钮与任务真实完成态分流。
// 用例正本 = docs/plans/2026-12-01-five-items-enhancements-plan.md §4 P4.4 表 P4-TC01..TC17 全部 17 条。
//
// 覆盖形态（出卷隔离约定）：
//   A 组（可直测侧）= resolveComposerSendRoute 路由真值表全组合（TC03/TC04/TC05/TC06/TC07/TC08/
//          TC16 路由面）+ resolveComposerSlotAction 5 态全边界（TC04/TC05/TC09 槽位面）
//          + task-queue-engine 守卫与 runTaskNow 放行（TC12/TC13/TC15 结构/纯函数断言）
//          + ChatPage chatInputDisabled 新形态与 watch 复位（TC09/TC10/TC11/TC14 结构断言）。
//   B 组（结构契约侧）= SessionToolbar queue-mode-toggle 结构（TC01/TC02/TC14）、附件钮解锁
//          （TC06 带附件入队前置）、ChatInput steerMode 三态 title（TC04/TC05）。
//   TC01/TC02/TC17 的真窗 CDP 行为半由收口点 scripts/cdp-five-items-enhancements-e2e.mjs
//   统一覆盖（本脚本钉源码面/纯函数面；真窗由 cdp-web-access / cdp-turn-sync + 收口点执行）。
//   登记归收口点（selftest-static-list.txt / tsconfig.tdd.json 由 P8 统一登记，本点禁改）。
// 形态对齐 tdd-ui-polish-u2-single-send-slot-verify.ts：async check/readRel、
// `结果：N 通过 / M 失败` 末行、fail>0 则 process.exit(1)。
// R1 round1 修复（2026-12-03）增补：R1-P1-09 queueToggleOn 纯显式开关、R1-P1-10 单槽统一绑定
// slotAction + isEditingValidTarget、R1-P2-06 armFromUserAction 全量谓词守卫、R1-P1-06
// popExecute 驻留复用/停稳兜底与 spawnForChat/spawnForTask background_waiting 兜底防线。
// R2（round-002 评审）增补（2026-12-04）2 项：R2-BE-P2-02 workingDir/modelId 归一化四处同口径
//（spawnForChat/spawnForTask 快照存档 + CHAT_SEND/popExecute 比对，null/空串会话不再误判不兼容，
// 行为直测）、R2-BE-P2-03 popExecute 驻留复用分支 attachQueueExitFallback 绑定（exit 回调行为
// 直测：code=1 触发 noteTurnOutcome(error) → settleCurrent/haltQueue 上游权威入口）。
// R3（round-003 评审）增补（2026-12-05）1 项：R3-P2-01 popExecute 驻留复核三分流——复核不符按
//「代际失效 / 被唤醒或抢占（有在途进程→撤回 pending）/ 驻留已移除空闲（无在途进程→落回常规
// spawn）」分流；真实 task-queue-engine + 真实 sdk-backend 行为直测（脚本型假 query 播种
// background_waiting 驻留会话，attachment-prompt-builder 桩在 sdkMsg 构造 for-await 首帧注入窗口
// 变异）：行为① 被唤醒分支回归守护、行为② 空闲分支缺陷复现 + 端到端活性（队列不死锁）。
// 运行：node node_modules/tsx/dist/cli.mjs scripts/tdd-composer-queue-toggle-route-verify.ts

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

const st = readRel('src/renderer/components/chat/SessionToolbar.vue');
const ci = readRel('src/renderer/components/chat/ChatInput.vue');
const cp = readRel('src/renderer/pages/ChatPage.vue');
const engine = readRel('src/main/modules/task-queue-engine.ts');
const composerUiSrc = readRel('src/shared/composer-ui.ts');

// ── 切片器 ──
/** 截取 source 中 signature 起点的函数体（到下一个顶层 function / export / 文件尾）。 */
function fnBody(source: string, signature: string): string {
  const start = source.indexOf(signature);
  if (start < 0) return '';
  const next = source.indexOf('\nfunction ', start + 1);
  const nextExport = source.indexOf('\nexport ', start + 1);
  const candidates = [next, nextExport].filter((i) => i > start);
  const end = candidates.length ? Math.min(...candidates) : source.length;
  return source.slice(start, end);
}

/** composer-ui 路由输入便捷构造：缺省三项全空闲。 */
function routeInput(over: Partial<Parameters<typeof import('../src/shared/composer-ui').resolveComposerSendRoute>[0]> = {}) {
  return {
    queueEnabled: true,
    queueToggleOn: false,
    foregroundRunning: false,
    hasRunningBackgroundTasks: false,
    hasQueuedOrCountdownTasks: false,
    hasDraftText: true,
    hasDraftAttachments: false,
    ...over,
  };
}

async function main(): Promise<void> {
console.log('=== P4 · A 组 resolveComposerSendRoute / resolveComposerSlotAction 纯函数直测 ===');

type ComposerUi = typeof import('../src/shared/composer-ui');
let ui: ComposerUi | null | undefined;
async function loadUi(): Promise<ComposerUi | null> {
  if (ui === undefined) {
    try { ui = await import('../src/shared/composer-ui'); }
    catch { ui = null; }
  }
  return ui;
}

// ── P4-TC03（队列未亮 + 主会话空闲〔含后台子任务运行中〕→ direct_send）──
await check('P4-TC03 队列未亮主会话空闲（含后台子任务运行中）→ direct_send（仅因后台子任务误入队必红）', async () => {
  const m = await loadUi();
  assert.ok(m, 'src/shared/composer-ui.ts 模块不存在或装载失败');
  assert.ok(typeof m.resolveComposerSendRoute === 'function', '缺 resolveComposerSendRoute 纯函数');
  // 全空闲直发。
  assert.equal(m.resolveComposerSendRoute(routeInput({})), 'direct_send');
  // 主会话空闲但存在运行中后台子任务：队列未亮绝不吞进队列（条件 b 不参与未亮分支）。
  assert.equal(m.resolveComposerSendRoute(routeInput({ hasRunningBackgroundTasks: true })), 'direct_send');
  // 附件-only 草稿同样直发。
  assert.equal(m.resolveComposerSendRoute(routeInput({ hasDraftText: false, hasDraftAttachments: true })), 'direct_send');
});

// ── P4-TC04（队列未亮 + 前台运行中 → steer）──
await check('P4-TC04 队列未亮主会话前台运行中 → steer（旧逻辑自动入队/静默丢弃必红）', async () => {
  const m = await loadUi();
  assert.ok(m, 'composer-ui 模块装载失败');
  assert.equal(m.resolveComposerSendRoute(routeInput({ foregroundRunning: true })), 'steer');
  // 前台忙 + 后台子任务同时在跑：未亮仍 steer（不因条件 b 升级入队）。
  assert.equal(m.resolveComposerSendRoute(routeInput({ foregroundRunning: true, hasRunningBackgroundTasks: true })), 'steer');
  // 前台忙 + 队列已有未暂停 pending（引擎 countdown/running 中）：未亮仍 steer，不误入队。
  assert.equal(m.resolveComposerSendRoute(routeInput({ foregroundRunning: true, hasQueuedOrCountdownTasks: true })), 'steer');
});

// ── P4-TC05（队列亮 + 前台运行中〔条件 a〕→ enqueue）──
await check('P4-TC05 队列亮 + 主会话前台运行中（条件 a）→ enqueue（不触发 Steer 必红）', async () => {
  const m = await loadUi();
  assert.ok(m, 'composer-ui 模块装载失败');
  assert.equal(m.resolveComposerSendRoute(routeInput({ queueToggleOn: true, foregroundRunning: true })), 'enqueue');
});

// ── P4-TC06（队列亮 + 后台子任务运行中〔条件 b〕→ enqueue）──
await check('P4-TC06 队列亮 + 主会话空闲但后台子任务运行中（条件 b）→ enqueue（仅看 sending 漏检必红）', async () => {
  const m = await loadUi();
  assert.ok(m, 'composer-ui 模块装载失败');
  assert.equal(m.resolveComposerSendRoute(routeInput({ queueToggleOn: true, hasRunningBackgroundTasks: true })), 'enqueue');
});

// ── P4-TC07（队列亮 + 队列已有 pending/countdown〔条件 c〕→ enqueue）──
await check('P4-TC07 队列亮 + 队列已有 pending 或 countdown 项（条件 c）→ enqueue（漏检插队必红）', async () => {
  const m = await loadUi();
  assert.ok(m, 'composer-ui 模块装载失败');
  assert.equal(m.resolveComposerSendRoute(routeInput({ queueToggleOn: true, hasQueuedOrCountdownTasks: true })), 'enqueue');
});

// ── P4-TC08（队列亮 + 三项全空闲 → direct_send）──
await check('P4-TC08 队列亮 + 三项全空闲 → direct_send（无脑入队倒计时必红）', async () => {
  const m = await loadUi();
  assert.ok(m, 'composer-ui 模块装载失败');
  assert.equal(m.resolveComposerSendRoute(routeInput({ queueToggleOn: true })), 'direct_send');
  // queueEnabled=false 时 toggleOn 残留 true：effectiveQueueOn 仍关 → 未亮语义（空闲直发）。
  assert.equal(m.resolveComposerSendRoute(routeInput({ queueEnabled: false, queueToggleOn: true })), 'direct_send');
  // queueEnabled=false + 前台忙 → steer（TC02 常态路由面）。
  assert.equal(m.resolveComposerSendRoute(routeInput({ queueEnabled: false, foregroundRunning: true })), 'steer');
});

// ── 路由真值表补充边界（disabled / edit_submit 优先级）──
await check('P4-路由边界 无草稿 → disabled；isEditingValidTarget → edit_submit（优先于一切路由）', async () => {
  const m = await loadUi();
  assert.ok(m, 'composer-ui 模块装载失败');
  // 无草稿恒 disabled（队列亮/忙/空闲全部组合）。
  assert.equal(m.resolveComposerSendRoute(routeInput({ hasDraftText: false })), 'disabled');
  assert.equal(m.resolveComposerSendRoute(routeInput({ hasDraftText: false, hasDraftAttachments: false, queueToggleOn: true, foregroundRunning: true })), 'disabled');
  // 编辑态合法目标 → edit_submit（优先于 enqueue/steer）。
  assert.equal(m.resolveComposerSendRoute(routeInput({ isEditingValidTarget: true, queueToggleOn: true, foregroundRunning: true })), 'edit_submit');
  // 编辑态但无草稿仍 disabled。
  assert.equal(m.resolveComposerSendRoute(routeInput({ hasDraftText: false, isEditingValidTarget: true })), 'disabled');
});

// ── P4-TC16（并发态路由面：首条直发置运行态后次条命中条件 a）──
await check('P4-TC16 连发两条路由面：首条直发（全空闲）+ 次条（前台已运行）命中条件 a 入队，无竞态双直发', async () => {
  const m = await loadUi();
  assert.ok(m, 'composer-ui 模块装载失败');
  // 首 条：队列亮、三项全空闲 → direct_send。
  const first = m.resolveComposerSendRoute(routeInput({ queueToggleOn: true }));
  assert.equal(first, 'direct_send');
  // 次 条：同一瞬面前台已进入运行态（direct_send 占坑置 running）→ enqueue。
  const second = m.resolveComposerSendRoute(routeInput({ queueToggleOn: true, foregroundRunning: true }));
  assert.equal(second, 'enqueue');
  // 次条在「sending 已置位但引擎快照未及」窗口（后台/队列派生仍假、前台真）也命中入队——
  // 条件 a 由 foregroundRunning 单独成立，渲染层 sending→foregroundRunning 派生即守此窗。
  assert.equal(m.resolveComposerSendRoute(routeInput({ queueToggleOn: true, foregroundRunning: true, hasRunningBackgroundTasks: false, hasQueuedOrCountdownTasks: false })), 'enqueue');
});

// ── resolveComposerSlotAction 5 态全边界（TC04/TC05/TC09 槽位面）──
await check('P4-slotAction 5 态合法集与编辑态分支：send-ready/send-disabled 按草稿派生', async () => {
  const m = await loadUi();
  assert.ok(m, 'composer-ui 模块装载失败');
  assert.ok(typeof m.resolveComposerSlotAction === 'function', '缺 resolveComposerSlotAction 纯函数');
  const LEGAL = new Set(['send-disabled', 'send-ready', 'steer', 'enqueue', 'abort']);
  // 编辑态：有草稿 send-ready / 无草稿 send-disabled（不经 abort/steer）。
  assert.equal(m.resolveComposerSlotAction(routeInput({ isEditingValidTarget: true }) as never), 'send-ready');
  assert.equal(m.resolveComposerSlotAction(routeInput({ hasDraftText: false, isEditingValidTarget: true }) as never), 'send-disabled');
  // 空闲：无草稿 send-disabled；有草稿非 enqueue → send-ready。
  assert.equal(m.resolveComposerSlotAction(routeInput({}) as never), 'send-ready');
  assert.equal(m.resolveComposerSlotAction(routeInput({ hasDraftText: false }) as never), 'send-disabled');
  // 空闲 + 队列亮路由 enqueue（条件命中时槽位也呈 enqueue 态——title/aria 同步面）。
  assert.equal(m.resolveComposerSlotAction(routeInput({ queueToggleOn: true, foregroundRunning: true }) as never), 'enqueue');
  for (const out of [
    m.resolveComposerSlotAction(routeInput({}) as never),
    m.resolveComposerSlotAction(routeInput({ hasDraftText: false }) as never),
    m.resolveComposerSlotAction(routeInput({ isEditingValidTarget: true }) as never),
  ]) {
    assert.ok(LEGAL.has(out as string), `输出 ${String(out)} 越出 5 态合法集`);
  }
});

await check('P4-slotAction 前台运行分支：无草稿 abort；有草稿按路由返 steer/enqueue', async () => {
  const m = await loadUi();
  assert.ok(m, 'composer-ui 模块装载失败');
  // 前台运行 + 无草稿 → abort（中断钮原地接管）。
  assert.equal(m.resolveComposerSlotAction(routeInput({ hasDraftText: false, foregroundRunning: true }) as never), 'abort');
  // 前台运行 + 有草稿 + 队列未亮（路由 steer）→ steer。
  assert.equal(m.resolveComposerSlotAction(routeInput({ foregroundRunning: true }) as never), 'steer');
  // 前台运行 + 有草稿 + 队列亮（路由 enqueue）→ enqueue。
  assert.equal(m.resolveComposerSlotAction(routeInput({ queueToggleOn: true, foregroundRunning: true }) as never), 'enqueue');
  // 全组合性质：输出恒在 5 态合法集内。
  const LEGAL = new Set(['send-disabled', 'send-ready', 'steer', 'enqueue', 'abort']);
  for (const queueToggleOn of [false, true]) {
    for (const foregroundRunning of [false, true]) {
      for (const hasDraftText of [false, true]) {
        const out = m.resolveComposerSlotAction(routeInput({ queueToggleOn, foregroundRunning, hasDraftText }) as never);
        assert.ok(LEGAL.has(out as string), `组合 (${queueToggleOn},${foregroundRunning},${hasDraftText}) 输出 ${String(out)} 越界`);
      }
    }
  }
});

// ── 既有导出保留（P8 复用红线：formatModelTriggerDisplay/getAbortHintText/中断充能零触碰）──
await check('P4-既有导出保留 formatModelTriggerDisplay/isAbortChargeMidpoint/getAbortHintText/resolveComposerPrimaryAction 不动', async () => {
  const m = await loadUi();
  assert.ok(m, 'composer-ui 模块装载失败');
  assert.equal(typeof m.formatModelTriggerDisplay, 'function');
  assert.equal(typeof m.isAbortChargeMidpoint, 'function');
  assert.equal(typeof m.getAbortHintText, 'function');
  assert.equal(typeof m.resolveComposerPrimaryAction, 'function');
  assert.equal(typeof m.resolveWorkspaceTriggerDisplay, 'function');
  assert.equal(m.ABORT_CHARGE_MIDPOINT_PCT, 45);
  // 既有 U2 4 态函数行为回归抽查（改动不得波及）。
  assert.equal(m.resolveComposerPrimaryAction({ sending: false, queueEnabled: false, hasDraftText: true, hasDraftAttachments: false }), 'send-ready');
  assert.equal(m.resolveComposerPrimaryAction({ sending: true, queueEnabled: false, hasDraftText: true, hasDraftAttachments: false }), 'abort');
});

console.log('\n=== P4 · B 组 SessionToolbar / ChatInput / ChatPage / task-queue-engine 结构契约 ===');

// ── P4-TC01（queueEnabled=true 权限钮旁渲染显式【队列】切换钮）──
await check('P4-TC01 SessionToolbar 渲染 queue-mode-toggle：v-if="queueEnabled && !editing" + toggleQueue emit + aria-pressed + 图标 + 「队列」文字', async () => {
  assert.ok(st, 'SessionToolbar.vue 不存在');
  assert.ok(/v-if="queueEnabled && !editing"/.test(st), '队列按钮容器缺 v-if="queueEnabled && !editing"');
  assert.ok(st.includes('data-testid="queue-mode-toggle"'), '缺 queue-mode-toggle testid');
  assert.ok(st.includes('ctl__btn--queue-active'), '缺亮起态 class ctl__btn--queue-active');
  assert.ok(/:aria-pressed="queueToggleOn \? 'true' : 'false'"/.test(st), '缺 aria-pressed 绑定');
  assert.ok(st.includes("@click=\"emit('toggleQueue')\""), '缺 toggleQueue emit 点击');
  assert.ok(st.includes('toggleQueue: [];'), '缺 toggleQueue emit 声明');
  assert.ok(st.includes('队列'), '按钮缺「队列」文字');
  assert.ok(/ctl__btn-icon[\s\S]{0,200}M4 6h16 M4 12h12 M4 18h8 M17 15l3 3-3 3/.test(st), '队列按钮缺计划钉扎 svg path（M4 6h16…M17 15l3 3-3 3）');
});

// ── P4-TC01/TC02 title 文案 + 亮起态视觉（语义 token + color-mix）──
await check('P4-TC01/TC02 队列按钮 title 双态文案 + --queue-active 样式走 --color-accent/-strong + color-mix 柔底', async () => {
  assert.ok(st.includes('队列模式已开启：上个任务未完成或已有排队项时自动加入队列（点击关闭）'), '缺亮起态 title 文案');
  assert.ok(st.includes('点击开启队列模式：将下一条消息排入任务队列'), '缺未亮态 title 文案');
  const cssAt = st.indexOf('<style scoped>');
  const css = cssAt > -1 ? st.slice(cssAt) : '';
  assert.ok(css.includes('.ctl__btn--queue-active'), '缺 .ctl__btn--queue-active 样式规则');
  const ruleAt = css.indexOf('.ctl__btn--queue-active');
  const rule = css.slice(ruleAt, css.indexOf('}', ruleAt));
  assert.ok(rule.includes('var(--color-accent)') || rule.includes('var(--color-accent-strong)'), '亮起态未走语义 accent token');
  assert.ok(rule.includes('color-mix(in srgb, var(--color-accent)'), '亮起态柔底未走 color-mix(in srgb, var(--color-accent)…)');
  assert.ok(!/[0-9a-fA-F]{3,8}\b/.test(rule.replace(/color-mix[^;]*/g, '')), '亮起态样式出现裸 hex（token 纪律）');
});

// ── P4-TC02（queueEnabled=false 不渲染按钮；路由常态）──
await check('P4-TC02 队列总开关关闭隐藏按钮：v-if 门控 queueEnabled + 复位由 ChatPage watch 承担（路由面见 TC03/TC04 断言）', async () => {
  assert.ok(st, 'SessionToolbar.vue 不存在');
  // 按钮渲染被 queueEnabled && !editing 单点门控——queueEnabled=false 时整块不进 DOM。
  const at = st.indexOf('v-if="queueEnabled && !editing"');
  assert.ok(at > -1, '缺 queueEnabled 门控');
  // 门控块内不出现无条件渲染的第二个队列按钮。
  const seg = st.slice(at, st.indexOf('</div>', at));
  assert.ok(seg.includes('queue-mode-toggle'), '门控块内缺 queue-mode-toggle（门控钉错块）');
});

// ── P4-TC06 前置（附件钮解除 sending 锁，仅桥接只读禁用；ContextButton 保留）──
await check('P4-附件钮解锁：附件钮禁用源为桥接只读（bridgeLocked 派生）+ ContextButton :disabled="sending" 保留（恰 1 处 sending 禁用）', async () => {
  assert.ok(st, 'SessionToolbar.vue 不存在');
  const attachAt = st.indexOf('class="ctl__btn attachment-add-btn"');
  assert.ok(attachAt > -1, '缺附件按钮');
  const attachSeg = st.slice(st.lastIndexOf('<button', attachAt), st.indexOf('</button>', attachAt));
  assert.ok(/:disabled="[A-Za-z]*[Bb]ridgeLocked"/.test(attachSeg), '附件钮未改为桥接只读禁用（bridgeLocked 派生）');
  assert.ok(!attachSeg.includes(':disabled="sending"'), '附件钮仍锁 sending（运行中带图引导/带附件入队断链）');
  // ContextButton 禁用保留：sending 禁用计数恰 1（原 2：附件+上下文；附件解锁后仅上下文）。
  const count = (st.match(/:disabled="sending"/g) ?? []).length;
  assert.equal(count, 1, `sending 禁用计数 ${count} ≠ 1（附件解锁后仅 ContextButton 保留）`);
});

// ── P4-TC04/TC05（ChatInput steerMode prop + title 三态）──
await check('P4-TC04/TC05 ChatInput 新增 steerMode 可选 prop + 发送钮 title 三态分流（enqueue/steer/默认）', async () => {
  assert.ok(ci, 'ChatInput.vue 不存在');
  assert.ok(/steerMode\?: boolean;/.test(ci), 'ChatInput props 缺可选 steerMode?: boolean');
  assert.ok(ci.includes("'加入队列（Enter）；Shift+Enter 换行'"), '缺入队态 title 文案');
  assert.ok(ci.includes("'中途引导（Enter）；Shift+Enter 换行'"), '缺引导态 title 文案');
  assert.ok(ci.includes("'发送（Enter）；Shift+Enter 换行'"), '缺默认态 title 文案');
  // 三态分流形态：enqueueMode ? 入队 : steerMode ? 引导 : 发送。
  assert.ok(/enqueueMode \? '[^']+' : steerMode \? '[^']+' : '[^']+'/.test(ci), 'title 未按 enqueueMode→steerMode→默认三态分流');
  // 既有红线：裸 button 样式块零触碰（34×34 / 9px 圆角保留）。
  assert.ok(ci.includes('border-radius: 9px'), 'ChatInput 裸 button 样式块被触碰（红线）');
});

// ── P4 defineExpose focus（P7 复用面）──
await check('P4 ChatInput defineExpose({ insertTextAtSelection, focus })：既有 insertTextAtSelection 保留 + 新增 focus', async () => {
  assert.ok(ci, 'ChatInput.vue 不存在');
  assert.ok(ci.includes('defineExpose({ insertTextAtSelection'), 'defineExpose 缺 insertTextAtSelection');
  assert.ok(/defineExpose\(\{ insertTextAtSelection, focus \}\)/.test(ci), 'defineExpose 未按 { insertTextAtSelection, focus } 形态暴露 focus');
  assert.ok(/function focus\(\)/.test(ci) || /const focus = / .test(ci) || /function focus\s*\(/.test(ci), '缺 focus() 实现');
});

// ── P4-TC09（chatInputDisabled 不再锁死输入框）──
await check('P4-TC09 ChatPage chatInputDisabled 收窄为 queueRecovering：旧字面 (sending && !queueEnabled) 移除', async () => {
  assert.ok(cp, 'ChatPage.vue 不存在');
  assert.ok(cp.includes(':disabled="chatInputDisabled"'), 'ChatInput 绑定须为 :disabled="chatInputDisabled"');
  assert.ok(!cp.includes('sending.value && !queueEnabled.value'), '旧锁死字面 sending.value && !queueEnabled.value 仍在 chatInputDisabled（必红）');
  const idx = cp.indexOf('const chatInputDisabled = computed');
  assert.ok(idx > -1, 'ChatPage 缺 chatInputDisabled computed');
  const body = cp.slice(idx, cp.indexOf(');', idx));
  assert.ok(body.includes('queueRecovering.value'), 'chatInputDisabled 须保留 queueRecovering（恢复门仍生效）');
});

// ── P4-TC10（桥接只读锁门禁不被解锁）──
// round-001 B7 批撞钉最小同步（R1-P1-10/P1-12 / B2+B5 批申报变更）：handleSend 签名增 opts
// 参数，锚点随签名收窄为前缀形态；bridgeLocked 早退断言语义不变。
await check('P4-TC10 桥接只读门禁维持：bridgeLocked v-if 仍收起输入区（ChatPage 结构零触碰）+ handleSend bridgeLocked 早退保留', async () => {
  assert.ok(cp, 'ChatPage.vue 不存在');
  assert.ok(/v-if="bridgeLocked" class="bridge-lock"/.test(cp), '桥接只读提示条缺失');
  assert.ok(cp.indexOf('<template v-else>', cp.indexOf('class="bridge-lock"')) > -1, '桥接分支结构破坏');
  const sendAt = cp.indexOf('async function handleSend(');
  const sendBody = cp.slice(sendAt, cp.indexOf('}', cp.indexOf('if (!store.activeSession) return;', sendAt)));
  assert.ok(sendBody.includes('if (bridgeLocked.value) return;'), 'handleSend 缺 bridgeLocked 早退（桥接只读门禁被绕过）');
});

// ── P4-TC11（队列恢复门禁不被绕过）──
await check('P4-TC11 队列恢复门禁维持：queueRecovering 判据绑定 overviewReadyBySession（!== true 未过门）且 chatInputDisabled 含 queueRecovering', async () => {
  assert.ok(cp, 'ChatPage.vue 不存在');
  const idx = cp.indexOf('const queueRecovering = computed');
  assert.ok(idx > -1, 'ChatPage 缺 queueRecovering computed');
  const body = cp.slice(idx, cp.indexOf(');', idx));
  assert.ok(body.includes('taskStore.overviewReadyBySession'), 'queueRecovering 未读恢复门字段');
  assert.ok(body.includes('!== true'), '恢复判定须为 ready !== true');
  const disIdx = cp.indexOf('const chatInputDisabled = computed');
  const disBody = cp.slice(disIdx, cp.indexOf(');', disIdx));
  assert.ok(disBody.includes('queueRecovering.value'), 'chatInputDisabled 未含 queueRecovering（恢复门被绕过）');
});

// ── P4-TC14（queueToggleOn 纯用户显式开关 + watch(queueEnabled) 复位 + @toggle-queue 原地翻转）──
// R1-P1-09（2026-12-03 round1 评审）：恢复计划 P4.1-4 字面形态 const queueToggleOn = ref(false)——
// 旧「manualQueueToggleOn ∪ hasQueuedOrCountdownTasks」派生把引擎 running 也并入选单态，【队列】钮
// 一旦引擎运转即强行点亮且点击关不掉，运行中 Steer（P4-TC04/P5-TC01）在真实 UI 完全不可达。
// 本断言反向钉死：不得存在 manualQueueToggleOn、不得 computed 派生、排单态派生不得含 running。
await check('P4-TC14/R1-P1-09 queueToggleOn 纯显式 ref(false)：watch(queueEnabled) 关闭复位 + @toggle-queue 原地翻转；不得被 hasQueuedOrCountdownTasks/queueState 强制拉亮', async () => {
  assert.ok(cp, 'ChatPage.vue 不存在');
  // 恢复纯显式开关单一事实源。
  assert.ok(/const queueToggleOn = ref\(false\);/.test(cp), 'ChatPage 缺 const queueToggleOn = ref(false);（纯显式开关未恢复）');
  // watch(queueEnabled) 关闭复位：残留亮起态会在总开关重开后误入队（TC14 回归点）。
  assert.ok(/watch\(queueEnabled, \(on\) => \{[\s\S]{0,120}if \(!on\) queueToggleOn\.value = false;[\s\S]{0,40}\}\);/.test(cp), '缺 watch(queueEnabled) 关闭复位 queueToggleOn=false');
  // 负断言：旧 bug 形态（manual ref + ∪ 排单态 computed 派生）必须彻底移除。
  assert.ok(!cp.includes('manualQueueToggleOn'), 'manualQueueToggleOn 残留（R1-P1-09 bug 形态未清除）');
  assert.ok(!/queueToggleOn\s*=\s*computed</.test(cp) && !/const queueToggleOn = computed\(/.test(cp), 'queueToggleOn 不得为 computed 派生（被 hasQueuedOrCountdownTasks 强制拉亮的 bug 形态回潮）');
  // 排单态派生不得含引擎 running 判据（运行中 Steer 可达性：R1-P1-09 核心反例，混入必红）。
  const qIdx = cp.indexOf('const hasQueuedOrCountdownTasks = computed');
  assert.ok(qIdx > -1, 'ChatPage 缺 hasQueuedOrCountdownTasks computed');
  const qBody = cp.slice(qIdx, cp.indexOf('\n});', qIdx));
  assert.ok(!qBody.includes("'running'"), "hasQueuedOrCountdownTasks 混入 status === 'running'（运行中发送被强制入队、Steer 封死——R1-P1-09 反例必红）");
  // SessionToolbar 接线：queue-toggle-on 单向展示 + @toggle-queue 原地翻转纯 ref。
  assert.ok(/:queue-toggle-on="queueToggleOn"/.test(cp), 'ChatPage 未向 SessionToolbar 传 :queue-toggle-on');
  assert.ok(/:queue-enabled="queueEnabled"/.test(cp), 'ChatPage 未向 SessionToolbar 传 :queue-enabled');
  assert.ok(/@toggle-queue="queueToggleOn = !queueToggleOn"/.test(cp), 'ChatPage @toggle-queue 须原地翻转 queueToggleOn 纯 ref');
});

// ── R1-P1-10（单槽发送钮与中断钮统一绑定 slotAction 为单一真相源）──
await check('R1-P1-10 单槽统一绑定 slotAction：showAbortControl=slotAction===\'abort\' + :enqueue-mode/:steer-mode 绑 slotAction + sendRoute/slotAction 均传 isEditingValidTarget；primaryAction 消费移除', async () => {
  assert.ok(cp, 'ChatPage.vue 不存在');
  // showAbortControl 以 slotAction 为单一真相源（旧 primaryAction === 'abort' 形态必红）。
  assert.ok(/const showAbortControl = computed\(\(\) => slotAction\.value === 'abort'\);/.test(cp), "showAbortControl 须为 computed(() => slotAction.value === 'abort')（关闭队列运行中发送钮消失缺陷回潮）");
  // ChatInput 槽位三态统一绑定 slotAction（tooltip 与实际分流同源防漂移）。
  assert.ok(/:enqueue-mode="slotAction === 'enqueue'"/.test(cp), ":enqueue-mode 须绑定 slotAction === 'enqueue'（运行中引导被误标「加入队列」缺陷回潮）");
  assert.ok(/:steer-mode="slotAction === 'steer'"/.test(cp), ':steer-mode 须绑定 slotAction === \'steer\'');
  assert.ok(/:hide-send="showAbortControl"/.test(cp), ':hide-send 仍绑 showAbortControl');
  // sendRoute 与 slotAction 均传 isEditingValidTarget（编辑态提交 edit_submit / 失效降级路由可达面）。
  const routeIdx = cp.indexOf('const sendRoute = computed');
  assert.ok(routeIdx > -1, 'ChatPage 缺 sendRoute computed');
  const routeBody = cp.slice(routeIdx, cp.indexOf('\n}));', routeIdx));
  const slotIdx = cp.indexOf('const slotAction = computed');
  assert.ok(slotIdx > -1, 'ChatPage 缺 slotAction computed');
  const slotBody = cp.slice(slotIdx, cp.indexOf('\n}));', slotIdx));
  const editingBinding = 'isEditingValidTarget: Boolean(activeEdit.value && !activeEdit.value.invalid)';
  assert.ok(routeBody.includes(editingBinding), 'sendRoute 未传 isEditingValidTarget（编辑提交路由断链）');
  assert.ok(slotBody.includes(editingBinding), 'slotAction 未传 isEditingValidTarget（编辑态槽位呈 abort 顶掉提交钮缺陷回潮）');
  // 旧 4 态主操作派生不再被 ChatPage 消费（shared 导出保留供 U2 契约卷直测，ChatPage 单真相源）。
  assert.ok(!cp.includes('resolveComposerPrimaryAction'), 'ChatPage 仍消费 resolveComposerPrimaryAction（primaryAction/slotAction 双真相源并存）');
  assert.ok(!/const primaryAction = computed/.test(cp), 'primaryAction computed 残留（未消费死状态）');
});

// ── R1-P2-06（armFromUserAction 后台运行期假倒计时）──
await check('R1-P2-06 armFromUserAction 守卫改 isAnyTurnInFlight：后台驻留（background_waiting）期点「恢复」不再起假倒计时', async () => {
  assert.ok(engine, 'task-queue-engine.ts 不存在');
  const body = fnBody(engine, 'export function armFromUserAction');
  assert.ok(body, '缺 armFromUserAction 函数体');
  assert.ok(body.includes('isAnyTurnInFlight('), 'armFromUserAction 未用全量谓词 isAnyTurnInFlight（漏检活跃后台任务——后台运行期起假倒计时再被弹回 standby）');
  assert.ok(!body.includes('getActiveProcess('), 'armFromUserAction 仍用 getActiveProcess（background_waiting 判否——假倒计时缺陷回潮）');
  // 守卫先于 startCountdown（命中即早退，不得先起计时再回收）。
  const guardAt = body.indexOf('isAnyTurnInFlight(');
  const startAt = body.indexOf('startCountdown(');
  assert.ok(startAt > -1 && guardAt < startAt, 'armFromUserAction 守卫未先于 startCountdown');
});

// ── R1-P1-06（runTaskNow/spawnForTask 覆写 background_waiting 泄漏孤儿进程根治）──
await check('R1-P1-06 popExecute 出队遇驻留后台 entry：配置兼容复用驻留流（push + beginResidingTurn 不杀后台任务），不兼容/push 失败先 killProcessAndWait 停稳再 spawnForTask', async () => {
  assert.ok(engine, 'task-queue-engine.ts 不存在');
  const body = fnBody(engine, 'async function popExecute');
  assert.ok(body, '缺 popExecute 函数体');
  assert.ok(body.includes('getResidingBackgroundEntry('), 'popExecute 未检测驻留后台 entry（直接 spawnForTask 静默覆写 background_waiting——孤儿进程泄漏缺陷在位）');
  assert.ok(body.includes('beginResidingTurn('), 'popExecute 缺驻留复用推进（beginResidingTurn）');
  assert.ok(body.includes('.push('), 'popExecute 缺驻留流复用注入（streamingPrompt.push）');
  // 驻留检测与停稳兜底均须先于 spawnForTask。
  const resideAt = body.indexOf('getResidingBackgroundEntry(');
  const spawnAt = body.indexOf('spawnForTask(');
  const killAt = body.indexOf('killProcessAndWait(');
  assert.ok(spawnAt > -1 && resideAt < spawnAt, '驻留检测未先于 spawnForTask');
  assert.ok(killAt > -1 && killAt < spawnAt, '缺 killProcessAndWait 停稳兜底（配置不兼容/push 失败必须先停稳再 spawn）');
});

await check('R1-P1-06 spawnForChat/spawnForTask 兜底防线：entries.set 前 blocking 处 background_waiting → clearIdleCloseTimer + settleOrphanedBackgroundTasks + abortEntry（零静默覆写）', async () => {
  const sdkBackend = readRel('src/main/modules/sdk-backend.ts');
  assert.ok(sdkBackend, 'src/main/modules/sdk-backend.ts 不存在');
  for (const fn of ['export function spawnForChat(', 'export function spawnForTask(']) {
    const start = sdkBackend.indexOf(fn);
    assert.ok(start > -1, `sdk-backend 缺 ${fn.trim()}`);
    let end = sdkBackend.indexOf('\nexport function', start + fn.length);
    if (end === -1) end = sdkBackend.length;
    const body = sdkBackend.slice(start, end);
    const setAt = body.indexOf('entries.set(sessionId, entry)');
    assert.ok(setAt > -1, `${fn.trim()} 缺 entries.set(sessionId, entry)`);
    const guardAt = body.indexOf("blocking.state === 'background_waiting'");
    assert.ok(guardAt > -1 && guardAt < setAt, `${fn.trim()} entries.set 前缺 background_waiting 兜底防线（静默覆写泄漏孤儿进程）`);
    assert.ok(body.includes('clearIdleCloseTimer(blocking)'), `${fn.trim()} 兜底未清 blocking.idleCloseTimer（旧空等计时器迟到误杀新进程）`);
    assert.ok(body.includes('settleOrphanedBackgroundTasks(sessionId, mainWindow, blocking)'), `${fn.trim()} 兜底未合成孤儿后台任务终态通知`);
    assert.ok(body.includes('abortEntry(blocking)'), `${fn.trim()} 兜底未中止旧 entry`);
  }
});

// ── P4-TC17 前置（ChatPage 派生：hasRunningBackgroundTasks 主进程快照 / hasQueuedOrCountdownTasks 未知保守）──
await check('P4-TC17 ChatPage 派生 hasRunningBackgroundTasks（sessionStore 主进程快照）+ hasQueuedOrCountdownTasks（pending/countdown/未知保守）', async () => {
  assert.ok(cp, 'ChatPage.vue 不存在');
  const bgIdx = cp.indexOf('const hasRunningBackgroundTasks = computed');
  assert.ok(bgIdx > -1, 'ChatPage 缺 hasRunningBackgroundTasks computed');
  const bgBody = cp.slice(bgIdx, cp.indexOf(');', bgIdx));
  assert.ok(bgBody.includes('sessionStore') || bgBody.includes('store.activeBackgroundTaskCount') || bgBody.includes('activeBackgroundTaskCount'), 'hasRunningBackgroundTasks 未来自 sessionStore 主进程快照');
  const qIdx = cp.indexOf('const hasQueuedOrCountdownTasks = computed');
  assert.ok(qIdx > -1, 'ChatPage 缺 hasQueuedOrCountdownTasks computed');
  const qBody = cp.slice(qIdx, cp.indexOf(');', qIdx));
  assert.ok(qBody.includes('countdown') || qBody.includes("'countdown'"), 'hasQueuedOrCountdownTasks 缺 countdown 判据');
  assert.ok(qBody.includes('paused') || qBody.includes('!t.paused'), 'hasQueuedOrCountdownTasks 缺未暂停 pending 判据');
  assert.ok(qBody.includes('queueStateKnown') || qBody.includes('未知'), 'hasQueuedOrCountdownTasks 缺队列状态未知保守侧');
});

// ── P4 handleSend 严格委托 resolveComposerSendRoute（TC03..TC08/TC16 分发面）──
await check('P4 handleSend 严格委托 resolveComposerSendRoute：edit_submit/enqueue/steer/direct_send 四分支分发', async () => {
  assert.ok(cp, 'ChatPage.vue 不存在');
  assert.ok(cp.includes("from '../../shared/composer-ui'"), 'ChatPage 未从 composer-ui 导入');
  // 单源委托形态：sendRoute computed 调 resolveComposerSendRoute（唯一调用点），handleSend
  // 消费 sendRoute.value 分发——路由判定不经第二实现。
  assert.ok(/const sendRoute = computed\(\(\) => resolveComposerSendRoute\(\{/.test(cp), 'ChatPage 缺 sendRoute computed 委托 resolveComposerSendRoute');
  const sendAt = cp.indexOf('async function handleSend(');
  assert.ok(sendAt > -1, 'ChatPage 缺 handleSend');
  const sendBody = cp.slice(sendAt, cp.indexOf('\n}', sendAt));
  assert.ok(sendBody.includes('sendRoute.value'), 'handleSend 未消费 sendRoute.value（单源路由断链）');
  assert.ok((cp.match(/resolveComposerSendRoute\(/g) ?? []).length === 1, 'resolveComposerSendRoute 调用点不止一处（单源破坏）');
  assert.ok(sendBody.includes("route === 'enqueue'"), 'handleSend 缺 enqueue 分支');
  assert.ok(sendBody.includes("route === 'steer'"), 'handleSend 缺 steer 分支');
  assert.ok(sendBody.includes("'direct_send'") || sendBody.includes('direct_send'), 'handleSend 缺 direct_send 分支');
  assert.ok(sendBody.includes("route === 'edit_submit'") || sendBody.includes('edit_submit'), 'handleSend 缺 edit_submit 分支');
  assert.ok(sendBody.includes('steerMessage(') || cp.includes('steerMessage'), 'steer 分支未走 steerMessage 通道');
  assert.ok(sendBody.includes('taskStore.addTask(') || cp.includes('taskStore.addTask('), 'enqueue 分支未走 taskStore.addTask');
  // ChatInput 接线：steer-mode / enqueue-mode 同一派生源（slotAction/route）。
  assert.ok(/:steer-mode="/.test(cp), 'ChatPage 未向 ChatInput 传 :steer-mode');
});

// ── P4-TC12（armAfterTurn 后台守卫：后台任务未结不启动倒计时 → standby）──
await check('P4-TC12 armAfterTurn 守卫 hasActiveBackgroundTasks：后台未结不 startCountdown → standby（standbyReason=null, countdownRemaining=0）+ emitStateChanged', async () => {
  assert.ok(engine, 'task-queue-engine.ts 不存在');
  const body = fnBody(engine, 'function armAfterTurn');
  assert.ok(body, '缺 armAfterTurn 函数体');
  assert.ok(body.includes('hasActiveBackgroundTasks('), 'armAfterTurn 未接 hasActiveBackgroundTasks 守卫');
  assert.ok(body.includes("state.status = 'standby'"), '守卫命中分支未收口 standby');
  assert.ok(body.includes('standbyReason = null'), '守卫命中分支未清 standbyReason');
  assert.ok(body.includes('countdownRemaining = 0'), '守卫命中分支未清 countdownRemaining');
  assert.ok(body.includes('emitStateChanged('), '守卫命中分支未广播状态');
  // 守卫须先于 startCountdown（倒计时不得在后台未结时启动）。
  const guardAt = body.indexOf('hasActiveBackgroundTasks(');
  const startAt = body.indexOf('startCountdown(');
  assert.ok(startAt > -1 && guardAt < startAt, '守卫未先于 startCountdown（后台未结仍启动倒计时）');
});

// ── P4-TC13（armAfterBackgroundIdle：后台全部收口后恢复倒计时）──
await check('P4-TC13 新增导出 armAfterBackgroundIdle(sessionId, mainWindow)：后台归零后按 armFromUserAction/倒计时恢复自动出队（队列不永久饿死）', async () => {
  assert.ok(engine, 'task-queue-engine.ts 不存在');
  assert.ok(engine.includes('export function armAfterBackgroundIdle'), '缺导出 armAfterBackgroundIdle');
  const body = fnBody(engine, 'export function armAfterBackgroundIdle');
  assert.ok(body, '缺 armAfterBackgroundIdle 函数体');
  // 守卫：后台任务仍有残留不计时（防与 armAfterTurn 守卫竞态）；空闲则起倒计时。
  assert.ok(body.includes('hasActiveBackgroundTasks('), 'armAfterBackgroundIdle 缺后台残留守卫（归零瞬间撞上运行中后台任务）');
  assert.ok(body.includes('startCountdown('), 'armAfterBackgroundIdle 未恢复倒计时（队列饿死）');
});

// ── P4-TC12 补强（evaluateDispatch 同守卫）──
await check('P4-TC12 补强 evaluateDispatch 守卫（isAnyTurnInFlight 全量谓词含 hasActiveBackgroundTasks，防归零瞬间撞上运行中后台任务）', async () => {
  assert.ok(engine, 'task-queue-engine.ts 不存在');
  const body = fnBody(engine, 'function evaluateDispatch');
  assert.ok(body, '缺 evaluateDispatch 函数体');
  assert.ok(body.includes('isAnyTurnInFlight(') || body.includes('hasActiveBackgroundTasks('), 'evaluateDispatch 未接后台守卫');
  // 守卫须先于 popExecute（不得放行出队）。
  const guardAt = body.indexOf('isAnyTurnInFlight(') > -1 ? body.indexOf('isAnyTurnInFlight(') : body.indexOf('hasActiveBackgroundTasks(');
  const popAt = body.indexOf('popExecute(');
  assert.ok(popAt > -1 && guardAt < popAt, 'evaluateDispatch 后台守卫未先于 popExecute');
});

// ── P4-TC15（runTaskNow 手动插队：isForegroundTurnInFlight 不含后台任务）──
await check('P4-TC15 严格区分：isForegroundTurnInFlight（runTaskNow 手动插队判定，不含后台）与 isAnyTurnInFlight（自动出队守卫，含 hasActiveBackgroundTasks）', async () => {
  assert.ok(engine, 'task-queue-engine.ts 不存在');
  assert.ok(engine.includes('function isForegroundTurnInFlight'), '缺 isForegroundTurnInFlight 谓词');
  assert.ok(engine.includes('function isAnyTurnInFlight'), '缺 isAnyTurnInFlight 谓词');
  const fgBody = fnBody(engine, 'function isForegroundTurnInFlight');
  const anyBody = fnBody(engine, 'function isAnyTurnInFlight');
  assert.ok(!fgBody.includes('hasActiveBackgroundTasks'), 'isForegroundTurnInFlight 混入后台任务判定（手动插队被误拦）');
  assert.ok(anyBody.includes('hasActiveBackgroundTasks'), 'isAnyTurnInFlight 未含后台任务判定（自动出队守卫漏检）');
  // runTaskNow 用前台谓词（手动插队放行）；evaluateDispatch/armAfterTurn 用全量谓词。
  const runNowBody = fnBody(engine, 'export function runTaskNow');
  assert.ok(runNowBody.includes('isForegroundTurnInFlight('), 'runTaskNow 未用前台谓词（后台驻留期手动插队被误拦）');
  assert.ok(!runNowBody.includes('isAnyTurnInFlight('), 'runTaskNow 误用全量谓词（TC15 必红）');
  assert.ok(engine.includes('isAnyTurnInFlight(sessionId)'), '引擎存在 isAnyTurnInFlight 调用点（自动出队守卫接线缺失）');
  const armBody = fnBody(engine, 'function armAfterTurn');
  assert.ok(armBody.includes('isAnyTurnInFlight(') || armBody.includes('hasActiveBackgroundTasks('), 'armAfterTurn 未接全量/后台守卫');
});

// ── 既有 v3 语义不变量回归抽查（守卫加严不改松）──
await check('P4-既有 v3 回归抽查：armAfterTurn running 前置/switch_off 保留 + runTaskNow 顺序 cancelTimers→reorder→popExecute 不变', async () => {
  assert.ok(engine, 'task-queue-engine.ts 不存在');
  const armBody = fnBody(engine, 'function armAfterTurn');
  assert.ok(armBody.includes("state.status !== 'running'"), 'armAfterTurn running 前置丢失');
  assert.ok(armBody.includes("'switch_off'"), 'armAfterTurn switch_off 语义丢失');
  const runNowBody = fnBody(engine, 'export function runTaskNow');
  const idxCancel = runNowBody.indexOf('cancelTimers(');
  const idxReorder = runNowBody.indexOf('reorderTasks(');
  const idxPop = runNowBody.indexOf('popExecute(');
  assert.ok(idxCancel >= 0 && idxReorder > idxCancel && idxPop > idxReorder, 'runTaskNow 顺序破坏');
  assert.ok(engine.includes('hasActiveBackgroundTasks'), 'engine 未导入 hasActiveBackgroundTasks');
});

// ── P4-TC17 结构补强（主进程快照还原：session-store 后台驻留字段已存在，路由输入接线）──
await check('P4-TC17 结构补强：route 输入接线经主进程事件驱动快照（无渲染层臆断计数）——session-store activeBackgroundTaskCount/Residing 导出在场', async () => {
  const ss = readRel('src/renderer/stores/session-store.ts');
  assert.ok(ss, 'session-store.ts 不存在');
  assert.ok(ss.includes('activeBackgroundTaskCount'), 'session-store 缺 activeBackgroundTaskCount（P5 快照面缺失）');
  assert.ok(ss.includes('backgroundResidingBySession'), 'session-store 缺后台驻留字段（刷新还原面缺失）');
  // ChatPage 路由派生不得自建本地计数器（快照单源）。
  assert.ok(!/hasRunningBackgroundTasks = ref\(/.test(cp), 'hasRunningBackgroundTasks 不得为本地 ref（须快照派生）');
});

// ── composer-ui 源码面：路由/槽位导出形态（防实现漂移的静态锚）──
await check('P4-静态锚 composer-ui 导出 ComposerSendRoute/ComposerSendRouteInput/ComposerSlotAction 类型', async () => {
  assert.ok(composerUiSrc, 'src/shared/composer-ui.ts 不存在');
  assert.ok(/export type ComposerSendRoute = 'disabled' \| 'direct_send' \| 'steer' \| 'enqueue' \| 'edit_submit';/.test(composerUiSrc), '缺 ComposerSendRoute 类型导出');
  assert.ok(/export interface ComposerSendRouteInput \{/.test(composerUiSrc), '缺 ComposerSendRouteInput 接口导出');
  assert.ok(/export type ComposerSlotAction = 'send-disabled' \| 'send-ready' \| 'steer' \| 'enqueue' \| 'abort';/.test(composerUiSrc), '缺 ComposerSlotAction 类型导出');
});

console.log('\n=== R2（round-002 评审）整改断言：workingDir/modelId 归一化四处同口径 / popExecute 驻留复用 exit 兜底 ===');

// ── R2-BE-P2-02（round-002）：session.workingDir === null（跟随全局默认目录）双向兼容 ──
// 快照存档（spawnForChat/spawnForTask 各 1 处）与比对（CHAT_SEND/popExecute）四处归一化同口径
//（`||` 收口空串 + 回落全局默认 + null 收尾；modelId 同款 `?? getConfig().defaultModel ?? null`
// 链）——null/空串会话不再被误判「不兼容」误杀后台子任务/误弹重启确认框。
await check('R2-BE-P2-02 归一化四处同口径：快照存档侧字面恰 2 处（spawnForChat/spawnForTask）、CHAT_SEND/popExecute 比对侧同链、popExecute spawnForTask 透传侧归一 + 旧 ?? 形态禁言；行为直测（new Function 求值）：null/空串/已设三输入四处产出恒等值，null 会话回落全局默认（不再误判不兼容），旧 ?? 形态空串输入发散（断言非恒真）', () => {
  const sdkBackend = readRel('src/main/modules/sdk-backend.ts');
  const ipcHandlers = readRel('src/main/ipc-handlers.ts');
  assert.ok(sdkBackend, 'sdk-backend.ts 不存在');
  assert.ok(ipcHandlers, 'ipc-handlers.ts 不存在');
  assert.ok(engine, 'task-queue-engine.ts 不存在');
  // ① 快照存档侧：spawnForChat + spawnForTask 两处字面完全一致（各恰 1 次）。
  const wdSnap = 'workingDir: opts.workingDir || getConfig().workingDirectory || null,';
  const modelSnap = 'modelId: opts.modelOverride ?? opts.model ?? getConfig().defaultModel ?? null,';
  assert.equal(sdkBackend.split(wdSnap).length - 1, 2, '快照 workingDir 归一化站点数漂移（spawnForChat/spawnForTask 各恰 1 处）');
  assert.equal(sdkBackend.split(modelSnap).length - 1, 2, '快照 modelId 归一化站点数漂移（spawnForChat/spawnForTask 各恰 1 处）');
  // 快照侧旧 ?? 形态禁言（空串透传：快照存 ''、比对侧归一全局默认 → 误判不兼容杀后台子任务）。
  assert.ok(!sdkBackend.includes('workingDir: opts.workingDir ?? getConfig().workingDirectory'), '快照侧残留旧 ?? 形态（空串会话归一口径分裂，R2-BE-P2-02 回潮）');
  // ② 比对侧：CHAT_SEND 与 popExecute 同一归一链。
  assert.ok(ipcHandlers.includes('const nextWorkingDir = session.workingDir || getConfig().workingDirectory || null;'), 'CHAT_SEND 比对侧 workingDir 未归一（null/空串会话误判不兼容）');
  assert.ok(ipcHandlers.includes('const nextModel = session.modelOverride ?? session.model ?? getConfig().defaultModel ?? null;'), 'CHAT_SEND 比对侧 modelId 未归一（默认档空缺误判不兼容）');
  assert.ok(engine.includes('const nextWorkingDir = session?.workingDir || getConfig().workingDirectory || null;'), 'popExecute 比对侧 workingDir 未归一');
  assert.ok(engine.includes('const nextModel = session?.modelOverride ?? session?.model ?? getConfig().defaultModel ?? null;'), 'popExecute 比对侧 modelId 未归一');
  // popExecute spawnForTask 透传侧同样归一；旧 ?? 形态禁言。
  assert.ok(engine.includes('workingDir: session?.workingDir || getConfig().workingDirectory || null,'), 'popExecute spawnForTask 透传 workingDir 未归一');
  assert.ok(!engine.includes('workingDir: session?.workingDir ?? getConfig().workingDirectory'), 'popExecute 透传侧残留旧 ?? 形态（空串不收口，R2-BE-P2-02 回潮）');
  // ③ 行为直测：四处表达式对同一会话输入产出恒等值（new Function 求值，getConfig 注入桩）。
  const cfg = { workingDirectory: '/global/dir', defaultModel: 'global-model' };
  const evalNorm = (expr: string, varName: 'session' | 'opts', input: Record<string, unknown>): unknown =>
    (new Function(varName, 'getConfig', `return (${expr});`) as (v: unknown, g: () => typeof cfg) => unknown)(input, () => cfg);
  const mSnapWd = /workingDir: (opts\.workingDir \|\| getConfig\(\)\.workingDirectory \|\| null),/.exec(sdkBackend);
  const mSnapModel = /modelId: (opts\.modelOverride \?\? opts\.model \?\? getConfig\(\)\.defaultModel \?\? null),/.exec(sdkBackend);
  const mEngWd = /const nextWorkingDir = (session\?\.workingDir \|\| getConfig\(\)\.workingDirectory \|\| null);/.exec(engine);
  const mEngModel = /const nextModel = (session\?\.modelOverride \?\? session\?\.model \?\? getConfig\(\)\.defaultModel \?\? null);/.exec(engine);
  const mIpcWd = /const nextWorkingDir = (session\.workingDir \|\| getConfig\(\)\.workingDirectory \|\| null);/.exec(ipcHandlers);
  const mIpcModel = /const nextModel = (session\.modelOverride \?\? session\.model \?\? getConfig\(\)\.defaultModel \?\? null);/.exec(ipcHandlers);
  assert.ok(mSnapWd && mSnapModel && mEngWd && mEngModel && mIpcWd && mIpcModel, '归一化表达式提取失败（源码形态漂移）');
  const inputs = [
    { label: 'null 会话（跟随全局默认）', workingDir: null, modelOverride: null, model: null },
    { label: '空串会话目录', workingDir: '', modelOverride: null, model: null },
    { label: '已设会话目录+覆写模型', workingDir: '/s/dir', modelOverride: 'm-override', model: 'm-base' },
    { label: '仅基础模型', workingDir: '/s/dir', modelOverride: null, model: 'm-base' },
  ];
  for (const input of inputs) {
    const wdValues = [evalNorm(mSnapWd[1]!, 'opts', input), evalNorm(mEngWd![1]!, 'session', input), evalNorm(mIpcWd![1]!, 'session', input)];
    assert.ok(wdValues.every((v) => v === wdValues[0]), `workingDir 四处归一发散（${input.label}）：${JSON.stringify(wdValues)}`);
    const modelValues = [evalNorm(mSnapModel[1]!, 'opts', input), evalNorm(mEngModel![1]!, 'session', input), evalNorm(mIpcModel![1]!, 'session', input)];
    assert.ok(modelValues.every((v) => v === modelValues[0]), `modelId 四处归一发散（${input.label}）：${JSON.stringify(modelValues)}`);
  }
  // null 会话具体值钉：存档侧与比对侧同落全局默认 → sameWorkingDir/sameModel 恒 true（不误判不兼容）。
  const nullInput = inputs[0]!;
  assert.equal(evalNorm(mEngWd![1]!, 'session', nullInput), '/global/dir', 'null workingDir 未回落全局默认（误判不兼容面）');
  assert.equal(evalNorm(mEngModel![1]!, 'session', nullInput), 'global-model', 'null model 未回落全局默认档');
  assert.equal(evalNorm(mSnapWd[1]!, 'opts', nullInput), evalNorm(mEngWd![1]!, 'session', nullInput), 'null 输入下存档侧与比对侧 workingDir 发散（双向误判不兼容）');
  // 空串同样被 || 收口；旧 ?? 形态在空串输入下与归一形态发散（判别面有效，断言非恒真）。
  const emptyInput = inputs[1]!;
  assert.equal(evalNorm(mEngWd![1]!, 'session', emptyInput), '/global/dir', '空串 workingDir 未被 || 收口（归一失效）');
  const oldFormWd = (new Function('session', 'getConfig', 'return (session?.workingDir ?? getConfig().workingDirectory ?? null);') as (s: unknown, g: () => typeof cfg) => unknown)(emptyInput, () => cfg);
  assert.notEqual(oldFormWd, evalNorm(mEngWd![1]!, 'session', emptyInput), '旧 ?? 形态与归一形态在空串输入下同值（判别面失效，断言退化为恒真）');
});

// ── R2-BE-P2-03（round-002）：popExecute 驻留复用分支绑定 exit 兜底（result 丢失不再永久卡死）──
// 驻留 CLI 进程若在复用回合 exit（空等收口/异常退出，result 永不到达）——emitExit(1) 经兜底按
// currentTaskId 匹配触发 noteTurnOutcome(error)（settleCurrent/haltQueue 的上游权威入口），
// 队列状态与 DB tasks.status 不再永久卡死 running。
await check('R2-BE-P2-03 popExecute 驻留复用 exit 兜底：复用受理分支 attachQueueExitFallback(residingEntry.handle, …, task, …) 挂载于 beginResidingTurn 后 return 前、常规 spawnForTask 路径同款保留、child.on(exit) 全文件恰 1 处统一收口；exit 回调行为直测——code=1 触发 noteTurnOutcome(error)、code=0 触发 success、代际失效/currentTaskId 失配/已知终态/新回合在途四闸不误记账', () => {
  assert.ok(engine, 'task-queue-engine.ts 不存在');
  assert.ok(engine.includes('function attachQueueExitFallback('), '缺 attachQueueExitFallback 统一挂载点（R2-BE-P2-03）');
  // ① 驻留复用受理分支：对本 task.id 绑定 exit 兜底（residingEntry.handle 与 task 同参传入），
  // 挂载须在复用受理成功支内（beginResidingTurn 之后、return 之前）。
  const resideAt = engine.indexOf('const residingEntry = getResidingBackgroundEntry(sessionId)');
  const beginAt = engine.indexOf('beginResidingTurn(sessionId);', resideAt);
  const fallbackAt = engine.indexOf('attachQueueExitFallback(residingEntry.handle, sessionId, state, task, executionGeneration, mainWindow);');
  assert.ok(fallbackAt > resideAt, '驻留复用分支未对本 task.id 绑定 exit 兜底（复用回合驻留 CLI exit 后队列永久卡死 running）');
  assert.ok(beginAt > -1 && fallbackAt > beginAt, 'exit 兜底挂载未在复用受理（beginResidingTurn）之后');
  const reuseReturnAt = engine.indexOf('return;', beginAt);
  assert.ok(reuseReturnAt > -1 && fallbackAt < reuseReturnAt, 'exit 兜底挂载未在受理分支 return 之前（挂载不可达）');
  // ② 常规 spawnForTask 路径同款兜底保留（child 形态）。
  const spawnAt = engine.indexOf('child = spawnForTask(');
  const regularFallbackAt = engine.indexOf('attachQueueExitFallback(child, sessionId, state, task, executionGeneration, mainWindow);', spawnAt);
  assert.ok(regularFallbackAt > spawnAt, '常规 spawnForTask 路径 exit 兜底丢失（R2-BE-P2-03 回归）');
  // ③ exit 回调统一收口：全文件恰 1 处可执行形态 child.on('exit', (code) => {（散装 exit 监听回潮 = 兜底分裂）。
  assert.equal(engine.split("child.on('exit', (code) => {").length - 1, 1, "child.on('exit' 可执行站点数漂移（兜底应统一收口 attachQueueExitFallback）");
  // ④ exit 回调行为直测（new Function + stub，剥自统一挂载点回调体）。
  const cbStart = engine.indexOf("child.on('exit', (code) => {");
  const cbBodyStart = engine.indexOf('{', cbStart) + 1;
  const cbBodyEnd = engine.indexOf('\n  });', cbBodyStart);
  assert.ok(cbBodyEnd > cbBodyStart, 'exit 回调体提取失败');
  const cbBody = engine.slice(cbBodyStart, cbBodyEnd);
  assert.ok(!/:\s*(boolean|string|number|void|unknown)\b/.test(cbBody), 'exit 回调体含 TS 标注（提取面漂移）');
  const makeCb = new Function('code', 'child', 'sessionId', 'state', 'task', 'executionGeneration', 'mainWindow', 'isQueueGenerationActive', 'getActiveProcess', 'getKnownTurnOutcome', 'noteTurnOutcome', 'logger', cbBody) as (...args: unknown[]) => void;
  const outcomes: string[] = [];
  const base = {
    code: 1,
    child: { id: 'c1' },
    sessionId: 's1',
    state: { currentTaskId: 't1' },
    task: { id: 't1' },
    executionGeneration: 7,
    mainWindow: { id: 1 } as never,
    isQueueGenerationActive: (): boolean => true,
    getActiveProcess: (): unknown => null,
    getKnownTurnOutcome: (): unknown => null,
    noteTurnOutcome: (sid: string, outcome: string): void => { outcomes.push(`${sid}:${outcome}`); },
    logger: { info: (): void => {} },
  };
  const runCb = (over: Partial<typeof base>): void => {
    const a = { ...base, ...over };
    outcomes.length = 0;
    makeCb(a.code, a.child, a.sessionId, a.state, a.task, a.executionGeneration, a.mainWindow, a.isQueueGenerationActive, a.getActiveProcess, a.getKnownTurnOutcome, a.noteTurnOutcome, a.logger);
  };
  // emitExit(1) 等价（驻留 CLI 异常退出 code=1）→ noteTurnOutcome('error')（settleCurrent failed
  // + haltQueue 熔断的上游权威入口；engine.ts:474 分派闸）——队列绝不永久卡死 running。
  runCb({});
  assert.deepEqual(outcomes, ['s1:error'], 'code=1 未触发 noteTurnOutcome(error)（result 丢失路径队列/DB tasks 永久卡死 running——R2-BE-P2-03 核心反例）');
  // code=0 → success（退出码分类语义）。
  runCb({ code: 0 });
  assert.deepEqual(outcomes, ['s1:success'], 'code=0 未触发 noteTurnOutcome(success)（退出码分类漂移）');
  // 四闸负样本（不误记账）：代际失效 / currentTaskId 失配（正常 result 先到已 settle）/ 已知终态让位 / 新回合在途让位。
  runCb({ isQueueGenerationActive: () => false });
  assert.deepEqual(outcomes, [], '代际失效仍记账（陈旧代际误结算）');
  runCb({ state: { currentTaskId: 't2' } });
  assert.deepEqual(outcomes, [], 'currentTaskId 失配仍记账（正常 result 先到后迟到 exit 重复结算）');
  runCb({ getKnownTurnOutcome: () => 'aborted' });
  assert.deepEqual(outcomes, [], '已知终态仍记账（result/合成 aborted 已结算后重复结算）');
  runCb({ getActiveProcess: () => ({ id: 'c2' }) });
  assert.deepEqual(outcomes, [], '新回合在途未让位（旧 exit 误挂新回合 running 闸 → haltQueue 误熔断）');
});

console.log('\n=== R3（round-003 评审）R3-P2-01 popExecute 驻留复核三分流：真实引擎 + 真实 sdk-backend 行为直测 ===');
// ── R3-P2-01：popExecute 驻留复核「被唤醒/抢占」vs「驻留已移除空闲」三分流 ──
// 缺陷（R2-BE-P2-01 残余面）：复核不符分支不分「被自动续跑唤醒/前台抢占」与「驻留 entry 已被移除、
// 会话空闲」一律撤回 pending 并 return（保持 status='running'）。后者（CLI 自然 EOF → runQuery 流末
// emitExit → finally → deleteEntry；空等收口同理）此后再无任何在途进程调用 noteTurnOutcome，且
// armAfterBackgroundIdle 因 status==='running' 早退 → 会话队列永久死锁（任务滞留 pending、面板恒显
//「回合执行中」）。
// 直测 seam（形态对齐 tdd-late-event-generation-guard-verify.ts / tdd-task-subagent-hold-stop-verify.ts
// H 组）：真实 sdk-backend + 真实 task-queue-engine + Module._load 桩；脚本型假 query 可编排
// task_started/result/task_notification 时序播种 background_waiting 驻留会话。
// 复核 await 窗口注入：attachment-prompt-builder 桩仅对「标记文本」任务把 prepared.prompt 换成可重复
// 迭代的窗口 iterable（与真实 repeatablePrompt 同形）——首次消费的首帧 next() 内触发「窗口变异」
//（复核分支消费为第 1 次；其后 spawnForTask → runQuery → toStreamingPrompt 为第 2 次，不再触发），
// 使 popExecute 真实悬挂在 sdkMsg 构造的 for-await 上。
// 场景必须串行（__setSdkQueryFactoryForTest 模块级单例）、各用独立会话；播种后处于空等窗
//（idleCloseTimer 计时中，A3 后 = BACKGROUND_IDLE_CLOSE_MS 10s），须立即 runTaskNow。
// 红面申报：行为②（空闲分支）修复前必红（任务被撤回 pending、currentTaskId 被清、零新 spawn、
// 无在途进程 = 队列死锁）；行为①（被唤醒分支）为回归守护——修复前后均绿（旧撤回语义在「有在途
// 进程」形态下本就正确，修复仅把它收进 getActiveProcess 门控块并前置代际守卫）。

// eslint-disable-next-line @typescript-eslint/no-var-requires
const r3Module = require('module');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const r3Os = require('node:os');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { v4: r3Uuid } = require('uuid');

// 临时 userData 必须先于任何主进程模块 require 设置；exit 同步清扫（覆盖 fail>0 的 process.exit(1)
// 与自然退出两条路径）——绝不写入用户真实配置、绝不残留 os.tmpdir() 垃圾目录。
const r3TmpUserData = fs.mkdtempSync(path.join(r3Os.tmpdir(), 'claude-link-r3-p201-ud-'));
process.env.CLAUDE_LINK_TEST_USERDATA = r3TmpUserData;
process.on('exit', () => {
  try { fs.rmSync(r3TmpUserData, { recursive: true, force: true }); } catch { /* 尽力清扫 */ }
});

const r3Sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** 轮询等待条件成立（超时返 false，不抛——由调用方断言给证据）。 */
async function r3WaitFor(pred: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (!pred()) {
    if (Date.now() > deadline) return false;
    await r3Sleep(10);
  }
  return true;
}

let r3FakeRowid = 0;
const r3FakeStmt = {
  run: () => ({ lastInsertRowid: ++r3FakeRowid, changes: 1 }),
  all: () => [] as unknown[],
  get: () => undefined,
  finalize() { /* no-op */ },
};
const r3FakeDb = {
  prepare: () => r3FakeStmt,
  transaction: (fn: () => unknown) => fn,
  pragma: () => undefined,
  exec: () => undefined,
  close() { /* no-op */ },
};
const r3FakeConnection = { getConnection: () => r3FakeDb, closeConnection: () => {} };

const r3Sessions = new Map<string, { id: string; name: string; model: string }>();
const r3SessionRepoStub = {
  createSession: (name: string, model: string, workingDir: string | null) => {
    const s = {
      id: r3Uuid(), name, model, workingDir: workingDir ?? null, cliSessionId: null as string | null,
      permissionMode: null as string | null, modelOverride: null as string | null,
      providerOverride: null as string | null, maxTurns: 200, thinkingLevel: null as string | null,
    };
    r3Sessions.set(s.id, s);
    return s;
  },
  getSession: (id: string) => r3Sessions.get(id) ?? null,
  updateCliSessionId: () => null,
  updateLastContext: () => null,
  updateLastContextWindow: () => null,
  updateLastContextUsed: () => null,
};

/** 内存任务行：setTaskClientMessageId 写回 + updateTaskResult → completed / updateTaskError → failed
 *（settleCurrent 的终态落库面；否则任务行永久停留 running、活性断言无从观测）。 */
interface R3TaskRow {
  id: string; sessionId: string; prompt: string; status: string; paused: boolean;
  clientMessageId: string | null; sortOrder: number; attachments: unknown[];
  error: string | null; result: string | null; errorMessage: string | null; createdAt: string;
}
const r3TaskStore = new Map<string, R3TaskRow>();
const r3TaskRepoStub = {
  getTask: (id: string): R3TaskRow | null => r3TaskStore.get(id) ?? null,
  createTask: (sessionId: string, prompt: string): R3TaskRow => {
    const row: R3TaskRow = {
      id: r3Uuid(), sessionId, prompt, status: 'pending', paused: false, clientMessageId: null,
      sortOrder: 0, attachments: [], error: null, result: null, errorMessage: null,
      createdAt: new Date().toISOString(),
    };
    r3TaskStore.set(row.id, row);
    return row;
  },
  updateTaskStatus: (id: string, status: string): void => { const row = r3TaskStore.get(id); if (row) row.status = status; },
  updateTaskError: (id: string, error: string): void => { const row = r3TaskStore.get(id); if (row) { row.error = error; row.errorMessage = error; row.status = 'failed'; } },
  updateTaskResult: (id: string, result: string): void => { const row = r3TaskStore.get(id); if (row) { row.result = result; row.status = 'completed'; } },
  setTaskClientMessageId: (id: string, clientMessageId: string): void => { const row = r3TaskStore.get(id); if (row) row.clientMessageId = clientMessageId; },
  getTasksBySession: (sessionId: string): R3TaskRow[] => [...r3TaskStore.values()].filter((t) => t.sessionId === sessionId),
  getPendingTasks: (sessionId: string): R3TaskRow[] => [...r3TaskStore.values()].filter((t) => t.sessionId === sessionId && t.status === 'pending'),
  pauseAllPending: (sessionId: string): void => { for (const t of r3TaskStore.values()) if (t.sessionId === sessionId && t.status === 'pending') t.paused = true; },
  setTaskPaused: (id: string, paused: boolean): void => { const row = r3TaskStore.get(id); if (row) row.paused = paused; },
  reorderTasks: (): void => { /* no-op */ },
};

// message-repo 桩：按 parentTaskId 计队列任务 user 消息落库次数（「零重复消息」的 DB 侧证据）。
const r3TaskMsgCreates = new Map<string, number>();
let r3MsgSeq = 0;
const r3MessageRepoStub = {
  createMessage: (args: Record<string, unknown>) => ({ id: `r3m-${++r3MsgSeq}`, ...args, createdAt: new Date().toISOString() }),
  createMessageWithAttachments: (args: Record<string, unknown>) => {
    const parentTaskId = typeof args.parentTaskId === 'string' ? args.parentTaskId : null;
    if (parentTaskId) r3TaskMsgCreates.set(parentTaskId, (r3TaskMsgCreates.get(parentTaskId) ?? 0) + 1);
    return { id: `r3m-${++r3MsgSeq}`, ...args, createdAt: new Date().toISOString() };
  },
  getMessages: () => [] as never[],
  getMessagesBySession: () => [] as never[],
  getMessagesByTask: () => [] as never[],
  getRecentMessagesForTurnCheck: () => [] as never[],
  updateMessage: () => null,
  getMessageByClientMessageId: () => null,
};
const r3NotifierStub = {
  notifySessionCompleted: () => undefined,
  notifySessionNetworkInterrupted: () => undefined,
};
const r3TopicAnalyzerStub = {
  maybeRetrySessionNaming: () => undefined,
  cancelSessionTopicAnalysis: () => undefined,
};

const WINDOW_MARK = '[r3-p201-window]';
/** 复核 await 窗口编排态（每个场景开始前复位）：首帧是否已触发 / 本场景变异 / 变异抛错 / 变异落地信号。 */
let r3WindowFired = false;
let r3WindowMutate: (() => Promise<void>) | null = null;
let r3WindowMutateError: unknown = null;
let r3WindowDoneResolve: () => void = () => undefined;
/** 首帧触发时驻留 entry 是否仍在位——证明窗口消费发生在「复核分支」而非配置不兼容的常规 spawn 路径。 */
let r3WindowResidingAtFire: boolean | null = null;
/** 唤醒观察哨：sink 见该会话 turn_started 即 resolve（runQuery 唤醒分支先同步置 running 再推 turn_started）。 */
let r3WakeWatch: { sid: string; resolve: () => void } | null = null;

const r3OrigLoad = r3Module._load;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
(r3Module as any)._load = function (req: string, parent: NodeJS.Module | undefined, isMain: boolean) {
  if (req === 'electron') return require(path.join(__dirname, 'electron-stub.cjs'));
  if (/[\\/]connection$/.test(req)) return r3FakeConnection;
  if (/[\\/]session-repo$/.test(req)) return r3SessionRepoStub;
  if (/[\\/]task-repo$/.test(req)) return r3TaskRepoStub;
  if (/[\\/]message-repo$/.test(req)) return r3MessageRepoStub;
  if (/[\\/]session-completion-notifier$/.test(req)) return r3NotifierStub;
  if (/[\\/]topic-analyzer$/.test(req)) return r3TopicAnalyzerStub;
  if (/[\\/]attachment-prompt-builder$/.test(req)) {
    const real = r3OrigLoad.apply(this, [req, parent, isMain]);
    return {
      ...real,
      // 仅对「标记文本」任务生效，其余原样透传：把 string prompt 换成可重复迭代的窗口 iterable
      //（每次 [Symbol.asyncIterator]() 新建迭代器，与真实 repeatablePrompt 同形）。
      prepareAttachmentPrompt: async (args: { payload: { text: string; clientMessageId: string }; sessionId: string }) => {
        const prepared = await real.prepareAttachmentPrompt(args);
        if (typeof prepared.prompt !== 'string' || !args.payload.text.startsWith(WINDOW_MARK)) return prepared;
        const userMessage = { type: 'user', parent_tool_use_id: null, uuid: args.payload.clientMessageId, message: { role: 'user', content: [{ type: 'text', text: args.payload.text }] } };
        const prompt = {
          [Symbol.asyncIterator]() {
            let i = 0;
            return {
              async next() {
                if (i++ > 0) return { value: undefined, done: true };
                if (!r3WindowFired) {
                  r3WindowFired = true;
                  r3WindowResidingAtFire = Boolean(sdk.getResidingBackgroundEntry(args.sessionId));
                  await Promise.resolve(); // 让 popExecute 真正悬挂在 for await
                  const mutate = r3WindowMutate; r3WindowMutate = null;
                  if (mutate) {
                    try { await mutate(); } catch (err) { r3WindowMutateError = err; throw err; } finally { r3WindowDoneResolve(); }
                  } else {
                    r3WindowDoneResolve();
                  }
                }
                return { value: userMessage, done: false };
              },
              async return() { return { value: undefined, done: true }; },
              async throw(err: unknown) { throw err; },
            };
          },
        };
        return { ...prepared, prompt };
      },
    };
  }
  return r3OrigLoad.apply(this, [req, parent, isMain]);
};

// eslint-disable-next-line @typescript-eslint/no-var-requires
const sdk = require('../src/main/modules/sdk-backend') as typeof import('../src/main/modules/sdk-backend');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const tqe = require('../src/main/modules/task-queue-engine') as typeof import('../src/main/modules/task-queue-engine');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { saveConfig } = require('../src/main/modules/config-manager') as typeof import('../src/main/modules/config-manager');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { initPushBus, setWebPushSink } = require('../src/main/modules/push-bus') as typeof import('../src/main/modules/push-bus');

saveConfig({ cliPath: process.execPath, queueEnabled: true });

// 事件采集：webSink 单点捕获（push-bus 唯一出口），chatEvents 存扁平事件（sessionId 并入事件对象）。
type R3ChatEvent = Record<string, unknown>;
const r3ChatEvents: R3ChatEvent[] = [];
const r3QueueEvents: Array<Record<string, unknown>> = [];
const dummyWin = {
  webContents: { send: () => { /* 主窗单播哑窗：采集只走 webSink，避免双计 */ } },
  isDestroyed: () => true,
  isFocused: () => true,
  flashFrame: () => { /* no-op */ },
};
initPushBus(() => dummyWin as never);
setWebPushSink((channel, args) => {
  const payload = (Array.isArray(args) ? args[0] : args) as Record<string, unknown> | undefined;
  if (!payload) return;
  if (channel === 'chat:event') {
    const ev = (payload as { event?: R3ChatEvent }).event ?? payload;
    r3ChatEvents.push({ sessionId: payload.sessionId, ...ev });
    if (r3WakeWatch && payload.sessionId === r3WakeWatch.sid && ev.type === 'turn_started') {
      const resolveWoke = r3WakeWatch.resolve;
      r3WakeWatch = null;
      resolveWoke();
    }
  }
  if (channel === 'queue:event') r3QueueEvents.push(payload);
});

/** 脚本型假 query：emit/fail/end 编排事件时序；无帧时挂起直至下一帧。 */
type R3Frame = { msg: Record<string, unknown> } | { err: Error } | { end: true };
interface R3ScriptQuery {
  emit(msg: Record<string, unknown>): void;
  fail(err: Error): void;
  end(): void;
  interrupt(): Promise<void>;
  getContextUsage(): Promise<{ maxTokens: number; rawMaxTokens: number; totalTokens: number; percentage: number }>;
  close(): void;
  [Symbol.asyncIterator](): AsyncGenerator<Record<string, unknown>, void>;
}
function r3MakeScriptQuery(): R3ScriptQuery {
  const backlog: R3Frame[] = [];
  let waiter: ((f: R3Frame) => void) | null = null;
  const deliver = (f: R3Frame): void => { const w = waiter; waiter = null; if (w) w(f); else backlog.push(f); };
  return {
    emit: (msg) => deliver({ msg }),
    fail: (err) => deliver({ err }),
    end: () => deliver({ end: true }),
    async interrupt() { /* ack 立即返回；流不动 */ },
    async getContextUsage() { return { maxTokens: 0, rawMaxTokens: 0, totalTokens: 0, percentage: 0 }; },
    close() { /* no-op */ },
    async *[Symbol.asyncIterator]() {
      while (true) {
        const f = backlog.length > 0 ? backlog.shift()! : await new Promise<R3Frame>((res) => { waiter = res; });
        if ('err' in f) throw f.err;
        if ('end' in f) return;
        yield f.msg;
      }
    },
  };
}
const R3_RESULT: Record<string, unknown> = {
  type: 'result', subtype: 'success', is_error: false, result: 'done',
  duration_ms: 1000, num_turns: 1, session_id: 'cli-r3', total_cost_usd: 0,
};
const r3Queries: R3ScriptQuery[] = [];
sdk.__setSdkQueryFactoryForTest(async () => {
  const q = r3MakeScriptQuery();
  r3Queries.push(q);
  return q as never;
});

/** 场景观测面：窗口落地并稳定后的现场（断言据此取证）。 */
interface R3Probe {
  sid: string;
  task: R3TaskRow;
  /** 窗口变异是否在首次消费首帧触发。 */
  windowFired: boolean;
  /** 首帧触发时驻留 entry 是否仍在位（= 窗口消费确发生在复核分支）。 */
  residingAtFire: boolean | null;
  mutateError: unknown;
  factoryBefore: number;
  queries: R3ScriptQuery[];
  pushes: unknown[];
  handleBefore: unknown;
  genBefore: number | null;
  chatEvents: R3ChatEvent[];
  queueEvents: Array<Record<string, unknown>>;
  chatSnap: number;
  queueSnap: number;
  taskMsgCreateCount: (taskId: string) => number;
}
type R3Softly = (fn: () => void) => void;

/** 播种驻留会话 → 标记任务立即出队 → 首帧窗口变异 → 观测。返回失败证据清单（空 = 通过；子断言
 *  全部执行、证据一次给全，不因首个失败吞掉后续）。场景必须串行（factory 模块级单例）。 */
async function r3RunRecheckScenario(opts: {
  tag: string;
  mutate: (ctx: { sid: string; q1: R3ScriptQuery }) => Promise<void>;
  probe: (p: R3Probe, softly: R3Softly) => void;
  livenessProbe?: (p: R3Probe, softly: R3Softly) => Promise<void>;
  /** 空闲分支：窗口落地后应恰 1 次新 spawn——等待其落定再观测（防把慢启动误报为死锁）。 */
  expectNewQuery: boolean;
}): Promise<string[]> {
  const faults: string[] = [];
  const softly: R3Softly = (fn) => {
    try { fn(); } catch (e) { faults.push((e as Error).message.split('\n')[0]); }
  };
  const factoryBase = r3Queries.length;
  let sid = '';
  try {
    // ① 播种 background_waiting 驻留会话：task_started（在册）→ result（转驻留）→ 末任务
    //    task_notification（集合归零 + idleCloseTimer 计时中）；不调 noteTurnStartedAndEmit。
    //    spawnForChat 必须带 model:'sonnet'——使 spawnConfigSnapshot.modelId 与会话档 session.model
    //    相等（否则 residentCompatible 为假，走不到复核分支）。
    const session = r3SessionRepoStub.createSession(opts.tag, 'sonnet', null);
    sid = session.id;
    sdk.spawnForChat(sid, dummyWin as never, { userCommandText: `${opts.tag} seed`, model: 'sonnet' });
    sdk.sendMessage(sid, `${opts.tag} seed`);
    await r3Sleep(80);
    assert.equal(r3Queries.length, factoryBase + 1, `播种失败：种子 query 未建（factory 调用 ${r3Queries.length - factoryBase} 次）`);
    const q1 = r3Queries[factoryBase]!;
    const bgTaskId = `task-${opts.tag}`;
    const bgToolUseId = `toolu-${opts.tag}`;
    q1.emit({ type: 'system', subtype: 'task_started', task_id: bgTaskId, tool_use_id: bgToolUseId, task_type: 'local_agent', subagent_type: 'Explore' });
    await r3Sleep(60);
    q1.emit(R3_RESULT);
    await r3Sleep(60);
    q1.emit({ type: 'system', subtype: 'task_notification', task_id: bgTaskId, tool_use_id: bgToolUseId, status: 'completed' });
    await r3Sleep(60);
    const residing = sdk.getResidingBackgroundEntry(sid);
    assert.ok(residing && residing.query && residing.streamingPrompt, '播种失败：未进 background_waiting 驻留态');
    // A3（D9/R4）：空等窗 3000ms → BACKGROUND_IDLE_CLOSE_MS=10_000；驻留态下活跃集合归零后
    // hasActiveBackgroundTasks 仍为 true（驻留态纳入「后台未结」谓词）。改钉新形态、等价强度：
    // 原断言「末任务通知清活跃集」收窄为对 entry.activeBackgroundTaskIds 直接钉（集合归零 +
    // pending 标记清零），原谓词语义由下方 ②「runTaskNow 手动插队仍放行」（isForegroundTurnInFlight
    // 不含本判定）与 P4-TC12/TC13 既有结构钉继续守护。
    assert.ok(residing && residing.idleCloseTimer, '前置断裂：BACKGROUND_IDLE_CLOSE_MS(10s) idleCloseTimer 未在计（不在空等窗形态）');
    assert.equal(residing.activeBackgroundTaskIds.size, 0, '末任务 task_notification 未清活跃集合');
    assert.equal(residing.hasPendingBgNotificationDuringTurn, false, '末任务 task_notification 未清 pending 唤醒标记');
    // residentCompatible 前置：驻留快照与 popExecute 比对侧（会话档 null 字段 + 默认目录）同口径。
    const snap = residing.spawnConfigSnapshot;
    assert.ok(snap.modelId === 'sonnet' && snap.providerId === null && snap.thinkingLevel === null && snap.permissionMode === null,
      `前置断裂：驻留快照与出队比对不同口径（residentCompatible 为假）：${JSON.stringify(snap)}`);
    // ② 基线捕获 + 驻留流 push spy（复核不符分支绝不 push 失效驻留流）。
    const handleBefore = residing.handle;
    const genBefore = sdk.getCurrentQueryInstance(sid);
    assert.equal(typeof genBefore, 'number', '前置断裂：驻留 entry 代际缺失');
    const pushes: unknown[] = [];
    const sp = residing.streamingPrompt;
    const origPush = sp.push.bind(sp);
    sp.push = (m) => { pushes.push(m); return origPush(m); };
    const task = r3TaskRepoStub.createTask(sid, `${WINDOW_MARK} 队列任务`);
    const factoryBefore = r3Queries.length;
    const chatSnap = r3ChatEvents.length;
    const queueSnap = r3QueueEvents.length;
    // ③ 窗口变异编排（首帧触发）→ 立即出队（须在 3s 空等窗内）。
    r3WindowFired = false;
    r3WindowResidingAtFire = null;
    r3WindowMutateError = null;
    r3WindowMutate = () => opts.mutate({ sid, q1 });
    let openWindowDone: () => void = () => undefined;
    const windowDone = new Promise<void>((res) => { openWindowDone = res; });
    r3WindowDoneResolve = openWindowDone;
    tqe.runTaskNow(task.id, dummyWin as never);
    await Promise.race([windowDone, r3Sleep(10_600).then(() => { throw new Error('窗口变异未落地（popExecute 未悬挂到复核 for-await）'); })]);
    r3WindowDoneResolve = () => undefined;
    if (opts.expectNewQuery) await r3WaitFor(() => r3Queries.length > factoryBefore, 2000);
    await r3Sleep(150);
    const probe: R3Probe = {
      sid,
      task,
      windowFired: r3WindowFired,
      residingAtFire: r3WindowResidingAtFire,
      mutateError: r3WindowMutateError,
      factoryBefore,
      queries: r3Queries,
      pushes,
      handleBefore,
      genBefore,
      chatEvents: r3ChatEvents,
      queueEvents: r3QueueEvents,
      chatSnap,
      queueSnap,
      taskMsgCreateCount: (taskId) => r3TaskMsgCreates.get(taskId) ?? 0,
    };
    opts.probe(probe, softly);
    if (opts.livenessProbe) await opts.livenessProbe(probe, softly);
  } catch (e) {
    faults.push(`前置断裂：${(e as Error).message.split('\n')[0]}`);
  } finally {
    r3WindowMutate = null;
    r3WindowDoneResolve = () => undefined;
    r3WakeWatch = null;
    for (const q of r3Queries.slice(factoryBase)) q.fail(new Error('cleanup'));
    await r3Sleep(200);
    if (sid) tqe.cleanupQueue(sid);
  }
  return faults;
}

await check('R3-P2-01 行为①（被唤醒分支·回归守护）复核窗口内驻留被 CLI 自动续跑唤醒：按现场占坑撤回（任务回 pending + currentTaskId 清 + 假 running 行摘除），续跑回合同一 entry 在飞零杀、代际推进、零新 spawn、零 push、无 aborted/task_settled/queue_halted', async () => {
  const faults = await r3RunRecheckScenario({
    tag: 'r3-p201-wake',
    expectNewQuery: false,
    mutate: async ({ sid, q1 }) => {
      // CLI 自动续跑：驻留流吐 assistant 帧 → runQuery 唤醒分支同步置回 running 再推 turn_started
      //（resolve 时唤醒已落地；popExecute 的 for-await 续体排在其后的微任务）。
      let resolveWoke: () => void = () => undefined;
      const woke = new Promise<void>((res) => { resolveWoke = res; });
      r3WakeWatch = { sid, resolve: resolveWoke };
      q1.emit({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: '续跑回复' }] } });
      await Promise.race([woke, r3Sleep(2000).then(() => { throw new Error('唤醒未在 2s 内落地'); })]);
    },
    probe: (p, softly) => {
      const sid = p.sid;
      const task = p.task;
      softly(() => assert.ok(p.windowFired, '窗口变异未在首帧触发（用例未走到复核分支）'));
      softly(() => assert.equal(p.residingAtFire, true, '首帧触发时驻留 entry 不在位（窗口消费不在复核分支——residentCompatible 为假或驻留已提前退出）'));
      softly(() => assert.equal(p.mutateError, null, `窗口变异抛错：${String(p.mutateError)}`));
      softly(() => assert.ok(sdk.getRunningEntry(sid), '唤醒后无 running entry（自动续跑回合未在飞）'));
      softly(() => assert.ok(sdk.getActiveProcess(sid) === p.handleBefore, '续跑回合 entry 被替换/重杀（应复用同一驻留 entry，零 kill）'));
      const genAfter = sdk.getCurrentQueryInstance(sid);
      softly(() => assert.ok(typeof genAfter === 'number' && typeof p.genBefore === 'number' && genAfter > p.genBefore, `唤醒应推进代际：before=${p.genBefore} after=${genAfter}`));
      softly(() => assert.equal(task.status, 'pending', `task.status=${task.status}（应 pending：按现场占坑撤回，留待本轮结束后再出队）`));
      const overview = tqe.getQueueOverview(sid);
      softly(() => assert.equal(overview.state.status, 'running', `state.status=${overview.state.status}（应 running：归属保留给在飞续跑回合）`));
      softly(() => assert.equal(overview.state.currentTaskId, null, `currentTaskId=${String(overview.state.currentTaskId)}（应 null：currentTaskId 已清）`));
      const runningRows = overview.executed.filter((h) => h.taskId === task.id && h.outcome === 'running').length;
      softly(() => assert.equal(runningRows, 0, `executed 残留本任务 running 行 ${runningRows} 条（假 running 历史滞留）`));
      softly(() => assert.equal(p.queries.length, p.factoryBefore, `新 spawn ${p.queries.length - p.factoryBefore} 次（应 0：不杀续跑回合、不重起进程）`));
      softly(() => assert.equal(p.pushes.length, 0, `驻留流被 push ${p.pushes.length} 帧（应 0：不投已失效的驻留流）`));
      const chat = p.chatEvents.slice(p.chatSnap).filter((e) => e.sessionId === sid);
      const queue = p.queueEvents.slice(p.queueSnap).filter((e) => e.sessionId === sid);
      softly(() => assert.ok(!chat.some((e) => e.type === 'aborted'), `出现 aborted 终态：chat=[${chat.map((e) => String(e.type)).join(',')}]`));
      softly(() => assert.ok(!queue.some((e) => e.type === 'task_settled' || e.type === 'queue_halted'), `出现 task_settled/queue_halted：queue=[${queue.map((e) => String(e.type)).join(',')}]`));
    },
  });
  assert.deepEqual(faults, [], faults.join('；'));
});

await check('R3-P2-01 行为②（空闲分支·缺陷复现）复核窗口内驻留被 CLI 自然 EOF 移除（会话空闲）：不撤回不 return，落回常规 spawnForTask——任务保持 running、currentTaskId 保留、恰 1 次 spawn、新回合在飞、user_message_created 恰 1 次、零 push、running 历史行恰 1 条；端到端活性：result 放行后 completed + standby', async () => {
  const faults = await r3RunRecheckScenario({
    tag: 'r3-p201-idle',
    expectNewQuery: true,
    mutate: async ({ sid, q1 }) => {
      // CLI 自然 EOF：runQuery 流末 emitExit → finally → deleteEntry，驻留 entry 被移除、会话空闲。
      q1.end();
      for (let i = 0; i < 200 && sdk.getResidingBackgroundEntry(sid); i++) await r3Sleep(5);
    },
    probe: (p, softly) => {
      const sid = p.sid;
      const task = p.task;
      softly(() => assert.ok(p.windowFired, '窗口变异未在首帧触发（用例未走到复核分支）'));
      softly(() => assert.equal(p.residingAtFire, true, '首帧触发时驻留 entry 不在位（窗口消费不在复核分支——residentCompatible 为假或驻留已提前退出）'));
      softly(() => assert.equal(p.mutateError, null, `窗口变异抛错：${String(p.mutateError)}`));
      softly(() => assert.equal(sdk.getResidingBackgroundEntry(sid), null, '变异后驻留 entry 未移除（CLI 自然 EOF → finally → deleteEntry 未落地）'));
      softly(() => assert.equal(task.status, 'running', `task.status=${task.status}（应 running：空闲分支不撤回 pending——撤回即队列死锁）`));
      const overview = tqe.getQueueOverview(sid);
      softly(() => assert.equal(overview.state.status, 'running', `state.status=${overview.state.status}（应 running：新任务回合在飞）`));
      softly(() => assert.equal(overview.state.currentTaskId, task.id, `currentTaskId=${String(overview.state.currentTaskId)}（应为本任务：归属落回常规 spawn 的新回合）`));
      softly(() => assert.equal(p.queries.length, p.factoryBefore + 1, `spawnForTask ${p.queries.length - p.factoryBefore} 次（应恰 1：落回常规 spawn——0 次即无在途进程的死锁）`));
      const active = sdk.getActiveProcess(sid);
      softly(() => assert.ok(active && active !== p.handleBefore, active
        ? '在途进程仍是旧驻留 entry 句柄（应为 spawnForTask 新回合）'
        : '无在途进程（新任务回合未在飞 = 队列死锁）'));
      const queue = p.queueEvents.slice(p.queueSnap).filter((e) => e.sessionId === sid);
      const userMsgCreated = queue.filter((e) => e.type === 'user_message_created' && e.taskId === task.id).length;
      softly(() => assert.equal(userMsgCreated, 1, `user_message_created ${userMsgCreated} 次（应恰 1：零重复消息）`));
      softly(() => assert.equal(p.taskMsgCreateCount(task.id), 1, `任务 user 消息落库 ${p.taskMsgCreateCount(task.id)} 次（应恰 1：零重复消息）`));
      softly(() => assert.equal(p.pushes.length, 0, `失效驻留流被 push ${p.pushes.length} 帧（应 0）`));
      const runningRows = overview.executed.filter((h) => h.taskId === task.id && h.outcome === 'running').length;
      softly(() => assert.equal(runningRows, 1, `executed 中本任务 running 行 ${runningRows} 条（应恰 1：空闲分支不摘除）`));
      softly(() => assert.ok(!queue.some((e) => e.type === 'task_settled' || e.type === 'queue_halted'), `出现 task_settled/queue_halted：queue=[${queue.map((e) => String(e.type)).join(',')}]`));
    },
    livenessProbe: async (p, softly) => {
      // 端到端活性：新任务回合 result 放行 → 正常结算（队列未死锁）。
      p.queries[p.queries.length - 1]!.emit(R3_RESULT);
      await r3Sleep(400);
      softly(() => assert.equal(p.task.status, 'completed', `端到端活性：result 放行后 task.status=${p.task.status}（应 completed——队列未死锁、正常结算）`));
      const overview = tqe.getQueueOverview(p.sid);
      softly(() => assert.equal(overview.state.status, 'standby', `端到端活性：state.status=${overview.state.status}（应 standby——队列不死锁、正常收口）`));
      softly(() => assert.equal(overview.state.currentTaskId, null, `端到端活性：currentTaskId=${String(overview.state.currentTaskId)}（应 null）`));
    },
  });
  assert.deepEqual(faults, [], faults.join('；'));
});

sdk.__setSdkQueryFactoryForTest(null);

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
}

void main();
