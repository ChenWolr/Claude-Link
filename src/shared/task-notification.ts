// task-notification.ts
// A3（2026-12-05 七项修复）：后台任务终态通知的共享纯模块——主进程落库（sdk-backend
// persistTaskNotification）、渲染层触发头/工具行/右侧面板（A4）与导出长图同源共用。
//
// 纯函数模块：零 Electron / 零 Vue 依赖，Node 直测可行为验证（tdd-a3 卷 A3-08A）。
//
// 结构化载荷存 messages.content（JSON）的根因（D10）：RenderableMessage 导出长图不含
// rawEvent——终态字段必须落在 content 本体，冷加载/导出才有完整 taskId/status/耗时。
// 非 JSON 历史文本（异常形态）按 parseTaskNotificationMessage 优雅降级，绝不抛错。

/** 终态通知落库 processKind（messages 表分类键；渲染层分组/触发头识别键同源）。 */
export const TASK_NOTIFICATION_PROCESS_KIND = 'system:task_notification';

/** 结构化终态通知载荷（version=1 契约；多端解析锚点，改形状必须升 version）。 */
export interface TaskNotificationPayload {
  version: 1;
  taskId: string;
  /** 关联的工具调用 ID（主对话流工具行/子 Agent 卡片反查键）；无关联（orphan 兜底等）为 null。 */
  toolUseId: string | null;
  status: 'completed' | 'failed' | 'stopped';
  /** 任务标题（task description / 子 Agent 名；缺省回退 taskId）。 */
  title: string;
  /** 终态摘要（CLI task_notification.summary / orphan '会话已中止'）；可缺省。 */
  summary?: string;
  /** 真实耗时（task_notification.usage.duration_ms）；不可得为 null（绝不造数）。 */
  durationMs: number | null;
  /** 任务类别（local_bash / local_agent / remote_agent）；可缺省。 */
  taskType?: string;
  /** 子 Agent 类型（subagent_type）；可缺省。 */
  subagentType?: string;
}

/** 紧凑 JSON 序列化（messages.content 存储形态；键序稳定，便于冷加载 diff 对账）。 */
export function serializeTaskNotification(payload: TaskNotificationPayload): string {
  return JSON.stringify(payload);
}

/**
 * 从持久化消息解析终态载荷（实时事件与冷加载同源消费）。
 *  - content 为 version===1 JSON → 全字段还原；
 *  - 非 JSON（历史脏文本/异常形态）→ 优雅降级：taskId=消息 id、status=isError?'failed':'completed'、
 *    title=消息 title || content、durationMs=消息 durationMs（绝不抛错、绝不返回 null）。
 */
export function parseTaskNotificationMessage(msg: {
  id?: string;
  toolUseId?: string | null;
  title?: string | null;
  durationMs?: number | null;
  isError?: boolean;
  content?: string | null;
}): TaskNotificationPayload {
  const content = typeof msg.content === 'string' ? msg.content : '';
  if (content) {
    try {
      const parsed = JSON.parse(content) as unknown;
      if (
        parsed &&
        typeof parsed === 'object' &&
        !Array.isArray(parsed) &&
        (parsed as { version?: unknown }).version === 1
      ) {
        const p = parsed as TaskNotificationPayload;
        return {
          version: 1,
          taskId: typeof p.taskId === 'string' ? p.taskId : (msg.id ?? ''),
          toolUseId: p.toolUseId ?? msg.toolUseId ?? null,
          status: p.status === 'completed' || p.status === 'failed' || p.status === 'stopped' ? p.status : (msg.isError ? 'failed' : 'completed'),
          title: typeof p.title === 'string' && p.title ? p.title : (msg.title || content),
          ...(p.summary !== undefined ? { summary: p.summary } : {}),
          durationMs: typeof p.durationMs === 'number' && p.durationMs >= 0 ? p.durationMs : (typeof msg.durationMs === 'number' ? msg.durationMs : null),
          ...(p.taskType !== undefined ? { taskType: p.taskType } : {}),
          ...(p.subagentType !== undefined ? { subagentType: p.subagentType } : {}),
        };
      }
    } catch {
      // 非 JSON：走下方降级路径。
    }
  }
  return {
    version: 1,
    taskId: msg.id ?? '',
    toolUseId: msg.toolUseId ?? null,
    status: msg.isError ? 'failed' : 'completed',
    title: msg.title || content,
    durationMs: typeof msg.durationMs === 'number' && msg.durationMs >= 0 ? msg.durationMs : null,
  };
}

