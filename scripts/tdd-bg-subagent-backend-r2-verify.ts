// tdd-bg-subagent-backend-r2-verify.ts
// 2026-12-10 后台子任务交互重构增量（B1 原子点）契约卷：子 Agent 内部后台任务隔离、标题保真、
// L2 非顶层侧通道与运行态投影一致性。
// 用例正本 = docs/plans/2026-12-10-bg-subagent-ux-adjust-and-r2-fix/02-test-cases.md §B1（B1-01~B1-14，
// 14 条，禁止删减/合并/弱化）；行为规范 = 同目录 00-behavior-spec.md §B1；实现 = 01-impl-design.md §2.1。
//
// 机制（与 tdd-a3 卷同纪律）：node:assert / check() 计数；不启动 Electron、不 import Electron
// （Module._load seam 把 'electron' 指到 scripts/electron-stub.cjs）；临时 CLAUDE_LINK_TEST_USERDATA
// （用后删除）；受控 SDK 流（__setSdkQueryFactoryForTest 假 query）；B1-11~B1-13 用可控时钟注入
// （假 Date.now，严禁真实 60s setTimeout）；B1-10 在剥离 grep 的 PATH 环境下执行。
//
// 运行：node node_modules/tsx/dist/cli.mjs scripts/tdd-bg-subagent-backend-r2-verify.ts
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { strict as assert } from 'node:assert';
import { v4 as uuidv4 } from 'uuid';
// R3-P2-07（2026-12-11 round3 F4）：禁用键零值检测器单源——直接导入共享 lib（A3-09 同源同实现），
// 删除本卷本地副本 stripSourceComments/findDisableZeroAssignments（副本自证假绿面消除）。
import { findDisableZeroAssignments } from './lib/bg-disable-zero-guard';
// R5-P3-01 / R5-M-03（2026-12-12 round4 修复组 B）：结构钉与保真度钉改 AST 形态——用 typescript
// 解析 lib / sdk-backend.ts 源码，断言落在真实语法节点（注释文本不参与），不再用裸 includes 钉
//（旧钉可被「仅注释字面」满足，形成注释假绿）。
import * as ts from 'typescript';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel: string): string =>
  fs.readFileSync(path.join(repoRoot, rel), 'utf8').replace(/\r\n/g, '\n');

// ── 1. 测试环境：临时 userData + Module._load seam（先于任何主进程模块 require）──
const tmpUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-link-b1r2-ud-'));
process.env.CLAUDE_LINK_TEST_USERDATA = tmpUserData;
process.on('exit', () => {
  try { fs.rmSync(tmpUserData, { recursive: true, force: true }); } catch { /* 尽力清扫 */ }
});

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
const b1Sessions = new Map<string, Record<string, unknown>>();
const b1SessionRepoStub = {
  createSession: (name: string, _model: string, workingDir: string | null) => {
    const id = uuidv4();
    const s = {
      id, name, model: 'sonnet', workingDir: workingDir ?? null, cliSessionId: null as string | null,
      permissionMode: null as string | null, modelOverride: null as string | null,
      providerOverride: null as string | null, maxTurns: 200, thinkingLevel: null as string | null,
    };
    b1Sessions.set(id, s);
    return s;
  },
  getSession: (id: string) => b1Sessions.get(id) ?? null,
  updateCliSessionId: (id: string, sid: string | null) => {
    const s = b1Sessions.get(id);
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
interface B1TaskRow {
  id: string; sessionId: string; prompt: string; status: string; paused: boolean;
  clientMessageId: string | null; sortOrder: number; attachments: unknown[];
  result: string | null; errorMessage: string | null; createdAt: string;
}
const b1TaskStore = new Map<string, B1TaskRow>();
const b1TaskRepoStub = {
  getTask: (id: string) => (b1TaskStore.get(id) as never) ?? null,
  createTask: (sessionId: string, prompt: string) => {
    const id = uuidv4();
    const row: B1TaskRow = {
      id, sessionId, prompt, status: 'pending', paused: false, clientMessageId: null,
      sortOrder: 0, attachments: [], result: null, errorMessage: null, createdAt: new Date().toISOString(),
    };
    b1TaskStore.set(id, row);
    return row;
  },
  updateTaskStatus: (id: string, status: string) => { const t = b1TaskStore.get(id); if (t) t.status = status; },
  updateTaskError: (id: string, error: string) => { const t = b1TaskStore.get(id); if (t) { t.errorMessage = error; t.status = 'failed'; } },
  updateTaskResult: (id: string, result: string) => { const t = b1TaskStore.get(id); if (t) { t.status = 'completed'; t.result = result; } },
  setTaskClientMessageId: (id: string, mid: string) => { const t = b1TaskStore.get(id); if (t) t.clientMessageId = mid; },
  getTasksBySession: (sid: string) => [...b1TaskStore.values()].filter((t) => t.sessionId === sid) as never,
  getPendingTasks: (sid: string) => [...b1TaskStore.values()].filter((t) => t.sessionId === sid && t.status === 'pending' && !t.paused) as never,
  pauseAllPending: (sid: string) => { for (const t of b1TaskStore.values()) if (t.sessionId === sid && t.status === 'pending') t.paused = true; },
  setTaskPaused: (id: string, paused: boolean) => { const t = b1TaskStore.get(id); if (t) t.paused = paused; },
  reorderTasks: () => { /* no-op */ },
  resumeAllPending: (sid: string) => { for (const t of b1TaskStore.values()) if (t.sessionId === sid && t.paused) t.paused = false; },
};
interface B1PersistedRow { id: string; [k: string]: unknown }
const b1PersistedMessages: B1PersistedRow[] = [];
const b1MessageRepoStub = {
  createMessage: (args: Record<string, unknown>) => {
    const row: B1PersistedRow = { id: `m-${uuidv4()}`, ...args, createdAt: new Date().toISOString() };
    b1PersistedMessages.push(row);
    return row;
  },
  createMessageWithAttachments: (args: Record<string, unknown>) => {
    const row: B1PersistedRow = { id: `m-${uuidv4()}`, ...args, createdAt: new Date().toISOString() };
    b1PersistedMessages.push(row);
    return row;
  },
  getMessages: () => [] as unknown[],
  getMessagesBySession: () => b1PersistedMessages.slice(),
  getMessagesByTask: () => [] as unknown[],
  getRecentMessagesForTurnCheck: () => b1PersistedMessages.slice(-50).reverse(),
  updateMessage: () => null,
  getMessageByClientMessageId: () => null,
};
const b1NotifierStub = {
  notifySessionCompleted: () => undefined,
  notifySessionNetworkInterrupted: () => undefined,
};
const b1TopicAnalyzerStub = {
  maybeRetrySessionNaming: () => undefined,
  cancelSessionTopicAnalysis: () => undefined,
};

const origB1Load = require('module')._load as (
  req: string, parent?: unknown, isMain?: boolean,
) => unknown;
// B3-13（2026-12-10）：桥接绑定列表夹具——ipc-handlers 的 CHAT_STOP_TASK 经 bridge/init 的
// bridgeBindingList() 做只读纵深拦截。桥接模块只被 ipc-handlers / index.ts 引用（sdk-backend /
// task-queue-engine 均不 import），stub 化对既有 B1/B2 用例零影响。
const b313BridgeBindings: Array<{ sessionId: string; platform: string }> = [];
const b313BridgeInitStub = {
  bridgeBindingList: () => b313BridgeBindings,
  bridgeConfigGet: () => ({}),
  bridgeConfigSave: async () => ({}),
  bridgeStatusGet: () => [],
  bridgeFeishuTest: async () => ({}),
  bridgeWechatQrcode: async () => ({}),
  bridgeWechatQrcodeStatus: async () => ({}),
  bridgePlatformRestart: async () => [],
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
(require('module') as any)._load = function (req: string, parent: unknown, isMain: boolean) {
  // B3-13：electron stub 补 ipcMain（regInvokeHandler 需要 ipcMain.handle）+ app.getVersion
  // （electron-store initDataListener 需要）——仅这两项缺失会让 ipc-handlers 装载抛错。
  if (req === 'electron') {
    const stub = require(path.join(repoRoot, 'scripts', 'electron-stub.cjs')) as Record<string, unknown>;
    const appStub = { ...(stub.app as Record<string, unknown>), getVersion: () => '0.0.0-tdd' };
    return {
      ...stub,
      app: appStub,
      ipcMain: { handle: (): void => {}, on: (): void => {} },
      BrowserWindow: class { },
      clipboard: { writeText: (): void => {}, readText: () => '' },
      shell: { openExternal: async () => '', showItemInFolder: (): void => {}, openPath: async () => '' },
      dialog: { showOpenDialog: async () => ({ canceled: true }), showSaveDialog: async () => ({ canceled: true }) },
    };
  }
  if (/[\\/]bridge[\\/]init$/.test(req)) return b313BridgeInitStub;
  if (/[\\/]connection$/.test(req)) return fakeConnection;
  if (/[\\/]session-repo$/.test(req)) return b1SessionRepoStub;
  if (/[\\/]task-repo$/.test(req)) return b1TaskRepoStub;
  if (/[\\/]message-repo$/.test(req)) return b1MessageRepoStub;
  if (/[\\/]session-completion-notifier$/.test(req)) return b1NotifierStub;
  if (/[\\/]topic-analyzer$/.test(req)) return b1TopicAnalyzerStub;
  return origB1Load.call(this, req, parent, isMain);
};

// ── 2. 安全 require 主进程模块 ──
// B2（IR2-P3-02）行为面：readForkedUuidMapFromJsonl / resolveEditForkAnchor 经 importSdk() 走
// 动态 ESM import('@anthropic-ai/claude-agent-sdk')——用 module.register 追加 resolve/load 钩子
// 把该包重定向到假 sdk 模块源（tdd-a2-edit-resend-anchor-verify 同款，本卷自带独立实现）。
// 假 getSessionMessages 模拟真实 SDK 的 dir 过滤语义（sdk.d.ts:692-698：省略 dir 搜索全部
// projects 子目录；带 dir 只查该 munge 目录）——B2-06 正是该语义的回归面。
const b2FakeSdkSessions = new Map<string, Array<{ type: string; uuid: string; message?: { content?: unknown } }>>();
const b2FakeSdkValidDir = new Map<string, string | undefined>();
const b2FakeSdkGetMessagesCalls: Array<{ id: string; dir?: string }> = [];
{
  const modRegister = require('node:module') as { register: (spec: string, parent: string) => unknown };
  if (typeof modRegister.register === 'function') {
    const loaderDir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-link-b1r2-sdk-'));
    const loaderPath = path.join(loaderDir, 'fake-sdk-loader-b2.mjs');
    fs.writeFileSync(
      loaderPath,
      [
        'export function resolve(specifier, context, nextResolve) {',
        "  if (specifier === '@anthropic-ai/claude-agent-sdk') {",
        "    return { url: 'file:///claude-link-test-fake-sdk-b2.mjs', shortCircuit: true };",
        '  }',
        '  return nextResolve(specifier, context);',
        '}',
        'export function load(url, context, nextLoad) {',
        "  if (url === 'file:///claude-link-test-fake-sdk-b2.mjs') {",
        '    return {',
        "      format: 'module',",
        '      source: [',
        "        'const sessions = globalThis.__b2FakeSdkSessions || new Map();',",
        "        'const validDirs = globalThis.__b2FakeSdkValidDir || new Map();',",
        "        'const calls = globalThis.__b2FakeSdkGetMessagesCalls || [];',",
        "        'export async function getSessionMessages(id, options) {',",
        "        '  calls.push({ id, dir: options ? options.dir : undefined });',",
        "        '  const rows = sessions.get(id) ?? [];',",
        "        '  if (!options || options.dir === undefined) return rows;',",
        "        '  return validDirs.get(id) === options.dir ? rows : [];',",
        "        '}',",
        "        'export async function forkSession(id, opts) { return { sessionId: `forked-${id}` }; }',",
        "        'export function query() { throw new Error(\"fake sdk query 不应被直接调用\"); }',",
        "        'export default { query, getSessionMessages, forkSession };',",
        '      ].join("\\n"),',
        '      shortCircuit: true,',
        '    };',
        '  }',
        '  return nextLoad(url, context);',
        '}',
      ].join('\n'),
    );
    modRegister.register(pathToFileURL(loaderPath).href, pathToFileURL(path.join(loaderDir, 'noop-b2.js')).href);
    (globalThis as { __b2FakeSdkSessions?: unknown }).__b2FakeSdkSessions = b2FakeSdkSessions;
    (globalThis as { __b2FakeSdkValidDir?: unknown }).__b2FakeSdkValidDir = b2FakeSdkValidDir;
    (globalThis as { __b2FakeSdkGetMessagesCalls?: unknown }).__b2FakeSdkGetMessagesCalls = b2FakeSdkGetMessagesCalls;
    process.on('exit', () => {
      try { fs.rmSync(loaderDir, { recursive: true, force: true }); } catch { /* 尽力清扫 */ }
    });
  }
}
const sdk = require('../src/main/modules/sdk-backend') as Record<string, (...args: unknown[]) => unknown> & {
  __setSdkQueryFactoryForTest: (f: unknown) => void;
  __setBackgroundIdleCloseMsForTest: (ms: number | null) => void;
  spawnForChat: (id: string, win: unknown, opts: Record<string, unknown>) => unknown;
  sendMessage: (id: string, text: string) => void;
  markSessionDeleted: (sid: string) => void;
  killProcess: (id: string, reason: string, win: unknown) => void;
  getBackgroundResidencyState: (sid: string) => { residing: boolean; activeTaskIds: string[]; backgroundableToolUseIds: string[] };
  getActiveBackgroundTaskSnapshot: (sid: string) => Array<Record<string, unknown>> | null;
  hasActiveBackgroundTasks: (sid: string) => boolean;
  noteTurnStartedAndEmit: (sid: string) => number;
  // B2（IR2-P2-02）：只读挂账归属助手 + 隔离/合成帧/映射行为面直调入口。
  getEntryOwnedQueueTaskIds: (sid: string) => string[];
  beginResidingTurn: (sid: string) => number;
  killProcessAndWait: (sid: string, reason: string, win?: unknown) => Promise<void>;
  resolveEditForkAnchor?: (
    cliSessionId: string,
    workingDir: string | null,
    dbPrevUuid: string | null,
    targetUserUuid?: string | null,
  ) => Promise<{ upToMessageId: string; assistantUuid: string } | null>;
  readForkedUuidMapFromJsonl?: (
    oldSid: string,
    newSid: string,
    workingDir: string | null,
    oldMsgs?: Array<{ type: string; uuid: string }>,
  ) => Promise<Record<string, string>>;
};
// B2（IR2-P2-02）：真实队列引擎——孤儿挂账收口链（settleOrphanedDeferredTask /
// recoverOrphanedQueueAfterExit）经 runTaskNow→popExecute 与 sdk-backend 退出收口真实驱动。
const queueEngine = require('../src/main/modules/task-queue-engine') as {
  runTaskNow: (taskId: string, win: unknown) => unknown;
  getQueueOverview: (sid: string) => {
    state: { status: string; standbyReason: string | null; currentTaskId: string | null };
    executed: Array<{ taskId: string; outcome: string }>;
  };
  cleanupQueue: (sid: string) => void;
  settleOrphanedDeferredTask?: (
    sid: string, taskId: string, win: unknown,
  ) => boolean;
};
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { saveConfig, clearConfig } = require('../src/main/modules/config-manager') as {
  saveConfig: (c: Record<string, unknown>) => Record<string, unknown>;
  clearConfig: () => Record<string, unknown>;
};
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { initPushBus, setWebPushSink } = require('../src/main/modules/push-bus') as {
  initPushBus: (getWin: () => unknown) => void;
  setWebPushSink: (sink: (channel: string, args: unknown[]) => void) => void;
};
// eslint-disable-next-line @typescript-eslint/no-var-requires
const tpH = require('../src/main/modules/turn-projection') as {
  reset: () => void;
  noteTurnStarted: (sid: string, gen: number) => number | null;
  noteTurnEvent: (sid: string, event: Record<string, unknown>) => void;
  noteTurnEnded: (sid: string, gen: number, outcome: string) => void;
  getSnapshot: (sid: string) => Record<string, unknown> | null;
  clearSession: (sid: string) => void;
  noteActiveBackgroundTask: (sid: string, taskId: string, meta: Record<string, unknown>) => void;
  noteBackgroundResidency: (
    sessionId: string,
    state: { residing: boolean; activeTaskIds: string[]; backgroundableToolUseIds: string[] },
  ) => void;
};

clearConfig();
saveConfig({ cliPath: process.execPath, subagentAlwaysBackground: true });

// 事件采集：push-bus webSink 单点捕获 chat:event + queue:event（a3 卷同款 dummyWin）。
const b1Events: Array<Record<string, unknown>> = [];
// B2：队列事件采集面（task_settled / queue_halted / state_changed）——孤儿收口断言用。
const b2QueueEvents: Array<Record<string, unknown>> = [];
const b1DummyWin = {
  webContents: { send: () => undefined },
  isDestroyed: () => true,
  isFocused: () => true,
  flashFrame: () => undefined,
};
initPushBus(() => b1DummyWin);
setWebPushSink((channel: string, args: unknown) => {
  if (channel === 'queue:event') {
    const payload = (Array.isArray(args) ? args[0] : args) as
      | { sessionId?: string; type?: string; taskId?: string; data?: Record<string, unknown> }
      | undefined;
    if (!payload) return;
    b2QueueEvents.push(structuredClone(payload) as Record<string, unknown>);
    return;
  }
  if (channel !== 'chat:event') return;
  const payload = (Array.isArray(args) ? args[0] : args) as
    | { sessionId?: string; event?: Record<string, unknown> }
    | undefined;
  if (!payload) return;
  // 序列化形态钉：sink 必须持有深拷贝（杜绝进程内引用事后追认的假绿，a3 卷同纪律）。
  const cloned = structuredClone(payload);
  b1Events.push({ sessionId: cloned.sessionId, ...(cloned.event ?? {}) });
});
const eventsFor = (snap: number, sid: string): Array<Record<string, unknown>> =>
  b1Events.slice(snap).filter((e) => e.sessionId === sid);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ── 3. 受控假 query（a3 卷 makeA3Query 同形）──
interface B1Query {
  queued: Array<Record<string, unknown>>;
  pushQueued(m: Record<string, unknown>): void;
  openGate(): void;
  fail(err: Error): void;
  interrupt(): Promise<void>;
  stopTask(taskId: string): Promise<void>;
  setPermissionMode(mode: string): Promise<void>;
  setModel?(model: string): Promise<void>;
  getContextUsage(): Promise<{ maxTokens: number; rawMaxTokens: number; totalTokens: number; percentage: number }>;
  close(): void;
}
function makeB1Query(plan: {
  started?: Array<Record<string, unknown>>;
  holdBeforeResult?: boolean;
  result?: Record<string, unknown>;
  afterResult?: Array<Record<string, unknown>>;
  endGate?: boolean;
}): B1Query {
  let rejectRun!: (err: Error) => void;
  const failure = new Promise<never>((_, rej) => { rejectRun = rej; });
  failure.catch(() => { /* 收尾后 fail() 不产生未处理 rejection */ });
  const raceFail = <T,>(p: Promise<T>): Promise<T> => Promise.race([p, failure]) as Promise<T>;
  let openGate: () => void = () => undefined;
  const gate = plan.holdBeforeResult
    ? new Promise<void>((res) => { openGate = res; })
    : Promise.resolve();
  // endGate：流末自然结束（result 分支转驻留后）不再挂起等事件——用于「驻留/终态」形态。
  const endGateP = plan.endGate ? new Promise<void>(() => { /* 永不 resolve：驻留后由 fail() 收尾 */ }) : null;
  const queued: Array<Record<string, unknown>> = [];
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
    while (true) {
      if (queued.length === 0) {
        await raceFail(new Promise<void>((r) => { notifyQueued = r; }));
        continue;
      }
      yield queued.shift() as Record<string, unknown>;
      await raceFail(new Promise<void>((r) => setTimeout(r, 16)));
      if (!endGateP && queued.length === 0) continue;
      if (endGateP && queued.length === 0) break;
    }
    if (endGateP) {
      await raceFail(endGateP);
      return;
    }
    await raceFail(new Promise<void>(() => { /* 挂起直至 fail() */ }));
  };
  const q = {
    queued,
    pushQueued,
    openGate() { openGate(); },
    fail(err: Error) { rejectRun(err); },
    async interrupt() { /* ack 即返回 */ },
    async stopTask(_taskId: string) { /* spy */ },
    async setPermissionMode(_mode: string) { /* spy */ },
    async setModel(_model: string) { /* spy */ },
    async getContextUsage() { return { maxTokens: 0, rawMaxTokens: 0, totalTokens: 0, percentage: 0 }; },
    close() { /* no-op */ },
    [Symbol.asyncIterator]: gen,
  } as unknown as B1Query;
  return q;
}

const B1_RAW_RESULT_SUCCESS: Record<string, unknown> = {
  type: 'result', subtype: 'success', is_error: false, result: 'done',
  duration_ms: 1000, num_turns: 1, session_id: 'cli-b1', total_cost_usd: 0,
};

/** 播种「主 Agent 前台回合 + 给定 started 事件」的会话，result 后按需驻留。 */
async function seedTurn(tag: string, started: Array<Record<string, unknown>>, opts: { endGate?: boolean } = {}): Promise<{
  sid: string; q: B1Query;
}> {
  const session = b1SessionRepoStub.createSession(tag, 'sonnet', null) as { id: string };
  const q = makeB1Query({
    started,
    holdBeforeResult: true,
    result: B1_RAW_RESULT_SUCCESS,
    endGate: opts.endGate,
  });
  sdk.__setSdkQueryFactoryForTest(async () => q as never);
  sdk.spawnForChat(session.id, b1DummyWin, { userCommandText: `${tag} 首问` });
  sdk.sendMessage(session.id, `${tag} 首问`);
  sdk.noteTurnStartedAndEmit(session.id);
  await sleep(200);
  q.openGate();
  await sleep(300);
  return { sid: session.id, q };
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

// ── 3.5 B2 队列挂账夹具（IR2-P2-02；a3 卷 seedResidentQueueTask 同形）──
// Q1 由 runTaskNow 经真实队列引擎出队；Q1 回合 success result + 后台仍活跃 → noteTurnOutcome
// 把 Q1 挂账进 background_waiting（deferredSettlements[Q1]=success），用于验证孤儿收口。
async function seedResidentQueueTask(tag: string, opts: { endGate?: boolean; extraBgIds?: string[] } = {}): Promise<{
  sid: string; q: B1Query; task: { id: string; sessionId: string }; toolUseId: string;
}> {
  const session = b1SessionRepoStub.createSession(tag, 'sonnet', null) as { id: string };
  const toolUseId = `toolu-${tag}`;
  const started: Array<Record<string, unknown>> = [
    { type: 'system', subtype: 'task_started', task_id: `${tag}-bg`, tool_use_id: toolUseId, task_type: 'local_agent', subagent_type: 'Explore' },
    ...(opts.extraBgIds ?? []).map((id) => ({
      type: 'system', subtype: 'task_started', task_id: id, tool_use_id: `toolu-${id}`, task_type: 'local_agent', subagent_type: 'Explore',
    })),
  ];
  const q = makeB1Query({ started, holdBeforeResult: true, result: B1_RAW_RESULT_SUCCESS, endGate: opts.endGate });
  sdk.__setSdkQueryFactoryForTest(async () => q as never);
  const task = b1TaskRepoStub.createTask(session.id, `${tag} 队列任务`) as { id: string; sessionId: string };
  queueEngine.runTaskNow(task.id, b1DummyWin);
  await sleep(250);
  q.openGate();
  await sleep(350);
  return { sid: session.id, q, task, toolUseId };
}

/** 队列侧结算快照（task_settled 事件 + 任务行终态 + 前台槽/历史）。 */
function b2QueueState(sid: string, taskId: string): {
  settled: Array<{ taskId: string; outcome: string }>;
  taskStatus: string;
  currentTaskId: string | null;
  status: string;
  historyOutcomes: string[];
} {
  const settled = b2QueueEvents
    .filter((e) => e.sessionId === sid && e.type === 'task_settled')
    .map((e) => ({ taskId: String(e.taskId ?? ''), outcome: String((e.data as { outcome?: unknown })?.outcome ?? '') }));
  const overview = queueEngine.getQueueOverview(sid);
  return {
    settled,
    taskStatus: b1TaskStore.get(taskId)?.status ?? '<missing>',
    currentTaskId: overview.state.currentTaskId,
    status: overview.state.status,
    historyOutcomes: overview.executed.filter((h) => h.taskId === taskId).map((h) => h.outcome),
  };
}

// ── 4. 可控时钟（B1-11~B1-13 专用；严禁真实 60s setTimeout）──
// 直接替换 Date.now：noteTurnStarted/noteSystemEvent 的 startedAtServer/Date.now() 全部走假时钟。
function withFakeNow<T>(startAt: number, fn: (advance: (ms: number) => void) => T): T {
  const real = Date.now;
  let fake = startAt;
  Date.now = () => fake;
  try {
    return fn((ms) => { fake += ms; });
  } finally {
    Date.now = real;
  }
}

// R3-P1-01 + R3-P2-07（b1-13b 重写专用）：假时钟 + 假定时器双控——noteTurnEnded 的
// retentionTimers 用真实 setTimeout(60000)，仅假 Date.now 无法令其到期；本 harness 同步替换
// globalThis.setTimeout/clearTimeout 为确定性队列，advance(ms) 推进假时钟并按到期序同步触发
// 回调（turn-projection 的 timer.unref 兼容形态照常满足）。fn 必须全同步（投影面 API 均同步）。
function withFakeTimers(startAt: number, fn: (advance: (ms: number) => void) => void): void {
  const realNow = Date.now;
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  let fake = startAt;
  Date.now = () => fake;
  interface FakeTimer { id: number; dueAt: number; cb: () => void }
  const timers = new Map<number, FakeTimer>();
  let seq = 0;
  globalThis.setTimeout = ((cb: (...args: unknown[]) => void, ms?: number) => {
    const id = ++seq;
    timers.set(id, { id, dueAt: fake + Math.max(0, ms ?? 0), cb: () => cb() });
    // turn-projection 检查 typeof timer.unref === 'function'——提供同形 no-op。
    return { id, ref: () => undefined, unref: () => undefined } as unknown as ReturnType<typeof realSetTimeout>;
  }) as unknown as typeof setTimeout;
  globalThis.clearTimeout = ((t: unknown) => {
    const id = (t as { id?: number } | null | undefined)?.id;
    if (typeof id === 'number') timers.delete(id);
  }) as unknown as typeof clearTimeout;
  try {
    const advance = (ms: number): void => {
      fake += ms;
      const due = [...timers.values()].filter((t) => t.dueAt <= fake).sort((a, b) => a.dueAt - b.dueAt);
      for (const t of due) {
        timers.delete(t.id);
        t.cb();
      }
    };
    fn(advance);
  } finally {
    Date.now = realNow;
    globalThis.setTimeout = realSetTimeout;
    globalThis.clearTimeout = realClearTimeout;
  }
}

// ── 5. B1-10 专用：禁用键零值检测器（R3-P2-07 起共享自 scripts/lib/bg-disable-zero-guard.ts）──
// 检测器与 A3-09 同源同实现（字符串感知注释剥离 + '0'/"0"/`0` 三引号形态 + 不跨语句分号窗）；
// 本卷删除本地副本后直接导入运行，杜绝「副本自证」假绿面（改 lib 即两卷同步生效）。

/**
 * B1-10 结构钉的 AST 事实抽取（R5-P3-01，2026-12-12 round4 修复组 B）。
 * 原实现用 `libSrc.includes('createSourceFile')` 一类裸文本钉——注释里的同词即可满足，且
 * 「旧手写状态机正文 + 现版头注释」混拼文本也能全过（审查侧 P6 探针四种文本矩阵实证）。
 * 本抽取器把断言对象从「文件文本」改为「语法树事实」：注释不产生 AST 节点，字符串字面量则
 * 用其解码后的值比对（不依赖引号写法），因此「仅注释文本」「旧实现 + 新头注释」两种假绿
 * 形态必然不满足。
 *   - importsTypescript：存在 `import … from 'typescript'`（含 `import * as ts`）；
 *   - callsCreateSourceFile：存在对 `createSourceFile` 的成员调用（属性访问终点名匹配）；
 *   - stringLiterals：全部字符串字面量的解码值集合（含模板串无插值形态）；
 *   - regexSourceConst(name)：指定 const 的正则源串解码值（字符串字面量或「前缀 + `${KEY}` +
 *     尾串」的无插值模板表达式——模板表达式取首段与各 span 的 literal 文本拼接）。
 */
function extractLibFacts(src: string): {
  importsTypescript: boolean;
  callsCreateSourceFile: boolean;
  stringLiterals: Set<string>;
  regexSourceConst: (name: string) => string | null;
} {
  const sf = ts.createSourceFile('lib-facts.ts', src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  let importsTypescript = false;
  let callsCreateSourceFile = false;
  const stringLiterals = new Set<string>();
  const constInits = new Map<string, string>();
  const decodeRegexInit = (init: ts.Expression): string | null => {
    if (ts.isStringLiteral(init) || ts.isNoSubstitutionTemplateLiteral(init)) return init.text;
    if (ts.isTemplateExpression(init)) {
      return init.head.text + init.templateSpans.map((s) => s.literal.text).join('');
    }
    return null;
  };
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      if (node.moduleSpecifier.text === 'typescript') importsTypescript = true;
    }
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'createSourceFile') {
        callsCreateSourceFile = true;
      }
    }
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      stringLiterals.add(node.text);
    }
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const decoded = decodeRegexInit(node.initializer);
      if (decoded != null) constInits.set(node.name.text, decoded);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return {
    importsTypescript,
    callsCreateSourceFile,
    stringLiterals,
    regexSourceConst: (name: string) => constInits.get(name) ?? null,
  };
}

