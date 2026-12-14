// scripts/tdd-translate-zh-skip-verify.ts
// C1「已是中文的段落不送翻」行为契约卷（2026-11-23 聊天页原型落地 + 翻译一律译成中文批次；
// 规格 = docs/plans/2026-11-23-chat-ui-parity-translation-zh/00-行为契约.md C1-1~C1-7、
// 02-测试用例清单.md C1 节 32 条（C1-N10 走 CDP 链不在本卷））。
//
// 用例映射（check 计数，失败 exit 1）：
//   C1-N1 纯中文段零请求            C1-N2 译文逐字=原文（全角标点/U+3000 保全）
//   C1-N3 零送翻段即时计入进度      C1-N4 中文夹数字标点零请求
//   C1-N5 纯数字符号零请求          C1-N6 汉字夹英文字母送翻
//   C1-N7 含假名日文送翻            C1-N8 不含汉字外语逐个送翻（表驱动 7 输入各全新装载）
//   C1-N9 三段消息仅需翻段产生请求  C1-B1 单个拉丁字母即送翻
//   C1-B2 整段行内代码零请求        C1-B3 行内代码字母不触发
//   C1-B4 链接地址字母不触发        C1-B5 裸网址（含查询串）不触发
//   C1-B6 邮箱不触发                C1-B7 HTML 标签连同属性不触发
//   C1-B8 HTML 实体不触发           C1-B9 Markdown 标记符号不触发
//   C1-B10 全角拉丁字母触发         C1-B11 全角数字与符号不触发
//   C1-B12 表情与不可见字符不触发   C1-B13 只含汉字的日文按无需翻译（已知限制钉）
//   C1-B14 尾部短行并入后按并入结果判定（两输入） C1-B15 超长硬切后各片独立判定
//   C1-E1 全引擎不可用纯中文仍完成  C1-E2 需翻段失败时中文段译文保留
//   C1-E3 重试只重发失败的需求翻译段 C1-S1 重开同文本中文段零请求
//   C1-S2 流式迁移中文段零请求      C1-S3 并发双 START 中文段零请求
//   C1-S4 代码块段维持零送翻（C1-6 钉） C1-X1 全组未启用纯中文仍被拒（C1-7 钉）
//
// 断言口径（出卷 §C1 约定）：「送翻」= 传输替身收到 segment 严格等于该段文本的请求；
// 「不送翻」= 该段零请求。断言全部落在服务边界（替身请求数与 segment 字面 +
// getTranslationStates 段译文与进度），不依赖判定函数名字或位置（钉「判定挂在切段之后」）。
// 替身默认应答 【译】+ 源文本；多段夹具里的英文段一律 ≥ 40 字符（尾部碎段并入规则的既有约定）。
//
// 驱动手法（照 scripts/tdd-message-translate-verify.ts 的 loadService）：translation-service 与
// translation-engines 依赖 electron 连接面 → TS→CJS 转译整模块入 vm，require 垫片把
// config-manager/logger/push-bus/electron 替为手写 stub（push-bus 捕获推送帧）、
// node:crypto/http/https/tls 与 shared/translation-core 走真实模块；__setTranslationEnginesTransportForTest
// 传输替身短路真实 HTTP（禁真网）；模块私有三表经源尾注入 __p5hooks 观测段缓存。
// 每例独立装载一份全新模块（模块级三表隔离）。跨 realm 数组不用 deepStrictEqual（join 字面/逐项比较）。
//
// RED 留证：对未实现 C1 的当前代码首跑——零送翻缺失，纯中文/数字符号/行内代码等段照旧送翻，
// N1/N2/N3/N4/N5/N9/B2..B9/B11..B15/E1..E3/S1..S4 红（按用例设计红），exit ≠ 0。
// 运行：npx tsx scripts/tdd-translate-zh-skip-verify.ts（登记 scripts/selftest-static-list.txt 尾部）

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

// ── 传输替身（R3 seam 同款契约 {engineKind, segment, signal} → {ok,text}|{ok,error}） ──

type AttemptResult = { ok: true; text: string } | { ok: false; error: string };

interface EngineCall {
  engineKind: string;
  segment: string;
  signal: AbortSignal;
  respond(text: string): void;
  fail(error: string): void;
}

type Transport = (req: { engineKind: string; segment: string; signal: AbortSignal }) => Promise<AttemptResult>;