/** 终态中文文案（触发头「后台子任务「标题」已完成/已停止/已失败」与工具行共用）。 */
const TASK_STATUS_LABELS: Record<TaskNotificationPayload['status'], string> = {
  completed: '已完成',
  stopped: '已停止',
  failed: '已失败',
};

/**
 * 触发头文案（A4 渲染层消费；此处只产文案不产 DOM——紧凑低干扰形态由渲染层定）。
 * 无 title 时回退 taskId；耗时可得时附「（耗时 xx s）」。
 */
export function formatTaskNotificationHeadline(payload: TaskNotificationPayload): string {
  const title = payload.title || payload.taskId;
  const label = TASK_STATUS_LABELS[payload.status] ?? '已结束';
  const seconds = payload.durationMs != null && payload.durationMs > 0
    ? `（耗时 ${(payload.durationMs / 1000).toFixed(payload.durationMs % 1000 === 0 ? 0 : 1)} s）`
    : '';
  return `后台子任务「${title}」${label}${seconds}`;
}

/**
 * 识别底层异步启动回执（A4 防 10ms 假绿勾；A3 冷加载守卫共用）：
 *  - JSON 含 "isAsync":true 或 "status":"async_launched"；
 *  - 或正文含 Async agent launched / async_launched 字样。
 * 命中即表示「工具结果只是启动回执、子 Agent 仍在后台运行」——不得判为已完成。
 */
export function isAsyncAgentLaunchResult(content: string | null | undefined): boolean {
  if (typeof content !== 'string' || content.length === 0) return false;
  if (content.includes('async_launched')) return true;
  if (/async agent launched/i.test(content)) return true;
  try {
    const parsed = JSON.parse(content) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const p = parsed as Record<string, unknown>;
      if (p.isAsync === true) return true;
      if (p.status === 'async_launched') return true;
    }
  } catch {
    // 非 JSON：字面判定已覆盖。
  }
  return false;
}

/** 终态通知的渲染消费视图（taskOutcomes map 值；A4 ProcessGroup/ToolCallBlock 消费）。 */
export interface BackgroundTaskOutcome {
  taskId: string;
  status: TaskNotificationPayload['status'];
  title: string;
  summary?: string;
  durationMs: number | null;
  startedAt?: number;
}

/**
 * 聚合持久化 system:task_notification 消息为 toolUseId → 终态映射（A4 taskOutcomes 源）。
 *  - 仅消费 processKind === 'system:task_notification' 的消息，其余静默跳过；
 *  - 键取载荷 toolUseId，缺失（orphan 无关联）时回退 `task:<taskId>`，绝不丢条目；
 *  - 同 toolUseId 多条通知取后到者（最后终态胜）；
 *  - 解析失败/降级安全（parseTaskNotificationMessage 永不抛错）。
 */
export function buildBackgroundTaskOutcomeMap(
  messages: Array<{
    id?: string;
    processKind?: string | null;
    content?: string | null;
    toolUseId?: string | null;
    title?: string | null;
    durationMs?: number | null;
    isError?: boolean;
  }>,
): Record<string, BackgroundTaskOutcome> {
  const out: Record<string, BackgroundTaskOutcome> = {};
  for (const msg of messages) {
    if (msg?.processKind !== TASK_NOTIFICATION_PROCESS_KIND) continue;
    const payload = parseTaskNotificationMessage(msg);
    const key = payload.toolUseId || `task:${payload.taskId}`;
    out[key] = {
      taskId: payload.taskId,
      status: payload.status,
      title: payload.title,
      ...(payload.summary !== undefined ? { summary: payload.summary } : {}),
      durationMs: payload.durationMs,
    };
  }
  return out;
}

