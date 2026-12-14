// tdd-a7-pinned-breathing-priority-verify.ts
// A7（2026-12-05 seven-items-fix-and-bg-subagent 回路）契约脚本：侧栏置顶会话优先显呼吸灯
// （含 session-store.hasBackgroundRunningFor 后台子 Agent 驻留判定）。
// 用例正本 = docs/plans/2026-12-05-seven-items-fix-and-bg-subagent/02-test-cases.md §A7（A7-01~A7-09）
// 突变对照 = 同文件 M-A7-1（:focus-within 残留焦点）/ M-A7-2（键盘聚焦规则缺失或空闲图钉误隐）/
//            M-A7-3（侧栏活跃判定仅看前台 sending，漏后台驻留）——本卷三突变均必红。
// 行为规范 = docs/plans/2026-12-05-seven-items-fix-and-bg-subagent/00-behavior-spec.md §A7
// 实现基准 = docs/plans/2026-12-05-seven-items-fix-and-bg-subagent/01-impl-design.md §2 A7
//   （resolveSessionDisplayStatus 三参代码形态 + 两段 CSS 形态——实现以其为准）。
//
// 覆盖形态与真窗分工（出卷隔离约定）：
//   本卷 = A7-01~A7-09 的纯函数行为面（resolveSessionDisplayStatus 三参优先级表 +
//          resolveSidebarLeadSlot 5 态决策表互斥）+ store 行为面（pinia 直测
//          hasBackgroundRunningFor 三源综合 + sessionDisplayStatus 后台驻留链）+ 四文件源码契约面
//          （readFileSync 钉 :hover/:focus-visible/:has 三路显形、左槽零 :focus-within 负断言、
//          --urgent 三态叠加、16px 单槽、getter 透传）。
//   真窗断言分工：A7-08 真实鼠标点选移开与 A7-03/04/06/07 真实键盘 Tab 聚焦由收尾点
//          A8-INTEGRATE 的隔离 CDP 套件 scripts/cdp-seven-items-ui-e2e.mjs 承担（隔离
//          --user-data-dir、用后删除）；A7-09 网页端刷新重连由双端链承担（本点只保证 getter
//          判定与源码接线正确，水合依赖 A3/A4 的 getRunningOverview→applyBackgroundResidency）。
//   登记：selftest-static-list.txt / tsconfig.tdd.json 由 A8-INTEGRATE 统一登记（本点不碰注册表）。
// 形态对齐 tdd-ui-polish-u8-single-pin-slot-verify.ts / tdd-session-status-notification-verify.ts：
//   async check/readRel、`结果：N 通过 / M 失败` 末行、fail>0 则 process.exit(1)。
// 运行：npx tsx scripts/tdd-a7-pinned-breathing-priority-verify.ts
import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { setActivePinia, createPinia } from 'pinia';
import { useSessionStore } from '../src/renderer/stores/session-store';
import type { BackgroundTask } from '../src/renderer/stores/session-store';
import {
  resolveSessionDisplayStatus,
} from '../src/shared/session-display-status';
import {
  isUrgentSessionStatus,
  resolveSidebarLeadSlot,
} from '../src/renderer/utils/sidebar-pin-slot';
import type { SessionDisplayStatus } from '../src/shared/session-display-status';

setActivePinia(createPinia());

let pass = 0;
let fail = 0;
async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  try { await fn(); pass++; console.log(`  ✅ ${name}`); }
  catch (e) { fail++; console.log(`  ❌ ${name} — ${(e as Error).message.split('\n')[0]}`); }
}
function readRel(p: string): string {
  const abs = path.resolve(__dirname, '..', p);
  if (!fs.existsSync(abs)) return '';
  return fs.readFileSync(abs, 'utf8');
}
/** 括号配对切片（tdd-ui-v2-p2-sidebar-hover-ops-verify.ts sliceBalanced 同口径）。 */
function sliceBalanced(src: string, startIdx: number): string {
  let openIdx = -1;
  for (let i = startIdx; i < src.length; i += 1) {
    if (src[i] !== '{') continue;
    let j = i + 1;
    for (let depth = 1; j < src.length && depth > 0; j += 1) {
      if (src[j] === '{') depth += 1;
      else if (src[j] === '}') depth -= 1;
    }
    openIdx = j;
    break;
  }
  if (openIdx === -1) return '';
  return src.slice(startIdx, openIdx);
}

