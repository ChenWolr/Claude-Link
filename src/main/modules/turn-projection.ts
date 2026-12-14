// turn-projection.ts
// 主进程回合流式投影缓存（SA-1，计划 2026-10-21「回合投影 + 标题质量」）：纯内存、无 I/O。
//
// 定位：主进程侧的「当前回合进行态」单一事实源——三路流式累加器（text / thinking /
// tool 入参 JSON）+ 瞬态（api_retry / stalled / backgroundTasks）+ 回合起止权威时钟。
// 消费方：标题质量（SA-4+）等只读快照查询；renderer 的实时流式预览仍走既有 CHAT_EVENT
// 事件流，本模块不替代、不改变任何既有事件转发/落库行为（旁路只读投影）。
//
// 事件入口单点收口：sdk-backend 的 forwardEvent / forwardTransient 在推送主窗口之后追加
// noteTurnEvent（try 包裹，投影异常不得阻塞转发链）。回合起止由发射点显式驱动：
// CHAT_SEND / popExecute 成功 spawn 后 noteTurnStarted（并伴生 turn_started 事件）；
// result / killProcess 合成 aborted / runQuery catch 的 error 三终态出口调 noteTurnEnded
//（并伴生 turn_ended 事件，durationMs 以本模块 startedAt 为主进程权威起点）。
//
// 生命周期与代际：generation 复用 sdk-backend 的 query 代际（SessionEntry.queryInstance）。
// 同 generation 重复 noteTurnStarted 幂等（不重置已累积内容）；新 generation 覆盖旧投影
//（旧回合迟到快照不得污染新回合）。终态后投影保留 60000ms 供迟到快照查询，期满清除；
// 会话删除（markSessionDeleted）立即清。

import type { CliEvent, CliStreamEvent, InterruptedThinkingBridgeView } from '../../shared/types/cli';
import type { StallInfo } from '../../shared/stall-watchdog';

/** 终态后投影保留窗（ms）：供迟到 getSnapshot 查询，期满清除。 */
const TERMINAL_RETENTION_MS = 60000;
/** 正文/思考累加器上限（字符数）：超限截断并置 truncated 标志，不影响 message 全量落库。 */
const STREAM_TEXT_LIMIT = 2 * 1024 * 1024;
/** 单个 tool 入参累加值上限（字符数）：超限截断并置 truncated 标志。 */
const STREAM_TOOL_VALUE_LIMIT = 512 * 1024;

/** 回合阶段：由最近一条流事件推导（text→generating / thinking→thinking / tool 入参→tool）。 */
export type TurnPhase = 'thinking' | 'tool' | 'generating';

/** 最近一次 system/api_retry 瞬态载荷快照（CliSystemInfoEvent subtype==='api_retry' 的有效子集）。 */
export interface TurnApiRetryTransient {
  /** 主进程记录时刻。 */
  observedAt: number;
  retryCount?: number;
  retryLimit?: number;
  nextRetryAt?: number;
  retryDelayMs?: number;
  error?: string;
  errorStatus?: number | null;
  sdkAttempt?: number;
  sdkMaxRetries?: number;
}

/** 后台任务（system task_*）记录：started 建档，progress/notification 刷新 lastProgress。
 *  P8：补齐 taskId/toolUseId/description/taskType/subagentType 可选元数据与终态 status，
 *  供右侧面板子 Agent 反查（toolUseId===parentAgentId → taskId）与终态渲染（绝不冒传）。
 *  B1（2026-12-10）：增补 progressDescription / finishedAt / usage / summary / outputFile
 *  五可选字段（终态卡快照完整性与进度文案隔离主标题）。 */
export interface TurnBackgroundTask {
  /** 任务 ID（快照合并镜像时回填；进行中投影主键即本字段）。 */
  taskId?: string;
  startedAtServer: number;
  lastProgress?: unknown;
  /** 父工具调用 ID（子 Agent 反查键；映射铁律：绝非 taskId）。 */
  toolUseId?: string;
  description?: string;
  taskType?: string;
  subagentType?: string;
  /** 终态（task_notification 写入；null/缺省 = 运行中）。 */
  status?: 'completed' | 'failed' | 'stopped';
  /** B1：task_progress 的临时步骤文案（独立于主标题 description，绝不复写主标题）。 */
  progressDescription?: string;
  /** B1：终态到达时刻（主进程 Date.now()；60s 保留窗 TTL 起点）。 */
  finishedAt?: number;
  /** B1：终态 usage 快照（真实耗时/工具数/token 数）。 */
  usage?: { totalTokens?: number; toolUses?: number; durationMs?: number };
  /** B1：终态摘要（CLI task_notification.summary）。 */
  summary?: string;
  /** B1：输出文件路径（终态后「查看输出」按钮数据源；空白串归一化为 undefined）。 */
  outputFile?: string;
}

/** 内部投影态（单例 Map 持有；对外只经 TurnProjectionSnapshot 快照暴露）。 */
interface TurnProjection {
  sessionId: string;
  /** 回合代际（= SessionEntry.queryInstance）：防旧回合迟到快照污染新回合。 */
  generation: number;
  /** 回合起点（主进程 Date.now()，权威值）。 */
  startedAt: number;
  phase: TurnPhase;
  streamText: string;
  streamThinking: string;
  /** P6：主流程未闭合思考增量（thinking_delta 追加，闭合 message(assistant) 清零；中断时由
   *  sdk-backend captureInterruptedThinkingIfAny 消费落库——防双落库靠消费即清零幂等）。 */
  unflushedThinking: string;
  /** toolUseId → input_json_delta 累积。 */
  streamTool: Record<string, string>;
  truncatedText: boolean;
  truncatedThinking: boolean;
  truncatedTool: Record<string, boolean>;
  /** content_block 的命名空间键（`${parentToolUseId ?? ''}#${index}`）→ toolUseId 映射
   * （tool_use id 只在 content_block_start 上出现；主流程与各子 agent 的 index 空间彼此
   * 独立，R2（round-001）——注册/查询两侧同规则拼键，交错流下同 index 不再互相覆盖）。 */
  toolIndexKeys: Map<string, string>;
  apiRetry: TurnApiRetryTransient | null;
  /** 最近一次 stalled 瞬态（StallInfo 快照）。 */
  stalled: StallInfo | null;
  backgroundTasks: Record<string, TurnBackgroundTask>;
  endedAt: number | null;
  outcome: 'success' | 'error' | 'interrupted' | null;
}

