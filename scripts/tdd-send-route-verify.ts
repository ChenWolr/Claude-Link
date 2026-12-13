// tdd-send-route-verify.ts
// 2026-11-15 eight-issues 批次点 A2「发送路由：队列活跃→入队」契约脚本。
// 用例正本 = docs/plans/2026-11-15-eight-issues-batch/03b-test-cases-renderer.md §2：
//   · A2-1 发送路由判据矩阵行为直测（兼规范 T2.4 正本，两域共用本脚本）：
//     判据单源 = ChatPage.vue 的 hasQueuedOrCountdownTasks / hasRunningBackgroundTasks /
//     sendRoute 三个 computed 代码体（本脚本真实切片源码组装可求值函数，判据与实现同源防
//     手写镜像漂移；R1-P1-09 修复后恢复真实切片——2026-12-03 round1 评审指认常量伪装
//     `{ cond: "route === 'enqueue'" }` + `void taskStore` 空壳假绿已废除），灌入 setActivePinia
//     真实 store（tdd-queue-tasks-sync T1-D 渲染层 store 直测先例）；
//   · A2-2 发送入口分流接线钉（两入口收敛 emit('send')→handleSend；enqueue=TASK_ADD 全链桥
//     形状；enqueue 分支零 beginUserTurn；判据三输入绑定主进程权威源）；
//   · A2-7 边界行 1/2（渲染层判据无 standbyReason 判读；standby 熔断待命=直发；行 3 的
//     CDP-C 场景归 T1B/T1C 点，不在本脚本）。
// P4/R1 契约同步（2026-12-03）：排单态派生不含引擎 running（R1-P1-09 反例：running 混入曾把
// 运行中 Steer 封死）；queueToggleOn 为纯用户显式开关由调用方显式传入；队列未亮前台忙=steer。
// 运行：npx tsx scripts/tdd-send-route-verify.ts（登记 scripts/selftest-static-list.txt）。
// 红线：ChatInput.vue 全文件零改动（disabled 表达式被 regression-tests.ts 正则逐字钉）——本脚本
// 只读钉其两入口收敛形态，不修改该文件；taskStore.addTask / TASK_ADD 全链不动。
import { readFileSync } from 'node:fs';
import { resolveComposerSendRoute } from '../src/shared/composer-ui';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import * as url from 'node:url';

const req = createRequire(import.meta.url);
const repoRoot = path.join(url.fileURLToPath(new URL('.', import.meta.url)), '..');
const read = (rel: string): string => readFileSync(path.join(repoRoot, rel), 'utf8');

let passed = 0;
let failed = 0;
function check(name: string, fn: () => void): void {
  try {
    fn();
    passed += 1;
    console.log(`  PASS ${name}`);
  } catch (e) {
    failed += 1;
    console.log(`  FAIL ${name} — ${(e instanceof Error ? e.message : String(e)).slice(0, 300)}`);
  }
}
function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(msg);
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function assertEqual(actual: any, expected: any, msg: string): void {
  assert(actual === expected, `${msg}（实际=${String(actual)} 期望=${String(expected)}）`);
}

const chatPageSrc = read('src/renderer/pages/ChatPage.vue');
const chatInputSrc = read('src/renderer/components/chat/ChatInput.vue');
const taskStoreSrc = read('src/renderer/stores/task-store.ts');
const appSrc = read('src/renderer/App.vue');

// ── 真实切片（R1-P1-09 修复恢复）：从 ChatPage.vue 切出三个判据 computed 代码体 ──
// 切片器：anchor 起始、terminator 终止（含 terminator 本体）。
function sliceBlock(anchor: string, terminator: string, label: string): string {
  const start = chatPageSrc.indexOf(anchor);
  assert(start > -1, `ChatPage.vue 缺 ${label} 起始锚（${anchor}）——判据实现漂移`);
  const end = chatPageSrc.indexOf(terminator, start);
  assert(end > -1, `ChatPage.vue 缺 ${label} 终止锚（${terminator}）——切片器需随实现复核`);
  return chatPageSrc.slice(start, end + terminator.length);
}
const hasBgSrc = sliceBlock('const hasRunningBackgroundTasks = computed', '\n', 'hasRunningBackgroundTasks computed');
const queuedSrc = sliceBlock('const hasQueuedOrCountdownTasks = computed', '\n});', 'hasQueuedOrCountdownTasks computed');
const routeSrc = sliceBlock('const sendRoute = computed', '\n}));', 'sendRoute computed');

