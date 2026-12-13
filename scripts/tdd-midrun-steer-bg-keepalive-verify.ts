// tdd-midrun-steer-bg-keepalive-verify.ts
// P5（docs/plans/2026-12-01-five-items-enhancements-plan.md §4-P5）契约卷：
// 运行中「中途引导（Steer）」与后台子任务保活释放 / 前台转后台。
// 用例正本 = 计划 P5.4 表 P5-TC01..TC17（含裁决 D-03 拆分的 TC10a/TC10b）全部 18 条。
// 裁决依据 = 计划 §2 表 D-03（附件双轨）/ D-04（task_started 门控）/ D-08（turn-boundary 跳过 user:steer）
//           + §3.2 SDK 探针铁律 T1（单流复用，严禁重复 streamInput）/ T2（setModel 5s 超时）/ T3（严禁无参
//           backgroundTasks()、result 时严禁 settle()+return 强杀）。
// R2（round-002 评审）增补（2026-12-04）：F 组 8 项（4 个整改点拆分）——R2-BE-P1-03 驻留期权限档
// 兜底（守卫放行 background_waiting + 快照回写 + 复用前不一致先切换）、R2-BE-P2-01 三处驻留代际
// 复核（beginResidingTurn 仅驻留态放行 / CHAT_SEND 落库 push 前复核 / popExecute push 前复核撤回）、
// R2-BE-P3-01 缺盘附件 AttachmentInputError fail-closed 与升格回读、R2-FE-P3-02 MessageList
// interruptedFinalTextIds 跳过 user:steer（行为直测）。
// R3（round-003 评审）增补（2026-12-05）：R3-P2-01 popExecute 驻留复核三分流结构钉——被唤醒/抢占
// 撤回收进 getActiveProcess 门控块并前置代际守卫；驻留已移除空闲不 return、落回常规 spawn（零死锁）；
// R3-P3-01 CHAT_SEND 驻留复用权限漂移兜底成功支补 clearSessionPermissionBook（与 CHAT_SET_PERMISSION_MODE 严格对称）。
// R3-P3-02 运行时行为用例落 hold-stop 卷（R2-BE-P1-03 驻留态切档放行 / R2-BE-P2-01 running 态拒推进）、本卷跨卷钉。
//
// 覆盖形态（与仓内惯例一致：结构断言 + 纯函数直测，不 import Electron 运行时）：
//   直测侧：toStreamingPrompt 控制器（FIFO / push settled 返 false / settle 幂等 / 单流复用
//           startSdkQuery 恰 1 次——T1 铁律结构断言）、computeTurnStartIndex 跳过 user:steer
//          （D-08）、turn-projection 快照驻留字段（P5-TC16 静态面）。
//   结构侧：CHAT_STEER 门控与 fail-closed 文案（TC07/TC10b）、CHAT_SEND 驻留复用与
//           BACKGROUND_RESTART_REQUIRED 确认链（TC09/TC11/TC12）、CHAT_BACKGROUND_TASK 双锁死
//          （TC17/D-04）、runQuery result 双路与 background_waiting 保活（TC03/TC05/TC08）、
//           渲染层三处（ToolCallBlock .tool-row__bg-bar 门控 / TurnTimer 后台指示 / MessageBubble
//           「中途引导」tag）与 turn-projection 新字段。
// 形态对齐 scripts/tdd-turn-projection-verify.ts / tdd-ui-polish-u2-single-send-slot-verify.ts。
// 运行：node node_modules/tsx/dist/cli.mjs scripts/tdd-midrun-steer-bg-keepalive-verify.ts

import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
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
/** 提取顶层函数段：从签名出现处到其后第一个列 0 的 '}'（本仓库顶层函数收口风格）。 */
function topLevelFunction(src: string, signature: string): string {
  const start = src.indexOf(signature);
  if (start === -1) return '';
  const end = src.indexOf('\n}', start);
  return end === -1 ? '' : src.slice(start, end);
}
/** 剥离短函数体里的 TS 类型标注（仅参数/返回值标注，R1 行为直测用——剥离后可 new Function 求值）。 */
function stripTsAnnotations(src: string): string {
  return src.replace(/:\s*string\b/g, '').replace(/:\s*boolean\b/g, '');
}
/** 提取 Pinia getter 体内 return 的箭头函数文本（getter 收口 = '\n    },'），剥尾部独立分号。 */
function extractGetterArrow(src: string, marker: string): string {
  const start = src.indexOf(marker);
  if (start === -1) return '';
  const bodyStart = src.indexOf('return (', start);
  if (bodyStart === -1) return '';
  const end = src.indexOf('\n    },', bodyStart);
  return end === -1 ? '' : src.slice(bodyStart + 'return '.length, end).trim().replace(/;\s*$/, '');
}

const sdkBackend = readRel('src/main/modules/sdk-backend.ts');
const queueEngineSrc = readRel('src/main/modules/task-queue-engine.ts');
const ipcHandlers = readRel('src/main/ipc-handlers.ts');
const ipcTypes = readRel('src/shared/types/ipc.ts');
const attachmentTypes = readRel('src/shared/types/attachment.ts');
const cliTypes = readRel('src/shared/types/cli.ts');
const turnBoundarySrc = readRel('src/shared/turn-boundary.ts');
const turnProjectionSrc = readRel('src/main/modules/turn-projection.ts');
const preloadApi = readRel('src/preload/api.ts');
const webBridge = readRel('src/renderer/web/web-bridge.ts');
const sessionStoreSrc = readRel('src/renderer/stores/session-store.ts');
const useChatSrc = readRel('src/renderer/composables/use-chat.ts');
const messageBubbleSrc = readRel('src/renderer/components/chat/MessageBubble.vue');
const messageListSrc = readRel('src/renderer/components/chat/MessageList.vue');
const toolCallBlockSrc = readRel('src/renderer/components/chat/ToolCallBlock.vue');
const turnTimerSrc = readRel('src/renderer/components/chat/TurnTimer.vue');
const turnDiffAttachSrc = readRel('src/renderer/utils/turn-diff-attach.ts');
const groupMessagesSrc = readRel('src/renderer/utils/group-messages.ts');