/** 对外快照（getSnapshot 返回；serverNow 由查询时刻回填，供渲染端时钟偏移校正）。 */
export interface TurnProjectionSnapshot {
  sessionId: string;
  generation: number;
  startedAt: number;
  /** 查询时刻主进程时钟。 */
  serverNow: number;
  phase: TurnPhase;
  /** 三路累加器全文 + 存储长度（截断后长度=上限）。 */
  streamText: string;
  streamTextLength: number;
  truncatedText: boolean;
  streamThinking: string;
  streamThinkingLength: number;
  truncatedThinking: boolean;
  streamTool: Record<string, string>;
  truncatedTool: Record<string, boolean>;
  apiRetry: TurnApiRetryTransient | null;
  stalled: StallInfo | null;
  backgroundTasks: Record<string, TurnBackgroundTask>;
  endedAt: number | null;
  outcome: 'success' | 'error' | 'interrupted' | null;
  // P5：后台驻留态（background_residency_changed 与 getRuntimeSnapshot 驱动；无进行中投影时
  // 仍由驻留注册表承载，getSnapshot 兜底回含字段的快照）。
  backgroundResiding: boolean;
  backgroundableToolUseIds: string[];
  // R1-P1-05（round-001 B4 批）：驻留活跃后台任务 id 集——首源 residency?.activeTaskIds，
  // 无注册表记录时从非终态 backgroundTasks 派生。渲染层 applyBackgroundResidency 据此还原
  // 驻留任务数；此前快照不带该字段、渲染层传空 []，致 activeBackgroundTaskCount 归 0
  //（TurnTimer 后台指示消失、P4 队列误判无后台任务）。
  backgroundActiveTaskIds: string[];
  interruptedThinkingBridge: InterruptedThinkingBridgeView | null;
}

/** 进行中回合概览（仅未 ended 的投影）。 */
export interface TurnRunningEntry {
  sessionId: string;
  startedAt: number;
  generation: number;
  /** 概览捕获时刻主进程时钟（与快照 serverNow 同语义，供渲染端时钟偏移校正）。 */
  serverNow: number;
  // ── A3（2026-12-05 七项修复）：后台驻留/活跃任务信息（可选字段，向后兼容）──
  // 前台活跃条目附带后台任务面；纯后台驻留条目（无前台投影）以 startedAt:0 / generation:-1
  // 占位（渲染层 applyRunningOverview 据此不调 markRunning、只水合驻留任务列表）。
  backgroundResiding?: boolean;
  backgroundActiveTaskIds?: string[];
  backgroundableToolUseIds?: string[];
}

const projections = new Map<string, TurnProjection>();
/** 终态保留期 timer（防 60s 清理器泄漏：覆盖/立即清时先 cancel）。 */
const retentionTimers = new Map<string, ReturnType<typeof setTimeout>>();

// ── P5（五项增强 2026-12-01）：后台驻留态旁路注册表（主进程权威，渲染层快照驱动面）──
// 主进程 sdk-backend 在 task_started / task_notification / result 边沿写入（noteBackgroundResidency），
// getSnapshot 在无进行中投影时仍回含驻留字段的快照（TC16：双端从主进程运行时快照无偏差还原）。
interface BackgroundResidencyRecord {
  residing: boolean;
  activeTaskIds: string[];
  backgroundableToolUseIds: string[];
}
const backgroundResidency = new Map<string, BackgroundResidencyRecord>();
// 待桥接思考摘要（P6 消费；本点随快照字段先行定义存储面）。
const interruptedThinkingBridges = new Map<string, InterruptedThinkingBridgeView>();

// ── P8：活跃后台任务镜像注册表（sdk-backend task_started/task_notification 边沿写入）──
// background_waiting 超 60s 终态保留窗后投影已清，getSnapshot 仍经镜像还原完整
// taskId/toolUseId 元数据（刷新/重连零漂移、子 Agent 反查链不断裂）；终态清口防复活。
interface ActiveBackgroundTaskMirror {
  taskId: string;
  toolUseId?: string;
  description?: string;
  taskType?: string;
  subagentType?: string;
  startedAtServer: number;
}
const activeBackgroundTaskMirrors = new Map<string, Map<string, ActiveBackgroundTaskMirror>>();

// ── B1（2026-12-10 后台子任务交互重构）：终态后台任务短保留窗（F-P1-03）──
// 非内务 task_notification 在 noteTurnEvent 的 `!p` 早退之前无条件写入本表（60s TTL 从
// finishedAt 起算）。投影活条目 / 60s 终态保留窗过期 / 会话无投影三形态下，getSnapshot 仍
// 完整呈现终态（含 finishedAt/usage/summary/outputFile）——消除「55s 完成在 60s 回收时蒸发」
// 与 `!p` 死代码。clearSession 与 reset 均清理。
//
// `keepAlive` 裁决（与 P8-R3「收口后快照严格 null」既有契约的边界）：终态到达时刻「该会话
// 存在过回合投影」的条目标记 keepAlive=true，!p 分支可据它重建快照——判据为
// `p != null || sessionsWithTurnProjection.has(sessionId)`（R3-P1-01：投影 p 被 60s retention
// 回收后，经 noteTurnStarted 启动过的真实会话仍具 keepAlive——主回合结束超 60s 才完成的
// 后台任务不蒸发）；终态到达时从未 noteTurnStarted 的条目（纯后台收口/kill 合成终态，
// P8-R2/R3 形态）keepAlive=false，只用于丰富已存在的快照，绝不把已彻底收口的会话重新拉成
// 非 null。
const RECENT_TERMINAL_TTL_MS = 60000;
const recentTerminalBackgroundTasks = new Map<string, Map<string, { task: TurnBackgroundTask; keepAlive: boolean }>>();

