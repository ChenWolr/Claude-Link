// tdd-ui-polish-u6-project-avatar-remove-verify.ts
// U6（2026-11-30 UI polish 八项）契约脚本：移除项目头左侧 2 字母首字母徽章（如 DE/CL/未）。
// 用例正本 = docs/plans/2026-11-30-ui-polish-8items/02-test-cases.md §U6（U6-TC1~TC7）
// 实现基准 = docs/plans/2026-11-30-ui-polish-8items/01-impl-details.md §U6
// 行为规范 = docs/plans/2026-11-30-ui-polish-8items/00-behavior-spec.md §U6
//
// 覆盖形态（出卷隔离约定）：
//   U6-TC1 = 组件源码结构断言（template/script/style 三段零 sidebar__group__ico / 零
//            groupInitial，含取字残留防线：slice(0,2) 直切与 \p{Script=Han} 单字判定）。
//   U6-TC2~TC7 = 保留项（名称/总数/箭头/完整路径 title）、折叠展开与活跃高亮、中英文
//            与无工作目录分组、超长名省略截断、折叠态聚合点与 ⏳ 角标按需显隐、聚合
//            指示响应式订阅——按本点指令落实为其对模板与 CSS 结构的源码契约断言；
//            真窗行为半由收口点 scripts/cdp-ui-polish-8items-e2e.mjs U6 段统一覆盖
//           （本点不执行任何 CDP E2E）。
//   登记归收口点（selftest-static-list.txt / tsconfig.tdd.json 由收口点统一登记）。
// 形态对齐 tdd-ui-polish-u1-workdir-verify.ts：check/readRel、`结果：N 通过 / M 失败`
// 末行、fail>0 则 process.exit(1)。
// 运行：node node_modules/tsx/dist/cli.mjs scripts/tdd-ui-polish-u6-project-avatar-remove-verify.ts

import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';

