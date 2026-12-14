// tdd-task-subagent-hold-stop-verify.ts
// P8（docs/plans/2026-12-01-five-items-enhancements-plan.md §4-P8）契约卷：
// 后台任务与子 Agent 独立长按 1 秒中断（零连坐 + 桥接只读双拦截 + 触摸抗干扰）。
// 用例正本 = 计划 P8.4 表 P8-TC01..TC21 全部 21 条（五字段照表）。
// 裁决依据 = 计划 §2 表 D-10（桥接只读前后端双拦截，错误码小写蛇形）/ D-11（task_notification
//           立即四集合移除 + 末个任务收口 P5 驻留与解除 P4 守卫，严禁连坐主会话）/
//           D-12（后端 8s 有界超时返 timeout 不伪造删活跃集；前端 ok:false/异常立解禁用、
//           ok:true 终态 10s 未达自动复位）/ D-13（TaskStopHoldButton touch-action:none、
//           user-select:none、@contextmenu.prevent 触摸抗干扰三件套）。
//
// 覆盖形态（与仓内惯例一致：结构断言 + 纯函数/可装载模块直测，不 import Electron 运行时）：
//   A 直测侧：useHoldAction 1000ms 阈值双向夹紧（999ms 松手零触发 / 满 1000ms 恰一次）、
//             移出取消、resetHold 幂等清零（TC01/TC07/TC08/TC20/TC21 底层机制）。
//   B 结构侧：TaskStopHoldButton.vue 契约（复用三函数零覆写、watch 双通道 resetHold、
//             D-13 三件套、24×24、data-testid、零硬编码色）。
//   C 结构侧：TaskQueuePanel.vue 门控与反查（bridgeLocked、t.toolUseId===g.parentAgentId
//             反查、绝不冒传 parentAgentId、零嵌套 <button>、既有锚点全保留、stoppingTaskKeys
//             在飞禁用 + 10s 兜底 + onUnmounted 清理）。
//   D 直测+结构侧：stopRunningTask 状态机（空参/无活进程/已结束幂等/8s 超时/在飞去重/
//             零连坐结构断言）、task_notification 四集合移除、settleOrphanedBackgroundTasks、
//             markSessionDeleted 清两 Map。
//   E 直测侧：turn-projection 元数据与终态（skipTranscript 忽略、task_started 补元数据、
//             task_notification 写终态、活跃任务镜像合并还原 taskId/toolUseId）。
//   F 接线侧：CHAT_STOP_TASK 四端对齐（ipc 常量 / preload stopRunningTask / web-bridge 键 /
//             ipc-handlers 注册 104）、D-10 桥接只读固定文案、applyRuntimeSnapshot 元数据回填。
//   G 零触碰自证：git diff 输出为空断言（AbortHoldButton.vue / use-hold-action.ts）。
//   R2（round-002 补强）：H 组 BE-P1-04 驻留空等收口投影零残留（3s idleCloseTimer /
//           killProcess('session_cleanup') / settle → getSnapshot null 绝非 backgroundResiding，
//           含空等窗内 killProcess 分支四集合零残留）；R2 组 FE-P2-02 后台任务镜像清理与对账
//          （Pinia 行为：clearProjectionMirrors 删桶 / applyRuntimeSnapshot 僵尸卡对账移除）、
//           FE-P2-04 选择器契约（.head-row .task-stop-hold-wrap 正匹配 + 旧 .task-stop-hold-btn
//           负拦截）、FE-P3-01 驻留组交互一致性（effectiveRunning / runningSubAgentCount /
//           ProcessGroup active 三处 isSubAgentVisiblyRunning 同源）；T-NOTE-01 临时目录
//          （claude-link-p8hold-ud-*）exit 收口清理。
//   R3（round-003，R3-P1-01）：H 组 3s 空等窗内收口投影零残留补全——两段式 killProcess('user')
//          优雅收口（interrupt→流优雅结束/抛错）与 CLI 自然退出/崩溃四形态（emitExit 先于 finally
//          翻 finished，settle 早退门仅凭 state 与集合判不出）→ getSnapshot 严格 null + 恰 1 次
//          residing:false；幂等守护（session_cleanup 直杀 + 迟到 finally 双调绝不双发）；
//          residingNotified 闩结构钉。
//   R3（round-003，R3-P3-02）：R2-BE-P1-03 / R2-BE-P2-01 真实运行时行为用例（H 组：驻留态
//          setRunningQueryPermissionMode 放行 + running 态 beginResidingTurn 拒推进；midrun 卷跨卷钉定位）。
//   R3（round-003，R3-F3 / round-002 复审 R2-P2-05）：F5 产品改动补契约断言——interrupt 优雅收尾
//          以 error_during_execution result 终止的用户中断形态补发 aborted（sdk-backend result 分支
//          isAbortedCliResult 门内 userInterrupted 补发）：结构断言（门内补发调用存在）+ 负断言
//          （流末出口 aborted 转发不携带 userInterrupted 门）+ 行为断言（探针回合双终态各恰一条、
//          零重复 aborted；对照组 userInterrupted=false 零 aborted 补发）。harness 扩展：makeP8Query
//          增 interruptDelivers/interruptDeliverEvents/deliverInterrupt（默认关闭＝现状，既有用例
//          零影响），messageRepo stub 增落库采集。
// 形态对齐 scripts/tdd-midrun-steer-bg-keepalive-verify.ts / tdd-hold-abort-verify.ts。
// 运行：node node_modules/tsx/dist/cli.mjs scripts/tdd-task-subagent-hold-stop-verify.ts

import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
// R2 组（round-002）Pinia 行为用例（FE-P2-02）依赖：pinia 顶部静态导入——动态 import('pinia')
// 晚于其他模块装载时会与 session-store 静态导入的 pinia 实例分裂（setActivePinia 写入另一
// 实例），store 创建报 getActivePinia() no active Pinia。静态导入保证同实例。
import { createPinia, setActivePinia } from 'pinia';

let pass = 0;
let fail = 0;
async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  try { await fn(); pass++; console.log(`  ✅ ${name}`); }
  catch (e) { fail++; console.log(`  ❌ ${name} — ${(e as Error).message.split('\n')[0]}`); }
}
function readRel(p: string): string {
  const abs = path.resolve(__dirname, '..', p);
  if (!fs.existsSync(abs)) return '';
  return fs.readFileSync(abs, 'utf8');
}
/** 提取顶层函数段：从签名出现处到其后第一个列 0 的 '}'（本仓库顶层函数收口风格）。 */
function topLevelFunction(src: string, signature: string): string {
  const start = src.indexOf(signature);
  if (start === -1) return '';
  const end = src.indexOf('\n}', start);
  return end === -1 ? '' : src.slice(start, end);
}
/** 提取缩进函数/块段：从签名出现处到其后第一个 `^\s*},`（对象方法收口，session-store 风格）。 */
function indentedBlock(src: string, signature: string, closeRe = /\n    },/): string {
  const start = src.indexOf(signature);
  if (start === -1) return '';
  const rest = src.slice(start);
  const m = closeRe.exec(rest);
  return m && m.index > -1 ? rest.slice(0, m.index) : rest;
}

/** R3-F3：提取语句块——锚（须以 '{' 结尾）起做大括号配对，返回锚起点至配对 '}' 的整段。 */
function braceBlock(src: string, anchor: string): string {
  const start = src.indexOf(anchor);
  if (start === -1) return '';
  const open = start + anchor.length - 1; // 锚末字符即 '{'
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  return '';
}

const ipcTypes = readRel('src/shared/types/ipc.ts');
const sdkBackend = readRel('src/main/modules/sdk-backend.ts');
const turnProjectionSrc = readRel('src/main/modules/turn-projection.ts');
const ipcHandlers = readRel('src/main/ipc-handlers.ts');
const preloadApi = readRel('src/preload/api.ts');
const webBridge = readRel('src/renderer/web/web-bridge.ts');
const sessionStoreSrc = readRel('src/renderer/stores/session-store.ts');
const panelSrc = readRel('src/renderer/components/task/TaskQueuePanel.vue');
const stopButtonSrc = readRel('src/renderer/components/task/TaskStopHoldButton.vue');
const abortHoldSrc = readRel('src/renderer/components/chat/AbortHoldButton.vue');
const useHoldSrc = readRel('src/renderer/composables/use-hold-action.ts');

// ── H 组行为 seam 环境（形态对齐 scripts/tdd-late-event-generation-guard-verify.ts）────────
// 真实 sdk-backend + Module._load 桩（electron/connection/三 repo/notifier/topic-analyzer）+
// __setSdkQueryFactoryForTest 脚本型假 query。钩子必须在 sdk-backend 首次装载前安装（main()
// 内 loadSb 首调即经此路径装载同一模块实例，D 组既有直测与 H 组行为直测共享缓存实例）。
const Module = require('module');
const os = require('os');
const { v4: uuidv4 } = require('uuid');

const tmpUserDataP8 = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-link-p8hold-ud-'));
process.env.CLAUDE_LINK_TEST_USERDATA = tmpUserDataP8;
// R2-T-NOTE-01（round-002）：契约卷临时目录用后即清——exit 收口同步 rmSync（exit 句柄内
// 只允许同步 API；对齐 scripts/tdd-session-model-isolation-verify.ts 末尾清扫形态），覆盖
// 正常结束与 main().catch(process.exit(1)) 失败路径，绝不残留 %TEMP%/os.tmpdir() 垃圾目录。
process.on('exit', () => {
  try { fs.rmSync(tmpUserDataP8, { recursive: true, force: true }); } catch { /* 尽力清扫 */ }
});

const p8FakeStmt = {
  run: () => ({ lastInsertRowid: 1, changes: 1 }),
  all: () => [] as unknown[],
  get: () => undefined,
  finalize() { /* no-op */ },
};
const p8FakeDb = {
  prepare: () => p8FakeStmt,
  transaction: (fn: () => unknown) => fn,
  pragma: () => undefined,
  exec: () => undefined,
  close() { /* no-op */ },
};
const p8FakeConnection = { getConnection: () => p8FakeDb, closeConnection: () => {} };

const p8Sessions = new Map<string, Record<string, unknown>>();
const p8SessionRepoStub = {
  createSession: (name: string, model: string, workingDir: string | null) => {
    const id = uuidv4();
    const s = {
      id, name, model, workingDir: workingDir ?? null, cliSessionId: null as string | null,
      permissionMode: null as string | null, modelOverride: null as string | null,
      providerOverride: null as string | null, maxTurns: 200, thinkingLevel: null as string | null,
    };
    p8Sessions.set(id, s);
    return s;
  },
  getSession: (id: string) => p8Sessions.get(id) ?? null,
  updateCliSessionId: () => null,
  updateLastContext: () => null,
  updateLastContextWindow: () => null,
  updateLastContextUsed: () => null,
};
const p8TaskRepoStub = {
  getTask: () => null,
  createTask: () => null,
  updateTaskStatus: () => undefined,
  updateTaskError: () => undefined,
  updateTaskResult: () => undefined,
  setTaskClientMessageId: () => undefined,
  getTasksBySession: () => [] as unknown[],
  getPendingTasks: () => [] as unknown[],
  pauseAllPending: () => undefined,
  setTaskPaused: () => undefined,
  reorderTasks: () => undefined,
};
const p8MessageRepoStub = {
  // R3-F3：采集落库消息（role/processKind/content）供行为断言（system:aborted 恰一条等）。
  created: [] as Array<{ sessionId: string; role: string; eventType?: string; processKind?: string | null; content: string }>,
  createMessage: (args: Record<string, unknown>) => {
    const row = {
      sessionId: String(args.sessionId ?? ''),
      role: String(args.role ?? ''),
      eventType: args.eventType as string | undefined,
      processKind: (args.processKind ?? null) as string | null,
      content: String(args.content ?? ''),
    };
    p8MessageRepoStub.created.push(row);
    return { id: `m-${uuidv4()}`, ...args, createdAt: new Date().toISOString() };
  },
  createMessageWithAttachments: (args: Record<string, unknown>) => ({ id: `m-${uuidv4()}`, ...args, createdAt: new Date().toISOString() }),
  getMessages: () => [] as unknown[],
  getMessagesBySession: () => [] as unknown[],
  getMessagesByTask: () => [] as unknown[],
  getRecentMessagesForTurnCheck: () => [] as unknown[],
  updateMessage: () => null,
  getMessageByClientMessageId: () => null,
  /** R3-F3：采集窗裁剪（按 sessionId uuid 精确前缀截掉其他会话落库，防跨会话计数污染）。 */
  createdFor: (sid: string) => p8MessageRepoStub.created.filter((m) => m.sessionId === sid),
};
const p8NotifierStub = {
  notifySessionCompleted: () => undefined,
  notifySessionNetworkInterrupted: () => undefined,
};
const p8TopicAnalyzerStub = {
  maybeRetrySessionNaming: () => undefined,
  cancelSessionTopicAnalysis: () => undefined,
};

const origP8Load = Module._load;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
(Module as any)._load = function (req: string, parent: unknown, isMain: boolean) {
  if (req === 'electron') return require(path.join(__dirname, 'electron-stub.cjs'));
  if (/[\\/]connection$/.test(req)) return p8FakeConnection;
  if (/[\\/]session-repo$/.test(req)) return p8SessionRepoStub;
  if (/[\\/]task-repo$/.test(req)) return p8TaskRepoStub;
  if (/[\\/]message-repo$/.test(req)) return p8MessageRepoStub;
  if (/[\\/]session-completion-notifier$/.test(req)) return p8NotifierStub;
  if (/[\\/]topic-analyzer$/.test(req)) return p8TopicAnalyzerStub;
  return origP8Load.apply(this, [req, parent, isMain] as unknown as Parameters<typeof origP8Load>);
};

// H 组事件采集：push-bus webSink 单点捕获 chat:event（与 late-event 卷同款 dummyWin）。
const p8ChatEvents: Array<Record<string, unknown>> = [];
const p8DummyWin = {
  webContents: { send: () => undefined },
  isDestroyed: () => true,
  isFocused: () => true,
  flashFrame: () => undefined,
};
const p8Sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** H 组脚本型假 query：可编排 task_started/result 时序 + 可切换 resolve/hang 的 stopTask。 */
interface P8Query {
  stopTaskCalls: string[];
  /** R3-P3-02：query.setPermissionMode(mode) 调用记录（入参原样入列；默认即 spy，既有用例零影响）。 */
  setPermissionModeCalls: string[];
  setStopTaskMode(mode: 'resolve' | 'hang'): void;
  releaseStopTask(): void;
  openGate(): void;
  endStream(): void;
  fail(err: Error): void;
  /** R3-F3：interruptDelivers 模式的中断收尾放行——向流补发 interruptDeliverEvents（模拟真实
   *  CLI 消化 interrupt 后以 result 优雅收尾）。 */
  deliverInterrupt(): void;
  /** ack 返回且自身绝不抛出/reject（killProcess 两段式 IIFE 对其 .then 成功/失败都接住）。
   *  默认流不动；R3-P1-01 起可经 plan.interruptEndsStream 编排对流的副作用（接口与实现同步）。 */
  interrupt(): Promise<void>;
  /** R3-P3-02：控制请求 ACK（记录入参后立即兑现——setRunningQueryPermissionMode 经 .then 走成功支）。 */
  setPermissionMode(mode: string): Promise<void>;
  getContextUsage(): Promise<{ maxTokens: number; rawMaxTokens: number; totalTokens: number; percentage: number }>;
  close(): void;
}
function makeP8Query(plan: {
  started?: Array<Record<string, unknown>>;
  holdBeforeResult?: boolean;
  result?: Record<string, unknown>;
  /** 有值：result 之后（驻留态监听期）依序补发的事件（如末个后台任务 task_notification）。 */
  afterResult?: Array<Record<string, unknown>>;
  /** 有值：result 后挂起直至 endStream() 才干净结束（CLI 进程退出形态，for-await 正常完成）。 */
  endGate?: boolean;
  /** R3-P1-01：interrupt() 对流的副作用编排——undefined（默认）＝现状（ack 立即返回、流不动），
   *  既有用例零影响；'eof'：interrupt() 内调 endNow()（须与 endGate:true 搭配，流干净结束——
   *  两段式优雅窗内 CLI 消化 interrupt 后正常收尾形态）；'throw'：interrupt() 内调 rejectRun(...)
   *  （流抛错——优雅窗内 CLI 以流抛错提前收尾形态）。interrupt() 自身绝不抛出。 */
  interruptEndsStream?: 'eof' | 'throw';
  /** R3-F3（round-003 F3）：interrupt() 是否把「中断优雅收尾 result」补进流——true 时 interrupt()
   *  内向流依序补 yield interruptDeliverEvents（error_during_execution 形态），模拟真实 CLI
   *  消化 interrupt 后以 result 优雅收尾（流不抛错不 EOF）。默认 false＝现状，既有用例零影响。 */
  interruptDelivers?: boolean;
  /** R3-F3：interruptDelivers 模式下补进流的事件序列（探测点 openGate 后挂起，deliverInterrupt 放行）。 */
  interruptDeliverEvents?: Array<Record<string, unknown>>;

}): P8Query {
  let rejectRun!: (err: Error) => void;
  const failure = new Promise<never>((_, rej) => { rejectRun = rej; });
  failure.catch(() => { /* 生成器已收尾后再 fail() 不产生未处理 rejection */ });
  const raceFail = <T,>(p: Promise<T>): Promise<T> => Promise.race([p, failure]) as Promise<T>;
  let openGate: () => void = () => undefined;
  const gate = plan.holdBeforeResult
    ? new Promise<void>((res) => { openGate = res; })
    : Promise.resolve();
  let endNow: () => void = () => undefined;
  const endGateP = plan.endGate
    ? new Promise<void>((res) => { endNow = res; })
    : null;
  // R3-F3：interruptDelivers 模式——interrupt() 向流补发中断收尾事件（模拟真实 CLI 消化
  // interrupt 后以 result(error_during_execution) 优雅收尾）。补发必须发生在 holdBeforeResult
  // gate 放行之后（interrupt 前流尚挂起），故探测挂点串接在 gate 之后。
  let deliverNow: () => void = () => undefined;
  const deliverGateP = plan.interruptDelivers
    ? new Promise<void>((res) => { deliverNow = res; })
    : null;
  const stopTaskCalls: string[] = [];
  const setPermissionModeCalls: string[] = [];
  let stopTaskMode: 'resolve' | 'hang' = 'resolve';
  let releaseHang: (() => void) | null = null;
  const hangPromise = new Promise<void>((res) => { releaseHang = res; });
  const gen = async function* (): AsyncGenerator<Record<string, unknown>, void> {
    for (const m of plan.started ?? []) yield m;
    await raceFail(gate);
    if (plan.interruptDeliverEvents) {
      await raceFail(deliverGateP ?? new Promise<void>(() => { /* 不达路径：interruptDelivers 必真 */ }));
      for (const m of plan.interruptDeliverEvents) yield m;
    }
    if (plan.result) yield plan.result;
    for (const m of plan.afterResult ?? []) yield m;
    if (endGateP) {
      await raceFail(endGateP);
      return; // 干净结束
    }
    await raceFail(new Promise<void>(() => { /* 挂起直至 fail() */ }));
  };
  const q = {
    stopTaskCalls,
    setPermissionModeCalls,
    async interrupt() {
      // ack 立即返回；按 plan.interruptEndsStream 触发流副作用（默认无——既有用例零影响）。
      if (plan.interruptEndsStream === 'eof') endNow();
      else if (plan.interruptEndsStream === 'throw') rejectRun(new Error('interrupted by user'));
      // R3-F3：interruptDelivers 模式（与 endsStream 互斥使用）——置放行门，流侧在探测点
      // 补发中断收尾事件（interrupt() 自身立即 ack 返回，模拟控制通道 ACK 与 CLI 消化并行）。
      if (plan.interruptDelivers) deliverNow();
    },
    async stopTask(taskId: string) {
      stopTaskCalls.push(taskId);
      if (stopTaskMode === 'hang') await hangPromise;
    },
    /** R3-P3-02：控制请求 ACK spy——入参原样入列后立即兑现（默认即 spy，既有用例零影响）。 */
    async setPermissionMode(mode: string) { setPermissionModeCalls.push(mode); },
    setStopTaskMode(mode: 'resolve' | 'hang') { stopTaskMode = mode; },
    releaseStopTask() { releaseHang?.(); },
    openGate() { openGate(); },
    endStream() { endNow(); },
    deliverInterrupt() { deliverNow(); },
    async getContextUsage() { return { maxTokens: 0, rawMaxTokens: 0, totalTokens: 0, percentage: 0 }; },
    close() { /* no-op */ },
    fail(err: Error) { rejectRun(err); },
  };
  // async generator 挂 [Symbol.asyncIterator]（runQuery 以 for await 消费）。
  (q as unknown as Record<symbol, unknown>)[Symbol.asyncIterator] = gen;
  return q as unknown as P8Query;
}

