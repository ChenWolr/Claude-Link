// tdd-ui-polish-u5-project-pagination-verify.ts
// 点 U5（2026-11-30 ui-polish-8items）「项目视图同项目默认最多展示 5 条，点击『更多』按 5 条递增加载」契约脚本。
// 对应 docs/plans/2026-11-30-ui-polish-8items/02-test-cases.md §U5（U5-TC1 ~ U5-TC14）：
//   [L1] 纯函数直测 src/renderer/utils/sidebar-project-pagination.ts：
//     TC1 非置顶 12 条默认显 5 + 剩余 7 / TC2 步进 +5 至展满按钮消失 / TC3 跨项目独立 + 不可变展开 /
//     TC4 __pinned__ 免截断（含残留损坏 limit 仍全量）/ TC5 非项目视图日期组免截断 /
//     TC6 总数 0/1/4/5 全量无按钮 / TC7 总数 6（5+1）临界 / TC8 总数 10（步长整倍）一次展满无零剩余 /
//     TC9 纯空白不展开 + 非空搜索全量 + 清空恢复原上限（5 回 5、10 回 10）/
//     TC10 批量全选安全不变量（仅前 5 可见行，6–12 永不入集、删除后完好保留）/
//     TC11 折叠组不入集 + 展开更多后新增行可全选 / TC12 缩容不出现负剩余 /
//     TC13 动态插入实时重算无重复 / TC14 连击 5 次封顶不越界不重复 /
//     E 极值防御（损坏 limit 0/-3/NaN/Infinity 回退 5；totalCount NaN/负数钳 0）
//   [L2] AppSidebar.vue 结构钉：
//     S1 projectVisibleLimits 纯内存 ref（分页模块零 localStorage，不污染持久层）/
//     S2 groupSlice→sliceProjectGroupSessions 五参 / S3 onShowMoreProjectSessions→expandProjectGroupLimit /
//     S4 visibleIds 收口 collectVisibleSessionIds（折叠谓词 isGroupCollapsed 仍在岗——P2-1a 同步锚）/
//     S5 v-for 改切片消费（旧全量 v-for 消失）/ S6 「更多」按钮完整标记与容器内位置 /
//     S7 组头计数与 groupSummaries 保持全量消费 / S8 CSS .sidebar__pod-more 全语义 token + hover +
//     focus-visible + reduced-motion 关 transition（零 #hex/rgb 硬编码；不新增 animation:none，
//     保 tdd-b-layout-sidebar-verify B2-13 块内恰两处 animation:none 计数）/
//     S9 分页态赋值点恰 1 处（搜索/清空路径不得重置展开进度——TC9③ 回归钉）
//   [L3] CDP 真窗段（点击「更多」、批量全选不误删隐藏行）由收口点 cdp-ui-polish-8items-e2e.mjs U5 段
//        统一覆盖，本脚本以结构钉代理（出卷口径同 tdd-sidebar-collapse-lightweight-verify L3 留痕）。
// 运行：node node_modules/tsx/dist/cli.mjs scripts/tdd-ui-polish-u5-project-pagination-verify.ts
// （登记：由 P5 收口点统一登记 scripts/selftest-static-list.txt 与 tsconfig.tdd.json，本点不碰注册表。）
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (rel: string): string => readFileSync(join(__dirname, rel), 'utf8');
const sidebar = read('../src/renderer/components/layout/AppSidebar.vue');
const paginationPath = '../src/renderer/utils/sidebar-project-pagination';

const tplStart = sidebar.indexOf('<template>');
const tplEnd = sidebar.lastIndexOf('</template>');
const template = sidebar.slice(tplStart, tplEnd);
const style = sidebar.slice(sidebar.indexOf('<style'));
const scriptSection = sidebar.slice(sidebar.indexOf('<script setup'), tplStart);

let pass = 0;
let fail = 0;
function check(name: string, fn: () => void): void {
  try { fn(); pass += 1; console.log(`  ✅ ${name}`); }
  catch (e) { fail += 1; console.log(`  ❌ ${name} — ${(e as Error).message.split('\n')[0]}`); }
}
async function checkAsync(name: string, fn: () => Promise<void>): Promise<void> {
  try { await fn(); pass += 1; console.log(`  ✅ ${name}`); }
  catch (e) { fail += 1; console.log(`  ❌ ${name} — ${(e as Error).message.split('\n')[0]}`); }
}

