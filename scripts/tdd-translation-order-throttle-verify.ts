// scripts/tdd-translation-order-throttle-verify.ts
// P3 翻译按序连续释放 + 流式节流修复 + 交互打磨 契约卷（2026-11-27-ui-skill-translation-composer 批次）。
// 规格 = docs/plans/2026-11-27-ui-skill-translation-composer/01-实现细节.md §3（§3.1.1 精确算法 /
// §3.2.1 节流状态机 / §3.3.3 复制所见即所得 / §3.3.4 ThinkingBlock 双重根因修复）；测试用例 =
// 同目录 02-测试用例清单.md §3（P3-N1–P3-C2，14 条）及 §5 X-E1；03-实施计划.md §0.2 R2。
//
// 覆盖（check() 计数，失败 exit 1）：
//   · 纯函数 selectContiguousPrefixSegments（tsx 直跑单测）：
//     - P3-N1 乱序到达：段 1/段 2（含免译中文段）先于段 0 完成 → translating 态严格 released=[]；
//       段 0 到达瞬间按序一次释放 [0,1,2]；段 3 到达释放全 4 段
//     - P3-N2 首段免译 + 后方免译代码块被未译段阻挡不提前泄露
//     - P3-E1 段 0 成功段 1 抛错 → error 态保留已译段（不静默吞掉）
//     - done/stopped 态全量按 index 升序（乱序输入也升序）
//     - P3-B1 全免译消息 T=0 完整呈现 + 单段边界 + 空段/totalSegments=0 + 空译文串不算完成
//     - P3-C2 连续快照下 contiguousCount 单调不回退 + 迟到整段重写（段内全量替换）不回退
//   · 定时器行为 createTrailingThrottle（真实 setTimeout）：
//     - P3-N3 高频连续 schedule（每 20ms 持续 500ms、周期 100ms）必须多次周期触发（非防抖饿死）
//       + 停止后恰好一次尾拍补齐且 fn 携带最新正文
//     - P3-B3 极短流（单次 schedule 即停）在一个周期内尾拍补齐
//     - cancel 清理干净（挂起定时器 + 脏位）+ isPending 可观测
//     - P3-E2 首拍 fn 抛错后状态机不腐化（状态复位先于 fn 调用），下一拍恢复执行
//   · 组件源码契约：
//     - TranslationChrome 翻译中进度文本（翻译中 X/Y 段 / 翻译中…）+ 计数 props（P3-N4）
//     - TranslationViewport --live 条件类 + done 态解除 240px 硬限高 + 进度条非 translating 隐藏
//       + A1-G2 零裁切守卫（P3-N5）
//     - MessageBubble done 态复制所见译文、回退原文、统一 copyTextToClipboard、零裸
//       navigator.clipboard（P3-N6/P3-B2/R2/X-E1）
//     - MessageList / MessageBubble / ThinkingBlock 三挂载点传计数 props（P3-N4）
//     - ThinkingBlock watch(bodyEl, …, { flush: 'post', immediate: true }) 初始化 ctrl + 旧一次性
//       onMounted 绑定删除（P3-N7）
//     - ChatPage createTrailingThrottle(…, 1300) 替换防抖 + !entryActive / 停止翻译 / onUnmounted
//       三处 cancel（P3-N3 接线 + 防泄漏）
//     - use-translation-display 消费 selectContiguousPrefixSegments + 暴露 translatedCount /
//       releasedCount / totalSegments / shimmerVisible 修正公式
//     - P3-E1(补) 段 0 失败段 1 成功：translating 不跳号泄露 / error 保留已译段（P3-9，2026-11-28 round-001）
//     - P3-C1 转真实 Pinia useTranslationStore 行为（切回原文后迟到段/终态不翻回译文 + 跨会话
//       不串台 + 迟到整段重写幂等；P3-9）
//     - P2-9 translation-store finalize 两入口 stopped 守卫（真实 store 行为）+ ChatPage
//       hasActiveStreamTranslation 统一活跃判定四处接线（源码契约）
//     - M-B-1（2026-11-29 round-002）：finalize 两入口对 rejected:* 确定性拒绝占位同样跳过迁移
//       （零落库全文 START、零 message/thinking 幽灵条目、视图态不被翻回；真实 store 行为）
//     - P2-10 ChatPage 切会话 watch / 流式 watch sid!==prevSid 双 cancel + throttle 回调同步读
//       store.streamingContent/streamingThinking（源码契约）
//     - P2-11 translation-service 复用 entry：failed 段复位 pending 重译 + error 态粘性清位
//       （真实 service/engines vm 装载 + transport seam，模式沿 tdd-message-translate-verify）
//     - P3-7 进度文本 margin-left:auto 右锚 + --adjacent 扩 translating；P3-8 done 态复制
//       终态全文直取 selectContiguousPrefixSegments（零 50ms 节流窗漏末段）
//
//   R2-B（2026-11-28 review round2，四缺陷收口）：
//     - R2-P2-3 rejected:* 占位 stop：本地收口 stopped + showingTranslation=false + 零 IPC；
//       普通条目 translateStop=false/抛错 → 本地收口 stopped（不停留占位态等 1.3s 追译复活）
//     - R2-P2-3 start 重复被拒：同 key 旧占位非 stopped 保留其 showingTranslation（确定性拒绝
//       不闪烁回译文）；stopped 旧占位显式重开回 true
//     - R2-P2-4 ChatPage watch 声明序：切会话 cancel watch 早于两个流式 watch（源码顺序断言 +
//       行为双保险：切回后台已累积新段的会话追译排程不被同 tick 误杀，尾拍 START 落到新会话）
//     - R2-P2-3（配合 R2-P2-4 watch 序同批落地）hasActiveStreamTranslation 排除 rejected:*（确定性
//       拒绝不周期重试，行为卷断言零周期重复 START）
//     - R2-P2-5 translation-service 在飞批中并发 START：seg0 保持 failed 不复位、entry.error
//       不被清空、segB 零重译（已在飞段不重复入批）、批收尾仍 error（真实 vm 装载 + 挂起 transport）
//
//   F 组行为卷说明：ChatPage <script setup> 源码切片（hasActiveStreamTranslation + 两个 throttle +
//   全部引用 throttle 的 watch 块，按源码声明序）在真实 Vue watch/reactive + 真实
//   createTrailingThrottle + 真实 useTranslationStore（D 组 window 垫片）中执行；session store 以
//   reactive 最小 stub 顶替（被测对象是 watch 接线与门控谓词，非 streamingContent 语义）； incidental
//   绑定（error/notice/dragActive/planStore/taskStore 等）给 no-op stub。
//
// RED 留证：对未实现工作树首跑 → 命名导入 selectContiguousPrefixSegments / createTrailingThrottle
// 链接失败崩溃（trailing-throttle.ts 不存在 + translation-core 未导出），exit ≠ 0；2026-11-28
// round-001 增补（P2-9/P2-10/P2-11/P3-7/P3-8/P3-9）对未修复工作树首跑 → D 组 stopped 守卫、
// E 组 failed 段复位、C 组接线/样式断言按条目逐条红；2026-11-29 round-002 增补（M-B-1 finalize
// rejected:* 跳过迁移）对未修复工作树首跑 → D 组 M-B-1(1)/(2) 逐条红（本次实测留证 57 通过 / 2 失败）。
// 运行：node node_modules/tsx/dist/cli.mjs scripts/tdd-translation-order-throttle-verify.ts
// （M3 修正 2026-11-28：原「登记注册由 P5 点统一收口，本卷不登记 scripts/selftest-static-list.txt」
//  注记已过时——本卷已登记入静态清单（尾段，全量 317 项），故更新此行。）

import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as ts from 'typescript';
import * as vm from 'node:vm';
import { createPinia, setActivePinia } from 'pinia';
import {
  selectContiguousPrefixSegments,
  type TranslatedSegment,
  type TranslationEventPayload,
  type TranslationStateView,
  type TranslationTarget,
} from '../src/shared/translation-core';
import * as translationCore from '../src/shared/translation-core';
import { IPC_CHANNELS } from '../src/shared/constants';
import { createTrailingThrottle, type TrailingThrottleHandle } from '../src/renderer/utils/trailing-throttle';
import { useTranslationStore } from '../src/renderer/stores/translation-store';
import { nextTick, reactive, ref, watch } from 'vue';

let pass = 0;
let fail = 0;
function check(name: string, fn: () => void): void {
  try { fn(); pass++; console.log(`  ✅ ${name}`); }
  catch (e) { fail++; console.log(`  ❌ ${name} — ${(e as Error).message.split('\n')[0]}`); }
}
async function checkAsync(name: string, fn: () => Promise<void>): Promise<void> {
  try { await fn(); pass++; console.log(`  ✅ ${name}`); }
  catch (e) { fail++; console.log(`  ❌ ${name} — ${(e as Error).message.split('\n')[0]}`); }
}

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
function read(rel: string): string {
  return readFileSync(`${repoRoot}/${rel}`, 'utf8');
}
function styleSection(vueSrc: string): string {
  const m = /<style[^>]*>([\s\S]*?)<\/style>/.exec(vueSrc);
  assert.ok(m, '未找到 <style> 段');
  return m[1];
}
/** 剔除块注释后的文本——断言只认声明本身，不认注释里的提及（tdd-chat-ui-parity 同口径）。 */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '');
}
/** 从锚点下标起切配平的 {…} 块。 */
function blockFrom(src: string, startIdx: number): string {
  const open = src.indexOf('{', startIdx);
  assert.ok(open > -1, '锚点后未找到 {');
  let depth = 0;
  for (let i = open; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(open, i + 1);
    }
  }
  assert.fail('样式块花括号不配平');
}
function ruleBlock(src: string, selector: string): string {
  const idx = src.indexOf(selector);
  assert.ok(idx > -1, `样式源中未找到选择器字面 ${selector}`);
  return blockFrom(src, idx);
}

