<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { useSessionStore } from '../stores/session-store';
import { useChat } from '../composables/use-chat';
import { useStream } from '../composables/use-stream';
import { useTaskStore } from '../stores/task-store';
import { useConfigStore } from '../stores/config-store';
import { useChatDraftStore } from '../stores/chat-draft-store';
import { useClaudePlanStore } from '../stores/claude-plan-store';
import { useCommandStore } from '../stores/command-store';
import { useInteractionStore } from '../stores/interaction-store';
import { useFsPickerStore } from '../stores/fs-picker-store';
import { usePreviewStore } from '../stores/preview-store';
import { useTranslationStore } from '../stores/translation-store';
import { useDiffDialog } from '../composables/useDiffDialog';
import { useToolDiffDialog } from '../composables/useToolDiffDialog';
import { useImageLightbox } from '../composables/useImageLightbox';
import MessageList from '../components/chat/MessageList.vue';
import ChatInput from '../components/chat/ChatInput.vue';
import TurnTimer from '../components/chat/TurnTimer.vue';
import SessionToolbar from '../components/chat/SessionToolbar.vue';
import AbortHoldButton from '../components/chat/AbortHoldButton.vue';
import ComposerWorkspaceBar from '../components/chat/ComposerWorkspaceBar.vue';
// P7（五项增强 2026-12-01）：编辑态状态条（置于 .chat-composer 内 TurnTimer 之前——四索引链）。
import ComposerEditBar from '../components/chat/ComposerEditBar.vue';
import { useComposerEditStore } from '../stores/composer-edit-store';
import type { RenderableMessage } from '../../shared/types/export-image';
import { useChangesStore } from '../stores/changes-store';
import AttachmentDraftList from '../components/chat/AttachmentDraftList.vue';
import ExportImageOverlay from '../components/chat/ExportImageOverlay.vue';
import type { ChatSendPayload, AttachmentSummary } from '../../shared/types/attachment';
import { filterDraftAttachmentsByQuota, draftQuotaKindFromMime, type DraftQuotaItem } from '../../shared/draft-attachment-quota';
import { taskEtaText } from '../../shared/queue-eta';
import { resolveQueueDelaySeconds } from '../../shared/queue-config';
import { resolveComposerSendRoute, resolveComposerSlotAction } from '../../shared/composer-ui';
import { deriveQueueStatusStrip, type QueueStripLine } from '../utils/queue-status-strip';
import { setFileLinkWorkspaceRoot } from '../utils/markdown';
import { createTrailingThrottle } from '../utils/trailing-throttle';

const store = useSessionStore();
const taskStore = useTaskStore();
const configStore = useConfigStore();
const draftStore = useChatDraftStore();
// P7：编辑态 store（editScopeKey 切换 + editConfig 委托 + 失效降级）。
const composerEditStore = useComposerEditStore();
const planStore = useClaudePlanStore();
const commandStore = useCommandStore();
const fsPickerStore = useFsPickerStore();
const translationStore = useTranslationStore();
// P4b：分支切换联动右侧文件改动面板（在场才刷新，见 refreshChangesOnBranchSwitched）。
const changesStore = useChangesStore();
// P4：steerMessage（P5 CHAT_STEER 通道）进入发送路由分发面（队列未亮且前台忙 → 中途引导）。
const { sending, error, lastFailedBySession, sendMessage, steerMessage, abort } = useChat();
// 当前会话最近一次【失败】的 user 消息（按会话隔离）：error 置位时抓取，重新编辑据此恢复到主草稿。
const lastFailedCurrent = computed(() => {
  const sid = store.activeSession?.id;
  return sid ? lastFailedBySession.value[sid] ?? null : null;
});
// 原生 Slash Commands：当前活动会话的命令快照（command-store 按 sessionId 索引，切会话自动切换）。
const activeCommandSnapshot = computed(() => {
  const sid = store.activeSession?.id;
  return sid ? commandStore.activeSnapshot(sid) : null;
});
const { displayContent, displayThinking, displayTool } = useStream();

// ── P5（2026-11-19 UI 五点批次）：流式翻译跟随 / 恢复重挂载 / 回合边界投影清理 ──

// P2-9（2026-11-27 review round1）：流式追译「活跃 entry」统一判定——!!entry && status !== 'stopped'。
// 回合边界 stop() 只置 stopped 并保留 targetIndex（已译段与缓存保留，手点重开零计费），缺 stopped
// 过滤会让 stopped entry 被下方四处判定视为在译：下一回合流式首帧 1.3s 后自动 START 复活外部翻译
// 并把 showingTranslation 翻回 true（劫持切入译文）。两 throttle 守卫 + 两 watch 源四处共用本谓词。
// R2-P2-3（2026-11-28 review round2；配合 R2-P2-4 watch 序同批落地）：再排除 rejected:* 确定性
// 拒绝占位——空文本/超长/无凭据的 START 每拍重发只会每拍再拒（零 HTTP 但无意义 IPC + 错误横条
// 反复重挂），改由用户点「重新翻译」。
function hasActiveStreamTranslation(sid: string | undefined | null, kind: 'stream' | 'thinking-stream'): boolean {
  const entry = translationStore.forTarget(sid, { kind });
  return !!entry && entry.status !== 'stopped' && !entry.translationId.startsWith('rejected:');
}

// 流式增长跟随（01 §5.4-B/C；2026-11-27 P3 01 §3.2 改版）：stream / thinking-stream entry 在场
//（用户流式中开过翻译）且对应流式文本增长时，幂等扩展 START（主进程 running 守卫再去重——本处
// 不判增长方向，流式累加器只增不减）。调度由「1.5s 重置式防抖」改为 createTrailingThrottle
// 周期性 trailing throttle（1300ms）：高频连续 schedule 绝不重置挂起定时器——长流式输出期间
// 每 1.3s 准时追译一拍（防抖饿死根因消除），流停止后最多 1.3s 尾拍补齐（已译段命中主进程段
// 缓存零重复计费）。切回原文期间翻译继续：swap 只切 showingTranslation（纯视图态），本 watch
// 只管源文本扩展，译文由主进程后台补齐（原型 imm-note 语义）。
// P2-10（2026-11-27 review round1）：回调内文本改读同步的 store.streamingContent/streamingThinking
// ——displayContent/displayThinking 是 50ms 节流投影，切会话 50ms 窗口内可滞留上一会话文本，
// 挂起中的追译拍到点会拿 A 的文本去 START B 的 stream entry（跨会话串文根因之二）；
// streamingContent/streamingThinking 随 switchSession 快照互换同步换装，与 activeSession.id 恒同源。
const streamFollowThrottle = createTrailingThrottle(() => {
  const sid = store.activeSession?.id;
  const text = store.streamingContent;
  if (!sid || !text.trim()) return;
  if (!hasActiveStreamTranslation(sid, 'stream')) return;
  void translationStore.start(sid, { kind: 'stream' }, text);
}, 1300);
const thinkingFollowThrottle = createTrailingThrottle(() => {
  const sid = store.activeSession?.id;
  const text = store.streamingThinking;
  if (!sid || !text.trim()) return;
  if (!hasActiveStreamTranslation(sid, 'thinking-stream')) return;
  void translationStore.start(sid, { kind: 'thinking-stream' }, text);
}, 1300);
// R2-P2-4（2026-11-28 review round2）：切会话即作废两个挂起中的流式追译拍（原后置在切会话
// 生命周期 watch 内——与流式 watch 重排程存在同 tick 竞争，已前移删除）。**必须 flush:'sync'**：
// Vue 3.5.38 调度器对同组件 watcher 不按声明序执行（augmentJob 给同组件所有 watcher 统一
// job.id=instance.uid，queueJob 对同 id 追加式插入 → 同 flush 内按触发到达序跑）——pre flush 的
// cancel watch 在「翻译事件先入队 stream watch、同 tick 内切会话」时会排在其后，误杀刚对切回
// 会话重排程的追译拍。sync flush 让取消在 sid 变更瞬间同步生效（先于一切 pre 队列 job，与触发
// 序无关），此后流式 watch 在 pre flush 的重排程必然存活；回调纯 cancel 零响应式写入，sync 安全。
// 两个流式 watch 的 sid !== prevSid 分支 cancel 双保险语义不变。
watch(
  () => store.activeSession?.id,
  () => {
    streamFollowThrottle.cancel();
    thinkingFollowThrottle.cancel();
  },
  { flush: 'sync' },
);
watch(
  () => {
    const sid = store.activeSession?.id;
    return [sid, hasActiveStreamTranslation(sid, 'stream'), displayContent.value] as const;
  },
  ([sid, entryActive, content], prev) => {
    // P2-10：跨会话切走（sid !== prevSid）即 cancel——挂起中的追译拍跨过会话切换到点，会以
    // 「新会话 sid + 旧会话残留文本」发起 START（跨会话串文根因之一，与切会话 watch 双保险）。
    if (prev && sid !== prev[0]) streamFollowThrottle.cancel();
    if (!entryActive || !content.trim()) {
      streamFollowThrottle.cancel();
      return;
    }
    streamFollowThrottle.schedule();
  },
);
watch(
  () => {
    const sid = store.activeSession?.id;
    return [sid, hasActiveStreamTranslation(sid, 'thinking-stream'), displayThinking.value] as const;
  },
  ([sid, entryActive, content], prev) => {
    if (prev && sid !== prev[0]) thinkingFollowThrottle.cancel();
    if (!entryActive || !content.trim()) {
      thinkingFollowThrottle.cancel();
      return;
    }
    thinkingFollowThrottle.schedule();
  },
);

// 回合边界（sending false→true）：上一回合的 stream/thinking-stream entry 已随迁移/回合结束
// 失效——STOP 置 stopped（缓存与已译段保留，零计费损失）防旧 entry 的徽标/替换视口盖到新
// 回合流式正文上（stream target 按会话索引、跨回合复用同一 entry）。P3（2026-11-27）：停止
// 翻译同时 cancel 两个跟随 throttle——挂起中的追译拍不应在回合边界后再发起（防泄漏 + 防停止
// 后复活 START）。申报：01 §5.4-B 未列此行，为新回合边界防串台的必要接线（详见实施报告申报事项）。
watch(sending, (running, prev) => {
  if (!running || prev) return;
  const sid = store.activeSession?.id;
  if (!sid) return;
  streamFollowThrottle.cancel();
  thinkingFollowThrottle.cancel();
  const streamEntry = translationStore.forTarget(sid, { kind: 'stream' });
  if (streamEntry) void translationStore.stop(streamEntry.translationId);
  const thinkingEntry = translationStore.forTarget(sid, { kind: 'thinking-stream' });
  if (thinkingEntry) void translationStore.stop(thinkingEntry.translationId);
});