/**
 * B1-10「键名与零值间距受约束」契约钉（R5-P3-01 第二部分）。
 * 审查基线里的三条旧钉 `includes('{0,80}')` / `includes('[^;,=!]')` / `includes('[=:]')` 是
 * 针对旧实现「源码里的正则字面量」写的——R4-P1-01 重写把匹配窗搬进常量
 * `DISABLE_ZERO_RE_SOURCE` 后它们仍字面成立，但按裸文本判据它们同样能被注释满足，故不能
 * 原样恢复。这里改为：先从 AST 取出该常量的**解码后正则源串**（= 上游实际编译的正则），
 * 再对该源串断言三段结构，并按它构造 0/80/81 间距样本做行为判定——把「键名到零值串的
 * 间距受 80 字符窗约束」这一契约用当前实现形态钉住（不是恢复旧正则实现）。
 * 注：80 是上游写入 `{0,80}` 的口径（lib:24-34 文档），放宽窗会立刻使 81 间距样本变绿；收窄
 * 窗会使 80 样本转红——两侧都能咬合。
 */
function assertKeyValueGapContract(regexSource: string, finder: (s: string) => string[]): void {
  assert.ok(regexSource.includes('{0,80}'),
    `检测器匹配窗缺 {0,80} 间距上限（R5-P3-01 必红）：DISABLE_ZERO_RE_SOURCE=${JSON.stringify(regexSource)}`);
  assert.ok(regexSource.includes('[^;,=!]'),
    `检测器间距字符类缺 [^;,=!]（跨语句/比较符排除面消失，R5-P3-01 必红）：${JSON.stringify(regexSource)}`);
  assert.ok(regexSource.includes('[=:]'),
    `检测器未覆盖对象冒号形态 [=:]（R5-P3-01 必红）：${JSON.stringify(regexSource)}`);
  assert.ok(regexSource.includes("['\"`]0['\"`]"),
    `检测器未覆盖单/双/反引号三种零值字面（R5-P3-01 必红）：${JSON.stringify(regexSource)}`);
  const key = 'CLAUDE_CODE_DISABLE_BACKGROUND_TASKS';
  const gap = (n: number): string => `env.${key}${' '.repeat(n)}= '0'`;
  assert.equal(finder(gap(0)).length, 1, '间距契约：0 间距样本应命中（窗下限）');
  assert.equal(finder(gap(80)).length, 1, '间距契约：80 间距样本应命中（窗上限内沿）');
  assert.equal(finder(gap(81)).length, 0, '间距契约：81 间距样本不得命中（{0,80} 上限失守）');
  assert.equal(finder(`env.${key}; other = '0'`).length, 0, '间距契约：跨分号语句不得命中');
  assert.equal(finder(`env.${key}, other = '0'`).length, 0, '间距契约：跨逗号不得命中');
}

/**
 * 「全仓扫描调用以 `{ sfc: /\\.vue$/i.test(…) }` 第二参分派」结构钉（R6-P3-01，2026-12-13 round-003 修复组 H）。
 * 用 AST 事实而非裸文本：注释里的同形字面不产生调用节点，故「仅注释写形态」的假绿文本必然不满足；
 * 同时检查的每个 `findDisableZeroAssignments(...)` 调用都必须带该第二参（丢参回退 → 转红）。
 * 说明：round-002 修复指令给出的字面 regex `findDisableZeroAssignments\([^)]*\{ sfc: …` 对真实
 * 调用不可匹配（`[^)]*` 不能穿过 `fs.readFileSync(file, 'utf8')` 的右括号，实测两卷均 false），
 * 故按同一意图改为语义等价且可判别的 AST 形态（报告 §四.1 已申报偏离）。
 */