// R3-P1-01（round-003）：曾建立过回合投影的会话集——noteTurnStarted 建投影时登记，
// clearSession / reset 收口同步清理；retentionTimers 到期回收 projections 条目时【绝不】
// 清理本集合（60s 投影回收 ≠ 会话从未有前台回合，keepAlive 判据依赖它跨越回收期存续）。
const sessionsWithTurnProjection = new Set<string>();

/** 惰性裁剪某会话过期的终态短保留项（读/写时调用；桶空删桶防泄漏）。 */
function pruneRecentTerminalBackgroundTasks(
  sessionId: string,
  now: number,
): Map<string, { task: TurnBackgroundTask; keepAlive: boolean }> | null {
  const bucket = recentTerminalBackgroundTasks.get(sessionId);
  if (!bucket) return null;
  for (const [taskId, item] of bucket) {
    const base = typeof item.task.finishedAt === 'number' && Number.isFinite(item.task.finishedAt)
      ? item.task.finishedAt
      : null;
    if (base == null || now - base > RECENT_TERMINAL_TTL_MS) bucket.delete(taskId);
  }
  if (bucket.size === 0) {
    recentTerminalBackgroundTasks.delete(sessionId);
    return null;
  }
  return bucket;
}

/** B1：终态后台任务写入/更新（task_notification 边沿；幂等覆盖，先裁剪过期项）。 */
function noteRecentTerminalBackgroundTask(
  sessionId: string,
  taskId: string,
  task: TurnBackgroundTask,
  keepAlive: boolean,
): void {
  const now = Date.now();
  pruneRecentTerminalBackgroundTasks(sessionId, now);
  let bucket = recentTerminalBackgroundTasks.get(sessionId);
  if (!bucket) {
    bucket = new Map();
    recentTerminalBackgroundTasks.set(sessionId, bucket);
  }
  const prev = bucket.get(taskId);
  bucket.set(taskId, { task, keepAlive: keepAlive || prev?.keepAlive === true });
}

/** P8：活跃后台任务镜像写入（task_started 边沿；幂等覆盖）。 */
export function noteActiveBackgroundTask(
  sessionId: string,
  taskId: string,
  meta: { toolUseId?: string; description?: string; taskType?: string; subagentType?: string },
): void {
  let m = activeBackgroundTaskMirrors.get(sessionId);
  if (!m) {
    m = new Map();
    activeBackgroundTaskMirrors.set(sessionId, m);
  }
  const prev = m.get(taskId);
  // B1（IR2-P1-04）：description 先 trim 判空——空串/纯空白绝不覆写已有非空标题；
  // startedAtServer 保留首次建档值（重复 started 不重置计时）。
  const nextDescription = meta.description?.trim();
  m.set(taskId, {
    taskId,
    toolUseId: meta.toolUseId ?? prev?.toolUseId,
    description: nextDescription || prev?.description,
    taskType: meta.taskType ?? prev?.taskType,
    subagentType: meta.subagentType ?? prev?.subagentType,
    startedAtServer: prev?.startedAtServer ?? Date.now(),
  });
}

/** P8：终态清口（task_notification 边沿 / settleOrphanedBackgroundTasks；单任务，防复活）。 */
export function clearActiveBackgroundTask(sessionId: string, taskId: string): void {
  activeBackgroundTaskMirrors.get(sessionId)?.delete(taskId);
  const m = activeBackgroundTaskMirrors.get(sessionId);
  if (m && m.size === 0) activeBackgroundTaskMirrors.delete(sessionId);
}

/** P8：镜像合并进快照 backgroundTasks（仅合并不存在/无 taskId 的键——投影活值优先）。
 *  B1：对已存在条目补全缺失元数据并校准 Math.min(existing.startedAtServer, meta.startedAtServer)
 *  ——乱序先到 progress 建档后，started 镜像仍能把首轮真实起点与元数据补齐。 */
function mergeActiveBackgroundTaskMirrors(
  backgroundTasks: Record<string, TurnBackgroundTask>,
  sessionId: string,
): void {
  const m = activeBackgroundTaskMirrors.get(sessionId);
  if (!m) return;
  for (const [taskId, meta] of m) {
    const existing = backgroundTasks[taskId];
    if (existing?.taskId != null) {
      // B1：补全缺失元数据（绝不覆写已有非空值），起点校准为两者最小值（首轮真实起点胜）。
      if (existing.toolUseId == null && meta.toolUseId != null) existing.toolUseId = meta.toolUseId;
      if (!existing.description?.trim() && meta.description?.trim()) existing.description = meta.description;
      if (existing.taskType == null && meta.taskType != null) existing.taskType = meta.taskType;
      if (existing.subagentType == null && meta.subagentType != null) existing.subagentType = meta.subagentType;
      if (meta.startedAtServer > 0) {
        existing.startedAtServer = Math.min(existing.startedAtServer, meta.startedAtServer);
      }
      continue;
    }
    backgroundTasks[taskId] = {
      taskId,
      startedAtServer: meta.startedAtServer,
      toolUseId: meta.toolUseId,
      description: meta.description,
      taskType: meta.taskType,
      subagentType: meta.subagentType,
    };
  }
}

/** B1：是否存在 keepAlive 终态条目（!p 分支据此决定是否重建快照）。 */
function hasKeepAliveRecentTerminal(sessionId: string): boolean {
  const bucket = pruneRecentTerminalBackgroundTasks(sessionId, Date.now());
  if (!bucket) return false;
  for (const item of bucket.values()) if (item.keepAlive) return true;
  return false;
}

/** B1：合并终态短保留窗（过期项先裁剪）。`overwriteRunning` 仅用于 !p 分支——该分支的
 *  无终态条目来自活跃镜像（task_started 建档、终态未清口），终态通知严格更新，可覆盖；
 *  p 分支的活跃条目（运行中投影）绝不被终态短保留窗提前标死。 */
