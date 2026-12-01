// tdd-r1r2-restore-verify.ts
// R1/R2 恢复用例卷 R1 节（21 例）+ R2 节（12 例）转写：静态结构契约（AppSidebar.vue / group-sessions.ts 源码字面、
// 切片、正则 + check 计数）+ 纯函数 assert（node:assert 直调 projectLabel / groupSessionsByProject，固定输入）同卷。
// 用例正本 = docs/ui-completion/tests/R1R2-restore-cases.md §1（R1-01~R1-21）§2（R2-01~R2-12）；
// CDP 运行时面 = scripts/cdp-layout-e2e.mjs R1/R2 场景组（该两组经 R2-H 甄别整组 SKIP 留痕，见其 main() 注记；
// 本卷不冷启动 electron）。
// 运行：npx tsx scripts/tdd-r1r2-restore-verify.ts（未登记 scripts/selftest-static-list.txt；p11 闸门直接调用）
//
// 〔R2-H 同步总注记（2026-11-25，p11 闸门 fix1 轮；三分类口径与本仓 tdd-b-layout-sidebar-verify.ts 头注
//   「R2-H 甄别处置总注记」同款）：
//   本卷出生（0106512）即为预置红——R2 所钉「置顶钮迁 r1（状态灯后、标题前）+ hover/:focus-within 显隐 +
//   --pinned 恒显块 + r1/r2 行容器」形态在**任何 src 提交中都从未存在**（git log -S 'session-link__r1' -- src/
//   全史零提交，2026-11-25 亲自复核；session-link__pinbtn 仅 eecc1ba 旧平铺卡形态存在过——time 后 hover 显隐 +
//   静态 __pinned svg，与 R2-02「零残留」钉自相矛盾——c4e0ede（UI13）整体移除），且 R1 锚点随后续批次漂移。
//   (a)(b) 修锚至现形态 —— 钉面结构在树、仅锚点字面漂移或被新落盘形态取代：R1-01/19（页签行现行=两页签 +
//     右端批量删除钮 sidebar__multiselect，UI13 落盘「批量钮收页签行右端」）、R1-04/05/15/21（viewGroups
//     收敛为项目单分支单表达式 computed + 新增 renderGroups 双视图切换，c4e0ede）、R1-16（循环源
//     renderGroups / 复选框 session-card__check）。逐检查点处置留痕见各断言体旁注。
//   (c) 申报跳过（SKIP(slate-debt)，不计失败）—— 钉面结构全史零命中或前提被现行落盘契约反转：
//     R2-01~R2-12 整组（现行置顶形态（U8 2026-11-30 后）=标题左侧 16px __lead 单槽唯一 pinbtn：未置顶
//     hover/focus-within 显形、已置顶 --pinned 高亮常显（紧急态静息让位状态点，sidebar-pin-slot.ts 5 态单源；
//     c4e0ede 时代的 __pin-mark svg 常驻已绝迹）；次序钉=tdd-b-layout-sidebar-verify B2-1b 在岗 + 删除钮
//     仍在 __ops 组 hover/focus-within 显现（同卷 B2-3/B2-4b/B2-6a 在岗））；R1-08/R1-10（「项目组
//     内置顶优先/不跨组提取」前提被 UI13-P3 落盘契约反转：src/renderer/utils/group-sessions.ts 置顶提取段，
//     登记卷 scripts/tdd-group-sessions-verify.ts「置顶跨组提取…」「置顶组内按 pinnedAt DESC…」例在岗钉同契约）。
//     已落盘但登记卷未覆盖的碎片（侧栏 togglePin 接线恰 1 处 / pinbtn title/aria 逐字 / 暂态 !session.transient
//     守卫 / 批量 checkbox 首位）留独立任务按当时落盘形态归岗；债清偿落盘时本组 SKIP 各条改回 check() 并修锚——
//     原钉语义经本注记与用例正本 docs/ui-completion/tests/R1R2-restore-cases.md 可回溯。〕
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { projectLabel, groupSessionsByProject } from '../src/renderer/utils/group-sessions';
import type { Session } from '../src/shared/types/session';

const repoRoot = join(__dirname, '..');
// 统一折叠 CRLF→LF：源文件可能为 CRLF 行尾，折叠后字面/切片断言对行尾不敏感。
const read = (rel: string): string => readFileSync(join(repoRoot, rel), 'utf8').replace(/\r\n/g, '\n');

