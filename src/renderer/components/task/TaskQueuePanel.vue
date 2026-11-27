<script setup lang="ts">
import { ref, computed, watch, nextTick, onMounted, onUnmounted } from 'vue';
import { VueDraggable } from 'vue-draggable-plus';
import { useTaskStore } from '../../stores/task-store';
import { useSessionStore } from '../../stores/session-store';
import { useInteractionStore } from '../../stores/interaction-store';
import { useConfigStore } from '../../stores/config-store';
import { taskEtaText, formatCountdownHuman } from '../../../shared/queue-eta';
import { resolveQueueDelaySeconds } from '../../../shared/queue-config';
import type { Task } from '../../../shared/types/task';
import type { BackgroundTask } from '../../stores/session-store';
import { aggregateSubAgentGroups, buildTitleByToolUseId, formatDuration, type SubAgentGroup } from '../../utils/subagent-groups';
import { renderMarkdown } from '../../utils/markdown';
import { enrichMarkdown as vEnrich } from '../../directives/enrich-markdown';
// P6-B（2026-11-21）：子 agent 实时正文 md 文件链接右键委托入口（与 MessageBubble 同款薄壳；
// 左键零动作，右键菜单为唯一交互入口）。
import { useFileLinkMenuStore } from '../../stores/file-link-menu-store';
import { useDialogShell } from '../../composables/use-dialog-shell';
import DialogResizeHandles from '../common/DialogResizeHandles.vue';
import { useNow } from '../../composables/use-now';
// F1（活动面板组）：输出弹窗接 Esc 栈——层值 1199 与 .bg-output-mask CSS z-index 同表。
import { ESC_LAYER_PRIORITY, pushEscLayer, type EscLayerHandle } from '../../composables/use-esc-stack';
import TaskItem from './TaskItem.vue';
import ProcessGroup from '../chat/ProcessGroup.vue';
import MessageBubble from '../chat/MessageBubble.vue';
import ThinkingBlock from '../chat/ThinkingBlock.vue';
import ChangesPanel from '../changes/ChangesPanel.vue';
import { useChangesStore } from '../../stores/changes-store';
import { openDiffDialog } from '../../composables/useDiffDialog';
import ClaudePlanCard from './ClaudePlanCard.vue';
import { useClaudePlanStore } from '../../stores/claude-plan-store';

const taskStore = useTaskStore();
const sessionStore = useSessionStore();
const interactionStore = useInteractionStore();
const configStore = useConfigStore();
const changesStore = useChangesStore();
const planStore = useClaudePlanStore();
const changesCount = computed(() => changesStore.changedCount);

const expandedGroups = ref<Set<string>>(new Set());
// 问题 7：用户显式折叠的组（优先级最高，运行中也保持收起）。
const collapsedGroups = ref<Set<string>>(new Set());
// 问题 4（彻底修复）兜底：仅当回合结束却「未完成」（未收到父 Task 工具 tool_result，如中断/异常端点）
// 时，才把该组的 live 最终值快照下来冻结——避免回退到偏短的 createdAt 首尾差。正常完成的组用
// frozenSeconds（= 完成 tool_result.createdAt − startMs，真实跨度），不走这里。下一回合清空防串扰。
const lastLiveByGroup = ref<Record<string, number>>({});
// Bug2：取某子 agent 的实时思考文本（stream_event thinking_delta 按 parentToolUseId 路由来的）。
// 思考中在组体顶部显 ThinkingBlock；子 agent message 落库后由 store 清空，回落到落库思考气泡。
function subAgentThinkingText(agentId: string): string {
  return sessionStore.activeSubAgentThinking[agentId] ?? '';
}
// A1（D05-F1）：取某子 agent 的实时正文文本（text_delta 按 parentToolUseId 路由来的）。
// 正文流式期间在组体顶部显 markdown 预览；message 落库后由 store 清空，回落到落库正文气泡。
function subAgentLiveText(agentId: string): string {
  return sessionStore.activeSubAgentText[agentId] ?? '';
}
// 计时展示：已完成组 → 真实完成跨度（frozenSeconds）；运行中组 → 客户端实时跳动；
// 回合结束但未完成（中断）→ 兜底冻结 live。逐组判定，并发子 Agent 各自在自身完成时停表，互不串扰。
function subAgentDurationText(g: SubAgentGroup): string {
  // 已完成（父 Task 工具 tool_result 已到达）：真实完成跨度，稳定且准确。
  if (g.completed && g.frozenSeconds != null) return formatDuration(g.frozenSeconds);
  // 运行中（回合 sending 且未完成）：客户端实时跳动到自身完成。
  if (sessionStore.sending && g.startMs) {
    const live = (now.value - g.startMs) / 1000;
    return formatDuration(Math.max(live, g.frozenSeconds ?? 0));
  }
  // 回合结束但未收到父 tool_result（中断/异常）：用冻结的 live 最终值，避免回退偏短。
  const frozenLive = lastLiveByGroup.value[g.parentAgentId];
  if (frozenLive != null) return formatDuration(frozenLive);
  return g.durationText;
}

const queueStatus = computed(() => taskStore.queueState.status);

// v3 调度判据：queuePausedNow = 熔断待命（「立即执行」置灰 + 熔断提示行）；
// queueEnabledNow = 队列开关（关闭时「立即执行」全置灰）。
const queuePausedNow = computed(
  () => taskStore.queueState.standbyReason === 'halt_failed' || taskStore.queueState.standbyReason === 'halt_interrupted',
);
const queueEnabledNow = computed(() => configStore.config.queueEnabled === true);

// ETA 文案：未暂停 pending 的序列位次 + 当前调度状态 → taskEtaText 纯函数（shared，契约测试同源）。
function etaFor(task: Task): string | null {
  const runnable = taskStore.tasks.filter((t) => !t.paused);
  const runnableIndex = runnable.findIndex((t) => t.id === task.id);
  return taskEtaText(task, {
    status: taskStore.queueState.status,
    countdownRemaining: taskStore.queueState.countdownRemaining,
    // hb12-QUE-04：倒计时期优先用 countdown_started 快照（配置变更只影响下一轮）。
    intervalSeconds: taskStore.queueState.intervalSeconds ?? resolveQueueDelaySeconds(configStore.config.taskDelayMinutes),
    runnableIndex,
  });
}

// 历史折叠区（queue section 底部）：默认收起；内存态（方案 A），重启清零。
const executedCollapsed = ref(true);

// 可执行（未暂停）pending 数：queue-bar running 文案分支用。
const runnableCount = computed(() => taskStore.tasks.filter((t) => !t.paused).length);

// queue-bar 文案按调度状态分支（v3 语义表）。
const queueBarHint = computed<{ text: string; showResumeAll: boolean }>(() => {
  const state = taskStore.queueState;
  // hb12-QUE-05：>0 放宽 >=0（status==='countdown' 即示倒计时文案——归零瞬间 0 也属倒计时态）。
  if (state.status === 'countdown' && state.countdownRemaining >= 0) {
    return {
      text: `上一回合已结束，${formatCountdownHuman(state.countdownRemaining)} 后执行下一个任务（期间可在会话框插话或点「立即执行」）`,
      showResumeAll: false,
    };
  }
  if (state.status === 'running' || sessionStore.sending) {
    return {
      text: runnableCount.value > 0 ? '回合执行中… 结束后自动倒计时' : '回合执行中… 结束后队列空闲',
      showResumeAll: false,
    };
  }
  switch (state.standbyReason) {
    case 'halt_failed':
      // N9：零任务不弹熔断横幅——空队列的 halt_* 待命态对用户无信息量。
      if (taskStore.tasks.length === 0) break;
      return { text: '上次执行失败，队列已全部暂停', showResumeAll: true };
    case 'halt_interrupted':
      if (taskStore.tasks.length === 0) break;
      return { text: '上次执行被中断，队列已全部暂停', showResumeAll: true };
    case 'restart':
      return { text: '应用重启，队列待命：点「立即执行」/「恢复」，或完成一次会话后开始', showResumeAll: false };
    case 'switch_off':
      return { text: '队列开关已关闭：不倒计时、不自动执行', showResumeAll: false };
    default:
      break;
  }
  if (taskStore.tasks.length > 0 && runnableCount.value === 0) {
    // D09-F9：全部 pending 均暂停即存在可恢复任务——「全部恢复」随文案渲染
    // （resumeAllTasks：resumeAllPending + armFromUserAction，对该态语义正确）。
    return { text: '所有任务已暂停 · 点恢复/全部恢复后执行', showResumeAll: true };
  }
  return { text: '待命中', showResumeAll: false };
});