// 组装可求值路由函数：切片源码即函数体（与实现逐字同源，零手写镜像）。
// 入参对照 ChatPage 作用域：taskStore/store 为真实 Pinia 实例与活动会话键面，queueEnabled/
// queueToggleOn/sending 以 { value } ref 形态传入（切片读 .value），activeEdit/draftText/
// draftAttachments 以恒定非编辑态非空草稿 stub 传入（路由矩阵聚焦队列判据维度）。
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function buildRouteFn(): any {
  const evalSrc = `${hasBgSrc}\n${queuedSrc}\n${routeSrc}\nreturn sendRoute.value;`;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return new Function(
    'computed', 'taskStore', 'store', 'resolveComposerSendRoute', 'queueEnabled', 'queueToggleOn', 'sending',
    'activeEdit', 'draftText', 'draftAttachments',
    evalSrc,
  );
}
// 切片源码逐字调用 Vue computed(...)——夹具注入惰性求值等价实现（getter 语义，零改写切片）。
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function stubComputed(fn: () => any): { value: any } {
  return { get value() { return fn(); } };
}

// ── 渲染层 store 直测夹具（对齐 tdd-activity-f1-f5 makeTaskHarness：独立 pinia +
// window.claudeLink stub；pinia/task-store 经同一 createRequire 引入保证单实例）──
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let taskStoreMod: any = null;
let piniaMod: any = null;
try {
  taskStoreMod = req('../src/renderer/stores/task-store');
  piniaMod = req('pinia');
} catch {
  taskStoreMod = null;
  piniaMod = null;
}

const S1 = 'sess-route-a2';
function baseQueueState(): Record<string, unknown> {
  return { sessionId: '', status: 'standby', standbyReason: null, countdownRemaining: 0, currentTaskId: null };
}
function setQueueState(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  store: any,
  patch: Partial<{ sessionId: string; status: string; countdownRemaining: number }>,
): void {
  store.queueState = { ...baseQueueState(), ...patch } as never;
}
function freshStore(): unknown {
  piniaMod.setActivePinia(piniaMod.createPinia());
  return taskStoreMod.useTaskStore();
}

// 路由 3 输出面（真实切片消费）：sending/queueEnabled/queueToggleOn + sessionId。
type Route = 'enqueue' | 'direct_send' | 'steer';
function makeRouteCase(): {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  store: any;
  route: (input: { sending: boolean; queueEnabled: boolean; queueToggleOn: boolean; sessionId: string }) => Route;
} {
  assert(taskStoreMod && piniaMod, 'task-store/pinia 模块加载失败');
  const store = freshStore();
  const factory = buildRouteFn();
  return {
    store,
    // 活动会话键面 stub：切片仅读 store.activeSession?.id（session-store 的唯一判据入口，
    // 键派生面）；队列三输入直绑下方真实 pinia taskStore。
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    route: (input) => factory(
      stubComputed,
      store,
      { activeSession: { id: input.sessionId } },
      resolveComposerSendRoute,
      { value: input.queueEnabled },
      { value: input.queueToggleOn },
      { value: input.sending },
      { value: undefined },                 // activeEdit：非编辑态
      { value: 'e2e-msg' },                 // draftText：非空（disabled 分支由真值表直测承载）
      { value: [] },                        // draftAttachments：空
    ) as Route,
  };
}

console.log('\n=== A2-1 判据真实切片与单源形态（R1-P1-09 修复恢复，零常量伪装） ===');
check('A2-1 切片锚：ChatPage 调用 resolveComposerSendRoute + resolveComposerSlotAction，sendRoute 切片委托 shared 真值表且消费 hasQueuedOrCountdownTasks/hasRunningBackgroundTasks', () => {
  assert(chatPageSrc.includes('resolveComposerSendRoute({'), 'ChatPage 缺真值表路由调用（判据单源未落地）');
  assert(chatPageSrc.includes('resolveComposerSlotAction({'), 'ChatPage 缺槽位判定调用（P4 5 态槽位未落地）');
  assert(routeSrc.includes('resolveComposerSendRoute('), 'sendRoute 切片未委托 shared 真值表');
  assert(routeSrc.includes('hasQueuedOrCountdownTasks.value') && routeSrc.includes('hasRunningBackgroundTasks.value'), 'sendRoute 切片未消费排单态/后台派生（判据面断链）');
});