// 内联提示（如"未选择工作空间"/附件暂存失败），自动消失。
const notice = ref<string | null>(null);
let noticeTimer: ReturnType<typeof setTimeout> | null = null;
function showNotice(msg: string) {
  notice.value = msg;
  if (noticeTimer) clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => {
    notice.value = null;
  }, 4000);
}

// 草稿（按会话隔离）：直接绑 store 的响应式 computed，store 任何变化（添加/删除/清空）自动反映，
// 不再用手动 ref 副本 + syncDraft（旧做法在 AttachmentDraftList 直接删 store 后副本不更新，致 × 无效）。
const activeSessionId = computed(() => store.activeSession?.id ?? '');
// P6（五项增强 2026-12-01）：待桥接思考摘要胶囊——当前会话的桥接摘要（主进程权威，
// thinking_bridge_changed 事件 + getRuntimeSnapshot 快照恢复双驱动，use-chat/store 已落位）。
// 无摘要（undefined）不渲染；点 [×] 调 dismissInterruptedThinkingBridge 双端同步消失。
const thinkingBridge = computed(() => (activeSessionId.value ? store.thinkingBridgeBySession[activeSessionId.value] ?? null : null));
// 预览展开态（点击胶囊切换；悬停 title 恒可预览前 160 字符片段）。
const bridgePreviewOpen = ref(false);
// 切会话时收起展开态（防上一会话的展开态串扰；摘要本身按会话分桶互不可见）。
watch(activeSessionId, () => { bridgePreviewOpen.value = false; });
// 悬停预览片段（≤160 字符，多行压扁单行）。
const bridgePreviewText = computed(() => {
  const s = thinkingBridge.value?.summary ?? '';
  return s.replace(/\s+/g, ' ').trim().slice(0, 160);
});
// 点 [×]：主进程 clear + broadcast(bridge=null) → thinking_bridge_changed → 本端与所有端胶囊同步消失。
async function onDismissThinkingBridge() {
  const sid = activeSessionId.value;
  if (!sid) return;
  bridgePreviewOpen.value = false;
  try {
    await window.claudeLink.dismissInterruptedThinkingBridge(sid);
  } catch {
    // 主进程清理失败时本地不提前清（保持与主进程权威一致——下次快照/事件自然纠正）。
  }
}
// 队列开关（配置页，默认关）：开启后回复生成中仍可输入发送（消息/附件入队），关闭维持旧行为禁发。
// config 由 App.vue 启动时 loadConfig，配置页修改后同 store 实例响应式联动。
const queueEnabled = computed(() => configStore.config.queueEnabled === true);
// A3 刷新恢复门（00 行为规范 A3-1）：恢复未完成（该会话尚未过 taskStore 恢复门）时禁用发送，
// 拉取结果（loadOverview 回包/3s 兜底）翻 ready 位后自动放行——禁用是响应式门控，非模态阻塞。
const queueRecovering = computed(() =>
  queueEnabled.value && !!store.activeSession?.id
  && taskStore.overviewReadyBySession[store.activeSession.id] !== true);
// P4（P4-TC09）：输入框禁用收窄为仅队列恢复门——旧 `(sending && !queueEnabled)` 锁死分支
// 移除（运行中可自由键入草稿：队列未亮前台忙走 steer、队列亮按三条件入队/直发，路由由
// resolveComposerSendRoute 单源分流）。桥接只读仍由外层 bridgeLocked 锁死（整个输入区收起），
// 队列恢复门禁维持原样生效（P4-TC10/TC11）。
const chatInputDisabled = computed(() => queueRecovering.value);
// P4（P4-TC14）：【队列】按钮显式点亮态 ref——纯用户显式开关（单一事实源在本组件，
// SessionToolbar 只 emit 翻转请求）。R1-P1-09（2026-12-03 round1 评审）：恢复计划 P4.1-4
// 字面形态——旧「manual ∪ 排单态」派生把引擎 running 也并入选单态，【队列】钮一旦引擎
// 运转即强行点亮且点击关不掉，运行中 Steer（P4-TC04/P5-TC01）在真实 UI 完全不可达。
// 队列总开关关闭即复位未亮：残留亮起态会在总开关重开后误入队（TC14 回归点）。
const queueToggleOn = ref(false);
watch(queueEnabled, (on) => { if (!on) queueToggleOn.value = false; });
// P4（P4-TC06/TC17）：运行中后台子任务派生——来自 sessionStore 主进程快照/事件驱动状态
//（activeBackgroundTaskCount：非驻留会话按活跃后台任务卡数、驻留会话按主进程权威计数，
// 刷新后由 getRuntimeSnapshot 还原，渲染层零臆断计数）。
const hasRunningBackgroundTasks = computed(() => store.activeBackgroundTaskCount > 0);
// P4（P4-TC07/TC17）：队列「已有未暂停 pending 或 countdown 项，或状态未知」派生——
// 未知（未过恢复门/拉取失败）保守置 true（A2 同款保守侧：宁可多入队不插队抢跑）；
// paused 任务不算（队列仅剩暂停旧任务时全空闲直发不干等——P4.2 边界）。
// R1-P1-09：引擎 running（出队执行中）不属排单态——前台忙由 foregroundRunning（sending
// 主进程回合投影）单独承载，running 并入曾把运行中 Steer 封死（反例必红）。
const hasQueuedOrCountdownTasks = computed(() => {
  const sid = store.activeSession?.id;
  if (!sid || !taskStore.queueStateKnown(sid)) return true;
  if (taskStore.queueState.sessionId === sid && taskStore.queueState.status === 'countdown') return true;
  return taskStore.tasks.some((t) => !t.paused && t.status === 'pending');
});
// A3 队列状态轻量指示（00 行为规范 A3-2）：四态文本派生自 taskStore 权威投影
//（queueState ← getQueueOverview 回包 + QUEUE_EVENT；tasks ← loadOverview/tasks_changed），
// 随 QUEUE_EVENT 增量自动更新（App.vue 全局订阅），无本地计时/估算；桌面与网页同组件同源。
// U4：派生逻辑单源委托 utils/queue-status-strip（裁决 D4 纯函数模块，Node 侧可直测）；
// running 态显式早退 null——不再渲染冗余执行中横条（TurnTimer 与右栏面板承载运行态）。
const queueStatusLine = computed<QueueStripLine | null>(() => deriveQueueStatusStrip({
  queueEnabled: queueEnabled.value,
  queueRecovering: queueRecovering.value,
  sessionMatches: !!store.activeSession?.id && taskStore.queueState.sessionId === store.activeSession.id,
  status: taskStore.queueState.status,
  standbyReason: taskStore.queueState.standbyReason,
  countdownRemaining: taskStore.queueState.countdownRemaining,
  intervalSeconds: taskStore.queueState.intervalSeconds,
  totalTasks: taskStore.tasks.length,
  pausedTasks: taskStore.tasks.filter((t) => t.paused).length,
}));
// IM 桥接会话桌面端只读：绑定中的会话由 IM 客户端（微信/飞书）驱动，本地收起
// 输入区与工具栏、仅展示提示；解绑/退出登录后 SESSION_LIST 重拉即自动恢复。
const bridgeLocked = computed(() => store.activeSession?.bridgePlatform != null);
const bridgePlatformLabel = computed(() => (store.activeSession?.bridgePlatform === 'wechat' ? '微信' : '飞书'));
// P4b（01 §4.3）：新会话居中态——单容器条件类（严禁 v-if/v-else 双份挂载 ChatInput）。
// 首条消息提交瞬间 sending 翻 true / messages 翻 1，isCenteredEmpty 翻 false，同一会话框
// 实例不卸载重挂（保焦点/IME 组合态/内部弹窗状态），平滑落底。
// P2-13：叠加 !store.messagesLoading——切入有历史会话的 IPC 往返窗口内 messages 已清空但
// 历史未回包，此窗口不得瞬翻居中空态（否则会话框跳屏中央闪欢迎页再弹回）。
const isCenteredEmpty = computed(() =>
  !bridgeLocked.value
  && store.messages.length === 0
  && !sending.value
  && !displayContent.value
  && !displayThinking.value
  && !displayTool.value
  && !store.messagesLoading
);

// P4b：无活跃会话（首次启动零历史/删除最后一个会话后）自动进入暂态会话——无需用户点击
// 「新建会话」即可直接居中打字（01 §4.3）。暂态会话为零落库草稿，startTransientSession
// 原地复用已有暂态（幂等，重复调用不重复创建）。
function ensureTransientSession(): void {
  if (!store.activeSession) void store.startTransientSession();
}

// P4b：分支切换联动右侧文件改动面板——changesStore 已在场（右栏改动 Tab 挂载 ChangesPanel）
// 时 refresh(true) 强制重拉（invalidateDiffs 绕过 F-5 同源守卫——分支已真实切换，旧列表与
// diff 缓存失效）；右栏不在场时 store 自身 watch 已覆盖。
function refreshChangesOnBranchSwitched(): void {
  void changesStore.refresh(true);
}

// P7（五项增强 2026-12-01）：当前有效草稿 scope——编辑态切 editScopeKey 复用底部主输入框
//（ZCode edit scope 语义）；退出编辑态回落 sessionId（原草稿无损恢复）。
const activeDraftScopeKey = computed<string>(() => {
  const sid = activeSessionId.value;
  if (sid) {
    const edit = composerEditStore.activeEdit(sid);
    if (edit) return edit.editScopeKey;
  }
  return sid;
});
const draftText = computed<string>({
  get: () => (activeDraftScopeKey.value ? draftStore.getText(activeDraftScopeKey.value) : ''),
  set: (v) => {
    if (activeDraftScopeKey.value) draftStore.setText(activeDraftScopeKey.value, v);
  },
});
const draftAttachments = computed<AttachmentSummary[]>(() =>
  activeDraftScopeKey.value ? draftStore.getAttachments(activeDraftScopeKey.value) : [],
);
// P7：当前编辑态句柄（activeEdit 在场 = 编辑态）。
const activeEdit = computed(() => (activeSessionId.value ? composerEditStore.activeEdit(activeSessionId.value) : undefined));
// R1-P1-01（round-001 B5 批）：附件暂存在飞计数——onPickAttachments/stageFiles 暂存段 ++/--
// 包裹。enterEditMode 的 draftBusy 真值面 = 暂存在飞 > 0 || 发送在飞 || 编辑提交在飞 ||
// invalid 降级发送准备在飞（R2-FE-P1-01，下方 invalidSendPreparing）
//（绝不读 sending.value——运行中回合不再阻止进入编辑态，TC18/TC19）。
const attachmentStagingCount = ref(0);

