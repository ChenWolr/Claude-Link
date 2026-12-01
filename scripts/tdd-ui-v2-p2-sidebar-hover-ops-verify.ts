// tdd-ui-v2-p2-sidebar-hover-ops-verify.ts
// 五点 UI v2 · 点 p2「侧栏会话行悬停操作零静息占位」契约脚本（P2-T1~T10 逐条转写）。
// 视觉与交互 1:1 唯一基准：docs/prototypes/ui-five-points-2026-11-29/option-a-zcode-native-v2.html
//   （原型 L193-224：.session-card 三级 --row-bg / .session-card__ops 绝对定位右浮层 + 渐变遮罩
//    + hover / focus-within 显隐；旧补的 --holding 第三路显隐已随 U9（2026-11-30）侧栏中断钮
//    移除，显隐收敛为 hover / focus-within 两路）。
// 断言面（源码结构钉 + 纯函数行为直测，同仓 tdd-sidebar-card-pin-verify 出卷口径）：
//   P2-T1 静息态操作区脱离文档流（position:absolute + opacity:0 + pointer-events:none，零占位）
//   P2-T2 悬停浮层显隐走 opacity/pointer-events（零 display 切换 → 标题/行宽零抖动）
//   P2-T3 浮层遮挡背景：linear-gradient(90deg, transparent→var(--row-bg)) 渐变遮罩（非纯透明）
//   P2-T4 超长标题静息态延展至行尾（基座 padding 不残留按钮预留位，标题 flex:1 省略）
//   P2-T5 暂态会话不渲染置顶按钮（U8 合并守卫 v-if="!batchMode && !session.transient"）
//   P2-T6 批量模式整组不渲染浮层（v-if="!batchMode" 守卫）
//   P2-T7 浮层删除钮仍接 confirmDelete 单删确认（不可撤销文案保留）
//   P2-T8 :focus-within 三路显隐之一（键盘焦点浮层可见）
//   P2-T9 (U9 2026-11-30 同步) 零 --holding 第三路负断言 + ops 容器零 holding 绑定、侧栏零中断钮
//   P2-T10 浮层置顶钮接 store.togglePin + 搜索过滤态置顶优先排序（纯函数直测 + store/repo 链钉）
// 运行：npx tsx scripts/tdd-ui-v2-p2-sidebar-hover-ops-verify.ts
// （登记：由 P9 点统一收口 scripts/selftest-static-list.txt 与 tsconfig.tdd.json，本点不碰注册表。）
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { groupSessionsByDate } from '../src/renderer/utils/group-sessions-by-date';
import type { Session } from '../src/shared/types/session';

const read = (rel: string): string => readFileSync(join(__dirname, rel), 'utf8');
const sidebar = read('../src/renderer/components/layout/AppSidebar.vue');
const storeSrc = read('../src/renderer/stores/session-store.ts');
const sessionRepoSrc = read('../src/main/database/repositories/session-repo.ts');

const style = sidebar.slice(sidebar.indexOf('<style'));

let pass = 0;
let fail = 0;
function check(name: string, fn: () => void): void {
  try { fn(); pass += 1; console.log(`  ✅ ${name}`); }
  catch (e) { fail += 1; console.log(`  ❌ ${name} — ${(e as Error).message.split('\n')[0]}`); }
}
function countOccurrences(haystack: string, needle: string): number {
  let n = 0;
  let i = haystack.indexOf(needle);
  while (i > -1) { n += 1; i = haystack.indexOf(needle, i + needle.length); }
  return n;
}
/** 括号配对切片（tdd-sidebar-collapse-lightweight-verify sliceBalanced 同口径）。 */
function sliceBalanced(src: string, startIdx: number): string {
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
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(startIdx, i + 1);
    }
  }
  return '';
}
function ruleBlock(src: string, selector: string): string {
  const idx = src.indexOf(selector);
  assert.ok(idx > -1, `样式源中未找到选择器字面 ${selector}`);
  return sliceBalanced(src, idx);
}
/** 行首锚定选择器块定位（防前缀误命中：`.session-card__name {` 会先撞上
    `.session-card.active .session-card__name {` 内嵌后缀，须 ^ 行首锚定）。 */
function ruleBlockAtLineStart(src: string, selector: string): string {
  const m = new RegExp(`^${selector.replace(/[{}]/g, '\\$&')}`, 'm').exec(src);
  assert.ok(m, `样式源中未找到行首选择器字面 ${selector}`);
  return sliceBalanced(src, m.index);
}
/** .session-card 基座块定位（含 background 声明的那块——文件内首个 .session-card { 是 stagger
    animation 块，tdd-sidebar-collapse-lightweight-verify baseCardBlock 同口径）。 */
