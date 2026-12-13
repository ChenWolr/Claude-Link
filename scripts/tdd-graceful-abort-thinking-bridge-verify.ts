// tdd-graceful-abort-thinking-bridge-verify.ts
// P6（docs/plans/2026-12-01-five-items-enhancements-plan.md §4-P6）契约卷：
// 手动打断优雅增强与辅轨「半截思考摘要桥接」。
// 用例正本 = 计划 P6.4 表 P6-TC01..TC15 全部 15 条（五字段照表）。
// 裁决依据 = 计划 §2 表 D-05：优雅窗锁 4500ms；buildThinkingBridgeSummary 锁 3000 字符
// 尾部保留+前置截断标记（绝非首尾拼接）；新建会话按 sessionId 严格隔离（绝不误清其他
// 会话待桥接摘要）；摘要仅在消费发送成功/点 ×/删会话/P7 撤回时清除。
// 方案选优 = §3.3 P6 行：否决直接读 streamThinking（已闭合思考后打断会误重复落库）、
// 否决首尾拼接（最新推理集中在尾部，留尾更保真）。
//
// 覆盖形态（与仓内惯例一致：结构断言 + 纯函数直测，不 import Electron 运行时）：
//   直测侧：buildThinkingBridgeSummary 全边界（空/空白/≤3000/>3000 保尾+前置标记+总长
//           恰 ≤3000/两轮迭代收敛）、prependThinkingBridgeToSdkPrompt 零签名块、
//           consumeUnflushedThinking 幂等、turn-projection unflushedThinking 追加与闭合清零
//          （模块直测，turn-projection 纯内存零 Electron 依赖）。
//   结构侧：graceMs 4500 结构钉（P6-TC01）、captureInterruptedThinkingIfAny 落库+登记+
//           广播链（TC02/TC07/TC08/TC11）、发送附带/一次性消费/失败保留（TC04/TC05/TC06/
//           TC12）、TASK_ADD 零附带零消费（TC10）、sessionId 隔离与 markSessionDeleted
//           清口（TC13）、连续打断覆盖（TC14）、双端同步消费面（TC15）、渲染层胶囊与
//          「（已中断）」标识（TC03/TC09）。
// 形态对齐 scripts/tdd-midrun-steer-bg-keepalive-verify.ts / tdd-turn-projection-verify.ts。
// 运行：node node_modules/tsx/dist/cli.mjs scripts/tdd-graceful-abort-thinking-bridge-verify.ts

import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
// E 组联测（R1-P1-05）依赖：pinia 顶部静态导入——动态 import('pinia') 晚于其他模块装载时
// 会与 session-store 静态导入的 pinia 实例分裂（setActivePinia 写入另一实例），store 创建
// 报 getActivePinia() no active Pinia。静态导入保证同实例。
import { createPinia, setActivePinia } from 'pinia';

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

const thinkingBridgeSrc = readRel('src/shared/thinking-bridge.ts');
const sdkBackend = readRel('src/main/modules/sdk-backend.ts');
const ipcHandlers = readRel('src/main/ipc-handlers.ts');
const ipcTypes = readRel('src/shared/types/ipc.ts');
const cliTypes = readRel('src/shared/types/cli.ts');
const turnProjectionSrc = readRel('src/main/modules/turn-projection.ts');
const preloadApi = readRel('src/preload/api.ts');
const webBridge = readRel('src/renderer/web/web-bridge.ts');
const sessionStoreSrc = readRel('src/renderer/stores/session-store.ts');
const useChatSrc = readRel('src/renderer/composables/use-chat.ts');
const thinkingBlockSrc = readRel('src/renderer/components/chat/ThinkingBlock.vue');
const processGroupSrc = readRel('src/renderer/components/chat/ProcessGroup.vue');
const groupMessagesSrc = readRel('src/renderer/utils/group-messages.ts');
const chatPageSrc = readRel('src/renderer/pages/ChatPage.vue');

