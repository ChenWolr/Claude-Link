// scripts/tdd-translate-zh-guard-verify.ts
// C3「中文保全校验」行为契约卷（2026-11-23 聊天页原型落地 + 翻译一律译成中文批次；
// 规格 = docs/plans/2026-11-23-chat-ui-parity-translation-zh/00-行为契约.md C3-1~C3-5、
// 02-测试用例清单.md C3 节 23 条）。
//
// 用例映射（check 计数，失败 exit 1）：
//   C3-N1 译文汉字不足一半时弃用        C3-N2 译文汉字恰达一半时保留
//   C3-N3 译文汉字多于原文时保留        C3-N4 接管引擎的结果同样经过校验
//   C3-B1 原文汉字恰 3 个时启用校验     C3-B2 原文汉字不足 3 个时不校验
//   C3-B3 奇数半数按「不足」严格判定（两实例） C3-B4 汉字数按出现次数计（两实例）
//   C3-B5 译文为空串按弃用处理          C3-B6 假名与标点不计入汉字数
//   C3-B7 原文不含汉字的段不校验
//   C3-E1 全弃用段落原文（done 无 error） C3-E2 全弃用告警含全部尝试引擎名（logger 垫片）
//   C3-E3 被弃用引擎下次仍可首位尝试     C3-E4 硬失败与弃用并存维持失败态
//   C3-E5 限流失败与弃用并存维持失败态   C3-E6 部分段落原文其余段正常完成
//   C3-E7 重新翻译不重发已回落原文的段
//   C3-S1 弃用回落的原文段写入段缓存     C3-S2 多段并发弃用判定段间互不串扰
//   C3-S3 并发双 START 请求不放大        C3-S4 流式已定稿段全弃用同样落原文
//   C3-S5 探测路径不应用中文保全校验（联动钉）
//
// 夹具口径（出卷 §C3 约定）：B = bing-web、A = alibaba-web、Q = volcengine-web、两引擎 =
// sogou-web / youdao-web；引擎条目 id 与 kind 同名（warn 文本按引擎名断言）。H3 = 汉字数 ≥ 3
// 的待翻段；丢中文译文 LOST（0 汉字）；保中文译文 KEPT（汉字数不少于原文一半）。两引擎默认
// 返回成功应答，用来证明它们自始至终没被请求（含汉字段按 C2-2 只送 B/A/Q）。
//
// 夹具适配申报（对 02 清单示例字面的一处批量偏离，断言语义逐条保留）：
// ① 02 清单 C3-N2/B3/B4/B6 的原文是纯汉字段（如「这是中文内容」）——C1 落地后纯汉字段
// isNoTranslateSegment 判无需翻译零送翻，永远到不了引擎组 → 补拉丁后缀使其成为可送翻混排段。
// ② 02 清单部分示例字符串的汉字数与其自标计数不符（「这是中文内容」= 6 汉字非 4；「这是中文
// 内容啊」= 7 非 5；「中文内容/是中文内容」= 4/5 非 2/3）——按各条「断言要点」列的判定语义
// （4 汉字原文×2 汉字译文=恰一半保留；5 汉字原文半数 2.5、2 弃 3 保）取汉字数精确的等价夹具，
// 请求序列与译文期望逐字照抄断言列。
//
// 断言口径：全部落在服务边界——请求序列（engineKind 序）、段译文逐字、status、error 文本、
// warn 文本含三引擎名、缓存值（__p5hooks.segmentCache）。跨 realm 数组不用 deepStrictEqual
// （join 字面比较）。
//
// 驱动手法（照 scripts/tdd-translate-zh-skip-verify.ts 的 loadService）：translation-service 与
// translation-engines 依赖 electron 连接面 → TS→CJS 转译整模块入 vm，require 垫片把
// config-manager/logger/push-bus/electron 替为手写 stub（push-bus 捕获推送帧；logger.warn 捕获
// 调用文本数组——C3-E2 垫片）、node:crypto/http/https/tls 与 shared/translation-core 走真实模块；
// __setTranslationEnginesTransportForTest 传输替身短路真实 HTTP（禁真网）。每例独立装载一份全新
// 模块（模块级三表与冷却表隔离）。
//
// RED 留证：对未实现 C3 的当前代码首跑——校验缺失，丢中文译文被原样采信：N1/N4/B1/B3/B4/B5/B6/
// E1/E2/E4/E5/E6/E7/S1/S2/S3/S4 红（按用例设计红）；N2/N3/B2/B7/E3/S5 为突变守卫（改坏阈值/
// 比例/冷却/探测时才红），exit ≠ 0。
// 运行：npx tsx scripts/tdd-translate-zh-guard-verify.ts（登记 scripts/selftest-static-list.txt 尾部）

import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vm from 'node:vm';
import * as ts from 'typescript';
import * as translationCore from '../src/shared/translation-core';
import { IPC_CHANNELS } from '../src/shared/constants';
import type {
  TranslationStartResult,
  TranslationStateView,
  TranslationTarget,
} from '../src/shared/translation-core';

const repoRoot = path.resolve(__dirname, '..');
const read = (rel: string): string => fs.readFileSync(path.join(repoRoot, rel), 'utf8');
const serviceSrc = read('src/main/modules/translation-service.ts');
const enginesSrc = read('src/main/modules/translation-engines.ts');

