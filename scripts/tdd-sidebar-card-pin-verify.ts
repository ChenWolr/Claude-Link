// tdd-sidebar-card-pin-verify.ts
// UI13-P3 侧栏会话卡片化改版（变体 A：ZCode 截图基准两行卡）源码契约 + 行为直测脚本。
// 2026-11-27 P1（方案 C 批次）最小口径同步：会话项回归 v0.4.16 单行轻盈——移除 row1/row2 双行
//   结构与 session-card__proj 项目徽章（完整标题/项目路径/相对时间改原生 :title=sessionRowTitle）；
//   置顶、1s 长按中断、@click.stop、holdTargetId 过滤与 __pinned__ 全部断言零改动保留。
// 2026-11-30 U9（ui-polish-8items）二次同步：侧栏中断钮整链移除（中断收口至会话内部）——
//   T3-A6/E/F/G/K/M 侧栏中断段同步为负断言（零 session-card__interrupt / canInterrupt /
//   onInterruptPointerDown / onInterruptKeydown / ops--holding，ops 仅删除钮）；
//   composable 本体钉（T3-F1/M2）与 preload abortChat 通道钉（T3-G2）零改动保留。
// 对应 docs/plans/2026-11-14-ui13-batch/03-test-cases.md「P3 侧栏会话卡片化」T3-A~L 十二条：
//   T3-A 卡片结构契约（结构钉：状态标识/标题/单行序/右上操作组，按钮 title/aria 语义）
//   T3-B 项目视图置顶跨组浮顶直测（纯函数 groupSessionsByProject）
//   T3-C 日期视图置顶浮顶回归钉（纯函数 groupSessionsByDate）
//   T3-D 置顶标识可见（U8 起形态：左侧 lead 单槽唯一置顶钮，pin-mark 类绝迹）
//   T3-E 中断钮门控（U9 2026-11-30 同步负断言：侧栏中断钮整链移除——零 canInterrupt /
//         零 session-card__interrupt；ops 批量守卫保留）
//   T3-F 长按 1 秒触发（U9 同步负断言：composable 本体 1000ms 常量与五件套保留——会话内
//         AbortHoldButton 仍消费；侧栏接线零残留）
//   T3-G 中断链路（U9 同步负断言：侧栏不再持有中断链路——中断收口至会话内部；preload
//         abortChat 通道钉保留）
//   T3-H 保留清单逐项存在性钉（搜索/批量/⏳/四态/选中/active/hover 显隐/分组头）
//   T3-I 主题 token 钉（.session-card 新样式段零硬编码十六进制色值）
//   T3-J 零影响钉（MessageBubble/MessageList/TaskQueuePanel/TaskItem 零交叉污染）
//   T3-K 中断收口语义（U9 同步负断言：侧栏零 interruptSession / abortChat / 乐观改态字面）
//   T3-L 置顶乐观更新与重拉竞态（patchSessionInLists 乐观 → IPC → loadSessions 权威重拉 → 回滚）
//   T3-M (P2-B/P3 串扰 → U9 2026-11-30 同步) 中断钮已移除，负断言防回潮；卡片 @click 与
//         use-hold-action 注释口径钉保留
//   T3-F6 (R2-P2-2 round-002 → U9 同步) 写槽守卫（onInterruptPointerDown/onInterruptKeydown）
//         随中断钮一并移除，负断言防回潮
// 运行：npx tsx scripts/tdd-sidebar-card-pin-verify.ts（登记 scripts/selftest-static-list.txt）
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { groupSessionsByProject } from '../src/renderer/utils/group-sessions';
import { groupSessionsByDate } from '../src/renderer/utils/group-sessions-by-date';
import type { Session } from '../src/shared/types/session';

const read = (rel: string): string => readFileSync(join(__dirname, rel), 'utf8');

let pass = 0;
let fail = 0;
function check(name: string, fn: () => void): void {
  try { fn(); pass++; console.log(`  ✅ ${name}`); }
  catch (e) { fail++; console.log(`  ❌ ${name} — ${(e as Error).message}`); }
}
function countOccurrences(haystack: string, needle: string): number {
  let n = 0;
  let i = haystack.indexOf(needle);
  while (i > -1) { n += 1; i = haystack.indexOf(needle, i + needle.length); }
  return n;
}
function sliceBalanced(src: string, startIdx: number): string {
  // 括号配对计数切 {…} 块（对齐 tdd-session-pin-verify D-A 确定锚点法）。
  // 体括号定位：找首个「其后到行尾仅剩空白」的 { ——跳过签名内 { id: string } 类型字面量。
  let openIdx = -1;
  for (let i = startIdx; i < src.length; i += 1) {
    if (src[i] !== '{') continue;
    let j = i + 1;
    while (j < src.length && src[j] !== '\n' && /\s/.test(src[j])) j += 1;
    if (j >= src.length || src[j] === '\n') { openIdx = i; break; }
  }
  if (openIdx === -1) return '';
  let depth = 0;
  for (let i = openIdx; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(startIdx, i + 1);
    }
  }
  return '';
}