const statusSrc = readRel('src/shared/session-display-status.ts');
const storeSrc = readRel('src/renderer/stores/session-store.ts');
const sidebar = readRel('src/renderer/components/layout/AppSidebar.vue');
const pinSlotSrc = readRel('src/renderer/utils/sidebar-pin-slot.ts');

const styleAt = sidebar.indexOf('<style scoped>');
const style = styleAt > -1 ? sidebar.slice(styleAt) : '';
const templateAt = sidebar.indexOf('<template>');
const templateEnd = sidebar.lastIndexOf('</template>');
const template = templateAt > -1 && templateEnd > templateAt ? sidebar.slice(templateAt, templateEnd) : '';

type Status = SessionDisplayStatus;

async function main(): Promise<void> {
console.log('=== A7 · A 组 纯函数行为：resolveSessionDisplayStatus 三参 + 决策表互斥 ===');

await check('A7-01 前台运行态解析为 running（呼吸灯优先前提）+ isUrgent 白名单三态', () => {
  assert.equal(resolveSessionDisplayStatus('running', false), 'running');
  assert.equal(resolveSessionDisplayStatus('running', false, false), 'running');
  assert.equal(isUrgentSessionStatus('running'), true);
  assert.equal(isUrgentSessionStatus('retrying'), true);
  assert.equal(isUrgentSessionStatus('network_interrupted'), true);
});

await check('A7-02 后台驻留：主回合已结束（completed/idle 基础态）+ hasBackgroundRunning=true → running', () => {
  assert.equal(resolveSessionDisplayStatus('completed', false, true), 'running');
  assert.equal(resolveSessionDisplayStatus(undefined, false, true), 'running');
});

await check('A7-09 后台运行优先级：压过 completed/idle，低于 network_interrupted/retrying', () => {
  // 低于常红终态（network_interrupted 不被后台驻留覆盖）
  assert.equal(resolveSessionDisplayStatus('network_interrupted', false, true), 'network_interrupted');
  assert.equal(resolveSessionDisplayStatus('network_interrupted', true, true), 'network_interrupted');
  // 低于 retry 瞬态（红闪优先于黄闪）
  assert.equal(resolveSessionDisplayStatus('running', true, true), 'retrying');
  assert.equal(resolveSessionDisplayStatus(undefined, true, true), 'retrying');
  // 压过 completed（终态绿灯让位呼吸黄灯）
  assert.equal(resolveSessionDisplayStatus('completed', true, true), 'running');
});

await check('A7-05 向后兼容：2 参调用行为与 A7 前现状逐字一致（idle/completed 静态态零退化）', () => {
  assert.equal(resolveSessionDisplayStatus(undefined, false), 'idle');
  assert.equal(resolveSessionDisplayStatus('completed', false), 'completed');
  assert.equal(resolveSessionDisplayStatus('completed', true), 'completed');
  assert.equal(resolveSessionDisplayStatus('network_interrupted', false), 'network_interrupted');
  assert.equal(resolveSessionDisplayStatus('network_interrupted', true), 'network_interrupted');
});

await check('A7-03/04 决策表：已置顶紧急态静息显状态点、悬停/聚焦临时切图钉（键盘可达前提）', () => {
  for (const status of ['running', 'retrying', 'network_interrupted'] as Status[]) {
    assert.equal(
      resolveSidebarLeadSlot({ batchMode: false, isTransient: false, isPinned: true, status, isHoveredOrFocused: false }),
      'status-dot',
      `status=${status} 静息应显状态点（呼吸灯优先）`,
    );
    assert.equal(
      resolveSidebarLeadSlot({ batchMode: false, isTransient: false, isPinned: true, status, isHoveredOrFocused: true }),
      'pin-button-pinned',
      `status=${status} 悬停/聚焦应临时切图钉`,
    );
  }
});

await check('A7-05 决策表：已置顶静态空闲/已完成非悬停常态显图钉（零退化）', () => {
  for (const status of ['idle', 'completed'] as Status[]) {
    assert.equal(
      resolveSidebarLeadSlot({ batchMode: false, isTransient: false, isPinned: true, status, isHoveredOrFocused: false }),
      'pin-button-pinned',
      `status=${status} 非悬停应常显置顶钮`,
    );
  }
});

await check('A7-06 决策表：未置顶运行态非悬停显呼吸点、悬停显置顶钮、点击置顶后移开复显呼吸点', () => {
  // 常态：未置顶 running 非悬停 → status-dot（呼吸灯）
  assert.equal(
    resolveSidebarLeadSlot({ batchMode: false, isTransient: false, isPinned: false, status: 'running', isHoveredOrFocused: false }),
    'status-dot',
  );
  // 悬停 → pin-button-idle（供点击置顶）
  assert.equal(
    resolveSidebarLeadSlot({ batchMode: false, isTransient: false, isPinned: false, status: 'running', isHoveredOrFocused: true }),
    'pin-button-idle',
  );
  // 点击置顶后（isPinned=true）鼠标移开（非悬停非键焦）→ status-dot（无样式残留）
  assert.equal(
    resolveSidebarLeadSlot({ batchMode: false, isTransient: false, isPinned: true, status: 'running', isHoveredOrFocused: false }),
    'status-dot',
  );
});

await check('A7-07 决策表全组合：呼吸灯与图钉严格互斥（恒单图标，绝无双图标叠显）', () => {
  for (const isPinned of [false, true]) {
    for (const status of ['idle', 'running', 'retrying', 'completed', 'network_interrupted'] as Status[]) {
      for (const isHoveredOrFocused of [false, true]) {
        const kind = resolveSidebarLeadSlot({ batchMode: false, isTransient: false, isPinned, status, isHoveredOrFocused });
        const isPin = kind === 'pin-button-idle' || kind === 'pin-button-pinned';
        const isDot = kind === 'status-dot';
        assert.ok(isPin !== isDot || (!isPin && !isDot),
          `status=${status} pinned=${isPinned} hover=${isHoveredOrFocused} 出 ${kind}（互斥破坏）`);
      }
    }
  }
});

console.log('=== A7 · B 组 store 行为：hasBackgroundRunningFor 三源综合 + sessionDisplayStatus 后台驻留链 ===');

await check('A7-02 store 链：驻留期侧栏判定 running，全部收口后转回 completed/idle', () => {
  const store = useSessionStore();
  store.$reset();
  // 主回合已成功结束（绿灯）
  store.markCompleted('a7-s1');
  assert.equal(store.sessionDisplayStatus('a7-s1'), 'completed');
  // 派发后台子 Agent 且主进程确认驻留（前台可发送，侧栏黄灯必须持续）
  store.applyBackgroundResidency('a7-s1', true, ['t1'], [], 'event');
  assert.equal(store.hasBackgroundRunningFor('a7-s1'), true);
  assert.equal(store.sessionDisplayStatus('a7-s1'), 'running');
  // 全部后台任务终结且最终收口（residing=false、计数清零）
  store.applyBackgroundResidency('a7-s1', false, [], [], 'event');
  assert.equal(store.hasBackgroundRunningFor('a7-s1'), false);
  assert.equal(store.sessionDisplayStatus('a7-s1'), 'completed');
  // 无基础终态（fresh/idle）会话：驻留期 running、收口后 idle
  store.$reset();
  store.applyBackgroundResidency('a7-s1b', true, ['t2'], [], 'event');
  assert.equal(store.sessionDisplayStatus('a7-s1b'), 'running');
  store.applyBackgroundResidency('a7-s1b', false, [], [], 'event');
  assert.equal(store.sessionDisplayStatus('a7-s1b'), 'idle');
});

await check('A7-09 hasBackgroundRunningFor 三源综合：驻留标记 / 驻留计数 / 非终态任务卡任一为真', () => {
  const store = useSessionStore();
  store.$reset();
  // 源 1：主进程权威驻留标记
  store.applyBackgroundResidency('a7-s2', true, ['x'], [], 'event');
  assert.equal(store.hasBackgroundRunningFor('a7-s2'), true);
  store.applyBackgroundResidency('a7-s2', false, [], [], 'event');
  assert.equal(store.hasBackgroundRunningFor('a7-s2'), false);
  // 源 2：驻留任务计数（residency 标记缺失但计数 > 0）
  store.backgroundResidencyTaskCounts['a7-s3'] = 2;
  assert.equal(store.hasBackgroundRunningFor('a7-s3'), true);
  store.backgroundResidencyTaskCounts['a7-s3'] = 0;
  assert.equal(store.hasBackgroundRunningFor('a7-s3'), false);
  // 源 3：非终态后台任务卡（中途态、未驻留）
  store.upsertBackgroundTask('a7-s4', { taskId: 'b1' } as BackgroundTask);
  assert.equal(store.hasBackgroundRunningFor('a7-s4'), true);
  store.upsertBackgroundTask('a7-s4', { taskId: 'b1', status: 'completed' } as BackgroundTask);
  assert.equal(store.hasBackgroundRunningFor('a7-s4'), false);
  // 边界：空 id / 未知 id 恒 false（零假阳）
  assert.equal(store.hasBackgroundRunningFor(''), false);
  assert.equal(store.hasBackgroundRunningFor('a7-unknown'), false);
  // 组合终态：sessionStatus=completed + 非终态后台卡 → 侧栏 running（中途态判定）
  store.$reset();
  store.markCompleted('a7-s5');
  store.upsertBackgroundTask('a7-s5', { taskId: 'b2' } as BackgroundTask);
  assert.equal(store.sessionDisplayStatus('a7-s5'), 'running');
});

console.log('=== A7 · C 组 源码契约：四文件结构钉（:focus-visible 聚焦区分 / 单槽互斥 / getter 透传） ===');

await check('A7-01 AppSidebar --urgent 三态叠加：isUrgent 原调用字面保留 + 等待权限 + 无响应卡死', () => {
  const urgentIdx = template.indexOf("'session-card--urgent':");
  assert.ok(urgentIdx > -1, '缺 --urgent 根类绑定');
  const runningIdx = template.indexOf("'session-card--running':");
  const urgentLine = template.slice(urgentIdx, runningIdx > urgentIdx ? runningIdx : urgentIdx + 220);
  // 保留原调用字面（兼容 tdd-ui-polish-u8 U8 决策表驱动检查的字面钉）
  assert.ok(urgentLine.includes('isUrgentSessionStatus(displayStatus(session.id))'), '缺 isUrgentSessionStatus 原调用字面');
  // 等待权限确认（后台 pending 弹窗计数）
  assert.ok(urgentLine.includes('(interactionStore.pendingRemoteCountBySession[session.id] ?? 0) > 0'), '缺等待权限确认叠加');
  // 无响应卡死
  assert.ok(urgentLine.includes('Boolean(store.stalledInfo[session.id])'), '缺无响应卡死叠加');
});

await check('A7-03/04 图钉显形三路同组：:hover + :focus-visible + :has(.session-card__pinbtn:focus-visible)', () => {
  const m = /\.session-card:hover \.session-card__pinbtn,\s*\n\s*\.session-card:focus-visible \.session-card__pinbtn,\s*\n\s*\.session-card:has\(\.session-card__pinbtn:focus-visible\) \.session-card__pinbtn\s*\{([^}]*)\}/.exec(style);
  assert.ok(m, '缺显形三路规则组（hover / focus-visible / pinbtn 键盘聚焦）');
  assert.ok(m[1]!.includes('opacity: 1') && m[1]!.includes('pointer-events: auto'), '显形规则缺 opacity:1/pointer-events:auto');
});

