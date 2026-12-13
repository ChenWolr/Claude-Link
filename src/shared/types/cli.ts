import type { ApiRetryTerminalDetailsV1, ApiRetryTerminalKind } from '../api-retry-state';
import type { StallInfo } from '../stall-watchdog';
import type { SdkCommand } from './command';
import type { Message } from './session';

export interface CliInitEvent {
  type: 'init';
  session_id: string;
}

// 新版 CC stream-json 用 {type:'system',subtype:'init'} 形态（带 model 等）。
export interface CliSystemInitEvent {
  type: 'system';
  subtype: 'init';
  session_id: string;
  model?: string;
}

export interface CliMessageContentTextPart {
  type: 'text';
  text: string;
  // web search 等服务端工具返回的引用来源（依赖后端实现 server tools；当前代理端点不触发）。
  // 仅保留类型，渲染后置——避免引用信息无处承载。对应流式 CliStreamEvent.delta.citation。
  citations?: Array<{ type: string; url?: string; title?: string; [k: string]: unknown }>;
}

export interface CliMessageContentToolUsePart {
  type: 'tool_use';
  name: string;
  input: Record<string, unknown>;
  // Anthropic ToolUseBlock 的主键字段是 id（见 @anthropic-ai/sdk messages.d.ts ToolUseBlock.id），
  // 不是 tool_use_id（tool_use_id 仅出现在配对的 tool_result 块上）。落库时取 id 为 toolUseId。
  id?: string;
  // 兜底：个别非标准来源可能用 tool_use_id，保留以兼容（优先用 id）。
  tool_use_id?: string;
}

export interface CliMessageContentToolResultPart {
  type: 'tool_result';
  tool_use_id?: string;
  // CC 真实事件里 content 可能是 string，也可能是 [{type:'text',text}] 等数组
  content?: string | Array<{ type: string; text?: string; [k: string]: unknown }>;
  // 工具执行失败标记（Bash 非零退出、Edit 未命中、权限拒绝等）。用于 UI 标红失败工具。
  is_error?: boolean;
}

export interface CliMessageContentThinkingPart {
  type: 'thinking';
  thinking: string;
  signature?: string;
}

export interface CliMessageContentRedactedThinkingPart {
  type: 'redacted_thinking';
  data?: string;
}

// 服务端工具（由 API 侧执行，区别于客户端 tool_use）：web_search / web_fetch 等。
// processKind 仍归 tool:<name>，与普通工具统一渲染。
export interface CliMessageContentServerToolUsePart {
  type: 'server_tool_use';
  name: string;
  input: Record<string, unknown>;
  id?: string;
  // 兼容非标准代理端点：若服务端工具调用也用 tool_use_id，落库同样可配对。
  tool_use_id?: string;
}

export interface CliMessageContentWebSearchToolResultPart {
  type: 'web_search_tool_result';
  tool_use_id?: string;
  content?: unknown;
}

export interface CliMessageContentWebFetchToolResultPart {
  type: 'web_fetch_tool_result';
  tool_use_id?: string;
  content?: unknown;
}

// 服务端 code execution（沙箱执行代码）结果块，与 web_search_tool_result 同族。
// 依赖后端实现 Anthropic server tools；当前代理端点不触发，补全类型避免静默丢弃。
export interface CliMessageContentCodeExecutionToolResultPart {
  type: 'code_execution_tool_result';
  tool_use_id?: string;
  content?: unknown;
}

// L6：MCP 工具调用/结果块。MCP 工具名形如 mcp__<server>__<tool>，与普通 tool_use 同族。
// 当前代理端点不触发，补全类型避免静默丢弃；persistMessageParts 已有兜底日志兜住新形态。
export interface CliMessageContentMcpToolUsePart {
  type: 'mcp_tool_use';
  name: string;
  input: Record<string, unknown>;
  // 问题 6：与 tool_use 同理，主键 id 优先（兼容 tool_use_id）。
  id?: string;
  tool_use_id?: string;
  server_name?: string;
}

