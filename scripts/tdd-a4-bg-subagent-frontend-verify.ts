// tdd-a4-bg-subagent-frontend-verify.ts
// 点 A4（2026-12-05 七项修复）：异步后台子 Agent 前端交互、真实终态、唤醒边界与双端对齐契约卷。
// 覆盖 02-test-cases.md §A4-01～A4-21 + 突变 M-A4-1～3 反钉。
//
// 测试形态（与 tdd-a3/tdd-subagent 卷同纪律）：优先直接导入 shared/纯逻辑模块做行为验证
// （turn-boundary / composer-ui / task-notification / subagent-groups / group-messages 的归约
// 与判定函数），辅以 readFileSync 源码级接线契约（仅钉本点申报清单内的源文件）。
//
// 分工边界（A8-INTEGRATE 承担部分）：A4-20/21 的网页端真窗 CDP 与 F5 刷新重连断言由收尾点
// A8-INTEGRATE 的双端链（cdp-*-e2e）承担；本脚本只钉「网页桥接完备性」——零新增 IPC（键集
// 1:1 由 tdd-web-access-wiring-verify 既有卷守）+ 双端共源组件（触发头/终态组件均在
// src/renderer 共用、无 secure-only API 门控缺失）。
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync as fsExistsSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
// 行为验证面（静态相对导入；tsx 直跑，与 tdd-subagent-verify 同形态）。
import { computeStreamDedupStartIndex, computeTurnStartIndex } from '../src/shared/turn-boundary';
import { getAbortHintText, getAbortTitleText } from '../src/shared/composer-ui';
import { formatTaskNotificationHeadline, parseTaskNotificationMessage, isAsyncAgentLaunchResult } from '../src/shared/task-notification';
import { groupMessagesForRender } from '../src/renderer/utils/group-messages';
import { aggregateSubAgentGroups } from '../src/renderer/utils/subagent-groups';
// R1-P3-01（round-002 修复）：Pinia 真实 store 行为断言——静态 import pinia（tsx ESM 下
// 动态 import('pinia') 可能解析到独立模块实例，setActivePinia 对 store 所在实例不生效）。
import { setActivePinia, createPinia } from 'pinia';
import { useSessionStore } from '../src/renderer/stores/session-store';
import { useChat } from '../src/renderer/composables/use-chat';
import type { RenderableMessage } from '../src/shared/types/export-image';
import type { Message } from '../src/shared/types/session';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (p: string): string => readFileSync(path.join(ROOT, p), 'utf8');
const exists = (p: string): boolean => fsExistsSync(path.join(ROOT, p));

// ── 真实组件挂载加载器（IR1-P1-01 / IR1-P2-04 行为回归；M-2 升级为真实挂载形态）──────────────
// 项目无 jest/vitest：借 @vue/compiler-sfc + typescript 把 .vue 现编译成 CJS，在 sandbox
// require 中把相对 import 指回真实模块；用 @vue/runtime-core createRenderer 的无 DOM nodeOps
// 真实挂载（参照审查探针 rv-probe-p302.ts），使 onMounted/onBeforeUnmount/onUnmounted/useId
// 在真实组件实例上下文中注册与执行（旧「裸调 setup」形态会丢生命周期并打 Vue warn）。
// 返回的 setup(props) 仍给原始 setupResult（computed/ref 保持 .value 形态），既有断言零改。
const nodeRequire = createRequire(import.meta.url);
// M-2：登记所有真实挂载加载器，main() 收口统一 unmount（useNow 100ms interval 等宿主句柄
// 归零，避免测试进程结束后被 interval 保活）。
const mountedSfcLoaders: Array<{ unmount(): void }> = [];
function loadSfcSetup(relPath: string): {
  setup: (props: Record<string, unknown>) => Record<string, any>;
  store: ReturnType<typeof useSessionStore>;
  unmount: () => void;
} {
  const compilerSfc = nodeRequire('@vue/compiler-sfc') as typeof import('@vue/compiler-sfc');
  const ts = nodeRequire('typescript') as typeof import('typescript');
  const { createRenderer, h } = nodeRequire('vue') as typeof import('vue');
  const abs = path.join(ROOT, relPath);
  const { descriptor } = compilerSfc.parse(readFileSync(abs, 'utf8'), { filename: relPath });
  const compiled = compilerSfc.compileScript(descriptor, { id: 'tdd-a4-probe' });
  const toCjs = (code: string) => ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const moduleObj: { exports: Record<string, any> } = { exports: {} };
  const sandboxRequire = (spec: string): unknown => {
    if (spec.startsWith('.')) {
      // '.vue' 子组件仅作模板渲染用，行为测试不触及；返回 render 空壳避免深链加载。
      if (spec.endsWith('.vue')) return { render: () => null };
      return nodeRequire(path.resolve(path.dirname(abs), spec) + '.ts');
    }
    return nodeRequire(spec);
  };
  // window 在 sandbox 上下文挂活引用：用例把 globalThis.window 换成 stub 后，组件 setup/
  // 生命周期回调（vm realm 内自由变量 window）读到同一对象；get 时动态取宿主 globalThis。
  const sandboxGlobals = {
    require: sandboxRequire, module: moduleObj, exports: moduleObj.exports, console,
    get window() { return (globalThis as { window?: unknown }).window; },
    setTimeout, clearTimeout, setInterval, clearInterval,
  };
  vm.runInNewContext(toCjs(compiled.content), sandboxGlobals, { filename: relPath + '.cjs' });
  const Component = moduleObj.exports.default as {
    setup: (p: Record<string, unknown>, ctx: unknown) => Record<string, any>;
    props?: Record<string, unknown>;
  };
  assert.equal(typeof Component?.setup, 'function', `${relPath} 缺 defineComponent.setup（SFC 编译失败）`);
  setActivePinia(createPinia());
  const store = useSessionStore();
  const renderer = createRenderer({
    insert() {}, remove() {}, createElement: (tag: string) => ({ tag }), createText: (text: string) => ({ text }),
    createComment: (text: string) => ({ text }), setText() {}, setElementText() {}, parentNode() { return null; },
    nextSibling() { return null; }, patchProp() {},
  } as never);
  const apps: Array<{ mount(p: unknown): void; unmount(): void }> = [];
  let rawBindings: Record<string, any> = {};
  const loader = {
    setup: (props) => {
      // 包装层捕获原始 setupResult（setups 在真实实例上下文内执行，生命周期钩子有效）。
      // 直接用闭包里的 props（调用方传入的原始对象）调 SFC setup——绕开 Vue props 解析/
      // 默认值/校验造成的键缺失；真实实例上下文只用于生命周期钩子注册。
      const Wrapped = {
        ...Component,
        props: Component.props ?? Object.keys(props),
        setup: (_p: Record<string, unknown>, ctx: unknown) => {
          rawBindings = Component.setup(props, ctx);
          return rawBindings;
        },
        // M-2：真实挂载只为让 setup 在有效实例上下文执行（生命周期钩子/useId 注册），
        // 模板子链（vue-draggable-plus 等需 DOM）不参与本加载器的纯 setup 断言 → 空渲染。
        render: () => null,
      };
      // Root props 经父组件 render(h(Wrapped, props)) 传入（custom renderer 的 app.mount 首参是容器，
      // 不接受 props）——真实实例上下文 + 真实 props 解析，setup 与生命周期钩子都实跑。
      const app = renderer.createApp({ render: () => h(Wrapped as never, props as never) } as never);
      apps.push(app);
      app.mount({ tag: 'root' } as never);
      return rawBindings;
    },
    store,
    unmount: () => { for (const a of apps) a.unmount(); apps.length = 0; },
  };
  mountedSfcLoaders.push(loader);
  return loader;
}

// ── R1-F-A4-04（round-002）：真实挂载右侧活动面板 + 假计时器夹具 ─────────────
// B3 最小同步（2026-12-10）：单任务停止钮的唯一归属点已收口到 TaskQueuePanel
// （BackgroundTaskBar.vue 整文件删除），本夹具随之改挂 TaskQueuePanel。
// 复用审查探针 rv-probe-p302 的形态：@vue/compiler-sfc 现编译 + 自定义无 DOM renderer
// 真实挂载，把 setTimeout/clearTimeout 换成可控打点，window.claudeLink 由用例注入 deferred IPC。
interface FG5Timer { cb: () => void; ms?: number }
interface FG5Harness {
  app: { unmount(): void };
  state: Record<string, any>;
  timers: Map<number, FG5Timer>;
  log: Array<{ op: 'set' | 'clear'; id: number; ms?: number; at: string }>;
  setPhase(p: string): void;
}
function mountBarWithFakeTimers(stopImpl: (sid: string, tid: string) => Promise<unknown>): FG5Harness {
  const compilerSfc = nodeRequire('@vue/compiler-sfc') as typeof import('@vue/compiler-sfc');
  const ts = nodeRequire('typescript') as typeof import('typescript');
  const { createRenderer } = nodeRequire('vue') as typeof import('vue');
  const abs = path.join(ROOT, 'src/renderer/components/task/TaskQueuePanel.vue');
  const { descriptor } = compilerSfc.parse(readFileSync(abs, 'utf8'), { filename: abs });
  const compiled = compilerSfc.compileScript(descriptor, { id: 'tdd-a4-fg5' });
  const toCjs = (code: string) => ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const timers = new Map<number, FG5Timer>();
  const log: FG5Harness['log'] = [];
  let nextId = 1;
  let phase = 'mount';
  const sandboxRequire = (spec: string): unknown => {
    if (spec.startsWith('.')) {
      if (spec.endsWith('.vue')) return { render: () => null };
      return nodeRequire(path.resolve(path.dirname(abs), spec) + '.ts');
    }
    return nodeRequire(spec);
  };
  const mod: { exports: Record<string, any> } = { exports: {} };
  const sandbox = {
    require: sandboxRequire, module: mod, exports: mod.exports, console,
    setTimeout: (cb: () => void, ms?: number): number => {
      const id = nextId++;
      timers.set(id, { cb, ms });
      log.push({ op: 'set', id, ms, at: phase });
      return id;
    },
    clearTimeout: (id: number): void => {
      log.push({ op: 'clear', id, at: phase });
      timers.delete(id);
    },
    // useNow() 在存在运行中卡时启动 100ms setInterval；用无操作桩替代，避免真实
    // 宿主 interval 在 main() 结束后仍保活进程（与被测停止计时器无关）。
    setInterval: (_cb: () => void, _ms?: number): number => nextId++,
    clearInterval: (_id: number): void => {},
    get window() { return (globalThis as { window?: unknown }).window; },
    get document() { return (globalThis as { document?: unknown }).document; },
  };
  (globalThis as { window?: unknown }).window = {
    addEventListener(): void {}, removeEventListener(): void {},
    claudeLink: {
      stopRunningTask: (sid: string, tid: string) => stopImpl(sid, tid),
      // TaskQueuePanel onMounted → loadOverview / changesStore.refresh 的最小桩（本夹具只关心停止链）。
      getQueueOverview: async () => ({
        tasks: [], executed: [],
        state: { sessionId: '', status: 'standby', standbyReason: null, countdownRemaining: 0, currentTaskId: null },
      }),
      listChanges: async () => ({ ok: true, files: [], baselineRef: '' }),
    },
  };
  (globalThis as { document?: unknown }).document = { addEventListener(): void {}, removeEventListener(): void {} };
  vm.runInNewContext(toCjs(compiled.content), sandbox, { filename: abs + '.cjs' });
  const renderer = createRenderer({
    insert() {}, remove() {}, createElement: (tag: string) => ({ tag }), createText: (text: string) => ({ text }),
    createComment: (text: string) => ({ text }), setText() {}, setElementText() {}, parentNode() { return null; },
    nextSibling() { return null; }, patchProp() {},
  } as never);
  const app = renderer.createApp({ ...mod.exports.default, render: () => null } as never);
  app.mount({} as never);
  const state = (app as any)._instance.setupState as Record<string, any>;
  return { app, state, timers, log, setPhase: (p: string) => { phase = p; } };
}

let passCount = 0;
let failCount = 0;
const failures: string[] = [];

async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  try {
    await fn();
    passCount += 1;
    console.log(`  ✅ ${name}`);
  } catch (e) {
    failCount += 1;
    const msg = e instanceof Error ? e.message : String(e);
    failures.push(`❌ ${name} — ${msg}`);
    console.log(`  ❌ ${name} — ${msg}`);
  }
}

// 最小消息工厂（RenderableMessage/Message 共享形状子集；未给字段给安全缺省）。
function msg(over: Partial<Message> & { id: string }): Message {
  return {
    sessionId: 's1',
    role: 'assistant',
    eventType: 'message',
    content: '',
    processKind: null,
    createdAt: new Date('2026-06-29T00:00:00.000Z').toISOString(),
    ...over,
  } as Message;
}

type LooseMsg = Array<{ role: 'user' | 'assistant' | 'system' | 'tool'; processKind?: string | null }>;