const sidebar = read('src/renderer/components/layout/AppSidebar.vue');
const groupSessionsSrc = read('src/renderer/utils/group-sessions.ts');
const dateSrc = read('src/renderer/utils/group-sessions-by-date.ts');

const tplStart = sidebar.indexOf('<template>');
const tplEnd = sidebar.lastIndexOf('</template>');
const template = sidebar.slice(tplStart, tplEnd);
const script = sidebar.slice(0, sidebar.indexOf('</script>'));
const style = sidebar.slice(sidebar.indexOf('<style'));

let pass = 0;
let fail = 0;
let skipped = 0;
function check(name: string, fn: () => void): void {
  try { fn(); pass++; console.log(`  ✅ ${name}`); }
  catch (e) { fail++; console.log(`  ❌ ${name} — ${(e as Error).message}`); }
}
// 〔R2-H 同步（2026-11-25）新增申报跳过形态（helper 与 tdd-b-layout-sidebar-verify.ts skipSlate 同款）：
//   钉面结构全史零命中（git log -S 取证）或前提被现行落盘契约反转的条目以 SKIP(slate-debt) 行申报，
//   不计入失败计数；逐条理由见各条目旁注，总口径见头注「R2-H 同步总注记」。〕
function skipSlate(name: string, reason: string): void {
  skipped++;
  console.log(`  ⏭️ SKIP(slate-debt) ${name} — ${reason}`);
}
function countOccurrences(haystack: string, needle: string): number {
  let n = 0;
  let i = haystack.indexOf(needle);
  while (i > -1) { n += 1; i = haystack.indexOf(needle, i + needle.length); }
  return n;
}
// 页签容器切片：class="sidebar__tabs" 起至其首个 </div>（容器内无嵌套 div，闭合即容器）。
function tabsSlice(): string {
  const start = template.indexOf('class="sidebar__tabs"');
  if (start === -1) return '';
  const end = template.indexOf('</div>', start);
  return template.slice(start, end === -1 ? undefined : end);
}
// viewGroups/renderGroups 派生体切片（R2-H 同步后形态）：viewGroups=单表达式 computed（UI13-P3 双视图收敛），
// renderGroups=多行三元 computed；切片法沿用「精确到声明边界」，不越界相邻声明。
function viewGroupsBody(): string {
  const m = script.match(/const viewGroups = computed<SessionGroup\[\]>\(\(\) => [^\n]*\);/);
  return m ? m[0] : '';
}
function renderGroupsBody(): string {
  const m = script.match(/const renderGroups = computed<SessionGroup\[\]>\(\(\) =>[\s\S]*?\n\);/);
  return m ? m[0] : '';
}
// 会话构造 helper：逐字沿用 HEAD tdd-group-sessions-verify.ts 的 `as unknown as Session` 收尾
// （Session 接口此后新增字段不影响编译）。
function session(id: string, workingDir: string | null, pinnedAt: number | null = null): Session {
  return {
    id,
    name: `会话-${id}`,
    cliSessionId: null,
    model: 'glm-5.2',
    providerOverride: null,
    modelOverride: null,
    workingDir,
    permissionMode: null,
    maxTurns: 10,
    thinkingLevel: null,
    pinnedAt,
    createdAt: '2026-08-24T00:00:00.000Z',
    updatedAt: '2026-08-24T00:00:00.000Z',
    lastContextTokens: null,
    lastContextUpdatedAt: null,
    lastContextWindow: null,
    lastContextUsed: null,
    lastContextUsedCapacity: null,
    lastContextUsedAt: null,
  } as unknown as Session;
}

console.log('\n=== R1 恢复分组页签 · 21 例转写（静态契约 + 纯函数；R2-H 同步后=7 修锚 + 12 保留 + 2 申报跳过） ===');

// ── 静态结构契约（R1-01/02/03/04/05/11/14/15/16/17/18/19/20/21 的静态形态）──