// ── 纯函数测试辅助 ───────────────────────────────────────────────────────────
function seg(index: number, translated: string | null): TranslatedSegment {
  return { index, translated };
}
function indices(released: readonly TranslatedSegment[]): number[] {
  return released.map((s) => s.index);
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

// ── D 组辅助：真实 Pinia useTranslationStore 的 window 垫片（localStorage 持久化 + claudeLink 桥） ──
// window 在本模块 import 阶段缺席（translation-store 顶层 web-bridge 钩子按缺席跳过，零动态 import
// 副作用）；垫片在模块体（import 之后）安装，store 运行期（toggleShowing 持久化 / restore 拉取 /
// finalize 迁移 START）经 window.claudeLink 可观测。
const lsMap = new Map<string, string>();
/** R2-B：START 拒绝开关（true → translateStart 返回 {ok:false}，模拟确定性拒绝），默认恒成功。 */
let startRejectMode = false;
const startRejectError = '未启用任何翻译引擎（fixture 确定性拒绝）';
/** R2-B：translateStop 观测与可配置结果（记录调用 id；stopResult=false 模拟主进程查无此 id）。 */
const stopCalls: string[] = [];
let stopResult = true;
let stopShouldThrow = false;
(globalThis as any).window = {
  localStorage: {
    getItem: (k: string): string | null => (lsMap.has(k) ? (lsMap.get(k) as string) : null),
    setItem: (k: string, v: string): void => { lsMap.set(k, v); },
    removeItem: (k: string): void => { lsMap.delete(k); },
    get length(): number { return lsMap.size; },
    key: (i: number): string | null => Array.from(lsMap.keys())[i] ?? null,
  },
  claudeLink: {
    /** finalize 迁移 START 观测点：记录 (sessionId, target, sourceText)，恒成功返回新 translationId。 */
    translateStart: async (sessionId: string, target: TranslationTarget, sourceText: string) => {
      finalizeStartCalls.push({ sessionId, target, sourceText });
      if (startRejectMode) return { ok: false as const, error: startRejectError };
      return { ok: true as const, translationId: `tr-${finalizeStartCalls.length}` };
    },
    translateStop: async (translationId: string) => {
      stopCalls.push(translationId);
      if (stopShouldThrow) throw new Error('bridge down (fixture)');
      return stopResult;
    },
    translateRetry: async () => true,
    /** restore 拉取回显当前投影（幂等 no-op 化，防 finalize 内 void restore 异步摘除新建条目干扰断言）。 */
    getTranslationStates: async (sessionId: string): Promise<TranslationStateView[]> => {
      if (!dStore) return [];
      return Object.values(dStore.byId)
        .filter((e) => e.sessionId === sessionId)
        .map((e) => ({
          translationId: e.translationId,
          sessionId: e.sessionId,
          target: e.target,
          status: e.status,
          segments: [...e.segments].sort((a, b) => a.index - b.index),
          totalSegments: e.totalSegments,
          ...(e.error !== undefined ? { error: e.error } : {}),
        }));
    },
  },
};
const finalizeStartCalls: Array<{ sessionId: string; target: TranslationTarget; sourceText: string }> = [];
let dStore: ReturnType<typeof useTranslationStore> | null = null;
function evtP(
  translationId: string,
  sessionId: string,
  target: TranslationTarget,
  kind: TranslationEventPayload['kind'],
  o: { idx?: number; text?: string; total?: number } = {},
): TranslationEventPayload {
  return { translationId, sessionId, target, kind, totalSegments: o.total, segmentIndex: o.idx, text: o.text };
}

// ── E 组辅助：P2-11 vm 整模块装载（真实 service + 真实 engines；stub 依赖 + transport seam）──
// 模式沿 tdd-message-translate-verify 行为卷：TS→CJS 转译整模块入 vm，require 垫片把
// config-manager / logger / push-bus / electron 替为手写 stub（push-bus 捕获推送帧；electron 提供
// resolveProxy fake），node:crypto 与 shared/translation-core 走真实模块；模块私有三表经源尾
// __p5hooks 观测。每例独立装载一份全新模块（模块级三表/冷却表隔离）。引擎尝试零真实 HTTP。
const serviceSrcP2 = read('src/main/modules/translation-service.ts');
const enginesSrcP2 = read('src/main/modules/translation-engines.ts');

const HOOKS_SUFFIX_P2 = `
; if (typeof __p5hooks === 'function') __p5hooks({
  translations: (typeof translations !== 'undefined') ? translations : null,
  bySession: (typeof bySession !== 'undefined') ? bySession : null,
  segmentCache: (typeof segmentCache !== 'undefined') ? segmentCache : null,
});
`;

interface P2Hooks {
  translations: Map<string, any> | null;
  bySession: Map<string, Set<string>> | null;
  segmentCache: Map<string, Map<string, string>> | null;
}

interface P2Push {
  channel: string;
  payload: { kind: string; translationId: string; sessionId: string; segmentIndex?: number; text?: string; error?: string };
}

function transpileP2(src: string): string {
  return ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  }).outputText;
}

function runInVmP2(js: string, extraGlobals: Record<string, unknown>, requireShim: (spec: string) => unknown): Record<string, unknown> {
  const moduleObj: { exports: unknown } = { exports: {} };
  const factory = vm.runInNewContext(
    `(function(require, exports, module, __filename, __dirname){ ${js}\n})`,
    vm.createContext({ setTimeout, clearTimeout, Buffer, console, URL, URLSearchParams, AbortController, ...extraGlobals }),
  ) as (r: unknown, e: unknown, m: { exports: unknown }, f: string, d: string) => void;
  factory(requireShim, moduleObj.exports, moduleObj, 'm.ts', repoRoot);
  return moduleObj.exports as Record<string, unknown>;
}

/** 装载一份全新 engines+service（stub 依赖 + seam transport）；responder 按段文本决定应答。
 *  R2-B：应答可为 Promise（transport resolve(p) 采纳之）——用于把在飞段挂起构造 running 窗口。 */
type P2Responder =
  | { ok: true; text: string }
  | { ok: false; error: string }
  | Promise<{ ok: true; text: string } | { ok: false; error: string }>;
function loadP2Service(responder: (segment: string) => P2Responder): {
  mod: any;
  hooks: P2Hooks;
  pushes: P2Push[];
  calls: Array<{ engineKind: string; segment: string }>;
} {
  const fakeEnv: Record<string, string | undefined> = {};
  const fakeProcess = { env: fakeEnv, getBuiltinModule: (name: string) => require(name) };
  const fakeElectron = { session: { defaultSession: { resolveProxy: async () => 'DIRECT' } } };
  const pushes: P2Push[] = [];
  const config = { apiKey: '', apiBaseUrl: '' };
  const configStub = { getConfig: () => config, saveConfig: (p: Record<string, unknown>) => Object.assign(config, p) };
  const loggerStub = { logger: { warn: () => {}, error: () => {}, info: () => {}, debug: () => {} } };
  const pushBusStub = {
    pushToMainWindow: (channel: string, payload: unknown) => {
      pushes.push({ channel, payload: payload as P2Push['payload'] });
    },
  };
  const calls: Array<{ engineKind: string; segment: string }> = [];
  const transport = (req: { engineKind: string; segment: string; signal: AbortSignal }) =>
    new Promise<{ ok: true; text: string } | { ok: false; error: string }>((resolve) => {
      calls.push({ engineKind: req.engineKind, segment: req.segment });
      resolve(responder(req.segment));
    });
  const hooks: P2Hooks = { translations: null, bySession: null, segmentCache: null };
  // ── 1) 装载 translation-engines（每例全新实例：模块级 transport 注入位/token 缓存随例隔离） ──
  const enginesRequire = (spec: string): unknown => {
    switch (spec) {
      case 'node:crypto':
      case 'node:https':
      case 'node:http':
      case 'node:tls':
        return require(spec);
      case 'electron':
        return fakeElectron;
      case '../utils/logger':
        return loggerStub;
      case '../../shared/translation-core':
        return translationCore;
      default:
        throw new Error(`P2-11 行为卷 engines require 垫片未映射的模块：${spec}`);
    }
  };
  const enginesMod = runInVmP2(transpileP2(enginesSrcP2), { process: fakeProcess }, enginesRequire);
  // ── 2) 装载 translation-service（./translation-engines → 上面那份全新实例） ──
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
        throw new Error(`P2-11 行为卷 service require 垫片未映射的模块：${spec}（隔离哨兵：出现未映射 import 即装载失败）`);
    }
  };
  const mod = runInVmP2(
    transpileP2(serviceSrcP2 + HOOKS_SUFFIX_P2),
    {
      process: fakeProcess,
      __p5hooks: (h: P2Hooks) => {
        hooks.translations = h.translations;
        hooks.bySession = h.bySession;
        hooks.segmentCache = h.segmentCache;
      },
    },
    serviceRequire,
  );
  (mod as any).__setTranslationTransportForTest(transport);
  return { mod, hooks, pushes, calls };
}

async function waitForP2(fn: () => boolean, timeoutMs = 4000, label = ''): Promise<void> {
  const started = Date.now();
  while (!fn()) {
    if (Date.now() - started > timeoutMs) assert.fail(`等待超时：${label}`);
    await sleep(25);
  }
}

// ── F 组辅助：ChatPage <script setup> 源码切片真实执行（R2-P2-4 watch 声明序 + rejected 门控行为卷）──

const chatPageSrcR2 = read('src/renderer/pages/ChatPage.vue');
const chatPageScriptR2 = ((): string => {
  const m = /<script[^>]*\bsetup\b[^>]*>([\s\S]*?)<\/script>/.exec(chatPageSrcR2);
  assert.ok(m, 'ChatPage.vue 未找到 <script setup> 段');
  return m[1];
})();

/** 剔除 // 行注释与块注释（字符串字面量原样保留）——断言与括号配平只认代码不认注释。 */
function stripCommentsR2(src: string): string {
  let out = '';
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '\'' || ch === '"' || ch === '`') {
      const q = ch;
      out += ch;
      i += 1;
      while (i < src.length && src[i] !== q) {
        if (src[i] === '\\') { out += src[i] + (src[i + 1] ?? ''); i += 2; continue; }
        out += src[i];
        i += 1;
      }
      out += q;
      i += 1;
      continue;
    }
    if (ch === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/** 从 openIdx 的 '(' 起做字符串/注释感知的括号配平，返回配平 ')' 下标。 */
function balancedParenR2(src: string, openIdx: number): number {
  let depth = 0;
  let i = openIdx;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '\'' || ch === '"' || ch === '`') {
      const q = ch;
      i += 1;
      while (i < src.length && src[i] !== q) {
        if (src[i] === '\\') i += 1;
        i += 1;
      }
    } else if (ch === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i += 1;
    } else if (ch === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i += 1;
      i += 2;
    } else if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) return i;
    }
    i += 1;
  }
  assert.fail('watch(...) 括号不配平');
}

const chatPageCodeR2 = stripCommentsR2(chatPageScriptR2);

/** 抽取 script 中全部引用两个流式追译 throttle 的顶层 watch(...) 调用块（按源码声明序）。 */
function extractThrottleWatchesR2(code: string): Array<{ text: string; index: number }> {
  const out: Array<{ text: string; index: number }> = [];
  const re = /(^|[^\w$])watch\s*\(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(code)) !== null) {
    const openIdx = code.indexOf('(', m.index + m[0].length - 1);
    const closeIdx = balancedParenR2(code, openIdx);
    const text = code.slice(m.index + m[1].length, closeIdx + 1);
    if (text.includes('streamFollowThrottle') || text.includes('thinkingFollowThrottle')) {
      out.push({ text, index: m.index + m[1].length });
    }
  }
  assert.ok(out.length >= 3, `引用流式追译 throttle 的 watch 块应 ≥3（两个流式 + 切会话 cancel），实得 ${out.length}`);
  return out;
}

interface R2WatchHandles {
  streamFollowThrottle: TrailingThrottleHandle;
  thinkingFollowThrottle: TrailingThrottleHandle;
  hasActiveStreamTranslation: (sid: string | undefined | null, kind: 'stream' | 'thinking-stream') => boolean;
}

/**
 * 从 ChatPage 当前源码切片构建 watch 行为 harness：hasActiveStreamTranslation + 两个 throttle +
 * 全部引用 throttle 的 watch 块（按源码声明序）在真实 Vue watch/reactive + 真实
 * createTrailingThrottle + 真实 useTranslationStore（D 组 window 垫片）中执行。
 * 调度语义真实口径（R3-F3/F-B-1 修正，勿再写「声明序即执行序」）：Vue 3.5.38 对同组件 PRE
 * watcher 统一 job.id = instance.uid（augmentJob），queueJob 对同 id 追加式插入 → 同 flush 内
 * 按**触发到达序**执行，不按声明序。本 harness 忠实复现 ChatPage watch 执行语义的保真依据：
 * ①两侧同为到达序——切片 watch 与 ChatPage 实例 watch 在各自上下文的同 flush 内均按触发到达
 * 序跑，语义等价；②切会话 cancel watch 为 flush:'sync' 完全绕过调度队列，sid 变更瞬间同步生效
 * （先于一切 pre 队列 job，与触发序无关）。
 * caveat（R3-F3/M-B-2）：harness 切片 watch 无组件实例（job.id=null → getId -1）与 ChatPage 实例
 * watcher（job.id = instance.uid）的 job.id 形态不同，两形态在同 flush 内均为到达序；若未来 Vue
 * 改变同 id job 的排序策略，须以真实挂载组件级 E2E 复核本 harness 的保真性（口径同 ChatPage.vue
 * 切会话 watch 注释及本文件 F 组 R2-B(源码) flush:'sync' 断言理由）。
 * session store 以 reactive 最小 stub 顶替（被测对象是 watch 接线与门控谓词）。
 */