function mergeRecentTerminalBackgroundTasks(
  backgroundTasks: Record<string, TurnBackgroundTask>,
  sessionId: string,
  overwriteRunning = false,
): void {
  const bucket = pruneRecentTerminalBackgroundTasks(sessionId, Date.now());
  if (!bucket) return;
  for (const [taskId, item] of bucket) {
    const existing = backgroundTasks[taskId];
    if (existing && existing.status == null && !overwriteRunning) continue;
    if (existing && existing.status != null) continue; // 投影活条目已带终态：以活值为准。
    backgroundTasks[taskId] = { ...item.task };
  }
}

/** P5：后台驻留态写入（sdk-backend 边沿调用；数组防御性拷贝，外部集合后续变化不串写）。 */
export function noteBackgroundResidency(
  sessionId: string,
  state: { residing: boolean; activeTaskIds: string[]; backgroundableToolUseIds: string[] },
): void {
  // R1-P3-03（round-001 B4 批，后半项）：三空键（非驻留 + 无活跃任务 + 无可转后台集合）直接
  // 回收注册表条目——原空 if 块既不清标记也不回收，空闲会话条目永久滞留使 getSnapshot 误判
  // 附着态面。全空记录与无记录对快照消费方取值等价（backgroundResiding=false、空集合），
  // 删除即最小语义不变收口。
  if (!state.residing && state.activeTaskIds.length === 0 && state.backgroundableToolUseIds.length === 0) {
    backgroundResidency.delete(sessionId);
    return;
  }
  backgroundResidency.set(sessionId, {
    residing: state.residing,
    activeTaskIds: [...state.activeTaskIds],
    backgroundableToolUseIds: [...state.backgroundableToolUseIds],
  });
}

/** P5：待桥接思考摘要写入/清除（P6 消费；本点定义存储与快照承载面）。 */
export function noteInterruptedThinkingBridge(sessionId: string, bridge: InterruptedThinkingBridgeView | null): void {
  if (bridge) interruptedThinkingBridges.set(sessionId, { ...bridge });
  else interruptedThinkingBridges.delete(sessionId);
}

/** P5：读待桥接思考摘要（P6 发送消费/胶囊恢复用）。 */
export function getInterruptedThinkingBridge(sessionId: string): InterruptedThinkingBridgeView | null {
  return interruptedThinkingBridges.get(sessionId) ?? null;
}

function clearRetentionTimer(sessionId: string): void {
  const timer = retentionTimers.get(sessionId);
  if (timer) {
    clearTimeout(timer);
    retentionTimers.delete(sessionId);
  }
}

/** 带上限追加：超限截断并置 truncated（截断后不再追加，标志粘滞）。 */
function appendCapped(current: string, chunk: string, limit: number): { text: string; truncated: boolean } {
  if (current.length >= limit) return { text: current, truncated: true };
  const next = current + chunk;
  if (next.length <= limit) return { text: next, truncated: false };
  return { text: next.slice(0, limit), truncated: true };
}

/**
 * P6：消费主流程未闭合思考增量（读并同步清零，防双落库）——sdk-backend 的
 * captureInterruptedThinkingIfAny 在中断出口调用；consumeUnflushedThinking 幂等
 *（首次返回累积值，其后返回空串），使多出口重复调用（finishKill 与 runQuery 出口
 * 竞态）绝不产生第二条 thinking:interrupted 记录。
 * generation 可选：与投影代际不匹配（旧回合迟到消费）时按无增量处理返回空串。
 */
export function consumeUnflushedThinking(sessionId: string, generation?: number): string {
  const p = projections.get(sessionId);
  if (!p) return '';
  if (typeof generation === 'number' && p.generation !== generation) return '';
  const value = p.unflushedThinking;
  p.unflushedThinking = '';
  return value;
}

/**
 * 回合起点登记。同 generation 幂等（重复调用不重置已累积内容，返回既有 startedAt）；
 * 新 generation 覆盖旧投影（连同旧保留 timer 一并作废）。返回本回合权威 startedAt。
 *
 * A2（review-round1 P3 纵深加固）：generation<0（调用方 getCurrentQueryInstance 取不到
 * queryInstance 时的兜底值，理论不可达——spawn 同步 set entry 已核实）时不登记投影，
 * 直接返回 null、不建 Map 项——防不可终态的 -1 代僵尸投影污染 getRunningOverview；
 * 调用方（CHAT_SEND / popExecute / resendUserText 三发射点）仍照常发射 turn_started
 * 事件，startedAt 以发射点 Date.now() 兜底，仅投影/快照侧无记录（emitTurnEnded 对
 * 无投影回合本就只按近似值补发或不发，语义自洽）。
 */
export function noteTurnStarted(sessionId: string, generation: number): number | null {
  // A2：-1 代兜底不建 Map 项（不触碰既有投影与保留 timer，见函数头注释）。
  if (generation < 0) return null;
  const existing = projections.get(sessionId);
  if (existing && existing.generation === generation) {
    // 同代际幂等：不重置已累积内容（含已 ended 态——终态后同代重调不复活投影）。
    return existing.startedAt;
  }
  clearRetentionTimer(sessionId);
  const startedAt = Date.now();
  projections.set(sessionId, {
    sessionId,
    generation,
    startedAt,
    // 首条流事件到达前的默认值；phase 仅在收到流事件后有意义。
    phase: 'generating',
    streamText: '',
    streamThinking: '',
    unflushedThinking: '',
    streamTool: {},
    truncatedText: false,
    truncatedThinking: false,
    truncatedTool: {},
    toolIndexKeys: new Map(),
    apiRetry: null,
    stalled: null,
    backgroundTasks: {},
    endedAt: null,
    outcome: null,
  });
  // R3-P1-01：登记「存在过回合投影」——keepAlive 判据跨 60s 投影回收期存续的依据
  //（-1 代兜底与同代际幂等早退不触达此处，语义一致：前者未建投影、后者早已登记）。
  sessionsWithTurnProjection.add(sessionId);
  return startedAt;
}