interface TransportCtl {
  calls: EngineCall[];
  transport: Transport;
}

/** 手动 transport：每次调用即挂起（deferred），覆盖挂起观测形态（C1-N3）。 */
function makeManualTransport(): TransportCtl {
  const calls: EngineCall[] = [];
  const transport: Transport = (req) =>
    new Promise<AttemptResult>((resolve) => {
      calls.push({
        engineKind: req.engineKind,
        segment: req.segment,
        signal: req.signal,
        respond: (text) => resolve({ ok: true, text }),
        fail: (error) => resolve({ ok: false, error }),
      });
    });
  return { calls, transport };
}

/** 自动 transport：默认应答 【译】+ 源文本；responder 可覆写（失败形态/挂起）。 */
function makeAutoTransport(
  responder?: (kind: string, segment: string) => string | { ok: false; error: string } | undefined,
): TransportCtl {
  const calls: EngineCall[] = [];
  const transport: Transport = (req) =>
    new Promise<AttemptResult>((resolve) => {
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
      else if (scripted) call.fail(scripted.error);
      // undefined → 保持挂起
    });
  return { calls, transport };
}

// ── vm 整模块装载（engines + service 各自全新实例，模块级状态隔离） ──

interface ConfigStub {
  apiKey: string;
  apiBaseUrl: string;
  translation?: unknown;
}

interface EnginesExports {
  createWebMtEngineGroup: unknown;
  __setTranslationEnginesTransportForTest(t: Transport | null): void;
}

