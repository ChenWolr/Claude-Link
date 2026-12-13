// task-queue-engine.ts
// 队列任务调度引擎（v3 语义，2026-09-03）。v3 语义以本文件与 queue-eta.ts 注释为准，行为由 scripts/tdd-queue-semantics-v3-verify.ts 锁定（原规格文档已不在仓库）。
//
// 调度器状态（每会话独立）：standby（待命，不计时不出队）/ countdown（倒计时中）/ running（回合执行中）。
// 核心不变量：
//  - status='running' 的唯二入口是 beginUserTurn（普通发送/插话占坑后）与 popExecute（队列任务出队），
//    两者都清 standbyReason；
//  - 回合终态以 result 事件为权威信号（noteTurnOutcome），绝不以 getActiveProcess 存在性做守卫——
//    result 到达时进程可能尚未退出，用进程存在性当守卫会吞掉所有正常 result。幂等靠状态机闸：
//    armAfterTurn/noteTurnOutcome 分派闸要求 status==='running'，armFromUserAction 要求
//    status==='standby'，haltQueue 自身的幂等闸是『standby 且 standbyReason 为 halt_*』
//   （abortHalt 可凭 getActiveProcess 兜底从非 running 态进入，见各函数注释）——重复/迟到
//    result 天然 no-op；
//  - 「重启后绝不自动执行」无闸门设计：引擎所有 Map 启动时为空，倒计时的启动只可能发生在
//    noteTurnOutcome(success)→armAfterTurn 与 armFromUserAction（恢复/全部恢复）两处，runTaskNow
//    则是用户显式动作。没有任何路径会在启动时或开关打开时自发起倒计时，重启后无需唤醒白名单。
import type { BrowserWindow } from 'electron';
import type { Message } from '../../shared/types/session';
import type { QueueState, QueueOverview, ExecutedTaskInfo, ExecutedOutcome, Task } from '../../shared/types/task';
import { IPC_CHANNELS } from '../../shared/constants';
import { resolveQueueDelaySeconds } from '../../shared/queue-config';
import {
  spawnForTask,
  resolveCliSessionId,
  getActiveProcess,
  getKnownTurnOutcome,
  isChatSendLocked,
  hasPendingFirstPrompt,
  getCurrentQueryInstance,
  hasActiveBackgroundTasks,
  // R1-P1-06（2026-12-03 round1 评审）：出队驻留复用/停稳兜底三原语（经 chat-backend 透传）。
  getResidingBackgroundEntry,
  beginResidingTurn,
  killProcessAndWait,
  // BE-02：出队派发时给当前 SDK entry 登记队列任务 ID（驻留异常/停止收口按身份结算挂账）。
  tagCurrentEntryQueueTask,
  // LN-BE-03：non-success 回合归属核对——读当前 entry 的队列任务 ID。
  getEntryQueueTaskId,
  // B2（IR2-P2-02）：驻留复用分支刷清历史挂账归属（只读助手，统一命名不碰内部字段）。
  getEntryOwnedQueueTaskIds,
} from './chat-backend';
// SA-1（turn-projection）：队列回合起点投影登记（turn_started 伴生信号在 popExecute 发射）。
import { noteTurnStarted } from './turn-projection';
import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { isSupportedDirectImage } from './attachment-policy';
import * as path from 'node:path';

// P4（五项增强 2026-12-01）：出队谓词严格区分前台占坑与「任何在飞」——后台子任务未结仅
// 暂缓**自动**出队（armAfterTurn/evaluateDispatch 经 isAnyTurnInFlight 守卫），手动「立即
// 执行」runTaskNow 经 isForegroundTurnInFlight 判定（不含后台任务，允许后台驻留期人工插队，
// P4-TC15）。两者共享三前台分量的单一事实源。
function hasForegroundTurnInFlight(sessionId: string): boolean {
  return isChatSendLocked(sessionId) || hasPendingFirstPrompt(sessionId) || Boolean(getActiveProcess(sessionId));
}

/** hb12-P2-11 原谓词语义（前台分量）：runTaskNow 手动插队守卫专用——不含后台子任务。 */
function isForegroundTurnInFlight(sessionId: string): boolean {
  return hasForegroundTurnInFlight(sessionId);
}

/** P4：自动出队全量谓词——前台占坑 ∪ 活跃后台子任务（任一为真队列不得自动放行）。 */
function isAnyTurnInFlight(sessionId: string): boolean {
  return hasForegroundTurnInFlight(sessionId) || hasActiveBackgroundTasks(sessionId);
}
import type { PreparedAttachmentPrompt } from './attachment-prompt-builder';
import { prepareAttachmentPrompt } from './attachment-prompt-builder';
import { resolveAttachmentRecords } from './attachment-service';
import { getConfig } from './config-manager';
// 「网页访问（局域网）」P2：推送总线——webContents.send 等价收口（web 关闭时行为不变）。
import { pushToMainWindow } from './push-bus';
// X10（R09-F1）：reasoning_replay 自动重试与熔断语义对齐——引擎经此只读查询韧性层状态
// （失败回合是否将被自动重试 / 自动重试回合是否已实际发起），韧性层不反向依赖引擎（无环导入）。
import { willAutoRetryReasoningReplay, consumeAutoRetryDispatched } from './reasoning-replay-auto-retry';
import * as taskRepo from '../database/repositories/task-repo';
import * as sessionRepo from '../database/repositories/session-repo';
import * as messageRepo from '../database/repositories/message-repo';
import { randomUUID } from 'node:crypto';
import { logger } from '../utils/logger';

/** 每会话调度器状态。 */
const queues = new Map<string, QueueState>();
/** 倒计时秒针 interval。 */
const timers = new Map<string, ReturnType<typeof setInterval>>();
/** 倒计时归零主 setTimeout 与直发在飞 1s 顺延重试 timer（hb13-v F2；独立 Map，清理不再动 key 拼接）。 */
const mainTimers = new Map<string, ReturnType<typeof setTimeout>>();
/** 执行代际：cleanupQueue set 后同函数内即 delete，Map 恒空、比对恒过（0===0）——旧 child 迟到 exit 实际由 isQueueGenerationActive 的会话存在性子句失效。 */
const generations = new Map<string, number>();
/** 「本次已执行」历史（方案 A：纯内存、本次运行期、重启清零、上限 50 条，新→旧）。 */
const executedHistory = new Map<string, ExecutedTaskInfo[]>();
/** IR1-P3-05 / BE-01：success 回合带活跃后台任务时延后结算的挂账——绑定**被派发的队列任务 ID**
 *  而非会话桶，驻留期手动 runTaskNow(Q2) 覆盖 currentTaskId 也绝不吞掉 Q1 的结算归属。
 *  FG-R2-1（P1-1）：每会话按 taskId 多槽存放（Map<sessionId, Map<taskId, outcome>>）。
 *  status='running' 只约束前台槽；中间唤醒 + Q2 复用可在同一会话同时持有多个 taskId 的
 *  延后挂账，任何 taskId 的终态出口只消费自己的槽，绝不删除/覆盖其他 taskId 的挂账。
 *  cleanupQueue 会话删除须清此键。 */
const deferredSettlements = new Map<string, Map<string, ExecutedOutcome>>();

/** FG-R2-1：取会话的延后挂账槽（不存在则新建，供 noteTurnOutcome 登记）。 */
function getDeferredSlots(sessionId: string): Map<string, ExecutedOutcome> {
  let slots = deferredSettlements.get(sessionId);
  if (!slots) {
    slots = new Map<string, ExecutedOutcome>();
    deferredSettlements.set(sessionId, slots);
  }
  return slots;
}

/** FG-R2-1：只读查询某 taskId 的延后挂账 outcome（无槽返回 undefined）。 */
function getDeferredOutcome(sessionId: string, taskId: string): ExecutedOutcome | undefined {
  return deferredSettlements.get(sessionId)?.get(taskId);
}

/** FG-R2-1：仅删除指定 taskId 的槽；会话槽清空时一并删会话键（不改变其他 taskId 的挂账）。 */
function deleteDeferredSlot(sessionId: string, taskId: string): void {
  const slots = deferredSettlements.get(sessionId);
  if (!slots) return;
  slots.delete(taskId);
  if (slots.size === 0) deferredSettlements.delete(sessionId);
}

/** FG-R2-1（P1-1）：终态出口结算「除当前 taskId 外」所有遗留挂账——按各自记录的 outcome 结算，
 *  绝不删除/覆盖。场景：Q1 success 挂账期间插入中间唤醒，Q2 复用入队后 Q2 error/interrupted
 *  熔断（不再走 armAfterBackgroundIdle），Q1 的 success 挂账若不在此收口将永久滞留 running。
 *  excludeTaskId 由调用方单独按本回合 outcome 结算（避免本回合 outcome 误写他人挂账）。 */
function settleOtherDeferred(
  sessionId: string,
  mainWindow: BrowserWindow,
  excludeTaskId: string | null,
): void {
  const slots = deferredSettlements.get(sessionId);
  if (!slots || slots.size === 0) return;
  for (const [taskId, outcome] of [...slots]) {
    if (taskId === excludeTaskId) continue;
    if (getDeferredOutcome(sessionId, taskId) !== outcome) continue;
    deleteDeferredSlot(sessionId, taskId);
    settleCurrent(sessionId, outcome, mainWindow, taskId);
  }
}

const EXECUTED_HISTORY_CAP = 50;

/** X10（R09-F1）：熔断原因类型——'reasoning-replay' 为内部值（该失败回合将被韧性层自动重试），
 *  standbyReason / queue_halted 载荷对外仍归一为 failed 语义，渲染层契约不变。 */
export type QueueHaltReason = 'failed' | 'interrupted' | 'reasoning-replay';
/** X10（R09-F1）：最近一次熔断的原因快照（自动重试成功后据此判定是否自愈恢复）。 */
const lastHaltReasons = new Map<string, QueueHaltReason>();
/** X10（R09-F1）：熔断发生时的人工干预序号快照（与 manualInterventionSeqs 比对判定「此后无人工干预」）。 */
const haltInterventionSeqs = new Map<string, number>();
/** X10（R09-F1）：人工队列操作计数（runTaskNow / resumeAllTasks / armFromUserAction /
 *  drainCountdownIfNoRunnable 入口递增——恢复单个/全部、立即执行、暂停/删除均视为用户决断）。 */
