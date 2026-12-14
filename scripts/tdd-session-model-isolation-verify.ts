// tdd-session-model-isolation-verify.ts
// P3（五项增强 2026-12-01，docs/plans/2026-12-01-five-items-enhancements-plan.md §4-P3）
// 契约脚本：多会话模型独立存档与新建默认模型严格隔离（P3-TC01..TC15 全 15 条，五字段照表）。
// Round-1 修复（docs/review/2026-12-03-five-items-enhancements-review-round1.md）：
//   R1-P2-15（P3 B 组真实化）+ R1-P2-17（P3-TC15 重写）+ R1-P2-05（桥接建会话钉死行为直测）。
//
// 覆盖形态（出卷隔离约定）：
//   A 组 = src/shared/session-model.ts resolveSessionModel 纯函数 Node 行为直测
//          （TC04 存档锁定 / TC12 失效回退 / TC13 跨供应商禁串用 / TC02 非空钉死素材 +
//          空库兜底）。
//   B 组 = backfillLegacySessionModelOverrides 真实 session-repo 行为直测（R1-P2-15 真实化：
//          Module._load 注入内存 better-sqlite3 替换 ../connection，直调真实 repo 导出函数；
//          夹具全经真实 createSession/updateSession 建行写档，零手写 SQL：TC07 一次性补钉
//          不覆盖 / TC08 幂等零二次改写 / TC07b 新会话钉死兜底）。
//   TC15 = 多暂态会话并行存在并交错物化（R1-P2-17 重写：真实 repo 建行 + 生产「创建即钉死」
//          同款协议反序收口，各自固化自身存档互不覆盖——替换旧版无状态纯函数串行重放）。
//   D 组 = bridge/init.ts buildManagerDeps.createSession 行为直测（R1-P2-05：桥接建会话
//          即钉死非空 (provider_override, model_override) 且零污染全局 lastUsed；manager 经
//          捕获桩接管，config-manager/push-bus/chat-backend 等桥接依赖 stub，session-repo/
//          connection/内存库为真实链路）。
//   C 组 = 结构契约（readRel 读源码断言关键形态：TC01/TC02 物化钉死、TC03 SESSION_UPDATE
//          零写全局、TC05 spawn 自身存档、TC06 暂态分支零落库、TC09 唯一消费点、
//          TC10 handleEscape 仅 Escape、TC11 消费点位置、TC14 三 setter 竞态守卫）。
//   TC01/TC03/TC10 的真窗 CDP 行为半由 scripts/cdp-five-items-enhancements-e2e.mjs
//   P3 段统一覆盖（本脚本不执行任何 CDP E2E）。
//   登记归 P8 收口（selftest-static-list.txt / tsconfig.tdd.json 由 P8 统一登记）。
//
// 运行：node node_modules/tsx/dist/cli.mjs scripts/tdd-session-model-isolation-verify.ts

import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

let pass = 0;
let fail = 0;
function check(name: string, fn: () => void): void {
  try { fn(); pass++; console.log(`  ✅ ${name}`); }
  catch (e) { fail++; console.log(`  ❌ ${name} — ${(e as Error).message.split('\n')[0]}`); }
}
function readRel(p: string): string {
  const abs = path.resolve(__dirname, '..', p);
  if (!fs.existsSync(abs)) return '';
  return fs.readFileSync(abs, 'utf8');
}
function slice(src: string, startMarker: string, endMarker: string): string {
  const i = src.indexOf(startMarker);
  if (i < 0) return '';
  const j = src.indexOf(endMarker, i + startMarker.length);
  return j < 0 ? src.slice(i) : src.slice(i, j);
}

// better-sqlite3 为 Electron ABI：需要时以 ELECTRON_RUN_AS_NODE 重 spawn（p2-16 同款）。
function openTempDb(): import('better-sqlite3').Database {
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
  openTempDb().close();
} catch (err) {
  respawnUnderElectronIfNeeded(err);
}

// session-model 纯函数模块装载（零 electron 依赖可 require；缺失不崩、逐条红容错对齐 u1 卷）。
import type { ProviderModelSource } from '../src/shared/session-model';
type SessionModel = typeof import('../src/shared/session-model');
let resolveSessionModel: SessionModel['resolveSessionModel'] | undefined;
try {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  ({ resolveSessionModel } = require('../src/shared/session-model'));
} catch { /* 模块缺失：A 组逐条红 */ }

// 供应商库夹具构造（ProviderModelSource 形态，apiKey 空串 = 无 key 合法态）。
function prov(id: string, models: string[]): ProviderModelSource {
  return { id, name: `P-${id}`, apiBaseUrl: `https://${id}.example.invalid`, apiKey: '', models: models.map((m) => ({ id: m })) };
}

console.log('=== P3 · A 组 resolveSessionModel 纯函数行为（Node 直测） ===');