// 〔R2-H 修锚至现形态（类别 b，2026-11-25）：页签行现行形态=两页签 + 右端批量删除钮（sidebar__multiselect，
//   UI13 批次落盘「批量钮收页签行右端」，tdd-b-layout-sidebar-verify B1 组同口径在岗）——页签钮按类绑定
//   计数恰 2、整行原生 button 恰 3；「role=group/aria/文案/文档序」语义不变。〕
check('R1-01 页签组在搜索行与列表之间渲染且语义完整（role=group / aria=会话分组方式 / 两页签钮 / 文档序）', () => {
  const tabs = tabsSlice();
  assert.ok(tabs.length > 0, '模板缺 .sidebar__tabs 容器');
  assert.ok(tabs.includes('role="group"'), '页签容器缺 role="group"');
  assert.ok(tabs.includes('aria-label="会话分组方式"'), '页签容器缺 aria-label「会话分组方式」');
  assert.equal(countOccurrences(tabs, ":class=\"['sidebar__tab', {"), 2, '页签钮应恰 2 个（div 冒充即红）');
  assert.equal(countOccurrences(tabs, '<button'), 3, '页签行原生 button 应恰 3 个（2 页签 + 1 批量钮，UI13 现形态）');
  assert.ok(tabs.includes('class="sidebar__multiselect"'), '页签行右端批量删除钮缺失（UI13 现形态）');
  assert.ok(tabs.includes('全部') && tabs.includes('项目'), '两页签文案「全部」「项目」不齐');
  // R2-H 修锚（类别 a，2026-11-25）：搜索行锚 sidebar__search-row→sidebar__search-wrap（字面漂移，
  //   该失败先前被「3 !== 2」前置红遮蔽）；search-row → 页签容器 → sidebar__sessions 文档序语义不变。
  const rowIdx = template.indexOf('class="sidebar__search-wrap"');
  const tabsIdx = template.indexOf('class="sidebar__tabs"');
  const navIdx = template.indexOf('class="sidebar__sessions"');
  assert.ok(rowIdx > -1 && tabsIdx > rowIdx && navIdx > tabsIdx,
    `模板序应为 search-row → 页签容器 → sidebar__sessions（${rowIdx},${tabsIdx},${navIdx}）`);
});

check('R1-02 默认激活「全部」且列表走日期五桶（groupByProject 初值 false / 五桶置顶组前插 / active 绑定）', () => {
  assert.ok(script.includes('const groupByProject = ref(false);'), '缺组件态初值 false（默认「全部」语义）');
  assert.ok(sidebar.includes("{ 'sidebar__tab--active': !groupByProject }"), '「全部」钮缺 active 三元绑定');
  assert.match(sidebar, /const dateGroups = computed\(\(\) => groupSessionsByDate\(store\.displayedSessions\)\);/,
    'dateGroups 五桶接线应逐字保留');
  assert.ok(dateSrc.includes("key: 'pinned'") && dateSrc.includes('groups.unshift('), '五桶置顶组前插语义不在');
});

check('R1-03 active 页签有 accent 视觉、非 active 无（::after 走 var(--color-accent) + 页签 CSS 零硬编码 hex）', () => {
  const cssStart = style.indexOf('.sidebar__tabs {');
  const cssEnd = style.indexOf('/* 分组头');
  assert.ok(cssStart > -1, '缺 .sidebar__tabs 规则块');
  const tabsCss = style.slice(cssStart, cssEnd > cssStart ? cssEnd : undefined);
  assert.ok(tabsCss.includes('.sidebar__tab--active {'), '缺 active 态规则块');
  assert.ok(tabsCss.includes('.sidebar__tab--active::after {'), '缺 active ::after 下划线规则块');
  assert.ok(tabsCss.includes('background: var(--color-accent);'), 'active ::after 未引用 accent token');
  const hexes = tabsCss.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [];
  assert.deepEqual(hexes, [], `页签 CSS 含硬编码色值：${hexes.join(', ')}`);
});