console.log('\n=== A2-1 判据矩阵行为直测（真实 pinia taskStore 灌入 + 真实切片求值） ===');
check('A2-1 store 夹具可用（task-store 模块在 tsx 下可加载）', () => {
  assert(taskStoreMod && typeof taskStoreMod.useTaskStore === 'function' && piniaMod, 'task-store/pinia 模块加载失败，行为直测不可用');
});

// 矩阵（A2-1 八格 + P4/R1 新语义行）：期望按当前真值表契约——
//  · 队列亮（queueEnabled && 用户显式点亮 toggle）：前台忙[a]/后台未结[b]/排单态[c] 任一 → enqueue，全空闲 → direct；
//  · 排单态派生（切片 hasQueuedOrCountdownTasks）只含 countdown/未暂停 pending/未知，不含引擎 running（R1-P1-09 反例）；
//  · 队列未亮：前台忙 → steer（P5 中途引导），空闲 → direct；总开关关 toggle 残留 → 未亮语义。
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const PENDING_TASK = { id: 't1', prompt: 'p1', paused: false, status: 'pending' } as any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const PAUSED_TASK = { id: 't2', prompt: 'p2', paused: true, status: 'pending' } as any;
const MATRIX: Array<{
  name: string;
  queueEnabled: boolean;
  queueToggleOn: boolean;
  sending: boolean;
  status: string;
  known: boolean;
  tasks?: unknown[];
  stateSession?: string;
  expected: Route;
}> = [
  { name: 'toggle亮+countdown → enqueue（条件 c）', queueEnabled: true, queueToggleOn: true, sending: false, status: 'countdown', known: true, expected: 'enqueue' },
  { name: 'toggle亮+引擎running+sending=false → direct（running 不再并入选单态——R1-P1-09 反例必红行）', queueEnabled: true, queueToggleOn: true, sending: false, status: 'running', known: true, expected: 'direct_send' },
  { name: 'toggle亮+running+sending=true → enqueue（条件 a 前台忙）', queueEnabled: true, queueToggleOn: true, sending: true, status: 'running', known: true, expected: 'enqueue' },
  { name: 'toggle亮+未暂停pending → enqueue（条件 c）', queueEnabled: true, queueToggleOn: true, sending: false, status: 'standby', known: true, tasks: [PENDING_TASK], expected: 'enqueue' },
  { name: 'toggle亮+仅paused pending → direct（P4.2 边界：paused 不算排单态）', queueEnabled: true, queueToggleOn: true, sending: false, status: 'standby', known: true, tasks: [PAUSED_TASK], expected: 'direct_send' },
  { name: 'toggle亮+unknown（恢复门未过）→ enqueue（保守侧）', queueEnabled: true, queueToggleOn: true, sending: false, status: 'standby', known: false, expected: 'enqueue' },
  { name: 'toggle亮+三条件全空闲 → direct（TC08 上个任务已完整做完不入队干等）', queueEnabled: true, queueToggleOn: true, sending: false, status: 'standby', known: true, expected: 'direct_send' },
  { name: 'toggle亮+他属会话countdown（无 pending）→ direct（queueState.sessionId 不匹配不计入）', queueEnabled: true, queueToggleOn: true, sending: false, status: 'countdown', known: true, stateSession: 'other-sess', expected: 'direct_send' },
  { name: 'toggle灭+countdown → direct（排单态不再强制拉亮开关——R1-P1-09 反例必红行）', queueEnabled: true, queueToggleOn: false, sending: false, status: 'countdown', known: true, expected: 'direct_send' },
  { name: 'toggle灭+running+sending=true → steer（运行中中途引导可达——R1-P1-09 核心反例必红行）', queueEnabled: true, queueToggleOn: false, sending: true, status: 'running', known: true, expected: 'steer' },
  { name: 'toggle灭+standby+sending → steer（P5 常态路由）', queueEnabled: true, queueToggleOn: false, sending: true, status: 'standby', known: true, expected: 'steer' },
  { name: 'toggle灭+standby+空闲 → direct', queueEnabled: true, queueToggleOn: false, sending: false, status: 'standby', known: true, expected: 'direct_send' },
  { name: '总开关关+toggle残留亮+sending → steer（effectiveQueueOn 关→常态路由）', queueEnabled: false, queueToggleOn: true, sending: true, status: 'standby', known: true, expected: 'steer' },
  { name: '总开关关+toggle残留亮+countdown+空闲 → direct（A2.3 恒直发）', queueEnabled: false, queueToggleOn: true, sending: false, status: 'countdown', known: true, expected: 'direct_send' },
];