// 语句切片：从 anchor 起到第一条语句结束（分号），适用于无块体箭头/声明行。
function sliceStatement(haystack: string, anchor: string): string {
  const idx = haystack.indexOf(anchor);
  assert.ok(idx > -1, `缺锚点语句：${anchor}`);
  const end = haystack.indexOf(';', idx);
  return end > -1 ? haystack.slice(idx, end + 1) : haystack.slice(idx);
}

// 块切片：从 anchor 后第 nth 个 { 起括号配对取整块（nth 默认 1；带返回类型注解的声明
// 首个 {} 是类型体，传 nth=2 取函数体）。
function sliceBlock(haystack: string, anchor: string, nth = 1): string {
  const idx = haystack.indexOf(anchor);
  assert.ok(idx > -1, `缺锚点：${anchor}`);
  let open = -1;
  for (let n = 0; n < nth; n += 1) {
    open = haystack.indexOf('{', open === -1 ? idx : open + 1);
    assert.ok(open > -1, `锚点 ${anchor} 后无第 ${n + 1} 个块体`);
  }
  let depth = 0;
  for (let i = open; i < haystack.length; i += 1) {
    if (haystack[i] === '{') depth += 1;
    else if (haystack[i] === '}') {
      depth -= 1;
      if (depth === 0) return haystack.slice(idx, i + 1);
    }
  }
  return haystack.slice(idx);
}

type PaginationModule = typeof import('../src/renderer/utils/sidebar-project-pagination');
let mod: PaginationModule | null = null;

function mkSessions(prefix: string, count: number): { id: string }[] {
  return Array.from({ length: count }, (_, i) => ({ id: `${prefix}-s${i + 1}` }));
}