const sidebar = read('../src/renderer/components/layout/AppSidebar.vue');
const holdComposable = read('../src/renderer/composables/use-hold-action.ts');
const storeSrc = read('../src/renderer/stores/session-store.ts');
const sessionRepoSrc = read('../src/main/database/repositories/session-repo.ts');
const messageBubble = read('../src/renderer/components/chat/MessageBubble.vue');
const messageList = read('../src/renderer/components/chat/MessageList.vue');
const taskQueuePanel = read('../src/renderer/components/task/TaskQueuePanel.vue');
const taskItem = read('../src/renderer/components/task/TaskItem.vue');

// template 段（首个顶层 <template> 到最后一个 </template>）。
const tplStart = sidebar.indexOf('<template>');
const tplEnd = sidebar.lastIndexOf('</template>');
const template = sidebar.slice(tplStart, tplEnd);

// ── 最小 Session 构造（仅分组函数消费 id/workingDir/pinnedAt/updatedAt） ──
function session(
  id: string,
  workingDir: string | null,
  pinnedAt: number | null = null,
  updatedAt = '2026-08-24T00:00:00.000Z',
): Session {
  return {
    id,
    name: `会话-${id}`,
    cliSessionId: null,
    model: 'test-model',
    providerOverride: null,
    modelOverride: null,
    workingDir,
    permissionMode: null,
    maxTurns: 0,
    thinkingLevel: null,
    pinnedAt,
    createdAt: updatedAt,
    updatedAt,
    lastContextTokens: null,
    lastContextUpdatedAt: null,
  } as unknown as Session;
}
function iso(y: number, m: number, d: number, hh = 12, mm = 0): string {
  return new Date(y, m - 1, d, hh, mm, 0).toISOString();
}

console.log('\n=== T3-A · 卡片结构契约（结构钉） ===');

check('T3-A1 卡片根类 session-card 存在（class 数组字面，收敛后单模板恰 1 处）', () => {
  assert.equal(countOccurrences(sidebar, "'session-card'"), 1, `实际 ${countOccurrences(sidebar, "'session-card'")} 处`);
});
check('T3-A2 状态标识：session-card__status + role="img" + aria-label/title 走 statusLabel', () => {
  assert.ok(sidebar.includes('class="session-card__status"'), '缺状态标识元素');
  assert.ok(sidebar.includes('role="img"'), '状态标识缺 role="img"');
  assert.match(sidebar, /:aria-label="statusLabel\(session\.id\)"/);
  assert.match(sidebar, /:title="statusLabel\(session\.id\)"/);
});
check('T3-A3 标题 session-card__name（单行省略由样式保证，模板单处）', () => {
  assert.equal(countOccurrences(sidebar, 'class="session-card__name"'), 1);
});
check('T3-A4 单行轻盈：项目徽章 session-card__proj 移除，完整标题/项目路径/相对时间改原生 :title=sessionRowTitle（P1 2026-11-27 方案 C 同步）', () => {
  assert.ok(!sidebar.includes('session-card__proj'), 'P1 后仍残留项目徽章 session-card__proj');
  assert.match(sidebar, /function sessionRowTitle\(session: \{ name: string; workingDir: string \| null; updatedAt: string \}\)/, '缺 sessionRowTitle 纯函数（title 组装）');
  assert.ok(sidebar.includes(':title="sessionRowTitle(session)"'), '会话行缺原生 title（完整标题+项目路径+相对时间悬停提示）');
});
check('T3-A5 右上操作组容器 session-card__ops 挂卡片内（单处）', () => {
  assert.equal(countOccurrences(sidebar, 'class="session-card__ops"'), 1);
});
check('T3-A6 按钮语义齐备：置顶会话/取消置顶（随态 title）、删除会话（U9 2026-11-30 起侧栏零中断钮，负断言防回潮）', () => {
  assert.ok(sidebar.includes("session.pinnedAt != null ? '取消置顶' : '置顶会话'"), '置顶钮缺随态 title');
  assert.ok(sidebar.includes('title="删除会话"'), '删除钮缺 title');
  assert.ok(!sidebar.includes('长按 1 秒中断'), '侧栏残留中断钮 title（U9 后应绝迹）');
  assert.ok(!/aria-label="[^"]*中断会话/.test(sidebar), '侧栏残留中断钮 aria-label（U9 后应绝迹）');
});
check('T3-A7 单行结构（P1 同步；U8 改锚 pinbtn）：无 row1/row2 双行容器；行内序 = 状态点 → lead 槽置顶钮 → 标题 → ⏳ → 时间 → 操作组', () => {
  assert.ok(!sidebar.includes('session-card__row1'), 'P1 后仍残留 row1 容器');
  assert.ok(!sidebar.includes('session-card__row2'), 'P1 后仍残留 row2 容器');
  const statusIdx = sidebar.indexOf('class="session-card__status"');
  const pinIdx = sidebar.indexOf('class="session-card__pinbtn"');
  const nameIdx = sidebar.indexOf('class="session-card__name"');
  const pendingIdx = sidebar.indexOf('class="session-card__pending"');
  const timeIdx = sidebar.indexOf('class="session-card__time"');
  const opsIdx = sidebar.indexOf('class="session-card__ops"');
  const seq: [string, number][] = [['status', statusIdx], ['pinbtn', pinIdx], ['name', nameIdx], ['pending', pendingIdx], ['time', timeIdx], ['ops', opsIdx]];
  for (const [label, idx] of seq) assert.ok(idx > -1, `缺 ${label} 节点`);
  for (let i = 1; i < seq.length; i += 1) {
    assert.ok(seq[i - 1]![1] < seq[i]![1], `${seq[i - 1]![0]} 应先于 ${seq[i]![0]}（单行从左到右序）`);
  }
  // U8：置顶钮位于 .session-card__lead 槽内（先槽后钮）
  const leadIdx = sidebar.indexOf('class="session-card__lead"');
  assert.ok(leadIdx > -1 && leadIdx < pinIdx, '置顶钮不在 .session-card__lead 槽内（U8 左侧单槽形态漂移）');
});

