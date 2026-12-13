// tdd-last-message-edit-recall-verify.ts
// P7（docs/plans/2026-12-01-five-items-enhancements-plan.md §4-P7）契约卷：
// 最后一条用户消息编辑重发与彻底撤回（对齐 ZCode v4 Composer 编辑态）。
// 用例正本 = 计划 P7.4 表 P7-TC01..TC22 全部 22 条（五字段照表）。
// 裁决依据 = 计划 §2 表 D-06：无受追踪文件改动 → 「对话 + 文件重置」disabled + tooltip
// 严格为「本轮无受追踪的文件改动（不含 Bash 命令改动）」；有改动但缺 sdkMessageUuid →
// 禁用 + tooltip「该历史消息无文件检查点，仅支持对话重置」；后端预检同步校验
// hasCheckpointsFromRowid；新增用例 P7-TC22。
// 铁律依据 = §3.2 T4（forkSession 必须传该回合最后一条 assistant.uuid）+ T5（先 rewindFiles
// 后 forkSession 顺序铁律）；§3.3 方案选优 P7 三行（附件零拷贝复用/工具栏配置隔离/撤回顺序）。
//
// 覆盖形态（与仓内惯例一致：结构断言 + 临时 SQLite 直测 + pinia store 直测 + Module._load
// seam 行为直测，不 import Electron 运行时）：
//   A 组 = migrations V17 三处同步结构钉 + 临时 SQLite 行为直测（TC06 主链数据面）。
//   B 组 = message-repo 结构钉（5 方法 + 5 新列全量读写 + truncate 单事务语义）+
//          turn-file-checkpoint-repo hasCheckpointsFromRowid / deleteByMessageIds（D-06 后端面）。
//   C 组 = composer-edit-store 状态机（pinia 直测，TC02/TC03/TC04/TC10/TC11/TC13/TC18 渲染层面）。
//   D 组 = 结构契约（readRel 读源码断言关键形态：TC01/TC05/TC09/TC12/TC14/TC15/TC16/TC17/
//          TC19/TC20/TC21/TC22 + 四索引链 + 撞钉口径）。
//   TC01/TC02/TC11/TC22 的真窗 CDP 行为半由 scripts/cdp-five-items-enhancements-e2e.mjs
//   P7 段统一覆盖（本脚本不执行任何 CDP E2E）。
//   登记归 P8 收口（selftest-static-list.txt / tsconfig.tdd.json 由 P8 统一登记）。
//
//   round-002 补强（R2 五点 + T-NOTE-01 本卷部分）：
//     E④b = R2-BE-P1-01 兜底反查跳过纯 tool_result user 节点（行为直测）；
//     E④c = R2-BE-P1-02 步骤 2 条件传 { skipTreeKill: true } + sdk-backend 树杀门控收紧（源码钉）；
//     E⑦b = R2-FE-P1-01 handleEditRouteSend invalid 分支四连互斥/前置校验/漂移清理守卫（源码钉）；
//     E⑦c = R2-FE-P2-01 cloneShort 整批 cloneRes.created 全量清理且早退先于 draftStore 写回（源码钉）；
//     B-1  = round-001 r1 审查线 B-1 invalid 降级配置写回段 setter await 窄窗口跨会话配置覆写
//            竞态（三 setter 各 await 后逐点漂移守卫 + editRouteDrifted 判式单源收拢，源码钉）；
//     D⑮  = R2-FE-P3-04 session-store handleSessionsChanged delete 联动 clearSession/discardDraft（源码钉）；
//     E⑯  = R2-BE-P1-02 rewind 停稳透传 spy 实参行为直测（对照组 chat_only 不传）；
//     T-NOTE-01 = seam 临时目录（claude-link-p7-b5-ud-*）process.on('exit') 收口清扫；
//     另：D⑪ 提取窗由固定 14000 字符窗改走卷内既有 chatSendBody（sectionBetween 全文）——
//     并行波次生产源码增长把落库行推到注册点外 14791 字符处，固定窗漏窗假红；断言字面零改动，
//     负向禁令扫描面覆盖全 handler（更严）。
//
// 运行：node node_modules/tsx/dist/cli.mjs scripts/tdd-last-message-edit-recall-verify.ts

import { strict as assert } from 'node:assert';
import { createPinia, getActivePinia, setActivePinia } from 'pinia';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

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

// better-sqlite3 为 Electron ABI：需要时以 ELECTRON_RUN_AS_NODE 重 spawn（p1-10 同款）。
function openMemoryDb(): import('better-sqlite3').Database {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const Database = require('better-sqlite3');
  return new Database(':memory:');
}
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
  openMemoryDb().close();
} catch (err) {
  respawnUnderElectronIfNeeded(err);
}

const migrations = readRel('src/main/database/migrations.ts');
const messageRepoSrc = readRel('src/main/database/repositories/message-repo.ts');
const tfcRepoSrc = readRel('src/main/database/repositories/turn-file-checkpoint-repo.ts');
const sessionTypes = readRel('src/shared/types/session.ts');
const exportImageTypes = readRel('src/shared/types/export-image.ts');
const cliTypes = readRel('src/shared/types/cli.ts');
const ipcTypes = readRel('src/shared/types/ipc.ts');
const sdkBackend = readRel('src/main/modules/sdk-backend.ts');
const cliShared = readRel('src/main/modules/cli-shared.ts');
const ipcHandlers = readRel('src/main/ipc-handlers.ts');
const queueEngine = readRel('src/main/modules/task-queue-engine.ts');
const preloadApi = readRel('src/preload/api.ts');
const webBridge = readRel('src/renderer/web/web-bridge.ts');
const editStoreSrc = readRel('src/renderer/stores/composer-edit-store.ts');
const editBarSrc = readRel('src/renderer/components/chat/ComposerEditBar.vue');
const messageListSrc = readRel('src/renderer/components/chat/MessageList.vue');
const messageBubbleSrc = readRel('src/renderer/components/chat/MessageBubble.vue');
const chatPageSrc = readRel('src/renderer/pages/ChatPage.vue');
const sessionToolbarSrc = readRel('src/renderer/components/chat/SessionToolbar.vue');
const providerSelectorSrc = readRel('src/renderer/components/chat/ProviderModelSelector.vue');
const thinkingSelectorSrc = readRel('src/renderer/components/chat/ThinkingLevelSelector.vue');
const useChatSrc = readRel('src/renderer/composables/use-chat.ts');
const sessionStoreSrc = readRel('src/renderer/stores/session-store.ts');