async function main(): Promise<void> {
  setActivePinia(createPinia()); // E 组 Pinia 联测前置（useSessionStore 的全局 active pinia）
  console.log('=== P6 · A 组 纯函数/模块直测（thinking-bridge / turn-projection unflushedThinking） ===');

  // ── 直测侧：buildThinkingBridgeSummary 全边界（TC07 主体 + TC02/TC03/TC04 数据面）──
  type TbModule = typeof import('../src/shared/thinking-bridge');
  let tb: TbModule | null | undefined;
  async function loadTb(): Promise<TbModule | null> {
    if (tb === undefined) {
      try { tb = await import('../src/shared/thinking-bridge'); }
      catch { tb = null; }
    }
    return tb;
  }

  await check('P6-TC07① buildThinkingBridgeSummary 装载 + THINKING_BRIDGE_MAX_CHARS 锁 3000 + 视图四字段', async () => {
    const m = await loadTb();
    assert.ok(m, 'src/shared/thinking-bridge.ts 模块装载失败（D-05 尾部保留策略单源缺失）');
    assert.equal(m.THINKING_BRIDGE_MAX_CHARS, 3000, `截断上限漂移：${m.THINKING_BRIDGE_MAX_CHARS} ≠ 3000（裁决 D-05②）`);
    // 视图接口面（shared/types/cli.ts InterruptedThinkingBridgeView 四字段——P5 已定义，本卷锁定不漂）。
    assert.ok(cliTypes.includes('export interface InterruptedThinkingBridgeView'), 'cli.ts 缺 InterruptedThinkingBridgeView');
    const viewSeg = topLevelFunction(cliTypes, 'export interface InterruptedThinkingBridgeView');
    assert.ok(viewSeg.includes('summary: string;') && viewSeg.includes('originalLength: number;')
      && viewSeg.includes('interruptedAt: number;') && viewSeg.includes('sourceMessageId: string | null;'),
      'InterruptedThinkingBridgeView 四字段缺失/漂移');
  });

  await check('P6-TC08① buildThinkingBridgeSummary 空串/纯空白返 null（trim 判空拦截——零空记录零幽灵胶囊）', async () => {
    const m = await loadTb();
    assert.ok(m, 'thinking-bridge 模块装载失败');
    assert.equal(m.buildThinkingBridgeSummary(''), null, '空串应返 null');
    assert.equal(m.buildThinkingBridgeSummary('   \n\t  '), null, '纯空白应返 null');
    assert.equal(m.buildThinkingBridgeSummary('\r\n'), null, '换行空白应返 null');
  });

  await check('P6-TC07② ≤3000 原样返回（trim 后不截断不标记——短思考零损桥接）', async () => {
    const m = await loadTb();
    assert.ok(m, 'thinking-bridge 模块装载失败');
    const short = '正在分析问题根源…';
    assert.equal(m.buildThinkingBridgeSummary(short), short, '≤3000 短思考被改写（应原样）');
    const exactly = 'x'.repeat(3000);
    assert.equal(m.buildThinkingBridgeSummary(exactly), exactly, '恰 3000 字符应原样返回');
    // 带首尾空白：trim 后 ≤3000 → 返回 trim 后文本（保持原样语义指 trim 后）。
    const padded = `  ${short}  `;
    assert.equal(m.buildThinkingBridgeSummary(padded), short, '首尾空白未 trim');
  });

  await check('P6-TC07③ >3000 尾部保留 + 前置截断标记：总长严格 ≤3000、尾部 TAIL_LATEST 完整、被截 HEAD_OLD 不残留（D-05② 绝非首尾拼接）', async () => {
    const m = await loadTb();
    assert.ok(m, 'thinking-bridge 模块装载失败');
    // 用例照表：首段含 HEAD_OLD（完整落在被截区域——紧邻开头）、尾段含 TAIL_LATEST。
    // 中段用长填充保证 HEAD_OLD 标记与尾部保留窗无重叠（窗 ≈2982 字符 < 填充段）。
    const raw = `${'HEAD_OLD_MARK_'}${'y'.repeat(6000)}TAIL_LATEST_最新推理结论`;
    const out = m.buildThinkingBridgeSummary(raw);
    assert.ok(out, '非空思考返 null（函数静默返空——TC08 心检③）');
    assert.ok(out!.length <= 3000, `总长超上限：${out!.length} > 3000`);
    assert.ok(out!.startsWith('…（前文省略 '), '缺前置截断标记（首部被静默丢弃无提示）');
    assert.ok(out!.includes('（前文省略 '), '省略标记文案漂移');
    assert.ok(out!.includes('字符）'), '省略标记字数单位漂移');
    assert.ok(out!.endsWith('TAIL_LATEST_最新推理结论'), `尾部最新推理未完整保留（D-05② 留尾策略破坏）：…${out!.slice(-40)}`);
    assert.ok(!out!.includes('HEAD_OLD_MARK'), '被截前段主体仍残留（首尾拼接旧策略回潮）');
    assert.ok(out!.includes('TAIL_LATEST'), '尾部标记缺失');
    // 精确保尾：省略标记行之后的正文必须严格等于 trimmed 的等长尾部 slice（保尾语义）。
    const prefixEnd = out!.indexOf('\n') + 1;
    const kept = out!.slice(prefixEnd);
    const trimmedRaw = raw.trim();
    assert.equal(kept, trimmedRaw.slice(trimmedRaw.length - kept.length), '保留正文非 trimmed 尾部精确 slice（保尾语义破坏）');
    // originalLength 语义对齐 raw（调用方登记视角，trim 前后一致——纯函数无视图返回，此断言在结构面补）。
  });

  await check('P6-TC07④ 两轮迭代收敛：3000 边界附近（prefix 变长挤压 tailBudget）总长仍严格 ≤3000 且保尾', async () => {
    const m = await loadTb();
    assert.ok(m, 'thinking-bridge 模块装载失败');
    // 极端形态：原文超长，第一轮 omitted 位数变化会让 prefix 变长（如 9999→9998 五位数→四位数），
    // 实现须迭代收敛两轮；断言总长恒 ≤3000 且尾部保留（收敛正确性——不测具体位数防实现钉死）。
    for (const len of [3001, 3002, 3100, 9999, 10000, 100000]) {
      const raw = `H${'x'.repeat(len - 2)}T`;
      const out = m.buildThinkingBridgeSummary(raw);
      assert.ok(out, `len=${len} 返 null`);
      assert.ok(out!.length <= 3000, `len=${len} 总长 ${out!.length} > 3000`);
      assert.ok(out!.endsWith('T'), `len=${len} 尾部未保留`);
      assert.ok(out!.startsWith('…（前文省略 '), `len=${len} 缺前置标记`);
    }
    // 收敛二轮的正确性证据：omitted 位数变化（9999 五位→四位数省略标记）后 prefix 变长，
    // 若只算一轮 tailBudget 会超 → 最终 slice(0,3000) 兜底也必须保尾（endsWith 断言覆盖）。
  });

  await check('P6-TC04① prependThinkingBridgeToSdkPrompt：四行参考块 + 空行 + sdkText（标签/说明/桥接摘要/闭标）', async () => {
    const m = await loadTb();
    assert.ok(m, 'thinking-bridge 模块装载失败');
    const out = m.prependThinkingBridgeToSdkPrompt('用户最新消息正文', '摘要片段A');
    const lines = out.split('\n');
    assert.equal(lines[0], '<interrupted_thinking_summary>', '首行非开标签');
    assert.ok(lines[1].includes('仅供背景参考'), '第二行缺「仅供背景参考」说明文案');
    assert.equal(lines[2], '摘要片段A', '第三行非桥接摘要本体');
    assert.equal(lines[3], '</interrupted_thinking_summary>', '第四行非闭标签');
    assert.equal(lines[4], '', '第五行非空行分隔');
    assert.ok(out.endsWith('用户最新消息正文'), '末尾非原始 sdkText（用户文本被改写）');
    assert.equal(lines.slice(5).join('\n'), '用户最新消息正文', 'sdkText 区域形态漂移');
  });

  await check('P6-TC04② 零签名块铁律：模块产出仅纯文本参考块——全文件无协议块构造字面（thinking/signature 零出现）', () => {
    assert.ok(thinkingBridgeSrc, 'src/shared/thinking-bridge.ts 不存在');
    // 参考块只允许 text 形态；伪造 {type:'thinking'} / signature 字段即埋 HTTP 400 雷。
    assert.ok(!/type:\s*['"]thinking['"]/.test(thinkingBridgeSrc), "出现 type:'thinking' 协议块构造字面（TC04 必红）");
    assert.ok(!thinkingBridgeSrc.includes('signature'), '出现 signature 字段构造字面（TC04 必红）');
    // 文件头注释提及「thinking/signature 协议块」属于红线声明文本，不算构造字面——但注释形态
    // 也统一改为「零签名块」表述，全文件字面零出现保证本钉零歧义。
    assert.ok(!thinkingBridgeSrc.includes("'thinking'"), "出现 'thinking' 单引号字面（含注释形态一并禁绝）");
    assert.ok(!thinkingBridgeSrc.includes('"thinking"'), '出现 "thinking" 双引号字面');
    // 明确声明纯文本参考块语义（代码注释锚，防未来误改仍留可读红线）。
    assert.ok(thinkingBridgeSrc.includes('<interrupted_thinking_summary>'), '缺 <interrupted_thinking_summary> 参考块字面');
    assert.ok(thinkingBridgeSrc.includes('THINKING_BRIDGE_MAX_CHARS = 3000'), '缺 THINKING_BRIDGE_MAX_CHARS = 3000 常量定义');
    assert.ok(/export function buildThinkingBridgeSummary\(/.test(thinkingBridgeSrc), '缺 buildThinkingBridgeSummary 导出');
    assert.ok(/export function prependThinkingBridgeToSdkPrompt\(/.test(thinkingBridgeSrc), '缺 prependThinkingBridgeToSdkPrompt 导出');
  });

  // ── 直测侧：turn-projection unflushedThinking 追加 / 闭合清零 / consumeUnflushedThinking 幂等 ──
  type TpModule = typeof import('../src/main/modules/turn-projection');
  let tp: TpModule | null | undefined;
  async function loadTp(): Promise<TpModule | null> {
    if (tp === undefined) {
      try { tp = await import('../src/main/modules/turn-projection'); }
      catch { tp = null; }
    }
    return tp;
  }

  await check('P6-TC02① turn-projection unflushedThinking：主流程 thinking_delta 追加、子 agent 增量不追加（!parentToolUseId 门）', async () => {
    const m = await loadTp();
    assert.ok(m, 'turn-projection 模块装载失败');
    m.reset();
    const started = m.noteTurnStarted('p6-t02', 1);
    assert.ok(started !== null, 'noteTurnStarted 未登记');
    // 主流程思考增量 ×2 → unflushedThinking 累加。
    m.noteTurnEvent('p6-t02', { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '思考第一段。' } } } as never);
    m.noteTurnEvent('p6-t02', { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '第二段。' } } } as never);
    // 子 agent 思考增量（带 parentToolUseId）不得混入主流程 unflushedThinking。
    m.noteTurnEvent('p6-t02', { type: 'stream_event', parentToolUseId: 'agent-1', event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '子AGENT思考不入主流程' } } } as never);
    const consumed = m.consumeUnflushedThinking('p6-t02');
    assert.equal(consumed, '思考第一段。第二段。', `unflushedThinking 追加面漂移：${JSON.stringify(consumed)}`);
    m.clearSession('p6-t02');
  });

  await check('P6-TC02② consumeUnflushedThinking 幂等（读并同步清零防双落库——第二次消费必空）', async () => {
    const m = await loadTp();
    assert.ok(m, 'turn-projection 模块装载失败');
    m.reset();
    m.noteTurnStarted('p6-t02b', 1);
    m.noteTurnEvent('p6-t02b', { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '半截思考X' } } } as never);
    const first = m.consumeUnflushedThinking('p6-t02b');
    assert.equal(first, '半截思考X', '首次消费值漂移');
    const second = m.consumeUnflushedThinking('p6-t02b');
    assert.equal(second, '', '二次消费非空（双落库防线缺失——TC05 重复附带同根）');
    const third = m.consumeUnflushedThinking('p6-t02b');
    assert.equal(third, '', '三次消费非空（幂等破坏）');
    // 无投影会话 / 空字符串安全。
    assert.equal(m.consumeUnflushedThinking('no-such-session'), '', '无投影会话消费应返空串');
    m.clearSession('p6-t02b');
  });

  await check('P6-TC02③ 闭合清零：主流程闭合 message(assistant) 含 thinking/redacted_thinking part 时 unflushedThinking 清空（正文/工具期再打断不重复落思考）', async () => {
    const m = await loadTp();
    assert.ok(m, 'turn-projection 模块装载失败');
    m.reset();
    m.noteTurnStarted('p6-t02c', 1);
    m.noteTurnEvent('p6-t02c', { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '流式思考半截' } } } as never);
    // 主流程闭合 assistant message 带 thinking part → 清零。
    m.noteTurnEvent('p6-t02c', { type: 'message', role: 'assistant', content: [{ type: 'thinking', thinking: '闭合块' }] } as never);
    const afterClose = m.consumeUnflushedThinking('p6-t02c');
    assert.equal(afterClose, '', '闭合后 unflushedThinking 未清零（TC08 场景B 幽灵落库回潮）');
    // redacted_thinking 闭合同样清零。
    m.noteTurnEvent('p6-t02c', { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '再来半截' } } } as never);
    m.noteTurnEvent('p6-t02c', { type: 'message', role: 'assistant', content: [{ type: 'redacted_thinking' }] } as never);
    assert.equal(m.consumeUnflushedThinking('p6-t02c'), '', 'redacted_thinking 闭合未清零');
    // 子 agent 的闭合 message（带 parentToolUseId）不清主流程 unflushedThinking。
    m.noteTurnEvent('p6-t02c', { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '主流程半截Y' } } } as never);
    m.noteTurnEvent('p6-t02c', { type: 'message', role: 'assistant', parentToolUseId: 'agent-1', content: [{ type: 'thinking', thinking: '子AGENT闭合' }] } as never);
    assert.equal(m.consumeUnflushedThinking('p6-t02c'), '主流程半截Y', '子 agent 闭合误清主流程 unflushedThinking');
    m.clearSession('p6-t02c');
  });

  await check('P6-TC02④ unflushedThinking 受 STREAM_TEXT_LIMIT 上限约束（appendCapped 同款——极端长思考不无限累积）', () => {
    assert.ok(turnProjectionSrc, 'turn-projection.ts 不存在');
    const streamSeg = topLevelFunction(turnProjectionSrc, 'function noteStreamEvent(');
    assert.ok(streamSeg !== '', 'noteStreamEvent 段提取失败');
    assert.ok(streamSeg.includes('thinking_delta'), 'noteStreamEvent 缺 thinking_delta 分支');
    assert.ok(streamSeg.includes('unflushedThinking'), 'noteStreamEvent 未追加 unflushedThinking（P6 实现缺失）');
    // 门控形态：!event.parentToolUseId（子 agent 增量不追加）。
    assert.ok(/!\s*event\.parentToolUseId/.test(streamSeg), 'noteStreamEvent thinking_delta 分支缺 !event.parentToolUseId 门（子 agent 串入主流程）');
    // STREAM_TEXT_LIMIT 约束（appendCapped 既有形态复用）。
    assert.ok(streamSeg.includes('appendCapped'), 'noteStreamEvent 未走 appendCapped 上限约束');
    // 闭合清零锚：noteTurnEvent 段内 message 分支清 unflushedThinking。
    const noteSeg = topLevelFunction(turnProjectionSrc, 'export function noteTurnEvent(');
    assert.ok(noteSeg.includes("'message'"), 'noteTurnEvent 缺 message 分支');
    assert.ok(noteSeg.includes('unflushedThinking'), 'noteTurnEvent 未清 unflushedThinking（闭合清零缺失）');
    // TurnProjection 接口 + noteTurnStarted 初始 ''。
    assert.ok(/unflushedThinking: string;/.test(turnProjectionSrc), 'TurnProjection 接口缺 unflushedThinking: string 字段');
    const startedSeg = topLevelFunction(turnProjectionSrc, 'export function noteTurnStarted(');
    assert.ok(startedSeg.includes('unflushedThinking'), 'noteTurnStarted 初始化缺 unflushedThinking');
    // consumeUnflushedThinking 导出 + 幂等清零形态。
    assert.ok(/export function consumeUnflushedThinking\(/.test(turnProjectionSrc), '缺 consumeUnflushedThinking 导出');
    const consumeSeg = topLevelFunction(turnProjectionSrc, 'export function consumeUnflushedThinking(');
    assert.ok(consumeSeg.includes('unflushedThinking'), 'consumeUnflushedThinking 未读/清 unflushedThinking');
  });

  console.log('=== P6 · B 组 主进程结构钉（graceMs 4500 / capture 链 / 调用时机 / 清口） ===');

  await check('P6-TC01 手动打断优雅窗 4500ms：graceMs 三元 user→4500（watchdog 族 5000 不变）+ deadline 用 graceMs + 兜底硬杀 finishKill 不变（D-05①）', () => {
    assert.ok(sdkBackend, 'sdk-backend.ts 不存在');
    assert.ok(/const graceMs = reason === 'user' \? 4500 : 5000;/.test(sdkBackend),
      'graceMs 未锁定 4500/5000（D-05① 用户手动中断优雅窗回潮 1500）');
    assert.ok(/const deadline = Date\.now\(\) \+ graceMs;/.test(sdkBackend), 'deadline 未用 graceMs');
    // 兜底硬杀形态不变：finally finishKill 幂等 + interrupt 起手 race。
    assert.ok(/query\.interrupt\(\)\.then\(/.test(sdkBackend), 'interrupt 优先 race 缺失（两段式被破坏）');
    assert.ok(sdkBackend.includes('} finally {'), 'finishKill finally 兜底缺失');
    assert.ok(/waitUntil\(graceMs\)\.then\(\(\) => 'no-ack'/.test(sdkBackend), 'interrupt ACK 有界等待漂移');
    // 旧 1500 常量零残留（全仓 sdk-backend 面）。
    assert.ok(!/const graceMs = reason === 'user' \? 1500 : 5000;/.test(sdkBackend), '旧 1500 短窗字面残留');
  });

  await check('P6-TC02⑤ captureInterruptedThinkingIfAny 主链：consumeUnflushedThinking → trim 判空 return → 落库 thinking:interrupted + persisted_message → 覆盖写 Map → 推 thinking_bridge_changed', () => {
    assert.ok(sdkBackend, 'sdk-backend.ts 不存在');
    assert.ok(/function captureInterruptedThinkingIfAny\(/.test(sdkBackend) || /export function captureInterruptedThinkingIfAny\(/.test(sdkBackend),
      '缺 captureInterruptedThinkingIfAny（半截思考捕获缺失）');
    const capSeg = topLevelFunction(sdkBackend, 'function captureInterruptedThinkingIfAny(');
    assert.ok(capSeg !== '', 'captureInterruptedThinkingIfAny 段提取失败');
    assert.ok(capSeg.includes('consumeUnflushedThinking'), 'capture 未调 consumeUnflushedThinking');
    assert.ok(/trim\(\)[\s\S]{0,120}return/.test(capSeg), 'capture 未做 trim 判空拦截（TC08 空白思考落库回潮）');
    assert.ok(capSeg.includes("processKind: 'thinking:interrupted'"), "落库缺 processKind: 'thinking:interrupted'");
    assert.ok(/role: 'assistant'/.test(capSeg), '落库 role 非 assistant');
    assert.ok(/eventType: 'thinking'/.test(capSeg), '落库 eventType 非 thinking');
    assert.ok(capSeg.includes('buildThinkingBridgeSummary'), 'capture 未调 buildThinkingBridgeSummary（摘要登记缺失）');
    assert.ok(/interruptedThinkingBridges\.set\(/.test(capSeg), 'capture 未覆盖写 Map（连续打断覆盖面缺失）');
    assert.ok(/thinking_bridge_changed/.test(capSeg), 'capture 未推 thinking_bridge_changed 事件（TC03 胶囊数据面断）');
    assert.ok(/persisted_message/.test(capSeg), 'capture 未推 persisted_message（TC02 切会话可见面断）');
    // originalLength 登记原始思考长度（视图四字段填充）。
    assert.ok(capSeg.includes('originalLength'), 'bridge 视图缺 originalLength 登记');
  });

  await check('P6-TC11 capture 调用时机三出口：finishKill wasCurrent+user 门、runQuery interrupted result、流末合成 aborted——均在 emitTurnEnded 之前（consumeUnflushedThinking 幂等零双落库）', () => {
    assert.ok(sdkBackend, 'sdk-backend.ts 不存在');
    // 出口①：finishKill 内 wasCurrent && reason==='user' 门。
    const killSeg = topLevelFunction(sdkBackend, 'export function killProcess(');
    assert.ok(killSeg !== '', 'killProcess 段提取失败');
    assert.ok(killSeg.includes('captureInterruptedThinkingIfAny'), 'finishKill 未调 captureInterruptedThinkingIfAny（kill 路径半截思考丢失）');
    const capAt1 = killSeg.indexOf('captureInterruptedThinkingIfAny');
    // capture 行须位于该出口（user/watchdog 门 → aborted → emitTurnEnded）序列内 emitTurnEnded 之前。
    const endedAt1 = killSeg.indexOf("emitTurnEnded(sessionId, 'interrupted'", capAt1);
    assert.ok(endedAt1 > capAt1, 'capture 必须先于 emitTurnEnded（TC02/TC11 时序铁律）');
    // capture 与 user 门（wasCurrent && ...）同处 finishKill 兑现段（capAt1 > -1 且段内先后由 endedAt1 判据承载）。
    assert.ok(capAt1 > -1, 'finishKill 兑现段缺 capture 调用');
    // 出口②③：runQuery 内 result interrupted 与流末合成 aborted 分支（≥2 处调用，均先于 emitTurnEnded）。
    const runCalls = [...sdkBackend.matchAll(/captureInterruptedThinkingIfAny\(sessionId, mainWindow, entry\.queryInstance\)/g)].map((m) => m.index ?? -1);
    assert.ok(runCalls.length >= 3, `capture 调用点不足 3（finishKill 1 + runQuery 2）：实际 ${runCalls.length}`);
    for (const at of runCalls.slice(1)) {
      const nextEnded = sdkBackend.indexOf('emitTurnEnded(', at);
      assert.ok(nextEnded > at && nextEnded - at < 4000, `runQuery capture（offset ${at}）未先于 emitTurnEnded`);
    }
    // isAbortedCliResult 门形态在 runQuery result 分支（interrupted result 消费）。
    assert.ok(sdkBackend.includes('isAbortedCliResult(resultEvent)'), 'runQuery 缺 isAbortedCliResult(resultEvent) 中断 result 门');
  });

  await check('P6-TC13① Map 导出面 + clearInterruptedThinkingBridge(sessionId, broadcast=true) + markSessionDeleted 清口（会话删除零泄漏）', () => {
    assert.ok(sdkBackend, 'sdk-backend.ts 不存在');
    assert.ok(/const interruptedThinkingBridges = new Map<string, InterruptedThinkingBridgeView>\(\);/.test(sdkBackend),
      '缺模块级 interruptedThinkingBridges Map（sessionId 隔离载体）');
    assert.ok(/export function getInterruptedThinkingBridgeView\(/.test(sdkBackend), '缺 getInterruptedThinkingBridgeView 导出（CHAT_SEND 附带面读取口）');
    assert.ok(/export function clearInterruptedThinkingBridge\(\s*sessionId: string,\s*broadcast = true\s*\)/.test(sdkBackend.replace(/\r?\n/g, ' ')) ||
      /export function clearInterruptedThinkingBridge\(sessionId: string, broadcast = true\)/.test(sdkBackend),
      '缺 clearInterruptedThinkingBridge(sessionId, broadcast=true) 导出');
    const clearSeg = topLevelFunction(sdkBackend, 'export function clearInterruptedThinkingBridge(');
    assert.ok(clearSeg.includes('interruptedThinkingBridges.delete'), 'clear 未删 Map 条目');
    assert.ok(clearSeg.includes('thinking_bridge_changed'), 'clear 未广播 thinking_bridge_changed（TC09 双端同步断——broadcast=false 不广播由条件承载）');
    assert.ok(/broadcast/.test(clearSeg), 'clear 未消费 broadcast 参数');
    // markSessionDeleted 清口。
    const markSeg = topLevelFunction(sdkBackend, 'export function markSessionDeleted(');
    assert.ok(markSeg !== '', 'markSessionDeleted 段提取失败');
    assert.ok(markSeg.includes('interruptedThinkingBridges.delete(sessionId)'), 'markSessionDeleted 未清桥接 Map（TC13 场景A 泄漏）');
  });

  await check('P6-TC10 TASK_ADD 零附带零消费：TASK_ADD handler 段内无 getInterruptedThinkingBridge / prepend / clear（入队路径不碰桥接）', () => {
    assert.ok(ipcHandlers, 'ipc-handlers.ts 不存在');
    const taskAddStart = ipcHandlers.indexOf('regInvokeHandler(IPC_CHANNELS.TASK_ADD');
    assert.ok(taskAddStart > -1, 'TASK_ADD handler 缺失');
    const taskAddSeg = ipcHandlers.slice(taskAddStart, taskAddStart + 2600);
    assert.ok(!taskAddSeg.includes('getInterruptedThinkingBridge'), 'TASK_ADD 读取桥接（入队路径误附带风险面）');
    assert.ok(!taskAddSeg.includes('prependThinkingBridgeToSdkPrompt'), 'TASK_ADD 拼装桥接摘要（TC10 回归）');
    assert.ok(!taskAddSeg.includes('clearInterruptedThinkingBridge'), 'TASK_ADD 消费桥接摘要（TC10 回归）');
  });

  console.log('=== P6 · C 组 CHAT_SEND 附带/消费/隔离（TC04/05/06/12/13） ===');

  await check('P6-TC04③/TC06 CHAT_SEND 附带面：bridge 存在且非斜杠命令时改 SDK prompt（prepend），绝不改 prepared.displayText（DB 与气泡只存干净原文）', () => {
    assert.ok(ipcHandlers, 'ipc-handlers.ts 不存在');
    const sendStart = ipcHandlers.indexOf('regInvokeHandler(IPC_CHANNELS.CHAT_SEND');
    const sendEnd = ipcHandlers.indexOf('regInvokeHandler(IPC_CHANNELS.CHAT_ABORT');
    const sendSeg = ipcHandlers.slice(sendStart, sendEnd);
    assert.ok(sendSeg.includes('getInterruptedThinkingBridgeView(sessionId)'), 'CHAT_SEND 未读桥接摘要（TC04 附带面缺失）');
    assert.ok(sendSeg.includes('prependThinkingBridgeToSdkPrompt'), 'CHAT_SEND 未拼装参考块（TC04 主链缺失）');
    // 非斜杠命令门（斜杠命令绝不附带）：startsWith('/') 形态恰 2 处（常规路径 + 驻留复用路径各一）。
    const slashCount = (sendSeg.match(/startsWith\('\/'\)/g) ?? []).length;
    assert.ok(slashCount === 2, `CHAT_SEND 非斜杠命令判定缺失或形态漂移（startsWith('/') 期望 2 处实际 ${slashCount}）`);
    // 纯文本与多模态双路：prompt 覆盖形态在位（多模态流包装 text 块）。
    assert.ok(sendSeg.includes('prompt'), 'CHAT_SEND 缺 prompt 覆写形态');
    // displayText 铁律：prepared.displayText 赋值零改写（DB 落库 content: prepared.displayText 仍原样）。
    assert.ok(sendSeg.includes('content: prepared.displayText'), 'CHAT_SEND 落库 content 未用 prepared.displayText（TC06 气泡污染面）');
    assert.ok(!sendSeg.includes('displayText = prepend'), 'displayText 被拼装改写（TC06 必红——DB/气泡将混入包装标签）');
    assert.ok(!sendSeg.replace(/\r?\n/g, ' ').includes('displayText: prepend'), 'displayText 字段被覆写为桥接拼装文本');
  });

  await check('P6-TC05/TC12 一次性消费时序：clearInterruptedThinkingBridge 位于 sendMessage 成功受理之后（失败 catch 回滚不消费——提前清除即 TC12 回归）', () => {
    assert.ok(ipcHandlers, 'ipc-handlers.ts 不存在');
    // R1-P2-16（round-001）：切片起点必须真正锚定 CHAT_SEND——旧写法 `indexOf('regInvokeHandler(')`
    // 命中全文件首个 handler（偏移 ≈14.9k）而非 CHAT_SEND（≈84k），切出 86KB 脏切片使段内断言失真。
    const sendStart = ipcHandlers.indexOf('regInvokeHandler(IPC_CHANNELS.CHAT_SEND');
    assert.ok(sendStart > -1, 'CHAT_SEND handler 锚点缺失');
    const sendEnd = ipcHandlers.indexOf('regInvokeHandler(IPC_CHANNELS.CHAT_ABORT');
    const sendSeg = ipcHandlers.slice(sendStart, sendEnd);
    assert.ok(sendSeg.includes('clearInterruptedThinkingBridge(sessionId, true)'), 'CHAT_SEND 缺一次性消费调用');
    const submitAt = sendSeg.indexOf('sendMessage(sessionId, prepared.prompt);');
    const clears = [...sendSeg.matchAll(/clearInterruptedThinkingBridge\(sessionId, true\)/g)].map((m) => m.index ?? -1);
    const clearAt = Math.max(...clears);
    assert.ok(submitAt > -1 && clearAt > submitAt, '消费点未位于 sendMessage 受理之后（TC12 提前清除回归）');
    // 消费点位于回滚 catch 之外（catch 内无 clear——失败保留摘要）。
    const catchAt = sendSeg.indexOf('} catch (error) {');
    assert.ok(catchAt > -1 && clearAt < catchAt, '消费点落入 catch 回滚段（失败路径误消费）');
    // catch 段内零 clear。
    const catchSeg = sendSeg.slice(catchAt);
    assert.ok(!catchSeg.includes('clearInterruptedThinkingBridge'), 'catch 回滚段消费桥接（TC12 失败保留语义破坏）');
  });

  await check('P6-TC13② 驻留复用路径同消费面：CHAT_SEND 驻留复用块 push 成功受理后同样 clear（续发不重复附带）+ 驻留 SDK 消息可携带参考块', () => {
    assert.ok(ipcHandlers, 'ipc-handlers.ts 不存在');
    const sendStart = ipcHandlers.indexOf('regInvokeHandler(IPC_CHANNELS.CHAT_SEND');
    const sendEnd = ipcHandlers.indexOf('regInvokeHandler(IPC_CHANNELS.CHAT_ABORT');
    const sendSeg = ipcHandlers.slice(sendStart, sendEnd);
    // 驻留复用块内的 clear（第二次消费点——TC05 主链跨路径全覆盖）。
    const clears = [...sendSeg.matchAll(/clearInterruptedThinkingBridge\(sessionId, true\)/g)];
    assert.ok(clears.length >= 2, `CHAT_SEND 消费点不足 2（常规 + 驻留复用）：实际 ${clears.length}`);
    // 驻留复用块 userMsg content 可带参考块（text 块前置形态）。
    const residingAt = sendSeg.indexOf('beginResidingTurn(sessionId)');
    assert.ok(residingAt > -1, '驻留复用块锚缺失');
    const residingSeg = sendSeg.slice(0, residingAt);
    assert.ok(residingSeg.includes('getInterruptedThinkingBridge'), '驻留复用块未读桥接（续发不附带面）');
  });

  await check('P6-TC13③ sessionId 严格隔离：Map 键恒为 sessionId 参数（无全局态写点）+ CHAT_DISMISS 通道注册（TC09/TC15 主进程面）', () => {
    assert.ok(sdkBackend && ipcTypes && ipcHandlers, '结构面文件缺失');
    // Map 以 sessionId 为键（set/delete/get 形态统一键变量）。
    const capSeg = topLevelFunction(sdkBackend, 'function captureInterruptedThinkingIfAny(');
    assert.ok(/interruptedThinkingBridges\.set\(sessionId,/.test(capSeg), 'Map set 键非 sessionId');
    const markSeg = topLevelFunction(sdkBackend, 'export function markSessionDeleted(');
    assert.ok(/interruptedThinkingBridges\.delete\(sessionId\)/.test(markSeg), 'Map delete 键非 sessionId');
    // 新通道注册：IPC 常量 + handler。
    assert.ok(ipcTypes.includes("CHAT_DISMISS_THINKING_BRIDGE: 'chat:dismissThinkingBridge'"), 'IPC_CHANNELS 缺 CHAT_DISMISS_THINKING_BRIDGE');
    assert.ok(ipcHandlers.includes('regInvokeHandler(IPC_CHANNELS.CHAT_DISMISS_THINKING_BRIDGE'), 'ipc-handlers 未注册 CHAT_DISMISS_THINKING_BRIDGE');
    const dismissStart = ipcHandlers.indexOf('regInvokeHandler(IPC_CHANNELS.CHAT_DISMISS_THINKING_BRIDGE');
    const dismissSeg = ipcHandlers.slice(dismissStart, dismissStart + 600);
    assert.ok(dismissSeg.includes('clearInterruptedThinkingBridge'), 'dismiss handler 未调 clearInterruptedThinkingBridge');
    // 新建暂态会话绝不调 clear（D-05③）：SESSION_CREATE 段无 clear 调用。
    const createStart = ipcHandlers.indexOf('regInvokeHandler(IPC_CHANNELS.SESSION_CREATE');
    const createEnd = ipcHandlers.indexOf('regInvokeHandler(IPC_CHANNELS.SESSION_GET');
    const createSeg = ipcHandlers.slice(createStart, createEnd);
    assert.ok(!createSeg.includes('clearInterruptedThinkingBridge'), 'SESSION_CREATE 误清桥接（TC13 场景C 绝不误清他会话）');
    assert.ok(!createSeg.includes('getInterruptedThinkingBridge'), 'SESSION_CREATE 读取桥接（无意义且泄漏风险面）');
  });

  console.log('=== P6 · D 组 协议三处同步 + 渲染层（TC03/TC09/TC15/TC14） ===');

  await check('P6-TC03① preload/web-bridge 三处同步：CHAT_DISMISS_THINKING_BRIDGE 通道 + ClaudeLinkAPI 成员（R1-P3-02：Promise<boolean>——实际是否删除）+ WEB_CHANNEL_TABLE 表键（键集双向对等由 wiring 卷承载）', () => {
    assert.ok(preloadApi && webBridge, 'preload/web-bridge 文件缺失');
    // R1-P3-02（round-001）：契约对齐计划 §3.4-B——dismiss 返回实际是否删除摘要的布尔值。
    assert.ok(preloadApi.includes('dismissInterruptedThinkingBridge: (sessionId: string) => Promise<boolean>;'), 'ClaudeLinkAPI 缺 dismissInterruptedThinkingBridge 成员或未对齐 Promise<boolean>（R1-P3-02）');
    assert.ok(preloadApi.includes('ipcRenderer.invoke(IPC_CHANNELS.CHAT_DISMISS_THINKING_BRIDGE, sessionId)'), 'preload 实现未 invoke 对应通道');
    assert.ok(preloadApi.includes('CHAT_DISMISS_THINKING_BRIDGE, sessionId) as Promise<boolean>'), 'preload dismiss 实现返回类型未同步 Promise<boolean>（R1-P3-02）');
    assert.ok(webBridge.includes('dismissInterruptedThinkingBridge: IPC_CHANNELS.CHAT_DISMISS_THINKING_BRIDGE'), 'WEB_CHANNEL_TABLE 缺表键');
  });

  await check('P6-TC03② ChatPage 胶囊：data-testid="thinking-bridge-pill" 位于 .chat-composer 外部紧上方（与 .queue-strip 同级——四索引链零碰撞）+ 文案 + [×] + 预览面', () => {
    assert.ok(chatPageSrc, 'ChatPage.vue 不存在');
    assert.ok(chatPageSrc.includes('thinking-bridge-pill'), 'ChatPage 缺 thinking-bridge-pill testid');
    // 位置铁律：胶囊 DOM 在 .chat-composer 开标签之前（外部），且紧邻（queue-strip 之后 composer 之前）。
    const composerIdx = chatPageSrc.indexOf('class="chat-composer"');
    const pillIdx = chatPageSrc.indexOf('thinking-bridge-pill');
    assert.ok(pillIdx > -1 && composerIdx > -1 && pillIdx < composerIdx, '胶囊不在 .chat-composer 外部上方（regression 四索引链碰撞风险）');
    const queueStripIdx = chatPageSrc.indexOf('queue-status-strip');
    assert.ok(queueStripIdx > -1 && pillIdx > queueStripIdx, '胶囊未置于 queue-strip 之后（紧上方同层级序漂移）');
    // 文案与关闭钮。
    assert.ok(chatPageSrc.includes('将附带刚才被打断的思考摘要'), '胶囊文案漂移');
    // [×] 调 dismiss 链：模板 onDismissThinkingBridge（内含 window.claudeLink.dismissInterruptedThinkingBridge）。
    assert.ok(/thinking-bridge-pill__close[\s\S]{0,300}onDismissThinkingBridge/.test(chatPageSrc),
      '胶囊 [×] 未接 onDismissThinkingBridge（TC09 前端面）');
    assert.ok(chatPageSrc.includes('dismissInterruptedThinkingBridge'), 'ChatPage 缺 dismissInterruptedThinkingBridge 调用');
    // 预览面：展开/悬停预览摘要片段（script 侧 bridgePreviewText 渲染于胶囊内 + title 悬停）。
    assert.ok(chatPageSrc.includes('bridgePreviewText'), '胶囊缺预览文本派生（bridgePreviewText 缺失）');
    const pillBlockEnd = chatPageSrc.indexOf('</button>', chatPageSrc.indexOf('thinking-bridge-pill__close'));
    const pillBlock = chatPageSrc.slice(chatPageSrc.indexOf('thinking-bridge-pill'), pillBlockEnd > -1 ? pillBlockEnd + 200 : undefined);
    assert.ok(pillBlock.includes('bridgePreviewText'), '胶囊展开区未渲染预览文本');
    // 四索引链零碰撞（原钉逐字复查：composer < TurnTimer < AttachmentDraftList < ChatInput）。
    const idxTimer = chatPageSrc.indexOf('<TurnTimer');
    const idxList = chatPageSrc.indexOf('<AttachmentDraftList');
    const idxInput = chatPageSrc.indexOf('<ChatInput');
    assert.ok(composerIdx < idxTimer && idxTimer < idxList && idxList < idxInput, '四索引链被破坏（胶囊误入 composer 内部）');
  });

  await check('P6-TC03③ 胶囊恢复与隔离：onMounted/switchSession 拉取 getRuntimeSnapshot 恢复 + 新建暂态会话零 clear 调用（ChatPage/switchSession 双守卫）', () => {
    assert.ok(chatPageSrc && sessionStoreSrc, '渲染层文件缺失');
    // onMounted 快照恢复面（P5 已有——本卷钉胶囊随快照恢复：snapshot 驱动 setThinkingBridge）。
    const onMountedSeg = topLevelFunction(chatPageSrc, 'onMounted(async () => {');
    assert.ok(onMountedSeg !== '', 'onMounted 段提取失败');
    assert.ok(onMountedSeg.includes('getRuntimeSnapshot('), 'onMounted 缺 getRuntimeSnapshot 恢复');
    // switchSession 快照恢复（P5 已有 running 门）+ 桥接恢复随 applyRuntimeSnapshot。
    assert.ok(sessionStoreSrc.includes('applyRuntimeSnapshot'), 'session-store 缺 applyRuntimeSnapshot');
    // applyRuntimeSnapshot 段内桥接字段消费（快照 → setThinkingBridge 落位）。
    const applySeg = topLevelFunction(sessionStoreSrc, 'applyRuntimeSnapshot(snap: TurnProjectionSnapshotView, seqSnapshot?: Record<string, number>)');
    assert.ok(applySeg.includes('interruptedThinkingBridge'), 'applyRuntimeSnapshot 未消费 interruptedThinkingBridge（胶囊刷新恢复断）');
    // 新建暂态：startTransientSession 段内零 clear 调用（D-05③ 绝不误清）。
    const transientSeg = topLevelFunction(sessionStoreSrc, 'startTransientSession() {');
    assert.ok(transientSeg !== '', 'startTransientSession 段提取失败');
    assert.ok(!transientSeg.includes('clearInterruptedThinkingBridge') && !transientSeg.includes('dismissInterruptedThinkingBridge'),
      '新建暂态会话调用 clear（TC13 场景C 误清他会话摘要必红）');
    // ChatPage 全文件零 dismiss 于新建路径（dismiss 仅由胶囊 [×] 调用）。
    assert.ok(chatPageSrc.split('dismissInterruptedThinkingBridge').length - 1 <= 3, 'ChatPage dismiss 调用点异常增多（误清风险面）');
  });

  await check('P6-TC09/TC15 双端同步消费面：use-chat 分流前统一消费 thinking_bridge_changed → store.setThinkingBridge；点 × 后主进程广播 bridge=null 双端消失', () => {
    assert.ok(useChatSrc && sessionStoreSrc, '渲染层文件缺失');
    // 分流前统一处理（handleEvent 内、isCurrent 分流之前——后台会话同样消费）。
    const handleEventSeg = topLevelFunction(useChatSrc, 'function handleEvent(payload: ChatEventPayload): void {');
    assert.ok(handleEventSeg !== '', 'handleEvent 段提取失败');
    assert.ok(handleEventSeg.includes('thinking_bridge_changed'), 'handleEvent 缺 thinking_bridge_changed 分支');
    assert.ok(handleEventSeg.includes('setThinkingBridge'), 'thinking_bridge_changed 未落 store.setThinkingBridge');
    const setAt = handleEventSeg.indexOf('setThinkingBridge');
    // 「分流前统一处理」= thinking_bridge_changed 分支（含 setThinkingBridge）位于
    // !isCurrent 分流（handleBackgroundEvent 路由）之前——persisted_message 分支自带的局部
    // isCurrent 变量声明不算分流点，以 !isCurrent 代码形态（handleBackgroundEvent 前置门）为准。
    const backgroundRouteAt = handleEventSeg.indexOf('handleBackgroundEvent(payload)');
    assert.ok(setAt > -1 && backgroundRouteAt > -1 && setAt < backgroundRouteAt,
      'thinking_bridge_changed 未在前后台分流（handleBackgroundEvent 路由）之前统一处理（后台会话胶囊断）');
    // store 状态面。
    assert.ok(/setThinkingBridge\(/.test(sessionStoreSrc), 'session-store 缺 setThinkingBridge action');
    assert.ok(/thinkingBridgeBySession/.test(sessionStoreSrc), 'session-store 缺 thinkingBridgeBySession 状态（按会话分桶）');
    // abort() 乐观路径零双气泡：abort 段内不落库半截思考（本地不伪造 thinking:interrupted 行——主进程推回持久化）。
    const abortSeg = topLevelFunction(useChatSrc, 'async function abort(options: { preserveApiRetry?: boolean } = {}): Promise<void> {');
    assert.ok(abortSeg !== '', 'abort 段提取失败');
    assert.ok(!abortSeg.includes("processKind: 'thinking:interrupted'"), 'abort 乐观路径本地伪造 thinking:interrupted 落库（双气泡面）');
  });

  await check('P6-TC14 连续打断覆盖：Map 覆盖写形态（set 同键覆盖）+ 渲染层单槽状态（thinkingBridgeBySession 单值非数组——零多胶囊堆叠）', () => {
    assert.ok(sdkBackend && sessionStoreSrc, '结构文件缺失');
    // capture 内直接 set 覆盖（连续打断 S2 覆盖 S1——无 concat/append 形态）。
    const capSeg = topLevelFunction(sdkBackend, 'function captureInterruptedThinkingIfAny(');
    assert.ok(!/interruptedThinkingBridges\.get\([\s\S]{0,80}\+/.test(capSeg), 'capture 出现拼接形态（多份摘要叠加回潮）');
    assert.ok(/interruptedThinkingBridges\.set\(sessionId,/.test(capSeg), 'capture 未走 set 覆盖');
    // 渲染层单槽：thinkingBridgeBySession 值为视图对象非数组。
    const stateDecl = sessionStoreSrc.match(/thinkingBridgeBySession:\s*([^,\n]+)/);
    assert.ok(stateDecl, 'thinkingBridgeBySession 状态声明缺失');
    assert.ok(!/\[\]/.test(stateDecl[1]), 'thinkingBridgeBySession 值为数组（多胶囊堆叠面）');
  });

  await check('P6-TC02⑥/TC03④ 「（已中断）」标识：group-messages 归类 + ThinkingBlock 标题旁渲染 processKind===\'thinking:interrupted\'', () => {
    assert.ok(groupMessagesSrc && thinkingBlockSrc, '渲染层文件缺失');
    assert.ok(groupMessagesSrc.includes("'thinking:interrupted'"), 'group-messages 未识别 thinking:interrupted（归类缺失）');
    assert.ok(thinkingBlockSrc.includes("'thinking:interrupted'"), 'ThinkingBlock 未识别 thinking:interrupted');
    assert.ok(thinkingBlockSrc.includes('已中断'), 'ThinkingBlock 缺「（已中断）」标题标识文案');
    // 识别面与渲染面绑定：interrupted 判定驱动 label（computed/former）。
    assert.ok(/thinking:interrupted[\s\S]{0,600}已中断|已中断[\s\S]{0,600}thinking:interrupted/.test(thinkingBlockSrc.replace(/\r?\n/g, ' ')),
      '「（已中断）」文案未与 thinking:interrupted 判定绑定');
  });

  await check('P6-TC15① 事件通道面：cli.ts CliThinkingBridgeChangedEvent（bridge: view|null）入联合 + 渲染消费从主进程权威（渲染层零臆断登记）', () => {
    assert.ok(cliTypes, 'cli.ts 缺失');
    assert.ok(/export interface CliThinkingBridgeChangedEvent \{[\s\S]*?type: 'thinking_bridge_changed';[\s\S]*?bridge: InterruptedThinkingBridgeView \| null;[\s\S]*?\}/.test(cliTypes),
      'CliThinkingBridgeChangedEvent 形态漂移（bridge=null 清除语义承载缺失）');
    const unionIdx = cliTypes.indexOf('export type CliEvent =');
    const unionSeg = unionIdx === -1 ? '' : cliTypes.slice(unionIdx, cliTypes.indexOf(';', unionIdx));
    assert.ok(unionSeg.includes('CliThinkingBridgeChangedEvent'), 'CliEvent 联合缺 CliThinkingBridgeChangedEvent');
    // preload 镜像快照字段（刷新恢复面——P5 已落，锁定不漂）。
    assert.ok(/interruptedThinkingBridge: import\('\.\.\/shared\/types\/cli'\)\.InterruptedThinkingBridgeView \| null;/.test(preloadApi),
      'preload TurnProjectionSnapshotView 缺 interruptedThinkingBridge 镜像字段');
  });

  console.log('=== P6 · E 组（round-001 B4 批：R1-P1-05 快照水合 / R1-P1-11 双思考块 / R1-P2-01+02 三出口时序 / R1-P3-02 boolean / R1-NOTE-01 导出标识） ===');

  // ── E 组共用：真实 Pinia session-store 装载（R1-P1-05 读写分裂补测——P5/P6/P8 卷此前从未
  // 用真实 getSnapshot 输出喂 applyRuntimeSnapshot，60s 内早退丢态与 60s 后僵尸黄灯均漏检）──
  type SessionStoreType = ReturnType<typeof import('../src/renderer/stores/session-store').useSessionStore>;
  let storeInst: SessionStoreType | undefined;
  async function loadStore(): Promise<SessionStoreType> {
    if (storeInst === undefined) {
      const mod = await import('../src/renderer/stores/session-store');
      storeInst = mod.useSessionStore();
    }
    return storeInst;
  }

  await check('R1-P1-05① 快照字段：TurnProjectionSnapshot / preload View 双端新增 backgroundActiveTaskIds: string[]（residency?.activeTaskIds 首源 + 非终态 backgroundTasks 派生兜底，两分支齐备）', () => {
    assert.ok(/backgroundActiveTaskIds: string\[\];/.test(turnProjectionSrc), 'turn-projection TurnProjectionSnapshot 缺 backgroundActiveTaskIds 字段（驻留任务数归 0 根因）');
    assert.ok(/backgroundActiveTaskIds: string\[\];/.test(preloadApi), 'preload TurnProjectionSnapshotView 缺 backgroundActiveTaskIds 镜像字段');
    const getSnapSeg = topLevelFunction(turnProjectionSrc, 'export function getSnapshot(');
    assert.ok(getSnapSeg.includes('residency?.activeTaskIds'), 'getSnapshot 未以 residency?.activeTaskIds 为 activeTaskIds 首源');
    const deriveCount = (getSnapSeg.match(/Object\.entries\(backgroundTasks\)\.filter\(\(\[, t\]\) => !t\.status\)/g) ?? []).length;
    assert.ok(deriveCount >= 2, `getSnapshot 两分支（!p 合成 + 在跑投影）均需 activeTaskIds 派生兜底：实际 ${deriveCount}`);
  });

  await check('R1-P1-05② !p 附着态合成快照严禁 endedAt: null（僵尸黄灯根因：必须 endedAt: Date.now() + outcome: null）+ noteBackgroundResidency 空 if 块删除并回收三空键（R1-P3-03 后半项）', () => {
    const getSnapSeg = topLevelFunction(turnProjectionSrc, 'export function getSnapshot(');
    assert.ok(getSnapSeg !== '', 'getSnapshot 段提取失败');
    const synthStart = getSnapSeg.indexOf('if (!p) {');
    assert.ok(synthStart > -1, 'getSnapshot 缺 !p 合成分支');
    const synthSeg = getSnapSeg.slice(synthStart, getSnapSeg.indexOf('return null;', synthStart));
    assert.ok(synthSeg.includes('endedAt: Date.now()'), '!p 附着态合成快照未设 endedAt: Date.now()（endedAt:null 伪造运行态 → 僵尸黄灯常亮）');
    assert.ok(!synthSeg.includes('endedAt: null'), '!p 合成分支残留 endedAt: null');
    // noteBackgroundResidency：空 if 块（R1-P3-03 前半项文字残留）删除 + 三空键回收。
    const noteSeg = topLevelFunction(turnProjectionSrc, 'export function noteBackgroundResidency(');
    assert.ok(noteSeg !== '', 'noteBackgroundResidency 段提取失败');
    assert.ok(noteSeg.includes('state.backgroundableToolUseIds.length === 0'), 'noteBackgroundResidency 缺三空键判定（residing=false && activeTaskIds=0 && backgroundableToolUseIds=0）');
    assert.ok(noteSeg.includes('backgroundResidency.delete(sessionId)'), 'noteBackgroundResidency 三空键未 backgroundResidency.delete(sessionId)（驻留注册表泄漏）');
    assert.ok(!noteSeg.includes('仅清 residing 标记'), '空 if 块残留（R1-P3-03 后半项未整改）');
  });

  await check('R1-P1-05③ 真实联测（60s 后投影已清·附着态仍在）：真实 getSnapshot 合成快照喂 Pinia applyRuntimeSnapshot——runningSessions 不含 sid（零僵尸黄灯）+ activeBackgroundTaskCount===1 + 胶囊/任务卡完整还原', async () => {
    const m = await loadTp();
    assert.ok(m, 'turn-projection 模块装载失败');
    m.reset();
    const sid = 'p6-b4-after60';
    // 60s 后形态：投影已被终态保留期清理（reset 等价），驻留注册表/任务镜像/待桥接摘要仍存活。
    m.noteBackgroundResidency(sid, { residing: true, activeTaskIds: ['task-b4'], backgroundableToolUseIds: ['tu-b4'] });
    m.noteActiveBackgroundTask(sid, 'task-b4', { toolUseId: 'tu-b4', description: 'B4 联测后台任务', taskType: 'subagent' });
    m.noteInterruptedThinkingBridge(sid, { summary: '半截思考摘要B4', originalLength: 42, interruptedAt: Date.now(), sourceMessageId: 'msg-b4' });
    const snap = m.getSnapshot(sid);
    assert.ok(snap, '附着态会话 getSnapshot 必须返回合成快照（返回 null 即刷新/重连拉取链断裂回潮）');
    assert.ok(snap.endedAt !== null, '!p 附着态合成快照 endedAt 必须 Date.now()（严禁 null 伪造运行态）');
    assert.equal(snap.outcome, null, '合成快照 outcome 应为 null（无前台回合在跑）');
    assert.equal(snap.generation, -1, '合成快照 generation 应为 -1');
    assert.deepEqual(snap.backgroundActiveTaskIds, ['task-b4'], '合成快照缺真实 activeTaskIds（applyBackgroundResidency 传空 [] → 任务数归 0 根因）');
    const st = await loadStore();
    st.$reset();
    st.activeSession = { id: sid, transient: false } as unknown as import('../src/shared/types/session').Session;
    st.applyRuntimeSnapshot(snap as unknown as import('../src/preload/api').TurnProjectionSnapshotView);
    assert.equal(st.runningSessions.includes(sid), false, '60s 后合成快照被误 markRunning（僵尸黄灯常亮、计时从 1970 起回潮）');
    assert.equal(st.activeBackgroundTaskCount, 1, '驻留活跃后台任务数未还原（快照漏传 activeTaskIds 根因）');
    assert.equal(st.backgroundResidingBySession[sid], true, '后台驻留态未还原');
    assert.equal(st.thinkingBridgeBySession[sid]?.summary, '半截思考摘要B4', '待桥接思考胶囊未还原（60s 终态保留窗外/刷新丢胶囊根因）');
    assert.ok(st.backgroundTasks[sid]?.['task-b4'], '后台任务卡未还原（P8 镜像合并链断）');
    assert.equal(st.backgroundTasks[sid]?.['task-b4']?.description, 'B4 联测后台任务', '任务卡元数据漂移');
    m.clearSession(sid);
  });

  await check('R1-P1-05④ 真实联测（60s 内前台运行）：在跑投影快照喂 applyRuntimeSnapshot——markRunning 置位 + 流式思考回填 + 驻留三态/胶囊随快照还原', async () => {
    const m = await loadTp();
    assert.ok(m, 'turn-projection 模块装载失败');
    m.reset();
    const sid = 'p6-b4-live';
    m.noteTurnStarted(sid, 7);
    m.noteTurnEvent(sid, { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '前台思考流B4' } } } as never);
    m.noteTurnEvent(sid, { type: 'system', subtype: 'task_started', taskId: 'task-live', toolUseId: 'tu-live', description: '前台回合后台任务B4' } as never);
    m.noteBackgroundResidency(sid, { residing: true, activeTaskIds: ['task-live'], backgroundableToolUseIds: ['tu-live'] });
    m.noteInterruptedThinkingBridge(sid, { summary: '前台胶囊B4', originalLength: 10, interruptedAt: Date.now(), sourceMessageId: 'msg-live' });
    const snap = m.getSnapshot(sid);
    assert.ok(snap && snap.endedAt === null && snap.generation === 7 && snap.startedAt > 0, '在跑投影快照形态漂移（endedAt/generation/startedAt）');
    assert.deepEqual(snap.backgroundActiveTaskIds, ['task-live'], '在跑投影快照缺 backgroundActiveTaskIds');
    const st = await loadStore();
    st.$reset();
    st.activeSession = { id: sid, transient: false } as unknown as import('../src/shared/types/session').Session;
    st.applyRuntimeSnapshot(snap as unknown as import('../src/preload/api').TurnProjectionSnapshotView);
    assert.ok(st.runningSessions.includes(sid), '60s 内真前台运行未被置位（侧栏黄灯/计时恢复断）');
    assert.ok(st.streamingThinking.includes('前台思考流B4'), '流式思考累加器未随快照回填');
    assert.equal(st.activeBackgroundTaskCount, 1, '前台运行驻留任务数未还原');
    assert.ok((st.backgroundableToolUseIdsBySession[sid] ?? []).includes('tu-live'), '可转后台集合未还原');
    assert.equal(st.thinkingBridgeBySession[sid]?.summary, '前台胶囊B4', '胶囊未随在跑快照还原');
    m.clearSession(sid);
  });

  await check('R1-P1-11 finalizeAssistantStream(opts?: { skipThinking?: boolean })：abort()/case aborted/ensureAbortFinally 三中断路径传 { skipThinking: true } 且零裸调（本地零伪造 thinking 块——双份重复思考块根治）', () => {
    assert.ok(useChatSrc, 'use-chat.ts 不存在');
    assert.ok(/function finalizeAssistantStream\(opts\?: \{ skipThinking\?: boolean \}\): void \{/.test(useChatSrc), 'finalizeAssistantStream 缺 skipThinking 可选参数');
    const finalizeSeg = topLevelFunction(useChatSrc, 'function finalizeAssistantStream(');
    assert.ok(finalizeSeg.includes('opts?.skipThinking'), 'finalize 内 thinking 兜底落库未被 skipThinking 门控（中断路径仍本地伪造块）');
    // 三中断路径均显式传 { skipThinking: true }。
    const abortSeg = topLevelFunction(useChatSrc, 'async function abort(options: { preserveApiRetry?: boolean } = {}): Promise<void> {');
    assert.ok(abortSeg !== '', 'abort 段提取失败');
    assert.ok(abortSeg.includes('finalizeAssistantStream({ skipThinking: true })'), 'abort() 未传 { skipThinking: true }（双气泡根因之一）');
    // ensureAbortFinally 为 useChat 内嵌套函数——topLevelFunction 的「下一个列 0 }」锚会一直
    // 延伸到 composable 结尾（误卷 case 'error'/'result' 的合法裸调），改用唯一闭合语句锚定段尾。
    const finallySigAt = useChatSrc.indexOf('function ensureAbortFinally(sid: string): void {');
    const finallyEndAt = useChatSrc.indexOf('abortTimers.set(sid, timer);', finallySigAt);
    const finallySeg = finallySigAt > -1 && finallyEndAt > finallySigAt ? useChatSrc.slice(finallySigAt, finallyEndAt) : '';
    assert.ok(finallySeg !== '', 'ensureAbortFinally 段提取失败');
    assert.ok(finallySeg.includes('finalizeAssistantStream({ skipThinking: true })'), 'ensureAbortFinally 未传 { skipThinking: true }');
    // use-chat 有两个 case 'aborted'（后台 handler handleBackgroundEvent 在前 + 前台 handleCliEvent
    // 在后）——取含 finalizeAssistantStream 的前台段为断言目标。
    const abortedSegs: string[] = [];
    let abortedSearchFrom = 0;
    for (;;) {
      const at = useChatSrc.indexOf("case 'aborted': {", abortedSearchFrom);
      if (at === -1) break;
      const end = useChatSrc.indexOf("case '", at + 1);
      abortedSegs.push(useChatSrc.slice(at, end === -1 ? undefined : end));
      abortedSearchFrom = at + 1;
    }
    const abortedSeg = abortedSegs.find((s) => s.includes('finalizeAssistantStream(')) ?? '';
    assert.ok(abortedSeg !== '', "前台 case 'aborted' 段提取失败");
    assert.ok(abortedSeg.includes('finalizeAssistantStream({ skipThinking: true })'), "case 'aborted' 未传 { skipThinking: true }（网页端围观先收 aborted 路径双气泡）");
    // 中断三路径零裸调（不带参调用 = 本地伪造回归面）。
    assert.ok(!abortSeg.includes('finalizeAssistantStream()'), 'abort() 残留裸调 finalizeAssistantStream()');
    assert.ok(!abortedSeg.includes('finalizeAssistantStream()'), "case 'aborted' 残留裸调 finalizeAssistantStream()");
    assert.ok(!finallySeg.includes('finalizeAssistantStream()'), 'ensureAbortFinally 残留裸调 finalizeAssistantStream()');
  });

  await check('R1-P1-11 全栈唯一落库分解（流式思考打断 eventType===thinking 全链严格 1 条）：主进程 thinking:interrupted 创建点恰 1 处 + 渲染层 persisted_message 唯一回落 + consumeUnflushedThinking 幂等（TC02②）', () => {
    const creationSites = (sdkBackend.match(/processKind: 'thinking:interrupted',/g) ?? []).length;
    assert.equal(creationSites, 1, `主进程 thinking:interrupted 落库点必须唯一：实际 ${creationSites}`);
    assert.ok(useChatSrc.includes('applyPersistedMessageEvent'), '渲染层缺 persisted_message 回落面（唯一信任主进程权威落库）');
    // 渲染层本地零 interrupted 伪造（TC09 既有钉保留 + 本组 abort 段零裸调共同钉死 count===1）。
    const abortSeg = topLevelFunction(useChatSrc, 'async function abort(options: { preserveApiRetry?: boolean } = {}): Promise<void> {');
    assert.ok(!abortSeg.includes("processKind: 'thinking"), 'abort 乐观路径本地伪造 thinking 落库（双气泡面）');
  });

  await check('R1-P2-01+P2-02 userInterrupted 门控 + 三出口时序：result / 流末合成 aborted / finishKill 三出口均「先 captureInterruptedThinkingIfAny 后 forwardEvent / emitTurnEnded」（DB rowid 时间序），catch interruptedQueries 分支补受 userInterrupted 门控的捕获出口', () => {
    assert.ok(sdkBackend, 'sdk-backend.ts 不存在');
    // R1-P2-01：SessionEntry 记录 userInterrupted（killProcess reason==='user' 置 true）。
    assert.ok(/userInterrupted\?: boolean/.test(sdkBackend), 'SessionEntry 缺 userInterrupted?: boolean 字段（R1-P2-01）');
    const killSegRaw = topLevelFunction(sdkBackend, 'export function killProcess(');
    const killNorm = killSegRaw.replace(/\s+/g, ' ');
    assert.ok(/reason === 'user'[\s\S]{0,300}userInterrupted = true/.test(killNorm), 'killProcess reason===user 未置 entry.userInterrupted = true（流抛错出口门控失效）');
    // 多行结构锚统一折叠全部空白（换行+缩进→单空格）——仅替换换行会保留行首缩进多空格，
    // 使 `{` 与下一行调用之间的匹配串失配（本卷曾因此误报 -1）。
    const norm = sdkBackend.replace(/\s+/g, ' ');
    // 出口A（result）：isAbortedCliResult 门控捕获位于 forwardEvent(resultEvent) 之前，滞后调用删除。
    const gateCaptureAt = norm.indexOf('if (isAbortedCliResult(resultEvent)) { captureInterruptedThinkingIfAny');
    assert.ok(gateCaptureAt > -1, 'result 出口缺 isAbortedCliResult 门控捕获');
    const resFwdAt = norm.indexOf('forwardEvent(sessionId, mainWindow, resultEvent');
    assert.ok(resFwdAt > gateCaptureAt, `result 出口捕获必须先于 forwardEvent(resultEvent)（DB rowid 时间序倒置 R1-P2-02）：capture@${gateCaptureAt} forward@${resFwdAt}`);
    assert.ok(norm.indexOf('if (isAbortedCliResult(resultEvent)) { captureInterruptedThinkingIfAny', gateCaptureAt + 10) === -1, 'result 出口滞后捕获调用未删除（R1-P2-02 整改要求删旧点）');
    // 出口B（流末合成 aborted「回合已结束」）：捕获先于 forwardEvent(aborted) 再先于 emitTurnEnded。
    const lostStart = norm.indexOf('if (isCurrentEntry(sessionId, entry) && entry.gotResult !== true) {');
    const lostStop = norm.indexOf('emitExit(null);', lostStart);
    const lostSeg = norm.slice(lostStart, lostStop > lostStart ? lostStop : undefined);
    const lostCapAt = lostSeg.indexOf('captureInterruptedThinkingIfAny(sessionId, mainWindow, entry.queryInstance);');
    const lostFwdAt = lostSeg.indexOf("forwardEvent(sessionId, mainWindow, { type: 'aborted', message: '回合已结束' });");
    const lostEndedAt = lostSeg.indexOf("emitTurnEnded(sessionId, 'interrupted'");
    assert.ok(lostCapAt > -1 && lostFwdAt > lostCapAt, `流末合成 aborted 出口：捕获必须先于 forwardEvent(aborted)（当前 capture@${lostCapAt} forward@${lostFwdAt}）`);
    assert.ok(lostEndedAt > lostFwdAt, '流末出口 emitTurnEnded 须在 aborted 转发之后（时序形态保持）');
    // 出口C（finishKill）：user 门控捕获先于 forwardEvent(aborted「已中断」) 再先于 emitTurnEnded。
    const kFwdAt = killNorm.indexOf("forwardEvent(sessionId, mainWindow, { type: 'aborted', message: '已中断' });");
    const kCapAt = killNorm.indexOf("if (reason === 'user') captureInterruptedThinkingIfAny(sessionId, mainWindow, entry.queryInstance);");
    const kEndedAt = killNorm.indexOf("emitTurnEnded(sessionId, 'interrupted'");
    assert.ok(kCapAt > -1 && kFwdAt > kCapAt, `finishKill 出口：user 捕获必须先于 forwardEvent(aborted)（当前 capture@${kCapAt} forward@${kFwdAt}）`);
    assert.ok(kEndedAt > kFwdAt, 'finishKill emitTurnEnded 须在 aborted 转发之后');
    // 出口D（catch interruptedQueries 分支，R1-P2-01）：userInterrupted 门控捕获出口存在且先于转发/终态。
    const branchStart = norm.indexOf('if (interruptedQueries.has(query)) {');
    assert.ok(branchStart > -1 && norm.indexOf('if (interruptedQueries.has(query)) {', branchStart + 10) === -1, 'catch interruptedQueries 分支锚点缺失或非唯一');
    const branchStop = norm.indexOf('} else {', branchStart);
    const branchSeg = norm.slice(branchStart, branchStop > branchStart ? branchStop : undefined);
    const gatedCap = 'if (entry.userInterrupted) captureInterruptedThinkingIfAny(sessionId, mainWindow, entry.queryInstance);';
    const bCapAt = branchSeg.indexOf(gatedCap);
    assert.ok(bCapAt > -1, 'catch interruptedQueries 分支缺 if (entry.userInterrupted) captureInterruptedThinkingIfAny 捕获出口（两段式优雅窗内流抛错丢半截思考 R1-P2-01）');
    const bFwdAt = branchSeg.indexOf("forwardEvent(sessionId, mainWindow, { type: 'aborted', message: '已中断' });");
    const bEndedAt = branchSeg.indexOf("emitTurnEnded(sessionId, 'interrupted'");
    assert.ok(bFwdAt > bCapAt, 'catch 分支捕获必须先于 forwardEvent(aborted)（时序契约）');
    assert.ok(bEndedAt > bCapAt, 'catch 分支捕获必须先于 emitTurnEnded（先于终态契约）');
  });

  await check('R1-P3-02 clearInterruptedThinkingBridge 返回 boolean：签名对齐 : boolean + 实际删除返 true / 不存在返 false + ipc dismiss handler 同步返回布尔', () => {
    assert.ok(/export function clearInterruptedThinkingBridge\(sessionId: string, broadcast = true\): boolean \{/.test(sdkBackend.replace(/\r?\n/g, ' ')), 'clearInterruptedThinkingBridge 签名未对齐 : boolean（R1-P3-02）');
    const clearSeg = topLevelFunction(sdkBackend, 'export function clearInterruptedThinkingBridge(');
    assert.ok(clearSeg.includes('return false'), 'clear 缺「摘要不存在返 false」路径');
    assert.ok(clearSeg.includes('return true'), 'clear 缺「实际删除返 true」路径');
    assert.ok(ipcHandlers, 'ipc-handlers.ts 不存在');
    const dismissStart = ipcHandlers.indexOf('regInvokeHandler(IPC_CHANNELS.CHAT_DISMISS_THINKING_BRIDGE');
    assert.ok(dismissStart > -1, 'dismiss handler 缺失');
    const dismissSeg = ipcHandlers.slice(dismissStart, dismissStart + 600);
    assert.ok(dismissSeg.includes('return clearInterruptedThinkingBridge(sessionId, true);'), 'dismiss handler 未把布尔返回值透传（IPC 返回恒 undefined，R1-P3-02）');
  });

  await check('R1-NOTE-01 ProcessGroup 向 ThinkingBlock 显式透传 :interrupted（export.html 导出长图同显「（已中断）」）+ ThinkingBlock 组件内 fallback 保留（普通聊天路径零回归）', () => {
    assert.ok(processGroupSrc, 'ProcessGroup.vue 不存在');
    const tbAt = processGroupSrc.indexOf('<ThinkingBlock');
    const tbEnd = processGroupSrc.indexOf('/>', tbAt);
    const tbSeg = tbAt > -1 && tbEnd > tbAt ? processGroupSrc.slice(tbAt, tbEnd) : '';
    assert.ok(/:interrupted="item\.msg!\.processKind === 'thinking:interrupted'"/.test(tbSeg), 'ProcessGroup ThinkingBlock 缺 :interrupted 显式透传（导出隐藏窗口漏标「（已中断）」R1-NOTE-01）');
    assert.ok(thinkingBlockSrc.includes('isInterruptedThinkingSelf'), 'ThinkingBlock 组件内自判定 fallback 被移除（普通聊天路径回归）');
  });

  // ── R2 组（round-002 补强）：跨端围观优雅中断零双思考气泡 / 迟到快照对账守卫（行为级）──
  // 围观端 seam：window.claudeLink.onChatEvent 捕获真实 handleEvent（App.vue 启动同款接线），
  // 事件逐条喂入——围观端全程未调用本地 abort()（对端中断，本端只围观事件流）。
  await check('R2-FE-P2-03 跨端围观优雅中断零双思考气泡（围观端未调用本地 abort）：thinking_delta → persisted_message(thinking:interrupted) → result(error_during_execution) 全链 eventType===thinking 严格恰 1；turn_ended(outcome:interrupted) 兜底路径同款', async () => {
    const chatMod = await import('../src/renderer/composables/use-chat');
    const st = await loadStore();
    st.$reset();
    // 假 window.claudeLink：仅实现本用例触达面（监听注册 + 兜底 IPC）。
    let handler: ((payload: { sessionId: string; event: Record<string, unknown> }) => void) | null = null;
    const globalScope = globalThis as unknown as { window?: unknown };
    const prevWindow = globalScope.window;
    globalScope.window = {
      claudeLink: {
        removeChatListener: () => undefined,
        onChatEvent: (fn: (payload: { sessionId: string; event: Record<string, unknown> }) => void) => {
          handler = fn;
          return () => undefined;
        },
        getSession: async () => null,
        recordTurnMeta: async () => undefined,
      },
    };
    const persistedInterruptedThinking = (sid: string, id: string): Record<string, unknown> => ({
      id, sessionId: sid, role: 'assistant', content: '半截思考权威落库',
      eventType: 'thinking', processKind: 'thinking:interrupted', parentAgentId: null,
      toolUseId: null, title: null, isError: false, costUsd: null, durationMs: null,
      endedAt: null, createdAt: new Date().toISOString(), rawEvent: null, parentTaskId: null,
    });
    const thinkingDelta = (sid: string): Record<string, unknown> => ({
      type: 'stream_event',
      event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: `半截思考-${sid}` } },
    });
    try {
      const chat = chatMod.useChat();
      chat.startListening();
      assert.ok(handler, 'onChatEvent 未捕获 handleEvent（startListening seam 断裂，用例前提失效）');
      const feed = (sid: string, event: Record<string, unknown>): void => handler!({ sessionId: sid, event });
      // ── 路径 A：result(error_during_execution) 收尾（R2-FE-P2-03② skipThinking 面）──
      const sidA = 'p6-r2-p2-03a';
      st.$reset();
      st.activeSession = { id: sidA, transient: false } as unknown as import('../src/shared/types/session').Session;
      feed(sidA, thinkingDelta(sidA));
      assert.ok(st.streamingThinking.includes(sidA), '路径A前置断裂：thinking_delta 未累加流式思考');
      feed(sidA, { type: 'persisted_message', message: persistedInterruptedThinking(sidA, 'm-int-a') });
      feed(sidA, { type: 'result', subtype: 'error_during_execution', is_error: false, result: '', duration_ms: 0, num_turns: 1, session_id: 'cli-r2a', total_cost_usd: 0 });
      const thinkA = st.messages.filter((m) => m.eventType === 'thinking');
      assert.equal(thinkA.length, 1, `路径A双思考气泡（本地兜底块 + 主进程权威块）：实际 ${thinkA.length} 条`);
      assert.equal(thinkA[0]?.processKind, 'thinking:interrupted', '路径A唯一 thinking 块非主进程权威落库（本地伪造块占位）');
      // ── 路径 B：turn_ended(outcome:'interrupted') 兜底收尾（终态事件丢失形态，R2-FE-P2-03③）──
      const sidB = 'p6-r2-p2-03b';
      st.$reset();
      st.activeSession = { id: sidB, transient: false } as unknown as import('../src/shared/types/session').Session;
      st.markRunning(sidB, Date.now(), Date.now()); // running 在册 → turn_ended 兜底收口分支可达
      feed(sidB, thinkingDelta(sidB));
      assert.ok(st.streamingThinking.includes(sidB), '路径B前置断裂：thinking_delta 未累加流式思考');
      feed(sidB, { type: 'persisted_message', message: persistedInterruptedThinking(sidB, 'm-int-b') });
      feed(sidB, { type: 'turn_ended', outcome: 'interrupted', durationMs: 120, endedAt: Date.now() });
      const thinkB = st.messages.filter((m) => m.eventType === 'thinking');
      assert.equal(thinkB.length, 1, `路径B双思考气泡（turn_ended 兜底本地伪造 + 权威块）：实际 ${thinkB.length} 条`);
      assert.equal(thinkB[0]?.processKind, 'thinking:interrupted', '路径B唯一 thinking 块非主进程权威落库');
    } finally {
      globalScope.window = prevWindow;
      st.$reset();
    }
  });

  await check('R2-FE-P3-03 迟到快照对账守卫（Pinia 行为）：noteTurnEndedServer(sid,T2) 后投喂 startedAt=T1≤T2、endedAt=null 的迟到快照——runningSessions/黄灯/turnStartedAt 不被复活；对照快照 startedAt>T2 正常置位（守卫是真实比较非恒跳）', async () => {
    const mod = await import('../src/renderer/stores/session-store');
    setActivePinia(createPinia());
    const st = mod.useSessionStore();
    st.$reset();
    const baseSnap = (sid: string, startedAt: number): import('../src/preload/api').TurnProjectionSnapshotView => ({
      sessionId: sid,
      generation: 3,
      startedAt,
      serverNow: Date.now(),
      phase: 'generating',
      streamText: '',
      streamTextLength: 0,
      truncatedText: false,
      streamThinking: '',
      streamThinkingLength: 0,
      truncatedThinking: false,
      streamTool: {},
      truncatedTool: {},
      apiRetry: null,
      stalled: null,
      backgroundTasks: {},
      endedAt: null,
      outcome: null,
      backgroundResiding: false,
      backgroundableToolUseIds: [],
      backgroundActiveTaskIds: [],
      interruptedThinkingBridge: null,
    });
    try {
      // 负例：本地已记账终态（T2）≥ 快照 startedAt（T1=T2-5000）⇒ 迟到快照不得复活运行态。
      const sid = 'p6-r2-fe-p3-03';
      const T2 = Date.now();
      st.noteTurnEndedServer(sid, T2);
      st.activeSession = { id: sid, transient: false } as unknown as import('../src/shared/types/session').Session;
      st.applyRuntimeSnapshot(baseSnap(sid, T2 - 5000));
      assert.equal(st.runningSessions.includes(sid), false, '迟到快照复活 runningSessions（僵尸黄灯常亮回归）');
      assert.notEqual(st.sessionStatus[sid], 'running', '迟到快照复活黄灯 sessionStatus');
      assert.equal(st.turnStartedAt[sid], undefined, '迟到快照写 turnStartedAt（计时复活）');
      // 对照组：startedAt（T3=T2+5000）> T2 的新回合快照必须正常置位（守卫误杀正常恢复即红）。
      const freshSid = 'p6-r2-fe-p3-03-fresh';
      st.noteTurnEndedServer(freshSid, T2);
      st.activeSession = { id: freshSid, transient: false } as unknown as import('../src/shared/types/session').Session;
      st.applyRuntimeSnapshot(baseSnap(freshSid, T2 + 5000));
      assert.ok(st.runningSessions.includes(freshSid), '对照组：新回合快照被守卫误杀（正常恢复面断裂）');
      assert.equal(st.sessionStatus[freshSid], 'running', '对照组：新回合黄灯未置位');
    } finally {
      st.$reset();
    }
  });

  console.log(`\n[P6 手动打断优雅增强与思考桥接] 通过 ${pass} / 失败 ${fail}`);
  if (fail > 0) {
    console.error(`[P6 手动打断优雅增强与思考桥接] ❌ ${fail} 项断言失败`);
    process.exit(1);
  }
  console.log('[P6 手动打断优雅增强与思考桥接] ✅ 全部通过');
}

void main();
