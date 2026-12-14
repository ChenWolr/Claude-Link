// use-chat.ts
// CLI 流事件处理：把主进程 sdk-backend 经 CHAT_EVENT 转发的 stream-json 事件分流到 session-store。
//
// stream_event: thinking_delta → appendThinking（主流程思考）；带 parentToolUseId 的子 Agent
//   思考走 appendSubAgentThinking（Bug2 分流）；text_delta → appendStream（正文），带
//   parentToolUseId 的子 Agent 正文走 appendSubAgentText（A1/D05-F1 分流，主气泡不再被子 Agent
//   正文污染）；input_json_delta → appendToolStream（工具入参流式预览，带 parentToolUseId 的
//   子 Agent 增量丢弃——完整 tool_use 随 message 落库进「子Agent」Tab）；signature_delta 忽略；
//   message: 逐 part 落库（text / thinking / redacted_thinking / tool_use /
//   server_tool_use / tool_result（含 web_search/web_fetch/code_execution 结果族）/ mcp_*）；主流程 text/thinking 落库即清对应流式累加器，
//   tool_use 落库后清 streamingTool；
// result: 补 result 文本（防丢）+ 挂费用/耗时。
// 这里是"Claude 思考/输入/输出原封不动接收展示"的核心实现（之前 thinking_delta 被完全丢弃）。

import { computed, ref, watch } from 'vue';
import { useSessionStore } from '../stores/session-store';
import { useClaudePlanStore } from '../stores/claude-plan-store';
import { useChatDraftStore } from '../stores/chat-draft-store';
import { useComposerEditStore } from '../stores/composer-edit-store';
import { useTranslationStore } from '../stores/translation-store';
import { useInteractionStore } from '../stores/interaction-store';
import type { ChatEventPayload } from '../../shared/types/ipc';
import type { CliApiRetryTerminalFallbackEvent, CliEvent, CliMessageContentPart, CliResultEvent, CliSystemInitEvent, CliSystemInfoEvent, CliPermissionEvent, CliStalledEvent } from '../../shared/types/cli';
import { processKindFromPart, extractSubAgentTitle } from '../../shared/process-kind';
import { isDisplayableSystemInfo } from '../../shared/system-info';
import { isApiErrorAssistantText } from '../../shared/api-error-text';
import { isReasoningReplayApiError } from '../../shared/upstream-errors';
import { computeTurnStartIndex } from '../../shared/turn-boundary';
import { isErrorCliResult, isSuccessfulCliResult, isAbortedCliResult } from '../../shared/session-completion';
import type { Message } from '../../shared/types/session';
import type { ChatSendPayload } from '../../shared/types/attachment';

// 根因修复：全局单例。useChat 只初始化一次（在 App.vue），监听生命周期与 app 等长。
// ChatPage 卸载/重挂载不影响监听——sending 从 store getter 派生；error 为本单例闭包 ref
//（与 app 等长，同样不随 ChatPage 卸载丢失；勿与 session-store 的会话 CRUD error 混淆）。
// sendMessage/abort 可在任意组件调（通过 useChat() 复用单例）。
let chatSingleton: ReturnType<typeof createChat> | null = null;

// F5：命令回合结果去重。本回合（最新用户消息之后）已展示相同内容的 local_command_output 系统消息时
// 返回 true——result.result 正文是同一命令输出的重复，ensureResultMessage 据此跳过补落 assistant。
// 纯函数（不依赖闭包），可单测：local-only / result-only / 两者相同 / 两者不同 四种情况。
export function hasLocalCommandOutputMessage(messages: Message[], resultText: string): boolean {
  const needle = resultText.trim();
  if (!needle) return false;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    // R2-F-P3-4（round-002 F2）：user:steer 是中途引导不是回合边界（D-08 同口径，与本文件
    // :1134/:1219/:1261 三处一致）——扫描穿越 steer 继续向前，同回合 slash 命令输出仍锚定本回合。
    if (m.role === 'user' && m.processKind !== 'user:steer') return false; // 只查本回合（最新真实用户消息之后）
    if (
      m.role === 'system' &&
      m.processKind === 'system:local_command_output' &&
      m.content?.trim() === needle
    ) {
      return true;
    }
  }
  return false;
}

// C：主进程 stalled 看门狗事件 → store.markStalled（记录卡死信息，供 StalledBanner 显形）。
// 纯函数（不依赖闭包），可单测。
export function applyStalledEvent(store: ReturnType<typeof useSessionStore>, sessionId: string, event: CliStalledEvent): void {
  store.markStalled(sessionId, {
    sinceMs: event.sinceMs,
    gapMs: event.gapMs,
    lastKind: event.lastKind,
    pendingAgentId: event.pendingAgentId,
    zone: event.zone,
    stallCount: event.stallCount,
  });
}

export function applyApiRetryEvent(
  store: ReturnType<typeof useSessionStore>,
  sessionId: string,
  event: CliSystemInfoEvent,
): void {
  if (event.subtype !== 'api_retry' || event.retryCount === undefined || event.retryLimit === undefined) return;
  store.markApiRetrying(sessionId, {
    retryCount: event.retryCount,
    retryLimit: event.retryLimit,
    nextRetryAt: event.nextRetryAt,
    retryDelayMs: event.retryDelayMs,
    errorStatus: event.errorStatus,
    error: event.error,
  });
}

export function applyPersistedMessageEvent(
  store: ReturnType<typeof useSessionStore>,
  sessionId: string,
  message: Message,
): void {
  const processKind = message.processKind;
  const isApiRetryTerminal =
    processKind === 'system:api_retry_recovered' ||
    processKind === 'system:api_retry_stopped' ||
    processKind === 'system:api_retry_exhausted';
  if (isApiRetryTerminal) store.clearApiRetrying(sessionId);
  if (store.activeSession?.id === sessionId) store.addMessage(message);
  // 按 retry 终态明确分流（recovered 不结束回合，基础状态仍为 running）：
  //  - recovered：清 retry 后继续 running → 侧栏回黄灯闪烁；
  //  - user_stopped：markStopped → 回 idle，不常红、不发送网络中断通知；
  //  - exhausted：markNetworkInterrupted → 红灯常亮。
  if (processKind === 'system:api_retry_recovered') return;
  if (processKind === 'system:api_retry_exhausted') {
    store.markNetworkInterrupted(sessionId);
    return;
  }
  if (processKind === 'system:api_retry_stopped') {
    store.markStopped(sessionId);
  }
}

export function applyApiRetryTerminalFallbackEvent(
  store: ReturnType<typeof useSessionStore>,
  sessionId: string,
  event: CliApiRetryTerminalFallbackEvent,
): void {
  store.setApiRetryTerminalFallback(sessionId, {
    kind: event.kind,
    summary: event.summary,
    details: event.details,
  });
  // DB 写终态消息失败时与正常 persisted_message 路径完全同义：
  //  - recovered：保持 running，回黄闪；
  //  - user_stopped：markStopped，回 idle；
  //  - exhausted：markNetworkInterrupted，常红。
  if (event.kind === 'exhausted') {
    store.markNetworkInterrupted(sessionId);
  } else if (event.kind === 'user_stopped') {
    store.markStopped(sessionId);
  }
}

// C：把进度类事件（tool_progress / compacting / compact_result / task_*）映射到 store。纯函数（不依赖闭包），可单测。
// P5（2026-10-22）：backgroundTasks 按会话分桶——所有 task_* 分支的卡片读写都作用在 sessionId
// 入参对应的会话桶上：后台路径传事件 payload.sessionId，前台路径传当前 activeSession.id。
// D 点语义：skip_transcript 内务任务完全滤除；started 建卡（重复 started 不重置计时/历史）；
// progress 仅消费有卡且未终态的任务（push progressHistory cap 50）；notification 终态卡保留
// （不再 4s 自动删除，保留下回合边界 clearBackgroundTasks）。
// 后台任务终态判定（completed/failed/stopped）。模块级纯函数：applyProgressEvent 各分支
// 与回合边界清卡/失败恢复（F7）共用，保证「终态」口径单源。
function isTerminalTaskStatus(s?: string): boolean {
  return s === 'completed' || s === 'failed' || s === 'stopped';
}

export function applyProgressEvent(store: ReturnType<typeof useSessionStore>, event: CliEvent, sessionId: string): void {
  if (event.type === 'tool_progress') {
    if (event.toolUseId) store.setToolProgress(event.toolUseId, event.elapsedSeconds);
    return;
  }
  if (event.type === 'system') {
    if (event.subtype === 'compacting') {
      store.setCompacting(true);
      return;
    }
    // Bug4：压缩结束（compact_result，compactResult=success/failed）→ 复位压缩指示；
    // 之前 setCompacting(true) 后从无 reset。同时避免它落库成「系统提示」。
    if (event.subtype === 'compact_result') {
      store.setCompacting(false);
      return;
    }
    // requesting（SDK 发起 API 请求）：纯瞬态心跳式信号，无需展示也无需状态，落到此 no-op。
    if (
      event.subtype === 'task_started' ||
      event.subtype === 'task_progress' ||
      event.subtype === 'task_notification'
    ) {
      // 内务任务（skip_transcript=true）完全不出现在面板：started 不建卡、notification 不落终态卡
      // （progress 本就要求有卡才消费）。严格等于 true——缺字段/undefined 一律视作普通任务。
      if (event.skipTranscript === true) return;
      const existing = store.backgroundTasks[sessionId]?.[event.taskId];
      if (event.subtype === 'task_started') {
        // F5：终态守卫——迟到的重复/乱序 started 不得把已终态卡复活为永久运行中
        // （started 分支的 upsert 不带 status，覆盖会丢终态字段；与 progress 分支守卫对称）。
        if (existing && isTerminalTaskStatus(existing.status)) return;
        // B1（IR2-P1-04）：description 先 trim 判空——空串/纯空白绝不覆写已有非空主标题；
        // 重复 started 携带非空新标题时照常更新（保 tdd-progress-verify:196 既有语义）。
        const startedDesc = event.description?.trim();
        // 幂等建卡：startedAt/progressHistory 取旧值兜底（重复 started 不重置计时）。
        store.upsertBackgroundTask(sessionId, {
          taskId: event.taskId,
          toolUseId: event.toolUseId ?? existing?.toolUseId,
          description: startedDesc || existing?.description,
          taskType: event.taskType ?? existing?.taskType,
          usage: event.usage ?? existing?.usage,
          lastToolName: existing?.lastToolName,
          summary: existing?.summary,
          subagentType: event.subagentType ?? existing?.subagentType,
          prompt: event.prompt ?? existing?.prompt,
          progressDescription: existing?.progressDescription,
          startedAt: existing?.startedAt ?? Date.now(),
          progressHistory: existing?.progressHistory ?? [],
        });
        return;
      }
      if (event.subtype === 'task_progress') {
        // 无卡（未 started/被滤/已清）或已终态（notification 先到的迟到 progress）→ 忽略。
        if (!existing || isTerminalTaskStatus(existing.status)) return;
        const history = [
          ...(existing.progressHistory ?? []),
          {
            at: Date.now(),
            lastToolName: event.lastToolName,
            totalTokens: event.usage?.totalTokens,
            toolUses: event.usage?.toolUses,
            durationMs: event.usage?.durationMs,
          },
        ];
        // cap 50：超出丢最旧。
        if (history.length > 50) history.splice(0, history.length - 50);
        // B1（IR2-P1-04）：进度文案仅补缺主标题、绝不覆写已有非空 description；步骤文案存
        // progressDescription（独立展示面）。
        const stepDesc = event.description?.trim();
        store.upsertBackgroundTask(sessionId, {
          ...existing,
          usage: event.usage ?? existing.usage,
          lastToolName: event.lastToolName ?? existing.lastToolName,
          subagentType: event.subagentType ?? existing.subagentType,
          description: existing.description?.trim() ? existing.description : (stepDesc || existing.description),
          progressDescription: stepDesc || existing.progressDescription,
          progressHistory: history,
        });
        return;
      }
      // task_notification：upsert 终态卡并保留（删除原 4s setTimeout 移除逻辑——
      // 终态卡保留到下一次新用户消息发出，由回合边界 clearBackgroundTasks 收口）。
      // F6：终态到达时刻快照 finishedAt（重复 notification 保留首个），供时长兜底。
      // B1（IR2-P1-04）：description 仅补缺、绝不以空串或缺失覆写已有非空主标题。
      const finalDesc = event.description?.trim();
      store.upsertBackgroundTask(sessionId, {
        ...existing,
        taskId: event.taskId,
        toolUseId: event.toolUseId ?? existing?.toolUseId,
        description: existing?.description?.trim() ? existing.description : (finalDesc || existing?.description),
        taskType: event.taskType ?? existing?.taskType,
        status: event.status,
        usage: event.usage ?? existing?.usage,
        summary: event.summary ?? existing?.summary,
        outputFile: event.outputFile ?? existing?.outputFile,
        finishedAt: existing?.finishedAt ?? Date.now(),
      });
      return;
    }
  }
}

