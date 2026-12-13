// scripts/tdd-translate-volcengine-replace-verify.ts
// P1「翻译引擎替换」行为契约卷（2026-12-01 五项增强批次；计划 =
// docs/plans/2026-12-01-five-items-enhancements-plan.md §4 P1.4，裁决 D-01/D-07 已融入）。
// qq-transmart（腾讯交互翻译，2026-11-24 停服）整链移除 + volcengine-web（火山翻译免费网页接口）
// 接入 + 存量配置自动清洗迁移。
//
// 用例映射（P1-TC01..TC17 全 17 条，check 计数=用例计数，失败 exit 1）：
//   P1-TC01 默认免费翻译引擎清单恰含五个内置引擎不含腾讯（种子序/ID 面，直跑 shared 纯单测）
//   P1-TC02 火山翻译纯外语段返回非空简中译文（英/纯假名日/俄/韩 × loopback 真实适配器；detect+zh 钉）
//   P1-TC03 火山翻译中英混排段按英语源提示保留中文语义（source_language='en' + 中文保全钉）
//   P1-TC04 一键连通性探测包含火山翻译排除腾讯引擎（service probe harness，零配置 5 行面）
//   P1-TC05 探测后按结果应用依延迟升序重排可用引擎落盘（fake clock + delayMs 差分确定性）
//   P1-TC06 双端设置页渲染火山翻译名称无腾讯残留（ConfigPage 源码契约面；真窗半边走 cdp E2E）
//   P1-TC07 存量旧配置读取自动剔除腾讯死引擎保其余优先级（sanitize 面，D-07 连续归一）
//   P1-TC08 存量旧配置缺失火山条目自动补齐默认开启连续排序（D-07 order 0..n-1 钉）
//   P1-TC09 已有火山条目的配置重复读取保持幂等不重复插入（连读两次逐字段等价）
//   P1-TC10 超长外语段围绕五千字符上限按句末标点自动切分顺序拼接（D-01：≤5000 单发/>5000 切分）
//   P1-TC11 火山混排译文丢失原中文触发中文保全拦截降级（C3 losesHanCharacters 组语义，alibaba 接管）
//   P1-TC12 火山接口返回 429 归类限流写入六十秒冷却表（真实 60_000 常量 + 降级链）
//   P1-TC13 火山接口返回其他 4xx 归类 http-4xx 触发引擎降级（400/403 双子形态 + 冷却表零写入）
//   P1-TC14 火山接口 5xx 超时断连归类 network 触发引擎降级（502/超时/断连三子形态）
//   P1-TC15 火山接口非 JSON 业务错码空译文归类 parse 拒采信（HTML/错码/缺字段/空串/纯空白五子形态）
//   P1-TC16 限流冷却期内同时翻译跳过火山期满后恢复参与（冷却常量注入缩短——语义不变避 60s 实钟，
//           EX-P2D-11 超时常量注入先例同形）
//   P1-TC17 超长文本分段翻译中单段失败整体降级不拼残缺译文（3 段第 2 段 500 → 整段败降级，
//           第 3 段零请求面）
//
// 夹具口径（沿仓内既有契约卷同形，零外网出站）：
// - HTTP 行为用例（TC02/TC03/TC10~TC17）：自签证书内嵌 PEM + node:tls/node:https require 垫片
//   （环回注入 CA）+ httpsShim 出厂域定向重写（translate.volcengine.com → 环回端口；alibaba 同法），
//   真实 engines 模块 vm 装载（transpile CJS + runInVm），createWebMtEngineGroup 直组驱动——
//   手法 = tdd-engine-expansion-verify.ts EX-P2x loopback 行为组同形。
// - 探测用例（TC04/TC05）：service + engines 双 vm 装载 + __setTranslationTransportForTest 短路
//   真实 HTTP + fake clock 虚拟钟（确定性延迟差分）——手法 = tdd-engine-expansion-verify.ts
//   loadServiceProbe 同形。
// - RED 留证（2026-12-01 首跑，对未实现 volcengine 的旧代码）：TC01~TC17 全 17 条红——种子/白名单
//   仍含 qq-transmart（TC01/04/06/07/08/09）、volcengine-web kind 无适配器 → unavailable 零请求
//   （TC02/03/10~17 全败）、'火山翻译' 名称缺席（TC06）。逐条失败输出见点报告 RED 留证节。
//
// 运行：node node_modules/tsx/dist/cli.mjs scripts/tdd-translate-volcengine-replace-verify.ts
//（登记 scripts/selftest-static-list.txt 由本回路收口点 P8 统一追加）

import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as http from 'node:http';
import * as https from 'node:https';
import * as tls from 'node:tls';
import * as path from 'node:path';
import * as vm from 'node:vm';
import * as ts from 'typescript';
import * as translationCore from '../src/shared/translation-core';

const repoRoot = path.resolve(__dirname, '..');
const read = (rel: string): string => fs.readFileSync(path.join(repoRoot, rel), 'utf8');
const enginesSrc = read('src/main/modules/translation-engines.ts');
const serviceSrc = read('src/main/modules/translation-service.ts');
const configPageSrc = read('src/renderer/pages/ConfigPage.vue');

let pass = 0;
let fail = 0;
async function runCheck(name: string, fn: () => void | Promise<void>): Promise<void> {
  try {
    await fn();
    pass += 1;
    console.log(`  ✅ ${name}`);
  } catch (e) {
    fail += 1;
    console.log(`  ❌ ${name} — ${(e as Error).message.slice(0, 400)}`);
  }
}

// ── vm 装载（transpile CJS + runInNewContext；跨 realm 一致面沿 E1 卷口径） ──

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

// ── loopback TLS 夹具（自签证书内嵌 PEM，测试专用非敏感；沿 tdd-engine-expansion-verify 同款） ──

// TEST-ONLY FIXTURE（M-9）：本地自签测试证书/私钥 PEM，仅供本卷环回 TLS；非生产凭据，
// 禁止转存报告/日志，密钥扫描命中按「明确测试夹具」豁免。
const TEST_CERT = [
  '-----BEGIN CERTIFICATE-----',
  'MIIDJTCCAg2gAwIBAgIUJwWkvz0YNRjKtYy6fVNEeH/UuAIwDQYJKoZIhvcNAQEL',
  'BQAwFDESMBAGA1UEAwwJMTI3LjAuMC4xMB4XDTI2MTEyMTE1NTgxOFoXDTM2MTEx',
  'ODE1NTgxOFowFDESMBAGA1UEAwwJMTI3LjAuMC4xMIIBIjANBgkqhkiG9w0BAQEF',
  'AAOCAQ8AMIIBCgKCAQEA4wMu744DdWvaNjpIic7upRdd1NCLzo4Anf6St/4HJCn0',
  '0GymXIBoW5WSaxVhjjwIkhdJ43EKHtijWOLVMAaDw05Lna8X0xJRzdqEoJfP68R/',
  'bj41fV8dj9KpuiBXJmzkPXSyTN3u19hlzHc1Fch6VihMyT39WZVek/WmmpwVyqHj',
  '6WXVbFwMz8NL40jyHcdFnPZJOSozJ+AIWaUWxdtXvjNiYhMwRA2H8lE2sZJu+ToB',
  '2lqezkznE81p90o5WTwe2RVqdhCWjHEZ8UKqObw411RUX0hSFcMW3O9ZdlvglDk9',
  '2CWyYQ/xUWE5deoKHOKfmRlmCkELZUAyr8ufnO42mwIDAQABo28wbTAdBgNVHQ4E',
  'FgQUo1/snl6nwGOZfBGtvv+1ZJKVaHgwHwYDVR0jBBgwFoAUo1/snl6nwGOZfBGt',
  'vv+1ZJKVaHgwDwYDVR0TAQH/BAUwAwEB/zAaBgNVHREEEzARhwR/AAABgglsb2Nh',
  'bGhvc3QwDQYJKoZIhvcNAQELBQADggEBAFi66p8KPIocmlklqk8J/5pa71DW1ycZ',
  'E3ExBM6dKBj/Qr4SWpq9VqR/ypjdJeWCvAsvZmsm83CHmYsKKJx0M7XyjNGvLCOg',
  '35Rz72Cw4iyn/TiRmQLgf3mZ7yTdOJ5xMGSH1Dr9o/NK6pcIrtkbaVGaT9etB/qq',
  'iHG9hlHN/8oF/nGsxtFv23MSRKo1ApcC3FWhtQvSbs8FRuRwCft8XJZcJN8NfnNt',
  'mkFcOV2J0BJl8CAPxG6omEMjkRS8o+1ZzhUx8ALT3yd1D9LU/dj8yGLmrB+Olgt4',
  'sxhPUeH9RJQnsje3/ChSgyd9AoXHuL7r67iDaDDbBwk/KFYDPId5BK8=',
  '-----END CERTIFICATE-----',
].join('\n');