const manualInterventionSeqs = new Map<string, number>();

function noteManualQueueIntervention(sessionId: string): void {
  manualInterventionSeqs.set(sessionId, (manualInterventionSeqs.get(sessionId) ?? 0) + 1);
}

function getQueueGeneration(sessionId: string): number {
  return generations.get(sessionId) ?? 0;
}

function isQueueGenerationActive(sessionId: string, generation: number): boolean {
  return getQueueGeneration(sessionId) === generation && sessionRepo.getSession(sessionId) !== null;
}

function emitQueueEvent(
  // P2：推送目标改由 push-bus 的主窗口 getter 统一供给，参数保留占位（调用点签名不动）。
  _mainWindow: BrowserWindow,
  sessionId: string,
  type: string,
  taskId?: string,
  data?: Record<string, unknown>,
): void {
  pushToMainWindow(IPC_CHANNELS.QUEUE_EVENT, {
    sessionId,
    type,
    taskId,
    data,
  });
}

function getOrCreateQueue(sessionId: string): QueueState {
  let state = queues.get(sessionId);
  if (!state) {
    state = {
      sessionId,
      status: 'standby',
      standbyReason: 'restart',
      countdownRemaining: 0,
      currentTaskId: null,
    };
    queues.set(sessionId, state);
  }
  return state;
}

/** 清掉该会话的秒针 interval 与归零主 timer（幂等）。 */
function cancelTimers(sessionId: string): void {
  const interval = timers.get(sessionId);
  if (interval) {
    clearInterval(interval);
    timers.delete(sessionId);
  }
  const main = mainTimers.get(sessionId);
  if (main) {
    clearTimeout(main);
    mainTimers.delete(sessionId);
  }
}

/** 状态迁移后的权威快照通道：渲染层整体替换 queueState。 */
function emitStateChanged(mainWindow: BrowserWindow, sessionId: string): void {
  const state = getOrCreateQueue(sessionId);
  emitQueueEvent(mainWindow, sessionId, 'state_changed', undefined, { state: { ...state } });
}

/**
 * LN-BE-03：判断本次 non-success 终态是否属于该会话挂账的队列任务。
 * 有挂账 + 当前 entry 的队列归属（queueTaskId）与挂账 taskId 不一致（含已清归属 null：
 * 驻留期用户插话的新回合）→ 返回 false，表示不得用本回合 outcome 改写 Q1 的 success 挂账。
 * 无挂账 / entry 归属一致 / 无 entry 的传统兜底调用点 → 返回 true（既有语义零变化）。
 */
function turnOwnsDeferredSettlement(sessionId: string, taskId: string): boolean {
  // FG-R2-1：多槽化后按 taskId 精确核对——只有本 taskId 确有挂账、且当前 entry 归属与之不符时
  // 才拒绝改写；其他 taskId 的挂账不影响本回合对自己的终态结算。
  if (getDeferredOutcome(sessionId, taskId) === undefined) return true;
  const turnOwner = getEntryQueueTaskId(sessionId);
  // undefined=无 entry（legacy 兜底，无归属证据）→ 照旧；null=entry 存在但归属已清（插话
  // 新回合）→ 与挂账不符，拒绝改写；string=队列派发归属，一致才允许。
  if (turnOwner === undefined) return true;
  return turnOwner === taskId;
}

/** 结算指定队列任务回合：历史条目定终态 + DB 落终态 + 发 task_settled。
 *  中断路径（两段式 abort 兜底只 emitExit 不发 result 事件）依赖此事件更新渲染层历史
 *  与 markStopped——它是中断收口在渲染层的唯一信号。taskId 由挂账显式指定（BE-01：
 *  驻留期手动插队后前台槽已属 Q2，结算 Q1 绝不能误读 currentTaskId）。幂等：历史
 *  running 条目与 DB running 状态双闸，重复调用只发一次 task_settled。
 *  无参数重载保留：既有当前槽路径（abortHalt/prepare 失败等）语义零变化。 */
function settleCurrent(sessionId: string, outcome: ExecutedOutcome, mainWindow: BrowserWindow, explicitTaskId?: string): void {
  const state = queues.get(sessionId);
  const taskId = explicitTaskId ?? state?.currentTaskId;
  if (!taskId) return;
  const history = executedHistory.get(sessionId) ?? [];
  const entry = history.find((h) => h.taskId === taskId && h.outcome === 'running');
  if (entry) {
    entry.outcome = outcome;
    entry.settledAt = new Date().toISOString();
  }
  // hb10 P2-13：终态落库（updateTaskResult 死代码启用）——DB 行不再永久 running，重启
  // resetRunningTasks 不再把本会话已结算任务误翻 failed。按 outcome 映射复用现有 repo 函数
  //（不扩列）：success→completed（updateTaskResult）；failed→updateTaskError；
  // interrupted→cancelled（completed_at 同写）。幂等：DB running 判据 + currentTaskId 闸防重入。
  const taskRow = taskRepo.getTask(taskId);
  if (taskRow && taskRow.status === 'running') {
    if (outcome === 'success') {
      taskRepo.updateTaskResult(taskId, taskRow.result ?? '', null, null);
    } else if (outcome === 'failed') {
      taskRepo.updateTaskError(taskId, taskRow.errorMessage ?? '任务失败');
    } else {
      taskRepo.updateTaskStatus(taskId, 'cancelled');
    }
  }
  // 只在仍拥有前台槽时才清（BE-01：Q1 挂账结算时 currentTaskId 已属 Q2，绝不误清）。
  if (state && state.currentTaskId === taskId) state.currentTaskId = null;
  logger.info(`[queue] settle task=${taskId} outcome=${outcome} session=${sessionId}`);
  emitQueueEvent(mainWindow, sessionId, 'task_settled', taskId, { outcome });
}

/** 用户直发占坑成功后的回合开始：插话顶掉倒计时（规则 #4 的唯一取消载体）+ 置 running。
 *  standbyReason 描述的是「为什么待命」，回合开始即成历史，置 null。 */
export function beginUserTurn(sessionId: string, mainWindow: BrowserWindow): void {
  const state = getOrCreateQueue(sessionId);
  cancelTimers(sessionId);
  state.status = 'running';
  state.standbyReason = null;
  state.countdownRemaining = 0;
  logger.info(`[queue] beginUserTurn session=${sessionId}`);
  emitStateChanged(mainWindow, sessionId);
}

/** 全量倒计时（每次现取配置——进行中的旧倒计时不受配置修改影响，改配置只影响下一轮）。
 *  入口先 cancelTimers（幂等）并置 standbyReason=null（防 halt_* 残留：熔断→恢复→倒计时中
 *  渲染层 queuePausedNow 须已复位）。 */
function startCountdown(sessionId: string, mainWindow: BrowserWindow): void {
  const state = getOrCreateQueue(sessionId);
  cancelTimers(sessionId);

  const intervalSeconds = resolveQueueDelaySeconds(getConfig().taskDelayMinutes);
  state.standbyReason = null;
  state.status = 'countdown';
  state.countdownRemaining = intervalSeconds;
  // hb13-v A1/F3：倒计时全长快照随 QueueState 下发——旧实现只走 countdown_started 载荷由渲染层
  // 回填，随即被 state_changed/overview 整体替换抹除（快照恒 undefined，etaFor 优先快照从未生效）。
  // 快照在状态对象上，整体替换自然携带；仅 countdown/running 消费（下一轮 startCountdown 刷新）。
  state.intervalSeconds = intervalSeconds;
  emitQueueEvent(mainWindow, sessionId, 'countdown_started', undefined, { seconds: intervalSeconds });
  emitStateChanged(mainWindow, sessionId);

  // hb13-v A1（F1/F2）：出队资格判定收口为单一函数——主回调与重试回调共用，消除闭包捕获顺序
  //（旧实现重试闭包引用声明在后、且早退路径不初始化的 runnable，重试触发即 TDZ ReferenceError，
  // 被 index.ts 全局吞掉后引擎卡 countdown(0)）；出队时现取 pending，不持陈旧快照。
  function evaluateDispatch(): void {
    if (!isQueueGenerationActive(sessionId, generation)) return;
    if (state.status === 'running') return; // 插话/重发接管：running 归属新回合，不动
    if (state.status !== 'countdown') {
      state.status = 'standby';
      state.standbyReason = null;
      state.countdownRemaining = 0;
      emitStateChanged(mainWindow, sessionId);
      return;
    }
    // hb12-P2-11：直发在飞（谓词含 chatSendLocks/pendingFirstPrompt）→ ~1s 短延迟重试重排，
    // 不可直接放弃（否则卡 countdown(0)）；重试仍命中再顺延（timer 内递归同一守卫链）。
    // hb13-v F2：不设重试上限——1s 固定间隔无限顺延（不变量：不出队也不丢任务，最终出队或被
    // abort/删任务/开关关/插话接管等 cancelTimers 或状态迁移路径收口）；重试 timer 登记进
    // mainTimers，cancelTimers 可收口。
    if (isChatSendLocked(sessionId) || hasPendingFirstPrompt(sessionId)) {
      state.countdownRemaining = 0;
      const retryTimer = setTimeout(evaluateDispatch, 1000);
      if (typeof retryTimer.unref === 'function') retryTimer.unref();
      mainTimers.set(sessionId, retryTimer);
      return;
    }
    if (getActiveProcess(sessionId)) {
      // hb12-ENG-02（收窄）：重发占坑（beginUserTurn 置 running）——占坑已发生但引擎未及置 running（beginUserTurn 迟到）时收口 standby。
      state.status = 'standby';
      state.standbyReason = null;
      state.countdownRemaining = 0;
      emitStateChanged(mainWindow, sessionId);
      return;
    }
    // P4（P4-TC12）：出队前最后一道后台守卫——防「后台子任务恰在倒计时归零瞬间启动/仍在跑」
    // 的竞态提前弹出下一任务截断大任务。命中即收口 standby（不启动重试：后台收口后由
    // armAfterBackgroundIdle 恢复 arming），不 popExecute。全量谓词 isAnyTurnInFlight 同时
    // 覆盖前台三分量（前两道守卫已各自早退，此处收口后台维度）。
    if (isAnyTurnInFlight(sessionId)) {
      state.status = 'standby';
      state.standbyReason = null;
      state.countdownRemaining = 0;
      emitStateChanged(mainWindow, sessionId);
      return;
    }
    const runnable = taskRepo.getPendingTasks(sessionId);
    if (!runnable.length) {
      state.status = 'standby';
      state.standbyReason = null;
      state.countdownRemaining = 0;
      emitStateChanged(mainWindow, sessionId);
      return;
    }
    void popExecute(sessionId, mainWindow, runnable[0]).catch((e) => {
      logger.error(`popExecute threw (session ${sessionId})`, e);
    });
  }

  const generation = getQueueGeneration(sessionId);
  const countdownInterval = setInterval(() => {
    state.countdownRemaining -= 1;
    emitQueueEvent(mainWindow, sessionId, 'countdown_tick', undefined, {
      remaining: state.countdownRemaining,
    });
    if (state.countdownRemaining <= 0) {
      clearInterval(countdownInterval);
    }
  }, 1000);
  timers.set(sessionId, countdownInterval);

  const mainTimer = setTimeout(() => {
    cancelTimers(sessionId);
    // 归零回调守卫与出队资格判定统一收口在 evaluateDispatch（见上）：竞态防双执行、
    // 直发在飞 1s 顺延重试、ENG-02 占坑收口、空队列收口、出队。
    evaluateDispatch();
  }, intervalSeconds * 1000);
  mainTimers.set(sessionId, mainTimer);
}

