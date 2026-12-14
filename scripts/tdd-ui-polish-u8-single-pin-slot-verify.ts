// tdd-ui-polish-u8-single-pin-slot-verify.ts
// U8（2026-11-30 UI polish 八项）契约脚本：仿 ZCode 重构置顶按钮，彻底消除「双置顶图标」。
// 用例正本 = docs/plans/2026-11-30-ui-polish-8items/02-test-cases.md §U8（U8-TC1~TC13）
// 实现基准 = docs/plans/2026-11-30-ui-polish-8items-plan.md 点 U8 节（裁决 D5：5 态决策表纯函数）
// 行为规范 = docs/plans/2026-11-30-ui-polish-8items/00-behavior-spec.md §U8
// 参考实现（只读对齐）= ZCode CLI 源码 monorepo packages/ui/src/TaskListItem.tsx（L516-624 左侧单一
//   16px leading 槽、唯一 Lucide 细线斜角图钉、右侧操作区零图钉）。
//
// 覆盖形态（出卷隔离约定）：
//   A 组 = resolveSidebarLeadSlot 5 态决策表 + isUrgentSessionStatus 紧急态白名单的 Node 行为直测
//          （U8-TC1/TC5/TC6/TC7/TC8 全量枚举 2×2×2×5×2=80 组合 + TC12/TC13 竞态迁移序列/纯度）。
//   B 组 = AppSidebar.vue 结构契约（U8-TC4 结构半：零 session-card__pin-mark、ops 组零置顶钮、
//          lead 槽唯一 pinbtn；TC2/TC3/TC7/TC8/TC9/TC10 的结构侧）。
//   C 组 = CSS 单槽互斥契约（16×16 槽 / opacity:0 默认 / :focus-visible 焦点环 / --pinned accent /
//          常显与 hover 显形 / --pinnable 状态点淡出 / reduced-motion 降级 / 零硬编码色）+ TC11
//          （SessionsPage.vue 置顶与 session-repo.ts pinnedAt DESC 排序完好——只验证零改动）。
//   U8-TC2/TC3/TC9/TC10/TC12/TC13 的真窗 CDP 行为半由收口点 scripts/cdp-ui-polish-8items-e2e.mjs
//   U8 段统一覆盖（本点不执行任何 CDP E2E）。
//   登记归收口点（selftest-static-list.txt / tsconfig.tdd.json 由 p-W6 统一登记）。
// 形态对齐 tdd-ui-polish-u2-single-send-slot-verify.ts：async check/readRel、`结果：N 通过 / M 失败`
// 末行、fail>0 则 process.exit(1)。
// 运行：node node_modules/tsx/dist/cli.mjs scripts/tdd-ui-polish-u8-single-pin-slot-verify.ts

