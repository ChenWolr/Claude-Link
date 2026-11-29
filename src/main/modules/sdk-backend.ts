// sdk-backend.ts
// Claude Agent SDK 适配器：用 @anthropic-ai/claude-agent-sdk 的 query() 接入 Claude Code。
//
// 这是 claude-link 的唯一聊天/任务后端（chat-backend.ts re-export 自本模块）。
//
// 设计要点：
//  - SDKMessage → CliEvent 转换（形态高度同构），转换出的事件复用 cli-shared 的
//    persistCliEvent / persistMessageParts 落库，并通过 CHAT_EVENT 推前端——前端零改。
//  - Query.interrupt() 走 stdin 控制帧，跨平台（含 Windows）优雅中断当前回合。
//  - buildSpawnEnv 复用（来自 cli-shared）：env（含 apiKey/baseUrl/模型映射）原样喂给
//    Options.env，第三方端点跑通。
//  - pathToClaudeCodeExecutable 取 getConfig().cliPath（cli-detector 发现的系统 claude），
//    不依赖 SDK 自带二进制，规避 Electron 打包坑。
//
// SDK 是纯 ESM（"type":"module"），项目 main 进程经 electron-vite 编译为 CJS，
// 故用模块级缓存的动态 import() 加载 SDK，避免 CJS 静态 import ESM 的语法限制。