/** 回合正常结束后的 arming（仅 noteTurnOutcome(success) 调用）：有开关且有未暂停 pending →
 *  全量倒计时；否则 standby（开关关时保留 switch_off 语义，面板文案不回退成「待命中」）。
 *  P4（P4-TC12）：仍有活跃后台子任务（主 result 已到、子任务继续跑）→ 不启动倒计时也不
 *  熔断，收口 standby 待命——待全部后台任务回调收口后由 armAfterBackgroundIdle 恢复 arming
 *  （防后台任务运行期提前出队下一任务截断大任务）。 */
function armAfterTurn(sessionId: string, mainWindow: BrowserWindow): void {
  const state = queues.get(sessionId);
  if (!state || state.status !== 'running') return;
  const queueEnabled = getConfig().queueEnabled === true;
  // P4：后台子任务未结守卫（先于 startCountdown——后台运行期绝不自动出队；手动 runTaskNow
  // 走 isForegroundTurnInFlight 不受此守卫影响）。开关关时后台守卫不适用（无自动出队语义）。
  if (queueEnabled && hasActiveBackgroundTasks(sessionId)) {
    state.status = 'standby';
    state.standbyReason = null;
    state.countdownRemaining = 0;
    emitStateChanged(mainWindow, sessionId);
    return;
  }
  if (queueEnabled && taskRepo.getPendingTasks(sessionId).length > 0) {
    startCountdown(sessionId, mainWindow);
    return;
  }
  state.status = 'standby';
  state.standbyReason = queueEnabled ? null : 'switch_off';
  state.countdownRemaining = 0;
  emitStateChanged(mainWindow, sessionId);
}

/** P4（P4-TC13）：后台子任务全部收口后的 arming 恢复挂点（P5 sdk-backend 后台归零收口时调用；
 *  armAfterBackgroundIdle 语义=「回合自然完成」队列记账，与 noteTurnOutcome(success) →
 *  armAfterTurn 同向——本回合 result 已先按 success 挂账，此处按挂账任务 ID 结算并恢复 arming）。
 *  守卫链与 armFromUserAction 同型：countdown 已在走 no-op（不打断不重置）、running 交给 armAfterTurn、
 *  后台残留守卫（防归零瞬间撞上运行中后台任务）、开关关/无 pending 早退；空闲且有未暂停
 *  pending → 全量倒计时恢复自动出队（队列不永久饿死）。
 *  BE-01 / FG-R2-1：结算按各挂账自身的 taskId 显式指定，不依赖 currentTaskId——驻留期手动插队
 *  Q2 后 currentTaskId 已属 Q2，Q1 仍按自身身份落库/历史/task_settled，Q2 槽不被误清。
 *  BE-02：异常/停止/接管出口经 settleDeferredTask 幂等消费，本入口只在自然归零时结算 success。 */
export function armAfterBackgroundIdle(sessionId: string, mainWindow: BrowserWindow): void {
  const state = queues.get(sessionId);
  if (!state) return;
  // IR1-P3-05 / BE-01：后台全部归零才结算此前延后的 Q1（success），随后按队列规则 arm Q2。
  // 先结算再 arm——success 结算清 currentTaskId（若仍属于 Q1），armAfterTurn 的 standing 判据相应刷新；
  // 有后台残留时既不结算也不 arm（收口挂点由 sdk-backend 保证只在归零后到达）。
  // FG-R2-1：多槽消费——后台归零后把本会话**全部**延后挂账逐个按自身 taskId/outcome 结算；
  // 只删各自的槽，任何 taskId 的结算都不牵连另一个 taskId（Q2 终态不得吞 Q1 挂账）。
  const slots = deferredSettlements.get(sessionId);
  if (slots && slots.size > 0) {
    if (hasActiveBackgroundTasks(sessionId)) return;
    // 快照为数组后逐个消费：settleCurrent 只清当前 taskId 自己的槽，其他槽保持挂账；
    // 结算中若被并发再登记新槽（异步 result 迟到），不影响本轮已快照的槽集合。
    for (const [taskId, outcome] of [...slots]) {
      if (getDeferredOutcome(sessionId, taskId) !== outcome) continue; // 已被其他出口消费
      deleteDeferredSlot(sessionId, taskId);
      settleCurrent(sessionId, outcome, mainWindow, taskId);
    }
  }
  if (state.status === 'countdown') return;
  if (state.status === 'running') return;
  if (hasActiveBackgroundTasks(sessionId)) return;
  if (getConfig().queueEnabled !== true) return;
  if (taskRepo.getPendingTasks(sessionId).length === 0) return;
  if (isForegroundTurnInFlight(sessionId)) return;
  startCountdown(sessionId, mainWindow);
}

/** BE-02：驻留异常/停止/接管出口的队列挂账收口（由 sdk-backend 在 entry 收口时按所属 entry 调用）。
 *  taskId/outcome 由调用方显式指定，幂等：deferred 键不存在即 no-op（迟到 exit 不得结算新任务）；
 *  只有挂账 taskId 与本入口给定的身份一致才结算，防止旧 entry 的迟到收口误伤新任务。
 *  自然到期路径由 armAfterBackgroundIdle 消费（同样按 taskId）；本入口专供异常/停止/接管。
 *  返回是否实际消费了挂账（供调用方诊断，不改变行为）。 */
export function settleDeferredTask(
  sessionId: string,
  taskId: string,
  outcome: ExecutedOutcome,
  mainWindow: BrowserWindow,
): boolean {
  // FG-R2-1：只消费本 taskId 的槽；其他 taskId 的挂账（如中间唤醒后仍存活的 Q1）原样保留。
  if (getDeferredOutcome(sessionId, taskId) === undefined) return false;
  deleteDeferredSlot(sessionId, taskId);
  settleCurrent(sessionId, outcome, mainWindow, taskId);
  // FG-R2-1（P1-1）：非 success 出口（异常/停止/接管，emitExit → settleEntryQueueTask）会熔断队列、
  // 不再有 armAfterBackgroundIdle 收口机会——把其他 taskId 的遗留挂账按各自 outcome 一并结算。
  // success 出口不在此刷新（由 armAfterBackgroundIdle 统一收口，避免复用过渡期误结算）。
  if (outcome !== 'success') settleOtherDeferred(sessionId, mainWindow, taskId);
  return true;
}

/** B2（IR2-P2-02 / F-P1-02）：孤儿挂账收口——按该 taskId 槽内**原本已记账**的 outcome 严格结算
 *  （绝不用后续崩溃/唤醒的 outcome 覆写 Q1 的 success，护住 LN-BE-03）。幂等：槽不存在（已被别的
 *  出口消费/从未挂账）即返回 false，迟到多次调用零副作用。
 *  代际/身份守卫天然成立：只消费本 taskId 自己的槽，绝不触碰其他任务（新代际任务）——清盘面严格
 *  按 taskId 隔离，会话/代际隔离由调用方（emitExit 只遍历本 entry.ownedQueueTaskIds）保证。
 *  R3-M-04（round-003）：移除从未被消费的 opts.skipQueueStateTransition 死参（历史遗留 void
 *  占位）——settleCurrent 按显式 taskId 只清自己槽，天然不误扰即将接管 running 的 Q2。
 *  队列态恢复不在本函数（configured 于 runQuery finally / finishKill 收口后统一经
 *  recoverOrphanedQueueAfterExit 执行——那刻 entry 已摘除、!isAnyTurnInFlight 才真实成立）。 */
export function settleOrphanedDeferredTask(
  sessionId: string,
  taskId: string,
  mainWindow: BrowserWindow,
): boolean {
  const storedOutcome = getDeferredOutcome(sessionId, taskId);
  if (storedOutcome === undefined) return false;
  deleteDeferredSlot(sessionId, taskId);
  // 严格按该槽原已记账的 outcome 结算（如 Q1 的 'success'），绝不用后续唤醒/崩溃覆写。
  settleCurrent(sessionId, storedOutcome, mainWindow, taskId);
  return true;
}