export interface CliMessageContentMcpToolResultPart {
  type: 'mcp_tool_result';
  tool_use_id?: string;
  content?: string | Array<{ type: string; text?: string; [k: string]: unknown }>;
  is_error?: boolean;
}

export type CliMessageContentPart =
  | CliMessageContentTextPart
  | CliMessageContentToolUsePart
  | CliMessageContentToolResultPart
  | CliMessageContentThinkingPart
  | CliMessageContentRedactedThinkingPart
  | CliMessageContentServerToolUsePart
  | CliMessageContentWebSearchToolResultPart
  | CliMessageContentWebFetchToolResultPart
  | CliMessageContentCodeExecutionToolResultPart
  | CliMessageContentMcpToolUsePart
  | CliMessageContentMcpToolResultPart;

export interface CliUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
}

export interface CliMessageEvent {
  type: 'message';
  role: 'user' | 'assistant';
  content: CliMessageContentPart[];
  usage?: CliUsage;
  // 子 agent（Task/Agent 工具）消息透传的 parent_tool_use_id：用于把子 agent 过程
  // 归属到主流程的对应工具，抽到右侧"子Agent"Tab，主聊天流只留锚点。
  parentToolUseId?: string;
  // P7（五项增强 2026-12-01）：SDK 消息唯一 UUID 透传——assistant 存每条
  // SDKAssistantMessage.uuid（T4 forkSession 按该回合最后一条截断）；主流程落库面
  // cli-shared.persistMessageParts 写入 messages.sdk_message_uuid。缺省=子 agent/兼容形态不落。
  sdkMessageUuid?: string | null;
}

export interface CliStreamEvent {
  type: 'stream_event';
  // Bug2：SDK 的 SDKPartialAssistantMessage 带 parent_tool_use_id（sdk.d.ts:3788），透传后渲染层可把
  // 子 agent 的 thinking_delta 路由到对应「子Agent」Tab 的实时思考，而不是无脑塞进主流程。
  parentToolUseId?: string;
  event: {
    type?: string;
    index?: number;
    content_block?: { type: 'thinking' | 'text' | 'tool_use' | 'redacted_thinking'; [k: string]: unknown };
    delta: {
      // L7：补 compaction_content_delta（CC 自动压缩摘要的流式增量），其余为已知 delta。
      type: 'text_delta' | 'input_json_delta' | 'thinking_delta' | 'signature_delta' | 'citations_delta' | 'compaction_content_delta';
      text?: string;
      partial_json?: string;
      thinking?: string;
      signature?: string;
      // citations_delta 携带的单条引用增量（依赖 web search 后端）。当前仅保留类型，渲染后置。
      citation?: { type: string; url?: string; title?: string; [k: string]: unknown };
    };
  };
}

export interface CliResultEvent {
  type: 'result';
  // CC 真实 subtype（SDK 类型全集）：success / error_max_turns / error_during_execution（含中断）/
  // error_max_budget_usd / error_max_structured_output_retries。'error' 是控制帧 subtype，非 result 子类型。
  // 可选：第三方端点可能缺失，此时保持 undefined 而非无条件补 success（F1），
  // 终态语义由 isSuccessfulCliResult / isErrorCliResult 结合 is_error 判定。
  subtype?: 'success' | 'error' | 'error_max_turns' | 'error_during_execution' | string;
  result: string;
  total_cost_usd: number;
  duration_ms: number;
  num_turns: number;
  session_id: string;
  is_error: boolean;
  usage?: CliUsage;
  // SDK error result 细节：第三方端点 malformed/empty response 可能 result 为空，需用这些字段兜底展示错误。
  errors?: string[];
  terminalReason?: string;
  apiErrorStatus?: number | null;
  stopReason?: string | null;
  // H2：SDK result 的 modelUsage，含真实 contextWindow（供 ContextButton 占比，避免按默认 200000 失真）。
  modelUsage?: Record<string, { contextWindow?: number }>;
  // A3（2026-12-05 七项修复）：该 result 之后将进入后台驻留等待态（hasActiveBackgroundTasks
  // 或 hasPendingBgNotificationDuringTurn 命中）——渲染层据此不误亮完成绿灯、不误调
  // markCompleted（改走驻留态面）。非后台回合恒 undefined（可选字段向后兼容）。
  backgroundResiding?: boolean;
}

