// session-store.ts
// 会话与消息状态：sessions 列表、activeSession、messages（持久化历史）、
// streamingContent（流式正文）/ streamingThinking（流式思考）。
//
// 流式状态由 use-chat 的 stream_event 填充，use-stream 节流（首条立即 + 50ms 间隔 + trailing）后驱动 MessageList 展示。

import { defineStore } from 'pinia';
import type { Session } from '../../shared/types/session';
import type { Message } from '../../shared/types/session';
import type { ThinkingLevel } from '../../shared/types/thinking';
import type { StallInfo } from '../../shared/stall-watchdog';
import type { ApiRetryTerminalDetailsV1, ApiRetryTerminalKind } from '../../shared/api-retry-state';
import {
  resolveSessionDisplayStatus,
  type SessionDisplayStatus,
  type SessionStatus,
} from '../../shared/session-display-status';
import { lookupProviderModelContextWindow } from '../../shared/model-context-windows';
import type { ContextUsageSource, ContextUsageFreshness, ContextSamplePhase } from '../../shared/context-usage';
import { shouldAcceptContextPayload, shouldShowCompactedBanner, hasCompleteCanonicalFields } from '../../shared/context-usage';
import type { BackgroundTaskOutcome } from '../../shared/task-notification';
import { computeTurnStartIndex } from '../../shared/turn-boundary';
import { isAutoSessionName, isMaterializableAutoName, isUpgradableSession, maxAutoSessionNumber } from '../../shared/auto-session-name';import { useConfigStore } from './config-store';
// SA-3（turn-projection）：preload 镜像类型（type-only，McpSettings.vue 同源先例）——快照/概览
// 恢复 action 的载荷形状，字段以 src/preload/api.ts 为准（其本身镜像主进程 turn-projection.ts）。
import type { TurnProjectionSnapshotView, TurnRunningOverviewEntry } from '../../preload/api';
import { useClaudePlanStore } from './claude-plan-store';
import { useCommandStore } from './command-store';
import { useChatDraftStore } from './chat-draft-store';
import { useComposerEditStore } from './composer-edit-store';
import { useProviderStore } from './provider-store';

// C：后台任务（task_*），按 taskId。瞬态：终态卡保留到下一次新用户消息发出（回合边界
// clearBackgroundTasks 只清终态卡，运行中卡跨回合保留），不再 4s 自动删除。startedAt/progressHistory 为客户端
// 计时与进度时间线（D 点），重启丢失可接受（瞬态不落库语义不变）。
export interface BackgroundTask {
  taskId: string;
  toolUseId?: string;
  description?: string;
  taskType?: string;
  status?: string;
  usage?: { totalTokens?: number; toolUses?: number; durationMs?: number };
  lastToolName?: string;
  summary?: string;
  // 客户端计时起点（task_started 到达时刻，重复 started 不重置）。
  startedAt?: number;
  // 客户端终态时刻（task_notification 到达时刻；durationMs 缺失时兜底 finishedAt-startedAt）。
  finishedAt?: number;
  // 进度时间线（task_progress 逐条 push，cap 50 丢最旧）。
  progressHistory?: Array<{ at: number; lastToolName?: string; totalTokens?: number; toolUses?: number; durationMs?: number }>;
  // D 点透传字段：子 agent 类型 / 原始 prompt / 输出文件路径（终态后「查看输出」用）。
  prompt?: string;
  subagentType?: string;
  outputFile?: string;
  skipTranscript?: boolean;
  // B1（2026-12-10 后台子任务交互重构）：task_progress 的临时步骤文案（独立于主标题
  // description，绝不复写主标题——IR2-P1-04）。
  progressDescription?: string;
  // B5（2026-12-10，边界 3A）：终态卡归档标记——新回合边界置 true（进「历史任务（N）」折叠抽屉），
  // 发送失败回滚复位 false。运行中卡恒无此标记（跨回合保留在当前区）。
  archived?: boolean;
}

export interface ApiRetryInfo {
  retryCount: number;
  retryLimit: number;
  nextRetryAt?: number;
  retryDelayMs?: number;
  errorStatus?: number | null;
  error?: string;
  stopping: boolean;
}

interface ApiRetryTerminalFallback {
  kind: ApiRetryTerminalKind;
  summary: string;
  details: ApiRetryTerminalDetailsV1;
}

// Task 9：canonical 上下文状态（单一真相源）。ContextButton 只读这里，不得再从
// contextLastWindow 拼装「当前窗口已用」。source/freshness 决定展示级别。
export interface CanonicalContextState {
  currentContextUsedTokens: number | null;
  contextWindowCapacityTokens: number | null;
  currentContextUsedPercent: number | null;
  currentContextRemainingTokens: number | null;
  currentContextRemainingPercent: number | null;
  turnInputTokens: number | null;
  turnCacheReadTokens: number | null;
  turnCacheCreationTokens: number | null;
  turnOutputTokens: number | null;
  source: ContextUsageSource | null;
  freshness: ContextUsageFreshness | null;
  consistency: 'reconciled' | 'mismatch' | 'unavailable' | null;
  diagnostic: string | null;
  /** 采样阶段（review-v4 High-1）：runtime 快照为 query-start/mid-turn/post-turn/post-compaction；持久化预填（buildPersistedCanonical）恒 'post-turn'；其余 null。 */
  samplePhase: ContextSamplePhase | null;
}

// Task 9：contextStats getter 的视图（ContextButton 消费）。
export interface ContextStatsView {
  // 当前窗口（可信值，可 null）
  currentUsedTokens: number | null;
  currentPercent: number | null;
  currentRemainingTokens: number | null;
  currentRemainingPercent: number | null;
  windowSize: number;
  // turn usage（参考，不得驱动圆环）
  turnInputTokens: number | null;
  turnCacheReadTokens: number | null;
  turnCacheCreationTokens: number | null;
  turnOutputTokens: number | null;
  source: ContextUsageSource | null;
  freshness: ContextUsageFreshness | null;
  consistency: 'reconciled' | 'mismatch' | 'unavailable' | null;
  diagnostic: string | null;
  /** 采样阶段（review-v4 High-1）：runtime 快照为 query-start/mid-turn/post-turn/post-compaction；持久化预填（buildPersistedCanonical）恒 'post-turn'；其余 null。 */
  samplePhase: ContextSamplePhase | null;
}

// post-turn 官方 /context 探针持久化的 last-known → canonical 预填（Task 3 Step 3）。
// 重启/切回会话时若 DB 有 last_context_used 且 renderer 尚无 canonical 值，预填数字
// 并诚实标注 stale + source='unavailable'（hb13-v 批C 注释纠偏：CTX-V02 改函数体时
// 头注释漏改）+ samplePhase='post-turn'——重启后无新 telemetry，契约不允许冒充 fresh。
// 会话内新 payload 到达即覆盖。
function buildPersistedCanonical(session: Session): CanonicalContextState | null {
  const used = session.lastContextUsed;
  if (typeof used !== 'number' || !Number.isFinite(used) || used < 0) return null;
  const capacity = session.lastContextUsedCapacity;
  const percent =
    typeof capacity === 'number' && Number.isFinite(capacity) && capacity > 0
      ? Math.round((used / capacity) * 100)
      : null;
  return {
    currentContextUsedTokens: used,
    contextWindowCapacityTokens: typeof capacity === 'number' && capacity > 0 ? capacity : null,
    currentContextUsedPercent: percent,
    currentContextRemainingTokens:
      typeof capacity === 'number' && capacity >= used ? capacity - used : null,
    currentContextRemainingPercent: percent != null ? Math.max(0, 100 - percent) : null,
    turnInputTokens: null,
    turnCacheReadTokens: null,
    turnCacheCreationTokens: null,
    turnOutputTokens: null,
    // hb10-CTX-V01/V02：持久化预填诚实标注 unavailable——快照值是「上次会话记录」而非
    // 确认的当前来源（native/runtime），诊断语义纯化（freshness 仍 stale 表达时效）。
    source: 'unavailable',
    freshness: 'stale',
    consistency: 'unavailable',
    diagnostic: '上次会话记录值，等待刷新',
    samplePhase: 'post-turn',
  };
}

// A2（契约普查 2026-09-08）：searchSessions 请求代际——模块级自增（与组件生命周期解耦，
// 对照 config-store loadNativeSettingsDiagnostic 的请求代际先例）。H2 的 onUnmounted 只能
// 取消未触发的防抖 timer；timer 已 fire、IPC 在途时导航走，晚完成的旧搜索会把 searchResults
// 重新置入（AppSidebar 常驻消费，不可见过滤器变体）。发起新查询即换代，晚到旧结果/旧失败
// 一律丢弃。
let searchSessionsRequestId = 0;
// R2-P2-7：会话切换消息加载的代际计数（模块级）。switchSession 每次发起抓取 reqSeq =
// ++switchMessagesSeq；回填/收口时 reqSeq === switchMessagesSeq 才生效——A→B→A 或双击同
// 会话时过期请求不得清 messagesLoading、不得写消息。startTransientSession / deleteSession
// （删除当前活跃会话）一并递增，使在途 switchSession 的迟到回包整体作废。
let switchMessagesSeq = 0;
// R2-P2-1（round-003 复审修复）：会话列表加载的请求代际（模块级，与组件生命周期解耦，
// 对照 searchSessionsRequestId / switchMessagesSeq 先例）。loadSessions 每次发起取 seq =
// ++loadSessionsRequestSeq；deleteSession 同样递增使「删除前发起、删除后才返回」的在途列表
// 整体作废——旧回包不得覆盖 sessions、不得播种 knownSessionIds、更不得清 deletedSessionIds
//（否则删除代际被解除，随后迟到的 running overview 即可复活驻留/前台 running/任务卡）。
// 删除后的新鲜列表（或外部重建同 id）取到新 seq，照常解除标记，兼容语义零变化。
let loadSessionsRequestSeq = 0;
// A3（D01-F2/D12-F4）：桥接建会话信号的去抖计时器（模块级，非持久状态）。
let bridgeRefreshTimer: ReturnType<typeof setTimeout> | null = null;
// 「网页访问」P2 4a/P4：SESSIONS_CHANGED 跨端会话同步信号的去抖计时器（独立于 bridgeRefreshTimer
// ——两信号源可能同时到达，各自 500ms 去抖互不吞并）。
let sessionsChangedTimer: ReturnType<typeof setTimeout> | null = null;

// D1（八问题批次 2026-11-15）：左右折叠态持久化——推翻 UI13-P4「内存态」决定（00 规范域 D
// D1 契约 #3：折叠态持久化到 localStorage，刷新/重启/网页刷新后保留）。键常量单一来源；
// 读点=state factory 初始化（readBool 非 '1' 即 false：缺键/非法值/存储异常一律回落展开态），
// 写点=toggle action（翻转先行+try/catch 静默——隐私模式 setItem 抛错时状态仍在本会话内存生效）。
// 展开宽度持久化在 AppLayout（LS_WIDTH：cl.sidebarWidth/cl.taskPanelWidth）。
const LS_COLLAPSE = { sidebar: 'cl.sidebarCollapsed', overview: 'cl.overviewCollapsed' } as const;

/** 折叠布尔读回：非 '1'（含缺键/非法值/存储异常）一律 false。 */
function readBool(key: string): boolean {
  try { return localStorage.getItem(key) === '1'; } catch { return false; }
}

// 「网页访问」P1-5：web 模式 active 会话恢复（渲染层 sessionStorage 方案，主进程常驻不感知）。
// web 桥安装时置位 window.__claudeLinkWebBridge（web-bridge.ts createWebApi；该文件仅网页端
// 加载，桌面 Electron 恒无标记 → 以下工具在桌面全 no-op、零存储读写）。暂态会话不落 key
//（刷新回默认态，符合预期）；物化后随切换/物化路径补记持久 id。
const WEB_ACTIVE_KEY = 'clWebActiveSession';

/** web 模式判定：web 桥已安装（桌面恒 false——web-bridge 仅网页端加载）。 */
function isWebMode(): boolean {
  return !!(window as any).__claudeLinkWebBridge;
}

/** web 模式下持久化 active 会话 id（null=清除）；非 web 模式与隐私模式存储异常均静默 no-op。 */
function persistWebActive(sessionId: string | null): void {
  if (!isWebMode()) return;
  try {
    if (sessionId) sessionStorage.setItem(WEB_ACTIVE_KEY, sessionId);
    else sessionStorage.removeItem(WEB_ACTIVE_KEY);
  } catch {
    // 隐私模式等存储异常忽略，仅失去刷新恢复
  }
}

// R1-P3-01（round-002 修复）：驻留事件序号表——按会话单调递增的普通模块级对象
//（不进响应式 state：序号只做时序对账，无渲染消费面；进 state 会引入无谓的依赖追踪）。
// 只有 `applyBackgroundResidency(..., 'event')`（真实 background_residency_changed 事件）
// 递增；'hydrate' 路径（概览/快照水合）不递增。三个水合请求点（ChatPage 挂载恢复 /
// web-bridge runRealignSequence / switchSession）在发起请求前经 residencySeqSnapshot() 取
// 快照并透传，applyRunningOverview / applyRuntimeSnapshot 水合驻留字段前先比对：当前序号
// ≠ 请求前快照 ⇒ 请求在途期间已有事件先到（更新），晚到的概览/快照已过期，跳过驻留水合
//（否则会把事件结果覆盖回旧值——非活动会话此后无快照自愈，呼吸灯残留）。
const backgroundResidencySeq: Record<string, number> = Object.create(null);

// R1-F-A4-07（round-002）：已删会话代际集——deleteSession 的清键让驻留序号回到缺省 0，
// 请求前抓到「缺键快照」的迟到概览/快照回填时两端 ?? 0 相等，旧序号门形同虚设。
// 独立记录本会话内存活期内真实删除过的 id，applyRunningOverview 在水合/置位前拒收；
// 「从未见过的合法桥接会话」（主刚建、渲染端未 loadSessions）不在集内，兼容路径不动。
// 与 backgroundResidencySeq 同为模块级（跨 store 实例存续，deleteSession 后不再复活）。
const deletedSessionIds: Record<string, true> = Object.create(null);
// FG-R4-2 / P2-1（round-003 复审发现 P2-1）：逐会话删除阶段（模块级，跨 store 实例存续，
// 与 deletedSessionIds 同寿命）。R2-P2-1 的 loadSessionsRequestSeq 换代只在「删除前发起」的
// 列表请求上生效；但主进程 SESSION_DELETE 真正删库前主动等待 50ms（ipc-handlers.ts:1246），
// 同期列表请求可取得**新 seq** 放行，在 :566 清掉删除标记。本表把删除拆成两段：
//  - 'pending'：deleteSession 已同步登记、删除 IPC 未 settle——loadSessions 不得填回该会话行、
//    不得播种 knownSessionIds、不得清 deletedSessionIds（否则旧概览复活驻留/前台 running/任务卡）；
//  - 'committed'：删除 IPC 成功——此后发起（seq 晚于提交代际）且通过代际检验的列表若仍见同 id，
//    视为外部重建，解除标记（兼容语义保留）；删除前/窗口内发起的旧回包即使迟到也不得确认重建。
// 删除失败回滚时清除本表（连同 deletedSessionIds 一并回滚，保留原失败语义）。
type DeletePhase = 'pending' | 'committed';
const sessionDeletePhase: Record<string, DeletePhase> = Object.create(null);
// 删除提交/回滚的列表代际水位：以 loadSessionsRequestSeq 为序，记录提交时的最新序号。
// pending 窗口内发起的列表 seq ≤ 提交序号，其回包不得确认同 id 重建；提交后新发的 seq > 提交序号。
const sessionDeleteCommittedSeq: Record<string, number> = Object.create(null);