/** 流事件分流：三路累加 + phase 推导 + toolUseId 命名空间解析。 */
function noteStreamEvent(p: TurnProjection, event: CliStreamEvent): void {
  const se = event.event;
  if (!se) return;
  // content_block_start：登记/清退 index → toolUseId 映射（tool_use 的 id 只在此出现）。
  if (se.type === 'content_block_start') {
    const index = typeof se.index === 'number' ? se.index : null;
    if (index == null) return;
    // R2（round-001）：注册侧按 parentToolUseId 分命名空间——主流程与各子 agent 的 index
    // 空间彼此独立，并行子 agent / 主子交错流下同 index 注册不再互相覆盖（串桶根因）。
    // 键拼装规则与下方 input_json_delta 查询侧严格一致（同一 nsIndex 形态）。
    const nsIndex = `${event.parentToolUseId ?? ''}#${index}`;
    const block = se.content_block;
    if (block && block.type === 'tool_use') {
      const blockId = block.id;
      const key = typeof blockId === 'string' && blockId ? blockId : `#${index}`;
      p.toolIndexKeys.set(nsIndex, key);
    } else {
      // 非 tool_use 块占用该 index：清掉可能残留的旧映射，防串块。
      p.toolIndexKeys.delete(nsIndex);
    }
    return;
  }
  const delta = se.delta;
  if (!delta) return;
  switch (delta.type) {
    case 'text_delta': {
      if (delta.text) {
        const r = appendCapped(p.streamText, delta.text, STREAM_TEXT_LIMIT);
        p.streamText = r.text;
        p.truncatedText = p.truncatedText || r.truncated;
        p.phase = 'generating';
      }
      break;
    }
    case 'thinking_delta': {
      if (delta.thinking) {
        const r = appendCapped(p.streamThinking, delta.thinking, STREAM_TEXT_LIMIT);
        p.streamThinking = r.text;
        p.truncatedThinking = p.truncatedThinking || r.truncated;
        p.phase = 'thinking';
        // P6：仅主流程思考增量进 unflushedThinking（子 agent 增量带 parentToolUseId，
        // 归属子 agent 面板，绝不混入主流程半截思考）；受同一 STREAM_TEXT_LIMIT 上限约束
        //（appendCapped 返回的 r.text 即截断后值，两路累加器共享同一上限语义）。
        if (!event.parentToolUseId) {
          const u = appendCapped(p.unflushedThinking, delta.thinking, STREAM_TEXT_LIMIT);
          p.unflushedThinking = u.text;
        }
      }
      break;
    }
    case 'input_json_delta': {
      if (delta.partial_json) {
        const index = typeof se.index === 'number' ? se.index : null;
        // R2（round-001）：查询侧与 content_block_start 注册侧同规则拼装命名空间键
        //（`${parentToolUseId ?? ''}#${index}`）——解析 resolved 必须查注册侧写入的同一键。
        const nsIndex = index != null ? `${event.parentToolUseId ?? ''}#${index}` : null;
        const resolved = nsIndex != null ? p.toolIndexKeys.get(nsIndex) ?? `#${index}` : '#unknown';
        // 子 agent 工具入参（带 parentToolUseId）与主流程 index 空间可能重叠，独立命名空间防互踩。
        // 最终 streamTool 键形态不变：子 agent `sub:${parentToolUseId}:${resolved}`，主流程 `${resolved}`。
        const key = event.parentToolUseId ? `sub:${event.parentToolUseId}:${resolved}` : resolved;
        const r = appendCapped(p.streamTool[key] ?? '', delta.partial_json, STREAM_TOOL_VALUE_LIMIT);
        p.streamTool[key] = r.text;
        p.truncatedTool[key] = (p.truncatedTool[key] ?? false) || r.truncated;
        p.phase = 'tool';
      }
      break;
    }
    default:
      // signature_delta / citations_delta / compaction_content_delta：不入三路累加器（规格只收三种增量）。
      break;
  }
}