async function main(): Promise<void> {
  console.log('\n=== §1 唤醒触发头边界四件套（A4-10/11/12/16）===');

  // A4-10：唤醒触发头打断相邻过程折叠组（isBreak 识别 system:task_notification）。
  // B4 最小同步（2026-12-10 主对话流去噪）：触发头改为「不可见结构边界」（close(); continue;
  // 不推入 items）——G1/G2 仍严格隔断为两个独立 fold，但触发头自身不再作为可见 message 项渲染
  // （零胶囊，边界 2A）。本用例的切界语义原样保留，仅把「触发头独立成项」改负断言。
  await check('A4-10 唤醒触发头打断相邻过程折叠组：group-messages 以 system:task_notification 为不可见边界，G1/G2 严格被隔断为两个独立 fold（触发头不渲染为可见项，B4）', () => {
    const messages: RenderableMessage[] = [
      msg({ id: 'g1-tu', eventType: 'tool_use', processKind: 'tool:Bash', toolUseId: 'tu1', content: '{}' }),
      msg({ id: 'g1-tr', eventType: 'tool_result', processKind: 'tool:Bash', toolUseId: 'tu1', content: 'ok' }),
      msg({ id: 'n1', role: 'system', eventType: 'system', processKind: 'system:task_notification', content: '{"version":1,"taskId":"t1","toolUseId":null,"status":"completed","title":"上海","durationMs":4200}' }),
      msg({ id: 'g2-tu', eventType: 'tool_use', processKind: 'tool:Bash', toolUseId: 'tu2', content: '{}' }),
      msg({ id: 'g2-tr', eventType: 'tool_result', processKind: 'tool:Bash', toolUseId: 'tu2', content: 'ok2' }),
    ] as unknown as RenderableMessage[];
    const items = groupMessagesForRender(messages);
    const foldKeys = items.filter((it) => it.type === 'fold').map((it) => (it as { key: string }).key);
    assert.equal(foldKeys.length, 2, `触发头应把连续过程隔成两个 fold（实际 ${foldKeys.length}：${JSON.stringify(foldKeys)}）`);
    assert.equal(foldKeys[0], 'g1-tu');
    assert.equal(foldKeys[1], 'g2-tu');
    const notifItem = items.find((it) => it.type === 'message' && (it as { message: RenderableMessage }).message.id === 'n1');
    assert.ok(!notifItem, '触发头不得渲染为可见 message 项（B4 边界 2A：不可见结构边界）');
  });

  // A4-11：唤醒触发头界定 protectedFinalTextIds——派发后 <100 字短回复不被后续唤醒吞进 fold。
  // B4 最小同步：第二个触发头 n2 不再独立成项（不可见边界），但短回复仍须保持独立气泡。
  await check('A4-11 唤醒触发头保护前序短回复：18 字短正文在触发头到达后仍为独立 message 项（不被吸并进 fold；触发头为不可见边界，B4）', () => {
    const shortReply = '已为您并行启动上海和广州天气查询。';
    assert.ok(shortReply.length <= 100, '夹具须为 ≤100 字短正文');
    const messages: RenderableMessage[] = [
      msg({ id: 'g1-tu', eventType: 'tool_use', processKind: 'tool:Bash', toolUseId: 'tu1', content: '{}' }),
      msg({ id: 'n1', role: 'system', eventType: 'system', processKind: 'system:task_notification', content: '{"version":1,"taskId":"t1","toolUseId":null,"status":"stopped","title":"上海","durationMs":100}' }),
      msg({ id: 'short1', content: shortReply }),
      msg({ id: 'n2', role: 'system', eventType: 'system', processKind: 'system:task_notification', content: '{"version":1,"taskId":"t2","toolUseId":null,"status":"completed","title":"广州","durationMs":100}' }),
      msg({ id: 'g2-tu', eventType: 'tool_use', processKind: 'tool:Bash', toolUseId: 'tu2', content: '{}' }),
    ] as unknown as RenderableMessage[];
    const items = groupMessagesForRender(messages);
    const shortItem = items.find((it) => it.type === 'message' && (it as { message: RenderableMessage }).message.id === 'short1');
    assert.ok(shortItem, '短回复必须保持独立 message 项（被吞进 fold=回归 A4-11）');
    const n2Item = items.find((it) => it.type === 'message' && (it as { message: RenderableMessage }).message.id === 'n2');
    assert.ok(!n2Item, '第二个触发头不得渲染为可见项（B4：不可见边界）；其切界作用由 short1 独立成项自证');
  });

  // A4-12：唤醒触发头隔离中断脚注作用域（interruptedFinalTextIds 在触发头处 settle）——源码级钉。
  await check('A4-12 中断脚注作用域隔离：MessageList interruptedFinalTextIds 在 system:task_notification 处 settle（源码契约）', () => {
    const list = src('src/renderer/components/chat/MessageList.vue');
    assert.ok(list.includes("m.processKind === 'system:task_notification'"), 'interruptedFinalTextIds 须识别 system:task_notification');
    const fnStart = list.indexOf('const interruptedFinalTextIds');
    assert.ok(fnStart > -1, '缺 interruptedFinalTextIds computed');
    const fnSeg = list.slice(fnStart, list.indexOf('return out;', fnStart) + 10);
    assert.ok(fnSeg.includes('settle()'), '中断脚注 computed 内须在触发头处 settle()');
    const taskNotifIdx = fnSeg.indexOf('system:task_notification');
    const settleIdx = fnSeg.indexOf('settle();', taskNotifIdx);
    assert.ok(taskNotifIdx > -1 && settleIdx > taskNotifIdx, 'settle() 必须位于触发头分支之内（先识别后结算）');
  });

  // A4-16：流式去重边界锚定本次唤醒（computeStreamDedupStartIndex 行为验证）。
  await check('A4-16 流式去重锚定唤醒起点：computeStreamDedupStartIndex 在真实 user 与 system:task_notification 均切界', () => {
    assert.equal(typeof computeStreamDedupStartIndex, 'function', '缺导出 computeStreamDedupStartIndex');
    // 真实 user 切界。
    assert.equal(computeStreamDedupStartIndex([msg({ id: 'u1', role: 'user', content: 'q' }), msg({ id: 'a1', content: 'r1' })] as unknown as LooseMsg), 1);
    // 触发头切界（唤醒起点）。
    assert.equal(
      computeStreamDedupStartIndex([
        msg({ id: 'u1', role: 'user', content: 'q' }),
        msg({ id: 'a1', content: 'r1' }),
        msg({ id: 'n1', role: 'system', eventType: 'system', processKind: 'system:task_notification', content: 'x' }),
        msg({ id: 'a2', content: 'r2' }),
      ] as unknown as LooseMsg),
      3,
      '触发头处必须切界（前序已落库正文不被新唤醒流式去重遮盖）',
    );
    // user:steer 不切界（D-08 同口径）。
    assert.equal(
      computeStreamDedupStartIndex([
        msg({ id: 'u1', role: 'user', content: 'q' }),
        msg({ id: 'st', role: 'user', processKind: 'user:steer', content: ' steer' }),
        msg({ id: 'a1', content: 'r1' }),
      ] as unknown as LooseMsg),
      1,
      'user:steer 不是切界点（中途引导不裂同轮去重）',
    );
    // 空/无边界回退。
    assert.equal(computeStreamDedupStartIndex([]), 0);
    assert.equal(computeStreamDedupStartIndex([msg({ id: 'a1', content: 'r1' })] as unknown as LooseMsg), 1);
  });

  // computeTurnStartIndex 保留锚定最后一条真实 user（护子 Agent Tab —— M-A4-3 折叠边界误切）。
  await check('A4 护栏 computeTurnStartIndex 保留：真实 user 锚定不动（护子 Agent Tab 聚合口径零破坏）', () => {
    const msgs = [
      msg({ id: 'old', role: 'user', content: 'old' }),
      msg({ id: 'sa1', parentAgentId: 'agentA', eventType: 'tool_use', processKind: 'tool:Bash', toolUseId: 'tu1', content: '{}' }),
      msg({ id: 'n1', role: 'system', eventType: 'system', processKind: 'system:task_notification', content: 'x' }),
      msg({ id: 'new', role: 'user', content: 'new' }),
    ] as unknown as LooseMsg;
    // 最后一条真实 user 位于 idx3 → 锚定其下一位置=4（i+1 既有语义；触发头 n1 在其间不影响）。
    assert.equal(computeTurnStartIndex(msgs), 4);
  });

  // lastEditableUserMessageId 天然跳过触发头（A4-09 不渲染用户编辑钮）。
  await check('A4-09a lastEditableUserMessageId 不被触发头骗取：逆扫 role===user 才返回，触发头（role=system）天然跳过', () => {
    const list = src('src/renderer/components/chat/MessageList.vue');
    const fnStart = list.indexOf('const lastEditableUserMessageId');
    const fnEnd = list.indexOf('// C6（UI 补全）', fnStart);
    const fnSeg = list.slice(fnStart, fnEnd);
    assert.ok(fnSeg.includes("m.role === 'user'"), '编辑定位仍以 role===user 为唯一命中（触发头 role=system 天然跳过）');
    assert.ok(fnSeg.includes("m.processKind === 'user:steer' ? null : m.id"), 'user:steer 排除字面保留');
    assert.ok(fnSeg.includes("m.role === 'system'"), 'system 行 continue 跳过（触发头天然不命中编辑定位）');
  });

  console.log('\n=== §2 触发头渲染形态（A4-09）===');

  await check('A4-09 触发头渲染为紧凑系统条：B4 后触发头胶囊整条退场（MessageBubble 零 .bubble-task-notif/零 parse/零 format 消费），单根 .bubble-wrap 保持', () => {
    // B4 最小同步（2026-12-10 主对话流去噪，IR2-P2-05）：system:task_notification 由 group-messages
    // 作为不可见结构边界消费（不进 items），MessageBubble 不再渲染胶囊/唤醒标题行——原「紧凑系统条」
    // 形态自然消亡，改负断言（A4-09b 的 formatTaskNotificationHeadline 行为断言保留，文案单源仍在）。
    const bubble = src('src/renderer/components/chat/MessageBubble.vue');
    assert.ok(!bubble.includes('bubble-task-notif'), 'MessageBubble 残留 .bubble-task-notif 胶囊（B4 边界 2A 回归）');
    assert.ok(!bubble.includes('parseTaskNotificationMessage'), 'MessageBubble 仍消费 parseTaskNotificationMessage（胶囊渲染面未清零）');
    assert.ok(!bubble.includes('formatTaskNotificationHeadline'), 'MessageBubble 仍消费 formatTaskNotificationHeadline（胶囊渲染面未清零）');
    // 单根 .bubble-wrap 保持（A1 既有钉）。
    assert.ok(bubble.includes("'bubble-wrap'"), 'MessageBubble 保持单根 bubble-wrap');
  });

  await check('A4-09b 触发头文案真实区分三终态+耗时：formatTaskNotificationHeadline 行为验证（已完成/已停止/已失败 + 真实耗时）', () => {
    const base = { version: 1 as const, taskId: 't1', toolUseId: null, title: '上海今日天气与穿衣', durationMs: 4200 as number | null };
    assert.equal(
      formatTaskNotificationHeadline({ ...base, status: 'stopped' }),
      '后台子任务「上海今日天气与穿衣」已停止（耗时 4.2 s）',
    );
    assert.equal(
      formatTaskNotificationHeadline({ ...base, status: 'completed' }),
      '后台子任务「上海今日天气与穿衣」已完成（耗时 4.2 s）',
    );
    assert.equal(
      formatTaskNotificationHeadline({ ...base, status: 'failed' }),
      '后台子任务「上海今日天气与穿衣」已失败（耗时 4.2 s）',
    );
    const degraded = parseTaskNotificationMessage({ id: 'n9', content: 'not-json', isError: true });
    assert.equal(degraded.status, 'failed', '非 JSON 脏历史降级 isError→failed');
    assert.equal(formatTaskNotificationHeadline({ ...base, title: '', taskId: 't9', durationMs: null, status: 'completed' }), '后台子任务「t9」已完成', '无 title 回退 taskId、无耗时省略括号');
  });

  console.log('\n=== §3 输入框上方状态条（B3 后：BackgroundTaskBar 已删，TurnTimer 单行分类提示承载）===');

  await check('A4-01（B3 同步）BackgroundTaskBar 整文件已删且 ChatPage 零挂载；composer 四索引链（composer < ComposerEditBar < TurnTimer < AttachmentDraftList < ChatInput）完好', () => {
    const page = src('src/renderer/pages/ChatPage.vue');
    assert.ok(!exists('src/renderer/components/chat/BackgroundTaskBar.vue'), 'BackgroundTaskBar.vue 应已删除（B3 停止按钮收口）');
    assert.ok(!page.includes('BackgroundTaskBar'), 'ChatPage 仍 import/挂载 BackgroundTaskBar');
    const editIdx = page.indexOf('<ComposerEditBar');
    const timerIdx = page.indexOf('<TurnTimer');
    const attachIdx = page.indexOf('<AttachmentDraftList');
    const inputIdx = page.indexOf('<ChatInput');
    const composerIdx = page.indexOf('class="chat-composer"');
    assert.ok(composerIdx > -1 && editIdx > -1 && timerIdx > -1 && attachIdx > -1 && inputIdx > -1, '四索引链成员挂载点缺失');
    assert.ok(composerIdx < editIdx && editIdx < timerIdx && timerIdx < attachIdx && attachIdx < inputIdx,
      `四索引链漂移：composer(${composerIdx}) < edit(${editIdx}) < timer(${timerIdx}) < attach(${attachIdx}) < input(${inputIdx})`);
  });

  await check('A4-01b（B3 同步）runningTasks 过滤非终态卡：单一来源 selectRunningBackgroundTasks(activeBackgroundTasks) 现由 TurnTimer 消费（R1-M-04 语义保持）', () => {
    const tt = src('src/renderer/components/chat/TurnTimer.vue');
    assert.ok(/runningTasks\s*=\s*computed\(\(\)\s*=>\s*selectRunningBackgroundTasks\(sessionStore\.activeBackgroundTasks\),?\s*\)/.test(tt),
      'TurnTimer 的 runningTasks 须 = selectRunningBackgroundTasks(sessionStore.activeBackgroundTasks)（单一来源）');
  });

  await check('A4-02（B3 同步）单任务停止钮长按 1 秒：唯一归属 TaskQueuePanel 内用 TaskStopHoldButton（useHoldAction 默认 1000ms 单源，零短阈值覆写）', () => {
    const panel = src('src/renderer/components/task/TaskQueuePanel.vue');
    assert.ok(panel.includes('TaskStopHoldButton'), 'TaskQueuePanel 缺 TaskStopHoldButton（唯一归属点）');
    const btn = src('src/renderer/components/task/TaskStopHoldButton.vue');
    assert.ok(btn.includes('useHoldAction'), 'TaskStopHoldButton 未复用 useHoldAction');
    assert.ok(!/durationMs\s*:\s*(?!1000)\d+/.test(btn), 'TaskStopHoldButton 不得覆写长按阈值（阈值单源 use-hold-action 默认 1000ms）');
    // M-A4-1 反钉：唯一归属点不得出现 0ms 单击即停形态。
    assert.ok(!/HOLD_DURATION_MS\s*=\s*0\b|durationMs:\s*0\b/.test(panel), 'TaskQueuePanel 禁现 0ms 阈值覆写');
  });

  await check('A4-03（B3 同步）resolveBackgroundTaskFocusTarget 纯函数语义保留（行为断言在 R1-M-03）；BackgroundTaskBar 消费点随组件删除', () => {
    const store = src('src/renderer/stores/session-store.ts');
    const sg = src('src/renderer/utils/subagent-groups.ts');
    assert.ok(sg.includes('export function resolveBackgroundTaskFocusTarget'), 'resolveBackgroundTaskFocusTarget 纯函数被误删（B5 定位判定依赖）');
    assert.ok(store.includes('focusBackgroundTask(taskId: string)'), 'session-store 缺 focusBackgroundTask action');
    assert.ok(store.includes('focusSubAgent(parentAgentId: string)'), 'focusSubAgent 既有 action 缺失');
    assert.ok(!exists('src/renderer/components/chat/BackgroundTaskBar.vue'), 'BackgroundTaskBar 应已删除（其 focus 消费点随组件退场）');
  });

  await check('A4-14（B3 同步）折叠阈值裁决 R2 随 BackgroundTaskBar 退场：输入框上方不再有可折叠多任务列表（B3 极简单行替代）', () => {
    const tt = src('src/renderer/components/chat/TurnTimer.vue');
    assert.ok(!exists('src/renderer/components/chat/BackgroundTaskBar.vue'), 'BackgroundTaskBar 应已删除（折叠列表随之退场）');
    // 新形态：单行纯状态提示（无折叠/展开控制）。
    assert.ok(!/manualExpanded|isExpanded|toggleExpanded/.test(tt), 'TurnTimer 不应出现折叠列表控制（B3 极简单行语义）');
    assert.ok(tt.includes('data-testid="turn-timer-bg-hint"'), '缺单行后台提示条标记');
  });

  await check('A4-17（B3 同步）「全部停止」随 BackgroundTaskBar 退场：src/ 下 handleStopAll / bg-task-stop-all 零残留、绝不调 abortChat', () => {
    assert.ok(!exists('src/renderer/components/chat/BackgroundTaskBar.vue'), 'BackgroundTaskBar 应已删除（全部停止钮随组件退场）');
    const offenders: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, entry.name);
        if (entry.isDirectory()) { walk(abs); continue; }
        if (!/\.(ts|vue)$/.test(entry.name)) continue;
        const text = readFileSync(abs, 'utf8');
        if (/bg-task-stop-all|handleStopAll/.test(text)) offenders.push(path.relative(ROOT, abs));
      }
    };
    walk(path.join(ROOT, 'src'));
    assert.deepEqual(offenders, [], `src/ 仍残留全部停止实现：${offenders.join(', ')}`);
  });

  await check('A4-17b（B3 同步）桥接只读隐藏停止操作：唯一归属点 TaskQueuePanel 停止面挂 bridgeLocked 门', () => {
    const panel = src('src/renderer/components/task/TaskQueuePanel.vue');
    assert.ok(/const bridgeLocked = computed\(\(\) => sessionStore\.activeSession\?\.bridgePlatform != null\)/.test(panel), 'TaskQueuePanel 缺 bridgeLocked 门定义');
    // R3-P3-09（round-003）：修正左分支笔误正则 /:v-if=/（模板属性无前导冒号，旧左分支永假、
    // 靠 || 右分支通过的假绿形态废除）——单一正确正则直钉模板真实 v-if 形态。
    assert.ok(/v-if="!bridgeLocked && runningTaskIdForSubAgent\(g\)"/.test(panel), '子 Agent 停止钮缺 !bridgeLocked 门');
    assert.ok(/v-if="!bridgeLocked && !t\.status && Boolean\(t\.taskId\.trim\(\)\)"/.test(panel), '后台任务停止钮缺 !bridgeLocked 门');
  });

  await check('A4-04 主按钮单槽语义不变：ChatPage 仍单槽位（slotAction===abort 派生）+ AbortHoldButton 仅 footer-right 一处挂载', () => {
    const page = src('src/renderer/pages/ChatPage.vue');
    assert.ok(page.includes("slotAction === 'abort'"), '主槽位真相源漂移');
    const count = (page.match(/<AbortHoldButton/g) ?? []).length;
    assert.equal(count, 1, `AbortHoldButton 挂载须恰 1 处（实际 ${count}，单槽位红线）`);
  });

  console.log('\n=== §4 诚实提示（A4-13/15，裁决 R1）===');

  await check('A4-13 裁决 R1 getAbortTitleText：n>0 返回「长按 1 秒中断（中止主回合将同时中止运行中的 N 个后台子任务）」、n=0 原样「长按 1 秒中断」', () => {
    assert.equal(getAbortTitleText(0), '长按 1 秒中断');
    assert.equal(getAbortTitleText(), '长按 1 秒中断', '缺省参=n=0 兼容');
    assert.equal(getAbortTitleText(2), '长按 1 秒中断（中止主回合将同时中止运行中的 2 个后台子任务）');
    assert.equal(getAbortTitleText(1), '长按 1 秒中断（中止主回合将同时中止运行中的 1 个后台子任务）');
  });

  await check('A4-13b 裁决 R1 getAbortHintText：!holding && n>0 返回「中止主回合将同时中止运行中的 N 个后台子任务」；n=0 两参调用逐字不变', () => {
    assert.equal(getAbortHintText(false, 0), '长按 1 秒充能中断', 'n=0 静息文案零回归');
    assert.equal(getAbortHintText(true, 37.4), '充能中断中… 37%', '按住文案零回归');
    assert.equal(getAbortHintText(true, 120), '充能中断中… 100%', '钳制零回归');
    assert.equal(getAbortHintText(true, -5), '充能中断中… 0%', '负进度零回归');
    assert.equal(getAbortHintText(false, 0, 2), '中止主回合将同时中止运行中的 2 个后台子任务', 'n>0 静息须显示连带中止提示');
    assert.equal(getAbortHintText(false, 0, 0), '长按 1 秒充能中断', 'n=0 静息仍为操作提示');
    assert.equal(getAbortHintText(true, 60, 2), '充能中断中… 60%', '按住中充能百分比优先（连带提示不覆盖按住态）');
  });

  await check('A4-13c AbortHoldButton 动态绑定：可选 prop backgroundTaskCount 默认 0 + :title/:aria-label 动态 + ChatPage 透传 store.activeBackgroundTaskCount + use-hold-action 零改动', () => {
    const ab = src('src/renderer/components/chat/AbortHoldButton.vue');
    const page = src('src/renderer/pages/ChatPage.vue');
    const hold = src('src/renderer/composables/use-hold-action.ts');
    assert.ok(/backgroundTaskCount\?: number/.test(ab), 'AbortHoldButton 缺可选 prop backgroundTaskCount');
    assert.ok(/:title="getAbortTitleText/.test(ab) || /:title="abortTitle/.test(ab), '按钮 title 须动态绑定（静态 title="长按 1 秒中断" 回归）');
    assert.ok(/:aria-label=/.test(ab), 'aria-label 须动态绑定');
    assert.ok(/:background-task-count="store\.activeBackgroundTaskCount"/.test(page), 'ChatPage 缺 :background-task-count 透传');
    // use-hold-action 零改动护栏（钉阈值单源存在性）。
    assert.ok(hold.includes('durationMs'), 'use-hold-action 阈值形态被触碰');
  });

  await check('A4-15 编辑条诚实警告：!edit.invalid && activeBackgroundTaskCount > 0 时显示「重新发送将一并中止当前运行中的 N 个后台子任务」（实时响应式）', () => {
    const bar = src('src/renderer/components/chat/ComposerEditBar.vue');
    assert.ok(bar.includes('重新发送将一并中止当前运行中的'), '编辑条缺连带中止警告文案');
    assert.ok(/activeBackgroundTaskCount/.test(bar), '警告须绑定实时 activeBackgroundTaskCount（静态缓存回归）');
    assert.ok(/--color-warn/.test(bar), '警告样式须用权威 --color-warn token');
  });

  console.log('\n=== §5 主对话工具行与过程组真实终态（A4-05/06）===');

  await check('A4-05 10ms 异步回执防假绿勾：isAsyncAgentLaunchResult 判定单源（shared）+ ToolCallBlock 运行中显「后台运行中」+ 实时耗时（B3 后主对话行零停止钮）', () => {
    const tcb = src('src/renderer/components/chat/ToolCallBlock.vue');
    const pg = src('src/renderer/components/chat/ProcessGroup.vue');
    // 判定单源 shared/task-notification；消费面 ToolCallBlock（终态/运行中渲染）与 ProcessGroup
    // （backgroundRunning 融合回执兜底）至少其一命中——防假绿勾链路存在即不红。
    assert.ok(tcb.includes('isAsyncAgentLaunchResult') || pg.includes('isAsyncAgentLaunchResult'), '防假绿勾判定（isAsyncAgentLaunchResult）在 ToolCallBlock/ProcessGroup 均未接入');
    assert.ok(tcb.includes('后台运行中'), '运行中文案缺「后台运行中」');
    // B3 最小同步（2026-12-10）：单任务停止钮已全界面收口到右侧栏（TaskQueuePanel 唯一归属），
    // 主对话工具行零停止钮；此处改为负断言（B3-04 正向行为断言在 tdd-bg-subagent-ux-frontend-verify）。
    assert.ok(!tcb.includes('TaskStopHoldButton'), '主对话工具行残留 TaskStopHoldButton（B3 停止按钮收口回归）');
    assert.ok(!tcb.includes('stopRunningTask'), '主对话工具行残留 stopRunningTask 单停调用（B3 收口回归）');
    // 严守 regression-tests.ts:2953：.tool-row__controls 内恰 2 个 <button>。
    const controlsStart = tcb.indexOf('<div class="tool-row__controls">');
    assert.ok(controlsStart > -1, 'controls 容器缺失');
    const controlsEnd = tcb.indexOf('</div>', controlsStart);
    const controls = tcb.slice(controlsStart, controlsEnd);
    const btnCount = (controls.match(/<button\b/g) ?? []).length;
    assert.equal(btnCount, 2, `.tool-row__controls 内 button 数漂移（${btnCount}≠2，regression-tests.ts:2953 契约）`);
  });

  await check('A4-05b 过程组防静默折叠：ProcessGroup 接收 taskOutcomes + 计算 hasRunningBackgroundTool，含活跃后台任务的过程组不被静默折叠', () => {
    const pg = src('src/renderer/components/chat/ProcessGroup.vue');
    assert.ok(/taskOutcomes\??:/.test(pg), 'ProcessGroup 缺 taskOutcomes prop');
    assert.ok(pg.includes('hasRunningBackgroundTool'), 'ProcessGroup 缺 hasRunningBackgroundTool 计算');
    const openIdx = pg.indexOf('const open = computed(');
    const openSeg = pg.slice(openIdx, pg.indexOf('});', openIdx));
    assert.ok(openSeg.includes('hasRunningBackgroundTool'), 'open 计算未纳入 hasRunningBackgroundTool（后台运行中组静默收起回归）');
    assert.ok(/:task-outcomes="taskOutcomesByToolUseId"/.test(src('src/renderer/components/chat/MessageList.vue')), 'MessageList 未透传 taskOutcomesByToolUseId 给 ProcessGroup');
  });

  await check('A4-06 终态三分支真实呈现：ToolCallBlock 状态链新增 stopped/failed 终态分支（位于 backgroundRunning 之后、result 默认绿勾之前）+ 后台运行中含实时耗时', () => {
    const tcb = src('src/renderer/components/chat/ToolCallBlock.vue');
    const statusStart = tcb.indexOf('<span class="tool-row__status">');
    const statusSeg = tcb.slice(statusStart, tcb.indexOf('</button>', statusStart));
    const chain = [
      'v-if="running && elapsedSeconds != null" class="tool-row__elapsed"',
      'v-else-if="running" class="tool-row__dots"',
      'v-else-if="use && !result" class="tool-row__interrupt"',
      'v-else-if="backgroundRunning" class="tool-row__bg"',
      'v-else-if="result && result.isError" class="tool-row__fail"',
      'v-else-if="result" class="tool-row__done"',
    ].map((piece) => statusSeg.indexOf(piece));
    assert.ok(chain.every((i) => i > 0), '状态链既有 6 分支字面缺失');
    assert.ok(chain.every((v, i) => i === 0 || v > (chain[i - 1] ?? 0)), '既有 6 分支相对顺序漂移');
    // 新增终态分支：位于 backgroundRunning 之后、result&&result.isError 之前。
    const bgIdx = chain[3];
    const failIdx = chain[4];
    const stoppedIdx = statusSeg.indexOf("backgroundOutcome?.status === 'stopped'");
    const failedIdx = statusSeg.indexOf("backgroundOutcome?.status === 'failed'");
    assert.ok(stoppedIdx > bgIdx && stoppedIdx < failIdx, 'stopped 终态分支须在 backgroundRunning 之后、fail 之前');
    assert.ok(failedIdx > bgIdx && failedIdx < failIdx, 'failed 终态分支须在 backgroundRunning 之后、fail 之前');
    assert.ok(stoppedIdx < failedIdx, 'stopped 与 failed 分支顺序约束');
    assert.ok(statusSeg.includes('已停止'), '缺「已停止」终态文案');
    assert.ok(statusSeg.includes('已失败'), '缺「已失败」终态文案');
    // 运行中含实时耗时。
    assert.ok(/class="tool-row__bg"[\s\S]{0,200}后台运行中/.test(statusSeg) || /后台运行中[\s\S]{0,200}class="tool-row__bg"/.test(statusSeg), '后台运行中标识须落在 tool-row__bg 分支');
    assert.ok(/bgElapsedSeconds/.test(tcb), '后台运行中缺实时耗时绑定');
  });

  await check('A4-06b 导出长图终态同源：exportMode 下停止钮不渲染（bg-bar 渲染门含 exportMode 排除）', () => {
    const tcb = src('src/renderer/components/chat/ToolCallBlock.vue');
    const barIdx = tcb.indexOf('class="tool-row__bg-bar"');
    const before = tcb.slice(Math.max(0, barIdx - 200), barIdx);
    assert.ok(/exportMode/.test(before), 'bg-bar 渲染门须含 exportMode 排除');
  });

  console.log('\n=== §6 右侧子 Agent 面板权威终态（A4-07/08）===');

  await check('A4-07 aggregateSubAgentGroups 权威终态：后台启动型子 Agent（live 无 status 或持久化通知命中）→ running=true；有终态 → terminalStatus + frozenSeconds（真实耗时）', () => {
    const baseOpts = {
      turnStartIndex: 0,
      sending: false,
      hideText: false,
      hideThinking: false,
      toolProgress: {} as Record<string, number>,
      titleByToolUseId: new Map([['agentA', '上海天气']]),
    };
    // ① live 运行中（toolUseId=agentA 的非终态卡）→ running=true、completed=false。
    const live = aggregateSubAgentGroups(
      [msg({ id: 'sa1', parentAgentId: 'agentA', eventType: 'tool_use', processKind: 'tool:Bash', toolUseId: 'tu1', content: '{}' })],
      { ...baseOpts, liveBackgroundTasks: [{ taskId: 'tk1', toolUseId: 'agentA', startedAt: Date.now() - 5000 }] },
    );
    assert.equal(live.length, 1);
    assert.equal(live[0].running, true, '后台启动型子 Agent 须判 running=true（10ms 回执不得误判完成）');
    assert.equal(live[0].completed, false);
    assert.equal(live[0].terminalStatus, null);
    // ② 持久化终态通知 → terminalStatus='stopped' + frozenSeconds=真实耗时 4.2s。
    const notif = aggregateSubAgentGroups(
      [
        msg({ id: 'sa1', parentAgentId: 'agentA', eventType: 'tool_use', processKind: 'tool:Bash', toolUseId: 'tu1', content: '{}' }),
        msg({ id: 'n1', role: 'system', eventType: 'system', processKind: 'system:task_notification', content: JSON.stringify({ version: 1, taskId: 'tk1', toolUseId: 'agentA', status: 'stopped', title: '上海天气', durationMs: 4200 }) }),
      ],
      { ...baseOpts },
    );
    assert.equal(notif[0].running, false);
    assert.equal(notif[0].terminalStatus, 'stopped', '冷加载（无 live）须从持久化通知取终态');
    assert.equal(notif[0].frozenSeconds, 4.2, 'frozenSeconds 须取通知真实耗时（非 10ms 启动耗时）');
    // ③ live 已终态（status=failed 无通知）同样取终态。
    const liveDone = aggregateSubAgentGroups(
      [msg({ id: 'sa1', parentAgentId: 'agentA', eventType: 'tool_use', processKind: 'tool:Bash', toolUseId: 'tu1', content: '{}' })],
      { ...baseOpts, liveBackgroundTasks: [{ taskId: 'tk1', toolUseId: 'agentA', status: 'failed', startedAt: Date.now() - 9000 }] },
    );
    assert.equal(liveDone[0].terminalStatus, 'failed');
    assert.equal(liveDone[0].running, false);
  });

  await check('A4-07b 非 isAsyncLaunch 普通同步子 Agent 既有逻辑零回归：无后台关联的组 completed/running/frozenSeconds 既有语义保全', () => {
    const groups = aggregateSubAgentGroups(
      [
        msg({ id: 'sa1', parentAgentId: 'agentA', eventType: 'tool_use', processKind: 'tool:Bash', toolUseId: 'tu1', content: '{}' }),
        msg({ id: 'pr1', eventType: 'tool_result', processKind: 'tool:Agent', toolUseId: 'agentA', content: 'done', createdAt: new Date('2026-06-29T00:00:03.000Z').toISOString() }),
      ],
      { turnStartIndex: 0, sending: true, hideText: false, hideThinking: false, toolProgress: {}, titleByToolUseId: new Map() },
    );
    assert.equal(groups[0].completed, true, '父 tool_result 到达仍判 completed（同步子 Agent 既有语义）');
    assert.equal(groups[0].running, false);
    assert.equal(groups[0].frozenSeconds, 3);
  });

  await check('A4-07c SubAgentGroup 类型增 terminalStatus 字段且 TaskQueuePanel 消费：subAgentDisplayStatusText/subAgentTaskStatusClass 优先 g.terminalStatus + focusedBackgroundTaskId 滚动定位', () => {
    const sg = src('src/renderer/utils/subagent-groups.ts');
    assert.ok(sg.includes('terminalStatus'), 'SubAgentGroup 缺 terminalStatus 字段');
    const panel = src('src/renderer/components/task/TaskQueuePanel.vue');
    assert.ok(/terminalStatus/.test(panel), 'TaskQueuePanel 未消费 g.terminalStatus（冷加载真实终态回归）');
    assert.ok(/liveBackgroundTasks/.test(panel), 'TaskQueuePanel 未透传 liveBackgroundTasks');
    assert.ok(/focusedBackgroundTaskId/.test(panel), 'TaskQueuePanel 缺 focusedBackgroundTaskId 滚动定位');
    assert.ok(/bg-task-\$\{t\.taskId\}/.test(panel), '后台任务卡缺 :id="bg-task-${t.taskId}" 定位锚');
    // 既有契约钉字面保全（tdd-subagent-verify.ts:305-309 / f1-f5 F4）。
    assert.ok(panel.includes("g.completed ? '已完成' : '未完成'"), 'subAgentStatusText 三分支字面被动');
    assert.ok(
      panel.includes('v-if="isSubAgentVisiblyRunning(g)" class="subagent-running-dots"'),
      '三点动画 v-if 字面被动（B5 最小同步：IR2-P3-07 改 isSubAgentVisiblyRunning 单源口径）',
    );
    assert.ok(panel.includes('@click="toggleSubAgentGroup(g.parentAgentId, g.running)"'), 'toggle 接线字面被动');
  });

  await check('A4-08 被停止子 Agent 保留全部子过程：聚合按 parentAgentId 收全量消息（停止仅置状态不清消息）——组内消息数不因 terminalStatus 减损', () => {
    const all = [
      msg({ id: 'sa-th', parentAgentId: 'agentA', eventType: 'thinking', processKind: 'thinking', content: '部分思考' }),
      msg({ id: 'sa-tu', parentAgentId: 'agentA', eventType: 'tool_use', processKind: 'tool:Bash', toolUseId: 'tu1', content: '{}' }),
      msg({ id: 'sa-tr', parentAgentId: 'agentA', eventType: 'tool_result', processKind: 'tool:Bash', toolUseId: 'tu1', content: 'ok' }),
      msg({ id: 'sa-body', parentAgentId: 'agentA', content: '部分正文' }),
    ];
    const groups = aggregateSubAgentGroups(all, {
      turnStartIndex: 0, sending: false, hideText: false, hideThinking: false,
      toolProgress: {}, titleByToolUseId: new Map(),
      liveBackgroundTasks: [{ taskId: 'tk1', toolUseId: 'agentA', status: 'stopped', startedAt: Date.now() - 9000 }],
    });
    assert.equal(groups.length, 1);
    const g = groups[0];
    assert.equal(g.terminalStatus, 'stopped');
    const totalMsgs = g.items.reduce((sum, it) => sum + (it.type === 'fold' ? (it.messages?.length ?? 0) : 1), 0);
    assert.equal(totalMsgs, 4, `停止后子过程须完整保留（实际 ${totalMsgs}/4）`);
  });

  console.log('\n=== §7 session-store / use-chat 接线（A4-18/19 + R3 + 护栏）===');

  await check('A4-18 撤回广播清残留：use-chat session_rewound 分支调 clearProjectionMirrors + clearAllBackgroundTasks', () => {
    const uc = src('src/renderer/composables/use-chat.ts');
    const rewIdx = uc.indexOf("payload.event.type === 'session_rewound'");
    assert.ok(rewIdx > -1, 'session_rewound 分支缺失');
    const rewSeg = uc.slice(rewIdx, uc.indexOf('return;', rewIdx));
    assert.ok(rewSeg.includes('store.clearProjectionMirrors(sid)'), '撤回分支缺 clearProjectionMirrors');
    assert.ok(rewSeg.includes('store.clearAllBackgroundTasks(sid)'), '撤回分支缺 clearAllBackgroundTasks');
    const store = src('src/renderer/stores/session-store.ts');
    assert.ok(store.includes('clearAllBackgroundTasks(sessionId: string)'), 'session-store 缺 clearAllBackgroundTasks action');
  });

  await check('A4-19 多会话隔离：clearAllBackgroundTasks 按 sessionId 定点清桶（不清他会话）；focusedBackgroundTaskId 状态 + focusBackgroundTask 自动展开右栏', () => {
    const store = src('src/renderer/stores/session-store.ts');
    const fnStart = store.indexOf('clearAllBackgroundTasks(sessionId: string)');
    const fnSeg = store.slice(fnStart, store.indexOf('},', fnStart));
    assert.ok(fnSeg.includes('sessionId'), 'clearAllBackgroundTasks 须按 sessionId 定点');
    assert.ok(store.includes('focusedBackgroundTaskId'), '缺 focusedBackgroundTaskId 状态');
    const focusStart = store.indexOf('focusBackgroundTask(taskId: string)');
    assert.ok(focusStart > -1, '缺 focusBackgroundTask action');
    const focusSeg = store.slice(focusStart, store.indexOf('},', focusStart));
    assert.ok(focusSeg.includes('toggleOverviewCollapsed') || focusSeg.includes('overviewCollapsed'), 'focusBackgroundTask 须自动展开右栏（overviewCollapsed 门）');
    // focusSubAgent 同样自动展开（A4-03 定位前置）。
    const focusAgentSeg = store.slice(store.indexOf('focusSubAgent(parentAgentId: string)'), store.indexOf('clearFocusedSubAgent'));
    assert.ok(focusAgentSeg.includes('overviewCollapsed'), 'focusSubAgent 须自动展开右栏');
  });

  await check('A4-19b applyRunningOverview 合并驻留态：纯后台条目（startedAt<=0 || generation<0）不误 markRunning，消费 backgroundResiding/背景字段水合任务条', () => {
    const store = src('src/renderer/stores/session-store.ts');
    const seg = store.slice(store.indexOf('applyRunningOverview(list: TurnRunningOverviewEntry[], seqSnapshot?: Record<string, number>)'), store.indexOf('noteTurnEndedServer(sessionId: string, endedAt: number)'));
    // 严守 tdd-web-reopen-runtime-verify.ts:68-84 四行字面与顺序。
    assert.ok(seg.includes('if (this.runningSessions.includes(entry.sessionId)) continue;'), '护栏① running-includes continue 字面缺失');
    assert.ok(seg.includes('this.lastTurnEndedServerAt[entry.sessionId]'), '护栏② lastTurnEndedServerAt 字面缺失');
    assert.ok(seg.includes('endedAt != null && endedAt >= entry.startedAt'), '护栏③ endedAt 对账字面缺失');
    assert.ok(seg.includes('this.markRunning(entry.sessionId, entry.startedAt, entry.serverNow);'), '护栏④ markRunning 字面缺失');
    const guardIdx = seg.indexOf('endedAt != null && endedAt >= entry.startedAt');
    const markIdx = seg.indexOf('this.markRunning(entry.sessionId, entry.startedAt, entry.serverNow);');
    assert.ok(guardIdx < markIdx, '护栏顺序漂移：对账 skip 须先于 markRunning');
    // A4 增量：驻留门 + 纯后台条目不误 markRunning。
    assert.ok(/backgroundResiding/.test(seg), 'applyRunningOverview 缺驻留合并（backgroundResiding 消费）');
    assert.ok(/generation < 0|startedAt <= 0/.test(seg), '纯后台条目缺 startedAt<=0 / generation<0 门（不误 markRunning）');
    assert.ok(seg.indexOf('backgroundResiding') < markIdx, '驻留门须在 markRunning 之前生效');
  });

  await check('A4-R3 裁决 R3：use-chat 两处非成功 result 分支传 footnoteOutcome: isAbortedCliResult(event) ? interrupted : error（脚本中断言）', () => {
    const uc = src('src/renderer/composables/use-chat.ts');
    const hits = (uc.match(/footnoteOutcome: isAbortedCliResult\(event\) \? 'interrupted' : 'error'/g) ?? []).length;
    assert.equal(hits, 2, `isAbortedCliResult 三元 outcome 须恰 2 处（实际 ${hits}）`);
  });

  await check('A4-G2 严守 use-chat store.markCompleted( 恰 4 处（tdd-session-status-notification-verify.ts:816-822 护栏）', () => {
    const uc = src('src/renderer/composables/use-chat.ts');
    const n = uc.split('store.markCompleted(').length - 1;
    assert.equal(n, 4, `store.markCompleted( 出现 ${n} 次≠4（护栏红线）`);
  });

  await check('A4-G2b 门控后台活跃：4 处 markCompleted 前置 bgActive 判定（backgroundResiding === true || store.hasBackgroundRunningFor）', () => {
    const uc = src('src/renderer/composables/use-chat.ts');
    const gateCount = (uc.match(/const bgActive = /g) ?? []).length;
    assert.equal(gateCount, 4, `bgActive 门控须恰 4 处（每处 markCompleted 前各一；实际 ${gateCount}）`);
    assert.ok(uc.includes('backgroundResiding === true'), '门控缺 backgroundResiding 判定');
    assert.ok(uc.includes('store.hasBackgroundRunningFor('), '门控缺 hasBackgroundRunningFor');
    // 后台活跃收口：markStopped skipTurnFootnote 形态（sid 与 store.activeSession.id 两处形态合计恰 4）。
    const n1 = (uc.match(/markStopped\(sid, \{ skipTurnFootnote: true \}\)/g) ?? []).length;
    const n2 = (uc.match(/markStopped\(store\.activeSession\.id, \{ skipTurnFootnote: true \}\)/g) ?? []).length;
    assert.equal(n1 + n2, 4, `后台活跃收口须恰 4 处 skipTurnFootnote（实际 ${n1}+${n2}）`);
  });

  await check('A4-G2c markStopped 增可选 skipTurnFootnote：为真时不写临时脚注（后台驻留转场由 turn_ended 记账）', () => {
    const store = src('src/renderer/stores/session-store.ts');
    assert.ok(/markStopped\(sessionId: string, options: \{ preserveApiRetry\?: boolean; footnoteOutcome\?: 'error' \| 'interrupted'; skipTurnFootnote\?: boolean \}/.test(store), 'markStopped 签名缺 skipTurnFootnote?: boolean');
    const sigIdx = store.indexOf('markStopped(sessionId: string, options: { preserveApiRetry?: boolean; footnoteOutcome?:');
    const fnSeg = store.slice(sigIdx, store.indexOf('\n    // 问题 1：向非当前会话', sigIdx));
    assert.ok(fnSeg.includes('skipTurnFootnote'), 'markStopped 体未消费 skipTurnFootnote');
    // 消费形态：脚注记账块须被 skipTurnFootnote 门控。
    assert.ok(/if \(wasRunning && !options\.skipTurnFootnote\)/.test(fnSeg) || /!options\.skipTurnFootnote/.test(fnSeg), '脚注记账缺 skipTurnFootnote 门');
  });

  await check('A4-G3 回溯边界止于触发头：turnHasAssistantText / finalizeTurnTranslations / attachResultMetadata 三处均以 system:task_notification 为停止点', () => {
    const uc = src('src/renderer/composables/use-chat.ts');
    for (const fn of ['function turnHasAssistantText()', 'function finalizeTurnTranslations()', 'function attachResultMetadata(']) {
      const start = uc.indexOf(fn);
      assert.ok(start > -1, `${fn} 定位失败`);
      const seg = uc.slice(start, start + 2600);
      assert.ok(seg.includes("processKind === 'system:task_notification'"), `${fn} 回溯边界未止于 system:task_notification`);
    }
  });

  console.log('\n=== §8 TurnTimer 防双行重复 + 网页桥接完备性（A4-20/21 归属分工）===');

  await check('A4-TurnTimer（B3 同步）防双行：showBackgroundIndicator 字面保留 && 单行 .turn-timer--bg 仅在 !sending && 有后台工作时展示（BackgroundTaskBar 已删，不再有让位门）；lastMeta 分支叠加 !showBackgroundIndicator', () => {
    const tt = src('src/renderer/components/chat/TurnTimer.vue');
    // 严守 tdd-midrun-steer-bg-keepalive-verify.ts:484-491 字面。
    assert.ok(/const showBackgroundIndicator = computed\(\(\) => !sending\.value && activeBackgroundTaskCount\.value > 0\);/.test(tt), '护栏：showBackgroundIndicator 字面被动');
    assert.ok(tt.includes('turn-timer--bg'), '单行 .turn-timer--bg 保留');
    // B3 最小同步（2026-12-10）：BackgroundTaskBar 整文件删除后「runningTasks.length === 0 让位门」
    // 失去对象（showBackgroundFallback 已移除），单行提示改由「有分类文案才渲染」承载。
    assert.ok(!/showBackgroundFallback/.test(tt), 'TurnTimer 残留 showBackgroundFallback 让位门（B3 收口回归）');
    assert.ok(/v-else-if="showBackgroundIndicator && backgroundHintText"/.test(tt), '单行后台提示须以 showBackgroundIndicator && backgroundHintText 门控');
    assert.ok(tt.includes('data-testid="turn-timer-bg-hint"'), '缺 data-testid="turn-timer-bg-hint"');
    const doneIdx = tt.indexOf('v-else-if="lastMeta');
    assert.ok(doneIdx > -1 && /lastMeta && !showBackgroundIndicator/.test(tt), 'lastMeta 分支须叠加 && !showBackgroundIndicator');
  });

  await check('A4-20（B3 同步）网页桥接完备性（分工钉）：双端共源——TurnTimer 单行提示/触发头/终态组件零 secure-only API；停止走统一 stopRunningTask（零新增 IPC 面）', () => {
    const tt = src('src/renderer/components/chat/TurnTimer.vue');
    // 禁 secure-only API（A4-20 明确负断言：非安全 HTTP 上下文可用）。
    assert.ok(!tt.includes('crypto.randomUUID'), 'TurnTimer 禁用 crypto.randomUUID（secure-only，局域网 HTTP 报错）');
    assert.ok(!tt.includes('navigator.clipboard'), 'TurnTimer 禁用 navigator.clipboard 直写（非安全上下文不可用）');
    // 停止走统一后端接口 stopRunningTask（唯一归属 TaskQueuePanel 消费既有通道，零新增 IPC）。
    assert.ok(src('src/renderer/components/task/TaskQueuePanel.vue').includes('stopRunningTask'), '唯一归属点未走统一 stopRunningTask（既有通道）');
    // B4 最小同步（2026-12-10）：触发头胶囊已整条退场（MessageBubble 不再渲染 system:task_notification），
    // 双端同源的终态呈现改由共享 ProcessGroup/ToolCallBlock（taskOutcomes）承载——负断言 +
    // 共享渲染面正向断言（网页端复用同一组件树）。
    const bubble = src('src/renderer/components/chat/MessageBubble.vue');
    assert.ok(!bubble.includes('bubble-task-notif'), 'MessageBubble 残留触发头胶囊（B4 后应为不可见边界）');
    const processGroup = src('src/renderer/components/chat/ProcessGroup.vue');
    assert.ok(processGroup.includes('taskOutcomes'), '共享 ProcessGroup 缺 taskOutcomes（网页端终态呈现源断链）');
    assert.ok(src('src/renderer/components/chat/ToolCallBlock.vue').includes('backgroundOutcome'), '共享 ToolCallBlock 缺 backgroundOutcome（网页端终态呈现源断链）');
    // 单行提示纯静态（无跳动时钟依赖——不引入 Electron 专有 API）。
    assert.ok(!/setInterval|requestAnimationFrame/.test(tt.slice(tt.indexOf('data-testid="turn-timer-bg-hint"') - 800)), '单行后台提示不应自带计时/动画源');
  });

  await check('A4-21 刷新冷加载还原面：getRuntimeSnapshot 既有水合链保留 + 触发头/终态冷加载源（buildBackgroundTaskOutcomeMap）在位', () => {
    const store = src('src/renderer/stores/session-store.ts');
    assert.ok(store.includes('applyRuntimeSnapshot'), 'applyRuntimeSnapshot 缺失（刷新还原面断链）');
    assert.ok(store.includes('getRuntimeSnapshot(session.id)'), 'switchSession 快照拉取缺失');
    const list = src('src/renderer/components/chat/MessageList.vue');
    assert.ok(list.includes('buildBackgroundTaskOutcomeMap'), 'MessageList 缺 buildBackgroundTaskOutcomeMap（冷加载/导出终态源）');
    assert.ok(list.includes('activeBackgroundTasks'), 'MessageList 缺 liveBackgroundTasks 融合（实时面）');
  });
  console.log('\n=== §9 既有契约钉同步面（本点 5 脚本）===');

  await check('A4-P8G1 tdd-task-subagent-hold-stop-verify P8-G1 已缩窄：锁 use-hold-action 零 diff 面 + AbortHoldButton 长按语义（同步卷内断言抽验）', () => {
    const v = src('scripts/tdd-task-subagent-hold-stop-verify.ts');
    const g1Idx = v.indexOf('P8-G1');
    assert.ok(g1Idx > -1, 'P8-G1 检查缺失');
    const g1Seg = v.slice(g1Idx, v.indexOf('await check', g1Idx + 20));
    assert.ok(g1Seg.includes('use-hold-action'), 'P8-G1 未缩窄为 use-hold-action 锁');
  });

  await check('A4-C1 tdd-hold-abort-verify C1 已同步：getAbortTitleText(0) === 长按 1 秒中断 + getAbortTitleText(2) 含连带中止提示 + :title 动态绑定', () => {
    const v = src('scripts/tdd-hold-abort-verify.ts');
    assert.ok(v.includes('getAbortTitleText(0)'), 'C1 缺 getAbortTitleText(0) 断言');
    assert.ok(v.includes('getAbortTitleText(2)'), 'C1 缺 getAbortTitleText(2) 断言');
  });

  await check('A4-U2 tdd-ui-polish-u2 卷已同步：:background-task-count 透传断言 + getAbortTitleText 断言', () => {
    const v = src('scripts/tdd-ui-polish-u2-single-send-slot-verify.ts');
    assert.ok(v.includes('background-task-count'), 'U2 卷缺 background-task-count 断言');
    assert.ok(v.includes('getAbortTitleText'), 'U2 卷缺 getAbortTitleText 断言');
  });

  await check('A4-P3T4 tdd-ui-v2-p3 卷已同步：3 参 getAbortHintText 行为断言（n=0 回退不变 + n=2 连带提示）', () => {
    const v = src('scripts/tdd-ui-v2-p3-input-footer-verify.ts');
    const p3Idx = v.indexOf('P3-T4');
    assert.ok(p3Idx > -1, 'P3-T4 检查缺失');
    // 断言窗扩到 P3-T13（P3-T4 内的 A4 同步断言块在 uiMod.getAbortHintText 段）。
    const seg = v.slice(p3Idx, v.indexOf('await check', v.indexOf('P3-T13') + 20));
    assert.ok(seg.includes('getAbortHintText(false, 0)'), 'P3-T4 缺 n=0 回退不变断言');
    assert.ok(seg.includes('getAbortHintText(false, 0, 2)'), 'P3-T4 缺 n=2 连带提示断言');
    assert.ok(seg.includes('getAbortTitleText'), 'P3-T4 缺 getAbortTitleText 行为断言');
  });

  await check('A4-C3 tdd-c-chat-stream 卷已同步：C3-4 匹配升级后后台运行中文案 + C3-1 链序保留（stopped/failed 位于 backgroundRunning 之后、绿勾之前）', () => {
    const v = src('scripts/tdd-c-chat-stream-verify.ts');
    assert.ok(v.includes('后台运行中'), 'C3-4 未同步升级文案');
    assert.ok(v.includes("'stopped'") && v.includes("'failed'"), 'C3-1 链序断言未含新终态分支');
  });

  console.log('\n=== §10 突变反钉（M-A4-1～3）===');

  await check('M-A4-1（B3 同步）反钉：折叠阈值随 BackgroundTaskBar 退场；唯一停止归属点无 0ms 长按覆写', () => {
    const panel = src('src/renderer/components/task/TaskQueuePanel.vue');
    assert.ok(!exists('src/renderer/components/chat/BackgroundTaskBar.vue'), 'BackgroundTaskBar 应已删除（折叠阈值随组件退场）');
    assert.ok(!/HOLD_DURATION_MS\s*=\s*0\b|durationMs:\s*0\b/.test(panel), '0ms 长按突变未防住');
  });

  await check('M-A4-2 反钉：冷加载终态通知优先分支在位（subagent-groups 通知索引 + ToolCallBlock backgroundOutcome 消费），删「终态通知优先」即红', () => {
    const sg = src('src/renderer/utils/subagent-groups.ts');
    assert.ok(sg.includes('system:task_notification') || sg.includes('TASK_NOTIFICATION_PROCESS_KIND'), 'subagent-groups 未扫持久化通知（M-A4-2 突变必红面）');
    assert.ok(sg.includes('isAsyncAgentLaunchResult'), 'subagent-groups 未用 isAsyncAgentLaunchResult 识别后台启动型');
    const tcb = src('src/renderer/components/chat/ToolCallBlock.vue');
    assert.ok(tcb.includes('backgroundOutcome'), 'ToolCallBlock 未消费 backgroundOutcome（冷加载终态断链）');
  });

  await check('M-A4-3（B3 同步）反钉：折叠组/短回复/中断脚注边界全在位 + 「全部停止」零残留（BackgroundTaskBar 已删、零 abortChat）', () => {
    const gm = src('src/renderer/utils/group-messages.ts');
    assert.ok(gm.includes('system:task_notification'), 'group-messages isBreak/protected 未识别触发头');
    assert.ok(!exists('src/renderer/components/chat/BackgroundTaskBar.vue'), 'BackgroundTaskBar 应已删除（全部停止零残留）');
    const panel = src('src/renderer/components/task/TaskQueuePanel.vue');
    assert.ok(!panel.includes('abortChat'), '唯一停止归属点调用了主会话强杀（M-A4-3 突变）');
  });

  // ── §10 R1（round-002 修复轮）：P2-01 / P2-02 / M-03 / M-04 / P3-01 修复断言 ─────
  console.log('\n=== §10 round-002 修复断言（R1-P2-01 / P2-02 / M-03 / M-04 / P3-01）===');

  await check('R1-M-03 resolveBackgroundTaskFocusTarget 行为断言：agent 任务有 toolUseId → subagent 分支；agent 缺 toolUseId → background 回退；非 agent → background', async () => {
    const { resolveBackgroundTaskFocusTarget } = await import('../src/renderer/utils/subagent-groups');
    // 分支①：子 Agent 任务（local_agent/remote_agent）且有 toolUseId → 子 Agent Tab。
    const agentHit = resolveBackgroundTaskFocusTarget({ taskType: 'local_agent', toolUseId: 'tu-1', taskId: 'tk-1' });
    assert.equal(agentHit.kind, 'subagent');
    assert.equal(agentHit.id, 'tu-1');
    const remoteHit = resolveBackgroundTaskFocusTarget({ taskType: 'remote_agent', toolUseId: 'tu-2', taskId: 'tk-2' });
    assert.equal(remoteHit.kind, 'subagent');
    assert.equal(remoteHit.id, 'tu-2');
    // 分支②（回退）：agent 任务缺 toolUseId → background Tab，id 回退 taskId。
    const agentFallback = resolveBackgroundTaskFocusTarget({ taskType: 'local_agent', taskId: 'tk-3' });
    assert.equal(agentFallback.kind, 'background');
    assert.equal(agentFallback.id, 'tk-3');
    // 分支②补充：非 agent 任务 → background Tab，id=taskId。
    const plain = resolveBackgroundTaskFocusTarget({ taskType: 'bash', toolUseId: 'tu-4', taskId: 'tk-4' });
    assert.equal(plain.kind, 'background');
    assert.equal(plain.id, 'tk-4');
    // 组件接线（B3 同步 2026-12-10）：BackgroundTaskBar 消费点随组件删除退场；纯函数语义与
    // session-store 两个 focus action 仍在（B5 定位判定依赖），行为断言保持。
    assert.ok(!exists('src/renderer/components/chat/BackgroundTaskBar.vue'), 'BackgroundTaskBar 应已删除（其 focus 消费点随组件退场）');
    const store = src('src/renderer/stores/session-store.ts');
    assert.ok(store.includes('focusBackgroundTask(taskId: string)'), 'session-store 缺 focusBackgroundTask action');
    assert.ok(store.includes('focusSubAgent(parentAgentId: string)'), 'focusSubAgent 既有 action 缺失');
  });

  await check('R1-M-04 运行中后台任务筛选单一来源：selectRunningBackgroundTasks 行为断言（非终态过滤 + 分桶/缺桶边界）+ TurnTimer 同源消费 + 旧内联式零残留', async () => {
    const { selectRunningBackgroundTasks } = await import('../src/renderer/utils/subagent-groups');
    // 行为：非终态卡过滤（status 缺省=运行中，终态三档全滤除）；单参=扁平桶（活动会话桶同形）。
    const running = selectRunningBackgroundTasks({
      a: { taskId: 'a', status: undefined }, b: { taskId: 'b', status: 'completed' }, c: { taskId: 'c', status: 'stopped' }, d: { taskId: 'd', status: 'failed' }, e: { taskId: 'e' },
    } as Record<string, { taskId: string; status?: string }>);
    assert.deepEqual(running.map((t) => t.taskId), ['a', 'e'], '非终态过滤口径漂移');
    // 边界：分桶按会话 id 取桶；缺桶/空表 → 空数组（不抛错）。
    const buckets = { s1: { a: { taskId: 'a' } }, s2: { b: { taskId: 'b', status: 'completed' } } } as Record<string, Record<string, { taskId: string; status?: string }>>;
    assert.equal(selectRunningBackgroundTasks(buckets, 's1').length, 1, '按会话 id 取桶失真');
    assert.equal(selectRunningBackgroundTasks(buckets, 's2').length, 0, '终态桶应得空列表');
    assert.deepEqual(selectRunningBackgroundTasks(buckets, 'missing'), [], '缺桶须回空数组');
    assert.deepEqual(selectRunningBackgroundTasks({}), [], '空表须回空数组');
    // 消费点同源接线（B3 同步：BackgroundTaskBar 已删，TurnTimer 成为输入框上方唯一消费点；
    // TaskQueuePanel 保留全量桶读用于内部反查，不参与本筛选口径）。
    const tt = src('src/renderer/components/chat/TurnTimer.vue');
    assert.ok(tt.includes('selectRunningBackgroundTasks'), 'TurnTimer 未消费单一来源');
    assert.ok(!exists('src/renderer/components/chat/BackgroundTaskBar.vue'), 'BackgroundTaskBar 应已删除');
    // 旧内联式零残留（防平行判定复活）。R3-P3-09（round-003）：删除下方与上一行完全重复的断言行。
    assert.ok(!/Object\.values\((sessionStore\.)?activeBackgroundTasks\)\s*\.\s*filter/.test(tt), 'TurnTimer 残留旧内联筛选式');
  });

  await check('R1-P2-01 兜底耗时时钟源：ToolCallBlock 引入 useNow（active=bgRunning）且兜底分支以 now.value 起算（无 tool_progress 时秒数随时间跳动）', () => {
    const tcb = src('src/renderer/components/chat/ToolCallBlock.vue');
    // useNow 时钟源存在且按后台运行态保活。
    assert.ok(/const\s*\{\s*now\s*\}\s*=\s*useNow\(\(\)\s*=>\s*bgRunning\.value\)/.test(tcb), 'ToolCallBlock 缺 useNow(() => bgRunning.value) 时钟源');
    // 兜底分支起算时间 = now.value（非 Date.now()——Date.now 在 computed 内无响应式依赖永不重算）。
    assert.ok(/Math\.max\(0,\s*\(now\.value\s*-\s*created\)\s*\/\s*1000\)/.test(tcb), '兜底分支未以 now.value 起算');
    assert.ok(!/return Math\.max\(0, \(Date\.now\(\) - created\) \/ 1000\)/.test(tcb), '兜底分支残留 Date.now() 无时钟源形态');
  });

  await check('R1-P2-02（B3 同步）停止在飞 10s 兜底复位：唯一归属 TaskQueuePanel 的 stoppingTimers 兜底存在、成功/失败/异常路径清除、onUnmounted 清除；ToolCallBlock 已零单停', () => {
    const panel = src('src/renderer/components/task/TaskQueuePanel.vue');
    // 兜底定时器存在（10s 量级）——只钉 handleStopTask 函数体内确实武装 10_000ms 定时器
    //（F-A4-04 收口后函数体内加了 token 守卫注释，不断言固定字符距离）。
    const handlerIdx = panel.indexOf('async function handleStopTask');
    assert.ok(handlerIdx > -1, '缺 handleStopTask');
    const handlerSeg = panel.slice(handlerIdx, panel.indexOf('\n}', handlerIdx) + 2);
    assert.ok(/setTimeout\(/.test(handlerSeg), 'handleStopTask 内未武装兜底定时器');
    assert.ok(/,\s*10_000\s*\)/.test(handlerSeg), 'handleStopTask 缺 10s（10_000ms）兜底阈值');
    // 定时器可清除（clearStoppingKey）且多路径调用。
    assert.ok(/function\s+clearStoppingKey\s*\(/.test(panel), '缺 clearStoppingKey 清除函数');
    assert.ok(panel.includes('clearStoppingKey(key'), 'clearStoppingKey 未被调用');
    // onUnmounted 清全部 stoppingTimers。
    const unmountSeg = panel.slice(panel.indexOf('onUnmounted('), panel.indexOf('onUnmounted(') + 400);
    assert.ok(unmountSeg.includes('stoppingTimers'), 'onUnmounted 未清停止兜底定时器');
    // 主对话工具行零单停（B3 收口）：ToolCallBlock 不再持有任何在飞/兜底状态。
    const tcb = src('src/renderer/components/chat/ToolCallBlock.vue');
    assert.ok(!tcb.includes('bgStopInFlight'), 'ToolCallBlock 残留 bgStopInFlight');
    assert.ok(!tcb.includes('clearBackgroundStopFallback'), 'ToolCallBlock 残留 clearBackgroundStopFallback');
    // fileToastTimer 既有清理仍在。
    const tcbUnmount = tcb.slice(tcb.indexOf('onBeforeUnmount('), tcb.indexOf('onBeforeUnmount(') + 260);
    assert.ok(tcbUnmount.includes('fileToastTimer'), 'ToolCallBlock onBeforeUnmount 丢失 fileToastTimer 清理');
  });

  await check('R1-P3-01 驻留水合事件时序对账：store 级行为——事件先到（递增序号）后，过期概览/快照不得复活驻留态；无事件时照常水合', async () => {
    // Pinia 真实 store 行为断言（仓库先例：tdd-background-task-session-scope-verify.ts）。
    // setActivePinia/createPinia/useSessionStore 走顶部静态 import（tsx ESM 动态 import 实例分裂规避）。
    setActivePinia(createPinia());
    const st = useSessionStore();
    const sid = 'f2-p301-s1';
    // ① 无事件介入：带驻留字段的概览照常水合驻留态。
    const seqBefore = st.residencySeqSnapshot();
    st.applyRunningOverview([
      { sessionId: sid, startedAt: 0, generation: -1, serverNow: Date.now(), backgroundResiding: true, backgroundActiveTaskIds: ['tkA'], backgroundableToolUseIds: ['tuA'] },
    ], seqBefore);
    assert.equal(st.backgroundResidingBySession[sid], true, '无事件介入时概览未水合驻留态（回归）');
    assert.equal(st.backgroundResidencyTaskCounts[sid], 1, '无事件介入时活跃任务计数未水合');
    // ② 事件先到（residing=false，序号递增）→ 过期概览（仍带 backgroundResiding:true）不得复活驻留。
    const seqAfterEvent = st.residencySeqSnapshot();
    st.applyBackgroundResidency(sid, false, [], [], 'event');
    assert.equal(st.residencySeqSnapshot()[sid], (seqAfterEvent[sid] ?? 0) + 1, '事件路径未递增序号');
    st.applyRunningOverview([
      { sessionId: sid, startedAt: 0, generation: -1, serverNow: Date.now(), backgroundResiding: true, backgroundActiveTaskIds: ['tkA'], backgroundableToolUseIds: ['tuA'] },
    ], seqAfterEvent);
    assert.equal(st.backgroundResidingBySession[sid], false, '过期概览复活了已结束的驻留态（R1-P3-01 竞态本体）');
    assert.equal(st.backgroundResidencyTaskCounts[sid], 0, '过期概览复活了活跃任务计数');
    // ③ 事件先到 → 过期快照同理不复活；带当前序号快照的迟到水合照常落值。
    // 最小真实形状快照（applyRuntimeSnapshot 前段遍历 snap.backgroundTasks 等，缺字段会抛 TypeError）。
    const sparseSnap = (over: Record<string, unknown>) => ({
      sessionId: sid, generation: -1, startedAt: 0, serverNow: Date.now(), phase: 'thinking',
      streamText: '', streamTextLength: 0, truncatedText: false, streamThinking: '', streamThinkingLength: 0,
      truncatedThinking: false, streamTool: {}, truncatedTool: {}, apiRetry: null, stalled: null,
      backgroundTasks: {}, endedAt: null, outcome: null,
      backgroundResiding: true, backgroundableToolUseIds: [] as string[], backgroundActiveTaskIds: ['tkB'] as string[],
      interruptedThinkingBridge: null,
      ...over,
    }) as never;
    st.applyBackgroundResidency(sid, true, ['tkB'], [], 'event');
    const seqMid = st.residencySeqSnapshot();
    st.applyBackgroundResidency(sid, false, [], [], 'event');
    st.applyRuntimeSnapshot(sparseSnap({}), seqMid);
    assert.equal(st.backgroundResidingBySession[sid], false, '过期快照复活驻留态（applyRuntimeSnapshot 缺对账）');
    const seqFresh = st.residencySeqSnapshot();
    st.applyRuntimeSnapshot(sparseSnap({ backgroundResiding: false, backgroundActiveTaskIds: [] }), seqFresh);
    assert.equal(st.backgroundResidingBySession[sid], false, '带最新序号快照的水合不应被拒');
    // ④ 事件路径序号递增、hydrate 路径不递增（only-event 单调语义）。
    const seqH0 = st.residencySeqSnapshot();
    st.applyBackgroundResidency(sid, true, ['tkC'], [], 'hydrate');
    assert.equal(st.residencySeqSnapshot()[sid], seqH0[sid], 'hydrate 路径不得递增序号（只有 event 路径递增）');
  });

  await check('R1-P3-01 接线契约：applyBackgroundResidency 带 source 参数（event 递增）+ 三请求点透传序号快照 + use-chat 事件路径 source=event', () => {
    const store = src('src/renderer/stores/session-store.ts');
    const chat = src('src/renderer/composables/use-chat.ts');
    const page = src('src/renderer/pages/ChatPage.vue');
    const bridge = src('src/renderer/web/web-bridge.ts');
    // store：来源参数 + 事件路径递增 + 快照 API + 两水合点带 seqSnapshot 门。
    assert.ok(/applyBackgroundResidency\(\s*sessionId:\s*string,\s*residing:\s*boolean,\s*activeTaskIds:\s*string\[\],\s*backgroundableToolUseIds:\s*string\[\],\s*source:\s*'event'\s*\|\s*'hydrate'\s*\)/.test(store), 'applyBackgroundResidency 缺 source 参数签名');
    assert.ok(/if\s*\(\s*source\s*===\s*'event'\s*\)/.test(store), '事件路径未递增序号（source === event 门缺失）');
    assert.ok(/residencySeqSnapshot\s*\(\)/.test(store), '缺 residencySeqSnapshot() 序号快照 API');
    assert.ok(/applyRunningOverview\(list:\s*TurnRunningOverviewEntry\[\],\s*seqSnapshot\?\s*:\s*Record<string,\s*number>/.test(store), 'applyRunningOverview 缺 seqSnapshot 入参');
    assert.ok(/applyRuntimeSnapshot\(snap:\s*TurnProjectionSnapshotView,\s*seqSnapshot\?\s*:\s*Record<string,\s*number>/.test(store), 'applyRuntimeSnapshot 缺 seqSnapshot 入参');
    // 三请求点：先取序号快照再透传。
    assert.ok(page.includes('const residencySeq = store.residencySeqSnapshot()'), 'ChatPage 恢复链未取序号快照');
    assert.ok(page.includes('store.applyRunningOverview(overview, residencySeq)'), 'ChatPage 概览未透传序号快照');
    assert.ok(page.includes('store.applyRuntimeSnapshot(snap, residencySeq)'), 'ChatPage 快照未透传序号快照');
    assert.ok(bridge.includes('const residencySeq = sessionStore.residencySeqSnapshot()'), 'web-bridge runRealignSequence 未取序号快照');
    assert.ok(bridge.includes('sessionStore.applyRunningOverview(overview, residencySeq)'), 'web-bridge 概览未透传序号快照');
    assert.ok(bridge.includes('sessionStore.applyRuntimeSnapshot(snap, residencySeq)'), 'web-bridge 快照未透传序号快照');
    assert.ok(chat.includes('store.applyBackgroundResidency(payload.sessionId, residencyEvent.residing === true, residencyEvent.activeTaskIds ?? [], residencyEvent.backgroundableToolUseIds ?? [], \'event\')'), 'use-chat 事件路径未传 source=event');
    // store 内部切会话拉快照点（switchSession）同样透传。
    assert.ok(store.includes('this.applyRuntimeSnapshot(snap, residencySeq)'), 'switchSession 快照点未透传序号快照');
    // 高敏护栏复验：markCompleted 恰 4 处（round-002 红线）。
    assert.equal((chat.match(/store\.markCompleted\(/g) ?? []).length, 4, 'use-chat markCompleted 调用数漂移（须恰 4）');
  });

  // ── §11 round-001 修复断言（IR1-P1-01 / P2-03 / P2-04 / P3-04 行为回归）──────
  console.log('\n=== §11 round-001 修复断言（IR1-P1-01 / P2-03 / P2-04 / P3-04）===');

  await check('IR1-P1-01 普通工具过程组不再误判后台运行：3 条 Read tool_use+tool_result（非 async_launched、taskOutcomes={}）hasRunningBackgroundTool=false 且自动折叠（open=false）', async () => {
    const pg = loadSfcSetup('src/renderer/components/chat/ProcessGroup.vue');
    const sid = 'ir1-p101-s1';
    pg.store.activeSession = { id: sid } as never;
    const messages = [
      msg({ id: 'rd1-use', role: 'assistant', eventType: 'tool_use', processKind: 'tool:Read', toolUseId: 'read-1', content: '{"file_path":"a.ts"}' }),
      msg({ id: 'rd1-res', role: 'user', eventType: 'tool_result', processKind: 'tool:Read', toolUseId: 'read-1', content: 'line1' }),
      msg({ id: 'rd2-use', role: 'assistant', eventType: 'tool_use', processKind: 'tool:Read', toolUseId: 'read-2', content: '{"file_path":"b.ts"}' }),
      msg({ id: 'rd2-res', role: 'user', eventType: 'tool_result', processKind: 'tool:Read', toolUseId: 'read-2', content: 'line2' }),
      msg({ id: 'rd3-use', role: 'assistant', eventType: 'tool_use', processKind: 'tool:Read', toolUseId: 'read-3', content: '{"file_path":"c.ts"}' }),
      msg({ id: 'rd3-res', role: 'user', eventType: 'tool_result', processKind: 'tool:Read', toolUseId: 'read-3', content: 'line3' }),
    ] as unknown as RenderableMessage[];
    // 普通工具结果：非 async_launched、无终态 outcome、activeBackgroundTasks 空。
    assert.equal(messages.length, 6, '夹具须为 3 对普通 Read');
    assert.ok(messages.every((m) => !isAsyncAgentLaunchResult(m.content)), '夹具不得含异步启动回执');
    const bindings = pg.setup({
      messages,
      stats: { toolCount: 3, thinkingCount: 0, running: false },
      active: false,
      exportMode: false,
      taskOutcomes: {},
    });
    assert.equal(bindings.hasRunningBackgroundTool.value, false,
      '普通 Read tool_result 被误判为后台运行（IR1-P1-01：遮蔽局部变量漏 isAsyncAgentLaunchResult 过滤）');
    assert.equal(bindings.open.value, false, '≥3 条已完成过程未自动折叠（IR1-P1-01 本体）');
  });

  // ── R1-F-A4-01 / R1-LN-P3-2（round-002）行为回归 ──────────────────────────────
  // 组作用域：会话桶里有他组活跃任务时，本组 3 对普通 Read 仍须折叠；
  // 反向（本组自己含活跃任务）仍须展开（A4-05 语义保全）。
  await check('R1-F-A4-01 同会话他组活跃任务不得强制展开已完成 Read 过程组（组作用域）+ 本组自身活跃仍展开', () => {
    const readPairs = [
      { useId: 'rd1-use', resId: 'rd1-res', tu: 'read-1', file: 'a.ts', line: 'line1' },
      { useId: 'rd2-use', resId: 'rd2-res', tu: 'read-2', file: 'b.ts', line: 'line2' },
      { useId: 'rd3-use', resId: 'rd3-res', tu: 'read-3', file: 'c.ts', line: 'line3' },
    ];
    const readMessages = (): RenderableMessage[] => readPairs.flatMap((p) => [
      msg({ id: p.useId, role: 'assistant', eventType: 'tool_use', processKind: 'tool:Read', toolUseId: p.tu, content: `{"file_path":"${p.file}"}` }),
      msg({ id: p.resId, role: 'user', eventType: 'tool_result', processKind: 'tool:Read', toolUseId: p.tu, content: p.line }),
    ]) as unknown as RenderableMessage[];

    const pgOther = loadSfcSetup('src/renderer/components/chat/ProcessGroup.vue');
    const sidOther = 'r1-fa4-01-other';
    pgOther.store.activeSession = { id: sidOther } as never;
    // 活跃后台任务属于另一组：toolUseId=bg-1，不在本组 messages 内。
    pgOther.store.backgroundTasks = {
      [sidOther]: { tkBg: { taskId: 'tkBg', toolUseId: 'bg-1', startedAt: Date.now() } as never },
    } as never;
    const otherMessages = readMessages();
    assert.ok(otherMessages.every((m) => m.toolUseId !== 'bg-1'), '夹具须保证活跃任务不在本组 messages 内');
    const otherBindings = pgOther.setup({
      messages: otherMessages,
      stats: { toolCount: 3, thinkingCount: 0, running: false },
      active: false,
      exportMode: false,
      taskOutcomes: {},
    });
    assert.equal(otherBindings.hasRunningBackgroundTool.value, false,
      'R1-F-A4-01 本体：会话桶里他组活跃任务错误地把本组已完成 Read 判为后台运行');
    assert.equal(otherBindings.open.value, false,
      'R1-F-A4-01 本体：他组活跃任务导致本组已完成 Read 过程组被强制展开');

    const pgOwn = loadSfcSetup('src/renderer/components/chat/ProcessGroup.vue');
    const sidOwn = 'r1-fa4-01-own';
    pgOwn.store.activeSession = { id: sidOwn } as never;
    // 活跃任务属于本组：本组写入一条 toolUseId=bg-own 的 tool_use（A4-05 保全）。
    pgOwn.store.backgroundTasks = {
      [sidOwn]: { tkOwn: { taskId: 'tkOwn', toolUseId: 'bg-own', startedAt: Date.now() } as never },
    } as never;
    const ownMessages = [
      ...readMessages(),
      msg({ id: 'bg-use', role: 'assistant', eventType: 'tool_use', processKind: 'tool:Agent', toolUseId: 'bg-own', content: '{}' }),
    ] as unknown as RenderableMessage[];
    const ownBindings = pgOwn.setup({
      messages: ownMessages,
      stats: { toolCount: 4, thinkingCount: 0, running: false },
      active: false,
      exportMode: false,
      taskOutcomes: {},
    });
    assert.equal(ownBindings.hasRunningBackgroundTool.value, true,
      'A4-05 语义保全：本组自身活跃后台任务须判为后台运行');
    assert.equal(ownBindings.open.value, true,
      'A4-05 语义保全：本组自身活跃后台任务的过程组须保持展开');
  });

  await check('R1-LN-P3-2 exportMode=true 且本组含运行中后台任务：backgroundToolUseIds.has(toolUseId)===true（导出行不渲染默认 ✓）+ hasRunningBackgroundTool=false（A4-06b 语义不变）', () => {
    const pg = loadSfcSetup('src/renderer/components/chat/ProcessGroup.vue');
    const sid = 'r1-ln-p3-2-s1';
    pg.store.activeSession = { id: sid } as never;
    pg.store.backgroundTasks = {
      [sid]: { tkOwn: { taskId: 'tkOwn', toolUseId: 'bg-own', startedAt: Date.now() } as never },
    } as never;
    const messages = [
      msg({ id: 'bg-use', role: 'assistant', eventType: 'tool_use', processKind: 'tool:Agent', toolUseId: 'bg-own', content: '{}' }),
      msg({ id: 'bg-res', role: 'user', eventType: 'tool_result', processKind: 'tool:Agent', toolUseId: 'bg-own', content: 'async_launched' }),
    ] as unknown as RenderableMessage[];
    const bindings = pg.setup({
      messages,
      stats: { toolCount: 1, thinkingCount: 0, running: false },
      active: false,
      exportMode: true,
      taskOutcomes: {},
    });
    const ids = bindings.backgroundToolUseIds.value as Set<string>;
    assert.equal(ids.has('bg-own'), true,
      'R1-LN-P3-2 本体：导出模式下外层集合早退，运行中后台行被渲染为默认 ✓');
    assert.equal(bindings.hasRunningBackgroundTool.value, false,
      'A4-06b 语义：导出模式 hasRunningBackgroundTool 恒 false（停止钮不渲染）');
    assert.equal(bindings.open.value, true, '导出模式过程组恒展开');
  });

  // ── R1-F-A4-02（round-002）异步回执兜底的 tool_use 类型约束 ───────────────────
  await check('R1-F-A4-02 普通 Read 正文含 async_launched 字样不得误判后台运行；真实 Agent 回执未终态仍展开', () => {
    // 对照 1：Read 的工具结果正文含源码词汇 async_launched——识别器本身为真，
    // 但工具类型不是 Agent/Task 类，兜底分支必须忽略。
    const readContent = 'line1 mentions async_launched in application source';
    assert.equal(isAsyncAgentLaunchResult(readContent), true, '夹具须命中识别器（隔离出卷：正文含 async_launched）');
    const pgRead = loadSfcSetup('src/renderer/components/chat/ProcessGroup.vue');
    const sidRead = 'r1-fa4-02-read';
    pgRead.store.activeSession = { id: sidRead } as never;
    const readMessages = [
      msg({ id: 'rd-use', role: 'assistant', eventType: 'tool_use', processKind: 'tool:Read', toolUseId: 'read-kw', content: '{"file_path":"a.ts"}' }),
      msg({ id: 'rd-res', role: 'user', eventType: 'tool_result', processKind: 'tool:Read', toolUseId: 'read-kw', content: readContent }),
      msg({ id: 'rd2-use', role: 'assistant', eventType: 'tool_use', processKind: 'tool:Read', toolUseId: 'read-2', content: '{}' }),
      msg({ id: 'rd2-res', role: 'user', eventType: 'tool_result', processKind: 'tool:Read', toolUseId: 'read-2', content: 'plain' }),
      msg({ id: 'rd3-use', role: 'assistant', eventType: 'tool_use', processKind: 'tool:Read', toolUseId: 'read-3', content: '{}' }),
      msg({ id: 'rd3-res', role: 'user', eventType: 'tool_result', processKind: 'tool:Read', toolUseId: 'read-3', content: 'plain' }),
    ] as unknown as RenderableMessage[];
    const readBindings = pgRead.setup({
      messages: readMessages,
      stats: { toolCount: 3, thinkingCount: 0, running: false },
      active: false,
      exportMode: false,
      taskOutcomes: {},
    });
    assert.equal(readBindings.hasRunningBackgroundTool.value, false,
      'R1-F-A4-02 本体：普通 Read 正文含 async_launched 被误判为后台运行');
    assert.equal(readBindings.open.value, false, 'R1-F-A4-02 本体：含关键字的普通 Read 组被强制展开');

    // 对照 2：真实 Agent 工具的 tool_result 正文含 async_launched、无终态通知——仍须运行。
    const pgAgent = loadSfcSetup('src/renderer/components/chat/ProcessGroup.vue');
    const sidAgent = 'r1-fa4-02-agent';
    pgAgent.store.activeSession = { id: sidAgent } as never;
    const agentMessages = [
      msg({ id: 'ag-use', role: 'assistant', eventType: 'tool_use', processKind: 'tool:Agent', toolUseId: 'ag-1', content: '{"description":"sub"}' }),
      msg({ id: 'ag-res', role: 'user', eventType: 'tool_result', processKind: 'tool:Agent', toolUseId: 'ag-1', content: '{"status":"async_launched","isAsync":true}' }),
      msg({ id: 'rd-use', role: 'assistant', eventType: 'tool_use', processKind: 'tool:Read', toolUseId: 'rd-1', content: '{}' }),
      msg({ id: 'rd-res', role: 'user', eventType: 'tool_result', processKind: 'tool:Read', toolUseId: 'rd-1', content: 'plain' }),
      msg({ id: 'rd2-use', role: 'assistant', eventType: 'tool_use', processKind: 'tool:Read', toolUseId: 'rd-2', content: '{}' }),
      msg({ id: 'rd2-res', role: 'user', eventType: 'tool_result', processKind: 'tool:Read', toolUseId: 'rd-2', content: 'plain' }),
    ] as unknown as RenderableMessage[];
    const agentBindings = pgAgent.setup({
      messages: agentMessages,
      stats: { toolCount: 3, thinkingCount: 0, running: false },
      active: false,
      exportMode: false,
      taskOutcomes: {},
    });
    assert.equal(agentBindings.backgroundToolUseIds.value.has('ag-1'), true,
      'A4-05 保全：真实 Agent 异步回执未终态须留在运行集合');
    assert.equal(agentBindings.hasRunningBackgroundTool.value, true,
      'A4-05 保全：真实 Agent 异步回执未终态的过程组须展开');
    assert.equal(agentBindings.open.value, true, 'A4-05 保全：真实 Agent 异步回执未终态的过程组 open 须为 true');
  });

  await check('IR1-P2-03 驻留序号失配但前台 startedAt>0：applyRunningOverview 仍正确 markRunning（失配仅跳过驻留水合，不跳过运行态置位）', () => {
    setActivePinia(createPinia());
    const st = useSessionStore();
    const sid = 'ir1-p203-s1';
    const startedAt = Date.now() - 1200;
    const serverNow = Date.now();
    // 请求前序号快照为 0；请求在途期间真实事件把序号递增到 1（模拟 seq 失配）。
    const seqSnapshot = st.residencySeqSnapshot();
    st.applyBackgroundResidency(sid, false, [], [], 'event');
    assert.notEqual(st.residencySeqSnapshot()[sid], seqSnapshot[sid], '夹具须制造 seq 失配');
    st.applyRunningOverview([
      {
        sessionId: sid,
        startedAt,
        generation: 1,
        serverNow,
        backgroundResiding: true,
        backgroundActiveTaskIds: ['tkStale'],
        backgroundableToolUseIds: ['tuStale'],
      },
    ], seqSnapshot);
    assert.ok(st.runningSessions.includes(sid), 'seq 失配时前台 markRunning 被 continue 连带跳过（IR1-P2-03 本体）');
    assert.equal(st.turnStartedAt[sid], startedAt, '前台回合起始时刻未由概览置位');
    // 失配的过期驻留仍不得复活（R1-P3-01 既有语义零破坏）。
    assert.equal(st.backgroundResidingBySession[sid], false, '过期概览不得复活驻留态');
    assert.equal(st.backgroundResidencyTaskCounts[sid], 0, '过期概览不得复活驻留计数');
  });

  await check('IR1-P2-04 已停止子 Agent（terminalStatus=stopped）后续唤醒 sending=true 不重新跳表、frozenSeconds 不被覆盖', async () => {
    // 组件 setup 内部分依赖读 globalThis.window（DOM 事件监听等）；本测试只验纯计时逻辑，
    // 注入最小 window 替身（用后在 finally 恢复），与 tdd-config-core-g1-g5 同形态。
    const prevWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = {
      addEventListener() {}, removeEventListener() {},
      claudeLink: { stopRunningTask: async () => ({ ok: true }), readTaskOutput: async () => ({ ok: true, content: '' }) },
    };
    try {
    const panel = loadSfcSetup('src/renderer/components/task/TaskQueuePanel.vue');
    const st = panel.store;
    st.activeSession = { id: 'ir1-p204-s1' } as never;
    // 真实聚合路径注入一条已停止子 Agent：live 卡 status='stopped' + usage.durationMs=4200ms
    // （权威终态 frozenSeconds=4.2、completed=false、terminalStatus='stopped'）。
    const vue = nodeRequire('vue') as typeof import('vue');
    // 夹具追加一条仍未终态的子 Agent 组（live 卡无 status）——作为 watch 确曾执行的正对照：
    // sending true→false 时该组会被写入 lastLiveByGroup，而已停止组绝不能写入。
    st.messages = [
      msg({ id: 'sa-use', parentAgentId: 'agentStopped', eventType: 'tool_use', processKind: 'tool:Bash', toolUseId: 'agentStopped', content: '{}', createdAt: new Date('2026-06-29T00:00:00.000Z').toISOString() }),
      msg({ id: 'sa-live', parentAgentId: 'agentLive', eventType: 'tool_use', processKind: 'tool:Bash', toolUseId: 'agentLive', content: '{}', createdAt: new Date('2026-06-29T00:00:00.000Z').toISOString() }),
    ] as never;
    st.turnStartIndex = 0;
    st.backgroundTasks = {
      'ir1-p204-s1': {
        tkA: { taskId: 'tkA', toolUseId: 'agentStopped', status: 'stopped', startedAt: Date.now() - 60_000, usage: { durationMs: 4200 } } as never,
        tkB: { taskId: 'tkB', toolUseId: 'agentLive', startedAt: Date.now() - 1000 } as never,
      },
    } as never;
    // 触发 setup 注册 watch(() => sessionStore.sending)；sending 初始 false。
    const bindings = panel.setup({});
    const groups = bindings.subAgentGroups.value as Array<{ parentAgentId: string; terminalStatus: string | null; frozenSeconds: number | null; startMs: number | null }>;
    const stoppedGroup = groups.find((g) => g.parentAgentId === 'agentStopped');
    const liveGroup = groups.find((g) => g.parentAgentId === 'agentLive');
    assert.ok(stoppedGroup, '夹具须产生一条 agentStopped 组');
    assert.ok(liveGroup, '夹具须产生一条 agentLive 组（watch 正对照）');
    assert.equal(stoppedGroup!.terminalStatus, 'stopped');
    assert.equal(stoppedGroup!.frozenSeconds, 4.2, '夹具 frozenSeconds 须为权威耗时');
    assert.ok(stoppedGroup!.startMs && stoppedGroup!.startMs > 0, '夹具 startMs 须在场（否则跳表分支不触发）');
    // F-A4-03：用真实 runningSessions 边沿驱动派生 getter sending（$patch 同名键只写 $state，
    // 不触 watch）。markRunning → getter true + watch flush；断言前置 sending===true 后
    // 展示函数不得重新跳表。
    st.markRunning('ir1-p204-s1');
    await vue.nextTick();
    assert.equal(st.sending, true, '前置断裂：markRunning 后派生 getter sending 未变 true（watch 不触发）');
    assert.equal(typeof bindings.subAgentDurationText, 'function', 'TaskQueuePanel 未暴露 subAgentDurationText');
    const text = bindings.subAgentDurationText(stoppedGroup);
    assert.equal(text, '4.2s', `已停止子 Agent 在 sending=true 时重新跳表（IR1-P2-04 本体，实际 ${text}）`);
    // 回合结束真实边沿：markStopped 摘除 runningSessions → sending false；watch 须真跑。
    st.markStopped('ir1-p204-s1');
    await vue.nextTick();
    assert.equal(st.sending, false, '前置断裂：markStopped 后派生 getter sending 未变 false');
    // 跨 vm realm 的 {} 与宿主 Object.prototype 不同，deepEqual 会假红——按值断言快照键。
    // 正对照：未终态的 agentLive 组被写入（证 watch 真执行），已停止组绝不在快照内。
    const snapKeys = Object.keys(bindings.lastLiveByGroup.value as Record<string, unknown>);
    assert.ok(snapKeys.includes('agentLive'), `watch 正对照失败：未终态组未被快照（keys=${JSON.stringify(snapKeys)}）——无法证明 watch 执行`);
    assert.ok(!snapKeys.includes('agentStopped'), `已停止子 Agent 不应写入 lastLiveByGroup 快照（IR1-P2-04 本体，实际 keys=${JSON.stringify(snapKeys)}）`);
    } finally {
      if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window;
      else (globalThis as { window?: unknown }).window = prevWindow;
    }
  });

  await check('IR1-P3-04 clearAllBackgroundTasks 递增驻留序号后旧概览/旧快照回写无效（且 deleteSession 清序号）', async () => {
    setActivePinia(createPinia());
    const st = useSessionStore();
    const sid = 'ir1-p304-s1';
    st.applyBackgroundResidency(sid, true, ['tkA'], ['tuA'], 'event');
    const seqBefore = st.residencySeqSnapshot();
    st.backgroundTasks[sid] = { tkA: { taskId: 'tkA', startedAt: Date.now() } as never };
    // 先撤回：须递增序号（source='event'），否则旧概览可把会话翻回驻留。
    st.clearAllBackgroundTasks(sid);
    assert.equal(st.residencySeqSnapshot()[sid], (seqBefore[sid] ?? 0) + 1,
      'clearAllBackgroundTasks 未递增驻留序号（IR1-P3-04 本体）');
    assert.equal(st.backgroundResidingBySession[sid], false, '撤回后驻留态未清');
    assert.equal(st.backgroundTasks[sid], undefined, '撤回后任务桶未清');
    // 撤回前抓到的旧序号快照回写概览 → 必须被拒（旧值不得复活）。
    st.applyRunningOverview([
      { sessionId: sid, startedAt: 0, generation: -1, serverNow: Date.now(), backgroundResiding: true, backgroundActiveTaskIds: ['tkA'], backgroundableToolUseIds: ['tuA'] },
    ], seqBefore);
    assert.equal(st.backgroundResidingBySession[sid], false, '旧概览回写复活了撤回后的驻留态');
    // deleteSession 清理驻留序号（字段名以现文件 backgroundResidencySeq 为准；模块级表经快照 API 观察）。
    const seqAfterClear = st.residencySeqSnapshot();
    assert.notEqual(seqAfterClear[sid], undefined, '夹具须先有序号记录');
    // 用只读观察：删除会话后快照不应再含该键（deleteSession 是 async，先核对同步清理段源码契约）。
    const storeSrc = src('src/renderer/stores/session-store.ts');
    const deleteSeg = storeSrc.slice(storeSrc.indexOf('async deleteSession(id: string)'), storeSrc.indexOf('async deleteSessions('));
    assert.ok(/delete\s+backgroundResidencySeq\[id\]/.test(deleteSeg), 'deleteSession 漏删 backgroundResidencySeq[id]（跨会话驻留序号泄漏）');
    // M-1（round-001 备忘 1）：源码钉之外补行为断言——stub deleteSession IPC 成功返回，
    // 真实调用 store.deleteSession(sid)，序号快照必须不再含该键（清键真跑）。
    const prevWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = {
      claudeLink: { deleteSession: async () => true },
      addEventListener() {}, removeEventListener() {},
    };
    try {
      assert.notEqual(st.residencySeqSnapshot()[sid], undefined, '行为断言前置断裂：删除前序号键不在');
      await st.deleteSession(sid);
      assert.equal(st.residencySeqSnapshot()[sid], undefined, 'deleteSession 行为未清驻留序号（M-1：源码钉之外行为漏清）');
    } finally {
      if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window;
      else (globalThis as { window?: unknown }).window = prevWindow;
    }
  });
  // ── R1-F-A4-05（round-002）：驻留期真实失败 outcome 保真（error 不得被误标 interrupted）──
  await check('R1-F-A4-05 error+bgActive 脚注 outcome===error（前/后台）+ 常规时序权威 durationMs 覆盖 + success+bgActive 不写脚注', () => {
    const listeners: Array<(p: unknown) => void> = [];
    const prevWindow = (globalThis as { window?: unknown }).window;
    const claudeLink = new Proxy({}, {
      get: (_t, prop) => {
        if (prop === 'onChatEvent') return (cb: (p: unknown) => void) => { listeners.push(cb); return () => {}; };
        if (prop === 'removeChatListener') return () => {};
        return () => Promise.resolve({ ok: true });
      },
    });
    (globalThis as { window?: unknown }).window = { claudeLink, addEventListener() {}, removeEventListener() {}, setTimeout, clearTimeout };
    try {
      setActivePinia(createPinia());
      const st = useSessionStore();
      const chat = useChat();
      chat.startListening();
      const emit = (sessionId: string, event: unknown) => listeners[0]({ sessionId, event });
      const mkSession = (id: string) => ({ id, name: `S-${id}` }) as never;
      const note = (sid: string) => st.turnFootnote[sid] as { outcome?: string; durationMs?: number } | undefined;

      // ① 前台终态事件丢失收口路径：running 仍在 + outcome=error + bgActive → error（非 interrupted）。
      st.sessions = [mkSession('fa405-fg')];
      st.activeSession = st.sessions[0] as never;
      st.markRunning('fa405-fg', Date.now() - 5000);
      st.applyBackgroundResidency('fa405-fg', true, ['tk1'], [], 'event');
      emit('fa405-fg', { type: 'turn_ended', endedAt: Date.now(), durationMs: 5000, outcome: 'error' });
      assert.strictEqual(note('fa405-fg')?.outcome, 'error',
        `前台 error+bgActive 被误标为 ${String(note('fa405-fg')?.outcome)}（F-A4-05 本体）`);

      // ② 常规时序：result(error) 已收口（临时 error/5000）→ turn_ended(error/9876) bgActive → 权威值覆盖。
      st.markRunning('fa405-fg', Date.now() - 5000);
      st.markStopped('fa405-fg', { footnoteOutcome: 'error' });
      assert.strictEqual(note('fa405-fg')?.durationMs !== 9876, true, '夹具须先有旧临时值');
      st.applyBackgroundResidency('fa405-fg', true, ['tk1'], [], 'event');
      emit('fa405-fg', { type: 'turn_ended', endedAt: Date.now(), durationMs: 9876, outcome: 'error' });
      assert.strictEqual(note('fa405-fg')?.durationMs, 9876,
        `常规时序 error+bgActive 权威 durationMs 未覆盖（读到 ${String(note('fa405-fg')?.durationMs)}）`);

      // ③ 后台会话同场景：running 仍在 + outcome=error + bgActive → error。
      st.sessions = [mkSession('fa405-bg'), mkSession('fa405-other')];
      st.activeSession = st.sessions[1] as never;
      st.markRunning('fa405-bg', Date.now() - 5000);
      st.applyBackgroundResidency('fa405-bg', true, ['tk1'], [], 'event');
      emit('fa405-bg', { type: 'turn_ended', endedAt: Date.now(), durationMs: 5000, outcome: 'error' });
      assert.strictEqual(note('fa405-bg')?.outcome, 'error', '后台 error+bgActive 被误标 interrupted');

      // ④ 对照：success+bgActive（带类型化标志）不写脚注（计划预期）。
      st.$reset();
      st.sessions = [mkSession('fa405-ok')];
      st.activeSession = st.sessions[0] as never;
      st.markRunning('fa405-ok', Date.now() - 5000);
      st.markStopped('fa405-ok', { skipTurnFootnote: true });
      st.applyBackgroundResidency('fa405-ok', true, ['tk1'], [], 'event');
      assert.strictEqual(note('fa405-ok'), undefined, '夹具须先无脚注');
      emit('fa405-ok', { type: 'turn_ended', endedAt: Date.now(), durationMs: 5000, outcome: 'success', backgroundResiding: true });
      assert.strictEqual(note('fa405-ok'), undefined,
        'success+bgActive（主进程标志）不应写脚注（驻留期回合未终）');
      chat.stopListening();
    } finally {
      if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window;
      else (globalThis as { window?: unknown }).window = prevWindow;
    }
  });

  // ── R1-F-A4-06（round-002）：撤回后旧序号快照不得复活非终态任务卡 ──
  await check('R1-F-A4-06 撤回→旧序号快照回写：hasBackgroundRunningFor===false 且桶空，另一会话保留，新鲜快照冷加载照常', () => {
    setActivePinia(createPinia());
    const st = useSessionStore();
    const sid = 'fa406-a';
    const other = 'fa406-b';
    st.applyBackgroundResidency(sid, true, ['tkA'], ['tuA'], 'event');
    st.applyBackgroundResidency(other, true, ['tkB'], ['tuB'], 'event');
    st.backgroundTasks[sid] = { tkA: { taskId: 'tkA', startedAt: Date.now() - 3000 } as never };
    st.backgroundTasks[other] = { tkB: { taskId: 'tkB', startedAt: Date.now() - 3000 } as never };
    const seqBefore = st.residencySeqSnapshot();
    // 撤回 A（use-chat session_rewound 两次调用同款）。
    st.clearProjectionMirrors(sid);
    st.clearAllBackgroundTasks(sid);
    assert.equal(st.hasBackgroundRunningFor(sid), false, '撤回后 A 仍判后台运行');
    assert.equal(st.backgroundTasks[sid], undefined, '撤回后 A 桶未清');
    const staleSnap = {
      sessionId: sid, generation: -1, startedAt: 0, serverNow: Date.now(), phase: 'thinking',
      streamText: '', streamTextLength: 0, truncatedText: false, streamThinking: '', streamThinkingLength: 0,
      truncatedThinking: false, streamTool: {}, truncatedTool: {}, apiRetry: null, stalled: null,
      backgroundTasks: { tkA: { startedAtServer: Date.now() - 3000 } }, endedAt: null, outcome: null,
      backgroundResiding: true, backgroundableToolUseIds: ['tuA'], backgroundActiveTaskIds: ['tkA'],
      interruptedThinkingBridge: null,
    } as Record<string, unknown>;
    st.applyRuntimeSnapshot(staleSnap as never, seqBefore);
    assert.equal(st.hasBackgroundRunningFor(sid), false,
      '撤回后的旧序号快照复活了活跃任务卡（F-A4-06 本体）');
    assert.equal(st.backgroundTasks[sid], undefined, '撤回后旧快照回填了任务桶');
    assert.equal(st.hasBackgroundRunningFor(other), true, '另一会话被连坐清理');
    // 新鲜快照冷加载（无 seqSnapshot）照常水合任务卡与驻留态。
    const freshSid = 'fa406-fresh';
    st.applyRuntimeSnapshot({
      ...staleSnap, sessionId: freshSid,
    } as never);
    assert.equal(st.hasBackgroundRunningFor(freshSid), true, '无序号快照的冷加载被误拒');
  });

  // ── R1-F-A4-07（round-002）：删会话清键后迟到概览不得重新匹配缺省序号 ──
  await check('R1-F-A4-07 缺键→活跃→删除→迟到概览：驻留/前台运行/卡片三表无该 id；未见过会话与缺键兼容路径保留', async () => {
    const prevWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = {
      claudeLink: { deleteSession: async () => true },
      addEventListener() {}, removeEventListener() {}, setTimeout, clearTimeout,
    };
    try {
      setActivePinia(createPinia());
      const st = useSessionStore();
      const sid = 'fa407-deleted';
      st.sessions = [{ id: sid } as never];
      // 快照缺键（旧客户端）→ 真实驻留事件使序号递增 → 删除会话（清键）。
      const seqBefore = st.residencySeqSnapshot();
      assert.strictEqual(seqBefore[sid], undefined, '夹具须从缺键起步');
      st.applyBackgroundResidency(sid, true, ['tkA'], ['tuA'], 'event');
      await st.deleteSession(sid);
      assert.strictEqual(st.residencySeqSnapshot()[sid], undefined, 'deleteSession 未清序号键');
      // 迟到概览（用删除前缺键快照对账：两端 ?? 0 相等）须被拒。
      st.applyRunningOverview([{
        sessionId: sid, startedAt: Date.now() - 1000, generation: 1, serverNow: Date.now(),
        backgroundResiding: true, backgroundActiveTaskIds: ['tkA'], backgroundableToolUseIds: ['tuA'],
      }], seqBefore);
      assert.strictEqual(st.backgroundResidingBySession[sid] ?? false, false, '已删会话的迟到概览复活驻留态');
      assert.strictEqual(st.runningSessions.includes(sid), false, '已删会话的迟到概览点亮前台黄灯');
      assert.strictEqual(st.backgroundTasks[sid], undefined, '已删会话的迟到概览回填任务卡');
      assert.strictEqual(st.backgroundResidencyTaskCounts[sid] ?? 0, 0, '已删会话的迟到概览回填驻留任务计数');
      // 对照：从未见过的合法桥接会话（缺键 + 无快照）仍照常水合。
      const bridge = 'fa407-bridge';
      st.applyRunningOverview([{
        sessionId: bridge, startedAt: Date.now() - 1000, generation: 1, serverNow: Date.now(),
        backgroundResiding: true, backgroundActiveTaskIds: ['tkB'], backgroundableToolUseIds: [],
      }]);
      assert.strictEqual(st.backgroundResidingBySession[bridge], true, '从未见过的合法桥接会话被误拒');
      assert.strictEqual(st.runningSessions.includes(bridge), true, '无快照兼容路径未置运行态');
    } finally {
      if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window;
      else (globalThis as { window?: unknown }).window = prevWindow;
    }
  });

  // ── R2-P2-1（round-003 复审）：删除前在途 listSessions 迟到回包不得解除删除代际 ──
  await check('R2-P2-1 删除前发起 listSessions → delete → 旧回包 → 旧概览：列表/驻留/running/任务卡零复活；新鲜列表与外部重建同 id 正向解除', async () => {
    const prevWindow = (globalThis as { window?: unknown }).window;
    let resolveOldList: ((rows: unknown[]) => void) | undefined;
    let resolveFreshList: ((rows: unknown[]) => void) | undefined;
    const keep = 'r2p21-keep';
    (globalThis as { window?: unknown }).window = {
      claudeLink: {
        // 两次 listSessions 各持独立 resolver：第一次在途跨越 delete，第二次是删除后的新鲜请求。
        listSessions: () => new Promise<unknown[]>((resolve) => {
          if (!resolveOldList) resolveOldList = resolve;
          else resolveFreshList = resolve;
        }),
        deleteSession: async () => true,
      },
      addEventListener() {}, removeEventListener() {}, setTimeout, clearTimeout,
    };
    try {
      setActivePinia(createPinia());
      const st = useSessionStore();
      const sid = 'r2p21-deleted';
      st.sessions = [{ id: sid } as never, { id: keep } as never];
      // 缺键快照起步（删后缺省 0 === 快照 0：旧序号门形同虚设，只有删除标记兜底）。
      const seqBefore = st.residencySeqSnapshot();
      assert.strictEqual(seqBefore[sid], undefined, '夹具须从缺键起步');
      // 真实事件递增序号并建立驻留/前台运行/任务卡，供删除清理与迟到回包复活尝试。
      st.applyBackgroundResidency(sid, true, ['tkOld'], ['tuOld'], 'event');
      st.backgroundTasks = { [sid]: { tkOld: { taskId: 'tkOld', startedAt: Date.now() } as never } } as never;
      st.markRunning(sid, Date.now(), Date.now());

      // ① 删除前发起列表请求（IPC 在途，resolver 尚未放行）。
      const oldListing = st.loadSessions();
      assert.ok(resolveOldList, '夹具须捕获在途旧列表 resolver');

      // ② 删除会话：乐观清列表/驻留/running/任务卡，并登记删除代际。
      await st.deleteSession(sid);
      assert.strictEqual(st.sessions.some((s) => s.id === sid), false, 'deleteSession 未从列表移除');
      assert.strictEqual(st.residencySeqSnapshot()[sid], undefined, 'deleteSession 未清序号键');
      assert.strictEqual(st.backgroundResidingBySession[sid] ?? false, false, 'deleteSession 未清驻留');
      assert.strictEqual(st.runningSessions.includes(sid), false, 'deleteSession 未清前台运行');
      assert.strictEqual(st.backgroundTasks[sid], undefined, 'deleteSession 未清任务卡');

      // ③ 旧列表回包（仍含已删 id）→ 不得更新 sessions、不得清删除标记、不得播种已见集合。
      resolveOldList!([{ id: sid } as never, { id: keep } as never]);
      await oldListing;
      assert.strictEqual(st.sessions.some((s) => s.id === sid), false,
        '删除前在途的旧列表回包复活了列表条目（R2-P2-1 本体）');
      assert.strictEqual(st.knownSessionIds[sid], undefined, '旧列表回包播种了已删 id 的已见集合');

      // ④ 旧运行概览（用删除前缺键快照对账）→ 删除代际仍在，三类状态零复活。
      st.applyRunningOverview([{
        sessionId: sid, startedAt: Date.now() - 1000, generation: 1, serverNow: Date.now(),
        backgroundResiding: true, backgroundActiveTaskIds: ['tkOld'], backgroundableToolUseIds: ['tuOld'],
      }], seqBefore);
      assert.strictEqual(st.backgroundResidingBySession[sid] ?? false, false, '旧列表清标记后旧概览复活驻留态');
      assert.strictEqual(st.runningSessions.includes(sid), false, '旧列表清标记后旧概览点亮前台黄灯');
      assert.strictEqual(st.backgroundTasks[sid], undefined, '旧列表清标记后旧概览回填任务卡');
      assert.strictEqual(st.backgroundResidencyTaskCounts[sid] ?? 0, 0, '旧列表清标记后旧概览回填驻留任务计数');

      // ⑤ 正向：删除后的新鲜列表解除同 id 删除标记（外部重建兼容），新 id 正常播种。
      const freshSid = 'r2p21-fresh';
      const freshListing = st.loadSessions();
      assert.ok(resolveFreshList, '夹具须捕获新鲜列表 resolver');
      resolveFreshList!([{ id: keep } as never, { id: sid } as never, { id: freshSid } as never]);
      await freshListing;
      assert.strictEqual(st.sessions.some((s) => s.id === sid), true, '新鲜列表未纳入重建同 id');
      assert.strictEqual(st.knownSessionIds[freshSid], true, '新鲜列表未播种新 id');
      // 标记已解除：此刻概览应能正常水合（正向解除语义保留）。
      st.applyRunningOverview([{
        sessionId: sid, startedAt: Date.now() - 1000, generation: 1, serverNow: Date.now(),
        backgroundResiding: true, backgroundActiveTaskIds: ['tkNew'], backgroundableToolUseIds: [],
      }]);
      assert.strictEqual(st.backgroundResidingBySession[sid], true, '新鲜列表未解除删除代际（正向兼容丢失）');
      assert.strictEqual(st.runningSessions.includes(sid), true, '解除标记后概览未置运行态');
    } finally {
      if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window;
      else (globalThis as { window?: unknown }).window = prevWindow;
      // 放行任何未消费的 resolver，防悬挂 Promise 保活进程。
      resolveOldList?.([{ id: keep } as never]);
      resolveFreshList?.([{ id: keep } as never]);
    }
  });

  // ── FG-R4-2 / P2-1（round-003 复审发现 P2-1）：删除 IPC 在途（pending）窗口的列表回包 ──
  // 复审输入 review-input-rereview3.md §P2-1：R2-P2-1 仅覆盖「删除前发起、删除后才返回」的
  // 在途列表（deleteSession 同步换代即拒收）。但主进程 SESSION_DELETE 真正删库前主动等待
  // 50ms（ipc-handlers.ts:1246-1247），同期 SESSION_LIST 仍可读到旧行；若列表请求在删除
  // IPC 已发出、尚未 resolve 期间发起，**取到新 seq**、在 :559 放行，就会在 :566 清掉
  // 删除标记，迟到概览随即复活驻留/前台运行/任务卡。本卷覆盖该窗口及已提交后的重建正例、
  // 删除失败的回滚语义。
  await check('FG-R4-2 P2-1 删除 IPC pending 窗口内列表回包不得复活会话行/清标记；已提交后仅新鲜列表可确认同 ID 重建；失败按原语义回滚', async () => {
    const prevWindow = (globalThis as { window?: unknown }).window;
    const keep = 'r42-keep';
    // 可控删除 IPC：resolveDelete 放行成功，rejectDelete 让删除失败（回滚）。
    let resolveDelete: (() => void) | undefined;
    let rejectDelete: ((e: Error) => void) | undefined;
    const listResolvers: Array<(rows: unknown[]) => void> = [];
    let listCalls = 0;
    (globalThis as { window?: unknown }).window = {
      claudeLink: {
        listSessions: () => new Promise<unknown[]>((resolve) => {
          listResolvers.push(resolve);
          listCalls += 1;
        }),
        deleteSession: () => new Promise<void>((resolve, reject) => {
          resolveDelete = resolve;
          rejectDelete = reject;
        }),
      },
      addEventListener() {}, removeEventListener() {}, setTimeout, clearTimeout,
    };
    try {
      setActivePinia(createPinia());
      const st = useSessionStore();
      const sid = 'r42-pending-delete';
      st.sessions = [{ id: sid } as never, { id: keep } as never];
      // 建立三类状态：驻留三态、前台 running、任务卡——供列表回包/概览复活尝试。
      st.applyBackgroundResidency(sid, true, ['tkPending'], ['tuPending'], 'event');
      st.backgroundTasks = { [sid]: { tkPending: { taskId: 'tkPending', startedAt: Date.now() } as never } } as never;
      st.markRunning(sid, Date.now(), Date.now());
      assert.strictEqual(st.backgroundResidingBySession[sid], true, '夹具须先有驻留态');
      assert.strictEqual(st.runningSessions.includes(sid), true, '夹具须先有前台运行态');

      // ① 发起删除，IPC 故意挂起（pending）——乐观清理三类状态与列表条目已同步发生。
      const deleting = st.deleteSession(sid);
      assert.ok(resolveDelete, '夹具须捕获删除 IPC resolver');
      assert.strictEqual(st.sessions.some((s) => s.id === sid), false, '删除 pending 时列表条目未乐观移除');
      assert.strictEqual(st.backgroundResidingBySession[sid] ?? false, false, '删除 pending 时驻留未清');
      assert.strictEqual(st.runningSessions.includes(sid), false, '删除 pending 时前台运行未清');
      assert.strictEqual(st.backgroundTasks[sid], undefined, '删除 pending 时任务卡未清');

      // ② 删除 pending 期间发出的列表请求（取到新 seq，旧 R2-P2-1 换代门会放行）。
      assert.strictEqual(listCalls, 0, '夹具须尚无 listSessions 调用');
      const duringDelete = st.loadSessions();
      assert.strictEqual(listCalls, 1, '夹具须捕获 pending 窗口列表请求');
      // 回包仍含已删会话行——不得填回列表、不得解除删除标记。
      const inWindowSeq = st.residencySeqSnapshot();
      listResolvers[0]([{ id: sid } as never, { id: keep } as never]);
      await duringDelete;
      assert.strictEqual(st.sessions.some((s) => s.id === sid), false,
        '删除 IPC pending 窗口内列表回包复活了会话行（P2-1 本体）');
      assert.strictEqual(st.knownSessionIds[sid], undefined, 'pending 窗口列表回包播种了已删 id 的已见集合');
      // 旧概览用窗口内快照对账：删除标记须仍在，三类状态零复活。
      st.applyRunningOverview([{
        sessionId: sid, startedAt: Date.now() - 1000, generation: 1, serverNow: Date.now(),
        backgroundResiding: true, backgroundActiveTaskIds: ['tkPending'], backgroundableToolUseIds: ['tuPending'],
      }], inWindowSeq);
      assert.strictEqual(st.backgroundResidingBySession[sid] ?? false, false, 'pending 窗口列表回包清标记后旧概览复活驻留态');
      assert.strictEqual(st.runningSessions.includes(sid), false, 'pending 窗口列表回包清标记后旧概览点亮前台黄灯');
      assert.strictEqual(st.backgroundTasks[sid], undefined, 'pending 窗口列表回包清标记后旧概览回填任务卡');
      assert.strictEqual(st.backgroundResidencyTaskCounts[sid] ?? 0, 0, 'pending 窗口列表回包清标记后旧概览回填驻留任务计数');

      // ③ 删除成功（committed）：此后旧概览仍不得复活（删除标记保持）。
      resolveDelete!();
      await deleting;
      st.applyRunningOverview([{
        sessionId: sid, startedAt: Date.now() - 1000, generation: 1, serverNow: Date.now(),
        backgroundResiding: true, backgroundActiveTaskIds: ['tkPending'], backgroundableToolUseIds: ['tuPending'],
      }], inWindowSeq);
      assert.strictEqual(st.backgroundResidingBySession[sid] ?? false, false, '删除已提交后旧概览复活驻留态');
      assert.strictEqual(st.runningSessions.includes(sid), false, '删除已提交后旧概览点亮前台黄灯');
      assert.strictEqual(st.backgroundTasks[sid], undefined, '删除已提交后旧概览回填任务卡');

      // ④ 提交后新鲜列表：仍含同 id 但**不是重建**（本窗口只返回旧行，无法区分）——
      //    修复选项允许「仅接受删除完成后发起且通过代际检验的列表确认同 ID 重建」：
      //    此列表在删除完成后发起，代际检验通过，按兼容语义解除标记。
      const afterCommit = st.loadSessions();
      assert.strictEqual(listCalls, 2, '夹具须捕获提交后列表请求');
      listResolvers[1]([{ id: keep } as never, { id: sid } as never]);
      await afterCommit;
      assert.strictEqual(st.sessions.some((s) => s.id === sid), true, '提交后新鲜列表未纳入同 id');
      st.applyRunningOverview([{
        sessionId: sid, startedAt: Date.now() - 1000, generation: 1, serverNow: Date.now(),
        backgroundResiding: true, backgroundActiveTaskIds: ['tkNew'], backgroundableToolUseIds: [],
      }]);
      assert.strictEqual(st.backgroundResidingBySession[sid], true, '提交后新鲜列表未解除删除标记（重建正例丢失）');
      assert.strictEqual(st.runningSessions.includes(sid), true, '提交后新鲜列表解除标记后概览未置前台运行');

      // ⑤ 失败回滚：对另一会话重演 pending 列表回包，删除 IPC 失败须恢复列表/终态语义，
      //    且不因失败把「删除标记」误当成永久拒收（列表回滚行仍可被后续刷新解除）。
      const sid2 = 'r42-rollback';
      st.sessions = [{ id: sid2 } as never, { id: keep } as never];
      const deleting2 = st.deleteSession(sid2);
      assert.ok(rejectDelete, '夹具须捕获第二次删除 IPC reject');
      const duringDelete2 = st.loadSessions();
      assert.strictEqual(listCalls, 3, '夹具须捕获回滚用例 pending 列表请求');
      listResolvers[2]([{ id: sid2 } as never, { id: keep } as never]);
      await duringDelete2;
      assert.strictEqual(st.sessions.some((s) => s.id === sid2), false, '回滚用例 pending 回包提前复活了列表行');
      rejectDelete!(new Error('删除失败'));
      await deleting2;
      assert.strictEqual(st.sessions.some((s) => s.id === sid2), true, '删除失败后未按原语义回滚列表');
      assert.match(String(st.error), /删除失败/, '删除失败未写入错误提示');
      // 回滚后新鲜列表须能正常解除标记（失败不留下永久拒收）。
      const rollbackRefresh = st.loadSessions();
      listResolvers[3]([{ id: sid2 } as never, { id: keep } as never]);
      await rollbackRefresh;
      st.applyRunningOverview([{
        sessionId: sid2, startedAt: Date.now() - 1000, generation: 1, serverNow: Date.now(),
        backgroundResiding: true, backgroundActiveTaskIds: ['tkRb'], backgroundableToolUseIds: [],
      }]);
      assert.strictEqual(st.backgroundResidingBySession[sid2], true, '删除失败回滚后列表未解除标记（永久拒收回归）');
    } finally {
      if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window;
      else (globalThis as { window?: unknown }).window = prevWindow;
      // 放行任何未消费的 resolver，防悬挂 Promise 保活进程。
      resolveDelete?.();
      rejectDelete?.(new Error('teardown'));
      for (const resolve of listResolvers) resolve([{ id: keep } as never]);
    }
  });

  // ── R1-F-A4-04 / lineage-P3-1（round-002）：停止计时器请求归属与卸载守卫 ──
  await check('R1-F-A4-04 迟回旧单停不得清掉新请求句柄/禁用态（假计时器 + deferred IPC）', async () => {
    setActivePinia(createPinia());
    const st = useSessionStore();
    const sid = 'fa404-s1';
    st.activeSession = { id: sid } as never;
    st.backgroundTasks = {
      [sid]: { t: { taskId: 't', startedAt: Date.now() - 1000 } as never },
    } as never;
    const resolvers: Array<() => void> = [];
    // deferred IPC：每次调用登记一个 resolver，按到达顺序可独立放行。
    // 用结构化失败 { ok:false } 而非 reject，避免用例外未消费的 rejection 触发 unhandledRejection 保活。
    const h = mountBarWithFakeTimers(() => new Promise((resolve) => { resolvers.push(() => resolve({ ok: false, message: '停止失败' })); }));
    try {
      const tick = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };
      const key = `${sid}:t`;

      // ① 第一请求在飞，10s 兜底句柄入表。
      void h.state.handleStopTask('t');
      await tick();
      assert.equal(h.state.stoppingTaskKeys.has(key), true, '夹具须先禁用第一请求');
      assert.equal(h.timers.size, 1, '夹具须先武装 10s 兜底定时器');
      const timer1 = [...h.timers.keys()][0];

      // ② 10s 回调放开重试（一次性），第二请求持有新的句柄 2。
      h.setPhase('10s fallback opened retry');
      h.timers.get(timer1)!.cb();
      h.timers.delete(timer1); // 真实定时器触发后不再活跃，模拟调度器退役句柄
      await tick();
      assert.equal(h.state.stoppingTaskKeys.has(key), false, '10s 兜底回调须放开重试');
      void h.state.handleStopTask('t');
      await tick();
      const timer2 = Math.max(...h.timers.keys());
      assert.notEqual(timer2, timer1, '第二请求须持新句柄');
      assert.equal(h.state.stoppingTaskKeys.has(key), true, '夹具须先禁用第二请求');

      // ③ 第一请求迟回（error）触发 finally：绝不能清掉第二请求的句柄或复位禁用态。
      h.setPhase('attempt1 late finally');
      assert.equal(resolvers.length, 2, '夹具须有两个在飞请求');
      resolvers[0]();
      await tick();
      const clearedLate = h.log.filter((e) => e.op === 'clear' && e.at === 'attempt1 late finally').map((e) => e.id);
      assert.deepEqual(clearedLate, [],
        `迟回旧请求的 finally 清掉了新请求句柄（F-A4-04 本体，cleared=${JSON.stringify(clearedLate)}）`);
      assert.equal(h.timers.has(timer2), true, '第二请求 10s 句柄被旧请求 finally 清掉');
      assert.equal(h.state.stoppingTaskKeys.has(key), true, '旧请求迟回复位了第二请求禁用态（按钮可重复点）');

      // ④ 第二请求终结：此时才允许清自己句柄并放开禁用态（可靠性正对照）。
      h.setPhase('attempt2 finally');
      resolvers[1]();
      await tick();
      assert.equal(h.timers.has(timer2), false, '第二请求 finally 未清自己句柄');
      assert.equal(h.state.stoppingTaskKeys.has(key), false, '第二请求终态未放开禁用态');
    } finally {
      h.app.unmount();
      for (const resolve of resolvers) resolve(); // 放行任何残留 IPC，防悬挂
    }
  });

  await check('R1-F-A4-04（B3 同步）「全部停止」机制已退场 + 唯一归属点卸载后在飞单停续体零新增定时器（lineage-P3-1）', async () => {
    // B3（2026-12-10）：批量「全部停止」随 BackgroundTaskBar 整文件删除而彻底退场——原
    // handleStopAll 续体测试对象不存在。保留 lineage-P3-1 的实质不变量（卸载后任何在飞停止
    // 续体不得重新武装定时器），改由唯一归属点 TaskQueuePanel 的单停链承载。
    const st = useSessionStore();
    assert.equal(typeof (st as unknown as Record<string, unknown>).handleStopAll, 'undefined', 'session-store 不应存在 handleStopAll（批量停止已退场）');
    setActivePinia(createPinia());
    const st2 = useSessionStore();
    const sid = 'fa404-bulk';
    st2.activeSession = { id: sid } as never;
    st2.backgroundTasks = {
      [sid]: {
        t1: { taskId: 't1', startedAt: Date.now() - 1000 } as never,
        t2: { taskId: 't2', startedAt: Date.now() - 1000 } as never,
      },
    } as never;
    const resolvers: Array<() => void> = [];
    const h = mountBarWithFakeTimers(() => new Promise((resolve) => { resolvers.push(() => resolve({ ok: false, message: '停止失败' })); }));
    try {
      const tick = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };

      // 两条单停各自武装 10s 兜底（同一组件实例、不同 key）。
      void h.state.handleStopTask('t1');
      void h.state.handleStopTask('t2');
      await tick();
      assert.equal(resolvers.length, 2, '夹具须发出两条单停 IPC');
      assert.equal(h.timers.size, 2, '夹具须为两条单停各武装 10s 兜底');

      // 卸载时 onUnmounted 清全部 stoppingTimers——之后迟回续体不得重新武装。
      h.setPhase('unmount');
      h.app.unmount();
      assert.equal(h.timers.size, 0, '卸载后仍残留活跃定时器（onUnmounted 未清）');
      const setsBefore = h.log.filter((e) => e.op === 'set').length;

      h.setPhase('after-unmount IPC settles');
      for (const resolve of resolvers) resolve();
      await tick();
      const setsAfter = h.log.filter((e) => e.op === 'set').length;
      assert.equal(setsAfter, setsBefore,
        `卸载后在飞续体重新武装了定时器（lineage-P3-1 本体，新增 ${setsAfter - setsBefore} 个：${JSON.stringify(h.log.filter((e) => e.op === 'set' && e.at === 'after-unmount IPC settles'))}）`);
      assert.equal(h.timers.size, 0, '卸载后仍有活跃定时器');
    } finally {
      h.app.unmount();
      for (const resolve of resolvers) resolve();
    }
  });
}

main()
  .then(() => {
    // M-2：真实挂载加载器统一卸载（清 useNow interval / 生命周期观察者，零宿主保活）。
    // 卸载期 use-dialog-shell 的 beforeUnmount 读 window.addEventListener——用例已还原
    // globalThis.window，此处临时补最小 stub，卸载后还原（仅测试宿主，不触碰真实配置）。
    const prevWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = { addEventListener() {}, removeEventListener() {} };
    try {
      for (const loader of mountedSfcLoaders) loader.unmount();
    } finally {
      if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window;
      else (globalThis as { window?: unknown }).window = prevWindow;
    }
    console.log(`\n结果：${passCount} 通过 / ${failCount} 失败`);
    if (failCount > 0) console.log(failures.join('\n'));
    process.exitCode = failCount === 0 ? 0 : 1;
  })
  .catch((e) => {
    console.error('runner error:', e);
    process.exitCode = 1;
  });