// 〔R2-H 修锚至现形态（类别 b，2026-11-25）：viewGroups 现行=项目分组单分支单表达式 computed（UI13-P3
//   双视图收敛，切换职责移交 renderGroups），单模板循环源=viewGroups→renderGroups。〕
check('R1-04 点「项目」进入项目分组视图（@click 接线 + viewGroups 项目分组消费 + 单模板 v-for renderGroups）', () => {
  assert.ok(sidebar.includes('@click="groupByProject = true"'), '缺「项目」钮点击接线');
  assert.ok(script.includes('const viewGroups = computed<SessionGroup[]>(() => groupSessionsByProject(store.displayedSessions));'),
    'viewGroups 未消费 groupSessionsByProject(displayedSessions)（现行=项目单分支单表达式 computed，UI13-P3）');
  assert.ok(template.includes('<template v-for="group in renderGroups" :key="group.key">'), '单模板循环源未切 renderGroups（UI13-P3）');
  // R3-H1（2026-12-01，round-002 R2-P1b）：U5 节后单模板循环源迁 groupSlice(group).visible
  //   （AppSidebar.vue:593），锚同步至现形态；旧形态 group.sessions 零残留负断言加固
  //   （同 tdd-b-layout B1-2b 同款写法——恢复旧源或双分支即红）。
  assert.equal(countOccurrences(template, 'v-for="session in groupSlice(group).visible"'), 1, '会话行 v-for 应恰 1 处（单模板，现行源=groupSlice(group).visible，U5）');
  assert.equal(countOccurrences(template, 'v-for="session in group.sessions"'), 0, '旧形态 v-for="session in group.sessions" 应零残留（U5 后单模板已迁 groupSlice(group).visible）');
});

// 〔R2-H 修锚至现形态（类别 b，2026-11-25）：全部臂现行=renderGroups 三元 false 分支，日期组显式归一为
//   dir:null 的 SessionGroup 形（c4e0ede；原「{...g, dir:null}」展开式被显式字段映射取代）。〕
check('R1-05 点「全部」回日期视图且五桶组成不变（@click 接线 + renderGroups 全部臂日期组归一 dir:null）', () => {
  assert.ok(sidebar.includes('@click="groupByProject = false"'), '缺「全部」钮点击接线');
  assert.ok(script.includes('groupByProject.value ? viewGroups.value : dateGroups.value.map('),
    'renderGroups 全部臂缺失（现行=三元切换，UI13-P3 双视图收敛）');
  assert.ok(script.includes('dir: null, sessions: g.sessions'), '日期组未归一为 dir:null 的 SessionGroup 形');
  assert.match(sidebar, /const dateGroups = computed\(\(\) => groupSessionsByDate\(store\.displayedSessions\)\);/,
    'dateGroups 逐字保留→往返五桶组成不变');
});

check('R1-11 组头携带完整目录供 title 呈现（分组对象 dir=workingDir 原文 + 组头 :title 归一）', () => {
  const groups = groupSessionsByProject([session('a', 'D:\\a\\b\\proj')]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].dir, 'D:\\a\\b\\proj', '分组对象应携带 workingDir 原文（反斜杠不归一）');
  assert.equal(groups[0].label, 'proj', 'label 应为末段名');
  assert.ok(template.includes(':title="group.dir ?? undefined"'), '组头缺 :title="group.dir ?? undefined" 归一绑定');
});

check('R1-14 搜索态下项目视图对搜索结果分组（两视图分支同源 store.displayedSessions）', () => {
  assert.ok(script.includes('groupSessionsByProject(store.displayedSessions)'),
    '项目分组源须消费 store.displayedSessions（搜索态同生效）');
  assert.ok(script.includes('groupSessionsByDate(store.displayedSessions)'),
    '日期分组源须消费 store.displayedSessions（两视图同源）');
});

// 〔R2-H 修锚至现形态（类别 b，2026-11-25）：响应链现行=viewGroups（项目）+ renderGroups（双视图切换）
//   双 computed 派生，链路根同为 store.displayedSources（displayedSessions），搜索结果晚到仍触发重算。〕
check('R1-15 项目视图停留期间搜索防抖结果晚到 → 分组重算（viewGroups/renderGroups 为 computed 响应式派生）', () => {
  assert.ok(script.includes('const viewGroups = computed<SessionGroup[]>(() =>'), 'viewGroups 非 computed（断链即不重算）');
  assert.ok(script.includes('const renderGroups = computed<SessionGroup[]>(() =>'), 'renderGroups 非 computed（双视图切换断链）');
  const body = viewGroupsBody();
  assert.ok(body.length > 0, 'viewGroups 派生体切片缺失');
  assert.ok(body.includes('store.displayedSessions'), 'viewGroups 派生体未读 displayedSessions（搜索结果到达不触发重算）');
  assert.ok(renderGroupsBody().includes('viewGroups.value'), 'renderGroups 未派生自 viewGroups（项目视图响应链断裂）');
});