/** system 子类型分流：api_retry 瞬态 / task_* 后台任务 / 其余忽略。 */
function noteSystemEvent(p: TurnProjection, event: Extract<CliEvent, { type: 'system' }>): void {
  if (event.subtype === 'api_retry') {
    p.apiRetry = {
      observedAt: Date.now(),
      retryCount: event.retryCount,
      retryLimit: event.retryLimit,
      nextRetryAt: event.nextRetryAt,
      retryDelayMs: event.retryDelayMs,
      error: event.error,
      errorStatus: event.errorStatus ?? null,
      sdkAttempt: event.sdkAttempt,
      sdkMaxRetries: event.sdkMaxRetries,
    };
    return;
  }
  if (event.subtype === 'task_started' || event.subtype === 'task_progress' || event.subtype === 'task_notification') {
    if (!event.taskId) return;
    // P8：skipTranscript=true 为内务任务（面板不展示），全链不入投影（防脏卡）。
    if (event.skipTranscript === true) return;
    if (event.subtype === 'task_started') {
      // B1（IR2-P1-04）：description 先 trim 判空——空串/纯空白绝不覆写已有非空标题；
      // 重复 started 保留既有 startedAtServer（不重置计时，B1-11 跨轮保真基础）。
      const prev = p.backgroundTasks[event.taskId];
      const nextDesc = event.description?.trim();
      p.backgroundTasks[event.taskId] = {
        ...(prev ?? {}),
        taskId: event.taskId,
        startedAtServer: prev?.startedAtServer ?? Date.now(),
        toolUseId: event.toolUseId ?? prev?.toolUseId,
        description: nextDesc || prev?.description,
        taskType: event.taskType ?? prev?.taskType,
        subagentType: event.subagentType ?? prev?.subagentType,
      };
      return;
    }
    // progress / notification：刷新 lastProgress（started 缺失时防御性建档——迟到 progress 不丢）。
    // B1（IR2-P2-01 跨轮续跑）：建档先查活跃任务镜像继承 startedAtServer/元数据，绝不以
    // 当前时刻重建起点（第 2 轮仅收 task_progress 时仍保留第 1 轮真实启动时刻）。
    const mirror = activeBackgroundTaskMirrors.get(p.sessionId)?.get(event.taskId);
    const entry: TurnBackgroundTask = p.backgroundTasks[event.taskId] ?? {
      taskId: event.taskId,
      startedAtServer: mirror?.startedAtServer ?? Date.now(),
      ...(mirror?.toolUseId != null ? { toolUseId: mirror.toolUseId } : {}),
      ...(mirror?.description != null ? { description: mirror.description } : {}),
      ...(mirror?.taskType != null ? { taskType: mirror.taskType } : {}),
      ...(mirror?.subagentType != null ? { subagentType: mirror.subagentType } : {}),
    };
    entry.lastProgress = {
      at: Date.now(),
      subtype: event.subtype,
      status: event.status,
      summary: event.summary,
      lastToolName: event.lastToolName,
      usage: event.usage,
      toolUseId: event.toolUseId,
    };
    // P8：notification 迟到的元数据补齐 + 终态 status 写入（stopped/completed/failed）。
    if (event.toolUseId != null) entry.toolUseId = event.toolUseId;
    // B1（IR2-P1-04）：仅补缺、绝不以进度文案或空串覆写已有非空主标题。
    const eventDesc = event.description?.trim();
    if (eventDesc && !entry.description?.trim()) entry.description = eventDesc;
    // B1：progress 的临时步骤文案独立存 progressDescription（不参与主标题）。
    if (event.subtype === 'task_progress' && eventDesc) entry.progressDescription = eventDesc;
    if (event.taskType != null) entry.taskType = event.taskType;
    if (event.subagentType != null) entry.subagentType = event.subagentType;
    if (event.usage != null) entry.usage = { ...event.usage };
    if (event.subtype === 'task_notification') {
      if (event.status != null) entry.status = event.status;
      // B1：终态时刻/摘要/输出文件（outputFile 空白串归一化为 undefined，防无效按钮）。
      entry.finishedAt = entry.finishedAt ?? Date.now();
      if (event.summary != null) entry.summary = event.summary;
      const outputFile = event.outputFile?.trim();
      if (outputFile) entry.outputFile = outputFile;
    }
    p.backgroundTasks[event.taskId] = entry;
  }
  // 其余 system 子类型（init/informational/compacting/permission_* 等）不进投影。
}

/**
 * 唯一事件挂点（forwardEvent / forwardTransient 在推送后追加调用）。
 * 内部按 event.type 分流；终态事件（result/aborted/error）不在此处理——
 * 终态由发射点显式调 noteTurnEnded。无投影记录（未 noteTurnStarted 的回合）或
 * 已终态（迟到事件）一律忽略，保证终态快照稳定。
 */
export function noteTurnEvent(sessionId: string, event: CliEvent): void {
  const p = projections.get(sessionId);
  // B1（F-P1-03）：非内务 task_notification 无论投影活跃 / 60s 保留窗内 / 已为 null，一律
  // 写入终态短保留窗（60s TTL 自 finishedAt 起算）——必须置于 `!p` 早退之前，彻底消除
  // `!p` 缓存分支死代码与「55s 完成在 60s 回收时蒸发」。
  if (event.type === 'system' && event.subtype === 'task_notification'
    && event.taskId && event.skipTranscript !== true) {
    const liveMeta = p?.backgroundTasks[event.taskId];
    const mirror = activeBackgroundTaskMirrors.get(sessionId)?.get(event.taskId);
    const outputFile = event.outputFile?.trim() || undefined;
    const finishedAt = Date.now();
    // R3-P3-02（round-003）：主标题优先级与 noteSystemEvent「仅补缺锁初始标题」口径一致——
    // liveMeta（投影锁定的初始主标题）> mirror（started 建档元数据）> event.description
    //（终态通知自带文案，可能是迟到进度步骤而非主标题）；progressDescription 随行保留。
    const terminalTitle =
      liveMeta?.description?.trim() || mirror?.description?.trim() || event.description?.trim();
    noteRecentTerminalBackgroundTask(sessionId, event.taskId, {
      taskId: event.taskId,
      startedAtServer: liveMeta?.startedAtServer ?? mirror?.startedAtServer ?? finishedAt,
      ...(event.toolUseId ?? liveMeta?.toolUseId ?? mirror?.toolUseId
        ? { toolUseId: event.toolUseId ?? liveMeta?.toolUseId ?? mirror?.toolUseId } : {}),
      ...(terminalTitle ? { description: terminalTitle } : {}),
      ...(liveMeta?.progressDescription ? { progressDescription: liveMeta.progressDescription } : {}),
      ...(event.taskType ?? liveMeta?.taskType ?? mirror?.taskType
        ? { taskType: event.taskType ?? liveMeta?.taskType ?? mirror?.taskType } : {}),
      ...(event.subagentType ?? liveMeta?.subagentType ?? mirror?.subagentType
        ? { subagentType: event.subagentType ?? liveMeta?.subagentType ?? mirror?.subagentType } : {}),
      ...(event.status != null ? { status: event.status } : {}),
      ...(event.summary != null ? { summary: event.summary } : {}),
      ...(event.usage != null ? { usage: { ...event.usage } } : {}),
      ...(outputFile ? { outputFile } : {}),
      finishedAt,
    }, p != null || sessionsWithTurnProjection.has(sessionId));
  }
  if (!p) return;
  // B1（F-P1-03）：投影已终态（保留窗内）时仍放行 system:task_* —— 迟到终态同步收敛；
  // 其余事件（stream_event/message/stalled 等）依旧严格早退。
  if (p.endedAt != null) {
    if (event.type === 'system'
      && (event.subtype === 'task_started' || event.subtype === 'task_progress' || event.subtype === 'task_notification')) {
      noteSystemEvent(p, event);
    }
    return;
  }
  switch (event.type) {
    case 'stream_event':
      noteStreamEvent(p, event);
      break;
    case 'system':
      noteSystemEvent(p, event);
      break;
    case 'message': {
      // P6：主流程闭合 message(assistant) 含 thinking/redacted_thinking part 时清零
      // unflushedThinking——闭合思考已随消息落库，此后在正文/工具阶段被打断不再重复落半截
      // 思考（TC08 场景B）；子 agent 闭合（带 parentToolUseId）不清主流程。
      const msg = event as Extract<CliEvent, { type: 'message' }>;
      if (msg.role === 'assistant' && !msg.parentToolUseId) {
        const hasThinkingPart = msg.content.some(
          (part) => part.type === 'thinking' || part.type === 'redacted_thinking',
        );
        if (hasThinkingPart) p.unflushedThinking = '';
      }
      break;
    }
    case 'stalled':
      p.stalled = {
        sinceMs: event.sinceMs,
        gapMs: event.gapMs,
        lastKind: event.lastKind,
        pendingAgentId: event.pendingAgentId,
        zone: event.zone,
        stallCount: event.stallCount,
      };
      break;
    default:
      // message/result/aborted/error/tool_progress/api_retry_terminal 等不进投影
      //（message 全量已落库，投影只服务进行态；终态走 noteTurnEnded）。
      break;
  }
}