let pass = 0;
let fail = 0;
async function runCheck(name: string, fn: () => void | Promise<void>): Promise<void> {
  try {
    await fn();
    pass += 1;
    console.log(`  ✅ ${name}`);
  } catch (e) {
    fail += 1;
    console.log(`  ❌ ${name} — ${(e as Error).message.slice(0, 300)}`);
  }
}

// ── 传输替身（同 C1 卷契约 {engineKind, segment, signal} → {ok,text}|{ok,error}） ──

type Resp = string | { ok: false; error: string };

interface EngineCall {
  engineKind: string;
  segment: string;
  signal: AbortSignal;
  respond(text: string): void;
  fail(error: string): void;
}

type Transport = (req: { engineKind: string; segment: string; signal: AbortSignal }) => Promise<{ ok: true; text: string } | { ok: false; error: string }>;

interface TransportCtl {
  calls: EngineCall[];
  transport: Transport;
}

/** 自动 transport：responder 决定应答（成功文本 / 硬失败），未覆盖的引擎回落 fallback。 */
function makeAutoTransport(
  responder?: (kind: string, segment: string) => Resp,
): TransportCtl {
  const calls: EngineCall[] = [];
  const transport: Transport = (req) =>
    new Promise<{ ok: true; text: string } | { ok: false; error: string }>((resolve) => {
      const call: EngineCall = {
        engineKind: req.engineKind,
        segment: req.segment,
        signal: req.signal,
        respond: (text) => resolve({ ok: true, text }),
        fail: (error) => resolve({ ok: false, error }),
      };
      calls.push(call);
      const scripted = responder ? responder(req.engineKind, req.segment) : `【译】${req.segment}`;
      if (typeof scripted === 'string') call.respond(scripted);
      else call.fail(scripted.error);
    });
  return { calls, transport };
}

/** 按引擎 kind 定应答；未列出的引擎（含两引擎）回落 KEPT（成功、保中文）。 */
function respondByKind(map: Record<string, Resp>): (kind: string, segment: string) => Resp {
  return (kind) => map[kind] ?? KEPT;
}

// ── vm 整模块装载（engines + service 各自全新实例，模块级状态隔离） ──

interface EnginesExports {
  createWebMtEngineGroup: unknown;
  __setTranslationEnginesTransportForTest(t: Transport | null): void;
}

interface ServiceExports {
  startTranslation(sessionId: string, target: TranslationTarget, sourceText: string): Promise<TranslationStartResult>;
  stopTranslation(translationId: string): boolean;
  retryTranslation(translationId: string): boolean;
  getTranslationStates(sessionId: string): TranslationStateView[];
  probeEngines(apply: boolean): Promise<{
    ok: boolean;
    engines: Array<{ id: string; kind: string; ok: boolean; latencyMs: number; error?: string }>;
  }>;
  __setTranslationTransportForTest(transport: Transport | null): void;
}

interface LoadedService {
  mod: ServiceExports;
  hooks: {
    translations: Map<string, { id: string; sessionId: string; status: string }> | null;
    bySession: Map<string, Set<string>> | null;
    segmentCache: Map<string, Map<string, string>> | null;
  };
  calls: EngineCall[];
  /** logger.warn 捕获（engines/service 共用同一垫片；C3-E2 断言面）。 */
  warns: string[];
  pushes: Array<{ channel: string; payload: { kind: string; translationId: string; sessionId: string; target: TranslationTarget; segmentIndex?: number; text?: string; translatedSegments?: number; totalSegments?: number; error?: string } }>;
}

const HOOKS_SUFFIX = `
; if (typeof __p5hooks === 'function') __p5hooks({
  translations: (typeof translations !== 'undefined') ? translations : null,
  bySession: (typeof bySession !== 'undefined') ? bySession : null,
  segmentCache: (typeof segmentCache !== 'undefined') ? segmentCache : null,
});
`;

function transpile(src: string): string {
  return ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  }).outputText;
}

function runInVm(js: string, extraGlobals: Record<string, unknown>, requireShim: (spec: string) => unknown): Record<string, unknown> {
  const moduleObj: { exports: unknown } = { exports: {} };
  const factory = vm.runInNewContext(
    `(function(require, exports, module, __filename, __dirname){ ${js}\n})`,
    vm.createContext({
      setTimeout,
      clearTimeout,
      Buffer,
      console,
      URL,
      URLSearchParams,
      AbortController,
      ...extraGlobals,
    }),
  ) as (r: unknown, e: unknown, m: { exports: unknown }, f: string, d: string) => void;
  factory(requireShim, moduleObj.exports, moduleObj, 'm.ts', path.join(repoRoot, 'src/main/modules'));
  return moduleObj.exports as Record<string, unknown>;
}

/** 夹具引擎组：五引擎全启用，id 与 kind 同名（warn 文本/请求序列按引擎名断言）。 */
const GUARD_ENGINES = {
  engines: [
    { id: 'bing-web', kind: 'bing-web', enabled: true, order: 0 },
    { id: 'alibaba-web', kind: 'alibaba-web', enabled: true, order: 1 },
    { id: 'volcengine-web', kind: 'volcengine-web', enabled: true, order: 2 },
    { id: 'sogou-web', kind: 'sogou-web', enabled: true, order: 3 },
    { id: 'youdao-web', kind: 'youdao-web', enabled: true, order: 4 },
  ],
};