import type { BrowserWindow } from 'electron';
import { existsSync, readFileSync } from 'fs';
import * as fsp from 'node:fs/promises';
import * as os from 'os';
import * as path from 'path';
import { execFileSync, spawn } from 'child_process';
import { IPC_CHANNELS, ENGINE_BACKGROUND_TOGGLE_ENV } from '../../shared/constants';
import { getConfig, getProviderModelSources, onConfigSaved } from './config-manager';
import { mergeSkillOverridesIntoSettings } from './sdk-skill-overrides';
import { mergeMcpServersIntoSettings } from './mcp/sdk-mcp';
import { resolveAliasToActualModel, resolveDefaultModel, sensitiveEnvKeys } from '../../shared/settings-parser';
import { resolveSessionModel, applySessionOverrideEnv, decideAgentModelOverride } from '../../shared/session-model';
import { classifyUpstreamError, isNonRetryableUpstreamError, upstreamFatalMessage, type UpstreamErrorClassification } from '../../shared/upstream-errors';
import { mapAskUserQuestionCancel } from '../../shared/interaction-cancel';
import { getProjectOriginFingerprint } from './command-source-watcher';
// UI13-P7：Windows 进程树击杀兜底（resume UUID 匹配命令行 → taskkill /T /F，spawn+unref 非 detached）。
import { scheduleWindowsTreeKill } from './win-tree-kill';
import { lookupProviderModelContextWindow } from '../../shared/model-context-windows';
import { resolveEffectiveThinkingLevel, resolveThinkingConfig, THINKING_SETTINGS_KEYS, type ThinkingConfigResult } from '../../shared/thinking-resolver';
import { buildPostTurnProbeArgs } from '../../shared/post-turn-probe';
import { extractLastEffortFromJsonl, extractLastEffortFromText, EFFORT_TAIL_WINDOW_BYTES, mungeProjectDirName } from '../../shared/effort-truth';
import { resolveEffectivePermissionMode, type PermissionMode } from '../../shared/permission-resolver';
import { isSuccessfulCliResult, isAbortedCliResult } from '../../shared/session-completion';
import { noteTurnOutcome, beginUserTurn } from './task-queue-engine';
// 「网页访问（局域网）」P2：推送总线——webContents.send 等价收口（web 关闭时行为不变）。
import { pushToMainWindow } from './push-bus';
// SA-1（turn-projection）：回合流式投影缓存——forwardEvent/forwardTransient 推送后旁路喂数
//（noteTurnEvent），回合计时由发射点显式驱动（noteTurnStarted/noteTurnEnded + turn_started/
// turn_ended 伴生信号；R3（round-001）起 reasoning_replay 重发路径也在本文件发射起点）。纯内存不落库。
import { noteTurnStarted, noteTurnEvent, noteTurnEnded, getSnapshot, clearSession } from './turn-projection';
// P3（turn-file-changes 计划 §4-P3）：checkpoint 记录器旁路（写文件工具 after 快照落库）。
import { noteCheckpointEvent, disposeSession } from './turn-diff-checkpoint';
import { convertResultMessage } from '../../shared/result-converter';
import { createInteractionHistory as createInteractionHistoryRecord } from '../database/repositories/interaction-history-repo';
import { notifySessionCompleted, notifySessionNetworkInterrupted } from './session-completion-notifier';
import { maybeRetrySessionNaming, cancelSessionTopicAnalysis } from './topic-analyzer';
import { clearSessionTranslations } from './translation-service';
import { logger } from '../utils/logger';
import { maybeScheduleReasoningReplayRetry, recordOutgoingUserText, clearReasoningReplayState, clearReasoningReplayTurnFlag, cancelReasoningReplayRetryForInterrupt } from './reasoning-replay-auto-retry';
import * as sessionRepo from '../database/repositories/session-repo';
import * as messageRepo from '../database/repositories/message-repo';
import { extractContextTokens, detectCompaction, deriveCurrentContextUsed, parseNativeContextReport, reconcileContextUsage, isRuntimeSnapshotForQuery, mapContextReconcileTerminal, postTurnFallbackTerminal, derivePostTurnProbePayloadFields } from '../../shared/context-usage';
import type { RuntimeContextSnapshot, ContextSamplePhase, CompactionResult } from '../../shared/context-usage';
import { convertToolProgress, convertTaskEvent } from '../../shared/progress-events';
import {
  parseTodoWriteInput,
  parseTodoWriteOutput,
  parseTaskCreateInput,
  parseTaskCreateOutput,
  parseTaskUpdateInput,
  parseTaskListOutput,
  parseTaskGetOutput,
  parseTaskUpdatedPatch,
} from '../../shared/types/claude-plan';
import type { ClaudePlanTask, ClaudePlanState, ClaudePlanTaskPatch } from '../../shared/types/claude-plan';
import * as claudePlanRepo from '../database/repositories/claude-plan-repo';
import { isDisplayableSystemInfo } from '../../shared/system-info';
import { shouldNotifyInteractionCancelled } from '../../shared/interaction-cancel';
import type { ContextStatsPayload } from '../../shared/types/ipc';
import type { AppConfig } from '../../shared/types/config';
import type { CommandChangedPayload, CommandGlobalChangedPayload, CommandOriginContext, SessionCommandSnapshot } from '../../shared/types/command';
import type {
  CliEvent,
  CliMessageContentPart,
  CliMessageEvent,
  CliStreamEvent,
  CliSystemInfoEvent,
  CliPermissionEvent,
  ClaudePlanCliEvent,
} from '../../shared/types/cli';
import type { SpawnOptions, SessionModelOverride } from './cli-shared';
// 复用 cli-shared 的纯函数（env 注入 / 落库）。
import {
  buildSpawnEnv,
  normalizeToolResultContent,
  persistCliEvent,
  persistMessageParts,
} from './cli-shared';
import { isMissingConversationResumeError } from './sdk-errors';
import type {
  Options as SdkOptions,
  Query as SdkQuery,
  SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk';
import type { SdkPrompt } from './attachment-prompt-builder';
import { cancelInteractionsForSession, requestInteraction, hasPendingInteractionForSession, getPendingInteractionPrompts } from './interaction-prompts';
import {
  SUPPORTED_USER_DIALOG_KINDS,
  buildPermissionInteractionPayload,
  createElicitationHandler,
  createUserDialogHandler,
  isAskUserQuestionPayload,
  mapPermissionInteractionResponse,
  requestAskUserQuestionInteractions,
  type CanUseToolOptions,
  type PermissionResult,
} from './sdk-interactions';
import { buildClaudeSettingsProjection } from './claude-settings-projection';
import {
  alignPermissionDefaultMode,
  applyPermissionUpdates,
  coercePermissionUpdatesToSession,
  isToolSessionAllowed,
  type PermissionUpdate,
  type SdkPermissionSettings,
} from './sdk-permissions';
import { GLOBAL_FALLBACK_SESSION_ID, sdkCommandRegistry } from './sdk-command-registry';
import { getUserOriginFingerprint } from './command-source-watcher';
import { buildNativeSdkOptionsCore, mergeSpawnOptions, FILE_REF_SYSTEM_PROMPT_APPEND } from './sdk-command-options';
import { buildCommandOriginEvidence } from './sdk-command-origin';
import { isSubAgentToolUse } from '../../shared/process-kind';
import { classifyStall, DEFAULT_STALL_THRESHOLDS, isBusinessStallActivityKind, shouldPauseStallWatchdog, type StallInfo, type StallThresholds } from '../../shared/stall-watchdog';
import {
  apiRetrySummary,
  createApiRetryState,
  markUpstreamFatalAborted,
  recordApiRetry,
  recordApiRetryExhausted,
  recordApiRetryRecovery,
  recordApiRetryUserStop,
  shouldDropLateApiRetry,
  toApiRetryTerminalDetails,
  type ApiRetryState,
  type ApiRetryTerminalKind,
} from '../../shared/api-retry-state';

// 显式标注（避免 lint 误报未使用）：二者在本模块并无直接调用——落库路径由 persistCliEvent
// （cli-shared 内部）使用 persistMessageParts。若 lint 规则允许可整条删除导入。
void normalizeToolResultContent;
void persistMessageParts;

// ── SDK 动态加载（ESM）─────────────────────────────────────────────
// query() 返回 Query（AsyncGenerator<SDKMessage> + interrupt()/setPermissionMode()）。
// 这里只引 type，运行时值由 importSdk() 动态获取。
// prompt 与 Agent SDK 对齐：纯文字 string；含图片时 AsyncIterable<SDKUserMessage>。
// SDK 官方 Query/Options 契约（sdk.d.ts:1246/2194）：直接用 SDK 类型（getContextUsage 已是
// Query 原生方法，sdk.d.ts:2319），不用 Record<string, unknown> 抹掉 SDK 类型检查。
type Query = SdkQuery;

interface SdkModule {
  query: (params: { prompt: string | AsyncIterable<SDKUserMessage>; options?: SdkOptions }) => Query;
}

let sdkPromise: Promise<SdkModule> | null = null;
async function importSdk(): Promise<SdkModule> {
  if (!sdkPromise) {
    sdkPromise = import('@anthropic-ai/claude-agent-sdk') as unknown as Promise<SdkModule>;
  }
  return sdkPromise;
}

// ── 会话→query 句柄 映射（替代 process-manager 的 processes Map）────────
// 这是进程级单例的会话→query 句柄映射（process-manager 已删除，无并存 Map；
// spawnForChat/runQuery/killProcess 均经它占坑与收口）。
// 关键：handle + emit 闭包在 entry 创建时一次成型，runQuery 复用同一套，
// 确保 spawn 时注册的 on('exit') 回调能被 runQuery 的 emitExit 触发。
interface SessionEntry {
  query: Query | null;
  handle: SdkQueryHandle;
  state: 'pending' | 'running' | 'aborting' | 'finished';
  emitExit: (code: number | null) => void;
  emitError: (err: Error) => void;
  // 官方 Options.abortController：query() 传入后，SDK 0.3.191 win32 abort = 关 stdin → 2s → 再 5s → TerminateProcess（仅直接子进程；孙进程成孤儿——由 scheduleWindowsTreeKill 兜底），
  // 打不死卡死在死 socket 上的子进程时兜底硬杀。
  abortController: AbortController | null;
  // 启动时解析出的当前实际模型 ID（供应商库解析；库空时为老别名链结果）。
  // canUseTool 的 Agent/Task 调用级 model 改写（唯一实际模型·第二层保险）读的是下方 resolvedModel；
  // 上下文窗口查询已切到 per-model 条目（下方 resolvedOverride.providerModels），不再按它查。
  requestedAlias: string | null;
  // 本次 query 解析出的「当前实际模型」ID（resolveSessionModel 结果；库空时 null）。
  // 与 requestedAlias 分开存：requestedAlias 兼作上下文窗口查询键，resolvedModel
  // 语义上只表示「子代理也必须统一到它」的当前实际模型。
  resolvedModel: string | null;
  // 本次 query 解析出的供应商显示名（快败诊断/连接漂移提示用；库空时 null）。
  providerName: string | null;
  // 本次 query 解析出的完整连接覆盖（post-turn 探针复用，保证回合内环境一致）。
  sessionModelOverride: SessionModelOverride | null;
  // 本次 query 的 resolveSessionOverride 完整结果（含 providerModels）：readContextWindow 按
  // override.modelId 在其中查 per-model 手动窗口覆盖（turn-usage/压缩 pending 的兜底分母与
  // 当回合实际连接同源）。entry 消亡随 deleteEntry 自动回收，无需清理钩子。
  resolvedOverride: ResolvedSessionOverride | null;
  // 本 Query 的代际序号：除日志区分同 Query 内部重试与 stale resume 重建的新 Query 外，
  // 还是行为契约键——上下文 payload 的 queryGeneration、runtime 快照/压缩账单的同代际守卫
  // （review-v3 High-1/High-2）与 post-turn 探针代际（probeInstance）都由它充当，旧代际迟到结果据此让位。
  queryInstance: number;
  // streaming input 包装句柄：settle 在回合终态收口（result/aborted/error/abort 路径），
  // 解除挂起的输入生成器，避免泄漏 + 让 streamInput 正常 endInput。
  streamingPrompt: StreamingPromptHandle | null;
  // F1（验收 review）：两段式优雅窗口期暴露的强制收口句柄（finishKill）。窗口内 entry
  // 保持 current（runQuery 的 for-await 不 break，interrupt 才不被 cleanup 自伤拒绝），
  // 期间用户重发须先经它强制完成系统 kill（abort+移除）再接管，而不是吃到误导性
  // 「当前回合仍在执行」。finishKill 首行自清 null，幂等。
  forceKill: (() => void) | null;
  // P2-21：确定性上游错误快败一次性闩。upstream_fatal 优雅窗内 entry 仍 current，迟到的
  // api_retry 会重建 retry 状态并再次 abortNonRetryableUpstream（重复 error 事件+重复系统消息
  // 落库）。闩随 entry 生命周期（每回合新 entry），天然不跨回合残留。
  upstreamFatalAborted?: boolean;
  // hb12-P2-2：回合已知终态（result/合成 aborted 显式结算时置位）。exit 兜底分类据此让位——
  // result 权威 > 显式终态标记 > 退出码兜底，任何路径不得把「已中断」记成 success。
  knownOutcome?: 'success' | 'error' | 'interrupted';
  // A13（D11-F6）：watchdog「已自动中断」系统消息挂账——watchdogTick 不再触发即落库（两段式
  // 优雅窗内回合自然完成时该行会成永久误报残留），改为 finishKill 终态确认回合确被中止
  // （wasCurrent）时兑现转发+落库；优雅完成则永不发出。随 entry 生命周期，不跨回合残留。
  watchdogErrorPending?: string;
  // X9（R11-F1，修法①）：本回合曾被 watchdog 硬杀的标记（watchdogTick 挂账时一并置位）。
  // 供 finishKill 迟到形态（wasCurrent=false）确认「回合被中止而非自然完成」——必须与
  // 「无权威终态标记」（!knownOutcome）联用：knownOutcome 已置位（success/error/interrupted）
  // 时以标记为准，防优雅窗内自然完成（success）被误兑现（b272628 目标）。随 entry 生命周期。
  watchdogInterrupted?: boolean;
  // X18（R04-F1）：本回合压缩结果与「即时 fresh 已送」标志的 entry 级镜像——runQuery 局部
  // turnHadCompactSuccess/postCompactionFreshSent 仍是回合数据源（P2-9 契约钉住局部形态），
  // 镜像供 killProcess（独立函数，局部变量不可见）等四处非 result 终态出口经
  // entryCompactedJustNow 读取透传给 post-turn 探针，使「CU 控制通道失效 + 流丢 result /
  // SDK 错误 / 中断兜底」环境下压缩成功后横幅照常弹出。每回合新 entry（createEntry），
  // 起步等价 false、无跨回合残留；随 entry 移除（deleteEntry/removeEntryIfCurrent/
  // markSessionDeleted）自然消亡，不占独立 Map、无需额外清理点。
  turnHadCompactSuccess?: boolean;
  postCompactionFreshSent?: boolean;
}
const nextQueryInstance = { value: 1 };

const entries = new Map<string, SessionEntry>();
const sessionCliIds = new Map<string, string>();
// Task 2：每会话的命令来源分类上下文（system.init 的 skills/plugins/slash_commands）。
// replace/commands_changed 需要它把 SDK 原始命令正确分类（user-skill/plugin/builtin）。
// 会话删除时必须在 markSessionDeleted 清理（单一收口）。
const sessionCommandCtx = new Map<string, CommandOriginContext>();
// review-v1 §5.1：init 时的 cwd + plugin 路径（plugins 路径不在 CommandOriginContext 中，单独保存）。
// commands_changed 时按当前磁盘状态重建 evidence 需要这些种子——init 时冻结的 evidence 不反映会话过程中
// 新增/修改/删除的项目命令文件（.claude/skills、.claude/commands）。
interface CommandProvenanceSeed {
  cwd: string | undefined;
  plugins: Array<{ name: string; path?: string }>;
}
const sessionProvenanceSeeds = new Map<string, CommandProvenanceSeed>();
// 中断标记按 query 实例（与 process-manager 的 interruptedChildren 思路一致，避免跨回合串扰）。
const interruptedQueries = new WeakSet<Query>();
// 内存级"会话是否仍存活"集合。删会话时移除，runQuery/forwardEvent 据此在落库前判活，
// 避免：1) 孤儿 query 继续往已被级联删空的 messages 表 INSERT 触发外键失败回滚；
//      2) 反复同步 DB 操作阻塞主进程事件循环导致所有输入框失效。
// 比 sessionRepo.getSession() 轻得多（内存 Set.has vs 索引查询）。
const activeSessions = new Set<string>();
// 问题 4：缓存每会话最近一次 turn usage 与窗口容量（legacy 字段供诊断/兜底）。
// compact_boundary 不带可信当前窗口，pending payload 显式置 null（review-v2 High#3：
// 禁止沿用 stale 值冒充 fresh），当前窗口主值由压缩后的 fresh 快照/探针重新下发。
interface CachedContextStats {
  inputTokens: number;
  outputTokens: number;
  windowSize: number;
}
const sessionContextStats = new Map<string, CachedContextStats>();
// review-v2 Blocker：缓存每会话最近一次 runtime 当前窗口快照（getContextUsage 成功时），
// 供 /context 原生输出到达时 reconcile 对账。不是 turn usage，是当前窗口 used/capacity/percentage。
// review-v3 High-1（标记法）：快照带 queryInstance/capturedAt 代际；新回合不清除（stale 数字
// 可作诊断参考），但 /context reconcile 只允许同代快照参与对账（isRuntimeSnapshotForQuery），
// 禁止上一回合 runtime 与本回合 native 强行 reconcile。
const sessionRuntimeSnapshot = new Map<string, RuntimeContextSnapshot>();
// 压缩账单（compact metadata display）：boundary 到达时按会话存 CompactionResult（含账单字段）
// + 当回合代际 + 时间戳。挂载到 compactedJustNow payload 时要求代际 === 本回合代际（旧回合账单
// 不跨回合）。被挂载消费后不删除——同一回合内 compactedJustNow payload 可能两条（refresh 与探针），
// 都允许挂。随会话删除收口清理（markSessionDeleted）。
const sessionCompactMeta = new Map<string, CompactionResult & { queryInstance: number; ts: number }>();
// 批次 B：thinking_tokens 限频状态（per-session）。estimated_tokens 是思考阶段高频流式帧，
// 仅当「值变化 且 距上次转发 ≥ THINKING_TOKENS_THROTTLE_MS」才转发，防 IPC 淹没（review-v2 F9）。
// estimated_tokens 在一个思考块内单调递增，丢中间帧不影响最终峰值被后续帧追平。
const THINKING_TOKENS_THROTTLE_MS = 100;
const sessionThinkingTokenThrottle = new Map<string, { lastSentAt: number; lastValue: number }>();
function shouldForwardThinkingTokens(sessionId: string, value: number): boolean {
  const now = Date.now();
  const t = sessionThinkingTokenThrottle.get(sessionId);
  if (t) {
    if (t.lastValue === value) return false; // 值未变：丢弃
    if (now - t.lastSentAt < THINKING_TOKENS_THROTTLE_MS) return false; // 限频窗口内：丢弃
  }
  sessionThinkingTokenThrottle.set(sessionId, { lastSentAt: now, lastValue: value });
  return true;
}
// allow-session 权限更新是 SDK query 内状态；claude-link 后续消息会新建 query + resume，
// 因此按 app session 暂存 destination:'session' 的规则，并在下一次 buildSdkOptions 注入 settings.permissions。
const sessionPermissionUpdates = new Map<string, PermissionUpdate[]>();

function rememberSessionPermissionUpdates(sessionId: string, updates: PermissionUpdate[] | undefined): void {
  const sessionUpdates = coercePermissionUpdatesToSession(updates);
  if (!sessionUpdates.length) return;
  sessionPermissionUpdates.set(sessionId, [...(sessionPermissionUpdates.get(sessionId) ?? []), ...sessionUpdates]);
}

function applySessionPermissionUpdates(sessionId: string, permissions: SdkPermissionSettings): SdkPermissionSettings {
  return applyPermissionUpdates(permissions, sessionPermissionUpdates.get(sessionId));
}

// hb10 P2-2：会话档位变更即失效本会话记忆的全部 allow-session 放行（小本本清账）——
// 切档后同工具重新弹窗，防止新档位（尤其 plan）继承旧档记忆的裸 allow 越权。
export function clearSessionPermissionBook(sessionId: string): void {
  sessionPermissionUpdates.delete(sessionId);
}

// ── 卡死检测：每会话活动追踪 ────────────────────────────────────────
// 真实上游业务事件（assistant/user/stream_event/tool_progress/system）刷新 lastActivityAt；
// keep_alive 仅记诊断、api_retry 是失败信号也不刷新（见 touchActivityFromEvent 的子类型守卫），
// 否则重试风暴会永远判不出卡死。
// 看门狗 setInterval(5s) 扫描，距上次业务活动超阈值 → 发 stalled。
interface StallTracker {
  lastActivityAt: number;
  lastKind: string;
  // P3-3：最近在跑的工具名（tool_use 时记录、result 后清空）——tool 区硬杀按家族放宽。
  lastToolName: string | null;
  lastKeepAliveAt: number | null;
  lastParentAgentId: string | null;
  pendingToolUse: boolean;
  stalledSince: number | null;
  stallNotified: boolean;
  stallCount: number;
  hardAbortFired: boolean;
  // 重试暂停标记：暂停结束（排期过期超宽限/终态）时据此重置计时基准一次，
  // 保证「先横幅、后硬杀」顺序不因跨暂停累计的 gapMs 被打破。
  retryPaused: boolean;
}
const stallTrackers = new Map<string, StallTracker>();
// 待决 tool_use id 集合（判定 zone：有无工具在跑）。add on tool_use，delete on tool_result。
const pendingToolUseIds = new Map<string, Set<string>>();
// 待决子 Agent/Workflow tool_use id 集合（用于横幅定位疑似卡住的子 Agent）。
const pendingSubAgentUseIds = new Map<string, Set<string>>();
function envInt(name: string, dflt: number): number {
  const v = process.env[name];
  const n = v ? Number(v) : NaN;
  return Number.isInteger(n) && n > 0 ? n : dflt;
}
// 阈值可用环境变量覆盖（CLAUDE_LINK_STALL_MODEL_MS / _TOOL_MS / _HARD_MS / _TOOL_HARD_MS），默认见 stall-watchdog.ts。
const STALL_THRESHOLDS: StallThresholds = {
  modelGapMs: envInt('CLAUDE_LINK_STALL_MODEL_MS', DEFAULT_STALL_THRESHOLDS.modelGapMs),
  toolPendingMs: envInt('CLAUDE_LINK_STALL_TOOL_MS', DEFAULT_STALL_THRESHOLDS.toolPendingMs),
  hardAutoAbortMs: envInt('CLAUDE_LINK_STALL_HARD_MS', DEFAULT_STALL_THRESHOLDS.hardAutoAbortMs),
  // TOOL 区绝对硬中断上限（兜子 Agent 死锁/死连接；合法长工具持续发 tool_progress 不会误触）。
  toolHardAbortMs: envInt('CLAUDE_LINK_STALL_TOOL_HARD_MS', DEFAULT_STALL_THRESHOLDS.toolHardAbortMs),
};
// SDK 未携带 max_retries 时，供本地状态机与 UI 保持数值完整性的展示回退值。
// 不写入 Claude Code 环境变量，因此不影响其实际重试策略。
const API_RETRY_LIMIT_FALLBACK = 10;
const apiRetryStates = new Map<string, ApiRetryState>();
const STALL_TICK_MS = 5_000;
let watchdogTimer: ReturnType<typeof setInterval> | null = null;
let watchdogWindow: BrowserWindow | null = null;

function resetStallTracker(sessionId: string): void {
  stallTrackers.set(sessionId, {
    lastActivityAt: Date.now(),
    lastKind: 'query_start',
    lastToolName: null,
    lastKeepAliveAt: null,
    lastParentAgentId: null,
    pendingToolUse: false,
    stalledSince: null,
    stallNotified: false,
    stallCount: 0,
    hardAbortFired: false,
    retryPaused: false,
  });
  pendingToolUseIds.delete(sessionId);
  pendingSubAgentUseIds.delete(sessionId);
}

function cleanupSessionStall(sessionId: string): void {
  stallTrackers.delete(sessionId);
  pendingToolUseIds.delete(sessionId);
  pendingSubAgentUseIds.delete(sessionId);
}

// 活动刷新原语：更新最后业务活动时间/类型并清卡死标记。
function touchActivity(sessionId: string, kind: string): void {
  if (!isBusinessStallActivityKind(kind)) return;
  const t = stallTrackers.get(sessionId);
  if (!t) return;
  t.lastActivityAt = Date.now();
  t.lastKind = kind;
  if (t.stalledSince !== null) {
    t.stalledSince = null;
    t.stallNotified = false;
  }
}

// keep_alive 只证明 SDK/子进程还活着，不代表 API/模型/工具有业务进展；只记诊断时间，
// 不刷新 lastActivityAt，否则代理网关死等但持续心跳时会永远不触发 stalled。
function touchKeepAlive(sessionId: string): void {
  const t = stallTrackers.get(sessionId);
  if (!t) return;
  t.lastKeepAliveAt = Date.now();
}

// 从一个 CliEvent 推导并刷新活动状态。合成/终态事件（stalled/error/aborted/result）
// 不计入「上游活跃」——否则发 stalled 会自我复位卡死时钟。
function touchActivityFromEvent(sessionId: string, event: CliEvent): void {
  if (!isBusinessStallActivityKind(event.type)) {
    return;
  }
  const t = stallTrackers.get(sessionId);
  if (!t) return;
  // api_retry 是失败信号而非业务进展：权威次数由 apiRetryStates 维护；
  // 这里仍须按 system 子类型提前返回，避免重试风暴刷新 stall 时间。
  if (event.type === 'system' && (event as CliSystemInfoEvent).subtype === 'api_retry') {
    return;
  }
  let set = pendingToolUseIds.get(sessionId);
  if (!set) {
    set = new Set();
    pendingToolUseIds.set(sessionId, set);
  }
  let subAgentSet = pendingSubAgentUseIds.get(sessionId);
  if (!subAgentSet) {
    subAgentSet = new Set();
    pendingSubAgentUseIds.set(sessionId, subAgentSet);
  }
  if (event.type === 'tool_progress') {
    if (event.toolUseId) set.add(event.toolUseId);
    if (event.parentToolUseId) t.lastParentAgentId = event.parentToolUseId;
  }
  if (event.type === 'system') {
    if ((event.subtype === 'task_started' || event.subtype === 'task_progress') && event.toolUseId) {
      set.add(event.toolUseId);
      t.lastParentAgentId = event.toolUseId;
    } else if (event.subtype === 'task_notification' && event.toolUseId) {
      set.delete(event.toolUseId);
      subAgentSet.delete(event.toolUseId);
      if (t.lastParentAgentId === event.toolUseId) t.lastParentAgentId = Array.from(subAgentSet).at(-1) ?? null;
    }
  }
  if (event.type === 'message') {
    for (const part of event.content) {
      if (part.type === 'tool_use' || part.type === 'server_tool_use' || part.type === 'mcp_tool_use') {
        const id = part.id ?? part.tool_use_id;
        // P3-3：记录最近在跑的工具名（tool 区硬杀家族放宽判据）。
        const toolName = (part as { name?: unknown }).name;
        if (typeof toolName === 'string' && toolName) t.lastToolName = toolName;
        if (id) {
          set.add(id);
          // 主流程刚发出 Agent/Task/Workflow/Skill tool_use 后，子 Agent 可能还没吐出
          // parentToolUseId 事件就卡住；先记录该 tool_use id，横幅即可定位疑似卡住的子 Agent。
          if (!event.parentToolUseId && isSubAgentToolUse(part)) {
            subAgentSet.add(id);
            t.lastParentAgentId = id;
          }
        }
      } else if (
        part.type === 'tool_result' ||
        part.type === 'web_search_tool_result' ||
        part.type === 'web_fetch_tool_result' ||
        part.type === 'code_execution_tool_result' ||
        part.type === 'mcp_tool_result'
      ) {
        if (part.tool_use_id) {
          set.delete(part.tool_use_id);
          subAgentSet.delete(part.tool_use_id);
          if (t.lastParentAgentId === part.tool_use_id) {
            t.lastParentAgentId = Array.from(subAgentSet).at(-1) ?? null;
          }
          // P3-3：全部在跑工具结束 → 清空工具名（回落 model 区/未知路径旧行为）。
          if (set.size === 0) t.lastToolName = null;
        }
      }
    }
    if (event.parentToolUseId) t.lastParentAgentId = event.parentToolUseId;
  }
  t.pendingToolUse = set.size > 0;
  touchActivity(sessionId, event.type);
}

function ensureWatchdog(mainWindow: BrowserWindow): void {
  watchdogWindow = mainWindow;
  if (watchdogTimer) return;
  watchdogTimer = setInterval(watchdogTick, STALL_TICK_MS);
  // unref：看门狗计时器不得阻止 Electron 退出（app.quit() 仍会终止进程，此为卫生性兜底）。
  if (watchdogTimer && typeof watchdogTimer.unref === 'function') {
    watchdogTimer.unref();
  }
}

function watchdogTick(): void {
  const mw = watchdogWindow;
  if (!mw || mw.isDestroyed()) return;
  const now = Date.now();
  for (const [sessionId, t] of stallTrackers) {
    if (!isSessionActive(sessionId)) continue;
    // API 重试排期期间让位（连接加固 Task 5）：有排期重试的静默是退避等待，不是卡死。
    // 暂停结束（宽限耗尽/终态）时刷新 lastActivityAt——否则跨暂停累计的 gapMs 可能
    // 直接达到硬杀阈值，跳过横幅直接 kill。
    if (shouldPauseStallWatchdog(apiRetryStates.get(sessionId), now)) {
      t.retryPaused = true;
      continue;
    }
    // 权限交互 pending 期间让位（静默拒绝根因修复）：弹窗等待用户抉择时模型已发出 tool_use
    // 但工具未执行，不会有业务事件刷新 lastActivityAt。若继续计时，用户停留过久（如 >900s
    // 的长任务权限抉择）会被 toolHardAbortMs 硬杀 → cancelInteractionsForSession 静默 cancel 弹窗
    // → 中性 deny → is_error tool_result 污染 transcript，模型后续回避该工具（表现为「没弹窗却
    // 突然不再要权限」）。用户在弹窗上的停留是等待用户输入，不是卡死，必须暂停 stall 判定；
    // 弹窗 resolve（用户抉择或取消）后 pending 清除，看门狗自动恢复管辖。
    if (hasPendingInteractionForSession(sessionId)) {
      t.lastActivityAt = now;
      if (t.stalledSince !== null) {
        t.stalledSince = null;
        t.stallNotified = false;
      }
      continue;
    }
    if (t.retryPaused) {
      t.retryPaused = false;
      t.lastActivityAt = now;
      if (t.stalledSince !== null) {
        t.stalledSince = null;
        t.stallNotified = false;
      }
    }
    const verdict = classifyStall(t.lastActivityAt, now, t.pendingToolUse, STALL_THRESHOLDS);
    if (!verdict.stalled) {
      // 活跃：清标记，下次再卡可再次通知。
      if (t.stallNotified) {
        t.stallNotified = false;
        t.stalledSince = null;
      }
      continue;
    }
    // stalledSince = 首次判定卡死的时刻（非 lastActivityAt）：sinceMs = 自卡死判定至今
    //（与 gapMs=总静默 区分：gapMs 给横幅「已 Ns 无响应」，sinceMs 表卡死已持续多久）。
    if (t.stalledSince === null) t.stalledSince = now;
    const sinceMs = now - (t.stalledSince ?? now);
    // 首次到达阈值：发一次 stalled（forwardTransient 不落库，纯状态横幅）。
    if (!t.stallNotified) {
      t.stallNotified = true;
      t.stallCount += 1;
      const info: StallInfo = {
        sinceMs,
        gapMs: verdict.gapMs,
        lastKind: t.lastKind,
        pendingAgentId: t.lastParentAgentId,
        zone: verdict.zone,
        stallCount: t.stallCount,
      };
      forwardTransient(sessionId, mw, { type: 'stalled', ...info });
      logger.warn(`[stall] session ${sessionId} 无响应 ${Math.round(verdict.gapMs / 1000)}s（zone=${verdict.zone}, lastKind=${t.lastKind}, agent=${t.lastParentAgentId ?? '-'}, count=${t.stallCount}）`);
    }
    // 硬中断：静默累计到 zone 上限 → killProcess（abortController 真硬杀）。每回合只发一次。
    // model 区=模型服务卡死；tool 区=子任务/工具死锁或死连接（shell 家族长工具持续发 tool_progress 不会到这；非 shell 家族无心跳、可达此处，仅被下方 P3-3 守卫豁免硬杀）。
    if (verdict.hardAbort && !t.hardAbortFired) {
      // P3-3：非 shell 家族工具静默放宽——tool_progress 只有 Bash/PowerShell/REPL 会发
      //（验证轮坐实），MCP/WebSearch/Task 等工具全程无心跳，900s 静默是正常时长而非死锁；
      // 这些工具超 toolHardAbortMs 只保留 stalled 横幅（已发），不硬杀，用户可手动中断。
      // shell 家族（有 progress 心跳仍静默=真挂死）与 lastToolName 未知（无工具/model 区、
      // 未跟踪路径）维持旧行为。classifyStall 纯函数不改（放宽在调用侧）。
      const knownNonShellTool =
        verdict.zone === 'tool' &&
        t.lastToolName != null &&
        !/^(bash|powershell|repl)$/i.test(t.lastToolName);
      if (knownNonShellTool) {
        continue;
      }
      t.hardAbortFired = true;
      const secs = Math.round(verdict.gapMs / 1000);
      const reason =
        verdict.zone === 'tool'
          ? `子任务/工具已 ${secs} 秒无进展，判定卡死（死连接/死锁），已自动中断。可点击「重试」重新发送。`
          : `已 ${secs} 秒无响应，判定模型服务卡死，已自动中断。可点击「重试」重新发送。`;
      // A13（D11-F6）：不再触发即落库——两段式优雅窗内回合可能自然完成，先行落库的
      // system:error 行会成永久误报残留（重载可见且无法自愈）。改为挂账到 entry，
      // finishKill 终态确认回合确被中止（wasCurrent）时才兑现；优雅完成则永不发出
      // （stalled 横幅仍即时可见，用户反馈不受影响）。entry 缺失兜底保持旧直发语义。
      const entry = entries.get(sessionId);
      // X9（R11-F1，修法①）：硬杀标记随挂账一并置位——finishKill 迟到兑现的「回合确被中止」
      // 确认判据之一（与 !knownOutcome 联用，见 finishKill 兑现门）。
      if (entry) {
        entry.watchdogErrorPending = reason;
        entry.watchdogInterrupted = true;
      } else {
        forwardEvent(sessionId, mw, { type: 'error', message: reason });
      }
      logger.error(`[stall] hard auto-abort session ${sessionId}: ${secs}s ${verdict.zone}-zone silence`);
      killProcess(sessionId, 'watchdog', mw);
    }
  }
}

// 标记会话已删除：runQuery 下轮迭代检测到即自停，forwardEvent 落库前也据此跳过。
// P1-6：同时登记 markedDeletedSessions（UUID 不可复生，集合只增不减，量级=本次运行期删除数），
// 防「发送中删除」竞态把已删会话经 markSessionActive 重新拉回 activeSessions（复活→孤儿回合）。
const markedDeletedSessions = new Set<string>();
export function markSessionDeleted(sessionId: string): void {
  markedDeletedSessions.add(sessionId);
  activeSessions.delete(sessionId);
  contextRefreshBreaker.delete(sessionId); // hb12-ENG-03（卫生）：breaker 随会话删除清口
  cancelInteractionsForSession(sessionId);
  pendingFirstPrompt.delete(sessionId);
  const entry = entries.get(sessionId);
  if (entry) {
    abortEntry(entry);
    removeEntryIfCurrent(sessionId, entry);
  }
  // 清理上下文/权限/CLI resume 缓存，避免会话删除后 stale 数据堆积（内存泄漏）。
  sessionContextStats.delete(sessionId);
  sessionRuntimeSnapshot.delete(sessionId);
  sessionCompactMeta.delete(sessionId); // 压缩账单随会话删除收口（单一收口）
  contextRefreshGeneration.delete(sessionId);
  midTurnRefreshState.delete(sessionId); // P2 mid-turn 节流状态随会话清理（单一收口）
  cancelPostTurnProbe(sessionId); // post-turn 官方探针单飞/冷却状态随会话清理（单一收口）
  postTurnProbeState.delete(sessionId); // P3-2：cancelPostTurnProbe 只 bump 代际不删键，会话删除须显式清理防永久残留
  sessionPermissionUpdates.delete(sessionId);
  sessionCliIds.delete(sessionId);
  sessionCommandCtx.delete(sessionId); // Task 2：命令分类上下文按会话清理（单一收口）
  clearReasoningReplayState(sessionId); // reasoning_replay 韧性层状态/延时器随会话清理（单一收口）
  cancelSessionTopicAnalysis(sessionId); // B3：在飞命名 LLM 随会话删除取消（与既有清理族并排；未在飞 no-op）
  clearSessionTranslations(sessionId); // P5（2026-11-19）：翻译状态/段缓存随会话删除清理（单一收口，abort 在飞 + 三表清）
  sessionProvenanceSeeds.delete(sessionId); // review-v1 §5.1：provenance 种子同生命周期清理
  sessionLastTurnOverride.delete(sessionId); // 连接加固 Task 6：回合快照随会话清理
  sessionLastEffective.delete(sessionId); // 连接加固 Task 6：漂移检测状态随会话清理
  // 原生 Slash Commands：会话删除时取消正在进行的命令探测并清理快照，避免 stale 命令堆积与 A/B 串扰。
  // cancelCommandProbeInternal 用 0 超时 fire-and-forget（abort 同步触发，probe 异步自行退出）。
  void cancelCommandProbeInternal(sessionId, 0);
  sdkCommandRegistry.clear(sessionId);
  cleanupToolUseCache(sessionId);
  cleanupSessionStall(sessionId);
  apiRetryStates.delete(sessionId);
  sessionThinkingTokenThrottle.delete(sessionId);
  clearSession(sessionId); // SA-1（turn-projection）：回合流式投影随会话删除收口清理
  disposeSession(sessionId); // P3（turn-file-changes）：checkpoint 记录器内存暂存随会话删除收口清理（DB 行靠 sessions CASCADE）
}
/** P1-6：已标记删除的会话拒绝复活（markSessionActive 不再登记、返回 false）。 */
export function isSessionMarkedDeleted(sessionId: string): boolean {
  return markedDeletedSessions.has(sessionId);
}
export function markSessionActive(sessionId: string): boolean {
  if (markedDeletedSessions.has(sessionId)) {
    logger.warn(`[P1-6] refused to revive marked-deleted session ${sessionId}`);
    return false;
  }
  activeSessions.add(sessionId);
  return true;
}
function isSessionActive(sessionId: string): boolean {
  return activeSessions.has(sessionId);
}

function recordInteractionResponse(sessionId: string, mainWindow: BrowserWindow, title: string, summary: string): void {
  forwardEvent(sessionId, mainWindow, {
    type: 'system',
    subtype: 'interaction_response',
    text: `${title}\n${summary}`,
    level: 'info',
  });
}

// 诊断用：列出会话小本本里「裸 allow」的工具名（整工具放行）。定位权限重复弹窗后可移除。
function bookToolNames(updates: PermissionUpdate[] | undefined): string[] {
  return (updates ?? []).flatMap((update) => {
    if (update.destination !== 'session' || (update.type !== 'addRules' && update.type !== 'replaceRules') || update.behavior !== 'allow') {
      return [];
    }
    return update.rules.filter((rule) => !rule.ruleContent).map((rule) => rule.toolName);
  });
}

function createPermissionHandler(sessionId: string, mainWindow: BrowserWindow, workingDir: string | null) {
  void workingDir;
  return async (toolName: string, input: Record<string, unknown>, options: CanUseToolOptions): Promise<PermissionResult> => {
    if (!isSessionActive(sessionId)) {
      return { behavior: 'deny', message: '会话已关闭', interrupt: true, toolUseID: options.toolUseID };
    }

    // 唯一实际模型·第二层保险（doc2 §5.3）：Agent/Task 工具调用级 model 改写。
    // 调用级 model 优先于 agent 定义 frontmatter（sdk-tools.d.ts AgentInput.model），
    // 把入参 model 钉到本会话当前实际模型，杜绝 agent 定义/模型自行传 haiku 等别名
    // 绕过会话选择。fork 天然继承 parent 不改；该分支无条件放行（仅改写入参），
    // 不引入额外权限询问，且必须在下方「本会话已授权」本地短路之前。
    const currentModel = entries.get(sessionId)?.resolvedModel ?? null;
    const rewriteModel = decideAgentModelOverride(toolName, input, currentModel);
    if (rewriteModel) {
      logger.info(`[canUseTool] Agent/Task model 改写为当前实际模型：${String(input.model)} -> ${rewriteModel}`);
      return { behavior: 'allow', updatedInput: { ...input, model: rewriteModel }, toolUseID: options.toolUseID };
    }

    if (toolName === 'AskUserQuestion' && isAskUserQuestionPayload(input)) {
      const outcome = await requestAskUserQuestionInteractions(sessionId, mainWindow, input, options);
      if (outcome.kind === 'answered') {
        recordInteractionResponse(sessionId, mainWindow, '用户完成选择题', Object.entries(outcome.result.answers).map(([question, answer]) => `${question}: ${answer}`).join('\n'));
        return { behavior: 'allow', updatedInput: { ...outcome.result }, toolUseID: options.toolUseID };
      }
      // P2-7：取消文案按来源分映（对齐 mapPermissionInteractionResponse）——用户主动取消保留
      // 归因文案；系统取消（signal abort/窗口关闭/会话删除/IPC 失败）用中性文案，防止 CLI 把
      // 指控性 tool_result 记入 transcript，resume 时被模型误读为「用户拒绝过提问」。
      const cancelResult = mapAskUserQuestionCancel(outcome.reason);
      return { ...cancelResult, toolUseID: options.toolUseID };
    }

    // 本会话已授权的工具直接放行（本地短路）：用户点过「本会话总是允许」后，allow-session 经
    // withToolSessionAllow 在 sessionPermissionUpdates 写入该工具的裸 allow 规则。CLI 在 headless
    // (stdio) 模式下不会据此自动跳过后续同工具 prompt，故 claude-link 自行短路，避免同一会话同一工具
    // 反复弹窗。短路跨 query 生效（sessionPermissionUpdates 按 app session 缓存，新 query 复用）。
    // 不发 permission_request 系统消息、不入交互历史——用户已授权，无需再留痕。
    // 子 agent（options.agentID 非空）不享受主流程的会话放行：授权语义是「用户放行了主流程用这个
    // 工具」，模型自行派生的子 agent 裸 toolName 相同不能搭车（排查文档遗留项 4，收窄方向=多问）。
    // hb10 P2-2：plan 档守卫——有效档为 plan 时跳过短路（plan 档任何工具都走弹窗终审，
    // 会话小本本的裸 allow 不得静默放行）；default/acceptEdits/bypass 维持既有短路体验。
    const sessionBook = sessionPermissionUpdates.get(sessionId);
    const planGated = resolveEffectivePermissionMode(sessionRepo.getSession(sessionId)?.permissionMode ?? null, getConfig().permissionMode) === 'plan';
    const sessionAllowed = !planGated && options.agentID == null && isToolSessionAllowed(sessionBook, toolName);
    logger.info(`[canUseTool] tool=${toolName} shortCircuit=${sessionAllowed} planGated=${planGated} bookTools=[${bookToolNames(sessionBook).join(',')}]`);

    if (sessionAllowed) {
      return { behavior: 'allow', updatedInput: input, toolUseID: options.toolUseID };
    }

    const payload = buildPermissionInteractionPayload(sessionId, toolName, input, options);

    forwardEvent(sessionId, mainWindow, {
      type: 'system',
      subtype: 'permission_request',
      tool_name: toolName,
      tool_use_id: options.toolUseID,
      message: payload.title,
    });

    const response = await requestInteraction(mainWindow, payload, options.signal);
    const result = mapPermissionInteractionResponse(payload, response, input);
    const updatedPermissions = result.behavior === 'allow' ? result.updatedPermissions : undefined;
    if (updatedPermissions) {
      rememberSessionPermissionUpdates(sessionId, updatedPermissions);
    }
    logger.info(`[canUseTool-resp] tool=${toolName} action=${response.action} selected=${JSON.stringify(response.selectedOptionIds ?? null)} wrotePerm=${updatedPermissions?.length ?? 0} bookToolsAfter=[${bookToolNames(sessionPermissionUpdates.get(sessionId)).join(',')}]`);
    recordInteractionResponse(sessionId, mainWindow, payload.title, response.action === 'submit' ? `选择：${response.selectedOptionIds?.join(', ') ?? '提交'}` : '已取消');
    return result;
  };
}

// ── 句柄：鸭子类型 ChildProcess 的 exit 语义 ────────────────────────
// task-queue-engine 依赖 child.on('exit', code) 推进队列，这里提供同形 on('exit')/on('error')。
interface SdkQueryHandle {
  killed: boolean;
  on(event: 'exit', cb: (code: number | null) => void): void;
  on(event: 'error', cb: (err: Error) => void): void;
  interrupt(): void;
}

// 创建一个 entry（handle + emit 闭包一次成型）。所有方共享这一套，杜绝二次创建导致回调失效。
function createEntry(): SessionEntry {
  const exitCbs: Array<(code: number | null) => void> = [];
  const errorCbs: Array<(err: Error) => void> = [];
  let exitEmitted = false;
  const handle: SdkQueryHandle = {
    killed: false,
    on(event, cb) {
      if (event === 'exit') exitCbs.push(cb as (code: number | null) => void);
      else if (event === 'error') errorCbs.push(cb as (err: Error) => void);
    },
    interrupt() {
      handle.killed = true;
    },
  };
  const entry: SessionEntry = {
    query: null,
    handle,
    state: 'pending',
    abortController: null,
    requestedAlias: null,
    resolvedModel: null,
    providerName: null,
    sessionModelOverride: null,
    resolvedOverride: null,
    streamingPrompt: null,
    forceKill: null,
    queryInstance: nextQueryInstance.value++,
    emitExit: (code) => {
      if (exitEmitted) return;
      exitEmitted = true;
      handle.killed = true;
      if (entry.state !== 'aborting') entry.state = 'finished';
      for (const cb of exitCbs) {
        try {
          cb(code);
        } catch (e) {
          logger.error('exit callback threw', e);
        }
      }
    },
    emitError: (err) => {
      for (const cb of errorCbs) {
        try {
          cb(err);
        } catch (e) {
          logger.error('error callback threw', e);
        }
      }
    },
  };
  return entry;
}

// 判定 entry 是否仍可视为活动（未 aborting/finished 且未被 kill）。
function isEntryActive(entry: SessionEntry | undefined): entry is SessionEntry {
  return !!entry && entry.state !== 'aborting' && entry.state !== 'finished' && !entry.handle.killed;
}

function markEntryAborting(entry: SessionEntry): void {
  entry.state = 'aborting';
  // abort 收口同步解除挂起的 streaming 输入生成器：进程虽被 abort 杀死，挂起的
  // for-await 不再依赖进程事件自行退出，避免每回合泄漏一个永不 resolve 的闭包。
  entry.streamingPrompt?.settle();
  entry.handle.interrupt();
}

function abortEntry(entry: SessionEntry): void {
  markEntryAborting(entry);
  try {
    entry.abortController?.abort();
  } catch {
    // abort 已触发过等异常忽略
  }
}

function isCurrentEntry(sessionId: string, entry: SessionEntry): boolean {
  return entries.get(sessionId) === entry && entry.state !== 'aborting';
}

function removeEntryIfCurrent(sessionId: string, entry: SessionEntry): void {
  if (entries.get(sessionId) === entry) entries.delete(sessionId);
}

// 统一 entry + 卡死 tracker 清理（runQuery 的多个退出点共用，防泄漏）。
function deleteEntry(sessionId: string, entry: SessionEntry): void {
  const isCurrent = entries.get(sessionId) === entry;
  if (isCurrent) {
    entries.delete(sessionId);
    cleanupSessionStall(sessionId);
    apiRetryStates.delete(sessionId);
    // F15: 回合结束清理 toolUse 缓存，防止中断/崩溃后泄漏
    cleanupToolUseCache(sessionId);
  }
}

// ── 读取初始上下文窗口（SDK 未上报真实值时的兜底）────────────────────
// 按当回合实际连接（entry.resolvedOverride）在供应商库模型条目上查手动窗口覆盖
// （lookupProviderModelContextWindow），命中则返回，否则 200k。与渲染层 contextStats getter
// 共享同一优先级语义（per-model 手动 > SDK 上报 > 200k），避免主进程推送的初始值覆盖
// 前端 switchSession 已算出的正确分母。
function readContextWindow(entry?: SessionEntry | null): number {
  const override = entry?.resolvedOverride ?? null;
  return lookupProviderModelContextWindow(override?.providerModels ?? null, override?.modelId ?? null) ?? 200000;
}

// 把 config.cliPath（可能是裸命令名 'claude' 或 'npx claude'）解析成 SDK 能直接 spawn 的绝对路径。
// SDK 的 pathToClaudeCodeExecutable 不走 shell，要求真正的可执行二进制：
//  - Windows：只接受 .exe。npm 装的 claude 表面是 .cmd shim，但 shim 背后就是真正的
//    bin/claude.exe（PE 二进制），解析 .cmd 内容即可拿到，SDK 直接 spawn 它。
//  - *nix：which 返回的就是可执行文件。
// 项目宗旨：要求用户本地安装 Claude Code，不内嵌二进制。解析不到则返回 undefined，
// 由 runQuery 给出中文提示（本地没装 claude 即不可用）。
function isLikelyExecutable(p: string): boolean {
  if (!p) return false;
  if (process.platform === 'win32') {
    // Windows：SDK 只能直接 spawn 真正的 PE 二进制（.exe）。
    const lower = p.toLowerCase();
    return lower.endsWith('.exe');
  }
  // *nix：which 返回的即可执行
  return true;
}

// 解析 Windows .cmd/.bat shim，提取它最终 spawn 的真正 .exe（.cmd 不能直接 spawn）。
// 典型 npm shim 内容: "%dp0%\node_modules\@anthropic-ai\claude-code\bin\claude.exe" %*
// %dp0% / %~dp0 是 shim 自身所在目录（含尾部分隔符）。
function resolveFromCmdShim(cmdPath: string): string | undefined {
  try {
    const text = readFileSync(cmdPath, 'utf8');
    const dir = path.dirname(cmdPath);
    const m = text.match(/"[^"]*?\.exe"|[\w./\\:-]+\.exe/i);
    if (!m) return undefined;
    let p = m[0]
      .replace(/"/g, '')
      .replace(/%dp0%/gi, dir + path.sep)
      .replace(/%~dp0/gi, dir + path.sep);
    if (!path.isAbsolute(p)) p = path.join(dir, p);
    p = path.normalize(p); // 清理 %dp0%\ 自带尾部分隔符与原 .cmd 后续 \ 叠加产生的双斜杠
    return existsSync(p) && isLikelyExecutable(p) ? p : undefined;
  } catch {
    return undefined;
  }
}

// OPT-3：resolveExecutable 结果缓存（按 trim 后首段命令名）。execFileSync('where'/'which')
// 同步阻塞，此前每回合 spawn / 每探针都执行一次纯浪费。失败（undefined）不缓存——CLI 装好
// 后下次可重试成功；CONFIG_SAVE（cliPath 可能变化）时整表失效（onConfigSaved 订阅，见下方模块级订阅点）。
const resolveExecutableCache = new Map<string, string | undefined>();

// hb10 P2-16：整串绝对路径解析——exe 直接命中；win 下 .cmd/.bat shim 不能直接 spawn，
// 经 resolveFromCmdShim 解出真 exe。含空格 cliPath（C:\Program Files\...）此前被按空白切首段截断必败。
function resolveAbsolutePathCandidate(full: string): string | undefined {
  if (!path.isAbsolute(full) || !existsSync(full)) return undefined;
  if (isLikelyExecutable(full)) return full;
  if (process.platform === 'win32') {
    const lower = full.toLowerCase();
    if (lower.endsWith('.cmd') || lower.endsWith('.bat')) return resolveFromCmdShim(full);
  }
  return undefined;
}

export function resolveExecutable(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  // hb10 P2-16：整串绝对路径快路径优先（先于按空白切分；缓存键不变——按首段 cmd）。
  const full = raw.trim();
  if (!full) return undefined;
  const viaFull = resolveAbsolutePathCandidate(full);
  if (viaFull) return viaFull;
  // 含空格（如 'npx claude'）取首段再解析（带参形态兼容回退）。
  const cmd = full.split(/\s+/)[0];
  if (!cmd) return undefined;
  // 若 config.cliPath 本身已是绝对路径且是合法可执行文件，直接用（零成本，不必缓存）。
  if (path.isAbsolute(cmd) && existsSync(cmd) && isLikelyExecutable(cmd)) return cmd;
  if (resolveExecutableCache.has(cmd)) return resolveExecutableCache.get(cmd);
  const resolved = resolveExecutableUncached(raw);
  if (resolved) resolveExecutableCache.set(cmd, resolved);
  return resolved;
}

function resolveExecutableUncached(raw: string): string | undefined {
  // hb10 P2-16：uncached 路径同样整串先行（两处同形收口），再回退按空白切分的 where/which 链。
  const full = raw.trim();
  const viaFull = resolveAbsolutePathCandidate(full);
  if (viaFull) return viaFull;
  const cmd = raw.trim().split(/\s+/)[0];
  const lookup = process.platform === 'win32' ? 'where' : 'which';
  try {
    const out = execFileSync(lookup, [cmd], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const candidates = out.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && existsSync(l));
    if (process.platform === 'win32') {
      // Windows：候选里先挑直接 .exe；都没有则逐个解析 .cmd/.bat shim。where 常同时返回
      // 多个 shim（有的指向另一个 .cmd——解析无 .exe 会跳过，有的直接指向 bin/claude.exe 命中）。
      const direct = candidates.find((c) => isLikelyExecutable(c));
      if (direct) return direct;
      for (const c of candidates) {
        const lower = c.toLowerCase();
        if (lower.endsWith('.cmd') || lower.endsWith('.bat')) {
          const exe = resolveFromCmdShim(c);
          if (exe) return exe;
        }
      }
    } else if (candidates[0]) {
      // *nix：which 返回的即可执行。
      return candidates[0];
    }
  } catch {
    // 命令不在 PATH。
  }
  logger.warn(`cliPath "${raw}" 无法解析为本地 Claude Code 可执行文件`);
  return undefined;
}

/** OPT-3：CONFIG_SAVE 订阅——cliPath 可能变化，缓存整表失效。 */
onConfigSaved(() => {
  resolveExecutableCache.clear();
});

// ── 组装 SDK Options ───────────────────────────────────────────────
interface ResolvedSessionOverride extends SessionModelOverride {
  providerName: string | null;
  providerId: string | null; // hb12-PRV-03：漂移 current 携带供应商 id（同名可区分）
  // 供应商库内完整模型列表（含 per-model contextWindow）：readContextWindow 与
  // CLAUDE_CODE_MAX_CONTEXT_TOKENS 注入按 override.modelId 在其中查手动覆盖。
  providerModels: Array<{ id: string; contextWindow?: number | null }>;
  invalidOverride: boolean;
}

// 解析本次 query 的「会话当前实际模型」覆盖（doc2 §5.1）：供应商库（会话 override >
// 最近使用 > 库首）解析出供应商 + 模型；库为空时返回 null（走老字段/别名链兜底）。
// providerName/invalidOverride 供快败诊断与漂移提示使用。
function resolveSessionOverride(opts: SpawnOptions): ResolvedSessionOverride | null {
  const config = getConfig();
  const resolved = resolveSessionModel(
    { providerOverride: opts.providerOverride ?? null, modelOverride: opts.modelOverride ?? null },
    { providerId: config.lastUsedProviderId, modelId: config.lastUsedModelId },
    getProviderModelSources(),
  );
  if (!resolved.provider || !resolved.modelId) return null;
  return {
    apiBaseUrl: resolved.provider.apiBaseUrl,
    apiKey: resolved.provider.apiKey,
    modelId: resolved.modelId,
    providerName: resolved.provider.name,
    providerId: resolved.provider.id, // hb12-PRV-03：漂移 current 需 id（同名供应商可区分）
    providerModels: resolved.provider.models,
    invalidOverride: resolved.invalidOverride,
  };
}

// 会话生效连接的漂移可见性（连接加固 Task 6）：每回合起点解析出的「实际连接」若与
// 上一回合不同（会话所选被删/全局 lastUsed 变更/库首回退等），落库一条 system 消息。
// 切换本身是设计内行为（工具栏切换「下一条消息起生效」），但**静默回退**必须留痕，
// 否则用户看到的是模型行为突变 + 上游报错却无从知晓原因。首回合也落一条「初始化」提示
//（hb10-PRV-03）；仅在变化时写一条；会话删除时清理。
// hb10-PRV-03：连接切换系统消息构造（首回合 prev='初始化' 也走此通道）。
function notifyDriftMessage(
  sessionId: string,
  _mainWindow: BrowserWindow,
  prev: { providerName: string | null; modelId: string | null },
  current: { providerName: string | null; modelId: string | null },
): void {
  const fmt = (v: { providerName: string | null; modelId: string | null }): string =>
    `${v.providerName ?? '（库外/老字段链）'} / ${v.modelId ?? '别名链'}`;
  const content = `本回合起连接已切换：${fmt(prev)} → ${fmt(current)}。若非你主动切换，请检查供应商库（会话所选的供应商/模型可能已被删除或修改）。`;
  try {
    const persisted = messageRepo.createMessage({
      sessionId,
      role: 'system',
      content,
      eventType: 'system',
      processKind: 'system:connection_drift',
      title: '连接切换',
    });
    pushToMainWindow(IPC_CHANNELS.CHAT_EVENT, {
      sessionId,
      event: { type: 'persisted_message', message: persisted },
    });
  } catch (err) {
    logger.warn(`[${sessionId}] 连接切换提示落库失败：${err instanceof Error ? err.message : String(err)}`);
  }
}

function notifyEffectiveConnectionDrift(
  sessionId: string,
  mainWindow: BrowserWindow,
  override: ResolvedSessionOverride | null,
): void {
  const current = { providerName: override?.providerName ?? null, modelId: override?.modelId ?? null, providerId: override?.providerId ?? null };
  const prev = sessionLastEffective.get(sessionId);
  sessionLastEffective.set(sessionId, current);
  // hb10-PRV-03：首回合（无 prev）也落一条提示（prev 视为「初始化」），显示与实际一致。
  if (!prev) {
    notifyDriftMessage(sessionId, mainWindow, { providerName: null, modelId: '初始化' }, current);
    return;
  }
  if (prev.providerName === current.providerName && prev.modelId === current.modelId && prev.providerId === current.providerId) return;
  notifyDriftMessage(sessionId, mainWindow, prev, current);
}

// hb10-CTX-01：生产 query 与 post-turn 探针共用的窗口 override 计算（单源）——
// 探针窗口与生产一致（用户覆盖不配置时探针按 200k 计占比的分母漂移修复）。
// hb13-v 批C 注记（engine-sdk F5）原「入参推导两侧不同源」已收敛（按模型覆盖改造）：
// 两侧入参同为当回合 resolveSessionOverride 结果（providerModels + modelId），
// 不再有 aliasOrModel 推导分叉。
function computeContextWindowOverrideTokens(input: {
  providerModels: Array<{ id: string; contextWindow?: number | null }>;
  modelId: string;
}): number | null {
  const userWindow = lookupProviderModelContextWindow(input.providerModels, input.modelId);
  if (typeof userWindow !== 'number' || userWindow <= 0) return null;
  // 钳制 [1e5, 1e6]：与 SDK autoCompactWindow zod 范围对齐，超界 CC 行为未定义。
  // hb13-v 批C 补注（engine-sdk F7④）：超界钳制丢失的 warn 日志在此恢复（抽取单源时丢失）。
  const clamped = Math.max(100000, Math.min(1000000, userWindow));
  if (clamped !== userWindow) {
    logger.warn(`[ctx-window] 用户覆盖窗口 ${userWindow} 越界，已钳制到 [100000, 1000000]`);
  }
  return clamped;
}

/**
 * 统一构造 claude-link 显式 settings 块（review-v1 F6）。生产 query 与 probe 共用，杜绝配置漂移。
 * 优先级：Claude Code managed < user < project < local < 此处 claude-link 显式 Options.settings。
 * 返回：
 *   settings —— 完整显式 settings（projection 顶层 + 会话级 permissions + 动态注入 env + thinking patch + 会话钉住 skillOverrides）；
 *   additionalDirectories —— 用户配置与附件目录并集（非空时同时写顶层 Options 与 settings.permissions）；
 *   mcpOverridesActive —— H2 收紧（2026-10-29）：mergeMcpServersIntoSettings 返回的
 *   overridesHitExisting（effective overrides 中至少一个值==='off' 的键命中三层现存定义，
 *   孤儿键不算；B-M1 加固同轮：默认 io 读失败/负缓存短路层不可观测且存在 'off' 键时保守
 *   true），供 buildNativeSdkOptionsCore 计算 strictMcpConfig 门控信号。
 */
function buildClaudeLinkSettingsBlock(
  config: AppConfig,
  sessionId: string,
  opts: SpawnOptions,
  thinkingConfig: ThinkingConfigResult,
  requestedAlias: string,
  modelOverride: ResolvedSessionOverride | null,
  effectivePermissionMode: PermissionMode,
  // D1 去重：调用方（buildSdkOptions / buildProbeSdkOptions）已读的 session 行直接复用，避免同一
  // 回合/探测构造 options 时对同一 sessionId 重复执行 prepared 索引 SELECT；未传参（undefined/null）
  // 时保持原状回读，防御未来新调用方。类型即 sessionRepo.getSession 的返回（shared Session | null）。
  sessionRowIn?: ReturnType<typeof sessionRepo.getSession>,
): { settings: Record<string, unknown>; additionalDirectories: string[] | undefined; mcpOverridesActive: boolean } {
  // 内联 settings——claude-link 显式设置叠加在原生来源之上（managed < user < project < local
  // < Options.settings）。与 settings-writer.writeClaudeSettings 共用完整投影（buildClaudeSettingsProjection），
  // 避免 SDK 路径丢 hooks 等 advancedJson 顶层设置；投影内含 env（仅 advancedJson.env 的非凭据
  // 字符串项——G1 凭据三键排除在投影外）；apiKey/baseUrl 仅在 modelOverride 非空时经
  // applySessionOverrideEnv 注入本 settings 块（见下），全局凭据只走 Options.env（buildSpawnEnv）通道。
  const settings = buildClaudeSettingsProjection(config);
  // buildClaudeSettingsProjection 返回类型宽化为 Record<string,unknown>，但 env 运行时实为 Record<string,string>；
  // 取别名供下方按会话别名补注入 MAX_CONTEXT_TOKENS（投影不含该项，需在此按会话补）。
  const settingsEnv = settings.env as Record<string, string>;

  // 会话当前实际模型注入（唯一实际模型·第一层保险）：settings.env 是 SDK 侧最高优先级通道
  // （高于 Options.env），把供应商端点/密钥与 ANTHROPIC_MODEL + 四别名映射全部钉到当前实际模型，
  // 压过 advancedJson / 投影里可能残留的旧映射。
  if (modelOverride) {
    // 连接三元组完整性：与 buildSpawnEnv（Options.env 通道）同一规则单源（shared 纯函数），
    // settings.env 是 SDK 侧最高优先级通道，两通道不分叉。
    applySessionOverrideEnv(settingsEnv, modelOverride);
  }

  // 按当回合实际连接的模型条目动态注入 CC 的真实窗口 override（CLAUDE_CODE_MAX_CONTEXT_TOKENS）。
  // CC 对第三方/未知模型名（如 glm-5.2，非 claude- 开头）默认回退 200k → 提前压缩丢上下文。
  // 供应商库内该模型条目显式设置的 contextWindow 在此注入，让 CC 按该窗口处理。仅当条目显式
  // 设置时注入（lookupProviderModelContextWindow 返 undefined 则不注入），避免把未设置的官方
  // 模型（如 fable 5 的 1M）降级。库空/老别名链回合（override null）无 per-model 覆盖可查，不注入。
  // 优先级：flag settings.env（此处）> options.env（buildSpawnEnv）；MAX_CONTEXT_TOKENS > [1m] 后缀。
  // v2.1.193+ 对未知模型名直接生效，无需 DISABLE_COMPACT；若日后改回 claude-* 官方名需配合 DISABLE_COMPACT。
  const clamped = computeContextWindowOverrideTokens({
    providerModels: modelOverride?.providerModels ?? [],
    modelId: modelOverride?.modelId ?? '',
  });
  if (clamped != null) {
    settingsEnv.CLAUDE_CODE_MAX_CONTEXT_TOKENS = String(clamped);
    logger.info(`[${sessionId}] 注入 CLAUDE_CODE_MAX_CONTEXT_TOKENS=${clamped} (model=${modelOverride?.modelId ?? requestedAlias})`);
  }

  // 引擎后台请求六开关：勾选时注入 settings.env（SDK 侧最高优先级通道，键级压过
  // ~/.claude/settings.json 的 env），未勾选不注入。仅在运行时 Options.settings 生效，不进
  // buildClaudeSettingsProjection 投影——settings-writer 不会写入 settings.local.json，
  // 用户在 Claude Link 工作目录手跑 claude 不受影响。永不注入 '0'（引擎对这类键按
  // env 存在/非空直判 truthy，'0' 亦视为开）。
  // OPT-10：六开关键列表与 cli-shared.buildSpawnEnv 同源（shared/constants 单一常量）。
  for (const [envKey, configKey] of ENGINE_BACKGROUND_TOGGLE_ENV) {
    if ((config as unknown as Record<string, unknown>)[configKey] === true) {
      settingsEnv[envKey] = '1';
    }
  }

  // permissions 先应用 session 级更新，再并集 additionalDirectories（用户配置 + 附件目录）。
  let permissions = applySessionPermissionUpdates(
    sessionId,
    settings.permissions as SdkPermissionSettings,
  );
  // 权限通道对齐（角度D 遗漏修复，纯函数 alignPermissionDefaultMode）：settings.permissions.defaultMode
  // 由 buildClaudeSettingsProjection 用全局 config.permissionMode 构造（无会话上下文），而
  // Options.permissionMode 用会话有效档（resolveEffectivePermissionMode：会话 override > 全局默认）。
  // 会话显式选档（opts.permissionMode 非 null）时两者可能分叉——例如全局默认=bypassPermissions、会话
  // 显式选 default：UI 显示「默认模式」，settings 块却仍注入 defaultMode='bypassPermissions'，若 CLI 以
  // settings 块为准会造成越权放行（或反之降级），使「用户所见权限档」与「真实生效权限档」不一致。
  // 跟随全局（opts.permissionMode 为 null）时不动——settings 块已用全局档正确投影。
  if (opts.permissionMode != null) {
    permissions = alignPermissionDefaultMode(permissions, effectivePermissionMode);
  }
  const mergedDirs = new Set<string>();
  for (const dir of permissions.additionalDirectories ?? []) {
    if (typeof dir === 'string' && dir.trim()) mergedDirs.add(path.resolve(dir.trim()));
  }
  for (const dir of opts.additionalDirectories ?? []) {
    if (typeof dir === 'string' && dir.trim()) mergedDirs.add(path.resolve(dir.trim()));
  }
  let additionalDirectories: string[] | undefined;
  if (mergedDirs.size > 0) {
    additionalDirectories = [...mergedDirs];
    // 双写同一集合：顶层 options 与 settings.permissions，避免 SDK/CLI 只读一侧时丢目录。
    permissions.additionalDirectories = additionalDirectories;
  }

  let out: Record<string, unknown> = { ...settings, permissions };
  // 每会话思考强度 settingsPatch 覆盖全局投影：opts.thinkingLevel 已过 resolveEffectiveThinkingLevel
  // 解析为实际生效档，故此处覆盖优先级最高（query 级 > 全局投影 > advancedJson）。
  // 会话思考档是「全量覆盖」而非「增量叠加」：先剔除全局投影铺底的思考键（含用户 advancedJson
  // 手写的同键——思考档拥有这些键的所有权，与文件合并 CL_OWNED_KEYS 语义一致），再叠加会话档
  // patch——否则反向档位键残留（R03-F1：全局 ultracode 会话降档残留 ultracode/enableWorkflows；
  // 全局非 ultracode 会话切 ultracode 残留 workflowKeywordTriggerEnabled:false 等）。
  // effortLevel 剔除后由 Options.effort 运行时通道承载（含 max 的「持久化降级 + 运行时补偿」）。
  // Object.assign 行保持原样（selftest-settings-mapping :1675 文本断言钉住该机制）。
  for (const key of THINKING_SETTINGS_KEYS) delete out[key];
  if (thinkingConfig.settingsPatch) {
    Object.assign(out, thinkingConfig.settingsPatch);
  }
  // Skill 管理：按会话钉住值注入引擎 skillOverrides（flag 层，最高用户可控层）。
  // 空/ null 不加键——空配置下 settings 块与现状字节级一致。sessionId 为全局探针哨兵
  // （'__global_command_probe__'）时 getSession 返回 null → 全局兜底快照保持未过滤
  // （配置页要完整列表；暂态会话的菜单过滤在渲染层做）。
  // D1 去重：调用方已读到行则复用（非空行短路回读）；传 null 或未传参（undefined）时回读——
  // 结果与旧实现一致（同 id 无并发写时读值相同），仅多一次索引 SELECT。
  const sessionRow = sessionRowIn ?? sessionRepo.getSession(sessionId);
  out = mergeSkillOverridesIntoSettings(out, sessionRow?.skillOverrides ?? null);
  // MCP 管理：按会话钉住值合并 user/project/managed 三层 MCP 服务器集，合并产物经
  // buildNativeSdkOptionsCore 挂载顶层 Options.mcpServers（strictMcpConfig=true 下 SDK 唯一受认的注入通道；settings 块内 mcpServers 键保留但被 SDK 忽略）。
  // overrides：会话钉住值优先，null（存量会话/全局探针哨兵行不存在）回退当前全局
  // config.mcpOverrides（§3.14）。workingDir 与 Options.cwd 同源（opts.workingDir ||
  // config.workingDirectory）；userHome 与 SDK 子进程 env 同口径（effectiveUserHome() ??
  // os.homedir()，advancedJson.env 可能覆盖 USERPROFILE/HOME）。
  // 【字节级一致硬约束】空 MCP 配置（三层全空/全被禁用）下本调用不写 out.mcpServers 键——
  // settings 块与改动前 JSON.stringify 逐字节相同（T1/E3a 断言钉死，生产 query/probe 零影响）。
  // 返回值 overridesHitExisting（H2 收紧，2026-10-29）：effective overrides 中至少一个值==='off'
  // 的键命中三层现存定义（孤儿键不算），经本函数返回值 mcpOverridesActive 供 core 构造点算 strict。
  const mcpMerge = mergeMcpServersIntoSettings(
    out,
    config,
    { mcpOverrides: sessionRow?.mcpOverrides ?? null },
    opts.workingDir || config.workingDirectory || null,
    { userHome: effectiveUserHome() ?? os.homedir() },
  );
  return { settings: out, additionalDirectories, mcpOverridesActive: mcpMerge.overridesHitExisting };
}

function buildSdkOptions(opts: SpawnOptions, sessionId: string, mainWindow: BrowserWindow, entry: SessionEntry): Record<string, unknown> {
  const config = getConfig();
  // 思考强度：会话 override（null/auto）回落全局默认，再映射成 thinking/effort/settingsPatch。
  // thinking → Options.thinking（adaptive + 摘要展示）；effort → Options.effort（含 max，运行时补偿）；
  // settingsPatch → 合并进 Options.settings，覆盖全局投影（query 级 > 全局 > advancedJson）。
  const effectiveLevel = resolveEffectiveThinkingLevel(opts.thinkingLevel ?? null, config.defaultThinkingLevel);
  const thinkingConfig = resolveThinkingConfig(effectiveLevel);
  // 权限模式：会话 override（null/未设）回落全局默认（config.permissionMode），与思考强度同构。
  const effectivePermissionMode = resolveEffectivePermissionMode(opts.permissionMode ?? null, config.permissionMode);
  // 供应商库解析（会话 override > 最近使用 > 库首）；命中则本回合 env/options.model/别名映射
  // 全部以它为准，modelOverride 语义为实际模型 ID（唯一实际模型原则）。
  const override = resolveSessionOverride(opts);
  const requestedAlias = override?.modelId ?? (opts.modelOverride || opts.model || resolveDefaultModel(config.advancedJson));
  entry.requestedAlias = requestedAlias;
  entry.resolvedModel = override?.modelId ?? null;
  entry.providerName = override?.providerName ?? null;
  entry.sessionModelOverride = override;
  entry.resolvedOverride = override;
  sessionLastTurnOverride.set(sessionId, override);
  notifyEffectiveConnectionDrift(sessionId, mainWindow, override);
  // Task 3 / review-v1 F6：显式 settings 由 buildClaudeLinkSettingsBlock 单一构造，query 与 probe 共用，
  // 经 buildNativeSdkOptionsCore 统一放入 Options（原生 settings 来源——不传 settingSources，SDK 默认
  // 加载 user/project/local）。
  // D1 去重：同一 sessionRow 亦传入 settings 块构造，消除重复读（先读一行，喂给两处消费）。
  const sessionRow = sessionRepo.getSession(sessionId);
  // B-2 strict 门控信号（2026-10-29 H2 收紧）：构造点不再自算 effective overrides——信号源改为
  // settings 块构造内 mergeMcpServersIntoSettings 返回的 overridesHitExisting（钉住优先取值公式
  // 在该 merge 函数内：`sessionRow?.mcpOverrides ?? config.mcpOverrides`，sessionRow 缺省/无行
  // 自然回退全局，与注入链同一 effective overrides，杜绝两处口径漂移）。新口径：effective
  // overrides 中至少一个值==='off' 的键命中三层现存定义才算「接管激活」——孤儿键（外部删除后
  // 残留的纯 'off' 键）不命中现存定义，不再触发 strictMcpConfig、不再静默丢弃引擎原生 MCP 来源
  // （claude.ai 云端 connectors/插件 MCP 恢复加载）；命中定义的禁用键仍 strict=true（「禁用生效」
  // 保底。selftest-mcp-settings I5 新口径钉死、I7 直测返回值、I6 钉形态）。
  const { settings, additionalDirectories, mcpOverridesActive } = buildClaudeLinkSettingsBlock(config, sessionId, opts, thinkingConfig, requestedAlias, override, effectivePermissionMode, sessionRow);
  const options: Record<string, unknown> = buildNativeSdkOptionsCore({
    env: buildSpawnEnv(override),
    exe: resolveExecutable(config.cliPath),
    model: override ? override.modelId : resolveAliasToActualModel(requestedAlias, config.advancedJson),
    thinking: thinkingConfig.thinking,
    effort: thinkingConfig.effort,
    cwd: opts.workingDir || config.workingDirectory || undefined,
    maxTurns: opts.maxTurns,
    permissionMode: effectivePermissionMode as SdkOptions['permissionMode'],
    settings,
    additionalDirectories,
    mcpOverridesActive,
  });
  // 文件引用输出引导（file-linkify 计划 §4-A1）：preset 追加形态——默认基线不动、仅 append 引导块；
  // probe 路径（buildProbeSdkOptions / post-turn /context 探针）不经本函数，天然不注入。
  options.systemPrompt = {
    type: 'preset',
    preset: 'claude_code',
    append: FILE_REF_SYSTEM_PROMPT_APPEND,
  } as SdkOptions['systemPrompt'];
  // 生产 query 特有：流式增量（stream_event）、子 agent 思考透传、统一交互弹窗 hook。
  options.includePartialMessages = true;
  options.forwardSubagentText = true;
  options.canUseTool = createPermissionHandler(sessionId, mainWindow, opts.workingDir || config.workingDirectory || null);
  options.onElicitation = createElicitationHandler(sessionId, mainWindow);
  options.supportedDialogKinds = SUPPORTED_USER_DIALOG_KINDS;
  options.onUserDialog = createUserDialogHandler(sessionId, mainWindow);

  return options;
}

// ── SDKMessage → CliEvent 转换 + 落库 + 推前端 ───────────────────────
// SA-1（turn-projection）：turn_ended 伴生信号发射收口——三终态出口共用（下方 forwardEvent
// 的 result 钩子 / killProcess finishKill 的合成 aborted / runQuery catch 的 error 发射点）。
// durationMs 以投影 startedAt 为主进程权威起点计算；投影无该会话记录时按计划用发射点可得的
// 近似值（result 的 SDK duration_ms）补发，其余终态无近似值则不发。旁路追加：不经
// forwardEvent/persistCliEvent（不落库），直推 CHAT_EVENT，不触碰既有事件流顺序与载荷。
// generation 为事件所属回合代际——与投影代际不符（旧回合迟到终态）时不结算新回合投影。
// P1-G5（2026-10-24 网页运行态同步）加 export：bridge/init.ts 接线为 dispatcher
// emitTurnEndedFor，桥接回合终态同样收口投影（幂等：正常路径 result 已先结算则 no-op）。
export function emitTurnEnded(
  sessionId: string,
  outcome: 'success' | 'error' | 'interrupted',
  generation?: number,
  approxDurationMs?: number,
): void {
  try {
    const snap = getSnapshot(sessionId);
    if (!snap) {
      // 投影无记录（未过 noteTurnStarted 的回合，如 reasoning_replay 直接重发路径）：
      // 仅 result 终态有 SDK duration_ms 可作近似，其余不发（计划允许）。
      if (typeof approxDurationMs === 'number') {
        pushToMainWindow(IPC_CHANNELS.CHAT_EVENT, {
          sessionId,
          event: { type: 'turn_ended', endedAt: Date.now(), durationMs: approxDurationMs, outcome },
        });
      }
      return;
    }
    if (snap.endedAt != null) return; // 已结算：防同回合双终态重复发射
    if (typeof generation === 'number' && snap.generation !== generation) return; // 旧回合迟到终态
    const endedAt = Date.now();
    const durationMs = Math.max(0, endedAt - snap.startedAt); // 短回合/时钟回拨钳到 ≥0
    noteTurnEnded(sessionId, snap.generation, outcome);
    pushToMainWindow(IPC_CHANNELS.CHAT_EVENT, {
      sessionId,
      event: { type: 'turn_ended', endedAt, durationMs, outcome },
    });
  } catch {
    // 伴生信号可丢：发射/投影异常不得阻塞既有终态路径
  }
}

// P1-G5（2026-10-24 网页运行态同步）：桥接回合投影起点——bridge dispatcher 经 TurnEngineDeps
// 注入调用（bridge/init.ts 接线，dispatcher 自身不 import 本模块）。发射形态完全对齐 CHAT_SEND
// 直发发射块（ipc-handlers.ts turn_started 块）：generation 取该会当前 query 代际（spawnForChat
// 已同步建 entry，正常可达）；generation<0 兜底时投影不登记（noteTurnStarted 返 null）、事件照发、
// startedAt 以发射点时钟兜底（A2 语义保持）。try 包裹：投影登记/发射异常不阻塞桥接回合。
// 返回本回合 generation（<0 为兜底值），供 dispatcher 终态透传做代际守卫（P1-1）。
export function noteTurnStartedAndEmit(sessionId: string): number {
  let gen = -1;
  try {
    gen = getCurrentQueryInstance(sessionId) ?? -1;
    const startedAt = noteTurnStarted(sessionId, gen);
    pushToMainWindow(IPC_CHANNELS.CHAT_EVENT, {
      sessionId,
      event: {
        type: 'turn_started',
        startedAt: startedAt ?? Date.now(),
        serverNow: Date.now(),
        turnKind: 'user',
        generation: gen,
      },
    });
  } catch {
    // 伴生信号可丢：异常不阻塞桥接回合（gen 已算出则仍返回已算出值，未算出返回 -1）
  }
  return gen;
}

function forwardEvent(
  sessionId: string,
  mainWindow: BrowserWindow,
  event: CliEvent,
  queryInstance?: number,
): void {
  // 会话已删除：不再落库（messages 表已被级联删空，INSERT 会触发外键失败回滚，
  // 反复同步失败阻塞主进程事件循环，导致所有输入框失效）。事件也不必推前端
  //（前端 activeSession 已切走/置 null，handleEvent 守卫也会丢弃）。
  if (!isSessionActive(sessionId)) return;
  touchActivityFromEvent(sessionId, event);
  try {
    pushToMainWindow(IPC_CHANNELS.CHAT_EVENT, { sessionId, event });
  } catch {
    // webContents 可能已销毁（窗口关闭），忽略
  }
  // SA-1（turn-projection）：流式投影旁路挂点——全部经 forwardEvent 的事件在推送后单点喂给
  // 投影缓存（纯内存累积，不参与落库；try 隔离，投影异常不得阻塞转发/落库链）。
  try {
    noteTurnEvent(sessionId, event);
  } catch {
    // 投影是可丢缓存：异常静默忽略
  }
  // P3（turn-file-changes 计划 §4-P3）：checkpoint 记录器旁路——写文件类工具的 tool_use /
  // tool_result 事件喂给记录器（内部全 try/catch 吞错；此处再独立 try 隔离，异常不得阻塞转发/落库链）。
  try {
    noteCheckpointEvent(sessionId, event);
  } catch {
    // checkpoint 可丢：异常静默忽略
  }
  try {
    persistCliEvent(sessionId, event);
  } catch (err) {
    logger.error(`Failed to persist SDK event [${sessionId}]`, err);
  }
  // A1 迟到事件代际守卫伞（2026-11-15-eight-issues-batch）：事件所属代际 ≠ 该会话当前
  // entry 代际（或当前已无 entry）→ 该 result 的全部「会话级副作用」丢弃（下方两块）；
  // 消息透传/落库（上方 pushToMainWindow/persistCliEvent/noteTurnEvent/noteCheckpointEvent）
  // 不受门影响，维持既有行为。queryInstance 缺省的合成事件（当前无 result 形态发射点，
  // :654/:724/:4034 均为 system 事件）不设门——门只在「能确证代际」时收窄，防误伤未来合成路径。
  // 与 emitTurnEnded :1307-1308 既有代际守卫同口径；与 :1357 isSessionActive 既有守卫叠加
  // 独立、无共享状态（契约第 6 条）。纵深防御注记：runQuery for-await 循环顶已有
  // isCurrentEntry break（旧流迟到事件通常到不了本函数），本门防后续 await 插入撕开窗口。
  const currentEntryAtHook = entries.get(sessionId);
  const resultGenerationStale =
    event.type === 'result' &&
    typeof queryInstance === 'number' &&
    (currentEntryAtHook == null || currentEntryAtHook.queryInstance !== queryInstance);
  // 失焦完成通知：仅真实成功 result 触发（isSuccessfulCliResult 与 renderer 绿灯同一判定）。
  // 放在事件已推送并尝试落库之后，避免通知先于聊天内容出现；同步快速返回、不 await、
  // 不触碰 activeSessions 生命周期。窗口聚焦/已销毁、错误/中断/aborted/API retry 终态均不通知。
  // 已删除会话因上方 isSessionActive 守卫提前 return，不会弹陈旧通知。
  // A1：旧代际迟到 result 不得弹完成通知（!resultGenerationStale 受门）。
  if (event.type === 'result' && isSuccessfulCliResult(event) && !resultGenerationStale) {
    notifySessionCompleted(mainWindow, sessionId);
    // P4-A（计划 2026-10-24-web-sync §3.2.2-2）：回复结束自动重试命名——与失焦通知完全同点位、
    // 同「不阻塞业务」原则（同步调用不 await、异常吞噬）。内部自带闸序：仅可升级名源
    //（slot/first_input）+ 尝试预算 <3 + 无在飞分析才动作；custom/generated 会话 no-op。
    // 行为变化（有意，计划 §3.2.2-3）：此前仅渲染层首条 user 消息触发命名，本边沿使
    // 「首轮失败后继续对话」「无渲染层触发者的回合」也会被升级命名。
    try {
      maybeRetrySessionNaming(sessionId);
    } catch {
      // 同通知原则：不阻塞业务
    }
  }
  // v3 队列调度中央钩子：result 是回合结束的权威信号（到达时进程可能尚未退出，
  // 绝不以进程存在性做守卫）。三态映射后交引擎状态机分派（arm/halt，幂等闸在引擎内）。
  // try 包裹沿周围风格：调度收口异常不得阻塞事件循环。
  // A1：旧代际迟到 result 不得触发队列 noteTurnOutcome/haltQueue 与 knownOutcome 写入
  //（!resultGenerationStale 受门，契约第 1 条——hookEntry 取到新 entry 时会记入旧回合
  // outcome → haltQueue 误熔断全部 pending）。emitTurnEnded 位于本门块内（随 result 门
  // !resultGenerationStale 收窄调用）；其内部自带 endedAt 幂等 + 代际门（:1308-1309）兜底
  // 迟到终态，行为与契约等价（R4-4 注释如实化——原「留在门外」与代码不符，代码零改动）。
  if (event.type === 'result' && !resultGenerationStale) {
    const outcome = isSuccessfulCliResult(event) ? 'success' : isAbortedCliResult(event) ? 'interrupted' : 'error';
    // hb12-P2-2：result 权威终态落 entry（exit 兜底据此让位，不按退出码重结算）。
    const hookEntry = entries.get(sessionId);
    if (hookEntry && !hookEntry.knownOutcome) hookEntry.knownOutcome = outcome;
    try {
      noteTurnOutcome(sessionId, outcome, mainWindow);
    } catch (err) {
      logger.error(`queue noteTurnOutcome failed [${sessionId}]`, err);
    }
    // SA-1（turn-projection）：result 终态 → turn_ended 伴生信号（旁路追加不落库；durationMs
    // 由投影 startedAt 权威计算，投影无记录时用 SDK duration_ms 近似补发）。
    emitTurnEnded(sessionId, outcome, queryInstance ?? entries.get(sessionId)?.queryInstance, event.duration_ms);
  }
  // 上下文用量：message/result 的 usage 是「本轮 turn usage」（input + cache），**不是当前窗口已用**。
  // 黑盒证据（run-2026-08-21-205616）：turn usage 可高达 104k 而当前窗口仅 40.1k，二者不相等。
  // 因此这里只发 turn usage 分解 + 容量，source=estimated-turn-usage；当前窗口主值由
  // refreshContextSnapshot（init 后 query 存活期调 getContextUsage）单独下发 runtime-live。
  // review-v3 High-2：payload 必须带 queryGeneration（事件产生回合的代际）。queryInstance 由
  // runQuery 循环内调用方传入（事件真正所属的 entry）；缺省回落 entries.get（合成事件路径），
  // 再缺省 -1 —— renderer 已知代际时 -1 会被拒收，天然挡住旧回合迟到 usage 覆盖新状态。
  const usage = (event as { usage?: Record<string, unknown> }).usage;
  if (usage && (event.type === 'message' || event.type === 'result')) {
    const turnInputTokens = extractContextTokens(usage as never);
    const turnOutputTokens = (usage as { output_tokens?: number }).output_tokens ?? 0;
    if (turnInputTokens > 0 || turnOutputTokens > 0) {
      const modelUsage = (event as { modelUsage?: Record<string, { contextWindow?: number }> }).modelUsage;
      const realWindow =
        modelUsage && typeof modelUsage === 'object'
          ? Object.values(modelUsage)[0]?.contextWindow ?? undefined
          : undefined;
      // hb13-v B7（F-2 / hb10-CTX-08 主进程面）：estimated 源「只增不减」——realWindow 缺失时
      // readContextWindow 兜底值（未配覆盖的 1M 模型=200k）不得缩水 DB 已持久化的更大真实窗口
      //（否则重启后列表/预填分母被拉低）；realWindow 存在仍允许缩小=modelUsage 精确化。
      // 下发 payload 与 updateLastContextWindow 落库同用守卫后的 windowSize。
      let windowSize = realWindow ?? readContextWindow(entries.get(sessionId));
      if (!realWindow) {
        try {
          const persisted = sessionRepo.getSession(sessionId)?.lastContextWindow;
          if (typeof persisted === 'number' && persisted > windowSize) windowSize = persisted;
        } catch {
          /* ignore */
        }
      }
      const payload: ContextStatsPayload = {
        sessionId,
        queryGeneration: queryInstance ?? entries.get(sessionId)?.queryInstance ?? -1,
        refreshedAt: Date.now(),
        samplePhase: null,
        // 旧字段：inputTokens 语义降级为 turn usage（兼容旧 renderer），不再驱动当前窗口圆环。
        inputTokens: turnInputTokens,
        outputTokens: turnOutputTokens,
        windowSize,
        model: null,
        // 新 canonical 字段：当前窗口主值缺失（turn usage 不是当前窗口）。
        currentContextUsedTokens: null,
        contextWindowCapacityTokens: windowSize,
        currentContextUsedPercent: null,
        currentContextRemainingTokens: null,
        currentContextRemainingPercent: null,
        turnInputTokens,
        turnCacheReadTokens: (usage as { cache_read_input_tokens?: number }).cache_read_input_tokens ?? 0,
        turnCacheCreationTokens: (usage as { cache_creation_input_tokens?: number }).cache_creation_input_tokens ?? 0,
        turnOutputTokens,
        source: 'estimated-turn-usage',
        freshness: 'estimated',
        consistency: 'unavailable',
        diagnostic: '仅本轮 turn usage，无当前窗口快照',
      };
      // hb10-ENG-02（收窄）：包 try 对齐同文件其他 send——窗口销毁（webContents 已
      // destroyed）时此裸 send 抛错会劫持 result 分支/回滚成功发送的调用链。
      try {
        pushToMainWindow(IPC_CHANNELS.CONTEXT_UPDATE, payload);
      } catch (err) {
        logger.warn(`Failed to send turn-usage CONTEXT_UPDATE [${sessionId}] ${err instanceof Error ? err.message : String(err)}`);
      }
      // 缓存最近一次 turn usage 供诊断，但不再把它当当前窗口持久化。
      sessionContextStats.set(sessionId, {
        inputTokens: turnInputTokens,
        outputTokens: turnOutputTokens,
        windowSize,
      });
      try {
        // 只持久化真实窗口容量（provenance），turn usage 不写入 last_context_tokens。
        sessionRepo.updateLastContextWindow(sessionId, windowSize);
      } catch (err) {
        logger.warn(`Failed to persist last context window [${sessionId}] ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
  // 问题 4：检测 CC 自动压缩事件（system + subtype 'compact_boundary'）。
  // 压缩事件本身不带 usage。review-v2 High#3：compactedJustNow 成功标记**不得**在此边界事件
  // 上携带——边界只表示「压缩刚发生」，fresh 快照尚未确认。这里只发 pending（清除旧状态），
  // 成功横幅改由 compact_result: success 后 getContextUsage 成功返回 fresh 快照时附加。
  const compaction = detectCompaction(event);
  if (compaction) {
    // compact metadata display：boundary 到达即存账单（含当回合代际），供随后 compactedJustNow
    // payload（refresh 与 post-turn 探针）按同代际挂载。queryInstance 与现有 pending payload 同源。
    sessionCompactMeta.set(sessionId, {
      ...compaction,
      queryInstance: queryInstance ?? entries.get(sessionId)?.queryInstance ?? -1,
      ts: Date.now(),
    });
    const lastStats = sessionContextStats.get(sessionId);
    const payload: ContextStatsPayload = {
      sessionId,
      // review-v3 High-2：压缩边界 pending 同样带代际，迟到压缩事件不得污染新回合状态。
      queryGeneration: queryInstance ?? entries.get(sessionId)?.queryInstance ?? -1,
      refreshedAt: Date.now(),
      samplePhase: null,
      inputTokens: lastStats?.inputTokens ?? 0,
      outputTokens: lastStats?.outputTokens ?? 0,
      windowSize: lastStats?.windowSize ?? readContextWindow(entries.get(sessionId)),
      model: null,
      // 压缩后当前窗口值未知，禁止沿用 stale turn usage 冒充 fresh 快照；不发 compactedJustNow。
      currentContextUsedTokens: null,
      contextWindowCapacityTokens: lastStats?.windowSize ?? null,
      currentContextUsedPercent: null,
      currentContextRemainingTokens: null,
      currentContextRemainingPercent: null,
      turnInputTokens: null,
      turnCacheReadTokens: null,
      turnCacheCreationTokens: null,
      turnOutputTokens: null,
      source: 'unavailable',
      freshness: 'pending',
      consistency: 'unavailable',
      diagnostic: '压缩完成，等待 fresh 快照',
    };
    try {
      pushToMainWindow(IPC_CHANNELS.CONTEXT_UPDATE, payload);
    } catch {
      // webContents 可能已销毁（窗口关闭），忽略
    }
  }
}

// ── runtime 当前窗口快照（Task 8）：query 存活期（streaming 中）调 query.getContextUsage() ──
// 黑盒证据（run-2026-08-21-205616）：getContextUsage().totalTokens 是当前窗口已用（与 /context 一致）。
// SDK 时序铁律（sdk.mjs）：getContextUsage 是 control_request，须在 query 存活期完成；一旦 for-await
// 循环在 result 后 return，SDK 生成器的 finally 会 cleanup() 并拒绝所有 pending control response
// （"Query closed before response received"）。因此只能在 SDK 生成器 return（cleanup）之前调用：
// init 后 fire-and-forget，或 result 分支内、循环 return 前 await（post-turn 相位）。
// 短命令 query 关闭太快仍可能失败 → 落到 pending（契约允许），长 turn 能拿到。
const contextRefreshGeneration = new Map<string, number>();
const CONTEXT_REFRESH_TIMEOUT_MS = 5000;
// P2 mid-turn：回合中途轮询的节流与值变化门限常量（docs/.../2026-08-22-mid-turn-context-refresh.md §5.2）。
const MID_TURN_THROTTLE_MS = 8000;
const MID_TURN_USED_DELTA_THRESHOLD = 1000;
const MID_TURN_PCT_DELTA_THRESHOLD = 0.5;
// per-session 节流状态：lastInitiatedAt 记录上次「发起」时刻（失败后靠它防立即重试刷屏，
// 成功路径再叠加 sessionRuntimeSnapshot.capturedAt 判定）；inFlight 保证同一时刻仅一个在途。
const midTurnRefreshState = new Map<string, { lastInitiatedAt: number; inFlight: boolean }>();

// 刷新熔断器（2026-09-06 根因：CLI get_context_usage 依赖上游 count_tokens，渠道不支持/
// 按请求体贴签 404 时 CU 4-21s+ 不落定，5s 预算必爆。连续超时达到阈值后暂停发起，省掉
// 每回合 3 相位 × 5s 的无效等待与 debug 刷屏；cooldown 过后自然半开重探，成功即关闭。
// 会话删除经 markSessionDeleted → contextRefreshBreaker.delete 清口（hb12-ENG-03）；
// 非删除的会话切换不清理（key 驻留可忽略）——挂 deleteEntry 会把跨回合 streak 清零，
// 使轻短回合永远凑不满阈值，熔断失效。）
const CONTEXT_REFRESH_BREAKER_THRESHOLD = 3;
const CONTEXT_REFRESH_BREAKER_COOLDOWN_MS = 10 * 60 * 1000;
const contextRefreshBreaker = new Map<string, { streak: number; openedAt: number | null; modelId: string | null }>();

// 读取与指定 query 代际匹配的压缩账单（compact metadata display）。代际不符/字段缺失 → null，
// 调用方不挂载任何字段（payload 其余部分与现状逐字节一致）。
function resolveCompactMetaForQuery(sessionId: string, queryInstance: number): CompactionResult | null {
  const meta = sessionCompactMeta.get(sessionId);
  if (!meta || meta.queryInstance !== queryInstance) return null;
  return meta;
}

// 构造「同代际压缩账单」的 payload 附加字段：只有 compactedJustNow 成立、账单存在且代际一致时才挂。
function compactMetaPayloadFields(
  sessionId: string,
  queryInstance: number,
  opts: { compactedJustNow?: boolean },
): {
  compactFromTokens?: number;
  compactToTokens?: number;
  compactDroppedTokens?: number;
  compactDurationMs?: number;
  compactTrigger?: string;
} {
  if (!opts.compactedJustNow) return {};
  const meta = resolveCompactMetaForQuery(sessionId, queryInstance);
  if (!meta) return {};
  const out: {
    compactFromTokens?: number;
    compactToTokens?: number;
    compactDroppedTokens?: number;
    compactDurationMs?: number;
    compactTrigger?: string;
  } = {};
  if (typeof meta.fromTokens === 'number') out.compactFromTokens = meta.fromTokens;
  if (typeof meta.toTokens === 'number') out.compactToTokens = meta.toTokens;
  if (typeof meta.droppedTokens === 'number') out.compactDroppedTokens = meta.droppedTokens;
  if (typeof meta.durationMs === 'number') out.compactDurationMs = meta.durationMs;
  if (typeof meta.trigger === 'string') out.compactTrigger = meta.trigger;
  return out;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('context refresh timeout')), ms);
  });
  // 主 promise 先 settle 时清掉定时器，避免 5s 定时器无谓驻留（每 turn 一次的小泄漏）。
  return Promise.race([p, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

// 熔断开启判定：openedAt 非空、模型身份未变且仍在 cooldown 窗口内。模型已切换 → 视作关闭
// （后续 recordContextRefreshTimeout 会按新 modelId 重置 streak），新模型立即可探。
function isContextRefreshBreakerOpen(sessionId: string, modelId: string | null): boolean {
  const bk = contextRefreshBreaker.get(sessionId);
  if (!bk || bk.openedAt == null) return false;
  if (bk.modelId !== modelId) return false; // 模型已切换 → 视作关闭（后续记录会重置）
  return Date.now() - bk.openedAt < CONTEXT_REFRESH_BREAKER_COOLDOWN_MS;
}

// 真超时（context refresh timeout）记账；「Query closed before response received」等回合
// 生命周期伴生错误在调用侧守卫拦截，不进这里。重开条件必须允许「cooldown 到期后重探失败
// 再次进入退避」：仅判 openedAt == null 会使 openedAt 恒非 null、熔断器在首个 10 分钟窗口
// 后永久失活（审计 MAJOR-1 修订）。
function recordContextRefreshTimeout(sessionId: string, modelId: string | null): void {
  const bk = contextRefreshBreaker.get(sessionId);
  const cur = bk && bk.modelId === modelId ? bk : { streak: 0, openedAt: null, modelId };
  cur.streak += 1;
  cur.modelId = modelId;
  if (cur.streak >= CONTEXT_REFRESH_BREAKER_THRESHOLD
    && (cur.openedAt == null || Date.now() - cur.openedAt >= CONTEXT_REFRESH_BREAKER_COOLDOWN_MS)) {
    cur.openedAt = Date.now();
    logger.info(`[${sessionId}] 上下文刷新连续超时 ${cur.streak} 次，进入 ${Math.round(CONTEXT_REFRESH_BREAKER_COOLDOWN_MS / 60000)} 分钟退避（疑似当前模型渠道 count_tokens 不可用）`);
  }
  contextRefreshBreaker.set(sessionId, cur);
}

// CU 成功即删键：半开重探成功关闭熔断，下一回合恢复正常三相位刷新。
function recordContextRefreshSuccess(sessionId: string): void {
  contextRefreshBreaker.delete(sessionId);
}

async function refreshContextSnapshot(
  sessionId: string,
  _mainWindow: BrowserWindow,
  entry: SessionEntry,
  query: Query,
  opts: { compactedJustNow?: boolean; samplePhase: ContextSamplePhase; onFreshSent?: () => void } = { samplePhase: 'query-start' },
): Promise<void> {
  if (!isSessionActive(sessionId)) return;
  // 绑定本次刷新的身份：queryInstance（entry 内单调递增）+ query 引用 + generation。
  // 旧 query A 的迟到结果不得覆盖已被 query B 替换的当前状态。
  const gen = (contextRefreshGeneration.get(sessionId) ?? 0) + 1;
  contextRefreshGeneration.set(sessionId, gen);
  const queryInstance = entry.queryInstance;
  const bkOpen = isContextRefreshBreakerOpen(sessionId, entry.resolvedModel ?? null);
  // 熔断开启：非 post-turn 相位静默跳过（无 payload，与超时后无 payload 等效，省 5s 等待）。
  if (bkOpen && opts.samplePhase !== 'post-turn') return;
  try {
    // post-turn 在熔断期不发 CU，直接借道下方 catch 走方案 B（stale + 退避诊断），省 5s await。
    if (bkOpen) throw new Error('context refresh breaker open');
    const cu = await withTimeout(query.getContextUsage(), CONTEXT_REFRESH_TIMEOUT_MS);
    recordContextRefreshSuccess(sessionId);
    // 身份守卫（review-v2 High#2）：旧 query 的异步结果不得发送/持久化。四重校验：
    //   1) 会话仍存活；
    //   2) 当前 entry 仍是发起刷新的 entry（query A 被替换为 query B 时，entries.get 已指向新 entry）；
    //   3) 当前 entry.query 仍是发起刷新的 query（query 被清空/替换即失效）；
    //   4) generation 未变（期间无新刷新启动）。
    if (!isSessionActive(sessionId)) return;
    if (opts.samplePhase === 'post-turn') {
      // post-turn 相位在占坑释放（deleteEntry+emitExit 与 result 推送同序列，见 runQuery result 分支）
      // 之后恢复执行：entries.get 为空属正常，不得据此拦截；但 entries 已指向新 entry（快照 await
      // 期间新回合已插入）→ 让位，旧回合快照不得覆盖新回合状态。中断收口（killProcess → aborting）
      // 后快照无意义。其余相位（query-start/mid-turn/post-compaction）entry 必仍在 entries 且
      // running，走原守卫语义不变。
      const currentEntry = entries.get(sessionId);
      if (currentEntry && currentEntry !== entry) return;
      if (entry.state === 'aborting') return;
    } else {
      if (entries.get(sessionId) !== entry) return;
      if (entry.state !== 'running') return;
    }
    if (entry.query !== query) return;
    if ((contextRefreshGeneration.get(sessionId) ?? 0) !== gen) return;
    if (entry.queryInstance !== queryInstance) return;
    const used = deriveCurrentContextUsed({
      contextUsedTokens:
        typeof cu.totalTokens === 'number' && Number.isFinite(cu.totalTokens) ? cu.totalTokens : null,
      inputTokens: null,
      cachedInputTokens: null,
    });
    const capacity =
      typeof cu.rawMaxTokens === 'number' && cu.rawMaxTokens > 0
        ? cu.rawMaxTokens
        : typeof cu.maxTokens === 'number' && cu.maxTokens > 0
          ? cu.maxTokens
          : null;
    const pct = typeof cu.percentage === 'number' && Number.isFinite(cu.percentage) && cu.percentage >= 0 && cu.percentage <= 100
      ? cu.percentage
      : null;
    // review-v2 Blocker：缓存 runtime 当前窗口快照，供 /context 原生输出 reconcile 对账。
    // review-v3 High-1：快照必须携带产生它的 query 代际（queryInstance）与捕获时刻——
    // /context reconcile 只认同代快照，旧回合数字不得到新回合对账（详见 isRuntimeSnapshotForQuery）。
    // review-v4 High-1：samplePhase 标记采样阶段——query-start 基线 / mid-turn 中途 / post-turn 回合末 / post-compaction。
    const prevSnapshot = sessionRuntimeSnapshot.get(sessionId) ?? null;
    if (used != null && capacity != null) {
      sessionRuntimeSnapshot.set(sessionId, {
        usedTokens: used,
        capacityTokens: capacity,
        percentage: pct,
        queryInstance,
        capturedAt: Date.now(),
        samplePhase: opts.samplePhase,
      });
    }
    // P2 mid-turn 值变化门限（防 IPC 刷屏）：used 变化 < 1000 且 percentage 变化 < 0.5 时，
    // 快照已更新（最新值已缓存供后续对账），但跳过 payload 发送——中途高频轮询不淹没 renderer。
    // 仅对同代 mid-turn 快照与上一同代快照比较；query-start 基线/首次 mid-turn 无 prev 可比，正常发送。
    if (opts.samplePhase === 'mid-turn' && prevSnapshot != null && prevSnapshot.queryInstance === queryInstance && used != null && prevSnapshot.usedTokens != null) {
      const usedDelta = Math.abs(used - prevSnapshot.usedTokens);
      const pctDelta = pct != null && prevSnapshot.percentage != null ? Math.abs(pct - prevSnapshot.percentage) : Number.POSITIVE_INFINITY;
      if (usedDelta < MID_TURN_USED_DELTA_THRESHOLD && pctDelta < MID_TURN_PCT_DELTA_THRESHOLD) {
        logger.info(`[${sessionId}] mid-turn 值变化低于门限（Δused=${usedDelta}, Δpct=${pctDelta}），跳过 payload 发送`);
        return;
      }
    }
    const lastStats = sessionContextStats.get(sessionId);
    const payload: ContextStatsPayload = {
      sessionId,
      // review-v3 High-2：runtime 快照 payload 带本回合代际与捕获时刻。
      queryGeneration: queryInstance,
      refreshedAt: Date.now(),
      samplePhase: opts.samplePhase,
      inputTokens: lastStats?.inputTokens ?? 0,
      outputTokens: lastStats?.outputTokens ?? 0,
      windowSize: capacity ?? lastStats?.windowSize ?? readContextWindow(entry),
      model: entry.resolvedModel,
      currentContextUsedTokens: used,
      contextWindowCapacityTokens: capacity,
      currentContextUsedPercent: pct,
      currentContextRemainingTokens: used != null && capacity != null && capacity >= used ? capacity - used : null,
      currentContextRemainingPercent: pct != null ? Math.max(0, 100 - pct) : null,
      // runtime 快照不带 turn usage 分解：显式 null（Medium-2 契约），renderer 侧保留 last-known。
      turnInputTokens: null,
      turnCacheReadTokens: null,
      turnCacheCreationTokens: null,
      turnOutputTokens: null,
      source: used != null ? 'runtime-live' : 'unavailable',
      freshness: used != null ? 'fresh' : 'pending',
      consistency: 'unavailable',
      diagnostic: used != null ? null : 'runtime 当前窗口快照缺失',
      // review-v2 High#3：compactedJustNow 只在 fresh 快照到达时附加（used != null），
      // pending/失败不得携带成功标记。compact metadata display：同代账单字段一并挂载（全可选）。
      ...(opts.compactedJustNow && used != null
        ? { compactedJustNow: true, ...compactMetaPayloadFields(sessionId, queryInstance, opts) }
        : {}),
    };
    try {
      pushToMainWindow(IPC_CHANNELS.CONTEXT_UPDATE, payload);
    } catch {
      // webContents 已销毁，忽略
    }
    // P2-9：带 compactedJustNow 的 fresh payload 已实际送达 renderer——通知调用方（双横幅
    // 防重：本回合即时 fresh 已送，探针 fresh 不再携带成功标记）。仅在真正发送成功标记时触发。
    if (opts.compactedJustNow && used != null) {
      // X18（R04-F1）：同一触发点同步 entry 镜像——killProcess 等非 result 出口读 entry 判定
      // 双横幅防重（runQuery 回调字面量被 P2-9 契约钉住，镜像收敛在此单一触发点，二者恒同步）。
      entry.postCompactionFreshSent = true;
      opts.onFreshSent?.();
    }
    if (capacity != null) {
      try {
        sessionRepo.updateLastContextWindow(sessionId, capacity);
      } catch (err) {
        logger.warn(`Failed to persist last context window [${sessionId}] ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    // OPT-5：post-turn runtime 快照成功也持久化 last_context_used——此前只有官方探针写 DB，
    // CU 通道健康（runtime-live 成功）的环境下探针被跳过/失败时，重启预填拿不到本次精确值。
    // 探针成功仍照写（幂等，后写覆盖）；used 或 capacity 缺失不写。
    if (opts.samplePhase === 'post-turn' && used != null && capacity != null) {
      try {
        sessionRepo.updateLastContextUsed(sessionId, used, capacity, Date.now());
      } catch (err) {
        logger.warn(`Failed to persist last context used [${sessionId}] ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  } catch (e) {
    // getContextUsage 失败（query 已关闭/超时等）→ 只记诊断，不阻塞 turn completion。
    // F4（验收 review）：mid-turn 超时降级 debug——CLI 生成中不回控制请求 ACK（R6 实测
    // 同因），该相位超时是常态而非异常。
    // context-circle-v2 D3：query-start/post-turn 一并降 debug（对齐 bbc9388 的 mid-turn
    // 先例）——SDK 控制通道在本机当前 CLI 状态下已死（08-29 实证 90s 无响应），三相位
    // 快照超时是固有遥测而非异常，warn 级每回合 4-8 条刷屏误导排障；stale 降级语义
    // （下方方案 B payload）保持不变。
    // 熔断记账（2026-09-06）：只把真超时计入连续 streak；「Query closed before response
    // received」是回合生命周期伴生（SDK cleanup 拒在途控制请求），快速短回合会误开熔断，不算。
    if (e instanceof Error && e.message === 'context refresh timeout') {
      recordContextRefreshTimeout(sessionId, entry.resolvedModel ?? null);
    }
    logger.debug(`[${sessionId}] refreshContextSnapshot 失败（${opts.samplePhase}）：${e instanceof Error ? e.message : String(e)}`);
    // review-v4 High-1 方案 B：post-turn 快照不可得时必须显式降级 stale + diagnostic——
    // 禁止回合结束后仍保留 query-start 快照的 fresh 语义冒充当前值。renderer 收到 stale 后
    // 保留 last-known 数字但 freshness 降级（ContextButton 明示非实时）。仅对仍是当前 entry 的
    // 会话发送（身份守卫与成功路径一致）。
    // post-turn 相位：占坑已释放（entries.get 为空属正常，见 runQuery result 分支时序），
    // 仅当新回合已插入（entries 指向别的 entry）才让位不发。
    const currentEntry = entries.get(sessionId);
    if (opts.samplePhase === 'post-turn' && isSessionActive(sessionId) && (!currentEntry || currentEntry === entry)) {
      const lastSnapshot = sessionRuntimeSnapshot.get(sessionId) ?? null;
      const lastPhase = isRuntimeSnapshotForQuery(lastSnapshot, entry.queryInstance) ? lastSnapshot!.samplePhase : null;
      const fallback = postTurnFallbackTerminal(
        lastPhase,
        // 熔断期借道 throw 进来的：诊断行带退避注记与自助验证指引（审计 MINOR-2：止于「可用 curl
        // 验证」，不写环境相关 URL 字面量）。非熔断超时（如 query 关闭伴生）不带注记，文案不变。
        bkOpen
          ? `上下文刷新熔断中（连续超时 ≥${CONTEXT_REFRESH_BREAKER_THRESHOLD} 次，${Math.round(CONTEXT_REFRESH_BREAKER_COOLDOWN_MS / 60000)} 分钟后自动重试；可用 curl 验证当前模型渠道 count_tokens 可用性）`
          : undefined,
      );
      const lastStats = sessionContextStats.get(sessionId);
      // P3-10：兜底容量优先取缓存中最新 runtime 快照的 capacityTokens（通常为本回合 mid-turn
      // 成功时的真实窗口值；不校验代际，熔断期可能来自上一回合，容量跨回合一般不变）；
      // lastStats.windowSize 是别名推导的静态兜底，未设别名的模型会偏小，把 canonical 窗口
      // 覆盖缩小。无任何快照时维持现值。
      const runtimeCapacity = lastSnapshot != null ? lastSnapshot.capacityTokens : null;
      const payload: ContextStatsPayload = {
        sessionId,
        queryGeneration: entry.queryInstance,
        refreshedAt: Date.now(),
        samplePhase: null,
        inputTokens: lastStats?.inputTokens ?? 0,
        outputTokens: lastStats?.outputTokens ?? 0,
        windowSize: lastStats?.windowSize ?? readContextWindow(entry),
        model: entry.resolvedModel,
        currentContextUsedTokens: null,
        contextWindowCapacityTokens: runtimeCapacity ?? lastStats?.windowSize ?? null,
        currentContextUsedPercent: null,
        currentContextRemainingTokens: null,
        currentContextRemainingPercent: null,
        turnInputTokens: null,
        turnCacheReadTokens: null,
        turnCacheCreationTokens: null,
        turnOutputTokens: null,
        source: fallback.source,
        freshness: fallback.freshness,
        consistency: 'unavailable',
        diagnostic: fallback.diagnostic,
      };
      try {
        pushToMainWindow(IPC_CHANNELS.CONTEXT_UPDATE, payload);
      } catch {
        // webContents 已销毁，忽略
      }
    }
  }
}

// ── P2 mid-turn：回合中途轮询（docs/.../2026-08-22-mid-turn-context-refresh.md §5.2）──
// 事件驱动（不建定时器，避免 timer 泄漏）：assistant 落地 / tool_result 转发后调用。
// 节流：距上次「发起」≥ 8s 才发起；同一时刻仅一个在途（inFlight）。fire-and-forget（void），
// 绝不 await——不阻塞事件循环。失败静默（refreshContextSnapshot 内部已降为 logger.debug，本
// helper 的兜底 catch 为 logger.warn），无兜底 payload（中途失败下一事件还会再试，与 post-turn 不同）。
function maybeMidTurnRefresh(
  sessionId: string,
  mainWindow: BrowserWindow,
  entry: SessionEntry,
  query: Query,
): void {
  // 同步身份守卫：仅当前 running entry 且 query 存活才发起。旧 query 的迟到事件不会触发。
  if (!isSessionActive(sessionId)) return;
  if (entries.get(sessionId) !== entry) return;
  if (entry.query !== query) return;
  if (entry.state !== 'running') return;
  const now = Date.now();
  const st = midTurnRefreshState.get(sessionId);
  // 节流：距上次发起 < 8s 不再发起（先查「上次发起时间」，避免 refreshContextSnapshot 的
  // generation bump 使上一个在途结果作废时反复重发）。
  if (st && now - st.lastInitiatedAt < MID_TURN_THROTTLE_MS) return;
  // 单飞：同一时刻仅一个在途。
  if (st?.inFlight) return;
  midTurnRefreshState.set(sessionId, { lastInitiatedAt: now, inFlight: true });
  void refreshContextSnapshot(sessionId, mainWindow, entry, query, { samplePhase: 'mid-turn' })
    .catch((e) => {
      logger.warn(`[${sessionId}] mid-turn 刷新失败：${e instanceof Error ? e.message : String(e)}`);
    })
    .finally(() => {
      const cur = midTurnRefreshState.get(sessionId);
      if (cur) cur.inFlight = false;
    });
}

// ── post-turn 官方 /context 探针（本计划）────────────────────────────
// 回合真实结束后 fire-and-forget 起 `claude.exe -p "/context" --resume <sid>
// --no-session-persistence` 子进程（§0 实测：零 API、不污染 transcript；耗时实测地板 13-21s，
// 见下方预算说明），
// 拿回合末精确占用。报告经共享 parseNativeContextReport 解析，发一条
// source='native-context' + freshness='fresh' + samplePhase='post-turn' 的 canonical
// payload（带原回合代际）。成功时 UI 终态升级为精确 fresh；失败时维持既有 stale 兜底
// ——探针是增强，不是替换。per-session「可打断单飞」：每个回合结束都起新探针，旧探针在飞则
// 直接 kill（其结果必然过时——新回合已发生），用 generation 区分批次；状态随会话删除收口清理。
// 不用固定冷却：回合结束是低频事件，固定 10s 冷却会让快速连发时后续回合漏探、终态停留 stale。
// 预算 45s（context-circle-v2 D2）：实测地板 13-21s（2026-09-02 复跑 E1=13s/E2=18s，计划 session
// 上午 16.8/20.7s；地板在 skills 扫描/启动加载，与有无映射无关）——旧值 10s 必然超时，
// 是圆圈长期空/不更新的第一主因。45s 覆盖地板 2 倍余量；超时仍走既有 kill+不发 payload 路径。
const POST_TURN_PROBE_TIMEOUT_MS = 45_000;
interface PostTurnProbeState {
  child: ReturnType<typeof spawn> | null;
  generation: number;
}
const postTurnProbeState = new Map<string, PostTurnProbeState>();

// 回合连接快照（连接加固 Task 6）：buildSdkOptions 在回合起点解析出的连接覆盖，
// post-turn 探针复用它，保证「探针环境 === 产生该上下文的回合环境」（用户在回合中
// 切换供应商时，探针不再漂到新连接上）。null 是有意义值（库空走老链），用 has() 区分。
const sessionLastTurnOverride = new Map<string, ResolvedSessionOverride | null>();
// 会话上一回合的生效连接（漂移检测用）：跨回合变化时落库一条 system 提示。
// hb12-PRV-03：增 providerId——仅按 providerName 比对区分不了同名供应商。
const sessionLastEffective = new Map<string, { providerName: string | null; modelId: string | null; providerId: string | null }>();

// 从 stream-json 输出提取 /context 报告原文：assistant 事件的 message.content[].text
// 拼接（F1 嵌套位置），result.result 作兜底源。
function extractProbeText(out: string): string {
  const texts: string[] = [];
  for (const line of out.split('\n')) {
    const l = line.trim();
    if (!l) continue;
    let ev: Record<string, unknown>;
    try {
      ev = JSON.parse(l) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (ev.type === 'assistant') {
      const content = (ev.message as { content?: unknown[] } | undefined)?.content;
      if (Array.isArray(content)) {
        for (const c of content) {
          if (c && typeof (c as { text?: unknown }).text === 'string') {
            texts.push((c as { text: string }).text);
          }
        }
      }
    } else if (ev.type === 'result' && typeof ev.result === 'string') {
      texts.push(ev.result as string);
    }
  }
  return texts.join('\n');
}

async function runPostTurnContextProbe(
  sessionId: string,
  _mainWindow: BrowserWindow,
  probeInstance: number,
  cliSessionId: string,
  opts: { compactedJustNow?: boolean },
  generation: number,
): Promise<void> {
  let exe: string | undefined;
  let cwd: string | undefined;
  let env: Record<string, string>;
  try {
    const config = getConfig();
    exe = resolveExecutable(config.cliPath);
    if (!exe) {
      logger.debug(`[${sessionId}] post-turn 探针：本地 Claude Code 不可用，跳过`);
      return;
    }
    // 环境同源（计划 Task 2 Step 1）：从 DB 读会话配置，与生产 query 同一 env/cwd，
    // 保证 --resume 命中同一会话（CLAUDE_CONFIG_DIR/CLAUDE_HOME/凭据/模型映射一致）。
    const session = sessionRepo.getSession(sessionId);
    const fullOpts = mergeSpawnOptions(session, {});
    // 回合环境快照（Task 6）：优先复用本回合 buildSdkOptions 解析出的连接覆盖，保证
    // 探针与产生该上下文的回合同供应商/同模型；无快照（应用重开后由 ipc-handlers 触发
    // 的补偿探针）才现场解析。
    const snap = sessionLastTurnOverride.has(sessionId) ? sessionLastTurnOverride.get(sessionId) : undefined;
    const override = snap !== undefined ? snap : resolveSessionOverride(fullOpts);
    env = buildSpawnEnv(override);
    // hb10-CTX-01：探针窗口与生产一致——按当回合实际连接的模型条目补注入窗口 override
    // （单源函数，与生产 buildClaudeLinkSettingsBlock 同一入参源 override.providerModels +
    // override.modelId；override null 不注入）。
    const probeWindow = computeContextWindowOverrideTokens({
      providerModels: override?.providerModels ?? [],
      modelId: override?.modelId ?? '',
    });
    if (probeWindow != null) env.CLAUDE_CODE_MAX_CONTEXT_TOKENS = String(probeWindow);
    cwd = fullOpts.workingDir || config.workingDirectory || undefined;
  } catch (e) {
    logger.debug(`[${sessionId}] post-turn 探针：构建环境失败 ${e instanceof Error ? e.message : String(e)}`);
    return;
  }

  const args = buildPostTurnProbeArgs(cliSessionId);
  await new Promise<void>((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      // hb12-ENG-05：windowsHide——后台探针子进程不闪控制台窗（对齐 SDK spawn 形态）。
      child = spawn(exe, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (e) {
      logger.debug(`[${sessionId}] post-turn 探针：spawn 失败 ${e instanceof Error ? e.message : String(e)}`);
      resolve();
      return;
    }
    const state = postTurnProbeState.get(sessionId);
    if (state) state.child = child;
    // 本探针是否仍是最新一代：spawn 期间可能已被后续回合的新探针打断（generation 被推进）。
    const isCurrentProbe = (): boolean => postTurnProbeState.get(sessionId)?.generation === generation;
    let out = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        child.kill();
      } catch {
        // ignore
      }
      logger.debug(`[${sessionId}] post-turn 探针超时（${POST_TURN_PROBE_TIMEOUT_MS}ms），不发 payload`);
      resolve();
    }, POST_TURN_PROBE_TIMEOUT_MS);
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (c: string) => {
      out += c;
    });
    child.stderr?.on('data', () => {
      // stderr 忽略（错误日志不参与报告解析）
    });
    child.on('error', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    });
    child.on('close', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // 批次守卫：本探针已被后续回合的新探针打断（generation 被推进）→ 结果过时，丢弃。
      if (!isCurrentProbe()) {
        logger.debug(`[${sessionId}] post-turn 探针：已被新探针打断，丢弃过时结果`);
        resolve();
        return;
      }
      const report = parseNativeContextReport(extractProbeText(out));
      if (!report) {
        logger.debug(`[${sessionId}] post-turn 探针：无法解析 /context 报告`);
        resolve();
        return;
      }
      // 发射前守卫（计划 Task 2 Step 1）：此时原 entry 已 deleteEntry——
      // 查「无新回合在途」（entries.get == null）而非 entry 状态；cliSessionId 仍须等于
      // resolveCliSessionId（用户若已 resume 出新会话则丢弃）。
      if (!isSessionActive(sessionId)) {
        resolve();
        return;
      }
      if (entries.get(sessionId) != null) {
        logger.debug(`[${sessionId}] post-turn 探针：有新回合在途，丢弃过时结果`);
        resolve();
        return;
      }
      if (resolveCliSessionId(sessionId) !== cliSessionId) {
        logger.debug(`[${sessionId}] post-turn 探针：cliSessionId 已变，丢弃结果`);
        resolve();
        return;
      }
      const { queryGeneration, ...probeCanonical } = derivePostTurnProbePayloadFields(report, probeInstance, Date.now());
      const payload: ContextStatsPayload = {
        sessionId,
        queryGeneration: queryGeneration,
        ...probeCanonical,
        inputTokens: 0,
        outputTokens: 0,
        windowSize: probeCanonical.contextWindowCapacityTokens,
        model: report.model,
        ...(opts.compactedJustNow ? { compactedJustNow: true } : {}),
        // compact metadata display：probeInstance 与账单代际比对，同回合才挂载（全可选）。
        ...compactMetaPayloadFields(sessionId, probeInstance, opts),
      };
      try {
        pushToMainWindow(IPC_CHANNELS.CONTEXT_UPDATE, payload);
      } catch {
        // webContents 已销毁，忽略
        resolve();
        return;
      }
      try {
        sessionRepo.updateLastContextUsed(sessionId, probeCanonical.currentContextUsedTokens, probeCanonical.contextWindowCapacityTokens, Date.now());
      } catch (err) {
        logger.warn(`[${sessionId}] post-turn 探针持久化失败 ${err instanceof Error ? err.message : String(err)}`);
      }
      resolve();
    });
  });
}

// 取消该会话在飞的 post-turn 探针（连接加固 Task 6）：新回合启动时调用——旧探针的
// --resume 读进程与新回合的 --resume 写进程并发在同一 transcript 上，存在竞态；
// 且其结果必然过时。kill 之外推进 generation，让在飞探针的迟到的 close 回调丢弃结果。
function cancelPostTurnProbe(sessionId: string): void {
  const state = postTurnProbeState.get(sessionId);
  if (!state) return;
  if (state.child && !state.child.killed) {
    try {
      state.child.kill();
    } catch {
      // ignore
    }
  }
  postTurnProbeState.set(sessionId, { child: null, generation: state.generation + 1 });
}

// SHL 批（2026-09-13 二轮补救）：取消全部在飞 post-turn 探针——一行循环逐会话走既有
// cancelPostTurnProbe（kill + 推进代际，迟到 close 回调据此丢弃结果）。app before-quit 调用。
export function cancelAllPostTurnProbes(): void {
  for (const sid of [...postTurnProbeState.keys()]) cancelPostTurnProbe(sid);
}

// X18（R04-F1）：entry 级压缩标记单源读取——result 之外四处终态出口（流丢 result / resume
// 重试失败 / SDK 错误 / killProcess 中断兜底）的探针透传用。语义与 result 出口的
// turnHadCompactSuccess && !postCompactionFreshSent（runQuery 局部变量，P2-9）一致：
// 本回合 compact_result==='success' 且即时 fresh 未实际送达（双横幅防重）。
function entryCompactedJustNow(entry: SessionEntry): boolean {
  return entry.turnHadCompactSuccess === true && entry.postCompactionFreshSent !== true;
}

export function schedulePostTurnProbe(
  sessionId: string,
  mainWindow: BrowserWindow,
  probeInstance: number,
  cliSessionId: string | undefined,
  opts: { compactedJustNow?: boolean } = {},
): void {
  if (!cliSessionId) {
    logger.debug(`[${sessionId}] post-turn 探针：无 cliSessionId，跳过（probeInstance=${probeInstance}）`);
    return;
  }
  if (!isSessionActive(sessionId)) return;
  // 可打断单飞：每个回合结束都起新探针；旧探针在飞则 kill（其结果必然过时，新回合已发生）。
  const prev = postTurnProbeState.get(sessionId);
  const generation = (prev?.generation ?? 0) + 1;
  if (prev?.child && !prev.child.killed) {
    try {
      prev.child.kill();
    } catch {
      // ignore
    }
  }
  postTurnProbeState.set(sessionId, { child: null, generation });
  void runPostTurnContextProbe(sessionId, mainWindow, probeInstance, cliSessionId, opts, generation)
    .catch((e) => {
      logger.debug(`[${sessionId}] post-turn 探针失败 ${e instanceof Error ? e.message : String(e)}`);
    })
    .finally(() => {
      const cur = postTurnProbeState.get(sessionId);
      if (cur && cur.generation === generation) cur.child = null;
    });
}

// ── /context 原生输出 reconcile（review-v2 Blocker）────────────────────────────
// 用户发 /context 时，SDK 以 assistant 文本返回「## Context Usage …」原生报告。这里把
// 该文本用共享 parser 解析，并与最近一次 runtime 快照（getContextUsage）对账，发送带
// source/freshness/consistency/diagnostic 的 canonical 终态：
// 终态由 mapContextReconcileTerminal 单源映射：reconciled（与同代 runtime 一致）/
// 仅 native（native-context + fresh，native 即权威）/ 仅 runtime 或 mismatch（unavailable +
// stale，保留 last-known 不伪装 fresh）/ 两者皆无（unavailable + pending）。
// hb10-CTX-03：本地命令回合判定——/clear（清空）不探针；/context 已由 contextTurn 专门对账。
function isLocalCommandTurn(initCommandText: string): boolean {
  return /^\/(clear)\b/.test(initCommandText.trim());
}

function isContextCommand(text: string): boolean {
  return /^\/context\b/.test(text.trim());
}

function extractAssistantText(parts: CliMessageContentPart[]): string {
  let out = '';
  for (const p of parts) {
    if (p.type === 'text' && typeof p.text === 'string') out += p.text;
  }
  return out;
}

function emitNativeContextReconcile(
  sessionId: string,
  _mainWindow: BrowserWindow,
  entry: SessionEntry,
  nativeText: string,
  // review-v3 High-1：调用方按代际筛选后传入的本回合 runtime 快照（非同代传 null）。
  // 函数内部再次防御性复查（isRuntimeSnapshotForQuery），不得自行无条件读 session-wide Map。
  runtimeSnapshot: RuntimeContextSnapshot | null,
): void {
  if (!isSessionActive(sessionId)) return;
  const report = parseNativeContextReport(nativeText);
  // 防御性复查：非本回合代际的快照一律视为缺失（旧回合数字不参与本回合对账）。
  const runtime = isRuntimeSnapshotForQuery(runtimeSnapshot, entry.queryInstance) ? runtimeSnapshot : null;
  const hasNative = report != null;
  const hasRuntime = runtime != null;
  const rec = reconcileContextUsage({
    runtimeUsedTokens: runtime?.usedTokens ?? null,
    runtimeCapacityTokens: runtime?.capacityTokens ?? null,
    runtimePercentage: runtime?.percentage ?? null,
    nativeUsedTokens: report?.usedTokens ?? null,
    nativeCapacityTokens: report?.maxTokens ?? null,
    nativePercentage: report?.percentage ?? null,
  });
  // 终态 source/freshness 映射（review-v2 Blocker，review-v3 §3.6-E）——共享纯函数
  // mapContextReconcileTerminal，契约语义与行为测试同源：
  //   - reconciled：native 与同代 runtime 一致 → reconciled + fresh
  //   - 仅 native（runtime 缺失/代际不符但 native 可解析）：native 即当前窗口权威 → native-context + fresh
  //   - 仅 runtime（native 空/解析失败）：保留 runtime last-known，不伪装 fresh → unavailable + stale
  //   - mismatch：native 与 runtime 冲突 → unavailable + stale + diagnostic
  //   - 两者皆无 → unavailable + pending
  const terminal = mapContextReconcileTerminal({ consistency: rec.consistency, hasRuntime, hasNative });
  const source = terminal.source;
  const freshness = terminal.freshness;
  const lastStats = sessionContextStats.get(sessionId);
  const payload: ContextStatsPayload = {
    sessionId,
    // review-v3 High-2：/context 终态 payload 带本回合代际；采样时间取 result 对账时刻。
    queryGeneration: entry.queryInstance,
    refreshedAt: Date.now(),
    samplePhase: null,
    inputTokens: lastStats?.inputTokens ?? 0,
    outputTokens: lastStats?.outputTokens ?? 0,
    windowSize: rec.capacityTokens ?? lastStats?.windowSize ?? readContextWindow(entry),
    model: entry.resolvedModel,
    currentContextUsedTokens: rec.usedTokens,
    contextWindowCapacityTokens: rec.capacityTokens,
    currentContextUsedPercent: rec.percentage,
    currentContextRemainingTokens:
      rec.usedTokens != null && rec.capacityTokens != null && rec.capacityTokens >= rec.usedTokens
        ? rec.capacityTokens - rec.usedTokens
        : null,
    currentContextRemainingPercent: rec.percentage != null ? Math.max(0, 100 - rec.percentage) : null,
    // /context 对账终态不带 turn usage 分解：显式 null，renderer 侧保留 last-known（Medium-2 契约）。
    turnInputTokens: null,
    turnCacheReadTokens: null,
    turnCacheCreationTokens: null,
    turnOutputTokens: null,
    source,
    freshness,
    consistency: rec.consistency,
    diagnostic: rec.diagnostic,
  };
  try {
    pushToMainWindow(IPC_CHANNELS.CONTEXT_UPDATE, payload);
  } catch {
    // webContents 已销毁，忽略
  }
}

// 瞬态事件（tool_progress / task_* / compacting）：只 IPC 推前端，不落库 messages 表
// （它们是运行中进度，不是对话历史，落库会污染历史回看）。
function forwardTransient(sessionId: string, _mainWindow: BrowserWindow, event: CliEvent): void {
  if (!isSessionActive(sessionId)) return;
  touchActivityFromEvent(sessionId, event);
  try {
    pushToMainWindow(IPC_CHANNELS.CHAT_EVENT, { sessionId, event });
  } catch {
    // webContents 可能已销毁（窗口关闭），忽略
  }
  // SA-1（turn-projection）：瞬态事件同样旁路喂投影（api_retry/stalled/task_* 等进行态信号
  // 走 forwardTransient 不落库，但投影需要它们）；try 隔离同 forwardEvent 挂点。
  try {
    noteTurnEvent(sessionId, event);
  } catch {
    // 投影是可丢缓存：异常静默忽略
  }
}

// 原生 Slash Commands：把 registry 快照经独立 COMMANDS_CHANGED IPC 推前端（不落库、不进 CHAT_EVENT）。
// 带 isSessionActive 守卫——迟到事件对已删除会话无效（计划 Task 4 §3/§7）。
function emitCommandChanged(sessionId: string, _mainWindow: BrowserWindow, snapshot: SessionCommandSnapshot): void {
  if (!isSessionActive(sessionId)) return;
  try {
    pushToMainWindow(IPC_CHANNELS.COMMANDS_CHANGED, { sessionId, snapshot } as CommandChangedPayload);
  } catch {
    // webContents 可能已销毁（窗口关闭），忽略
  }
}

// D4：全局兜底快照热刷新广播（COMMANDS_GLOBAL_CHANGED）。刻意不经 emitCommandChanged 的
// isSessionActive 守卫——暂态会话不在 activeSessions，但正是它最需要这路广播；renderer 的
// applyGlobalFallback 自行决定覆盖/回填。webContents 销毁静默忽略。
function emitGlobalCommandsChanged(_mainWindow: BrowserWindow, snapshot: SessionCommandSnapshot): void {
  try {
    pushToMainWindow(IPC_CHANNELS.COMMANDS_GLOBAL_CHANGED, { snapshot } as CommandGlobalChangedPayload);
  } catch {
    // webContents 可能已销毁（窗口关闭），忽略
  }
}

// Task 8：本地命令输出（local_command_output）主进程单一落库。参照 persistApiRetryTerminal：
// createMessage（role:system, processKind 'system:local_command_output'）+ 推 persisted_message 让 renderer upsert。
// renderer 不二次落库；result.result 走现有 result 终态兜底（两者并存）。
function persistLocalCommandOutput(sessionId: string, _mainWindow: BrowserWindow, content: string): void {
  if (!isSessionActive(sessionId)) return;
  let message: ReturnType<typeof messageRepo.createMessage>;
  try {
    message = messageRepo.createMessage({
      sessionId,
      role: 'system',
      content,
      eventType: 'system',
      processKind: 'system:local_command_output',
    });
  } catch (err) {
    logger.error(`Failed to persist local_command_output [${sessionId}]`, err);
    return;
  }
  try {
    pushToMainWindow(IPC_CHANNELS.CHAT_EVENT, {
      sessionId,
      event: { type: 'persisted_message', message },
    });
  } catch {
    // webContents 可能已销毁（窗口关闭），忽略
  }
}

const RETRY_PROCESS_KIND: Record<ApiRetryTerminalKind, string> = {
  recovered: 'system:api_retry_recovered',
  user_stopped: 'system:api_retry_stopped',
  exhausted: 'system:api_retry_exhausted',
};

function persistApiRetryTerminal(
  sessionId: string,
  _mainWindow: BrowserWindow,
  state: ApiRetryState,
): void {
  if (!isSessionActive(sessionId) || state.phase !== 'terminal' || !state.terminalKind) return;
  const details = toApiRetryTerminalDetails(state);
  if (!details) return;
  const summary = apiRetrySummary(state.terminalKind, state.retryCount);
  let message: ReturnType<typeof messageRepo.createMessage>;
  try {
    message = messageRepo.createMessage({
      sessionId,
      role: 'system',
      content: summary,
      eventType: 'system',
      rawEvent: JSON.stringify(details),
      processKind: RETRY_PROCESS_KIND[state.terminalKind],
      title: '上游服务重试',
      isError: state.terminalKind === 'exhausted',
    });
  } catch (err) {
    logger.error(`Failed to persist API retry terminal [${sessionId}]`, err);
    try {
      pushToMainWindow(IPC_CHANNELS.CHAT_EVENT, {
        sessionId,
        event: {
          type: 'api_retry_terminal',
          kind: state.terminalKind,
          summary,
          details,
          persisted: false,
        },
      });
    } catch {
      // webContents 可能已销毁。
    }
    return;
  }
  try {
    pushToMainWindow(IPC_CHANNELS.CHAT_EVENT, {
      sessionId,
      event: { type: 'persisted_message', message },
    });
  } catch {
    // DB 已成功写入；窗口关闭时不伪报落库失败，也不发送 fallback。
  }
}

function finishApiRetryRecovery(sessionId: string, mainWindow: BrowserWindow, queryInstance?: number): void {
  const current = apiRetryStates.get(sessionId);
  if (!current) return;
  const recovered = recordApiRetryRecovery(current, Date.now());
  apiRetryStates.set(sessionId, recovered.state);
  if (recovered.becameRecovered && recovered.terminalState) {
    logger.info(`[retry-trace] recovered session=${sessionId} query=${queryInstance ?? 'unknown'} retries=${recovered.terminalState.retryCount}`);
    persistApiRetryTerminal(sessionId, mainWindow, recovered.terminalState);
  }
}

function finishApiRetryExhausted(sessionId: string, mainWindow: BrowserWindow, queryInstance?: number): boolean {
  const current = apiRetryStates.get(sessionId);
  if (!current) return false;
  const exhausted = recordApiRetryExhausted(current, Date.now());
  apiRetryStates.set(sessionId, exhausted.state);
  if (exhausted.becameExhausted) {
    logger.warn(`[retry-trace] exhausted session=${sessionId} query=${queryInstance ?? 'unknown'} retries=${exhausted.state.retryCount}`);
    // 顺序固定：先 persistApiRetryTerminal（renderer 的 persisted/fallback 终态先发出，
    // UI 常红先行），再发失焦网络中断通知。通知只位于 becameExhausted === true 分支——
    // assistant error 后再到 error result 时第二次耗尽调用返回 false，不重复通知；
    // DB 写终态失败时 fallback 已发出，随后仍可通知。recovered/user_stopped/普通
    // error/result、killProcess 均不在此发网络中断通知。
    persistApiRetryTerminal(sessionId, mainWindow, exhausted.state);
    notifySessionNetworkInterrupted(mainWindow, sessionId);
  }
  return exhausted.becameExhausted;
}

// 确定性上游错误的快败收口（连接加固 Task 4）：精确 error 事件（前端即时可见）+
// 落库 system 消息（重开会话仍可见）+ killProcess 中断 CC 内部的无效重试。
// 不复用 api_retry_exhausted 终态——那是「网络异常」语义；这里是「连接配置错误」语义，
// 文案必须区分，用户才知道要去切换供应商/模型而不是干等网络恢复。
function abortNonRetryableUpstream(
  sessionId: string,
  mainWindow: BrowserWindow,
  entry: SessionEntry,
  upstream: UpstreamErrorClassification,
): void {
  const message = upstreamFatalMessage(upstream, entry.providerName, entry.resolvedModel);
  forwardEvent(sessionId, mainWindow, { type: 'error', message }, entry.queryInstance);
  try {
    const persisted = messageRepo.createMessage({
      sessionId,
      role: 'system',
      content: message,
      eventType: 'system',
      processKind: 'system:upstream_fatal',
      title: '连接配置错误',
      isError: true,
    });
    pushToMainWindow(IPC_CHANNELS.CHAT_EVENT, {
      sessionId,
      event: { type: 'persisted_message', message: persisted },
    });
  } catch (err) {
    logger.error(`Failed to persist upstream_fatal message [${sessionId}]`, err);
  }
  killProcess(sessionId, 'upstream_fatal', mainWindow);
}

function isToolResultPart(part: CliMessageContentPart): boolean {
  return part.type === 'tool_result' || part.type.endsWith('_tool_result');
}

// ── Claude 计划（TodoWrite / Task 工具）处理 ───────────────────────
// 独立于手动排队 tasks 表。tool_use → 即时/缓存解析 → repo 原子更新 → IPC 推送。
// 计划快照不写入 messages 表（工具调用本身仍按现有逻辑保留在聊天历史）。

// 按会话隔离的 toolUseId → { toolName, input, applied? } 缓存，用于配对 tool_use 与 tool_result。
// 仅缓存计划相关工具（TodoWrite/TaskCreate/TaskUpdate/TaskList/TaskGet）。
// applied 标记：TodoWrite input 阶段已处理 → output 阶段跳过（F13 幂等）。
// 会话删除时在 markSessionDeleted 清理；重启后不依赖此缓存（依赖已持久化快照）。
const sessionToolUseCache = new Map<string, Map<string, { toolName: string; input: Record<string, unknown>; applied?: boolean }>>();

// 按会话隔离的 orphan patch 缓存：task_updated 到达但 taskId 未知时暂存，待 TaskCreate/List/Get 建立后重放（F8）。
const sessionOrphanPatches = new Map<string, Map<string, ClaudePlanTaskPatch[]>>();

function getToolUseCache(sessionId: string): Map<string, { toolName: string; input: Record<string, unknown>; applied?: boolean }> {
  let cache = sessionToolUseCache.get(sessionId);
  if (!cache) {
    cache = new Map();
    sessionToolUseCache.set(sessionId, cache);
  }
  return cache;
}

function getOrphanPatches(sessionId: string): Map<string, ClaudePlanTaskPatch[]> {
  let orphans = sessionOrphanPatches.get(sessionId);
  if (!orphans) {
    orphans = new Map();
    sessionOrphanPatches.set(sessionId, orphans);
  }
  return orphans;
}

function cleanupToolUseCache(sessionId: string): void {
  sessionToolUseCache.delete(sessionId);
  sessionOrphanPatches.delete(sessionId);
}

// 推送计划快照到渲染进程（瞬态：不落库 messages，不调 persistCliEvent）。
function forwardClaudePlanState(sessionId: string, _mainWindow: BrowserWindow, state: ClaudePlanState): void {
  if (!isSessionActive(sessionId)) return;
  try {
    pushToMainWindow(IPC_CHANNELS.CHAT_EVENT, {
      sessionId,
      event: { type: 'claude_plan', sessionId, state } as ClaudePlanCliEvent,
    } as { sessionId: string; event: CliEvent });
  } catch {
    // webContents 可能已销毁（窗口关闭），忽略
  }
}

// F1: 从 SDK user 消息提取结构化工具结果。优先用顶层 tool_use_result（SDK 类型 sdk.d.ts:4198），
// 因为 SDK 内置工具（Skill/TaskCreate/TaskList/TaskGet/TodoWrite）的结构化结果是放在
// user 消息顶层 tool_use_result 字段，而 tool_result.content 是人类可读文本。
function extractStructuredResult(
  toolUseResult: unknown,
  part: CliMessageContentPart,
): Record<string, unknown> | null {
  // 优先用顶层 tool_use_result（对象则直接用；数组取第一个对象元素）
  if (toolUseResult && typeof toolUseResult === 'object') {
    if (Array.isArray(toolUseResult)) {
      const first = toolUseResult.find((e) => e && typeof e === 'object' && !Array.isArray(e));
      if (first) return first as Record<string, unknown>;
    } else {
      return toolUseResult as Record<string, unknown>;
    }
  }
  // 回退：从 tool_result.content 解析 JSON（某些工具可能在 content 里放 JSON 文本）
  if (part.type !== 'tool_result') return null;
  const content = (part as { content?: unknown }).content;
  if (typeof content === 'string') {
    try { return JSON.parse(content) as Record<string, unknown>; } catch { return null; }
  }
  if (Array.isArray(content)) {
    const textItem = content.find(
      (c) => c && typeof c === 'object' && (c as { type?: string }).type === 'text' && typeof (c as { text?: unknown }).text === 'string',
    );
    if (textItem) {
      try { return JSON.parse((textItem as { text: string }).text) as Record<string, unknown>; } catch { return null; }
    }
  }
  return null;
}

// 处理 assistant 消息中的 tool_use 块：
// - TodoWrite：即时完整替换快照（input.todos 是新状态），标记 applied（F13 幂等）
// - TaskUpdate：只缓存，不立即写库（F2 推迟到 result 确认 success）
// - TaskCreate/TaskList/TaskGet：缓存 input 等待对应 tool_result
// F9：parentToolUseId 非空 = 子 Agent 消息 → 跳过（不污染父会话主计划）
function processAssistantToolUseForPlan(
  sessionId: string,
  mainWindow: BrowserWindow,
  content: CliMessageContentPart[],
  parentToolUseId?: string,
): void {
  if (!isSessionActive(sessionId)) return;
  // F9：子 Agent 的 plan 工具不影响父会话主计划
  if (parentToolUseId) return;
  const cache = getToolUseCache(sessionId);
  for (const part of content) {
    if (part.type !== 'tool_use') continue;
    const toolName = part.name;
    const input = part.input;
    const toolUseId = part.id ?? part.tool_use_id ?? '';
    if (!toolUseId) continue;

    // 仅缓存计划相关工具
    if (
      toolName === 'TodoWrite' || toolName === 'TaskCreate' ||
      toolName === 'TaskUpdate' || toolName === 'TaskList' || toolName === 'TaskGet'
    ) {
      cache.set(toolUseId, { toolName, input });
    }

    // TodoWrite：即时完整替换快照（input.todos 是新状态），标记 applied 实现 F13 幂等
    if (toolName === 'TodoWrite') {
      const todos = parseTodoWriteInput(input);
      if (todos) {
        try {
          const state = claudePlanRepo.replaceTodos(sessionId, todos);
          if (state) forwardClaudePlanState(sessionId, mainWindow, state);
          // 标记 input 阶段已处理，output 阶段跳过避免双写 revision 翻倍（F13）
          cache.set(toolUseId, { toolName, input, applied: true });
        } catch (err) {
          logger.warn(`[plan] replaceTodos failed [${sessionId}] ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }

    // F2：TaskUpdate 不在 tool_use 阶段立即写库——推迟到 tool_result 确认 success
    // 只缓存 input（已缓存），result 阶段在 processToolResultForPlan 中处理
  }
}

// 处理 user 消息中的 tool_result 块：配对缓存的 toolUseId，
// F1: 从 sdkMsg.tool_use_result 顶层取结构化结果（而非 content JSON.parse）。
// F2: TaskUpdate 在此确认 success 后才写库（失败则丢弃 provisional patch）。
// F4: TaskList 用 mergeTasks（保留本地详情）。
// F5: TaskGet 用 upsertPatch（patch 语义，保留本地未返回字段）。
// F8: 任务建立后重放 orphan patch。
// F13: TodoWrite input 已处理 → output 跳过（幂等）。
function processToolResultForPlan(
  sessionId: string,
  mainWindow: BrowserWindow,
  content: CliMessageContentPart[],
  toolUseResult: unknown,
): void {
  if (!isSessionActive(sessionId)) return;
  const cache = getToolUseCache(sessionId);
  const orphans = getOrphanPatches(sessionId);
  for (const part of content) {
    if (!isToolResultPart(part)) continue;
    const toolUseId = (part as { tool_use_id?: string }).tool_use_id ?? '';
    if (!toolUseId) continue;
    const cached = cache.get(toolUseId);
    if (!cached) continue;

    // F1: 优先从顶层 tool_use_result 取结构化结果
    const resultObj = extractStructuredResult(toolUseResult, part);

    if (cached.toolName === 'TaskCreate') {
      if (!resultObj) { cache.delete(toolUseId); continue; }
      const taskResult = parseTaskCreateOutput(resultObj);
      if (taskResult) {
        const inputParsed = parseTaskCreateInput(cached.input);
        if (inputParsed) {
          const task: ClaudePlanTask = {
            id: taskResult.id,
            subject: taskResult.subject || inputParsed.subject,
            description: inputParsed.description,
            ...(inputParsed.activeForm ? { activeForm: inputParsed.activeForm } : {}),
            status: 'pending',
            blocks: [],
            blockedBy: [],
            ...(inputParsed.metadata ? { metadata: inputParsed.metadata } : {}),
          };
          try {
            const state = claudePlanRepo.upsertTask(sessionId, task);
            if (state) {
              forwardClaudePlanState(sessionId, mainWindow, state);
              // F8: 重放该 taskId 的 orphan patches
              replayOrphanPatches(sessionId, mainWindow, taskResult.id, orphans);
            }
          } catch (err) {
            logger.warn(`[plan] upsertTask (TaskCreate) failed [${sessionId}] ${err instanceof Error ? err.message : String(err)}`);
          }
        }
      }
    } else if (cached.toolName === 'TaskUpdate') {
      // F2: 推迟到 result 确认 success 后才写库
      const parsed = parseTaskUpdateInput(cached.input);
      if (!parsed) { cache.delete(toolUseId); continue; }
      // 检查 success（结构化结果可能含 success 字段）
      const success = resultObj?.success;
      // success === false → 丢弃 provisional patch（SDK 拒绝了更新）
      if (success === false) {
        cache.delete(toolUseId);
        continue;
      }
      // success === true 或无 success 字段 → 执行更新
      if ('delete' in parsed) {
        try {
          const state = claudePlanRepo.removeTask(sessionId, parsed.taskId);
          if (state) forwardClaudePlanState(sessionId, mainWindow, state);
        } catch (err) {
          logger.warn(`[plan] removeTask (TaskUpdate) failed [${sessionId}] ${err instanceof Error ? err.message : String(err)}`);
        }
      } else {
        const patch = parsed.patch;
        // F6: patch 非空即转发（含 owner/blocks/blockedBy/metadata）
        if (Object.keys(patch).length > 0) {
          try {
            const state = claudePlanRepo.patchTask(sessionId, parsed.taskId, patch);
            if (state) forwardClaudePlanState(sessionId, mainWindow, state);
          } catch (err) {
            logger.warn(`[plan] patchTask (TaskUpdate) failed [${sessionId}] ${err instanceof Error ? err.message : String(err)}`);
          }
        }
      }
    } else if (cached.toolName === 'TaskList') {
      if (!resultObj) { cache.delete(toolUseId); continue; }
      // F4: merge 而非 replace——保留本地 description/activeForm/metadata/blocks
      const entries = parseTaskListOutput(resultObj);
      if (entries) {
        try {
          const state = claudePlanRepo.mergeTasks(sessionId, entries);
          if (state) {
            forwardClaudePlanState(sessionId, mainWindow, state);
            // F8: 对每个 entry taskId 重放 orphan patches
            for (const entry of entries) {
              replayOrphanPatches(sessionId, mainWindow, entry.id, orphans);
            }
          }
        } catch (err) {
          logger.warn(`[plan] mergeTasks (TaskList) failed [${sessionId}] ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    } else if (cached.toolName === 'TaskGet') {
      if (!resultObj) { cache.delete(toolUseId); continue; }
      // F5: upsertPatch（patch 语义）而非全量 upsert——保留本地未返回字段
      const result = parseTaskGetOutput(resultObj);
      if (result) {
        try {
          const state = claudePlanRepo.upsertPatch(sessionId, result.id, result.patch);
          if (state) {
            forwardClaudePlanState(sessionId, mainWindow, state);
            // F8: 重放该 taskId 的 orphan patches
            replayOrphanPatches(sessionId, mainWindow, result.id, orphans);
          }
        } catch (err) {
          logger.warn(`[plan] upsertPatch (TaskGet) failed [${sessionId}] ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    } else if (cached.toolName === 'TodoWrite') {
      // F13: input 阶段已处理 → output 跳过（避免双写 revision 翻倍）
      if (cached.applied) {
        cache.delete(toolUseId);
        continue;
      }
      // input 阶段未处理（parseTodoWriteInput 返回 null 等）→ 用 output 确认
      if (resultObj) {
        const todos = parseTodoWriteOutput(resultObj);
        if (todos) {
          try {
            const state = claudePlanRepo.replaceTodos(sessionId, todos);
            if (state) forwardClaudePlanState(sessionId, mainWindow, state);
          } catch (err) {
            logger.warn(`[plan] replaceTodos (output confirm) failed [${sessionId}] ${err instanceof Error ? err.message : String(err)}`);
          }
        }
      }
    }

    cache.delete(toolUseId);
  }
}

// F8: 重放 orphan patches（task_updated 在任务建立前到达时缓存的 patch）
function replayOrphanPatches(
  sessionId: string,
  mainWindow: BrowserWindow,
  taskId: string,
  orphans: Map<string, ClaudePlanTaskPatch[]>,
): void {
  const patches = orphans.get(taskId);
  if (!patches || patches.length === 0) return;
  orphans.delete(taskId);
  for (const patch of patches) {
    try {
      const state = claudePlanRepo.patchTask(sessionId, taskId, patch);
      if (state) forwardClaudePlanState(sessionId, mainWindow, state);
    } catch (err) {
      logger.warn(`[plan] orphan replay patchTask failed [${sessionId}] ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

// 处理 SDK system/task_updated 消息：归一化 running → in_progress，patch 已知任务。
// F8: 若 taskId 未知（patchTask no-op），把 patch 缓存为 orphan，待 TaskCreate/List/Get 建立后重放。
function processTaskUpdatedForPlan(
  sessionId: string,
  mainWindow: BrowserWindow,
  sdkMsg: Record<string, unknown>,
): void {
  if (!isSessionActive(sessionId)) return;
  const parsed = parseTaskUpdatedPatch(sdkMsg);
  if (!parsed) return;
  // patch 为空对象时不推送（无实质变更）
  if (Object.keys(parsed.patch).length === 0) return;
  try {
    const state = claudePlanRepo.patchTask(sessionId, parsed.taskId, parsed.patch);
    if (state) {
      forwardClaudePlanState(sessionId, mainWindow, state);
      // F8: 检查任务是否存在——不存在则缓存为 orphan
      const taskExists = state.tasks.some((t) => t.id === parsed.taskId);
      if (!taskExists) {
        const orphans = getOrphanPatches(sessionId);
        const existing = orphans.get(parsed.taskId);
        if (existing) {
          existing.push(parsed.patch);
        } else {
          orphans.set(parsed.taskId, [parsed.patch]);
        }
      }
    }
  } catch (err) {
    logger.warn(`[plan] patchTask (task_updated) failed [${sessionId}] ${err instanceof Error ? err.message : String(err)}`);
  }
}

// 把 SDK 的 assistant/user 消息（{type:'assistant'|'user', message:{role,content,usage}, parent_tool_use_id?}）
// 转成 CliMessageEvent。透传 parent_tool_use_id → parentToolUseId，让子 agent 过程能归属到
// 主流程对应工具，抽到右侧「子Agent」Tab。
function convertAssistantMessage(sdkMsg: Record<string, unknown>): CliMessageEvent | null {
  const message = sdkMsg.message as
    | { role?: string; content?: CliMessageContentPart[]; usage?: Record<string, unknown> }
    | undefined;
  if (!message || !Array.isArray(message.content)) return null;
  const parentToolUseId =
    typeof sdkMsg.parent_tool_use_id === 'string' ? sdkMsg.parent_tool_use_id : undefined;
  return {
    type: 'message',
    role: (message.role === 'user' ? 'user' : 'assistant') as 'user' | 'assistant',
    content: message.content,
    usage: (message.usage as CliMessageEvent['usage']) ?? undefined,
    ...(parentToolUseId ? { parentToolUseId } : {}),
  };
}

// SDK result → CliResultEvent 转换已提取至共享层（src/shared/result-converter.ts，F1）：
// 保留真实 subtype（缺失保持 undefined），由 isSuccessfulCliResult 结合 is_error 判定终态，
// 避免第三方端点 is_error=true 且无 subtype 时被无条件补成 success 而错误亮绿灯/发完成通知。

// SDK stream_event（SDKPartialAssistantMessage）已是 {type:'stream_event', event}，直接转发。
// Bug2：透传 parent_tool_use_id（sdk.d.ts:3788 SDKPartialAssistantMessage 带），让渲染层把子 agent 的
// thinking_delta 路由到对应「子Agent」Tab 的实时思考，而非无脑塞进主流程（致思考中 Tab 空白）。
function convertStreamEvent(sdkMsg: Record<string, unknown>): CliEvent {
  const parentToolUseId =
    typeof sdkMsg.parent_tool_use_id === 'string' ? sdkMsg.parent_tool_use_id : undefined;
  return {
    type: 'stream_event',
    event: sdkMsg.event as CliStreamEvent['event'],
    ...(parentToolUseId ? { parentToolUseId } : {}),
  } as CliStreamEvent;
}

// review-v4 P1-2 test-only seam：允许测试注入 fake query factory，驱动真实 runQuery/forwardEvent/DB
// 而不调真实 CLI/模型。仅测试入口安装；生产永不安装；finally 恢复默认。无 IPC/API/环境变量暴露。
type SdkQueryFactory = (params: { prompt: SdkPrompt; options: Record<string, unknown> }) => Promise<Query>;

const defaultSdkQueryFactory: SdkQueryFactory = async (params) => {
  const sdk = await importSdk();
  return sdk.query(params);
};

let activeSdkQueryFactory: SdkQueryFactory = defaultSdkQueryFactory;

/** @internal test-only — 安装 fake query factory 覆盖真实 SDK query；传 null 恢复默认。 */
export function __setSdkQueryFactoryForTest(factory: SdkQueryFactory | null): void {
  activeSdkQueryFactory = factory ?? defaultSdkQueryFactory;
}

async function startSdkQuery(prompt: SdkPrompt, options: Record<string, unknown>): Promise<Query> {
  return activeSdkQueryFactory({ prompt, options });
}

// ── 主聊天 streaming input 统一包装（批次二 §4.3 步骤 1）─────────────
// SDK 控制类请求（Query.interrupt / setPermissionMode，sdk.d.ts ~:2196-2215）仅在
// streaming input 模式（prompt 为 AsyncIterable）下受支持：string prompt 走 SDK 内部
// isSingleUserTurn 单射路径，attachment iterable 又在消息写完后立即完成 → endInput 关
// stdin。两条旧路径在回合进行中都无法保证控制请求可写（write 对 writableEnded 静默 drop）。
//
// 包装策略：任意 SdkPrompt 归一为「yield 完用户消息后保持挂起」的 iterable——挂起期间
// stdin 开启，interrupt/setPermissionMode 回合内随时可达；回合终态（result / 错误 / 中断 /
// cleanup）经 settle() 解除挂起 → streamInput 正常收尾 → transport.endInput()。
// 时机与 string 路径「首 result 后 endInput」等价（string 路径由 SDK readMessages 的
// isSingleUserTurn 分支自动关，iterable 路径归我们管）。
export interface StreamingPromptHandle {
  iterable: AsyncIterable<SDKUserMessage>;
  /** 回合终态收口：解除挂起的输入生成器（幂等，可多次调用）。 */
  settle(): void;
}

export function toStreamingPrompt(prompt: SdkPrompt): StreamingPromptHandle {
  let settleFn: (() => void) | undefined;
  const done = new Promise<void>((resolve) => {
    settleFn = resolve;
  });
  const iterable: AsyncIterable<SDKUserMessage> = {
    // 可重复迭代：runQuery 的 resume 失败重试会二次消费同一 prompt（attachment 路径的
    // repeatablePrompt 同款契约）。每次消费新建生成器、重新 yield 消息，再挂起到同一个 done。
    async *[Symbol.asyncIterator]() {
      if (typeof prompt === 'string') {
        // 与 SDK 内部 string→SDKUserMessage 的包装同形（aw()：session_id:''）。
        yield {
          type: 'user',
          session_id: '',
          message: { role: 'user', content: [{ type: 'text', text: prompt }] },
          parent_tool_use_id: null,
        } as SDKUserMessage;
      } else {
        for await (const msg of prompt) yield msg;
      }
      await done;
    },
  };
  return {
    iterable,
    settle: () => {
      settleFn?.();
    },
  };
}

// ── 原生 Slash Commands 命令发现（Task 4）─────────────────────────────
// 新会话创建后立即在后台独立 probe（Task 1 实测可行：shouldQuery:false 单条消息收到 init +
// supportedCommands 返回 29 命令，无真实模型回合）。不写 sessionCliIds、不进聊天 entries、不落库、
// 不发真实用户 prompt；有自己的 AbortController/超时/cleanup。CHAT_SEND 触发真实 query 前取消。

// control-only prompt：单条 shouldQuery:false 的 SDKUserMessage——追加到 transcript 但不触发 assistant
// 回合（sdk.d.ts:4206）。Task 1 probe B 路径已验证可行。
function controlPromptIterable(): AsyncIterable<SDKUserMessage> {
  return (async function* () {
    yield {
      type: 'user',
      message: { role: 'user', content: [{ type: 'text', text: 'claude-link command discovery probe' }] },
      parent_tool_use_id: null,
      shouldQuery: false,
    } as SDKUserMessage;
    // 不再 yield：保持 query 存活到 supportedCommands 返回，由 finally / cancelCommandProbe 收尾。
  })();
}

// probe 用的 SDK options：复用 buildSdkOptions 的会话上下文（F2 修复）——model override / settings 投影 /
// permissions（含会话级权限更新）/ additionalDirectories / thinking / effort / cwd / contextWindow，
// 保证 supportedCommands 返回与「用户随后真实聊天 query」一致的命令集合。control-only 不触发回合，
// 因此不注入 canUseTool / onElicitation / onUserDialog（无交互）。
// review-v1 F6：settings 块与 additionalDirectories 由 buildClaudeLinkSettingsBlock 统一构造
// （与 buildSdkOptions 同一逻辑），杜绝 probe 与真实 query 配置漂移。
function buildProbeSdkOptions(opts: SpawnOptions, sessionId: string): { options: Record<string, unknown>; exe: string | undefined } {
  const config = getConfig();
  const exe = resolveExecutable(config.cliPath);
  const effectiveLevel = resolveEffectiveThinkingLevel(opts.thinkingLevel ?? null, config.defaultThinkingLevel);
  const thinkingConfig = resolveThinkingConfig(effectiveLevel);
  // 权限模式回落（与 buildSdkOptions 同构：会话 override null → 全局默认）。
  const effectivePermissionMode = resolveEffectivePermissionMode(opts.permissionMode ?? null, config.permissionMode);
  // 与生产 query 同一供应商库解析（F2/N1：probe 与真实回合的模型/端点上下文一致）。
  const override = resolveSessionOverride(opts);
  const requestedAlias = override?.modelId ?? (opts.modelOverride || opts.model || resolveDefaultModel(config.advancedJson));
  // Task 3 / review-v1 F6：与生产 query 同一核心构造（原生 settings 来源，不传 settingSources 数组；
  // 显式 settings 共用 buildClaudeLinkSettingsBlock，经工厂统一放入 Options）。
  // D1 去重：同一 sessionRow 亦传入 settings 块构造，消除重复读（先读一行，喂给两处消费）。
  const sessionRow = sessionRepo.getSession(sessionId);
  // B-2 strict 门控信号：与 buildSdkOptions 的 core 构造点互指（2026-10-29 H2 收紧同款改法）——
  // 信号源改为 settings 块构造内 mergeMcpServersIntoSettings 返回的 overridesHitExisting（钉住
  // 优先取值公式在该 merge 函数内：`sessionRow?.mcpOverrides ?? config.mcpOverrides`，probe 的
  // 哨兵 sessionId 无行时自然回退全局，与注入链同一 effective overrides）。新口径：effective
  // overrides 中至少一个值==='off' 的键命中三层现存定义才算「接管激活」，孤儿键不命中现存定义
  // 不再触发 strict（不得改用全局 overrides 单独判定的反例见 buildSdkOptions 处注释，
  // selftest-mcp-settings I5 新口径钉死、I6 钉形态）。
  const { settings, additionalDirectories, mcpOverridesActive } = buildClaudeLinkSettingsBlock(config, sessionId, opts, thinkingConfig, requestedAlias, override, effectivePermissionMode, sessionRow);
  const options: Record<string, unknown> = buildNativeSdkOptionsCore({
    env: buildSpawnEnv(override),
    exe,
    model: override ? override.modelId : resolveAliasToActualModel(requestedAlias, config.advancedJson),
    thinking: thinkingConfig.thinking,
    effort: thinkingConfig.effort,
    cwd: opts.workingDir || config.workingDirectory || undefined,
    maxTurns: opts.maxTurns,
    permissionMode: effectivePermissionMode as SdkOptions['permissionMode'],
    settings,
    additionalDirectories,
    mcpOverridesActive,
  });

  return { options, exe };
}

interface CommandProbeEntry {
  query: Query | null;
  abortController: AbortController;
  aborted: boolean;
  queryInstance: number;
  donePromise: Promise<void>;
  resolveDone: () => void;
}
const commandProbes = new Map<string, CommandProbeEntry>();
const nextProbeInstance = { value: 1 };

function isCurrentProbe(sessionId: string, entry: CommandProbeEntry): boolean {
  return commandProbes.get(sessionId) === entry;
}

// hb13-v B6（F5 / hb12-CMD-10）：探测进行中判定（COMMANDS_GET 分流抑制 needsRefreshProbeOnly）。
export function isCommandProbeInFlight(sessionId: string): boolean {
  const entry = commandProbes.get(sessionId);
  return Boolean(entry && !entry.aborted);
}

// hb13-v B6（F3/F4）：replace 前守卫统一收口——「会话活跃 + 现役 + 代际」三查、指纹 IO 后
// 二次重查再落盘（hb12-CMD-02 口径）。probe 主路径 / init 早期快照 / commands_changed 三处
// 共用；startRev 由调用方在进入分支时捕获（changed 路径原先无任何重查，init 早期写入漏双查）。
async function replaceCommandSnapshotIfCurrent(
  sessionId: string,
  mainWindow: BrowserWindow,
  args: {
    startRev: number;
    isCurrent: () => boolean;
    commands: unknown[];
    source: 'init' | 'probe' | 'changed';
    ctx: CommandOriginContext | undefined;
    computeProjectFp: () => Promise<string | undefined> | string | undefined;
  },
): Promise<void> {
  if (!isSessionActive(sessionId) || !args.isCurrent() || sdkCommandRegistry.getRevision(sessionId) !== args.startRev) return;
  const projectFp = await args.computeProjectFp();
  // 指纹 IO 是第二个异步窗——返回后代际/现役可能已推进，重查失败即放弃本次写入。
  if (!isSessionActive(sessionId) || !args.isCurrent() || sdkCommandRegistry.getRevision(sessionId) !== args.startRev) return;
  const snap = sdkCommandRegistry.replace(sessionId, args.commands, args.source, args.ctx, getUserOriginFingerprint(), projectFp);
  emitCommandChanged(sessionId, mainWindow, snap);
}

/**
 * 新会话创建后立即在后台发起命令发现。成功 → registry 全量写入 source:'probe' 快照并推 COMMANDS_CHANGED；
 * 失败/无 exe → degraded（保留缓存命令）；SDK 无 supportedCommands → degraded（由真实 query init 兜底）。
 * 不阻塞普通聊天；返回的 Promise 在 probe 结束后 resolve。
 */
export async function startCommandProbe(sessionId: string, mainWindow: BrowserWindow, opts: SpawnOptions = {}): Promise<void> {
  // hb13-v B6（F5 / hb12-CMD-10）：探测中幂等——存活探针直接复用其 donePromise（等待完成后
  // 返回），不再 cancel+respawn；10s 节流窗后重开菜单不再反复 spawn/abort。aborted=true
  //（取消中/残留）探针不可复用，仍走下方有限超时取消清理。
  const existing = commandProbes.get(sessionId);
  if (existing && !existing.aborted) {
    await existing.donePromise;
    return;
  }
  // N3：先等待已有 probe 取消结束（有限超时），避免两个 probe 并发创建/退出 Claude Code 进程。
  await cancelCommandProbeInternal(sessionId, 1000);
  // N5：重启后打开已有会话时 activeSessions 可能为空（并非所有打开会话的路径都调用 markSessionActive，
  // 如 COMMANDS_GET 的 needsRefreshProbeOnly 只重探分支即不登记），probe 不应因此被拦截。会话存活的判据是
  // 「内存活跃 或 DB 中真实存在（未删除）」；删除会话会同时撤销 activeSessions 登记与 DB 记录。getSession 结果同时供下方 N1 配置合并复用。
  let sessionFromDb: ReturnType<typeof sessionRepo.getSession> = null;
  try {
    sessionFromDb = sessionRepo.getSession(sessionId);
  } catch (e) {
    logger.warn(`[${sessionId}] 读取会话失败：${e instanceof Error ? e.message : String(e)}`);
  }
  if (!isSessionActive(sessionId) && !sessionFromDb) return;
  // N3：活跃聊天 query 时不并发启动 probe——只标 stale（真实 query init 会兜底发现命令）。
  if (isEntryActive(entries.get(sessionId))) {
    emitCommandChanged(sessionId, mainWindow, sdkCommandRegistry.setStatusPreservingCommands(sessionId, 'stale'));
    return;
  }
  // N1：增量 opts（SESSION_UPDATE 只传 patch）用完整 Session 配置补全，保证探测上下文与会话一致。
  const fullOpts = mergeSpawnOptions(sessionFromDb, opts);
  // O1：buildProbeSdkOptions 内部（模型映射/settings 投影/权限更新）异常时兜底 degraded，
  // fire-and-forget 不允许 unhandled rejection。
  let probeSdk: { options: Record<string, unknown>; exe: string | undefined };
  try {
    probeSdk = buildProbeSdkOptions(fullOpts, sessionId);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    const snap = sdkCommandRegistry.setStatusPreservingCommands(sessionId, 'degraded', `命令探测失败：${message}`);
    emitCommandChanged(sessionId, mainWindow, snap);
    return;
  }
  const { options, exe } = probeSdk;
  if (!exe) {
    const snap = sdkCommandRegistry.setStatusPreservingCommands(sessionId, 'degraded', '未检测到本地 Claude Code，无法发现 Slash 命令');
    emitCommandChanged(sessionId, mainWindow, snap);
    return;
  }
  // F3：工作目录/会话设置变化导致的重新探测——已有 ready/degraded 快照标 stale（保留旧命令供本地
  // 过滤，UI 显示“可能不是最新”），无快照则 loading。
  if (!sdkCommandRegistry.has(sessionId)) {
    emitCommandChanged(sessionId, mainWindow, sdkCommandRegistry.setStatusPreservingCommands(sessionId, 'loading'));
  } else if (
    sdkCommandRegistry.get(sessionId).status === 'ready' ||
    sdkCommandRegistry.get(sessionId).status === 'degraded'
  ) {
    emitCommandChanged(sessionId, mainWindow, sdkCommandRegistry.setStatusPreservingCommands(sessionId, 'stale'));
  }
  let resolveDone!: () => void;
  const donePromise = new Promise<void>((r) => {
    resolveDone = r;
  });
  const entry: CommandProbeEntry = {
    query: null,
    abortController: new AbortController(),
    aborted: false,
    queryInstance: ++nextProbeInstance.value,
    donePromise,
    resolveDone,
  };
  commandProbes.set(sessionId, entry);
  void runCommandProbe(sessionId, mainWindow, options, entry);
  await donePromise;
}

const PROBE_TIMEOUT_MS = 30_000;
const SUPPORTED_COMMANDS_TIMEOUT_MS = 8_000;

// P3-4：全局 CLI 缺失标志。runGlobalCommandProbeInternal 无 exe 时置位；仅在启动新探测尝试时
// （runGlobalCommandProbe 入口）无条件清位（成败无关），此后若仍无 exe 会在探测内部重新置位。
// COMMANDS_GET 只读分流据此给暂态会话返回 degraded 快照而非永久 loading。
let globalCliMissing = false;
export function isGlobalCliMissing(): boolean {
  return globalCliMissing;
}

// hb10-CMD-07：全局探测失败标志（三失败路：构建 throw/运行失败/supportedCommands 失败）——
// COMMANDS_GET 只读分流据此返回显式失败快照（暂态菜单显示失败而非永久 loading）；
// 新探测入口无条件清位（与 globalCliMissing 同生命周期）。
let globalProbeError = false;
export function isGlobalProbeFailed(): boolean {
  return globalProbeError;
}

async function runCommandProbe(
  sessionId: string,
  mainWindow: BrowserWindow,
  options: Record<string, unknown>,
  entry: CommandProbeEntry,
): Promise<void> {
  const hardTimer = setTimeout(() => {
    entry.aborted = true;
    try {
      entry.abortController.abort();
    } catch {
      // ignore
    }
  }, PROBE_TIMEOUT_MS);
  try {
    const query = await startSdkQuery(controlPromptIterable(), { ...options, abortController: entry.abortController });
    if (entry.aborted || !isSessionActive(sessionId) || !isCurrentProbe(sessionId, entry)) {
      try {
        await query.interrupt();
      } catch {
        // ProcessTransport not ready → ignore
      }
      return;
    }
    entry.query = query;
    for await (const msg of query as AsyncGenerator<Record<string, unknown>, void>) {
      if (!isSessionActive(sessionId) || !isCurrentProbe(sessionId, entry) || entry.aborted) break;
      const t = msg.type as string;
      const st = msg.subtype as string | undefined;
      if (t === 'system' && st === 'init') {
        // 独立 probe 也必须先保存 init 来源上下文；否则 supportedCommands 结果会用空 ctx 分类。
        sessionCommandCtx.set(sessionId, buildCommandOriginContext(msg as Record<string, unknown>, sessionId));
        await resolveAndApplyProbeCommands(sessionId, mainWindow, query, entry);
        break; // 拿到命令即退出消费循环
      }
    }
  } catch (e) {
    if (isSessionActive(sessionId) && isCurrentProbe(sessionId, entry)) {
      const message = e instanceof Error ? e.message : String(e);
      const snap = sdkCommandRegistry.setStatusPreservingCommands(sessionId, 'degraded', `命令探测失败：${message}`);
      emitCommandChanged(sessionId, mainWindow, snap);
    }
  } finally {
    clearTimeout(hardTimer);
    // Task 1 实测：流结束后 interrupt 会抛 ProcessTransport is not ready for writing → catch ignore；
    // abortController.abort() 作为硬杀兜底（与 runQuery 一致）。
    try {
      await entry.query?.interrupt();
    } catch {
      // ignore
    }
    try {
      entry.abortController.abort();
    } catch {
      // ignore
    }
    if (isCurrentProbe(sessionId, entry)) commandProbes.delete(sessionId);
    entry.resolveDone();
  }
}

/**
 * review-v2 §5：SDK 子进程的 userHome 可能被 advancedJson.env 的 USERPROFILE/HOME 覆盖。
 * buildSpawnEnv() 先 {...process.env} 再注入 advancedJson.env 块，其中可能含 USERPROFILE/HOME——
 * 该 env 经 SDK options 传给 Claude Code 子进程。证据扫描必须用与子进程一致的 userHome，
 * 否则 SDK 发现的 Skill 在证据扫描中找不到对应磁盘证据，分类回退到 unknown。
 * 导出给 index.ts 注入 command-source-watcher（D3 用户级根锚点，同一口径）。
 */
export function effectiveUserHome(): string | undefined {
  const env = buildSpawnEnv();
  return env.USERPROFILE || env.HOME;
}

/** 从 system.init 消息提取命令来源分类上下文（Task 2）。 */
function buildCommandOriginContext(
  sdkMsg: Record<string, unknown>,
  sessionId?: string,
): CommandOriginContext {
  const skills = Array.isArray(sdkMsg.skills)
    ? (sdkMsg.skills as unknown[]).filter((s): s is string => typeof s === 'string')
    : [];
  const plugins = Array.isArray(sdkMsg.plugins)
    ? (sdkMsg.plugins as Array<Record<string, unknown>>)
        .map((p) => (typeof p?.name === 'string' ? p.name : ''))
        .filter((n) => n.length > 0)
    : [];
  const slashCommands = Array.isArray(sdkMsg.slash_commands)
    ? (sdkMsg.slash_commands as unknown[]).filter((s): s is string => typeof s === 'string')
    : [];
  // review-v2 §5：证据扫描的 userHome 必须与 SDK 子进程一致——用 buildSpawnEnv() 的 effective env，
  // 而非宿主 process.env 默认值（advancedJson.env 可能覆盖 USERPROFILE/HOME）。
  const userHome = effectiveUserHome();
  const cwd = typeof sdkMsg.cwd === 'string' ? sdkMsg.cwd : undefined;
  const rawPlugins = Array.isArray(sdkMsg.plugins) ? (sdkMsg.plugins as Array<{ name: string; path?: string }>) : [];
  const evidence = buildCommandOriginEvidence({
    cwd,
    plugins: rawPlugins,
    ...(userHome ? { userHome } : {}),
  });
  // review-v1 §5.1：保存 init 时的 cwd + plugin 路径种子，供 commands_changed 刷新证据时重扫项目来源。
  if (sessionId) {
    sessionProvenanceSeeds.set(sessionId, { cwd, plugins: rawPlugins });
  }
  return { skills, plugins, slashCommands, evidence };
}

/**
 * review-v1 §5.1：commands_changed 时按当前会话 cwd 重新扫描项目来源证据。
 * init 时冻结的 evidence 不反映会话过程中新增/修改/删除的项目命令文件（.claude/skills、.claude/commands）；
 * commands_changed 表示命令列表已变化，必须重建 evidence 以正确分类新增/变更的项目命令。
 * skills/plugins/slashCommands 名称集合沿用 init（SDK canonical 视图，不随项目文件变化）；
 * evidence 部分（文件来源映射）按当前磁盘状态重扫。
 */
function refreshCommandOriginContext(sessionId: string, queryCwd?: string): CommandOriginContext {
  const ctx = sessionCommandCtx.get(sessionId);
  const seed = sessionProvenanceSeeds.get(sessionId);
  // review-v2 §5：与 buildCommandOriginContext 一致，用 effective env 的 userHome。
  const userHome = effectiveUserHome();
  // review-v9 §4（实测修复）：commands_changed 可能早于 system:init 到达，或 seed 冻结的是
  // 旧 cwd 的 init（实测：会话创建时 probe 用全局默认 cwd，设置 workingDir 后首个 query 的
  // changed 若沿用 seed cwd，会把新 cwd 的 project skill 分类成 unknown）。当前 query 的 cwd
  // 才是 CLI 本次扫描的真实根目录——优先于 seed，并回写 seed 供后续刷新使用。
  const cwd = queryCwd ?? seed?.cwd;
  if (queryCwd && queryCwd !== seed?.cwd) {
    sessionProvenanceSeeds.set(sessionId, { cwd: queryCwd, plugins: seed?.plugins ?? [] });
  }
  const evidence = buildCommandOriginEvidence({
    cwd,
    plugins: seed?.plugins ?? [],
    ...(userHome ? { userHome } : {}),
  });
  if (ctx) {
    return { skills: ctx.skills, plugins: ctx.plugins, slashCommands: ctx.slashCommands, evidence };
  }
  // init 未处理（commands_changed 早于 init 到达）：名称集合为空——分类由 evidence（文件来源
  // 映射）+ '(user)' 描述标记 + KNOWN_BUILTIN_NAMES 兜底完成，不再返回 EMPTY 导致 unknown 固化。
  return { skills: [], plugins: [], slashCommands: [], evidence };
}

/** 从 cwd 向上收集存在的 CLAUDE.md 候选（CC 会加载的上下文文件，Task 3 诊断用）。 */
function findClaudeMdCandidates(cwd: string): string[] {
  const candidates: string[] = [];
  let dir = cwd;
  for (let i = 0; i < 8 && dir; i++) {
    const p = path.join(dir, 'CLAUDE.md');
    if (existsSync(p)) candidates.push(p);
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return candidates;
}

/**
 * Task 3 Step 5：SDK 官方 resolveSettings 诊断（不 spawn CLI）。
 * 返回可克隆摘要：来源级联（source + path）、可见 CLAUDE.md 候选、effective 键名。
 * 绝不回传 effective 的值（可能含 env/API key 等秘密）——只取键名，日志与 IPC 一律脱敏。
 * G2（2026-09-20）：另附逐层敏感 env 键名 envKeysBySource（同样只回键名不回值）。
 */
export async function getNativeSettingsDiagnostic(cwd: string): Promise<{
  cwd: string;
  sources: Array<{ source: string; path?: string }>;
  claudeMdCandidates: string[];
  effectiveKeys: string[];
  envKeysBySource: Array<{ source: 'user' | 'project' | 'local'; path: string; envKeys: string[] }>;
}> {
  const sdk = (await importSdk()) as unknown as { resolveSettings?: (opts: { cwd: string }) => Promise<Record<string, any>> };
  if (typeof sdk.resolveSettings !== 'function') {
    throw new Error('SDK 未导出 resolveSettings（Task 3 原生 settings 诊断依赖）');
  }
  const resolved = await sdk.resolveSettings({ cwd });
  // G2 透明性警示：逐层定位原生 settings 文件并提取敏感 env 键名（只回键名，永不回值）。
  // user 层 Windows 多候选 home（USERPROFILE 与 HOME，两候选同先例 claude-code-command-e2e-verify，
  // 按 resolve 规范化去重，两候选文件不同则都报、path 字段区分）；project/local 层按 cwd。
  // 文件缺失/不可读 → 该层不出现；诊断是可选能力，全链不抛错。
  const envKeysBySource: Array<{ source: 'user' | 'project' | 'local'; path: string; envKeys: string[] }> = [];
  const collectEnvKeys = (source: 'user' | 'project' | 'local', filePath: string): void => {
    let raw: string;
    try {
      raw = readFileSync(filePath, 'utf-8');
    } catch {
      return; // 文件不存在/不可读：该层静默跳过
    }
    const envKeys = sensitiveEnvKeys(raw);
    if (envKeys.length > 0) envKeysBySource.push({ source, path: filePath, envKeys });
  };
  const userHomeDirs: string[] = [];
  if (process.platform === 'win32') {
    if (process.env.USERPROFILE) userHomeDirs.push(process.env.USERPROFILE);
    if (process.env.HOME) userHomeDirs.push(process.env.HOME);
  } else if (process.env.HOME) {
    userHomeDirs.push(process.env.HOME);
  }
  const seenUserHomeDirs = new Set<string>();
  for (const dir of userHomeDirs) {
    const normalized = path.resolve(dir);
    if (seenUserHomeDirs.has(normalized)) continue;
    seenUserHomeDirs.add(normalized);
    collectEnvKeys('user', path.join(normalized, '.claude', 'settings.json'));
  }
  collectEnvKeys('project', path.join(cwd, '.claude', 'settings.json'));
  collectEnvKeys('local', path.join(cwd, '.claude', 'settings.local.json'));
  return {
    cwd,
    sources: Array.isArray(resolved?.sources)
      ? resolved.sources.map((s: any) => ({
          source: typeof s?.source === 'string' ? s.source : 'unknown',
          ...(typeof s?.path === 'string' && s.path ? { path: s.path } : {}),
        }))
      : [],
    claudeMdCandidates: findClaudeMdCandidates(cwd),
    effectiveKeys:
      resolved?.effective && typeof resolved.effective === 'object'
        ? Object.keys(resolved.effective)
        : [],
    envKeysBySource,
  };
}

async function resolveAndApplyProbeCommands(
  sessionId: string,
  mainWindow: BrowserWindow,
  query: Query,
  entry: CommandProbeEntry,
): Promise<void> {
  if (typeof query.supportedCommands !== 'function') {
    if (isSessionActive(sessionId) && isCurrentProbe(sessionId, entry)) {
      const snap = sdkCommandRegistry.setStatusPreservingCommands(sessionId, 'degraded', 'SDK 不支持 supportedCommands');
      emitCommandChanged(sessionId, mainWindow, snap);
    }
    return;
  }
  const startRev = sdkCommandRegistry.getRevision(sessionId);
  let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    const rawCommands = await Promise.race([
      query.supportedCommands(),
      new Promise<never>((_, reject) => {
        // O3：记录定时器句柄，supportedCommands 先 resolve 时在 finally 清理。
        timeoutTimer = setTimeout(() => reject(new Error('supportedCommands timeout')), SUPPORTED_COMMANDS_TIMEOUT_MS);
      }),
    ]);
    // F4：只有仍是启动时代际（期间无 commands_changed 等 replace）才写入，防旧 probe 覆盖新列表。
    // hb13-v B6：守卫收口至 replaceCommandSnapshotIfCurrent（三查 + 指纹 IO 后二次重查再落盘）。
    await replaceCommandSnapshotIfCurrent(sessionId, mainWindow, {
      startRev,
      isCurrent: () => isCurrentProbe(sessionId, entry),
      commands: Array.isArray(rawCommands) ? rawCommands : [],
      source: 'probe',
      ctx: sessionCommandCtx.get(sessionId),
      computeProjectFp: () => getProjectOriginFingerprint(
        sessionRepo.getSession(sessionId)?.workingDir ?? getConfig().workingDirectory,
      ),
    });
  } catch (e) {
    if (isSessionActive(sessionId) && isCurrentProbe(sessionId, entry)) {
      const message = e instanceof Error ? e.message : String(e);
      const snap = sdkCommandRegistry.setStatusPreservingCommands(sessionId, 'degraded', `supportedCommands 失败：${message}`);
      emitCommandChanged(sessionId, mainWindow, snap);
    }
  } finally {
    clearTimeout(timeoutTimer);
  }
}

/**
 * 取消某会话的命令探测并等待其结束（有限超时）。CHAT_SEND 触发真实 query 前调用，保证 probe 与真实
 * query 不并行（Task 4 §7）。取消失败不阻塞普通发送超过短超时。
 */
export async function cancelCommandProbe(sessionId: string, timeoutMs = 1_500): Promise<void> {
  await cancelCommandProbeInternal(sessionId, timeoutMs);
}

async function cancelCommandProbeInternal(sessionId: string, timeoutMs: number): Promise<void> {
  const entry = commandProbes.get(sessionId);
  if (!entry) return;
  entry.aborted = true;
  try {
    entry.abortController.abort();
  } catch {
    // ignore
  }
  try {
    await entry.query?.interrupt();
  } catch {
    // ProcessTransport not ready → ignore
  }
  await Promise.race([entry.donePromise, new Promise<void>((r) => setTimeout(r, timeoutMs))]);
}

// hb12-CMD-01：取消全部 per-session 命令探针——app before-quit 与 cancelGlobalCommandProbe 并列调用
//（killAllProcesses 不扫 probe 子进程，遗留即孤儿 claude）。形态对齐 cancelCommandProbeInternal：
// 记账（aborted=true，在飞回调据此丢弃结果）→ abort → interrupt → 有限等待 donePromise。
export async function cancelAllCommandProbes(timeoutMs = 500): Promise<void> {
  const entries = [...commandProbes.entries()];
  await Promise.all(
    entries.map(async ([sid, entry]) => {
      entry.aborted = true;
      try {
        entry.abortController.abort();
      } catch {
        // ignore
      }
      try {
        await entry.query?.interrupt();
      } catch {
        // ProcessTransport not ready → ignore
      }
      await Promise.race([entry.donePromise, new Promise<void>((r) => setTimeout(r, timeoutMs))]);
      if (isCurrentProbe(sid, entry)) commandProbes.delete(sid);
    }),
  );
}

// ── 全局兜底命令探测（无会话绑定）──
// 启动（index.ts whenReady / macOS activate 恢复同管道）与 watcher 指纹热刷新（D4）共用此入口，
// 运行期会反复执行：复用 buildProbeSdkOptions（哨兵 sessionId，applySessionPermissionUpdates
// 无害退化）+ startSdkQuery + controlPromptIterable。结果写入 registry.globalFallback，作为「无 per-session
// 快照会话」的兜底（重启后旧会话立即可用 + 探测异常容错）。per-session 快照永远优先。
// 不走 per-session 的 isSessionActive 守卫 / revision / commandProbes map；并发触发由幂等锁吞掉
//（已有探测在跑则跳过，触发方按返回值感知——watcher 据此延迟重试）。
const GLOBAL_PROBE_SESSION_ID = '__global_command_probe__';

interface GlobalProbeEntry {
  query: Query | null;
  abortController: AbortController;
  donePromise: Promise<void>;
  resolveDone: () => void;
  /** P2a（2026-11-27 计划 §2.1）：启动时刻（遥测用；终态收口不依赖）。 */
  startedAt: number;
  /**
   * P2a 代际守卫：被 refreshGlobalCommands 接替的旧探针置 true——其 finally 收口据此静默退出
   * （不覆盖新探测轮的错误旗标、不误广播旧错误），两处 catch（主 catch / supportedCommands）
   * 的 globalProbeError 落旗标同受本守卫约束（fix-r2 F1：旧探针迟到失败不得污染新轮旗标），
   * 且仅 globalProbe === entry 才清引用，防旧探针异步收尾误清新探针。
   */
  superseded: boolean;
  /**
   * R2-P2-1（round-002）：接替链——被 refreshGlobalCommands 接替时记录接替者 entry，使转等可沿
   * 链追至终态探针（单次 if 转接在 3 路重叠刷新 / 快后继先失败清槽两形态下返假错或丢精确
   * terminalError）。仅 refreshGlobalCommands 启动新探针后写入（顶部 superseded 块内 globalProbe
   * 已清 null，彼时无接替者可记）。
   */
  supersededBy?: GlobalProbeEntry;
  /**
   * P2-5（fix-r1 round-001）：失败终态与 finally 广播同源的错误文案（仅 !succeeded && !superseded
   * 收口路写入）——refreshGlobalCommands 失败分支据此精确复用，不再以笼统文案覆写丢失超时/异常原因。
   */
  terminalError?: string;
}
let globalProbe: GlobalProbeEntry | null = null;

/**
 * Test-only（R2-P2-1 round-002 review R3-F1/M-A-1：while 双守卫运行时注入测试缝隙）：返回当前全局
 * 探针 entry 的引用（null = 无活跃探针）。真实代码路径的接替者恒为新 entry（refreshGlobalCommands
 * 的 if (stale && globalProbe) 守卫），supersededBy 自环 / 二节点环 / 断链不可达，双守卫（hops<16 与
 * next===decided）此前仅有源形断言——测试经本缝隙对 entry 注入上述异常形态后断言有限跳终止。
 * 与 __setSdkQueryFactoryForTest 同款纪律：仅测试读写，无 IPC/API/环境变量暴露，生产逻辑零改动
 *（entry 字段由测试用毕自行失效——entry 随探测 finally 收口，不跨用例存活）。
 */
export function __getGlobalProbeEntryForTest(): GlobalProbeEntry | null {
  return globalProbe;
}

// D6：globalFallback 为空时的节流重试。启动探测只跑一次且失败无重试（index.ts whenReady），
// CLI 缺失/瞬态失败后，靠这条路径在用户下次打开命令菜单（COMMANDS_GET 只读分流）时自然重试，
// 不做轮询。「上次尝试时刻」在 runGlobalCommandProbe 入口推进——成败都计入节流窗口。
let lastGlobalProbeAttemptAt = 0;

/** globalFallback 为 null 且距上次全局探测尝试 ≥ maxAgeMs 时 fire-and-forget 重探（幂等锁在 runGlobalCommandProbe 内）。 */
export function ensureGlobalCommandProbeFresh(mainWindow: BrowserWindow, maxAgeMs = 60_000): void {
  if (sdkCommandRegistry.getGlobalFallback()) return; // 已有兜底：无需重试
  if (Date.now() - lastGlobalProbeAttemptAt < maxAgeMs) return; // 节流：距上次尝试不足 maxAgeMs
  runGlobalCommandProbe(mainWindow);
}

/**
 * S5（2026-10-22 six-issues §7.1）：显式刷新通道——Skill 页「立即刷新」经 COMMANDS_REFRESH_GLOBAL
 * 到此。与 ensureGlobalCommandProbeFresh 的差异：绕过 60s 节流与「仅 globalFallback 为空时生效」
 * 条件，无条件跑一次探测（用户显式意图，probe spawn 成本可接受）；复用 runGlobalCommandProbe 幂等锁
 * 做在飞去重——探测已在跑则 await 同一 donePromise（不并发 spawn、不打断在飞探测），与 watcher 自动
 * 重探/手动刷新并发安全。完成后既有 applyGlobalProbeCommands → emitGlobalCommandsChanged 自动广播
 * （快照 REPLACE 幂等，渲染层 diff 各以自己记录的 before 集计算）。手动刷新成功顺带在 runGlobalCommandProbe
 * 入口推进 lastGlobalProbeAttemptAt，后续 D6 节流窗口自然顺延。
 * 失败不 throw：CLI 缺失 / hb10-CMD-07 三路失败旗标置位时，不以 registry 兜底为 null 为前提——即使存在
 * 旧快照也返回显式失败终态快照（degraded/error，commands 空、哨兵 sessionId；F1，2026-10-24 review），
 * 错误文案对齐 shared/commands-get.ts 只读分流 degraded 快照——渲染层沿既有 snap-status 错误条呈现，
 * 不崩溃。
 * P2a（2026-11-27 计划 §2.1 修复点 2）：不再复用可能僵死的在飞探针（旧逻辑探测中直接 await 同一
 * donePromise，会卡到 30s 硬超时，用户点「立即刷新」无响应）——顶部标记旧探针 superseded 接替 +
 * 清 globalProbe 引用 + abort()，interrupt 以 void fire-and-forget 兜底僵死子进程（不阻塞等待旧
 * donePromise）。旧探针 finally 据 superseded 静默退出：不覆盖下方清位后的旗标、不误广播旧错误
 * （连续点刷新不产生双探针竞态的代际防线）。随后重置 globalProbeError / globalCliMissing 并重启新探针，
 * await 新 entry.donePromise 后返回终态快照（失败为带 error 的终态而非卡死 loading）。
 */
export async function refreshGlobalCommands(mainWindow: BrowserWindow): Promise<SessionCommandSnapshot> {
  const stale = globalProbe;
  if (stale) {
    stale.superseded = true;
    globalProbe = null;
    try {
      stale.abortController.abort();
    } catch {
      // ignore
    }
    void stale.query?.interrupt().catch(() => {});
  }
  globalProbeError = false;
  globalCliMissing = false;
  runGlobalCommandProbe(mainWindow);
  const entry = globalProbe;
  // R2-P2-1（round-002）：接替链起点——新探针已启动（globalProbe 为新 entry）后，旧探针记录
  // 接替者；顶部 superseded 块内 globalProbe 已被清 null，彼时写守卫恒 false，必须落在此处。
  if (stale && globalProbe) stale.supersededBy = globalProbe;
  if (entry) await entry.donePromise;
  // P2-5 → R2-P2-1（round-002）：双端并发刷新接替面——被接替 entry 升级为沿 supersededBy 链
  // 追至终态探针再统一判定。单次 if 转接在两形态下失效：① 3 路重叠刷新 R1→R2→R3，R1 转等 R2
  // 后 R2 又被 R3 接替，R2 静默落定不再转等，R1 在 R3 正常探测期间返假错；② 快后继先失败清槽
  //（globalProbe 已 null），慢探针唤醒跳过转接、decided 停在无 terminalError 的旧探针，退回笼统
  // 文案。while 带 hops<16 上限防自环；链断（无记录且无活跃探针）就地以当前 decided 判定。
  let decided = entry;
  let hops = 0;
  while (decided?.superseded && hops < 16) {
    const next = decided.supersededBy ?? globalProbe;
    if (!next || next === decided) break;
    decided = next;
    hops += 1;
    await decided.donePromise;
  }
  // F1（2026-10-24 review）：手动刷新所 await 的探测失败时，不得把探测前的旧 ready 快照当成功返回。
  // 旗标在 runGlobalCommandProbe 入口清位，此刻的值精确反映刚结束的这次探测；显式失败终态快照
  // 让渲染层沿 snap-status 错误条呈现、delta/lastAdded 不被误清（计划 §7.4）。watcher 后台路径
  // 不受影响（emitGlobalCommandsChanged 只在成功写 registry 后广播）。
  // P2-5：错误文案优先复用 decided.terminalError（与 finally 广播同源，保留超时/异常精确原因）。
  if (globalCliMissing || isGlobalProbeFailed()) {
    return {
      sessionId: GLOBAL_FALLBACK_SESSION_ID,
      commands: [],
      status: globalCliMissing ? 'degraded' : 'error',
      source: 'cache',
      updatedAt: new Date().toISOString(),
      error: globalCliMissing
        ? '未检测到本地 Claude Code，无法发现 Slash 命令'
        : (decided?.terminalError ?? '命令探测失败，可重试（点「立即刷新」重试）'),
    };
  }
  const fallback = sdkCommandRegistry.getGlobalFallback();
  if (fallback) return fallback;
  if (globalCliMissing) {
    return {
      sessionId: GLOBAL_FALLBACK_SESSION_ID,
      commands: [],
      status: 'degraded',
      source: 'cache',
      updatedAt: new Date().toISOString(),
      error: '未检测到本地 Claude Code，无法发现 Slash 命令',
    };
  }
  return {
    sessionId: GLOBAL_FALLBACK_SESSION_ID,
    commands: [],
    status: 'error',
    source: 'cache',
    updatedAt: new Date().toISOString(),
    error: '命令探测失败，可重试（点「立即刷新」重试）',
  };
}

/**
 * 启动一次全局兜底命令探测（幂等：已有在跑则跳过）。fire-and-forget 调用。
 * 返回 true = 本次真正启动；false = 已有探测在跑被幂等锁吞掉。
 * review-v1 发现1：watcher 触发据此感知被吞并延迟重试，否则该次磁盘变更永久丢失
 * （指纹已更新为最新，后续无新事件不再比对）。index.ts 启动调用等不看返回值，天然兼容。
 */
export function runGlobalCommandProbe(mainWindow: BrowserWindow): boolean {
  if (globalProbe) return false;
  globalCliMissing = false; // P3-4：新探测尝试启动即清「CLI 缺失」标志（exe 装好后重试可见效）
  globalProbeError = false; // hb10-CMD-07：新尝试清失败标志
  lastGlobalProbeAttemptAt = Date.now();
  let resolveDone!: () => void;
  const donePromise = new Promise<void>((r) => {
    resolveDone = r;
  });
  const entry: GlobalProbeEntry = {
    query: null,
    abortController: new AbortController(),
    donePromise,
    resolveDone,
    startedAt: Date.now(),
    superseded: false,
  };
  globalProbe = entry;
  void runGlobalCommandProbeInternal(mainWindow, entry);
  return true;
}

async function runGlobalCommandProbeInternal(mainWindow: BrowserWindow, entry: GlobalProbeEntry): Promise<void> {
  // P2a（2026-11-27 计划 §2.1 修复点 1）终态闭环三标志：succeeded 仅在收到 system/init 并完成
  // applyGlobalProbeCommands 后置 true；timedOut 在 hardTimer 回调 abort 前置 true；failureReason
  // 由 catch 记录。finally 统一收口——超时 abort 无 throw / 流提前结束无 init / spawn 前失败 三条
  // 此前遗漏路径（只落旗标、从不广播，渲染层永停「正在探测」）在此落显式终态快照并广播。
  let succeeded = false;
  let timedOut = false;
  let failureReason = '';
  const hardTimer = setTimeout(() => {
    timedOut = true;
    try {
      entry.abortController.abort();
    } catch {
      // ignore
    }
  }, PROBE_TIMEOUT_MS);
  try {
    // 复用 probe 的 options builder（空 SpawnOptions + 哨兵 sessionId）：仅构造内存 options.settings，不写盘；
    // applySessionPermissionUpdates 对未知 sessionId 查表返回 undefined → 原样 permissions。
    let probeSdk: { options: Record<string, unknown>; exe: string | undefined };
    try {
      probeSdk = buildProbeSdkOptions({}, GLOBAL_PROBE_SESSION_ID);
    } catch (e) {
      // R2-P3-1（round-002）：failureReason 同步记录——finally 终态文案据此精确复用真实构建异常
      // （缺此行退化为「未能获取初始化响应」笼统兜底、丢失原因）；置错同受 superseded 守卫
      // （被接替旧探针的构建迟到失败不得污染新轮旗标，与 fix-r2 F1 主 catch 同语义）。
      if (!entry.superseded) globalProbeError = true;
      failureReason = e instanceof Error ? e.message : String(e);
      logger.warn(`[global-probe] 构建探测选项失败：${failureReason}`);
      return;
    }
    const { options, exe } = probeSdk;
    if (!exe) {
      // P3-4：无 CLI 时置全局缺失标志——暂态会话（只读分流，无 per-session probe）的斜杠菜单
      // 此前永远停在 loading（fallback null → loading 快照）。COMMANDS_GET 读该标志返回 degraded
      // 快照（显式失败出口，菜单显示「未检测到本地 Claude Code」）；再次打开菜单时
      // ensureGlobalCommandProbeFresh 天然重试（D6 节流），exe 装好后新探测入口无条件清位。
      globalCliMissing = true;
      return;
    }
    const query = await startSdkQuery(controlPromptIterable(), { ...options, abortController: entry.abortController });
    if (entry.abortController.signal.aborted) {
      try {
        await query.interrupt();
      } catch {
        // ignore
      }
      return;
    }
    entry.query = query;
    for await (const msg of query as AsyncGenerator<Record<string, unknown>, void>) {
      if (entry.abortController.signal.aborted) break;
      const t = msg.type as string;
      const st = msg.subtype as string | undefined;
      if (t === 'system' && st === 'init') {
        // P1-1（fix-r1 round-001）：仅 apply 成功（setGlobalFallback + emit 完成）才算成功；
        // 失败路（缺失 supportedCommands / aborted / supportedCommands 抛错）写 failureReason
        // 交 finally 统一置 globalProbeError 并广播 terminalSnap——第三失败路不再漏广播卡 loading。
        const res = await applyGlobalProbeCommands(
          mainWindow,
          query,
          entry,
          buildCommandOriginContext(msg as Record<string, unknown>),
        );
        if (res.ok) {
          succeeded = true; // P2a：仅收到 system/init 且 apply 完成（未抛错）才算成功
        } else {
          failureReason = res.error ?? '全局命令探测失败（applyGlobalProbeCommands 未返回错误详情）';
        }
        break; // 拿到命令即退出消费循环
      }
    }
  } catch (e) {
    // fix-r2 F1：落旗标受 superseded 守卫——被 refreshGlobalCommands 接替的旧探针迟到失败
    // （迟到失败真实形态见 Q1 裁决三形：abort 对 for-await 是 clean break 非 throw，主 catch 实测只接 V2b supportedCommands REJECT / V3 spawn 失败 THROW——round-002 fix-r2-backend-report §3；R4 后M② 订正）
    // 在新探针重置旗标之后到达时，不得把成功的新探测误报为 error 终态；
    // failureReason/logger 保留（可观测性不受守卫影响）。
    if (!entry.superseded) globalProbeError = true; // hb10-CMD-07：落终态
    failureReason = e instanceof Error ? e.message : String(e);
    logger.warn(`[global-probe] 探测失败：${failureReason}`);
  } finally {
    clearTimeout(hardTimer);
    // P2a 终态收口（在 globalProbe 清理之前）：已被用户新刷新接替的旧探针静默退出——不覆盖新探测
    // 轮的错误旗标、不误广播旧错误；失败路（!succeeded）强制置错（覆盖超时 / 无 throw 中止 /
    // 流提前结束无 system/init 三条遗漏路径）并构造显式终态快照广播。绝不向 registry 覆写空数组
    //（commands 沿用 existingReady，保护已成功缓存；失败路不写 setGlobalFallback）。
    if (!succeeded && !entry.superseded) {
      const isMissing = globalCliMissing;
      if (!isMissing) globalProbeError = true;
      const existingReady = sdkCommandRegistry.getGlobalFallback();
      const errorMsg = isMissing
        ? '未检测到 Claude Code CLI，无法从引擎探测全局命令'
        : (timedOut
            ? `全局命令探测超时（>${Math.round(PROBE_TIMEOUT_MS / 1000)}s），请检查网络或配置后点击重试`
            : (failureReason || '全局命令探测未能获取初始化响应，请点击重试'));
      const terminalSnap: SessionCommandSnapshot = {
        sessionId: GLOBAL_FALLBACK_SESSION_ID,
        status: isMissing ? 'degraded' : 'error',
        source: 'cache',
        commands: existingReady?.commands ?? [],
        updatedAt: new Date().toISOString(),
        error: errorMsg,
      };
      entry.terminalError = errorMsg; // P2-5（fix-r1 round-001）：与广播同源，供 refreshGlobalCommands 失败分支复用
      emitGlobalCommandsChanged(mainWindow, terminalSnap);
    }
    try {
      await entry.query?.interrupt();
    } catch {
      // ProcessTransport not ready → ignore
    }
    try {
      entry.abortController.abort();
    } catch {
      // ignore
    }
    if (globalProbe === entry) globalProbe = null;
    entry.resolveDone();
  }
}

async function applyGlobalProbeCommands(
  mainWindow: BrowserWindow,
  query: Query,
  entry: GlobalProbeEntry,
  ctx: CommandOriginContext,
): Promise<{ ok: true } | { ok: false; error?: string }> {
  // P1-1（fix-r1 round-001）：改返结果对象——成功仅 setGlobalFallback + emitGlobalCommandsChanged
  // 完成后返 { ok:true }；缺失 supportedCommands / aborted / catch 三失败路均返 { ok:false, error }。
  // 旗标落置统一收敛到 runGlobalCommandProbeInternal 的 finally（失败判定单一出口，杜绝
  // 「apply 失败但 succeeded 已置 true」的第三失败路漏广播卡 loading）；superseded 静默语义由
  // 外层 finally 的 !entry.superseded 守卫承担，本函数不再自行落 globalProbeError 旗标。
  if (typeof query.supportedCommands !== 'function') {
    return { ok: false, error: 'SDK 未暴露 supportedCommands，无法发现全局 Slash 命令' };
  }
  let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    const rawCommands = await Promise.race([
      query.supportedCommands(),
      new Promise<never>((_, reject) => {
        // O3：记录定时器句柄，supportedCommands 先 resolve 时在 finally 清理。
        timeoutTimer = setTimeout(() => reject(new Error('supportedCommands timeout')), SUPPORTED_COMMANDS_TIMEOUT_MS);
      }),
    ]);
    if (entry.abortController.signal.aborted) {
      return { ok: false, error: '全局命令探测已被中止（超时硬停或被新刷新接替）' };
    }
    // 写入全局兜底（内部清洗 + 去重，与 replace 同款；带本次 init 的分类上下文）。
    const written = sdkCommandRegistry.setGlobalFallback(Array.isArray(rawCommands) ? rawCommands : [], 'probe', ctx);
    // D4：全局兜底热刷新广播——watcher 热刷新与启动探测共用此出口，暂态/空命令会话据此更新。
    emitGlobalCommandsChanged(mainWindow, written);
    // 回填（N7）：globalFallback 就绪后，对 activeSessions 中「命令仍为空」的会话补推兜底命令。不按 has(sid)
    // 判断——loading/degraded 已写入 snapshots 使 has 为 true，但命令可能仍空（probe 进行中/失败/兜底晚到）。
    // 按 commands 空判断：保留该会话当前 status（loading/degraded），用 setStatusPreservingCommands 补 cache 命令不清空。
    // P1-1：回填包独立 try/catch——回填失败只降级为日志，不翻转已完成的 setGlobalFallback+emit 成功判定。
    try {
      const fallback = sdkCommandRegistry.getGlobalFallback();
      if (fallback && fallback.commands.length > 0) {
        for (const sid of activeSessions) {
          const current = sdkCommandRegistry.get(sid);
          if (current.commands.length > 0) continue; // 已有命令（per-session ready 或已回填 cache），跳过
          const snap = sdkCommandRegistry.setStatusPreservingCommands(sid, current.status);
          emitCommandChanged(sid, mainWindow, snap);
        }
      }
    } catch (e) {
      logger.warn(`[global-probe] 兜底命令回填失败（不影响本次探测成功判定）：${e instanceof Error ? e.message : String(e)}`);
    }
    return { ok: true };
  } catch (e) {
    // fix-r2 F1 语义保留：本函数不再落旗标——被接替旧探针的迟到失败由外层 finally 的
    // !entry.superseded 守卫静默退出（supportedCommands 8s 定时器 reject / abort 致抛错是
    // 旧探针被接替后的可达触发窗），此处仅记录并以 { ok:false, error } 交外层统一收口。
    const msg = e instanceof Error ? e.message : String(e);
    logger.warn(`[global-probe] supportedCommands 失败：${msg}`);
    return { ok: false, error: msg };
  } finally {
    clearTimeout(timeoutTimer);
  }
}

/** 取消全局兜底探测并等待其结束（有限超时）。app 退出时调用，避免孤儿 claude 子进程。 */
export async function cancelGlobalCommandProbe(timeoutMs = 500): Promise<void> {
  const entry = globalProbe;
  if (!entry) return;
  try {
    entry.abortController.abort();
  } catch {
    // ignore
  }
  try {
    await entry.query?.interrupt();
  } catch {
    // ProcessTransport not ready → ignore
  }
  await Promise.race([entry.donePromise, new Promise<void>((r) => setTimeout(r, timeoutMs))]);
}

// Task 4 §2/§3：真实 query init 兜底命令发现。probe 是主路径（新会话创建即跑）；此处仅当 probe 未就绪
// （失败/未跑/SDK 不支持，snapshot 非 ready）时：先用 init.slash_commands 写名称级早期快照（source:'init'），
// 再异步调 supportedCommands 补完整描述。probe 已 ready 则跳过（commands_changed 负责后续刷新）。
async function maybeDiscoverCommandsFromInit(
  sessionId: string,
  mainWindow: BrowserWindow,
  entry: SessionEntry,
  sdkMsg: Record<string, unknown>,
  query: Query,
): Promise<void> {
  if (!isSessionActive(sessionId) || !isCurrentEntry(sessionId, entry)) return;
  if (sdkCommandRegistry.get(sessionId).status === 'ready') return;
  // init.slash_commands 是名称级字符串数组（sdk.d.ts:4060）；作为早期快照，仅当该会话尚无任何命令时写入。
  if (Array.isArray(sdkMsg.slash_commands)) {
    const names = (sdkMsg.slash_commands as unknown[]).filter(
      (n): n is string => typeof n === 'string' && n.trim().length > 0,
    );
    if (names.length > 0 && sdkCommandRegistry.get(sessionId).commands.length === 0) {
      const initCmds: unknown[] = names.map((n) => ({
        name: n.replace(/^\/+/, ''),
        description: '',
        argumentHint: '',
        aliases: [],
        source: 'sdk',
      }));
      // hb13-v B6（F3）：早期快照写入补代际/现役重查（守卫收口至 replaceCommandSnapshotIfCurrent）
      //——指纹 IO 异步窗内 commands_changed 等写入方 replace 过更完整列表（含描述）时，
      // 晚到的 name-only initCmds（描述空）不再覆盖；会话窗口内被删除也不再写入。
      // hb10-CMD-03 的项目指纹经 helper 的 computeProjectFp 保持同款取值（stale 检测不断链）。
      await replaceCommandSnapshotIfCurrent(sessionId, mainWindow, {
        startRev: sdkCommandRegistry.getRevision(sessionId),
        isCurrent: () => isSessionActive(sessionId) && isCurrentEntry(sessionId, entry),
        commands: initCmds,
        source: 'init',
        ctx: buildCommandOriginContext(sdkMsg, sessionId),
        computeProjectFp: () => getProjectOriginFingerprint(sessionRepo.getSession(sessionId)?.workingDir ?? getConfig().workingDirectory),
      });
    }
  }
  const startRev = sdkCommandRegistry.getRevision(sessionId);
  if (typeof query.supportedCommands !== 'function') return;
  let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    const raw = await Promise.race([
      query.supportedCommands(),
      new Promise<never>((_, reject) => {
        // O3：记录定时器句柄，supportedCommands 先 resolve 时在 finally 清理。
        timeoutTimer = setTimeout(() => reject(new Error('supportedCommands timeout')), SUPPORTED_COMMANDS_TIMEOUT_MS);
      }),
    ]);
    // F4：只有仍是启动时代际（期间无 commands_changed 等 replace）才写入，防止 init 旧 probe 覆盖新列表。
    if (
      isSessionActive(sessionId) &&
      isCurrentEntry(sessionId, entry) &&
      sdkCommandRegistry.getRevision(sessionId) === startRev
    ) {
      const probeProjectFp = await getProjectOriginFingerprint(sessionRepo.getSession(sessionId)?.workingDir ?? getConfig().workingDirectory);
      // hb12-CMD-02：同 probe 主路径——指纹 IO 异步窗后重查代际+现役再 replace。
      if (
        !isSessionActive(sessionId) ||
        !isCurrentEntry(sessionId, entry) ||
        sdkCommandRegistry.getRevision(sessionId) !== startRev
      ) {
        return;
      }
      const snap = sdkCommandRegistry.replace(
        sessionId,
        Array.isArray(raw) ? raw : [],
        'probe',
        sessionCommandCtx.get(sessionId),
        getUserOriginFingerprint(),
        probeProjectFp,
      );
      emitCommandChanged(sessionId, mainWindow, snap);
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    logger.warn(`[${sessionId}] supportedCommands (init fallback) failed: ${message}`);
    if (
      isSessionActive(sessionId) &&
      isCurrentEntry(sessionId, entry) &&
      sdkCommandRegistry.get(sessionId).commands.length === 0
    ) {
      const snap = sdkCommandRegistry.setStatusPreservingCommands(sessionId, 'degraded', `命令发现失败：${message}`);
      emitCommandChanged(sessionId, mainWindow, snap);
    }
  } finally {
    clearTimeout(timeoutTimer);
  }
}

function clearResumeSessionId(sessionId: string): void {
  sessionCliIds.delete(sessionId);
  if (!isSessionActive(sessionId)) return;
  try {
    sessionRepo.updateCliSessionId(sessionId, null);
  } catch (err) {
    logger.warn(`Failed to clear cli session id [${sessionId}] ${err instanceof Error ? err.message : String(err)}`);
  }
}

// ── 运行一个 query：消费 SDKMessage 流，转 CliEvent 推前端，结束后 emit exit ─
async function runQuery(
  sessionId: string,
  prompt: SdkPrompt,
  mainWindow: BrowserWindow,
  opts: SpawnOptions,
  entry: SessionEntry,
): Promise<void> {
  const { emitExit, emitError } = entry;
  try {
    // Task 4 §7：真实 query 启动前取消该会话的命令探测并等待其结束（有限超时），保证 probe 与真实
    // query 不并行。取消失败不阻塞普通发送超过 cancelCommandProbe 的短超时。
    await cancelCommandProbe(sessionId);
    // 连接加固 Task 6：同时取消在飞的 post-turn 探针（避免 --resume 读/写竞态）。
    cancelPostTurnProbe(sessionId);
    entry.query = null;

  // spawn 前若已有旧 query（同 session），先中断并移除——与 process-manager 的 killProcess 一致。
  const prev = entries.get(sessionId);
  if (prev && prev !== entry) {
    if (prev.query) interruptedQueries.add(prev.query);
    abortEntry(prev);
    if (prev.query) {
      try {
        await prev.query.interrupt();
      } catch {
        // ignore
      }
    }
    removeEntryIfCurrent(sessionId, prev);
  }
  // P1-6：起步删除守卫——cancelCommandProbe 的 await 窗口内会话可能已被删除（markSessionDeleted
  // 会 abortEntry+移除本 entry 并清 activeSessions）。不得把 entry 重新置回 running 占坑，
  // 否则孤儿 query 烧完整回合 + 落库 FK 报错刷屏。会话非 active 或 entry 已被移除即静默退出
  //（终态由 finally 兜底，emitExit(null) 与「被替换」出口同形）。
  if (!isSessionActive(sessionId) || entries.get(sessionId) !== entry) {
    emitExit(null);
    return;
  }
  entry.state = 'running';
  entries.set(sessionId, entry);
  // 回合终态追踪：SDK 正常应在流末 yield 一条 result。但第三方端点（如 glm-5.2）
  // 或 Windows 下 result 常丢失 → for-await 跑完却没终态事件 → 前端 sending 永久卡死
  //（后端 entry 已 deleteEntry 变空闲，故仍能发新消息——状态解耦）。gotResult 标记本回合
  // 是否真收到 result；未收到则在流末合成一条，恢复 process-manager 时代「0 退出无 result
  // 合成 aborted」的兜底（见 cli.ts CliAbortedEvent 注释）。
  let gotResult = false;
  // P2-9：本回合压缩结果与「即时 fresh 已送」标志（回合作用域，起步即新值，收尾自然丢弃）。
  let turnHadCompactSuccess = false;
  let postCompactionFreshSent = false;
  // 每个新 Query 重置本回合卡死追踪与 API retry 状态。
  resetStallTracker(sessionId);
  apiRetryStates.set(sessionId, createApiRetryState(API_RETRY_LIMIT_FALLBACK));
  // P1-1：回合起步清 reasoning_replay 回合错误标记——上一回合若被中断/流异常收尾（不经
  // 消费入口），标记残留会让本成功回合被 result 出口误消费、原样重发（重复回复+重复计费）。
  clearReasoningReplayTurnFlag(sessionId);
  ensureWatchdog(mainWindow);

  const sdkOptions = buildSdkOptions(opts, sessionId, mainWindow, entry);
  // P1-3（review-v1）：/init 文件副作用诊断——回合开始前记录目标 CLAUDE.md 是否存在。result 成功后
  // 若仍未创建（空目录无内容可分析 / 权限不足 / plan 模式 Write 被拦），推送"未执行文件写入"横幅。
  // 判定基于文件存在性（结构化），不靠 result 文本关键词推断；仅 /init 命令有"应写 CLAUDE.md"的副作用语义。
  // review-v2 P2：带附件时 prompt 是 AsyncIterable，typeof string 判定失效。优先用调用方在
  // SpawnOptions.userCommandText 保留的原始用户命令文本（ipc-handlers/task-queue 在 prepareAttachmentPrompt
  // 前已知 payload.text），不从 AsyncIterable 反推命令名。
  const initCommandText = (opts.userCommandText ?? (typeof prompt === 'string' ? prompt : '')).trim();
  const initCwd = opts.workingDir || getConfig().workingDirectory;
  const initTargetFile = /^(\/init)\b/.test(initCommandText) && initCwd
    ? path.join(initCwd, 'CLAUDE.md')
    : null;
  const initFileExistedBefore = initTargetFile ? existsSync(initTargetFile) : false;
  // review-v2 Blocker：/context 原生对账——本回合若为 /context 命令，收集 assistant 原生输出，
  // result 时 parse+reconcile 发送 canonical 终态。
  const contextTurn = isContextCommand(initCommandText);
  let contextTurnNativeText = '';
  // 卡死检测/硬杀：每会话一个 AbortController，传入 Options.abortController。
  // killProcess 在软中断之外调 .abort()：SDK 0.3.191 win32 abort = 关 stdin → 2s → 再 5s → TerminateProcess（仅直接子进程；孙进程成孤儿——由 scheduleWindowsTreeKill 兜底）。
  entry.abortController = new AbortController();
  sdkOptions.abortController = entry.abortController;
  // 项目宗旨：要求用户本地安装 Claude Code，不内嵌二进制。本地没装（pathToClaudeCodeExecutable
  // 解析不到）时给出中文提示，而非把 SDK 的英文 "Native CLI binary not found" 直接甩给用户。
  if (!sdkOptions.pathToClaudeCodeExecutable) {
    forwardEvent(sessionId, mainWindow, {
      type: 'error',
      message: '未检测到本地 Claude Code，请先安装 Claude Code 后重试。',
    });
    emitError(new Error('claude code not found locally'));
    emitExit(1);
    deleteEntry(sessionId, entry);
    return;
  }
  // resume：优先显式传入，否则统一解析（内存 → DB 回填缓存），让重启/崩溃后仍能续接（Task 7B）。
  const resumeId = opts.resumeSessionId || resolveCliSessionId(sessionId);
  if (resumeId) sdkOptions.resume = resumeId;

  // 批次二 §4.3 步骤 1：主聊天统一 streaming input 包装（string 单射 / attachment iterable 合一），
  // 让 interrupt / setPermissionMode 在回合进行中可达。settle 收口见 result 分支与外层 finally。
  const streamingPrompt = toStreamingPrompt(prompt);
  entry.streamingPrompt = streamingPrompt;

  let query: Query;
  let resumedOnce = Boolean(resumeId);
  try {
    query = await startSdkQuery(streamingPrompt.iterable, sdkOptions);
  } catch (err) {
    if (!isCurrentEntry(sessionId, entry)) {
      emitExit(null);
      return;
    }
    if (resumedOnce && isMissingConversationResumeError(err)) {
      logger.warn(`Resume session ${resumeId} not found for app session ${sessionId}; clearing stale cli_session_id and starting a new SDK conversation.`);
      clearResumeSessionId(sessionId);
      delete sdkOptions.resume;
      resumedOnce = false;
      try {
        query = await startSdkQuery(streamingPrompt.iterable, sdkOptions);
        apiRetryStates.set(sessionId, createApiRetryState(API_RETRY_LIMIT_FALLBACK));
        // P1-1：resume 重试二次起步同样清回合标记（首个 attempt 未流式启动，防御性对齐）。
        clearReasoningReplayTurnFlag(sessionId);
      } catch (retryErr) {
        forwardEvent(sessionId, mainWindow, {
          type: 'error',
          message: `启动 SDK 失败：${retryErr instanceof Error ? retryErr.message : String(retryErr)}`,
        });
        emitError(retryErr instanceof Error ? retryErr : new Error(String(retryErr)));
        emitExit(1);
        deleteEntry(sessionId, entry);
        return;
      }
    } else {
      forwardEvent(sessionId, mainWindow, {
        type: 'error',
        message: `启动 SDK 失败：${err instanceof Error ? err.message : String(err)}`,
      });
      emitError(err instanceof Error ? err : new Error(String(err)));
      emitExit(1);
      deleteEntry(sessionId, entry);
      return;
    }
  }
  if (!isCurrentEntry(sessionId, entry)) {
    interruptedQueries.add(query);
    void query.interrupt().catch(() => {
      // 启动过程中已被 abort/替换，query 刚返回即补发 interrupt，避免旧流继续运行。
    });
    try {
      entry.abortController?.abort();
    } catch {
      // ignore
    }
    emitExit(null);
    return;
  }
  entry.query = query;

  while (true) {
  try {
    for await (const sdkMsg of query as AsyncGenerator<Record<string, unknown>, void>) {
      // 旧 query 被 abort/替换后可能稍后才吐出事件；只允许当前 running entry 继续转发。
      if (!isCurrentEntry(sessionId, entry)) break;
      // 守卫：会话已被删除（SESSION_DELETE 调 markSessionDeleted）→ 立即停止消费流，
      // 不再落库/转发。否则孤儿 query 会继续往已级联删空的 messages 表 INSERT，外键失败回滚阻塞主进程。
      if (!isSessionActive(sessionId)) {
        try {
          await query.interrupt();
        } catch {
          // ignore
        }
        break;
      }
      const type = sdkMsg.type as string;
      if (type === 'system') {
        // system init：提取 session_id（等价 C1 修复），持久化供后续 resume。
        const subtype = sdkMsg.subtype as string | undefined;
        if (subtype === 'init' && sdkMsg.session_id) {
          const sid = sdkMsg.session_id as string;
          touchActivity(sessionId, 'system:init');
          sessionCliIds.set(sessionId, sid);
          // Task 2：捕获命令来源分类上下文（skills/plugins/slash_commands），供本会话 replace 分类。
          sessionCommandCtx.set(sessionId, buildCommandOriginContext(sdkMsg as Record<string, unknown>, sessionId));
          // 会话已删则不写库（避免外键失败）。
          if (isSessionActive(sessionId)) {
            try {
              sessionRepo.updateCliSessionId(sessionId, sid);
            } catch (err) {
              logger.warn(`Failed to persist cli session id [${sessionId}] ${err instanceof Error ? err.message : String(err)}`);
            }
          }
          // Task 8：在 query 存活期（init 后、streaming 中）fire-and-forget 读 runtime 当前窗口快照。
          // 不能在 result 后调用（SDK for-await return 会 cleanup 并拒绝 pending control request）。
          // 短命令 query 关闭太快仍可能失败 → 落到 pending；长 turn 能拿到真实 current window。
          // review-v4 High-1：init 采样标记 samplePhase='query-start'（回合开始基线，非回合末状态）。
          void refreshContextSnapshot(sessionId, mainWindow, entry, query, { samplePhase: 'query-start' });
          // Task 4 §2/§3：命令发现兜底——probe 未就绪时用 init.slash_commands + supportedCommands 补全。
          void maybeDiscoverCommandsFromInit(sessionId, mainWindow, entry, sdkMsg, query);
          continue;
        }
        // 系统横幅（informational / compact_boundary / plugin_install）：转发并落库。
        // SDK 的 'info' 子类型归一化为 'informational'。
        const infoSubtype =
          subtype === 'info' ? 'informational' : subtype;
        if (
          infoSubtype === 'informational' ||
          infoSubtype === 'compact_boundary' ||
          infoSubtype === 'plugin_install'
        ) {
          const text =
            typeof sdkMsg.content === 'string' ? sdkMsg.content : (typeof sdkMsg.text === 'string' ? sdkMsg.text : undefined);
          // 问题 5：空文本的 informational 横幅不转发/落库（每回合噪音「ℹ️ 系统提示」）。
          if (!isDisplayableSystemInfo(infoSubtype, text)) continue;
          const sysInfo: CliSystemInfoEvent = {
            type: 'system',
            subtype: infoSubtype,
            text,
            level: sdkMsg.level === 'warn' ? 'warn' : 'info',
            // 压缩账单原样透传（snake_case compact_metadata / camelCase compactMetadata 两种形态），
            // detectCompaction 在 forwardEvent 内解析。
            ...(sdkMsg.compact_metadata !== undefined ? { compact_metadata: sdkMsg.compact_metadata } : {}),
            ...(sdkMsg.compactMetadata !== undefined ? { compactMetadata: sdkMsg.compactMetadata } : {}),
          };
          forwardEvent(sessionId, mainWindow, sysInfo, entry.queryInstance);
          continue;
        }
        // api_retry 仅表示 Claude Code 已安排随后的一次真实重试；SDK 的 attempt/max_retries
        // 是当前请求链的权威序号。通知阶段绝不能提前耗尽或中断 Query。
        if (infoSubtype === 'api_retry') {
          // A1 迟到事件代际守卫伞：旧回合（优雅窗 aborting / 已被接管 / entry 已移除）迟到的
          // api_retry 不得改写当前回合的 apiRetryStates 状态卡与终态闩——事件整体丢弃
          //（不写态、不转发状态卡、不快败）。与 for-await 循环顶 isCurrentEntry break 同口径
          //（纵深防御，防后续 await 插入撕开窗口）。
          if (!isCurrentEntry(sessionId, entry)) {
            logger.warn(`[retry-trace] stale_api_retry_dropped session=${sessionId} (non-current entry)`);
            continue;
          }
          const current = apiRetryStates.get(sessionId) ?? createApiRetryState(API_RETRY_LIMIT_FALLBACK);
          const retryDelayMs = typeof sdkMsg.retry_delay_ms === 'number' ? sdkMsg.retry_delay_ms : undefined;
          const errorStatus = typeof sdkMsg.error_status === 'number' ? sdkMsg.error_status : null;
          const sdkAttempt = typeof sdkMsg.attempt === 'number' ? sdkMsg.attempt : undefined;
          const sdkMaxRetries = typeof sdkMsg.max_retries === 'number' ? sdkMsg.max_retries : undefined;
          const next = recordApiRetry(current, {
            now: Date.now(),
            retryAttempt: sdkAttempt,
            retryLimit: sdkMaxRetries,
            retryDelayMs,
            error: typeof sdkMsg.error === 'string' ? sdkMsg.error : undefined,
            errorStatus,
          });
          apiRetryStates.set(sessionId, next.state);
          // v2-F2：terminal（exhausted/recovered/user_stopped）收口后迟到的 api_retry 直接丢弃——
          // recordApiRetry 对 terminal 状态返回原 state（phase 保持 terminal），query 已终止，
          // 前端不得重新显示“正在自动重试”卡片。仅真正排期（phase === 'retrying'）才构造转发。
          if (next.state.phase !== 'retrying') {
            logger.warn(
              `[retry-trace] late_api_retry_dropped session=${sessionId} phase=${next.state.phase} attempt=${sdkAttempt ?? 'unknown'}`,
            );
            continue;
          }
          logger.warn(
            `[retry-trace] retry_scheduled session=${sessionId} query=${entry.queryInstance} attempt=${sdkAttempt ?? 'unknown'}/${sdkMaxRetries ?? API_RETRY_LIMIT_FALLBACK} delayMs=${retryDelayMs ?? 'unknown'} status=${errorStatus ?? 'network'}`,
          );

          const sysInfo: CliSystemInfoEvent = {
            type: 'system',
            subtype: 'api_retry',
            retryCount: next.state.retryCount,
            retryLimit: sdkMaxRetries ?? next.state.retryLimit,
            nextRetryAt: next.state.nextRetryAt ?? undefined,
            retryDelayMs,
            errorStatus,
            error: next.state.lastError ?? undefined,
            sdkAttempt,
            sdkMaxRetries,
            level: 'warn',
          };
          // 确定性上游错误快败：model_not_found/鉴权/计费类错误重试 N 次结果不变（网关按
          // key 分组路由，与重试无关）。CC 内部仍会按退避重试，这里主动中断本回合并给出
          // 可行动诊断，替代「烧满 ~10 次重试 → 看门狗 600s 硬杀」的旧体验。isCurrentEntry
          // 守卫保证迟到的 api_retry 不误杀新回合；abort 后下一次 await 即抛错走既有收尾。
          // P2-21：一次性闩——upstream_fatal 优雅窗内 entry 仍 current，killProcess 已同步删
          // retry 状态，迟到 api_retry 会在上方重建状态并再次快败（重复 error 事件+重复系统
          // 消息落库）。闩命中即丢弃本次迟到事件。
          if (shouldDropLateApiRetry(entry)) {
            logger.warn(`[retry-trace] late_api_retry_dropped session=${sessionId} reason=upstream_fatal latch`);
            continue;
          }
          // P3-13：先分类再转发——命中确定性错误时跳过本次「重试中」状态卡转发，
          // 避免重试卡闪现一瞬即被快败 error 取代。
          const upstream = classifyUpstreamError(next.state.lastError, next.state.lastErrorStatus);
          const nonRetryableNow = isNonRetryableUpstreamError(upstream.kind) && isCurrentEntry(sessionId, entry);
          if (!nonRetryableNow) {
            forwardTransient(sessionId, mainWindow, sysInfo);
          }
          if (nonRetryableNow) {
            markUpstreamFatalAborted(entry);
            abortNonRetryableUpstream(sessionId, mainWindow, entry, upstream);
          }
          continue;
        }
        // 权限询问/拒绝事件：转发并落库（processKind = permission）。
        if (subtype === 'permission_denied' || subtype === 'permission_request') {
          const perm: CliPermissionEvent = {
            type: 'system',
            subtype,
            tool_name: typeof sdkMsg.tool_name === 'string' ? sdkMsg.tool_name : undefined,
            tool_use_id: typeof sdkMsg.tool_use_id === 'string' ? sdkMsg.tool_use_id : undefined,
            message: typeof sdkMsg.message === 'string' ? sdkMsg.message : undefined,
          };
          forwardEvent(sessionId, mainWindow, perm);
          continue;
        }
        // task_*：后台任务编排（后台 Bash / Monitor / 后台子 Agent）。瞬态转发不落库。
        if (subtype === 'task_started' || subtype === 'task_progress' || subtype === 'task_notification') {
          forwardTransient(
            sessionId,
            mainWindow,
            convertTaskEvent(subtype as 'task_started' | 'task_progress' | 'task_notification', sdkMsg),
          );
          continue;
        }
        // task_updated：Claude 计划任务的系统级状态更新（区别于后台 task_*）。
        // patch.status 的 'running' 归一化为 'in_progress'，patch 已知任务。
        // 瞬态转发不落库——计划快照存在独立 claude_plan_state 表。
        if (subtype === 'task_updated') {
          processTaskUpdatedForPlan(sessionId, mainWindow, sdkMsg);
          continue;
        }
        // status:compacting：实时压缩进行中（compact_boundary 是完成后的边界，由 forwardEvent 处理）。
        if (subtype === 'status' && sdkMsg.status === 'compacting') {
          const sysInfo: CliSystemInfoEvent = { type: 'system', subtype: 'compacting' };
          forwardTransient(sessionId, mainWindow, sysInfo);
          continue;
        }
        // M5：status 的其它取值同样可见。compact_result/compact_error 让压缩结果可见
        // （之前只有 compacting，压缩失败时用户无感知）；requesting 视作轻量进度。均为瞬态。
        if (subtype === 'status') {
          if (sdkMsg.compact_result !== undefined) {
            const sysInfo: CliSystemInfoEvent = {
              type: 'system',
              subtype: 'compact_result',
              compactResult: sdkMsg.compact_result === 'success' ? 'success' : 'failed',
              compactError: typeof sdkMsg.compact_error === 'string' ? sdkMsg.compact_error : undefined,
            };
            forwardTransient(sessionId, mainWindow, sysInfo);
            // Task 8/9：压缩成功 → 立即取 fresh 当前窗口快照（query 此时仍存活，getContextUsage 可达）。
            // 否则 compact_boundary 已把 UI 置 pending，若不在压缩完成点刷新，圆环会一直停留「待刷新」
            // 直到下一回合 init，违背「compaction 完成后 fresh 快照到达才显示成功」契约。
            if (sdkMsg.compact_result === 'success') {
              // P2-9：压缩成功事实记入本回合标志（探针 compactedJustNow 的唯一来源——不再认
              // 命令文本 /\/compact\b/，失败的 /compact 不得弹成功横幅）；即时 fresh 实际送达时
              // 置 postCompactionFreshSent，探针 fresh 不再重复带标记（双横幅修复）。
              turnHadCompactSuccess = true;
              // X18（R04-F1）：镜像 entry（killProcess 等独立函数出口经 entryCompactedJustNow 读取）。
              entry.turnHadCompactSuccess = true;
              void refreshContextSnapshot(sessionId, mainWindow, entry, query, {
                compactedJustNow: true,
                samplePhase: 'post-compaction',
                onFreshSent: () => { postCompactionFreshSent = true; },
              });
            }
          } else if (sdkMsg.status === 'requesting') {
            const sysInfo: CliSystemInfoEvent = { type: 'system', subtype: 'requesting' };
            forwardTransient(sessionId, mainWindow, sysInfo);
          }
          continue;
        }
        // 批次 B：thinking_tokens——思考 token 实时估算（SDK 思考阶段高频流式）。
        // 限频转发（shouldForwardThinkingTokens），瞬态不落库；前端 ContextButton hover 实时展示，
        // 回合结束由 use-chat 清零。estimated_tokens 是思考块累计估算，非计费 output_tokens。
        if (subtype === 'thinking_tokens') {
          const estimated = typeof sdkMsg.estimated_tokens === 'number' ? sdkMsg.estimated_tokens : undefined;
          if (estimated !== undefined && shouldForwardThinkingTokens(sessionId, estimated)) {
            const sysInfo: CliSystemInfoEvent = {
              type: 'system',
              subtype: 'thinking_tokens',
              estimatedTokens: estimated,
            };
            forwardTransient(sessionId, mainWindow, sysInfo);
          }
          continue;
        }
        // Task 4 §4：commands_changed——命令列表中途变化（skills 动态发现等）。SDK 官定客户端应 REPLACE
        // 缓存列表（sdk.d.ts:2751），不重新调 supportedCommands（其只反映 init 时快照）。registry 全量替换，
        // source:'changed'，不落库、不走 CHAT_EVENT（走独立 COMMANDS_CHANGED IPC）。
        if (subtype === 'commands_changed') {
          const rawCommands = Array.isArray(sdkMsg.commands) ? sdkMsg.commands : [];
          // review-v1 §5.1：按当前会话 cwd 重建来源证据（init 时冻结的 evidence 不反映会话过程中
          // 新增/修改/删除的项目命令文件 .claude/skills、.claude/commands）。skills/plugins/slashCommands
          // 名称集合沿用 init（SDK canonical 视图），evidence 按当前磁盘状态重扫。
          // hb10-CMD-03：changed 重扫 evidence 时同步项目指纹（否则 stale 检测用旧基线误标/漏标）。
          // hb13-v B6（F4）：指纹 await 打开竞态窗——补代际/现役重查（守卫收口至 helper，
          // startRev 进入分支时捕获）；窗口内 per-session probe 等写入方已 replace 时不被本写覆盖。
          await replaceCommandSnapshotIfCurrent(sessionId, mainWindow, {
            startRev: sdkCommandRegistry.getRevision(sessionId),
            isCurrent: () => isSessionActive(sessionId) && isCurrentEntry(sessionId, entry),
            commands: rawCommands,
            source: 'changed',
            ctx: refreshCommandOriginContext(sessionId, opts.workingDir || getConfig().workingDirectory || undefined),
            computeProjectFp: () => getProjectOriginFingerprint(opts.workingDir || getConfig().workingDirectory || sessionRepo.getSession(sessionId)?.workingDir),
          });
          continue;
        }
        // Task 8：local_command_output——本地命令（/clear /help 等）的输出。主进程单一落库
        // （role:system, processKind 'system:local_command_output'），renderer 按 persisted_message upsert，
        // 不二次落库。content 为 string 时原样；非 string 安全 JSON.stringify；不靠正文正则猜命令名。
        // result.result 走现有 result 终态（/usage 等结果只出现在 result.result，见 §0.1-9），两者并存。
        if (subtype === 'local_command_output') {
          const rawContent = sdkMsg.content;
          // hb10-CMD-04：null/undefined → 空串（不再产生字面 "" 噪声消息）；其余非 string 才 JSON 序列化。
          // hb13-v 批C 注记（engine-sdk F6）：content 为空串/空白时本行仍原样落库并推送
          //（persistLocalCommandOutput 无空串跳过）——「无噪声」仅对字面 "" 成立。
          const content = typeof rawContent === 'string'
            ? rawContent
            : rawContent == null
              ? ''
              : JSON.stringify(rawContent);
          persistLocalCommandOutput(sessionId, mainWindow, content);
          // review-v2 Blocker：/context 回合的原生输出也可能以 local_command_output 落库
          // （不同端点形态）。与 assistant 分支合并收集，result 时统一 parse+reconcile。
          if (contextTurn && typeof rawContent === 'string') {
            contextTurnNativeText += rawContent;
          }
          continue;
        }
        // 其它未知 system 子类型：暂不转发（前端不消费）。
        continue;
      }
      if (type === 'assistant') {
        // assistant 带 error 表示最后一次真实尝试失败；正常 assistant 才表示重试恢复。
        // A1 迟到事件代际守卫伞：旧回合迟到的 assistant error/recovery 不得写当前回合的
        // apiRetryStates 终态闩（isCurrentEntry 写态门；事件转发/落库行不动，契约第 3 条）。
        if (typeof sdkMsg.error === 'string') {
          if (isCurrentEntry(sessionId, entry)) finishApiRetryExhausted(sessionId, mainWindow, entry.queryInstance);
        } else {
          if (isCurrentEntry(sessionId, entry)) finishApiRetryRecovery(sessionId, mainWindow, entry.queryInstance);
        }
        const cliEvent = convertAssistantMessage(sdkMsg);
        if (cliEvent) {
          forwardEvent(sessionId, mainWindow, cliEvent, entry.queryInstance);
          // P2 mid-turn：assistant 落地后触发中途轮询（节流 + 单飞 + fire-and-forget）。
          maybeMidTurnRefresh(sessionId, mainWindow, entry, query);
          // review-v2 Blocker：/context 回合收集 assistant 原生报告文本，result 时 reconcile。
          if (contextTurn) {
            contextTurnNativeText += extractAssistantText(cliEvent.content);
          }
          // Claude 计划：扫描 tool_use 块，处理 TodoWrite/TaskCreate/TaskUpdate 等。
          // 不写入 messages 表——计划快照存在独立 claude_plan_state 表。
          // F9：传 parentToolUseId，子 Agent 的 plan 工具不影响父会话主计划。
          processAssistantToolUseForPlan(sessionId, mainWindow, cliEvent.content, cliEvent.parentToolUseId);
        }
        continue;
      }
      if (type === 'user') {
        // 问题 6（根因）：SDK 的 user 消息是回传「工具执行结果」的通道——content 含 tool_result /
        // *_tool_result 等结果块。原先整类 user 消息「暂不转发」，导致 tool_result 永不落库：主/子 Agent
        // 的工具结果都显示不出来（DB 实测 tool_result 0 行、子 Agent 联网搜索「全部没有结果」即此所致）。
        // 这里仅取出结果类 part 转发（convertAssistantMessage 已透传 parent_tool_use_id，子 Agent 的结果能归到对应组）；
        // 纯文本 user 消息（初始 prompt 回显）无结果 part → 跳过，避免与本地已落库的用户输入重复。
        const cliEvent = convertAssistantMessage(sdkMsg);
        if (cliEvent) {
          const resultParts = cliEvent.content.filter(isToolResultPart);
          if (resultParts.length > 0) {
            forwardEvent(sessionId, mainWindow, { ...cliEvent, content: resultParts }, entry.queryInstance);
            // P2 mid-turn：tool_result 落地后触发中途轮询（工具结果落地是数值增长的关键时点）。
            maybeMidTurnRefresh(sessionId, mainWindow, entry, query);
            // Claude 计划：配对 tool_result 与缓存的 tool_use，解析 TaskCreate/TaskList/TaskGet 输出。
            // F1: 传 sdkMsg.tool_use_result（SDK 顶层结构化结果，非 content 文本）。
            processToolResultForPlan(sessionId, mainWindow, resultParts, sdkMsg.tool_use_result);
          }
        }
        continue;
      }
      if (type === 'stream_event') {
        // A1 迟到事件代际守卫伞：旧回合迟到的 stream_event 不得写当前回合重试恢复终态
        //（isCurrentEntry 写态门；事件转发行不动，与 assistant 分支同口径）。
        if (isCurrentEntry(sessionId, entry)) finishApiRetryRecovery(sessionId, mainWindow, entry.queryInstance);
        forwardEvent(sessionId, mainWindow, convertStreamEvent(sdkMsg), entry.queryInstance);
        continue;
      }
      if (type === 'tool_progress') {
        forwardTransient(sessionId, mainWindow, convertToolProgress(sdkMsg));
        continue;
      }
      // SDK 内置心跳：只证明子进程还活着，不代表模型/API/工具有业务进展。
      // 因此只记录诊断时间，不刷新 lastActivityAt，避免代理死等但持续心跳时永远不触发 stalled。
      if (type === 'keep_alive') {
        touchKeepAlive(sessionId);
        continue;
      }
      if (type === 'result') {
        gotResult = true;
        // hb12-P2-2：result 权威信号到达即记「已结算」（具体三态由 forwardEvent 的
        // noteTurnOutcome 钩子精确写入 entry.knownOutcome；此处只保证兜底让位判据先于
        // 可能的 emitExit 时序，实际兜底在流末/finally 远晚于本行）。此处用 is_error 粗标。
        entry.knownOutcome = sdkMsg.is_error === true ? 'error' : 'success';
        if (sdkMsg.is_error === true) {
          finishApiRetryExhausted(sessionId, mainWindow, entry.queryInstance);
        }
        // P1-3 / review-v2 P1 / review-v3 P1：/init 回合结束（result 到达）但未创建 CLAUDE.md → 推送独立
        // init_write_skipped 横幅（计划 Task 5 Step 3）。用专用 subtype 而非 informational——informational
        // 会被 renderer 冗余过滤吞掉（review-v2 P1）。review-v3 P1：与 result.is_error 解耦——无论成功
        // （空目录无内容可分析）还是 plan/权限拒绝（Write 被拦，is_error=true/error_max_turns），只要回合前
        // 目标文件不存在且回合后仍不存在，就发此提示。它不声称成功（warn 级 + 「未能创建」文案），只陈述
        // 「未写入」事实，与普通错误终态并存。取消（aborted 无 result）不走此分支（result 未到达）。
        if (initTargetFile && !initFileExistedBefore && !existsSync(initTargetFile)) {
          forwardEvent(sessionId, mainWindow, {
            type: 'system',
            subtype: 'init_write_skipped',
            text: '未执行文件写入：/init 未能创建 CLAUDE.md（目录可能为空或被权限/计划模式拦截），请检查工作目录内容与权限。',
            level: 'warn',
          }, entry.queryInstance);
        }
        const resultEvent = convertResultMessage(sdkMsg);
        forwardEvent(sessionId, mainWindow, resultEvent, entry.queryInstance);
        // P2（effort 可见性）：回合 result 后读 CLI 会话 JSONL 尾部 assistant 事件的顶层 effort
        // （静默降级后真值），写 session.lastEffectiveEffort 供 UI「上回合实际生效」显示。
        // 实测（2026-09-04 真窗诊断）：CLI 把 assistant 事件落盘晚于 SDK result 到达数秒，
        // result 时刻同步读必然扑空 → 延迟 + 重试读取（fire-and-forget，不阻塞回合收尾）。
        // 诊断信息：任何失败（路径缺失/文件未落盘/无 effort 字段）静默跳过，不影响回合收尾。
        const extractEffortAttempt = (attemptsLeft: number): void => {
          setTimeout(() => {
            void (async () => {
              try {
                const userHome = effectiveUserHome();
                const turnCwd = opts.workingDir || getConfig().workingDirectory;
                const cliSid = resolveCliSessionId(sessionId);
                if (userHome && turnCwd && cliSid) {
                  const jsonlPath = path.join(
                    userHome, '.claude', 'projects', mungeProjectDirName(turnCwd), `${cliSid}.jsonl`,
                  );
                  if (existsSync(jsonlPath)) {
                    // OPT-1：尾部窗口读——长会话 JSONL 数十 MB，每次整文件同步 readFileSync
                    // 会阻塞主进程。只读末尾 EFFORT_TAIL_WINDOW_BYTES（256KB）；文件小于窗口时
                    // 整读走全文解析；尾部窗口首行可能被字节边界截断，走 drop-首半个行 的
                    // extractLastEffortFromText。重试链不变。
                    const fh = await fsp.open(jsonlPath, 'r');
                    try {
                      const st = await fh.stat();
                      const windowBytes = Math.min(EFFORT_TAIL_WINDOW_BYTES, st.size);
                      const buf = Buffer.alloc(windowBytes);
                      await fh.read(buf, 0, windowBytes, st.size - windowBytes);
                      const tailText = buf.toString('utf8');
                      const effort = st.size <= EFFORT_TAIL_WINDOW_BYTES
                        ? extractLastEffortFromJsonl(tailText)
                        : extractLastEffortFromText(tailText);
                      if (effort) {
                        sessionRepo.updateSession(sessionId, { lastEffectiveEffort: effort });
                        return;
                      }
                    } finally {
                      await fh.close();
                    }
                  }
                }
                if (attemptsLeft > 1) extractEffortAttempt(attemptsLeft - 1);
                else logger.debug(`[${sessionId}] effort-truth：JSONL 读取重试耗尽，跳过（诊断信息）`);
              } catch {
                // 诊断信息，失败不阻塞回合
              }
            })();
          }, 2000);
        };
        extractEffortAttempt(4);
        // review-v2 Blocker：/context 回合 result 到达 → parse+reconcile native 输出并发送 canonical 终态。
        // 失败（空输出/解析失败/mismatch）也会发送 unavailable/stale + diagnostic，不阻塞 turn 收尾。
        // review-v3 High-1：runtime 快照按代际筛选后传入——只有本回合 queryInstance 的快照才允许
        // 参与对账；旧回合快照（queryInstance 不符）一律传 null，走 native-only 契约，不得 reconciled。
        if (contextTurn) {
          const snapshot = sessionRuntimeSnapshot.get(sessionId) ?? null;
          const sameQuerySnapshot = isRuntimeSnapshotForQuery(snapshot, entry.queryInstance) ? snapshot : null;
          emitNativeContextReconcile(sessionId, mainWindow, entry, contextTurnNativeText, sameQuerySnapshot);
        }
        // —— 同步释放占坑（必须与 forwardEvent(result) 处于同一同步序列）——
        // result 已推给 renderer（sending 复位、发送按钮立即可用）并触发队列 noteTurnOutcome
        // （倒计时启动）。占坑释放（deleteEntry+emitExit）必须紧随其后、中间不得插入任何 await：
        // 此前 post-turn 快照 await（getContextUsage 在控制通道失效环境必等满 5s 超时）卡在两者
        // 之间，窗口期内 entries 仍持旧 running entry → CHAT_SEND 被「当前回合仍在执行」拒绝
        //（renderer 显示空闲却发送报错，数秒后超时收尾才恢复）。exit 兜底在 result 之后到达，
        // noteTurnOutcome 的 running 闸保证幂等 no-op（error result 先 halt、exit success 不覆盖）。
        // post-turn 官方探针：deleteEntry 前捕获原回合代际与 cliSessionId，emitExit 后 fire-and-forget
        // 调度（非 contextTurn 时——/context 回合本身已产出精确报告，再探冗余）。压缩回合(/compact)
        // 附加 compactedJustNow，使压缩后骤降值由探针 fresh 精确覆盖。
        const probeInstance = entry.queryInstance;
        const probeCliSid = sessionCliIds.get(sessionId) ?? resolveCliSessionId(sessionId);
        // P2-9：探针 compactedJustNow 只看本回合 compact_result==='success'（失败/未压缩的
        // /compact 不弹成功横幅），且即时 fresh 已送过则不再重复带标记（双横幅修复）。
        const compactedJustNow = turnHadCompactSuccess && !postCompactionFreshSent;
        // X9（R11-F1，b272628 回归修复）：interrupt 优雅收尾以 error_during_execution result 终止时，
        // 在占坑释放前兑现 watchdog 挂账——两段式 race 续体（finishKill）是微任务，必跑在本同步
        // 段之后，届时 entry 已 deleteEntry、wasCurrent 恒 false，挂账被丢弃，「已自动中断」诊断
        // 与重试入口在主路径消失。仅 interrupted result 消费（isAbortedCliResult 门）：自然完成
        //（success result）无中断事实不消费，b272628「优雅完成不残留误报」目标保持；消费即清账，
        // 迟到的 finishKill 兑现分支自然落空，不产生二次转发。forwardEvent 同步落库 system:error
        //（hb10-ENG-12），与占坑释放同序列、无 await 插入。
        // Rv3-1（2026-10-07 review followup）放宽：interrupted result 之外，watchdog 硬杀在途
        //（watchdogInterrupted 已置位）的 is_error result 同属「回合被中止后收尾」，挂账一并消费
        // 防随 deleteEntry 消亡丢弃（用户只见 error result、缺「已自动中断」归因）；success result 仍不消费。
        if (entry.watchdogErrorPending && (isAbortedCliResult(resultEvent) || (resultEvent.is_error && entry.watchdogInterrupted))) {
          forwardEvent(sessionId, mainWindow, { type: 'error', message: entry.watchdogErrorPending });
          entry.watchdogErrorPending = undefined;
        }
        deleteEntry(sessionId, entry);
        emitExit(0);
        // review-v4 High-1 方案 A：post-turn 快照——回合末真实 current 值。5s 超时兜底，
        // 失败时 refreshContextSnapshot 内部走方案 B（显式 stale + diagnostic）。
        // /context 回合跳过（native 对账终态已是当前值，避免双 payload）。
        // 仍须在 for-await 循环体内 await（此处 return 才触发 SDK cleanup，control request 仍可达）；
        // 占坑已释放属预期，身份守卫按 post-turn 相位放宽（见 refreshContextSnapshot），
        // 快照 await 期间新回合插入时由守卫让位，不覆盖新回合状态。
        if (!contextTurn) {
          await refreshContextSnapshot(sessionId, mainWindow, entry, query, { samplePhase: 'post-turn' });
        }
        // streaming input 收口（context-circle-v2 D3）：保持在 post-turn 快照 await 之后——
        // 先 settle 会关 stdin（endInput），SDK 控制通道（query.getContextUsage）的快照必超时；
        // 通道死的环境无行为差异（快照照旧超时走方案 B），通道复活的环境快照才能工作。
        // 时机语义：result 已明确结束本回合，此处解除挂起的输入生成器 → streamInput 收尾
        // endInput（stdin EOF），CLI 得以干净退出（快照超时路径下最多晚 5s，无行为影响）。
        // 守卫不动：快照失败也必须收口 stdin，外层 finally 的幂等 settle 兜底仍在。
        streamingPrompt.settle();
        // 探针空闲守卫：快照 await 期间新回合已插入（entries 非空，含 pendingFirstPrompt 占坑形态）
        // → 本回合探针作废（新回合 result 时会自带自己的探针）。防旧探针 --resume 追加写与新回合
        // CLI 并发写同一 transcript 的双写竞态（cancelPostTurnProbe 在新回合启动时已跑过、拦不住
        // 此刻才调度的探针）。仅此调用点需要：其余出口的调度与 entry 释放之间无 await 插入。
        if (!contextTurn && entries.get(sessionId) == null) {
          // hb10-CTX-03（收窄 /clear 半条）：本地命令回合（/clear 等清空/复位语义）不调度探针——
          // /clear 后 transcript 已清，探针 --resume 拿到的是清空后状态或直接失败，只会下发误导
          // 性 fresh/stale payload。其余回合照常调度。
          if (!isLocalCommandTurn(initCommandText)) {
            schedulePostTurnProbe(sessionId, mainWindow, probeInstance, probeCliSid, { compactedJustNow });
          }
        }
        // reasoning_replay 韧性层：回合以 result 终态结束 → 命中即延时自动重发一次。
        // B1：第三参传「本回合曾中断」闩——中断优雅收尾的迟到 result 不再排程自动重试
        //（契约 #1/#3；interruptedQueries 由 killProcess 任一理由及 resume 重建写入）。
        scheduleReasoningReplayRetryForTurn(sessionId, mainWindow, () => interruptedQueries.has(query));
        return;
      }
      // 其它 system 子类型 / hook 等暂不转发（前端不消费）。user 消息已在上方按「结果类 part」转发。
    }
    // 流正常结束。若旧 query 已被 abort/替换，按中断收尾，避免误报成功退出。
    // 终态兜底：本回合未收到 result（第三方端点/Windows 丢包）→ 合成一条 aborted，
    // 保证前端 sending 必复位。前端 aborted 处理器幂等 markStopped；persistCliEvent 对
    // aborted 有 case（review-v2 §3.7 起落库 system:aborted，重开会话可见），此处文案
    // 「回合已结束」随之落库（P3-1 注释纠偏：旧注释「无 case 不落库」已不真）。
    // 仅对当前 entry 合成——已被替换的旧 entry 由新 entry 负责发终态，这里跳过避免重复。
    if (isCurrentEntry(sessionId, entry) && !gotResult) {
      // P2-1：重试烧满后「流丢 result」收尾时补记账——否则 exhausted 终态不落库、红灯与
      // 通知全丢。未烧满/不在重试中时 recordApiRetryExhausted 天然 no-op，普通回合零影响。
      finishApiRetryExhausted(sessionId, mainWindow, entry.queryInstance);
      // X9（R11-F1）：流丢 result 的 interrupt 优雅收尾同样在 deleteEntry 前兑现 watchdog 挂账
      //（迟到 finishKill 的 wasCurrent 门在此形态恒 false，同 result 分支根因）；error 先于
      // aborted 合成转发，与 finishKill 兑现次序一致。本分支只承载「无 result 的中断收尾」，
      // gotResult=true 的自然完成不进入（result 分支已 return），不存在挂账误报面。
      if (entry.watchdogErrorPending) {
        forwardEvent(sessionId, mainWindow, { type: 'error', message: entry.watchdogErrorPending });
        entry.watchdogErrorPending = undefined;
      }
      forwardEvent(sessionId, mainWindow, { type: 'aborted', message: '回合已结束' });
      // SA-1（turn-projection）R1（round-001）：流丢 result 合成 aborted 终态 → turn_ended
      //（interrupted；投影无记录时不发）。此前该出口无 emitTurnEnded 跟随，投影永久未 ended，
      // 污染 getRunningOverview（僵尸投影）。emitTurnEnded 自带 endedAt 幂等与代际门，无双发面。
      emitTurnEnded(sessionId, 'interrupted', entry.queryInstance);
      // hb12-P2-2（出口② 终态重构）：entry.knownOutcome='interrupted' + 显式结算——无 result 时代码不得伪造 success——
      // exit 兜底（ipc-handlers.ts child.on('exit') 内 getKnownTurnOutcome 处，当前 ~:689 / tqe 出队 child.on('exit') 兜底内同函数处 ~:600）结算为 success（队列假成功+armAfterTurn 自动启动下一任务），
      // 与用户看到的「回合已结束」矛盾。改 emitExit(null)（系统杀语义），同序列显式结算
      // interrupted（在 emitExit 之前；队列结算幂等闸 noteTurnOutcome 防重入，exit 兜底变 no-op）。
      entry.knownOutcome = 'interrupted';
      try {
        noteTurnOutcome(sessionId, 'interrupted', mainWindow);
      } catch (err) {
        logger.error(`queue noteTurnOutcome failed [${sessionId}]`, err);
      }
      const probeInstance2 = entry.queryInstance;
      const probeCliSid2 = sessionCliIds.get(sessionId) ?? resolveCliSessionId(sessionId);
      deleteEntry(sessionId, entry);
      emitExit(null);
      // X18（R04-F1）：流丢 result 出口同样透传压缩成功标记——CU 控制通道失效环境下即时
      // 快照链必超时，本出口探针是横幅反馈的唯一载体，不得裸调。
      schedulePostTurnProbe(sessionId, mainWindow, probeInstance2, probeCliSid2, { compactedJustNow: entryCompactedJustNow(entry) });
      // reasoning_replay 韧性层：流丢 result 同样是回合终态（第三方端点常见）→ 命中即重发。
      // B1：同 result 出口——第三参传「本回合曾中断」闩，中断边沿后该出口不再排程。
      scheduleReasoningReplayRetryForTurn(sessionId, mainWindow, () => interruptedQueries.has(query));
      return;
    }
    emitExit(null);
    break;
  } catch (err) {
    logger.debug(`[${sessionId}] runQuery catch：${err instanceof Error ? err.message.slice(0, 120) : String(err).slice(0, 120)}`);
    if (!isCurrentEntry(sessionId, entry)) {
      emitExit(null);
      break;
    }
    if (resumedOnce && isMissingConversationResumeError(err)) {
      logger.warn(`Resume session ${resumeId} not found while streaming app session ${sessionId}; clearing stale cli_session_id and starting a new SDK conversation.`);
      clearResumeSessionId(sessionId);
      delete sdkOptions.resume;
      resumedOnce = false;
      try {
        query = await startSdkQuery(streamingPrompt.iterable, sdkOptions);
        entry.query = query;
        gotResult = false; // 新 query = 新回合，重置终态追踪
        apiRetryStates.set(sessionId, createApiRetryState(API_RETRY_LIMIT_FALLBACK));
        // P1-1：resume 重试二次起步清回合标记——首个 attempt 命中的错误标记随新 query 作废，
        // 重试本身已是同文本重发，成功后不应再触发一次自动重发。
        clearReasoningReplayTurnFlag(sessionId);
        // hb10-CTX-10：重试不误弹横幅——resume 重试二次起步重置压缩标记（首个 attempt 的
        // 压缩成功标记随新 query 作废；不重置会在新回合 compact_result 时误判「连续压缩」双横幅）。
        turnHadCompactSuccess = false;
        postCompactionFreshSent = false;
        // X18（R04-F1）：entry 镜像同步重置——首个 attempt 的压缩成功标记同样不得泄入新
        // query 的非 result 出口探针（双横幅防重跨 query 生效）。
        entry.turnHadCompactSuccess = false;
        entry.postCompactionFreshSent = false;
        // hb10-ENG-07：stall 计时不跨 query——重试前旧 query 的无活动累计不得带入新 query
        //（否则 resume 重试刚起步就可能被判 stalled 硬杀）。
        resetStallTracker(sessionId);
        logger.debug(`[${sessionId}] resume 重试：旧会话 id 已清除，第二 query 已启动`);
        continue;
      } catch (retryErr) {
        const msg = retryErr instanceof Error ? retryErr.message : String(retryErr);
        forwardEvent(sessionId, mainWindow, { type: 'error', message: `SDK 执行出错：${msg}` });
        // SA-1（turn-projection）R1（round-001）：resume 重试失败 error 终态 → turn_ended
        //（error；投影无记录时不发）。照出口④ 形态补齐，防投影未 ended 僵尸。
        emitTurnEnded(sessionId, 'error', entry.queryInstance);
        emitExit(1);
        // 出口⑤（resume 重试失败）：resume 已清旧 id → cliSessionId 可能已变，探针守卫会兜住。
        // X18（R04-F1）：透传 entry 级压缩成功标记（首个 attempt 压缩成功后又遇 resume 失败的
        // 极窄形态下横幅反馈不丢）。
        schedulePostTurnProbe(sessionId, mainWindow, entry.queryInstance, sessionCliIds.get(sessionId) ?? resolveCliSessionId(sessionId), { compactedJustNow: entryCompactedJustNow(entry) });
        break;
      }
    }
    if (interruptedQueries.has(query)) {
      // 用户中断：发 aborted（不弹错误，等价 M4）。user_stopped 终态已由 killProcess('user')
      // 的 recordApiRetryUserStop 记账，此处不再补 exhausted。
      // P3-1：两段式优雅窗已接管（entry.forceKill 非空）时不再补发 aborted——finishKill 路径
      // 已统一发 aborted 终态并负责收口，此处再发会产生双终态（aborted×2 且落库两条）。
      // 仅 user 直杀/自然中断（forceKill 已自清或未设置）补发。
      if (entry.forceKill == null) {
        forwardEvent(sessionId, mainWindow, { type: 'aborted', message: '已中断' });
      }
      emitExit(null);
      // SA-1/R1（round-002 复审 P2-1）：两段式优雅中断窗内流抛错——迟到 finishKill 因 entry
      // 已被 finally deleteEntry 移除而 wasCurrent 恒 false，跳过 finishKill 收口门；此处为该
      // 形态唯一投影收口点。emitTurnEnded 自带 endedAt 幂等+代际门。
      // 置 emitExit 后（X9 同款同步段；不挤 p3-01 前窗）。
      emitTurnEnded(sessionId, 'interrupted', entry.queryInstance);
      // X9（R11-F1，修法② 补齐三出口）：两段式优雅窗在途（forceKill 非空 = watchdog/
      // upstream_fatal/queue 已接管、finishKill 未跑）而流抛错时，与 result/流末出口同根——
      // 迟到 finishKill（微任务）届时 wasCurrent 恒 false，挂账必丢。在 finally deleteEntry
      // 之前消费：emitExit 后仍处同一同步段（resolve exited 只排队微任务，无法插队），清账
      // 先于 deleteEntry 与 finishKill，时序等价；forceKill 门保持「user 直杀不消费挂账」
      // 语义（user 的 finishKill 已自清 forceKill），upstream_fatal/queue 无挂账天然 no-op。
      // 消费即清账，迟到的 finishKill 不产生二次转发（其收窄兑现门见 killProcess 内注释）。
      if (entry.forceKill != null && entry.watchdogErrorPending) {
        forwardEvent(sessionId, mainWindow, { type: 'error', message: entry.watchdogErrorPending });
        entry.watchdogErrorPending = undefined;
      }
    } else {
      // P2-1：SDK 异常收尾（流抛错）同样补记账——重试烧满后异常时 exhausted 终态不落库。
      finishApiRetryExhausted(sessionId, mainWindow, entry.queryInstance);
      const msg = err instanceof Error ? err.message : String(err);
      forwardEvent(sessionId, mainWindow, { type: 'error', message: `SDK 执行出错：${msg}` });
      // SA-1（turn-projection）：SDK 错误终态 → turn_ended（error；投影无记录时不发）。
      emitTurnEnded(sessionId, 'error', entry.queryInstance);
      emitExit(1);
    }
    // 出口④（真实 SDK 执行出错，isCurrentEntry 仍为 true 才到达此处）：出错的部分内容引擎已
    // 记录 transcript，探针反映会话真实占用（兜底需求 #2）。review-v1 High-1：出口③（用户中断）
    // 的探针已迁移到 killProcess 调度——真实中断流在 removeEntryIfCurrent 后走 catch 的
    // !isCurrentEntry 分支提前退出，到不了这里，此处仅服务 SDK 错误路径。
    // X18（R04-F1）：SDK 错误收尾同样透传 entry 级压缩成功标记——本回合刚完成的压缩不因
    // 出错收尾丢失横幅反馈。
    schedulePostTurnProbe(sessionId, mainWindow, entry.queryInstance, sessionCliIds.get(sessionId) ?? resolveCliSessionId(sessionId), { compactedJustNow: entryCompactedJustNow(entry) });
    break;
  }
  }
  } catch (err) {
    // buildSdkOptions / 其它启动阶段异常不在内部 startSdkQuery catch 覆盖范围内；
    // 必须发终态并交给 finally 清理 entry，否则 fire-and-forget runQuery 会永久占坑。
    // 出口⑥（启动阶段外层 catch）不探：query 从未启动、上下文零变化，旧值即真实值。
    if (isCurrentEntry(sessionId, entry)) {
      const message = err instanceof Error ? err.message : String(err);
      forwardEvent(sessionId, mainWindow, { type: 'error', message: `SDK 执行出错：${message}` });
      // SA-1（turn-projection）R1（round-001）：启动阶段外层 catch error 终态 → turn_ended
      //（error；投影无记录时不发）。照出口④ 形态补齐，防投影未 ended 僵尸。
      emitTurnEnded(sessionId, 'error', entry.queryInstance);
      emitError(err instanceof Error ? err : new Error(message));
      emitExit(1);
    } else {
      emitExit(null);
    }
  } finally {
    // streaming input 兜底收口：result 分支已 settle 的重复调用幂等；本处覆盖
    // error / aborted / 启动早退等所有非 result 出口，杜绝挂起生成器泄漏。
    // 走 entry 句柄而非局部常量：streamingPrompt 在 try 内声明，早退路径下局部
    // 常量处于 TDZ，直接引用会抛 ReferenceError。
    entry.streamingPrompt?.settle();
    deleteEntry(sessionId, entry);
  }
}

// ── 同形公共接口（与 process-manager 签名一致）──────────────────────
export function spawnForChat(
  sessionId: string,
  mainWindow: BrowserWindow,
  opts: SpawnOptions = {},
): SdkQueryHandle {
  // 创建 entry（handle + emit 一次成型）。不立即起 query——等 sendMessage 带首条消息再 query()。
  // pendingFirstPrompt 记住 mainWindow/opts，sendMessage 时用同 entry 起 query，
  // 这样 spawn 时返回的 handle 就是 runQuery 要 emit 的那个，on('exit') 回调不丢失。
  // 若已有 pending 或 active entry，拒绝覆盖，防止并发 CHAT_SEND 后写吃掉先写的 prompt。
  // F1 例外：两段式优雅窗口期的 entry 暴露 forceKill——重发先强制完成系统 kill
  // （abort + 移除）再接管，而不是抛「当前回合仍在执行」误导用户（回合刚被系统杀掉）。
  const blocking = entries.get(sessionId);
  if (pendingFirstPrompt.has(sessionId) || isEntryActive(blocking)) {
    if (blocking?.forceKill) {
      blocking.forceKill();
    } else {
      throw new Error('当前回合仍在执行，请等待结束或中断后重试');
    }
  }
  const entry = createEntry();
  // P1-6：占坑前拒绝已标记删除的会话——「发送中删除」竞态下 prepareAttachmentPrompt 的
  // 数百 ms 窗口内删除已由 CHAT_SEND 重查兜住，此处兜 spawn 前最后一瞬的删除（拒绝复活）。
  if (!markSessionActive(sessionId)) {
    throw new Error('会话已删除，无法发送');
  }
  entries.set(sessionId, entry);
  // reasoning_replay 韧性层：记录本回合原样用户文本（自动重试载体；命令文本/带附件回合不记录——N4）。
  recordOutgoingUserText(sessionId, opts.userCommandText, opts.hasAttachments);
  pendingFirstPrompt.set(sessionId, { mainWindow, opts, entry });
  return entry.handle;
}

// 首条 prompt 待发：spawnForChat 只准备，sendMessage 真正触发 query。
const pendingFirstPrompt = new Map<
  string,
  { mainWindow: BrowserWindow; opts: SpawnOptions; entry: SessionEntry }
>();

// reasoning_replay 韧性层：回合终态调度自动重试（回调注入 sdk-backend 能力，模块自身无环导入）。
// B1：第三参 wasTurnInterrupted 为「本回合曾中断」闩（调用点传 () => interruptedQueries.has(query)），
// 透传进 ctx——调度点同步段与 2s 定时回调二次守卫各查一次（契约 #3 双保险）。
function scheduleReasoningReplayRetryForTurn(
  sessionId: string,
  mainWindow: BrowserWindow,
  wasTurnInterrupted?: () => boolean,
): void {
  maybeScheduleReasoningReplayRetry({
    sessionId,
    mainWindow,
    wasTurnInterrupted,
    hasRunningQuery: () => {
      const e = entries.get(sessionId);
      return Boolean(e && (e.query || pendingFirstPrompt.has(sessionId)));
    },
    isSessionAlive: () => sessionRepo.getSession(sessionId) !== null,
    forwardSystemNotice: (subtype, text) => {
      forwardEvent(sessionId, mainWindow, { type: 'system', subtype, text });
    },
    resendUserText: (text) => {
      // 复用 CHAT_SEND 纯文本核心：落库 user 行 → spawn 占坑 → sendMessage 起 query。
      const session = sessionRepo.getSession(sessionId);
      if (!session) throw new Error(`Session ${sessionId} not found`);
      const persisted = messageRepo.createMessage({ sessionId, role: 'user', content: text, eventType: 'message' });
      // hb10-ENG-05：落库后补 persisted_message 推送（对齐 CHAT_SEND 形态）——自动重试回合的
      // 用户气泡立即可见，不再等回合结束重载才出现。
      pushToMainWindow(IPC_CHANNELS.CHAT_EVENT, {
        sessionId,
        event: { type: 'persisted_message', message: persisted },
      });
      spawnForChat(sessionId, mainWindow, {
        model: session.model,
        modelOverride: session.modelOverride,
        providerOverride: session.providerOverride,
        workingDir: session.workingDir,
        // F2：与 CHAT_SEND/队列路径同源——重发也读全局设置，不读从未被写入的会话级值。
        maxTurns: getConfig().maxTurns,
        permissionMode: session.permissionMode,
        thinkingLevel: session.thinkingLevel,
        resumeSessionId: session.cliSessionId,
        userCommandText: text,
      });
      // hb12-ENG-02（收窄）：resend 绕过 CHAT_SEND 的调度挂点——spawn 占坑后补 beginUserTurn
      //（等价 CHAT_SEND 语义：插话顶掉倒计时 + 引擎置 running），重发回合正常结算。
      beginUserTurn(sessionId, mainWindow);
      // SA-1（turn-projection）R3（round-001）：重发回合同样绕过 CHAT_SEND 的 turn_started
      // 发射点——spawn 占坑成功后补登记投影 + 伴生 turn_started（照抄 ipc-handlers CHAT_SEND
      // 发射块形态；turnKind 'user'，generation 取该会话当前 query 代际，startedAt 为投影权威
      // 起点。置于 beginUserTurn 之后：同步引擎记账先收口，hb12-ENG-02 既有契约钉不放宽）。
      const turnGeneration = getCurrentQueryInstance(sessionId) ?? -1;
      const turnStartedAt = noteTurnStarted(sessionId, turnGeneration);
      pushToMainWindow(IPC_CHANNELS.CHAT_EVENT, {
        sessionId,
        event: {
          type: 'turn_started',
          // A2（P3）：generation<0 兜底时投影不登记（noteTurnStarted 返 null），事件照发、
          // startedAt 以发射点时钟兜底（详见 turn-projection.ts noteTurnStarted 头注释）。
          startedAt: turnStartedAt ?? Date.now(),
          serverNow: Date.now(),
          turnKind: 'user',
          generation: turnGeneration,
        },
      });
      sendMessage(sessionId, text);
    },
  });
}

export function spawnForTask(
  taskId: string,
  sessionId: string,
  prompt: SdkPrompt,
  mainWindow: BrowserWindow,
  opts: SpawnOptions = {},
): SdkQueryHandle {
  void taskId;
  // task 模式：prompt 已知，直接起 query。entry 一次成型，runQuery 复用其 emit。
  // hb10 P2-1（双保险之外保险）：spawn 前占坑检查（对齐 spawnForChat 语义）——用户回合在途
  // （pendingFirstPrompt 或活动 entry）时抛错不覆盖，杜绝队列出队顶掉用户回合。
  const blocking = entries.get(sessionId);
  if (pendingFirstPrompt.has(sessionId) || isEntryActive(blocking)) {
    throw new Error('当前回合仍在执行，请等待结束或中断后重试');
  }
  const entry = createEntry();
  entries.set(sessionId, entry);
  markSessionActive(sessionId);
  void runQuery(sessionId, prompt, mainWindow, opts, entry);
  return entry.handle;
}

export function sendMessage(sessionId: string, message: SdkPrompt): void {
  // 首条消息（pendingFirstPrompt 存在）：用同一 entry 起新 query，message 即 prompt。
  const pending = pendingFirstPrompt.get(sessionId);
  if (pending) {
    pendingFirstPrompt.delete(sessionId);
    void runQuery(sessionId, message, pending.mainWindow, pending.opts, pending.entry);
    return;
  }
  // 后续消息：SDK 单 query 模式下不能往已运行的 query 追加 prompt
  // （需 streaming input + AsyncIterable；当前架构每次消息起新 query + resume）。
  // 误用（未 spawn / 活 query 中途追加）一律抛错，禁止静默 drop。
  const entry = entries.get(sessionId);
  if (entry?.query) {
    throw new Error('当前回合仍在执行，请等待结束或中断后重试');
  }
  throw new Error(`会话 ${sessionId} 没有待发送的 SDK 入口，请先 spawnForChat。`);
}

export type KillReason =
  | 'user'
  | 'api_retry_exhausted'
  | 'watchdog'
  | 'upstream_fatal'
  | 'queue'
  | 'session_cleanup';

// B2（2026-11-15 eight-issues）：两段式 finally 树杀理由集——user 之外的三类系统中断
//（watchdog/upstream_fatal/queue）在无接管时与 user 同权树杀收殓孙进程（契约 #2 对称化，
// 修 watchdog 不树杀反存活的孤儿不对称）；api_retry_exhausted 为枚举死值（无生产调用点，
// D 报告 §1-S8）不入集、禁发挥；session_cleanup 走 else 直杀路径既有树杀（契约 #3 第二路）。
// F2 接管守卫（!entries.has(sessionId)）对该集合统一生效；条件求值必须在 finishKill 之后
// 的 finally 内同步执行（既有顺序不可对调——对调会让 entries.has 恒真、树杀恒被跳过）。
const TREE_KILL_REASONS: readonly KillReason[] = ['user', 'watchdog', 'upstream_fatal', 'queue'];

export function killProcess(
  sessionId: string,
  reason: KillReason,
  mainWindow?: BrowserWindow,
): void {
  // Rv3-2（2026-10-07 review followup）：用户手动停止时清 watchdog 挂账——5s 优雅窗内
  // watchdog 迟到的 finishKill 不得经 (watchdogInterrupted && !knownOutcome) 析取在用户
  // 已见「已中断」后补发 watchdog error（挂账随用户决断作废，与「user 直杀不消费挂账」语义对齐）。
  if (reason === 'user') {
    const earlyEntry = entries.get(sessionId);
    if (earlyEntry) earlyEntry.watchdogErrorPending = undefined;
    // B3（2026-11-15 eight-issues）：用户中断边沿取消在飞的会话命名 LLM 请求——abort 在飞
    // controller → makeHttpRequest reject → analyzeTopic 既有 catch 链走失败 return null
    //（不写库、不占后续预算）。watchdog 等系统理由不扩（有意收窄：命名独立于回合、30s
    // deadline 自灭，B 类残余申报见 01 §B3-2）；未在飞 no-op。
    cancelSessionTopicAnalysis(sessionId);
  }
  if (reason === 'user' && mainWindow) {
    const current = apiRetryStates.get(sessionId);
    if (current) {
      const stopped = recordApiRetryUserStop(current, Date.now());
      apiRetryStates.set(sessionId, stopped.state);
      if (stopped.becameStopped) {
        persistApiRetryTerminal(sessionId, mainWindow, stopped.state);
      }
    }
  }
  // 先捕获「取消前是否有 pending 弹窗」再取消——系统取消（watchdog/upstream_fatal/queue）
  // 时用户只看到弹窗凭空消失，须落一条可见的红色系统消息解释（user 主动中断符合预期、
  // session_cleanup 会话已删，均不落）。
  const hadPendingInteraction = hasPendingInteractionForSession(sessionId);
  // hb12-PERM-05：被取消的 pending 弹窗统一落 interaction_history（cancel 记录 + reason，
  // user 取消也落、文案区分归因）——原实现仅系统取消落 system 消息，历史回看缺口。
  // pending 为 0 时 no-op。
  if (hadPendingInteraction) {
    try {
      const cancelled = getPendingInteractionPrompts().filter((p) => p.sessionId === sessionId);
      for (const p of cancelled) {
        createInteractionHistoryRecord({
          sessionId,
          title: p.title || '权限确认',
          kind: p.kind || 'permission',
          // hb13-v 批C（item9 措辞）：reason='user' 是用户主动取消，不属「系统取消」。
          summary: reason === 'user' ? '用户取消，未答复' : `系统取消（${reason}），未答复`,
          action: 'cancel',
        });
      }
    } catch (err) {
      logger.warn(`[${sessionId}] 取消弹窗落历史失败 ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  cancelInteractionsForSession(sessionId);
  if (mainWindow && shouldNotifyInteractionCancelled(reason, hadPendingInteraction)) {
    try {
      const persisted = messageRepo.createMessage({
        sessionId,
        role: 'system',
        content: '回合被系统中断，未答复的权限弹窗已取消，对应工具调用按取消处理。',
        eventType: 'system',
        processKind: 'system:interaction_cancelled',
        title: '权限弹窗已取消',
        isError: true,
      });
      pushToMainWindow(IPC_CHANNELS.CHAT_EVENT, {
        sessionId,
        event: { type: 'persisted_message', message: persisted },
      });
    } catch (err) {
      logger.error(`Failed to persist interaction_cancelled message [${sessionId}]`, err);
    }
  }
  pendingFirstPrompt.delete(sessionId);
  // B1：中断边沿与 reasoning_replay 自动重试互斥——任一 kill 理由下，本回合已排程的
  // 自动重试立即取消、命中标志同步清除（契约 #1/#2）。正常失败回合（result 收尾、不经
  // killProcess）不经过此处，自动重试一次行为不变（契约 #4）。会话删除另有
  // markSessionDeleted→clearReasoningReplayState 全清（sdk-backend.ts:622），二者叠加幂等。
  cancelReasoningReplayRetryForInterrupt(sessionId);
  const entry = entries.get(sessionId);
  if (entry) {
    // P2-1：watchdog 硬杀路径补记账——重试烧满后排期中的 retry 随进程被杀，流不会再走
    // result/catch 出口，exhausted 终态在此补落（未烧满时 no-op；与其他出口重复调用幂等）。
    // 仅系统杀路径补：user 已有 user_stopped 记账、session_cleanup 会话已删不落库。
    if (reason === 'watchdog' && mainWindow) {
      finishApiRetryExhausted(sessionId, mainWindow, entry.queryInstance);
    }
    // user 与 watchdog 中断都记入 interruptedQueries：让 runQuery 的 catch 走 aborted 分支
    //（干净收尾），避免 watchdog 已发友好 error 后又叠一条「SDK 执行出错」。
    if (entry.query) interruptedQueries.add(entry.query);
    // 记账收口（abort + entry 移除 + 终态事件 + 探针）：一次性完成，供两路径复用。
    // 首行自清 forceKill 并以 killClosed 幂等——优雅窗口内的重发接管（spawnForChat）
    // 与自然收尾/超时兜底都可能调它，双发不得重复 forwardEvent/探针。
    let killClosed = false;
    const finishKill = () => {
      if (killClosed) return;
      killClosed = true;
      entry.forceKill = null;
      // 迟到守卫（新增，2026-09-06）：两段式优雅窗口内回合可能已自然收尾（result/流末已
      // deleteEntry，甚至新回合 B 已插入）。entry 级收口（abort/remove）对旧 entry 安全幂等、
      // 保持无条件；会话级副作用（stall tracker 清理 / aborted 终态补发 / 探针）此刻属于 B
      // 或已无意义（result 分支的 deleteEntry 已清过 tracker、终态已由 result 提供、探针已由
      // result 分支自己的调度提供），必须以「entry 仍 current」为门。wasCurrent 必须在
      // removeEntryIfCurrent 之前捕获（移除后恒假，契约测试钉死此顺序）。
      const wasCurrent = entries.get(sessionId) === entry;
      abortEntry(entry);
      // 立即从 active entries 移除：retryLastTurn 后续 CHAT_SEND 才能走 spawnForChat + resume，
      // 不会被 getActiveProcess 误判为仍有活 query 而把消息 drop 掉。旧 query 退出时靠 identity guard 清理。
      removeEntryIfCurrent(sessionId, entry);
      // 新增 wasCurrent 门（行首加 if，原调用不变）。
      if (wasCurrent) cleanupSessionStall(sessionId);
      // X9（R11-F1，修法①）：A13 挂账兑现门收窄——wasCurrent 之外补两种「回合确被中止」确认：
      // 流末兜底已知中断（knownOutcome==='interrupted'，出口② 置位）与本回合曾被 watchdog
      // 硬杀且无权威终态标记（watchdogInterrupted && !knownOutcome——优雅窗内流抛错的 catch
      // 收尾形态：先 deleteEntry 后 finishKill、wasCurrent 恒 false 的迟到路径）。兑现仍限定
      // reason==='watchdog'（user 中断不消费挂账，语义不动）；error 先于下方 wasCurrent 门的
      // aborted 补发（次序同旧时序）。自然完成（success result，knownOutcome='success'）三态
      // 皆假不兑现——b272628「优雅完成不残留误报」目标保持：knownOutcome 已置位时以标记为
      // 准，watchdogInterrupted 不单独构成兑现依据（孤立判据会把优雅窗内成功回合误报成已中断）。
      // runQuery 三中断出口（result/流末/catch）已在 deleteEntry 前消费挂账（修法②），此处
      // 是 abort-fallback / forceKill 接管 / 无 query 直杀等 wasCurrent 形态与迟到兜底兑现点。
      if (
        reason === 'watchdog' &&
        mainWindow &&
        entry.watchdogErrorPending &&
        (wasCurrent || entry.knownOutcome === 'interrupted' || (entry.watchdogInterrupted === true && !entry.knownOutcome))
      ) {
        // A13（D11-F6）语义承接：转发+落库 system:error 后清账（幂等，双兑现点不重复转发）。
        forwardEvent(sessionId, mainWindow, { type: 'error', message: entry.watchdogErrorPending });
        entry.watchdogErrorPending = undefined;
      }
      // Task 4 review P1-2：用户中断/卡死硬杀须显式发幂等 aborted 终态。killProcess 已 abortEntry
      // （state='aborting'）+ removeEntryIfCurrent，isCurrentEntry 此后 false；runQuery 流末兜底
      // （isCurrentEntry 检查）与 catch 段（!isCurrentEntry → emitExit(null)）都不会再发 aborted，
      // 导致后台会话/窗口切换/依赖统一终态事件的路径收不到取消结果、sending 不复位。此处补发：
      // forwardEvent 对 aborted 只 IPC + 落库 system:aborted（persistCliEvent 有 case，review-v2 §3.7），
      // 前端 markStopped 幂等；
      // runQuery 不会重复发（上述分支已吞掉）。session_cleanup/queue/api_retry_exhausted 不发
      //（会话已删 forwardEvent 被 isSessionActive 守卫拦，或新 query 接管负责终态）。
      // 迟到语义（新增）：仅当被杀回合仍 current 时补发；回合已自然收尾（终态已由 result/流末
      // 提供）时不再叠加 aborted，防污染收尾后新回合的 UI 状态。X9 注：aborted/探针等会话级
      // 副作用保持 wasCurrent 单门不放宽（上方兑现门只管挂账 error，本门形态被 regression 钉死）。
      if (wasCurrent && (reason === 'user' || reason === 'watchdog') && mainWindow) {
        forwardEvent(sessionId, mainWindow, { type: 'aborted', message: '已中断' });
        // SA-1（turn-projection）：中断终态 → turn_ended（interrupted；durationMs 由投影
        // startedAt 权威计算；投影代际落后于本 entry 时为旧回合迟到终态，emitTurnEnded 内拒发）。
        emitTurnEnded(sessionId, 'interrupted', entry.queryInstance);
        // review-v1 High-1：中断兜底探针必须在此处调度（killProcess 路径），而非 runQuery 的
        // catch 段——removeEntryIfCurrent 后，runQuery 的 for-await 抛错进 catch 会在更早的
        // !isCurrentEntry 分支（state='aborting' 且 entries 已移除）提前 emitExit(null) 退出，
        // 永远到不了 catch 段的 schedulePostTurnProbe（那是死代码，仅服务真实 SDK 错误路径）。
        // 此处 entry 已被 removeEntryIfCurrent 移除，探针发射守卫「entries.get==null（无新回合在途）」
        // 天然满足；若用户在探针 ~2s 窗口内重发新回合，新回合的 schedule 会 kill 旧探针并推进
        // generation，结果不会污染（可打断单飞机制）。迟到时（wasCurrent=false）直接不调度。
        // X18（R04-F1）：中断兜底出口透传 entry 级压缩成功标记——turnHadCompactSuccess 局部
        // 变量在 killProcess 不可见（标志提升为 entry 镜像的动因），中断回合里刚完成的压缩
        // 也能经探针 fresh 弹出账单横幅。
        schedulePostTurnProbe(sessionId, mainWindow, entry.queryInstance, resolveCliSessionId(sessionId), { compactedJustNow: entryCompactedJustNow(entry) });
      }
      // SA-1（turn-projection）R1（round-001）：wasCurrent 投影收口——user/watchdog 门之外的一切
      // kill 形态（session_cleanup / upstream_fatal / queue / api_retry_exhausted）同属回合终局：
      // 被杀回合仍是 current 时投影必须在此 ended，否则永久污染 getRunningOverview（僵尸投影，
      // 刷新后幽灵运行态）。emitTurnEnded 自带 endedAt 幂等与代际门：user/watchdog 既有发射
      //（上方）不双发；自然收尾后的迟到 kill 因 wasCurrent=false 不触发本门。
      if (wasCurrent) {
        try {
          // A1（review-round1 P3 语义修正）：kill 终态 outcome 按 KillReason 语义映射——
          // upstream_fatal / api_retry_exhausted 属上游致命错误/重试耗尽的 error 语义终局，
          // 不再误标为用户中断；其余系统杀（session_cleanup / queue 等）保持 interrupted。
          // user/watchdog 已在上方既有门以 interrupted 发射，emitTurnEnded 内 endedAt 幂等
          // 拒双发，故此处对二者为 no-op（该既有门不受本映射影响）。
          const endedOutcome: 'error' | 'interrupted' =
            reason === 'upstream_fatal' || reason === 'api_retry_exhausted' ? 'error' : 'interrupted';
          emitTurnEnded(sessionId, endedOutcome, entry.queryInstance);
        } catch {
          // 伴生信号可丢：投影收口异常不得阻塞 kill 链
        }
      }
      // 硬杀兜底：abortController.abort() 经 SDK 0.3.191 win32 abort = 关 stdin → 2s → 再 5s → TerminateProcess（仅直接子进程；孙进程成孤儿——由 scheduleWindowsTreeKill 兜底），子进程卡死在死 socket 上时真能打死。
      logger.info(`Interrupted SDK query for session ${sessionId} (reason=${reason}, abort signaled${wasCurrent ? '' : ', late-finish skipped session-scoped effects'})`);
    };
    // 批次二 #4 两段式中止 + UI13-P7：watchdog / upstream_fatal / queue / user 先 interrupt()
    // 给 CLI 优雅落盘窗口——abort 兜底（SDK 0.3.191 win32 = 关 stdin → 2s → 再 5s →
    // TerminateProcess 直接子进程；孙进程成孤儿——由 scheduleWindowsTreeKill 兜底）会把
    // 进行中的 thinking 轮撕成残缺 transcript，resume 回传被上游 400 拒收（实测报告场景 C
    // 的机制链）。有界等待：watchdog 族 ≤5000ms 流自然结束；user 短窗 ≤1500ms（用户要的
    // 就是尽快停，防误触延迟敏感）；超时或 interrupt 不可达再走 finishKill 硬杀兜底。
    // R6 实测修正：记账必须延迟到优雅窗口之后——runQuery 的 for-await 在 !isCurrentEntry
    // 时 break 会触发 SDK 生成器 return() → cleanup() → 拒绝一切在途控制请求（interrupt
    // 的 ACK 直接变 "Query closed before response received"）。保持 entry current，让
    // interrupt 真正被 CLI 消化、流自然收尾。user 已并入两段式（1500ms 短窗）；
    // session_cleanup 是应用退出路径，延迟 abort 的浮动 promise 会随进程消亡，保持
    // 确定性立即硬杀（树杀子进程 spawn+unref 非 detached，进程消亡后仍能收尾）。
    const query = entry.query;
    const twoPhaseReasons = reason === 'watchdog' || reason === 'upstream_fatal' || reason === 'queue';
    if (query && (twoPhaseReasons || reason === 'user')) {
      // F1：优雅窗口内重发的强制接管句柄（finishKill 自清 + 幂等）。
      entry.forceKill = finishKill;
      const graceMs = reason === 'user' ? 1500 : 5000; // UI13-P7：user 短窗（防误触延迟敏感）
      const deadline = Date.now() + graceMs;
      const waitUntil = (ms: number): Promise<void> =>
        new Promise((resolve) => {
          const timer = setTimeout(resolve, Math.max(ms, 0));
          timer.unref?.();
        });
      const exited = new Promise<number | null>((resolve) => {
        entry.handle.on('exit', (code) => resolve(code));
      });
      void (async () => {
        let how = 'timeout';
        try {
          // interrupt() 本身也要有界：卡死子进程不回 ACK 时 pendingControlResponses
          // 永不 resolve，链条若无超时会永远到不了 abort 兜底。
          const sent = await Promise.race([
            query.interrupt().then(
              () => 'ack' as const,
              (err: unknown) => `rejected:${err instanceof Error ? err.message : String(err)}` as const,
            ),
            waitUntil(graceMs).then(() => 'no-ack' as const),
          ]);
          // 无论 ACK 与否，deadline 前持续观察流是否自然收尾——R6 实测 CLI 在生成中
          // 不回控制请求 ACK（与 context refresh 超时同因），但 interrupt 写入已被
          // 消化、回合可优雅结束；exit 先到 = 优雅生效，deadline 到 = abort 兜底。
          const remaining = deadline - Date.now();
          if (remaining > 0) {
            const race = await Promise.race([
              exited.then((c) => `exit:${c}` as const),
              waitUntil(remaining).then(() => `abort-fallback:${sent}` as const),
            ]);
            how = race;
          } else {
            how = `abort-fallback:${sent}`;
          }
        } finally {
          finishKill(); // 幂等兜底：流已优雅结束时对已退出进程 abort 无害
          // UI13-P7：树杀兜底——孙进程成孤儿，按 resume UUID 扫进程命令行整杀（探针形态进程
          // 经 B2 WMIQL 排除子句豁免不被同链误杀——契约 #1 机制裁定见 win-tree-kill.ts 注）。
          // B2（2026-11-15 eight-issues）：树杀理由对称化——watchdog/upstream_fatal/queue 与 user
          // 同权收殓（TREE_KILL_REASONS），api_retry_exhausted 枚举死值不入集。
          // F2（P1-B）接管守卫：优雅窗内重发经 spawnForChat forceKill 接管后，新回合 entry 已
          // 同步在位（entries.has(sessionId)），同会话每回合 resume 同一 UUID——此刻按 UUID 扫
          // 命令行整杀会命中新回合进程树（taskkill /T /F 误杀），新回合在途时跳过；自然收尾
          // 路径 entry 已删（deleteEntry / removeEntryIfCurrent）且无新回合在途 → 照发扫孤儿残留。
          if (TREE_KILL_REASONS.includes(reason) && !entries.has(sessionId)) {
            scheduleWindowsTreeKill(sessionCliIds.get(sessionId) ?? resolveCliSessionId(sessionId) ?? null);
          }
          logger.info(`[two-phase-interrupt] session=${sessionId} reason=${reason} outcome=${how}`);
        }
      })();
    } else {
      finishKill();
      // UI13-P7 契约#3：应用退出/删会话兜底——CLI 残树（脱离 Electron 子进程表的进程（探针等））不随 entry 消亡。
      if (reason === 'session_cleanup') scheduleWindowsTreeKill(sessionCliIds.get(sessionId) ?? resolveCliSessionId(sessionId) ?? null);
    }
  }
  // killProcess 会先移除当前 entry，迟到的 deleteEntry 因 identity guard 不再清理；
  // 因此在终态已由调用方写入后同步收口，避免被中断 Query 的状态滞留。
  apiRetryStates.delete(sessionId);
}

export function killAllProcesses(): void {
  for (const [sessionId] of entries) {
    killProcess(sessionId, 'session_cleanup');
  }
}

// hb12-P2-11：队列出队谓词用——「首条 prompt 待发」（spawnForChat 占坑未 sendMessage）也算用户回合在飞。
export function hasPendingFirstPrompt(sessionId: string): boolean {
  return pendingFirstPrompt.has(sessionId);
}

// hb12-P2-2：exit 兜底分类用——读 entry 已知终态（result/合成 aborted 显式结算时置位）。
// entry 缺失（已 deleteEntry）或无标记时返回 null，由兜底方按退出码分类。
export function getKnownTurnOutcome(sessionId: string): 'success' | 'error' | 'interrupted' | null {
  return entries.get(sessionId)?.knownOutcome ?? null;
}

// SA-1（turn-projection）：读会话当前 query 代际（SessionEntry.queryInstance，含
// pendingFirstPrompt 占坑形态——spawnForChat 已 entries.set）。回合起点发射点
//（CHAT_SEND / popExecute）据此取与 sdk-backend 既有 generation 机制同源的代际；
// 无 entry（异常形态）返回 null，调用方兜底 -1。
export function getCurrentQueryInstance(sessionId: string): number | null {
  return entries.get(sessionId)?.queryInstance ?? null;
}

export function getActiveProcess(sessionId: string): SdkQueryHandle | undefined {
  const entry = entries.get(sessionId);
  // F1：两段式优雅窗口（forceKill 非空）的 entry 对「是否有活回合」判否——任务队列
  // waiting 续接预检等据此放行接管（接管方 spawnForChat 会先 forceKill 强制收口）。
  return isEntryActive(entry) && !entry.forceKill ? entry.handle : undefined;
}

/**
 * 批次二 #3：运行中回合中途切权限档。streaming input 迁移后 Query.setPermissionMode
 * 在回合进行中可写（stdin 保持开启）。无运行回合 → false（调用方回落「下一条消息生效」
 * 语义）。CLI 生成中不回控制请求 ACK（R6 实测与 context refresh 超时同因），3s 后按
 * 「已写入」放行，不悬挂 IPC；真实拒绝（如 query 已关闭）记日志返回 false。
 */
export async function setRunningQueryPermissionMode(sessionId: string, mode: PermissionMode): Promise<boolean> {
  const entry = entries.get(sessionId);
  if (!isEntryActive(entry) || !entry.query) return false;
  const query = entry.query;
  return new Promise<boolean>((resolve) => {
    let settledFlag = false;
    const finish = (ok: boolean): void => {
      if (settledFlag) return;
      settledFlag = true;
      resolve(ok);
    };
    query.setPermissionMode(mode).then(
      () => finish(true),
      (err: unknown) => {
        logger.warn(`setPermissionMode rejected [${sessionId}]: ${err instanceof Error ? err.message : String(err)}`);
        finish(false);
      },
    );
    const timer = setTimeout(() => finish(true), 3000);
    timer.unref?.();
  });
}

export function getCliSessionId(sessionId: string): string | undefined {
  return sessionCliIds.get(sessionId);
}

/**
 * 统一 resume ID 解析（Task 7B）：内存优先，未命中查 DB 并回填缓存，再无则 undefined。
 * 让 task 执行 / waiting 续接 / 应用重启路径在内存丢失（重启/崩溃）后仍能从 DB 恢复 resume，
 * 避免 stale transcript 或 resume 丢失导致图片/消息重发。
 */
export function resolveCliSessionId(sessionId: string): string | undefined {
  const cached = sessionCliIds.get(sessionId);
  if (cached) return cached;
  const persisted = sessionRepo.getSession(sessionId)?.cliSessionId ?? undefined;
  if (persisted) sessionCliIds.set(sessionId, persisted);
  return persisted;
}

export function setCliSessionId(sessionId: string, cliSessionId: string): void {
  sessionCliIds.set(sessionId, cliSessionId);
}