await check('A7-05 已置顶非紧急常显规则在场（静态空闲图钉常态可见零退化）', () => {
  const m = /\.session-card--pinned:not\(\.session-card--urgent\)\s+\.session-card__pinbtn\s*\{([^}]*)\}/.exec(style);
  assert.ok(m, '缺已置顶非紧急常显规则');
  assert.ok(m[1]!.includes('opacity: 1') && m[1]!.includes('pointer-events: auto'), '常显规则缺 opacity:1/pointer-events:auto');
});

await check('A7-08 负断言（M-A7-1）：左侧槽两规则组零 :focus-within——鼠标点击残留焦点不再显形图钉', () => {
  // 图钉显形组与状态点淡出组内均不得含 :focus-within（含任意选择器形态）
  assert.ok(!style.includes(':focus-within .session-card__pinbtn'), '左槽图钉规则仍含 :focus-within（M-A7-1 回归）');
  assert.ok(!style.includes(':focus-within .session-card__status'), '左槽状态点规则仍含 :focus-within（M-A7-1 回归）');
  // 右侧 ops 规则零触碰（A7 严禁修改面——回归哨兵）
  assert.ok(style.includes('.session-card:focus-within .session-card__ops'), '右侧 ops :focus-within 规则被误改');
});

await check('A7-05/TC 状态点淡出组同步四路：hover + focus-visible + has + 已置顶非紧急（批量豁免保留）', () => {
  const m = /\.session-card--pinnable:hover \.session-card__status,\s*\n\s*\.session-card--pinnable:focus-visible \.session-card__status,\s*\n\s*\.session-card--pinnable:has\(\.session-card__pinbtn:focus-visible\) \.session-card__status,\s*\n\s*\.session-card--pinnable\.session-card--pinned:not\(\.session-card--urgent\) \.session-card__status\s*\{([^}]*)\}/.exec(style);
  assert.ok(m, '缺 --pinnable 状态点淡出四路规则组（A7 形态）');
  assert.ok(m[1]!.includes('opacity: 0'), '状态点淡出缺 opacity:0');
  assert.ok(m[1]!.includes('visibility: hidden'), '状态点淡出缺 visibility:hidden（W6 呼吸动画压场防护）');
});