// P3-TC13｜失效回退校对供应商归属禁跨供应商串用同名模型｜异常路径
// 前置：供应商 A 含 ["m-a"]，B 含 ["shared-m"]；全局默认 (B,"shared-m")；会话存档 (A,"deleted-m")
// 断言：绝不产出 (A,"shared-m") 跨供应商混搭；回退到归属一致的合法对 (A,"m-a") + invalidOverride=true
check('P3-TC13 失效回退校对供应商归属禁跨供应商串用同名模型（(A,deleted-m)+lastUsed(B,shared-m) → (A,m-a) 非 (A,shared-m)）', () => {
  assert.equal(typeof resolveSessionModel, 'function', 'resolveSessionModel 未导出');
  const A = prov('A', ['m-a']);
  const B = prov('B', ['shared-m']);
  const r = resolveSessionModel!(
    { providerOverride: 'A', modelOverride: 'deleted-m' },
    { providerId: 'B', modelId: 'shared-m' },
    [A, B],
  );
  assert.equal(r.provider?.id, 'A', '存档供应商 A 仍在库，解析必须落 A');
  assert.equal(r.modelId, 'm-a', `禁跨供应商串用：期望回落 A 库内 m-a，实际 ${r.modelId}`);
  assert.equal(r.invalidOverride, true, '失效存档必须携带 invalidOverride 回退标识');
  // 用例名核心场景（同名模型串用）：A 库内恰有与 B lastUsed 同名的 'shared-m'——
  // 仅凭 models.some 同名命中即借用 = 跨供应商串用（修复前真实产 (A,shared-m)）。
  const A2 = prov('A2', ['m-a', 'shared-m']);
  const B2 = prov('B2', ['shared-m']);
  const rC = resolveSessionModel!(
    { providerOverride: 'A2', modelOverride: 'deleted-m' },
    { providerId: 'B2', modelId: 'shared-m' },
    [A2, B2],
  );
  assert.equal(rC.provider?.id, 'A2', '同名碰撞场景 provider 锁存档 A2');
  assert.equal(rC.modelId, 'm-a', `同名碰撞禁串用：期望 (A2,m-a)，实际 (${rC.provider?.id},${rC.modelId})`);
  assert.equal(rC.invalidOverride, true, '失效存档携带 invalidOverride');
  // 同名模型合法借用（归属一致）：lastUsed.providerId === 解析供应商时才允许沿用。
  const r2 = resolveSessionModel!({ providerOverride: 'A', modelOverride: null }, { providerId: 'A', modelId: 'm-a' }, [A, B]);
  assert.equal(r2.modelId, 'm-a', '归属一致（lastUsed.providerId === 会话解析供应商）的 lastUsed.modelId 允许沿用');
  // 跨供应商禁借用：存档供应商 A 无模型选择，lastUsed 属 B → 不得借 B 的 shared-m。
  const r3 = resolveSessionModel!({ providerOverride: 'A', modelOverride: null }, { providerId: 'B', modelId: 'shared-m' }, [A, B]);
  assert.equal(r3.provider?.id, 'A', 'provider 锁存档 A');
  assert.equal(r3.modelId, 'm-a', `禁借 B 库模型：期望 (A,m-a)，实际 (${r3.provider?.id},${r3.modelId})`);
  assert.equal(r3.invalidOverride, false, 'A 无显式存档模型（无失效，回退库首不算 invalid）');
  // 同名碰撞第二向（无显式存档模型）：A2 无 modelOverride，lastUsed 属 B2 同名 → 禁串用。
  const r4 = resolveSessionModel!({ providerOverride: 'A2', modelOverride: null }, { providerId: 'B2', modelId: 'shared-m' }, [A2, B2]);
  assert.equal(r4.modelId, 'm-a', `同名碰撞无存档模型：期望 (A2,m-a)，实际 (${r4.provider?.id},${r4.modelId})`);
});

// P3-TC04｜全局默认变更后既有会话渲染/发言锁定自身模型存档｜正常路径
// 前置：会话 A 存档 (P1,M1)；后续全局默认变为 (P2,M2)
// 断言：解析严格按 (P1,M1)，invalidOverride=false，不漂移到 (P2,M2)
check('P3-TC04 全局默认变更后既有会话解析锁定自身存档 (P1,M1) 不漂移到新默认 (P2,M2)', () => {
  const P1 = prov('P1', ['M1', 'M1b']);
  const P2 = prov('P2', ['M2']);
  const r = resolveSessionModel!({ providerOverride: 'P1', modelOverride: 'M1' }, { providerId: 'P2', modelId: 'M2' }, [P1, P2]);
  assert.equal(r.provider?.id, 'P1');
  assert.equal(r.modelId, 'M1');
  assert.equal(r.invalidOverride, false);
});

// P3-TC12｜会话存档供应商或模型被删时安全回退给出失效提示｜异常路径
// 前置：存档 (P_del,M_del) 均已删；库中仍有 (P_ok,M_ok)
// 断言：安全回退 (P_ok,M_ok) + invalidOverride=true，不抛异常不返 null provider
check('P3-TC12 存档供应商/模型已删时安全回退 (P_ok,M_ok) 携带失效标识不崩溃', () => {
  const Pok = prov('P_ok', ['M_ok']);
  const r1 = resolveSessionModel!({ providerOverride: 'P_del', modelOverride: 'M_del' }, null, [Pok]);
  assert.equal(r1.provider?.id, 'P_ok', '供应商被删 → 回退库内可用供应商');
  assert.equal(r1.modelId, 'M_ok', '回退供应商内模型');
  assert.equal(r1.invalidOverride, true, '必须携带失效回退标识（渲染层一次性提示用）');
  const r2 = resolveSessionModel!({ providerOverride: 'P_ok', modelOverride: 'M_del' }, null, [Pok]);
  assert.equal(r2.provider?.id, 'P_ok');
  assert.equal(r2.modelId, 'M_ok', '模型被删 → 回退该供应商库首');
  assert.equal(r2.invalidOverride, true);
});

// P3-TC02｜暂态会话未点选下拉框物化立即钉死非空模型存档（解析素材非空侧）｜正常路径
// 前置：全局默认 (P1,M1)；暂态无 override
// 断言：解析产出非空 (P1,M1)（SESSION_CREATE 钉死落库的素材）；供应商库为空 → {provider:null, modelId:null} 不报错
check('P3-TC02 未点选下拉框：无 override + 全局默认 (P1,M1) → 解析非空 (P1,M1)；空供应商库 → 双 null 不报错', () => {
  const P1 = prov('P1', ['M1']);
  const r = resolveSessionModel!({ providerOverride: null, modelOverride: null }, { providerId: 'P1', modelId: 'M1' }, [P1]);
  assert.deepEqual([r.provider?.id, r.modelId, r.invalidOverride], ['P1', 'M1', false], '物化钉死素材必须非空');
  const empty = resolveSessionModel!({ providerOverride: null, modelOverride: null }, null, []);
  assert.equal(empty.provider, null, '供应商库为空不产脏 provider');
  assert.equal(empty.modelId, null, '供应商库为空不产脏 modelId');
  assert.equal(empty.invalidOverride, false);
});

// P3-TC15 与 B 组（真实 repo 行为）统一迁入下方「真实模块基建」段——R1-P2-15/17 真实化后
// 本文件行为断言全部直调真实 session-repo / bridge/init，不再复刻 SQL 语义。

// ═══ 真实模块基建（R1-P2-15 真实化）：Module._load 注入内存 better-sqlite3 替换 ../connection，
// electron → scripts/electron-stub.cjs；migrations / session-repo / bridge/init 全为真实模块。
// 形态对齐既有真实化先例 tdd-queue-autoretry-halt-resume-verify.ts / tdd-turn-file-diff-verify.ts。
const repoRoot = path.resolve(__dirname, '..');

// 内存库（ABI 预检已确保 better-sqlite3 可 require）+ 真实 migrations 建全量表结构。
const memoryDb: import('better-sqlite3').Database = openTempDb();
const bridgeTempDirs: string[] = [];
const connectionStub = {
  getConnection: () => memoryDb,
  closeConnection: () => { /* 内存库生命周期由脚本收尾统一管理 */ },
};

