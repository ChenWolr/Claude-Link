// scripts/tdd-translate-source-hint-verify.ts
// C2「按段落类型给引擎正确的源语言提示」行为契约卷（2026-11-23 聊天页原型落地 + 翻译一律
// 译成中文批次；规格 = docs/plans/2026-11-23-chat-ui-parity-translation-zh/00-行为契约.md
// C2-1~C2-7、02-测试用例清单.md C2 节 32 条 + N1 定值钉）。
//
// 用例映射（check 计数，失败 exit 1）：
//   C2-N1..N5 不含汉字段五引擎请求源语言=N1 定值（qq='en' 回落非自动识别；loopback 真实适配器）
//   C2-N6..N8 含汉字段必应/阿里/腾讯沿用 en 提示（回归钉）
//   C2-N9 含汉字段只送到三引擎（bing 失败→阿里接管）     C2-N10 不含汉字段仍走五引擎降级链
//   C2-N11 两类段目标语言字段都保持简中（回归钉）        C2-N12 待翻原文逐字进入请求（回归钉）
//   C2-B1 汉字夹假名按含汉字处理                         C2-B2 单汉字混排段按含汉字处理
//   C2-B3 硬切后各片独立分类                             C2-B4 全角拉丁字母不算含汉字
//   C2-B5 汉字只在行内代码里也算含汉字（裁决维持原期望）  C2-B6 源语言提示字面集中在一张常量表（源码契约）
//   C2-B7 搜狗签名与表单源语言提示一致（联动钉）          C2-B8 非英语外语取值同英文段且钉 N1 定值
//   C2-E1 三引擎全败含汉字段失败不回落                   C2-E2 三引擎冷却含汉字段零请求直接失败
//   C2-E3 部分可用时在可用引擎内接管                     C2-E4 被跳过引擎不计入尝试数（3/5）
//   C2-E5 含汉字段失败不把两引擎拖入冷却                 C2-E6 重新翻译仍只在三引擎内重走
//   C2-E7 只启用两引擎时含汉字段零请求失败               C2-E8 只启用两引擎时不含汉字段照常送翻
//   C2-S1 粘性落在被排除引擎时含汉字段仍不送该引擎       C2-S2 同消息两类段引擎集合互不串扰
//   C2-S3 流式与迁移两路径含汉字段都只送三引擎           C2-S4 探测仍逐个请求五个引擎（C2-6 钉）
//   C2-PIN TRANSLATION_SOURCE_HINT 五个 noHan 定值钉（N1 真网复测后回填，防无意改动）
//   C2-M1 已知限制留证：qq noHan='en' 下纯假名等非英文不含汉字段按英文提示送翻（形态钉）
//
// 断言口径（出卷 §C2 约定）：「自动识别标记集合」= {字段缺席, 空串, 'auto', 'auto-detect'}（不区分
// 大小写），凡具体语言代码（en/ja/zh…）即红——具体字面由真网探测定值（C2-7），本卷另以 C2-PIN
// 表驱动钉住定值。qq-transmart 按回路裁决 2026-11-24 改表驱动定值钉口径（qq='en' 回落结论，
// 03 §0.3 裁决 12 方向）——C2-N3/C2-B8 对该引擎不再按「自动识别标记集合」断言、改钉 N1 定值，
// 其余四引擎口径不变。请求形态观测走 loopback 真实适配器（复用 tdd-engine-expansion-verify.ts 的五引擎
// 环回夹具手法：自签证书 + tls/https 垫片 + 出厂域定向重写，零外网出站）；引擎集合/跳过/粘性/冷却
// 观测走服务边界传输替身（照 tdd-translate-zh-skip-verify.ts 的 loadService：整模块 vm 装载 +
// __setTranslationTransportForTest 短路真实 HTTP）；C2-B6 为源码契约。
//
// RED 留证：对未实现查表/跳过的当前代码首跑——五引擎仍写死 en，N1..N5/B8 红（en 不属自动识别
// 标记集合）；B2/E1/E2/E4/E7/S1 红（含汉字段被送进搜狗/有道）；B6 红（装配点仍是字符串字面）。
// N6..N8/N9/N10/B3/B4/B5/B7/E3/E5/E6/E8/S2..S4 为回归钉/双侧同形面，首跑绿属预期。
// 运行：npx tsx scripts/tdd-translate-source-hint-verify.ts（登记 scripts/selftest-static-list.txt 尾部）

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
import { IPC_CHANNELS } from '../src/shared/constants';
import type {
  TranslationProbeResult,
  TranslationStartResult,
  TranslationStateView,
  TranslationTarget,
} from '../src/shared/translation-core';

const repoRoot = path.resolve(__dirname, '..');
const read = (rel: string): string => fs.readFileSync(path.join(repoRoot, rel), 'utf8');
const serviceSrc = read('src/main/modules/translation-service.ts');
const enginesSrc = read('src/main/modules/translation-engines.ts');
const { hasHanChars } = translationCore;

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

// ── 自动识别标记集合（出卷 §C2 口径：缺席/空串/auto/auto-detect，不区分大小写） ──

function isAutoDetectLiteral(value: string | undefined): boolean {
  if (value === undefined || value === '') return true;
  return value.toLowerCase() === 'auto' || value.toLowerCase() === 'auto-detect';
}

function assertAutoDetect(value: string | undefined, label: string): void {
  assert.ok(
    isAutoDetectLiteral(value),
    `${label}：源语言提示 ${JSON.stringify(value)} 不属自动识别标记集合（具体语言代码即红）`,
  );
}

// ══════════════════════ 第一半：loopback 真实适配器（请求形态观测） ══════════════════════
// 夹具手法复用 tdd-engine-expansion-verify.ts：自签证书（测试专用非敏感）内嵌 PEM、
// node:tls.connect / node:https.request 环回目标注入 CA、出厂域 → 环回端口定向重写（零外网出站）。

const C2_TEST_CERT = [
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

const C2_TEST_KEY = [
  '-----BEGIN PRIVATE KEY-----',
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
  '-----END PRIVATE KEY-----',
].join('\n');

/** node:tls 垫片：环回 TLS 目标注入测试 CA。 */
const c2TlsShim: typeof tls = (() => {
  const real = require('node:tls') as typeof tls;
  const shim = { ...real } as typeof tls;
  (shim as { connect: unknown }).connect = (...args: unknown[]) => {
    const opts = args[0];
    if (opts && typeof opts === 'object' && !Array.isArray(opts)) {
      (opts as Record<string, unknown>).ca = [C2_TEST_CERT];
    }
    return (real.connect as (...a: unknown[]) => tls.TLSSocket)(...(args as Parameters<typeof real.connect>));
  };
  return shim as unknown as typeof tls;
})();

/** node:https 垫片：环回 hostname 注入 CA + 出厂域 → 环回端口定向重写（零外网出站）。 */
const c2RedirectState: { map: Map<string, number> } = { map: new Map() };
const c2HttpsShim: typeof https = (() => {
  const real = require('node:https') as typeof https;
  const loopback = new Set(['127.0.0.1', 'localhost', '::1']);
  const shim = { ...real } as typeof https;
  (shim as { request: unknown }).request = (...args: unknown[]) => {
    const first = args[0];
    if (typeof first === 'object' && first !== null && !(first instanceof URL)) {
      const opts = first as { hostname?: unknown; port?: unknown; ca?: unknown };
      const host = String(opts.hostname ?? '');
      const targetPort = c2RedirectState.map.get(host);
      if (targetPort !== undefined) {
        opts.hostname = '127.0.0.1';
        opts.port = String(targetPort);
      }
      if (loopback.has(String(opts.hostname ?? '')) && opts.ca === undefined) {
        opts.ca = [C2_TEST_CERT];
      }
    }
    return (real.request as (...a: unknown[]) => http.ClientRequest)(...(args as Parameters<typeof real.request>));
  };
  return shim as unknown as typeof https;
})();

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

/** 装载一份全新 translation-engines（真实传输路径形态：环回 TLS 夹具可达；禁 transport 覆盖）。 */
function loadEnginesReal(): Record<string, unknown> {
  const enginesRequire = (spec: string): unknown => {
    switch (spec) {
      case 'node:crypto':
        return require('node:crypto');
      case 'node:https':
        return c2HttpsShim;
      case 'node:http':
        return require('node:http');
      case 'node:tls':
        return c2TlsShim;
      case 'electron':
        return { session: { defaultSession: { resolveProxy: async () => 'DIRECT' } } };
      case '../utils/logger':
        return { logger: { warn: () => {}, error: () => {}, info: () => {}, debug: () => {} } };
      case '../../shared/translation-core':
        return translationCore;
      default:
        throw new Error(`C2 卷 engines require 垫片未映射的模块：${spec}（隔离哨兵）`);
    }
  };
  return runInVm(transpile(enginesSrc), { process: { env: {} } }, enginesRequire);
}

interface TlsLoopbackCapture {
  path: string | undefined;
  body: string;
  headers: http.IncomingHttpHeaders;
}

async function makeTlsLoopbackServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse, body: string) => void,
): Promise<{ port: number; captured: TlsLoopbackCapture[]; close(): Promise<void> }> {
  const captured: TlsLoopbackCapture[] = [];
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
  const server = tls.createServer({ key: C2_TEST_KEY, cert: C2_TEST_CERT }, (socket) => {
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
    captured,
    close: () => {
      for (const s of rawSockets) s.destroy();
      (server as net.Server & { closeIdleConnections?: () => void }).closeIdleConnections?.();
      return new Promise<void>((r) => server.close(() => r())).then(() => new Promise<void>((r2) => httpApp.close(() => r2())));
    },
  };
}

// ── 五引擎环回应答器（echo 形态：译文 = 出站请求里的源文本；只观测请求形态） ──

/** bing 现行数组形态会话页（IG/key=数组[0] 时间戳位/token=数组[1]/data-iid）。 */
const BING_ARRAY_PAGE = [
  '<!DOCTYPE html><html><head><script>',
  'var IG="IG-C2-ARRAY";',
  'var params_AbusePreventionHelper = [1795334774715,"tok-c2-arr","key-c2-legacy",0,1];',
  '</script></head><body>',
  '<div id="tta_outGDCont" data-iid="translator.504633"></div>',
  '</body></html>',
].join('\n');

function multipartFieldValue(body: string, field: string): string {
  const m = new RegExp(`name="${field}"\\r\\n\\r\\n([\\s\\S]*?)\\r\\n(?=--)`).exec(body);
  return m?.[1] ?? '';
}

/** youdao 侧加密（夹具应答用）：AES-128-CBC、key/iv = md5 摘要 16 字节（与适配器派生式同形）。 */
function youdaoEncrypt(plain: string, aesKey: string, aesIv: string): string {
  const c = require('node:crypto') as typeof import('node:crypto');
  const key = c.createHash('md5').update(aesKey, 'utf8').digest().subarray(0, 16);
  const iv = c.createHash('md5').update(aesIv, 'utf8').digest().subarray(0, 16);
  const cipher = c.createCipheriv('aes-128-cbc', key, iv);
  return Buffer.concat([cipher.update(Buffer.from(plain, 'utf8')), cipher.final()]).toString('base64url');
}

const YOUDAO_PAGE_HTML =
  '<html><head><script src="https://shared.ydstatic.com/dict/translation-website/2.0.42/js/app.e1f4c9.js"></script></head>'
  + '<body><div id="youdao-c2"></div></body></html>';
const YOUDAO_JS_REFRESH_FORMS =
  'var m;(function(){const o="webfanyi-key-getter-2025",a="c2JsDefaultKey";})();'
  + 'var b=1,decodeKey:"c2-js-decode-key",decodeIv:"c2-js-decode-iv",c=2;';

type LoopHandler = (req: http.IncomingMessage, res: http.ServerResponse, body: string) => void;

function replyJson(res: http.ServerResponse, status: number, body: string): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(body);
}