// P4（五项增强 2026-12-01）：发送路由与槽位 5 态（composer-ui 单源真值表）——
// 前台运行 = sending（渲染层 runningSessions 派生，主进程 turn_started/beginUserTurn 事件
// 驱动，同 U2/A2 既有快照面）；后台子任务/队列待执行 = 上方两组快照派生。handleSend 严格
// 按本路由分发（edit_submit/enqueue/steer/direct_send），UI 态（ChatInput title/steer-mode）
// 与实际分流同源防漂移。
// R1-P1-10（2026-12-03 round1 评审）：sendRoute/slotAction 均传 isEditingValidTarget——
// 编辑态合法目标走 edit_submit 优先路由与 send-ready 提交槽（旧缺参致编辑态槽位呈 abort
// 顶掉提交钮 / 编辑提交被误路由进队列）；槽位 UI 态（showAbortControl/:enqueue-mode/
// :steer-mode）统一以 slotAction 为单一真相源，旧 4 态 primaryAction 双真相源移除。
const sendRoute = computed(() => resolveComposerSendRoute({
  queueEnabled: queueEnabled.value,
  queueToggleOn: queueToggleOn.value,
  foregroundRunning: sending.value,
  hasRunningBackgroundTasks: hasRunningBackgroundTasks.value,
  hasQueuedOrCountdownTasks: hasQueuedOrCountdownTasks.value,
  hasDraftText: draftText.value.trim().length > 0,
  hasDraftAttachments: draftAttachments.value.length > 0,
  isEditingValidTarget: Boolean(activeEdit.value && !activeEdit.value.invalid),
}));
const slotAction = computed(() => resolveComposerSlotAction({
  queueEnabled: queueEnabled.value,
  queueToggleOn: queueToggleOn.value,
  foregroundRunning: sending.value,
  hasRunningBackgroundTasks: hasRunningBackgroundTasks.value,
  hasQueuedOrCountdownTasks: hasQueuedOrCountdownTasks.value,
  hasDraftText: draftText.value.trim().length > 0,
  hasDraftAttachments: draftAttachments.value.length > 0,
  isEditingValidTarget: Boolean(activeEdit.value && !activeEdit.value.invalid),
}));
const showAbortControl = computed(() => slotAction.value === 'abort');

// 拖放高亮：文件拖入聊天区时，给 .chat-composer 加一条临时 accent 描边（非常驻边框）。
const dragActive = ref(false);

// ChatInput 实例引用：粘贴混合剪贴板时，把文字插入 textarea 选区（图片进附件、文字不吞）。
const chatInputRef = ref<InstanceType<typeof ChatInput> | null>(null);

// 问题⑥：Esc 急停通道——sending 且无任何 Esc 消费者打开时按 Esc 立即中断（工具栏中断
// 按钮已改长按 1 秒，Esc 是急停补偿）。分层避让：交互弹窗/双 diff 弹窗/图片灯箱读各全局
// 单例状态；斜杠菜单/工具栏与选择器下拉/导出遮罩 v-if 才在 DOM，用选择器探测。桥接只读
// 会话不让桌面中断（中断由 IM 客户端 /stop 驱动）。
const interactionStore = useInteractionStore();
const filePreviewStore = usePreviewStore();
const { state: diffDialogState } = useDiffDialog();
const { state: toolDiffDialogState } = useToolDiffDialog();
const { state: imageLightboxState } = useImageLightbox();

function escConsumerOpen(): boolean {
  if (interactionStore.visibleRequestsForActiveSession.length > 0) return true;
  if (diffDialogState.value != null) return true;
  if (toolDiffDialogState.value != null) return true;
  if (imageLightboxState.value != null) return true;
  // 文件预览抽屉打开时 Esc 归抽屉（关闭预览），不触发会话急停（p2 抽屉自身已注册 1040 Esc 层）。
  if (filePreviewStore.open) return true;
  if (document.querySelector('.slash-menu')) return true;
  if (document.querySelector('.menu, .perm-menu, .tl-menu, .cascade')) return true;
  // P4b：Git 分支弹出层并入菜单探测（原选择器子串保留在前一行——hold-abort Section D 零冲突）。
  if (document.querySelector('.git-branch-menu')) return true;
  if (document.querySelector('.export-overlay')) return true;
  // F1（活动面板组）：后台任务输出弹窗在场时 Esc 归弹窗（弹窗自身 Esc 分支关闭+焦点还原
  // 并 preventDefault 是第一道让位），此处 DOM 探测为第二道兜底——覆盖两 window 监听注册
  // 顺序分叉，防 Esc 双吞（弹窗开 + 回合运行按 Esc 只关弹窗、不得中断回合）。与 slash-menu
  // 等探测同型（v-if 弹层同步派发期间仍在 DOM）。
  if (document.querySelector('.bg-output-mask')) return true;
  return false;
}

function onGlobalKeydown(e: KeyboardEvent): void {
  if (e.key !== 'Escape') return;
  // IME 组合态：中文输入法按 Esc 取消组词时 keydown 携真实 Escape 值冒泡（ChatInput N3 同款
  // 平台行为），不守卫会把「取消组词」误判成急停（review R1-P2）。
  if (e.isComposing || e.keyCode === 229) return;
  // defaultPrevented 让位覆盖「更早注册且会 preventDefault」的 window 消费者（InteractionPrompt
  // 等常驻 setup 注册者）；模型/思考选择器走 document 级监听先派发但不 preventDefault，真正
  // 兜底是下方 DOM 探测（v-if 弹层在同步派发期间仍在 DOM，关闭要到下一渲染 tick）。
  if (e.defaultPrevented) return;
  // P7/TC12：编辑态下 Escape 绝不退出编辑态、也绝不触发急停（ZCode：不支持 Esc 取消，
  // 只能点状态条「取消」）——空闲 no-op、运行中亦 no-op，编辑内容零丢失。
  if (activeSessionId.value && composerEditStore.activeEdit(activeSessionId.value)) return;
  if (!sending.value) return;
  if (!store.activeSession) return;
  if (bridgeLocked.value) return;
  if (escConsumerOpen()) return;
  void abort();
}

// P7/TC20：编辑期间产生新真实用户消息（队列出队/另一端发送）→ lastEditableUserMessageId
// 变化即 markInvalid：状态条立即切失效文案，发送降级为普通新消息（绝不误删中间消息）。
// R1-P2-07（round-001 B5 批）：监听源叠加 store.messagesLoading——switchSession 同步置
// loading=true 并清空 messages，A→B→A 快速切回时 loading 窗口内 latestUserId 短暂为 null，
// 旧实现据此把 A 的有效编辑态单向误置 invalid（不可逆损坏）。loading 为真或消息列表尚未
// 归属当前会话时一律跳过判定；加载完成后的真实 latestUserId 照常判定（真失效不漏标）。
watch(
  () => [store.messagesLoading, store.messages.filter((m) => !m.parentAgentId && m.role === 'user').at(-1)?.id ?? null] as const,
  ([messagesLoading, latestUserId]) => {
    const sid = activeSessionId.value;
    const edit = sid ? composerEditStore.activeEdit(sid) : undefined;
    if (!sid || !edit) return;
    if (messagesLoading) return;
    if (store.activeSession?.id !== sid) return;
    if (latestUserId !== edit.targetMessageId) {
      composerEditStore.markInvalid(sid);
    }
  },
);

onMounted(async () => {
  // V2：监听器须在首个 await 之前同步注册——否则 async 窗口内 onUnmounted 先行时
  // remove 为 no-op，await 返回后 add 照常执行，window 级监听器永久泄漏。
  window.addEventListener('keydown', onGlobalKeydown);
  await store.loadSessions();
  // 「网页访问」P1-5：列表就绪后恢复 web 上次的 active 会话（桌面模式内部 no-op）。
  await store.restoreWebActiveSession();
  // P4b：无会话（零历史/全部删除）自动进暂态居中可输入（01 §4.3）。
  ensureTransientSession();
  // p3/W2：markdown 文件链接解析基准挂载即同步一次（会话恢复后才准）；暂态会话 workingDir
  // 可能 null → 传 null 合法（相对路径文件链接不可点）。
  setFileLinkWorkspaceRoot(store.activeSession?.workingDir ?? null);
  // SA-4（P5 恢复接线）：启动/刷新（含 render-process-gone 自动 reload）后投影态恢复——
  // 与 web-bridge runRealignSequence 同两步：① running 概览（后台黄灯/计时；无 running 会话
  // 时为 no-op）；② active 为持久会话即拉细快照（applyRuntimeSnapshot 按长度规则采用；
  // R1-P1-05：不再要求命中 running 清单——空闲但带胶囊/驻留/任务卡的会话同样恢复）。
  // 快照 null（主进程无投影/附着态）时清理本地过期镜像。桌面模式 window.claudeLink 来自
  // preload，两方法同样可用。失败静默不阻断挂载。
  try {
    // R1-P3-01（round-002 修复）：请求前取驻留事件序号快照并透传——IPC 往返期间若
    // background_residency_changed 事件先到，迟到的概览/快照不再把事件结果覆盖回旧值。
    const residencySeq = store.residencySeqSnapshot();
    const overview = await window.claudeLink.getRunningOverview();
    store.applyRunningOverview(overview, residencySeq);
    const active = store.activeSession;
    if (active && !active.transient) {
      const snap = await window.claudeLink.getRuntimeSnapshot(active.id);
      if (snap) store.applyRuntimeSnapshot(snap, residencySeq);
      else store.clearProjectionMirrors(active.id, residencySeq);
    }
  } catch {
    // 投影恢复失败不致命
  }
  // P5：刷新/重挂载后翻译投影恢复（GET_STATE；状态源在主进程——translating 态译文块即时
  // 可见并继续增长；缺省 showingTranslation=true 重挂载即显示译文）。
  if (store.activeSession?.id) void translationStore.restore(store.activeSession.id);
  // 根因修复：监听已在 App.vue 全局注册，这里只刷新当前会话数据（重拉 messages）。
  store.refreshActiveSession();
  // 加载 Claude 计划快照（独立于手动排队 tasks 表）。
  if (store.activeSession?.id) planStore.loadPlan(store.activeSession.id);
  // A3 恢复门（00 行为规范 A3-1）：启动/刷新后、用户可输入前完成一次主进程队列概览拉取。
  // 置于挂载链末尾：不阻塞消息刷新等既有恢复链；输入框禁用由 chatInputDisabled 响应式接管。
  if (store.activeSession?.id) await taskStore.ensureOverviewReady(store.activeSession.id);
});

