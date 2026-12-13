// tdd-a2-edit-resend-anchor-verify.ts
// 点 A2 契约卷：多次编辑重发 UUID 重映射与存量失效锚点自愈。
// 用例正本 = docs/plans/2026-12-05-seven-items-fix-and-bg-subagent/02-test-cases.md
// §1 A2 表 A2-01..A2-10 全部 10 条（五字段照表）+ §2 突变自检 M-A2-1..M-A2-3 锚点。
// 行为规范 = 同目录 00-behavior-spec.md §A2；实现设计 = 01-impl-design.md §2 点 A2。
// 裁决 R7 = 锚点逆查只沿当前活跃主链（getSessionMessages 活跃链投影 + forkSession 沿活跃链写
// forkedFrom）——测试夹具显式构造含废弃侧支的 .jsonl 或 fake getSessionMessages 活跃链钉死。
//
// 运行机制：npx tsx + scripts/electron-stub.cjs + 临时 CLAUDE_LINK_TEST_USERDATA 目录（用后删除）
// + 临时 SQLite + 合成 JSONL 会话树 + 假 sdk（getSessionMessages/forkSession 可控）。
// 遇 better-sqlite3 ABI 不匹配时按仓内惯例（p1-10 / tdd-last-message-edit-recall 同款）以
// ELECTRON_RUN_AS_NODE 重 spawn electron.cmd + tsx。
//
// 登记归收尾点 A8-INTEGRATE（selftest-static-list.txt / tsconfig.tdd.json 由其统一登记）。

import { strict as assert } from 'node:assert';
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

// ── 源码取材面（本点申报清单文件——只对清单内文件做源码级断言） ──
const sdkBackend = readRel('src/main/modules/sdk-backend.ts');
const messageRepoSrc = readRel('src/main/database/repositories/message-repo.ts');
const ipcHandlers = readRel('src/main/ipc-handlers.ts');

function sectionBetween(src: string, startMarker: string, endMarker: string): string {
  const s = src.indexOf(startMarker);
  if (s === -1) return '';
  const e = src.indexOf(endMarker, s + startMarker.length);
  return e === -1 ? src.slice(s) : src.slice(s, e);
}
const editHandlerBody = sectionBetween(
  ipcHandlers,
  'regInvokeHandler(IPC_CHANNELS.CHAT_EDIT_LAST_USER_MESSAGE',
  'regInvokeHandler(IPC_CHANNELS.INTERACTION_RESPOND',
);

// ── seam 基建（先于任何主进程模块 require 安装）────────────────────────
const seamUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-link-a2-ud-'));
process.env.CLAUDE_LINK_TEST_USERDATA = seamUserData;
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

// 假 sdk：getSessionMessages / forkSession 全部可控；调用史供零破坏断言。
// R7 钉：fake 的 getSessionMessages 只返回「活跃链」条目（废弃侧支不进列表）——与真实
// sdk.mjs dMe→lR→V6 活跃父子链投影同形；forkSession 记录 (id, upToMessageId)。
// R1-BE-03 失败注入钩：步骤 3 rewindFiles 内可改变活跃链（模拟 rewind 后二次读取不可用），
// 仅本组 BE-03 用例挂接，其余用例零影响。
type A2RewindHook = () => {
  rewindFiles: (uuid: string, opts?: { dryRun?: boolean }) => Promise<{ canRewind: boolean; error?: string }>;
};
(globalThis as { __a2RewindHook?: A2RewindHook }).__a2RewindHook = undefined;
const fakeSdkSessions = new Map<string, Array<{ type: string; uuid: string; message?: { content?: unknown } }>>();
const fakeSdkCalls: { fork: Array<{ id: string; upToMessageId?: string }>; rewind: number } = { fork: [], rewind: 0 };
const fakeSdk = {
  query: (): unknown => {
    const hook = (globalThis as { __a2RewindHook?: A2RewindHook }).__a2RewindHook;
    if (typeof hook === 'function') return hook();
    throw new Error('fake sdk query 不应被直接调用');
  },
  getSessionMessages: async (id: string): Promise<Array<{ type: string; uuid: string }>> => fakeSdkSessions.get(id) ?? [],
  forkSession: async (id: string, opts?: { upToMessageId?: string }): Promise<{ sessionId: string }> => {
    fakeSdkCalls.fork.push({ id, upToMessageId: opts?.upToMessageId });
    return { sessionId: `forked-${fakeSdkCalls.fork.length}` };
  },
};
// ESM 侧 seam：tsx 下 sdk-backend 的 `import('@anthropic-ai/claude-agent-sdk')` 保持原生 ESM，
// 经 module.register 追加 resolve/load 钩子把该包重定向到假 sdk 模块源（tdd-last-message-edit-recall 同款）。
{
  const modRegister = require('node:module') as { register: (spec: string, parent: string) => unknown };
  if (typeof modRegister.register === 'function') {
    const loaderPath = path.join(seamUserData, 'fake-sdk-loader-a2.mjs');
    fs.writeFileSync(
      loaderPath,
      [
        'export function resolve(specifier, context, nextResolve) {',
        "  if (specifier === '@anthropic-ai/claude-agent-sdk') {",
        "    return { url: 'file:///claude-link-test-fake-sdk-a2.mjs', shortCircuit: true };",
        '  }',
        '  return nextResolve(specifier, context);',
        '}',
        'export function load(url, context, nextLoad) {',
        "  if (url === 'file:///claude-link-test-fake-sdk-a2.mjs') {",
        '    return {',
        "      format: 'module',",
        '      source: [',
        "        'const sessions = globalThis.__fakeSdkSessions || new Map();',",
        "        'const calls = globalThis.__fakeSdkCalls || { fork: [], rewind: 0 };',",
        "        'export async function getSessionMessages(id) { return sessions.get(id) ?? []; }',",
        "        'export async function forkSession(id, opts) { calls.fork.push({ id, upToMessageId: opts?.upToMessageId }); return { sessionId: `forked-${calls.fork.length}` }; }',",
        "        'export function query() { const h = globalThis.__a2RewindHook; if (typeof h === \"function\") return h(); throw new Error(\"fake sdk query 不应被直接调用\"); }',",
        "        'export default { query, getSessionMessages, forkSession };',",
        '      ].join("\\n"),',
        '      shortCircuit: true,',
        '    };',
        '  }',
        '  return nextLoad(url, context);',
        '}',
      ].join('\n'),
    );
    modRegister.register(pathToFileURL(loaderPath).href, pathToFileURL(path.join(seamUserData, 'noop-a2.js')).href);
    (globalThis as { __fakeSdkSessions?: unknown }).__fakeSdkSessions = fakeSdkSessions;
    (globalThis as { __fakeSdkCalls?: unknown }).__fakeSdkCalls = fakeSdkCalls;
  }
}

// chat-backend spy：killProcessAndWaitForEdit 调用计数（预检失败零停稳断言）。
const killEditSpy = { calls: 0, lastOpts: undefined as unknown };
let chatBackendReal: Record<string, unknown> | null = null;
const Module = require('module') as { _load: (this: unknown, req: string, parent: unknown, isMain: boolean) => unknown };
const origModuleLoad = Module._load;
let seamDb: import('better-sqlite3').Database | null = null;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
(Module as any)._load = function (this: unknown, req: string, parent: unknown, isMain: boolean) {
  if (req === 'electron') return electronStub;
  if (/[\\/]connection$/.test(req) && seamDb) {
    return { getConnection: (): import('better-sqlite3').Database => seamDb as import('better-sqlite3').Database, closeConnection: (): void => {} };
  }
  if (/[\\/]chat-backend$/.test(req)) {
    if (!chatBackendReal) {
      chatBackendReal = origModuleLoad.call(this, req, parent, isMain) as Record<string, unknown>;
    }
    const real = chatBackendReal as Record<string, unknown>;
    return new Proxy(real, {
      get(t, k): unknown {
        if (k === 'killProcessAndWaitForEdit') {
          // IR1-P2-06①：保留 spy 计数的同时调用真实停稳逻辑——A2-10 需要步骤 2 真实走
          // 两段式 interrupt 才能断言 oldQueryInterrupted >= 1（原 spy-only 桩使 stop 语义
          // 沦为死代码，是恒真断言能长期绿的根因之一）。
          const realKill = real[k] as (...a: unknown[]) => Promise<void>;
          return async (...args: unknown[]): Promise<void> => {
            killEditSpy.calls += 1;
            killEditSpy.lastOpts = args[4];
            await realKill(...args);
          };
        }
        return (t as Record<string, unknown>)[k as string];
      },
    });
  }
  if (req === '@anthropic-ai/claude-agent-sdk') return fakeSdk;
  return origModuleLoad.call(this, req, parent, isMain);
};

// 共享内存 DB（真实 runMigrations schema）。
seamDb = openMemoryDb();
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { runMigrations } = require('../src/main/database/migrations');
runMigrations(seamDb);

// 真实模块（经 seam 直调）。
// eslint-disable-next-line @typescript-eslint/no-var-requires
const sdkBackendMod = require('../src/main/modules/sdk-backend.ts') as {
  __setSdkQueryFactoryForTest(factory: unknown): void;
  getActiveProcess(sessionId: string): unknown;
  resolvePrevAssistantUuidForEdit(cliSessionId: string, workingDir: string | null, dbPrevUuid: string | null, targetUserUuid?: string | null): Promise<string | null>;
  truncateCliSessionForEdit(sessionId: string, cliSessionId: string, workingDir: string | null, prevLastAssistantUuid: string | null): Promise<{ ok: boolean; newCliSessionId?: string; uuidMap?: Record<string, string>; error?: string }>;
};
// eslint-disable-next-line @typescript-eslint/no-var-requires
const messageRepo = require('../src/main/database/repositories/message-repo.ts') as {
  getMessageRowid(sessionId: string, messageId: string): number | null;
  getLastRealUserMessage(sessionId: string): { id: string; sdkMessageUuid: string | null } | null;
  hasUserMessageBeforeRowid(sessionId: string, targetRowid: number): boolean;
  findPrevTurnLastAssistantSdkUuid(sessionId: string, targetRowid: number): string | null;
  truncateSessionMessagesFromRowid(sessionId: string, targetRowid: number, keptAttachmentIds: string[], configPatch?: Record<string, unknown>, uuidRemap?: Record<string, unknown>): { deletedMessageIds: string[]; orphanCandidateAttachmentIds: string[] };
};
// eslint-disable-next-line @typescript-eslint/no-var-requires
const ipcHandlersMod = require('../src/main/ipc-handlers.ts') as { registerIpcHandlers(win: unknown): void };
// eslint-disable-next-line @typescript-eslint/no-var-requires
const registryMod = require('../src/main/ipc-registry.ts') as { invokeFromWeb(channel: string, args: unknown[]): Promise<{ ok: boolean; result?: unknown; error?: string }> };
// eslint-disable-next-line @typescript-eslint/no-var-requires
const configMod = require('../src/main/modules/config-manager.ts') as { saveConfig(patch: Record<string, unknown>): unknown };
// eslint-disable-next-line @typescript-eslint/no-var-requires
const IPC = (require('../src/shared/types/ipc.ts') as { IPC_CHANNELS: Record<string, string> }).IPC_CHANNELS;