/** 装载一份全新 translation-engines + translation-service（stub 依赖 + 真实 shared + 传输替身 + warn 捕获）。 */
function loadService(opts: { manual?: TransportCtl } = {}): LoadedService {
  const fakeProcess = { env: {} as Record<string, string | undefined> };
  const fakeElectron = {
    session: { defaultSession: { resolveProxy: async () => 'DIRECT' } },
  };
  const pushes: LoadedService['pushes'] = [];
  const warns: string[] = [];
  const configStub = { getConfig: () => ({ apiKey: '', apiBaseUrl: '', translation: GUARD_ENGINES }), saveConfig: () => ({}) };
  const loggerStub = {
    logger: {
      warn: (...args: unknown[]) => {
        warns.push(args.map((a) => (typeof a === 'string' ? a : String(a))).join(' '));
      },
      error: () => {},
      info: () => {},
      debug: () => {},
    },
  };
  const pushBusStub = {
    pushToMainWindow: (channel: string, payload: unknown) =>
      pushes.push({ channel, payload: payload as LoadedService['pushes'][number]['payload'] }),
  };

  // 1) translation-engines（全新实例）
  let hooks: LoadedService['hooks'] = { translations: null, bySession: null, segmentCache: null };
  const enginesRequire = (spec: string): unknown => {
    switch (spec) {
      case 'node:crypto':
        return require('node:crypto');
      case 'node:https':
        return require('node:https');
      case 'node:http':
        return require('node:http');
      case 'node:tls':
        return require('node:tls');
      case 'electron':
        return fakeElectron;
      case '../utils/logger':
        return loggerStub;
      case '../../shared/translation-core':
        return translationCore;
      default:
        throw new Error(`C3 卷 engines require 垫片未映射的模块：${spec}`);
    }
  };
  const enginesMod = runInVm(transpile(enginesSrc), { process: fakeProcess }, enginesRequire) as unknown as EnginesExports;

  // 2) translation-service（./translation-engines → 上面这份全新实例）
  const serviceRequire = (spec: string): unknown => {
    switch (spec) {
      case 'node:crypto':
        return require('node:crypto');
      case './config-manager':
        return configStub;
      case '../utils/logger':
        return loggerStub;
      case './push-bus':
        return pushBusStub;
      case './translation-engines':
        return enginesMod;
      case '../../shared/constants':
        return { IPC_CHANNELS };
      case '../../shared/translation-core':
        return translationCore;
      default:
        throw new Error(`C3 卷 service require 垫片未映射的模块：${spec}（隔离哨兵：出现未映射 import 即装载失败）`);
    }
  };
  const mod = runInVm(
    transpile(serviceSrc + HOOKS_SUFFIX),
    {
      process: fakeProcess,
      __p5hooks: (h: LoadedService['hooks']) => {
        hooks = h;
      },
    },
    serviceRequire,
  ) as unknown as ServiceExports;

  // 3) 传输替身注入（真实 HTTP 路径自此不可达；禁真网）
  const ctl = opts.manual ?? makeAutoTransport();
  mod.__setTranslationTransportForTest(ctl.transport);
  return { mod, hooks, calls: ctl.calls, warns, pushes };
}

// ── 夹具文本 ──

/** H3：12 汉字 + 拉丁尾（混排、整段 ≥ 40 字符——多段消息里不触发尾部并入）。 */
const H3 = '这个问题我们已经讨论过了，please check the configuration before the next release';
/** 丢中文译文：0 汉字（0×2 < 12 → 弃用）。 */
const LOST = 'Discussed already, please review the configuration.';
/** 保中文译文：17 汉字（17×2 ≥ 12 → 保留）。 */
const KEPT = '这个问题我们已经讨论过了，请检查配置';

const SID = 'sess-c3';

// ── 速断助手 ──

