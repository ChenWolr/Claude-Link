// subagent-groups.ts
// 子 Agent Tab（TaskQueuePanel）的纯聚合/过滤/耗时逻辑。
// 从 TaskQueuePanel.vue 抽出，使其可被行为测试覆盖（项目无 jest/vitest，靠 tdd-*-verify.ts）。
//
// 三类逻辑：
//   - computeElapsedSeconds：耗时来源优先级（实时 tool_progress → durationMs 累加 → createdAt 时间戳差）
//   - filterCurrentTurnItems：发送中隐藏本回合已落库 text/thinking（与 MessageList turn-boundary 同思路）
//   - aggregateSubAgentGroups：从 turnStartIndex 之后聚合 parentAgentId 消息成组（方案 A：保留 DB 历史，仅控制 Tab 显示）

import type { Message } from '../../shared/types/session';
import type { RenderableMessage } from '../../shared/types/export-image';
import {
  isAsyncAgentLaunchResult,
  resolveTaskDurationMs,
  TASK_NOTIFICATION_PROCESS_KIND,
  type TaskNotificationPayload,
} from '../../shared/task-notification';
import { computeStats, groupMessagesForRender, type RenderItem } from './group-messages';

export function formatDuration(seconds: number | null): string {
  if (seconds === null) return '—';
  return `${seconds.toFixed(1)}s`;
}

// ── R1-M-04（round-002 修复）：运行中后台任务单一来源 ──────────────────────────
// TurnTimer.vue 与 BackgroundTaskBar.vue 曾各自内联同式
// `Object.values(activeBackgroundTasks).filter((t) => !t.status)`——判定口径重复维护，漏改
// 一处即「后台任务条在场 / 兜底指示让位」互斥面漂移（防双行重复的判定错位）。收敛为本纯
// 选择函数：入参整张分桶表 + 可选会话 id（缺省=活动会话桶，与 store.activeBackgroundTasks
// 同语义），输出非终态（!status）任务列表。泛型保留桶内卡完整形状（BackgroundTask 等），
// 消费方零降参。纯函数无 store 依赖，可被行为测试直接覆盖。
export function selectRunningBackgroundTasks<T extends { status?: string }>(
  buckets: Record<string, T>,
): T[];
export function selectRunningBackgroundTasks<T extends { status?: string }>(
  buckets: Record<string, Record<string, T>>,
  sessionId: string,
): T[];
export function selectRunningBackgroundTasks<T extends { status?: string }>(
  buckets: Record<string, Record<string, T>> | Record<string, T>,
  sessionId?: string,
): T[] {
  const bucket: Record<string, T> | undefined = sessionId
    ? (buckets as Record<string, Record<string, T>>)[sessionId]
    : (buckets as Record<string, T>);
  if (!bucket) return [];
  return Object.values(bucket).filter((t) => !t.status);
}

// ── B3（2026-12-10）：输入框上方极简单行分类提示的纯函数内核 ──────────────────
// 停止按钮全界面收口后，输入框上方只保留一行纯状态提示，且必须区分「子 Agent」与
// 「后台任务」两类顶层后台工作（边界 1B 选 1）。两个纯函数在此收口，供 TurnTimer 消费、
// 亦可在 Node 侧直测（项目无 jest/vitest，靠 tdd-*-verify.ts 行为断言）。
//
// 口径铁律：只统计「运行中」任务（与 selectRunningBackgroundTasks 的 !status 判定同语义）——
// 已终态/归档卡（completed/stopped/failed）一律不计入，否则计数归零后提示条永不消失。
export interface BackgroundRunningCounts {
  subAgentCount: number;
  bgTaskCount: number;
}

/** 按类型拆分运行中后台工作：子 Agent（local_agent/remote_agent）与非 Agent 后台任务。 */
export function countRunningBackgroundByKind(
  tasks: ReadonlyArray<{ taskType?: string; status?: string }>,
): BackgroundRunningCounts {
  let subAgentCount = 0;
  let bgTaskCount = 0;
  for (const t of tasks) {
    if (t.status) continue; // 终态/归档卡不计入
    if (t.taskType === 'local_agent' || t.taskType === 'remote_agent') {
      subAgentCount += 1;
    } else {
      bgTaskCount += 1;
    }
  }
  return { subAgentCount, bgTaskCount };
}