/** 提取两个注册锚点之间的源码段（handler 全文；不受固定窗口切断）。 */
function sectionBetween(src: string, startMarker: string, endMarker: string): string {
  const s = src.indexOf(startMarker);
  if (s === -1) return '';
  const e = src.indexOf(endMarker, s + startMarker.length);
  return e === -1 ? src.slice(s) : src.slice(s, e);
}
// CHAT_EDIT handler 全文（注册 → INTERACTION_RESPOND 前）与 CHAT_SEND handler 全文（注册 → CHAT_ABORT 前）。
const editHandlerBody = sectionBetween(
  ipcHandlers,
  'regInvokeHandler(IPC_CHANNELS.CHAT_EDIT_LAST_USER_MESSAGE',
  'regInvokeHandler(IPC_CHANNELS.INTERACTION_RESPOND',
);
const chatSendBody = sectionBetween(
  ipcHandlers,
  'regInvokeHandler(IPC_CHANNELS.CHAT_SEND',
  'regInvokeHandler(IPC_CHANNELS.CHAT_ABORT',
);
/** 剥除注释后的源码段（索引锚点计算用——注释里的字面不得参与顺序断言）。 */
function stripComments(src: string): string {
  return src.replace(/\/\/[^\n\r]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
}

async function main(): Promise<void> {
// ── A 组：migrations V17 三处同步（TC06 数据面 · 计划 §3.4-A） ──────────────
console.log('=== P7 · A 组 migrations V17（三处同步结构钉） ===');

await check('P7-A① CURRENT_SCHEMA_VERSION = 17（撞钉 #8：tdd-session-pin-verify.ts 同步为 17）', () => {
  assert.match(migrations, /CURRENT_SCHEMA_VERSION = 17;/, 'CURRENT_SCHEMA_VERSION 未升级为 17');
});

const V17_COLS = ['sdk_message_uuid', 'submitted_provider_id', 'submitted_model_id', 'submitted_thinking_level', 'submitted_permission_mode'];

await check('P7-A② 三处同步①：currentVersion<1 建表 DDL 含 5 新列（TEXT DEFAULT NULL）', () => {
  const createIdx = migrations.indexOf('CREATE TABLE IF NOT EXISTS messages');
  assert.ok(createIdx > -1, '未找到 messages 初始建表');
  const createBlock = migrations.slice(createIdx, migrations.indexOf('CREATE INDEX', createIdx));
  for (const col of V17_COLS) {
    assert.match(createBlock, new RegExp(`${col} TEXT( DEFAULT NULL)?`), `初始建表缺 ${col}`);
  }
});

await check('P7-A③ 三处同步②：currentVersion<17 版本迁移块存在且含 5 列守卫式 ALTER', () => {
  const blockIdx = migrations.indexOf('currentVersion < 17');
  assert.ok(blockIdx > -1, '未找到 currentVersion < 17 版本迁移块');
  const block = migrations.slice(blockIdx, blockIdx + 4000);
  for (const col of V17_COLS) {
    assert.ok(block.includes(col), `V17 版本块缺 ${col}`);
  }
  assert.match(block, /ALTER TABLE messages ADD COLUMN/, 'V17 版本块无 ALTER TABLE messages');
});

await check('P7-A④ 三处同步③：无版本号 hasMsgCol 幂等自愈块含 5 列守卫式 ALTER', () => {
  const selfHealIdx = migrations.indexOf("const msgCols = db.prepare('PRAGMA table_info(messages)')");
  assert.ok(selfHealIdx > -1, '未找到 messages 自愈块');
  const block = migrations.slice(selfHealIdx, selfHealIdx + 4500);
  for (const col of V17_COLS) {
    assert.match(block, new RegExp(`hasMsgCol\\('${col}'\\)`), `自愈块缺 ${col} 守卫`);
  }
});

await check('P7-A⑤ 行为直测：V17 建库 fresh 库 messages 含 5 新列 + 幂等重放 + 升级路径老库补列', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { runMigrations } = require('../src/main/database/migrations');
  const db = openMemoryDb();
  try {
    runMigrations(db);
    const cols = (db.prepare('PRAGMA table_info(messages)').all() as { name: string }[]).map((c) => c.name);
    for (const col of V17_COLS) assert.ok(cols.includes(col), `fresh 库迁移后缺 ${col}`);
    // 幂等重放：重复迁移不抛错。
    let replayThrew = '';
    try { runMigrations(db); } catch (e) { replayThrew = e instanceof Error ? e.message : String(e); }
    assert.equal(replayThrew, '', `幂等重放抛错：${replayThrew}`);
    // 升级路径：版本拨回 16 + DROP 回列 → 再跑 runMigrations 补列（SQLite ≥3.35 支持 DROP COLUMN）。
    const ver = (db.prepare('SELECT sqlite_version() AS v').get() as { v: string }).v;
    const [major, minor] = ver.split('.').map((n) => parseInt(n, 10));
    if (major > 3 || (major === 3 && minor >= 35)) {
      db.prepare('UPDATE schema_version SET version = 16').run();
      for (const col of V17_COLS) {
        db.exec(`ALTER TABLE messages DROP COLUMN ${col}`);
      }
      runMigrations(db);
      const colsAfter = (db.prepare('PRAGMA table_info(messages)').all() as { name: string }[]).map((c) => c.name);
      for (const col of V17_COLS) assert.ok(colsAfter.includes(col), `升级路径缺 ${col}`);
    }
  } finally {
    db.close();
  }
});

// ── B 组：repo 行为（R1-P2-15 round-001 B5 批：Module._load 注入内存 DB，直调真实 repo）──
// 旧实现手写 SQL 复刻 repo 语义（真实 repo 写错也不会红）——本批改为：Module._load 拦截
// ../connection → 内存 DB（真实 runMigrations schema），B①–B⑤ 全部直调真实
// message-repo.ts / turn-file-checkpoint-repo.ts 导出函数验证；种子数据仍用裸 SQL（种子不是被测行为）。
console.log('=== P7 · B 组 repo 行为（真实 message-repo / turn-file-checkpoint-repo 直调） ===');

type Db = import('better-sqlite3').Database;

// seam 必须先于首次 require 任何主进程 repo 安装（B/E 两组共用同一 wrapper）：
//   connection → seamDb（内存 DB）；electron → 富 stub；chat-backend → 真模块 + killProcessAndWaitForEdit spy；
//   '@anthropic-ai/claude-agent-sdk' → 假 sdk（getSessionMessages/forkSession 可控）。用毕在 E 组末恢复。
const seamUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-link-p7-b5-ud-'));
process.env.CLAUDE_LINK_TEST_USERDATA = seamUserData;
// R2-T-NOTE-01：seam 临时目录进程退出收口清扫（对齐 scripts/tdd-session-model-isolation-verify.ts
// 收尾 rmSync recursive+force 形态；失败吞异常不影响判定）。挂 'exit' 钩子：正常跑完与
// respawnUnderElectronIfNeeded 的 process.exit 双路都覆盖（含 Electron 重 spawn 前的父进程目录）。
process.on('exit', () => {
  try { fs.rmSync(seamUserData, { recursive: true, force: true }); } catch { /* 尽力清扫 */ }
});
const electronStub: Record<string, unknown> = {
  app: {
    getPath: () => seamUserData,
    getName: () => 'claude-link-test',
    getVersion: () => '0.0.0-tdd',
    setAppUserModelId: (): void => {},
    isReady: () => true,
    on: (): void => {},
    whenReady: () => Promise.resolve(),
  },
  safeStorage: { isEncryptionAvailable: () => false, encryptString: () => Buffer.alloc(0), decryptString: () => '' },
  Notification: class { static isSupported(): boolean { return false; } show(): void { /* no-op */ } },
  ipcMain: { handle: (): void => {}, on: (): void => {} },
  clipboard: { writeText: (): void => {}, readText: () => '' },
  shell: { openExternal: () => Promise.resolve(), showItemInFolder: (): void => {}, openPath: () => Promise.resolve('') },
  BrowserWindow: class {},
  dialog: { showOpenDialog: () => Promise.resolve({ canceled: true }), showSaveDialog: () => Promise.resolve({ canceled: true }) },
};
// 假 sdk：truncateCliSessionForEdit / rewindSessionFilesBeforeFork / resolvePrevAssistantUuidForEdit 的
// getSessionMessages / forkSession / rewindFiles 全部可控；调用史供零破坏断言（E⑤）。
const fakeSdkSessions = new Map<string, Array<{ type: string; uuid: string; message?: { content?: unknown } }>>();
const fakeSdkCalls: { fork: Array<{ id: string; upToMessageId?: string }>; rewind: number } = { fork: [], rewind: 0 };
const fakeSdk = {
  query: (): unknown => { throw new Error('fake sdk query 不应被直接调用（E 组经 __setSdkQueryFactoryForTest 覆盖）'); },
  getSessionMessages: async (id: string): Promise<Array<{ type: string; uuid: string }>> => fakeSdkSessions.get(id) ?? [],
  forkSession: async (id: string, opts?: { upToMessageId?: string }): Promise<{ sessionId: string }> => {
    fakeSdkCalls.fork.push({ id, upToMessageId: opts?.upToMessageId });
    return { sessionId: `forked-${fakeSdkCalls.fork.length}` };
  },
};
// ESM 侧 seam：tsx 下 sdk-backend 的 `import('@anthropic-ai/claude-agent-sdk')` 保持原生 ESM，
// 不经 CJS Module._load —— 以 module.register 追加 resolve/load 钩子把该包重定向到假 sdk 模块源。
// 必须先于首次 importSdk 注册（本脚本在 require sdk-backend 前安装）。
{
  const modRegister = require('node:module') as { register: (spec: string, parent: string) => unknown };
  if (typeof modRegister.register === 'function') {
    const loaderPath = path.join(seamUserData, 'fake-sdk-loader.mjs');
    fs.writeFileSync(
      loaderPath,
      [
        'export function resolve(specifier, context, nextResolve) {',
        "  if (specifier === '@anthropic-ai/claude-agent-sdk') {",
        "    return { url: 'file:///claude-link-test-fake-sdk.mjs', shortCircuit: true };",
        '  }',
        '  return nextResolve(specifier, context);',
        '}',
        'export function load(url, context, nextLoad) {',
        "  if (url === 'file:///claude-link-test-fake-sdk.mjs') {",
        '    return {',
        "      format: 'module',",
        '      source: [',
        "        'const sessions = globalThis.__fakeSdkSessions || new Map();',",
        "        'const calls = globalThis.__fakeSdkCalls || { fork: [], rewind: 0 };',",
        "        'export async function getSessionMessages(id) { return sessions.get(id) ?? []; }',",
        "        'export async function forkSession(id, opts) { calls.fork.push({ id, upToMessageId: opts?.upToMessageId }); return { sessionId: `forked-${calls.fork.length}` }; }',",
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
    modRegister.register(pathToFileURL(loaderPath).href, pathToFileURL(path.join(seamUserData, 'noop.js')).href);
    (globalThis as { __fakeSdkSessions?: unknown }).__fakeSdkSessions = fakeSdkSessions;
    (globalThis as { __fakeSdkCalls?: unknown }).__fakeSdkCalls = fakeSdkCalls;
  }
}
// chat-backend spy：killProcessAndWaitForEdit 调用计数（E⑤「步骤 1 失败零破坏」断言）。
const killEditSpy = { calls: 0, lastOpts: undefined as unknown };
let chatBackendReal: Record<string, unknown> | null = null;
const Module = require('module') as { _load: (this: unknown, req: string, parent: unknown, isMain: boolean) => unknown };
const origModuleLoad = Module._load;
// 共享内存 DB（connection seam 注入面）：B 组夹具与 E 组运行时共用；置 null 后 seam 放行原模块。
let seamDb: Db | null = null;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
(Module as any)._load = function (this: unknown, req: string, parent: unknown, isMain: boolean) {
  if (req === 'electron') return electronStub;
  if (/[\\/]connection$/.test(req) && seamDb) {
    return { getConnection: (): Db => seamDb as Db, closeConnection: (): void => {} };
  }
  if (/[\\/]chat-backend$/.test(req)) {
    if (!chatBackendReal) {
      chatBackendReal = origModuleLoad.call(this, req, parent, isMain) as Record<string, unknown>;
    }
    // Proxy 惰性取值（不得 spread：sdk-backend↔task-queue-engine 循环导入期急切读 getter 会 TDZ 崩）。
    const real = chatBackendReal as Record<string, unknown>;
    return new Proxy(real, {
      get(t, k): unknown {
        if (k === 'killProcessAndWaitForEdit') {
          // R2-BE-P1-02：额外记录第 5 参 opts（skipTreeKill 透传面）；既有 calls 计数语义不变。
          return async (...args: unknown[]): Promise<void> => { killEditSpy.calls += 1; killEditSpy.lastOpts = args[4]; };
        }
        return (t as Record<string, unknown>)[k as string];
      },
    });
  }
  if (req === '@anthropic-ai/claude-agent-sdk') return fakeSdk;
  return origModuleLoad.call(this, req, parent, isMain);
};

// 共享内存 DB（真实 runMigrations schema）；connection seam 生效后所有真实 repo 读写它。
seamDb = openMemoryDb();
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { runMigrations: runMigrationsSeam } = require('../src/main/database/migrations');
runMigrationsSeam(seamDb);
// 真实 repo 模块（经 seam 直调）。
// eslint-disable-next-line @typescript-eslint/no-var-requires
const realMessageRepo = require('../src/main/database/repositories/message-repo.ts') as {
  getMessageRowid(sessionId: string, messageId: string): number | null;
  getLastRealUserMessage(sessionId: string): { id: string; sdkMessageUuid: string | null } | null;
  hasUserMessageBeforeRowid(sessionId: string, targetRowid: number): boolean;
  findPrevTurnLastAssistantSdkUuid(sessionId: string, targetRowid: number): string | null;
  truncateSessionMessagesFromRowid(sessionId: string, targetRowid: number, keptAttachmentIds: string[], configPatch?: Record<string, unknown>): { orphanCandidateAttachmentIds: string[] };
};
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const realTfcRepo = require('../src/main/database/repositories/turn-file-checkpoint-repo.ts') as {
    insert(row: { session_id: string; message_id: string; path: string; tool_name: string; tool_use_id: string; input_json: string | null; input_truncated: number; after_content: string | null; after_truncated: number; binary: number; snapshot_state: 'disk' | 'failed' }): void;
    hasCheckpointsFromRowid(sessionId: string, targetRowid: number): boolean;
    deleteByMessageIds(sessionId: string, messageIds: string[]): number;
  };

function seedSession(db: Db, id: string): void {
  db.prepare("INSERT INTO sessions (id, name, model) VALUES (?, 'P7测试会话', 'test-model')").run(id);
}

interface P7Fixture {
  db: Db;
  addMessage(id: string, role: 'user' | 'assistant' | 'tool' | 'system', opts?: { processKind?: string | null; parentAgentId?: string | null; sdkMessageUuid?: string | null; eventType?: string | null; content?: string }): void;
  addCheckpoint(messageId: string, p: string): void;
  addAttachment(id: string, status: 'draft' | 'message'): void;
  linkAttachment(messageId: string, attachmentId: string): void;
  rowidOf(id: string): number;
}
function makeFixture(): P7Fixture {
  const db = seamDb as Db;
  // 共享内存 DB 夹具隔离：每夹具先清业务表（依赖序删除），等价旧版「每检查独立临时库」语义。
  db.exec('DELETE FROM message_attachments; DELETE FROM turn_file_checkpoints; DELETE FROM messages; DELETE FROM attachments; DELETE FROM sessions;');
  const addMessage: P7Fixture['addMessage'] = (id, role, opts = {}) => {
    db.prepare(
      `INSERT INTO messages (id, session_id, role, content, event_type, process_kind, parent_agent_id, sdk_message_uuid)
       VALUES (?, 'S1', ?, ?, ?, ?, ?, ?)`,
    ).run(id, role, opts.content ?? `${id}-content`, opts.eventType ?? 'message', opts.processKind ?? null, opts.parentAgentId ?? null, opts.sdkMessageUuid ?? null);
  };
  return {
    db,
    addMessage,
    addCheckpoint: (messageId, p) => {
      realTfcRepo.insert({ session_id: 'S1', message_id: messageId, path: p, tool_name: 'Write', tool_use_id: `tu-${messageId}`, input_json: null, input_truncated: 0, after_content: null, after_truncated: 0, binary: 0, snapshot_state: 'disk' });
    },
    addAttachment: (id, status) => {
      db.prepare(
        `INSERT INTO attachments (id, session_id, filename, mime_type, kind, size_bytes, sha256, storage_key, status) VALUES (?, 'S1', ?, 'text/plain', 'file', 10, ?, ?, ?)`,
      ).run(id, id, `sha-${id}`, `key-${id}`, status);
    },
    linkAttachment: (messageId, attachmentId) => {
      db.prepare('INSERT INTO message_attachments (message_id, attachment_id, ordinal) VALUES (?, ?, 0)').run(messageId, attachmentId);
    },
    rowidOf: (id) => (db.prepare('SELECT rowid AS r FROM messages WHERE id = ?').get(id) as { r: number }).r,
  };
}

await check('P7-B① P7-TC06（数据面·真实 repo）getLastRealUserMessage：严格取 rowid 最大主流程 user（排除 user:steer、子 agent）', async () => {
  const fx = makeFixture();
  seedSession(fx.db, 'S1');
  fx.addMessage('u1', 'user', { sdkMessageUuid: 'uuid-u1' });
  fx.addMessage('a1', 'assistant', { sdkMessageUuid: 'uuid-a1' });
  fx.addMessage('u2', 'user', { processKind: 'user:steer', sdkMessageUuid: 'uuid-u2' });
  fx.addMessage('a2', 'assistant', { parentAgentId: 'agent-1' });
  fx.addMessage('u3', 'user', { sdkMessageUuid: 'uuid-u3' });
  const row = realMessageRepo.getLastRealUserMessage('S1');
  assert.ok(row, 'getLastRealUserMessage 未命中');
  assert.equal(row!.id, 'u3', `最后一条真实 user 应为 u3（排除 user:steer 与子 agent），实际 ${row!.id}`);
  assert.equal(row!.sdkMessageUuid, 'uuid-u3', '返回行须含 sdkMessageUuid（rewindFiles 锚点）');
});

await check('P7-B② P7-TC07（T4 铁律数据面·真实 repo）findPrevTurnLastAssistantSdkUuid：严格取 rowid<target 的最后一条主流程 assistant uuid', async () => {
  const fx = makeFixture();
  seedSession(fx.db, 'S1');
  fx.addMessage('a-first', 'assistant', { sdkMessageUuid: 'uuid-assistant-first' });
  fx.addMessage('a-last', 'assistant', { sdkMessageUuid: 'uuid-assistant-last' });
  fx.addMessage('a-side', 'assistant', { parentAgentId: 'agent-x', sdkMessageUuid: 'uuid-sidechain' });
  fx.addMessage('u-target', 'user', { sdkMessageUuid: 'uuid-u-target' });
  const targetRow = fx.rowidOf('u-target');
  const hit = realMessageRepo.findPrevTurnLastAssistantSdkUuid('S1', targetRow);
  assert.equal(hit, 'uuid-assistant-last', `T4 铁律：必须取该回合最后一条 assistant uuid，实际 ${hit}`);
});

await check('P7-B③ P7-TC06（数据面·真实 repo）truncateSessionMessagesFromRowid：删 rowid>=target 的 messages+checkpoints、kept 附件回 draft、orphan 列表精确、保留轮 100% 完好', async () => {
  const fx = makeFixture();
  seedSession(fx.db, 'S1');
  // 第 1 轮：u1 + a1（正文 + thinking 多块）
  fx.addMessage('u1', 'user', { sdkMessageUuid: 'uuid-u1' });
  fx.addMessage('a1', 'assistant', { sdkMessageUuid: 'uuid-a1', content: '第一轮正文' });
  fx.addMessage('a1-think', 'assistant', { eventType: 'thinking', content: '第一轮思考' });
  // 第 2 轮：u2 + a2（正文/tool_use/tool_result）+ system:aborted
  fx.addMessage('u2', 'user', { sdkMessageUuid: 'uuid-u2' });
  fx.addMessage('a2', 'assistant', { sdkMessageUuid: 'uuid-a2' });
  fx.addMessage('a2-tool', 'assistant', { eventType: 'tool_use' });
  fx.addMessage('t2', 'tool', { eventType: 'tool_result' });
  fx.addMessage('sys-abort', 'system', { processKind: 'system:aborted', eventType: 'system' });
  // 附件：A1/A2 挂在 u2（A2 kept、A1 orphan）；B1 挂在 u1（不受影响）
  fx.addAttachment('A1', 'message');
  fx.addAttachment('A2', 'message');
  fx.addAttachment('B1', 'message');
  fx.db.prepare("INSERT INTO message_attachments (message_id, attachment_id, ordinal) VALUES ('u2', 'A1', 0)").run();
  fx.db.prepare("INSERT INTO message_attachments (message_id, attachment_id, ordinal) VALUES ('u2', 'A2', 1)").run();
  fx.db.prepare("INSERT INTO message_attachments (message_id, attachment_id, ordinal) VALUES ('u1', 'B1', 0)").run();
  fx.addCheckpoint('u2', 'foo.txt');
  fx.addCheckpoint('a2', 'bar.txt');
  const targetRow = fx.rowidOf('u2');
  // 直调真实 repo（R1-P2-15：本检查的核心行为面）。
  const result = realMessageRepo.truncateSessionMessagesFromRowid('S1', targetRow, ['A2'], {
    providerOverride: null, modelOverride: null, thinkingLevel: null, permissionMode: null,
  });
  const keptMsgs = fx.db.prepare("SELECT id FROM messages WHERE session_id = 'S1' ORDER BY rowid").all() as { id: string }[];
  assert.deepEqual(keptMsgs.map((r) => r.id), ['u1', 'a1', 'a1-think'], '第 1 轮数据必须 100% 完好');
  const orphanCk = (fx.db.prepare("SELECT COUNT(*) AS n FROM turn_file_checkpoints WHERE session_id = 'S1'").get() as { n: number }).n;
  assert.equal(orphanCk, 0, '被删消息的 checkpoints 必须一并删除（漏删即 TC06 必红）');
  const a1Status = (fx.db.prepare("SELECT status FROM attachments WHERE id = 'A1'").get() as { status: string }).status;
  const a2Status = (fx.db.prepare("SELECT status FROM attachments WHERE id = 'A2'").get() as { status: string }).status;
  const b1Status = (fx.db.prepare("SELECT status FROM attachments WHERE id = 'B1'").get() as { status: string }).status;
  assert.equal(a1Status, 'message', 'orphan A1 不得被改回 draft（事务外清理）');
  assert.equal(a2Status, 'draft', 'kept A2 必须改回 draft（零拷贝复用 §3.3-P7）');
  assert.equal(b1Status, 'message', '第 1 轮附件 B1 不受影响');
  const orphanLink = (fx.db.prepare("SELECT COUNT(*) AS n FROM message_attachments WHERE message_id = 'u2'").get() as { n: number }).n;
  assert.equal(orphanLink, 0, 'message_attachments 级联删除');
  assert.deepEqual(result.orphanCandidateAttachmentIds.sort(), ['A1'], `orphan 列表漂移：${JSON.stringify(result.orphanCandidateAttachmentIds)}`);
});

await check('P7-B④ P7-TC08（数据面·真实 repo）getMessageRowid + hasUserMessageBeforeRowid：首条 vs 第 N 条判定', async () => {
  const fx = makeFixture();
  seedSession(fx.db, 'S1');
  fx.addMessage('u1', 'user');
  const r1 = fx.rowidOf('u1');
  assert.equal(realMessageRepo.getMessageRowid('S1', 'u1'), r1, 'getMessageRowid rowid 漂移');
  assert.equal(realMessageRepo.hasUserMessageBeforeRowid('S1', r1), false, '首条用户消息之前不得有主流程 user 行');
  fx.addMessage('a1', 'assistant');
  fx.addMessage('u2', 'user');
  const r2 = fx.rowidOf('u2');
  assert.equal(realMessageRepo.hasUserMessageBeforeRowid('S1', r2), true, '第 N 条用户消息之前必有主流程 user 行');
});

await check('P7-B⑤ D-06（真实 repo）hasCheckpointsFromRowid 命中面 + deleteByMessageIds 删除计数：rowid>=target 有 checkpoint 命中；删除后返 false', () => {
  assert.match(
    tfcRepoSrc,
    /export function hasCheckpointsFromRowid\(sessionId: string, targetRowid: number\): boolean/,
    'turn-file-checkpoint-repo 缺 hasCheckpointsFromRowid 导出（D-06 后端预检面）',
  );
  const fx = makeFixture();
  seedSession(fx.db, 'S1');
  fx.addMessage('u1', 'user');
  fx.addMessage('u2', 'user');
  fx.addCheckpoint('u2', 'foo.txt');
  const rowU2 = fx.rowidOf('u2');
  const rowU1 = fx.rowidOf('u1');
  assert.equal(realTfcRepo.hasCheckpointsFromRowid('S1', rowU2), true, 'u2 挂 checkpoint → 命中');
  assert.equal(realTfcRepo.hasCheckpointsFromRowid('S1', rowU2 + 1), false, 'checkpoint 之后界外返空');
  assert.equal(realTfcRepo.hasCheckpointsFromRowid('S1', rowU1), true, 'rowid<=目标起点（含本轮）同样命中（>= 语义）');
  const deleted = realTfcRepo.deleteByMessageIds('S1', ['u2']);
  assert.equal(deleted, 1, `deleteByMessageIds 删除计数漂移：${deleted}`);
  assert.equal(realTfcRepo.hasCheckpointsFromRowid('S1', rowU2), false, '删除后命中面清零');
  assert.equal(realTfcRepo.deleteByMessageIds('S1', ['不存在']), 0, '不存在消息删除计数为 0');
});

await check('P7-B⑥ P7-TC06（结构钉）message-repo 五方法导出 + 5 新列全量读写（MessageRow/toMessage/CreateMessageInput）+ truncate 单事务', async () => {
  for (const fn of ['getMessageRowid', 'getLastRealUserMessage', 'hasUserMessageBeforeRowid', 'findPrevTurnLastAssistantSdkUuid', 'truncateSessionMessagesFromRowid']) {
    assert.ok(messageRepoSrc.includes(`export function ${fn}`), `message-repo 缺 export function ${fn}`);
  }
  assert.match(messageRepoSrc, /sdk_message_uuid: string \| null;/, 'MessageRow 缺 sdk_message_uuid');
  for (const f of ['sdkMessageUuid', 'submittedProviderId', 'submittedModelId', 'submittedThinkingLevel', 'submittedPermissionMode']) {
    assert.match(messageRepoSrc, new RegExp(`\\b${f}\\??:`), `message-repo 读写面缺 ${f}`);
  }
  const truncateSeg = topLevelFunction(messageRepoSrc, 'export function truncateSessionMessagesFromRowid');
  assert.ok(truncateSeg, 'truncateSessionMessagesFromRowid 函数段提取失败');
  assert.match(truncateSeg, /db\.transaction/, 'truncate 必须单 SQLite 事务');
  assert.match(truncateSeg, /DELETE FROM turn_file_checkpoints/, 'truncate 缺 checkpoints 删除');
  assert.match(truncateSeg, /DELETE FROM messages/, 'truncate 缺 messages 删除');
  assert.match(truncateSeg, /status = 'draft'/, 'truncate 缺 kept 附件改回 draft');
  assert.match(truncateSeg, /orphanCandidateAttachmentIds/, 'truncate 缺 orphan 返回集');
  for (const col of ['provider_override', 'model_override', 'thinking_level', 'permission_mode']) {
    assert.ok(truncateSeg.includes(col), `truncate 配置 patch 缺 ${col}`);
  }
  const truncateCallsSeg = truncateSeg.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/lastUsed/i.test(truncateCallsSeg), 'truncate 绝不写全局 lastUsed 默认');
});

await check('P7-B⑦ deleteByMessageIds 导出（会话归属守卫）', () => {
  assert.match(tfcRepoSrc, /export function deleteByMessageIds\(sessionId: string, messageIds: string\[\]\): number/, '缺 deleteByMessageIds');
  const seg = topLevelFunction(tfcRepoSrc, 'export function deleteByMessageIds');
  assert.match(seg, /session_id = \?/, 'deleteByMessageIds 必须带 session 归属守卫');
});

await check('P7-B⑧ 类型面：session.ts/export-image.ts 5 可选字段 + cli.ts CliMessageEvent.sdkMessageUuid', () => {
  for (const f of ['sdkMessageUuid', 'submittedProviderId', 'submittedModelId', 'submittedThinkingLevel', 'submittedPermissionMode']) {
    assert.match(exportImageTypes, new RegExp(`${f}\\?: `), `RenderableMessage 缺 ${f}`);
  }
  assert.match(sessionTypes, /export interface Message extends RenderableMessage/, 'Message 继承形态漂移');
  assert.match(cliTypes, /export interface CliMessageEvent/, 'CliMessageEvent 缺失');
  const cliMsgSeg = topLevelFunction(cliTypes, 'export interface CliMessageEvent');
  assert.match(cliMsgSeg, /sdkMessageUuid\?: string \| null;/, 'CliMessageEvent 缺 sdkMessageUuid 透传字段');
  void sessionTypes;
});

// ── C 组：composer-edit-store 状态机（pinia 直测） ────────────────────────
console.log('=== P7 · C 组 composer-edit-store 状态机（TC02/TC03/TC04/TC10/TC11/TC13/TC18 渲染层面） ===');

type EditStoreModule = typeof import('../src/renderer/stores/composer-edit-store');
let editStoreMod: EditStoreModule | null | undefined;
async function loadEditStore(): Promise<EditStoreModule | null> {
  if (editStoreMod === undefined) {
    try {
      setActivePinia(createPinia());
      editStoreMod = await import('../src/renderer/stores/composer-edit-store');
    } catch { editStoreMod = null; }
  }
  return editStoreMod;
}
/** C 组每条检查前置：确保 pinia 已激活（useChatDraftStore/useComposerEditStore 依赖）。 */
async function ensurePinia(): Promise<void> {
  if (!getActivePinia()) setActivePinia(createPinia());
}

interface FakeMsg {
  id: string;
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
  processKind?: string | null;
  attachments?: Array<{ id: string }>;
  submittedProviderId?: string | null;
  submittedModelId?: string | null;
  submittedThinkingLevel?: string | null;
  submittedPermissionMode?: string | null;
  sdkMessageUuid?: string | null;
}
function fakeUserMsg(id: string, over: Partial<FakeMsg> = {}): FakeMsg {
  return { id, role: 'user', content: `原文-${id}`, ...over };
}
function fakeSession(id: string): never {
  return { id, providerOverride: null, modelOverride: null, thinkingLevel: null, permissionMode: null } as never;
}

await check('P7-C① P7-TC02/TC03/TC04（store 面）enterEdit：同 tick 写 editScopeKey 文本与原附件副本 + 回填提交配置快照 + 原草稿无损', async () => {
  await ensurePinia();
  const m = await loadEditStore();
  assert.ok(m, 'composer-edit-store 模块装载失败（未新建或语法错）');
  const draftStore = (await import('../src/renderer/stores/chat-draft-store')).useChatDraftStore();
  draftStore.setText('sess1', '草稿D0');
  draftStore.addAttachments('sess1', [{ id: 'DA0', filename: 'da0.txt', kind: 'file', sizeBytes: 1, status: 'draft' } as never]);
  const store = m.useComposerEditStore();
  const session = { id: 'sess1', providerOverride: 'P-cur', modelOverride: 'M-cur', thinkingLevel: 'low', permissionMode: 'default' } as never;
  const target = fakeUserMsg('u3', {
    attachments: [{ id: 'A1' }, { id: 'A2' }],
    submittedProviderId: 'P1',
    submittedModelId: 'M1',
    submittedThinkingLevel: 'high',
    submittedPermissionMode: 'plan',
    sdkMessageUuid: 'uuid-u3',
  }) as never;
  const r = store.enterEdit(session, target, { draftBusy: false });
  assert.ok(r.ok, `enterEdit 被拒：${JSON.stringify(r)}`);
  const edit = store.activeEdit('sess1');
  assert.ok(edit, '编辑态未建立');
  assert.equal(edit!.targetMessageId, 'u3');
  // 同 tick 写 editScopeKey 文本与原附件副本（TC03 回填面）。
  assert.equal(draftStore.getText(edit!.editScopeKey), '原文-u3', 'editScopeKey 文本未回填');
  const scopeAtts = draftStore.getAttachments(edit!.editScopeKey);
  assert.deepEqual(scopeAtts.map((a: { id: string }) => a.id), ['A1', 'A2'], '原附件副本未回填');
  // 原草稿完全不动（无损暂存）。
  assert.equal(draftStore.getText('sess1'), '草稿D0', '原草稿被污染（TC11 取消恢复面破坏）');
  assert.equal(draftStore.getAttachments('sess1').length, 1, '原草稿附件被污染');
  // 回填提交配置快照（TC04 工具栏三配置）。
  assert.deepEqual(
    [edit!.editConfig.providerOverride, edit!.editConfig.modelOverride, edit!.editConfig.thinkingLevel, edit!.editConfig.permissionMode],
    ['P1', 'M1', 'high', 'plan'],
    `editConfig 未回填提交快照：${JSON.stringify(edit!.editConfig)}`,
  );
  assert.equal(edit!.targetSdkMessageUuid, 'uuid-u3', 'targetSdkMessageUuid 未登记（D-06 三态面）');
  assert.deepEqual(edit!.originalAttachmentIds, ['A1', 'A2'], 'originalAttachmentIds 未登记（取消保护面）');
  store.cancelEdit('sess1');
  draftStore.discardDraft('sess1');
});

await check('P7-C② P7-TC13 老消息无快照：editConfig 回退当前工具栏（不置空不崩溃）', async () => {
  await ensurePinia();
  const m = await loadEditStore();
  assert.ok(m, 'composer-edit-store 模块装载失败');
  const store = m.useComposerEditStore();
  const session = { id: 'sess13', providerOverride: 'P-cur', modelOverride: 'M-cur', thinkingLevel: 'medium', permissionMode: 'acceptEdits' } as never;
  const r = store.enterEdit(session, fakeUserMsg('u-old', { submittedProviderId: null, submittedModelId: null, submittedThinkingLevel: null, submittedPermissionMode: null }) as never, { draftBusy: false });
  assert.ok(r.ok, 'enterEdit 应成功');
  const edit = store.activeEdit('sess13');
  assert.ok(edit, '编辑态未建立');
  assert.deepEqual(
    [edit!.editConfig.providerOverride, edit!.editConfig.modelOverride, edit!.editConfig.thinkingLevel, edit!.editConfig.permissionMode],
    ['P-cur', 'M-cur', 'medium', 'acceptEdits'],
    `无快照未回退当前工具栏：${JSON.stringify(edit!.editConfig)}`,
  );
  store.cancelEdit('sess13');
});

await check('P7-C③ P7-TC11 cancelEdit：仅删新上传临时附件（保原附件）、丢 editScopeKey、原草稿无损恢复', async () => {
  await ensurePinia();
  const m = await loadEditStore();
  assert.ok(m, 'composer-edit-store 模块装载失败');
  const draftStore = (await import('../src/renderer/stores/chat-draft-store')).useChatDraftStore();
  const store = m.useComposerEditStore();
  const removedDrafts: string[] = [];
  (globalThis as { window?: unknown }).window = { claudeLink: { removeDraftAttachment: async (_sid: string, attId: string) => { removedDrafts.push(attId); } } };
  const session = fakeSession('sess11');
  const target = fakeUserMsg('u-t', { attachments: [{ id: 'A_old' }] }) as never;
  store.enterEdit(session, target, { draftBusy: false });
  const edit = store.activeEdit('sess11')!;
  // 编辑态内：改动文本、新上传临时附件 T_new（原附件 A_old 保留）。
  draftStore.setText(edit.editScopeKey, '改动后的文本');
  draftStore.addAttachments(edit.editScopeKey, [{ id: 'T_new', filename: 't.txt', kind: 'file', sizeBytes: 1, status: 'draft' } as never]);
  store.cancelEdit('sess11');
  assert.deepEqual(removedDrafts, ['T_new'], `取消编辑清理面漂移：${JSON.stringify(removedDrafts)}（仅新上传附件可删，绝不动 A_old）`);
  assert.equal(store.activeEdit('sess11'), undefined, '编辑态未清除');
  assert.equal(draftStore.getText(edit.editScopeKey), '', 'editScopeKey 草稿未丢弃');
  delete (globalThis as { window?: unknown }).window;
});

await check('P7-C④ P7-TC10 finishEditSuccess：丢 scope 不删已提交附件 + markInvalid 置位', async () => {
  await ensurePinia();
  const m = await loadEditStore();
  assert.ok(m, 'composer-edit-store 模块装载失败');
  const draftStore = (await import('../src/renderer/stores/chat-draft-store')).useChatDraftStore();
  const store = m.useComposerEditStore();
  const removedDrafts: string[] = [];
  (globalThis as { window?: unknown }).window = { claudeLink: { removeDraftAttachment: async (_sid: string, attId: string) => { removedDrafts.push(attId); } } };
  const session = fakeSession('sess10');
  store.enterEdit(session, fakeUserMsg('u-x') as never, { draftBusy: false });
  const edit = store.activeEdit('sess10')!;
  draftStore.setText(edit.editScopeKey, '新文本');
  // 模拟提交：附件已在编辑 scope 中升格（已提交），finishEditSuccess 绝不删除。
  store.finishEditSuccess('sess10');
  assert.deepEqual(removedDrafts, [], 'finishEditSuccess 绝不调用 removeDraftAttachment（已提交附件面）');
  assert.equal(store.activeEdit('sess10'), undefined, '编辑态未清除');
  assert.equal(draftStore.getText(edit.editScopeKey), '', 'editScopeKey 草稿未丢弃');
  // markInvalid 置位面。
  store.enterEdit(session, fakeUserMsg('u-y') as never, { draftBusy: false });
  store.markInvalid('sess10');
  assert.equal(store.activeEdit('sess10')!.invalid, true, 'markInvalid 未置位');
  store.cancelEdit('sess10');
  delete (globalThis as { window?: unknown }).window;
});

await check('P7-C⑤ P7-TC18 draftBusy 拒绝进入编辑态并提示等待', async () => {
  await ensurePinia();
  const m = await loadEditStore();
  assert.ok(m, 'composer-edit-store 模块装载失败');
  const store = m.useComposerEditStore();
  const session = fakeSession('sess18');
  const r = store.enterEdit(session, fakeUserMsg('u-busy') as never, { draftBusy: true });
  assert.equal(r.ok, false, 'draftBusy 未拒绝（TC18 回归）');
  assert.ok(String(r.reason ?? '').includes('等待'), `拒绝未提示等待：${JSON.stringify(r)}`);
  assert.equal(store.activeEdit('sess18'), undefined, '拒绝后不得建立编辑态');
});

// ── C2 组：round-001 B5 批新增（R1-P2-11 ⑧ / R1-P3-07 / R1-P1-12 ⑥ store 面） ──
console.log('=== P7 · C2 组（round-001 B5）编辑态状态机新增行为 ===');

await check('P7-C⑥ R1-P2-11⑧ invalid 态点编辑新末条消息：enterEdit 成功切换目标 + 旧 scope 新增临时附件清理 + 原 stash 不动', async () => {
  await ensurePinia();
  const m = await loadEditStore();
  assert.ok(m, 'composer-edit-store 模块装载失败');
  const draftStore = (await import('../src/renderer/stores/chat-draft-store')).useChatDraftStore();
  const store = m.useComposerEditStore();
  const removedDrafts: string[] = [];
  (globalThis as { window?: unknown }).window = { claudeLink: { removeDraftAttachment: async (_sid: string, attId: string) => { removedDrafts.push(attId); } } };
  // 原草稿 stash。
  draftStore.setText('sess-swap', '草稿D0');
  const session = fakeSession('sess-swap');
  // 编辑 #2（含原附件 A2 与新上传 T2）。
  store.enterEdit(session, fakeUserMsg('u2', { attachments: [{ id: 'A2' }] }) as never, { draftBusy: false });
  const edit2 = store.activeEdit('sess-swap')!;
  draftStore.addAttachments(edit2.editScopeKey, [{ id: 'T2', filename: 't2.txt', kind: 'file', sizeBytes: 1, status: 'draft' } as never]);
  // 新消息 #3 落库 → invalid → 用户点 #3「编辑」。
  store.markInvalid('sess-swap');
  const r = store.enterEdit(session, fakeUserMsg('u3') as never, { draftBusy: false });
  assert.ok(r.ok, `invalid 态切换目标被拒：${JSON.stringify(r)}`);
  const edit3 = store.activeEdit('sess-swap');
  assert.ok(edit3, '切换后编辑态缺失');
  assert.equal(edit3!.targetMessageId, 'u3', `未切换到新目标：${edit3!.targetMessageId}`);
  assert.notEqual(edit3!.editScopeKey, edit2.editScopeKey, '未新建 editScopeKey');
  assert.equal(edit3!.invalid, false, '新编辑态不得继承 invalid');
  assert.equal(draftStore.getText(edit2.editScopeKey), '', '旧 editScopeKey 未丢弃');
  assert.deepEqual(removedDrafts, ['T2'], `旧 scope 新增临时附件未清理：${JSON.stringify(removedDrafts)}（仅 T2，绝不含 A2）`);
  assert.equal(draftStore.getText('sess-swap'), '草稿D0', 'sessionId 原暂存草稿被污染');
  store.cancelEdit('sess-swap');
  draftStore.discardDraft('sess-swap');
  delete (globalThis as { window?: unknown }).window;
});

await check('P7-C⑦ R1-P3-07 clearSession：删除会话终态清口（删编辑态 + 丢 editScopeKey，不动其他会话）', async () => {
  await ensurePinia();
  const m = await loadEditStore();
  assert.ok(m, 'composer-edit-store 模块装载失败');
  assert.ok(typeof m!.useComposerEditStore().clearSession === 'function', 'composer-edit-store 缺 clearSession action（R1-P3-07）');
  const draftStore = (await import('../src/renderer/stores/chat-draft-store')).useChatDraftStore();
  const store = m.useComposerEditStore();
  const session = fakeSession('sess-del');
  store.enterEdit(session, fakeUserMsg('u-del') as never, { draftBusy: false });
  const edit = store.activeEdit('sess-del')!;
  draftStore.setText(edit.editScopeKey, '编辑中文本');
  store.enterEdit(fakeSession('sess-keep'), fakeUserMsg('u-keep') as never, { draftBusy: false });
  store.clearSession('sess-del');
  assert.equal(store.activeEdit('sess-del'), undefined, 'clearSession 未删除编辑态');
  assert.equal(draftStore.getText(edit.editScopeKey), '', 'clearSession 未丢弃 editScopeKey 草稿');
  assert.ok(store.activeEdit('sess-keep'), 'clearSession 误伤其他会话编辑态');
  store.cancelEdit('sess-keep');
});

await check('P7-C⑧ R1-P1-12⑥ store 面：finishEditSuccess 退出编辑态且 sessionId 原暂存草稿 100% 保留', async () => {
  await ensurePinia();
  const m = await loadEditStore();
  assert.ok(m, 'composer-edit-store 模块装载失败');
  const draftStore = (await import('../src/renderer/stores/chat-draft-store')).useChatDraftStore();
  const store = m.useComposerEditStore();
  draftStore.setText('sess-fin', '原暂存草稿D0');
  draftStore.addAttachments('sess-fin', [{ id: 'DA0', filename: 'da0.txt', kind: 'file', sizeBytes: 1, status: 'draft' } as never]);
  const session = fakeSession('sess-fin');
  store.enterEdit(session, fakeUserMsg('u-fin') as never, { draftBusy: false });
  const edit = store.activeEdit('sess-fin')!;
  draftStore.setText(edit.editScopeKey, '编辑后的文本');
  store.finishEditSuccess('sess-fin');
  assert.equal(store.activeEdit('sess-fin'), undefined, 'finishEditSuccess 未退出编辑态');
  assert.equal(draftStore.getText('sess-fin'), '原暂存草稿D0', 'sessionId 原暂存草稿被销毁（R1-P1-12⑥ 回归）');
  assert.equal(draftStore.getAttachments('sess-fin').length, 1, 'sessionId 原暂存附件被销毁');
  assert.equal(draftStore.getText(edit.editScopeKey), '', 'editScopeKey 未丢弃');
  draftStore.discardDraft('sess-fin');
});

// ── D 组：结构契约（源码形态钉） ─────────────────────────────────────────
console.log('=== P7 · D 组 结构契约（TC01/TC05/TC09/TC12/TC14/TC15/TC16/TC17/TC19/TC20/TC21/TC22） ===');

await check('P7-D① P7-TC22（D-06 三态）ComposerEditBar disabled/tooltip 三态逐字 + 置于 .chat-composer 内 TurnTimer 之前（四索引链零碰撞）', () => {
  assert.ok(editBarSrc, 'ComposerEditBar.vue 未新建');
  assert.ok(editBarSrc.includes('data-testid="edit-rewind-submit-btn"'), '缺 edit-rewind-submit-btn');
  assert.ok(editBarSrc.includes('data-testid="edit-cancel-btn"'), '缺 edit-cancel-btn');
  assert.ok(editBarSrc.includes('正在编辑上一条消息'), '缺正常态左文案');
  assert.ok(editBarSrc.includes('对话 + 文件重置'), '缺文件重置钮文案');
  // D-06 tooltip 三态逐字。
  assert.ok(editBarSrc.includes('本轮无受追踪的文件改动（不含 Bash 命令改动）'), 'D-06 tooltip① 逐字漂移');
  assert.ok(editBarSrc.includes('该历史消息无文件检查点，仅支持对话重置'), 'D-06 tooltip② 逐字漂移');
  assert.ok(editBarSrc.includes('回滚本轮 Write/Edit/NotebookEdit 文件改动、重置对话并重发（不含 Bash 命令改动）'), 'D-06 tooltip③ 逐字漂移');
  assert.ok(editBarSrc.includes('hasTrackedFileChanges'), '缺 hasTrackedFileChanges 派生（D-06 禁钮面）');
  assert.ok(editBarSrc.includes('turnStartMessageId'), 'hasTrackedFileChanges 未按 turnStartMessageId 命中');
  // 失效态文案。
  assert.ok(editBarSrc.includes('这条消息已不是最后一条，发送将作为新消息'), '缺失效态文案');
  assert.ok(editBarSrc.includes('invalid'), 'ComposerEditBar 缺失效态分支');
  // 四索引链（regression-tests.ts:104&748 零碰撞）：ComposerEditBar 置于 .chat-composer 内、TurnTimer 之前。
  const pageComposer = chatPageSrc.indexOf('class="chat-composer"');
  const pageBar = chatPageSrc.indexOf('<ComposerEditBar');
  const pageTimer = chatPageSrc.indexOf('<TurnTimer');
  const pageList = chatPageSrc.indexOf('<AttachmentDraftList');
  const pageInput = chatPageSrc.indexOf('<ChatInput');
  assert.ok(pageBar > -1, 'ChatPage 未挂载 ComposerEditBar');
  assert.ok(pageBar > pageComposer, 'ComposerEditBar 必须在 .chat-composer 内');
  assert.ok(pageBar < pageTimer, `四索引链破坏：ComposerEditBar(${pageBar}) 必须在 TurnTimer(${pageTimer}) 之前`);
  assert.ok(pageTimer < pageList && pageList < pageInput, '四索引链 composer < TurnTimer < AttachmentDraftList < ChatInput 保持');
});

await check('P7-D② P7-TC01 MessageList lastEditableUserMessageId 反向扫描（排除 user:steer/exportMode/bridgeLocked）+ MessageBubble 编辑钮与占位（TC15 emit）', () => {
  assert.ok(messageListSrc.includes('lastEditableUserMessageId'), 'MessageList 缺 lastEditableUserMessageId');
  const scanIdx = messageListSrc.indexOf('lastEditableUserMessageId');
  const scanSeg = messageListSrc.slice(scanIdx, scanIdx + 900);
  assert.match(scanSeg, /reverse\(\)|length\s*-\s*1/, '未按反向扫描实现');
  assert.match(scanSeg, /user:steer/, '未排除 user:steer');
  assert.match(scanSeg, /exportMode/, '未排除 exportMode');
  assert.match(scanSeg, /bridgeLocked/, '未排除 bridgeLocked（TC14 前端面）');
  assert.ok(messageBubbleSrc.includes('data-testid="message-edit-btn"'), 'MessageBubble 缺 message-edit-btn');
  assert.ok(messageBubbleSrc.includes('data-testid="editing-below-hint"'), 'MessageBubble 缺 editing-below-hint');
  assert.ok(messageBubbleSrc.includes('正在下方编辑'), '缺占位文案');
  assert.ok(/emit\(['"]focusComposer['"]\)/.test(messageBubbleSrc), '占位未绑 focusComposer emit（TC15 面）');
  assert.ok(messageBubbleSrc.includes('canEdit'), 'MessageBubble 缺 canEdit prop');
  assert.ok(messageBubbleSrc.includes('isBeingEdited'), 'MessageBubble 缺 isBeingEdited prop');
});

await check('P7-D③ P7-TC05 载荷/返回类型（ipc.ts）+ 三处同步（ipc 常量/preload 双成员/web-bridge 表项）+ web 120s 超时', () => {
  assert.ok(ipcTypes.includes("CHAT_EDIT_LAST_USER_MESSAGE: 'chat:editLastUserMessage'"), 'ipc.ts 缺 CHAT_EDIT_LAST_USER_MESSAGE 常量');
  assert.ok(ipcTypes.includes('EditLastUserMessagePayload'), 'ipc.ts 缺 EditLastUserMessagePayload');
  assert.ok(ipcTypes.includes('EditLastUserMessageResult'), 'ipc.ts 缺 EditLastUserMessageResult');
  const payloadSeg = ipcTypes.slice(ipcTypes.indexOf('EditLastUserMessagePayload'), ipcTypes.indexOf('EditLastUserMessagePayload') + 1600);
  for (const f of ['targetMessageId', 'text', 'keptOriginalAttachmentIds', 'newDraftAttachmentIds', 'orderedAttachmentIds', 'workspaceMode', 'providerOverride', 'modelOverride', 'thinkingLevel', 'permissionMode', 'clientMessageId']) {
    assert.ok(payloadSeg.includes(f), `Payload 缺字段 ${f}`);
  }
  const resultSeg = ipcTypes.slice(ipcTypes.indexOf('EditLastUserMessageResult'), ipcTypes.indexOf('EditLastUserMessageResult') + 700);
  for (const code of ['TARGET_STALE', 'VALIDATION_FAILED', 'REWIND_FAILED', 'FORK_FAILED', 'SEND_FAILED']) {
    assert.ok(resultSeg.includes(`'${code}'`), `Result 错误码缺 ${code}`);
  }
  assert.match(preloadApi, /editLastUserMessage:\s*\(sessionId: string, payload: EditLastUserMessagePayload\)\s*=>\s*Promise<EditLastUserMessageResult>;/, 'preload 缺 editLastUserMessage 成员');
  assert.ok(webBridge.includes('editLastUserMessage: IPC_CHANNELS.CHAT_EDIT_LAST_USER_MESSAGE'), 'web-bridge 缺表项');
  assert.ok(webBridge.includes('[IPC_CHANNELS.CHAT_EDIT_LAST_USER_MESSAGE]: 120_000'), 'web 超时非 120_000（计划 §3.4-B）');
  const implIdx = preloadApi.indexOf('editLastUserMessage: (sessionId, payload)');
  assert.ok(implIdx > -1, 'preload 缺 editLastUserMessage 实现');
  assert.ok(preloadApi.slice(implIdx, implIdx + 200).includes('IPC_CHANNELS.CHAT_EDIT_LAST_USER_MESSAGE'), 'preload 实现未走 CHAT_EDIT_LAST_USER_MESSAGE');
});

await check('P7-D④ P7-TC09（T5/T4 铁律）rewindSessionFilesBeforeFork 空开流零 yield + 先 rewind 后 fork + truncateCliSessionForEdit upToMessageId', () => {
  const rewindSeg = topLevelFunction(sdkBackend, 'export async function rewindSessionFilesBeforeFork');
  assert.ok(rewindSeg, 'sdk-backend 缺 rewindSessionFilesBeforeFork 导出');
  assert.match(rewindSeg, /rewindFiles\(/, '未调 rewindFiles');
  assert.match(rewindSeg, /dryRun:\s*false/, '未按 dryRun:false 执行');
  assert.match(rewindSeg, /resume:\s*cliSessionId/, '未 resume 原 cliSessionId');
  assert.match(rewindSeg, /canRewind\s*===\s*true/, '未按 canRewind===true 判定成功');
  // finally 收口面：release() 解除挂起的空开流（= settle 语义：stdin EOF → CLI 干净退出，零 LLM）+ abort 兜底。
  assert.match(rewindSeg, /release\?\.\(\)/, 'finally 未解除挂起的空流（settle 语义）');
  assert.match(rewindSeg, /abortController\.abort\(\)/, 'finally 未 abort 收口短命控制进程');
  assert.match(rewindSeg, /enableFileCheckpointing:\s*true/, 'rewind 面未启 enableFileCheckpointing');
  const forkSeg = topLevelFunction(sdkBackend, 'export async function truncateCliSessionForEdit');
  assert.ok(forkSeg, 'sdk-backend 缺 truncateCliSessionForEdit 导出');
  assert.match(forkSeg, /forkSession\(/, 'truncateCliSessionForEdit 未调 sdk.forkSession');
  assert.match(forkSeg, /upToMessageId/, 'forkSession 未带 upToMessageId（T4 截断锚点）');
  // R1-P1-02（round-001 B5 批）撞钉同步 + A2（2026-12-05 七项计划 §3.1 #1）再同步：锚点定位已收敛到
  // resolveEditForkAnchor（getSessionMessages 活跃链核验 + 失效锚点自愈 + 成对 tool_result 前进），
  // resolvePrevAssistantUuidForEdit 降级为薄包装（原签名保留，返回 res?.upToMessageId ?? null）；
  // truncate 委托 resolveEditForkAnchor（切片反查/锚点核验语义原样承载）。
  const resolveSeg = topLevelFunction(sdkBackend, 'export async function resolvePrevAssistantUuidForEdit');
  assert.ok(resolveSeg, 'sdk-backend 缺 resolvePrevAssistantUuidForEdit 导出');
  assert.match(resolveSeg, /resolveEditForkAnchor\(/, 'resolvePrevAssistantUuidForEdit 薄包装未委托 resolveEditForkAnchor');
  assert.match(resolveSeg, /upToMessageId \?\? null/, '薄包装未按 res?.upToMessageId ?? null 回退 null');
  const anchorSeg = topLevelFunction(sdkBackend, 'export async function resolveEditForkAnchor');
  assert.ok(anchorSeg, 'sdk-backend 缺 resolveEditForkAnchor 导出（A2 主导出）');
  assert.match(anchorSeg, /getSessionMessages\(/, 'resolveEditForkAnchor 缺 getSessionMessages 活跃链核验（绝不盲信 DB 锚点）');
  assert.match(anchorSeg, /cutIdx - 1|cutIdx-1/, 'resolveEditForkAnchor 未按目标 user 节点切片反查（R1-P1-02 铁律）');
  assert.match(forkSeg, /resolveEditForkAnchor\(/, 'truncateCliSessionForEdit 未委托 resolveEditForkAnchor（R1-P1-02/A2）');
  assert.match(forkSeg, /newCliSessionId/, '缺 newCliSessionId 返回');
});

await check('P7-D⑤ killProcessAndWait 导出（优雅停稳）+ enableFileCheckpointing=true 仅生产 buildSdkOptions（probe 不注入）', () => {
  assert.match(sdkBackend, /export async function killProcessAndWait\(sessionId: string, reason: KillReason, mainWindow\?: BrowserWindow\): Promise<void>/, 'killProcessAndWait 签名漂移');
  const seg = topLevelFunction(sdkBackend, 'export async function killProcessAndWait');
  assert.match(seg, /killProcess\(/, 'killProcessAndWait 未调 killProcess');
  const prodIdx = sdkBackend.indexOf('function buildSdkOptions(');
  const probeIdx = sdkBackend.indexOf('buildProbeSdkOptions');
  assert.ok(prodIdx > -1 && probeIdx > -1, 'buildSdkOptions/buildProbeSdkOptions 提取失败');
  const prodSeg = sdkBackend.slice(prodIdx, prodIdx + 4200);
  assert.match(prodSeg, /enableFileCheckpointing\s*=\s*true|enableFileCheckpointing:\s*true/, '生产 buildSdkOptions 未启 enableFileCheckpointing=true');
  void probeIdx;
});

await check('P7-D⑥ uuid 透传：convertAssistantMessage 透传 sdkMsg.uuid → persistMessageParts 落库 sdk_message_uuid（每条 assistant 块）', () => {
  const convertSeg = topLevelFunction(sdkBackend, 'function convertAssistantMessage');
  assert.match(convertSeg, /sdkMsg\.uuid/, 'convertAssistantMessage 未透传 sdkMsg.uuid');
  const persistSeg = topLevelFunction(cliShared, 'export function persistMessageParts');
  assert.match(persistSeg, /sdkMessageUuid/, 'persistMessageParts 未落 sdk_message_uuid');
  const persistCliSeg = topLevelFunction(cliShared, 'export function persistCliEvent');
  assert.ok(persistCliSeg.includes('persistMessageParts'), 'persistCliEvent 未走 persistMessageParts');
  assert.match(sdkBackend, /export function toStreamingPrompt\(prompt: SdkPrompt, clientUuid\?: string\): StreamingPromptHandle/, 'toStreamingPrompt 签名漂移（R1-P0-01：须有 clientUuid 可选参）');
});

await check('P7-D⑦ P7-TC19/TC16/TC17（7 步预检顺序）CHAT_EDIT handler：预检先于一切破坏性操作 + D-06 后端守卫 + 零全局写', () => {
  assert.ok(ipcHandlers.includes('regInvokeHandler(IPC_CHANNELS.CHAT_EDIT_LAST_USER_MESSAGE'), 'ipc-handlers 未注册 CHAT_EDIT handler');
  // R1-P1-01（round-001 B5 批）撞钉同步：handler 全文（wrapper + editLastUserMessageCore），
  // 索引一律在剥注释文本上计算（注释里的步骤字面不得参与顺序断言）。
  const handlerCalls = stripComments(editHandlerBody);
  const firstKill = handlerCalls.indexOf('killProcessAndWait');
  const firstRewind = handlerCalls.indexOf('rewindSessionFilesBeforeFork');
  const firstFork = handlerCalls.indexOf('truncateCliSessionForEdit');
  const firstTruncate = handlerCalls.indexOf('truncateSessionMessagesFromRowid');
  const precheckIdx = handlerCalls.indexOf('getLastRealUserMessage');
  const targetStaleIdx = handlerCalls.indexOf('TARGET_STALE');
  assert.ok(precheckIdx > -1, 'handler 缺 getLastRealUserMessage 预检');
  assert.ok(targetStaleIdx > -1, '缺 TARGET_STALE 错误码');
  // R1-P2-16（round-001 B5 批）：原 if (idx > -1) 条件包裹改为无条件硬断言——删被测代码不得静默跳过判绿。
  assert.ok(firstKill > -1, 'handler 缺 killProcessAndWait 停稳调用');
  assert.ok(precheckIdx < firstKill, '预检（getLastRealUserMessage）必须先于 killProcessAndWait（TC16 零破坏）');
  assert.ok(targetStaleIdx < firstKill, 'TARGET_STALE 校验必须先于停稳');
  assert.ok(firstRewind > -1 && firstFork > -1, 'handler 缺 rewind/fork 调用');
  assert.ok(firstRewind < firstFork, 'T5 顺序铁律：rewindFiles 必须先于 forkSession');
  assert.ok(firstTruncate > -1, 'handler 缺 truncateSessionMessagesFromRowid 调用');
  assert.ok(firstRewind < firstTruncate, '先 rewind 后本地 SQLite 截断');
  assert.ok(handlerCalls.includes('hasCheckpointsFromRowid'), 'handler 预检缺 hasCheckpointsFromRowid（D-06 后端兜底）');
  // 绝不写全局默认（P3 唯一写点铁律）——剥注释后核调用面（注释里的「绝不调」字样不计数）。
  assert.ok(!handlerCalls.includes('recordLastUsedProviderModel'), 'P7 通道绝不允许调 recordLastUsedProviderModel（P3 唯一写点铁律）');
  assert.ok(!handlerCalls.includes('newlyMaterializedTransientSessions.delete'), 'P7 通道绝不消费 newlyMaterializedTransientSessions');
  assert.ok(editHandlerBody.includes('session_rewound'), '缺 session_rewound 广播（TC21 双端同步）');
  assert.ok(editHandlerBody.includes('SESSIONS_CHANGED'), '缺 SESSIONS_CHANGED upsert 广播');
});

await check('P7-D⑧ P7-TC20 失效降级：ChatPage markInvalid 监听 + Escape 绝不退出编辑态（TC12）', () => {
  assert.ok(chatPageSrc.includes('markInvalid'), 'ChatPage 缺 markInvalid 监听（TC20 失效降级面）');
  const escIdx = chatPageSrc.indexOf('function onGlobalKeydown');
  const escSeg = chatPageSrc.slice(escIdx, escIdx + 1600);
  assert.ok(escSeg.includes('activeEdit') || escSeg.includes('composerEdit'), 'onGlobalKeydown 未让位编辑态（TC12：Escape 绝不退出编辑态）');
});

await check('P7-D⑨ P7-TC14 后端只读守卫 + P7-TC16 预检三拒绝 + P7-TC17 rewind 失败即 REWIND_FAILED', () => {
  const handlerBody = stripComments(editHandlerBody);
  assert.ok(handlerBody.includes('bridgeBindingList'), 'handler 缺 bridgeBindingList 只读守卫（TC14 后端面）');
  assert.ok(handlerBody.includes('acquireChatSendLock'), 'handler 缺发送互斥锁（并发面）');
  assert.ok(handlerBody.includes('trim()'), 'handler 预检缺空文本校验');
  assert.ok(handlerBody.includes('VALIDATION_FAILED'), '缺 VALIDATION_FAILED 错误码');
  const rewindCallIdx = handlerBody.indexOf('rewindSessionFilesBeforeFork');
  // rewind 失败 → REWIND_FAILED 返回（fail helper 调用形态或字面 code 形态均可）。
  // 预检段的 REWIND_FAILED（D-06 无检查点守卫，合法前置）不计——取 rewind 调用之后的失败返回。
  const rewindFailAfter = handlerBody.slice(rewindCallIdx);
  const rewindFailRel = rewindFailAfter.indexOf("fail('REWIND_FAILED'") > -1
    ? rewindFailAfter.indexOf("fail('REWIND_FAILED'")
    : rewindFailAfter.indexOf("code: 'REWIND_FAILED'");
  assert.ok(rewindCallIdx > -1 && rewindFailRel > -1, 'rewind 失败未返回 REWIND_FAILED');
});

await check('P7-D⑩ P7-TC21 session_rewound 事件消费（use-chat 重拉消息 + 清流式累加器 + invalidateSummaries + loadSummaries）', () => {
  assert.ok(useChatSrc.includes('session_rewound'), 'use-chat 缺 session_rewound 消费');
  const rewIdx = useChatSrc.indexOf("'session_rewound'");
  // A4（2026-12-05）同步：session_rewound 分支新增撤回清理（clearProjectionMirrors +
  // clearAllBackgroundTasks——旧回合残留后台任务卡与驻留态一并清零）使块长于旧 1800 窗口
  //（loadSummaries 被推至 offset ~1788）。窗口放宽至 2100，四断言本体零弱化。
  const rewSeg = useChatSrc.slice(rewIdx, rewIdx + 2100);
  assert.match(rewSeg, /getSessionMessages|refreshActiveSession|loadMessages/, 'session_rewound 未重拉消息');
  assert.match(rewSeg, /clearStream|clearThinking|clearToolStream/, 'session_rewound 未清流式累加器');
  assert.ok(rewSeg.includes('loadSummaries'), 'session_rewound 未 loadSummaries 刷新 turn-diff');
  assert.ok(rewSeg.includes('invalidateSummaries'), 'session_rewound 未 invalidateSummaries');
});

await check('P7-D⑪ popExecute 快照落库（sdkMessageUuid + 4 提交配置列）+ CHAT_SEND 直发快照落库（无条件写同源 sdkMessageUuid，禁 attachmentIds 门控三元）', () => {
  const popSeg = topLevelFunction(queueEngine, 'async function popExecute');
  assert.ok(popSeg, 'popExecute 函数段提取失败');
  assert.match(popSeg, /sdkMessageUuid/, 'popExecute 未落 sdkMessageUuid');
  assert.ok(popSeg.includes('sdkMessageUuid: queueSdkMessageUuid'), 'popExecute 未无条件写 sdkMessageUuid: queueSdkMessageUuid（R1-P0-01 同源面）');
  for (const f of ['submittedProviderId', 'submittedModelId', 'submittedThinkingLevel', 'submittedPermissionMode']) {
    assert.ok(popSeg.includes(f), `popExecute 缺快照列 ${f}`);
  }
  // 提取面改走卷内既有 chatSendBody（sectionBetween 注册→CHAT_ABORT 全文，L113-117 同款）——
  // 固定 14000 字符窗被并行波次生产源码增长撑爆（sdkMessageUuid: directSdkMessageUuid 落库行
  // 距注册点 14791 字符，漏窗假红）；断言字面零改动，负向禁令扫描面覆盖全 handler（更严）。
  const sendBody = chatSendBody;
  assert.match(sendBody, /sdkMessageUuid/, 'CHAT_SEND 直发未落 sdkMessageUuid');
  // R1-P0-01（round-001 B5）：门控三元禁令 + 无条件写形态（纯文本/纯文件/带图一律同源落 payload.clientMessageId）。
  assert.ok(
    !/attachmentIds\.length > 0\s*\?[\s\S]{0,80}:\s*null/.test(sendBody),
    'CHAT_SEND 禁出现 attachmentIds.length > 0 ? ... : null 门控形态（R1-P0-01）',
  );
  assert.ok(
    sendBody.includes('sdkMessageUuid: directSdkMessageUuid'),
    'CHAT_SEND 直发须无条件写 sdkMessageUuid: directSdkMessageUuid（R1-P0-01）',
  );
});

await check('P7-D⑫ P7-TC10/TC04（ChatPage 面）编辑态接入 + 工具栏/选择器委托 composer-edit-store（不提前改 DB）', () => {
  assert.ok(chatPageSrc.includes('composerEditStore') || chatPageSrc.includes('composer-edit-store'), 'ChatPage 未接入 composer-edit-store');
  assert.ok(chatPageSrc.includes('editScopeKey') || chatPageSrc.includes('activeEdit'), 'ChatPage 缺 activeDraftScopeKey 切换面');
  assert.ok(sessionToolbarSrc.includes('editing'), 'SessionToolbar 缺 editing prop（编辑态队列钮隐藏）');
  assert.ok(providerSelectorSrc.includes('composerEditStore') || providerSelectorSrc.includes('composer-edit-store'), 'ProviderModelSelector 未委托编辑态 store');
  assert.ok(thinkingSelectorSrc.includes('composerEditStore') || thinkingSelectorSrc.includes('composer-edit-store'), 'ThinkingLevelSelector 未委托编辑态 store');
  // R1-P2-16（round-001 B5 批）：原 if 条件包裹改为无条件硬断言。
  assert.ok(providerSelectorSrc.includes('composerEditStore') || providerSelectorSrc.includes('composer-edit-store'), 'ProviderModelSelector 未委托编辑态 store');
  assert.ok(providerSelectorSrc.includes('patchEditConfig'), 'ProviderModelSelector 编辑态缺 patchEditConfig 写入面');
});

await check('P7-D⑬ P7-TC07（结构钉）ChatPage 编辑态提交走 editLastUserMessage IPC + payload 五要素组装', () => {
  assert.ok(chatPageSrc.includes('editLastUserMessage'), 'ChatPage 编辑提交未走 editLastUserMessage');
  const editSubmitIdx = chatPageSrc.indexOf('editLastUserMessage');
  const seg = chatPageSrc.slice(Math.max(0, editSubmitIdx - 3000), editSubmitIdx + 1800);
  for (const f of ['keptOriginalAttachmentIds', 'newDraftAttachmentIds', 'orderedAttachmentIds', 'workspaceMode', 'clientMessageId']) {
    assert.ok(seg.includes(f), `编辑提交 payload 缺 ${f}`);
  }
});

await check('P7-D⑭ D-06 前端面：enterEdit 非阻塞 loadSummaries 刷新 + 空草稿禁用面', () => {
  assert.ok(editStoreSrc.includes('loadSummaries'), 'composer-edit-store enterEdit 未触发 loadSummaries 刷新');
  assert.ok(editBarSrc.includes('disabled') || editBarSrc.includes(':disabled'), 'ComposerEditBar 缺 disabled 面');
});

await check('P7-D⑮ R2-FE-P3-04 源码面：session-store handleSessionsChanged delete 分支联动 clearSession + discardDraft（先于 startTransientSession），旧「活动命中」门控形态禁回归', () => {
  assert.ok(sessionStoreSrc, 'session-store.ts 读取失败');
  const seg = topLevelFunction(sessionStoreSrc, 'handleSessionsChanged(');
  assert.ok(seg, 'handleSessionsChanged 函数段提取失败');
  // 以去抖回调收口（}, 500);）为右界——避免顶层提取跨过后续方法误纳 deleteSession 等同类字面。
  const delIdx = seg.indexOf("if (kind === 'delete') {");
  assert.ok(delIdx > -1, "delete 分支缺无门控 if (kind === 'delete') 形态（R2-FE-P3-04）");
  const cbEnd = seg.indexOf('}, 500);', delIdx);
  assert.ok(cbEnd > -1, 'handleSessionsChanged 去抖回调收口形态漂移');
  const delSeg = seg.slice(delIdx, cbEnd);
  assert.ok(delSeg.includes('useComposerEditStore().clearSession(sessionId);'), 'delete 分支缺 clearSession 联动（编辑态 + editScopeKey 草稿桶残留泄漏）');
  assert.ok(delSeg.includes('useChatDraftStore().discardDraft(sessionId);'), 'delete 分支缺 discardDraft 联动（sessionId 原草稿桶残留泄漏）');
  const clearIdx = delSeg.indexOf('useComposerEditStore().clearSession(sessionId);');
  const discardIdx = delSeg.indexOf('useChatDraftStore().discardDraft(sessionId);');
  const transientIdx = delSeg.indexOf('this.startTransientSession()');
  assert.ok(discardIdx > clearIdx, 'clearSession 必须先于 discardDraft（同一清理面稳定序）');
  assert.ok(clearIdx > -1 && transientIdx > -1 && clearIdx < transientIdx, 'delete 分支本地清理必须先于 startTransientSession 切回暂态');
  // 修复前形态禁回归：kind === 'delete' && this.activeSession?.id === sessionId（500ms 窗内切走即漏清）。
  assert.ok(
    !seg.includes("kind === 'delete' && this.activeSession?.id === sessionId"),
    'delete 分支回归旧「活动命中」门控（R2-FE-P3-04 修复前形态——切走即漏清死会话编辑态/草稿）',
  );
});

// ══════════════════════════════════════════════════════════════════════════
// E 组：round-001 B5 批新增（R1-P0-01 / P1-01 / P1-02 / P1-08 / P1-12 / P2-07 /
// P2-11 / P2-12 / P2-13 / P3-07 / NOTE-02 / P2-15 / P2-16）—— 源码禁令断言 +
// 真运行时行为验证（真实注册链 + 真实 repo + 假 SDK seam）。
// ══════════════════════════════════════════════════════════════════════════
console.log('=== P7 · E 组（round-001 B5）真行为验证 ===');

await check('P7-E① R1-P0-01 行为：toStreamingPrompt("hello", fixedUuid) 首帧 uuid === fixedUuid；无参回退 RFC 4122 随机 uuid（真模块直调）', async () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const sdkBackendMod = require('../src/main/modules/sdk-backend.ts');
  const fixedUuid = 'a1b2c3d4-e5f6-4a1b-8c2d-9e0f1a2b3c4d';
  // 显式 clientUuid：首帧必须原样携带（宿主落库 sdk_message_uuid 同源锚点）。
  const handle1 = sdkBackendMod.toStreamingPrompt('hello', fixedUuid);
  const it1 = handle1.iterable[Symbol.asyncIterator]();
  const first1 = await it1.next();
  assert.ok(!first1.done, '首帧缺失');
  assert.equal((first1.value as { uuid?: string }).uuid, fixedUuid, `首帧 uuid 漂移：${String((first1.value as { uuid?: string }).uuid)}`);
  handle1.settle();
  // 无 clientUuid：回退随机 RFC 4122（不存在 uuid 缺失形态）。
  const handle2 = sdkBackendMod.toStreamingPrompt('hello2');
  const it2 = handle2.iterable[Symbol.asyncIterator]();
  const first2 = await it2.next();
  assert.match(
    String((first2.value as { uuid?: string }).uuid ?? ''),
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    '无参 uuid 非 RFC 4122',
  );
  handle2.settle();
});

await check('P7-E② R1-P0-01 三入口同源透传：CHAT_SEND/CHAT_EDIT spawnForChat 与 popExecute spawnForTask 携带 userMessageUuid + runQuery 注入 toStreamingPrompt + SpawnOptions 面新字段', () => {
  // ① CHAT_SEND 常规路径：directSdkMessageUuid 无条件取 payload.clientMessageId + spawn 透传。
  assert.ok(
    /const directSdkMessageUuid = \(payload\.clientMessageId as string \| undefined\) \?\? null/.test(chatSendBody),
    'CHAT_SEND directSdkMessageUuid 未改为无条件取 payload.clientMessageId（R1-P0-01）',
  );
  assert.ok(chatSendBody.includes('userMessageUuid: directSdkMessageUuid'), 'CHAT_SEND spawnForChat 未透传 userMessageUuid（R1-P0-01）');
  // ② CHAT_EDIT 步骤 7：spawnForChat 透传 payload.clientMessageId。
  assert.ok(editHandlerBody.includes('userMessageUuid: payload.clientMessageId'), 'CHAT_EDIT 步骤 7 spawnForChat 未透传 userMessageUuid（R1-P0-01）');
  // ③ popExecute：spawnForTask 透传 clientMessageId（后台驻留复用流已带 uuid，此为非驻留常规出队面）。
  const popSeg = topLevelFunction(queueEngine, 'async function popExecute');
  assert.ok(popSeg.includes('userMessageUuid: clientMessageId'), 'popExecute spawnForTask 未透传 userMessageUuid: clientMessageId（R1-P0-01）');
  // ④ runQuery：toStreamingPrompt 注入 opts.userMessageUuid。
  assert.match(
    sdkBackend,
    /toStreamingPrompt\(prompt, opts\.userMessageUuid\)/,
    'runQuery 未把 opts.userMessageUuid 注入 toStreamingPrompt（R1-P0-01）',
  );
  // ⑤ SpawnOptions 面新增可选 userMessageUuid?: string（cli-shared 或 sdk-backend SdkSpawnOptions 扩展面）。
  assert.ok(
    cliShared.includes('userMessageUuid?: string') || sdkBackend.includes('userMessageUuid?: string'),
    'SpawnOptions/SdkSpawnOptions 面缺 userMessageUuid?: string（R1-P0-01）',
  );
  // ⑥ 全仓禁令：uuid 落库段禁 attachmentIds.length > 0 三元门控（CHAT_SEND 段已查，此处全 handler 复查）。
  assert.ok(
    !/attachmentIds\.length > 0\s*\?[\s\S]{0,80}:\s*null/.test(chatSendBody),
    'CHAT_SEND uuid 落库禁 attachmentIds 门控三元（R1-P0-01）',
  );
});

await check('P7-E③ R1-P1-01 后端加锁/强杀 + 前端 draftBusy：禁 getActiveProcess 入口拦截、全 7 步持锁、killProcessAndWaitForEdit 零定时器泄漏 + 超时强杀、禁 draftBusy: sending.value', () => {
  // ① 入口禁 getActiveProcess 拦截（运行中编辑由步骤 2 自动停稳承接）。
  assert.ok(
    !editHandlerBody.includes('isChatSendLocked(sessionId) || getActiveProcess(sessionId)'),
    'CHAT_EDIT 入口仍以 getActiveProcess 拦截运行中编辑（R1-P1-01）',
  );
  // ② 全 7 步持锁：acquireChatSendLock 前置于目标核验（getLastRealUserMessage）之前，finally 统一释放；
  //    步骤 7 不得重复加锁。
  const lockIdx = editHandlerBody.indexOf('acquireChatSendLock(sessionId)');
  const targetCheckIdx = editHandlerBody.indexOf('getLastRealUserMessage');
  // CRLF 容忍：release 形态用 \s* 跨行匹配（仓内文件为 CRLF 行尾）。
  const finallyReleaseIdx = editHandlerBody.search(/finally \{\s*releaseChatSendLock\(sessionId\);/);
  assert.ok(lockIdx > -1, 'CHAT_EDIT 缺入口 acquireChatSendLock');
  assert.ok(targetCheckIdx > -1, 'CHAT_EDIT 缺目标核验');
  assert.ok(lockIdx < targetCheckIdx, 'acquireChatSendLock 必须前置于步骤 1 目标核验之前（全 7 步持锁）');
  assert.ok(finallyReleaseIdx > -1, 'CHAT_EDIT 缺外层 finally 统一 releaseChatSendLock');
  const step7Anchor = editHandlerBody.indexOf('── 步骤 7');
  assert.ok(step7Anchor > -1, 'CHAT_EDIT 缺步骤 7 锚点');
  assert.equal(
    editHandlerBody.slice(step7Anchor).includes('acquireChatSendLock(sessionId)'),
    false,
    '步骤 7 不得重复 acquireChatSendLock（R1-P1-01 全 7 步持锁）',
  );
  // ③ killProcessAndWaitForEdit：定时器零泄漏（无条件 clearInterval/clearTimeout）+ 超时未停稳主动强杀。
  const killEditSeg = topLevelFunction(sdkBackend, 'export async function killProcessAndWaitForEdit');
  assert.ok(killEditSeg, 'killProcessAndWaitForEdit 函数段提取失败');
  assert.match(killEditSeg, /clearInterval\(poll\)/, 'killProcessAndWaitForEdit 缺无条件 clearInterval(poll)（R1-P1-01 泄漏面）');
  assert.match(killEditSeg, /clearTimeout\(timeoutTimer\)/, 'killProcessAndWaitForEdit 缺无条件 clearTimeout(timeoutTimer)（R1-P1-01 泄漏面）');
  assert.match(
    killEditSeg,
    /entries\.get\(sessionId\) === entry[\s\S]*forceKill/,
    '停稳超时后 entries 仍持本 entry 必须主动 forceKill/强杀（R1-P1-01 顽固进程闯入步骤 3/7）',
  );
  // ④ 前端：enterEditMode 绝不传 sending.value 当 draftBusy；attachmentStagingCount 在场并参与 draftBusy。
  assert.ok(chatPageSrc.includes('attachmentStagingCount'), 'ChatPage 缺 attachmentStagingCount 暂存计数（R1-P1-01）');
  assert.ok(
    !chatPageSrc.includes('draftBusy: sending.value'),
    'ChatPage enterEditMode 禁传 draftBusy: sending.value（R1-P1-01：与 sending 解耦）',
  );
  assert.match(
    chatPageSrc,
    /attachmentStagingCount\.value > 0 \|\| sendInflight \|\| editSubmitInflight/,
    'enterEditMode draftBusy 形态漂移（须 attachmentStagingCount.value > 0 || sendInflight || editSubmitInflight）',
  );
});

await check('P7-E④ R1-P1-02 行为：resolvePrevAssistantUuidForEdit 对 [u1,a1a,a1b,u2,a2] 严格返回 a1b.uuid（绝不选 a2）+ truncateCliSessionForEdit 兜底 upToMessageId（真模块 + 假 sdk seam）', async () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const sdkBackendMod = require('../src/main/modules/sdk-backend.ts');
  assert.ok(typeof sdkBackendMod.resolvePrevAssistantUuidForEdit === 'function', 'sdk-backend 缺 resolvePrevAssistantUuidForEdit 导出（R1-P1-02）');
  const cli = 'cli-e4';
  fakeSdkSessions.set(cli, [
    { type: 'user', uuid: 'u1' },
    { type: 'assistant', uuid: 'a1a' },
    { type: 'assistant', uuid: 'a1b' },
    { type: 'user', uuid: 'u2' },
    { type: 'assistant', uuid: 'a2' },
  ]);
  // ① 显式 targetUserUuid=u2 → a1b。
  const r1 = await sdkBackendMod.resolvePrevAssistantUuidForEdit(cli, null, null, 'u2');
  assert.equal(r1, 'a1b', `兜底反查漂移：${String(r1)}（绝不能是被撤回第 N 轮自身 a2）`);
  // ② legacy 无 targetUserUuid → 切片末位 user 之前反查 → 同样 a1b。
  const r2 = await sdkBackendMod.resolvePrevAssistantUuidForEdit(cli, null, null, undefined);
  assert.equal(r2, 'a1b', `无 targetUserUuid 兜底漂移：${String(r2)}`);
  // ③ 编辑首条（目标前无 assistant）→ null。
  const r3 = await sdkBackendMod.resolvePrevAssistantUuidForEdit(cli, null, null, 'u1');
  assert.equal(r3, null, `首条编辑兜底应返 null：${String(r3)}`);
  // ④ DB 锚点在场且真实存在于 transcript → 直采 dbPrevUuid（不反查）；A2 再同步（计划 §3.1 #1）：
  //   原 'db-anchor' 不在 fakeSdkSessions 中——A2 严禁盲信不存在于当前 CLI 会话的 DB 锚点。
  //   拆分为两项：④a 有效锚点（真实存在且在切点前）直采 + 成对 tool_result 前进；④b 过期锚点自愈。
  // ④a dbPrevUuid='a1b' 真实存在于链中且在 u2 之前 → 采信；链尾追加成对 tool_result 验证前进。
  fakeSdkSessions.set(cli, [
    { type: 'user', uuid: 'u1' },
    { type: 'assistant', uuid: 'a1a' },
    { type: 'assistant', uuid: 'a1b' },
    { type: 'user', uuid: 'u2' },
    { type: 'assistant', uuid: 'a2' },
    { type: 'user', uuid: 'u2-tr', message: { content: [{ type: 'tool_result', tool_use_id: 'tu-e4' }] } },
    { type: 'user', uuid: 'u3' },
  ]);
  const r4 = await sdkBackendMod.resolvePrevAssistantUuidForEdit(cli, null, 'a1b', 'u2');
  assert.equal(r4, 'a1b', `有效 DB 锚点未直采：${String(r4)}`);
  // ④a-2 成对 tool_result 前进：锚点 a2（tool_use 帧后紧随 u2-tr tool_result）→ upTo 前进到 u2-tr。
  const r4b = await sdkBackendMod.resolvePrevAssistantUuidForEdit(cli, null, 'a2', 'u3');
  assert.equal(r4b, 'u2-tr', `成对 tool_result 未被前进吸收：${String(r4b)}`);
  // ④b 过期脏锚点（'stale-db-anchor' 不在 transcript 中）→ 自愈回落 a1b（绝不盲信不存在于当前 CLI 会话的 DB 锚点）。
  const r4c = await sdkBackendMod.resolvePrevAssistantUuidForEdit(cli, null, 'stale-db-anchor', 'u2');
  assert.equal(r4c, 'a1b', `过期脏锚点未自愈回落：${String(r4c)}`);
  // 恢复原 5 行链（④a 扩展的 u2-tr/u3 行只服务 ④a 断言——⑤ legacy 兜底语义以原链为准）。
  fakeSdkSessions.set(cli, [
    { type: 'user', uuid: 'u1' },
    { type: 'assistant', uuid: 'a1a' },
    { type: 'assistant', uuid: 'a1b' },
    { type: 'user', uuid: 'u2' },
    { type: 'assistant', uuid: 'a2' },
  ]);
  // ⑤ truncateCliSessionForEdit 端到端：dbPrevUuid=null → forkSession upToMessageId === 'a1b'。
  const forkRes = await sdkBackendMod.truncateCliSessionForEdit('s-e4', cli, null, null);
  assert.ok(forkRes.ok, `truncate 端到端失败：${JSON.stringify(forkRes)}`);
  const lastFork = fakeSdkCalls.fork[fakeSdkCalls.fork.length - 1];
  assert.equal(lastFork.upToMessageId, 'a1b', `fork upToMessageId 漂移：${String(lastFork.upToMessageId)}（T4 铁律 + R1-P1-02）`);
  // ⑥ 反例：目标前无 assistant → ok:false（调用方 FORK_FAILED）。
  fakeSdkSessions.set('cli-e4-empty', [{ type: 'user', uuid: 'u-only' }]);
  const forkRes2 = await sdkBackendMod.truncateCliSessionForEdit('s-e4', 'cli-e4-empty', null, null);
  assert.equal(forkRes2.ok, false, '目标前无 assistant 必须返 ok:false');
  // A2：truncate 成功面返回体含 uuidMap 字段（映射为空也不阻断本次编辑——fake 环境无磁盘 .jsonl，回退推导空）。
  assert.ok(forkRes.ok && typeof (forkRes as { uuidMap?: Record<string, string> }).uuidMap === 'object', 'truncate 成功返回体缺 uuidMap（A2 步骤 5 重映射事实源）');
  fakeSdkSessions.delete(cli);
  fakeSdkSessions.delete('cli-e4-empty');
});

await check('P7-E④b R2-BE-P1-01 行为：兜底反查（dbPrevUuid=null,targetUserUuid=null）严格跳过纯 tool_result user 节点——[u1,a1,u2(文本),a2(tool_use),u2_tr(tool_result),a2_final] 必返 a1，绝不命中被撤回轮自身 assistant', async () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const sdkBackendMod = require('../src/main/modules/sdk-backend.ts');
  const cli = 'cli-e4b';
  // 工具回合回传帧：content 为全 tool_result 块数组的 user 节点（isToolResultOnlyUserSessionMessage 命中面）；
  // u2 为普通文本 user（content 缺省 → 字符串型 content 路径），绝不得被误过滤。
  fakeSdkSessions.set(cli, [
    { type: 'user', uuid: 'u1' },
    { type: 'assistant', uuid: 'a1' },
    { type: 'user', uuid: 'u2' },
    { type: 'assistant', uuid: 'a2-tool' },
    { type: 'user', uuid: 'u2-tr', message: { content: [{ type: 'tool_result', tool_use_id: 'tu-e4b' }] } },
    { type: 'assistant', uuid: 'a2-final' },
  ]);
  // 老会话兜底路径：DB 锚点 null + targetUserUuid null → 必须落在 u2（文本 user）之前反查 → a1。
  const r = await sdkBackendMod.resolvePrevAssistantUuidForEdit(cli, null, null, undefined);
  assert.equal(r, 'a1', `兜底反查未跳过 tool_result 回传帧：${String(r)}（修复前形态命中第 N 轮自身 a2-tool，slice(0,cutIdx) 切走全部历史误报 FORK_FAILED）`);
  // 反向钉：结果绝不落入被撤回第 N 轮自身 assistant（tool_use 帧 a2-tool / 收口帧 a2-final）。
  assert.notEqual(r, 'a2-tool', '兜底反查命中被撤回轮 tool_use assistant（R2-BE-P1-01 修复前形态）');
  assert.notEqual(r, 'a2-final', '兜底反查命中被撤回轮收口 assistant');
  fakeSdkSessions.delete(cli);
});

await check('P7-E④c R2-BE-P1-02 源码面：CHAT_EDIT 步骤 2 按 rewind+cliSessionId 条件传 { skipTreeKill: true } + sdk-backend 树杀门控 !opts?.skipTreeKill 收紧 + killProcessAndWaitForEdit 透传签名', () => {
  // ① 调用点：步骤 2 的 killProcessAndWaitForEdit 调用段含条件三元（逐字形态钉）。
  const killCallIdx = editHandlerBody.indexOf('await killProcessAndWaitForEdit(');
  assert.ok(killCallIdx > -1, 'CHAT_EDIT 缺步骤 2 killProcessAndWaitForEdit 调用');
  const callCloseIdx = editHandlerBody.indexOf(');', killCallIdx);
  const callSeg = editHandlerBody.slice(killCallIdx, callCloseIdx);
  assert.ok(
    callSeg.includes("payload.workspaceMode === 'rewind' && Boolean(session.cliSessionId) ? { skipTreeKill: true } : undefined"),
    '步骤 2 未按 workspaceMode===\'rewind\' && session.cliSessionId 条件传 { skipTreeKill: true }（R2-BE-P1-02）',
  );
  // ② sdk-backend killProcess 树杀派发：!opts?.skipTreeKill 外层门控收紧
  //（修复前形态：if (TREE_KILL_REASONS.includes(reason) && !entries.has(sessionId)) 无条件嵌套体）。
  const killProcSeg = topLevelFunction(sdkBackend, 'export function killProcess');
  assert.ok(killProcSeg, 'killProcess 函数段提取失败');
  assert.match(
    killProcSeg,
    /if \(!opts\?\.skipTreeKill\) \{ if \(TREE_KILL_REASONS\.includes\(reason\) && !entries\.has\(sessionId\)\) \{/,
    'killProcess 树杀派发缺 !opts?.skipTreeKill 外层门控（R2-BE-P1-02——自派树杀会误杀步骤 3 rewind 短命控制进程）',
  );
  // ③ 透传面：killProcessAndWaitForEdit 签名收 opts 并转发 killProcess 第四参。
  const killEditSeg2 = topLevelFunction(sdkBackend, 'export async function killProcessAndWaitForEdit');
  assert.ok(killEditSeg2, 'killProcessAndWaitForEdit 函数段提取失败');
  assert.ok(killEditSeg2.includes('opts?: { skipTreeKill?: boolean }'), 'killProcessAndWaitForEdit 签名缺 opts?: { skipTreeKill?: boolean }（R2-BE-P1-02）');
  assert.ok(killEditSeg2.includes('killProcess(sessionId, reason, mainWindow, opts)'), 'killProcessAndWaitForEdit 未把 opts 透传 killProcess（R2-BE-P1-02）');
});

await check('P7-E⑤ R1-P1-08 源码面：步骤 1 预检含附件去重（orderedSet）、逐一磁盘 stat 非空校验、validateSendBudget + 30MB 图片编码预算，且全部先于破坏性操作', () => {
  // 去重：orderedSet.size === orderedIds.length && orderedSet.size === union.size。
  assert.match(
    editHandlerBody,
    /orderedSet\.size !== orderedIds\.length \|\| orderedSet\.size !== union\.size/,
    '步骤 1 预检缺 orderedSet 去重校验（R1-P1-08）',
  );
  // 逐一磁盘 stat + 0 字节拒绝。
  assert.match(editHandlerBody, /await fsp\.stat\(/, '步骤 1 预检缺逐一 fsp.stat 磁盘可读校验（R1-P1-08）');
  assert.match(editHandlerBody, /st\.size === 0/, '步骤 1 预检缺 0 字节附件拒绝（R1-P1-08）');
  // 真实字节数预算：validateSendBudget + MAX_ENCODED_IMAGE_REQUEST_BYTES。
  assert.match(editHandlerBody, /validateSendBudget\(/, '步骤 1 预检缺 validateSendBudget（R1-P1-08）');
  assert.match(editHandlerBody, /MAX_ENCODED_IMAGE_REQUEST_BYTES/, '步骤 1 预检缺 30MB 图片编码预算预检（R1-P1-08）');
  // 顺序：预检（stat 校验段）先于 kill/rewind/fork/truncate（剥注释计算——注释里的步骤字面不参与）。
  const handlerStripped = stripComments(editHandlerBody);
  const statIdx = handlerStripped.indexOf('await fsp.stat(');
  const killIdx = handlerStripped.indexOf('killProcessAndWait');
  const rewindIdx = handlerStripped.indexOf('rewindSessionFilesBeforeFork');
  const forkIdx = handlerStripped.indexOf('truncateCliSessionForEdit');
  const truncateIdx = handlerStripped.indexOf('truncateSessionMessagesFromRowid');
  assert.ok(statIdx > -1 && killIdx > -1 && statIdx < killIdx, '磁盘预检必须先于步骤 2 停稳（删库前拦截）');
  assert.ok(rewindIdx > -1 && statIdx < rewindIdx, '磁盘预检必须先于 rewindFiles');
  assert.ok(forkIdx > -1 && statIdx < forkIdx, '磁盘预检必须先于 forkSession');
  assert.ok(truncateIdx > -1 && statIdx < truncateIdx, '磁盘预检必须先于本地 SQLite 截断');
});

await check('P7-E⑥ R1-P1-07 源码面：步骤 7 spawnForChat 全部取 latestSession，禁 payload.* ?? session.* 吞 null', () => {
  const step7Seg = editHandlerBody.slice(editHandlerBody.indexOf('── 步骤 7'));
  assert.ok(step7Seg.length > 0, '步骤 7 段提取失败');
  assert.ok(
    !step7Seg.includes('payload.permissionMode ?? session.permissionMode'),
    '步骤 7 禁 payload.permissionMode ?? session.permissionMode（R1-P1-07 吞显式 null）',
  );
  assert.ok(
    !step7Seg.includes('payload.thinkingLevel ?? session.thinkingLevel'),
    '步骤 7 禁 payload.thinkingLevel ?? session.thinkingLevel（R1-P1-07）',
  );
  assert.ok(
    !step7Seg.includes('payload.modelOverride ?? session.modelOverride') && !step7Seg.includes('payload.providerOverride ?? session.providerOverride'),
    '步骤 7 禁 payload.* ?? session.* 回落旧快照（R1-P1-07）',
  );
  assert.ok(step7Seg.includes('latestSession'), '步骤 7 未使用步骤 5 更新后的 latestSession（R1-P1-07）');
});

await check('P7-E⑦ R1-P1-12 源码面：invalid 降级发送三步收口（editConfig 写回 + 原附件克隆 + finishEditSuccess 保留 stash，绝不 clearAfterAccepted）+ use-chat editScopeKey 优先', () => {
  // ① handleEditRouteSend invalid 分支存在且完成 ①②③。
  assert.match(
    chatPageSrc,
    /async function handleEditRouteSend[\s\S]{0,300}edit\.invalid/,
    'handleEditRouteSend 缺 invalid 降级分支',
  );
  const invalidSendSeg = chatPageSrc.slice(chatPageSrc.indexOf('async function handleEditRouteSend'));
  assert.match(invalidSendSeg, /setActiveSession(ProviderModel|PermissionMode|ThinkingLevel)/, 'invalid 降级缺 editConfig 写回 sessionStore.setActiveSession*（R1-P1-12①）');
  assert.match(invalidSendSeg, /cloneMessageAttachments/, 'invalid 降级缺原消息固有附件克隆（R1-P1-12②）');
  assert.match(invalidSendSeg, /fromInvalidEdit/, 'invalid 降级发送未携带 fromInvalidEdit 标记（R1-P1-12③）');
  // ② handleSend ok 分支：fromInvalidEdit → finishEditSuccess；else 才 clearAfterAccepted（正常路径）。
  // （剥注释匹配——注释里的禁令字面不参与形态断言。）
  const handleSendSeg = stripComments(chatPageSrc.slice(chatPageSrc.indexOf('async function handleSend')));
  assert.match(handleSendSeg, /fromInvalidEdit/, 'handleSend 缺 fromInvalidEdit 分支（R1-P1-12③）');
  assert.match(
    handleSendSeg,
    /if \(opts\??\.fromInvalidEdit\) \{[\s\S]{0,200}composerEditStore\.finishEditSuccess\(sessionId\);[\s\S]{0,80}\} else \{[\s\S]{0,80}draftStore\.clearAfterAccepted\(sessionId\)/,
    'handleSend ok 分支形态漂移：fromInvalidEdit 必须走 finishEditSuccess（保留 sessionId stash），仅正常路径 else 走 clearAfterAccepted（R1-P1-12③）',
  );
  // ③ use-chat 乐观渲染附件优先读当前 editScopeKey。
  assert.match(
    useChatSrc,
    /activeEdit\(sessionId\)\?\.editScopeKey \?\? sessionId/,
    'use-chat 乐观渲染附件未优先读取当前 editScopeKey（R1-P1-12）',
  );
});

await check('P7-E⑦b R2-FE-P1-01 源码面：handleEditRouteSend invalid 分支四连互斥入口 + ensureWorkspace/buildPayload 前置校验 + await 后双漂移守卫（漂移→cloneRes.created 全量清理、零 draftStore 写零 handleSend）+ preparing 标志 finally 归零', () => {
  const seg = topLevelFunction(chatPageSrc, 'async function handleEditRouteSend');
  assert.ok(seg, 'handleEditRouteSend 函数段提取失败');
  const stripped = stripComments(seg);
  // ① 模块级独立在途标志 + 入口四连互斥早退（sendInflight/editSubmitInflight/invalidSendPreparing/bridgeLocked）。
  assert.ok(chatPageSrc.includes('let invalidSendPreparing = false;'), '缺模块级 invalidSendPreparing 独立在途标志（R2-FE-P1-01②）');
  const mutexLiteral = 'if (sendInflight || editSubmitInflight || invalidSendPreparing || bridgeLocked.value) return;';
  assert.ok(stripped.includes(mutexLiteral), 'invalid 分支缺四连互斥入口早退（R2-FE-P1-01①）');
  // ② 前置校验顺序：互斥早退 → ensureWorkspace → buildPayload → 置位（置位先于首个 await）。
  const mutexIdx = stripped.indexOf(mutexLiteral);
  const wsIdx = stripped.indexOf('if (!ensureWorkspace()) return;');
  const bpIdx = stripped.indexOf('if (!buildPayload()) return;');
  const flagIdx = stripped.indexOf('invalidSendPreparing = true;');
  assert.ok(wsIdx > -1, 'invalid 分支缺 ensureWorkspace() 前置校验（未选工作空间早退）');
  assert.ok(bpIdx > -1, 'invalid 分支缺 buildPayload() 前置校验（空草稿早退）');
  assert.ok(flagIdx > -1, 'invalid 分支缺 invalidSendPreparing 置位');
  assert.ok(mutexIdx < wsIdx && wsIdx < bpIdx && bpIdx < flagIdx, '互斥早退 → ensureWorkspace → buildPayload → 置位 顺序破坏（R2-FE-P1-01①）');
  assert.match(stripped, /finally \{\s*invalidSendPreparing = false;/, 'invalidSendPreparing 未在 finally 归零（任何早退/异常路径标志必归零——R2-FE-P1-01②）');
  // ③ preparing 窗口并入 enterEditMode draftBusy 真值面（准备期间禁止再入编辑态）。
  assert.ok(
    chatPageSrc.includes('const draftBusy = attachmentStagingCount.value > 0 || sendInflight || editSubmitInflight || invalidSendPreparing;'),
    'invalidSendPreparing 未并入 enterEditMode draftBusy 真值面（准备窗口可再入编辑态——R2-FE-P1-01②）',
  );
  // ④ await 后双漂移守卫：恰两处（①-尾配置写回后 + ②-尾克隆返回后）。
  const driftCount = stripped.split('store.activeSession?.id !== sid').length - 1;
  assert.equal(driftCount, 2, `漂移守卫数量漂移：${driftCount}（须恰两处：①-尾 + ②-尾——R2-FE-P1-01③）`);
  // ⑤ ②-尾漂移守卫（cloneMessageAttachments 之后）：drifted → cloneRes.created 全量孤儿清理 + return，
  //   绝不写 draftStore、绝不交接 handleSend。
  const cloneIdx = stripped.indexOf('cloneMessageAttachments');
  assert.ok(cloneIdx > -1, 'invalid 分支缺 cloneMessageAttachments 克隆');
  const drift2Idx = stripped.indexOf('store.activeSession?.id !== sid', cloneIdx);
  assert.ok(drift2Idx > -1, '克隆 await 之后缺 ②-尾漂移守卫');
  const drift2ReturnIdx = stripped.indexOf('return;', drift2Idx);
  assert.ok(drift2ReturnIdx > -1, '②-尾漂移分支缺 return 早退');
  const drift2Block = stripped.slice(drift2Idx, drift2ReturnIdx);
  assert.ok(drift2Block.includes('cleanupOrphanStaged(sid, cloneRes.created.map((a) => a.id))'), '②-尾漂移分支缺 cloneRes.created 全量孤儿清理（draft 行 + 物理文件残留）');
  assert.ok(!drift2Block.includes('draftStore.'), '②-尾漂移分支不得写 draftStore（会话已切走/编辑态已漂移，写回即污染新会话草稿）');
  assert.ok(!drift2Block.includes('handleSend('), '②-尾漂移分支不得交接 handleSend（漂移后发送即错会话错目标）');
});

await check('P7-E⑦c R2-FE-P2-01 源码面：cloneShort=true 分支整批 cloneRes.created 全量孤儿清理 + showNotice + 早退，且早退发生在 draftStore 桶写回之前（仅 !cloneShort 才清理剩余 stray）', () => {
  const seg = topLevelFunction(chatPageSrc, 'async function handleEditRouteSend');
  assert.ok(seg, 'handleEditRouteSend 函数段提取失败');
  const stripped = stripComments(seg);
  const shortFlagIdx = stripped.indexOf('let cloneShort = false;');
  const shortSetIdx = stripped.indexOf('cloneShort = true; break;');
  assert.ok(shortFlagIdx > -1, '缺 cloneShort 标志声明');
  assert.ok(shortSetIdx > -1, '缺克隆不全置位形态（cloneShort = true; break——任一 original 无同名可消费副本即不全）');
  const shortBranchIdx = stripped.indexOf('if (cloneShort) {');
  assert.ok(shortBranchIdx > -1, '缺 cloneShort 早退分支');
  const shortReturnIdx = stripped.indexOf('return;', shortBranchIdx);
  assert.ok(shortReturnIdx > -1, 'cloneShort 分支缺早退 return');
  const shortBlock = stripped.slice(shortBranchIdx, shortReturnIdx);
  // 整批清理：cloneRes.created 全量（含已被 replacement 认领的副本）——仅清 cloneBuckets 剩余 stray 会漏认领副本。
  assert.ok(shortBlock.includes('void cleanupOrphanStaged(sid, cloneRes.created.map((a) => a.id));'), 'cloneShort 分支未整批清理 cloneRes.created（认领副本留 SQLite+磁盘即孤儿、挤占草稿配额——R2-FE-P2-01）');
  assert.ok(shortBlock.includes('showNotice('), 'cloneShort 分支缺「发送已取消」用户提示');
  assert.ok(!shortBlock.includes('draftStore.'), 'cloneShort 早退分支不得写 draftStore');
  assert.ok(!shortBlock.includes('handleSend('), 'cloneShort 早退分支不得交接 handleSend');
  // 早退必须发生在写回 draftStore（克隆 draft 副本桶替换）之前——同函数顺序钉。
  const draftWriteIdx = stripped.indexOf('draftStore.attachmentsBySession[edit.editScopeKey]');
  assert.ok(draftWriteIdx > -1, '缺克隆 draft 副本桶写回形态');
  assert.ok(shortBranchIdx < draftWriteIdx, 'cloneShort 早退必须先于 draftStore 桶写回（发送已取消，写回即把孤儿副本混入草稿桶）');
  // 对照面：仅 !cloneShort 才清点剩余 stray（cloneBuckets 剩余桶），且位于 cloneShort 早退分支之后。
  const strayIdx = stripped.indexOf('for (const list of cloneBuckets.values()) stray.push(...list);');
  assert.ok(strayIdx > -1, '缺剩余 stray 清点形态');
  assert.ok(strayIdx > shortBranchIdx, 'stray 清点必须位于 cloneShort 早退分支之后（早退路径整批清理、不双路径叠加）');
});

await check('P7-B1 round-001 B-1 源码面：invalid 降级配置写回段三 setter（ProviderModel/ThinkingLevel/PermissionMode）各 await 之后均有生效漂移守卫（editRouteDrifted(sid, edit.editScopeKey)→return 逐点钉，判式与守卫①同式单源收拢），切走会话即中止后续 setter——修复前仅写回段末单点守卫①（setter 已把旧 config 错写新会话、拦不回）必败', () => {
  const seg = topLevelFunction(chatPageSrc, 'async function handleEditRouteSend');
  assert.ok(seg, 'handleEditRouteSend 函数段提取失败');
  const stripped = stripComments(seg);
  // ① 判式单源 helper：置于 handleEditRouteSend 函数段之外（守卫①/②原字面保持不变——
  //   E⑦b 漂移守卫字面计数「恰两处：①-尾 + ②-尾」的口径不被逐点守卫稀释），判式与守卫①
  //   完全同式（activeSession.id 漂移 || activeEdit(sid).editScopeKey 漂移）。
  //   修复前无此 helper → 本断言 RED（B-1）。
  assert.ok(
    !seg.includes('function editRouteDrifted'),
    'editRouteDrifted 判式须置于 handleEditRouteSend 函数段之外（判式字面收拢单源——置入函数段内会稀释 E⑦b 守卫①+② 恰两处字面计数口径）',
  );
  assert.match(
    chatPageSrc,
    /function editRouteDrifted\(sid: string, scopeKey: string\): boolean \{\s*return \(\s*store\.activeSession\?\.id !== sid \|\|\s*composerEditStore\.activeEdit\(sid\)\?\.editScopeKey !== scopeKey\s*\);\s*\}/,
    '缺 editRouteDrifted 漂移判式单源（判式须与守卫①同式：store.activeSession?.id !== sid || composerEditStore.activeEdit(sid)?.editScopeKey !== scopeKey——B-1；修复前仅单点守卫①必败）',
  );
  // ② 逐点守卫：每个 setter await 之后、下一个 setter 调用之前各存在一次
  //   if (editRouteDrifted(sid, edit.editScopeKey)) return;——单点合并（全部 setter 之后的
  //   守卫①）拦得住发送、拦不回 setter 已发生的错误写入，必须逐点生效。
  const guardLiteral = 'if (editRouteDrifted(sid, edit.editScopeKey)) return;';
  const setterCalls = [
    'await store.setActiveSessionProviderModel(',
    'await store.setActiveSessionThinkingLevel(',
    'await store.setActiveSessionPermissionMode(',
  ];
  for (let i = 0; i < setterCalls.length; i++) {
    const callIdx = stripped.indexOf(setterCalls[i]);
    assert.ok(callIdx > -1, `配置写回段缺 ${setterCalls[i]} 写回调用（R1-P1-12① 被破坏）`);
    const guardIdx = stripped.indexOf(guardLiteral, callIdx);
    assert.ok(
      guardIdx > callIdx,
      `${setterCalls[i]} await 之后缺逐点漂移守卫（B-1：setter 往返内切走会话，后续 setter 把旧编辑 config 写入新会话——修复前仅写回段末单点守卫①必败）`,
    );
    const nextCallIdx = i + 1 < setterCalls.length ? stripped.indexOf(setterCalls[i + 1]) : -1;
    if (nextCallIdx > -1) {
      assert.ok(
        guardIdx < nextCallIdx,
        `${setterCalls[i]} 的逐点漂移守卫须位于下一个 setter 调用之前（逐点生效——合并到写回段末单点即违反 B-1）`,
      );
    }
  }
  // ③ 恰三处逐点守卫（防删减/防膨胀），且末位守卫早于克隆段（漂移即 return 时 cloneRes
  //   未创建、无需清理附件——守卫字面为单行 return、不带任何清理面）。
  const guardCount = stripped.split(guardLiteral).length - 1;
  assert.equal(guardCount, 3, `逐点漂移守卫数量漂移：${guardCount}（须恰三处：三 setter 各一处——B-1）`);
  const cloneIdx = stripped.indexOf('cloneMessageAttachments');
  const lastGuardIdx = stripped.lastIndexOf(guardLiteral);
  assert.ok(cloneIdx > -1, 'invalid 分支缺 cloneMessageAttachments 克隆（R1-P1-12② 被破坏）');
  assert.ok(lastGuardIdx < cloneIdx, '末位逐点守卫须早于克隆段（漂移即 return 时 cloneRes 未创建、无需清理附件——B-1）');
});

await check('P7-E⑧ R1-P2-07 源码面：watch 守卫 messagesLoading；P7-E⑧b R1-P2-12 源码面：暂存 await 前捕获 scope + 漂移清理', () => {
  // ① watch 源含 messagesLoading 且 loading 为真跳过 markInvalid（锚定 watch 注册行——
  // isCenteredEmpty 的既有 !store.messagesLoading 判定在前，不得误锚）。
  const wlIdx = chatPageSrc.indexOf('() => [store.messagesLoading');
  assert.ok(wlIdx > -1, 'latestUserId watch 源缺 [store.messagesLoading, ...] 数组源（R1-P2-07 A→B→A 误置 invalid）');
  const watchSeg = chatPageSrc.slice(wlIdx, wlIdx + 1600);
  const markIdx = watchSeg.indexOf('markInvalid');
  assert.ok(markIdx > -1, 'watch 段未定位到 markInvalid 守卫');
  const guardSeg = watchSeg.slice(0, markIdx);
  assert.ok(guardSeg.includes('if (messagesLoading) return;'), 'watch 守卫缺「loading 为真跳过 markInvalid」分支（R1-P2-07）');
  // ② onPickAttachments/stageFiles：首个 await 前捕获 targetScopeKey/startedEditScope；漂移清理孤儿附件。
  const pickSeg = chatPageSrc.slice(chatPageSrc.indexOf('async function onPickAttachments'), chatPageSrc.indexOf('async function stageFiles'));
  const stageSeg = chatPageSrc.slice(chatPageSrc.indexOf('async function stageFiles'), chatPageSrc.indexOf('function hasFileDrag'));
  for (const [name, segRaw] of [['onPickAttachments', pickSeg], ['stageFiles', stageSeg]] as const) {
    // 剥注释断言（注释里的「首个 await」字面不得参与定位）。
    const seg = stripComments(segRaw);
    assert.match(seg, /targetScopeKey/, `${name} 缺首个 await 前 targetScopeKey 捕获（R1-P2-12）`);
    assert.match(seg, /startedEditScopeKey/, `${name} 缺发起时编辑态身份捕获（R1-P2-12）`);
    assert.match(seg, /cleanupOrphanStaged/, `${name} 缺漂移孤儿附件清理（R1-P2-12）`);
    const targetIdx = seg.indexOf('targetScopeKey');
    const firstAwaitIdx = seg.indexOf('await ');
    assert.ok(targetIdx > -1 && firstAwaitIdx > -1 && targetIdx < firstAwaitIdx, `${name} targetScopeKey 捕获必须前置于首个 await（R1-P2-12）`);
  }
});

await check('P7-E⑨ R1-P2-13 + NOTE-02 源码面：P7 两文件 CSS token 全量替换 + rewindTooltip 空草稿提示', () => {
  // 8 处（ComposerEditBar 3 + MessageBubble 4，R1-P2-13 P7 两文件口径）不存在 token 全替换。
  for (const [name, src] of [['ComposerEditBar.vue', editBarSrc], ['MessageBubble.vue', messageBubbleSrc]] as const) {
    assert.ok(!src.includes('--color-surface'), `${name} 仍引用不存在的 --color-surface（R1-P2-13）`);
    assert.ok(!src.includes('--color-text-secondary'), `${name} 仍引用不存在的 --color-text-secondary（R1-P2-13）`);
    assert.ok(!src.includes('--color-text-primary'), `${name} 仍引用不存在的 --color-text-primary（R1-P2-13）`);
  }
  assert.ok(editBarSrc.includes('--color-panel-soft'), 'ComposerEditBar 缺 --color-panel-soft 权威 token');
  assert.ok(editBarSrc.includes('--color-text-muted'), 'ComposerEditBar 缺 --color-text-muted 权威 token');
  // NOTE-02：草稿为空禁态时 tooltip 明确空草稿提示。
  assert.ok(editBarSrc.includes('请输入消息内容后再提交'), 'rewindTooltip 缺空草稿提示「请输入消息内容后再提交」（R1-NOTE-02）');
  const tooltipIdx = editBarSrc.indexOf('const rewindTooltip = computed<string>(() => {');
  const tooltipSeg = editBarSrc.slice(tooltipIdx, tooltipIdx + 600);
  const emptyIdx = tooltipSeg.indexOf('请输入消息内容后再提交');
  const trackedIdx = tooltipSeg.indexOf('本轮无受追踪的文件改动');
  assert.ok(emptyIdx > -1 && trackedIdx > -1 && emptyIdx < trackedIdx, '空草稿提示必须先于无改动提示（草稿为空是最直接禁因）');
});

// ── E-rt：真运行时（真实注册链 + 真实 repo + 假 SDK/锁 seam）──────────────
async function runEditRuntimeChecks(): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const sdkBackendMod = require('../src/main/modules/sdk-backend.ts') as {
    __setSdkQueryFactoryForTest(factory: unknown): void;
    getActiveProcess(sessionId: string): unknown;
  };
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const chatSendLocksMod = require('../src/main/modules/chat-send-locks.ts') as {
    acquireChatSendLock(sessionId: string): void;
    releaseChatSendLock(sessionId: string): void;
  };
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const ipcHandlersMod = require('../src/main/ipc-handlers.ts') as { registerIpcHandlers(win: unknown): void };
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const registryMod = require('../src/main/ipc-registry.ts') as { invokeFromWeb(channel: string, args: unknown[]): Promise<{ ok: boolean; result?: unknown; error?: string }> };
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const configMod = require('../src/main/modules/config-manager.ts') as { saveConfig(patch: Record<string, unknown>): unknown };
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const attachmentService = require('../src/main/modules/attachment-service.ts') as {
    stageAttachment(input: { id: string; sessionId: string; filename: string; mimeType: string; bytes: Uint8Array }): Promise<{ id: string }>;
    resolveAttachmentRecords(sessionId: string, ids: string[]): { records: unknown[]; paths: Record<string, string> };
  };
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const IPC = (require('../src/shared/types/ipc.ts') as { IPC_CHANNELS: Record<string, string> }).IPC_CHANNELS;

  configMod.saveConfig({ cliPath: process.execPath, permissionMode: 'default', defaultThinkingLevel: 'off' });
  const win = { webContents: { send: (): void => {} }, isDestroyed: () => false };
  ipcHandlersMod.registerIpcHandlers(win);

  // 假 query factory：消费真实 streaming prompt 首帧（记录 uuid 同源证据）+ 返回成功 result 收口回合。
  interface CapturedTurn { promptUuids: string[]; options: Record<string, unknown> }
  const capturedTurns: CapturedTurn[] = [];
  sdkBackendMod.__setSdkQueryFactoryForTest(async (params: { prompt: unknown; options: Record<string, unknown> }) => {
    const promptUuids: string[] = [];
    if (params.prompt && typeof (params.prompt as AsyncIterable<unknown>)[Symbol.asyncIterator] === 'function') {
      const it = (params.prompt as AsyncIterable<{ uuid?: string }>)[Symbol.asyncIterator]();
      const first = await it.next();
      if (!first.done && first.value) promptUuids.push(String(first.value.uuid ?? ''));
    } else if (typeof params.prompt === 'string') {
      promptUuids.push('STRING_PROMPT');
    }
    capturedTurns.push({ promptUuids, options: params.options });
    const q: Record<string | symbol, unknown> = {};
    q[Symbol.asyncIterator] = async function* (): AsyncGenerator<Record<string, unknown>, void> {
      yield {
        type: 'result', subtype: 'success', is_error: false, duration_ms: 1, num_turns: 1,
        result: 'ok', session_id: 'fake-cli-e5', total_cost_usd: 0, usage: {},
      };
    };
    q.interrupt = async (): Promise<void> => {};
    return q as never;
  });

  const sleepMs = (ms: number): Promise<void> => new Promise((r) => { const t = setTimeout(r, ms); t.unref?.(); });
  async function waitForTurnIdle(sid: string, timeoutMs = 8000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (sdkBackendMod.getActiveProcess(sid) === undefined) return;
      await sleepMs(50);
    }
    throw new Error(`等待回合停稳超时：${sid}`);
  }

  function countRows(sql: string): number {
    return (seamDb!.prepare(sql).get() as { n: number }).n;
  }

  // 夹具：建会话 + 消息链（可带 sdkMessageUuid）；每用例先清业务表（messages.id 全局唯一，跨用例必碰撞）。
  function seedRuntimeSession(sid: string, cliId: string | null, opts: { permissionMode?: string | null; thinkingLevel?: string | null } = {}): void {
    seamDb!.exec('DELETE FROM message_attachments; DELETE FROM turn_file_checkpoints; DELETE FROM messages; DELETE FROM attachments; DELETE FROM sessions;');
    seedSession(seamDb!, sid);
    if (cliId) seamDb!.prepare('UPDATE sessions SET cli_session_id = ? WHERE id = ?').run(cliId, sid);
    if (opts.permissionMode !== undefined) seamDb!.prepare('UPDATE sessions SET permission_mode = ? WHERE id = ?').run(opts.permissionMode, sid);
    if (opts.thinkingLevel !== undefined) seamDb!.prepare('UPDATE sessions SET thinking_level = ? WHERE id = ?').run(opts.thinkingLevel, sid);
  }
  function addRuntimeMessage(sid: string, id: string, role: 'user' | 'assistant', sdkUuid: string | null): void {
    seamDb!.prepare(
      'INSERT INTO messages (id, session_id, role, content, event_type, sdk_message_uuid) VALUES (?, ?, ?, ?, \'message\', ?)',
    ).run(id, sid, role, `${id}-content`, sdkUuid);
  }
  function invokeEdit(sid: string, payload: Record<string, unknown>): Promise<{ ok: boolean; result: { ok?: boolean; code?: string; message?: string; messageId?: string } | undefined; error?: string }> {
    return registryMod.invokeFromWeb(IPC.CHAT_EDIT_LAST_USER_MESSAGE, [sid, payload]) as never;
  }

  await check('P7-E⑩ R1-P1-01 行为：持锁会话提交编辑 → 入口即 VALIDATION_FAILED + 零停稳调用 + 锁不泄漏', async () => {
    const sid = 'e5-lock';
    seedRuntimeSession(sid, 'cli-e5-lock');
    addRuntimeMessage(sid, 'u1', 'user', 'uuid-u1');
    addRuntimeMessage(sid, 'a1', 'assistant', 'uuid-a1');
    addRuntimeMessage(sid, 'u2', 'user', 'uuid-u2');
    const before = { msgs: countRows(`SELECT COUNT(*) AS n FROM messages WHERE session_id = '${sid}'`), ck: countRows(`SELECT COUNT(*) AS n FROM turn_file_checkpoints t JOIN messages m ON m.id = t.message_id WHERE m.session_id = '${sid}'`) };
    killEditSpy.calls = 0;
    chatSendLocksMod.acquireChatSendLock(sid);
    try {
      const inv = await invokeEdit(sid, {
        targetMessageId: 'u2', text: '锁定态编辑', keptOriginalAttachmentIds: [], newDraftAttachmentIds: [],
        orderedAttachmentIds: [], workspaceMode: 'chat_only', providerOverride: null, modelOverride: null,
        thinkingLevel: null, permissionMode: null, clientMessageId: 'a1b2c3d4-e5f6-4a1b-8c2d-9e0f1a2b3c4e',
      });
      const result = inv.ok ? (inv.result as { ok?: boolean; code?: string }) : undefined;
      assert.ok(inv.ok, `invoke 失败：${inv.error ?? ''}`);
      assert.equal(result?.ok, false, '持锁提交应被拒绝');
      assert.equal(result?.code, 'VALIDATION_FAILED', `持锁拒绝错误码漂移：${result?.code}`);
      assert.equal(killEditSpy.calls, 0, '持锁拒绝不得触发步骤 2 停稳（锁检查必须前置于破坏性操作）');
      const after = { msgs: countRows(`SELECT COUNT(*) AS n FROM messages WHERE session_id = '${sid}'`), ck: countRows(`SELECT COUNT(*) AS n FROM turn_file_checkpoints t JOIN messages m ON m.id = t.message_id WHERE m.session_id = '${sid}'`) };
      assert.deepEqual(after, before, '持锁拒绝不得改动任何消息/checkpoint 行');
    } finally {
      chatSendLocksMod.releaseChatSendLock(sid);
    }
  });

  await check('P7-E⑪ R1-P0-01 行为：chat_only 编辑成功 → DB sdk_message_uuid === payload.clientMessageId === 发往 SDK 首帧 uuid（100% 同源）+ fork 锚点取 DB 上一轮 assistant', async () => {
    const sid = 'e5-uuid';
    seedRuntimeSession(sid, 'cli-e5-uuid');
    addRuntimeMessage(sid, 'u1', 'user', 'uuid-u1');
    addRuntimeMessage(sid, 'a1', 'assistant', 'uuid-a1');
    addRuntimeMessage(sid, 'u2', 'user', 'uuid-u2');
    // A2 再同步（计划 §3.1 #2）：步骤 1 启用 transcript 核验后，运行时编辑须在 fakeSdkSessions
    // 预置 [u1, a1, u2] 种子（DB 锚点 uuid-a1 真实存在于链中 → 直采），断言语义不变。
    fakeSdkSessions.set('cli-e5-uuid', [
      { type: 'user', uuid: 'uuid-u1' },
      { type: 'assistant', uuid: 'uuid-a1' },
      { type: 'user', uuid: 'uuid-u2' },
    ]);
    killEditSpy.calls = 0;
    const capturedBefore = capturedTurns.length;
    const clientMessageId = 'b2c3d4e5-f6a7-4b2c-9d3e-8f0a1b2c3d4f';
    const inv = await invokeEdit(sid, {
      targetMessageId: 'u2', text: '编辑后的新文本', keptOriginalAttachmentIds: [], newDraftAttachmentIds: [],
      orderedAttachmentIds: [], workspaceMode: 'chat_only', providerOverride: null, modelOverride: null,
      thinkingLevel: null, permissionMode: null, clientMessageId,
    });
    const result = inv.ok ? (inv.result as { ok?: boolean; code?: string; messageId?: string }) : undefined;
    assert.ok(inv.ok && result?.ok === true, `编辑提交应成功：${JSON.stringify(inv.ok ? result : inv.error)}`);
    // runQuery 为 detached 异步：先等回合停稳再断言捕获面（factory 捕获与 DB 落库均在其内）。
    await waitForTurnIdle(sid);
    // DB 面：新 user 行 sdk_message_uuid === clientMessageId（无条件落库）。
    const row = seamDb!.prepare('SELECT sdk_message_uuid FROM messages WHERE id = ?').get(clientMessageId) as { sdk_message_uuid: string | null };
    assert.ok(row, '新 user 消息未落库');
    assert.equal(row.sdk_message_uuid, clientMessageId, `DB sdk_message_uuid 漂移：${String(row.sdk_message_uuid)}`);
    // SDK 面：fake factory 消费真实 streaming prompt 首帧 uuid === 同一 clientMessageId（100% 同源）。
    const turn = capturedTurns[capturedBefore];
    assert.ok(turn, '回合未被发起（假 query factory 未捕获）');
    assert.equal(turn.promptUuids[0], clientMessageId, `发往 SDK 首帧 uuid 漂移：${String(turn.promptUuids[0])}（R1-P0-01 同源破坏）`);
    // fork 锚点：DB 上一轮末条 assistant。
    const forkCall = fakeSdkCalls.fork.find((f) => f.id === 'cli-e5-uuid');
    assert.ok(forkCall, 'forkSession 未被调用');
    assert.equal(forkCall!.upToMessageId, 'uuid-a1', `fork 锚点漂移：${String(forkCall!.upToMessageId)}`);
    fakeSdkSessions.delete('cli-e5-uuid');
  });

  await check('P7-E⑫ R1-P1-08 行为：磁盘附件缺失 → VALIDATION_FAILED 且原消息与 checkpoint 行零删除、fork/rewind 零调用', async () => {
    const sid = 'e5-disk';
    seedRuntimeSession(sid, 'cli-e5-disk');
    addRuntimeMessage(sid, 'u1', 'user', 'uuid-u1');
    addRuntimeMessage(sid, 'a1', 'assistant', 'uuid-a1');
    addRuntimeMessage(sid, 'u2', 'user', 'uuid-u2');
    const staged = await attachmentService.stageAttachment({
      id: 'c3d4e5f6-a7b8-4c3d-8e4f-9a0b1c2d3e4a', sessionId: sid, filename: 'disk-miss.txt', mimeType: 'text/plain', bytes: new Uint8Array([1, 2, 3]),
    });
    const absPath = attachmentService.resolveAttachmentRecords(sid, [staged.id]).paths[staged.id];
    assert.ok(absPath, '附件绝对路径解析失败');
    fs.rmSync(absPath, { force: true });
    const before = { msgs: countRows(`SELECT COUNT(*) AS n FROM messages WHERE session_id = '${sid}'`), ck: countRows(`SELECT COUNT(*) AS n FROM turn_file_checkpoints t JOIN messages m ON m.id = t.message_id WHERE m.session_id = '${sid}'`), atts: countRows(`SELECT COUNT(*) AS n FROM attachments WHERE session_id = '${sid}'`) };
    killEditSpy.calls = 0;
    const forksBefore = fakeSdkCalls.fork.length;
    const inv = await invokeEdit(sid, {
      targetMessageId: 'u2', text: '带缺失附件的编辑', keptOriginalAttachmentIds: [], newDraftAttachmentIds: [staged.id],
      orderedAttachmentIds: [staged.id], workspaceMode: 'chat_only', providerOverride: null, modelOverride: null,
      thinkingLevel: null, permissionMode: null, clientMessageId: 'd4e5f6a7-b8c9-4d3e-8f5a-0b1c2d3e4f5b',
    });
    const result = inv.ok ? (inv.result as { ok?: boolean; code?: string }) : undefined;
    assert.ok(inv.ok, `invoke 失败：${inv.error ?? ''}`);
    assert.equal(result?.ok, false, '磁盘缺失附件必须被预检拒绝');
    assert.equal(result?.code, 'VALIDATION_FAILED', `磁盘缺失错误码漂移：${result?.code}`);
    const after = { msgs: countRows(`SELECT COUNT(*) AS n FROM messages WHERE session_id = '${sid}'`), ck: countRows(`SELECT COUNT(*) AS n FROM turn_file_checkpoints t JOIN messages m ON m.id = t.message_id WHERE m.session_id = '${sid}'`), atts: countRows(`SELECT COUNT(*) AS n FROM attachments WHERE session_id = '${sid}'`) };
    assert.deepEqual(after, before, `预检失败不得删任何行（零破坏历史）：${JSON.stringify({ before, after })}`);
    assert.equal(killEditSpy.calls, 0, '磁盘预检失败不得进入步骤 2 停稳');
    assert.equal(fakeSdkCalls.fork.length, forksBefore, '磁盘预检失败不得触发 forkSession');
    // 收尾：清理孤儿附件行。
    seamDb!.prepare('DELETE FROM attachments WHERE id = ?').run(staged.id);
  });

  await check('P7-E⑬ R1-P1-08 行为：orderedAttachmentIds 重复 ID（[x,x] 对 union={x,y}）→ VALIDATION_FAILED 零删除', async () => {
    const sid = 'e5-dup';
    seedRuntimeSession(sid, 'cli-e5-dup');
    addRuntimeMessage(sid, 'u1', 'user', 'uuid-u1');
    addRuntimeMessage(sid, 'a1', 'assistant', 'uuid-a1');
    addRuntimeMessage(sid, 'u2', 'user', 'uuid-u2');
    const s1 = await attachmentService.stageAttachment({
      id: 'e5f6a7b8-c9d0-4e5f-8a6b-1c2d3e4f5a6c', sessionId: sid, filename: 'dup-a.txt', mimeType: 'text/plain', bytes: new Uint8Array([1]),
    });
    const s2 = await attachmentService.stageAttachment({
      id: 'f6a7b8c9-d0e1-4f6a-9b7c-2d3e4f5a6b7d', sessionId: sid, filename: 'dup-b.txt', mimeType: 'text/plain', bytes: new Uint8Array([2]),
    });
    const before = { msgs: countRows(`SELECT COUNT(*) AS n FROM messages WHERE session_id = '${sid}'`), ck: countRows(`SELECT COUNT(*) AS n FROM turn_file_checkpoints t JOIN messages m ON m.id = t.message_id WHERE m.session_id = '${sid}'`) };
    const inv = await invokeEdit(sid, {
      targetMessageId: 'u2', text: '重复 ID 编辑', keptOriginalAttachmentIds: [s1.id, s2.id], newDraftAttachmentIds: [],
      orderedAttachmentIds: [s1.id, s1.id], workspaceMode: 'chat_only', providerOverride: null, modelOverride: null,
      thinkingLevel: null, permissionMode: null, clientMessageId: 'a7b8c9d0-e1f2-4a7b-8c8d-3e4f5a6b7c8e',
    });
    const result = inv.ok ? (inv.result as { ok?: boolean; code?: string }) : undefined;
    assert.ok(inv.ok, `invoke 失败：${inv.error ?? ''}`);
    assert.equal(result?.ok, false, '重复 ID 必须被预检拒绝');
    assert.equal(result?.code, 'VALIDATION_FAILED', `重复 ID 错误码漂移：${result?.code}`);
    const after = { msgs: countRows(`SELECT COUNT(*) AS n FROM messages WHERE session_id = '${sid}'`), ck: countRows(`SELECT COUNT(*) AS n FROM turn_file_checkpoints t JOIN messages m ON m.id = t.message_id WHERE m.session_id = '${sid}'`) };
    assert.deepEqual(after, before, '重复 ID 拒绝不得删任何行');
    seamDb!.prepare('DELETE FROM attachments WHERE id IN (?, ?)').run(s1.id, s2.id);
  });

  await check('P7-E⑭ R1-P1-02 行为：老会话（DB 全空锚点）编辑第 2 条 → 兜底反查 a1b 且绝不选被撤回轮自身 a2；兜底失败 → 步骤 1 即 FORK_FAILED 零停稳零 fork', async () => {
    // ① legacy 反查成功面。
    const sid = 'e5-legacy';
    seedRuntimeSession(sid, 'cli-e5-legacy');
    addRuntimeMessage(sid, 'u1', 'user', null);
    addRuntimeMessage(sid, 'a1a', 'assistant', null);
    addRuntimeMessage(sid, 'a1b', 'assistant', null);
    addRuntimeMessage(sid, 'u2', 'user', null);
    addRuntimeMessage(sid, 'a2', 'assistant', null);
    fakeSdkSessions.set('cli-e5-legacy', [
      { type: 'user', uuid: 'u1' }, { type: 'assistant', uuid: 'a1a' }, { type: 'assistant', uuid: 'a1b' },
      { type: 'user', uuid: 'u2' }, { type: 'assistant', uuid: 'a2' },
    ]);
    const inv = await invokeEdit(sid, {
      targetMessageId: 'u2', text: 'legacy 编辑', keptOriginalAttachmentIds: [], newDraftAttachmentIds: [],
      orderedAttachmentIds: [], workspaceMode: 'chat_only', providerOverride: null, modelOverride: null,
      thinkingLevel: null, permissionMode: null, clientMessageId: 'b8c9d0e1-f2a3-4b8c-9d9e-4f5a6b7c8d9f',
    });
    const result = inv.ok ? (inv.result as { ok?: boolean; code?: string }) : undefined;
    assert.ok(inv.ok && result?.ok === true, `legacy 编辑应成功：${JSON.stringify(inv.ok ? result : inv.error)}`);
    const forkCall = fakeSdkCalls.fork.find((f) => f.id === 'cli-e5-legacy');
    assert.ok(forkCall, 'legacy forkSession 未被调用');
    assert.equal(forkCall!.upToMessageId, 'a1b', `legacy 兜底反查漂移：${String(forkCall!.upToMessageId)}（绝不许 a2——被撤回第 N 轮自身 assistant）`);
    await waitForTurnIdle(sid);
    fakeSdkSessions.delete('cli-e5-legacy');

    // ② 兜底失败面：getSessionMessages 空 → 步骤 1 即 FORK_FAILED，零停稳/零 fork/零删库。
    const sid2 = 'e5-legacy-fail';
    seedRuntimeSession(sid2, 'cli-e5-legacy-fail');
    addRuntimeMessage(sid2, 'u1', 'user', null);
    addRuntimeMessage(sid2, 'a1', 'assistant', null);
    addRuntimeMessage(sid2, 'u2', 'user', null);
    fakeSdkSessions.set('cli-e5-legacy-fail', []);
    const before2 = { msgs: countRows(`SELECT COUNT(*) AS n FROM messages WHERE session_id = '${sid2}'`) };
    killEditSpy.calls = 0;
    const forksBefore2 = fakeSdkCalls.fork.length;
    const inv2 = await invokeEdit(sid2, {
      targetMessageId: 'u2', text: '兜底失败编辑', keptOriginalAttachmentIds: [], newDraftAttachmentIds: [],
      orderedAttachmentIds: [], workspaceMode: 'chat_only', providerOverride: null, modelOverride: null,
      thinkingLevel: null, permissionMode: null, clientMessageId: 'c9d0e1f2-a3b4-4c9d-8eaf-5a6b7c8d9e0a',
    });
    const result2 = inv2.ok ? (inv2.result as { ok?: boolean; code?: string }) : undefined;
    assert.ok(inv2.ok, `invoke 失败：${inv2.error ?? ''}`);
    assert.equal(result2?.ok, false, '兜底失败应拒绝');
    assert.equal(result2?.code, 'FORK_FAILED', `兜底失败错误码漂移：${result2?.code}`);
    assert.equal(killEditSpy.calls, 0, '兜底失败预检（步骤 1）不得触发步骤 2 停稳（R1-P1-02 前置）');
    assert.equal(fakeSdkCalls.fork.length, forksBefore2, '兜底失败不得触发 forkSession');
    const after2 = { msgs: countRows(`SELECT COUNT(*) AS n FROM messages WHERE session_id = '${sid2}'`) };
    assert.deepEqual(after2, before2, '兜底失败零删库');
    fakeSdkSessions.delete('cli-e5-legacy-fail');
  });

  await check('P7-E⑮ R1-P1-07 行为：payload.permissionMode=null（跟随全局默认）编辑提交 → 实际发往 SDK 的 options.permissionMode 不得残留旧会话 plan 档', async () => {
    const sid = 'e5-perm';
    seedRuntimeSession(sid, 'cli-e5-perm', { permissionMode: 'plan' });
    addRuntimeMessage(sid, 'u1', 'user', 'uuid-u1');
    addRuntimeMessage(sid, 'a1', 'assistant', 'uuid-a1');
    addRuntimeMessage(sid, 'u2', 'user', 'uuid-u2');
    // A2 再同步（计划 §3.1 #2）：补 [u1, a1, u2] transcript 种子，断言语义不变。
    fakeSdkSessions.set('cli-e5-perm', [
      { type: 'user', uuid: 'uuid-u1' },
      { type: 'assistant', uuid: 'uuid-a1' },
      { type: 'user', uuid: 'uuid-u2' },
    ]);
    const capturedBefore = capturedTurns.length;
    const inv = await invokeEdit(sid, {
      targetMessageId: 'u2', text: '跟随全局默认编辑', keptOriginalAttachmentIds: [], newDraftAttachmentIds: [],
      orderedAttachmentIds: [], workspaceMode: 'chat_only', providerOverride: null, modelOverride: null,
      thinkingLevel: null, permissionMode: null, clientMessageId: 'd0e1f2a3-b4c5-4d0e-9fb0-6a7b8c9d0e1b',
    });
    const result = inv.ok ? (inv.result as { ok?: boolean; code?: string }) : undefined;
    assert.ok(inv.ok && result?.ok === true, `编辑提交应成功：${JSON.stringify(inv.ok ? result : inv.error)}`);
    await waitForTurnIdle(sid);
    const turn = capturedTurns[capturedBefore];
    assert.ok(turn, '回合未被发起');
    // P2-5：'default'（跟随全局默认）有效档不下发 permissionMode 选项——断言绝无旧会话 'plan' 残留。
    assert.ok(
      turn.options.permissionMode === undefined || turn.options.permissionMode === 'default',
      `实际权限档漂移：${String(turn.options.permissionMode)}（步骤 5 已写 NULL，步骤 7 不得 ?? session.permissionMode 回落 plan——R1-P1-07）`,
    );
    fakeSdkSessions.delete('cli-e5-perm');
  });

  await check('P7-E⑯ R2-BE-P1-02 行为：rewind 模式编辑步骤 2 停稳透传 { skipTreeKill: true }（spy 第 5 参实参钉）+ 对照组 chat_only 模式不传（undefined）', async () => {
    // ① rewind 组：cliSessionId + target.sdkMessageUuid + 本轮 checkpoint 三前提齐备 → 抵达步骤 2。
    const sid = 'e5-skiptree';
    seedRuntimeSession(sid, 'cli-e5-skiptree');
    addRuntimeMessage(sid, 'u1', 'user', 'uuid-u1');
    addRuntimeMessage(sid, 'a1', 'assistant', 'uuid-a1');
    addRuntimeMessage(sid, 'u2', 'user', 'uuid-u2');
    // D-06 后端守卫：rewind 模式须 hasCheckpointsFromRowid 命中方可穿过步骤 1——目标行挂 checkpoint。
    realTfcRepo.insert({ session_id: sid, message_id: 'u2', path: 'r2-skiptree.txt', tool_name: 'Write', tool_use_id: 'tu-r2-skiptree', input_json: null, input_truncated: 0, after_content: null, after_truncated: 0, binary: 0, snapshot_state: 'disk' });
    // A2 再同步（计划 §3.1 #2）：补 [u1, a1, u2] transcript 种子，断言语义不变。
    fakeSdkSessions.set('cli-e5-skiptree', [
      { type: 'user', uuid: 'uuid-u1' },
      { type: 'assistant', uuid: 'uuid-a1' },
      { type: 'user', uuid: 'uuid-u2' },
    ]);
    killEditSpy.calls = 0;
    killEditSpy.lastOpts = Symbol('not-called');
    const inv = await invokeEdit(sid, {
      targetMessageId: 'u2', text: 'rewind 停稳透传', keptOriginalAttachmentIds: [], newDraftAttachmentIds: [],
      orderedAttachmentIds: [], workspaceMode: 'rewind', providerOverride: null, modelOverride: null,
      thinkingLevel: null, permissionMode: null, clientMessageId: 'e6f7a8b9-c0d1-4e2f-8a3b-4c5d6e7f8a9b',
    });
    assert.ok(inv.ok, `invoke 失败：${inv.error ?? ''}`);
    assert.equal(killEditSpy.calls, 1, `rewind 模式停稳调用次数漂移：${killEditSpy.calls}（应恰一次）`);
    assert.deepEqual(killEditSpy.lastOpts, { skipTreeKill: true }, `步骤 2 未透传 { skipTreeKill: true }：${JSON.stringify(killEditSpy.lastOpts) ?? String(killEditSpy.lastOpts)}（R2-BE-P1-02——自派树杀会误杀步骤 3 rewind 短命控制进程）`);
    fakeSdkSessions.delete('cli-e5-skiptree');
    // ② 对照组：chat_only 同通道停稳不传 opts（undefined——既有调用方零影响面）。
    const sid2 = 'e5-skiptree-chatonly';
    seedRuntimeSession(sid2, 'cli-e5-skiptree-chatonly');
    addRuntimeMessage(sid2, 'u1', 'user', 'uuid-u1');
    addRuntimeMessage(sid2, 'a1', 'assistant', 'uuid-a1');
    addRuntimeMessage(sid2, 'u2', 'user', 'uuid-u2');
    // A2 再同步（计划 §3.1 #2）：补 [u1, a1, u2] transcript 种子，断言语义不变。
    fakeSdkSessions.set('cli-e5-skiptree-chatonly', [
      { type: 'user', uuid: 'uuid-u1' },
      { type: 'assistant', uuid: 'uuid-a1' },
      { type: 'user', uuid: 'uuid-u2' },
    ]);
    killEditSpy.calls = 0;
    killEditSpy.lastOpts = Symbol('not-called');
    const inv2 = await invokeEdit(sid2, {
      targetMessageId: 'u2', text: 'chat_only 停稳对照', keptOriginalAttachmentIds: [], newDraftAttachmentIds: [],
      orderedAttachmentIds: [], workspaceMode: 'chat_only', providerOverride: null, modelOverride: null,
      thinkingLevel: null, permissionMode: null, clientMessageId: 'f7a8b9c0-d1e2-4f3a-8b4c-5d6e7f8a9b0c',
    });
    assert.ok(inv2.ok, `invoke 失败：${inv2.error ?? ''}`);
    assert.equal(killEditSpy.calls, 1, `chat_only 模式停稳调用次数漂移：${killEditSpy.calls}`);
    assert.equal(killEditSpy.lastOpts, undefined, 'chat_only 模式不得传 skipTreeKill（须为 undefined——非 rewind 照常树杀兜底孤儿）');
    // 收尾卫生：等 chat_only 回合停稳再放行（避免悬置异步与 exit 清扫竞态）。
    await waitForTurnIdle(sid2);
    fakeSdkSessions.delete('cli-e5-skiptree-chatonly');
  });

  // 恢复面：假 query 工厂与 seam 延续到脚本结束（E-rt 为末段），factory 置 null 恢复默认。
  sdkBackendMod.__setSdkQueryFactoryForTest(null);
}

await runEditRuntimeChecks();

console.log(`\nverify 结果：${pass} passed / ${fail} failed`);
if (fail > 0) {
  console.error(`[P7 最后一条消息编辑撤回] ❌ ${fail} 项断言失败`);
  process.exit(1);
}
console.log('[P7 最后一条消息编辑撤回] ✅ 全部通过');
}

void main();
