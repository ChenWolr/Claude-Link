// scripts/tdd-translate-bing-endpoint-remove-verify.ts
// P2「翻译设置 UI 收窄（删除 Bing 前端输入框）」契约卷（2026-12-01 五项增强批次；计划 =
// docs/plans/2026-12-01-five-items-enhancements-plan.md §4 P2，P2.4 用例表逐条转写）。
//
// 用例映射（check 计数，失败 exit 1；五字段 = 编号/用例名/前置条件/断言要点/指认的回归/四向归类
// 照计划 P2.4 表原文）：
//   P2-TC01 设置页五个内置引擎行均不渲染端点输入框（源码契约：ConfigPage 零 tr-eng-endpoint
//           输入节点——SFC 不可行为实例化，仓库无 @vue/test-utils，读源码静态钉先例
//           tdd-ui-v2-p8-other-tabs 同款；占位符来源 TRANSLATION_ENDPOINT_SEEDS 同卷零残留）
//   P2-TC02 设置页引擎行保留开关名称优先标识排序按钮（每行启用开关 + 中文引擎名 + 仅首位
//           「优先」标识 + 上移/下移按钮；删端点框误删行控件必红）
//   P2-TC03 Bing 翻译未配自定义端点时默认请求 cn.bing.com（行为级 loopback：出厂域经
//           httpsShim 定向重写命中环回、entry.endpoint 脏值主机零出站——p1 卷 CONNECT 观测同形）
//   P2-TC04 移除端点框后设置页自动保存正常落盘（源码契约：引擎行绑定面零 endpoint v-model、
//           translation 仍 ∈ PERSISTED_FIELDS 700ms 防抖链；排序/启停写 store.config.translation
//           函数链零 endpoint 引用 = 保存序列化不依赖已删表单引用）
//   P2-TC05 旧配置含自定义 Bing 端点读路径彻底剥离（行为级：sanitizeTranslationConfig 剥离
//           bing-web endpoint 字段 + loopback 出站恒 cn.bing.com——makeBingWeb 硬锁双保险）
//   P2-TC06 旧配置含空白端点字段读路径安全清洗不报错（边界值：'' / '   ' / 非字符串 →
//           零报错、零 endpoint 键产出、引擎不误禁）
//   P2-TC07 旧配置含带协议脏值端点不污染 Bing 请求域名（异常路径：endpoint =
//           'https://dirty.example.com/translate?a=1' → 剥离 + 出站主机恒 cn.bing.com 零
//           URL 解析异常零脏主机出站）
//   P2-TC08 保存配置传入遗留端点字段时被剥离不回流生效（异常路径：写路径构造引擎组直带
//           endpoint 脏值（模拟旧客户端绕过 sanitize 的保存载荷）→ makeBingWeb 恒 cn.bing.com、
//           脏主机零出站；再读路径 sanitize 后零 endpoint 键）
//   P2-TC09 双端设置页探测重排后首位优先标识同步刷新无端点框（并发与状态：源码契约——
//           探测「按结果应用」appliedOrder 重排链（runTranslationProbe apply 分支）与
//           tr-eng-first 优先标识判定（engine.order === 0）耦合面零 endpoint 引用、
//           重排后 trEnginesSorted v-for 原样；跨端渲染同一份 ConfigPage 源 = 双端一致）
//
// 行为面夹具手法（复用 tdd-translate-source-hint-verify / tdd-engine-expansion-verify 先例）：
// translation-engines 整模块 TS→CJS 转译入 vm、tls/https 测试垫片注入环回 CA + 出厂域
// → 环回端口定向重写（零外网出站）。bing 出站主机观测 = 垫片 capturedHosts（请求前 hostname
// 逐次记录——CONNECT 层观测的 http.request 同位面）；loopback 命中 = bingLoopback handler
// 捕获 /translator 与 /ttranslatev3。
//
// RED 留证（2026-12-02 P2r2 对 HEAD 回退态本 session 亲跑实证：3 通过 / 7 失败 exit 1）。红面 =
// TC01（tr-eng-endpoint 输入节点/TRANSLATION_ENDPOINT_SEEDS/DEFAULT_BING_WEB_DOMAIN 在位）、
// TC02（行区含端点输入节点）、TC05/TC07/TC08（bing-web endpoint 读路径保留产出键——旧钉「bing
// 域名口径保留」在位）、TC09（行结构含端点节点）、邻面（types 注释无 P2 口径）；绿面 = TC03/
// TC04/TC06 为回归钉（未配 endpoint 默认域本就生效 / 保存链函数体本无 endpoint 引用 / 空白清洗
// 既有兜底在位）——首跑绿属预期（与计划 P2.3 GREEN 收口面一致；头注旧文预测 TC04 红与实跑
// 不符，已按 2026-12-02 RED 实证更正）。
// 运行：node node_modules/tsx/dist/cli.mjs scripts/tdd-translate-bing-endpoint-remove-verify.ts
//（登记 scripts/selftest-static-list.txt 与 tsconfig.tdd.json 由本回路 P8 收口点统一追加，本点严禁自登记）。