// —— bridge/init.ts 装载面捕获桩（仅 D 组触达；B 组/TC15 的 require 图不经过这些名字）——
const lastUsedWrites: Array<[string, string]> = [];
const pushedBus: Array<{ ch: string; payload: unknown }> = [];
const bridgeLibrary = [prov('P1', ['M1', 'M1b']), prov('P2', ['M2']), prov('P-last', ['M-last', 'M-last-b'])];
const bridgeConfigState: { advancedJson: string; maxTurns: number; lastUsedProviderId: string | null; lastUsedModelId: string | null } = {
  advancedJson: '{}',
  maxTurns: 50,
  lastUsedProviderId: 'P-last',
  lastUsedModelId: 'M-last',
};
const bridgeProfilesFixture = {
  global: { workingDir: null, receiptEnabled: true },
  feishu: { enabled: false, appId: '', appSecretEnc: null, region: 'feishu_cn', ownerOpenId: null },
  wechat: { enabled: false, botTokenEnc: null, botUserId: null, ownerUserId: null },
};
let capturedManagerDeps: unknown = null;
class CapturingBridgeManager {
  // eslint-disable-next-line @typescript-eslint/no-useless-constructor, @typescript-eslint/no-unused-vars
  constructor(deps: unknown) { capturedManagerDeps = deps; }
  markPlatformError(): void {}
  async startPlatform(): Promise<void> {}
  async stopAll(): Promise<void> {}
}

// eslint-disable-next-line @typescript-eslint/no-var-requires
const Module = require('module');
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const realModuleLoad = (Module as any)._load;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
(Module as any)._load = function (req: string, parent: unknown, isMain: boolean) {
  if (req === 'electron') return require('./electron-stub.cjs');
  // 尾段匹配（house pattern）：Module._load 收到的 req 是相对请求原文（'../connection'、'./manager'）。
  if (/[\\/]connection$/.test(req)) return connectionStub;
  if (/[\\/]logger$/.test(req)) return { logger: { info: () => {}, warn: () => {}, error: () => {} } };
  // —— 以下仅 bridge/init.ts 装载面（R1-P2-05 D 组行为直测）——
  if (/[\\/]config-manager$/.test(req)) {
    return {
      getConfig: () => bridgeConfigState,
      getProviderModelSources: () => bridgeLibrary,
      // 哨兵：桥接链路任何触碰全局 lastUsed 的行为在此留痕，断言按零调用判定。
      recordLastUsedProviderModel: (providerId: string, modelId: string) => { lastUsedWrites.push([providerId, modelId]); },
    };
  }
  if (/[\\/]message-repo$/.test(req)) {
    return { createMessage: () => ({ id: 'm-verify-stub' }), findLastTurnMainFlowAssistantId: () => null, getRecentMessagesForTurnCheck: () => [] };
  }
  if (/[\\/]chat-backend$/.test(req)) {
    return { spawnForChat() {}, sendMessage() {}, getActiveProcess() { return undefined; }, getKnownTurnOutcome() { return null; }, killProcess() {} };
  }
  if (/[\\/]sdk-backend$/.test(req)) return { noteTurnStartedAndEmit: () => 0, emitTurnEnded: () => undefined };
  if (/[\\/]task-queue-engine$/.test(req)) return { beginUserTurn() {}, noteTurnOutcome() {} };
  if (/[\\/]chat-send-locks$/.test(req)) return { isChatSendLocked: () => false, acquireChatSendLock() {}, releaseChatSendLock() {} };
  if (/[\\/]push-bus$/.test(req)) return { pushToMainWindow: (ch: string, payload: unknown) => { pushedBus.push({ ch, payload }); } };
  if (/[\\/]profiles$/.test(req)) {
    return {
      loadProfilesWithStatus: () => ({ profiles: bridgeProfilesFixture, feishuSecretBroken: false, wechatTokenBroken: false }),
      saveProfiles() {},
      resolveSecretPatch: (p: unknown) => p,
      toFeishuView: () => ({}),
      toWechatView: () => ({}),
      MASKED_SECRET: '********',
    };
  }
  if (/[\\/]binding-repo$/.test(req)) {
    return {
      getBindingBySessionKey: () => null,
      upsertBinding() {},
      rebindSession() {},
      touchBinding() {},
      isUnbound: () => false,
      getLatestBindingUserIdByPlatform: () => null,
      purgeAllBindingsByPlatform: () => 0,
      purgeTombstonesByPlatform: () => 0,
      listBindings: () => [],
    };
  }
  if (/[\\/]dispatcher$/.test(req)) return { dispatchBridgeTurn: async () => { throw new Error('verify 不触达 dispatcher'); } };
  if (/[\\/]manager$/.test(req)) return { BridgeManager: CapturingBridgeManager };
  if (/[\\/]feishu-adapter$/.test(req)) return { createFeishuAdapter: () => null };
  if (/[\\/]wechat-adapter$/.test(req)) return { createWechatAdapter: () => null };
  if (/[\\/]wechat-ilink$/.test(req)) return { writeWechatSkipBacklogFlag() {} };
  if (/[\\/]wechat-login$/.test(req)) return { getWechatQrcode: async () => ({}), pollWechatQrcodeStatus: async () => ({}) };
  return realModuleLoad.apply(this, [req, parent, isMain] as unknown as Parameters<typeof realModuleLoad>);
};

// 真实模块装载（缺失/损坏 → 对应组断言降级红，脚本不 crash，对齐 u1 容错形态）。
type SessionRepoModule = typeof import('../src/main/database/repositories/session-repo');
type BridgeInitModule = typeof import('../src/main/modules/bridge/init');
type MigrationsModule = { runMigrations: (db: import('better-sqlite3').Database) => void };
let sessionRepo: SessionRepoModule | undefined;
let bridgeInit: BridgeInitModule | undefined;
let realModuleErr = '';
let bridgeInitErr = '';
try {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const migrationsMod = require(path.join(repoRoot, 'src', 'main', 'database', 'migrations.ts')) as MigrationsModule;
  migrationsMod.runMigrations(memoryDb);
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  sessionRepo = require(path.join(repoRoot, 'src', 'main', 'database', 'repositories', 'session-repo.ts')) as SessionRepoModule;
} catch (e) {
  realModuleErr = e instanceof Error ? e.message : String(e);
}
try {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  bridgeInit = require(path.join(repoRoot, 'src', 'main', 'modules', 'bridge', 'init.ts')) as BridgeInitModule;
} catch (e) {
  bridgeInitErr = e instanceof Error ? e.message : String(e);
}

console.log('=== P3 · B 组 backfillLegacySessionModelOverrides 真实 session-repo 行为（内存 better-sqlite3 直测，R1-P2-15 真实化） ===');