interface ServiceExports {
  startTranslation(sessionId: string, target: TranslationTarget, sourceText: string): Promise<TranslationStartResult>;
  stopTranslation(translationId: string): boolean;
  retryTranslation(translationId: string): boolean;
  getTranslationStates(sessionId: string): TranslationStateView[];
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
  pushes: Array<{ channel: string; payload: { kind: string; translationId: string; sessionId: string; segmentIndex?: number; text?: string; translatedSegments?: number; totalSegments?: number; error?: string } }>;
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

/** 装载一份全新 translation-engines + translation-service（stub 依赖 + 真实 shared + 传输替身）。 */
function loadService(opts: { config?: Partial<ConfigStub>; manual?: TransportCtl } = {}): LoadedService {
  const config: ConfigStub = { apiKey: '', apiBaseUrl: '', ...opts.config };
  const fakeProcess = { env: {} as Record<string, string | undefined> };
  const fakeElectron = {
    session: { defaultSession: { resolveProxy: async () => 'DIRECT' } },
  };
  const pushes: LoadedService['pushes'] = [];
  const configStub = { getConfig: () => config, saveConfig: () => config };
  const loggerStub = { logger: { warn: () => {}, error: () => {}, info: () => {}, debug: () => {} } };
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
        throw new Error(`C1 卷 engines require 垫片未映射的模块：${spec}`);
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
        throw new Error(`C1 卷 service require 垫片未映射的模块：${spec}（隔离哨兵：出现未映射 import 即装载失败）`);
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
  return { mod, hooks, calls: ctl.calls, pushes };
}

async function waitFor(fn: () => boolean, timeoutMs = 4000, label = ''): Promise<void> {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > timeoutMs) throw new Error(`waitFor 超时(${timeoutMs}ms): ${label}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const SID = 'sess-c1';

function firstStatus(loaded: LoadedService, sessionId: string): string | undefined {
  return loaded.mod.getTranslationStates(sessionId)[0]?.status;
}

/** 零送翻单段速断：START → done → 零请求 → 译文逐字等于原文。 */
async function assertNoTranslateSingle(loaded: LoadedService, src: string, label: string): Promise<void> {
  const r = await loaded.mod.startTranslation(SID, { kind: 'message', messageId: 'm' }, src);
  assert.ok(r.ok, `${label}：START 被拒`);
  await waitFor(() => firstStatus(loaded, SID) === 'done', 4000, `${label}：未完成`);
  assert.equal(loaded.calls.length, 0, `${label}：请求数 ≠ 0（${loaded.calls.length}）`);
  const st = loaded.mod.getTranslationStates(SID)[0];
  assert.ok(st, `${label}：无翻译态`);
  assert.equal(st?.status, 'done', `${label}：status ≠ done`);
  assert.equal(st?.error, undefined, `${label}：出现 error`);
  assert.equal(st?.totalSegments, 1, `${label}：totalSegments ≠ 1`);
  assert.equal(st?.segments.length, 1, `${label}：segments.length ≠ 1`);
  assert.strictEqual(st?.segments[0]?.translated, src, `${label}：译文 ≠ 原文（逐字）`);
}

/** 送翻单段速断：START → done → 恰 1 请求且 segment 严格等于源文本。 */
async function assertTranslatesSingle(loaded: LoadedService, src: string, label: string): Promise<void> {
  const r = await loaded.mod.startTranslation(SID, { kind: 'message', messageId: 'm' }, src);
  assert.ok(r.ok, `${label}：START 被拒`);
  await waitFor(() => loaded.calls.length >= 1, 4000, `${label}：未发请求`);
  loaded.calls[0]?.respond(`【译】${loaded.calls[0]?.segment}`);
  await waitFor(() => firstStatus(loaded, SID) === 'done', 4000, `${label}：未完成`);
  assert.equal(loaded.calls.length, 1, `${label}：请求数 ≠ 1（${loaded.calls.length}）`);
  assert.strictEqual(loaded.calls[0]?.segment, src, `${label}：segment ≠ 源文本（严格）`);
}

async function main(): Promise<void> {
  console.log('=== C1 已是中文的段落不送翻（服务边界行为卷） ===');

  // ── C1-N 正常向 ──
  console.log('=== N 组（正常） ===');

  await runCheck('C1-N1 纯中文段不向引擎发请求（status done、无 error、零请求）', async () => {
    await assertNoTranslateSingle(loadService(), '这是一段纯中文的回复内容，没有任何外文。', 'N1');
  });

  await runCheck('C1-N2 无需翻译段的译文逐字等于原文（U+3000/全角标点/带圈数字/￥ 保全）', async () => {
    await assertNoTranslateSingle(loadService(), '中文\u3000含全角空格、，。！？：「」《》——…… ①② ￥', 'N2');
  });

  await runCheck('C1-N3 无需翻译段即时计入进度（started 帧即 1/2；delta 先于引擎应答到达；放行后 done 2/2）', async () => {
    const manual = makeManualTransport();
    const loaded = loadService({ manual });
    const zh = '这是中文段，零送翻即时完成。';
    const en = 'b'.repeat(60);
    const r = await loaded.mod.startTranslation(SID, { kind: 'message', messageId: 'm3' }, `${zh}\n\n${en}`);
    assert.ok(r.ok);
    // START 后不等引擎：首个 started 帧 translatedSegments === 1（中文段已计入）、totalSegments === 2
    const started = loaded.pushes.find((p) => p.channel === IPC_CHANNELS.TRANSLATION_EVENT && p.payload.kind === 'started');
    assert.ok(started, '无 started 帧');
    assert.equal(started?.payload.translatedSegments, 1, `started 帧 translatedSegments ≠ 1（${started?.payload.translatedSegments}）`);
    assert.equal(started?.payload.totalSegments, 2, 'started 帧 totalSegments ≠ 2');
    // 随后到达一帧 delta（segmentIndex === 0、text 逐字等于中文段），此时替身仍零应答（英文段在飞挂起）
    await waitFor(() => loaded.pushes.some((p) => p.channel === IPC_CHANNELS.TRANSLATION_EVENT && p.payload.kind === 'delta'), 4000, '零送翻段 delta 帧未到达');
    const delta = loaded.pushes.find((p) => p.channel === IPC_CHANNELS.TRANSLATION_EVENT && p.payload.kind === 'delta');
    assert.equal(delta?.payload.segmentIndex, 0, 'delta 帧 segmentIndex ≠ 0');
    assert.strictEqual(delta?.payload.text, zh, 'delta 帧 text ≠ 中文段原文（逐字）');
    assert.equal(firstStatus(loaded, SID), 'translating', '替身未应答时不应已终态');
    assert.equal(loaded.calls.length, 1, '替身应只收到英文段 1 个在飞请求');
    assert.strictEqual(loaded.calls[0]?.segment, en, '在飞请求不是英文段');
    // 放行英文段 → done 帧 translatedSegments === 2
    loaded.calls[0]?.respond(`【译】${en}`);
    await waitFor(() => firstStatus(loaded, SID) === 'done', 4000, '英文段放行后未完成');
    const doneFrame = loaded.pushes.find((p) => p.channel === IPC_CHANNELS.TRANSLATION_EVENT && p.payload.kind === 'done');
    assert.ok(doneFrame, '无 done 帧');
    assert.equal(doneFrame?.payload.translatedSegments, 2, `done 帧 translatedSegments ≠ 2（${doneFrame?.payload.translatedSegments}）`);
  });

  await runCheck('C1-N4 中文夹数字标点的段不送翻（译文逐字等于原文）', async () => {
    await assertNoTranslateSingle(loadService(), '今天是 2026 年 11 月 23 日，气温 18℃，湿度 60%。', 'N4');
  });

  await runCheck('C1-N5 纯数字符号的段不送翻（译文逐字等于原文）', async () => {
    await assertNoTranslateSingle(loadService(), '1. 准备\u30002. 执行\u30003. 验证 —— ①②③ ★★ ☆', 'N5');
  });

  await runCheck('C1-N6 汉字夹英文字母的段送翻（恰 1 请求、segment 严格等于源文本）', async () => {
    await assertTranslatesSingle(loadService(), '我们使用 TypeScript 编写这个模块。', 'N6');
  });

  await runCheck('C1-N7 含假名的日文段送翻（恰 1 请求）', async () => {
    await assertTranslatesSingle(loadService(), 'これは日本語のテキストです。', 'N7');
  });

  await runCheck('C1-N8 不含汉字的外语段逐个送翻（表驱动：法/谚文/西里尔/阿拉伯/希腊/泰/带变音拉丁，各全新装载、各恰 1 请求且 segment 逐字等于输入）', async () => {
    const inputs = [
      'Bonjour, comment allez-vous ?',
      '안녕하세요',
      'Привет, мир',
      'مرحبا بالعالم',
      'Γειά σου',
      'สวัสดี',
      'café naïve résumé',
    ];
    for (const input of inputs) {
      const loaded = loadService();
      const r = await loaded.mod.startTranslation(SID, { kind: 'message', messageId: 'm8' }, input);
      assert.ok(r.ok, `N8：START 被拒（${input}）`);
      await waitFor(() => loaded.calls.length >= 1, 4000, `N8：未发请求（${input}）`);
      loaded.calls[0]?.respond(`【译】${loaded.calls[0]?.segment}`);
      await waitFor(() => firstStatus(loaded, SID) === 'done', 4000, `N8：未完成（${input}）`);
      assert.equal(loaded.calls.length, 1, `N8：请求数 ≠ 1（${input}：${loaded.calls.length}）`);
      assert.strictEqual(loaded.calls[0]?.segment, input, `N8：segment ≠ 输入（${input}）`);
    }
  });

  await runCheck('C1-N9 多段消息里只有需翻的段产生请求（中 A/英 B ≥40/中 C ≥40：恰 1 请求 = B；A、C 译文逐字 = 原文）', async () => {
    const loaded = loadService();
    const a = '甲'.repeat(50);
    const b = 'b'.repeat(60);
    const c = '丙'.repeat(45);
    const r = await loaded.mod.startTranslation(SID, { kind: 'message', messageId: 'm9' }, `${a}\n\n${b}\n\n${c}`);
    assert.ok(r.ok);
    await waitFor(() => loaded.calls.length >= 1, 4000, 'N9：B 段未发请求');
    loaded.calls[0]?.respond(`【译】${b}`);
    await waitFor(() => firstStatus(loaded, SID) === 'done', 4000, 'N9：未完成');
    assert.equal(loaded.calls.length, 1, `N9：请求数 ≠ 1（${loaded.calls.length}）`);
    assert.strictEqual(loaded.calls[0]?.segment, b, 'N9：请求段 ≠ B');
    const st = loaded.mod.getTranslationStates(SID)[0];
    assert.equal(st?.status, 'done', 'N9：status ≠ done');
    assert.equal(st?.totalSegments, 3, `N9：totalSegments ≠ 3（${st?.totalSegments}）`);
    assert.equal(st?.segments.length, 3, `N9：segments.length ≠ 3（${st?.segments.length}）`);
    assert.strictEqual(st?.segments.find((x) => x.index === 0)?.translated, a, 'N9：A 段译文 ≠ 原文');
    assert.strictEqual(st?.segments.find((x) => x.index === 1)?.translated, `【译】${b}`, 'N9：B 段译文 ≠ 替身应答');
    assert.strictEqual(st?.segments.find((x) => x.index === 2)?.translated, c, 'N9：C 段译文 ≠ 原文');
  });

  // ── C1-B 边界向 ──
  console.log('=== B 组（边界） ===');

  await runCheck('C1-B1 单个拉丁字母即触发送翻（恰 1 请求）', async () => {
    await assertTranslatesSingle(loadService(), 'A 方案可行', 'B1');
  });

  await runCheck('C1-B2 去除后为空的段不送翻（整段只有行内代码；译文逐字 = 原文含反引号）', async () => {
    await assertNoTranslateSingle(loadService(), '`npm install`', 'B2');
  });

  await runCheck('C1-B3 行内代码里的字母不触发送翻', async () => {
    await assertNoTranslateSingle(loadService(), '运行 `npm run dev` 即可启动', 'B3');
  });

  await runCheck('C1-B4 Markdown 链接地址里的字母不触发送翻', async () => {
    await assertNoTranslateSingle(loadService(), '[查看文档](https://example.com/a?b=c)', 'B4');
  });

  await runCheck('C1-B5 裸网址里的字母不触发送翻（含查询串）', async () => {
    await assertNoTranslateSingle(loadService(), '详见 https://example.com/path?q=1 的说明', 'B5');
  });

  await runCheck('C1-B6 邮箱里的字母不触发送翻', async () => {
    await assertNoTranslateSingle(loadService(), '请联系 a.b@example.com 获取权限', 'B6');
  });

  await runCheck('C1-B7 HTML 标签连同属性里的字母不触发送翻', async () => {
    await assertNoTranslateSingle(loadService(), '<img src="a.png" alt="pic">图片说明', 'B7');
  });

  await runCheck('C1-B8 HTML 实体不触发送翻', async () => {
    await assertNoTranslateSingle(loadService(), '&lt;标签&gt; 说明', 'B8');
  });

  await runCheck('C1-B9 Markdown 标记符号不触发送翻（## / - [ ] / ** ~~）', async () => {
    const loaded = loadService();
    const r = await loaded.mod.startTranslation(SID, { kind: 'message', messageId: 'm-b9' }, '## 标题\n- [ ] 待办事项\n**加粗** ~~删除线~~');
    assert.ok(r.ok);
    await waitFor(() => firstStatus(loaded, SID) === 'done', 4000, 'B9：未完成');
    assert.equal(loaded.calls.length, 0, `B9：请求数 ≠ 0（${loaded.calls.length}）`);
  });

  await runCheck('C1-B10 全角拉丁字母触发送翻（恰 1 请求）', async () => {
    await assertTranslatesSingle(loadService(), 'Ｈｅｌｌｏ 世界', 'B10');
  });

  await runCheck('C1-B11 全角数字与符号不触发送翻（２０２６/③④⑤/￥１，０００）', async () => {
    await assertNoTranslateSingle(loadService(), '２０２６年１１月\u3000③④⑤\u3000￥１，０００', 'B11');
  });

  await runCheck('C1-B12 表情与不可见字符不触发送翻（😀 + VS16 + ZWJ + ZWSP）', async () => {
    await assertNoTranslateSingle(loadService(), '好的😀\uFE0F\u200D\u200B', 'B12');
  });

  await runCheck('C1-B13 只含汉字的日文按无需翻译处理（東京都；契约 §6 已知限制钉）', async () => {
    await assertNoTranslateSingle(loadService(), '東京都', 'B13');
  });

  await runCheck('C1-B14 尾部短行并入前段后按并入结果判定（两输入各恰 1 请求、segment = 并入后整段）', async () => {
    const inputs = ['Hello world\n\n你好', '你好\n\nHello'];
    for (const input of inputs) {
      const loaded = loadService();
      const r = await loaded.mod.startTranslation(SID, { kind: 'message', messageId: 'm-b14' }, input);
      assert.ok(r.ok, `B14：START 被拒（${JSON.stringify(input)}）`);
      await waitFor(() => loaded.calls.length >= 1, 4000, `B14：未发请求（${JSON.stringify(input)}）`);
      loaded.calls[0]?.respond(`【译】${loaded.calls[0]?.segment}`);
      await waitFor(() => firstStatus(loaded, SID) === 'done', 4000, `B14：未完成（${JSON.stringify(input)}）`);
      assert.equal(loaded.calls.length, 1, `B14：请求数 ≠ 1（${loaded.calls.length}）`);
      assert.strictEqual(loaded.calls[0]?.segment, input, `B14：segment ≠ 并入后整段（${JSON.stringify(loaded.calls[0]?.segment)}）`);
    }
  });

  await runCheck('C1-B15 超长段硬切后各片独立判定（1200 中文片零送翻 + 100 英文片恰 1 请求；totalSegments === 2）', async () => {
    const loaded = loadService();
    const src = '中'.repeat(1200) + 'a'.repeat(100);
    const r = await loaded.mod.startTranslation(SID, { kind: 'message', messageId: 'm-b15' }, src);
    assert.ok(r.ok);
    await waitFor(() => loaded.calls.length >= 1, 4000, 'B15：英文片未发请求');
    loaded.calls[0]?.respond(`【译】${loaded.calls[0]?.segment}`);
    await waitFor(() => firstStatus(loaded, SID) === 'done', 4000, 'B15：未完成');
    assert.equal(loaded.calls.length, 1, `B15：请求数 ≠ 1（${loaded.calls.length}）`);
    assert.strictEqual(loaded.calls[0]?.segment, 'a'.repeat(100), 'B15：请求段 ≠ 100 字符英文片');
    const st = loaded.mod.getTranslationStates(SID)[0];
    assert.equal(st?.totalSegments, 2, `B15：totalSegments ≠ 2（${st?.totalSegments}）`);
  });

  // ── C1-E 异常向 ──
  console.log('=== E 组（异常） ===');

  await runCheck('C1-E1 全部引擎不可用时纯中文消息仍到达完成态（零请求、done、无 error、推送无 error 帧）', async () => {
    const failAll = makeAutoTransport(() => ({ ok: false, error: '引擎不可达' }));
    const loaded = loadService({ manual: failAll });
    const r = await loaded.mod.startTranslation(SID, { kind: 'message', messageId: 'm-e1' }, '这是纯中文内容，全部引擎不可用也应完成。');
    assert.ok(r.ok);
    await waitFor(() => firstStatus(loaded, SID) === 'done', 4000, 'E1：未完成');
    assert.equal(loaded.calls.length, 0, `E1：请求数 ≠ 0（${loaded.calls.length}）`);
    const st = loaded.mod.getTranslationStates(SID)[0];
    assert.equal(st?.status, 'done', 'E1：status ≠ done');
    assert.equal(st?.error, undefined, 'E1：出现 error');
    assert.ok(!loaded.pushes.some((p) => p.payload.kind === 'error'), 'E1：推送出现 error 帧');
  });

  const e2Loaded = loadService({ manual: makeAutoTransport(() => ({ ok: false, error: '引擎不可达' })) });
  const e2Zh = '中文段在需翻段失败时译文保留。';
  const e2En = 'b'.repeat(60);
  let e2Id = '';
  await runCheck('C1-E2 需翻段失败时同消息内中文段译文保留（error 以「第 2 段翻译失败」开头）', async () => {
    const r = await e2Loaded.mod.startTranslation(SID, { kind: 'message', messageId: 'm-e2' }, `${e2Zh}\n\n${e2En}`);
    assert.ok(r.ok);
    e2Id = r.ok ? r.translationId : '';
    await waitFor(() => firstStatus(e2Loaded, SID) === 'error', 4000, 'E2：未进 error 态');
    const st = e2Loaded.mod.getTranslationStates(SID)[0];
    assert.equal(st?.status, 'error', 'E2：status ≠ error');
    const zhSeg = st?.segments.find((x) => x.translated === e2Zh);
    assert.ok(zhSeg, 'E2：中文段译文缺失（被清空/未落）');
    assert.ok(st?.error !== undefined && st.error.startsWith('第 2 段翻译失败'), `E2：error 文案不符（${st?.error}）`);
  });

  await runCheck('C1-E3 重新翻译只重发失败的需求翻译段（新增恰 1 请求 = 英文段；中文段译文保持原文）', async () => {
    assert.ok(e2Id, 'E3：前置 E2 未取得 translationId');
    const okAuto = makeAutoTransport();
    e2Loaded.mod.__setTranslationTransportForTest(okAuto.transport);
    const before = e2Loaded.calls.length;
    assert.equal(e2Loaded.mod.retryTranslation(e2Id), true, 'E3：retryTranslation 返回 false');
    await waitFor(() => okAuto.calls.length >= 1, 4000, 'E3：重试未发请求');
    okAuto.calls[0]?.respond(`【译】${okAuto.calls[0]?.segment}`);
    await waitFor(() => firstStatus(e2Loaded, SID) === 'done', 4000, 'E3：未完成');
    assert.equal(okAuto.calls.length, 1, `E3：新增请求数 ≠ 1（${okAuto.calls.length}）`);
    assert.strictEqual(okAuto.calls[0]?.segment, e2En, 'E3：重试请求段 ≠ 英文段');
    const st = e2Loaded.mod.getTranslationStates(SID)[0];
    assert.equal(st?.status, 'done', 'E3：status ≠ done');
    assert.ok(st?.segments.some((x) => x.translated === e2Zh), 'E3：中文段译文不再等于原文');
    assert.equal(e2Loaded.calls.length, before, 'E3：失败替身出现额外调用');
  });

  // ── C1-S 并发与状态向 ──
  console.log('=== S 组（并发与状态） ===');

  await runCheck('C1-S1 重开同一文本时中文段零请求（首次完成后 STOP 再 START：累计请求仍 1、直达 done）', async () => {
    const loaded = loadService();
    const zh = '中文段重开零请求。';
    const en = 'b'.repeat(60);
    const first = await loaded.mod.startTranslation(SID, { kind: 'message', messageId: 'm-s1' }, `${zh}\n\n${en}`);
    assert.ok(first.ok);
    await waitFor(() => loaded.calls.length >= 1, 4000, 'S1：首次英文段未发请求');
    loaded.calls[0]?.respond(`【译】${en}`);
    await waitFor(() => firstStatus(loaded, SID) === 'done', 4000, 'S1：首次未完成');
    assert.equal(loaded.calls.length, 1, 'S1：首次请求数夹具失效');
    assert.equal(loaded.mod.stopTranslation(first.ok ? first.translationId : ''), true, 'S1：STOP 返回 false');
    const second = await loaded.mod.startTranslation(SID, { kind: 'message', messageId: 'm-s1' }, `${zh}\n\n${en}`);
    assert.ok(second.ok, 'S1：再 START 被拒');
    await waitFor(() => firstStatus(loaded, SID) === 'done', 4000, 'S1：第二次未直达 done');
    await sleep(150);
    assert.equal(loaded.calls.length, 1, `S1：累计请求数 ≠ 1（重开把中文段送翻：${loaded.calls.length}）`);
  });

  await runCheck('C1-S2 流式迁移到落库消息时中文段零请求（迁移前 0；迁移后新增恰 1 请求 = 英文段；message done、2 段）', async () => {
    const loaded = loadService();
    const zh = '中文段流式期间即时定稿。';
    const en = 'b'.repeat(60);
    const streamStart = await loaded.mod.startTranslation(SID, { kind: 'stream' }, `${zh}\n\n${en}`);
    assert.ok(streamStart.ok);
    await sleep(120);
    assert.equal(loaded.calls.length, 0, `S2：迁移前请求数 ≠ 0（${loaded.calls.length}）`);
    const migrate = await loaded.mod.startTranslation(SID, { kind: 'message', messageId: 'm-s2' }, `${zh}\n\n${en}`);
    assert.ok(migrate.ok);
    await waitFor(() => loaded.calls.length >= 1, 4000, 'S2：补齐段未发请求');
    loaded.calls[0]?.respond(`【译】${en}`);
    await waitFor(() => {
      const st = loaded.mod.getTranslationStates(SID).find((s) => s.target.kind === 'message');
      return st?.status === 'done';
    }, 4000, 'S2：message entry 未完成');
    assert.equal(loaded.calls.length, 1, `S2：迁移后新增请求 ≠ 1（${loaded.calls.length}）`);
    assert.strictEqual(loaded.calls[0]?.segment, en, 'S2：补齐请求 ≠ 英文段');
    const st = loaded.mod.getTranslationStates(SID).find((s) => s.target.kind === 'message');
    assert.equal(st?.totalSegments, 2, 'S2：totalSegments ≠ 2');
    assert.equal(st?.segments.length, 2, `S2：segments.length ≠ 2（${st?.segments.length}）`);
    assert.strictEqual(st?.segments.find((x) => x.index === 0)?.translated, zh, 'S2：中文段译文 ≠ 原文');
  });

  await runCheck('C1-S3 并发双 START 下中文段不产生请求（同 translationId；总请求恰 1 = 英文段）', async () => {
    const loaded = loadService();
    const zh = '中文段并发双开零请求。';
    const en = 'b'.repeat(60);
    const [r1, r2] = await Promise.all([
      loaded.mod.startTranslation(SID, { kind: 'message', messageId: 'm-s3' }, `${zh}\n\n${en}`),
      loaded.mod.startTranslation(SID, { kind: 'message', messageId: 'm-s3' }, `${zh}\n\n${en}`),
    ]);
    assert.ok(r1.ok && r2.ok, 'S3：START 被拒');
    assert.equal(r1.ok ? r1.translationId : '', r2.ok ? r2.translationId : '', 'S3：并发 START 产生两个 entry（幂等失效）');
    await waitFor(() => loaded.calls.length >= 1, 4000, 'S3：英文段未发请求');
    loaded.calls[0]?.respond(`【译】${en}`);
    await waitFor(() => firstStatus(loaded, SID) === 'done', 4000, 'S3：未完成');
    assert.equal(loaded.calls.length, 1, `S3：总请求数 ≠ 1（${loaded.calls.length}）`);
    assert.ok(!loaded.calls.some((c) => c.segment === zh), 'S3：中文段被送翻');
    assert.equal(loaded.calls.filter((c) => c.segment === en).length, 1, 'S3：英文段对引擎请求数 ≠ 1');
  });

  await runCheck('C1-S4 代码块段维持零送翻（C1-6 钉：中文/围栏/英文三段恰 1 请求 = 英文段；代码块译文逐字 = 原文；totalSegments === 3）', async () => {
    const loaded = loadService();
    const zh = '中文段与代码块共存。';
    const fence = ['```js', 'const a = 1; // keep', '```'].join('\n');
    const en = 'b'.repeat(60);
    const r = await loaded.mod.startTranslation(SID, { kind: 'message', messageId: 'm-s4' }, `${zh}\n\n${fence}\n\n${en}`);
    assert.ok(r.ok);
    await waitFor(() => loaded.calls.length >= 1, 4000, 'S4：英文段未发请求');
    loaded.calls[0]?.respond(`【译】${en}`);
    await waitFor(() => firstStatus(loaded, SID) === 'done', 4000, 'S4：未完成');
    assert.equal(loaded.calls.length, 1, `S4：请求数 ≠ 1（${loaded.calls.length}）`);
    assert.strictEqual(loaded.calls[0]?.segment, en, 'S4：请求段 ≠ 英文段');
    const st = loaded.mod.getTranslationStates(SID)[0];
    assert.equal(st?.totalSegments, 3, `S4：totalSegments ≠ 3（${st?.totalSegments}）`);
    assert.strictEqual(st?.segments.find((x) => x.index === 1)?.translated, fence, 'S4：代码块段译文 ≠ 原文（被翻译/丢失）');
  });

  // ── C1-X 回归钉 ──
  console.log('=== X 组（回归钉） ===');

  await runCheck('C1-X1 全组引擎未启用时纯中文消息仍被拒绝（C1-7 钉：与既有 INV-1 同一拒绝结果、零请求、零条目）', async () => {
    const loaded = loadService({
      config: {
        translation: {
          engines: [
            { id: 'bing-web', kind: 'bing-web', enabled: false, order: 0 },
            { id: 'alibaba-web', kind: 'alibaba-web', enabled: false, order: 1 },
            { id: 'qq-transmart', kind: 'qq-transmart', enabled: false, order: 2 },
            { id: 'sogou-web', kind: 'sogou-web', enabled: false, order: 3 },
            { id: 'youdao-web', kind: 'youdao-web', enabled: false, order: 4 },
          ],
        },
      },
    });
    const r = await loaded.mod.startTranslation(SID, { kind: 'message', messageId: 'm-x1' }, '这是纯中文内容，未启用引擎仍应被拒绝。');
    assert.ok(!r.ok, 'X1：START 未被拒绝（fail-fast 被挪到切段之后）');
    assert.equal(!r.ok ? r.error : '', '未启用任何翻译引擎，请在设置中启用', `X1：拒绝文案不符（${!r.ok ? r.error : ''}）`);
    await sleep(100);
    assert.equal(loaded.calls.length, 0, 'X1：零请求被破坏');
    assert.equal(loaded.mod.getTranslationStates(SID).length, 0, 'X1：产生了翻译条目');
  });

  console.log(`\nC1 卷结果：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

void main();