function makeBingLoopback(): LoopHandler {
  return (req, res, body) => {
    if (req.url?.startsWith('/translator')) {
      res.writeHead(200, { 'Content-Type': 'text/html', 'Set-Cookie': ['MUID=c2-bing; Path=/'] });
      res.end(BING_ARRAY_PAGE);
      return;
    }
    if (req.url?.startsWith('/ttranslatev3')) {
      const form = Object.fromEntries(new URLSearchParams(body));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify([{ translations: [{ text: form.text ?? '' }] }]));
      return;
    }
    res.writeHead(404);
    res.end('nf');
  };
}

function makeAlibabaLoopback(): LoopHandler {
  return (req, res, body) => {
    if (req.url === '/' || req.url === '' || req.url === undefined) {
      res.writeHead(200, { 'Content-Type': 'text/html', 'Set-Cookie': 'c2alb=warm; Path=/' });
      res.end('<html>warm</html>');
      return;
    }
    if (req.url?.startsWith('/api/translate/csrftoken')) {
      replyJson(res, 200, JSON.stringify({ headerName: 'x-csrf-token', token: 'tok-c2-csrf' }));
      return;
    }
    if (req.url?.startsWith('/api/translate/text')) {
      replyJson(res, 200, JSON.stringify({ success: true, data: { translateText: multipartFieldValue(body, 'query') } }));
      return;
    }
    res.writeHead(404);
    res.end('nf');
  };
}

function makeQqLoopback(): LoopHandler {
  return (req, res, body) => {
    if (req.url === '/' || req.url === '' || req.url === undefined) {
      res.writeHead(200, { 'Content-Type': 'text/html', 'Set-Cookie': 'c2qq=warm; Path=/' });
      res.end('<html>warm</html>');
      return;
    }
    if (req.url?.startsWith('/api/imt')) {
      let parsed: { header?: { fn?: unknown }; text?: unknown; source?: { text_list?: unknown } };
      try {
        parsed = JSON.parse(body) as typeof parsed;
      } catch {
        res.writeHead(400);
        res.end('bad json');
        return;
      }
      if (parsed.header?.fn === 'text_analysis') {
        const text = typeof parsed.text === 'string' ? parsed.text : '';
        replyJson(res, 200, JSON.stringify({ text, sentence_list: [{ start: 0, len: text.length }] }));
        return;
      }
      if (parsed.header?.fn === 'auto_translation') {
        const list = Array.isArray(parsed.source?.text_list) ? (parsed.source.text_list as string[]) : [];
        replyJson(res, 200, JSON.stringify({ ret_code: 'succ', auto_translation: list }));
        return;
      }
      res.writeHead(400);
      res.end('unknown fn');
      return;
    }
    res.writeHead(404);
    res.end('nf');
  };
}

function makeSogouLoopback(): LoopHandler {
  return (req, res, body) => {
    if (req.url?.startsWith('/text')) {
      res.writeHead(200, { 'Content-Type': 'text/html', 'Set-Cookie': 'c2sg=warm; Path=/' });
      res.end('<html>warm</html>');
      return;
    }
    if (req.url?.startsWith('/api/transpc/text/result')) {
      const form = Object.fromEntries(new URLSearchParams(body));
      replyJson(res, 200, JSON.stringify({ status: 0, errorCode: 0, data: { translate: { dit: form.text ?? '' } } }));
      return;
    }
    res.writeHead(404);
    res.end('nf');
  };
}

function makeYoudaoLoopback(): LoopHandler {
  return (req, res, body) => {
    if (req.url === '/' || req.url === '' || req.url === undefined) {
      res.writeHead(200, { 'Content-Type': 'text/html', 'Set-Cookie': 'c2yd=warm; Path=/' });
      res.end(YOUDAO_PAGE_HTML);
      return;
    }
    if (req.url?.startsWith('/dict/translation-website/')) {
      res.writeHead(200, { 'Content-Type': 'application/javascript' });
      res.end(YOUDAO_JS_REFRESH_FORMS);
      return;
    }
    if (req.url?.startsWith('/webtranslate/key')) {
      replyJson(res, 200, JSON.stringify({ data: { secretKey: 'c2-secret-key', aesKey: 'c2-aes-key', aesIv: 'c2-aes-iv' } }));
      return;
    }
    if (req.url?.startsWith('/webtranslate')) {
      const form = Object.fromEntries(new URLSearchParams(body));
      replyJson(res, 200, youdaoEncrypt(JSON.stringify({ translateResult: [[{ tgt: form.i ?? '' }]] }), 'c2-aes-key', 'c2-aes-iv'));
      return;
    }
    res.writeHead(404);
    res.end('nf');
  };
}

type EngineKind5 = 'bing-web' | 'alibaba-web' | 'qq-transmart' | 'sogou-web' | 'youdao-web';
const FIVE_KINDS: EngineKind5[] = ['bing-web', 'alibaba-web', 'qq-transmart', 'sogou-web', 'youdao-web'];

/** 各引擎出站恒定出厂域 → 环回端口定向重写映射（bing 除外——endpoint 直环回）。 */
const ENGINE_REDIRECT_HOSTS: Record<Exclude<EngineKind5, 'bing-web'>, string[]> = {
  'alibaba-web': ['translate.alibaba.com'],
  'qq-transmart': ['transmart.qq.com'],
  'sogou-web': ['fanyi.sogou.com'],
  'youdao-web': ['fanyi.youdao.com', 'dict.youdao.com', 'shared.ydstatic.com'],
};

interface DriveResult {
  ok: boolean;
  text?: string;
  error?: string;
  captured: TlsLoopbackCapture[];
}