let pass = 0;
let fail = 0;
function check(name: string, fn: () => void): void {
  try { fn(); pass++; console.log(`  ✅ ${name}`); }
  catch (e) { fail++; console.log(`  ❌ ${name} — ${(e as Error).message.split('\n')[0]}`); }
}
function readRel(p: string): string {
  return fs.readFileSync(path.join(__dirname, p), 'utf8');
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

const sidebar = readRel('../src/renderer/components/layout/AppSidebar.vue');
const tplStart = sidebar.indexOf('<template>');
const tplEnd = sidebar.lastIndexOf('</template>');
const template = sidebar.slice(tplStart, tplEnd);
const style = sidebar.slice(sidebar.indexOf('<style'));
// 可折叠项目头按钮块（isProjectPod 分支，U6 全部保留项的宿主）。按钮元素无花括号块，
// 用起止标签直切（按钮内无嵌套 button，首个 </button> 即本元素收口）；起头定位用
// \s+ 兼容 CRLF 行尾（文件为 CRLF，字面 \n 匹配不上）。
const headBtnMatch = /<button\s+v-if="isProjectPod\(group\)"/.exec(template);
const headBtnAt = headBtnMatch ? headBtnMatch.index : -1;
const headBtnEnd = headBtnAt > -1 ? template.indexOf('</button>', headBtnAt) : -1;
const headBtnBlock = headBtnAt > -1 && headBtnEnd > -1
  ? template.slice(headBtnAt, headBtnEnd + '</button>'.length)
  : '';
assert.ok(headBtnBlock.length > 0, '未定位到可折叠项目头按钮块（模板形态漂移）');

// ── U6-TC1（正常 · 结构侧）：项目头零首字母方章节点与取字残留 ──
check('U6-TC1 组件源码零 sidebar__group__ico / 零 groupInitial（template+script+style 三段全覆盖）', () => {
  assert.ok(!sidebar.includes('sidebar__group__ico'), '仍残留 sidebar__group__ico（模板或 CSS 未删净）');
  assert.ok(!sidebar.includes('groupInitial'), '仍残留 groupInitial（函数或调用未删净）');
  // 取字残留防线：仅删返回值留空方框（宽高仍 >0）属漏删——取字逻辑任何形态都不得残留。
  assert.ok(!template.includes('group.label.slice(0, 2)'), '仍按首两字符直切取字（中文出双字、英文保持小写）');
  assert.ok(!sidebar.includes('Script=Han'), '仍残留单汉字取字判定（\\p{Script=Han} 为 groupInitial 独占）');
});

// ── U6-TC2（正常 · 结构侧）：项目头保留名称、总计数、折叠箭头与完整路径 title ──
check('U6-TC2 项目头保留 name+count+chev 三件套与 :title="group.dir ?? undefined" 完整路径', () => {
  assert.ok(template.includes(':title="group.dir ?? undefined"'), '项目头缺完整路径 title 属性');
  assert.ok(
    headBtnBlock.includes('<span class="sidebar__group__name">{{ group.label }}</span>'),
    '项目名包裹层缺失或形态漂移',
  );
  assert.ok(
    headBtnBlock.includes('<span class="sidebar__group__count">{{ group.sessions.length }}</span>'),
    '总数徽章缺失或未绑定 group.sessions.length',
  );
  assert.ok(headBtnBlock.includes('class="sidebar__group__chev"'), '折叠箭头 svg 缺失');
  const nameAt = headBtnBlock.indexOf('sidebar__group__name');
  const countAt = headBtnBlock.indexOf('sidebar__group__count');
  const chevAt = headBtnBlock.indexOf('sidebar__group__chev');
  assert.ok(nameAt > -1 && nameAt < countAt && countAt < chevAt, '项目头三件套顺序漂移（应 name→count→chev）');
});

// ── U6-TC3（正常 · 结构侧）：折叠/展开与活跃项目高亮保持可用 ──
check('U6-TC3 折叠展开接线 + 活跃分组高亮类与 CSS 柔底+左缘条保留', () => {
  assert.ok(headBtnBlock.includes('@click="onToggleProjectGroup(group.key)"'), '缺折叠切换接线');
  assert.ok(headBtnBlock.includes(':aria-expanded="!isGroupCollapsed(group.key)"'), '缺 aria-expanded 取非绑定');
  assert.ok(
    headBtnBlock.includes(`:class="{ 'sidebar__group--contains-active': groupSummary(group.key).hasActive }"`),
    '活跃分组高亮类绑定缺失',
  );
  const activeBlock = ruleBlock(style, '.sidebar__group--contains-active {');
  assert.ok(activeBlock.includes('color-mix(in srgb, var(--color-accent) 8%, transparent);'), '活跃柔底配方漂移');
  assert.ok(activeBlock.includes('box-shadow: inset 2px 0 0 var(--color-accent);'), '活跃左缘条缺失');
});

// ── U6-TC4（边界 · 结构侧）：英文/中文/无工作目录分组统一零方章 ──
check('U6-TC4 项目头/日期组头两条渲染分支统一零取字徽章（无单分支漏删）', () => {
  // 日期组 else 分支（无工作目录「未选择工作空间」与日期分组共用）同样不得有取字节点。
  const elseAt = template.indexOf('<div v-else class="sidebar__group"');
  assert.ok(elseAt > -1, '未定位到日期组 else 分支头');
  const elseBlock = template.slice(elseAt, template.indexOf('</div>', elseAt) + 6);
  assert.ok(!elseBlock.includes('sidebar__group__ico'), 'else 分支仍残留方章节点');
  assert.ok(elseBlock.includes('class="sidebar__group__label"'), 'else 分支缺纯文本 label');
  // 取字已不可达：项目名直接 {{ group.label }} 透传（英文 desktop / 中文 前端项目 / null dir 同路）。
  assert.ok(
    headBtnBlock.includes('<span class="sidebar__group__name">{{ group.label }}</span>'),
    '项目名未直接透传 group.label（取字中间层残留）',
  );
});

// ── U6-TC5（边界 · 结构侧）：超长项目名单行省略截断，总数与箭头不被挤压 ──
check('U6-TC5 name 弹性截断五件套 + collapsible padding 5px 8px（对齐效果图）', () => {
  const nameBlock = ruleBlock(style, '.sidebar__group__name {');
  assert.ok(nameBlock.includes('flex: 1;'), 'name 缺 flex: 1（右侧 count/chev 被长名挤压）');
  assert.ok(nameBlock.includes('min-width: 0;'), 'name 缺 min-width: 0（ellipsis 失效长名撑爆容器）');
  assert.ok(nameBlock.includes('overflow: hidden;'), 'name 缺 overflow: hidden');
  assert.ok(nameBlock.includes('text-overflow: ellipsis;'), 'name 缺省略号');
  assert.ok(nameBlock.includes('white-space: nowrap;'), 'name 缺单行约束');
  const collapsibleBlock = ruleBlock(style, '.sidebar__group--collapsible {');
  assert.ok(collapsibleBlock.includes('padding: 5px 8px;'), 'collapsible padding ≠ 5px 8px（未对齐效果图左右匀称留白）');
});

// ── U6-TC6（异常 · 结构侧）：折叠态聚合运行点与 ⏳ 角标按需显隐分支保留 ──
check('U6-TC6 聚合 dot/⏳ 角标 v-if 条件分支与 CSS 保留（展开态/空闲零渲染）', () => {
  assert.ok(
    headBtnBlock.includes('v-if="groupSummary(group.key).urgentStatus"'),
    '聚合运行点缺 urgentStatus 条件分支（空闲态误常驻）',
  );
  assert.ok(headBtnBlock.includes('class="sidebar__group__dot"'), '聚合状态点节点缺失');
  assert.ok(
    headBtnBlock.includes('sidebar__group__dot--${groupSummary(group.key).urgentStatus}'),
    '状态点修饰符类动态绑定缺失',
  );
  assert.ok(
    headBtnBlock.includes('v-if="groupSummary(group.key).pendingCount > 0"'),
    '⏳ 角标缺 pendingCount 条件分支（空闲态误常驻）',
  );
  assert.ok(headBtnBlock.includes('class="sidebar__group__pending"'), '⏳ 角标节点缺失');
  assert.ok(headBtnBlock.includes('>⏳</span>'), '⏳ 角标字符缺失');
  assert.ok(ruleBlock(style, '.sidebar__group__dot {').includes('border-radius: 50%;'), '状态点 CSS 漂移');
  assert.ok(style.includes('.sidebar__group__dot--running'), 'running 状态点配色缺失');
  assert.ok(style.includes('.sidebar__group__dot--retrying'), 'retrying 状态点配色缺失');
  assert.ok(style.includes('.sidebar__group__dot--network_interrupted'), 'network_interrupted 状态点配色缺失');
  assert.ok(ruleBlock(style, '.sidebar__group__pending {').includes('color-warn'), '⏳ 角标柔底未走 warn 语义变量');
});

// ── U6-TC7（并发竞态 · 结构侧）：聚合指示响应式订阅会话/弹窗状态迁移 ──
check('U6-TC7 groupSummaries 为 computed 响应式派生（会话/弹窗状态变更实时重算无卡死）', () => {
  const computedAt = sidebar.indexOf('const groupSummaries = computed(() => {');
  assert.ok(computedAt > -1, 'groupSummaries 非 computed（状态迁移不触发聚合重算）');
  const computedBlock = sliceBalanced(sidebar, computedAt);
  assert.ok(computedBlock.includes('viewGroups.value'), '聚合未订阅视图分组（分组重建不重算）');
  assert.ok(computedBlock.includes('displayStatus(id)'), '聚合未订阅会话运行状态（running 迁移不刷新）');
  assert.ok(
    computedBlock.includes('interactionStore.pendingRemoteCountBySession[id]'),
    '聚合未订阅待确认弹窗计数（⏳ 出现/消除不刷新）',
  );
  assert.ok(computedBlock.includes('store.activeSession?.id ?? null'), '聚合未订阅活跃会话（hasActive 不刷新）');
  // 模板经 groupSummary(group.key) 直读 computed map（三次绑定同源，无独立快照残影）。
  assert.ok(
    (headBtnBlock.match(/groupSummary\(group\.key\)/g) || []).length >= 4,
    '项目头聚合绑定数量漂移（hasActive/urgentStatus/pendingCount 应同源直读）',
  );
  assert.ok(sidebar.includes("from '../../utils/sidebar-group-collapse'"), '聚合纯函数未走 sidebar-group-collapse 单源');
});

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