/** B2（IR2-P2-02 / F-P1-02 第二段）：孤儿挂账结算后恢复队列态——仅在 entry 已摘除且 !isAnyTurnInFlight
 *  真实成立的收口点（runQuery finally 的 settleOrphanedBackgroundTasks+deleteEntry 之后 / finishKill
 *  收口后）调用。守卫：队列须仍是 'running' 且前台槽已空（Q1 结算后 currentTaskId 已清），且无任何
 *  在飞回合——满足才按 abnormalExit 熔断（failed/interrupted）或恢复 arming，把残留 'running'
 *  确定性收口到合法态，彻底解开死锁。幂等：非 running / 有前台槽 / 有在飞回合均 no-op。 */
export function recoverOrphanedQueueAfterExit(
  sessionId: string,
  mainWindow: BrowserWindow,
  opts: { abnormalExit: boolean; userInterrupted: boolean },
): void {
  const state = queues.get(sessionId);
  if (!state || state.status !== 'running' || state.currentTaskId !== null) return;
  if (isAnyTurnInFlight(sessionId)) return;
  logger.info(`[queue] recoverOrphanedQueueAfterExit session=${sessionId} abnormal=${opts.abnormalExit} userInterrupted=${opts.userInterrupted}`);
  if (opts.abnormalExit) {
    haltQueue(sessionId, opts.userInterrupted ? 'interrupted' : 'failed', mainWindow);
  } else {
    armAfterTurn(sessionId, mainWindow);
  }
}

/** 用户动作触发的 arming（恢复单个/全部恢复/TASK_SET_PAUSED 恢复路径）：standby 且无活动回合
 *  且开关开且有未暂停 pending → 全量倒计时。countdown 已在走时 no-op（「不打断不重置」）；
 *  回合中 no-op（交给 armAfterTurn）。
 *  R1-P2-06（2026-12-03 round1 评审）：守卫改全量谓词 isAnyTurnInFlight——旧 getActiveProcess
 *  对 background_waiting 驻留态判否（前台占坑已释放），后台子任务运行期点「恢复」会起假倒计时，
 *  归零后被 evaluateDispatch 弹回 standby（假动作噪声 + 与 P4 自动出队守卫语义冲突）。 */
export function armFromUserAction(sessionId: string, mainWindow: BrowserWindow): void {
  // X10（R09-F1）：TASK_SET_PAUSED 恢复路径的人工动作（无论 arm 是否起计时）都计为用户决断。
  noteManualQueueIntervention(sessionId);
  const state = queues.get(sessionId);
  if (!state || state.status !== 'standby') return;
  if (isAnyTurnInFlight(sessionId)) return;
  if (getConfig().queueEnabled !== true) return;
  if (taskRepo.getPendingTasks(sessionId).length === 0) return;
  startCountdown(sessionId, mainWindow);
}

/** 熔断：该会话全部 pending 任务置 paused → standby(halt_*)。
 *  幂等闸带 status 条件：已处熔断待命态（standby + halt_*）才直接 return——防 exit 兜底/迟到
 *  事件把 halt_interrupted 覆盖成 halt_failed；熔断→恢复→countdown→再失败时 status 已非
 *  standby（running/countdown），第二次熔断是合法的，不得拦截。
 *  N9：队列开关联动闸——开关关时普通直发回合的失败/中断不得熔断（「开关关：任务状态不动」，
 *  与 armFromUserAction / runTaskNow 的开关闸同语义）。
 *  R1（复查 2026-09-08）：开关关时 beginUserTurn（无开关闸）已把直发回合置 running——早退前须
 *  把 running 收口为 standby(switch_off)，否则回合失败/中断后引擎卡 running（面板假象
 *  「回合执行中…」、armFromUserAction 等 standby 依赖路径被阻塞）。任务状态不动（不
 *  pauseAllPending）、不广播 queue_halted；countdown 理论上不存在（onQueueEnabledChanged(false)
 *  已收口），standby 则 no-op。
 *  X10（R09-F1）：reason 新增内部值 'reasoning-replay'（该失败回合将被韧性层自动重试一次）——
 *  standbyReason / queue_halted 对外仍呈 failed 语义；自动重试实际发起且成功、且熔断后无人工
 *  队列操作时，由 noteTurnOutcome 成功分支的 maybeResumeAfterAutoRetry 自愈熔断残留。 */
export function haltQueue(sessionId: string, reason: QueueHaltReason, mainWindow: BrowserWindow): void {
  const state = queues.get(sessionId);
  if (!state) return;
  if (getConfig().queueEnabled !== true) {
    if (state.status === 'running') {
      state.status = 'standby';
      state.standbyReason = 'switch_off';
      state.countdownRemaining = 0;
      logger.info(`[queue] halt suppressed (switch off) session=${sessionId} reason=${reason} → standby(switch_off)`);
      emitStateChanged(mainWindow, sessionId);
    }
    return;
  }
  if (state.status === 'standby' && (state.standbyReason === 'halt_failed' || state.standbyReason === 'halt_interrupted')) {
    return;
  }
  cancelTimers(sessionId);
  taskRepo.pauseAllPending(sessionId);
  // X10（R09-F1）：记录熔断原因 + 当时的干预序号快照——自动重试成功后仅在「无人工干预」时自愈。
  lastHaltReasons.set(sessionId, reason);
  haltInterventionSeqs.set(sessionId, manualInterventionSeqs.get(sessionId) ?? 0);
  state.status = 'standby';
  state.standbyReason = reason === 'interrupted' ? 'halt_interrupted' : 'halt_failed';
  state.countdownRemaining = 0;
  logger.info(`[queue] halt session=${sessionId} reason=${reason}`);
  emitStateChanged(mainWindow, sessionId);
  emitQueueEvent(mainWindow, sessionId, 'queue_halted', undefined, {
    // 'reasoning-replay' 是引擎内部标记：渲染层 queue_halted 契约仍为 'failed' | 'interrupted'。
    reason: reason === 'reasoning-replay' ? 'failed' : reason,
  });
}

/** CHAT_ABORT 专用熔断挂点（killProcess 仍由 handler 调，引擎不自己 kill）：
 *  守卫以引擎状态机为主判据（running）+ 活动进程兜底——与 killProcess 是否同步移除占坑记录的
 *  时序解耦。result('aborted') 先到并已 halt 时：status 已非 running，但进程可能仍未退出而使
 *  守卫放行——不重复熔断由 settleCurrent 的 currentTaskId 失配与 haltQueue 的 halt_* 幂等闸兜住。
 *  空闲误按 → 双判据皆假 → 不熔断。先 settleCurrent（中断路径无 result，这是唯一结算时机，
 *  并令 popExecute 的 exit 兜底因 currentTaskId 不匹配而失效，防 reason 被覆盖），再熔断。 */
export function abortHalt(sessionId: string, mainWindow: BrowserWindow): void {
  const state = queues.get(sessionId);
  const running = state ? state.status === 'running' : false;
  if (!running && !getActiveProcess(sessionId)) return;
  logger.info(`[queue] abortHalt session=${sessionId}`);
  // LN-BE-03：用户中断驻留期「自己的插话回合」时，currentTaskId 仍指 Q1，但本回合归属已清
  // （queueTaskId=null）——不得把 Q1 的 success 挂账改写成 interrupted。按 Q1 原挂账 outcome
  // （success）结算 Q1，中断自身仍照常熔断队列。
  const currentTask = state?.currentTaskId;
  if (currentTask && !turnOwnsDeferredSettlement(sessionId, currentTask)) {
    // FG-R2-1：多槽化——按当前前台 taskId 自己的挂账结算（无挂账则退回 interrupted），
    // 只删该 taskId 的槽；其他 taskId 的挂账不动。
    const original = getDeferredOutcome(sessionId, currentTask);
    logger.info(`[queue] abortHalt 插话回合按挂账结算 session=${sessionId} deferred=${currentTask} original=${original ?? 'n/a'}`);
    deleteDeferredSlot(sessionId, currentTask);
    settleCurrent(sessionId, original ?? 'interrupted', mainWindow, currentTask);
  } else {
    settleCurrent(sessionId, 'interrupted', mainWindow);
  }
  // FG-R2-1（P1-1）：中断走熔断，不再有 armAfterBackgroundIdle 收口——其他 taskId 的遗留挂账
  // 按各自 outcome 一并结算，防中间唤醒后的 Q1 success 挂账在中断链里永久滞留 running。
  settleOtherDeferred(sessionId, mainWindow, currentTask ?? null);
  haltQueue(sessionId, 'interrupted', mainWindow);
}

/** X10（R09-F1）自愈：reasoning_replay 自动重试成功后的熔断残留恢复。条件：上次熔断源于
 *  「将被自动重试的失败」（lastHaltReason==='reasoning-replay'）且熔断后无任何人工队列操作
 *  （manualInterventionSeqs 与熔断时快照一致——用户手动恢复/暂停/立即执行/删除过的队列不代作决定）。
 *  命中则整批 resumeAllPending（任务模型无「暂停来源」字段，无法区分 halt 暂停与人工暂停——按
 *  计划最小实现取舍整批恢复，偏差见实施报告）；arming 交回紧随其后的 armAfterTurn（pending 已
 *  恢复 → 正常起倒计时；开关关 → standby(switch_off)，与 resumeAllTasks 的降级语义一致）。
 *  不命中也消费记录（一次性，不跨熔断残留；后续熔断会重写快照）。
 *  X10 followup（2026-10-07）：恢复后经 QUEUE_EVENT 补发 queue_auto_resumed——resumeAllPending
 *  在主进程内部完成、不经 IPC 返回值，渲染层 queue_halted 置的 paused=true 需对称翻转信号，
 *  否则任务行残留「已暂停」徽标且 etaFor 只数未暂停任务导致无 ETA。
 *  Rv3-3（2026-10-07 review followup）：实际恢复分支另落一条用户可见 system 提示
 *  （persisted_message）——自动恢复不再对用户不可见；人工干预跳过路径不发。 */