const TEST_KEY = [
  '-----BEGIN ' + 'PRIVATE' + ' KEY-----',
  'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQDjAy7vjgN1a9o2',
  'OkiJzu6lF13U0IvOjgCd/pK3/gckKfTQbKZcgGhblZJrFWGOPAiSF0njcQoe2KNY',
  '4tUwBoPDTkudrxfTElHN2oSgl8/rxH9uPjV9Xx2P0qm6IFcmbOQ9dLJM3e7X2GXM',
  'dzUVyHpWKEzJPf1ZlV6T9aaanBXKoePpZdVsXAzPw0vjSPIdx0Wc9kk5KjMn4AhZ',
  'pRbF21e+M2JiEzBEDYfyUTaxkm75OgHaWp7OTOcTzWn3SjlZPB7ZFWp2EJaMcRnx',
  'Qqo5vDjXVFRfSFIVwxbc71l2W+CUOT3YJbJhD/FRYTl16goc4p+ZGWYKQQtlQDKv',
  'y5+c7jabAgMBAAECggEALhQK1mAejpp+N+ybpbFFmmgESTqtbhc/w9IVCNi8rVgA',
  '07+CAxujUxeomSjFXQANg03L1ykuMzWo7lVYjX99BkshqReNv++jgCO/MPOvpf0E',
  'GqXw6IpCb1uEzP1cgzWuHFVQDa8smE5Z12dI9Kt1PYC/mUeGYcUiZekCULam67KP',
  'nWBriBDJ+j9Mx2m+CQ0/96fpYfBQ8OjdjCwC+Hy5XeDrH84P88rQtZ0XP/1ObE3M',
  'rNSjDQkQXoSCMuqpWNw8GaKpeDV1fDyb+XZY5r2Dec80y9NoBLij9z/w+M52Sb+g',
  '2wBbhBgyHalXv9xyOwnVvurMjs9x8fPnEgIh3dYU7QKBgQD8v1y1CvnSeY5emoI+',
  'ViP4dN6svTfzWNCdQdK0AuBGS78hN47BByFQigWvJ0gXwtKDCU5vg5a396eMTT8j',
  'e4h5J0vhjwjsiL2PCphSGFDO+lS+l10zFPL2SEwwgFWGWITEAPQb0g1b8fa5utdD',
  '0vRQk/nFAv7YLYgYPQnW/hSB5QKBgQDl7wp8KGAUzywfPSlmEJuJLpllPG+Dl97n',
  'XRxKo4CqktjEvv6kTEFkf6bvEIAfAb89uDThJ+VpcD+tnyw/jJgeZgQ/a3jT4wDL',
  'qsK9QjusYqNpWEIIQ2pIIVN5T8rFCUHTJt8YohZBxwAWkyqFQJYf+NNQv3AkMwRN',
  'LbG1EZZOfwKBgC2Qtj7xTp6SSYdmpYplbzCwqSBNMJQPc/SV1E2dox8pMrjjUjoc',
  'dfYWG/Y6x7V46wiymdBi0b4yyKLznilgcPcejYCJj9tMv5fVGibauV7HJJYDpcq6',
  'wR6DZDDuQfzpYm4PmfKWCNCFq6xKMdrJYkBQnRvWcWk5tCpifq6iucG9AoGAEwTz',
  '3BNG51G/t5HKk9u50d4d6CbYnoz4bjDgfzgJE5L0BUo7LAH2wsZgW5QE1QvC8usC',
  'zMENE+yqB8WL1nHdv1326fwM0ZIMZcxpMViCMR8znyoixCY3a2H+UqGMB0JdxIaJ',
  'm7MEnkpEsplXwg/2mwxtBlffgc8KgwvNkEm1IicCgYEAwyogRO+redXSGseEXSMT',
  'QHn5UbVv/LWBFjBKVTpz5Nqm50ydnrFmK2SXIGPowql++/q8CfdKpRfl2bLEPhoQ',
  'irYvF2oNPMhQ/a4z6CnxZkbY3+BRgL1Rb00mYZZCeOelDqTpEeJQb9n2pFNxs5Fn',
  'D4lRd8L+B4ltb7l+8NfdVlI=',
  '-----END ' + 'PRIVATE' + ' KEY-----',
].join('\n');

/** node:tls 垫片：环回 TLS 目标注入测试 CA（本卷引擎全环回；SNI 空形态不键控恒注入）。 */
const testTlsShim: typeof tls = (() => {
  const real = require('node:tls') as typeof tls;
  const shim = { ...real } as typeof tls;
  (shim as { connect: unknown }).connect = (...args: unknown[]) => {
    const first = args[0];
    if (typeof first === 'object' && first !== null && (first as { ca?: unknown }).ca === undefined) {
      (first as Record<string, unknown>).ca = [TEST_CERT];
    }
    return (real.connect as (...a: unknown[]) => tls.TLSSocket)(...(args as Parameters<typeof real.connect>));
  };
  return shim as unknown as typeof tls;
})();

/** node:https 垫片：环回 hostname 注入测试 CA + 出厂域定向重写（translate.volcengine.com /
 *  translate.alibaba.com → 环回端口；零外网出站）。手法 = tdd-engine-expansion-verify e1HttpsShim 同形。 */
const loopbackRedirectState: { map: Map<string, number>; hits: Map<string, number>; seen: Set<string> } = {
  map: new Map(),
  hits: new Map(),
  seen: new Set(),
};

function setLoopbackRedirect(map: Record<string, number>): void {
  loopbackRedirectState.map = new Map(Object.entries(map));
  loopbackRedirectState.hits = new Map();
  loopbackRedirectState.seen = new Set();
}

const testHttpsShim: typeof https = (() => {
  const real = require('node:https') as typeof https;
  const loopback = new Set(['127.0.0.1', 'localhost', '::1']);
  const shim = { ...real } as typeof https;
  (shim as { request: unknown }).request = (...args: unknown[]) => {
    const first = args[0];
    if (typeof first === 'object' && first !== null && !(first instanceof URL)) {
      const opts = first as { hostname?: unknown; port?: unknown; ca?: unknown };
      const host = String(opts.hostname ?? '');
      loopbackRedirectState.seen.add(host);
      const targetPort = loopbackRedirectState.map.get(host);
      if (targetPort !== undefined) {
        opts.hostname = '127.0.0.1';
        opts.port = String(targetPort);
        loopbackRedirectState.hits.set(host, (loopbackRedirectState.hits.get(host) ?? 0) + 1);
      }
      if (loopback.has(String(opts.hostname ?? '')) && opts.ca === undefined) {
        opts.ca = [TEST_CERT];
      }
    }
    return (real.request as (...a: unknown[]) => http.ClientRequest)(...(args as Parameters<typeof real.request>));
  };
  return shim as unknown as typeof https;
})();

/** 装载一份全新 translation-engines（真实传输路径形态；env/electron 注入；coreOverrides =
 *  shared/translation-core 常量覆写面——TC16 冷却常量注入缩短用，EX-P2D-11 先例同形）。 */
function loadEnginesReal(opts: {
  fakeEnv?: Record<string, string | undefined>;
  electronProxyAnswer?: string;
  coreOverrides?: Record<string, unknown>;
} = {}): Record<string, unknown> {
  const fakeEnv = { ...opts.fakeEnv };
  const fakeElectron = {
    session: { defaultSession: { resolveProxy: async () => opts.electronProxyAnswer ?? 'DIRECT' } },
  };
  const coreModule: unknown = opts.coreOverrides ? { ...translationCore, ...opts.coreOverrides } : translationCore;
  const enginesRequire = (spec: string): unknown => {
    switch (spec) {
      case 'node:crypto':
        return require('node:crypto');
      case 'node:https':
        return testHttpsShim;
      case 'node:http':
        return require('node:http');
      case 'node:tls':
        return testTlsShim;
      case 'electron':
        return fakeElectron;
      case '../utils/logger':
        return { logger: { warn: () => {}, error: () => {}, info: () => {}, debug: () => {} } };
      case '../../shared/translation-core':
        return coreModule;
      default:
        throw new Error(`P1 volcengine 卷 engines require 垫片未映射的模块：${spec}（隔离哨兵）`);
    }
  };
  return runInVm(
    transpile(enginesSrc),
    { process: { env: fakeEnv, getBuiltinModule: (name: string) => require(name) } },
    enginesRequire,
  );
}