await check('A7-07 16px 单槽几何不变 + 全模板唯一置顶钮（绝不双图标并排）', () => {
  const m = /\.session-card__lead\s*\{([^}]*)\}/.exec(style);
  assert.ok(m, '缺 .session-card__lead 单槽规则');
  assert.ok(m[1]!.includes('width: 16px') && m[1]!.includes('height: 16px'), 'lead 槽非 16×16');
  assert.ok(m[1]!.includes('flex: none'), 'lead 槽缺 flex:none（可被压缩致抖动）');
  let n = 0;
  let i = template.indexOf('class="session-card__pinbtn"');
  while (i > -1) { n++; i = template.indexOf('class="session-card__pinbtn"', i + 1); }
  assert.equal(n, 1, `模板 pinbtn 应恰 1 处，实际 ${n}（双图标回归）`);
});

await check('A7-02 session-store getter 透传 hasBackgroundRunningFor（M-A7-3：漏后台驻留判定即红）', () => {
  const getterIdx = storeSrc.indexOf('sessionDisplayStatus(state)');
  assert.ok(getterIdx > -1, '缺 sessionDisplayStatus getter');
  const getterBody = sliceBalanced(storeSrc, getterIdx);
  assert.ok(getterBody.includes('this.hasBackgroundRunningFor(sessionId)'), 'sessionDisplayStatus 未透传后台驻留判定');
  assert.ok(getterBody.includes('resolveSessionDisplayStatus('), 'getter 未走统一解析入口');
});