function baseCardBlock(src: string): string {
  let from = 0;
  for (;;) {
    const idx = src.indexOf('.session-card {', from);
    assert.ok(idx > -1, '未找到含 background 声明的 .session-card 基座块');
    const block = sliceBalanced(src, idx);
    if (/\bbackground\s*:/.test(block)) return block;
    from = idx + 1;
  }
}

// ── 最小 Session 构造（tdd-sidebar-card-pin-verify 同款，含 updatedAt 注入） ──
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

// ── .session-card__ops 样式块与显隐规则组定位 ──
const opsBlock = ruleBlock(style, '.session-card__ops {');
// 显隐规则组：hover / focus-within 两路合一（原型 L215-216 形态；U9 2026-11-30 起旧 --holding
// 第三路已随侧栏中断钮移除）。
const showIdx = style.indexOf('.session-card:hover .session-card__ops');
assert.ok(showIdx > -1, '缺 .session-card:hover .session-card__ops 显隐规则');
const showGroup = sliceBalanced(style, showIdx);

console.log('\n=== P2-T1 · 静息态操作区不占正常布局宽度（正常路径） ===');

check('T1-1 ops 脱离文档流：position: absolute（静息零占位，标题行宽不被按钮预留）', () => {
  assert.match(opsBlock, /position:\s*absolute;/, 'ops 未脱离文档流（流内 flex 占位 = 静息右侧隐形留白）');
  assert.match(opsBlock, /right:\s*4px;/, 'ops 右缘锚点缺失（原型 right:4px）');
  assert.match(opsBlock, /top:\s*50%;/, 'ops 垂直锚点缺失（原型 top:50%）');
  assert.match(opsBlock, /transform:\s*translateY\(-50%\);/, 'ops 垂直居中缺失（原型 translateY(-50%)）');
});
check('T1-2 静息态不可见不可交互：opacity: 0 + pointer-events: none（零静息占位双保险）', () => {
  assert.match(opsBlock, /opacity:\s*0;/, 'ops 静息态未隐（opacity:0 缺失）');
  assert.match(opsBlock, /pointer-events:\s*none;/, 'ops 静息态未禁点击（pointer-events:none 缺失）');
});
check('T1-3 流内占位残根清零：ops 块不再声明 flex: none（流内 flex 预留位回潮即红）', () => {
  assert.ok(!/\bflex:\s*none;/.test(opsBlock), 'ops 仍带 flex:none（流内占位形态残留，静息态右侧隐形留白复现）');
});

console.log('\n=== P2-T2 · 悬停浮层显现且标题零抖动（正常路径） ===');

check('T2-1 hover 显隐走 opacity/pointer-events（零 display 切换 → 标题几何零变化）', () => {
  assert.match(showGroup, /opacity:\s*1;/, 'hover 显隐规则缺 opacity:1');
  assert.match(showGroup, /pointer-events:\s*auto;/, 'hover 显隐规则缺 pointer-events:auto');
  assert.ok(!/\bdisplay\s*:/.test(showGroup), 'hover 显隐规则含 display 切换（浮层挤入流内 = 标题突变缩短）');
});
check('T2-2 浮层为 absolute 覆盖层（标题 left 与行宽与浮层显隐解耦，抖动 ≤0.5px 结构保证）', () => {
  assert.match(opsBlock, /position:\s*absolute;/, 'ops 非覆盖层定位（显隐必然牵动标题几何）');
  // 标题自身 flex:1 + 省略（浮层显隐不参与 flex 分配）
  const nameBlock = ruleBlockAtLineStart(style, '.session-card__name {');
  assert.match(nameBlock, /flex:\s*1;/, '标题缺 flex:1（几何被流内兄弟牵动）');
});

console.log('\n=== P2-T3 · 浮层遮挡背景防文字重叠穿帮（正常路径） ===');

check('T3-1 渐变遮罩：linear-gradient(90deg, transparent 0% → var(--row-bg) 实色)（纯透明即红）', () => {
  assert.match(
    opsBlock,
    /background:\s*linear-gradient\(90deg,\s*transparent 0%,\s*var\(--row-bg\) \d+%,\s*var\(--row-bg\) 100%\);/,
    'ops 背景缺 transparent→var(--row-bg) 渐变遮罩（图标叠标题穿帮复现）',
  );
});
check('T3-2 遮罩层叠高于标题：ops 绝对定位覆盖层 + padding-left 20px 过渡缓冲', () => {
  assert.match(opsBlock, /position:\s*absolute;/, 'ops 非定位覆盖层（无法保证绘制高于流内标题）');
  assert.match(opsBlock, /padding-left:\s*20px;/, 'ops 缺左侧渐变过渡缓冲（原型 padding-left:20px）');
});
check('T3-3 --row-bg 三级变量链在场：基座 + hover + active（与当前行底色无缝融合）', () => {
  const base = baseCardBlock(style);
  assert.match(base, /--row-bg:/, '基座缺 --row-bg 局部变量');
  const hover = ruleBlock(style, '.session-card:hover {');
  assert.match(hover, /--row-bg:\s*var\(--color-panel-soft\);/, 'hover 缺 --row-bg=panel-soft 覆盖');
  const active = ruleBlock(style, '.session-card.active {');
  assert.match(
    active,
    /--row-bg:\s*color-mix\(in srgb, var\(--color-accent\) 11%, var\(--color-panel-soft\)\);/,
    'active 缺 --row-bg=accent 11% 混色覆盖',
  );
});