console.log('\n=== T3-B · 项目视图置顶跨组浮顶直测 ===');

check('T3-B1 两项目组各含 1 置顶 → 首组为置顶组（__pinned__，label 置顶）', () => {
  const a1 = session('a1', '/d/p1');
  const a2pin = session('a2-pin', '/d/p1', 2000);
  const b1 = session('b1', '/d/p2');
  const b2pin = session('b2-pin', '/d/p2', 5000);
  const a3 = session('a3', '/d/p1');
  const groups = groupSessionsByProject([a1, a2pin, b1, b2pin, a3]);
  assert.equal(groups[0].key, '__pinned__');
  assert.equal(groups[0].label, '置顶');
  // pinnedAt DESC：后置顶在前
  assert.deepEqual(groups[0].sessions.map((s) => s.id), ['b2-pin', 'a2-pin']);
});
check('T3-B2 原项目组不含置顶会话（跨组提取后组归属干净）', () => {
  const a1 = session('a1', '/d/p1');
  const a2pin = session('a2-pin', '/d/p1', 2000);
  const b1 = session('b1', '/d/p2');
  const b2pin = session('b2-pin', '/d/p2', 5000);
  const groups = groupSessionsByProject([a1, a2pin, b1, b2pin]);
  const p1 = groups.find((g) => g.label === 'p1')!;
  const p2 = groups.find((g) => g.label === 'p2')!;
  assert.deepEqual(p1.sessions.map((s) => s.id), ['a1'], 'p1 组应只含未置顶');
  assert.deepEqual(p2.sessions.map((s) => s.id), ['b1'], 'p2 组应只含未置顶');
});
check('T3-B3 未置顶项目组序不变（按首次出现序，置顶提取不重排普通组）', () => {
  const b1 = session('b1', '/d/p2');
  const a1 = session('a1', '/d/p1');
  const a2pin = session('a2-pin', '/d/p1', 2000);
  const b2 = session('b2', '/d/p2');
  const groups = groupSessionsByProject([b1, a1, a2pin, b2]);
  assert.deepEqual(
    groups.filter((g) => g.key !== '__pinned__').map((g) => g.label),
    ['p2', 'p1'],
  );
});
check('T3-B4 无置顶 → 不输出 __pinned__ 组（空置顶无组）', () => {
  const groups = groupSessionsByProject([session('a', '/d/p1'), session('b', null)]);
  assert.ok(groups.every((g) => g.key !== '__pinned__'));
  assert.equal(groups.length, 2);
});
check('T3-B5 置顶组 dir 为 null（分组头不挂项目路径 title）', () => {
  const groups = groupSessionsByProject([session('a2-pin', '/d/p1', 2000)]);
  assert.equal(groups[0].dir, null);
});
check('T3-B6 undefined（旧数据缺 pinnedAt 字段）一致按未置顶、留在项目组', () => {
  const noField = session('nofield', '/d/p1');
  delete (noField as { pinnedAt?: number | null }).pinnedAt;
  const groups = groupSessionsByProject([noField, session('a', '/d/p1')]);
  assert.ok(groups.every((g) => g.key !== '__pinned__'));
  const p1 = groups.find((g) => g.label === 'p1')!;
  assert.deepEqual(p1.sessions.map((s) => s.id), ['nofield', 'a']);
});