export const useSessionStore = defineStore('session', {
  state: () => ({
    sessions: [] as Session[],
    // 搜索视图态：null 表示无搜索（显示全量 sessions），非 null 表示显示搜索结果。
    // 避免 searchSessions 直接覆盖 sessions 而污染会话管理页/侧栏等全局列表。
    searchResults: null as Session[] | null,
    // 当前搜索词，供 UI 同步空态判断。
    searchQuery: '' as string,
    activeSession: null as Session | null,
    // 暂态会话单例持有者（B3/B5）：切到已有会话后暂态不再是 activeSession，但对象仍在此存活；
    // 再点「新会话」回到同一对象（同 id → chat-draft-store 草稿天然找回）。物化成功即清空（B6）。
    transientDraft: null as Session | null,
    messages: [] as Message[],
    // P2-13：会话历史加载中标记——switchSession 清空 messages 后、getSessionMessages 回包前为 true。
    // ChatPage 的居中空态判定须叠加 !messagesLoading，否则切入有历史的会话时 IPC 往返窗口内
    // isCenteredEmpty 瞬翻 true，会话框跳屏中央闪欢迎页再弹回（0.2s 动画可见）。
    // 生命周期：switchSession 清空前置 true；getSessionMessages 终态（成功/失败/过期早退）在
    // finally 且仍为当前会话时置 false；startTransientSession 置 false（暂态无历史可拉）。
    messagesLoading: false as boolean,
    streamingContent: '',
    streamingThinking: '',
    streamingTool: '',
    // sending 改为 getter（从 runningSessions 派生），这里不再存 state。
    // 保留这个字段名是为了向后兼容（其他地方读 store.sending），但它是 getter 不是 state。
    error: null as string | null,
    // X16（R01-F1）：error 序列号——每次失败写入（fail action）自增。App.vue 的全局错误
    // toast watch 以 [error, errorSeq] 为源：Vue 对 primitive 同值不触发（Object.is），
    // 同文案连续失败（删除失败→立即重试→再失败）此前不再弹 toast；计数器保证每次
    // 失败写入都触发回调。error 值语义不变，消费方无须关心本字段。
    errorSeq: 0,
    // 根因修复：per-session 执行状态隔离。监听全局化后，ChatPage 卸载不影响执行。
    runningSessions: [] as string[],
    // per-session 流式快照。切换会话时保存当前流式内容到快照，切回时恢复。
    sessionStreams: {} as Record<string, { content: string; thinking: string; tool: string }>,
    // A3（D01-F2/D12-F4）：本运行期「已见会话」id 集合（loadSessions 全量、物化入库、use-chat
    // 守卫放行三处播种，只增不减——删除不摘除，正是「已见消失」的判据数据源；重启随进程清零）。
    knownSessionIds: {} as Record<string, true>,
    recentWorkspaces: [] as string[],
    // 右侧活动栏筛选：'all'（默认）/ 'plan' / 'queue' / 'subagent' / 'background' / 'changes'。
    // 演进自旧 rightTab 互斥 Tab——保留字段名与 'changes'/'background' 等字面量，仅新增 'all' 默认。
    rightTab: 'all' as 'all' | 'plan' | 'queue' | 'subagent' | 'background' | 'changes',
    // 活动总览折叠态：true=只留 rail 图标轨、隐藏主体内容（rail 底部双箭头按钮切换）。
    // D1（八问题批次）：折叠态持久化（localStorage cl.overviewCollapsed，LS_COLLAPSE 单一来源），
    // 初始读回；非法值/缺键/存储异常回落展开态。
    overviewCollapsed: readBool(LS_COLLAPSE.overview),
    // 左侧栏折叠态（UI13-P4）：true=侧栏收为 48px 图标轨。D1（八问题批次）：推翻「内存态」
    // 旧决定（00 规范域 D D1 契约 #3），折叠态持久化（localStorage cl.sidebarCollapsed），
    // 初始读回；展开宽度持久化在 AppLayout（cl.sidebarWidth）。
    sidebarCollapsed: readBool(LS_COLLAPSE.sidebar),
    // 主流程锚点点击后要定位的子 agent（按 parentAgentId），子Agent 面板据此滚动高亮。
    focusedSubAgentId: null as string | null,
    // A4（2026-12-05）：BackgroundTaskBar 胶囊点击后要定位的后台任务卡（按 taskId），
    // TaskQueuePanel「后台任务」Tab 据此滚动高亮（bg-task-${taskId}）。
    focusedBackgroundTaskId: null as string | null,
    // 力度② turn 边界：当前发送回合在 messages 中的起始索引。MessageList 据此在发送中
    // 隐藏本回合已落库的 text/thinking（与流式块去重）。回合结束不清理：sending=false 时
    // MessageList 短路返回全量分组，本索引不再被消费（隐藏逻辑兜底停用）。实际更新点：
    // 暂态会话创建/切换会话置 0；直发乐观消息入列、发送失败回滚、addMessage 消息入列
    //（队列回合经 task-store 调 recomputeTurnStartIndex）、运行中会话切回时按共享口径重算。
    turnStartIndex: 0,
    // 当前活动会话最近一次 SDK 上报的真实窗口。contextStats getter 分母回退链的第二级
    //（供应商库 per-model 手动覆盖 > 本值 > 默认 200k，见 hb13-v B7/F-1）；切会话时从
    // session.lastContextWindow 初始化，收 usage 回调时用 payload 覆盖。
    contextLastWindow: null as number | null,
    // Task 9：canonical 上下文占用（当前窗口 + turn usage + source/freshness/diagnostic）。
    // 单一真相源：ContextButton 只读这里；切换会话时预填持久化 stale 快照（无持久化值才置 null → pending），会话内新 payload 到达即覆盖。
    canonicalContext: null as CanonicalContextState | null,
    // review-v3 High-2：每会话已见的 CONTEXT_UPDATE query 代际（主进程 entry.queryInstance）。
    // 收到 payload 先过代际门（shouldAcceptContextPayload）：旧代际 / 已知代际却缺代际的
    // 迟到 payload 一律拒收，防止被中断/替换的旧回合覆盖新回合 canonical 状态。
    // 权威值来自主进程 entry；renderer 不自行递增（本地只被动记录见过的最大代际）。
    contextQueryGenerations: {} as Record<string, number | undefined>,
    // 问题 4：CC 自动压缩事件标记。收到 compactedJustNow:true 的 CONTEXT_UPDATE 时置 true，
    // ContextButton 据此弹短暂横幅回显。横幅显示后由 ContextButton 自行复位为 false。
    compactedJustNow: false as boolean,
    // compact metadata display：最近一次压缩账单显示态（横幅 + popover 共用）。shouldShowCompactedBanner
    // 通过时从 payload 提取（全可选），切换会话时与 compactedJustNow 一并清空。
    lastCompactionSummary: null as null | {
      fromTokens?: number;
      toTokens?: number;
      droppedTokens?: number;
      durationMs?: number;
      trigger?: string;
    },
    // C：工具运行实时耗时（tool_progress），按 toolUseId。清理点：tool_result 到达逐项清；活动会话
    // 新回合 markRunning 整表清（中断回合的残留由此收口）；切换/暂态会话整表清。
    // 回合结束（markStopped/markCompleted）不清。
    toolProgress: {} as Record<string, number>,
    // C：后台任务编排（task_*）。P5（2026-10-22）按会话维度两层索引（外层 sessionId → 内层
    // taskId，对齐 subAgentStreamingThinking 形态）：task_notification 终态后保留到本会话
    // 下一次新回合边界；切换会话不清（各会话桶互不可见，修 A/B 面板串扰与跨会话误清）。
    backgroundTasks: {} as Record<string, Record<string, BackgroundTask>>,
    // B1（2026-12-10 后台子任务交互重构，F-P1-06 / IR2-P2-06）：子 Agent 内部嵌套 L2 终态
    // 侧通道（sessionId → toolUseId → 终态）。主进程 subagent_child_task_outcome 瞬态事件
    // 写入（绝不写 backgroundTasks——顶层零污染）；右侧 L1 过程组内 L2 工具行经
    // mergeBackgroundTaskOutcomes 消费收敛。deleteSession 与 clearAllBackgroundTasks 同步清理。
    subagentChildTaskOutcomes: {} as Record<string, Record<string, BackgroundTaskOutcome>>,
    // P5（五项增强 2026-12-01）：后台驻留态（主进程权威，渲染层投影缓存）——
    // backgroundResidingBySession[sessionId] = 该会话是否处于后台驻留（background_waiting）；
    // backgroundableToolUseIdsBySession[sessionId] = 可转后台 toolUseId 集（ToolCallBlock
    // 「转后台」按钮 D-04 门控数据源）。驱动面：background_residency_changed 事件 +
    // getRuntimeSnapshot 快照恢复（applyRuntimeSnapshot），无偏差还原（TC16 双端一致）。
    backgroundResidingBySession: {} as Record<string, boolean>,
    backgroundableToolUseIdsBySession: {} as Record<string, string[]>,
    // P5：驻留会话的活跃后台任务数（background_residency_changed.activeTaskIds.length 镜像）。
    backgroundResidencyTaskCounts: {} as Record<string, number>,
    // P6（五项增强 2026-12-01）：待桥接思考摘要（主进程权威，渲染层按会话分桶镜像）——
    // thinkingBridgeBySession[sessionId] = InterruptedThinkingBridgeView | undefined（undefined/null=
    // 无摘要）。驱动面：thinking_bridge_changed 事件（含 bridge=null 清除）+ getRuntimeSnapshot
    // 快照恢复（applyRuntimeSnapshot）。单槽覆盖语义（连续打断以最新为准，TC14 零多胶囊堆叠）。
    thinkingBridgeBySession: {} as Record<string, import('../../shared/types/cli').InterruptedThinkingBridgeView | undefined>,
    // C：实时压缩进行中（system:compacting）。compact_result（成功/失败）复位为 false；压缩横幅快照
    // 到达（shouldShowCompactedBanner）时同样复位。compact_boundary 不在此复位，仅落库为过程消息。
    compacting: false as boolean,
    // 批次 B：当前会话思考 token 实时估算（thinking_tokens.estimated_tokens）。全局瞬态字段，
    // 切会话/回合结束清零；ContextButton hover 展示。null=无（未在思考或回合已结束）。
    thinkingTokens: null as number | null,
    // 问题 2：本回合开始时间戳（按 sessionId）。markRunning 置位、markStopped 清除。
    // 渲染层（TurnTimer）据此 + useNow 跳动时钟算实时耗时，sending 期间在状态头条常驻显示递增计时。
    // SA-3（turn-projection）：startedAt 可能是服务端时钟值（turn_started 校正 / 快照恢复传入），
    // 计时读取必须走「本地时钟 + serverClockOffset」协议，不得裸用 Date.now() 相减。
    turnStartedAt: {} as Record<string, number>,
    // SA-3（turn-projection）：每会话服务端时钟偏移 serverClockOffset = serverNow - Date.now()
    //（turn_started 事件与投影快照每次到达即刷新；缺省视为 0——桌面单机两钟同源，等价现状零回归）。
    // 计时统一 displayElapsed = (Date.now() + serverClockOffset[sid]) - turnStartedAt[sid]，
    // 禁止直接用本地时钟减服务端 startedAt（跨机时钟偏差会出负数/跳变）。
    serverClockOffset: {} as Record<string, number>,
    // P1-G4（2026-10-24 网页运行态同步）：主进程 turn_ended 的 endedAt（epoch ms），与投影
    // startedAt 同钟域，概览迟到对账用（applyRunningOverview skip 条件，防把已结束回合重新
    // 点亮黄灯）。单调取 max（noteTurnEndedServer 收口写入）；deleteSession 随会话清理。
    lastTurnEndedServerAt: {} as Record<string, number>,
    // B1：最近一回合的耗时/结束时刻（按 sessionId）。回合 result 到达时由 use-chat 经
    // setLastTurnMeta 写入，同一刻就地补写 sessions/activeSession 对象的 lastTurn* 字段
    //（两处无新鲜度差）；TurnTimer 完成态优先读这里，读不到（重启后内存 map 为空）回落 Session 字段。
    lastTurnMeta: {} as Record<string, { durationMs: number; endedAt: number }>,
    // v2-F3：回合 generation（按 sessionId）。每次 markRunning（新回合开始）递增；
    // use-chat 的 abort finally 兜底捕获发起中断时的 generation，到点若已开启新回合
    //（generation 变化）则 no-op，绝不误停随后启动的新回合。deleteSession 一并清理。
    turnGeneration: {} as Record<string, number>,
    // 卡死检测：per-session 卡死信息（主进程看门狗 stalled 事件下发）。getter activeStalledInfo 读当前会话。
    stalledInfo: {} as Record<string, StallInfo>,
    // per-session API 重试瞬态：直接投影主进程下发的权威 count/limit，不在 renderer 自行累计。
    apiRetryInfo: {} as Record<string, ApiRetryInfo>,
    // 主进程终态消息落库失败时的运行期兜底；新回合、删除会话或显式关闭时清理。
    apiRetryTerminalFallback: {} as Record<string, ApiRetryTerminalFallback>,
    // F1（2026-11-15 八问题批次）：回合终态脚注（per-session 单槽）——该回合最后内容块之后
    // 的独立载体数据面（MessageList 列表尾渲染）。use-chat 后台/前台 turn_ended 两分支在
    // running 守卫之前经 setTurnFootnote 无条件记账（与 noteTurnEndedServer 同门同位，迟到
    // 终态也入账）；markRunning 新回合边界清槽（契约：同一会话仅最新回合显示，历史回合不堆
    // 脚注）；deleteSession 随会话清理。重开语义：中断/错误回合 P2-1 不落库（刷新后无内存
    // 脚注即不显示，诚实不造数），成功回合由 MessageList 回落 DB sessions.last_turn_*。
    turnFootnote: {} as Record<string, { outcome: 'success' | 'error' | 'interrupted'; durationMs: number; endedAt: number }>,
    // Bug2：per-session 子 agent 实时思考快照（stream_event thinking_delta 按 parentToolUseId 路由）。
    // 外层 key=sessionId，内层 key=parentAgentId → 累积思考文本。子 Agent Tab 据此在思考中显示
    // ThinkingBlock；该子 agent 的 message 到达（完整思考落库）或回合结束时清除，避免与落库重复。
    subAgentStreamingThinking: {} as Record<string, Record<string, string>>,
    // A1（D05-F1）：子 agent 实时正文快照（sessionId → agentId → 文本）。text_delta 按
    // parentToolUseId 路由进来（与 thinking 同法），主流程 streamingContent 只留主流程正文。
    subAgentStreamingText: {} as Record<string, Record<string, string>>,
    // 会话侧栏状态灯基础终态：'running'（闪烁黄灯）| 'completed'（静态绿灯）|
    // 'network_interrupted'（静态红灯，retry 真正耗尽）。按 sessionId。
    // 未出现在映射中的会话为 idle（无状态点）——已有会话首次加载不会错误亮灯。
    // 只保留内存态是有意设计：绿灯/常红表示「本次应用运行期间最近一次成功完成/网络中断」，
    // 不把旧历史误显示为本次启动后的完成（跨重启保留需另开数据库字段/迁移）。
    // retrying（红闪）不写入 sessionStatus：apiRetryInfo 是 retry 瞬态的唯一真相源，
    // 侧栏展示由 sessionDisplayStatus getter 统一解析两者。
    sessionStatus: {} as Record<string, SessionStatus>,
  }),
  getters: {
    // 当前应展示的会话列表：搜索态下返回 searchResults，否则返回全量 sessions。
    displayedSessions(state): Session[] {
      return state.searchResults ?? state.sessions;
    },
    // 根因修复：sending 从 runningSessions 派生，不再依赖组件 local ref。
    // ChatPage 卸载/重挂载不影响——只要 activeSession 在 runningSessions 里就是 true。
    sending(state): boolean {
      return !!state.activeSession && state.runningSessions.includes(state.activeSession.id);
    },
    // 问题 2：当前活动会话的本回合开始时间戳（无则 null）。TurnTimer 实时计时器据此算耗时。
    activeTurnStartedAt(state): number | null {
      if (!state.activeSession) return null;
      return state.turnStartedAt[state.activeSession.id] ?? null;
    },
    // SA-3（turn-projection）：当前活动会话的服务端时钟偏移（无记录视为 0——桌面单机等价现状）。
    // TurnTimer 等计时读取处统一 (now + 本值) - startedAt，收口时钟协议计算式。
    activeTurnClockOffset(state): number {
      if (!state.activeSession) return 0;
      return state.serverClockOffset[state.activeSession.id] ?? 0;
    },
    // B1：当前活动会话的最近回合元数据。内存 map 优先（本启动周期内最新），
    // 否则回落 Session 持久化字段（重启恢复/切回）。都无 → null（完成态不渲染）。
    activeLastTurnMeta(state): { durationMs: number; endedAt: number } | null {
      const sid = state.activeSession?.id;
      if (!sid) return null;
      const mem = state.lastTurnMeta[sid];
      if (mem) return mem;
      const s = state.activeSession;
      if (s?.lastTurnDurationMs != null && s.lastTurnEndedAt != null) {
        return { durationMs: s.lastTurnDurationMs, endedAt: s.lastTurnEndedAt };
      }
      return null;
    },
    // 当前活动会话的卡死信息（无则 null）。StalledBanner 据此显隐。
    activeStalledInfo(state): StallInfo | null {
      if (!state.activeSession) return null;
      return state.stalledInfo[state.activeSession.id] ?? null;
    },
    // 当前活动会话的 API 重试瞬态（无则 null）。ApiRetryBanner 据此显隐。
    activeApiRetryInfo(state): ApiRetryInfo | null {
      if (!state.activeSession) return null;
      return state.apiRetryInfo[state.activeSession.id] ?? null;
    },
    // 侧栏展示状态：统一解析基础终态（sessionStatus）+ retry 瞬态（apiRetryInfo）+ 后台子 Agent
    // 驻留运行态（A7：hasBackgroundRunningFor），按固定优先级 completed > network_interrupted >
    // retrying > running（含后台驻留）> idle。侧栏只能通过这个统一入口解析状态，避免模板分别拼
    // 基础状态和 retry 瞬态。后台驻留期主回合已结束的会话持续返回 running（呼吸黄灯），直到全部
    // 后台任务终结且最终收口（applyBackgroundResidency(false)/任务卡终态清理）后转回完成/空闲。
    sessionDisplayStatus(state) {
      return (sessionId: string): SessionDisplayStatus =>
        resolveSessionDisplayStatus(
          state.sessionStatus[sessionId],
          Boolean(state.apiRetryInfo[sessionId]),
          this.hasBackgroundRunningFor(sessionId),
        );
    },
    // A7（2026-12-05）：会话是否有活跃后台子 Agent 运行（侧栏呼吸灯判定源，与 active 解耦——
    // 任意会话可查）。三源任一为真即判运行：① 主进程权威驻留标记 backgroundResidingBySession；
    // ② 驻留任务计数 backgroundResidencyTaskCounts > 0（标记缺失但计数在场的防御半）；③ 非终态
    //（!status）后台任务卡——中途态任务卡跨回合保留，主回合收口后仍代表活跃后台工作。
    // 严格按会话 id 查表（分桶隔离，严禁 Object.values 跨会话全表扫描假阳）；空 id 恒 false。
    hasBackgroundRunningFor(state) {
      return (sessionId: string): boolean => {
        if (!sessionId) return false;
        if (state.backgroundResidingBySession[sessionId]) return true;
        if ((state.backgroundResidencyTaskCounts[sessionId] ?? 0) > 0) return true;
        const bucket = state.backgroundTasks[sessionId] ?? {};
        for (const t of Object.values(bucket)) {
          if (!t.status) return true;
        }
        return false;
      };
    },
    activeApiRetryTerminalFallback(state): ApiRetryTerminalFallback | null {
      if (!state.activeSession) return null;
      return state.apiRetryTerminalFallback[state.activeSession.id] ?? null;
    },
    // Bug2：当前活动会话的子 agent 实时思考映射（agentId → 文本）。TaskQueuePanel 据此显 ThinkingBlock。
    activeSubAgentThinking(state): Record<string, string> {
      if (!state.activeSession) return {};
      return state.subAgentStreamingThinking[state.activeSession.id] ?? {};
    },
    // A1（D05-F1）：当前活动会话的子 agent 实时正文映射（agentId → 文本）。TaskQueuePanel 据此渲染流式正文预览。
    activeSubAgentText(state): Record<string, string> {
      if (!state.activeSession) return {};
      return state.subAgentStreamingText[state.activeSession.id] ?? {};
    },
    // C/P5（2026-10-22）：当前活动会话的后台任务桶（taskId → BackgroundTask）。TaskQueuePanel
    // 与 ProcessGroup 只消费本桶——后台任务卡按会话隔离（修 A/B 会话任务卡串扰）。
    activeBackgroundTasks(state): Record<string, BackgroundTask> {
      return state.backgroundTasks[state.activeSession?.id ?? ''] ?? {};
    },
    // B1（2026-12-10）：当前活动会话的嵌套 L2 子 Agent 终态映射（toolUseId → outcome）。
    activeSubagentChildTaskOutcomes(state): Record<string, BackgroundTaskOutcome> {
      return state.subagentChildTaskOutcomes[state.activeSession?.id ?? ''] ?? {};
    },
    // P5（五项增强 2026-12-01）：当前活动会话的后台运行中指示（TurnTimer 消费）——
    // 非驻留会话按活跃后台任务卡数（无终态卡）判定；驻留会话恒真（主进程权威 residing）。
    activeBackgroundTaskCount(state): number {
      const sid = state.activeSession?.id;
      if (!sid) return 0;
      if (state.backgroundResidingBySession[sid]) {
        return state.backgroundResidencyTaskCounts[sid] ?? 0;
      }
      const bucket = state.backgroundTasks[sid] ?? {};
      return Object.values(bucket).filter((t) => !t.status).length;
    },
    // P5：当前活动会话是否后台驻留（TurnTimer/ChatPage 消费）。
    activeBackgroundResiding(state): boolean {
      const sid = state.activeSession?.id;
      return sid ? state.backgroundResidingBySession[sid] === true : false;
    },
    // P5（D-04）：toolUseId 是否已收到 task_started 且未终态——ToolCallBlock「转后台」按钮
    // 渲染门控（未就绪不渲染，严禁无参 backgroundTasks 假阳）。
    // R1-P2-14（round-001）：仅查询当前活跃会话——Object.values 跨会话全表扫描让 A 会话
    // 消费 B 会话登记的同值 toolUseId（假阳渲染/误转后台），违背会话隔离原则。
    isToolUseBackgroundable(state) {
      return (toolUseId: string): boolean => {
        if (!toolUseId) return false;
        const sid = state.activeSession?.id;
        if (!sid) return false;
        return (state.backgroundableToolUseIdsBySession[sid] ?? []).includes(toolUseId);
      };
    },
    // 上下文统计（Task 9）：从 canonicalContext 派生。圆环只读当前窗口可信值；
    // turn usage 仅作参考。无可信当前窗口时 currentUsedTokens/currentPercent 为 null（pending）。
    contextStats(state): ContextStatsView | null {
      if (!state.activeSession) return null;
      // hb10-CTX-02 / hb13-v B7（F-1）：分母优先级「供应商库 per-model 手动覆盖 > contextLastWindow
      // （SDK 上报）> 默认 200k」——userOverride 经 lookupProviderModelContextWindow 在当回合实际
      // 连接的供应商模型条目上查（provider-store.resolve 与主进程 spawn 注入同一 resolveSessionModel
      // 单源），非 undefined 即用户显式覆盖，优先于上报值；旧实现把 contextLastWindow 提到 ?? 左侧，
      // SDK 误报 200k 会短路用户 1M 覆盖。activeSession.model 为遗留别名（无 provider 解析）时
      // resolved 无 provider → userOverride=undefined → SDK 上报 > 200k（存量 env 值已由启动迁移
      // 移植到模型条目，属预期行为）。
      const resolved = useProviderStore().resolve({
        providerOverride: state.activeSession.providerOverride ?? null,
        modelOverride: state.activeSession.modelOverride ?? null,
      });
      const userOverride = lookupProviderModelContextWindow(resolved?.provider?.models ?? null, resolved?.modelId ?? null);
      const windowSize = userOverride ?? state.contextLastWindow ?? 200_000;
      const c = state.canonicalContext;
      // review-v2 证据缺口 3：turn usage 只读 canonicalContext，不再回落旧 contextUsage state。
      return {
        currentUsedTokens: c?.currentContextUsedTokens ?? null,
        currentPercent: c?.currentContextUsedPercent ?? null,
        currentRemainingTokens: c?.currentContextRemainingTokens ?? null,
        currentRemainingPercent: c?.currentContextRemainingPercent ?? null,
        windowSize,
        turnInputTokens: c?.turnInputTokens ?? null,
        turnCacheReadTokens: c?.turnCacheReadTokens ?? null,
        turnCacheCreationTokens: c?.turnCacheCreationTokens ?? null,
        turnOutputTokens: c?.turnOutputTokens ?? null,
        source: c?.source ?? null,
        freshness: c?.freshness ?? null,
        consistency: c?.consistency ?? null,
        diagnostic: c?.diagnostic ?? null,
        samplePhase: c?.samplePhase ?? null,
      };
    },
  },
  actions: {
    /** X16（R01-F1）：统一失败写入——error 值语义不变（写入点原兜底文案不变），每次写入
     * 额外自增 errorSeq：App.vue toast watch 以 [error, errorSeq] 为源，同文案连续失败
     *（重试再败）也能再次触发提示并重置 3.5s 计时。 */
    fail(msg: string) {
      this.error = msg;
      this.errorSeq++;
    },
    async loadSessions() {
      // R2-P2-1：先换代再发 IPC——删除会话会使在途旧请求作废，迟到回包一律早退。
      const requestSeq = ++loadSessionsRequestSeq;
      try {
        const listed = await window.claudeLink.listSessions();
        // IPC 往返期间可能已删除会话（deleteSession 换代）：旧回包不得更新列表，
        // 更不得清删除标记（否则旧概览随即复活已删会话的三类状态）。
        if (requestSeq !== loadSessionsRequestSeq) return;
        // FG-R4-2 / P2-1：逐会话删除门。删除 IPC pending 期间的列表回包仍含旧行，
        // 不得填回列表、不得播种已见集合、更不得清删除标记（否则旧概览复活三类状态）；
        // 已提交会话仅在「删除完成后发起（seq > 提交水位）」的列表里才接受同 id 重建。
        const isDeleting = (sid: string): boolean => {
          const phase = sessionDeletePhase[sid];
          if (phase === 'pending') return true;
          if (phase === 'committed') return requestSeq <= (sessionDeleteCommittedSeq[sid] ?? 0);
          return false;
        };
        this.sessions = listed.filter((s) => !isDeleting(s.id));
        // A3：播种已见集合（幽灵守卫收窄的「已见消失」判据数据源）。
        for (const s of this.sessions) {
          if (isDeleting(s.id)) continue;
          this.knownSessionIds[s.id] = true;
          // R1-F-A4-07：重新出现的 id（例如外部工具重建同 id 会话）解除删除代际标记，
          // 合法的桥接/刷新概览不再被旧删除记录误拒（仅限删除提交后的新鲜列表确认）。
          delete deletedSessionIds[s.id];
          delete sessionDeletePhase[s.id];
          delete sessionDeleteCommittedSeq[s.id];
        }
      } catch (error) {
        // 晚到的旧失败同理：不清新结果、不误报 error。
        if (requestSeq !== loadSessionsRequestSeq) return;
        this.fail(error instanceof Error ? error.message : '加载会话失败');
      }
      // hb10-SMG-03：仅在无搜索词时清搜索态——搜索中的自动命名/主题回调触发的 reload
      // 不得把用户的搜索结果清掉（原实现无条件清，自动命名到达=搜索态消失）。
      if (!this.searchQuery) {
        this.searchResults = null;
        this.searchQuery = '';
      }
    },
    // A3（D01-F2/D12-F4）：桥接运行期自动建会话信号（BRIDGE_SESSIONS_UPSERTED）处理入口。
    // 500ms 去抖后重拉会话列表——连发消息/多次建会话合并为一次全量刷新，新会话 ≤1s 进侧栏；
    // 只替换列表不动选中态（loadSessions 语义即「不覆盖 activeSession」）；桥接关闭时主进程
    // 不广播，此处天然静默。
    markBridgeSessionUpserted(_sessionId: string): void {
      if (bridgeRefreshTimer) clearTimeout(bridgeRefreshTimer);
      bridgeRefreshTimer = setTimeout(() => {
        bridgeRefreshTimer = null;
        void this.loadSessions();
      }, 500);
    },
    // 「网页访问」P2 4a / P4（docs/plans/2026-10-20-web-access-plan.md §3-P4-4）：跨端会话列表
    // 同步通用信号（SESSIONS_CHANGED，create/update→upsert、delete→delete）处理入口。与
    // markBridgeSessionUpserted 同构但独立计时器（勿复用 bridgeRefreshTimer）。桌面自身发起的
    // 创建/改名/删除同样收到本推送 → 去抖重拉幂等无害。delete 命中当前活动会话：先本地「切回
    // 暂态」（startTransientSession——主进程已删，不得再调删除 API；该会话的残留流式/运行态由
    // 幽灵守卫与切换语义自然丢弃），随后 loadSessions()；upsert 直接 loadSessions()（不动选中态，
    // loadSessions 语义即「不覆盖 activeSession」）。删除时若本地已先行切走（activeSession 已非
    // 该 id）仅重拉列表。
    handleSessionsChanged({ kind, sessionId }: { kind: 'upsert' | 'delete'; sessionId: string }): void {
      if (sessionsChangedTimer) clearTimeout(sessionsChangedTimer);
      sessionsChangedTimer = setTimeout(() => {
        sessionsChangedTimer = null;
        // 命中判定在去抖到期时重查——500ms 窗口内用户可能已自行切走，切走则仅重拉列表。
        if (kind === 'delete') {
          // R2-FE-P3-04（round-002，R1-P3-07 双端对称清理对齐）：删除终态清理本地编辑态与
          // 草稿——clearSession 丢编辑态 + editScopeKey 草稿桶（附件行已随会话级联删除，不调
          // removeDraftAttachment），discardDraft 丢 sessionId 原草稿桶；500ms 窗口内用户已
          // 切走（activeSession 已非该 id）同样清理，不命中活动会话也要清（防死会话草稿/编辑
          // 态常驻泄漏）。幂等：两 action 对无态目标均 no-op。
          useComposerEditStore().clearSession(sessionId);
          useChatDraftStore().discardDraft(sessionId);
          if (this.activeSession?.id === sessionId) {
            this.startTransientSession();
          }
        }
        void this.loadSessions();
      }, 500);
    },
    // hb10-SMG-03/V02：就地更新某会话字段（sessions 与 searchResults 双列表同步）——
    // 主题回调/改名等轻量刷新走这里，不再整表 reload（避免搜索态被清/列表闪烁）。
    patchSessionInLists(id: string, patch: Partial<Session>) {
      this.sessions = this.sessions.map((s) => (s.id === id ? { ...s, ...patch } : s));
      if (this.searchResults) {
        this.searchResults = this.searchResults.map((s) => (s.id === id ? { ...s, ...patch } : s));
      }
    },
    // —— 暂态会话（新会话延迟持久化）——
    // 点击「新会话」不再落库：构造 renderer-only 暂态对象占据 activeSession，首条消息发送时经
    // materializeActiveTransient 物化为同 id 的 DB 行。狂点新会话只回到同一暂态（单例），
    // 侧栏不出现任何条目；文字/附件草稿按 id 存于 chat-draft-store，天然跨视图/跨会话切换存活。
    startTransientSession() {
      // R2-P2-7：进入暂态使在途 switchSession 的消息加载整体过期（含单例复用早退路径——
      // 早退同样即时收敛 loading，兜底在途切换链未及收敛的残余，防居中空态误判）。
      ++switchMessagesSeq;
      this.messagesLoading = false;
      if (this.activeSession?.transient) useCommandStore().markTransientSession(this.activeSession.id, useConfigStore().config.skillOverrides);
      if (this.activeSession?.transient) return; // 单例：当前已在暂态则原地复用（草稿与选择全保留）
      // 离开的是持久会话：先保存流式快照（与 switchSession 同构），否则下面的瞬态清空会让
      // 该会话切换前已流出的正文/思考永久丢失（后台事件从零累积，直到回合结束落库才自愈）。
      const oldId = this.activeSession?.id;
      if (oldId) {
        this.sessionStreams[oldId] = {
          content: this.streamingContent,
          thinking: this.streamingThinking,
          tool: this.streamingTool,
        };
      }
      // 「网页访问」P1-5：确认进入暂态切换即清恢复 key（暂态会话刷新不恢复，回默认态）。
      // 置于快照保存之后不动上方契约窗口；单例复用早退路径无需再清——首次进入暂态必经
      // 此处已清空。桌面 no-op。
      persistWebActive(null);
      if (this.transientDraft) {
        // B5：切到已有会话后暂态在后台存活——回到同一对象（同 id，文字/附件草稿按 id 存于
        // chat-draft-store 天然找回；暂态期间选定的 override/工作空间就在对象上）。
        this.activeSession = this.transientDraft;
      } else {
        const now = new Date().toISOString();
        this.transientDraft = {
          id: crypto.randomUUID(),
          name: '新会话',
          // P4：transient 草稿名源恒 'slot'（未命名槽位；物化建行时按名称形态落列）。
          nameSource: 'slot',
          cliSessionId: null,
          model: '',
          providerOverride: null,
          modelOverride: null,
          workingDir: null,
          permissionMode: null,
          maxTurns: 200,
          thinkingLevel: null,
          // 暂态会话未物化=未钉住，按 null（全启用）；物化时由主进程 SESSION_CREATE 钉住。
          skillOverrides: null,
          // 暂态会话未物化=未钉住，按 null；物化时由主进程 SESSION_CREATE 钉住（注入时存量
          // null 回退当前全局 mcpOverrides）。
          mcpOverrides: null,
          // P2 会话置顶（点 S4）：暂态会话未落库不可置顶（置顶钮 UI 守卫 + togglePin 双保险），恒 null。
          pinnedAt: null,
          createdAt: now,
          updatedAt: now,
          lastContextTokens: null,
          lastContextUpdatedAt: null,
          lastContextWindow: null,
          lastContextUsed: null,
          lastContextUsedCapacity: null,
          lastContextUsedAt: null,
          lastEffectiveEffort: null,
          lastTurnDurationMs: null,
          lastTurnEndedAt: null,
          transient: true,
        };
        this.activeSession = this.transientDraft;
      }
      // 与 switchSession 同构的瞬态清理（暂态无历史可拉）。
      this.streamingContent = '';
      this.streamingThinking = '';
      this.streamingTool = '';
      this.error = null;
      // P2-13：暂态无历史可拉、不走 getSessionMessages，直接收敛 loading（兜底上一持久会话
      // 加载链未及收敛的残余，防居中空态误判）。
      this.messagesLoading = false;
      this.messages = [];
      this.turnStartIndex = 0;
      this.compactedJustNow = false;
      this.lastCompactionSummary = null;
      this.toolProgress = {};
      // P5（2026-10-22）：backgroundTasks 已按会话分桶——新建暂态（全新 id、空桶）与切换
      // 会话同构，不再整表清空（否则会误清其他会话的后台任务卡）。
      this.compacting = false;
      this.thinkingTokens = null;
      this.contextLastWindow = null;
      this.canonicalContext = null;
      // B10 反转：主进程 COMMANDS_GET 已对无 DB 行会话开放只读分流（不再抛错），暂态创建即 load
      // 一次（与 switchSession 的 N4 同构）——斜杠菜单立即拿到全局兜底快照（全局指令），不再停留
      // loading；物化后 SESSION_CREATE 的 per-session probe 经 COMMANDS_CHANGED 升级为精确命令。
      // M8：load 前先按全局 skillOverrides 登记暂态身份（command-store.transientOverridesBySession），
      // load() 据此过滤后入店，并供 ChatInput 斜杠菜单去抖重拉等未传参调用点复用同款过滤。
      // P2-2：单例复用早退路径（上方首行守卫）同样先刷新登记——全局 skillOverrides 可能在暂态
      // 存活期间被设置页改过，暂态未物化=跟随当前全局，否则去抖重拉按旧 overrides 过滤。
      const transientId = this.activeSession?.id;
      if (transientId) {
        useCommandStore().markTransientSession(transientId, useConfigStore().config.skillOverrides);
        void useCommandStore().load(transientId);
      }
    },
    /** 物化当前暂态会话：沿用同一 id 建 DB 行（含暂态期间选定的 override/工作空间/附件绑定）。 */
    async materializeActiveTransient(): Promise<Session | null> {
      const transient = this.activeSession;
      if (!transient?.transient) return this.activeSession;
      try {
        const draftIds = (useChatDraftStore().getAttachments(transient.id) ?? []).map((a) => a.id);
        // hb10-SMG-01+08：物化名——暂态期间用户改过名（非自动形态）原样透传；仍是自动形态时
        // 取「最大自动序号+1」（sessions.length+1 在删除中间会话后会与现存自动名撞号）。
        // hb13-v A5：判定改用 isMaterializableAutoName 两形态并集——暂态默认名「新会话」不匹配
        // isAutoSessionName 的「会话 N」形态，旧判据把全部新会话当「用户改过名」透传落库，
        // 自动命名全链失效（所有新会话永远叫「新会话」）。
        const materializedName =
          transient.name && !isMaterializableAutoName(transient.name)
            ? transient.name
            : `会话 ${maxAutoSessionNumber(this.sessions.map((s) => s.name)) + 1}`;
        const session = await window.claudeLink.createSession(materializedName, {
          id: transient.id,
          workingDir: transient.workingDir,
          providerOverride: transient.providerOverride ?? undefined,
          modelOverride: transient.modelOverride ?? undefined,
          // F-1：权限档/思考强度同样随物化落库（null=跟随默认 → undefined 省字段，建行默认即 NULL）。
          permissionMode: transient.permissionMode ?? undefined,
          thinkingLevel: transient.thinkingLevel ?? undefined,
          bindTransientAttachmentIds: draftIds,
          // P3（2026-12-01）：暂态物化标记——主进程据此登记 newlyMaterializedTransientSessions，
          // 首次 CHAT_SEND 成功受理后消费该登记更新全局「最近使用」默认模型（唯一写入点）。
          fromTransient: true,
        });
        this.sessions.unshift(session);
        // A3：物化入库播种已见集合（新 id 即刻成为守卫判据的已知会话）。
        this.knownSessionIds[session.id] = true;
        delete deletedSessionIds[session.id];
        // 物化成功：单例暂态退场（下次「新会话」= 全新空白暂态，B6）。
        this.transientDraft = null;
        // 「网页访问」P1-5：物化成功且仍在本会话 → 补记持久 id（暂态期 key 已清，此处转为
        // 可恢复的持久态）；await 期间用户已切走则不覆盖——那次切换已写入其目标 id
        //（与下方 activeSession 替换的竞态守卫同口径）。桌面 no-op。
        if (this.activeSession?.id === session.id) persistWebActive(session.id);
        // M8 配套：物化后该 id 不再是暂态——先注销登记再 load，load() 恢复未过滤原语义
        //（后续命令集由 per-session probe 经 COMMANDS_CHANGED 接管）。
        useCommandStore().unmarkTransientSession(session.id);
        // Task 5：新会话创建后拉取命令快照初始态（loading）；主进程 probe 经 COMMANDS_CHANGED 推完整列表。
        void useCommandStore().load(session.id);
        // await 期间用户可能已切走：只有仍在本会话时才替换 activeSession（物化结果无论如何都已进列表）。
        if (this.activeSession?.id === session.id) this.activeSession = session;
        return session;
      } catch (error) {
        this.fail(error instanceof Error ? error.message : '创建会话失败');
        return null;
      }
    },
    async switchSession(session: Session) {
      // R2-P2-7：抓取本次切换的消息加载代际——await 期间又发起新切换/暂态/删除活跃会话都会
      // 递增 switchMessagesSeq，本请求的回填与收口随即整体过期（不得写消息、不得清 loading）。
      const reqSeq = ++switchMessagesSeq;
      // 问题 1：切换会话不再清空一切。保存当前会话的流式快照，恢复目标会话的快照。
      // sending 不再无条件 false，而是根据目标会话是否在 runningSessions 中决定。
      const oldId = this.activeSession?.id;
      if (oldId && oldId !== session.id) {
        this.sessionStreams[oldId] = {
          content: this.streamingContent,
          thinking: this.streamingThinking,
          tool: this.streamingTool,
        };
      }
      this.activeSession = session;
      // 「网页访问」P1-5：切换生效即记录目标 id（web 刷新恢复用；桌面 no-op）。
      // F8（审查修正）：暂态会话不写恢复 key——暂态本就刷新不恢复（startTransientSession
      // 已清 key），此写是一次无效写且可能把暂态 id 留进 sessionStorage；最终行为不变
      //（暂态刷新回默认态），仅消除无效写。物化路径（materializeActiveTransient）补记
      // 持久 id 的逻辑不受影响。
      if (!session.transient) persistWebActive(session.id);
      // N4：切到已有会话（应用重启后 registry 为空）时触发命令快照加载；主进程 COMMANDS_GET
      // 对无快照会话会异步启动探测。
      void useCommandStore().load(session.id);
      // 恢复目标会话的流式快照（如果有），否则清空
      const snapshot = this.sessionStreams[session.id];
      if (snapshot) {
        this.streamingContent = snapshot.content;
        this.streamingThinking = snapshot.thinking;
        this.streamingTool = snapshot.tool;
      } else {
        this.streamingContent = '';
        this.streamingThinking = '';
        this.streamingTool = '';
      }
      // sending 现在是 getter（从 runningSessions 派生），无需手动设。
      // switchSession 恢复流式快照 + 从 DB 重载 messages 即可。
      this.error = null;
      // P2-13：先置加载态再清 messages——清空到 getSessionMessages 回包之间的 IPC 窗口内，
      // 居中空态判定（ChatPage isCenteredEmpty）须看到 loading 而非「空会话」，防闪欢迎页。
      this.messagesLoading = true;
      this.messages = [];
      this.turnStartIndex = 0;
      // 问题 4：切换会话时复位自动压缩横幅标记，避免会话 A 的横幅串扰到会话 B。
      this.compactedJustNow = false;
      // compact metadata display：压缩账单显示态随会话切换清空（与 compactedJustNow 复位同处）。
      this.lastCompactionSummary = null;
      // C：切换会话清理瞬态进度状态，避免会话 A 的工具耗时/压缩态串扰到会话 B。
      // P5（2026-10-22）：backgroundTasks 已按会话分桶（activeBackgroundTasks 只暴露本会话桶），
      // 不再整表清空——切换后其他会话的任务卡保留，切回该会话仍可见（含运行中卡计时恢复）。
      this.toolProgress = {};
      this.compacting = false;
      // 批次 B：清思考 token 估算，避免会话 A 的思考峰值串扰到会话 B 的 ContextButton。
      this.thinkingTokens = null;
      // Task 9：真实窗口容量（provenance）交给 state；canonical 当前窗口数据在切换后置 null
      // （无 fresh 快照 → pending），不得把持久化的 lastContextTokens（累计 turn usage）伪装成当前。
      this.contextLastWindow = session.lastContextWindow;
      // Task 3 Step 3：若有 post-turn 探针持久化的精确占用，预填 stale（诚实标注非实时），
      // 否则置 null（pending 空态）。会话内新 payload 到达即覆盖此预填值。
      this.canonicalContext = buildPersistedCanonical(session);
      try {
        const loaded = await window.claudeLink.getSessionMessages(session.id);
        // P2-17：并发竞态守卫（对照 materializeActiveTransient 既有先例）——getSessionMessages
        // 的 IPC 往返期间用户可能已切到别的会话，慢响应不得覆盖新会话的 messages/turnStartIndex。
        if (this.activeSession?.id !== session.id) return;
        // R2-P2-7：代际守卫——双击同会话（A→A）时本请求已被新请求作废，过期回包不得写消息
        //（旧守卫只拦「切到别的会话」，拦不住同会话的新一代请求）。
        if (reqSeq !== switchMessagesSeq) return;
        this.messages = loaded;
        // 运行中会话切回时，不能把 turnStartIndex 固定成 0；否则 MessageList 会把全量历史
        // 都当成本回合流式重复内容隐藏，造成「主过程/思考消失但计时还在跳」。
        // P1-3：口径收口到共享纯函数（与直发/队列回合同一实现）。
        if (this.runningSessions.includes(session.id)) {
          this.turnStartIndex = computeTurnStartIndex(this.messages);
        }
      } catch {
        // session may have no messages yet
      } finally {
        // P2-13：加载终态（成功/失败/竞态早退 return 都会经过 finally）收敛 loading；
        // 仅仍为当前会话才清——await 期间已切走时由新会话自己的 switchSession 接管，
        // 旧会话迟到回包不得误清新会话的 loading 态。
        // R2-P2-7：再叠加代际守卫——双击同会话/A→B→A 时过期请求不得清新请求在途的 loading
        //（新请求自持 loading=true，由其自身 finally 收敛；过期请求跳过即无副作用）。
        if (this.activeSession?.id === session.id && reqSeq === switchMessagesSeq) this.messagesLoading = false;
      }
      // P1-G2（网页运行态同步）：切到会话时拉投影细快照——恢复已流出内容/瞬态/权威计时。
      // 桌面不关窗时靠事件流累积本就无需；网页重开/断线重连后点进会话全靠这里。
      // R1-P1-05（round-001 B4 批）：不再限制「命中 runningSessions」——空闲但带附着态
      //（待桥接胶囊/驻留/后台任务卡）的会话同样拉取（getRunningOverview 跳过 endedAt 非空
      // 投影，旧门控使 60s 内外切回必丢胶囊与驻留）。快照 null（主进程无投影/附着态）时清理
      // 本地过期镜像；applyRuntimeSnapshot 内部按 isForegroundLive 门控运行置位（终态/合成
      // 快照不再误 markRunning）。竞态守卫防 IPC 往返期间用户又切走。
      if (!session.transient) {
        try {
          // R1-P3-01（round-002 修复）：请求前取驻留事件序号快照并透传——IPC 往返期间若
          // background_residency_changed 事件先到，迟到的快照不再把事件结果覆盖回旧值。
          const residencySeq = this.residencySeqSnapshot();
          const snap = await window.claudeLink.getRuntimeSnapshot(session.id);
          if (snap) {
            if (this.activeSession?.id === session.id) this.applyRuntimeSnapshot(snap, residencySeq);
          } else {
            this.clearProjectionMirrors(session.id, residencySeq);
          }
        } catch {
          // 投影恢复失败不致命：黄灯/计时由 overview 路径兜底
        }
      }
      // hb10 P2-3：读取侧同步——切会话时重拉供应商快照，触发器按最新 lastUsed 解析显示，
      // 与实际 spawn 的解析（会话 override > 最近使用 > 库首）同源一致。
      void useProviderStore().ensureReload();
      // hb10-SMG-06：物化回补——目标会话仍为自动名且恰 1 条 user 消息（首轮）时补触发
      // 主题分析（物化 await 窗口切走会漏触发；此处消息已加载，条件不满足时为 no-op）。
      this.maybeAnalyzeTopicForFirstUserMessage(this.messages.find((m) => m.role === 'user') ?? null);
    },
    // 「网页访问」P1-5：刷新后恢复 active 会话（仅 web 模式；ChatPage onMounted 在
    // loadSessions 完成后调用）。key 指向的会话在列表中存在 → 复用 switchSession 同一切换
    // 路径回切（不复制加载逻辑）；不存在（已删除/跨端清理）→ 静默忽略并清残留 key
    //（防脏数据累积）走默认态。桌面模式直接返回（isWebMode()=false）。
    async restoreWebActiveSession(): Promise<void> {
      if (!isWebMode()) return;
      let savedId: string | null = null;
      try {
        savedId = sessionStorage.getItem(WEB_ACTIVE_KEY);
      } catch {
        return; // 隐私模式等读取失败：保持默认态
      }
      if (!savedId) return;
      // 已在该会话（路由重挂载等场景）：无需重切，避免冗余消息重载与瞬态重置。
      if (this.activeSession?.id === savedId) return;
      const target = this.sessions.find((s) => s.id === savedId);
      if (target) {
        await this.switchSession(target);
      } else {
        persistWebActive(null);
      }
    },
    async deleteSession(id: string) {
      // R2-P2-1：删除即刻使在途 loadSessions 作废——删除前发起的列表回包若迟到，
      // 仍含该 id 会清掉刚登记的删除标记，随后旧概览复活驻留/前台 running/任务卡。
      // 换代在同步段完成（先于任何 await），保证 await 期间释放的旧回包一律早退。
      ++loadSessionsRequestSeq;
      // 乐观更新：先从 UI 移除（列表/搜索态/activeSession/执行状态），让会话瞬间从侧栏消失，
      // 避免「confirm 弹窗已消失但列表刷新滞后」致用户反复点删除触发新 confirm。IPC 失败时回滚。
      const prevSessions = this.sessions;
      const prevSearch = this.searchResults;
      const prevActive = this.activeSession;
      const prevMessages = this.messages;
      this.sessions = this.sessions.filter((s) => s.id !== id);
      if (this.searchResults) {
        this.searchResults = this.searchResults.filter((s) => s.id !== id);
      }
      if (this.activeSession?.id === id) {
        // R2-P2-7：删除当前活跃会话——在途 switchSession（含本会话）的消息加载整体过期，
        // 并即时收敛 loading（乐观置空后不等迟到回包）；失败回滚恢复 activeSession 的路径
        // 同样不卡死加载态（在途请求已全部作废，回滚无人再置 true）。
        ++switchMessagesSeq;
        this.messagesLoading = false;
        this.activeSession = null;
        this.messages = [];
      }
      // 问题 1：清理已删会话的执行状态与流式快照。
      // v2-F1：删除前仅快照「静态、仍真实」的展示终态（completed/network_interrupted 及
      // 对应 fallback）。主进程 SESSION_DELETE 在 DB DELETE 前已不可逆地 cleanupQueue /
      // markSessionDeleted / killProcess 终止 query/queue/retry——运行中/重试中/流式/计时
      // 等活状态已不存在于主进程，失败回滚不得恢复（否则形成幽灵运行态）。
      const prevSessionStatus = this.sessionStatus[id];
      const prevFallback = this.apiRetryTerminalFallback[id];
      this.runningSessions = this.runningSessions.filter((sid) => sid !== id);
      delete this.sessionStreams[id];
      delete this.stalledInfo[id];
      delete this.apiRetryInfo[id];
      delete this.apiRetryTerminalFallback[id];
      delete this.subAgentStreamingThinking[id];
      delete this.subAgentStreamingText[id];
      // 原生 Slash Commands：清理命令快照（与 UI 同步移除；失败回滚不恢复——主进程 markSessionDeleted
      // 已清 registry，切回该会话时 load 重建）。
      useCommandStore().clear(id);
      // 状态灯与回合计时随会话删除一并清理，避免迟到的完成态串到其它会话。
      delete this.sessionStatus[id];
      delete this.turnStartedAt[id];
      // SA-3：服务端时钟偏移随会话删除一并清理（防内存泄漏）。
      delete this.serverClockOffset[id];
      // P1-G4：终态对账记录随会话删除一并清理（防内存泄漏；已删会话不会再收 turn_ended）。
      delete this.lastTurnEndedServerAt[id];
      delete this.turnGeneration[id];
      // B1：最近回合元数据随会话删除一并清理（DB 行由级联删除处理）。
      delete this.lastTurnMeta[id];
      // F1：回合终态脚注随会话删除一并清理（防内存泄漏；已删会话不会再收 turn_ended 记账）。
      delete this.turnFootnote[id];
      // review-v3 High-2：已删会话的 context 代际记录一并清理（防内存泄漏；会话已删，
      // 主进程不会再发该会话的 CONTEXT_UPDATE，无需保留 known generation 拒收旧值）。
      delete this.contextQueryGenerations[id];
      // hb10-SMG-05：删除运行中会话的幽灵任务卡/工具耗时/压缩态/思考峰值瞬态。
      // P5（2026-10-22）：backgroundTasks 按会话分桶——只删本会话桶（其他会话的任务卡保留）。
      this.toolProgress = {};
      delete this.backgroundTasks[id];
      // B1：嵌套 L2 终态侧通道随会话删除清口（防跨会话串扰/内存泄漏）。
      delete this.subagentChildTaskOutcomes[id];
      // P5：驻留态随会话删除清理（防内存泄漏 + 幽灵「后台运行中」指示）。
      delete this.backgroundResidingBySession[id];
      delete this.backgroundableToolUseIdsBySession[id];
      delete this.backgroundResidencyTaskCounts[id];
      // IR1-P3-04（round-001 修复）：驻留序号表为模块级（跨 store 实例存续），随会话删除
      // 一并清键——防内存泄漏，且防同一 id 复用的新会话被旧序号水合对账误拒。
      delete backgroundResidencySeq[id];
      // R1-F-A4-07（round-002）：登记已删代际——清键后缺省序号 0 会与请求前缺键快照
      // 重新相等，故需独立的删除代际拒收在途概览（含前台运行态与后台驻留两路写入）。
      deletedSessionIds[id] = true;
      // FG-R4-2 / P2-1：登记删除阶段为 pending，并记录当前列表代际水位。pending 期间
      // （含删除 IPC 主动等待 50ms 窗口）的列表回包不得复活该会话行/清标记；提交后
      // seq 大于本水位的列表才可能确认同 id 重建。
      sessionDeletePhase[id] = 'pending';
      sessionDeleteCommittedSeq[id] = loadSessionsRequestSeq;
      // P6：待桥接思考摘要随会话删除清理（TC13 场景A 渲染层镜像同收口——主进程
      // markSessionDeleted 已清权威 Map，本地镜像删除防幽灵胶囊复活）。
      delete this.thinkingBridgeBySession[id];
      this.compacting = false;
      this.thinkingTokens = null;
      // 清理 Claude 计划状态（独立于手动排队 tasks 表）。
      const planStore = useClaudePlanStore();
      const prevPlan = planStore.planBySession[id];
      planStore.clearSession(id);
      try {
        await window.claudeLink.deleteSession(id);
        // FG-R4-2 / P2-1：删除 IPC 成功（committed）——提升到已提交阶段，水位取当前
        // 列表代际：早于此刻发起（含 pending 窗口内迟到）的列表回包 seq ≤ 水位，不得
        // 确认同 id 重建；仅删除完成后发起、seq 大于水位的列表才可确认重建。
        sessionDeletePhase[id] = 'committed';
        sessionDeleteCommittedSeq[id] = loadSessionsRequestSeq;
        // B11（D01-F6）：删除终态同步清草稿——文字草稿与附件摘要登记（暂态附件内存态）随会话
        // 一并连 key 移除。暂态会话物化沿用同一 id（createSession 的 id 参数），暂态 id/会话 id
        // 两种键形态同 key 一次覆盖；仅在成功路径调用，失败（catch 回滚）不动草稿。
        useChatDraftStore().discardDraft(id);
        // R1-P3-07（round-001 B5 批）：删除终态同步清编辑态与 editScopeKey 草稿桶（防已删会话
        // 幽灵编辑条复活 / editScopeKey 滞留内存）——仅成功路径调用，失败回滚不动编辑态。
        useComposerEditStore().clearSession(id);
      } catch (error) {
        // IPC 失败回滚——只恢复静态、仍然真实的状态：列表/搜索/活动会话与其消息、
        // plan、completed/network_interrupted 终态（及常红对应 fallback）。
        // 活状态（runningSessions、sessionStatus='running'、apiRetryInfo、sessionStreams、
        // turnStartedAt、stalledInfo、subAgentStreamingThinking）一律不恢复——主进程已
        // 不可逆终止对应 query，恢复只会显示不存在的幽灵运行态；删除前 running/retrying
        // 的会话回 idle 并提示删除失败，历史 messages 可恢复。
        this.sessions = prevSessions;
        this.searchResults = prevSearch;
        this.activeSession = prevActive;
        this.messages = prevMessages;
        if (prevSessionStatus === 'completed' || prevSessionStatus === 'network_interrupted') {
          this.sessionStatus[id] = prevSessionStatus;
        }
        if (prevSessionStatus === 'network_interrupted' && prevFallback !== undefined) {
          this.apiRetryTerminalFallback[id] = prevFallback;
        }
        // FG-R4-2 / P2-1：删除失败按原语义回滚——撤销删除标记与阶段/水位登记，
        // 否则回滚后的列表刷新仍被永久拒收、迟到概览无法解除（幽灵拒收回归）。
        delete deletedSessionIds[id];
        delete sessionDeletePhase[id];
        delete sessionDeleteCommittedSeq[id];
        // F11: 恢复 plan store 状态（clearSession 已删除）
        if (prevPlan) {
          planStore.planBySession[id] = prevPlan;
        }
        this.fail(error instanceof Error ? error.message : '删除会话失败');
      }
    },
    // 批量删除：逐个复用 deleteSession 的完整链（乐观更新、执行态清理、主进程
    // 停 query/队列 → DELETE 级联物理删库 → 附件物理文件清理、失败回滚）。
    // 单个失败只回滚该会话并写 error，不中断其余会话的删除。
    async deleteSessions(ids: string[]) {
      for (const id of ids) {
        await this.deleteSession(id);
      }
    },
    async searchSessions(query: string) {
      // 先换代再分流：空查询同样使在途旧搜索失效（清空输入 = 最新意图是全量列表）。
      const requestId = ++searchSessionsRequestId;
      const q = query.trim();
      if (!q) {
        // 空查询退出搜索态，全量列表已在 sessions 里，无需 IPC。
        this.searchResults = null;
        this.searchQuery = '';
        return;
      }
      this.searchQuery = q;
      try {
        const results = await window.claudeLink.searchSessions(q);
        // A2：IPC 往返期间用户可能已发起新搜索/退出搜索态，晚到的旧结果不得覆盖新状态。
        if (requestId !== searchSessionsRequestId) return;
        this.searchResults = results;
      } catch (error) {
        // 晚到的旧失败同理：不清新结果、不误报 error。
        if (requestId !== searchSessionsRequestId) return;
        this.fail(error instanceof Error ? error.message : '搜索会话失败');
        // 异常回退全量列表。
        this.searchResults = null;
      }
    },
    // OPT-10：updateActiveSessionModelOverride 已删除——无调用方的死代码（模型选用唯一现场
    // =供应商模型选择器 setActiveSessionProviderModel；preload 的 updateModelOverride 方法同步移除）。
    // 会话级供应商×模型选用（doc2 §4.4）：一次写两个 override + 主进程更新全局「最近使用」记忆。
    // 切换保留会话历史，从下一条消息起生效（每条消息 = 全新 query + resume，天然成立）。
    // R1-P1-12（round-001 B5 批）：参数放宽 string | null——P7 编辑态失效降级写回「跟随全局默认
    //（null）」复用同一通道（updateSession IPC 本就接受 null override）。
    async setActiveSessionProviderModel(providerId: string | null, modelId: string | null) {
      if (!this.activeSession) return;
      // P3（2026-12-01）P3-TC14：入口捕获稳定 sessionId——await 往返期间用户可能切走，
      // 异步回包不得把界面弹回旧会话（activeSession 赋值带 id 守卫）。
      const sessionId = this.activeSession.id;
      // 暂态会话：尚未落库，先写内存；物化时随 SessionCreateSpec 一并落库（原位变更保单例引用）。
      // P3：暂态期反复切换纯内存态（P3-TC06），全局默认只随物化后首次成功发送更新。
      if (this.activeSession.transient) {
        this.activeSession.providerOverride = providerId;
        this.activeSession.modelOverride = modelId;
        return;
      }
      try {
        const updated = await window.claudeLink.updateSession(sessionId, {
          providerOverride: providerId,
          modelOverride: modelId,
        });
        if (updated) {
          // P3-TC14 竞态守卫：仅仍处发起时的会话才替换 activeSession。
          if (this.activeSession?.id === sessionId) this.activeSession = updated;
          this.sessions = this.sessions.map((session) => (session.id === updated.id ? updated : session));
          // hb10-SMG-03/V02 + hb13-v 批C 修正（F7）：原 patch {name} 对模型选用恒 no-op
          //（updateSession 写的是 override，name 不变）——改 patch 全量 updated 对象，
          // 搜索视图的 override 字段一并同步（显示一致性；选择器/spawn 原本读 activeSession/DB 不受影响）。
          // P3-TC14：无条件同步（列表与搜索视图不随竞态守卫跳过）。
          this.patchSessionInLists(updated.id, updated);
        }
      } catch (error) {
        this.fail(error instanceof Error ? error.message : '更新会话模型失败');
      }
      // hb10 P2-3：写入侧同步——重拉快照刷新触发器显示态（P3 起 SESSION_UPDATE 不再写
      // 全局 lastUsed，本重拉仅同步供应商库快照，幂等无害）。
      void useProviderStore().ensureReload();
    },
    // 会话级工作空间：写入 session.workingDir，spawn 时生效；同时记入最近历史便于复用。
    // R2-P3-3：addRecentWorkspace 直调仅 setActiveSessionWorkingDir 两互斥分支各 1 处
    //（顶栏选目录链路唯一入口；ConfigPage.vue Skill 项目目录为独立功能入口，不属选目录链路），
    // 暂态分支 return 互斥 → 每次选目录恰发 1 次 WORKSPACE_ADD_RECENT；持久分支留痕先于
    // updateSession 落盘（工作区白名单先有据可查）。原顶栏直调 + store 兜底的双广播形态废弃，
    // 勿回潮。
    async setActiveSessionWorkingDir(dir: string | null) {
      // hb10-PERM-02 同款入口捕获：await 期间用户可能切走——目录写入仍落回发起时的目标会话
      //（暂态原位写 workingDir；持久按 target.id 走既有更新通道落库）。
      const target = this.activeSession;
      if (!target) return;
      // 暂态会话：先同步原位写 workingDir（原位变更保单例引用），再留痕——R4-F2 方案 A：
      // 同步写先于留痕 await，物化读 SessionCreateSpec 时任何时刻都读到新值，暂态选目录 ×
      // 首条消息物化的交错窗口消除（旧「留痕前置 + find 兜底」形态废弃勿回潮：生产回包序下
      // WORKSPACE_ADD_RECENT 零 await 确定性先回、物化行在 createSession 回包后才入列，兜底
      // find 恒 miss、workingDir 落空竞态原样保留，见 .plan-loop round-003 fix-R4-F2 报告）。
      if (target.transient) {
        target.workingDir = dir;
        // hb12-SMG-02：历史记录失败只影响历史，不影响工作目录切换本身（null 清除不留痕）。
        if (dir) {
          try {
            this.recentWorkspaces = await window.claudeLink.addRecentWorkspace(dir);
          } catch {
            /* hb12-SMG-02：历史失败静默 */
          }
        }
        return;
      }
      // hb12-SMG-02：历史记录失败只影响历史，不影响工作目录切换本身（null 清除不留痕）；
      // R2-P3-3：持久分支留痕先于 updateSession 落盘。
      if (dir) {
        try {
          this.recentWorkspaces = await window.claudeLink.addRecentWorkspace(dir);
        } catch {
          /* hb12-SMG-02：历史失败静默 */
        }
      }
      try {
        const updated = await window.claudeLink.updateSession(target.id, { workingDir: dir });
        if (updated) {
          // await 期间已切走：列表同步无条件，activeSession 仅仍处本会话时才替换
          //（不得把本会话的 updated 对象盖到已切走的会话上）。
          if (this.activeSession?.id === target.id) this.activeSession = updated;
          this.sessions = this.sessions.map((session) => (session.id === updated.id ? updated : session));
        }
      } catch (error) {
        this.fail(error instanceof Error ? error.message : '更新工作空间失败');
      }
    },
    // 会话级权限模式：写入 session.permissionMode（null = 跟随全局默认 config.permissionMode），
    // spawn 时经 resolveEffectivePermissionMode 回落为实际档后经 Options.permissionMode 注入；
    // 'default' 实际档按 P2-5 不设置该选项（不发 --permission-mode 旗标，让原生 settings 自决）。
    async setActiveSessionPermissionMode(mode: Session['permissionMode']) {
      if (!this.activeSession) return;
      // hb10-PERM-02：入口捕获稳定 sessionId 全程复用——await 往返期间用户可能切走，
      // 消息发送链路的回写/控制请求不得发到切换后的 activeSession（竞态窗发错会话；
      // hb13-v 批C：原「:647 处」行号引用已漂移，去行号化）。
      const sessionId = this.activeSession.id;
      if (this.activeSession.transient) {
        this.activeSession.permissionMode = mode;
        return;
      }
      try {
        const updated = await window.claudeLink.updateSession(sessionId, { permissionMode: mode });
        if (updated) {
          // P3（2026-12-01）P3-TC14 竞态守卫：仅仍处发起时的会话才替换 activeSession。
          if (this.activeSession?.id === sessionId) this.activeSession = updated;
          this.sessions = this.sessions.map((session) => (session.id === updated.id ? updated : session));
          // P3-TC14：无条件同步列表与搜索视图（不随竞态守卫跳过）。
          this.patchSessionInLists(updated.id, updated);
        }
        // 批次二 #3：运行中回合经 streaming 控制请求即时生效；无运行回合（返回 false）自然
        // 回落「下一条消息生效」——新 query 读上面已落库的 session.permissionMode。
        // catch 静默回落：控制请求失败不影响已写入的会话档，最坏退化为下一条生效。
        try {
          // hb10-PERM-02：回写前比对——仍是发起时的会话才发控制请求。
          if (this.activeSession?.id === sessionId) {
            await window.claudeLink.setRunningPermissionMode(sessionId, mode);
          }
        } catch {
          // 静默回落（IPC 不可达等极端情况）
        }
      } catch (error) {
        this.fail(error instanceof Error ? error.message : '更新权限模式失败');
      }
    },
    // 会话级思考强度：写入 session.thinkingLevel（null/'auto' = 跟随全局默认），下次 spawn 注入生效。
    // 与 setActiveSessionPermissionMode 同构（通用 updateSession 通道）。
    async setActiveSessionThinkingLevel(level: ThinkingLevel | null) {
      if (!this.activeSession) return;
      // P3（2026-12-01）P3-TC14：入口捕获稳定 sessionId——await 往返期间用户可能切走，
      // 异步回包不得把界面弹回旧会话。
      const sessionId = this.activeSession.id;
      if (this.activeSession.transient) {
        this.activeSession.thinkingLevel = level;
        return;
      }
      try {
        const updated = await window.claudeLink.updateSession(sessionId, { thinkingLevel: level });
        if (updated) {
          // P3-TC14 竞态守卫：仅仍处发起时的会话才替换 activeSession。
          if (this.activeSession?.id === sessionId) this.activeSession = updated;
          this.sessions = this.sessions.map((session) => (session.id === updated.id ? updated : session));
          // P3-TC14：无条件同步列表与搜索视图（不随竞态守卫跳过）。
          this.patchSessionInLists(updated.id, updated);
        }
      } catch (error) {
        this.fail(error instanceof Error ? error.message : '更新思考强度失败');
      }
    },
    // P2（effort 可见性）：回合结束后从主进程拉最新 lastEffectiveEffort 合并进 activeSession。
    // 只合并这一个字段——不整体替换 activeSession，避免覆盖 renderer 侧乐观状态。
    // 时序：CLI 把 assistant 事件落盘晚于 result 数秒，主进程在 result 后 2/4/6/8s 延迟重试写
    // DB；渲染层无法区分「本轮新值」与「上轮旧值」，故按间隔 3.5/6/9s 顺序拉取合并
    // （await 逐次叠加，实际拉取时刻 ≈3.5/9.5/18.5s），仍覆盖主进程整个写入窗，末次为准。
    // 会话切换即放弃，不跨会话误合并。
    async refreshActiveSessionEffort() {
      if (!this.activeSession || this.activeSession.transient) return;
      const sid = this.activeSession.id;
      for (const delayMs of [3500, 6000, 9000]) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        if (this.activeSession?.id !== sid) return;
        try {
          const s = await window.claudeLink.getSession(sid);
          if (this.activeSession?.id !== sid) return;
          if (s && s.id === sid && s.lastEffectiveEffort) {
            this.activeSession.lastEffectiveEffort = s.lastEffectiveEffort;
          }
        } catch {
          // 静默：诊断信息
          return;
        }
      }
    },
    async loadRecentWorkspaces() {
      try {
        this.recentWorkspaces = await window.claudeLink.listRecentWorkspaces();
      } catch {
        // 静默：历史为空也能用
      }
    },
    // 从最近目录历史永久删除一条（只移除历史记录，不删除磁盘目录）。主进程返回删除后的完整列表。
    async removeRecentWorkspace(dir: string) {
      try {
        this.recentWorkspaces = await window.claudeLink.removeRecentWorkspace(dir);
      } catch (error) {
        this.fail(error instanceof Error ? error.message : '删除目录历史失败');
      }
    },
    bindContextUpdates() {
      return window.claudeLink.onContextUpdate((payload) => {
        // review-v3 High-2：代际门——旧 query 的迟到 payload（中断/替换后到达）与「已知代际却
        // 缺代际」的可疑 payload 一律拒收，防止旧回合覆盖新回合 canonical 状态。规则见
        // shouldAcceptContextPayload（共享纯函数，行为有专项测试）；通过时记录见过的最大代际。
        // P2-10：门提前到 activeSession 判定之前——后台会话的合法 payload 也要过门并回填列表，
        // 而非直接丢弃。
        const gate = shouldAcceptContextPayload(this.contextQueryGenerations[payload.sessionId], payload.queryGeneration);
        if (!gate.accept) return;
        this.contextQueryGenerations[payload.sessionId] = gate.nextKnownGeneration;
// review-v4 Medium-2：字段完整性协议校验——canonical 字段缺省（undefined）即协议错误，
        // 拒收，不得与 prev state 拼接成混合状态（无数据必须显式 null，由主进程构造保证）。
        if (!hasCompleteCanonicalFields(payload)) return;
// P2-10：后台会话的探针/runtime fresh 数据回填 sessions 列表对象——否则驻留会话 A 时
        // 会话 B 的 post-turn 探针结果被整体丢弃，切回 B 时 switchSession 从列表旧对象预填
        // canonicalContext（旧值/待刷新）。带 live 占用值的 payload 才回填（turn-usage-only
        // 事件 currentContextUsedTokens=null，红线：turn usage 永不驱动圆环，照旧不回填）。
        const listItem = this.sessions.find((s) => s.id === payload.sessionId);
        if (listItem && typeof payload.currentContextUsedTokens === 'number' && payload.currentContextUsedTokens >= 0) {
          listItem.lastContextUsed = payload.currentContextUsedTokens;
          listItem.lastContextUsedCapacity = payload.contextWindowCapacityTokens ?? listItem.lastContextUsedCapacity ?? null;
          listItem.lastContextUsedAt = payload.refreshedAt ?? Date.now();
          // hb12-CTX-02（收紧）：仅携带 live capacity 的 payload（runtime/探针）回填窗口——
          // estimated payload（turn-usage 缩水兜底值 200k）跳过，防把缩水值写进列表。
          const liveWindow = typeof payload.windowSize === 'number' && payload.windowSize > 0
            && payload.source !== 'estimated-turn-usage' ? payload.windowSize : null;
          if (liveWindow != null) {
            // hb10-CTX-08（只增不减）：早期事件不得降级真实窗口（modelUsage 到达即权威，
            // 此处 estimated 源已被上方排除；剩余 live 源只升不降——探针/runtime 均为
            // 真实测量，缩小只可能来自模型Usage 精确化，由 fresh 覆盖路径处理）。
            const prevRealWindow = listItem.lastContextWindow;
            listItem.lastContextWindow = prevRealWindow != null && prevRealWindow > 0
              ? Math.max(prevRealWindow, liveWindow)
              : liveWindow;
          }
        }
        // 注意：回填必须位于下方 activeSession 判定之前（后台会话也要回填，P2-10 语义）。
        if (this.activeSession?.id !== payload.sessionId) return;

        // 真实窗口容量交给 state（provenance）；windowSize/percent 由 contextStats getter 派生。
        // hb13-v B7（F-1 注释面同步）：getter 分母优先级为「供应商库 per-model 手动覆盖
        //（lookupProviderModelContextWindow 当回合实际连接的模型条目直查）> 本值（contextLastWindow
        // 上报）> 默认 200k」——payload.windowSize（SDK 上报）只是第二级，不再覆盖用户设置的 1M。
        this.contextLastWindow = payload.windowSize;
        // Task 9：canonical 单一真相源。当前窗口主值只读 canonical 字段；turn usage 单列。
        // 关键：turn-usage-only 事件（message/result，currentContextUsedTokens=null）不得把
        // 已到达的 runtime-live 当前窗口值清空——否则 live 快照会被随后 message/result 的
        // estimated 事件覆盖回 null。此时保留 last-known 值并降级 freshness 为 stale。
        // 但 pending（压缩后/重启后等待 fresh）与 unavailable（无数据）必须清空——旧数字已
        // 失效（压缩后实际占用下降），不得显示过期数字冒充当前。
        const incomingUsed = payload.currentContextUsedTokens;
        const hasLive =
          typeof incomingUsed === 'number' && Number.isFinite(incomingUsed) && incomingUsed >= 0;
        const prev = this.canonicalContext;
        const prevUsed = prev?.currentContextUsedTokens ?? null;
        const prevHasLive = typeof prevUsed === 'number' && prevUsed >= 0;
        const incomingFreshness = payload.freshness ?? null;
        const shouldPreserve = !hasLive && prevHasLive && (incomingFreshness === 'estimated' || incomingFreshness === 'stale');
        const currentUsedTokens = hasLive ? incomingUsed : shouldPreserve ? prevUsed : null;
        const currentUsedPercent = hasLive
          ? payload.currentContextUsedPercent ?? null
          : shouldPreserve
            ? prev?.currentContextUsedPercent ?? null
            : null;
        this.canonicalContext = {
          currentContextUsedTokens: currentUsedTokens,
          contextWindowCapacityTokens: payload.contextWindowCapacityTokens ?? prev?.contextWindowCapacityTokens ?? null,
          currentContextUsedPercent: currentUsedPercent,
          currentContextRemainingTokens: hasLive
            ? payload.currentContextRemainingTokens ?? null
            : shouldPreserve
              ? prev?.currentContextRemainingTokens ?? null
              : null,
          currentContextRemainingPercent: hasLive
            ? payload.currentContextRemainingPercent ?? null
            : shouldPreserve
              ? prev?.currentContextRemainingPercent ?? null
              : null,
          // review-v2 证据缺口 3：turn usage 单一来源——runtime-live 快照不带 turn 字段时，
          // 从 prev 保留最近一轮 turn usage，不再回落旧 contextUsage state。
          turnInputTokens: payload.turnInputTokens ?? prev?.turnInputTokens ?? null,
          turnCacheReadTokens: payload.turnCacheReadTokens ?? prev?.turnCacheReadTokens ?? null,
          turnCacheCreationTokens: payload.turnCacheCreationTokens ?? prev?.turnCacheCreationTokens ?? null,
          turnOutputTokens: payload.turnOutputTokens ?? prev?.turnOutputTokens ?? null,
          source: hasLive ? payload.source ?? null : shouldPreserve ? prev?.source ?? null : null,
          freshness: hasLive ? payload.freshness ?? null : shouldPreserve ? 'stale' : payload.freshness ?? null,
          consistency: payload.consistency ?? null,
          // review-v5 Medium-1：shouldPreserve 优先透传 payload.diagnostic（post-turn 兜底
          // 的诊断本就含「上一可信快照采样阶段」），仅 payload 无诊断时才用兜底文案。
          diagnostic: hasLive
            ? payload.diagnostic ?? null
            : shouldPreserve
              ? payload.diagnostic ?? '上次快照已过期，等待刷新'
              : payload.diagnostic ?? null,
          samplePhase: payload.samplePhase ?? null,
        };
        // 问题 4：CC 自动压缩事件 → 置标记，ContextButton 弹横幅回显。
        // review-v2 High#3 / review-v3 §5.3 双保险（shouldShowCompactedBanner 共享纯函数）：
        // compactedJustNow 只在 fresh 快照（freshness==='fresh' 且 source 为 runtime-live/reconciled/
        // native-context，post-turn 官方探针的 fresh 值亦触发）到达时置位，pending/unavailable/stale 不假称完成。
        // 主进程侧仅在 compact_result:success 后的同代 fresh 快照附加 compactedJustNow，此处再验一次终态语义。
        if (shouldShowCompactedBanner(payload)) {
          this.compactedJustNow = true;
          this.compacting = false; // C：压缩完成，复位实时态
          // compact metadata display：从 payload 提取账单显示态（全可选；缺字段自然缺席，
          // formatCompactionSummary 会回退现有文案）。
          this.lastCompactionSummary = {
            ...(typeof payload.compactFromTokens === 'number' ? { fromTokens: payload.compactFromTokens } : {}),
            ...(typeof payload.compactToTokens === 'number' ? { toTokens: payload.compactToTokens } : {}),
            ...(typeof payload.compactDroppedTokens === 'number' ? { droppedTokens: payload.compactDroppedTokens } : {}),
            ...(typeof payload.compactDurationMs === 'number' ? { durationMs: payload.compactDurationMs } : {}),
            ...(typeof payload.compactTrigger === 'string' ? { trigger: payload.compactTrigger } : {}),
          };
        }
      });
    },
    // 问题 4：ContextButton 横幅显示完毕后调用，复位标记以便下次压缩可再次触发。
    clearCompactedJustNow() {
      this.compactedJustNow = false;
    },
    // 根因修复：标记会话为执行中。sendMessage 时调用。
    // sending 是 getter（从 runningSessions 派生），无需手动设 this.sending。
    // SA-3（turn-projection）：可选参数扩展，既有单参调用零破坏——
    //  - 缺省 startedAt：行为保持现状（Date.now() 且「仅新加入时置位」，本端 sendMessage 乐观调用）；
    //  - 传入 startedAt（turn_started 校正 / 快照恢复）：turnStartedAt[sid] 无条件写传入值
    //    （幂等覆盖——供服务器权威起点覆盖本端乐观值；不触碰流式累加器，同回合重复信号不重置内容）；
    //    该形态若已在 runningSessions 则不递增 turnGeneration（R7：同回合同代，防 abort finally
    //    守卫错位卡 running）；
    //  - serverNow（可选第三参）：同步刷新该会话 serverClockOffset = serverNow - Date.now()。
    markRunning(sessionId: string, startedAt?: number, serverNow?: number) {
      if (typeof serverNow === 'number' && Number.isFinite(serverNow)) {
        this.serverClockOffset[sessionId] = serverNow - Date.now();
      }
      // 新回合开始时，上一回合仅运行期可见的终态兜底失效。
      delete this.apiRetryTerminalFallback[sessionId];
      // 新回合开始：上一回合的完成态（绿灯）与网络中断常红一起失效
      // （绿灯/常红回到黄灯/执行中）——这是常红会话恢复为可运行黄灯的唯一入口。
      delete this.sessionStatus[sessionId];
      // 新回合开始：清旧 retry 瞬态，避免上一回合残留的红闪串到新回合。
      delete this.apiRetryInfo[sessionId];
      if (!this.runningSessions.includes(sessionId)) {
        this.runningSessions.push(sessionId);
        // 问题 2：记录本回合开始时间（仅新加入时置位，避免重复 send 覆盖）。
        // SA-3：传入服务器 startedAt 时用权威值替代本地 Date.now()。
        if (typeof startedAt === 'number' && Number.isFinite(startedAt)) {
          this.turnStartedAt[sessionId] = startedAt;
        } else {
          this.turnStartedAt[sessionId] = Date.now();
        }
        // 第四态阶段徽章配套：全新回合清空工具进度残留（中断 aborted 后 tool_result 不到达会遗留旧
        // toolUseId → 阶段徽章误判「工具执行中」）。toolProgress 是全局 map（仅活动会话的 tool_progress
        // 事件写入），故只在「活动会话」开启全新回合时清——后台会话 B 的队列 markRunning(B) 不得清掉
        // 活动会话 A 运行中工具的实时进度（否则 A 阶段徽章误回落「思考中」、ProcessGroup/子Agent 实时
        // 耗时丢失）。续写 continuing 时 runningSessions 已含该会话、不进此分支，保留进行中进度。
        if (sessionId === this.activeSession?.id) {
          this.toolProgress = {};
        }
        // v2-F3：每次 markRunning 递增回合 generation（新回合边界）。abort finally 兜底
        // 据此识别「被中断的那一代」，旧 finally 不会误停新回合。
        // R7（round-001）：递增移入「新加入 runningSessions」分支——只有真正的新回合边界才换一代；
        // 「已 running + 传入 startedAt 幂等覆盖」（turn_started 校正 / 快照恢复）不递增，否则
        // abort finally 的代际守卫错位、新回合被误判为「旧中断迟到」而卡 running。
        this.turnGeneration[sessionId] = (this.turnGeneration[sessionId] ?? 0) + 1;
        // F1（2026-11-15 八问题批次）：新回合起步=上一回合终态脚注退场（契约：同一会话仅最新
        // 回合显示脚注，历史回合不重复堆脚注）。
        delete this.turnFootnote[sessionId];
      } else if (typeof startedAt === 'number' && Number.isFinite(startedAt)) {
        // 已在 runningSessions（重复 turn_started / 快照恢复 / 本端乐观置位后校正）：
        // 仍无条件覆盖权威起点（幂等）；同回合同代，generation 不递增（R7，见上分支注）。
        this.turnStartedAt[sessionId] = startedAt;
      } else {
        // 已 running 且未传 startedAt 的重复调用（防御路径：现状调用图 sendMessage/task-store 均
        // 新回合、不会走到；为保持旧语义完全等价仍递增）。
        this.turnGeneration[sessionId] = (this.turnGeneration[sessionId] ?? 0) + 1;
      }
      // 侧栏黄灯：无论重复 send 与否都保持 running 状态。
      this.sessionStatus[sessionId] = 'running';
    },
    // SA-3（turn-projection）：投影快照恢复落地点（SA-4 启动/刷新接线调用）。竞态协议（计划 §1.3，
    // append-only）：恢复顺序固定「先订阅（CHAT_EVENT 订阅不变）→ 后拉快照」；客户端按长度规则
    // 采用快照——本地累加器长度 < 快照存储长度 → 整体采用快照为基线；本地更长（订阅后事件已超越
    // 快照）→ 保留本地；相等保守保留本地。长度比较即可，不引入 seq。
    // 累加器落位以既有切会话恢复机制的形态为准：active 会话灌前台流式态（streamingContent/
    // streamingThinking/streamingTool），后台会话灌后台快照态（sessionStreams），不新建平行状态。
    applyRuntimeSnapshot(snap: TurnProjectionSnapshotView, seqSnapshot?: Record<string, number>) {
      const sid = snap.sessionId;
      const isActive = this.activeSession?.id === sid;
      // R1-F-A4-06（round-002）：同一套序号对账同时管驻留三态与后台任务卡水合——
      // 请求在途期间 background_residency_changed 事件先到（序号 ≠ 请求前快照）时，
      // 该快照对驻留与任务卡均已过期。此前序号门只包驻留三态，卡片在门之前无条件
      // 水合，撤回后的旧快照携非终态卡复活 → hasBackgroundRunningFor 重新为 true。
      // 无 seqSnapshot（旧客户端/冷加载）恒为 false，水合路径与修复前一致。
      const seqMismatch = seqSnapshot != null
        && (backgroundResidencySeq[sid] ?? 0) !== (seqSnapshot[sid] ?? 0);
      // ── ① 总是水合段（R1-P1-05，round-001 B4 批：置于 endedAt/generation 判定之前）──
      // 终态保留窗内快照 / !p 附着态合成快照（endedAt=Date.now、generation=-1）同样还原附着
      // 三态（任务卡/驻留/胶囊）；此前整段被 `if (snap.endedAt != null) return;` 早退吞掉——
      // 60s 内刷新丢胶囊/驻留、60s 后合成快照误 markRunning（僵尸黄灯）与任务数归 0 三缺陷同根。
      // 后台任务置位：startedAtServer 是主进程时钟，按本快照偏移换算为客户端等价时刻
      //（TaskQueuePanel 计时用 now - startedAt 客户端口径）。本地已有卡（事件建立的，信息更全）
      // 只补缺的 startedAt，不整卡覆盖。P5（2026-10-22）：按快照会话 id 落本会话桶（调用面为
      // active 会话——ChatPage 挂载恢复 / web-bridge realign / switchSession，按 snap.sessionId 落桶等价）。
      const snapOffset = snap.serverNow - Date.now();
      // R1-F-A4-06：序号失配时跳过任务卡回填（撤回/事件换代后的旧快照不得复活活跃卡）。
      if (!seqMismatch) for (const [taskId, task] of Object.entries(snap.backgroundTasks)) {
        const startedClient = task.startedAtServer - snapOffset;
        const taskBucket = (this.backgroundTasks[sid] ??= {});
        const existing = taskBucket[taskId];
        if (existing) {
          if (existing.startedAt == null) existing.startedAt = startedClient;
        } else {
          taskBucket[taskId] = { taskId, startedAt: startedClient };
        }
        // P8：快照水合回填可选元数据与终态 status（防刷新后把已停止任务误还原为运行中卡，
        // 并保子 Agent toolUseId 反查链在刷新后不断裂）。
        const hydrated = taskBucket[taskId];
        if (task.toolUseId != null) hydrated.toolUseId = task.toolUseId;
        // B6（IR2-P3-06）：终态 4+1 字段完整水合。description 沿用 B1 标题保真规则——
        // 快照空串（或仅有 progress 文案）绝不覆写本地已有的非空主标题；本地无标题时才用快照值。
        const snapDesc = task.description?.trim();
        if (snapDesc && !hydrated.description?.trim()) hydrated.description = snapDesc;
        if (task.taskType != null) hydrated.taskType = task.taskType;
        if (task.subagentType != null) hydrated.subagentType = task.subagentType;
        if (task.status != null) hydrated.status = task.status;
        // B6：progressDescription（临时步骤文案）与 startedAt 同钟域折算的 finishedAt。
        // finishedAt = max(已水合 startedAt, task.finishedAt - snapOffset)——客户端与服务端
        // 时钟偏移全额消除，且对负数耗时钳到 startedAt（防 1970 起算/负耗时）。
        const progressDesc = task.progressDescription?.trim();
        if (progressDesc) hydrated.progressDescription = progressDesc;
        if (task.finishedAt != null) {
          const startedClient = hydrated.startedAt ?? (task.startedAtServer - snapOffset);
          hydrated.finishedAt = Math.max(startedClient, task.finishedAt - snapOffset);
        }
        // B6：usage / summary 主进程权威回填（快照在场即用，缺省保守保留本地）。
        if (task.usage) hydrated.usage = { ...task.usage };
        if (task.summary !== undefined) hydrated.summary = task.summary;
        // B6（B6-06）：outputFile trim + 空白串归一化——空白串不落卡，杜绝渲染无效「查看输出」按钮。
        const outFile = typeof task.outputFile === 'string' ? task.outputFile.trim() : '';
        if (outFile) hydrated.outputFile = outFile;
      }
      // P5（五项增强 2026-12-01）+ R1-P1-05：驻留三态随快照还原（TC16 双端一致）。活跃任务
      // id 集以快照新字段 backgroundActiveTaskIds 为首源，缺省（旧主进程未带字段）从非终态
      // backgroundTasks 派生——此前恒传空 []，驻留任务数归 0（TurnTimer 后台指示消失）。
      const snapActiveTaskIds = snap.backgroundActiveTaskIds
        ?? Object.entries(snap.backgroundTasks ?? {}).filter(([, t]) => !t.status).map(([id]) => id);
      // R2-FE-P2-02②（round-002）：重连/恢复对账——本地非终态（!status）任务卡若既不在快照
      // backgroundTasks、也不在活跃 id 集（snapActiveTaskIds），即主进程权威态已不存在的过期
      // 镜像（重连竞态残留僵尸卡），删除（桶空删桶）；快照在场的卡与活跃 id 集零触碰（防误删
      // 运行中任务卡 / P4 误入队——活跃 id 可能先于完整卡存在，保守保留）。
      const snapTaskIdSet = new Set(Object.keys(snap.backgroundTasks ?? {}));
      for (const id of snapActiveTaskIds) snapTaskIdSet.add(id);
      const localBucket = this.backgroundTasks[sid];
      // R1-F-A4-06：序号失配时整段旧快照对账一并跳过——否则撤回后新事件建立的活动卡
      // 会被旧 id 集误删；无失配时照旧清理僵尸卡（R2-FE-P2-02② 语义零变化）。
      if (localBucket && !seqMismatch) {
        for (const [taskId, t] of Object.entries(localBucket)) {
          if (!t.status && !snapTaskIdSet.has(taskId)) delete localBucket[taskId];
        }
        if (Object.keys(localBucket).length === 0) delete this.backgroundTasks[sid];
      }
      // R1-P3-01（round-002 修复）+ R1-F-A4-06：带 seqSnapshot 时做时序对账——请求在途
      // 期间若 background_residency_changed 事件已先到（会话序号 ≠ 请求前快照），该快照
      // 对驻留态与任务卡均已过期，两段水合同时跳过。
      if (!seqMismatch) {
        this.applyBackgroundResidency(sid, snap.backgroundResiding === true, snapActiveTaskIds, snap.backgroundableToolUseIds ?? [], 'hydrate');
      }
      // P6：待桥接思考摘要随快照还原（胶囊刷新/切回恢复面——快照是查询时刻权威值；null=
      // 主进程已清除，本地残留镜像一并清掉）。
      this.setThinkingBridge(sid, snap.interruptedThinkingBridge ?? null);
      // ── ② 仅真前台运行段（R1-P1-05：isForegroundLive 门控）──
      // endedAt 非空（终态保留窗/附着态合成快照）或 generation<0（!p 合成）/ startedAt<=0
      // 时不做运行置位——置位会点亮无收口方的黄灯（僵尸黄灯常亮、计时从 1970 起、永无
      // turn_ended）；已结束回合的展示由 DB 重载路径接管。
      const isForegroundLive = snap.endedAt == null && snap.generation >= 0 && snap.startedAt > 0;
      if (!isForegroundLive) return;
      // R2-FE-P3-03（回路外既有项 · round-002）：本地已记账终态对账——turn_ended 权威 endedAt
      // ≥ 快照 startedAt（同主进程钟域，对齐 applyRunningOverview 既有 skip 条件）⇒ 快照描述
      // 的回合本地已结束（概览/快照 IPC 往返竞态迟到），不得重新点亮运行态（僵尸黄灯）。
      const endedAt = this.lastTurnEndedServerAt[sid];
      if (endedAt != null && endedAt >= snap.startedAt) return;
      // 本地三路累加器（前台流式态 / 后台快照态；sessionStreams 既有键形态 content/thinking/tool）。
      const local = isActive
        ? { content: this.streamingContent, thinking: this.streamingThinking, tool: this.streamingTool }
        : this.sessionStreams[sid] ?? { content: '', thinking: '', tool: '' };
      // 快照 tool 路为 Record<toolUseId, string>（主进程按 index/子 agent 分键累积）；渲染层既有
      // 累加器是单条连接字符串（streamingTool / sessionStreams[].tool，消费方只做「有无 + 入参预览」）
      // ——无分键对应态，按插入序拼接为单串落位（最小落点，不新建平行状态）。
      // R8（round-001）：`sub:` 前缀键是子 agent 累积文本，不灌回主流程累加器——否则子 agent 大段
      // 文本会被误当主流程工具流展示。
      const snapToolText = Object.entries(snap.streamTool)
        .filter(([k]) => !k.startsWith('sub:'))
        .map(([, v]) => v)
        .join('');
      // 长度比较：text/thinking 用快照存储长度（截断后长度=上限，能正确识别「本地落后于快照」）；
      // tool 无存储长度字段，用拼接长度（截断时偏小 → 保守偏向保留本地，可接受）。
      const next = { content: local.content, thinking: local.thinking, tool: local.tool };
      if (local.content.length < snap.streamTextLength) next.content = snap.streamText;
      if (local.thinking.length < snap.streamThinkingLength) next.thinking = snap.streamThinking;
      if (local.tool.length < snapToolText.length) next.tool = snapToolText;
      if (isActive) {
        this.streamingContent = next.content;
        this.streamingThinking = next.thinking;
        this.streamingTool = next.tool;
      } else {
        this.sessionStreams[sid] = next;
      }
      // 运行置位必须走既有 markRunning action（承担清终态/清 toolProgress/递增 generation 副作用，
      // 不得旁路另写）；传入服务器 startedAt + serverNow（同时刷新时钟偏移）。
      // R4（round-001）：先 markRunning 再落瞬态——markRunning 体内无条件 delete apiRetryInfo，
      // 瞬态先写会被同 tick 抹除（快照恢复的 API 重试横幅永不生效）。
      this.markRunning(sid, snap.startedAt, snap.serverNow);
      // 瞬态置位：快照是查询时刻的权威值，订阅后新事件到达自然覆盖；null 表示该瞬态不存在 → 清除
      //（本地若有同键记录必早于快照拉取，属过期值）。apiRetry 需 count/limit 齐全才构成有效
      // ApiRetryInfo（侧栏/横幅消费的必填字段），缺任一则按无 retry 处理。
      if (snap.apiRetry && typeof snap.apiRetry.retryCount === 'number' && typeof snap.apiRetry.retryLimit === 'number') {
        this.apiRetryInfo[sid] = {
          retryCount: snap.apiRetry.retryCount,
          retryLimit: snap.apiRetry.retryLimit,
          nextRetryAt: snap.apiRetry.nextRetryAt,
          retryDelayMs: snap.apiRetry.retryDelayMs,
          errorStatus: snap.apiRetry.errorStatus,
          error: snap.apiRetry.error,
          stopping: false,
        };
      } else {
        delete this.apiRetryInfo[sid];
      }
      if (snap.stalled) this.markStalled(sid, snap.stalled);
      else this.clearStalled(sid);
    },
    // SA-3（turn-projection）：进行中回合概览落地点（SA-4 启动恢复接线调用）。对列表内会话逐个
    // 置运行态：非 active 会话 markRunning(sid, startedAt, serverNow)（黄灯/侧栏计时）；active 会话
    // 同样置位（细恢复由 SA-4 对 active 再走 getRuntimeSnapshot → applyRuntimeSnapshot）。
    // P1-G3：概览条目现携带 serverNow（捕获时刻主进程时钟），此处透传 markRunning 第三参即刷新
    // serverClockOffset——跨机时钟差不再全额进计时（此前须等 turn_started 事件或快照到达）。
    // 已在 runningSessions 的会话跳过——「先订阅后拉」协议下本地 running 态来自更早到达的
    // turn_started（含 serverNow 校正，数据不旧于概览），重复 markRunning 会无谓递增 generation
    // 并清掉事件已建立的瞬态。
    // P5（五项增强 2026-12-01）：后台驻留态落地点（use-chat 消费 background_residency_changed
    // 后调用 + applyRuntimeSnapshot 快照恢复路径调用）。主进程权威，渲染层零臆断。
    // R1-P3-01（round-002 修复）：增 source 来源参数——'event'（真实事件路径，use-chat 消费
    // background_residency_changed）先递增会话序号再落值；'hydrate'（概览/快照水合）不递增。
    // 序号表为模块级 backgroundResidencySeq（非响应式，见其定义处注释）。
    applyBackgroundResidency(sessionId: string, residing: boolean, activeTaskIds: string[], backgroundableToolUseIds: string[], source: 'event' | 'hydrate') {
      if (source === 'event') backgroundResidencySeq[sessionId] = (backgroundResidencySeq[sessionId] ?? 0) + 1;
      this.backgroundResidingBySession[sessionId] = residing;
      this.backgroundableToolUseIdsBySession[sessionId] = [...backgroundableToolUseIds];
      this.backgroundResidencyTaskCounts[sessionId] = activeTaskIds.length;
    },
    // R1-P3-01（round-002 修复）：驻留事件序号快照——水合请求点在发起请求前取，透传给
    // applyRunningOverview / applyRuntimeSnapshot 做时序对账（判定「请求在途期间是否有事件先到」）。
    residencySeqSnapshot(): Record<string, number> {
      return { ...backgroundResidencySeq };
    },
    // R1-P1-05（round-001 B4 批）：快照拉取返回 null（主进程既无投影也无附着态——保留期已清
    // 或会话已删）时清理本地过期的投影镜像：待桥接思考胶囊（thinkingBridge）与驻留三态镜像。
    // 三入口（switchSession / ChatPage.onMounted / web-bridge runRealignSequence）共用一个收口，
    // 防主进程权威态已消失而本地残留旧胶囊/驻留（过期镜像复活）。
    // R2-FE-P2-02①（round-002）：镜像对账扩到后台任务卡——主进程权威态已消失时，本地非终态
    //（!status）任务卡必属过期镜像（重连/恢复竞态残留的僵尸「运行中」卡），同步过滤删除；
    // 终态卡（status 在场）不在此清（保留至回合边界既有收口）。过滤后桶空删桶（与 deleteSession
    // 分桶清理语义一致，防空桶常驻）。
    clearProjectionMirrors(sessionId: string, seqSnapshot?: Record<string, number>) {
      if (!sessionId) return;
      this.setThinkingBridge(sessionId, null);
      // B6（IR2-P2-07）+ F-P2-05#3：可选序号守卫——请求在途期间若本会话收到了更新的
      // background_residency_changed 事件（序号已推进），慢回包的 null 快照不得清掉新建立的
      // 驻留态与任务卡（否则新一轮僵尸呼吸灯/任务卡被误清）。无 seqSnapshot（旧客户端/本地
      // 单测/rewind 强制清理）恒清，与修复前语义一致。
      const seqMismatch = seqSnapshot != null
        && (backgroundResidencySeq[sessionId] ?? 0) !== (seqSnapshot[sessionId] ?? 0);
      if (seqMismatch) return;
      this.applyBackgroundResidency(sessionId, false, [], [], 'hydrate');
      const bucket = this.backgroundTasks[sessionId];
      if (!bucket) return;
      for (const [taskId, t] of Object.entries(bucket)) {
        if (!t.status) delete bucket[taskId];
      }
      if (Object.keys(bucket).length === 0) delete this.backgroundTasks[sessionId];
    },
    // P6：待桥接思考摘要写入/清除（use-chat 消费 thinking_bridge_changed 后调用；bridge=null
    // 表示清除——主进程一次性消费/点 ×/删会话广播的权威终态）。单槽覆盖，TC14。
    setThinkingBridge(sessionId: string, bridge: import('../../shared/types/cli').InterruptedThinkingBridgeView | null) {
      if (bridge) this.thinkingBridgeBySession[sessionId] = { ...bridge };
      else delete this.thinkingBridgeBySession[sessionId];
    },
    applyRunningOverview(list: TurnRunningOverviewEntry[], seqSnapshot?: Record<string, number>) {
      // B6（IR2-P2-07 / R9）：记录本概览权威仍后台驻留的会话 id，循环后做差集清口——
      // 断线期间后台任务全部结束、重连概览不再含该会话时，精准清除本地残留驻留态/计数/
      // 非终态卡（保留终态卡），侧栏僵尸呼吸灯立即熄灭。空数组 [] 照常走差集清口（B6-07）。
      const overviewBgSessionIds = new Set<string>();
      for (const entry of list) {
        // R1-F-A4-07（round-002）：已知删除会话的迟到概览一律拒收——deleteSession 清驻留序号
        // 后缺省 0 === 请求前缺键快照 0，旧序号门无法拒收；三类状态写入（驻留三态、前台
        // runningSessions、任务卡对账）全部在入口处被本门挡下。仅拦本会话内存活期内真实
        // 删除过的 id；从未见过的合法桥接会话（缺键）与无快照旧客户端兼容路径照常。
        if (deletedSessionIds[entry.sessionId] === true) continue;
        // A4（2026-12-05 七项修复）：后台驻留合并——带驻留/活跃后台字段的条目先水合后台任务
        // 卡与驻留三态（TaskStopHoldButton/BackgroundTaskBar 数据源），再决定是否置运行态。
        // R1-P3-01（round-002 修复）：带 seqSnapshot 时先做时序对账——请求在途期间若
        // background_residency_changed 事件已先到（会话序号 ≠ 请求前快照），该概览对驻留态已
        // 过期，跳过驻留水合（晚到概览不得把事件结果覆盖回旧值）；运行态置位链照旧不受影响。
        const isBackgroundResiding = entry.backgroundResiding === true
          || (entry.backgroundActiveTaskIds?.length ?? 0) > 0;
        if (isBackgroundResiding) overviewBgSessionIds.add(entry.sessionId);
        if (isBackgroundResiding) {
          // IR1-P2-03（round-001 修复）：seq 失配只跳过「驻留水合」这一步，绝不再 continue 掉
          // 整个条目——否则同一条概览携带的前台 startedAt>0 回合被连带丢弃 markRunning
          //（重连/刷新瞬间前台唤醒回合丢失黄灯、计时器与停止按钮）。无 seqSnapshot（旧客户端）
          // 或序号仍一致时照常水合。
          if (seqSnapshot == null
            || (backgroundResidencySeq[entry.sessionId] ?? 0) === (seqSnapshot[entry.sessionId] ?? 0)) {
            const bgIds = entry.backgroundActiveTaskIds ?? [];
            this.applyBackgroundResidency(entry.sessionId, entry.backgroundResiding === true, bgIds, entry.backgroundableToolUseIds ?? [], 'hydrate');
          }
        }
        if (this.runningSessions.includes(entry.sessionId)) continue;
        // A4：纯后台驻留条目（主进程 getRunningOverview 第三段合并段：startedAt:0/generation:-1
        // 占位）只水合后台态，绝不 markRunning——置位会点亮无收口方的僵尸黄灯（计时从 1970 起）。
        if (isBackgroundResiding && (entry.startedAt <= 0 || entry.generation < 0)) continue;
        // P1-G4：概览捕获早于 turn_ended 到达的对账——同钟域（均主进程 epoch ms）比较，
        // endedAt ≥ entry.startedAt ⇒ 该 entry 描述的回合已结束，不得重新点亮黄灯。
        const endedAt = this.lastTurnEndedServerAt[entry.sessionId];
        if (endedAt != null && endedAt >= entry.startedAt) continue;
        this.markRunning(entry.sessionId, entry.startedAt, entry.serverNow);
      }
      // ── B6（IR2-P2-07）差集清口段 ────────────────────────────────────────────
      // 仅在带 seqSnapshot（网页重连 / 挂载恢复对账路径）时执行：旧客户端/本地单测无参调用
      // 完全不受影响。候选集 = 本地驻留态为真 / 驻留计数 > 0 / 桶内有非终态卡的会话。
      // 三重守卫：① 概览权威仍驻留 → 跳过；② 本会话已真实删除 → 跳过（F-P2-03 / R9，
      // 用模块级 deletedSessionIds 而非 this.*，deleteSession 后不复活）；③ 序号推进
      //（请求在途期间收到新实时事件）→ 跳过（B6-09，慢回包不得抹零新一轮运行态）。
      if (seqSnapshot != null) {
        const localBgCandidates = new Set<string>();
        for (const [sid, residing] of Object.entries(this.backgroundResidingBySession)) {
          if (residing) localBgCandidates.add(sid);
        }
        for (const [sid, cnt] of Object.entries(this.backgroundResidencyTaskCounts)) {
          if (cnt > 0) localBgCandidates.add(sid);
        }
        for (const [sid, bucket] of Object.entries(this.backgroundTasks)) {
          if (Object.values(bucket).some((t) => !t.status)) localBgCandidates.add(sid);
        }
        for (const sid of localBgCandidates) {
          if (overviewBgSessionIds.has(sid)) continue;
          if (deletedSessionIds[sid] === true) continue;
          if ((backgroundResidencySeq[sid] ?? 0) !== (seqSnapshot[sid] ?? 0)) continue;
          this.applyBackgroundResidency(sid, false, [], [], 'hydrate');
          const bucket = this.backgroundTasks[sid];
          if (bucket) {
            for (const [taskId, task] of Object.entries(bucket)) {
              if (!task.status) delete bucket[taskId];
            }
            if (Object.keys(bucket).length === 0) delete this.backgroundTasks[sid];
          }
        }
      }
    },
    // P1-G4（网页运行态同步）：记录主进程 turn_ended 的权威 endedAt（epoch ms，与投影 startedAt
    // 同钟域）。概览可能捕获早于、到达晚于 turn_ended（IPC 往返竞态）——applyRunningOverview 据
    // 此对账跳过已结束回合。数值有限才写；单调取 max（同会话多回合只增不减，新回合
    // startedAt > 旧 endedAt 时对账自然放行）。
    noteTurnEndedServer(sessionId: string, endedAt: number) {
      if (typeof endedAt !== 'number' || !Number.isFinite(endedAt)) return;
      const prev = this.lastTurnEndedServerAt[sessionId];
      this.lastTurnEndedServerAt[sessionId] = Math.max(prev ?? 0, endedAt);
    },
    // F1（2026-11-15 八问题批次）：写入回合终态脚注（per-session 单槽，末事件胜）。
    //  - 无效耗时诚实降级（P2-2 无造数纪律同款）：durationMs 非正数/非有限置 0，渲染层只显
    //    「结束于/已中断/失败」半句，绝不造数补齐耗时；
    //  - running 门防复活：新回合已起步（runningSessions 含该会话）时迟到 turn_ended 不得
    //    复活旧脚注（与 use-chat turn_ended 两分支 :533/:789 幂等收口门同谓词；空闲态正常入账）。
    setTurnFootnote(sessionId: string, note: { outcome: 'success' | 'error' | 'interrupted'; durationMs: number; endedAt: number }): void {
      const dur = Number.isFinite(note.durationMs) && note.durationMs > 0 ? note.durationMs : 0;
      if (this.runningSessions.includes(sessionId)) return;
      this.turnFootnote[sessionId] = { ...note, durationMs: dur };
    },
    // B1：写入最近回合元数据（内存态 + 就地补 sessions/activeSession 对象字段，保持侧栏数据一致）。
    // P2-2 语义收口：只记「完整有效记录」——耗时无效（null/非正/非有限数）一律早退、保持上一条
    // 有效记录，不再出现内存 map 留旧回合、Session 字段/DB 写 (null, T2) 的半写分叉。
    setLastTurnMeta(sessionId: string, meta: { durationMs: number | null; endedAt: number }) {
      if (meta.durationMs == null || meta.durationMs <= 0 || !Number.isFinite(meta.durationMs)) return;
      this.lastTurnMeta[sessionId] = { durationMs: meta.durationMs, endedAt: meta.endedAt };
      const target = this.sessions.find((s) => s.id === sessionId);
      if (target) {
        target.lastTurnDurationMs = meta.durationMs;
        target.lastTurnEndedAt = meta.endedAt;
      }
      if (this.activeSession?.id === sessionId) {
        this.activeSession.lastTurnDurationMs = meta.durationMs;
        this.activeSession.lastTurnEndedAt = meta.endedAt;
      }
    },
    // 根因修复：标记会话成功完成。成功 result 时调用。
    // 与 markStopped 同构清理运行期数据，但额外写入 sessionStatus 'completed'（侧栏绿灯）。
    // 常红防覆盖守卫：已确认 network_interrupted 的会话，迟到/异常排序的 success result
    // 不得把常红覆盖成绿灯，只做幂等清理。
    markCompleted(sessionId: string) {
      this.runningSessions = this.runningSessions.filter((sid) => sid !== sessionId);
      delete this.sessionStreams[sessionId];
      delete this.turnStartedAt[sessionId];
      delete this.stalledInfo[sessionId];
      delete this.apiRetryInfo[sessionId];
      delete this.subAgentStreamingThinking[sessionId];
      delete this.subAgentStreamingText[sessionId];
      if (this.sessionStatus[sessionId] !== 'network_interrupted') {
        this.sessionStatus[sessionId] = 'completed';
      }
    },
    // retry 真正耗尽（network interrupted）：专门处理 retry exhausted 终态。
    // 与 markStopped 同构清理运行期数据，但额外写入 sessionStatus 'network_interrupted'
    //（侧栏红灯常亮）。不清除 apiRetryTerminalFallback——DB 写终态失败时 fallback
    // 卡片仍需可见。下一次 markRunning（新回合/下一项任务）是清除常红回黄灯的唯一入口。
    markNetworkInterrupted(sessionId: string) {
      this.runningSessions = this.runningSessions.filter((sid) => sid !== sessionId);
      delete this.sessionStreams[sessionId];
      delete this.turnStartedAt[sessionId];
      delete this.stalledInfo[sessionId];
      delete this.apiRetryInfo[sessionId];
      delete this.subAgentStreamingThinking[sessionId];
      delete this.subAgentStreamingText[sessionId];
      this.sessionStatus[sessionId] = 'network_interrupted';
    },
    // 根因修复：标记会话执行结束。失败 result / error / aborted 时调用。
    // 只删除运行态数据，不写 completed——错误、用户中断、aborted 不得亮绿灯。
    // 基础状态按规则处理：running 删除回 idle；undefined 保持 idle；
    // completed 保留绿灯；network_interrupted 保留常红——exhausted 后迟到的
    // 失败 result/error/aborted 不得清掉已确认的常红。
    // P2-3（round-002）：options.footnoteOutcome——乐观收口临时脚注的 outcome（缺省
    // 'interrupted' 即 abort/中断兜底/user_stopped 调用面；失败 result/error 调用面显式传
    // 'error'，详见体内注释）。
    // A4（2026-12-05 七项修复）：options.skipTurnFootnote——后台驻留转场收口（主回合 result
    // 到达但仍有活跃后台任务，bgActive 门控改调本方法）传 true：回合实际未终（turn_ended 由
    // 主进程在后台任务全部结算后的最终收口时才发），不得写假 'interrupted'/'error' 临时脚注
    // （ 否则任务条尚在跑的会话气泡被误标「已中断」）。
    markStopped(sessionId: string, options: { preserveApiRetry?: boolean; footnoteOutcome?: 'error' | 'interrupted'; skipTurnFootnote?: boolean } = {}) {
      // P2-3（round-002）：真停止过渡判定（先于 runningSessions 摘除）——仅 running→stopped
      // 的过渡落临时账，幂等重入（迟到 result/aborted 重停）不重写（endedAt 不漂移）。
      const wasRunning = this.runningSessions.includes(sessionId);
      // P2-3（round-002）：临时脚注耗时须先于 turnStartedAt 清除读取（计时协议同 TurnTimer：
      // 本地钟 + serverClockOffset；缺起点/非正数由 setTurnFootnote 诚实降级置 0，无造数）。
      const startedAt = this.turnStartedAt[sessionId];
      const runMs = startedAt != null
        ? Math.round(Date.now() + (this.serverClockOffset[sessionId] ?? 0) - startedAt)
        : 0;
      this.runningSessions = this.runningSessions.filter((sid) => sid !== sessionId);
      // 清理该会话的流式快照（执行结束，快照不再需要）
      delete this.sessionStreams[sessionId];
      // 问题 2：清理本回合开始时间戳（执行结束，计时器随之隐藏）。
      delete this.turnStartedAt[sessionId];
      // 卡死横幅随回合结束消失。
      delete this.stalledInfo[sessionId];
      if (!options.preserveApiRetry) delete this.apiRetryInfo[sessionId];
      // 子 agent 实时思考/正文快照随回合结束清除。
      delete this.subAgentStreamingThinking[sessionId];
      delete this.subAgentStreamingText[sessionId];
      // 错误/中断/aborted：不保留运行态也不亮绿灯 → 回 idle（无状态点）。
      if (this.sessionStatus[sessionId] === 'running') {
        delete this.sessionStatus[sessionId];
      }
      // P2-3（round-002）：乐观收口临时脚注（仅内存不落库——P2-1 中断不落库裁决维持，刷新后
      // 自然消失）。堵 abort 乐观收口（markStopped）到 turn_ended 到达前的秒级窗：该窗内
      // MessageList 无内存脚注会命中 DB 回落分支，把上一成功回合的「本次回复 X · 结束于 Y」
      // 挂在刚中断回合内容下。临时账先落地显「已中断/失败」半句，权威 turn_ended 到达时经
      // setTurnFootnote 以权威值覆盖。仅在真停止过渡（wasRunning）时记账。
      // A4：skipTurnFootnote=true（后台驻留转场）直接跳过——回合未终，脚注由最终 turn_ended 记账。
      if (wasRunning && !options.skipTurnFootnote) {
        this.setTurnFootnote(sessionId, {
          outcome: options.footnoteOutcome ?? 'interrupted',
          durationMs: runMs,
          endedAt: Date.now(),
        });
      }
    },
    // 问题 1：向非当前会话的流式快照追加内容（后台执行时累积流式，切回时恢复）。
    appendBackgroundStream(sessionId: string, type: 'content' | 'thinking' | 'tool', text: string) {
      if (!this.sessionStreams[sessionId]) {
        this.sessionStreams[sessionId] = { content: '', thinking: '', tool: '' };
      }
      this.sessionStreams[sessionId][type] += text;
    },
    // 问题 1：清空非当前会话的流式快照（result/error/aborted 时）。
    clearBackgroundStream(sessionId: string) {
      delete this.sessionStreams[sessionId];
    },
    // P7（五项增强 2026-12-01）：session_rewound 广播消费——以主进程权威消息列表替换本地
    //（撤回的旧回合与旧附件零复活，TC21 双端刷新一致）。当前会话走 messages 主槽 +
    // turnStartIndex 重算；非当前会话本地不缓存消息（切换时 getSessionMessages 重拉，天然一致）。
    applyRewoundMessages(sessionId: string, messages: Message[]) {
      if (this.activeSession?.id === sessionId) {
        this.messages = messages;
        this.turnStartIndex = computeTurnStartIndex(messages);
      }
      void sessionId;
    },
    // 卡死检测：主进程 stalled 事件 → 记录；用户「继续等待」/重试/中断 → 清除。
    markStalled(sessionId: string, info: StallInfo) {
      this.stalledInfo[sessionId] = info;
    },
    clearStalled(sessionId: string) {
      delete this.stalledInfo[sessionId];
    },
    // 直接替换为主进程权威状态；不得在 renderer 自行 +1。
    // 每个新 retry episode 的首个 api_retry 都会经过此 action：同时使上一 episode 的
    // 运行期 terminal fallback 失效（recovered 后同一 Query 可开启新 episode，旧 fallback
    // 不得在新 episode 的 persisted 终态落库后重新出现）。删除幂等，连续多次
    // api_retry 通知安全，不影响权威 retry count/limit。
    // v2-F2：terminal 后迟到的 api_retry 直接忽略——基础终态已确认（completed/
    // network_interrupted）或回合已不在运行，写回只会让聊天区重新出现“正在自动重试”
    // 卡片，而 query 已终止。新回合先经过 markRunning（清终态、加回 runningSessions），
    // 合法 retry 不会被挡住；忽略时也不得清 terminal fallback。
    markApiRetrying(sessionId: string, info: Omit<ApiRetryInfo, 'stopping'>) {
      if (this.sessionStatus[sessionId] === 'completed' || this.sessionStatus[sessionId] === 'network_interrupted') {
        return;
      }
      if (!this.runningSessions.includes(sessionId)) return;
      this.apiRetryInfo[sessionId] = { ...info, stopping: false };
      delete this.apiRetryTerminalFallback[sessionId];
    },
    markApiRetryStopping(sessionId: string) {
      const info = this.apiRetryInfo[sessionId];
      if (info) info.stopping = true;
    },
    clearApiRetrying(sessionId: string) {
      delete this.apiRetryInfo[sessionId];
    },
    setApiRetryTerminalFallback(sessionId: string, fallback: ApiRetryTerminalFallback) {
      this.apiRetryTerminalFallback[sessionId] = fallback;
      delete this.apiRetryInfo[sessionId];
    },
    clearApiRetryTerminalFallback(sessionId: string) {
      delete this.apiRetryTerminalFallback[sessionId];
    },
    // Bug2：累加某子 agent 的实时思考（thinking_delta 按 parentToolUseId 路由进来）。
    appendSubAgentThinking(sessionId: string, agentId: string, text: string) {
      if (!this.subAgentStreamingThinking[sessionId]) this.subAgentStreamingThinking[sessionId] = {};
      this.subAgentStreamingThinking[sessionId][agentId] =
        (this.subAgentStreamingThinking[sessionId][agentId] ?? '') + text;
    },
    // Bug2：清除子 agent 实时思考——传 agentId 清单个（其 message 已落库，完整思考接管）；
    // 不传则清该会话全部（回合结束）。
    clearSubAgentThinking(sessionId: string, agentId?: string) {
      if (!this.subAgentStreamingThinking[sessionId]) return;
      if (agentId) delete this.subAgentStreamingThinking[sessionId][agentId];
      else delete this.subAgentStreamingThinking[sessionId];
    },
    // A1（D05-F1）：累加某子 agent 的实时正文（text_delta 按 parentToolUseId 路由进来，与 thinking 同法）。
    appendSubAgentText(sessionId: string, agentId: string, text: string) {
      if (!this.subAgentStreamingText[sessionId]) this.subAgentStreamingText[sessionId] = {};
      this.subAgentStreamingText[sessionId][agentId] =
        (this.subAgentStreamingText[sessionId][agentId] ?? '') + text;
    },
    // A1（D05-F1）：清除子 agent 实时正文——传 agentId 清单个（其 message 已落库，完整正文接管）；
    // 不传则清该会话全部（回合结束）。
    clearSubAgentText(sessionId: string, agentId?: string) {
      if (!this.subAgentStreamingText[sessionId]) return;
      if (agentId) delete this.subAgentStreamingText[sessionId][agentId];
      else delete this.subAgentStreamingText[sessionId];
    },
    // 根因修复：ChatPage 重挂载（路由跳转回来）时重拉 messages + 同步状态。
    // 不重新注册监听（监听已在 App.vue 全局注册），只刷新当前会话数据。
    async refreshActiveSession() {
      if (!this.activeSession) return;
      if (this.activeSession.transient) return;
      try {
        this.messages = await window.claudeLink.getSessionMessages(this.activeSession.id);
      } catch {
        // session may have no messages yet
      }
    },
    // 会话重命名：写入 session.name。默认名由首句 analyzeTopic 自动生成，此处供用户自定义。
    async renameActiveSession(name: string) {
      if (!this.activeSession) return;
      const trimmed = name.trim();
      if (!trimmed) return;
      if (this.activeSession.transient) {
        this.activeSession.name = trimmed;
        return;
      }
      try {
        const updated = await window.claudeLink.updateSession(this.activeSession.id, { name: trimmed });
        if (updated) {
          this.activeSession = updated;
          this.sessions = this.sessions.map((session) => (session.id === updated.id ? updated : session));
          // hb10-SMG-03/V02：改名同步搜索视图中的同名项。
          this.patchSessionInLists(updated.id, { name: updated.name });
        }
      } catch (error) {
        this.fail(error instanceof Error ? error.message : '重命名失败');
      }
    },
    // P2 会话置顶（点 S4，方案 A）：置顶/取消置顶翻转入口。乐观 patch pinnedAt（列表与搜索
    // 视图同步，UI 即时反馈）→ IPC setSessionPinned → 成功后 loadSessions() 整表重拉（排序
    // 权威在 listSessions SQL ORDER BY，置顶分组/组内浮顶随传入序自然生效；loadSessions 契约
    // 不动 activeSession，当前会话不被切走）。失败回滚 patch 并 console.error（置顶失败不值得
    // 打断用户的 error toast，静默可重试）。模式对齐 renameActiveSession。
    async togglePin(sessionId: string) {
      const target = this.sessions.find((s) => s.id === sessionId);
      // 暂态会话不可置顶（未落库）：UI v-if 守卫之外再守一道（防御直调）。
      if (!target || target.transient) return;
      const wasPinned = target.pinnedAt != null;
      const prevPinnedAt = target.pinnedAt;
      this.patchSessionInLists(sessionId, { pinnedAt: wasPinned ? null : Date.now() });
      try {
        const updated = await window.claudeLink.setSessionPinned(sessionId, !wasPinned);
        // await 往返期间仍在本会话时同步活动会话对象（保持 pinnedAt 与 DB 一致；列表权威序由下方重拉给全）。
        if (updated && this.activeSession?.id === sessionId) {
          this.activeSession = updated;
        }
        await this.loadSessions();
      } catch (error) {
        this.patchSessionInLists(sessionId, { pinnedAt: prevPinnedAt });
        console.error('[session-store] togglePin failed', error);
      }
    },
    /** P1-3：按共享口径重算回合边界（队列回合的 user_message_created 分支在消息入列后调用）。 */
    recomputeTurnStartIndex() {
      this.turnStartIndex = computeTurnStartIndex(this.messages);
    },
    addMessage(message: Message) {
      // P1-4 归属守卫（单点）：非活动会话的消息一律拒绝——后台队列回合的 user message
      // 经 task-store 直连本方法，无守卫时串入当前会话（幽灵气泡），isNew+user 数=1 判定
      // 还会用外来内容触发 analyzeTopic 改错标题。活动会话写入谓词恒真不受影响；
      // activeSession 为 null（未选中任何会话）时拒绝一切远端消息；暂态会话期间 activeSession 为
      // 暂态对象，远端消息因 sessionId 与暂态 id 不匹配同样被拒。切回原会话由 DB 重载补齐。
      if (message.sessionId !== this.activeSession?.id) return;
      // Task 7B：按 id upsert——task 执行/waiting 续接经 queue event 回传同一 id 的 user message 时，
      // 替换而非追加，避免重复气泡（retry/重放也复用同一稳定 id）。
      const existingIdx = this.messages.findIndex((m) => m.id === message.id);
      const isNew = existingIdx < 0;
      if (isNew) {
        this.messages.push(message);
      } else {
        this.messages.splice(existingIdx, 1, message);
      }

      // P1-3：回合边界随消息入列重算（队列回合的 turnStartIndex 唯一更新点由 task-store 调用）。
      this.turnStartIndex = computeTurnStartIndex(this.messages);

      // Trigger topic analysis for first user message if session name is auto-generated
      // hb10-SMG-06：触发逻辑抽为 action（switchSession 物化回补共用同一实现）。
      if (isNew) this.maybeAnalyzeTopicForFirstUserMessage(message);
    },
    /** P4（hb10-SMG-06 基础上放宽，计划 2026-10-24-web-sync §3.2.1-9）：首轮自动命名触发——
     *  门槛从「恰 1 条 user + isAutoSessionName(name)」改为「名源可升级（slot/first_input）+
     *  消息为 user + 归属 active」——首轮 LLM 失败后第 2/3 轮仍在槽位即可重试（「恰 1 条」原是
     *  首轮代理判据，槽位未消失即仍需命名）；喂给 analyzeTopic 的文本恒为**第一条 user 消息**
     *  （message 参数仅作触发信号保留）。触发先经 setFallbackSessionName 落首输入兜底名
     *  （≤1s 内标题即脱离「会话 N」，LLM 成功后升级覆盖；兜底/LLM 双失败 DB 仍留槽位）。
     *  正常路径由 addMessage（isNew）调用；物化 await 期间切走的会话由 switchSession
     *  加载消息后回补（该窗口乐观消息未入列，原实现会漏触发导致永远保持自动名）。 */
    maybeAnalyzeTopicForFirstUserMessage(message: Message | null) {
      if (
        !message ||
        message.role !== 'user' ||
        message.sessionId !== this.activeSession?.id ||
        // 名源可升级门槛：nameSource 缺省的历史对象按名称形态派生兜底（isUpgradableSession，
        // 自然名一律让位——与 DB 存量行派生同判据，见 shared/auto-session-name）。
        !isUpgradableSession(this.activeSession)
      ) {
        return;
      }
      const sessionId = this.activeSession.id;
      const firstUser = this.messages.find((m) => m.role === 'user');
      const textContent = firstUser?.content.trim() ?? '';
      const firstName = message.attachments?.[0]?.filename?.trim();
      if (textContent) {
        // 先落兜底名（fire-and-forget，失败静默不阻塞 LLM 链；upgradable 才写，custom/generated no-op）。
        // 可选调用（?.）：生产桌面/网页桥恒有该方法；测试 stub/降级宿主缺方法时 no-op 不抛
        //（Promise.resolve 兜住 undefined 的 .catch）。
        void Promise.resolve(window.claudeLink.setFallbackSessionName?.(sessionId, textContent)).catch(() => {});
        // 有文字：LLM 概括主题（仅传正文文字，不传附件 bytes/路径）。
        window.claudeLink.analyzeTopic(sessionId, textContent).then((topic) => {
          if (topic) {
            // Only update if still on the same session
            // F4：发送瞬间到主题返回之间用户可能已手动重命名——迟到的主题不覆盖
            // （与主进程 topic-analyzer 写前重查同门槛）。P4：判据升级为名源可升级
            // （slot/first_input 才覆盖；custom/generated 一律让位）。
            if (this.activeSession?.id === sessionId && isUpgradableSession(this.activeSession)) {
              this.activeSession.name = topic;
              this.activeSession.nameSource = 'generated';
            }
            // hb13-v B10.1（session-mgmt F4）：列表 patch 同门槛——主进程写前门拒绝（用户已改名）
            // 时返回的 topic 不得写进列表名（旧实现无条件 patch，侧栏与 DB/activeSession 分叉）。
            const listItem = this.sessions.find((s) => s.id === sessionId);
            if (listItem && isUpgradableSession(listItem)) {
              this.patchSessionInLists(sessionId, { name: topic });
            }
          }
        }).catch(() => {
          // Silently ignore topic analysis failures (fallback is applied by main process)
        });
      } else if (firstName) {
        // 附件-only：文件名即标题素材，直接截断使用，不喂 LLM——
        // 孤立文件名会被 LLM 误判为「没有对话内容」而回复客套话，反而劣化标题。
        const topic = firstName.replace(/\s+/g, ' ').slice(0, 15);
        // H3：DB 写前同门槛——当前名已非「会话 N」自动形态（用户已手动命名）则跳过
        // DB 写，不让附件名覆盖手动名。与上方触发门槛构成双保险，防未来重构在本分支
        // 插入 await 后打开竞态窗口（触发门槛判定的是分支入口瞬间）。
        if (!isAutoSessionName(this.activeSession?.name)) return;
        window.claudeLink.updateSession(sessionId, { name: topic }).then((updated) => {
          // F4：附件名命名同样加门槛——覆盖视图前重查当前名仍是自动形态。
          if (updated && this.activeSession?.id === sessionId && isAutoSessionName(this.activeSession.name)) {
            this.activeSession.name = updated.name;
          }
          this.patchSessionInLists(sessionId, { name: updated?.name ?? topic });
        }).catch(() => {
          // ignore
        });
      }
    },
    appendStream(text: string) {
      this.streamingContent += text;
    },
    clearStream() {
      this.streamingContent = '';
    },
    appendThinking(text: string) {
      this.streamingThinking += text;
    },
    clearThinking() {
      this.streamingThinking = '';
    },
    appendToolStream(text: string) {
      this.streamingTool += text;
    },
    clearToolStream() {
      this.streamingTool = '';
    },
    // C：工具运行进度（tool_progress）。
    setToolProgress(toolUseId: string, seconds: number) {
      this.toolProgress[toolUseId] = seconds;
    },
    clearToolProgress(toolUseId: string) {
      delete this.toolProgress[toolUseId];
    },
    // C：后台任务（task_*）——P5（2026-10-22）按会话维度两层索引（外层 sessionId → 内层
    // taskId，对齐 subAgentStreamingThinking 形态）。所有写入必须带会话 id：前台路径传
    // activeSession.id，后台路径传事件 payload.sessionId（修 A/B 会话任务卡串扰 + 跨会话误清）。
    upsertBackgroundTask(sessionId: string, task: BackgroundTask) {
      this.backgroundTasks[sessionId] ??= {};
      this.backgroundTasks[sessionId][task.taskId] = task;
    },
    removeBackgroundTask(sessionId: string, taskId: string) {
      delete this.backgroundTasks[sessionId]?.[taskId];
    },
    // B1（2026-12-10 后台子任务交互重构，F-P1-06）：嵌套 L2 子 Agent 终态写入（侧通道专用）。
    // 只写 subagentChildTaskOutcomes（绝不写 backgroundTasks——顶层零污染）；按 toolUseId 键，
    // 同 toolUseId 后到者胜（最后终态）。
    setSubagentChildTaskOutcome(sessionId: string, toolUseId: string, outcome: BackgroundTaskOutcome) {
      if (!sessionId || !toolUseId) return;
      this.subagentChildTaskOutcomes[sessionId] ??= {};
      this.subagentChildTaskOutcomes[sessionId][toolUseId] = outcome;
    },
    // D 点：回合边界清卡（新用户消息成功发出处调用）——只清【本会话】上一回合【终态】卡
    // （completed/failed/stopped）；运行中卡保留跨回合（新回合的 progress 继续被消费）；
    // 其他会话的桶一律不动（P5：1973d30「运行中卡跨回合保留」语义保留、作用域收窄到本会话）。
    clearBackgroundTasks(sessionId: string) {
      const bucket = this.backgroundTasks[sessionId];
      if (!bucket) return;
      const next: Record<string, BackgroundTask> = {};
      for (const [id, t] of Object.entries(bucket)) {
        if (t.status !== 'completed' && t.status !== 'failed' && t.status !== 'stopped') next[id] = t;
      }
      // F6（round-002 review）：过滤后桶空则删键不留空壳对象（卫生；缺桶早退路径不变）。
      if (Object.keys(next).length === 0) delete this.backgroundTasks[sessionId];
      else this.backgroundTasks[sessionId] = next;
    },
    // B5（2026-12-10，边界 3A）：回合边界「归档」替代删除——将本会话全部终态卡（completed/failed/
    // stopped）置 archived=true 并返回本次新归档的 taskId[]（供发送失败回滚反归档）。与
    // clearBackgroundTasks 的区别：后者物理删除终态卡（旧契约保留不动），本方法保留卡片、仅打归档
    // 标记（供「历史任务（N）」折叠抽屉展示）。运行中卡（!status）零触碰（跨回合保留在当前区）。
    archiveTerminalBackgroundTasks(sessionId: string): string[] {
      const bucket = this.backgroundTasks[sessionId];
      if (!bucket) return [];
      const newlyArchived: string[] = [];
      for (const [id, task] of Object.entries(bucket)) {
        if (task.status && task.archived !== true) {
          task.archived = true;
          newlyArchived.push(id);
        }
      }
      return newlyArchived;
    },
    // B5（2026-12-10）：发送失败回滚反归档——将本次新归档的终态卡恢复回当前区（archived=false）。
    // 只复位传入的 taskId（绝不动更早轮次已在历史抽屉中的任务）；缺桶/缺卡静默 no-op。
    unarchiveBackgroundTasks(sessionId: string, taskIds: string[]) {
      if (!taskIds.length) return;
      const bucket = this.backgroundTasks[sessionId];
      if (!bucket) return;
      for (const id of taskIds) {
        const task = bucket[id];
        if (task && task.archived === true) {
          task.archived = false;
        }
      }
    },
    // A4（2026-12-05 七项修复，A4-18）：撤回广播（session_rewound）后的整桶清理——旧回合被
    // 彻底撤回时其残留后台任务卡（含运行中假计时器）与驻留三态一并清零。与 clearBackgroundTasks
    // 的区别：后者只清终态卡（新回合边界保运行卡跨回合），本方法**整桶清空**（撤回语义下旧回合
    // 的运行卡也是僵尸）。仅定点本会话桶（多会话隔离），其他会话零触碰；随驻留三态镜像一并清。
    clearAllBackgroundTasks(sessionId: string) {
      if (!sessionId) return;
      delete this.backgroundTasks[sessionId];
      // B1：嵌套 L2 终态侧通道随整桶清理一并收口（撤回语义下旧回合的 L2 终态同样作废）。
      delete this.subagentChildTaskOutcomes[sessionId];
      // IR1-P3-04（round-001 修复）：撤回是真实状态跃迁而非水合——必须走 'event' 递增序号，
      // 否则撤回前抓到旧序号的请求（概览/快照）迟到回写可把会话翻回 backgroundResiding:true。
      this.applyBackgroundResidency(sessionId, false, [], [], 'event');
    },
    // C：实时压缩态。
    setCompacting(v: boolean) {
      this.compacting = v;
    },
    // 批次 B：思考 token 实时估算（瞬态）。null=清零（回合结束/切会话）。
    setThinkingTokens(v: number | null) {
      this.thinkingTokens = v;
    },
    // 切换右侧活动栏筛选（含 'all' 总览）。
    setRightTab(tab: 'all' | 'plan' | 'queue' | 'subagent' | 'background' | 'changes') {
      this.rightTab = tab;
    },
    // 折叠/展开活动总览主体（保留 rail 图标轨）。D1：翻转先行+写回 localStorage（try/catch 静默）。
    toggleOverviewCollapsed() {
      this.overviewCollapsed = !this.overviewCollapsed;
      try { localStorage.setItem(LS_COLLAPSE.overview, this.overviewCollapsed ? '1' : '0'); } catch { /* 静默 */ }
    },
    // 折叠/展开左侧栏（UI13-P4）：同步布尔翻转，无异步中间态（连点最终态=最后一次点击）。
    // D1：翻转后写回 localStorage（try/catch 静默，无异步中间态不变）。
    toggleSidebarCollapsed() {
      this.sidebarCollapsed = !this.sidebarCollapsed;
      try { localStorage.setItem(LS_COLLAPSE.sidebar, this.sidebarCollapsed ? '1' : '0'); } catch { /* 静默 */ }
    },
    // 主流程子 Agent 锚点点击：切到子Agent Tab 并标记要定位的 parentAgentId。
    // A4（2026-12-05）：右侧总览折叠时自动展开（BackgroundTaskBar/工具行点名定位的前置——
    // 折叠态下定位无目标卡可滚，先 toggleOverviewCollapsed 展开再高亮）。
    focusSubAgent(parentAgentId: string) {
      if (this.overviewCollapsed) this.toggleOverviewCollapsed();
      this.rightTab = 'subagent';
      this.focusedSubAgentId = parentAgentId;
    },
    clearFocusedSubAgent() {
      this.focusedSubAgentId = null;
    },
    // A4（2026-12-05）：后台任务条胶囊点击（非子 Agent 类任务）→ 切「后台任务」Tab 并标记
    // 定位 taskId（TaskQueuePanel watch bg-task-${taskId} 滚动高亮）；折叠总览自动展开。
    focusBackgroundTask(taskId: string) {
      if (this.overviewCollapsed) this.toggleOverviewCollapsed();
      this.rightTab = 'background';
      this.focusedBackgroundTaskId = taskId;
    },
    clearFocusedBackgroundTask() {
      this.focusedBackgroundTaskId = null;
    },
    finalizeStream() {
      if (this.streamingContent) {
        this.streamingContent = '';
      }
    },
  },
});