export interface CliErrorEvent {
  type: 'error';
  message: string;
  code?: number | null;
}

// 中断/结束的本地合成事件（sdk-backend 在用户/看门狗中断，或流末未收到 result 时合成发出；不问退出码）。
export interface CliAbortedEvent {
  type: 'aborted';
  message: string;
}

// 卡死检测事件（主进程看门狗合成，非 SDK 原生）。当 SDK 流既不 throw 也不返回、
// 距上次活动超过阈值时发出。瞬态——仅 IPC 推前端展示横幅，不落库（非对话历史）。
export interface CliStalledEvent extends StallInfo {
  type: 'stalled';
}

// tool_progress：工具运行中周期进度（SDK worker 本地计时器周期 emit）。瞬态不落库。
export interface CliToolProgressEvent {
  type: 'tool_progress';
  toolUseId: string;
  toolName?: string;
  parentToolUseId?: string;
  elapsedSeconds: number;
}

// task_*：后台任务编排（后台 Bash / Monitor / 后台子 Agent）。system 子类型，瞬态不落库。
export interface CliTaskEvent {
  type: 'system';
  subtype: 'task_started' | 'task_progress' | 'task_notification';
  taskId: string;
  toolUseId?: string;
  description?: string;
  taskType?: 'local_bash' | 'local_agent' | 'remote_agent';
  status?: 'completed' | 'failed' | 'stopped';
  usage?: { totalTokens?: number; toolUses?: number; durationMs?: number };
  lastToolName?: string;
  summary?: string;
  // D 点补映射（SDK task_started.prompt / *.subagent_type / task_notification.output_file /
  // *.skip_transcript）：skip_transcript=true 为内务任务，面板不展示。
  prompt?: string;
  subagentType?: string;
  outputFile?: string;
  skipTranscript?: boolean;
}

// Claude 计划事件：TodoWrite / TaskCreate/Update/List/Get / system/task_updated 经纯函数
// 解析、repo 原子更新后，通过 CHAT_EVENT 推前端的瞬态事件。不落库 messages 表
// （计划快照存在独立 claude_plan_state 表，工具调用本身仍按现有逻辑保留在聊天历史）。
export type ClaudePlanCliEvent = {
  type: 'claude_plan';
  sessionId: string;
  state: import('./claude-plan').ClaudePlanState;
};

// 系统横幅类事件（CC 的 system 子类型为主，非 init）。经 forwardEvent 的子类型落库为
// processKind = system:<subtype>（informational 需过 isDisplayableSystemInfo 空文本门控；
// permission_request 实走下方 CliPermissionEvent，落库 processKind = permission）。
// api_retry/compacting/compact_result/requesting/thinking_tokens 为瞬态（forwardTransient，
// 只 IPC 不落库）；compact_error 当前无发射点，数据随 compact_result.compactError 透传。
export interface CliSystemInfoEvent {
  type: 'system';
  // auto_retry：claude-link 自有子类型（非 CC 事件）——reasoning_replay 自动重试的系统提示。
  subtype: 'informational' | 'compact_boundary' | 'plugin_install' | 'permission_request' | 'interaction_response' | 'api_retry' | 'compacting' | 'compact_result' | 'compact_error' | 'requesting' | 'thinking_tokens' | 'init_write_skipped' | 'auto_retry';
  text?: string;
  level?: 'info' | 'warn';
  // api_retry 专属：Claude Code 当前请求链的权威重试排期；一次事件对应随后一次真实请求。
  // error 取值：authentication_failed / rate_limit / overloaded / invalid_request / server_error 等。
  retryCount?: number;
  retryLimit?: number;
  nextRetryAt?: number;
  retryDelayMs?: number;
  error?: string;
  errorStatus?: number | null;
  // SDK 原始字段是请求链序号来源，同时保留给诊断展示。
  sdkAttempt?: number;
  sdkMaxRetries?: number;
  // M5：压缩结果（status.compact_result）。'success' | 'failed'。
  compactResult?: 'success' | 'failed';
  // M5：压缩失败原因（status.compact_error）。
  compactError?: string;
  // 批次 B：思考 token 实时估算（SDK thinking_tokens.estimated_tokens，思考块累计，单调递增）。
  // 瞬态信号——不落库，仅 ContextButton hover 实时展示；回合结束清零。
  estimatedTokens?: number;
  // 压缩账单（compact_boundary 免费附带）：自动压缩为 compact_metadata(snake_case)，
  // 手动 /compact 为 compactMetadata(camelCase)——runQuery 原样透传给 detectCompaction 解析。
  compact_metadata?: unknown;
  compactMetadata?: unknown;
}