async function waitFor(fn: () => boolean, timeoutMs = 4000, label = ''): Promise<void> {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > timeoutMs) throw new Error(`waitFor 超时(${timeoutMs}ms): ${label}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function firstStatus(loaded: LoadedService, sessionId = SID): string | undefined {
  return loaded.mod.getTranslationStates(sessionId)[0]?.status;
}

function state0(loaded: LoadedService, sessionId = SID): TranslationStateView | undefined {
  return loaded.mod.getTranslationStates(sessionId)[0];
}

function messageState(loaded: LoadedService, messageId: string): TranslationStateView | undefined {
  return loaded.mod
    .getTranslationStates(SID)
    .find((s) => s.target.kind === 'message' && s.target.messageId === messageId);
}

function kindsOf(calls: EngineCall[]): string {
  return calls.map((c) => c.engineKind).join(',');
}

function assertSeq(calls: EngineCall[], expected: string[], label: string): void {
  assert.equal(
    kindsOf(calls),
    expected.join(','),
    `${label}：请求序列 ≠ [${expected.join(',')}]（实际 [${kindsOf(calls)}]）`,
  );
}

function assertNoTwoEngineCalls(loaded: LoadedService, label: string): void {
  const two = loaded.calls.filter((c) => c.engineKind === 'sogou-web' || c.engineKind === 'youdao-web');
  assert.equal(two.length, 0, `${label}：两引擎被请求（${kindsOf(two)}）——含汉字段按 C2-2 只送 B/A/Q`);
}

async function startSingle(loaded: LoadedService, source: string, messageId: string): Promise<string> {
  const r = await loaded.mod.startTranslation(SID, { kind: 'message', messageId }, source);
  assert.ok(r.ok, `START 被拒：${!r.ok ? r.error : ''}`);
  return r.ok ? r.translationId : '';
}

async function waitDone(loaded: LoadedService, label: string): Promise<void> {
  await waitFor(() => firstStatus(loaded) === 'done', 4000, `${label}：未完成`);
}

async function waitError(loaded: LoadedService, label: string): Promise<void> {
  await waitFor(() => firstStatus(loaded) === 'error', 4000, `${label}：未进 error 态`);
}

async function main(): Promise<void> {
  console.log('=== C3 中文保全校验（服务边界行为卷） ===');

  // ── N 组（正常） ──
  console.log('=== N 组（正常） ===');

  await runCheck('C3-N1 译文汉字不足一半时弃用该结果（[bing,alibaba]；done；译文=A 应答；推送无 error）', async () => {
    const loaded = loadService({ manual: makeAutoTransport(respondByKind({ 'bing-web': LOST })) });
    await startSingle(loaded, H3, 'm-n1');
    await waitDone(loaded, 'N1');
    assertSeq(loaded.calls, ['bing-web', 'alibaba-web'], 'N1');
    const st = state0(loaded);
    assert.equal(st?.status, 'done', 'N1：status ≠ done');
    assert.equal(st?.error, undefined, 'N1：出现 error');
    assert.strictEqual(st?.segments[0]?.translated, KEPT, 'N1：译文 ≠ A 的应答（严格）');
    assert.ok(!loaded.pushes.some((p) => p.channel === IPC_CHANNELS.TRANSLATION_EVENT && p.payload.kind === 'error'), 'N1：推送出现 error 帧');
    assertNoTwoEngineCalls(loaded, 'N1');
  });

  await runCheck('C3-N2 译文汉字恰达一半时保留（原文 4 汉字、译文 2 汉字：[bing]；译文=中文 ok）', async () => {
    const loaded = loadService({ manual: makeAutoTransport(respondByKind({ 'bing-web': '中文 ok' })) });
    // 夹具适配（头注）：02 示例原文「这是中文内容」实为 6 汉字（与自标「4 汉字」不符），按断言
    // 语义取 4 汉字原文 + 补拉丁后缀使 C1 放行送翻；译文「中文 ok」2 汉字 = 恰一半 → 保留。
    await startSingle(loaded, '这是中文 test', 'm-n2');
    await waitDone(loaded, 'N2');
    assertSeq(loaded.calls, ['bing-web'], 'N2');
    const st = state0(loaded);
    assert.equal(st?.status, 'done', 'N2：status ≠ done');
    assert.strictEqual(st?.segments[0]?.translated, '中文 ok', 'N2：译文 ≠ 中文 ok（严格）');
  });

  await runCheck('C3-N3 译文汉字多于原文时保留（[bing]；译文=B 应答）', async () => {
    const answer = '这确实是中文内容，英文部分已译';
    const loaded = loadService({ manual: makeAutoTransport(respondByKind({ 'bing-web': answer })) });
    await startSingle(loaded, '这是中文 English', 'm-n3');
    await waitDone(loaded, 'N3');
    assertSeq(loaded.calls, ['bing-web'], 'N3');
    const st = state0(loaded);
    assert.strictEqual(st?.segments[0]?.translated, answer, 'N3：译文 ≠ B 的应答');
  });

  await runCheck('C3-N4 接管引擎的结果同样经过校验（[bing,alibaba,qq]；译文=Q 应答；done）', async () => {
    const loaded = loadService({ manual: makeAutoTransport(respondByKind({ 'bing-web': LOST, 'alibaba-web': LOST })) });
    await startSingle(loaded, H3, 'm-n4');
    await waitDone(loaded, 'N4');
    assertSeq(loaded.calls, ['bing-web', 'alibaba-web', 'volcengine-web'], 'N4');
    const st = state0(loaded);
    assert.equal(st?.status, 'done', 'N4：status ≠ done');
    assert.strictEqual(st?.segments[0]?.translated, KEPT, 'N4：译文 ≠ Q 的应答（严格）');
    assertNoTwoEngineCalls(loaded, 'N4');
  });

  // ── B 组（边界） ──
  console.log('=== B 组（边界） ===');

  await runCheck('C3-B1 原文汉字恰 3 个时启用校验（没问题 OK → [bing,alibaba]；译文=A 应答）', async () => {
    const loaded = loadService({ manual: makeAutoTransport(respondByKind({ 'bing-web': 'OK fine' })) });
    await startSingle(loaded, '没问题 OK', 'm-b1');
    await waitDone(loaded, 'B1');
    assertSeq(loaded.calls, ['bing-web', 'alibaba-web'], 'B1');
    const st = state0(loaded);
    assert.strictEqual(st?.segments[0]?.translated, KEPT, 'B1：译文 ≠ A 的应答');
  });

  await runCheck('C3-B2 原文汉字不足 3 个时不校验（好的 OK → [bing]；译文=OK）', async () => {
    const loaded = loadService({ manual: makeAutoTransport(respondByKind({ 'bing-web': 'OK' })) });
    await startSingle(loaded, '好的 OK', 'm-b2');
    await waitDone(loaded, 'B2');
    assertSeq(loaded.calls, ['bing-web'], 'B2');
    const st = state0(loaded);
    assert.strictEqual(st?.segments[0]?.translated, 'OK', 'B2：译文 ≠ OK（严格）');
  });

  await runCheck('C3-B3 奇数汉字数的半数按「不足」严格判定（5 汉字：2 汉字弃用→[bing,alibaba]；3 汉字保留→[bing]）', async () => {
    // 夹具适配（头注）：02 示例原文「这是中文内容啊」实为 7 汉字、译文「中文内容/是中文内容」
    // 实为 4/5 汉字（与自标 5/2/3 不符），按断言语义取 5 汉字原文 + 补拉丁后缀；半数 2.5：
    // 2×2=4 < 5 弃用，3×2=6 ≥ 5 保留。
    const src = '这是中文啊 test';
    const lost = loadService({ manual: makeAutoTransport(respondByKind({ 'bing-web': '中文' })) });
    await startSingle(lost, src, 'm-b3a');
    await waitDone(lost, 'B3a');
    assertSeq(lost.calls, ['bing-web', 'alibaba-web'], 'B3a（2 汉字应被弃用）');
    assert.strictEqual(state0(lost)?.segments[0]?.translated, KEPT, 'B3a：译文 ≠ A 的应答');
    const kept = loadService({ manual: makeAutoTransport(respondByKind({ 'bing-web': '是中文' })) });
    await startSingle(kept, src, 'm-b3b');
    await waitDone(kept, 'B3b');
    assertSeq(kept.calls, ['bing-web'], 'B3b（3 汉字应保留）');
    assert.strictEqual(state0(kept)?.segments[0]?.translated, '是中文', 'B3b：译文 ≠ 是中文');
  });

  await runCheck('C3-B4 汉字数按出现次数计（哈哈哈哈哈：1 汉字弃用→[bing,alibaba]；3 汉字保留→[bing]）', async () => {
    // 夹具适配（头注）：纯汉字原文补拉丁后缀，相同汉字 ×5 按出现次数计。
    const src = '哈哈哈哈哈 test';
    const lost = loadService({ manual: makeAutoTransport(respondByKind({ 'bing-web': '哈' })) });
    await startSingle(lost, src, 'm-b4a');
    await waitDone(lost, 'B4a');
    assertSeq(lost.calls, ['bing-web', 'alibaba-web'], 'B4a（1 汉字应被弃用）');
    assert.strictEqual(state0(lost)?.segments[0]?.translated, KEPT, 'B4a：译文 ≠ A 的应答');
    const kept = loadService({ manual: makeAutoTransport(respondByKind({ 'bing-web': '哈哈哈' })) });
    await startSingle(kept, src, 'm-b4b');
    await waitDone(kept, 'B4b');
    assertSeq(kept.calls, ['bing-web'], 'B4b（3 汉字应保留）');
    assert.strictEqual(state0(kept)?.segments[0]?.translated, '哈哈哈', 'B4b：译文 ≠ 哈哈哈');
  });

  await runCheck('C3-B5 译文为空串按弃用处理（H3；B 空串 → [bing,alibaba]；译文=A 应答非空）', async () => {
    const loaded = loadService({ manual: makeAutoTransport(respondByKind({ 'bing-web': '' })) });
    await startSingle(loaded, H3, 'm-b5');
    await waitDone(loaded, 'B5');
    assertSeq(loaded.calls, ['bing-web', 'alibaba-web'], 'B5');
    const st = state0(loaded);
    assert.ok(st?.segments[0]?.translated && st.segments[0].translated.length > 0, 'B5：译文为空串');
    assert.strictEqual(st?.segments[0]?.translated, KEPT, 'B5：译文 ≠ A 的应答');
  });

  await runCheck('C3-B6 译文里的假名与标点不计入汉字数（これは中です。1 汉字 → 弃用；[bing,alibaba]）', async () => {
    const loaded = loadService({ manual: makeAutoTransport(respondByKind({ 'bing-web': 'これは中です。' })) });
    // 夹具适配（头注）：纯汉字原文补拉丁后缀（6 汉字，B6 不测原文侧边界）。
    await startSingle(loaded, '这是中文内容 test', 'm-b6');
    await waitDone(loaded, 'B6');
    assertSeq(loaded.calls, ['bing-web', 'alibaba-web'], 'B6');
    assert.strictEqual(state0(loaded)?.segments[0]?.translated, KEPT, 'B6：译文 ≠ A 的应答');
  });

  await runCheck('C3-B7 原文不含汉字的段不校验（F 段 Hola mundo → [bing]；译文=Hola mundo）', async () => {
    const loaded = loadService({ manual: makeAutoTransport(respondByKind({ 'bing-web': 'Hola mundo' })) });
    await startSingle(loaded, 'Hello world, this is a plain paragraph for testing.', 'm-b7');
    await waitDone(loaded, 'B7');
    assertSeq(loaded.calls, ['bing-web'], 'B7');
    assert.strictEqual(state0(loaded)?.segments[0]?.translated, 'Hola mundo', 'B7：译文 ≠ Hola mundo（严格）');
  });

  // ── E 组（异常） ──
  console.log('=== E 组（异常） ===');

  const allLostResponder = respondByKind({ 'bing-web': LOST, 'alibaba-web': LOST, 'volcengine-web': LOST });
  const e1Loaded = loadService({ manual: makeAutoTransport(allLostResponder) });
  let e1Id = '';
  await runCheck('C3-E1 可用引擎的结果全部被弃用时该段落原文（[bing,alibaba,qq]、两引擎零请求、done、无 error、译文=原文）', async () => {
    e1Id = await startSingle(e1Loaded, H3, 'm-e1');
    await waitDone(e1Loaded, 'E1');
    assertSeq(e1Loaded.calls, ['bing-web', 'alibaba-web', 'volcengine-web'], 'E1');
    assertNoTwoEngineCalls(e1Loaded, 'E1');
    const st = state0(e1Loaded);
    assert.equal(st?.status, 'done', 'E1：status ≠ done');
    assert.equal(st?.error, undefined, 'E1：出现 error');
    assert.strictEqual(st?.segments[0]?.translated, H3, 'E1：译文 ≠ 原文（逐字）');
    assert.ok(!e1Loaded.pushes.some((p) => p.channel === IPC_CHANNELS.TRANSLATION_EVENT && p.payload.kind === 'error'), 'E1：推送出现 error 帧');
  });

  await runCheck('C3-E2 全部弃用时记录含全部尝试引擎的告警（warn 文本同时含三引擎名）', async () => {
    const loaded = loadService({ manual: makeAutoTransport(allLostResponder) });
    await startSingle(loaded, H3, 'm-e2');
    await waitDone(loaded, 'E2');
    assert.ok(loaded.warns.length >= 1, `E2：logger.warn 零调用（${loaded.warns.length}）`);
    const hit = loaded.warns.find((w) => w.includes('bing-web') && w.includes('alibaba-web') && w.includes('volcengine-web'));
    assert.ok(hit !== undefined, `E2：无同时含三引擎名的 warn（实际 ${JSON.stringify(loaded.warns)}）`);
  });

  await runCheck('C3-E3 被弃用的引擎下次仍可首位尝试（弃用不进冷却：新 target 序列恰 [bing-web]）', async () => {
    const loaded = loadService({ manual: makeAutoTransport(respondByKind({ 'bing-web': LOST })) });
    await startSingle(loaded, H3, 'm-e3a');
    await waitDone(loaded, 'E3');
    assertSeq(loaded.calls, ['bing-web', 'alibaba-web'], 'E3 前置（B 弃用、A 接管）');
    // 替身全返回保中文译文（【译】+ 源文本：汉字数只增不减）后再 START 一条新 H3。
    const okAuto = makeAutoTransport();
    loaded.mod.__setTranslationTransportForTest(okAuto.transport);
    const h3b = '另一条独立的问题需要再确认一遍，please verify it again before release';
    const r = await loaded.mod.startTranslation(SID, { kind: 'message', messageId: 'm-e3b' }, h3b);
    assert.ok(r.ok, 'E3：第二条 START 被拒');
    await waitFor(() => messageState(loaded, 'm-e3b')?.status === 'done', 4000, 'E3：第二条未完成');
    assertSeq(okAuto.calls, ['bing-web'], 'E3');
  });

  await runCheck('C3-E4 硬失败与弃用并存时维持失败态（error 以「第 1 段翻译失败」开头；该段无译文；两引擎零请求；可重试）', async () => {
    const loaded = loadService({
      manual: makeAutoTransport(respondByKind({ 'bing-web': LOST, 'alibaba-web': { ok: false, error: 'HTTP 500' }, 'volcengine-web': LOST })),
    });
    const id = await startSingle(loaded, H3, 'm-e4');
    await waitError(loaded, 'E4');
    assertSeq(loaded.calls, ['bing-web', 'alibaba-web', 'volcengine-web'], 'E4');
    assertNoTwoEngineCalls(loaded, 'E4');
    const st = state0(loaded);
    assert.equal(st?.status, 'error', 'E4：status ≠ error');
    assert.ok(st?.error !== undefined && st.error.startsWith('第 1 段翻译失败'), `E4：error 文案不符（${st?.error}）`);
    assert.equal(st?.segments.length, 0, `E4：该段不应有译文（${st?.segments.length}）`);
    assert.equal(loaded.mod.retryTranslation(id), true, 'E4：retryTranslation 返回 false');
  });

  await runCheck('C3-E5 限流失败与弃用并存时维持失败态（B 429 → [bing,alibaba,qq]；error；两引擎零请求）', async () => {
    const loaded = loadService({
      manual: makeAutoTransport(
        respondByKind({ 'bing-web': { ok: false, error: 'HTTP 429 too many requests' }, 'alibaba-web': LOST, 'volcengine-web': LOST }),
      ),
    });
    await startSingle(loaded, H3, 'm-e5');
    await waitError(loaded, 'E5');
    assertSeq(loaded.calls, ['bing-web', 'alibaba-web', 'volcengine-web'], 'E5');
    assertNoTwoEngineCalls(loaded, 'E5');
    const st = state0(loaded);
    assert.equal(st?.status, 'error', 'E5：status ≠ error');
    assert.ok(st?.error !== undefined && st.error.includes('429'), `E5：error 未含 429（${st?.error}）`);
  });

  await runCheck('C3-E6 部分段落原文时其余段正常完成（段 1 全弃用落原文；段 2 B 保中文；done、2 段）', async () => {
    const seg1 = '第一段：这个问题我们已经讨论过了，please check the first configuration item';
    const seg2 = '第二段：这里的配置说明也要完整保留，with some english words here';
    const kept2 = '这里的配置说明也要完整保留，请核对第一项';
    const loaded = loadService({
      manual: makeAutoTransport((kind, segment) => {
        if (segment === seg1) return kind === 'sogou-web' || kind === 'youdao-web' ? KEPT : LOST;
        if (segment === seg2) return kept2;
        return KEPT;
      }),
    });
    const r = await loaded.mod.startTranslation(SID, { kind: 'message', messageId: 'm-e6' }, `${seg1}\n\n${seg2}`);
    assert.ok(r.ok, 'E6：START 被拒');
    await waitDone(loaded, 'E6');
    const st = state0(loaded);
    assert.equal(st?.status, 'done', 'E6：status ≠ done');
    assert.equal(st?.totalSegments, 2, `E6：totalSegments ≠ 2（${st?.totalSegments}）`);
    assert.equal(st?.segments.length, 2, `E6：segments.length ≠ 2（${st?.segments.length}）`);
    assert.strictEqual(st?.segments.find((x) => x.index === 0)?.translated, seg1, 'E6：段 1 译文 ≠ 原文（逐字）');
    assert.strictEqual(st?.segments.find((x) => x.index === 1)?.translated, kept2, 'E6：段 2 译文 ≠ B 的应答');
    assertNoTwoEngineCalls(loaded, 'E6');
  });

  await runCheck('C3-E7 重新翻译不重发已回落原文的段（重试新增恰 1 请求=[bing] 段 2；段 1 译文仍=原文；done）', async () => {
    const seg1 = '第一段：这个问题我们已经讨论过了，please check the first configuration item';
    const seg2 = '第二段：这里的配置说明也要完整保留，with some english words here';
    const loaded = loadService({
      manual: makeAutoTransport((kind, segment) => {
        if (segment === seg1) return kind === 'sogou-web' || kind === 'youdao-web' ? KEPT : LOST;
        if (segment === seg2) {
          if (kind === 'alibaba-web') return { ok: false, error: 'HTTP 500' };
          return kind === 'sogou-web' || kind === 'youdao-web' ? KEPT : LOST;
        }
        return KEPT;
      }),
    });
    const id = await startSingle(loaded, `${seg1}\n\n${seg2}`, 'm-e7');
    await waitError(loaded, 'E7');
    // 替身改为保中文（【译】+ 源文本）后重试。
    const okAuto = makeAutoTransport();
    loaded.mod.__setTranslationTransportForTest(okAuto.transport);
    assert.equal(loaded.mod.retryTranslation(id), true, 'E7：retryTranslation 返回 false');
    await waitDone(loaded, 'E7');
    assert.equal(okAuto.calls.length, 1, `E7：新增请求数 ≠ 1（${okAuto.calls.length}）`);
    assert.equal(okAuto.calls[0]?.engineKind, 'bing-web', 'E7：新增请求引擎 ≠ bing-web');
    assert.strictEqual(okAuto.calls[0]?.segment, seg2, 'E7：重试请求段 ≠ 段 2');
    const st = state0(loaded);
    assert.equal(st?.status, 'done', 'E7：status ≠ done');
    assert.strictEqual(st?.segments.find((x) => x.index === 0)?.translated, seg1, 'E7：段 1 译文 ≠ 原文（逐字）');
  });

  // ── S 组（并发与状态） ──
  console.log('=== S 组（并发与状态） ===');

  await runCheck('C3-S1 弃用回落的原文段写入段缓存（接 E1：STOP 后同 target 再 START 零新请求直达 done；缓存值=原文）', async () => {
    assert.ok(e1Id, 'S1：前置 E1 未取得 translationId');
    assert.equal(e1Loaded.mod.stopTranslation(e1Id), true, 'S1：STOP 返回 false');
    const second = await e1Loaded.mod.startTranslation(SID, { kind: 'message', messageId: 'm-e1' }, H3);
    assert.ok(second.ok, 'S1：再 START 被拒');
    await waitFor(() => firstStatus(e1Loaded) === 'done', 4000, 'S1：第二次未直达 done');
    await sleep(150);
    assert.equal(e1Loaded.calls.length, 3, `S1：累计请求数 ≠ 3（${e1Loaded.calls.length}）`);
    const st = state0(e1Loaded);
    assert.equal(st?.status, 'done', 'S1：status ≠ done');
    assert.strictEqual(st?.segments[0]?.translated, H3, 'S1：译文 ≠ 原文（逐字）');
    const bucket = e1Loaded.hooks.segmentCache?.get(SID);
    assert.ok(bucket, 'S1：无段缓存桶');
    assert.strictEqual(bucket?.get(translationCore.hashSegment(H3)), H3, 'S1：段缓存值 ≠ 原文（逐字）');
  });

  await runCheck('C3-S2 多段并发下弃用判定段间互不串扰（段 1/3 B 弃用→A；段 2 B 保中文；每（段,引擎）至多一次）', async () => {
    const s1 = '段甲：这个问题我们已经讨论过了，please check the first configuration item';
    const s2 = '段乙：这里的配置说明也要完整保留，with some english words here';
    const s3 = '段丙：最后一部分内容也要保全住，and the final english words for tail';
    const keptA = '这个问题我们已经讨论过了，请核对第一项';
    const keptB = '这里的配置说明也要完整保留，无需改动';
    const keptC = '最后一部分内容也要保全住，请放心使用';
    const loaded = loadService({
      manual: makeAutoTransport((kind, segment) => {
        if (segment === s1) return kind === 'bing-web' ? LOST : keptA;
        if (segment === s2) return keptB;
        if (segment === s3) return kind === 'bing-web' ? LOST : keptC;
        return KEPT;
      }),
    });
    const r = await loaded.mod.startTranslation(SID, { kind: 'message', messageId: 'm-s2' }, `${s1}\n\n${s2}\n\n${s3}`);
    assert.ok(r.ok, 'S2：START 被拒');
    await waitDone(loaded, 'S2');
    assertSeq(
      loaded.calls.filter((c) => c.segment === s1),
      ['bing-web', 'alibaba-web'],
      'S2 段甲',
    );
    assertSeq(
      loaded.calls.filter((c) => c.segment === s2),
      ['bing-web'],
      'S2 段乙',
    );
    assertSeq(
      loaded.calls.filter((c) => c.segment === s3),
      ['bing-web', 'alibaba-web'],
      'S2 段丙',
    );
    const pairs = new Set<string>();
    for (const c of loaded.calls) {
      const key = `${c.segment}|${c.engineKind}`;
      assert.ok(!pairs.has(key), `S2：重复请求（${c.engineKind} 对同段二次请求）`);
      pairs.add(key);
    }
    const st = state0(loaded);
    assert.strictEqual(st?.segments.find((x) => x.index === 0)?.translated, keptA, 'S2：段甲译文 ≠ A 应答');
    assert.strictEqual(st?.segments.find((x) => x.index === 1)?.translated, keptB, 'S2：段乙译文 ≠ B 应答');
    assert.strictEqual(st?.segments.find((x) => x.index === 2)?.translated, keptC, 'S2：段丙译文 ≠ A 应答');
  });

  await runCheck('C3-S3 并发双 START 在弃用场景下请求不放大（同 translationId；总请求恰 2=[bing,alibaba]；译文=A 应答）', async () => {
    const loaded = loadService({ manual: makeAutoTransport(respondByKind({ 'bing-web': LOST })) });
    const [r1, r2] = await Promise.all([
      loaded.mod.startTranslation(SID, { kind: 'message', messageId: 'm-s3' }, H3),
      loaded.mod.startTranslation(SID, { kind: 'message', messageId: 'm-s3' }, H3),
    ]);
    assert.ok(r1.ok && r2.ok, 'S3：START 被拒');
    assert.equal(r1.ok ? r1.translationId : '', r2.ok ? r2.translationId : '', 'S3：并发 START 产生两个 entry（幂等失效）');
    await waitDone(loaded, 'S3');
    assert.equal(loaded.calls.length, 2, `S3：总请求数 ≠ 2（${loaded.calls.length}）`);
    assert.equal(loaded.calls.filter((c) => c.engineKind === 'bing-web').length, 1, 'S3：B 请求数 ≠ 1');
    assert.equal(loaded.calls.filter((c) => c.engineKind === 'alibaba-web').length, 1, 'S3：A 请求数 ≠ 1');
    assert.strictEqual(state0(loaded)?.segments[0]?.translated, KEPT, 'S3：译文 ≠ A 的应答');
  });

  await runCheck('C3-S4 流式已定稿段全部弃用时同样落原文（H3 译文=原文；不进 error；delta 帧照发；两引擎零请求）', async () => {
    const h3s = '流式定稿段的问题需要保全，please keep the chinese text intact';
    const fs = 'Hello world, this is a plain paragraph for testing.';
    const loaded = loadService({ manual: makeAutoTransport(allLostResponder) });
    const r = await loaded.mod.startTranslation(SID, { kind: 'stream' }, `${h3s}\n\n${fs}`);
    assert.ok(r.ok, 'S4：START 被拒');
    await waitFor(
      () => loaded.pushes.some((p) => p.channel === IPC_CHANNELS.TRANSLATION_EVENT && p.payload.kind === 'delta' && p.payload.text === h3s),
      4000,
      'S4：H3 段 delta 帧未发出',
    );
    await sleep(150);
    const st = state0(loaded);
    assert.equal(st?.status, 'translating', `S4：流式末段未定稿应保持 translating（实际 ${st?.status}）`);
    assert.equal(st?.error, undefined, 'S4：entry 进 error');
    assert.strictEqual(st?.segments[0]?.translated, h3s, 'S4：H3 段译文 ≠ 原文（逐字）');
    assertSeq(loaded.calls, ['bing-web', 'alibaba-web', 'volcengine-web'], 'S4');
    assertNoTwoEngineCalls(loaded, 'S4');
    assert.ok(!loaded.pushes.some((p) => p.channel === IPC_CHANNELS.TRANSLATION_EVENT && p.payload.kind === 'error'), 'S4：推送出现 error 帧');
  });

  await runCheck('C3-S5 探测路径不应用中文保全校验（替身回不含汉字短文本；probeEngines 五行全 ok）', async () => {
    const loaded = loadService({ manual: makeAutoTransport(() => 'probe ok short text') });
    const r = await loaded.mod.probeEngines(false);
    assert.ok(r.ok, 'S5：probeEngines 返回 ok=false');
    assert.equal(r.engines.length, 5, `S5：探测行数 ≠ 5（${r.engines.length}）`);
    const bad = r.engines.filter((e) => e.ok !== true);
    assert.equal(bad.length, 0, `S5：探测行被误判失败（${bad.map((e) => `${e.kind}:${e.error ?? ''}`).join(';')}）`);
  });

  console.log(`\nC3 卷结果：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

void main();