import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';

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
function countOccurrences(src: string, needle: string): number {
  if (!src) return 0;
  let n = 0;
  let i = src.indexOf(needle);
  while (i > -1) { n++; i = src.indexOf(needle, i + needle.length); }
  return n;
}
function cssBlock(src: string, selector: string, label: string): string {
  const m = new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`).exec(src);
  assert.ok(m, `${label}：样式规则 ${selector} 不存在`);
  return m[1];
}

const sidebar = readRel('src/renderer/components/layout/AppSidebar.vue');
const templateAt = sidebar.indexOf('<template>');
const templateEnd = sidebar.lastIndexOf('</template>');
const template = templateAt > -1 && templateEnd > templateAt ? sidebar.slice(templateAt, templateEnd) : '';
const styleAt = sidebar.indexOf('<style scoped>');
const style = styleAt > -1 ? sidebar.slice(styleAt) : '';
const cardIdx = template.indexOf(":class=\"['session-card', {");
const emptyIdx = template.indexOf('class="sidebar__empty"');
const card = cardIdx > -1 && emptyIdx > cardIdx ? template.slice(cardIdx, emptyIdx) : '';
const opsIdx = template.indexOf('class="session-card__ops"');
const ops = opsIdx > -1 ? template.slice(opsIdx, template.indexOf('</div>', opsIdx)) : '';
const sessionsPage = readRel('src/renderer/pages/SessionsPage.vue');
const repoSrc = readRel('src/main/database/repositories/session-repo.ts');

type PinSlot = typeof import('../src/renderer/utils/sidebar-pin-slot');
let ps: PinSlot | null | undefined;
async function loadPs(): Promise<PinSlot | null> {
  if (ps !== undefined) return ps;
  try { ps = await import('../src/renderer/utils/sidebar-pin-slot'); return ps; }
  catch { ps = null; return null; }
}

const STATUSES = ['idle', 'running', 'retrying', 'completed', 'network_interrupted'] as const;
type Status = (typeof STATUSES)[number];
const URGENT: Status[] = ['running', 'retrying', 'network_interrupted'];

function combos(): { batchMode: boolean; isTransient: boolean; isPinned: boolean; status: Status; isHoveredOrFocused: boolean }[] {
  const out: { batchMode: boolean; isTransient: boolean; isPinned: boolean; status: Status; isHoveredOrFocused: boolean }[] = [];
  for (const batchMode of [false, true])
    for (const isTransient of [false, true])
      for (const isPinned of [false, true])
        for (const status of STATUSES)
          for (const isHoveredOrFocused of [false, true])
            out.push({ batchMode, isTransient, isPinned, status, isHoveredOrFocused });
  return out;
}

async function main(): Promise<void> {
console.log('=== U8 · A 组 resolveSidebarLeadSlot 5 态决策表 + isUrgentSessionStatus（Node 直测） ===');

const mod = await loadPs();

await check('U8 前置：sidebar-pin-slot 纯函数模块存在且导出齐（裁决 D5）', () => {
  assert.ok(mod, '缺 src/renderer/utils/sidebar-pin-slot.ts（TC1/TC5~TC8 Node 直测不可达）');
  assert.ok(typeof mod!.resolveSidebarLeadSlot === 'function', '缺 resolveSidebarLeadSlot');
  assert.ok(typeof mod!.isUrgentSessionStatus === 'function', '缺 isUrgentSessionStatus');
});

await check('isUrgentSessionStatus 紧急态白名单恰 running/retrying/network_interrupted（TC6 前提）', () => {
  if (!mod) throw new Error('模块缺失');
  assert.equal(mod.isUrgentSessionStatus('running'), true);
  assert.equal(mod.isUrgentSessionStatus('retrying'), true);
  assert.equal(mod.isUrgentSessionStatus('network_interrupted'), true);
  assert.equal(mod.isUrgentSessionStatus('idle'), false);
  assert.equal(mod.isUrgentSessionStatus('completed'), false);
});

await check('U8-TC1 未置顶空闲非悬停：左侧 16px 空槽（empty），可见置顶图标 0', () => {
  if (!mod) throw new Error('模块缺失');
  assert.equal(
    mod.resolveSidebarLeadSlot({ batchMode: false, isTransient: false, isPinned: false, status: 'idle', isHoveredOrFocused: false }),
    'empty',
  );
  // 对照：同态悬停即出置顶钮（TC2 决策表层）
  assert.equal(
    mod.resolveSidebarLeadSlot({ batchMode: false, isTransient: false, isPinned: false, status: 'idle', isHoveredOrFocused: true }),
    'pin-button-idle',
  );
});

await check('U8-TC5 未置顶带状态圆点：非悬停显圆点（status-dot），hover/focus-within 原地切置顶钮', () => {
  if (!mod) throw new Error('模块缺失');
  for (const status of ['running', 'retrying', 'completed', 'network_interrupted'] as Status[]) {
    assert.equal(
      mod.resolveSidebarLeadSlot({ batchMode: false, isTransient: false, isPinned: false, status, isHoveredOrFocused: false }),
      'status-dot',
      `status=${status} 非悬停`,
    );
    assert.equal(
      mod.resolveSidebarLeadSlot({ batchMode: false, isTransient: false, isPinned: false, status, isHoveredOrFocused: true }),
      'pin-button-idle',
      `status=${status} 悬停`,
    );
  }
});

await check('U8-TC3 已置顶非紧急（idle/completed）：非悬停即常显唯一高亮钮（pin-button-pinned）', () => {
  if (!mod) throw new Error('模块缺失');
  for (const status of ['idle', 'completed'] as Status[]) {
    assert.equal(
      mod.resolveSidebarLeadSlot({ batchMode: false, isTransient: false, isPinned: true, status, isHoveredOrFocused: false }),
      'pin-button-pinned',
      `status=${status} 非悬停`,
    );
    assert.equal(
      mod.resolveSidebarLeadSlot({ batchMode: false, isTransient: false, isPinned: true, status, isHoveredOrFocused: true }),
      'pin-button-pinned',
      `status=${status} 悬停`,
    );
  }
});

await check('U8-TC6 已置顶紧急运行态：静息优先状态圆点，hover/focus 原地切高亮取消置顶钮', () => {
  if (!mod) throw new Error('模块缺失');
  for (const status of URGENT) {
    assert.equal(
      mod.resolveSidebarLeadSlot({ batchMode: false, isTransient: false, isPinned: true, status, isHoveredOrFocused: false }),
      'status-dot',
      `status=${status} 静息（紧急态优先圆点）`,
    );
    assert.equal(
      mod.resolveSidebarLeadSlot({ batchMode: false, isTransient: false, isPinned: true, status, isHoveredOrFocused: true }),
      'pin-button-pinned',
      `status=${status} 悬停`,
    );
  }
});

await check('U8-TC7 暂态会话任意态：决策表恒不出置顶钮（idle=empty、非 idle=status-dot）', () => {
  if (!mod) throw new Error('模块缺失');
  for (const status of STATUSES) {
    for (const isHoveredOrFocused of [false, true]) {
      const kind = mod!.resolveSidebarLeadSlot({ batchMode: false, isTransient: true, isPinned: false, status, isHoveredOrFocused });
      assert.ok(kind === 'empty' || kind === 'status-dot', `transient status=${status} hover=${isHoveredOrFocused} 出 ${kind}`);
      // 已置顶的暂态对象是非法态（暂态 pinnedAt 恒 null，store 双保险）——防御性枚举同样不得出置顶钮
      const illegal = mod!.resolveSidebarLeadSlot({ batchMode: false, isTransient: true, isPinned: true, status, isHoveredOrFocused });
      assert.ok(illegal !== 'pin-button-idle' && illegal !== 'pin-button-pinned',
        `transient+pinned（防御枚举）status=${status} hover=${isHoveredOrFocused} 出 ${illegal}`);
    }
  }
  assert.equal(
    mod.resolveSidebarLeadSlot({ batchMode: false, isTransient: true, isPinned: false, status: 'idle', isHoveredOrFocused: false }),
    'empty',
  );
  assert.equal(
    mod.resolveSidebarLeadSlot({ batchMode: false, isTransient: true, isPinned: false, status: 'running', isHoveredOrFocused: false }),
    'status-dot',
  );
});

await check('U8-TC8 批量模式：全组合恒 checkbox（复选框优先，置顶钮消失）；退出批量立即恢复', () => {
  if (!mod) throw new Error('模块缺失');
  for (const c of combos()) {
    if (!c.batchMode) continue;
    assert.equal(mod!.resolveSidebarLeadSlot(c), 'checkbox',
      `batch status=${c.status} pinned=${c.isPinned} transient=${c.isTransient} hover=${c.isHoveredOrFocused} 应被 checkbox 接管`);
  }
  // 退出批量（batchMode=false）恢复：已置顶 idle 非悬停 → 常显高亮钮
  assert.equal(
    mod.resolveSidebarLeadSlot({ batchMode: false, isTransient: false, isPinned: true, status: 'idle', isHoveredOrFocused: false }),
    'pin-button-pinned',
  );
});

await check('U8-TC4 全枚举 80 组合：输出 ∈ 5 态且整行可见置顶图标恒 ≤1（已置顶非紧急恒 =1）', () => {
  if (!mod) throw new Error('模块缺失');
  const KINDS = ['checkbox', 'empty', 'status-dot', 'pin-button-idle', 'pin-button-pinned'];
  const all = combos();
  assert.equal(all.length, 80, `全组合应为 80（2×2×2×5×2），实际 ${all.length}`);
  for (const c of all) {
    const kind = mod!.resolveSidebarLeadSlot(c);
    assert.ok(KINDS.includes(kind), `非法输出 ${String(kind)}：${JSON.stringify(c)}`);
    const visiblePins = kind === 'pin-button-idle' || kind === 'pin-button-pinned' ? 1 : 0;
    assert.ok(visiblePins <= 1, `可见置顶图标 ${visiblePins} > 1：${JSON.stringify(c)}`);
    if (c.isPinned && !c.batchMode && !c.isTransient && !mod.isUrgentSessionStatus(c.status)) {
      assert.equal(kind, 'pin-button-pinned', `已置顶非紧急应恒 =1（pin-button-pinned）：${JSON.stringify(c)}`);
    }
  }
});

await check('U8-TC12 竞态迁移序列（决策表）：悬停已置顶 running → 回合结束转 completed/idle 全程置顶图标 =1', () => {
  if (!mod) throw new Error('模块缺失');
  const base = { batchMode: false, isTransient: false, isPinned: true };
  // 悬停中：running（图钉高亮显示）
  assert.equal(mod.resolveSidebarLeadSlot({ ...base, status: 'running', isHoveredOrFocused: true }), 'pin-button-pinned');
  // 悬停未移开、回合结束转 completed：仍唯一高亮钮（无叠显）
  assert.equal(mod.resolveSidebarLeadSlot({ ...base, status: 'completed', isHoveredOrFocused: true }), 'pin-button-pinned');
  // 移开鼠标后（completed 非紧急）：常显唯一高亮钮
  assert.equal(mod.resolveSidebarLeadSlot({ ...base, status: 'completed', isHoveredOrFocused: false }), 'pin-button-pinned');
  // 新回合重启 running 且鼠标已移开：紧急静息优先圆点（图钉隐藏，仍 0 叠显）
  assert.equal(mod.resolveSidebarLeadSlot({ ...base, status: 'running', isHoveredOrFocused: false }), 'status-dot');
});

await check('U8-TC13 重排纯度（决策表）：解仅依赖输入（同输入同输出、行序无关）', () => {
  if (!mod) throw new Error('模块缺失');
  const a = { batchMode: false, isTransient: false, isPinned: true, status: 'idle' as Status, isHoveredOrFocused: false };
  const b = { batchMode: false, isTransient: false, isPinned: false, status: 'running' as Status, isHoveredOrFocused: true };
  assert.equal(mod.resolveSidebarLeadSlot(a), mod.resolveSidebarLeadSlot({ ...a, status: 'idle' }));
  assert.equal(mod.resolveSidebarLeadSlot(a), 'pin-button-pinned');
  assert.equal(mod.resolveSidebarLeadSlot(b), mod.resolveSidebarLeadSlot({ ...b, status: 'running' }));
  assert.equal(mod.resolveSidebarLeadSlot(b), 'pin-button-idle');
  // 行序翻转不改变各自解（每行解相互独立——取消置顶重排后补位行保持原态）
  assert.equal(mod.resolveSidebarLeadSlot(b), 'pin-button-idle');
});

console.log('\n=== U8 · B 组 AppSidebar.vue 结构契约（TC2/TC4/TC7~TC10 结构侧） ===');

await check('U8-TC4 结构半：全文件零 session-card__pin-mark（模板 + CSS 均绝迹）', () => {
  assert.ok(sidebar.length > 0, 'AppSidebar.vue 不可读');
  assert.equal(countOccurrences(sidebar, 'session-card__pin-mark'), 0,
    `残留 ${countOccurrences(sidebar, 'session-card__pin-mark')} 处 pin-mark（双置顶图标根因未根除）`);
});

await check('U8-TC4 结构半：右侧 .session-card__ops 内置顶钮恒 0（U9 最终契约：仅删除钮）', () => {
  assert.ok(ops.length > 0, '缺 .session-card__ops 容器');
  assert.equal(countOccurrences(ops, 'session-card__pinbtn'), 0,
    `ops 组内残留 ${countOccurrences(ops, 'session-card__pinbtn')} 处置顶钮（左右双图钉根因之二）`);
  // W6 收口最小同步（计划裁决 D8 + 本回路红线「U8×U9 最终以 U9 为准」）：U9 已收口——侧栏
  // 中断钮彻底移除（中断收口至会话内 AbortHoldButton + Esc），ops 恒仅删除钮；原「中断钮
  // 必须在场」为 U8 点当时临时 Wave 约束，随 U9 落地翻转为其负断言（语义对齐 02-test-cases
  // U9-TC2『.session-card__ops 按钮数恒 === 1（仅删除 ×）』）。
  assert.equal(countOccurrences(ops, 'session-card__interrupt'), 0,
    'ops 组内残留中断钮（U9 最终契约：侧栏零中断钮）');
  assert.ok(ops.includes('class="session-card__delete"'), '删除钮丢失');
});

await check('U8-TC2/TC4 结构半：class="session-card__pinbtn" 全模板恰 1 处且位于 .session-card__lead 槽内', () => {
  assert.equal(countOccurrences(template, 'class="session-card__pinbtn"'), 1,
    `pinbtn 出现 ${countOccurrences(template, 'class="session-card__pinbtn"')} 处（应恰 1 处于 lead 槽）`);
  const leadIdx = template.indexOf('class="session-card__lead"');
  const pinIdx = template.indexOf('class="session-card__pinbtn"');
  assert.ok(leadIdx > -1, '缺 .session-card__lead 单槽');
  assert.ok(pinIdx > leadIdx, '置顶钮不在 lead 槽内（应先槽后钮）');
  const nameIdx = template.indexOf('class="session-card__name"');
  assert.ok(nameIdx > pinIdx, 'lead 槽应在标题之前（ZCode 左侧 leading 槽位次）');
  const checkIdx = template.indexOf('class="session-card__check"');
  assert.ok(checkIdx > -1 && checkIdx < leadIdx, '复选框应先于 lead 槽（批量模式 checkbox 优先，TC8 结构半）');
});

await check('U8-TC9 结构半：lead 槽非批量恒挂载（v-if="!batchMode || status!==idle"）——标题左缘零抖动前提', () => {
  assert.ok(template.includes('v-if="!batchMode || displayStatus(session.id) !== \'idle\'"'),
    'lead 槽缺恒挂载守卫（批量 idle 行不占空槽 + 非批量恒占位）');
});

await check('U8-TC7/TC8 结构半：置顶钮 v-if="!batchMode && !session.transient"（批量 + 暂态双守卫）', () => {
  assert.equal(countOccurrences(template, 'v-if="!batchMode && !session.transient"'), 1,
    '置顶钮守卫应恰 1 处 v-if="!batchMode && !session.transient"');
});

await check('U8-TC2/TC10：置顶钮 title/aria 随态切换 + @click.stop 只调 togglePin（不冒泡误删）', () => {
  const pinIdx = template.indexOf('class="session-card__pinbtn"');
  assert.ok(pinIdx > -1, '缺置顶钮');
  const openStart = template.lastIndexOf('<button', pinIdx);
  const openTag = template.slice(openStart, template.indexOf('>', pinIdx) + 1);
  const btnSlice = template.slice(pinIdx, template.indexOf('</button>', pinIdx));
  assert.ok(openTag.includes('session.pinnedAt != null ? \'取消置顶\' : \'置顶会话\''), 'title 缺随态切换');
  assert.ok(openTag.includes('(session.pinnedAt != null ? \'取消置顶 \' : \'置顶会话 \') + session.name'), 'aria-label 缺随态切换');
  assert.ok(btnSlice.includes('@click.stop="store.togglePin(session.id)"'), '置顶接线丢失或漏 .stop（冒泡误删风险，TC10）');
  assert.ok(!btnSlice.includes('confirmDelete'), '置顶钮混入删除逻辑（TC10 异常路径）');
});

await check('U8 参考对齐：ZCode 同款 Lucide 45° 细线图钉 SVG（M12 17v5 路径在场）', () => {
  const pinIdx = template.indexOf('class="session-card__pinbtn"');
  const btnSlice = template.slice(pinIdx, template.indexOf('</button>', pinIdx));
  assert.ok(btnSlice.includes('viewBox="0 0 24 24"'), '缺 viewBox');
  assert.ok(btnSlice.includes('M12 17v5'), '缺 Lucide Pin 主路径（M12 17v5）');
  assert.ok(btnSlice.includes('M9 10.76a2 2 0 0 1-1.11 1.79'), '缺 Lucide Pin 钉身路径');
});

await check('U8 决策表驱动：卡片根类绑定 --pinned/--pinnable/--urgent 三语义类 + isUrgentSessionStatus 导入', () => {
  assert.ok(card.includes("'session-card--pinned': session.pinnedAt != null"), '缺 --pinned 根类绑定');
  assert.ok(card.includes("'session-card--pinnable': !batchMode && !session.transient"), '缺 --pinnable 根类绑定');
  assert.ok(card.includes("'session-card--urgent': isUrgentSessionStatus(displayStatus(session.id))"), '缺 --urgent 根类绑定');
  assert.ok(sidebar.includes("import { isUrgentSessionStatus }"), '缺 isUrgentSessionStatus 导入');
  assert.ok(sidebar.includes("from '../../utils/sidebar-pin-slot'"), '缺 sidebar-pin-slot 模块导入路径');
});

await check('U8-TC11 SessionsPage.vue 置顶能力完好（零改动验证）：togglePin + pinicon + 随态文案', () => {
  assert.ok(sessionsPage.includes('store.togglePin(session.id)'), 'SessionsPage 置顶接线丢失');
  assert.ok(sessionsPage.includes("session.pinnedAt != null ? '取消置顶' : '置顶'"), 'SessionsPage 随态文案丢失');
  assert.ok(sessionsPage.includes('session-card__pinicon'), 'SessionsPage pin 标识丢失');
});

await check('U8-TC11 后端 pinnedAt DESC 排序完好（零改动验证）：session-repo.ts SQL 原样', () => {
  assert.ok(repoSrc.includes('ORDER BY (pinned_at IS NOT NULL) DESC, pinned_at DESC, updated_at DESC, rowid DESC'),
    '后端置顶优先 SQL 排序被破坏');
});

console.log('\n=== U8 · C 组 CSS 单槽互斥契约（TC1/TC3/TC5/TC6/TC9 结构侧 + 全局色纪律） ===');

await check('U8-TC9 CSS：.session-card__lead 恒 16×16（flex:none）——槽宽固定标题零水平位移', () => {
  const blk = cssBlock(style, '.session-card__lead', 'lead 槽');
  assert.ok(blk.includes('width: 16px'), 'lead 槽宽 ≠16px');
  assert.ok(blk.includes('height: 16px'), 'lead 槽高 ≠16px');
  assert.ok(blk.includes('flex: none'), 'lead 槽缺 flex:none（可被压缩导致抖动）');
});

await check('U8-TC1 CSS：.session-card__pinbtn 默认隐藏不可点（opacity:0 + pointer-events:none + inset:-3px 22×22 热区）', () => {
  // 锚带行首 \n：避开 reduced-motion 块内的缩进规则 `.session-card__pinbtn { transition:none }`
  //（media 块在文件中先于基础块出现，朴素正则首个命中会错取降级块——形态同 B2-14 __name 锚）。
  const idx = style.indexOf('\n.session-card__pinbtn {');
  assert.ok(idx > -1, 'pinbtn 基础规则块不存在');
  const blk = style.slice(idx, style.indexOf('}', idx));
  assert.ok(blk.includes('opacity: 0'), '默认未隐藏（未置顶空闲行会常显置顶图标，TC1 红）');
  assert.ok(blk.includes('pointer-events: none'), '默认未禁点击');
  assert.ok(blk.includes('inset: -3px'), '缺 inset:-3px 22×22 点击热区');
  assert.ok(blk.includes('position: absolute'), 'pinbtn 缺槽内绝对定位（无法原地叠放互斥）');
});

await check('U8-TC2 CSS：:focus-visible 2px accent 焦点环（键盘可达）', () => {
  const m = /\.session-card__pinbtn:focus-visible\s*\{([^}]*)\}/.exec(style);
  assert.ok(m, '缺 .session-card__pinbtn:focus-visible 焦点环规则');
  assert.ok(m[1]!.includes('outline: 2px solid var(--color-accent)'), '焦点环非 2px accent');
});

await check('U8-TC3 CSS：--pinned accent 高亮 + SVG 22% 柔填 + hover 加深', () => {
  const blk = cssBlock(style, '.session-card__pinbtn--pinned', 'pinned 修饰');
  assert.ok(blk.includes('color: var(--color-accent)'), 'pinned 钮缺 accent 着色');
  const svg = /\.session-card__pinbtn--pinned svg\s*\{([^}]*)\}/.exec(style);
  assert.ok(svg, '缺 --pinned svg 柔填规则');
  assert.ok(svg[1]!.includes('color-mix(in srgb, var(--color-accent) 22%, transparent)'), 'SVG 柔填非 accent 22%');
});

await check('U8-TC3 CSS：已置顶非紧急常显（--pinned:not(--urgent) → opacity:1 + pointer-events:auto）', () => {
  const m = /\.session-card--pinned:not\(\.session-card--urgent\)\s+\.session-card__pinbtn\s*\{([^}]*)\}/.exec(style);
  assert.ok(m, '缺 .session-card--pinned:not(.session-card--urgent) 常显规则');
  assert.ok(m[1]!.includes('opacity: 1') && m[1]!.includes('pointer-events: auto'), '常显规则缺 opacity:1/pointer-events:auto');
});

await check('U8-TC2/TC5 CSS：hover / focus-visible / :has(pinbtn键焦) 原地显形置顶钮（A7 2026-12-05 同步；零 :focus-within 防鼠标点击焦点残留）', () => {
  const m = /\.session-card:hover \.session-card__pinbtn,\s*\n\s*\.session-card:focus-visible \.session-card__pinbtn,\s*\n\s*\.session-card:has\(\.session-card__pinbtn:focus-visible\) \.session-card__pinbtn\s*\{([^}]*)\}/.exec(style);
  assert.ok(m, '缺 hover/focus-visible/:has 显形规则组（A7 三路形态）');
  assert.ok(m[1]!.includes('opacity: 1') && m[1]!.includes('pointer-events: auto'), '显形规则缺 opacity:1/pointer-events:auto');
  // A7 负断言（M-A7-1）：左槽图钉/状态点规则不得再含 :focus-within（Chromium 鼠标点击 <div tabindex=0>/<button>
  // 不置 :focus-visible，:focus-within 会因点击残留焦点令图钉盖住呼吸灯）
  assert.ok(!style.includes(':focus-within .session-card__pinbtn'), '左槽图钉规则仍含 :focus-within（鼠标点击焦点残留回归）');
  assert.ok(!style.includes(':focus-within .session-card__status'), '左槽状态点规则仍含 :focus-within（鼠标点击焦点残留回归）');
});

await check('U8-TC5/TC6 CSS：--pinnable 状态点淡出四路（hover/focus-visible/:has/已置顶非紧急；A7 同步），批量模式不在淡出集合', () => {
  const m = /\.session-card--pinnable:hover \.session-card__status,\s*\n\s*\.session-card--pinnable:focus-visible \.session-card__status,\s*\n\s*\.session-card--pinnable:has\(\.session-card__pinbtn:focus-visible\) \.session-card__status,\s*\n\s*\.session-card--pinnable\.session-card--pinned:not\(\.session-card--urgent\) \.session-card__status\s*\{([^}]*)\}/.exec(style);
  assert.ok(m, '缺 --pinnable 状态点淡出四路规则组（A7 形态）');
  assert.ok(m[1]!.includes('opacity: 0'), '状态点淡出缺 opacity:0');
  // 批量模式永不误隐状态点：淡出选择器全部被 --pinnable（= !batchMode && !transient）门控
  const fadeAt = style.indexOf('.session-card--pinnable:hover .session-card__status');
  assert.ok(fadeAt > -1, '淡出规则组锚丢失');
  assert.ok(!style.slice(0, fadeAt).split('\n').slice(-4).join('\n').includes(':not(.batching)'), '淡出组不应含 batching 反向门控（--pinnable 已含批量豁免）');
});

await check('CSS 降级：prefers-reduced-motion 追加 .session-card__pinbtn { transition:none } 且 animation:none 恰 2 处（契约保持）', () => {
  const media = /@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/.exec(style);
  assert.ok(media, '缺 prefers-reduced-motion 块');
  const blk = media[1]!;
  assert.ok(/\.session-card__pinbtn\s*\{[^}]*transition: none/.test(blk), 'reduced-motion 块缺 .session-card__pinbtn transition:none');
  assert.equal((blk.match(/animation: none/g) ?? []).length, 2,
    `animation:none 应恰 2 处（.session-card + .session-card__status），实际 ${(blk.match(/animation: none/g) ?? []).length}`);
});

await check('全局色纪律：AppSidebar.vue 全文件零 #hex / rgb() 硬编码（新增 CSS 全走语义变量/color-mix）', () => {
  assert.equal((sidebar.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []).length, 0, '出现 #hex 硬编码');
  assert.equal((sidebar.match(/\brgb\(/g) ?? []).length, 0, '出现 rgb() 硬编码');
});

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