/** 单引擎环回驱动：起服务器 → 定向重写 → 全新装载模块 → translateSegment → finally 复原。 */
async function driveEngine(kind: EngineKind5, segment: string): Promise<DriveResult> {
  const handler: LoopHandler =
    kind === 'bing-web' ? makeBingLoopback()
      : kind === 'alibaba-web' ? makeAlibabaLoopback()
        : kind === 'qq-transmart' ? makeQqLoopback()
          : kind === 'sogou-web' ? makeSogouLoopback()
            : makeYoudaoLoopback();
  const fix = await makeTlsLoopbackServer(handler);
  if (kind !== 'bing-web') {
    const hosts = ENGINE_REDIRECT_HOSTS[kind];
    for (const h of hosts) c2RedirectState.map.set(h, fix.port);
  }
  try {
    const enginesMod = loadEnginesReal();
    const group = (
      enginesMod as { createWebMtEngineGroup: (c: unknown) => { translateSegment: (s: string, sig: AbortSignal) => Promise<{ ok: boolean; text?: string; error?: string }> } }
    ).createWebMtEngineGroup({
      engines: [kind === 'bing-web'
        ? { id: 'c2-bing', kind, enabled: true, order: 0, endpoint: `127.0.0.1:${fix.port}` }
        : { id: `c2-${kind}`, kind, enabled: true, order: 0 }],
    });
    const r = await group.translateSegment(segment, new AbortController().signal);
    return { ...r, captured: fix.captured };
  } finally {
    if (kind !== 'bing-web') {
      for (const h of ENGINE_REDIRECT_HOSTS[kind as Exclude<EngineKind5, 'bing-web'>]) c2RedirectState.map.delete(h);
    }
    await fix.close();
  }
}

/** 源语言提示抽取（各引擎协议字段；undefined = 字段缺席，按自动识别标记集合口径处理）。 */
function capturedSourceHint(kind: EngineKind5, captured: TlsLoopbackCapture[]): { value: string | undefined; where: string } {
  if (kind === 'bing-web') {
    const post = captured.find((c) => (c.path ?? '').startsWith('/ttranslatev3'));
    const form = post ? Object.fromEntries(new URLSearchParams(post.body)) : {};
    return { value: form.fromLang, where: 'ttranslatev3 表单 fromLang' };
  }
  if (kind === 'alibaba-web') {
    const post = captured.find((c) => (c.path ?? '').startsWith('/api/translate/text'));
    return { value: post ? multipartFieldValue(post.body, 'srcLang') : undefined, where: 'multipart 字段 srcLang' };
  }
  if (kind === 'qq-transmart') {
    const posts = captured.filter((c) => (c.path ?? '').startsWith('/api/imt'));
    for (const p of posts) {
      try {
        const parsed = JSON.parse(p.body) as { header?: { fn?: string }; source?: { lang?: unknown } };
        if (parsed.header?.fn === 'auto_translation') {
          return { value: typeof parsed.source?.lang === 'string' ? parsed.source.lang : undefined, where: 'auto_translation source.lang' };
        }
      } catch { /* 跳过非 JSON 帧 */ }
    }
    return { value: undefined, where: 'auto_translation source.lang' };
  }
  if (kind === 'sogou-web') {
    const post = captured.find((c) => (c.path ?? '').startsWith('/api/transpc/text/result'));
    const form = post ? Object.fromEntries(new URLSearchParams(post.body)) : {};
    return { value: form.from, where: 'result 表单 from' };
  }
  const post = captured.find((c) => (c.path ?? '').startsWith('/webtranslate') && !(c.path ?? '').startsWith('/webtranslate/key'));
  const form = post ? Object.fromEntries(new URLSearchParams(post.body)) : {};
  return { value: form.from, where: 'webtranslate 表单 from' };
}

/** 目标语言字段抽取（回归钉 C2-N11 用；与源语言字段同请求帧取）。 */
function capturedTargetLang(kind: EngineKind5, captured: TlsLoopbackCapture[]): string | undefined {
  if (kind === 'bing-web') {
    const post = captured.find((c) => (c.path ?? '').startsWith('/ttranslatev3'));
    return post ? Object.fromEntries(new URLSearchParams(post.body)).to : undefined;
  }
  if (kind === 'alibaba-web') {
    const post = captured.find((c) => (c.path ?? '').startsWith('/api/translate/text'));
    return post ? multipartFieldValue(post.body, 'tgtLang') : undefined;
  }
  if (kind === 'qq-transmart') {
    const posts = captured.filter((c) => (c.path ?? '').startsWith('/api/imt'));
    for (const p of posts) {
      try {
        const parsed = JSON.parse(p.body) as { header?: { fn?: string }; target?: { lang?: unknown } };
        if (parsed.header?.fn === 'auto_translation') {
          return typeof parsed.target?.lang === 'string' ? parsed.target.lang : undefined;
        }
      } catch { /* 跳过 */ }
    }
    return undefined;
  }
  if (kind === 'sogou-web') {
    const post = captured.find((c) => (c.path ?? '').startsWith('/api/transpc/text/result'));
    return post ? Object.fromEntries(new URLSearchParams(post.body)).to : undefined;
  }
  const post = captured.find((c) => (c.path ?? '').startsWith('/webtranslate') && !(c.path ?? '').startsWith('/webtranslate/key'));
  return post ? Object.fromEntries(new URLSearchParams(post.body)).to : undefined;
}

/** 请求原文抽取（C2-N12 逐字保全钉）。 */
function capturedRequestText(kind: EngineKind5, captured: TlsLoopbackCapture[]): string | undefined {
  if (kind === 'bing-web') {
    const post = captured.find((c) => (c.path ?? '').startsWith('/ttranslatev3'));
    return post ? Object.fromEntries(new URLSearchParams(post.body)).text : undefined;
  }
  if (kind === 'alibaba-web') {
    const post = captured.find((c) => (c.path ?? '').startsWith('/api/translate/text'));
    return post ? multipartFieldValue(post.body, 'query') : undefined;
  }
  if (kind === 'qq-transmart') {
    const posts = captured.filter((c) => (c.path ?? '').startsWith('/api/imt'));
    for (const p of posts) {
      try {
        const parsed = JSON.parse(p.body) as { header?: { fn?: string }; source?: { text_list?: unknown } };
        if (parsed.header?.fn === 'auto_translation') {
          const list = Array.isArray(parsed.source?.text_list) ? (parsed.source.text_list as string[]) : [];
          const inner = [...list];
          if (inner[0] === '') inner.shift();
          if (inner[inner.length - 1] === '') inner.pop();
          return inner.join('');
        }
      } catch { /* 跳过 */ }
    }
    return undefined;
  }
  if (kind === 'sogou-web') {
    const post = captured.find((c) => (c.path ?? '').startsWith('/api/transpc/text/result'));
    return post ? Object.fromEntries(new URLSearchParams(post.body)).text : undefined;
  }
  const post = captured.find((c) => (c.path ?? '').startsWith('/webtranslate') && !(c.path ?? '').startsWith('/webtranslate/key'));
  return post ? Object.fromEntries(new URLSearchParams(post.body)).i : undefined;
}

// ── 固定样本 ──
const F_SEG = 'The config file is optional and the server will start on port three thousand.';
const H_SEG = '先运行 npm install 安装依赖，然后执行 npm run dev 启动开发服务器。The config file is optional.';
const SOURCE_HINT_WHERE: Record<EngineKind5, string> = {
  'bing-web': 'ttranslatev3 表单 fromLang',
  'alibaba-web': 'multipart 字段 srcLang',
  'qq-transmart': 'auto_translation source.lang',
  'sogou-web': 'result 表单 from',
  'youdao-web': 'webtranslate 表单 from',
};

/** N1 真网复测定值（2026-11-24；以重测为准）——五个引擎 noHan 定值，PIN/N3/B8/M1 共用。
 *  qq-transmart = 候选耗尽回落 'en'（'auto' 俄文确定性 ret_code≠succ / 'en' 纯假名日文原样返回），
 *  非自动识别形态——回路裁决 2026-11-24：C2-N3/C2-B8 改表驱动定值钉口径（03 §0.3 裁决 12 方向）。 */
const N1_PINNED_NOHAN: Record<EngineKind5, string> = {
  'bing-web': 'auto-detect',
  'alibaba-web': 'auto',
  'qq-transmart': 'en',
  'sogou-web': 'auto',
  'youdao-web': 'AUTO',
};

// ══════════════════════ 第二半：服务边界（传输替身：引擎集合/跳过/粘性/冷却观测） ══════════════════════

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

type Responder = (kind: string, segment: string) => string | { ok: false; error: string } | undefined;