// C：后台任务（task_*）列表与计数。P5（2026-10-22）：只取当前活动会话的桶（activeBackgroundTasks）
// ——后台任务卡按会话隔离，A 会话的任务卡不再出现在 B 会话面板（切回 A 仍可见）。
const backgroundTaskList = computed(() => Object.values(sessionStore.activeBackgroundTasks));
const backgroundTaskCount = computed(() => backgroundTaskList.value.length);
// 问题 6：客户端实时计时——sending 期间每 100ms 跳动，子 Agent 运行中耗时实时更新。
// D 点扩展：后台任务跨回合运行，回合结束（sending=false）后只要有运行中卡（无 status）计时不能停跳
// （P5：backgroundTaskList 已是活动会话桶，保活条件随之只看本会话运行卡）。
const { now } = useNow(() => sessionStore.sending || backgroundTaskList.value.some((t) => !t.status));
function taskIcon(taskType?: string): string {
  if (taskType === 'local_bash') return '⌨️';
  if (taskType === 'local_agent' || taskType === 'remote_agent') return '🤖';
  return '🔁';
}

// 回合执行中 → disable drag reorder（以会话 sending 为准：activeSession ∈ runningSessions，普通发送/队列回合均覆盖，非 queueState.status 字面判断；v3：standby/countdown 均可拖——执行顺序只影响到期取谁）
const dragDisabled = computed(() => sessionStore.sending);

function isSubAgentGroupExpanded(id: string, running: boolean): boolean {
  // 问题 7：用户显式折叠优先——即使运行中也保持收起。
  if (collapsedGroups.value.has(id)) return false;
  return expandedGroups.value.has(id) || running;
}

function subAgentStatusText(g: SubAgentGroup): string {
  if (g.running) return '进行中';
  return g.completed ? '已完成' : '未完成';
}

// F4：组卡状态徽章三态类映射（进行中=accent 系 / 已完成=success / 未完成=warn）。
// subAgentStatusText 函数体不动——tdd-subagent-verify 钉 `g.completed ? '已完成' : '未完成'` 字面。
function subAgentStatusClass(g: SubAgentGroup): string {
  if (g.running) return 'subagent-group__status--running';
  return g.completed ? 'subagent-group__status--done' : 'subagent-group__status--incomplete';
}

function toggleSubAgentGroup(id: string, running: boolean): void {
  const open = isSubAgentGroupExpanded(id, running);
  const nextExp = new Set(expandedGroups.value);
  const nextCol = new Set(collapsedGroups.value);
  if (open) {
    nextExp.delete(id);
    nextCol.add(id);
  } else {
    nextCol.delete(id);
    nextExp.add(id);
  }
  expandedGroups.value = nextExp;
  collapsedGroups.value = nextCol;
}

// 子 Agent 分组：纯逻辑抽到 subagent-groups.ts（由 tdd-subagent-verify.ts 行为测试覆盖）。
// 方案 A：只聚合 turnStartIndex 之后的子 agent 消息（保留 DB 历史，仅控制 Tab 显示当前回合）。
const subAgentGroups = computed(() =>
  aggregateSubAgentGroups(sessionStore.messages, {
    turnStartIndex: sessionStore.turnStartIndex,
    sending: sessionStore.sending,
    // 子 Agent Tab 没有对应的全局流式预览；不能用主流程 streamingContent/thinking 去重，
    // 否则会把子 Agent 已落库的错误/文本隐藏，只剩 running dots。
    hideText: false,
    hideThinking: false,
    toolProgress: sessionStore.toolProgress,
    titleByToolUseId: buildTitleByToolUseId(sessionStore.messages),
    // Bug2：实时思考快照——让尚无落库消息的子 agent 也建组，思考中即可见 ThinkingBlock。
    liveThinkingByAgent: sessionStore.activeSubAgentThinking,
    // A1（D05-F1）：实时正文快照——仅有 live 正文、尚无落库消息的子 agent 同样预建组。
    liveTextByAgent: sessionStore.activeSubAgentText,
  }),
);