async function main(): Promise<void> {
  console.log('=== P5 · A 组 纯函数/模块直测（toStreamingPrompt 控制器 / turn-boundary D-08 / 快照驻留字段） ===');

  // ── P5-TC01/TC15 共同底层：toStreamingPrompt 单生命周期可 push 控制器 ──
  type HandleModule = typeof import('../src/main/modules/sdk-backend');
  let sbMod: HandleModule | null | undefined;
  async function loadSb(): Promise<HandleModule | null> {
    if (sbMod === undefined) {
      try { sbMod = await import('../src/main/modules/sdk-backend'); }
      catch { sbMod = null; }
    }
    return sbMod;
  }

  await check('P5-TC01① toStreamingPrompt 控制器形态：push(msg):boolean / settle():void / initialMessages 首条 string 规范为带 uuid 的 SDKUserMessage', async () => {
    const m = await loadSb();
    assert.ok(m, 'sdk-backend 模块装载失败');
    assert.equal(typeof m.toStreamingPrompt, 'function', 'toStreamingPrompt 未导出');
    const h = m.toStreamingPrompt('hello');
    assert.equal(typeof h.push, 'function', '控制器缺 push(msg):boolean（Steer 推送通道缺失）');
    assert.equal(typeof h.settle, 'function', '控制器缺 settle()（幂等收口缺失）');
    assert.ok(h.iterable, '控制器缺 iterable');
    // 首条 string 规范为带客户端 uuid 的 SDKUserMessage（计划 P5.1-A）。
    const first = await h.iterable[Symbol.asyncIterator]().next();
    const msg = first.value as { type: string; uuid?: string; message?: { role: string; content: Array<{ type: string; text?: string }> } };
    assert.equal(msg?.type, 'user', '首条消息非 user 类型');
    assert.ok(typeof msg.uuid === 'string' && msg.uuid.length > 0, '首条 string 未规范为带 uuid 的 SDKUserMessage');
    assert.equal(msg.message?.role, 'user', '首条内层 message.role 非 user');
    assert.equal(msg.message?.content?.[0]?.type, 'text', '首条 content 首块非 text');
    assert.equal(msg.message?.content?.[0]?.text, 'hello', '首条 text 内容漂移');
    h.settle();
  });

  await check('P5-TC01② push FIFO 有序注入：initial 消息先出、queue 严格 FIFO（#1 → #2，TC15 快速连发零乱序）', async () => {
    const m = await loadSb();
    assert.ok(m, 'sdk-backend 模块装载失败');
    const h = m.toStreamingPrompt('base');
    assert.equal(h.push({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'steer-1' }] }, parent_tool_use_id: null, priority: 'next' } as never), true, 'push 存活流应返 true');
    assert.equal(h.push({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'steer-2' }] }, parent_tool_use_id: null, priority: 'next' } as never), true, '第二条 push 应返 true');
    h.settle();
    const it = h.iterable[Symbol.asyncIterator]();
    const order: string[] = [];
    for (let i = 0; i < 3; i++) {
      const r = await it.next();
      if (r.done) break;
      const c = (r.value as { message?: { content?: Array<{ type: string; text?: string }> } }).message?.content ?? [];
      order.push(c.find((p) => p.type === 'text')?.text ?? '');
    }
    assert.deepEqual(order, ['base', 'steer-1', 'steer-2'], `FIFO 顺序漂移：${JSON.stringify(order)}`);
    // settle 后流自然收尾（不永久挂起）。
    const tail = await it.next();
    assert.ok(tail.done === true, 'settle 后流未收尾（生成器泄漏/永久挂起）');
  });

  await check('P5-TC13 push settled 返 false（进程崩溃/收口后引导快速明确失败不挂起）+ settle 幂等（重复调用零异常）', async () => {
    const m = await loadSb();
    assert.ok(m, 'sdk-backend 模块装载失败');
    const h = m.toStreamingPrompt('x');
    h.settle();
    h.settle(); // 幂等：二次调用不得抛
    assert.equal(h.push({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'late' }] }, parent_tool_use_id: null } as never), false, 'settled 后 push 应返 false（TC13 失败判据）');
    // settled 后 push 的消息不得混入下一次消费。
    const it = h.iterable[Symbol.asyncIterator]();
    const r1 = await it.next();
    assert.equal(((r1.value as { message?: { content?: Array<{ type: string; text?: string }> } }).message?.content?.[0] as { text?: string })?.text, 'x', 'settled 后首条基线漂移');
    const r2 = await it.next();
    assert.ok(r2.done === true, 'settled 后流未收尾');
  });

  await check('P5-TC01③ 单流复用铁律 T1：全生命周期 startSdkQuery(streamingPrompt.iterable, sdkOptions) 形态存在且 runQuery 不重复 streamInput（严禁二次 streamInput() 调用站点）', () => {
    assert.ok(sdkBackend, 'sdk-backend.ts 不存在');
    // T1 结构面：runQuery 只把 streamingPrompt.iterable 传给 startSdkQuery（resume 重试复用同一
    // iterable 是「重新消费同一长开流」，非新建短流——旧形态 'startSdkQuery(prompt,' 必须为零）。
    assert.ok(sdkBackend.includes('startSdkQuery(streamingPrompt.iterable, sdkOptions)'), 'runQuery 未以 streamingPrompt.iterable 启动 SDK query');
    assert.ok(!/startSdkQuery\(prompt,/.test(sdkBackend), '存在 startSdkQuery(prompt, 裸调用（T1 单流复用被破坏）');
    assert.ok(!sdkBackend.includes('query.streamInput('), '出现直接调 query.streamInput() 站点（T1 铁律：严禁多次 streamInput）');
    // push 控制器签名钉：接口带 push 返回 boolean 与 settle。
    assert.ok(/push\(msg: SDKUserMessage\): boolean;/.test(sdkBackend), 'StreamingPromptHandle 接口缺 push(msg): boolean 形态');
    assert.ok(/settle\(\): void;/.test(sdkBackend), 'StreamingPromptHandle 接口缺 settle(): void 形态');
  });

  // ── P5-TC02/TC02 后半：D-08 turn-boundary 跳过 user:steer ──
  await check('P5-TC02 computeTurnStartIndex 跳过 user:steer（D-08）：引导消息不切裂同轮去重边界；普通 user 仍是回合起界（向后兼容）', async () => {
    type Tm = typeof import('../src/shared/turn-boundary');
    let tb: Tm | null | undefined;
    if (tb === undefined) { try { tb = await import('../src/shared/turn-boundary'); } catch { tb = null; } }
    assert.ok(tb, 'turn-boundary 模块装载失败');
    const msgs = [
      { role: 'user' as const },
      { role: 'assistant' as const },
      { role: 'user' as const, processKind: 'user:steer' },
      { role: 'assistant' as const },
    ];
    // 引导消息不得成为回合起界：本回合左界仍是首条普通 user 的下一位置（index 1）。
    assert.equal(tb.computeTurnStartIndex(msgs), 1, 'computeTurnStartIndex 误把 user:steer 当新回合起点（D-08 回归）');
    // 向后兼容：签名放宽为 Pick<Message,'role'> & { processKind?: string | null }——纯 role 数组照常工作。
    assert.equal(tb.computeTurnStartIndex([{ role: 'user' as const }, { role: 'assistant' as const }]), 1, '纯 role 数组回退失败（向后兼容破坏）');
    assert.equal(tb.computeTurnStartIndex([]), 0, '空数组应返 0');
    assert.equal(tb.computeTurnStartIndex([{ role: 'assistant' as const }]), 1, '无 user 消息应返 messages.length');
    // 结构面：实现里必须显式排除 user:steer。
    assert.ok(turnBoundarySrc.includes("'user:steer'"), 'turn-boundary.ts 未显式排除 user:steer（D-08 实现缺失）');
    assert.ok(/processKind\?: string \| null/.test(turnBoundarySrc), 'computeTurnStartIndex 签名未放宽 processKind?: string | null');
  });

  // ── R2-F-P3-4（round-002 F2）：hasLocalCommandOutputMessage 回合边界跳过 user:steer（D-08 第 6 处）──
  // 行为直测：同回合 slash 命令 output → 中途引导（user:steer）→ result 场景下，命令输出仍锚定
  // 本回合（扫描穿越 steer 不截断）；普通真实 user 仍截断扫描（本回合限定语义向后兼容）。
  await check('P5-R2·hasLocalCommandOutputMessage 跳过 user:steer（D-08 第 6 处·R2-F-P3-4）：命令输出→中途引导→result 场景命令输出仍锚定本回合；普通 user 仍截断扫描（向后兼容）', async () => {
    type UcModule = typeof import('../src/renderer/composables/use-chat');
    let uc: UcModule | null | undefined;
    if (uc === undefined) {
      try { uc = await import('../src/renderer/composables/use-chat'); } catch { uc = null; }
    }
    assert.ok(uc, 'use-chat 模块装载失败');
    // tsx CJS 互操作：命名导出可能挂在 default 命名空间下（两种形态都兼容取用）。
    /* eslint-disable @typescript-eslint/no-explicit-any */
    const ucAny = uc as any;
    const hasLcom: ((msgs: Array<{ role: string; processKind?: string; content?: string }>, resultText: string) => boolean) | undefined =
      ucAny.hasLocalCommandOutputMessage ?? ucAny.default?.hasLocalCommandOutputMessage;
    /* eslint-enable @typescript-eslint/no-explicit-any */
    assert.equal(typeof hasLcom, 'function', 'hasLocalCommandOutputMessage 未导出');
    const cmdOut = '$ npm test\nAll 5 tests passed';
    type Msg = { role: string; processKind?: string; content?: string };
    // 同回合场景（时间序）：slash 命令 user → 命令输出 system → 中途引导 user:steer → 引导后 assistant。
    // steer 不是回合边界：扫描必须穿越它继续向前找到本回合命令输出（result 补出去重命中）。
    const sameTurn: Msg[] = [
      { role: 'user', processKind: 'user:slash_command' },
      { role: 'system', processKind: 'system:local_command_output', content: cmdOut },
      { role: 'user', processKind: 'user:steer' },
      { role: 'assistant' },
    ];
    assert.equal(hasLcom!(sameTurn, cmdOut), true, 'steer 截断扫描：同回合命令输出未被锚定（D-08 第 6 处回归·R2-F-P3-4）');
    // 真实普通 user（非 steer）仍是回合边界：跨回合后命令输出不再锚定（本回合限定语义保留）。
    const crossedTurn: Msg[] = [
      { role: 'user', processKind: 'user:slash_command' },
      { role: 'system', processKind: 'system:local_command_output', content: cmdOut },
      { role: 'user' },
    ];
    assert.equal(hasLcom!(crossedTurn, cmdOut), false, '普通 user 未截断扫描（回合边界语义被 steer 修复破坏）');
    // 负样本：无命令输出（仅 steer + assistant）应返 false（防恒真假绿）。
    const noCmdOut: Msg[] = [
      { role: 'user' },
      { role: 'assistant' },
      { role: 'user', processKind: 'user:steer' },
      { role: 'assistant' },
    ];
    assert.equal(hasLcom!(noCmdOut, cmdOut), false, '无命令输出场景应返 false（判定恒真回归）');
    // 结构面：实现必须显式排除 user:steer（与 use-chat 其余三处 D-08 同口径）。
    const fnSeg = topLevelFunction(useChatSrc, 'export function hasLocalCommandOutputMessage(');
    assert.ok(fnSeg.includes("'user:steer'"), 'hasLocalCommandOutputMessage 未显式排除 user:steer（D-08 第 6 处·结构面缺失）');
  });

  // ── P5-TC16 静态面：turn-projection 快照驻留字段 + getSnapshot 无投影时驻留回包 ──
  await check('P5-TC16 静态：TurnProjectionSnapshot 新增 backgroundResiding/backgroundableToolUseIds/interruptedThinkingBridge（InterruptedThinkingBridgeView 从 shared/types/cli.ts 导入）+ getSnapshot 无进行中投影但有驻留时仍返回快照', () => {
    assert.ok(turnProjectionSrc, 'turn-projection.ts 不存在');
    assert.ok(/backgroundResiding: boolean;/.test(turnProjectionSrc), '快照缺 backgroundResiding: boolean');
    assert.ok(/backgroundableToolUseIds: string\[\];/.test(turnProjectionSrc), '快照缺 backgroundableToolUseIds: string[]');
    assert.ok(/interruptedThinkingBridge: InterruptedThinkingBridgeView \| null;/.test(turnProjectionSrc), '快照缺 interruptedThinkingBridge 字段');
    assert.ok(turnProjectionSrc.includes("from '../../shared/types/cli'"), 'turn-projection 未从 shared/types/cli 导入桥接视图类型');
    assert.ok(cliTypes.includes('export interface InterruptedThinkingBridgeView'), 'cli.ts 未定义 InterruptedThinkingBridgeView（本点 3 新事件同文件定义）');
    // getSnapshot 无进行中投影但有驻留/待桥接时仍返回含这些状态的快照（计划 P5.1-E3）。
    const getSnapshotSeg = topLevelFunction(turnProjectionSrc, 'export function getSnapshot(');
    assert.ok(getSnapshotSeg !== '', 'getSnapshot 段提取失败');
    // R1-P2-16（L174 修脆）：确定性判定——无投影兜底快照（含 backgroundResiding）必须先于
    // return null 出现（有附着态绝不返回 null）。
    const bgResidingIdx = getSnapshotSeg.indexOf('backgroundResiding');
    const returnNullIdx = getSnapshotSeg.indexOf('return null;');
    assert.ok(bgResidingIdx > -1, 'getSnapshot 兜底段缺 backgroundResiding 字段');
    assert.ok(returnNullIdx > -1, 'getSnapshot 缺 return null 出口（全无附着态形态缺失）');
    assert.ok(bgResidingIdx < returnNullIdx, 'getSnapshot 兜底快照未先于 return null（有附着态仍返回 null 即漏拉）');
  });

  // ── P5-TC16 双端还原：CliEvent 三新事件 + 快照视图三字段 ──
  await check('P5-TC16 双端：cli.ts 三新事件（background_residency_changed/thinking_bridge_changed/session_rewound）入 CliEvent 联合 + preload TurnProjectionSnapshotView 镜像三字段 + web-bridge use-chat 消费接线', () => {
    assert.ok(/background_residency_changed/.test(cliTypes), 'cli.ts 缺 background_residency_changed 事件');
    assert.ok(/thinking_bridge_changed/.test(cliTypes), 'cli.ts 缺 thinking_bridge_changed 事件');
    assert.ok(/session_rewound/.test(cliTypes), 'cli.ts 缺 session_rewound 事件（本点定义、P7 消费）');
    const unionIdx = cliTypes.indexOf('export type CliEvent =');
    const unionSeg = unionIdx === -1 ? '' : cliTypes.slice(unionIdx, cliTypes.indexOf(';', unionIdx));
    for (const t of ['CliBackgroundResidencyChangedEvent', 'CliThinkingBridgeChangedEvent', 'CliSessionRewoundEvent']) {
      assert.ok(unionSeg.includes(t), `CliEvent 联合缺 ${t}`);
    }
    // preload 镜像（web 端从主进程运行时快照无偏差还原，TC16 断言「快照驱动」）。
    assert.ok(/backgroundResiding:\s*boolean;/.test(preloadApi), 'preload TurnProjectionSnapshotView 镜像缺 backgroundResiding');
    assert.ok(/backgroundableToolUseIds:\s*string\[\];/.test(preloadApi), 'preload 镜像缺 backgroundableToolUseIds');
    // 渲染层消费：session-store 由 background_residency_changed 与 getRuntimeSnapshot 驱动。
    assert.ok(/backgroundResidencyChanged|background_residency_changed/.test(sessionStoreSrc), 'session-store 未消费 background_residency_changed');
    assert.ok(/backgroundResidingBySession/.test(sessionStoreSrc), 'session-store 缺 backgroundResidingBySession 状态');
    assert.ok(/backgroundableToolUseIdsBySession/.test(sessionStoreSrc), 'session-store 缺 backgroundableToolUseIdsBySession 状态');
    assert.ok(/isToolUseBackgroundable/.test(sessionStoreSrc), 'session-store 缺 isToolUseBackgroundable getter（ToolCallBlock 门控数据源）');
  });

  console.log('=== P5 · B 组 CHAT_STEER（D-03 双轨 / TC07 空白拦截 / TC10a 图片直通 / TC10b 拒收保草稿 / TC13 不挂起） ===');

  await check('P5-TC01/TC10a CHAT_STEER 注册：IPC 通道 + handler + payload 形状校验 + priority:\'next\' + uuid 落库 user:steer', () => {
    assert.ok(ipcTypes.includes("CHAT_STEER: 'chat:steer'"), 'IPC_CHANNELS 缺 CHAT_STEER: chat:steer');
    assert.ok(ipcTypes.includes("CHAT_BACKGROUND_TASK: 'chat:backgroundTask'"), 'IPC_CHANNELS 缺 CHAT_BACKGROUND_TASK: chat:backgroundTask');
    assert.ok(ipcHandlers.includes('regInvokeHandler(IPC_CHANNELS.CHAT_STEER'), 'ipc-handlers 未注册 CHAT_STEER handler');
    const steerSeg = topLevelFunction(ipcHandlers, 'regInvokeHandler(IPC_CHANNELS.CHAT_STEER');
    assert.ok(steerSeg !== '', 'CHAT_STEER handler 段提取失败');
    assert.ok(steerSeg.includes('validateChatSendPayloadShape(payload)'), 'CHAT_STEER 未做 payload 形状校验（TC07 空白拦截的第一道闸）');
    assert.ok(steerSeg.includes("priority: 'next'"), 'CHAT_STEER 构造 SDKUserMessage 未带 priority:\'next\'（T1：\'now\' 会强杀运行中工具）');
    assert.ok(steerSeg.includes("processKind: 'user:steer'"), 'CHAT_STEER 落库未带 processKind user:steer');
    // R1-P2-16（L208 去重言式）+ R1-P3-04：steer 落库必须补传 sdkMessageUuid 且与推送 uuid 同源字面。
    assert.ok(steerSeg.includes('sdkMessageUuid: steerUuid'), 'steer 落库未补传 sdkMessageUuid: steerUuid（与推送 uuid 同源，R1-P3-04）');
    assert.ok(steerSeg.includes('.push('), 'CHAT_STEER 未调 streamingPrompt.push（注入通道缺失）');
    // push 失败回滚删消息恢复草稿（TC13 不挂起 + 引导注入瞬间崩溃回滚）。
    assert.ok(steerSeg.includes('deleteMessage'), 'CHAT_STEER 缺 push 失败回滚 deleteMessage（TC13）');
    assert.ok(steerSeg.includes("markAttachmentsStatus") || steerSeg.includes('markAttachmentsStatus'), 'CHAT_STEER 缺附件升格（persisted_message 载荷带附件）');
    assert.ok(steerSeg.includes('persisted_message'), 'CHAT_STEER 缺 persisted_message 推送（TC02 落库可见性）');
  });

  await check('P5-TC07 纯空白无附件被前置拦截：isEmptySubmission 门控在 push 之前（不注入空引导帧）', () => {
    const steerSeg = topLevelFunction(ipcHandlers, 'regInvokeHandler(IPC_CHANNELS.CHAT_STEER');
    assert.ok(steerSeg.includes('isEmptySubmission'), 'CHAT_STEER 缺 isEmptySubmission 空白拦截（TC07）');
    // 门控序：空白拦截先于流注入（streamingPrompt.push——content.push 是 payload 构造不算）。
    const emptyIdx = steerSeg.indexOf('isEmptySubmission');
    const pushIdx = steerSeg.indexOf('streamingPrompt.push');
    assert.ok(emptyIdx > -1 && pushIdx > -1 && emptyIdx < pushIdx, '空白拦截未先于流注入（TC07 空帧可能灌入）');
  });

  await check('P5-TC10a 直传图片原生直通：r.kind === image && isSupportedDirectImage 放行分支存在于 CHAT_STEER（base64 image content block 随 priority:\'next\' 注入）', () => {
    const steerSeg = topLevelFunction(ipcHandlers, 'regInvokeHandler(IPC_CHANNELS.CHAT_STEER');
    assert.ok(steerSeg.includes('isSupportedDirectImage'), 'CHAT_STEER 缺 isSupportedDirectImage 直传图片判定（D-03 双轨①）');
    assert.ok(steerSeg.includes("kind === 'image'") || steerSeg.includes("'image'"), 'CHAT_STEER 缺 image kind 分支');
  });

  await check('P5-TC10b 未挂载非图片文件 fail-closed：提示文案严格等于「运行中带非图片附件请点亮【队列】排队发送」+ mountedAdditionalDirectories 门控先于 push', () => {
    const steerSeg = topLevelFunction(ipcHandlers, 'regInvokeHandler(IPC_CHANNELS.CHAT_STEER');
    const EXACT = '运行中带非图片附件请点亮【队列】排队发送';
    assert.ok(ipcHandlers.includes(EXACT), `fail-closed 文案漂移（必须严格等于「${EXACT}」）`);
    assert.ok(steerSeg.includes('mountedAdditionalDirectories'), 'CHAT_STEER 缺 mountedAdditionalDirectories 挂载目录门控（D-03 双轨②）');
    const mountIdx = steerSeg.indexOf('mountedAdditionalDirectories');
    const pushIdx = steerSeg.indexOf('streamingPrompt.push');
    assert.ok(mountIdx > -1 && pushIdx > -1 && mountIdx < pushIdx, '挂载门控未先于流注入（静默丢附件回归）');
  });

  await check('P5-TC13 CHAT_STEER 门控序：getRunningEntry（state===running）且 query/streamingPrompt 具备才受理（否则立即明确失败不挂起）——门控先于落库', () => {
    const steerSeg = topLevelFunction(ipcHandlers, 'regInvokeHandler(IPC_CHANNELS.CHAT_STEER');
    const stateIdx = steerSeg.indexOf('getRunningEntry');
    const createIdx = steerSeg.indexOf('createMessage');
    assert.ok(stateIdx > -1, 'CHAT_STEER 缺 getRunningEntry（state===running）门控');
    assert.ok(createIdx > -1 && stateIdx < createIdx, '运行态门控未先于落库（挂起/占位风险）');
    assert.ok(steerSeg.includes('streamingPrompt'), 'CHAT_STEER 未校验 entry.streamingPrompt（无注入通道时须立即失败）');
  });

  console.log('=== P5 · C 组 runQuery 双路与后台驻留（TC03/TC05/TC08 保活 + T3 铁律） ===');

  await check('P5-TC03/TC05 result 分支双路：activeBackgroundTaskIds.size > 0 时不 deleteEntry/不 emitExit/不 settle/不 return，转 background_waiting + continue 保活（T3）', () => {
    const resultIdx = sdkBackend.indexOf("if (type === 'result')");
    assert.ok(resultIdx > -1, 'runQuery result 分支未找到');
    const resultSeg = sdkBackend.slice(resultIdx, sdkBackend.indexOf("\n    // 流正常结束", resultIdx) > -1 ? sdkBackend.indexOf("\n    // 流正常结束", resultIdx) : resultIdx + 9000);
    assert.ok(resultSeg.includes('activeBackgroundTaskIds.size'), 'result 分支缺活跃后台任务判定（双路缺失）');
    assert.ok(resultSeg.includes("background_waiting"), 'result 分支缺 background_waiting 置位（TC03）');
    assert.ok(resultSeg.includes('continue;') || resultSeg.includes('continue'), 'result 分支缺 continue 保活（T3：严禁 settle+return 强杀）');
    // T3 结构面：驻留分支段（从 size>0 判定到 continue）内严禁 settle()/deleteEntry/emitExit。
    const bgStart = resultSeg.indexOf('activeBackgroundTaskIds.size > 0');
    const bgEnd = resultSeg.indexOf('deleteEntry(sessionId, entry);', bgStart > -1 ? bgStart : 0);
    const residencySeg = bgStart > -1 && bgEnd > bgStart ? resultSeg.slice(bgStart, bgEnd) : '';
    assert.ok(residencySeg !== '', '驻留分支段提取失败');
    assert.ok(!residencySeg.includes('streamingPrompt.settle()'), '驻留分支内出现 settle()（T3 强杀风险）');
    assert.ok(!residencySeg.includes('emitExit('), '驻留分支内出现 emitExit（前台终态误发）');
    assert.ok(resultSeg.includes('background_residency_changed'), 'result 分支缺驻留事件推送（TC16 双端同步）');
  });

  await check('P5-TC05 task_started/task_notification 集合维护：started 入 activeBackgroundTaskIds + toolUseId 入 backgroundableToolUseIds + 清 idleCloseTimer + 推驻留事件；notification 出集合且归零启动 10s 空等 idleCloseTimer（A3 同步：3s→10_000/BACKGROUND_IDLE_CLOSE_MS）', () => {
    assert.ok(sdkBackend.includes('activeBackgroundTaskIds.add('), '缺 task_started 入集合');
    assert.ok(sdkBackend.includes('backgroundableToolUseIds.add('), '缺 task_started(toolUseId) 入可转后台集合（D-04）');
    // R2-F-P3-1（round-002 评审）：旧形态 `includes('activeBackgroundTaskIds.delete(') || includes('.delete(')`
    // 第二支对整文件近恒真（任何无关 .delete( 调用都命中），断言退化为永真——删除宽松支仅留精确锚，
    // 并附负样本自检（仅含无关 .delete( 的反例文本对精确锚必 false，防回潮）。
    assert.ok(sdkBackend.includes('activeBackgroundTaskIds.delete('), '缺 task_notification 出集合（activeBackgroundTaskIds.delete( 精确锚）');
    assert.ok(!'queueMap.delete(id); cache.delete(k);'.includes('activeBackgroundTaskIds.delete('), '精确锚负样本自检失败：仅含无关 .delete( 的反例文本不应命中（断言退化回宽松形态）');
    assert.ok(sdkBackend.includes('idleCloseTimer'), '缺 idleCloseTimer 保活计时器字段');
    // A3（2026-12-05 七项修复，D9/裁决 R4）同步：空等收敛窗 3000ms → 10_000ms（常量
    // BACKGROUND_IDLE_CLOSE_MS = 10_000 单源；armBackgroundIdleCloseTimer 统一读 seam）。
    assert.ok(/10_000|BACKGROUND_IDLE_CLOSE_MS/.test(sdkBackend), '缺 10s 空等收敛计时（A3 10_000/BACKGROUND_IDLE_CLOSE_MS）');
    assert.ok(sdkBackend.includes('armBackgroundIdleCloseTimer'), '缺 armBackgroundIdleCloseTimer 空等计时挂点（A3 收口链统一）');
    assert.ok(sdkBackend.includes('background_residency_changed'), 'sdk-backend 缺 background_residency_changed 推送');
    assert.ok(/armAfterBackgroundIdle/.test(sdkBackend), '缺 armAfterBackgroundIdle 优雅收口挂点');
  });

  await check('P5-TC05 background_waiting 自动唤醒续跑：for await 顶部 init/stream_event/assistant 唤醒清 timer 置 running + 推 residing:false', () => {
    const loopIdx = sdkBackend.indexOf('for await (const sdkMsg of query as AsyncGenerator');
    assert.ok(loopIdx > -1, 'runQuery for await 未找到');
    const wakeIdx = sdkBackend.indexOf("background_waiting", loopIdx);
    assert.ok(wakeIdx > -1 && wakeIdx - loopIdx < 12000, 'for await 内缺 background_waiting 唤醒分支（TC05）');
    const wakeSeg = sdkBackend.slice(wakeIdx - 400, wakeIdx + 1600);
    assert.ok(/entry\.state = 'running'/.test(wakeSeg), '唤醒段缺 state 置 running');
    assert.ok(wakeSeg.includes('turn_started') || wakeSeg.includes('noteTurnStarted'), '唤醒段缺 noteTurnStarted/turn_started（续跑回合起点登记）');
    assert.ok(wakeSeg.includes('beginUserTurn'), '唤醒段缺 beginUserTurn（队列引擎记账）');
    assert.ok(wakeSeg.includes('resetStallTracker'), '唤醒段缺 resetStallTracker（卡死计时跨回合复位）');
  });

  await check('P5-TC08 markSessionDeleted 全量清口：idleCloseTimer / activeBackgroundTaskIds / backgroundableToolUseIds / interruptedThinkingBridges / newlyMaterializedTransientSessions（存在即清防御写法）', () => {
    const seg = topLevelFunction(sdkBackend, 'export function markSessionDeleted(');
    assert.ok(seg !== '', 'markSessionDeleted 段提取失败');
    for (const key of ['clearIdleCloseTimer', 'activeBackgroundTaskIds', 'backgroundableToolUseIds', 'interruptedThinkingBridges', 'newlyMaterializedTransientSessions']) {
      assert.ok(seg.includes(key), `markSessionDeleted 缺 ${key} 清口（TC08 泄漏回归）`);
    }
  });

  await check('P5-TC03 存活判定放行面：isEntryActive 对 background_waiting 判 false（前台占坑释放）+ isCurrentEntry 放行 background_waiting（for await 继续收事件）', () => {
    const activeSeg = topLevelFunction(sdkBackend, 'function isEntryActive(');
    const currentSeg = topLevelFunction(sdkBackend, 'function isCurrentEntry(');
    assert.ok(activeSeg !== '' && currentSeg !== '', '存活判定函数段提取失败');
    assert.ok(/'pending'/.test(activeSeg) && /'running'/.test(activeSeg), 'isEntryActive 未按 pending/running 白名单判定（background_waiting 须判 false）');
    assert.ok(/'finished'/.test(currentSeg) && /'aborting'/.test(currentSeg), 'isCurrentEntry 未排除 aborting/finished');
    assert.ok(!currentSeg.includes("'finished' &&") || currentSeg.includes("state !== 'aborting' && state !== 'finished'"), 'isCurrentEntry 判定形态漂移');
  });

  await check('P5-TC04/TC05 驻留查询导出面：hasActiveBackgroundTasks / getBackgroundResidencyState / getResidingBackgroundEntry / backgroundRunningTask 四导出（chat-backend export * 透传）', () => {
    for (const fn of ['hasActiveBackgroundTasks', 'getBackgroundResidencyState', 'getResidingBackgroundEntry', 'backgroundRunningTask']) {
      assert.ok(new RegExp(`export (async )?function ${fn}\\(`).test(sdkBackend), `sdk-backend 未导出 ${fn}`);
    }
    const chatBackend = readRel('src/main/modules/chat-backend.ts');
    assert.ok(chatBackend.includes("export * from './sdk-backend'"), 'chat-backend 非 export * 形态（透传断裂须申报）');
  });

  await check('P5-TC03 SessionEntry 驻留字段齐备：state 五值 / activeBackgroundTaskIds / backgroundableToolUseIds / mountedAdditionalDirectories / spawnConfigSnapshot / idleCloseTimer / mainWindow', () => {
    const ifaceIdx = sdkBackend.indexOf('interface SessionEntry {');
    const ifaceSeg = ifaceIdx === -1 ? '' : sdkBackend.slice(ifaceIdx, sdkBackend.indexOf('\n}', ifaceIdx));
    assert.ok(ifaceSeg !== '', 'SessionEntry 接口未找到');
    for (const f of ['activeBackgroundTaskIds', 'backgroundableToolUseIds', 'mountedAdditionalDirectories', 'spawnConfigSnapshot', 'idleCloseTimer', 'mainWindow']) {
      assert.ok(ifaceSeg.includes(f), `SessionEntry 缺字段 ${f}`);
    }
    assert.ok(/'pending' \| 'running' \| 'background_waiting' \| 'aborting' \| 'finished'/.test(ifaceSeg), 'SessionEntry.state 未扩为五值');
  });

  console.log('=== P5 · D 组 CHAT_SEND 驻留复用与 CHAT_BACKGROUND_TASK（TC09/TC11/TC12/TC17） ===');

  await check('P5-TC11/TC12 CHAT_SEND 驻留复用：getResidingBackgroundEntry 检查 + BACKGROUND_RESTART_REQUIRED 前缀错误 + forceRestartBackground 时 killProcessAndWait 先停稳再 spawn', () => {
    const sendIdx = ipcHandlers.indexOf('regInvokeHandler(IPC_CHANNELS.CHAT_SEND');
    assert.ok(sendIdx > -1, 'CHAT_SEND handler 未找到');
    const sendSeg = ipcHandlers.slice(sendIdx, ipcHandlers.indexOf('regInvokeHandler(IPC_CHANNELS.CHAT_ABORT', sendIdx));
    assert.ok(sendSeg.includes('getResidingBackgroundEntry'), 'CHAT_SEND 缺驻留 entry 检查（TC11/TC12 前置）');
    assert.ok(sendSeg.includes('BACKGROUND_RESTART_REQUIRED'), 'CHAT_SEND 缺 BACKGROUND_RESTART_REQUIRED 前缀错误（前端 confirm 触发器）');
    assert.ok(sendSeg.includes('forceRestartBackground'), 'CHAT_SEND 未消费 forceRestartBackground');
    assert.ok(sendSeg.includes('killProcessAndWait'), 'CHAT_SEND 缺 killProcessAndWait 停稳再重启（TC12 双进程回归）');
  });

  await check('P5-TC12 killProcessAndWait 落地：sdk-backend 导出 await 停稳形态（Promise 包 exit + 兜底硬杀收口）', () => {
    const seg = topLevelFunction(sdkBackend, 'export async function killProcessAndWait(');
    assert.ok(seg !== '', 'killProcessAndWait 未导出/未实现');
    assert.ok(seg.includes('killProcess('), 'killProcessAndWait 未调 killProcess');
    assert.ok(/Promise|await/.test(seg), 'killProcessAndWait 非 await 停稳形态');
  });

  await check('P5-TC11 BACKGROUND_RESTART_REQUIRED 文案锚：跨供应商中止提示含「切换供应商将中止运行中的后台子任务」（前端 confirm 消息）', () => {
    assert.ok(ipcHandlers.includes('切换供应商将中止运行中的后台子任务'), '缺跨供应商中止确认文案（TC11 弹窗消息）');
  });

  await check('P5-TC09 同供应商换模型 setModel 5s 超时降级：residingEntry.query.setModel 调用 + 5000ms 超时兜底 + 失败返 BACKGROUND_RESTART_REQUIRED', () => {
    const sendIdx = ipcHandlers.indexOf('regInvokeHandler(IPC_CHANNELS.CHAT_SEND');
    const sendSeg = ipcHandlers.slice(sendIdx, ipcHandlers.indexOf('regInvokeHandler(IPC_CHANNELS.CHAT_ABORT', sendIdx));
    assert.ok(sendSeg.includes('setModel'), 'CHAT_SEND 驻留复用缺 setModel 动态换模型（T2）');
    assert.ok(/5000|5_000/.test(sendSeg), 'setModel 缺 5s 超时（T2：非流式验证请求可能悬挂）');
  });

  await check('P5-TC09 同配置兼容免弹窗：spawnConfigSnapshot 比对 + 仅权限模式差异走 setRunningQueryPermissionMode 免确认（桥接消费点 P6 预留描述）', () => {
    const sendIdx = ipcHandlers.indexOf('regInvokeHandler(IPC_CHANNELS.CHAT_SEND');
    const sendSeg = ipcHandlers.slice(sendIdx, ipcHandlers.indexOf('regInvokeHandler(IPC_CHANNELS.CHAT_ABORT', sendIdx));
    assert.ok(sendSeg.includes('spawnConfigSnapshot'), 'CHAT_SEND 缺 spawnConfigSnapshot 配置比对（TC09 免弹窗依据）');
    assert.ok(sendSeg.includes('setRunningQueryPermissionMode') || sendSeg.includes('setPermissionMode'), '同配置兼容路径缺运行中权限模式控制通道（仅切权限档免弹窗）');
    // R1-P2-16（L363 修错位）：TC14 断言对象是驻留续发 push（省略 priority），不再错测 steer。
  });

  await check('P5-TC17 CHAT_BACKGROUND_TASK 双锁死（D-04）：toolUseId 非空校验（未就绪返固定 message）+ 委托 backgroundRunningTask（sdk-backend 侧 backgroundableToolUseIds.has 门 + 显式带参调用禁无参）', () => {
    assert.ok(ipcHandlers.includes('regInvokeHandler(IPC_CHANNELS.CHAT_BACKGROUND_TASK'), 'CHAT_BACKGROUND_TASK handler 未注册');
    const bgSeg = topLevelFunction(ipcHandlers, 'regInvokeHandler(IPC_CHANNELS.CHAT_BACKGROUND_TASK');
    assert.ok(bgSeg !== '', 'CHAT_BACKGROUND_TASK 段提取失败');
    assert.ok(bgSeg.includes('该任务尚未进入可转后台状态，请稍候重试'), '未就绪缺固定 message（D-04 文案）');
    assert.ok(bgSeg.includes('backgroundRunningTask('), 'handler 未委托 backgroundRunningTask（Set 门在 sdk-backend 侧）');
    // 全文件层面：严禁无参 backgroundTasks() 调用（T3 铁律）。
    assert.ok(!/backgroundTasks\(\s*\)/.test(sdkBackend), 'sdk-backend 出现无参 backgroundTasks() 调用（T3 铁律违背）');
    // 委托目标内含 backgroundableToolUseIds.has 门 + 显式带参 backgroundTasks(toolUseId)。
    const delegateSeg = topLevelFunction(sdkBackend, 'export async function backgroundRunningTask(');
    assert.ok(delegateSeg.includes('backgroundableToolUseIds.has(toolUseId)'), '委托目标缺 backgroundableToolUseIds.has(toolUseId) 门（D-04 后端锁）');
    assert.ok(delegateSeg.includes('backgroundTasks(toolUseId)'), '委托目标未显式带参调 backgroundTasks(toolUseId)（T3）');
    const readyIdx = delegateSeg.indexOf('backgroundableToolUseIds.has(toolUseId)');
    const callIdx = delegateSeg.indexOf('backgroundTasks(toolUseId)');
    assert.ok(readyIdx > -1 && callIdx > -1 && readyIdx < callIdx, '门控未先于 backgroundTasks 调用（未就绪任务漏杀风险）');
  });

  await check('P5-TC17 前端 D-04 锁：ToolCallBlock 仅 running && !exportMode && use?.toolUseId && isToolUseBackgroundable 时在 .tool-row__controls 之外 .tool-row__bg-bar 渲染「转后台」（regression 2-button 钉零碰撞）', () => {
    assert.ok(toolCallBlockSrc, 'ToolCallBlock.vue 不存在');
    assert.ok(toolCallBlockSrc.includes('tool-row__bg-bar'), '缺 .tool-row__bg-bar 容器（转后台钮不得进 .tool-row__controls）');
    const bgBarIdx = toolCallBlockSrc.indexOf('tool-row__bg-bar');
    const controlsIdx = toolCallBlockSrc.indexOf('tool-row__controls');
    assert.ok(bgBarIdx > controlsIdx, '.tool-row__bg-bar 未位于 .tool-row__controls 之后（外部紧邻下方）');
    // controls wrapper 内恰 2 button 的回归钉复核（本地复算，非采信 regression 脚本）。
    const controlsStart = toolCallBlockSrc.indexOf('<div class="tool-row__controls">');
    const controlsEnd = toolCallBlockSrc.indexOf('</div>', controlsStart);
    const controlsHtml = controlsStart > -1 && controlsEnd > controlsStart ? toolCallBlockSrc.slice(controlsStart, controlsEnd) : '';
    assert.equal((controlsHtml.match(/<button\b/g) ?? []).length, 2, 'controls 内 button 数漂移（regression-tests.ts:2919 契约破坏）');
    // 门控四条件。
    assert.ok(/isToolUseBackgroundable/.test(toolCallBlockSrc), 'ToolCallBlock 缺 isToolUseBackgroundable 门控（D-04 前端锁）');
    assert.ok(/window\.claudeLink\.backgroundRunningTask|backgroundRunningTask/.test(toolCallBlockSrc), 'ToolCallBlock 未调 backgroundRunningTask');
    assert.ok(toolCallBlockSrc.includes('转后台'), '缺「转后台」按钮文案');
  });

  await check('P5-TC04/TC05 TurnTimer 后台运行指示：!sending && activeBackgroundTaskCount > 0 展示「后台运行中 · N 个任务」', () => {
    assert.ok(turnTimerSrc, 'TurnTimer.vue 不存在');
    assert.ok(/后台运行中/.test(turnTimerSrc), 'TurnTimer 缺「后台运行中」指示（TC04 渲染层释放面）');
    assert.ok(/activeBackgroundTaskCount/.test(turnTimerSrc), 'TurnTimer 缺 activeBackgroundTaskCount 计数源');
    // R1-P2-16（L404 修脆）：确定性判定——后台指示计算属性必须显式以 !sending 前置门控。
    const indicatorIdx = turnTimerSrc.indexOf('showBackgroundIndicator');
    const indicatorSeg = indicatorIdx > -1 ? turnTimerSrc.slice(indicatorIdx, indicatorIdx + 220) : '';
    assert.ok(/!sending\.value\s*&&\s*activeBackgroundTaskCount\.value\s*>\s*0/.test(indicatorSeg), 'TurnTimer 后台指示未按 !sending.value && activeBackgroundTaskCount.value > 0 门控');
  });

  await check('P5-TC02 MessageBubble user:steer 标签：!exportMode && processKind===user:steer 渲染「中途引导」tag（不破既有四分支 meta 结构）', () => {
    assert.ok(messageBubbleSrc, 'MessageBubble.vue 不存在');
    assert.ok(/bubble__steer-tag/.test(messageBubbleSrc), '缺 bubble__steer-tag 类（气泡标签）');
    assert.ok(messageBubbleSrc.includes('中途引导'), '缺「中途引导」文案');
    assert.ok(messageBubbleSrc.includes("'user:steer'"), '缺 processKind === user:steer 判定');
    // 既有结构钉不破：四分支 meta 链与发送时间行原样保留。
    assert.ok(messageBubbleSrc.includes('bubble__meta--sent'), '用户发送时间行丢失（结构回归）');
    assert.ok(messageBubbleSrc.includes('bubble-meta-interrupted'), '中断脚注行丢失（结构回归）');
  });

  await check('P5-TC16 三处同步：preload steerChat/backgroundRunningTask 成员 + 实现 + web-bridge 两表键（方法数注释随 131 口径更新）', () => {
    assert.ok(/steerChat:\s*\(sessionId:\s*string,\s*payload:\s*ChatSendPayload\)\s*=>\s*Promise<SendMessageResult>/.test(preloadApi), 'ClaudeLinkAPI 缺 steerChat 成员');
    assert.ok(/backgroundRunningTask:\s*\(sessionId:\s*string,\s*toolUseId:\s*string\)/.test(preloadApi), 'ClaudeLinkAPI 缺 backgroundRunningTask 成员');
    assert.ok(preloadApi.includes('ipcRenderer.invoke(IPC_CHANNELS.CHAT_STEER'), 'preload 未实现 steerChat invoke');
    assert.ok(preloadApi.includes('ipcRenderer.invoke(IPC_CHANNELS.CHAT_BACKGROUND_TASK'), 'preload 未实现 backgroundRunningTask invoke');
    assert.ok(webBridge.includes('steerChat: IPC_CHANNELS.CHAT_STEER'), 'WEB_CHANNEL_TABLE 缺 steerChat 键');
    assert.ok(webBridge.includes('backgroundRunningTask: IPC_CHANNELS.CHAT_BACKGROUND_TASK'), 'WEB_CHANNEL_TABLE 缺 backgroundRunningTask 键');
    // ChatSendPayload.forceRestartBackground 可选字段（attachment.ts）。
    assert.ok(/forceRestartBackground\?:\s*boolean;/.test(attachmentTypes), 'ChatSendPayload 缺 forceRestartBackground?: boolean');
    // use-chat 消费与 steerMessage。
    assert.ok(useChatSrc.includes('steerMessage'), 'use-chat 缺 steerMessage 导出（渲染层引导入口）');
    assert.ok(/background_residency_changed|backgroundResidency/.test(useChatSrc), 'use-chat 未消费驻留事件');
  });

  await check('P5-TC11/TC12 渲染层确认链下沉 use-chat（计划 :1178 权威）：sendMessage catch 内判定 BACKGROUND_RESTART_REQUIRED → interactionStore.requestConfirm → 确认后带 forceRestartBackground:true 重调（失败回滚保留——confirm 链不得吞既有乐观回滚/终态卡恢复）', () => {
    assert.ok(useChatSrc, 'use-chat.ts 不存在');
    // ① 错误判定在 sendMessage catch 内（前缀错误不再只当普通失败吞掉）。
    const sendFn = topLevelFunction(useChatSrc, 'async function sendMessage(');
    assert.ok(sendFn !== '', 'sendMessage 函数段提取失败');
    assert.ok(sendFn.includes('BACKGROUND_RESTART_REQUIRED'), 'sendMessage 未判定 BACKGROUND_RESTART_REQUIRED 前缀错误（驻留复用重启确认链缺失）');
    // ② 弹窗经 useInteractionStore.requestConfirm（计划 :638：前端 requestConfirm 弹窗）。
    assert.ok(useChatSrc.includes('useInteractionStore'), 'use-chat 未引入 useInteractionStore');
    assert.ok(sendFn.includes('requestConfirm'), '确认链未走 interactionStore.requestConfirm');
    // ③ 确认后带 forceRestartBackground:true 重调 sendMessage（计划 :638：确认后带 forceRestartBackground: true 重调）。
    assert.ok(sendFn.includes('forceRestartBackground: true'), '确认后未带 forceRestartBackground:true 重调');
    // ④ 既有失败回滚不旁路：乐观消息回滚 / markStopped / 终态卡恢复均在重调判定之前原样执行。
    assert.ok(sendFn.includes('store.markStopped(sessionId)'), 'sendMessage 既有失败回滚 markStopped 丢失（结构回归）');
    assert.ok(sendFn.indexOf('store.markStopped(sessionId)') < sendFn.indexOf('requestConfirm'), '既有回滚（markStopped）须先于确认弹窗执行——首次失败必须先落「已停止」态再问用户');
    // ⑤ ChatPage 直发路由零迁移（岗位边界：ChatPage 非本点申报文件，直发仍调 sendMessage(payload)）。
    const chatPageSrc = readRel('src/renderer/pages/ChatPage.vue');
    assert.ok(chatPageSrc.includes('ok = await sendMessage(payload)'), 'ChatPage 直发路由被迁移（须保持 sendMessage(payload) 原样，确认链下沉 use-chat）');
  });

  console.log('=== P5 · E 组 R1 整改断言（驻留复用四联缺陷 / 权威 startedAt / steer 预算与桥接 / D-08 渲染层 / NOTE-03/04） ===');

  function readSendSeg(): string {
    const sendIdx = ipcHandlers.indexOf('regInvokeHandler(IPC_CHANNELS.CHAT_SEND');
    assert.ok(sendIdx > -1, 'CHAT_SEND handler 未找到');
    return ipcHandlers.slice(sendIdx, ipcHandlers.indexOf('regInvokeHandler(IPC_CHANNELS.CHAT_ABORT', sendIdx));
  }
  function readResidingSeg(sendSeg: string): string {
    const start = sendSeg.indexOf('const residingEntry = getResidingBackgroundEntry(sessionId)');
    const endMarker = 'return { messageId: createdResiding.id';
    const end = start > -1 ? sendSeg.indexOf(endMarker, start) : -1;
    assert.ok(start > -1 && end > start, 'CHAT_SEND 驻留复用子段提取失败');
    return sendSeg.slice(start, end + endMarker.length);
  }

  await check('P5-R1·CHAT_SEND 互斥锁覆盖驻留复用分支：acquireChatSendLock 提前于 getResidingBackgroundEntry 之前（同一外层 try/finally），并发插队双发被锁拦', () => {
    const sendSeg = readSendSeg();
    const lockIdx = sendSeg.indexOf('acquireChatSendLock(sessionId)');
    const residingIdx = sendSeg.indexOf('const residingEntry = getResidingBackgroundEntry(sessionId)');
    const lockCheckIdx = sendSeg.indexOf('isChatSendLocked(sessionId)');
    assert.ok(lockIdx > -1, 'CHAT_SEND 缺 acquireChatSendLock（互斥锁缺失）');
    assert.ok(residingIdx > -1, 'CHAT_SEND 缺驻留 entry 分支');
    assert.ok(lockCheckIdx > -1 && lockCheckIdx < lockIdx, '锁前重入检查缺失（isChatSendLocked 应先于 acquire）');
    assert.ok(lockIdx < residingIdx, 'acquireChatSendLock 未提前至驻留复用分支之前（驻留复用无锁面：切模型/确认重启窗口并发双发）');
    const finallyIdx = sendSeg.indexOf('finally {');
    assert.ok(finallyIdx > -1 && sendSeg.indexOf('releaseChatSendLock(sessionId)', finallyIdx) > -1, 'releaseChatSendLock 未在外层 finally（锁泄漏面）');
  });

  await check('P5-R1·驻留复用走统一附件构造：assertAttachmentsReadyForSend + 图片直传分轨 + 非图片 mountedAdditionalDirectories fail-closed + 空文本默认指令——绝不硬编码唯一 text 块静默丢附件', () => {
    const residingSeg = readResidingSeg(readSendSeg());
    assert.ok(residingSeg.includes('assertAttachmentsReadyForSend'), '驻留复用缺 assertAttachmentsReadyForSend（附件未校验即构造）');
    assert.ok(residingSeg.includes('isSupportedDirectImage'), '驻留复用缺图片直传判定（带图附件静默丢失）');
    assert.ok(residingSeg.includes('mountedAdditionalDirectories'), '驻留复用缺非图片挂载校验（未挂载文件静默丢失）');
    assert.ok(residingSeg.includes('ATTACHMENT_DEFAULT_INSTRUCTION'), '驻留复用缺空文本默认指令（纯图续发发空 text 块触上游 400）');
    assert.ok(!residingSeg.includes("message: { role: 'user', content: [{ type: 'text', text: residingSdkText }] }"), '驻留复用仍硬编码唯一 text 块（带附件 payload 升格落库但模型看不到附件）');
    // push 与附件构造次序：附件校验/构造必须先于 streamingPrompt.push（push 成功即受领，回头校验已晚）。
    const attachIdx = residingSeg.indexOf('assertAttachmentsReadyForSend');
    const pushIdx = residingSeg.indexOf('streamingPrompt?.push');
    assert.ok(attachIdx > -1 && pushIdx > -1 && attachIdx < pushIdx, '附件构造未先于驻留 push（校验后置 = 失败时消息已受领）');
  });

  await check('P5-R1·gotResult 提升为 entry 字段：runQuery 闭包局部 let gotResult 消失，result 置 entry.gotResult=true——驻留复用丢 result 时流末兜底可达（卡死修复）', () => {
    assert.ok(sdkBackend, 'sdk-backend.ts 不存在');
    assert.ok(!sdkBackend.includes('let gotResult = false'), 'runQuery 闭包局部 let gotResult = false 仍在（beginResidingTurn 无法复位，驻留复用丢 result 永久卡死）');
    const ifaceIdx = sdkBackend.indexOf('interface SessionEntry {');
    const ifaceSeg = ifaceIdx === -1 ? '' : sdkBackend.slice(ifaceIdx, sdkBackend.indexOf('\n}', ifaceIdx));
    assert.ok(ifaceSeg.includes('gotResult'), 'SessionEntry 缺 gotResult 字段');
    const resultIdx = sdkBackend.indexOf("if (type === 'result')");
    const resultSeg = sdkBackend.slice(resultIdx, resultIdx + 900);
    assert.ok(resultSeg.includes('entry.gotResult = true'), 'result 分支未置 entry.gotResult = true（权威终态标记未提升）');
    // 唤醒分支定位：for-await 循环之后首个 background_waiting（接口/注释区不含业务复位面）。
    const loopIdx0 = sdkBackend.indexOf('for await (const sdkMsg of query as AsyncGenerator');
    const wakeIdx = loopIdx0 > -1 ? sdkBackend.indexOf("background_waiting", loopIdx0) : -1;
    const wakeSeg = wakeIdx > -1 ? sdkBackend.slice(wakeIdx, wakeIdx + 2400) : '';
    assert.ok(wakeSeg.includes('entry.gotResult = false'), '唤醒分支未复位 entry.gotResult（跨驻留回合滞留上一轮 true）');
  });

  await check('P5-R1·beginResidingTurn 原子推进：集中清 idleCloseTimer + state=running + 复位 gotResult/knownOutcome + resetStallTracker/apiRetry/clearReasoningReplayTurnFlag + 广播 residing:false + noteBackgroundResidency', () => {
    const seg = topLevelFunction(sdkBackend, 'export function beginResidingTurn(');
    assert.ok(seg !== '', 'beginResidingTurn 段提取失败');
    for (const key of [
      "clearIdleCloseTimer(entry)",
      "entry.state = 'running'",
      'entry.queryInstance = nextQueryInstance.value++',
      'entry.gotResult = false',
      'entry.knownOutcome = undefined',
      'resetStallTracker(sessionId)',
      'apiRetryStates.set(sessionId, createApiRetryState(API_RETRY_LIMIT_FALLBACK))',
      'clearReasoningReplayTurnFlag(sessionId)',
      'background_residency_changed',
      'noteBackgroundResidency',
    ]) {
      assert.ok(seg.includes(key), `beginResidingTurn 缺 ${key}（复位面/广播面不完整）`);
    }
    // 门放行 background_waiting：调用方不再提前手改 state（原子推进唯一入口）。
    assert.ok(seg.includes("'background_waiting'"), 'beginResidingTurn 未放行 background_waiting 入口（调用方被迫提前手改 state 复现竞态）');
  });

  await check('P5-R1·驻留复用 turn_started 权威 startedAt：接住 noteTurnStarted 返回值并以 startedAt: turnStartedAt ?? Date.now() 发出（不再丢弃权威起点）', () => {
    const residingSeg = readResidingSeg(readSendSeg());
    assert.ok(!/residingEntry\.state = 'running';/.test(residingSeg), '驻留复用仍提前手改 state=running（致 runQuery 唤醒判定永不命中，beginResidingTurn 原子推进被绕过）');
    assert.ok(residingSeg.includes('const turnStartedAt = noteTurnStarted(sessionId, residingEntry.queryInstance)'), 'noteTurnStarted 返回值未接住（权威 startedAt 丢弃）');
    assert.ok(residingSeg.includes('startedAt: turnStartedAt ?? Date.now()'), 'turn_started 未以 turnStartedAt ?? Date.now() 发出（客户端计时漂移）');
    assert.ok(!residingSeg.includes('startedAt: Date.now()'), 'turn_started 仍裸传 Date.now()（权威起点被覆盖）');
    assert.ok(residingSeg.includes('beginResidingTurn(sessionId)'), '驻留复用未调 beginResidingTurn（原子推进缺失）');
  });

  // ── P5-R2（round-002 评审 R2-F-P2-1/P3-2）：队列引擎 popExecute 驻留复用面与停稳重启面 ──
  /** popExecute 驻留复用子段：从 getResidingBackgroundEntry 到停稳 kill await（复用受理段全含）。 */
  function readQueueResidingSeg(): string {
    const start = queueEngineSrc.indexOf('const residingEntry = getResidingBackgroundEntry(sessionId)');
    const endMarker = "await killProcessAndWait(sessionId, 'queue', mainWindow);";
    const end = start > -1 ? queueEngineSrc.indexOf(endMarker, start) : -1;
    assert.ok(start > -1 && end > start, 'popExecute 驻留复用子段提取失败');
    return queueEngineSrc.slice(start, end + endMarker.length);
  }

  await check('P5-R2·队列驻留复用受理段禁提前手改 state=running（beginResidingTurn 原子推进唯一入口，非驻留态 -1 拒推进、驻留解除广播不被绕过）', () => {
    const seg = readQueueResidingSeg();
    assert.ok(seg.includes('beginResidingTurn(sessionId)'), 'popExecute 驻留复用未调 beginResidingTurn（原子推进缺失）');
    // 反向禁言（对齐上方 :607 CHAT_SEND 路径既有钉形态）：队列切片禁出现手动置 running。
    assert.ok(!/residingEntry\.state = 'running';/.test(seg), '队列驻留复用仍提前手改 state=running（beginResidingTurn 仅放行 background_waiting，手改致复用推进失败）');
  });

  await check('P5-R2·停稳重启分支代际守卫：killProcessAndWait（≤8s 优雅窗）之后 spawnForTask 之前必须复核 isQueueGenerationActive（陈旧代际不得抢占 spawn）', () => {
    const killIdx = queueEngineSrc.indexOf("await killProcessAndWait(sessionId, 'queue', mainWindow);");
    const spawnIdx = queueEngineSrc.indexOf('child = spawnForTask(', killIdx > -1 ? killIdx : 0);
    assert.ok(killIdx > -1 && spawnIdx > killIdx, 'popExecute 停稳重启段提取失败');
    const between = queueEngineSrc.slice(killIdx, spawnIdx);
    assert.ok(between.includes('isQueueGenerationActive(sessionId, executionGeneration)'), '停稳 await 与 spawnForTask 之间缺队列代际守卫（await 窗口内会话替换/代际推进后陈旧代际抢占 spawn）');
    assert.ok(between.includes('return;'), '代际守卫未以 return 早退（守卫缺失放行时不得继续 spawn 面）');
  });

  await check('P5-R1·CHAT_STEER 纯图零空 text 块：空文本走 ATTACHMENT_DEFAULT_INSTRUCTION + byteLength>0 空文件拒 + validateSendBudget/30MB 编码预算 + 读盘友好错误', () => {
    const steerSeg = topLevelFunction(ipcHandlers, 'regInvokeHandler(IPC_CHANNELS.CHAT_STEER');
    assert.ok(steerSeg !== '', 'CHAT_STEER handler 段提取失败');
    assert.ok(!steerSeg.includes("content.push({ type: 'text', text: textForSdk });"), '无条件 push 空 text 块仍在（纯图空文本触上游 HTTP 400）');
    assert.ok(steerSeg.includes('ATTACHMENT_DEFAULT_INSTRUCTION'), 'CHAT_STEER 缺 ATTACHMENT_DEFAULT_INSTRUCTION（空文本+图片时无 SDK 文本块）');
    assert.ok(/byteLength\s*>\s*0|byteLength\s*<=\s*0/.test(steerSeg), 'CHAT_STEER 缺空文件字节校验（0 字节图直发上游）');
    assert.ok(steerSeg.includes('validateSendBudget'), 'CHAT_STEER 缺 validateSendBudget 预算校验');
    assert.ok(steerSeg.includes('MAX_ENCODED_IMAGE_REQUEST_BYTES'), 'CHAT_STEER 缺 30MB 编码预算上限校验');
    assert.ok(/无法读取|已被删除或损坏/.test(steerSeg), 'CHAT_STEER 读图片包缺友好错误（裸 readFile 异常直接炸 IPC）');
    // DB content 与 SDK 文本块解耦：空文本时 DB created.content 保持 ''（displayText 语义）。
    assert.ok(steerSeg.includes('content: textForSdk'), 'steer 落库 content 未用原始 textForSdk（DB 不应混入默认指令）');
  });

  await check('P5-R1·桥接只读后端纵深拦截：CHAT_STEER 与 CHAT_BACKGROUND_TASK 入口均过 bridgeBindingList（渲染层绕过也不可写）', () => {
    const steerSeg = topLevelFunction(ipcHandlers, 'regInvokeHandler(IPC_CHANNELS.CHAT_STEER');
    const bgSeg = topLevelFunction(ipcHandlers, 'regInvokeHandler(IPC_CHANNELS.CHAT_BACKGROUND_TASK');
    assert.ok(steerSeg.includes('bridgeBindingList'), 'CHAT_STEER 缺 bridgeBindingList 桥接只读拦截（R1-P3-04）');
    assert.ok(bgSeg.includes('bridgeBindingList'), 'CHAT_BACKGROUND_TASK 缺 bridgeBindingList 桥接只读拦截');
    // 拦截先于受理面：steer 在落库/push 之前、bg 在委托 backgroundRunningTask 之前。
    const steerGate = steerSeg.indexOf('bridgeBindingList');
    const steerPush = steerSeg.indexOf('createMessage');
    assert.ok(steerGate > -1 && steerPush > -1 && steerGate < steerPush, 'steer 桥接拦截未先于落库（拦截后置=已写入）');
    const bgGate = bgSeg.indexOf('bridgeBindingList');
    const bgDelegate = bgSeg.indexOf('backgroundRunningTask(');
    assert.ok(bgGate > -1 && bgDelegate > -1 && bgGate < bgDelegate, 'bg 桥接拦截未先于委托（只读会话可触发后台化）');
  });

  await check('P5-R1·isToolUseBackgroundable 按当前会话隔离（行为直测）：跨会话同值 toolUseId 不命中、本会话命中、空 id/无活跃会话 false——Object.values 全表扫描删除', () => {
    const arrow = extractGetterArrow(sessionStoreSrc, 'isToolUseBackgroundable(state)');
    assert.ok(arrow !== '', 'isToolUseBackgroundable getter 提取失败');
    assert.ok(!arrow.includes('Object.values'), 'getter 仍 Object.values 跨会话全表扫描（两会话同值 toolUseId 假阳）');
    const fn = new Function('state', `return (${stripTsAnnotations(arrow)});`) as (state: unknown) => (toolUseId: string) => boolean;
    const state = {
      activeSession: { id: 's1' },
      backgroundableToolUseIdsBySession: { s1: ['tu-main'], s2: ['tu-other'] },
    };
    assert.equal(fn(state)('tu-main'), true, '本会话已登记 toolUseId 未命中（正常路径回归）');
    assert.equal(fn(state)('tu-other'), false, '跨会话 toolUseId 命中（隔离破坏：B 会话登记被 A 会话消费）');
    assert.equal(fn(state)(''), false, '空 toolUseId 未拒绝（D-04 前置门缺失）');
    assert.equal(fn({ ...state, activeSession: null })('tu-main'), false, '无活跃会话时未拒绝（空指针/假阳面）');
  });

  await check('P5-R1·ToolCallBlock showBackgroundButton 桥接只读门控（行为直测）：bridgePlatform != null 时四条件齐备也不渲染', () => {
    const compIdx = toolCallBlockSrc.indexOf('const showBackgroundButton = computed(() =>');
    assert.ok(compIdx > -1, 'showBackgroundButton computed 提取失败');
    const exprStart = toolCallBlockSrc.indexOf('=>', compIdx) + 2;
    const endMatch = /,\r?\n\);/.exec(toolCallBlockSrc.slice(exprStart));
    const expr = endMatch ? toolCallBlockSrc.slice(exprStart, exprStart + endMatch.index).trim() : '';
    assert.ok(expr !== '', 'showBackgroundButton 表达式提取失败');
    assert.ok(expr.includes('bridgePlatform == null'), 'showBackgroundButton 缺 bridgePlatform == null 门（桥接只读会话暴露转后台钮，R1-P2-14）');
    const evalExpr = new Function('props', 'store', `return (${expr});`) as (props: unknown, store: unknown) => boolean;
    const baseProps = { running: true, exportMode: false, use: { toolUseId: 'tu-1' } };
    const baseStore = { isToolUseBackgroundable: () => true, activeSession: { bridgePlatform: null } };
    assert.equal(evalExpr(baseProps, baseStore), true, '非桥接会话条件齐备应渲染（正常路径回归）');
    assert.equal(evalExpr(baseProps, { ...baseStore, activeSession: { bridgePlatform: 'feishu' } }), false, '桥接只读会话仍渲染转后台钮（CLAUDE.md 红线违背）');
    assert.equal(evalExpr({ ...baseProps, running: false }, baseStore), false, '非运行态仍渲染（四条件门回归）');
    assert.equal(evalExpr({ ...baseProps, use: { toolUseId: '' } }, baseStore), false, '空 toolUseId 仍渲染（D-04 门回归）');
  });

  await check('P5-R1·mapFinalTextToTurnStart 含 user:steer 仍锚首条真实 user（D-08 渲染层同步·直测）：引导消息不切裂回合，脚注/卡片锚点不漂', async () => {
    type Tda = typeof import('../src/renderer/utils/turn-diff-attach');
    let tda: Tda | null | undefined;
    if (tda === undefined) { try { tda = await import('../src/renderer/utils/turn-diff-attach'); } catch { tda = null; } }
    assert.ok(tda, 'turn-diff-attach 模块装载失败');
    const rm = (id: string, role: 'user' | 'assistant', processKind: string | null = null) => ({
      id, sessionId: 's', role, content: 'c',
      eventType: 'message', costUsd: null, durationMs: null, endedAt: null,
      processKind, parentAgentId: null, toolUseId: null, title: null, isError: false,
      createdAt: '2026-12-03T00:00:00.000Z',
    });
    // 回合1：u1 → a1 → steer（中途引导）→ a2。期望：a2 锚回 u1（steer 不切回合），endMessageId=null。
    const map = tda.mapFinalTextToTurnStart([rm('u1', 'user'), rm('a1', 'assistant'), rm('st1', 'user', 'user:steer'), rm('a2', 'assistant')]);
    assert.equal(map.size, 1, `含引导回合应产出恰 1 个锚点（steer 切裂成两回合=漂移）：${JSON.stringify([...map.entries()])}`);
    const a2Entry = map.get('a2');
    assert.ok(a2Entry, '回合最终正文 a2 未产出锚点');
    assert.equal(a2Entry.turnStartMessageId, 'u1', 'turnStart 锚到 steer 而非首条真实 user（D-08 渲染层未同步）');
    assert.equal(a2Entry.endMessageId, null, '末回合 endMessageId 应为 null');
    // 向后兼容：普通两回合（无 steer）行为不变。
    const map2 = tda.mapFinalTextToTurnStart([rm('u1', 'user'), rm('a1', 'assistant'), rm('u2', 'user'), rm('a2', 'assistant')]);
    assert.deepEqual(map2.get('a1'), { turnStartMessageId: 'u1', endMessageId: 'u2' }, '普通回合边界回归（向后兼容破坏）');
    assert.deepEqual(map2.get('a2'), { turnStartMessageId: 'u2', endMessageId: null }, '普通末回合回归');
  });

  await check('P5-R1·渲染层 D-08 五处回合边界同步：turn-diff-attach / group-messages(protectedFinalTextIds) / use-chat(×3) 均排除 user:steer', () => {
    const needle = "processKind !== 'user:steer'";
    assert.ok(turnDiffAttachSrc.includes(needle), 'turn-diff-attach 回合边界未排除 user:steer（引导后无新 assistant 直接 result 时漏挂脚注）');
    assert.ok(groupMessagesSrc.includes(needle), 'group-messages protectedFinalTextIds 未排除 user:steer（轮末文件改动错锚）');
    const useChatHits = (useChatSrc.match(/processKind !== 'user:steer'/g) ?? []).length;
    assert.ok(useChatHits >= 3, `use-chat 回合边界排除 user:steer 仅 ${useChatHits} 处（应 ≥3：1122/1205/1245 三处扫描点）`);
  });

  await check('P5-R1·NOTE-03/NOTE-04：groupMessagesForRender 签名独立成行（注释不并入行尾）+ MessageBubble bare 分支对称渲染 steer-tag', () => {
    // NOTE-03：函数签名后必须换行（防注释并入 { 同行破坏行尾一致性核对；\r?\n 兼容 CRLF/LF）。
    assert.ok(/export function groupMessagesForRender\(messages: RenderableMessage\[\]\): RenderItem\[\] \{\r?\n/.test(groupMessagesSrc), 'groupMessagesForRender 签名行尾仍并注释（NOTE-03）');
    // NOTE-04：bare 分支（无 sentAt/无 duration 的极罕见退化形态）对称渲染 steer-tag。
    const bareIdx = messageBubbleSrc.indexOf('bubble__meta--bare');
    assert.ok(bareIdx > -1, 'bubble__meta--bare 分支缺失（结构回归）');
    const bareSeg = messageBubbleSrc.slice(bareIdx, messageBubbleSrc.indexOf('</div>', bareIdx));
    assert.ok(bareSeg.includes('bubble__steer-tag'), 'bare 分支未对称渲染 bubble__steer-tag（steer 消息走 bare 分支时标签丢失，NOTE-04）');
  });

  await check('P5-TC06 点击转后台安全释放主会话：前端显式带参 invoke + 后端委托 query.backgroundTasks(toolUseId) 零强杀（不 kill/不 deleteEntry/不 settle/不 abortEntry）且不置驻留态', () => {
    // 前端：backgroundThisTool 显式带参调 backgroundRunningTask(sessionId, toolUseId)（无参调用禁止）。
    const fnIdx = toolCallBlockSrc.indexOf('async function backgroundThisTool(');
    const fnSeg = fnIdx > -1 ? toolCallBlockSrc.slice(fnIdx, toolCallBlockSrc.indexOf('\n}', fnIdx)) : '';
    assert.ok(fnSeg.includes('backgroundRunningTask'), 'backgroundThisTool 未调 backgroundRunningTask（TC06 前端链断裂）');
    // 显式带参两参形态：(<会话 id 表达式>, toolUseId)（严禁无参/单参——T3+D-04）。
    assert.ok(/backgroundRunningTask\([^)]*,\s*toolUseId\s*\)/.test(fnSeg), 'backgroundThisTool 未显式带参（sessionId+toolUseId 两参）');
    // 后端委托：零强杀、零驻留置位——任务不死（安全转后台）、主会话 entry 保持 running 可输入。
    const delegateSeg = topLevelFunction(sdkBackend, 'export async function backgroundRunningTask(');
    assert.ok(delegateSeg !== '', 'backgroundRunningTask 段提取失败');
    for (const banned of ['killProcess', 'deleteEntry', 'streamingPrompt.settle', 'abortEntry', 'emitExit']) {
      assert.ok(!delegateSeg.includes(banned), `backgroundRunningTask 委托段出现强杀面 ${banned}（TC06：转后台误杀任务/拖垮主会话）`);
    }
    assert.ok(!delegateSeg.includes("'background_waiting'"), 'backgroundRunningTask 置驻留态（主会话未立即释放为可输入）');
  });

  await check('P5-TC14 后台回调撞驻留续发排队不打断（正确版）：驻留续发 push 省略 priority（SDK 原生排队到当前响应后）而 steer 带 next；task_notification 回调路径零流注入零强杀', () => {
    const residingSeg = readResidingSeg(readSendSeg());
    // 驻留续发 SDKUserMessage 构造段：priority 必须省略（排队语义——后台回调/插话撞车时不打断生成中回复）。
    const userMsgIdx = residingSeg.indexOf('const userMsg: SDKUserMessage = {');
    const userMsgEnd = userMsgIdx > -1 ? residingSeg.indexOf('};', userMsgIdx) : -1;
    const userMsgSeg = userMsgIdx > -1 && userMsgEnd > userMsgIdx ? residingSeg.slice(userMsgIdx, userMsgEnd) : '';
    assert.ok(userMsgSeg !== '', '驻留续发 userMsg 构造段提取失败');
    // 精确字段形态（\n\s*priority: 匹配真实属性键；注释文字「priority」不误命中）。
    assert.ok(!/\r?\n\s+priority\s*:/.test(userMsgSeg), '驻留续发 push 带 priority（打断语义：撞上生成中回复会截断当前流，TC14 回归）');
    // 对照组：steer 通道必须带 priority:'next'（证明本断言能区分两通道——非恒真）。
    const steerSeg = topLevelFunction(ipcHandlers, 'regInvokeHandler(IPC_CHANNELS.CHAT_STEER');
    assert.ok(steerSeg.includes("priority: 'next'"), 'steer 对照面失真（应带 next）');
    // 后台回调面：task_notification 集合维护段不注入流、不强杀当前生成。
    const cbIdx = sdkBackend.indexOf("subtype === 'task_started' || subtype === 'task_progress' || subtype === 'task_notification'");
    assert.ok(cbIdx > -1, 'task_notification 回调处理段未找到');
    const cbSeg = sdkBackend.slice(cbIdx, cbIdx + 4500);
    assert.ok(!cbSeg.includes('streamingPrompt.push'), 'task_notification 路径向流注入（回调抢占生成中回复，TC14）');
    assert.ok(!cbSeg.includes('priority'), 'task_notification 路径构造带 priority 注入帧（TC14 打断面）');
  });

  await check('P5-R1·buildDirectImageContentBlocks 行为直测：正常图产 image 块（base64 同源）+ 0 字节拒「内容为空」+ 缺文件友好错误 + 默认指令/30MB 同源导出', async () => {
    type Bapb = typeof import('../src/main/modules/attachment-prompt-builder');
    let bapb: Bapb | null | undefined;
    if (bapb === undefined) { try { bapb = await import('../src/main/modules/attachment-prompt-builder'); } catch { bapb = null; } }
    assert.ok(bapb, 'attachment-prompt-builder 模块装载失败');
    assert.ok(typeof bapb.buildDirectImageContentBlocks === 'function', 'buildDirectImageContentBlocks 未导出（steer/驻留通道预算校验源缺失）');
    assert.ok(bapb.ATTACHMENT_DEFAULT_INSTRUCTION.length > 0, 'ATTACHMENT_DEFAULT_INSTRUCTION 未导出/为空');
    assert.equal(bapb.MAX_ENCODED_IMAGE_REQUEST_BYTES, 30 * 1024 * 1024, 'MAX_ENCODED_IMAGE_REQUEST_BYTES 非 30MB');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p5-steer-img-'));
    try {
      const png = path.join(dir, 'a.png');
      const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
      fs.writeFileSync(png, pngBytes);
      const empty = path.join(dir, 'b.png');
      fs.writeFileSync(empty, Buffer.alloc(0));
      const rec = (id: string, sizeBytes: number) => ({ id, kind: 'image', mimeType: 'image/png', filename: `${id}.png`, sizeBytes }) as never;
      const ok = await bapb.buildDirectImageContentBlocks([{ record: rec('a', pngBytes.length), absolutePath: png }]);
      assert.equal(ok.length, 1, '正常图未产出 image 块');
      assert.equal((ok[0] as { source?: { data?: string } }).source?.data, pngBytes.toString('base64'), 'base64 数据漂移');
      await assert.rejects(
        () => bapb!.buildDirectImageContentBlocks([{ record: rec('b', 0), absolutePath: empty }]),
        /内容为空/,
        '0 字节图未被拒（空文件直发上游）',
      );
      await assert.rejects(
        () => bapb!.buildDirectImageContentBlocks([{ record: rec('c', 9), absolutePath: path.join(dir, 'missing.png') }]),
        /无法读取|已被删除或损坏/,
        '缺文件未给友好错误（裸异常炸 IPC）',
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  console.log('=== P5 · F 组 R2（round-002）整改断言：驻留期权限档兜底 / 驻留代际复核 / 缺盘附件 fail-closed / steer 脚注 ===');

  // ── R2-BE-P1-03①：setRunningQueryPermissionMode 放行 background_waiting + 快照回写面 ──
  await check('P5-R2·setRunningQueryPermissionMode 放行 background_waiting（R2-BE-P1-03）：守卫白名单显式含驻留态且先于 setPermissionMode、真实调用 query.setPermissionMode（3s 有界兜底不悬挂）、无 entry 真实调用返 false；syncSpawnConfigPermissionSnapshot 直写 spawnConfigSnapshot.permissionMode；R3-P3-02 运行时行为用例见 hold-stop 卷（跨卷钉）', async () => {
    const m = await loadSb();
    assert.ok(m, 'sdk-backend 模块装载失败');
    assert.equal(typeof m.setRunningQueryPermissionMode, 'function', 'setRunningQueryPermissionMode 未导出');
    assert.equal(typeof m.syncSpawnConfigPermissionSnapshot, 'function', 'syncSpawnConfigPermissionSnapshot 未导出（权限快照回写面缺失）');
    const seg = topLevelFunction(sdkBackend, 'export async function setRunningQueryPermissionMode(');
    assert.ok(seg !== '', 'setRunningQueryPermissionMode 段提取失败');
    // 旧守卫形态（if (!isEntryActive(entry) || …)：isEntryActive 对 background_waiting 判 false →
    // 驻留态被拒、驻留复用前无法经控制通道同步权限档）必须移除（注释提及不算——钉可执行形态 ! 前缀）。
    assert.ok(!seg.includes('!isEntryActive(entry)'), 'setRunningQueryPermissionMode 仍以 !isEntryActive(entry) 守卫（驻留态 background_waiting 被判否，R2-BE-P1-03 回归）');
    // 白名单显式放行 background_waiting，且先于 setPermissionMode 调用。
    const bgGateIdx = seg.indexOf("entry.state !== 'background_waiting'");
    const callIdx = seg.indexOf('query.setPermissionMode(');
    assert.ok(bgGateIdx > -1, "守卫白名单缺 background_waiting 放行（entry.state !== 'background_waiting' 形态缺失）");
    assert.ok(callIdx > -1 && bgGateIdx < callIdx, '守卫未先于 query.setPermissionMode 调用（放行空转）');
    // 真实调用形态：setPermissionMode(mode).then 成功 finish(true) + 3s「已写入」放行兜底。
    assert.ok(seg.includes('query.setPermissionMode(mode).then('), '未真实调用 query.setPermissionMode（仅改守卫不落控制通道）');
    assert.ok(/setTimeout\(\(\) => finish\(true\), 3000\)/.test(seg), '缺 3s 有界兜底（CLI 生成中不回 ACK 会悬挂 IPC）');
    // 行为面（真实调用，无 entry 安全路径）：不存在的会话 → false（守卫拒绝零异常）。
    assert.equal(await m.setRunningQueryPermissionMode('p5-r2-no-such-session', 'default'), false, '无 entry 应返 false（守卫拒绝面）');
    // 快照回写面：syncSpawnConfigPermissionSnapshot 直写 entry.spawnConfigSnapshot.permissionMode（rawMode=会话原始档，null=跟随全局）。
    const syncSeg = topLevelFunction(sdkBackend, 'export function syncSpawnConfigPermissionSnapshot(');
    assert.ok(syncSeg !== '', 'syncSpawnConfigPermissionSnapshot 段提取失败');
    assert.ok(syncSeg.includes('spawnConfigSnapshot.permissionMode = rawMode'), '快照回写未直写 entry.spawnConfigSnapshot.permissionMode（驻留复用比对面口径漂移）');
    // R3-P3-02（round-003 评审）：真实 entry 运行时行为用例落在 hold-stop 卷 H 组（该卷具备完整
    // __setSdkQueryFactoryForTest seam + 真实 runQuery）；本卷此处为源码结构面 + 无 entry 负例，跨卷钉住定位防落空。
    const holdStopSrc = readRel('scripts/tdd-task-subagent-hold-stop-verify.ts');
    assert.ok(holdStopSrc.includes('P8-R3·R2-BE-P1-03 运行时行为'), 'hold-stop 卷缺 R2-BE-P1-03 运行时行为用例（真实 background_waiting entry 上 setRunningQueryPermissionMode——R3-P3-02 定位落空）');
  });

  // ── R2-BE-P1-03②：CHAT_SEND 驻留复用权限档兜底（成功更新快照 / 失败绝不静默沿用旧档）──
  await check('P5-R2·CHAT_SEND 驻留复用权限档兜底（R2-BE-P1-03）：(snap.permissionMode ?? null) !== (session.permissionMode ?? null) 触发 await setRunningQueryPermissionMode——成功 syncSpawnConfigPermissionSnapshot 回写快照 / 失败按 forceRestartBackground 分歧（未确认抛 BACKGROUND_RESTART_REQUIRED、已确认 killProcessAndWait 停稳重启），绝不静默沿用旧档', () => {
    const residingSeg = readResidingSeg(readSendSeg());
    // 比对触发条件：快照档与会话档（null=跟随全局）双 null 口径不一致才兜底。
    const gateIdx = residingSeg.indexOf('(snap.permissionMode ?? null) !== (session.permissionMode ?? null)');
    assert.ok(gateIdx > -1, '缺权限档不一致比对触发（(snap.permissionMode ?? null) !== (session.permissionMode ?? null) 形态缺失）');
    // 兜底动作：await setRunningQueryPermissionMode(sessionId, effMode) 控制通道先补切换。
    const modeIdx = residingSeg.indexOf('await setRunningQueryPermissionMode(sessionId, effMode)');
    assert.ok(modeIdx > gateIdx, '权限档兜底未走 setRunningQueryPermissionMode 控制通道（或次序漂移）');
    // 成功支：回写快照为会话原始档（null=跟随全局）——快照比对面口径归一。
    assert.ok(residingSeg.includes('syncSpawnConfigPermissionSnapshot(sessionId, session.permissionMode ?? null)'), '成功支未回写快照为会话原始档（下次复用仍误判不一致反复弹窗）');
    // 失败支（未确认 forceRestartBackground）：抛 BACKGROUND_RESTART_REQUIRED 前缀错误（绝不静默沿用旧档越权执行）。
    const failMarker = "throw new Error('BACKGROUND_RESTART_REQUIRED:同步权限模式将中止运行中的后台子任务')";
    const failIdx = residingSeg.indexOf(failMarker);
    assert.ok(failIdx > modeIdx, '失败未确认支缺 BACKGROUND_RESTART_REQUIRED 前缀错误（静默沿用旧档越权执行）');
    // 失败支（已确认 forceRestartBackground:true）：killProcessAndWait 停稳后落常规 spawn（新进程以新权限档起）。
    const killIdx = residingSeg.indexOf("await killProcessAndWait(sessionId, 'user', mainWindow);", failIdx);
    assert.ok(killIdx > failIdx, '已确认支缺停稳重启（killProcessAndWait 后常规 spawn）');
    // R3-P3-01（round-003 评审）：成功支须与 CHAT_SET_PERMISSION_MODE 严格对称——快照回写后立即
    // clearSessionPermissionBook(sessionId)（档位变更成功即失效本会话记忆的全部 allow-session 放行），
    // 否则旧档（如 bypassPermissions）记忆的裸 allow 带入新档（尤其 plan）越权执行。
    const bookIdx = residingSeg.indexOf('clearSessionPermissionBook(sessionId)', modeIdx);
    assert.ok(bookIdx > -1, '成功支缺 clearSessionPermissionBook(sessionId)（旧档 allow-session 放行未随档位切换失效——R3-P3-01）');
    const syncIdx = residingSeg.indexOf('syncSpawnConfigPermissionSnapshot(sessionId, session.permissionMode ?? null)', modeIdx);
    assert.ok(bookIdx > syncIdx, '小本本清账未在快照回写之后（次序漂移）');
    // 清账须落在成功支内：先于失败支抛错与已确认停稳重启（失败/重启支不清账——新进程由常规路径自管）。
    assert.ok(bookIdx < failIdx, '小本本清账落在失败支之后（成功支未清账，旧档放行带入新档）');
    // 成功支恰 1 处清账（多清 = 失败支也清；零清 = 漏）。
    assert.equal(residingSeg.split('clearSessionPermissionBook(sessionId)').length - 1, 1, '驻留复用段 clearSessionPermissionBook 出现次数漂移（应恰 1：仅成功支）');
    // 对照面：CHAT_SET_PERMISSION_MODE 成功支同样「sync 后 clear」——两处严格对称。
    const setModeStart = ipcHandlers.indexOf('regInvokeHandler(IPC_CHANNELS.CHAT_SET_PERMISSION_MODE');
    assert.ok(setModeStart > -1, 'CHAT_SET_PERMISSION_MODE handler 未找到（对称对照面缺失）');
    const setModeSeg = ipcHandlers.slice(setModeStart, ipcHandlers.indexOf('regInvokeHandler(', setModeStart + 1));
    const setSyncIdx = setModeSeg.indexOf('syncSpawnConfigPermissionSnapshot(sessionId, mode as PermissionMode | null)');
    assert.ok(setSyncIdx > -1, 'CHAT_SET_PERMISSION_MODE 成功支缺快照回写（对照面失真）');
    assert.ok(setModeSeg.indexOf('clearSessionPermissionBook(sessionId)', setSyncIdx) > setSyncIdx, 'CHAT_SET_PERMISSION_MODE 成功支未在快照回写后清小本本（对称面破坏）');
  });

  // ── R2-BE-P2-01①：beginResidingTurn 仅 background_waiting 放行（running 返回 -1 不推进代际）──
  await check('P5-R2·beginResidingTurn 仅 background_waiting 放行（R2-BE-P2-01）：running 态返回 -1 且不推进代际（单值放行门先于 queryInstance++、负向禁言多值白名单回潮）；无 entry 真实调用返 -1；R3-P3-02 运行时行为用例见 hold-stop 卷（跨卷钉）', async () => {
    const m = await loadSb();
    assert.ok(m, 'sdk-backend 模块装载失败');
    const seg = topLevelFunction(sdkBackend, 'export function beginResidingTurn(');
    assert.ok(seg !== '', 'beginResidingTurn 段提取失败');
    // R2-BE-P2-01：仅 background_waiting 放行——running（自动续跑已唤醒）绝不放行：重复推进
    // 代际会让在飞回合的 turn 投影/终态记账错挂到假新代际。
    const gateIdx = seg.indexOf("if (entry.state !== 'background_waiting') return -1;");
    assert.ok(gateIdx > -1, "缺 if (entry.state !== 'background_waiting') return -1; 单值放行门（running 态被复用推进）");
    const genIdx = seg.indexOf('nextQueryInstance.value++');
    assert.ok(genIdx > gateIdx, '代际推进未置于放行门之后（running 态会推进代际）');
    // 负向禁言：放行门不得回潮为多值白名单（|| entry.state === 'running' 形态）。
    assert.ok(!seg.includes("=== 'running'"), "beginResidingTurn 放行门混入 === 'running' 多值放行（R2-BE-P2-01 回潮）");
    // 行为面（真实调用，无 entry 安全路径）：不存在的会话 → -1。
    assert.equal(m.beginResidingTurn('p5-r2-no-such-session'), -1, '无 entry 应返 -1');
    // R3-P3-02（round-003 评审）：真实 entry 运行时行为用例落在 hold-stop 卷 H 组（该卷具备完整
    // __setSdkQueryFactoryForTest seam + 真实 runQuery）；本卷此处为源码结构面 + 无 entry 负例，跨卷钉住定位防落空。
    const holdStopSrc = readRel('scripts/tdd-task-subagent-hold-stop-verify.ts');
    assert.ok(holdStopSrc.includes('P8-R3·R2-BE-P2-01 运行时行为'), 'hold-stop 卷缺 R2-BE-P2-01 运行时行为用例（真实 running entry 上 beginResidingTurn 拒推进——R3-P3-02 定位落空）');
  });

  // ── R2-BE-P2-01②：CHAT_SEND 驻留复用全部 await 后、落库/push 前代际复核 ──
  await check('P5-R2·CHAT_SEND 驻留复用落库/push 前代际复核（R2-BE-P2-01）：全部 await（权限同步/读盘/图片编码）后复核 getResidingBackgroundEntry(sessionId) !== residingEntry 即抛「当前回合仍在执行…」，复核先于 createMessageWithAttachments 与 push 且晚于附件编码 await（窗口全覆盖）', () => {
    const residingSeg = readResidingSeg(readSendSeg());
    const recheckIdx = residingSeg.indexOf('if (getResidingBackgroundEntry(sessionId) !== residingEntry)');
    assert.ok(recheckIdx > -1, 'CHAT_SEND 驻留复用缺落库/push 前代际复核（await 窗口内被唤醒/被杀后消息误投旧流）');
    assert.ok(residingSeg.slice(recheckIdx, recheckIdx + 160).includes("throw new Error('当前回合仍在执行，请等待结束或中断后重试')"), '复核不符未抛「当前回合仍在执行…」（静默投递）');
    // 复核位置：先于落库（createMessageWithAttachments）与 push（streamingPrompt?.push）。
    const createIdx = residingSeg.indexOf('messageRepo.createMessageWithAttachments(');
    const pushIdx = residingSeg.indexOf('streamingPrompt?.push');
    assert.ok(createIdx > recheckIdx && pushIdx > recheckIdx, '代际复核未先于落库/push（复核后置 = 消息已投递）');
    // 复核须晚于最后一个 await 面（附件编码）——否则 await 窗口裸奔。
    const encodeIdx = residingSeg.indexOf('await buildDirectImageContentBlocks(');
    assert.ok(encodeIdx > -1 && encodeIdx < recheckIdx, '代际复核未覆盖附件编码 await 窗口（复核在编码前 = 窗口裸奔）');
  });

  // ── R2-BE-P2-01③ → R3-P2-01（round-003 评审）：popExecute 驻留复用 push 前同款复核 + 三分流 ──
  // R3-P2-01：旧钉「身份不符即撤回 + return 早退」把「驻留已被移除、会话空闲」也钉进撤回面（撤回后
  // status 仍 running、无在途进程 → 队列永久死锁）。改钉三分流：① 代际失效直退；② 有在途进程
  //（被自动续跑唤醒/前台抢占）在 getActiveProcess 门控块内撤回；③ 无在途进程不 push 不 return、
  // 自然脱离落回常规 spawn。既有三条撤回面断言原样保留并收紧到门控块内；行为面见
  // tdd-composer-queue-toggle-route-verify.ts「R3-P2-01 行为①②」。
  await check('P5-R2·popExecute 驻留复用 push 前代际复核（R2-BE-P2-01 → R3-P2-01 三分流）：身份不符严格三分流——①代际失效直退不撤回不 spawn；②被唤醒/抢占（有在途进程）在 getActiveProcess 门控块内按现场占坑撤回（清 currentTaskId + 任务回 pending + executedHistory 假 running 行摘除 + return 早退）；③驻留已移除空闲（无在途进程）不 return 自然脱离、落回常规 spawn（零死锁）；push 只在身份仍符的 else 分支，复核不符分支绝不 push 失效驻留流、不停稳误杀在飞续跑回合', () => {
    const seg = readQueueResidingSeg();
    const recheckIdx = seg.indexOf('if (getResidingBackgroundEntry(sessionId) !== residingEntry)');
    assert.ok(recheckIdx > -1, 'popExecute 驻留复用缺 push 前代际复核（sdkMsg 构造 await 窗口内被自动续跑唤醒后误投）');
    const post = seg.slice(recheckIdx);
    // ① 代际守卫（会话删除/清队：不撤回、不 spawn）+ ② 撤回面被 getActiveProcess 门控（仅「有在途
    // 进程」= 被唤醒/抢占才撤回）——两条骨架存在性合并取证（缺失时一次给全两项 idx）。
    const genGuardIdx = post.indexOf('if (!isQueueGenerationActive(sessionId, executionGeneration)) return;');
    const gateIdx = post.indexOf('if (getActiveProcess(sessionId)) {');
    assert.ok(genGuardIdx > -1 && gateIdx > -1, `复核不符分支缺三分流骨架（代际守卫 idx=${genGuardIdx}、getActiveProcess 门控 idx=${gateIdx}；旧「一律撤回 + return」形态下驻留已移除空闲也被撤回 → status 滞留 running、队列永久死锁）`);
    assert.ok(gateIdx > genGuardIdx, '撤回门控未位于代际守卫之后（次序漂移：代际失效应先于占坑判定直退）');
    // 既有三条撤回面断言保留，并收紧到「位于 getActiveProcess 门控块内」。
    const taskNullIdx = post.indexOf('state.currentTaskId = null;');
    const pendingIdx = post.indexOf("taskRepo.updateTaskStatus(task.id, 'pending')");
    const histIdx = post.indexOf("h.taskId === task.id && h.outcome === 'running'");
    assert.ok(taskNullIdx > gateIdx, '复核不符未清 currentTaskId（占坑悬挂）');
    assert.ok(pendingIdx > gateIdx, '复核不符未将任务撤回 pending（任务丢失/滞留 running）');
    assert.ok(histIdx > gateIdx, '复核不符未摘除 executedHistory 假 running 行（任务再出队后永久滞留假历史）');
    // 撤回 return 紧随摘除行之后（仍在门控块内）。
    const withdrawReturnIdx = post.indexOf('return;', histIdx);
    assert.ok(withdrawReturnIdx > histIdx, '撤回分支缺 return 早退');
    // 门控块闭合与空闲分支形态：撤回 return → 门控块 } → 落回日志（块外、其前无 return = 空闲分支自然脱离）。
    const fallIdx = post.indexOf('复核落回常规 spawn（驻留已退出空闲）');
    assert.ok(fallIdx > withdrawReturnIdx, '缺空闲分支落回日志「复核落回常规 spawn（驻留已退出空闲）」（空闲形态被静默吞掉）');
    assert.ok(/return;\s*\n\s*}\s*\n\s*logger\.info\(/.test(post.slice(withdrawReturnIdx, fallIdx)), '空闲分支形态漂移：撤回 return 后未紧跟门控块闭合与落回日志（空闲分支被 return 或门控块未闭合）');
    // push 只在身份仍符的 else 分支；复核不符分支（含空闲落回段）绝不 push 失效 residingEntry.streamingPrompt。
    const elseIdx = post.indexOf('} else {', fallIdx);
    const pushIdx = post.indexOf('streamingPrompt.push');
    assert.ok(elseIdx > fallIdx, '缺身份仍符 else 分支（复核之后未分流 push）');
    assert.ok(pushIdx > elseIdx, 'push 不在身份仍符的 else 分支内');
    assert.ok(!post.slice(0, elseIdx).includes('streamingPrompt.push'), '复核不符分支 push 了失效 residingEntry.streamingPrompt（误投被唤醒流/已移除驻留）');
    // 既有语义保留：撤回分支先于 push 以 return 早退（撤回后继续 push = 误投被唤醒流）。
    assert.ok(pushIdx > withdrawReturnIdx, '撤回分支未先于 push 以 return 早退');
  });

  // ── R2-BE-P3-01①：驻留复用与 CHAT_STEER 缺盘文件 fail-closed（AttachmentInputError）──
  await check('P5-R2·驻留复用与 CHAT_STEER 缺盘文件 fail-closed（R2-BE-P3-01）：已挂载非图片文件 fsp.access 失败抛 AttachmentInputError（文案含「无法读取」）——驻留路径门控先于 push、steer 路径先于文件收集；AttachmentInputError 行为直测（name/message/instanceof Error）', async () => {
    // ① 错误类型行为直测（attachment-policy 同源导出）。
    type ApModule = typeof import('../src/main/modules/attachment-policy');
    let ap: ApModule | null | undefined;
    if (ap === undefined) { try { ap = await import('../src/main/modules/attachment-policy'); } catch { ap = null; } }
    assert.ok(ap, 'attachment-policy 模块装载失败');
    const probe = new ap.AttachmentInputError('附件「missing.txt」无法读取，可能已被删除或损坏。');
    assert.ok(probe instanceof Error, 'AttachmentInputError 非 Error 子类');
    assert.equal(probe.name, 'AttachmentInputError', 'AttachmentInputError.name 漂移（IPC 错误分型面）');
    assert.ok(probe.message.includes('无法读取'), '缺盘文件错误文案不含「无法读取」（用户不可读）');
    // ② CHAT_SEND 驻留复用路径：mountedAdditionalDirectories 门控之后、push 之前磁盘可读兜底。
    const residingSeg = readResidingSeg(readSendSeg());
    const rMountIdx = residingSeg.indexOf('mountedAdditionalDirectories');
    const rAccessIdx = residingSeg.indexOf('await fsp.access(');
    const rErrIdx = residingSeg.indexOf('throw new AttachmentInputError(');
    const rPushIdx = residingSeg.indexOf('streamingPrompt?.push');
    assert.ok(rAccessIdx > -1 && rErrIdx > -1, '驻留复用缺 fsp.access 磁盘可读兜底（挂载 ≠ 文件仍在盘）');
    assert.ok(rMountIdx > -1 && rAccessIdx > rMountIdx, '磁盘可读兜底未置于挂载门控之后（门控序漂移）');
    assert.ok(rPushIdx > rErrIdx, '缺盘拒收未先于驻留 push（CLI Read 直接失败且驻留流无回滚面）');
    assert.ok(/AttachmentInputError\(`附件「\$\{r\.filename\}」无法读取，可能已被删除或损坏。`\)/.test(residingSeg), '驻留复用缺盘错误形态漂移（须含文件名与「无法读取」）');
    // ③ CHAT_STEER 路径同款兜底。
    const steerSeg = topLevelFunction(ipcHandlers, 'regInvokeHandler(IPC_CHANNELS.CHAT_STEER');
    const sMountIdx = steerSeg.indexOf('mountedAdditionalDirectories');
    const sAccessIdx = steerSeg.indexOf('await fsp.access(');
    assert.ok(sAccessIdx > -1 && steerSeg.includes('throw new AttachmentInputError('), 'CHAT_STEER 缺 fsp.access 磁盘可读兜底（R2-BE-P3-01）');
    assert.ok(sMountIdx > -1 && sAccessIdx > sMountIdx, 'steer 磁盘可读兜底未置于挂载门控之后');
    assert.ok(/无法读取|已被删除或损坏/.test(steerSeg), 'steer 缺盘错误文案漂移');
  });

  // ── R2-BE-P3-01②：驻留路径附件升格回读（气泡/返回值不再滞留 draft 态）──
  await check('P5-R2·驻留复用附件升格回读（R2-BE-P3-01②）：markAttachmentsStatus(…,\'message\') 后回读 getAttachmentsByMessageIds 更新 createdResiding.attachments——persisted_message 事件与 return 返回值均在回读之后（status 为 message 非 draft）', () => {
    const residingSeg = readResidingSeg(readSendSeg());
    const markIdx = residingSeg.indexOf("attachmentRepo.markAttachmentsStatus(payload.attachmentIds, 'message')");
    assert.ok(markIdx > -1, '驻留复用缺附件升格 markAttachmentsStatus(…, message)');
    // 回读更新：升格后 getAttachmentsByMessageIds 最新态写回 createdResiding.attachments。
    const rereadIdx = residingSeg.indexOf('attachmentRepo.getAttachmentsByMessageIds([createdResiding.id])');
    assert.ok(rereadIdx > markIdx, '升格后未回读最新附件摘要（气泡/persisted_message 滞留 draft 态）');
    assert.ok(residingSeg.includes('createdResiding.attachments ='), '回读结果未写回 createdResiding.attachments');
    // 消费面：persisted_message 事件与 return 返回值均在回读之后（携带最新态）。
    // （readResidingSeg 以 return 收口标记截断——此处钉 return 截断标记位置即可覆盖次序。）
    const persistIdx = residingSeg.indexOf("type: 'persisted_message'");
    const returnIdx = residingSeg.indexOf('return { messageId: createdResiding.id');
    assert.ok(persistIdx > rereadIdx, 'persisted_message 仍在回读前推送（渲染层拿到 draft 态附件）');
    assert.ok(returnIdx > rereadIdx, '返回值仍在回读前构造（调用方拿到 draft 态附件）');
  });

  // ── R2-FE-P3-02：MessageList interruptedFinalTextIds 回合分界跳过 user:steer（行为直测）──
  await check('P5-R2·MessageList interruptedFinalTextIds 跳过 user:steer（R2-FE-P3-02·行为直测）：user1→assistant1→steer→aborted 场景 assistant1 保留「已中断」脚注；aborted 后 steer 不截断回合（a2 承接脚注）；真实 user 仍结算上一回合（向后兼容）；无中止行零脚注（防恒真）', async () => {
    assert.ok(messageListSrc, 'MessageList.vue 不存在');
    // 结构面：回合边界显式排除 user:steer；旧形态（user 一律 settle）禁言。
    assert.ok(messageListSrc.includes("if (m.role === 'user' && m.processKind !== 'user:steer') { settle(); continue; }"), 'interruptedFinalTextIds 回合边界未排除 user:steer（steer 提前 settle 丢 assistant「已中断」脚注，R2-FE-P3-02 回归）');
    assert.ok(!messageListSrc.includes("if (m.role === 'user') { settle(); continue; }"), "旧形态 if (m.role === 'user') { settle(); continue; } 回潮（steer 被当新回合边界）");
    // 行为直测：抽取 computed 体（剥 TS 标注 + source 依赖注入），new Function 求值。
    const compIdx = messageListSrc.indexOf('const interruptedFinalTextIds = computed<Set<string>>(() => {');
    assert.ok(compIdx > -1, 'interruptedFinalTextIds computed 提取失败');
    const bodyStart = messageListSrc.indexOf('\n', compIdx) + 1;
    const bodyEnd = messageListSrc.indexOf('\n});', bodyStart);
    assert.ok(bodyEnd > bodyStart, 'interruptedFinalTextIds 体收口提取失败');
    let body = messageListSrc.slice(bodyStart, bodyEnd);
    const sourceReplaced = body.replace(/const source: RenderableMessage\[\] = props\.exportItems[\s\S]*?mainFlowMessages\.value;/, 'const source = messages;');
    assert.notEqual(sourceReplaced, body, 'source 行替换失败（props.exportItems / mainFlowMessages 依赖未注入）');
    body = sourceReplaced
      .replace('const out = new Set<string>();', 'const out = new Set();')
      .replace('let lastBodyId: string | null = null;', 'let lastBodyId = null;')
      .replace('const settle = (): void => {', 'const settle = () => {');
    assert.ok(!/Set<string>|: string \| null|: void|props\.exportItems|mainFlowMessages/.test(body), 'computed 体 TS 标注/组件依赖剥离不完整（new Function 求值会炸）');
    type Msg = { id: string; role: string; processKind: string | null; eventType: string };
    const idsOf = new Function('messages', body) as (msgs: Msg[]) => Set<string>;
    const mk = (id: string, role: Msg['role'], processKind: string | null, eventType: string): Msg => ({ id, role, processKind, eventType });
    // S1 主场景：user1 → assistant1 → user:steer → system:aborted——steer 不切回合，a1 承接脚注。
    const s1 = idsOf([mk('u1', 'user', null, 'message'), mk('a1', 'assistant', null, 'message'), mk('st1', 'user', 'user:steer', 'message'), mk('ab1', 'system', 'system:aborted', 'system')]);
    assert.ok(s1.has('a1'), 'steer 切裂回合：assistant1 丢失「已中断」脚注（修复前形态此集合为空——R2-FE-P3-02 核心反例）');
    assert.equal(s1.size, 1, 'S1 集合漂移（应恰含 a1）');
    // S2 aborted 后再 steer 再 assistant：aborted 状态穿越 steer，a2 承接脚注（修复前误挂 a1）。
    const s2 = idsOf([mk('u1', 'user', null, 'message'), mk('a1', 'assistant', null, 'message'), mk('ab1', 'system', 'system:aborted', 'system'), mk('st1', 'user', 'user:steer', 'message'), mk('a2', 'assistant', null, 'message')]);
    assert.ok(s2.has('a2') && !s2.has('a1'), 'aborted 后 steer 截断回合：脚注错挂 a1 或丢失（R2-FE-P3-02）');
    // S3 向后兼容：真实 user 仍是回合边界——上一回合经新 user settle 结算。
    const s3 = idsOf([mk('u1', 'user', null, 'message'), mk('a1', 'assistant', null, 'message'), mk('ab1', 'system', 'system:aborted', 'system'), mk('u2', 'user', null, 'message'), mk('a2', 'assistant', null, 'message')]);
    assert.ok(s3.has('a1') && !s3.has('a2'), '真实 user 边界语义破坏（a1 脚注应经 u2 settle 落账；a2 无中止行不带脚注）');
    // S4 负样本（防恒真）：无中止行的纯 steer 流不产脚注。
    const s4 = idsOf([mk('st1', 'user', 'user:steer', 'message'), mk('a1', 'assistant', null, 'message')]);
    assert.equal(s4.size, 0, '无中止行不应产出脚注（判定恒真回归）');
  });

  console.log(`\n[P5 中途引导与后台保活] 通过 ${pass} / 失败 ${fail}`);
  if (fail > 0) {
    console.error(`[P5 中途引导与后台保活] ❌ ${fail} 项断言失败`);
    process.exit(1);
  }
  console.log('[P5 中途引导与后台保活] ✅ 全部通过');
}

void main();