// ── B1（2026-12-10 后台子任务交互重构）：标题兜底与耗时裁决共享纯函数 ──────────────
// 单源复用面：sdk-backend（终态广播/落库标题、孤儿收口）、渲染层右侧面板与合并函数。
// 纯函数零依赖——Node 直测可行为验证（tdd-bg-subagent-backend-r2-verify B1-07/B1-08）。

/** 摘要兜底标题的最大字符数（超出截断并加 …，防长日志污染标题）。 */
const TITLE_SUMMARY_MAX_LEN = 80;

/**
 * 终态通知标题兜底裁决（IR2-P2-04 裁决 R1）：
 *   1. `description` 非空（trim 后）→ 原样采用；
 *   2. `fallbackDescription` 非空（活跃任务建档元数据）→ 采用；
 *   3. `allowSummaryFallback !== false` 且 `summary` 有首个非空行 → 取该行、折叠连续空白、
 *      超过 80 字符截断加 `…`；
 *   4. 全部不可得 → 回退 `taskId`（恒非空，绝不抛错）。
 * 孤儿收口场景 summary 为固定状态原因（如「会话已中止」），调用方传
 * `allowSummaryFallback: false` 拒绝把它当标题。
 */
export function resolveTaskNotificationTitle(opts: {
  description?: string | null;
  fallbackDescription?: string | null;
  summary?: string | null;
  taskId: string;
  allowSummaryFallback?: boolean;
}): string {
  const primary = opts.description?.trim();
  if (primary) return primary;
  const metaTitle = opts.fallbackDescription?.trim();
  if (metaTitle) return metaTitle;
  if (opts.allowSummaryFallback !== false && typeof opts.summary === 'string') {
    const firstLine = opts.summary
      .split(/\r?\n/)
      .map((line) => line.replace(/\s+/g, ' ').trim())
      .find((line) => line.length > 0);
    if (firstLine) {
      return firstLine.length > TITLE_SUMMARY_MAX_LEN
        ? `${firstLine.slice(0, TITLE_SUMMARY_MAX_LEN)}…`
        : firstLine;
    }
  }
  return opts.taskId;
}

/**
 * 终态耗时裁决（F-P2-02）：正值优先（`usageDurationMs > 0`）→ `finishedAt > startedAt > 0`
 * 时取差值 → 显式 `usageDurationMs === 0` 或有效起止时刻但无正差值 → `0`（不造负数）→
 * 其余（无任何可用信号）→ `null`（绝不造数）。
 * 单源复用于子 Agent 分组计时、右侧面板耗时文案与终态卡合并。
 */
export function resolveTaskDurationMs(
  usageDurationMs: number | null | undefined,
  startedAt: number | null | undefined,
  finishedAt: number | null | undefined,
): number | null {
  if (typeof usageDurationMs === 'number' && Number.isFinite(usageDurationMs) && usageDurationMs > 0) {
    return usageDurationMs;
  }
  const hasStart = typeof startedAt === 'number' && Number.isFinite(startedAt) && startedAt > 0;
  const hasFinish = typeof finishedAt === 'number' && Number.isFinite(finishedAt) && finishedAt > 0;
  if (hasStart && hasFinish) {
    return Math.max(0, finishedAt - startedAt);
  }
  if (usageDurationMs === 0) return 0;
  // R3-P2-01（2026-12-10 独立评审 round3）：删除原 `if (hasStart || hasFinish) return 0;`——
  // 起止仅缺单侧且无 usage 信号时严格返回 null（绝不造 0ms 覆写真实首尾差回退）。
  return null;
}