// B 组共用：真实 resolveSessionModel 作 resolver（index.ts 启动补钉同款注入形态）+ 真实 repo API 快照。
const backfillLibrary = [prov('P1', ['M1', 'M1b']), prov('P2', ['M2']), prov('P3', ['M3'])];
const makeBackfillResolver = (lastUsed: { providerId: string | null; modelId: string | null }) =>
  (row: { providerOverride: string | null; modelOverride: string | null }) => {
    const r = resolveSessionModel!(
      { providerOverride: row.providerOverride, modelOverride: row.modelOverride },
      lastUsed,
      backfillLibrary,
    );
    return { providerId: r.provider?.id ?? null, modelId: r.modelId };
  };
const sessionSnapshot = (id: string): { p: string | null; m: string | null; u: string | number | null } => {
  const s = sessionRepo!.getSession(id);
  return { p: s?.providerOverride ?? null, m: s?.modelOverride ?? null, u: s?.updatedAt ?? null };
};

// P3-TC07｜升级迁移一次性补钉存量空存档历史会话不覆盖已有存档（真实 repo 直调）｜边界值
// 前置：S1(NULL,NULL)、S2(P1,NULL)、S3(P2,M2)——全经真实 createSession/updateSession 建行写档；
//       启动当下解析有效默认 (P1,M1)
// 断言：S1、S2 补钉 (P1,M1) 非 NULL 且 updated_at 不变；S3 原样 (P2,M2) 不被覆盖；补钉行数恰 2
check('P3-TC07 真实 repo 一次性补钉：S1/S2 → (P1,M1) 且 updated_at 不变；S3 (P2,M2) 原样保留不覆盖', () => {
  assert.ok(sessionRepo, `真实 session-repo 装载失败：${realModuleErr}`);
  const s1 = sessionRepo!.createSession('全空存档', 'm0');
  const s2 = sessionRepo!.createSession('半边 NULL（P1,NULL）', 'm0');
  sessionRepo!.updateSession(s2.id, { providerOverride: 'P1' });
  const s3 = sessionRepo!.createSession('已有完整存档（P2,M2）', 'm0');
  sessionRepo!.updateSession(s3.id, { providerOverride: 'P2', modelOverride: 'M2' });
  const before = { s1: sessionSnapshot(s1.id), s2: sessionSnapshot(s2.id), s3: sessionSnapshot(s3.id) };
  const patched = sessionRepo!.backfillLegacySessionModelOverrides(makeBackfillResolver({ providerId: 'P1', modelId: 'M1' }));
  assert.equal(patched, 2, `补钉行数应恰为 2（S1、S2），实际 ${patched}`);
  const after = { s1: sessionSnapshot(s1.id), s2: sessionSnapshot(s2.id), s3: sessionSnapshot(s3.id) };
  assert.deepEqual([after.s1.p, after.s1.m], ['P1', 'M1'], 'S1 全空必须补钉为解析默认 (P1,M1)');
  // 解析顺序半（S2）：会话存档半边保留 > 全局默认——保留 P1 仅补 M1，不得被全局默认整对覆盖。
  assert.deepEqual([after.s2.p, after.s2.m], ['P1', 'M1'], 'S2 半边 NULL 保留已有半边 P1 仅补 M1（解析顺序：会话存档 > 全局默认）');
  assert.deepEqual([after.s3.p, after.s3.m], ['P2', 'M2'], 'S3 已有完整存档绝不被覆盖');
  assert.equal(after.s1.u, before.s1.u, '补钉不得修改 updated_at（S1）');
  assert.equal(after.s2.u, before.s2.u, '补钉不得修改 updated_at（S2）');
  assert.equal(after.s3.u, before.s3.u, 'S3 未触碰，updated_at 原样');
});

// P3-TC07b｜新会话钉死兜底：建行未存档的新会话同样被启动补钉补为非空存档｜边界值
check('P3-TC07b 真实 repo 新会话钉死兜底：新建 (NULL,NULL) 行经启动补钉获得 (P1,M1) 非空存档', () => {
  assert.ok(sessionRepo, `真实 session-repo 装载失败：${realModuleErr}`);
  const sN = sessionRepo!.createSession('补钉前新建', 'm0');
  assert.deepEqual([sessionSnapshot(sN.id).p, sessionSnapshot(sN.id).m], [null, null], '前置：新建行存档为 (NULL,NULL)');
  const patched = sessionRepo!.backfillLegacySessionModelOverrides(makeBackfillResolver({ providerId: 'P1', modelId: 'M1' }));
  assert.equal(patched, 1, `新建未存档行应恰补钉 1 条，实际 ${patched}`);
  assert.deepEqual([sessionSnapshot(sN.id).p, sessionSnapshot(sN.id).m], ['P1', 'M1'], '新会话经补钉获得非空存档（不留 NULL 漂移面）');
});

// P3-TC08｜存量历史会话补钉迁移重复启动保持幂等不二次篡改（真实 repo 直调）｜边界值
// 前置：本用例自建两行并完成首轮补钉；随后模拟重启全局默认已改 (P3,M3) 再跑同一迁移
// 断言：第二轮 backfill 命中 0 行；全部行存档与首轮迁移后逐字一致
check('P3-TC08 真实 repo 幂等：默认改 (P3,M3) 后二次执行零命中零改写', () => {
  assert.ok(sessionRepo, `真实 session-repo 装载失败：${realModuleErr}`);
  const i1 = sessionRepo!.createSession('幂等-全空', 'm0');
  const i2 = sessionRepo!.createSession('幂等-半边', 'm0');
  sessionRepo!.updateSession(i2.id, { providerOverride: 'P1' });
  sessionRepo!.backfillLegacySessionModelOverrides(makeBackfillResolver({ providerId: 'P1', modelId: 'M1' }));
  const snapshot1 = { i1: sessionSnapshot(i1.id), i2: sessionSnapshot(i2.id) };
  assert.deepEqual([snapshot1.i1.p, snapshot1.i1.m], ['P1', 'M1'], '首轮补钉后 i1 = (P1,M1)');
  assert.deepEqual([snapshot1.i2.p, snapshot1.i2.m], ['P1', 'M1'], '首轮补钉后 i2 = (P1,M1)');
  // 模拟重启：全局默认已变为 (P3,M3)——幂等补钉不得借新默认二次改写。
  const patched = sessionRepo!.backfillLegacySessionModelOverrides(makeBackfillResolver({ providerId: 'P3', modelId: 'M3' }));
  assert.equal(patched, 0, `二次执行必须零补钉，实际 ${patched}`);
  const snapshot2 = { i1: sessionSnapshot(i1.id), i2: sessionSnapshot(i2.id) };
  assert.deepEqual(snapshot2, snapshot1, '二次启动后存档逐字一致（零二次改写）');
});