import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as http from 'node:http';
import * as https from 'node:https';
import * as path from 'node:path';
import * as tls from 'node:tls';
import * as vm from 'node:vm';
import * as ts from 'typescript';
import * as translationCore from '../src/shared/translation-core';
import type { TranslationEngineConfig } from '../src/shared/types/config';

const repoRoot = path.resolve(__dirname, '..');
const read = (rel: string): string => fs.readFileSync(path.join(repoRoot, rel), 'utf8');
const enginesSrc = read('src/main/modules/translation-engines.ts');
const coreSrc = read('src/shared/translation-core.ts');
const typesSrc = read('src/shared/types/config.ts');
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

// ── ConfigPage 引擎行结构切片（模板行区 + 脚本常量区；ui-v2-p8 行为面板切片同款切法） ──

/** 引擎行切片：tr-eng-list 起至其闭合（模板面行结构判定域）。 */
function engineListBlock(): string {
  const start = configPageSrc.indexOf('<div class="tr-eng-list">');
  if (start < 0) return '';
  const probeBtnAt = configPageSrc.indexOf('<div class="tr-probe-row">', start);
  return probeBtnAt > start ? configPageSrc.slice(start, probeBtnAt) : '';
}

/** 剥注释（// 与块注释与 Vue 模板注释三形态；EX-P7-1 同款）。 */
function stripComments(src: string): string {
  return src.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/<!--[\s\S]*?-->/g, '');
}

// ══════════════════════ 行为面夹具（loopback 真实适配器；零外网出站） ══════════════════════
// 手法 = tdd-translate-source-hint-verify / tdd-engine-expansion-verify 先例：自签证书内嵌 PEM、
// node:tls.connect / node:https.request 环回目标注入 CA、出厂域 → 环回端口定向重写。
// P2 扩展观测面：capturedHosts —— httpsShim 对每个出站请求记录请求前 hostname（含被重写前
// 的原始目标），供「出站主机恒 cn.bing.com / 脏主机零出站」断言（P2-TC03/05/07/08）。