/** 投影快照（无进行中投影但存在后台驻留/待桥接摘要时仍返回含这些状态的快照，P5-TC16；
 *  两者皆无返回 null——终态 60s 保留期内仍可查，期满/清除后 null）。 */
export function getSnapshot(sessionId: string): TurnProjectionSnapshot | null {
  const p = projections.get(sessionId);
  if (!p) {
    // P5：无进行中投影——若存在后台驻留或待桥接摘要，仍回含这些状态的快照
    //（TC16：刷新/切回双端从主进程运行时快照无偏差还原驻留三态）。
    const residency = backgroundResidency.get(sessionId);
    const bridge = interruptedThinkingBridges.get(sessionId) ?? null;
    const backgroundTasks: Record<string, TurnBackgroundTask> = {};
    mergeActiveBackgroundTaskMirrors(backgroundTasks, sessionId);
    // 快照存在性判据保持既有语义（驻留/桥接/活跃镜像任一命中才返回快照）——终态短保留窗
    // 只「丰富」已存在的快照，绝不把已彻底收口（无驻留/无活跃/无投影）的会话重新拉成非 null
    //（既有契约：空等窗内 kill 收口后 getSnapshot 严格 null，tdd-task-subagent-stop P8-R3）。
    // 唯一例外：终态到达时会话存在过回合投影的条目（keepAlive；R3-P1-01：p 被 60s 回收后凭
    // sessionsWithTurnProjection 跨回收期仍判真）——那是「60s 投影回收后仍可查终态」的
    // F-P1-03 目标形态，可按其重建快照。
    const existedBefore = Boolean(residency?.residing || bridge || Object.keys(backgroundTasks).length > 0);
    const hasKeepAliveTerminal = hasKeepAliveRecentTerminal(sessionId);
    if (existedBefore || hasKeepAliveTerminal) {
      mergeRecentTerminalBackgroundTasks(backgroundTasks, sessionId, true);
    }
    if (existedBefore || hasKeepAliveTerminal) {
      return {
        sessionId,
        generation: -1,
        startedAt: 0,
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
        backgroundTasks,
        // R1-P1-05（round-001 B4 批）：附着态会话无前台回合在跑，endedAt 必须为真实时刻——
        // 严禁 null（null 会被渲染层 markRunning 误置前台运行态 → 僵尸黄灯常亮、计时从
        // 1970 起、永无 turn_ended）。outcome null 表示无前台回合结果可结算。
        endedAt: Date.now(),
        outcome: null,
        backgroundResiding: residency?.residing ?? false,
        // R2-BE-NOTE-02：驻留数组浅拷贝出快照——原样外泄内部数组引用，同进程调用方 mutate
        // 返回值（push/splice）会直接污染 backgroundResidency 注册表（幽灵任务残留）。
        // R1-P1-05① 契约钉（residency?.activeTaskIds 首源 + 非终态派生兜底两分支齐备）随形保留。
        backgroundableToolUseIds: residency ? [...residency.backgroundableToolUseIds] : [],
        backgroundActiveTaskIds: [...(residency?.activeTaskIds
          ?? Object.entries(backgroundTasks).filter(([, t]) => !t.status).map(([id]) => id))],
        interruptedThinkingBridge: bridge,
      };
    }
    return null;
  }
  const backgroundTasks: Record<string, TurnBackgroundTask> = {};
  for (const [taskId, task] of Object.entries(p.backgroundTasks)) {
    backgroundTasks[taskId] = { ...task };
  }
  mergeActiveBackgroundTaskMirrors(backgroundTasks, sessionId);
  // B1：终态短保留窗（60s TTL）合并进 p 分支（不覆盖活跃条目；p 已带终态时活值优先）。
  mergeRecentTerminalBackgroundTasks(backgroundTasks, sessionId);
  const residency = backgroundResidency.get(sessionId);
  return {
    sessionId: p.sessionId,
    generation: p.generation,
    startedAt: p.startedAt,
    serverNow: Date.now(),
    phase: p.phase,
    streamText: p.streamText,
    streamTextLength: p.streamText.length,
    truncatedText: p.truncatedText,
    streamThinking: p.streamThinking,
    streamThinkingLength: p.streamThinking.length,
    truncatedThinking: p.truncatedThinking,
    streamTool: { ...p.streamTool },
    truncatedTool: { ...p.truncatedTool },
    apiRetry: p.apiRetry ? { ...p.apiRetry } : null,
    stalled: p.stalled ? { ...p.stalled } : null,
    backgroundTasks,
    endedAt: p.endedAt,
    outcome: p.outcome,
    backgroundResiding: residency?.residing ?? false,
    // R2-BE-NOTE-02：驻留数组浅拷贝出快照（与 !p 合成分支同口径）——防同进程调用方 mutate
    // 返回值污染内部注册表。
    backgroundableToolUseIds: residency ? [...residency.backgroundableToolUseIds] : [],
    // R1-P1-05：驻留活跃任务 id 集——注册表记录优先，缺失时从非终态 backgroundTasks 派生
    //（与 !p 合成分支同源同式，渲染层驻留任务数双形态还原；浅拷贝同 NOTE-02）。
    backgroundActiveTaskIds: [...(residency?.activeTaskIds
      ?? Object.entries(backgroundTasks).filter(([, t]) => !t.status).map(([id]) => id))],
    interruptedThinkingBridge: interruptedThinkingBridges.get(sessionId) ?? null,
  };
}