function countRows(sql: string): number {
  return (seamDb!.prepare(sql).get() as { n: number }).n;
}
function seedSession(db: import('better-sqlite3').Database, id: string): void {
  db.prepare("INSERT INTO sessions (id, name, model) VALUES (?, 'A2测试会话', 'test-model')").run(id);
}
function addMessage(sid: string, id: string, role: 'user' | 'assistant' | 'system', sdkUuid: string | null, opts: { processKind?: string | null; parentAgentId?: string | null; eventType?: string | null } = {}): void {
  seamDb!.prepare(
    'INSERT INTO messages (id, session_id, role, content, event_type, process_kind, parent_agent_id, sdk_message_uuid) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(id, sid, role, `${id}-content`, opts.eventType ?? 'message', opts.processKind ?? null, opts.parentAgentId ?? null, sdkUuid);
}

// ============ §0 通用断言面：新函数存在性（本点实现申报的最小导出面） ============
console.log('=== A2 · 源码结构面（resolveEditForkAnchor / 合成帧判定 / forkedFrom 映射 / uuidRemap） ===');

async function main(): Promise<void> {
  await check('A2-STRUCT-① sdk-backend 导出 resolveEditForkAnchor（返回 { upToMessageId, assistantUuid }）+ resolvePrevAssistantUuidForEdit 薄包装签名保留', () => {
    assert.ok(
      /export async function resolveEditForkAnchor\(/.test(sdkBackend),
      'sdk-backend 缺 export async function resolveEditForkAnchor（A2 主导出）',
    );
    const seg = topLevelFunction(sdkBackend, 'export async function resolveEditForkAnchor');
    assert.ok(seg.length > 0, 'resolveEditForkAnchor 函数段提取失败');
    assert.match(seg, /upToMessageId/, 'resolveEditForkAnchor 返回面缺 upToMessageId');
    assert.match(seg, /assistantUuid/, 'resolveEditForkAnchor 返回面缺 assistantUuid');
    assert.match(seg, /getSessionMessages\(/, 'resolveEditForkAnchor 必经 sdk.getSessionMessages 活跃链真值（R7/铁律1——绝不盲信 DB 锚点）');
    // 薄包装：原签名保留 + 委托 resolveEditForkAnchor 返回 res?.upToMessageId ?? null。
    const wrapper = topLevelFunction(sdkBackend, 'export async function resolvePrevAssistantUuidForEdit');
    assert.ok(wrapper.length > 0, 'resolvePrevAssistantUuidForEdit 导出签名漂移（须保留）');
    assert.match(wrapper, /cliSessionId: string/, 'resolvePrevAssistantUuidForEdit 原签名第一参漂移');
    assert.match(wrapper, /workingDir: string \| null/, 'resolvePrevAssistantUuidForEdit 原签名第二参漂移');
    assert.match(wrapper, /dbPrevUuid: string \| null/, 'resolvePrevAssistantUuidForEdit 原签名第三参漂移');
    assert.match(wrapper, /targetUserUuid\?: string \| null/, 'resolvePrevAssistantUuidForEdit 原签名第四参漂移');
    assert.match(wrapper, /resolveEditForkAnchor\(/, '薄包装未委托 resolveEditForkAnchor');
    assert.match(wrapper, /upToMessageId \?\? null/, '薄包装未按 res?.upToMessageId ?? null 回退 null');
  });

  await check('A2-STRUCT-② extractSessionMessagePlainText + isSyntheticUserSessionMessage 跳过三类合成 user 帧（tool_result / <task-notification> / [Request interrupted by user*]）', () => {
    assert.ok(sdkBackend.includes('function extractSessionMessagePlainText'), '缺 extractSessionMessagePlainText');
    assert.ok(sdkBackend.includes('function isSyntheticUserSessionMessage'), '缺 isSyntheticUserSessionMessage');
    assert.ok(sdkBackend.includes('isToolResultOnlyUserSessionMessage'), '缺纯 tool_result 帧判定');
    const synSeg = topLevelFunction(sdkBackend, 'function isSyntheticUserSessionMessage');
    assert.ok(synSeg.length > 0, 'isSyntheticUserSessionMessage 函数段提取失败');
    assert.match(synSeg, /task-notification/, '合成帧判定缺 <task-notification> 唤醒帧');
    assert.match(synSeg, /Request interrupted by user/, '合成帧判定缺中断标记帧');
    // IR1-P2-02②：合成帧判定必须锚定真实 CLI XML 完整帧形态（可选 [前缀] + 整体占满全文），
    // 严禁裸 includes('<task-notification>') 把正文提及该字样的普通用户消息误判为合成帧。
    assert.doesNotMatch(synSeg, /text\.includes\('<task-notification>'\)/, '合成帧判定仍用裸 includes（正文提及 task-notification 的用户消息会被误判）');
    // 精确钉住计划指定的锚定正则形态（^ 起、\\b 词界、非贪婪 [\\s\\S]*? 跨行防跨块吞正文、</...>\\s*$ 收尾）。
    assert.ok(synSeg.includes('/^(?:\\[[^\\]]+\\]\\s*)?<task-notification'), '合成帧正则缺 ^(?:[前缀]\\s*)?<task-notification 起点锚定');
    assert.ok(synSeg.includes('<task-notification\\b[^>]*>[\\s\\S]*?<\\/task-notification>\\s*$/'), `合成帧正则形态漂移（须非贪婪且整体占满全文）：${synSeg.split('\n').filter((l) => l.includes('task-notification')).join(' | ')}`);
  });

  await check('A2-STRUCT-②b IR1-P2-02①：truncateCliSessionForEdit 第 5 参 targetUserUuid 透传给 resolveEditForkAnchor + 步骤 4 调用点传 target.sdkMessageUuid（步骤 1/4 定位同源）', () => {
    const seg = topLevelFunction(sdkBackend, 'export async function truncateCliSessionForEdit');
    assert.ok(seg.length > 0, 'truncateCliSessionForEdit 函数段提取失败');
    assert.match(seg, /targetUserUuid\?: string \| null/, 'truncateCliSessionForEdit 缺第 5 可选参 targetUserUuid?: string | null');
    // 内部 resolveEditForkAnchor 调用必须传 targetUserUuid（当前重调丢弃该参是缺陷根因）。
    const innerCall = seg.match(/resolveEditForkAnchor\(([^)]*)\)/s);
    assert.ok(innerCall, 'truncateCliSessionForEdit 未调 resolveEditForkAnchor');
    assert.match(innerCall![1], /targetUserUuid/, 'truncateCliSessionForEdit 重调 resolveEditForkAnchor 时丢弃了 targetUserUuid（步骤 4 倒序扫描误跳过目标用户消息）');
    // 步骤 4 调用点必须传 target.sdkMessageUuid（与步骤 1 预检同源）。
    const forkCall = editHandlerBody.match(/truncateCliSessionForEdit\(([^;]*?)\)/s);
    assert.ok(forkCall, '步骤 4 未调 truncateCliSessionForEdit');
    assert.match(forkCall![1], /target\.sdkMessageUuid/, '步骤 4 truncateCliSessionForEdit 调用未传 target.sdkMessageUuid（步骤 1/4 定位不同源）');
  });

  await check('A2-STRUCT-③ readForkedUuidMapFromJsonl 读取新 .jsonl forkedFrom 构建 oldUuid→newUuid 映射 + fake-SDK 磁盘缺失时 1:1 对齐回退', () => {
    assert.ok(
      /export async function readForkedUuidMapFromJsonl\(/.test(sdkBackend) || sdkBackend.includes('function readForkedUuidMapFromJsonl('),
      '缺 readForkedUuidMapFromJsonl（forkedFrom 权威映射读取）',
    );
    const seg = topLevelFunction(sdkBackend, 'function readForkedUuidMapFromJsonl');
    assert.ok(seg.length > 0, 'readForkedUuidMapFromJsonl 函数段提取失败');
    assert.match(seg, /forkedFrom/, 'readForkedUuidMapFromJsonl 未解析 forkedFrom 字段');
    assert.match(seg, /sessionId/, 'forkedFrom 结构未核 sessionId === 老 cliSessionId');
    assert.match(seg, /messageUuid/, 'forkedFrom 结构未取 messageUuid（oldUuid）');
  });

  await check('A2-STRUCT-④ truncateCliSessionForEdit 返回 { ok, newCliSessionId, uuidMap }（映射为空不阻断）', () => {
    const seg = topLevelFunction(sdkBackend, 'export async function truncateCliSessionForEdit');
    assert.ok(seg.length > 0, 'truncateCliSessionForEdit 函数段提取失败');
    assert.match(seg, /uuidMap/, 'truncateCliSessionForEdit 返回面缺 uuidMap');
    assert.match(seg, /readForkedUuidMapFromJsonl\(/, 'truncateCliSessionForEdit 未调 readForkedUuidMapFromJsonl 构建 uuidMap');
  });

  await check('A2-STRUCT-⑤ message-repo truncateSessionMessagesFromRowid 增第 5 参 uuidRemap（map/clearUnmapped/healLastAssistantUuid）同事务重映射', () => {
    const seg = topLevelFunction(messageRepoSrc, 'export function truncateSessionMessagesFromRowid');
    assert.ok(seg.length > 0, 'truncateSessionMessagesFromRowid 函数段提取失败');
    assert.match(seg, /uuidRemap/, 'truncateSessionMessagesFromRowid 缺 uuidRemap 第 5 参');
    assert.match(seg, /clearUnmapped/, 'uuidRemap 缺 clearUnmapped 清脏值语义');
    assert.match(seg, /healLastAssistantUuid/, 'uuidRemap 缺 healLastAssistantUuid 自愈回填语义');
    assert.match(seg, /db\.transaction/, '重映射必须在同一 SQLite tx() 内');
    assert.match(seg, /sdk_message_uuid/, '重映射目标列缺失');
  });

  await check('A2-STRUCT-⑥ ipc-handlers 步骤 1 调 resolveEditForkAnchor 预检 + 步骤 4 取 uuidMap + 步骤 5 传 uuidRemap（含 healLastAssistantUuid）入同事务', () => {
    assert.match(
      editHandlerBody,
      /resolveEditForkAnchor\(/,
      '步骤 1 预检未调 resolveEditForkAnchor（同时拿 upToMessageId 与 assistantUuid）',
    );
    assert.match(editHandlerBody, /uuidMap/, '步骤 4 未取 forkRes.uuidMap');
    assert.match(editHandlerBody, /uuidRemap/, '步骤 5 未传 uuidRemap');
    assert.match(editHandlerBody, /clearUnmapped:\s*true/, 'uuidRemap 未按 clearUnmapped:true 清过期脏锚点');
    assert.match(editHandlerBody, /healLastAssistantUuid/, 'uuidRemap 未传 healLastAssistantUuid（末条保留 assistant 自愈回填）');
  });

  // ============ A2 行为面：resolveEditForkAnchor / 合成帧 / 配对 tool_result（真模块直调） ============
  console.log('=== A2 · 锚点定位与合成帧行为（真模块 + 假 sdk seam） ===');

  await check('A2-UNIT-① resolveEditForkAnchor：dbPrevUuid 真实存在于活跃链且在切点前 → 采信并返回 { upToMessageId: dbPrevUuid, assistantUuid: dbPrevUuid }（成对 tool_result 前进覆盖）', async () => {
    const cli = 'a2-01-hit';
    // [u1, a1, u2, a2-tool_use, u2_tr(tool_result), u3]：dbPrevUuid=a2-tool_use 真实存在且 < 切点 u3。
    fakeSdkSessions.set(cli, [
      { type: 'user', uuid: 'u1' },
      { type: 'assistant', uuid: 'a1' },
      { type: 'user', uuid: 'u2' },
      { type: 'assistant', uuid: 'a2-tool' },
      { type: 'user', uuid: 'u2-tr', message: { content: [{ type: 'tool_result', tool_use_id: 'tu-x' }] } },
      { type: 'user', uuid: 'u3' },
    ]);
    const res = await (sdkBackendMod as unknown as { resolveEditForkAnchor: (c: string, w: string | null, d: string | null, t: string | null) => Promise<{ upToMessageId: string; assistantUuid: string } | null> }).resolveEditForkAnchor(cli, null, 'a2-tool', 'u3');
    assert.ok(res, '真实锚点应命中');
    assert.equal(res!.assistantUuid, 'a2-tool', 'assistantUuid 漂移');
    // 成对 tool_result 前进：upToMessageId 必须越过 u2-tr 收尾到 tool_result 帧（绝不留下孤儿 tool_use）。
    assert.equal(res!.upToMessageId, 'u2-tr', `成对 tool_result 未被 upToIdx 前进吸收：${res!.upToMessageId}`);
    fakeSdkSessions.delete(cli);
  });

  await check('A2-UNIT-② resolveEditForkAnchor：过期脏锚点（不在活跃链）自愈——反向找切点前最后一条 assistant 并前进成对 tool_result', async () => {
    const cli = 'a2-02-heal';
    // 存量受损形态（还原「双城天气」故障）：DB 残留旧 fork 前锚点 'stale-db-anchor'，当前活跃链已不含。
    fakeSdkSessions.set(cli, [
      { type: 'user', uuid: 'u1' },
      { type: 'assistant', uuid: 'a1a' },
      { type: 'assistant', uuid: 'a1b' },
      { type: 'user', uuid: 'u2-tr', message: { content: [{ type: 'tool_result', tool_use_id: 'tu-y' }] } },
      { type: 'user', uuid: 'u2' },
    ]);
    const res = await (sdkBackendMod as unknown as { resolveEditForkAnchor: (c: string, w: string | null, d: string | null, t: string | null) => Promise<{ upToMessageId: string; assistantUuid: string } | null> }).resolveEditForkAnchor(cli, null, 'stale-db-anchor', 'u2');
    assert.ok(res, '过期锚点必须自愈非 null（A2-02 核心断言——盲信脏值即报 Message not found）');
    assert.equal(res!.assistantUuid, 'a1b', `自愈锚点漂移：${res!.assistantUuid}（切点 u2 之前最后一条 assistant = a1b）`);
    assert.equal(res!.upToMessageId, 'u2-tr', '自愈后成对 tool_result 未被前进吸收');
    // 反向钉：绝不返回过期脏锚点本身。
    assert.notEqual(res!.upToMessageId, 'stale-db-anchor', '盲信了不在活跃链的 DB 脏锚点');
    fakeSdkSessions.delete(cli);
  });

  await check('A2-UNIT-③ resolveEditForkAnchor 跳过全部 3 类合成 user 帧定位切点（无 targetUserUuid 老会话兜底路径）', async () => {
    const cli = 'a2-03-syn';
    // 真实 user 链 [u1, a1, u2] 之后穿插三类合成帧 + 最后一条真实 user u3 之前有 a3。
    fakeSdkSessions.set(cli, [
      { type: 'user', uuid: 'u1' },
      { type: 'assistant', uuid: 'a1' },
      { type: 'user', uuid: 'u2' },
      { type: 'assistant', uuid: 'a3' },
      // ① 纯 tool_result 帧
      { type: 'user', uuid: 'syn-tr', message: { content: [{ type: 'tool_result', tool_use_id: 'tu-z' }] } },
      // ② 后台唤醒帧
      { type: 'user', uuid: 'syn-wake', message: { content: [{ type: 'text', text: '<task-notification><status>completed</status><summary>Agent "上海" 完成</summary></task-notification>' }] } },
      // ③ 中断标记帧
      { type: 'user', uuid: 'syn-int', message: { content: [{ type: 'text', text: '[Request interrupted by user]' }] } },
      { type: 'user', uuid: 'u3' },
    ]);
    const res = await (sdkBackendMod as unknown as { resolveEditForkAnchor: (c: string, w: string | null, d: string | null, t?: string | null) => Promise<{ upToMessageId: string; assistantUuid: string } | null> }).resolveEditForkAnchor(cli, null, null, undefined);
    assert.ok(res, '兜底定位失败');
    assert.equal(res!.assistantUuid, 'a3', `三类合成帧未被跳过：${res!.assistantUuid}（切点必须是最后一条真实 user u3，反查命中其前 a3）`);
    fakeSdkSessions.delete(cli);
  });

  await check('A2-UNIT-③b IR1-P2-02② 合成帧收紧正则边界：真实 XML（含 [前缀]/多行/属性）被跳过；正文提及 task-notification 的普通用户消息不被误判', async () => {
    const cli = 'a2-03b-syn-boundary';
    // 末尾一组：每轮「合成/普通帧 + 真实 user」——若帧被误判为真实 user，切点会落在错误处。
    fakeSdkSessions.set(cli, [
      { type: 'user', uuid: 'b-u1' },
      { type: 'assistant', uuid: 'b-a1' },
      // ① 带 [前缀] 的真实合成唤醒帧（应跳过）
      { type: 'user', uuid: 'b-wake-prefix', message: { content: [{ type: 'text', text: '[Request interrupted by user]\n<task-notification status="completed">多行\n通知正文</task-notification>' }] } },
      // ② 多行 XML 带属性（应跳过）
      { type: 'user', uuid: 'b-wake-multi', message: { content: [{ type: 'text', text: '<task-notification type="agent" id="x">\nline1\nline2\n</task-notification>  ' }] } },
      // ③ 正文提及字样但非整体占满（普通用户消息，不应跳过）——它才是最后一条真实 user。
      { type: 'user', uuid: 'b-real', message: { content: [{ type: 'text', text: '请解释 <task-notification> 标签' }] } },
    ]);
    const resolve = sdkBackendMod as unknown as { resolveEditForkAnchor: (c: string, w: string | null, d: string | null, t?: string | null) => Promise<{ upToMessageId: string; assistantUuid: string } | null> };
    // 无 targetUserUuid 兜底路径：应定位到最后一条真实 user b-real，其前 assistant 为 b-a1。
    const res = await resolve.resolveEditForkAnchor(cli, null, null, undefined);
    assert.ok(res, '兜底定位失败');
    assert.equal(res!.assistantUuid, 'b-a1', `合成帧正则边界漂移：assistantUuid=${res!.assistantUuid}（两类真实合成帧须跳过，b-real 为最后真实 user）`);
    // 精确 targetUserUuid 指向正文提及字样的普通用户消息：必须命中（不被误判为合成帧）。
    const precise = await resolve.resolveEditForkAnchor(cli, null, 'b-a1', 'b-real');
    assert.ok(precise && precise.upToMessageId === 'b-a1', '正文含 task-notification 的真实用户消息不能被合成帧正则吞掉');
    fakeSdkSessions.delete(cli);
  });

  // R1-BE-05：真实 CLI 在 </task-notification> 后追加结果文字的合成帧必须被跳过。
  await check('A2-UNIT-③c R1-BE-05 带 CLI 尾文的合成唤醒帧被跳过：整体为通知内容 + 已知 CLI 后缀（The cloud review produced the following findings: …），正文中间提及标签的真实消息仍保留', async () => {
    const cli = 'a2-03c-cli-trailer';
    fakeSdkSessions.set(cli, [
      { type: 'user', uuid: 't-u1' },
      { type: 'assistant', uuid: 't-a1' },
      { type: 'user', uuid: 't-u2' },
      { type: 'assistant', uuid: 't-a2' },
      // 真实 CLI 0.3.191 Cloud Review 模板：关闭标签后追加结果文字，仍属合成帧。
      { type: 'user', uuid: 't-notify', message: { content: [{ type: 'text', text: '<task-notification><task-id>example</task-id><status>completed</status><summary>Complete</summary></task-notification>\nThe cloud review produced the following findings:\n\nexample' }] } },
    ]);
    const resolve = sdkBackendMod as unknown as { resolveEditForkAnchor: (c: string, w: string | null, d: string | null, t?: string | null) => Promise<{ upToMessageId: string; assistantUuid: string } | null> };
    // 过期目标 UUID（不在活跃链）+ 无 DB 锚点 → 倒序兜底必须跳过带尾文合成帧，切到 t-u2 前 assistant t-a1。
    const res = await resolve.resolveEditForkAnchor(cli, null, null, 'stale-target');
    assert.ok(res, '带 CLI 尾文合成帧兜底定位失败');
    assert.equal(res!.upToMessageId, 't-a1', `带 CLI 尾文合成帧被误判为真实用户消息（锚点应 t-a1，实得 ${res!.upToMessageId}）`);
    // 正文中间提及标签（含尾文字样）但整体不是合成帧的真实消息：精确 target 必须命中。
    fakeSdkSessions.set(cli, [
      { type: 'user', uuid: 't-u1' },
      { type: 'assistant', uuid: 't-a1' },
      { type: 'user', uuid: 't-real', message: { content: [{ type: 'text', text: '请说明 </task-notification> 后 The cloud review produced the following findings 的含义' }] } },
    ]);
    const precise = await resolve.resolveEditForkAnchor(cli, null, 't-a1', 't-real');
    assert.ok(precise && precise.upToMessageId === 't-a1', '正文提及尾文的真实用户消息被误判为合成帧');
    fakeSdkSessions.delete(cli);
  });

  // R1-BE-05：目标 UUID 四态夹具（精确 / 缺省 / null / 过期）——过期/缺省/null 均需跳过末尾合成帧。
  await check('A2-UNIT-③d R1-BE-05 目标 UUID 四态（精确 / 缺省 / null / 过期）：带尾文合成帧位于最后一条真实用户消息之后，四态锚点均落到 t-a1（不同助手锚区分候选）', async () => {
    const cli = 'a2-03d-uuid-states';
    const notice = '<task-notification><task-id>x</task-id><status>completed</status><summary>done</summary></task-notification> The cloud review produced the following findings: x';
    const chain = [
      { type: 'user', uuid: 'f-u1' },
      { type: 'assistant', uuid: 'f-a1' },
      { type: 'user', uuid: 'f-u2' },
      { type: 'assistant', uuid: 'f-a2' },
      { type: 'user', uuid: 'f-notify', message: { content: [{ type: 'text', text: notice }] } },
    ];
    const resolve = sdkBackendMod as unknown as { resolveEditForkAnchor: (c: string, w: string | null, d: string | null, t?: string | null) => Promise<{ upToMessageId: string; assistantUuid: string } | null> };
    const anchorFor = async (label: string, target: string | undefined | null): Promise<void> => {
      fakeSdkSessions.set(cli, chain);
      const res = await resolve.resolveEditForkAnchor(cli, null, null, target);
      assert.ok(res, `${label}：定位失败`);
      assert.equal(res!.upToMessageId, 'f-a1', `${label}：合成帧误判致锚点漂移 ${res!.upToMessageId}`);
      assert.equal(res!.assistantUuid, 'f-a1', `${label}：assistantUuid 漂移 ${res!.assistantUuid}`);
    };
    await anchorFor('精确目标 f-u2', 'f-u2');
    await anchorFor('缺省目标 undefined', undefined);
    await anchorFor('null 目标', null);
    await anchorFor('过期目标', 'gone-target');
    fakeSdkSessions.delete(cli);
  });

  // LN-BE-02（P2）：Stop-hook 异步再唤醒帧——真实 CLI 二进制模板在 </task-notification> 后追加
  // `Stop hook blocking error from command "…": …`（或钩子自定义再唤醒文本）。无目标 UUID 的兜底
  // 定位必须跳过该合成帧，切在 a1 而非 a2（以不同助手锚区分候选）。
  await check('A2-UNIT-③e LN-BE-02 Stop-hook 再唤醒尾文合成帧兜底定位：无目标 UUID 切在 h-a1 而非 h-a2；正文中间提及标签的真实消息不误判', async () => {
    const cli = 'a2-03e-stophook-trailer';
    // 形式 (a)：标准 Stop-hook 错误尾文——summary 用通用 Complete，确保该帧仅凭新增白名单项命中
    //（删去白名单项即 red，满足变更约束）；形式 (b)：钩子自定义再唤醒文本——summary 用 CLI 模板
    // 的 Stop hook feedback 标记，走「整帧以合法通知结构开头 + 钩子反馈标记 → 判合成」策略。
    const frames = [
      { summary: 'Complete', trailer: 'Stop hook blocking error from command "lint": stderr text' },
      { summary: 'Stop hook feedback', trailer: 'Hook 自定义再唤醒：请继续处理剩余任务' },
    ];
    const resolve = sdkBackendMod as unknown as { resolveEditForkAnchor: (c: string, w: string | null, d: string | null, t?: string | null) => Promise<{ upToMessageId: string; assistantUuid: string } | null> };
    for (const [i, { summary, trailer }] of frames.entries()) {
      const notice = `<task-notification><task-id>x</task-id><status>completed</status><summary>${summary}</summary></task-notification> ${trailer}`;
      fakeSdkSessions.set(cli, [
        { type: 'user', uuid: 'h-u1' },
        { type: 'assistant', uuid: 'h-a1' },
        { type: 'user', uuid: 'h-u2' },
        { type: 'assistant', uuid: 'h-a2' },
        { type: 'user', uuid: `h-notify-${i}`, message: { content: [{ type: 'text', text: notice }] } },
      ]);
      const res = await resolve.resolveEditForkAnchor(cli, null, null, undefined);
      assert.ok(res, `frame${i}：兜底定位失败`);
      assert.equal(res!.upToMessageId, 'h-a1', `frame${i}：Stop-hook 尾文合成帧被误判为真实用户消息（锚点应 h-a1，实得 ${res!.upToMessageId}）`);
      assert.equal(res!.assistantUuid, 'h-a1', `frame${i}：assistantUuid 漂移 ${res!.assistantUuid}`);
    }
    // 负样本：正文中间提及尾文字样但整体是真实消息——精确目标仍命中，合成帧正则绝不误判。
    fakeSdkSessions.set(cli, [
      { type: 'user', uuid: 'h-u1' },
      { type: 'assistant', uuid: 'h-a1' },
      { type: 'user', uuid: 'h-real', message: { content: [{ type: 'text', text: '请解释 </task-notification> 后 Stop hook blocking error from command "lint" 的含义' }] } },
    ]);
    const precise = await resolve.resolveEditForkAnchor(cli, null, 'h-a1', 'h-real');
    assert.ok(precise && precise.upToMessageId === 'h-a1', '正文提及 Stop-hook 尾文的真实用户消息被误判为合成帧');
    fakeSdkSessions.delete(cli);
  });

  await check('A2-UNIT-④ resolveEditForkAnchor：getSessionMessages 空列表或抛错 → null（步骤 1 零破坏中止）', async () => {
    const empty = 'a2-04-empty';
    fakeSdkSessions.set(empty, []);
    const r1 = await (sdkBackendMod as unknown as { resolveEditForkAnchor: (c: string, w: string | null, d: string | null, t: string | null) => Promise<{ upToMessageId: string; assistantUuid: string } | null> }).resolveEditForkAnchor(empty, null, 'whatever', 'u1');
    assert.equal(r1, null, '空活跃链必须返 null');
    fakeSdkSessions.delete(empty);
  });

  await check('A2-UNIT-⑤ 废弃历史侧支不污染（R7）：fake getSessionMessages 仅返回活跃链，反查绝不命中废弃分支 UUID', async () => {
    const cli = 'a2-05-active';
    // 模拟树形 transcript：废弃侧支 [old-u, old-a] 与当前活跃链 [u1, a1, u2] 并存。
    // 真实 SDK getSessionMessages 只投影活跃链——fake 同形：列表不含 old-*。
    fakeSdkSessions.set(cli, [
      { type: 'user', uuid: 'u1' },
      { type: 'assistant', uuid: 'a1' },
      { type: 'user', uuid: 'u2' },
    ]);
    const res = await (sdkBackendMod as unknown as { resolveEditForkAnchor: (c: string, w: string | null, d: string | null, t: string | null) => Promise<{ upToMessageId: string; assistantUuid: string } | null> }).resolveEditForkAnchor(cli, null, null, 'u2');
    assert.ok(res, '活跃链定位失败');
    assert.equal(res!.assistantUuid, 'a1', '活跃链锚点漂移');
    // DB 若残留废弃侧支锚点（old-a）→ 不在活跃链 → 自愈回落 a1，绝不采信侧支。
    const healed = await (sdkBackendMod as unknown as { resolveEditForkAnchor: (c: string, w: string | null, d: string | null, t: string | null) => Promise<{ upToMessageId: string; assistantUuid: string } | null> }).resolveEditForkAnchor(cli, null, 'old-a-side-branch', 'u2');
    assert.ok(healed, '侧支脏锚点应自愈');
    assert.equal(healed!.assistantUuid, 'a1', `废弃侧支锚点污染活跃链反查：${healed!.assistantUuid}`);
    fakeSdkSessions.delete(cli);
  });

  // ============ A2 行为面：readForkedUuidMapFromJsonl（真实磁盘 JSONL + 损坏行 + 多目录扫描 + 回退） ============
  console.log('=== A2 · forkedFrom 权威映射读取（合成 JSONL 会话树） ===');

  await check('A2-UNIT-⑥ readForkedUuidMapFromJsonl：按 mungeDir 定位 <newCliSessionId>.jsonl，逐行解析 forkedFrom.sessionId===old 构建 oldUuid→newUuid（损坏行容错跳过）', async () => {
    // 隔离 fake SDK 侧 claude 配置根：readForkedUuidMapFromJsonl 以 effectiveUserHome() 派生 .claude/projects；
    // 测试进程内 buildSpawnEnv 的 USERPROFILE 来自真实 process.env——将 USERPROFILE 指向临时目录。
    const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-link-a2-home-'));
    const prevUserProfile = process.env.USERPROFILE;
    const prevHome = process.env.HOME;
    process.env.USERPROFILE = fakeHome;
    process.env.HOME = fakeHome;
    try {
      // workingDir 含 Windows 盘符与空格（计划边界值）：mungeProjectDirName 逐字符替换非 [A-Za-z0-9] → '-'。
      const workingDir = 'C:\\demo my proj\\sub';
      const munged = workingDir.replace(/[^A-Za-z0-9]/g, '-');
      const projDir = path.join(fakeHome, '.claude', 'projects', munged);
      fs.mkdirSync(projDir, { recursive: true });
      const newSid = 'new-cli-sid-6';
      const rows = [
        JSON.stringify({ type: 'user', uuid: 'new-u1', parentUuid: null, sessionId: newSid, forkedFrom: { sessionId: 'old-cli-sid-6', messageUuid: 'old-u1' }, isSidechain: false }),
        '{ this is a broken line',
        JSON.stringify({ type: 'assistant', uuid: 'new-a1', parentUuid: 'new-u1', sessionId: newSid, forkedFrom: { sessionId: 'old-cli-sid-6', messageUuid: 'old-a1' }, isSidechain: false }),
        JSON.stringify({ type: 'user', uuid: 'other-sid-row', parentUuid: null, sessionId: newSid, forkedFrom: { sessionId: 'another-old-sid', messageUuid: 'x1' }, isSidechain: false }),
      ];
      fs.writeFileSync(path.join(projDir, `${newSid}.jsonl`), rows.join('\n'), 'utf8');
      // R1-BE-06 契约钉同步：新会话活跃链可验证 UUID 集（fake getSessionMessages 投影）——
      // 仅活跃链行进入权威映射；other-sid-row 不在活跃链，仍被排除（他会话 forkedFrom 亦排除）。
      fakeSdkSessions.set(newSid, [
        { type: 'user', uuid: 'new-u1' },
        { type: 'assistant', uuid: 'new-a1' },
      ]);
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const mod = require('../src/main/modules/sdk-backend.ts') as { readForkedUuidMapFromJsonl?: (o: string, n: string, w: string | null) => Promise<Record<string, string>> };
      assert.ok(typeof mod.readForkedUuidMapFromJsonl === 'function', 'readForkedUuidMapFromJsonl 未导出（A2-UNIT-⑥ 需直调）');
      const map = await mod.readForkedUuidMapFromJsonl!('old-cli-sid-6', newSid, workingDir);
      assert.ok(map && map['old-u1'] === 'new-u1', `old-u1 映射缺失：${JSON.stringify(map)}`);
      assert.ok(map['old-a1'] === 'new-a1', `old-a1 映射缺失：${JSON.stringify(map)}`);
      assert.ok(!('x1' in (map ?? {})), `他会话 forkedFrom 泄入映射：${JSON.stringify(map)}`);
      fakeSdkSessions.delete(newSid);
    } finally {
      process.env.USERPROFILE = prevUserProfile;
      process.env.HOME = prevHome;
      try { fs.rmSync(fakeHome, { recursive: true, force: true }); } catch { /* 尽力清扫 */ }
    }
  });

  await check('A2-UNIT-⑦ readForkedUuidMapFromJsonl：主目录未命中时扫描 projects/*/<newSid>.jsonl 兜底；文件彻底缺失时回退 getSessionMessages 1:1 对齐推导', async () => {
    const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-link-a2-home2-'));
    const prevUserProfile = process.env.USERPROFILE;
    const prevHome = process.env.HOME;
    process.env.USERPROFILE = fakeHome;
    process.env.HOME = fakeHome;
    try {
      // ① 主路径目录名不匹配（写入另一 munge 目录），新 .jsonl 落 projects/other-proj/ 下——扫描兜底命中。
      const projDir = path.join(fakeHome, '.claude', 'projects', 'some-other-proj');
      fs.mkdirSync(projDir, { recursive: true });
      const newSid = 'new-cli-sid-7';
      fs.writeFileSync(
        path.join(projDir, `${newSid}.jsonl`),
        JSON.stringify({ type: 'assistant', uuid: 'sw-a1', parentUuid: null, sessionId: newSid, forkedFrom: { sessionId: 'old-cli-sid-7', messageUuid: 'sw-old-a1' }, isSidechain: false }),
        'utf8',
      );
      // R1-BE-06 契约钉同步：新会话活跃链含实际 fork 行 UUID，活跃链限定后仍命中权威映射。
      fakeSdkSessions.set(newSid, [{ type: 'assistant', uuid: 'sw-a1' }]);
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const mod = require('../src/main/modules/sdk-backend.ts') as { readForkedUuidMapFromJsonl?: (o: string, n: string, w: string | null, oldMsgs?: Array<{ type: string; uuid: string }>) => Promise<Record<string, string>> };
      const map1 = await mod.readForkedUuidMapFromJsonl!('old-cli-sid-7', newSid, 'C:\\proj-not-exists');
      assert.ok(map1 && map1['sw-old-a1'] === 'sw-a1', `扫描兜底未命中：${JSON.stringify(map1)}`);
      fakeSdkSessions.delete(newSid);

      // ② 磁盘无 .jsonl（fake SDK 内存单测形态）→ 回退按 oldMsgs/newMsgs 长度与 type 1:1 对齐推导。
      const newSid2 = 'forked-2';
      fakeSdkSessions.set('old-cli-sid-8', [
        { type: 'user', uuid: 'fb-u1' },
        { type: 'assistant', uuid: 'fb-a1' },
      ]);
      fakeSdkSessions.set(newSid2, [
        { type: 'user', uuid: 'fb-nu1' },
        { type: 'assistant', uuid: 'fb-na1' },
      ]);
      const map2 = await mod.readForkedUuidMapFromJsonl!('old-cli-sid-8', newSid2, null, [
      { type: 'user', uuid: 'fb-u1' },
      { type: 'assistant', uuid: 'fb-a1' },
    ]);
      assert.ok(map2 && map2['fb-u1'] === 'fb-nu1' && map2['fb-a1'] === 'fb-na1', `回退对齐推导缺失：${JSON.stringify(map2)}`);
      fakeSdkSessions.delete('old-cli-sid-8');
      fakeSdkSessions.delete(newSid2);
    } finally {
      process.env.USERPROFILE = prevUserProfile;
      process.env.HOME = prevHome;
      try { fs.rmSync(fakeHome, { recursive: true, force: true }); } catch { /* 尽力清扫 */ }
    }
  });

  // ============ A2 行为面：message-repo uuidRemap 同事务重映射（真实 repo 直调） ============
  console.log('=== A2 · truncateSessionMessagesFromRowid uuidRemap（真实 repo + 内存 SQLite） ===');

  await check('A2-UNIT-⑧ uuidRemap 同事务：保留行 sdk_message_uuid 批量重映射 + clearUnmapped 清过期脏值 + healLastAssistantUuid 回填末条缺锚点 assistant', () => {
    const sid = 'a2-repo-1';
    seamDb!.exec('DELETE FROM message_attachments; DELETE FROM turn_file_checkpoints; DELETE FROM messages; DELETE FROM attachments; DELETE FROM sessions;');
    seedSession(seamDb!, sid);
    // 保留区（rowid < target）：u1(有效→重映射)、u2(脏锚点 stale→clearUnmapped 清 NULL)、a3b(已有锚点→不动)、a3(末条 assistant 缺锚点→heal 回填)。
    addMessage(sid, 'u1', 'user', 'old-u1');
    addMessage(sid, 'u2', 'user', 'stale-uuid-x');
    addMessage(sid, 'a3b', 'assistant', 'keep-a3b');
    addMessage(sid, 'a3', 'assistant', null);
    // 删除区（rowid >= target）：u4 + a4。
    addMessage(sid, 'u4', 'user', 'del-u4');
    addMessage(sid, 'a4', 'assistant', 'del-a4');
    const targetRowid = messageRepo.getMessageRowid(sid, 'u4')!;
    const res = messageRepo.truncateSessionMessagesFromRowid(
      sid, targetRowid, [],
      { providerOverride: null, modelOverride: null, thinkingLevel: null, permissionMode: null },
      // map 覆盖全部有效锚点（fork 后所有保留行都应命中）；未命中的 stale-uuid-x 是过期脏值 → clearUnmapped 清 NULL。
      { map: { 'old-u1': 'new-u1', 'keep-a3b': 'new-a3b' }, clearUnmapped: true, healLastAssistantUuid: 'healed-a3' } as never,
    );
    assert.equal(res.deletedMessageIds.length, 2, `删除区漂移：${JSON.stringify(res.deletedMessageIds)}`);
    const uuidOf = (id: string): string | null => (seamDb!.prepare('SELECT sdk_message_uuid AS u FROM messages WHERE id = ?').get(id) as { u: string | null }).u;
    assert.equal(uuidOf('u1'), 'new-u1', `保留行重映射失败：${String(uuidOf('u1'))}`);
    assert.equal(uuidOf('u2'), null, `clearUnmapped 未清过期脏值：${String(uuidOf('u2'))}`);
    assert.equal(uuidOf('a3'), 'healed-a3', `末条缺锚点 assistant 未回填：${String(uuidOf('a3'))}`);
    assert.equal(uuidOf('a3b'), 'new-a3b', `有效锚点被误改：${String(uuidOf('a3b'))}`);
  });

  await check('A2-UNIT-⑨ uuidRemap 事务原子性：映射函数中途失败（非法 UUID 触发约束路径）→ 整体回滚，消息行数与截断前一致', () => {
    const sid = 'a2-repo-2';
    seamDb!.exec('DELETE FROM message_attachments; DELETE FROM turn_file_checkpoints; DELETE FROM messages; DELETE FROM attachments; DELETE FROM sessions;');
    seedSession(seamDb!, sid);
    addMessage(sid, 'u1', 'user', 'old-u1');
    addMessage(sid, 'a1', 'assistant', 'old-a1');
    addMessage(sid, 'u2', 'user', 'del-u2');
    const before = countRows(`SELECT COUNT(*) AS n FROM messages WHERE session_id = '${sid}'`);
    // 破坏注入：把 map 实现层拦截为抛错——用进程内代理不可达（repo 内部消费），改以
    // 「唯一索引约束」面注入失败：给 sdk_message_uuid 建唯一索引后，重映射制造撞键 → tx 整体回滚。
    seamDb!.exec('CREATE UNIQUE INDEX idx_a2_uuid_uniq ON messages(sdk_message_uuid) WHERE sdk_message_uuid IS NOT NULL');
    // 先插一行占用 'new-u1'（放在另一会话——同会话插入会落 rowid>=target 被 truncate 顺带删除，
    // 撞键面消失；跨会话行不受 session 范围 DELETE 影响，重映射 UPDATE 必撞唯一键）。
    seedSession(seamDb!, 'a2-repo-2-holder');
    seamDb!.prepare("INSERT INTO messages (id, session_id, role, content, event_type, sdk_message_uuid) VALUES ('holder', 'a2-repo-2-holder', 'user', 'h', 'message', 'new-u1')").run();
    let threw = '';
    try {
      const targetRowid = messageRepo.getMessageRowid(sid, 'u2')!;
      messageRepo.truncateSessionMessagesFromRowid(
        sid, targetRowid, [],
        { providerOverride: null, modelOverride: null, thinkingLevel: null, permissionMode: null },
        { map: { 'old-u1': 'new-u1' }, clearUnmapped: true, healLastAssistantUuid: null } as never,
      );
    } catch (e) {
      threw = e instanceof Error ? e.message : String(e);
    }
    assert.ok(threw.length > 0, '撞唯一键必须抛错（回滚路径未触发）');
    const after = countRows(`SELECT COUNT(*) AS n FROM messages WHERE session_id = '${sid}'`);
    // holder 在另一会话：本会话行数回滚后不变（=before）；若 u2 被删则为 before-1（破坏原子性）。
    assert.equal(after, before, `事务未整体回滚：before=${before} after=${after}（u2 已被删 = 破坏原子性）`);
    const uuidOf = (id: string): string | null => (seamDb!.prepare('SELECT sdk_message_uuid AS u FROM messages WHERE id = ?').get(id) as { u: string | null }).u;
    assert.equal(uuidOf('u1'), 'old-u1', '回滚后 u1 锚点被部分改写（重映射未随 tx 回滚）');
    seamDb!.exec('DROP INDEX idx_a2_uuid_uniq');
  });

  await check('A2-UNIT-⑩ uuidRemap 不传（undefined）时行为与既有 P7 契约 100% 一致（零回归护栏）', () => {
    const sid = 'a2-repo-3';
    seamDb!.exec('DELETE FROM message_attachments; DELETE FROM turn_file_checkpoints; DELETE FROM messages; DELETE FROM attachments; DELETE FROM sessions;');
    seedSession(seamDb!, sid);
    addMessage(sid, 'u1', 'user', 'old-u1');
    addMessage(sid, 'a1', 'assistant', 'old-a1');
    addMessage(sid, 'u2', 'user', 'del-u2');
    const targetRowid = messageRepo.getMessageRowid(sid, 'u2')!;
    const res = messageRepo.truncateSessionMessagesFromRowid(
      sid, targetRowid, [],
      { providerOverride: null, modelOverride: null, thinkingLevel: null, permissionMode: null },
    );
    assert.equal(res.deletedMessageIds.length, 1, '无 uuidRemap 时删除行为漂移');
    const uuidOf = (id: string): string | null => (seamDb!.prepare('SELECT sdk_message_uuid AS u FROM messages WHERE id = ?').get(id) as { u: string | null }).u;
    assert.equal(uuidOf('u1'), 'old-u1', '无 uuidRemap 时保留行锚点被误改');
  });

  // ============ A2 行为面：truncateCliSessionForEdit 产出 uuidMap + 端到端运行时（editLastUserMessageCore） ============
  console.log('=== A2 · 编辑重发端到端（真实 handler + 假 sdk + 假 query factory） ===');

  configMod.saveConfig({ cliPath: process.execPath, permissionMode: 'default', defaultThinkingLevel: 'off', notifyOnLeave: false });
  const win = { webContents: { send: (): void => {} }, isDestroyed: () => false, isFocused: () => true };
  ipcHandlersMod.registerIpcHandlers(win);

  // 假 query factory：消费真实 streaming prompt 首帧 + 返回成功 result 收口回合。
  interface CapturedTurn { promptUuids: string[]; options: Record<string, unknown> }
  const capturedTurns: CapturedTurn[] = [];
  // IR1-P2-06①：成功型 factory 提取为具名函数——A2-10 在截获旧流 interrupt 后立即切回本
  // factory，确保步骤 7 的新回合不会复用旧挂起 factory 再产一条「迟到正文」（否则迟到断言
  // 测的是新回合自己的假流，而非旧流迟到事件）。
  const successQueryFactory = async (params: { prompt: unknown; options: Record<string, unknown> }): Promise<unknown> => {
    const promptUuids: string[] = [];
    if (params.prompt && typeof (params.prompt as AsyncIterable<unknown>)[Symbol.asyncIterator] === 'function') {
      const it = (params.prompt as AsyncIterable<{ uuid?: string }>)[Symbol.asyncIterator]();
      const first = await it.next();
      if (!first.done && first.value) promptUuids.push(String(first.value.uuid ?? ''));
    }
    capturedTurns.push({ promptUuids, options: params.options });
    const q: Record<string | symbol, unknown> = {};
    q[Symbol.asyncIterator] = async function* (): AsyncGenerator<Record<string, unknown>, void> {
      yield {
        type: 'result', subtype: 'success', is_error: false, duration_ms: 1, num_turns: 1,
        result: 'ok', session_id: 'fake-cli-a2', total_cost_usd: 0, usage: {},
      };
    };
    q.interrupt = async (): Promise<void> => {};
    q.setPermissionMode = async (): Promise<void> => {};
    q.getContextUsage = async (): Promise<unknown> => ({ maxTokens: 200000, rawMaxTokens: 200000, totalTokens: 0, percentage: 0 });
    return q;
  };
  sdkBackendMod.__setSdkQueryFactoryForTest(successQueryFactory);

  const sleepMs = (ms: number): Promise<void> => new Promise((r) => { const t = setTimeout(r, ms); t.unref?.(); });
  async function waitForTurnIdle(sid: string, timeoutMs = 8000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (sdkBackendMod.getActiveProcess(sid) === undefined) return;
      await sleepMs(50);
    }
    throw new Error(`等待回合停稳超时：${sid}`);
  }

  function seedRuntimeSession(sid: string, cliId: string | null, opts: { permissionMode?: string | null } = {}): void {
    seamDb!.exec('DELETE FROM message_attachments; DELETE FROM turn_file_checkpoints; DELETE FROM messages; DELETE FROM attachments; DELETE FROM sessions;');
    seedSession(seamDb!, sid);
    if (cliId) seamDb!.prepare('UPDATE sessions SET cli_session_id = ? WHERE id = ?').run(cliId, sid);
    if (opts.permissionMode !== undefined) seamDb!.prepare('UPDATE sessions SET permission_mode = ? WHERE id = ?').run(opts.permissionMode, sid);
  }
  function addRuntimeMessage(sid: string, id: string, role: 'user' | 'assistant' | 'system', sdkUuid: string | null, opts: { processKind?: string | null } = {}): void {
    addMessage(sid, id, role, sdkUuid);
    if (opts.processKind) seamDb!.prepare('UPDATE messages SET process_kind = ? WHERE id = ? AND session_id = ?').run(opts.processKind, id, sid);
  }
  function invokeEdit(sid: string, payload: Record<string, unknown>): Promise<{ ok: boolean; result: { ok?: boolean; code?: string; message?: string; messageId?: string } | undefined; error?: string }> {
    return registryMod.invokeFromWeb(IPC.CHAT_EDIT_LAST_USER_MESSAGE, [sid, payload]) as never;
  }
  function editPayload(targetMessageId: string, text: string, clientMessageId: string, workspaceMode: 'chat_only' | 'rewind' = 'chat_only'): Record<string, unknown> {
    return {
      targetMessageId, text, keptOriginalAttachmentIds: [], newDraftAttachmentIds: [],
      orderedAttachmentIds: [], workspaceMode, providerOverride: null, modelOverride: null,
      thinkingLevel: null, permissionMode: null, clientMessageId,
    };
  }

  await check('A2-01 同一末条用户消息连续三次编辑重发零报错：每次 fork 成功、DB 保留行 sdk_message_uuid 链式重映射到新会话 UUID、最终上下文仅含 U1→A1→U2-v4', async () => {
    const sid = 'a2-e2e-triple';
    seedRuntimeSession(sid, 'cli-triple');
    addRuntimeMessage(sid, 'u1', 'user', 'uuid-u1');
    addRuntimeMessage(sid, 'a1', 'assistant', 'uuid-a1');
    addRuntimeMessage(sid, 'u2', 'user', 'uuid-u2');
    // 底层活跃链：与 DB 锚点同 UUID（首次编辑正常路径）。
    fakeSdkSessions.set('cli-triple', [
      { type: 'user', uuid: 'uuid-u1' },
      { type: 'assistant', uuid: 'uuid-a1' },
      { type: 'user', uuid: 'uuid-u2' },
    ]);
    const edits: Array<{ cliId: string; text: string; clientMessageId: string }> = [];
    let currentCli = 'cli-triple';
    // IR1-P2-06②：隔离 claude 配置根——确保 readForkedUuidMapFromJsonl 走 fake getSessionMessages
    // 回退通道（预登记的新会话 uuid 链），绝不误读真实用户目录残留 .jsonl。
    const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-link-a2-chain-'));
    const prevUserProfile = process.env.USERPROFILE;
    const prevHome = process.env.HOME;
    process.env.USERPROFILE = fakeHome;
    process.env.HOME = fakeHome;
    try {
    for (let i = 2; i <= 4; i++) {
      // 每次编辑前：底层活跃链 = 上一轮 fork 后的新会话内容（保留 u1/a1 的映射后 uuid + 新一轮 user）。
      // IR1-P2-06②：删掉此处原「硬编码覆盖上一轮 fakeSdkSessions 重映射结果」——新链在上一轮
      // 循环末尾按真实 DB 映射后 uuid 登记，此处绝不覆盖。
      const cmid = i === 2 ? '8a2b3c4d-e6f7-4a8b-9c0d-1e2f3a4b5c6d' : i === 3 ? '8a3b3c4d-e6f7-4a8b-9c0d-1e2f3a4b5c6d' : '8a4b3c4d-e6f7-4a8b-9c0d-1e2f3a4b5c6d';
      // 编辑目标 = 当前最后一条真实 user 行 id（第 1 次为 u2；第 N 次为上一次编辑的新 user 行）。
      const targetId = (seamDb!.prepare("SELECT id FROM messages WHERE session_id = ? AND role = 'user' AND parent_agent_id IS NULL ORDER BY rowid DESC LIMIT 1").get(sid) as { id: string }).id;
      // 本轮 fork 新会话预登记：u1/a1 两条保留行给全新 uuid，使 readForkedUuidMapFromJsonl
      // 回退通道产出权威 oldUuid→newUuid 映射（链式重映射的被测真值）。
      const expectedForkIdx = fakeSdkCalls.fork.length + 1;
      const newCli = `forked-${expectedForkIdx}`;
      const expectedU1 = `chain-u1-r${i}`;
      const expectedA1 = `chain-a1-r${i}`;
      fakeSdkSessions.set(newCli, [
        { type: 'user', uuid: expectedU1 },
        { type: 'assistant', uuid: expectedA1 },
      ]);
      // 编辑前保留行锚点（本轮截断应精准落在其上一轮 assistant 边界）。
      const beforeU1 = (seamDb!.prepare('SELECT sdk_message_uuid AS u FROM messages WHERE id = ?').get('u1') as { u: string | null }).u;
      const beforeA1 = (seamDb!.prepare('SELECT sdk_message_uuid AS u FROM messages WHERE id = ?').get('a1') as { u: string | null }).u;
      const inv = await invokeEdit(sid, editPayload(targetId, `编辑后的新文本 v${i}`, cmid));
      const result = inv.ok ? (inv.result as { ok?: boolean; code?: string; message?: string }) : undefined;
      assert.ok(inv.ok && result?.ok === true, `第 ${i - 1} 次编辑重发失败：${JSON.stringify(inv.ok ? result : inv.error)}（连续多次编辑报 Message ... not found 即本用例核心回归）`);
      // fork 已发生且 upToMessageId 精准命中上一轮末条 assistant 的旧 uuid（步骤 1/4 同源）。
      const forkCall = fakeSdkCalls.fork[fakeSdkCalls.fork.length - 1];
      assert.equal(fakeSdkCalls.fork.length, expectedForkIdx, `第 ${i - 1} 次编辑 fork 次序漂移`);
      assert.equal(forkCall.upToMessageId, beforeA1, `第 ${i - 1} 次编辑 fork 锚点未精准落在上一轮 assistant：${String(forkCall.upToMessageId)}（期望 ${String(beforeA1)}）`);
      // 步骤 4 后 DB cli_session_id 已切到本轮 fork 会话。
      const rowCli = (seamDb!.prepare('SELECT cli_session_id AS c FROM sessions WHERE id = ?').get(sid) as { c: string | null }).c;
      assert.equal(rowCli, newCli, `第 ${i - 1} 次编辑后 cli_session_id 未切到本轮 fork：${String(rowCli)}`);
      // IR1-P2-06②：精确断言每轮保留行链式重映射到本轮 fork 新 uuid（一一相等，不再仅 !== null）。
      const mappedU1 = (seamDb!.prepare('SELECT sdk_message_uuid AS u FROM messages WHERE id = ?').get('u1') as { u: string | null }).u;
      const mappedA1 = (seamDb!.prepare('SELECT sdk_message_uuid AS u FROM messages WHERE id = ?').get('a1') as { u: string | null }).u;
      assert.equal(mappedU1, expectedU1, `第 ${i - 1} 次编辑 u1 链式重映射漂移：${String(mappedU1)}（期望 ${expectedU1}，链首 ${String(beforeU1)}）`);
      assert.equal(mappedA1, expectedA1, `第 ${i - 1} 次编辑 a1 链式重映射漂移：${String(mappedA1)}（期望 ${expectedA1}，链首 ${String(beforeA1)}）`);
      edits.push({ cliId: rowCli ?? '', text: `v${i}`, clientMessageId: cmid });
      // 下一轮迭代：模拟上一轮新回合已落库（v${i} user 行 + 回复 assistant 行）。
      await waitForTurnIdle(sid);
      const newUserRow = (seamDb!.prepare("SELECT id, sdk_message_uuid AS u FROM messages WHERE session_id = ? AND role = 'user' ORDER BY rowid DESC LIMIT 1").get(sid) as { id: string; u: string | null });
      assert.ok(newUserRow, `第 ${i - 1} 次编辑新 user 行未落库`);
      // 下一轮编辑的 fake 活跃链 = 本轮映射后 u1/a1 uuid + 新回合 user uuid（真实 DB 值，不硬编码覆盖）。
      currentCli = rowCli ?? currentCli;
      fakeSdkSessions.set(currentCli, [
        { type: 'user', uuid: mappedU1 },
        { type: 'assistant', uuid: mappedA1 },
        { type: 'user', uuid: newUserRow.u ?? cmid },
      ]);
    }
    } finally {
      process.env.USERPROFILE = prevUserProfile;
      process.env.HOME = prevHome;
      try { fs.rmSync(fakeHome, { recursive: true, force: true }); } catch { /* 尽力清扫 */ }
    }
    // 终态：U1→A1 完整保留、u2 原行已随第一次截断删除（v1 不残留）。
    const hasOldU2 = seamDb!.prepare("SELECT 1 AS h FROM messages WHERE id = 'u2'").get();
    assert.ok(!hasOldU2, '首次截断后旧 u2 行仍残留（未删除）');
    const users = seamDb!.prepare("SELECT content FROM messages WHERE session_id = ? AND role = 'user' ORDER BY rowid ASC").all(sid) as { content: string }[];
    const usersAll = seamDb!.prepare("SELECT id, content, sdk_message_uuid AS u FROM messages WHERE session_id = ? AND role = 'user' ORDER BY rowid ASC").all(sid) as Array<{ id: string; content: string; u: string | null }>;
    // 行为规范 §A2-01：最终上下文完整保留 U1→A1，且仅含 U2-v4 及其新回复（不含已撤回的 v1/v2/v3）
    // → user 行 = 保留的 u1 + 最后一次编辑的新 user（v4）= 2 行；v1/v2/v3 均不得残留。
    assert.equal(users.length, 2, `终态 user 行数漂移：${users.length}（应仅剩 u1 + 最后一次编辑 v4；rows=${JSON.stringify(usersAll)}）`);
    assert.ok(!usersAll.some((r) => r.content.includes('v1') || r.content.includes('v2') || r.content.includes('v3')), `已撤回的 v1/v2/v3 残留：${JSON.stringify(usersAll)}`);
    assert.equal(usersAll[usersAll.length - 1].content, '编辑后的新文本 v4', `最后一条 user 内容漂移：${usersAll[usersAll.length - 1].content}`);
    fakeSdkSessions.delete('cli-triple');
  });

  await check('A2-02 存量已分叉失效锚点会话自动自愈：DB 锚点不在当前底层会话 → 回落活跃链实际记录定位成功截断，不报错无需重建', async () => {
    const sid = 'a2-e2e-heal';
    seedRuntimeSession(sid, 'cli-heal');
    // DB 残留旧分支锚点（stale fork 前 uuid）；底层活跃链为分叉后的另一组 uuid。
    addRuntimeMessage(sid, 'u1', 'user', 'old-fork-u1');
    addRuntimeMessage(sid, 'a1', 'assistant', 'old-fork-a1');
    addRuntimeMessage(sid, 'u2', 'user', 'stale-u2');
    fakeSdkSessions.set('cli-heal', [
      { type: 'user', uuid: 'new-u1' },
      { type: 'assistant', uuid: 'new-a1' },
      { type: 'user', uuid: 'new-u2' },
    ]);
    const forksBefore = fakeSdkCalls.fork.length;
    const cmid = 'd1e2f3a4-b5c6-4d7e-8f9a-0b1c2d3e4f5a';
    const inv = await invokeEdit(sid, editPayload('u2', '自愈编辑', cmid));
    const result = inv.ok ? (inv.result as { ok?: boolean; code?: string; message?: string }) : undefined;
    assert.ok(inv.ok && result?.ok === true, `存量失效锚点编辑应自愈成功：${JSON.stringify(inv.ok ? result : inv.error)}`);
    assert.ok(fakeSdkCalls.fork.length > forksBefore, '自愈路径未触发 forkSession');
    const forkCall = fakeSdkCalls.fork[fakeSdkCalls.fork.length - 1];
    // 截断锚点必须落在当前活跃链实际记录（new-a1），绝不盲信 DB 过期锚点。
    assert.equal(forkCall.upToMessageId, 'new-a1', `自愈截断锚点漂移：${String(forkCall.upToMessageId)}`);
    await waitForTurnIdle(sid);
    fakeSdkSessions.delete('cli-heal');
  });

  await check('A2-03 上一轮末尾成对 tool_use/tool_result 不断链：截断边界保留完整 tool_result 帧，fork 后底层会话无孤儿 tool_use', async () => {
    const cli = 'cli-tools';
    const sid = 'a2-e2e-tools';
    seedRuntimeSession(sid, cli);
    addRuntimeMessage(sid, 'u1', 'user', 't-u1');
    addRuntimeMessage(sid, 'a1', 'assistant', 't-a1');
    addRuntimeMessage(sid, 'u2', 'user', 't-u2');
    fakeSdkSessions.set(cli, [
      { type: 'user', uuid: 't-u1' },
      { type: 'assistant', uuid: 't-a2-tool' }, // tool_use 帧
      { type: 'user', uuid: 't-u2-tr', message: { content: [{ type: 'tool_result', tool_use_id: 'tu-tools' }] } },
      { type: 'user', uuid: 't-u2' },
    ]);
    const inv = await invokeEdit(sid, editPayload('u2', '工具轮编辑', 'e1f2a3b4-c5d6-4e7f-8a9b-0c1d2e3f4a5b'));
    const result = inv.ok ? (inv.result as { ok?: boolean; code?: string; message?: string }) : undefined;
    assert.ok(inv.ok && result?.ok === true, `工具轮编辑失败：${JSON.stringify(inv.ok ? result : inv.error)}`);
    const forkCall = fakeSdkCalls.fork[fakeSdkCalls.fork.length - 1];
    // 截断锚点必须吸收紧随成对 tool_result（t-u2-tr），绝不在 tool_use 帧（t-a2-tool）腰斩。
    assert.equal(forkCall.upToMessageId, 't-u2-tr', `成对 tool_result 未被保留：${String(forkCall.upToMessageId)}（孤儿 tool_use 破坏对话协议）`);
    assert.notEqual(forkCall.upToMessageId, 't-a2-tool', '截断锚点落在 tool_use 帧（撕裂成对调用）');
    await waitForTurnIdle(sid);
    fakeSdkSessions.delete(cli);
  });

  await check('A2-04 目标轮穿插 3 类合成 user 帧：定位与截断全部跳过（回落定位落在合成帧之前的真实 assistant 并吸收成对 tool_result，绝不含合成帧 uuid）', async () => {
    const cli = 'cli-syn';
    const sid = 'a2-e2e-syn';
    seedRuntimeSession(sid, cli);
    // DB 侧：a1 锚点为已分叉失效值（stale-s-a1 不在当前活跃链），u2 行锚点 = s-u3（链中最后一条真实 user）。
    addRuntimeMessage(sid, 'u1', 'user', 's-u1');
    addRuntimeMessage(sid, 'a1', 'assistant', 'stale-s-a1');
    addRuntimeMessage(sid, 'u2', 'user', 's-u3');
    // 底层活跃链：s-a2 之后穿插 3 类合成 user 帧，最后一条真实 user s-u3 尾随其后。
    fakeSdkSessions.set(cli, [
      { type: 'user', uuid: 's-u1' },
      { type: 'assistant', uuid: 's-a1' },
      { type: 'user', uuid: 's-u2' },
      { type: 'assistant', uuid: 's-a2' },
      { type: 'user', uuid: 's-tr', message: { content: [{ type: 'tool_result', tool_use_id: 'tu-s' }] } },
      { type: 'user', uuid: 's-wake', message: { content: [{ type: 'text', text: '<task-notification><status>completed</status><summary>done</summary></task-notification>' }] } },
      { type: 'user', uuid: 's-int', message: { content: [{ type: 'text', text: '[Request interrupted by user]' }] } },
      { type: 'user', uuid: 's-u3' },
    ]);
    // 编辑最后一条真实 user（s-u3）：切点 = s-u3（跳过其前全部合成帧），过期锚点自愈反查
    // 命中合成帧之前的 s-a2，并前进吸收紧随成对 tool_result 帧 s-tr（绝不撕裂配对）。
    const inv = await invokeEdit(sid, editPayload('u2', '合成帧编辑', 'f2a3b4c5-d6e7-4f8a-9b0c-1d2e3f4a5b6c'));
    const result = inv.ok ? (inv.result as { ok?: boolean; code?: string; message?: string }) : undefined;
    assert.ok(inv.ok && result?.ok === true, `合成帧会话编辑失败：${JSON.stringify(inv.ok ? result : inv.error)}`);
    const forkCall = fakeSdkCalls.fork[fakeSdkCalls.fork.length - 1];
    assert.equal(forkCall.upToMessageId, 's-tr', `合成帧污染截断锚点：${String(forkCall.upToMessageId)}（应落 s-tr = s-a2 + 成对 tool_result 吸收）`);
    await waitForTurnIdle(sid);
    fakeSdkSessions.delete(cli);
  });

  await check('A2-11 IR1-P2-02② 用户正文含 <task-notification> 字样（非合成帧形态）编辑重发零破坏：预检与截断精准落在上一轮边界，运行中进程未被提前中止、SQLite 消息未动、工作区文件未变（非失败路径的零破坏铁律）', async () => {
    const sid = 'a2-e2e-prose-tasknotif';
    const cli = 'cli-prose-tasknotif';
    seedRuntimeSession(sid, cli);
    addRuntimeMessage(sid, 'p-u1', 'user', 'p-u1');
    addRuntimeMessage(sid, 'p-a1', 'assistant', 'p-a1');
    // 目标用户消息正文提及 <task-notification>（如讨论 XML 格式），但整体不是合成帧形态。
    const prose = '请解释一下 <task-notification> 标签的用法，它和 </task-notification> 怎么配对？';
    addRuntimeMessage(sid, 'p-u2', 'user', 'p-u2');
    fakeSdkSessions.set(cli, [
      { type: 'user', uuid: 'p-u1' },
      { type: 'assistant', uuid: 'p-a1' },
      { type: 'user', uuid: 'p-u2', message: { content: [{ type: 'text', text: prose }] } },
    ]);
    // 隔离 claude 配置根：避免真实用户目录残留 .jsonl 干扰 uuidMap。
    const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-link-a2-prose-'));
    const prevUserProfile = process.env.USERPROFILE;
    const prevHome = process.env.HOME;
    process.env.USERPROFILE = fakeHome;
    process.env.HOME = fakeHome;
    // 工作区哨兵文件：验证 chat_only 模式编辑绝不触碰磁盘文件。
    const sentinelDir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-link-a2-ws-'));
    const sentinel = path.join(sentinelDir, 'sentinel.txt');
    const sentinelBefore = 'unchanged-sentinel-content';
    fs.writeFileSync(sentinel, sentinelBefore, 'utf8');
    try {
      const beforeMsgs = seamDb!.prepare('SELECT id, content, sdk_message_uuid FROM messages WHERE session_id = ? ORDER BY rowid').all(sid) as Array<{ id: string; content: string; sdk_message_uuid: string | null }>;
      const killBefore = killEditSpy.calls;
      const forksBefore = fakeSdkCalls.fork.length;
      const inv = await invokeEdit(sid, editPayload('p-u2', '改写的正文（仍含 <task-notification> 讨论）', 'c1d2e3f4-a5b6-4c7d-8e9f-0a1b2c3d4e5f'));
      const result = inv.ok ? (inv.result as { ok?: boolean; code?: string; message?: string }) : undefined;
      assert.ok(inv.ok && result?.ok === true, `正文含 task-notification 的用户消息编辑失败：${JSON.stringify(inv.ok ? result : inv.error)}`);
      // ① 预检与步骤 4 截断定位完全同源：fork upToMessageId 精准落在目标用户消息上一轮边界 p-a1。
      const forkCall = fakeSdkCalls.fork[fakeSdkCalls.fork.length - 1];
      assert.equal(forkCall.upToMessageId, 'p-a1', `正文含 task-notification 被误判为合成帧，致截断定位漂移：${String(forkCall.upToMessageId)}（期望 p-a1）`);
      assert.ok(fakeSdkCalls.fork.length > forksBefore, '未触发 forkSession');
      // ② 零破坏铁律·运行中进程未被提前中止：预检通过后的 stop 是合法步骤（step 2）；
      //   本断言核验非「失败路径提前 stop」——编辑成功且 killEditSpy 恰增 1（仅步骤 2 一次）。
      assert.equal(killEditSpy.calls - killBefore, 1, '编辑过程 stop 调用次数漂移（非失败路径不得多次提前中止）');
      // ③ 零破坏铁律·SQLite 消息记录：被截目标是 p-u2（合法删除），保留区 p-u1/p-a1 内容与锚点分毫未动。
      const kept = seamDb!.prepare("SELECT id, content, sdk_message_uuid FROM messages WHERE session_id = ? AND id IN ('p-u1','p-a1') ORDER BY rowid").all(sid) as Array<{ id: string; content: string; sdk_message_uuid: string | null }>;
      assert.deepEqual(kept, beforeMsgs.filter((m) => m.id === 'p-u1' || m.id === 'p-a1'), `保留区消息被破坏：${JSON.stringify(kept)}`);
      // ④ 零破坏铁律·工作区文件字节级未变（chat_only 模式绝不触碰磁盘）。
      assert.equal(fs.readFileSync(sentinel, 'utf8'), sentinelBefore, 'chat_only 编辑改写了工作区文件');
      await waitForTurnIdle(sid);
    } finally {
      process.env.USERPROFILE = prevUserProfile;
      process.env.HOME = prevHome;
      try { fs.rmSync(fakeHome, { recursive: true, force: true }); } catch { /* 尽力清扫 */ }
      try { fs.rmSync(sentinelDir, { recursive: true, force: true }); } catch { /* 尽力清扫 */ }
    }
    fakeSdkSessions.delete(cli);
  });

  // BE-09：A2-11 补「步骤 1 预检失败」三不变量——活进程持有 + 会话 working_dir 字节哨兵 +
  // SQLite 快照比对；精确/倒序锚点的第 5 参与正则回退由 A2-UNIT-③（上）独立覆盖，此处只钉
  // 预检失败零副作用（活进程/哨兵/SQLite 三面）。
  await check('A2-11b BE-09 预检失败三不变量：活进程不被提前中止 + working_dir 字节哨兵未变 + SQLite 消息/检查点快照完全一致（精确目标/倒序候选见 A2-UNIT-③）', async () => {
    const sid = 'a2-e2e-precheck-fail-invariants';
    const cli = 'cli-precheck-fail-invariants';
    seedRuntimeSession(sid, cli);
    addRuntimeMessage(sid, 'u1', 'user', 'b-u1');
    addRuntimeMessage(sid, 'a1', 'assistant', 'b-a1');
    addRuntimeMessage(sid, 'u2', 'user', 'b-u2');
    // 精确目标 u2 / 倒序候选 a1 给出不同锚点：预检调用 resolvePrevAssistantUuidForEdit 的第 5 参
    // 必须分别收到 b-u2 / b-a1（形态钉由结构断言承担，此处行为只验预检失败后零副作用）。
    seamDb!.prepare("INSERT INTO turn_file_checkpoints (session_id, message_id, path, tool_name, tool_use_id, input_json, input_truncated, after_content, after_truncated, binary, snapshot_state) VALUES (?, 'u2', 'b.txt', 'Write', 'tu-b', NULL, 0, NULL, 0, 0, 'disk')").run(sid);
    // working_dir 指向真实字节哨兵目录：检测「预检失败仍触碰工作区」。
    const sentinelRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-link-a2-be09-ws-'));
    const sentinelFile = path.join(sentinelRoot, 'ra.txt');
    const sentinelBefore = Buffer.from('be09-precheck-fail-sentinel-before');
    fs.writeFileSync(sentinelFile, sentinelBefore);
    seamDb!.prepare('UPDATE sessions SET working_dir = ? WHERE id = ?').run(sentinelRoot, sid);
    // 活进程：真实 spawn 一个受控 query（挂起），预检失败后句柄必须仍在（不得被步骤 2 提前停）。
    let releaseOld: (() => void) | null = null;
    const oldDone = new Promise<void>((r) => { releaseOld = r; });
    let queryInterrupted = 0;
    sdkBackendMod.__setSdkQueryFactoryForTest(async () => {
      const q: Record<string | symbol, unknown> = {};
      q[Symbol.asyncIterator] = async function* (): AsyncGenerator<Record<string, unknown>, void> {
        await oldDone;
      };
      q.interrupt = async () => { queryInterrupted += 1; };
      q.setPermissionMode = async () => {};
      q.getContextUsage = async () => ({ maxTokens: 0, rawMaxTokens: 0, totalTokens: 0, percentage: 0 });
      return q as never;
    });
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const registry2 = require('../src/main/ipc-registry.ts') as { invokeFromWeb(channel: string, args: unknown[]): Promise<{ ok: boolean; result?: unknown; error?: string }> };
    await registry2.invokeFromWeb(IPC.CHAT_SEND, [sid, { text: '预检失败前活跃回合', attachmentIds: [], clientMessageId: 'd1e2f3a4-b5c6-4d7e-8f90-a1b2c3d4e5f6' }]);
    await sleepMs(200);
    const activeBefore = sdkBackendMod.getActiveProcess(sid);
    assert.ok(activeBefore !== undefined, '夹具须先持有活进程（预检失败不变量前提断裂）');
    const beforeMsgs = seamDb!.prepare('SELECT id, content, sdk_message_uuid FROM messages WHERE session_id = ? ORDER BY rowid').all(sid) as Array<{ id: string; content: string; sdk_message_uuid: string | null }>;
    const beforeCk = seamDb!.prepare("SELECT message_id, path FROM turn_file_checkpoints WHERE session_id = ? ORDER BY rowid").all(sid) as Array<{ message_id: string; path: string }>;
    const killBefore = killEditSpy.calls;
    const forksBefore = fakeSdkCalls.fork.length;
    // 底层会话损坏 → 步骤 1 预检失败（FORK_FAILED），步骤 2 停稳/fork/工作区均不得发生。
    const origGet = fakeSdkSessions.get.bind(fakeSdkSessions);
    fakeSdkSessions.get = (id: string) => {
      if (id === cli) throw new Error('transcript corrupted for precheck');
      return origGet(id);
    };
    try {
      const be09Target = (seamDb!.prepare("SELECT id FROM messages WHERE session_id = ? AND role = 'user' AND parent_agent_id IS NULL ORDER BY rowid DESC LIMIT 1").get(sid) as { id: string }).id;
      const inv = await invokeEdit(sid, editPayload(be09Target, '预检失败编辑', 'e2f3a4b5-c6d7-4e8f-90a1-b2c3d4e5f6a7'));
      const result = inv.ok ? (inv.result as { ok?: boolean; code?: string }) : undefined;
      assert.ok(inv.ok && result?.ok === false && result?.code === 'FORK_FAILED', `预检失败未返回 FORK_FAILED：${JSON.stringify(inv.ok ? result : inv.error)}`);
      assert.equal(killEditSpy.calls - killBefore, 0, '活进程在步骤 1 预检失败时被提前中止（步骤 2 泄漏）');
      assert.equal(queryInterrupted, 0, '活进程 query.interrupt 被提前调用（运行句柄不变量破坏）');
      assert.notEqual(sdkBackendMod.getActiveProcess(sid), undefined, '活进程句柄在预检失败后消失');
      assert.equal(fakeSdkCalls.fork.length, forksBefore, '预检失败仍触发 forkSession');
      const afterMsgs = seamDb!.prepare('SELECT id, content, sdk_message_uuid FROM messages WHERE session_id = ? ORDER BY rowid').all(sid) as Array<{ id: string; content: string; sdk_message_uuid: string | null }>;
      const afterCk = seamDb!.prepare("SELECT message_id, path FROM turn_file_checkpoints WHERE session_id = ? ORDER BY rowid").all(sid) as Array<{ message_id: string; path: string }>;
      assert.deepEqual(afterMsgs, beforeMsgs, '预检失败改写 SQLite 消息快照');
      assert.deepEqual(afterCk, beforeCk, '预检失败改写 SQLite 检查点快照');
      assert.deepEqual(fs.readFileSync(sentinelFile), sentinelBefore, '预检失败改写工作目录字节哨兵');
    } finally {
      fakeSdkSessions.get = origGet;
      (releaseOld as (() => void) | null)?.();
      try { fs.rmSync(sentinelRoot, { recursive: true, force: true }); } catch { /* 尽力清扫 */ }
      try { (sdkBackendMod as unknown as { killProcess(id: string, r: string): void }).killProcess(sid, 'session_cleanup'); } catch { /* 尽力清扫 */ }
    }
  });

  await check('A2-05 首条真实用户消息（其后含多轮后台唤醒回复）编辑清零重建：清 cli_session_id + 删全部消息（含唤醒合成帧），零 fork', async () => {
    const sid = 'a2-e2e-first';
    seedRuntimeSession(sid, 'cli-first');
    addRuntimeMessage(sid, 'u1', 'user', 'f-u1');
    addRuntimeMessage(sid, 'wake1', 'system', null, { processKind: 'system:task_notification' });
    addRuntimeMessage(sid, 'a1', 'assistant', 'f-a1');
    addRuntimeMessage(sid, 'wake2', 'system', null, { processKind: 'system:task_notification' });
    addRuntimeMessage(sid, 'a2', 'assistant', 'f-a2');
    const forksBefore = fakeSdkCalls.fork.length;
    const inv = await invokeEdit(sid, editPayload('u1', '首条编辑重建', 'a3b4c5d6-e7f8-4a9b-8c1d-2e3f4a5b6c7d'));
    const result = inv.ok ? (inv.result as { ok?: boolean; code?: string; message?: string }) : undefined;
    assert.ok(inv.ok && result?.ok === true, `首条消息编辑失败：${JSON.stringify(inv.ok ? result : inv.error)}`);
    assert.equal(fakeSdkCalls.fork.length, forksBefore, '首条消息编辑绝不得走 forkSession（isFirstUserMsg 路径）');
    const rowCli = (seamDb!.prepare('SELECT cli_session_id AS c FROM sessions WHERE id = ?').get(sid) as { c: string | null }).c;
    assert.equal(rowCli, null, `首条编辑后 cli_session_id 未清空：${String(rowCli)}`);
    const n = countRows(`SELECT COUNT(*) AS n FROM messages WHERE session_id = '${sid}'`);
    assert.ok(n >= 1, '新 user 行未落库');
    const wakes = countRows(`SELECT COUNT(*) AS n FROM messages WHERE session_id = '${sid}' AND process_kind = 'system:task_notification'`);
    assert.equal(wakes, 0, `旧唤醒通知记录残留：${wakes}`);
    const asst = countRows(`SELECT COUNT(*) AS n FROM messages WHERE session_id = '${sid}' AND role = 'assistant'`);
    assert.equal(asst, 0, `旧唤醒回复 assistant 残留：${asst}`);
    await waitForTurnIdle(sid);
  });

  await check('A2-07 前置预检失败零破坏：底层会话记录损坏（getSessionMessages 抛错）→ FORK_FAILED，进程未停稳、消息行与 checkpoint 分毫未动、fork/rewind 零调用', async () => {
    const sid = 'a2-e2e-broken';
    seedRuntimeSession(sid, 'cli-broken');
    addRuntimeMessage(sid, 'u1', 'user', 'b-u1');
    addRuntimeMessage(sid, 'a1', 'assistant', 'b-a1');
    addRuntimeMessage(sid, 'u2', 'user', 'b-u2');
    seamDb!.prepare("INSERT INTO turn_file_checkpoints (session_id, message_id, path, tool_name, tool_use_id, input_json, input_truncated, after_content, after_truncated, binary, snapshot_state) VALUES (?, 'u2', 'b.txt', 'Write', 'tu-b', NULL, 0, NULL, 0, 0, 'disk')").run(sid);
    // 底层会话损坏：getSessionMessages 抛错（fake seam 抛错形态）。
    const origGet = fakeSdkSessions.get.bind(fakeSdkSessions);
    fakeSdkSessions.get = (id: string) => {
      if (id === 'cli-broken') throw new Error('transcript corrupted');
      return origGet(id);
    };
    const before = { msgs: countRows(`SELECT COUNT(*) AS n FROM messages WHERE session_id = '${sid}'`), ck: countRows(`SELECT COUNT(*) AS n FROM turn_file_checkpoints t JOIN messages m ON m.id = t.message_id WHERE m.session_id = '${sid}'`) };
    killEditSpy.calls = 0;
    const forksBefore = fakeSdkCalls.fork.length;
    try {
      const inv = await invokeEdit(sid, editPayload('u2', '损坏会话编辑', 'b4c5d6e7-f8a9-4b0c-9d2e-3f4a5b6c7d8e'));
      const result = inv.ok ? (inv.result as { ok?: boolean; code?: string }) : undefined;
      assert.ok(inv.ok, `invoke 失败：${inv.error ?? ''}`);
      assert.equal(result?.ok, false, '损坏会话必须拒绝编辑');
      assert.equal(result?.code, 'FORK_FAILED', `损坏会话错误码漂移：${result?.code}`);
      assert.equal(killEditSpy.calls, 0, '步骤 1 预检失败不得进入步骤 2 停稳');
      assert.equal(fakeSdkCalls.fork.length, forksBefore, '预检失败不得触发 forkSession');
      const after = { msgs: countRows(`SELECT COUNT(*) AS n FROM messages WHERE session_id = '${sid}'`), ck: countRows(`SELECT COUNT(*) AS n FROM turn_file_checkpoints t JOIN messages m ON m.id = t.message_id WHERE m.session_id = '${sid}'`) };
      assert.deepEqual(after, before, `预检失败破坏本地历史：${JSON.stringify({ before, after })}`);
    } finally {
      fakeSdkSessions.get = origGet;
    }
  });

  await check('A2-08 rewind 失败绝不 fork：文件回滚失败 → REWIND_FAILED 返回且本地消息与底层会话分毫未动（先文件回滚后历史截断铁律）', async () => {
    const sid = 'a2-e2e-rewindfail';
    seedRuntimeSession(sid, 'cli-rewindfail');
    addRuntimeMessage(sid, 'u1', 'user', 'r-u1');
    addRuntimeMessage(sid, 'a1', 'assistant', 'r-a1');
    addRuntimeMessage(sid, 'u2', 'user', 'r-u2');
    seamDb!.prepare("INSERT INTO turn_file_checkpoints (session_id, message_id, path, tool_name, tool_use_id, input_json, input_truncated, after_content, after_truncated, binary, snapshot_state) VALUES (?, 'u2', 'r2.txt', 'Write', 'tu-r2', NULL, 0, NULL, 0, 0, 'disk')").run(sid);
    fakeSdkSessions.set('cli-rewindfail', [
      { type: 'user', uuid: 'r-u1' },
      { type: 'assistant', uuid: 'r-a1' },
      { type: 'user', uuid: 'r-u2' },
    ]);
    // rewindFiles 失败：rewindSessionFilesBeforeFork 依赖 resolveExecutable(config.cliPath)——cliPath
    // 指向不存在文件时 rewind 面返 ok:false（REWIND_FAILED），fork 必未发生。
    const forksBefore = fakeSdkCalls.fork.length;
    const before = countRows(`SELECT COUNT(*) AS n FROM messages WHERE session_id = '${sid}'`);
    const savedCliPath = (await import('../src/main/modules/config-manager.ts') as { getConfig(): { cliPath: string } }).getConfig().cliPath;
    configMod.saveConfig({ cliPath: 'Z:\\definitely-not-exist\\claude-nowhere.exe' });
    try {
      const inv = await invokeEdit(sid, editPayload('u2', 'rewind失败编辑', 'c5d6e7f8-a9b0-4c1d-8e3f-4a5b6c7d8e9f', 'rewind'));
      const result = inv.ok ? (inv.result as { ok?: boolean; code?: string }) : undefined;
      assert.ok(inv.ok, `invoke 失败：${inv.error ?? ''}`);
      assert.equal(result?.ok, false, 'rewind 失败必须拒绝');
      assert.equal(result?.code, 'REWIND_FAILED', `rewind 失败错误码漂移：${result?.code}`);
      assert.equal(fakeSdkCalls.fork.length, forksBefore, 'rewind 失败后不得 forkSession（先回滚后截断铁律）');
      const after = countRows(`SELECT COUNT(*) AS n FROM messages WHERE session_id = '${sid}'`);
      assert.equal(after, before, 'rewind 失败后本地消息被删（破坏一致性）');
      const rowCli = (seamDb!.prepare('SELECT cli_session_id AS c FROM sessions WHERE id = ?').get(sid) as { c: string | null }).c;
      assert.equal(rowCli, 'cli-rewindfail', 'rewind 失败后 cli_session_id 被改写');
    } finally {
      configMod.saveConfig({ cliPath: savedCliPath });
      fakeSdkSessions.delete('cli-rewindfail');
    }
  });

  // R1-BE-03：预检锚点必须贯通到 rewind 之后的步骤 4——第二次 SDK 读取失败不得在磁盘已改后报 FORK_FAILED。
  await check('A2-12 R1-BE-03 预检锚点同源：rewindFiles 成功后第二次 getSessionMessages 空链 → fork 仍用预检 upToMessageId，磁盘哨兵已改但编辑成功返回（零半态）', async () => {
    const sid = 'a2-e2e-rewind-anchor';
    const cli = 'cli-rewind-anchor';
    seedRuntimeSession(sid, cli);
    addRuntimeMessage(sid, 'ra-u1', 'user', 'ra-u1');
    addRuntimeMessage(sid, 'ra-a1', 'assistant', 'ra-a1');
    addRuntimeMessage(sid, 'ra-u2', 'user', 'ra-u2');
    seamDb!.prepare("INSERT INTO turn_file_checkpoints (session_id, message_id, path, tool_name, tool_use_id, input_json, input_truncated, after_content, after_truncated, binary, snapshot_state) VALUES (?, 'ra-u2', 'ra.txt', 'Write', 'tu-ra', NULL, 0, NULL, 0, 0, 'disk')").run(sid);
    fakeSdkSessions.set(cli, [
      { type: 'user', uuid: 'ra-u1' },
      { type: 'assistant', uuid: 'ra-a1' },
      { type: 'user', uuid: 'ra-u2' },
    ]);
    const sentinelRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-link-a2-be03-'));
    const sentinelFile = path.join(sentinelRoot, 'ra.txt');
    fs.writeFileSync(sentinelFile, 'before rewind', 'utf8');
    seamDb!.prepare('UPDATE sessions SET working_dir = ? WHERE id = ?').run(sentinelRoot, sid);
    const priorHook = (globalThis as { __a2RewindHook?: A2RewindHook }).__a2RewindHook;
    let rewinds = 0;
    // rewind 成功写哨兵，同时把活跃链清空——模拟第二次锚点读取失败。
    (globalThis as { __a2RewindHook?: A2RewindHook }).__a2RewindHook = () => ({
      rewindFiles: async () => {
        rewinds += 1;
        fs.writeFileSync(sentinelFile, 'rewound', 'utf8');
        fakeSdkSessions.set(cli, []);
        return { canRewind: true };
      },
    });
    const forksBefore = fakeSdkCalls.fork.length;
    try {
      const inv = await invokeEdit(sid, editPayload('ra-u2', 'rewind 后二次读失败', 'a2be03c1-d4e5-4f60-8a71-9b2c3d4e5f60', 'rewind'));
      const result = inv.ok ? (inv.result as { ok?: boolean; code?: string; message?: string }) : undefined;
      const content = fs.readFileSync(sentinelFile, 'utf8');
      assert.equal(rewinds, 1, 'rewind 未执行（用例前提不成立）');
      assert.equal(content, 'rewound', '哨兵未被 rewind 改写（用例前提不成立）');
      assert.ok(inv.ok && result?.ok === true, `预检锚点未贯通：第二次锚点读取失败导致撤回中止 ${JSON.stringify(inv.ok ? result : inv.error)}`);
      assert.ok(fakeSdkCalls.fork.length > forksBefore, '预检锚点路径未触发 forkSession');
      const forkCall = fakeSdkCalls.fork[fakeSdkCalls.fork.length - 1];
      assert.equal(forkCall.upToMessageId, 'ra-a1', `fork 锚点非预检 upToMessageId：${String(forkCall.upToMessageId)}`);
      const rowCli = (seamDb!.prepare('SELECT cli_session_id AS c FROM sessions WHERE id = ?').get(sid) as { c: string | null }).c;
      assert.notEqual(rowCli, cli, 'fork 后 cli_session_id 未切换');
    } finally {
      (globalThis as { __a2RewindHook?: A2RewindHook }).__a2RewindHook = priorHook;
      // IR2-M-01：清理前等待本用例触发的后台查询完整收口，消除紧随异步查询后的
      // `FOREIGN KEY constraint failed` 非致命噪声（与 A2-05/A2-09 同款 waitForTurnIdle）。
      await waitForTurnIdle(sid);
      fakeSdkSessions.delete(cli);
      try { fs.rmSync(sentinelRoot, { recursive: true, force: true }); } catch { /* 尽力清扫 */ }
    }
  });

  await check('A2-09 多会话隔离 + 自愈后不留存过期脏锚点：S1 自愈编辑后其过期锚点被清除/重映射，S2 完全不受影响；重启重读后 S1 二次编辑一次成功', async () => {
    const sid1 = 'a2-e2e-iso1';
    const sid2 = 'a2-e2e-iso2';
    seedRuntimeSession(sid1, 'cli-iso1');
    addRuntimeMessage(sid1, 'i1-u1', 'user', 'old-fork-i1');
    addRuntimeMessage(sid1, 'i1-a1', 'assistant', 'old-fork-a1');
    addRuntimeMessage(sid1, 'i1-u2', 'user', 'stale-i1');
    // S2 正常多轮会话（与 S1 并存）。
    seamDb!.prepare("INSERT INTO sessions (id, name, model, cli_session_id) VALUES (?, 'S2正常', 'test-model', 'cli-iso2')").run(sid2);
    addRuntimeMessage(sid2, 'j1-u1', 'user', 'iso2-u1');
    addRuntimeMessage(sid2, 'j1-a1', 'assistant', 'iso2-a1');
    addRuntimeMessage(sid2, 'j1-u2', 'user', 'iso2-u2');
    fakeSdkSessions.set('cli-iso1', [
      { type: 'user', uuid: 'iso1-new-u1' },
      { type: 'assistant', uuid: 'iso1-new-a1' },
      { type: 'user', uuid: 'iso1-new-u2' },
    ]);
    fakeSdkSessions.set('cli-iso2', [
      { type: 'user', uuid: 'iso2-u1' },
      { type: 'assistant', uuid: 'iso2-a1' },
      { type: 'user', uuid: 'iso2-u2' },
    ]);
    // S1 自愈编辑（一次性成功）。
    const inv1 = await invokeEdit(sid1, editPayload('i1-u2', 'S1自愈编辑', 'd6e7f8a9-b0c1-4d2e-8f4a-5b6c7d8e9f0a'));
    const r1 = inv1.ok ? (inv1.result as { ok?: boolean; code?: string }) : undefined;
    assert.ok(inv1.ok && r1?.ok === true, `S1 自愈编辑失败：${JSON.stringify(inv1.ok ? r1 : inv1.error)}`);
    await waitForTurnIdle(sid1);
    // S2 完全不受影响：行数、锚点、cli 绑定原样。
    const s2Cli = (seamDb!.prepare('SELECT cli_session_id AS c FROM sessions WHERE id = ?').get(sid2) as { c: string | null }).c;
    assert.equal(s2Cli, 'cli-iso2', 'S1 编辑污染 S2 cli 绑定');
    const s2u2 = (seamDb!.prepare('SELECT sdk_message_uuid AS u FROM messages WHERE id = ?').get('j1-u2') as { u: string | null }).u;
    assert.equal(s2u2, 'iso2-u2', 'S1 编辑污染 S2 锚点');
    // S1 的过期脏锚点 'stale-i1' 不留存于任何保留行（随截断删除或清 NULL）。
    const staleRows = countRows(`SELECT COUNT(*) AS n FROM messages WHERE session_id = '${sid1}' AND sdk_message_uuid = 'stale-i1'`);
    assert.equal(staleRows, 0, 'S1 过期脏锚点残留（clearUnmapped/删除未生效）');
    // 「重启重读」形态：S1 直接第二次编辑（新链 + 新锚点）→ 一次成功，零再报错。
    const newCli1 = (seamDb!.prepare('SELECT cli_session_id AS c FROM sessions WHERE id = ?').get(sid1) as { c: string | null }).c;
    fakeSdkSessions.set(newCli1 ?? 'forked-x', [
      { type: 'user', uuid: 'i2-u1' },
      { type: 'assistant', uuid: 'i2-a1' },
      { type: 'user', uuid: 'i2-u2' },
    ]);
    // 第二次编辑目标 = 最新 user 行（第一次编辑的新 user）。
    const lastUser = seamDb!.prepare("SELECT id, sdk_message_uuid AS u FROM messages WHERE session_id = ? AND role = 'user' ORDER BY rowid DESC LIMIT 1").get(sid1) as { id: string; u: string | null };
    const inv2 = await invokeEdit(sid1, editPayload(lastUser.id, 'S1二编', 'e7f8a9b0-c1d2-4e3f-8a5b-6c7d8e9f0a1b'));
    const r2 = inv2.ok ? (inv2.result as { ok?: boolean; code?: string; message?: string }) : undefined;
    assert.ok(inv2.ok && r2?.ok === true, `S1 重启后第二次编辑失败：${JSON.stringify(inv2.ok ? r2 : inv2.error)}（自愈后复发 = 脏锚点未刷新）`);
    await waitForTurnIdle(sid1);
    fakeSdkSessions.delete('cli-iso1');
    fakeSdkSessions.delete('cli-iso2');
    fakeSdkSessions.delete(newCli1 ?? 'forked-x');
  });

  await check('A2-10 流式运行期编辑重发免疫旧回合迟到事件：旧进程被中止清理，旧回合迟到事件不写入新回合消息流（代际守卫）', async () => {
    const sid = 'a2-e2e-late';
    seedRuntimeSession(sid, 'cli-late');
    addRuntimeMessage(sid, 'l-u1', 'user', 'l-u1');
    addRuntimeMessage(sid, 'l-a1', 'assistant', 'l-a1');
    addRuntimeMessage(sid, 'l-u2', 'user', 'l-u2');
    fakeSdkSessions.set('cli-late', [
      { type: 'user', uuid: 'l-u1' },
      { type: 'assistant', uuid: 'l-a1' },
      { type: 'user', uuid: 'l-u2' },
    ]);
    // ① 先起一个旧回合（挂起型假 query，模拟流式运行中）。
    // IR1-P2-06①：旧流在 invokeEdit 之前保持挂起——绝不预先 releaseOldStream；截获旧 query
    // 的 interrupt() 后再注入旧流迟到事件，强断言 interrupt 已发 + 迟到事件 0 落库。
    const oldStreamEvents: Record<string, unknown>[] = [];
    let releaseOldStream: (() => void) | null = null;
    const oldStreamDone = new Promise<void>((resolve) => { releaseOldStream = resolve; });
    let oldQueryInterrupted = 0;
    let oldQueryInterruptPromise: (() => void) | null = null;
    const oldInterruptSeen = new Promise<void>((resolve) => { oldQueryInterruptPromise = resolve; });
    // 迟到事件注入闸门：interrupt 观测到之前 yield 阻塞，观测到之后才放行迟到帧。
    let lateGateOpen = false;
    sdkBackendMod.__setSdkQueryFactoryForTest(async () => {
      const q: Record<string | symbol, unknown> = {};
      q[Symbol.asyncIterator] = async function* (): AsyncGenerator<Record<string, unknown>, void> {
        yield { type: 'assistant', uuid: 'old-late-a', message: { role: 'assistant', content: [{ type: 'text', text: '旧回合迟到正文' }] } };
        await oldStreamDone;
        // 中断已发且旧流放行后到达的迟到帧——代际守卫必须全部丢弃，绝不落库/覆盖新回合态。
        // BE-09：除迟到正文外再注入①旧驻留任务 task_notification ②旧终态合成帧（带 parent_tool_use_id
        // 的 assistant 帧）——旧流迟到的后台/终态信号同样不得写入新回合消息流或驻留镜像。
        while (!lateGateOpen) await sleepMs(10);
        yield { type: 'assistant', uuid: 'old-late-b', message: { role: 'assistant', content: [{ type: 'text', text: '旧回合迟到正文' }] } };
        yield { type: 'system', subtype: 'task_notification', task_id: 'old-late-bg', tool_use_id: 'old-late-tool', status: 'completed', session_id: sid };
        yield { type: 'assistant', uuid: 'old-terminal-late', parent_tool_use_id: 'old-late-tool', message: { role: 'assistant', content: [{ type: 'text', text: '旧回合终态合成帧迟到' }] } };
      };
      // 截获 interrupt：① 计数 + 唤醒断言；② 立即切回成功型 factory——步骤 7 的新回合
      // 必用成功流收口，绝不复用旧挂起 factory 再产一条假「迟到正文」混淆弱断言。
      q.interrupt = async (): Promise<void> => {
        oldQueryInterrupted += 1;
        sdkBackendMod.__setSdkQueryFactoryForTest(successQueryFactory);
        oldQueryInterruptPromise?.();
      };
      q.setPermissionMode = async (): Promise<void> => {};
      q.getContextUsage = async (): Promise<unknown> => ({ maxTokens: 200000, rawMaxTokens: 200000, totalTokens: 0, percentage: 0 });
      return q as never;
    });
    // CHAT_EVENT 发射已收口 pushToMainWindow——测试经 webSink 采集 turn_started（p2-01 同款；
    // getWindow() 未 init 恒 null，webSink 是唯一可靠采集面）。
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const pushBusMod = require('../src/main/modules/push-bus.ts') as { setWebPushSink(sink: ((channel: string, args: unknown[]) => void) | null): void };
    pushBusMod.setWebPushSink((_channel: string, args: unknown[]) => {
      const payload = args[0] as { event?: Record<string, unknown> } | undefined;
      if (payload?.event) oldStreamEvents.push(payload.event);
    });
    // 经 CHAT_SEND 通道起旧回合（真实注册链）。
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const registry2 = require('../src/main/ipc-registry.ts') as { invokeFromWeb(channel: string, args: unknown[]): Promise<{ ok: boolean; result?: unknown; error?: string }> };
    await registry2.invokeFromWeb(IPC.CHAT_SEND, [sid, { text: '旧回合输入', attachmentIds: [], clientMessageId: 'f8a9b0c1-d2e3-4f4a-9b6c-7d8e9f0a1b2c' }]);
    await sleepMs(300);
    pushBusMod.setWebPushSink(null);
    assert.ok(oldStreamEvents.some((e) => e.type === 'turn_started'), '旧回合未启动（turn_started 未推）');
    // ② 旧回合仍挂起（未放行）时对最后一条 user 消息发起编辑重发（预检通过）——步骤 2 停稳接管旧 entry。
    const cmid = 'a9b0c1d2-e3f4-4a5b-8c7d-8e9f0a1b2c3d';
    // IR1-P2-06①：删除原「invokeEdit 前先放行旧流」的软化铺垫——此处保持旧流挂起，让步骤 2
    // 的 stop 语义真实接管（killProcess 两段式 interrupt + abort），不再是纯 fake 自行收尾。
    // 编辑目标 = 当前最后一条真实 user 行 id（旧回合可能已落库新 user 行——运行中形态）。
    const lateTarget = (seamDb!.prepare("SELECT id FROM messages WHERE session_id = ? AND role = 'user' AND parent_agent_id IS NULL ORDER BY rowid DESC LIMIT 1").get(sid) as { id: string }).id;
    // 计数基线：步骤 2 之前旧回合已落库的 assistant 行数（旧流首帧 yield 的 1 条）。
    const lateRowsBefore = countRows(`SELECT COUNT(*) AS n FROM messages WHERE session_id = '${sid}' AND content = '旧回合迟到正文'`);
    const inv = await invokeEdit(sid, editPayload(lateTarget, '迟到免疫编辑', cmid));
    const result = inv.ok ? (inv.result as { ok?: boolean; code?: string; message?: string }) : undefined;
    assert.ok(inv.ok && result?.ok === true, `运行期编辑失败：${JSON.stringify(inv.ok ? result : inv.error)}`);
    // ③ 旧进程被 stop 语义真实中止：截获 interrupt 调用（强断言 >= 1，删除 >= 0 恒真软化断言）。
    const interrupted = await Promise.race([
      oldInterruptSeen.then(() => true),
      sleepMs(1000).then(() => false),
    ]);
    assert.ok(interrupted && oldQueryInterrupted >= 1, `旧进程 interrupt 未被调用（oldQueryInterrupted=${oldQueryInterrupted}；步骤 2 未真实走两段式中止）`);
    // ④ 中断已截获，此时才放行挂起的旧流并注入迟到事件——验证代际守卫确将其丢弃。
    lateGateOpen = true;
    (releaseOldStream as (() => void) | null)?.();
    // ⑤ 新回合已由步骤 7 发起（capturedTurns 增长 / 等待停稳）。
    await waitForTurnIdle(sid);
    await sleepMs(100); // 给旧流迟到事件足够的调度窗口（若代际守卫失效则此窗内必落库）。
    // ⑥ 迟到事件 0 落库（强断言：彻底删除 lateRows <= 1 弱判定——编辑触发后旧流迟到事件绝不能入库）。
    // 编辑步骤 5 会合法删除目标轮及其后消息（含旧流首帧已落库的一条），故终态基线为 0；
    // 若代际守卫失效，注入的 old-late-b 会在新回合落库使本值 >= 1。
    const lateRowsAfter = countRows(`SELECT COUNT(*) AS n FROM messages WHERE session_id = '${sid}' AND content = '旧回合迟到正文'`);
    assert.equal(lateRowsAfter, 0, `编辑触发后旧流迟到事件污染新回合：${lateRowsAfter} 条（代际守卫失效；基线 ${lateRowsBefore} 条应已被步骤 5 合法截断）`);
    // BE-09：旧驻留通知与旧终态合成帧迟到同样 0 落库、0 新回合状态覆盖。
    const lateTerminalRows = countRows(`SELECT COUNT(*) AS n FROM messages WHERE session_id = '${sid}' AND content LIKE '%旧回合终态合成帧迟到%'`);
    assert.equal(lateTerminalRows, 0, `旧终态合成帧迟到污染新回合消息流：${lateTerminalRows} 条`);
    const lateNotifRows = countRows(`SELECT COUNT(*) AS n FROM messages WHERE session_id = '${sid}' AND process_kind = 'system:task_notification' AND content LIKE '%old-late-bg%'`);
    assert.equal(lateNotifRows, 0, `旧驻留通知迟到污染新回合：${lateNotifRows} 条`);
    const lastUser = seamDb!.prepare("SELECT content FROM messages WHERE session_id = ? AND role = 'user' ORDER BY rowid DESC LIMIT 1").get(sid) as { content: string };
    assert.ok(lastUser, '新回合 user 行未落库');
    // 成功型 factory 已在 interrupt 回调内切回（步骤 7 新回合用），无需此处重复恢复。
  });

  await check('A2-06 含废弃历史分叉记录的会话仅沿当前活跃主链逆查（R7 行为面）：forkSession upToMessageId 命中活跃链，readForkedUuidMapFromJsonl 映射绝不混入废弃侧支 UUID', async () => {
    // IR1-P2-06③：夹具补含真实废弃侧支（old-side-a/old-side-u）与活跃链（k-u1/k-a1/k-u2）并存的
    // JSONL——原夹具根本不存在 'old-side-a'，assert.notEqual 恒真；现改为直接校验
    // readForkedUuidMapFromJsonl 的映射严格来自活跃主链、绝不混入废弃侧支 UUID。
    const cli = 'cli-forktree';
    const sid = 'a2-e2e-forktree';
    seedRuntimeSession(sid, cli);
    addRuntimeMessage(sid, 'k-u1', 'user', 'k-u1');
    addRuntimeMessage(sid, 'k-a1', 'assistant', 'k-a1');
    addRuntimeMessage(sid, 'k-u2', 'user', 'k-u2');
    // fake getSessionMessages 按活跃链投影（与真实 SDK dMe→lR→V6 同形）——侧支行不进列表。
    fakeSdkSessions.set(cli, [
      { type: 'user', uuid: 'k-u1' },
      { type: 'assistant', uuid: 'k-a1' },
      { type: 'user', uuid: 'k-u2' },
    ]);
    // 合成 JSONL 会话树：废弃侧支（isSidechain:true / forkedFrom 旧链）在前，活跃主链在后。
    const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-link-a2-forktree-'));
    const prevUserProfile = process.env.USERPROFILE;
    const prevHome = process.env.HOME;
    process.env.USERPROFILE = fakeHome;
    process.env.HOME = fakeHome;
    try {
      const workingDir = 'D:\\forktree proj';
      const munged = workingDir.replace(/[^A-Za-z0-9]/g, '-');
      const projDir = path.join(fakeHome, '.claude', 'projects', munged);
      fs.mkdirSync(projDir, { recursive: true });
      // 活跃主链：老会话 k-u1/k-a1 被 fork 到新会话主链 new-k-u1/new-k-a1。
      // 废弃侧支：old-side-u/old-side-a 各自 forkedFrom 指向「老会话里已废弃的旧 UUID」
      // （old-side-u-src/old-side-a-src）——真实废弃分叉的 messageUuid 与活跃链不同源；
      // 这些行 isSidechain:true，真实 SDK forkSession 不复制它们，映射里绝不能出现其 new uuid。
      const forkSid = 'forked-1';
      const rows = [
        JSON.stringify({ type: 'user', uuid: 'old-side-u', parentUuid: null, sessionId: forkSid, forkedFrom: { sessionId: cli, messageUuid: 'old-side-u-src' }, isSidechain: true }),
        JSON.stringify({ type: 'assistant', uuid: 'old-side-a', parentUuid: 'old-side-u', sessionId: forkSid, forkedFrom: { sessionId: cli, messageUuid: 'old-side-a-src' }, isSidechain: true }),
        JSON.stringify({ type: 'user', uuid: 'new-k-u1', parentUuid: null, sessionId: forkSid, forkedFrom: { sessionId: cli, messageUuid: 'k-u1' }, isSidechain: false }),
        JSON.stringify({ type: 'assistant', uuid: 'new-k-a1', parentUuid: 'new-k-u1', sessionId: forkSid, forkedFrom: { sessionId: cli, messageUuid: 'k-a1' }, isSidechain: false }),
      ];
      fs.writeFileSync(path.join(projDir, `${forkSid}.jsonl`), rows.join('\n'), 'utf8');
      // R1-BE-06 契约钉同步：新会话活跃链（fake 投影）——仅 new-k-u1/new-k-a1 可进权威映射。
      fakeSdkSessions.set(forkSid, [
        { type: 'user', uuid: 'new-k-u1' },
        { type: 'assistant', uuid: 'new-k-a1' },
      ]);
      const inv = await invokeEdit(sid, editPayload('k-u2', '分叉树编辑', 'b0c1d2e3-f4a5-4b6c-8d8e-9f0a1b2c3d4e'));
      const result = inv.ok ? (inv.result as { ok?: boolean; code?: string; message?: string }) : undefined;
      assert.ok(inv.ok && result?.ok === true, `分叉树会话编辑失败：${JSON.stringify(inv.ok ? result : inv.error)}`);
      const forkCall = fakeSdkCalls.fork[fakeSdkCalls.fork.length - 1];
      assert.equal(forkCall.upToMessageId, 'k-a1', `活跃主链逆查漂移：${String(forkCall.upToMessageId)}（命中废弃侧支即违背 R7）`);
      assert.notEqual(forkCall.upToMessageId, 'old-side-a', '截断锚点误指废弃侧支');
      // readForkedUuidMapFromJsonl 直调：映射必须严格来自活跃主链，绝不混入废弃侧支 UUID。
      const mod = require('../src/main/modules/sdk-backend.ts') as { readForkedUuidMapFromJsonl(o: string, n: string, w: string | null): Promise<Record<string, string>> };
      const map = await mod.readForkedUuidMapFromJsonl(cli, forkSid, workingDir);
      assert.equal(map['k-u1'], 'new-k-u1', `活跃主链 u1 映射缺失：${JSON.stringify(map)}`);
      assert.equal(map['k-a1'], 'new-k-a1', `活跃主链 a1 映射缺失：${JSON.stringify(map)}`);
      assert.ok(!Object.values(map).includes('old-side-u') && !Object.values(map).includes('old-side-a'), `废弃侧支 UUID 混入权威映射：${JSON.stringify(map)}`);
      await waitForTurnIdle(sid);
    } finally {
      process.env.USERPROFILE = prevUserProfile;
      process.env.HOME = prevHome;
      try { fs.rmSync(fakeHome, { recursive: true, force: true }); } catch { /* 尽力清扫 */ }
    }
    fakeSdkSessions.delete(cli);
  });

  // R1-BE-06：废弃主线行即使 isSidechain:false 也不得混入映射——须以新会话活跃链 UUID 集 ∩ forkedFrom 限定。
  await check('A2-13 R1-BE-06 活跃链限定映射：废弃主线行 isSidechain:true 与 false 两种形态均不混入，真实 fork ID 下仅活跃链映射生效，经 IPC 步骤 5 断言废弃 DB 锚点清空', async () => {
    const cli = 'cli-be06-active-chain';
    const sid = 'a2-e2e-be06';
    seedRuntimeSession(sid, cli);
    addRuntimeMessage(sid, 'g-u1', 'user', 'g-u1');
    addRuntimeMessage(sid, 'g-a1', 'assistant', 'g-a1');
    addRuntimeMessage(sid, 'g-u2', 'user', 'g-u2');
    // 活跃链（fake getSessionMessages 投影，与真实 SDK 一致）——不含任何废弃行 UUID。
    fakeSdkSessions.set(cli, [
      { type: 'user', uuid: 'g-u1' },
      { type: 'assistant', uuid: 'g-a1' },
      { type: 'user', uuid: 'g-u2' },
    ]);
    const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-link-a2-be06-'));
    const prevUserProfile = process.env.USERPROFILE;
    const prevHome = process.env.HOME;
    process.env.USERPROFILE = fakeHome;
    process.env.HOME = fakeHome;
    try {
      const workingDir = 'D:\\be06 proj';
      const munged = workingDir.replace(/[^A-Za-z0-9]/g, '-');
      const projDir = path.join(fakeHome, '.claude', 'projects', munged);
      fs.mkdirSync(projDir, { recursive: true });
      // 真实 forkSession ID（fake fork 序号 = 当前 fork 数 + 1）。
      const forkSid = `forked-${fakeSdkCalls.fork.length + 1}`;
      const rows = [
        // 活跃主链在前：UUID 与 fake getSessionMessages(newSid) 的活跃链一致。
        JSON.stringify({ type: 'user', uuid: 'live-g-u1', parentUuid: null, sessionId: forkSid, forkedFrom: { sessionId: cli, messageUuid: 'g-u1' }, isSidechain: false }),
        JSON.stringify({ type: 'assistant', uuid: 'live-g-a1', parentUuid: 'live-g-u1', sessionId: forkSid, forkedFrom: { sessionId: cli, messageUuid: 'g-a1' }, isSidechain: false }),
        // 废弃行 ①：显式 sidechain=true（即便排在活跃行后也须被过滤）。
        JSON.stringify({ type: 'user', uuid: 'discard-side-u', parentUuid: null, sessionId: forkSid, forkedFrom: { sessionId: cli, messageUuid: 'g-u1' }, isSidechain: true }),
        // 废弃行 ②：真实 SDK 形态——isSidechain:false，但 UUID 不在新会话活跃链（父子链断裂），
        // 排在活跃行之后会覆盖 map['g-a1']——活跃链限定是唯一防混入手段。
        JSON.stringify({ type: 'assistant', uuid: 'discard-offline-a', parentUuid: 'discard-side-u', sessionId: forkSid, forkedFrom: { sessionId: cli, messageUuid: 'g-a1' }, isSidechain: false }),
      ];
      fs.writeFileSync(path.join(projDir, `${forkSid}.jsonl`), rows.join('\n'), 'utf8');
      // 新会话活跃链（供 readForkedUuidMapFromJsonl 以「可验证 UUID 集」限定映射）。
      fakeSdkSessions.set(forkSid, [
        { type: 'user', uuid: 'live-g-u1' },
        { type: 'assistant', uuid: 'live-g-a1' },
      ]);
      const inv = await invokeEdit(sid, editPayload('g-u2', 'be06 编辑', 'd2e3f4a5-b6c7-48d9-8e0f-1a2b3c4d5e6f'));
      const result = inv.ok ? (inv.result as { ok?: boolean; code?: string; message?: string }) : undefined;
      assert.ok(inv.ok && result?.ok === true, `BE-06 会话编辑失败：${JSON.stringify(inv.ok ? result : inv.error)}`);
      // IPC 步骤 5：废弃 DB 锚点（不在活跃链映射中的旧 UUID）须被 clearUnmapped 清空；活跃行重映射到新 UUID。
      const uuidOf = (id: string): string | null => (seamDb!.prepare('SELECT sdk_message_uuid AS u FROM messages WHERE id = ? AND session_id = ?').get(id, sid) as { u: string | null }).u;
      assert.equal(uuidOf('g-u1'), 'live-g-u1', `活跃行未重映射：${String(uuidOf('g-u1'))}`);
      assert.equal(uuidOf('g-a1'), 'live-g-a1', `活跃 assistant 未重映射：${String(uuidOf('g-a1'))}`);
      // 直调映射：只有新会话活跃链 UUID 集 ∩ forkedFrom 才进权威映射；废弃行两种形态均不得混入。
      const mod = require('../src/main/modules/sdk-backend.ts') as { readForkedUuidMapFromJsonl(o: string, n: string, w: string | null): Promise<Record<string, string>> };
      const map = await mod.readForkedUuidMapFromJsonl(cli, forkSid, workingDir);
      assert.equal(map['g-u1'], 'live-g-u1', `活跃行映射缺失：${JSON.stringify(map)}`);
      assert.equal(map['g-a1'], 'live-g-a1', `活跃 assistant 映射缺失：${JSON.stringify(map)}`);
      assert.ok(!Object.values(map).includes('discard-side-u'), `isSidechain:true 废弃行混入映射：${JSON.stringify(map)}`);
      assert.ok(!Object.values(map).includes('discard-offline-a'), `isSidechain:false 废弃主线行混入映射：${JSON.stringify(map)}`);
      await waitForTurnIdle(sid);
    } finally {
      process.env.USERPROFILE = prevUserProfile;
      process.env.HOME = prevHome;
      fakeSdkSessions.delete(cli);
      try { fs.rmSync(fakeHome, { recursive: true, force: true }); } catch { /* 尽力清扫 */ }
    }
  });

  // 恢复默认 query factory（悬置异步卫生）。
  sdkBackendMod.__setSdkQueryFactoryForTest(null);

  console.log(`\nverify 结果：${pass} passed / ${fail} failed`);
  if (fail > 0) {
    console.error('[A2 多次编辑重发锚点自愈] ❌ 断言失败');
    process.exit(1);
  }
  console.log('[A2 多次编辑重发锚点自愈] ✅ 全部通过');
  process.exit(0);

}
void main();