// 切换会话时清掉上一会话残留的错误横幅与提示、复位拖放态与计数（草稿视图由 computed 自动切换）。
watch(
  () => store.activeSession?.id,
  (newId) => {
    // P2-10（2026-11-27 review round1）→ R2-P2-4（2026-11-28 review round2）修订：两个流式追译
    // throttle 的切会话 cancel 由上方 flush:'sync' watch 同步先行——同组件 watcher 同 job.id 时
    // pre 队列按触发到达序，sync watch 完全绕过队列，先于一切 pre job 执行（详见上方 :97-100 注）。
    // 两个流式 watch 的 sid !== prevSid 分支 cancel 双保险语义不变。
    error.value = null;
    notice.value = null;
    dragActive.value = false;
    dragCounter = 0;
    // 切换会话时加载该会话的 Claude 计划快照。
    if (newId) planStore.loadPlan(newId);
    // P5：切会话恢复该会话翻译投影（主进程继续跑的翻译切回即见最新状态）。
    if (newId) void translationStore.restore(newId);
    // A3 恢复门：切会话对新会话重入门（per-session 键，已过门幂等早退）。
    if (newId) void taskStore.ensureOverviewReady(newId);
  },
);

// P4b：删除最后一个会话（删除确认中/页面卸载不触发——activeSession 置 null 只由删除/切走
// 路径产生）自动回暂态居中草稿态（01 §4.3 watch 分支）。
watch(
  () => store.activeSession,
  (s) => {
    if (!s && !bridgeLocked.value) void store.startTransientSession();
  },
);
// p3/W2：workingDir 变化（切换会话/更换工作区）时同步 markdown.ts 模块级单例，
// 相对路径文件链接始终以当前会话工作区为解析基准。
watch(
  () => store.activeSession?.workingDir,
  (dir) => setFileLinkWorkspaceRoot(dir ?? null),
);

onUnmounted(() => {
  if (noticeTimer) clearTimeout(noticeTimer);
  window.removeEventListener('keydown', onGlobalKeydown);
  // P5：流式跟随计时器清防泄漏；P3（2026-11-27）：改 throttle.cancel()（挂起定时器 + 脏位全清）。
  streamFollowThrottle.cancel();
  thinkingFollowThrottle.cancel();
});

// 工作空间必选：Claude Code 基于某目录运行，未选工作空间禁止发送。
function ensureWorkspace(): boolean {
  if (store.activeSession?.workingDir) return true;
  showNotice('请先在底部选择「工作空间」目录，才能运行 Claude Code。');
  return false;
}

// R1-P2-12（round-001 B5 批）：暂存孤儿清理——await 期间编辑态退出/切换或会话切换时，
// 逐个删除本次暂存的真实 draft 行 + 物理文件（尽力而为），绝不写入任何草稿桶。
async function cleanupOrphanStaged(sessionId: string, ids: string[]): Promise<void> {
  for (const id of ids) {
    await window.claudeLink.removeDraftAttachment(sessionId, id).catch(() => { /* 尽力而为 */ });
  }
}

// 文件选择器：渲染层自绘选择器选文件 → 主进程 stageAttachmentPaths 暂存到 userData → 加入草稿（computed 自动刷新视图）。
// 选文件只需暂存，不要求工作空间（与拖放/粘贴一致）；工作空间在发送时才校验。
async function onPickAttachments() {
  if (!store.activeSession) return;
  if (bridgeLocked.value) return;
  const sessionId = store.activeSession.id;
  // R1-P2-12（round-001 B5 批）：首个 await 前捕获目标 scope 与发起时编辑态身份——await 返回后
  // 依捕获值校验，绝不读活 activeDraftScopeKey（取消编辑/切会话窗口内附件串桶的根因）。
  const targetScopeKey = activeDraftScopeKey.value || sessionId;
  const startedEditScopeKey = composerEditStore.activeEdit(sessionId)?.editScopeKey ?? null;
  // R1-P1-01：暂存窗口计数（finally 归零）——上传中 enterEditMode 以 draftBusy 拒绝。
  attachmentStagingCount.value++;
  try {
    // 自绘选择器（open-file 不过滤扩展名，仅标题提示；上限/大小校验仍在主进程，文案不变）。
    const r = await fsPickerStore.openFilePicker({ mode: 'open-file', title: '选择附件（图片 / 文档 / 文件）', multiSelect: true });
    if (!r || r.kind !== 'files' || r.paths.length === 0) return; // 取消/空选不动草稿
    const { attachments, errors } = await window.claudeLink.stageAttachmentPaths(sessionId, r.paths);
    // R1-P2-12：scope 漂移守卫——编辑态退出/切换到别的目标、或会话已切走时，本次暂存即孤儿：
    // 清理后返回，绝不写入 sessionId 原草稿或新切换会话/新编辑目标的桶。
    const drifted =
      (activeDraftScopeKey.value || sessionId) !== targetScopeKey ||
      (composerEditStore.activeEdit(sessionId)?.editScopeKey ?? null) !== startedEditScopeKey ||
      store.activeSession?.id !== sessionId;
    if (drifted) {
      if (attachments.length > 0) void cleanupOrphanStaged(sessionId, attachments.map((a) => a.id));
      return;
    }
    // ——以下与原实现逐行相同——hb13-v B10.2 超上限被拒项弹 notice。
    // P7：暂存 IPC 仍传真实 sessionId；入桶挂捕获的 targetScopeKey（编辑态 editScopeKey 桶）。
    const rejected = attachments.length > 0 ? draftStore.addAttachments(targetScopeKey, attachments) : [];
    // 部分失败：成功项已入草稿，失败项集中提示（错误文案来自主进程业务校验，不含内部路径）。
    if (errors.length > 0) {
      showNotice(`部分文件未能添加：${errors.map((err) => `${err.filename}：${err.message}`).join('；')}`);
    }
    if (rejected.length > 0) {
      showNotice(`最多添加 10 个附件，已忽略：${rejected.map((a) => a.filename).join('、')}`);
    }
  } catch (e) {
    showNotice(e instanceof Error ? e.message : '添加文件失败');
  } finally {
    attachmentStagingCount.value--;
  }
}

// 粘贴/拖放：把 File 字节经 stageAttachmentBytes 暂存（不把 bytes 放进长期 state）。
async function stageFiles(files: File[]) {
  if (!store.activeSession || files.length === 0) return;
  if (bridgeLocked.value) return;
  const sessionId = store.activeSession.id;
  // R1-P2-12（round-001 B5 批）：首个 await 前捕获目标 scope 与发起时编辑态身份（同 onPickAttachments）。
  const targetScopeKey = activeDraftScopeKey.value || sessionId;
  const startedEditScopeKey = composerEditStore.activeEdit(sessionId)?.editScopeKey ?? null;
  // A11（D08-F1）：暂存前余量预检——「已有草稿 + 本批文件」三约束（数量 10 / 总预算
  // 50MiB 图片按编码后计 / 单项限额）组合裁定，超量项不发起暂存 IPC，杜绝「先落盘后
  // 裁剪」产生的不可见草稿滞留。kind 按 MIME 近似（draftQuotaKindFromMime），权威校验
  // 在主进程 stageAttachment（同样先于落盘）。accepted/rejected 元素引用传入对象，
  // 据引用相等映射回原 File。
  // P7：编辑态余量基数 = 当前 scope 桶剔除原附件副本（draftQuotaCounted，与后端
  // listDraftQuotaItems 仅数 draft 行同口径）；桶挂捕获的 targetScopeKey（编辑态 editScopeKey）。
  const incoming = files.map((f) => ({
    file: f,
    quota: { filename: f.name?.trim() || '附件', kind: draftQuotaKindFromMime(f.type), sizeBytes: f.size } as DraftQuotaItem,
  }));
  const decision = filterDraftAttachmentsByQuota(draftQuotaCounted.value, incoming.map((i) => i.quota));
  const acceptedSet = new Set(decision.accepted);
  const filesToStage = incoming.filter((i) => acceptedSet.has(i.quota)).map((i) => i.file);
  if (decision.rejected.length > 0) {
    showNotice(`附件余量不足，已忽略：${decision.rejected.map((r) => `${r.item.filename}（${r.reason}）`).join('、')}`);
  }
  // R1-P1-01：暂存窗口计数（finally 归零）。
  attachmentStagingCount.value++;
  const failures: string[] = [];
  const staged: AttachmentSummary[] = [];
  try {
    for (const file of filesToStage) {
      try {
        // P1-7：读 bytes 前按 size 早退（与主进程 ATTACHMENT_READ_GUARD_BYTES 同阈值，
        // 渲染层不 import 主进程模块故本地镜像；精确 10/30MiB 区分仍由主进程校验裁定）。
        if (file.size > 32 * 1024 * 1024) {
          failures.push(`${file.name || '附件'}：文件超过 30 MiB 上限。`);
          continue;
        }
        const buf = await file.arrayBuffer();
        const summary = await window.claudeLink.stageAttachmentBytes({
          sessionId,
          // 截图粘贴等场景 file.name 可能为空：按 MIME 推一个兜底名（主进程仍会安全化）。
          filename: file.name?.trim() || (file.type ? `paste.${file.type.split('/')[1] ?? 'bin'}` : 'attachment'),
          mimeType: file.type,
          bytes: new Uint8Array(buf),
        });
        staged.push(summary);
      } catch (e) {
        failures.push(`${file.name || '附件'}：${e instanceof Error ? e.message : '暂存失败'}`);
      }
    }
    // R1-P2-12：scope 漂移守卫——await 返回后编辑态退出/切换或会话已切走时，本次暂存即孤儿：
    // 逐个清理后返回，绝不写入 sessionId 原草稿或新切换会话/新编辑目标的桶。
    const drifted =
      (activeDraftScopeKey.value || sessionId) !== targetScopeKey ||
      (composerEditStore.activeEdit(sessionId)?.editScopeKey ?? null) !== startedEditScopeKey ||
      store.activeSession?.id !== sessionId;
    if (drifted) {
      if (staged.length > 0) void cleanupOrphanStaged(sessionId, staged.map((a) => a.id));
      return;
    }
    // hb13-v B10.2：超上限被拒项弹 notice（draftStore 返回被拒摘要，不再静默丢弃）。
    // P7：入桶挂捕获的 targetScopeKey（编辑态 editScopeKey 桶；原 sessionId 草稿桶零触碰）。
    const rejected = staged.length > 0 ? draftStore.addAttachments(targetScopeKey, staged) : [];
    if (rejected.length > 0) {
      showNotice(`最多添加 10 个附件，已忽略：${rejected.map((a) => a.filename).join('、')}`);
    }
  } finally {
    attachmentStagingCount.value--;
  }
  if (failures.length > 0) {
    showNotice(`部分文件未能添加：${failures.join('；')}`);
  }
}