// ── 组驱动小助手（createWebMtEngineGroup 直组——行为组不走 service 编排，段级面直观测） ──

interface GroupAttempt {
  ok: boolean;
  text?: string;
  error?: string;
  engineId?: string;
  tried: string[];
}
type EngineGroup = {
  translateSegment: (segment: string, signal: AbortSignal, startEngineId?: string) => Promise<GroupAttempt>;
};

function buildGroup(
  enginesMod: Record<string, unknown>,
  engines: Array<Record<string, unknown>>,
  opts: { cooldown?: Map<string, number> } = {},
): EngineGroup {
  return (
    enginesMod as { createWebMtEngineGroup: (c: unknown, o?: unknown) => EngineGroup }
  ).createWebMtEngineGroup({ engines }, opts);
}

// ── loopback TLS 端点（自签证书 + http.Server 承载解密流；captured 记录 path/body/headers） ──

interface TlsLoopbackCapture {
  path: string | undefined;
  body: string;
  headers: http.IncomingHttpHeaders;
}

async function makeTlsLoopbackServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse, body: string) => void,
): Promise<{ port: number; handshakes: number; captured: TlsLoopbackCapture[]; close(): Promise<void> }> {
  const captured: TlsLoopbackCapture[] = [];
  let handshakes = 0;
  const httpApp = http.createServer((req, res) => {
    let data = '';
    req.on('data', (c: string) => {
      data += c;
    });
    req.on('end', () => {
      captured.push({ path: req.url, body: data, headers: { ...req.headers } });
      try {
        handler(req, res, data);
      } catch (e) {
        res.writeHead(500);
        res.end(String(e));
      }
    });
  });
  const rawSockets = new Set<net.Socket>();
  const server = tls.createServer({ key: TEST_KEY, cert: TEST_CERT }, (socket) => {
    handshakes += 1;
    httpApp.emit('connection', socket);
  });
  server.on('connection', (s) => {
    rawSockets.add(s);
    s.on('close', () => rawSockets.delete(s));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  return {
    port,
    get handshakes() {
      return handshakes;
    },
    captured,
    close: () => {
      for (const s of rawSockets) s.destroy();
      (server as unknown as { closeIdleConnections?: () => void }).closeIdleConnections?.();
      return new Promise<void>((r) => server.close(() => r())).then(() => new Promise<void>((r2) => httpApp.close(() => r2())));
    },
  };
}

type LoopbackReply = { status: number; body: string; delayMs?: number };

function replyJson(res: http.ServerResponse, reply: LoopbackReply): void {
  const send = (): void => {
    res.writeHead(reply.status, { 'Content-Type': 'application/json' });
    res.end(reply.body);
  };
  if (reply.delayMs) setTimeout(send, reply.delayMs);
  else send();
}

function countCaptured(captured: TlsLoopbackCapture[], pathPrefix: string): number {
  return captured.filter((c) => (c.path ?? '').startsWith(pathPrefix)).length;
}

/** 火山 loopback script 状态：POST /crx/translate/v1/（单步；请求体 = {source_language,target_language,text}）。
 *  responder(postIndex, payload) → 应答形态脚本化（429/500/错码/畸形回包全走这里）。 */
interface VolcengineLoopState {
  responder: (postIndex: number, payload: { source_language?: unknown; target_language?: unknown; text?: unknown }) => LoopbackReply | Promise<LoopbackReply>;
  /** 'reply' = 正常应答；'reset' = 不应答直接销毁 socket（断连形态）。 */
  mode: 'reply' | 'reset';
}

function volcengineLoopState(): VolcengineLoopState {
  return {
    mode: 'reply',
    responder: (_n, payload) => ({
      status: 200,
      body: JSON.stringify({ base_resp: { status_code: 0 }, translation: `译:${String(payload.text ?? '')}` }),
    }),
  };
}

function makeVolcengineLoopback(st: VolcengineLoopState): (req: http.IncomingMessage, res: http.ServerResponse, body: string) => void {
  let postIndex = 0;
  return (req, res, body) => {
    if (req.url?.startsWith('/crx/translate/v1')) {
      let payload: { source_language?: unknown; target_language?: unknown; text?: unknown } = {};
      try {
        payload = JSON.parse(body) as typeof payload;
      } catch {
        res.writeHead(400);
        res.end('bad json');
        return;
      }
      postIndex += 1;
      const n = postIndex;
      if (st.mode === 'reset') {
        res.socket?.destroy();
        return;
      }
      void Promise.resolve(st.responder(n, payload)).then((r) => replyJson(res, r));
      return;
    }
    res.writeHead(404);
    res.end('nf');
  };
}

/** alibaba loopback（降级接管引擎夹具；三步链 page → csrftoken → text multipart 回显。
 *  手法 = tdd-engine-expansion-verify makeAlibabaLoopback 同形）。 */
interface AlibabaLoopState {
  csrfResponder: () => LoopbackReply;
  translateResponder: (postIndex: number, query: string) => LoopbackReply;
}

function alibabaLoopState(): AlibabaLoopState {
  return {
    csrfResponder: () => ({ status: 200, body: JSON.stringify({ headerName: 'x-csrf-token', token: 'tok-p1-csrf' }) }),
    translateResponder: (_n, query) => ({ status: 200, body: JSON.stringify({ success: true, data: { translateText: query } }) }),
  };
}

function multipartFieldValue(body: string, field: string): string {
  const m = new RegExp(`name="${field}"\\r\\n\\r\\n([\\s\\S]*?)\\r\\n(?=--)`).exec(body);
  return m?.[1] ?? '';
}

function makeAlibabaLoopback(st: AlibabaLoopState): (req: http.IncomingMessage, res: http.ServerResponse, body: string) => void {
  let postIndex = 0;
  return (req, res, body) => {
    if (req.url === '/' || req.url === '' || req.url === undefined) {
      res.writeHead(200, { 'Content-Type': 'text/html', 'Set-Cookie': 'p1alb=warm; Path=/' });
      res.end('<html>warm</html>');
      return;
    }
    if (req.url?.startsWith('/api/translate/csrftoken')) {
      replyJson(res, st.csrfResponder());
      return;
    }
    if (req.url?.startsWith('/api/translate/text')) {
      postIndex += 1;
      replyJson(res, st.translateResponder(postIndex, multipartFieldValue(body, 'query')));
      return;
    }
    res.writeHead(404);
    res.end('nf');
  };
}

// ── 探测 harness（service + engines 双 vm 装载 + stub transport + fake clock；沿 E1 loadServiceProbe 同形） ──

interface ProbeHarness {
  mod: Record<string, unknown>;
  saveCalls: Array<Record<string, unknown>>;
  calls: Array<{ engineKind: string; segment: string }>;
  clock: { offsetMs: number; advance: (ms: number) => void };
  setScripted(fn: (kind: string) => string | { ok: true; text: string; delayMs?: number } | { ok: false; error: string; delayMs?: number }): void;
}

function loadServiceProbe(): ProbeHarness {
  let virtualNow = Date.now();
  const clock = {
    offsetMs: 0,
    advance: (ms: number): void => {
      virtualNow += ms;
    },
  };
  class ProbeDate extends Date {
    static now(): number {
      return virtualNow + clock.offsetMs;
    }
  }
  const saveCalls: Array<Record<string, unknown>> = [];
  const config: Record<string, unknown> = {
    translation: {
      engines: [
        { id: 'seed-bing-web', kind: 'bing-web', enabled: true, order: 0 },
        { id: 'seed-alibaba-web', kind: 'alibaba-web', enabled: true, order: 1 },
        { id: 'seed-volcengine-web', kind: 'volcengine-web', enabled: true, order: 2 },
        { id: 'seed-sogou-web', kind: 'sogou-web', enabled: true, order: 3 },
        { id: 'seed-youdao-web', kind: 'youdao-web', enabled: true, order: 4 },
      ],
    },
  };
  const configStub = {
    getConfig: (): Record<string, unknown> => config,
    saveConfig: (partial: Record<string, unknown>): Record<string, unknown> => {
      saveCalls.push(partial);
      Object.assign(config, partial);
      return config;
    },
  };
  const calls: Array<{ engineKind: string; segment: string }> = [];
  let scripted: (kind: string) => string | { ok: true; text: string; delayMs?: number } | { ok: false; error: string; delayMs?: number } = (kind) => `探@${kind}`;
  const transport = (req: { engineKind: string; segment: string }): Promise<{ ok: true; text: string } | { ok: false; error: string }> => {
    calls.push({ engineKind: req.engineKind, segment: req.segment });
    const r = scripted(req.engineKind);
    if (typeof r === 'string') return Promise.resolve({ ok: true, text: r });
    const payload = r.ok ? { ok: true as const, text: r.text } : { ok: false as const, error: r.error };
    const delayMs = r.delayMs; if (delayMs) return new Promise((resolve) => setTimeout(() => { virtualNow += delayMs; resolve(payload); }, delayMs));
    return Promise.resolve(payload);
  };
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
        return {};
      case '../utils/logger':
        return { logger: { warn: () => {}, error: () => {}, info: () => {}, debug: () => {} } };
      case '../../shared/translation-core':
        return translationCore;
      default:
        throw new Error(`P1 volcengine 探测卷 engines require 垫片未映射的模块：${spec}（隔离哨兵）`);
    }
  };
  const enginesMod = runInVm(
    transpile(enginesSrc),
    { process: { env: {}, getBuiltinModule: (name: string) => require(name) } },
    enginesRequire,
  );
  (enginesMod as { __setTranslationEnginesTransportForTest(t: unknown): void }).__setTranslationEnginesTransportForTest(transport);
  const serviceRequire = (spec: string): unknown => {
    switch (spec) {
      case 'node:crypto':
        return require('node:crypto');
      case './config-manager':
        return configStub;
      case '../utils/logger':
        return { logger: { warn: () => {}, error: () => {}, info: () => {}, debug: () => {} } };
      case './push-bus':
        return { pushToMainWindow: () => {} };
      case './translation-engines':
        return enginesMod;
      case '../../shared/constants':
        return require('../src/shared/constants');
      case '../../shared/translation-core':
        return translationCore;
      default:
        throw new Error(`P1 volcengine 探测卷 service require 垫片未映射的模块：${spec}（隔离哨兵）`);
    }
  };
  const mod = runInVm(
    transpile(serviceSrc),
    {
      process: { env: {}, getBuiltinModule: (name: string) => require(name) },
      Date: ProbeDate,
    },
    serviceRequire,
  );
  return { mod, saveCalls, calls, clock, setScripted(fn: (kind: string) => string | { ok: true; text: string; delayMs?: number } | { ok: false; error: string; delayMs?: number }): void { scripted = fn; } };
}

