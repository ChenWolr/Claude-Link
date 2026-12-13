// turn-boundary.ts
// 回合边界纯函数（P1-3）：直发（use-chat）、切回恢复（session-store.switchSession）、
// 队列回合（task-store 的 user_message_created）三处共用同一 turnStartIndex 口径，
// MessageList 流式去重的 turnIds 从该索引起算。

import type { Message } from './types/session';

/**
 * 计算回合起始索引：最后一条主流程 user 消息的下一位置（本回合 assistant 内容的左边界）。
 * 无 user 消息时返回 messages.length（全部视为历史，不参与当前回合去重）；
 * 空消息数组即返回 0。
 *
 * D-08（P5 五项增强 2026-12-01）：processKind === 'user:steer' 的运行中中途引导消息**不是**
 * 新回合起界——它以 priority:'next' 注入同一长开流续跑同轮，须与主流程 user 消息区别跳过，
 * 否则会切裂同轮流式去重边界与 turn-diff 轮区间。签名向后兼容放宽为
 * `Pick<Message, 'role'> & { processKind?: string | null }`：纯 role 数组照常工作。
 */
export function computeTurnStartIndex(
  messages: ReadonlyArray<Pick<Message, 'role'> & { processKind?: string | null }>,
): number {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].role === 'user' && messages[i].processKind !== 'user:steer') return i + 1;
  }
  return messages.length;
}

/**
 * 流式去重切界索引（A4，2026-12-05 七项修复）：在「最后一条真实 user 消息」与「最后一条
 * 顶层 system:task_notification（后台终态通知/唤醒触发头，R3-P2-03：嵌套 L2 带 parentAgentId
 * 不切界）」处均切界，取**较大者**（最靠后的边界）。
 *
 * 与 computeTurnStartIndex 的分工：computeTurnStartIndex 只锚定真实 user（护 TaskQueuePanel
 * 子 Agent 聚合与 turn-diff 轮区间，零破坏）；本函数是 MessageList 流式去重 turnIds 的专用
 * 起点——唤醒触发头（role=system 的 task_notification）界定新一轮唤醒回复的左边界，使流式
 * 去重仅作用于本次唤醒触发头之后（A4-16：绝不隐藏/闪烁前序轮次已落库正文）。
 *
 * user:steer 同 D-08 口径不是切界点（中途引导续跑同轮）。空消息数组返回 0；无任何边界时
 * 返回 messages.length（全部视为历史，不参与去重）。签名同 computeTurnStartIndex 放宽。
 */
export function computeStreamDedupStartIndex(
  messages: ReadonlyArray<Pick<Message, 'role'> & { processKind?: string | null }>,
): number {
  // 两个边界各自独立倒扫（不能合并单循环——真实 user 在触发头之前时单循环会 break 覆盖掉
  // 更靠后的触发头切界），取较大者（最靠后的边界）：
  //   ① 最后一条真实 user（非 user:steer）的下一位置（computeTurnStartIndex 同口径）；
  //   ② 最后一条顶层 system:task_notification（唤醒触发头，无 parentAgentId）的下一位置。
  let userBoundary = messages.length;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (m.role === 'user' && m.processKind !== 'user:steer') {
      userBoundary = i + 1;
      break;
    }
  }
  let notifBoundary: number | null = null;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    // R3-P2-03（2026-12-10 独立评审 round3）：仅顶层通知（无 parentAgentId）切界——B1 落库的
    // 嵌套 L2 system:task_notification（parentAgentId = L1 toolUseId）不是主对话边界，见通知即
    // 切界会把此前刚落库的主流思考/正文跌出去重窗造成双显。轻量入参（无该字段）默认顶层通知。
    if (messages[i].processKind === 'system:task_notification'
      && !(messages[i] as { parentAgentId?: string | null }).parentAgentId) {
      notifBoundary = i + 1;
      break;
    }
  }
  // 无触发头时 notifBoundary 不参与 max（null ≠ messages.length——否则无触发头回合的
  // 去重起点会被顶到 messages.length，整回合失去流式去重）。
  return notifBoundary != null ? Math.max(userBoundary, notifBoundary) : userBoundary;
}

/**
 * 流式去重谓词（P1-5 收窄 + N12 前缀化）：已落库消息 content 以流式块为「被覆盖」关系判定——
 * streamingContent 以已落库内容为**前缀（或相等）**即隐藏该已落库气泡。
 *
 * 背景：P1-5 的「完全一致」谓词覆盖不了后台会话流式快照残留——切回时快照=已落库前缀+新尾巴，
 * 永不相等 → 双显（N12）。前缀匹配一并消掉该链路；空串不构成前缀（防空内容通配误隐藏）。
 * 已知边界（审计 P1-5 条目）：同回合两段正文前段恰为后段前缀的瞬态误隐藏——自愈
 * （落库即清后段落分离），触发罕见，可接受。
 */
export function shouldHidePersistedForStreaming(persistedContent: string, streamingContent: string): boolean {
  if (!persistedContent || !streamingContent) return false;
  return streamingContent.startsWith(persistedContent);
}