function maybeResumeAfterAutoRetry(sessionId: string, mainWindow: BrowserWindow): void {
  if (lastHaltReasons.get(sessionId) !== 'reasoning-replay') return;
  const haltSeq = haltInterventionSeqs.get(sessionId) ?? 0;
  lastHaltReasons.delete(sessionId);
  haltInterventionSeqs.delete(sessionId);
  if ((manualInterventionSeqs.get(sessionId) ?? 0) !== haltSeq) {
    logger.info(`[queue] auto-resume skipped (manual queue intervention) session=${sessionId}`);
    return;
  }
  taskRepo.resumeAllPending(sessionId);
  logger.info(`[queue] auto-resume after reasoning-replay retry success session=${sessionId}`);
  emitQueueEvent(mainWindow, sessionId, 'queue_auto_resumed');
  // Rv3-3（2026-10-07 review followup）：自动恢复对用户不可见（熔断暂停的任务被静默翻回执行
  // 序列）——照 killProcess interaction_cancelled 落库模式补一条用户可见系统提示。
  try {
    const persisted = messageRepo.createMessage({
      sessionId,
      role: 'system',
      content: '上游瞬时错误已自动重试成功，已恢复队列',
      eventType: 'system',
      processKind: 'system:queue_auto_resumed',
      title: '队列已自动恢复',
      isError: false,
    });
    pushToMainWindow(IPC_CHANNELS.CHAT_EVENT, {
      sessionId,
      event: { type: 'persisted_message', message: persisted },
    });
  } catch (err) {
    logger.error(`[queue] persist auto-resume notice failed [${sessionId}]`, err);
  }
}

/** 中央 result 钩子（sdk-backend forwardEvent 调用）。不设进程存在性守卫——result 事件本身就是
 *  回合结束的权威信号（见文件头注释）。先结算队列任务回合（若有），再按 status==='running'
 *  幂等闸分派：success→armAfterTurn（唤醒事件三）；error/interrupted→haltQueue（熔断）。
 *  入口行日志（带当时 status）：result 与 exit 兜底到达顺序的时序实证依据（B19）。 */
export function noteTurnOutcome(sessionId: string, outcome: 'success' | 'error' | 'interrupted', mainWindow: BrowserWindow): void {
  const state = queues.get(sessionId);
  logger.info(`[queue] outcome session=${sessionId} outcome=${outcome} status=${state?.status ?? 'none'} currentTask=${state?.currentTaskId ?? 'none'}`);
  if (state && state.currentTaskId) {
    const taskId = state.currentTaskId;
    // ExecutedOutcome 无 'error' 档（typecheck 存量缺口）：错误回合按渲染层四态映射为 'failed'。
    const outcomeValue: ExecutedOutcome = outcome === 'error' ? 'failed' : outcome;
    // IR1-P3-05 / BE-01：success + 仍有活跃后台任务时 Q1 不即刻结算（提前出队会挤占/打断
    // 正在汇合的后台子 Agent）；挂账绑定 Q1 的 taskId，交 armAfterBackgroundIdle 待全部后台
    // 归零后按原 ID 结算并按队列规则调度 Q2。非 success / 无后台任务的路径照旧即刻 settle，
    // 既有队列语义零变化。BE-02：异常/停止出口由 sdk-backend 经 settleDeferredTask 收口。
    if (outcome === 'success' && hasActiveBackgroundTasks(sessionId)) {
      // FG-R2-1 / P1-1：按 taskId 多槽挂账——不同 taskId 的挂账并存，互不删除/覆盖。
      // 同 taskId 重复 result（幂等）只覆盖同一槽的 outcome，不重复结算。
      // 中间唤醒回合（currentTaskId 仍指 Q1，entry.queueTaskId 已清）的 success + 后台活跃
      // 只刷新 Q1 自己的槽，不牵连其他 taskId；Q2 复用入队后其 error/interrupted 只消费 Q2 槽。
      // J4：保留 deferredSettlements.set 字面（selftest-settings-mapping 幂等闸契约钉），此处 set
      // 的是「会话 → taskId 槽 Map」的会话键，内部槽按 taskId 写入（多槽语义零变化）。
      const slots = getDeferredSlots(sessionId);
      slots.set(taskId, outcomeValue);
      deferredSettlements.set(sessionId, slots);
    } else {
      // LN-BE-03：非 success 回合若由用户插话（entry 归属已清）触发，currentTaskId 虽仍指 Q1，
      // 但本回合失败/中断不属于 Q1——按 Q1 原挂账 outcome（success）结算 Q1，绝不把插话回合的
      // failed/interrupted 写到 Q1 头上；本回合只走下方队列熔断既有语义。
      // 归属一致 / 无挂账 / legacy 无 entry 兜底：既有即刻 settle 语义零变化。
      // FG-R2-1：非 success 出口只消费本 taskId 自己的槽（deleteDeferredSlot），不整槽删除会话桶。
      if (outcome !== 'success' && !turnOwnsDeferredSettlement(sessionId, taskId)) {
        const original = getDeferredOutcome(sessionId, taskId);
        logger.info(`[queue] outcome non-success 插话回合按挂账结算 session=${sessionId} deferred=${taskId} original=${original ?? 'n/a'} outcome=${outcome}`);
        deleteDeferredSlot(sessionId, taskId);
        settleCurrent(sessionId, original ?? outcomeValue, mainWindow, taskId);
      } else {
        deleteDeferredSlot(sessionId, taskId);
        settleCurrent(sessionId, outcomeValue, mainWindow, taskId);
      }
      // FG-R2-1（P1-1）：非 success 回合走熔断（haltQueue），不再有 armAfterBackgroundIdle 收口
      // 机会——把其他 taskId 的遗留挂账按各自 outcome 一并结算（Q1 success 不被 Q2 error 吞掉）。
      // 本回合 taskId 已在上方按自身归属结算，传给 exclude 避免重复。
      if (outcome !== 'success') settleOtherDeferred(sessionId, mainWindow, taskId);
    }
  }
  if (!state || state.status !== 'running') return;
  // X10（R09-F1）：一次性消费「自动重试回合已实际发起」标记——本终态若属自动重试回合且成功，
  // 下方成功分支据此自愈熔断残留；失败/中断则标记就地作废（重试只一次，回归普通熔断语义）。
  // 置于 running 闸后与闸前等价：离开 running 的路径必经 haltQueue（重写熔断记录）或
  // cleanupQueue（连标记一并清），残留标记经下方 lastHaltReason/干预序号双闸也不会误恢复。
  const wasAutoRetryTurn = consumeAutoRetryDispatched(sessionId);
  if (outcome === 'success') {
    // 自愈须先于 armAfterTurn：resumeAllPending 后 pending 可数，armAfterTurn 正常起倒计时。
    if (wasAutoRetryTurn) maybeResumeAfterAutoRetry(sessionId, mainWindow);
    armAfterTurn(sessionId, mainWindow);
  } else {
    // X10（R09-F1）：将被韧性层自动重试的失败记内部原因 'reasoning-replay'（横幅/载荷仍 failed）。
    // Rv3-4（2026-10-07 review followup）：interrupted 形态（流丢 result 的合成中止收尾）同样可能
    // 是即将被自动重试的 rr 失败回合——谓词命中时同样记 'reasoning-replay'，否则熔断残留无法经
    // 自动重试成功自愈。谓词为纯查询；此时序（本钩子先于 sdk-backend 的重试调度点）旗标仍在位。
    const rrRetry = willAutoRetryReasoningReplay(sessionId);
    haltQueue(
      sessionId,
      rrRetry ? 'reasoning-replay' : outcome === 'interrupted' ? 'interrupted' : 'failed',
      mainWindow,
    );
  }
}

/** 「立即执行」：守卫（抛 Error 给 IPC → 渲染层 notice）后跳过倒计时立即出队执行；
 *  非队首=插队：该任务 reorder 到会话全部任务（含 paused）首位，原队首保留为下一个倒计时对象。
 *  paused 任务可立即执行（主会话空闲时），执行前先解除暂停。 */
export function runTaskNow(taskId: string, mainWindow: BrowserWindow): QueueOverview {
  const task = taskRepo.getTask(taskId);
  if (!task || task.status !== 'pending') throw new Error('任务不存在或不在待执行状态');
  if (getConfig().queueEnabled !== true) throw new Error('队列开关已关闭');
  const state = getOrCreateQueue(task.sessionId);
  // hb12-P2-11：立即执行守卫同步纳入谓词（直发 prepare 窗口内也不可 run-now）。
  // P4（P4-TC15）：守卫收窄为前台谓词 isForegroundTurnInFlight——后台子任务未结仅暂缓自动
  // 出队，不拦手动「立即执行」人工插队。
  if (isForegroundTurnInFlight(task.sessionId) || state.status === 'running') {
    throw new Error('当前会话有任务执行中，结束后可立即执行');
  }
  // X10（R09-F1）：守卫全过（用户动作成立）才计人工干预——被拒的尝试不算。
  noteManualQueueIntervention(task.sessionId);
  cancelTimers(task.sessionId);
  // v3.1：paused 任务允许「立即执行」（主会话空闲守卫已过）——先解除暂停，落位/结算按未暂停处理
  if (task.paused) taskRepo.setTaskPaused(taskId, false);
  // 插队：目标任务挪到会话全部任务首位（其余保持现序），原队首自然成为下一个出队对象。
  const rest = taskRepo.getTasksBySession(task.sessionId).filter((t) => t.id !== taskId).map((t) => t.id);
  taskRepo.reorderTasks(task.sessionId, [taskId, ...rest]);
  void popExecute(task.sessionId, mainWindow, task).catch((e) => {
    logger.error(`popExecute (runTaskNow) threw (task ${taskId})`, e);
  });
  return getQueueOverview(task.sessionId);
}

/** 「全部恢复」（熔断提示行内按钮）：全部 paused→pending + 经 armFromUserAction 尝试倒计时
 * （standby/开关开/无活动回合/有未暂停 pending 四道守卫——开关已关时仅解除暂停不计时；回合中
 *  则交给回合结束 armAfterTurn）。 */
export function resumeAllTasks(sessionId: string, mainWindow: BrowserWindow): QueueOverview {
  // X10（R09-F1）：用户手动「全部恢复」——熔断残留已由用户决断收口，清自愈记录并计人工干预。
  noteManualQueueIntervention(sessionId);
  lastHaltReasons.delete(sessionId);
  haltInterventionSeqs.delete(sessionId);
  taskRepo.resumeAllPending(sessionId);
  armFromUserAction(sessionId, mainWindow);
  return getQueueOverview(sessionId);
}

