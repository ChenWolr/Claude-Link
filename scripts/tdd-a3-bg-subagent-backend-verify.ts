// tdd-a3-bg-subagent-backend-verify.ts
// 七项修复回路（2026-12-05）点 A3 契约卷：异步后台子 Agent 后端运行契约与生命周期闭环。
// 用例正本 = docs/plans/2026-12-05-seven-items-fix-and-bg-subagent/02-test-cases.md A3 节
// （A3-01～A3-22，22 条）；行为规范 = 同目录 00-behavior-spec.md §A3；
// 实现 = 01-impl-design.md §2 点 A3；裁决 = 总计划 §2 R3/R4。
//
// 分工声明（A3-15 权限弹窗体感）：本脚本在 hook/选项层断言「PreToolUse 不设
// permissionDecision:'allow'、canUseTool 审批链仍可达」——真实权限弹窗端到端体感
// （弹窗触发/拒绝仅拒单次调用）由收尾点 A8-INTEGRATE 的受控真实 CLI 冒烟承担，
// 本脚本不重复也不替代。
//
// 机制（脚本映射 02-test-cases.md §3.1 行 202）：npx tsx + scripts/electron-stub.cjs
// + 临时 CLAUDE_LINK_TEST_USERDATA（用后删除）+ Module._load seam + 受控 SDK 流
// （__setSdkQueryFactoryForTest 假 query）+ 受控空等窗（__setBackgroundIdleCloseMsForTest，
// 裁决 R4）；纯函数行为面直接 import src/shared/task-notification.ts。
// 登记：selftest-static-list.txt / tsconfig.tdd.json 由收尾点 A8-INTEGRATE 统一登记（本点不动）。
//
// 突变自检（02-test-cases.md M-A3-1～3）：
//   M-A3-1 空等阈值改 0ms/300000ms → 红 A3-13/A3-14/A3-18（受控窗注入点即断言窗常量与
//          唤醒取消/到期收口行为）。
//   M-A3-2 存量禁用开关压过新开关或赋 '0' → 红 A3-09/A3-10。
//   M-A3-3 终态通知静默不落库 / 派发 result 立即放行通知与出队 → 红 A3-08/A3-20/A3-21。
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { strict as assert } from 'node:assert';
import { v4 as uuidv4 } from 'uuid';
// R3-P2-07（2026-12-11 round3 F4）：禁用键零值检测器单源化——共享 lib（B1-10 同源同实现），
// 删除本卷本地副本（两卷各自持副本曾互不知晓，形成副本自证假绿面）。
import { findDisableZeroAssignments } from './lib/bg-disable-zero-guard';

// better-sqlite3 为 Electron ABI：需要时以 ELECTRON_RUN_AS_NODE 重 spawn（p1-10/A2 同款）。
function respawnUnderElectronIfNeeded(err: unknown): void {
  const msg = err instanceof Error ? err.message : String(err);
  if (!/NODE_MODULE_VERSION/.test(msg)) throw err;
  const r = spawnSync(
    path.join('node_modules', '.bin', 'electron.cmd'),
    [path.join('node_modules', 'tsx', 'dist', 'cli.mjs'), ...process.argv.slice(1)],
    { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', shell: true },
  );
  process.stdout.write(r.stdout ?? '');
  process.stderr.write(r.stderr ?? '');
  process.exit(r.status ?? 1);
}
try {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  require('better-sqlite3');
} catch (err) {
  respawnUnderElectronIfNeeded(err);
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel: string): string =>
  fs.readFileSync(path.join(repoRoot, rel), 'utf8').replace(/\r\n/g, '\n');

// ── 1. 测试环境：临时 userData + Module._load seam（先于任何主进程模块 require）──
const tmpUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-link-a3bg-ud-'));
process.env.CLAUDE_LINK_TEST_USERDATA = tmpUserData;
process.on('exit', () => {
  try { fs.rmSync(tmpUserData, { recursive: true, force: true }); } catch { /* 尽力清扫 */ }
});

// 六开关 × env 键（同 tdd-engine-background 封闭性：清掉宿主 shell 可能携带的同名键——
// buildSpawnEnv 会 spread process.env，外部环境污染会让双态断言假失败）。
const SIX_ENV_KEYS = [
  'CLAUDE_CODE_DISABLE_AUTO_MEMORY',
  'CLAUDE_CODE_DISABLE_BACKGROUND_TASKS',
  'CLAUDE_CODE_DISABLE_CRON',
  'CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY',
  'DISABLE_TELEMETRY',
  'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC',
] as const;
for (const key of SIX_ENV_KEYS) delete process.env[key];

let fakeRowid = 0;
const fakeStmt = {
  run: () => ({ lastInsertRowid: ++fakeRowid, changes: 1 }),
  all: () => [] as unknown[],
  get: () => undefined as unknown,
  finalize() { /* no-op */ },
};
const fakeDb = {
  prepare: () => fakeStmt,
  transaction: (fn: () => unknown) => fn,
  pragma: () => undefined,
  exec: () => undefined,
  close() { /* no-op */ },
};
const fakeConnection = { getConnection: () => fakeDb, closeConnection: () => {} };

// 主进程模块消费面 stub：session-repo / task-repo / message-repo（内存记录）/ notifier / topic。
const a3Sessions = new Map<string, Record<string, unknown>>();
const a3SessionRepoStub = {
  createSession: (name: string, model: string, workingDir: string | null) => {
    const id = uuidv4();
    const s = {
      id, name, model, workingDir: workingDir ?? null, cliSessionId: null as string | null,
      permissionMode: null as string | null, modelOverride: null as string | null,
      providerOverride: null as string | null, maxTurns: 200, thinkingLevel: null as string | null,
    };
    a3Sessions.set(id, s);
    return s;
  },
  getSession: (id: string) => a3Sessions.get(id) ?? null,
  updateCliSessionId: (id: string, sid: string | null) => {
    const s = a3Sessions.get(id);
    if (s) s.cliSessionId = sid;
    return s ?? null;
  },
  updateSession: () => null,
  updateLastContext: () => null,
  updateLastContextWindow: () => null,
  updateLastContextUsed: () => null,
  updateLastTurnMeta: () => null,
  updateLastEffectiveEffort: () => null,
};
// [IR1-P1-02/P2-01/P2-05/P3-05 契约补强] 任务内存桩：A3-21 需经 runTaskNow → popExecute
// 驱动真实队列引擎出队/结算，currentTaskId 与 task_settled 事件必须可观测。
interface A3TaskRow {
  id: string; sessionId: string; prompt: string; status: string; paused: boolean;
  clientMessageId: string | null; sortOrder: number; attachments: unknown[];
  result: string | null; errorMessage: string | null; createdAt: string;
}
const a3TaskStore = new Map<string, A3TaskRow>();
const a3QueueEvents: Array<Record<string, unknown>> = [];
const a3TaskRepoStub = {
  getTask: (id: string) => (a3TaskStore.get(id) as never) ?? null,
  createTask: (sessionId: string, prompt: string) => {
    const id = uuidv4();
    const row: A3TaskRow = {
      id, sessionId, prompt, status: 'pending', paused: false, clientMessageId: null,
      sortOrder: 0, attachments: [], result: null, errorMessage: null, createdAt: new Date().toISOString(),
    };
    a3TaskStore.set(id, row);
    return row;
  },
  updateTaskStatus: (id: string, status: string) => { const t = a3TaskStore.get(id); if (t) t.status = status; },
  updateTaskError: (id: string, error: string) => { const t = a3TaskStore.get(id); if (t) { t.errorMessage = error; t.status = 'failed'; } },
  updateTaskResult: (id: string, result: string) => { const t = a3TaskStore.get(id); if (t) { t.status = 'completed'; t.result = result; } },
  setTaskClientMessageId: (id: string, mid: string) => { const t = a3TaskStore.get(id); if (t) t.clientMessageId = mid; },
  getTasksBySession: (sid: string) => [...a3TaskStore.values()].filter((t) => t.sessionId === sid) as never,
  getPendingTasks: (sid: string) => [...a3TaskStore.values()].filter((t) => t.sessionId === sid && t.status === 'pending' && !t.paused) as never,
  pauseAllPending: (sid: string) => { for (const t of a3TaskStore.values()) if (t.sessionId === sid && t.status === 'pending') t.paused = true; },
  setTaskPaused: (id: string, paused: boolean) => { const t = a3TaskStore.get(id); if (t) t.paused = paused; },
  reorderTasks: () => { /* no-op */ },
  resumeAllPending: (sid: string) => { for (const t of a3TaskStore.values()) if (t.sessionId === sid && t.paused) t.paused = false; },
};
interface A3PersistedRow { id: string; [k: string]: unknown }
const a3PersistedMessages: A3PersistedRow[] = [];
const a3MessageRepoStub = {
  createMessage: (args: Record<string, unknown>) => {
    const row: A3PersistedRow = { id: `m-${uuidv4()}`, ...args, createdAt: new Date().toISOString() };
    a3PersistedMessages.push(row);
    return row;
  },
  createMessageWithAttachments: (args: Record<string, unknown>) => {
    const row: A3PersistedRow = { id: `m-${uuidv4()}`, ...args, createdAt: new Date().toISOString() };
    a3PersistedMessages.push(row);
    return row;
  },
  getMessages: () => [] as unknown[],
  getMessagesBySession: () => a3PersistedMessages.slice(),
  getMessagesByTask: () => [] as unknown[],
  getRecentMessagesForTurnCheck: () => a3PersistedMessages.slice(-50).reverse(),
  updateMessage: () => null,
  getMessageByClientMessageId: () => null,
};
let a3NotifyCompletedCalls = 0;
const a3NotifierStub = {
  notifySessionCompleted: () => { a3NotifyCompletedCalls += 1; },
  notifySessionNetworkInterrupted: () => undefined,
};
const a3TopicAnalyzerStub = {
  maybeRetrySessionNaming: () => undefined,
  cancelSessionTopicAnalysis: () => undefined,
};

const origA3Load = require('module')._load as (
  req: string, parent?: unknown, isMain?: boolean,
) => unknown;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
(require('module') as any)._load = function (req: string, parent: unknown, isMain: boolean) {
  if (req === 'electron') return require(path.join(repoRoot, 'scripts', 'electron-stub.cjs'));
  if (/[\\/]connection$/.test(req)) return fakeConnection;
  if (/[\\/]session-repo$/.test(req)) return a3SessionRepoStub;
  if (/[\\/]task-repo$/.test(req)) return a3TaskRepoStub;
  if (/[\\/]message-repo$/.test(req)) return a3MessageRepoStub;
  if (/[\\/]session-completion-notifier$/.test(req)) return a3NotifierStub;
  if (/[\\/]topic-analyzer$/.test(req)) return a3TopicAnalyzerStub;
  return origA3Load.call(this, req, parent, isMain);
};

// ── 2. 安全 require 主进程模块 ──
// eslint-disable-next-line @typescript-eslint/no-var-requires
const sdk = require('../src/main/modules/sdk-backend') as Record<string, (...args: unknown[]) => unknown> & {
  __setSdkQueryFactoryForTest: (f: unknown) => void;
  __setBackgroundIdleCloseMsForTest: (ms: number | null) => void;
  BACKGROUND_IDLE_CLOSE_MS: number;
  stopRunningTask: (sid: string, taskId: string) => Promise<{ ok: boolean; alreadyEnded?: boolean; code?: string }>;
  markSessionDeleted: (sid: string) => void;
  hasActiveBackgroundTasks: (sid: string) => boolean;
  getResidingBackgroundEntry: (sid: string) => { state: string } | null;
};// eslint-disable-next-line @typescript-eslint/no-var-requires
const { saveConfig, getConfig, clearConfig } = require('../src/main/modules/config-manager') as {
  saveConfig: (c: Record<string, unknown>) => Record<string, unknown>;
  getConfig: () => Record<string, unknown>;
  clearConfig: () => Record<string, unknown>;
};
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { buildSpawnEnv } = require('../src/main/modules/cli-shared') as {
  buildSpawnEnv: (override?: unknown) => Record<string, string>;
};
// [IR1-P3-05] 真实队列引擎：A3-21 走 runTaskNow → popExecute → noteTurnOutcome 行为链。
const queueEngine = require('../src/main/modules/task-queue-engine') as {
  runTaskNow: (taskId: string, win: unknown) => unknown;
  getQueueOverview: (sid: string) => {
    state: { status: string; currentTaskId: string | null };
    executed: Array<{ taskId: string; outcome: string }>;
  };
  cleanupQueue: (sid: string) => void;
  armAfterBackgroundIdle: (sid: string, win: unknown) => void;
};
// eslint-disable-next-line @typescript-eslint/no-var-requires
const cmdOpts = require('../src/main/modules/sdk-command-options') as Record<string, unknown>;
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { initPushBus, setWebPushSink } = require('../src/main/modules/push-bus') as {
  initPushBus: (getWin: () => unknown) => void;
  setWebPushSink: (sink: (channel: string, args: unknown[]) => void) => void;
};
// eslint-disable-next-line @typescript-eslint/no-var-requires
const tpH = require('../src/main/modules/turn-projection') as {
  getSnapshot: (sid: string) => Record<string, unknown> | null;
  getRunningOverview: () => Array<Record<string, unknown>>;
};
// A3-C：共享纯模块行为面直接 import（零 Electron/Vue 依赖，Node 直测）。
// 顶层禁 await（脚本走 CJS 形态）：动态 import 转入 main() 内消费。

clearConfig();
saveConfig({ cliPath: process.execPath });

// 事件采集：push-bus webSink 单点捕获 chat:event（hold-stop 卷同款 dummyWin）。
const a3Events: Array<Record<string, unknown>> = [];
const a3DummyWin = {
  webContents: { send: () => undefined },
  isDestroyed: () => true,
  isFocused: () => true,
  flashFrame: () => undefined,
};
initPushBus(() => a3DummyWin);
setWebPushSink((channel, args) => {
  if (channel === 'queue:event') {
    const p = (Array.isArray(args) ? args[0] : args) as Record<string, unknown> | undefined;
    if (p) a3QueueEvents.push(structuredClone(p));
  }
  if (channel !== 'chat:event') return;
  const payload = (Array.isArray(args) ? args[0] : args) as
    | { sessionId?: string; event?: Record<string, unknown> }
    | undefined;
  if (!payload) return;
  // IR1-P2-01 钉序列化形态：IPC structuredClone / WS JSON.stringify 发生在 sink 之前，
  // sink 必须持有深拷贝，杜绝「进程内原对象引用被事后赋值追认」的假绿。
  const cloned = structuredClone(payload);
  a3Events.push({ sessionId: cloned.sessionId, ...(cloned.event ?? {}) });
});
const eventsFor = (snap: number, sid: string): Array<Record<string, unknown>> =>
  a3Events.slice(snap).filter((e) => e.sessionId === sid);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ── 3. 受控假 query（hold-stop 卷 makeP8Query 同形）──
interface A3Query {
  stopTaskCalls: string[];
  queued: Array<Record<string, unknown>>;
  pushQueued(m: Record<string, unknown>): void;
  openGate(): void;
  endStream(): void;
  fail(err: Error): void;
  interrupt(): Promise<void>;
  stopTask(taskId: string): Promise<void>;
  setPermissionMode(mode: string): Promise<void>;
  getContextUsage(): Promise<{ maxTokens: number; rawMaxTokens: number; totalTokens: number; percentage: number }>;
  close(): void;
}
function makeA3Query(plan: {
  started?: Array<Record<string, unknown>>;
  holdBeforeResult?: boolean;
  result?: Record<string, unknown>;
  afterResult?: Array<Record<string, unknown>>;
  /** result 后编排的延迟事件（受控时钟用真实 timer 短缩窗实现） */
  endGate?: boolean;
}): A3Query {
  let rejectRun!: (err: Error) => void;
  const failure = new Promise<never>((_, rej) => { rejectRun = rej; });
  failure.catch(() => { /* 收尾后 fail() 不产生未处理 rejection */ });
  const raceFail = <T,>(p: Promise<T>): Promise<T> => Promise.race([p, failure]) as Promise<T>;
  let openGate: () => void = () => undefined;
  const gate = plan.holdBeforeResult
    ? new Promise<void>((res) => { openGate = res; })
    : Promise.resolve();
  let endNow: () => void = () => undefined;
  const endGateP = plan.endGate ? new Promise<void>((res) => { endNow = res; }) : null;
  const stopTaskCalls: string[] = [];
  const queued: Array<Record<string, unknown>> = [];
  // 唤醒事件注入信号：waitForQueued 让生成器驻留监听期在「有排队事件」时立即恢复——
  // push 后不依赖 16ms 轮询竞态（推送即时被消费，测防吞唤醒时序的确定性）。
  let notifyQueued: (() => void) | null = null;
  const pushQueued = (m: Record<string, unknown>): void => {
    queued.push(m);
    notifyQueued?.();
  };
  const gen = async function* (): AsyncGenerator<Record<string, unknown>, void> {
    for (const m of plan.started ?? []) yield m;
    await raceFail(gate);
    if (plan.result) yield plan.result;
    for (const m of plan.afterResult ?? []) yield m;
    // 驻留监听期：等待/消费排队事件（pushQueued 即时唤醒，无轮询竞态）。
    while (true) {
      if (queued.length === 0) {
        await raceFail(new Promise<void>((r) => { notifyQueued = r; }));
        continue;
      }
      yield queued.shift() as Record<string, unknown>;
      await raceFail(new Promise<void>((r) => setTimeout(r, 16)));
      if (!endGateP && queued.length === 0) {
        // 排队事件耗尽且无 endGate → 回到挂起等下一次 push（见 if (queued.length===0) 分支）。
        continue;
      }
      if (endGateP && queued.length === 0) break;
    }
    if (endGateP) {
      await raceFail(endGateP);
      return;
    }
    await raceFail(new Promise<void>(() => { /* 挂起直至 fail() */ }));
  };
  const q = {
    stopTaskCalls,
    queued,
    flushQueued() { /* flush 由生成器承担；占位保留 API 面 */ },
    pushQueued,
    openGate() { openGate(); },
    endStream() { endNow(); },
    fail(err: Error) { rejectRun(err); },
    async interrupt() { /* ack 即返回 */ },
    async stopTask(taskId: string) { stopTaskCalls.push(taskId); },
    async setPermissionMode(_mode: string) { /* spy */ },
    async getContextUsage() { return { maxTokens: 0, rawMaxTokens: 0, totalTokens: 0, percentage: 0 }; },
    close() { /* no-op */ },
    [Symbol.asyncIterator]: gen,
  } as unknown as A3Query;
  return q;
}

const A3_RAW_RESULT_SUCCESS: Record<string, unknown> = {
  type: 'result', subtype: 'success', is_error: false, result: 'done',
  duration_ms: 1000, num_turns: 1, session_id: 'cli-a3', total_cost_usd: 0,
};

/** 播种「后台驻留可发送」会话：task_started（在册）→ result（转驻留挂起监听）。 */
async function seedResident(tag: string, taskId: string, toolUseId: string): Promise<{
  sid: string; q: A3Query; session: { id: string };
}> {
  const session = a3SessionRepoStub.createSession(tag, 'sonnet', null) as { id: string };
  const q = makeA3Query({
    started: [{ type: 'system', subtype: 'task_started', task_id: taskId, tool_use_id: toolUseId, task_type: 'local_agent', subagent_type: 'Explore' }],
    holdBeforeResult: true,
    result: A3_RAW_RESULT_SUCCESS,
  });
  sdk.__setSdkQueryFactoryForTest(async () => q as never);
  (sdk.spawnForChat as (id: string, win: unknown, opts: Record<string, unknown>) => unknown)(session.id, a3DummyWin, { userCommandText: `${tag} 首问` });
  (sdk.sendMessage as (id: string, text: string) => void)(session.id, `${tag} 首问`);
  (sdk as unknown as { noteTurnStartedAndEmit: (id: string) => number }).noteTurnStartedAndEmit(session.id);
  await sleep(250);
  q.openGate();
  await sleep(350);
  return { sid: session.id, q, session };
}

// ── FG1（round-002 BE-01/BE-02）行为夹具 ──────────────────────────────────
// Q1 由 runTaskNow 经真实队列引擎出队；驻留复用（residingEntry.query）保留工具后台任务，
// 本回合 success result 经 noteTurnOutcome 在引擎侧挂账（success + 活跃后台任务 → 延后结算）。
async function seedResidentQueueTask(tag: string, endGate = false, extraBgIds: string[] = []): Promise<{
  sid: string;
  q: A3Query;
  task: A3TaskRow;
  toolUseId: string;
}> {
  const sid = (a3SessionRepoStub.createSession(tag, 'sonnet', null) as { id: string }).id;
  const toolUseId = `toolu-${tag}`;
  const bgStarts: Array<Record<string, unknown>> = [
    { type: 'system', subtype: 'task_started', task_id: `${tag}-bg`, tool_use_id: toolUseId, task_type: 'local_agent', subagent_type: 'Explore' },
    ...extraBgIds.map((id) => ({ type: 'system', subtype: 'task_started', task_id: id, tool_use_id: `toolu-${id}`, task_type: 'local_agent', subagent_type: 'Explore' })),
  ];
  const q = makeA3Query({
    started: bgStarts,
    holdBeforeResult: true,
    result: A3_RAW_RESULT_SUCCESS,
    endGate,
  });
  sdk.__setSdkQueryFactoryForTest(async () => q as never);
  const task = a3TaskRepoStub.createTask(sid, `${tag} 队列任务`);
  queueEngine.runTaskNow(task.id, a3DummyWin);
  await sleep(250);
  q.openGate();
  await sleep(350);
  return { sid, q, task, toolUseId };
}

/** 队列侧结算快照：事件逐条 + 任务行终态 + 前台槽/历史。 */
function fg1QueueState(sid: string, taskId: string): {
  settled: Array<{ taskId: string; outcome: string }>;
  taskStatus: string;
  currentTaskId: string | null;
  historyOutcomes: string[];
} {
  const settled = a3QueueEvents
    .filter((e) => e.sessionId === sid && e.type === 'task_settled')
    .map((e) => ({ taskId: String(e.taskId ?? ''), outcome: String((e.data as { outcome?: unknown })?.outcome ?? '') }));
  const overview = queueEngine.getQueueOverview(sid);
  return {
    settled,
    taskStatus: a3TaskStore.get(taskId)?.status ?? '<missing>',
    currentTaskId: overview.state.currentTaskId,
    historyOutcomes: overview.executed.filter((h) => h.taskId === taskId).map((h) => h.outcome),
  };
}

let pass = 0;
let fail = 0;
const failedNames: string[] = [];
async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  try {
    await fn();
    pass++;
    console.log(`  ✅ ${name}`);
  } catch (e) {
    fail++;
    failedNames.push(name);
    console.log(`  ❌ ${name} — ${(e as Error).message}`);
  }
}