function buildR2WatchHarness(): {
  store: { activeSession: { id: string } | null; streamingContent: string; streamingThinking: string };
  translationStore: ReturnType<typeof useTranslationStore>;
  displayContent: ReturnType<typeof ref<string>>;
  streamFollowThrottle: TrailingThrottleHandle;
  thinkingFollowThrottle: TrailingThrottleHandle;
} {
  setActivePinia(createPinia());
  const translationStore = useTranslationStore();
  dStore = translationStore; // restore/getTranslationStates 垫片挂本 store
  const store = reactive({
    activeSession: null as { id: string } | null,
    streamingContent: '',
    streamingThinking: '',
  });
  const displayContent = ref('');
  const displayThinking = ref('');
  const watches = extractThrottleWatchesR2(chatPageCodeR2);
  const hasIdx = chatPageCodeR2.indexOf('function hasActiveStreamTranslation');
  assert.ok(hasIdx > -1, 'ChatPage 源码未找到 hasActiveStreamTranslation');
  assert.ok(hasIdx < watches[0].index, 'hasActiveStreamTranslation 应声明在首个 throttle watch 之前');
  const sliceA = chatPageCodeR2.slice(hasIdx, watches[0].index);
  const wrapperTs = `
function __r2Setup(ctx) {
  const store = ctx.store;
  const translationStore = ctx.translationStore;
  const displayContent = ctx.displayContent;
  const displayThinking = ctx.displayThinking;
  const createTrailingThrottle = ctx.createTrailingThrottle;
  const watch = ctx.watch;
  const sending = ctx.sending;
  const error = ctx.chatError;
  const notice = ctx.notice;
  const dragActive = ctx.dragActive;
  let dragCounter = ctx.dragCounter;
  const planStore = ctx.planStore;
  const taskStore = ctx.taskStore;
${sliceA}
${watches.map((w) => `${w.text};`).join('\n')}
return { streamFollowThrottle, thinkingFollowThrottle, hasActiveStreamTranslation };
}
`;
  const js = ts.transpileModule(wrapperTs, {
    compilerOptions: { module: ts.ModuleKind.None, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const setup = new Function(`${js}\nreturn __r2Setup;`)() as (ctx: Record<string, unknown>) => R2WatchHandles;
  const handles = setup({
    store,
    translationStore,
    displayContent,
    displayThinking,
    createTrailingThrottle,
    watch,
    sending: ref(false),
    chatError: ref(null),
    notice: ref(null),
    dragActive: ref(false),
    dragCounter: 0,
    planStore: { loadPlan: () => {} },
    taskStore: { ensureOverviewReady: async () => {} },
  });
  return {
    store: store as unknown as { activeSession: { id: string } | null; streamingContent: string; streamingThinking: string },
    translationStore,
    displayContent,
    streamFollowThrottle: handles.streamFollowThrottle,
    thinkingFollowThrottle: handles.thinkingFollowThrottle,
  };
}

// ═══════════════════════════ A 组 · selectContiguousPrefixSegments ═══════════════════════════
async function main(): Promise<void> {
console.log('\n=== A 组 · selectContiguousPrefixSegments 纯函数（P3-N1/N2/E1/B1/C1/C2）===');

check('P3-N1(1) 段 1/段 2 先于段 0 完成（translating, total=4）→ released=[]，k=0，completed=2，缓冲 true', () => {
  const r = selectContiguousPrefixSegments(
    [seg(1, '译文一'), seg(2, '第二段中文原文（免译段译文=原文）')],
    'translating',
    4,
  );
  assert.deepEqual(indices(r.released), [], 'translating 态绝不能跳号提前释放后方段');
  assert.equal(r.contiguousCount, 0);
  assert.equal(r.completedCount, 2);
  assert.equal(r.hasBufferedTail, true);
});

check('P3-N1(2) 段 0 到达瞬间按序一次释放 [0,1,2]（含免译中文段）', () => {
  const r = selectContiguousPrefixSegments(
    [seg(1, '译文一'), seg(2, '第二段中文原文'), seg(0, '译文零')],
    'translating',
    4,
  );
  assert.deepEqual(indices(r.released), [0, 1, 2]);
  assert.equal(r.contiguousCount, 3);
  assert.equal(r.completedCount, 3);
  assert.equal(r.hasBufferedTail, false);
});

check('P3-N1(3) 段 3 到达释放全 4 段且顺序稳定', () => {
  const r = selectContiguousPrefixSegments(
    [seg(3, '译文三'), seg(1, '译文一'), seg(2, '第二段'), seg(0, '译文零')],
    'translating',
    4,
  );
  assert.deepEqual(indices(r.released), [0, 1, 2, 3]);
  assert.equal(r.contiguousCount, 4);
  assert.equal(r.hasBufferedTail, false);
});

check('P3-N2(1) 首两段免译已译 + 段 3 免译已译但段 2 未译 → [0,1] 释放、段 3 缓冲不泄露', () => {
  const r = selectContiguousPrefixSegments(
    [seg(0, '```\ncode block\n```'), seg(1, '纯中文段落'), seg(3, '```\nanother\n```')],
    'translating',
    4,
  );
  assert.deepEqual(indices(r.released), [0, 1], '未译段 2 后方的免译段 3 不得提前展示');
  assert.equal(r.contiguousCount, 2);
  assert.equal(r.completedCount, 3);
  assert.equal(r.hasBufferedTail, true);
});

check('P3-N2(2) 段 2 译完后 [0,1,2,3] 按原顺序一并释放', () => {
  const r = selectContiguousPrefixSegments(
    [seg(0, '```\ncode block\n```'), seg(1, '纯中文段落'), seg(3, '```\nanother\n```'), seg(2, '译文二')],
    'translating',
    4,
  );
  assert.deepEqual(indices(r.released), [0, 1, 2, 3]);
  assert.equal(r.hasBufferedTail, false);
});

check('P3-E1 段 0 成功段 1 抛错（error 态）→ 保留已译段 0（不静默吞掉）', () => {
  const r = selectContiguousPrefixSegments([seg(0, '译文零')], 'error', 4);
  assert.deepEqual(indices(r.released), [0]);
  assert.equal(r.contiguousCount, 1);
  assert.equal(r.completedCount, 1);
  assert.equal(r.hasBufferedTail, false);
});

check('P3-E1(补) 段 0 失败段 1 成功：translating 不跳号泄露段 1，error 保留段 1 且前缀长度仍 0（P3-9/P2-11 门控根因钉）', () => {
  // 首段失败（主进程 seg[0].status=failed → 渲染层缺 index 0）而后方段已译出的快照形态：
  // translating 态严格前缀绝不把段 1 提前顶到首位（错位感根因），error 态全量释放保留已译段 1。
  const translating = selectContiguousPrefixSegments([seg(1, '译文一（段 0 失败缺席）')], 'translating', 2);
  assert.deepEqual(indices(translating.released), [], '段 0 失败缺席时 translating 态不得泄露后方段 1');
  assert.equal(translating.contiguousCount, 0);
  assert.equal(translating.completedCount, 1);
  assert.equal(translating.hasBufferedTail, true);
  const errored = selectContiguousPrefixSegments([seg(1, '译文一（段 0 失败缺席）')], 'error', 2);
  assert.deepEqual(indices(errored.released), [1], 'error 态保留已译段 1（不静默吞掉）');
  assert.equal(errored.contiguousCount, 0, 'error 态前缀长度仍按严格前缀计（段 0 缺口不虚计）');
  assert.equal(errored.completedCount, 1);
  assert.equal(errored.hasBufferedTail, true);
});

check('done 态全量释放且按 index 升序（乱序输入也升序）', () => {
  const r = selectContiguousPrefixSegments([seg(2, '丙'), seg(0, '甲'), seg(1, '乙')], 'done', 3);
  assert.deepEqual(indices(r.released), [0, 1, 2]);
  assert.equal(r.contiguousCount, 3);
  assert.equal(r.completedCount, 3);
  assert.equal(r.hasBufferedTail, false);
});

check('stopped 态按 index 升序释放全部已完成段', () => {
  const r = selectContiguousPrefixSegments([seg(2, '丙'), seg(0, '甲')], 'stopped', 5);
  assert.deepEqual(indices(r.released), [0, 2]);
  assert.equal(r.completedCount, 2);
  assert.equal(r.hasBufferedTail, true);
});

check('P3-B1(1) 全免译消息（纯中文段 + 代码块）T=0 即完整呈现（translating 态前缀全覆盖）', () => {
  const r = selectContiguousPrefixSegments(
    [seg(0, '中文第一段'), seg(1, '中文第二段'), seg(2, '```\ncode\n```')],
    'translating',
    3,
  );
  assert.deepEqual(indices(r.released), [0, 1, 2]);
  assert.equal(r.contiguousCount, 3);
  assert.equal(r.hasBufferedTail, false);
});

check('P3-B1(2) 单段未译完 → 可见 0 段；译完 → 1 段（off-by-one 边界）', () => {
  const empty = selectContiguousPrefixSegments([], 'translating', 1);
  assert.deepEqual(indices(empty.released), []);
  assert.equal(empty.completedCount, 0);
  assert.equal(empty.hasBufferedTail, false);
  const full = selectContiguousPrefixSegments([seg(0, 'Only one')], 'translating', 1);
  assert.deepEqual(indices(full.released), [0]);
  assert.equal(full.contiguousCount, 1);
  assert.equal(full.hasBufferedTail, false);
});

check('空段 + totalSegments=0（流未切段）→ 全零结果不抛错', () => {
  const r = selectContiguousPrefixSegments([], 'translating', 0);
  assert.deepEqual(indices(r.released), []);
  assert.equal(r.contiguousCount, 0);
  assert.equal(r.completedCount, 0);
  assert.equal(r.hasBufferedTail, false);
  const d = selectContiguousPrefixSegments([], 'done', 0);
  assert.deepEqual(indices(d.released), []);
});

check('空译文串 / null 译文不算完成段（completedCount 滤除）', () => {
  const r = selectContiguousPrefixSegments([seg(0, ''), seg(1, null), seg(2, '丙')], 'translating', 3);
  assert.equal(r.completedCount, 1, 'translated.length > 0 才计入完成');
  assert.deepEqual(indices(r.released), [], '段 0 空译文挡住前缀');
  const d = selectContiguousPrefixSegments([seg(0, ''), seg(1, null), seg(2, '丙')], 'done', 3);
  assert.deepEqual(indices(d.released), [2], 'done 态也只释放有效段');
});

check('P3-C2 连续快照下 contiguousCount 单调不回退（多轮追译并存不闪烁）', () => {
  const snaps: TranslatedSegment[][] = [
    [seg(1, '乙')],
    [seg(1, '乙'), seg(0, '甲')],
    [seg(1, '乙'), seg(0, '甲'), seg(2, '丙')],
    [seg(1, '乙'), seg(0, '甲'), seg(2, '丙'), seg(3, '丁')],
  ];
  let prev = -1;
  for (const s of snaps) {
    const r = selectContiguousPrefixSegments(s, 'translating', 4);
    assert.ok(r.contiguousCount >= prev, `contiguousCount 回退：${prev} → ${r.contiguousCount}`);
    assert.deepEqual(indices(r.released), indices(r.released).slice().sort((a, b) => a - b), 'released 恒按序');
    prev = r.contiguousCount;
  }
  assert.equal(prev, 4);
});

// P3-C1 已随 2026-11-28 round-001（P3-9）转为 D 组「真实 Pinia useTranslationStore 行为测试」
//（迟到完成不翻回视图 + 跨会话不串台 + 迟到整段重写幂等）——原纯函数半边的「迟到重写不改前缀」
// 语义由该行为组在真实 store 路径上承载，此处不再保留同名替身断言。

// ═══════════════════════════ B 组 · createTrailingThrottle ═══════════════════════════
console.log('\n=== B 组 · createTrailingThrottle 定时器行为（P3-N3/B3/E2 + cancel/isPending）===');

await checkAsync('P3-N3 高频 schedule（20ms×500ms、周期 100ms）多次周期触发 + 尾拍一次且携带最新正文', async () => {
  let calls = 0;
  let seenAtFire = '';
  let text = '';
  const th = createTrailingThrottle(() => {
    calls += 1;
    seenAtFire = text;
  }, 100);
  const t0 = Date.now();
  while (Date.now() - t0 < 500) {
    text += 'x'; // 每 tick 到达一个新 token（正文持续增长）
    th.schedule();
    await sleep(20);
  }
  // 终帧 token：确定性收尾——无论收尾瞬间挂起定时器是「新排程」还是「已被上一拍覆盖吸收」，
  // 此后恰有一次触发（挂起定时器吃掉脏位 / 新排程一拍），消除边界竞态（失败三分流：flaky →
  // 确定性等待条件后重验，2026-11-27 实施期曾在 typecheck 高负载后出现过一次尾拍计数抖动）。
  text += 'F';
  th.schedule();
  const during = calls;
  assert.ok(during >= 2, `流式期间应多次周期触发（防抖饿死则 ≤1），实际 ${during}`);
  await sleep(350); // > 一个周期：停止后的尾拍补齐
  assert.equal(calls, during + 1, `停止后应恰补一拍尾帧，实际 ${calls - during} 拍`);
  assert.equal(seenAtFire, text, '尾拍 fn 未携带最新正文');
  assert.equal(th.isPending(), false, '尾拍后不应再挂起');
});

await checkAsync('P3-B3 极短流（单次 schedule 即停，< 1 周期）尾拍补齐一次', async () => {
  let calls = 0;
  const th = createTrailingThrottle(() => { calls += 1; }, 150);
  th.schedule();
  await sleep(400);
  assert.equal(calls, 1, `短流停止后应尾拍补齐恰一次，实际 ${calls}`);
  assert.equal(th.isPending(), false);
});

await checkAsync('cancel 清理干净（挂起定时器 + 脏位）且 isPending 可观测', async () => {
  let calls = 0;
  const th = createTrailingThrottle(() => { calls += 1; }, 120);
  assert.equal(th.isPending(), false, '新建句柄不应挂起');
  th.schedule();
  assert.equal(th.isPending(), true, 'schedule 后应挂起');
  th.cancel();
  assert.equal(th.isPending(), false, 'cancel 后不应挂起');
  await sleep(260);
  assert.equal(calls, 0, 'cancel 后不得触发');
  // 脏位也须清掉：cancel 后再 schedule 只触发一拍
  th.schedule();
  await sleep(260);
  assert.equal(calls, 1, `cancel 清脏位后再 schedule 应恰一拍，实际 ${calls}`);
  assert.equal(th.isPending(), false);
});

await checkAsync('P3-E2 首拍 fn 抛错后状态机不腐化（复位先于 fn），下一拍恢复执行', async () => {
  const errs: unknown[] = [];
  const onUncaught = (e: unknown): void => { errs.push(e); };
  process.on('uncaughtException', onUncaught);
  try {
    let calls = 0;
    const th = createTrailingThrottle(() => {
      calls += 1;
      if (calls === 1) throw new Error('第一拍追译失败（模拟网络抖动）');
    }, 80);
    th.schedule();
    await sleep(300);
    assert.equal(errs.length, 1, '首拍 fn 抛错应作为 uncaughtException 到达测试侧');
    assert.equal(th.isPending(), false, '抛错后挂起定时器应已复位（先复位后调 fn）');
    th.schedule();
    await sleep(300);
    assert.equal(calls, 2, '下一节流窗口应恢复正常触发（状态机未腐化）');
  } finally {
    process.off('uncaughtException', onUncaught);
  }
});

// ═══════════════════════════ C 组 · 组件源码契约 ═══════════════════════════
console.log('\n=== C 组 · 组件源码契约（P3-N4/N5/N6/N7/B2/E2 接线 + R2/X-E1）===');

const chromeSrc = read('src/renderer/components/chat/TranslationChrome.vue');
const chromeStyle = stripComments(styleSection(chromeSrc));
const viewportSrc = read('src/renderer/components/chat/TranslationViewport.vue');
const viewportStyle = styleSection(viewportSrc);
const bubbleSrc = read('src/renderer/components/chat/MessageBubble.vue');
const msgListSrc = read('src/renderer/components/chat/MessageList.vue');
const thinkingSrc = read('src/renderer/components/chat/ThinkingBlock.vue');
const chatPageSrc = read('src/renderer/pages/ChatPage.vue');
const displaySrc = read('src/renderer/composables/use-translation-display.ts');

check('P3-N4(1) TranslationChrome 新增可选 props translatedCount? / totalSegments?', () => {
  assert.ok(chromeSrc.includes('translatedCount?: number'), '缺 translatedCount?: number prop');
  assert.ok(chromeSrc.includes('totalSegments?: number'), '缺 totalSegments?: number prop');
});

check('P3-N4(2) translating 态渲染进度文本：totalSegments>0 → 「翻译中 X/Y 段」（Math.min 钳制）；=0 → 「翻译中…」', () => {
  assert.ok(chromeSrc.includes('tr-chrome__progress'), '缺 .tr-chrome__progress 进度文本元素');
  assert.ok(chromeSrc.includes('翻译中 '), '缺「翻译中 」进度文案字面');
  assert.ok(chromeSrc.includes('翻译中…'), '缺 totalSegments=0 的「翻译中…」文案');
  assert.ok(/Math\.min\(/.test(chromeSrc), '进度计数应经 Math.min 钳制不越 totalSegments');
  assert.ok(/\$\{[^}]*\}\/\$\{[^}]*\}\s*段/.test(chromeSrc), '缺「X/Y 段」模板形态');
});

check('P3-N4(3) 三挂载点均传 :translated-count 与 :total-segments', () => {
  for (const [label, src] of [
    ['MessageBubble.vue', bubbleSrc],
    ['MessageList.vue', msgListSrc],
    ['ThinkingBlock.vue', thinkingSrc],
  ] as const) {
    assert.ok(src.includes(':translated-count'), `${label} 缺 :translated-count`);
    assert.ok(src.includes(':total-segments'), `${label} 缺 :total-segments`);
  }
});

check('P3-N5(1) TranslationViewport 滚动容器 --live 条件类绑定 status === translating', () => {
  assert.ok(
    /:class="\{\s*'tr-viewport__scroll--live':\s*status === 'translating'\s*\}"/.test(viewportSrc),
    '缺 :class="{ \'tr-viewport__scroll--live\': status === \'translating\' }"',
  );
});

check('P3-N5(2) 默认态解除 240px：overflow-y: visible + max-height: none + min-height: 0', () => {
  const base = ruleBlock(viewportStyle, '.tr-viewport__scroll {');
  assert.ok(base.includes('max-height: none'), '默认态未解除 240px 硬限高');
  assert.ok(base.includes('overflow-y: visible'), '默认态未放开纵向溢出');
  assert.ok(base.includes('min-height: 0'), '默认态缺 min-height: 0');
});

check('P3-N5(3) --live 态保留 240px 内滚 + 3.2em 最小高 + contain', () => {
  const live = ruleBlock(viewportStyle, '.tr-viewport__scroll--live {');
  assert.ok(live.includes('max-height: 240px'), '--live 态缺 max-height: 240px');
  assert.ok(live.includes('overflow-y: auto'), '--live 态缺 overflow-y: auto');
  assert.ok(live.includes('min-height: 3.2em'), '--live 态缺 min-height: 3.2em');
  assert.ok(live.includes('overscroll-behavior: contain'), '--live 态缺 overscroll-behavior: contain');
});

check('P3-N5(4) A1-G2 守卫：滚动相关规则块零 overflow: hidden / overflow-x: hidden', () => {
  const scrollBase = ruleBlock(viewportStyle, '.tr-viewport__scroll {');
  const scrollLive = ruleBlock(viewportStyle, '.tr-viewport__scroll--live {');
  for (const [label, block] of [['scroll 基块', scrollBase], ['scroll --live 块', scrollLive]] as const) {
    assert.ok(!block.includes('overflow-x: hidden'), `${label}出现 overflow-x: hidden`);
    assert.ok(!/[^-]overflow:\s*hidden/.test(block), `${label}出现 overflow: hidden`);
  }
});

check('P3-N5(5) 顶部 2px 进度条非 translating 态隐藏（--live 显形机制在位）', () => {
  assert.ok(
    viewportSrc.includes("'tr-viewport__progress-track--live'"),
    '进度条缺 --live 条件类',
  );
  const track = ruleBlock(viewportStyle, '.tr-viewport__progress-track {');
  assert.ok(/opacity:\s*0/.test(track), '进度条默认态未隐藏（缺 opacity: 0）');
  const trackLive = ruleBlock(viewportStyle, '.tr-viewport__progress-track--live {');
  assert.ok(/opacity:\s*1/.test(trackLive), '进度条 translating 态未显形（缺 opacity: 1）');
});

check('P3-N6/R2/P3-8 copyMessage 所见即所得：仅 译文视图+done 复制终态译文（零节流窗），否则回退原文', () => {
  const fnStart = bubbleSrc.indexOf('async function copyMessage');
  assert.ok(fnStart > -1, '缺 copyMessage');
  const fnBody = bubbleSrc.slice(fnStart, bubbleSrc.indexOf('}', bubbleSrc.indexOf('copyTextToClipboard', fnStart)));
  assert.ok(fnBody.includes('showTranslation.value'), 'copyMessage 未判译文视图开关');
  assert.ok(/translateState\.value === 'done'/.test(fnBody), 'copyMessage 未判翻译完成态（R2：仅 done 态复制译文）');
  assert.ok(fnBody.includes('finalTranslationText.value'), 'copyMessage 未取终态全文（P3-8：done 态直取 entry 段拼接，零 50ms 节流窗漏末段）');
  assert.ok(fnBody.includes('props.message.content'), 'copyMessage 缺原文回退分支');
});

check('X-E1 复制统一经 copyTextToClipboard（HTTP 局域网非安全上下文降级在位），零裸 navigator.clipboard', () => {
  assert.ok(bubbleSrc.includes('copyTextToClipboard('), 'copyMessage 未走 copyTextToClipboard 统一入口');
  assert.ok(
    !stripComments(bubbleSrc).includes('navigator.clipboard'),
    'MessageBubble 代码出现裸 navigator.clipboard（X-E1 违约）',
  );
});

check('复制钮 title 三态文案含「已复制」字面 + 译文态「复制译文」', () => {
  assert.ok(bubbleSrc.includes("'已复制'"), "缺 '已复制' 字面（.bubble__copy[title='已复制'] 选择器契约）");
  assert.ok(bubbleSrc.includes("'复制译文'"), "译文态缺 '复制译文' title");
  assert.ok(bubbleSrc.includes("'复制消息'"), "原文态缺 '复制消息' title");
  assert.ok(bubbleSrc.includes("'复制失败'"), "失败态缺 '复制失败' title");
});

check('P3-N7(1) ThinkingBlock 改用 watch(bodyEl, …, { flush: post, immediate: true }) 初始化 ctrl', () => {
  assert.ok(
    /watch\(\s*bodyEl,/.test(thinkingSrc),
    '缺 watch(bodyEl, …) 响应式 DOM 监听',
  );
  assert.ok(
    /\{\s*flush:\s*'post',\s*immediate:\s*true\s*,?\s*\}/.test(thinkingSrc),
    "watch(bodyEl) 缺 { flush: 'post', immediate: true } 选项",
  );
  const w = thinkingSrc.indexOf('watch(\n  bodyEl') > -1
    ? thinkingSrc.slice(thinkingSrc.indexOf('watch(\n  bodyEl'))
    : thinkingSrc.slice(thinkingSrc.search(/watch\(\s*bodyEl,/));
  assert.ok(w.includes('createFollowController'), 'watch(bodyEl) 未重建 FollowController');
  assert.ok(w.includes('setLive'), 'watch(bodyEl) 未对齐当前流式状态（setLive）');
});

check('P3-N7(2) 旧一次性 onMounted 绑定 bodyEl 的代码已删除', () => {
  assert.ok(
    !/onMounted\(\(\)\s*=>\s*\{\s*if\s*\(bodyEl\.value\)\s*ctrl\s*=\s*createFollowController/.test(thinkingSrc),
    'onMounted 内一次性 createFollowController(bodyEl.value) 绑定残留（双重根因未修）',
  );
});

check('P3-N7(3) ThinkingBlock 传计数 props 给 TranslationChrome', () => {
  const opsIdx = thinkingSrc.indexOf('class="think-row__ops"');
  assert.ok(opsIdx > -1, '缺 think-row__ops 操作组');
  const seg = thinkingSrc.slice(opsIdx, opsIdx + 600);
  assert.ok(seg.includes(':translated-count'), 'think-row__ops 内 TranslationChrome 缺 :translated-count');
  assert.ok(seg.includes(':total-segments'), 'think-row__ops 内 TranslationChrome 缺 :total-segments');
});

check('P3-N3 接线(1) ChatPage 用 createTrailingThrottle(…, 1300) 替换两个防抖定时器', () => {
  assert.ok(chatPageSrc.includes("createTrailingThrottle"), 'ChatPage 缺 createTrailingThrottle');
  assert.ok(chatPageSrc.includes('streamFollowThrottle'), '缺 streamFollowThrottle');
  assert.ok(chatPageSrc.includes('thinkingFollowThrottle'), '缺 thinkingFollowThrottle');
  assert.ok(!chatPageSrc.includes('streamFollowTimer'), 'streamFollowTimer 残留');
  assert.ok(!chatPageSrc.includes('thinkingFollowTimer'), 'thinkingFollowTimer 残留');
  assert.equal((chatPageSrc.match(/createTrailingThrottle\(/g) ?? []).length, 2, '应恰两处 createTrailingThrottle（stream + thinking）');
  const occurrences = chatPageSrc.match(/, 1300\)/g) ?? [];
  assert.ok(occurrences.length >= 2, `周期 1300 字面应 ≥2 处，实际 ${occurrences.length}`);
});

check('P3-N3 接线(2) !entryActive / 停止翻译 / onUnmounted 三处 .cancel() 防泄漏', () => {
  assert.ok(/streamFollowThrottle\.cancel\(\)/.test(chatPageSrc), 'streamFollowThrottle 缺 cancel()');
  assert.ok(/thinkingFollowThrottle\.cancel\(\)/.test(chatPageSrc), 'thinkingFollowThrottle 缺 cancel()');
  const cancelCount = (chatPageSrc.match(/FollowThrottle\.cancel\(\)/g) ?? []).length;
  assert.ok(cancelCount >= 6, `cancel 调用应覆盖 视图失效/回合停止/卸载 三类路径（≥6 处），实际 ${cancelCount}`);
  const unmountIdx = chatPageSrc.indexOf('onUnmounted(');
  const unmountBody = chatPageSrc.slice(unmountIdx, chatPageSrc.indexOf('});', unmountIdx));
  assert.ok(unmountBody.includes('FollowThrottle.cancel()'), 'onUnmounted 缺 throttle cancel 清理');
});

check('use-translation-display 消费 selectContiguousPrefixSegments 并暴露四个新只读值', () => {
  assert.ok(displaySrc.includes('selectContiguousPrefixSegments'), 'composable 未消费 selectContiguousPrefixSegments');
  for (const name of ['translatedCount', 'releasedCount', 'totalSegments', 'shimmerVisible'] as const) {
    assert.ok(displaySrc.includes(name), `composable 未暴露 ${name}`);
  }
  assert.ok(/totalSegments === 0 \|\| releasedCount\.value < .*\.totalSegments/.test(displaySrc)
    || /totalSegments === 0 \|\| releasedCount\.value < totalSegments/.test(displaySrc),
  'shimmerVisible 未按新公式（totalSegments===0 || releasedCount < totalSegments）');
  assert.ok(displaySrc.includes("status !== 'translating'") || displaySrc.includes("!== 'translating'"),
    'shimmerVisible 未门控 translating 态');
});

check('P2-9 ChatPage 接线：hasActiveStreamTranslation 统一活跃判定（!!entry && status !== stopped）且四处共用', () => {
  const defIdx = chatPageSrc.indexOf('function hasActiveStreamTranslation');
  assert.ok(defIdx > -1, '缺 hasActiveStreamTranslation 定义');
  const defBody = blockFrom(chatPageSrc, defIdx);
  assert.ok(defBody.includes('!!entry'), '谓词缺 !!entry 存在性判定');
  assert.ok(/entry\.status !== 'stopped'/.test(defBody), '谓词缺 stopped 过滤（P2-9 核心：回合边界 stop 后不得复活）');
  const refs = (chatPageSrc.match(/hasActiveStreamTranslation\(/g) ?? []).length;
  assert.ok(refs >= 5, `谓词应被 定义+两 throttle 守卫+两 watch 源 共 ≥5 次引用，实际 ${refs}`);
  // 旧裸存在性判定从四处退场：谓词定义内统一走泛化 forTarget(sid, { kind })（一个定义覆盖两 kind），
  // 各 kind 字面仅存回合边界 stop 取 entry 一处（throttle 守卫/watch 源不再裸判）
  assert.ok(/forTarget\(sid, \{ kind \}\)/.test(defBody), '谓词应走泛化 forTarget(sid, { kind }) 单一定义');
  assert.equal(
    (chatPageSrc.match(/forTarget\(sid, \{ kind: 'stream' \}\)/g) ?? []).length, 1,
    `stream 裸 forTarget 应仅存回合边界 stop 取 entry 一处，实际 ${(chatPageSrc.match(/forTarget\(sid, \{ kind: 'stream' \}\)/g) ?? []).length}`,
  );
  assert.equal(
    (chatPageSrc.match(/forTarget\(sid, \{ kind: 'thinking-stream' \}\)/g) ?? []).length, 1,
    'thinking-stream 裸 forTarget 应仅存回合边界 stop 取 entry 一处',
  );
});

check('P2-10 ChatPage 接线：throttle 回调同步读 store.streamingContent/streamingThinking（零节流投影串文）', () => {
  const s0 = chatPageSrc.indexOf('const streamFollowThrottle = createTrailingThrottle');
  assert.ok(s0 > -1, '缺 streamFollowThrottle');
  const streamCb = chatPageSrc.slice(s0, chatPageSrc.indexOf('}, 1300);', s0));
  assert.ok(streamCb.includes('store.streamingContent'), 'stream 回调未同步读 store.streamingContent（50ms 节流投影滞留旧会话文本 = 跨会话串文根因）');
  assert.ok(!streamCb.includes('displayContent.value'), 'stream 回调残留节流投影 displayContent');
  assert.ok(streamCb.includes("hasActiveStreamTranslation(sid, 'stream')"), 'stream 回调守卫未走统一活跃谓词');
  const t0 = chatPageSrc.indexOf('const thinkingFollowThrottle = createTrailingThrottle');
  assert.ok(t0 > -1, '缺 thinkingFollowThrottle');
  const thinkCb = chatPageSrc.slice(t0, chatPageSrc.indexOf('}, 1300);', t0));
  assert.ok(thinkCb.includes('store.streamingThinking'), 'thinking 回调未同步读 store.streamingThinking');
  assert.ok(!thinkCb.includes('displayThinking.value'), 'thinking 回调残留节流投影 displayThinking');
  assert.ok(thinkCb.includes("hasActiveStreamTranslation(sid, 'thinking-stream')"), 'thinking 回调守卫未走统一活跃谓词');
});

check('P2-10 ChatPage 接线：切会话 watch 与两个流式 watch（sid!==prevSid 分支）均双 cancel', () => {
  const wIdx = chatPageSrc.indexOf('() => store.activeSession?.id,');
  assert.ok(wIdx > -1, '缺切会话 watch（activeSession?.id 源）');
  const watchBody = blockFrom(chatPageSrc, wIdx);
  assert.ok(watchBody.includes('streamFollowThrottle.cancel()'), '切会话 watch 缺 streamFollowThrottle.cancel()');
  assert.ok(watchBody.includes('thinkingFollowThrottle.cancel()'), '切会话 watch 缺 thinkingFollowThrottle.cancel()');
  assert.ok(
    /if \(prev && sid !== prev\[0\]\) streamFollowThrottle\.cancel\(\);/.test(chatPageSrc),
    'stream watch 缺 sid !== prevSid 分支 cancel',
  );
  assert.ok(
    /if \(prev && sid !== prev\[0\]\) thinkingFollowThrottle\.cancel\(\);/.test(chatPageSrc),
    'thinking watch 缺 sid !== prevSid 分支 cancel',
  );
  assert.ok(
    chatPageSrc.includes("return [sid, hasActiveStreamTranslation(sid, 'stream'), displayContent.value] as const;")
    && chatPageSrc.includes("return [sid, hasActiveStreamTranslation(sid, 'thinking-stream'), displayThinking.value] as const;"),
    '两个流式 watch 源未并入 sid + 统一活跃谓词（sid !== prevSid 断言的前提）',
  );
  const totalCancels = (chatPageSrc.match(/FollowThrottle\.cancel\(\)/g) ?? []).length;
  assert.ok(totalCancels >= 10, `双 cancel 应覆盖 卸载/回合边界/切会话/流式watch-sid切换/视图失效 五类路径（≥10 处），实际 ${totalCancels}`);
});

check('P3-7 翻译中进度文本右锚紧贴切换胶囊（margin-left: auto）+ --adjacent 扩展至 translating', () => {
  const progress = ruleBlock(chromeStyle, '.tr-chrome__progress {');
  assert.ok(progress.includes('margin-left: auto'), '.tr-chrome__progress 缺 margin-left: auto（仍居行最左端未贴胶囊）');
  assert.ok(
    /'swap-pill--adjacent':\s*state === 'error' \|\| state === 'translating'/.test(chromeSrc),
    "--adjacent 判定未扩展至 error || translating（translating 态 pill 需让位 progress 邻接）",
  );
});

check('P3-8 done 态复制终态全文直取 entry 段（selectContiguousPrefixSegments），与 copyTitle 同源', () => {
  const idx = bubbleSrc.indexOf('const finalTranslationText = computed');
  assert.ok(idx > -1, '缺 finalTranslationText 终态全文 computed（P3-8：50ms 节流窗内复制漏末段）');
  const block = bubbleSrc.slice(idx, idx + 700);
  assert.ok(block.includes('selectContiguousPrefixSegments'), '终态全文未走 selectContiguousPrefixSegments（终态全量释放口径）');
  assert.ok(/status !== 'done'/.test(block), '终态全文未门控 done（translating/error 态不改动节流投影语义）');
  const titleBlock = bubbleSrc.slice(bubbleSrc.indexOf('const copyTitle'), bubbleSrc.indexOf('let copyFeedbackTimer'));
  assert.ok(titleBlock.includes('finalTranslationText.value'), 'copyTitle 未与 copyMessage 同源取终态全文（title 与复制内容可能分叉）');
});

check('P2-9+M-B-1 translation-store finalize 两入口 stopped/rejected:* 守卫（源码形态随行）', () => {
  const storeSrc = read('src/renderer/stores/translation-store.ts');
  for (const fn of ['finalizeStreamTranslation', 'finalizeThinkingStreamTranslation'] as const) {
    const fnIdx = storeSrc.indexOf(`function ${fn}`);
    assert.ok(fnIdx > -1, `缺 ${fn}`);
    const body = blockFrom(storeSrc, fnIdx);
    assert.ok(
      body.includes(
        "if (!streamEntry || streamEntry.status === 'stopped' || streamEntry.translationId.startsWith('rejected:')) return;",
      ),
      `${fn} 缺 stopped/rejected:* 守卫（回合边界 stop 后落库迁移不得复活翻译；确定性拒绝占位不得带落库全文 START 迁移）`,
    );
  }
});

check('TranslationChrome 样式段零 #hex、零 rgb()（A5-S6 随动复核）', () => {
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(chromeStyle), 'TranslationChrome 样式出现 #hex');
  assert.ok(!/\brgba?\s*\(/.test(chromeStyle), 'TranslationChrome 样式出现 rgb()/rgba()');
});

// ═══════════════════════════ D 组 · 真实 Pinia useTranslationStore 行为 ═══════════════════════════
console.log('\n=== D 组 · 真实 Pinia store 行为（P3-C1 转正 + P2-9 finalize 守卫）===');

await checkAsync('P2-9(1) finalizeStreamTranslation：stream entry stopped → 不复活迁移 START、不凭空建 message entry', async () => {
  setActivePinia(createPinia());
  dStore = useTranslationStore();
  finalizeStartCalls.length = 0;
  dStore.handleEvent(evtP('T-s', 's1', { kind: 'stream' }, 'started'));
  dStore.handleEvent(evtP('T-s', 's1', { kind: 'stream' }, 'stopped'));
  assert.equal(dStore.forTarget('s1', { kind: 'stream' })?.status, 'stopped', '前置：stream entry 应为 stopped');
  await dStore.finalizeStreamTranslation('s1', 'm1', '落库全文');
  assert.equal(finalizeStartCalls.length, 0, 'stopped 的 stream entry 触发了迁移 START（P2-9 复活缺陷）');
  assert.equal(dStore.forTarget('s1', { kind: 'message', messageId: 'm1' }), undefined, '凭空创建了 message entry');
  dStore = null;
});

await checkAsync('P2-9(2) finalizeStreamTranslation：无 stream entry → 静默 no-op（绝不凭空为落库消息建翻译）', async () => {
  setActivePinia(createPinia());
  dStore = useTranslationStore();
  finalizeStartCalls.length = 0;
  await dStore.finalizeStreamTranslation('s-empty', 'm1', '落库全文');
  await dStore.finalizeThinkingStreamTranslation('s-empty', 'm1', '落库思考');
  assert.equal(finalizeStartCalls.length, 0, '无 stream entry 时不得发起任何迁移 START');
  assert.equal(dStore.forTarget('s-empty', { kind: 'message', messageId: 'm1' }), undefined);
  dStore = null;
});

await checkAsync('P2-9(3) finalizeStreamTranslation：活跃 stream entry → 正常迁移 START 且视图态承接（对照组）', async () => {
  setActivePinia(createPinia());
  dStore = useTranslationStore();
  finalizeStartCalls.length = 0;
  dStore.handleEvent(evtP('T-s', 's1', { kind: 'stream' }, 'started'));
  dStore.toggleShowing('T-s'); // 用户已切回原文
  assert.equal(dStore.byId['T-s'].showingTranslation, false, '前置：切回原文视图态生效');
  await dStore.finalizeStreamTranslation('s1', 'm1', '落库全文');
  assert.equal(finalizeStartCalls.length, 1, '活跃 entry 应迁移 START（stopped 守卫不得误伤活流）');
  assert.deepEqual(finalizeStartCalls[0].target, { kind: 'message', messageId: 'm1' });
  assert.equal(finalizeStartCalls[0].sourceText, '落库全文');
  const migrated = dStore.forTarget('s1', { kind: 'message', messageId: 'm1' });
  assert.ok(migrated, '迁移 START 后 message entry 应在场');
  assert.equal(migrated!.showingTranslation, false, 'showingTranslation 应承接 stream entry 旧值 false（替换态连续）');
  assert.equal(migrated!.status, 'translating', '迁移新建条目为 translating');
  dStore = null;
});

await checkAsync('P2-9(4) finalizeThinkingStreamTranslation：stopped 守卫同形（thinking-stream target）', async () => {
  setActivePinia(createPinia());
  dStore = useTranslationStore();
  finalizeStartCalls.length = 0;
  dStore.handleEvent(evtP('T-th', 's1', { kind: 'thinking-stream' }, 'started'));
  dStore.handleEvent(evtP('T-th', 's1', { kind: 'thinking-stream' }, 'stopped'));
  await dStore.finalizeThinkingStreamTranslation('s1', 'm1', '落库思考');
  assert.equal(finalizeStartCalls.length, 0, 'stopped 的 thinking-stream entry 触发了迁移 START');
  assert.equal(dStore.forTarget('s1', { kind: 'thinking', messageId: 'm1' }), undefined);
  dStore = null;
});

await checkAsync('M-B-1(1) finalizeStreamTranslation：rejected:* 占位 → 零迁移 START、零 message 幽灵条目、视图态不被翻回', async () => {
  setActivePinia(createPinia());
  dStore = useTranslationStore();
  startRejectMode = true;
  try {
    await dStore.start('rf', { kind: 'stream' }, 'RF 确定性拒绝流式正文（fixture）');
    const rejected = dStore.forTarget('rf', { kind: 'stream' })!;
    assert.ok(rejected.translationId.startsWith('rejected:'), '前置：START 被拒建 rejected:* 占位');
    assert.equal(rejected.status, 'error', '前置：占位 error 态');
    dStore.toggleShowing(rejected.translationId); // 用户已切回原文
    assert.equal(dStore.byId[rejected.translationId].showingTranslation, false, '前置：视图态已切回原文');
    finalizeStartCalls.length = 0;
    stopCalls.length = 0;
    await dStore.finalizeStreamTranslation('rf', 'm-rf', '落库全文');
    assert.equal(
      finalizeStartCalls.length,
      0,
      'rejected:* 占位在回合结束 finalize 时不得带落库全文 START 迁移（空文本/超长/无凭据的等价重试大概率再拒，零收益）',
    );
    assert.deepEqual(stopCalls, [], 'finalize 路径不得产生任何 translateStop IPC');
    assert.equal(
      dStore.forTarget('rf', { kind: 'message', messageId: 'm-rf' }),
      undefined,
      'finalize 不得为落库消息建幽灵 rejected 占位',
    );
    const after = dStore.forTarget('rf', { kind: 'stream' })!;
    assert.equal(after.translationId, rejected.translationId, 'stream 占位不被替换/复活');
    assert.equal(after.status, 'error', '占位 error 态不被翻回（无迁移 START 即无状态变化）');
    assert.equal(after.showingTranslation, false, '视图态不被翻回译文（重试收敛到用户「重新翻译」）');
  } finally {
    startRejectMode = false;
    dStore = null;
  }
});

await checkAsync('M-B-1(2) finalizeThinkingStreamTranslation：rejected:* 占位守卫同形（thinking-stream target）', async () => {
  setActivePinia(createPinia());
  dStore = useTranslationStore();
  startRejectMode = true;
  try {
    await dStore.start('rf', { kind: 'thinking-stream' }, 'RF 确定性拒绝思考正文（fixture）');
    const rejected = dStore.forTarget('rf', { kind: 'thinking-stream' })!;
    assert.ok(rejected.translationId.startsWith('rejected:'), '前置：START 被拒建 rejected:* 占位');
    assert.equal(rejected.status, 'error', '前置：占位 error 态');
    finalizeStartCalls.length = 0;
    await dStore.finalizeThinkingStreamTranslation('rf', 'm-rf', '落库思考');
    assert.equal(finalizeStartCalls.length, 0, 'rejected:* thinking 占位在 finalize 时不得迁移 START');
    assert.equal(dStore.forTarget('rf', { kind: 'thinking', messageId: 'm-rf' }), undefined, '不得为落库思考建幽灵条目');
    assert.equal(dStore.forTarget('rf', { kind: 'thinking-stream' })!.status, 'error', '占位 error 态不被翻回');
  } finally {
    startRejectMode = false;
    dStore = null;
  }
});

check('P3-C1 真实 Pinia：切回原文后迟到段/终态不翻回译文 + 跨会话不串台 + 迟到整段重写幂等', () => {
  setActivePinia(createPinia());
  const store = useTranslationStore();
  // 翻译进行中（2 并发槽在飞语义 → 两段 delta 相继推送）
  store.handleEvent(evtP('T1', 's1', { kind: 'message', messageId: 'm1' }, 'started', { total: 2 }));
  assert.equal(store.byId['T1'].showingTranslation, true, '新建条目缺省显示译文');
  // 用户主动切回原文（toggleShowing 纯视图切换 + localStorage 持久化）
  store.toggleShowing('T1');
  assert.equal(store.byId['T1'].showingTranslation, false, '切回原文视图态应生效');
  // 在飞旧请求完成返回：乱序（段 1 先、段 0 后）
  store.handleEvent(evtP('T1', 's1', { kind: 'message', messageId: 'm1' }, 'delta', { idx: 1, text: '段一译文', total: 2 }));
  store.handleEvent(evtP('T1', 's1', { kind: 'message', messageId: 'm1' }, 'delta', { idx: 0, text: '段零译文', total: 2 }));
  assert.deepEqual(
    store.byId['T1'].segments.map((s) => [s.index, s.translated]),
    [[0, '段零译文'], [1, '段一译文']],
    '迟到段按 index 归位（乱序到达不乱序存储）',
  );
  assert.equal(store.byId['T1'].showingTranslation, false, '迟到段完成不得把用户已切回的原文视图翻回译文');
  // 终态到达
  store.handleEvent(evtP('T1', 's1', { kind: 'message', messageId: 'm1' }, 'done', { total: 2 }));
  assert.equal(store.byId['T1'].status, 'done');
  assert.equal(store.byId['T1'].showingTranslation, false, '终态不得强行翻回译文视图（P3-C1 核心断言）');
  // 跨会话不串台：s2/m9 的事件不得污染 s1/m1 条目
  store.handleEvent(evtP('T2', 's2', { kind: 'message', messageId: 'm9' }, 'started', { total: 1 }));
  store.handleEvent(evtP('T2', 's2', { kind: 'message', messageId: 'm9' }, 'delta', { idx: 0, text: '另一会话译文', total: 1 }));
  assert.equal(store.forTarget('s1', { kind: 'message', messageId: 'm1' })?.translationId, 'T1', 's1 索引不得被 s2 事件污染');
  assert.deepEqual(store.byId['T1'].segments.map((s) => s.translated), ['段零译文', '段一译文'], '他会话段不得写入本条目');
  assert.equal(store.byId['T1'].showingTranslation, false);
  // 迟到整段重写（段内全量替换幂等）：文本替换、序不变、status/视图态不动
  store.handleEvent(evtP('T1', 's1', { kind: 'message', messageId: 'm1' }, 'delta', { idx: 1, text: '段一译文v2（第 1 轮迟到回调覆盖）', total: 2 }));
  assert.deepEqual(
    store.byId['T1'].segments.map((s) => s.translated),
    ['段零译文', '段一译文v2（第 1 轮迟到回调覆盖）'],
    '迟到整段重写应全量替换同 index 段',
  );
  assert.deepEqual(store.byId['T1'].segments.map((s) => s.index), [0, 1], '重写后段序不变');
  assert.equal(store.byId['T1'].status, 'done', 'delta 不得改写终态 status');
});

// ── R2-P2-3（2026-11-28 review round2）：stop 收口与 rejected 占位视图态保持 ──

await checkAsync('R2-P2-3(1) rejected:* 条目 stop：本地收口 stopped + showingTranslation=false + 零 translateStop IPC', async () => {
  setActivePinia(createPinia());
  dStore = useTranslationStore();
  startRejectMode = true;
  stopCalls.length = 0;
  try {
    await dStore.start('s-r2a', { kind: 'stream' }, '确定性拒绝场景正文');
    const rejected = dStore.forTarget('s-r2a', { kind: 'stream' });
    assert.ok(rejected, '前置：被拒 START 应建 rejected:* 占位条目');
    assert.ok(rejected!.translationId.startsWith('rejected:'), '前置：占位 id 形态 rejected:*');
    assert.equal(rejected!.status, 'error', '前置：占位为 error 态（错误横条可见）');
    assert.equal(rejected!.showingTranslation, true, '前置：首建占位缺省显示译文');
    await dStore.stop(rejected!.translationId);
    const after = dStore.forTarget('s-r2a', { kind: 'stream' })!;
    assert.equal(after.status, 'stopped', 'R2-P2-3：rejected:* stop 后本地 status 必须收口 stopped（修复前停留 error 占位态）');
    assert.equal(after.showingTranslation, false, 'stop 同时回落原文视图');
    assert.deepEqual(stopCalls, [], 'rejected:* 不得发 translateStop IPC（主进程查无 rejected:* 必返 false，发即无意义调用）');
  } finally {
    startRejectMode = false;
    dStore = null;
  }
});

await checkAsync('R2-P2-3(2) 普通条目 translateStop=false（主进程查无此 id）：本地收口 stopped，已译段保留', async () => {
  setActivePinia(createPinia());
  dStore = useTranslationStore();
  stopCalls.length = 0;
  stopResult = false;
  stopShouldThrow = false;
  try {
    dStore.handleEvent(evtP('T-r2n', 's-r2n', { kind: 'stream' }, 'started', { total: 1 }));
    dStore.handleEvent(evtP('T-r2n', 's-r2n', { kind: 'stream' }, 'delta', { idx: 0, text: '段零译文', total: 1 }));
    assert.equal(dStore.byId['T-r2n'].status, 'translating', '前置：条目 translating');
    assert.equal(dStore.byId['T-r2n'].showingTranslation, true, '前置：显示译文');
    await dStore.stop('T-r2n');
    assert.deepEqual(stopCalls, ['T-r2n'], '普通条目 stop 必须真实发 translateStop IPC');
    assert.equal(dStore.byId['T-r2n'].status, 'stopped', 'translateStop=false 必须本地收口 stopped（修复前停留 translating 等主进程终态事件——主进程查无此 id 事件永不到达）');
    assert.equal(dStore.byId['T-r2n'].showingTranslation, false, '收口同时回落原文视图');
    assert.equal(dStore.byId['T-r2n'].segments[0]?.translated, '段零译文', '已译段保留（收口不清段）');
  } finally {
    stopResult = true;
    dStore = null;
  }
});

await checkAsync('R2-P2-3(3) 普通条目 translateStop 抛错（桥断）：同样本地收口 stopped', async () => {
  setActivePinia(createPinia());
  dStore = useTranslationStore();
  stopCalls.length = 0;
  stopResult = true;
  stopShouldThrow = true;
  try {
    dStore.handleEvent(evtP('T-r2t', 's-r2t', { kind: 'stream' }, 'started', { total: 1 }));
    await dStore.stop('T-r2t');
    assert.deepEqual(stopCalls, ['T-r2t'], 'stop 必须尝试发 IPC（抛错前）');
    assert.equal(dStore.byId['T-r2t'].status, 'stopped', 'invoke 抛错同样本地收口 stopped（桥断后终态事件永不到达，修复前停留 translating）');
    assert.equal(dStore.byId['T-r2t'].showingTranslation, false, '收口回落原文');
  } finally {
    stopShouldThrow = false;
    dStore = null;
  }
});

await checkAsync('R2-P2-3(4) start 重复被拒：同 key 旧占位非 stopped 保留其 showingTranslation（确定性拒绝不闪烁回译文）；stopped 旧占位显式重开回 true', async () => {
  setActivePinia(createPinia());
  dStore = useTranslationStore();
  startRejectMode = true;
  try {
    await dStore.start('s-r2p', { kind: 'message', messageId: 'm1' }, '占位场景正文');
    const ph1 = dStore.forTarget('s-r2p', { kind: 'message', messageId: 'm1' })!;
    assert.ok(ph1.translationId.startsWith('rejected:'), '前置：首建 rejected:* 占位');
    dStore.toggleShowing(ph1.translationId); // 用户切回原文
    assert.equal(dStore.byId[ph1.translationId].showingTranslation, false, '前置：用户已切回原文');
    // 流式追译/重试重发 START 再次被拒——确定性拒绝重复发生不得把视图闪回译文
    await dStore.start('s-r2p', { kind: 'message', messageId: 'm1' }, '占位场景正文（增长后重发）');
    const ph2 = dStore.forTarget('s-r2p', { kind: 'message', messageId: 'm1' })!;
    assert.ok(ph2.translationId.startsWith('rejected:'), '重发仍被拒仍为占位');
    assert.equal(ph2.showingTranslation, false, '旧占位非 stopped → 保留其 showingTranslation=false（修复前重置 true 强切回译文闪烁）');
    // stopped 边界：旧占位已 stopped → 视为显式重开，回到 true
    await dStore.stop(ph2.translationId);
    assert.equal(dStore.byId[ph2.translationId].status, 'stopped', '前置：R2-P2-3(1) stop 收口 stopped');
    await dStore.start('s-r2p', { kind: 'message', messageId: 'm1' }, '占位场景正文（stopped 后重试重发）');
    const ph3 = dStore.forTarget('s-r2p', { kind: 'message', messageId: 'm1' })!;
    assert.equal(ph3.showingTranslation, true, '旧占位已 stopped → 显式重开语义回 true');
    assert.equal(ph3.status, 'error', '重试重发仍为确定性拒绝占位（error 态错误横条可见）');
  } finally {
    startRejectMode = false;
    dStore = null;
  }
});

// ═══════════════════════════ E 组 · P2-11 主进程行为（真实 service/engines vm 装载） ═══════════════════════════
console.log('\n=== E 组 · P2-11 复用 entry 段复位与粘性清位（真实 service + transport seam）===');

await checkAsync('P2-11(1) 首段失败后复用 START：failed 段复位 pending 真实重译至 done + error 态粘性清位', async () => {
  const segA = 'Alpha paragraph one — first segment fixture text long enough to pass the tail merge threshold of forty characters.';
  const segB = 'Beta paragraph two — second segment fixture text also long enough to pass the forty characters threshold.';
  const source = `${segA}\n${segB}`;
  let failSegA = true;
  const { mod, hooks, pushes, calls } = loadP2Service((segment) =>
    segment === segA && failSegA ? { ok: false, error: 'engine down (fixture)' } : { ok: true, text: `【译】${segment}` },
  );
  const started = (await mod.startTranslation('sess-fixc', { kind: 'message', messageId: 'm1' }, source)) as {
    ok: boolean; translationId?: string; error?: string;
  };
  assert.equal(started.ok, true, `START 应受理：${started.error ?? ''}`);
  const entryId = started.translationId!;
  await waitForP2(() => hooks.translations?.get(entryId)?.status === 'error', 4000, '首轮 error（段 A 全组耗尽）');
  const entry = hooks.translations!.get(entryId)!;
  assert.equal(entry.segments.length, 2, '两自然段（各 ≥40 字避开尾部碎段并入）应切两段');
  assert.deepEqual(entry.segments.map((s: any) => s.status), ['failed', 'done'], '首轮：段 A failed、段 B done');
  assert.ok(typeof entry.engineId === 'string' && entry.engineId.length > 0, '首轮段 B 成功应定粘引擎');
  assert.ok(typeof entry.error === 'string' && entry.error.length > 0, 'error 态应携失败原因（渲染层错误条数据源）');
  const callsA1 = calls.filter((c) => c.segment === segA).length;
  assert.ok(callsA1 >= 1, '首轮段 A 应有引擎尝试');

  // 复用 START（同 target 同文）——修复前：fillSegments 身份保全保留 failed 段 → runTranslation
  // 只捡 pending → 永卡 translating（错误条又被清掉）= P2-11 缺陷本体
  failSegA = false;
  const again = (await mod.startTranslation('sess-fixc', { kind: 'message', messageId: 'm1' }, source)) as {
    ok: boolean; translationId?: string; error?: string;
  };
  assert.equal(again.ok, true);
  assert.equal(again.translationId, entryId, '同 target 复用同一 entry');
  assert.equal(entry.status, 'translating', '复用 START 翻回 translating');
  assert.equal(entry.engineId, undefined, 'P2-11：error 态复用应清粘性引擎位（重选健康引擎）');
  assert.equal(entry.stickyFailStreak, 0, 'P2-11：error 态复用应清粘性连败计数');
  await waitForP2(() => hooks.translations!.get(entryId)!.status === 'done', 4000, '复用 START 后 done');
  assert.deepEqual(entry.segments.map((s: any) => s.status), ['done', 'done'], '复位后段 A 真实重译至 done');
  assert.equal(entry.segments[0].translated, `【译】${segA}`, '段 A 译文为二轮回包（非占位串）');
  const callsA2 = calls.filter((c) => c.segment === segA).length;
  assert.ok(callsA2 > callsA1, `failed 段在复用 START 后应被重译（尝试数 ${callsA1} → ${callsA2}）`);
  const kinds = pushes.filter((p) => p.payload.translationId === entryId).map((p) => p.payload.kind);
  assert.equal(kinds.filter((k) => k === 'error').length, 1, '仅首轮 error，复用 START 后不得再入 error');
  assert.equal(kinds.filter((k) => k === 'started').length, 2, '恰好两轮 started');
  assert.equal(kinds[kinds.length - 1], 'done', '终态应为 done');
});

await checkAsync('P2-11(2) 非 error 态复用（done 缓存全命中再 START）不清粘性引擎位', async () => {
  const segA = 'Gamma paragraph one — fixture text for the all-success round that is long enough to pass forty chars.';
  const segB = 'Delta paragraph two — fixture text for the all-success round also long enough to pass forty chars.';
  const source = `${segA}\n${segB}`;
  const { mod, hooks } = loadP2Service((segment) => ({ ok: true, text: `【译】${segment}` }));
  const r1 = (await mod.startTranslation('sess-fixc2', { kind: 'message', messageId: 'm1' }, source)) as {
    ok: boolean; translationId?: string;
  };
  assert.equal(r1.ok, true);
  const entryId = r1.translationId!;
  await waitForP2(() => hooks.translations?.get(entryId)?.status === 'done', 4000, '首轮 done');
  const entry = hooks.translations!.get(entryId)!;
  const engineIdBefore = entry.engineId;
  assert.ok(typeof engineIdBefore === 'string' && engineIdBefore.length > 0, '首轮成功应定粘');
  const streakBefore = entry.stickyFailStreak;
  await mod.startTranslation('sess-fixc2', { kind: 'message', messageId: 'm1' }, source);
  assert.equal(entry.engineId, engineIdBefore, 'done 态幂等扩展不得清粘性引擎位（P2-11 只清 error 态）');
  assert.equal(entry.stickyFailStreak, streakBefore, 'done 态幂等扩展不得清粘性连败计数');
  assert.equal(entry.status, 'done', '缓存全命中再 START 仍为 done');
});

await checkAsync('R2-P2-5(1) 在飞批中并发 START：seg0 保持 failed 不复位、entry.error 不被清空、segB 零重译、批收尾仍 error', async () => {
  const segA = 'Echo paragraph one — fixture for the mid-flight concurrency gate, long enough for the segment splitter to keep it whole.';
  const segB = 'Foxtrot paragraph two — fixture for the mid-flight concurrency gate, long enough for the splitter to keep it whole too.';
  const source = `${segA}\n${segB}`;
  // segB 手工挂起（transport resolve 采纳 responder 返回的 Promise）→ 构造 running=true 在飞窗口；
  // segA 延迟 80ms 失败 → 窗口内 seg0 已失败而批未收尾。
  let releaseSegB: (() => void) | null = null;
  const segBGate = new Promise<{ ok: true; text: string }>((resolve) => {
    releaseSegB = (): void => resolve({ ok: true, text: `【译】${segB}` });
  });
  const { mod, hooks, calls } = loadP2Service((segment) => {
    if (segment === segA) {
      return (async (): Promise<{ ok: false; error: string }> => {
        await sleep(80);
        return { ok: false, error: 'engine down (fixture)' };
      })();
    }
    if (segment === segB) return segBGate;
    return { ok: true, text: `【译】${segment}` };
  });
  const started = (await mod.startTranslation('sess-r2b', { kind: 'message', messageId: 'm1' }, source)) as {
    ok: boolean; translationId?: string; error?: string;
  };
  assert.equal(started.ok, true, `START 应受理：${started.error ?? ''}`);
  const entryId = started.translationId!;
  const entry = (): any => hooks.translations!.get(entryId)!;
  // 等 seg0 真实失败（segB 仍挂起 → running=true 的在飞批窗口）
  await waitForP2(() => entry().segments[0]?.status === 'failed', 4000, 'seg0 在飞失败');
  assert.equal(entry().status, 'translating', '前置：segB 在飞 → entry 仍 translating（批未收尾）');
  assert.equal(entry().running, true, '前置：在飞批 running=true');
  assert.ok(typeof entry().error === 'string' && entry().error.length > 0, '前置：seg0 失败已写 entry.error');
  assert.equal(entry().stickyFailStreak >= 1, true, '前置：失败已记粘性连败');
  // 基线：首轮 segA 引擎尝试数（组内逐引擎降级吸收失败——单轮可多次尝试，P2-11(1) 同口径）
  const callsA1 = calls.filter((c) => c.segment === segA).length;
  assert.ok(callsA1 >= 1, '前置：seg0 首轮应有引擎尝试');
  // 在飞窗口内并发 START（流式追译同形态：同 target 同文幂等扩展）
  await mod.startTranslation('sess-r2b', { kind: 'message', messageId: 'm1' }, source);
  assert.equal(entry().segments[0].status, 'failed', 'R2-P2-5：在飞批中并发 START 不得把 seg0 复位为 pending（修复前 failed→pending 与在飞批互踩）');
  assert.ok(typeof entry().error === 'string' && entry().error.length > 0, 'R2-P2-5：在飞批中并发 START 不得清 entry.error（修复前被无条件清空）');
  assert.equal(entry().segments[1].status, 'translating', 'segB 在飞态不被并发 START 打扰');
  assert.equal(calls.filter((c) => c.segment === segB).length, 1, 'segB 已在飞段不得被重复入批（零重译）');
  // 放行 segB → 批收尾：seg0 failed 未被复位 → entry 终态 error（已译段保留）
  releaseSegB!();
  await waitForP2(() => entry().status === 'error', 4000, '批收尾 error（seg0 failed 保持）');
  assert.equal(entry().segments[0].status, 'failed', '收尾后 seg0 保持 failed');
  assert.ok(typeof entry().error === 'string' && entry().error.length > 0, '收尾后 entry.error 保留（错误条数据源）');
  assert.equal(entry().segments[1].status, 'done', 'segB 正常完成');
  assert.equal(entry().segments[1].translated, `【译】${segB}`, 'segB 译文为唯一一轮回包');
  assert.equal(entry().running, false, '批收尾 running 复位');
  assert.equal(
    calls.filter((c) => c.segment === segA).length,
    callsA1,
    `seg0 全程零额外重译（首轮 ${callsA1} 次尝试后保持 failed；修复前被复位重译 → 尝试数增加）`,
  );
});

// ═══════════════════════════ F 组 · R2-B ChatPage watch 行为（源码切片真实执行） ═══════════════════════════
console.log('\n=== F 组 · R2-B ChatPage watch 声明序 + rejected 门控（源码契约 + 行为双保险）===');

check('R2-B(源码) 切会话 cancel watch 声明序早于两个流式 watch + 后置重复 cancel 已删 + hasActiveStreamTranslation 排除 rejected:*', () => {
  const watches = extractThrottleWatchesR2(chatPageCodeR2);
  // 专属「切会话双 cancel」watch：watcher 源为 () => store.activeSession?.id 且回调含双 cancel
  const cancelWatchIdx = watches.findIndex((w) =>
    w.text.replace(/\s+/g, ' ').includes('() => store.activeSession?.id')
    && w.text.includes('streamFollowThrottle.cancel()')
    && w.text.includes('thinkingFollowThrottle.cancel()'));
  assert.ok(cancelWatchIdx > -1, '未找到「切会话双 cancel」watch（watcher 源 activeSession?.id + 双 cancel）');
  assert.ok(
    watches[cancelWatchIdx].text.includes("flush: 'sync'"),
    '切会话 cancel watch 必须 flush:\'sync\'——Vue 3.5.38 同组件 watcher 同 job.id（augmentJob 设 instance.uid / 无实例 getId=-1），同 flush 按触发到达序不按声明序，pre flush 的 cancel 会被翻译事件先入队的 stream watch 反超误杀重排程（R2-P2-4 实证，见本文件 F 组注）',
  );
  const streamWatchIdx = watches.findIndex((w) => w.text.includes("hasActiveStreamTranslation(sid, 'stream')"));
  assert.ok(streamWatchIdx > -1, '未找到 stream 流式 watch');
  assert.ok(
    cancelWatchIdx < streamWatchIdx,
    `切会话 cancel watch 声明序（${cancelWatchIdx}）必须早于 stream 流式 watch（${streamWatchIdx}）——后置 cancel 同 flush 误杀流式 watch 对切回会话的重排程（R2-P2-4）`,
  );
  // 后置重复 cancel 已删除：含 planStore.loadPlan(newId) 的切会话生命周期 watch 不得再含 cancel
  const lifecycleBlock = watches.find((w) => w.text.includes('planStore.loadPlan(newId)'));
  assert.equal(lifecycleBlock, undefined, '切会话生命周期 watch（loadPlan）不得再引用流式 throttle（后置重复 cancel 未删除）');
  // R2-P2-3（配合 R2-P2-4 watch 序同批落地）：hasActiveStreamTranslation 排除 rejected:*（确定性拒绝不周期重试）
  const fnEnd = chatPageCodeR2.indexOf('const streamFollowThrottle');
  const fnBlock = chatPageCodeR2.slice(chatPageCodeR2.indexOf('function hasActiveStreamTranslation'), fnEnd);
  assert.ok(
    fnBlock.includes("!entry.translationId.startsWith('rejected:')"),
    'hasActiveStreamTranslation 必须追加 rejected:* 排除（确定性拒绝改由用户点「重新翻译」）',
  );
});

await checkAsync('R2-P2-4(行为) 切回后台已累积新段的会话：追译排程不被切会话 watch 同 tick 误杀，尾拍 START 落到新会话', async () => {
  const h = buildR2WatchHarness();
  try {
    const textA = 'A 会话流式正文（fixture，第一拍素材）';
    const textB = 'B 会话后台累积的新段正文（fixture，切回后的追译素材）';
    // 会话 A：stream entry 在场（translating）+ 正文在场 → 流式 watch 排程一拍。
    // 分两步让 session-id 变化的 flush 先行稳定（修复前后置 cancel watch 在同 flush 会误杀首拍，
    // 属被修复缺陷本体，不能作为前置）；第二步仅动 displayContent → 仅流式 watch 触发排程。
    h.translationStore.handleEvent(evtP('T-A', 'A', { kind: 'stream' }, 'started', { total: 1 }));
    h.store.activeSession = { id: 'A' };
    h.store.streamingContent = textA;
    await nextTick();
    h.displayContent.value = textA;
    await nextTick();
    assert.ok(h.streamFollowThrottle.isPending(), '前置：A 会话追译拍已排程');
    // 切会话到 B：B 的 stream entry 在场且后台已累积新段（同 flush 触发全部 pre watch，同组件同
    // job.id 按触发到达序；切会话 cancel 走 flush:'sync' 同步先行，详见上方 :451-453 注）
    h.translationStore.handleEvent(evtP('T-B', 'B', { kind: 'stream' }, 'started', { total: 1 }));
    h.store.activeSession = { id: 'B' };
    h.store.streamingContent = textB;
    h.displayContent.value = textB;
    await nextTick();
    assert.ok(
      h.streamFollowThrottle.isPending(),
      'R2-P2-4：切会话后对 B 的追译排程必须存活——切会话 cancel watch 后置声明时同 flush 误杀刚重排程的拍',
    );
    // 尾拍落地：≤1.3s 周期内 START 发起且落到 B 的 stream target、携带 B 的最新正文
    await waitForP2(
      () => finalizeStartCalls.some((c) => c.sessionId === 'B' && c.target.kind === 'stream'),
      2500,
      'B 会话追译 START 尾拍',
    );
    const bCall = finalizeStartCalls.find((c) => c.sessionId === 'B' && c.target.kind === 'stream')!;
    assert.equal(bCall.sourceText, textB, '追译拍必须携带切回会话的新段文本');
    assert.ok(h.translationStore.forTarget('B', { kind: 'stream' }), '追译 START 后 B 的 stream target entry 在场');
  } finally {
    h.streamFollowThrottle.cancel();
    h.thinkingFollowThrottle.cancel();
    dStore = null;
  }
});

await checkAsync('R2-P2-4(行为)+R2-P2-3 rejected:* 确定性拒绝：零周期重复 START + stop 本地收口零 IPC + 停止后零复活', async () => {
  const h = buildR2WatchHarness();
  try {
    const textR = 'R 会话确定性拒绝场景正文（fixture）';
    h.store.activeSession = { id: 'R' };
    h.store.streamingContent = textR;
    h.displayContent.value = textR;
    await nextTick(); // entry 缺席 → 流式 watch cancel 早退，零排程（前后置同）
    startRejectMode = true;
    await h.translationStore.start('R', { kind: 'stream' }, textR);
    const rejected = h.translationStore.forTarget('R', { kind: 'stream' })!;
    assert.ok(rejected.translationId.startsWith('rejected:'), '前置：START 被拒建 rejected:* 占位');
    assert.equal(rejected.status, 'error', '前置：占位 error 态');
    finalizeStartCalls.length = 0;
    stopCalls.length = 0;
    // 流式正文增长 → watch 触发：确定性拒绝不得周期重试（修复前 hasActiveStreamTranslation 放行
    // → 1.3s 尾拍重复 START 复活占位）
    h.displayContent.value = `${textR}（增长一截）`;
    h.store.streamingContent = h.displayContent.value;
    await nextTick();
    await sleep(1500); // 越过 1300ms 尾拍窗
    assert.equal(finalizeStartCalls.length, 0, '确定性拒绝不得被流式 watch 周期性重复 START（rejected:* 门控缺失即红）');
    // 用户停止该占位：本地收口 stopped + 零 IPC
    const rejectedId = rejected.translationId;
    await h.translationStore.stop(rejectedId);
    const after = h.translationStore.forTarget('R', { kind: 'stream' })!;
    assert.equal(after.status, 'stopped', 'R2-P2-3：rejected:* stop 后 status 收口 stopped');
    assert.equal(after.showingTranslation, false, 'R2-P2-3：stop 后 showingTranslation=false');
    assert.deepEqual(stopCalls, [], 'R2-P2-3：rejected:* stop 零 translateStop IPC');
    // 停止后仍不得被 1.3s 追译自动复活
    h.displayContent.value = `${textR}（停止后再增长）`;
    h.store.streamingContent = h.displayContent.value;
    await nextTick();
    await sleep(1500);
    assert.equal(finalizeStartCalls.length, 0, 'stop 后不得被 1.3s 追译自动复活');
  } finally {
    startRejectMode = false;
    h.streamFollowThrottle.cancel();
    h.thinkingFollowThrottle.cancel();
    dStore = null;
  }
});

const summary = `\n结果：${pass} 通过 / ${fail} 失败`;
console.log(summary);
process.exit(fail === 0 ? 0 : 1);
}

void main();