console.log('\n=== T3-C · 日期视图置顶浮顶回归钉 ===');

check('T3-C1 置顶 + 日期桶混合 → 首组 key \'pinned\'、置顶不进日期桶、pinnedAt DESC', () => {
  const NOW = new Date(2026, 8, 23, 15, 0, 0);
  const groups = groupSessionsByDate(
    [
      session('older', null, null, iso(2026, 9, 15, 10, 0)),
      session('pin-a', null, 3000, iso(2026, 9, 15, 11, 0)),
      session('today', null, null, iso(2026, 9, 23, 10, 0)),
      session('pin-b', null, 1000, iso(2026, 9, 22, 11, 0)),
    ],
    NOW,
  );
  assert.deepEqual(groups.map((g) => g.key), ['pinned', 'today', 'older']);
  assert.equal(groups[0].label, '置顶');
  assert.deepEqual(groups[0].sessions.map((s) => s.id), ['pin-a', 'pin-b']);
  assert.deepEqual(groups[1].sessions.map((s) => s.id), ['today']);
  assert.deepEqual(groups[2].sessions.map((s) => s.id), ['older']);
});
check('T3-C2 空置顶 → 无置顶组（既有行为不被卡片化重构破坏）', () => {
  const NOW = new Date(2026, 8, 23, 15, 0, 0);
  const groups = groupSessionsByDate([session('a', null, null, iso(2026, 9, 23, 9, 0))], NOW);
  assert.deepEqual(groups.map((g) => g.key), ['today']);
});

console.log('\n=== T3-D · 置顶标识可见（U8 起形态：左侧 lead 单槽唯一置顶钮） ===');

check('T3-D1 U8 左侧单槽：pin-mark 绝迹（负断言全文件 0 处）+ .session-card__lead 恰 1 处含唯一 .session-card__pinbtn', () => {
  assert.equal(countOccurrences(sidebar, 'session-card__pin-mark'), 0,
    `实际 ${countOccurrences(sidebar, 'session-card__pin-mark')} 处（旧静态标识应绝迹）`);
  assert.equal(countOccurrences(sidebar, 'class="session-card__lead"'), 1,
    `lead 槽 ${countOccurrences(sidebar, 'class="session-card__lead"')} 处（应恰 1 处）`);
  assert.equal(countOccurrences(sidebar, 'class="session-card__pinbtn"'), 1,
    `置顶钮 ${countOccurrences(sidebar, 'class="session-card__pinbtn"')} 处（应恰 1 处于槽内）`);
  assert.ok(sidebar.indexOf('class="session-card__lead"') < sidebar.indexOf('class="session-card__pinbtn"'),
    '置顶钮不在 lead 槽内（先槽后钮）');
  assert.ok(sidebar.includes("v-if=\"!batchMode || displayStatus(session.id) !== 'idle'\""),
    'lead 槽缺恒挂载守卫（非批量恒 16px 占位防标题抖动）');
});
check('T3-D2 U8 已置顶高亮规则：--pinned accent 着色 + SVG 22% 柔填 + 非紧急常显（常显=置顶态恒可视）', () => {
  assert.match(sidebar, /\.session-card__pinbtn--pinned\s*\{[^}]*color:\s*var\(--color-accent\)/);
  assert.match(sidebar, /\.session-card__pinbtn--pinned svg\s*\{[^}]*color-mix\(in srgb, var\(--color-accent\) 22%, transparent\)/);
  const m = /\.session-card--pinned:not\(\.session-card--urgent\) \.session-card__pinbtn\s*\{([^}]*)\}/.exec(sidebar);
  assert.ok(m, '缺已置顶非紧急常显规则');
  assert.ok(m[1]!.includes('opacity: 1') && m[1]!.includes('pointer-events: auto'), '常显规则缺 opacity:1/pointer-events:auto');
});
check('T3-D3 两视图一致：renderGroups 单模板归一（v-for="group in renderGroups" 恰 1 处）', () => {
  assert.equal(countOccurrences(template, 'v-for="group in renderGroups"'), 1);
  assert.match(sidebar, /groupByProject\.value \? viewGroups\.value : dateGroups\.value/);
});

console.log('\n=== T3-E · 中断钮门控（U9 2026-11-30 同步：侧栏中断钮整链移除，负断言防回潮） ===');