/** 4 种互斥分类文案 + 残差兜底 + 全零 null（00-behavior-spec §B3.2 逐字）。 */
export function formatBackgroundRunningHint(
  subAgentCount: number,
  bgTaskCount: number,
  fallbackTotalCount: number,
): string | null {
  // R3-P3-05（2026-12-10 独立评审 round3）：NaN/Infinity 不再穿透——NaN 原走 Math.floor→NaN
  // 错返 null、Infinity 输出「Infinity 个」，统一钳制为有限非负整数（非正/非有限 → 0）。
  const clamp = (v: number): number => (Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
  const s = clamp(subAgentCount);
  const b = clamp(bgTaskCount);
  const n = clamp(fallbackTotalCount);
  if (s > 0 && b === 0) return `后台运行中 · ${s} 个子 Agent`;
  if (s === 0 && b > 0) return `后台运行中 · ${b} 个后台任务`;
  if (s > 0 && b > 0) return `后台运行中 · ${s} 个子 Agent · ${b} 个后台任务`;
  if (n > 0) return `后台运行中 · ${n} 个任务`;
  return null;
}

// ── R1-M-03（round-002 修复）：任务名点击定位目标判定 ─────────────────────────
// BackgroundTaskBar.onFocusTask 的「子 Agent 任务有 toolUseId → 子 Agent Tab；否则 → 后台
// 任务 Tab」分支判定抽出（组件只消费返回值调 store action）。注意回退分支语义：agent 任务
// 缺 toolUseId 时也走 focusBackgroundTask(taskId)（id= toolUseId || taskId 的既有表达式
// 保持字面不变——与 02-test-cases A4-03 行为规格一致）。纯函数可被行为测试覆盖两分支。
export function resolveBackgroundTaskFocusTarget(
  task: { taskType?: string; toolUseId?: string; taskId: string },
): { kind: 'subagent' | 'background'; id: string } {
  const isAgent = task.taskType === 'local_agent' || task.taskType === 'remote_agent';
  const id = isAgent ? (task.toolUseId || task.taskId) : task.taskId;
  if (isAgent && task.toolUseId) return { kind: 'subagent', id };
  return { kind: 'background', id };
}

// 耗时来源优先级：running 工具的实时 tool_progress（最高优先，秒级整数）→ 已完成消息 durationMs 累加 →
// 消息 createdAt 时间戳首尾差（兜底，无 usage 时）。三者皆无 → null（显示「—」）。
export function computeElapsedSeconds(
  messages: RenderableMessage[],
  toolProgress: Record<string, number>,
): number | null {
  const liveSeconds = messages
    .map((m) => (m.toolUseId ? toolProgress[m.toolUseId] : undefined))
    .filter((s): s is number => typeof s === 'number');
  if (liveSeconds.length > 0) return Math.max(...liveSeconds);

  const durationMs = messages.reduce((sum, m) => sum + (m.durationMs ?? 0), 0);
  if (durationMs > 0) return durationMs / 1000;

  const timestamps = messages
    .map((m) => new Date(m.createdAt).getTime())
    .filter((t) => Number.isFinite(t));
  if (timestamps.length >= 2) {
    return (Math.max(...timestamps) - Math.min(...timestamps)) / 1000;
  }
  return null;
}

export function currentTurnMessages(allMessages: RenderableMessage[], turnStartIndex: number): RenderableMessage[] {
  return allMessages.slice(turnStartIndex);
}

export function isInCurrentTurn(message: RenderableMessage, allMessages: RenderableMessage[], turnStartIndex: number): boolean {
  return currentTurnMessages(allMessages, turnStartIndex).some((m) => m.id === message.id);
}

export interface CurrentTurnFilterOptions {
  sending: boolean;
  hideText: boolean;
  hideThinking: boolean;
  turnStartIndex: number;
  allMessages: RenderableMessage[];
}

// 发送中且对应流式非空时，隐藏本回合已落库的 text/thinking，避免与流式块重复显示。
// 非 in-turn 消息不动；fold 内 thinking 被过滤后重算 stats（保证 running/计数准确）。
export function filterCurrentTurnItems(items: RenderItem[], opts: CurrentTurnFilterOptions): RenderItem[] {
  if (!opts.sending || (!opts.hideText && !opts.hideThinking)) return items;

  const filtered: RenderItem[] = [];
  for (const item of items) {
    if (item.type === 'message') {
      if (opts.hideText && isInCurrentTurn(item.message, opts.allMessages, opts.turnStartIndex)) continue;
      filtered.push(item);
      continue;
    }

    const messages = item.messages.filter((m) => {
      if (!isInCurrentTurn(m, opts.allMessages, opts.turnStartIndex)) return true;
      if (opts.hideThinking && m.eventType === 'thinking') return false;
      // 流式正文非空时隐藏本回合已落库正文（含并入 fold 的短过程叙事文本），避免与流式块重复。
      if (opts.hideText && m.role === 'assistant' && m.eventType === 'message') return false;
      return true;
    });
    if (messages.length > 0) {
      filtered.push({ ...item, messages, stats: computeStats(messages) });
    }
  }
  return filtered;
}

export interface SubAgentGroup {
  parentAgentId: string;
  title: string;
  items: RenderItem[];
  durationText: string;
  /** 组内最早消息 createdAt（ms），客户端实时计时基准。后台启动型以 live 卡 startedAt 真实覆写。 */
  startMs: number | null;
  /** 冻结耗时（秒）：已完成组 = 父 Task 工具 tool_result.createdAt − startMs（真实完成跨度）；
   *  未完成组 = computeElapsedSeconds 兜底（实时 tool_progress / durationMs / 首尾差）。 */
  frozenSeconds: number | null;
  /** 该子 Agent 是否已完成：父 Task 工具的 tool_result（toolUseId === parentAgentId）已到达。 */
  completed: boolean;
  running: boolean;
  /** A4（2026-12-05）：后台子 Agent 权威终态（'completed'|'stopped'|'failed'）——持久化
   *  system:task_notification / live 终态卡优先；非后台启动型或尚无终态为 null。 */
  terminalStatus: 'completed' | 'stopped' | 'failed' | null;
  /** B5（2026-12-10，边界 3A）：是否归属历史（旧回合已结束）——true 归入「历史任务（N）」折叠抽屉；
   *  运行中组恒 false；无任何消息的预建组取 live 卡 archived 标记。 */
  isHistorical: boolean;
}

export interface SubAgentGroupOptions {
  /** 子 Agent 当前回合边界（= computeSubAgentTurnBoundary 结果；最后一条真实 user 消息的下一索引）。
   *  仅用于历史分区与前台非异步组「是否当前回合」判定，不再用于裁切聚合范围（B5 全量扫描）。 */
  turnStartIndex: number;
  sending: boolean;
  hideText: boolean;
  hideThinking: boolean;
  toolProgress: Record<string, number>;
  /** 主流程 tool_use → title 映射（子 agent 分组标题来源）。 */
  titleByToolUseId: Map<string, string>;
  /** Bug2：子 agent 实时思考快照（agentId → 文本）。子 agent 第一条消息要等它思考完一整轮才到达，
   * 此前 parentAgentId 消息为空、组不存在，思考中的 ThinkingBlock 无处挂载（Tab 空白）。用此快照预建组，
   * 让思考从第一秒起可见；落库消息到达后自然并入同一组。 */
  liveThinkingByAgent?: Record<string, string>;
  /** A1（D05-F1）：子 agent 实时正文快照（agentId → 文本）。与 liveThinkingByAgent 同法——仅有
   *  live 正文、尚无落库消息的子 agent 也预建组，正文从第一秒起可见。 */
  liveTextByAgent?: Record<string, string>;
  /** A4（2026-12-05）：live 后台任务卡（会话分桶后台任务列表）——后台启动型判定与真实
   * running/终态来源之一（toolUseId 关联）。缺省按无 live 处理（纯冷加载面）。
   * B5：补齐 taskType（预建空组类型判定）、finishedAt（终态兜底耗时）、description/subagentType
   * （预建组标题）、archived（空预建组历史分区）、progressDescription/prompt/summary（面板兜底展示）。 */
  liveBackgroundTasks?: Array<{
    taskId: string;
    toolUseId?: string;
    status?: string;
    startedAt?: number;
    finishedAt?: number;
    taskType?: string;
    description?: string;
    subagentType?: string;
    archived?: boolean;
    progressDescription?: string;
    prompt?: string;
    summary?: string;
    usage?: { durationMs?: number };
  }>;
  /** R3-P2-05（2026-12-11）：客户端时钟相对服务端时钟的偏移毫秒（sessionStore.activeTurnClockOffset）。
   *  liveBg.finishedAt 是客户端时钟、回合边界消息 createdAt 是服务端时钟（DB 冷加载秒级截断），
   *  liveTerminalInCurrentTurn 豁免比较前先对齐钟域（finishedAt + clockOffsetMs）。缺省 0（等价现状）。 */
  clockOffsetMs?: number;
}

/**
 * B5（2026-12-10，边界 3A）：计算子 Agent 当前回合边界——倒序找最后一条「非 user:steer 的 user
 * 消息」并返回其下一索引；无 user 消息返回 `0`（此时全部组 isHistorical=false，与旧单元测试兼容）。
 * 纯函数、仅依赖消息数组本身——在线发消息、switchSession 与冷重启分区结果 100% 一致。
 */
export function computeSubAgentTurnBoundary(
  allMessages: ReadonlyArray<{ role: string; processKind?: string | null }>,
): number {
  for (let i = allMessages.length - 1; i >= 0; i -= 1) {
    const m = allMessages[i];
    if (m.role === 'user' && m.processKind !== 'user:steer') return i + 1;
  }
  return 0;
}

export function buildTitleByToolUseId(allMessages: Message[]): Map<string, string> {
  const titleByToolUseId = new Map<string, string>();
  for (const m of allMessages) {
    if (m.eventType === 'tool_use' && m.toolUseId && m.title) {
      titleByToolUseId.set(m.toolUseId, m.title);
    }
  }
  return titleByToolUseId;
}

// B5（2026-12-10）：从索引 0 全量聚合子 agent 消息成组（保留全部 DB 历史，当前回合 vs 历史由
// isHistorical 分区、由面板折叠抽屉承载显示），不再按 turnStartIndex 裁切聚合范围。
// 每组复用主流程分组规则；发送中按 hideText/hideThinking 过滤本回合已落库内容。
// 问题 4（彻底修复）：每组「是否完成 + 真实完成时刻」由其父 Task 工具的 tool_result 决定
// （toolUseId === parentAgentId），而非主回合结束。冻结耗时 = 完成 tool_result.createdAt − startMs。
export function aggregateSubAgentGroups(allMessages: Message[], opts: SubAgentGroupOptions): SubAgentGroup[] {
  const map = new Map<string, Message[]>();
  const order: string[] = [];
  const firstChildIdxById = new Map<string, number>();
  const lastChildIdxById = new Map<string, number>();
  // 全量扫描（索引 0 起）：保留 DB 历史。B5：跳过 system:task_notification 持久化记录（B1 侧通道
  // 可能带 parentAgentId），绝不把终态通知混入子消息体、绝不干扰 startMs（首条消息时间）。
  for (let i = 0; i < allMessages.length; i += 1) {
    const m = allMessages[i];
    if (m.processKind === TASK_NOTIFICATION_PROCESS_KIND) continue;
    if (!m.parentAgentId) continue;
    if (!map.has(m.parentAgentId)) {
      map.set(m.parentAgentId, []);
      order.push(m.parentAgentId);
      firstChildIdxById.set(m.parentAgentId, i);
    }
    map.get(m.parentAgentId)!.push(m);
    lastChildIdxById.set(m.parentAgentId, i);
  }

  // Bug2：为「已有实时思考但尚无落库消息」的子 agent 预建组。子 agent 第一条 message 要等它思考完一整轮
  // 才到达，在此之前组不存在，思考中的 ThinkingBlock 无处挂载 → Tab 空白。用实时思考快照补建空组，
  // 让思考从第一秒起可见；后续落库消息到达后并入同一组（key 相同）。
  if (opts.liveThinkingByAgent) {
    for (const id of Object.keys(opts.liveThinkingByAgent)) {
      if (!map.has(id)) {
        map.set(id, []);
        order.push(id);
      }
    }
  }
  // A1（D05-F1）：仅有实时正文、尚无落库消息的子 agent 同样预建组（与 thinking 同法）。
  if (opts.liveTextByAgent) {
    for (const id of Object.keys(opts.liveTextByAgent)) {
      if (!map.has(id)) {
        map.set(id, []);
        order.push(id);
      }
    }
  }
  // B5（F-P2-01#3）：对所有带 toolUseId 的 local_agent / remote_agent live 卡预建空组——含
  // 「T0 启动、首条子消息到达前即停止/失败」的终态卡，使其在 § 子Agent 立即可见（不因无消息从两区消失）。
  for (const t of opts.liveBackgroundTasks ?? []) {
    if ((t.taskType === 'local_agent' || t.taskType === 'remote_agent') && t.toolUseId && !map.has(t.toolUseId)) {
      map.set(t.toolUseId, []);
      order.push(t.toolUseId);
    }
  }

  const subAgentIds = new Set(order);
  // 父 Task 工具 tool_use 索引（组内消息为空时判定「同步完成结果是否晚于派发」的锚）。
  const parentToolUseIdxById = new Map<string, number>();
  // 同步完成 tool_result 候选（带索引，稍后按「晚于首条子消息 / 晚于派发」守卫裁决）。
  const syncResultCandidatesById = new Map<string, number[]>();
  // 异步启动回执索引（10ms 回执，不算完成）。
  const asyncLaunchIdxById = new Map<string, number>();
  const notifByToolUseId = new Map<string, TaskNotificationPayload>();
  const notifIdxById = new Map<string, number>();
  for (let i = 0; i < allMessages.length; i += 1) {
    const m = allMessages[i];
    // B5：持久化终态通知单独索引（冷加载/刷新后 live 卡缺席时唯一权威终态来源）。
    if (m.processKind === TASK_NOTIFICATION_PROCESS_KIND) {
      try {
        const parsed = JSON.parse(m.content) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && (parsed as { version?: unknown }).version === 1) {
          const p = parsed as TaskNotificationPayload;
          if (p.toolUseId && subAgentIds.has(p.toolUseId)) {
            notifByToolUseId.set(p.toolUseId, p);
            notifIdxById.set(p.toolUseId, i);
          }
        }
      } catch {
        // 非 JSON 脏历史：按无关联处理（不抛错，与 parseTaskNotificationMessage 降级口径一致）。
      }
      continue;
    }
    if (m.eventType === 'tool_use' && m.toolUseId && subAgentIds.has(m.toolUseId) && !parentToolUseIdxById.has(m.toolUseId)) {
      parentToolUseIdxById.set(m.toolUseId, i);
    }
    if (m.eventType === 'tool_result' && m.toolUseId && subAgentIds.has(m.toolUseId)) {
      if (isAsyncAgentLaunchResult(m.content)) {
        if (!asyncLaunchIdxById.has(m.toolUseId)) asyncLaunchIdxById.set(m.toolUseId, i);
      } else {
        const list = syncResultCandidatesById.get(m.toolUseId) ?? [];
        list.push(i);
        syncResultCandidatesById.set(m.toolUseId, list);
      }
    }
  }
  // 非异步 tool_result 完成判定索引守卫（保 tdd-subagent-verify.ts:283-295）：同步完成结果必须晚于
  // 该组首条子消息（有子消息时），或（无子消息时）晚于父 tool_use 派发——历史 turn 中早于首条子消息的
  // 同名旧 tool_result 绝不误标当前组完成。
  const completionMsByAgent = new Map<string, number>();
  const syncCompletedIdxById = new Map<string, number>();
  for (const [id, indices] of syncResultCandidatesById) {
    const firstChildIdx = firstChildIdxById.get(id);
    const parentToolUseIdx = parentToolUseIdxById.get(id) ?? -1;
    for (const i of indices) {
      const ok = firstChildIdx !== undefined
        ? i >= firstChildIdx
        : (parentToolUseIdx >= 0 && i > parentToolUseIdx);
      if (!ok) continue;
      const ms = new Date(allMessages[i].createdAt).getTime();
      if (Number.isFinite(ms)) {
        completionMsByAgent.set(id, ms);
        syncCompletedIdxById.set(id, i);
      }
    }
  }

  // ── A4（2026-12-05，A4-07/M-A4-2）：后台子 Agent 权威终态索引 ──────────────
  const liveBgByToolUseId = new Map<string, NonNullable<SubAgentGroupOptions['liveBackgroundTasks']>[number]>();
  for (const t of opts.liveBackgroundTasks ?? []) {
    if (t.toolUseId) liveBgByToolUseId.set(t.toolUseId, t);
  }

  // B5（边界 3A）：当前回合边界（最后一条真实 user 消息之后）——历史分区与前台非异步组当前回合判定。
  const boundary = Math.max(0, opts.turnStartIndex);

  return order.map((id) => {
    const msgs = map.get(id)!;
    const rawItems = groupMessagesForRender(msgs);
    const items = filterCurrentTurnItems(rawItems, {
      sending: opts.sending,
      hideText: opts.hideText,
      hideThinking: opts.hideThinking,
      turnStartIndex: opts.turnStartIndex,
      allMessages,
    });
    const liveBg = liveBgByToolUseId.get(id);
    const notif = notifByToolUseId.get(id);
    // B5（IR2-P1-03）：计时起点——组内最早消息 createdAt；若关联 live 卡有有效 startedAt，
    // 以真实启动时刻覆写（消除首消息延迟 15s 偏差与首消息前显示 ⏱— 的缺陷）。
    let startMs = (() => {
      const ts = msgs
        .map((m) => new Date(m.createdAt).getTime())
        .filter((t) => Number.isFinite(t));
      return ts.length ? Math.min(...ts) : null;
    })();
    if (liveBg && typeof liveBg.startedAt === 'number' && liveBg.startedAt > 0) {
      startMs = liveBg.startedAt;
    }
    const completionMs = completionMsByAgent.get(id) ?? null;
    let completed = completionMs !== null;
    const frozenSeconds =
      completed && startMs !== null && completionMs !== null
        ? Math.max(0, (completionMs - startMs) / 1000)
        : computeElapsedSeconds(msgs, opts.toolProgress);
    let terminalStatus: 'completed' | 'stopped' | 'failed' | null = null;
    let running = opts.sending && !completed;
    let frozen = frozenSeconds;
    const isAsyncLaunch = Boolean(liveBg) || Boolean(notif) || asyncLaunchIdxById.has(id);
    // B5（F-P1-01 防僵尸复活）：前台非异步组的「当前回合」判定——组内最后活动索引在当前回合边界
    // 之后，或仍有实时流（思考/正文）。历史回合被中断的前台同步子 Agent（无父 tool_result）在
    // 新回合 sending=true 时绝不僵尸复活。
    const lastActivityIndex = Math.max(
      lastChildIdxById.get(id) ?? -1,
      parentToolUseIdxById.get(id) ?? -1,
      syncCompletedIdxById.get(id) ?? -1,
      asyncLaunchIdxById.get(id) ?? -1,
      notifIdxById.get(id) ?? -1,
    );
    const hasLiveStream = Boolean(opts.liveThinkingByAgent?.[id] || opts.liveTextByAgent?.[id]);
    const inCurrentTurn = lastActivityIndex >= boundary || hasLiveStream;
    if (isAsyncLaunch) {
      const liveRunning = liveBg && !liveBg.status;
      if (notif) {
        running = false;
        terminalStatus = notif.status;
        completed = notif.status === 'completed';
        // B5（F-P2-02）：终态冻结复用 resolveTaskDurationMs（正值优先 + 显式 0 兜底）。
        const resolvedMs =
          typeof notif.durationMs === 'number' && notif.durationMs > 0
            ? notif.durationMs
            : (resolveTaskDurationMs(liveBg?.usage?.durationMs, liveBg?.startedAt, liveBg?.finishedAt)
                ?? (notif.durationMs === 0 ? 0 : null));
        if (resolvedMs != null) frozen = resolvedMs / 1000;
      } else if (liveRunning) {
        running = true;
        completed = false;
        terminalStatus = null;
        frozen = null;
      } else if (liveBg && liveBg.status) {
        running = false;
        terminalStatus = liveBg.status as 'completed' | 'stopped' | 'failed';
        completed = terminalStatus === 'completed';
        const resolvedMs = resolveTaskDurationMs(liveBg.usage?.durationMs, liveBg.startedAt, liveBg.finishedAt);
        if (resolvedMs != null) frozen = resolvedMs / 1000;
      } else {
        running = false;
        completed = false;
        terminalStatus = null;
      }
    } else {
      // 非异步前台组：仅当前回合内且主回合发送中才运行（历史中断组保持非运行）。
      running = opts.sending && !completed && inCurrentTurn;
    }
    // B5（边界 3A）：历史分区——运行中恒 false；有活动索引时按「最后活动是否早于当前回合边界」；
    // 无任何消息的预建组取 live 卡 archived 标记。
    // R1-F-01：仅在消息索引判 historical 的分支上叠加「关联 live 卡已终态且结束时刻不早于当前
    // 回合边界」豁免——覆盖 forwardTransient 先于 persistTaskNotification 的窗口（通知行未到）。
    // running 分支恒 false、空预建组 archived 标记两分支语义保持不变（F-P1-01 防复活守卫不放松）。
    const boundaryMs =
      boundary > 0 && boundary <= allMessages.length
        ? new Date(allMessages[boundary - 1].createdAt).getTime()
        : null;
    // R3-P2-05（2026-12-11）：豁免收窄为「尚无持久化通知（notif 已落地则以消息索引分区为权威）、
    // live 卡已终态且未归档（archived 的组由下方 archived 分支接管）」，且 liveBg.finishedAt 为
    // 客户端时钟、boundaryMs 为服务端时钟——先按 clockOffsetMs 对齐钟域再比较（R1-F-01 目标
    // 窗口内客户端时钟偏慢不再误判失效；同机 SQLite 整秒截断不再误拉回当前区）。
    // boundary 越界守卫（> 0 且 <= 消息总数）：越界时 boundaryMs=null，豁免恒 false 不抛 TypeError。
    // running 分支恒 false、空预建组 archived 标记两分支语义保持不变（F-P1-01 防复活守卫不放松）。
    const liveTerminalInCurrentTurn = Boolean(
      !notif &&
        liveBg?.status &&
        liveBg.archived !== true &&
        liveBg.finishedAt != null &&
        boundaryMs != null &&
        liveBg.finishedAt + (opts.clockOffsetMs ?? 0) >= boundaryMs,
    );
    const isHistorical = running
      ? false
      : lastActivityIndex >= 0
        ? boundary > 0 && lastActivityIndex < boundary && !liveTerminalInCurrentTurn
        : Boolean(liveBg?.archived === true);
    return {
      parentAgentId: id,
      title: opts.titleByToolUseId.get(id) || liveBg?.description?.trim() || '子Agent',
      items,
      durationText: formatDuration(frozen),
      startMs,
      frozenSeconds: frozen,
      completed,
      running,
      terminalStatus,
      isHistorical,
    };
  });
}