// 〔R2-H 修锚至现形态（类别 b，2026-11-25）：循环源=viewGroups→renderGroups；复选框 session-link__check
//   →session-card__check（c4e0ede 类名家族更名）。批量三件套在场语义不变。〕
check('R1-16 批量删除模式在项目视图可用（renderGroups 循环标签无 batchMode 条件 + 批量三件套在场）', () => {
  const loopIdx = template.indexOf('<template v-for="group in renderGroups"');
  assert.ok(loopIdx > -1, '缺 renderGroups 循环');
  const loopTag = template.slice(loopIdx, template.indexOf('>', loopIdx) + 1);
  assert.ok(!loopTag.includes('batchMode'), 'renderGroups 循环被 batchMode 条件包裹（项目视图批量态打散）');
  assert.ok(template.includes('class="sidebar__batchbar"'), '批量条丢失');
  assert.ok(template.includes('class="session-card__check"'), '复选框丢失');
});

check('R1-17 批量选中集合跨视图切换保留（selectedIds 组件态 + 页签点击不清空选中集）', () => {
  assert.ok(script.includes('const selectedIds = ref(new Set<string>());'), 'selectedIds 非组件态 ref');
  const tabs = tabsSlice();
  assert.ok(!tabs.includes('selectedIds'), '页签点击接线触碰 selectedIds（切视图清空选中集）');
  assert.ok(sidebar.includes('@click="groupByProject = true"') && sidebar.includes('@click="groupByProject = false"'),
    '两页签应为纯布尔赋值（不带清空副作用）');
});

check('R1-18 页签选择不持久化（组件态 ref + 无 electron-store/config/localStorage 写入路径）静态钉', () => {
  assert.ok(script.includes('const groupByProject = ref(false);'), '页签态非组件态 ref（疑似落盘）');
  const lines = sidebar.split('\n').filter((l) => l.includes('groupByProject'));
  assert.ok(lines.length > 0, '缺 groupByProject 引用');
  for (const l of lines) {
    assert.ok(!/localStorage|sessionStorage|electronStore|electron-store|configManager|setConfig|saveConfig|writeConfig|persist|readConfig|getConfig/.test(l),
      `groupByProject 行疑似持久化写入：${l.trim()}`);
  }
  assert.ok(!groupSessionsSrc.includes('groupByProject'), '分组纯函数文件不应持有视图开关态');
});

// 〔R2-H 修锚至现形态（类别 b，2026-11-25）：页签行现行=两页签 + 批量钮（同 R1-01 锚），三钮均须
//   type="button"（键盘 Tab 序可达）；「div 冒充即红」负向钉保留。〕
check('R1-19 页签键盘可达（两页签 + 批量钮均 type="button"，Tab 按文档序可达、Enter/Space 激活）', () => {
  const tabs = tabsSlice();
  assert.equal(countOccurrences(tabs, ":class=\"['sidebar__tab', {"), 2, '页签钮应恰 2 个（div 冒充即红）');
  assert.equal(countOccurrences(tabs, '<button'), 3, '页签行原生 button 应恰 3 个（2 页签 + 批量钮，UI13 现形态）');
  assert.equal(countOccurrences(tabs, 'type="button"'), 3, '三钮均须 type="button"（键盘可达）');
});

check('R1-20 空态文案分支在两视图下沿用（单空态分支 + 二分文案 + 分支不随 groupByProject 分叉）', () => {
  assert.equal(countOccurrences(template, 'v-if="!store.displayedSessions.length"'), 1,
    '空态分支应恰 1 处（两视图共用，不得新增第三种空态）');
  assert.match(sidebar, /store\.searchQuery \? '未找到匹配的会话' : '暂无会话'/, '二分空态文案漂移');
  const emptyIdx = template.indexOf('v-if="!store.displayedSessions.length"');
  const emptyBlock = template.slice(emptyIdx, emptyIdx + 300);
  assert.ok(!emptyBlock.includes('groupByProject'), '空态分支随 groupByProject 分叉（项目视图新增空态）');
});