// P3-TC15｜多暂态会话同时物化各自钉死所选模型互不串写（真实 repo DB 行为侧）｜并发与状态
// 前置：两个暂态会话（renderer 预生成 id 沿用建行，SESSION_CREATE specId 同款）并行存在；
//       交错物化反序收口——B 选 (P2,M2) 先完成、A 选 (P1,M1) 后完成（若钉死依赖跨会话共享
//       「待物化选择」可变态，后完成者会覆盖先完成者）；全局默认 (P1,M1) 恒定
// 断言：A 行 (P1,M1)、B 行 (P2,M2) 各自固化；A 重放物化后 B 复查逐字不变（互不覆盖）
check('P3-TC15 多暂态会话并行存在交错物化：A(P1,M1)/B(P2,M2) 反序收口各自固化自身存档、A 重放后 B 复查不变', () => {
  assert.ok(sessionRepo, `真实 session-repo 装载失败：${realModuleErr}`);
  const lastUsed = { providerId: 'P1', modelId: 'M1' };
  // 生产 SESSION_CREATE「创建即钉死」同款协议：resolveSessionModel → 非空双值 → updateSession 写行。
  const pin = (id: string, providerOverride: string | null, modelOverride: string | null) => {
    const resolved = resolveSessionModel!({ providerOverride, modelOverride }, lastUsed, backfillLibrary);
    if (resolved.provider && resolved.modelId) {
      sessionRepo!.updateSession(id, { providerOverride: resolved.provider.id, modelOverride: resolved.modelId });
    }
  };
  // ① 两个暂态会话并行存在（各自预生成 id 建行、均无存档）
  const idA = 'p3tc15-transient-a';
  const idB = 'p3tc15-transient-b';
  sessionRepo!.createSession('会话 1', 'sonnet', null, idA);
  sessionRepo!.createSession('会话 2', 'sonnet', null, idB);
  assert.deepEqual([sessionSnapshot(idA).p, sessionSnapshot(idA).m], [null, null], '前置：暂态 A 行无存档');
  assert.deepEqual([sessionSnapshot(idB).p, sessionSnapshot(idB).m], [null, null], '前置：暂态 B 行无存档');
  // ② 交错物化（反序收口：B 先完成、A 后完成）
  pin(idB, 'P2', 'M2');
  pin(idA, 'P1', 'M1');
  // ③ 各自只固化自身模型存档
  assert.deepEqual([sessionSnapshot(idA).p, sessionSnapshot(idA).m], ['P1', 'M1'], 'A 固化自身选择 (P1,M1)');
  assert.deepEqual([sessionSnapshot(idB).p, sessionSnapshot(idB).m], ['P2', 'M2'], 'B 固化自身选择 (P2,M2)——不被 A 的物化覆盖');
  // ④ A 重放物化（重复触发/重试同款），B 复查逐字不变
  pin(idA, 'P1', 'M1');
  assert.deepEqual([sessionSnapshot(idA).p, sessionSnapshot(idA).m], ['P1', 'M1'], 'A 重放后自身存档稳定');
  assert.deepEqual([sessionSnapshot(idB).p, sessionSnapshot(idB).m], ['P2', 'M2'], 'A 重放后 B 存档不变（互不覆盖）');
});

console.log('=== P3 · D 组 bridge/init.ts 建会话钉死与全局 lastUsed 隔离（R1-P2-05 行为直测） ===');

// 捕获桩取出 deps 的类型收窄（结构对齐 BridgeManagerDeps 建会话面三键）。
interface CapturedBridgeDeps {
  createSession: (name: string, model: string, workingDir: string | null) => { id: string };
  resolveModel: () => string;
  profiles: () => typeof bridgeProfilesFixture;
}
const capturedDeps = (): CapturedBridgeDeps | null => capturedManagerDeps as CapturedBridgeDeps | null;

// R1-P2-05｜IM 桥接建会话直接调 createSession 未钉死 (providerOverride, modelOverride)｜正常路径
// 前置：initBridge 装载真实 bridge/init（buildManagerDeps 真函数），manager 为捕获桩；全局默认
//       lastUsed=(P-last, M-last) 且供应商库含该对
// 断言：deps.createSession（manager.ts:290 同款调用形态）落库行 (providerOverride, modelOverride)
//       非空且恰为建会话时全局默认
check('R1-P2-05 桥接建会话即钉死：deps.createSession 落库非空 (P-last, M-last)（建会话时全局默认）', () => {
  assert.ok(bridgeInit, `bridge/init 装载失败：${bridgeInitErr}`);
  assert.ok(sessionRepo, `真实 session-repo 装载失败：${realModuleErr}`);
  const bridgeUd = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-link-p3-bridge-ud-'));
  bridgeTempDirs.push(bridgeUd);
  bridgeInit.initBridge({ getWindow: () => null, userDataDir: bridgeUd });
  const deps = capturedDeps();
  assert.ok(deps, 'initBridge 未将 buildManagerDeps 产物传入 manager（捕获桩未命中）');
  // manager.ts:290 同款调用形态：createSession(name, deps.resolveModel(), deps.profiles().global.workingDir)
  const s = deps!.createSession('[feishu] 张三', deps!.resolveModel(), deps!.profiles().global.workingDir);
  const rowS = sessionRepo!.getSession(s.id);
  assert.ok(rowS, '桥接建会话行未落库');
  assert.equal(rowS!.providerOverride, 'P-last', `桥接建会话必须立即钉死 provider_override=建会话时全局默认，实际 ${JSON.stringify(rowS!.providerOverride)}`);
  assert.equal(rowS!.modelOverride, 'M-last', `桥接建会话必须立即钉死 model_override=建会话时全局默认，实际 ${JSON.stringify(rowS!.modelOverride)}`);
});

// R1-P2-05｜桥接建会话绝不写全局「最近使用」｜边界值
check('R1-P2-05 全局 lastUsed 零污染 + BRIDGE_SESSIONS_UPSERTED 广播保留：recordLastUsedProviderModel 零调用', () => {
  assert.equal(lastUsedWrites.length, 0, `桥接建会话触碰全局 lastUsed：${JSON.stringify(lastUsedWrites)}`);
  assert.deepEqual([bridgeConfigState.lastUsedProviderId, bridgeConfigState.lastUsedModelId], ['P-last', 'M-last'], '全局默认配置对象被改写（零污染破缺）');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { IPC_CHANNELS } = require(path.join(repoRoot, 'src', 'shared', 'types', 'ipc.ts')) as typeof import('../src/shared/types/ipc');
  const up = pushedBus.find((p) => p.ch === IPC_CHANNELS.BRIDGE_SESSIONS_UPSERTED) as { payload: { sessionId: string } } | undefined;
  assert.ok(up, '建会话 BRIDGE_SESSIONS_UPSERTED 广播丢失（既有渲染层重拉行为回退）');
  const rowS = sessionRepo!.getSession(up.payload.sessionId);
  assert.ok(rowS, '广播 sessionId 对应行不存在');
});

