// tdd-bg-subagent-ux-frontend-verify.ts
// 2026-12-10 后台子任务交互重构增量前端契约卷：B3（停止按钮权限收口 + 输入框上方极简单行分类
// 提示）+ B4（主对话流去噪 + 实时终态融合 + 长图导出一致）。
//
// 用例正本 = docs/plans/2026-12-10-bg-subagent-ux-adjust-and-r2-fix/02-test-cases.md §B3/§B4
// （B3-01~B3-12、B3-14、B3-15 共 14 条；B3-13 落后端卷 tdd-bg-subagent-backend-r2-verify.ts；
//  B4-01~B4-11 共 11 条本卷），禁止删减/合并/弱化；行为规范 = 同目录 00-behavior-spec.md
// §B3/§B4；实现 = 01-impl-design.md §2.3/§2.4。
//
// 机制（与 tdd-a4 卷同纪律）：node:assert / check() 计数；不启动 Electron、不 import Electron。
// 四类断言面：
//   ① 纯函数行为直测（subagent-groups.countRunningBackgroundByKind / formatBackgroundRunningHint；
//      B4：groupMessagesForRender 切界 / mergeBackgroundTaskOutcome 终态融合 / MessageList
//      interruptedFinalTextIds + taskOutcomesByToolUseId 提取体 new Function 求值）；
//   ② 真实组件 SSR 渲染（@vue/compiler-sfc compileScript inlineTemplate SSR + renderToString，
//      观测 TurnTimer / ToolCallBlock 的真实模板产物——不读源码字符串猜渲染）；
//   ③ 真实组件真实挂载 + 可控假时钟（TaskQueuePanel 的 handleStopTask 10s 兜底/终态解禁；
//      setInterval 全部桩掉，setTimeout 由用例手动打点，严禁真实 10s sleep）；
//   ④ B4 导出测量口径（export-runner/ExportPage 接线 + groupMessagesForRender 项数=DOM 项数
//      纯逻辑等价——真窗长图导出 E2E 由 B6 统一补）。
// 外加源码结构钉（BackgroundTaskBar 已删、ChatPage 挂载移除、ToolCallBlock 零停止钮、
// MessageBubble 零 .bubble-task-notif 等）。
//
// 运行：node node_modules/tsx/dist/cli.mjs scripts/tdd-bg-subagent-ux-frontend-verify.ts
import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// Pinia 顶部静态导入（与 tdd-a4 / tdd-task-subagent-hold-stop 同纪律：动态 import('pinia')
// 会与 session-store 静态导入的 pinia 实例分裂，setActivePinia 不生效）。
import { createPinia, setActivePinia } from 'pinia';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const exists = (rel: string): boolean => fs.existsSync(path.join(ROOT, rel));

// 共享纯逻辑（RED 阶段若未实施 → 模块装载/具名导出缺失，用例如实红）。
import * as subagentGroups from '../src/renderer/utils/subagent-groups';
import { aggregateSubAgentGroups, computeSubAgentTurnBoundary } from '../src/renderer/utils/subagent-groups';
import { mergeBackgroundTaskOutcomes } from '../src/shared/task-notification';
import { resolveComposerSlotAction, getAbortTitleText, getAbortHintText } from '../src/shared/composer-ui';
import { IPC_CHANNELS } from '../src/shared/constants';
// B4（2026-12-10 主对话流去噪）：分组切界/终态融合/导出项数口径的共享纯逻辑与类型。
import { groupMessagesForRender } from '../src/renderer/utils/group-messages';
import * as taskNotification from '../src/shared/task-notification';
import { computeStreamDedupStartIndex } from '../src/shared/turn-boundary';
// R3-P1-02（round-003 F4）：B6-08 改测真实对账薄函数（不再以中文注释正则凑绿）。
import { reconcileRunningOverviewAndSnapshot } from '../src/renderer/web/web-bridge';
import type { RenderableMessage } from '../src/shared/types/export-image';
import type { Message } from '../src/shared/types/session';

const nodeRequire = createRequire(import.meta.url);

let pass = 0;
let fail = 0;
const failedNames: string[] = [];
async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  try {
    await fn();
    pass += 1;
    console.log(`  ✅ ${name}`);
  } catch (e) {
    fail += 1;
    failedNames.push(name);
    console.log(`  ❌ ${name} — ${(e as Error).message}`);
  }
}

