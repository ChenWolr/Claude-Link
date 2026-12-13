// thinking-bridge.ts
// P6（五项增强 2026-12-01，plan docs/plans/2026-12-01-five-items-enhancements-plan.md §4-P6）：
// 「半截思考摘要桥接」纯逻辑单源——尾部保留截断 + 纯文本参考块拼装。
// Node 侧零 Electron 依赖直测（契约卷 scripts/tdd-graceful-abort-thinking-bridge-verify.ts A 组）。
//
// 裁决 D-05②：截断上限锁定 3000 字符，采用「保留尾部最新推理 + 前置截断标记（总长 ≤3000）」
// 策略——思考跑偏集中在最新推理尾部，留尾比首尾拼接信息密度更高（§3.3 方案选优 P6 行：
// 否决首尾拼接）。
// 零签名块铁律：prependThinkingBridgeToSdkPrompt 只构造纯普通 text 参考块（发往 SDK 的
// prompt 是用户消息文本），绝不伪造带签名的思考协议块——伪造签名块会被上游 API
// 以 400 拒收（签名校验失败）。

/** 半截思考摘要截断上限（字符数）。裁决 D-05② 锁定 3000。 */
export const THINKING_BRIDGE_MAX_CHARS = 3000;

/**
 * 待桥接思考摘要视图（P6 桥接状态权威形态；主进程 Map 存储与 CHAT_EVENT 广播共用）。
 * 与 shared/types/cli.ts 的 InterruptedThinkingBridgeView 结构镜像（cli.ts 为 CliEvent 面
 * 定义真相源；本模块的拼装产出按该四字段登记）。
 */
export interface InterruptedThinkingBridgeView {
  summary: string;
  originalLength: number;
  interruptedAt: number;
  sourceMessageId: string | null;
}

/**
 * 构造半截思考摘要（尾部保留策略，D-05②）：
 * - trim 后为空 → null（零空记录、零幽灵胶囊，TC08）；
 * - trim 后 ≤ maxChars → 原样返回（零损桥接）；
 * - trim 后 > maxChars → 保留尾部最新推理 + 前置省略标记，总长严格 ≤ maxChars。
 *
 * 省略标记与尾部预算迭代收敛两轮：第一轮按「全部省略」估位数拼标记，第二轮以标记实际
 * 长度反推尾部预算（位数变化——如 10000→7500（五位数→四位数）——会让标记变短、预算变大），
 * 最终仍以 slice(0, maxChars) 硬兜底，保证总长上界在任何输入下严格成立且尾部完整保留。
 */
export function buildThinkingBridgeSummary(rawThinking: string, maxChars = THINKING_BRIDGE_MAX_CHARS): string | null {
  const trimmed = rawThinking.trim();
  if (!trimmed) return null;
  if (trimmed.length <= maxChars) return trimmed;
  // 迭代收敛省略字数与前缀长度，确保 prefix.length + tail.length <= maxChars
  let omitted = trimmed.length - maxChars;
  let prefix = `…（前文省略 ${omitted} 字符）…\n`;
  let tailBudget = Math.max(0, maxChars - prefix.length);
  omitted = trimmed.length - tailBudget;
  prefix = `…（前文省略 ${omitted} 字符）…\n`;
  tailBudget = Math.max(0, maxChars - prefix.length);
  return `${prefix}${trimmed.slice(trimmed.length - tailBudget)}`.slice(0, maxChars);
}

/**
 * 把待桥接摘要拼到发往 SDK 的 prompt 头部：四行纯文本参考块 + 空行 + 原始 sdkText。
 * 零签名块铁律：产出是用户消息里的普通 text 内容（`<interrupted_thinking_summary>` 只是
 * 文本标签，不是协议块），绝不携带任何思考协议/签名字段。
 */
export function prependThinkingBridgeToSdkPrompt(sdkText: string, bridgeSummary: string): string {
  return [
    '<interrupted_thinking_summary>',
    '以下是上一轮被打断前尚未完成的推理思考摘要（仅供背景参考，请以用户最新消息为准）：',
    bridgeSummary,
    '</interrupted_thinking_summary>',
    '',
    sdkText,
  ].join('\n');
}