// R1-P2-05｜lastUsed 缺失回落库首 / 供应商库为空不写脏值｜边界值
check('R1-P2-05 lastUsed 缺失回落库首钉死 (P1,M1)；供应商库为空保持 NULL 不写脏值；全程零 lastUsed 写入', () => {
  const deps = capturedDeps();
  assert.ok(deps, '捕获桩未命中');
  // 场景二：全局 lastUsed 缺失 → resolveSessionModel 回落供应商库首，仍必须钉死非空存档。
  bridgeConfigState.lastUsedProviderId = null;
  bridgeConfigState.lastUsedModelId = null;
  const s2 = deps!.createSession('[wechat] 李四', deps!.resolveModel(), null);
  const row2 = sessionRepo!.getSession(s2.id);
  assert.ok(row2, '场景二建会话行未落库');
  assert.deepEqual([row2!.providerOverride, row2!.modelOverride], ['P1', 'M1'], 'lastUsed 缺失必须回落库首钉死非空存档（不留 NULL 漂移面）');
  // 场景三：供应商库为空 → 解析 null → 不写脏值（行保持 NULL，交由启动补钉兜底，P3.2 边界）。
  bridgeLibrary.length = 0;
  const s3 = deps!.createSession('[wechat] 王五', deps!.resolveModel(), null);
  const row3 = sessionRepo!.getSession(s3.id);
  assert.ok(row3, '场景三建会话行未落库');
  assert.equal(row3!.providerOverride, null, '空供应商库不得写脏 provider_override');
  assert.equal(row3!.modelOverride, null, '空供应商库不得写脏 model_override');
  assert.equal(lastUsedWrites.length, 0, '三场景全程零 lastUsed 写入');
});

console.log('=== P3 · C 组 结构契约（readRel 读源码钉形态） ===');

const handlers = readRel('src/main/ipc-handlers.ts');
const ipcTypes = readRel('src/shared/types/ipc.ts');
const sessionStore = readRel('src/renderer/stores/session-store.ts');
const tlSelector = readRel('src/renderer/components/chat/ThinkingLevelSelector.vue');
const sessionRepoSrc = readRel('src/main/database/repositories/session-repo.ts');
const mainIndex = readRel('src/main/index.ts');

const sessionCreateBody = slice(handlers, 'regInvokeHandler(IPC_CHANNELS.SESSION_CREATE', 'regInvokeHandler(IPC_CHANNELS.SESSION_GET');
const sessionUpdateBody = slice(handlers, 'IPC_CHANNELS.SESSION_UPDATE,', 'IPC_CHANNELS.SESSION_SET_PINNED');
const sessionDeleteBody = slice(handlers, 'regInvokeHandler(IPC_CHANNELS.SESSION_DELETE', 'IPC_CHANNELS.SESSION_UPDATE,');
const chatSendBody = slice(handlers, 'regInvokeHandler(IPC_CHANNELS.CHAT_SEND', 'regInvokeHandler(IPC_CHANNELS.CHAT_ABORT');