check('T3-E1 (U9 负断言) 中断钮绝迹：零 canInterrupt / 零 session-card__interrupt（全文件 0 处）', () => {
  assert.equal(countOccurrences(sidebar, 'canInterrupt'), 0,
    `仍残留 canInterrupt ${countOccurrences(sidebar, 'canInterrupt')} 处`);
  assert.equal(countOccurrences(sidebar, 'session-card__interrupt'), 0,
    `仍残留 session-card__interrupt ${countOccurrences(sidebar, 'session-card__interrupt')} 处`);
});
check('T3-E2 (U9 负断言) 侧栏不再判定可中断：无 canInterrupt 函数（displayStatus ∈ {running, retrying} 门控随钮消失）', () => {
  assert.ok(!sidebar.includes('function canInterrupt('), '仍残留 canInterrupt 函数');
});
check('T3-E3 批量模式整组隐藏保留：ops 容器 v-if="!batchMode"（U9 后删除钮批量不可达语义不变）', () => {
  assert.ok(sidebar.includes('v-if="!batchMode"') &&
    sidebar.indexOf('class="session-card__ops"') > sidebar.indexOf('v-if="!batchMode"'),
    'ops 容器缺批量模式隐藏门控');
});

console.log('\n=== T3-F · 长按 1 秒触发（U9 2026-11-30 同步：composable 本体保留，侧栏接线零残留） ===');