for (const cell of MATRIX) {
  check(`A2-1 矩阵：${cell.name}`, () => {
    const { store, route } = makeRouteCase();
    // known 铺设：known=true → loadOverview 已成功（ready 位按会话键控）；
    // known=false → 不铺设（fresh store 未拉取）。
    if (cell.known) {
      store.overviewReadyBySession[S1] = true;
      store.overviewFailedBySession[S1] = false;
    }
    if (cell.tasks) store.tasks = [...cell.tasks];
    setQueueState(store, { sessionId: cell.stateSession ?? S1, status: cell.status });
    const got = route({ queueEnabled: cell.queueEnabled, queueToggleOn: cell.queueToggleOn, sending: cell.sending, sessionId: S1 });
    assertEqual(got, cell.expected, '路由输出不符');
  });
}

console.log('\n=== A2-1 判据绑定钉（三输入直绑真实 taskStore + R1 反例负断言） ===');
check('A2-1 绑定钉：排单态切片直绑 taskStore（queueStateKnown/queueState/tasks）+ 后台派生绑 store.activeBackgroundTaskCount + 判据零 standbyReason', () => {
  assert(queuedSrc.includes('taskStore.queueStateKnown('), '排单态切片未绑 taskStore.queueStateKnown（恢复门输入断链）');
  assert(queuedSrc.includes('taskStore.queueState.'), '排单态切片未绑 taskStore.queueState（主进程权威快照输入断链）');
  assert(queuedSrc.includes('taskStore.tasks.'), '排单态切片未绑 taskStore.tasks（pending 任务输入断链）');
  assert(hasBgSrc.includes('store.activeBackgroundTaskCount'), '后台派生未绑 sessionStore.activeBackgroundTaskCount（主进程快照输入断链）');
  assert(!queuedSrc.includes('standbyReason') && !routeSrc.includes('standbyReason'), '判据切片读 standbyReason（熔断待命与空态必须统一直发，判据不感知）');
});
check('A2-1 R1-P1-09 负断言：排单态切片不含引擎 running 判据；sendRoute 切片传 isEditingValidTarget（R1-P1-10）', () => {
  assert(!queuedSrc.includes("'running'"), "排单态切片混入 status === 'running'（引擎 running 强制拉亮队列/封死 Steer——R1-P1-09 反例回潮）");
  assert(routeSrc.includes('isEditingValidTarget: Boolean(activeEdit.value && !activeEdit.value.invalid)'), 'sendRoute 切片未传 isEditingValidTarget（R1-P1-10 编辑提交路由断链）');
});

console.log('\n=== A2-1 store 行为：queueStateKnown 由 loadOverview 结果驱动（主进程权威） ===');
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function makeKnownHarness(getQueueOverview: (sessionId: string) => Promise<unknown>): any {
  assert(taskStoreMod && piniaMod, 'task-store/pinia 模块加载失败');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const g = globalThis as any;
  const prevWindow = g.window;
  g.window = { claudeLink: { getQueueOverview } };
  const store = freshStore();
  return { store, restore: () => { g.window = prevWindow; } };
}
const knownTasks: Array<[string, () => Promise<void>]> = [];
knownTasks.push([
  'A2-1 行为：loadOverview 成功 → queueStateKnown=true（该会话过恢复门）',
  async () => {
    const h = makeKnownHarness(async (sid: string) => ({
      tasks: [], executed: [], state: { ...baseQueueState(), sessionId: sid, status: 'standby' },
    }));
    try {
      assertEqual(h.store.queueStateKnown('fresh-sess'), false, '未拉取会话须 unknown');
      await h.store.loadOverview(S1);
      assertEqual(h.store.queueStateKnown(S1), true, 'loadOverview 成功后须 known');
      assertEqual(h.store.overviewReadyBySession[S1], true, '成功须置 overviewReadyBySession');
      assertEqual(h.store.overviewFailedBySession[S1], false, '成功须清 overviewFailedBySession');
    } finally { h.restore(); }
  },
]);
knownTasks.push([
  'A2-1 行为：loadOverview 失败 → queueStateKnown=false（保守侧：ready 不置位，failed 标记由 A3 ensureOverviewReady 落）',
  async () => {
    const h = makeKnownHarness(async () => { throw new Error('队列 IPC 断'); });
    try {
      await h.store.loadOverview(S1);
      assertEqual(h.store.queueStateKnown(S1), false, '失败会话须 unknown（A2 保守侧入队）');
      assert(h.store.overviewReadyBySession[S1] !== true, '失败不得置 ready（未成功过门）');
    } finally { h.restore(); }
  },
]);