console.log('\n=== P2-T4 · 超长标题静息态延展至行尾（边界值） ===');

check('T4-1 基座 padding 不残留按钮预留位（静态 padding-right 回潮即红）', () => {
  const base = baseCardBlock(style);
  assert.match(base, /padding:\s*2px 8px;/, '基座 padding 漂移（静息态右侧预留位 = 长标题提前截断）');
  assert.ok(!/padding-right/.test(base), '基座残留独立 padding-right（隐藏按钮静态预留位回潮）');
});
check('T4-2 标题单行省略 + 占满有效内容区（flex:1 + min-width:0 + ellipsis）', () => {
  const nameBlock = ruleBlockAtLineStart(style, '.session-card__name {');
  assert.match(nameBlock, /flex:\s*1;/, '标题缺 flex:1');
  assert.match(nameBlock, /min-width:\s*0;/, '标题缺 min-width:0（flex 溢出链断裂）');
  assert.match(nameBlock, /text-overflow:\s*ellipsis;/, '标题缺单行省略');
});

console.log('\n=== P2-T5 · 暂态会话不渲染置顶按钮（边界值） ===');

check('T5-1 置顶钮守卫保留（U8 合并形态：v-if="!batchMode && !session.transient"，暂态未落库禁置顶 + 批量隐藏）', () => {
  const btnStart = sidebar.indexOf('class="session-card__pinbtn"');
  assert.ok(btnStart > -1, '缺置顶钮');
  const btnSlice = sidebar.slice(btnStart, sidebar.indexOf('</button>', btnStart));
  // 守卫在钮开标签上（切片自 class 起向后看 title/接线之前即含 v-if 不可靠，改为向前回溯开标签）
  const tagStart = sidebar.lastIndexOf('<button', btnStart);
  const openTag = sidebar.slice(tagStart, btnStart);
  assert.ok(openTag.includes('!session.transient') && openTag.includes('!batchMode'),
    '置顶钮缺复合守卫 !batchMode && !session.transient（重构误删暂态禁置顶/批量隐藏）');
  assert.ok(btnSlice.includes('@click.stop="store.togglePin(session.id)"'), '置顶钮置顶接线丢失');
});

console.log('\n=== P2-T6 · 批量模式不渲染单行操作浮层（异常路径） ===');

check('T6-1 ops 整组 v-if="!batchMode" 守卫保留（浮层不盖复选区/不误触单删）', () => {
  assert.ok(sidebar.includes('v-if="!batchMode"'), '缺批量守卫字面');
  assert.ok(
    sidebar.indexOf('class="session-card__ops"') > sidebar.indexOf('v-if="!batchMode"'),
    'ops 容器缺批量模式隐藏门控（v-if 未挂在 ops 上）',
  );
  assert.equal(countOccurrences(sidebar, 'class="session-card__ops"'), 1, 'ops 容器应恰 1 处');
});

console.log('\n=== P2-T7 · 浮层删除钮仍弹单删确认（异常路径） ===');

check('T7-1 删除钮 @click.stop="confirmDelete(session)"（阻冒泡防误切会话）+ 不可撤销文案保留', () => {
  const btnStart = sidebar.indexOf('class="session-card__delete"');
  assert.ok(btnStart > -1, '缺删除钮');
  const btnSlice = sidebar.slice(btnStart, sidebar.indexOf('</button>', btnStart));
  assert.ok(btnSlice.includes('@click.stop="confirmDelete(session)"'), '删除钮缺 confirmDelete 接线或阻冒泡');
  assert.ok(sidebar.includes('确定删除会话「${session.name}」？此操作不可撤销。'), '单删确认弹窗文案缺失');
});

console.log('\n=== P2-T8 · 键盘焦点浮层保持可见（并发与状态） ===');

check('T8-1 :focus-within 为显隐三路之一（仅绑 :hover 遗漏键盘路径即红）', () => {
  assert.ok(style.includes('.session-card:focus-within .session-card__ops'), '缺 :focus-within ops 显隐分支');
  // 同一规则组内合并（原型形态）：hover 分支与 focus-within 分支同块，同享 opacity/pointer-events
  const groupStart = style.indexOf('.session-card:hover .session-card__ops');
  const groupBlock = sliceBalanced(style, groupStart);
  assert.ok(groupBlock.includes('.session-card:focus-within .session-card__ops'), 'focus-within 未与 hover 同组（显隐语义分叉）');
  assert.match(groupBlock, /opacity:\s*1;\s*pointer-events:\s*auto;/, '显隐组缺 opacity+pointer-events 双声明');
});