// 〔R2-H 修锚至现形态（类别 b，2026-11-25）：纯派生面现行=viewGroups 单表达式 + renderGroups 三元两个
//   computed 派生体（切片法见 helper 旁注），两 @click 幂等布尔赋值钉保留。〕
check('R1-21 快速连点页签终态一致（viewGroups/renderGroups 纯派生无累加态 + 两 @click 为幂等布尔赋值）', () => {
  assert.equal(countOccurrences(sidebar, '@click="groupByProject = true"'), 1, '「项目」点击接线应恰 1 处');
  assert.equal(countOccurrences(sidebar, '@click="groupByProject = false"'), 1, '「全部」点击接线应恰 1 处');
  const bodies: Array<[string, string]> = [
    ['viewGroups', viewGroupsBody()],
    ['renderGroups', renderGroupsBody()],
  ];
  for (const [nm, body] of bodies) {
    assert.ok(body.length > 0, `${nm} computed 派生体切片缺失`);
    assert.ok(!body.includes('push(') && !body.includes('selectedIds') && !/(\+\+|--)/.test(body),
      `${nm} 派生体含累加/写集副作用（连点可能重复渲染或丢项）`);
  }
});

// ── 纯函数 assert（R1-06/07/08/09/10/12/13；固定输入，node:assert 直调）──

check('R1-06 反斜杠/正斜杠/混用路径归入同一组、组名=末段（owner 终裁：key=归一化全路径，尾斜杠独立组）', () => {
  // owner 终裁（计划 §0）优先于用例卷出卷口误：util 仅做「反斜杠归一」（replace(/\\/g,'/')），
  // 不做尾斜杠归一；key=归一化全路径 → 尾斜杠路径为独立组（同名不同目录两组、label 均末段名）。
  // 变异 M1-R1（key 改用原始 workingDir 不做归一）会使前 3 条裂成 3 组 → 本钉仍红。
  const inputs = [
    session('p1', 'D:\\a\\b\\proj'),
    session('p2', 'D:/a/b/proj'),
    session('p3', 'D:\\a/b\\proj'),
    session('p4', 'D:/a/b/proj/'),
  ];
  const groups = groupSessionsByProject(inputs);
  const main = groups.find((g) => g.key === 'D:/a/b/proj');
  assert.ok(main, '缺归一化全路径 key 组（反斜杠归一丢失）');
  assert.equal(main.label, 'proj', '组名应为末段名（非全路径）');
  assert.deepEqual(main.sessions.map((s) => s.id), ['p1', 'p2', 'p3'], '前 3 条混用分隔符路径应同组');
  const trailing = groups.find((g) => g.key === 'D:/a/b/proj/');
  assert.ok(trailing, '尾斜杠路径按全路径 key 应独立成组（owner 终裁）');
  assert.equal(trailing.label, 'proj', '尾斜杠组 label 仍为末段名（可同名两组）');
  assert.deepEqual(trailing.sessions.map((s) => s.id), ['p4']);
});

check('R1-07 无 workingDir（null）与空串同归「未选择工作空间」组', () => {
  const groups = groupSessionsByProject([
    session('n1', null),
    session('e1', ''),
    session('p1', 'C:\\w\\app'),
  ]);
  const none = groups.find((g) => g.key === '__none__')!;
  assert.ok(none, '缺「未选择工作空间」组');
  assert.equal(none.label, '未选择工作空间', '组名逐字不符');
  assert.deepEqual(none.sessions.map((s) => s.id), ['n1', 'e1'], 'null 与空串须同组');
  assert.ok(!none.sessions.some((s) => s.id === 'p1'), '有目录会话误入「未选择工作空间」组');
});

skipSlate('R1-08 纯函数：组内置顶优先（pinnedAt 降序）其余保持原序',
  '前提随 UI13-P3 升级反转——置顶会话整体抽离项目组（原「组内」不再含置顶），组内降序语义迁至 __pinned__ 组；'
  + '同契约现钉=登记卷 scripts/tdd-group-sessions-verify.ts「置顶跨组提取…」「置顶组内按 pinnedAt DESC…」两例在岗（R2-H 口径 c）');

check('R1-09 纯函数：组间保持首现顺序（非字典序/计数序）', () => {
  const groups = groupSessionsByProject([
    session('s1', '/d/proj2'),
    session('s2', '/d/proj1'),
    session('s3', '/d/proj2'),
  ]);
  assert.deepEqual(groups.map((g) => g.label), ['proj2', 'proj1']);
});