// 权限事件：权限询问 / 自动拒绝。落库 processKind = permission。
export interface CliPermissionEvent {
  type: 'system';
  subtype: 'permission_request' | 'permission_denied';
  tool_name?: string;
  tool_use_id?: string;
  message?: string;
}

export interface CliPersistedMessageEvent {
  type: 'persisted_message';
  message: Message;
}

export interface CliApiRetryTerminalFallbackEvent {
  type: 'api_retry_terminal';
  kind: ApiRetryTerminalKind;
  summary: string;
  details: ApiRetryTerminalDetailsV1;
  persisted: false;
}

// 原生 Slash Commands：命令列表中途变化（skills 被动态发现等）。
// 主进程识别后走独立 COMMANDS_CHANGED IPC（registry 全量替换 + 推 snapshot），不经过 forwardEvent /
// persistCliEvent——它是 transient 能力事件，落库会污染 messages。此处仅文档化 SDK 事件形态
// （对应 sdk.d.ts SDKCommandsChangedMessage），故不加入 CliEvent 联合。
export interface CliCommandsChangedEvent {
  type: 'system';
  subtype: 'commands_changed';
  commands: SdkCommand[];
  session_id: string;
}

// 原生命令输出（如 /usage 的本地结果）。Task 8 接入主进程单一落库（role:system，
// processKind 'system:local_command_output'）；此处先文档化，暂不加入 CliEvent 联合。
// content 是 string 时原样；非 string 由主进程安全 JSON.stringify；不靠正文正则猜命令名。
export interface CliLocalCommandOutputEvent {
  type: 'system';
  subtype: 'local_command_output';
  content: string;
  command?: string;
}

// SA-1（turn-projection）：回合起止伴生信号——主进程投影模块（modules/turn-projection.ts）
// 的伴生事件，由发射点直推 CHAT_EVENT（不经 forwardEvent/persistCliEvent，**不落库**——
// 它们是回合计时/标题质量取数的信号载体，不是对话历史）。turn_started 在 CHAT_SEND
//（turnKind:'user'）与队列出队 popExecute（turnKind:'queue'）spawn 成功后发射；
// turn_ended 在三终态出口（result 映射 / killProcess 合成 aborted→interrupted / runQuery
// catch 的 error 发射点）由主进程权威计算 durationMs 后发射。
export interface CliTurnStartedEvent {
  type: 'turn_started';
  /** 回合起点（主进程 Date.now()，权威值）。 */
  startedAt: number;
  /** 发射时刻主进程时钟（供渲染端时钟偏移校正）。 */
  serverNow: number;
  /** 回合来源：用户直发或队列出队。 */
  turnKind: 'user' | 'queue';
  /** 回合代际（sdk-backend SessionEntry.queryInstance）：旧回合迟到信号据此被拒收。 */
  generation: number;
}

export interface CliTurnEndedEvent {
  type: 'turn_ended';
  /** 回合终点（主进程 Date.now()）。 */
  endedAt: number;
  /** 主进程权威时长（endedAt - 投影 startedAt；投影无记录时为发射点近似值）。 */
  durationMs: number;
  outcome: 'success' | 'error' | 'interrupted';
  /** R1-BE-04：回合 result 命中 shouldEnterBgWaiting（转后台驻留）时随伴生信号带出。
   *  渲染层据此把驻留期的 success 终态识别为「回合未终」，跳过提前完成脚注。 */
  backgroundResiding?: boolean;
}