// 文件拖放：绑在 .chat-page 容器（落点覆盖消息列表/附件区/输入卡片），不依赖 textarea 焦点。
// 全局 dragover/drop 兜底已在 App.vue 注册（仅对含 Files 类型的拖放 preventDefault，
// 防窗口被导航到 file:///；文本拖放保留默认行为）。这里只做业务消费：对 Files 类型 preventDefault 并高亮。
function hasFileDrag(e: DragEvent): boolean {
  return Array.from(e.dataTransfer?.types ?? []).includes('Files');
}
let dragCounter = 0;
function onPageDragEnter(e: DragEvent): void {
  if (!hasFileDrag(e) || !store.activeSession) return;
  if (bridgeLocked.value) return;
  e.preventDefault();
  dragCounter += 1;
  dragActive.value = true;
}
function onPageDragOver(e: DragEvent): void {
  if (!hasFileDrag(e) || !store.activeSession) return;
  e.preventDefault();
}
function onPageDragLeave(_e: DragEvent): void {
  // 不用 hasFileDrag 守卫：Chromium 离开窗口的那次 dragleave 可能不带 Files types，
  // 守卫会致计数永不归零、高亮卡死。只有 Files 的 enter 才加计数，这里无条件减。
  dragCounter -= 1;
  if (dragCounter <= 0) {
    dragCounter = 0;
    dragActive.value = false;
  }
}
function onPageDrop(e: DragEvent): void {
  if (!hasFileDrag(e)) return;
  e.preventDefault();
  dragCounter = 0;
  dragActive.value = false;
  if (!store.activeSession) {
    showNotice('请先选择或创建一个会话，再添加文件。');
    return;
  }
  const files = Array.from(e.dataTransfer?.files ?? []);
  if (files.length > 0) void stageFiles(files);
}

// 粘贴：容器级（不依赖 textarea 焦点）；截取所有 file 项交主进程校验（图片/文件均可）。
// 无 file 项时不 preventDefault，剪贴板文本继续透传到 textarea。
function onPagePaste(e: ClipboardEvent): void {
  if (!store.activeSession) return;
  const items = e.clipboardData?.items;
  if (!items) return;
  const files: File[] = [];
  for (const item of items) {
    if (item.kind === 'file') {
      const file = item.getAsFile();
      if (file) files.push(file);
    }
  }
  if (files.length > 0) {
    e.preventDefault();
    void stageFiles(files);
    // 同一次剪贴板里的文字也要保留：图片进附件，文字仍插入 textarea，避免被图片处理器吞掉。
    const text = e.clipboardData?.getData('text/plain') ?? '';
    if (text) chatInputRef.value?.insertTextAtSelection(text);
  }
}

// 统一构造发送载荷；按队列状态路由两条路径（入队/直发，见 handleSend v3 两路收敛）。仅主进程成功接受才清草稿，失败保留以供重试。
function buildPayload(): ChatSendPayload | null {
  if (!activeSessionId.value) return null;
  const text = draftText.value.trim();
  const attachmentIds = draftAttachments.value.map((a) => a.id);
  if (!text && attachmentIds.length === 0) return null;
  return { text, attachmentIds, clientMessageId: crypto.randomUUID() };
}

// ── P7（五项增强 2026-12-01）：编辑态提交（editLastUserMessage 通道）──────────────
// payload 组装（02-impl-design §3-P7-B）：kept = 编辑 scope 中仍保留的原消息固有附件；
// newDraft = 编辑态新上传的草稿附件；ordered = composer 当前完整有序附件集；
// workspaceMode 由 ComposerEditBar 的提交按钮区分（对话重置 vs 对话+文件重置）。
let editSubmitInflight = false;
async function handleEditSubmit(workspaceMode: 'chat_only' | 'rewind'): Promise<void> {
  const sid = activeSessionId.value;
  const edit = activeEdit.value;
  if (!sid || !edit || editSubmitInflight) return;
  if (bridgeLocked.value) return;
  if (!ensureWorkspace()) return;
  const scopeAtts = draftStore.getAttachments(edit.editScopeKey);
  const originalSet = new Set(edit.originalAttachmentIds);
  const orderedIds = scopeAtts.map((a) => a.id);
  const keptOriginalAttachmentIds = orderedIds.filter((id) => originalSet.has(id));
  const newDraftAttachmentIds = orderedIds.filter((id) => !originalSet.has(id));
  const text = draftStore.getText(edit.editScopeKey) ?? '';
  if (!text.trim() && orderedIds.length === 0) {
    showNotice('请输入文字或添加附件后再发送。');
    return;
  }
  editSubmitInflight = true;
  try {
    const result = await window.claudeLink.editLastUserMessage(sid, {
      targetMessageId: edit.targetMessageId,
      text,
      keptOriginalAttachmentIds,
      newDraftAttachmentIds,
      orderedAttachmentIds: orderedIds,
      workspaceMode,
      providerOverride: edit.editConfig.providerOverride,
      modelOverride: edit.editConfig.modelOverride,
      thinkingLevel: edit.editConfig.thinkingLevel,
      permissionMode: edit.editConfig.permissionMode,
      clientMessageId: crypto.randomUUID(),
    });
    if (result.ok) {
      // 成功：丢弃 editScopeKey（不删已提交附件）——原草稿恢复、工具栏保留新配置（TC10）。
      composerEditStore.finishEditSuccess(sid);
    } else if (result.code === 'TARGET_STALE') {
      // 目标失效（TC20）：保持编辑态降级——状态条已由 lastEditableUserMessageId watch 切失效态；
      // 用户可直接点发送走普通新消息路径。
      composerEditStore.markInvalid(sid);
      showNotice(result.message);
    } else {
      // REWIND_FAILED / FORK_FAILED / SEND_FAILED / VALIDATION_FAILED：保持编辑态提示原因
      //（TC17：rewind 失败绝不静默丢对话；编辑态与历史 100% 保留）。
      showNotice(result.message);
    }
  } catch (e) {
    showNotice(e instanceof Error ? e.message : '编辑重发失败');
  } finally {
    editSubmitInflight = false;
  }
}

// 编辑态下点主发送槽（invalid 降级普通新消息 / 正常态走编辑提交 chat_only）。
// R1-P1-12（round-001 B5 批）：invalid 降级发送三步收口——① editConfig 相对当前会话的变更
// 写回 sessionStore.setActiveSession* 通道（工具栏三项配置不再静默丢弃）；② 编辑 scope 中仍
// 保留的原消息固有附件（status='message' 真值行）经 cloneMessageAttachments 克隆为可发送
// draft 副本（CHAT_SEND assertAttachmentsReadyForSend 拒收 message 态）；③ 成功路径交
// handleSend({ fromInvalidEdit })：finishEditSuccess 退出编辑态 + sessionId 原暂存草稿
// 100% 保留（绝不 clearAfterAccepted）。
// R2-FE-P1-01（round-002）：降级发送链路并发/漂移双守卫——
// ① 入口四连互斥（sendInflight/editSubmitInflight/invalidSendPreparing/bridgeLocked）+
//   ensureWorkspace + buildPayload 前置校验：重复点击/重入/桥接只读/未选工作空间/空草稿一律早退；
// ② invalidSendPreparing 独立在途标志（并入 enterEditMode.draftBusy 真值面：准备期间禁止再入
//   编辑态），try/finally 包裹准备阶段直至交接 handleSend——任何早退/异常路径标志必归零；
// ③ 每个 await 之后漂移检查（会话切走 / 编辑态退出或换目标）：本次 cloneRes.created 全量孤儿
//   清理后直接 return——绝不写回 draftStore、绝不交接 handleSend。
let invalidSendPreparing = false;
// B-1（round-001 review）：配置写回段漂移判式单源——三个 setter 各 await 后的逐点守卫与本段
// 末尾守卫①共用同一判式（判式字面收拢单点，守卫①/②原字面保持不变）。漂移 = 会话已切走
//（activeSession.id ≠ 发起时 sid）或编辑态已退出/换目标（activeEdit(sid)?.editScopeKey ≠
// 发起时 scopeKey）；判式与守卫①/②完全同式。
function editRouteDrifted(sid: string, scopeKey: string): boolean {
  return (
    store.activeSession?.id !== sid ||
    composerEditStore.activeEdit(sid)?.editScopeKey !== scopeKey
  );
}
async function handleEditRouteSend(): Promise<void> {
  const sid = activeSessionId.value;
  const edit = activeEdit.value;
  if (!sid || !edit) return;
  if (edit.invalid) {
    if (sendInflight || editSubmitInflight || invalidSendPreparing || bridgeLocked.value) return;
    if (!ensureWorkspace()) return;
    if (!buildPayload()) return;
    invalidSendPreparing = true;
    try {
      // ① 配置写回（仅写相对当前会话有变更的字段；sessionStore setter 通道写 DB 会话行）。
      const session = store.activeSession;
      if (session && session.id === sid) {
        const cfg = edit.editConfig;
        if ((session.providerOverride ?? null) !== cfg.providerOverride || (session.modelOverride ?? null) !== cfg.modelOverride) {
          await store.setActiveSessionProviderModel(cfg.providerOverride, cfg.modelOverride);
          // B-1：setter await 往返内切走会话/编辑态漂移即中止（此时 cloneRes 未创建，无需清理附件）。
          if (editRouteDrifted(sid, edit.editScopeKey)) return;
        }
        if ((session.thinkingLevel ?? null) !== cfg.thinkingLevel) {
          await store.setActiveSessionThinkingLevel(cfg.thinkingLevel);
          if (editRouteDrifted(sid, edit.editScopeKey)) return;
        }
        if ((session.permissionMode ?? null) !== cfg.permissionMode) {
          await store.setActiveSessionPermissionMode(cfg.permissionMode);
          if (editRouteDrifted(sid, edit.editScopeKey)) return;
        }
      }
      // ①-尾：await 间隙漂移守卫——会话已切走或编辑态已退出/换目标时本次降级发送即刻作废。
      if (
        store.activeSession?.id !== sid ||
        composerEditStore.activeEdit(sid)?.editScopeKey !== edit.editScopeKey
      ) {
        return;
      }
      // ② 原消息固有附件克隆：编辑 scope 中仍保留的 original 逐个映射到克隆副本（同名依序消费）；
      //    用户已移除的 original 不占克隆（多余副本即孤儿，立即清理）。克隆不全 → 提示并中止发送
      //   （编辑态与桶原样保留，绝不静默丢用户保留的附件）。
      const bucketAtts = draftStore.getAttachments(edit.editScopeKey) ?? [];
      const originalsInBucket = bucketAtts.filter((a) => edit.originalAttachmentIds.includes(a.id));
      if (originalsInBucket.length > 0) {
        let cloneRes: { created: AttachmentSummary[]; rejected: Array<{ filename: string; reason: string }> };
        try {
          cloneRes = await window.claudeLink.cloneMessageAttachments(sid, edit.targetMessageId);
        } catch (e) {
          showNotice(`原消息附件恢复失败：${e instanceof Error ? e.message : '请稍后重试'}`);
          return;
        }
        // ②-尾：克隆 await 返回后同款漂移守卫——已克隆副本全量孤儿清理（draft 行 + 物理文件
        //   尽力而为删除），绝不写回 draftStore、绝不交接 handleSend。
        if (
          store.activeSession?.id !== sid ||
          composerEditStore.activeEdit(sid)?.editScopeKey !== edit.editScopeKey
        ) {
          void cleanupOrphanStaged(sid, cloneRes.created.map((a) => a.id));
          return;
        }
        const cloneBuckets = new Map<string, AttachmentSummary[]>();
        for (const c of cloneRes.created) {
          const list = cloneBuckets.get(c.filename) ?? [];
          list.push(c);
          cloneBuckets.set(c.filename, list);
        }
        const replacement = new Map<string, AttachmentSummary>();
        let cloneShort = false;
        for (const o of originalsInBucket) {
          const list = cloneBuckets.get(o.filename);
          const hit = list && list.length > 0 ? list.shift() : undefined;
          if (hit) replacement.set(o.id, hit);
          else { cloneShort = true; break; }
        }
        // R2-FE-P2-01：克隆不全 → 整批克隆副本（含已被 replacement 认领的）全量孤儿清理后中止
        //   发送——发送已取消，任何克隆副本留在 SQLite + 磁盘都是孤儿（挤占草稿配额）；仅
        //   !cloneShort 才继续清理剩余 stray 并把桶内 message 态附件替换为克隆 draft 副本。
        if (cloneShort) {
          void cleanupOrphanStaged(sid, cloneRes.created.map((a) => a.id));
          showNotice(`部分保留附件恢复失败（${cloneRes.rejected.map((r) => r.filename).join('、') || '配额不足'}），发送已取消`);
          return;
        }
        // 克隆副本清点后仍无人认领 = 用户已移除的原附件副本 → 孤儿清理。
        const stray: AttachmentSummary[] = [];
        for (const list of cloneBuckets.values()) stray.push(...list);
        if (stray.length > 0) void cleanupOrphanStaged(sid, stray.map((a) => a.id));
        // 桶内原 message 态附件替换为克隆 draft 副本（保持用户编排顺序；其余新附件原位不动）。
        draftStore.attachmentsBySession[edit.editScopeKey] = bucketAtts.map((a) => replacement.get(a.id) ?? a);
      }
      // ③ 降级发送（成功路径由 handleSend fromInvalidEdit 分支收口编辑态）。
      await handleSend({ fromInvalidEdit: true });
    } finally {
      invalidSendPreparing = false;
    }
    return;
  }
  await handleEditSubmit('chat_only');
}