console.log('\n=== P2-T9 · 显隐仅 hover / focus-within 两路（U9 2026-11-30 同步，并发与状态） ===');

check('T9-1 (U9 负断言) 显隐规则组无 --holding 第三路（长按中断态已随侧栏中断钮移除）+ 两路同组保留', () => {
  const groupStart = style.indexOf('.session-card:hover .session-card__ops');
  const groupBlock = sliceBalanced(style, groupStart);
  assert.ok(!groupBlock.includes('--holding'), '显隐规则组仍含 --holding 第三路（U9 后应绝迹）');
  assert.ok(groupBlock.includes('.session-card:focus-within .session-card__ops'), 'hover / focus-within 两路应同组保留');
});
check('T9-2 (U9 负断言) ops 容器零 --holding 类绑定、侧栏零中断钮（防回潮）', () => {
  const opsStart = sidebar.indexOf('class="session-card__ops"');
  assert.ok(opsStart > -1, '缺 ops 容器');
  const tagSlice = sidebar.slice(opsStart, sidebar.indexOf('>', opsStart));
  assert.ok(!tagSlice.includes('--holding'), 'ops 容器仍绑定 --holding 类（U9 后应绝迹）');
  assert.ok(!sidebar.includes('session-card__interrupt'), '侧栏仍残留中断钮');
});

console.log('\n=== P2-T10 · 搜索过滤态浮层置顶保持优先排序（并发与状态） ===');

check('T10-1 浮层置顶钮接入 store.togglePin（乐观 patch → IPC → 权威重拉 → 失败回滚链保留）', () => {
  assert.ok(countOccurrences(sidebar, '@click.stop="store.togglePin(session.id)"') === 1, '浮层置顶钮未接 togglePin');
  const fnIdx = storeSrc.indexOf('async togglePin(sessionId: string)');
  assert.ok(fnIdx > -1, '缺 store.togglePin');
  const body = sliceBalanced(storeSrc, fnIdx);
  const patchIdx = body.indexOf('patchSessionInLists(sessionId, { pinnedAt: wasPinned ? null : Date.now() })');
  const ipcIdx = body.indexOf('window.claudeLink.setSessionPinned(sessionId, !wasPinned)');
  const reloadIdx = body.indexOf('await this.loadSessions()');
  assert.ok(patchIdx > -1 && ipcIdx > patchIdx && reloadIdx > ipcIdx, 'togglePin 乐观链断裂');
});
check('T10-2 搜索过滤态（filtered 子集输入）置顶优先重排：pinned 桶恒首组 + pinnedAt DESC（纯函数直测）', () => {
  const NOW = new Date(2026, 8, 23, 15, 0, 0);
  // 模拟搜索命中集：命中 3 条，其中 1 条已置顶——过滤态排序链不得退化（置顶仍浮顶）
  const groups = groupSessionsByDate(
    [
      session('hit-plain', null, null, '2026-09-23T10:00:00.000Z'),
      session('hit-pin', null, 3000, '2026-09-23T11:00:00.000Z'),
      session('hit-older', null, null, '2026-09-15T10:00:00.000Z'),
    ],
    NOW,
  );
  assert.equal(groups[0]!.key, 'pinned', '搜索过滤子集内置顶会话未浮顶（排序链退化）');
  assert.deepEqual(groups[0]!.sessions.map((s) => s.id), ['hit-pin']);
  assert.deepEqual(groups.slice(1).map((g) => g.key), ['today', 'older']);
});
check('T10-3 SQL 权威序兜底保留（pinned 优先前缀 ORDER BY，重拉不丢置顶序）', () => {
  assert.ok(sessionRepoSrc.includes('ORDER BY (pinned_at IS NOT NULL) DESC, pinned_at DESC'), 'repo 置顶优先序丢失');
});

console.log('\n=== 全局红线回声 · 本点样式零硬编码色 ===');

check('X-1 ops 相关新增样式零 #hex / rgb()（全部 var()/color-mix()/transparent）', () => {
  const segment = style.slice(style.indexOf('.session-card {'));
  const bad = segment.match(/#[0-9a-fA-F]{3,8}\b|\brgba?\(/g) || [];
  assert.deepEqual(bad, [], `会话卡样式段发现硬编码色：${bad.join(', ')}`);
});

console.log(`\n===== tdd-ui-v2-p2-sidebar-hover-ops-verify: ${pass} pass / ${fail} fail =====`);
process.exit(fail === 0 ? 0 : 1);