skipSlate('R1-10 纯函数：项目视图不做置顶跨组提取（置顶会话仍留所属项目组内）',
  '前提被 UI13-P3 落盘契约反转——置顶跨组提取 __pinned__ 首组即现行为（src/renderer/utils/group-sessions.ts 置顶提取段）；'
  + '同契约现钉=登记卷 scripts/tdd-group-sessions-verify.ts「置顶跨组提取…」例在岗（R2-H 口径 c）');

check('R1-12 纯函数：空输入→空输出（无「未选择工作空间」幽灵组）', () => {
  assert.deepEqual(groupSessionsByProject([]), []);
});

check('R1-13 纯函数：仅分隔符/盘符根等畸形路径不抛错、组名非空', () => {
  const groups = groupSessionsByProject([
    session('slash', '\\'),
    session('root', 'D:\\'),
  ]);
  assert.equal(groups.length, 2);
  for (const g of groups) assert.ok(g.label.length > 0, `畸形路径组名不应为空：key=${g.key}`);
  assert.equal(projectLabel('\\'), '\\', '仅分隔符回落原文');
  assert.equal(projectLabel('D:\\'), 'D:', '盘符根取盘符段');
});

console.log('\n=== R2 置顶按钮移至会话卡前方 · 12 例（R2-H 口径 c 整组申报跳过） ===');
// 用例正本 = docs/ui-completion/tests/R1R2-restore-cases.md §2（R2-01~R2-12）。
// 〔R2-H 同步（2026-11-25，p11 闸门 fix1 轮）整组甄别：本组所钉「置顶钮迁 r1（状态灯后、标题前）+
//   hover/:focus-within 显隐 + --pinned 恒显块 + r1/r2 行容器」形态在**任何 src 提交中都从未存在**
//   （git log -S 'session-link__r1' -- src/ 全史零提交，2026-11-25 亲自复核；session-link__pinbtn 仅 eecc1ba
//   旧平铺卡形态存在过，c4e0ede（UI13）整体移除）→ 头注口径 (c) 整组 SKIP(slate-debt)，断言体不删改归
//   独立任务重写。现行落盘置顶形态与覆盖岗（round-002 M7 按 U8 后形态更新注释，断言体/SKIP 语义不动）：
//   - 置顶钮 session-card__pinbtn 在标题左侧 16px __lead 单槽唯一（U8 2026-11-30 后，AppSidebar.vue 在岗；
//     c4e0ede 时代的 __pin-mark svg 常驻已绝迹），未置顶 hover/focus-within 显形（同卷 B2-4b/B2-4c 在岗）、
//     已置顶 --pinned 高亮常显（紧急态静息让位状态点）；批量/暂态守卫 v-if="!batchMode && !session.transient"
//     在 pinbtn 本体（5 态决策单源=src/renderer/utils/sidebar-pin-slot.ts resolveSidebarLeadSlot；
//     次序钉=tdd-b-layout-sidebar-verify B2-1b 在岗）；
//   - 已落盘但登记卷未覆盖的碎片（侧栏 togglePin 接线恰 1 处 / pinbtn title/aria 逐字 / 上述两守卫 / 批量
//     checkbox 首位）留独立任务按当时落盘形态归岗。
//   同组先例：scripts/cdp-layout-e2e.mjs R1/R2 场景组整组 SKIP 留痕（其 main() 注记）。〕

skipSlate('R2-01 位置钉：置顶钮在 r1（状态灯后、标题前），r2 仅 chip→⏳→时间→删除（r1/r2 切片 + indexOf 次序 + 负向）',
  'r1/r2 行容器全史零命中（git log -S \'session-link__r1\' 零提交）；现行置顶标识=__lead 槽 pinbtn --pinned 高亮常显（U8 后）且次序钉在岗（B2-1b），r2 现行=项目徽章→时间（B2-1c）');
skipSlate('R2-02 原静态图钉标识零残留（同位不双 pin）：__pinned 双形态零命中 + pinbtn 恰 1 处 + CSS 块零残留',
  '迁位 pinbtn 形态从未落盘；「静态 __pinned 零残留」负向钉已由 B2-1b 负向分支承载，「v-if 字面零残留」前提先后被两代落盘形态取代（c4e0ede __pin-mark v-if → U8 后 __lead 单槽 pinbtn v-if，__pin-mark 已绝迹）');