function hasSfcDispatchCall(source: string, label: string): boolean {
  const sf = ts.createSourceFile(`${label}.ts`, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (
      ts.isCallExpression(node)
      && ts.isIdentifier(node.expression)
      && node.expression.text === 'findDisableZeroAssignments'
      && node.arguments.length >= 2
    ) {
      const arg = node.arguments[1];
      if (arg && ts.isObjectLiteralExpression(arg)) {
        for (const prop of arg.properties) {
          if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name) && prop.name.text === 'sfc') {
            const init = prop.initializer;
            if (
              ts.isCallExpression(init)
              && ts.isPropertyAccessExpression(init.expression)
              && init.expression.name.text === 'test'
              && init.expression.expression.kind === ts.SyntaxKind.RegularExpressionLiteral
              && (init.expression.expression as ts.RegularExpressionLiteral).text === String.raw`/\.vue$/i`
            ) {
              found = true;
            }
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

/**
 * 结构钉负对照夹具：按 AST 位置删去每个 `findDisableZeroAssignments(…, { sfc: … })` 调用的
 * `sfc` 属性（含其后一个逗号），返回删参后的文本——用于证明结构钉具备判别力（删参必判 false）。
 * 按节点位置切文本而非按字面 needle 替换，调用形态改动后负对照仍成立。
 */
function stripSfcProperty(source: string): string {
  const sf = ts.createSourceFile('strip-sfc.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const cuts: Array<[number, number]> = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node)
      && ts.isIdentifier(node.expression)
      && node.expression.text === 'findDisableZeroAssignments'
      && node.arguments.length >= 2
    ) {
      const arg = node.arguments[1];
      if (arg && ts.isObjectLiteralExpression(arg)) {
        for (const prop of arg.properties) {
          if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name) && prop.name.text === 'sfc') {
            const trailing = source.slice(prop.end, prop.end + 1) === ',' ? prop.end + 1 : prop.end;
            cuts.push([prop.getStart(sf), trailing]);
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  let out = source;
  for (const [start, end] of cuts.sort((a, b) => b[0] - a[0])) {
    out = out.slice(0, start) + out.slice(end);
  }
  return out;
}

async function main(): Promise<void> {
  // 行为面共享纯模块（RED 阶段不存在 → 用例如实红）。
  let taskNotification: Record<string, unknown> = {} as Record<string, unknown>;
  try {
    taskNotification = (await import('../src/shared/task-notification')) as unknown as Record<string, unknown>;
  } catch { /* 模块未实施（RED 预期） */ }

  console.log('=== B1 · 共享纯函数（标题兜底 / 耗时裁决）===');

  // R3-P2-01（round-003 F4 补测）：resolveTaskDurationMs 单侧时间戳缺失严格返回 null。
  // 旧实现 `if (hasStart || hasFinish) return 0;` 会为「仅 startedAt 或仅 finishedAt 且无
  // usage 信号」伪造 0ms，覆写 subagent-groups 的消息首尾差回退（00-behavior-spec:198 契约）。
  await check('R3-P2-01 resolveTaskDurationMs 单侧时间戳缺失返回 null：双侧差值/显式 0/正值/倒挂语义不变，mergeBackgroundTaskOutcomes 同口径不造 0ms', () => {
    const resolve = taskNotification.resolveTaskDurationMs as
      | ((usageDurationMs: number | null | undefined, startedAt: number | null | undefined, finishedAt: number | null | undefined) => number | null)
      | undefined;
    assert.equal(typeof resolve, 'function', '缺 resolveTaskDurationMs 导出');
    // 单侧缺失（无 usage 信号）→ null（绝不伪造 0ms）。
    assert.equal(resolve!(undefined, 1000, undefined), null, '仅 startedAt 且无 usage 须返回 null（R3-P2-01 必红）');
    assert.equal(resolve!(undefined, undefined, 2000), null, '仅 finishedAt 且无 usage 须返回 null（R3-P2-01 必红）');
    assert.equal(resolve!(null, 0, undefined), null, 'startedAt=0 视为缺失，无 usage 须返回 null');
    // 既有语义零回归。
    assert.equal(resolve!(undefined, 1000, 2000), 1000, '双侧差值路径被误改');
    assert.equal(resolve!(undefined, 2000, 1000), 0, '倒挂钳 0 路径被误改');
    assert.equal(resolve!(0, undefined, undefined), 0, '显式 usage 0（无起止）路径被误改');
    assert.equal(resolve!(0, 1000, 2000), 1000, '双侧在场时双侧差值优先于显式 0（口径漂移）');
    assert.equal(resolve!(5000, 1000, 2000), 5000, 'usage 正值优先路径被误改');
    // 融合层同口径：仅 startedAt 的终态 live 卡 durationMs=null（不造 0ms 覆写首尾差回退）。
    const merged = (taskNotification.mergeBackgroundTaskOutcomes as (
      msgs: unknown[], live?: Array<Record<string, unknown>>,
    ) => Record<string, Record<string, unknown>>)([], [
      { taskId: 't1', toolUseId: 'tu-a', taskType: 'local_bash', status: 'completed', startedAt: 1000 },
    ]);
    assert.ok(merged['tu-a'], '融合层缺终态条目（前置失败）');
    assert.equal(merged['tu-a'].durationMs, null, `融合层单侧时间戳未严格 null：${String(merged['tu-a'].durationMs)}（R3-P2-01 必红）`);
  });

  // B1-01 主 Agent 顶层后台任务正常追踪完整生命周期
  await check('B1-01 主 Agent 顶层 local_agent + local_bash 正常追踪：活跃数 2 / 双卡广播 / 快照元数据完整 / result 后驻留', async () => {
    const { sid, q } = await seedTurn('b1-01', [
      { type: 'system', subtype: 'task_started', task_id: 'b1-t-agent', tool_use_id: 'toolu-b1-agent', description: '分析仓库结构', task_type: 'local_agent', subagent_type: 'Explore' },
      { type: 'system', subtype: 'task_started', task_id: 'b1-t-bash', tool_use_id: 'toolu-b1-bash', description: '跑全量测试', task_type: 'local_bash' },
    ], { endGate: true });
    try {
      const residency = sdk.getBackgroundResidencyState(sid);
      assert.equal(residency.activeTaskIds.length, 2, `顶层活跃后台任务数应为 2，实际 ${residency.activeTaskIds.length}`);
      const starts = b1Events.filter((e) => e.sessionId === sid && e.subtype === 'task_started' && e.type === 'system');
      assert.equal(starts.length, 2, `双端应收到 2 条顶层 task_started 广播，实际 ${starts.length}`);
      const snap = sdk.getActiveBackgroundTaskSnapshot(sid);
      assert.ok(snap && snap.length === 2, `主进程活跃快照应含 2 条，实际 ${snap?.length ?? 'null'}`);
      const agentMeta = snap.find((m) => m.taskId === 'b1-t-agent');
      assert.equal(agentMeta?.toolUseId, 'toolu-b1-agent', '顶层 agent 快照缺 toolUseId');
      assert.equal(agentMeta?.taskType, 'local_agent', '顶层 agent 快照缺 taskType');
      assert.equal(agentMeta?.description, '分析仓库结构', '顶层 agent 快照缺 description');
      // result 已到（seedTurn 内 openGate 后已消费）→ 进入 background_waiting。
      assert.equal(sdk.getBackgroundResidencyState(sid).residing, true, '前台回合结束后应进入 background_waiting 驻留');
      assert.equal(sdk.hasActiveBackgroundTasks(sid), true, '驻留期 hasActiveBackgroundTasks 应为 true');
    } finally {
      q.fail(new Error('b1-01 cleanup'));
      await sleep(60);
      sdk.markSessionDeleted(sid);
    }
  });

  // B1-02 子 Agent 内部后台化 Bash 被隔离在顶层之外
  await check('B1-02 子 Agent 内部 Bash（tu_inner）完全隔离：活跃数恒 1 / 零顶层广播 / 零顶层落库 / 零唤醒标志 / 快照不含 / A1 结束后回归空闲', async () => {
    b1PersistedMessages.length = 0;
    const { sid, q } = await seedTurn('b1-02', [
      // 顶层子 Agent A1
      { type: 'system', subtype: 'task_started', task_id: 'b1-a1', tool_use_id: 'toolu-a1', description: '派发 A1', task_type: 'local_agent', subagent_type: 'Explore' },
      // 通道 A：stream_event 带 parent_tool_use_id 的 content_block_start（内部 Bash 的 tool_use id = tu_inner）
      { type: 'stream_event', parent_tool_use_id: 'toolu-a1', event: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'tu_inner', name: 'Bash', input: {} } } },
      // A1 内部 Bash 被后台化 → 关联 tu_inner 的 task_* 事件
      { type: 'system', subtype: 'task_started', task_id: 'b1-inner-task', tool_use_id: 'tu_inner', description: '内部长命令', task_type: 'local_bash' },
      { type: 'system', subtype: 'task_progress', task_id: 'b1-inner-task', tool_use_id: 'tu_inner', description: 'Running step 1' },
      { type: 'system', subtype: 'task_notification', task_id: 'b1-inner-task', tool_use_id: 'tu_inner', status: 'completed', summary: '内部完成' },
    ], { endGate: true });
    try {
      const residency = sdk.getBackgroundResidencyState(sid);
      assert.deepEqual(residency.activeTaskIds, ['b1-a1'], `顶层活跃任务应仅 A1，实际 ${JSON.stringify(residency.activeTaskIds)}`);
      assert.equal(sdk.hasActiveBackgroundTasks(sid), true, 'A1 在册时 hasActiveBackgroundTasks 应为 true');
      // 顶层广播：tu_inner 的建卡/进度/终态一律零出现。
      const innerEvents = b1Events.filter((e) => e.sessionId === sid && e.type === 'system'
        && (e.subtype === 'task_started' || e.subtype === 'task_progress' || e.subtype === 'task_notification')
        && (e.toolUseId === 'tu_inner' || e.taskId === 'b1-inner-task'));
      assert.equal(innerEvents.length, 0, `内部任务泄漏顶层广播 ${innerEvents.length} 条`);
      // 零顶层落库。
      const innerRows = b1PersistedMessages.filter((m) => m.processKind === 'system:task_notification'
        && (String(m.content ?? '').includes('b1-inner-task') || m.toolUseId === 'tu_inner'));
      assert.equal(innerRows.length, 0, `内部任务泄漏顶层终态落库 ${innerRows.length} 条`);
      // 快照顶层表不含 tu_inner。
      const snap = sdk.getActiveBackgroundTaskSnapshot(sid) ?? [];
      assert.ok(!snap.some((m) => m.toolUseId === 'tu_inner' || m.taskId === 'b1-inner-task'), '运行态快照顶层表含内部任务');
      // A1 结束后（发送 A1 终态）→ 主会话回归空闲：活跃集归零，10s 空等窗（受控注入 200ms）
      // 到期后驻留态解除、hasActiveBackgroundTasks 归 false（内部任务零拖尾）。
      sdk.__setBackgroundIdleCloseMsForTest(200);
      q.pushQueued({ type: 'system', subtype: 'task_notification', task_id: 'b1-a1', tool_use_id: 'toolu-a1', status: 'completed', summary: 'A1 完成' });
      await sleep(150);
      assert.equal(sdk.getBackgroundResidencyState(sid).activeTaskIds.length, 0, 'A1 结束后顶层活跃集未归零');
      await sleep(400);
      assert.equal(sdk.getBackgroundResidencyState(sid).residing, false, 'A1 结束后会话未回归空闲（仍驻留）');
      assert.equal(sdk.hasActiveBackgroundTasks(sid), false, 'A1 结束后 hasActiveBackgroundTasks 仍为 true（内部任务误拖驻留）');

      // ── R1-BE-03：用例名「零唤醒标志」对应断言补全（追加，不改动上述既有断言）──
      // C1：会话中「仅有子 Agent 内部任务、无任何顶层任务」，内部任务在 running 期终结后放行
      //     result——内部 task_notification 被隔离，不得置 hasPendingBgNotificationDuringTurn，
      //     result 后零驻留（审查岗探针场景 C 形态）。
      {
        const c1Session = b1SessionRepoStub.createSession('b1-02-c1', 'sonnet', null) as { id: string };
        const c1Q = makeB1Query({
          started: [
            { type: 'stream_event', parent_tool_use_id: 'toolu-b102-p1', event: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'tu_b102_inner', name: 'Bash', input: {} } } },
            { type: 'system', subtype: 'task_started', task_id: 'b102-inner-t', tool_use_id: 'tu_b102_inner', description: '内部命令', task_type: 'local_bash' },
            { type: 'system', subtype: 'task_notification', task_id: 'b102-inner-t', tool_use_id: 'tu_b102_inner', status: 'completed', summary: '内部完成' },
          ],
          holdBeforeResult: true, result: B1_RAW_RESULT_SUCCESS, endGate: true,
        });
        sdk.__setSdkQueryFactoryForTest(async () => c1Q as never);
        sdk.spawnForChat(c1Session.id, b1DummyWin, { userCommandText: 'b1-02-c1 首问' });
        sdk.sendMessage(c1Session.id, 'b1-02-c1 首问');
        sdk.noteTurnStartedAndEmit(c1Session.id);
        try {
          await sleep(200);
          c1Q.openGate();
          await sleep(320);
          const c1 = sdk.getBackgroundResidencyState(c1Session.id);
          assert.equal(c1.residing, false, '零唤醒标志：仅内部任务的会话不应进入驻留');
          assert.equal(c1.activeTaskIds.length, 0, '零唤醒标志：顶层活跃集应为空');
          assert.equal(sdk.hasActiveBackgroundTasks(c1Session.id), false, '零唤醒标志：hasActiveBackgroundTasks 应为 false');
        } finally {
          c1Q.fail(new Error('b1-02-c1 cleanup'));
          await sleep(60);
          sdk.markSessionDeleted(c1Session.id);
        }
      }
    } finally {
      sdk.__setBackgroundIdleCloseMsForTest(null);
      q.fail(new Error('b1-02 cleanup'));
      await sleep(60);
      sdk.markSessionDeleted(sid);
    }
  });

  // B1-03 进度事件独立更新步骤描述不覆盖初始主标题（主进程投影 + 渲染层 store 双侧）
  await check('B1-03 task_started("查询上海天气与穿衣建议") → progress("Running Save wttr.in JSON...") → progress("") → notification(无 description)：主标题恒为初始标题，progressDescription 保留步骤文案', async () => {
    // 主进程投影面（noteTurnEvent 直测，无 SDK 依赖）。
    tpH.reset();
    tpH.noteTurnStarted('b1-03-proj', 1);
    tpH.noteTurnEvent('b1-03-proj', { type: 'system', subtype: 'task_started', taskId: 't1', toolUseId: 'tu1', description: '查询上海天气与穿衣建议', taskType: 'local_agent' });
    tpH.noteTurnEvent('b1-03-proj', { type: 'system', subtype: 'task_progress', taskId: 't1', description: 'Running Save wttr.in JSON...' });
    tpH.noteTurnEvent('b1-03-proj', { type: 'system', subtype: 'task_progress', taskId: 't1', description: '' });
    tpH.noteTurnEvent('b1-03-proj', { type: 'system', subtype: 'task_notification', taskId: 't1', status: 'completed' });
    const projSnap = tpH.getSnapshot('b1-03-proj') as { backgroundTasks: Record<string, Record<string, unknown>> } | null;
    assert.ok(projSnap, '投影快照为 null');
    const projTask = projSnap.backgroundTasks['t1'];
    assert.ok(projTask, '投影未建档 t1');
    assert.equal(projTask.description, '查询上海天气与穿衣建议', `投影主标题被覆盖：${String(projTask.description)}`);
    assert.equal(projTask.progressDescription, 'Running Save wttr.in JSON...', `投影 progressDescription 不符：${String(projTask.progressDescription)}`);
    // 渲染层 store 面（applyProgressEvent 行为直测）。
    const { setActivePinia, createPinia } = require('pinia') as { setActivePinia: (p: unknown) => void; createPinia: () => unknown };
    const storeMod = await import('../src/renderer/stores/session-store');
    const chatMod = await import('../src/renderer/composables/use-chat');
    setActivePinia(createPinia());
    const store = storeMod.useSessionStore();
    const SID = 'b1-03-store';
    chatMod.applyProgressEvent(store, { type: 'system', subtype: 'task_started', taskId: 't1', toolUseId: 'tu1', description: '查询上海天气与穿衣建议', taskType: 'local_agent' } as never, SID);
    chatMod.applyProgressEvent(store, { type: 'system', subtype: 'task_progress', taskId: 't1', description: 'Running Save wttr.in JSON...' } as never, SID);
    chatMod.applyProgressEvent(store, { type: 'system', subtype: 'task_progress', taskId: 't1', description: '' } as never, SID);
    chatMod.applyProgressEvent(store, { type: 'system', subtype: 'task_notification', taskId: 't1', status: 'completed' } as never, SID);
    const card = store.backgroundTasks[SID]?.['t1'];
    assert.ok(card, 'store 未建卡 t1');
    assert.equal(card.description, '查询上海天气与穿衣建议', `store 主标题被覆盖：${String(card.description)}`);
    assert.equal(card.progressDescription, 'Running Save wttr.in JSON...', `store progressDescription 不符：${String(card.progressDescription)}`);
  });

  // B1-04 省略字段的终态通知广播完整回填已登记元数据
  await check('B1-04 省略四字段的 task_notification：实时终态广播完整回填 toolUseId/description/taskType/subagentType', async () => {
    const { sid, q } = await seedTurn('b1-04', [
      { type: 'system', subtype: 'task_started', task_id: 't3', tool_use_id: 'tu_3', description: '分析日志异常', task_type: 'local_agent', subagent_type: 'Explore' },
    ], { endGate: true });
    try {
      const before = b1Events.length;
      q.pushQueued({ type: 'system', subtype: 'task_notification', task_id: 't3', status: 'completed', summary: '完成' });
      await sleep(150);
      const notifs = eventsFor(before, sid).filter((e) => e.type === 'system' && e.subtype === 'task_notification');
      assert.ok(notifs.length >= 1, '未捕获终态通知广播');
      const ev = notifs[0];
      assert.equal(ev.toolUseId, 'tu_3', `广播缺 toolUseId（实际 ${String(ev.toolUseId)}）`);
      assert.equal(ev.description, '分析日志异常', `广播缺 description（实际 ${String(ev.description)}）`);
      assert.equal(ev.taskType, 'local_agent', `广播缺 taskType（实际 ${String(ev.taskType)}）`);
      assert.equal(ev.subagentType, 'Explore', `广播缺 subagentType（实际 ${String(ev.subagentType)}）`);
    } finally {
      q.fail(new Error('b1-04 cleanup'));
      await sleep(60);
      sdk.markSessionDeleted(sid);
    }
  });

  // B1-05 嵌套 L2 子 Agent 内部后台工具同样被顶层隔离
  await check('B1-05 L1→L2 嵌套：L2 内部后台 Bash（tu_l2_bash）零顶层泄漏；L1 结束后驻留计数归零', async () => {
    b1PersistedMessages.length = 0;
    const { sid, q } = await seedTurn('b1-05', [
      { type: 'system', subtype: 'task_started', task_id: 'b1-l1', tool_use_id: 'toolu-l1', description: '派发 L1', task_type: 'local_agent', subagent_type: 'general-purpose' },
      // L1 内部派发 L2（assistant 通道：parentToolUseId = toolu-l1，L2 的 tool_use id = toolu-l2）
      { type: 'assistant', parent_tool_use_id: 'toolu-l1', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu-l2', name: 'Agent', input: {} }] } },
      // L2 内部执行被后台化的 Bash（parentToolUseId = toolu-l2）
      { type: 'stream_event', parent_tool_use_id: 'toolu-l2', event: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'tu_l2_bash', name: 'Bash', input: {} } } },
      { type: 'system', subtype: 'task_started', task_id: 'b1-l2-task', tool_use_id: 'tu_l2_bash', description: 'L2 内部命令', task_type: 'local_bash' },
      { type: 'system', subtype: 'task_notification', task_id: 'b1-l2-task', tool_use_id: 'tu_l2_bash', status: 'completed', summary: 'L2 内部完成' },
    ], { endGate: true });
    try {
      const residency = sdk.getBackgroundResidencyState(sid);
      assert.deepEqual(residency.activeTaskIds, ['b1-l1'], `顶层活跃集被 L2 污染：${JSON.stringify(residency.activeTaskIds)}`);
      const snap = sdk.getActiveBackgroundTaskSnapshot(sid) ?? [];
      assert.ok(!snap.some((m) => m.toolUseId === 'tu_l2_bash' || m.taskId === 'b1-l2-task'), '顶层快照表含 L2 内部任务');
      const innerRows = b1PersistedMessages.filter((m) => m.processKind === 'system:task_notification'
        && (String(m.content ?? '').includes('b1-l2-task') || m.toolUseId === 'tu_l2_bash'));
      assert.equal(innerRows.length, 0, `L2 内部任务泄漏顶层落库 ${innerRows.length} 条`);
      const innerBroadcast = b1Events.filter((e) => e.sessionId === sid && e.type === 'system'
        && (e.subtype === 'task_started' || e.subtype === 'task_notification')
        && (e.toolUseId === 'tu_l2_bash' || e.taskId === 'b1-l2-task'));
      assert.equal(innerBroadcast.length, 0, `L2 内部任务泄漏顶层广播 ${innerBroadcast.length} 条`);
      q.pushQueued({ type: 'system', subtype: 'task_notification', task_id: 'b1-l1', tool_use_id: 'toolu-l1', status: 'completed', summary: 'L1 完成' });
      await sleep(150);
      assert.equal(sdk.getBackgroundResidencyState(sid).activeTaskIds.length, 0, 'L1 结束后驻留计数未归零');
    } finally {
      q.fail(new Error('b1-05 cleanup'));
      await sleep(60);
      sdk.markSessionDeleted(sid);
    }
  });

  // B1-06 缺失初始标题时仅由首个非空事件补填主标题
  await check('B1-06 t_empty(started 空串)/t_undef(started 缺失)：首个非空 progress 补填主标题后锁定，后续 "Step 2/5"/"" 不再覆写', async () => {
    tpH.reset();
    tpH.noteTurnStarted('b1-06', 1);
    tpH.noteTurnEvent('b1-06', { type: 'system', subtype: 'task_started', taskId: 't_empty', description: '' });
    tpH.noteTurnEvent('b1-06', { type: 'system', subtype: 'task_started', taskId: 't_undef' });
    tpH.noteTurnEvent('b1-06', { type: 'system', subtype: 'task_progress', taskId: 't_empty', description: '扫描依赖树' });
    tpH.noteTurnEvent('b1-06', { type: 'system', subtype: 'task_progress', taskId: 't_undef', description: '扫描依赖树' });
    const snap1 = tpH.getSnapshot('b1-06') as { backgroundTasks: Record<string, Record<string, unknown>> } | null;
    assert.equal(snap1?.backgroundTasks['t_empty']?.description, '扫描依赖树', 't_empty 首非空 progress 未补填主标题');
    assert.equal(snap1?.backgroundTasks['t_undef']?.description, '扫描依赖树', 't_undef 首非空 progress 未补填主标题');
    tpH.noteTurnEvent('b1-06', { type: 'system', subtype: 'task_progress', taskId: 't_empty', description: 'Step 2/5' });
    tpH.noteTurnEvent('b1-06', { type: 'system', subtype: 'task_progress', taskId: 't_undef', description: '' });
    const snap2 = tpH.getSnapshot('b1-06') as { backgroundTasks: Record<string, Record<string, unknown>> } | null;
    assert.equal(snap2?.backgroundTasks['t_empty']?.description, '扫描依赖树', 't_empty 补填后二次覆写');
    assert.equal(snap2?.backgroundTasks['t_undef']?.description, '扫描依赖树', 't_undef 补填后被空串覆写');
  });

  // B1-07 全程无描述的终态持久化标题优先取有效摘要
  await check('B1-07 全生命周期无 description、终态 summary="完成 12 个模块索引校验并清理缓存"：落库标题取清洗摘要而非 taskId', async () => {
    const resolveTitle = taskNotification.resolveTaskNotificationTitle as ((o: Record<string, unknown>) => string) | undefined;
    assert.equal(typeof resolveTitle, 'function', '缺导出 resolveTaskNotificationTitle');
    const title = resolveTitle!({ taskId: 't_sum', summary: '完成 12 个模块索引校验并清理缓存' });
    assert.equal(title, '完成 12 个模块索引校验并清理缓存', `标题未取摘要：${title}`);
    assert.notEqual(title, 't_sum', '标题退化为 taskId');
    // 多行/超长摘要：取首个非空行、折叠空白、80 字符截断加 …。
    const longLine = `${'甲'.repeat(120)}`;
    const longTitle = resolveTitle!({ taskId: 't_long', summary: `\n\n  前导空白行  \n${longLine}` });
    assert.equal(longTitle, '前导空白行', '多行摘要未取首个非空行');
    const cutTitle = resolveTitle!({ taskId: 't_cut', summary: longLine });
    assert.equal(cutTitle.length, 81, `80 字符截断 + … 长度不符：${cutTitle.length}`);
    assert.ok(cutTitle.endsWith('…'), '截断未加 …');
    // 落库链端到端：seed 一个无 description 的顶层任务 → 终态 summary → 落库 title 取摘要。
    b1PersistedMessages.length = 0;
    const { sid, q } = await seedTurn('b1-07', [
      { type: 'system', subtype: 'task_started', task_id: 't_sum', tool_use_id: 'tu_sum', task_type: 'local_agent' },
    ], { endGate: true });
    try {
      q.pushQueued({ type: 'system', subtype: 'task_notification', task_id: 't_sum', status: 'completed', summary: '完成 12 个模块索引校验并清理缓存' });
      await sleep(150);
      const row = b1PersistedMessages.find((m) => m.processKind === 'system:task_notification' && String(m.content ?? '').includes('t_sum'));
      assert.ok(row, '终态通知未落库');
      const payload = JSON.parse(String(row!.content)) as Record<string, unknown>;
      assert.equal(payload.title, '完成 12 个模块索引校验并清理缓存', `落库标题未取摘要：${String(payload.title)}`);
    } finally {
      q.fail(new Error('b1-07 cleanup'));
      await sleep(60);
      sdk.markSessionDeleted(sid);
    }
  });

  // B1-08 无描述无有效摘要时终态持久化标题回退任务 ID
  await check('B1-08 无 description 且 summary 空串/缺失：落库标题安全回退 taskId（非空、不抛异常）', async () => {
    const resolveTitle = taskNotification.resolveTaskNotificationTitle as ((o: Record<string, unknown>) => string) | undefined;
    assert.equal(typeof resolveTitle, 'function', '缺导出 resolveTaskNotificationTitle');
    assert.equal(resolveTitle!({ taskId: 't_none', summary: '' }), 't_none', '空摘要未回退 taskId');
    assert.equal(resolveTitle!({ taskId: 't_none' }), 't_none', '缺摘要未回退 taskId');
    assert.equal(resolveTitle!({ taskId: 't_none', summary: '  \n  ' }), 't_none', '纯空白摘要未回退 taskId');
    b1PersistedMessages.length = 0;
    const { sid, q } = await seedTurn('b1-08', [
      { type: 'system', subtype: 'task_started', task_id: 't_none', tool_use_id: 'tu_none', task_type: 'local_agent' },
    ], { endGate: true });
    try {
      q.pushQueued({ type: 'system', subtype: 'task_notification', task_id: 't_none', status: 'completed' });
      await sleep(150);
      const row = b1PersistedMessages.find((m) => m.processKind === 'system:task_notification' && String(m.content ?? '').includes('t_none'));
      assert.ok(row, '终态通知未落库');
      const payload = JSON.parse(String(row!.content)) as Record<string, unknown>;
      assert.equal(payload.title, 't_none', `落库标题未回退 taskId：${String(payload.title)}`);
    } finally {
      q.fail(new Error('b1-08 cleanup'));
      await sleep(60);
      sdk.markSessionDeleted(sid);
    }
  });

  // B1-09 会话异常中止孤儿收口事件携带完整元数据
  await check('B1-09 孤儿收口：广播终态事件完整携带 toolUseId/description/taskType/subagentType，状态 stopped 且移出活跃集合', async () => {
    const { sid, q } = await seedTurn('b1-09', [
      { type: 'system', subtype: 'task_started', task_id: 't4', tool_use_id: 'toolu-t4', description: '整理发布说明', task_type: 'local_agent', subagent_type: 'general-purpose' },
    ], { endGate: true });
    try {
      const before = b1Events.length;
      sdk.killProcess(sid, 'session_cleanup', b1DummyWin);
      await sleep(250);
      const notifs = eventsFor(before, sid).filter((e) => e.type === 'system' && e.subtype === 'task_notification');
      assert.ok(notifs.length >= 1, '未捕获孤儿收口广播');
      const ev = notifs[0];
      assert.equal(ev.toolUseId, 'toolu-t4', `孤儿收口缺 toolUseId：${String(ev.toolUseId)}`);
      assert.equal(ev.description, '整理发布说明', `孤儿收口缺 description：${String(ev.description)}`);
      assert.equal(ev.taskType, 'local_agent', `孤儿收口缺 taskType：${String(ev.taskType)}`);
      assert.equal(ev.subagentType, 'general-purpose', `孤儿收口缺 subagentType：${String(ev.subagentType)}`);
      assert.equal(ev.status, 'stopped', `孤儿收口状态非 stopped：${String(ev.status)}`);
      assert.equal(sdk.getBackgroundResidencyState(sid).activeTaskIds.length, 0, '孤儿收口后活跃集合未清空');
    } finally {
      q.fail(new Error('b1-09 cleanup'));
      await sleep(60);
      sdk.markSessionDeleted(sid);
    }
  });

  // B1-10 无 grep 环境下跨平台护栏拦截禁用开关零值赋值（R3-P2-07：单源共享 helper + 三引号/换行/字符串感知补强）
  await check('B1-10 剥离 grep 的 PATH 下直跑共享护栏检测器（A3-09 同源 lib）：零值样本全判红、合规样本零误报；两卷零本地副本；R4-P1-01 四组必红防退化（插值模板/正则引号/方括号与引号键名/真实 sdk 原文注入）', async () => {
    // ① 护栏实现形态：A3-09 纯 Node 递归扫描 + 两卷均共享导入 lib、零本地副本（副本自证面消除）。
    const a3Src = read('scripts/tdd-a3-bg-subagent-backend-verify.ts');
    const a309Start = a3Src.indexOf("// A3-09 存量隐藏禁用开关为开时仍以新开关为先且绝不赋 '0'");
    assert.ok(a309Start > -1, 'A3 卷缺 A3-09 段');
    const a309Seg = a3Src.slice(a309Start, a309Start + 6000);
    assert.ok(!/execSync\(\s*['"]grep/.test(a309Seg), 'A3-09 仍依赖外部 grep（Windows 假绿面）');
    assert.ok(!a309Seg.includes("'grep -rn"), 'A3-09 仍含 grep 命令字面');
    assert.ok(a309Seg.includes('readdirSync') || a309Seg.includes('readdir('), 'A3-09 未改纯 Node 递归扫描');
    assert.ok(a3Src.includes('lib/bg-disable-zero-guard'), 'A3 卷未导入共享检测器 lib（R3-P2-07 单源化回归）');
    // 防自匹配：needle 拆接，避免本断言自身字面命中源文件。
    const fnNeedle = ['function findDisable', 'ZeroAssignments('].join('');
    assert.ok(!a3Src.includes(fnNeedle), 'A3 卷仍持有本地检测器副本（单源化失效）');
    assert.ok(!read('scripts/tdd-bg-subagent-backend-r2-verify.ts').includes(fnNeedle), 'r2 卷仍持有本地检测器副本（单源化失效）');
    // ② 共享 lib 结构钉（R4-P1-01 + R5-P3-01）：检测器必须用 typescript 的真实 AST 解析
    //    （createSourceFile 调用 + 真 import），.vue 提取走 @vue/compiler-sfc——三条钉全部
    //    对 AST 事实求值（注释不产生节点、字符串取解码值），「仅注释文本」与「旧状态机正文 +
    //    新头注释」两种混拼文本均无法满足。
    //    说明（R5-P3-01 更正）：R4-P1-01 重写并非「废除正则窗」——匹配窗仍在，只是搬进了常量
    //    DISABLE_ZERO_RE_SOURCE（lib:24-34）。其「键名到零值串间距受 {0,80} 约束、不跨
    //    分号/逗号/比较符、= 与 : 双形态、三种引号零值」的契约由下方
    //    assertKeyValueGapContract 按该常量的解码源串 + 间距样本行为判定钉住（不是恢复旧正则
    //    实现的裸文本 includes）。
    const libSrc = read('scripts/lib/bg-disable-zero-guard.ts');
    const libFacts = extractLibFacts(libSrc);
    assert.ok(libFacts.callsCreateSourceFile, '共享检测器未用 typescript AST 解析（createSourceFile 调用缺失，R4-P1-01 必红）');
    assert.ok(libFacts.importsTypescript, '共享检测器未 import typescript 包（R4-P1-01 必红）');
    assert.ok(libFacts.stringLiterals.has('@vue/compiler-sfc'), '共享检测器未用 @vue/compiler-sfc 提取 .vue script 块（R4-P1-01 必红）');
    assert.ok(libFacts.stringLiterals.has('CLAUDE_CODE_DISABLE_BACKGROUND_TASKS'), '共享检测器缺检测键');
    const zeroReSource = libFacts.regexSourceConst('DISABLE_ZERO_RE_SOURCE');
    assert.ok(zeroReSource != null, '共享检测器缺 DISABLE_ZERO_RE_SOURCE 匹配窗常量（R5-P3-01 必红）');
    assertKeyValueGapContract(zeroReSource as string, (s) => findDisableZeroAssignments(s));
    // ③ 检测器行为自检（直跑共享 helper）：9 种违规必命中、10 种合规零误报。
    const positives: Array<[string, string]> = [
      ['env 赋值单引号', "env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = '0'"],
      ['env 赋值双引号', 'env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = "0"'],
      ['对象冒号单引号', "{ CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '0' }"],
      ['对象冒号双引号', '{ CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "0" }'],
      ['反引号模板零值', 'env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = `0`'],
      ['键与等号间换行', "env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS\n  = '0'"],
      ['同行字符串含 // 不误剥', "log('see // trace'); env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = '0'"],
      ['行尾注释不吞赋值', "env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = '0' // 临时禁用"],
      ['空值合并赋值 ??=', "env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS ??= '0'"],
    ];
    for (const [name, sample] of positives) {
      assert.equal(findDisableZeroAssignments(sample).length, 1, `检测器漏检违规样本（${name}）：${sample}`);
    }
    const negatives: Array<[string, string]> = [
      ['零值非 0', "env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = '1'"],
      ['行注释内字样', "// CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = '0' 注释里的说明文字"],
      ['块注释内字样', '/* CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "0" */'],
      ['布尔真值', 'env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = true'],
      ['=== 比较表达式', "if (env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS === '0') stop();"],
      ['!= 比较表达式', "if (env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS != '0') warn();"],
      ['跨语句分号', "env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = '1'; other = '0';"],
      ['对象逗号邻键', "{ CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1', timeout: '0' }"],
      ['长字符串内嵌键值形态', 'const doc = "手册示例：CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = \'0\' 仅为文档";'],
      ['模板串内嵌键值形态', 'const hint = `禁止 CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "0"`;'],
    ];
    for (const [name, sample] of negatives) {
      assert.equal(findDisableZeroAssignments(sample).length, 0, `检测器误报合规样本（${name}）：${sample}`);
    }
    // ③c R5-P2-01 / R5-P2-02 / R5-M-01 三组防退化断言（2026-12-12 round4 修复组 A）：
    // ① R5-P2-01 容器收尾位置注释必须屏蔽（注释收集改全 token 遍历；容器 node.pos 在左花括号前，
    //    旧 getLeadingCommentRanges(node.pos) 对「开括号后无兄弟节点」的注释不进入收集态）。
    const commentOnlyFn = "function __p201() {\n  // env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = '0';\n}\n";
    assert.equal(findDisableZeroAssignments(commentOnlyFn).length, 0, 'R5-P2-01 空函数体内纯注释被误报（容器收尾注释未屏蔽）');
    assert.equal(
      findDisableZeroAssignments("function __p201() {\n  env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = '0';\n}\n").length, 1,
      'R5-P2-01 对应正样本（同位置真赋值）漏检',
    );
    assert.equal(
      findDisableZeroAssignments("try { a(); } catch { /* env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = '0' */ }").length, 0,
      'R5-P2-01 catch 同行块注释未屏蔽',
    );
    // ② R5-P2-02 非 SFC 文本含顶层形态 <script>…</script> 串不得被当 SFC 提取（块外违规仍须命中）；
    //    串内违规（字符串内容）仍 0。compiler-sfc 只对显式 sfc 开关（按扩展名分派）发生。
    assert.equal(
      findDisableZeroAssignments('const html = "<script>a</script>";\nenv.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = \'0\';\nconst html2 = "<script>b</script>";').length, 1,
      'R5-P2-02 含顶层 <script> 串的非 SFC 文本被误当 SFC（块外违规失明）',
    );
    assert.equal(
      findDisableZeroAssignments('const html = "<script>env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = \'0\';</script>";').length, 0,
      'R5-P2-02 串内违规被当代码（误报）',
    );
    const modAny = require('module') as { _load: (req: string, parent: unknown, isMain: boolean) => unknown };
    const prevLoad = modAny._load;
    let sfcLoads = 0;
    modAny._load = function (req: string, parent: unknown, isMain: boolean) {
      if (req === '@vue/compiler-sfc') sfcLoads += 1;
      return prevLoad.call(this, req, parent, isMain);
    };
    try {
      findDisableZeroAssignments('const html = "<script>a</script>";');
      assert.equal(sfcLoads, 0, 'R5-P2-02 非 .vue 文本仍触发 compiler-sfc 加载（内容嗅探残留）');
      findDisableZeroAssignments('<script setup lang="ts">\nconst a = 1;\n</script>\n<template><div/></template>', { sfc: true });
      assert.ok(sfcLoads >= 1, 'R5-P2-02 .vue 提取路径未调用 compiler-sfc');
    } finally {
      modAny._load = prevLoad;
    }
    // 真实 .vue 提取路径回归：显式 sfc 开关下 script 块内注入命中 1、template 内 0。
    const chatInputSrc = read('src/renderer/components/chat/ChatInput.vue');
    const sfcInject = "\nenv.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = '0';\n";
    const scriptClose = chatInputSrc.indexOf('</script>');
    const templateClose = chatInputSrc.lastIndexOf('</template>');
    assert.ok(scriptClose > 0 && templateClose > scriptClose, 'ChatInput.vue 结构夹具失效');
    assert.equal(
      findDisableZeroAssignments(chatInputSrc.slice(0, scriptClose) + sfcInject + chatInputSrc.slice(scriptClose), { sfc: true }).length, 1,
      'R5-P2-02 .vue script 块内注入漏检（SFC 提取路径回归）',
    );
    assert.equal(
      findDisableZeroAssignments(chatInputSrc.slice(0, templateClose) + sfcInject + chatInputSrc.slice(templateClose), { sfc: true }).length, 0,
      'R5-P2-02 .vue template 内注入被当代码（SFC 提取路径回归）',
    );
    // ②b R6-P3-01⑤（2026-12-13 round-003 修复组 H）：`sfc:` 传参结构钉（round-001 §三 P2-02
    //    指令「B1-10 增一条结构钉」）：a3 卷与本卷的全仓扫描调用必须带 `{ sfc: /\.vue$/i.test(…) }`
    //    第二参。按 AST 调用节点判别（注释同形字面不满足）。
    //    偏离申报：指令给出的字面 regex `findDisableZeroAssignments\([^)]*\{ sfc: …` 无法匹配真实
    //    调用（`[^)]*` 不穿 `fs.readFileSync(…)` 的右括号，两卷实测 false），故改为语义等价的 AST 形态。
    assert.ok(hasSfcDispatchCall(a3Src, 'a3-sfc-dispatch'),
      'R6-P3-01⑤ a3 卷全仓扫描调用缺 { sfc: /\\.vue$/i.test(…) } 第二参（SFC 分派回退）');
    assert.ok(hasSfcDispatchCall(read('scripts/tdd-bg-subagent-backend-r2-verify.ts'), 'r2-sfc-dispatch'),
      'R6-P3-01⑤ r2 卷全仓扫描调用缺 { sfc: /\\.vue$/i.test(…) } 第二参（SFC 分派回退）');
    //      负对照：按 AST 位置删去该传参的同源文本必须判 false（钉若恒真则此处转红）。
    assert.ok(
      !hasSfcDispatchCall(stripSfcProperty(a3Src), 'a3-sfc-dispatch-mutant'),
      'R6-P3-01⑤负对照 删除 sfc 传参的 a3 文本仍判 true（结构钉无判别力）',
    );
    // ③ R5-M-01 保留键名字符串收紧为「仅赋值/键值对语境保留」：键名出现在比较等非赋值语境时
    //    字符串内容照常置空——其后的无关 '0' 不再被挂上；方括号键名赋值正样本仍恰命中 1。
    assert.equal(
      findDisableZeroAssignments('if (k === "CLAUDE_CODE_DISABLE_BACKGROUND_TASKS") { v = m["0"]; }').length, 0,
      'R5-M-01 键名比较语境的无关零值串被误报',
    );
    assert.equal(
      findDisableZeroAssignments("if (envKey === 'CLAUDE_CODE_DISABLE_BACKGROUND_TASKS') {\n  const fallback = '0';\n  return fallback;\n}").length, 0,
      'R5-M-01 键名比较后同块无关零值串被误报',
    );
    assert.equal(
      findDisableZeroAssignments("env['CLAUDE_CODE_DISABLE_BACKGROUND_TASKS'] = '0'").length, 1,
      'R5-M-01 方括号键名赋值正样本漏检（保留策略收紧过度）',
    );
    // ③b R4-P1-01 四组必红防退化断言（旧手写状态机在这些形态上漏检，重写后必须全命中）。
    // ① `${...}` 插值模板闭合后紧跟违规赋值：旧实现闭合 } 未回模板态致后续代码被吞空。
    assert.ok(
      findDisableZeroAssignments('const msg = `hi ${who}!`;\nenv.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = \'0\';').length >= 1,
      'R4-P1-01① 插值模板闭合后违规赋值漏检（必红）',
    );
    // ② 正则字面量含引号后紧跟违规赋值：旧实现正则引号失步串吞后续代码。
    assert.ok(
      findDisableZeroAssignments("const re = /'/;\nenv.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = '0';").length >= 1,
      'R4-P1-01② 正则字面量含引号后违规赋值漏检（必红）',
    );
    // ③ 方括号键名 + 单/双引号对象键名赋值：旧实现字符串内容被抹空致键名消失。
    for (const sample of [
      "env['CLAUDE_CODE_DISABLE_BACKGROUND_TASKS'] = '0';",
      'env["CLAUDE_CODE_DISABLE_BACKGROUND_TASKS"] = "0";',
      "const o = { 'CLAUDE_CODE_DISABLE_BACKGROUND_TASKS': '0' };",
      'const o = { "CLAUDE_CODE_DISABLE_BACKGROUND_TASKS": "0" };',
    ]) {
      assert.ok(findDisableZeroAssignments(sample).length >= 1, `R4-P1-01③ 键名形态漏检（必红）：${sample}`);
    }
    // ④ 对真实 sdk-backend.ts 原文注入必命中（末尾 + L1490 附近各一处）：
    //    旧实现 stripSourceComments 后 7132→347 行（95.1% 抹空），注入 0 命中——重写后必命中。
    const sdkSrc = read('src/main/modules/sdk-backend.ts');
    const injectLine = "env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = '0';";
    assert.ok(findDisableZeroAssignments(sdkSrc + '\n' + injectLine).length >= 1,
      'R4-P1-01④ 真实 sdk-backend.ts 原文末尾注入违规赋值漏检（必红）');
    // L1490 锚点注入：定位真实代码行 `if (envKey === 'CLAUDE_CODE...`，在该行**左花括号之后**
    //（即 if 块的块体内首行，紧随的既有语句 continue; 之前）注入一行违规赋值。
    //（首个字面出现是 sdk-backend.ts 的 // 注释行，注入进注释会被正确屏蔽——故必须取代码行锚点。）
    const anchor1490 = sdkSrc.indexOf("if (envKey === 'CLAUDE_CODE_DISABLE_BACKGROUND_TASKS'");
    assert.ok(anchor1490 > -1, '真实 sdk-backend.ts 缺 L1490 代码行锚点（夹具失效）');
    const lineEnd = sdkSrc.indexOf('\n', anchor1490);
    const injectedNear = sdkSrc.slice(0, lineEnd) + '\n' + injectLine + sdkSrc.slice(lineEnd);
    assert.ok(findDisableZeroAssignments(injectedNear).length >= 1,
      'R4-P1-01④ 真实 sdk-backend.ts L1490 附近注入违规赋值漏检（必红）');
    // ④b stripSourceComments 保真度钉（R5-M-03，2026-12-12 收紧）：
    //    旧钉是「剥离后非空行 ≥ 原文非空行 × 0.6」的行数粗比例——2026-12-12 实测原文非空行 7144、
    //    剥离后 5050（70.69%），按此推算再多抹空约 829 行该钉仍为绿，测不出局部失明（审查侧备忘-03）。
    //    关于「×95%」：当前实现下 95% 在算术上不可达——sdk-backend.ts 的注释行占非空行 29.3%，
    //    剥离后合法区域的上限就是 70.7%。故按 ask「先实测现值再定阈值」改为**自校准精确下限**
    //    （不写死常数，随代码/注释增删自动见证同口径基线），它同时满足「再抹 100 行必红」与
    //    「正常波动不红」两条要求（常比例钉做不到：以实测值 70.7% 为阈，余量仅约 49 行，
    //    新增 50 行注释就会误红）：
    //    ① 逐行不变量（主钉）：任何被**整行抹空**的行，其全部非空白字符必须落在注释范围内
    //       （字符级注释掩码；与 lib collectCommentRanges 同口径：文件首 leading + 每对相邻
    //       token 间隙的 trailing/leading）。抹空一条含代码字符的行 → violations > 0 立刻转红；
    //       注释增删只会同步改变掩码与被抹空行集合，不产生误红。实测 2026-12-12：被整行抹空的
    //       2094 行全部为纯注释行，violations = 0。
    //    ② 行数下限（精确自校准）：nonEmptyAfter ≥ nonEmptyBefore − pureCommentLines
    //       （pureCommentLines = 全部非空白字符都在注释范围内的非空行数）。实测 7144 − 2094 = 5050，
    //       与剥离后非空行 5050 恰等（余量 0 行）：再抹 100 行 → 4950 < 5050 转红；注释/代码增删
    //       两侧同步调阈值，正常波动零误红。
    const nonEmptyBefore = sdkSrc.split('\n').filter((l) => l.trim().length > 0).length;
    const stripped = (await import('./lib/bg-disable-zero-guard')).stripSourceComments(sdkSrc);
    const nonEmptyAfter = stripped.split('\n').filter((l) => l.trim().length > 0).length;
    const sdkSf = ts.createSourceFile('sdk-backend-fidelity.ts', sdkSrc, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const commentMask = new Uint8Array(sdkSrc.length);
    const markCommentRange = (list: readonly ts.CommentRange[] | undefined): void => {
      if (!list) return;
      for (const r of list) {
        for (let i = Math.max(0, r.pos); i < Math.min(r.end, sdkSrc.length); i += 1) commentMask[i] = 1;
      }
    };
    markCommentRange(ts.getLeadingCommentRanges(sdkSrc, 0));
    const markTokenGaps = (node: ts.Node): void => {
      for (const child of node.getChildren(sdkSf)) {
        markCommentRange(ts.getTrailingCommentRanges(sdkSrc, child.end));
        markCommentRange(ts.getLeadingCommentRanges(sdkSrc, child.end));
        markTokenGaps(child);
      }
    };
    markTokenGaps(sdkSf);
    const srcLines = sdkSrc.split('\n');
    const strippedLines = stripped.split('\n');
    const blankedNonCommentLines: string[] = [];
    let pureCommentLines = 0;
    let cursor = 0;
    for (let i = 0; i < srcLines.length; i += 1) {
      const line = srcLines[i] as string;
      const outLine = strippedLines[i] ?? '';
      let nonWs = 0;
      let commentCovered = 0;
      for (let k = 0; k < line.length; k += 1) {
        if ((line[k] as string).trim().length === 0) continue;
        nonWs += 1;
        if (commentMask[cursor + k]) commentCovered += 1;
      }
      if (nonWs > 0 && commentCovered === nonWs) pureCommentLines += 1;
      if (line.trim().length > 0 && outLine.trim().length === 0 && commentCovered !== nonWs) {
        if (blankedNonCommentLines.length < 5) blankedNonCommentLines.push(`L${i + 1}: ${line.trim().slice(0, 90)}`);
      }
      cursor += line.length + 1;
    }
    assert.ok(pureCommentLines > 1000, `保真度夹具异常：纯注释行仅 ${pureCommentLines}（注释掩码失效）`);
    assert.deepEqual(blankedNonCommentLines, [],
      `stripSourceComments 抹空了含代码字符的行（R5-M-03 必红）：${blankedNonCommentLines.join(' | ')}`);
    assert.ok(nonEmptyAfter >= nonEmptyBefore - pureCommentLines,
      `stripSourceComments 抹空超出纯注释行数（R5-M-03 必红）：${nonEmptyBefore} → ${nonEmptyAfter}（下限 ${nonEmptyBefore - pureCommentLines}，纯注释行 ${pureCommentLines}）`);

    // ④ 剥离 grep 的 PATH 环境下直跑共享扫描（纯 Node 递归）不因缺 grep 报错/跳过。
    const originalPath = process.env.PATH;
    const emptyBin = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-link-b1r2-nopath-'));
    try {
      process.env.PATH = emptyBin;
      const walk = (dir: string, acc: string[]): string[] => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) walk(full, acc);
          else if (/\.(ts|tsx|vue|js|mjs)$/.test(entry.name)) acc.push(full);
        }
        return acc;
      };
      const files = walk(path.join(repoRoot, 'src'), []);
      assert.ok(files.length > 100, `递归扫描面异常（${files.length} 文件）`);
      const hits: string[] = [];
      for (const f of files) {
        const found = findDisableZeroAssignments(fs.readFileSync(f, 'utf8'), { sfc: /\.vue$/i.test(f) });
        for (const h of found) hits.push(`${path.relative(repoRoot, f)}: ${h}`);
      }
      assert.deepEqual(hits, [], `src/ 出现禁用键赋 '0'：${hits.slice(0, 3).join(' | ')}`);
    } finally {
      process.env.PATH = originalPath;
      fs.rmSync(emptyBin, { recursive: true, force: true });
    }
  });

  // R6-P3-01（2026-12-13 round-003 修复组 H）：round-001 §三 P2-01/P2-02 修复指令点名、FIX-A 首轮
  // 未落位的四个断言形态，逐条立为独立用例（B1-10 内嵌则为同一 check 计数，无法在卷指标上见证）。
  // 四条样本读数已在现版扫描器上逐一实测（报告 §2.2），此处为防退化钉。

  // R6-P3-01① 真实文件注释钉：真实 sdk-backend.ts 原文末尾追加「容器内仅一行行注释违规字样」的空
  // 函数，注释不应产生任何命中（round-001 指令「再加真实文件钉」原文形态；样本名 __p201b 与既有区分）。
  // 附对照：同位置真赋值必须命中 1——否则夹具失效（例如 read() 落空）会让本钉恒绿。
  await check('R6-P3-01① 真实 sdk-backend.ts 末尾追加 __p201b 纯注释函数零命中（对照同位置真赋值恰 1）', () => {
    const sdkSrcForCommentPin = read('src/main/modules/sdk-backend.ts');
    assert.ok(sdkSrcForCommentPin.length > 100000, `真实 sdk-backend.ts 夹具异常（${sdkSrcForCommentPin.length} 字符）`);
    const sdkSrcCommentPin = sdkSrcForCommentPin + "\nfunction __p201b() {\n  // env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = '0';\n}\n";
    assert.equal(
      findDisableZeroAssignments(sdkSrcCommentPin).length, 0,
      'R6-P3-01① 真实 sdk-backend.ts 末尾追加纯注释函数被误报（真实文件注释钉失守）',
    );
    assert.equal(
      findDisableZeroAssignments(sdkSrcForCommentPin + "\nfunction __p201b2() {\n  env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = '0';\n}\n").length, 1,
      'R6-P3-01①对照 真实 sdk-backend.ts 同位置真赋值漏检（夹具失效）',
    );
  });

  // R6-P3-01② 块末尾独占行注释负样本（round-001 §三 P2-01 q 形态变体）：块内有语句、注释独占块尾
  // 行且为行注释（非块注释），断言 0。
  await check('R6-P3-01② 块末尾独占行注释负样本（有语句块的尾行 // 注释）零误报', () => {
    assert.equal(
      findDisableZeroAssignments("function __p201q() {\n  a();\n  /* 块内语句收尾说明 */\n  // env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = '0'\n}\n").length, 0,
      'R6-P3-01② 块末尾独占行注释被误报（容器收尾行注释未屏蔽）',
    );
  });

  // R6-P3-01③ 参数表末注释负样本（round-001 §三 P2-01 u 形态）：注释位于最后一个参数之后、
  // 右括号之前，断言 0。
  await check('R6-P3-01③ 参数表末注释负样本（末参后、右括号前的块注释）零误报', () => {
    assert.equal(
      findDisableZeroAssignments("function __p201u(a: number\n  /* env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = '0' */\n) {}\n").length, 0,
      'R6-P3-01③ 参数表末注释被误报（参数表间隙注释未屏蔽）',
    );
  });

  // R6-P3-01④ 块外双零值违规样本（round-001 §三 P2-02 指令点名原文）：两处真违规夹一个顶层
  // <script> 串——非 SFC 文本下块外两处均须命中，且 /g 扫描须推进到第二处（实测恰 2）。
  await check('R6-P3-01④ 块外双零值违规样本（两处 env 赋值夹顶层 <script> 串）恰命中 2', () => {
    const dual = "env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = '0';\nconst html = \"<script>a</script>\";\nenv.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = '0';";
    const hits = findDisableZeroAssignments(dual);
    assert.equal(
      hits.length, 2,
      `R6-P3-01④ 块外双零值违规计数失配（应为 2，实为 ${hits.length}：两处均须命中且多命中扫描须推进）`,
    );
  });

  // B1-11 跨轮续跑后台任务仅收进度事件不重置首轮启动时刻
  await check('B1-11 跨轮续跑：T0=10000 启动 t1 → T1=45000 新回合投影 → T2=50000 仅 task_progress：startedAtServer 保持 10000 且四元数据完整', async () => {
    withFakeNow(10000, (advance) => {
      tpH.reset();
      // 第 1 轮：启动 t1（完整元数据）。sdk-backend 的 task_started 边沿同时写投影与活跃镜像
      //（noteActiveBackgroundTask 为该模块公开 API，B1 跨轮继承的权威数据源）。
      tpH.noteTurnStarted('b1-11', 1);
      tpH.noteTurnEvent('b1-11', { type: 'system', subtype: 'task_started', taskId: 't1', toolUseId: 'tu-11', description: '跨轮长任务', taskType: 'local_agent', subagentType: 'Explore' });
      tpH.noteActiveBackgroundTask('b1-11', 't1', { toolUseId: 'tu-11', description: '跨轮长任务', taskType: 'local_agent', subagentType: 'Explore' });
      const firstSnap = tpH.getSnapshot('b1-11') as { backgroundTasks: Record<string, Record<string, unknown>> } | null;
      assert.equal(firstSnap?.backgroundTasks['t1']?.startedAtServer, 10000, '第 1 轮 startedAtServer 非 T0');
      tpH.noteTurnEnded('b1-11', 1, 'success');
      advance(35000); // T1 = 45000
      // 第 2 轮：新回合投影（t1 不重发 task_started）。
      tpH.noteTurnStarted('b1-11', 2);
      advance(5000); // T2 = 50000
      tpH.noteTurnEvent('b1-11', { type: 'system', subtype: 'task_progress', taskId: 't1', description: '仍在跑' });
      const snap = tpH.getSnapshot('b1-11') as { backgroundTasks: Record<string, Record<string, unknown>> } | null;
      const t1 = snap?.backgroundTasks['t1'];
      assert.ok(t1, '第 2 轮投影未合并 t1');
      assert.equal(t1!.startedAtServer, 10000, `startedAtServer 被进度事件重置为 ${String(t1!.startedAtServer)}`);
      assert.equal(t1!.taskType, 'local_agent', '跨轮后 taskType 丢失');
      assert.equal(t1!.description, '跨轮长任务', '跨轮后 description 丢失');
      assert.equal(t1!.toolUseId, 'tu-11', '跨轮后 toolUseId 丢失');
      assert.equal(t1!.subagentType, 'Explore', '跨轮后 subagentType 丢失');
      tpH.reset();
    });
  });

  // B1-12 驻留期内后台任务到达终态后快照同步收敛
  await check('B1-12 驻留期内 task_notification(completed)：快照同步呈现 completed + 终态元数据（不残留 running）', async () => {
    const { sid, q } = await seedTurn('b1-12', [
      { type: 'system', subtype: 'task_started', task_id: 't1', tool_use_id: 'tu-12', description: '驻留期任务', task_type: 'local_bash' },
    ], { endGate: true });
    try {
      assert.equal(sdk.getBackgroundResidencyState(sid).residing, true, '未进入驻留态（前置失败）');
      const before = tpH.getSnapshot(sid) as { backgroundTasks: Record<string, Record<string, unknown>> } | null;
      assert.equal(before?.backgroundTasks['t1']?.status, undefined, '驻留期 t1 误标终态（前置失败）');
      q.pushQueued({ type: 'system', subtype: 'task_notification', task_id: 't1', tool_use_id: 'tu-12', status: 'completed', usage: { duration_ms: 3200, tool_uses: 2, total_tokens: 100 }, summary: '驻留期完成' });
      await sleep(180);
      const snap = tpH.getSnapshot(sid) as { backgroundTasks: Record<string, Record<string, unknown>> } | null;
      const t1 = snap?.backgroundTasks['t1'];
      assert.ok(t1, '驻留期快照缺 t1');
      assert.equal(t1!.status, 'completed', `驻留期快照状态未收敛：${String(t1!.status)}`);
      assert.equal(t1!.summary, '驻留期完成', '驻留期快照缺 summary');
      assert.equal(t1!.finishedAt != null, true, '驻留期快照缺 finishedAt');
    } finally {
      q.fail(new Error('b1-12 cleanup'));
      await sleep(60);
      sdk.markSessionDeleted(sid);
    }
  });

  // B1-13 60s 保留窗内后台任务到达终态后快照同步收敛
  await check('B1-13 60s 保留窗内（结束 20s）到达 task_notification(stopped)：快照呈现 stopped + 终态元数据，不残留 running', async () => {
    withFakeNow(200000, (advance) => {
      tpH.reset();
      // 前台回合：启动 t1 → 终态（回合结束进入 60s 保留窗）。
      tpH.noteTurnStarted('b1-13', 1);
      tpH.noteTurnEvent('b1-13', { type: 'system', subtype: 'task_started', taskId: 't1', toolUseId: 'tu-13', description: '保留窗任务', taskType: 'local_agent', subagentType: 'Explore' });
      tpH.noteTurnEnded('b1-13', 1, 'success');
      advance(20000); // 结束 20s（仍在 60s 保留窗内）
      const inWindow = tpH.getSnapshot('b1-13') as { backgroundTasks: Record<string, Record<string, unknown>>; endedAt: number | null } | null;
      assert.ok(inWindow && inWindow.endedAt != null, '保留窗内快照缺失（前置失败）');
      assert.equal(inWindow!.backgroundTasks['t1']?.status, undefined, '保留窗内 t1 误标终态（前置失败）');
      // 保留窗内到达终态通知。
      tpH.noteTurnEvent('b1-13', { type: 'system', subtype: 'task_notification', taskId: 't1', status: 'stopped', summary: '用户停止', usage: { duration_ms: 18000 } });
      const snap = tpH.getSnapshot('b1-13') as { backgroundTasks: Record<string, Record<string, unknown>> } | null;
      const t1 = snap?.backgroundTasks['t1'];
      assert.ok(t1, '保留窗内快照缺 t1');
      assert.equal(t1!.status, 'stopped', `保留窗内快照状态未收敛：${String(t1!.status)}`);
      assert.equal(t1!.description, '保留窗任务', '保留窗终态丢失 description');
      assert.equal(t1!.taskType, 'local_agent', '保留窗终态丢失 taskType');
      assert.equal(t1!.finishedAt != null, true, '保留窗终态缺 finishedAt');
    });
    // b1-13b（R3-P1-01 + R3-P2-07 重写）：经 noteTurnStarted 启动过的真实会话，投影 p 被
    // 60s retentionTimers 真实回收后，迟到的 task_notification 仍凭 sessionsWithTurnProjection
    // 记录 keepAlive=true——驻留收口后 15s 查询快照完整含终态 6 字段，再过 60s TTL 严格归 null。
    // 全程零 clearSession（旧版错误地在终态前整清会话，把「投影回收 ≠ 会话消失」测成了死分支）。
    withFakeTimers(300000, (advance) => {
      tpH.reset();
      tpH.noteTurnStarted('b1-13b', 1);
      tpH.noteTurnEnded('b1-13b', 1, 'success');
      // 推进 65s：retentionTimers 到期回调真实执行 → projections.delete(p)（sessionsWithTurnProjection
      // 保留——R3-P1-01 的不变量：回收投影绝不清理该集合）。
      advance(65000);
      // R3-P3-02（round-004）：显式确认 advance(65000) 后 p 已被回收——此时无活跃任务、
      // 无驻留、无终态，getSnapshot 必须严格为 null（若 p 残留则快照非空，必红）。
      assert.equal(tpH.getSnapshot('b1-13b'), null, 'b1-13b advance(65000) 后 p 未回收（快照非 null，R3-P3-02 必红）');
      tpH.noteTurnEvent('b1-13b', {
        type: 'system', subtype: 'task_notification', taskId: 't1', status: 'completed',
        description: '保留窗任务', summary: '后台完成汇总', usage: { durationMs: 42000, toolUses: 2 },
        outputFile: ' /tmp/b1-13b-out.txt ',
      });
      // 驻留收口（三空键 → 注册表条目直接回收，等价真实 background_waiting 解除后的记账形态）。
      tpH.noteBackgroundResidency('b1-13b', { residing: false, activeTaskIds: [], backgroundableToolUseIds: [] });
      // 再推进 15s（终态后 15s，仍在 60s 终态短保留窗内）：快照非空且 6 字段完整。
      advance(15000);
      const snap = tpH.getSnapshot('b1-13b') as {
        backgroundTasks: Record<string, Record<string, unknown>>;
      } | null;
      assert.ok(snap, '投影回收 + 驻留收口后 15s 快照为 null（keepAlive 短保留窗断裂，R3-P1-01 必红）');
      const t1 = snap!.backgroundTasks['t1'];
      assert.ok(t1, 'keepAlive 快照缺 t1 终态条目');
      assert.equal(t1.status, 'completed', `终态 status 丢失：${String(t1.status)}`);
      assert.equal(t1.description, '保留窗任务', '终态 description 丢失');
      assert.equal(typeof t1.finishedAt, 'number', '终态 finishedAt 丢失');
      assert.equal((t1.usage as Record<string, unknown> | undefined)?.durationMs, 42000, '终态 usage.durationMs 丢失');
      assert.equal(t1.summary, '后台完成汇总', '终态 summary 丢失');
      assert.equal(t1.outputFile, '/tmp/b1-13b-out.txt', '终态 outputFile 丢失或未 trim 归一化');
      assert.notEqual(t1.status, 'running', '终态条目复活为运行中');
      // 继续推进越过 60s TTL（finishedAt 起 76s）：终态短保留窗裁剪 → 快照严格归 null。
      advance(61000);
      assert.equal(tpH.getSnapshot('b1-13b'), null, '超过 60s TTL 后快照未收口为 null（终态永驻必红）');
      tpH.reset();
    });
    // 独立断言：clearSession 是会话删除语义（整清）——与「投影 60s 自然回收」严格区分。
    withFakeTimers(500000, (advance) => {
      tpH.reset();
      tpH.noteTurnStarted('b1-13c', 1);
      tpH.noteTurnEvent('b1-13c', { type: 'system', subtype: 'task_notification', taskId: 'tc', status: 'completed', summary: 'clearSession 对照' });
      tpH.noteTurnEnded('b1-13c', 1, 'success');
      advance(10); // 终态条目已入 60s 保留窗（未到期）
      assert.ok(tpH.getSnapshot('b1-13c'), '前置失败：clearSession 前快照应非空');
      tpH.clearSession('b1-13c');
      assert.equal(tpH.getSnapshot('b1-13c'), null, 'clearSession 后快照未严格归 null（会话删除整清语义回归）');
      tpH.reset();
    });

    // R3-P3-02（round-004）；R5-P2-03（2026-12-12 round4 修复组 B）重写为「咬合」形态：
    // 原版只在终态后以**同代际** getSnapshot 读值，读到的是投影活条目——而
    // mergeRecentTerminalBackgroundTasks（turn-projection.ts:326-329）对已带 status 的活条目
    // 直接 continue，终态短保留记录根本不进快照，断言「终态不覆盖初始标题」恒真（审查侧双变异
    // 实证：倒置 terminalTitle 优先级 / 删 progressDescription 透传，两变异下本卷仍 37/0）。
    // 现在分三段：
    //   A. 同代际活条目断言（保留原版：started 锁标题、progress 写好、终态 status 收敛）；
    //   B. 咬合段：noteTurnEnded + 换代际 noteTurnStarted(gen2) 使 p 清空，快照改由
    //      noteTurnEvent 构造的**终态短保留记录**重建——这才是 terminalTitle 优先级
    //      （turn-projection.ts:618-619）与 progressDescription 透传（:626）的真正读点；
    //   C. liveMeta 锁定语义 + 短保留窗 TTL：同 taskId 终态后再新 task_started 重开必须取新标题、
    //      且不被旧终态记录反向覆盖（merge 的 running 保护）；仅终态任务在 finishedAt+60s 后
    //      从快照消失（pruneRecentTerminalBackgroundTasks 未导出 → 经快照时间窗行为间接断言）。
    // 变异验证见修复报告：倒置 :618-619 优先级链、删 :626 progressDescription 透传，两变异下
    // B1-13 均转红。
    withFakeTimers(300000, (advance) => {
      tpH.reset();
      tpH.noteTurnStarted('b1-13p', 1);
      // started 锁定初始主标题（liveMeta.description）。
      tpH.noteTurnEvent('b1-13p', {
        type: 'system', subtype: 'task_started', taskId: 'p-task', toolUseId: 'tu-p',
        description: '初始主标题', taskType: 'local_agent', subagentType: 'Explore',
      });
      // progress 写入 progressDescription（不覆盖主标题）。
      tpH.noteTurnEvent('b1-13p', {
        type: 'system', subtype: 'task_progress', taskId: 'p-task', description: '临时步骤文案 2/3',
      });
      // 同会话「仅终态」对照任务（无 started 活条目，只产生终态短保留记录）——C 段的 TTL 锚点。
      tpH.noteTurnEvent('b1-13p', {
        type: 'system', subtype: 'task_notification', taskId: 'p-ttl', status: 'completed',
        description: '仅终态任务', summary: '终态直落',
      });
      const before = tpH.getSnapshot('b1-13p') as {
        backgroundTasks: Record<string, Record<string, unknown>>;
      } | null;
      assert.equal(before?.backgroundTasks['p-task']?.description, '初始主标题', '前置失败：started 未锁定主标题');
      assert.equal(before?.backgroundTasks['p-task']?.progressDescription, '临时步骤文案 2/3', '前置失败：progressDescription 未落');
      // 终态通知携带不同非空 description（迟到步骤文案）——不得覆盖初始主标题。
      tpH.noteTurnEvent('b1-13p', {
        type: 'system', subtype: 'task_notification', taskId: 'p-task', status: 'completed',
        description: '终态迟到步骤文案（不应为主标题）', summary: '完成汇总',
      });
      // ── A. 同代际活条目（活值在本分支胜出，见 merge 的 status 非空 continue）──
      const after = tpH.getSnapshot('b1-13p') as {
        backgroundTasks: Record<string, Record<string, unknown>>;
      } | null;
      const t = after?.backgroundTasks['p-task'];
      assert.ok(t, 'R3-P3-02 终态通知后快照缺 p-task');
      assert.equal(t!.description, '初始主标题', 'R3-P3-02 终态不同非空 description 倒置覆盖了 liveMeta 初始标题（必红）');
      assert.notEqual(t!.description, '终态迟到步骤文案（不应为主标题）', 'R3-P3-02 主标题被终态文案污染（必红）');
      assert.equal(t!.progressDescription, '临时步骤文案 2/3', 'R3-P3-02 终态通知丢失 progressDescription（必红）');
      assert.equal(t!.status, 'completed', 'R3-P3-02 终态 status 未收敛（必红）');
      // ── B. 咬合段：换代际 → 快照由终态短保留记录重建（terminalTitle / progressDescription 读点）──
      tpH.noteTurnEnded('b1-13p', 1, 'success');
      tpH.noteTurnStarted('b1-13p', 2);
      const rebuilt = tpH.getSnapshot('b1-13p') as {
        backgroundTasks: Record<string, Record<string, unknown>>;
      } | null;
      const rt = rebuilt?.backgroundTasks['p-task'];
      assert.ok(rt, 'R5-P2-03 换代际后快照缺 p-task 终态短保留记录（task_notification 未落桶）');
      assert.equal(rt!.description, '初始主标题',
        'R5-P2-03 终态短保留记录主标题被 event.description 倒置覆盖（terminalTitle 优先级反转必红）');
      assert.notEqual(rt!.description, '终态迟到步骤文案（不应为主标题）',
        'R5-P2-03 终态短保留记录主标题被终态文案污染（必红）');
      assert.equal(rt!.progressDescription, '临时步骤文案 2/3',
        'R5-P2-03 终态短保留记录丢失 progressDescription（透传删除必红）');
      assert.equal(rt!.status, 'completed', 'R5-P2-03 终态短保留记录 status 未收敛（必红）');
      const ttlRt = rebuilt?.backgroundTasks['p-ttl'];
      assert.ok(ttlRt, 'R5-P2-03 短保留窗内仅终态任务未进快照（TTL 窗内可见性失守）');
      assert.equal(ttlRt!.description, '仅终态任务', 'R5-P2-03 仅终态任务 description 未落');
      // ── C1. liveMeta 锁定语义：终态后同 taskId 重开（无 status 活条目）取新标题 ──
      tpH.noteTurnEvent('b1-13p', {
        type: 'system', subtype: 'task_started', taskId: 'p-task', toolUseId: 'tu-p2',
        description: '重开后的新标题', taskType: 'local_agent',
      });
      const reopened = tpH.getSnapshot('b1-13p') as {
        backgroundTasks: Record<string, Record<string, unknown>>;
      } | null;
      const re = reopened?.backgroundTasks['p-task'];
      assert.ok(re, 'R5-P2-03 重开后快照缺 p-task');
      assert.equal(re!.description, '重开后的新标题',
        'R5-P2-03 重开活条目未取新 liveMeta 标题（liveMeta 锁定语义失守，必红）');
      assert.equal(re!.status, undefined,
        'R5-P2-03 重开活条目被旧终态短保留记录覆盖为终态（merge 的 running 保护失守）');
      assert.equal(re!.progressDescription, undefined,
        'R5-P2-03 重开的新活条目继承了旧条目 progressDescription（跨条目串写）');
      // ── C2. 终态短保留窗 TTL（pruneRecentTerminalBackgroundTasks 的间接断言）──
      advance(61000); // 越过仅终态任务 finishedAt+60s
      const afterTtl = tpH.getSnapshot('b1-13p') as {
        backgroundTasks: Record<string, Record<string, unknown>>;
      } | null;
      assert.ok(afterTtl, 'R5-P2-03 TTL 推进后快照意外归 null（重开活条目应仍在投影）');
      assert.equal(afterTtl!.backgroundTasks['p-ttl'], undefined,
        'R5-P2-03 终态短保留窗未按 60s TTL 裁剪（仅终态任务仍驻留快照）');
      assert.equal(afterTtl!.backgroundTasks['p-task']?.description, '重开后的新标题',
        'R5-P2-03 TTL 推进后重开活条目丢失或被旧终态记录改写');
      tpH.reset();
    });
  });

  // B1-14 会话删除清空内部工具归属记录不污染新会话
  await check('B1-14 S1 登记 tu_reuse 为内部归属 → 删除 S1 → S2 顶层同 ID tu_reuse 正常进入活跃集合与广播', async () => {
    // S1：登记 tu_reuse 为子 Agent 内部工具，并收到关联 task_started（应被隔离）。
    const s1 = await seedTurn('b1-14-s1', [
      { type: 'system', subtype: 'task_started', task_id: 's1-l1', tool_use_id: 'toolu-s1-l1', description: 'S1 L1', task_type: 'local_agent' },
      { type: 'stream_event', parent_tool_use_id: 'toolu-s1-l1', event: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'tu_reuse', name: 'Bash', input: {} } } },
      { type: 'system', subtype: 'task_started', task_id: 's1-inner', tool_use_id: 'tu_reuse', description: 'S1 内部任务', task_type: 'local_bash' },
    ], { endGate: true });
    assert.deepEqual(sdk.getBackgroundResidencyState(s1.sid).activeTaskIds, ['s1-l1'], 'S1 内部任务未被隔离（前置失败）');
    // 删除 S1。
    s1.q.fail(new Error('b1-14 s1 cleanup'));
    await sleep(80);
    sdk.markSessionDeleted(s1.sid);
    // S2：主 Agent 顶层发起同 ID tu_reuse 的后台任务。
    const { sid: s2, q: q2 } = await seedTurn('b1-14-s2', [
      { type: 'system', subtype: 'task_started', task_id: 's2-top', tool_use_id: 'tu_reuse', description: 'S2 顶层任务', task_type: 'local_bash' },
    ], { endGate: true });
    try {
      const residency = sdk.getBackgroundResidencyState(s2);
      assert.deepEqual(residency.activeTaskIds, ['s2-top'], `S2 顶层 tu_reuse 被 S1 遗留记录误判隔离：${JSON.stringify(residency.activeTaskIds)}`);
      const starts = b1Events.filter((e) => e.sessionId === s2 && e.type === 'system' && e.subtype === 'task_started');
      assert.ok(starts.some((e) => e.toolUseId === 'tu_reuse'), 'S2 顶层 tu_reuse 建卡广播缺失');
    } finally {
      q2.fail(new Error('b1-14 s2 cleanup'));
      await sleep(60);
      sdk.markSessionDeleted(s2);
    }
  });

  // B1-15（R1-BE-01）：嵌套 L2 local_agent 首次终态后再发一条省略 tool_use_id 的重复终态——
  // 终态元信息已被首次消费，重复终态两来源同时失配曾泄漏顶层分支广播。修复后隔离门凭
  // 已终结记录仍命中，重复终态直接丢弃：零顶层广播 / 零二次侧通道 / 零二次落库。
  await check('B1-15 L2 嵌套任务重复终态（省略 tool_use_id）不泄漏顶层：顶层 task_notification 事件数不增 / 侧通道恒 1 / 落库恒 1', async () => {
    b1PersistedMessages.length = 0;
    const { sid, q } = await seedTurn('b1-15', [
      { type: 'system', subtype: 'task_started', task_id: 'b115-l1', tool_use_id: 'toolu-b115-l1', description: '派发 L1', task_type: 'local_agent', subagent_type: 'general-purpose' },
      // L1 内部派发 L2（assistant 通道：parentToolUseId=toolu-b115-l1，L2 tool_use id=toolu-b115-l2）。
      { type: 'assistant', parent_tool_use_id: 'toolu-b115-l1', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu-b115-l2', name: 'Agent', input: {} }] } },
      { type: 'system', subtype: 'task_started', task_id: 'b115-l2', tool_use_id: 'toolu-b115-l2', description: 'L2 嵌套子 Agent', task_type: 'local_agent', subagent_type: 'Explore' },
    ], { endGate: false }); // 常驻队列生成器：重复终态须能被消费（endGate 会在队列 drained 后 break）
    try {
      // 首次终态（省略 tool_use_id，靠 meta 解析）：走非顶层侧通道，落库一行带 parentAgentId。
      q.pushQueued({ type: 'system', subtype: 'task_notification', task_id: 'b115-l2', status: 'completed', summary: 'first' });
      await sleep(180);
      const topBefore = b1Events.filter((e) => e.sessionId === sid && e.type === 'system' && e.subtype === 'task_notification').length;
      const sideBefore = b1Events.filter((e) => e.sessionId === sid && e.type === 'subagent_child_task_outcome').length;
      const rowsBefore = b1PersistedMessages.filter((m) => m.processKind === 'system:task_notification').length;
      assert.equal(topBefore, 0, `首次终态后顶层 task_notification 广播应恒 0，实际 ${topBefore}`);
      assert.equal(sideBefore, 1, `首次终态侧通道应恰 1，实际 ${sideBefore}`);
      assert.equal(rowsBefore, 1, `首次终态落库应恰 1，实际 ${rowsBefore}`);

      // 重复终态（省略 tool_use_id）——R1-BE-01 泄漏点。
      q.pushQueued({ type: 'system', subtype: 'task_notification', task_id: 'b115-l2', status: 'completed', summary: 'dup（省略 tool_use_id）' });
      await sleep(180);
      const topAfter = b1Events.filter((e) => e.sessionId === sid && e.type === 'system' && e.subtype === 'task_notification').length;
      const sideAfter = b1Events.filter((e) => e.sessionId === sid && e.type === 'subagent_child_task_outcome').length;
      const rowsAfter = b1PersistedMessages.filter((m) => m.processKind === 'system:task_notification').length;
      assert.equal(topAfter, topBefore, `重复终态泄漏顶层广播：task_notification ${topBefore} → ${topAfter}`);
      assert.equal(sideAfter, 1, `重复终态二次发侧通道：subagent_child_task_outcome ${sideBefore} → ${sideAfter}`);
      assert.equal(rowsAfter, 1, `重复终态二次落库：task_notification 行 ${rowsBefore} → ${rowsAfter}`);
    } finally {
      q.fail(new Error('b1-15 cleanup'));
      await sleep(60);
      sdk.markSessionDeleted(sid);
    }
  });

  // B1-16（R1-BE-02）：task_progress 临时步骤文案不得覆盖 L2 侧通道初始主标题。
  // 三事件序列 task_started("L2 嵌套子 Agent") → task_progress("L2 running step") →
  // task_notification(无 description)：侧通道事件与持久化行 title 均为初始标题。
  await check('B1-16 L2 侧通道标题保真：task_progress 临时步骤文案不覆盖初始主标题，侧通道事件与持久化行 title 一致', async () => {
    b1PersistedMessages.length = 0;
    const { sid, q } = await seedTurn('b1-16', [
      { type: 'system', subtype: 'task_started', task_id: 'b116-l1', tool_use_id: 'toolu-b116-l1', description: '派发 L1', task_type: 'local_agent', subagent_type: 'general-purpose' },
      { type: 'assistant', parent_tool_use_id: 'toolu-b116-l1', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu-b116-l2', name: 'Agent', input: {} }] } },
      { type: 'system', subtype: 'task_started', task_id: 'b116-l2', tool_use_id: 'toolu-b116-l2', description: 'L2 嵌套子 Agent', task_type: 'local_agent', subagent_type: 'Explore' },
      { type: 'system', subtype: 'task_progress', task_id: 'b116-l2', tool_use_id: 'toolu-b116-l2', description: 'L2 running step' },
    ], { endGate: true });
    try {
      q.pushQueued({ type: 'system', subtype: 'task_notification', task_id: 'b116-l2', status: 'completed', summary: 'L2 完成' });
      await sleep(180);
      const side = b1Events.filter((e) => e.sessionId === sid && e.type === 'subagent_child_task_outcome');
      assert.equal(side.length, 1, `L2 终态侧通道应恰 1，实际 ${side.length}`);
      assert.equal(side[0].title, 'L2 嵌套子 Agent', `侧通道 title 被 task_progress 覆盖：${String(side[0].title)}`);
      const row = b1PersistedMessages.find((m) => m.processKind === 'system:task_notification' && m.parentAgentId != null && String(m.parentAgentId).trim() !== '');
      assert.ok(row, `未找到带 parentAgentId 的 L2 终态落库行：${JSON.stringify(b1PersistedMessages.filter((m) => m.processKind === 'system:task_notification').map((m) => ({ parentAgentId: m.parentAgentId, title: m.title })))}`);
      assert.equal(row!.title, 'L2 嵌套子 Agent', `落库行 title 被 task_progress 覆盖：${String(row!.title)}`);
    } finally {
      q.fail(new Error('b1-16 cleanup'));
      await sleep(60);
      sdk.markSessionDeleted(sid);
    }
  });

  // R3-P2-06②（round-003 F4 补测）：主会话中止/进程崩溃进入 settleOrphanedBackgroundTasks 时，
  // 在途 L2 子 Agent 必须经非顶层侧通道补发 stopped 终态并带 parentAgentId 落库——否则实时与
  // 冷加载两形态 L1 过程组永卡「后台运行中」。同时零顶层污染：L2 不出现在任何顶层广播/顶层落库。
  await check('R3-P2-06② 主会话中止收口在途 L2：侧通道恰 1 条 stopped（parentAgentId/toolUseId/会话已中止/durationMs null）+ 带 parentAgentId 落库 + 零顶层泄漏', async () => {
    b1PersistedMessages.length = 0;
    const evSnap = b1Events.length;
    const { sid, q } = await seedTurn('b1-17o', [
      { type: 'system', subtype: 'task_started', task_id: 'b117-l1', tool_use_id: 'toolu-b117-l1', description: '派发 L1', task_type: 'local_agent', subagent_type: 'general-purpose' },
      { type: 'assistant', parent_tool_use_id: 'toolu-b117-l1', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu-b117-l2', name: 'Agent', input: {} }] } },
      { type: 'system', subtype: 'task_started', task_id: 'b117-l2', tool_use_id: 'toolu-b117-l2', description: 'L2 嵌套子 Agent', task_type: 'local_agent', subagent_type: 'Explore' },
    ], { endGate: false });
    try {
      await sleep(120);
      assert.equal(sdk.getBackgroundResidencyState(sid).activeTaskIds.length, 1, '前置失败：顶层活跃集应仅 L1');
      // 主会话中止 → runQuery finally → settleOrphanedBackgroundTasks（L2 尚无终态 = 在途）。
      q.fail(new Error('b1-17o abort'));
      await sleep(400);
      const evs = b1Events.slice(evSnap).filter((e) => e.sessionId === sid);
      // ① 非顶层侧通道：恰 1 条 stopped，字段完整。
      const side = evs.filter((e) => e.type === 'subagent_child_task_outcome');
      assert.equal(side.length, 1, `在途 L2 收口侧通道应恰 1，实际 ${side.length}`);
      assert.equal(side[0].taskId, 'b117-l2', `侧通道 taskId 漂移：${String(side[0].taskId)}`);
      assert.equal(side[0].status, 'stopped', `侧通道 status 非 stopped：${String(side[0].status)}`);
      assert.equal(side[0].parentAgentId, 'toolu-b117-l1', '侧通道缺 parentAgentId（L1 过程组无法归位必红）');
      assert.equal(side[0].toolUseId, 'toolu-b117-l2', '侧通道缺 toolUseId');
      assert.equal(side[0].summary, '会话已中止', `侧通道 summary 非「会话已中止」：${String(side[0].summary)}`);
      assert.equal(side[0].title, 'L2 嵌套子 Agent', `侧通道 title 退化：${String(side[0].title)}`);
      assert.equal(side[0].durationMs, null, `侧通道 durationMs 应为 null：${String(side[0].durationMs)}`);
      // ② 带 parentAgentId 的持久化行：恰 1 条（L2 自身），payload 完整。
      const rows = b1PersistedMessages.filter((m) => m.processKind === 'system:task_notification');
      const l2Rows = rows.filter((m) => m.parentAgentId === 'toolu-b117-l1');
      assert.equal(l2Rows.length, 1, `L2 带 parentAgentId 落库应恰 1，实际 ${l2Rows.length}（全部：${JSON.stringify(rows.map((m) => ({ pa: m.parentAgentId, c: String(m.content).slice(0, 80) })))}）`);
      const payload = JSON.parse(String(l2Rows[0].content)) as Record<string, unknown>;
      assert.equal(payload.version, 1, 'L2 落库 payload 缺 version');
      assert.equal(payload.taskId, 'b117-l2', 'L2 落库 taskId 漂移');
      assert.equal(payload.status, 'stopped', `L2 落库 status 非 stopped：${String(payload.status)}`);
      assert.equal(payload.summary, '会话已中止', 'L2 落库 summary 非「会话已中止」');
      assert.equal(payload.durationMs, null, 'L2 落库 durationMs 应为 null');
      // ③ 零顶层污染：顶层 task_notification 广播只允许 L1 的孤儿合成，绝不出现 L2。
      const topNotifs = evs.filter((e) => e.type === 'system' && e.subtype === 'task_notification');
      assert.ok(topNotifs.length >= 1, '前置失败：顶层 L1 孤儿合成通知应存在');
      assert.ok(topNotifs.every((e) => e.taskId === 'b117-l1'), `L2 泄漏顶层广播：${JSON.stringify(topNotifs.map((e) => e.taskId))}`);
      assert.ok(rows.every((m) => m.parentAgentId != null || (JSON.parse(String(m.content)) as Record<string, unknown>).taskId !== 'b117-l2'), 'L2 以顶层形态落库（parentAgentId 缺失）');
      // ④ 收口后：顶层活跃集清空、快照无 L2 残留。
      assert.equal(sdk.getBackgroundResidencyState(sid).activeTaskIds.length, 0, '中止收口后顶层活跃集未清空');
      const snap = sdk.getActiveBackgroundTaskSnapshot(sid) ?? [];
      assert.ok(!snap.some((m) => m.taskId === 'b117-l2'), '中止收口后运行态快照仍含 L2');
    } finally {
      await sleep(80);
      sdk.markSessionDeleted(sid);
    }
  });

  // R3-P3-03（round-003 F4 补测）：终态去重闸前置于 task_started/task_progress 分支——乱序迟到的
  // 进度事件绝不把已终结任务插回 subagentChildTaskMeta（旧顺序会复活元信息，L1 过程组重新卡
  // 「后台运行中」）；重复终态经前置闸直接丢弃；skipTranscript === true（内务/镜像回放类）静默丢弃。
  await check('R3-P3-03 重复终态先拦截：终态后迟到 task_progress + 重复终态零副作用（侧通道/落库/顶层广播恒 1/1/0）；skipTranscript 通知静默丢弃', async () => {
    b1PersistedMessages.length = 0;
    const evSnap = b1Events.length;
    const { sid, q } = await seedTurn('b1-18r', [
      { type: 'system', subtype: 'task_started', task_id: 'b118-l1', tool_use_id: 'toolu-b118-l1', description: '派发 L1', task_type: 'local_agent', subagent_type: 'general-purpose' },
      { type: 'assistant', parent_tool_use_id: 'toolu-b118-l1', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu-b118-l2', name: 'Agent', input: {} }] } },
      { type: 'system', subtype: 'task_started', task_id: 'b118-l2', tool_use_id: 'toolu-b118-l2', description: 'L2 嵌套子 Agent', task_type: 'local_agent', subagent_type: 'Explore' },
    ], { endGate: false });
    try {
      // 首次终态。
      q.pushQueued({ type: 'system', subtype: 'task_notification', task_id: 'b118-l2', status: 'completed', summary: 'first' });
      await sleep(200);
      const count = (): { side: number; rows: number; top: number } => {
        const evs = b1Events.slice(evSnap).filter((e) => e.sessionId === sid);
        return {
          side: evs.filter((e) => e.type === 'subagent_child_task_outcome').length,
          rows: b1PersistedMessages.filter((m) => m.processKind === 'system:task_notification' && m.parentAgentId === 'toolu-b118-l1').length,
          top: evs.filter((e) => e.type === 'system' && e.subtype === 'task_notification').length,
        };
      };
      const base = count();
      assert.deepEqual(base, { side: 1, rows: 1, top: 0 }, `首次终态基线失真：${JSON.stringify(base)}`);
      // 乱序迟到进度 + 重复终态：终态闸前置 → 两者全部零副作用（旧实现进度会把 meta 复活）。
      q.pushQueued({ type: 'system', subtype: 'task_progress', task_id: 'b118-l2', tool_use_id: 'toolu-b118-l2', description: '迟到的进度步骤' });
      await sleep(160);
      q.pushQueued({ type: 'system', subtype: 'task_notification', task_id: 'b118-l2', status: 'completed', summary: 'dup' });
      await sleep(200);
      const after = count();
      assert.deepEqual(after, { side: 1, rows: 1, top: 0 }, `终态后迟到进度/重复终态产生副作用：${JSON.stringify(base)} → ${JSON.stringify(after)}（R3-P3-03 必红）`);
    } finally {
      q.fail(new Error('b1-18r cleanup'));
      await sleep(80);
      sdk.markSessionDeleted(sid);
    }
  });

  await check('R3-P3-03b skipTranscript === true 的 L2 终态通知静默丢弃：零侧通道 / 零落库 / 零顶层广播（内务镜像回放不得落库）', async () => {
    b1PersistedMessages.length = 0;
    const evSnap = b1Events.length;
    const { sid, q } = await seedTurn('b1-18s', [
      { type: 'system', subtype: 'task_started', task_id: 'b118s-l1', tool_use_id: 'toolu-b118s-l1', description: '派发 L1', task_type: 'local_agent', subagent_type: 'general-purpose' },
      { type: 'assistant', parent_tool_use_id: 'toolu-b118s-l1', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu-b118s-l2', name: 'Agent', input: {} }] } },
      { type: 'system', subtype: 'task_started', task_id: 'b118s-l2', tool_use_id: 'toolu-b118s-l2', description: 'L2 嵌套子 Agent', task_type: 'local_agent', subagent_type: 'Explore' },
    ], { endGate: false });
    try {
      await sleep(120);
      // skipTranscript 内务通知：完整元数据在位（taskType local_agent + toolUseId + parentAgentId），
      // 若 skipTranscript 丢弃分支缺失，该事件将走侧通道+落库（突变必红）。原始 SDK 字段为
      // snake_case skip_transcript（convertTaskEvent 映射到 CliTaskEvent.skipTranscript）。
      q.pushQueued({ type: 'system', subtype: 'task_notification', task_id: 'b118s-l2', status: 'completed', summary: '内务回放', skip_transcript: true });
      await sleep(200);
      const evs = b1Events.slice(evSnap).filter((e) => e.sessionId === sid);
      assert.equal(evs.filter((e) => e.type === 'subagent_child_task_outcome').length, 0, 'skipTranscript 通知泄漏侧通道（R3-P3-03 必红）');
      assert.equal(b1PersistedMessages.filter((m) => m.processKind === 'system:task_notification').length, 0, 'skipTranscript 通知落库（内务不得落库必红）');
      assert.equal(evs.filter((e) => e.type === 'system' && e.subtype === 'task_notification').length, 0, 'skipTranscript 通知泄漏顶层广播');
    } finally {
      q.fail(new Error('b1-18s cleanup'));
      await sleep(80);
      sdk.markSessionDeleted(sid);
    }
  });

  // R4-P3-01（round-004）：skipTranscript === true 的 L2 task_started 一律静默拦截，
  // 绝不写入 subagentChildTaskMeta；主会话中止进入 settleOrphanedBackgroundTasks 时不得
  // 误推 stopped 侧通道、不得落库。旧实现只在 task_notification 判断 skipTranscript，
  // task_started(skip_transcript:true) 会建档，中止收口误报侧通道并落库（必红）。
  await check('R4-P3-01 skipTranscript L2 在 task_started 阶段即拦截：主会话中止零侧通道 / 零落库（内务任务不得被误收口）', async () => {
    b1PersistedMessages.length = 0;
    const evSnap = b1Events.length;
    const { sid, q } = await seedTurn('b1-18t', [
      { type: 'system', subtype: 'task_started', task_id: 'b118t-l1', tool_use_id: 'toolu-b118t-l1', description: '派发 L1', task_type: 'local_agent', subagent_type: 'general-purpose' },
      { type: 'assistant', parent_tool_use_id: 'toolu-b118t-l1', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu-b118t-l2', name: 'Agent', input: {} }] } },
      // 内务 L2 子 Agent 的 task_started 带 skip_transcript:true —— 必须在子任务门内即被拦截。
      { type: 'system', subtype: 'task_started', task_id: 'b118t-l2', tool_use_id: 'toolu-b118t-l2', description: '内务 L2 子 Agent', task_type: 'local_agent', subagent_type: 'Explore', skip_transcript: true },
    ], { endGate: false });
    try {
      await sleep(120);
      // 前置：非内务 L1 应照常活跃；内务 L2 不构成活跃后台任务。
      assert.equal(sdk.getBackgroundResidencyState(sid).activeTaskIds.length, 1, '前置失败：顶层活跃集应仅 L1');
      // 主会话中止 → runQuery finally → settleOrphanedBackgroundTasks。
      q.fail(new Error('b1-18t abort'));
      await sleep(400);
      const evs = b1Events.slice(evSnap).filter((e) => e.sessionId === sid);
      // 内务 L2 不得被孤儿收口误推侧通道（无 subagent_child_task_outcome）。
      const side = evs.filter((e) => e.type === 'subagent_child_task_outcome');
      assert.equal(side.length, 0, `内务 L2 中止收口误推侧通道（R4-P3-01 必红）：${JSON.stringify(side.map((e) => e.taskId))}`);
      assert.ok(!side.some((e) => e.taskId === 'b118t-l2'), '内务 L2 泄漏 stopped 侧通道');
      // 内务 L2 不得落库（零 system:task_notification 行指向它）。
      const l2Rows = b1PersistedMessages.filter((m) => m.processKind === 'system:task_notification'
        && String(m.content ?? '').includes('b118t-l2'));
      assert.equal(l2Rows.length, 0, `内务 L2 中止收口误落库（R4-P3-01 必红）：${JSON.stringify(l2Rows.map((m) => String(m.content).slice(0, 80)))}`);
    } finally {
      await sleep(80);
      sdk.markSessionDeleted(sid);
    }
  });

  // R5-M-02（2026-12-12 round4 修复组 B）：skipTranscript 前置门「先 add 再 delete」的 **add 半边**
  // 此前没有任何用例钉住——审查侧内存突变 M6（删除 sdk-backend.ts:2833 的
  // subagentChildTerminalTaskIds.add(taskId)）后 R4-P3-01 与本卷其余用例仍全绿。该 add 是
  // 「后续缺 toolUseId 的同 taskId 事件仍被顶层隔离门识别」的唯一凭证（:2830-2832 注释即此语义）：
  // 本用例先直读 handleSubagentChildTaskEvent 产物状态（entry.subagentChildTerminalTaskIds 必含、
  // subagentChildTaskMeta 必不含），再补发一条**省略 tool_use_id 与 skip_transcript** 的同 taskId
  // task_notification，断言它仍被隔离门拦截（零顶层广播 / 零落库 / 零侧通道）——M6 下该通知会
  // 直接落进顶层分支（三条判据全假），三类泄漏同时转红。
  await check('R5-M-02 skipTranscript 早退门先 add 后 delete：terminalTaskIds 含 taskId / meta 不含；后续缺 tool_use_id 的同 taskId 终态仍被隔离门拦截（零顶层广播/零落库/零侧通道）', async () => {
    b1PersistedMessages.length = 0;
    const evSnap = b1Events.length;
    const { sid, q } = await seedTurn('b1-18m', [
      { type: 'system', subtype: 'task_started', task_id: 'b118m-l1', tool_use_id: 'toolu-b118m-l1', description: '派发 L1', task_type: 'local_agent', subagent_type: 'general-purpose' },
      // 登记 toolu-b118m-l2 为 L1 内部工具（顶层隔离门的第一判据）。
      { type: 'assistant', parent_tool_use_id: 'toolu-b118m-l1', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu-b118m-l2', name: 'Agent', input: {} }] } },
      // 内务 L2 的 task_started（skip_transcript:true）→ handleSubagentChildTaskEvent 早退分支。
      { type: 'system', subtype: 'task_started', task_id: 'b118m-l2', tool_use_id: 'toolu-b118m-l2', description: '内务 L2 子 Agent', task_type: 'local_agent', subagent_type: 'Explore', skip_transcript: true },
    ], { endGate: false });
    try {
      await sleep(160);
      // ① 直读早退分支产物状态：add 半边必须已登记、meta 半边必须已删。
      //    getResidingBackgroundEntry 为既有导出（仅 background_waiting 形态返回 live entry；
      //    L1 活跃使回合 result 后转驻留，正是该形态）。entry 内部字段经结构化 cast 读取。
      const entry = sdk.getResidingBackgroundEntry(sid) as unknown as {
        subagentChildTerminalTaskIds: Set<string>;
        subagentChildTaskMeta: Map<string, unknown>;
      } | null;
      assert.ok(entry, '前置失败：未取得驻留态 live entry（L1 活跃应使回合转 background_waiting）');
      assert.equal(entry!.subagentChildTerminalTaskIds.has('b118m-l2'), true,
        'R5-M-02 skipTranscript 早退分支未先 add terminalTaskIds（后续同 taskId 免 toolUseId 事件将泄漏顶层，必红）');
      assert.equal(entry!.subagentChildTaskMeta.has('b118m-l2'), false,
        'R5-M-02 skipTranscript 早退分支未删除 subagentChildTaskMeta（内务任务被建档，必红）');
      // ② 后续同 taskId 终态（省略 tool_use_id 与 skip_transcript）：凭已终结集仍被隔离门拦截。
      q.pushQueued({ type: 'system', subtype: 'task_notification', task_id: 'b118m-l2', status: 'completed', summary: '内务回放迟到终态' });
      await sleep(220);
      const evs = b1Events.slice(evSnap).filter((e) => e.sessionId === sid);
      const lateTop = evs.filter((e) => e.type === 'system' && e.subtype === 'task_notification' && e.taskId === 'b118m-l2');
      assert.equal(lateTop.length, 0, `R5-M-02 缺 tool_use_id 的同 taskId 终态泄漏顶层广播（隔离门 add 半边失守，必红）：${JSON.stringify(lateTop.map((e) => e.taskId))}`);
      const lateRows = b1PersistedMessages.filter((m) => m.processKind === 'system:task_notification' && String(m.content ?? '').includes('b118m-l2'));
      assert.equal(lateRows.length, 0, `R5-M-02 缺 tool_use_id 的同 taskId 终态泄漏落库（必红）：${JSON.stringify(lateRows.map((m) => String(m.content).slice(0, 80)))}`);
      assert.equal(evs.filter((e) => e.type === 'subagent_child_task_outcome' && e.taskId === 'b118m-l2').length, 0,
        'R5-M-02 同 taskId 迟到终态泄漏侧通道（必红）');
      // ③ 主会话中止收口：内务 L2 不得被孤儿收口误推侧通道（R4-P3-01 同面复核）。
      q.fail(new Error('b1-18m abort'));
      await sleep(400);
      const evsAfter = b1Events.slice(evSnap).filter((e) => e.sessionId === sid);
      assert.equal(evsAfter.filter((e) => e.type === 'subagent_child_task_outcome' && e.taskId === 'b118m-l2').length, 0,
        'R5-M-02 中止收口误推内务 L2 侧通道（必红）');
      assert.equal(b1PersistedMessages.filter((m) => m.processKind === 'system:task_notification' && String(m.content ?? '').includes('b118m-l2')).length, 0,
        'R5-M-02 中止收口误落库内务 L2（必红）');
    } finally {
      await sleep(80);
      sdk.markSessionDeleted(sid);
    }
  });

  // ══════════════════════════════════════════════════════════════════════════
  // B2 · 队列延迟挂账可靠收口与历史边界解析修复（IR2-P2-02 / IR2-P3-01 / IR2-P3-02 / IR2-M-01）
  // 用例正本 = 02-test-cases.md §B2（B2-01~B2-11；B2-09 落 tdd-a2 卷）。
  // ══════════════════════════════════════════════════════════════════════════
  console.log('\n=== B2 · 队列延迟挂账收口与合成帧/分叉映射边界 ===');

  // B2 队列用例需要总开关开启（runTaskNow / armAfterTurn 均受 queueEnabled 闸）；B2 收口后恢复。
  saveConfig({ queueEnabled: true, subagentAlwaysBackground: true });

  // B2-01 全部后台任务正常结束后延迟挂账队列任务按期结算（正常路径）
  await check('B2-01 Q1 延迟挂账（后台 1 个运行中）→ 后台全部正常结束：Q1 恰一次 success/completed、占坑释放、队列按规则推进 Q2', async () => {
    b2QueueEvents.length = 0;
    const s = await seedResidentQueueTask('b2-01');
    const q2Task = b1TaskRepoStub.createTask(s.sid, 'B2-01 待发任务 Q2') as { id: string };
    try {
      const before = b2QueueState(s.sid, s.task.id);
      assert.equal(before.settled.length, 0, `Q1 result 已提前结算（应挂账）：${JSON.stringify(before.settled)}`);
      assert.equal(before.currentTaskId, s.task.id, 'Q1 未占坑（前置失败）');
      assert.equal(sdk.hasActiveBackgroundTasks(s.sid), true, 'Q1 后台任务未活跃（夹具失效）');
      // 后台全部结束 → 10s 空等窗（受控注入 150ms）到期 armAfterBackgroundIdle → 结算挂账 + arm。
      sdk.__setBackgroundIdleCloseMsForTest(150);
      s.q.pushQueued({ type: 'system', subtype: 'task_notification', task_id: 'b2-01-bg', tool_use_id: s.toolUseId, status: 'completed', summary: '后台完成' });
      await sleep(500);
      const after = b2QueueState(s.sid, s.task.id);
      assert.equal(after.settled.filter((x) => x.taskId === s.task.id).length, 1, `Q1 结算次数 ≠ 1：${JSON.stringify(after.settled)}`);
      assert.equal(after.settled.find((x) => x.taskId === s.task.id)?.outcome, 'success', `Q1 未结算 success：${JSON.stringify(after.settled)}`);
      assert.equal(after.taskStatus, 'completed', `Q1 任务行非 completed：${after.taskStatus}`);
      assert.deepEqual(after.historyOutcomes, ['success'], `Q1 历史未定终态：${JSON.stringify(after.historyOutcomes)}`);
      assert.equal(after.currentTaskId, null, 'Q1 结算后未释放占坑');
      assert.ok(after.status !== 'running', `队列未离开 running：${after.status}`);
      // 既有规则推进 Q2：queueEnabled + 有 pending → 进入倒计时。
      assert.equal(after.status, 'countdown', `有 pending Q2 时队列应进入 countdown，实际 ${after.status}`);
      assert.equal(b1TaskStore.get(q2Task.id)?.status, 'pending', 'Q2 被提前改写状态');
    } finally {
      sdk.__setBackgroundIdleCloseMsForTest(null);
      s.q.fail(new Error('b2-01 cleanup'));
      await sleep(80);
      sdk.markSessionDeleted(s.sid);
      queueEngine.cleanupQueue(s.sid);
    }
  });

  // R3-P2-04（round-003 F4 补测）：唤醒期遭 watchdog / upstream_fatal 强杀（emitExit(null)，
  // userInterrupted=false）必须判异常退出 → recoverOrphanedQueueAfterExit → haltQueue('failed')
  // 熔断；绝不允许在卡死/401 致命故障后自动出队下一排队任务 Q2。Q1 的 success 挂账按原值结算。
  await check('R3-P2-04 唤醒期 watchdog/upstream_fatal 强杀（code=null）→ queue_halted(failed) 熔断、Q2 不自动派发、Q1 挂账保留 success', async () => {
    for (const reason of ['watchdog', 'upstream_fatal'] as const) {
      b2QueueEvents.length = 0;
      const s = await seedResidentQueueTask(`b2-p204-${reason}`);
      const q2Task = b1TaskRepoStub.createTask(s.sid, `R3-P2-04 待发 ${reason}`) as { id: string };
      try {
        const before = b2QueueState(s.sid, s.task.id);
        assert.equal(before.settled.length, 0, `${reason}：Q1 提前结算（应挂账，前置失败）`);
        assert.equal(before.currentTaskId, s.task.id, `${reason}：Q1 未占坑（前置失败）`);
        // 唤醒续跑：驻留空等期收到新流事件 → 新回合（knownOutcome 复位 undefined、queueTaskId
        // 摘除，ownedQueueTaskIds 保留 Q1 挂账——R3-P2-04 场景第 1 步的真实形态）。
        s.q.pushQueued({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: '唤醒续跑' }] } });
        await sleep(260);
        // 唤醒期强杀：fake query 的 interrupt() 以流抛错收尾（优雅窗内流断的真实形态）
        // → runQuery catch → interruptedQueries 分支 → emitExit(null)。
        const origInterrupt = s.q.interrupt.bind(s.q);
        (s.q as unknown as { interrupt: () => Promise<void> }).interrupt = async () => {
          s.q.fail(new Error(`${reason} graceful-window stream aborted`));
          await origInterrupt();
        };
        sdk.killProcess(s.sid, reason, b1DummyWin);
        await sleep(600);
        const after = b2QueueState(s.sid, s.task.id);
        // Q1 挂账按原 success 结算恰一次，绝不因强杀改判 interrupted/failed。
        assert.equal(after.settled.filter((x) => x.taskId === s.task.id).length, 1, `${reason}：Q1 结算次数 ≠ 1：${JSON.stringify(after.settled)}`);
        assert.equal(after.settled.find((x) => x.taskId === s.task.id)?.outcome, 'success', `${reason}：Q1 挂账 success 被强杀覆写：${JSON.stringify(after.settled)}`);
        assert.equal(after.taskStatus, 'completed', `${reason}：Q1 任务行非 completed：${after.taskStatus}`);
        // 熔断：queue_halted(failed) 恰一次 + 队列 standby(halt_failed)。
        const halted = b2QueueEvents.filter((e) => e.type === 'queue_halted'
          && ((e.data as Record<string, unknown> | undefined)?.reason === 'failed'));
        assert.equal(halted.length, 1, `${reason}：queue_halted(failed) 事件数 ≠ 1：${JSON.stringify(b2QueueEvents.map((e) => e.type))}（R3-P2-04 必红）`);
        const overview = queueEngine.getQueueOverview(s.sid);
        assert.equal(overview.state.status, 'standby', `${reason}：队列态非 standby：${overview.state.status}`);
        assert.equal(overview.state.standbyReason, 'halt_failed', `${reason}：standbyReason 非 halt_failed：${String(overview.state.standbyReason)}`);
        // Q2 绝不自动派发：未被出队执行（haltQueue 会整批置 paused，pending/paused 均属未派发）。
        const q2Status = b1TaskStore.get(q2Task.id)?.status ?? '<missing>';
        assert.ok(q2Status === 'pending' || q2Status === 'paused', `${reason}：Q2 被自动派发/执行（状态 ${q2Status}，R3-P2-04 必红）`);
        assert.equal(overview.executed.filter((h) => h.taskId === q2Task.id).length, 0, `${reason}：Q2 出现在 executed 历史（自动派发必红）`);
        assert.equal(overview.state.currentTaskId, null, `${reason}：前台槽未释放：${String(overview.state.currentTaskId)}`);
      } finally {
        s.q.fail(new Error(`b2-p204-${reason} cleanup`));
        await sleep(80);
        sdk.markSessionDeleted(s.sid);
        queueEngine.cleanupQueue(s.sid);
      }
    }
  });

  // B2-02~B2-05：合成通知帧判定（行为面经 resolveEditForkAnchor：合成帧被跳过 → 锚定在真实
  // 用户消息之前的 assistant；非合成 → 该行被当成真实用户消息 → 锚定在其之后的 assistant）。
  const b2ResolveAnchor = sdk.resolveEditForkAnchor;
  const mkUserRow = (uuid: string, text: string): Record<string, unknown> => ({
    type: 'user', uuid, message: { content: [{ type: 'text', text }] },
  });
  // 固定会话链：u1 / a1 / u2(真实) / a2 / 待测通知帧（末条 user）。
  const seedFrameChain = (cli: string, frameText: string): void => {
    b2FakeSdkSessions.set(cli, [
      { type: 'user', uuid: 'f-u1' },
      { type: 'assistant', uuid: 'f-a1' },
      { type: 'user', uuid: 'f-u2', message: { content: [{ type: 'text', text: '真实用户消息' }] } },
      { type: 'assistant', uuid: 'f-a2' },
      mkUserRow('f-notify', frameText) as { type: string; uuid: string },
    ]);
  };

  // B2-02 单个合法合成任务通知帧被准确判定为合成帧（正常路径 / 防收窄过严）
  await check('B2-02 单块合法 <task-notification> + 白名单尾文：判定合成帧（锚点跳过至 f-a1）', async () => {
    assert.equal(typeof b2ResolveAnchor, 'function', '缺导出 resolveEditForkAnchor');
    const cli = 'b2-02-cli';
    seedFrameChain(cli, '<task-notification><task-id>x</task-id><status>completed</status><summary>后台分析完成</summary></task-notification> The cloud review produced the following findings:\n问题 A');
    try {
      const res = await b2ResolveAnchor!(cli, null, null, undefined);
      assert.ok(res, '兜底定位失败');
      assert.equal(res!.upToMessageId, 'f-a1', `单块合成帧未被识别（锚点应 f-a1，实得 ${res!.upToMessageId}）`);
      assert.equal(res!.assistantUuid, 'f-a1', `assistantUuid 漂移 ${res!.assistantUuid}`);
    } finally {
      b2FakeSdkSessions.delete(cli);
    }
  });

  // B2-03 双通知块夹带用户真实正文不被跨块贪婪吞并（边界值 / IR2-P3-01 核心）
  await check('B2-03 双 <task-notification> 块中间夹带用户正文：判定非合成帧（锚点落在 f-a2，绝不跨块吞并）', async () => {
    assert.equal(typeof b2ResolveAnchor, 'function', '缺导出 resolveEditForkAnchor');
    const cli = 'b2-03-cli';
    seedFrameChain(
      cli,
      '<task-notification><summary>完成一</summary></task-notification> 请对比上述两份报告 <task-notification><summary>完成二</summary></task-notification>',
    );
    try {
      const res = await b2ResolveAnchor!(cli, null, null, undefined);
      assert.ok(res, '兜底定位失败');
      assert.equal(res!.upToMessageId, 'f-a2', `双块夹带正文被误判为合成帧（跨块贪婪吞并）：锚点应 f-a2，实得 ${res!.upToMessageId}`);
      assert.equal(res!.assistantUuid, 'f-a2', `assistantUuid 漂移 ${res!.assistantUuid}`);
    } finally {
      b2FakeSdkSessions.delete(cli);
    }
  });

  // B2-04 通知块头部含 Stop hook feedback + 自定义尾文判定为合成帧（边界值 / 保 LN-BE-02）
  await check('B2-04 单块 <task-notification> 头部 <summary>Stop hook feedback</summary> + 自定义再唤醒尾文：判定合成帧（锚点跳过至 f-a1）', async () => {
    assert.equal(typeof b2ResolveAnchor, 'function', '缺导出 resolveEditForkAnchor');
    const cli = 'b2-04-cli';
    seedFrameChain(cli, '<task-notification><task-id>x</task-id><status>completed</status><summary>Stop hook feedback</summary></task-notification> Hook 自定义再唤醒：请继续处理剩余任务');
    try {
      const res = await b2ResolveAnchor!(cli, null, null, undefined);
      assert.ok(res, '兜底定位失败');
      assert.equal(res!.upToMessageId, 'f-a1', `Stop-hook 头部合成帧未被识别（锚点应 f-a1，实得 ${res!.upToMessageId}）`);
    } finally {
      b2FakeSdkSessions.delete(cli);
    }
  });

  // B2-05 非 Stop-hook 通知的块外尾文或结果正文巧含 Stop hook 字样不误判为合成帧（边界值）
  await check('B2-05 普通通知（summary=编译完成）+ 非白名单尾文/块内 <result> 巧含 Stop hook feedback：判定非合成帧（锚点 f-a2）', async () => {
    assert.equal(typeof b2ResolveAnchor, 'function', '缺导出 resolveEditForkAnchor');
    const bars: string[] = [
      // ① 尾文（块外）巧含 Stop hook feedback 字面，且非白名单。
      '<task-notification><task-id>x</task-id><status>completed</status><summary>编译完成</summary></task-notification> 请解释这段 <summary>Stop hook feedback</summary> 是什么意思',
      // ② 块内 <result> 正文巧含 Stop hook feedback 字面，尾文非白名单。
      '<task-notification><task-id>x</task-id><status>completed</status><summary>编译完成</summary><result>日志：<summary>Stop hook feedback</summary></result></task-notification> 后面这段是普通说明文字',
    ];
    for (const [i, frame] of bars.entries()) {
      const cli = `b2-05-cli-${i}`;
      seedFrameChain(cli, frame);
      try {
        const res = await b2ResolveAnchor!(cli, null, null, undefined);
        assert.ok(res, `bar${i}：兜底定位失败`);
        assert.equal(res!.upToMessageId, 'f-a2', `bar${i}：Stop-hook 检测扫全文而非仅头部（应 f-a2，实得 ${res!.upToMessageId}）`);
      } finally {
        b2FakeSdkSessions.delete(cli);
      }
    }
  });

  // R3-P3-01（round-003 F4 补测）：isSyntheticUserSessionMessage 的 betweenBlocks 全局闭合扫描——
  // 3 块第 2/3 块间隙夹带正文（旧单次 match 仅校验第 1→2 间隙 → 漏拦）、单块尾随孤立闭合标签
  // （旧开标签模式 <task-notification\b 对不上 </task-notification → 漏拦）一律判非合成帧。
  // 行为面经 resolveEditForkAnchor：非合成 → 该行按真实用户消息处理 → 锚点落在 f-a2。
  await check('R3-P3-01 三块第 2/3 间隙夹带正文与尾随孤立闭合标签判非合成帧（锚点 f-a2，绝不整段吞并）', async () => {
    const resolve = sdk.resolveEditForkAnchor;
    assert.equal(typeof resolve, 'function', '缺导出 resolveEditForkAnchor');
    const bars: Array<[string, string]> = [
      ['3 块第 2/3 间隙夹带正文', '<task-notification><summary>完成一</summary></task-notification>\n<task-notification><summary>完成二</summary></task-notification> 两块之间夹带的真实用户正文 <task-notification><summary>完成三</summary></task-notification>'],
      ['3 块第 2/3 间隙连续闭合标签', '<task-notification><summary>完成一</summary></task-notification>\n<task-notification><summary>完成二</summary></task-notification></task-notification>'],
      ['单块尾随孤立闭合标签', '<task-notification><task-id>x</task-id><status>completed</status><summary>后台完成</summary></task-notification> 前言 </task-notification>'],
    ];
    for (const [idx, [name, frame]] of bars.entries()) {
      const cli = `b2-p301-${idx}`;
      seedFrameChain(cli, frame);
      try {
        const res = await resolve!(cli, null, null, undefined);
        assert.ok(res, `${name}：兜底定位失败`);
        assert.equal(res!.upToMessageId, 'f-a2', `${name}：被误判为合成帧（锚点应 f-a2，实得 ${res!.upToMessageId}）——betweenBlocks 全局闭合扫描漏拦`);
        assert.equal(res!.assistantUuid, 'f-a2', `${name}：assistantUuid 漂移 ${res!.assistantUuid}`);
      } finally {
        b2FakeSdkSessions.delete(cli);
      }
    }
  });

  // B2-06 JSONL 跨目录兜底命中后分叉 UUID 映射不被空目录滤空（边界值 / IR2-P3-02）
  await check('B2-06 JSONL 兜底子目录命中（工作目录不匹配 / workingDir===null 但全局目录非空）：分叉映射非空且准确', async () => {
    const readMap = sdk.readForkedUuidMapFromJsonl;
    assert.equal(typeof readMap, 'function', '缺导出 readForkedUuidMapFromJsonl');
    const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-link-b1r2-home-'));
    const prevUserProfile = process.env.USERPROFILE;
    const prevHome = process.env.HOME;
    process.env.USERPROFILE = fakeHome;
    process.env.HOME = fakeHome;
    try {
      const projDir = path.join(fakeHome, '.claude', 'projects', 'fallback-proj-dir');
      fs.mkdirSync(projDir, { recursive: true });
      const newSid = 'b2-06-new-sid';
      fs.writeFileSync(
        path.join(projDir, `${newSid}.jsonl`),
        [
          JSON.stringify({ type: 'user', uuid: 'n-u1', parentUuid: null, sessionId: newSid, forkedFrom: { sessionId: 'b2-06-old', messageUuid: 'o-u1' }, isSidechain: false }),
          JSON.stringify({ type: 'assistant', uuid: 'n-a1', parentUuid: 'n-u1', sessionId: newSid, forkedFrom: { sessionId: 'b2-06-old', messageUuid: 'o-a1' }, isSidechain: false }),
        ].join('\n'),
        'utf8',
      );
      // 活跃链（无 dir 查询）有效；带错误 dir 时返回空（模拟真实 SDK 目录过滤语义）。
      b2FakeSdkSessions.set(newSid, [{ type: 'user', uuid: 'n-u1' }, { type: 'assistant', uuid: 'n-a1' }]);
      // 场景 A：workingDir 指向不匹配目录（主路径候选落空，扫描兜底命中）。
      const mapA = await readMap!('b2-06-old', newSid, 'C:\\b2-06-not-matching');
      assert.ok(mapA && mapA['o-u1'] === 'n-u1' && mapA['o-a1'] === 'n-a1', `场景 A 映射被滤空/不准：${JSON.stringify(mapA)}`);
      // 场景 B：workingDir === null 但全局 workingDirectory 非空（旧实现漏判兜底）。
      saveConfig({ workingDirectory: 'C:\\b2-06-global-wd' });
      try {
        b2FakeSdkGetMessagesCalls.length = 0;
        const mapB = await readMap!('b2-06-old', newSid, null);
        assert.ok(mapB && mapB['o-u1'] === 'n-u1' && mapB['o-a1'] === 'n-a1', `场景 B 映射被滤空/不准：${JSON.stringify(mapB)}`);
      } finally {
        saveConfig({ workingDirectory: null });
      }
      b2FakeSdkSessions.delete(newSid);
    } finally {
      process.env.USERPROFILE = prevUserProfile;
      process.env.HOME = prevHome;
      try { fs.rmSync(fakeHome, { recursive: true, force: true }); } catch { /* 尽力清扫 */ }
    }
  });

  // B2-07 后台唤醒期间子进程崩溃仍确定性收口延迟挂账任务（异常路径 / IR2-P2-02 核心）
  // 两个子形态（同一断言集）：
  //  (a) 唤醒后以 success result 收尾（entry.knownOutcome 置位，队列自有 exit 兜底对「已知终态」
  //      让位）→ sibling 未结时无 result 崩溃；
  //  (b) 唤醒后尚未收到 result 即崩溃（entry.queueTaskId 已清、currentTaskId 仍指 Q1）——
  //      队列自有 exit 兜底按 currentTaskId 结算 Q1 后仍会 haltQueue，但 Q1 的挂账槽必须
  //      按原 success 消费（绝不改写），且队列必须离开 running。
  // 旧实现（仅看当前活跃回合绑定任务、无 ownedQueueTaskIds）在 (a) 下 Q1 永久滞留 running。
  for (const mode of ['after-wake-result', 'before-wake-result'] as const) {
    await check(`B2-07[${mode}] Q1 挂账 → 后台唤醒（归属清）→ sibling 未结时子进程崩溃：Q1 确定性收敛 success、占坑释放、队列离开 running`, async () => {
      b2QueueEvents.length = 0;
      const tag = `b2-07-${mode}`;
      const s = await seedResidentQueueTask(tag, { extraBgIds: [`${tag}-sibling`] });
      try {
        assert.equal(b2QueueState(s.sid, s.task.id).settled.length, 0, 'Q1 已提前结算（应挂账）');
        // 后台唤醒：终结首个 bg 的 notification + init 触发 runQuery 唤醒分支（清 entry.queueTaskId）。
        s.q.pushQueued({ type: 'system', subtype: 'task_notification', task_id: `${tag}-bg`, tool_use_id: s.toolUseId, status: 'completed' });
        s.q.pushQueued({ type: 'system', subtype: 'init', session_id: `cli-${tag}` });
        await sleep(200);
        assert.equal(sdk.getBackgroundResidencyState(s.sid).residing, false, '唤醒后仍驻留（前置失败）');
        if (mode === 'after-wake-result') {
          // 唤醒回合 success result：sibling 仍活跃 → 再挂账 + knownOutcome='success' + 回驻留。
          s.q.pushQueued(B1_RAW_RESULT_SUCCESS);
          await sleep(250);
          assert.equal(sdk.hasActiveBackgroundTasks(s.sid), true, '唤醒回合后 sibling 已归零（夹具失效）');
        } else {
          assert.equal(b2QueueState(s.sid, s.task.id).settled.length, 0, '唤醒回合未收 result 即被结算（夹具失效）');
        }
        // sibling 未结时子进程无 result 崩溃。
        s.q.fail(new Error(`b2-07[${mode}] simulated crash without result`));
        await sleep(500);
        const after = b2QueueState(s.sid, s.task.id);
        assert.equal(after.settled.filter((x) => x.taskId === s.task.id).length, 1, `Q1 结算次数 ≠ 1（永久卡 running）：${JSON.stringify(after.settled)}`);
        assert.equal(after.settled.find((x) => x.taskId === s.task.id)?.outcome, 'success', `Q1 未确定性收敛 success：${JSON.stringify(after.settled)}`);
        assert.equal(after.taskStatus, 'completed', `Q1 任务行非 completed（孤儿 running）：${after.taskStatus}`);
        assert.equal(after.currentTaskId, null, 'Q1 占坑未释放');
        assert.ok(after.status !== 'running', `队列永久卡 running：${after.status}`);
      } finally {
        s.q.fail(new Error(`b2-07[${mode}] cleanup`));
        await sleep(80);
        sdk.markSessionDeleted(s.sid);
        queueEngine.cleanupQueue(s.sid);
      }
    });
  }

  // B2-08 用户插话后切换配置强杀旧进程时收口延迟挂账任务（异常路径）
  // 同 B2-07 的 knownOutcome 已置形态，收口入口换成 killProcessAndWait('user')（
  // ipc-handlers forceRestartBackground 的同源原语），验证强杀路径同样按 owned 挂账收口。
  await check('B2-08 Q1 挂账 → 唤醒回合 success（knownOutcome 置位）→ killProcessAndWait 强杀旧进程：Q1 确定性收敛 success、占坑释放', async () => {
    b2QueueEvents.length = 0;
    const tag = 'b2-08';
    const s = await seedResidentQueueTask(tag, { extraBgIds: [`${tag}-sibling`] });
    try {
      assert.equal(b2QueueState(s.sid, s.task.id).settled.length, 0, 'Q1 已提前结算（应挂账）');
      s.q.pushQueued({ type: 'system', subtype: 'task_notification', task_id: `${tag}-bg`, tool_use_id: s.toolUseId, status: 'completed' });
      s.q.pushQueued({ type: 'system', subtype: 'init', session_id: 'cli-b2-08' });
      await sleep(200);
      s.q.pushQueued(B1_RAW_RESULT_SUCCESS);
      await sleep(250);
      assert.equal(sdk.hasActiveBackgroundTasks(s.sid), true, '唤醒回合后 sibling 已归零（夹具失效）');
      // 切换配置强杀旧进程（先发起 kill，再让流异常收尾以驱动 emitExit）。
      const killP = sdk.killProcessAndWait(s.sid, 'user', b1DummyWin);
      await sleep(80);
      s.q.fail(new Error('b2-08 forced restart stops old process'));
      await killP;
      await sleep(400);
      const after = b2QueueState(s.sid, s.task.id);
      assert.equal(after.settled.filter((x) => x.taskId === s.task.id).length, 1, `Q1 结算次数 ≠ 1（强杀漏清盘）：${JSON.stringify(after.settled)}`);
      assert.equal(after.settled.find((x) => x.taskId === s.task.id)?.outcome, 'success', `Q1 未确定性收敛 success（LN-BE-03）：${JSON.stringify(after.settled)}`);
      assert.equal(after.taskStatus, 'completed', `Q1 任务行非 completed：${after.taskStatus}`);
      assert.equal(after.currentTaskId, null, 'Q1 占坑未释放');
      assert.ok(after.status !== 'running', `强杀后队列仍卡 running：${after.status}`);
    } finally {
      s.q.fail(new Error('b2-08 cleanup'));
      await sleep(80);
      sdk.markSessionDeleted(s.sid);
      queueEngine.cleanupQueue(s.sid);
    }
  });

  // B2-10 旧代际迟到崩溃不误结算同会话新代际队列任务（并发与状态 / 代际守卫）
  await check('B2-10 旧代际 Q1 已收口 → 新代际 Q2 运行中：旧代际迟到收口指令被丢弃，Q2 不被误结算/占坑不误释放/归属不串', async () => {
    b2QueueEvents.length = 0;
    const tag = 'b2-10';
    assert.equal(typeof sdk.getEntryOwnedQueueTaskIds, 'function', '缺导出 getEntryOwnedQueueTaskIds');
    const s = await seedResidentQueueTask(tag);
    let q2: B1Query | null = null;
    try {
      assert.ok(sdk.getEntryOwnedQueueTaskIds(s.sid).includes(s.task.id), `Q1 归属未登记：${JSON.stringify(sdk.getEntryOwnedQueueTaskIds(s.sid))}`);
      // ① 旧代际 Q1 经正常路径收口（后台归零 + 受控空等窗）。
      sdk.__setBackgroundIdleCloseMsForTest(150);
      s.q.pushQueued({ type: 'system', subtype: 'task_notification', task_id: `${tag}-bg`, tool_use_id: s.toolUseId, status: 'completed' });
      await sleep(500);
      const q1End = b2QueueState(s.sid, s.task.id);
      assert.equal(q1End.settled.filter((x) => x.taskId === s.task.id).length, 1, `Q1 未收口（前置失败）：${JSON.stringify(q1End.settled)}`);
      assert.equal(q1End.currentTaskId, null, 'Q1 收口后占坑未释放（前置失败）');
      // ② 新代际：Q2 出队运行（旧驻留已被 armAfterBackgroundIdle 收口 → spawnForTask 新 entry）。
      q2 = makeB1Query({ holdBeforeResult: true, result: B1_RAW_RESULT_SUCCESS });
      sdk.__setSdkQueryFactoryForTest(async () => q2 as never);
      const q2Task = b1TaskRepoStub.createTask(s.sid, 'B2-10 Q2 新代际任务') as { id: string };
      queueEngine.runTaskNow(q2Task.id, b1DummyWin);
      await sleep(250);
      // 注意：holdBeforeResult 的门保持关闭——Q2 停留在 running 前台态（这是「新代际在运行」
      // 的稳态）；一旦放行 result，Q2 会被即时结算，早于代际守卫断言导致夹具失效。
      assert.equal(b2QueueState(s.sid, q2Task.id).currentTaskId, q2Task.id, 'Q2 未接管前台槽（前置失败）');
      const q2Owned = sdk.getEntryOwnedQueueTaskIds(s.sid);
      assert.ok(q2Owned.includes(q2Task.id), `Q2 归属未登记：${JSON.stringify(q2Owned)}`);
      assert.ok(!q2Owned.includes(s.task.id), `新代际继承旧 Q1 归属（跨代际串扰）：${JSON.stringify(q2Owned)}`);
      const settledBefore = b2QueueEvents.filter((e) => e.sessionId === s.sid && e.type === 'task_settled').length;
      // ③ 旧代际迟到收口指令（以旧 taskId / 不存在 taskId 打击）：身份守卫必须丢弃。
      assert.equal(typeof queueEngine.settleOrphanedDeferredTask, 'function', '缺导出 settleOrphanedDeferredTask');
      const lateOld = queueEngine.settleOrphanedDeferredTask!(s.sid, s.task.id, b1DummyWin);
      assert.equal(lateOld, false, '旧代际迟到收口未被守卫丢弃（返回 true）');
      const lateBogus = queueEngine.settleOrphanedDeferredTask!(s.sid, 'b2-10-nonexistent-task', b1DummyWin);
      assert.equal(lateBogus, false, '不存在的旧任务收口未被幂等丢弃');
      const afterLate = b2QueueState(s.sid, q2Task.id);
      assert.equal(afterLate.settled.filter((x) => x.taskId === q2Task.id).length, 0, `Q2 被旧代际迟到收口误结算：${JSON.stringify(afterLate.settled)}`);
      assert.equal(afterLate.currentTaskId, q2Task.id, 'Q2 占坑被旧代际迟到收口误释放');
      assert.equal(afterLate.status, 'running', `Q2 运行态被误改变：${afterLate.status}`);
      assert.equal(b2QueueEvents.filter((e) => e.sessionId === s.sid && e.type === 'task_settled').length, settledBefore, '迟到收口产生了额外 task_settled 事件');
    } finally {
      sdk.__setBackgroundIdleCloseMsForTest(null);
      if (q2) q2.fail(new Error('b2-10 q2 cleanup'));
      s.q.fail(new Error('b2-10 cleanup'));
      await sleep(80);
      sdk.markSessionDeleted(s.sid);
      queueEngine.cleanupQueue(s.sid);
    }
  });

  // B2-11 单会话挂账强杀收口不影响无关会话运行中队列（并发与状态 / 跨会话隔离）
  await check('B2-11 S1 挂账崩溃收口：S2 同期运行中队列 Q_s2 运行态/槽位/排期零干扰', async () => {
    b2QueueEvents.length = 0;
    const t1 = 'b2-11-s1';
    const t2 = 'b2-11-s2';
    const s1 = await seedResidentQueueTask(t1, { extraBgIds: [`${t1}-sibling`] });
    const s2 = await seedResidentQueueTask(t2, { extraBgIds: [`${t2}-sibling`] });
    const snapshotS2 = (): ReturnType<typeof b2QueueState> => b2QueueState(s2.sid, s2.task.id);
    try {
      const s2Before = snapshotS2();
      // S1 走 B2-07 同款 knownOutcome 已置崩溃形态收口。
      s1.q.pushQueued({ type: 'system', subtype: 'task_notification', task_id: `${t1}-bg`, tool_use_id: s1.toolUseId, status: 'completed' });
      s1.q.pushQueued({ type: 'system', subtype: 'init', session_id: 'cli-b2-11-s1' });
      await sleep(200);
      s1.q.pushQueued(B1_RAW_RESULT_SUCCESS);
      await sleep(250);
      s1.q.fail(new Error('b2-11 s1 crash'));
      await sleep(500);
      const s1After = b2QueueState(s1.sid, s1.task.id);
      assert.equal(s1After.settled.filter((x) => x.taskId === s1.task.id).length, 1, `S1 Q1 未收口：${JSON.stringify(s1After.settled)}`);
      assert.equal(s1After.taskStatus, 'completed', `S1 Q1 任务行非 completed：${s1After.taskStatus}`);
      assert.equal(s1After.currentTaskId, null, 'S1 Q1 占坑未释放');
      // S2 完全不受干扰（逐字段与收口前快照一致）。
      const s2After = snapshotS2();
      assert.deepEqual(
        { settled: s2After.settled, currentTaskId: s2After.currentTaskId, status: s2After.status, taskStatus: s2After.taskStatus, history: s2After.historyOutcomes },
        { settled: s2Before.settled, currentTaskId: s2Before.currentTaskId, status: s2Before.status, taskStatus: s2Before.taskStatus, history: s2Before.historyOutcomes },
        'S2 运行态/槽位/排期被 S1 收口污染',
      );
      assert.equal(b1TaskStore.get(s2.task.id)?.status, 'running', `S2 Q_s2 任务行被污染：${b1TaskStore.get(s2.task.id)?.status}`);
      assert.equal(sdk.hasActiveBackgroundTasks(s2.sid), true, 'S2 后台任务被 S1 收口连带清空');
      assert.ok(sdk.getEntryOwnedQueueTaskIds(s2.sid).includes(s2.task.id), 'S2 归属被 S1 收口清空');
    } finally {
      sdk.__setBackgroundIdleCloseMsForTest(null);
      s1.q.fail(new Error('b2-11 s1 cleanup'));
      s2.q.fail(new Error('b2-11 s2 cleanup'));
      await sleep(80);
      sdk.markSessionDeleted(s1.sid);
      sdk.markSessionDeleted(s2.sid);
      queueEngine.cleanupQueue(s1.sid);
      queueEngine.cleanupQueue(s2.sid);
    }
  });

  // ── B3（2026-12-10）：停止按钮权限收口的后端只读拦截 ──
  // 用例正本 = 02-test-cases.md §B3 B3-13；行为规范 = 00-behavior-spec.md §B3.1「桥接只读」；
  // 实现 = 01-impl-design.md §2.3。前端 bridgeLocked 隐藏之外的第二道防线（后端纵深拦截）。
  console.log('\n=== B3 · 桥接只读会话单任务停止后端拒绝（B3-13）===');

  await check('B3-13 后端拒绝桥接只读会话的单任务停止：CHAT_STOP_TASK 返回 bridge_readonly、零 stopTask 信号、目标任务状态不被篡改；非桥接对照正常放行', async () => {
    // 真实 ipc-registry.invokeFromWeb → 真实 ipc-handlers CHAT_STOP_TASK handler →
    // 真实 sdk-backend.stopRunningTask → 受控假 query.stopTask spy。
    const reg = require(path.join(repoRoot, 'src/main', 'ipc-registry.ts')) as {
      invokeFromWeb: (channel: string, args: unknown[]) => Promise<{ ok: boolean; result?: unknown; error?: string }>;
    };
    const ipcHandlers = require(path.join(repoRoot, 'src/main', 'ipc-handlers.ts')) as {
      registerIpcHandlers: (win: unknown) => void;
    };
    const { IPC_CHANNELS } = require(path.join(repoRoot, 'src/shared', 'constants.ts')) as {
      IPC_CHANNELS: Record<string, string>;
    };
    ipcHandlers.registerIpcHandlers(b1DummyWin);

    // 受控假 query：task_started 建活跃集合，result 后转驻留（后台任务保持运行中）。
    let stopTaskCalls = 0;
    const stopQ = makeB1Query({
      started: [{ type: 'system', subtype: 'task_started', task_id: 'b313-t1', tool_use_id: 'tu-b313', task_type: 'local_agent', subagent_type: 'Explore' }],
      holdBeforeResult: true,
      result: B1_RAW_RESULT_SUCCESS,
      endGate: true,
    });
    const origStopTask = stopQ.stopTask.bind(stopQ);
    (stopQ as unknown as { stopTask: (id: string) => Promise<void> }).stopTask = async (id: string) => {
      stopTaskCalls += 1;
      await origStopTask(id);
    };
    sdk.__setSdkQueryFactoryForTest(async () => stopQ as never);
    const session = b1SessionRepoStub.createSession('b3-13', 'sonnet', null) as { id: string };
    sdk.spawnForChat(session.id, b1DummyWin, { userCommandText: 'b3-13 首问' });
    sdk.sendMessage(session.id, 'b3-13 首问');
    sdk.noteTurnStartedAndEmit(session.id);
    await sleep(200);
    stopQ.openGate();
    await sleep(320);
    const sid = session.id;
    try {
      assert.equal(sdk.hasActiveBackgroundTasks(sid), true, '前置失败：目标会话未持有运行中后台任务');
      const snapshotBefore = sdk.getActiveBackgroundTaskSnapshot(sid);
      assert.ok(snapshotBefore && snapshotBefore.some((t) => t.taskId === 'b313-t1'), '前置失败：活跃后台任务快照缺 b313-t1');

      // ① 桥接只读会话：绑定后直调单任务停止接口 → 精确 bridge_readonly 拒绝。
      b313BridgeBindings.push({ sessionId: sid, platform: 'feishu' });
      const readonlyReply = await reg.invokeFromWeb(IPC_CHANNELS.CHAT_STOP_TASK, [sid, 'b313-t1']);
      assert.equal(readonlyReply.ok, true, `invokeFromWeb 通道本身应可用（返回结构化回包）：${readonlyReply.error ?? ''}`);
      const readonlyResult = readonlyReply.result as { ok: boolean; code?: string; message?: string };
      assert.equal(readonlyResult.ok, false, '桥接只读会话的单任务停止未被拒绝');
      assert.equal(readonlyResult.code, 'bridge_readonly', `拒绝码不符：${readonlyResult.code ?? '<缺失>'}`);
      assert.equal(readonlyResult.message, '桥接会话在桌面端为只读', 'D-10 固定文案漂移');
      assert.equal(stopTaskCalls, 0, '桥接只读请求仍向底层发送了停止控制信号（纵深拦截失效）');
      const snapshotAfterBlocked = sdk.getActiveBackgroundTaskSnapshot(sid);
      assert.ok(
        snapshotAfterBlocked && snapshotAfterBlocked.some((t) => t.taskId === 'b313-t1' && !t.status),
        '桥接只读拒绝后目标任务状态被非法篡改（应保持运行中）',
      );

      // ② 非桥接对照：同一会话解除绑定后放行，stopTask 恰发一次。
      b313BridgeBindings.length = 0;
      const writableReply = await reg.invokeFromWeb(IPC_CHANNELS.CHAT_STOP_TASK, [sid, 'b313-t1']);
      const writableResult = writableReply.result as { ok: boolean; code?: string };
      assert.equal(writableResult.ok, true, `非桥接对照被误拒：${JSON.stringify(writableResult)}`);
      assert.notEqual(writableResult.code, 'bridge_readonly', '非桥接会话被误判桥接只读');
      assert.equal(stopTaskCalls, 1, `非桥接对照未发出恰一次 stopTask（实际 ${stopTaskCalls}）`);

      // ③ 空参结构化拒绝（纵深拦截前置门仍在）。
      const emptyReply = await reg.invokeFromWeb(IPC_CHANNELS.CHAT_STOP_TASK, ['', 'b313-t1']);
      const emptyResult = emptyReply.result as { ok: boolean; code?: string };
      assert.equal(emptyResult.ok, false, '空 sessionId 未结构化拒绝');
      assert.equal(emptyResult.code, 'no_active_session', `空 sessionId 拒绝码漂移：${emptyResult.code}`);
      const blankTaskReply = await reg.invokeFromWeb(IPC_CHANNELS.CHAT_STOP_TASK, [sid, '   ']);
      const blankTaskResult = blankTaskReply.result as { ok: boolean; code?: string };
      assert.equal(blankTaskResult.code, 'invalid_task_id', `空 taskId 拒绝码漂移：${blankTaskResult.code}`);
    } finally {
      b313BridgeBindings.length = 0;
      stopQ.fail(new Error('b3-13 cleanup'));
      await sleep(80);
      sdk.markSessionDeleted(sid);
    }
  });

  // ════════════════════════════════════════════════════════════════════════════
  // §B6 主进程快照载荷完备性与 IPC 通道基线（B6-02 后端 / B6-04）
  // 用例正本 = 02-test-cases.md §B6 B6-02（主进程快照含 finishedAt/usage/summary/
  //   outputFile）+ B6-04（零新增 IPC 通道，三处注册表基线一致）。
  // B6-02 前端水合层与其余 7 条由前端卷 / 全量门禁 / CDP 链覆盖。
  // ════════════════════════════════════════════════════════════════════════════
  console.log('\n=== §B6 主进程快照载荷完备性与 IPC 通道基线 ===');

  await check('B6-02(后端快照载荷) 顶层 local_bash 终态后 60s 保留窗内快照完整吐出 finishedAt/usage.durationMs/summary/outputFile（空白 outputFile 归一化为 undefined）', () => {
    withFakeNow(300000, () => {
      tpH.reset();
      tpH.noteTurnStarted('b6-02-proj', 1);
      tpH.noteTurnEvent('b6-02-proj', { type: 'system', subtype: 'task_started', taskId: 'pack', toolUseId: 'tu-pack', description: '打包检查', taskType: 'local_bash' });
      // 终态通知带 4 字段（usage.durationMs=14200 / summary / outputFile）；progress 带 progressDescription。
      tpH.noteTurnEvent('b6-02-proj', { type: 'system', subtype: 'task_progress', taskId: 'pack', description: '步骤 2/3' });
      tpH.noteTurnEvent('b6-02-proj', {
        type: 'system', subtype: 'task_notification', taskId: 'pack', status: 'completed',
        summary: '打包检查完成', usage: { durationMs: 14200, toolUses: 3, totalTokens: 120 },
        outputFile: '  /tmp/b6-pack-out.txt  ',
      });
      const snap = tpH.getSnapshot('b6-02-proj') as {
        backgroundTasks: Record<string, Record<string, unknown>>;
      } | null;
      assert.ok(snap, 'B6-02 快照缺失（前置失败）');
      const t = snap!.backgroundTasks['pack'];
      assert.ok(t, 'B6-02 快照缺 pack 任务');
      assert.equal(t.status, 'completed', 'B6-02 终态 status 丢失');
      assert.equal(typeof t.finishedAt, 'number', 'B6-02 finishedAt 丢失（前端无法折算真实耗时必红）');
      assert.equal((t.usage as Record<string, unknown> | undefined)?.durationMs, 14200, 'B6-02 usage.durationMs 丢失');
      assert.equal(t.summary, '打包检查完成', 'B6-02 summary 丢失');
      assert.equal(t.outputFile, '/tmp/b6-pack-out.txt', 'B6-02 outputFile 丢失或未 trim 归一化');
      assert.equal(t.progressDescription, '步骤 2/3', 'B6-02 progressDescription 丢失');
    });
    // 空白 outputFile 归一化为 undefined（防前端渲染无效按钮）。
    withFakeNow(400000, () => {
      tpH.reset();
      tpH.noteTurnStarted('b6-06-proj', 1);
      tpH.noteTurnEvent('b6-06-proj', { type: 'system', subtype: 'task_started', taskId: 'blank', description: '空白输出', taskType: 'local_bash' });
      tpH.noteTurnEvent('b6-06-proj', { type: 'system', subtype: 'task_notification', taskId: 'blank', status: 'completed', summary: '完成', outputFile: '   ' });
      const snap = tpH.getSnapshot('b6-06-proj') as { backgroundTasks: Record<string, Record<string, unknown>> } | null;
      const t = snap?.backgroundTasks['blank'];
      assert.ok(t, 'B6-06 后端快照缺 blank 任务（前置失败）');
      assert.ok(!t.outputFile, 'B6-06 空白串 outputFile 未归一化为 undefined（无效按钮源必红）');
    });
  });

  await check('B6-04 零新增 IPC 通道：IPC_CHANNELS 恰 132 键 + preload 实现与 web WEB_CHANNEL_TABLE 键集双向对等（三处注册表基线一致）', () => {
    const { IPC_CHANNELS } = require(path.join(repoRoot, 'src/shared', 'constants.ts')) as {
      IPC_CHANNELS: Record<string, string>;
    };
    assert.equal(Object.keys(IPC_CHANNELS).length, 132, `IPC_CHANNELS 键数漂移：${Object.keys(IPC_CHANNELS).length} ≠ 132`);
    // preload 实现公开面 = ClaudeLinkAPI 成员；web WEB_CHANNEL_TABLE 键集由 tdd-web-access-wiring §11.2 双向钉死。
    // 此处补一条最小交叉断言：只读查询三通道在三处均出现（快照载荷依赖其存在）。
    const preload = read('src/preload/api.ts');
    const webBridge = read('src/renderer/web/web-bridge.ts');
    for (const ch of ['CHAT_RUNTIME_SNAPSHOT', 'CHAT_RUNNING_OVERVIEW', 'TASK_OUTPUT_READ']) {
      assert.ok(IPC_CHANNELS[ch], `IPC_CHANNELS 缺 ${ch}`);
      assert.ok(webBridge.includes(`IPC_CHANNELS.${ch}`), `WEB_CHANNEL_TABLE 缺 ${ch} 映射（双端不对称必红）`);
    }
    assert.ok(preload.includes('getRunningOverview: () =>'), 'preload 缺 getRunningOverview 实现');
    assert.ok(preload.includes('readTaskOutput: (outputFile) =>'), 'preload 缺 readTaskOutput 只读实现');
  });

  // ── 收口 ──
  sdk.__setSdkQueryFactoryForTest(null);
  tpH.reset();
  console.log(`\nverify 结果：${pass} passed, ${fail} failed`);
  if (failedNames.length > 0) {
    console.log('失败清单：');
    for (const n of failedNames) console.log(`  - ${n}`);
  }
  console.log('[B1 子 Agent 内部后台任务隔离与投影一致性 + B2 队列挂账收口与边界解析] ' + (fail === 0 ? '✅ 全部通过' : '❌ 存在失败'));
  process.exit(fail > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error('verify 抛错:', err);
  try { fs.rmSync(tmpUserData, { recursive: true, force: true }); } catch { /* 尽力清扫 */ }
  process.exit(1);
});