// ── P7：编辑态附件移除捕获拦截 + 附件暂存 scope 对齐 ──────────────────────────
// 计划 §3.3-P7「保留旧附件零拷贝复用」+ 02-impl-design §3-P7-C4：编辑态下「移除草稿附件」
// 属 activeDraftScopeKey 工作面——原消息固有附件（后端 status='message' 真值行）仅从前端
// editScopeKey 桶数组移除、绝不调 removeDraftAttachment（后端会拒绝且误删语义；TC11 原附件
// 100% 完好）；编辑态新上传临时附件（真实 draft 行）走常规删盘。AttachmentDraftList 内部
// 处理器面向 sessionId 桶（P7 之前形态，正常态零改动），编辑态在此捕获段先于其触发：
// stopPropagation + preventDefault 后按 .att-card DOM 序 ↔ draftAttachments（= editScopeKey
// 桶序，v-for 遍历 props.attachments 确定性对应）索引映射定位目标附件。
function onAttachmentAreaClickCapture(e: MouseEvent): void {
  const edit = activeEdit.value;
  const sid = activeSessionId.value;
  if (!edit || !sid) return;
  const target = e.target as HTMLElement | null;
  const removeBtn = target?.closest('.att-card__remove');
  if (!removeBtn) return;
  const card = removeBtn.closest('.att-card') as HTMLElement | null;
  const listEl = removeBtn.closest('.attachment-draft-list');
  if (!card || !listEl) return;
  const idx = Array.from(listEl.querySelectorAll(':scope > .att-card')).indexOf(card);
  const att = draftAttachments.value[idx];
  if (!att) return;
  e.stopPropagation();
  e.preventDefault();
  const list = draftStore.getAttachments(edit.editScopeKey);
  // 直接写 scope 桶（draft-store 无 scope 化移除 action；响应式赋值视图即时刷新）。
  draftStore.attachmentsBySession[edit.editScopeKey] = list.filter((a) => a.id !== att.id);
  if (!edit.originalAttachmentIds.includes(att.id)) {
    // 新上传临时附件：真实 draft 行 + 物理文件一并清理（失败提示不阻塞——桶内已移除）。
    void window.claudeLink.removeDraftAttachment(sid, att.id).catch(() => {
      showNotice(`移除附件「${att.filename}」失败`);
    });
  }
}

// 编辑态附件余量基数：剔除原消息固有附件副本（后端 status='message' 不占草稿配额；
// listDraftQuotaItems 同口径仅数 draft 行），防副本挤占上传余量提前误拒。
const draftQuotaCounted = computed<AttachmentSummary[]>(() => {
  const list = draftAttachments.value;
  const edit = activeEdit.value;
  if (!edit) return list;
  return list.filter((a) => !edit.originalAttachmentIds.includes(a.id));
});

// 进入编辑态（MessageBubble「编辑」钮 → MessageList emit）。
function enterEditMode(message: RenderableMessage): void {
  const session = store.activeSession;
  if (!session) return;
  if (bridgeLocked.value) return;
  // TC18/R1-P1-01（round-001 B5 批）：draftBusy 仅取「附件暂存在飞 || 发送在飞 || 编辑提交在飞
  // || invalid 降级发送准备在飞」——与 sending.value 彻底解耦（运行中回合直接点编辑由后端步骤
  // 2 自动停稳承接，TC18/TC19）。R2-FE-P1-01：invalidSendPreparing 并入，降级发送准备窗口内
  // 禁止再进入编辑态（防准备链路与新编辑态互踩）。
  const draftBusy = attachmentStagingCount.value > 0 || sendInflight || editSubmitInflight || invalidSendPreparing;
  const r = composerEditStore.enterEdit(session, message, { draftBusy });
  if (!r.ok) {
    showNotice(r.reason);
    return;
  }
  // 一帧回填后聚焦输入框（ZCode：载入即聚焦）。
  void nextTick(() => chatInputRef.value?.focus());
}

// 取消编辑（ComposerEditBar「取消」）：恢复原草稿/原配置，仅清理编辑态新上传临时附件。
function cancelEditMode(): void {
  const sid = activeSessionId.value;
  if (!sid) return;
  composerEditStore.cancelEdit(sid);
  void nextTick(() => chatInputRef.value?.focus());
}

// 发送重入锁：textarea 的 disabled prop 下一 tick 才生效，同 tick 内的二次 Enter 会重入；
// buildPayload 每次新 clientMessageId、主进程不去重 → 双发。inflight 在 await 期间挡重入。
let sendInflight = false;
async function handleSend(opts: { fromInvalidEdit?: boolean } = {}) {
  if (!store.activeSession) return;
  if (bridgeLocked.value) return;
  if (sendInflight) return;
  if (!ensureWorkspace()) return;
  const payload = buildPayload();
  if (!payload) return;

  // P4（五项增强 2026-12-01）：发送路由严格委托 composer-ui 单源真值表
  // resolveComposerSendRoute（上方 sendRoute computed 同一派生面）——
  //  - edit_submit：编辑重发提交（P7 编辑条提交走 sendMessage 直发，不经队列不经引导）；
  //  - enqueue：队列亮且三条件任一成立（前台忙 [a] / 后台子任务未结 [b] / 队列已有
  //    pending 或 countdown [c]）→ TASK_ADD 全链（附件、暂态物化、tasks_changed 反馈）；
  //  - steer：队列未亮且前台忙 → P5 中途引导（CHAT_STEER，不打断当前回合）；
  //  - direct_send：其余（队列亮三项全空闲的「上个任务已完整做完」、队列未亮空闲）→ 直发。
  //  - disabled：无草稿（buildPayload 已拦，防御分支）。
  const route = sendRoute.value;
  if (route === 'disabled') return;

  sendInflight = true;
  const sessionId = store.activeSession.id;
  let ok = false;
  let queued = false;

  try {
    // 复审 R2 前端 M-1（round-002）：当前调用图不可达（编辑态走 handleEditRouteSend；
    // invalid 降级时 isEditingValidTarget=false，sendRoute 不返回 edit_submit）——
    // 防路由表未来扩调用面，防御分支保留不删（P4/P7 关键路由区最小影响面）。
    if (route === 'edit_submit') {
      ok = await sendMessage(payload);
    } else if (route === 'enqueue') {
      ok = await taskStore.addTask(sessionId, payload);
      queued = ok;
    } else if (route === 'steer') {
      ok = await steerMessage(sessionId, payload);
    } else {
      // direct_send（默认分支：单源路由枚举外无值）
      ok = await sendMessage(payload);
    }
  } finally {
    sendInflight = false;
  }

  if (ok) {
    if (opts.fromInvalidEdit) {
      // R1-P1-12③（round-001 B5 批）：失效降级发送成功——退出编辑态（丢弃 editScopeKey，
      // 提交内容已作为新消息/任务落库），sessionId 原暂存草稿 100% 保留（绝不调
      // draftStore.clearAfterAccepted(sessionId) 销毁原草稿桶——TC20 回归）。
      composerEditStore.finishEditSuccess(sessionId);
    } else {
      draftStore.clearAfterAccepted(sessionId);
    }
    if (queued) {
      // B3（D09-F7）：入队成功即时反馈——草稿清空后消息要到出队执行才出现在聊天流，
      // 无反馈易被误读为「消息丢了」。ETA 与任务卡同源（taskEtaText 纯函数，
      // 口径对齐 TaskQueuePanel.etaFor；addTask 返回即整体替换 tasks，末位即刚入队任务）。
      const runnable = taskStore.tasks.filter((t) => !t.paused);
      const eta = taskEtaText({ paused: false }, {
        status: taskStore.queueState.status,
        countdownRemaining: taskStore.queueState.countdownRemaining,
        intervalSeconds: taskStore.queueState.intervalSeconds ?? resolveQueueDelaySeconds(configStore.config.taskDelayMinutes),
        runnableIndex: runnable.length - 1,
      });
      showNotice(`已加入队列${eta ? `，${eta}` : ''}`);
    }
  } else {
    // 失败：保留文字与附件草稿；错误横幅由 error / taskStore.error 承载，这里补一条 notice 兜底。
    const msg = taskStore.error || error.value;
    if (msg) showNotice(msg);
  }
}