/** 队列开关切换钩子（CONFIG_SAVE 值变化时调）：关→取消各会话倒计时转 standby(switch_off)，
 *  任务状态不动；开→仅清各会话的 switch_off reason（不 arm——重新打开不自动计时）。 */
export function onQueueEnabledChanged(enabled: boolean, mainWindow: BrowserWindow): void {
  if (!enabled) {
    for (const [sessionId, state] of queues) {
      if (state.status !== 'countdown') continue;
      cancelTimers(sessionId);
      state.status = 'standby';
      state.standbyReason = 'switch_off';
      state.countdownRemaining = 0;
      emitStateChanged(mainWindow, sessionId);
    }
    return;
  }
  for (const state of queues.values()) {
    if (state.standbyReason === 'switch_off') {
      state.standbyReason = null;
      emitStateChanged(mainWindow, state.sessionId);
    }
  }
}

/** 暂停/删除任务后若已无未暂停 pending → 取消倒计时转 standby（语义表 #9/#10 的挂点载体）；
 *  仍有未暂停任务 → 倒计时继续（到期取新队首）。非 countdown 状态 no-op。 */
export function drainCountdownIfNoRunnable(sessionId: string, mainWindow: BrowserWindow): void {
  // X10（R09-F1）：TASK_SET_PAUSED 暂停路径 / TASK_REMOVE 的人工动作计为用户决断（无论是否收口倒计时）。
  noteManualQueueIntervention(sessionId);
  const state = queues.get(sessionId);
  if (!state || state.status !== 'countdown') return;
  if (taskRepo.getPendingTasks(sessionId).length > 0) return;
  cancelTimers(sessionId);
  state.status = 'standby';
  state.standbyReason = null;
  state.countdownRemaining = 0;
  emitStateChanged(mainWindow, sessionId);
}

/** 面板全量数据：状态快照 + pending 任务（含 paused，按 sort_order）+ 本次已执行历史。 */
export function getQueueOverview(sessionId: string): QueueOverview {
  const state = getOrCreateQueue(sessionId);
  return {
    state: { ...state },
    tasks: taskRepo.getTasksBySession(sessionId).filter((t) => t.status === 'pending'),
    executed: executedHistory.get(sessionId) ?? [],
  };
}

/** UI13-P1：任务列表跨端同步——CRUD 成功后广播该会话最新全量 pending 列表。 */
export function broadcastTasksChanged(sessionId: string, mainWindow: BrowserWindow): void {
  emitQueueEvent(mainWindow, sessionId, 'tasks_changed', undefined, {
    tasks: taskRepo.getTasksBySession(sessionId).filter((t) => t.status === 'pending'),
  });
}

/** 会话删除：清全部五张 per-session Map（generations 键直接删除，代际比对恒过 0===0，旧 child 迟到 exit 由 isQueueGenerationActive 的会话存在性子句兜底失效）。 */
export function cleanupQueue(sessionId: string): void {
  generations.set(sessionId, getQueueGeneration(sessionId) + 1);
  cancelTimers(sessionId);
  queues.delete(sessionId);
  executedHistory.delete(sessionId);
  deferredSettlements.delete(sessionId);
  // X10（R09-F1）：熔断/人工干预记录随会话清理（防跨会话复活误判）。
  lastHaltReasons.delete(sessionId);
  haltInterventionSeqs.delete(sessionId);
  manualInterventionSeqs.delete(sessionId);
  generations.delete(sessionId);
}

/** R2-BE-P2-03：result 丢失兜底（崩溃路径）统一挂载点——常规 spawnForTask 路径与驻留复用
 *  路径共用（驻留复用再跑新任务时，若驻留 CLI 进程 exit（如空等收口/异常退出），emitExit 必
 *  触发本新任务的 settleCurrent/haltQueue 记账，队列绝不永久卡死 running）。正常路径 result
 *  先到、settleCurrent 已清 currentTaskId，此匹配自然失效；abortHalt 已熔断时 noteTurnOutcome
 *  的 running 闸 + haltQueue 的 halt_* 闸双双 no-op。BE-02：驻留期 Q1 的 success 挂账经
 *  settleDeferredTask 消费；本兜底只按 currentTaskId 结算**当前**任务，代际守卫与 knownOutcome
 *  让位门确保迟到 exit 绝不结算新任务。第 4 参取 task 对象（duck-typed {id}）
 *  保既有契约钉 `state.currentTaskId !== task.id` 字面（selftest-settings-mapping 队列段）。 */
function attachQueueExitFallback(
  child: ReturnType<typeof spawnForTask>,
  sessionId: string,
  state: QueueState,
  task: { id: string },
  executionGeneration: number,
  mainWindow: BrowserWindow,
): void {
  child.on('exit', (code) => {
    if (!isQueueGenerationActive(sessionId, executionGeneration)) return;
    if (state.currentTaskId !== task.id) return;
    // P1-2「新回合在途」让位守卫（与 CHAT_SEND exit 兜底的代际守卫同形）：两段式 kill 优雅窗内
    // getActiveProcess 判否、直发消息畅通，spawnForChat 经 forceKill 接管后 beginUserTurn 只置
    // running 不清 currentTaskId；旧任务 child 迟到 exit 若照常记账，noteTurnOutcome('error')
    // 会命中新回合的 running 闸 → haltQueue 误熔断整个队列。有别的活动 entry 在途（必属别的
    // 回合）即让位——不记账、不熔断。getActiveProcess 经 chat-backend 统一入口导入（不经 ipc-handlers）；
    // engine↔sdk-backend 既有回边（sdk-backend 直接 import 引擎的 noteTurnOutcome/beginUserTurn，
    // 与本侧经 chat-backend 的导入构成模块环）为函数级调用期引用，运行时无害，本守卫未新增依赖边。
    const active = getActiveProcess(sessionId);
    if (active && active !== child) {
      logger.info(`[queue] child exit fallback session=${sessionId} task=${task.id} 让位：新回合在途，旧 exit 不记账`);
      return;
    }
    // hb12-P2-2（终态重构）：与 ipc-handlers CHAT_SEND handler 内 child.on('exit') 兜底同一分类语义（镜像注释）——已知终态让位（result/合成
    // aborted 已结算）；无终态才按退出码分类（0=success，null/非 0=error）。
    // 不变量：任何路径不得把「已中断」记成 success。
    logger.info(`[queue] child exit fallback session=${sessionId} task=${task.id} code=${code}`);
    if (getKnownTurnOutcome(sessionId)) return;
    noteTurnOutcome(sessionId, code === 0 ? 'success' : 'error', mainWindow);
  });
}

/** 出队执行（countdown 归零取 runnable[0] 与 runTaskNow 共用；status='running' 的第二个入口）。
 *  承接旧 executeNextTask 主体，差异：落位/历史/结算全部对齐 v3 语义——
 *  旧 child exit 的 advance/completed/failed 收尾删除，仅保留 result 丢失兜底
 * （currentTaskId 匹配才补 noteTurnOutcome；正常路径 result 先到、settle 已清 currentTaskId，
 *  此匹配自然失效；abortHalt 已熔断时 haltQueue 的 halt_* 幂等闸保证 reason 不被覆盖）。 */