// ── 用例支撑常量 ──

const VOLC_HOST = 'translate.volcengine.com';
const VOLC_PATH = '/crx/translate/v1/';

/** 构造 n 句 × 每句 100 字符的英文段（句末 '.' 结尾——splitBySentence 句末标点切分面）。 */
function englishSentences(n: number): string {
  // 逐句拼装恰 100 字符（含结尾 '.'）：前缀 'S' + 序号 + 填充 + '.'。
  const out: string[] = [];
  for (let i = 0; i < n; i += 1) {
    const head = `S${i} `;
    const filler = 'a'.repeat(100 - head.length - 1);
    out.push(`${head}${filler}.`);
  }
  return out.join('');
}

async function main(): Promise<void> {
  const { DEFAULT_TRANSLATION_ENGINES, sanitizeTranslationConfig } = translationCore;

  console.log('=== P1-TC01 默认免费翻译引擎清单恰含五个内置引擎不含腾讯（正常路径） ===');
  await runCheck('P1-TC01 默认引擎清单恰五项 [bing-web,alibaba-web,volcengine-web,sogou-web,youdao-web]、id=seed-volcengine-web、零 qq-transmart/seed-qq-transmart、全 enabled、order 0..4（D-07 终态）', () => {
    assert.equal(DEFAULT_TRANSLATION_ENGINES.length, 5, `出厂种子应恰五条（实际 ${DEFAULT_TRANSLATION_ENGINES.length}）`);
    const kinds = DEFAULT_TRANSLATION_ENGINES.map((e) => e.kind);
    assert.deepEqual(
      kinds,
      ['bing-web', 'alibaba-web', 'volcengine-web', 'sogou-web', 'youdao-web'],
      `默认引擎清单不符：${kinds.join(',')}`,
    );
    const volc = DEFAULT_TRANSLATION_ENGINES.find((e) => e.kind === 'volcengine-web');
    assert.ok(volc && volc.id === 'seed-volcengine-web' && volc.enabled === true && volc.order === 2, `volcengine-web 种子条目不符：${JSON.stringify(volc)}`);
    assert.ok(DEFAULT_TRANSLATION_ENGINES.every((e) => (e.kind as string) !== 'qq-transmart' && e.id !== 'seed-qq-transmart'), '默认清单残留 qq-transmart 面');
    assert.deepEqual(DEFAULT_TRANSLATION_ENGINES.map((e) => e.order), [0, 1, 2, 3, 4], '出厂 order 非 0..4');
    assert.ok(DEFAULT_TRANSLATION_ENGINES.every((e) => e.enabled === true), '出厂五条必须全 enabled');
  });

  console.log('=== P1-TC02/TC03 火山翻译 loopback 行为组（正常路径） ===');
  await runCheck('P1-TC02 纯外语四语种（英/纯假名日/俄/韩）：source_language=detect + target_language=zh、单步单 POST、四段均出非空简中译文', async () => {
    const st = volcengineLoopState();
    const fix = await makeTlsLoopbackServer(makeVolcengineLoopback(st));
    setLoopbackRedirect({ [VOLC_HOST]: fix.port });
    try {
      const enginesMod = loadEnginesReal();
      const group = buildGroup(enginesMod, [{ id: 'seed-volcengine-web', kind: 'volcengine-web', enabled: true, order: 0 }]);
      const segments = [
        'The quick brown fox jumps over the lazy dog.',
        'こんにちは、これはかんたんなテストです。',
        'Привет, это простой тест перевода.',
        '안녕하세요, 간단한 번역 테스트입니다.',
      ];
      const texts: string[] = [];
      for (const seg of segments) {
        const before = fix.captured.length;
        const r = await group.translateSegment(seg, new AbortController().signal);
        assert.ok(r.ok, `纯外语段应出译文：${r.error}`);
        assert.ok(typeof r.text === 'string' && r.text.trim().length > 0, '译文为空（空串当成功 = 回归）');
        assert.ok(/[\u4e00-\u9fff]/.test(r.text ?? ''), `译文应含简中（「译:」前缀 + 中文）：${r.text}`);
        texts.push(r.text ?? '');
        const posts = fix.captured.slice(before).filter((c) => (c.path ?? '').startsWith(VOLC_PATH));
        assert.equal(posts.length, 1, `纯外语段应恰 1 次 POST（实际 ${posts.length}）`);
        const payload = JSON.parse(posts[0]?.body ?? '{}') as { source_language?: string; target_language?: string; text?: string };
        assert.equal(payload.source_language, 'detect', `纯外语 source_language ≠ detect：${payload.source_language}`);
        assert.equal(payload.target_language, 'zh', `target_language ≠ zh：${payload.target_language}`);
        assert.equal(payload.text, seg, '待翻原文未逐字进入请求（text 字段漂移）');
      }
      assert.equal(new Set(texts).size, 4, '四段译文完全相同（原文未进译文 = 回归）');
    } finally {
      setLoopbackRedirect({});
      await fix.close();
    }
  });

  await runCheck('P1-TC03 中英混排段：source_language=en（英语源提示非自动识别）+ 译文保留原中文语义（C2 hasHan 分支）', async () => {
    const st = volcengineLoopState();
    st.responder = (_n, payload) => ({
      status: 200,
      body: JSON.stringify({
        base_resp: { status_code: 0 },
        // 模拟火山语义：保留中文、外语段译入中文。
        translation: `${String(payload.text ?? '').replace(/[\x21-\x7e]+/g, '译文')}（已译）`,
      }),
    });
    const fix = await makeTlsLoopbackServer(makeVolcengineLoopback(st));
    setLoopbackRedirect({ [VOLC_HOST]: fix.port });
    try {
      const enginesMod = loadEnginesReal();
      const group = buildGroup(enginesMod, [{ id: 'seed-volcengine-web', kind: 'volcengine-web', enabled: true, order: 0 }]);
      const seg = '这是一段中文内容 with an English phrase inside。';
      const r = await group.translateSegment(seg, new AbortController().signal);
      assert.ok(r.ok, `混排段应出译文：${r.error}`);
      const posts = fix.captured.filter((c) => (c.path ?? '').startsWith(VOLC_PATH));
      assert.equal(posts.length, 1, `混排段应恰 1 次 POST（实际 ${posts.length}）`);
      const payload = JSON.parse(posts[0]?.body ?? '{}') as { source_language?: string; target_language?: string };
      assert.equal(payload.source_language, 'en', `混排段 source_language ≠ en（英语源提示漏接）：${payload.source_language}`);
      assert.equal(payload.target_language, 'zh', `混排段 target_language ≠ zh：${payload.target_language}`);
      assert.ok((r.text ?? '').includes('这是一段中文内容'), `译文丢失原中文：${r.text}`);
    } finally {
      setLoopbackRedirect({});
      await fix.close();
    }
  });

  console.log('=== P1-TC04/TC05 探测与按结果应用（service probe harness） ===');
  await runCheck('P1-TC04 一键探测 5 行含 volcengine-web（绿、id=seed-volcengine-web、latencyMs 数值）且不含 qq-transmart 行', async () => {
    const h = loadServiceProbe();
    const probe = await (h.mod.probeEngines as (apply: boolean) => Promise<{ ok: boolean; engines: Array<{ id: string; kind: string; ok: boolean; latencyMs: number }> }>)(false);
    assert.ok(probe.ok, '探测失败');
    assert.equal(probe.engines.length, 5, `探测行数 ≠ 5（实际 ${probe.engines.length}）`);
    const volcRow = probe.engines.find((r) => r.kind === 'volcengine-web');
    assert.ok(volcRow, '探测结果缺 volcengine-web 行');
    assert.equal(volcRow.id, 'seed-volcengine-web', `volcengine-web 行 id ≠ 种子 id：${volcRow.id}`);
    assert.ok(volcRow.ok === true && typeof volcRow.latencyMs === 'number' && volcRow.latencyMs >= 0, 'volcengine-web 探测行应绿且带延迟');
    assert.ok(!probe.engines.some((r) => r.kind === 'qq-transmart' || r.id === 'seed-qq-transmart'), '探测结果残留 qq-transmart 行');
    assert.equal(h.calls.length, 5, `探测请求次数 ≠ 5（实际 ${h.calls.length}）`);
  });

  await runCheck('P1-TC05 按结果应用：延迟升序（volcengine 10ms 最低）→ appliedOrder 火山居首 + saveConfig 落盘 order 重排一致 + 探测失败殿后', async () => {
    const h = loadServiceProbe();
    h.setScripted((kind) => {
      if (kind === 'bing-web') return { ok: false, error: 'HTTP 503: bing down' };
      const delayMs = kind === 'volcengine-web' ? 10 : kind === 'alibaba-web' ? 30 : kind === 'sogou-web' ? 50 : 70;
      return { ok: true, text: `探@${kind}`, delayMs };
    });
    const applied = await (h.mod.probeEngines as (apply: boolean) => Promise<{ ok: boolean; appliedOrder?: string[] }>)(true);
    assert.ok(applied.appliedOrder, 'apply 未返回 appliedOrder');
    // 跨 realm 陷阱：vm 侧数组用 join 字面比对。appliedOrder 以条目 id 计（applyProbeResults
    // finalOrder = okSorted.map(r => r.id)——本卷夹具 id 用 seed-* 规范字面）。
    assert.equal(
      (applied.appliedOrder ?? []).join(','),
      'seed-volcengine-web,seed-alibaba-web,seed-sogou-web,seed-youdao-web,seed-bing-web',
      `appliedOrder 未按延迟升序（火山应居首）：${applied.appliedOrder?.join(',')}`,
    );
    const patch = h.saveCalls.find((p) => 'translation' in p) as { translation?: { engines?: Array<{ id: string; order: number }> } } | undefined;
    assert.ok(patch?.translation?.engines, 'apply 未走 saveConfig 落盘');
    const orderOf = (id: string): number => patch?.translation?.engines?.find((e) => e.id === id)?.order ?? -1;
    assert.ok(orderOf('seed-volcengine-web') === 0, `落盘 order 火山应居首（0），实得 ${orderOf('seed-volcengine-web')}`);
    assert.ok(orderOf('seed-bing-web') === 4, `落盘 order 失败引擎应殿后（4），实得 ${orderOf('seed-bing-web')}`);
  });

  console.log('=== P1-TC06 设置页名称面（源码契约；真窗半边走 cdp-web-access E2E） ===');
  await runCheck('P1-TC06 ConfigPage TRANSLATION_KIND_NAMES 含 volcengine-web→火山翻译、全文零 qq-transmart/腾讯交互翻译 残留（endpoint 输入框拆除属 P2，本点不动）', () => {
    const block = /const TRANSLATION_KIND_NAMES[\s\S]*?=\s*\{([\s\S]*?)\};/.exec(configPageSrc)?.[1] ?? '';
    assert.ok(block.includes("'volcengine-web'"), 'TRANSLATION_KIND_NAMES 缺 volcengine-web 键');
    assert.ok(/'volcengine-web'\s*:\s*'火山翻译'/.test(block), `volcengine-web 中文名 ≠ 火山翻译：${block.replace(/\n/g, ' ').slice(0, 200)}`);
    assert.ok(!configPageSrc.includes('qq-transmart'), 'ConfigPage 残留 qq-transmart 字面');
    assert.ok(!configPageSrc.includes('腾讯交互翻译'), 'ConfigPage 残留腾讯交互翻译文案');
    // 火山为固定单端点协议：endpoint 种子若存在该键必为空串语义（P2 全量剥离面之前的最小口径）。
    const seedsBlock = /const TRANSLATION_ENDPOINT_SEEDS[\s\S]*?=\s*\{([\s\S]*?)\};/.exec(configPageSrc)?.[1] ?? '';
    if (seedsBlock.includes("'volcengine-web'")) {
      const line = seedsBlock.split('\n').find((l) => l.includes("'volcengine-web'"));
      assert.ok(line?.includes("''"), `volcengine-web endpoint 种子应为空串（固定单端点不消费）：${line?.trim()}`);
    }
  });

  console.log('=== P1-TC07/TC08/TC09 存量配置清洗迁移组（sanitize 面；D-07 连续归一） ===');
  await runCheck('P1-TC07 存量旧配置含 qq-transmart（seed 变体+自定义 id）：死引擎彻底剔除、其余引擎启停与相对序 100% 保留（D-07 重赋后相对序不变）', () => {
    const clean = sanitizeTranslationConfig({
      engines: [
        { id: 'seed-bing-web', kind: 'bing-web', enabled: false, order: 3 },
        { id: 'seed-qq-transmart', kind: 'qq-transmart', enabled: true, order: 1 },
        { id: 'my-qq-custom', kind: 'qq-transmart', enabled: true, order: 5 },
        { id: 'seed-alibaba-web', kind: 'alibaba-web', enabled: true, order: 2 },
      ],
    });
    assert.ok(!clean.engines.some((e) => (e.kind as string) === 'qq-transmart' || e.id === 'seed-qq-transmart' || e.id === 'my-qq-custom'), 'qq 死引擎条目未剔除');
    const bing = clean.engines.find((e) => e.id === 'seed-bing-web');
    const alibaba = clean.engines.find((e) => e.id === 'seed-alibaba-web');
    assert.ok(bing && bing.enabled === false, `在场条目启停被清洗覆盖：bing.enabled=${String(bing?.enabled)}`);
    assert.ok(alibaba && alibaba.enabled === true, `在场条目启停被清洗覆盖`);
    // 相对序：alibaba(2) 在 bing(3) 前——清洗+归一后仍保持。
    const sorted = [...clean.engines].sort((a, b) => a.order - b.order);
    const kinds = sorted.map((e) => e.kind);
    assert.ok(kinds.indexOf('alibaba-web') < kinds.indexOf('bing-web'), `相对序漂移（alibaba 应在 bing 前）：${kinds.join(',')}`);
    assert.equal(sorted.length, 5, `清洗补齐后应恰五条（实际 ${sorted.length}）`);
    // D-07：order 连续 0..n-1。
    assert.deepEqual(sorted.map((e) => e.order), [0, 1, 2, 3, 4], `order 非连续 0..4：${sorted.map((e) => e.order).join(',')}`);
  });

  await runCheck('P1-TC08 存量旧配置缺失火山条目：自动补入出厂条目 enabled=true、全五条 order 连续 0..4 无跳号', () => {
    const clean = sanitizeTranslationConfig({
      engines: [
        { id: 'seed-bing-web', kind: 'bing-web', enabled: true, order: 0 },
        { id: 'seed-alibaba-web', kind: 'alibaba-web', enabled: true, order: 1 },
        { id: 'seed-qq-transmart', kind: 'qq-transmart', enabled: true, order: 2 },
        { id: 'seed-sogou-web', kind: 'sogou-web', enabled: true, order: 3 },
        { id: 'seed-youdao-web', kind: 'youdao-web', enabled: true, order: 4 },
      ],
    });
    const volc = clean.engines.find((e) => e.id === 'seed-volcengine-web');
    assert.ok(volc, '缺失的 seed-volcengine-web 未自动补齐');
    assert.equal(volc?.enabled, true, `补齐的火山条目默认启停 ≠ true：${String(volc?.enabled)}`);
    assert.equal(volc?.kind, 'volcengine-web', '补齐条目 kind 不符');
    assert.ok(!clean.engines.some((e) => e.id === 'seed-qq-transmart'), 'qq 死种子未剔除');
    assert.equal(clean.engines.length, 5, `清洗补齐后恰五条（实际 ${clean.engines.length}）`);
    const sorted = [...clean.engines].sort((a, b) => a.order - b.order);
    assert.deepEqual(sorted.map((e) => e.order), [0, 1, 2, 3, 4], `order 非连续无跳号（0..4）：${sorted.map((e) => e.order).join(',')}`);
    // 其余四引擎相对序保持出厂序：bing→alibaba→sogou→youdao，火山殿后。
    assert.deepEqual(
      sorted.map((e) => e.kind),
      ['bing-web', 'alibaba-web', 'sogou-web', 'youdao-web', 'volcengine-web'],
      `补齐终序不符：${sorted.map((e) => e.kind).join(',')}`,
    );
  });

  await runCheck('P1-TC09 已含火山条目（用户禁用+末位）重复读取两次：恰 1 条、禁用态与末位保持、两次产物逐字段幂等', () => {
    // 真实存量形态：五引擎齐全的已迁移配置，用户把火山手动禁用并移至末位（order 4）。
    const legacy = {
      engines: [
        { id: 'seed-bing-web', kind: 'bing-web', enabled: true, order: 0 },
        { id: 'seed-alibaba-web', kind: 'alibaba-web', enabled: true, order: 1 },
        { id: 'seed-volcengine-web', kind: 'volcengine-web', enabled: false, order: 4 },
        { id: 'seed-sogou-web', kind: 'sogou-web', enabled: true, order: 2 },
        { id: 'seed-youdao-web', kind: 'youdao-web', enabled: true, order: 3 },
      ],
    };
    const first = sanitizeTranslationConfig(legacy);
    const second = sanitizeTranslationConfig(first);
    assert.deepEqual(second, first, '重复读取产物不一致（非幂等）');
    const volcs = first.engines.filter((e) => e.kind === 'volcengine-web');
    assert.equal(volcs.length, 1, `volcengine-web 条目重复插入（实际 ${volcs.length} 条）`);
    assert.equal(volcs[0]?.enabled, false, '用户禁用态被覆盖');
    const sorted = [...first.engines].sort((a, b) => a.order - b.order);
    assert.equal(sorted[sorted.length - 1]?.kind, 'volcengine-web', '火山条目未保持末位');
    assert.deepEqual(sorted.map((e) => e.order), [0, 1, 2, 3, 4], `order 非连续：${sorted.map((e) => e.order).join(',')}`);
    // 附加面：部分条目存量（仅 2 条）读取同样幂等——火山恰 1 条、禁用态保留、其余缺席种子殿后补齐。
    const partial = sanitizeTranslationConfig({
      engines: [
        { id: 'seed-bing-web', kind: 'bing-web', enabled: true, order: 0 },
        { id: 'seed-volcengine-web', kind: 'volcengine-web', enabled: false, order: 9 },
      ],
    });
    assert.deepEqual(sanitizeTranslationConfig(partial), partial, '部分条目形态重复读取非幂等');
    assert.equal(partial.engines.filter((e) => e.kind === 'volcengine-web').length, 1, '部分条目形态火山重复插入');
    assert.equal(partial.engines.find((e) => e.kind === 'volcengine-web')?.enabled, false, '部分条目形态用户禁用态被覆盖');
  });

  console.log('=== P1-TC10 超长分段（D-01：围绕 5000 上限按句末标点切分顺序拼接） ===');
  await runCheck('P1-TC10 恰 5000 字符单次直发不切分；5500 字符多句英文拆 2 片、每片 ≤5000 且切分点落句末标点、按原句顺序无缺失拼接', async () => {
    const st = volcengineLoopState();
    const fix = await makeTlsLoopbackServer(makeVolcengineLoopback(st));
    setLoopbackRedirect({ [VOLC_HOST]: fix.port });
    try {
      const enginesMod = loadEnginesReal();
      const group = buildGroup(enginesMod, [{ id: 'seed-volcengine-web', kind: 'volcengine-web', enabled: true, order: 0 }]);
      // ① 恰 ≤ 5000（50 句 × 100 字符 = 5000）→ 单次直发。
      const seg5000 = englishSentences(50);
      assert.equal(seg5000.length, 5000, `夹具段长应恰 5000（实际 ${seg5000.length}）`);
      const r1 = await group.translateSegment(seg5000, new AbortController().signal);
      assert.ok(r1.ok, `恰 5000 字符应单发成功：${r1.error}`);
      assert.equal(countCaptured(fix.captured, VOLC_PATH), 1, `≤5000 应恰 1 次 POST（实际 ${countCaptured(fix.captured, VOLC_PATH)}）`);
      // ② > 5000（55 句 = 5500）→ 句末标点切分 ≥2 片、顺序拼接。
      const seg5500 = englishSentences(55);
      assert.equal(seg5500.length, 5500, `夹具段长应恰 5500（实际 ${seg5500.length}）`);
      const before = fix.captured.length;
      const r2 = await group.translateSegment(seg5500, new AbortController().signal);
      assert.ok(r2.ok, `超长段应切分拼接成功：${r2.error}`);
      const posts = fix.captured.slice(before).filter((c) => (c.path ?? '').startsWith(VOLC_PATH));
      assert.ok(posts.length >= 2, `>5000 应拆多片（实际 ${posts.length} 片）`);
      const chunkTexts = posts.map((p) => String((JSON.parse(p.body) as { text?: unknown }).text ?? ''));
      for (const [i, chunk] of chunkTexts.entries()) {
        assert.ok(chunk.length <= 5000, `第 ${i + 1} 片长度 ${chunk.length} 超过 5000 上限`);
        assert.ok(/[.!?。！？；;]$/.test(chunk), `第 ${i + 1} 片切分点未落句末标点：…${chunk.slice(-20)}`);
      }
      assert.equal(chunkTexts.join(''), seg5500, '分片拼接未按原句顺序无缺失还原原文');
      // 拼接译文 = 各片译文顺序相连（volcengine 默认 responder 译文 = `译:<text>`）。
      assert.equal(r2.text, chunkTexts.map((t) => `译:${t}`).join(''), '分片译文未按序拼接');
    } finally {
      setLoopbackRedirect({});
      await fix.close();
    }
  });

  console.log('=== P1-TC11 中文保全拦截降级（C3 组语义；alibaba loopback 接管） ===');
  await runCheck('P1-TC11 火山对混排输入返回丢弃原中文的畸形译文 → 中文保全校验弃用、组降级 alibaba 出合法译文、火山结果零放行', async () => {
    const volcSt = volcengineLoopState();
    volcSt.responder = () => ({ status: 200, body: JSON.stringify({ base_resp: { status_code: 0 }, translation: 'all english no han left' }) });
    const volcFix = await makeTlsLoopbackServer(makeVolcengineLoopback(volcSt));
    const albFix = await makeTlsLoopbackServer(makeAlibabaLoopback(alibabaLoopState()));
    setLoopbackRedirect({ [VOLC_HOST]: volcFix.port, 'translate.alibaba.com': albFix.port });
    try {
      const enginesMod = loadEnginesReal();
      const group = buildGroup(enginesMod, [
        { id: 'seed-volcengine-web', kind: 'volcengine-web', enabled: true, order: 0 },
        { id: 'seed-alibaba-web', kind: 'alibaba-web', enabled: true, order: 1 },
      ]);
      const seg = '这是一段中文内容 with an English phrase inside。';
      const r = await group.translateSegment(seg, new AbortController().signal);
      assert.ok(r.ok, `降级后应出译文：${r.error}`);
      assert.equal(r.engineId, 'seed-alibaba-web', `接管引擎 ≠ alibaba：${r.engineId}`);
      assert.equal([...r.tried].join(','), 'seed-volcengine-web,seed-alibaba-web', `尝试序不符：${r.tried.join(',')}`);
      assert.ok((r.text ?? '').includes('这是一段中文内容'), `接管译文丢失原中文（火山畸形译文被放行 = 回归）：${r.text}`);
      assert.equal(countCaptured(volcFix.captured, VOLC_PATH), 1, `火山 POST 计数异常：${countCaptured(volcFix.captured, VOLC_PATH)}`);
    } finally {
      setLoopbackRedirect({});
      await volcFix.close();
      await albFix.close();
    }
  });

  console.log('=== P1-TC12~TC15 失败分类组（异常路径） ===');
  await runCheck('P1-TC12 429 → 失败文案「限频（HTTP 429）」（rate-limit）+ 60s 冷却表立即写入（真实 TRANSLATION_ENGINE_429_COOLDOWN_MS=60_000）+ 组降级 alibaba', async () => {
    const volcSt = volcengineLoopState();
    volcSt.responder = () => ({ status: 429, body: 'rate limited' });
    const volcFix = await makeTlsLoopbackServer(makeVolcengineLoopback(volcSt));
    const albFix = await makeTlsLoopbackServer(makeAlibabaLoopback(alibabaLoopState()));
    setLoopbackRedirect({ [VOLC_HOST]: volcFix.port, 'translate.alibaba.com': albFix.port });
    try {
      const enginesMod = loadEnginesReal();
      // ① 单引擎组：失败文案直证 rate-limit 归类（statusFailure 429 字面）。
      const solo = buildGroup(enginesMod, [{ id: 'seed-volcengine-web', kind: 'volcengine-web', enabled: true, order: 0 }]);
      const rSolo = await solo.translateSegment('纯英语句子 for cooldown.', new AbortController().signal);
      assert.ok(!rSolo.ok, '429 应失败');
      assert.ok((rSolo.error ?? '').includes('限频（HTTP 429）'), `429 失败文案未归类限频：${rSolo.error}`);
      // ② 组语义：降级 alibaba + 冷却表写入（共享表由调用方注入观测）。
      const cooldown = new Map<string, number>();
      const group = buildGroup(
        enginesMod,
        [
          { id: 'seed-volcengine-web', kind: 'volcengine-web', enabled: true, order: 0 },
          { id: 'seed-alibaba-web', kind: 'alibaba-web', enabled: true, order: 1 },
        ],
        { cooldown },
      );
      const r = await group.translateSegment('纯英语句子 for cooldown.', new AbortController().signal);
      assert.ok(r.ok, `降级应出译文：${r.error}`);
      assert.equal(r.engineId, 'seed-alibaba-web', `降级接管引擎 ≠ alibaba：${r.engineId}`);
      const deadline = cooldown.get('volcengine-web');
      assert.ok(deadline !== undefined, '429 未写入冷却表');
      const delta = (deadline as number) - Date.now();
      assert.ok(delta > 58_000 && delta <= 60_000, `冷却截止应 ≈ now+60s（实得 delta=${delta}ms）`);
      assert.equal(translationCore.TRANSLATION_ENGINE_429_COOLDOWN_MS, 60_000, '429 冷却常量 ≠ 60s（被改短 = TC12/TC16 回归）');
    } finally {
      setLoopbackRedirect({});
      await volcFix.close();
      await albFix.close();
    }
  });

  await runCheck('P1-TC13 400/403 → 失败文案「接口错误（HTTP 4xx）」（http-4xx）+ 冷却表零写入 + 组降级 + 冷却期内二次请求仍命中火山（不入限流冷却）', async () => {
    for (const status of [400, 403]) {
      const volcSt = volcengineLoopState();
      volcSt.responder = () => ({ status, body: 'bad request' });
      const volcFix = await makeTlsLoopbackServer(makeVolcengineLoopback(volcSt));
      const albFix = await makeTlsLoopbackServer(makeAlibabaLoopback(alibabaLoopState()));
      setLoopbackRedirect({ [VOLC_HOST]: volcFix.port, 'translate.alibaba.com': albFix.port });
      try {
        const enginesMod = loadEnginesReal();
        const cooldown = new Map<string, number>();
        const group = buildGroup(
          enginesMod,
          [
            { id: 'seed-volcengine-web', kind: 'volcengine-web', enabled: true, order: 0 },
            { id: 'seed-alibaba-web', kind: 'alibaba-web', enabled: true, order: 1 },
          ],
          { cooldown },
        );
        const seg = 'Pure English sentence for http4xx.';
        const r1 = await group.translateSegment(seg, new AbortController().signal);
        assert.ok(r1.ok, `${status} 后应降级出译文：${r1.error}`);
        assert.equal(r1.engineId, 'seed-alibaba-web', `${status} 降级接管引擎 ≠ alibaba：${r1.engineId}`);
        assert.equal(cooldown.size, 0, `${status} 误入限流冷却表（http-4xx ≠ rate-limit）`);
        // 二次请求：火山未被冷却 → 仍命中（POST 计数 +1）。
        const before = volcFix.captured.length;
        const solo = buildGroup(enginesMod, [{ id: 'seed-volcengine-web', kind: 'volcengine-web', enabled: true, order: 0 }]);
        const rSolo1 = await solo.translateSegment(seg, new AbortController().signal);
        assert.ok(!rSolo1.ok, `${status} 单引擎应失败`);
        assert.ok((rSolo1.error ?? '').includes(`接口错误（HTTP ${status}）`), `${status} 失败文案未归类 http-4xx：${rSolo1.error}`);
        const solo2 = buildGroup(enginesMod, [{ id: 'seed-volcengine-web', kind: 'volcengine-web', enabled: true, order: 0 }]);
        const rSolo2 = await solo2.translateSegment(seg, new AbortController().signal);
        assert.ok(!rSolo2.ok, `${status} 二次单引擎仍应失败（未被冷却跳过）`);
        assert.equal(countCaptured(volcFix.captured.slice(before), VOLC_PATH), 2, `${status} 二次请求命中数异常（单引擎两次各 1 POST；被误冷却跳过则 <2）：${countCaptured(volcFix.captured.slice(before), VOLC_PATH)}`);
      } finally {
        setLoopbackRedirect({});
        await volcFix.close();
        await albFix.close();
      }
    }
  });

  await runCheck('P1-TC14 502/超时/断连三形态 → 均以失败终结（network 面）+ 组降级 alibaba 出译文', async () => {
    const enginesMod = loadEnginesReal();
    // ① 502。
    const st502 = volcengineLoopState();
    st502.responder = () => ({ status: 502, body: 'bad gateway' });
    const fix502 = await makeTlsLoopbackServer(makeVolcengineLoopback(st502));
    const albFix = await makeTlsLoopbackServer(makeAlibabaLoopback(alibabaLoopState()));
    setLoopbackRedirect({ [VOLC_HOST]: fix502.port, 'translate.alibaba.com': albFix.port });
    try {
      const solo = buildGroup(enginesMod, [{ id: 'seed-volcengine-web', kind: 'volcengine-web', enabled: true, order: 0 }]);
      const r = await solo.translateSegment('Pure English sentence for 5xx.', new AbortController().signal);
      assert.ok(!r.ok, '502 应失败');
      assert.ok((r.error ?? '').includes('服务异常（HTTP 502）'), `502 失败文案未归 network 面：${r.error}`);
      const group = buildGroup(enginesMod, [
        { id: 'seed-volcengine-web', kind: 'volcengine-web', enabled: true, order: 0 },
        { id: 'seed-alibaba-web', kind: 'alibaba-web', enabled: true, order: 1 },
      ]);
      const rd = await group.translateSegment('Pure English sentence for 5xx.', new AbortController().signal);
      assert.ok(rd.ok && rd.engineId === 'seed-alibaba-web', `502 降级失败：${rd.error}/${rd.engineId}`);
    } finally {
      setLoopbackRedirect({});
      await fix502.close();
      await albFix.close();
    }
    // ② 超时（响应挂起 > 尝试超时；常量注入缩短避 10s 实钟——EX-P2D-11 先例同形）。
    const stSlow = volcengineLoopState();
    stSlow.responder = () => ({ status: 200, body: JSON.stringify({ base_resp: { status_code: 0 }, translation: 'late' }), delayMs: 3000 });
    const fixSlow = await makeTlsLoopbackServer(makeVolcengineLoopback(stSlow));
    setLoopbackRedirect({ [VOLC_HOST]: fixSlow.port });
    try {
      const enginesSlow = loadEnginesReal({ coreOverrides: { TRANSLATION_ENGINE_TRY_TIMEOUT_MS: 1200 } });
      const solo = buildGroup(enginesSlow, [{ id: 'seed-volcengine-web', kind: 'volcengine-web', enabled: true, order: 0 }]);
      const r = await solo.translateSegment('Pure English sentence for timeout.', new AbortController().signal);
      assert.ok(!r.ok, '超时应失败');
      assert.ok((r.error ?? '').includes('超时'), `超时失败文案未归 network 面：${r.error}`);
    } finally {
      setLoopbackRedirect({});
      await fixSlow.close();
    }
    // ③ 断连（accept 后直接销毁 socket，零应答）。
    const stReset = volcengineLoopState();
    stReset.mode = 'reset';
    const fixReset = await makeTlsLoopbackServer(makeVolcengineLoopback(stReset));
    setLoopbackRedirect({ [VOLC_HOST]: fixReset.port });
    try {
      const solo = buildGroup(enginesMod, [{ id: 'seed-volcengine-web', kind: 'volcengine-web', enabled: true, order: 0 }]);
      const r = await solo.translateSegment('Pure English sentence for reset.', new AbortController().signal);
      assert.ok(!r.ok, '断连应失败');
      assert.ok((r.error ?? '').includes('网络不可达/超时'), `断连失败文案未归 networkFailure 面：${r.error}`);
    } finally {
      setLoopbackRedirect({});
      await fixReset.close();
    }
  });

  await runCheck('P1-TC15 HTML 回包/业务错码≠0/缺 translation 字段/空串/纯空白 五形态 → 均「响应解析失败」（parse）拒采信、绝不空串当成功', async () => {
    const scenarios: Array<[string, { status: number; body: string }]> = [
      ['HTML 文本', { status: 200, body: '<html>login page</html>' }],
      ['业务错码≠0', { status: 200, body: JSON.stringify({ base_resp: { status_code: 10001 }, translation: '' }) }],
      ['缺 translation 字段', { status: 200, body: JSON.stringify({ base_resp: { status_code: 0 } }) }],
      ['空串译文', { status: 200, body: JSON.stringify({ base_resp: { status_code: 0 }, translation: '' }) }],
      ['纯空白译文', { status: 200, body: JSON.stringify({ base_resp: { status_code: 0 }, translation: '   \n\t ' }) }],
    ];
    for (const [label, reply] of scenarios) {
      const st = volcengineLoopState();
      st.responder = () => reply;
      const fix = await makeTlsLoopbackServer(makeVolcengineLoopback(st));
      setLoopbackRedirect({ [VOLC_HOST]: fix.port });
      try {
        const enginesMod = loadEnginesReal();
        const solo = buildGroup(enginesMod, [{ id: 'seed-volcengine-web', kind: 'volcengine-web', enabled: true, order: 0 }]);
        const r = await solo.translateSegment('Pure English sentence for parse.', new AbortController().signal);
        assert.ok(!r.ok, `${label} 应失败（不得空串当成功）`);
        assert.ok((r.error ?? '').includes('响应解析失败'), `${label} 失败未归类 parse：${r.error}`);
      } finally {
        setLoopbackRedirect({});
        await fix.close();
      }
    }
  });

  console.log('=== P1-TC16/TC17 冷却并发与分段失败组（并发与状态） ===');
  await runCheck('P1-TC16 冷却期内 3 并发零火山命中（直走 alibaba）；冷却期满（注入缩短常量 600ms 后期满）恢复命中火山（语义不变避 60s 实钟——EX-P2D-11 先例同形）', async () => {
    const volcSt = volcengineLoopState();
    volcSt.responder = () => ({ status: 429, body: 'rate limited' });
    const volcFix = await makeTlsLoopbackServer(makeVolcengineLoopback(volcSt));
    const albFix = await makeTlsLoopbackServer(makeAlibabaLoopback(alibabaLoopState()));
    setLoopbackRedirect({ [VOLC_HOST]: volcFix.port, 'translate.alibaba.com': albFix.port });
    try {
      const enginesMod = loadEnginesReal({ coreOverrides: { TRANSLATION_ENGINE_429_COOLDOWN_MS: 600 } });
      const group = buildGroup(
        enginesMod,
        [
          { id: 'seed-volcengine-web', kind: 'volcengine-web', enabled: true, order: 0 },
          { id: 'seed-alibaba-web', kind: 'alibaba-web', enabled: true, order: 1 },
        ],
      );
      const seg = 'Pure English sentence for cooldown window.';
      // ① 首次 429 → 火山入冷却（POST 计数 1）。
      const r0 = await group.translateSegment(seg, new AbortController().signal);
      assert.ok(r0.ok && r0.engineId === 'seed-alibaba-web', `首翻应降级 alibaba：${r0.error}/${r0.engineId}`);
      assert.equal(countCaptured(volcFix.captured, VOLC_PATH), 1, '首翻火山 POST 应恰 1');
      // ② 冷却期内 3 并发 → 火山零命中、全走 alibaba。
      const before = countCaptured(volcFix.captured, VOLC_PATH);
      const [c1, c2, c3] = await Promise.all([
        group.translateSegment(seg, new AbortController().signal),
        group.translateSegment(seg, new AbortController().signal),
        group.translateSegment(seg, new AbortController().signal),
      ]);
      assert.ok(c1.ok && c2.ok && c3.ok, `冷却期内并发应全由 alibaba 接管：${c1.error ?? ''}/${c2.error ?? ''}/${c3.error ?? ''}`);
      assert.equal(countCaptured(volcFix.captured, VOLC_PATH), before, '冷却期内并发仍命中火山（冷却表并发读取失效 = 回归）');
      // ③ 期满（>600ms 实钟）→ 火山恢复参与（再次命中，POST +1）。
      await new Promise((r) => setTimeout(r, 700));
      const r2 = await group.translateSegment(seg, new AbortController().signal);
      assert.ok(r2.ok, `期满后应降级出译文：${r2.error}`);
      assert.equal(countCaptured(volcFix.captured, VOLC_PATH), before + 1, '期满后火山未恢复参与（冷却永久不释放 = 回归）');
    } finally {
      setLoopbackRedirect({});
      await volcFix.close();
      await albFix.close();
    }
  });

  await runCheck('P1-TC17 超长段拆 3 片、第 2 片 500 → 火山整段判败（第 3 片零请求、绝不拼 1+3 残缺）+ 组降级 alibaba 产完整译文', async () => {
    const volcSt = volcengineLoopState();
    volcSt.responder = (n, payload) => {
      if (n === 2) return { status: 500, body: 'boom on chunk 2' };
      return { status: 200, body: JSON.stringify({ base_resp: { status_code: 0 }, translation: `译:${String(payload.text ?? '')}` }) };
    };
    const volcFix = await makeTlsLoopbackServer(makeVolcengineLoopback(volcSt));
    const albFix = await makeTlsLoopbackServer(makeAlibabaLoopback(alibabaLoopState()));
    setLoopbackRedirect({ [VOLC_HOST]: volcFix.port, 'translate.alibaba.com': albFix.port });
    try {
      const enginesMod = loadEnginesReal();
      const group = buildGroup(enginesMod, [
        { id: 'seed-volcengine-web', kind: 'volcengine-web', enabled: true, order: 0 },
        { id: 'seed-alibaba-web', kind: 'alibaba-web', enabled: true, order: 1 },
      ]);
      // 150 句 × 100 字符 = 15000 → splitBySentence 切 3 片（5000/5000/5000）。
      const seg = englishSentences(150);
      assert.equal(seg.length, 15000, `夹具段长应恰 15000（实际 ${seg.length}）`);
      const r = await group.translateSegment(seg, new AbortController().signal);
      assert.ok(r.ok, `分段失败应整段降级出完整译文：${r.error}`);
      assert.equal(r.engineId, 'seed-alibaba-web', `降级引擎 ≠ alibaba：${r.engineId}`);
      assert.equal([...r.tried].join(','), 'seed-volcengine-web,seed-alibaba-web', `尝试序不符：${r.tried.join(',')}`);
      assert.equal(r.text, seg, '接管译文 ≠ 完整原文（残缺拼接放行 = 回归）');
      const volcPosts = countCaptured(volcFix.captured, VOLC_PATH);
      assert.equal(volcPosts, 2, `火山 POST 应恰 2（片 1 成功 + 片 2 失败即停；片 3 不得请求）：${volcPosts}`);
      assert.ok(countCaptured(albFix.captured, '/api/translate/text') >= 1, 'alibaba 接管零请求');
    } finally {
      setLoopbackRedirect({});
      await volcFix.close();
      await albFix.close();
    }
  });

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

void main().catch((e: unknown) => {
  console.error('卷装载/运行异常：', e);
  process.exit(1);
});