function makeAutoTransport(responder?: Responder): TransportCtl {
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

interface ConfigStub {
  apiKey: string;
  apiBaseUrl: string;
  translation?: unknown;
}

interface ServiceExports {
  startTranslation(sessionId: string, target: TranslationTarget, sourceText: string): Promise<TranslationStartResult>;
  stopTranslation(translationId: string): boolean;
  retryTranslation(translationId: string): boolean;
  getTranslationStates(sessionId: string): TranslationStateView[];
  probeEngines(apply: boolean): Promise<TranslationProbeResult>;
  __setTranslationTransportForTest(transport: Transport | null): void;
}

interface LoadedService {
  mod: ServiceExports;
  calls: EngineCall[];
  pushes: Array<{ channel: string; payload: { kind: string; translationId: string } }>;
}

function loadService(opts: { config?: Partial<ConfigStub>; manual?: TransportCtl } = {}): LoadedService {
  const config: ConfigStub = { apiKey: '', apiBaseUrl: '', ...opts.config };
  const fakeProcess = { env: {} as Record<string, string | undefined> };
  const fakeElectron = { session: { defaultSession: { resolveProxy: async () => 'DIRECT' } } };
  const pushes: LoadedService['pushes'] = [];
  const configStub = { getConfig: () => config, saveConfig: () => config };
  const loggerStub = { logger: { warn: () => {}, error: () => {}, info: () => {}, debug: () => {} } };
  const pushBusStub = {
    pushToMainWindow: (channel: string, payload: unknown) =>
      pushes.push({ channel, payload: payload as LoadedService['pushes'][number]['payload'] }),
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
        return fakeElectron;
      case '../utils/logger':
        return loggerStub;
      case '../../shared/translation-core':
        return translationCore;
      default:
        throw new Error(`C2 卷 engines require 垫片未映射的模块：${spec}`);
    }
  };
  const enginesMod = runInVm(transpile(enginesSrc), { process: fakeProcess }, enginesRequire);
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
        throw new Error(`C2 卷 service require 垫片未映射的模块：${spec}（隔离哨兵）`);
    }
  };
  const mod = runInVm(transpile(serviceSrc), { process: fakeProcess }, serviceRequire) as unknown as ServiceExports;
  const ctl = opts.manual ?? makeAutoTransport();
  mod.__setTranslationTransportForTest(ctl.transport);
  return { mod, calls: ctl.calls, pushes };
}