/** 进行中回合概览（仅未 ended 的投影；供「哪些回合在跑」类查询）。 */
export function getRunningOverview(): TurnRunningEntry[] {
  // P1-G3（2026-10-24 网页运行态同步）：概览捕获时刻统一取一次主进程时钟——渲染端
  // applyRunningOverview 透传 markRunning 第三参即刷新 serverClockOffset，跨机计时
  // 校正不再依赖后续 turn_started/快照到达。
  const serverNow = Date.now();
  const running: TurnRunningEntry[] = [];
  // A3（2026-12-05 七项修复）：已在前台概览中的会话集合（合并驻留条目时去重）。
  const foregroundIds = new Set<string>();
  for (const p of projections.values()) {
    if (p.endedAt != null) continue;
    foregroundIds.add(p.sessionId);
    const entry: TurnRunningEntry = { sessionId: p.sessionId, startedAt: p.startedAt, generation: p.generation, serverNow };
    // 前台活跃条目附带后台任务信息（驻留注册表 / 活跃镜像双源）。
    const residency = backgroundResidency.get(p.sessionId);
    const mirror = activeBackgroundTaskMirrors.get(p.sessionId);
    const bgIds = residency?.activeTaskIds ?? (mirror ? [...mirror.keys()] : []);
    if (residency?.residing === true || bgIds.length > 0) {
      entry.backgroundResiding = residency?.residing === true;
      entry.backgroundActiveTaskIds = [...bgIds];
      entry.backgroundableToolUseIds = residency ? [...residency.backgroundableToolUseIds] : [];
    }
    running.push(entry);
  }
  // A3：合并「无前台投影但处于后台驻留 / 仍有活跃后台任务」的会话——网页端打开或客户端
  // 刷新后还原运行态与后台任务列表（A3-22）。纯后台条目 startedAt:0 / generation:-1 占位：
  // 渲染层 applyRunningOverview 对 startedAt<=0 || generation<0 的条目不调 markRunning
  //（不误亮黄灯），只消费 backgroundActiveTaskIds 水合后台任务条。
  for (const [sessionId, residency] of backgroundResidency) {
    if (foregroundIds.has(sessionId)) continue;
    const mirror = activeBackgroundTaskMirrors.get(sessionId);
    const bgIds = residency?.activeTaskIds ?? (mirror ? [...mirror.keys()] : []);
    if (residency?.residing !== true && bgIds.length === 0) continue;
    running.push({
      sessionId,
      startedAt: 0,
      generation: -1,
      serverNow,
      backgroundResiding: residency?.residing === true,
      backgroundActiveTaskIds: [...bgIds],
      backgroundableToolUseIds: residency ? [...residency.backgroundableToolUseIds] : [],
    });
  }
  return running;
}

/**
 * 回合终态登记：generation 不匹配（旧回合迟到终态）或已结算时 no-op（幂等）。
 * 登记后投影保留 TERMINAL_RETENTION_MS 供迟到快照查询，期满自动清除。
 */
export function noteTurnEnded(sessionId: string, generation: number, outcome: 'success' | 'error' | 'interrupted'): void {
  const p = projections.get(sessionId);
  if (!p || p.generation !== generation || p.endedAt != null) return;
  p.endedAt = Date.now();
  p.outcome = outcome;
  clearRetentionTimer(sessionId);
  const timer = setTimeout(() => {
    retentionTimers.delete(sessionId);
    // 到期仍可能是更新代际的投影吗？不会：noteTurnStarted 新代际必先 clearRetentionTimer，
    // 该回调只可能在未被覆盖时执行；防御性按引用比对再删。
    if (projections.get(sessionId) === p) projections.delete(sessionId);
    // R3-P1-01：此处【绝不】清理 sessionsWithTurnProjection——投影 60s 回收后，该会话后续
    // 才完成的后台任务终态仍需 keepAlive=true（60s 终态短保留窗不蒸发）。
  }, TERMINAL_RETENTION_MS);
  if (typeof timer.unref === 'function') timer.unref();
  retentionTimers.set(sessionId, timer);
}

/** 立即清（会话删除 markSessionDeleted 收口调用）。 */
export function clearSession(sessionId: string): void {
  clearRetentionTimer(sessionId);
  projections.delete(sessionId);
  // R3-P1-01：「存在过投影」登记随会话删除同步收口（会话都没了，终态短保留窗也不应复活）。
  sessionsWithTurnProjection.delete(sessionId);
  // P5：驻留态与待桥接摘要随会话删除收口（单一收口）。
  backgroundResidency.delete(sessionId);
  interruptedThinkingBridges.delete(sessionId);
  // P8：活跃后台任务镜像随会话删除收口（防跨会话复活）。
  activeBackgroundTaskMirrors.delete(sessionId);
  // B1：终态短保留窗随会话删除收口（防跨会话幽灵终态卡）。
  recentTerminalBackgroundTasks.delete(sessionId);
}

/** 测试注入用：清全部投影与保留 timer。 */
export function reset(): void {
  for (const timer of retentionTimers.values()) clearTimeout(timer);
  retentionTimers.clear();
  projections.clear();
  // R3-P1-01：「存在过投影」登记全量收口。
  sessionsWithTurnProjection.clear();
  backgroundResidency.clear();
  interruptedThinkingBridges.clear();
  activeBackgroundTaskMirrors.clear();
  recentTerminalBackgroundTasks.clear();
}