await check('A7-09 hasBackgroundRunningFor 定义综合三源：backgroundResidingBySession / TaskCounts / 非终态 backgroundTasks', () => {
  const fnIdx = storeSrc.indexOf('hasBackgroundRunningFor(state)');
  assert.ok(fnIdx > -1, '缺 hasBackgroundRunningFor 定义（须在 session-store.ts 内定义）');
  const fnBody = sliceBalanced(storeSrc, fnIdx);
  assert.ok(fnBody.includes('backgroundResidingBySession'), '缺驻留标记源');
  assert.ok(fnBody.includes('backgroundResidencyTaskCounts'), '缺驻留计数源');
  assert.ok(fnBody.includes('backgroundTasks'), '缺后台任务桶源');
  assert.ok(fnBody.includes('!t.status') || fnBody.includes('!task.status'), '缺非终态任务卡判定（活跃后台任务）');
});

await check('A7-09 session-display-status.ts 三参签名与优先级形态（实现基准 §2 A7 代码形态）', () => {
  assert.ok(statusSrc.includes('hasBackgroundRunning = false'), '缺第三可选参 hasBackgroundRunning 默认 false');
  assert.ok(statusSrc.includes("if (status === 'completed') return hasBackgroundRunning ? 'running' : 'completed';"),
    'completed 分支缺后台驻留压过形态');
  assert.ok(statusSrc.includes("if (status === 'running' || hasBackgroundRunning) return 'running';"),
    'running/idle 分支缺后台驻留并集形态');
});

await check('A7-09 sidebar-pin-slot.ts 头注释真实契约（零「零 :has()」残留）+ 两导出签名不动', () => {
  assert.ok(pinSlotSrc.length > 0, 'sidebar-pin-slot.ts 不可读');
  assert.ok(!pinSlotSrc.includes('零 :has()'), '头注释仍声明「零 :has()」（A7 起真实 CSS 契约含 :has 聚焦路）');
  assert.ok(pinSlotSrc.includes('export function isUrgentSessionStatus(status: SessionDisplayStatus): boolean'),
    'isUrgentSessionStatus 签名漂移（U8 A 组 80 组合枚举前提）');
  assert.ok(pinSlotSrc.includes('export function resolveSidebarLeadSlot(input: SidebarLeadSlotInput): SidebarLeadSlotKind'),
    'resolveSidebarLeadSlot 签名漂移（U8 A 组 80 组合枚举前提）');
});

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
