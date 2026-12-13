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
import { aggregateSubAgentGroups, buildTitleByToolUseId, computeSubAgentTurnBoundary, formatDuration, type SubAgentGroup } from '../../utils/subagent-groups';
// B5（2026-12-10）：嵌套 L2 子 Agent 终态单源融合（IR2-P2-06）+ 终态耗时单源裁决（F-P2-02）。
import { mergeBackgroundTaskOutcomes, resolveTaskDurationMs, type BackgroundTaskOutcome } from '../../../shared/task-notification';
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
// P8（五项增强 2026-12-01）：独立长按 1 秒单任务停止按钮（零触碰发送槽中断组件）。
import TaskStopHoldButton from './TaskStopHoldButton.vue';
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
  // 已完成（父 Task 工具 tool_result 已到达）或已终态（stopped/failed/completed）→ 真实完成
  // 跨度，稳定且准确。IR1-P2-04（round-001 修复）：旧判定只看 g.completed，被停止/失败的
  // 后台子 Agent completed=false 且 terminalStatus 在场，后续唤醒 sending=true 会重新跳表。
  if ((g.completed || g.terminalStatus != null) && g.frozenSeconds != null) return formatDuration(g.frozenSeconds);
  // B5（2026-12-10，F-P1-01 防历史组僵尸跳表）：历史归属组（isHistorical）且非可见运行 → 走冻结耗时
  //（lastLiveByGroup 快照优先，其次组自身 durationText），绝不因新回合 sending=true 重新跳表。
  // 插在此处（原 L68 的实时计时分支之前），原 L68 字面零改动（保 tdd-task-subagent-hold-stop:709）。
  if (g.isHistorical && !runningTaskIdForSubAgent(g)) {
    const frozenLive = lastLiveByGroup.value[g.parentAgentId];
    return frozenLive != null ? formatDuration(frozenLive) : g.durationText;
  }
  // 运行中（回合 sending 且未终态）：客户端实时跳动到自身完成。
  if (!g.terminalStatus && sessionStore.sending && g.startMs) {
    const live = (now.value - g.startMs) / 1000;
    return formatDuration(Math.max(live, g.frozenSeconds ?? 0));
  }
  // R1-P2-10（round-001 B6 批）：后台驻留运行计时——回合已结束（sending=false）但子 Agent
  // 仍在后台跑（反查到非终态 taskId）：客户端实时跳动不停表（useNow 已因运行中卡保活）。
  if (runningTaskIdForSubAgent(g) && g.startMs) {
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
// B5（2026-12-10，IR2-P1-02 + F-P2-01）：保留全量 backgroundTaskList 供内部反查/watch（subAgentBgTask /
// runningTaskIdForSubAgent / useNow / 终态清理 watch 均用它）；展示与计数另走严格排除 agent 的
// nonAgentBackgroundTasks——两区彻底分家、零双倍计数。
const backgroundTaskList = computed(() => Object.values(sessionStore.activeBackgroundTasks));
const nonAgentBackgroundTasks = computed(() => backgroundTaskList.value.filter((t) => !isAgentTask(t)));
const backgroundTaskCount = computed(() => nonAgentBackgroundTasks.value.length);
// B5：运行中非 Agent 后台任务数——驱动指标卡 active 与轨徽标 live 态（历史归档任务不再让指标常亮）。
const runningNonAgentBgCount = computed(() => nonAgentBackgroundTasks.value.filter((t) => !t.status).length);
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
// ── P8（五项增强 2026-12-01）：独立长按 1 秒单任务停止接线 ──────────────────
// 桥接只读同源判定（D-10 前端隐藏门；后端 CHAT_STOP_TASK 另有纵深拦截）。
const bridgeLocked = computed(() => sessionStore.activeSession?.bridgePlatform != null);

// 子 Agent 反查（映射铁律：g.parentAgentId 是 toolUseId，绝非 taskId！）——按
// t.toolUseId === g.parentAgentId 反查 backgroundTaskList 取 taskId；未收到
// task_started（反查为 null）时严禁把 parentAgentId 冒充 taskId，此时不渲染停止按钮。
function subAgentBgTask(g: SubAgentGroup): BackgroundTask | undefined {
  return backgroundTaskList.value.find((t) => t.toolUseId === g.parentAgentId);
}
function runningTaskIdForSubAgent(g: SubAgentGroup): string | null {
  const t = subAgentBgTask(g);
  if (!t || t.status || !t.taskId || !t.taskId.trim()) return null;
  return t.taskId;
}
// B5（2026-12-10，F-P2-01#4）：空组体兜底——无落库消息/实时思考/实时正文的预建组（首消息前即停止/失败），
// 从关联 live 卡取 progressDescription / prompt / usage / summary 兜底展示，避免卡片空壳。
function subAgentLiveBg(g: SubAgentGroup): BackgroundTask | undefined {
  return subAgentBgTask(g);
}
// R1-P2-10（round-001 B6 批）：可见运行判定——g.running（前台回合流式）或后台驻留反查到
// 非终态 taskId 均算「运行中」。主发言结束进 background_waiting 后 g.running=false 但子
// Agent 仍在跑，旧模板直用 g.running 误显「未完成」并停表（却同时挂着红色停止钮）。
function isSubAgentVisiblyRunning(g: SubAgentGroup): boolean {
  return g.running || runningTaskIdForSubAgent(g) !== null;
}
function subAgentDisplayStatusText(g: SubAgentGroup): string {
  // A4（2026-12-05）：g.terminalStatus 优先——持久化终态通知/live 卡的权威终态（冷加载/刷新
  // 后 backgroundTaskList 可能缺卡，通知是唯一真实终态来源）；live 卡终态次之；无关联回退既有。
  if (g.terminalStatus === 'stopped') return '已停止';
  if (g.terminalStatus === 'failed') return '已失败';
  if (g.terminalStatus === 'completed') return '已完成';
  const t = subAgentBgTask(g);
  if (t?.status === 'stopped') return '已停止';
  if (t?.status === 'failed') return '已失败';
  if (t?.status === 'completed') return '已完成';
  if (runningTaskIdForSubAgent(g)) return '进行中';
  return subAgentStatusText(g);
}
function subAgentTaskStatusClass(g: SubAgentGroup): string {
  if (g.terminalStatus === 'stopped') return 'subagent-group__status--stopped';
  if (g.terminalStatus === 'failed') return 'subagent-group__status--failed';
  if (g.terminalStatus === 'completed') return 'subagent-group__status--done';
  const t = subAgentBgTask(g);
  if (t?.status === 'stopped') return 'subagent-group__status--stopped';
  if (t?.status === 'failed') return 'subagent-group__status--failed';
  if (t?.status === 'completed') return 'subagent-group__status--done';
  if (runningTaskIdForSubAgent(g)) return 'subagent-group__status--running';
  return subAgentStatusClass(g);
}

// 在飞禁用与 10s 兜底（D-12 前端侧）：键 `${sessionId}:${taskId}`。
const stoppingTaskKeys = ref<Set<string>>(new Set());
const stoppingTimers = new Map<string, ReturnType<typeof setTimeout>>();
// 请求代号（F-A4-04 / IR2-P3-04 收口）：每次 handleStopTask 发起为 key 领一个递增 token，
// 该请求的 10s 兜底回调与 finally/解禁路径只有在「自己仍是当前 token」时才允许清键/清定时器。
// 否则「第一请求迟回（10s 兜底已放开重试、第二请求已持新句柄）」会把第二请求的禁用态与
// 兜底定时器一并清掉——按钮提前解锁、可重复长按触发。仅当映射值仍为本次 token 才动作。
const stoppingRequestTokens = new Map<string, number>();
let stopRequestSeq = 0;
function stopKeyOf(taskId: string): string {
  return `${sessionStore.activeSession?.id ?? ''}:${taskId}`;
}
/** 清禁用键/兜底定时器。传入 token 时只在「自己仍是当前请求」才动作（迟回旧请求不清新请求）。 */
function clearStoppingKey(key: string, token?: number): void {
  if (token !== undefined && stoppingRequestTokens.get(key) !== token) return;
  stoppingRequestTokens.delete(key);
  const next = new Set(stoppingTaskKeys.value);
  next.delete(key);
  stoppingTaskKeys.value = next;
  const timer = stoppingTimers.get(key);
  if (timer) {
    clearTimeout(timer);
    stoppingTimers.delete(key);
  }
}
async function handleStopTask(taskId: string): Promise<void> {
  const sid = sessionStore.activeSession?.id;
  if (!sid || !taskId || !taskId.trim()) return;
  const key = stopKeyOf(taskId);
  if (stoppingTaskKeys.value.has(key)) return;
  const token = (stopRequestSeq += 1);
  stoppingRequestTokens.set(key, token);
  const next = new Set(stoppingTaskKeys.value);
  next.add(key);
  stoppingTaskKeys.value = next;
  // 10s 兜底：ok:true 但终态事件未抵达时自动复位停止中态允许重试（防按钮永久卡死）。
  const timer = setTimeout(() => {
    // 兜底回调只在本次请求仍是当前 token 时收口（防迟回旧请求的兜底误清新请求）。
    if (stoppingRequestTokens.get(key) !== token) return;
    stoppingTimers.delete(key);
    clearStoppingKey(key, token);
  }, 10_000);
  stoppingTimers.set(key, timer);
  try {
    const r = await window.claudeLink.stopRunningTask(sid, taskId);
    // R3-M-01（2026-12-11）：清键前先判「自己是否仍是当前请求」——迟回旧请求（新一轮操作或
    // 面板卸载后）只解禁、不再弹「停止任务失败」错误框（错误归属当前请求，不惊扰用户）。
    const isCurrent = stoppingRequestTokens.get(key) === token;
    if (!r.ok) {
      clearStoppingKey(key, token);
      if (isCurrent) {
        void interactionStore.requestConfirm({
          title: '停止任务失败',
          message: r.message || '停止任务失败，请稍后重试',
          confirmText: '知道了',
          mode: 'alert',
        });
      }
    } else if (r.alreadyEnded) {
      clearStoppingKey(key, token);
    }
    // ok:true 且 !alreadyEnded：维持停止中禁用态直至终态事件/10s 兜底复位。
  } catch (e) {
    const isCurrent = stoppingRequestTokens.get(key) === token;
    clearStoppingKey(key, token);
    if (isCurrent) {
      void interactionStore.requestConfirm({
        title: '停止任务失败',
        message: e instanceof Error ? e.message : '停止任务失败，请稍后重试',
        confirmText: '知道了',
        mode: 'alert',
      });
    }
  }
}
// 终态/消失清理：任务卡转终态或从列表移除时解除禁用并清兜底定时器。
// R1-P2-09（round-001 B6 批）：按 key 拆 keySid 与 taskId，仅对「key 所属会话 === 当前活动
// 会话」的键做终态/消失判定——旧实现取 taskId 后在当前活动会话桶 backgroundTaskList 里
// find，切会话后列表已换桶，他会话在飞 key 查不到即被误清（防重入禁用锁提前解禁、可重复
// 长按）。他会话键一律原样保留（切回其会话时由本 watch 按其桶判定；10s 兜底定时器不受影
// 响，卡死键仍有上界）。判定面不直读 backgroundTasks 原始 map——P5 会话桶封装与 f1-f5
// F5-07 / background-task-session-scope ③ 既有契约钉（面板只准消费 activeBackgroundTasks
// getter）零碰撞。
watch(
  () => backgroundTaskList.value.map((t) => `${t.taskId}:${t.status ?? ''}`).join('|'),
  () => {
    for (const key of [...stoppingTaskKeys.value]) {
      const sep = key.indexOf(':');
      const keySid = sep > -1 ? key.slice(0, sep) : '';
      const taskId = sep > -1 ? key.slice(sep + 1) : key;
      // 他会话在飞键：本 watch 判定面只覆盖当前活动会话桶——原样保留不误清。
      if (keySid !== (sessionStore.activeSession?.id ?? '')) continue;
      const t = backgroundTaskList.value.find((x) => x.taskId === taskId);
      if (!t || t.status) clearStoppingKey(key);
    }
  },
);

function toggleSubAgentGroup(id: string, running: boolean): void {
  // R2-FE-P3-01①（round-002）：首击折叠修复——模板实参 g.running 只覆盖前台回合流式（后台
  // 驻留运行组 g.running=false），旧代码以裸实参求当前 open 态：驻留运行组首次点击时
  // isSubAgentGroupExpanded(id, false)=false → 误走「展开」分支，首击无法折叠。此处派生
  // effectiveRunning（传入 running || 该组可见运行），与模板 --open 绑定/展开体 v-if 的
  // isSubAgentVisiblyRunning 同一面；模板字面（@click 实参、--open 绑定）零改动，
  // tdd-activity-f1-f5-verify.ts:840/1224 契约钉保留。
  const effectiveRunning = running || subAgentGroups.value.some((g) => g.parentAgentId === id && isSubAgentVisiblyRunning(g));
  const open = isSubAgentGroupExpanded(id, effectiveRunning);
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
// B5（2026-12-10，边界 3A）：传真实当前回合边界（computeSubAgentTurnBoundary——最后一条真实 user 消息
// 之后），aggregateSubAgentGroups 内部全量聚合再按 isHistorical 分区；不动 sessionStore.turnStartIndex
//（MessageList 流式去重仍用它）。
const subAgentTurnBoundary = computed(() => computeSubAgentTurnBoundary(sessionStore.messages));
const subAgentGroups = computed(() =>
  aggregateSubAgentGroups(sessionStore.messages, {
    turnStartIndex: subAgentTurnBoundary.value,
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
    // A4（2026-12-05）：live 后台任务卡——后台启动型判定与权威 running/终态/真实耗时来源。
    liveBackgroundTasks: Object.values(sessionStore.activeBackgroundTasks),
    // R3-P2-05（2026-12-11）：liveTerminalInCurrentTurn 豁免跨钟域对齐——liveBg.finishedAt 为
    // 客户端时钟，须加上服务端偏移后再与回合边界消息（服务端钟域）比较。
    clockOffsetMs: sessionStore.activeTurnClockOffset,
  }),
);
// B5（2026-12-10，边界 3A）：当前回合 vs 历史任务（N）分区——历史组进折叠抽屉，当前组常驻。
const currentSubAgentGroups = computed(() => subAgentGroups.value.filter((g) => !g.isHistorical));
const historicalSubAgentGroups = computed(() => subAgentGroups.value.filter((g) => g.isHistorical));
// B5（2026-12-10，IR2-P2-06 + F-P1-06）：嵌套 L2 子 Agent 终态单源融合（持久化通知优先 + 终态 live 卡 +
// 子 Agent 内部 L2 终态侧通道），供 § 子Agent 内 ProcessGroup 收敛嵌套工具行（含历史抽屉）。
const taskOutcomesByToolUseId = computed<Record<string, BackgroundTaskOutcome>>(() =>
  mergeBackgroundTaskOutcomes(
    sessionStore.messages,
    backgroundTaskList.value,
    sessionStore.activeSubagentChildTaskOutcomes,
  ),
);

// ── D 点：后台任务卡完整度（关联子 agent 组 / 客户端计时 / 进度时间线 / 输出查看）──
// B5（2026-12-10，IR2-P1-02）：§ 后台任务 只渲染非 Agent 卡（bgGroupOf / focusBgGroup 随 agent 重复块一并移除；
// agent 卡由 § 子Agent 独占展示）。
function isAgentTask(t: BackgroundTask): boolean {
  return t.taskType === 'local_agent' || t.taskType === 'remote_agent';
}
function bgTaskTitle(t: BackgroundTask): string {
  if (isAgentTask(t)) {
    return t.subagentType ? `${t.subagentType} · ${t.description ?? ''}` : (t.description || t.taskId);
  }
  return t.description || t.taskId;
}
// 计时：运行中 → (now - startedAt) 实时跳动（useNow 已因运行中卡保活）；终态 → 统一经
// resolveTaskDurationMs 裁决（F-P2-02：usage.durationMs 正值优先 → finishedAt-startedAt 兜底 →
// 显式 0 兜底，负值钳 0），消除 0 短路与负耗时。
function bgTaskDurationText(t: BackgroundTask): string {
  if (t.status) {
    const ms = resolveTaskDurationMs(t.usage?.durationMs, t.startedAt, t.finishedAt);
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
// B5（2026-12-10）：bgGroupOf/focusBgGroup 随 § 后台任务 的 agent 重复块一并移除（agent 卡由 § 子Agent 独占）。

// B5（2026-12-10，边界 3A）：两区历史折叠抽屉折叠态（默认折叠；切会话复位为 true）。
const subAgentHistoryCollapsed = ref(true);
const bgTaskHistoryCollapsed = ref(true);
// B5：当前区 vs 历史任务（N）分区（非 Agent 后台卡：运行中/未归档进当前区，终态且归档进历史抽屉）。
const currentBgTasks = computed(() => nonAgentBackgroundTasks.value.filter((t) => !t.status || t.archived !== true));
const historicalBgTasks = computed(() => nonAgentBackgroundTasks.value.filter((t) => Boolean(t.status) && t.archived === true));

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
      // B5（2026-12-10，F-P1-01，首行守卫）：历史归属组不写快照——历史中断前台组在新回合绝不因
      // sending 收尾被重新记入 live 值（防僵尸跳表）。
      if (g.isHistorical) continue;
      // IR1-P2-04（round-001 修复）：已停止/失败等终态子 Agent 在后续唤醒回合绝不再被
      // 快照覆盖耗时（旧守卫只看 completed，stopped/failed 会被写入 lastLiveByGroup）。
      if (g.completed || g.terminalStatus != null || !g.startMs) continue;
      const live = (end - g.startMs) / 1000;
      snap[g.parentAgentId] = Math.max(live, g.frozenSeconds ?? 0);
    }
    lastLiveByGroup.value = snap;
  },
);

// R3-P3-07（2026-12-11）：聚焦高亮定时器句柄表（key=目标 id）——短时重复定位同一元素时，
// 写入前先 clearTimeout 同 key 旧句柄并移除旧类再重新高亮，防旧定时器提前摘除新高亮；
// onUnmounted 统一清空全部句柄。回调不删键（已触发句柄的 clearTimeout 为 no-op，覆盖写入
// 与卸载清空已覆盖全生命周期）；1600ms 字面与 --focused class 保持 f1-f5 F4-07 契约钉原形态。
const focusHighlightTimers = new Map<string, ReturnType<typeof setTimeout>>();
function scheduleFocusHighlight(el: HTMLElement, key: string): void {
  const prev = focusHighlightTimers.get(key);
  if (prev) {
    clearTimeout(prev);
    focusHighlightTimers.delete(key);
    el.classList.remove('subagent-group--focused');
  }
  el.classList.add('subagent-group--focused');
  const timer = setTimeout(() => el.classList.remove('subagent-group--focused'), 1600);
  focusHighlightTimers.set(key, timer);
}

// 主流程锚点点击 → 切到子Agent Tab 并定位：滚动 + 短暂高亮目标组。
// B5（2026-12-10，边界 3A）：命中历史抽屉内目标时先展开抽屉、确保目标组展开，再滚动高亮。
watch(
  () => sessionStore.focusedSubAgentId,
  (id) => {
    if (!id) return;
    if (historicalSubAgentGroups.value.some((g) => g.parentAgentId === id)) {
      subAgentHistoryCollapsed.value = false;
    }
    // 确保目标组展开（从 collapsedGroups 移除，向 expandedGroups 添加）。
    const nextCol = new Set(collapsedGroups.value);
    const nextExp = new Set(expandedGroups.value);
    nextCol.delete(id);
    nextExp.add(id);
    collapsedGroups.value = nextCol;
    expandedGroups.value = nextExp;
    nextTick(() => {
      const el = document.getElementById(`subagent-${id}`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        scheduleFocusHighlight(el, id);
      }
      sessionStore.clearFocusedSubAgent();
    });
  },
);

// A4（2026-12-05，A4-03）：BackgroundTaskBar 胶囊点击（非子 Agent 任务）→ 切「后台任务」Tab
// 定位对应卡：滚动 + 1600ms 高亮（与子 Agent 定位同款交互），定位后清单槽防重复触发。
watch(
  () => sessionStore.focusedBackgroundTaskId,
  (id) => {
    if (!id) return;
    // B5（2026-12-10，边界 3A）：命中历史抽屉内后台卡时先展开抽屉、确保目标卡展开，再滚动高亮。
    if (historicalBgTasks.value.some((t) => t.taskId === id)) {
      bgTaskHistoryCollapsed.value = false;
    }
    const nextCol = new Set(collapsedBgTasks.value);
    const nextExp = new Set(expandedBgTasks.value);
    nextCol.delete(id);
    nextExp.add(id);
    collapsedBgTasks.value = nextCol;
    expandedBgTasks.value = nextExp;
    nextTick(() => {
      const el = document.getElementById(`bg-task-${id}`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        scheduleFocusHighlight(el, id);
      }
      sessionStore.clearFocusedBackgroundTask();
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
// R2-FE-P3-01②（round-002）：g.running 只覆盖前台回合流式，后台驻留运行组漏计（指标与
// 状态徽章口径漂移）——改用 isSubAgentVisiblyRunning 单源口径（与展开态/ProcessGroup active 同源）。
const runningSubAgentCount = computed(() => subAgentGroups.value.filter((g) => isSubAgentVisiblyRunning(g)).length);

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
  // B5（2026-12-10，F-P2-01）：active 只由运行中非 Agent 卡驱动——历史归档卡不再让指标卡永久亮起。
  return { text: n > 0 ? `${n} 个任务` : '无', active: runningNonAgentBgCount.value > 0 };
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
  // P8：卸载清全部单停兜底定时器（防幽灵停止）。F-A4-04 收口：请求代号一并失效，
  // 卸载后任何迟回续体都不再动作（token 失配）。
  for (const timer of stoppingTimers.values()) clearTimeout(timer);
  stoppingTimers.clear();
  stoppingRequestTokens.clear();
  // R3-P3-07：卸载清全部聚焦高亮定时器（防卸载后迟回回调触碰已脱离文档的元素）。
  for (const timer of focusHighlightTimers.values()) clearTimeout(timer);
  focusHighlightTimers.clear();
});

// 队列事件监听已全局化到 App.vue（onQueueEvent → taskStore.handleQueueEvent），面板卸载
// （非 chat 路由）不丢事件；此处仅保留重挂载兜底拉取。

// v3：任务列表/队列状态/历史随会话切换（loadOverview 全量拉取）。
watch(
  () => sessionStore.activeSession?.id,
  () => {
    // B5（2026-12-10，边界 3A）：切会话复位两区历史抽屉折叠态（默认收起）。
    subAgentHistoryCollapsed.value = true;
    bgTaskHistoryCollapsed.value = true;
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
              v-for="g in currentSubAgentGroups"
              :id="`subagent-${g.parentAgentId}`"
              :key="g.parentAgentId"
              class="subagent-group"
            >
              <!-- P8：head-row 包裹（零嵌套 <button>）——左展开钮 + 右兄弟停止长按钮。
                   R1-P2-10：--open 绑定/展开体 v-if/ProcessGroup active 改用
                   isSubAgentVisiblyRunning(g)（后台驻留运行组保持自动展开）；
                   B5（IR2-P3-07）：三点动画同改 isSubAgentVisiblyRunning(g) 单源口径（驻留运行期动画不停）；
                   toggle 接线为 f1-f5 既有契约钉零碰撞保留。 -->
              <div class="subagent-group__head-row">
                <button
                  type="button"
                  class="subagent-group__header"
                  :class="{ 'subagent-group__header--open': isSubAgentGroupExpanded(g.parentAgentId, isSubAgentVisiblyRunning(g)) }"
                  @click="toggleSubAgentGroup(g.parentAgentId, g.running)"
                >
                  <span class="subagent-group__icon">🤖</span>
                  <span class="subagent-group__title">{{ g.title }}</span>
                  <span class="subagent-group__duration">⏱{{ subAgentDurationText(g) }}</span>
                  <span class="subagent-group__status" :class="subAgentTaskStatusClass(g)">
                    {{ subAgentDisplayStatusText(g) }}
                    <span v-if="isSubAgentVisiblyRunning(g)" class="subagent-running-dots" aria-hidden="true">
                      <span></span><span></span><span></span>
                    </span>
                  </span>
                  <span class="subagent-group__arrow">›</span>
                </button>
                <TaskStopHoldButton
                  v-if="!bridgeLocked && runningTaskIdForSubAgent(g)"
                  :target-key="`${sessionStore.activeSession?.id ?? ''}:${runningTaskIdForSubAgent(g)}`"
                  :stopping="stoppingTaskKeys.has(stopKeyOf(runningTaskIdForSubAgent(g)!))"
                  label="停止子 Agent"
                  @stop="handleStopTask(runningTaskIdForSubAgent(g)!)"
                />
              </div>
              <div v-if="isSubAgentGroupExpanded(g.parentAgentId, isSubAgentVisiblyRunning(g))" class="subagent-group__body">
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
                  <ProcessGroup v-if="item.type === 'fold'" :messages="item.messages" :stats="item.stats" :active="isSubAgentVisiblyRunning(g)" :task-outcomes="taskOutcomesByToolUseId" />
                  <MessageBubble v-else :message="item.message" />
                </template>
                <!-- B5（F-P2-01#4）：空组体兜底——首消息落库前即停止/失败的预建组，从关联 live 卡取
                     progressDescription / prompt / usage / summary，避免卡片空壳。 -->
                <template v-if="!g.items.length && !subAgentThinkingText(g.parentAgentId) && !subAgentLiveText(g.parentAgentId)">
                  <template v-if="subAgentLiveBg(g)">
                    <div v-if="subAgentLiveBg(g)!.progressDescription" class="bg-task__row bg-task__progress">{{ subAgentLiveBg(g)!.progressDescription }}</div>
                    <div v-if="subAgentLiveBg(g)!.prompt" class="bg-task__row">prompt：{{ bgPromptText(subAgentLiveBg(g)!) }}</div>
                    <div v-if="subAgentLiveBg(g)!.usage?.totalTokens != null || subAgentLiveBg(g)!.usage?.toolUses != null" class="bg-task__row bg-task__usage">
                      <span v-if="subAgentLiveBg(g)!.usage?.totalTokens != null">token {{ subAgentLiveBg(g)!.usage!.totalTokens }}</span>
                      <span v-if="subAgentLiveBg(g)!.usage?.toolUses != null">工具 {{ subAgentLiveBg(g)!.usage!.toolUses }}</span>
                    </div>
                    <div v-if="subAgentLiveBg(g)!.summary" class="bg-task__row">{{ subAgentLiveBg(g)!.summary }}</div>
                  </template>
                </template>
              </div>
            </div>
          </div>
          <!-- B5（边界 3A）：历史任务折叠抽屉（默认折叠；当前区空而历史非空时仍显示抽屉，不吞掉） -->
          <div v-if="historicalSubAgentGroups.length" class="tp-history-drawer" data-testid="subagent-history-drawer">
            <button
              type="button"
              class="tp-history-drawer__toggle"
              :aria-expanded="!subAgentHistoryCollapsed"
              @click="subAgentHistoryCollapsed = !subAgentHistoryCollapsed"
            >
              <span class="tp-history-drawer__arrow">{{ subAgentHistoryCollapsed ? '▸' : '▾' }}</span>
              <span>历史任务（{{ historicalSubAgentGroups.length }}）</span>
            </button>
            <div v-if="!subAgentHistoryCollapsed" class="tp-history-drawer__body subagent-list">
              <div
                v-for="g in historicalSubAgentGroups"
                :id="`subagent-${g.parentAgentId}`"
                :key="g.parentAgentId"
                class="subagent-group"
              >
                <div class="subagent-group__head-row">
                  <button
                    type="button"
                    class="subagent-group__header"
                    :class="{ 'subagent-group__header--open': isSubAgentGroupExpanded(g.parentAgentId, isSubAgentVisiblyRunning(g)) }"
                    @click="toggleSubAgentGroup(g.parentAgentId, g.running)"
                  >
                    <span class="subagent-group__icon">🤖</span>
                    <span class="subagent-group__title">{{ g.title }}</span>
                    <span class="subagent-group__duration">⏱{{ subAgentDurationText(g) }}</span>
                    <span class="subagent-group__status" :class="subAgentTaskStatusClass(g)">
                      {{ subAgentDisplayStatusText(g) }}
                      <span v-if="isSubAgentVisiblyRunning(g)" class="subagent-running-dots" aria-hidden="true">
                        <span></span><span></span><span></span>
                      </span>
                    </span>
                    <span class="subagent-group__arrow">›</span>
                  </button>
                </div>
                <div v-if="isSubAgentGroupExpanded(g.parentAgentId, isSubAgentVisiblyRunning(g))" class="subagent-group__body">
                  <ThinkingBlock v-if="subAgentThinkingText(g.parentAgentId)" :content="subAgentThinkingText(g.parentAgentId)" streaming />
                  <div
                    v-if="subAgentLiveText(g.parentAgentId)"
                    class="subagent-live-text markdown-body"
                    v-html="renderMarkdown(subAgentLiveText(g.parentAgentId))"
                    v-enrich
                    @contextmenu="onLiveTextContextMenu"
                  />
                  <template v-for="item in g.items" :key="item.key">
                    <ProcessGroup v-if="item.type === 'fold'" :messages="item.messages" :stats="item.stats" :active="isSubAgentVisiblyRunning(g)" :task-outcomes="taskOutcomesByToolUseId" />
                    <MessageBubble v-else :message="item.message" />
                  </template>
                  <!-- R3-P3-06（2026-12-11）：历史抽屉空组体兜底——与当前区（上方）同款：首消息落库前
                       即停止/失败的预建组归档进历史后，从关联 live 卡取 progressDescription / prompt /
                       usage / summary，展开不再只剩空白体。 -->
                  <template v-if="!g.items.length && !subAgentThinkingText(g.parentAgentId) && !subAgentLiveText(g.parentAgentId)">
                    <template v-if="subAgentLiveBg(g)">
                      <div v-if="subAgentLiveBg(g)!.progressDescription" class="bg-task__row bg-task__progress">{{ subAgentLiveBg(g)!.progressDescription }}</div>
                      <div v-if="subAgentLiveBg(g)!.prompt" class="bg-task__row">prompt：{{ bgPromptText(subAgentLiveBg(g)!) }}</div>
                      <div v-if="subAgentLiveBg(g)!.usage?.totalTokens != null || subAgentLiveBg(g)!.usage?.toolUses != null" class="bg-task__row bg-task__usage">
                        <span v-if="subAgentLiveBg(g)!.usage?.totalTokens != null">token {{ subAgentLiveBg(g)!.usage!.totalTokens }}</span>
                        <span v-if="subAgentLiveBg(g)!.usage?.toolUses != null">工具 {{ subAgentLiveBg(g)!.usage!.toolUses }}</span>
                      </div>
                      <div v-if="subAgentLiveBg(g)!.summary" class="bg-task__row">{{ subAgentLiveBg(g)!.summary }}</div>
                    </template>
                  </template>
                </div>
              </div>
            </div>
          </div>
        </section>

        <!-- § 后台任务（task_* 编排：后台 Bash / Monitor）。B5（IR2-P1-02）：只渲染非 Agent 卡
             （后台子 Agent 由 § 子Agent 独占，绝不重复渲染）；卡头（计时/状态徽标）+ 进度时间线与输出查看。 -->
        <section v-if="isAll || sessionStore.rightTab === 'background'" class="tp-section" :class="{ 'tp-section--overview': isAll }">
          <div v-if="isAll" class="tp-section__head">
            <span class="tp-section__title">后台任务</span>
            <span v-if="backgroundTaskCount" class="tp-section__count">{{ backgroundTaskCount }}</span>
            <button type="button" class="tp-section__goto" @click="setFilter('background')">只看此类</button>
          </div>
          <div v-if="!nonAgentBackgroundTasks.length" class="task-panel__empty">暂无后台任务</div>
          <div v-else class="subagent-list">
            <div v-for="t in currentBgTasks" :id="`bg-task-${t.taskId}`" :key="t.taskId" class="subagent-group">
              <!-- P8：head-row 包裹（零嵌套 <button>）——左展开钮 + 右兄弟停止长按钮 -->
              <div class="subagent-group__head-row">
                <button
                  type="button"
                  class="subagent-group__header"
                  :class="{ 'subagent-group__header--open': isBgTaskExpanded(t.taskId, !t.status) }"
                  @click="toggleBgTask(t.taskId, !t.status)"
                >
                  <span class="subagent-group__icon">{{ taskIcon(t.taskType) }}</span>
                  <span class="subagent-group__title">{{ bgTaskTitle(t) }}</span>
                  <span v-if="bgTaskDurationText(t)" class="subagent-group__duration">⏱{{ bgTaskDurationText(t) }}</span>
                  <span class="subagent-group__status" :class="t.status === 'stopped' ? 'subagent-group__status--stopped' : t.status === 'failed' ? 'subagent-group__status--failed' : { 'subagent-group__status--running': !t.status }">
                    {{ bgStatusText(t) }}
                    <span v-if="!t.status" class="subagent-running-dots" aria-hidden="true">
                      <span></span><span></span><span></span>
                    </span>
                  </span>
                  <span class="subagent-group__arrow">›</span>
                </button>
                <TaskStopHoldButton
                  v-if="!bridgeLocked && !t.status && Boolean(t.taskId.trim())"
                  :target-key="`${sessionStore.activeSession?.id ?? ''}:${t.taskId}`"
                  :stopping="stoppingTaskKeys.has(stopKeyOf(t.taskId))"
                  @stop="handleStopTask(t.taskId)"
                />
              </div>
              <div v-if="isBgTaskExpanded(t.taskId, !t.status)" class="subagent-group__body">
                <!-- bash / monitor 类卡：当前步骤 + 最近工具 + usage 三项 + 进度时间线 + summary + 终态输出查看 -->
                <div v-if="t.progressDescription" class="bg-task__row bg-task__progress">{{ t.progressDescription }}</div>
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
              </div>
            </div>
          </div>
          <!-- B5（边界 3A）：后台任务历史折叠抽屉（默认折叠；当前区空而历史非空时仍显示抽屉） -->
          <div v-if="historicalBgTasks.length" class="tp-history-drawer" data-testid="bgtask-history-drawer">
            <button
              type="button"
              class="tp-history-drawer__toggle"
              :aria-expanded="!bgTaskHistoryCollapsed"
              @click="bgTaskHistoryCollapsed = !bgTaskHistoryCollapsed"
            >
              <span class="tp-history-drawer__arrow">{{ bgTaskHistoryCollapsed ? '▸' : '▾' }}</span>
              <span>历史任务（{{ historicalBgTasks.length }}）</span>
            </button>
            <div v-if="!bgTaskHistoryCollapsed" class="tp-history-drawer__body subagent-list">
              <div v-for="t in historicalBgTasks" :id="`bg-task-${t.taskId}`" :key="t.taskId" class="subagent-group">
                <div class="subagent-group__head-row">
                  <button
                    type="button"
                    class="subagent-group__header"
                    :class="{ 'subagent-group__header--open': isBgTaskExpanded(t.taskId, !t.status) }"
                    @click="toggleBgTask(t.taskId, !t.status)"
                  >
                    <span class="subagent-group__icon">{{ taskIcon(t.taskType) }}</span>
                    <span class="subagent-group__title">{{ bgTaskTitle(t) }}</span>
                    <span v-if="bgTaskDurationText(t)" class="subagent-group__duration">⏱{{ bgTaskDurationText(t) }}</span>
                    <span class="subagent-group__status" :class="t.status === 'stopped' ? 'subagent-group__status--stopped' : t.status === 'failed' ? 'subagent-group__status--failed' : { 'subagent-group__status--running': !t.status }">
                      {{ bgStatusText(t) }}
                    </span>
                    <span class="subagent-group__arrow">›</span>
                  </button>
                </div>
                <div v-if="isBgTaskExpanded(t.taskId, !t.status)" class="subagent-group__body">
                  <div v-if="t.progressDescription" class="bg-task__row bg-task__progress">{{ t.progressDescription }}</div>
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
                </div>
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
        <span v-if="backgroundTaskCount" class="rail__badge" :class="{ 'rail__badge--live': runningNonAgentBgCount > 0 }">{{ backgroundTaskCount }}</span>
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

/* R1-P2-08（round-001 B6 批）：卡体改 overflow: visible——TaskStopHoldButton 的悬停提示/
   充能百分比气泡（bottom: calc(100% + 6px)）从卡片顶缘向上溢出，hidden 会把首张卡片顶部
   气泡整体裁掉。圆角自管：头行 .subagent-group__header 顶角、末子项（head-row 折叠态或
   body 展开态）底角显式设圆角，杜绝 panel-soft 头底与展开体内容方角穿出卡体圆角。
   横向溢出防线由 body 自身 overflow:hidden 与标题 ellipsis 承担（卡体不再代裁）。 */
.subagent-group {
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-panel);
  overflow: visible;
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
  /* R1-P2-08：卡体 visible 后圆角自管——头行顶角随卡体 radius（panel-soft 底不再被裁直角）。 */
  border-radius: var(--radius-md) var(--radius-md) 0 0;
}

/* R1-P2-08：折叠态（head-row 为末子项）头行补底角；展开态由 body 补底角并接管横向裁切。 */
.subagent-group__head-row:last-child .subagent-group__header {
  border-radius: var(--radius-md) var(--radius-md) var(--radius-md) var(--radius-md);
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

/* P8：手动停止/失败终态徽标（stopped=neutral 系 / failed=danger 系，零硬编码色）。
   R1-P2-13（round-001 B6 批）：次级文字换权威 --color-text-muted（原引用 token 本仓不存在）。 */
.subagent-group__status--stopped {
  color: var(--color-text-muted);
  border-color: var(--color-border-strong);
}

.subagent-group__status--failed {
  color: var(--color-danger);
  border-color: var(--color-danger);
}

/* P8：head-row 包裹层——左展开钮 flex:1 + 右兄弟停止按钮（零嵌套 <button>） */
.subagent-group__head-row {
  display: flex;
  align-items: stretch;
  gap: 4px;
}

.subagent-group__head-row .subagent-group__header {
  flex: 1;
  min-width: 0;
}

/* R2-FE-P2-04（round-002）：TaskStopHoldButton 根元素为 .task-stop-hold-wrap（内层 button 才是
   .task-stop-hold-btn）——scoped CSS 祖先选择器只匹配 head-row 直接子层根元素，旧 .task-stop-hold-btn
   选择器永不命中导致 align-self/margin-right 失效（停止钮顶天立地 + 贴死展开钮）。 */
.subagent-group__head-row .task-stop-hold-wrap {
  align-self: center;
  margin-right: 8px;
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
  /* R1-P2-08：卡体 visible 后展开态底角自管 + 接管卡体原有的横向溢出裁切职责
     （实时正文/落库气泡不出卡体）；头行顶角由 .subagent-group__header 自管。 */
  overflow: hidden;
  border-radius: 0 0 var(--radius-md) var(--radius-md);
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

/* B5（2026-12-10，边界 3A）：两区历史任务折叠抽屉（默认折叠，不拉长当前总览高度） */
.tp-history-drawer {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-top: 8px;
  border-top: 1px dashed var(--color-border);
  padding-top: 6px;
}

.tp-history-drawer__toggle {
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

.tp-history-drawer__toggle:hover {
  color: var(--color-text);
}

.tp-history-drawer__arrow {
  display: inline-block;
  transition: transform 0.15s;
}

.tp-history-drawer__body {
  margin-top: 4px;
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