check('T3-F1 use-hold-action 1000ms 默认常量 + down/up/leave 三态取消形态（composable 本体零触碰——会话内 AbortHoldButton 仍消费）', () => {
  assert.ok(holdComposable.includes('options.durationMs ?? 1000'), '缺 1000ms 默认常量');
  for (const k of ['onPointerDown', 'onPointerUp', 'onPointerLeave', 'onPointerCancel', 'resetHold']) {
    assert.ok(holdComposable.includes(k), `use-hold-action 缺 ${k}`);
  }
});
check('T3-F2 (U9 负断言) 侧栏接线零残留：零 useHoldAction / holdTargetId / interruptHold', () => {
  for (const id of ['useHoldAction', 'holdTargetId', 'interruptHold']) {
    assert.equal(countOccurrences(sidebar, id), 0, `仍残留 ${id} ${countOccurrences(sidebar, id)} 处`);
  }
});
check('T3-F3 (U9 负断言) 指针五件套接线随中断钮移除（零中断钮 pointer 绑定）', () => {
  assert.ok(!/@pointerdown\.prevent="onInterruptPointerDown/.test(sidebar), '仍残留中断钮 pointerdown 接线');
  assert.ok(!sidebar.includes('interruptHold.onPointerMove'), '仍残留 pointermove 接线');
  assert.ok(!sidebar.includes('interruptHold.onPointerUp'), '仍残留 pointerup 接线');
});
check('T3-F4 (U9 负断言) 键盘两件 + blur 接入随中断钮移除', () => {
  assert.ok(!sidebar.includes('interruptHold.onKeydown'), '仍残留 keydown 接线');
  assert.ok(!sidebar.includes('interruptHold.onKeyup'), '仍残留 keyup 接线');
  assert.ok(!sidebar.includes('interruptHold.onBlur'), '仍残留 blur 接线');
});
check('T3-F5 (U9 负断言) 进度可视链随中断钮移除（零 interruptHoldProgress / interruptHolding / interrupt-fill）', () => {
  for (const id of ['interruptHoldProgress', 'interruptHolding', 'session-card__interrupt-fill']) {
    assert.equal(countOccurrences(sidebar, id), 0, `仍残留 ${id}`);
  }
});

check('T3-F6 (R2-P2-2 → U9 同步负断言) 写槽守卫随中断钮一并移除：零 onInterruptPointerDown / onInterruptKeydown / @focusin', () => {
  assert.ok(!sidebar.includes('onInterruptPointerDown'), '仍残留指针写槽守卫');
  assert.ok(!sidebar.includes('onInterruptKeydown'), '仍残留键盘写槽守卫');
  assert.ok(!/@focusin/.test(sidebar), '仍残留 @focusin 绑定（中断钮移除后不应有焦点写槽）');
});

console.log('\n=== T3-G · 中断链路（U9 2026-11-30 同步：侧栏零中断链路，通道钉保留） ===');

check('T3-G1 (U9 负断言) 侧栏不再消费 useChat / 中断会话函数（中断收口至会话内部 AbortHoldButton + Esc）', () => {
  assert.ok(!sidebar.includes('useChat'), '侧栏仍消费 useChat（U9 后应绝迹）');
  assert.ok(!sidebar.includes('interruptSession'), '侧栏仍残留 interruptSession');
});
check('T3-G2 preload abortChat IPC 通道钉保留（会话内中断共用底座）+ 侧栏直调随中断钮移除', () => {
  assert.ok(!sidebar.includes('window.claudeLink.abortChat'), '侧栏仍直调 abortChat（U9 后应绝迹）');
  // 与聊天区同一 IPC 通道（preload abortChat → CHAT_ABORT）
  const preload = read('../src/preload/api.ts');
  assert.match(preload, /abortChat: \(sessionId\) => ipcRenderer\.invoke\(IPC_CHANNELS\.CHAT_ABORT, sessionId\)/);
});
check('T3-G3 (U9 负断言) 长按完成回调随中断钮移除：零 useHoldAction( 侧栏接线', () => {
  assert.ok(!sidebar.includes('useHoldAction('), '侧栏仍接线 useHoldAction');
});

console.log('\n=== T3-H · 保留清单逐项存在性钉 ===');

check('T3-H1 搜索框保留（sidebar__search + 搜索会话标题 placeholder）', () => {
  assert.ok(sidebar.includes('class="sidebar__search"'));
  assert.ok(sidebar.includes('placeholder="搜索会话标题"'));
});
check('T3-H2 批量删除 checkbox 保留（session-card__check + 全选/删除条）', () => {
  assert.ok(sidebar.includes('class="session-card__check"'));
  assert.ok(sidebar.includes('toggleSelectAll'));
  assert.ok(sidebar.includes('confirmBatchDelete'));
});
check('T3-H3 ⏳ 待确认弹窗徽章保留（字面量 + title「该会话有待确认的弹窗」+ 判定源不变）', () => {
  assert.match(sidebar, /pendingRemoteCountBySession\[session\.id\]/);
  assert.ok(sidebar.includes('title="该会话有待确认的弹窗"'));
  assert.ok(sidebar.includes('⏳'));
});
check('T3-H4 状态四态类保留（--running/--retrying/--completed/--network-interrupted）+ 呼吸动画', () => {
  for (const cls of ["'session-card--running'", "'session-card--retrying'", "'session-card--completed'", "'session-card--network-interrupted'"]) {
    assert.ok(sidebar.includes(cls), `缺状态类 ${cls}`);
  }
  const pulseDecls = sidebar.split('animation: session-status-pulse 1.2s ease-in-out infinite').length - 1;
  assert.equal(pulseDecls, 1, `pulse 声明应恰好 1 条，实际 ${pulseDecls}`);
});
check('T3-H5 选中态 --selected + active 态保留', () => {
  assert.ok(sidebar.includes("'session-card--selected'"));
  assert.match(sidebar, /active: store\.activeSession\?\.id === session\.id/);
});
check('T3-H6 hover 显隐规则保留（ops 组 hover / focus-within 显现，键盘可达）', () => {
  assert.match(sidebar, /\.session-card:hover \.session-card__ops/);
  assert.match(sidebar, /\.session-card:focus-within \.session-card__ops/);
});
check('T3-H7 分组头「标签 | N」保留（sidebar__group__label + __count）', () => {
  assert.ok(sidebar.includes('class="sidebar__group__label"'));
  assert.ok(sidebar.includes('class="sidebar__group__count"'));
  assert.match(template, /\{\{ group\.label \}\}/);
  assert.match(template, /\{\{ group\.sessions\.length \}\}/);
});
check('T3-H8 空态二分文案保留（未找到匹配的会话 / 暂无会话）', () => {
  assert.match(sidebar, /store\.searchQuery \? '未找到匹配的会话' : '暂无会话'/);
});
check('T3-H9 删除确认两段文案逐字保留（batch 版先于 single 版）', () => {
  const batchMsg = '确定删除选中的 ${count} 个会话？会话及其全部消息、任务与附件将被永久删除，此操作不可撤销。';
  const singleMsg = '确定删除会话「${session.name}」？此操作不可撤销。';
  const batchIdx = sidebar.indexOf(batchMsg);
  const singleIdx = sidebar.indexOf(singleMsg);
  assert.ok(batchIdx !== -1 && singleIdx !== -1, '删除确认文案缺失');
  assert.ok(batchIdx < singleIdx, 'batch 版 message 必须先于 single 版');
});
check('T3-H10 快捷键与搜索回写保留（Ctrl+N、/、watch searchQuery）', () => {
  assert.match(sidebar, /\(e\.ctrlKey \|\| e\.metaKey\) && e\.key\.toLowerCase\(\) === 'n'/);
  assert.match(sidebar, /searchInputRef\.value\?\.focus\(\)/);
  assert.match(sidebar, /watch\(\s*\(\) => store\.searchQuery,\s*\(q\) => \{\s*searchQuery\.value = q;\s*\},?\s*\);/);
});
check('T3-H11 P11 防泄漏清理保留（unmount 清 debounceTimer）', () => {
  assert.match(sidebar, /if \(debounceTimer\) \{\s*clearTimeout\(debounceTimer\);/);
});
check('T3-H12 时间列保留（formatSessionTime(session.updatedAt)）', () => {
  assert.match(sidebar, /formatSessionTime\(session\.updatedAt\)/);
});
check('T3-H13 (P2-A) idle 状态块静态化：模板动态修饰类生成 --idle + 样式侧 .session-card__status--idle 关停规则（无光环/无动画）', () => {
  // 模板侧：:class="[`session-card__status--${displayStatus(session.id)}`]" 对 idle 恒生成
  // --idle 修饰类（SessionDisplayStatus 五态含 idle）——关停规则的存在前提。
  assert.match(sidebar, /:class="\[`session-card__status--\$\{displayStatus\(session\.id\)\}`\]"/);
  // 样式侧：idle 显式关停规则存在且含两条关停声明（缺任一即运行态样式泄漏到静态态）。
  const m = /\.session-card__status--idle\s*\{/.exec(sidebar);
  assert.ok(m, '缺 .session-card__status--idle 关停规则（idle 永久呼吸 + 黄光环未修）');
  const body = sliceBalanced(sidebar, m.index);
  assert.ok(body.includes('box-shadow: none'), 'idle 关停规则缺 box-shadow: none（黄光环未关）');
  assert.ok(body.includes('animation: none'), 'idle 关停规则缺 animation: none（呼吸未停）');
});
check('T3-H14 (P2-A) 状态块注释与实现一致：不再声称「idle 无修饰类」', () => {
  assert.ok(!sidebar.includes('idle 无修饰类'), '注释仍误称「idle 无修饰类」（与模板动态修饰类绑定矛盾，评审 P2-A）');
});

console.log('\n=== T3-I · 主题 token 钉 ===');

check('T3-I1 .session-card 新样式段存在（卡片化已实现）', () => {
  assert.ok(/\.session-card\s*\{/.test(sidebar), 'style 段缺 .session-card 样式块');
});
check('T3-I2 .session-card 新样式段零硬编码十六进制色值（全走 var/color-mix token）', () => {
  const styleStart = sidebar.indexOf('<style');
  const cardStyleStart = sidebar.indexOf('.session-card {', styleStart);
  assert.ok(cardStyleStart > -1, '未找到 .session-card 样式定义');
  const segment = sidebar.slice(cardStyleStart);
  const hexColors = segment.match(/#[0-9a-fA-F]{3,8}\b/g) || [];
  assert.deepEqual(hexColors, [], `卡片样式段发现硬编码色值：${hexColors.join(', ')}`);
});

console.log('\n=== T3-J · 零影响钉 ===');

check('T3-J1 消息区/任务面板四文件不含 session-card / session-link 类名（交叉污染零）', () => {
  for (const [label, src] of [['MessageBubble', messageBubble], ['MessageList', messageList], ['TaskQueuePanel', taskQueuePanel], ['TaskItem', taskItem]]) {
    assert.ok(!src.includes('session-card'), `${label} 被卡片化波及（含 session-card）`);
    assert.ok(!src.includes('session-link__'), `${label} 被侧栏旧类名污染（含 session-link__）`);
  }
});
check('T3-J2 AppSidebar 不含消息区/任务面板类名（反向污染零）', () => {
  for (const needle of ['bubble__', 'msg-transition', 'task-item__', 'task-queue', 'subagent-group']) {
    assert.ok(!sidebar.includes(needle), `AppSidebar 出现外来字面 ${needle}`);
  }
});
check('T3-J3 总验收门声明：npm run selftest:static 全量静态回归由总验收阶段执行（本脚本不内联 spawn）', () => {
  // 出卷口径（派发词 T3-J 转写裁决）：脚本内不 spawn selftest:static（全量静态套件太重），
  // 以「四文件零交叉污染」结构断言 + 总验收门全量 selftest:static 兜底覆盖，GREEN 阶段如实申报。
  assert.ok(true);
});

console.log('\n=== T3-K · 中断收口语义（U9 2026-11-30 同步为负断言） ===');

check('T3-K1 (U9 负断言) 活动分支随中断链路移除：零 interruptSession / 零 abortActive', () => {
  assert.ok(!sidebar.includes('interruptSession'), '侧栏仍残留 interruptSession');
  assert.ok(!sidebar.includes('abortActive'), '侧栏仍残留 abortActive');
});
check('T3-K2 负向钉保留：侧栏无 markStopped/clearStream 等乐观复位字面（乐观复位只属 useChat().abort 内部）', () => {
  for (const forbidden of ['markStopped', 'clearStream', 'clearThinking', 'clearToolStream', 'finalizeAssistantStream']) {
    assert.ok(!sidebar.includes(forbidden), `侧栏不得乐观改态（出现 ${forbidden}——乐观复位只属 useChat().abort 内部）`);
  }
});
check('T3-K3 (U9 负断言) 后台直调分支移除：零 abortChat 侧栏直调（后台中断亦收口会话内部）', () => {
  assert.ok(!sidebar.includes('window.claudeLink.abortChat'), '侧栏仍直调 abortChat');
});

console.log('\n=== T3-L · 置顶乐观更新与重拉竞态 ===');

check('T3-L1 togglePin：乐观 patch（await 前）→ setSessionPinned IPC → loadSessions 权威重拉 → 失败回滚', () => {
  const fnIdx = storeSrc.indexOf('async togglePin(sessionId: string)');
  assert.ok(fnIdx > -1, '缺 togglePin');
  const body = sliceBalanced(storeSrc, fnIdx);
  const patchIdx = body.indexOf('patchSessionInLists(sessionId, { pinnedAt: wasPinned ? null : Date.now() })');
  const ipcIdx = body.indexOf('window.claudeLink.setSessionPinned(sessionId, !wasPinned)');
  const reloadIdx = body.indexOf('await this.loadSessions()');
  const rollbackIdx = body.indexOf('patchSessionInLists(sessionId, { pinnedAt: prevPinnedAt })');
  assert.ok(patchIdx > -1 && ipcIdx > patchIdx, '乐观 patch 必须先于 IPC');
  assert.ok(reloadIdx > ipcIdx, '权威重拉在 IPC 之后');
  assert.ok(rollbackIdx > -1, '缺失败回滚');
});
check('T3-L2 SQL 权威序兜底链保留（pinned 优先前缀 ORDER BY）', () => {
  assert.ok(sessionRepoSrc.includes('ORDER BY (pinned_at IS NOT NULL) DESC, pinned_at DESC'));
});
check('T3-L3 重拉返回旧快照也不丢置顶：跨组提取 pinnedAt DESC 二次保证（纯函数层防御）', () => {
  const groups = groupSessionsByProject([session('plain', '/d/p1'), session('pin', '/d/p1', 123)]);
  assert.equal(groups[0].key, '__pinned__');
  assert.deepEqual(groups[0].sessions.map((s) => s.id), ['pin']);
});

console.log('\n=== T3-M · (P2-B/P3 串扰 → U9 2026-11-30 同步) 中断钮负断言 + 卡片点击/注释口径钉保留 ===');

check('T3-M1 (U9 负断言) 中断钮绝迹（click 阻冒泡串扰随之消失）+ 卡片自身 @click 必须仍在（删除钮阻冒泡依赖卡片点击能力）', () => {
  assert.ok(!sidebar.includes('session-card__interrupt'), '侧栏仍残留中断钮');
  assert.ok(
    sidebar.includes('@click="batchMode ? toggleSelected(session.id) : openSession(session)"'),
    '卡片 @click 被移除（正确形态是钮侧阻冒泡，卡片点击能力必须在位）',
  );
});
check('T3-M2 use-hold-action 注释口径修正：不再声称「.prevent 吃掉原生 click」，明示 click 仍派发 + 调用方 @click.stop 指引（composable 本体零触碰保留）', () => {
  assert.ok(!holdComposable.includes('吃掉原生 click'), '注释仍误称「.prevent 吃掉原生 click」（评审 P2-B 根因认知错误）');
  assert.ok(!holdComposable.includes('单击不再触发按钮默认行为'), '注释仍误称「单击不再触发按钮默认行为」');
  assert.ok(holdComposable.includes('click 仍会派发'), '注释缺准确表述「click 仍会派发」');
  assert.ok(holdComposable.includes('调用方需自行 @click.stop'), '注释缺「调用方需自行 @click.stop 阻冒泡」指引');
});
check('T3-M3 (U9 负断言) holding 态类随中断钮移除：零 interrupt--holding / 零 ops--holding（B 卡同显按压态不再可能）', () => {
  assert.ok(!sidebar.includes('interrupt--holding'), '侧栏仍残留中断钮 holding 类');
  assert.ok(!sidebar.includes('session-card__ops--holding'), 'ops 容器仍残留 holding 类绑定');
});
check('T3-M4 (U9 负断言) fill 进度条随中断钮移除：零 interrupt-fill 字面（进度条泄漏到非目标卡不再可能）', () => {
  assert.ok(!sidebar.includes('interrupt-fill'), '侧栏仍残留 fill 进度条');
});

console.log(`\n[UI13-P3 侧栏卡片化契约] 通过 ${pass} / 失败 ${fail}`);
process.exit(fail === 0 ? 0 : 1);