// 异步发送失败（provider 拒图等）后「重新编辑发送」：从历史消息克隆附件为新草稿 + 回填文字，
// 清错误交给用户改模型/编辑后手动发送（新 clientMessageId）。不自动重发、不切模型。
async function retryLastFailed() {
  const last = lastFailedCurrent.value;
  const sessionId = store.activeSession?.id;
  if (!last || !sessionId) return;
  // 文字回填独立于附件恢复：即使附件恢复失败或无附件，也先把文字放回草稿。
  if (last.content) draftStore.setText(sessionId, last.content);
  let recovered = 0;
  try {
    // A11（D08-F1）：克隆返回 { created, rejected }——余量预检拒掉的附件不落盘、
    // 以名单返回（D08-F12 返回值丢弃缺口顺带修复：rejected 弹 notice 而非静默）。
    const result = await window.claudeLink.cloneMessageAttachments(sessionId, last.id);
    recovered = result.created.length;
    if (recovered > 0) draftStore.addAttachments(sessionId, result.created);
    if (result.rejected.length > 0) {
      showNotice(`部分附件超限未恢复：${result.rejected.map((r) => r.filename).join('、')}`);
    }
  } catch (e) {
    showNotice(`附件恢复失败：${e instanceof Error ? e.message : String(e)}`);
  }
  error.value = null;
  delete lastFailedBySession.value[sessionId];
  if (recovered === 0 && !last.content) {
    showNotice('该消息没有可恢复的文字或附件');
  }
}

async function handleCompress() {
  if (!store.activeSession) return;
  if (bridgeLocked.value) return;
  if (!ensureWorkspace()) return;
  // /compact 不携带附件，独立 payload；成功后不清草稿（压缩命令语义）。
  await sendMessage({ text: '/compact', attachmentIds: [], clientMessageId: crypto.randomUUID() });
}

function handleNewSession() {
  // 新会话延迟持久化：不落库，进入/回到暂态草稿（已有暂态则原地复用，内容保留）。
  store.startTransientSession();
}
</script>

<template>
  <section
    class="chat-page"
    :class="{ 'chat-page--centered': isCenteredEmpty }"
    @dragenter="onPageDragEnter"
    @dragover="onPageDragOver"
    @dragleave="onPageDragLeave"
    @drop="onPageDrop"
    @paste="onPagePaste"
  >
    <template v-if="store.activeSession">
      <!-- P4b：MessageList 改 v-show 门控（同一实例不卸载重挂——居中态首条消息提交瞬间
           isCenteredEmpty 翻 false，会话框/消息列表均不重建，保焦点与 IME 组合态）。 -->
      <div class="chat-stage">
        <MessageList v-show="!isCenteredEmpty" :messages="store.messages" :streaming-content="displayContent" :streaming-thinking="displayThinking" :streaming-tool="displayTool" :sending="sending" @edit-message="enterEditMode" @focus-composer="() => chatInputRef?.focus()" />

        <!-- P4b：居中欢迎抬头（纯展示不阻断输入；有历史消息/发送中绝不出现——P4-N5）。
             P1 瘦身：仅主标题 h1（原型 option-a-zcode-native-v2.html L1065-1067 1:1），
             目录信息由顶栏 ComposerWorkspaceBar 承担，旧副标题与目录摘要文案行已移除。 -->
        <div v-if="isCenteredEmpty" class="chat-welcome">
          <h1 class="chat-welcome__title">有什么我可以帮你的？</h1>
        </div>
        <ExportImageOverlay />

        <div v-if="notice" class="notice">
          <span>⚠️ {{ notice }}</span>
        </div>
        <div v-if="error" class="chat-error">
          <span>❌ {{ error }}<button v-if="lastFailedCurrent" type="button" class="chat-error__retry" @click="retryLastFailed">重新编辑发送</button></span>
        </div>

        <!-- A3 队列状态轻量指示（桌面/网页一致；数据源=taskStore 权威投影，随 QUEUE_EVENT 增量更新） -->
        <div v-if="queueStatusLine" class="queue-strip" role="status" data-testid="queue-status-strip">
          <span v-if="queueStatusLine.kind === 'countdown'" class="queue-strip__bar">
            <i :style="{ width: queueStatusLine.percent + '%' }"></i>
          </span>
          <span :class="['queue-strip__text', { 'queue-strip__text--warn': queueStatusLine.warn }]">{{ queueStatusLine.text }}</span>
        </div>
        <!-- P6：待桥接思考摘要胶囊——位置铁律：.chat-composer 外部紧上方（与 .queue-strip 同级，
             regression-tests 四索引链零碰撞——严禁放进 composer 内部）。点 [×] 双端同步消失；
             点击胶囊主体切换展开预览摘要片段（title 悬停恒可预览）。 -->
        <div
          v-if="thinkingBridge"
          class="thinking-bridge-pill"
          data-testid="thinking-bridge-pill"
          :title="`上次被打断的思考摘要（预览）：${bridgePreviewText}…`"
        >
          <button
            type="button"
            class="thinking-bridge-pill__main"
            :aria-expanded="bridgePreviewOpen"
            @click="bridgePreviewOpen = !bridgePreviewOpen"
          >将附带刚才被打断的思考摘要</button>
          <span v-if="bridgePreviewOpen" class="thinking-bridge-pill__preview">{{ bridgePreviewText }}…</span>
          <button
            type="button"
            class="thinking-bridge-pill__close"
            title="不附带该摘要并关闭（双端同步清除）"
            @click="onDismissThinkingBridge"
          >×</button>
        </div>
        <!-- P4b：双层会话框——外托盘 .chat-composer（方案 C panel-soft/22px/5px/focus-within 柔晕）
             + 内卡 .chat-composer__card（panel/18px）。顺序铁律：TurnTimer -> AttachmentDraftList ->
             ChatInput（regression-tests 四索引链契约）。 -->
        <div class="chat-composer" :class="{ 'chat-composer--drag': dragActive }">
          <!-- P1-3：只读门——IM 桥接会话桌面端只读，工作目录/分支顶栏一并收起（防篡改 workingDir /
               git 切分支）。P1 收口：顶栏仅居中空态挂载（!bridgeLocked && isCenteredEmpty）——发送
               首条消息落底（sending 翻 true 先于落库，飞行窗口即卸载）/切至有消息会话即刻从 DOM
               完全卸载（节点数 0，非仅隐藏）；切回新空会话或发送失败回滚 0 消息时 isCenteredEmpty
               重算回 true 自动恢复挂载。普通会话 bridgeLocked 恒 false，不破坏居中→落底单实例不变量。 -->
          <ComposerWorkspaceBar v-if="!bridgeLocked && isCenteredEmpty" :sending="sending" @branch-switched="refreshChangesOnBranchSwitched" />
          <div class="chat-composer__card">
            <!-- P7：编辑态状态条——位置铁律（计划 §4-P7.1-C2）：.chat-composer 内、计时器行之前
                （四索引链 composer < ComposerEditBar < TurnTimer < AttachmentDraftList <
                 ChatInput，regression-tests.ts:104&748 零碰撞）。 -->
            <ComposerEditBar
              v-if="activeEdit"
              @submit-rewind="handleEditSubmit('rewind')"
              @cancel="cancelEditMode"
            />
            <!-- 实时计时器（方案 A 状态头条）：内卡第一行，sending 期间展开显示本回合耗时 + 阶段徽章。 -->
            <TurnTimer />
            <!-- 附件草稿（E6）：内卡内部上方；空列表 v-if 不渲染不占位。P7：编辑态挂捕获段点击
                 拦截（fallthrough 到 .attachment-draft-list 根）——原消息固有附件仅从前端
                 editScopeKey 桶移除，绝不误调 removeDraftAttachment 删盘（TC11 原附件 100% 完好）。 -->
            <AttachmentDraftList :attachments="draftAttachments" @click.capture="onAttachmentAreaClickCapture" />
            <!-- IM 桥接会话：桌面端只读，输入区/工具栏收起（发言仅限 IM 客户端）。 -->
            <div v-if="bridgeLocked" class="bridge-lock" role="status">
              该会话由{{ bridgePlatformLabel }}桥接驱动：请在{{ bridgePlatformLabel }}客户端中与机器人对话，桌面端仅可查看。
            </div>
            <template v-else>
              <!-- P4b（方案 C 内卡底栏）：SessionToolbar 注入 ChatInput footer-left 插槽——
                   底栏左组（附件/权限/上下文）+ 右组（模型思考联合胶囊），紧邻 34px 单一动作槽左侧。
                   U2（2026-11-30）：底栏最右恒为单一 34×34 动作槽——hide-send=showAbortControl
                   （slotAction === 'abort'）时发送钮隐藏、footer-right 的 AbortHoldButton 原地
                   接管同一槽位（零并排双钮、零水平跳动）；队列开且草稿非空（enqueue-mode=
                   slotAction === 'enqueue'）时槽位切回可点入队发送钮，提交清草稿后立即复原中断钮。
                   R1-P1-10：hide-send/enqueue-mode/steer-mode 统一绑定 slotAction 单一真相源。 -->
              <ChatInput
                ref="chatInputRef"
                :model-value="draftText"
                :has-attachments="draftAttachments.length > 0"
                :disabled="chatInputDisabled"
                :hide-send="showAbortControl"
                :enqueue-mode="slotAction === 'enqueue'"
                :steer-mode="slotAction === 'steer'"
                :commands="activeCommandSnapshot?.commands"
                :command-status="activeCommandSnapshot?.status"
                :command-error="activeCommandSnapshot?.error"
                @update:model-value="(v: string) => (draftText = v)"
                @send="activeEdit ? handleEditRouteSend() : handleSend()"
              >
                <template #footer-left>
                  <!-- U3b：模型切换即时轻提示复用既有 showNotice（clearTimeout 连切重置 +
                       切会话 watch 置 null 清理均既有，零新状态；轻提示不落库）。
                       P4：【队列】显式开关（queueEnabled 总开关门控渲染；queueToggleOn 本地
                       ref 单源 + @toggle-queue 翻转 + 关闭总开关 watch 复位）。
                       P7：编辑态传 :editing="activeEdit"（SessionToolbar 隐藏队列钮——
                       编辑提交不经队列不入队）。 -->
                  <SessionToolbar
                    :sending="sending"
                    :queue-enabled="queueEnabled"
                    :queue-toggle-on="queueToggleOn"
                    :editing="!!activeEdit"
                    @compress="handleCompress"
                    @add-attachment="onPickAttachments"
                    @model-switched="showNotice"
                    @toggle-queue="queueToggleOn = !queueToggleOn"
                  />
                </template>
                <template #footer-right>
                  <AbortHoldButton :sending="showAbortControl" :session-key="activeSessionId" :background-task-count="store.activeBackgroundTaskCount" @abort="abort" />
                </template>
              </ChatInput>
            </template>
          </div>
        </div>
      </div>
    </template>
    <template v-else>
      <!-- P4b：暂态兜底边界（activeSession 恒非 null——ensureTransientSession/watch 已保证，
           本分支为不可达防御分支）。原「选择或创建一个会话」只读空态页违反 P4-N3（无选中
           会话时退回只读空态页迫使用户先点新建会话）——改居中可输入欢迎形态（非只读）。 -->
      <div class="empty-state">
        <p class="empty-state__eyebrow">Chat</p>
        <h1>有什么我可以帮你的？</h1>
        <!-- P1 瘦身：旧副标题同句文案随居中态瘦身一并移除（实现标准①「源码彻底移除旧副标题」
             ——本分支虽不可达，源码残留该句仍会被 P1-T1 全源负断言命中）。 -->
        <button type="button" class="new-session-button" @click="handleNewSession">+ 新会话</button>
      </div>
    </template>
  </section>