async function waitFor(fn: () => boolean, timeoutMs = 4000, label = ''): Promise<void> {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > timeoutMs) throw new Error(`waitFor 超时(${timeoutMs}): ${label}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

const SID = 'sess-c2';

function firstStatus(loaded: LoadedService, sessionId: string): string | undefined {
  return loaded.mod.getTranslationStates(sessionId)[0]?.status;
}

/** 该段文本的请求引擎序列（按到达顺序过滤）。 */
function kindsFor(calls: EngineCall[], segment: string): string[] {
  return calls.filter((c) => c.segment === segment).map((c) => c.engineKind);
}

const THREE: EngineKind5[] = ['bing-web', 'alibaba-web', 'qq-transmart'];
/** 同集的 string 形态（替身应答器按 kind: string 分流用——Set<string>.has 无型参窄化问题）。 */
const THREE_IDS: ReadonlySet<string> = new Set<string>(THREE);

/** 「三引擎失败、两引擎成功」应答器（含汉字段：三引擎内耗尽失败；不含汉字段：降级到搜狗成功）。 */
const failThreeResponder: Responder = (kind) => {
  if (THREE_IDS.has(kind)) return { ok: false, error: '引擎不可达' };
  return `${kind}→ok`;
};

async function main(): Promise<void> {
  console.log('=== C2 按段落类型给引擎源语言提示（请求形态 + 服务边界 + 源码契约） ===');

  // ── N 组（正常；loopback 请求形态 + 服务边界） ──
  console.log('=== N 组（正常） ===');

  await runCheck('C2-N1 不含汉字的段：必应请求声明自动识别（loopback 真实适配器，ttranslatev3 fromLang ∈ 自动识别标记集合）', async () => {
    const r = await driveEngine('bing-web', F_SEG);
    assert.ok(r.ok, `N1：环回全链应出译文：${r.error}`);
    const { value, where } = capturedSourceHint('bing-web', r.captured);
    assertAutoDetect(value, `N1（${where}）`);
  });

  await runCheck('C2-N2 不含汉字的段：阿里请求声明自动识别（multipart srcLang ∈ 自动识别标记集合）', async () => {
    const r = await driveEngine('alibaba-web', F_SEG);
    assert.ok(r.ok, `N2：环回全链应出译文：${r.error}`);
    const { value, where } = capturedSourceHint('alibaba-web', r.captured);
    assertAutoDetect(value, `N2（${where}）`);
  });

  await runCheck('C2-N3 不含汉字的段：腾讯请求源语言=N1 真网复测定值（表驱动钉：source.lang === \'en\'；qq=\'en\' 为候选耗尽回落结论，非自动识别形态——回路裁决 2026-11-24，03 §0.3 裁决 12 方向）', async () => {
    const r = await driveEngine('qq-transmart', F_SEG);
    assert.ok(r.ok, `N3：环回全链应出译文：${r.error}`);
    const { value, where } = capturedSourceHint('qq-transmart', r.captured);
    assert.equal(
      value,
      N1_PINNED_NOHAN['qq-transmart'],
      `N3（${where}）：源语言 ≠ N1 定值 'en'（${JSON.stringify(value)}）——表驱动定值钉口径（回路裁决 2026-11-24）`,
    );
  });

  await runCheck('C2-N4 不含汉字的段：搜狗请求声明自动识别（result 表单 from ∈ 自动识别标记集合）', async () => {
    const r = await driveEngine('sogou-web', F_SEG);
    assert.ok(r.ok, `N4：环回全链应出译文：${r.error}`);
    const { value, where } = capturedSourceHint('sogou-web', r.captured);
    assertAutoDetect(value, `N4（${where}）`);
  });

  await runCheck('C2-N5 不含汉字的段：有道请求声明自动识别（webtranslate 表单 from ∈ 自动识别标记集合）', async () => {
    const r = await driveEngine('youdao-web', F_SEG);
    assert.ok(r.ok, `N5：环回全链应出译文：${r.error}`);
    const { value, where } = capturedSourceHint('youdao-web', r.captured);
    assertAutoDetect(value, `N5（${where}）`);
  });

  await runCheck('C2-N6 含汉字的段：必应沿用按英语处理的提示（回归钉：fromLang === \'en\'）', async () => {
    const r = await driveEngine('bing-web', H_SEG);
    assert.ok(r.ok, `N6：环回全链应出译文：${r.error}`);
    const { value } = capturedSourceHint('bing-web', r.captured);
    assert.equal(value, 'en', `N6：fromLang ≠ 'en'（${JSON.stringify(value)}）`);
  });

  await runCheck('C2-N7 含汉字的段：阿里沿用按英语处理的提示（回归钉：srcLang === \'en\'）', async () => {
    const r = await driveEngine('alibaba-web', H_SEG);
    assert.ok(r.ok, `N7：环回全链应出译文：${r.error}`);
    const { value } = capturedSourceHint('alibaba-web', r.captured);
    assert.equal(value, 'en', `N7：srcLang ≠ 'en'（${JSON.stringify(value)}）`);
  });

  await runCheck('C2-N8 含汉字的段：腾讯沿用按英语处理的提示（回归钉：source.lang === \'en\'）', async () => {
    const r = await driveEngine('qq-transmart', H_SEG);
    assert.ok(r.ok, `N8：环回全链应出译文：${r.error}`);
    const { value } = capturedSourceHint('qq-transmart', r.captured);
    assert.equal(value, 'en', `N8：source.lang ≠ 'en'（${JSON.stringify(value)}）`);
  });

  await runCheck('C2-N9 含汉字的段只送到三引擎（替身 bing 失败其余成功：请求序列恰 [bing-web, alibaba-web]；done；译文为阿里应答）', async () => {
    // C3 落地夹具同步（编排器扩圈批准 2026-11-24）：H 段应答回显原文（汉字数相等不触发中文保全校验），
    // 断言语义不变（译文 = 接管引擎的应答）。
    const loaded = loadService({ manual: makeAutoTransport((kind, seg) => (kind === 'bing-web' ? { ok: false, error: '引擎不可达' } : (hasHanChars(seg) ? seg : `${kind}→ok`))) });
    const r = await loaded.mod.startTranslation(SID, { kind: 'message', messageId: 'm9' }, H_SEG);
    assert.ok(r.ok, 'N9：START 被拒');
    await waitFor(() => firstStatus(loaded, SID) === 'done', 4000, 'N9：未完成');
    assert.equal(kindsFor(loaded.calls, H_SEG).join(','), 'bing-web,alibaba-web', `N9：请求序列不符（${kindsFor(loaded.calls, H_SEG).join(',')}）`);
    const st = loaded.mod.getTranslationStates(SID)[0];
    assert.equal(st?.status, 'done', 'N9：status ≠ done');
    assert.strictEqual(st?.segments[0]?.translated, H_SEG, 'N9：译文 ≠ alibaba 应答');
  });

  await runCheck('C2-N10 不含汉字的段仍走五引擎降级链（回归钉：前三+搜狗失败、有道成功 → 序列恰五引擎全序；done）', async () => {
    const loaded = loadService({
      manual: makeAutoTransport((kind) => (kind === 'youdao-web' ? `${kind}→ok` : { ok: false, error: '引擎不可达' })),
    });
    const r = await loaded.mod.startTranslation(SID, { kind: 'message', messageId: 'm10' }, F_SEG);
    assert.ok(r.ok, 'N10：START 被拒');
    await waitFor(() => firstStatus(loaded, SID) === 'done', 4000, 'N10：未完成');
    assert.equal(kindsFor(loaded.calls, F_SEG).join(','), FIVE_KINDS.join(','), `N10：请求序列不符（${kindsFor(loaded.calls, F_SEG).join(',')}）`);
    const st = loaded.mod.getTranslationStates(SID)[0];
    assert.equal(st?.status, 'done', 'N10：status ≠ done');
    assert.strictEqual(st?.segments[0]?.translated, 'youdao-web→ok', 'N10：译文 ≠ 有道应答');
  });

  await runCheck('C2-N11 两类段的目标语言字段都保持简体中文（回归钉：bing to=zh-Hans / 阿里 tgtLang=zh / 腾讯 target.lang=zh / 搜狗、有道 to=zh-CHS；H 段只跑三引擎）', async () => {
    const expectTarget: Record<EngineKind5, string> = {
      'bing-web': 'zh-Hans',
      'alibaba-web': 'zh',
      'qq-transmart': 'zh',
      'sogou-web': 'zh-CHS',
      'youdao-web': 'zh-CHS',
    };
    for (const kind of FIVE_KINDS) {
      const targets = new Set<string>();
      for (const seg of [F_SEG, H_SEG]) {
        if (hasHanChars(seg) && (kind === 'sogou-web' || kind === 'youdao-web')) continue; // H 段只跑三引擎
        const r = await driveEngine(kind, seg);
        assert.ok(r.ok, `N11：${kind} 环回全链应出译文：${r.error}`);
        const t = capturedTargetLang(kind, r.captured);
        assert.ok(t !== undefined, `N11：${kind} 未捕获到目标语言字段`);
        targets.add(t ?? '');
      }
      assert.equal(targets.size, 1, `N11：${kind} 两类段目标语言取值不一致（${[...targets].join(',')}）`);
      assert.equal([...targets][0], expectTarget[kind], `N11：${kind} 目标语言字面漂移（${[...targets][0]}）`);
    }
  });

  await runCheck('C2-N12 待翻原文逐字进入请求（回归钉：F 段含假名/谚文/全角/表情各一 + H 段三引擎——text/query/i 严格等于段文本、text_list 拼接严格等于、汉字逐字保留）', async () => {
    const fSamples = ['これはテストです', '안녕하세요', 'Ｈｅｌｌｏ Ｗｏｒｌｄ', 'emoji 😀 test'];
    for (const sample of fSamples) {
      for (const kind of FIVE_KINDS) {
        const r = await driveEngine(kind, sample);
        assert.ok(r.ok, `N12：${kind} 环回全链应出译文（${sample}）：${r.error}`);
        const text = capturedRequestText(kind, r.captured);
        assert.strictEqual(text, sample, `N12：${kind} 请求原文 ≠ 段文本（${JSON.stringify(text)}）`);
      }
    }
    for (const kind of THREE) {
      const r = await driveEngine(kind, H_SEG);
      assert.ok(r.ok, `N12：${kind} H 段环回全链应出译文：${r.error}`);
      const text = capturedRequestText(kind, r.captured);
      assert.strictEqual(text, H_SEG, `N12：${kind} H 段请求原文 ≠ 段文本（汉字逐字保留被破坏）`);
    }
  });

  // ── B 组（边界） ──
  console.log('=== B 组（边界） ===');

  await runCheck('C2-B1 汉字夹假名的段按含汉字处理（これは中文です；替身全成功：请求序列恰 [bing-web]）', async () => {
    const loaded = loadService();
    const seg = 'これは中文です';
    const r = await loaded.mod.startTranslation(SID, { kind: 'message', messageId: 'm-b1' }, seg);
    assert.ok(r.ok, 'B1：START 被拒');
    await waitFor(() => firstStatus(loaded, SID) === 'done', 4000, 'B1：未完成');
    assert.equal(kindsFor(loaded.calls, seg).join(','), 'bing-web', `B1：请求序列不符（${kindsFor(loaded.calls, seg).join(',')}）`);
  });

  await runCheck('C2-B2 段内只有一个汉字也按含汉字处理（用 Python 3；三引擎失败两引擎成功：序列恰三引擎、status error）', async () => {
    const loaded = loadService({ manual: makeAutoTransport(failThreeResponder) });
    const seg = '用 Python 3';
    const r = await loaded.mod.startTranslation(SID, { kind: 'message', messageId: 'm-b2' }, seg);
    assert.ok(r.ok, 'B2：START 被拒');
    await waitFor(() => firstStatus(loaded, SID) === 'error', 4000, 'B2：未进 error 态');
    assert.equal(kindsFor(loaded.calls, seg).join(','), THREE.join(','), `B2：请求序列不符（${kindsFor(loaded.calls, seg).join(',')}）`);
    assert.equal(firstStatus(loaded, SID), 'error', 'B2：status ≠ error');
  });

  await runCheck('C2-B3 硬切后的各片独立分类（1300 字符 → 1200 汉英片 + 100 纯英文字母片：H 片恰 [bing-web]、F 片恰三引擎+搜狗）', async () => {
    const loaded = loadService({
      // C3 落地夹具同步（编排器扩圈批准 2026-11-24）：H 片应答回显原文，不触发中文保全校验。
      manual: makeAutoTransport((kind, seg) => {
        if (hasHanChars(seg)) return kind === 'bing-web' ? seg : undefined;
        if (kind === 'sogou-web') return `${kind}→ok`;
        return { ok: false, error: '引擎不可达' };
      }),
    });
    const hPiece = '配置config'.repeat(150);
    const fPiece = 'x'.repeat(100);
    const r = await loaded.mod.startTranslation(SID, { kind: 'message', messageId: 'm-b3' }, hPiece + fPiece);
    assert.ok(r.ok, 'B3：START 被拒');
    await waitFor(() => firstStatus(loaded, SID) === 'done', 4000, 'B3：未完成');
    assert.equal(kindsFor(loaded.calls, hPiece).join(','), 'bing-web', `B3：H 片请求序列不符（${kindsFor(loaded.calls, hPiece).join(',')}）`);
    assert.equal(kindsFor(loaded.calls, fPiece).join(','), 'bing-web,alibaba-web,qq-transmart,sogou-web', `B3：F 片请求序列不符（${kindsFor(loaded.calls, fPiece).join(',')}）`);
  });

  await runCheck('C2-B4 全角拉丁字母不算含汉字（Ｈｅｌｌｏ Ｗｏｒｌｄ；前四引擎失败有道成功：请求序列恰五引擎全序、译文为有道应答）', async () => {
    const loaded = loadService({
      manual: makeAutoTransport((kind) => (kind === 'youdao-web' ? `${kind}→ok` : { ok: false, error: '引擎不可达' })),
    });
    const seg = 'Ｈｅｌｌｏ Ｗｏｒｌｄ';
    const r = await loaded.mod.startTranslation(SID, { kind: 'message', messageId: 'm-b4' }, seg);
    assert.ok(r.ok, 'B4：START 被拒');
    await waitFor(() => firstStatus(loaded, SID) === 'done', 4000, 'B4：未完成');
    assert.equal(kindsFor(loaded.calls, seg).join(','), FIVE_KINDS.join(','), `B4：请求序列不符（${kindsFor(loaded.calls, seg).join(',')}）`);
    const st = loaded.mod.getTranslationStates(SID)[0];
    assert.strictEqual(st?.segments[0]?.translated, 'youdao-web→ok', 'B4：译文 ≠ 有道应答');
  });

  await runCheck('C2-B5 汉字只出现在行内代码里的段按含汉字处理（Run `中文` first；替身全成功：请求序列恰 [bing-web]；裁决回填维持原期望）', async () => {
    const loaded = loadService();
    const seg = 'Run `中文` first';
    const r = await loaded.mod.startTranslation(SID, { kind: 'message', messageId: 'm-b5' }, seg);
    assert.ok(r.ok, 'B5：START 被拒');
    await waitFor(() => firstStatus(loaded, SID) === 'done', 4000, 'B5：未完成');
    assert.equal(kindsFor(loaded.calls, seg).join(','), 'bing-web', `B5：请求序列不符（${kindsFor(loaded.calls, seg).join(',')}）`);
  });

  await runCheck('C2-B6 源语言提示字面集中在一张常量表（源码契约：① 提示字面只出现在 TRANSLATION_SOURCE_HINT 常量块内；② 六处装配点源语言位置均为标识符引用不直接跟字符串字面）', () => {
    const blockStart = enginesSrc.indexOf('export const TRANSLATION_SOURCE_HINT');
    assert.ok(blockStart >= 0, 'B6：未找到 TRANSLATION_SOURCE_HINT 常量定义块');
    const blockEnd = enginesSrc.indexOf('};', blockStart);
    assert.ok(blockEnd > blockStart, 'B6：常量块终止符缺失');
    // ① 表内出现的提示字面（noHan 各值 + 'en'）在全文的出现都必须落在常量块区间内
    const literals = new Set<string>();
    const entryRe = /'(bing-web|alibaba-web|qq-transmart|sogou-web|youdao-web)':\s*\{\s*noHan:\s*'([^']*)',\s*hasHan:\s*'([^']*)'\s*\}/g;
    let m: RegExpExecArray | null;
    while ((m = entryRe.exec(enginesSrc)) !== null) {
      literals.add(m[2]);
      literals.add(m[3]);
    }
    assert.equal(literals.size > 0 && [...literals].every((l) => l.length > 0), true, 'B6：常量块条目解析失败（空字面集）');
    for (const lit of literals) {
      let idx = -1;
      while ((idx = enginesSrc.indexOf(`'${lit}'`, idx + 1)) >= 0) {
        assert.ok(
          idx >= blockStart && idx < blockEnd,
          `B6：提示字面 '${lit}' 出现在常量块外（engines 源码 offset ${idx}）——真网调值改漏面`,
        );
      }
    }
    // ② 六处装配点：源语言位置是标识符引用（负向：不直接跟字符串字面；正向：查表调用在位）
    const negative: Array<[RegExp, string]> = [
      [/fromLang:\s*'/, 'bing fromLang 直接跟字符串字面'],
      [/\['srcLang',\s*'/, 'alibaba srcLang 直接跟字符串字面'],
      [/source:\s*\{\s*lang:\s*'/, 'qq source.lang 直接跟字符串字面'],
      [/\['from',\s*'/, 'sogou/youdao from 直接跟字符串字面'],
      [/sogouSign\(\s*'/, 'sogouSign 首参直接跟字符串字面'],
    ];
    for (const [re, label] of negative) {
      assert.equal(re.test(enginesSrc), false, `B6：${label}`);
    }
    const positive: Array<[RegExp, string]> = [
      [/fromLang:\s*translationSourceHint\(/, 'bing fromLang 查表调用缺失'],
      [/\['srcLang',\s*translationSourceHint\(/, 'alibaba srcLang 查表调用缺失'],
      [/source:\s*\{\s*lang:\s*translationSourceHint\(/, 'qq source.lang 查表调用缺失'],
      [/\['from',\s*translationSourceHint\(/, 'sogou/youdao from 查表调用缺失'],
      [/sogouSign\(translationSourceHint\(/, 'sogouSign 首参查表调用缺失'],
    ];
    for (const [re, label] of positive) {
      assert.ok(re.test(enginesSrc), `B6：${label}`);
    }
  });

  await runCheck('C2-B7 搜狗签名与表单里的源语言提示一致（联动钉：sign === sogouSign(抓到的 from, to, text, 内建 secret)——按抓到的 from 现算后比）', async () => {
    const r = await driveEngine('sogou-web', F_SEG);
    assert.ok(r.ok, `B7：环回全链应出译文：${r.error}`);
    const post = r.captured.find((c) => (c.path ?? '').startsWith('/api/transpc/text/result'));
    assert.ok(post, 'B7：未捕获到 result POST');
    const form = Object.fromEntries(new URLSearchParams(post!.body));
    const enginesMod = loadEnginesReal();
    const sogouSign = (enginesMod as unknown as { sogouSign: (from: string, to: string, text: string, secret: string) => string }).sogouSign;
    assert.equal(typeof sogouSign, 'function', 'B7：sogouSign 未导出');
    const expected = sogouSign(form.from ?? '', form.to ?? '', form.text ?? '', '109984457');
    assert.equal(form.s, expected, `B7：sign 与表单 from 不联动（form.from=${form.from}，sign 按别的字面算过）`);
  });

  await runCheck('C2-B8 非英语外语的请求源语言取值与英文段相同且等于该引擎 N1 定值（表驱动定值钉：日/韩/法各一 × 五引擎——五引擎 noHan 段取值恒定，base 钉 N1 定值，qq=\'en\' 为候选耗尽回落结论——回路裁决 2026-11-24，03 §0.3 裁决 12 方向；日文样本取纯假名句——含日文汉字的输入按 C2-1 属含汉字段、走 hasHan 提示，与 C2-B1 裁决同向，原 02 清单样本「これは日本語のテキストです。」含汉字「日本語」自相矛盾，已换纯假名句）', async () => {
    const inputs = ['こんにちは、これはかんたんなテストです。', '안녕하세요 반갑습니다', 'Bonjour, comment allez-vous ?'];
    for (const kind of FIVE_KINDS) {
      const en = await driveEngine(kind, F_SEG);
      assert.ok(en.ok, `B8：${kind} 英文段环回应出译文：${en.error}`);
      const base = capturedSourceHint(kind, en.captured).value;
      assert.equal(
        base,
        N1_PINNED_NOHAN[kind],
        `B8（${kind}，${SOURCE_HINT_WHERE[kind]}）：英文段源语言 ≠ N1 定值 ${N1_PINNED_NOHAN[kind]}（${JSON.stringify(base)}）——表驱动定值钉口径`,
      );
      for (const input of inputs) {
        const r = await driveEngine(kind, input);
        assert.ok(r.ok, `B8：${kind} 环回应出译文（${input}）：${r.error}`);
        const { value } = capturedSourceHint(kind, r.captured);
        assert.equal(value, base, `B8：${kind} 对 ${input} 的源语言取值与英文段不一致（${JSON.stringify(value)} vs ${JSON.stringify(base)}）`);
      }
    }
  });

  // ── E 组（异常） ──
  console.log('=== E 组（异常） ===');

  const e1Loaded = loadService({ manual: makeAutoTransport(failThreeResponder) });
  const e1H = '这段中英混排 mixed content 在三引擎全失败时不回落两引擎。';
  let e1Id = '';
  await runCheck('C2-E1 三引擎全部失败时含汉字段进入失败态且不回落（序列恰三引擎、两引擎零请求、error、无译文、可重试）', async () => {
    const r = await e1Loaded.mod.startTranslation(SID, { kind: 'message', messageId: 'm-e1' }, e1H);
    assert.ok(r.ok, 'E1：START 被拒');
    e1Id = r.ok ? r.translationId : '';
    await waitFor(() => firstStatus(e1Loaded, SID) === 'error', 4000, 'E1：未进 error 态');
    assert.equal(kindsFor(e1Loaded.calls, e1H).join(','), THREE.join(','), `E1：请求序列不符（${kindsFor(e1Loaded.calls, e1H).join(',')}）`);
    const st = e1Loaded.mod.getTranslationStates(SID)[0];
    assert.equal(st?.status, 'error', 'E1：status ≠ error');
    assert.equal(st?.segments.length, 0, 'E1：失败段不应有译文段视图');
    assert.equal(e1Loaded.mod.retryTranslation(e1Id), true, 'E1：retryTranslation 返回 false（不可重新翻译）');
  });

  await runCheck('C2-E2 三引擎均在限流冷却时含汉字段零请求直接失败（先让三引擎各吃一次 429 → 新 target H 段零请求、error）', async () => {
    const loaded = loadService({
      manual: makeAutoTransport((kind) => {
        if (THREE_IDS.has(kind)) return { ok: false, error: 'HTTP 429 Too Many Requests' };
        return `${kind}→ok`;
      }),
    });
    const seedF = 'Seed paragraph to feed rate limit cooldown before the mixed segment arrives.';
    const s1 = await loaded.mod.startTranslation(SID, { kind: 'message', messageId: 'm-e2-seed' }, seedF);
    assert.ok(s1.ok, 'E2：种子 START 被拒');
    await waitFor(() => firstStatus(loaded, SID) === 'done', 4000, 'E2：种子段未完成（冷却未建立）');
    const before = loaded.calls.length;
    const h = '冷却期间到达的混排 segment with English words 不会被送出。';
    const s2 = await loaded.mod.startTranslation(SID, { kind: 'message', messageId: 'm-e2-h' }, h);
    assert.ok(s2.ok, 'E2：H 段 START 被拒');
    await waitFor(() => {
      const st = loaded.mod.getTranslationStates(SID).find((x) => x.target.kind === 'message' && x.translationId === (s2.ok ? s2.translationId : ''));
      return st?.status === 'error';
    }, 4000, 'E2：H 段未进 error 态');
    assert.equal(loaded.calls.length, before, `E2：H 段请求 ≠ 0（新增 ${loaded.calls.length - before} 个）`);
    const st = loaded.mod.getTranslationStates(SID).find((x) => x.translationId === (s2.ok ? s2.translationId : ''));
    assert.equal(st?.status, 'error', 'E2：status ≠ error');
    assert.ok((st?.error ?? '').includes('支持中英混排的引擎均在冷却或不可用'), `E2：兜底语不符（${st?.error}）`);
  });

  await runCheck('C2-E3 三引擎部分可用时含汉字段在可用引擎内接管（bing 429 冷却 + alibaba 失败 + qq 成功：序列恰 [alibaba-web, qq-transmart]、done、译文为腾讯应答）', async () => {
    const loaded = loadService({
      // C3 落地夹具同步（编排器扩圈批准 2026-11-24）：H 段腾讯应答回显原文，不触发中文保全校验。
      manual: makeAutoTransport((kind, seg) => {
        if (seg.includes('feed-429') && kind === 'bing-web') return { ok: false, error: 'HTTP 429' };
        if (hasHanChars(seg)) {
          if (kind === 'bing-web') return undefined; // 冷却跳过——不应被调
          if (kind === 'alibaba-web') return { ok: false, error: '引擎不可达' };
          if (kind === 'qq-transmart') return seg;
          return undefined; // 两引擎不应被调（跳过）
        }
        return `${kind}→ok`;
      }),
    });
    const seed = 'feed-429 seed paragraph to cool bing down before the mixed segment.';
    const s1 = await loaded.mod.startTranslation(SID, { kind: 'message', messageId: 'm-e3-seed' }, seed);
    assert.ok(s1.ok, 'E3：种子 START 被拒');
    await waitFor(() => firstStatus(loaded, SID) === 'done', 4000, 'E3：种子段未完成');
    const h = '部分可用时的混排 segment with English words 在可用引擎内接管。';
    const s2 = await loaded.mod.startTranslation(SID, { kind: 'message', messageId: 'm-e3-h' }, h);
    assert.ok(s2.ok, 'E3：H 段 START 被拒');
    await waitFor(() => {
      const st = loaded.mod.getTranslationStates(SID).find((x) => x.translationId === (s2.ok ? s2.translationId : ''));
      return st?.status === 'done';
    }, 4000, 'E3：H 段未完成');
    assert.equal(kindsFor(loaded.calls, h).join(','), 'alibaba-web,qq-transmart', `E3：请求序列不符（${kindsFor(loaded.calls, h).join(',')}）`);
    const st = loaded.mod.getTranslationStates(SID).find((x) => x.translationId === (s2.ok ? s2.translationId : ''));
    assert.strictEqual(st?.segments[0]?.translated, h, 'E3：译文 ≠ 腾讯应答');
  });

  await runCheck('C2-E4 被跳过的引擎不计入尝试数（接 E1：error 文案匹配 /全部引擎不可用（3\\/5 引擎失败/——分母按配置序引擎总数计）', () => {
    const st = e1Loaded.mod.getTranslationStates(SID).find((x) => x.translationId === e1Id);
    assert.ok(st?.error !== undefined, 'E4：无 error 文案');
    assert.ok(/全部引擎不可用（3\/5 引擎失败/.test(st?.error ?? ''), `E4：尝试数文案不符（${st?.error}）`);
  });

  await runCheck('C2-E5 含汉字段失败不把两引擎拖入限流冷却（接 E1 同实例新 target F 段：序列恰三引擎+搜狗、译文为搜狗应答）', async () => {
    const f = 'Foreign paragraph after a failed mixed segment still reaches sogou engine.';
    const r = await e1Loaded.mod.startTranslation(SID, { kind: 'message', messageId: 'm-e5' }, f);
    assert.ok(r.ok, 'E5：START 被拒');
    await waitFor(() => {
      const st = e1Loaded.mod.getTranslationStates(SID).find((x) => x.translationId === (r.ok ? r.translationId : ''));
      return st?.status === 'done';
    }, 4000, 'E5：未完成');
    assert.equal(kindsFor(e1Loaded.calls, f).join(','), 'bing-web,alibaba-web,qq-transmart,sogou-web', `E5：请求序列不符（${kindsFor(e1Loaded.calls, f).join(',')}）`);
    const st = e1Loaded.mod.getTranslationStates(SID).find((x) => x.translationId === (r.ok ? r.translationId : ''));
    assert.strictEqual(st?.segments[0]?.translated, 'sogou-web→ok', 'E5：译文 ≠ 搜狗应答');
  });

  await runCheck('C2-E6 失败后重新翻译仍只在三引擎内重走（接 E1：替身改全成功后 retry → 新增请求恰 [bing-web]、done）', async () => {
    assert.ok(e1Id, 'E6：前置 E1 未取得 translationId');
    // C3 落地夹具同步（编排器扩圈批准 2026-11-24）：H 段应答回显原文，不触发中文保全校验。
    const okAuto = makeAutoTransport((kind, seg) => (hasHanChars(seg) ? seg : `${kind}→ok`));
    e1Loaded.mod.__setTranslationTransportForTest(okAuto.transport);
    assert.equal(e1Loaded.mod.retryTranslation(e1Id), true, 'E6：retryTranslation 返回 false');
    await waitFor(() => {
      const st = e1Loaded.mod.getTranslationStates(SID).find((x) => x.translationId === e1Id);
      return st?.status === 'done';
    }, 4000, 'E6：重试未完成');
    assert.equal(okAuto.calls.length, 1, `E6：新增请求数 ≠ 1（${okAuto.calls.length}）`);
    assert.strictEqual(okAuto.calls[0]?.engineKind, 'bing-web', 'E6：重试未从必应起');
    assert.strictEqual(okAuto.calls[0]?.segment, e1H, 'E6：重试请求 ≠ 失败段');
  });

  await runCheck('C2-E7 只启用两引擎时含汉字段零请求进入失败态（配置只启用 sogou+youdao；H 段零请求、error；裁决：未启用也算不可用）', async () => {
    const loaded = loadService({
      config: {
        translation: {
          engines: [
            { id: 'sogou-web', kind: 'sogou-web', enabled: true, order: 0 },
            { id: 'youdao-web', kind: 'youdao-web', enabled: true, order: 1 },
          ],
        },
      },
    });
    const r = await loaded.mod.startTranslation(SID, { kind: 'message', messageId: 'm-e7' }, '只启用两引擎时的混排 segment with English words。');
    assert.ok(r.ok, 'E7：START 被拒');
    await waitFor(() => firstStatus(loaded, SID) === 'error', 4000, 'E7：未进 error 态');
    assert.equal(loaded.calls.length, 0, `E7：请求数 ≠ 0（${loaded.calls.length}）`);
    assert.equal(firstStatus(loaded, SID), 'error', 'E7：status ≠ error');
  });

  await runCheck('C2-E8 只启用两引擎时不含汉字段照常送翻（同 E7 配置；F 段搜狗失败有道成功：序列恰 [sogou-web, youdao-web]、done）', async () => {
    const loaded = loadService({
      config: {
        translation: {
          engines: [
            { id: 'sogou-web', kind: 'sogou-web', enabled: true, order: 0 },
            { id: 'youdao-web', kind: 'youdao-web', enabled: true, order: 1 },
          ],
        },
      },
      manual: makeAutoTransport((kind) => (kind === 'youdao-web' ? `${kind}→ok` : { ok: false, error: '引擎不可达' })),
    });
    const r = await loaded.mod.startTranslation(SID, { kind: 'message', messageId: 'm-e8' }, 'Foreign paragraph still reaches both engines here.');
    assert.ok(r.ok, 'E8：START 被拒');
    await waitFor(() => firstStatus(loaded, SID) === 'done', 4000, 'E8：未完成');
    assert.equal(kindsFor(loaded.calls, 'Foreign paragraph still reaches both engines here.').join(','), 'sogou-web,youdao-web', 'E8：请求序列不符');
    const st = loaded.mod.getTranslationStates(SID)[0];
    assert.strictEqual(st?.segments[0]?.translated, 'youdao-web→ok', 'E8：译文 ≠ 有道应答');
  });

  // ── S 组（并发与状态） ──
  console.log('=== S 组（并发与状态） ===');

  await runCheck('C2-S1 粘性引擎落在被排除引擎上时含汉字段仍不送该引擎（F,F,H 三段：前两段各恰三引擎+搜狗、H 段恰 [bing-web] 且译文为必应应答、三段均 done）', async () => {
    const loaded = loadService({
      // C3 落地夹具同步（编排器扩圈批准 2026-11-24）：H 段替身应答回显原文（仍全成功，用例设定不变），
      // 不触发中文保全校验。
      manual: makeAutoTransport((kind, seg) => {
        if (hasHanChars(seg)) return seg;
        if (THREE_IDS.has(kind)) return { ok: false, error: '引擎不可达' };
        return `${kind}→ok`;
      }),
    });
    const f1 = 'First foreign paragraph long enough to stand alone without merging.';
    const f2 = 'Second foreign paragraph also long enough to stand alone here.';
    const h = '第三段是中英混排 segment with English words 应只送三引擎。';
    const r = await loaded.mod.startTranslation(SID, { kind: 'message', messageId: 'm-s1' }, `${f1}\n\n${f2}\n\n${h}`);
    assert.ok(r.ok, 'S1：START 被拒');
    await waitFor(() => firstStatus(loaded, SID) === 'done', 4000, 'S1：未完成');
    assert.equal(kindsFor(loaded.calls, f1).join(','), 'bing-web,alibaba-web,qq-transmart,sogou-web', `S1：F1 段请求序列不符（${kindsFor(loaded.calls, f1).join(',')}）`);
    assert.equal(kindsFor(loaded.calls, f2).join(','), 'bing-web,alibaba-web,qq-transmart,sogou-web', `S1：F2 段请求序列不符（${kindsFor(loaded.calls, f2).join(',')}）`);
    assert.equal(kindsFor(loaded.calls, h).join(','), 'bing-web', `S1：H 段请求序列不符（粘性搜狗未跳过：${kindsFor(loaded.calls, h).join(',')}）`);
    const st = loaded.mod.getTranslationStates(SID)[0];
    assert.equal(st?.status, 'done', 'S1：status ≠ done');
    assert.strictEqual(st?.segments.find((x) => x.index === 2)?.translated, h, 'S1：H 段译文 ≠ 必应应答');
  });

  await runCheck('C2-S2 同一消息内两类段的引擎集合互不串扰（H,F 两段并发：H 恰 [bing-web]、F 恰三引擎+搜狗、每个（段,引擎）至多一次、done）', async () => {
    const loaded = loadService({
      // C3 落地夹具同步（编排器扩圈批准 2026-11-24）：H 段必应应答回显原文，不触发中文保全校验。
      manual: makeAutoTransport((kind, seg) => {
        if (hasHanChars(seg)) return kind === 'bing-web' ? seg : undefined;
        if (kind === 'sogou-web') return `${kind}→ok`;
        return { ok: false, error: '引擎不可达' };
      }),
    });
    const h = '混排段与外语段并发 segment with English words 互不串扰。';
    const f = 'Concurrent foreign paragraph long enough to stand alone without merge.';
    const r = await loaded.mod.startTranslation(SID, { kind: 'message', messageId: 'm-s2' }, `${h}\n\n${f}`);
    assert.ok(r.ok, 'S2：START 被拒');
    await waitFor(() => firstStatus(loaded, SID) === 'done', 4000, 'S2：未完成');
    assert.equal(kindsFor(loaded.calls, h).join(','), 'bing-web', `S2：H 段请求序列不符（${kindsFor(loaded.calls, h).join(',')}）`);
    assert.equal(kindsFor(loaded.calls, f).join(','), 'bing-web,alibaba-web,qq-transmart,sogou-web', `S2：F 段请求序列不符（${kindsFor(loaded.calls, f).join(',')}）`);
    for (const seg of [h, f]) {
      const kinds = kindsFor(loaded.calls, seg);
      assert.equal(new Set(kinds).size, kinds.length, `S2：段「${seg.slice(0, 12)}…」出现同引擎重复请求`);
    }
    assert.equal(firstStatus(loaded, SID), 'done', 'S2：status ≠ done');
  });

  await runCheck('C2-S3 流式与迁移两条路径上含汉字段都只送三引擎（stream START H\\n\\nF → 迁移 message 同文本：H 段请求不含两引擎、同引擎至多一次、迁移后 done）', async () => {
    const loaded = loadService({ manual: makeAutoTransport((kind) => `${kind}→ok`) });
    const h = '流式路径的混排 segment with English words 只送三引擎。';
    const f = 'Stream tail foreign paragraph long enough to avoid merge rules.';
    const streamStart = await loaded.mod.startTranslation(SID, { kind: 'stream' }, `${h}\n\n${f}`);
    assert.ok(streamStart.ok, 'S3：stream START 被拒');
    // 等 H 段在流式 entry 上完成（译文落段缓存）再迁移——只等到「请求已发出」会有竞态（缓存
    // 未写、迁移路径重复请求 H 段），那不是被测行为。
    await waitFor(() => {
      const st = loaded.mod.getTranslationStates(SID).find((x) => x.target.kind === 'stream');
      return (st?.segments.length ?? 0) >= 1;
    }, 4000, 'S3：流式 H 段未完成');
    const hCallsAfterStream = kindsFor(loaded.calls, h).length;
    const migrate = await loaded.mod.startTranslation(SID, { kind: 'message', messageId: 'm-s3' }, `${h}\n\n${f}`);
    assert.ok(migrate.ok, 'S3：迁移 START 被拒');
    await waitFor(() => {
      const st = loaded.mod.getTranslationStates(SID).find((x) => x.target.kind === 'message');
      return st?.status === 'done';
    }, 4000, 'S3：message entry 未完成');
    const hKinds = kindsFor(loaded.calls, h);
    assert.ok(!hKinds.some((k) => k === 'sogou-web' || k === 'youdao-web'), `S3：H 段请求含被排除引擎（${hKinds.join(',')}）`);
    assert.equal(new Set(hKinds).size, hKinds.length, 'S3：H 段对同一引擎重复请求');
    assert.equal(kindsFor(loaded.calls, h).length, hCallsAfterStream, 'S3：迁移路径重复请求了 H 段（缓存失效）');
  });

  await runCheck('C2-S4 探测仍逐个请求五个引擎（回归钉 C2-6：同实例先完成一次 H 段翻译再 probeEngines(false)——探测请求恰 5 个、kind 集合=五引擎全集、结果表 5 行）', async () => {
    const loaded = loadService();
    const r = await loaded.mod.startTranslation(SID, { kind: 'message', messageId: 'm-s4' }, H_SEG);
    assert.ok(r.ok, 'S4：前置翻译 START 被拒');
    await waitFor(() => firstStatus(loaded, SID) === 'done', 4000, 'S4：前置翻译未完成');
    const before = loaded.calls.length;
    const probe = await loaded.mod.probeEngines(false);
    assert.ok(probe.ok, 'S4：probeEngines 返回不 ok');
    const probeCalls = loaded.calls.slice(before);
    assert.equal(probeCalls.length, 5, `S4：探测请求数 ≠ 5（${probeCalls.length}）`);
    assert.equal(
      [...new Set(probeCalls.map((c) => c.engineKind))].sort().join(','),
      [...FIVE_KINDS].sort().join(','),
      `S4：探测 kind 集合 ≠ 五引擎全集（${[...new Set(probeCalls.map((c) => c.engineKind))].join(',')}）`,
    );
    assert.ok(probeCalls.every((c) => c.segment === translationCore.TRANSLATION_PROBE_TEXT), 'S4：探测请求文本 ≠ TRANSLATION_PROBE_TEXT');
    assert.equal(probe.engines.length, 5, `S4：结果表行数 ≠ 5（${probe.engines.length}）`);
  });

  // ── PIN 组（N1 真网复测定值钉；dispatch (f)：定值回填后表驱动钉住五个 noHan） ──
  console.log('=== PIN 组（定值钉） ===');

  await runCheck('C2-PIN TRANSLATION_SOURCE_HINT 五个 noHan 等于 N1 真网复测定值（表驱动钉，防无意改动；定值 = 实施报告 N1 表）', () => {
    const enginesMod = loadEnginesReal();
    const table = (enginesMod as unknown as { TRANSLATION_SOURCE_HINT: Record<string, { noHan: string; hasHan: string }> }).TRANSLATION_SOURCE_HINT;
    assert.ok(table, 'PIN：TRANSLATION_SOURCE_HINT 未导出');
    // N1 真网复测定值（2026-11-24；以重测为准）——与实施报告 N1 结果表一致；定值表 = 模块级
    // N1_PINNED_NOHAN（与本卷 N3/B8/M1 共用同一引用，防多处字面漂移）。
    for (const kind of FIVE_KINDS) {
      assert.equal(table[kind]?.noHan, N1_PINNED_NOHAN[kind], `PIN：${kind} noHan ≠ 定值 ${N1_PINNED_NOHAN[kind]}（实得 ${table[kind]?.noHan}）`);
      assert.equal(table[kind]?.hasHan, 'en', `PIN：${kind} hasHan ≠ 'en'`);
    }
  });

  // ── M 组（备忘：已知限制留证） ──
  console.log('=== M 组（备忘：已知限制留证） ===');

  // 本组只钉请求形态、不判译文质量：qq-transmart noHan='en'（N1 回落定值）意味着纯假名等非英文
  // 不含汉字段按英文提示送翻，译文可能原样返回——已知限制由 06 实施报告「需用户裁决/已知限制」
  // 节承载（p15 汇编）；N1 真网日文样本 same-as-source 已实证。
  await runCheck('C2-M1 已知限制留证：qq-transmart noHan=\'en\'（N1 回落定值）→ 纯假名等非英文不含汉字段按英文提示送翻，译文可能原样返回（06 报告需用户裁决节承载；N1 日文样本 same-as-source 实证）', async () => {
    const r = await driveEngine('qq-transmart', 'こんにちは、これはかんたんなテストです。');
    assert.ok(r.ok, `M1：环回全链应出译文：${r.error}`);
    const { value, where } = capturedSourceHint('qq-transmart', r.captured);
    assert.equal(
      value,
      N1_PINNED_NOHAN['qq-transmart'],
      `M1（${where}）：纯假名句的源语言提示 ≠ 'en'（${JSON.stringify(value)}）——已知限制留证（形态钉）失效`,
    );
  });

  console.log(`\nC2 卷结果：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

void main();