// TEST-ONLY FIXTURE（M-9）：以下是本地生成的自签测试证书/私钥 PEM，仅供本卷环回 TLS 使用，
// 非任何生产凭据；禁止复制到报告/日志，密钥扫描命中即按「明确测试夹具」豁免。
const P2_TEST_CERT = [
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

const P2_TEST_KEY = [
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

/** node:tls 垫片：环回 TLS 目标注入测试 CA。 */
const p2TlsShim: typeof tls = (() => {
  const real = require('node:tls') as typeof tls;
  const shim = { ...real } as typeof tls;
  (shim as { connect: unknown }).connect = (...args: unknown[]) => {
    const opts = args[0];
    if (opts && typeof opts === 'object' && !Array.isArray(opts)) {
      (opts as Record<string, unknown>).ca = [P2_TEST_CERT];
    }
    return (real.connect as (...a: unknown[]) => tls.TLSSocket)(...(args as Parameters<typeof real.connect>));
  };
  return shim as unknown as typeof tls;
})();

/** 出站主机观测面：httpsShim 对每次 request 记录请求前 hostname（重写前后各记一次——
 *  重写命中记原始域 + 环回重定向目标，脏主机直连记脏主机本身）。 */
const p2Outbound: { hosts: string[] } = { hosts: [] };
const p2RedirectState: { map: Map<string, number> } = { map: new Map() };
const p2HttpsShim: typeof https = (() => {
  const real = require('node:https') as typeof https;
  const loopback = new Set(['127.0.0.1', 'localhost', '::1']);
  const shim = { ...real } as typeof https;
  (shim as { request: unknown }).request = (...args: unknown[]) => {
    const first = args[0];
    if (typeof first === 'object' && first !== null && !(first instanceof URL)) {
      const opts = first as { hostname?: unknown; port?: unknown; ca?: unknown };
      const host = String(opts.hostname ?? '');
      p2Outbound.hosts.push(host);
      const targetPort = p2RedirectState.map.get(host);
      if (targetPort !== undefined) {
        opts.hostname = '127.0.0.1';
        opts.port = String(targetPort);
        p2Outbound.hosts.push('127.0.0.1');
      }
      if (loopback.has(String(opts.hostname ?? '')) && opts.ca === undefined) {
        opts.ca = [P2_TEST_CERT];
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

/** 装载一份全新 translation-engines（真实传输路径形态：环回 TLS 夹具可达；零 transport 覆盖）。 */
function loadEnginesReal(): Record<string, unknown> {
  const enginesRequire = (spec: string): unknown => {
    switch (spec) {
      case 'node:crypto':
        return require('node:crypto');
      case 'node:https':
        return p2HttpsShim;
      case 'node:http':
        return require('node:http');
      case 'node:tls':
        return p2TlsShim;
      case 'electron':
        return { session: { defaultSession: { resolveProxy: async () => 'DIRECT' } } };
      case '../utils/logger':
        return { logger: { warn: () => {}, error: () => {}, info: () => {}, debug: () => {} } };
      case '../../shared/translation-core':
        return translationCore;
      default:
        throw new Error(`P2 卷 engines require 垫片未映射的模块：${spec}（隔离哨兵）`);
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
  const server = tls.createServer({ key: P2_TEST_KEY, cert: P2_TEST_CERT }, (socket) => {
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

/** bing 环回应答器（现行数组形态会话页 + ttranslatev3 回显译文）。 */
const BING_ARRAY_PAGE = [
  '<!DOCTYPE html><html><head><script>',
  'var IG="IG-P2-ARRAY";',
  'var params_AbusePreventionHelper = [1795334774715,"tok-p2-arr","key-p2-legacy",0,1];',
  '</script></head><body>',
  '<div id="tta_outGDCont" data-iid="translator.504633"></div>',
  '</body></html>',
].join('\n');

function makeBingLoopback(): (req: http.IncomingMessage, res: http.ServerResponse, body: string) => void {
  return (req, res, body) => {
    if (req.url?.startsWith('/translator')) {
      res.writeHead(200, { 'Content-Type': 'text/html', 'Set-Cookie': ['MUID=p2-bing; Path=/'] });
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

type BingEntry = Partial<TranslationEngineConfig> & { id: string; kind: 'bing-web' };

/** bing 出站驱动：起环回 + 出厂域重写映射在位 → 全新装载模块 → translateSegment；
 *  返回组结果与出站主机观测（p2Outbound.hosts 快照）。 */
async function driveBing(entry: BingEntry): Promise<{
  ok: boolean;
  text?: string;
  error?: string;
  outboundHosts: string[];
  captured: TlsLoopbackCapture[];
}> {
  const fix = await makeTlsLoopbackServer(makeBingLoopback());
  // 出厂域 → 环回定向重写（bing 默认域 cn.bing.com 命中环回——TC03/05/07 的「默认请求
  // cn.bing.com」观测面；重写仅对映射内域生效，脏 endpoint 主机不在映射内直连即裸出站）。
  p2RedirectState.map.set('cn.bing.com', fix.port);
  p2Outbound.hosts = [];
  try {
    const enginesMod = loadEnginesReal();
    const group = (
      enginesMod as { createWebMtEngineGroup: (c: unknown) => { translateSegment: (s: string, sig: AbortSignal) => Promise<{ ok: boolean; text?: string; error?: string }> } }
    ).createWebMtEngineGroup({ engines: [{ ...entry, kind: 'bing-web', enabled: entry.enabled ?? true, order: entry.order ?? 0 }] });
    const r = await group.translateSegment('端点收窄面'.repeat(6), new AbortController().signal);
    return { ...r, outboundHosts: [...p2Outbound.hosts], captured: fix.captured };
  } finally {
    p2RedirectState.map.delete('cn.bing.com');
    p2Outbound.hosts = [];
    await fix.close();
  }
}

// ══════════════════════ 主流程 ══════════════════════

async function main(): Promise<void> {
  console.log('=== P2 翻译设置 UI 收窄（删除 Bing 前端输入框）契约卷（P2-TC01..TC09） ===');
  console.log('=== 结构组（源码契约：SFC 不可实例化——读源码静态钉先例） ===');

  // P2-TC01（正常路径）：设置页五个内置引擎行均不渲染端点输入框。
  await runCheck('P2-TC01 设置页五个内置引擎行均不渲染端点输入框：ConfigPage 全文零 .tr-eng-endpoint 输入节点（class/placeholder 来源 TRANSLATION_ENDPOINT_SEEDS 常量与 DEFAULT_BING_WEB_DOMAIN import 全零残留；v-model endpoint 绑定零命中）', () => {
    assert.ok(!configPageSrc.includes('tr-eng-endpoint'), 'ConfigPage 残留 .tr-eng-endpoint（端点输入框应整节点删除）');
    assert.ok(!configPageSrc.includes('TRANSLATION_ENDPOINT_SEEDS'), 'ConfigPage 残留 TRANSLATION_ENDPOINT_SEEDS 死常量');
    assert.ok(!configPageSrc.includes('DEFAULT_BING_WEB_DOMAIN'), 'ConfigPage 残留 DEFAULT_BING_WEB_DOMAIN import/引用（输入框删除后应零消费）');
    assert.ok(!configPageSrc.includes('v-model="engine.endpoint"'), '引擎行残留 endpoint v-model 绑定（输入框删除本体）');
    // 行区仍存在且非空（误删整行组件 = 越界改动，同样红）。
    const listBlock = engineListBlock();
    assert.ok(listBlock.includes('tr-eng-row'), '引擎行区缺失（误删行组件越界面）');
    assert.ok(!listBlock.includes('type="text"'), '引擎行区残留 type="text" 文本输入（端点占位输入面）');
  });

  // P2-TC02（正常路径）：引擎行保留开关/中文名/首位优先标识/上下移按钮。
  await runCheck('P2-TC02 设置页引擎行保留开关名称优先标识排序按钮：trEnginesSorted v-for 行内 = 启用开关 v-model enabled + 中文引擎名 translationKindName + 仅首位「优先」标识（order===0 v-if）+ 上移/下移 moveTranslationEngine ±1（.tr-eng-actions 靠右样式在位）', () => {
    const listBlock = engineListBlock();
    assert.ok(/v-for="\(engine, index\) in trEnginesSorted"/.test(listBlock), '引擎行 v-for 缺失（行控件载体丢失）');
    assert.ok(listBlock.includes('v-model="engine.enabled"'), '缺启用开关（删除端点框时误删行控件）');
    assert.ok(listBlock.includes('class="tr-eng-name"') && listBlock.includes('translationKindName(engine.kind)'), '缺中文引擎名');
    assert.ok(listBlock.includes('v-if="engine.order === 0"') && listBlock.includes('tr-eng-first') && listBlock.includes('优先'), '缺首位「优先」标识（或改成非首位判定）');
    assert.ok(listBlock.includes('moveTranslationEngine(index, -1)') && listBlock.includes('moveTranslationEngine(index, 1)'), '缺上移/下移按钮');
    assert.ok(listBlock.includes('tr-eng-actions'), '缺 .tr-eng-actions 容器（靠右对齐载体）');
    // 行控件恰 5 类，零端点输入节点混入（TC01 行级复核）。
    assert.ok(!listBlock.includes('tr-eng-endpoint'), '行区端点输入节点残留');
    // 样式面：.tr-eng-actions 靠右（margin-left:auto）在位、.tr-eng-endpoint 死样式零残留。
    assert.ok(/\.tr-eng-actions\s*\{[\s\S]*?margin-left:\s*auto/.test(configPageSrc), '.tr-eng-actions 靠右样式缺失');
    assert.ok(!/\.tr-eng-endpoint/.test(configPageSrc), '.tr-eng-endpoint 死样式残留（含 :focus 关联规则应一并删除）');
  });

  console.log('=== 行为组（loopback 真实适配器；出站主机观测） ===');

  // P2-TC03（正常路径）：Bing 翻译未配自定义端点时默认请求 cn.bing.com。
  await runCheck('P2-TC03 Bing 翻译未配自定义端点时默认请求 cn.bing.com：entry 无 endpoint 字段 → 出站主机逐请求恒 [cn.bing.com, 127.0.0.1] 对（默认域经定向重写命中环回；bing 全链 = 页面 GET + ttranslatev3 POST 两请求）、全链出译文、ttranslatev3 POST 恰 1', async () => {
    const r = await driveBing({ id: 'p2-bing', kind: 'bing-web' });
    assert.ok(r.ok, `未配端点默认链应出译文：${r.error}`);
    assert.deepEqual(
      r.outboundHosts,
      ['cn.bing.com', '127.0.0.1', 'cn.bing.com', '127.0.0.1'],
      `出站主机观测不符（应为默认域 cn.bing.com × 2 请求 + 环回重写目标）：${r.outboundHosts.join(',')}`,
    );
    assert.ok(r.captured.some((c) => c.path?.startsWith('/translator')), '默认域页面 GET 未命中环回');
    assert.equal(r.captured.filter((c) => c.path?.startsWith('/ttranslatev3')).length, 1, 'ttranslatev3 POST 应恰 1 次');
    assert.equal(r.text, '端点收窄面'.repeat(6), '译文应为环回回显');
  });

  // P2-TC04（正常路径）：移除端点框后设置页自动保存正常落盘（源码契约面）。
  await runCheck('P2-TC04 移除端点框后设置页自动保存正常落盘：translation 仍 ∈ PERSISTED_FIELDS（700ms 防抖链不断）+ 行编辑函数链（moveTranslationEngine/ensureTranslationNode/runTranslationProbe apply 重排）零 endpoint 字段引用 + 保存序列化快照链零 endpoint 依赖', () => {
    // round-004 G1 单源上移（J4 最小同步）：页面挂单源——pfBlock 改读 shared 清单。
    const pfBlock = configPageSrc.includes('const PERSISTED_FIELDS = CONFIG_PERSISTED_FIELDS;')
      ? ((read('src/shared/config-editable-fields.ts').match(/export const CONFIG_PERSISTED_FIELDS = \[[\s\S]*?\] as const;/)?.[0] ?? '')
        .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, ''))
      : (/const PERSISTED_FIELDS = \[[\s\S]*?\] as const;/.exec(configPageSrc)?.[0] ?? '');
    assert.ok(pfBlock.includes("'translation'"), "PERSISTED_FIELDS 缺 'translation'（自动保存链断裂）");
    // 行编辑/排序/探测重排三条写链函数体零 endpoint 引用（保存序列化不依赖已删表单引用）。
    for (const fnName of ['moveTranslationEngine', 'ensureTranslationNode', 'runTranslationProbe'] as const) {
      const body = jsFnBody(configPageSrc, fnName);
      assert.ok(body !== '', `函数 ${fnName} 缺失（自动保存链函数被误删）`);
      assert.ok(!body.includes('endpoint'), `函数 ${fnName} 函数体残留 endpoint 引用（保存序列化强依赖已删 endpoint 表单引用面）`);
    }
    // trEnginesSorted computed（行渲染序 + 首位标识判定数据源）零 endpoint 引用。
    const computedBody = jsFnBody(configPageSrc, 'trEnginesSorted');
    assert.ok(computedBody !== '' && !computedBody.includes('endpoint'), 'trEnginesSorted 缺失或残留 endpoint 引用');
  });

  // P2-TC05（边界值）：旧配置含自定义 Bing 端点读路径彻底剥离。
  await runCheck('P2-TC05 旧配置含自定义 Bing 端点读路径彻底剥离：sanitizeTranslationConfig({endpoint:"www.bing.com"}) → 产物零 endpoint 键（含 bing-web）+ 请求构造仍严格 cn.bing.com（loopback 出站主机集恒默认域 + 环回）', async () => {
    const clean = translationCore.sanitizeTranslationConfig({
      engines: [{ id: 'seed-bing-web', kind: 'bing-web', enabled: true, order: 0, endpoint: 'www.bing.com' }],
    });
    const bing = clean.engines.find((e) => e.id === 'seed-bing-web');
    assert.ok(bing, 'bing-web 条目被 sanitize 丢弃（误禁引擎面）');
    assert.ok(!('endpoint' in bing), `bing-web 旧 endpoint 未剥离（读路径残留）：${JSON.stringify(bing)}`);
    assert.equal(bing.enabled, true, '剥离 endpoint 时误禁引擎（enabled 面漂移）');
    const r = await driveBing({ id: 'seed-bing-web', kind: 'bing-web', endpoint: 'www.bing.com' });
    assert.ok(r.ok, `旧 endpoint 脏值出站应仍成功（剥离+硬锁双保险）：${r.error}`);
    assert.deepEqual(
      r.outboundHosts,
      ['cn.bing.com', '127.0.0.1', 'cn.bing.com', '127.0.0.1'],
      `旧 endpoint 脏值出站主机漂移（应恒 cn.bing.com）：${r.outboundHosts.join(',')}`,
    );
  });

  // P2-TC06（边界值）：旧配置含空白端点字段读路径安全清洗不报错。
  await runCheck('P2-TC06 旧配置含空白端点字段读路径安全清洗不报错：endpoint ""/"   "/null/数字 四形态 → sanitize 零报错、零 endpoint 键、引擎保持默认启用；幂等（二次 sanitize 产物形态一致）', () => {
    assert.doesNotThrow(() => {
      for (const dirty of ['', '   ', null, 42] as unknown[]) {
        const clean = translationCore.sanitizeTranslationConfig({
          engines: [{ id: 'seed-bing-web', kind: 'bing-web', enabled: true, order: 0, endpoint: dirty as string }],
        });
        const bing = clean.engines.find((e) => e.id === 'seed-bing-web');
        assert.ok(bing, `空白 endpoint 形态 ${JSON.stringify(dirty)} 引擎被误丢`);
        assert.ok(!('endpoint' in bing), `空白/非串 endpoint 形态 ${JSON.stringify(dirty)} 产出 endpoint 键`);
        assert.equal(bing.enabled, true, `空白 endpoint 形态 ${JSON.stringify(dirty)} 误禁引擎`);
      }
    }, '清洗逻辑对空串/纯空白/非串 endpoint 抛异常');
    // 幂等：输入已剥离形态 → 产物形态一致（重复读取稳定）。
    const once = translationCore.sanitizeTranslationConfig({
      engines: [{ id: 'seed-bing-web', kind: 'bing-web', enabled: true, order: 0 }],
    });
    const twice = translationCore.sanitizeTranslationConfig(once);
    assert.deepEqual(twice, once, 'sanitize 非幂等（重复读取形态漂移）');
    // 既有兜底面：DEFAULT_BING_WEB_DOMAIN 出厂域字面保持（引擎默认域真相源仍在 core）。
    assert.equal(translationCore.DEFAULT_BING_WEB_DOMAIN, 'cn.bing.com', 'DEFAULT_BING_WEB_DOMAIN 被误改（出厂域漂移）');
  });

  // P2-TC07（异常路径）：旧配置含带协议脏值端点不污染 Bing 请求域名。
  await runCheck('P2-TC07 旧配置含带协议脏值端点不污染 Bing 请求域名：endpoint "https://dirty.example.com/translate?a=1" → sanitize 剥离零键 + 请求构造零 URL 解析异常、出站主机集恒 [cn.bing.com, 127.0.0.1]、脏主机零出站、全链出译文', async () => {
    const clean = translationCore.sanitizeTranslationConfig({
      engines: [{ id: 'seed-bing-web', kind: 'bing-web', enabled: true, order: 0, endpoint: 'https://dirty.example.com/translate?a=1' }],
    });
    const bing = clean.engines.find((e) => e.id === 'seed-bing-web');
    assert.ok(bing && !('endpoint' in bing), `带协议脏值未剥离：${JSON.stringify(bing)}`);
    const r = await driveBing({ id: 'seed-bing-web', kind: 'bing-web', endpoint: 'https://dirty.example.com/translate?a=1' });
    assert.ok(r.ok, `带协议脏值出站应零异常出译文（URL 解析异常/SSRF 漂移 = 红）：${r.error}`);
    assert.deepEqual(
      r.outboundHosts,
      ['cn.bing.com', '127.0.0.1', 'cn.bing.com', '127.0.0.1'],
      `脏协议值污染出站主机（https://https:// 或域漂移面）：${r.outboundHosts.join(',')}`,
    );
    assert.ok(!r.outboundHosts.includes('dirty.example.com'), '出站请求打到脏 endpoint 主机（SSRF 域漂移行为证据）');
    assert.equal(r.text, '端点收窄面'.repeat(6), '脏值形态译文不符');
  });

  // P2-TC08（异常路径）：保存配置传入遗留端点字段时被剥离不回流生效。
  await runCheck('P2-TC08 保存配置传入遗留端点字段时被剥离不回流生效：模拟旧客户端保存载荷携带 bing-web endpoint="custom.bing.test" → sanitize 写前清洗零键；绕过 sanitize 直建组（写路径透传面）→ makeBingWeb 恒 cn.bing.com、脏主机零出站、译文正常', async () => {
    // 写路径清洗面：再读产物零 endpoint 键（脏字段不回流落盘生效）。
    const saved = translationCore.sanitizeTranslationConfig({
      engines: [{ id: 'bing-web', kind: 'bing-web', enabled: true, order: 0, endpoint: 'custom.bing.test' }],
    });
    const bing = saved.engines.find((e) => e.id === 'bing-web');
    assert.ok(bing && !('endpoint' in bing), `保存载荷 endpoint 未剥离（脏字段回流面）：${JSON.stringify(bing)}`);
    // 双保险面：调用方绕过 sanitize 直接构造引擎对象 → makeBingWeb 仍硬锁 cn.bing.com。
    const r = await driveBing({ id: 'bing-web', kind: 'bing-web', endpoint: 'custom.bing.test' });
    assert.ok(r.ok, `绕过 sanitize 直建组应仍成功（硬锁面）：${r.error}`);
    assert.deepEqual(
      r.outboundHosts,
      ['cn.bing.com', '127.0.0.1', 'cn.bing.com', '127.0.0.1'],
      `绕过 sanitize 后出站主机漂移（应恒 cn.bing.com）：${r.outboundHosts.join(',')}`,
    );
    assert.ok(!r.outboundHosts.includes('custom.bing.test'), '出站请求打到遗留 endpoint 主机（写路径透传行为证据）');
    // 结构面（剥注释判定——说明性注释提及 ctx.entry.endpoint 不算消费面）：makeBingWeb 代码体
    // 忽略 ctx.entry.endpoint（host 装配恒常量，void ctx 声明形态）。
    const fnBody = stripComments(jsFnBodyEngines('makeBingWeb'));
    assert.ok(fnBody !== '', 'makeBingWeb 缺失');
    assert.ok(fnBody.includes('void ctx'), 'makeBingWeb 缺 void ctx（endpoint 非消费声明形态，沿 alibaba/volcengine 先例）');
    assert.ok(!fnBody.includes('ctx.entry.endpoint'), 'makeBingWeb 函数体仍消费 ctx.entry.endpoint（endpoint 恒剥离违约）');
    assert.ok(fnBody.includes('DEFAULT_BING_WEB_DOMAIN'), 'makeBingWeb 未引用 DEFAULT_BING_WEB_DOMAIN（默认域装配丢失）');
    // 全源码代码面 ctx.entry.endpoint 唯一消费点 = 0（makeBingWeb 收窄后五适配器全零消费）。
    const allCode = stripComments(enginesSrc);
    const hits = allCode.split('ctx.entry.endpoint').length - 1;
    assert.equal(hits, 0, `engines 代码面 ctx.entry.endpoint 消费点应 0（全引擎剥离），实得 ${hits}`);
  });

  // P2-TC09（并发与状态）：双端设置页探测重排后首位优先标识同步刷新无端点框。
  await runCheck('P2-TC09 双端设置页探测重排后首位优先标识同步刷新无端点框：runTranslationProbe apply 分支按 appliedOrder 重排 t.engines（order 连续重赋）→ trEnginesSorted 升序 + tr-eng-first v-if order===0 数据面自动移位；重排链零 endpoint 引用；桌面/网页版同一 ConfigPage 源渲染 = 双端一致（web-bridge 复用面）', () => {
    const probeBody = jsFnBody(configPageSrc, 'runTranslationProbe');
    assert.ok(probeBody.includes('appliedOrder'), '探测 apply 重排链缺失（appliedOrder 消费面）');
    assert.ok(probeBody.includes('order: i'), '重排后 order 未连续重赋（首位优先标识判定数据面断裂）');
    assert.ok(!probeBody.includes('endpoint'), '探测重排链残留 endpoint 引用（旧端点字段回流面）');
    const computedBody = jsFnBody(configPageSrc, 'trEnginesSorted');
    assert.ok(computedBody.includes('.sort((a, b) => a.order - b.order)'), 'trEnginesSorted 升序排序缺失（重排后首位判定漂移）');
    // 首位标识 = order===0 判定 + v-for 复用（重排后标识自动移位到新首位）。
    const listBlock = engineListBlock();
    assert.ok(listBlock.includes('v-if="engine.order === 0"') && listBlock.includes('tr-eng-first'), '首位「优先」标识判定缺失');
    assert.ok(!listBlock.includes('tr-eng-endpoint'), '重排渲染行仍含端点输入框（回流面）');
    // 双端一致性 = 网页版复用同一 ConfigPage 组件（web-bridge 挂载面），无桌面端专属分支。
    const webBridgeSrc = read('src/renderer/web/web-bridge.ts');
    assert.ok(!webBridgeSrc.includes('tr-eng-endpoint') && !webBridgeSrc.includes('endpoint'), 'web-bridge 残留 endpoint 字面（双端渲染分叉面）');
    assert.ok(!configPageSrc.includes('isWebRuntime') || engineListBlock().includes('trEnginesSorted'), '引擎行渲染缺双端共用 v-for（双端一致性载体）');
  });

  // ── 邻面收口（types 注释形态钉；计划 P2.1 条 3） ──
  console.log('=== 邻面组（types/config.ts 注释形态） ===');

  await runCheck('P2-邻面 TranslationEngineConfig.endpoint 注释形态：存量配置兼容只读废键、5 引擎固定官方域、sanitize 统一剥离（endpoint?: string 字段保留供存量反序列化）', () => {
    const fieldAt = typesSrc.indexOf('endpoint?: string;');
    assert.ok(fieldAt > -1, 'endpoint?: string 字段缺失（存量配置反序列化面断裂）');
    // 注释块 = 字段前紧邻的连续 // 注释行（CRLF/LF 双形态容忍——读原文不归一换行）。
    const before = typesSrc.slice(0, fieldAt);
    const commentLines: string[] = [];
    for (const rawLine of before.split(/\r?\n/).reverse()) {
      const line = rawLine.trim();
      if (line.startsWith('//')) commentLines.push(line);
      else if (line === '') continue;
      else break;
    }
    const fieldBlock = commentLines.reverse().join('\n');
    assert.ok(fieldBlock !== '', 'endpoint 字段前无注释块');
    assert.ok(fieldBlock.includes('剥离'), 'endpoint 注释缺「sanitize 统一剥离」口径');
    assert.ok(fieldBlock.includes('官方域'), 'endpoint 注释缺「5 引擎固定官方域」口径');
    assert.ok(fieldBlock.includes('兼容') || fieldBlock.includes('存量'), 'endpoint 注释缺「存量配置兼容」口径');
    // core 侧 ENDPOINT_STRIP_KINDS 收窄面：剥离逻辑不再按 kind 区分（全引擎剥离——常量应删除）。
    assert.ok(!coreSrc.includes('ENDPOINT_STRIP_KINDS'), 'core 残留 ENDPOINT_STRIP_KINDS（按 kind 分流剥离应随 bing-web 收窄删除）');
    assert.ok(!coreSrc.includes('bing-web 保留'), 'core 注释残留「bing-web endpoint 保留」旧口径（全引擎剥离后应清）');
  });

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

/** ConfigPage 函数体切片：自 `function <name>(`（含 async/computed 面形态）起，圆括号配平后
 *  花括号深度归零（ui-v2-p8 jsFnBody 同款；computed 形态经 const 声明另行匹配）。 */
function jsFnBody(src: string, name: string): string {
  // computed 形态：const trEnginesSorted = computed<...>(() => { ... });
  const computedAt = src.indexOf(`const ${name} = computed`);
  if (computedAt > -1) {
    const arrowAt = src.indexOf('=>', computedAt);
    const bodyAt = src.indexOf('{', arrowAt);
    return bodyAt > -1 ? balancedBlock(src, bodyAt) : '';
  }
  const fnAt = src.indexOf(`function ${name}(`);
  if (fnAt === -1) return '';
  const parenAt = fnAt + `function ${name}(`.length - 1;
  let depth = 0;
  let bodyAt = -1;
  for (let i = parenAt; i < src.length; i += 1) {
    if (src[i] === '(') depth += 1;
    else if (src[i] === ')') {
      depth -= 1;
      if (depth === 0) {
        bodyAt = src.indexOf('{', i);
        break;
      }
    }
  }
  return bodyAt > -1 ? balancedBlock(src, bodyAt) : '';
}

/** 花括号配平切片（自 bodyAt 的 '{' 起深度归零止）。 */
function balancedBlock(src: string, bodyAt: number): string {
  let depth = 0;
  for (let i = bodyAt; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(bodyAt, i + 1);
    }
  }
  return '';
}

/** engines 模块函数体切片（makeBingWeb 等；jsFnBody 同款切法）。 */
function jsFnBodyEngines(name: string): string {
  return jsFnBody(enginesSrc, name);
}

void main();