</template>

<style scoped>
.chat-page {
  position: relative;
  display: flex;
  min-height: 0;
  flex: 1;
  flex-direction: column;
  overflow: hidden;
  /* 全宽：让垂直滚动条贴右侧边栏（任务面板）。内容限宽下放到 MessageList scroller
     的动态 padding 与 .chat-composer 的 max-width，避免此处限宽把滚动条挤到列中央。 */
}

/* 底部浮岛：圆角卡片包住输入+工具栏，替代原贯穿色带（参考 openhanako .input-wrapper）。
   自身 max-width 限宽居中、对齐上方消息内容列；上下留白让卡片浮起。 */
/* P4b：方案 C 双层外托盘（柔和浮雕大圆角）——panel-soft 软底 + 22px 圆角 + padding 5px
   + 柔和环境阴影；:focus-within 呈 0 0 0 3px accent 18% 淡蓝柔晕（原型 c-shell 1:1）。
   内卡 .chat-composer__card（panel/18px/轻描边）承载输入行 + 底部工具栏。 */
.chat-composer {
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
  /* P2-15：贴底态安全边距——宽度收敛 min(列宽上限, 100%-24px)，窄屏（<800px）两侧各留 12px，
     外托盘柔晕/描边不再被视口零边距裁切；居中态覆写见 .chat-page--centered .chat-composer。 */
  width: min(var(--chat-bottom-max-width), calc(100% - 24px));
  max-width: var(--chat-bottom-max-width);
  margin: 0.5rem auto var(--chat-bottom-pad-x);
  background: var(--color-panel-soft);
  border: 0;
  border-radius: 22px;
  padding: 5px;
  box-shadow: 0 12px 34px color-mix(in srgb, var(--color-text) 8%, transparent), 0 1px 3px color-mix(in srgb, var(--color-text) 4%, transparent);
  transition: box-shadow 0.2s ease, width 0.2s ease, margin 0.2s ease;
}

/* 内卡：白底大圆角轻描边（原型 c-card 1:1） */
.chat-composer__card {
  display: flex;
  flex-direction: column;
  background: var(--color-panel);
  border: 1px solid color-mix(in srgb, var(--color-border) 75%, transparent);
  border-radius: 18px;
  padding: 2px 6px 4px;
}

/* 外托盘聚焦淡蓝柔晕（方案 C 基准：0 0 0 3px accent 18% 柔晕 + 环境阴影加深） */
.chat-composer:focus-within {
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--color-accent) 18%, transparent), 0 14px 36px color-mix(in srgb, var(--color-text) 9%, transparent);
}

/* 拖放高亮：仅文件拖入期间加一条 accent 描边，不新增常驻边框。 */
.chat-composer--drag {
  border-color: var(--color-accent);
  box-shadow: var(--elevation-3), var(--ring-light), 0 0 0 2px color-mix(in srgb, var(--color-accent) 35%, transparent);
}

/* P4b：消息舞台默认贴底（flex:1 吃满剩余高度；min-height:0 允许内部滚动） */
.chat-stage {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  width: 100%;
}

/* P4b（01 §4.3）：新会话居中态——默认列布局贴底；居中态 justify/align center + padding-bottom
   8vh + 会话框限宽 min(760px, calc(100% - 32px))；对外边距/宽度轻量 transition（外托盘
   .chat-composer 声明），reduced-motion 下关闭动画。背景极轻顶部柔光径向渐变（语义变量）。 */
.chat-page--centered {
  /* M1 兜底（fix-r2 F-1）：safe center——列向 flex 主轴起始边溢出的内容滚动不可达（css-flexbox-1 §4.5），
     溢出时自动降级 flex-start，欢迎抬头可滚到，防起始边 data-loss 裁切。 */
  justify-content: safe center;
  align-items: center;
  /* M1：短视口（手机横屏/软键盘弹起）兜底——内容超出视口时纵向可滚，欢迎抬头/发送钮不被
     裁切；基类 .chat-page overflow:hidden 保持（横向仍收口，滚动条不出界）。 */
  overflow-y: auto;
  padding-bottom: 8vh;
  background: radial-gradient(circle at 50% 28%, color-mix(in srgb, var(--color-accent) 6%, transparent), transparent 55%);
}

.chat-page--centered .chat-stage {
  flex: 0 0 auto;
}

.chat-page--centered .chat-composer {
  width: min(760px, calc(100% - 32px));
  max-width: none;
}

/* 居中欢迎抬头：纯展示不阻断输入（输入焦点仍由 ChatInput 承担）。
   P1 瘦身：仅主标题一块（margin-bottom 1.5rem 对齐原型 24px），死样式随节点一并移除。 */
.chat-welcome {
  text-align: center;
  margin-bottom: 1.5rem;
}

.chat-welcome__title {
  margin: 0;
  font-size: 1.5rem;
  font-weight: 700;
}

/* IM 桥接会话锁定提示：替代输入区/工具栏（桌面端只读会话）。 */
.bridge-lock {
  margin: 0.5rem 0.75rem 0.75rem;
  padding: 0.625rem 0.875rem;
  border: 1px dashed var(--color-border-strong);
  border-radius: var(--radius-sm);
  background: var(--color-panel-soft);
  color: var(--color-text-muted);
  font-size: 0.8125rem;
  text-align: center;
}

.empty-state {
  display: grid;
  min-height: 100%;
  align-content: center;
  justify-items: center;
  padding: 32px;
  text-align: center;
}

.empty-state__eyebrow {
  margin: 0 0 8px;
  color: var(--color-accent-strong);
  font-size: 0.75rem;
  font-weight: 700;
}

.empty-state h1 {
  margin: 0;
  font-size: 1.5rem;
}

.empty-state p {
  max-width: 520px;
  margin: 12px 0 0;
  color: var(--color-text-muted);
}

.new-session-button {
  margin-top: 20px;
  border: 0;
  border-radius: var(--radius-md);
  background: var(--color-accent);
  color: var(--color-on-accent);
  box-shadow: var(--ring-light-accent);
  padding: 10px 24px;
  font-weight: 700;
  cursor: pointer;
}

.notice,
.chat-error {
  max-width: 800px;
  margin: 0 auto;
  width: 100%;
  padding: 8px 24px;
  box-sizing: border-box;
}

.notice span,
.chat-error span {
  display: block;
  border-radius: var(--radius-md);
  padding: 8px 14px;
  font-size: 0.8125rem;
  box-shadow: var(--ring-light);
}

.chat-error__retry {
  margin-left: 0.75rem;
  border: 1px solid color-mix(in srgb, var(--color-accent) 50%, transparent);
  background: color-mix(in srgb, var(--color-accent) 14%, transparent);
  color: var(--color-accent-strong);
  border-radius: var(--radius-sm);
  padding: 2px 10px;
  font-size: 0.75rem;
  cursor: pointer;
}

.chat-error__retry:hover {
  background: color-mix(in srgb, var(--color-accent) 24%, transparent);
}

.notice span {
  border: 1px solid color-mix(in srgb, var(--color-warn) 50%, transparent);
  background: color-mix(in srgb, var(--color-warn) 12%, transparent);
  color: var(--color-warn-strong);
}

.chat-error span {
  border: 1px solid color-mix(in srgb, var(--color-fail) 50%, transparent);
  background: color-mix(in srgb, var(--color-fail) 12%, transparent);
  color: var(--color-fail-strong);
}

/* A3 队列状态轻量指示条：恢复中/倒计时进度/执行中/熔断/暂停的聊天页唯一可见面
   （≤1100px 右栏隐藏时本条是网页窄窗唯一队列可见面）。样式全走 var()/color-mix，
   对齐 .notice span 的 warn 混色先例，浅深双板自动生效。 */
.queue-strip {
  max-width: 800px;
  margin: 0 auto;
  width: 100%;
  padding: 0 24px 4px;
  box-sizing: border-box;
}

.queue-strip__bar {
  display: block;
  height: 3px;
  margin-bottom: 4px;
  border-radius: var(--radius-sm);
  background: color-mix(in srgb, var(--color-panel-soft) 85%, transparent);
  overflow: hidden;
}

.queue-strip__bar i {
  display: block;
  height: 100%;
  border-radius: var(--radius-sm);
  background: var(--color-accent);
  transition: width 0.3s linear;
}

.queue-strip__text {
  display: block;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  padding: 6px 14px;
  font-size: 0.8125rem;
  color: var(--color-text-muted);
  background: color-mix(in srgb, var(--color-panel-soft) 85%, transparent);
}

.queue-strip__text--warn {
  border-color: color-mix(in srgb, var(--color-warn) 50%, transparent);
  background: color-mix(in srgb, var(--color-warn) 12%, transparent);
  color: var(--color-warn-strong);
}

@media (prefers-reduced-motion: reduce) {
  .queue-strip__bar i {
    transition: none;
  }
  /* P4b：居中/落底过渡动画关闭 */
  .chat-composer {
    transition: none;
  }
}

/* P6：待桥接思考摘要胶囊（.chat-composer 外部紧上方，与 .queue-strip 同级）。
   样式全走 var()/color-mix 语义 token（对齐 .bubble__steer-tag info 混色先例），
   浅深双板自动生效。 */
.thinking-bridge-pill {
  max-width: 800px;
  margin: 0 auto;
  width: 100%;
  padding: 0 24px 4px;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.thinking-bridge-pill__main {
  flex-shrink: 0;
  border: 1px solid color-mix(in srgb, var(--color-info) 42%, transparent);
  border-radius: 999px;
  background: color-mix(in srgb, var(--color-info) 14%, transparent);
  color: var(--color-info);
  padding: 3px 12px;
  font-size: 0.75rem;
  cursor: pointer;
}

.thinking-bridge-pill__preview {
  min-width: 0;
  flex: 1 1 240px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  padding: 4px 10px;
  font-size: 0.75rem;
  color: var(--color-text-muted);
  background: color-mix(in srgb, var(--color-panel-soft) 85%, transparent);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.thinking-bridge-pill__close {
  flex-shrink: 0;
  border: none;
  background: transparent;
  color: var(--color-text-muted);
  font-size: 1rem;
  line-height: 1;
  padding: 2px 6px;
  cursor: pointer;
  border-radius: 999px;
}

.thinking-bridge-pill__close:hover {
  color: var(--color-fail-strong);
}
</style>