void (async () => {
  // ── 模块装载（动态 import：模块缺失时逐用例红灯而非整体崩，RED 证据逐条可见）──
  await checkAsync('U5-0 纯函数模块存在且导出面齐全（PROJECT_PAGE_SIZE=5 + 四函数）', async () => {
    mod = (await import(paginationPath)) as PaginationModule;
    assert.equal(mod.PROJECT_PAGE_SIZE, 5, 'PROJECT_PAGE_SIZE 常量须为 5');
    for (const fn of ['resolveProjectVisibleLimit', 'sliceProjectGroupSessions', 'expandProjectGroupLimit', 'collectVisibleSessionIds']) {
      assert.equal(typeof mod[fn as keyof PaginationModule], 'function', `缺导出 ${fn}`);
    }
  });

  console.log('\n=== L1 · U5-TC1 非置顶项目默认 5 条 + 剩余 7（正常） ===');
  check('TC1 12 条默认显前 5 条、remaining=7（更多（还有 7 个）数据源）', () => {
    assert.ok(mod, '纯函数模块未加载');
    const s12 = mkSessions('p1', 12);
    const r = mod!.sliceProjectGroupSessions(s12, 'p1', true, {}, '');
    assert.equal(r.visible.length, 5, '默认可见条数须为 5');
    assert.deepEqual(r.visible.map((s) => s.id), ['p1-s1', 'p1-s2', 'p1-s3', 'p1-s4', 'p1-s5'], '须为前 5 条');
    assert.equal(r.remaining, 7, '剩余数须为 7（按钮文案 更多（还有 7 个））');
    assert.equal(mod!.resolveProjectVisibleLimit('p1', true, {}, '', 12), 5, '默认上限须回退 5');
  });

  console.log('\n=== L1 · U5-TC2 步进 +5 至展满按钮消失（正常） ===');
  check('TC2 连点更多：5→10（还有 2）→12（按钮消失 remaining=0）', () => {
    assert.ok(mod, '纯函数模块未加载');
    const s12 = mkSessions('p1', 12);
    const limits1 = mod!.expandProjectGroupLimit({}, 'p1', 12);
    assert.deepEqual(limits1, { p1: 10 }, '第一次点击后上限 10');
    const r1 = mod!.sliceProjectGroupSessions(s12, 'p1', true, limits1, '');
    assert.equal(r1.visible.length, 10);
    assert.equal(r1.remaining, 2, '按钮文案 更多（还有 2 个）');
    const limits2 = mod!.expandProjectGroupLimit(limits1, 'p1', 12);
    assert.deepEqual(limits2, { p1: 12 }, '第二次点击封顶 12');
    const r2 = mod!.sliceProjectGroupSessions(s12, 'p1', true, limits2, '');
    assert.equal(r2.visible.length, 12);
    assert.equal(r2.remaining, 0, '展满后 remaining=0（v-if 门控下按钮从 DOM 消失）');
  });

  console.log('\n=== L1 · U5-TC3 跨项目分页独立 + 不可变展开（正常） ===');
  check('TC3 仅点 P1 更多：P1 显 10；P2 无记录仍显 5 还有 3；展开不可变互不干扰', () => {
    assert.ok(mod, '纯函数模块未加载');
    const s12 = mkSessions('p1', 12);
    const s8 = mkSessions('p2', 8);
    const base: Record<string, number> = {};
    const l1 = mod!.expandProjectGroupLimit(base, 'p1', 12);
    assert.deepEqual(base, {}, 'expandProjectGroupLimit 须不可变（原对象零改写）');
    assert.deepEqual(l1, { p1: 10 }, '点击 P1 更多后上限 10（按 key 分桶）');
    // TC3 主场景：只点过 P1——P2 无 limit 记录，仍默认 5 条 + 更多（还有 3 个）
    const p1Slice = mod!.sliceProjectGroupSessions(s12, 'p1', true, l1, '');
    assert.equal(p1Slice.visible.length, 10, 'P1 展示 10 条');
    const p2Slice = mod!.sliceProjectGroupSessions(s8, 'p2', true, l1, '');
    assert.equal(p2Slice.visible.length, 5, 'P2 不受 P1 展开，仍仅 5 条');
    assert.equal(p2Slice.remaining, 3, 'P2 底部保持 更多（还有 3 个）');
    // 再点 P2 更多：P2 独立递增封顶 min(5+5, 8)=8，且不回写影响 P1
    const l2 = mod!.expandProjectGroupLimit(l1, 'p2', 8);
    assert.deepEqual(l1, { p1: 10 }, '先展开的 P1 不受后续展开影响');
    assert.deepEqual(l2, { p1: 10, p2: 8 }, 'P2 独立递增并以总数 8 封顶');
    const p1After = mod!.sliceProjectGroupSessions(s12, 'p1', true, l2, '');
    assert.equal(p1After.visible.length, 10, 'P1 维持 10 条');
    const p2After = mod!.sliceProjectGroupSessions(s8, 'p2', true, l2, '');
    assert.equal(p2After.visible.length, 8, 'P2 点更多后展满 8 条');
    assert.equal(p2After.remaining, 0, 'P2 展满后无更多按钮');
  });

  console.log('\n=== L1 · U5-TC4 置顶分组免截断（正常） ===');
  check('TC4 __pinned__ 7 条全量展示；残留损坏 limit 也不截断', () => {
    assert.ok(mod, '纯函数模块未加载');
    const pinned7 = mkSessions('pin', 7);
    const r1 = mod!.sliceProjectGroupSessions(pinned7, '__pinned__', true, {}, '');
    assert.equal(r1.visible.length, 7, '置顶组须全量');
    assert.equal(r1.remaining, 0, '置顶组无更多按钮');
    const r2 = mod!.sliceProjectGroupSessions(pinned7, '__pinned__', true, { __pinned__: 3 }, '');
    assert.equal(r2.visible.length, 7, '残留 limit=3 也不得截断置顶组');
    assert.equal(mod!.resolveProjectVisibleLimit('__pinned__', true, { __pinned__: 3 }, '', 7), 7);
  });

  console.log('\n=== L1 · U5-TC5 全部视图日期分组免截断（正常） ===');
  check('TC5 groupByProject=false 时「今天」8 条全量（limit 表污染也无效）', () => {
    assert.ok(mod, '纯函数模块未加载');
    const today8 = mkSessions('d', 8);
    const r = mod!.sliceProjectGroupSessions(today8, 'today', false, { today: 3 }, '');
    assert.equal(r.visible.length, 8, '非项目视图不截断');
    assert.equal(r.remaining, 0, '日期组无更多按钮');
    assert.equal(mod!.resolveProjectVisibleLimit('today', false, { today: 3 }, '', 8), 8);
  });

  console.log('\n=== L1 · U5-TC6 总数 ≤5 全量无按钮（边界） ===');
  check('TC6 0/1/4/5 条各自全量展示、remaining===0（> 误写 >= 时必红）', () => {
    assert.ok(mod, '纯函数模块未加载');
    for (const n of [0, 1, 4, 5]) {
      const r = mod!.sliceProjectGroupSessions(mkSessions('px', n), 'px', true, {}, '');
      assert.equal(r.visible.length, n, `总数 ${n} 须全量展示`);
      assert.equal(r.remaining, 0, `总数 ${n} 不得出现更多按钮（remaining 须为 0）`);
    }
  });

  console.log('\n=== L1 · U5-TC7 总数 6（5+1）临界（边界） ===');
  check('TC7 6 条初始显 5 剩 1；点一次展满 6 条 remaining=0', () => {
    assert.ok(mod, '纯函数模块未加载');
    const s6 = mkSessions('p6', 6);
    const r0 = mod!.sliceProjectGroupSessions(s6, 'p6', true, {}, '');
    assert.equal(r0.visible.length, 5);
    assert.equal(r0.remaining, 1, 'hiddenCount 须为 1（off-by-one 钉）');
    const limits = mod!.expandProjectGroupLimit({}, 'p6', 6);
    assert.deepEqual(limits, { p6: 6 }, '封顶为总数 6（非 10）');
    const r1 = mod!.sliceProjectGroupSessions(s6, 'p6', true, limits, '');
    assert.equal(r1.visible.length, 6);
    assert.equal(r1.remaining, 0);
  });

  console.log('\n=== L1 · U5-TC8 总数 10（步长整倍）一次展满（边界） ===');
  check('TC8 10 条初始 5 剩 5；点一次展满 10、无 还有 0 个（remaining=0 门控）', () => {
    assert.ok(mod, '纯函数模块未加载');
    const s10 = mkSessions('p10', 10);
    const r0 = mod!.sliceProjectGroupSessions(s10, 'p10', true, {}, '');
    assert.equal(r0.visible.length, 5);
    assert.equal(r0.remaining, 5);
    const limits = mod!.expandProjectGroupLimit({}, 'p10', 10);
    assert.deepEqual(limits, { p10: 10 }, '步长整倍时 min(10,10)=10 无截尾');
    const r1 = mod!.sliceProjectGroupSessions(s10, 'p10', true, limits, '');
    assert.equal(r1.visible.length, 10);
    assert.equal(r1.remaining, 0, '不得出现 remaining>0 的 还有 0 个 态');
  });

  console.log('\n=== L1 · U5-TC9 搜索态全量与清空恢复（边界） ===');
  check('TC9① 纯空白 "   " 视为非搜索态：仍截断 5 条', () => {
    assert.ok(mod, '纯函数模块未加载');
    const s12 = mkSessions('p1', 12);
    assert.equal(mod!.resolveProjectVisibleLimit('p1', true, {}, '   ', 12), 5, 'trim 未生效（空白词误判为搜索态）');
    const r = mod!.sliceProjectGroupSessions(s12, 'p1', true, {}, '   ');
    assert.equal(r.visible.length, 5);
    assert.equal(r.remaining, 7);
  });
  check('TC9② 非空搜索 alpha：全量展示 12 条无更多按钮', () => {
    assert.ok(mod, '纯函数模块未加载');
    const s12 = mkSessions('p1', 12);
    assert.equal(mod!.resolveProjectVisibleLimit('p1', true, { p1: 5 }, 'alpha', 12), 12, '搜索态须临时全量');
    const r = mod!.sliceProjectGroupSessions(s12, 'p1', true, { p1: 5 }, 'alpha');
    assert.equal(r.visible.length, 12);
    assert.equal(r.remaining, 0);
  });
  check('TC9③ 清空搜索恢复原上限：未展开回 5、曾点到 10 回 10（不重置展开进度）', () => {
    assert.ok(mod, '纯函数模块未加载');
    const s12 = mkSessions('p1', 12);
    assert.equal(mod!.resolveProjectVisibleLimit('p1', true, {}, '', 12), 5, '从未展开：清空后回 5');
    assert.equal(mod!.resolveProjectVisibleLimit('p1', true, { p1: 10 }, '', 12), 10, '曾点到 10：清空后须回 10（不得误重置为 5）');
    const r = mod!.sliceProjectGroupSessions(s12, 'p1', true, { p1: 10 }, '');
    assert.equal(r.visible.length, 10);
    assert.equal(r.remaining, 2);
  });

  console.log('\n=== L1 · U5-TC10 批量全选安全不变量（异常/数据安全红线） ===');
  check('TC10 collectVisibleSessionIds 仅含前 5 可见行；6–12 永不入集且删除后完好保留', () => {
    assert.ok(mod, '纯函数模块未加载');
    const s12 = mkSessions('p1', 12);
    const groups = [{ key: 'p1', label: 'P1', dir: '/p1', sessions: s12 }];
    const visible = mod!.collectVisibleSessionIds(groups, () => false, true, {}, '');
    assert.equal(visible.length, 5, '全选集合大小须精确为 5（可见行数）');
    assert.deepEqual(visible, ['p1-s1', 'p1-s2', 'p1-s3', 'p1-s4', 'p1-s5'], '仅前 5 条可见会话 ID');
    const hidden = ['p1-s6', 'p1-s7', 'p1-s8', 'p1-s9', 'p1-s10', 'p1-s11', 'p1-s12'];
    for (const h of hidden) assert.ok(!visible.includes(h), `被更多隐藏的 ${h} 不得进入全选集合`);
    // 模拟删除执行后：第 6–12 条完好保留（静默误删红线）
    const afterDelete = s12.filter((s) => !visible.includes(s.id)).map((s) => s.id);
    assert.deepEqual(afterDelete, hidden, '执行删除后第 6–12 条须完好保留');
  });

  console.log('\n=== L1 · U5-TC11 折叠组不入集 + 展开后新增行可全选（异常） ===');
  check('TC11 折叠 P2 不入集；P1 展至 10 后第 6 条可见且全选恰 10 条', () => {
    assert.ok(mod, '纯函数模块未加载');
    const groups = [
      { key: 'p1', label: 'P1', dir: '/p1', sessions: mkSessions('p1', 12) },
      { key: 'p2', label: 'P2', dir: '/p2', sessions: mkSessions('p2', 6) },
    ];
    const isCollapsed = (key: string): boolean => key === 'p2';
    const first = mod!.collectVisibleSessionIds(groups, isCollapsed, true, {}, '');
    assert.deepEqual(first, ['p1-s1', 'p1-s2', 'p1-s3', 'p1-s4', 'p1-s5'], '首次全选仅 P1 前 5 条');
    assert.ok(!first.some((id) => id.startsWith('p2-')), '折叠组 P2 不得参与全选');
    const limits = mod!.expandProjectGroupLimit({}, 'p1', 12);
    const after = mod!.collectVisibleSessionIds(groups, isCollapsed, true, limits, '');
    assert.equal(after.length, 10, '展开更多后 P1 可见 10 条');
    assert.deepEqual(after, [
      'p1-s1', 'p1-s2', 'p1-s3', 'p1-s4', 'p1-s5', 'p1-s6', 'p1-s7', 'p1-s8', 'p1-s9', 'p1-s10',
    ], '新增可见行（含第 6 条）纳入可选集合');
    assert.ok(!after.some((id) => id.startsWith('p2-')), '展开 P1 仍不得带入折叠组 P2');
    // toggleSelectAll 同源灌选语义：全选 = new Set(visibleIds)
    assert.equal(new Set(after).size, 10);
  });

  console.log('\n=== L1 · U5-TC12 缩容不出现负剩余（异常） ===');
  check('TC12 limit=10 后删到剩 4：visible=4、remaining=0 无负数不抛错', () => {
    assert.ok(mod, '纯函数模块未加载');
    const s4 = mkSessions('p1', 4);
    const r = mod!.sliceProjectGroupSessions(s4, 'p1', true, { p1: 10 }, '');
    assert.equal(r.visible.length, 4, '可见数须跟随缩容后的总数');
    assert.equal(r.remaining, 0, '剩余数须封底为 0（不得出现 -6）');
    assert.equal(mod!.resolveProjectVisibleLimit('p1', true, { p1: 10 }, '', 4), 4, '上限以 safeTotal 封顶');
  });

  console.log('\n=== L1 · U5-TC13 动态插入实时重算（并发竞态） ===');
  check('TC13 顶部插入第 13 条：可见恰 10 条含新行、无重复、计数 13、剩余 3', () => {
    assert.ok(mod, '纯函数模块未加载');
    const s13 = [{ id: 'p1-s0-new' }, ...mkSessions('p1', 12)];
    const r = mod!.sliceProjectGroupSessions(s13, 'p1', true, { p1: 10 }, '');
    assert.equal(r.visible.length, 10, '仍渲染前 10 条');
    assert.equal(r.visible[0]!.id, 'p1-s0-new', '新插入会话须出现在可见首行（不得用过期缓存）');
    const ids = r.visible.map((s) => s.id);
    assert.equal(new Set(ids).size, 10, '可见行无重复 key');
    assert.equal(s13.length, 13, '组头总计数（模板消费 sessions.length）为 13');
    assert.equal(r.remaining, 3, '按钮剩余数实时更新为 3');
  });

  console.log('\n=== L1 · U5-TC14 极速连击封顶（并发竞态） ===');
  check('TC14 12 条连点 5 次：封顶 12、无越界无重复、幂等不回退', () => {
    assert.ok(mod, '纯函数模块未加载');
    const s12 = mkSessions('p1', 12);
    let limits: Record<string, number> = {};
    for (let i = 0; i < 5; i += 1) limits = mod!.expandProjectGroupLimit(limits, 'p1', 12);
    assert.deepEqual(limits, { p1: 12 }, '5 次连击后封顶 12（min(base+5, total)）');
    const r = mod!.sliceProjectGroupSessions(s12, 'p1', true, limits, '');
    assert.equal(r.visible.length, 12, '展示全部 12 条不越界');
    assert.equal(new Set(r.visible.map((s) => s.id)).size, 12, '不重复切片拼接');
    assert.equal(r.remaining, 0, 'hasMore=false');
    assert.deepEqual(mod!.expandProjectGroupLimit({ p1: 12 }, 'p1', 12), { p1: 12 }, '展满后再点幂等（不越界不回退）');
  });

  console.log('\n=== L1 · E 极值防御（计划 §3 边界值分析） ===');
  check('E1 损坏 limit（0/-3/NaN/Infinity）回退 5', () => {
    assert.ok(mod, '纯函数模块未加载');
    for (const bad of [0, -3, NaN, Infinity]) {
      assert.equal(mod!.resolveProjectVisibleLimit('px', true, { px: bad }, '', 12), 5, `损坏 limit ${bad} 须回退 5`);
    }
  });
  check('E2 totalCount 异常（NaN/负数/小数）安全钳制不抛错', () => {
    assert.ok(mod, '纯函数模块未加载');
    assert.equal(mod!.resolveProjectVisibleLimit('px', true, {}, '', NaN), 0, 'NaN 总数钳 0');
    assert.equal(mod!.resolveProjectVisibleLimit('px', true, {}, '', -5), 0, '负总数钳 0');
    assert.equal(mod!.resolveProjectVisibleLimit('px', true, {}, '', 7.9), 5, '小数总数 floor 后正常取 min');
    assert.deepEqual(mod!.expandProjectGroupLimit({}, 'px', NaN), { px: 0 }, 'expand 对 NaN 总数封顶 0 不抛错');
    const r = mod!.sliceProjectGroupSessions([], 'px', true, {}, '');
    assert.deepEqual([r.visible.length, r.remaining], [0, 0], '空数组切片安全');
  });

  console.log('\n=== L2 · AppSidebar.vue 结构钉 ===');

  check('S1 projectVisibleLimits 纯内存 ref；分页模块零持久化（不污染 localStorage）', () => {
    assert.ok(sidebar.includes('const projectVisibleLimits = ref<Record<string, number>>({})'), '缺 projectVisibleLimits 声明');
    const paginationSrc = read('../src/renderer/utils/sidebar-project-pagination.ts');
    assert.ok(!paginationSrc.includes('localStorage'), '分页模块不得读写 localStorage');
    assert.ok(!paginationSrc.includes('sessionStorage'), '分页模块不得读写 sessionStorage');
  });

  check('S2 groupSlice 定义并以五参调用 sliceProjectGroupSessions', () => {
    const body = sliceBlock(sidebar, 'function groupSlice(', 2);
    assert.ok(body.includes('sliceProjectGroupSessions('), 'groupSlice 未走纯函数切片');
    assert.ok(body.includes('group.sessions'), 'groupSlice 未传 group.sessions');
    assert.ok(body.includes('group.key'), 'groupSlice 未传 group.key');
    assert.ok(body.includes('groupByProject.value'), 'groupSlice 未传 groupByProject');
    assert.ok(body.includes('projectVisibleLimits.value'), 'groupSlice 未传分页上限表');
    assert.ok(body.includes('store.searchQuery'), 'groupSlice 未传搜索词');
  });

  check('S3 onShowMoreProjectSessions 以 expandProjectGroupLimit 递增（+5 步长唯一写入口）', () => {
    const body = sliceBlock(sidebar, 'function onShowMoreProjectSessions(');
    assert.ok(body.includes('expandProjectGroupLimit(projectVisibleLimits.value, groupKey, totalCount)'), '未走不可变递增纯函数');
  });

  check('S4 visibleIds 收口 collectVisibleSessionIds（折叠谓词在岗——P2-1a 同步锚）', () => {
    const stmt = sliceStatement(sidebar, 'const visibleIds = computed(');
    assert.ok(
      stmt.includes('collectVisibleSessionIds(renderGroups.value, isGroupCollapsed, groupByProject.value, projectVisibleLimits.value, store.searchQuery)'),
      'visibleIds 未按新签名调用 collectVisibleSessionIds',
    );
    assert.ok(!stmt.includes('g.sessions.map'), 'visibleIds 仍直接遍历全量组会话（分页门控失效）');
  });

  check('S5 模板 v-for 改切片消费；旧全量 v-for 消失', () => {
    assert.ok(template.includes('v-for="session in groupSlice(group).visible"'), '模板 v-for 未改 groupSlice(group).visible');
    assert.ok(!template.includes('v-for="session in group.sessions"'), '旧全量 v-for 仍在（分页未生效）');
  });

  check('S6 「更多」按钮完整标记（v-if 门控/type/data 锚/click/文案）且位于行容器之后', () => {
    const btnIdx = template.indexOf('class="sidebar__pod-more"');
    assert.ok(btnIdx > -1, '缺「更多」按钮');
    const vforIdx = template.indexOf('v-for="session in groupSlice(group).visible"');
    const containerIdx = template.indexOf('<div v-if="!isGroupCollapsed(group.key)"');
    assert.ok(containerIdx > -1 && vforIdx > containerIdx && btnIdx > vforIdx, '按钮须位于行容器内 v-for 之后');
    assert.match(
      template,
      /<button\s+v-if="groupSlice\(group\)\.remaining > 0"\s+type="button"\s+class="sidebar__pod-more"\s+:data-more-group-key="group\.key"\s+@click="onShowMoreProjectSessions\(group\.key, group\.sessions\.length\)"\s*>\s+更多（还有 \{\{ groupSlice\(group\)\.remaining \}\} 个）\s+<\/button>/,
      '「更多」按钮标记与计划模板不符',
    );
  });

  check('S7 组头计数保持全量 {{ group.sessions.length }}；groupSummaries 全量消费不变', () => {
    const countHits = template.match(/\{\{ group\.sessions\.length \}\}/g) || [];
    assert.ok(countHits.length >= 2, `组头总计数锚不足（现 ${countHits.length} 处）——不得改用切片长度`);
    assert.ok(scriptSection.includes('for (const g of viewGroups.value)'), 'groupSummaries 未保持全量消费');
  });

  check('S8 CSS .sidebar__pod-more 全语义 token + hover/focus-visible + reduced-motion 降级', () => {
    const cssIdx = style.indexOf('.sidebar__pod-more {');
    assert.ok(cssIdx > -1, '缺 .sidebar__pod-more 样式块');
    const base = style.slice(cssIdx, style.indexOf('}', cssIdx));
    for (const tok of ['width: 100%', 'margin-top: 3px', 'padding: 5px 8px', 'border: 0', 'border-radius: 7px', 'background: transparent', 'color: var(--color-text-muted)', 'font-weight: 500', 'display: flex', 'cursor: pointer', 'transition:']) {
      assert.ok(base.includes(tok), `基础块缺 ${tok}`);
    }
    const hoverIdx = style.indexOf('.sidebar__pod-more:hover {');
    assert.ok(hoverIdx > -1, '缺 :hover 态');
    const hover = style.slice(hoverIdx, style.indexOf('}', hoverIdx));
    assert.ok(hover.includes('var(--color-panel-soft)') && hover.includes('var(--color-accent-strong)'), 'hover 须语义 token 着色');
    const focusIdx = style.indexOf('.sidebar__pod-more:focus-visible {');
    assert.ok(focusIdx > -1, '缺 :focus-visible 态');
    const focus = style.slice(focusIdx, style.indexOf('}', focusIdx));
    assert.ok(focus.includes('outline: 2px solid color-mix(in srgb, var(--color-accent)'), 'focus-visible 语义描边缺失');
    // 新增 CSS 零硬编码色（全局红线）：三个块拼接检查
    const newCss = base + hover + focus;
    const hexes = newCss.match(/#[0-9a-fA-F]{3,8}\b/g) || [];
    assert.deepEqual(hexes, [], `pod-more 样式发现硬编码 #hex：${hexes.join(', ')}`);
    assert.ok(!/rgba?\(/.test(newCss), 'pod-more 样式发现硬编码 rgb()/rgba()');
    // reduced-motion：块内 .sidebar__pod-more { transition: none; }
    const mediaIdx = style.indexOf('@media (prefers-reduced-motion: reduce)');
    assert.ok(mediaIdx > -1, '缺 reduced-motion 媒体查询');
    const open = style.indexOf('{', mediaIdx);
    let depth = 0;
    let end = -1;
    for (let i = open; i > -1 && i < style.length; i += 1) {
      const ch = style[i];
      if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) { end = i + 1; break; }
      }
    }
    const mediaBlk = style.slice(mediaIdx, end > -1 ? end : undefined);
    assert.ok(/\n\s*\.sidebar__pod-more \{\s*transition: none;\s*\}/.test(mediaBlk), 'reduced-motion 块缺 .sidebar__pod-more transition:none');
    assert.equal((mediaBlk.match(/animation: none/g) || []).length, 2, '块内 animation:none 须恰 2 处（保 B2-13 计数不撞）');
    assert.ok(!/\.sidebar__pod-more[^}]*animation/.test(mediaBlk), 'pod-more 不得新增 animation 覆盖');
  });

  check('S9 分页态赋值点恰 1 处：搜索/清空路径不得重置展开进度（TC9③ 回归钉）', () => {
    const assigns = scriptSection.match(/projectVisibleLimits\.value = /g) || [];
    assert.equal(assigns.length, 1, `projectVisibleLimits 赋值点须恰 1 处（onShowMore），现 ${assigns.length} 处——搜索或清空路径不得改写分页态`);
    assert.ok(!scriptSection.includes('projectVisibleLimits.value = {}'), '存在重置分页态为空表（TC9③：清空搜索误重置展开进度回归）');
  });

  console.log(`\n===== tdd-ui-polish-u5-project-pagination-verify: ${pass} pass / ${fail} fail =====`);
  if (fail > 0) process.exit(1);
})();