// ── P5（五项增强 2026-12-01）：CHAT_EVENT 复用通道的 3 个增量事件 ──────────
// 均为旁路瞬态信号（不经 forwardEvent 落库；主进程发射点直推 CHAT_EVENT），渲染层消费
// session-store / use-chat，随 getRuntimeSnapshot 无偏差还原（TC16 双端一致）。

/** 后台驻留态变化（task_started / task_notification / result 边沿发射）。 */
export interface CliBackgroundResidencyChangedEvent {
  type: 'background_residency_changed';
  /** 是否处于后台驻留（background_waiting）——主发言已收口但后台子任务仍在跑。 */
  residing: boolean;
  /** 活跃后台任务 ID 列表（已 task_started 未 task_notification）。 */
  activeTaskIds: string[];
  /** 可转后台工具调用 ID 列表（已 task_started 且带 tool_use_id、未终态）。 */
  backgroundableToolUseIds: string[];
}

/** 待桥接思考摘要变化（P6 消费；本点随事件面先行定义）。bridge=null 表示清除。 */
export interface CliThinkingBridgeChangedEvent {
  type: 'thinking_bridge_changed';
  bridge: InterruptedThinkingBridgeView | null;
}

/** 会话撤回信号（P7 消费；本点随事件面先行定义）。渲染层据此重拉消息列表。 */
export interface CliSessionRewoundEvent {
  type: 'session_rewound';
  truncatedFromMessageId: string;
  workspaceMode: 'chat_only' | 'rewind';
}

/** 待桥接思考摘要视图（P6 定义消费面；本点随 3 个新事件一并落类型）。 */
export interface InterruptedThinkingBridgeView {
  summary: string;
  originalLength: number;
  interruptedAt: number;
  sourceMessageId: string | null;
}

// ── B1（2026-12-10 后台子任务交互重构）：非顶层子 Agent 嵌套终态侧通道 ──────────────
// 子 Agent 内部派发的 L2 异步子 Agent（local_agent / remote_agent）终结时，主进程经既有
// CHAT_EVENT 发出的瞬态事件（零新增 IPC 通道）。顶层活跃集/驻留计数/运行态投影/主对话
// 顶层通知全部零污染；渲染层写入 sessionStore.subagentChildTaskOutcomes[sid][toolUseId]，
// 供右侧 L1 过程组内 L2 工具行即时收敛（IR2-P2-06 / B5-11）。
export interface CliSubagentChildTaskOutcomeEvent {
  type: 'subagent_child_task_outcome';
  taskId: string;
  /** L2 任务关联的工具调用 ID（右侧 L1 过程组内 L2 工具行反查键）。 */
  toolUseId: string;
  /** 所属 L1 子 Agent 的 parent_tool_use_id（非空；非主线程归属锚点）。 */
  parentAgentId: string;
  status: 'completed' | 'failed' | 'stopped';
  title: string;
  summary?: string;
  durationMs: number | null;
  startedAt?: number;
  finishedAt?: number;
}

export type CliEvent =
  | CliInitEvent
  | CliSystemInitEvent
  | CliSystemInfoEvent
  | CliPermissionEvent
  | CliMessageEvent
  | CliStreamEvent
  | CliResultEvent
  | CliErrorEvent
  | CliAbortedEvent
  | CliStalledEvent
  | CliToolProgressEvent
  | CliTaskEvent
  | ClaudePlanCliEvent
  | CliPersistedMessageEvent
  | CliApiRetryTerminalFallbackEvent
  | CliTurnStartedEvent
  | CliTurnEndedEvent
  | CliBackgroundResidencyChangedEvent
  | CliThinkingBridgeChangedEvent
  | CliSessionRewoundEvent
  | CliSubagentChildTaskOutcomeEvent;

export interface CliDetectionResult {
  installed: boolean;
  path: string | null;
  version: string | null;
}