// ── 组件装载器 A：真实 SSR 渲染（模板真实产物，非源码字符串猜测）──────────────────────
// compileScript({ inlineTemplate: true, templateOptions: { ssr: true } }) 产出带 SSR render 的
// 组件对象；TS 转 CJS 后在 vm 沙箱执行（相对 import 指回真实 .ts 模块，.vue 子组件给空壳）。
interface SsrLoader {
  component: Record<string, unknown>;
  mount(props?: Record<string, unknown>): Promise<string>;
}
// .vue 子组件桩：渲染一个带文件名的标记节点（`data-sfc-stub="X.vue"`），使「子组件是否被渲染」
// 可在 SSR 产物中被计数观测（空壳 render 会让所有子组件都不可见，正/负对照均失效）。
const sfcStubCache = new Map<string, unknown>();
function stubForVueFile(spec: string): unknown {
  const name = path.basename(spec);
  if (!sfcStubCache.has(name)) {
    const Vue = nodeRequire('vue') as { h: (t: string, p: Record<string, unknown>) => unknown };
    sfcStubCache.set(name, {
      name: `Stub_${name.replace(/\.vue$/, '')}`,
      props: { targetKey: { type: String, default: '' }, stopping: { type: Boolean, default: false }, label: { type: String, default: '' } },
      render(): unknown { return Vue.h('span', { 'data-sfc-stub': name }); },
    });
  }
  return sfcStubCache.get(name);
}
function loadSfcForSsr(relPath: string): SsrLoader {
  const compilerSfc = nodeRequire('@vue/compiler-sfc') as typeof import('@vue/compiler-sfc');
  const ts = nodeRequire('typescript') as typeof import('typescript');
  const Vue = nodeRequire('vue') as typeof import('vue');
  const { renderToString } = nodeRequire('vue/server-renderer') as typeof import('vue/server-renderer');
  const abs = path.join(ROOT, relPath);
  const { descriptor } = compilerSfc.parse(fs.readFileSync(abs, 'utf8'), { filename: abs });
  assert.ok(descriptor.scriptSetup, `${relPath} 缺 <script setup>`);
  const compiled = compilerSfc.compileScript(descriptor, {
    id: 'tdd-b3-ssr', inlineTemplate: true, templateOptions: { ssr: true },
  });
  const cjs = ts.transpileModule(compiled.content, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const mod: { exports: Record<string, unknown> } = { exports: {} };
  const resolveRel = (spec: string): string => {
    const base = path.resolve(path.dirname(abs), spec);
    for (const cand of [base + '.ts', base + '.js', base]) {
      if (fs.existsSync(cand)) return cand;
    }
    return base + '.ts';
  };
  const sandboxRequire = (spec: string): unknown => {
    if (spec === 'vue') return Vue;
    if (spec === 'vue/server-renderer') return nodeRequire('vue/server-renderer');
    if (spec === 'pinia') return nodeRequire('pinia');
    if (spec === 'vue-draggable-plus') return { VueDraggable: { render: () => null } };
    if (spec.endsWith('.vue')) return stubForVueFile(spec);
    if (spec.startsWith('.')) return nodeRequire(resolveRel(spec));
    return nodeRequire(spec);
  };
  vm.runInNewContext(cjs, {
    require: sandboxRequire, module: mod, exports: mod.exports, console,
    setTimeout, clearTimeout, setInterval, clearInterval,
    get window() { return (globalThis as { window?: unknown }).window; },
    get document() { return (globalThis as { document?: unknown }).document; },
  }, { filename: abs + '.cjs' });
  const component = mod.exports.default as Record<string, unknown>;
  return {
    component,
    async mount(props: Record<string, unknown> = {}): Promise<string> {
      const app = (Vue as unknown as { createSSRApp: (c: unknown, p?: unknown) => unknown })
        .createSSRApp(component, props) as { use(p: unknown): void };
      app.use(nodeRequire('pinia').getActivePinia());
      return await (renderToString as unknown as (a: unknown) => Promise<string>)(app);
    },
  };
}

// ── 组件装载器 A2：SSR 真实模板 + 受控「用户已展开历史抽屉/目标组」初始态 ─────────────────
// 备忘-2①（round-001 R3-P3-06）：SSR 挂载不会跑 watch（focus 跳转只在真实挂载后触发），
// 故此处只把「用户点击展开抽屉 + 展开目标组」的初始 ref 值前置（等价于 focusSubAgent 跳转
// 已把 subAgentHistoryCollapsed 置 false / expandedGroups 含目标 id），其余模板/逻辑一律走
// 真实编译产物。两处插桩均带计数=1 守卫：生产初值形态漂移即抛，绝不静默凑绿。
function loadSfcForSsrWithExpandedHistory(relPath: string, groupId: string): SsrLoader {
  const compilerSfc = nodeRequire('@vue/compiler-sfc') as typeof import('@vue/compiler-sfc');
  const ts = nodeRequire('typescript') as typeof import('typescript');
  const Vue = nodeRequire('vue') as typeof import('vue');
  const { renderToString } = nodeRequire('vue/server-renderer') as typeof import('vue/server-renderer');
  const abs = path.join(ROOT, relPath);
  const { descriptor } = compilerSfc.parse(fs.readFileSync(abs, 'utf8'), { filename: abs });
  assert.ok(descriptor.scriptSetup, `${relPath} 缺 <script setup>`);
  const compiled0 = compilerSfc.compileScript(descriptor, {
    id: 'tdd-memo2-ssr', inlineTemplate: true, templateOptions: { ssr: true },
  }).content;
  const drawerAnchor = 'const subAgentHistoryCollapsed = ref(true);';
  const groupAnchor = 'const expandedGroups = ref<Set<string>>(new Set());';
  const countOf = (s: string, needle: string): number => s.split(needle).length - 1;
  assert.equal(countOf(compiled0, drawerAnchor), 1, '历史抽屉初值锚点漂移（插桩前提失效，拒绝凑绿）');
  assert.equal(countOf(compiled0, groupAnchor), 1, '展开组初值锚点漂移（插桩前提失效，拒绝凑绿）');
  const compiled = compiled0
    .replace(drawerAnchor, 'const subAgentHistoryCollapsed = ref(false);')
    .replace(groupAnchor, `const expandedGroups = ref<Set<string>>(new Set([${JSON.stringify(groupId)}]));`);
  const cjs = ts.transpileModule(compiled, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const mod: { exports: Record<string, unknown> } = { exports: {} };
  const resolveRel = (spec: string): string => {
    const base = path.resolve(path.dirname(abs), spec);
    for (const cand of [base + '.ts', base + '.js', base]) {
      if (fs.existsSync(cand)) return cand;
    }
    return base + '.ts';
  };
  const sandboxRequire = (spec: string): unknown => {
    if (spec === 'vue') return Vue;
    if (spec === 'vue/server-renderer') return nodeRequire('vue/server-renderer');
    if (spec === 'pinia') return nodeRequire('pinia');
    if (spec === 'vue-draggable-plus') return { VueDraggable: { render: () => null } };
    if (spec.endsWith('.vue')) return stubForVueFile(spec);
    if (spec.startsWith('.')) return nodeRequire(resolveRel(spec));
    return nodeRequire(spec);
  };
  vm.runInNewContext(cjs, {
    require: sandboxRequire, module: mod, exports: mod.exports, console,
    setTimeout, clearTimeout, setInterval, clearInterval,
    get window() { return (globalThis as { window?: unknown }).window; },
    get document() { return (globalThis as { document?: unknown }).document; },
  }, { filename: abs + '.memo2-ssr.cjs' });
  const component = mod.exports.default as Record<string, unknown>;
  return {
    component,
    async mount(props: Record<string, unknown> = {}): Promise<string> {
      const app = (Vue as unknown as { createSSRApp: (c: unknown, p?: unknown) => unknown })
        .createSSRApp(component, props) as { use(p: unknown): void };
      app.use(nodeRequire('pinia').getActivePinia());
      return await (renderToString as unknown as (a: unknown) => Promise<string>)(app);
    },
  };
}

// ── 组件装载器 B：真实挂载 + 可控假时钟（TaskQueuePanel 单停状态机）──────────────────────
// 与 tdd-a4 mountBarWithFakeTimers 同形态：@vue/compiler-sfc 现编译 + 自定义无 DOM renderer
// 真实挂载（setup/生命周期实跑）；setTimeout 换成可控打点（用例手动触发），setInterval 桩掉
// （useNow 100ms 心跳不参与本卷断言，避免宿主 interval 保活进程）。
interface FakeTimer { cb: () => void; ms?: number }
interface PanelHarness {
  app: { unmount(): void };
  state: Record<string, any>;
  timers: Map<number, FakeTimer>;
  fire(id: number): void;
  newError(message: string): Error; // 组件同 vm realm 的 Error（供 instanceof 断言用例）
}
// stopRunningTask 桩由 withDomStubs 注入 globalThis.window（本装载器只负责真实挂载 + 假时钟）。
function mountPanelWithFakeTimers(): PanelHarness {
  const compilerSfc = nodeRequire('@vue/compiler-sfc') as typeof import('@vue/compiler-sfc');
  const ts = nodeRequire('typescript') as typeof import('typescript');
  const { createRenderer, h } = nodeRequire('vue') as typeof import('vue');
  const abs = path.join(ROOT, 'src/renderer/components/task/TaskQueuePanel.vue');
  const { descriptor } = compilerSfc.parse(fs.readFileSync(abs, 'utf8'), { filename: abs });
  const compiled = compilerSfc.compileScript(descriptor, { id: 'tdd-b3-panel' });
  const cjs = ts.transpileModule(compiled.content, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const timers = new Map<number, FakeTimer>();
  let nextId = 1;
  const resolveRel = (spec: string): string => {
    const base = path.resolve(path.dirname(abs), spec);
    for (const cand of [base + '.ts', base + '.js', base]) {
      if (fs.existsSync(cand)) return cand;
    }
    return base + '.ts';
  };
  const sandboxRequire = (spec: string): unknown => {
    if (spec === 'vue') return nodeRequire('vue');
    if (spec === 'pinia') return nodeRequire('pinia');
    if (spec === 'vue-draggable-plus') return { VueDraggable: { render: () => null } };
    if (spec.endsWith('.vue')) return { render: () => null };
    if (spec.startsWith('.')) return nodeRequire(resolveRel(spec));
    return nodeRequire(spec);
  };
  const mod: { exports: Record<string, unknown> } = { exports: {} };
  // 组件代码在此 vm 上下文编译执行；同上下文的 Error 构造器供异常分支用例造同 realm 的 Error，
  // 避免宿主 new Error() 跨 realm instanceof 失配（假阴性）。
  const sandboxCtx = vm.createContext({
    require: sandboxRequire, module: mod, exports: mod.exports, console,
    setTimeout: (cb: () => void, ms?: number): number => {
      const id = nextId += 1;
      timers.set(id, { cb, ms });
      return id;
    },
    clearTimeout: (id: number): void => { timers.delete(id); },
    setInterval: (): number => (nextId += 1),
    clearInterval: (): void => { /* no-op */ },
    get window() { return (globalThis as { window?: unknown }).window; },
    get document() { return (globalThis as { document?: unknown }).document; },
  });
  vm.runInContext(cjs, sandboxCtx, { filename: abs + '.cjs' });
  const ErrorCtor = vm.runInContext('Error', sandboxCtx) as new (m: string) => Error;
  const Component = mod.exports.default as { setup: (p: Record<string, unknown>, ctx: unknown) => Record<string, unknown> };
  const nodeOps = {
    insert(): void {}, remove(): void {}, createElement: (tag: string) => ({ tag }),
    createText: (text: string) => ({ text }), createComment: (text: string) => ({ text }),
    setText(): void {}, setElementText(): void {}, parentNode() { return null; },
    nextSibling() { return null; }, querySelector() { return null; }, setScopeId(): void {},
    cloneNode: (n: unknown) => n, insertStaticContent: () => [null, null],
  };
  const renderer = createRenderer(nodeOps as never);
  let state: Record<string, any> = {};
  const Wrapped = {
    setup(props: Record<string, unknown>, ctx: unknown) {
      state = Component.setup(props, ctx) as Record<string, any>;
      return state;
    },
    render: () => null,
  };
  const app = renderer.createApp({ render: () => h(Wrapped as never) } as never);
  app.use(nodeRequire('pinia').getActivePinia());
  app.mount({ tag: 'root' } as never);
  return {
    app,
    get state() { return state; },
    timers,
    newError(message: string): Error { return new ErrorCtor(message); },
    fire(id: number): void {
      const t = timers.get(id);
      assert.ok(t, `假时钟无 id=${id} 的已武装定时器`);
      timers.delete(id);
      t!.cb();
    },
  };
}

// 微任务排空（await 链：IPC promise → try/finally），零真实计时依赖。
async function flush(times = 6): Promise<void> {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
}

const liveWindowStub = (stopRunningTask: (sid: string, tid: string) => Promise<unknown>): Record<string, unknown> => ({
  addEventListener(): void {}, removeEventListener(): void {},
  innerWidth: 1280, innerHeight: 800,
  claudeLink: {
    stopRunningTask,
    getQueueOverview: async () => ({ tasks: [], executed: [], state: { sessionId: '', status: 'standby', standbyReason: null, countdownRemaining: 0, currentTaskId: null } }),
    listChanges: async () => ({ ok: true, files: [], baselineRef: '' }),
  },
});

/** 在注入 window/document 替身的作用域内执行（用后恢复，防污染后续用例）。 */
async function withDomStubs<T>(stopImpl: (sid: string, tid: string) => Promise<unknown>, fn: () => Promise<T>): Promise<T> {
  const g = globalThis as { window?: unknown; document?: unknown };
  const prevWindow = g.window;
  const prevDocument = g.document;
  g.window = liveWindowStub(stopImpl);
  g.document = { addEventListener(): void {}, removeEventListener(): void {} };
  try {
    return await fn();
  } finally {
    g.window = prevWindow;
    g.document = prevDocument;
  }
}

type TaskRow = { taskId: string; taskType?: string; status?: string; startedAt?: number; toolUseId?: string; description?: string };
const task = (taskId: string, taskType: string, extra: Partial<TaskRow> = {}): TaskRow => ({ taskId, taskType, startedAt: Date.now() - 1000, ...extra });

async function main(): Promise<void> {
  // ── §1 分类文案纯函数（B3-01/02/03/09/10 的行为内核）────────────────────────────
  console.log('\n=== §1 分类文案纯函数 countRunningBackgroundByKind / formatBackgroundRunningHint ===');

  const countFn = (subagentGroups as unknown as Record<string, unknown>).countRunningBackgroundByKind as
    | ((tasks: ReadonlyArray<{ taskType?: string; status?: string }>) => { subAgentCount: number; bgTaskCount: number })
    | undefined;
  const hintFn = (subagentGroups as unknown as Record<string, unknown>).formatBackgroundRunningHint as
    | ((s: number, b: number, n: number) => string | null)
    | undefined;

  await check('B3-01 仅运行后台子 Agent（local_agent + remote_agent 各 1）→ 精确「后台运行中 · 2 个子 Agent」（分类计数 + 互斥文案）', () => {
    assert.equal(typeof countFn, 'function', 'subagent-groups 缺导出 countRunningBackgroundByKind（分类计数未实施）');
    assert.equal(typeof hintFn, 'function', 'subagent-groups 缺导出 formatBackgroundRunningHint（文案格式化未实施）');
    const counts = countFn!([task('t1', 'local_agent'), task('t2', 'remote_agent')]);
    assert.deepEqual(counts, { subAgentCount: 2, bgTaskCount: 0 }, 'local_agent/remote_agent 须计入子 Agent 类');
    assert.equal(hintFn!(counts.subAgentCount, counts.bgTaskCount, 2), '后台运行中 · 2 个子 Agent');
  });

  await check('B3-02 仅运行 3 个顶层非 Agent 后台任务（local_bash/Monitor）→ 精确「后台运行中 · 3 个后台任务」', () => {
    assert.equal(typeof countFn, 'function', 'subagent-groups 缺导出 countRunningBackgroundByKind');
    assert.equal(typeof hintFn, 'function', 'subagent-groups 缺导出 formatBackgroundRunningHint');
    const counts = countFn!([task('b1', 'local_bash'), task('b2', 'local_bash'), task('b3', 'monitor')]);
    assert.deepEqual(counts, { subAgentCount: 0, bgTaskCount: 3 }, '非 Agent 类任务须全部计入后台任务（含未知 taskType 兜底）');
    assert.equal(hintFn!(counts.subAgentCount, counts.bgTaskCount, 3), '后台运行中 · 3 个后台任务');
  });

  await check('B3-03 两类并存（2 子 Agent + 1 local_bash）→ 精确「后台运行中 · 2 个子 Agent · 1 个后台任务」（双段分类）', () => {
    assert.equal(typeof countFn, 'function', 'subagent-groups 缺导出 countRunningBackgroundByKind');
    assert.equal(typeof hintFn, 'function', 'subagent-groups 缺导出 formatBackgroundRunningHint');
    const counts = countFn!([task('a1', 'local_agent'), task('a2', 'remote_agent'), task('b1', 'local_bash')]);
    assert.deepEqual(counts, { subAgentCount: 2, bgTaskCount: 1 });
    assert.equal(hintFn!(counts.subAgentCount, counts.bgTaskCount, 3), '后台运行中 · 2 个子 Agent · 1 个后台任务');
  });

  await check('B3-09 残差驻留态（S=0,B=0,N=2）→ 精确「后台运行中 · 2 个任务」，绝不显示 0/空白', () => {
    assert.equal(typeof hintFn, 'function', 'subagent-groups 缺导出 formatBackgroundRunningHint（残差兜底分支未实施）');
    assert.equal(hintFn!(0, 0, 2), '后台运行中 · 2 个任务');
    assert.equal(hintFn!(0, 0, 1), '后台运行中 · 1 个任务');
    // 边界：S/B 计数为负/NaN 时归零，不产出「-1 个子 Agent」脏文案。
    assert.equal(hintFn!(-3, -1, 2), '后台运行中 · 2 个任务', '负计数须钳制为 0 后走残差兜底');
    assert.equal(hintFn!(Number.NaN, 0, 0), null, 'NaN 计数须钳制为 0 后走 null 分支');
    // R3-P3-05（round-003）：NaN 传 S 位且 B 位非零——旧实现 Math.floor(NaN)=NaN 穿透后错返 null，
    // 修复后钳 0 走「仅后台任务」分支，绝不吞掉真实的后台任务运行文案。
    assert.equal(hintFn!(Number.NaN, 2, 0), '后台运行中 · 2 个后台任务', 'S=NaN 且 B=2 须钳 0 后报后台任务数（R3-P3-05 必红）');
  });

  await check('B3-10 全部计数归零（S=0,B=0,N=0）→ 文案为 null（提示条消失，回落既有耗时/隐藏）', () => {
    assert.equal(typeof hintFn, 'function', 'subagent-groups 缺导出 formatBackgroundRunningHint');
    assert.equal(hintFn!(0, 0, 0), null, '全零须返回 null（否则残留「后台运行中 · 0 个任务」）');
    assert.equal(hintFn!(0, 0, -2), null, '负残差须钳制为 0 后返回 null');
    // 已终态卡不得计入运行中计数（countRunningBackgroundByKind 复用 !status 口径）。
    assert.equal(typeof countFn, 'function', 'subagent-groups 缺导出 countRunningBackgroundByKind');
    const counts = countFn!([
      task('done', 'local_agent', { status: 'completed' }),
      task('stopped', 'local_bash', { status: 'stopped' }),
      task('failed', 'local_bash', { status: 'failed' }),
    ]);
    assert.deepEqual(counts, { subAgentCount: 0, bgTaskCount: 0 }, '已终态/归档卡被误计入运行中计数（B3-10 回归面）');
  });

  // ── §2 TurnTimer 真实渲染（B3-01/02/03/07/09/10/15）──────────────────────────────
  console.log('\n=== §2 TurnTimer 真实 SSR 渲染：极简单行分类提示（role=status 单行，零按钮/零链接）===');

  const turnTimer = loadSfcForSsr('src/renderer/components/chat/TurnTimer.vue');
  const { useSessionStore } = nodeRequire(path.join(ROOT, 'src/renderer/stores/session-store.ts')) as {
    useSessionStore: () => Record<string, any>;
  };

  /** 建立干净 store：单活动会话 + 给定后台桶 + 驻留计数 + 上轮耗时。 */
  function primeStore(opts: {
    sid?: string;
    tasks?: Record<string, TaskRow>;
    residencyCount?: number;
    residing?: boolean;
    sending?: boolean;
    lastMeta?: { durationMs: number; endedAt: number } | null;
  }): Record<string, any> {
    setActivePinia(createPinia());
    const store = useSessionStore();
    const sid = opts.sid ?? 'b3-s1';
    store.activeSession = { id: sid };
    store.backgroundTasks = { [sid]: opts.tasks ?? {} };
    if (opts.residing || opts.residencyCount != null) {
      store.backgroundResidingBySession = { [sid]: opts.residing === true };
      store.backgroundResidencyTaskCounts = { [sid]: opts.residencyCount ?? 0 };
    }
    if (opts.sending) store.runningSessions = [sid];
    store.lastTurnMeta = opts.lastMeta ? { [sid]: opts.lastMeta } : {};
    return store;
  }

  const hintOf = (html: string): string | null => {
    const m = /data-testid="turn-timer-bg-hint"[^>]*>([\s\S]*?)<\/div>/.exec(html);
    if (!m) return null;
    return m[1].replace(/<[^>]+>/g, '').trim();
  };

  await check('B3-01（渲染）输入框上方单行状态条精确显示「后台运行中 · 2 个子 Agent」，区域内零任务明细/零链接/零停止按钮', async () => {
    primeStore({ tasks: { t1: task('t1', 'local_agent'), t2: task('t2', 'remote_agent') } });
    const html = await turnTimer.mount();
    assert.equal(hintOf(html), '后台运行中 · 2 个子 Agent', `渲染文案不符：${hintOf(html) ?? '<无提示条>'}`);
    const hintSeg = /data-testid="turn-timer-bg-hint"[\s\S]*?<\/div>\s*<\/div>/.exec(html)?.[0] ?? '';
    assert.ok(!/<button\b/.test(hintSeg), '状态条内不得渲染任何按钮（停止/全部停止均已移除）');
    assert.ok(!/<a\b/.test(hintSeg), '状态条内不得渲染任何链接（旧蓝字任务列表已移除）');
    assert.ok(!/bg-task-bar|bg-task-stop-all|background-task-bar/.test(html), '输入框上方残留旧后台任务条节点');
  });

  await check('B3-02（渲染）单行状态条精确显示「后台运行中 · 3 个后台任务」', async () => {
    primeStore({ tasks: { b1: task('b1', 'local_bash'), b2: task('b2', 'local_bash'), b3: task('b3', 'monitor') } });
    const html = await turnTimer.mount();
    assert.equal(hintOf(html), '后台运行中 · 3 个后台任务', `渲染文案不符：${hintOf(html) ?? '<无提示条>'}`);
  });

  await check('B3-03（渲染）单行状态条精确显示「后台运行中 · 2 个子 Agent · 1 个后台任务」', async () => {
    primeStore({ tasks: { a1: task('a1', 'local_agent'), a2: task('a2', 'remote_agent'), b1: task('b1', 'local_bash') } });
    const html = await turnTimer.mount();
    assert.equal(hintOf(html), '后台运行中 · 2 个子 Agent · 1 个后台任务', `渲染文案不符：${hintOf(html) ?? '<无提示条>'}`);
  });

  await check('B3-07 主 Agent 生成中（sending=true）仅显示「正在回复 + 耗时 + 阶段徽章」，不叠出第二行后台提示', async () => {
    primeStore({
      sending: true,
      tasks: { t1: task('t1', 'local_agent'), t2: task('t2', 'remote_agent') },
    });
    const html = await turnTimer.mount();
    assert.ok(html.includes('正在回复'), '生成中缺「正在回复」行');
    assert.ok(/turn-timer__phase/.test(html), '生成中缺阶段徽章');
    assert.ok(/turn-timer__time/.test(html), '生成中缺耗时');
    assert.equal(hintOf(html), null, 'sending=true 时叠加了第二行后台提示（输入区被撑高）');
    assert.ok(!/后台运行中/.test(html), 'sending=true 时仍渲染「后台运行中」文案');
    assert.equal((html.match(/role="status"/g) ?? []).length, 1, 'sending=true 时 role=status 行数须恰 1（单行）');
  });

  await check('B3-09（渲染）残差驻留态（S=0,B=0,N=2）单行状态条精确显示「后台运行中 · 2 个任务」，不留空不显示 0', async () => {
    primeStore({ tasks: {}, residing: true, residencyCount: 2 });
    const html = await turnTimer.mount();
    assert.equal(hintOf(html), '后台运行中 · 2 个任务', `残差兜底文案不符：${hintOf(html) ?? '<无提示条>'}`);
    assert.ok(!/· 0 个任务/.test(html), '残差态显示了 0');
  });

  await check('B3-10（渲染）后台计数归零：有上轮耗时会话回落完成耗时行、无上轮耗时会话整行隐藏；后台提示绝不残留', async () => {
    // 对照组①：2 条已终态卡 + 上轮耗时 → 显示完成耗时、无「后台运行中」。
    primeStore({
      tasks: { d1: task('d1', 'local_agent', { status: 'completed' }), d2: task('d2', 'local_bash', { status: 'stopped' }) },
      lastMeta: { durationMs: 42_000, endedAt: Date.now() - 1000 },
    });
    const htmlWithMeta = await turnTimer.mount();
    assert.equal(hintOf(htmlWithMeta), null, '已终态卡被误计入运行中（残留后台提示条）');
    assert.ok(!/后台运行中/.test(htmlWithMeta), '计数归零后仍渲染「后台运行中」');
    assert.ok(htmlWithMeta.includes('本次回复'), '有上轮耗时未回落完成耗时行');
    assert.ok(/turn-timer--done/.test(htmlWithMeta), '完成态行缺 turn-timer--done 类');
    // 对照组②：无上轮耗时 → 整行隐藏（根注释节点，零 role=status）。
    primeStore({ tasks: { d1: task('d1', 'local_agent', { status: 'completed' }) }, lastMeta: null });
    const htmlEmpty = await turnTimer.mount();
    assert.equal(hintOf(htmlEmpty), null, '无上轮耗时仍渲染后台提示');
    assert.ok(!/role="status"/.test(htmlEmpty), '无上轮耗时整行未隐藏');
  });

  await check('B3-15 多会话切换严格隔离：会话 A（1 子 Agent + 1 后台任务）↔ 会话 B（无后台任务）切换，提示条随活动会话即时切换/清除', async () => {
    const store = primeStore({
      sid: 'b3-A',
      tasks: { a1: task('a1', 'local_agent'), b1: task('b1', 'local_bash') },
    });
    store.backgroundTasks = {
      'b3-A': { a1: task('a1', 'local_agent'), b1: task('b1', 'local_bash') },
      'b3-B': {},
    };
    const htmlA = await turnTimer.mount();
    assert.equal(hintOf(htmlA), '后台运行中 · 1 个子 Agent · 1 个后台任务', `会话 A 文案不符：${hintOf(htmlA) ?? '<无提示条>'}`);
    // 切到会话 B（无后台任务）→ 提示条立即消失（同一组件实例，reactive store 驱动）。
    store.activeSession = { id: 'b3-B' };
    const htmlB = await turnTimer.mount();
    assert.equal(hintOf(htmlB), null, '切到无后台任务会话 B 后仍残留会话 A 的后台提示（跨会话串话）');
    assert.ok(!/后台运行中/.test(htmlB), '会话 B 仍渲染「后台运行中」');
    // 切回会话 A → 精确恢复 A 的 S/B。
    store.activeSession = { id: 'b3-A' };
    const htmlA2 = await turnTimer.mount();
    assert.equal(hintOf(htmlA2), '后台运行中 · 1 个子 Agent · 1 个后台任务', `切回会话 A 未恢复精确分类文案：${hintOf(htmlA2) ?? '<无提示条>'}`);
  });

  await check('B3-TurnTimer 结构钉：script setup 位于 template 前 + showBackgroundIndicator 原字面 + title 保留「后台运行中」+ 纯 role=status 单行', () => {
    const src = read('src/renderer/components/chat/TurnTimer.vue');
    const scriptIdx = src.indexOf('<script setup');
    const templateIdx = src.indexOf('<template>');
    assert.ok(scriptIdx > -1 && templateIdx > scriptIdx, '<script setup> 须位于 <template> 前');
    // 护栏：tdd-midrun-steer-bg-keepalive-verify.ts:492 的 220 字符窗须原字面命中。
    assert.ok(
      /const showBackgroundIndicator = computed\(\(\) => !sending\.value && activeBackgroundTaskCount\.value > 0\);/.test(src),
      'showBackgroundIndicator 原字面被动（midrun-steer:492 护栏）',
    );
    const indicatorIdx = src.indexOf('showBackgroundIndicator');
    const indicatorSeg = src.slice(indicatorIdx, indicatorIdx + 220);
    assert.ok(/!sending\.value\s*&&\s*activeBackgroundTaskCount\.value\s*>\s*0/.test(indicatorSeg), 'showBackgroundIndicator 220 字符窗内 !sending 门控丢失');
    assert.ok(src.includes('title="后台运行中，主会话空闲可直接发新消息"'), 'title 须精确保留「后台运行中，主会话空闲可直接发新消息」（midrun-steer:489 字面）');
    assert.ok(src.includes('data-testid="turn-timer-bg-hint"'), '缺 data-testid="turn-timer-bg-hint"');
    assert.ok(src.includes('turn-timer--bg'), '缺 .turn-timer--bg 类（既有样式链断裂）');
    assert.ok(src.includes('turn-timer__lead'), '缺 .turn-timer__lead');
    assert.ok(src.includes('turn-timer__bg-dot'), '缺 .turn-timer__bg-dot');
    assert.ok(src.includes('turn-timer__label'), '缺 .turn-timer__label');
    assert.ok(!/showBackgroundFallback/.test(src), 'showBackgroundFallback（runningTasks.length===0 抑制门）须移除');
    // 提示行内零交互元素。
    const bgHintIdx = src.indexOf('data-testid="turn-timer-bg-hint"');
    const bgHintBlock = src.slice(Math.max(0, bgHintIdx - 400), src.indexOf('</div>', src.indexOf('</span>', bgHintIdx)) + 6);
    assert.ok(!/<button\b/.test(bgHintBlock), '后台提示行内不得有按钮');
    assert.ok(!/<a\b/.test(bgHintBlock), '后台提示行内不得有链接');
    // 消费单一来源（R1-M-04 语义保持）。
    assert.ok(src.includes('selectRunningBackgroundTasks'), 'TurnTimer 未消费 selectRunningBackgroundTasks 单一来源');
    assert.ok(src.includes('countRunningBackgroundByKind'), 'TurnTimer 未消费 countRunningBackgroundByKind 分类计数');
    assert.ok(src.includes('formatBackgroundRunningHint'), 'TurnTimer 未消费 formatBackgroundRunningHint 文案格式化');
  });

  // ── §3 停止按钮权限收口（B3-04/05/06/12）──────────────────────────────────────────
  console.log('\n=== §3 停止按钮全界面唯一归属（主对话流零停止钮 / 零「全部停止」/ 右侧栏唯一单停）===');

  await check('B3-04 主对话工具行零渲染停止按钮：后台子 Agent 行保留「查看过程 →」、前台长任务行保留「转后台」（真实渲染）', async () => {
    setActivePinia(createPinia());
    const store = useSessionStore();
    store.activeSession = { id: 'b3-s1' };
    store.backgroundTasks = { 'b3-s1': { t1: task('t1', 'local_agent') } };
    store.backgroundableToolUseIdsBySession = { 'b3-s1': ['tu-bash'] };
    const tcb = loadSfcForSsr('src/renderer/components/chat/ToolCallBlock.vue');
    const agentUse = {
      id: 'm-agent', role: 'assistant', eventType: 'tool_use', toolUseId: 'tu-agent',
      content: JSON.stringify({ name: 'Agent', input: { description: '查询上海天气', prompt: 'p' } }),
      createdAt: new Date().toISOString(),
    };
    const bashUse = {
      id: 'm-bash', role: 'assistant', eventType: 'tool_use', toolUseId: 'tu-bash',
      content: JSON.stringify({ name: 'Bash', input: { command: 'sleep 600' } }),
      createdAt: new Date().toISOString(),
    };
    const htmlAgent = await tcb.mount({ use: agentUse, result: null, running: true, backgroundRunning: true });
    const htmlBash = await tcb.mount({ use: bashUse, result: null, running: true });
    // 停止钮唯一形态：TaskStopHoldButton 子组件（SSR 桩以 data-sfc-stub="TaskStopHoldButton.vue"
    // 标记，出现即证明模板仍在渲染该子组件）；另以按钮类名/停止文案双保险负断言。
    for (const [label, html] of [['后台子 Agent 行', htmlAgent], ['前台长耗时 Bash 行', htmlBash]] as const) {
      assert.ok(!html.includes('data-sfc-stub="TaskStopHoldButton.vue"'), `${label}仍渲染 TaskStopHoldButton 子组件（边界 1A 回归）`);
      assert.ok(!/task-stop-hold/.test(html), `${label}残留 .task-stop-hold 停止按钮标记`);
      assert.ok(!/停止后台子任务|停止任务|停止后台任务/.test(html), `${label}残留停止按钮文案`);
    }
    // 「查看过程 →」保留。
    assert.ok(htmlAgent.includes('查看过程 →'), '后台子 Agent 行丢失「查看过程 →」按钮（误删）');
    // 「转后台」保留（前台长任务行）。
    assert.ok(htmlBash.includes('转后台'), '前台长任务行丢失「转后台」按钮（误删）');
    assert.ok(/class="tool-row__bg-bar"/.test(htmlBash), '「转后台」须落在 .tool-row__bg-bar 容器');
  });

  await check('B3-04（结构）ToolCallBlock 零 TaskStopHoldButton/零 stopRunningTask + .tool-row__controls 恰 2 <button> + 转后台容器显式 !exportMode && showBackgroundButton', () => {
    const src = read('src/renderer/components/chat/ToolCallBlock.vue');
    assert.ok(!src.includes('TaskStopHoldButton'), 'ToolCallBlock 仍 import/使用 TaskStopHoldButton');
    assert.ok(!src.includes('stopRunningTask'), 'ToolCallBlock 仍调 stopRunningTask（主对话流单停未收口）');
    assert.ok(!src.includes('bgStopInFlight'), 'ToolCallBlock 残留 bgStopInFlight 单停状态');
    assert.ok(!src.includes('clearBackgroundStopFallback'), 'ToolCallBlock 残留单停 10s 兜底函数');
    assert.ok(!src.includes('stopBackgroundTask'), 'ToolCallBlock 残留 stopBackgroundTask');
    // onBeforeUnmount 保留 fileToastTimer 清理（既有泄漏修复不得丢）。
    const unmountIdx = src.indexOf('onBeforeUnmount(');
    assert.ok(unmountIdx > -1, 'onBeforeUnmount 钩子丢失');
    const unmountSeg = src.slice(unmountIdx, unmountIdx + 260);
    assert.ok(unmountSeg.includes('fileToastTimer'), 'onBeforeUnmount 丢失 fileToastTimer 清理（既有泄漏修复回归）');
    // SUB_AGENT_TOOL_NAMES 判定保留（L12 行不得误删）。
    assert.ok(src.includes('SUB_AGENT_TOOL_NAMES'), 'SUB_AGENT_TOOL_NAMES 判定被误删');
    // 转后台容器显式门（tdd-a4:534-539 A4-06b 结构性命中）。
    assert.ok(src.includes('<div v-if="!exportMode && showBackgroundButton" class="tool-row__bg-bar">'), '转后台容器须显式改为 v-if="!exportMode && showBackgroundButton"');
    // .tool-row__controls 恰 2 button（regression-tests.ts:2953）。
    const controlsStart = src.indexOf('<div class="tool-row__controls">');
    assert.ok(controlsStart > -1, 'controls 容器缺失');
    const controlsEnd = src.indexOf('</div>', controlsStart);
    const controls = src.slice(controlsStart, controlsEnd);
    assert.equal((controls.match(/<button\b/g) ?? []).length, 2, `.tool-row__controls 内 button 数漂移（${(controls.match(/<button\b/g) ?? []).length}≠2）`);
    // 「查看过程 →」与「转后台」逻辑仍在。
    assert.ok(src.includes('查看过程 →'), '「查看过程 →」按钮被误删');
    assert.ok(src.includes('转后台'), '「转后台」按钮被误删');
    assert.ok(src.includes('focusSubAgent'), 'focusSubAgent 接线被误删');
    assert.ok(src.includes('backgroundThisTool'), 'backgroundThisTool 接线被误删');
  });

  await check('B3-05 全应用彻底不存在「全部停止」：src/ 下 bg-task-stop-all / handleStopAll 零命中，BackgroundTaskBar.vue 已删且 ChatPage 零挂载', () => {
    assert.ok(!exists('src/renderer/components/chat/BackgroundTaskBar.vue'), 'BackgroundTaskBar.vue 未删除');
    // 全 src/ 递归扫描（不依赖 grep 外部二进制——纯 Node fs）。
    const offenders: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, entry.name);
        if (entry.isDirectory()) { walk(abs); continue; }
        if (!/\.(ts|vue|mjs|js)$/.test(entry.name)) continue;
        const text = fs.readFileSync(abs, 'utf8');
        if (/bg-task-stop-all/.test(text)) offenders.push(`${path.relative(ROOT, abs)}: bg-task-stop-all`);
        if (/handleStopAll/.test(text)) offenders.push(`${path.relative(ROOT, abs)}: handleStopAll`);
      }
    };
    walk(path.join(ROOT, 'src'));
    assert.deepEqual(offenders, [], `src/ 下仍残留「全部停止」实现/标记：${offenders.join('; ')}`);
    // 文案级：src/ 下（剥离 HTML/JS 注释后）不得出现「全部停止」按钮文案（仅真实代码/模板文本，注释不计入）。
    const textOffenders: string[] = [];
    const walkText = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, entry.name);
        if (entry.isDirectory()) { walkText(abs); continue; }
        if (!/\.(ts|vue)$/.test(entry.name)) continue;
        const text = fs.readFileSync(abs, 'utf8')
          .replace(/<!--[\s\S]*?-->/g, '')
          .replace(/\/\*[\s\S]*?\*\//g, '')
          .replace(/\/\/[^\n]*/g, '');
        if (text.includes('全部停止')) textOffenders.push(path.relative(ROOT, abs));
      }
    };
    walkText(path.join(ROOT, 'src'));
    assert.deepEqual(textOffenders, [], `src/ 下仍残留「全部停止」按钮文案：${textOffenders.join('; ')}`);
    // ChatPage 挂载与 import 同步移除。
    const page = read('src/renderer/pages/ChatPage.vue');
    assert.ok(!page.includes('BackgroundTaskBar'), 'ChatPage 仍 import/挂载 BackgroundTaskBar');
    assert.ok(!page.includes('background-task-bar'), 'ChatPage 残留后台任务条相关标识');
  });

  await check('B3-05（结构）ChatPage composer 四索引链完好 + AbortHoldButton 单槽位与 :background-task-count 透传保留', () => {
    const page = read('src/renderer/pages/ChatPage.vue');
    const idxComposer = page.indexOf('class="chat-composer"');
    const idxEdit = page.indexOf('<ComposerEditBar');
    const idxTimer = page.indexOf('<TurnTimer');
    const idxList = page.indexOf('<AttachmentDraftList');
    const idxInput = page.indexOf('<ChatInput');
    assert.ok(idxComposer > -1 && idxEdit > -1 && idxTimer > -1 && idxList > -1 && idxInput > -1, '四索引链成员挂载点缺失');
    assert.ok(
      idxComposer < idxEdit && idxEdit < idxTimer && idxTimer < idxList && idxList < idxInput,
      `composer 四索引链漂移：composer(${idxComposer}) < edit(${idxEdit}) < timer(${idxTimer}) < list(${idxList}) < input(${idxInput})`,
    );
    assert.equal((page.match(/<AbortHoldButton/g) ?? []).length, 1, 'AbortHoldButton 挂载须恰 1 处（单槽位红线）');
    assert.ok(/:background-task-count="store\.activeBackgroundTaskCount"/.test(page), 'AbortHoldButton 缺 :background-task-count 透传（IR2-M-02 连带提示数据源）');
    assert.ok(page.includes("slotAction === 'abort'"), '主槽位真相源漂移');
  });

  await check('B3-06 主会话空闲但有后台任务时右下角维持发送按钮（不显示主回合中止）：resolveComposerSlotAction 行为断言', () => {
    const idleWithBg = {
      queueEnabled: false, queueToggleOn: false,
      foregroundRunning: false, hasRunningBackgroundTasks: true,
      hasQueuedOrCountdownTasks: false, hasDraftText: true, hasDraftAttachments: false,
    };
    assert.equal(resolveComposerSlotAction(idleWithBg), 'send-ready', '主会话空闲+后台任务时槽位被切换为中止（边界 1A 回归）');
    // 无草稿时也绝不是 abort（abort 只属 foregroundRunning）。
    assert.equal(
      resolveComposerSlotAction({ ...idleWithBg, hasDraftText: false }),
      'send-disabled',
      '空闲+后台任务+无草稿须为 send-disabled 而非 abort',
    );
    // 正对照：主回合生成中无草稿才是 abort。
    assert.equal(
      resolveComposerSlotAction({ ...idleWithBg, foregroundRunning: true, hasDraftText: false }),
      'abort',
      '正对照断裂：生成中无草稿应呈 abort',
    );
    // 渲染层同源：AbortHoldButton 仅在 showAbortControl（slotAction === 'abort'）时渲染。
    const page = read('src/renderer/pages/ChatPage.vue');
    assert.ok(/const showAbortControl = computed\(\(\) => slotAction\.value === 'abort'\)/.test(page), 'showAbortControl 未与 slotAction===abort 同源');
    assert.ok(/:sending="showAbortControl"/.test(page), 'AbortHoldButton 的 :sending 未绑定 showAbortControl');
  });

  await check('B3-08 主回合中止控制诚实提示连带风险：getAbortTitleText / getAbortHintText 携带真实后台任务数（IR2-M-02）', () => {
    assert.equal(getAbortTitleText(2), '长按 1 秒中断（中止主回合将同时中止运行中的 2 个后台子任务）', 'title 缺连带中止提示或数量失真');
    assert.equal(getAbortHintText(false, 0, 2), '中止主回合将同时中止运行中的 2 个后台子任务', 'hint 缺连带中止提示');
    assert.equal(getAbortTitleText(0), '长按 1 秒中断', 'n=0 静息文案回归');
    assert.equal(getAbortHintText(false, 0, 0), '长按 1 秒充能中断', 'n=0 静息提示回归');
    // 数据源：ChatPage 透传 store.activeBackgroundTaskCount（真实运行数响应式）。
    const page = read('src/renderer/pages/ChatPage.vue');
    assert.ok(/:background-task-count="store\.activeBackgroundTaskCount"/.test(page), '连带提示数据源非 store.activeBackgroundTaskCount（静态缓存回归）');
  });

  await check('B3-12 桥接只读会话右侧栏隐藏单任务停止按钮（真实 SSR 渲染：可写对照可见 / 桥接绑定后 0 个；含运行中后台子 Agent 卡）', async () => {
    const TaskQueuePanel = loadSfcForSsr('src/renderer/components/task/TaskQueuePanel.vue');
    await withDomStubs(async () => ({ ok: true }), async () => {
    setActivePinia(createPinia());
    const store = useSessionStore();
    store.activeSession = { id: 'b3-panel' };
    store.rightTab = 'background';
    // R1-F-03：夹具补 1 条运行中 local_agent 卡（带 toolUseId → 子 Agent 组反查到 taskId），
    // 使子 Agent 停止钮 !bridgeLocked 门真实被渲染，防止删除该门时用例仍绿。
    store.backgroundTasks = {
      'b3-panel': {
        t1: task('t1', 'local_bash'),
        sa1: task('sa1', 'local_agent', { toolUseId: 'tu-sa1', description: '运行中子Agent' }),
      },
    };
    // 渲染计数：TaskStopHoldButton 子组件桩标记（SSR 真实渲染子组件；空壳 render 不可计数）。
    const countStopButtons = (html: string): number => (html.match(/data-sfc-stub="TaskStopHoldButton\.vue"/g) ?? []).length;
    const htmlWritable = await TaskQueuePanel.mount();
    assert.ok(countStopButtons(htmlWritable) >= 1, '可写对照：非桥接会话未渲染单任务停止按钮（正对照断裂）');
    // 绑定桥接平台 → 停止按钮全部消失（!bridgeLocked 门）。
    store.activeSession = { id: 'b3-panel', bridgePlatform: 'feishu' };
    const htmlBridge = await TaskQueuePanel.mount();
    assert.equal(countStopButtons(htmlBridge), 0, '桥接只读会话仍渲染单任务停止按钮（D-10 前端门回归）');
    assert.ok(!/长按 1 秒停止/.test(htmlBridge), '桥接只读会话仍渲染停止提示文案');
    // R1-F-03 第二组（追加）：切到子 Agent tab，专门验证「运行中后台子 Agent 卡」的停止钮 !bridgeLocked 门。
    // 桥接只读态（沿用上面 bridgePlatform）下子 Agent 卡停止钮须为 0（删子 Agent 停止钮的 !bridgeLocked 门时必红）。
    store.rightTab = 'subagent';
    const htmlSubagentBridge = await TaskQueuePanel.mount();
    assert.equal(countStopButtons(htmlSubagentBridge), 0, '桥接只读会话子 Agent 卡仍渲染停止按钮（R1-F-03 必红）');
    // 可写对照：移除桥接平台后，同一张运行中子 Agent 卡须渲染停止钮（证明夹具真实渲染了子 Agent 卡）。
    store.activeSession = { id: 'b3-panel' };
    const htmlSubagentWritable = await TaskQueuePanel.mount();
    assert.ok(countStopButtons(htmlSubagentWritable) >= 1, '可写对照：运行中后台子 Agent 卡未渲染停止按钮（R1-F-03 必红）');
    });
  });

  // ── §4 右侧栏唯一单停状态机（B3-11 / B3-14）──────────────────────────────────────
  console.log('\n=== §4 右侧栏唯一单停：10s 安全兜底与终态解禁（可控假时钟，零真实 sleep）===');

  // R3-P3-08①（round-003 F4 重写）：旧版 stopImpl 用永不 resolve 的 Promise 且「9500ms 仍禁用」
  // 断言实与触发同 tick（零时间推进的假时间断言）。改为 IPC 立即 resolve（ok:true）的真实形态 +
  // 显式推进时间片：① 恰 1 个 10_000ms 兜底定时器（阈值唯一）；② IPC 已 resolve 后推进宏任务
  // 仍禁用（禁用与 IPC 回包解耦）；③ 到点兜底解除、定时器清零（不永久锁死）。
  await check('B3-11 单任务停止无终态回包时满 10 秒安全兜底解锁：IPC ok:true 即回不解禁（推进时间片仍禁用）、10000ms 到点自动解除', async () => {
    let ipcResolved = false;
    await withDomStubs(
      async () => { await new Promise<void>((r) => setTimeout(r, 0)); ipcResolved = true; return { ok: true }; },
      async () => {
      setActivePinia(createPinia());
      const store = useSessionStore();
      store.activeSession = { id: 'b3-stop-11' };
      store.backgroundTasks = { 'b3-stop-11': { t1: task('t1', 'local_agent') } };
      const h = mountPanelWithFakeTimers();
      try {
        assert.equal(h.state.stoppingTaskKeys.value.size, 0, '前置：初始无在飞禁用键');
        void h.state.handleStopTask('t1');
        await flush();
        const key = 'b3-stop-11:t1';
        assert.equal(h.state.stoppingTaskKeys.value.has(key), true, '停止触发后未进入禁用态');
        // 只应有 1 个 10_000ms 兜底定时器（阈值不得被改小/改大、不得多武装）。
        const armed = [...h.timers.entries()];
        assert.equal(armed.length, 1, `停止触发后应恰有 1 个兜底定时器（实际 ${armed.length}）`);
        const [timerId, timer] = armed[0];
        assert.equal(timer.ms, 10_000, `兜底超时阈值漂移：${timer.ms}ms ≠ 10000ms（IR2-P3-04）`);
        // 推进时间片：放行 IPC 桩的宏任务（真实 ok:true 回包）后仍禁用——禁用维持到终态/兜底，
        // 绝不因 IPC 成功回包提前解锁。
        await new Promise<void>((r) => setTimeout(r, 5));
        await flush();
        assert.ok(ipcResolved, 'IPC 桩确已返回（未放行宏任务则本断言无意义）');
        assert.equal(h.state.stoppingTaskKeys.value.has(key), true, 'IPC ok:true 回包后提前解锁（IR2-P3-04 本体必红）');
        assert.equal(h.timers.size, 1, 'IPC 回包后兜底定时器被误清（提前解锁面）');
        // 到点：兜底回调解除禁用，允许重试。
        h.fire(timerId);
        await flush();
        assert.equal(h.state.stoppingTaskKeys.value.has(key), false, '满 10s 兜底未解除禁用（按钮永久锁死）');
        assert.equal(h.timers.size, 0, '兜底回调后残留活跃定时器（泄漏）');
      } finally {
        h.app.unmount();
      }
      },
    );
  });

  await check('B3-14 单任务停止触发后保持禁用直至终态到达：IPC 20ms 即 resolve 也不提前解锁（t=100ms/1000ms 仍禁用），1500ms 终态后卡片退出运行态且停止钮消失', async () => {
    const ipcCalls: Array<[string, string]> = [];
    let ipcResolved = false; // R1-F-02：桩内置返回标记——断言「IPC 确已返回」后再验禁用态。
    await withDomStubs(
      async (sid: string, tid: string) => {
        ipcCalls.push([sid, tid]);
        await new Promise<void>((r) => setTimeout(r, 0)); // 立即 resolve 的 IPC（20ms 内）
        ipcResolved = true;
        return { ok: true };
      },
      async () => {
        setActivePinia(createPinia());
        const store = useSessionStore();
        const sid = 'b3-stop-14';
        store.activeSession = { id: sid };
        store.rightTab = 'background';
        store.backgroundTasks = { [sid]: { t1: task('t1', 'local_bash') } };
        const h = mountPanelWithFakeTimers();
        try {
          const key = `${sid}:t1`;
          void h.state.handleStopTask('t1');
          await flush();
          assert.deepEqual(ipcCalls, [[sid, 't1']], '停止 IPC 未按 (sessionId, taskId) 恰发一次');
          assert.equal(h.state.stoppingTaskKeys.value.has(key), true, 't=0 触发后未进入禁用态');
          // R1-F-02：放行 IPC 桩的 setTimeout(0) 宏任务，确保 resolve 后再断言「仍禁用」（原仅 await flush() 微任务，取的是 resolve 前状态）。
          await new Promise<void>((r) => setTimeout(r, 5));
          await flush();
          assert.ok(ipcResolved, 'IPC 桩确已返回（未放行宏任务则本断言失败，禁用态断言无意义）');
          // t=100ms（IPC 已 resolve）：仍禁用，不可二次点击。
          assert.equal(h.state.stoppingTaskKeys.value.has(key), true, 'IPC 立即 resolve 后提前解锁（IR2-P3-04 本体）');
          void h.state.handleStopTask('t1');
          await flush();
          assert.equal(ipcCalls.length, 1, '禁用态期间二次长按仍发出 IPC（可重复触发）');
          // t=1000ms：仍禁用（终态未到）。
          assert.equal(h.state.stoppingTaskKeys.value.has(key), true, 't=1000ms 时禁用态丢失');
          assert.equal(h.timers.size, 1, '终态到达前兜底定时器须在场（未被 finally 误清）');
          // t=1500ms 终态到达：卡片转终态 → watch 清禁用键，卡片退出运行态。
          store.backgroundTasks = { [sid]: { t1: { ...task('t1', 'local_bash'), status: 'stopped' } } };
          await (nodeRequire('vue') as typeof import('vue')).nextTick();
          await flush();
          assert.equal(h.state.stoppingTaskKeys.value.has(key), false, '终态到达后禁用键未清理');
          assert.equal(h.timers.size, 0, '终态到达后兜底定时器未清理（幽灵定时器）');
          // 终态卡：模板门 !t.status 使停止钮消失（真实 SSR 复核）。
          const TaskQueuePanel = loadSfcForSsr('src/renderer/components/task/TaskQueuePanel.vue');
          const html = await TaskQueuePanel.mount();
          assert.equal((html.match(/data-sfc-stub="TaskStopHoldButton\.vue"/g) ?? []).length, 0, '终态卡仍渲染停止钮');
        } finally {
          h.app.unmount();
        }
      },
    );
  });

  await check('B3-14b 迟回旧单停不得提前解锁新请求（IR2-P3-04 防重入）：10s 兜底放开重试后，第一请求迟回不重新武装/不解禁第二请求的禁用态（真实挂载 + 假时钟）', async () => {
    // deferred IPC：每次调用登记一个 resolver，按到达顺序独立放行（结构化失败而非 reject）。
    const resolvers: Array<() => void> = [];
    await withDomStubs(
      () => new Promise((resolve) => { resolvers.push(() => resolve({ ok: false, message: '停止失败' })); }),
      async () => {
      setActivePinia(createPinia());
      const store = useSessionStore();
      const sid = 'b3-stop-14b';
      store.activeSession = { id: sid };
      store.backgroundTasks = { [sid]: { t1: task('t1', 'local_bash') } };
      const h = mountPanelWithFakeTimers();
      try {
        const key = `${sid}:t1`;
        // ① 第一请求在飞，10s 兜底句柄入表。
        void h.state.handleStopTask('t1');
        await flush();
        assert.equal(h.state.stoppingTaskKeys.value.has(key), true, '第一请求未进入禁用态');
        assert.equal(h.timers.size, 1, '第一请求未武装 10s 兜底');
        const timer1 = [...h.timers.keys()][0];
        // ② 10s 兜底放开重试，第二请求持新句柄。
        h.fire(timer1);
        await flush();
        assert.equal(h.state.stoppingTaskKeys.value.has(key), false, '10s 兜底未放开重试');
        void h.state.handleStopTask('t1');
        await flush();
        assert.equal(h.timers.size, 1, '第二请求未武装新的 10s 兜底');
        const timer2 = [...h.timers.keys()][0];
        assert.notEqual(timer2, timer1, '第二请求须持新句柄');
        assert.equal(h.state.stoppingTaskKeys.value.has(key), true, '第二请求未进入禁用态');
        // ③ 第一请求迟回（结构化失败）：绝不能解禁第二请求或清掉其兜底定时器。
        assert.equal(resolvers.length, 2, '夹具须有两个在飞 IPC');
        resolvers[0]();
        await flush();
        assert.equal(h.state.stoppingTaskKeys.value.has(key), true, '迟回旧请求解禁了第二请求（按钮可重复长按，IR2-P3-04）');
        assert.equal(h.timers.has(timer2), true, '迟回旧请求清掉了第二请求的 10s 兜底句柄');
        // ④ 第二请求终结：此时才解禁（可靠性正对照）。
        resolvers[1]();
        await flush();
        assert.equal(h.state.stoppingTaskKeys.value.has(key), false, '第二请求终态未解禁');
        assert.equal(h.timers.size, 0, '第二请求终结后兜底定时器未清');
      } finally {
        h.app.unmount();
        for (const resolve of resolvers) resolve();
      }
      },
    );
  });

  // ── 备忘-2（round-001）三处生产修复专项回归断言（补保护，非修 bug）──────────────────
  // 编号续 B3 序列：B3-16（①）/ B3-17（②）/ B3-18（③）。生产码 round-001 已验证正确，
  // 本组仅钉住行为，防止后续改动把三处兜底/覆盖写/isCurrent 门改回去。

  // ① 备忘-2① / R3-P3-06：历史抽屉空组展开体渲染 subAgentLiveBg 兜底行。
  // 构造：无落库消息（items=0）、无思考/实时正文、关联 live 卡已归档终态但带
  // progressDescription/prompt/usage/summary → 历史抽屉展开后四类兜底行须全部真实渲染。
  await check('B3-16 历史抽屉空组展开体渲染 subAgentLiveBg 兜底行（备忘-2① / R3-P3-06：items 空且无思考/正文，仍出 progress/prompt/usage/summary）', async () => {
    const sid = 'b3-memo2-16';
    const gid = 'tu-hist-memo2';
    await withDomStubs(async () => ({ ok: true }), async () => {
      setActivePinia(createPinia());
      const store = useSessionStore();
      store.activeSession = { id: sid };
      store.rightTab = 'subagent';
      store.messages = []; // 空组：无任何落库消息 → items=0
      store.activeSubAgentThinking = {};
      store.activeSubAgentText = {};
      store.backgroundTasks = {
        [sid]: {
          hist: {
            taskId: 'hist-memo2', taskType: 'local_agent', toolUseId: gid,
            status: 'stopped', archived: true, startedAt: 1000,
            progressDescription: '历史进度兜底', prompt: '历史 prompt 兜底',
            summary: '历史摘要兜底', usage: { totalTokens: 42, toolUses: 3 },
          },
        },
      };
      const panel = loadSfcForSsrWithExpandedHistory('src/renderer/components/task/TaskQueuePanel.vue', gid);
      const html = await panel.mount();
      // 真实模板产物：抽屉展开体 + 空组 + 四类兜底行（与当前区 L1040-1049 同款）。
      assert.ok(html.includes('tp-history-drawer__body'), '历史抽屉体未渲染（前置失败）');
      assert.ok(html.includes(`id="subagent-${gid}"`), '历史子 Agent 组未渲染（前置失败）');
      assert.ok(html.includes('bg-task__row bg-task__progress') && html.includes('历史进度兜底'), '历史抽屉空组缺 progressDescription 兜底行（R3-P3-06 必红）');
      assert.ok(html.includes('prompt：') && html.includes('历史 prompt 兜底'), '历史抽屉空组缺 prompt 兜底行（R3-P3-06 必红）');
      assert.ok(html.includes('bg-task__usage') && html.includes('token 42') && html.includes('工具 3'), '历史抽屉空组缺 usage 兜底行（R3-P3-06 必红）');
      assert.ok(html.includes('历史摘要兜底'), '历史抽屉空组缺 summary 兜底行（R3-P3-06 必红）');
      // 反证：若把 live 卡去掉，同位置不得出现兜底行（断言不是靠残留字面凑绿）。
      store.backgroundTasks = { [sid]: {} };
      const htmlNoLive = await panel.mount();
      assert.ok(!htmlNoLive.includes('历史进度兜底'), '无关联 live 卡时仍渲染兜底行（断言凑绿）');
    });
  });

  // ② 备忘-2② / R3-P3-07：scheduleFocusHighlight 同 key 覆盖写先 clearTimeout 旧句柄；
  //    onUnmounted 全部 clearTimeout 并清空 Map（假时钟，零真实等待）。
  await check('B3-17 重复定位同 id 旧高亮句柄先清除再重新高亮、卸载清空全部高亮定时器（备忘-2② / R3-P3-07：假时钟）', async () => {
    await withDomStubs(async () => ({ ok: true }), async () => {
      setActivePinia(createPinia());
      const store = useSessionStore();
      store.activeSession = { id: 'b3-memo2-17' };
      store.backgroundTasks = {};
      const h = mountPanelWithFakeTimers();
      // 轻量 DOM 元素替身：classList.add/remove 记录调用，scheduleFocusHighlight 不依赖真实 DOM。
      const mkEl = (): any => {
        const classes = new Set<string>();
        return { _classes: classes, classList: { add: (c: string) => classes.add(c), remove: (c: string) => classes.delete(c) } };
      };
      try {
        const timers = h.state.focusHighlightTimers as Map<string, ReturnType<typeof setTimeout>>;
        assert.equal(timers.size, 0, '前置：高亮句柄表应为空');
        const el = mkEl();
        h.state.scheduleFocusHighlight(el, 'same-id');
        assert.equal(timers.size, 1, '首次定位未武装高亮定时器');
        assert.equal(el._classes.has('subagent-group--focused'), true, '首次定位未加高亮类');
        const first = [...h.timers.keys()][0];
        // 1600ms 字面保持（f1-f5 F4-07 契约钉原形态）。
        assert.equal([...h.timers.values()][0].ms, 1600, '高亮超时阈值漂移（应 1600ms）');
        // 第二次定位同 key：旧句柄必须先被 clearTimeout（假时钟表里消失），再武装新句柄。
        h.state.scheduleFocusHighlight(el, 'same-id');
        assert.equal(h.timers.has(first), false, '重复定位未清除同 key 旧 1600ms 句柄（R3-P3-07 必红）');
        assert.equal(h.timers.size, 1, '重复定位后应恰有 1 个高亮句柄');
        assert.equal(timers.size, 1, '重复定位后句柄表仍应只有同 key 一项');
        // 再定位一个不同 id → 两个句柄并存；卸载时全部清空 + Map 清空。
        h.state.scheduleFocusHighlight(mkEl(), 'other-id');
        assert.equal(h.timers.size, 2, '不同 id 应各自持有句柄');
        assert.equal(timers.size, 2, '不同 id 句柄表项数不符');
      } finally {
        h.app.unmount();
      }
      const timersAfter = h.state.focusHighlightTimers as Map<string, ReturnType<typeof setTimeout>>;
      assert.equal(h.timers.size, 0, '卸载后残留未清除的高亮定时器（R3-P3-07 必红）');
      assert.equal(timersAfter.size, 0, '卸载后高亮句柄 Map 未清空（R3-P3-07 必红）');
    });
  });

  // ③ 备忘-2③ / R3-M-01：并发两停止请求迟回 !r.ok，非当前 token 不得弹错误框，当前仍弹。
  await check('B3-18 并发两停止请求迟回失败：旧请求 !ok 不触发错误弹窗、当前请求 !ok 仍触发（备忘-2③ / R3-M-01：isCurrent 门）', async () => {
    const resolvers: Array<(v: unknown) => void> = [];
    await withDomStubs(
      () => new Promise<unknown>((resolve) => { resolvers.push(resolve); }),
      async () => {
        setActivePinia(createPinia());
        const store = useSessionStore();
        const sid = 'b3-memo2-18';
        store.activeSession = { id: sid };
        store.backgroundTasks = { [sid]: { t1: task('t1', 'local_bash') } };
        const h = mountPanelWithFakeTimers();
        try {
          const confirmCalls: unknown[] = [];
          const original = h.state.interactionStore.requestConfirm.bind(h.state.interactionStore);
          h.state.interactionStore.requestConfirm = (opts: unknown) => { confirmCalls.push(opts); return Promise.resolve(true); };
          const key = `${sid}:t1`;
          // 第一请求在飞，10s 兜底到点放开重试（制造 token 更替）。
          void h.state.handleStopTask('t1');
          await flush();
          assert.equal(resolvers.length, 1, '前置：第一请求未发出 IPC');
          const timer1 = [...h.timers.keys()][0];
          h.fire(timer1);
          await flush();
          assert.equal(h.state.stoppingTaskKeys.value.has(key), false, '前置：10s 兜底未放开重试');
          // 第二请求持新 token 在飞。
          void h.state.handleStopTask('t1');
          await flush();
          assert.equal(resolvers.length, 2, '前置：第二请求未发出 IPC');
          // 第一请求迟回失败（!ok 但非当前）：isCurrent=false → 不得弹错误框。
          resolvers[0]({ ok: false, message: '旧请求失败' });
          await flush();
          assert.equal(confirmCalls.length, 0, '迟回旧请求的失败响应误弹「停止任务失败」（R3-M-01 必红）');
          // 对照：当前请求（isCurrent=true）迟回失败 → 仍须弹错误框。
          resolvers[1]({ ok: false, message: '当前请求失败' });
          await flush();
          assert.equal(confirmCalls.length, 1, '当前请求的失败响应未弹错误框（isCurrent=true 分支丢失）');
          assert.ok(/停止任务失败/.test(JSON.stringify(confirmCalls[0])), '当前请求弹窗标题不符');
          // 还原 spy（withDomStubs 外层恢复 window，这里恢复 store 方法，避免污染）。
          h.state.interactionStore.requestConfirm = original;
        } finally {
          h.app.unmount();
          for (const resolve of resolvers) resolve({ ok: true });
        }
      },
    );
  });

  // 备忘-2（r2）/ B3-19：catch（异常收口）形态的 isCurrent 门回归——与 B3-18 同构，仅把迟回由
  // {ok:false} 改为 reject(Error)。复审无侵入突变 m5（catch 分支去 isCurrent 门 → if(true)）时
  // B3-18 不转红，本用例补齐该缺口：旧请求异常不得弹框，当前请求异常仍弹「停止任务失败」且
  // message 与异常一致。
  await check('B3-19 并发两停止请求异常收口（reject）：旧请求异常不弹窗、当前请求异常弹「停止任务失败」且 message 一致（备忘-2 r2 / catch 分支 isCurrent 门）', async () => {
    const rejecters: Array<(e: Error) => void> = [];
    const idleResolvers: Array<(v: unknown) => void> = [];
    await withDomStubs(
      () => new Promise<unknown>((resolve, reject) => { rejecters.push(reject); idleResolvers.push(resolve); }),
      async () => {
        setActivePinia(createPinia());
        const store = useSessionStore();
        const sid = 'b3-memo2-19';
        store.activeSession = { id: sid };
        store.backgroundTasks = { [sid]: { t1: task('t1', 'local_bash') } };
        const h = mountPanelWithFakeTimers();
        try {
          const confirmCalls: unknown[] = [];
          const original = h.state.interactionStore.requestConfirm.bind(h.state.interactionStore);
          h.state.interactionStore.requestConfirm = (opts: unknown) => { confirmCalls.push(opts); return Promise.resolve(true); };
          const key = `${sid}:t1`;
          // 第一请求在飞，10s 兜底到点放开重试（制造 token 更替）。
          void h.state.handleStopTask('t1');
          await flush();
          assert.equal(rejecters.length, 1, '前置：第一请求未发出 IPC');
          const timer1 = [...h.timers.keys()][0];
          h.fire(timer1);
          await flush();
          assert.equal(h.state.stoppingTaskKeys.value.has(key), false, '前置：10s 兜底未放开重试');
          // 第二请求持新 token 在飞。
          void h.state.handleStopTask('t1');
          await flush();
          assert.equal(rejecters.length, 2, '前置：第二请求未发出 IPC');
          // 第一请求异常迟回（非当前）：isCurrent=false → 不得弹错误框（m5 去门必红）。
          rejecters[0](h.newError('旧请求异常'));
          await flush();
          assert.equal(confirmCalls.length, 0, '旧请求异常误弹「停止任务失败」（catch 分支 isCurrent 门必红）');
          // 当前请求（isCurrent=true）异常迟回 → 仍须弹错误框，且 message 与异常一致。
          // 组件在 vm 沙箱中编译执行，instanceof Error 以沙箱 realm 的 Error 为准；用
          // harness.newError 造同 realm 的 Error，避免宿主 Error 跨 realm 失配（假阴性）。
          const currentErr = h.newError('当前请求异常');
          rejecters[1](currentErr);
          await flush();
          assert.equal(confirmCalls.length, 1, '当前请求异常未弹错误框（catch 分支 isCurrent=true 丢失）');
          assert.ok(/停止任务失败/.test(JSON.stringify(confirmCalls[0])), '当前请求弹窗标题不符');
          assert.equal((confirmCalls[0] as { message?: string }).message, '当前请求异常', '当前请求异常 message 与异常不一致');
          h.state.interactionStore.requestConfirm = original;
        } finally {
          h.app.unmount();
          for (const resolve of idleResolvers) resolve({ ok: true });
        }
      },
    );
  });

  await check('B3-11/14（结构）TaskQueuePanel 唯一单停：10_000 阈值字面 + ok:true 分支维持禁用 + 卸载清理定时器 + 桥接门', () => {
    const src = read('src/renderer/components/task/TaskQueuePanel.vue');
    assert.ok(/10_000/.test(src), 'TaskQueuePanel 缺 10_000ms 兜底阈值');
    assert.ok(!/5_000|5000\b/.test(src.slice(src.indexOf('async function handleStopTask'), src.indexOf('async function handleStopTask') + 2200)), 'handleStopTask 出现 5s 级短阈值（M-B3-1 突变）');
    const handlerIdx = src.indexOf('async function handleStopTask');
    const handlerSeg = src.slice(handlerIdx, handlerIdx + 2400);
    assert.ok(/r\.ok/.test(handlerSeg) && /alreadyEnded/.test(handlerSeg), 'handleStopTask 缺 ok/alreadyEnded 分支');
    // ok:true 且非 alreadyEnded → 绝不在 finally 无条件清键（禁用维持至终态/10s）。
    // R3-P3-08②（round-003）：删除旧版「中文注释正则 || 右分支」短路——左侧注释在场即跳过
    // 真实 finally 检查的凑绿形态废除，只保留唯一真实结构断言。
    assert.ok(!/finally\s*\{[^}]*clearStoppingKey/.test(handlerSeg), 'handleStopTask 在 finally 无条件解禁（M-B3-3 突变）');
    assert.ok(/onUnmounted\([\s\S]{0,400}stoppingTimers/.test(src), 'onUnmounted 未清 stoppingTimers');
    assert.ok(/const bridgeLocked = computed\(\(\) => sessionStore\.activeSession\?\.bridgePlatform != null\)/.test(src), 'bridgeLocked 门定义漂移');
    assert.ok(src.includes('TaskStopHoldButton'), 'TaskQueuePanel 单停按钮缺失（唯一归属点）');
    // 唯一归属：src/ 下只有 TaskQueuePanel 使用 TaskStopHoldButton（ToolCallBlock/BackgroundTaskBar 均已收口）。
    const users: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, entry.name);
        if (entry.isDirectory()) { walk(abs); continue; }
        if (!entry.name.endsWith('.vue')) continue;
        const text = fs.readFileSync(abs, 'utf8');
        if (/<TaskStopHoldButton\b/.test(text)) users.push(path.relative(ROOT, abs).split(path.sep).join('/'));
      }
    };
    walk(path.join(ROOT, 'src'));
    assert.deepEqual(users, ['src/renderer/components/task/TaskQueuePanel.vue'], `单停按钮归属点须唯一（实际：${users.join(', ')}）`);
  });

  // ── §5 高敏护栏 ────────────────────────────────────────────────────────────────
  console.log('\n=== §5 高敏护栏自查（IPC 通道数 / 四索引链 / 2 button / 零 stop-all）===');

  await check('B3-Guard IPC_CHANNELS 维持 132 键（零新增/零删除通道）', () => {
    const count = Object.keys(IPC_CHANNELS).length;
    assert.equal(count, 132, `IPC_CHANNELS 键数漂移：${count} ≠ 132`);
  });

  await check('B3-Guard ToolCallBlock .tool-row__controls 恰 2 <button>（regression-tests.ts:2953 契约）', () => {
    const src = read('src/renderer/components/chat/ToolCallBlock.vue');
    const start = src.indexOf('<div class="tool-row__controls">');
    assert.ok(start > -1, 'controls 容器缺失');
    const end = src.indexOf('</div>', start);
    assert.equal((src.slice(start, end).match(/<button\b/g) ?? []).length, 2);
  });

  await check('B3-Guard 全局零 bg-task-stop-all / handleStopAll（src/ 递归扫描）', () => {
    const hits: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, entry.name);
        if (entry.isDirectory()) { walk(abs); continue; }
        if (!/\.(ts|vue|mjs|js)$/.test(entry.name)) continue;
        const text = fs.readFileSync(abs, 'utf8');
        if (/bg-task-stop-all|handleStopAll/.test(text)) hits.push(path.relative(ROOT, abs));
      }
    };
    walk(path.join(ROOT, 'src'));
    assert.deepEqual(hits, [], `残留：${hits.join(', ')}`);
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // §B4 主对话流去噪（移除后台完成/失败通知胶囊）、实时终态融合与长图导出一致
  // 用例正本 = 02-test-cases.md §B4（B4-01~B4-11，11 条，逐条不删减/不合并/不弱化）
  // 行为规范 = 00-behavior-spec.md §B4；实现 = 01-impl-design.md §2.4
  // ═══════════════════════════════════════════════════════════════════════════
  console.log('\n=== §B4 主对话流去噪 + 实时终态融合 + 长图导出一致（B4-01~B4-11）===');

  // B4 消息夹具（RenderableMessage 全形状，绝不伪造缺字段）。
  const b4msg = (over: Partial<RenderableMessage> & Pick<RenderableMessage, 'id' | 'role'>): RenderableMessage => ({
    sessionId: 'b4-s1',
    content: '',
    eventType: 'message',
    costUsd: null,
    durationMs: null,
    endedAt: null,
    processKind: null,
    parentAgentId: null,
    toolUseId: null,
    title: null,
    isError: false,
    createdAt: '2026-12-10T00:00:00.000Z',
    ...over,
  } as RenderableMessage);
  // 持久化终态通知行（content = version:1 JSON；与主进程落库形态同源）。
  const notif = (
    id: string,
    payload: { taskId: string; toolUseId: string | null; status: 'completed' | 'failed' | 'stopped'; title: string; durationMs: number | null },
  ): RenderableMessage => b4msg({
    id,
    role: 'system',
    eventType: 'system',
    processKind: 'system:task_notification',
    content: JSON.stringify({ version: 1, ...payload }),
  });
  // 过程行工厂（fold 原子）。
  const toolUse = (id: string, toolUseId: string, name = 'Bash'): RenderableMessage =>
    b4msg({ id, role: 'assistant', eventType: 'tool_use', processKind: `tool:${name}`, toolUseId, content: '{}' });
  const toolResult = (id: string, toolUseId: string, content = 'ok', name = 'Bash'): RenderableMessage =>
    b4msg({ id, role: 'tool', eventType: 'tool_result', processKind: `tool:${name}`, toolUseId, content });
  const think = (id: string): RenderableMessage =>
    b4msg({ id, role: 'assistant', eventType: 'thinking', processKind: 'thinking' });
  const body = (id: string, content: string, role: 'assistant' | 'user' = 'assistant'): RenderableMessage =>
    b4msg({ id, role, content });
  const notifItems = (items: ReturnType<typeof groupMessagesForRender>): RenderableMessage[] => {
    const out: RenderableMessage[] = [];
    for (const it of items) {
      const msgs = it.type === 'fold' ? it.messages : [it.message];
      for (const m of msgs) if (m.processKind === 'system:task_notification') out.push(m);
    }
    return out;
  };

  // 组件源码/提取体求值工具（与 tdd-c-chat-stream 同纪律：源码即算法，new Function 直测）。
  const esbuild = nodeRequire('esbuild') as typeof import('esbuild');
  function evalTsBody(bodyText: string, paramNames: string[], args: unknown[]): unknown {
    const { code } = esbuild.transformSync(bodyText, { loader: 'ts' });
    const fn = new Function(...paramNames, `"use strict";\n${code}`) as (...a: unknown[]) => unknown;
    return fn(...args);
  }
  const messageListSrc = read('src/renderer/components/chat/MessageList.vue');

  await check('B4-01 主对话流零渲染后台任务终态通知胶囊（3 条 completed/failed/stopped 持久化通知 + 唤醒思考/工具/正文；实时与冷加载同输入同结果）', () => {
    const messages: RenderableMessage[] = [
      body('u1', '帮我查天气', 'user'),
      toolUse('tu1', 'agentA', 'Agent'),
      toolResult('tr1', 'agentA', '{"isAsync":true,"status":"async_launched"}', 'Agent'),
      notif('n1', { taskId: 't1', toolUseId: 'agentA', status: 'completed', title: '上海天气', durationMs: 42000 }),
      notif('n2', { taskId: 't2', toolUseId: 'agentB', status: 'failed', title: '广州天气', durationMs: 9000 }),
      notif('n3', { taskId: 't3', toolUseId: 'agentC', status: 'stopped', title: '深圳天气', durationMs: 1000 }),
      think('w1'),
      toolUse('tu2', 'agentD', 'Bash'),
      toolResult('tr2', 'agentD', 'done'),
      body('a1', '三条后台任务均已结束，汇总如下……'),
    ];
    const items = groupMessagesForRender(messages);
    assert.deepEqual(notifItems(items), [], '主对话流仍渲染 system:task_notification（胶囊未去噪，边界 2A 回归）');
    const labels = JSON.stringify(items);
    for (const banned of ['已完成', '已失败', '已停止', '后台子任务']) {
      assert.ok(!labels.includes(banned), `渲染项残留通知文案「${banned}」（胶囊/唤醒标题行未去净）`);
    }
    // 主 Agent 思考折叠组 / 工具行 / 正文仍正常在场。
    assert.ok(items.some((it) => it.type === 'fold' && it.messages.some((m) => m.eventType === 'thinking')), '唤醒轮思考折叠组丢失');
    assert.ok(items.some((it) => it.type === 'fold' && it.messages.some((m) => m.toolUseId === 'agentD')), '唤醒轮工具行丢失');
    assert.ok(items.some((it) => it.type === 'message' && it.message.id === 'a1'), '唤醒轮汇总正文丢失');
  });

  await check('B4-02 主对话流严格过滤非空 parentAgentId 的子 Agent 内部消息（mainFlowMessages 纯过滤行为）', () => {
    const m = /const mainFlowMessages = computed\(\(\) => (props\.messages\.filter\(\(m\) => !m\.parentAgentId\))\);/.exec(messageListSrc);
    assert.ok(m, 'MessageList mainFlowMessages 非纯 !parentAgentId 过滤（形态漂移）');
    const messages: RenderableMessage[] = [
      body('u1', '派发子 Agent', 'user'),
      body('sa-think', '子 Agent 内部思考', 'assistant'),
      { ...think('sa-tool'), parentAgentId: 'agentA' },
      { ...body('sa-text', '子 Agent 中间回复'), parentAgentId: 'agentA' },
      { ...toolUse('sa-tu', 'tu-x', 'Bash'), parentAgentId: 'agentA' },
      body('a1', '主 Agent 汇总'),
    ];
    messages[1] = { ...messages[1], parentAgentId: 'agentA' };
    const kept = evalTsBody('return props.messages.filter((m) => !m.parentAgentId);', ['props'], [{ messages }]) as RenderableMessage[];
    assert.deepEqual(kept.map((x) => x.id), ['u1', 'a1'], '子 Agent 内部消息泄漏进主对话流（parentAgentId 过滤失效）');
    assert.ok(kept.every((x) => x.parentAgentId == null), '过滤结果仍含非空 parentAgentId');
  });

  await check('B4-03 长图导出零渲染通知胶囊：groupMessagesForRender 导出分组零通知项 + export-runner 全量 messages 透传 + ExportPage 绑定 + MessageBubble 胶囊分支/CSS/import 全移除', () => {
    // ① 导出分组（export-runner 直接调 groupMessagesForRender(job.messages)）零通知项。
    const jobMessages: RenderableMessage[] = [
      body('u1', 'q', 'user'),
      toolUse('tu1', 'agentA', 'Agent'),
      toolResult('tr1', 'agentA', '{"status":"async_launched"}', 'Agent'),
      notif('n1', { taskId: 't1', toolUseId: 'agentA', status: 'completed', title: '上海', durationMs: 42000 }),
      notif('n2', { taskId: 't2', toolUseId: 'agentB', status: 'stopped', title: '广州', durationMs: 100 }),
      body('a1', '汇总'),
    ];
    assert.deepEqual(notifItems(groupMessagesForRender(jobMessages)), [], '导出分组仍产出通知项（导出视图漏过滤）');
    // ② MessageBubble 彻底移除胶囊渲染分支/computed/import/CSS（IR2-P2-05 自然消亡），单根 .bubble-wrap。
    const bubble = read('src/renderer/components/chat/MessageBubble.vue');
    for (const banned of ['bubble-task-notif', 'task-notification-headline', 'isTaskNotification', 'taskNotificationPayload', 'parseTaskNotificationMessage', 'formatTaskNotificationHeadline']) {
      assert.ok(!bubble.includes(banned), `MessageBubble 残留「${banned}」（胶囊渲染面未清零）`);
    }
    assert.ok(bubble.includes("'bubble-wrap'"), 'MessageBubble 单根 .bubble-wrap 契约被破坏');
    // ③ export-runner 全量 messages 透传 + ExportPage 绑定（导出侧与主对话同源推导）。
    const runner = read('src/renderer/export/export-runner.ts');
    assert.ok(/messages: \[\] as RenderableMessage\[\]/.test(runner), 'export-runner runnerState 缺 messages: [] as RenderableMessage[]');
    const assignMsgs = runner.indexOf('runnerState.messages = job.messages');
    const assignItems = runner.indexOf('runnerState.items = items');
    assert.ok(assignMsgs > -1 && assignItems > -1 && assignMsgs < assignItems, 'runExport 未先写 runnerState.messages 再写 runnerState.items（F-P3-01）');
    assert.ok(/finally\s*\{[\s\S]{0,200}runnerState\.messages = \[\]/.test(runner), 'runExport 缺 finally { runnerState.messages = []; }');
    assert.ok(runner.includes("import type { RenderableMessage }") || /RenderableMessage/.test(runner.slice(0, 2000)), 'export-runner 未导入 RenderableMessage 类型');
    const page = read('src/renderer/export/ExportPage.vue');
    assert.ok(page.includes(':messages="runnerState.messages"'), 'ExportPage 未绑定 :messages="runnerState.messages"（仍传空数组）');
    assert.ok(!page.includes(':messages="[]"'), 'ExportPage 仍传 :messages="[]"（导出终态/中断脚注推导源断链）');
  });

  await check('B4-04 长图导出保留派发工具行真实终态耗时（42s 而非 10ms 假绿勾）：导出模式 taskOutcomes 以全量 messages 推导，分页切片不含通知仍可得终态', () => {
    // 真实夹具：工具行在第 1 页，通知落在「第 2 页」——exportItems 切片只含工具行。
    const jobMessages: RenderableMessage[] = [
      body('u1', 'q', 'user'),
      toolUse('tu1', 'agentA', 'Agent'),
      toolResult('tr1', 'agentA', '{"isAsync":true,"status":"async_launched"}', 'Agent'),
      body('a1', '已派发'),
      notif('n1', { taskId: 't1', toolUseId: 'agentA', status: 'completed', title: '上海天气', durationMs: 42000 }),
    ];
    // 行为直测：buildBackgroundTaskOutcomeMap 全量 → 42000（不是 10ms 启动耗时）。
    const direct = taskNotification.buildBackgroundTaskOutcomeMap([...jobMessages]);
    assert.equal(direct.agentA?.status, 'completed', '全量通知未产出 completed 终态');
    assert.equal(direct.agentA?.durationMs, 42000, '导出终态耗时被 10ms 启动回执覆盖（假绿勾）');
    // 接线直测：MessageList.taskOutcomesByToolUseId 导出模式分支（props.messages 全量优先，exportItems 仅切片）。
    const bodyMatch = /const taskOutcomesByToolUseId = computed<Record<string, BackgroundTaskOutcome>>\(\(\) => \{([\s\S]*?)\n\}\);/.exec(messageListSrc);
    assert.ok(bodyMatch, 'MessageList taskOutcomesByToolUseId computed 提取失败');
    const page1Slice = [
      { key: 'u1', type: 'message' as const, message: jobMessages[0]! },
      { key: 'tu1', type: 'fold' as const, messages: [jobMessages[1]!, jobMessages[2]!], stats: { toolCount: 1, thinkingCount: 0, running: false } },
    ];
    const result = evalTsBody(bodyMatch![1]!, ['props', 'sessionStore', 'buildBackgroundTaskOutcomeMap', 'mergeBackgroundTaskOutcomes'], [
      { messages: jobMessages, exportItems: page1Slice, exportMode: true },
      { activeBackgroundTasks: {} },
      taskNotification.buildBackgroundTaskOutcomeMap,
      taskNotification.mergeBackgroundTaskOutcomes,
    ]) as Record<string, { status: string; durationMs: number | null }>;
    assert.equal(result.agentA?.status, 'completed', '导出模式 taskOutcomes 未从全量 messages 取到终态（分页切片丢通知）');
    assert.equal(result.agentA?.durationMs, 42000, '导出模式工具行终态耗时漂移（应 42s 真实耗时）');
  });

  await check('B4-05 长图导出唤醒轮中断脚注仅归属唤醒轮（导出分页切片不含通知/中止行时仍以全量 messages 切界，脚注归唤醒轮 2 不向前污染 M1）', () => {
    const m = /const interruptedFinalTextIds = computed<Set<string>>\(\(\) => \{([\s\S]*?)\n\}\);/.exec(messageListSrc);
    assert.ok(m, 'MessageList interruptedFinalTextIds computed 提取失败');
    // 轮次 1 正常回复 M1 → 通知帧 → 轮次 2 被中断（system:aborted）。
    const fullMessages: RenderableMessage[] = [
      body('u1', 'q', 'user'),
      body('m1', '轮次 1 正常完成的回复'),
      notif('n1', { taskId: 't1', toolUseId: 'agentA', status: 'completed', title: '上海', durationMs: 42000 }),
      body('a2', '轮次 2 汇总'),
      b4msg({ id: 'ab1', role: 'system', eventType: 'system', processKind: 'system:aborted' }),
    ];
    // 导出页第 1 页切片：只含轮次 1（无通知/无中止行）——旧形态 props.exportItems 优先会漏判唤醒轮脚注。
    const page1Slice = [
      { key: 'u1', type: 'message' as const, message: fullMessages[0]! },
      { key: 'm1', type: 'message' as const, message: fullMessages[1]! },
    ];
    const set = evalTsBody(m![1]!, ['props', 'mainFlowMessages'], [
      { exportItems: page1Slice },
      { value: fullMessages },
    ]) as Set<string>;
    assert.ok(!set.has('m1'), '导出中断脚注越界污染轮次 1 已完成气泡 M1（切界失效）');
    assert.ok(set.has('a2'), '导出分页切片不含中止行时脚注丢失（F-P1-04：未优先扫描全量 mainFlowMessages）');
  });

  await check('B4-06 唤醒前不足百字短回复保持独立助手气泡不被吸并（"已启动 3 个子 Agent" 14 字）', () => {
    const shortReply = '已启动 3 个子 Agent';
    assert.ok(shortReply.length <= 100, '夹具须为 ≤100 字短回复');
    const messages: RenderableMessage[] = [
      body('u1', 'q', 'user'),
      toolUse('tu1', 'agentA', 'Agent'),
      toolResult('tr1', 'agentA', '{"status":"async_launched"}', 'Agent'),
      body('short1', shortReply),
      notif('n1', { taskId: 't1', toolUseId: 'agentA', status: 'completed', title: '上海', durationMs: 42000 }),
      think('w1'),
      toolUse('tu2', 'tu-b', 'Bash'),
      toolResult('tr2', 'tu-b'),
    ];
    const items = groupMessagesForRender(messages);
    const shortItem = items.find((it) => it.type === 'message' && it.message.id === 'short1');
    assert.ok(shortItem, '短回复被吸并进 fold（预处理硬删通知导致 protectedFinalTextIds 切界失效）');
    // 反向防恒真：短回复不得出现在任何 fold 内。
    assert.ok(!items.some((it) => it.type === 'fold' && it.messages.some((x) => x.id === 'short1')), '短回复被折进过程组');
  });

  await check('B4-07 不可见通知帧仍将唤醒前后相邻过程组切分为两组（P1/P2 两个独立 fold，两组间零可见胶囊）', () => {
    const messages: RenderableMessage[] = [
      body('u1', 'q', 'user'),
      toolUse('p1-tu', 'tu-p1'),
      toolResult('p1-tr', 'tu-p1'),
      think('p1-th'),
      notif('n1', { taskId: 't1', toolUseId: 'agentA', status: 'completed', title: '上海', durationMs: 42000 }),
      toolUse('p2-tu', 'tu-p2'),
      toolResult('p2-tr', 'tu-p2'),
      think('p2-th'),
    ];
    const items = groupMessagesForRender(messages);
    const folds = items.filter((it) => it.type === 'fold');
    assert.equal(folds.length, 2, `通知帧未切分前后过程组（实际 fold 数 ${folds.length}）`);
    assert.deepEqual(folds.map((f) => (f as { key: string }).key), ['p1-tu', 'p2-tu'], '两组 fold 的 key/边界漂移');
    assert.deepEqual(notifItems(items), [], '两组之间出现可见通知胶囊');
  });

  await check('B4-08 含 0/1/5 条隐藏通知会话导出排版测量项数与渲染项数严格 1:1（零 measurement-mismatch）', () => {
    // 逻辑层口径（02-test-cases §3.1：真窗长图导出 E2E 由 B6 补）：导出测量以 items.length 为
    // 期望项数、逐项量高（measureItemHeights 跳过零高节点）。1:1 不变量 = ① items 中零通知项
    // （否则渲染为隐藏/零高节点 → 实测项数 < 期望项数 → measurement-mismatch）；② 每个非通知
    // 输入消息恰产出一次可见承载（不丢不重，折叠切界差异不影响内容完备性）。
    const allItemMessages = (items: ReturnType<typeof groupMessagesForRender>): RenderableMessage[] => {
      const out: RenderableMessage[] = [];
      for (const it of items) out.push(...(it.type === 'fold' ? it.messages : [it.message]));
      return out;
    };
    const base = (n: number): RenderableMessage[] => {
      const msgs: RenderableMessage[] = [
        body('u1', 'q', 'user'),
        toolUse('tu1', 'tu-1'),
        toolResult('tr1', 'tu-1'),
        think('th1'),
      ];
      for (let i = 0; i < n; i += 1) {
        msgs.push(notif(`n${i}`, { taskId: `t${i}`, toolUseId: `agent${i}`, status: 'completed', title: `任务${i}`, durationMs: 1000 }));
        msgs.push(toolUse(`tu2-${i}`, `tu-2-${i}`));
        msgs.push(toolResult(`tr2-${i}`, `tu-2-${i}`));
        msgs.push(think(`th2-${i}`));
      }
      msgs.push(body('a1', '汇总'));
      return msgs;
    };
    for (const n of [0, 1, 5]) {
      const withNotif = base(n);
      const items = groupMessagesForRender(withNotif);
      // ① 零通知项（不得成为测量器计数而渲染器跳过的隐藏节点）。
      assert.deepEqual(notifItems(items), [], `n=${n}：导出项含通知（测量器/渲染器口径不一致）`);
      // ② 内容完备：每个非通知输入消息恰出现一次（不丢不重——折叠切界不影响承载完备性）。
      const inputIds = withNotif.filter((m) => m.processKind !== 'system:task_notification').map((m) => m.id).sort();
      const renderedIds = allItemMessages(items).map((m) => m.id).sort();
      assert.deepEqual(renderedIds, inputIds, `n=${n}：渲染项内容与输入非通知消息集不等（丢项/重项→项数失配）`);
      // ③ 每个 item 均为可渲染单元（fold 或非通知 message），无空/隐藏项。
      assert.ok(items.every((it) => it.type === 'fold' || it.message.processKind !== 'system:task_notification'), `n=${n}：items 含隐藏项`);
    }
    // 接线钉：导出测量以 items.length 为期望项数（不等即 measurement-mismatch 快速失败）。
    const runner = read('src/renderer/export/export-runner.ts');
    assert.ok(runner.includes('measureItemHeights(items.length)'), '导出测量未以 items.length 为期望项数');
    assert.ok(runner.includes("code: 'measurement-mismatch'"), 'measurement-mismatch 快速失败被移除');
  });

  await check('B4-09 唤醒轮中途打断仅标注唤醒轮不向前污染前一轮回复（主对话非导出路径，M1 无「已中断」）', () => {
    const m = /const interruptedFinalTextIds = computed<Set<string>>\(\(\) => \{([\s\S]*?)\n\}\);/.exec(messageListSrc);
    assert.ok(m, 'MessageList interruptedFinalTextIds computed 提取失败');
    const mainFlow: RenderableMessage[] = [
      body('u1', 'q', 'user'),
      body('m1', '轮次 1 正常完成'),
      notif('n1', { taskId: 't1', toolUseId: 'agentA', status: 'completed', title: '上海', durationMs: 42000 }),
      body('a2', '轮次 2 被中断前的回复'),
      b4msg({ id: 'ab1', role: 'system', eventType: 'system', processKind: 'system:aborted' }),
    ];
    const set = evalTsBody(m![1]!, ['props', 'mainFlowMessages'], [{ exportItems: undefined }, { value: mainFlow }]) as Set<string>;
    assert.ok(!set.has('m1'), 'M1 被误标「已中断」（中断归属越界）');
    assert.deepEqual([...set], ['a2'], `中断脚注归属漂移（实际 ${JSON.stringify([...set])}）`);
    // 反向防恒真：无 aborted 行时零脚注。
    const clean = evalTsBody(m![1]!, ['props', 'mainFlowMessages'], [{ exportItems: undefined }, { value: mainFlow.slice(0, 4) }]) as Set<string>;
    assert.equal(clean.size, 0, '无中止行却产出脚注（判定恒真）');
  });

  await check('B4-10 唤醒轮流式去重锚定唤醒点之后不隐藏前轮已落库正文（相同文本 "任务结论如下" 前轮气泡保持可见）', () => {
    const { computeStreamDedupStartIndex, shouldHidePersistedForStreaming } = nodeRequire(
      path.join(ROOT, 'src/shared/turn-boundary.ts'),
    ) as typeof import('../src/shared/turn-boundary');
    const messages = [
      b4msg({ id: 'u1', role: 'user', content: 'q' }),
      b4msg({ id: 'a1', role: 'assistant', content: '任务结论如下' }),
      notif('n1', { taskId: 't1', toolUseId: 'agentA', status: 'completed', title: '上海', durationMs: 42000 }),
      b4msg({ id: 'a2', role: 'assistant', content: '任务结论如下' }),
    ];
    const dedupStart = computeStreamDedupStartIndex(messages);
    assert.equal(dedupStart, 3, `流式去重起点未锚定通知帧之后（实际 ${dedupStart}）`);
    const turnIds = new Set(messages.slice(dedupStart).map((x) => x.id));
    assert.ok(!turnIds.has('a1'), '前轮已落库正文落入去重集合（可能被误隐藏）');
    // 谓词本身为真（相同文本），但因 a1 不在 turnIds → 不隐藏（这是 B4-10 的命门）。
    assert.equal(shouldHidePersistedForStreaming('任务结论如下', '任务结论如下'), true, '夹具须命中前缀谓词（隔离出卷）');
    assert.equal(turnIds.has('a1') && shouldHidePersistedForStreaming('任务结论如下', '任务结论如下'), false, '前轮正文被流式去重误隐藏');
    assert.ok(turnIds.has('a2'), '唤醒轮正文未进入去重集合（锚点越过唤醒点）');
  });

  await check('B4-11 实时终态卡先于持久化通知到达时主对话工具行即时转终态（completed/stopped/failed 三态 + 28s 真实耗时；通知优先）', () => {
    const merge = (taskNotification as unknown as Record<string, unknown>).mergeBackgroundTaskOutcomes as
      | ((
        messages: ReadonlyArray<Partial<RenderableMessage>>,
        liveTasks?: ReadonlyArray<Record<string, unknown>>,
        childOutcomes?: Record<string, Record<string, unknown>>,
      ) => Record<string, { status: string; durationMs: number | null; title: string }>)
      | undefined;
    assert.equal(typeof merge, 'function', 'task-notification 缺导出 mergeBackgroundTaskOutcomes（实时终态融合未实施）');
    // 持久化通知尚未到达（messages 无 system:task_notification）——仅实时终态卡。
    const noNotifMsgs = [b4msg({ id: 'tu1', role: 'assistant', eventType: 'tool_use', processKind: 'tool:Agent', toolUseId: 'agentA', content: '{}' })];
    for (const status of ['completed', 'stopped', 'failed'] as const) {
      const merged = merge!(noNotifMsgs, [{ taskId: 't1', toolUseId: 'agentA', description: '上海天气', status, startedAt: 1000, finishedAt: 29000 }]);
      assert.equal(merged.agentA?.status, status, `实时终态卡 ${status} 未收敛到主对话工具行（IR2-P3-05 回归）`);
      assert.equal(merged.agentA?.durationMs, 28000, `${status} 终态耗时未补齐 28s（finishedAt-startedAt 兜底失效）`);
    }
    // 持久化通知优先：通知 durationMs=5000 与 live 卡 28000 并存 → 取 5000。
    const withNotif = [notif('n1', { taskId: 't1', toolUseId: 'agentA', status: 'completed', title: '上海天气', durationMs: 5000 })];
    const priority = merge!(withNotif, [{ taskId: 't1', toolUseId: 'agentA', status: 'completed', startedAt: 1000, finishedAt: 29000 }]);
    assert.equal(priority.agentA?.durationMs, 5000, '持久化通知未优先（被 live 卡覆盖）');
    // 非终态 live 卡（运行中）不得产出终态条目。
    const running = merge!(noNotifMsgs, [{ taskId: 't1', toolUseId: 'agentA', startedAt: 1000 }]);
    assert.equal(running.agentA, undefined, '运行中 live 卡被误判终态');
    // F-P1-06 侧通道：嵌套子 Agent 终态 childOutcomes 同源补齐。
    const child = merge!([], [], { 'tu-child': { taskId: 'tc', status: 'stopped', title: '嵌套L2', durationMs: 7000, startedAt: 100 } });
    assert.equal(child['tu-child']?.status, 'stopped', '嵌套子 Agent 终态侧通道未并入');
    assert.equal(child['tu-child']?.durationMs, 7000, '嵌套子 Agent 终态耗时未保留');
    // R4-M-02：嵌套终态侧通道仅有 title（无 description）时标题不得退化为 taskId——
    // 突变 task-notification.ts:296 删除 t.title 首选分支本行必红。
    assert.equal(child['tu-child']?.title, '嵌套L2', '嵌套子 Agent 终态标题未保真（退化为 taskId/丢失）');
    // 接线直测：MessageList 非导出模式以 sessionStore.activeBackgroundTasks 融合 live 终态卡。
    const bodyMatch = /const taskOutcomesByToolUseId = computed<Record<string, BackgroundTaskOutcome>>\(\(\) => \{([\s\S]*?)\n\}\);/.exec(messageListSrc);
    assert.ok(bodyMatch, 'MessageList taskOutcomesByToolUseId computed 提取失败');
    const result = evalTsBody(bodyMatch![1]!, ['props', 'sessionStore', 'buildBackgroundTaskOutcomeMap', 'mergeBackgroundTaskOutcomes'], [
      { messages: noNotifMsgs, exportItems: undefined, exportMode: false },
      { activeBackgroundTasks: { tk1: { taskId: 't1', toolUseId: 'agentA', status: 'completed', startedAt: 1000, finishedAt: 29000 } } },
      taskNotification.buildBackgroundTaskOutcomeMap,
      taskNotification.mergeBackgroundTaskOutcomes,
    ]) as Record<string, { status: string; durationMs: number | null }>;
    assert.equal(result.agentA?.status, 'completed', 'MessageList 未把 live 终态卡并入 taskOutcomes（持久化通知滞后时工具行滞留运行中）');
    assert.equal(result.agentA?.durationMs, 28000, 'MessageList live 终态耗时未补齐 28s');
  });

  await check('B4-Guard 结构自查：group-messages 通知分支 close();continue; 不推入 + MessageList source 逐字形态（F-P1-04）+ taskOutcomes 真实变量名 sessionStore（F-P3-01）+ ProcessGroup terminalLiveIds', () => {
    // ① group-messages 主循环：通知分支先 close() 再 continue，且不 push 进 items。
    const gm = read('src/renderer/utils/group-messages.ts');
    const branchIdx = gm.indexOf("if (msg.processKind === 'system:task_notification') {");
    assert.ok(branchIdx > -1, 'group-messages 主循环缺 system:task_notification 不可见边界分支');
    const branchSeg = gm.slice(branchIdx, gm.indexOf('}', gm.indexOf('continue;', branchIdx)) + 1);
    assert.ok(/close\(\);/.test(branchSeg) && /continue;/.test(branchSeg), '通知分支未 close(); continue;（前后 fold 不切断）');
    assert.ok(!/items\.push/.test(branchSeg), '通知分支推入 items（仍可见）');
    assert.ok(!/isBreak[\s\S]{0,400}system:task_notification/.test(gm.slice(gm.indexOf('const isBreak ='), gm.indexOf('const isBreak =') + 900)), 'isBreak 仍含通知（会被推入 items）');
    // ② MessageList interruptedFinalTextIds source 逐字形态（F-P1-04：同时满足 tdd-c / tdd-midrun 零破坏）。
    assert.ok(
      /const source: RenderableMessage\[\] =\s*props\.exportItems && mainFlowMessages\.value\.length === 0\s*\?\s*props\.exportItems\.flatMap\(\(it\) => \(it\.type === 'fold' \? it\.messages : \[it\.message\]\)\)\s*:\s*mainFlowMessages\.value;/.test(messageListSrc),
      'interruptedFinalTextIds source 形态漂移（F-P1-04 逐字契约）',
    );
    // ③ taskOutcomes 真实变量名 sessionStore + props.messages 优先 + exportMode 分支 + merge 融合。
    const bodyMatch = /const taskOutcomesByToolUseId = computed<Record<string, BackgroundTaskOutcome>>\(\(\) => \{([\s\S]*?)\n\}\);/.exec(messageListSrc);
    assert.ok(bodyMatch, 'taskOutcomesByToolUseId computed 缺失');
    const tb = bodyMatch![1]!;
    assert.ok(tb.includes('sessionStore.activeBackgroundTasks'), 'taskOutcomes 未用真实变量 sessionStore.activeBackgroundTasks（F-P3-01 纠偏）');
    assert.ok(!/\bstore\.activeBackgroundTasks/.test(tb), 'taskOutcomes 误用 store.activeBackgroundTasks（未定义变量）');
    assert.ok(/props\.messages\.length > 0[\s\S]{0,120}props\.messages/.test(tb), 'taskOutcomes 未优先读 props.messages');
    assert.ok(tb.includes('buildBackgroundTaskOutcomeMap') && tb.includes('mergeBackgroundTaskOutcomes'), 'taskOutcomes 未同时接入 build/merge 两条来源');
    assert.ok(/if \(props\.exportMode\)[\s\S]{0,160}buildBackgroundTaskOutcomeMap/.test(tb), 'exportMode 分支未走 buildBackgroundTaskOutcomeMap');
    // ④ ProcessGroup 终态 live 卡排除（terminalLiveIds）+ R1-F-A4-02 守卫保留。
    const pg = read('src/renderer/components/chat/ProcessGroup.vue');
    assert.ok(pg.includes('terminalLiveIds'), 'ProcessGroup 缺 terminalLiveIds 终态 live 卡排除');
    assert.ok(/!terminalLiveIds\.has\(m\.toolUseId\)/.test(pg), 'terminalLiveIds 未参与异步回执兜底排除');
    assert.ok(pg.includes('SUB_AGENT_TOOL_NAMES') && pg.includes("m.eventType === 'tool_result'"), 'R1-F-A4-02 守卫（tool_result + SUB_AGENT_TOOL_NAMES）被删');
    assert.ok(pg.includes('!props.taskOutcomes?.[m.toolUseId]'), '终态 outcome 排除（props.taskOutcomes 检查）缺失');
    // R3-P3-04 / R4-P3-02(前端)：ProcessGroup.vue:51 首循环守卫——滞留 !status 的 live 卡在
    // 持久化/聚合终态 taskOutcomes 已到达时必须让位（不再标「后台运行中」）。突变首循环
    // `if (!t.status && !props.taskOutcomes?.[t.toolUseId])` 的 taskOutcomes 守卫本组必红。
    const firstLoop = /for \(const t of Object\.values\(store\.activeBackgroundTasks\)\) \{([\s\S]*?)\n  \}/.exec(pg);
    assert.ok(firstLoop, 'ProcessGroup activeBackgroundTasks 首循环提取失败（R3-P3-04 守卫落点漂移）');
    assert.ok(
      /if \(!t\.status && !props\.taskOutcomes\?\.\[t\.toolUseId\]\) ids\.add\(t\.toolUseId\);\s*else terminalLiveIds\.add\(t\.toolUseId\);/.test(firstLoop![1]!),
      'ProcessGroup.vue:51 首循环 !props.taskOutcomes?.[t.toolUseId] 守卫缺失（!status live 卡卡住持久化终态必红）',
    );
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // §B5 右侧「活动总览」双区去重、精确计时、跨轮不隐藏与历史折叠抽屉
  // 用例正本 = 02-test-cases.md §B5（B5-01~B5-16，16 条，逐条不删减/不合并/不弱化）
  // 行为规范 = 00-behavior-spec.md §B5；实现 = 01-impl-design.md §2.5
  // ═══════════════════════════════════════════════════════════════════════════
  console.log('\n=== §B5 双区去重 + 精确计时 + 跨轮不隐藏 + 历史折叠抽屉（B5-01~B5-16）===');

  // B5 消息夹具（Message 全形状；与 tdd-subagent-verify 同纪律，绝不伪造缺字段）。
  const b5msg = (over: Partial<Message> & Pick<Message, 'id'>): Message => ({
    id: over.id,
    sessionId: 'b5-s1',
    role: over.role ?? 'assistant',
    content: over.content ?? '',
    rawEvent: null,
    eventType: over.eventType ?? 'message',
    costUsd: null,
    durationMs: over.durationMs ?? null,
    endedAt: null,
    parentTaskId: null,
    processKind: over.processKind ?? null,
    parentAgentId: over.parentAgentId ?? null,
    toolUseId: over.toolUseId ?? null,
    title: over.title ?? null,
    isError: false,
    apiErrorKind: null,
    createdAt: over.createdAt ?? '2026-12-10T00:00:00.000Z',
  } as Message);
  const userMsg = (id: string, createdAt = '2026-12-10T00:00:00.000Z'): Message =>
    b5msg({ id, role: 'user', createdAt });
  const b5ToolUse = (id: string, toolUseId: string, createdAt = '2026-12-10T00:00:01.000Z', parentAgentId: string | null = null): Message =>
    b5msg({ id, role: 'assistant', eventType: 'tool_use', processKind: 'tool:Bash', toolUseId, parentAgentId, content: '{}', createdAt });
  const b5ToolResult = (id: string, toolUseId: string, content = 'ok', createdAt = '2026-12-10T00:00:02.000Z', parentAgentId: string | null = null): Message =>
    b5msg({ id, role: 'tool', eventType: 'tool_result', processKind: 'tool:Bash', toolUseId, parentAgentId, content, createdAt });
  const b5BaseOpts = (over: Partial<Record<string, unknown>> = {}) => ({
    turnStartIndex: 0,
    sending: false,
    hideText: false,
    hideThinking: false,
    toolProgress: {} as Record<string, number>,
    titleByToolUseId: new Map<string, string>(),
    ...over,
  });
  // 面板 computed 体提取（该文件 computed 恒以 `});` 顶格收口——与 f1-f5 computedBody 同法）。
  const panelSrcB5 = read('src/renderer/components/task/TaskQueuePanel.vue');
  function panelComputedBody(name: string): string {
    const idx = panelSrcB5.indexOf(`const ${name} = computed`);
    assert.ok(idx > -1, `TaskQueuePanel 缺 ${name} computed（B5 实现缺口）`);
    const end = panelSrcB5.indexOf('\n});', idx);
    return panelSrcB5.slice(idx, end > -1 ? end : idx + 600);
  }
  // 取 computed(<arrow fn>) 括号内的箭头函数表达式（括号配平，兼容单行/多行 computed）。
  function panelArrowComputed(name: string): string {
    const idx = panelSrcB5.indexOf(`const ${name} = computed`);
    assert.ok(idx > -1, `TaskQueuePanel 缺 ${name} computed（B5 实现缺口）`);
    const open = panelSrcB5.indexOf('(', panelSrcB5.indexOf('computed', idx));
    assert.ok(open > -1, `${name} computed 缺括号`);
    let depth = 0;
    for (let i = open; i < panelSrcB5.length; i += 1) {
      const ch = panelSrcB5[i];
      if (ch === '(') depth += 1;
      else if (ch === ')') {
        depth -= 1;
        if (depth === 0) return panelSrcB5.slice(open + 1, i).trim();
      }
    }
    assert.ok(false, `${name} computed 括号配平失败`);
    return '';
  }

  await check('B5-01 右侧两区按任务类型彻底分家零重复渲染（§ 后台任务 只渲染非 Agent 卡；后台子 Agent 不重复第二遍）', () => {
    // ① nonAgentBackgroundTasks 行为：严格排除 local_agent / remote_agent（箭头函数真实执行）。
    const expr = panelArrowComputed('nonAgentBackgroundTasks');
    const fn = evalTsBody(`return (${expr});`, ['backgroundTaskList', 'isAgentTask'], [
      { value: [
        { taskId: 'a1', taskType: 'local_agent' },
        { taskId: 'a2', taskType: 'remote_agent' },
        { taskId: 'b1', taskType: 'local_bash' },
      ] },
      (t: { taskType?: string }) => t.taskType === 'local_agent' || t.taskType === 'remote_agent',
    ]) as () => Array<{ taskId: string }>;
    const filtered = fn().map((t) => t.taskId);
    assert.deepEqual(filtered, ['b1'], `§ 后台任务 未排除子 Agent（实际 ${filtered.join(',')}）——IR2-P1-02 双区重复必红`);
    // ② § 后台任务 模板只遍历 currentBgTasks（绝不遍历全量 backgroundTaskList）+ 无 agent 重复块。
    const bgIdx = panelSrcB5.indexOf("rightTab === 'background'");
    const bgSection = panelSrcB5.slice(bgIdx, panelSrcB5.indexOf('</section>', bgIdx));
    assert.ok(bgSection.includes('v-for="t in currentBgTasks"'), '§ 后台任务 未遍历 currentBgTasks（去重数据源缺失）');
    assert.ok(!bgSection.includes('v-for="t in backgroundTaskList"'), '§ 后台任务 仍遍历全量 backgroundTaskList（双区重复渲染必红）');
    assert.ok(!bgSection.includes('v-if="isAgentTask(t)"'), '§ 后台任务 残留 agent 类重复渲染块（L972-1001 未删）');
    assert.ok(!/function bgGroupOf\b/.test(panelSrcB5) && !/function focusBgGroup\b/.test(panelSrcB5), 'bgGroupOf/focusBgGroup 函数残留（agent 重复块未清）');
    // ③ 全量 backgroundTaskList 保留（供内部反查/watch，契约锚）。
    assert.ok(panelSrcB5.includes('const backgroundTaskList = computed(() => Object.values(sessionStore.activeBackgroundTasks));'), '全量 backgroundTaskList 反查源丢失');
  });

  await check('B5-02 后台子 Agent 计数排除于后台任务指标之外不双倍统计（真实过滤链联动：2 子 Agent → 过滤即空 → 计数 0 → 后台指标「无」不亮；subAgent 指标亮）', () => {
    // backgroundTaskCount = nonAgentBackgroundTasks.length（行为直测）。
    const countBody = panelComputedBody('backgroundTaskCount');
    assert.ok(countBody.includes('nonAgentBackgroundTasks'), 'backgroundTaskCount 未基于 nonAgentBackgroundTasks（双倍计数必红）');
    // R3-P3-08③（round-003）：旧版向 runningNonAgentBgCount 直喂 { value: [] } 属自证——本版以
    // 真实 nonAgentBackgroundTasks 过滤器的输出喂下游计数与指标，链路逐环联动可断。
    const isAgentLike = (t: { taskType?: string }): boolean => t.taskType === 'local_agent' || t.taskType === 'remote_agent';
    const nonAgentExpr = panelArrowComputed('nonAgentBackgroundTasks');
    const realFilter = (list: Array<{ taskId: string; taskType?: string; status?: string }>): Array<{ taskId: string }> =>
      (evalTsBody(`return (${nonAgentExpr});`, ['backgroundTaskList', 'isAgentTask'], [{ value: list }, isAgentLike]) as () => Array<{ taskId: string }>)();
    const twoAgents = [{ taskId: 'a1', taskType: 'local_agent' }, { taskId: 'a2', taskType: 'remote_agent' }];
    const agentsOnly = realFilter(twoAgents);
    assert.deepEqual(agentsOnly.map((t) => t.taskId), [], '2 个子 Agent 经真实过滤器仍非空（双区重复必红）');
    const mixed = realFilter([...twoAgents, { taskId: 'b1', taskType: 'local_bash' }]);
    assert.deepEqual(mixed.map((t) => t.taskId), ['b1'], '真实过滤器漏留非 Agent 任务');
    const runExpr = panelArrowComputed('runningNonAgentBgCount');
    const runWith = (list: Array<{ taskId: string }>): number =>
      (evalTsBody(`return (${runExpr});`, ['nonAgentBackgroundTasks'], [{ value: list }]) as () => number)();
    // 仅 2 个运行中子 Agent：真实过滤输出 [] → 运行中计数 0（不双倍计入后台任务）。
    assert.equal(runWith(agentsOnly), 0, '2 个子 Agent 的真实过滤链下游计数须为 0（R3-P3-08③ 必红）');
    // 正对照：混入 1 个运行中非 Agent 任务 → 计数 1（口径仍能统计真实后台命令）。
    assert.equal(runWith(mixed), 1, '运行中非 Agent 后台任务须计入 runningNonAgentBgCount');
    // 指标联动（真实过滤结果喂指标 stub）：2 子 Agent 时 backgroundMetric「无」且不亮、subAgentMetric 亮。
    const bgMetricExpr = panelArrowComputed('backgroundMetric');
    const bgMetric = (n: number, running: number): { text: string; active: boolean } =>
      (evalTsBody(`return (${bgMetricExpr});`, ['backgroundTaskCount', 'runningNonAgentBgCount'], [{ value: n }, { value: running }]) as () => { text: string; active: boolean })();
    assert.deepEqual(bgMetric(agentsOnly.length, runWith(agentsOnly)), { text: '无', active: false }, '2 子 Agent 时后台指标须「无」且不亮（双倍统计/误亮必红）');
    assert.deepEqual(bgMetric(mixed.length, runWith(mixed)), { text: '1 个任务', active: true }, '1 个运行中非 Agent 任务时后台指标须「1 个任务」且亮');
    const saMetricExpr = panelArrowComputed('subAgentMetric');
    const saMetric = (total: number, running: number): { text: string; active: boolean } =>
      (evalTsBody(`return (${saMetricExpr});`, ['subAgentGroups', 'runningSubAgentCount'], [{ value: new Array(total) }, { value: running }]) as () => { text: string; active: boolean })();
    assert.deepEqual(saMetric(2, 2), { text: '2 运行中', active: true }, '2 个运行中子 Agent 时 subAgent 指标须亮且计数正确');
    // backgroundMetric.active 改由 runningNonAgentBgCount 驱动（历史归档不再常亮）。
    const metricBody = panelComputedBody('backgroundMetric');
    assert.ok(metricBody.includes('runningNonAgentBgCount.value > 0'), 'backgroundMetric.active 未由 runningNonAgentBgCount 驱动（F-P2-01 必红）');
    // 轨徽标 live 类。
    assert.ok(panelSrcB5.includes("'rail__badge--live': runningNonAgentBgCount > 0"), '后台轨徽标缺 runningNonAgentBgCount live 绑定');
    // § 后台任务 空态判据改 nonAgentBackgroundTasks（L940）。
    assert.ok(panelSrcB5.includes('v-if="!nonAgentBackgroundTasks.length"'), '§ 后台任务 空态仍判 backgroundTaskList（L940 漏改必红）');
  });

  await check('B5-03 主会话驻留期后台子 Agent 保持三点运行动画（sending=false 但 live 卡运行 → running=true 且动画/徽标同源）', () => {
    const groups = aggregateSubAgentGroups(
      [b5ToolUse('sa1', 'tu1', '2026-12-10T00:00:01.000Z', 'agentA')],
      b5BaseOpts({ sending: false, liveBackgroundTasks: [{ taskId: 'tk1', toolUseId: 'agentA', taskType: 'local_agent', startedAt: Date.now() - 5000 }] }),
    );
    assert.equal(groups.length, 1);
    assert.equal(groups[0].running, true, 'background_waiting（sending=false）期后台子 Agent 须 running=true（三点动画停走必红）');
    // 三点动画绑 isSubAgentVisiblyRunning(g) 单源（非裸 g.running）。
    assert.ok(panelSrcB5.includes('v-if="isSubAgentVisiblyRunning(g)" class="subagent-running-dots"'), '三点动画未改绑 isSubAgentVisiblyRunning(g)（IR2-P3-07 必红）');
    assert.ok(!panelSrcB5.includes('v-if="g.running" class="subagent-running-dots"'), '残留 v-if="g.running" 三点动画（驻留期动画停走）');
    const visFn = /function isSubAgentVisiblyRunning\(g: SubAgentGroup\): boolean \{\s*return g\.running \|\| runningTaskIdForSubAgent\(g\) !== null;\s*\}/.exec(panelSrcB5);
    assert.ok(visFn, 'isSubAgentVisiblyRunning 单源口径漂移');
  });

  await check('B5-04 跨轮后更早回合已结束子 Agent 折叠归入历史抽屉（isHistorical=true，不进当前区，默认折叠计数 1）', () => {
    const all = [
      userMsg('u1', '2026-12-10T00:00:00.000Z'),
      b5ToolUse('sa1', 'tu1', '2026-12-10T00:00:01.000Z', 'agentA'),
      b5ToolResult('tr1', 'agentA', 'done', '2026-12-10T00:00:03.000Z'),
      userMsg('u2', '2026-12-10T00:00:10.000Z'),
    ];
    const boundary = computeSubAgentTurnBoundary(all);
    assert.equal(boundary, 4, 'computeSubAgentTurnBoundary 须返回最后一条 user 的下一索引');
    const groups = aggregateSubAgentGroups(all, b5BaseOpts({ turnStartIndex: boundary, sending: false }));
    assert.equal(groups.length, 1);
    assert.equal(groups[0].isHistorical, true, '旧回合已结束子 Agent 须 isHistorical=true（未归历史抽屉必红）');
    assert.equal(groups[0].running, false);
    // 分区 computed + 抽屉默认折叠 + 计数文案。
    assert.ok(panelComputedBody('historicalSubAgentGroups').includes('g.isHistorical'), 'historicalSubAgentGroups 未按 isHistorical 分区');
    assert.ok(panelComputedBody('currentSubAgentGroups').includes('!g.isHistorical'), 'currentSubAgentGroups 未按 !isHistorical 分区');
    assert.ok(panelSrcB5.includes('const subAgentHistoryCollapsed = ref(true);'), '子 Agent 历史抽屉缺默认折叠 ref(true)');
    assert.ok(panelSrcB5.includes('data-testid="subagent-history-drawer"'), '子 Agent 历史抽屉缺 data-testid');
    assert.ok(panelSrcB5.includes('历史任务（{{ historicalSubAgentGroups.length }}）'), '子 Agent 历史抽屉标题须为全角「历史任务（N）」');
  });

  await check('B5-05 跨轮后更早回合已结束非 Agent 任务归入独立历史抽屉（归档而非删除，进度/摘要/查看输出可展开）', () => {
    setActivePinia(createPinia());
    const { useSessionStore: useStore } = nodeRequire(path.join(ROOT, 'src/renderer/stores/session-store.ts')) as {
      useSessionStore: () => Record<string, any>;
    };
    const store = useStore();
    store.backgroundTasks = {
      'b5-s1': {
        b1: { taskId: 'b1', taskType: 'local_bash', status: 'completed', startedAt: 1000, finishedAt: 5000, summary: 'ok', outputFile: '/tmp/o.txt', progressHistory: [{ at: 2000, lastToolName: 'Bash' }] },
      },
    };
    const archived = store.archiveTerminalBackgroundTasks('b5-s1') as string[];
    assert.deepEqual(archived, ['b1'], 'archiveTerminalBackgroundTasks 须返回本次新归档的 taskId[]');
    assert.equal(store.backgroundTasks['b5-s1'].b1.status, 'completed', '归档不得删除终态卡（B5-05 必红）');
    assert.equal(store.backgroundTasks['b5-s1'].b1.archived, true, '终态卡须置 archived=true');
    // 幂等：再次归档返回空。
    assert.deepEqual(store.archiveTerminalBackgroundTasks('b5-s1'), [], '重复归档须幂等返回空');
    // 历史/当前分区 computed + 独立抽屉 testid。
    assert.ok(panelComputedBody('historicalBgTasks').includes('t.archived === true'), 'historicalBgTasks 未按 archived 分区');
    assert.ok(panelSrcB5.includes('data-testid="bgtask-history-drawer"'), '后台任务历史抽屉缺 data-testid');
    assert.ok(panelSrcB5.includes('历史任务（{{ historicalBgTasks.length }}）'), '后台任务历史抽屉标题须为全角「历史任务（N）」');
    // 历史抽屉内含进度时间线/摘要/查看输出模板。
    const drawerIdx = panelSrcB5.indexOf('data-testid="bgtask-history-drawer"');
    const drawer = panelSrcB5.slice(drawerIdx, panelSrcB5.indexOf('</section>', drawerIdx));
    assert.ok(drawer.includes('bg-task__timeline') && drawer.includes('查看输出</button>'), '后台历史抽屉缺进度时间线/查看输出');
  });

  await check('B5-06 点击旧回合查看过程自动展开历史抽屉定位高亮目标（子 Agent 与后台任务双通道）', () => {
    // 子 Agent：focusedSubAgentId watch 先展开历史抽屉 + 确保目标组展开。
    const saWatchIdx = panelSrcB5.indexOf('() => sessionStore.focusedSubAgentId');
    assert.ok(saWatchIdx > -1, '缺 focusedSubAgentId watch');
    const saWatch = panelSrcB5.slice(saWatchIdx, panelSrcB5.indexOf('clearFocusedSubAgent', saWatchIdx));
    assert.ok(saWatch.includes('historicalSubAgentGroups.value.some') && saWatch.includes('subAgentHistoryCollapsed.value = false'), '子 Agent 定位未先展开历史抽屉（滚动定位失败必红）');
    assert.ok(saWatch.includes('expandedGroups.value = nextExp'), '子 Agent 定位未确保目标组展开');
    // 后台任务：focusedBackgroundTaskId watch 先展开历史抽屉。
    const bgWatchIdx = panelSrcB5.indexOf('() => sessionStore.focusedBackgroundTaskId');
    assert.ok(bgWatchIdx > -1, '缺 focusedBackgroundTaskId watch');
    const bgWatch = panelSrcB5.slice(bgWatchIdx, panelSrcB5.indexOf('clearFocusedBackgroundTask', bgWatchIdx));
    assert.ok(bgWatch.includes('historicalBgTasks.value.some') && bgWatch.includes('bgTaskHistoryCollapsed.value = false'), '后台任务定位未先展开历史抽屉');
    assert.ok(bgWatch.includes('expandedBgTasks.value = nextExp'), '后台任务定位未确保目标卡展开');
  });

  await check('B5-07 后台子 Agent 首条消息落库前即按启动时刻连续计时（T0=10000 覆写 startMs，无消息也非 ⏱—）', () => {
    // T=22000：尚无子消息，live 卡 startedAt=10000 → startMs 须为 10000（非 null）。
    const groups = aggregateSubAgentGroups([], b5BaseOpts({
      sending: true,
      liveBackgroundTasks: [{ taskId: 'tk1', toolUseId: 'agentA', taskType: 'local_agent', startedAt: 10000 }],
    }));
    assert.equal(groups.length, 1, 'T0 启动但无子消息的后台子 Agent 须预建组（首消息前消失必红）');
    assert.equal(groups[0].startMs, 10000, 'startMs 须以 live 卡 startedAt 真实覆写（首消息前 ⏱— / 少算 15s 必红）');
    assert.equal(groups[0].running, true);
    // T=25000 首条子消息落库（晚于启动）：startMs 仍为 10000（不被消息时间戳覆盖）。
    const withMsg = aggregateSubAgentGroups(
      [b5ToolUse('sa1', 'tu1', new Date(25000).toISOString(), 'agentA')],
      b5BaseOpts({ sending: true, liveBackgroundTasks: [{ taskId: 'tk1', toolUseId: 'agentA', taskType: 'local_agent', startedAt: 10000 }] }),
    );
    assert.equal(withMsg[0].startMs, 10000, '首条子消息到达后 startMs 仍须以启动时刻为准（少算首轮延迟必红）');
    // 面板计时公式：(now - startMs)/1000。
    const durFn = panelSrcB5.slice(panelSrcB5.indexOf('function subAgentDurationText'), panelSrcB5.indexOf('function subAgentDurationText') + 1600);
    assert.ok(/const live = \(now\.value - g\.startMs\) \/ 1000;/.test(durFn), '实时计时公式 (now - startMs)/1000 漂移');
  });

  await check('B5-08 后台子 Agent 终态停表按三级回退优先级冻结耗时（durationMs 优先 → finishedAt-startedAt → 消息首尾差）', () => {
    // S1：usage.durationMs=18500 → 18.5s。
    const s1 = aggregateSubAgentGroups(
      [b5ToolUse('sa1', 'tu1', '2026-12-10T00:00:01.000Z', 'agentA')],
      b5BaseOpts({ liveBackgroundTasks: [{ taskId: 'tk1', toolUseId: 'agentA', taskType: 'local_agent', status: 'completed', startedAt: 1000, finishedAt: 21000, usage: { durationMs: 18500 } }] }),
    );
    assert.equal(s1[0].frozenSeconds, 18.5, 'durationMs 优先冻结 18.5s');
    assert.equal(s1[0].running, false);
    // S2：缺 durationMs，startedAt=1000/finishedAt=16000 → 15s。
    const s2 = aggregateSubAgentGroups(
      [b5ToolUse('sa2', 'tu2', '2026-12-10T00:00:01.000Z', 'agentB')],
      b5BaseOpts({ liveBackgroundTasks: [{ taskId: 'tk2', toolUseId: 'agentB', taskType: 'local_agent', status: 'completed', startedAt: 1000, finishedAt: 16000 }] }),
    );
    assert.equal(s2[0].frozenSeconds, 15, 'finishedAt-startedAt 兜底 15s');
    // S3：无 durationMs/startedAt/finishedAt，消息首尾 5000..12000 → 7s。
    const s3 = aggregateSubAgentGroups(
      [
        b5ToolUse('sa3a', 'tu3', new Date(5000).toISOString(), 'agentC'),
        b5ToolResult('sa3b', 'tu3', 'ok', new Date(12000).toISOString(), 'agentC'),
      ],
      b5BaseOpts({ liveBackgroundTasks: [{ taskId: 'tk3', toolUseId: 'agentC', taskType: 'local_agent', status: 'completed' }] }),
    );
    assert.equal(s3[0].frozenSeconds, 7, '消息首尾差兜底 7s');
    assert.equal(s3[0].running, false, '终态须停表（running=false）');
  });

  await check('B5-09 跨轮收尾任务在结束当轮保留当前区直至下轮归档（第 2 轮结束仍当前；第 3 轮后才历史）', () => {
    // Turn1 启动 A1；Turn2 期间 A1 结束（终态消息落在 Turn2 之后）。
    const all = [
      userMsg('u1', '2026-12-10T00:00:00.000Z'),
      b5ToolUse('sa1', 'tu1', '2026-12-10T00:00:01.000Z', 'agentA'),
      userMsg('u2', '2026-12-10T00:00:10.000Z'),
      b5ToolResult('tr1', 'agentA', 'done', '2026-12-10T00:00:20.000Z'), // Turn2 期间结束
    ];
    const boundary2 = computeSubAgentTurnBoundary(all); // = 3（Turn2 起点）
    const g2 = aggregateSubAgentGroups(all, b5BaseOpts({ turnStartIndex: boundary2, sending: false }));
    assert.equal(g2[0].isHistorical, false, 'Turn2 期间结束的 A1 须仍留当前区（跨轮收尾归属必红）');
    // Turn3 开始（新 user 追加）→ A1 最后活动 < Turn3 boundary → 历史。
    const all3 = [...all, userMsg('u3', '2026-12-10T00:00:30.000Z')];
    const boundary3 = computeSubAgentTurnBoundary(all3);
    const g3 = aggregateSubAgentGroups(all3, b5BaseOpts({ turnStartIndex: boundary3, sending: false }));
    assert.equal(g3[0].isHistorical, true, 'Turn3 开始后 A1 须归入历史抽屉');
    // R1-F-01（追加）：跨轮结束但持久化通知行未到——仅有 live 终态卡，finishedAt 不早于当前回合边界。
    // 主进程 forwardTransient 先于 persistTaskNotification（落库失败窗口不闭合），此时须仍留当前区。
    const liveOnly = [
      userMsg('u1', '2026-12-10T00:00:00.000Z'),
      b5ToolUse('sa1', 'tu1', '2026-12-10T00:00:01.000Z', 'agentA'),
      userMsg('u2', '2026-12-10T00:00:10.000Z'),
    ];
    const liveOnlyCard = [{
      taskId: 'tkA', toolUseId: 'agentA', taskType: 'local_agent', status: 'completed',
      finishedAt: Date.parse('2026-12-10T00:00:20.000Z'),
    }];
    const boundary2b = computeSubAgentTurnBoundary(liveOnly); // = 3
    const g2b = aggregateSubAgentGroups(liveOnly, b5BaseOpts({ turnStartIndex: boundary2b, sending: false, liveBackgroundTasks: liveOnlyCard }));
    assert.equal(g2b[0].isHistorical, false, 'Turn2 期间结束、仅 live 终态卡无通知行，须仍留当前区（R1-F-01 必红）');
    // 对照：Turn3 发送后同一卡（finishedAt 早于 Turn3 边界）应归入历史抽屉。
    const liveOnly3 = [...liveOnly, userMsg('u3', '2026-12-10T00:00:30.000Z')];
    const boundary3b = computeSubAgentTurnBoundary(liveOnly3); // = 4
    const g3b = aggregateSubAgentGroups(liveOnly3, b5BaseOpts({ turnStartIndex: boundary3b, sending: false, liveBackgroundTasks: liveOnlyCard }));
    assert.equal(g3b[0].isHistorical, true, 'Turn3 发送后同一 live 终态卡须归入历史抽屉（R1-F-01 对照）');
  });

  await check('B5-10 冷重启重开会话按持久消息还原历史子 Agent 分区（A2 当前 / A1 历史；瞬态非 Agent 卡既有清空语义不变）', () => {
    // 持久化两轮：Turn1 A1 结束；Turn2 A2 结束（A2 终态在 Turn2 内）。
    const all = [
      userMsg('u1', '2026-12-10T00:00:00.000Z'),
      b5ToolUse('a1', 'tu1', '2026-12-10T00:00:01.000Z', 'agentA'),
      b5ToolResult('r1', 'agentA', 'done', '2026-12-10T00:00:05.000Z'),
      userMsg('u2', '2026-12-10T00:00:10.000Z'),
      b5ToolUse('a2', 'tu2', '2026-12-10T00:00:11.000Z', 'agentB'),
      b5ToolResult('r2', 'agentB', 'done', '2026-12-10T00:00:20.000Z'),
    ];
    const boundary = computeSubAgentTurnBoundary(all); // = 4
    const groups = aggregateSubAgentGroups(all, b5BaseOpts({ turnStartIndex: boundary, sending: false }));
    const byId = new Map(groups.map((g) => [g.parentAgentId, g]));
    assert.equal(byId.get('agentB')?.isHistorical, false, '冷加载 A2（当前轮结束）须留当前区');
    assert.equal(byId.get('agentA')?.isHistorical, true, '冷加载 A1（旧轮结束）须归历史抽屉（全量平铺炸开必红）');
    // 瞬态非 Agent 卡：冷加载 backgroundTasks 桶为空（既有语义），历史抽屉自然为空。
    assert.equal(panelComputedBody('historicalBgTasks').includes('t.archived === true'), true, '历史后台卡分区依赖 archived 标记（冷加载瞬态清空不变）');
  });

  await check('B5-11 嵌套 L2 子 Agent 终态到达后在 L1 过程组内及时收敛且零顶层污染（childOutcomes 侧通道并入 taskOutcomes）', () => {
    // taskOutcomesByToolUseId = merge(messages, backgroundTaskList, activeSubagentChildTaskOutcomes)。
    const body = panelComputedBody('taskOutcomesByToolUseId');
    assert.ok(body.includes('mergeBackgroundTaskOutcomes'), 'taskOutcomesByToolUseId 未接入 mergeBackgroundTaskOutcomes');
    assert.ok(body.includes('sessionStore.activeSubagentChildTaskOutcomes'), '未并入嵌套 L2 终态侧通道（B5-11 必红）');
    assert.ok(body.includes('backgroundTaskList.value'), '未并入 live 终态卡');
    // 行为：L2 终态侧通道 → merge 后按 toolUseId 收敛。
    const merged = mergeBackgroundTaskOutcomes(
      [userMsg('u1')],
      [],
      { l2tu: { taskId: 'l2task', status: 'completed', title: 'L2 子任务', durationMs: 3000 } } as never,
    );
    assert.equal(merged.l2tu?.status, 'completed', 'L2 终态侧通道未收敛为 completed（L1 内永久后台运行中必红）');
    assert.equal(merged.l2tu?.durationMs, 3000, 'L2 终态耗时未透传');
    // R3-P2-06①（round-003 F4 补测）：merge 断言真实 .title——嵌套侧通道 BackgroundTaskOutcome
    // 携带 title 无 description，缺失 title 字段时实时终态标题恒退化为 taskId。
    assert.equal(merged.l2tu?.title, 'L2 子任务', `merge 未透传真实 title：${String(merged.l2tu?.title)}（R3-P2-06① 必红）`);
    const mergedTitle = mergeBackgroundTaskOutcomes(
      [userMsg('u1')],
      [],
      {
        tuBlank: { taskId: 'tk-blank', status: 'completed', title: '   ', description: '标题兜底描述' } as never,
        tuNone: { taskId: 'tk-none', status: 'stopped' } as never,
      },
    );
    assert.equal(mergedTitle.tuBlank?.title, '标题兜底描述', 'title 空白串未按 description 兜底');
    assert.equal(mergedTitle.tuNone?.title, 'tk-none', 'title/description 全缺时未回退 taskId（空标题必红）');
    // R3-P3-08④（round-003 F4 补测）：stopped / failed 终态同样及时收敛（非仅 completed 单态）。
    const mergedStops = mergeBackgroundTaskOutcomes(
      [userMsg('u1')],
      [],
      {
        tuStop: { taskId: 'tk-stop', status: 'stopped', title: '已停止任务', durationMs: null } as never,
        tuFail: { taskId: 'tk-fail', status: 'failed', title: '已失败任务', durationMs: 1200 } as never,
      },
    );
    assert.equal(mergedStops.tuStop?.status, 'stopped', 'stopped 侧通道未收敛');
    assert.equal(mergedStops.tuFail?.status, 'failed', 'failed 侧通道未收敛');
    assert.equal(mergedStops.tuFail?.durationMs, 1200, 'failed 终态耗时未透传');
    // 带 parentAgentId 的 L2 持久化通知（冷加载形态）：落库行经 buildBackgroundTaskOutcomeMap
    // 按 toolUseId 还原（ProcessGroup :task-outcomes 冷加载源），标题/终态/耗时全保真。
    const coldNotifRow = {
      id: 'cold-l2', processKind: 'system:task_notification', parentAgentId: 'tu_L1', toolUseId: 'tu_l2',
      content: JSON.stringify({ version: 1, taskId: 'cold-task', toolUseId: 'tu_l2', status: 'completed', title: 'L2 冷加载标题', durationMs: 6400 }),
    };
    const coldMap = taskNotification.buildBackgroundTaskOutcomeMap([coldNotifRow as never]);
    assert.equal(coldMap.tu_l2?.status, 'completed', '冷加载 L2 持久化行未还原终态');
    assert.equal(coldMap.tu_l2?.title, 'L2 冷加载标题', `冷加载 L2 标题退化：${String(coldMap.tu_l2?.title)}`);
    assert.equal(coldMap.tu_l2?.durationMs, 6400, '冷加载 L2 耗时丢失');
    const coldMerged = mergeBackgroundTaskOutcomes([coldNotifRow as never], [], {
      tu_l2: { taskId: 'cold-task', status: 'completed', title: '实时标题', durationMs: 6400 } as never,
    });
    assert.equal(coldMerged.tu_l2?.title, 'L2 冷加载标题', '冷加载持久化行未压过实时侧通道（持久化优先断裂）');
    // ProcessGroup 传 :task-outcomes（当前区 + 历史抽屉均传）。
    const pgBinds = panelSrcB5.match(/:task-outcomes="taskOutcomesByToolUseId"/g) ?? [];
    assert.ok(pgBinds.length >= 2, `ProcessGroup 未在当前区与历史抽屉均传 :task-outcomes（实际 ${pgBinds.length}）`);
  });

  // R3-P2-01（round-003 F4 前端补测）：单侧时间戳（仅 startedAt）不得伪造 0ms 压制子 Agent
  // 消息首尾差回退——notif 终态无 durationMs/finishedAt/usage 时，冻结耗时须回退消息首尾差。
  await check('R3-P2-01(前端) 单侧时间戳不压制首尾差回退：仅 startedAt 的 live 卡 + 无耗时通知 → 冻结耗时 = 消息首尾差 7s（绝不 0s）', () => {
    const groups = aggregateSubAgentGroups(
      [
        b5ToolUse('sa1', 'tu1', new Date(5000).toISOString(), 'agentA'),
        b5ToolResult('sr1', 'tu1', 'ok', new Date(12000).toISOString(), 'agentA'),
      ],
      b5BaseOpts({
        liveBackgroundTasks: [{ taskId: 'tk1', toolUseId: 'agentA', taskType: 'local_agent', status: 'completed', startedAt: 1000 }],
      }),
    );
    assert.equal(groups.length, 1);
    assert.equal(groups[0].frozenSeconds, 7, `单侧时间戳被伪造 0ms 压制首尾差回退：${String(groups[0].frozenSeconds)}（R3-P2-01 必红）`);
    assert.equal(groups[0].terminalStatus, 'completed', 'live 终态态漂移（前置失败）');
  });

  // R3-P2-03（round-003 F4 补测）：B1 落库的嵌套 L2 system:task_notification（parentAgentId 非空）
  // 介入主回合时，主对话流三处扫描不得被通知切断——① MessageList 流式去重切界（共享
  // computeStreamDedupStartIndex）不切界；② turnHasAssistantText 不误判「本回合无正文」；
  // ③ finalizeTurnTranslations 不中断本回合流式译文收集。顶层通知（parentAgentId 空）仍切界。
  await check('R3-P2-03 嵌套 L2 通知不切去重界/不误判无正文/不中断译文定稿（顶层通知仍切界对照）', () => {
    const uc = read('src/renderer/composables/use-chat.ts');
    const l2Notif = { id: 'n-l2', role: 'system' as const, processKind: 'system:task_notification', parentAgentId: 'tu_L1', content: '' };
    const topNotif = { ...l2Notif, id: 'n-top', parentAgentId: null };
    const msgs = [
      { id: 'u1', role: 'user' as const, eventType: 'message', processKind: 'message', parentAgentId: null, content: '' },
      { id: 'a1', role: 'assistant' as const, eventType: 'message', processKind: 'message', parentAgentId: null, content: '主流程正文', isError: false },
      l2Notif,
    ];
    // ① 共享去重切界：L2 通知不切界 → 起点 1（主流程正文仍在去重窗内）。
    assert.equal(computeStreamDedupStartIndex(msgs), 1, 'L2 通知切了去重界（主流正文跌出去重窗双显，R3-P2-03 必红）');
    assert.equal(computeStreamDedupStartIndex([msgs[0], msgs[1], topNotif]), 3, '顶层通知切界对照回归丢失');
    // ② turnHasAssistantText（use-chat 内部闭包，提取体 + store 桩行为直测）。
    const thStart = uc.indexOf('function turnHasAssistantText()');
    const thEnd = uc.indexOf('function attachResultMetadata');
    assert.ok(thStart > -1 && thEnd > thStart, 'turnHasAssistantText 提取定位失败');
    const runHasText = (list: unknown[]): boolean =>
      (evalTsBody(`${uc.slice(thStart, thEnd)}\nreturn turnHasAssistantText;`, ['store'], [{ messages: list }]) as () => boolean)();
    assert.equal(runHasText(msgs), true, 'L2 通知后主流程正文被误判无正文（ensureResultMessage 重复补落必红）');
    assert.equal(runHasText([msgs[0], msgs[1], topNotif]), false, '顶层通知切界对照回归丢失（应判无正文）');
    assert.equal(
      runHasText([msgs[0], { ...msgs[1], id: 'sa', parentAgentId: 'tu_L1', content: '子正文' }, l2Notif]),
      false,
      '子 Agent 正文被算作主流程正文（排除 parentAgentId 语义回归）',
    );
    // ③ finalizeTurnTranslations（提取体 + store/translationStore 桩行为直测）。
    const ftStart = uc.indexOf('function finalizeTurnTranslations()');
    const ftEnd = uc.indexOf('// system 子类型事件');
    assert.ok(ftStart > -1 && ftEnd > ftStart, 'finalizeTurnTranslations 提取定位失败');
    const textCalls: Array<[string, string]> = [];
    const translationStub = {
      finalizeStreamTranslation: (_sid: string, id: string, content: string): Promise<void> => {
        textCalls.push([id, content]);
        return Promise.resolve();
      },
      finalizeThinkingStreamTranslation: (): Promise<void> => Promise.resolve(),
    };
    const runFinalize = (list: unknown[]): void => {
      textCalls.length = 0;
      const fn = evalTsBody(`${uc.slice(ftStart, ftEnd)}\nreturn finalizeTurnTranslations;`, ['store', 'translationStore'], [
        { activeSession: { id: 'p2-03-s' }, messages: list },
        translationStub,
      ]) as () => void;
      fn();
    };
    runFinalize(msgs);
    assert.deepEqual(textCalls, [['a1', '主流程正文']], `L2 通知中断本回合译文收集：${JSON.stringify(textCalls)}（R3-P2-03 必红）`);
    runFinalize([msgs[0], msgs[1], topNotif]);
    assert.deepEqual(textCalls, [], '顶层通知未切断收集窗（对照回归丢失——译文跨触发头吃进前序轮）');
  });

  // R3-P2-05（round-003 F4 补测）：liveTerminalInCurrentTurn 豁免精确化——archived:true 不豁免、
  // 已有持久化通知以消息索引分区为权威、跨时钟偏移经 clockOffsetMs 对齐、SQLite 整秒截断不误判、
  // turnStartIndex > length 越界守卫（绝不抛 TypeError）。
  await check('R3-P2-05 liveTerminalInCurrentTurn 五边界精确：archived/已有 notif 不豁免、clockOffsetMs 对齐、整秒截断不误拉回、越界不抛', () => {
    const ts = (ms: number): string => new Date(ms).toISOString();
    // ① archived:true + 旧通知已落 Turn1：豁免关闭 → 按消息索引归历史（旧实现误拉回当前区）。
    const archivedTurn = [
      userMsg('u1', ts(0)),
      b5ToolUse('c1', 'tu1', ts(1000), 'agentA'),
      b5msg({ id: 'n1', role: 'system', eventType: 'system', processKind: 'system:task_notification', content: JSON.stringify({ version: 1, taskId: 'tkA', toolUseId: 'agentA', status: 'completed', title: '已归档任务', durationMs: null }), createdAt: ts(2000) }),
      userMsg('u2', ts(4000)),
    ];
    const bArch = computeSubAgentTurnBoundary(archivedTurn);
    const gArch = aggregateSubAgentGroups(archivedTurn, b5BaseOpts({
      turnStartIndex: bArch, sending: false,
      liveBackgroundTasks: [{ taskId: 'tkA', toolUseId: 'agentA', taskType: 'local_agent', status: 'completed', finishedAt: Date.parse(ts(5000)), archived: true }],
    }));
    assert.equal(gArch.length, 1);
    assert.equal(gArch[0].isHistorical, true, 'archived:true 的旧回合子 Agent 被误拉回当前区（R3-P2-05 必红）');
    // ② 已有旧 notif（未 archived）：消息索引分区为权威 → 历史豁免不再启用。
    const notifTurn = [
      userMsg('u1', ts(0)),
      b5ToolUse('c1', 'tu1', ts(1000), 'agentA'),
      b5msg({ id: 'n2', role: 'system', eventType: 'system', processKind: 'system:task_notification', content: JSON.stringify({ version: 1, taskId: 'tkB', toolUseId: 'agentA', status: 'completed', title: '旧通知任务', durationMs: null }), createdAt: ts(2000) }),
      userMsg('u2', ts(4000)),
    ];
    const bNotif = computeSubAgentTurnBoundary(notifTurn);
    const gNotif = aggregateSubAgentGroups(notifTurn, b5BaseOpts({
      turnStartIndex: bNotif, sending: false,
      liveBackgroundTasks: [{ taskId: 'tkB', toolUseId: 'agentA', taskType: 'local_agent', status: 'completed', finishedAt: Date.parse(ts(5000)) }],
    }));
    assert.equal(gNotif[0].isHistorical, true, '已有持久化通知仍被 live 豁免拉回当前区（消息索引权威断裂必红）');
    assert.equal(gNotif[0].terminalStatus, 'completed', '已有 notif 时终态未按通知收敛（前置失败）');
    // ③ 跨时钟偏移：客户端慢 500ms——offset 0 豁免失效（误归历史）、+500 对齐后豁免生效（留当前区）。
    const clockTurn = [
      userMsg('u1', ts(0)),
      b5ToolUse('c1', 'tu1', ts(1000), 'agentA'),
      userMsg('u2', ts(4000)),
    ];
    const bClock = computeSubAgentTurnBoundary(clockTurn); // = 3
    const liveSlow = [{ taskId: 'tkC', toolUseId: 'agentA', taskType: 'local_agent', status: 'completed', finishedAt: Date.parse(ts(3500)) }];
    const gOff0 = aggregateSubAgentGroups(clockTurn, b5BaseOpts({ turnStartIndex: bClock, sending: false, liveBackgroundTasks: liveSlow }));
    assert.equal(gOff0[0].isHistorical, true, '无偏移时慢客户端终态卡应按索引归历史（对照）');
    const gOff500 = aggregateSubAgentGroups(clockTurn, b5BaseOpts({ turnStartIndex: bClock, sending: false, liveBackgroundTasks: liveSlow, clockOffsetMs: 500 }));
    assert.equal(gOff500[0].isHistorical, false, 'clockOffsetMs 对齐后 R1-F-01 目标窗豁免失效（跨钟域误判必红）');
    // ④ SQLite 整秒截断：结束 00:00:30.250（客户端）、Turn2 边界同秒截断 00:00:30.000（服务端）——
    //    finishedAt >= boundaryMs 豁免生效，Turn1 已结束卡不被误拉回的历史对照与当前窗保真并存。
    const truncTurn = [
      userMsg('u1', ts(0)),
      b5ToolUse('c1', 'tu1', ts(1000), 'agentA'),
      userMsg('u2', '2026-12-10T00:00:30.000Z'),
    ];
    const bTrunc = computeSubAgentTurnBoundary(truncTurn);
    const gTrunc = aggregateSubAgentGroups(truncTurn, b5BaseOpts({
      turnStartIndex: bTrunc, sending: false,
      liveBackgroundTasks: [{ taskId: 'tkD', toolUseId: 'agentA', taskType: 'local_agent', status: 'completed', finishedAt: Date.parse('2026-12-10T00:00:30.250Z') }],
    }));
    assert.equal(gTrunc[0].isHistorical, false, '整秒截断边界下豁免失效（R1-F-01 窗内卡被误判历史必红）');
    // ④b R4-P3-02(前端) 同秒截断对照：同样的「finishedAt 30.250 ≥ boundaryMs 30.000」窗内卡，
    //    一旦带持久化 notif（消息索引分区为权威）或 archived:true（归档分支接管），豁免必须关闭，
    //    Turn1 历史卡保持 isHistorical === true。突变 notif/archived 收窄条件（subagent-groups.ts:483-490）
    //    让豁免覆盖这两类卡，本组必红。
    const truncNotifTurn = [
      userMsg('u1', ts(0)),
      b5ToolUse('c1', 'tu1', ts(1000), 'agentA'),
      b5msg({ id: 'n-trunc', role: 'system', eventType: 'system', processKind: 'system:task_notification', content: JSON.stringify({ version: 1, taskId: 'tkD2', toolUseId: 'agentA', status: 'completed', title: '同秒截断旧通知', durationMs: null }), createdAt: ts(29000) }),
      userMsg('u2', '2026-12-10T00:00:30.000Z'),
    ];
    const bTruncNotif = computeSubAgentTurnBoundary(truncNotifTurn); // = 4
    const gTruncNotif = aggregateSubAgentGroups(truncNotifTurn, b5BaseOpts({
      turnStartIndex: bTruncNotif, sending: false,
      liveBackgroundTasks: [{ taskId: 'tkD2', toolUseId: 'agentA', taskType: 'local_agent', status: 'completed', finishedAt: Date.parse('2026-12-10T00:00:30.250Z') }],
    }));
    assert.equal(gTruncNotif.length, 1);
    assert.equal(gTruncNotif[0].isHistorical, true, '同秒截断窗内卡带 notif 时豁免未关闭（Turn1 历史卡被误拉回当前区必红）');
    const gTruncArchived = aggregateSubAgentGroups(truncTurn, b5BaseOpts({
      turnStartIndex: bTrunc, sending: false,
      liveBackgroundTasks: [{ taskId: 'tkD', toolUseId: 'agentA', taskType: 'local_agent', status: 'completed', finishedAt: Date.parse('2026-12-10T00:00:30.250Z'), archived: true }],
    }));
    assert.equal(gTruncArchived[0].isHistorical, true, '同秒截断窗内卡 archived:true 时豁免未关闭（归档历史卡被误拉回当前区必红）');
    // ④c R4-P3-02(前端) 接线校验：TaskQueuePanel.vue 向 aggregateSubAgentGroups 透传
    //    clockOffsetMs: sessionStore.activeTurnClockOffset（否则 ③ 的跨钟域对齐在真实面板失效）。
    const aggCall = /aggregateSubAgentGroups\(sessionStore\.messages,\s*\{([\s\S]*?)\n  \}\),/.exec(panelSrcB5);
    assert.ok(aggCall, 'TaskQueuePanel aggregateSubAgentGroups 调用块提取失败（clockOffsetMs 接线落点漂移）');
    assert.ok(
      /clockOffsetMs:\s*sessionStore\.activeTurnClockOffset/.test(aggCall![1]!),
      'TaskQueuePanel 未向 aggregateSubAgentGroups 传递 clockOffsetMs: sessionStore.activeTurnClockOffset（跨钟域对齐接线断裂必红）',
    );
    // ⑤ turnStartIndex > 消息总数：boundaryMs 守卫生效，绝不抛 TypeError。
    const gOob = aggregateSubAgentGroups(clockTurn, b5BaseOpts({ turnStartIndex: 7, sending: false, liveBackgroundTasks: liveSlow }));
    assert.equal(gOob.length, 1, '越界 turnStartIndex 丢组（守卫误删组必红）');
    assert.equal(gOob[0].isHistorical, true, '越界时豁免应恒 false（组按索引归历史）');
  });

  await check('B5-12 发送新消息失败回滚恢复刚归档的当前轮终态任务（unarchive 还原回当前区，抽屉计数回退）', () => {
    setActivePinia(createPinia());
    const { useSessionStore: useStore } = nodeRequire(path.join(ROOT, 'src/renderer/stores/session-store.ts')) as {
      useSessionStore: () => Record<string, any>;
    };
    const store = useStore();
    store.backgroundTasks = { 'b5-s1': { b1: { taskId: 'b1', taskType: 'local_bash', status: 'completed' } } };
    const archived = store.archiveTerminalBackgroundTasks('b5-s1') as string[];
    assert.deepEqual(archived, ['b1']);
    assert.equal(store.backgroundTasks['b5-s1'].b1.archived, true);
    // 回滚：反归档本次新归档的 id。
    store.unarchiveBackgroundTasks('b5-s1', archived);
    assert.equal(store.backgroundTasks['b5-s1'].b1.archived, false, '发送失败回滚未恢复归档（B5-12 必红）');
    // use-chat 接线：sendMessage 归档 + catch 反归档。
    const uc = read('src/renderer/composables/use-chat.ts');
    assert.ok(/newlyArchivedBgIds = store\.archiveTerminalBackgroundTasks\(sessionId\)/.test(uc), 'use-chat 发送边界未调 archiveTerminalBackgroundTasks');
    assert.ok(/store\.unarchiveBackgroundTasks\(sessionId, newlyArchivedBgIds\)/.test(uc), 'use-chat 失败回滚未调 unarchiveBackgroundTasks');
    assert.ok(!/store\.clearBackgroundTasks\(sessionId\)/.test(uc), 'use-chat 发送边界仍走旧删除法（B5-05/12 必红）');
  });

  await check('B5-13 会话撤回整桶清理旧回合后台任务卡不留僵尸卡片（session_rewound 仍 clearAllBackgroundTasks；更早持久化子 Agent 正常聚合）', () => {
    const uc = read('src/renderer/composables/use-chat.ts');
    const rewIdx = uc.indexOf("payload.event.type === 'session_rewound'");
    assert.ok(rewIdx > -1, 'session_rewound 分支缺失');
    const rewSeg = uc.slice(rewIdx, uc.indexOf('return;', rewIdx));
    assert.ok(rewSeg.includes('store.clearAllBackgroundTasks(sid)'), '撤回分支缺 clearAllBackgroundTasks（引入归档后整桶清理丢失必红）');
    // store 行为：clearAll 整桶删除（含归档终态卡与运行卡）。
    setActivePinia(createPinia());
    const { useSessionStore: useStore } = nodeRequire(path.join(ROOT, 'src/renderer/stores/session-store.ts')) as {
      useSessionStore: () => Record<string, any>;
    };
    const store = useStore();
    store.backgroundTasks = {
      'b5-s1': {
        b1: { taskId: 'b1', status: 'completed', archived: true },
        b2: { taskId: 'b2' },
      },
    };
    store.clearAllBackgroundTasks('b5-s1');
    assert.equal(store.backgroundTasks['b5-s1'], undefined, '撤回整桶清理未清空（僵尸卡片残留必红）');
  });

  await check('B5-14 跨轮发送新消息时运行中旧任务置顶可见不截断记录（running 恒 isHistorical=false，startMs 不跳变）', () => {
    const all = [
      userMsg('u1', '2026-12-10T00:00:00.000Z'),
      b5ToolUse('a1', 'tu1', '2026-12-10T00:00:01.000Z', 'agentA'),
      b5ToolUse('a2', 'tu2', '2026-12-10T00:00:02.000Z', 'agentA'),
      b5ToolUse('a3', 'tu3', '2026-12-10T00:00:03.000Z', 'agentA'),
      userMsg('u2', '2026-12-10T00:00:10.000Z'),
    ];
    const boundary = computeSubAgentTurnBoundary(all);
    const groups = aggregateSubAgentGroups(all, b5BaseOpts({
      turnStartIndex: boundary,
      sending: true,
      liveBackgroundTasks: [{ taskId: 'tk1', toolUseId: 'agentA', taskType: 'local_agent', startedAt: 500 }],
    }));
    assert.equal(groups[0].isHistorical, false, '运行中旧任务跨轮须留当前区（隐藏/裁切必红）');
    assert.equal(groups[0].running, true);
    assert.equal(groups[0].startMs, 500, '运行中旧任务计时起点须维持启动时刻（向后跳变必红）');
    // 3 条过程记录完整保留（不截断）。
    const totalMsgs = groups[0].items.reduce((sum, it) => sum + (it.type === 'fold' ? (it.messages?.length ?? 0) : 1), 0);
    assert.equal(totalMsgs, 3, `运行中旧任务已产出 3 条记录须完整保留（实际 ${totalMsgs}）`);
  });

  await check('B5-15 切走再切回空闲会话维持原有历史抽屉分区不平铺炸开（分区纯函数仅依赖 messages，切会话 100% 一致）', () => {
    const all = [
      userMsg('u1', '2026-12-10T00:00:00.000Z'),
      b5ToolUse('a1', 'tu1', '2026-12-10T00:00:01.000Z', 'agentA'),
      b5ToolResult('r1', 'agentA', 'done', '2026-12-10T00:00:05.000Z'),
      userMsg('u2', '2026-12-10T00:00:10.000Z'),
      b5ToolUse('a2', 'tu2', '2026-12-10T00:00:11.000Z', 'agentB'),
      b5ToolResult('r2', 'agentB', 'done', '2026-12-10T00:00:20.000Z'),
    ];
    // 切走（switchSession 会重置 store.turnStartIndex=0）再切回：分区边界由 messages 重算，恒一致。
    const b1 = computeSubAgentTurnBoundary(all);
    const b2 = computeSubAgentTurnBoundary(all);
    assert.equal(b1, b2, 'computeSubAgentTurnBoundary 须为纯函数（切会话重入结果一致）');
    const groups = aggregateSubAgentGroups(all, b5BaseOpts({ turnStartIndex: b1, sending: false }));
    const hist = groups.filter((g) => g.isHistorical).map((g) => g.parentAgentId);
    const cur = groups.filter((g) => !g.isHistorical).map((g) => g.parentAgentId);
    assert.deepEqual(hist, ['agentA'], '切回后 A1 须仍在历史抽屉');
    assert.deepEqual(cur, ['agentB'], '切回后 A2 须仍在当前区');
    // 面板用 computeSubAgentTurnBoundary（不依赖 store.turnStartIndex 重置）。
    assert.ok(panelSrcB5.includes('computeSubAgentTurnBoundary(sessionStore.messages)'), '面板未用 computeSubAgentTurnBoundary（切会话平铺炸开必红）');
    assert.ok(panelSrcB5.includes('turnStartIndex: subAgentTurnBoundary.value'), 'aggregateSubAgentGroups 未传 subAgentTurnBoundary');
    assert.ok(!panelSrcB5.includes('turnStartIndex: sessionStore.turnStartIndex'), '面板仍传 store.turnStartIndex（切会话分区丢失）');
    // 切会话复位抽屉折叠态。
    const swIdx = panelSrcB5.indexOf('() => sessionStore.activeSession?.id');
    const swSeg = panelSrcB5.slice(swIdx, swIdx + 500);
    assert.ok(swSeg.includes('subAgentHistoryCollapsed.value = true') && swSeg.includes('bgTaskHistoryCollapsed.value = true'), '切会话未复位抽屉折叠态');
  });

  await check('B5-16 历史回合中断的前台子 Agent 在后续新回合发送时不僵尸复活（running=false + 历史归属 + 不跳表）', () => {
    // Turn1 前台同步子 Agent A_int 被中断（无父 tool_result），Turn2 用户发新消息 sending=true。
    const all = [
      userMsg('u1', '2026-12-10T00:00:00.000Z'),
      b5ToolUse('pu', 'agentInt', '2026-12-10T00:00:01.000Z'), // 父派发（主流程，无 parentAgentId）
      b5ToolUse('ci', 'tuInner', '2026-12-10T00:00:02.000Z', 'agentInt'),
      userMsg('u2', '2026-12-10T00:00:10.000Z'), // Turn2 起点
    ];
    const boundary = computeSubAgentTurnBoundary(all);
    const groups = aggregateSubAgentGroups(all, b5BaseOpts({ turnStartIndex: boundary, sending: true }));
    assert.equal(groups.length, 1);
    assert.equal(groups[0].running, false, '历史中断前台组在 sending=true 时须 running=false（僵尸复活必红）');
    assert.equal(groups[0].isHistorical, true, '历史中断前台组须归历史抽屉（跳回当前区必红）');
    // 面板计时防复活早退：isHistorical 且非可见运行 → 冻结耗时（在 L68 实时分支之前）。
    const durFn = panelSrcB5.slice(panelSrcB5.indexOf('function subAgentDurationText'), panelSrcB5.indexOf('function subAgentDurationText') + 1600);
    const histIdx = durFn.indexOf('if (g.isHistorical && !runningTaskIdForSubAgent(g))');
    const liveIdx = durFn.indexOf('if (!g.terminalStatus && sessionStore.sending && g.startMs)');
    assert.ok(histIdx > -1, 'subAgentDurationText 缺 isHistorical 防复活早退（F-P1-01 必红）');
    assert.ok(histIdx < liveIdx, 'isHistorical 早退须在 L68 实时计时分支之前（否则僵尸跳表）');
    assert.ok(durFn.includes('const frozenLive = lastLiveByGroup.value[g.parentAgentId];'), '防复活早退未取 lastLiveByGroup 冻结值');
    // L68 原字面零改动（保 tdd-task-subagent-hold-stop:709）。
    assert.ok(panelSrcB5.includes('if (!g.terminalStatus && sessionStore.sending && g.startMs) {'), 'L68 实时计时分支原字面被改（契约钉必红）');
    // lastLiveByGroup watch 跳过 isHistorical。
    const watchIdx = panelSrcB5.indexOf('() => sessionStore.sending,');
    const watchSeg = panelSrcB5.slice(watchIdx, watchIdx + 1600);
    assert.ok(watchSeg.includes('if (g.isHistorical) continue;'), 'lastLiveByGroup watch 未跳过 isHistorical（F-P1-01 必红）');
  });

  await check('B5-Guard 高敏护栏：markCompleted 恰 4 处 / bgTaskDurationText 单源裁决 / computeSubAgentTurnBoundary 导出', () => {
    const uc = read('src/renderer/composables/use-chat.ts');
    const markCount = (uc.match(/store\.markCompleted\(/g) ?? []).length;
    assert.equal(markCount, 4, `use-chat markCompleted 调用数漂移：${markCount} ≠ 4`);
    // bgTaskDurationText 复用 resolveTaskDurationMs（F-P2-02）。
    const durFn = panelSrcB5.slice(panelSrcB5.indexOf('function bgTaskDurationText'), panelSrcB5.indexOf('function bgTaskDurationText') + 500);
    assert.ok(durFn.includes('resolveTaskDurationMs(t.usage?.durationMs, t.startedAt, t.finishedAt)'), 'bgTaskDurationText 未复用 resolveTaskDurationMs（F-P2-02 必红）');
    // computeSubAgentTurnBoundary 已导出。
    assert.equal(typeof (subagentGroups as unknown as Record<string, unknown>).computeSubAgentTurnBoundary, 'function', 'subagent-groups 缺导出 computeSubAgentTurnBoundary');
  });

  // ════════════════════════════════════════════════════════════════════════════
  // §B6 网页版双端重连对账、快照终态水合（B6-01/02(前端水合层)/06/07/08/09）
  // 用例正本 = 02-test-cases.md §B6（9 条，禁止删减/合并/弱化）：
  //   B6-02(主进程载荷) + B6-04 + B6-05 由后端卷 / 全量门禁 / CDP 链覆盖。
  // 机制：真实 useSessionStore（pinia 隔离实例）+ 直接调用 applyRunningOverview /
  //   applyRuntimeSnapshot / clearProjectionMirrors，喂可控 seqSnapshot 与快照对象；
  //   不启动 Electron，序号表为模块级（同一进程跨 store 实例存续，用唯一 sid 隔离）。
  // ════════════════════════════════════════════════════════════════════════════
  console.log('\n=== §B6 重连对账与快照终态水合（真实 store 行为）===');

  /** 新建干净 store 并为 sid 播种「断线前后台驻留中」本地态。 */
  function seedResident(sid: string): Record<string, any> {
    setActivePinia(createPinia());
    const { useSessionStore: useStore } = nodeRequire(path.join(ROOT, 'src/renderer/stores/session-store.ts')) as {
      useSessionStore: () => Record<string, any>;
    };
    const store = useStore();
    store.activeSession = { id: 'active-A' };
    const seq = store.residencySeqSnapshot() as Record<string, number>;
    // 通过事件源建立驻留，序号 +1（模拟断线前真实后台事件），再用快照固化。
    store.applyBackgroundResidency(sid, true, ['t-1'], ['tu-1'], 'event');
    store.backgroundTasks[sid] = {
      't-1': { taskId: 't-1', taskType: 'local_bash', startedAt: 1000 }, // !status 非终态卡
      't-done': { taskId: 't-done', taskType: 'local_bash', startedAt: 900, status: 'completed' }, // 终态卡保留
    };
    seq[sid] = (store.residencySeqSnapshot() as Record<string, number>)[sid];
    return store;
  }

  await check('B6-01 WS 重连对账：概览不含非当前会话 B（驻留/计数 1/未终态卡）→ 驻留清、计数归 0、未终态卡清、终态卡保留，呼吸灯熄灭', () => {
    const sid = 'b6-01-B';
    const store = seedResident(sid);
    const seq = store.residencySeqSnapshot() as Record<string, number>;
    store.applyRunningOverview([], seq); // 空概览即「B 已结束」——同时覆盖 B6-07 空数组不清场早退
    assert.equal(store.backgroundResidingBySession[sid], false, 'B6-01 驻留态未清（僵尸呼吸灯不灭必红）');
    assert.equal(store.backgroundResidencyTaskCounts[sid], 0, 'B6-01 驻留任务计数未归 0');
    assert.equal(store.backgroundTasks[sid]?.['t-1'], undefined, 'B6-01 未终态残留任务卡未清');
    assert.equal(store.backgroundTasks[sid]?.['t-done']?.status, 'completed', 'B6-01 终态卡被误删（应保留至归档）');
    // 结构断言：差集清口段在循环之后、仅 seqSnapshot != null 时生效。
    const src = read('src/renderer/stores/session-store.ts');
    const method = src.slice(src.indexOf('applyRunningOverview('), src.indexOf('noteTurnEndedServer('));
    assert.ok(method.includes('overviewBgSessionIds'), 'applyRunningOverview 缺 overviewBgSessionIds 记录');
    assert.ok(method.includes('deletedSessionIds[sid] === true'), '差集清口缺已删会话拒清门（F-P2-03 必红）');
    assert.ok(method.includes('backgroundResidencySeq[sid] ?? 0') && method.includes('seqSnapshot[sid] ?? 0'), '差集清口缺模块级序号守卫（B6-09 必红）');
    assert.ok(method.includes("'hydrate'"), '差集清口未走 applyBackgroundResidency(hydrate)');
    assert.ok(method.indexOf('overviewBgSessionIds.add') < method.indexOf('for (const sid of localBgCandidates)'), '差集清口须在概览遍历之后');
  });

  await check('B6-07 运行概览为空数组 [] 时批量清理 B/C 两会话全部驻留态与未终态卡（零早退）', () => {
    const s1 = 'b6-07-B', s2 = 'b6-07-C';
    const st = seedResident(s1); // 返回 active store，同实例内继续播种 s2（不重建 pinia）
    st.applyBackgroundResidency(s2, true, ['t-2'], [], 'event');
    st.backgroundTasks[s2] = { 't-2': { taskId: 't-2', startedAt: 1000 } };
    const seq = st.residencySeqSnapshot() as Record<string, number>;
    st.applyRunningOverview([], seq); // 关键：空数组，不得早退
    assert.equal(st.backgroundResidingBySession[s1], false, 'B6-07 B 驻留态未清（空概览早退必红）');
    assert.equal(st.backgroundResidencyTaskCounts[s1], 0, 'B6-07 B 计数未归 0');
    assert.equal(st.backgroundTasks[s1]?.['t-1'], undefined, 'B6-07 B 未终态卡残留');
    assert.equal(st.backgroundResidingBySession[s2], false, 'B6-07 C 驻留态未清（空概览早退必红）');
    assert.equal(st.backgroundResidencyTaskCounts[s2], 0, 'B6-07 C 计数未归 0');
    assert.equal(st.backgroundTasks[s2]?.['t-2'], undefined, 'B6-07 C 未终态卡残留');
    // 源码反钉：差集清口之前不得存在 `overview.length === 0` 早退。
    const src = read('src/renderer/stores/session-store.ts');
    const method = src.slice(src.indexOf('applyRunningOverview('), src.indexOf('noteTurnEndedServer('));
    assert.ok(!/if\s*\(\s*list\.length\s*===?\s*0\s*\)/.test(method), 'applyRunningOverview 含空数组早退（B6-07 必红）');
    assert.ok(!/if\s*\(!list\.length|list\.length\s*==\s*0/.test(method), '差集清口被 length 早退旁路');
  });

  await check('B6-09 慢回包序号守卫：概览请求后 B 实时事件把 seq 5→6，旧空概览回包不得抹零新一轮驻留/计数/任务卡', () => {
    const sid = 'b6-09-B';
    const store = seedResident(sid);
    // 请求前快照：当前 seq（seedResident 事件 +1）。
    const seqAtRequest = store.residencySeqSnapshot() as Record<string, number>;
    // 回包到达前：实时事件使 seq 递增，并进入新一轮后台运行。
    store.applyBackgroundResidency(sid, true, ['t-new'], ['tu-new'], 'event');
    store.backgroundTasks[sid]['t-new'] = { taskId: 't-new', startedAt: 2000 };
    // 旧空概览回包携带请求时刻 seq。
    store.applyRunningOverview([], seqAtRequest);
    assert.equal(store.backgroundResidingBySession[sid], true, 'B6-09 旧回包抹零新一轮驻留态（序号守卫失效必红）');
    assert.equal(store.backgroundResidencyTaskCounts[sid], 1, 'B6-09 新一轮运行计数被抹零');
    assert.ok(store.backgroundTasks[sid]?.['t-new'], 'B6-09 新一轮任务卡被误删');
  });

  // R3-P1-02（round-003 F4 重写）：旧版 B6-08 只做 4 条中文注释/负正则文本检查，M-B6-4 突变
  //（catch 内折算空数组清盘）100% 保持绿灯。本版直接驱动 web-bridge 导出的真实对账薄函数
  // reconcileRunningOverviewAndSnapshot：注入会 reject 的 getRunningOverview 桩跑一轮对账，
  // 断言不抛未捕获异常且本地运行中驻留态与任务卡完好保留；桩切回 resolve([]) 再跑一轮，
  // 断言正常清口——突变「吞错折算 []」下第一轮必红。
  await check('B6-08 概览拉取失败不折算为空数组（真实对账函数）：reject 桩不抛异常且驻留态/未终态卡完整保留，resolve([]) 桩正常清口', async () => {
    const sid = 'b6-08-B';
    const store = seedResident(sid);
    const beforeTasks = store.backgroundTasks[sid];
    assert.ok(beforeTasks && beforeTasks['t-1'] && !beforeTasks['t-1'].status, '前置失败：seedResident 未建立驻留态夹具');
    // ① reject 桩：getRunningOverview 永远拒绝 → 对账函数须吞掉异常正常返回（不致命），
    //    且本地运行中驻留态 / 计数 / 未终态卡 / 终态卡全数保留（绝不当作 [] 清理）。
    const rejectApi = {
      getRunningOverview: () => Promise.reject(new Error('web 桥断线：概览拉取失败')),
      getRuntimeSnapshot: async () => null,
    };
    await assert.doesNotReject(
      () => reconcileRunningOverviewAndSnapshot(store as never, rejectApi as never),
      '概览拉取 reject 时对账函数抛出未捕获异常（不致命语义断裂）',
    );
    assert.equal(store.backgroundResidingBySession[sid], true, '对账失败后驻留态被误清（M-B6-4 突变必红）');
    assert.equal(store.backgroundResidencyTaskCounts[sid], 1, '对账失败后驻留计数被误清');
    assert.ok(store.backgroundTasks[sid]?.['t-1'], '对账失败后未终态任务卡被误清（M-B6-4 突变必红）');
    assert.equal(store.backgroundTasks[sid]?.['t-done']?.status, 'completed', '对账失败后终态卡被误删');
    // ② 同一函数、桩切回 resolve([])：正常空概览 → 差集清口（驻留/计数/未终态卡清、终态卡保留）。
    const emptyApi = {
      getRunningOverview: async () => [],
      getRuntimeSnapshot: async () => null,
    };
    await assert.doesNotReject(() => reconcileRunningOverviewAndSnapshot(store as never, emptyApi as never));
    assert.equal(store.backgroundResidingBySession[sid], false, 'resolve([]) 后驻留态未清（对账函数未消费回包）');
    assert.equal(store.backgroundResidencyTaskCounts[sid], 0, 'resolve([]) 后驻留计数未归 0');
    assert.equal(store.backgroundTasks[sid]?.['t-1'], undefined, 'resolve([]) 后未终态卡未清');
    assert.equal(store.backgroundTasks[sid]?.['t-done']?.status, 'completed', 'resolve([]) 后终态卡被误删（应保留至归档）');
  });

  await check('B6-02(前端水合层) 快照终态 4+1 字段完整水合：finishedAt 时钟折算 / usage/summary/outputFile/progressDescription / description 非空保护', () => {
    const sid = 'b6-02-s1';
    setActivePinia(createPinia());
    const store = (nodeRequire(path.join(ROOT, 'src/renderer/stores/session-store.ts')) as { useSessionStore: () => Record<string, any> }).useSessionStore();
    // 可控时钟：钉住 Date.now，令 snapOffset = snap.serverNow - Date.now() 恒为精确 5000，
    // 杜绝真实时钟 1ms 漂移使 finishedAt 断言 flaky（失败三分流：flaky → 可控时钟）。
    const realNow = Date.now;
    const clientNow = 1_700_000_000_000;
    (Date as unknown as { now: () => number }).now = () => clientNow;
    try {
      const serverNow = clientNow + 5000; // snapOffset = 5000（精确）
      const finishedServer = serverNow - 3000; // 服务端终态时刻
      const snap = {
        sessionId: sid, generation: 1, startedAt: serverNow - 14200, serverNow,
        phase: 'generating', streamText: '', streamTextLength: 0, truncatedText: false,
        streamThinking: '', streamThinkingLength: 0, truncatedThinking: false,
        streamTool: {}, truncatedTool: {}, apiRetry: null, stalled: null,
        backgroundTasks: {
          't-bash': {
            taskId: 't-bash', startedAtServer: serverNow - 14200, status: 'completed',
            description: '', // 空串不得覆盖本地已有主标题
            progressDescription: '步骤 2/3：检查中',
            finishedAt: finishedServer,
            usage: { durationMs: 14200, toolUses: 3, totalTokens: 100 },
            summary: '打包检查完成',
            outputFile: '  /tmp/real-output.txt  ', // 空白串归一化
          },
        },
        endedAt: serverNow - 3000, outcome: 'success',
        backgroundResiding: false, backgroundActiveTaskIds: [], backgroundableToolUseIds: [],
        interruptedThinkingBridge: null,
      };
      // 本地已有主标题卡（事件建立，信息更全）。
      store.backgroundTasks[sid] = { 't-bash': { taskId: 't-bash', description: '真实主标题', startedAt: 100 } };
      store.applyRuntimeSnapshot(snap as any, undefined);
      const t = store.backgroundTasks[sid]['t-bash'];
      assert.equal(t.description, '真实主标题', '快照空串 description 覆写本地非空标题（必红）');
      assert.equal(t.progressDescription, '步骤 2/3：检查中', 'progressDescription 未水合');
      assert.equal(t.usage?.durationMs, 14200, 'usage.durationMs 未水合');
      assert.equal(t.summary, '打包检查完成', 'summary 未水合');
      assert.equal(t.outputFile, '/tmp/real-output.txt', 'outputFile 未 trim 归一化');
      // finishedAt = max(hydrated.startedAt, task.finishedAt - snapOffset)；本地 startedAt=100，
      // snapOffset 精确 5000 ⇒ finishedAt = finishedServer - 5000（远大于 100，精确可断言）。
      const expectedFinished = Math.max(100, finishedServer - 5000);
      assert.equal(t.finishedAt, expectedFinished, `finishedAt 未按 snapOffset 折算（期望 ${expectedFinished}，实际 ${t.finishedAt}）`);
      assert.ok(t.finishedAt >= 100, 'finishedAt 早于 startedAt（负耗时防护失效）');
    } finally {
      (Date as unknown as { now: () => number }).now = realNow;
    }
  });

  await check('B6-06 快照 outputFile 为空白串时不渲染无效「查看输出」按钮（水合层归一化 + 模板判空双保险）', () => {
    const sid = 'b6-06-s1';
    setActivePinia(createPinia());
    const store = (nodeRequire(path.join(ROOT, 'src/renderer/stores/session-store.ts')) as { useSessionStore: () => Record<string, any> }).useSessionStore();
    const serverNow = Date.now();
    const base = {
      sessionId: sid, generation: 1, startedAt: serverNow - 5000, serverNow,
      phase: 'generating', streamText: '', streamTextLength: 0, truncatedText: false,
      streamThinking: '', streamThinkingLength: 0, truncatedThinking: false,
      streamTool: {}, truncatedTool: {}, apiRetry: null, stalled: null,
      backgroundTasks: { 't-blank': { taskId: 't-blank', startedAtServer: serverNow - 5000, status: 'completed', finishedAt: serverNow - 100, summary: '完成', outputFile: '   ' } },
      endedAt: serverNow - 100, outcome: 'success',
      backgroundResiding: false, backgroundActiveTaskIds: [], backgroundableToolUseIds: [], interruptedThinkingBridge: null,
    };
    store.applyRuntimeSnapshot(base as any, undefined);
    assert.ok(!store.backgroundTasks[sid]['t-blank'].outputFile, '空白串 outputFile 被水合为有效值（无效按钮必红）');
    // 模板正/负门：v-if t.status && t.outputFile 必须存在（空白串 falsy → 不渲染按钮）。
    assert.ok(/t\.status\s*&&\s*t\.outputFile/.test(panelSrcB5), 'TaskQueuePanel 查看输出按钮缺判空门（B6-06 必红）');
    // 源码钉：水合 outputFile 必须 trim 归一化（空白串 falsy 不落卡，与 .trim() || undefined 等价语义）。
    const src = read('src/renderer/stores/session-store.ts');
    const apply = src.slice(src.indexOf('applyRuntimeSnapshot('), src.indexOf('noteTurnEndedServer('));
    assert.ok(apply.includes('task.outputFile.trim()'), 'applyRuntimeSnapshot outputFile 未 trim 归一化');
  });

  await check('B6-03(结构钉) 双端对称：主进程快照保留窗 5 字段齐全 + web-bridge/preload 三处只读映射 + 三处 clearProjectionMirrors 对称透传 residencySeq', () => {
    const src = read('src/renderer/stores/session-store.ts');
    const web = read('src/renderer/web/web-bridge.ts');
    const chat = read('src/renderer/pages/ChatPage.vue');
    const uc = read('src/renderer/composables/use-chat.ts');
    const preload = read('src/preload/api.ts');
    const proj = read('src/main/modules/turn-projection.ts');
    // 主进程投影 5 字段（B1 已落地，B6 复核终验）。
    for (const field of ['progressDescription', 'finishedAt', 'usage', 'summary', 'outputFile']) {
      assert.ok(proj.includes(`${field}?:`) || proj.includes(`${field}:`), `主进程投影缺字段 ${field}`);
      assert.ok(preload.includes(`${field}?:`), `preload 快照视图缺字段 ${field}`);
    }
    // 三处 clearProjectionMirrors 对称透传 residencySeq（第 4 处 rewind 保持单参）。
    assert.ok(/clearProjectionMirrors\(current\.id,\s*residencySeq\)/.test(web), 'web-bridge clearProjectionMirrors 未透传 residencySeq');
    assert.ok(/clearProjectionMirrors\(active\.id,\s*residencySeq\)/.test(chat), 'ChatPage clearProjectionMirrors 未透传 residencySeq');
    assert.ok(/this\.clearProjectionMirrors\(session\.id,\s*residencySeq\)/.test(src), 'switchSession clearProjectionMirrors 未透传 residencySeq');
    assert.ok(/store\.clearProjectionMirrors\(sid\)/.test(uc), 'use-chat rewind 强制清理被误改为透传（须单参无条件）');
    // 签名带可选守卫。
    assert.ok(/clearProjectionMirrors\(sessionId:\s*string,\s*seqSnapshot\?:/.test(src), 'clearProjectionMirrors 缺可选 seqSnapshot 守卫');
    // 桥接只读映射（网页端读输出与桌面端同一 RPC）。
    assert.ok(web.includes('readTaskOutput: IPC_CHANNELS.TASK_OUTPUT_READ'), 'web-bridge 缺 readTaskOutput 只读映射');
  });

  // G3 修复（R1-W-01）：B6-03「双端归档对称」红条件自动化承载补齐——persisted_message 接线钉。
  // 既有 B6-03 结构钉只覆盖水合对称（5 字段/三处映射/序号透传），不覆盖归档；前端审查岗曾把
  // use-chat.ts L473 改 no-op 后 7 个静态门禁全绿。本钉锚定权威落库回落点后的归档分支，突变该行
  // 即必红；与本地发送路径 L1489 的调用严格区分（窗口截取到紧邻的 else 分支）。
  await check('B6-03(结构钉·归档对称) persisted_message 分支双端归档接线在位（role=user ∧ processKind≠user:steer → archiveTerminalBackgroundTasks 幂等归档）', () => {
    const uc = read('src/renderer/composables/use-chat.ts');
    const anchor = uc.indexOf('applyPersistedMessageEvent(store, payload.sessionId, payload.event.message);');
    assert.ok(anchor > -1, 'use-chat 缺 persisted_message 权威落库回落点（归档接线前提失效）');
    const elseIdx = uc.indexOf('} else {', anchor);
    const seg = uc.slice(anchor, elseIdx > anchor ? elseIdx : anchor + 900);
    // ① 归档调用在位（突变点：把 use-chat.ts L473 改 no-op 必红）。
    assert.ok(
      /store\.archiveTerminalBackgroundTasks\(\s*payload\.sessionId\s*\)/.test(seg),
      'persisted_message 分支缺 store.archiveTerminalBackgroundTasks(payload.sessionId) 归档调用（B6-03 双端归档对称必红）',
    );
    // ② 双判据同时在位：user 角色 + 排除 user:steer（引导轮不归档）。
    assert.ok(/pm\.role === 'user'/.test(seg), '归档门缺 role === \'user\' 判据（非用户消息误归档必红）');
    assert.ok(/pm\.processKind !== 'user:steer'/.test(seg), '归档门缺 processKind !== \'user:steer\' 判据（引导轮误归档必红）');
  });

  // R3-P2-02（round-003 F4 补测）：队列自动派发/立即执行只发 QUEUE_EVENT 'user_message_created'
  //（不发 CHAT_EVENT 'persisted_message'，use-chat 归档钩子只监听后者）——task-store 必须在该
  // 事件里无条件补齐非 Agent 终态归档（不限 isActive，覆盖后台队列会话），排除 user:steer。
  // 行为面：真实 taskStore.handleQueueEvent + 真实 sessionStore（pinia 隔离实例）。
  await check('R3-P2-02 队列 user_message_created 补齐归档：当前与非当前会话终态卡均 archived=true、user:steer 不归档、重复派发幂等', async () => {
    setActivePinia(createPinia());
    const { useSessionStore: useStore } = nodeRequire(path.join(ROOT, 'src/renderer/stores/session-store.ts')) as {
      useSessionStore: () => Record<string, any>;
    };
    const { useTaskStore } = nodeRequire(path.join(ROOT, 'src/renderer/stores/task-store.ts')) as {
      useTaskStore: () => Record<string, any>;
    };
    const sessionStore = useStore();
    const taskStore = useTaskStore();
    // nameSource: 'custom' 阻断首轮自动命名链路（isUpgradableSession 早退，零 LLM 副作用）。
    sessionStore.activeSession = { id: 'p2-02-A', name: 'P2-02 夹具', nameSource: 'custom' };
    sessionStore.backgroundTasks = {
      'p2-02-A': { doneA: { taskId: 'doneA', taskType: 'local_bash', status: 'completed', startedAt: 1000 } },
      'p2-02-B': { doneB: { taskId: 'doneB', taskType: 'local_bash', status: 'completed', startedAt: 1000 } },
    };
    const mkMsg = (id: string, sid: string, processKind: string): Record<string, unknown> => ({
      id, sessionId: sid, role: 'user', content: '新回合', eventType: 'message', processKind,
      parentAgentId: null, toolUseId: null, title: null, isError: false, costUsd: null,
      durationMs: null, endedAt: null, createdAt: new Date().toISOString(), rawEvent: null, parentTaskId: null,
    });
    // ① 当前会话：队列派发新回合 → 终态卡归档。
    taskStore.handleQueueEvent({ sessionId: 'p2-02-A', type: 'user_message_created', data: { message: mkMsg('m-a', 'p2-02-A', 'message') } } as never);
    assert.equal(sessionStore.backgroundTasks['p2-02-A'].doneA.archived, true, '当前会话队列派发未归档终态卡（R3-P2-02 必红）');
    assert.equal(sessionStore.messages.some((m: { id: string }) => m.id === 'm-a'), true, '前置失败：队列 user 消息未入列（addMessage 链断裂）');
    // ② 非当前会话（后台队列自动派发形态）：同样归档（不限 isActive）。
    taskStore.handleQueueEvent({ sessionId: 'p2-02-B', type: 'user_message_created', data: { message: mkMsg('m-b', 'p2-02-B', 'message') } } as never);
    assert.equal(sessionStore.backgroundTasks['p2-02-B'].doneB.archived, true, '非当前（后台队列）会话未归档——不限 isActive 断裂必红');
    assert.equal(sessionStore.messages.some((m: { id: string }) => m.id === 'm-b'), false, '非当前会话消息串入当前列表（P1-4 归属守卫回归）');
    // ③ user:steer 不归档（插话不构成回合边界）。
    sessionStore.backgroundTasks['p2-02-A'].doneA.archived = false;
    taskStore.handleQueueEvent({ sessionId: 'p2-02-A', type: 'user_message_created', data: { message: mkMsg('m-steer', 'p2-02-A', 'user:steer') } } as never);
    assert.equal(sessionStore.backgroundTasks['p2-02-A'].doneA.archived, false, 'user:steer 误触发归档（插话归档必红）');
    // ④ 幂等：重复派发同 id 消息不产生二次归档副作用（任务卡数不变）。
    const before = Object.keys(sessionStore.backgroundTasks['p2-02-A']).length;
    taskStore.handleQueueEvent({ sessionId: 'p2-02-A', type: 'user_message_created', data: { message: mkMsg('m-a', 'p2-02-A', 'message') } } as never);
    assert.equal(Object.keys(sessionStore.backgroundTasks['p2-02-A']).length, before, '重复派发新增/删除任务卡（归档幂等断裂）');
  });

  console.log(`\nverify 结果：${pass} passed, ${fail} failed`);
  if (fail > 0) {
    console.log('失败清单：');
    for (const n of failedNames) console.log(`  - ${n}`);
  }
  console.log('[B3 停止按钮权限收口与输入框上方极简单行分类提示 + B4 主对话流去噪/实时终态融合/长图导出一致] ' + (fail === 0 ? '✅ 全部通过' : '❌ 存在失败'));
}

main()
  .then(() => {
    process.exit(fail > 0 ? 1 : 0);
  })
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