// P3-TC01｜暂态会话首次发送物化更新全局新会话默认模型（主链结构侧）｜正常路径
// 前置：暂态会话选 (P2,M2) 后首发物化
// 断言：fromTransient 通道全链在场；SESSION_CREATE 零写全局；CHAT_SEND 成功受理后唯一消费点写全局
check('P3-TC01 物化默认更新主链：fromTransient 全链 + SESSION_CREATE 零写全局 + CHAT_SEND 唯一消费点', () => {
  assert.match(ipcTypes, /export interface SessionCreateSpec[\s\S]*?fromTransient\?: boolean;/, 'SessionCreateSpec 缺 fromTransient 字段');
  assert.match(handlers, /const newlyMaterializedTransientSessions = new Set<string>\(\);/, '缺模块级 newlyMaterializedTransientSessions 集合');
  assert.ok(!sessionCreateBody.includes('recordLastUsedProviderModel('), 'SESSION_CREATE 残留 recordLastUsedProviderModel（建会话即污染全局默认）');
  assert.ok(!sessionCreateBody.includes('broadcastProvidersChanged()'), 'SESSION_CREATE 残留 broadcastProvidersChanged');
  assert.match(sessionCreateBody, /spec\?\.fromTransient === true[\s\S]*?newlyMaterializedTransientSessions\.add\(session\.id\)/, 'SESSION_CREATE 缺 fromTransient===true → add(session.id) 登记');
  // 登记必须位于附件绑定回滚危险点之后（绑定失败 rollback 路径不得登记）。
  const bindIdx = sessionCreateBody.indexOf('bindTransientAttachmentsToSession');
  const addIdx = sessionCreateBody.indexOf('newlyMaterializedTransientSessions.add(session.id)');
  assert.ok(bindIdx >= 0 && addIdx > bindIdx, '集合登记早于附件绑定危险点（回滚路径会留下已登记但已回滚的会话）');
  const consumeIdx = chatSendBody.indexOf('newlyMaterializedTransientSessions.delete(sessionId)');
  assert.ok(consumeIdx >= 0, 'CHAT_SEND 缺 newlyMaterializedTransientSessions.delete(sessionId) 消费点');
  assert.equal([...handlers.matchAll(/newlyMaterializedTransientSessions\.delete\(sessionId\)/g)].length, 1, '消费点必须唯一（P7 编辑重发等通道绝不清费）');
  assert.match(chatSendBody, /const effProviderId = session\.providerOverride;/, '消费点缺 effProviderId 取会话存档');
  assert.match(chatSendBody, /const effModelId = session\.modelOverride;/, '消费点缺 effModelId 取会话存档');
  assert.match(chatSendBody, /if \(effProviderId && effModelId\) \{[\s\S]*?recordLastUsedProviderModel\(effProviderId, effModelId\);[\s\S]*?broadcastProvidersChanged\(\);/, '消费点缺双非空守卫 + recordLastUsed + broadcast');
  assert.match(sessionStore, /createSession\(materializedName, \{[\s\S]*?fromTransient: true/, 'materializeActiveTransient 缺 fromTransient: true');
});

// P3-TC02（结构侧）｜物化建行即钉死非空存档（无论是否传 override）｜正常路径
// 断言：SESSION_CREATE 建行后一律 resolveSessionModel 并立即写入该会话行（不留 NULL）
check('P3-TC02 结构：SESSION_CREATE 建行后一律 resolveSessionModel 解析并立即写行钉死（零 NULL 存档）', () => {
  assert.match(sessionCreateBody, /resolveSessionModel\(/, 'SESSION_CREATE 未调 resolveSessionModel');
  assert.match(sessionCreateBody, /providerOverride: providerOverride \?\? null/, '解析入参未兜底 providerOverride ?? null');
  assert.match(sessionCreateBody, /modelOverride: modelOverride \?\? null/, '解析入参未兜底 modelOverride ?? null');
  assert.match(sessionCreateBody, /getProviderModelSources\(\)/, '解析未喂供应商库源');
  assert.match(sessionCreateBody, /resolved\.provider && resolved\.modelId/, '缺非空双值守卫（空库不得写脏值）');
  assert.match(sessionCreateBody, /updateSession\(session\.id, \{ providerOverride: resolved\.provider\.id, modelOverride: resolved\.modelId \}/, '解析结果未立即写回会话行（创建即钉死）');
});

// P3-TC03｜既有已物化会话切换模型绝不修改全局新会话默认模型（主链结构侧）｜正常路径
// 断言：SESSION_UPDATE 彻底删除 touchedSelection / recordLastUsedProviderModel / broadcastProvidersChanged
check('P3-TC03 结构：SESSION_UPDATE 零 touchedSelection / recordLastUsedProviderModel / broadcastProvidersChanged', () => {
  assert.ok(sessionUpdateBody.length > 0, 'SESSION_UPDATE 段切片为空（定位锚漂移，先修切片）');
  assert.ok(!sessionUpdateBody.includes('touchedSelection'), 'SESSION_UPDATE 残留 touchedSelection');
  assert.ok(!sessionUpdateBody.includes('recordLastUsedProviderModel'), 'SESSION_UPDATE 残留 recordLastUsedProviderModel（切模型污染全局默认）');
  assert.ok(!sessionUpdateBody.includes('broadcastProvidersChanged'), 'SESSION_UPDATE 残留 broadcastProvidersChanged');
});

// P3-TC05｜全局默认变更后既有会话发言/探测锁定自身存档｜正常路径
// 断言：CHAT_SEND spawn 注入 providerOverride/modelOverride 均取自 DB 行 session（非全局配置）
check('P3-TC05 结构：CHAT_SEND spawn 注入 session.providerOverride/modelOverride（自身 DB 存档，非全局默认）', () => {
  assert.match(chatSendBody, /const session = sessionRepo\.getSession\(sessionId\);/, 'CHAT_SEND 未按 DB 行取会话');
  assert.match(chatSendBody, /providerOverride: session\.providerOverride/, 'spawn 未传会话自身 providerOverride');
  assert.match(chatSendBody, /modelOverride: session\.modelOverride/, 'spawn 未传会话自身 modelOverride');
});

// P3-TC06｜暂态会话反复切换模型未发送放弃不改全局默认｜边界值
// 断言：setActiveSessionProviderModel 暂态分支纯内存写、任何 IPC 落库通道都不触达
check('P3-TC06 结构：setActiveSessionProviderModel 暂态分支纯内存写（return 前零 updateSession/IPC）', () => {
  const fn = slice(sessionStore, 'async setActiveSessionProviderModel(', '\n    },');
  assert.ok(fn.length > 0, 'setActiveSessionProviderModel 切片为空');
  const transientBranch = slice(fn, 'if (this.activeSession.transient)', 'return;');
  assert.ok(transientBranch.length > 0, '暂态分支缺失');
  assert.match(transientBranch, /this\.activeSession\.providerOverride = providerId;/, '暂态分支未原位写 providerOverride');
  assert.match(transientBranch, /this\.activeSession\.modelOverride = modelId;/, '暂态分支未原位写 modelOverride');
  assert.ok(!transientBranch.includes('updateSession'), '暂态分支触达 updateSession（未发送即落库）');
  assert.ok(!transientBranch.includes('window.claudeLink.'), '暂态分支触达 IPC 通道');
});

// P3-TC09｜已物化会话撤回首条改模型重发不改全局默认（P7 通道隔离）｜边界值
// 断言：全文件 recordLastUsedProviderModel 调用恰 1 处（CHAT_SEND）；集合引用仅在声明/DELETE 清理/CREATE 登记/SEND 消费
check('P3-TC09 结构：recordLastUsedProviderModel 全文件唯一 1 处调用；登记集合零越界引用（P7 编辑重发通道永不触碰）', () => {
  const callSites = [...handlers.matchAll(/recordLastUsedProviderModel\((?! )/g)];
  assert.equal(callSites.length, 1, `recordLastUsedProviderModel 调用应恰 1 处（CHAT_SEND 消费点），实际 ${callSites.length} 处`);
  const calls = [...handlers.matchAll(/recordLastUsedProviderModel\(effProviderId, effModelId\)/g)];
  assert.equal(calls.length, 1, '唯一调用形态必须是 CHAT_SEND 消费点 recordLastUsedProviderModel(effProviderId, effModelId)');
  // 唯一调用点必须落在 CHAT_SEND 段内（全局位置双检）。
  const callGlobalIdx = handlers.indexOf('recordLastUsedProviderModel(effProviderId, effModelId)');
  const sendGlobalStart = handlers.indexOf('regInvokeHandler(IPC_CHANNELS.CHAT_SEND');
  assert.ok(callGlobalIdx > sendGlobalStart && callGlobalIdx < sendGlobalStart + chatSendBody.length, '唯一 recordLastUsed 调用不在 CHAT_SEND 段内');
  // 声明 1 + DELETE delete(id) 1 + CREATE add(session.id) 1 + SEND delete(sessionId) 1 = 4
  // P7（2026-12-01）撞钉同步：CHAT_EDIT 注释提及集合名不算代码引用——剔除整行注释后计数。
  const codeRefs = handlers.split('\n').filter((l) => !l.trim().startsWith('//') && l.includes('newlyMaterializedTransientSessions')).length;
  assert.equal(codeRefs, 4, `newlyMaterializedTransientSessions 代码引用应恰 4 处（声明/DELETE 清理/CREATE 登记/SEND 消费），实际 ${codeRefs}`);
  assert.match(sessionDeleteBody, /newlyMaterializedTransientSessions\.delete\(id\)/, 'SESSION_DELETE 缺集合清理（删会话泄漏登记）');
});

// P3-TC10｜思考强度下拉菜单展开后仅按 Escape 关闭其他键不误关【裁决 D-02】｜边界值
// 断言：handleEscape 首行 event.key !== 'Escape' 早退；preventDefault/关菜单仅在其后
check('P3-TC10 结构：handleEscape 仅 event.key===Escape 生效（其他键一律不吞不关菜单，D-02）', () => {
  const fn = slice(tlSelector, 'function handleEscape(', '\n}');
  assert.ok(fn.length > 0, 'handleEscape 函数缺失');
  const keyGuardIdx = fn.indexOf("if (event.key !== 'Escape') return;");
  assert.ok(keyGuardIdx >= 0, "handleEscape 缺首行 event.key !== 'Escape' 早退守卫");
  const menuIdx = fn.indexOf('if (showMenu.value)');
  assert.ok(menuIdx > keyGuardIdx, 'showMenu 判断必须位于 key 守卫之后（否则其他键仍被吞）');
  const pdIdx = fn.indexOf('event.preventDefault()');
  assert.ok(pdIdx > keyGuardIdx, 'preventDefault 必须仅在 Escape 分支内');
});

// P3-TC11｜暂态会话首条发送前同步校验拒收不更新全局默认｜异常路径
// 断言：消费点位于 sendMessage 与附件升格成功之后、catch 回滚之前（回滚路径零消费）
check('P3-TC11 结构：消费点位于 sendMessage+附件升格之后、catch 回滚之前（校验失败/回滚零消费）', () => {
  const sendIdx = chatSendBody.indexOf('sendMessage(sessionId, prepared.prompt)');
  assert.ok(sendIdx >= 0, 'CHAT_SEND 未找到 sendMessage 调用');
  const promoteIdx = chatSendBody.indexOf("markAttachmentsStatus(prepared.attachmentIds, 'message')");
  assert.ok(promoteIdx >= 0, 'CHAT_SEND 未找到附件升格调');
  const consumeIdx = chatSendBody.indexOf('newlyMaterializedTransientSessions.delete(sessionId)');
  const catchIdx = chatSendBody.indexOf('} catch (error)');
  assert.ok(consumeIdx > sendIdx, '消费点在 sendMessage 之前（同步校验失败路径会误消费）');
  assert.ok(consumeIdx > promoteIdx, '消费点在附件升格之前');
  assert.ok(consumeIdx < catchIdx, '消费点落入 catch 回滚块内（回滚路径绝不清费）');
});

// P3-TC14｜异步保存旧会话设置期间切会话不把活跃界面弹回旧会话｜并发与状态
// 断言：三 setter 入口捕获 sessionId；await 返回后 activeSession 赋值带 id 守卫；patchSessionInLists 无条件同步
check('P3-TC14 结构：ProviderModel/PermissionMode/ThinkingLevel 三 setter 竞态守卫 + 无条件 patchSessionInLists', () => {
  const setters: Array<[string, string]> = [
    ['async setActiveSessionProviderModel(', 'ProviderModel'],
    ['async setActiveSessionPermissionMode(', 'PermissionMode'],
    ['async setActiveSessionThinkingLevel(', 'ThinkingLevel'],
  ];
  for (const [marker, label] of setters) {
    const fn = slice(sessionStore, marker, '\n    },');
    assert.ok(fn.length > 0, `${label} 切片为空`);
    assert.match(fn, /const sessionId = this\.activeSession\.id;/, `${label} 入口未捕获 sessionId`);
    assert.match(fn, /if \(this\.activeSession\?\.id === sessionId\) this\.activeSession = updated;/, `${label} 缺 activeSession 竞态守卫（异步返回弹回旧会话）`);
    const patchIdx = fn.indexOf('this.patchSessionInLists(updated.id, updated);');
    assert.ok(patchIdx >= 0, `${label} 缺 patchSessionInLists(updated.id, updated) 同步`);
    const guardIdx = fn.indexOf('if (this.activeSession?.id === sessionId) this.activeSession = updated;');
    assert.ok(patchIdx > guardIdx, `${label} patchSessionInLists 时序异常（应在守卫之后）`);
    assert.ok(!/if \(this\.activeSession\?\.id === sessionId\) \{\s*\n\s*this\.patchSessionInLists/.test(fn), `${label} patchSessionInLists 被竞态守卫条件包裹（必须无条件同步列表）`);
  }
});

// B/C 组补充：backfill 真源码结构钉（TC07/TC08 的结构半——行为半在 B 组真实 repo 直调）。
check('P3-TC07/08 结构：session-repo 导出 backfillLegacySessionModelOverrides（NULL 查询/单事务/不改 updated_at）+ index.ts 迁移链挂载', () => {
  assert.match(sessionRepoSrc, /export function backfillLegacySessionModelOverrides\(/, 'session-repo 缺 backfillLegacySessionModelOverrides 导出');
  assert.match(sessionRepoSrc, /provider_override IS NULL OR model_override IS NULL/, 'backfill 查询条件失真（必须仅命中 NULL 行）');
  assert.match(sessionRepoSrc, /UPDATE sessions SET provider_override = \?, model_override = \? WHERE id = \?/, 'backfill UPDATE 语句失真');
  const bfStart = sessionRepoSrc.indexOf('export function backfillLegacySessionModelOverrides(');
  const bfEnd = sessionRepoSrc.indexOf('\nexport ', bfStart + 10);
  const bf = bfEnd < 0 ? sessionRepoSrc.slice(bfStart) : sessionRepoSrc.slice(bfStart, bfEnd);
  assert.ok(!bf.includes('updated_at = '), 'backfill 函数体写入 updated_at（补钉不得改时间戳）');
  assert.match(bf, /\.transaction\(/, 'backfill 未包单事务');
  assert.match(mainIndex, /backfillLegacySessionModelOverrides\(/, 'index.ts 未挂载启动补钉');
  const idxAnchor = mainIndex.indexOf('migrateLegacyContextWindowOverridesToProfiles()');
  const bfIdx = mainIndex.indexOf('backfillLegacySessionModelOverrides(');
  assert.ok(idxAnchor >= 0 && bfIdx > idxAnchor, '补钉必须挂在 migrateLegacyContextWindowOverridesToProfiles() 之后');
  assert.match(mainIndex, /backfillLegacySessionModelOverrides\([\s\S]*?logger\.(info|warn)/, '补钉调用缺日志留痕');
});

// ── 收尾：内存库关闭 + 桥接临时目录清扫（尽力而为，失败吞异常不影响判定）──
try { memoryDb.close(); } catch { /* 尽力而为 */ }
for (const dir of bridgeTempDirs) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 尽力清扫 */ }
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