const P8_RAW_RESULT_SUCCESS: Record<string, unknown> = {
  type: 'result', subtype: 'success', is_error: false, result: 'done',
  duration_ms: 1000, num_turns: 1, session_id: 'cli-p8', total_cost_usd: 0,
};

// R3-F3：interrupt 优雅收尾形态的原始 SDK result——CLI 消化 interrupt 后以 result 优雅终止
//（非流错），subtype=error_during_execution（CC 真实 subtype 集内唯一的中断收尾值）。
const P8_RAW_RESULT_INTERRUPT: Record<string, unknown> = {
  type: 'result', subtype: 'error_during_execution', is_error: true, result: '',
  duration_ms: 800, num_turns: 1, session_id: 'cli-p8', total_cost_usd: 0,
};

async function main(): Promise<void> {
  console.log('=== P8 · A 组 直测：useHoldAction 1000ms 阈值双向夹紧（TC01/TC07/TC08/TC20/TC21 底层机制） ===');

  type HoldModule = typeof import('../src/renderer/composables/use-hold-action');
  let holdMod: HoldModule | null | undefined;
  async function loadHold(): Promise<HoldModule | null> {
    if (holdMod === undefined) {
      try { holdMod = await import('../src/renderer/composables/use-hold-action'); }
      catch { holdMod = null; }
    }
    return holdMod;
  }

  // rAF stub：手动泵帧（真实时钟），cancel 丢弃待执行帧（形态对齐 tdd-hold-abort-verify）。
  type FrameCb = (t: number) => void;
  let rafQueue: FrameCb[] = [];
  (globalThis as unknown as { requestAnimationFrame: (cb: FrameCb) => number }).requestAnimationFrame = (cb) => {
    rafQueue.push(cb);
    return rafQueue.length;
  };
  (globalThis as unknown as { cancelAnimationFrame: (id: number) => void }).cancelAnimationFrame = () => {
    rafQueue = [];
  };
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  // 可控假时钟：performance.now 单源控制（useHoldAction 用 performance.now 计算进度——
  // 真实时钟泵帧与 sleep 累积误差会把「阈值内松手」漂过 1000ms 完成点，假时钟消除该
  // 测试自身竞态；TC07 阈值下限夹紧依赖此确定性）。
  let fakeNow = 0;
  (globalThis as unknown as { performance: { now(): number } }).performance = {
    now: () => fakeNow,
  };
  async function pump(stepMs = 40, rounds = 30): Promise<void> {
    for (let i = 0; i < rounds; i++) {
      await sleep(stepMs);
      fakeNow += stepMs;
      const pending = rafQueue;
      rafQueue = [];
      for (const cb of pending) cb(fakeNow);
    }
  }

  function fakePointer(opts: { x?: number; y?: number } = {}): PointerEvent {
    return {
      button: 0,
      pointerId: 1,
      clientX: opts.x ?? 50,
      clientY: opts.y ?? 20,
      currentTarget: {
        setPointerCapture: () => {},
        releasePointerCapture: () => {},
        getBoundingClientRect: () => ({ left: 0, top: 0, right: 24, bottom: 24 }),
      },
      preventDefault: () => {},
    } as unknown as PointerEvent;
  }

  await check('P8-TC07 按住 999ms 提前松手：零停止请求发出 + 长按进度复位归零（再推进超 1000ms 仍零请求）', async () => {
    const m = await loadHold();
    assert.ok(m, 'use-hold-action 模块装载失败');
    let calls = 0;
    const h = m.useHoldAction(() => { calls += 1; }); // 默认 1000ms 零覆写（阈值上限夹紧侧）
    h.onPointerDown(fakePointer());
    assert.equal(h.holding.value, true, '按下未进入持有态');
    // 推进至阈值内但未满（22 步 × 40ms ≈ 880ms + 泵开销；绝不跨 1000ms 完成点——
    // 若阈值 <1000ms 此处必误发；进度须在充能中段以证长按计时真实在走）。
    await pump(40, 22);
    const progressBeforeRelease = h.holdProgress.value;
    assert.ok(progressBeforeRelease > 30 && progressBeforeRelease < 100,
      `松手前进度异常（${progressBeforeRelease}）——未充能或已跨阈值`);
    h.onPointerUp(fakePointer());
    assert.equal(calls, 0, '999ms 松手已触发停止请求（阈值下限夹紧失败）');
    assert.equal(h.holding.value, false, '松手未退出持有态');
    assert.equal(h.holdProgress.value, 0, '松手后进度未复位归零');
    // 再推进超过 1000ms：仍零请求（松手必须清掉 rAF/doneTimer，防延迟误发）。
    await pump(40, 30);
    assert.equal(calls, 0, '松手后推进超 1000ms 出现延迟误发（定时器未清）');
  });

  await check('P8-TC01 按住满 1000ms 触发停止：恰一次 onComplete + 继续按住不重复触发', async () => {
    const m = await loadHold();
    assert.ok(m, 'use-hold-action 模块装载失败');
    let calls = 0;
    const h = m.useHoldAction(() => { calls += 1; }); // 默认 durationMs（=1000）零覆写
    h.onPointerDown(fakePointer());
    // 小步泵帧直至完成（假时钟累计；full pump 会跨 150ms 复位窗口——先推到恰满）。
    for (let i = 0; i < 200 && h.holdProgress.value < 100; i++) {
      await sleep(4);
      fakeNow += 8;
      const pending = rafQueue;
      rafQueue = [];
      for (const cb of pending) cb(fakeNow);
    }
    assert.equal(h.holdProgress.value, 100, '满 1000ms 未完成充能（触发失效）');
    assert.equal(calls, 1, '满 1000ms 未触发或多次触发 onComplete');
    await pump(20, 12);
    assert.equal(calls, 1, '完成后续按重复触发（rAF 已停摆契约破坏）');
    assert.equal(h.holdProgress.value, 0, '完成停留 150ms 后未复位');
  });

  await check('P8-TC08 按住中指针移出按钮区域：立即停止计时复位，再推进超 1000ms 零请求', async () => {
    const m = await loadHold();
    assert.ok(m, 'use-hold-action 模块装载失败');
    let calls = 0;
    const h = m.useHoldAction(() => { calls += 1; });
    h.onPointerDown(fakePointer());
    await pump(40, 12); // ~500ms
    h.onPointerMove(fakePointer({ x: 200, y: 200 })); // 移出 24×24 rect
    assert.equal(h.holding.value, false, '移出未取消持有态');
    assert.equal(h.holdProgress.value, 0, '移出未复位进度');
    await pump(40, 30);
    assert.equal(calls, 0, '移出后计时器到期误发停止请求');
  });

  await check('P8-TC21 底层机制：resetHold 幂等清零（切会话/卸载通道复用同款清零）', async () => {
    const m = await loadHold();
    assert.ok(m, 'use-hold-action 模块装载失败');
    let calls = 0;
    const h = m.useHoldAction(() => { calls += 1; });
    h.onPointerDown(fakePointer());
    await pump(40, 12);
    h.resetHold();
    h.resetHold(); // 幂等：重复调用 no-op 不抛错
    await pump(40, 30);
    assert.equal(calls, 0, 'resetHold 后延迟误发');
    assert.equal(h.holdProgress.value, 0);
  });

  console.log('=== P8 · B 组 结构：TaskStopHoldButton.vue 契约（TC01/TC02/TC19/TC14 结构面 + D-13） ===');

  await check('P8-B1 TaskStopHoldButton.vue 存在且 100% 复用 useHoldAction（默认 1000ms 零覆写）+ isAbortChargeMidpoint + getAbortHintText', async () => {
    assert.ok(stopButtonSrc, 'src/renderer/components/task/TaskStopHoldButton.vue 不存在（P8 新组件未建）');
    assert.match(stopButtonSrc, /from '\.\.\/\.\.\/composables\/use-hold-action'/, '未复用 use-hold-action composable');
    assert.match(stopButtonSrc, /from '\.\.\/\.\.\/\.\.\/shared\/composer-ui'/, '未复用 shared/composer-ui（isAbortChargeMidpoint/getAbortHintText 单源）');
    // 零覆写：useHoldAction( 调用不得携带第二参 options（durationMs 覆写即撞 1000ms 契约）。
    const callIdx = stopButtonSrc.indexOf('useHoldAction(');
    assert.ok(callIdx > -1, '缺 useHoldAction 调用');
    const callSeg = stopButtonSrc.slice(callIdx, stopButtonSrc.indexOf(')', callIdx) + 1);
    assert.ok(!/\{\s*durationMs/.test(callSeg), `useHoldAction 覆写 durationMs（阈值漂移必红）：${callSeg}`);
    assert.match(stopButtonSrc, /isAbortChargeMidpoint\(/, '未接入 45% 反色中点判定');
    assert.match(stopButtonSrc, /getAbortHintText\(/, '未接入充能提示文案');
  });

  await check('P8-B2 watch(stopping) 变真与 watch(targetKey) 变更均立即 resetHold（防幽灵停止）', async () => {
    const watchStopping = /watch\(\s*\(\)\s*=>\s*props\.stopping[\s\S]{0,200}?resetHold\(\)/.test(stopButtonSrc)
      || /watch\(\(\) => props\.stopping[\s\S]{0,200}?resetHold\(\)/.test(stopButtonSrc);
    assert.ok(watchStopping, 'watch(props.stopping) 未接 resetHold（停止中态变真不清长按）');
    const watchKey = /watch\(\s*\(\)\s*=>\s*props\.targetKey[\s\S]{0,200}?resetHold\(\)/.test(stopButtonSrc)
      || /watch\(\(\) => props\.targetKey[\s\S]{0,200}?resetHold\(\)/.test(stopButtonSrc);
    assert.ok(watchKey, 'watch(props.targetKey) 未接 resetHold（切目标/切会话不清长按）');
  });

  await check('P8-B3 D-13 模板四绑定：@click.stop / @pointerdown.prevent.stop / @keydown.stop / @contextmenu.prevent', async () => {
    assert.ok(stopButtonSrc.includes('@click.stop'), '缺 @click.stop（不冒泡触发展开/折叠）');
    assert.ok(stopButtonSrc.includes('@pointerdown.prevent.stop'), '缺 @pointerdown.prevent.stop');
    assert.ok(stopButtonSrc.includes('@keydown.stop'), '缺 @keydown.stop');
    assert.ok(stopButtonSrc.includes('@contextmenu.prevent'), '缺 @contextmenu.prevent（D-13 触摸抗干扰必红）');
  });

  await check('P8-B4 D-13 样式三件套：touch-action:none / user-select:none(+webkit) / -webkit-touch-callout:none', async () => {
    assert.match(stopButtonSrc, /touch-action:\s*none/, '缺 touch-action: none');
    assert.match(stopButtonSrc, /user-select:\s*none/, '缺 user-select: none');
    assert.match(stopButtonSrc, /-webkit-user-select:\s*none/, '缺 -webkit-user-select: none');
    assert.match(stopButtonSrc, /-webkit-touch-callout:\s*none/, '缺 -webkit-touch-callout: none');
  });

  await check('P8-B5 Props/Emit 契约：targetKey 必填 / stopping 默认 false / label 默认「停止任务」/ emit stop', async () => {
    assert.match(stopButtonSrc, /targetKey:\s*string/, '缺必填 targetKey');
    assert.match(stopButtonSrc, /stopping\?:\s*boolean/, '缺可选 stopping');
    assert.match(stopButtonSrc, /stop:\s*\[\]/, '缺 emit stop 声明');
    assert.match(stopButtonSrc, /'停止任务'/, '缺 label 默认值「停止任务」');
    assert.match(stopButtonSrc, /withDefaults\(defineProps</, '未用 withDefaults 定义 props');
  });

  await check('P8-B6 结构属性：data-testid="task-stop-hold-btn" / :data-task-key / :disabled="stopping" / :aria-busy / 动态 title+aria-label', async () => {
    assert.ok(stopButtonSrc.includes('data-testid="task-stop-hold-btn"'), '缺 data-testid="task-stop-hold-btn"');
    assert.ok(stopButtonSrc.includes(':data-task-key="targetKey"'), '缺 :data-task-key="targetKey"');
    assert.ok(stopButtonSrc.includes(':disabled="stopping"'), '缺 :disabled="stopping"（在飞禁用门）');
    assert.ok(stopButtonSrc.includes(':aria-busy'), '缺 :aria-busy');
    assert.match(stopButtonSrc, /:title="/, '缺动态 title');
    assert.match(stopButtonSrc, /:aria-label="/, '缺动态 aria-label');
  });

  await check('P8-B7 紧凑 24×24px + danger 充能渐变 + ≥45% 反色 + prefers-reduced-motion 禁过渡 + 零硬编码色', async () => {
    assert.match(stopButtonSrc, /width:\s*24px/, '缺 width: 24px');
    assert.match(stopButtonSrc, /height:\s*24px/, '缺 height: 24px');
    assert.match(stopButtonSrc, /linear-gradient\(90deg,\s*var\(--color-danger\)/, '缺 danger 充能渐变');
    assert.ok(stopButtonSrc.includes('var(--color-danger-ink)'), '缺渐变尾色 --color-danger-ink');
    assert.ok(stopButtonSrc.includes('var(--color-on-danger)'), '缺 ≥45% 反色 --color-on-danger');
    assert.match(stopButtonSrc, /prefers-reduced-motion:\s*reduce/, '缺 prefers-reduced-motion 禁过渡块');
    const styleStart = stopButtonSrc.indexOf('<style');
    const styleBlock = styleStart > -1 ? stopButtonSrc.slice(styleStart) : '';
    assert.ok(styleBlock, '缺 <style> 块');
    assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(styleBlock), 'style 块出现硬编码十六进制色（零硬编码色契约）');
    assert.ok(!/rgba?\(\s*\d/.test(styleBlock), 'style 块出现硬编码 rgb/rgba 色');
  });

  await check('P8-B8 外层 wrap 兄弟结构：.task-stop-hold-wrap（零 overflow）包按钮 + hint 为 </button> 兄弟节点（气泡不被按钮自身裁切）', async () => {
    // R1-P2-08（round-001 B6 批）：hint（bottom: calc(100% + 6px)）原是 overflow:hidden 按钮的
    // 子节点 → 100% 被裁切不可见。修复形态照 AbortHoldButton.vue:71-91：外层无 overflow 的
    // wrap div 包 <button>，hint 移为 </button> 兄弟节点。
    const wrapIdx = stopButtonSrc.indexOf('<div class="task-stop-hold-wrap">');
    assert.ok(wrapIdx > -1, '缺外层 <div class="task-stop-hold-wrap">（模板仍是裸 button 根）');
    const btnOpenIdx = stopButtonSrc.indexOf('<button', wrapIdx);
    const btnCloseIdx = stopButtonSrc.indexOf('</button>', btnOpenIdx);
    assert.ok(btnOpenIdx > wrapIdx && btnCloseIdx > btnOpenIdx, '按钮未落在 wrap 内');
    const hintIdx = stopButtonSrc.indexOf('task-stop-hold-btn__hint', btnCloseIdx);
    assert.ok(hintIdx > btnCloseIdx, 'hint 未移为 </button> 兄弟节点（仍在按钮内部=裁切回归）');
    // wrap 样式块零 overflow（有 overflow 等于白包——气泡照裁）。
    const wrapStyle = stopButtonSrc.match(/\.task-stop-hold-wrap\s*\{[^}]*\}/);
    assert.ok(wrapStyle, '缺 .task-stop-hold-wrap 样式块');
    assert.ok(!wrapStyle[0].includes('overflow'), 'wrap 样式块出现 overflow（气泡必被裁切）');
    // hover 触发选择器随结构迁移：wrap:hover 派生 + holding 态相邻兄弟派生。
    assert.match(stopButtonSrc, /\.task-stop-hold-wrap:hover \.task-stop-hold-btn__hint/, '缺 wrap:hover 触发的 hint 显示选择器');
    assert.match(stopButtonSrc, /\.task-stop-hold-btn--holding \+ \.task-stop-hold-btn__hint/, '缺 holding 相邻兄弟触发的 hint 显示选择器');
    // 按钮自身保留 overflow:hidden（充能层圆角裁切仍需要——只裁内部 fill，不裁外部气泡）。
    const btnStyle = stopButtonSrc.match(/\.task-stop-hold-btn\s*\{[^}]*\}/);
    assert.ok(btnStyle && btnStyle[0].includes('overflow: hidden'), '按钮自身 overflow:hidden 丢失（充能层直角外漏）');
  });

  console.log('=== P8 · C 组 结构：TaskQueuePanel.vue 门控与反查（TC02/TC09/TC10/TC11/TC16/TC14 结构面） ===');

  await check('P8-C1 bridgeLocked computed：activeSession?.bridgePlatform != null（前端桥接只读同源判定）', async () => {
    assert.match(panelSrc, /const bridgeLocked = computed\(\(\) => sessionStore\.activeSession\?\.bridgePlatform != null\);/,
      '缺 bridgeLocked computed（TC11 前端隐藏门）');
  });

  await check('P8-C2 子 Agent 反查：t.toolUseId === g.parentAgentId 反查 backgroundTaskList 取 taskId，反查空严禁渲染按钮', async () => {
    assert.match(panelSrc, /t\.toolUseId === g\.parentAgentId/, '缺 toolUseId===parentAgentId 反查（两分区映射铁律）');
    const fnBody = indentedBlock(panelSrc, 'function runningTaskIdForSubAgent', /\n\}/);
    assert.ok(fnBody, '缺 runningTaskIdForSubAgent 函数');
    assert.match(fnBody, /t\.status/, '反查未过滤终态卡');
    assert.match(fnBody, /\.trim\(\)/, '反查未校验 taskId 非空白');
  });

  await check('P8-C3 绝不冒传：子 Agent 停止按钮 emit 的 target 不含 g.parentAgentId 直传（防 toolUseId 冒充 taskId）', async () => {
    // R1-P2-16（round-001 B6 批）正则修复：旧式 /parentAgentId\s*=/ 等号方向写反——对
    // `:target-key="g.parentAgentId"` / `handleStopTask(g.parentAgentId)` 冒传形态实测不命中
    //（parentAgentId 后无 `=`）恒漏抓。改为正向拦截两种冒传形态：:target-key 绑定串内出现
    // parentAgentId，或 @stop 的 handleStopTask(...) 实参直传 parentAgentId。
    const btnUsages = panelSrc.match(/<TaskStopHoldButton[\s\S]*?\/>/g) ?? [];
    assert.ok(btnUsages.length >= 2, `TaskStopHoldButton 使用点不足 2 处（子 Agent + 后台任务）：${btnUsages.length}`);
    for (const u of btnUsages) {
      assert.ok(
        !/:target-key="[^"]*parentAgentId/.test(u) && !/handleStopTask\([^)]*parentAgentId/.test(u),
        'TaskStopHoldButton 把 parentAgentId 当 taskId 冒传（:target-key/@stop 直传必红）',
      );
    }
  });

  await check('P8-C4 门控字面：后台任务 v-if="!bridgeLocked && !t.status && Boolean(t.taskId.trim())" / 子 Agent v-if="!bridgeLocked && runningTaskIdForSubAgent(g)"', async () => {
    assert.ok(panelSrc.includes('v-if="!bridgeLocked && !t.status && Boolean(t.taskId.trim())"'),
      '后台任务分区门控字面漂移（终态/空 taskId 漏拦）');
    assert.ok(panelSrc.includes('v-if="!bridgeLocked && runningTaskIdForSubAgent(g)"'),
      '子 Agent 分区门控字面漂移（未反查到 taskId 渲染死按钮）');
  });

  await check('P8-C5 零嵌套 <button>：head-row div 包裹左侧原展开 button 与右侧兄弟 TaskStopHoldButton（header 仍 button + --open 箭头锚保留）', async () => {
    assert.ok(panelSrc.includes('subagent-group__head-row'), '缺 subagent-group__head-row 包裹层');
    // 原展开按钮仍是 <button> 且保留 @click 展开/折叠与 --open 类（tdd-activity-f1-f5 / cdp-chat-parity 零碰撞锚）。
    assert.match(panelSrc, /<button[^>]*class="subagent-group__header"/, '.subagent-group__header 不再是 <button>（f1-f5/cdp-chat-parity 撞钉必红）');
    assert.ok(panelSrc.includes("'subagent-group__header--open'"), '--open 类绑定丢失（箭头旋转失驱）');
    assert.match(panelSrc, /@click="toggleSubAgentGroup\(g\.parentAgentId, g\.running\)"/, '展开/折叠点击锚漂移');
    // TaskStopHoldButton 必须位于 header </button> 之后（兄弟节点，非嵌套）。
    const headerIdx = panelSrc.indexOf('class="subagent-group__header"');
    const headerClose = panelSrc.indexOf('</button>', headerIdx);
    const btnUse = panelSrc.indexOf('<TaskStopHoldButton');
    assert.ok(headerIdx > -1 && headerClose > headerIdx && btnUse > headerClose,
      'TaskStopHoldButton 嵌进了 header <button> 内（HTML 非法嵌套必红）');
  });

  await check('P8-C6 既有契约锚点全保留：subAgentStatusText / subAgentStatusClass / sessionStore.sending && g.startMs / activeBackgroundTasks', async () => {
    assert.match(panelSrc, /function subAgentStatusText\(g: SubAgentGroup\): string \{\s*if \(g\.running\) return '进行中';\s*return g\.completed \? '已完成' : '未完成';/,
      'subAgentStatusText 函数体被改（tdd-subagent-verify 撞钉）');
    assert.match(panelSrc, /function subAgentStatusClass\(g: SubAgentGroup\): string \{\s*if \(g\.running\) return 'subagent-group__status--running';\s*return g\.completed \? 'subagent-group__status--done' : 'subagent-group__status--incomplete';/,
      'subAgentStatusClass 函数体被改（撞钉）');
    assert.ok(panelSrc.includes('sessionStore.sending && g.startMs'), '实时计时锚 sessionStore.sending && g.startMs 丢失');
    assert.match(panelSrc, /Object\.values\(sessionStore\.activeBackgroundTasks\)/, '后台任务桶读取锚漂移（tdd-background-task-session-scope 撞钉）');
  });

  await check('P8-C7 在飞禁用与 10s 兜底（D-12 前端侧）：stoppingTaskKeys Set + stoppingTimers Map + 10_000 定时器 + stopRunningTask 调用', async () => {
    assert.match(panelSrc, /stoppingTaskKeys\s*=\s*ref<Set<string>>/, '缺 stoppingTaskKeys Set（在飞禁用）');
    assert.match(panelSrc, /stoppingTimers\s*=\s*new Map</, '缺 stoppingTimers Map');
    assert.match(panelSrc, /window\.claudeLink\.stopRunningTask\(/, '未调用 stopRunningTask IPC');
    assert.match(panelSrc, /10_000/, '缺 10_000ms 前端兜底定时器（D-12）');
    assert.match(panelSrc, /requestConfirm\(\{[\s\S]{0,200}?mode:\s*'alert'/, '失败路径缺非阻塞 alert 提示');
    assert.match(panelSrc, /clearStoppingKey/, '缺 clearStoppingKey（解禁通道）');
  });

  await check('P8-C8 ok:false/异常立即解禁 + alreadyEnded 立即解禁 + ok:true 维持禁用待终态（D-12 三分支）', async () => {
    const handler = indentedBlock(panelSrc, 'async function handleStopTask', /\n\}/);
    assert.ok(handler, '缺 handleStopTask');
    assert.match(handler, /alreadyEnded/, '缺 alreadyEnded 幂等分支');
    assert.match(handler, /catch/, '缺异常捕获（未捕获异常直接解禁失败）');
  });

  await check('P8-C9 onUnmounted 清全部 stoppingTimers + watch(backgroundTaskList) 终态/消失清理', async () => {
    const unmountIdx = panelSrc.indexOf('onUnmounted(');
    assert.ok(unmountIdx > -1, '缺 onUnmounted');
    const unmountBody = panelSrc.slice(unmountIdx, panelSrc.indexOf('\n}', unmountIdx));
    assert.match(unmountBody, /stoppingTimers/, 'onUnmounted 未清 stoppingTimers');
    const watchIdx = panelSrc.indexOf('watch(\n  backgroundTaskList');
    const watchAlt = /watch\(\s*backgroundTaskList/.test(panelSrc) || /watch\(\s*\(\)\s*=>\s*backgroundTaskList\.value/.test(panelSrc);
    assert.ok(watchIdx > -1 || watchAlt, '缺 watch(backgroundTaskList) 终态清理（按钮移除/兜底复位通道）');
  });

  await check('P8-C10 --stopped/--failed 终态徽标样式补齐', async () => {
    assert.match(panelSrc, /\.subagent-group__status--stopped/, '缺 --stopped 徽标样式');
    assert.match(panelSrc, /\.subagent-group__status--failed/, '缺 --failed 徽标样式');
  });

  await check('P8-C11 watch(backgroundTaskList) 按 keySid 过滤：仅当前会话键参与终态判定，切会话绝不误清他会话在飞锁', async () => {
    // R1-P2-09（round-001 B6 批）：旧实现 key.slice(key.indexOf(':')+1) 取 taskId 后在当前
    // 活动会话桶 backgroundTaskList 里查——切会话后列表已换桶，他会话在飞 key 查不到即误清
    // （防重入锁提前解禁）。修复=拆 keySid，key 所属会话 ≠ 当前活动会话的键一律跳过不判
    // 不清。判定面实现采用「活动会话键才判定」等价形态而非直查 backgroundTasks[keySid]——
    // f1-f5 F5-07 与 background-task-session-scope ③ 既有契约钉禁止面板直读原始 map
    //（两钉不在本点文件闸内、零碰撞优先），不变式（绝不误清他会话键）等价满足。
    const wMatch = /watch\(\s*\(\)\s*=>\s*backgroundTaskList/.exec(panelSrc);
    assert.ok(wMatch, '缺 watch(backgroundTaskList) 终态清理 watch');
    const wBody = panelSrc.slice(wMatch.index, wMatch.index + 1400);
    assert.match(wBody, /keySid/, '清理 watch 未拆 keySid（仍整 key 直查当前桶）');
    assert.match(wBody, /keySid !== \(sessionStore\.activeSession\?\.id \?\? ''\)/, '缺他会话键跳过门（切会话误清回归）');
    assert.match(wBody, /if \(keySid !== \(sessionStore\.activeSession\?\.id \?\? ''\)\) continue;/, '他会话键缺 continue 保留（切会话误清回归）');
    assert.ok(!wBody.includes('sessionStore.backgroundTasks'), '清理 watch 直读 backgroundTasks 原始 map（f1-f5 F5-07 撞钉必红）');
    assert.match(wBody, /if \(!t \|\| t\.status\) clearStoppingKey\(key\);/, '当前会话键终态/消失清理判定丢失');
  });

  await check('P8-C12 isSubAgentVisiblyRunning：g.running || runningTaskIdForSubAgent(g) !== null，模板消费 + completed/--done + 驻留运行计时分支', async () => {
    // R1-P2-10（round-001 B6 批）：后台驻留子 Agent（g.running=false 但反查到非终态 taskId）
    // 原误显「未完成」并停表；completed 通知原缺 --done 类回退 --incomplete。
    assert.match(
      panelSrc,
      /function isSubAgentVisiblyRunning\(g: SubAgentGroup\): boolean \{\s*return g\.running \|\| runningTaskIdForSubAgent\(g\) !== null;/,
      '缺 isSubAgentVisiblyRunning（驻留运行判定）',
    );
    const displayFn = indentedBlock(panelSrc, 'function subAgentDisplayStatusText', /\n\}/);
    assert.ok(displayFn, '缺 subAgentDisplayStatusText');
    assert.match(displayFn, /runningTaskIdForSubAgent\(g\)/, 'subAgentDisplayStatusText 缺驻留运行分支');
    assert.match(displayFn, /'进行中'/, 'subAgentDisplayStatusText 驻留运行缺「进行中」文案');
    const classFn = indentedBlock(panelSrc, 'function subAgentTaskStatusClass', /\n\}/);
    assert.ok(classFn, '缺 subAgentTaskStatusClass');
    assert.match(classFn, /t\?\.status === 'completed'/, 'subAgentTaskStatusClass 缺 completed 分支');
    assert.match(classFn, /'subagent-group__status--done'/, 'completed 分支缺 --done 类');
    assert.match(classFn, /runningTaskIdForSubAgent\(g\)/, 'subAgentTaskStatusClass 缺驻留运行分支');
    assert.match(classFn, /'subagent-group__status--running'/, '驻留运行分支缺 --running 类');
    // 模板消费：--open 类绑定与展开体 v-if 至少 2 处改用 isSubAgentVisiblyRunning(g)。
    const uses = panelSrc.match(/isSubAgentVisiblyRunning\(g\)/g) ?? [];
    assert.ok(uses.length >= 2, `模板消费 isSubAgentVisiblyRunning(g) 不足 2 处：${uses.length}`);
    // 驻留运行计时分支：IR1-P2-04 终态停表守卫叠加后原锚左侧新增 !g.terminalStatus（更强：
    // 终态组不再走 sending 计时），右侧 sending && g.startMs 原样保留；同步钉新形态防漂移。
    assert.match(panelSrc, /if \(!g\.terminalStatus && sessionStore\.sending && g\.startMs\) \{/, 'sending 计时分支缺 IR1-P2-04 终态停表守卫（原 if (sessionStore.sending && g.startMs) 形态被改）');
    assert.match(panelSrc, /if \(runningTaskIdForSubAgent\(g\) && g\.startMs\) \{/, '缺后台驻留运行计时分支（停表回归）');
  });

  console.log('=== P8 · D 组 直测+结构：stopRunningTask 状态机与零连坐（TC03/TC04/TC12/TC13/TC15/TC16/TC17/TC05/TC06） ===');

  type SbModule = {
    stopRunningTask?: (sessionId: string, taskId: string) => Promise<unknown>;
    STOP_TASK_TIMEOUT_MS?: number;
    getActiveBackgroundTaskSnapshot?: (sessionId: string) => unknown;
  };
  let sbMod: SbModule | null | undefined;
  async function loadSb(): Promise<SbModule | null> {
    if (sbMod === undefined) {
      try { sbMod = await import('../src/main/modules/sdk-backend'); }
      catch { sbMod = null; }
    }
    return sbMod;
  }

  await check('P8-TC15 空参直调：空串/空白 taskId 返 { ok:false, code:"invalid_task_id" }（不抛未捕获异常）', async () => {
    const m = await loadSb();
    assert.ok(m?.stopRunningTask, 'sdk-backend 未导出 stopRunningTask');
    const r1 = (await m.stopRunningTask('sess-any', '')) as { ok: boolean; code?: string; message?: string };
    assert.equal(r1.ok, false, '空 taskId 未拒');
    assert.equal(r1.code, 'invalid_task_id', `空 taskId 错误码漂移：${r1.code}`);
    assert.ok(typeof r1.message === 'string' && r1.message.length > 0, '空 taskId 返回缺 message');
    const r2 = (await m.stopRunningTask('sess-any', '   ')) as { ok: boolean; code?: string };
    assert.equal(r2.ok, false, '空白 taskId 未拒');
    assert.equal(r2.code, 'invalid_task_id', '空白 taskId 错误码漂移');
  });

  await check('P8-TC12 无活进程直调：返 { ok:false, code:"no_active_session" } 结构化结果（非空值、不抛异常）', async () => {
    const m = await loadSb();
    assert.ok(m?.stopRunningTask, 'sdk-backend 未导出 stopRunningTask');
    const r = (await m.stopRunningTask('sess-nonexistent-p8', 'task-1')) as { ok: boolean; code?: string; message?: string };
    assert.equal(r.ok, false, '无活进程未拒');
    assert.equal(r.code, 'no_active_session', `无活进程错误码漂移：${r.code}`);
    assert.ok(typeof r.message === 'string' && r.message.length > 0, '无活进程返回缺 message');
  });

  await check('P8-D1 STOP_TASK_TIMEOUT_MS = 8_000 导出（D-12 后端有界超时单源）', async () => {
    const m = await loadSb();
    assert.ok(m, 'sdk-backend 模块装载失败');
    assert.equal(m.STOP_TASK_TIMEOUT_MS, 8_000, `STOP_TASK_TIMEOUT_MS 漂移：${String(m.STOP_TASK_TIMEOUT_MS)}`);
    assert.match(sdkBackend, /STOP_TASK_TIMEOUT_MS = 8_000/, 'STOP_TASK_TIMEOUT_MS 常量字面漂移');
    assert.match(sdkBackend, /timer\.unref\?\.\(\)/, '超时 timer 未 unref（驻留进程句柄泄漏）');
  });

  await check('P8-D2 stopRunningTask 严禁调 isEntryActive：显式放行 running||background_waiting 且 !handle.killed && !!query', async () => {
    const fn = topLevelFunction(sdkBackend, 'export async function stopRunningTask');
    assert.ok(fn, '缺 stopRunningTask 函数');
    assert.ok(!fn.includes('isEntryActive'), 'stopRunningTask 调用了 isEntryActive（P5 background_waiting 判 false 会误拒必红）');
    assert.match(fn, /state === 'running' \|\| entry\.state === 'background_waiting'/, '未显式放行 running/background_waiting 双态');
    assert.match(fn, /no_active_session/, '缺 no_active_session 返回');
  });

  await check('P8-TC13 已结束幂等：不在活跃集返 { ok:true, alreadyEnded:true }；拒绝时竞态已结束同幂等（双路）', async () => {
    const fn = topLevelFunction(sdkBackend, 'export async function stopRunningTask');
    assert.ok(fn, '缺 stopRunningTask 函数');
    const hits = fn.match(/alreadyEnded: true/g) ?? [];
    assert.ok(hits.length >= 2, `alreadyEnded 幂等路不足 2 处（早退 + 竞态拒绝）：${hits.length}`);
    assert.match(fn, /activeBackgroundTaskIds\.has\(trimmedTaskId\)/, '缺活跃集成员判定（幂等依据）');
  });

  await check('P8-TC17 在飞去重：stoppingTaskPromises 复用同 Promise + .finally 仅当映射值仍为当前 Promise 时删键', async () => {
    const fn = topLevelFunction(sdkBackend, 'export async function stopRunningTask');
    assert.ok(fn, '缺 stopRunningTask 函数');
    assert.match(fn, /stoppingTaskPromises\.get\(trimmedTaskId\)/, '缺在飞 Promise 复用（同任务并发去重）');
    assert.match(fn, /\.finally\(/, '缺 .finally 清理');
    assert.match(fn, /stoppingTaskPromises\.delete\(trimmedTaskId\)/, '缺 .finally 删键');
  });

  await check('P8-TC03/TC04 零连坐结构断言：stopRunningTask 函数体零 killProcess/interrupt/abort/settle + 超时不伪造删活跃集', async () => {
    const fn = topLevelFunction(sdkBackend, 'export async function stopRunningTask');
    assert.ok(fn, '缺 stopRunningTask 函数');
    for (const banned of ['killProcess', '.interrupt(', 'abortController', 'abortEntry', '.settle(', 'streamingPrompt']) {
      assert.ok(!fn.includes(banned), `stopRunningTask 函数体出现连坐调用：${banned}`);
    }
    const timeoutBranch = fn.slice(fn.indexOf("code: 'timeout'"));
    assert.ok(timeoutBranch, '缺 timeout 分支');
    assert.ok(!/activeBackgroundTaskIds\.delete/.test(timeoutBranch.split('.finally')[0] ?? ''), '超时分支伪造删除活跃集（D-12 必红）');
    assert.match(fn, /code: 'timeout'/, "缺 code: 'timeout'（D-12 统一小写蛇形）");
    assert.match(fn, /code: 'stop_failed'/, "缺 code: 'stop_failed'");
  });

  await check('P8-D3 task_notification 立即四集合移除：activeBackgroundTaskIds / activeBackgroundTasks / backgroundableToolUseIds / stoppingTaskPromises', async () => {
    // 通知分支段（task_notification 处理体）。
    const start = sdkBackend.indexOf("} else if (subtype === 'task_notification') {");
    assert.ok(start > -1, '缺 task_notification 处理分支');
    const seg = sdkBackend.slice(start, start + 1600);
    assert.match(seg, /activeBackgroundTaskIds\.delete\(taskEvent\.taskId\)/, '通知分支未移除 activeBackgroundTaskIds');
    assert.match(seg, /activeBackgroundTasks\.delete\(taskEvent\.taskId\)/, '通知分支未移除 activeBackgroundTasks（P8 新集合）');
    // IR1-P1-02：notification 的 toolUseId 可缺省，真实 id 由 task_started 建档 meta 兜底；
    // P8-D3 的形态与旧删除点结构钉等价（删除点由 resolvedToolUseId 驱动）；该结构钉本身
    // 不区分兜底实现强弱（meta→bedrock 回退是否真跑），运行时兜底另由 BE-07 行为用例验证。
    assert.match(seg, /backgroundableToolUseIds\.delete\(resolvedToolUseId\)/, '通知分支未移除 backgroundableToolUseIds（IR1-P1-02 meta 兜底形态）');
    assert.match(seg, /stoppingTaskPromises\.delete\(taskEvent\.taskId\)/, '通知分支未移除 stoppingTaskPromises');
    assert.ok(!seg.includes('activeBackgroundTaskIds.clear()'), '通知分支连坐清空整个活跃集（批量中止回归）');
  });

  await check('P8-TC05/TC06 末个任务收口联动：通知分支保留 idleCloseTimer 优雅 settle + armAfterBackgroundIdle 解除 P4 守卫（A3 同步：计时收口经 armBackgroundIdleCloseTimer 统一挂点，窗 10_000/BACKGROUND_IDLE_CLOSE_MS）', async () => {
    const start = sdkBackend.indexOf("} else if (subtype === 'task_notification') {");
    const seg = sdkBackend.slice(start, start + 3400); // A3：含终态通知持久化块（挂点距分支起点变远，窗口同步扩）
    // A3（2026-12-05 七项修复，D9/R4）同步：通知分支的 idleCloseTimer 收敛计时统一收口到
    // armBackgroundIdleCloseTimer（内部 setTimeout 读 BACKGROUND_IDLE_CLOSE_MS=10_000 seam）——
    // 旧内联 `idleCloseTimer = setTimeout` 形态退役，断言改钉统一挂点 + armAfterBackgroundIdle 链保留。
    assert.match(seg, /armBackgroundIdleCloseTimer\(/, '通知分支缺 armBackgroundIdleCloseTimer 收口计时（P5 驻留滞留必红）');
    assert.match(sdkBackend, /function armBackgroundIdleCloseTimer\(/, '缺 armBackgroundIdleCloseTimer 函数（统一挂点退役回潮）');
    assert.match(sdkBackend, /export const BACKGROUND_IDLE_CLOSE_MS = 10_000/, '缺 BACKGROUND_IDLE_CLOSE_MS = 10_000 导出常量（A3/R4）');
    // armAfterBackgroundIdle 链移入统一挂点的 setTimeout 回调内（函数体级断言——P4 守卫解除链不丢）。
    const armFnAt = sdkBackend.indexOf('function armBackgroundIdleCloseTimer(');
    const armFnSeg = sdkBackend.slice(armFnAt, armFnAt + 700);
    assert.match(armFnSeg, /armAfterBackgroundIdle\(/, 'armBackgroundIdleCloseTimer 回调缺 armAfterBackgroundIdle 调用链（P4 守卫解除）');
    assert.match(sdkBackend, /task_started[\s\S]{0,600}activeBackgroundTasks\.set\(/, 'task_started 未写入 activeBackgroundTasks');
  });

  await check('P8-D4 settleOrphanedBackgroundTasks：finishKill wasCurrent 分支与非 background_waiting 退出 deleteEntry 前清残留（合成 stopped 通知 + 零僵尸按钮）', async () => {
    assert.match(sdkBackend, /function settleOrphanedBackgroundTasks\(/, '缺 settleOrphanedBackgroundTasks 函数');
    const fn = topLevelFunction(sdkBackend, 'function settleOrphanedBackgroundTasks');
    assert.ok(fn, '缺 settleOrphanedBackgroundTasks 函数体');
    assert.match(fn, /'stopped'/, '合成通知缺 stopped 终态');
    assert.match(fn, /会话已中止/, '合成通知缺「会话已中止」summary');
    // 挂点一：finishKill（wasCurrent 捕获后、removeEntryIfCurrent 之前或之后均可，须在 kill 链内）。
    assert.match(sdkBackend, /const wasCurrent = entries\.get\(sessionId\) === entry;[\s\S]{0,400}?settleOrphanedBackgroundTasks\(/,
      'finishKill wasCurrent 分支未挂 settleOrphanedBackgroundTasks');
    // 挂点二：runQuery finally deleteEntry 前（非 background_waiting 退出）。
    assert.match(sdkBackend, /settleOrphanedBackgroundTasks\([\s\S]{0,200}?deleteEntry\(sessionId, entry\);/,
      'runQuery deleteEntry 前未清残留活跃任务');
  });

  await check('P8-D5 markSessionDeleted 清空 activeBackgroundTasks 与 stoppingTaskPromises 两 Map', async () => {
    const fn = topLevelFunction(sdkBackend, 'export function markSessionDeleted');
    assert.ok(fn, '缺 markSessionDeleted');
    assert.match(fn, /activeBackgroundTasks\.clear\(\)/, 'markSessionDeleted 未清 activeBackgroundTasks');
    assert.match(fn, /stoppingTaskPromises\.clear\(\)/, 'markSessionDeleted 未清 stoppingTaskPromises');
  });

  await check('P8-D6 SessionEntry 新增两 Map 字段：activeBackgroundTasks Map<string, ActiveBackgroundTaskMeta> + stoppingTaskPromises Map', async () => {
    assert.match(sdkBackend, /activeBackgroundTasks: Map<string, ActiveBackgroundTaskMeta>;/, 'SessionEntry 缺 activeBackgroundTasks 字段');
    assert.match(sdkBackend, /stoppingTaskPromises: Map<string, Promise<StopRunningTaskResult>>;/, 'SessionEntry 缺 stoppingTaskPromises 字段');
    assert.match(sdkBackend, /interface ActiveBackgroundTaskMeta/, '缺 ActiveBackgroundTaskMeta 接口');
    const meta = topLevelFunction(sdkBackend, 'interface ActiveBackgroundTaskMeta').slice(0, 400);
    assert.match(meta, /taskId/, 'Meta 缺 taskId');
    assert.match(meta, /startedAtServer/, 'Meta 缺 startedAtServer');
    // 占坑初始化两处（createEntry / 兜底）：new Map() 出现于 entry 构造。
    assert.match(sdkBackend, /activeBackgroundTasks: new Map<string, ActiveBackgroundTaskMeta>\(\)/, 'entry 构造缺 activeBackgroundTasks 初始化');
    assert.match(sdkBackend, /stoppingTaskPromises: new Map<string, Promise<StopRunningTaskResult>>\(\)/, 'entry 构造缺 stoppingTaskPromises 初始化');
  });

  await check('P8-D7 getActiveBackgroundTaskSnapshot 导出：无 entry 返 null；有活跃任务返完整 taskId/toolUseId 快照', async () => {
    const m = await loadSb();
    assert.ok(m, 'sdk-backend 模块装载失败');
    assert.equal(typeof m.getActiveBackgroundTaskSnapshot, 'function', '未导出 getActiveBackgroundTaskSnapshot');
    const r = m.getActiveBackgroundTaskSnapshot?.('sess-nonexistent-p8');
    assert.equal(r, null, '无 entry 时应返 null');
    const fn = topLevelFunction(sdkBackend, 'export function getActiveBackgroundTaskSnapshot');
    assert.ok(fn, '缺 getActiveBackgroundTaskSnapshot 函数体');
    assert.match(fn, /toolUseId/, '快照缺 toolUseId（还原映射铁律）');
    // 快照类型含 toolUseId 元数据字段（ActiveBackgroundTaskMeta 面向渲染层完整还原）。
    const meta = topLevelFunction(sdkBackend, 'interface ActiveBackgroundTaskMeta');
    assert.match(meta, /toolUseId\?: string/, 'ActiveBackgroundTaskMeta 缺 toolUseId 字段');
  });

  await check('P8-D8 killProcess 不提前清空两集合：入口无 .clear()，finishKill 无条件 settle（无 mainWindow 同样收口）', async () => {
    // R1-P1-04（round-001 B6 批）：入口提前 clear 使 settleOrphanedBackgroundTasks 读空集
    // 直接 return（死代码）；无 mainWindow 兜底缺位使 headless kill 链四集合/镜像永不清。
    const killFn = topLevelFunction(sdkBackend, 'export function killProcess');
    assert.ok(killFn, '缺 killProcess 函数');
    assert.ok(!killFn.includes('activeBackgroundTaskIds.clear()'), 'killProcess 入口提前清空 activeBackgroundTaskIds（settle 死代码回归）');
    assert.ok(!killFn.includes('backgroundableToolUseIds.clear()'), 'killProcess 入口提前清空 backgroundableToolUseIds（冒传清空回归）');
    assert.match(killFn, /if \(wasCurrent\) settleOrphanedBackgroundTasks\(/, 'finishKill 未改为无条件 settle（无 mainWindow 兜底缺位）');
    const settleFn = topLevelFunction(sdkBackend, 'function settleOrphanedBackgroundTasks');
    assert.ok(settleFn, '缺 settleOrphanedBackgroundTasks 函数');
    assert.match(settleFn, /clearActiveBackgroundTask\(/, 'settle 缺投影镜像清口 clearActiveBackgroundTask');
    assert.match(settleFn, /noteBackgroundResidency\(/, 'settle 缺 noteBackgroundResidency 收口');
  });

  await check('P8-D9 runQuery finally 无条件收口：clearIdleCloseTimer + settleOrphanedBackgroundTasks，零 background_waiting 门', async () => {
    // R1-P1-04（round-001 B6 批）：background_waiting 态流意外崩溃直接进 finally，旧
    // `if (entry.state !== 'background_waiting')` 门把孤儿清理整体跳过 → 僵尸任务卡。
    const runQueryStart = sdkBackend.indexOf('async function runQuery');
    assert.ok(runQueryStart > -1, '缺 runQuery 函数');
    const spawnForChatStart = sdkBackend.indexOf('export function spawnForChat', runQueryStart);
    const body = sdkBackend.slice(runQueryStart, spawnForChatStart > runQueryStart ? spawnForChatStart : undefined);
    const finIdx = body.lastIndexOf('} finally {');
    assert.ok(finIdx > -1, 'runQuery 缺 finally 块');
    const finBlock = body.slice(finIdx, (body.indexOf('deleteEntry(sessionId, entry);', finIdx) + 'deleteEntry(sessionId, entry);'.length) || undefined);
    assert.ok(finBlock.includes('deleteEntry(sessionId, entry);'), 'finally 块切片未覆盖 deleteEntry（切片错位）');
    assert.match(finBlock, /clearIdleCloseTimer\(entry\)/, 'finally 缺无条件 clearIdleCloseTimer（空等计时器泄漏）');
    assert.match(finBlock, /settleOrphanedBackgroundTasks\(sessionId, mainWindow, entry\)/, 'finally 缺无条件孤儿收口');
    assert.ok(!finBlock.includes("state !== 'background_waiting'"), 'finally 仍带 background_waiting 门（驻留崩溃孤儿漏收回归）');
  });

  await check('P8-R2·F1 background_waiting 唤醒分支排除子代理事件（R2-F-P2-2）：结构钉 parent_tool_use_id 空值门 + 纯函数反例（含 parent_tool_use_id 的 stream_event/assistant 不满足分支条件）', () => {
    // ① 结构钉：runQuery for-await 内唤醒分支条件源码含 parent_tool_use_id 空值排除。
    const loopIdx = sdkBackend.indexOf('for await (const sdkMsg of query as AsyncGenerator');
    assert.ok(loopIdx > -1, 'runQuery for await 未找到');
    const condStart = sdkBackend.indexOf("entry.state === 'background_waiting'", loopIdx);
    const condEnd = sdkBackend.indexOf(') {', condStart);
    assert.ok(condStart > -1 && condEnd > condStart, '唤醒分支条件提取失败');
    const condRaw = sdkBackend.slice(condStart, condEnd);
    assert.ok(/!\s*sdkMsg\.parent_tool_use_id/.test(condRaw), '唤醒分支缺 parent_tool_use_id 空值排除（驻留空等期子代理 stream_event/assistant 伪触发前台回合）');
    // ② 纯函数级反例：条件文本剥 TS cast（与分支内既有 (sdkMsg as { subtype?: string }) 形态对齐）
    //    后可求值——子代理事件（parent_tool_use_id 非空）不满足；前台事件（null）满足（防钉成恒 false）。
    const condJs = condRaw.replace(/\(sdkMsg as \{ subtype\?: string \}\)/g, 'sdkMsg');
    const satisfies = new Function('entry', 'type', 'sdkMsg', `return (${condJs});`) as (
      entry: { state: string }, type: string, sdkMsg: Record<string, unknown>,
    ) => boolean;
    assert.equal(
      satisfies({ state: 'background_waiting' }, 'stream_event', { type: 'stream_event', parent_tool_use_id: 'toolu_child_1' }),
      false,
      '反例失败：含 parent_tool_use_id 的 stream_event 不应满足唤醒分支（子代理事件伪唤醒）',
    );
    assert.equal(
      satisfies({ state: 'background_waiting' }, 'assistant', { type: 'assistant', parent_tool_use_id: 'toolu_child_2' }),
      false,
      '反例失败：含 parent_tool_use_id 的 assistant 不应满足唤醒分支（子代理事件伪唤醒）',
    );
    assert.equal(
      satisfies({ state: 'background_waiting' }, 'stream_event', { type: 'stream_event', parent_tool_use_id: null }),
      true,
      '正控失败：parent_tool_use_id=null 的前台 stream_event 应满足唤醒分支（驻留自动续跑被误杀）',
    );
    assert.equal(
      satisfies({ state: 'background_waiting' }, 'system', { type: 'system', subtype: 'init', parent_tool_use_id: null }),
      true,
      '正控失败：system/init 自动续跑应满足唤醒分支（TC05 主链回归）',
    );
    assert.equal(
      satisfies({ state: 'running' }, 'stream_event', { type: 'stream_event', parent_tool_use_id: null }),
      false,
      '正控失败：非驻留态不应满足唤醒分支',
    );
  });

  await check('P8-D10 task_started 收紧 skipTranscript 门：if (taskEvent.taskId && taskEvent.skipTranscript !== true)', async () => {
    // R1-P2-04（round-001 B6 批）：内务任务（skip_transcript=true）原直入 activeBackgroundTasks/
    // activeBackgroundTaskIds/投影镜像，经镜像合并绕过消费端过滤污染面板快照。
    assert.match(
      sdkBackend,
      /if \(taskEvent\.taskId && taskEvent\.skipTranscript !== true\) \{/,
      'task_started 未收紧 skipTranscript 门（内务任务入集合/镜像回归）',
    );
    // 转发不受门：forwardTransient 仍在门之外（瞬态事件照发；窗口含注释与 started 日志块）。
    const gateIdx = sdkBackend.indexOf('if (taskEvent.taskId && taskEvent.skipTranscript !== true) {');
    const seg = sdkBackend.slice(gateIdx - 1200, gateIdx);
    assert.match(seg, /forwardTransient\(sessionId, mainWindow, taskEvent\)/, 'taskEvent 瞬态转发被门波及（面板事件丢失）');
  });

  await check('P8-D11 stopRunningTask 8s 定时器移入 finally：快速 reject 路径同样拆除计时器', async () => {
    // R1-P3-03（round-001 B6 批）：clearTimeout 原在 try 内 await 之后——快速 reject 时被
    // 跳过，8s 计时器句柄残留（超时回调迟到触发虽幂等，句柄/排程泄漏不收口）。
    const fn = topLevelFunction(sdkBackend, 'export async function stopRunningTask');
    assert.ok(fn, '缺 stopRunningTask 函数');
    const clears = fn.match(/clearTimeout\(timer\)/g) ?? [];
    assert.equal(clears.length, 1, `clearTimeout(timer) 应恰 1 处（finally 单点）：${clears.length}`);
    const finIdx = fn.indexOf('} finally {');
    assert.ok(finIdx > -1, '缺 finally 块');
    assert.match(
      fn.slice(finIdx, finIdx + 400),
      /^\} finally \{[\s\S]*?if \(timer\) clearTimeout\(timer\);\s*\}/,
      '缺 finally { if (timer) clearTimeout(timer); } 收口形态',
    );
    // 清理必须位于 catch 之后（finally 与 catch 平级），不得残留 try 内 await 之后的旧清理点。
    const catchIdx = fn.indexOf('} catch (err) {');
    assert.ok(catchIdx > -1 && finIdx > catchIdx, 'finally 不在 catch 之后（形态漂移）');
  });

  console.log('=== P8 · E 组 直测：turn-projection 元数据与终态 + 活跃任务镜像合并（TC16/TC18 刷新恢复面） ===');

  type TpModule = typeof import('../src/main/modules/turn-projection');
  let tpMod: TpModule | null | undefined;
  async function loadTp(): Promise<TpModule | null> {
    if (tpMod === undefined) {
      try { tpMod = await import('../src/main/modules/turn-projection'); }
      catch { tpMod = null; }
    }
    return tpMod;
  }

  await check('P8-TC12(元数据) task_started 补齐 toolUseId/description/taskType/subagentType 元数据', async () => {
    const tp = await loadTp();
    assert.ok(tp, 'turn-projection 模块装载失败');
    tp.reset();
    const gen = tp.noteTurnStarted('sess-p8-meta', 1) ?? 1;
    tp.noteTurnEvent('sess-p8-meta', {
      type: 'system', subtype: 'task_started', taskId: 'task-meta-1',
      toolUseId: 'toolu_abc', description: '整理输出目录', taskType: 'local_agent', subagentType: 'Explore',
    });
    const snap = tp.getSnapshot('sess-p8-meta');
    assert.ok(snap, '快照为空');
    const t = snap.backgroundTasks['task-meta-1'];
    assert.ok(t, 'task_started 未建档');
    assert.equal(t.toolUseId, 'toolu_abc', 'toolUseId 未入投影');
    assert.equal(t.description, '整理输出目录', 'description 未入投影');
    assert.equal(t.taskType, 'local_agent', 'taskType 未入投影');
    assert.equal(t.subagentType, 'Explore', 'subagentType 未入投影');
    assert.equal(typeof t.startedAtServer, 'number', 'startedAtServer 缺失');
    void gen;
  });

  await check('P8-TC13(元数据) task_notification 写终态 status（stopped/completed/failed 三态）', async () => {
    const tp = await loadTp();
    assert.ok(tp, 'turn-projection 模块装载失败');
    tp.reset();
    tp.noteTurnStarted('sess-p8-term', 1);
    tp.noteTurnEvent('sess-p8-term', { type: 'system', subtype: 'task_started', taskId: 'task-term-1' });
    tp.noteTurnEvent('sess-p8-term', { type: 'system', subtype: 'task_notification', taskId: 'task-term-1', status: 'stopped', summary: '手动停止' });
    const snap = tp.getSnapshot('sess-p8-term');
    const t = snap?.backgroundTasks['task-term-1'];
    assert.ok(t, '通知后任务卡丢失');
    assert.equal(t?.status, 'stopped', '终态 status 未写入');
    for (const status of ['completed', 'failed', 'stopped'] as const) {
      tp.reset();
      tp.noteTurnStarted(`sess-p8-term-${status}`, 1);
      tp.noteTurnEvent(`sess-p8-term-${status}`, { type: 'system', subtype: 'task_started', taskId: 'tk' });
      tp.noteTurnEvent(`sess-p8-term-${status}`, { type: 'system', subtype: 'task_notification', taskId: 'tk', status });
      assert.equal(tp.getSnapshot(`sess-p8-term-${status}`)?.backgroundTasks['tk']?.status, status, `${status} 终态未写入`);
    }
  });

  await check('P8-E1 noteSystemEvent 忽略 skipTranscript===true 的内务任务（面板零脏卡）', async () => {
    const tp = await loadTp();
    assert.ok(tp, 'turn-projection 模块装载失败');
    tp.reset();
    tp.noteTurnStarted('sess-p8-skip', 1);
    tp.noteTurnEvent('sess-p8-skip', { type: 'system', subtype: 'task_started', taskId: 'task-internal', skipTranscript: true });
    tp.noteTurnEvent('sess-p8-skip', { type: 'system', subtype: 'task_progress', taskId: 'task-internal', skipTranscript: true });
    const snap = tp.getSnapshot('sess-p8-skip');
    assert.equal(Object.keys(snap?.backgroundTasks ?? {}).length, 0, 'skipTranscript 内务任务进了投影（面板脏卡回归）');
  });

  await check('P8-TC16(刷新恢复) getSnapshot 合并活跃后台任务镜像：background_waiting 超 60s 保留窗后仍还原完整 taskId/toolUseId', async () => {
    const tp = await loadTp();
    assert.ok(tp, 'turn-projection 模块装载失败');
    assert.equal(typeof tp.noteActiveBackgroundTask, 'function', '缺 noteActiveBackgroundTask（sdk-backend 活跃任务镜像写入通道）');
    assert.equal(typeof tp.clearActiveBackgroundTask, 'function', '缺 clearActiveBackgroundTask（终态清口通道）');
    tp.reset();
    // 无投影（60s 保留窗已过）：镜像仍应经 getSnapshot 还原完整元数据。
    tp.noteActiveBackgroundTask('sess-p8-mirror', 'task-m1', { toolUseId: 'toolu_m1', description: '后台整理', taskType: 'local_agent', subagentType: 'general-purpose' });
    let snap = tp.getSnapshot('sess-p8-mirror');
    assert.ok(snap, '仅镜像（无投影）时快照为 null（还原链断裂）');
    const t = snap?.backgroundTasks['task-m1'];
    assert.ok(t, '镜像任务未合并进快照 backgroundTasks');
    assert.equal(t?.taskId, 'task-m1', '镜像合并缺 taskId（还原后无法停止）');
    assert.equal(t?.toolUseId, 'toolu_m1', '镜像合并缺 toolUseId（子 Agent 反查链断裂）');
    assert.equal(t?.description, '后台整理', '镜像合并缺 description');
    // 终态清口后镜像消失（零复活）。
    tp.clearActiveBackgroundTask('sess-p8-mirror', 'task-m1');
    snap = tp.getSnapshot('sess-p8-mirror');
    assert.equal(snap?.backgroundTasks['task-m1'], undefined, 'clearActiveBackgroundTask 后镜像未清（终态复活回归）');
    // 会话级清口：clearSession 一并清镜像（markSessionDeleted 链）。
    tp.noteActiveBackgroundTask('sess-p8-mirror2', 'task-m2', {});
    tp.clearSession('sess-p8-mirror2');
    assert.equal(tp.getSnapshot('sess-p8-mirror2')?.backgroundTasks['task-m2'], undefined, 'clearSession 未清镜像');
  });

  await check('P8-E2 TurnBackgroundTask 类型扩展可选字段：toolUseId/description/taskType/subagentType/status（wiring #12 同步）', async () => {
    assert.match(turnProjectionSrc, /export interface TurnBackgroundTask \{[\s\S]*?toolUseId\?: string/, 'TurnBackgroundTask 缺 toolUseId');
    assert.match(turnProjectionSrc, /export interface TurnBackgroundTask \{[\s\S]*?description\?: string/, '缺 description');
    assert.match(turnProjectionSrc, /export interface TurnBackgroundTask \{[\s\S]*?taskType\?: string/, '缺 taskType');
    assert.match(turnProjectionSrc, /export interface TurnBackgroundTask \{[\s\S]*?subagentType\?: string/, '缺 subagentType');
    assert.match(turnProjectionSrc, /export interface TurnBackgroundTask \{[\s\S]*?status\?: 'completed' \| 'failed' \| 'stopped'/, '缺终态 status');
  });

  console.log('=== P8 · F 组 接线：CHAT_STOP_TASK 四端对齐（TC15/D-10/D-12/TC18/wiring #11） ===');

  await check('P8-F1 IPC_CHANNELS 含 CHAT_STOP_TASK: "chat:stopTask"（紧邻 CHAT_BACKGROUND_TASK）', async () => {
    assert.ok(ipcTypes.includes("CHAT_STOP_TASK: 'chat:stopTask'"), '缺 CHAT_STOP_TASK 常量');
    const bgIdx = ipcTypes.indexOf('CHAT_BACKGROUND_TASK');
    const stopIdx = ipcTypes.indexOf('CHAT_STOP_TASK');
    assert.ok(bgIdx > -1 && stopIdx > bgIdx, 'CHAT_STOP_TASK 未紧邻 CHAT_BACKGROUND_TASK 之后');
  });

  await check('P8-F2 StopRunningTaskErrorCode 五个小写蛇形错误码 + StopRunningTaskResult 联合类型（D-10/D-12）', async () => {
    assert.match(ipcTypes, /export type StopRunningTaskErrorCode =[\s\S]*?'invalid_task_id'[\s\S]*?'bridge_readonly'[\s\S]*?'no_active_session'[\s\S]*?'stop_failed'[\s\S]*?'timeout'/,
      'StopRunningTaskErrorCode 五码漂移');
    assert.match(ipcTypes, /export type StopRunningTaskResult =\s*\| \{ ok: true; alreadyEnded\?: boolean \}\s*\| \{ ok: false; code: StopRunningTaskErrorCode; message: string \};/,
      'StopRunningTaskResult 联合类型形态漂移');
    assert.ok(!/BRIDGE_READONLY|STOP_FAILED|NO_ACTIVE_SESSION|INVALID_TASK_ID/.test(ipcTypes.slice(ipcTypes.indexOf('StopRunningTaskErrorCode'))),
      '出现大写蛇形旧错误码（D-10 双向对齐失败）');
  });

  await check('P8-F3 preload 三件套：头部注释 134 方法 / ClaudeLinkAPI stopRunningTask 成员 / createApi 实现', async () => {
    assert.match(preloadApi, /134 个方法/, 'preload 头部注释方法总数未更新至 134');
    assert.match(preloadApi, /stopRunningTask:\s*\(sessionId: string, taskId: string\)\s*=>\s*Promise<StopRunningTaskResult>;/,
      'ClaudeLinkAPI 缺 stopRunningTask 成员（类型锚定）');
    assert.match(preloadApi, /stopRunningTask: \(sessionId, taskId\)\s*=>\s*ipcRenderer\.invoke\(IPC_CHANNELS\.CHAT_STOP_TASK, sessionId, taskId\)/,
      'createApi 缺 stopRunningTask 实现');
    assert.match(preloadApi, /export interface TurnBackgroundTaskView \{[\s\S]*?toolUseId\?: string/, 'TurnBackgroundTaskView 镜像缺 toolUseId');
    assert.match(preloadApi, /export interface TurnBackgroundTaskView \{[\s\S]*?status\?: 'completed' \| 'failed' \| 'stopped'/, 'TurnBackgroundTaskView 镜像缺终态 status');
  });

  await check('P8-F4 web-bridge WEB_CHANNEL_TABLE 含 stopRunningTask 键（134 键集，值直引 CHAT_STOP_TASK）', async () => {
    assert.ok(webBridge.includes('stopRunningTask: IPC_CHANNELS.CHAT_STOP_TASK'), 'web-bridge 缺 stopRunningTask 表项（网页端停止通道漏映射必红）');
  });

  await check('P8-F5 ipc-handlers 注册 CHAT_STOP_TASK（regInvokeHandler 累计 104）+ 空参校验 + 委托 stopRunningTask', async () => {
    assert.match(ipcHandlers, /regInvokeHandler\(IPC_CHANNELS\.CHAT_STOP_TASK/, '缺 CHAT_STOP_TASK 注册');
    const handlerSeg = ipcHandlers.slice(ipcHandlers.indexOf('regInvokeHandler(IPC_CHANNELS.CHAT_STOP_TASK'));
    assert.match(handlerSeg, /stopRunningTask\(sessionId, taskId\)/, 'handler 未委托 stopRunningTask');
    assert.match(handlerSeg, /无效的会话标识/, '缺 sessionId 空校验文案');
    assert.match(handlerSeg, /无效的任务标识/, '缺 taskId 空校验文案');
    const total = (ipcHandlers.match(/regInvokeHandler\(/g) ?? []).length;
    assert.equal(total, 104, `regInvokeHandler( 计数漂移：${total} ≠ 104（wiring #11 终态）`);
  });

  await check('P8-TC11/D-10 桥接只读后端纵深拦截：bridgeBindingList().some 命中即返 { ok:false, code:"bridge_readonly", 固定文案 }', async () => {
    const handlerSeg = ipcHandlers.slice(ipcHandlers.indexOf('regInvokeHandler(IPC_CHANNELS.CHAT_STOP_TASK'));
    assert.match(handlerSeg, /bridgeBindingList\(\)\.some\(\(b\) => b\.sessionId === sessionId\)/, '缺桥接绑定拦截判定');
    assert.match(handlerSeg, /code: 'bridge_readonly'/, '缺 bridge_readonly 错误码');
    assert.match(handlerSeg, /'桥接会话在桌面端为只读'/, '缺 D-10 固定文案');
    const idxSome = handlerSeg.indexOf('bridgeBindingList().some');
    const idxDelegate = handlerSeg.indexOf('stopRunningTask(sessionId, taskId)');
    assert.ok(idxSome > -1 && idxDelegate > idxSome, '桥接拦截未前置于委托（纵深顺序错误）');
  });

  await check('P8-TC18(恢复面) applyRuntimeSnapshot 回填 toolUseId/description/taskType/subagentType + 终态 status（防刷新复活）', async () => {
    const seg = indentedBlock(sessionStoreSrc, 'applyRuntimeSnapshot(snap: TurnProjectionSnapshotView, seqSnapshot?: Record<string, number>)');
    assert.ok(seg, '缺 applyRuntimeSnapshot');
    assert.match(seg, /toolUseId/, '快照水合未回填 toolUseId');
    assert.match(seg, /description/, '快照水合未回填 description');
    assert.match(seg, /taskType/, '快照水合未回填 taskType');
    assert.match(seg, /subagentType/, '快照水合未回填 subagentType');
    assert.match(seg, /status/, '快照水合未回填终态 status（已停止任务被误还原运行中）');
  });

  console.log('=== P8 · H 组 行为直测：真实 sdk-backend seam（孤儿清口 / 内务过滤 / 单任务停止状态机） ===');
  // R1-P2-17（P8 状态机直测）+ R1-P1-04 行为面：脚本型假 query 驱动真实 runQuery /
  // stopRunningTask / killProcess / runQuery finally（形态对齐 tdd-late-event-generation-guard-verify.ts）。
  {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const sdk = require('../src/main/modules/sdk-backend') as Record<string, (...args: unknown[]) => unknown> & {
      __setSdkQueryFactoryForTest: (f: unknown) => void;
      stopRunningTask: (sid: string, taskId: string) => Promise<{ ok: boolean; alreadyEnded?: boolean; code?: string; message?: string }>;
    };
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { saveConfig } = require('../src/main/modules/config-manager') as { saveConfig: (c: Record<string, unknown>) => void };
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { initPushBus, setWebPushSink } = require('../src/main/modules/push-bus') as {
      initPushBus: (getWin: () => unknown) => void;
      setWebPushSink: (sink: (channel: string, args: unknown[]) => void) => void;
    };
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const tpH = require('../src/main/modules/turn-projection') as {
      getSnapshot: (sid: string) => {
        backgroundTasks: Record<string, Record<string, unknown>>;
        /** R3-P1-01：空等窗前置（residing:true 在册）与收口后严格 null 的断言面。 */
        backgroundResiding?: boolean;
      } | null;
    };
    saveConfig({ cliPath: process.execPath, queueEnabled: true });
    initPushBus(() => p8DummyWin);
    setWebPushSink((channel, args) => {
      if (channel !== 'chat:event') return;
      const payload = (Array.isArray(args) ? args[0] : args) as { sessionId?: string; event?: Record<string, unknown> } | undefined;
      if (!payload) return;
      p8ChatEvents.push({ sessionId: payload.sessionId, ...(payload.event ?? payload) });
    });
    type P8Session = { id: string };
    const eventsFor = (snap: number, sid: string): Array<Record<string, unknown>> =>
      p8ChatEvents.slice(snap).filter((e) => e.sessionId === sid);

    /** FF-01：确定性就绪等待——轮询 sdk 可观察的 running entry（fake query 起跑真实信号），
     *  有界超时（默认 5s，10ms 轮询）替代固定 250ms 播种。超时即抛（保留「entry 未 running」
     *  诊断语义），不再用固定时钟假定启动完成，消除 355 卷链第 349 卷偶发红。 */
    async function waitForRunningEntry(sid: string, label: string, timeoutMs = 5000): Promise<void> {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (sdk.getRunningEntry(sid)) return;
        await p8Sleep(10);
      }
      assert.fail(`${label}播种失败：等待 ${timeoutMs}ms 后 entry 仍未 running（真实就绪信号超时）`);
    }
    /** FF-01：确定性完成等待——轮询 push-bus 事件流匹配条件（完成信号真实可观察），
     *  有界超时替代固定 400ms 完成等待；超时保留诊断信息，主场景/对照组断言原样保留。 */
    async function waitForEvents(predicate: (evs: Array<Record<string, unknown>>) => boolean, label: string, timeoutMs = 5000): Promise<void> {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (predicate(p8ChatEvents)) return;
        await p8Sleep(10);
      }
      assert.fail(`${label}完成信号超时（${timeoutMs}ms）：${JSON.stringify(p8ChatEvents.slice(-8).map((e) => `${String(e.sessionId)}/${String(e.type)}/${String(e.subtype ?? '')}`))}`);
    }

    /** 播种 background_waiting 驻留会话：task_started（在册）→ result（转驻留后挂起监听）。 */
    async function seedResident(tag: string, taskId: string, toolUseId: string): Promise<{ sid: string; q: P8Query; session: P8Session }> {
      const session = p8SessionRepoStub.createSession(tag, 'sonnet', null) as P8Session;
      const q = makeP8Query({
        started: [{ type: 'system', subtype: 'task_started', task_id: taskId, tool_use_id: toolUseId, task_type: 'local_agent', subagent_type: 'Explore' }],
        holdBeforeResult: true,
        result: P8_RAW_RESULT_SUCCESS,
      });
      sdk.__setSdkQueryFactoryForTest(async () => q as never);
      sdk.spawnForChat(session.id as string, p8DummyWin, { userCommandText: `${tag} 首问` });
      sdk.sendMessage(session.id as string, `${tag} 首问`);
      sdk.noteTurnStartedAndEmit(session.id as string);
      await p8Sleep(250);
      q.openGate();
      await p8Sleep(350);
      return { sid: session.id as string, q, session };
    }

    /** 播种变体：自定义假 query 计划（如 endGate 驻留期流干净结束形态）。 */
    async function seedResidentWithPlan(
      tag: string,
      taskId: string,
      toolUseId: string,
      extra: { endGate?: boolean },
    ): Promise<{ sid: string; q: P8Query; session: P8Session }> {
      const session = p8SessionRepoStub.createSession(tag, 'sonnet', null) as P8Session;
      const q = makeP8Query({
        started: [{ type: 'system', subtype: 'task_started', task_id: taskId, tool_use_id: toolUseId, task_type: 'local_agent', subagent_type: 'Explore' }],
        holdBeforeResult: true,
        result: P8_RAW_RESULT_SUCCESS,
        ...extra,
      });
      sdk.__setSdkQueryFactoryForTest(async () => q as never);
      sdk.spawnForChat(session.id as string, p8DummyWin, { userCommandText: `${tag} 首问` });
      sdk.sendMessage(session.id as string, `${tag} 首问`);
      sdk.noteTurnStartedAndEmit(session.id as string);
      await p8Sleep(250);
      q.openGate();
      await p8Sleep(350);
      return { sid: session.id as string, q, session };
    }

    await check('P8-H1 stopRunningTask 放行 background_waiting：调 query.stopTask(taskId) 返 ok:true，零连坐（驻留与活跃集原样）', async () => {
      const { sid, q } = await seedResident('p8-h1', 'task-h1', 'toolu-h1');
      try {
        assert.ok(sdk.getResidingBackgroundEntry(sid as never), '播种失败：未进 background_waiting 驻留态');
        const r = await sdk.stopRunningTask(sid as never, 'task-h1');
        assert.equal(r.ok, true, `background_waiting 驻留放行失败：${JSON.stringify(r)}`);
        assert.deepEqual(q.stopTaskCalls, ['task-h1'], `stopTask 调用漂移：${JSON.stringify(q.stopTaskCalls)}`);
        // 零连坐：ok:true 只代表请求受理——驻留 entry 与活跃集保持原样（等 task_notification 收口）。
        assert.ok(sdk.getResidingBackgroundEntry(sid as never), '停止单任务连坐杀驻留进程（回归）');
        assert.equal(sdk.hasActiveBackgroundTasks(sid as never), true, '停止单任务连坐清活跃集（回归）');
      } finally {
        q.fail(new Error('h1 cleanup'));
        await p8Sleep(120);
      }
    });

    await check('P8-H2 alreadyEnded 幂等：不在活跃集的 taskId 返 { ok:true, alreadyEnded:true } 且不触 query.stopTask', async () => {
      const { sid, q } = await seedResident('p8-h2', 'task-h2', 'toolu-h2');
      try {
        const r = await sdk.stopRunningTask(sid as never, 'task-not-active');
        assert.equal(r.ok, true, `幂等路 ok 漂移：${JSON.stringify(r)}`);
        assert.equal(r.alreadyEnded, true, `幂等路 alreadyEnded 漂移：${JSON.stringify(r)}`);
        assert.deepEqual(q.stopTaskCalls, [], '幂等路触发了真实 query.stopTask（回归）');
      } finally {
        q.fail(new Error('h2 cleanup'));
        await p8Sleep(120);
      }
    });

    await check('P8-H3 同任务并发去重：在飞 Promise 复用，query.stopTask 恰调一次', async () => {
      const { sid, q } = await seedResident('p8-h3', 'task-h3', 'toolu-h3');
      try {
        q.setStopTaskMode('hang');
        const pA = sdk.stopRunningTask(sid as never, 'task-h3');
        const pB = sdk.stopRunningTask(sid as never, 'task-h3');
        await p8Sleep(120);
        assert.deepEqual(q.stopTaskCalls, ['task-h3'], `并发去重失效（stopTask 被调 ${q.stopTaskCalls.length} 次）`);
        q.releaseStopTask();
        const [rA, rB] = await Promise.all([pA, pB]);
        assert.equal(rA.ok, true, `hang 释放后 A 未 ok：${JSON.stringify(rA)}`);
        assert.deepEqual(rB, rA, '并发去重两路返回不同 Promise 结果');
      } finally {
        q.fail(new Error('h3 cleanup'));
        await p8Sleep(120);
      }
    });

    await check('P8-H4 8s 超时返 timeout 且不伪造删活跃集：驻留与快照原样（零连坐，真实时钟）', async () => {
      // keep-alive：生产 timer.unref?.() 不撑事件循环（P8-D1 契约），等待窗内必须持有一个
      // referenced 句柄，否则 Node 循环排空即静默 exit 0（假绿——总结行都不打印）。
      const keepAlive = setTimeout(() => undefined, 15_000);
      const { sid, q } = await seedResident('p8-h4', 'task-h4', 'toolu-h4');
      try {
        q.setStopTaskMode('hang');
        const p = sdk.stopRunningTask(sid as never, 'task-h4');
        const r = await p;
        assert.equal(r.ok, false, `超时未返 ok:false：${JSON.stringify(r)}`);
        assert.equal(r.code, 'timeout', `超时错误码漂移：${JSON.stringify(r)}`);
        // D-12 铁律：超时绝不伪造删活跃集（允许重试），驻留态不动。
        assert.equal(sdk.hasActiveBackgroundTasks(sid as never), true, '超时伪造删活跃集（D-12 回归）');
        assert.ok(sdk.getResidingBackgroundEntry(sid as never), '超时连坐解驻留（回归）');
        const snap = sdk.getActiveBackgroundTaskSnapshot(sid as never) as Array<Record<string, unknown>> | null;
        assert.equal(Array.isArray(snap) && snap.length, 1, '活跃快照漂移（超时后应仍含 task-h4）');
        q.releaseStopTask();
      } finally {
        clearTimeout(keepAlive);
        q.fail(new Error('h4 cleanup'));
        await p8Sleep(120);
      }
    });

    await check('P8-H5 killProcess 收口孤儿：settle 合成 stopped 终态 + 驻留解除广播 + 活跃集归零（不提前 clear）', async () => {
      const { sid, q } = await seedResident('p8-h5', 'task-h5', 'toolu-h5');
      const snap = p8ChatEvents.length;
      sdk.killProcess(sid as never, 'session_cleanup', p8DummyWin);
      await p8Sleep(150);
      const ev = eventsFor(snap, sid);
      try {
        assert.ok(
          ev.some((e) => e.subtype === 'task_notification' && e.taskId === 'task-h5' && e.status === 'stopped'),
          `kill 后无合成 stopped 终态（孤儿清口死代码回归）：${JSON.stringify(ev.map((e) => `${String(e.type)}/${String(e.subtype)}`))}`,
        );
        assert.ok(
          ev.some((e) => e.type === 'background_residency_changed' && e.residing === false),
          'kill 后无驻留解除广播（投影驻留泄漏）',
        );
        assert.equal(sdk.hasActiveBackgroundTasks(sid as never), false, 'kill 后活跃集未清（僵尸停止按钮）');
        assert.equal(sdk.getActiveBackgroundTaskSnapshot(sid as never), null, 'kill 后 entry 快照未删（镜像泄漏复活）');
      } finally {
        q.fail(new Error('h5 cleanup'));
        await p8Sleep(120);
      }
    });

    await check('P8-H6 驻留期流干净结束（CLI 退出形态）：runQuery finally 收口孤儿恰一次（合成 stopped + 驻留解除 + 活跃集归零）', async () => {
      // R1-P1-04 场景②回归守护：驻留期 CLI 进程退出（流干净完成、零异常）→ for-await 正常
      // 结束进 finally——孤儿必须在此收口且恰一次（无条件 settle 幂等早退零双发）。
      // 红面申报：旧行为下一切到 finally 的路径均已经 emitExit 翻转 state（门为死代码，实际
      // 不可达漏收形态——逐路径推演见实施报告），本用例对修复前后均绿，红面由 D9 结构钉承载
      //（对齐 tdd-late-event-generation-guard-verify.ts 的「红面结构钉承载」先例）。
      const { sid, q } = await seedResidentWithPlan('p8-h6', 'task-h6', 'toolu-h6', { endGate: true });
      const snap = p8ChatEvents.length;
      q.endStream();
      await p8Sleep(300);
      const ev = eventsFor(snap, sid);
      try {
        const stoppedCount = ev.filter((e) => e.subtype === 'task_notification' && e.taskId === 'task-h6' && e.status === 'stopped').length;
        assert.equal(stoppedCount, 1, `驻留流干净结束后合成 stopped 应恰 1 次：${stoppedCount}`);
        assert.ok(
          ev.some((e) => e.type === 'background_residency_changed' && e.residing === false),
          '驻留流干净结束后无驻留解除广播（镜像泄漏）',
        );
        assert.equal(sdk.hasActiveBackgroundTasks(sid as never), false, '驻留流干净结束后活跃集未清（僵尸任务卡）');
        q.fail(new Error('no-op mark')); // 生成器已自然收尾，fail 仅标记（防悬挂 rejection）
        await p8Sleep(80);
      } finally {
        await p8Sleep(60);
      }
    });

    await check('P8-H6b background_waiting 下流抛错进 finally：收口孤儿不双发（回归守护——emitExit 翻 finished 旧路径保持）', async () => {
      const { sid, q } = await seedResident('p8-h6b', 'task-h6b', 'toolu-h6b');
      const snap = p8ChatEvents.length;
      q.fail(new Error('cli crash'));
      await p8Sleep(300);
      const ev = eventsFor(snap, sid);
      const stoppedCount = ev.filter((e) => e.subtype === 'task_notification' && e.taskId === 'task-h6b' && e.status === 'stopped').length;
      try {
        assert.equal(stoppedCount, 1, `抛错路径合成 stopped 应恰 1 次：${stoppedCount}`);
        assert.ok(
          ev.some((e) => e.type === 'background_residency_changed' && e.residing === false),
          '抛错路径无驻留解除广播',
        );
        assert.equal(sdk.hasActiveBackgroundTasks(sid as never), false, '抛错路径活跃集未清');
      } finally {
        await p8Sleep(60);
      }
    });

    await check('P8-H7 skipTranscript 内务任务不入集合/镜像：活跃快照空、投影镜像无建档、result 照常收尾不误驻留', async () => {
      const session = p8SessionRepoStub.createSession('p8-h7', 'sonnet', null) as P8Session;
      const q = makeP8Query({
        started: [{ type: 'system', subtype: 'task_started', task_id: 'task-h7', tool_use_id: 'toolu-h7', skip_transcript: true }],
        holdBeforeResult: true,
        result: P8_RAW_RESULT_SUCCESS,
      });
      sdk.__setSdkQueryFactoryForTest(async () => q as never);
      sdk.spawnForChat(session.id as string, p8DummyWin, { userCommandText: 'p8-h7 首问' });
      sdk.sendMessage(session.id as string, 'p8-h7 首问');
      sdk.noteTurnStartedAndEmit(session.id as string);
      try {
        await p8Sleep(300);
        const midSnap = sdk.getActiveBackgroundTaskSnapshot(session.id as never) as Array<Record<string, unknown>> | null;
        assert.deepEqual(midSnap, [], `内务任务入了活跃快照（R1-P2-04 回归）：${JSON.stringify(midSnap)}`);
        assert.equal(sdk.hasActiveBackgroundTasks(session.id as never), false, '内务任务入了活跃集（误拖驻留）');
        const projSnap = tpH.getSnapshot(session.id as string);
        assert.equal(
          projSnap?.backgroundTasks?.['task-h7'], undefined,
          '内务任务进了投影镜像（绕过消费端过滤污染面板快照）',
        );
        q.openGate();
        await p8Sleep(350);
        // 集合为空 → result 正常收尾（deleteEntry），绝不误入 background_waiting。
        assert.ok(!sdk.getResidingBackgroundEntry(session.id as never), '内务任务误拖会话进驻留态');
        assert.equal(sdk.getActiveBackgroundTaskSnapshot(session.id as never), null, '收尾后 entry 未删（泄漏）');
      } finally {
        q.fail(new Error('h7 cleanup'));
        await p8Sleep(80);
      }
    });

    await check('P8-R2·BE-P1-04 驻留空等收口投影零残留：background_waiting 下末任务 task_notification 归零 → 3s 空等收口（idleCloseTimer → armAfterBackgroundIdle → killProcess("session_cleanup") → settle）→ turn-projection.getSnapshot 返回 null（绝非 backgroundResiding:true）+ 四集合零残留；含空等窗内 killProcess 分支', async () => {
      // R2-BE-P1-04（round-002）：settleOrphanedBackgroundTasks 旧早退门只看 activeBackgroundTaskIds
      // ——纯驻留空等态（任务已归零）读到空集直接 return，noteBackgroundResidency(false) 永不
      // 落地 → 投影残留幽灵 backgroundResiding:true，getSnapshot 判否失效。两场景全覆盖：
      // 场景 A = 空等窗内（3s 到期前）killProcess 分支；场景 B = 3s 空等自然到期收口链。
      // 两场景均不调 noteTurnStartedAndEmit（零前台投影注册）——「无投影 + 附着态全清 ⇒
      // getSnapshot 严格 null」的附着态判定面才可断言（有投影时收口断言会被 60s 终态保留窗干扰）。
      // ── 场景 A：空等窗内 killProcess（settle 早退门放宽的直接行为面）──
      {
        const session = p8SessionRepoStub.createSession('p8-r2be04a', 'sonnet', null) as { id: string };
        const q = makeP8Query({
          started: [{ type: 'system', subtype: 'task_started', task_id: 'task-r2be04a', tool_use_id: 'toolu-r2be04a', task_type: 'local_agent', subagent_type: 'Explore' }],
          holdBeforeResult: true,
          result: P8_RAW_RESULT_SUCCESS,
          afterResult: [{ type: 'system', subtype: 'task_notification', task_id: 'task-r2be04a', tool_use_id: 'toolu-r2be04a', status: 'completed' }],
        });
        sdk.__setSdkQueryFactoryForTest(async () => q as never);
        sdk.spawnForChat(session.id as string, p8DummyWin, { userCommandText: 'p8-r2be04a 首问' });
        sdk.sendMessage(session.id as string, 'p8-r2be04a 首问');
        await p8Sleep(250);
        q.openGate();
        await p8Sleep(350);
        try {
          assert.ok(sdk.getResidingBackgroundEntry(session.id as never), '场景A播种失败：未进 background_waiting');
          // A3 同步：空等窗内驻留态谓词为 true（扩展面）；四集合归零由下方 snapshot/entry 断言承载。
          assert.equal(sdk.hasActiveBackgroundTasks(session.id as never), true, '场景A：空等窗驻留态未被 hasActiveBackgroundTasks 覆盖（A3 扩展面）');
          // 空等窗内 kill：任务集已归零但驻留态仍在——旧门此处直接 return（残留幽灵驻留投影）。
          sdk.killProcess(session.id as never, 'session_cleanup', p8DummyWin);
          await p8Sleep(150);
          const snapA = tpH.getSnapshot(session.id as string);
          assert.equal(snapA, null, `场景A：空等窗内 kill 后投影非 null（幽灵 backgroundResiding 残留）：${JSON.stringify(snapA)}`);
          assert.equal(sdk.hasActiveBackgroundTasks(session.id as never), false, '场景A：kill 后 activeBackgroundTaskIds 残留（四集合收口缺失——kill 后驻留已解除，谓词归 false）');
          assert.equal(sdk.getActiveBackgroundTaskSnapshot(session.id as never), null, '场景A：kill 后 activeBackgroundTasks/entry 快照残留');
          assert.ok(!sdk.getResidingBackgroundEntry(session.id as never), '场景A：kill 后驻留 entry 残留');
        } finally {
          q.fail(new Error('r2be04a cleanup'));
          await p8Sleep(120);
        }
      }
      // ── 场景 B：3s 空等自然到期收口（idleCloseTimer → armAfterBackgroundIdle 链）──
      {
        const snapEv = p8ChatEvents.length;
        const session = p8SessionRepoStub.createSession('p8-r2be04b', 'sonnet', null) as { id: string };
        const q = makeP8Query({
          started: [{ type: 'system', subtype: 'task_started', task_id: 'task-r2be04b', tool_use_id: 'toolu-r2be04b', task_type: 'local_agent', subagent_type: 'Explore' }],
          holdBeforeResult: true,
          result: P8_RAW_RESULT_SUCCESS,
          afterResult: [{ type: 'system', subtype: 'task_notification', task_id: 'task-r2be04b', tool_use_id: 'toolu-r2be04b', status: 'completed' }],
        });
        sdk.__setSdkQueryFactoryForTest(async () => q as never);
        sdk.spawnForChat(session.id as string, p8DummyWin, { userCommandText: 'p8-r2be04b 首问' });
        sdk.sendMessage(session.id as string, 'p8-r2be04b 首问');
        await p8Sleep(250);
        q.openGate();
        await p8Sleep(350);
        try {
          assert.ok(sdk.getResidingBackgroundEntry(session.id as never), '场景B播种失败：未进 background_waiting');
          // A3 同步（D9/R4）：hasActiveBackgroundTasks 已扩展覆盖 background_waiting 驻留态——
          // 末任务通知归零但仍在空等窗时谓词为 true（等待唤醒面），驻留收口后才归 false。
          assert.equal(sdk.hasActiveBackgroundTasks(session.id as never), true, '场景B：空等窗驻留态未被 hasActiveBackgroundTasks 覆盖（A3 扩展面）');
          // A3 同步：3000ms → 10_000ms 空等窗（BACKGROUND_IDLE_CLOSE_MS）。附验 3600ms 时
          // 仍在驻留（钉住 10s 窗下限——3s 旧窗必假），再等至 10_600ms 断言已优雅收口。
          await p8Sleep(3600);
          assert.ok(sdk.getResidingBackgroundEntry(session.id as never), '场景B：3600ms 即收口（10s 空等窗被改小回归）');
          await p8Sleep(7000);
          const snapB = tpH.getSnapshot(session.id as string);
          assert.equal(snapB, null, `场景B：10s 空等收口后投影非 null（getSnapshot 应返 null，绝非 backgroundResiding:true）：${JSON.stringify(snapB)}`);
          const ev = eventsFor(snapEv, session.id as string);
          assert.ok(
            ev.some((e) => e.type === 'background_residency_changed' && e.residing === false),
            `场景B：空等收口无驻留解除广播（settle 统一推送缺失）：${JSON.stringify(ev.map((e) => `${String(e.type)}/${String(e.subtype)}`))}`,
          );
          assert.equal(sdk.hasActiveBackgroundTasks(session.id as never), false, '场景B：收口后 activeBackgroundTaskIds 残留（四集合收口缺失）');
          assert.equal(sdk.getActiveBackgroundTaskSnapshot(session.id as never), null, '场景B：收口后 activeBackgroundTasks/entry 快照残留');
          assert.ok(!sdk.getResidingBackgroundEntry(session.id as never), '场景B：收口后驻留 entry 残留');
        } finally {
          q.fail(new Error('r2be04b cleanup'));
          await p8Sleep(120);
        }
      }
    });

    // ── R3-P1-01（round-003）：3s 空等窗内收口的投影残留（R2-BE-P1-04 的同根残余面）──
    // R2 放宽后的 settleOrphanedBackgroundTasks 早退门只认 state==='background_waiting' 与三集合。
    // 空等窗内末任务 task_notification 已把集合清零、并向注册表写入 {residing:true,[],[]}；此时若
    // 流经 emitExit 收尾（两段式 killProcess('user') 的 interrupt→流优雅结束/抛错；或 CLI 自然
    // EOF/崩溃），emitExit 先于 runQuery finally 把 state 翻成 'finished' → finally 的 settle 读到
    // 「非驻留 + 三集合空」直接早退；迟到 finishKill 又因 wasCurrent===false 跳过 settle →
    // background_residency_changed(residing:false) 与 noteBackgroundResidency(false) 双双不落地，
    // turn-projection 注册表永久滞留 residing:true、getSnapshot(sid) 永远非 null。
    // 共用播种（对齐上方 R2 场景 A/B）：task_started → result（转驻留）→ 末任务 task_notification
    //（集合归零 + 注册留 residing:true + 3000ms idleCloseTimer 计时中）；不调 noteTurnStartedAndEmit
    //（零前台投影注册）——getSnapshot 才能严格判 null。
    async function seedIdleWindowResident(
      tag: string,
      plan: { endGate?: boolean; interruptEndsStream?: 'eof' | 'throw' },
    ): Promise<{ sid: string; q: P8Query }> {
      const session = p8SessionRepoStub.createSession(tag, 'sonnet', null) as P8Session;
      const taskId = `task-${tag}`;
      const toolUseId = `toolu-${tag}`;
      const q = makeP8Query({
        started: [{ type: 'system', subtype: 'task_started', task_id: taskId, tool_use_id: toolUseId, task_type: 'local_agent', subagent_type: 'Explore' }],
        holdBeforeResult: true,
        result: P8_RAW_RESULT_SUCCESS,
        afterResult: [{ type: 'system', subtype: 'task_notification', task_id: taskId, tool_use_id: toolUseId, status: 'completed' }],
        ...plan,
      });
      sdk.__setSdkQueryFactoryForTest(async () => q as never);
      sdk.spawnForChat(session.id as string, p8DummyWin, { userCommandText: `${tag} 首问` });
      sdk.sendMessage(session.id as string, `${tag} 首问`);
      await p8Sleep(250);
      q.openGate();
      await p8Sleep(350);
      return { sid: session.id as string, q };
    }

    /** R3-P1-01 子场景执行器：播种 → 空等窗前置断言 → 触发动作 → 落定 → 严格收口断言。
     *  返回 null＝通过；返回字符串＝失败信息汇总（调用方汇总后断言——同卷各子场景、各断言的
     *  失败证据一次给全，不因首个失败吞掉后续）。子场景必须串行（__setSdkQueryFactoryForTest
     *  为模块级单例）。 */
    async function runR3IdleWindowScenario(opts: {
      label: string;
      tag: string;
      plan?: { endGate?: boolean; interruptEndsStream?: 'eof' | 'throw' };
      act: (sid: string, q: P8Query) => void | Promise<void>;
      /** act 返回后的落定等待（微任务、exited 兑现、迟到 finishKill / runQuery finally 收口）。 */
      settleMs: number;
    }): Promise<string | null> {
      let q: P8Query | null = null;
      try {
        const seeded = await seedIdleWindowResident(opts.tag, opts.plan ?? {});
        q = seeded.q;
        const { sid } = seeded;
        // 前置：正处 3s 空等窗（驻留 entry 在位 + 空等计时器在计 + 任务集已归零）且注册表留 residing:true。
        const entry = sdk.getResidingBackgroundEntry(sid as never) as { idleCloseTimer?: unknown } | null;
        assert.ok(entry, `${opts.label}播种失败：未进 background_waiting`);
        assert.ok(entry.idleCloseTimer, `${opts.label}前置断裂：3000ms idleCloseTimer 未在计（不在 3s 空等窗形态）`);
        // A3 同步：空等窗内驻留态谓词为 true（扩展面）；四集合归零由 getActiveBackgroundTaskSnapshot 断言承载。
        assert.equal(sdk.hasActiveBackgroundTasks(sid as never), true, `${opts.label}：空等窗驻留态未被 hasActiveBackgroundTasks 覆盖（A3 扩展面）`);
        assert.equal(
          tpH.getSnapshot(sid)?.backgroundResiding,
          true,
          `${opts.label}前置断裂：投影注册表未留 residing:true（用例未走到缺陷路径）`,
        );
        const snap = p8ChatEvents.length;
        await opts.act(sid, seeded.q);
        await p8Sleep(opts.settleMs);
        // 严格收口四断言逐条执行、失败全部收集（一次给全证据：投影残留 / 广播缺失或双发 /
        // entry 与快照残留）——任一条不过即该子场景失败。
        const faults: string[] = [];
        const softly = (fn: () => void): void => {
          try {
            fn();
          } catch (e) {
            faults.push((e as Error).message.split('\n')[0]);
          }
        };
        const after = tpH.getSnapshot(sid);
        softly(() => assert.equal(
          after,
          null,
          `${opts.label}：收口后投影非 null（backgroundResiding:${after?.backgroundResiding} 永久滞留，应严格 null）`,
        ));
        const evs = eventsFor(snap, sid);
        const offCount = evs.filter((e) => e.type === 'background_residency_changed' && e.residing === false).length;
        softly(() => assert.equal(
          offCount,
          1,
          `${opts.label}：background_residency_changed(residing:false) 应恰 1 次，实得 ${offCount}：${JSON.stringify(evs.map((e) => `${String(e.type)}/${String(e.subtype ?? '')}`))}`,
        ));
        softly(() => assert.ok(!sdk.getResidingBackgroundEntry(sid as never), `${opts.label}：收口后驻留 entry 残留`));
        softly(() => assert.equal(sdk.getActiveBackgroundTaskSnapshot(sid as never), null, `${opts.label}：收口后 entry 快照残留`));
        return faults.length > 0 ? faults.join('；') : null;
      } catch (e) {
        return (e as Error).message.split('\n')[0];
      } finally {
        q?.fail(new Error(`${opts.tag} cleanup`));
        await p8Sleep(120);
      }
    }

    await check('P8-R3·BE-P1-04 场景C 3s 空等窗内 killProcess(\'user\') 两段式优雅收口：C1 interrupt→流优雅收口 / C2 interrupt→流抛错，均严格 getSnapshot(sid)===null 且恰 1 次 background_residency_changed(residing:false)', async () => {
      // 路径 A：killProcess('user') 两段式（entry.forceKill=finishKill，IIFE 内 query.interrupt()）——
      // mock 流优雅结束（C1）或抛错（C2）→ runQuery 流末 / catch 内的 emitExit 先把 state 翻成
      // 'finished' → finally 的 settle 早退 → deleteEntry → 迟到 finishKill 因 wasCurrent===false
      // 跳过 settle。旧实现：注册表永久 residing:true（getSnapshot 非 null）、residing:false 广播 0 次。
      const problems: Array<string | null> = [];
      problems.push(await runR3IdleWindowScenario({
        label: 'C1', tag: 'p8-r3c1',
        plan: { endGate: true, interruptEndsStream: 'eof' },
        act: (sid) => { sdk.killProcess(sid, 'user', p8DummyWin); },
        settleMs: 400,
      }));
      problems.push(await runR3IdleWindowScenario({
        label: 'C2', tag: 'p8-r3c2',
        plan: { interruptEndsStream: 'throw' },
        act: (sid) => { sdk.killProcess(sid, 'user', p8DummyWin); },
        settleMs: 400,
      }));
      const failed = problems.filter((p): p is string => p !== null);
      assert.deepEqual(failed, [], failed.join('；') || JSON.stringify(failed));
    });

    await check('P8-R3·BE-P1-04 场景D 3s 空等窗内 CLI 自然退出（不调 killProcess）：D1 自然 EOF / D2 崩溃抛错，均严格 getSnapshot(sid)===null 且恰 1 次 background_residency_changed(residing:false)', async () => {
      // 路径 B：空等窗内 CLI 自然 EOF（D1：流干净结束）或崩溃抛错（D2）——全程不经 killProcess；
      // runQuery 流末 emitExit(null) / catch 内 emitExit(1) 先翻 'finished'，finally 的 settle 早退。
      const problems: Array<string | null> = [];
      problems.push(await runR3IdleWindowScenario({
        label: 'D1', tag: 'p8-r3d1',
        plan: { endGate: true },
        act: (_sid, q) => { q.endStream(); },
        settleMs: 400,
      }));
      problems.push(await runR3IdleWindowScenario({
        label: 'D2', tag: 'p8-r3d2',
        act: (_sid, q) => { q.fail(new Error('cli crash')); },
        settleMs: 400,
      }));
      const failed = problems.filter((p): p is string => p !== null);
      assert.deepEqual(failed, [], failed.join('；') || JSON.stringify(failed));
    });

    await check('P8-R3·BE-P1-04 场景E 幂等守护：空等窗内 killProcess(\'session_cleanup\') 直杀 → finishKill(wasCurrent) 收口 + 迟到 runQuery finally 双调，background_residency_changed(residing:false) 恰 1 次（绝不双发）', async () => {
      // 回归守护（修复前后均应绿——R3-P1-01 给 settle 早退门新增 residingNotified 闩并就地复位，
      // 「恰 1 次」钉死双调面绝不双发）：session_cleanup 走 else 直杀分支，finishKill 同步执行，
      // wasCurrent===true → settle 收口发出第 1 次 residing:false 并清四集合、移除 entry；随后 mock
      // 流抛错进 runQuery catch 的 !isCurrentEntry 分支 → emitExit → finally 再调 settle：entry.state
      // 已为 'aborting'、三集合已空、闩已复位 → 幂等早退。
      const problem = await runR3IdleWindowScenario({
        label: 'E', tag: 'p8-r3e',
        act: async (sid, q) => {
          sdk.killProcess(sid, 'session_cleanup', p8DummyWin);
          await p8Sleep(150);
          q.fail(new Error('cleanup'));
        },
        settleMs: 200,
      });
      assert.equal(problem, null, problem ?? undefined);
    });

    await check('P8-R3·D10 residingNotified 闩结构钉（防回潮）', () => {
      // 纯源码结构断言：行为用例（场景 C/D）只在真实 seam 下抓收口结果；闩的置位/镜像/复位读写点
      // 任一回潮（漏置位 → 早退门又判不出；漏复位 → 迟到 finally 对已删/已收口会话补发 residing:false）
      // 行为面未必可观测，故以结构钉逐点锁定。
      // ① 字段声明 + 构造起步值（每回合新 entry，无跨回合残留）。
      const ifaceSeg = topLevelFunction(sdkBackend, 'interface SessionEntry {');
      assert.ok(ifaceSeg, 'SessionEntry 接口段提取失败');
      assert.match(ifaceSeg, /residingNotified: boolean;/, 'SessionEntry 缺 residingNotified: boolean 字段（R3-P1-01 驻留通知闩）');
      // J4 最小同步（FG5 重试）：sdk-backend.ts BE-02 将 createEntry 改为带 sessionId 入参
      // （git diff -function createEntry(): SessionEntry { / +function createEntry(sessionId: string): SessionEntry {），
      // 锚同步为当前签名；断言强度不变（仍逐字锁 residingNotified: false 起步值）。
      const createSeg = topLevelFunction(sdkBackend, 'function createEntry(sessionId: string): SessionEntry {');
      assert.ok(createSeg, 'createEntry 函数段提取失败');
      assert.match(createSeg, /residingNotified: false,/, 'createEntry 缺 residingNotified: false 起步值');
      // ② settleOrphanedBackgroundTasks：早退门闩判据 + 就地幂等复位 + 投影记账独立于推送 try/catch。
      const settleSeg = topLevelFunction(sdkBackend, 'function settleOrphanedBackgroundTasks');
      assert.ok(settleSeg, 'settleOrphanedBackgroundTasks 函数段提取失败');
      assert.match(
        settleSeg,
        /const hadResidencyOrBg =[^;]*entry\.residingNotified \|\|/,
        'settle 早退门缺 entry.residingNotified || 闩判据（emitExit 先翻 finished 的空等窗收口漏判回潮）',
      );
      assert.match(settleSeg, /entry\.residingNotified = false;/, 'settle 缺 residingNotified 幂等复位（finishKill + runQuery finally 双发面）');
      assert.match(settleSeg, /noteBackgroundResidency\(/, 'settle 缺 noteBackgroundResidency 投影记账');
      const pushAt = settleSeg.indexOf('pushToMainWindow(');
      const noteAt = settleSeg.indexOf('noteBackgroundResidency(', pushAt);
      assert.ok(pushAt > -1 && noteAt > pushAt, 'settle 推送/投影记账定位失败（noteBackgroundResidency 须在 pushToMainWindow 之后）');
      assert.match(settleSeg.slice(pushAt, noteAt), /\} catch \{/, 'settle 投影记账未独立于推送 try/catch（推送异常会跳过投影清理）');
      // ③ 驻留置位点：result 分支转驻留置 true；task_notification 分支镜像 state。
      // A3 同步（D9，01-impl-design §3.1 #5）：result 分支驻留判定改为 shouldEnterBgWaiting 条件块
      // （!isAbortedCliResult + userInterrupted 排除 + 活跃数>0 或 pending 标记）——锚点同步匹配新块，
      // 仍须含活跃数分量与 pending 分量（防判定面弱化回潮）。
      const resultBranchAt = sdkBackend.indexOf('const shouldEnterBgWaiting =');
      assert.ok(resultBranchAt > -1, 'result 分支 shouldEnterBgWaiting 条件块锚缺失（A3 防吞唤醒判定退役回潮）');
      const shouldSeg = sdkBackend.slice(resultBranchAt, resultBranchAt + 900);
      assert.match(shouldSeg, /entry.activeBackgroundTaskIds.size > 0/, 'shouldEnterBgWaiting 缺活跃数分量');
      assert.match(shouldSeg, /hasPendingBgNotificationDuringTurn/, 'shouldEnterBgWaiting 缺 pending 唤醒标记分量');
      // IR1-P2-01：result 分支驻留判定前移至 forwardEvent 之前（shouldEnterBgWaiting 计算块
      // 与消费块分离），转驻留记账/闩置位现位于第二个消费门 `if (shouldEnterBgWaiting) {`
      // 及其后 push/note 记账链内（距门 1325 字符）。重锚到消费门并保持时序断言：
      // 门后窗口内必须同时出现 noteBackgroundResidency 投影记账与 residingNotified=true 置位，
      // 且置位在记账之后（与任务要求「时序关系不变」一致，非单纯放大窗口）。
      const resideConsumeAt = sdkBackend.lastIndexOf('if (shouldEnterBgWaiting) {');
      assert.ok(resideConsumeAt > resultBranchAt, 'result 分支驻留消费门缺失（IR1-P2-01 前移回潮）');
      const consumeSeg = sdkBackend.slice(resideConsumeAt, resideConsumeAt + 1600);
      const consumeNoteAt = consumeSeg.indexOf('noteBackgroundResidency(');
      const consumeFlagAt = consumeSeg.indexOf('entry.residingNotified = true;');
      assert.ok(consumeNoteAt > -1 && consumeFlagAt > consumeNoteAt,
        '驻留消费链缺 noteBackgroundResidency 投影记账后 entry.residingNotified = true 置位（空等窗收口判据缺失回潮）');
      const notifBranchAt = sdkBackend.indexOf("} else if (subtype === 'task_notification') {");
      assert.ok(notifBranchAt > -1, 'task_notification 分支锚缺失');
      assert.match(
        sdkBackend.slice(notifBranchAt, notifBranchAt + 4000), // 同步：终态持久化块含 meta 兜底后镜像行漂至 +3835
        /entry\.residingNotified = entry\.state === 'background_waiting';/,
        'task_notification 分支未镜像 entry.residingNotified = entry.state === \'background_waiting\'',
      );
      // ④ 复位点：beginResidingTurn / 自动续跑唤醒分支（均广播 residing:false，闩同步归位）/
      //    markSessionDeleted（clearSession 已清投影注册表——闩不归位则其 runQuery 迟到 finally 会
      //    凭闩对已删会话补发 residing:false）。
      const beginSeg = topLevelFunction(sdkBackend, 'export function beginResidingTurn(');
      assert.ok(beginSeg, 'beginResidingTurn 函数段提取失败');
      assert.match(beginSeg, /entry\.residingNotified = false;/, 'beginResidingTurn 未复位 residingNotified');
      // 唤醒分支内 residing:false 记账调用与其后闩复位须紧邻（其间仅允许空白与 // 行注释）。
      const loopAt = sdkBackend.indexOf('for await (const sdkMsg of query as AsyncGenerator');
      const wakeCondAt = sdkBackend.indexOf("entry.state === 'background_waiting'", loopAt);
      assert.ok(loopAt > -1 && wakeCondAt > loopAt, '自动续跑唤醒分支锚缺失');
      assert.match(
        sdkBackend.slice(wakeCondAt, wakeCondAt + 2600),
        /noteBackgroundResidency\(sessionId, \{[^}]*residing: false,[^}]*\}\);(?:\s|\/\/[^\n]*)*entry\.residingNotified = false;/,
        '自动续跑唤醒分支未在 residing:false 记账后复位 residingNotified',
      );
      const markSeg = topLevelFunction(sdkBackend, 'export function markSessionDeleted(');
      assert.ok(markSeg, 'markSessionDeleted 函数段提取失败');
      assert.match(markSeg, /entry\.residingNotified = false;/, 'markSessionDeleted 未复位 residingNotified');
    });

    // ── R3-P3-02（round-003 评审）：R2-BE-P1-03 / R2-BE-P2-01 真实运行时行为用例 ──
    // midrun 卷（tdd-midrun-steer-bg-keepalive-verify.ts）对两点仅有源码结构断言 +「不存在的会话」
    // 负例，未播种真实 entry 走通运行时调用链；本卷 H 组具备完整 __setSdkQueryFactoryForTest seam +
    // 真实 runQuery，行为用例落此（midrun 卷两 check 末尾以跨卷钉定位本卷用例名）。
    // 覆盖缺口补齐：生产代码已具备该行为，两用例在现行代码下直接绿（无修复前红面）。
    // 播种一律不调 noteTurnStartedAndEmit（零前台投影注册）——收口后 getSnapshot 才能严格判 null
    //（有投影时收口断言会被 60s 终态保留窗干扰）；__setSdkQueryFactoryForTest 为模块级单例，
    // 各会话播种/场景必须串行。
    /** R3-P3-02 播种助手（不登记前台投影）：task_started（在册 1 个活跃后台任务）→ holdBeforeResult。
     *  toResiding=false：不放行 result，entry 停在 running；toResiding=true：放行 result → 转驻留
     *  background_waiting（不发末任务 task_notification——1 个活跃后台任务在册、无空等计时器）。 */
    async function seedActiveTaskSession(
      tag: string,
      taskId: string,
      toolUseId: string,
      opts: { toResiding: boolean },
    ): Promise<{ sid: string; q: P8Query }> {
      const session = p8SessionRepoStub.createSession(tag, 'sonnet', null) as P8Session;
      const q = makeP8Query({
        started: [{ type: 'system', subtype: 'task_started', task_id: taskId, tool_use_id: toolUseId, task_type: 'local_agent', subagent_type: 'Explore' }],
        holdBeforeResult: true,
        result: P8_RAW_RESULT_SUCCESS,
      });
      sdk.__setSdkQueryFactoryForTest(async () => q as never);
      sdk.spawnForChat(session.id, p8DummyWin, { userCommandText: `${tag} 首问` });
      sdk.sendMessage(session.id, `${tag} 首问`);
      await p8Sleep(250);
      if (opts.toResiding) {
        q.openGate();
        await p8Sleep(350);
      }
      return { sid: session.id, q };
    }

    await check('P8-R3·R2-BE-P1-03 运行时行为：真实 background_waiting entry 上 setRunningQueryPermissionMode 放行——query.setPermissionMode 恰调 1 次且入参严格透传 plan、经 ACK 路径返 true（elapsed<1500ms，非 3s「已写入」兜底放行）、切档零连坐（驻留 entry 与活跃集原样），cleanup 后投影严格 null + entry/活跃快照零残留', async () => {
      const { sid, q } = await seedActiveTaskSession('p8-r3-perm', 'task-r3-perm', 'toolu-r3-perm', { toResiding: true });
      try {
        // 前置：确在 background_waiting（驻留 entry 在位、1 个活跃后台任务在册、注册表留 residing:true），
        // 动作前零 setPermissionMode 调用。
        assert.ok(sdk.getResidingBackgroundEntry(sid), '播种失败：未进 background_waiting（用例未走到驻留期切档路径）');
        assert.equal(sdk.hasActiveBackgroundTasks(sid), true, '播种失败：活跃后台任务未在册');
        assert.equal(tpH.getSnapshot(sid)?.backgroundResiding, true, '前置断裂：投影注册表未留 residing:true');
        assert.equal(q.setPermissionModeCalls.length, 0, '前置断裂：动作前 setPermissionMode 已被调用');
        const t0 = Date.now();
        const ok = await (sdk.setRunningQueryPermissionMode as (sid: string, mode: string) => Promise<boolean>)(sid, 'plan');
        const elapsed = Date.now() - t0;
        assert.equal(ok, true, `驻留态切档被守卫拒绝（R2-BE-P1-03 回归）：ok=${String(ok)}`);
        assert.deepEqual(q.setPermissionModeCalls, ['plan'], `query.setPermissionMode 调用漂移（应恰 1 次且入参严格为 plan）：${JSON.stringify(q.setPermissionModeCalls)}`);
        assert.ok(elapsed < 1500, `切档未经 query.setPermissionMode ACK 路径返回（elapsed=${elapsed}ms ≥ 1500，落 3s「已写入」兜底放行）`);
        // 切档零连坐：驻留 entry 与活跃集原样（切权限档不解除驻留、不动后台任务）。
        assert.ok(sdk.getResidingBackgroundEntry(sid), '切档连坐解除驻留（回归）');
        assert.equal(sdk.hasActiveBackgroundTasks(sid), true, '切档连坐清活跃集（回归）');
      } finally {
        q.fail(new Error('r3-perm cleanup'));
        await p8Sleep(200);
      }
      // 清理后彻底收口：投影严格 null（零前台投影注册 + 驻留记账与任务镜像全清）、entry 与活跃快照零残留。
      assert.equal(tpH.getSnapshot(sid), null, `cleanup 后投影非 null：${JSON.stringify(tpH.getSnapshot(sid))}`);
      assert.ok(!sdk.getResidingBackgroundEntry(sid), 'cleanup 后驻留 entry 残留');
      assert.equal(sdk.getActiveBackgroundTaskSnapshot(sid), null, 'cleanup 后 entry 活跃快照残留');
    });

    await check('P8-R3·R2-BE-P2-01 运行时行为：真实 running entry 上 beginResidingTurn 拒推进——返 -1、queryInstance 不前进、零 background_residency_changed 广播、状态原样（非驻留且仍 running）；对照组真实 background_waiting entry 同调用返回新代际（>gen0 且 getCurrentQueryInstance 同值）并恰 1 次 background_residency_changed(residing:false)，证代际计数器与推进链非空转', async () => {
      const seeded: Array<{ sid: string; q: P8Query }> = [];
      try {
        // ── 主场景：running 态（result 闸未开——前台回合在飞、未收 result）拒推进 ──
        const main = await seedActiveTaskSession('p8-r3-begrt', 'task-r3-begrt', 'toolu-r3-begrt', { toResiding: false });
        seeded.push(main);
        const sid = main.sid;
        assert.ok(sdk.getRunningEntry(sid), '播种失败：entry 未处于 running（用例未走到 running 拒推进路径）');
        const genBefore = sdk.getCurrentQueryInstance(sid) as number;
        assert.ok(Number.isInteger(genBefore) && genBefore > 0, `前置断裂：running entry 代际异常：${String(genBefore)}`);
        const snap = p8ChatEvents.length;
        const ret = sdk.beginResidingTurn(sid) as number;
        assert.equal(ret, -1, `running 态 beginResidingTurn 未拒推进（R2-BE-P2-01 回归）：ret=${String(ret)}`);
        assert.equal(sdk.getCurrentQueryInstance(sid), genBefore, 'running 态被推进代际（在飞回合的投影/终态记账将错挂假新代际）');
        assert.equal(
          eventsFor(snap, sid).filter((e) => e.type === 'background_residency_changed').length,
          0,
          `running 态误发驻留解除广播：${JSON.stringify(eventsFor(snap, sid).map((e) => String(e.type)))}`,
        );
        // 状态原样：未被判驻留、仍 running（未被推进/改写）。
        assert.equal(sdk.getResidingBackgroundEntry(sid), null, '拒推进后 entry 被判驻留（状态被改写）');
        assert.ok(sdk.getRunningEntry(sid), '拒推进后 entry 不再 running（状态被改写）');
        // ── 对照组（防恒真）：真实 background_waiting entry 上同一调用放行推进 ──
        // 主场景 entry 已持有自己的 query（factory 仅在 startSdkQuery 时刻被读取），此处切换
        // 模块级单例 factory 播种第二个会话不影响它；两会话严格串行播种。
        const ctl = await seedActiveTaskSession('p8-r3-begrt-ctl', 'task-r3-begrt-ctl', 'toolu-r3-begrt-ctl', { toResiding: true });
        seeded.push(ctl);
        const sid2 = ctl.sid;
        assert.ok(sdk.getResidingBackgroundEntry(sid2), '对照组播种失败：未进 background_waiting');
        const gen0 = sdk.getCurrentQueryInstance(sid2) as number;
        assert.ok(Number.isInteger(gen0) && gen0 > 0, `对照组前置断裂：驻留 entry 代际异常：${String(gen0)}`);
        const snap2 = p8ChatEvents.length;
        const ret2 = sdk.beginResidingTurn(sid2) as number;
        assert.ok(typeof ret2 === 'number' && ret2 > gen0, `对照组未返回新代际：ret2=${String(ret2)} gen0=${String(gen0)}（代际计数器/推进链空转，主场景「不推进」断言失真）`);
        assert.equal(sdk.getCurrentQueryInstance(sid2), ret2, '对照组 getCurrentQueryInstance 未同步为新代际');
        assert.equal(
          eventsFor(snap2, sid2).filter((e) => e.type === 'background_residency_changed' && e.residing === false).length,
          1,
          `对照组驻留解除广播应恰 1 次：${JSON.stringify(eventsFor(snap2, sid2).map((e) => `${String(e.type)}/${String(e.residing)}`))}`,
        );
      } finally {
        for (const s of seeded) {
          s.q.fail(new Error(`${s.sid} cleanup`));
          await p8Sleep(200);
        }
      }
      // 清理后彻底收口：两会话投影均严格 null。
      for (const s of seeded) {
        assert.equal(tpH.getSnapshot(s.sid), null, `cleanup 后投影非 null：${JSON.stringify(tpH.getSnapshot(s.sid))}`);
      }
    });

    // ── R3-F3（round-003 F3 / round-002 复审 R2-P2-05）：F5 产品改动补契约断言 ──
    // interrupt 优雅收尾以 error_during_execution result 终止的用户中断形态补发 aborted：
    // CLI 以 result（非流错）优雅终止时 runQuery 不走 catch interruptedQueries 分支（该分支
    // forceKill!=null 门也跳过 aborted 补发），两段式 finishKill 兑现时 wasCurrent 可能=false
    //（result 分支 finally 已 deleteEntry）→ system:aborted 行永不落库，冷加载中断标记缺席。
    // 产品侧：result 分支 isAbortedCliResult 门内补发（userInterrupted===true 才补，watchdog/
    // 系统中断不补）。本组三部分：①结构断言（门内补发调用存在）②负断言（流末出口 aborted
    // 转发不携带 userInterrupted 门）③行为断言（探针回合双终态各恰一条、零重复 aborted；
    // 对照组 userInterrupted=false 同形态 result → 零 aborted 补发）。

    await check('P8-R3·F3 结构+负断言：result 分支 isAbortedCliResult 门内存在 userInterrupted===true 门与 aborted 补发调用；流末出口（gotResult!==true）aborted 转发不携带 userInterrupted 门', () => {
      // ① 结构：isAbortedCliResult(resultEvent) 分支体（大括号配对提取）内存在
      //    userInterrupted===true 门，门内调用 forwardEvent(... { type: 'aborted', message: '已中断' })。
      const branchAnchor = 'if (isAbortedCliResult(resultEvent)) {';
      const branch = braceBlock(sdkBackend, branchAnchor);
      assert.ok(branch, 'isAbortedCliResult(resultEvent) 分支体提取失败（锚漂移）');
      const gateAnchor = 'if (entry.userInterrupted === true) {';
      assert.ok(branch.includes(gateAnchor), '补发分支缺 userInterrupted === true 门（watchdog/系统中断误补回归）');
      const gateSeg = braceBlock(branch.slice(branch.indexOf(gateAnchor)), gateAnchor);
      assert.ok(gateSeg, 'userInterrupted 门块提取失败');
      const fwdAnchor = "forwardEvent(sessionId, mainWindow, { type: 'aborted', message: '已中断' });";
      assert.ok(gateSeg.includes(fwdAnchor), 'userInterrupted 门内缺 aborted 补发调用（F5 回潮：error_during_execution 收尾形态 system:aborted 永不落库）');
      // 门内补发的定位严格性：补发调用必须位于门块之内（防误配对到分支体外的同名调用）。
      const fwdAt = branch.indexOf(fwdAnchor);
      assert.ok(fwdAt > branch.indexOf(gateAnchor), 'aborted 补发调用不在 userInterrupted 门块内（结构漂移）');
      // ② 负断言：流末出口（entry.gotResult !== true 所在块）的 aborted 转发不携带
      //    userInterrupted 门——流丢 result 的中断收尾兜底不得被「用户中断」条件收窄。
      const streamEndAnchor = 'if (isCurrentEntry(sessionId, entry) && entry.gotResult !== true) {';
      const streamEnd = braceBlock(sdkBackend, streamEndAnchor);
      assert.ok(streamEnd, '流末出口块提取失败（gotResult!==true 锚漂移）');
      assert.ok(
        streamEnd.includes("forwardEvent(sessionId, mainWindow, { type: 'aborted', message: '回合已结束' });"),
        '流末出口缺合成 aborted 转发（兜底出口回潮/锚漂移）',
      );
      assert.ok(
        !streamEnd.includes('userInterrupted'),
        '流末出口 aborted 转发携带 userInterrupted 门（回归：流丢 result 的中断收尾将失去「回合已结束」兜底）',
      );
    });

    await check('P8-R3·F3 行为断言·主场景：用户中断（killProcess user）后 CLI 以 result(error_during_execution) 优雅收尾——事件流 aborted 恰 1 条 + result(error_during_execution) 在、落库 system:aborted 恰 1 条（双终态各一条、零重复 aborted）', async () => {
      const session = p8SessionRepoStub.createSession('p8-r3f3a', 'sonnet', null) as P8Session;
      const q = makeP8Query({
        holdBeforeResult: true,
        interruptDelivers: true,
        interruptDeliverEvents: [P8_RAW_RESULT_INTERRUPT],
      });
      sdk.__setSdkQueryFactoryForTest(async () => q as never);
      sdk.spawnForChat(session.id, p8DummyWin, { userCommandText: 'p8-r3f3a 首问' });
      sdk.sendMessage(session.id, 'p8-r3f3a 首问');
      try {
        // FF-01：确定性就绪等待（真实 running entry 信号 + 5s 超时），替代固定 250ms 播种。
        await waitForRunningEntry(session.id, 'P8-R3·F3 主场景');
        // 前置：回合在跑（running entry）且流挂起在 result 之前（holdBeforeResult 未放行）。
        assert.ok(sdk.getRunningEntry(session.id), '播种失败：entry 未 running（探针回合未起跑）');
        const rowsBefore = p8MessageRepoStub.createdFor(session.id).length;
        // 动作：放行流至探测点 → 用户中断（置 userInterrupted 闩 + 4.5s 优雅窗 + interrupt()
        // → 流侧补发 result(error_during_execution) 优雅收尾，全程无流抛错）。
        q.openGate();
        sdk.killProcess(session.id, 'user', p8DummyWin);
        // FF-01：显式等待完成信号（result(error_during_execution) 实际到达），替代固定 400ms。
        await waitForEvents(
          (evs) => evs.some((e) => e.sessionId === session.id && e.type === 'result' && e.subtype === 'error_during_execution'),
          'P8-R3·F3 主场景',
        );
        // 收尾断言（事件流维度）：aborted 转发恰 1 条、result(error_during_execution) 在、
        // 双终态合计恰 2 条（零重复 aborted、零缺位）。
        const evs = eventsFor(0, session.id);
        const abortedEvs = evs.filter((e) => e.type === 'aborted');
        const resultEvs = evs.filter((e) => e.type === 'result' && e.subtype === 'error_during_execution');
        assert.equal(resultEvs.length, 1, `事件流 result(error_during_execution) 应恰 1 条（探针流未送达或重复）：${JSON.stringify(evs.map((e) => `${String(e.type)}/${String(e.subtype ?? '')}`))}`);
        assert.equal(abortedEvs.length, 1, `事件流 aborted 转发应恰 1 条（补发缺失或双发）：${JSON.stringify(evs.map((e) => `${String(e.type)}/${String(e.subtype ?? '')}`))}`);
        // 收尾断言（落库维度）：system:aborted 行恰 1 条、文案「已中断」（冷加载中断标记
        // 唯一持久化单点；F5 门缺失时此行为 0 → RED；双发时 ≥2 → RED）。
        const rows = p8MessageRepoStub.createdFor(session.id).slice(rowsBefore);
        const abortedRows = rows.filter((m) => m.processKind === 'system:aborted');
        assert.equal(abortedRows.length, 1, `落库 system:aborted 应恰 1 条：${JSON.stringify(rows.map((m) => `${m.role}/${String(m.processKind)}/${m.content.slice(0, 24)}`))}`);
        assert.equal(abortedRows[0]?.content, '已中断', `aborted 落库文案漂移：${abortedRows[0]?.content}`);
        // error_during_execution 的空正文 result 不落 assistant 行（isErrorCliResult 拦截 +
        // 空文本早退；错误文案不得当正常回答污染历史）。
        assert.ok(!rows.some((m) => m.role === 'assistant'), 'error_during_execution result 被落库为 assistant 行（错误文案污染历史）');
      } finally {
        q.fail(new Error('r3f3a cleanup'));
        await p8Sleep(120);
      }
    });

    await check('P8-R3·F3 行为断言·对照组：userInterrupted=false 的同形态 result（killProcess watchdog 优雅收尾）→ 零 aborted 补发（事件流与落库双维度），证补发门真实由 userInterrupted 条件承载', async () => {
      const session = p8SessionRepoStub.createSession('p8-r3f3b', 'sonnet', null) as P8Session;
      const q = makeP8Query({
        holdBeforeResult: true,
        interruptDelivers: true,
        interruptDeliverEvents: [P8_RAW_RESULT_INTERRUPT],
      });
      sdk.__setSdkQueryFactoryForTest(async () => q as never);
      sdk.spawnForChat(session.id, p8DummyWin, { userCommandText: 'p8-r3f3b 首问' });
      sdk.sendMessage(session.id, 'p8-r3f3b 首问');
      try {
        // FF-01：确定性就绪等待（同上），替代固定 250ms 播种。
        await waitForRunningEntry(session.id, 'P8-R3·F3 对照组');
        assert.ok(sdk.getRunningEntry(session.id), '播种失败：entry 未 running（探针回合未起跑）');
        const rowsBefore = p8MessageRepoStub.createdFor(session.id).length;
        // 动作：放行流至探测点 → 系统中断（watchdog：两段式优雅窗 + interrupt 同款送达
        // result(error_during_execution)，但 userInterrupted 闩不置位）。
        q.openGate();
        sdk.killProcess(session.id, 'watchdog', p8DummyWin);
        // FF-01：显式等待完成信号（对照组 result 到达）替代固定 400ms。
        await waitForEvents(
          (evs) => evs.some((e) => e.sessionId === session.id && e.type === 'result' && e.subtype === 'error_during_execution'),
          'P8-R3·F3 对照组',
        );
        // 同形态 result 必须在（探针流送达自证——防静默 harness 假绿）；aborted 双维度全零。
        const evs = eventsFor(0, session.id);
        const resultEvs = evs.filter((e) => e.type === 'result' && e.subtype === 'error_during_execution');
        assert.equal(resultEvs.length, 1, `对照组 result(error_during_execution) 应恰 1 条（探针流未送达）：${JSON.stringify(evs.map((e) => `${String(e.type)}/${String(e.subtype ?? '')}`))}`);
        assert.equal(
          evs.filter((e) => e.type === 'aborted').length,
          0,
          `对照组出现 aborted 转发（userInterrupted 门失效回归）：${JSON.stringify(evs.map((e) => `${String(e.type)}/${String(e.subtype ?? '')}`))}`,
        );
        const rows = p8MessageRepoStub.createdFor(session.id).slice(rowsBefore);
        assert.equal(
          rows.filter((m) => m.processKind === 'system:aborted').length,
          0,
          `对照组落库 system:aborted 非零（门失效回归）：${JSON.stringify(rows.map((m) => `${m.role}/${String(m.processKind)}`))}`,
        );
      } finally {
        q.fail(new Error('r3f3b cleanup'));
        await p8Sleep(120);
      }
    });
  }

  console.log('=== P8 · R2 组 round-002 补强（FE-P2-02 镜像清理对账 / FE-P2-04 选择器契约 / FE-P3-01 驻留组交互一致性） ===');

  await check('P8-R2·FE-P2-02 后台任务镜像清理与对账（Pinia 行为）：clearProjectionMirrors 清非终态卡+空桶删桶；applyRuntimeSnapshot 对不在快照的僵尸非终态卡对账移除（activeBackgroundTaskCount 归零）', async () => {
    const mod = await import('../src/renderer/stores/session-store');
    setActivePinia(createPinia());
    const st = mod.useSessionStore();
    st.$reset();
    const sid = 'p8-r2fe0202';
    st.activeSession = { id: sid, transient: false } as unknown as import('../src/shared/types/session').Session;
    try {
      // ① 预注入无终态 task-1 → clearProjectionMirrors 清卡 + 空桶删桶（R2-FE-P2-02①）。
      st.backgroundTasks[sid] = { 'task-1': { taskId: 'task-1', startedAt: Date.now() } };
      assert.equal(st.activeBackgroundTaskCount, 1, '前置断裂：注入的非终态卡未被计数（僵尸前提不成立）');
      st.clearProjectionMirrors(sid);
      assert.equal(st.activeBackgroundTaskCount, 0, `clearProjectionMirrors 后 activeBackgroundTaskCount 非零：${st.activeBackgroundTaskCount}`);
      assert.equal(st.backgroundTasks[sid], undefined, 'clearProjectionMirrors 后桶未删（空桶常驻回归）');
      // ② 再注入 → applyRuntimeSnapshot（快照不含 task-1）→ 僵尸非终态卡对账移除（R2-FE-P2-02②）。
      st.backgroundTasks[sid] = { 'task-1': { taskId: 'task-1', startedAt: Date.now() } };
      st.applyRuntimeSnapshot({
        sessionId: sid,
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
        backgroundTasks: {}, // 快照权威态不含 task-1（重连后主进程已无此任务）
        endedAt: Date.now(),
        outcome: null,
        backgroundResiding: false,
        backgroundableToolUseIds: [],
        backgroundActiveTaskIds: [],
        interruptedThinkingBridge: null,
      } as import('../src/preload/api').TurnProjectionSnapshotView);
      assert.equal(st.backgroundTasks[sid]?.['task-1'], undefined, '僵尸非终态卡未被对账移除（重连/恢复竞态残留回归）');
      assert.equal(st.activeBackgroundTaskCount, 0, `对账后 activeBackgroundTaskCount 非零：${st.activeBackgroundTaskCount}`);
      assert.equal(st.backgroundTasks[sid], undefined, '对账后空桶未删');
    } finally {
      st.$reset();
    }
  });

  await check('P8-R2·FE-P2-04 TaskQueuePanel scoped 选择器契约：.subagent-group__head-row .task-stop-hold-wrap 正匹配（align-self/margin-right 生效）+ 失效旧选择器 .task-stop-hold-btn 负拦截', () => {
    // R2-FE-P2-04（round-002）：TaskStopHoldButton 根元素为 .task-stop-hold-wrap（内层 button
    // 才是 .task-stop-hold-btn 且不带父组件 scope 属性）——旧选择器永不命中（停止钮顶天立地回归）。
    assert.match(panelSrc, /\.subagent-group__head-row \.task-stop-hold-wrap \{/, '缺新 wrap 选择器（scoped 祖先选择器回归）');
    const wrapSel = panelSrc.match(/\.subagent-group__head-row \.task-stop-hold-wrap \{[^}]*\}/);
    assert.ok(wrapSel, 'wrap 选择器声明体提取失败');
    assert.ok(wrapSel[0].includes('align-self: center') && wrapSel[0].includes('margin-right: 8px'), 'wrap 选择器缺 align-self: center / margin-right: 8px 声明（修复落空）');
    assert.ok(!panelSrc.includes('.subagent-group__head-row .task-stop-hold-btn'), '残留失效旧选择器 .subagent-group__head-row .task-stop-hold-btn（内层 button 无父 scope 属性永不命中）');
    // 匹配目标存在性：TaskStopHoldButton 根元素类名与面板选择器对齐（P8-B8 既有钉面复述锚）。
    assert.ok(stopButtonSrc.includes('<div class="task-stop-hold-wrap">'), 'TaskStopHoldButton 根 wrap 类名漂移（面板选择器失配）');
  });

  await check('P8-R2·FE-P3-01 驻留子 Agent 组交互一致性：toggleSubAgentGroup effectiveRunning 派生求 open 态 + runningSubAgentCount 以 isSubAgentVisiblyRunning 过滤 + 内嵌 ProcessGroup :active 同源（模板字面零漂移）', () => {
    // ① toggleSubAgentGroup：effectiveRunning（传入 running || 该组可见运行）求 open 态
    //    （首击折叠修复——驻留运行组 g.running=false 时旧裸实参恒 false 误走展开分支）。
    const toggleFn = topLevelFunction(panelSrc, 'function toggleSubAgentGroup');
    assert.ok(toggleFn, '缺 toggleSubAgentGroup 函数');
    assert.match(
      toggleFn,
      /const effectiveRunning = running \|\| subAgentGroups\.value\.some\(\(g\) => g\.parentAgentId === id && isSubAgentVisiblyRunning\(g\)\);/,
      '缺 effectiveRunning 派生（首击无法折叠回归）',
    );
    assert.match(toggleFn, /const open = isSubAgentGroupExpanded\(id, effectiveRunning\);/, 'open 态未以 effectiveRunning 求值（裸实参回潮）');
    // ② runningSubAgentCount：isSubAgentVisiblyRunning 过滤计数（驻留运行组漏计回归）。
    const cntIdx = panelSrc.indexOf('const runningSubAgentCount = computed(');
    assert.ok(cntIdx > -1, '缺 runningSubAgentCount computed');
    const cntSeg = panelSrc.slice(cntIdx, panelSrc.indexOf('\n', cntIdx));
    assert.match(cntSeg, /filter\(\(g\) => isSubAgentVisiblyRunning\(g\)\)\.length/, 'runningSubAgentCount 未用 isSubAgentVisiblyRunning 过滤');
    assert.ok(!cntSeg.includes('g.running'), 'runningSubAgentCount 残留裸 g.running 过滤（旧口径回潮）');
    // ③ 内嵌 ProcessGroup :active 同源（子 Agent 分组 + 历史抽屉 ≥2 处）。
    // B5 最小同步（F-P1-07#2 / §4.1 #5）：正则允许可选 :task-outcomes 属性（IR2-P2-06 补传）。
    const actives = panelSrc.match(/<ProcessGroup v-if="item\.type === 'fold'" :messages="item\.messages" :stats="item\.stats" :active="isSubAgentVisiblyRunning\(g\)"(?: :task-outcomes="taskOutcomesByToolUseId")? \/>/g) ?? [];
    assert.ok(actives.length >= 2, `ProcessGroup :active="isSubAgentVisiblyRunning(g)" 不足 2 处：${actives.length}`);
    assert.ok(!/:active="g\.running"/.test(panelSrc), '残留 :active="g.running" 旧口径（驻留运行组动画误停回归）');
    // 模板字面零改动（tdd-activity-f1-f5-verify.ts:840/1224 契约钉兼容面，硬约束）。
    assert.match(panelSrc, /@click="toggleSubAgentGroup\(g\.parentAgentId, g\.running\)"/, '模板 @click 实参字面漂移（f1-f5 撞钉）');
    assert.match(panelSrc, /'subagent-group__header--open': isSubAgentGroupExpanded\(g\.parentAgentId, isSubAgentVisiblyRunning\(g\)\)/, '--open 绑定字面漂移（f1-f5 撞钉）');
  });

  console.log('=== P8 · G 组 零触碰自证（AbortHoldButton.vue / use-hold-action.ts 零 diff） ===');

  // A4（2026-12-05 裁决 R1 同步）：AbortHoldButton 增可选 backgroundTaskCount prop 与动态
  // title/aria/hint（诚实连带中止提示）——本钉收窄为「use-hold-action.ts 零 diff（git diff 锁
  // 保留）+ AbortHoldButton 长按主会话中止语义钉」（无单任务停止混入）；组件模板/prop 面的
  // A4 增量由 tdd-hold-abort C1 与 tdd-ui-u2 卷钉住。
  await check('P8-G1（A4 收窄）use-hold-action.ts git diff 输出为空 + AbortHoldButton 保持长按 1s 主会话中止语义（无单任务停止混入）', async () => {
    const r = spawnSync('git', ['diff', '--name-only', '--',
      'src/renderer/composables/use-hold-action.ts',
    ], { encoding: 'utf8', windowsHide: true, cwd: path.resolve(__dirname, '..') });
    assert.equal(r.status, 0, `git diff 执行失败：${r.stderr || r.stdout}`);
    assert.equal((r.stdout ?? '').trim(), '', `零触碰铁律破戒（use-hold-action.ts git diff 非空）：${(r.stdout ?? '').trim()}`);
    assert.ok(abortHoldSrc, 'AbortHoldButton.vue 文件读取为空');
    assert.ok(useHoldSrc, 'use-hold-action.ts 文件读取为空');
    // 长按 1s 主会话中止语义钉：useHoldAction 阈值单源 + AbortHoldButton 复用形态 + 零单任务停止混入。
    assert.match(useHoldSrc, /export function useHoldAction\(/, 'useHoldAction 导出丢失');
    assert.match(useHoldSrc, /1000/, 'use-hold-action 1000ms 阈值单源丢失');
    assert.match(abortHoldSrc, /useHoldAction\(\(\) => emit\('abort'\)\)/, 'AbortHoldButton 复用形态漂移');
    assert.ok(!abortHoldSrc.includes('stopRunningTask'), 'AbortHoldButton 混入单任务停止（stopRunningTask 长按语义污染）');
    assert.ok(!abortHoldSrc.includes('TaskStopHoldButton'), 'AbortHoldButton 混入 TaskStopHoldButton（单任务停止钮混入）');
  });

  await check('P8-G2 TaskQueuePanel 零触碰 AbortHoldButton（任务面板不混入发送槽中断组件）', async () => {
    assert.ok(!panelSrc.includes('AbortHoldButton'), 'TaskQueuePanel 引入了 AbortHoldButton（组件混用回归）');
    assert.ok(!stopButtonSrc.includes('AbortHoldButton'), 'TaskStopHoldButton 引用了 AbortHoldButton');
  });

  console.log(`\n[P8 后台任务与子 Agent 长按停止契约] 通过 ${pass} / 失败 ${fail}`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => { console.error('[FATAL]', e); process.exit(1); });