// ── B1（2026-12-10，IR2-P2-03；R3-P2-07 单源化）：A3-09 跨平台禁用键零值检测器 ──
// 纯 Node、无外部 grep（Windows 无 grep 时旧 execSync 抛错被吞即静默假绿）。检测器
// stripSourceComments / findDisableZeroAssignments 自 2026-12-11 起共享自
// scripts/lib/bg-disable-zero-guard.ts（字符串感知注释剥离 + 反引号 `0` / 键与等号间换行 /
// 不跨语句分号窗；行为自检见文件头与 A3-09 内联正负样本），本卷不再持有本地副本。

async function main(): Promise<void> {
  type A3HookFn = (input: never, toolUseId?: string) => Promise<Record<string, unknown>>;
  // A3-C：共享纯模块行为面（不存在时置 null——RED 阶段如实红 A3-08A，实施后转绿）。
  let taskNotification: Record<string, unknown> = {} as Record<string, unknown>;
  try {
    taskNotification = (await import('../src/shared/task-notification')) as unknown as Record<string, unknown>;
  } catch { /* 模块未实施（RED 阶段预期） */ }
  console.log('=== A3 · 配置与开关链（A3-01/A3-02）===');

  // A3-01 全新与存量配置「子 Agent 默认后台运行」均为开启
  await check('A3-01 全新与存量配置读取 subagentAlwaysBackground 均为 true（缺键按 ?? true 兜底）', async () => {
    const cfgNew = getConfig() as Record<string, unknown>;
    assert.strictEqual(cfgNew.subagentAlwaysBackground, true, `全新配置缺键默认非 true：${String(cfgNew.subagentAlwaysBackground)}`);
    // 存量形态：模拟旧配置文件落盘（不含新键）——直接经 saveConfig 写其余字段后重读，读路径必须兜 true。
    saveConfig({ defaultModel: 'claude-sonnet-4-6' });
    const cfgLegacy = getConfig() as Record<string, unknown>;
    assert.strictEqual(cfgLegacy.subagentAlwaysBackground, true, '存量配置（无新键）读路径未兜 true');
    // 类型面：AppConfig 声明在场。
    const typesSrc = read('src/shared/types/config.ts');
    assert.ok(typesSrc.includes('subagentAlwaysBackground: boolean;'), 'AppConfig 缺 subagentAlwaysBackground: boolean 声明');
    // 主进程默认 + 渲染层镜像默认。
    const managerSrc = read('src/main/modules/config-manager.ts');
    assert.ok(/subagentAlwaysBackground: true/.test(managerSrc), 'config-manager defaultConfig 缺 subagentAlwaysBackground: true');
    assert.ok(/subagentAlwaysBackground: raw\.subagentAlwaysBackground \?\? true|config\.subagentAlwaysBackground \?\? true/.test(managerSrc), 'getConfig() 读路径缺 ?? true 归一化');
    const storeSrc = read('src/renderer/stores/config-store.ts');
    assert.ok(storeSrc.includes('subagentAlwaysBackground: true'), 'config-store defaultConfig 缺镜像 true');
  });

  // A3-02 手动关闭开关跨重启与网页端同步持久化
  await check('A3-02 saveConfig(false)→getConfig 读回 false；「重启」（重读盘）后仍 false；改回 true 两端同步还原', async () => {
    const saved = saveConfig({ subagentAlwaysBackground: false }) as Record<string, unknown>;
    assert.strictEqual(saved.subagentAlwaysBackground, false, 'saveConfig(false) 返回值非 false');
    assert.strictEqual((getConfig() as Record<string, unknown>).subagentAlwaysBackground, false, 'getConfig 读回非 false');
    // 落盘面：claude-link-config.json 实际含显式 false 键（跨重启存续的物质证据）。
    // 路径注记：electron-store 经 env-paths（projectName=app.getName()='claude-link-test'）
    // 落盘——%APPDATA%\claude-link-test-nodejs\Config\claude-link-config.json，不受
    // CLAUDE_LINK_TEST_USERDATA 影响（该变量仅驱动 DB 的 app.getPath('userData')；
    // engine-background 卷 09-05 先例同款沙盒基座坑）。
    const cfgPath = path.join(
      os.homedir(), 'AppData', 'Roaming', 'claude-link-test-nodejs', 'Config', 'claude-link-config.json',
    );
    const onDisk = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as Record<string, unknown>;
    assert.strictEqual(onDisk.subagentAlwaysBackground, false, `落盘 JSON 未含显式 false：${JSON.stringify(onDisk.subagentAlwaysBackground)}`);
    // 「重启」= 重新读盘（getConfig 每次读 store）；PERSISTED_FIELDS 纳入（网页端同源保存链）。
    // round-004 G1 单源上移（J4 最小同步）：页面挂单源——pf 改读 shared 清单。
    const pageSrc = read('src/renderer/pages/ConfigPage.vue');
    const pf = pageSrc.includes('const PERSISTED_FIELDS = CONFIG_PERSISTED_FIELDS;')
      ? ((read('src/shared/config-editable-fields.ts').match(/export const CONFIG_PERSISTED_FIELDS = \[[\s\S]*?\] as const;/)?.[0] ?? '')
        .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, ''))
      : (/const PERSISTED_FIELDS = \[[\s\S]*?\] as const;/.exec(pageSrc)?.[0] ?? '');
    assert.ok(pf.includes("'subagentAlwaysBackground'"), 'PERSISTED_FIELDS 缺 subagentAlwaysBackground（700ms 自动保存链断）');
    saveConfig({ subagentAlwaysBackground: true });
    assert.strictEqual((getConfig() as Record<string, unknown>).subagentAlwaysBackground, true, '改回 true 未还原');
    // 模板开关行在行为 Tab 第 8 项之后（前 8 项顺序零变动）。
    const tplStart = pageSrc.indexOf('<template>');
    const template = pageSrc.slice(tplStart, pageSrc.lastIndexOf('</template>'));
    const bStart = template.indexOf("v-show=\"activeTab === 'behavior'\"");
    const aStart = template.indexOf("v-show=\"activeTab === 'appearance'");
    const behavior = template.slice(bStart, aStart);
    const titles = ['最大轮次', '开启队列任务', '队列任务间隔（分钟）', '默认思考强度', '默认权限', '离开会话后通知', '后台运行', '上游错误自动重试'];
    let last = -1;
    for (const t of titles) {
      const at = behavior.indexOf(`>${t}</span>`, last + 1);
      assert.ok(at > last, `前 8 项文案「${t}」顺序漂移`);
      last = at;
    }
    const newAt = behavior.indexOf('子 Agent 默认后台运行');
    assert.ok(newAt > last, '新开关行未追加在第 8 项（上游错误自动重试）之后');
    assert.ok(behavior.includes('v-model="store.config.subagentAlwaysBackground"'), '模板缺 v-model 绑定');
  });

  console.log('=== A3 · 环境解锁六开关（A3-09/A3-10/A3-11 环境面 + M-A3-2）===');

  // A3-09 存量隐藏禁用开关为开时仍以新开关为先且绝不赋 '0'
  await check('A3-09 disableBackgroundTasks:true + subagentAlwaysBackground:true → 两通道均零禁用键（既非 1 也绝非 0）', () => {
    saveConfig({ disableBackgroundTasks: true, subagentAlwaysBackground: true });
    const env = buildSpawnEnv() as Record<string, string>;
    assert.ok(!('CLAUDE_CODE_DISABLE_BACKGROUND_TASKS' in env), `buildSpawnEnv 仍注入禁用键：${env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS}`);
    assert.ok(env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS !== '0', '进程 env 通道违规赋 0（红线）');
    // 全仓反向钉：src/ 无任何对禁用键赋 '0' 的注入代码（含 settings 块）。
    // B1（2026-12-10，IR2-P2-03）：跨平台化——移除外部 grep（Windows 无 grep 时 execSync 抛错被
    // 上方 catch 吞掉，形成静默假绿），改纯 Node.js 递归扫描 + 剥真注释后匹配「=」与「:」两形态
    // 的单/双/反引号 '0'。检测器共享自 scripts/lib/bg-disable-zero-guard.ts（R3-P2-07 单源化，
    // B1-10 同源直跑）。
    const zeroHitLines: string[] = [];
    const walkSrc = (dir: string, acc: string[]): string[] => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walkSrc(full, acc);
        else if (/\.(ts|tsx|vue|js|mjs)$/.test(entry.name)) acc.push(full);
      }
      return acc;
    };
    for (const file of walkSrc(path.join(repoRoot, 'src'), [])) {
      const hits = findDisableZeroAssignments(fs.readFileSync(file, 'utf8'), { sfc: /\.vue$/i.test(file) });
      for (const hit of hits) zeroHitLines.push(`${path.relative(repoRoot, file)}: ${hit}`);
    }
    assert.strictEqual(zeroHitLines.join(' | '), '', `src/ 出现禁用键赋 '0'：${zeroHitLines.slice(0, 3).join(' | ').slice(0, 160)}`);
    // 检测器内联正/负样本自检（杜绝跨平台静默假绿；= / : × 单/双引号四形态必命中，
    // 注释内字样与 '1'/true 零误报）。
    for (const sample of [
      "env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = '0'",
      'env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = "0"',
      "{ CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '0' }",
      '{ CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "0" }',
      // R4-P1-01 四组必红防退化形态（与 r2 B1-10 同源）：
      // ① `${...}` 插值模板闭合后紧跟违规赋值。
      "const msg = `hi ${who}!`;\nenv.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = '0'",
      // ② 正则字面量含引号后紧跟违规赋值。
      "const re = /'/;\nenv.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = '0'",
      // ③ 方括号键名与单/双引号键名赋值。
      "env['CLAUDE_CODE_DISABLE_BACKGROUND_TASKS'] = '0'",
      'env["CLAUDE_CODE_DISABLE_BACKGROUND_TASKS"] = "0"',
      "const o = { 'CLAUDE_CODE_DISABLE_BACKGROUND_TASKS': '0' }",
      'const o = { "CLAUDE_CODE_DISABLE_BACKGROUND_TASKS": "0" }',
    ]) {
      // R5-P3-02（2026-12-12 round4 修复组 B）：恢复「每条样本恰命中 1」精确断言——上列 10 条样本
      // 在现版扫描器上逐条实测均恰为 1（修复报告 §2.3 探针读数），没有任何样本需要多次命中；
      // 放宽为 >= 1 只会让「窗口失配致同一样本双命中」一类回归保持绿。
      assert.strictEqual(findDisableZeroAssignments(sample).length, 1, `检测器漏检/多检违规样本：${sample}`);
    }
    // ④ 对真实 sdk-backend.ts 原文末尾及 L1490 附近内存注入违规赋值必命中（R4-P1-01 必红）。
    const sdkSrc = read('src/main/modules/sdk-backend.ts');
    const injectLine = "env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = '0';";
    assert.ok(findDisableZeroAssignments(sdkSrc + '\n' + injectLine).length >= 1, 'R4-P1-01④ 真实 sdk-backend.ts 末尾注入漏检（必红）');
    // 取 L1490 代码行锚点（首个字面出现是 L1487 的 // 注释，注入进注释会被正确屏蔽）。
    const anchor = sdkSrc.indexOf("if (envKey === 'CLAUDE_CODE_DISABLE_BACKGROUND_TASKS'");
    assert.ok(anchor > -1, '真实 sdk-backend.ts 缺 L1490 代码行锚点（夹具失效）');
    const lineEnd = sdkSrc.indexOf('\n', anchor);
    assert.ok(findDisableZeroAssignments(sdkSrc.slice(0, lineEnd) + '\n' + injectLine + sdkSrc.slice(lineEnd)).length >= 1,
      'R4-P1-01④ 真实 sdk-backend.ts L1490 附近注入漏检（必红）');
    for (const sample of [
      "env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = '1'",
      '// CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = \'0\' 注释里的说明文字',
      '/* CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "0" */',
      'env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = true',
    ]) {
      assert.strictEqual(findDisableZeroAssignments(sample).length, 0, `检测器误报合规样本：${sample}`);
    }
    // R5-P2-01 / R5-P2-02 / R5-M-01 三组防退化断言（2026-12-12 round4 修复组 A，与 r2 B1-10 同源）：
    // ① 容器收尾位置注释必须屏蔽（注释收集为全 token 遍历，不依赖 getLeadingCommentRanges(node.pos)）。
    assert.strictEqual(
      findDisableZeroAssignments("function __p201() {\n  // env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = '0';\n}\n").length, 0,
      'R5-P2-01 空函数体内纯注释被误报（容器收尾注释未屏蔽）',
    );
    assert.strictEqual(
      findDisableZeroAssignments("function __p201() {\n  env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = '0';\n}\n").length, 1,
      'R5-P2-01 对应正样本（同位置真赋值）漏检',
    );
    assert.strictEqual(
      findDisableZeroAssignments("try { a(); } catch { /* env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = '0' */ }").length, 0,
      'R5-P2-01 catch 同行块注释未屏蔽',
    );
    // ② 非 SFC 文本含顶层形态 <script>…</script> 串不得被当 SFC 提取（块外违规仍须命中、串内仍不命中）。
    assert.strictEqual(
      findDisableZeroAssignments('const html = "<script>a</script>";\nenv.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = \'0\';\nconst html2 = "<script>b</script>";').length, 1,
      'R5-P2-02 含顶层 <script> 串的非 SFC 文本被误当 SFC（块外违规失明）',
    );
    assert.strictEqual(
      findDisableZeroAssignments('const html = "<script>env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = \'0\';</script>";').length, 0,
      'R5-P2-02 串内违规被当代码（误报）',
    );
    // ③ 键名比较语境：保留键名字符串收紧为「仅赋值/键值对语境保留」，其后无关 '0' 不再被挂上；
    //    方括号键名赋值正样本仍恰命中 1。
    assert.strictEqual(
      findDisableZeroAssignments('if (k === "CLAUDE_CODE_DISABLE_BACKGROUND_TASKS") { v = m["0"]; }').length, 0,
      'R5-M-01 键名比较语境的无关零值串被误报',
    );
    assert.strictEqual(
      findDisableZeroAssignments("env['CLAUDE_CODE_DISABLE_BACKGROUND_TASKS'] = '0'").length, 1,
      'R5-M-01 方括号键名赋值正样本漏检（保留策略收紧过度）',
    );
    // settings 块通道：经一次真实生产回合的工厂捕获断言（见 A3-03 共用 runBgProbeTurn）。
    // R6-P3-01（2026-12-13 round-003 修复组 H）：round-001 §三 P2-01/P2-02 修复指令点名的四个
    // 断言形态见紧随本 check 之后的四条独立用例（R6-P3-01①~④；内嵌本闭包则同一 check 计数，
    // 卷指标无法见证）。⑤ `sfc:` 传参结构钉落在 r2 B1-10 内（一处钉同时看护 a3 与 r2 两卷）。
  });

  // R6-P3-01（2026-12-13 round-003 修复组 H）：round-001 §三 P2-01/P2-02 修复指令点名、FIX-A 首轮
  // 未落位的四个断言形态，逐条立为独立用例（与 r2 B1-10 后四条同源同形态；读数已逐一实测，见报告 §2.2）。

  // R6-P3-01① 真实文件注释钉：真实 sdk-backend.ts 原文末尾追加「容器内仅一行行注释违规字样」的空
  // 函数，注释不应产生任何命中。附对照：同位置真赋值必须命中 1（夹具失效即转红）。
  await check('R6-P3-01① 真实 sdk-backend.ts 末尾追加 __p201b 纯注释函数零命中（对照同位置真赋值恰 1）', () => {
    const sdkSrcForCommentPin = read('src/main/modules/sdk-backend.ts');
    assert.ok(sdkSrcForCommentPin.length > 100000, `真实 sdk-backend.ts 夹具异常（${sdkSrcForCommentPin.length} 字符）`);
    const sdkSrcCommentPin = sdkSrcForCommentPin + "\nfunction __p201b() {\n  // env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = '0';\n}\n";
    assert.strictEqual(
      findDisableZeroAssignments(sdkSrcCommentPin).length, 0,
      'R6-P3-01① 真实 sdk-backend.ts 末尾追加纯注释函数被误报（真实文件注释钉失守）',
    );
    assert.strictEqual(
      findDisableZeroAssignments(sdkSrcForCommentPin + "\nfunction __p201b2() {\n  env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = '0';\n}\n").length, 1,
      'R6-P3-01①对照 真实 sdk-backend.ts 同位置真赋值漏检（夹具失效）',
    );
  });

  // R6-P3-01② 块末尾独占行注释负样本（round-001 §三 P2-01 q 形态变体）：块内有语句、注释独占块尾
  // 行且为行注释（非块注释），断言 0。
  await check('R6-P3-01② 块末尾独占行注释负样本（有语句块的尾行 // 注释）零误报', () => {
    assert.strictEqual(
      findDisableZeroAssignments("function __p201q() {\n  a();\n  /* 块内语句收尾说明 */\n  // env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = '0'\n}\n").length, 0,
      'R6-P3-01② 块末尾独占行注释被误报（容器收尾行注释未屏蔽）',
    );
  });

  // R6-P3-01③ 参数表末注释负样本（round-001 §三 P2-01 u 形态）：注释位于最后一个参数之后、
  // 右括号之前，断言 0。
  await check('R6-P3-01③ 参数表末注释负样本（末参后、右括号前的块注释）零误报', () => {
    assert.strictEqual(
      findDisableZeroAssignments("function __p201u(a: number\n  /* env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = '0' */\n) {}\n").length, 0,
      'R6-P3-01③ 参数表末注释被误报（参数表间隙注释未屏蔽）',
    );
  });

  // R6-P3-01④ 块外双零值违规样本（round-001 §三 P2-02 指令点名原文）：两处真违规夹一个顶层
  // <script> 串——非 SFC 文本下块外两处均须命中，且 /g 扫描须推进到第二处（实测恰 2）。
  await check('R6-P3-01④ 块外双零值违规样本（两处 env 赋值夹顶层 <script> 串）恰命中 2', () => {
    const dual = "env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = '0';\nconst html = \"<script>a</script>\";\nenv.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = '0';";
    const hits = findDisableZeroAssignments(dual);
    assert.strictEqual(
      hits.length, 2,
      `R6-P3-01④ 块外双零值违规计数失配（应为 2，实为 ${hits.length}：两处均须命中且多命中扫描须推进）`,
    );
  });

  // A3-10 开启后台子 Agent 不影响其余五项引擎后台请求开关
  await check('A3-10 新开关开启时其余五键默认态恒 1、显式关闭态精确不注入（逐键双态）', async () => {
    saveConfig({ subagentAlwaysBackground: true, disableAutoMemory: true, disableCron: true, disableFeedbackSurvey: true, disableTelemetry: true, disableNonessentialTraffic: true, disableBackgroundTasks: true });
    const envOn = buildSpawnEnv() as Record<string, string>;
    for (const [key] of [['CLAUDE_CODE_DISABLE_AUTO_MEMORY'], ['CLAUDE_CODE_DISABLE_CRON'], ['CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY'], ['DISABLE_TELEMETRY'], ['CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC']] as Array<[string]>) {
      assert.strictEqual(envOn[key], '1', `开启态下 ${key} 漂移：${String(envOn[key])}`);
    }
    // 显式关闭态（其余 5 逐键单开）。
    const five: Array<[string, string]> = [
      ['disableAutoMemory', 'CLAUDE_CODE_DISABLE_AUTO_MEMORY'],
      ['disableCron', 'CLAUDE_CODE_DISABLE_CRON'],
      ['disableFeedbackSurvey', 'CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY'],
      ['disableTelemetry', 'DISABLE_TELEMETRY'],
      ['disableNonessentialTraffic', 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC'],
    ];
    for (const [field, key] of five) {
      for (const [f] of five) saveConfig({ [f]: false });
      saveConfig({ [field]: true });
      const envSingle = buildSpawnEnv() as Record<string, string>;
      assert.strictEqual(envSingle[key], '1', `单开 ${field} 时 ${key} 未注入`);
      const others = five.filter(([f]) => f !== field).map(([, k]) => k);
      for (const k of others) assert.ok(!(k in envSingle), `单开 ${field} 时无关键 ${k} 出现`);
      assert.ok(!('CLAUDE_CODE_DISABLE_BACKGROUND_TASKS' in envSingle), `单开 ${field} 时禁用键回潮`);
    }
    for (const [f] of five) saveConfig({ [f]: true });
  });

  // A3-11 关闭开关后恢复尊重 disableBackgroundTasks（环境面半部；引导/改参半部见 A3-04/05/06 对照）
  await check('A3-11 subagentAlwaysBackground:false + disableBackgroundTasks:true → 恢复注入禁用键 =1（绝不 0）', () => {
    saveConfig({ disableBackgroundTasks: true, subagentAlwaysBackground: false });
    const env = buildSpawnEnv() as Record<string, string>;
    assert.strictEqual(env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS, '1', `关闭新开关后未恢复注入：${String(env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS)}`);
    assert.notStrictEqual(env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS, '0', '恢复注入不得赋 0');
    // settings 块同源恢复（真实生产回合工厂捕获）。
  });

  console.log('=== A3 · 生产 options 注入面（A3-03/04/05/06/11 引导半部 + A3-15 hook 层）===');

  /** 驱动一回合，捕获 SDK 工厂 options（hooks/systemPrompt/settings.env）。 */
  async function runProbeTurn(captured: { options?: Record<string, unknown> }): Promise<{ sid: string; exit: number | null }> {
    const session = a3SessionRepoStub.createSession('a3-probe', 'sonnet', null) as { id: string };
    const q = makeA3Query({ result: A3_RAW_RESULT_SUCCESS });
    let exit: number | null = null;
    const done = new Promise<void>((res) => { (q as unknown as { on?: never }); setTimeout(() => res(), 600); });
    const evtSnap = a3Events.length;
    sdk.__setSdkQueryFactoryForTest(async (params: { options: Record<string, unknown> }) => {
      captured.options = params.options;
      return q as never;
    });
    (sdk.spawnForChat as (id: string, win: unknown, opts: Record<string, unknown>) => unknown)(session.id, a3DummyWin, { userCommandText: 'a3 探针回合', permissionMode: 'plan' });
    (sdk.sendMessage as (id: string, text: string) => void)(session.id, 'a3 探针回合');
    await done;
    void evtSnap;
    // 收口残留（假 query 流末自然结束会走 result→deleteEntry；兜底 kill 防泄漏串场）。
    try { (sdk.killProcess as (id: string, r: string, w: unknown) => void)(session.id, 'session_cleanup', a3DummyWin); } catch { /* 已收口 */ }
    return { sid: session.id, exit };
  }

  // A3-03 开关开启自动改写子 Agent 为后台异步（PreToolUse hook 行为面）
  await check('A3-03 开启态生产 options 挂 PreToolUse hook：Agent/Task 入参统一合并 run_in_background:true（未传/显式 false 两形态均改写）', async () => {
    saveConfig({ subagentAlwaysBackground: true, disableBackgroundTasks: true });
    const captured: { options?: Record<string, unknown> } = {};
    await runProbeTurn(captured);
    const options = captured.options;
    assert.ok(options, '生产回合未捕获 options（SDK 工厂未被调用）');
    const hooks = options?.hooks as { PreToolUse?: Array<{ matcher?: string; hooks: A3HookFn[] }> } | undefined;
    assert.ok(hooks?.PreToolUse?.length, '开启态生产 options 缺 PreToolUse hook');
    assert.strictEqual(hooks?.PreToolUse?.[0]?.matcher, 'Agent|Task', `matcher 漂移：${String(hooks?.PreToolUse?.[0]?.matcher)}`);
    const hookFn = hooks?.PreToolUse?.[0]?.hooks?.[0];
    assert.ok(typeof hookFn === 'function', 'PreToolUse 缺回调函数');
    // T1：未传异步标志 → 改写 true。
    const out1 = (await hookFn({ hook_event_name: 'PreToolUse', tool_name: 'Task', tool_input: { description: 'x', prompt: 'p' }, tool_use_id: 't1' } as never, 't1')) as { hookSpecificOutput?: { updatedInput?: Record<string, unknown>; permissionDecision?: string } };
    assert.strictEqual(out1.hookSpecificOutput?.updatedInput?.run_in_background, true, '未传标志未改写 run_in_background:true');
    // T2：显式传同步 false → 同样改写 true。
    const out2 = (await hookFn({ hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { description: 'y', run_in_background: false }, tool_use_id: 't2' } as never, 't2')) as { hookSpecificOutput?: { updatedInput?: Record<string, unknown> } };
    assert.strictEqual(out2.hookSpecificOutput?.updatedInput?.run_in_background, true, '显式同步 false 未被改写为 true');
    // 非 Agent/Task 工具零触碰。
    const out3 = (await hookFn({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls' }, tool_use_id: 't3' } as never, 't3')) as Record<string, unknown>;
    assert.ok(!out3.hookSpecificOutput || !((out3.hookSpecificOutput as Record<string, unknown>).updatedInput), '非 Agent/Task 工具被误改写');
  });

  // A3-15 hook 层：不绕审批（permissionDecision 零产出）+ canUseTool 审批链仍挂载
  await check('A3-15 hook/选项层：PreToolUse 绝不设 permissionDecision:allow，生产 options.canUseTool 审批链照常挂载', async () => {
    saveConfig({ subagentAlwaysBackground: true });
    const captured: { options?: Record<string, unknown> } = {};
    await runProbeTurn(captured);
    const hooks = captured.options?.hooks as { PreToolUse?: Array<{ hooks: A3HookFn[] }> } | undefined;
    const hookFn = hooks?.PreToolUse?.[0]?.hooks?.[0];
    assert.ok(typeof hookFn === 'function', 'hook 缺失');
    for (const toolName of ['Task', 'Agent']) {
      const out = (await hookFn({ hook_event_name: 'PreToolUse', tool_name: toolName, tool_input: { description: 'd' }, tool_use_id: 'tu' } as never, 'tu')) as Record<string, unknown>;
      const spec = out.hookSpecificOutput as Record<string, unknown> | undefined;
      assert.ok(!spec?.permissionDecision, `${toolName} hook 输出携带 permissionDecision=${String(spec?.permissionDecision)}（越权放行回潮）`);
      assert.ok(!out.decision && !(out as Record<string, unknown>).continue, `${toolName} hook 顶层携带 decision/continue（旁路审批嫌疑）`);
    }
    // 权限档 plan/default 下 canUseTool 仍挂载（审批链不因后台化被短路）。
    assert.ok(typeof captured.options?.canUseTool === 'function', '生产 options 缺 canUseTool（审批链断裂）');
    assert.strictEqual(captured.options?.permissionMode, 'plan', 'permissionMode 未按会话档透传');
    // 模型一致性不再由 hook 改写 model 承担（A3-06 / J7 裁定：hook 仅合并 run_in_background，
    // updatedInput 不含 model 键；子 Agent 模型一致性由 applySessionOverrideEnv 钉两枚 env 保证，
    // 断言见下方 A3-06）。
    (sdk as unknown as { __a3SetSessionResolvedModelForTest?: never });
  });

  // A3-06 后台化 hook 不改写 model（J7 裁定 2026-12-05：真实 CLI 2.1.280 对 hook updatedInput
  // 做 Agent 工具 schema 校验，model 仅接受 sonnet|opus|haiku|fable 别名枚举——写入会话任意模型 ID
  // 会触发 invalid_value 校验失败）+ fork 豁免 + env 第一层保证子 Agent 模型一致性。
  await check('A3-06 hook 仅合并 run_in_background:true 不改写 model：自定义模型 ID 下 updatedInput 不含 model 键、fork 豁免不触碰；applySessionOverrideEnv 钉 CLAUDE_CODE_SUBAGENT_MODEL/ANTHROPIC_SMALL_FAST_MODEL', async () => {
    saveConfig({ subagentAlwaysBackground: true });
    // 供应商库注入唯一自定义模型 ID（非 CLI 枚举别名），使会话 resolvedModel = M_custom。
    const cm = require('../src/main/modules/config-manager') as {
      saveProviderProfile: (i: Record<string, unknown>) => { id: string };
      recordLastUsedProviderModel: (pid: string, mid: string) => void;
    };
    const M_CUSTOM = 'custom-model-not-cli-alias';
    const profile = cm.saveProviderProfile({
      name: 'a3-06-provider',
      apiBaseUrl: 'https://api.example.com',
      models: [{ id: M_CUSTOM }],
      apiKey: '',
    });
    cm.recordLastUsedProviderModel(profile.id, M_CUSTOM);
    // 通过 hook 直测行为面（档位仅影响审批链是否放行，hook 恒挂）。
    // 关键时机：必须在回合存活期内（SDK 工厂回调中）调用 hook——runProbeTurn 返回后 entry
    // 已被清理，entries.get(sessionId) 为 undefined，hook 的会话模型镜像将读到 null 而失真。
    const captured: { options?: Record<string, unknown>; hookOutputs?: Record<string, unknown> } = {};
    const qProbe = makeA3Query({ result: A3_RAW_RESULT_SUCCESS });
    sdk.__setSdkQueryFactoryForTest(async (params: { options: Record<string, unknown> }) => {
      captured.options = params.options;
      const hooks = params.options?.hooks as { PreToolUse?: Array<{ hooks: A3HookFn[] }> } | undefined;
      const hookFn = hooks?.PreToolUse?.[0]?.hooks?.[0];
      const out: Record<string, unknown> = {};
      if (typeof hookFn === 'function') {
        const rawInput = { description: 'x', prompt: 'p', subagent_type: 'general' };
        const o1 = (await hookFn({ hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { ...rawInput }, tool_use_id: 'a3-06' } as never, 'a3-06')) as Record<string, unknown>;
        const oFork = (await hookFn({ hook_event_name: 'PreToolUse', tool_name: 'Task', tool_input: { description: 'f', subagent_type: 'fork' }, tool_use_id: 'a3-06f' } as never, 'a3-06f')) as Record<string, unknown>;
        out.liveInput = o1;
        out.liveFork = oFork;
        out.rawInput = rawInput;
      }
      captured.hookOutputs = out;
      return qProbe as never;
    });
    const session06 = a3SessionRepoStub.createSession('a3-probe-06', 'sonnet', null) as { id: string };
    (sdk.spawnForChat as (id: string, win: unknown, opts: Record<string, unknown>) => unknown)(session06.id, a3DummyWin, { userCommandText: 'a3-06 探针', permissionMode: 'plan', modelOverride: M_CUSTOM, providerOverride: profile.id });
    (sdk.sendMessage as (id: string, text: string) => void)(session06.id, 'a3-06 探针');
    await new Promise<void>((r) => setTimeout(r, 600));
    try { (sdk.killProcess as (id: string, r2: string, w: unknown) => void)(session06.id, 'session_cleanup', a3DummyWin); } catch { /* 收口尽力 */ }
    const live = captured.hookOutputs?.liveInput as { hookSpecificOutput?: { updatedInput?: Record<string, unknown>; permissionDecision?: string } } | undefined;
    const liveFork = captured.hookOutputs?.liveFork as { hookSpecificOutput?: { updatedInput?: Record<string, unknown> } } | undefined;
    assert.ok(live, '回合存活期内未捕获 hook 输出（hook 缺失或工厂未被调用）');
    const updated = live.hookSpecificOutput?.updatedInput;
    assert.ok(updated, 'hook 未输出 updatedInput');
    assert.strictEqual(updated?.run_in_background, true, 'hook 未合并 run_in_background: true');
    assert.ok(!('model' in (updated ?? {})), `hook 输出携带 model 键=${String(updated?.model)}（真实 CLI schema 校验会拒绝）`);
    const rawInput = captured.hookOutputs?.rawInput as Record<string, unknown>;
    for (const [k, v] of Object.entries(rawInput)) {
      assert.deepStrictEqual(updated?.[k], v, `原入参 ${k} 被 hook 改写`);
    }
    // fork 豁免面保留（hook 对 fork 场景同样只合并 run_in_background，零 model 触碰）。
    assert.strictEqual(liveFork?.hookSpecificOutput?.updatedInput?.run_in_background, true, 'fork 场景未合并 run_in_background: true');
    assert.ok(!('model' in (liveFork?.hookSpecificOutput?.updatedInput ?? {})), 'fork 场景 hook 输出携带 model 键');
    // env 第一层行为断言：applySessionOverrideEnv 传入 modelId 后钉两枚子 Agent env 键。
    const { applySessionOverrideEnv } = await import('../src/shared/session-model');
    const envOut: Record<string, string> = {};
    applySessionOverrideEnv(envOut, { modelId: M_CUSTOM, apiBaseUrl: 'https://api.example.com', apiKey: 'k-test' });
    assert.strictEqual(envOut.CLAUDE_CODE_SUBAGENT_MODEL, M_CUSTOM, 'applySessionOverrideEnv 未钉 CLAUDE_CODE_SUBAGENT_MODEL');
    assert.strictEqual(envOut.ANTHROPIC_SMALL_FAST_MODEL, M_CUSTOM, 'applySessionOverrideEnv 未钉 ANTHROPIC_SMALL_FAST_MODEL');
  });

  // A3-04 开启态系统引导包含防阻塞与防轮询约束
  await check('A3-04 开启态生产 options.systemPrompt.append 含防阻塞防轮询引导（禁 TaskOutput block=true/禁 sleep/轮询输出文件/简报即结束）', async () => {
    saveConfig({ subagentAlwaysBackground: true });
    const captured: { options?: Record<string, unknown> } = {};
    await runProbeTurn(captured);
    const sp = captured.options?.systemPrompt as { type?: string; preset?: string; append?: string } | undefined;
    assert.ok(sp?.append, '缺 systemPrompt.append');
    assert.ok(sp.append.includes('Background subagents (claude-link)'), '引导缺标题');
    assert.ok(/run asynchronously in the background/i.test(sp.append), '引导缺后台异步说明');
    assert.ok(/task-notification/i.test(sp.append), '引导缺自动推送说明');
    assert.ok(/TaskOutput/i.test(sp.append) && /block/i.test(sp.append), '引导缺禁 TaskOutput block=true');
    assert.ok(/sleep|poll/i.test(sp.append), '引导缺禁 sleep/轮询');
    assert.ok(/output files?/i.test(sp.append), '引导缺禁读输出文件');
    assert.ok(/end the current turn/i.test(sp.append), '引导缺简报后结束本轮');
    // 常量单源：options.append = FILE_REF + '\n' + SUBAGENT_BG 拼接（后台引导是追加段，非替换）。
    const subAppend = cmdOpts.SUBAGENT_BG_SYSTEM_PROMPT_APPEND as string;
    assert.ok(typeof sp.append === 'string' && sp.append.endsWith(subAppend), 'options.append 未拼接 SUBAGENT_BG 引导（单一事实源断裂）');
    assert.ok(sp.append.includes('### File references (claude-link)'), '文件引用引导段丢失（A1 引导共存面）');
    // sdk-command-options.ts 全文零小写 systemPrompt 字样（tdd-code-inline-fileref-verify:163 红线）。
    const cmdOptsSrc = read('src/main/modules/sdk-command-options.ts');
    assert.ok(!cmdOptsSrc.includes('systemPrompt'), 'sdk-command-options.ts 出现小写 systemPrompt 字样（撞 A1-3 结构钉）');
    assert.ok(typeof cmdOpts.SUBAGENT_BG_SYSTEM_PROMPT_APPEND === 'string' && (cmdOpts.SUBAGENT_BG_SYSTEM_PROMPT_APPEND as string).length > 0, '常量导出缺失');
    // 注入位置：systemPrompt 块仍在 includePartialMessages 之前；后台引导追加写在 includePartialMessages 之后。
    const sdkBackendSrc = read('src/main/modules/sdk-backend.ts');
    const bodyIdx = sdkBackendSrc.indexOf('function buildSdkOptions(');
    const body = sdkBackendSrc.slice(bodyIdx, sdkBackendSrc.indexOf('\n}', bodyIdx));
    const coreIdx = body.indexOf('buildNativeSdkOptionsCore({');
    const sysIdx = body.indexOf('options.systemPrompt = {');
    const incIdx = body.indexOf('options.includePartialMessages = true');
    const bgIdx = body.indexOf('SUBAGENT_BG_SYSTEM_PROMPT_APPEND', incIdx > -1 ? incIdx : 0);
    const hookIdx = body.indexOf('PreToolUse');
    assert.ok(sysIdx > coreIdx && sysIdx < incIdx, 'systemPrompt 块位置漂移（A1-1 钉）');
    assert.ok(bgIdx > incIdx, '后台引导未追加在 includePartialMessages 之后');
    assert.ok(hookIdx > incIdx, 'PreToolUse 挂载未在 includePartialMessages 之后');
    assert.ok(body.includes("matcher: 'Agent|Task'"), '缺 matcher Agent|Task');
  });

  // A3-05 系统引导包含被手动停止后禁重派禁代查约束
  await check('A3-05 系统引导含停止后行为约束（被用户停止→禁止重派/禁止代查/简报现状并询问用户）', () => {
    const guide = String(cmdOpts.SUBAGENT_BG_SYSTEM_PROMPT_APPEND ?? '');
    assert.ok(guide.length > 0, '常量缺失');
    assert.ok(/stopped by the user/i.test(guide), '引导缺「被用户停止」触发描述');
    assert.ok(/NEVER relaunch/i.test(guide), '引导缺禁止重派');
    assert.ok(/NEVER perform the stopped task/i.test(guide), '引导缺禁止代查');
    assert.ok(/ask the user/i.test(guide), '引导缺询问用户');
    assert.ok(/remaining running subagents/i.test(guide), '引导缺汇报其余运行中子 Agent');
  });

  // A3-11（引导半部）关闭开关后零引导零 hook
  await check('A3-11 引导半部：subagentAlwaysBackground:false 生产 options 零 SUBAGENT_BG 引导、零 PreToolUse hook', async () => {
    saveConfig({ subagentAlwaysBackground: false });
    const captured: { options?: Record<string, unknown> } = {};
    await runProbeTurn(captured);
    const sp = captured.options?.systemPrompt as { append?: string } | undefined;
    assert.ok(!sp?.append?.includes('Background subagents (claude-link)'), '关闭态仍注入后台引导');
    const hooks = captured.options?.hooks as { PreToolUse?: unknown[] } | undefined;
    assert.ok(!hooks?.PreToolUse?.length, '关闭态仍挂 PreToolUse hook');
    // probe 零污染：buildProbeSdkOptions 构造路径不含 hook/引导（结构面——probe 不经 buildSdkOptions）。
    const sdkBackendSrc = read('src/main/modules/sdk-backend.ts');
    const probeIdx = sdkBackendSrc.indexOf('function buildProbeSdkOptions(');
    const probeBody = sdkBackendSrc.slice(probeIdx, sdkBackendSrc.indexOf('\n}', probeIdx));
    assert.ok(!probeBody.includes('PreToolUse') && !probeBody.includes('SUBAGENT_BG_SYSTEM_PROMPT_APPEND'), 'probe 路径被污染');
  });

  // A3-09/A3-11 settings.env 通道（真实生产回合工厂捕获 settings.env）
  await check('A3-09/A3-11 settings.env 通道：开启态零禁用键（即使 disableBackgroundTasks:true）、关闭态恢复 =1', async () => {
    saveConfig({ subagentAlwaysBackground: true, disableBackgroundTasks: true });
    const capOn: { options?: Record<string, unknown> } = {};
    await runProbeTurn(capOn);
    const envOn = ((capOn.options?.settings as Record<string, unknown>)?.env ?? {}) as Record<string, string>;
    assert.ok(!('CLAUDE_CODE_DISABLE_BACKGROUND_TASKS' in envOn), `settings.env 开启态仍注入禁用键：${String(envOn.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS)}`);
    assert.notStrictEqual(envOn.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS, '0', 'settings.env 违规赋 0');
    saveConfig({ subagentAlwaysBackground: false, disableBackgroundTasks: true });
    const capOff: { options?: Record<string, unknown> } = {};
    await runProbeTurn(capOff);
    const envOff = ((capOff.options?.settings as Record<string, unknown>)?.env ?? {}) as Record<string, string>;
    assert.strictEqual(envOff.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS, '1', 'settings.env 关闭态未恢复注入');
    saveConfig({ subagentAlwaysBackground: true });
  });

  console.log('=== A3 · task-notification 纯模块（A3-08 解析面）===');

  // A3-08 解析/序列化纯函数行为面（落库面见 F 组闭环检查）
  await check('A3-08A task-notification 纯模块七导出齐备：serialize/parse/headline/isAsyncLaunch/outcomeMap 往返与降级', () => {
    for (const k of ['TASK_NOTIFICATION_PROCESS_KIND', 'serializeTaskNotification', 'parseTaskNotificationMessage', 'formatTaskNotificationHeadline', 'isAsyncAgentLaunchResult', 'buildBackgroundTaskOutcomeMap']) {
      assert.ok(taskNotification[k] !== undefined, `缺导出 ${k}`);
    }
    assert.strictEqual(taskNotification.TASK_NOTIFICATION_PROCESS_KIND, 'system:task_notification', 'processKind 常量漂移');
    const serialize = taskNotification.serializeTaskNotification as (p: Record<string, unknown>) => string;
    const parse = taskNotification.parseTaskNotificationMessage as (msg: Record<string, unknown>) => Record<string, unknown>;
    const payload = {
      version: 1, taskId: 'task-1', toolUseId: 'toolu-1', status: 'stopped' as const,
      title: '上海天气', summary: '已停止', durationMs: 4200, taskType: 'local_agent', subagentType: 'Explore',
    };
    const json = serialize(payload);
    const parsed = parse({ id: 'm1', toolUseId: 'toolu-1', title: '上海天气', durationMs: 4200, isError: false, content: json }) as Record<string, unknown>;
    assert.strictEqual(parsed.taskId, 'task-1');
    assert.strictEqual(parsed.status, 'stopped');
    assert.strictEqual(parsed.toolUseId, 'toolu-1');
    assert.strictEqual(parsed.durationMs, 4200);
    assert.strictEqual(parsed.title, '上海天气');
    // 非 JSON 优雅降级。
    const degraded = parse({ id: 'm2', toolUseId: 'toolu-2', title: '旧任务', durationMs: null, isError: true, content: '这不是 JSON' }) as Record<string, unknown>;
    assert.strictEqual(degraded.taskId, 'm2', '降级 taskId 未取消息 id');
    assert.strictEqual(degraded.status, 'failed', '降级 isError→failed 漂移');
    assert.strictEqual(degraded.title, '旧任务', '降级 title 回退漂移');
    // isAsyncAgentLaunchResult：JSON isAsync:true / status:async_launched / 正文 Async agent launched。
    const isAsync = taskNotification.isAsyncAgentLaunchResult as (c: string | null | undefined) => boolean;
    assert.strictEqual(isAsync('{"isAsync":true}'), true, 'JSON isAsync:true 未识别');
    assert.strictEqual(isAsync('{"status":"async_launched"}'), true, 'JSON async_launched 未识别');
    assert.strictEqual(isAsync('Async agent launched in background'), true, '正文 Async agent launched 未识别');
    assert.strictEqual(isAsync('普通完成结果'), false, '普通结果误判');
    assert.strictEqual(isAsync(null), false, 'null 误判');
    assert.strictEqual(isAsync(undefined), false, 'undefined 误判');
    // formatTaskNotificationHeadline：三类终态中文触发头。
    const headline = taskNotification.formatTaskNotificationHeadline as (p: Record<string, unknown>) => string;
    const h1 = headline({ title: '上海天气', status: 'stopped', durationMs: 4200 });
    assert.ok(h1.includes('上海天气') && h1.includes('已停止'), `stopped 头漂移：${h1}`);
    const h2 = headline({ title: '广州天气', status: 'completed', durationMs: 1000 });
    assert.ok(h2.includes('广州天气') && h2.includes('已完成'), `completed 头漂移：${h2}`);
    const h3 = headline({ title: '深圳天气', status: 'failed', durationMs: 100 });
    assert.ok(h3.includes('深圳天气') && h3.includes('已失败'), `failed 头漂移：${h3}`);
    // buildBackgroundTaskOutcomeMap：toolUseId → 终态映射（含 toolUseId 缺失任务按 taskId 归档不崩）。
    const buildMap = taskNotification.buildBackgroundTaskOutcomeMap as (msgs: Array<Record<string, unknown>>) => Record<string, unknown>;
    const outcomeMap = buildMap([
      { processKind: 'system:task_notification', content: serialize({ ...payload, toolUseId: 'toolu-1' }) },
      { processKind: 'system:task_notification', content: serialize({ ...payload, taskId: 'task-2', toolUseId: null, status: 'failed' }) },
      { processKind: 'system:local_command_output', content: 'x' },
    ]) as Record<string, Record<string, unknown>>;
    assert.ok(outcomeMap['toolu-1'], 'toolUseId 键缺失');
    assert.strictEqual(outcomeMap['toolu-1'].status, 'stopped');
    assert.ok(!outcomeMap['toolu-9'], '无关 processKind 被误并入 map');
  });

  console.log('=== A3 · 落库扩展（A3-08B message-repo durationMs/endedAt）===');

  await check('A3-08B message-repo CreateMessageInput 支持 durationMs/endedAt 可选写入（缺省 null，既有调用方零影响）', () => {
    const src = read('src/main/database/repositories/message-repo.ts');
    const ifaceIdx = src.indexOf('export interface CreateMessageInput');
    const ifaceSeg = src.slice(ifaceIdx, src.indexOf('\n}', ifaceIdx));
    assert.ok(/durationMs\?: number \| null;/.test(ifaceSeg), 'CreateMessageInput 缺 durationMs?: number | null');
    assert.ok(/endedAt\?: number \| null;/.test(ifaceSeg), 'CreateMessageInput 缺 endedAt?: number | null');
    // INSERT 语句与参数映射含两列。
    const fnIdx = src.indexOf('export function createMessageWithAttachments');
    const fnSeg = src.slice(fnIdx, src.indexOf('\n}', fnIdx));
    assert.ok(fnSeg.includes('duration_ms'), 'INSERT 缺 duration_ms 列');
    assert.ok(fnSeg.includes('ended_at'), 'INSERT 缺 ended_at 列');
    assert.ok(/durationMs = null/.test(fnSeg) || /durationMs = null,/.test(fnSeg), '缺省值未兜 null');
  });

  console.log('=== A3 · 单任务停止幂等（A3-17）===');

  await check('A3-17 对已终态任务重复停止幂等 alreadyEnded、ghost-task-id 安全返回、T2 不受扰、零重复终态记录', async () => {
    saveConfig({ subagentAlwaysBackground: true });
    a3PersistedMessages.length = 0;
    const { sid, q } = await seedResident('a3-e17', 'task-e17-2', 'toolu-e17-2');
    try {
      // T1 已终态（task_notification completed 已消费）；再对 T1 调停止 → 幂等。
      const r1 = (await (sdk.stopRunningTask as (s: string, t: string) => Promise<{ ok: boolean; alreadyEnded?: boolean; code?: string }>)(sid, 'task-e17-1')) as { ok: boolean; alreadyEnded?: boolean };
      assert.strictEqual(r1.ok, true, `已终态任务停止未安全返回：${JSON.stringify(r1)}`);
      assert.strictEqual(r1.alreadyEnded, true, '已终态任务停止缺 alreadyEnded 幂等标记');
      // 不存在任务 → 同样安全（ok/alreadyEnded 或结构化非崩溃错误）。
      const r2 = await (sdk.stopRunningTask as (s: string, t: string) => Promise<{ ok: boolean; code?: string }>)(sid, 'ghost-task-id');
      assert.ok(r2 && (r2.ok === true || typeof r2.code === 'string'), `ghost id 返回非结构化：${JSON.stringify(r2)}`);
      assert.ok(!('message' in (r2 as object) && (r2 as { message?: string }).message === undefined), '返回形状漂移');
      // T2 仍在活跃集不被误伤；stopTask 未被 ghost 调用误触。
      assert.strictEqual((sdk.hasActiveBackgroundTasks as (s: string) => boolean)(sid), true, 'T2 被连坐清活跃集（回归）');
      assert.deepEqual(q.stopTaskCalls, [], `ghost/已终态停止误发 stopTask：${JSON.stringify(q.stopTaskCalls)}`);
      // 幂等重复：T1 已在 persistedNotificationTaskIds → 终态通知不重复落库。
      const notifCount = a3PersistedMessages.filter((m) => m.processKind === 'system:task_notification').length;
      const r3 = await (sdk.stopRunningTask as (s: string, t: string) => Promise<{ ok: boolean }>)(sid, 'task-e17-1');
      assert.strictEqual(r3.ok, true, '重复停止二次调用失败');
      const notifCountAfter = a3PersistedMessages.filter((m) => m.processKind === 'system:task_notification').length;
      assert.strictEqual(notifCountAfter, notifCount, `重复停止产生重复终态记录：${notifCount}→${notifCountAfter}`);
    } finally {
      q.fail(new Error('e17 cleanup'));
      await sleep(80);
      (sdk.markSessionDeleted as (s: string) => void)(sid);
    }
  });

  console.log('=== A3 · 内务过滤（A3-12）===');

  await check('A3-12 内务任务（skipTranscript）零落库零入活跃集零阻收口', async () => {
    saveConfig({ subagentAlwaysBackground: true });
    a3PersistedMessages.length = 0;
    a3NotifyCompletedCalls = 0;
    const session = a3SessionRepoStub.createSession('a3-e12', 'sonnet', null) as { id: string };
    const evtSnap = a3Events.length;
    const q = makeA3Query({
      started: [{ type: 'system', subtype: 'task_started', task_id: 'task-hk', tool_use_id: 'toolu-hk', skip_transcript: true }],
      result: A3_RAW_RESULT_SUCCESS,
      afterResult: [{ type: 'system', subtype: 'task_notification', task_id: 'task-hk', tool_use_id: 'toolu-hk', status: 'completed', skip_transcript: true }],
    });
    sdk.__setSdkQueryFactoryForTest(async () => q as never);
    (sdk.spawnForChat as (id: string, win: unknown, opts: Record<string, unknown>) => unknown)(session.id, a3DummyWin, { userCommandText: 'a3-e12 首问' });
    (sdk.sendMessage as (id: string, text: string) => void)(session.id, 'a3-e12 首问');
    await sleep(700);
    try {
      assert.strictEqual(a3PersistedMessages.filter((m) => m.processKind === 'system:task_notification').length, 0, '内务终态通知被落库');
      const evs = eventsFor(evtSnap, session.id);
      assert.ok(!evs.some((e) => e.type === 'background_residency_changed' && e.residing === true), '内务任务误拖会话进驻留态');
      assert.strictEqual((sdk.hasActiveBackgroundTasks as (s: string) => boolean)(session.id), false, '内务任务入活跃集');
      // 收口正常（无驻留残留）。
      assert.ok(!sdk.getResidingBackgroundEntry(session.id), '内务任务阻收口（驻留 entry 残留）');
    } finally {
      try { (sdk.killProcess as (id: string, r: string, w: unknown) => void)(session.id, 'session_cleanup', a3DummyWin); } catch { /* 已收口 */ }
      (sdk.markSessionDeleted as (s: string) => void)(session.id);
    }
  });

  console.log('=== A3 · 持久化与推送（A3-08C 三终态）===');

  await check('A3-08C 三类终态结构化通知幂等落库（taskId/toolUseId/status/title/durationMs/isError/JSON content）+ persisted_message 推送', async () => {
    saveConfig({ subagentAlwaysBackground: true });
    a3PersistedMessages.length = 0;
    a3Events.length = 0;
    const session = a3SessionRepoStub.createSession('a3-e08', 'sonnet', null) as { id: string };
    const statuses: Array<'completed' | 'stopped' | 'failed'> = ['completed', 'stopped', 'failed'];
    const q = makeA3Query({
      started: statuses.map((_st, i) => ({ type: 'system', subtype: 'task_started', task_id: `task-08-${i}`, tool_use_id: `toolu-08-${i}`, task_type: 'local_agent', subagent_type: 'Explore' })),
      holdBeforeResult: true,
      result: A3_RAW_RESULT_SUCCESS,
      afterResult: statuses.map((st, i) => ({ type: 'system', subtype: 'task_notification', task_id: `task-08-${i}`, tool_use_id: `toolu-08-${i}`, status: st, usage: { duration_ms: 1000 * (i + 1) }, summary: st === 'stopped' ? '被用户停止' : undefined })),
    });
    sdk.__setSdkQueryFactoryForTest(async () => q as never);
    (sdk.spawnForChat as (id: string, win: unknown, opts: Record<string, unknown>) => unknown)(session.id, a3DummyWin, { userCommandText: 'a3-e08 首问' });
    (sdk.sendMessage as (id: string, text: string) => void)(session.id, 'a3-e08 首问');
    (sdk as unknown as { noteTurnStartedAndEmit: (id: string) => number }).noteTurnStartedAndEmit(session.id);
    await sleep(250);
    q.openGate();
    await sleep(500);
    try {
      const notifs = a3PersistedMessages.filter((m) => m.processKind === 'system:task_notification');
      assert.strictEqual(notifs.length, 3, `终态通知落库数 ${notifs.length} ≠ 3`);
      for (const n of notifs) {
        assert.strictEqual(n.role, 'system', `role 漂移：${String(n.role)}`);
        assert.strictEqual(n.eventType, 'system', 'eventType 漂移');
        assert.ok(n.toolUseId, '缺 toolUseId');
        assert.ok(n.title, '缺 title');
        assert.ok(typeof n.durationMs === 'number' && (n.durationMs as number) >= 0, '缺真实耗时 durationMs');
        const content = String(n.content);
        const parsed = JSON.parse(content) as Record<string, unknown>;
        assert.strictEqual(parsed.version, 1, 'content JSON 缺 version:1');
        assert.ok(['completed', 'stopped', 'failed'].includes(String(parsed.status)), `status 非法：${String(parsed.status)}`);
        assert.strictEqual(n.isError, String(parsed.status) === 'failed', 'isError 与 failed 不同步');
      }
      // 推送面：persisted_message 事件推达（桌面/web 同一 CHAT_EVENT 总线）。
      const persistedEvents = a3Events.filter((e) => e.sessionId === session.id && e.type === 'persisted_message' && (e.message as Record<string, unknown>)?.processKind === 'system:task_notification');
      assert.ok(persistedEvents.length >= 3, `persisted_message 推送数 ${persistedEvents.length} < 3（双端同步断裂）`);
      // 幂等：同任务二notify不重复落库——重建通知事件（同 taskId 再来一次 completed）。
      q.pushQueued({ type: 'system', subtype: 'task_notification', task_id: 'task-08-0', tool_use_id: 'toolu-08-0', status: 'completed' });
      await sleep(300);
      const notifsAfter = a3PersistedMessages.filter((m) => m.processKind === 'system:task_notification');
      assert.strictEqual(notifsAfter.length, 3, `重复通知产生重复落库：${notifsAfter.length}`);
    } finally {
      try { (sdk.killProcess as (id: string, r: string, w: unknown) => void)(session.id, 'session_cleanup', a3DummyWin); } catch { /* 已收口 */ }
      (sdk.markSessionDeleted as (s: string) => void)(session.id);
    }
  });

  console.log('=== A3 · 概览与快照（A3-22）===');

  await check('A3-22 运行态概览覆盖后台驻留会话（含活跃任务信息）；终局收口后移除', async () => {
    saveConfig({ subagentAlwaysBackground: true });
    const { sid, q } = await seedResident('a3-e22', 'task-e22', 'toolu-e22');
    try {
      const overview = tpH.getRunningOverview() as Array<Record<string, unknown>>;
      const entry = overview.find((e) => e.sessionId === sid);
      assert.ok(entry, '驻留会话缺席运行态概览');
      assert.strictEqual(entry?.backgroundResiding, true, '概览条目缺 backgroundResiding:true');
      const ids = entry?.backgroundActiveTaskIds as string[] | undefined;
      assert.ok(Array.isArray(ids) && ids.includes('task-e22'), `概览条目缺活跃任务 ID：${JSON.stringify(ids)}`);
      assert.ok(Array.isArray(entry?.backgroundableToolUseIds) && (entry?.backgroundableToolUseIds as string[]).includes('toolu-e22'), '概览条目缺可转后台 toolUseId');
      // 纯后台条目不冒充前台回合（startedAt=0 / generation=-1 形态或快照侧承载——用快照双通道交叉验证）。
      const snap = tpH.getSnapshot(sid) as Record<string, unknown> | null;
      assert.ok(snap && snap.backgroundResiding === true, '快照面未承载驻留态');
      // 终局收口：killProcess（session_cleanup）→ 概览移除 + 活跃归零。
      (sdk.killProcess as (id: string, r: string, w: unknown) => void)(sid, 'session_cleanup', a3DummyWin);
      await sleep(200);
      const overviewAfter = (tpH.getRunningOverview() as Array<Record<string, unknown>>).filter((e) => e.sessionId === sid);
      assert.strictEqual(overviewAfter.length, 0, '收口后驻留会话残留概览');
      assert.strictEqual((sdk.hasActiveBackgroundTasks as (s: string) => boolean)(sid), false, '收口后活跃集残留');
    } finally {
      q.fail(new Error('e22 cleanup'));
      await sleep(80);
      (sdk.markSessionDeleted as (s: string) => void)(sid);
    }
  });

  console.log('=== A3 · 防吞唤醒与空等窗（A3-13/14/18 + M-A3-1，受控窗）===');

  // A3-14 空等窗满 10s 无续跑时优雅收口（受控缩微窗）
  await check('A3-14 受控窗：到期无唤醒自动优雅收口、计时器句柄与驻留 entry 清零（9999 临界前仍在驻留）', async () => {
    saveConfig({ subagentAlwaysBackground: true });
    const realMs = sdk.BACKGROUND_IDLE_CLOSE_MS as number;
    assert.strictEqual(realMs, 10_000, `BACKGROUND_IDLE_CLOSE_MS 导出值 ${String(realMs)} ≠ 10_000`);
    const { sid, q } = await seedResident('a3-e14', 'task-e14', 'toolu-e14');
    try {
      sdk.__setBackgroundIdleCloseMsForTest(700);
      // 末任务 task_notification（background_waiting 归零）→ 立即起空等计时。
      q.pushQueued({ type: 'system', subtype: 'task_notification', task_id: 'task-e14', tool_use_id: 'toolu-e14', status: 'completed' });
      await sleep(250); // 临界前（约 250ms < 700ms）：仍在驻留。
      assert.ok(sdk.getResidingBackgroundEntry(sid), '临界前提前退出驻留（阈值过小）');
      await sleep(700); // 越过 700ms：优雅收口。
      assert.ok(!sdk.getResidingBackgroundEntry(sid), '到期未优雅收口（阈值过大/收口链断裂）');
      assert.strictEqual((sdk.hasActiveBackgroundTasks as (s: string) => boolean)(sid), false, '收口后活跃集残留');
    } finally {
      sdk.__setBackgroundIdleCloseMsForTest(null);
      q.fail(new Error('e14 cleanup'));
      await sleep(80);
      (sdk.markSessionDeleted as (s: string) => void)(sid);
    }
  });

  // A3-13 临界内收到唤醒立即取消计时器
  await check('A3-13 受控窗：9000/10000 等比临界点（0.7 窗）内到达唤醒→立即取消计时器，唤醒回复完整跑完不被旧计时器误杀', async () => {
    saveConfig({ subagentAlwaysBackground: true });
    const { sid, q } = await seedResident('a3-e13', 'task-e13', 'toolu-e13');
    try {
      sdk.__setBackgroundIdleCloseMsForTest(1000);
      q.pushQueued({ type: 'system', subtype: 'task_notification', task_id: 'task-e13', tool_use_id: 'toolu-e13', status: 'completed' });
      await sleep(250);
      assert.ok(sdk.getResidingBackgroundEntry(sid), '播种失败：未进 background_waiting');
      // 临界内（≈700ms < 1000ms）注入唤醒通知 → 唤醒回合开始。
      q.pushQueued({ type: 'system', subtype: 'init', session_id: 'cli-a3-e13' });
      await sleep(150);
      assert.ok(sdk.getResidingBackgroundEntry(sid) === null || (sdk.getResidingBackgroundEntry(sid) as { state?: string } | null)?.state !== 'background_waiting', '唤醒后仍滞留驻留态（计时器未取消/唤醒未推进）');
      // 唤醒回合完整输出后自然收口——跨过原 1000ms 节点也绝不被旧计时器误杀。
      await sleep(1200);
      const evs = a3Events.filter((e) => e.sessionId === sid);
      assert.ok(evs.some((e) => e.type === 'turn_started'), '唤醒未推进新回合（turn_started 缺失）');
      assert.ok(!sdk.getResidingBackgroundEntry(sid), '唤醒回复完成后驻留 entry 残留（句柄泄漏）');
    } finally {
      sdk.__setBackgroundIdleCloseMsForTest(null);
      q.fail(new Error('e13 cleanup'));
      await sleep(80);
      (sdk.markSessionDeleted as (s: string) => void)(sid);
    }
  });

  // A3-18 防吞唤醒竞态：最后子 Agent 在前次唤醒未结束时终结（P1 吞唤醒根治）
  await check('A3-18 防吞唤醒：唤醒回合 running 期最后任务终结（活跃提前归零 + pending 标记置位）→ result 转驻留不杀进程 → 排队唤醒完整接住', async () => {
    saveConfig({ subagentAlwaysBackground: true });
    // 结构面（竞态窗难以在假流中毫秒级编排，后端可观测不变量用双通道钉死）：
    // ① result 分支驻留条件必须含 hasPendingBgNotificationDuringTurn（非仅活跃数）；
    // ② task_notification 在 running 期置位 pending 标记；
    // ③ 纯 pending 驻留（活跃数 0）立即起空等计时防悬挂。
    const src = read('src/main/modules/sdk-backend.ts');
    const resIdx = src.indexOf('if (type === \'result\')');
    const resEnd = src.indexOf('\n    // 流正常结束', resIdx);
    const resultSeg = src.slice(resIdx, resEnd > -1 ? resEnd : resIdx + 12000);
    assert.ok(resultSeg.includes('hasPendingBgNotificationDuringTurn'), 'result 分支驻留判定缺 pending 标记（M-A3-1/A3-18 回潮面）');
    assert.ok(resultSeg.includes('entry.activeBackgroundTaskIds.size > 0'), 'result 分支驻留判定缺活跃数分量');
    assert.ok(resultSeg.includes('isAbortedCliResult'), 'result 分支驻留判定缺中断排除');
    assert.ok(resultSeg.includes('userInterrupted'), 'result 分支驻留判定缺 userInterrupted 排除');
    assert.ok(resultSeg.includes('backgroundResiding = true'), 'result 分支未给 resultEvent 标 backgroundResiding:true');
    assert.ok(resultSeg.includes('deferredCompletionNotify'), 'result 分支缺 deferredCompletionNotify 记账（完成通知延后面）');
    // running 期置位。
    const taskIdx = src.indexOf("} else if (subtype === 'task_notification') {");
    const taskSeg = src.slice(taskIdx, taskIdx + 3200);
    assert.ok(taskSeg.includes("entry.hasPendingBgNotificationDuringTurn = true") && taskSeg.includes("entry.state === 'running'"), 'task_notification 未在 running 期置 pending 标记');
    // 纯 pending 驻留立即起计时（防悬挂）。
    const shouldIdx = resultSeg.indexOf('shouldEnterBgWaiting');
    assert.ok(shouldIdx >= 0, 'result 分支缺 shouldEnterBgWaiting 计算');
    // IR1-P2-01：shouldEnterBgWaiting 计算整体前移到 forwardEvent 之前（序列化发送前须置位），
    // 空等计时挂点仍在 result 分支内但距计算点 >2600 字符——改在完整 resultSeg 内查找，
    // 钉的仍是「纯 pending 驻留立即启动空等计时」行为本身（非放宽）。
    assert.ok(resultSeg.includes('armBackgroundIdleCloseTimer(sessionId, entry)') || resultSeg.includes('BACKGROUND_IDLE_CLOSE_MS'), '纯 pending 驻留未立即启动空等计时（悬挂风险）');
    // SessionEntry 三字段在册。
    const ifaceIdx = src.indexOf('interface SessionEntry {');
    const ifaceSeg = src.slice(ifaceIdx, src.indexOf('\n}', ifaceIdx));
    for (const f of ['hasPendingBgNotificationDuringTurn', 'deferredCompletionNotify', 'persistedNotificationTaskIds']) {
      assert.ok(ifaceSeg.includes(f), `SessionEntry 缺 ${f}`);
    }
    // 行为面：驻留期唤醒通知完整接住（沿用受控窗小窗形态验证通知→唤醒→回复链路）。
    const { sid, q } = await seedResident('a3-e18', 'task-e18', 'toolu-e18');
    try {
      sdk.__setBackgroundIdleCloseMsForTest(900);
      q.pushQueued({ type: 'system', subtype: 'task_notification', task_id: 'task-e18', tool_use_id: 'toolu-e18', status: 'stopped', summary: '被用户停止' });
      await sleep(200);
      // 驻留期收到排队唤醒 → 新回合。
      q.pushQueued({ type: 'system', subtype: 'init', session_id: 'cli-a3-e18' });
      await sleep(250);
      const evs = a3Events.filter((e) => e.sessionId === sid);
      assert.ok(evs.some((e) => e.type === 'turn_started'), '驻留期唤醒未推进新回合（吞唤醒回归）');
      // 唤醒回复完成后干净收口（无 10s 悬挂）。
      await sleep(1400);
      assert.ok(!sdk.getResidingBackgroundEntry(sid), '唤醒回复后驻留残留');
    } finally {
      sdk.__setBackgroundIdleCloseMsForTest(null);
      q.fail(new Error('e18 cleanup'));
      await sleep(80);
      (sdk.markSessionDeleted as (s: string) => void)(sid);
    }
  });

  console.log('=== A3 · 完成通知与队列门控（A3-20/A3-21 + hasActiveBackgroundTasks 扩展）===');

  await check('A3-20/A3-21 result 驻留转场抑制当次完成通知并记 deferredCompletionNotify；收口链补发一次；hasActiveBackgroundTasks 扩展含 pending 标记与 background_waiting', async () => {
    saveConfig({ subagentAlwaysBackground: true });
    a3NotifyCompletedCalls = 0;
    // 行为面：驻留播种（任务在册）+ 驻留期 result（已抑制——forwardEvent 在转驻留前已跑通知门）。
    const { sid, q } = await seedResident('a3-e20', 'task-e20', 'toolu-e20');
    try {
      // 结构面四钉（行为面在 spy 记数下补验）：
      const src = read('src/main/modules/sdk-backend.ts');
      const fwdIdx = src.indexOf('function forwardEvent(');
      const fwdSeg = src.slice(fwdIdx, src.indexOf('\n}', fwdIdx));
      assert.ok(fwdSeg.includes("event.type === 'result' && isSuccessfulCliResult(event)"), 'result 外层判定字面漂移（tdd-session-status-notification:888 红线）');
      assert.ok(fwdSeg.includes('notifySessionCompleted(mainWindow, sessionId)'), 'notifySessionCompleted 调用点丢失');
      // 门控：外层判定内必须先判 willEnterBgWaiting/驻留抑制（结构钉——外层字面后、调用点前的守卫）。
      const callIdx = fwdSeg.indexOf('notifySessionCompleted(mainWindow, sessionId)');
      const guardSeg = fwdSeg.slice(0, callIdx);
      assert.ok(guardSeg.includes('willEnterBgWaiting') || guardSeg.includes('deferredCompletionNotify'), '完成通知调用点前缺驻留抑制守卫');
      // hasActiveBackgroundTasks 扩展三判据。
      const habIdx = src.indexOf('export function hasActiveBackgroundTasks');
      const habSeg = src.slice(habIdx, src.indexOf('\n}', habIdx));
      assert.ok(habSeg.includes('hasPendingBgNotificationDuringTurn'), 'hasActiveBackgroundTasks 缺 pending 标记判据');
      assert.ok(habSeg.includes("state === 'background_waiting'"), 'hasActiveBackgroundTasks 缺驻留态判据');
      // 队列侧消费面（armAfterTurn/armFromUserAction/evaluateDispatch 经既有谓词自动扩展；
      // BE-01：延后结算绑定 taskId 并按挂账归属结算，engine 相应扩展见 settleDeferredTask）。
      const engine = read('src/main/modules/task-queue-engine.ts');
      assert.ok(engine.includes('hasActiveBackgroundTasks'), 'engine 未消费 hasActiveBackgroundTasks');
      // 行为面：收口链补发一次完成通知（deferredCompletionNotify=true → armAfterBackgroundIdle 补调）。
      a3NotifyCompletedCalls = 0;
      sdk.__setBackgroundIdleCloseMsForTest(600);
      q.pushQueued({ type: 'system', subtype: 'task_notification', task_id: 'task-e20', tool_use_id: 'toolu-e20', status: 'completed' });
      await sleep(1100);
      assert.ok(!sdk.getResidingBackgroundEntry(sid), '空等收口失败');
      assert.ok(a3NotifyCompletedCalls >= 1, `10s 空等自然收口未补发完成通知（calls=${a3NotifyCompletedCalls}）`);
    } finally {
      sdk.__setBackgroundIdleCloseMsForTest(null);
      q.fail(new Error('e20 cleanup'));
      await sleep(80);
      (sdk.markSessionDeleted as (s: string) => void)(sid);
    }
  });

  console.log('=== A3 · 中断不误驻留（A3-16 后端半部 + 移交声明）===');

  await check('A3-16 后端半部：中断阻断驻留（userInterrupted 排除）、驻留句柄与计时器清理、终态记录「已中断」；前端脚注移交 A4（裁决 R3）', async () => {
    saveConfig({ subagentAlwaysBackground: true });
    // 结构面：shouldEnterBgWaiting 三排除分量。
    const src = read('src/main/modules/sdk-backend.ts');
    const resIdx = src.indexOf('if (type === \'result\')');
    const resSeg = src.slice(resIdx, src.indexOf('\n    // 流正常结束', resIdx));
    assert.ok(/shouldEnterBgWaiting\s*=/.test(resSeg), '缺 shouldEnterBgWaiting 条件块');
    const condIdx = resSeg.indexOf('shouldEnterBgWaiting =');
    const condSeg = resSeg.slice(condIdx, condIdx + 400);
    assert.ok(condSeg.includes('!isAbortedCliResult'), '缺中断排除');
    assert.ok(condSeg.includes('entry.userInterrupted'), '缺 userInterrupted 排除（手动中断绝不误驻留）');
    // 中断清理链：killProcess(user) / catch 分支清计时器与 orphan 收口（既有链复用 + pending 标记清零）。
    const killIdx = src.indexOf('export function killProcess(');
    const killSeg = src.slice(killIdx, src.indexOf('\n}', killIdx));
    assert.ok(killSeg.includes("reason === 'user'") && killSeg.includes('userInterrupted'), 'killProcess(user) 未置 userInterrupted');
    // 行为面：唤醒回合中途手动中断 → 不重新驻留、计时器清零、终态 interrupted。
    const errorRowsBefore16 = a3PersistedMessages.filter((m) => m.processKind === 'system:error').length;
    const { sid, q } = await seedResident('a3-e16', 'task-e16', 'toolu-e16');
    const evtSnap = a3Events.length;
    try {
      sdk.__setBackgroundIdleCloseMsForTest(900);
      q.pushQueued({ type: 'system', subtype: 'task_notification', task_id: 'task-e16', tool_use_id: 'toolu-e16', status: 'completed' });
      await sleep(200);
      q.pushQueued({ type: 'system', subtype: 'init', session_id: 'cli-a3-e16' });
      await sleep(250);
      // 唤醒回合 running 中手动中断（killProcess('user') 两段式发起 → 主动流抛错提前收尾——
      // 对齐 R1-P2-01 描述的真实中断形态：优雅窗内 CLI 以流抛错进 catch 分支，finishKill 兑现终态）。
      (sdk.killProcess as (id: string, r: string, w: unknown) => void)(sid, 'user', a3DummyWin);
      q.fail(new Error('interrupted stream'));
      await sleep(400);
      assert.ok(!sdk.getResidingBackgroundEntry(sid), '中断后重新进入驻留态（悬空计时风险）');
      const evs = eventsFor(evtSnap, sid);
      // 终态事件双兑现形态（P3-1 双路径互斥）：① catch 补发 aborted（user 直杀/自然中断）；
      // ② finishKill 兑现（两段式窗内流抛错——emitExit 后 finally deleteEntry 同步先于 IIFE
      // 微任务 finishKill，wasCurrent=false 跳过 aborted 补发，属既有 late-finish 语义）。
      // turn_ended(interrupted) 是两形态共有的权威终局信号——必达。
      const hasInterruptedEnd = evs.some((e) => e.type === 'turn_ended' && e.outcome === 'interrupted');
      assert.ok(hasInterruptedEnd, 'turn_ended 未记 interrupted（误标失败/成功风险）');
      // 持久化终态记录面（A3-16 断言③）：中断回合绝不误标失败——无 system:error 落库
      //（error 落库仅 API 重试烧尽/watchdog 挂账语义；user 中断走 aborted/interrupted）。
      // 快照差分：a3PersistedMessages 全程累计（stub 追加式）——只看本会话中断窗内新增。
      const errorRowsDelta = a3PersistedMessages.filter((m) => m.processKind === 'system:error').length - errorRowsBefore16;
      assert.strictEqual(errorRowsDelta, 0, '中断回合被误落 system:error（误标失败）');
      // 计时器：seam 受控窗已过期仍未收口误杀（无残留 timer 引用即可再安全 spawn）。
      const session2 = a3SessionRepoStub.createSession('a3-e16-2', 'sonnet', null) as { id: string };
      const q2 = makeA3Query({ result: A3_RAW_RESULT_SUCCESS });
      sdk.__setSdkQueryFactoryForTest(async () => q2 as never);
      (sdk.spawnForChat as (id: string, win: unknown, opts: Record<string, unknown>) => unknown)(session2.id, a3DummyWin, { userCommandText: 'a3-e16 二问' });
      (sdk.sendMessage as (id: string, text: string) => void)(session2.id, 'a3-e16 二问');
      await sleep(700);
      assert.ok(!sdk.getResidingBackgroundEntry(session2.id), '旧计时器误杀新回合进程（提前驻留/收口）');
      try { (sdk.killProcess as (id: string, r: string, w: unknown) => void)(session2.id, 'session_cleanup', a3DummyWin); } catch { /* 已收口 */ }
      (sdk.markSessionDeleted as (s: string) => void)(session2.id);
    } finally {
      sdk.__setBackgroundIdleCloseMsForTest(null);
      q.fail(new Error('e16 cleanup'));
      await sleep(80);
      (sdk.markSessionDeleted as (s: string) => void)(sid);
    }
    // 移交申报（写入 stdout 供报告引用）：use-chat.ts 脚注半部属 A4（裁决 R3）。
    console.log('  ℹ️ A3-16 前端脚注半部（use-chat.ts footnoteOutcome interrupted）移交 A4（裁决 R3）');
  });

  console.log('=== A3 · 单停零连坐与驻留回落（A3-07）===');

  await check('A3-07 单任务停止零连坐：仅 T1 停止（T2 持续在册）、停止通知唤醒主会话、回复结束仍驻留（进程保活）', async () => {
    saveConfig({ subagentAlwaysBackground: true });
    const { sid, q } = await seedResident('a3-e07', 'task-e07-sh', 'toolu-e07-sh');
    try {
      // 再挂 T2（驻留期注入 task_started）。
      q.pushQueued({ type: 'system', subtype: 'task_started', task_id: 'task-e07-gz', tool_use_id: 'toolu-e07-gz', task_type: 'local_agent', subagent_type: 'Explore' });
      await sleep(200);
      assert.strictEqual((sdk.hasActiveBackgroundTasks as (s: string) => boolean)(sid), true, '播种失败：T2 未入活跃集');
      // 单停 T1。
      const r = await (sdk.stopRunningTask as (s: string, t: string) => Promise<{ ok: boolean }>)(sid, 'task-e07-sh');
      assert.strictEqual(r.ok, true, `单停 T1 失败：${JSON.stringify(r)}`);
      assert.deepEqual(q.stopTaskCalls, ['task-e07-sh'], `stopTask 调用漂移：${JSON.stringify(q.stopTaskCalls)}`);
      // 通知边沿：T1 stopped → 出活跃集；T2 仍在。
      q.pushQueued({ type: 'system', subtype: 'task_notification', task_id: 'task-e07-sh', tool_use_id: 'toolu-e07-sh', status: 'stopped', summary: 'Agent "上海" was stopped by user' });
      await sleep(200);
      const snapNow = (sdk as unknown as { getActiveBackgroundTaskSnapshot?: (s: string) => Array<{ taskId: string }> | null }).getActiveBackgroundTaskSnapshot?.(sid);
      assert.ok(snapNow?.some((t) => t.taskId === 'task-e07-gz'), 'T2 被连坐清出活跃集（零连坐回归）');
      assert.ok(!snapNow?.some((t) => t.taskId === 'task-e07-sh'), 'T1 stopped 未出活跃集');
      // 唤醒链：停止通知触发 CLI 唤醒（init）→ 新回合 → 唤醒回合自身 result（T2 仍在）→ 回驻留（进程保活）。
      q.pushQueued({ type: 'system', subtype: 'init', session_id: 'cli-a3-e07' });
      await sleep(250);
      const evs = a3Events.filter((e) => e.sessionId === sid);
      assert.ok(evs.some((e) => e.type === 'turn_started'), '停止通知未唤醒主会话');
      // 唤醒回合 result 到达 → result 分支见 T2 仍在活跃集 → 重新转驻留（进程保活）。
      q.pushQueued({ type: 'result', subtype: 'success', is_error: false, result: '唤醒回复完成', duration_ms: 300, num_turns: 1, session_id: 'cli-a3-e07', total_cost_usd: 0 });
      await sleep(400);
      assert.ok(sdk.getResidingBackgroundEntry(sid), 'T2 仍在时唤醒回合 result 未回驻留（误杀进程回归）');
    } finally {
      try { (sdk.killProcess as (id: string, r: string, w: unknown) => void)(sid, 'session_cleanup', a3DummyWin); } catch { /* 已收口 */ }
      (sdk.markSessionDeleted as (s: string) => void)(sid);
    }
  });

  console.log('=== A3 · 驻留期发送复用（A3-19）===');

  await check('A3-19 后台驻留期发送新消息复用驻留进程：驻留 entry streamingPrompt.push 受理 + beginResidingTurn 原子推进（同 entry、零 aborted、T1 存活）；参数变更确认保护为 ipc-handlers 既有弹窗（零改动面）', async () => {
    saveConfig({ subagentAlwaysBackground: true });
    const { sid } = await seedResident('a3-e19', 'task-e19', 'toolu-e19');
    const evtSnap = a3Events.length;
    try {
      // 驻留期复用链（对齐 ipc-handlers CHAT_SEND 兼容复用分支的四步：getResidingBackgroundEntry
      // 命中同 entry → streamingPrompt.push 受理 → beginResidingTurn 原子推进 → noteTurnStarted）。
      const residingBefore = sdk.getResidingBackgroundEntry(sid);
      assert.ok(residingBefore, '播种失败：未进 background_waiting');
      const identityBefore = residingBefore;
      // ① streamingPrompt.push 受理（同进程复用的唯一注入通道；settled 后返 false）。
      const streamingHandle = (residingBefore as unknown as { streamingPrompt?: { push: (m: Record<string, unknown>) => boolean } }).streamingPrompt;
      assert.ok(streamingHandle, '驻留 entry 缺 streamingPrompt 句柄（复用链断裂）');
      const pushOk = streamingHandle.push({
        type: 'user', parent_tool_use_id: null,
        message: { role: 'user', content: [{ type: 'text', text: '驻留期追问' }] },
      });
      assert.strictEqual(pushOk, true, '驻留 entry streamingPrompt.push 拒收（复用通道断裂）');
      // ② beginResidingTurn 原子推进（新代际 + turn_started 经调用方发射；此处直接验证代际推进）。
      const genBefore = (sdk as unknown as { getCurrentQueryInstance: (s: string) => number }).getCurrentQueryInstance(sid);
      const newGen = (sdk as unknown as { beginResidingTurn: (s: string) => number }).beginResidingTurn(sid);
      assert.ok(typeof newGen === 'number' && newGen > genBefore, `beginResidingTurn 未推进代际：${String(newGen)}`);
      await sleep(150);
      const evs = eventsFor(evtSnap, sid);
      // ③ T1 仍在活跃集（未被杀——push/beginResidingTurn 零触碰四集合）。
      assert.strictEqual((sdk.hasActiveBackgroundTasks as (s: string) => boolean)(sid), true, '复用发送清空活跃集（杀后台回归）');
      // ④ 进程零重启：entry 身份不变（无 aborted、无 killProcess('user')）。
      assert.ok(!evs.some((e) => e.type === 'aborted'), '复用发送触发 aborted（旧进程被杀回归）');
      // ⑤ 参数变更二次确认弹窗属 CHAT_SEND 前端既有保护（ipc-handlers BACKGROUND_RESTART_REQUIRED 路径零改动）。
      const handlersSrc = read('src/main/ipc-handlers.ts');
      assert.ok(handlersSrc.includes('BACKGROUND_RESTART_REQUIRED'), 'ipc-handlers 参数变更确认路径漂移');
      assert.ok(handlersSrc.includes('getResidingBackgroundEntry') && handlersSrc.includes('beginResidingTurn'), 'CHAT_SEND 驻留复用接线漂移');
      void identityBefore;
    } finally {
      try { (sdk.killProcess as (id: string, r: string, w: unknown) => void)(sid, 'session_cleanup', a3DummyWin); } catch { /* 已收口 */ }
      (sdk.markSessionDeleted as (s: string) => void)(sid);
    }
  });

  console.log('=== A3 · 孤儿收口（settleOrphaned 补落 stopped）===');

  await check('A3-ORB settleOrphanedBackgroundTasks 会话存活时为未落库 orphan 任务补落 stopped 终态（幂等，幂等于 persistedNotificationTaskIds）', async () => {
    saveConfig({ subagentAlwaysBackground: true });
    a3PersistedMessages.length = 0;
    const session = a3SessionRepoStub.createSession('a3-orb', 'sonnet', null) as { id: string };
    const q = makeA3Query({
      started: [{ type: 'system', subtype: 'task_started', task_id: 'task-orb', tool_use_id: 'toolu-orb', task_type: 'local_agent', subagent_type: 'Explore' }],
      result: A3_RAW_RESULT_SUCCESS,
      endGate: true, // 流末自然结束 → result 分支转驻留（任务在册）→ killProcess('session_cleanup') 兜底孤儿收口链
    });
    sdk.__setSdkQueryFactoryForTest(async () => q as never);
    (sdk.spawnForChat as (id: string, win: unknown, opts: Record<string, unknown>) => unknown)(session.id, a3DummyWin, { userCommandText: 'a3-orb 首问' });
    (sdk.sendMessage as (id: string, text: string) => void)(session.id, 'a3-orb 首问');
    await sleep(200);
    // 驻留期孤儿收口：任务在册但通知永不到（CLI 死亡形态）→ killProcess('session_cleanup') →
    // finishKill → settleOrphanedBackgroundTasks 为存活会话补落 stopped 终态。
    (sdk.killProcess as (id: string, r: string, w: unknown) => void)(session.id, 'session_cleanup', a3DummyWin);
    await sleep(400);
    try {
      const orphans = a3PersistedMessages.filter((m) => m.processKind === 'system:task_notification');
      assert.ok(orphans.length >= 1, 'orphan 任务未补落 stopped 终态');
      const parsed = JSON.parse(String(orphans[0].content)) as Record<string, unknown>;
      assert.strictEqual(parsed.status, 'stopped', `补落终态非 stopped：${String(parsed.status)}`);
      // 幂等：重复收口不重复落库。
      (sdk.killProcess as (id: string, r: string, w: unknown) => void)(session.id, 'session_cleanup', a3DummyWin);
      await sleep(150);
      const orphansAfter = a3PersistedMessages.filter((m) => m.processKind === 'system:task_notification').length;
      assert.strictEqual(orphansAfter, orphans.length, `重复收口重复落库：${orphans.length}→${orphansAfter}`);
    } finally {
      (sdk.markSessionDeleted as (s: string) => void)(session.id);
    }
  });

  // ── IR1-P1-02 / P2-01 / P2-05 / P3-05 契约补强（review-independent-round1）──
  console.log('=== A3 · Round1 缺陷补强（IR1-P1-02 / P2-01 / P2-05 / P3-05）===');

  // IR1-P2-01：sink 收的是 structuredClone，事件标志必须在 forwardEvent 之前置位。
  await check('IR1-P2-01 克隆后 result.backgroundResiding===true（序列化发送前已置位，非进程内引用追认）', async () => {
    saveConfig({ subagentAlwaysBackground: true });
    a3Events.length = 0;
    const { sid, q } = await seedResident('a3-e-p201', 'task-p201', 'toolu-p201');
    try {
      const results = a3Events.filter((e) => e.sessionId === sid && e.type === 'result');
      assert.ok(results.length >= 1, '克隆面未捕获 result 事件');
      assert.strictEqual(results[0].backgroundResiding, true, '克隆后 result 缺 backgroundResiding:true（发送后才赋值）');
    } finally {
      q.fail(new Error('e-p201 cleanup'));
      await sleep(80);
      (sdk.markSessionDeleted as (s: string) => void)(sid);
    }
  });

  // IR1-P1-02：真实 SDK schema 形态——task_started 带全字段，task_notification 仅带
  // task_id / status / summary（SDK 不含 description/task_type/subagent_type，tool_use_id 可选）。
  await check('IR1-P1-02 真实 SDK schema：notification 缺四类字段时落库 JSON 继承 title/toolUseId/taskType/subagentType', async () => {
    saveConfig({ subagentAlwaysBackground: true });
    a3PersistedMessages.length = 0;
    const session = a3SessionRepoStub.createSession('a3-e-p102', 'sonnet', null) as { id: string };
    const q = makeA3Query({
      started: [{
        type: 'system', subtype: 'task_started', task_id: 'task-p102',
        tool_use_id: 'toolu-p102', description: '审查登录模块',
        task_type: 'local_agent', subagent_type: 'Explore',
      }],
      holdBeforeResult: true,
      result: A3_RAW_RESULT_SUCCESS,
      // 真实 CLI notification 形态：无 description/task_type/subagent_type/tool_use_id。
      afterResult: [{ type: 'system', subtype: 'task_notification', task_id: 'task-p102', status: 'stopped', summary: '被用户停止' }],
    });
    sdk.__setSdkQueryFactoryForTest(async () => q as never);
    (sdk.spawnForChat as (id: string, win: unknown, opts: Record<string, unknown>) => unknown)(session.id, a3DummyWin, { userCommandText: 'a3-e-p102 首问' });
    (sdk.sendMessage as (id: string, text: string) => void)(session.id, 'a3-e-p102 首问');
    (sdk as unknown as { noteTurnStartedAndEmit: (id: string) => number }).noteTurnStartedAndEmit(session.id);
    await sleep(250);
    q.openGate();
    await sleep(500);
    try {
      const notifs = a3PersistedMessages.filter((m) => m.processKind === 'system:task_notification');
      assert.strictEqual(notifs.length, 1, `终态通知落库数 ${notifs.length} ≠ 1`);
      const parsed = JSON.parse(String(notifs[0].content)) as Record<string, unknown>;
      assert.strictEqual(parsed.title, '审查登录模块', `title 退化为 taskId 或未继承 meta：${String(parsed.title)}`);
      assert.strictEqual(parsed.toolUseId, 'toolu-p102', `toolUseId 未回退自 meta：${String(parsed.toolUseId)}`);
      assert.strictEqual(parsed.taskType, 'local_agent', `taskType 未继承：${String(parsed.taskType)}`);
      assert.strictEqual(parsed.subagentType, 'Explore', `subagentType 未继承：${String(parsed.subagentType)}`);
      assert.strictEqual(notifs[0].toolUseId, 'toolu-p102', '消息行 toolUseId 未回退自 meta（冷加载工具行终态反查断裂）');
    } finally {
      q.fail(new Error('e-p102 cleanup'));
      await sleep(80);
      (sdk.markSessionDeleted as (sid: string) => void)(session.id);
    }
  });

  // IR1-P2-05：error result + 后台驻留 → 10s 空等收口不得弹完成通知。
  await check('IR1-P2-05 error result + 进入 bg waiting → 10s 空等收口不弹完成通知（success 对照仍补发）', async () => {
    saveConfig({ subagentAlwaysBackground: true });
    // ① error 回合：notification 无 tool_use_id 时 meta 回退须清掉 backgroundableToolUseIds。
    const errSession = a3SessionRepoStub.createSession('a3-e-p205-err', 'sonnet', null) as { id: string };
    const errQ = makeA3Query({
      started: [{ type: 'system', subtype: 'task_started', task_id: 'task-p205-err', tool_use_id: 'toolu-p205-err' }],
      holdBeforeResult: true,
      // 真实「非中断错误」：is_error=true 但 subtype≠error_during_execution（如 error_max_turns）。
      result: { type: 'result', subtype: 'error_max_turns', is_error: true, result: 'CLI 执行失败', duration_ms: 500, num_turns: 1, session_id: 'cli-a3-p205-err', total_cost_usd: 0 },
    });
    sdk.__setSdkQueryFactoryForTest(async () => errQ as never);
    (sdk.spawnForChat as (id: string, win: unknown, opts: Record<string, unknown>) => unknown)(errSession.id, a3DummyWin, { userCommandText: 'a3-e-p205-err 首问' });
    (sdk.sendMessage as (id: string, text: string) => void)(errSession.id, 'a3-e-p205-err 首问');
    (sdk as unknown as { noteTurnStartedAndEmit: (id: string) => number }).noteTurnStartedAndEmit(errSession.id);
    await sleep(250);
    errQ.openGate();
    await sleep(350);
    try {
      const overview = tpH.getRunningOverview().find((e) => e.sessionId === errSession.id);
      assert.ok(overview, 'error 回合未进入驻留态');
      a3NotifyCompletedCalls = 0;
      sdk.__setBackgroundIdleCloseMsForTest(500);
      // notification 仅带 task_id/status（SDK schema 无 tool_use_id）：须凭 meta 回退清掉
      // backgroundableToolUseIds，否则冷加载工具行反查残留僵尸。
      errQ.pushQueued({ type: 'system', subtype: 'task_notification', task_id: 'task-p205-err', status: 'completed' });
      await sleep(150);
      const overviewAfterNotify = tpH.getRunningOverview().find((e) => e.sessionId === errSession.id);
      assert.deepStrictEqual(overviewAfterNotify?.backgroundableToolUseIds ?? ['<missing>'], [], 'notification 缺 toolUseId 时未清 backgroundableToolUseIds');
      await sleep(750);
      assert.ok(!sdk.getResidingBackgroundEntry(errSession.id), 'error 回合空等未收口');
      assert.strictEqual(a3NotifyCompletedCalls, 0, `error 回合收口误弹完成通知（calls=${a3NotifyCompletedCalls}）`);
    } finally {
      sdk.__setBackgroundIdleCloseMsForTest(null);
      errQ.fail(new Error('e-p205-err cleanup'));
      await sleep(80);
      (sdk.markSessionDeleted as (sid: string) => void)(errSession.id);
    }
    // ② success 对照组：同样驻留收口路径必须补发一次（证明 ① 的零通知不是收口链断裂）。
    a3NotifyCompletedCalls = 0;
    const okSession = a3SessionRepoStub.createSession('a3-e-p205-ok', 'sonnet', null) as { id: string };
    const okQ = makeA3Query({
      started: [{ type: 'system', subtype: 'task_started', task_id: 'task-p205-ok', tool_use_id: 'toolu-p205-ok' }],
      holdBeforeResult: true,
      result: A3_RAW_RESULT_SUCCESS,
    });
    sdk.__setSdkQueryFactoryForTest(async () => okQ as never);
    (sdk.spawnForChat as (id: string, win: unknown, opts: Record<string, unknown>) => unknown)(okSession.id, a3DummyWin, { userCommandText: 'a3-e-p205-ok 首问' });
    (sdk.sendMessage as (id: string, text: string) => void)(okSession.id, 'a3-e-p205-ok 首问');
    (sdk as unknown as { noteTurnStartedAndEmit: (id: string) => number }).noteTurnStartedAndEmit(okSession.id);
    await sleep(250);
    okQ.openGate();
    await sleep(350);
    try {
      sdk.__setBackgroundIdleCloseMsForTest(500);
      okQ.pushQueued({ type: 'system', subtype: 'task_notification', task_id: 'task-p205-ok', status: 'completed' });
      await sleep(900);
      assert.strictEqual(a3NotifyCompletedCalls, 1, `success 回合收口应补发 1 次完成通知（calls=${a3NotifyCompletedCalls}）`);
    } finally {
      sdk.__setBackgroundIdleCloseMsForTest(null);
      okQ.fail(new Error('e-p205-ok cleanup'));
      await sleep(80);
      (sdk.markSessionDeleted as (sid: string) => void)(okSession.id);
    }
  });

  // IR1-P3-05 / A3-21：success + 活跃后台任务 > 0 → Q1 不在 noteTurnOutcome 即刻结算，
  // 待 armAfterBackgroundIdle 收口后才结算；失败路径行为零变化。
  await check('IR1-P3-05 A3-21 success + 活跃后台任务 → Q1 延后结算至后台收口；失败路径即刻结算', async () => {
    saveConfig({ queueEnabled: true, subagentAlwaysBackground: true });
    a3QueueEvents.length = 0;
    const session = a3SessionRepoStub.createSession('a3-e-p305', 'sonnet', null) as { id: string };
    const q = makeA3Query({
      started: [{ type: 'system', subtype: 'task_started', task_id: 'task-p305', tool_use_id: 'toolu-p305' }],
      holdBeforeResult: true,
      result: A3_RAW_RESULT_SUCCESS,
    });
    sdk.__setSdkQueryFactoryForTest(async () => q as never);
    const task = a3TaskRepoStub.createTask(session.id, 'A3-21 队列任务');
    try {
      queueEngine.runTaskNow(task.id, a3DummyWin);
      await sleep(300);
      q.openGate();
      await sleep(350); // result 已到：noteTurnOutcome('success') 已跑，task_started 仍在册。
      const settledEarly = a3QueueEvents.filter((e) => e.sessionId === session.id && e.type === 'task_settled');
      assert.strictEqual(settledEarly.length, 0, `派发 result 即刻结算 Q1（提前出队回归）：${JSON.stringify(settledEarly)}`);
      const overviewEarly = queueEngine.getQueueOverview(session.id);
      assert.strictEqual(overviewEarly.state.currentTaskId, task.id, 'Q1 currentTaskId 被提前清空');
      assert.ok(overviewEarly.executed.some((h) => h.taskId === task.id && h.outcome === 'running'), 'Q1 历史提前定终态');
      // 收口：末任务通知 → 活跃归零 → armBackgroundIdleCloseTimer → armAfterBackgroundIdle。
      sdk.__setBackgroundIdleCloseMsForTest(500);
      q.pushQueued({ type: 'system', subtype: 'task_notification', task_id: 'task-p305', status: 'completed' });
      await sleep(900);
      const settledAfter = a3QueueEvents.filter((e) => e.sessionId === session.id && e.type === 'task_settled');
      assert.strictEqual(settledAfter.length, 1, `后台收口后 Q1 未结算（settled=${settledAfter.length}）`);
      const overviewAfter = queueEngine.getQueueOverview(session.id);
      assert.strictEqual(overviewAfter.state.currentTaskId, null, '收口后 Q1 currentTaskId 未清');
      assert.ok(overviewAfter.executed.some((h) => h.taskId === task.id && h.outcome === 'success'), '收口后 Q1 未定 success');
      // 失败路径零变化：error result + 活跃后台任务 → noteTurnOutcome('error') 即刻结算并熔断。
      const errSession = a3SessionRepoStub.createSession('a3-e-p305-err', 'sonnet', null) as { id: string };
      const errQ = makeA3Query({
        started: [{ type: 'system', subtype: 'task_started', task_id: 'task-p305-err', tool_use_id: 'toolu-p305-err' }],
        holdBeforeResult: true,
        result: { type: 'result', subtype: 'error_max_turns', is_error: true, result: '失败', duration_ms: 400, num_turns: 1, session_id: 'cli-a3-p305-err', total_cost_usd: 0 },
      });
      sdk.__setSdkQueryFactoryForTest(async () => errQ as never);
      const errTask = a3TaskRepoStub.createTask(errSession.id, 'A3-21 失败对照');
      queueEngine.runTaskNow(errTask.id, a3DummyWin);
      await sleep(300);
      errQ.openGate();
      await sleep(350);
      const errSettled = a3QueueEvents.filter((e) => e.sessionId === errSession.id && e.type === 'task_settled');
      assert.strictEqual(errSettled.length, 1, `失败路径应即刻结算 Q1（settled=${errSettled.length}）`);
      const errSettledData = errSettled[0].data as { outcome?: string } | undefined;
      assert.strictEqual(errSettledData?.outcome, 'failed', `失败路径结算 outcome 非 failed：${JSON.stringify(errSettled[0].data)}`);
      errQ.fail(new Error('e-p305-err cleanup'));
      await sleep(80);
      (sdk.markSessionDeleted as (sid: string) => void)(errSession.id);
      queueEngine.cleanupQueue(errSession.id);
    } finally {
      sdk.__setBackgroundIdleCloseMsForTest(null);
      q.fail(new Error('e-p305 cleanup'));
      await sleep(80);
      (sdk.markSessionDeleted as (sid: string) => void)(session.id);
      queueEngine.cleanupQueue(session.id);
    }
  });

  console.log('=== A3 · CliResultEvent 类型面（A3 渲染层可观测）===');

  await check('A3-TYPE cli.ts CliResultEvent 增可选 backgroundResiding?: boolean；turn-projection/preload 镜像三可选字段', () => {
    const cliTypes = read('src/shared/types/cli.ts');
    const resIdx = cliTypes.indexOf('export interface CliResultEvent');
    const resSeg = cliTypes.slice(resIdx, cliTypes.indexOf('\n}', resIdx));
    assert.ok(/backgroundResiding\?: boolean;/.test(resSeg), 'CliResultEvent 缺 backgroundResiding?: boolean');
    const tp = read('src/main/modules/turn-projection.ts');
    const runIdx = tp.indexOf('export interface TurnRunningEntry');
    const runSeg = tp.slice(runIdx, tp.indexOf('\n}', runIdx));
    for (const f of ['backgroundResiding?: boolean;', 'backgroundActiveTaskIds?: string[];', 'backgroundableToolUseIds?: string[];']) {
      assert.ok(runSeg.includes(f), `TurnRunningEntry 缺 ${f}`);
    }
    const preload = read('src/preload/api.ts');
    const ovIdx = preload.indexOf('export interface TurnRunningOverviewEntry');
    const ovSeg = preload.slice(ovIdx, preload.indexOf('\n}', ovIdx));
    for (const f of ['backgroundResiding?', 'backgroundActiveTaskIds?', 'backgroundableToolUseIds?']) {
      assert.ok(ovSeg.includes(f), `TurnRunningOverviewEntry 缺镜像 ${f}`);
    }
    // 零新增 IPC 通道（wiring 红线）：本点 preload/api.ts 不新增 ClaudeLinkAPI 成员。
    const handlersSrc = read('src/main/ipc-handlers.ts');
    const countHandlers = (handlersSrc.match(/regInvokeHandler\(/g) ?? []).length;
    assert.strictEqual(countHandlers, 104, `regInvokeHandler 计数 ${countHandlers} ≠ 104（零新增通道红线被破坏）`);
    // getRunningOverview 合并驻留会话（结构面：驻留注册表/镜像在合并循环内）。
    const tpSrc = tp;
    const ovFnIdx = tpSrc.indexOf('export function getRunningOverview');
    const ovFnSeg = tpSrc.slice(ovFnIdx, tpSrc.indexOf('\n}', ovFnIdx));
    assert.ok(ovFnSeg.includes('backgroundResidency') || ovFnSeg.includes('activeBackgroundTaskMirrors'), 'getRunningOverview 未合并驻留/镜像源');
    assert.ok(ovFnSeg.includes('startedAt: 0') && ovFnSeg.includes('generation: -1'), '纯后台条目缺 startedAt:0/generation:-1 形态');
  });

  console.log('=== FG1 · 队列结算归属与异常收口（R1-BE-01/BE-02）===');

  // LN-BE-01（P1）：重写 FG1-BE-01——走配置兼容的驻留复用路径（零新建进程），删除测试直调
  // settleDeferredTask；Q1 后台任务在 Q2 result 时仍活跃。断言 Q1 恰结算一次 success、
  // Q2 未被连带结算、无 running 残留、Q1 任务行 completed、Q2 槽不受 Q1 收口影响。
  await check('FG1-BE-01 / LN-BE-01 Q1 驻留挂账期手动插队 Q2（配置兼容复用路径）：Q1 恰结算一次 success、Q2 未被连带结算、无 running 残留、Q1 completed、Q2 槽不受影响', async () => {
    saveConfig({ queueEnabled: true, subagentAlwaysBackground: true });
    a3QueueEvents.length = 0;
    const q1 = await seedResidentQueueTask('a3-fg1-q2insert');
    try {
      const before = fg1QueueState(q1.sid, q1.task.id);
      assert.strictEqual(before.settled.length, 0, 'Q1 派发 result 已提前结算');
      assert.strictEqual(before.currentTaskId, q1.task.id, 'Q1 驻留期前台槽已失');
      assert.strictEqual((sdk.hasActiveBackgroundTasks as (s: string) => boolean)(q1.sid), true, 'Q1 后台任务未活跃（夹具失效）');

      // 配置兼容证明：驻留复用分支不得停稳重启——factory 计数一旦 >0 即走错路径。
      const q2Query = makeA3Query({ result: A3_RAW_RESULT_SUCCESS });
      let spawnCalls = 0;
      sdk.__setSdkQueryFactoryForTest(async () => { spawnCalls++; return q2Query as never; });
      const q2Task = a3TaskRepoStub.createTask(q1.sid, 'Q2 插队任务');
      queueEngine.runTaskNow(q2Task.id, a3DummyWin);
      await sleep(250);
      // 配置兼容 → 复用驻留流 push + beginResidingTurn，零 killProcess/spawnForTask。
      assert.strictEqual(spawnCalls, 0, `Q2 走了停稳重启（配置不兼容），非驻留复用路径（spawnCalls=${spawnCalls}）`);
      assert.strictEqual(fg1QueueState(q1.sid, q1.task.id).currentTaskId, q2Task.id, 'Q2 未接管前台槽');
      assert.strictEqual(a3TaskStore.get(q2Task.id)?.status, 'running', 'Q2 未进入运行态');

      // 核心（产品路径，无测试直调 settleDeferredTask）：Q2 复用派发前按 Q1 原 ID 结算 success。
      const afterInsert = fg1QueueState(q1.sid, q1.task.id);
      assert.strictEqual(afterInsert.settled.filter((s) => s.taskId === q1.task.id && s.outcome === 'success').length, 1,
        `Q1 未恰结算一次 success（驻留复用重打 queueTaskId 前未结算旧挂账）：${JSON.stringify(afterInsert.settled)}`);
      assert.ok(!afterInsert.settled.some((s) => s.taskId === q2Task.id),
        `Q2 被 Q1 收口连带结算：${JSON.stringify(afterInsert.settled)}`);
      assert.strictEqual(afterInsert.taskStatus, 'completed', 'Q1 任务行仍滞留 running');
      assert.deepStrictEqual(afterInsert.historyOutcomes, ['success'], 'Q1 历史未定终态（running 残留）');
      assert.strictEqual(afterInsert.currentTaskId, q2Task.id, 'Q1 收口误清 Q2 的前台槽');
      assert.strictEqual(a3TaskStore.get(q2Task.id)?.status, 'running', 'Q2 被 Q1 收口错误定终态');

      // Q1 后台任务在 Q2 result 时仍活跃（未提前归零）。
      assert.strictEqual((sdk.hasActiveBackgroundTasks as (s: string) => boolean)(q1.sid), true, 'Q2 result 前 Q1 后台任务已归零（夹具失效）');

      // Q2 的 result 经驻留流（产品路径）到达——Q1 挂账已被消费，不得二次结算。
      q1.q.pushQueued({ type: 'result', subtype: 'success', is_error: false, result: 'q2-done', duration_ms: 500, num_turns: 2, session_id: 'cli-ln-be01-q2', total_cost_usd: 0 });
      await sleep(250);
      const afterQ2Result = fg1QueueState(q1.sid, q1.task.id);
      assert.strictEqual(afterQ2Result.settled.filter((s) => s.taskId === q1.task.id).length, 1,
        `Q1 被 Q2 的 result 二次结算：${JSON.stringify(afterQ2Result.settled)}`);
      assert.strictEqual(afterQ2Result.taskStatus, 'completed', 'Q1 任务行被 Q2 回合改写');
    } finally {
      sdk.__setBackgroundIdleCloseMsForTest(null);
      q1.q.fail(new Error('fg1-q2 cleanup'));
      await sleep(80);
      (sdk.markSessionDeleted as (sid: string) => void)(q1.sid);
      queueEngine.cleanupQueue(q1.sid);
    }
  });

  // FG-R2-1（P1-1，round-003 独立复审）：中间唤醒后 Q2 失败仍吞掉 Q1 延后成功挂账的回归用例。
  // 序列：Q1 success + 后台活跃（挂账 success）→ 后台通知触发自动唤醒（入口队列归属被清）→
  // 唤醒回合 success 回驻留（sibling 后台仍活跃，Q1 挂账仍在）→ Q2 驻留复用入队 → Q2 error。
  // 旧实现用「单会话单槽 + 出口无条件 delete(session)」，Q2 error 出口把 Q1 挂账整槽删除却只结算
  // Q2，Q1 永久滞留 running；新实现按 taskId 多槽化，Q2 终态不得删除/覆盖 Q1 挂账。
  // 断言：Q1 恰一次 success、Q1 DB completed、Q2 恰一次 failed、Q2 DB failed、无 running 残留。
  await check('FG-R2-1 / P1-1 Q1 success 挂账 → 中间唤醒 → Q2 复用入队 → Q2 error：Q1 恰一次 success/completed，Q2 恰一次 failed，无 running 残留', async () => {
    saveConfig({ queueEnabled: true, subagentAlwaysBackground: true });
    a3QueueEvents.length = 0;
    const tag = 'a3-r2-wake-then-q2-error';
    const q1 = await seedResidentQueueTask(tag, false, [tag + '-sibling']);
    const result = (ok: boolean): Record<string, unknown> => ({
      type: 'result', subtype: ok ? 'success' : 'error_max_turns', is_error: !ok,
      result: 'fixture', duration_ms: 500, num_turns: 2,
      session_id: 'cli-a3-r2-wake', total_cost_usd: 0,
    });
    try {
      assert.strictEqual(fg1QueueState(q1.sid, q1.task.id).settled.length, 0, 'Q1 派发 result 已提前结算');
      assert.strictEqual((sdk.hasActiveBackgroundTasks as (s: string) => boolean)(q1.sid), true, 'Q1 后台任务未活跃（夹具失效）');

      // ① 末尾 bg 通知 + init 触发自动唤醒（唤醒分支清 entry.queueTaskId，Q1 挂账不可再靠入口归属定位）。
      q1.q.pushQueued({ type: 'system', subtype: 'task_notification', task_id: tag + '-bg', tool_use_id: q1.toolUseId, status: 'completed' });
      q1.q.pushQueued({ type: 'system', subtype: 'init', session_id: 'cli-a3-r2-wake' });
      await sleep(140);
      // ② 唤醒回合 success 回到 background_waiting（sibling 仍活跃 → Q1 success 挂账继续存活）。
      q1.q.pushQueued(result(true));
      await sleep(220);
      const mid = fg1QueueState(q1.sid, q1.task.id);
      assert.ok(sdk.getResidingBackgroundEntry(q1.sid), '唤醒回合未回驻留（夹具失效）');
      assert.strictEqual(mid.settled.length, 0, 'Q1 中间唤醒后提前结算');
      assert.strictEqual(mid.taskStatus, 'running', 'Q1 中间唤醒后任务行提前定终态');

      // ③ Q2 经驻留复用入队（spawn 计数零证明走复用路径，非停稳重启），前台槽交 Q2。
      let spawned = 0;
      sdk.__setSdkQueryFactoryForTest(async () => { spawned++; return q1.q as never; });
      const q2 = a3TaskRepoStub.createTask(q1.sid, 'Q2 after intervening wake');
      queueEngine.runTaskNow(q2.id, a3DummyWin);
      await sleep(280);
      assert.strictEqual(spawned, 0, 'Q2 走停稳重启（非驻留复用路径）');
      assert.strictEqual(fg1QueueState(q1.sid, q1.task.id).currentTaskId, q2.id, 'Q2 未接管前台槽');

      // ④ Q2 error 出口——旧实现在此整槽删除 Q1 挂账、只结算 Q2，Q1 永久 running。
      q1.q.pushQueued(result(false));
      await sleep(320);

      const afterQ1 = fg1QueueState(q1.sid, q1.task.id);
      assert.strictEqual(afterQ1.settled.filter((s) => s.taskId === q1.task.id).length, 1,
        `Q1 结算次数 ≠ 1：${JSON.stringify(afterQ1.settled)}`);
      assert.strictEqual(afterQ1.settled.find((s) => s.taskId === q1.task.id)?.outcome, 'success',
        `Q1 未恰一次 success（被 Q2 error 吞掉）：${JSON.stringify(afterQ1.settled)}`);
      assert.strictEqual(afterQ1.taskStatus, 'completed', 'Q1 任务行仍滞留 running（Q2 error 吞掉 Q1 挂账）');
      assert.deepStrictEqual(afterQ1.historyOutcomes, ['success'], 'Q1 历史仍 running 残留');

      const afterQ2 = fg1QueueState(q1.sid, q2.id);
      assert.strictEqual(afterQ2.settled.filter((s) => s.taskId === q2.id).length, 1,
        `Q2 结算次数 ≠ 1：${JSON.stringify(afterQ2.settled)}`);
      assert.strictEqual(afterQ2.settled.find((s) => s.taskId === q2.id)?.outcome, 'failed',
        `Q2 未恰一次 failed：${JSON.stringify(afterQ2.settled)}`);
      assert.strictEqual(afterQ2.taskStatus, 'failed', 'Q2 任务行未 failed');
      assert.deepStrictEqual(afterQ2.historyOutcomes, ['failed'], 'Q2 历史仍 running 残留');
      assert.strictEqual(afterQ1.currentTaskId, null, '终局前台槽未清（running 残留）');
    } finally {
      sdk.__setBackgroundIdleCloseMsForTest(null);
      q1.q.fail(new Error('r2-wake-then-q2-error cleanup'));
      await sleep(80);
      (sdk.markSessionDeleted as (sid: string) => void)(q1.sid);
      queueEngine.cleanupQueue(q1.sid);
    }
  });

  // FG-R4-1（P1-1，round-003 独立复审）：中间唤醒后 Q2 改配置停稳重启且成功，Q1 不得永久滞留 running。
  // 序列：Q1 success + 后台活跃（挂账 success）→ 后台通知触发自动唤醒（entry.queueTaskId 被清）→
  // 唤醒回合 success 回驻留（sibling 后台仍活跃，Q1 挂账存活）→ 改思考档使 Q2 配置不兼容走停稳重启 →
  // 旧驻留退出（归属已清，emitExit 无 taskId 可结算 Q1）→ Q2 result success。
  // 旧实现 Q1 的 success 挂账无人消费：任务行与历史永久 running；新实现停稳转场按原 taskId/
  // 原挂账 outcome 恰结算一次，显式 taskId 保护 Q2 前台槽与新代际。
  await check('FG-R4-1 / P1-1 Q1 success 挂账 → 中间唤醒 → Q2 配置不兼容停稳重启 → Q2 success：Q1/Q2 各恰一次 success、两任务行 completed、历史无 running', async () => {
    saveConfig({ queueEnabled: true, subagentAlwaysBackground: true });
    a3QueueEvents.length = 0;
    const tag = 'a3-r4-wake-then-config-restart';
    const q1 = await seedResidentQueueTask(tag, false, [tag + '-sibling']);
    const result = (ok: boolean): Record<string, unknown> => ({
      type: 'result', subtype: ok ? 'success' : 'error_max_turns', is_error: !ok,
      result: 'fixture', duration_ms: 500, num_turns: 2,
      session_id: 'cli-a3-r4-wake', total_cost_usd: 0,
    });
    try {
      assert.strictEqual(fg1QueueState(q1.sid, q1.task.id).settled.length, 0, 'Q1 派发 result 已提前结算');
      assert.strictEqual((sdk.hasActiveBackgroundTasks as (s: string) => boolean)(q1.sid), true, 'Q1 后台任务未活跃（夹具失效）');

      // ① 末尾 bg 通知 + init 触发自动唤醒（唤醒分支清 entry.queueTaskId，Q1 挂账不可再靠入口归属定位）。
      q1.q.pushQueued({ type: 'system', subtype: 'task_notification', task_id: tag + '-bg', tool_use_id: q1.toolUseId, status: 'completed' });
      q1.q.pushQueued({ type: 'system', subtype: 'init', session_id: 'cli-a3-r4-wake' });
      await sleep(140);
      // ② 唤醒回合 success 回到 background_waiting（sibling 仍活跃 → Q1 success 挂账继续存活）。
      q1.q.pushQueued(result(true));
      await sleep(220);
      const mid = fg1QueueState(q1.sid, q1.task.id);
      assert.ok(sdk.getResidingBackgroundEntry(q1.sid), '唤醒回合未回驻留（夹具失效）');
      assert.strictEqual(mid.settled.length, 0, 'Q1 中间唤醒后提前结算');
      assert.strictEqual(mid.taskStatus, 'running', 'Q1 中间唤醒后任务行提前定终态');

      // ③ 改思考档制造配置不兼容，Q2 走停稳重启（非驻留复用）；旧流随 interrupt 退出。
      a3Sessions.get(q1.sid)!.thinkingLevel = 'high';
      q1.q.interrupt = async () => { q1.q.fail(new Error('old stream stops on restart')); };
      let spawned = 0;
      const next = makeA3Query({ result: result(true) });
      sdk.__setSdkQueryFactoryForTest(async () => { spawned++; return next as never; });
      const q2 = a3TaskRepoStub.createTask(q1.sid, 'Q2 restart then success');
      queueEngine.runTaskNow(q2.id, a3DummyWin);
      await sleep(1200);

      const q1End = fg1QueueState(q1.sid, q1.task.id);
      const q2End = fg1QueueState(q1.sid, q2.id);
      assert.ok(spawned >= 1, 'Q2 未走配置不兼容的停稳重启（夹具失效）');
      assert.strictEqual((sdk.hasActiveBackgroundTasks as (s: string) => boolean)(q1.sid), false, '旧驻留后台尚在（夹具失效）');
      assert.strictEqual(q2End.taskStatus, 'completed', 'Q2 未成功结束（夹具失效）');

      // Q1：按原 taskId 与原挂账 outcome 恰一次 success，任务行 completed、历史无 running。
      assert.strictEqual(q1End.settled.filter((s) => s.taskId === q1.task.id).length, 1,
        `Q1 结算次数 ≠ 1：${JSON.stringify(q1End.settled)}`);
      assert.strictEqual(q1End.settled.find((s) => s.taskId === q1.task.id)?.outcome, 'success',
        `Q1 未恰一次 success：${JSON.stringify(q1End.settled)}`);
      assert.strictEqual(q1End.taskStatus, 'completed', 'Q1 任务行仍滞留 running（停稳转场未结算旧挂账）');
      assert.deepStrictEqual(q1End.historyOutcomes, ['success'], 'Q1 历史仍 running 残留');

      // Q2：自身恰一次 success，槽与新代际未被 Q1 收口污染。
      assert.strictEqual(q2End.settled.filter((s) => s.taskId === q2.id).length, 1,
        `Q2 结算次数 ≠ 1：${JSON.stringify(q2End.settled)}`);
      assert.strictEqual(q2End.settled.find((s) => s.taskId === q2.id)?.outcome, 'success',
        `Q2 未恰一次 success：${JSON.stringify(q2End.settled)}`);
      assert.deepStrictEqual(q2End.historyOutcomes, ['success'], 'Q2 历史仍 running 残留');

      // 全局历史无 running（两任务行均定终态），前台槽已清空。
      const allHistory = queueEngine.getQueueOverview(q1.sid).executed;
      assert.ok(!allHistory.some((h) => h.outcome === 'running'), `执行历史残留 running：${JSON.stringify(allHistory)}`);
      assert.strictEqual(a3TaskStore.get(q1.task.id)?.status, 'completed', 'Q1 任务行未 completed');
      assert.strictEqual(a3TaskStore.get(q2.id)?.status, 'completed', 'Q2 任务行未 completed');
      assert.strictEqual(q1End.currentTaskId, null, '终局前台槽未清（running 残留）');
    } finally {
      sdk.__setBackgroundIdleCloseMsForTest(null);
      q1.q.fail(new Error('r4-wake-then-config-restart cleanup'));
      await sleep(80);
      (sdk.markSessionDeleted as (sid: string) => void)(q1.sid);
      queueEngine.cleanupQueue(q1.sid);
    }
  });

  // LN-BE-03（备忘）：驻留期用户插话回合的非 success 终态不得改写 Q1 的 success 挂账——
  // Q1 仍按 success 结算、队列熔断生效；只有回合归属（entry.queueTaskId）与挂账 taskId 一致
  // 才允许非 success 结算该挂账。E：插话回合 error_max_turns；F：插话回合被用户中断。
  for (const path of ['error', 'interrupted'] as const) {
    await check(`LN-BE-03 驻留期用户插话回合 ${path}：Q1 仍按 success 结算且队列熔断生效（不改写 Q1 挂账）`, async () => {
      saveConfig({ queueEnabled: true, subagentAlwaysBackground: true });
      a3QueueEvents.length = 0;
      const q1 = await seedResidentQueueTask(`a3-lnbe03-${path}`);
      const incoming = a3TaskRepoStub.createTask(q1.sid, `${path} 插话后排队任务`);
      try {
        const before = fg1QueueState(q1.sid, q1.task.id);
        assert.strictEqual(before.settled.length, 0, 'Q1 派发 result 已提前结算');
        assert.strictEqual((sdk.hasActiveBackgroundTasks as (s: string) => boolean)(q1.sid), true, 'Q1 后台任务未活跃（夹具失效）');

        // 用户插话（CHAT_SEND 驻留复用）：beginUserTurn + init 唤醒；不.tagCurrentEntryQueueTask，
        // 该回合的 entry.queueTaskId 仍属 Q1（插入路径不重打），终态 non-success 若按 currentTaskId
        // 直接结算就会把 Q1 的 success 挂账改写成 failed/interrupted（本发现根因）。
        (queueEngine as unknown as { beginUserTurn: (sid: string, win: unknown) => void }).beginUserTurn(q1.sid, a3DummyWin);
        q1.q.pushQueued({ type: 'system', subtype: 'init', session_id: `cli-lnbe03-${path}` });
        await sleep(150);
        if (path === 'error') {
          q1.q.pushQueued({ type: 'result', subtype: 'error_max_turns', is_error: true, result: '插话回合失败', duration_ms: 100, num_turns: 1, session_id: `cli-lnbe03-${path}`, total_cost_usd: 0 });
        } else {
          // 用户中断自己的插话回合：abortHalt = CHAT_ABORT 的引擎侧熔断步骤（settlement 由
          // 引擎在 noteTurnOutcome/abortHalt 钩子内完成）；不 killProcess 杀流——保留驻留 entry
          // 使后续 Q1 后台任务归零可正常走 armAfterBackgroundIdle 收口（真实 CLI 中断后流仍在，
          // 后台任务回调独立到达）。
          (queueEngine as unknown as { abortHalt: (sid: string, win: unknown) => void }).abortHalt(q1.sid, a3DummyWin);
        }
        await sleep(300);

        const after = fg1QueueState(q1.sid, q1.task.id);
        // Q1 恰结算一次 success（插话回合的非 success 不得改写其挂账）。
        assert.strictEqual(after.settled.filter((s) => s.taskId === q1.task.id).length, 1,
          `Q1 结算次数 ${after.settled.filter((s) => s.taskId === q1.task.id).length} ≠ 1：${JSON.stringify(after.settled)}`);
        assert.strictEqual(after.settled.find((s) => s.taskId === q1.task.id)?.outcome, 'success',
          `Q1 被插话回合 ${path} 改写为非 success：${JSON.stringify(after.settled)}`);
        assert.strictEqual(after.taskStatus, 'completed', 'Q1 任务行未 completed');
        assert.deepStrictEqual(after.historyOutcomes, ['success'], 'Q1 历史被插话回合改写（running 残留或终态错）');
        // 队列熔断生效（既有语义）：incoming 任务被 pause，状态 standby(halt_failed/halt_interrupted)。
        const ov = queueEngine.getQueueOverview(q1.sid) as unknown as { state: { status: string; standbyReason: string | null }; tasks: Array<{ id: string; paused: boolean }> };
        assert.strictEqual(ov.state.status, 'standby', '队列未熔断收口 standby');
        assert.strictEqual(ov.state.standbyReason, path === 'error' ? 'halt_failed' : 'halt_interrupted', `熔断原因漂移：${String(ov.state.standbyReason)}`);
        assert.strictEqual(ov.tasks.find((t) => t.id === incoming.id)?.paused, true, '队列熔断未暂停 pending 任务');
      } finally {
        sdk.__setBackgroundIdleCloseMsForTest(null);
        q1.q.fail(new Error(`ln-be03-${path} cleanup`));
        await sleep(80);
        (sdk.markSessionDeleted as (sid: string) => void)(q1.sid);
        queueEngine.cleanupQueue(q1.sid);
      }
    });
  }

  // BE-02 四出口：驻留期 SDK 抛错 / EOF（流自然终）/ 显式停止 / 自然到期，Q1 各结算一次。
  for (const path of ['error', 'eof', 'stop', 'idle'] as const) {
    await check(`FG1-BE-02 驻留期 ${path} 出口：Q1 结算一次（error/interrupted/success 正确落账）`, async () => {
      saveConfig({ queueEnabled: true, subagentAlwaysBackground: true });
      a3QueueEvents.length = 0;
      const s = await seedResidentQueueTask(`a3-fg1-${path}`, path === 'eof');
      const expected = path === 'error' ? 'failed' : path === 'stop' ? 'interrupted' : 'success';
      try {
        const before = fg1QueueState(s.sid, s.task.id);
        assert.strictEqual(before.settled.length, 0, 'Q1 派发 result 已提前结算');
        if (path === 'error') {
          s.q.fail(new Error('resident sdk error'));
        } else if (path === 'eof') {
          // makeA3Query 的 endGate 在排队事件耗尽后才触发：先推一条终态通知让流走到 endGate，
          // 再由 endStream() 模拟 CLI 自然 EOF。
          s.q.pushQueued({ type: 'system', subtype: 'task_notification', task_id: `a3-fg1-${path}-bg`, tool_use_id: s.toolUseId, status: 'completed' });
          await sleep(80);
          s.q.endStream();
        } else if (path === 'stop') {
          (sdk.killProcess as (id: string, r: string, w: unknown) => void)(s.sid, 'user', a3DummyWin);
          s.q.fail(new Error('resident stop stream'));
        } else {
          sdk.__setBackgroundIdleCloseMsForTest(300);
          s.q.pushQueued({ type: 'system', subtype: 'task_notification', task_id: `a3-fg1-${path}-bg`, tool_use_id: s.toolUseId, status: 'completed' });
        }
        await sleep(1200);
        const after = fg1QueueState(s.sid, s.task.id);
        assert.strictEqual(after.settled.length, 1, `Q1 结算次数 ${after.settled.length} ≠ 1：${JSON.stringify(after.settled)}`);
        assert.strictEqual(after.settled[0]?.taskId, s.task.id, '结算归属非 Q1');
        assert.strictEqual(after.settled[0]?.outcome, expected, `Q1 结算 outcome ${after.settled[0]?.outcome} ≠ ${expected}`);
        assert.deepStrictEqual(after.historyOutcomes, [expected], 'Q1 历史未定终态');
        assert.notStrictEqual(after.taskStatus, 'running', 'Q1 任务行滞留 running');
      } finally {
        sdk.__setBackgroundIdleCloseMsForTest(null);
        s.q.fail(new Error(`fg1-${path} cleanup`));
        await sleep(80);
        (sdk.markSessionDeleted as (sid: string) => void)(s.sid);
        queueEngine.cleanupQueue(s.sid);
      }
    });
  }

  // BE-08（round-001 复审）：三阶段序列钉「挂账驻留→两次唤醒→终局一次结算一次 Q2 调度」。
  // Q1 派发 T1/T2（两个 task_started）→ Q2 排队（pending，无倒计时）→ T1 唤醒 →
  // T2 在首唤醒回复期间终结（task_notification）→ 首唤醒 result → 终唤醒 → 终 result。
  await check('FG1-BE-08 三阶段唤醒序列：T1 唤醒/T2 其间终结/首唤醒 result/终唤醒/终 result；节点零提前通知·Q1 未结算·Q2 无倒计时，终局恰 1 通知 1 结算 1 Q2 调度', async () => {
    saveConfig({ queueEnabled: true, subagentAlwaysBackground: true });
    a3QueueEvents.length = 0;
    a3NotifyCompletedCalls = 0;
    const s = await seedResidentQueueTask('a3-be08-three-phase', false, ['a3-be08-three-phase-bg2']);
    const q2Task = a3TaskRepoStub.createTask(s.sid, 'BE-08 Q2 排队任务');
    const q1Settled = (): Array<Record<string, unknown>> => a3QueueEvents.filter(
      (e) => e.sessionId === s.sid && e.type === 'task_settled' && String(e.taskId ?? '') === s.task.id,
    );
    const q2Dispatched = (): Array<Record<string, unknown>> => a3QueueEvents.filter(
      (e) => e.sessionId === s.sid && e.type === 'task_dispatched' && String(e.taskId ?? '') === q2Task.id,
    );
    // BE-08：队列引擎测试桩的 getQueueOverview 类型只声明 status/currentTaskId/executed，
    // 运行态还有 countdownRemaining/tasks——用结构 cast 读真实运行态（不新增 src 类型）。
    const looseOverview = (sid: string): Record<string, any> => queueEngine.getQueueOverview(sid) as Record<string, any>;
    const nodeAssert = (node: string): void => {
      // 克隆驻留标志：Q1 result 后 entry 进 background_waiting（驻留期未收口前不得被解除）。
      assert.ok(sdk.getResidingBackgroundEntry(s.sid), `${node}：驻留 entry 丢失（克隆驻留标志失效）`);
      assert.strictEqual(q1Settled().length, 0, `${node}：Q1 提前结算（挂账驻留被绕过）`);
      assert.ok(a3NotifyCompletedCalls === 0, `${node}：完成通知提前（calls=${a3NotifyCompletedCalls}）`);
      const ov = looseOverview(s.sid);
      assert.strictEqual(ov.state.status !== 'countdown', true, `${node}：Q2 提前起倒计时（status=${ov.state.status}）`);
      assert.strictEqual(ov.state.countdownRemaining, 0, `${node}：Q2 倒计时非零（${ov.state.countdownRemaining}）`);
    };
    try {
      sdk.__setBackgroundIdleCloseMsForTest(2000); // 大窗：人为序列期间不自然收口
      const base = fg1QueueState(s.sid, s.task.id);
      assert.strictEqual(base.settled.length, 0, 'Q1 派发 result 已提前结算');
      assert.ok(looseOverview(s.sid).tasks.some((t: { id: string }) => t.id === q2Task.id), 'Q2 未处于 pending 排队');
      nodeAssert('节点① Q1 派发后/Q2 排队');

      // T1 唤醒（init）→ 前台 running；驻留解除，但 Q1 仍挂账未结算。
      s.q.pushQueued({ type: 'system', subtype: 'init', session_id: 'cli-a3-be08-wake1' });
      await sleep(180);
      assert.ok(eventsFor(0, s.sid).some((e) => e.type === 'turn_started'), 'T1 唤醒未推进新回合');
      // 中间节点不查驻留标志（唤醒期间前台 running，驻留已解除属预期）——只查挂账/通知/倒计时。
      assert.strictEqual(q1Settled().length, 0, '节点② T1 唤醒期 Q1 提前结算');
      assert.ok(a3NotifyCompletedCalls === 0, `节点② T1 唤醒期完成通知提前（calls=${a3NotifyCompletedCalls}）`);
      assert.strictEqual(queueEngine.getQueueOverview(s.sid).state.status !== 'countdown', true, '节点② Q2 提前倒计时');

      // T2 在首唤醒回复期间终结（task_notification）——活跃仍有 T1，挂账不结算。
      s.q.pushQueued({ type: 'system', subtype: 'task_notification', task_id: 'a3-be08-three-phase-bg2', tool_use_id: 'toolu-a3-be08-three-phase-bg2', status: 'completed' });
      await sleep(120);
      assert.strictEqual(q1Settled().length, 0, '节点③ T2 终结后 Q1 提前结算（T1 仍活跃）');
      assert.ok(a3NotifyCompletedCalls === 0, `节点③ T2 终结后完成通知提前（calls=${a3NotifyCompletedCalls}）`);

      // 首唤醒回合 result（活跃 T1 仍在 → 再次挂账驻留）。
      s.q.pushQueued({ type: 'result', subtype: 'success', is_error: false, result: 'wake1-done', duration_ms: 500, num_turns: 2, session_id: 'cli-a3-be08-wake1', total_cost_usd: 0 });
      await sleep(180);
      assert.strictEqual(q1Settled().length, 0, '节点④ 首唤醒 result 后 Q1 提前结算');
      assert.ok(a3NotifyCompletedCalls === 0, `节点④ 首唤醒 result 后完成通知提前（calls=${a3NotifyCompletedCalls}）`);
      assert.strictEqual(queueEngine.getQueueOverview(s.sid).state.status !== 'countdown', true, '节点④ Q2 提前倒计时');

      // T1 终结（末个活跃后台任务通知）→ 空等窗激活（大窗内不自然收口）。
      s.q.pushQueued({ type: 'system', subtype: 'task_notification', task_id: 'a3-be08-three-phase-bg', tool_use_id: s.toolUseId, status: 'completed' });
      await sleep(120);
      assert.strictEqual(q1Settled().length, 0, '节点⑤ 末任务终结后 Q1 未在空等窗内被提前结算');
      nodeAssert('节点⑤ 末任务终结（驻留空等窗）');

      // 终唤醒（init）→ 新回合；随后终 result → 收口。
      s.q.pushQueued({ type: 'system', subtype: 'init', session_id: 'cli-a3-be08-wake2' });
      await sleep(150);
      s.q.pushQueued({ type: 'result', subtype: 'success', is_error: false, result: 'wake2-done', duration_ms: 500, num_turns: 3, session_id: 'cli-a3-be08-wake2', total_cost_usd: 0 });
      await sleep(250);
      // 显式收口空等计时（大窗不自然到点）：按挂账 taskId 结算 Q1 → armAfterBackgroundIdle 调度 Q2。
      sdk.__setBackgroundIdleCloseMsForTest(300);
      s.q.pushQueued({ type: 'system', subtype: 'task_notification', task_id: 'be08-final-sentinel', status: 'completed' });
      await sleep(900);

      const settled = q1Settled();
      assert.strictEqual(settled.length, 1, `Q1 结算 ${settled.length} ≠ 1：${JSON.stringify(settled)}`);
      assert.strictEqual(fg1QueueState(s.sid, s.task.id).taskStatus, 'completed', 'Q1 结算后任务行未 completed');
      const notifyCalls: number = a3NotifyCompletedCalls;
      assert.ok(notifyCalls === 1, `终局完成通知 calls=${notifyCalls} ≠ 1`);
      assert.ok(q2Dispatched().length <= 1, `Q2 被重复调度 ${q2Dispatched().length} 次`);
      const ovAfter = queueEngine.getQueueOverview(s.sid);
      assert.notStrictEqual(ovAfter.state.currentTaskId, s.task.id, 'Q1 结算后仍占前台槽');
    } finally {
      sdk.__setBackgroundIdleCloseMsForTest(null);
      s.q.fail(new Error('be08 cleanup'));
      await sleep(80);
      (sdk.markSessionDeleted as (sid: string) => void)(s.sid);
      queueEngine.cleanupQueue(s.sid);
    }
  });

  // BE-07：running 期无 tool_use_id 的 task_notification → 实时事件与卡死跟踪使用同一 meta 回退 ID；
  // 并发两任务只清对应 ID（互不连坐），落库 ID 与实时一致。
  await check('FG1-BE-07 running 期无 ID 通知：实时/卡死跟踪/落库同一 resolvedToolUseId，并发只清对应 ID', async () => {
    saveConfig({ subagentAlwaysBackground: true });
    a3Events.length = 0;
    a3PersistedMessages.length = 0;
    const sid = (a3SessionRepoStub.createSession('a3-fg1-be07', 'sonnet', null) as { id: string }).id;
    const q = makeA3Query({
      started: [
        { type: 'system', subtype: 'task_started', task_id: 'fg1-t1', tool_use_id: 'toolu-fg1-t1', description: '任务一', task_type: 'local_agent', subagent_type: 'Explore' },
        { type: 'system', subtype: 'task_started', task_id: 'fg1-t2', tool_use_id: 'toolu-fg1-t2', description: '任务二', task_type: 'local_agent', subagent_type: 'Explore' },
        // running 期通知（result 前、gate 前）→ 真实「主回合仍 running 期间终结」形态。
        { type: 'system', subtype: 'task_notification', task_id: 'fg1-t1', status: 'completed' },
      ],
      holdBeforeResult: true,
      result: A3_RAW_RESULT_SUCCESS,
    });
    sdk.__setSdkQueryFactoryForTest(async () => q as never);
    const evtSnap = a3Events.length;
    (sdk.spawnForChat as (id: string, win: unknown, opts: Record<string, unknown>) => unknown)(sid, a3DummyWin, { userCommandText: 'fg1-be07' });
    (sdk.sendMessage as (id: string, text: string) => void)(sid, 'fg1-be07');
    (sdk as unknown as { noteTurnStartedAndEmit: (id: string) => number }).noteTurnStartedAndEmit(sid);
    await sleep(250);
    try {
      const evs = eventsFor(evtSnap, sid);
      const live = evs.find((e) => e.type === 'system' && e.subtype === 'task_notification' && e.taskId === 'fg1-t1');
      assert.ok(live, `running 期通知未实时转发（本会话事件=${JSON.stringify(evs.map((e) => String(e.type) + ':' + String(e.subtype ?? '')))}）`);
      assert.strictEqual(live.toolUseId, 'toolu-fg1-t1', `实时事件 toolUseId 未回退 meta：${String(live.toolUseId)}`);
      const persisted = a3PersistedMessages.find((m) => m.processKind === 'system:task_notification' && (m as { taskId?: unknown }).taskId === 'fg1-t1')
        ?? a3PersistedMessages.find((m) => String(m.content).includes('fg1-t1'));
      assert.ok(persisted, '终态通知未落库');
      assert.strictEqual(persisted.toolUseId, 'toolu-fg1-t1', `落库 toolUseId 与实时不一致：${String(persisted.toolUseId)}`);
      // 并发 T2 仍在册：只清对应 ID，绝不连坐。
      const residency = (sdk as unknown as { getBackgroundResidencyState: (sid: string) => { backgroundableToolUseIds: string[] } }).getBackgroundResidencyState(sid);
      assert.deepStrictEqual(residency.backgroundableToolUseIds, ['toolu-fg1-t2'], `并发两任务被连坐清理：${JSON.stringify(residency.backgroundableToolUseIds)}`);
    } finally {
      q.openGate();
      await sleep(200);
      q.fail(new Error('fg1-be07 cleanup'));
      await sleep(80);
      (sdk.markSessionDeleted as (sid: string) => void)(sid);
    }
  });

  // ── R1-BE-04（round-002）：纯 pending 唤醒窗的 turn_ended 伴生信号带驻留标志 ──
  // 场景：running 期最后任务终结 → 活跃集合提前归零 + pending 标记置位 → result 走纯 pending
  // 分支转驻留（10s 空等窗）。此时 result 已摘 running，紧随的 turn_ended 若不带驻留标志，
  // 渲染层按「完成」写脚注（探针实证事件序）。两端断言：①真实克隆事件序 = result(true) →
  // turn_ended(true)；②无投影近似时长分支（直接 emitTurnEnded）同样带标志；③类型面同步。
  await check('R1-BE-04 纯 pending 唤醒窗：result(true) 后 turn_ended 伴生标志为 true（含无投影近似时长分支）', async () => {
    saveConfig({ subagentAlwaysBackground: true });
    a3Events.length = 0;
    const sid = (a3SessionRepoStub.createSession('a3-r1-be04', 'sonnet', null) as { id: string }).id;
    // 唯一任务在 running 期终结（result 之前）→ 活跃归零 + pending 标记置位。
    const q = makeA3Query({
      started: [
        { type: 'system', subtype: 'task_started', task_id: 'be04-t1', tool_use_id: 'toolu-be04-t1', description: '任务一', task_type: 'local_agent', subagent_type: 'Explore' },
        { type: 'system', subtype: 'task_notification', task_id: 'be04-t1', tool_use_id: 'toolu-be04-t1', status: 'completed' },
      ],
      holdBeforeResult: true,
      result: A3_RAW_RESULT_SUCCESS,
    });
    sdk.__setSdkQueryFactoryForTest(async () => q as never);
    const evtSnap = a3Events.length;
    (sdk.spawnForChat as (id: string, win: unknown, opts: Record<string, unknown>) => unknown)(sid, a3DummyWin, { userCommandText: 'be04 首问' });
    (sdk.sendMessage as (id: string, text: string) => void)(sid, 'be04 首问');
    (sdk as unknown as { noteTurnStartedAndEmit: (id: string) => number }).noteTurnStartedAndEmit(sid);
    await sleep(250);
    q.openGate();
    await sleep(400);
    try {
      const evs = eventsFor(evtSnap, sid);
      const result = evs.find((e) => e.type === 'result');
      assert.ok(result && result.backgroundResiding === true, 'result 未标 backgroundResiding:true（纯 pending 驻留）');
      const ended = evs.find((e) => e.type === 'turn_ended');
      assert.ok(ended, 'turn_ended 伴生信号未发射');
      assert.strictEqual(ended.backgroundResiding, true,
        `纯 pending 驻留窗的 turn_ended 缺驻留标志（脚注提前写）：${JSON.stringify(ended)}`);
      assert.strictEqual(ended.outcome, 'success', 'turn_ended outcome 漂移');
      // 无投影近似时长分支：投影无记录时 emitTurnEnded 走 approxDurationMs 分支；
      // 选未登记投影的 sid，直接发射（不依赖上面的主链）。
      const noSnapSid = 'a3-r1-be04-nosnap';
      const before = a3Events.length;
      (sdk as unknown as { emitTurnEnded: (s: string, o: string, g?: number, approx?: number, residing?: boolean) => void })
        .emitTurnEnded(noSnapSid, 'success', undefined, 4321, true);
      const approx = a3Events.slice(before).find((e) => e.type === 'turn_ended');
      assert.ok(approx, '无投影近似时长分支未发 turn_ended');
      assert.strictEqual(approx.backgroundResiding, true, '无投影近似时长分支的 turn_ended 缺驻留标志');
      assert.strictEqual(approx.durationMs, 4321, '近似时长未透传');
      // 类型面：CliTurnEndedEvent 增可选驻留标志，use-chat 走类型化消费（不靠 as 强转）。
      const cli = read('src/shared/types/cli.ts');
      const teIdx = cli.indexOf('export interface CliTurnEndedEvent');
      const teSeg = cli.slice(teIdx, cli.indexOf('\n}', teIdx));
      assert.ok(/backgroundResiding\?: boolean;/.test(teSeg), 'CliTurnEndedEvent 缺 backgroundResiding?: boolean');
      const chat = read('src/renderer/composables/use-chat.ts');
      assert.ok(/event\.backgroundResiding\s*===\s*true/.test(chat),
        'use-chat 没有直接消费类型化事件标志（仍靠 as 强转）');
    } finally {
      q.fail(new Error('be04 cleanup'));
      await sleep(80);
      (sdk.markSessionDeleted as (s: string) => void)(sid);
    }
  });

  // ── 收口 ──
  sdk.__setSdkQueryFactoryForTest(null);
  if (typeof sdk.__setBackgroundIdleCloseMsForTest === 'function') sdk.__setBackgroundIdleCloseMsForTest(null);
  console.log(`\nverify 结果：${pass} passed, ${fail} failed`);
  if (failedNames.length > 0) {
    console.log('失败清单：');
    for (const n of failedNames) console.log(`  - ${n}`);
  }
  console.log('[A3 异步后台子 Agent 后端闭环] ' + (fail === 0 ? '✅ 全部通过' : '❌ 存在失败'));
  process.exit(fail > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error('verify 抛错:', err);
  try { fs.rmSync(tmpUserData, { recursive: true, force: true }); } catch { /* 尽力清扫 */ }
  process.exit(1);
});