// ── D 点：后台任务卡完整度（关联子 agent 组 / 客户端计时 / 进度时间线 / 输出查看）──
// agent 类卡按 toolUseId === parentAgentId 关联子 Agent 组（只读复用 subAgentGroups，聚合逻辑零改动）。
function bgGroupOf(t: BackgroundTask): SubAgentGroup | undefined {
  if (!t.toolUseId) return undefined;
  return subAgentGroups.value.find((g) => g.parentAgentId === t.toolUseId);
}
function isAgentTask(t: BackgroundTask): boolean {
  return t.taskType === 'local_agent' || t.taskType === 'remote_agent';
}
function bgTaskTitle(t: BackgroundTask): string {
  if (isAgentTask(t)) {
    return t.subagentType ? `${t.subagentType} · ${t.description ?? ''}` : (t.description || t.taskId);
  }
  return t.description || t.taskId;
}
// 计时：运行中 → (now - startedAt) 实时跳动（useNow 已因运行中卡保活）；终态 → usage.durationMs
// 优先，缺失则用 finishedAt-startedAt 兜底（F6：终态到达时刻已快照），仍缺才不显示。
function bgTaskDurationText(t: BackgroundTask): string {
  if (t.status) {
    const ms = t.usage?.durationMs ?? (t.finishedAt != null && t.startedAt != null ? t.finishedAt - t.startedAt : null);
    return ms != null ? formatDuration(ms / 1000) : '';
  }
  if (t.startedAt) return formatDuration(Math.max((now.value - t.startedAt) / 1000, 0));
  return '';
}
function bgStatusText(t: BackgroundTask): string {
  switch (t.status) {
    case 'completed': return '已完成';
    case 'failed': return '失败';
    case 'stopped': return '已停止';
    default: return '运行中';
  }
}
// 进度时间线时间戳：相对 startedAt 的 mm:ss（无 startedAt 退化为相对首条）。
function bgHistoryTime(at: number, startedAt?: number): string {
  const ref = startedAt ?? at;
  const sec = Math.max(0, Math.round((at - ref) / 1000));
  return `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
}
function bgPromptText(t: BackgroundTask): string {
  const p = t.prompt ?? '';
  return p.length > 120 ? `${p.slice(0, 120)}…` : p;
}
// 展开态：与子 Agent 组同款交互（默认运行中展开；用户显式收起优先）。
const expandedBgTasks = ref<Set<string>>(new Set());
const collapsedBgTasks = ref<Set<string>>(new Set());
function isBgTaskExpanded(id: string, running: boolean): boolean {
  if (collapsedBgTasks.value.has(id)) return false;
  return expandedBgTasks.value.has(id) || running;
}
function toggleBgTask(id: string, running: boolean): void {
  const open = isBgTaskExpanded(id, running);
  const nextExp = new Set(expandedBgTasks.value);
  const nextCol = new Set(collapsedBgTasks.value);
  if (open) {
    nextExp.delete(id);
    nextCol.add(id);
  } else {
    nextCol.delete(id);
    nextExp.add(id);
  }
  expandedBgTasks.value = nextExp;
  collapsedBgTasks.value = nextCol;
}
// 复用 focusedSubAgentId 跳转机制：点后台 agent 卡的「在子Agent 页签查看」→ 定位同名组并高亮。
function focusBgGroup(parentAgentId: string): void {
  sessionStore.focusSubAgent(parentAgentId);
}

// 后台任务终态输出只读弹窗（D 点）：useDialogShell 拖动/8 向缩放先例 + DialogResizeHandles。
const outputVisible = ref(false);
const outputCardRef = ref<HTMLElement | null>(null);
const outputShell = useDialogShell(outputVisible, outputCardRef, { minW: 480, minH: 320 });
const outputShellStyle = outputShell.style; // ComputedRef 须解包为 script 顶层（使用方规范）
const outputTitle = ref('');
const outputContent = ref('');
const outputTruncated = ref(false);
const outputLoading = ref(false);

// F1（活动面板组）：输出弹窗 Esc 层接线（注册/释放/消费/兜底四件套，照 UpdateDialog 先例）。
// 层值 1199 与 .bg-output-mask CSS z-index 同表；与 mcpDialog 同值但路由互斥（MCP 弹窗仅配置
// 页路由、输出弹窗仅会话页路由，不可能同时在场），同值层 isTopmost 只让位「严格更高」。
const outputTriggerEl = ref<HTMLElement | null>(null);
let escLayer: EscLayerHandle | null = null;
function onOutputEscKeydown(e: KeyboardEvent): void {
  if (e.key !== 'Escape' || !outputVisible.value) return;
  // 更高层在场（interaction 1200 / diff 1250 / filePicker 9100 / 灯箱 9999…）让位，不消费。
  if (escLayer && !escLayer.isTopmost()) return;
  // X3 同款：本组件消费 Esc 时 preventDefault——ChatPage 的 e.defaultPrevented 急停守卫
  // 随即让位，防一次 Esc 双吞（关弹窗 + 中止流式回合）。
  e.preventDefault();
  outputVisible.value = false;
  // F1 焦点还原：规范钉「Esc 关闭时焦点还原到触发钮」，在关闭之后执行；触发钮已卸载时 ?.
  // 安全降级（不落 body、不抛错）。
  outputTriggerEl.value?.focus();
}
watch(outputVisible, (v) => {
  if (v && !escLayer) escLayer = pushEscLayer(ESC_LAYER_PRIORITY.bgOutputDialog);
  else if (!v && escLayer) {
    escLayer.release();
    escLayer = null;
    // ×/遮罩关闭路径复用同一还原（Esc 路径已在 handler 内还原，重复 focus 同元素无副作用）。
    outputTriggerEl.value?.focus();
  }
});

async function openTaskOutput(t: BackgroundTask, e?: MouseEvent): Promise<void> {
  // F1 焦点还原目标：记录触发「查看输出」的按钮（先于早退捕获，读取失败 alert 路径同样可还原）。
  if (e?.currentTarget instanceof HTMLElement) outputTriggerEl.value = (e.currentTarget as HTMLElement);
  if (!t.outputFile || outputLoading.value) return;
  outputTitle.value = `任务输出 — ${t.description || t.taskId}`;
  outputContent.value = '';
  outputTruncated.value = false;
  outputVisible.value = true;
  outputLoading.value = true;
  try {
    const r = await window.claudeLink.readTaskOutput(t.outputFile);
    outputContent.value = r.content;
    outputTruncated.value = r.truncated;
  } catch (e) {
    outputVisible.value = false;
    // 读取失败 toast（复用交互确认 alert 先例，不阻塞面板）
    void interactionStore.requestConfirm({
      title: '查看输出失败',
      message: e instanceof Error ? e.message : '输出文件不可读',
      confirmText: '知道了',
      mode: 'alert',
    });
  } finally {
    outputLoading.value = false;
  }
}

// 问题 4 watch（须在 subAgentGroups 定义之后注册，回调里读取其值）：回合 sending 由 true→false
// 瞬间，仅对「未完成」的组（未收到父 tool_result，如中断/异常）快照 live 最终值。已完成的组用
// frozenSeconds，无需快照。sending 重新 true 时清空，防跨回合串扰。
watch(
  () => sessionStore.sending,
  (sending) => {
    if (sending) {
      lastLiveByGroup.value = {};
      return;
    }
    const end = Date.now();
    const snap: Record<string, number> = {};
    for (const g of subAgentGroups.value) {
      if (g.completed || !g.startMs) continue;
      const live = (end - g.startMs) / 1000;
      snap[g.parentAgentId] = Math.max(live, g.frozenSeconds ?? 0);
    }
    lastLiveByGroup.value = snap;
  },
);

// 主流程锚点点击 → 切到子Agent Tab 并定位：滚动 + 短暂高亮目标组。
watch(
  () => sessionStore.focusedSubAgentId,
  (id) => {
    if (!id) return;
    nextTick(() => {
      const el = document.getElementById(`subagent-${id}`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        el.classList.add('subagent-group--focused');
        setTimeout(() => el.classList.remove('subagent-group--focused'), 1600);
      }
      sessionStore.clearFocusedSubAgent();
    });
  },
);

// —— 方案 B：右侧活动栏（图标轨 + 总览/筛选）——
// rightTab 扩展 'all'（默认五类总览同屏）；点轨按钮切单类，再点同类回 all。
type RightFilter = 'all' | 'plan' | 'queue' | 'subagent' | 'background' | 'changes';
const isAll = computed(() => sessionStore.rightTab === 'all');

function setFilter(f: RightFilter): void {
  // 折叠态下点 rail 分类图标 → 先展开总览再切筛选，避免"点了没反应"。
  // R5-1（round-005）：走 toggleOverviewCollapsed（内含 cl.overviewCollapsed localStorage 写回，
  // D1 持久化契约）——折叠态下该调用必置 false，语义等价；直写状态绕过持久化已修。
  if (sessionStore.overviewCollapsed) sessionStore.toggleOverviewCollapsed();
  // 再点当前激活的同类 → 回 all（与预览一致）；点「全部」恒回 all。
  if (f === 'all' || sessionStore.rightTab === f) {
    sessionStore.setRightTab('all');
  } else {
    sessionStore.setRightTab(f);
  }
}

const headTitle = computed(() => {
  switch (sessionStore.rightTab) {
    case 'plan': return 'Claude 计划';
    case 'queue': return '排队任务';
    case 'subagent': return '子Agent';
    case 'background': return '后台任务';
    case 'changes': return '改动';
    default: return '活动总览';
  }
});
const headEyebrow = computed(() => {
  switch (sessionStore.rightTab) {
    case 'plan': return 'Plan';
    case 'queue': return 'Queue';
    case 'subagent': return 'Sub-agents';
    case 'background': return 'Background';
    case 'changes': return 'Changes';
    default: return 'Overview';
  }
});

// 运行中的子 Agent 数（指标强调 + 轨 badge live 态）。
const runningSubAgentCount = computed(() => subAgentGroups.value.filter((g) => g.running).length);

// Claude 计划指标：TodoWrite + Task 完成数/总数。
const planTodoCount = computed(() => planStore.activePlan?.todos.length ?? 0);
const planTodoCompleted = computed(() => planStore.activePlan?.todos.filter((t) => t.status === 'completed').length ?? 0);
const planTaskCount = computed(() => planStore.activePlan?.tasks.length ?? 0);
const planTaskCompleted = computed(() => planStore.activePlan?.tasks.filter((t) => t.status === 'completed').length ?? 0);
const planTotalCount = computed(() => planTodoCount.value + planTaskCount.value);
// F10: 合计完成数（todos + tasks），用于指标/徽章一致
const planDone = computed(() => planTodoCompleted.value + planTaskCompleted.value);
const planMetric = computed<{ text: string; active: boolean }>(() => {
  const n = planTotalCount.value;
  if (n === 0) return { text: '无', active: false };
  return { text: `${planDone.value}/${n}`, active: planDone.value < n };
});

// 状态指标条（§4）：五格始终占位，标签与值分行，禁用 · 串句换行。
const queueMetric = computed<{ text: string; active: boolean }>(() => {
  switch (queueStatus.value) {
    case 'running': return { text: '执行中', active: true };
    case 'countdown': {
      const cd = taskStore.queueState.countdownRemaining;
      return { text: cd > 0 ? `等待 ${formatCountdownHuman(cd)}` : '等待中', active: true };
    }
    default: {
      const reason = taskStore.queueState.standbyReason;
      if (reason === 'halt_failed' || reason === 'halt_interrupted') return { text: '已熔断', active: true };
      return { text: '待命', active: false };
    }
  }
});
const subAgentMetric = computed<{ text: string; active: boolean }>(() => {
  const total = subAgentGroups.value.length;
  if (!total) return { text: '无', active: false };
  const running = runningSubAgentCount.value;
  return { text: running > 0 ? `${running} 运行中` : `${total} 组`, active: running > 0 };
});
const backgroundMetric = computed<{ text: string; active: boolean }>(() => {
  const n = backgroundTaskCount.value;
  return { text: n > 0 ? `${n} 个任务` : '无', active: n > 0 };
});
const changesMetric = computed<{ text: string; active: boolean }>(() => {
  const n = changesCount.value;
  return { text: n > 0 ? `${n} 个文件` : '无', active: n > 0 };
});

// 总览改动摘要：复用 changesStore；单类才挂载完整 ChangesPanel。
const CHANGES_SUMMARY_CAP = 5;
const changesSummaryFiles = computed(() => changesStore.files.slice(0, CHANGES_SUMMARY_CAP));
function changeStatusLabel(status: string): string {
  const map: Record<string, string> = { M: '改', A: '增', D: '删', R: '移', '??': '新', U: '冲' };
  return map[status] ?? status;
}
// 总览摘要行点击 → 弹出 DiffDialog（与 ChangesPanel 行点击走同一弹窗）。
function openSummaryFile(path: string, e: Event): void {
  openDiffDialog(path, e.currentTarget instanceof HTMLElement ? e.currentTarget : null);
}

// P6-B（2026-11-21）：子 agent 实时正文 md 文件链接右键委托——与
// MessageBubble.onContentContextMenu 同款手法（closest('.md-file-link') 命中后取 data-clip-path
// 弹 useFileLinkMenuStore 右键菜单；左键零动作），非文件链接不拦截（外链系统菜单照旧）。
// 面板内其余 md 渲染面（MessageBubble/ThinkingBlock 子组件）自带同款委托，无需在此处理；
// 无 data-clip-path（异常渲染）时静默忽略，不抛错。
function onLiveTextContextMenu(e: MouseEvent): void {
  const el = (e.target as HTMLElement | null)?.closest?.('.md-file-link') as HTMLElement | null;
  if (!el) return;
  e.preventDefault();
  const p = el.getAttribute('data-clip-path');
  if (p) useFileLinkMenuStore().open(p, e.clientX, e.clientY);
}

onMounted(() => {
  loadOverview();
  // 面板常驻（默认 all 总览），改动数据须随挂载即拉，供轨 badge / 指标格 / 总览摘要。
  void changesStore.refresh();
  // F1：输出弹窗 Esc 分支 window 监听（同步注册，onMounted 内无 await 先行）。
  window.addEventListener('keydown', onOutputEscKeydown);
});

// F1 卸载兜底：面板仅 chat 路由挂载，切路由卸载时移除 window 监听并释放 Esc 层（release 幂等）。
onUnmounted(() => {
  window.removeEventListener('keydown', onOutputEscKeydown);
  escLayer?.release();
  escLayer = null;
});

// 队列事件监听已全局化到 App.vue（onQueueEvent → taskStore.handleQueueEvent），面板卸载
// （非 chat 路由）不丢事件；此处仅保留重挂载兜底拉取。

// v3：任务列表/队列状态/历史随会话切换（loadOverview 全量拉取）。
watch(
  () => sessionStore.activeSession?.id,
  () => {
    if (sessionStore.activeSession) loadOverview();
  },
);

function loadOverview() {
  if (sessionStore.activeSession) {
    void taskStore.loadOverview(sessionStore.activeSession.id);
  }
}

function handleDelete(taskId: string) {
  void taskStore.removeTask(taskId);
}

async function handlePauseTask(taskId: string) {
  await taskStore.setTaskPaused(taskId, true);
}

async function handleResumeTask(taskId: string) {
  await taskStore.setTaskPaused(taskId, false);
}

async function handleRunNow(taskId: string) {
  if (!sessionStore.activeSession) return;
  await taskStore.runTaskNow(taskId, sessionStore.activeSession.id);
  if (taskStore.error) {
    await interactionStore.requestConfirm({
      title: '提示',
      message: taskStore.error,
      confirmText: '知道了',
      mode: 'alert',
    });
  }
}

async function handleResumeAll() {
  if (!sessionStore.activeSession) return;
  await taskStore.resumeAll(sessionStore.activeSession.id);
  if (taskStore.error) {
    await interactionStore.requestConfirm({
      title: '提示',
      message: taskStore.error,
      confirmText: '知道了',
      mode: 'alert',
    });
  }
}

// 已执行历史条目：outcome 徽标四态（执行中=accent / 成功=muted+✓ / 失败=danger / 中断=warn）。
function executedOutcomeClass(outcome: string): string {
  switch (outcome) {
    case 'running': return 'executed-entry__outcome--running';
    case 'success': return 'executed-entry__outcome--success';
    case 'failed': return 'executed-entry__outcome--failed';
    case 'interrupted': return 'executed-entry__outcome--interrupted';
    default: return '';
  }
}

function executedOutcomeText(entry: { outcome: string }): string {
  switch (entry.outcome) {
    case 'running': return '执行中';
    case 'success': return '✓ 成功';
    case 'failed': return '失败';
    case 'interrupted': return '中断';
    default: return entry.outcome;
  }
}

function executedTime(settledAt: string): string {
  const d = new Date(settledAt);
  if (Number.isNaN(d.getTime())) return '';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function handleDragReorder() {
  if (!sessionStore.activeSession) return;
  const taskIds = taskStore.tasks.map((t) => t.id);
  taskStore.reorderTasks(sessionStore.activeSession.id, taskIds);
}
</script>

<template>
  <aside class="task-panel" :class="{ 'task-panel--collapsed': sessionStore.overviewCollapsed }">
    <div class="task-panel__main">
      <!-- 顶栏：标题随筛选变化 + 清除筛选（仅非总览） -->
      <header class="task-panel__head">
        <div class="task-panel__heading">
          <p class="eyebrow">{{ headEyebrow }}</p>
          <h2>{{ headTitle }}</h2>
        </div>
        <button v-if="!isAll" type="button" class="clear-pill" title="回到全部总览" @click="setFilter('all')">清除筛选</button>
      </header>

      <!-- 状态指标条（2×N 网格，禁用 · 串句换行） -->
      <div class="status-metrics">
        <button type="button" class="status-metric" :class="{ 'status-metric--active': planMetric.active }" :title="`只看计划（${planMetric.text}）`" @click="setFilter('plan')">
          <span class="status-metric__label">计划</span>
          <span class="status-metric__value">{{ planMetric.text }}</span>
        </button>
        <button type="button" class="status-metric" :class="{ 'status-metric--active': queueMetric.active }" :title="`只看队列（${queueMetric.text}）`" @click="setFilter('queue')">
          <span class="status-metric__label">队列</span>
          <span class="status-metric__value">{{ queueMetric.text }}</span>
        </button>
        <button type="button" class="status-metric" :class="{ 'status-metric--active': subAgentMetric.active }" :title="`只看子Agent（${subAgentMetric.text}）`" @click="setFilter('subagent')">
          <span class="status-metric__label">子Agent</span>
          <span class="status-metric__value">{{ subAgentMetric.text }}</span>
        </button>
        <button type="button" class="status-metric" :class="{ 'status-metric--active': backgroundMetric.active }" :title="`只看后台（${backgroundMetric.text}）`" @click="setFilter('background')">
          <span class="status-metric__label">后台</span>
          <span class="status-metric__value">{{ backgroundMetric.text }}</span>
        </button>
        <button type="button" class="status-metric" :class="{ 'status-metric--active': changesMetric.active }" :title="`只看改动（${changesMetric.text}）`" @click="setFilter('changes')">
          <span class="status-metric__label">改动</span>
          <span class="status-metric__value">{{ changesMetric.text }}</span>
        </button>
      </div>

      <!-- 排队状态条（仅 queue）：v3 删除队列级开始/暂停/恢复按钮，按调度状态显示提示 + 全部恢复 -->
      <div v-if="sessionStore.rightTab === 'queue'" class="queue-bar">
        <div class="countdown">{{ queueBarHint.text }}</div>
        <div v-if="queueBarHint.showResumeAll" class="task-panel__controls">
          <button type="button" class="btn btn--primary" title="全部暂停任务恢复为待执行，并立即开始全量倒计时" @click="handleResumeAll">全部恢复</button>
        </div>
      </div>

      <!-- 内容区：总览各类纵向堆叠，单类只渲染对应数据源 -->
      <div class="task-panel__scroll">
        <!-- § Claude 计划（TodoWrite / Task 工具） -->
        <section v-if="isAll || sessionStore.rightTab === 'plan'" class="tp-section" :class="{ 'tp-section--overview': isAll }">
          <div v-if="isAll" class="tp-section__head">
            <span class="tp-section__title">Claude 计划</span>
            <span v-if="planTotalCount" class="tp-section__count">{{ planDone }}/{{ planTotalCount }}</span>
            <button type="button" class="tp-section__goto" @click="setFilter('plan')">只看此类</button>
          </div>
          <ClaudePlanCard v-if="planTotalCount" />
          <div v-else class="task-panel__empty">Claude 尚未创建计划</div>
        </section>

        <!-- § 排队任务 -->
        <section v-if="isAll || sessionStore.rightTab === 'queue'" class="tp-section" :class="{ 'tp-section--overview': isAll }">
          <div v-if="isAll" class="tp-section__head">
            <span class="tp-section__title">排队任务</span>
            <span v-if="taskStore.tasks.length" class="tp-section__count">{{ taskStore.tasks.length }}</span>
            <button type="button" class="tp-section__goto" @click="setFilter('queue')">只看此类</button>
          </div>
          <div class="task-list">
            <!-- v3 修复：vue-draggable-plus 只渲染默认插槽（旧版使用的具名插槽导致任务列表自 c6ec15e 起从未渲染），
                 TaskItem 直接作为默认插槽子节点 v-for。 -->
            <VueDraggable
              v-model="taskStore.tasks"
              :disabled="dragDisabled"
              handle=".task-item__drag"
              @end="handleDragReorder"
            >
              <TaskItem
                v-for="task in taskStore.tasks"
                :key="task.id"
                :task="task"
                :eta="etaFor(task)"
                :sending="sessionStore.sending"
                :queue-paused="queuePausedNow"
                :queue-enabled="queueEnabledNow"
                @runnow="handleRunNow"
                @pause="handlePauseTask"
                @resume="handleResumeTask"
                @delete="handleDelete"
              />
            </VueDraggable>
            <div v-if="!taskStore.tasks.length" class="task-panel__empty">暂无排队任务；开启队列任务后，回复生成中在会话框发送即入队</div>
          </div>

          <!-- 本次已执行（方案 A：内存态、重启清零、默认收起；上限 50 仅主进程权威快照成立，本组件镜像 task_started 事件无截断，会话不切换时可瞬时超出，loadOverview 时纠正） -->
          <div v-if="taskStore.executed.length" class="executed-fold">
            <button type="button" class="executed-fold__title" @click="executedCollapsed = !executedCollapsed">
              <span class="executed-fold__arrow" :class="{ 'executed-fold__arrow--open': !executedCollapsed }">›</span>
              本次已执行 {{ taskStore.executed.length }} 个
            </button>
            <ul v-if="!executedCollapsed" class="executed-list">
              <li v-for="entry in taskStore.executed" :key="`${entry.taskId}-${entry.settledAt}`" class="executed-entry">
                <span class="executed-entry__outcome" :class="executedOutcomeClass(entry.outcome)">{{ executedOutcomeText(entry) }}</span>
                <span class="executed-entry__prompt">{{ entry.prompt.slice(0, 60) }}{{ entry.prompt.length > 60 ? '...' : '' }}</span>
                <span class="executed-entry__time">{{ executedTime(entry.settledAt) }}</span>
              </li>
            </ul>
          </div>
        </section>

        <!-- § 子Agent -->
        <section v-if="isAll || sessionStore.rightTab === 'subagent'" class="tp-section" :class="{ 'tp-section--overview': isAll }">
          <div v-if="isAll" class="tp-section__head">
            <span class="tp-section__title">子Agent</span>
            <span v-if="subAgentGroups.length" class="tp-section__count">{{ subAgentGroups.length }}</span>
            <button type="button" class="tp-section__goto" @click="setFilter('subagent')">只看此类</button>
          </div>
          <div v-if="!subAgentGroups.length" class="task-panel__empty">暂无子 Agent 过程</div>
          <div v-else class="subagent-list">
            <div
              v-for="g in subAgentGroups"
              :id="`subagent-${g.parentAgentId}`"
              :key="g.parentAgentId"
              class="subagent-group"
            >
              <button
                type="button"
                class="subagent-group__header"
                :class="{ 'subagent-group__header--open': isSubAgentGroupExpanded(g.parentAgentId, g.running) }"
                @click="toggleSubAgentGroup(g.parentAgentId, g.running)"
              >
                <span class="subagent-group__icon">🤖</span>
                <span class="subagent-group__title">{{ g.title }}</span>
                <span class="subagent-group__duration">⏱{{ subAgentDurationText(g) }}</span>
                <span class="subagent-group__status" :class="subAgentStatusClass(g)">
                  {{ subAgentStatusText(g) }}
                  <span v-if="g.running" class="subagent-running-dots" aria-hidden="true">
                    <span></span><span></span><span></span>
                  </span>
                </span>
                <span class="subagent-group__arrow">›</span>
              </button>
              <div v-if="isSubAgentGroupExpanded(g.parentAgentId, g.running)" class="subagent-group__body">
                <ThinkingBlock v-if="subAgentThinkingText(g.parentAgentId)" :content="subAgentThinkingText(g.parentAgentId)" streaming />
                <!-- A1（D05-F1）：子 agent 实时正文预览（message 落库后由 store 清空，回落到落库正文气泡） -->
                <div
                  v-if="subAgentLiveText(g.parentAgentId)"
                  class="subagent-live-text markdown-body"
                  v-html="renderMarkdown(subAgentLiveText(g.parentAgentId))"
                  v-enrich
                  @contextmenu="onLiveTextContextMenu"
                />
                <template v-for="item in g.items" :key="item.key">
                  <ProcessGroup v-if="item.type === 'fold'" :messages="item.messages" :stats="item.stats" :active="g.running" />
                  <MessageBubble v-else :message="item.message" />
                </template>
              </div>
            </div>
          </div>
        </section>

        <!-- § 后台任务（task_* 编排：后台 Bash / Monitor / 后台子 Agent）。D 点重写：
             通用卡头（计时/状态徽标）+ agent 类内嵌子 Agent 组体渲染 + bash/monitor 进度时间线与输出查看 -->
        <section v-if="isAll || sessionStore.rightTab === 'background'" class="tp-section" :class="{ 'tp-section--overview': isAll }">
          <div v-if="isAll" class="tp-section__head">
            <span class="tp-section__title">后台任务</span>
            <span v-if="backgroundTaskCount" class="tp-section__count">{{ backgroundTaskCount }}</span>
            <button type="button" class="tp-section__goto" @click="setFilter('background')">只看此类</button>
          </div>
          <div v-if="!backgroundTaskList.length" class="task-panel__empty">暂无后台任务</div>
          <div v-else class="subagent-list">
            <div v-for="t in backgroundTaskList" :key="t.taskId" class="subagent-group">
              <button
                type="button"
                class="subagent-group__header"
                :class="{ 'subagent-group__header--open': isBgTaskExpanded(t.taskId, !t.status) }"
                @click="toggleBgTask(t.taskId, !t.status)"
              >
                <span class="subagent-group__icon">{{ taskIcon(t.taskType) }}</span>
                <span class="subagent-group__title">{{ bgTaskTitle(t) }}</span>
                <span v-if="bgTaskDurationText(t)" class="subagent-group__duration">⏱{{ bgTaskDurationText(t) }}</span>
                <span class="subagent-group__status" :class="{ 'subagent-group__status--running': !t.status }">
                  {{ bgStatusText(t) }}
                  <span v-if="!t.status" class="subagent-running-dots" aria-hidden="true">
                    <span></span><span></span><span></span>
                  </span>
                </span>
                <span class="subagent-group__arrow">›</span>
              </button>
              <div v-if="isBgTaskExpanded(t.taskId, !t.status)" class="subagent-group__body">
                <!-- agent 类卡：按 toolUseId === parentAgentId 关联子 Agent 组，内嵌同款渲染；
                     组未到（消息未落库/远端）→ prompt + usage + summary 兜底 -->
                <template v-if="isAgentTask(t)">
                  <template v-for="g in [bgGroupOf(t)]" :key="g ? g.parentAgentId : 'no-group'">
                    <template v-if="g">
                      <button type="button" class="bg-task__goto" @click.stop="focusBgGroup(g.parentAgentId)">在子Agent 页签查看 ›</button>
                      <ThinkingBlock v-if="subAgentThinkingText(g.parentAgentId)" :content="subAgentThinkingText(g.parentAgentId)" streaming />
                      <div
                        v-if="subAgentLiveText(g.parentAgentId)"
                        class="subagent-live-text markdown-body"
                        v-html="renderMarkdown(subAgentLiveText(g.parentAgentId))"
                        v-enrich
                        @contextmenu="onLiveTextContextMenu"
                      />
                      <template v-for="item in g.items" :key="item.key">
                        <ProcessGroup v-if="item.type === 'fold'" :messages="item.messages" :stats="item.stats" :active="g.running" />
                        <MessageBubble v-else :message="item.message" />
                      </template>
                    </template>
                    <template v-else>
                      <div v-if="t.prompt" class="bg-task__row">prompt：{{ bgPromptText(t) }}</div>
                      <div v-if="t.usage?.totalTokens != null || t.usage?.toolUses != null" class="bg-task__row bg-task__usage">
                        <span v-if="t.usage?.totalTokens != null">token {{ t.usage.totalTokens }}</span>
                        <span v-if="t.usage?.toolUses != null">工具 {{ t.usage.toolUses }}</span>
                      </div>
                      <div v-if="t.summary" class="bg-task__row">{{ t.summary }}</div>
                    </template>
                  </template>
                </template>
                <!-- bash / monitor 类卡：最近工具 + usage 三项 + 进度时间线 + summary + 终态输出查看 -->
                <template v-else>
                  <div v-if="t.lastToolName" class="bg-task__row">最近工具：{{ t.lastToolName }}</div>
                  <div v-if="t.usage" class="bg-task__row bg-task__usage">
                    <span v-if="t.usage.totalTokens != null">token {{ t.usage.totalTokens }}</span>
                    <span v-if="t.usage.toolUses != null">工具 {{ t.usage.toolUses }}</span>
                    <span v-if="t.usage.durationMs != null">耗时 {{ (t.usage.durationMs / 1000).toFixed(1) }}s</span>
                  </div>
                  <ul v-if="t.progressHistory?.length" class="bg-task__timeline">
                    <li v-for="(h, idx) in t.progressHistory" :key="idx" class="bg-task__timeline-item">
                      <span class="bg-task__timeline-time">{{ bgHistoryTime(h.at, t.startedAt) }}</span>
                      <span class="bg-task__timeline-tool">{{ h.lastToolName ?? '—' }}</span>
                    </li>
                  </ul>
                  <div v-if="t.summary" class="bg-task__row">{{ t.summary }}</div>
                  <div v-if="t.status && t.outputFile" class="bg-task__actions">
                    <button type="button" class="bg-task__output-btn" @click="openTaskOutput(t, $event)">查看输出</button>
                  </div>
                </template>
              </div>
            </div>
          </div>
        </section>

        <!-- § 改动：总览精简摘要，单类完整 ChangesPanel -->
        <section v-if="isAll || sessionStore.rightTab === 'changes'" class="tp-section" :class="{ 'tp-section--overview': isAll }">
          <div v-if="isAll" class="tp-section__head">
            <span class="tp-section__title">改动</span>
            <span v-if="changesCount" class="tp-section__count">{{ changesCount }}</span>
            <button type="button" class="tp-section__goto" @click="setFilter('changes')">只看此类</button>
          </div>
          <ChangesPanel v-if="!isAll" />
          <ul v-else-if="changesCount" class="tp-changes-summary">
            <li v-for="f in changesSummaryFiles" :key="f.path">
              <button type="button" class="tp-changes-row" :title="`查看 ${f.path} 的对比`" @click="openSummaryFile(f.path, $event)">
                <span class="tp-changes-status" :data-status="f.status">{{ changeStatusLabel(f.status) }}</span>
                <span class="tp-changes-path">{{ f.path }}</span>
              </button>
            </li>
            <li v-if="changesCount > changesSummaryFiles.length" class="tp-changes-more">
              还有 {{ changesCount - changesSummaryFiles.length }} 个，<button type="button" class="tp-changes-goto" @click="setFilter('changes')">查看全部</button>
            </li>
          </ul>
          <div v-else class="task-panel__empty">工作目录无改动</div>
        </section>
      </div>
    </div>

    <!-- 图标轨：贴面板最右侧；SVG stroke 结构图标，禁止 emoji 作结构图标 -->
    <nav class="rail" aria-label="活动分类">
      <button
        type="button"
        class="rail__btn"
        :class="{ 'rail__btn--active': isAll }"
        :aria-pressed="sessionStore.rightTab === 'all'"
        aria-label="全部四类"
        title="全部四类"
        @click="setFilter('all')"
      >
        <svg class="rail__icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect x="2.5" y="2.5" width="4.2" height="4.2" rx="1" />
          <rect x="9.3" y="2.5" width="4.2" height="4.2" rx="1" />
          <rect x="2.5" y="9.3" width="4.2" height="4.2" rx="1" />
          <rect x="9.3" y="9.3" width="4.2" height="4.2" rx="1" />
        </svg>
      </button>
      <span class="rail__divider" aria-hidden="true"></span>
      <button
        type="button"
        class="rail__btn"
        :class="{ 'rail__btn--active': sessionStore.rightTab === 'plan' }"
        :aria-pressed="sessionStore.rightTab === 'plan'"
        aria-label="Claude 计划"
        title="Claude 计划"
        @click="setFilter('plan')"
      >
        <svg class="rail__icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect x="2.5" y="2.5" width="11" height="11" rx="1.5" />
          <path d="M5.5 7l1.5 1.5L10.5 5.5" />
          <path d="M5.5 11h5" />
        </svg>
        <span v-if="planTotalCount" class="rail__badge" :class="{ 'rail__badge--live': planMetric.active }">{{ planDone }}/{{ planTotalCount }}</span>
      </button>
      <button
        type="button"
        class="rail__btn"
        :class="{ 'rail__btn--active': sessionStore.rightTab === 'queue' }"
        :aria-pressed="sessionStore.rightTab === 'queue'"
        aria-label="排队任务"
        title="排队任务"
        @click="setFilter('queue')"
      >
        <svg class="rail__icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M5.4 4h8M5.4 8h8M5.4 12h8" />
          <circle cx="2.6" cy="4" r="0.9" fill="currentColor" stroke="none" />
          <circle cx="2.6" cy="8" r="0.9" fill="currentColor" stroke="none" />
          <circle cx="2.6" cy="12" r="0.9" fill="currentColor" stroke="none" />
        </svg>
        <span v-if="taskStore.tasks.length" class="rail__badge">{{ taskStore.tasks.length }}</span>
      </button>
      <button
        type="button"
        class="rail__btn"
        :class="{ 'rail__btn--active': sessionStore.rightTab === 'subagent' }"
        :aria-pressed="sessionStore.rightTab === 'subagent'"
        aria-label="子Agent"
        title="子Agent"
        @click="setFilter('subagent')"
      >
        <svg class="rail__icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <circle cx="8" cy="5.6" r="2.4" />
          <path d="M3.2 13.6c0-2.6 2.2-4.2 4.8-4.2s4.8 1.6 4.8 4.2" />
        </svg>
        <span v-if="subAgentGroups.length" class="rail__badge" :class="{ 'rail__badge--live': runningSubAgentCount > 0 }">{{ subAgentGroups.length }}</span>
      </button>
      <button
        type="button"
        class="rail__btn"
        :class="{ 'rail__btn--active': sessionStore.rightTab === 'background' }"
        :aria-pressed="sessionStore.rightTab === 'background'"
        aria-label="后台任务"
        title="后台任务"
        @click="setFilter('background')"
      >
        <svg class="rail__icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M2 8h2.8l1.8-4.4 2.8 8.8L11.2 8H14" />
        </svg>
        <span v-if="backgroundTaskCount" class="rail__badge">{{ backgroundTaskCount }}</span>
      </button>
      <button
        type="button"
        class="rail__btn"
        :class="{ 'rail__btn--active': sessionStore.rightTab === 'changes' }"
        :aria-pressed="sessionStore.rightTab === 'changes'"
        aria-label="改动"
        title="改动"
        @click="setFilter('changes')"
      >
        <svg class="rail__icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M4.5 2h4.8l3.2 3.2V14H4.5z" />
          <path d="M9.3 2v3.2h3.2" />
          <path d="M8 8.6v3.4M6.3 10.3h3.4" />
        </svg>
        <span v-if="changesCount" class="rail__badge">{{ changesCount }}</span>
      </button>
      <!-- 折叠活动总览（保留 rail 图标轨）：» 向右收起 / « 向左展开。D1（八问题批次）：
           折叠钮无激活态分歧（--active 归分类钮独有），title 去方向词与左轨「折叠{对象}」同型。 -->
      <button
        type="button"
        class="rail__btn rail__btn--collapse"
        :aria-expanded="!sessionStore.overviewCollapsed"
        :aria-label="sessionStore.overviewCollapsed ? '展开活动总览' : '折叠活动总览'"
        :title="sessionStore.overviewCollapsed ? '展开活动总览' : '折叠活动总览'"
        @click="sessionStore.toggleOverviewCollapsed()"
      >
        <!-- 展开态：» 双箭头指右 = 把总览向右收起 -->
        <svg v-if="!sessionStore.overviewCollapsed" class="rail__icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M5.5 4 9 8l-3.5 4M9.5 4 13 8l-3.5 4" />
        </svg>
        <!-- 折叠态：« 双箭头指左 = 把总览向左展开 -->
        <svg v-else class="rail__icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M10.5 4 7 8l3.5 4M6.5 4 3 8l3.5 4" />
        </svg>
      </button>
    </nav>
  </aside>

  <!-- D 点：后台任务输出只读弹窗（Teleport 到 body；useDialogShell 拖动/8 向缩放壳，
       层级 1199 低于交互层 1200，对照 mcp-mask 先例） -->
  <Teleport to="body">
    <div v-if="outputVisible" class="bg-output-mask" role="presentation" @click.self="outputVisible = false">
      <div ref="outputCardRef" class="bg-output-dialog" role="dialog" aria-modal="true" :style="outputShellStyle">
        <div class="bg-output-dialog__head" @pointerdown="outputShell.beginDrag" @dblclick="outputShell.resetToCenter">
          <span class="bg-output-dialog__title">{{ outputTitle }}</span>
          <button type="button" class="bg-output-dialog__close" aria-label="关闭" @click="outputVisible = false">×</button>
        </div>
        <div class="bg-output-dialog__body">
          <div v-if="outputTruncated" class="bg-output-dialog__truncated">输出超过 512KB，仅显示前 512KB</div>
          <pre v-if="outputContent" class="bg-output-dialog__pre">{{ outputContent }}</pre>
          <div v-else-if="outputLoading" class="task-panel__empty">读取中…</div>
          <div v-else class="task-panel__empty">（无输出内容）</div>
        </div>
        <DialogResizeHandles :binder="outputShell" />
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.task-panel {
  display: flex;
  flex-direction: row;
  width: var(--task-panel-width);
  min-width: var(--task-panel-width);
  background: var(--color-panel);
  border-left: 1px solid var(--color-border-strong);
}

/* 折叠态：仅保留 rail 图标轨（48px），隐藏活动总览主体。
   不加 width 过渡——否则会拖慢 AppLayout resize 手柄的实时调宽。 */
.task-panel--collapsed {
  width: 48px;
  min-width: 48px;
}

.task-panel--collapsed .task-panel__main {
  display: none;
}

/* 主区：内容在左 */
.task-panel__main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

/* 顶栏 */
.task-panel__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 12px 8px;
  border-bottom: 1px solid var(--color-border);
  flex-shrink: 0;
}

.task-panel__heading h2 {
  margin: 2px 0 0;
  font-size: 0.9375rem;
  font-weight: 650;
}

.eyebrow {
  margin: 0;
  color: var(--color-text-muted);
  font-size: 0.6875rem;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.clear-pill {
  flex-shrink: 0;
  border: 1px solid var(--color-border);
  background: var(--color-panel-soft);
  color: var(--color-text-muted);
  border-radius: 999px;
  padding: 3px 10px;
  font-size: 0.6875rem;
  font-weight: 600;
  cursor: pointer;
  transition: color 0.15s, border-color 0.15s;
}

.clear-pill:hover {
  color: var(--color-accent-strong);
  border-color: var(--color-accent-strong);
}

/* 状态指标条：2 列网格（5 项，末格独占一行），绝不用 · 串句换行 */
.status-metrics {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--color-border);
  background: color-mix(in srgb, var(--color-accent) 5%, transparent);
  flex-shrink: 0;
}

.status-metric {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px 8px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-border);
  background: var(--color-panel-soft);
  text-align: left;
  cursor: pointer;
  transition: border-color 0.15s, background 0.15s;
}

.status-metric:hover {
  border-color: var(--color-accent-strong);
}

.status-metric--active {
  border-color: var(--color-accent-strong);
  background: color-mix(in srgb, var(--color-accent) 10%, transparent);
}

.status-metric__label {
  font-size: 0.625rem;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--color-text-muted);
}

.status-metric__value {
  font-size: 0.75rem;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
  color: var(--color-text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.status-metric--active .status-metric__value {
  color: var(--color-accent-strong);
}

/* 排队控制条（仅 queue） */
.queue-bar {
  flex-shrink: 0;
  border-bottom: 1px solid var(--color-border);
}

.task-panel__controls {
  display: flex;
  gap: 6px;
  padding: 8px 12px;
}

.btn {
  border-radius: var(--radius-sm);
  padding: 5px 12px;
  font-size: 0.75rem;
  font-weight: 600;
}

.btn--primary {
  border: 0;
  background: var(--color-accent);
  color: var(--color-on-accent);
  box-shadow: var(--ring-light-accent);
}

.countdown {
  padding: 10px 16px;
  background: color-mix(in srgb, var(--color-accent) 6%, transparent);
  color: var(--color-accent-strong);
  font-size: 0.8125rem;
  text-align: center;
}

/* 内容滚动区：总览五类纵向堆叠，单类只渲染对应数据源 */
.task-panel__scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.tp-section {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.tp-section--overview {
  padding-bottom: 4px;
}

.tp-section__head {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 2px;
}

.tp-section__title {
  font-size: 0.6875rem;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--color-text-muted);
}

.tp-section__count {
  display: inline-grid;
  place-items: center;
  min-width: 16px;
  height: 16px;
  padding: 0 5px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--color-text) 10%, transparent);
  color: var(--color-text);
  font-size: 0.625rem;
  font-weight: 700;
}

.tp-section__goto {
  margin-left: auto;
  border: 0;
  background: transparent;
  color: var(--color-accent-strong);
  font-size: 0.6875rem;
  font-weight: 600;
  cursor: pointer;
  padding: 2px 4px;
  border-radius: var(--radius-sm);
  transition: background 0.15s;
}

.tp-section__goto:hover {
  background: color-mix(in srgb, var(--color-accent) 12%, transparent);
}

.task-list {
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 2px 2px 4px;
}

.task-panel__empty {
  color: var(--color-text-muted);
  font-size: 0.8125rem;
  padding: 14px 12px;
  text-align: center;
  border: 1px dashed var(--color-border);
  border-radius: var(--radius-md);
}

/* 本次已执行折叠区：整体灰化（muted），条目本体正常字重、outcome 徽标 600 加粗强调；不可点不可拖不可删 */
.executed-fold {
  display: flex;
  flex-direction: column;
  gap: 4px;
  border-top: 1px dashed var(--color-border);
  padding-top: 6px;
}

.executed-fold__title {
  display: flex;
  align-items: center;
  gap: 4px;
  border: 0;
  background: transparent;
  color: var(--color-text-muted);
  font-size: 0.6875rem;
  font-weight: 600;
  cursor: pointer;
  padding: 2px 4px;
  text-align: left;
}

.executed-fold__title:hover {
  color: var(--color-text);
}

.executed-fold__arrow {
  display: inline-block;
  transition: transform 0.15s;
}

.executed-fold__arrow--open {
  transform: rotate(90deg);
}

.executed-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.executed-entry {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 3px 4px;
  color: var(--color-text-muted);
  font-size: 0.6875rem;
}

.executed-entry__outcome {
  flex-shrink: 0;
  font-weight: 600;
}

.executed-entry__outcome--running {
  color: var(--color-accent-strong);
}

.executed-entry__outcome--success {
  color: var(--color-text-muted);
}

.executed-entry__outcome--failed {
  color: var(--color-danger);
}

.executed-entry__outcome--interrupted {
  color: var(--color-warn-strong);
}

.executed-entry__prompt {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.executed-entry__time {
  flex-shrink: 0;
  font-variant-numeric: tabular-nums;
  color: var(--color-text-muted);
}

/* 总览改动摘要（精简列表，进单类看完整 diff） */
.tp-changes-summary {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.tp-changes-row {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 4px 6px;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.tp-changes-row:hover {
  background: var(--color-panel-soft);
}

.tp-changes-row:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: -2px;
}

.tp-changes-status {
  flex-shrink: 0;
  display: inline-grid;
  place-items: center;
  width: 18px;
  height: 18px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--color-text) 10%, transparent);
  color: var(--color-text);
  font-size: 0.625rem;
  font-weight: 700;
}

.tp-changes-path {
  min-width: 0;
  font-size: 0.75rem;
  color: var(--color-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
}

.tp-changes-more {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 4px 6px;
  font-size: 0.6875rem;
  color: var(--color-text-muted);
}

.tp-changes-goto {
  border: 0;
  background: transparent;
  color: var(--color-accent-strong);
  font-size: 0.6875rem;
  font-weight: 600;
  cursor: pointer;
  padding: 0;
}

/* 图标轨：贴面板最右侧。D1（八问题批次）：右轨向左轨对齐——padding/背景与左轨同值，
   去 border-left（左轨无内分隔；rail__divider 保留作钮组分隔）。 */
.rail {
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  padding: 14px 8px 12px;
  width: 48px;
  background: var(--color-panel);
}

.rail__divider {
  width: 24px;
  height: 1px;
  margin: 2px 0;
  background: var(--color-border);
}

.rail__btn {
  position: relative;
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-muted);
  cursor: pointer;
  transition: color 0.15s, background 0.15s, border-color 0.15s;
}

/* D1：hover 与左轨同形（panel-soft 底 + text 色；旧 accent 混色移除）。 */
.rail__btn:hover {
  color: var(--color-text);
  background: var(--color-panel-soft);
}

/* D1：:focus-visible 两轨统一（与 AppSidebar 三钮类同值）。 */
.rail__btn:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--color-accent) 55%, transparent);
  outline-offset: 1px;
}

.rail__btn--active {
  color: var(--color-accent-strong);
  background: color-mix(in srgb, var(--color-accent) 14%, transparent);
  border-color: var(--color-accent-strong);
}

/* 折叠按钮：顶到 rail 底部（侧栏右下角） */
.rail__btn--collapse {
  margin-top: auto;
}

.rail__icon {
  width: 14px;
  height: 14px;
}

.rail__badge {
  position: absolute;
  top: -2px;
  right: -2px;
  display: inline-grid;
  place-items: center;
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  border-radius: 999px;
  background: var(--color-accent);
  color: var(--color-on-accent);
  font-size: 0.625rem;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.rail__badge--live {
  background: var(--color-warn-strong);
  color: #fff;
}

/* 子 Agent 分组 */
.subagent-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.subagent-group {
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-panel);
  overflow: hidden;
  scroll-margin-top: 12px;
  box-shadow: var(--ring-light), var(--elevation-1);
  transition: box-shadow 0.3s, border-color 0.3s;
}

.subagent-group--focused {
  border-color: var(--color-accent-strong);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--color-accent) 25%, transparent);
}

.subagent-group__header {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border: 0;
  border-bottom: 1px solid transparent;
  background: var(--color-panel-soft);
  color: inherit;
  font-family: inherit;
  text-align: left;
  cursor: pointer;
}

.subagent-group__header--open {
  border-bottom-color: var(--color-border);
}

.subagent-group__icon {
  flex-shrink: 0;
}

.subagent-group__title {
  flex: 1;
  min-width: 0;
  font-size: 0.8125rem;
  font-weight: 650;
  color: var(--color-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.subagent-group__duration {
  flex-shrink: 0;
  font-size: 0.6875rem;
  color: var(--color-text-muted);
}

.subagent-group__status {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
  font-size: 0.6875rem;
  color: var(--color-text-muted);
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid var(--color-border);
}

.subagent-group__status--running {
  color: var(--color-accent-strong);
  border-color: var(--color-accent-strong);
}

.subagent-group__status--done {
  color: var(--color-success-strong);
  border-color: var(--color-success-strong);
}

/* 「未完成」= 回合结束未收到父 tool_result（中断/异常）——warn 语义色（裁决 D4-06 token 钉） */
.subagent-group__status--incomplete {
  color: var(--color-warn-strong);
  border-color: var(--color-warn-strong);
  background: color-mix(in srgb, var(--color-warn) 10%, transparent);
}

.subagent-running-dots {
  display: inline-flex;
  gap: 2px;
  align-items: center;
}

.subagent-running-dots span {
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: currentColor;
  animation: subagent-dot-pulse 1.4s infinite ease-in-out both;
}

.subagent-running-dots span:nth-child(2) {
  animation-delay: 0.16s;
}

.subagent-running-dots span:nth-child(3) {
  animation-delay: 0.32s;
}

.subagent-group__arrow {
  flex-shrink: 0;
  color: var(--color-text-muted);
  transition: transform 0.15s;
}

.subagent-group__header--open .subagent-group__arrow {
  transform: rotate(90deg);
}

.subagent-group__body {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
}

/* A1（D05-F1）：子 agent 实时正文预览（流式中、落库前）；落库后由 store 清空自然消失 */
.subagent-live-text {
  font-size: 0.8125rem;
  line-height: 1.5;
  color: var(--color-text);
  border-left: 2px solid var(--color-accent);
  padding-left: 8px;
  word-break: break-word;
}

/* 文件链接（p5，2026-11-04）：与 MessageBubble .bubble__content :deep(.md-file-link) 同款——
   accent 色 + 点状下划线标示「可点开预览」，与普通网页外链区分；v-html 内容须 :deep 穿透。
   hover 切实线下划线给明确可点反馈。 */
.subagent-live-text :deep(.md-file-link) {
  color: var(--color-accent-strong);
  font-weight: 500;
  cursor: pointer;
  text-decoration: underline dotted;
  text-decoration-color: color-mix(in srgb, var(--color-accent) 55%, transparent);
  text-underline-offset: 4px;
}

.subagent-live-text :deep(.md-file-link:hover) {
  text-decoration-style: solid;
  color: var(--color-accent);
}

@keyframes subagent-dot-pulse {
  0%, 80%, 100% { opacity: 0.3; transform: scale(0.8); }
  40% { opacity: 1; transform: scale(1); }
}

/* C：后台任务详情行 */
.bg-task__row {
  font-size: 0.75rem;
  color: var(--color-text-muted);
  padding: 2px 0;
}

/* D 点：后台任务卡体增强（usage 三项 / 进度时间线 / 输出查看 / 子 Agent 页签跳转） */
.bg-task__usage {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
  font-variant-numeric: tabular-nums;
}

.bg-task__timeline {
  list-style: none;
  margin: 0;
  padding: 4px 0 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
  max-height: 180px;
  overflow-y: auto;
}

.bg-task__timeline-item {
  display: flex;
  gap: 8px;
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 0.6875rem;
  color: var(--color-text-muted);
}

.bg-task__timeline-time {
  flex-shrink: 0;
  font-variant-numeric: tabular-nums;
}

.bg-task__timeline-tool {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bg-task__actions {
  display: flex;
  justify-content: flex-end;
}

.bg-task__output-btn,
.bg-task__goto {
  border: 0;
  background: transparent;
  color: var(--color-accent-strong);
  font-size: 0.6875rem;
  font-weight: 600;
  cursor: pointer;
  padding: 2px 4px;
  border-radius: var(--radius-sm);
  transition: background 0.15s;
}

.bg-task__output-btn:hover,
.bg-task__goto:hover {
  background: color-mix(in srgb, var(--color-accent) 12%, transparent);
}

.bg-task__goto {
  align-self: flex-start;
  text-align: left;
}

/* D 点：后台任务输出只读弹窗（层级 1199：低于交互层 1200，对照 mcp-mask 先例） */
.bg-output-mask {
  position: fixed;
  inset: 0;
  z-index: 1199;
  display: grid;
  place-items: center;
  padding: 1.25rem;
  background: var(--interaction-overlay-bg);
}

.bg-output-dialog {
  position: relative;
  display: flex;
  flex-direction: column;
  width: min(640px, 90vw);
  max-height: min(70vh, 640px);
  background: var(--color-panel);
  border: 1px solid var(--color-border-strong);
  border-radius: var(--radius-md);
  box-shadow: var(--ring-light), var(--elevation-1);
  overflow: hidden;
}

.bg-output-dialog__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--color-border);
  background: var(--color-panel-soft);
  cursor: grab;
  user-select: none;
  flex-shrink: 0;
}

.bg-output-dialog__title {
  min-width: 0;
  font-size: 0.8125rem;
  font-weight: 650;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bg-output-dialog__close {
  flex-shrink: 0;
  border: 0;
  background: transparent;
  color: var(--color-text-muted);
  font-size: 1rem;
  line-height: 1;
  cursor: pointer;
  padding: 2px 6px;
  border-radius: var(--radius-sm);
}

.bg-output-dialog__close:hover {
  color: var(--color-text);
  background: color-mix(in srgb, var(--color-text) 8%, transparent);
}

.bg-output-dialog__body {
  min-height: 0;
  flex: 1;
  overflow: auto;
  padding: 10px 14px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.bg-output-dialog__truncated {
  flex-shrink: 0;
  font-size: 0.6875rem;
  color: var(--color-warn-strong);
}

.bg-output-dialog__pre {
  margin: 0;
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 0.75rem;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-word;
  color: var(--color-text);
}

.subagent-group__body :deep(.process-fold) {
  max-width: 100%;
}

.subagent-group__body :deep(.bubble) {
  width: 100%;
  max-width: 100%;
  box-sizing: border-box;
  align-self: stretch;
}

/* UI13-P5：MessageBubble 根元素包了 .bubble-wrap wrapper——wrap 须与 .bubble 同宽同拉伸
   （本规则优先级高于组件内 .bubble-wrap--user 的 align-self:flex-end），否则子 agent 消息
   落进收缩 wrap 丢 100% 宽、布局破坏；内部 .bubble 的 width:100% 以 wrap 为参照仍成立。 */
.subagent-group__body :deep(.bubble-wrap) {
  width: 100%;
  align-self: stretch;
}

/* A7-3（2026-11-23）：右栏可拖到 240px（AppLayout TASK_MIN），扣掉图标轨与各级内边距后气泡内容宽
   只剩约 110px，小于「Claude + 切换钮」「时间行」的整行宽度。卡片是 overflow:hidden，不处理则
   行尾按钮被裁。角色行 / 思考标题行在卡片内允许换行；思考标题的基础宽度给 140px，放不下时
   操作组整体落到下一行并靠右。主会话不受影响（规则限定在 .subagent-group__body 内）。 */
.subagent-group__body :deep(.bubble__role-row) {
  flex-wrap: wrap;
  row-gap: 4px;
}

.subagent-group__body :deep(.think-row__headrow) {
  flex-wrap: wrap;
  row-gap: 4px;
}

.subagent-group__body :deep(.think-row__head) {
  flex: 1 1 140px;
}

.subagent-group__body :deep(.think-row__ops) {
  margin-left: auto;
}

/* A7-3 实测补强（2026-11-25，见点报告申报）：上四条规则落地后 240px 档实测卡片仍横向溢出
   159px——溢出源不在角色行/思考标题行，而是（1）过程折摘要胶囊 .process-fold__summary
   （width: fit-content + 标题 nowrap → min-content ≈287px，主列宽下永不触发的收敛缺陷在窄卡
   显形；max-width 钳制后 .process-fold__text 既有的 min-width:0 + ellipsis 链即接管收缩），
   （2）思考标题行内容 min-content ≈152px > 档内可用 114px（图标/字数/箭头均 nowrap 不收缩，
   内容量出按钮盒 38px）。两条均为右栏窄卡既有缺陷、主会话永不触发；本三条规则限定在
   .subagent-group__body 内，主会话零变化。 */
.subagent-group__body :deep(.process-fold__summary) {
  max-width: 100%;
  min-width: 0;
}

.subagent-group__body :deep(.think-row__label) {
  flex-shrink: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.subagent-group__body :deep(.think-row__count) {
  flex-shrink: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

@media (prefers-reduced-motion: reduce) {
  .subagent-running-dots span {
    animation: none;
  }
}
</style>