// ── B4（2026-12-10 主对话流去噪）：终态来源共享融合 ────────────────────────────
// 持久化 system:task_notification 与实时终态任务卡（含嵌套子 Agent 终态侧通道）单源合并，
// 供 MessageList.vue（主对话工具行）与右侧面板复用（IR2-P3-05 / IR2-P2-06 / F-P2-02 / F-P1-06）。

/** 实时任务卡终态输入（宽化 status 以直接兼容 session-store BackgroundTask['status']）。 */
export interface LiveBackgroundTaskOutcomeInput {
  taskId: string;
  toolUseId?: string;
  /** 显式标题（BackgroundTaskOutcome.title / 嵌套侧通道直给）；兜底链首选，缺省退 description。 */
  title?: string;
  description?: string;
  /** 宽化为 string 以直接兼容 session-store BackgroundTask['status']，内部收窄至三终态。 */
  status?: string;
  summary?: string;
  startedAt?: number;
  finishedAt?: number;
  /** 显式终态耗时（BackgroundTaskOutcome.durationMs / 嵌套侧通道直给）；优先级同 usage.durationMs。 */
  durationMs?: number | null;
  usage?: { durationMs?: number };
}

/**
 * 融合持久化通知与实时终态任务卡（持久化优先；持久化短暂滞后时以终态 live 卡立即收敛）。
 *  - 持久化通知优先：`buildBackgroundTaskOutcomeMap([...messages])` 命中的 toolUseId 不被 live 卡覆盖；
 *  - 仅收终态 live 卡（completed / stopped / failed），运行中（无 status）静默跳过；
 *  - 终态耗时统一经 `resolveTaskDurationMs` 裁决（usage.durationMs 正值优先 → finishedAt-startedAt
 *    兜底 → 显式 0 / 有效起止但无正差值 → 0 → 无信号 null，绝不造数，F-P2-02）；
 *  - `childOutcomes`（嵌套子 Agent 终态侧通道，键=toolUseId）与 live 卡同口径并入，且同样让位
 *    持久化通知（F-P1-06）。
 */
export function mergeBackgroundTaskOutcomes(
  messages: ReadonlyArray<{
    id?: string;
    processKind?: string | null;
    toolUseId?: string | null;
    title?: string | null;
    durationMs?: number | null;
    isError?: boolean;
    content?: string | null;
  }>,
  liveTasks?: ReadonlyArray<LiveBackgroundTaskOutcomeInput>,
  childOutcomes?: Readonly<Record<string, LiveBackgroundTaskOutcomeInput>>,
): Record<string, BackgroundTaskOutcome> {
  const map = buildBackgroundTaskOutcomeMap([...messages]);
  const mergeOne = (toolUseId: string, t: LiveBackgroundTaskOutcomeInput): void => {
    if (!toolUseId) return;
    if (t.status !== 'completed' && t.status !== 'failed' && t.status !== 'stopped') return;
    if (map[toolUseId]) return; // 持久化通知优先
    map[toolUseId] = {
      taskId: t.taskId,
      status: t.status,
      // R3-P2-06①（2026-12-10 独立评审 round3）：title 首选——嵌套侧通道 BackgroundTaskOutcome
      // 携带 title 无 description，缺失该字段实时终态标题恒退化为 taskId。
      title: t.title?.trim() || t.description?.trim() || t.taskId,
      ...(t.summary !== undefined ? { summary: t.summary } : {}),
      durationMs: resolveTaskDurationMs(t.durationMs ?? t.usage?.durationMs, t.startedAt, t.finishedAt),
      ...(t.startedAt !== undefined ? { startedAt: t.startedAt } : {}),
    };
  };
  if (childOutcomes) {
    for (const [toolUseId, t] of Object.entries(childOutcomes)) mergeOne(toolUseId, t);
  }
  if (liveTasks) {
    for (const t of liveTasks) mergeOne(t.toolUseId ?? '', t);
  }
  return map;
}