console.log('\n=== A2-2 发送入口分流接线钉 ===');
check('A2-2 钉①：ChatInput 两入口（按钮 submit / Enter 分支）均收敛 emit(\'send\')，父级 @send="handleSend"', () => {
  const submitIdx = chatInputSrc.indexOf('function submit(): void {');
  assert(submitIdx > -1, 'ChatInput 缺 submit 函数（两入口收敛点）');
  const submitBody = chatInputSrc.slice(submitIdx, chatInputSrc.indexOf('}', submitIdx) + 1);
  assert(submitBody.includes("emit('send')"), "submit 须 emit('send')（按钮与 Enter 共用收敛点）");
  const keydownIdx = chatInputSrc.indexOf('function handleKeydown');
  assert(keydownIdx > -1, 'ChatInput 缺 handleKeydown');
  // handleKeydown 内有两个 Enter 分支（slash 菜单选中 / 发送）；钉发送分支=调 submit() 的那个。
  let enterSendFound = false;
  let probe = keydownIdx;
  for (;;) {
    const idx = chatInputSrc.indexOf("if (e.key === 'Enter' && !e.shiftKey) {", probe);
    if (idx === -1) break;
    const body = chatInputSrc.slice(idx, chatInputSrc.indexOf('}', idx) + 1);
    if (body.includes('submit()')) { enterSendFound = true; break; }
    probe = idx + 1;
  }
  assert(enterSendFound, 'Enter 发送分支须调 submit()（与按钮同入口）');
  // P7（2026-12-01）：@send 收敛点扩为编辑态路由三元（非编辑态仍 handleSend()）。
  assert(chatPageSrc.includes('@send=') && chatPageSrc.includes('handleSend()'), 'ChatPage 须以 @send 接线 handleSend（编辑态路由同收敛）');
});
check('A2-2 钉②：enqueue 分支调 taskStore.addTask(sessionId, payload)（TASK_ADD 全链桥），steer 分支走 steerMessage、direct 分支走 sendMessage；payload 含附件 ids+clientMessageId', () => {
  const ifIdx = chatPageSrc.indexOf("if (route === 'edit_submit') {");
  assert(ifIdx > -1, '路由分发块被改动（缺 edit_submit 分支头）');
  const blockEnd = chatPageSrc.indexOf('} finally {', ifIdx);
  assert(blockEnd > ifIdx, '路由块收尾缺失');
  const block = chatPageSrc.slice(ifIdx, blockEnd);
  assert(block.includes("} else if (route === 'enqueue') {"), '路由块缺 enqueue 分支');
  assert(block.includes("} else if (route === 'steer') {"), '路由块缺 steer 分支');
  const enqAt = block.indexOf("route === 'enqueue'");
  const steerAt = block.indexOf("route === 'steer'");
  assert(enqAt > -1 && steerAt > enqAt, '分支顺序破坏（enqueue 须先于 steer）');
  const enqBranch = block.slice(enqAt, steerAt);
  assert(enqBranch.includes('ok = await taskStore.addTask(sessionId, payload)'), 'enqueue 分支须走 taskStore.addTask（TASK_ADD 全链）');
  const steerBranch = block.slice(steerAt);
  assert(steerBranch.includes('ok = await steerMessage(sessionId, payload)'), 'steer 分支须走 steerMessage');
  assert(block.includes('ok = await sendMessage(payload)'), 'direct/edit_submit 分支须走 sendMessage');
  const payloadFn = chatPageSrc.slice(chatPageSrc.indexOf('function buildPayload()'), chatPageSrc.indexOf('function handleSend'));
  assert(payloadFn.includes('attachmentIds'), 'buildPayload 须带 attachmentIds（TASK_ADD 附件链）');
  assert(payloadFn.includes('clientMessageId: crypto.randomUUID()'), 'buildPayload 须带 clientMessageId（幂等索引）');
});
check('A2-2 钉③：enqueue 分支不触发 beginUserTurn（ChatPage 全文件无 beginUserTurn 调用形态）', () => {
  assert(!/beginUserTurn\s*\(/.test(chatPageSrc), 'ChatPage 不得出现 beginUserTurn( 调用（渲染层无直发前置触发权）');
});
check('A2-2 钉④：判据三输入绑定主进程权威源——queueState←loadOverview 回包+QUEUE_EVENT 订阅；sending←useChat；queueEnabled←configStore.config', () => {
  assert(taskStoreSrc.includes('this.queueState = overview.state;'), 'queueState 快照源须为 getQueueOverview 回包');
  assert(appSrc.includes('onQueueEvent(') && appSrc.includes('taskStore.handleQueueEvent'), 'QUEUE_EVENT 须经 App.vue 全局订阅进 taskStore');
  assert(chatPageSrc.includes('taskStore.queueState') || chatPageSrc.includes('taskStore.'), '判据状态源须绑 taskStore（主进程快照/事件驱动字段）');
  // P5（2026-12-01）：useChat 解构增 steerMessage（中途引导）——sending 仍来自 useChat。
  assert(chatPageSrc.includes('const { sending, error, lastFailedBySession, sendMessage, steerMessage, abort } = useChat();'), 'sending 须来自 useChat（store.runningSessions 事件派生）');
  assert(chatPageSrc.includes('configStore.config.queueEnabled === true'), 'queueEnabled 须来自 configStore.config 权威');
});
// round-001 B7 批撞钉最小同步（R1-P1-10/P1-12 / B2+B5 批申报变更）：handleSend 签名增 opts 参数，
// 锚点随签名收窄为前缀形态；断言语义不变（仍切 handleSend 函数体查无本地计时臆断）。
check('A2-2 钉⑤：handleSend 路由块无渲染层臆断分支（无计时器/估算参与路由）', () => {
  const sendAt = chatPageSrc.indexOf('async function handleSend(');
  assert(sendAt > -1, 'ChatPage 缺 handleSend');
  const sendBody = chatPageSrc.slice(sendAt, chatPageSrc.indexOf('\n}', sendAt) + 1);
  assert(!/setTimeout|setInterval|Date\.now|performance\.now/.test(sendBody), 'handleSend 不得含本地计时/估算（判据三输入全主进程权威）');
});

console.log('\n=== A2-7 边界行 1/2（判据层兜底 + 无 standbyReason 判读；行 3 归 CDP-C） ===');
check('A2-7 边界行 1（P4 四路）：路由持久化出口 addTask 恰一次 + sendMessage 出口在位；steer 分支在位；无本地计时臆断', () => {
  const sendAt = chatPageSrc.indexOf('async function handleSend(');
  assert(sendAt > -1, 'ChatPage 缺 handleSend');
  const sendBody = chatPageSrc.slice(sendAt, chatPageSrc.indexOf('\n}', sendAt) + 1);
  const addTaskCalls = sendBody.match(/taskStore\.addTask\(/g) ?? [];
  assertEqual(addTaskCalls.length, 1, 'handleSend 路由块 addTask 调用须恰一次');
  // P5/P4：direct 与 edit_submit 两分支共用 sendMessage 持久化出口（steer 为 P5 新增直发语义）。
  assert((sendBody.match(/await sendMessage\(/g) ?? []).length >= 1, '路由块 sendMessage 持久化出口缺失');
  assert(/steerMessage\(/.test(sendBody), '路由块缺 steer 分支（P5 中途引导）');
  assert(!/setTimeout|setInterval|Date\.now|performance\.now/.test(sendBody), '路由块不得含本地计时/估算');
});
check('A2-7 边界行 2：standby 熔断待命=直发，standbyReason 不参与判据；矩阵直测 toggle亮+standby 全空闲 → direct', () => {
  for (const seg of [queuedSrc, routeSrc]) {
    assert(!seg.includes('standbyReason'), '判据切片不得读 standbyReason（standby 熔断待命与空态统一直发）');
  }
  const { store, route } = makeRouteCase();
  store.overviewReadyBySession[S1] = true;
  store.overviewFailedBySession[S1] = false;
  setQueueState(store, { sessionId: S1, status: 'standby' });
  assertEqual(route({ queueEnabled: true, queueToggleOn: true, sending: false, sessionId: S1 }), 'direct_send', 'toggle亮+standby 三条件全空闲须直发（TC08 同象限）');
});

async function main(): Promise<void> {
  for (const [name, fn] of knownTasks) {
    await fn()
      .then(() => { passed += 1; console.log(`  PASS ${name}`); })
      .catch((e: unknown) => { failed += 1; console.log(`  FAIL ${name} — ${(e instanceof Error ? e.message : String(e)).slice(0, 300)}`); });
  }

  console.log(`\n[tdd-send-route] passed=${passed} failed=${failed}`);
  process.exit(failed > 0 ? 1 : 0);
}

void main();