function createChat() {
  const store = useSessionStore();
  const planStore = useClaudePlanStore();
  // P5 渲染层（2026-11-19 UI 五点批次）：流式→落库翻译迁移的唯一触发点（result/aborted 边沿）。
  const translationStore = useTranslationStore();
  // sending 改为从 store getter 派生（computed），不再用 local ref。
  // 这样 ChatPage 卸载/重挂载时，sending 始终从 store.runningSessions 反映，不会丢失。
  const sending = computed(() => store.sending);
  const error = ref<string | null>(null);
  // 每会话【失败】的 user 消息（id+正文）：error 置位瞬间抓"会话最后一条 user 消息"= 刚跑失败的提问。
  // 重新编辑发送据此克隆附件 + 回填文字到主草稿。覆盖主发送 / 队列任务 / waiting 续接三条路径
  //（队列任务执行也产生 user 消息，故失败时能正确命中，不会误用陈旧的"上次主发送"）。
  // 仅前台会话（handleCliEvent 路径）捕获；后台会话失败走 handleBackgroundEvent，不记录 lastFailed。
  const lastFailedBySession = ref<Record<string, { id: string; content: string }>>({});

  let cleanup: (() => void) | null = null;
  // try-finally 兜底：按 sessionId 记录“中断强制复位”定时器（替代原单例 timer）。
  // 与单例的本质区别：
  //  1) per-session：每个会话独立兜底，切会话不会丢掉别的会话的 finally。
  //  2) 不被切会话清掉：watch(activeSession) 不再触碰它——修复“中断后切走→兜底丢失→永久 sending”。
  //  3) 幂等：finally 内先查 runningSessions，已停则 no-op，多路径清理也安全。
  // 语义：try = 等 SDK 发回 result/error/aborted（到达即 clearAbortTimer = finally 提前满足）；
  //      finally = 超时强制 markStopped（无论 SDK 中断信号是否真生效、结束事件是否回来、是否切会话）。
  const abortTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const ABORT_FINALLY_MS = 1200;
  function clearAbortTimer(sessionId: string): void {
    const t = abortTimers.get(sessionId);
    if (t) {
      clearTimeout(t);
      abortTimers.delete(sessionId);
    }
  }
  function clearAllAbortTimers(): void {
    for (const t of abortTimers.values()) clearTimeout(t);
    abortTimers.clear();
  }
  // finally 兜底：到点必然把该会话复位为已停止。
  // 当前会话额外清全局流式 + finalize 保留已生成内容；后台会话的 per-session 快照由 markStopped 自带清理。
  // v2-F3：绑定回合 generation——捕获发起中断那一代的 turnGeneration；若 timer 触发时该会话
  // 已开启新回合（markRunning 已递增 generation），说明是旧中断的迟到 finally，no-op，
  // 绝不误停随后启动的新回合。
  function ensureAbortFinally(sid: string): void {
    if (abortTimers.has(sid)) return; // 已在兜底窗口内，不重复
    const generation = store.turnGeneration[sid] ?? 0;
    const timer = setTimeout(() => {
      abortTimers.delete(sid);
      // 幂等守卫：正常路径已清过 runningSessions，这里 no-op。
      if (!store.runningSessions.includes(sid)) return;
      // v2-F3 generation 守卫：新回合已开始（generation 变化），旧 finally 不得误停。
      if ((store.turnGeneration[sid] ?? 0) !== generation) return;
      const isCurrent = !!store.activeSession && store.activeSession.id === sid;
      if (isCurrent) {
        // R1-P1-11：中断兜底路径同样 skipThinking（半截思考唯一信任主进程 persisted_message 回落）。
        finalizeAssistantStream({ skipThinking: true });
        store.clearStream();
        store.clearThinking();
        store.clearToolStream();
        store.setThinkingTokens(null);
        resetTurnCache();
      }
      store.markStopped(sid);
    }, ABORT_FINALLY_MS);
    abortTimers.set(sid, timer);
  }

  // 本回合缓存（力度②：message 事件为唯一真相）：
  //  - turnHad* 标志：标记「主流程（parentAgentId === null）」是否已通过 message 事件落过
  //    text/thinking/tool_use。必须只反映主流程：finalize 的流式兜底是为补主流程丢失的内容，
  //    若被子 Agent 的 part 置位，会错误抑制主流程兜底（内容丢失）。
  //    finalize 仅在「主流程没有 message 事件、只有流式」的边缘情况（中断/异常端点）兜底落库，
  //    避免与已落内容重复。模型无关：流式端点与不发 delta 的端点都不丢过程。
  let turnHadToolUse = false;
  let turnHadText = false;
  let turnHadThinking = false;
  function resetTurnCache(): void {
    turnHadToolUse = false;
    turnHadText = false;
    turnHadThinking = false;
  }

  // 统一构造并落库一条消息（带过程分类四字段）。渲染层 addMessage 纯内存，
  // 与主进程 createMessage 落库各走一路；两者用同一 processKindFromPart 保证分类一致。
  function persistMessage(partial: {
    content: string;
    role: Message['role'];
    eventType: string;
    processKind?: string | null;
    parentAgentId?: string | null;
    toolUseId?: string | null;
    title?: string | null;
    isError?: boolean;
    // 上游错误结构化分类键（assistant API Error 命中 isReasoningReplayApiError 时 'reasoning_replay'）。
    apiErrorKind?: string | null;
    // Task 6：乐观 user 消息的 id 用 clientMessageId（与主进程 DB 消息同一 ID，避免双气泡）；
    // attachments 用草稿摘要让乐观消息立即渲染附件卡片，不必等 DB 回读。
    id?: string;
    attachments?: Message['attachments'];
  }): void {
    if (!store.activeSession) return;
    store.addMessage({
      id: partial.id ?? crypto.randomUUID(),
      sessionId: store.activeSession.id,
      role: partial.role,
      content: partial.content,
      rawEvent: null,
      eventType: partial.eventType,
      costUsd: null,
      durationMs: null,
      endedAt: null,
      parentTaskId: null,
      processKind: partial.processKind ?? null,
      parentAgentId: partial.parentAgentId ?? null,
      toolUseId: partial.toolUseId ?? null,
      title: partial.title ?? null,
      isError: partial.isError === true,
      apiErrorKind: partial.apiErrorKind ?? null,
      createdAt: new Date().toISOString(),
      attachments: partial.attachments,
    });
  }

  // 根因修复：watcher 不再绑定到 ChatPage 生命周期（单例在 App.vue 初始化）。
  // 切换会话时同步 error + resetTurnCache，sending 由 store getter 自动反映。
  watch(
    () => store.activeSession?.id,
    (newId) => {
      // 故意不清 abortTimers：中断兜底按 sessionId 绑定，切会话不得丢弃别的会话的 finally
      //（否则中断后切走 → 兜底丢失 → 该会话永久 sending）。仅同步当前视图的 error/回合缓存。
      void newId;
      error.value = null;
      resetTurnCache();
    },
  );

  // hb10-SMG-V03/ENG-09：删除会话联动清 lastFailedBySession——闭包状态无法被 store 的
  // deleteSession 直接清理（导入方向 store←chat 会成环），watch sessions 列表做差集：
  // 会话从列表消失（删除）后其 lastFailed 记录一并清掉，删除后「重新编辑发送」不再复活死会话。
  watch(
    () => store.sessions.map((s) => s.id).join(','),
    () => {
      const alive = new Set(store.sessions.map((s) => s.id));
      for (const sid of Object.keys(lastFailedBySession.value)) {
        if (!alive.has(sid)) delete lastFailedBySession.value[sid];
      }
    },
  );

  // 根因修复：全局监听，在 App.vue onMounted 调一次。生命周期与 app 等长。
  function startListening(): void {
    window.claudeLink.removeChatListener();
    cleanup?.();
    cleanup = window.claudeLink.onChatEvent(handleEvent);
  }

  function stopListening(): void {
    cleanup?.();
    cleanup = null;
    window.claudeLink.removeChatListener();
    clearAllAbortTimers();
  }

  function isStallRecoveryEvent(event: CliEvent): boolean {
    if (event.type === 'stream_event' || event.type === 'message' || event.type === 'tool_progress') return true;
    // hb12-ENG-04：api_retry 是失败信号（对齐主进程 stall-watchdog 口径），不作恢复信号——
    // 否则 stalled 横幅被重试事件清掉，与「实际仍在失败重试」矛盾。
    if (event.type === 'system') return event.subtype !== 'init' && event.subtype !== 'api_retry';
    return false;
  }
  function clearStalledForSession(sessionId: string, event: CliEvent): void {
    if (isStallRecoveryEvent(event)) store.clearStalled(sessionId);
  }

  // hb10-ENG-04：watchdog 优雅窗误报横幅回收——watchdog 硬杀的 error 事件先到并置横幅，
  // 若 ≤6s 内成功 result 到达（回合实际已完成，仅卡死检测误判），横幅属误报，清除不残留。
  const WATCHDOG_ERROR_GRACE_MS = 6000;
  let watchdogErrorAt = 0;
  function isWatchdogErrorText(t: string | null): boolean {
    return !!t && (t.includes('判定模型服务卡死') || t.includes('判定卡死'));
  }

  // 问题 1：不再丢弃非当前会话的事件——非当前会话的事件分流到 handleBackgroundEvent
  // 逐类处理，逐类口径以其上方注释为准（此处不重复列举，避免双份口径漂移）。
  function handleEvent(payload: ChatEventPayload): void {
    // hb12-SHL-03：通知点击导航事件——切换选中会话（store 层自愈：会话不存在时 switch no-op）。
    if ((payload.event as { type: string }).type === 'navigate') {
      const target = store.sessions.find((s) => s.id === payload.sessionId);
      if (target) void store.switchSession(target);
      return;
    }
    if (payload.event.type === 'persisted_message' || payload.event.type === 'api_retry_terminal') {
      const isCurrent = !!store.activeSession && payload.sessionId === store.activeSession.id;
      const isExhausted = payload.event.type === 'persisted_message'
        ? payload.event.message.processKind === 'system:api_retry_exhausted'
        : payload.event.kind === 'exhausted';
      if (isCurrent && isExhausted) {
        finalizeAssistantStream();
        store.clearStream();
        store.clearThinking();
        store.clearToolStream();
        store.setThinkingTokens(null);
        clearAbortTimer(payload.sessionId);
        resetTurnCache();
      }
      // R2-FE-P2-03①（round-002 跨端围观优雅中断）：对端中断半截思考权威落库（主进程
      // captureInterruptedThinkingIfAny → persisted_message(processKind:'thinking:interrupted')）
      // 到达即同步——置 turnHadThinking（finalize 思考兜底永不触发）+ 清本地流式思考累加器；
      // 本端后续 result/turn_ended 收尾即使不带 skipThinking 也无本地思考可兜底（双保险根治
      // 跨端双思考气泡：一条本地伪造块 + 一条主进程权威「（已中断）」块）。
      if (
        isCurrent &&
        payload.event.type === 'persisted_message' &&
        payload.event.message.processKind === 'thinking:interrupted'
      ) {
        turnHadThinking = true;
        store.clearThinking();
      }
      if (payload.event.type === 'persisted_message') {
        applyPersistedMessageEvent(store, payload.sessionId, payload.event.message);
        // B5（2026-12-10，F-P2-04 双端与队列派发归档对称）：对端/队列自动派发的新用户消息同样在回合
        // 边界归档上一回合终态后台任务卡（幂等：archiveTerminalBackgroundTasks 只归档未归档的终态卡）。
        // 绝不挂在 turn_started 上——防自动唤醒（system:task_notification 唤醒轮）把当前轮任务误归档。
        const pm = payload.event.message;
        if (pm.role === 'user' && pm.processKind !== 'user:steer') {
          store.archiveTerminalBackgroundTasks(payload.sessionId);
        }
      } else {
        applyApiRetryTerminalFallbackEvent(store, payload.sessionId, payload.event);
      }
      return;
    }
    const isCurrent = !!store.activeSession && payload.sessionId === store.activeSession.id;
    clearStalledForSession(payload.sessionId, payload.event);
    // P5（五项增强 2026-12-01）：后台驻留态事件——主进程权威，前台/后台会话统一在此消费
    //（分流前，TC16 双端一致；store.applyBackgroundResidency 幂等覆盖）。
    if (payload.event.type === 'background_residency_changed') {
      const residencyEvent = payload.event as Extract<CliEvent, { type: 'background_residency_changed' }>;
      // R1-P3-01（round-002 修复）：事件路径标 source='event'（递增会话驻留序号，供
      // applyRunningOverview/applyRuntimeSnapshot 时序对账；hydrate 路径不递增）。
      store.applyBackgroundResidency(payload.sessionId, residencyEvent.residing === true, residencyEvent.activeTaskIds ?? [], residencyEvent.backgroundableToolUseIds ?? [], 'event');
      return;
    }
    if (payload.event.type === 'thinking_bridge_changed') {
      // P6（五项增强 2026-12-01）：待桥接思考摘要——前后台分流前统一消费（后台会话胶囊同样
      // 同步；主进程权威，bridge=null 表示清除）。连续打断覆盖为单条最新（store 单槽，TC14）。
      const bridgeEvent = payload.event as Extract<CliEvent, { type: 'thinking_bridge_changed' }>;
      store.setThinkingBridge(payload.sessionId, bridgeEvent.bridge ?? null);
      return;
    }
    if (payload.event.type === 'session_rewound') {
      // P7（五项增强 2026-12-01）：编辑重发彻底撤回广播——双端同步清洗本地旧回合（TC21：
      // 刷新零已撤回消息复活）。清流式累加器（旧回合在途流式块不得串入新回合）→ 异步重拉
      // getSessionMessages 替换本地消息列表 → turn-diff 摘要失效重拉（旧回合卡片随撤回消失）。
      const sid = payload.sessionId;
      // 清流式累加器（当前会话前台流 + 后台会话快照两路；仅当前会话有前台累加器可清）。
      if (store.activeSession?.id === sid) {
        store.clearStream();
        store.clearThinking();
        store.clearToolStream();
        store.setThinkingTokens(null);
      }
      store.clearBackgroundStream(sid);
      // A4（2026-12-05 七项修复，A4-18）：撤回广播清残留——旧回合被彻底撤回时其残留后台任务
      // 卡（含运行中假计时器）与驻留三态一并清零（右栏「后台任务」卡 + 输入框上方任务条同步
      // 消失；投影镜像 clearProjectionMirrors 内含 thinkingBridge/驻留清理，双端一致）。
      store.clearProjectionMirrors(sid);
      store.clearAllBackgroundTasks(sid);
      // 异步重拉消息列表（本端发起端由 editLastUserMessage 返回后刷新双保险；其他端由此广播驱动）。
      void (async () => {
        try {
          const messages = await window.claudeLink.getSessionMessages(sid);
          store.applyRewoundMessages(sid, messages);
        } catch { /* 会话可能已被删除——忽略 */ }
        // turn-diff 摘要失效 + 强制重拉（旧回合轮末文件改动卡片随撤回消失）。turn-diff-store
        // 的 invalidateSummaries 未从 store 实例导出（turn-diff-store 本波零改动面），此处按
        // 同构语义内联失效（删 summariesBySession[sid] 键）后 force 重拉整表覆盖回填。
        try {
          const { useTurnDiffStore } = await import('../stores/turn-diff-store');
          const turnDiffStore = useTurnDiffStore();
          const invalidateSummaries = (id: string): void => {
            if (!(id in turnDiffStore.summariesBySession)) return;
            const next = { ...turnDiffStore.summariesBySession };
            delete next[id];
            turnDiffStore.summariesBySession = next;
          };
          invalidateSummaries(sid);
          void turnDiffStore.loadSummaries(sid, true);
        } catch { /* turn-diff store 未就绪时静默 */ }
      })();
      return;
    }
    if (!isCurrent) {
      // hb12-SMG-05 + A3（D01-F2/D12-F4）守卫收窄：已删除会话的后台事件直接丢弃（防幽灵 map
      // 复活）。「不在列表」拆两态判定——本运行期已见（knownSessionIds 命中）→ 已删除，丢弃；
      // 从未见过 → 运行期由主进程新建的会话（桥接首联//new），登记后放行进后台处理，列表由
      // BRIDGE_SESSIONS_UPSERTED 信号触发的去抖刷新补齐（后续事件按已入列路径处理）。
      if (!store.sessions.some((s) => s.id === payload.sessionId)) {
        if (store.knownSessionIds[payload.sessionId]) return;
        store.knownSessionIds[payload.sessionId] = true;
      }
      handleBackgroundEvent(payload);
      return;
    }
    handleCliEvent(payload.event);
  }

  // 问题 1：处理后台（非当前）会话的事件。处理流式快照、stalled、claude_plan、
  // result/error/aborted 收尾，以及 system 的 api_retry（计数）与 task_*（任务卡片，
  // hb10-ENG-10 收窄）；message 及落库型 system 子类型（informational/compact_boundary/plugin_install/
  // interaction_response/init_write_skipped/auto_retry/permission_*）主进程已落库，切回时重载，这里跳过；
  // compacting/compact_result/requesting/thinking_tokens 等瞬态（不落库）同样跳过，切回后由后续事件自然恢复；
  // tool_progress 瞬态进度（不落库）后台期间一并丢弃，切回后由后续事件自然恢复。
  function handleBackgroundEvent(payload: ChatEventPayload): void {
    const sid = payload.sessionId;
    const event = payload.event;
    switch (event.type) {
      case 'stream_event': {
        const delta = event.event?.delta;
        if (!delta) break;
        // A1（D05-F1）：带 parentToolUseId 的子 agent 增量不进后台快照——切回时快照原样灌回
        // 主流程流式累加器，混入即污染主气泡；后台期间子 agent live 快照无消费方，直接丢弃，
        // 切回后由前台分流与落库消息接管。
        if (event.parentToolUseId) break;
        if (delta.type === 'thinking_delta' && delta.thinking) {
          store.appendBackgroundStream(sid, 'thinking', delta.thinking);
        } else if (delta.type === 'input_json_delta' && delta.partial_json) {
          store.appendBackgroundStream(sid, 'tool', delta.partial_json);
        } else if (delta.text) {
          store.appendBackgroundStream(sid, 'content', delta.text);
        }
        break;
      }
      case 'stalled': {
        // 后台会话卡死也要记录；用户切回该会话时 StalledBanner 可立即显形。
        applyStalledEvent(store, sid, event);
        break;
      }
      case 'system': {
        // Bug4/Bug5：api_retry 不再落库，后台会话也要计数，切回时 ApiRetryBanner 能显示。
        // 其余 system 子类型（落库型/瞬态）均跳过——逐类口径以函数头块注释为准（避免双份口径漂移）。
        if (event.subtype === 'api_retry') {
          applyApiRetryEvent(store, sid, event);
          break;
        }
        // hb10-ENG-10（收窄）：后台任务卡片与前台同形 upsert（task_started/progress/notification）——
        // 后台会话的任务卡片在切回前即写入【本会话桶】，切回该会话即可见（P5 2026-10-22：
        // 按会话分桶后不再「所有会话可见」——那正是串扰缺陷本体）；compacting/requesting 等瞬态仍跳过。
        if (
          event.subtype === 'task_started' ||
          event.subtype === 'task_progress' ||
          event.subtype === 'task_notification'
        ) {
          applyProgressEvent(store, event, sid);
          break;
        }
        break;
      }
      case 'claude_plan': {
        // 后台会话的计划更新仍写入对应 session，切回时可见最新状态。
        planStore.applyPlanState(sid, event.state);
        break;
      }
      case 'subagent_child_task_outcome': {
        // B1（F-P1-06）：后台会话的嵌套 L2 终态同样入桶（切回该会话时右侧 L1 过程组即时收敛）。
        store.setSubagentChildTaskOutcome(sid, event.toolUseId, {
          taskId: event.taskId,
          status: event.status,
          title: event.title,
          ...(event.summary !== undefined ? { summary: event.summary } : {}),
          durationMs: event.durationMs,
          ...(event.startedAt !== undefined ? { startedAt: event.startedAt } : {}),
        });
        break;
      }
      case 'turn_started': {
        // SA-3（turn-projection）：回合起点权威伴生信号（对端/桌面/web 全通；后台会话同样置位
        // ——黄灯/侧栏计时点亮，runningSessions 是 sending getter 的派生源）。markRunning 承担
        // 清终态/清 toolProgress（仅活动会话，既有守卫）/递增 generation 副作用；传入服务器
        // startedAt 无条件覆盖（幂等，不触碰流式累加器）+ serverNow 刷新该会话时钟偏移。
        store.markRunning(sid, event.startedAt, event.serverNow);
        break;
      }
      case 'turn_ended': {
        // P1-G4（网页运行态同步）：进 case 先记主进程权威 endedAt（对账账本，见 session-store
        // applyRunningOverview 的概览 skip 条件）——被下方守卫忽略的迟到 turn_ended 也要入账，
        // 概览迟到时才能正确对账。
        store.noteTurnEndedServer(sid, event.endedAt);
        // F1（2026-11-15 八问题批次）：终态脚注记账——无条件区（running 守卫之前，与上方
        // noteTurnEndedServer 同门同位），迟到终态同样入账；running 门防复活由 setTurnFootnote
        // 内部承担（新回合已起步时不复活旧脚注）。
        // IR1-P3-03（round-001 修复）：bgActive 判定提到此处——后台驻留期与 skipTurnFootnote
        // 同语义，提前跳过写入，杜绝「驻留中先写假终态脚注、后 markStopped 跳过」的语义分裂。
        // R1-BE-04：直接消费 CliTurnEndedEvent 的类型化标志（主进程纯 pending 窗随伴生信号带出）。
        const bgActive = event.backgroundResiding === true || store.hasBackgroundRunningFor(sid);
        // R1-F-A4-05（round-002）：skipTurnFootnote 语义仅存在于后台成功转场（回合未终，脚注
        // 由最终 turn_ended 权威记账）。error/interrupted 回合已终结，权威 outcome/durationMs
        // 必须照常入账——不得被 `!bgActive` 一刀切挡掉（否则误标「已中断」且耗时停在临时值）。
        const skipFootnote = bgActive && event.outcome === 'success';
        if (!skipFootnote) store.setTurnFootnote(sid, { outcome: event.outcome, durationMs: event.durationMs, endedAt: event.endedAt });
        // SA-3：迟到终态幂等收口。常规时序终态事件先到（主进程 forwardEvent 先推 result/
        // error/aborted、后发 turn_ended 伴生信号），此时 running 已被既有分支摘除 → 直接忽略
        //（迟到终态幂等，不依赖 turn_started 前置）；终态事件丢失（web 断线等）时 running 仍在，
        // 按 outcome 照既有后台 result/error 分支形态收口。
        if (!store.runningSessions.includes(sid)) break;
        clearAbortTimer(sid);
        // A4（2026-12-05 七项修复）：后台活跃门控——主回合 result/turn_ended 到达但仍有活跃
        // 后台任务（驻留中）时，回合实际未终（后续唤醒收口），不提前 markCompleted 亮绿灯、
        // 也不写假终态脚注（skipTurnFootnote——脚注由最终 turn_ended 权威记账）。
        if (event.outcome === 'success') {
          // 载荷自带主进程权威 durationMs/endedAt——先写 meta 再 markCompleted（后者 delete
          // turnStartedAt，晚读恒为 null；顺序硬要求与上方后台 result 分支同源）。P2-2 无效耗时
          //（null/非正/非有限）由 setLastTurnMeta 早退兜住。
          store.setLastTurnMeta(sid, { durationMs: event.durationMs, endedAt: event.endedAt });
          window.claudeLink.recordTurnMeta(sid, {
            messageId: null,
            costUsd: null,
            durationMs: event.durationMs,
            endedAt: event.endedAt,
          }).catch(() => {});
          if (bgActive) store.markStopped(sid, { skipTurnFootnote: true });
          else store.markCompleted(sid);
        } else {
          // R1-F-A4-05：失败兜底显式传权威 outcome（error/interrupted 按事件），不再走
          // 缺省 interrupted——终态事件丢失路径不误标；随后权威 setTurnFootnote 覆盖。
          store.markStopped(sid, { footnoteOutcome: event.outcome === 'error' ? 'error' : 'interrupted' });
        }
        // P2-3（round-002 修复）：running 拒收后的收口段兜底记账——终态事件丢失（web 断线等）
        // 时本分支在 running 态进入，上方无条件区 setTurnFootnote 被 running 门拒绝；此处收口
        //（markCompleted/markStopped）已摘除 running，补一次记账（同 event 权威数据）使脚注
        // 落地。常规时序路径在上方守卫已 break，不走此处（不重复记账）。
        // IR1-P3-03：bgActive 已在 case 开头计算，后台驻留期同步跳过兜底脚注写入。
        // R1-F-A4-05：失败终态不走 skip（权威 outcome/durationMs 必须落地）。
        if (!skipFootnote) store.setTurnFootnote(sid, { outcome: event.outcome, durationMs: event.durationMs, endedAt: event.endedAt });
        break;
      }
      case 'result': {
        // hb10-TM-07（收窄）：已删除的会话直接丢弃内存写（防幽灵 map 复活）。
        if (!store.sessions.some((s) => s.id === sid)) break;
        // 后台会话成功完成：清中断兜底 + 标记完成（侧栏绿灯）。失败 result 走 markStopped。
        clearAbortTimer(sid);
        // B1：后台会话回合也要记耗时（切回/重启后 TurnTimer 完成态可显示）。
        // 后台分支不遍历 messages 挂气泡脚注（与现状一致），只写会话级 meta；
        // messageId 传 null。P5：客户端计时优先、端点值兜底（对齐前台同口径）。
        // 顺序硬要求：meta 计算（含 turnStartedAt 捕获）必须先于 markCompleted——
        // markCompleted 会 delete turnStartedAt[sid]，晚读恒为 null（耗时丢失）。
        const startedAt = store.turnStartedAt[sid] ?? null;
        // P5：客户端计时优先（对齐前台同口径与 turn_ended 权威口径——发送起点→result 时刻的全程
        // 耗时）；端点回报 duration_ms（模型侧耗时）降为客户端起点缺失时的兜底。
        const dur = startedAt != null
          ? (Date.now() + (store.serverClockOffset[sid] ?? 0)) - startedAt
          : (typeof event.duration_ms === 'number' && event.duration_ms > 0 ? event.duration_ms : null);
        const endedAt = Date.now();
        // A4：后台活跃门控（驻留中不提前收口亮绿灯/写假脚注，见 turn_ended 分支同款注释）。
        const bgActive = ((event as { backgroundResiding?: boolean }).backgroundResiding === true) || store.hasBackgroundRunningFor(sid);
        if (isSuccessfulCliResult(event)) {
          // hb10-TM-01（渲染层守卫）：turnStartedAt 已清（=已结算/已被新回合覆盖）时跳过 meta 写。
          if (startedAt != null) {
            store.setLastTurnMeta(sid, { durationMs: dur, endedAt });
            // fire-and-forget：失败不阻塞回合收口（与前台同语义）。
            window.claudeLink.recordTurnMeta(sid, {
              messageId: null,
              costUsd: typeof event.total_cost_usd === 'number' && event.total_cost_usd > 0 ? event.total_cost_usd : null,
              durationMs: dur,
              endedAt,
            }).catch(() => {});
          }
          if (bgActive) store.markStopped(sid, { skipTurnFootnote: true });
          else store.markCompleted(sid);
        } else {
          // P2-3（round-002）：error 调用面显式 outcome（临时脚注显「失败」）。
          // A4 裁决 R3：error_during_execution（用户中断的第三态 result）显「已中断」绝不误闪「失败」。
          store.markStopped(sid, { footnoteOutcome: isAbortedCliResult(event) ? 'interrupted' : 'error' });
        }
        break;
      }
      case 'error':
      case 'aborted': {
        // 后台会话错误/中断结束：清该会话中断兜底 + 标记停止 + 清理快照（不亮绿灯）。
        clearAbortTimer(sid);
        // P2-3（round-002）：临时脚注 outcome 按事件类型分流（error 显「失败」/aborted 显「已中断」）。
        store.markStopped(sid, { footnoteOutcome: event.type === 'error' ? 'error' : 'interrupted' });
        break;
      }
      // message: 主进程已落库，切回时 getSessionMessages 重载；init 遗留形态主进程不落库（无发射点），一并跳过
    }
  }

  function handleCliEvent(event: CliEvent): void {
    switch (event.type) {
      case 'stream_event': {
        const delta = event.event?.delta;
        if (!delta) break;
        if (delta.type === 'thinking_delta' && delta.thinking) {
          // Bug2：带 parentToolUseId 的是子 agent 思考，路由到对应「子Agent」Tab 实时快照；
          // 主流程思考仍进全局 streamingThinking。
          if (event.parentToolUseId && store.activeSession) {
            store.appendSubAgentThinking(store.activeSession.id, event.parentToolUseId, delta.thinking);
          } else {
            store.appendThinking(delta.thinking);
          }
        } else if (delta.type === 'signature_delta') {
          // 思考签名不展示
        } else if (delta.type === 'input_json_delta') {
          // A1（D05-F1）：带 parentToolUseId 的是子 agent 工具入参增量，不进主流程 streamingTool
          //（此前会污染主气泡的「调用工具中」阶段徽章与入参预览）。完整 tool_use 随该子 agent 的
          // message 事件落库进「子Agent」Tab，实时入参预览无消费方，这里直接丢弃。
          if (!event.parentToolUseId && delta.partial_json) {
            // 工具调用参数流式成型（partial_json 逐片），给用户"正在调用工具"的实时反馈。
            store.appendToolStream(delta.partial_json);
          }
        } else if (delta.text) {
          // A1（D05-F1）：带 parentToolUseId 的是子 agent 正文增量，与 thinking 同法路由到
          // 「子Agent」Tab 实时快照（message 落库后按 agentId 精确清）；主流程正文仍进全局
          // streamingContent——阶段徽章与 finalize 兜底只反映主流程，不再被子 agent 内容污染。
          if (event.parentToolUseId && store.activeSession) {
            store.appendSubAgentText(store.activeSession.id, event.parentToolUseId, delta.text);
          } else {
            store.appendStream(delta.text);
          }
        }
        break;
      }
      case 'message': {
        // 力度②：`message` 事件是唯一真相——全量落库 text/thinking/tool_use/tool_result/
        // redacted_thinking，保留多段正文原位（边说边做边说各自独立气泡穿插过程组）。
        // streaming 仅作实时预览，不参与持久化。模型无关：不发 delta 的端点也靠 message
        // 事件完整落库。与流式块的重复由 MessageList 的 turn-boundary 去重处理（发送中且
        // 对应流式非空时隐藏本回合已落库 text/thinking，回合结束流式清空后接管显示）。
        const role = event.role;
        const agentId = event.parentToolUseId ?? null;
        handleMessagePartsFull(event.content ?? [], role, agentId);
        // Bug2/A1：子 agent 的完整 message 已落库（含思考/正文），清掉它的实时思考与实时正文
        // 快照，避免与落库重复。
        if (agentId && store.activeSession) {
          store.clearSubAgentThinking(store.activeSession.id, agentId);
          store.clearSubAgentText(store.activeSession.id, agentId);
        }
        break;
      }
      case 'result': {
        // M1：错误回合（is_error 且非中断）不当作正常回答静默展示，把错误文本以 error 提示。
        // error_during_execution 是"用户 SIGINT 中断"的正常收尾，不报错；
        // 缺失 subtype 的错误 result 由 isErrorCliResult 统一判失败（F1：旧 isErrResult
        // 对 subtype===undefined 误判非错误，导致错误文本被当正常回答展示）。
        const isErrResult = isErrorCliResult(event);

        // 回合结束：先把流式累积的 thinking / content 转为持久化消息，
        // 再清掉流式状态，让 MessageList 从流式块切回持久化消息显示。
        // R2-FE-P2-03②（round-002 跨端围观优雅中断）：error_during_execution（用户中断的
        // result 收尾，isAbortedCliResult 第三态单源判定）同样 skipThinking——半截思考由主进程
        // 权威落库经 persisted_message(thinking:interrupted) 回落，本地不再兜底伪造思考块；
        // 成功/错误 result 不受影响（思考兜底照常，正常终态落思考块零变化）。
        finalizeAssistantStream(isAbortedCliResult(event) ? { skipThinking: true } : undefined);
        store.clearStream();
        store.clearThinking();
        store.clearToolStream();
        store.setThinkingTokens(null);

        // 错误回合（非中断）的 result 文本是失败原因：只走 error 横幅，不当 assistant 正文
        // 落库（否则与横幅重复展示 + 把错误文案当成回答污染历史）。主进程 persistCliEvent
        // 的 result 分支用同一 isErrResult 判断同步跳过，DB 与内存保持一致。
        if (!isErrResult) ensureResultMessage(event);
        // P5：流式→落库翻译迁移（正文 + 思考；fire-and-forget 异常静默）。
        finalizeTurnTranslations();
        attachResultMetadata(event);
        // hb10-ENG-04：成功 result 到达且横幅为 watchdog 误报（≤6s 优雅窗）→ 清除。
        if (isSuccessfulCliResult(event) && isWatchdogErrorText(error.value) && Date.now() - watchdogErrorAt <= WATCHDOG_ERROR_GRACE_MS) {
          error.value = null;
        }
        if (isErrResult) {
          error.value = resultErrorText(event);
          captureFailedMessage();
        }
        // 根因修复：markStopped/markCompleted 移除 runningSessions，sending getter 自动变 false。
        // 成功 result → markCompleted（侧栏绿灯）；失败/中断 result → markStopped（不亮灯）。
        // A4：后台活跃门控（驻留中不提前收口——见 turn_ended 分支同款注释）。
        if (store.activeSession) {
          clearAbortTimer(store.activeSession.id);
          const bgActive = ((event as { backgroundResiding?: boolean }).backgroundResiding === true) || store.hasBackgroundRunningFor(store.activeSession.id);
          if (isSuccessfulCliResult(event)) {
            if (bgActive) store.markStopped(store.activeSession.id, { skipTurnFootnote: true });
            else store.markCompleted(store.activeSession.id);
          } else {
            // P2-3（round-002）：error 调用面显式 outcome——临时脚注显「失败」而非默认「已中断」。
            // A4 裁决 R3：error_during_execution（用户中断第三态 result）显「已中断」。
            store.markStopped(store.activeSession.id, { footnoteOutcome: isAbortedCliResult(event) ? 'interrupted' : 'error' });
          }
        }
        // P2（effort 可见性）：回合结束拉取「上回合实际生效思考强度」合并进会话（fire-and-forget）。
        void store.refreshActiveSessionEffort();
        resetTurnCache();
        break;
      }
      case 'error': {
        finalizeAssistantStream();
        store.clearStream();
        store.clearThinking();
        store.clearToolStream();
        store.setThinkingTokens(null);
        error.value = event.message;
        // hb10-ENG-04：记录 watchdog 类文案置位时刻（供优雅窗误报回收判定）。
        if (isWatchdogErrorText(event.message)) watchdogErrorAt = Date.now();
        captureFailedMessage();
        if (store.activeSession) {
          clearAbortTimer(store.activeSession.id);
          // P2-3（round-002）：error 调用面显式 outcome（临时脚注显「失败」）。
          store.markStopped(store.activeSession.id, { footnoteOutcome: 'error' });
        }
        resetTurnCache();
        break;
      }
      case 'aborted': {
        // 中断/异常结束：保留已生成的流式内容为持久化消息，再复位
        // R1-P1-11（round-001 B4 批）：skipThinking——半截思考由主进程权威落库（thinking:interrupted）
        // 唯一回落，本地不再插 processKind:'thinking' 伪造块（双份重复思考块根治）。
        finalizeAssistantStream({ skipThinking: true });
        store.clearStream();
        store.clearThinking();
        store.clearToolStream();
        store.setThinkingTokens(null);
        // P5（01 §5.7「原文流中途 abort」行）：中断回合同样迁移翻译——已流出部分迁移翻译完成
        //（截断内容落库后，译文块迁到截断的落库消息上）。
        finalizeTurnTranslations();
        if (store.activeSession) {
          clearAbortTimer(store.activeSession.id);
          store.markStopped(store.activeSession.id);
        }
        resetTurnCache();
        break;
      }
      case 'tool_progress': {
        // C：工具运行进度 → store 瞬态状态（ToolCallBlock 显示实时耗时）。tool_progress 不涉
        // backgroundTasks（setToolProgress 仍为全局 toolUseId map），会话 id 传活动会话即可（可空串）。
        applyProgressEvent(store, event, store.activeSession?.id ?? '');
        break;
      }
      case 'system': {
        // Bug4/Bug5：api_retry 走瞬态重试指示器（不落库、不进聊天流），用本回合累计计数原地递增。
        if (event.subtype === 'api_retry') {
          if (store.activeSession) applyApiRetryEvent(store, store.activeSession.id, event);
          break;
        }
        // 批次 B：thinking_tokens——思考 token 实时估算，瞬态写 store（ContextButton 思考中呼吸提示），不落库。
        // 后台会话不走此分支（handleBackgroundEvent 跳过），仅前台实时（review-v2 F8）。
        if (event.subtype === 'thinking_tokens') {
          const t = event as CliSystemInfoEvent;
          if (typeof t.estimatedTokens === 'number') store.setThinkingTokens(t.estimatedTokens);
          break;
        }
        // C：进度类/瞬态 system 子类型（compacting/task_*/requesting/compact_result）→ store 瞬态状态，不落库。
        // Bug4：requesting（SDK 每回合发起 API 请求时发）和 compact_result 原本落到 persistSystemEvent，
        // 这两个 subtype 无专用 defaultText → fallback「系统提示」+ processKind 未过滤 → 每回合冒无意义系统消息。
        if (
          event.subtype === 'compacting' ||
          event.subtype === 'compact_result' ||
          event.subtype === 'requesting' ||
          event.subtype === 'task_started' ||
          event.subtype === 'task_progress' ||
          event.subtype === 'task_notification'
        ) {
          // P5（2026-10-22）：task_* 卡片按会话分桶——前台路径落当前活动会话桶。与 api_retry/
          // stalled/turn_started 同款守卫：无活动会话（如 await 期间切走）时无处归属，跳过。
          if (store.activeSession) applyProgressEvent(store, event, store.activeSession.id);
          break;
        }
        // 其余 system 子类型（informational/compact_boundary/permission_* 等）落库为过程消息。
        persistSystemEvent(event);
        break;
      }
      case 'stalled': {
        // 主进程看门狗判定无响应：记录卡死信息，StalledBanner 显形。
        // 不动 sending（回合仍在「运行」，只是无响应）；markStopped 时横幅自动消失。
        if (store.activeSession) applyStalledEvent(store, store.activeSession.id, event);
        break;
      }
      case 'turn_started': {
        // SA-3（turn-projection）：回合起点权威伴生信号——本端 sendMessage 的乐观置位被同回合
        // 服务器 startedAt 幂等覆盖（校正为权威起点），serverNow 刷新时钟偏移；markRunning 照常
        // 承担清终态/递增 generation 副作用，流式内容不动（同回合重复信号不重置累加器）。
        if (store.activeSession) {
          store.markRunning(store.activeSession.id, event.startedAt, event.serverNow);
        }
        break;
      }
      case 'turn_ended': {
        // SA-3：迟到终态幂等收口。常规时序终态事件（result/error/aborted）先到并已完成收口与
        // meta 记账（主进程先推终态事件、后发 turn_ended 伴生信号）→ running 已摘除，直接忽略，
        // 绝不触碰既有 result 收尾管线（attachResultMetadata 的 turnStartedAt 守卫语义保持）；
        // 终态事件丢失时 running 仍在：照既有 result/aborted 分支形态收口（finalize + 清流式 +
        // meta 先读后清 + 按 outcome mark）。turn_ended 可先于 turn_started 到达（迟到终态），
        // 非 running 忽略即幂等。
        if (!store.activeSession) break;
        const sid = store.activeSession.id;
        // P1-G4（网页运行态同步）：sid 绑定后第一时间记主进程权威 endedAt（对账账本，见
        // session-store applyRunningOverview 的概览 skip 条件）——被下方守卫忽略的迟到
        // turn_ended 也要入账，概览迟到时才能正确对账。
        store.noteTurnEndedServer(sid, event.endedAt);
        // F1（2026-11-15 八问题批次）：终态脚注记账——无条件区（running 守卫之前，与上方
        // noteTurnEndedServer 同门同位），迟到终态同样入账；running 门防复活由 setTurnFootnote
        // 内部承担（新回合已起步时不复活旧脚注）。
        // IR1-P3-03（round-001 修复）：bgActive 提前到 setTurnFootnote 之前——后台驻留期与
        // skipTurnFootnote 同语义，跳过写假终态脚注（判定下移保留给收口 markStopped 复用）。
        // R1-BE-04：直接消费 CliTurnEndedEvent 类型化标志。
        const bgActive = event.backgroundResiding === true || store.hasBackgroundRunningFor(sid);
        // R1-F-A4-05：仅 success 驻留转场跳过；error/interrupted 权威 outcome/durationMs 照常入账。
        const skipFootnote = bgActive && event.outcome === 'success';
        if (!skipFootnote) store.setTurnFootnote(sid, { outcome: event.outcome, durationMs: event.durationMs, endedAt: event.endedAt });
        if (!store.runningSessions.includes(sid)) break;
        clearAbortTimer(sid);
        // R2-FE-P2-03③（round-002 跨端围观优雅中断）：outcome === 'interrupted'（终态事件丢失
        // 时由本分支收口的中断回合）同样 skipThinking——半截思考唯一信任主进程
        // persisted_message(thinking:interrupted) 回落（① 已同步置 turnHadThinking/清累加器，
        // 此处为事件形态第三道防线）；success/其余 outcome 思考兜底照常。
        finalizeAssistantStream(event.outcome === 'interrupted' ? { skipThinking: true } : undefined);
        store.clearStream();
        store.clearThinking();
        store.clearToolStream();
        store.setThinkingTokens(null);
        // A4：后台活跃门控（驻留中不提前收口亮绿灯/写假脚注——见上方 turn_ended 后台分支注释）；
        // IR1-P3-03：bgActive 已在本 case 开头计算，此处直接复用（不再重复声明）。
        if (event.outcome === 'success') {
          // 载荷自带主进程权威 durationMs/endedAt——先写 meta 再 markCompleted（后者 delete
          // turnStartedAt，晚读恒为 null；顺序硬要求与 attachResultMetadata 同源）。
          store.setLastTurnMeta(sid, { durationMs: event.durationMs, endedAt: event.endedAt });
          window.claudeLink.recordTurnMeta(sid, {
            messageId: null,
            costUsd: null,
            durationMs: event.durationMs,
            endedAt: event.endedAt,
          }).catch(() => {});
          if (bgActive) store.markStopped(sid, { skipTurnFootnote: true });
          else store.markCompleted(sid);
        } else {
          // R1-F-A4-05：失败兜底显式传权威 outcome（error/interrupted 按事件），不再走
          // 缺省 interrupted——终态事件丢失路径不误标；随后权威 setTurnFootnote 覆盖。
          store.markStopped(sid, { footnoteOutcome: event.outcome === 'error' ? 'error' : 'interrupted' });
        }
        // P2-3（round-002 修复）：running 拒收后的收口段兜底记账（同后台分支）——终态事件丢失
        // 时上方无条件区 setTurnFootnote 被 running 门拒绝，收口摘除 running 后补同 event 权威
        // 数据入账；常规时序路径在上方守卫已 break，不重复记账。
        // IR1-P3-03：bgActive 已在本 case 开头计算，后台驻留期同步跳过兜底脚注写入。
        // R1-F-A4-05：失败终态不走 skip（权威 outcome/durationMs 必须落地）。
        if (!skipFootnote) store.setTurnFootnote(sid, { outcome: event.outcome, durationMs: event.durationMs, endedAt: event.endedAt });
        // P2（effort 可见性）：与 result 分支同形，回合结束拉取「上回合实际生效思考强度」。
        void store.refreshActiveSessionEffort();
        resetTurnCache();
        break;
      }
      case 'init': {
        break;
      }
      case 'claude_plan': {
        // Claude 计划快照更新（TodoWrite / Task 工具）。只读——不写入 messages 表。
        planStore.applyPlanState(event.sessionId, event.state);
        break;
      }
      case 'persisted_message':
      case 'api_retry_terminal': {
        // handleEvent 已在前后台分流前统一消费；显式保留以明确 CliEvent 联合的处理边界。
        break;
      }
      case 'subagent_child_task_outcome': {
        // B1（2026-12-10 后台子任务交互重构，F-P1-06）：嵌套 L2 子 Agent 终态侧通道——
        // 只写 subagentChildTaskOutcomes（绝不写 backgroundTasks，顶层零污染）。
        if (store.activeSession) {
          store.setSubagentChildTaskOutcome(store.activeSession.id, event.toolUseId, {
            taskId: event.taskId,
            status: event.status,
            title: event.title,
            ...(event.summary !== undefined ? { summary: event.summary } : {}),
            durationMs: event.durationMs,
            ...(event.startedAt !== undefined ? { startedAt: event.startedAt } : {}),
          });
        }
        break;
      }
    }
  }

  // 全量落库一个 message 事件的 content（力度②：唯一真相）。user/assistant 共用。
  // 保留 parts 原始顺序——多段 text 各自独立气泡、穿插在工具/thinking 过程组之间（设计决策 #6）。
  // assistant 的 text/thinking/tool_use 落库时置 turnHad* 标志，供 finalize 兜底去重判断。
  function handleMessagePartsFull(
    parts: CliMessageContentPart[],
    role: 'user' | 'assistant',
    parentAgentId: string | null,
  ): void {
    const isAssistant = role === 'assistant';
    // turnHad* 标志只反映主流程：finalize 的流式兜底是为补主流程内容，子 Agent 的 part 不应
    // 置位（否则会抑制主流程兜底，造成主流程流式正文/思考/工具丢失）。
    const isMainFlow = isAssistant && parentAgentId === null;
    for (const part of parts) {
      if (part.type === 'thinking' && 'thinking' in part) {
        if (isMainFlow) turnHadThinking = true;
        persistMessage({ role: 'assistant', eventType: 'thinking', content: part.thinking, processKind: 'thinking', parentAgentId });
        // P1-5 落库即清（对齐 tool_use 的 clearToolStream 模式，仅主流程——子 Agent 思考走
        // 独立累加器、已在 message 分支统一清）：已落库段不再留在流式预览里，否则多段回合
        // 错位拼接、切走快照携带已落库内容导致切回后 finalize 重复落库（重复气泡）。
        if (isMainFlow) store.clearThinking();
        continue;
      }
      if (part.type === 'redacted_thinking') {
        // redacted_thinking 也是 message 事件落库的思考，必须置位，否则 finalize 会把
        // streamingThinking 再落一条，与 redacted 占位消息重复。
        if (isMainFlow) turnHadThinking = true;
        persistMessage({ role: 'assistant', eventType: 'thinking', content: '（此段思考已被安全策略隐藏）', processKind: 'redacted_thinking', parentAgentId });
        if (isMainFlow) store.clearThinking();
        continue;
      }
      if (part.type === 'text' && 'text' in part) {
        if (isMainFlow) turnHadText = true;
        // API Error 谓词与主进程 cli-shared 落库同源：assistant 命中即标 isError，UI 走错误气泡。
        // reasoning_replay 结构化标记与主进程同谓词同键——错误气泡据此附行动建议。
        const isAssistantApiError = isAssistant && isApiErrorAssistantText(part.text);
        persistMessage({
          role, eventType: 'message', content: part.text, processKind: null, parentAgentId,
          isError: isAssistantApiError,
          apiErrorKind: isAssistant && isReasoningReplayApiError(part.text) ? 'reasoning_replay' : null,
        });
        // P1-5 落库即清（仅主流程）：已落库正文由落库消息接管显示，流式累加器只保留未落库尾巴。
        if (isMainFlow) store.clearStream();
        continue;
      }
      if (part.type === 'tool_use') {
        if (isMainFlow) turnHadToolUse = true;
        persistMessage({
          role: 'assistant',
          eventType: 'tool_use',
          content: JSON.stringify({ name: part.name, input: part.input }, null, 2),
          processKind: processKindFromPart(part),
          parentAgentId,
          // 问题 6：Anthropic ToolUseBlock 主键是 id（非 tool_use_id）；优先取 id，否则 tool_use_id 兜底。
          toolUseId: part.id ?? part.tool_use_id ?? null,
          title: extractSubAgentTitle(part),
        });
        // 工具入参流式预览（streamingTool）到此为止：message 事件带的是完整 tool_use，
        // 已落库为 ProcessGroup（sending 期间不去重，会正常显示）。若不清空 streamingTool，
        // 它会与已落库的工具组同时显示（重复），且多工具回合会把多个工具入参 JSON 串连。
        // 这里清空，让"已落库工具组"接管显示；下一个工具的 input_json_delta 重新从空累积。
        store.clearToolStream();
        continue;
      }
      if (part.type === 'server_tool_use') {
        if (isMainFlow) turnHadToolUse = true;
        persistMessage({
          role: 'assistant',
          eventType: 'tool_use',
          content: JSON.stringify({ name: part.name, input: part.input }, null, 2),
          processKind: processKindFromPart(part),
          parentAgentId,
          // 问题 6：标准 server_tool_use 主键是 id；兼容少数代理端点用 tool_use_id。
          toolUseId: part.id ?? part.tool_use_id ?? null,
        });
        store.clearToolStream();
        continue;
      }
      if (
        part.type === 'tool_result' ||
        part.type === 'web_search_tool_result' ||
        part.type === 'web_fetch_tool_result' ||
        part.type === 'code_execution_tool_result'
      ) {
        const rawContent = (part as { content?: unknown }).content;
        const resultText =
          typeof rawContent === 'string'
            ? rawContent
            : Array.isArray(rawContent)
              ? rawContent
                  .map((item) =>
                    item && typeof item === 'object' && typeof (item as { text?: unknown }).text === 'string'
                      ? (item as { text: string }).text
                      : JSON.stringify(item, null, 2),
                  )
                  .join('\n')
              : JSON.stringify(rawContent ?? '', null, 2);
        const toolUseId = part.tool_use_id ?? null;
        persistMessage({
          role: 'tool',
          eventType: 'tool_result',
          content: resultText,
          processKind: processKindFromPart(part),
          parentAgentId,
          toolUseId,
          isError: part.type === 'tool_result' ? part.is_error === true : false,
        });
        // C：工具结果到达，清除该工具的实时耗时（避免遗留）。
        if (toolUseId) store.clearToolProgress(toolUseId);
      } else if (part.type === 'mcp_tool_use') {
        // L6：MCP 工具调用（与 tool_use 同形）。
        if (isMainFlow) turnHadToolUse = true;
        persistMessage({
          role: 'assistant',
          eventType: 'tool_use',
          content: JSON.stringify({ name: part.name, input: part.input }, null, 2),
          processKind: processKindFromPart(part),
          parentAgentId,
          // 问题 6：与 tool_use 同理，主键取 id（兼容 tool_use_id）。
          toolUseId: part.id ?? part.tool_use_id ?? null,
          title: extractSubAgentTitle(part),
        });
        store.clearToolStream();
      } else if (part.type === 'mcp_tool_result') {
        // L6：MCP 工具结果（与 tool_result 同形，含 is_error）。
        const rawContent = (part as { content?: unknown }).content;
        const resultText =
          typeof rawContent === 'string'
            ? rawContent
            : Array.isArray(rawContent)
              ? rawContent
                  .map((item) =>
                    item && typeof item === 'object' && typeof (item as { text?: unknown }).text === 'string'
                      ? (item as { text: string }).text
                      : JSON.stringify(item, null, 2),
                  )
                  .join('\n')
              : JSON.stringify(rawContent ?? '', null, 2);
        const toolUseId = part.tool_use_id ?? null;
        persistMessage({
          role: 'tool',
          eventType: 'tool_result',
          content: resultText,
          processKind: processKindFromPart(part),
          parentAgentId,
          toolUseId,
          isError: part.is_error === true,
        });
        if (toolUseId) store.clearToolProgress(toolUseId);
      } else {
        // 兜底：未识别的 content block 类型不静默丢弃，记日志便于发现协议新形态。
        console.warn('[handleMessagePartsFull] 未识别的 content block 类型，已跳过：', (part as { type: string }).type);
      }
    }
  }

  function resultErrorText(event: CliResultEvent): string {
    const resultText = event.result?.trim();
    if (resultText) return resultText;
    if (event.errors && event.errors.length > 0) return event.errors.join('\n');
    const parts: string[] = [];
    if (event.terminalReason) parts.push(`终止原因：${event.terminalReason}`);
    if (event.apiErrorStatus != null) parts.push(`API 状态：HTTP ${event.apiErrorStatus}`);
    else if (event.apiErrorStatus === null) parts.push('API 状态：连接错误或无状态码');
    if (event.stopReason) parts.push(`停止原因：${event.stopReason}`);
    return parts.join('\n') || 'SDK 执行失败，但未返回具体错误内容。';
  }

  // 回合结束兜底（力度②）：text/thinking/tool_use 已由 message 事件即时落库，这里只在
  // 「主流程没有 message 事件、只有流式累积」的边缘情况（中断/异常端点不发 message 事件）
  // 把残留流式落库，避免与已落内容重复（用 turnHad* 标志判断，仅反映主流程）。
  // 兜底固定归属主流程（parentAgentId = null）：streaming 累加器主/子 Agent 共享、无法按来源
  // 区分，但兜底语义就是补主流程内容；若用「最后一条 message 的 parentAgentId」会在子 Agent
  // 最后到达时把主流程流式错配到子 Agent Tab（主流程内容丢失）。
  function finalizeAssistantStream(opts?: { skipThinking?: boolean }): void {
    if (!store.activeSession) return;

    // R1-P1-11（round-001 B4 批）：skipThinking 门——中断路径（abort()/case 'aborted'/
    // ensureAbortFinally）传 { skipThinking: true } 跳过思考兜底落库。半截思考由主进程
    // captureInterruptedThinkingIfAny 权威落库并经 persisted_message(processKind:'thinking:
    // interrupted') 唯一回落；本地再用随机 UUID 插 processKind:'thinking' 块，会与主进程落库
    // 在聊天流叠成两条内容相同的思考块（一条「思考完成」、一条「思考完成 （已中断）」）。
    // 正文/工具兜底不受本门影响（中断时已流出的正文/工具仍兜底保留）。
    if (store.streamingThinking && !turnHadThinking && !opts?.skipThinking) {
      persistMessage({ role: 'assistant', eventType: 'thinking', content: store.streamingThinking, processKind: 'thinking', parentAgentId: null });
    }
    if (store.streamingContent && !turnHadText) {
      persistMessage({ role: 'assistant', eventType: 'message', content: store.streamingContent, processKind: null, parentAgentId: null });
    }
    if (store.streamingTool && !turnHadToolUse) {
      persistMessage({ role: 'assistant', eventType: 'tool_use', content: store.streamingTool, processKind: 'tool:unknown', parentAgentId: null });
    }
  }

  // P5（2026-11-19 UI 五点批次）：流式→落库翻译迁移（01 §5.4-B/C、§5.7「流式中 abort」行）。
  // 回合收尾边沿（result / aborted）调用——正文与思考各自迁移到落库消息：
  //  - 正文：本回合最后一条主流程 assistant 文本消息（message 事件落库 / finalizeAssistantStream
  //    兜底落库后的最终形态）+ 其全文 =「捕获的 displayContent 全文」——message 事件 text part
  //    与流式累加同源同文；P1-5 落库即清后 result 边沿流式累加器已空，消息 content 是该文
  //    的权威落库形态，段级缓存按段哈希命中（流式已译段零重复计费）。
  //  - 思考：本回合最后一条主流程 eventType==='thinking' 消息 + 全文（message 事件路径落库
  //    与 finalizeAssistantStream 兜底两路都覆盖）。
  // fire-and-forget、异常静默（翻译失败不影响回合业务）；store.finalize* 在无流式 entry 时
  // no-op（用户未开翻译绝不凭空为落库消息建翻译）；找不到消息 id 静默丢弃迁移（缓存仍保证
  // 之后手点零计费）。
  function finalizeTurnTranslations(): void {
    const sid = store.activeSession?.id;
    if (!sid) return;
    const msgs = store.messages;
    let textId: string | null = null;
    let textContent: string | null = null;
    let thinkingId: string | null = null;
    let thinkingContent: string | null = null;
    for (let i = msgs.length - 1; i >= 0; i -= 1) {
      const m = msgs[i];
      // R1-P3-06（round-001）：user:steer 是中途引导不是回合边界（D-08 同口径）——
      // 引导不切裂「最新 user 消息之后 = 本回合」的收集窗。
      // A4（2026-12-05）：system:task_notification（唤醒触发头）同为收集窗左边界——
      // 翻译迁移严格归属本次唤醒轮，绝不跨触发头吃进前序轮次内容。
      if (m.role === 'user' && m.processKind !== 'user:steer') break;
      // R3-P2-03（2026-12-10 独立评审 round3）：仅顶层通知切收集窗——嵌套 L2 通知
      // （parentAgentId 非空）不是主对话边界，见通知即 break 会中断本回合流式译文收集。
      if (m.processKind === 'system:task_notification' && !m.parentAgentId) break;
      if (!textId && m.role === 'assistant' && m.eventType === 'message' && !m.parentAgentId && !m.isError) {
        textId = m.id;
        textContent = m.content;
      }
      if (!thinkingId && m.role === 'assistant' && m.eventType === 'thinking' && !m.parentAgentId && m.processKind === 'thinking') {
        thinkingId = m.id;
        thinkingContent = m.content;
      }
    }
    if (textId && textContent && textContent.trim()) {
      void translationStore.finalizeStreamTranslation(sid, textId, textContent).catch(() => {
        /* 翻译失败不影响回合业务 */
      });
    }
    if (thinkingId && thinkingContent && thinkingContent.trim()) {
      void translationStore.finalizeThinkingStreamTranslation(sid, thinkingId, thinkingContent).catch(() => {
        /* 翻译失败不影响回合业务 */
      });
    }
  }

  // system 子类型事件（非 init）落库为过程消息：permission_denied/permission_request → permission；
  // informational/compact_boundary/plugin_install/interaction_response/init_write_skipped/auto_retry
  // → system:<subtype>（auto_retry 无专用 defaultText，走「系统提示」兜底，但 text 恒非空）。
  // 主进程同样落库，这里供本回合实时显示。
  function persistSystemEvent(event: CliEvent): void {
    if (event.type !== 'system') return;
    const e = event as CliSystemInitEvent | CliSystemInfoEvent | CliPermissionEvent;
    if (e.subtype === 'init') return;
    if (e.subtype === 'permission_denied' || e.subtype === 'permission_request') {
      const p = e as CliPermissionEvent;
      const toolName = p.tool_name ? `：${p.tool_name}` : '';
      persistMessage({
        role: 'system',
        eventType: 'system',
        content: p.message || (p.subtype === 'permission_request' ? `等待权限确认${toolName}` : `权限被拒绝${toolName}`),
        processKind: 'permission',
        toolUseId: p.tool_use_id ?? null,
      });
      return;
    }
    const info = e as CliSystemInfoEvent;
    // OPT-10：api_retry 动态文案分支已删除——api_retry 事件在 handleEvent 更早处被
    // applyApiRetryEvent（状态卡）消费，永远不会到达 persistSystemEvent（验证轮坐实不可达）。
    let text = info.text;
    // 问题 5：空文本的 informational 横幅不展示（每回合噪音「ℹ️ 系统提示」）。
    if (!isDisplayableSystemInfo(info.subtype, text)) return;
    const defaultText =
      info.subtype === 'compact_boundary' ? '上下文已达压缩边界'
        : info.subtype === 'plugin_install' ? '插件安装'
          : info.subtype === 'interaction_response' ? '用户已完成交互选择'
            : info.subtype === 'init_write_skipped' ? '未执行文件写入'
              : '系统提示';
    persistMessage({
      role: 'system',
      eventType: 'system',
      content: text || defaultText,
      processKind: `system:${info.subtype}`,
    });
  }

  // 当 Claude 把最终回答放在 result.result 而非前置 message 文本 part 时，
  // 本回合不会有 assistant 文本消息，需要用 result 文本补一条，否则回答丢失。
  function ensureResultMessage(event: CliResultEvent): void {
    const resultText = event.result?.trim();
    if (!resultText) return;
    if (turnHasAssistantText()) return;
    // F5：命令回合结果去重——本回合已展示相同内容的 local_command_output 系统消息时，result 正文是
    // 同一命令输出的重复，不再补落 assistant 消息（避免界面/历史出现两份相同命令结果）。
    if (hasLocalCommandOutputMessage(store.messages, resultText)) return;

    persistMessage({ role: 'assistant', eventType: 'message', content: resultText, processKind: null });
  }

  // 从最新消息向前回溯，直到本回合的用户消息为止，判断主流程是否已产生 assistant 文本。
  // 必须排除子 Agent 消息（parentAgentId !== null）：result.result 是主流程的回答，
  // 若把子 Agent 产生的正文也算上，会在"主流程无正文、最终回答只在 result 里、且本回合
  // 跑过子 Agent"时误判为已有正文，导致 ensureResultMessage 跳过补落、主流程回答丢失。
  function turnHasAssistantText(): boolean {
    const messages = store.messages;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const message = messages[i];
      // R1-P3-06（round-001）：user:steer 不构成回合边界（D-08 同口径）——引导后无新
      // assistant 正文时仍正确判定「本回合无正文」。
      // A4（2026-12-05）：唤醒触发头同为边界——result.result 补落判定不跨触发头吃进前序轮正文。
      if (message.role === 'user' && message.processKind !== 'user:steer') return false;
      // R3-P2-03（2026-12-10 独立评审 round3）：仅顶层通知为边界——嵌套 L2 通知在主正文
      // 之后终结时，见通知即 return false 会误判「本回合无正文」致 ensureResultMessage 重复补落。
      if (message.processKind === 'system:task_notification' && !message.parentAgentId) return false;
      if (
        message.role === 'assistant' &&
        message.eventType === 'message' &&
        !message.parentAgentId
      ) {
        return true;
      }
    }
    return false;
  }

  // 把费用/耗时挂到本回合最后一条 assistant 消息上（文本或 tool_use 均可），
  // 这样纯工具回合也能展示 cost/duration；回溯到上一回合的用户消息即停止。
  // B1：同时经 recordTurnMeta 持久化（messages 的 cost_usd/duration_ms/ended_at 三列 + sessions 最近回合元数据），切会话/重启不丢。
  function attachResultMetadata(event: CliResultEvent): void {
    const messages = store.messages;
    // 问题 2：第三方端点（如 glm-5.2）可能不回报 duration_ms，用客户端计时（本回合开始→现在）
    // 优先承担口径（P5 翻转），保证气泡始终能展示「花了多少时间」。result 到达时 turnStartedAt 尚未清除。
    const sid = store.activeSession?.id;
    const startedAt = sid ? store.turnStartedAt[sid] : null;
    // R6（round-001）：客户端计时兜底按 serverClockOffset 换算到服务器时钟口径——turnStartedAt
    // 来自 turn_started 的服务器起点（Date.now() 直接相减在双钟偏差下会出现负数/回跳）。
    // startedAt 非空 ⇒ sid 非空（上方三元保证），&& sid 仅为 TS 索引收窄。
    const clientMs = startedAt && sid ? (Date.now() + (store.serverClockOffset[sid] ?? 0)) - startedAt : null;
    // B3：回合结束时刻一次性捕获，内存脚注与持久化共用同一值（前台 attach 与后台分支同语义）。
    const endedAt = Date.now();
    // R1（二次修复）：sdk-backend 把缺失的 total_cost_usd/duration_ms 补成 0（非 undefined），
    // `??` 对 0 不生效会屏蔽客户端兜底。改用真值判断：>0 用端点值，否则 cost 置 null（不显示
    // $0.0000）、duration 降为客户端起点缺失时的兜底（P5 翻转后 clientMs 为主口径）。
    const cost = event.total_cost_usd;
    const duration = event.duration_ms;
    let hitAssistant = false;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const message = messages[i];
      // P3-1：parentAgentId 守卫先于 user 边界（continue 不 break，对齐 turnHasAssistantText 的
      // 既有排除，也与主进程 findLastTurnMainFlowAssistantId 同序）——回合总耗时/费用不得挂到
      // 子 agent 行（脚注会落入子 Agent Tab 且主流程行缺脚注）；user 行若带 parentAgentId 也不得
      // 误停（当前 SDK 不可达，防御性同序）。
      if (message.parentAgentId) continue;
      // R1-P3-06（round-001）：user:steer 不构成回合边界（D-08 同口径）——耗时/费用脚注
      // 挂载回溯不被引导消息提前截断。
      // A4（2026-12-05）：唤醒触发头同为挂载边界——result 耗时/费用脚注严格归属本次唤醒轮。
      if (message.role === 'user' && message.processKind !== 'user:steer') break;
      if (message.processKind === 'system:task_notification') break;
      if (message.role === 'assistant') {
        hitAssistant = true;
        message.costUsd = typeof cost === 'number' && cost > 0 ? cost : null;
        // P5：客户端回合计时（发送起点→result 时刻，serverClockOffset 换算）优先——与④turn_ended
        // 权威口径同源（发送→结束全程）；端点回报 duration_ms（模型侧耗时）降为客户端起点缺失时的兜底。
        message.durationMs = clientMs != null
          ? clientMs
          : (typeof duration === 'number' && duration > 0 ? duration : null);
        // B3：结束时刻随脚注即时可见（门控外——中断/错误回合的内存脚注行为保持不变）。
        message.endedAt = endedAt;
        // B1：耗时/结束时间持久化（气泡脚注 + 会话级最近回合元数据）。
        // P2-1 门控：仅成功 result（isSuccessfulCliResult；error_during_execution 中断第三态为
        // false）才持久化——中断/错误回合不产生记录（对齐后台分支门控与 Session 字段注释），
        // 气泡内存脚注行为保持不变。durationMs 取刚算好的值（clientMs 优先、端点值兜底）；
        // 无效耗时由 setLastTurnMeta/handler 的 P2-2 半写收口兜住（保持上一条有效记录）。
        // hb10-TM-01（渲染层守卫）：turnStartedAt 已被 markCompleted 删除（=本回合已结算或
        // 已被新回合覆盖）时，迟到旧 result 不再写 meta（防脏写新回合行/半截持久化）。
        if (sid && isSuccessfulCliResult(event) && store.turnStartedAt[sid] != null) {
          const finalDuration = typeof message.durationMs === 'number' && message.durationMs > 0 ? message.durationMs : null;
          store.setLastTurnMeta(sid, { durationMs: finalDuration, endedAt });
          // fire-and-forget：失败不阻塞回合结束（内存态已在）；重启后该次记录缺失可接受。
          window.claudeLink.recordTurnMeta(sid, {
            messageId: message.id,
            costUsd: message.costUsd,
            durationMs: finalDuration,
            endedAt,
          }).catch(() => {});
        }
        break;
      }
    }
    // hb10-TM-03：walk 未命中主流程 assistant 行（空回合/slash 回合）仍更新会话级 meta——
    // handler 侧 fallback 找不到 assistant 行时只写 sessions 半边（现状已支持），同守卫（TM-01）。
    if (sid && !hitAssistant && isSuccessfulCliResult(event) && store.turnStartedAt[sid] != null) {
      window.claudeLink.recordTurnMeta(sid, {
        messageId: null,
        costUsd: typeof cost === 'number' && cost > 0 ? cost : null,
        durationMs: clientMs ?? (typeof duration === 'number' && duration > 0 ? duration : null),
        endedAt,
      }).catch(() => {});
    }
  }

  // Task 6：乐观 user 消息 id = payload.clientMessageId（与主进程 DB 消息同一 ID，消除双气泡/双 ID）。
  // content 仍用 payload.text（附件-only 时 ''），与主进程 displayText 一致；attachments 用草稿摘要即时渲染。
  // 成功返回 true；失败置 error 横幅并返回 false（供调用方决定是否清草稿）。
  async function sendMessage(payload: ChatSendPayload): Promise<boolean> {
    if (!store.activeSession) return false;
    // F3：校验后立即捕获稳定 sessionId——await IPC 期间用户可能切换会话，
    // 本次发送的所有会话相关操作（含 catch 的 markStopped）必须归属本次发送的会话，
    // 而不是当时的 activeSession，否则切换后发送失败会停止错误的会话。
    const sessionId = store.activeSession.id;
    const text = payload.text.trim();
    if (!text && payload.attachmentIds.length === 0) return false;

    // 新会话延迟持久化：暂态会话首条消息发送前先物化（同 id 建 DB 行 + 绑定暂态附件 + 落库
    // 暂态期间的 override/工作空间选择），CHAT_SEND 的 getSession 才能命中。
    // 物化失败：草稿保留（调用方只在 ok 时清草稿），置错误横幅返回 false。
    if (store.activeSession?.transient) {
      const materialized = await store.materializeActiveTransient();
      if (!materialized) {
        error.value = store.error ?? '会话初始化失败';
        return false;
      }
    }
    // 新回合开始：作废上一回合 abort 残留的超时兜底，避免它到点把本次 sending 错误复位。
    clearAbortTimer(sessionId);
    resetTurnCache();
    error.value = null;
    // 根因修复：markRunning 加入 runningSessions，sending getter 自动变 true。
    store.markRunning(sessionId);

    // 物化 await（IPC 往返）期间用户可能已切到别的会话：乐观消息与 turnStartIndex 归属
    // activeSession 当前值（persistMessage 如此），错插会给别的会话留幽灵气泡/污染回合边界；
    // 切走时跳过两者，发送本体经上面捕获的 sessionId 照常进行，切回由 switchSession 从 DB 重载呈现。
    // （捕获放在同步块之后语义等价——clearAbortTimer 到此处无 await，切换不可能发生在其间。）
    const stillOnSender = store.activeSession?.id === sessionId;

    // 草稿摘要用于乐观渲染附件卡片；仅取当前会话草稿里属于本 payload 的附件。
    // 同步段（无 await）内 activeSession 恒为本次发送的会话，取草稿归属安全。
    // R1-P1-12（round-001 B5 批）：编辑态（invalid 降级发送）下 payload 附件挂在当前
    // editScopeKey 桶——乐观渲染优先读编辑 scope，回落 sessionId（旧实现读 stash 桶致
    // 降级发送的附件卡片乐观渲染为空）。
    const draftAttachments = payload.attachmentIds.length > 0
      ? (useChatDraftStore().getAttachments(
          useComposerEditStore().activeEdit(sessionId)?.editScopeKey ?? sessionId,
        ) ?? []).filter((a) =>
          payload.attachmentIds.includes(a.id),
        )
      : [];

    // B5（2026-12-10，边界 3A）：新用户消息发出即「归档」上一回合【终态】后台任务卡（不再删除）——
    // 终态卡转入右侧「历史任务（N）」折叠抽屉；运行中卡保留跨回合（其 progress 在新回合继续被消费）。
    // 发送失败（catch）时反归档本次新归档的卡（恢复回当前区），失败路径不再误把终态卡留在历史抽屉。
    // P5（2026-10-22）：归档/反归档都只作用于发送会话自己的桶（sessionId 为捕获的稳定 id）。
    // （声明在 stillOnSender 判定外：await 期间切走时未归档，catch 反归档自然为 no-op。）
    let newlyArchivedBgIds: string[] = [];
    if (stillOnSender) {
      persistMessage({
        id: payload.clientMessageId,
        role: 'user',
        eventType: 'message',
        content: text,
        processKind: null,
        attachments: draftAttachments.length > 0 ? draftAttachments : undefined,
      });
      // 力度② turn 边界：本回合 assistant 消息从此索引开始。MessageList 据此在发送中
      // （且对应流式非空）隐藏本回合已落库的 text/thinking，避免与流式块重复显示。
      // P1-3：口径收口到共享纯函数（与切回恢复/队列回合同一实现）。
      store.turnStartIndex = computeTurnStartIndex(store.messages);
      newlyArchivedBgIds = store.archiveTerminalBackgroundTasks(sessionId);
    }

    try {
      await window.claudeLink.sendMessage(sessionId, payload);
      return true;
    } catch (e) {
      error.value = e instanceof Error ? e.message : '发送失败';
      // hb10-SMG-12/ENG-03：回滚乐观 user 消息（主进程 CHAT_SEND 失败已删 DB 行）——
      // 发送失败不再留幽灵气泡。乐观消息仅按 clientMessageId 定位（当前视图即归属会话；
      // 切走视图由归属守卫本就未插入）。回滚后重算回合边界。
      const optimisticIdx = store.messages.findIndex((m) => m.id === payload.clientMessageId);
      if (optimisticIdx >= 0) store.messages.splice(optimisticIdx, 1);
      store.turnStartIndex = computeTurnStartIndex(store.messages);
      // F3：必须用稳定 sessionId，不能用 store.activeSession（await 期间可能已切走）。
      store.markStopped(sessionId);
      // B5（2026-12-10，边界 3A 场景 E）：发送失败 → 回合未真正开始，反归档本次刚归档的终态卡
      //（恢复回当前区；只复位本次新归档的 taskId，绝不动更早轮次已在历史抽屉中的任务）。
      store.unarchiveBackgroundTasks(sessionId, newlyArchivedBgIds);
      // P5（五项增强 2026-12-01）：后台驻留重启确认链（计划 :638/:1178——前端 requestConfirm）。
      // 主进程 CHAT_SEND 驻留复用块对「跨供应商/换思考强度/换工作目录（或 setModel 降级）」抛
      // BACKGROUND_RESTART_REQUIRED 前缀错误：先按普通失败走完上面既有回滚（乐观消息回滚/
      // markStopped/终态卡恢复/横幅），再弹确认——取消保活原状返 false（草稿不清）；确认后带
      // forceRestartBackground: true 重调（主进程先 killProcessAndWait 停稳旧进程与后台子任务
      // 再按新配置 spawn）。前缀判定用 includes：桌面链 ipcRenderer.invoke 会把 handler 错误
      // 包装成「Error invoking remote method 'chat:send': Error: <msg>」（CDP 冒烟实测形态，
      // startsWith 会漏判）；网页桥链为裸 message，两形态均含字面。
      const rawError = e instanceof Error ? e.message : '';
      if (rawError.includes('BACKGROUND_RESTART_REQUIRED')) {
        const marker = rawError.indexOf('BACKGROUND_RESTART_REQUIRED');
        const confirmMessage = rawError
          .slice(marker + 'BACKGROUND_RESTART_REQUIRED'.length)
          .replace(/^[:\s]+/, '') || '切换供应商将中止运行中的后台子任务（跨供应商/换思考强度/换工作目录均需重启）';
        const confirmed = await useInteractionStore().requestConfirm({
          title: '重启后台会话',
          message: confirmMessage,
          confirmText: '中止后台任务并重启',
          danger: true,
        });
        if (!confirmed) return false;
        return sendMessage({ ...payload, forceRestartBackground: true });
      }
      return false;
    }
  }

  // 中断当前回合（try-finally 兜底确保最终停止）。
  // try：不立即 stopListening——*nix 上 SIGINT 后 CC 会发回 result(error_during_execution)，
  //   含费用/耗时元数据，应让它到达而非丢弃；收到 result/error/aborted 即 clearAbortTimer（finally 提前满足）。
  // finally：ensureAbortFinally 到点强制 markStopped——无论 SDK 中断信号是否真生效、
  //   结束事件是否回来（Windows 硬杀会丢 result）、用户是否切会话，都必然复位为已停止。
  async function abort(options: { preserveApiRetry?: boolean } = {}): Promise<void> {
    if (!store.activeSession) return;
    const sid = store.activeSession.id;
    clearAbortTimer(sid); // 清旧兜底（防重复 / 上一回合残留）
    // v2-F3：在 await abortChat IPC 之前注册 generation 兜底——若旧 abort IPC 返回前用户
    // 已开启新回合，timer 捕获的是旧 generation，到点检测到 generation 变化即 no-op，
    // 不会误停新回合（不能依赖「timer 已创建」的时序巧合）。
    ensureAbortFinally(sid);
    // 乐观更新：点击中断瞬间立即复位 running + 清当前流式，UI 立即停止"执行中"。
    // Windows 硬杀时 SDK 的 result/aborted 事件常丢失，不能再等 1200ms 兜底才反馈。
    // 后续 result/aborted 若到达，markStopped 幂等 no-op。
    // R1-P1-11（round-001 B4 批）：skipThinking——半截思考由主进程 captureInterruptedThinkingIfAny
    // 权威落库（thinking:interrupted）唯一回落，本地不插伪造块（双份重复思考块根治）。
    finalizeAssistantStream({ skipThinking: true });
    store.clearStream();
    store.clearThinking();
    store.clearToolStream();
    store.setThinkingTokens(null);
    resetTurnCache();
    store.markStopped(sid, { preserveApiRetry: options.preserveApiRetry });
    try {
      await window.claudeLink.abortChat(sid);
    } catch {
      // 状态卡停止依赖主进程终态事件清掉保留态；IPC 失败时不会有该事件，
      // 必须本地收口，避免永久停在 disabled 的「正在停止…」。
      if (options.preserveApiRetry) store.clearApiRetrying(sid);
    }
    // 兜底已在开头注册；到点 no-op 或已由终态事件 clearAbortTimer 提前满足。
  }

  // 卡死恢复：重发最后一条用户消息（abort 旧 query → 新 query + resume）。
  // 复用既有 sendMessage/abortChat IPC，无需新通道。
  // 已知特性（设计取舍，非 bug）：
  //  1) sendMessage 会再持久化一条 user 消息 → 历史里出现重复的同一提问气泡。
  //     这是「显式重问」语义（stall 后重新发起一回合），而非静默续传，保留可见性。
  //  2) 主进程 killProcess 会立即把旧 entry 标为 aborting 并移出 active entries，
  //     因此重试不再依赖固定等待来避免 message dropped；这里的短延迟只用于事件排序缓冲。
  //  3) lastUserMessage 假定「卡死的回合已持久化自己的 user 消息」——sendMessage 始终如此。
  // 失败捕获：error 置位瞬间，把"会话最后一条 user 消息"记为待恢复对象。
  // 覆盖主发送 / 队列任务 / waiting 续接三条路径——只要该回合在主会话跑过并失败即命中，
  // pending 队列任务（未跑）不产生 error，故不会误触发重新编辑。
  // 仅前台会话（handleCliEvent 路径）捕获；后台会话失败走 handleBackgroundEvent，不记录 lastFailed。
  function captureFailedMessage(): void {
    if (!store.activeSession) return;
    const msg = lastFailedUserMessage();
    if (msg) lastFailedBySession.value[store.activeSession.id] = msg;
  }
  function lastFailedUserMessage(): { id: string; content: string } | null {
    const msgs = store.messages;
    for (let i = msgs.length - 1; i >= 0; i -= 1) {
      if (msgs[i].role === 'user') return { id: msgs[i].id, content: msgs[i].content };
    }
    return null;
  }

  /** 从后往前找最后一条 user 消息（含 id 与附件摘要；未过滤 parentAgentId——当前 SDK 下
   * 子 Agent user part 罕见，命中即视为可重发的最后提问），供卡死重试原样重发。 */
  function lastUserMessage(): { id: string; content: string; attachmentIds: string[] } | null {
    const msgs = store.messages;
    for (let i = msgs.length - 1; i >= 0; i -= 1) {
      const m = msgs[i];
      if (m.role === 'user') {
        return {
          id: m.id,
          content: m.content,
          attachmentIds: (m.attachments ?? []).map((a) => a.id),
        };
      }
    }
    return null;
  }
  async function retryLastTurn(): Promise<void> {
    if (!store.activeSession) return;
    const sid = store.activeSession.id;
    // 重入锁：仅在确有卡死标记时重试（横幅可见 ⟺ stalledInfo[sid] 已置）。
    // 防止用户连点重试导致多次 abortChat + 多次 sendMessage（重复用户气泡 + 重复 query）。
    if (!store.stalledInfo[sid]) return;
    const last = lastUserMessage();
    store.clearStalled(sid);
    if (!last) return;
    try {
      await window.claudeLink.abortChat(sid);
    } catch {
      // ignore
    }
    await new Promise((r) => setTimeout(r, 200));
    // P2-13：重发前克隆原消息附件为新草稿（原消息附件已升格 message 态，直接复用旧 id 会
    // 二次升格/引用计数错乱）。克隆出的草稿附件同步进 draft store（乐观附件卡片可见）。
    // 克隆失败（IPC 异常）回落纯文本重发并提示；原消息无附件则跳过克隆（与旧行为一致）。
    let attachmentIds: string[] = [];
    if (last.attachmentIds.length > 0) {
      try {
        // A11（D08-F1）：克隆返回 { created, rejected }——余量预检拒掉的附件不落盘、以名单返回。
        // X17（R08-F1）：提示改走 sessionStore.fail——App.vue watch([error, errorSeq]) 弹 3.5s
        // 全局 toast（A4/X16 既有通道，自动消失、同文案连发可再触发），不受随后 sendMessage 入口
        // 对本闭包 error 的清空影响（error.value = null 只清回合错误横幅，发送开始时清理而非
        // 发送后——旧实现写 error 正是因此渲染前被覆写、用户永远看不到）。
        const result = await window.claudeLink.cloneMessageAttachments(sid, last.id);
        attachmentIds = result.created.map((a) => a.id);
        if (attachmentIds.length > 0) {
          useChatDraftStore().addAttachments(sid, result.created);
          if (result.rejected.length > 0) {
            store.fail(`附件余量不足，已恢复 ${result.created.length} 个、忽略 ${result.rejected.length} 个（${result.rejected.map((r) => r.filename).join('、')}）`);
          }
        } else {
          store.fail('附件恢复失败，已按纯文本重发');
        }
      } catch {
        store.fail('附件恢复失败，已按纯文本重发');
      }
    }
    // 卡死重试：重发最后一条用户消息（新回合新 clientMessageId）。
    // hb12-SMG-06：显式清 turnStartedAt——残留的旧值会让新回合耗时计算（客户端 now 换算服务器
    // 口径后减 startedAt，R6）虚高（从上一卡死回合起算），且旧值守卫（TM-01）会误拒新回合 meta。
    delete store.turnStartedAt[sid];
    await sendMessage({ text: last.content, attachmentIds, clientMessageId: crypto.randomUUID() });
  }

  // P5（五项增强 2026-12-01）：运行中「中途引导」——不经 markRunning/占坑/落库乐观链，
  // 直调 CHAT_STEER（主进程长开流 push priority:'next' + 落库 user:steer + 推 persisted_message，
  // 渲染层经 persisted_message 事件自然 upsert 气泡，零乐观重复）。失败横幅保留草稿。
  async function steerMessage(sessionId: string, payload: ChatSendPayload): Promise<boolean> {
    error.value = null;
    try {
      await window.claudeLink.steerChat(sessionId, payload);
      return true;
    } catch (e) {
      error.value = e instanceof Error ? e.message : '引导发送失败';
      return false;
    }
  }

  return { sending, error, lastFailedBySession, sendMessage, steerMessage, abort, retryLastTurn, startListening, stopListening };
}

// 根因修复：useChat 返回全局单例。监听在 App.vue onMounted 注册一次，
// 生命周期与 app 等长，ChatPage 卸载/重挂载不影响监听与 sending 状态。
export function useChat() {
  if (!chatSingleton) {
    chatSingleton = createChat();
  }
  return chatSingleton;
}