async function popExecute(sessionId: string, mainWindow: BrowserWindow, task: Task): Promise<void> {
  if (!task) return;
  const generation = getQueueGeneration(sessionId);
  const state = getOrCreateQueue(sessionId);
  state.status = 'running';
  state.currentTaskId = task.id;
  state.countdownRemaining = 0;
  state.standbyReason = null;
  emitStateChanged(mainWindow, sessionId);

  const session = sessionRepo.getSession(sessionId);
  if (!isQueueGenerationActive(sessionId, generation)) return;

  // 稳定 clientMessageId（老任务首次执行时生成并持久化，重启复用同一 ID）。
  let clientMessageId = task.clientMessageId;
  if (!clientMessageId) {
    clientMessageId = randomUUID();
    taskRepo.setTaskClientMessageId(task.id, clientMessageId);
  }

  // 解析附件 → prepare 带图片/文件路径的 SDK prompt（可重复迭代，支持 stale-resume 后二次 query）。
  // R1-P1-06：records/paths 提升到函数作用域——驻留复用判定需读「非图片附件 sessionRoot 是否
  // 已挂载」（D-03 门控同源），不能锁死在 prepare 的 try 块内。
  let prepared: PreparedAttachmentPrompt;
  let resolvedAttachment: ReturnType<typeof resolveAttachmentRecords> = { records: [], paths: {} };
  try {
    resolvedAttachment = resolveAttachmentRecords(sessionId, task.attachments.map((a) => a.id));
    prepared = await prepareAttachmentPrompt({
      sessionId,
      payload: { text: task.prompt, attachmentIds: resolvedAttachment.records.map((r) => r.id), clientMessageId },
      attachments: resolvedAttachment.records,
      attachmentPaths: resolvedAttachment.paths,
    });
    if (!isQueueGenerationActive(sessionId, generation)) return;
  } catch (err) {
    // 构造失败：定账 failed + 熔断（v3 语义：任务不再回队，失败重试走主会话「重新编辑发送」）。
    const msg = err instanceof Error ? err.message : String(err);
    logger.error(`popExecute prepare failed (task ${task.id}): ${msg}`);
    taskRepo.updateTaskError(task.id, msg);
    settleCurrent(sessionId, 'failed', mainWindow);
    haltQueue(sessionId, 'failed', mainWindow);
    return;
  }

  // hb10 P2-1（主保险）：prepare await 期间的占坑复查——用户带附件直发的 prepare 窗口内
  // 引擎倒计时已放行本任务出队，此时用户回合 spawn 占坑则撤回出队：清 currentTaskId +
  // 任务回 pending（可再次出队）+ running 归属保留给在飞回合（hb13-v F4：不收口 standby），
  // 不 spawn、不覆盖用户 entry。
  // task_started / 历史 unshift / DB running 落库均已后移到本复查之后，撤回路径零广播残留
  //（不 emit task_settled：其渲染层 markStopped 副作用会误停用户回合的 sending 态）。
  if (getActiveProcess(sessionId)) {
    if (state.currentTaskId === task.id) state.currentTaskId = null;
    taskRepo.updateTaskStatus(task.id, 'pending');
    // hb13-v A1/F4：复查命中时 running 必已归属在飞用户/重发回合（beginUserTurn 在 spawn 同步
    // 紧邻处置 running）——不得收口 standby（旧实现剥夺归属 → 回合结束 armAfterTurn/haltQueue
    // 双跳过，队列静默停摆）。任务保持 pending 原位，回合结束经 noteTurnOutcome→armAfterTurn
    // 以本任务仍 pending 正常再 arm。
    logger.info(`[queue] popExecute rollback（prepare 期间用户回合占坑）session=${sessionId} task=${task.id}`);
    return;
  }

  // DB 仍记 running——面板不读它，仅崩溃恢复（resetRunningTasks→failed）用。
  taskRepo.updateTaskStatus(task.id, 'running');
  const history = executedHistory.get(sessionId) ?? [];
  history.unshift({
    taskId: task.id,
    prompt: task.prompt,
    attachments: task.attachments,
    outcome: 'running',
    settledAt: new Date().toISOString(),
  });
  if (history.length > EXECUTED_HISTORY_CAP) history.length = EXECUTED_HISTORY_CAP;
  executedHistory.set(sessionId, history);
  emitQueueEvent(mainWindow, sessionId, 'task_started', task.id, {
    prompt: task.prompt,
    attachments: task.attachments,
  });

  // 创建或复用 user message（按 parent_task_id 查；幂等，重启不翻倍消息/links）。
  // P7（五项增强 2026-12-01）：队列出队消息同样落 sdkMessageUuid（宿主生成，与 SDK 发送
  // uuid 同源）+ 提交配置快照 4 列——队列消息成为最后一条时天然支持编辑与文件回滚。
  const queueSdkMessageUuid = clientMessageId;
  if (!isQueueGenerationActive(sessionId, generation)) return;
  try {
    const existing = messageRepo.getMessagesByTask(task.id).find((m) => m.role === 'user');
    let userMessage: Message;
    if (existing) {
      userMessage = existing;
    } else {
      userMessage = messageRepo.createMessageWithAttachments({
        id: clientMessageId,
        sessionId,
        role: 'user',
        content: prepared.displayText,
        eventType: 'message',
        parentTaskId: task.id,
        attachments: prepared.attachmentIds,
        promoteAttachments: true,
        sdkMessageUuid: queueSdkMessageUuid,
        submittedProviderId: session?.providerOverride ?? null,
        submittedModelId: session?.modelOverride ?? null,
        submittedThinkingLevel: session?.thinkingLevel ?? null,
        submittedPermissionMode: session?.permissionMode ?? null,
      });
      emitQueueEvent(mainWindow, sessionId, 'user_message_created', task.id, { message: userMessage });
    }
  } catch (err) {
    // P2-11：消息创建段异常收口（此前在两 try 间裸奔：IPC/DB 瞬时失败会僵尸 running、
    // 任务无痕丢失）。失败定账 failed + settleCurrent 结算（自发 task_settled 收口）。
    // 本地 DB 错误不触发 haltQueue 熔断（pending 不转 paused）；置 standby 且
    // standbyReason='halt_failed'——渲染层呈熔断待命态但 pending 实未暂停（横幅与
    // 实际不符，已知偏差）。其后 exit 兜底因 currentTaskId 失配自然失效。
    const message = err instanceof Error ? err.message : String(err);
    logger.error(`popExecute createMessage failed (task ${task.id}): ${message}`);
    taskRepo.updateTaskError(task.id, `消息创建失败：${message}`);
    settleCurrent(sessionId, 'failed', mainWindow);
    const stateAfter = queues.get(sessionId);
    if (stateAfter && stateAfter.status === 'running') {
      stateAfter.status = 'standby';
      stateAfter.standbyReason = 'halt_failed';
      emitStateChanged(mainWindow, sessionId);
    }
    return;
  }

  if (!isQueueGenerationActive(sessionId, generation)) return;
  const executionGeneration = generation;

  // ── R1-P1-06（2026-12-03 round1 评审）：出队驻留后台 entry 检测（spawn 前）──
  // 旧实现无视 background_waiting 直接 spawnForTask：spawnForTask 侧 isEntryActive 对
  // background_waiting 判 false 放行，entries.set 静默把驻留 entry 覆写挤出（孤儿 CLI 进程
  // 泄漏、后台任务回调失联、双进程并发 --resume 写同一 transcript 损坏风险）。复用判定对齐
  // CHAT_SEND 驻留复用面：同供应商/模型/思考/工作目录/权限快照 + 无未挂载非图片附件 → 复用
  // 驻留流 push + beginResidingTurn（后台任务零杀）；配置不兼容或 push 失败 → 先
  // killProcessAndWait('queue') 停稳旧进程与后台任务，再走下方常规 spawnForTask
  //（spawnForChat/spawnForTask 侧另有 entries.set 前 background_waiting 兜底防线，双保险）。
  const residingEntry = getResidingBackgroundEntry(sessionId);
  if (residingEntry && residingEntry.query) {
    const snap = residingEntry.spawnConfigSnapshot;
    const nextProvider = session?.providerOverride ?? null;
    // R2-BE-P2-02：比对侧与快照写入侧同口径归一（workingDir 空缺回落全局默认，`||` 收口
    // 空串；model 默认档快照侧已带 getConfig().defaultModel 兜底——双向一致）。
    const nextModel = session?.modelOverride ?? session?.model ?? getConfig().defaultModel ?? null;
    const nextThinking = session?.thinkingLevel ?? null;
    const nextWorkingDir = session?.workingDir || getConfig().workingDirectory || null;
    const nextPermission = session?.permissionMode ?? null;
    const sameProvider = (snap.providerId ?? null) === nextProvider;
    const sameModel = (snap.modelId ?? null) === nextModel;
    const sameThinking = (snap.thinkingLevel ?? null) === nextThinking;
    const sameWorkingDir = (snap.workingDir ?? null) === nextWorkingDir;
    const samePermission = (snap.permissionMode ?? null) === nextPermission;
    // 无未挂载非图片附件：直传图片（base64 内联）无需挂载；非图片（含 unsupported 图片）走
    // CLI Read 路径，其 sessionRoot 必须已含于驻留 entry 挂载目录集（CHAT_STEER D-03 同源），
    // 否则驻留 CLI 读不到文件——判不兼容走停稳重启（spawnForTask 全量挂载 additionalDirectories）。
    const unmountedFile = resolvedAttachment.records.some((r) => {
      if (r.kind === 'image' && isSupportedDirectImage(r.mimeType)) return false;
      const absPath = resolvedAttachment.paths[r.id];
      if (!absPath) return true;
      const sessionRoot = path.resolve(absPath, '..', '..');
      return !residingEntry.mountedAdditionalDirectories.has(sessionRoot);
    });
    const residentCompatible =
      sameProvider && sameModel && sameThinking && sameWorkingDir && samePermission && !unmountedFile;
    if (residentCompatible && residingEntry.streamingPrompt) {
      // 构造与 spawnForTask 同内容的 SDKUserMessage（uuid 与落库 sdkMessageUuid 同源）：
      // 纯文本/文件路径说明 prompt 为 string 包 text 块；带图片走 prepared.prompt 的可重复
      // 单 yield 流取首条（repeatable——取用不销毁，runQuery resume 重试二次消费语义不变）。
      let sdkMsg: SDKUserMessage | undefined;
      if (typeof prepared.prompt === 'string') {
        sdkMsg = {
          type: 'user',
          parent_tool_use_id: null,
          uuid: clientMessageId as SDKUserMessage['uuid'],
          message: { role: 'user', content: [{ type: 'text', text: prepared.prompt }] },
        };
      } else {
        for await (const msg of prepared.prompt) {
          sdkMsg = msg;
          break;
        }
      }
      // R2-BE-P2-01：push 前驻留代际复核——sdkMsg 构造（带图走 prepared.prompt 可重复流的
      // for-await）await 窗口内驻留 entry 可能已失效（复用前提不再成立，beginResidingTurn 也已
      // 收紧为仅 background_waiting 放行）。
      // R3-P2-01（round-003 评审）：复核不符严格三分流——旧实现不分「被唤醒/抢占」与「已被移除
      // 空闲」一律撤回 pending 并 return（保持 status='running'）；后者（CLI 自然 EOF/空等收口把
      // 驻留 entry 移除、无任何在途进程）此后再无进程调用 noteTurnOutcome，且 armAfterBackgroundIdle
      // 因 status==='running' 早退 → 会话队列永久死锁。
      if (getResidingBackgroundEntry(sessionId) !== residingEntry) {
        // ① 代际失效（会话删除/清队）：直接退，不撤回、不 spawn（与上方出队守卫同语义）。
        if (!isQueueGenerationActive(sessionId, executionGeneration)) return;
        // 余下按「有无在途进程」二分：
        //   有 → ②（下方门控块内）确已被自动续跑唤醒或前台抢占，按现场占坑撤回；
        //   无 → ③（门控块外，自然脱离）驻留已退出、会话空闲：不 push 旧流、不 return——落入下方
        //        killProcessAndWait('queue')（空 entry 立即返回）→ 代际复核 → spawnForTask，复用
        //        已落库的 user_message_created 与 state.currentTaskId（零重复消息、零死锁）。
        //（③ 说明置于门控块之前：契约钉要求「撤回 return → 门控块闭合 } → 落回日志」紧邻。）
        if (getActiveProcess(sessionId)) {
          // ② 确已被自动续跑唤醒或前台抢占（有在飞活动进程）：按现场占坑撤回语义（对齐上方
          // prepare 后占坑复查：清 currentTaskId + 任务回 pending + running 归属保留给在飞回合，
          // 不收口 standby、不 emit task_settled、不 killProcessAndWait 误杀在飞续跑回合）撤回，
          // 留待本轮结束后 armAfterTurn 自动再出队。
          if (state.currentTaskId === task.id) state.currentTaskId = null;
          taskRepo.updateTaskStatus(task.id, 'pending');
          // 同步撤回本 invocation 刚登记的 executedHistory 'running' 占位（settleCurrent 按
          // taskId+running 匹配首条；不清理会在任务再出队后永久滞留一条假 running 历史行）。
          const history = executedHistory.get(sessionId) ?? [];
          const historyIdx = history.findIndex((h) => h.taskId === task.id && h.outcome === 'running');
          if (historyIdx >= 0) history.splice(historyIdx, 1);
          logger.info(`[queue] popExecute residing 复核回退（驻留已被唤醒/抢占，任务撤回 pending）session=${sessionId} task=${task.id}`);
          return;
        }
        logger.info(`[queue] popExecute residing 复核落回常规 spawn（驻留已退出空闲）session=${sessionId} task=${task.id}`);
      } else {
        const pushed = sdkMsg ? (residingEntry.streamingPrompt.push(sdkMsg) ?? false) : false;
        if (pushed) {
          // LN-BE-01（P1）：复用分支在 tagCurrentEntryQueueTask 重打 queueTaskId 之前，先按驻留
          // entry 原挂账身份结算其 success——否则本 entry 的 queueTaskId 由 Q1 被改写成 Q2，
          // 该 entry 之后的出口只可能结算 Q2，Q1 永久滞留 running（下次启动被 resetRunningTasks
          // 翻成 failed）。幂等由 settleDeferredTask 保证：挂账不存在/ID 不符即 no-op；
          // 同时 guard 非 success 路径（若 Q1 此前已失败结算，挂账已清）。
          const prevTaskId = residingEntry.queueTaskId;
          if (prevTaskId && prevTaskId !== task.id) {
            settleDeferredTask(sessionId, prevTaskId, 'success', mainWindow);
          }
          // B2（IR2-P2-02 / F-P1-02）：驻留复用分支同时刷清 entry 上其余历史挂账归属（非本
          // Q2）——唤醒/插话只清 queueTaskId、ownedQueueTaskIds 仍留有旧 Q1 等，若不在重打
          // queueTaskId 前按各槽原 outcome 收口，Q1 将在 entry 收口时被迟到 exit 误解或永久滞留
          // running（settleCurrent 按显式 taskId 只清自己槽，天然不误扰即将接管 running 的 Q2；
          // 队列态恢复统一交由收口后 recoverOrphanedQueueAfterExit / finishKill 链执行）。
          for (const ownedTaskId of getEntryOwnedQueueTaskIds(sessionId)) {
            if (ownedTaskId === task.id) continue;
            settleOrphanedDeferredTask(sessionId, ownedTaskId, mainWindow);
          }
          // 复用受理（等价 CHAT_SEND 驻留续发面）：beginResidingTurn 内部原子推进 state
          //（仅放行 background_waiting，非驻留态返回 -1 拒推进；驻留解除广播
          // background_residency_changed(residing:false) + noteBackgroundResidency 投影记账无条件执行；
          // R2-F-P2-1：严禁在此提前手改 state='running'，手改致复用推进失败——同 CHAT_SEND 路径 R1-P1-03 钉口径），
          // noteTurnStarted + turn_started(turnKind 'queue') 与常规出队同形；
          // 事务结算由 runQuery result 权威出口 noteTurnOutcome → settleCurrent/armAfterTurn 承接。
          beginResidingTurn(sessionId);
          const turnStartedAt = noteTurnStarted(sessionId, residingEntry.queryInstance);
          pushToMainWindow(IPC_CHANNELS.CHAT_EVENT, {
            sessionId,
            event: {
              type: 'turn_started',
              startedAt: turnStartedAt ?? Date.now(),
              serverNow: Date.now(),
              turnKind: 'queue',
              generation: residingEntry.queryInstance,
            },
          });
          beginUserTurn(sessionId, mainWindow);
          // BE-02：登记本 entry 的队列任务归属（驻留复用回合异常/停止收口按此 ID 结算挂账）。
          tagCurrentEntryQueueTask(sessionId, task.id);
          // R2-BE-P2-03：驻留复用路径补挂 exit 兜底——驻留 CLI 进程若在复用回合 exit（空等收口
          // /异常退出，result 永不到达），emitExit 经本兜底按 currentTaskId 匹配触发
          // settleCurrent/haltQueue，队列绝不永久卡死 running（与常规 spawnForTask 路径同语义）。
          attachQueueExitFallback(residingEntry.handle, sessionId, state, task, executionGeneration, mainWindow);
          logger.info(`[queue] popExecute residing reuse（后台驻留进程复用出队，零杀后台任务）session=${sessionId} task=${task.id}`);
          return;
        }
        logger.warn(`[queue] popExecute residing push 失败，转停稳重启 session=${sessionId} task=${task.id}`);
      }
    }
    // FG-R4-1（P1-1）：停稳转场前快照旧驻留遗留的挂账所有者（taskId → 原 outcome），排除本次
    // 出队任务 Q2。中间唤醒已把旧 entry 的 queueTaskId 清掉（sdk-backend 唤醒分支），旧驻留的
    // emitExit 无 taskId 可结算 Q1——引擎侧按本快照在确认旧驻留退出后按原 taskId/原 outcome
    // 恰结算一次。快照先于 await 取：等待窗口内新 entry 抢占新落的挂账不纳入；旧 exit 重入若
    // 已消费同槽，结算前的 getDeferredOutcome 复核令二次结算自然 no-op。
    const displacedSlots: Array<{ taskId: string; outcome: ExecutedOutcome }> = [];
    for (const [taskId, outcome] of deferredSettlements.get(sessionId) ?? []) {
      if (taskId !== task.id) displacedSlots.push({ taskId, outcome });
    }
    // 配置不兼容（或 streamingPrompt 缺失 / push 失败 / 流异常空）：停稳再 spawn。
    await killProcessAndWait(sessionId, 'queue', mainWindow);
    // R2-F-P3-2（round-002 评审）：killProcessAndWait 优雅窗最长 8s——await 期间会话删除/清理
    //（SESSION_DELETE/cleanupQueue 唯一代际推进面）可推进或清除代际；CHAT_SEND 接管场景由 spawnForTask 占坑 throw（sdk-backend.ts:5274-5276）承接，陈旧代际不得继续 spawnForTask 抢占（与 :743 出队守卫
    // 同 API，executionGeneration 同下方 exit 兜底口径；早退不回队——出队面守卫语义与 :700 一致）。
    if (!isQueueGenerationActive(sessionId, executionGeneration)) return;
    // FG-R4-1：旧驻留已退出、会话代际有效——按快照结算被替代的旧挂账。settleCurrent 以原
    // taskId 显式结算：只改该任务自己的历史/DB 行，Q2 前台槽（currentTaskId===task.id）不相等
    // 故不被误清，新代际在飞回合零污染。settleOtherDeferred 的 success 例外不适用此处（停稳
    // 重启后旧后台已 settleOrphanedBackgroundTasks 归零，无 armAfterBackgroundIdle 再收口机会）。
    for (const { taskId, outcome } of displacedSlots) {
      if (getDeferredOutcome(sessionId, taskId) !== outcome) continue;
      deleteDeferredSlot(sessionId, taskId);
      settleCurrent(sessionId, outcome, mainWindow, taskId);
    }
  }

  let child: ReturnType<typeof spawnForTask>;
  try {
    child = spawnForTask(task.id, sessionId, prepared.prompt, mainWindow, {
      model: session?.model ?? getConfig().defaultModel,
      modelOverride: session?.modelOverride ?? null,
      providerOverride: session?.providerOverride ?? null,
      // R2-BE-P2-02：与驻留比对侧/快照写入侧同口径归一（`||` 收口空串；下游 cwd 消费点本就
      // `opts.workingDir || config.workingDirectory` 兜底，行为零差异）。
      workingDir: session?.workingDir || getConfig().workingDirectory || null,
      maxTurns: getConfig().maxTurns,
      permissionMode: session?.permissionMode ?? null,
      thinkingLevel: session?.thinkingLevel ?? null,
      resumeSessionId: resolveCliSessionId(sessionId),
      additionalDirectories: prepared.additionalDirectories,
      userCommandText: task.prompt,
      // R1-P0-01（round-001 B5）：非驻留常规出队路径同样透传同源 uuid——string prompt 分支
      // toStreamingPrompt 优先采用（与上方 DB sdk_message_uuid: queueSdkMessageUuid 同锚点）；
      // 带图 iterable 路径 uuid 已在首帧（prepareAttachmentPrompt）同源，opts 值仅作 string 面生效。
      userMessageUuid: clientMessageId,
    });
    // SA-1（turn-projection）：队列回合起点——spawn 成功即登记流式投影并伴生 turn_started
    //（旁路追加：不经 forwardEvent、不落库；generation 取该会话当前 query 代际，与
    // sdk-backend 既有 generation 机制同源；startedAt 为投影记录的权威起点）。
    // BE-02：spawnForTask 已同步建立当前 entry（state='running'），登记队列任务归属供驻留
    // 异常/停止出口按身份结算挂账（tag 内部只认 running/background_waiting 当前 entry）。
    tagCurrentEntryQueueTask(sessionId, task.id);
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
        turnKind: 'queue',
        generation: turnGeneration,
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error(`popExecute spawn failed (task ${task.id}): ${message}`);
    taskRepo.updateTaskError(task.id, message);
    settleCurrent(sessionId, 'failed', mainWindow);
    haltQueue(sessionId, 'failed', mainWindow);
    return;
  }

  // 注意：spawnForTask 是 task 模式（prompt 已知，直接起 query），无需也不能再 sendMessage
  //（会抛「没有待发送的 SDK 入口」——ChatSend 模式的首条消息通道）。

  // result 丢失兜底（崩溃路径）：R2-BE-P2-03 抽取为 attachQueueExitFallback（与驻留复用路径
  // 共用，语义不变）。
  attachQueueExitFallback(child, sessionId, state, task, executionGeneration, mainWindow);
}