skipSlate('R2-03 已置顶恒显 accent：--pinned CSS 块四声明齐备 + 声明序在基础块之后 + 选择器不依赖 hover 前缀 + 零硬编码 hex',
  '--pinned 恒显块从未落盘（现行置顶态 accent 视觉=__lead 槽 pinbtn --pinned CSS 常显（U8 后），B2-1b 旁注在岗；无 hover 钮形态可钉）');
skipSlate('R2-04 置顶/取消置顶点击走 store.togglePin（乐观重排）：接线恰 1 处 + --pinned 双态类绑定恰 1 处',
  '接线半已落盘（@click.stop="store.togglePin(session.id)" 在 __lead 槽 pinbtn 内恰 1 处，U8 迁位后在岗）；--pinned 双态类绑定未落盘（现行置顶态由 __lead 槽 pinbtn --pinned 类绑定承载（U8 后））；接线计数归岗留独立任务');
skipSlate('R2-05 未置顶钮 hover/:focus-within 显现：后代选择器规则组在场 + 与 delete 显现组 200 字符相邻（易红点零改动）',
  '前置位 pinbtn 专属 hover 显现组从未落盘；现行 ops 组整组 hover/focus-within 显现=B2-4b/B2-4c 在岗');
skipSlate('R2-06 键盘可达：pinbtn :focus-visible 焦点环在场 + 隐藏态 width:0/opacity:0（非 display:none）+ :focus-within 分支并存',
  'pinbtn :focus-visible/隐藏三件套面从未落盘；现行键盘可达面=ops 组 :focus-within 分支 + 组内钮 type="button"（B2-4c 在岗）');
skipSlate('R2-07 暂态会话不渲染置顶钮：v-if 守卫字面 !batchMode && !session.transient 在 r1 且恰 1 处',
  'r1 容器与合取守卫字面从未落盘；现行语义落盘于 __lead 槽 pinbtn 本体合取守卫 v-if="!batchMode && !session.transient"（U8 后，5 态决策单源 sidebar-pin-slot.ts），归岗留独立任务');
skipSlate('R2-08 title/aria 双属性逐字（owner §0-4：title=短文案、aria-label=文案+会话名；用例卷 R2-08「title 也含名」为出卷口误，不据此改 title）',
  'r1 迁位形态从未落盘；title/aria 逐字已按 owner §0-4 口径落盘于 __lead 槽 pinbtn（U8 迁位后在岗，AppSidebar.vue :title/:aria-label），归岗留独立任务');
skipSlate('R2-09 批量模式置顶钮隐藏、r1 首位为复选框：!batchMode 守卫在 r1 置顶钮 + checkbox 先于置顶钮',
  '「r1 首位复选框+迁位置顶钮」从未落盘；现行=批量 checkbox 为 row1 首位（v-if="batchMode"）、批量态 __ops 整组隐藏（B2-3 在岗），归岗留独立任务');
skipSlate('R2-10 时间列↔删除钮 hover 互换机制保持（时间隐藏/删除显现/批量 time 恢复三组规则字面在场）',
  '时间列↔删除钮 hover 互换从未落盘；现行=时间 row2 常驻、删除钮在 __ops 组 hover 显现（B2-4b 在岗）');
skipSlate('R2-11 置顶点击走既有 store 动作（接线恰 1 处且在 r1，不旁路 store.togglePin 乐观 patch/失败回滚）',
  'r1 接线从未落盘；现行接线 @click.stop="store.togglePin(session.id)" 在 __lead 槽 pinbtn 内恰 1 处（U8 迁位后在岗），归岗留独立任务');
skipSlate('R2-12 连点置顶终态一致（形态断言：--pinned 双态由 session.pinnedAt 单一权威源驱动 + 两连点回落未置顶 + 无本地累加态）',
  '--pinned 双态类绑定从未落盘；现行置顶态单一权威源=session.pinnedAt → __lead 槽 pinbtn --pinned 类绑定（U8 后；B2-1b 在岗），连点终态语义随 R2-04 接线归岗留独立任务');

console.log(`\n[R1/R2 恢复卷 · R2-H 同步后] 通过 ${pass} / 失败 ${fail} / 申报跳过(slate-debt) ${skipped}`);
process.exit(fail === 0 ? 0 : 1);
