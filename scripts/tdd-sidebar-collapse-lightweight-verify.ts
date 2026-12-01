// tdd-sidebar-collapse-lightweight-verify.ts
// P1（2026-11-27 方案 C 批次）「左侧栏回归 v0.4.16 单行轻盈 + 按项目分组折叠」契约脚本。
// 对应 docs/plans/2026-11-27-ui-skill-translation-composer/02-测试用例清单.md §1（P1-N1–P1-C2，16 条）：
//   [L1] 纯函数直测 src/renderer/utils/sidebar-group-collapse.ts：
//        持久化读写 / 损坏 JSON 与异常存储兜底（P1-E1）/ 按项目折叠判定 / __pinned__ 与日期组隔离（P1-B3）/
//        搜索临时展开且零污染（P1-N7）/ 空白搜索词（P1-B4）/ 清空搜索还原 / 陈旧键容错（P1-E2）/
//        聚合优先级 retrying > network_interrupted > running > null（P1-N5）/ hasActive（P1-N6）/
//        toggle 不可变与连点终态（P1-C2）
//   [L2] AppSidebar.vue 源码结构钉：静默单行（无 row1/row2/proj、min-height 30px、transparent 无投影，
//        P1-N1）/ 活跃柔蓝加粗与悬停柔底（P1-N2）/ idle 不渲染状态点（P1-N3）/ 方案 C 圆角微容器 /
//        折叠头按钮 aria-expanded + data-group-key / 折叠列表不渲染不可见行 / rail（P1-B1）/
//        1s 长按中断（P1-B2 → U9 2026-11-30 起侧栏中断钮移除，K-4/K-7 同步负断言）/
//        批量删除只删已勾选（P1-B5）/ 搜索防抖链路零折叠写点（P1-C1）/ 页签切换不重置
//        折叠集合（P1-C2）/ 样式段零 #hex 零裸 rgb()
//   [L3] 真实窗口冒烟（折叠重启持久化 / 48px rail / 长按时序 / 批量删除范围）由隔离 --user-data-dir
//        CDP 验收独立执行，本脚本以结构钉代理（出卷口径同 tdd-sidebar-card-pin-verify T3-J3 留痕）。
//   [L4] R1 round-2 修复钉（round-001 review-input-sidebar.md）：P2-1 全选可见行收敛（P2-1a/b，
//        K 组后）/ S1 搜索态折叠头守卫（C1-2）/ S3 行键盘可达性（S3-1）。
//   [L5] R1 round-1 修复轮钉（06-round1-fix-plan-loop round-001）：P2-6 批量折叠收缩 selectedIds
//        （watch 回调抽取执行真实行为）/ P2-7 搜索置空掐灭挂起防抖（真计时器行为直测）/
//        P3-2 → R2-P2-2（round-002）中断钮写槽收口 → U9（2026-11-30 ui-polish-8items）中断钮
//        整链移除，R2-P2-2a/b 同步负断言（零中断钮零守卫函数防回潮）/
//        C-3 升级为 groupInitial 取字行为直测（英文大写/中文单字）；U6（2026-11-30
//        ui-polish-8items）删除首字母方章后改负断言：零 sidebar__group__ico / 零 groupInitial；
//        P2-1a 字面随 U5 重写同步：visibleIds 收口 collectVisibleSessionIds（折叠谓词仍作实参传入，
//        门控在 sidebar-project-pagination.ts isCollapsed(g.key) 生效，语义等价）。
// 运行：node node_modules/tsx/dist/cli.mjs scripts/tdd-sidebar-collapse-lightweight-verify.ts
// （登记：由 P5 点统一收口 scripts/selftest-static-list.txt 与 tsconfig.tdd.json，本点不碰注册表。）
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  SIDEBAR_COLLAPSED_PROJECTS_KEY,
  readCollapsedProjectKeys,
  writeCollapsedProjectKeys,
  isProjectGroupCollapsed,
  toggleCollapsedProjectKey,
  summarizeGroupStatus,
} from '../src/renderer/utils/sidebar-group-collapse';
import { groupSessionsByProject } from '../src/renderer/utils/group-sessions';
import type { Session } from '../src/shared/types/session';

const read = (rel: string): string => readFileSync(join(__dirname, rel), 'utf8');
const sidebar = read('../src/renderer/components/layout/AppSidebar.vue');
const holdComposable = read('../src/renderer/composables/use-hold-action.ts');

const tplStart = sidebar.indexOf('<template>');
const tplEnd = sidebar.lastIndexOf('</template>');
const template = sidebar.slice(tplStart, tplEnd);
const style = sidebar.slice(sidebar.indexOf('<style'));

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
function countOccurrences(haystack: string, needle: string): number {
  let n = 0;
  let i = haystack.indexOf(needle);
  while (i > -1) { n += 1; i = haystack.indexOf(needle, i + needle.length); }
  return n;
}
/** 括号配对切片（tdd-sidebar-card-pin-verify sliceBalanced 同口径）。 */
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
/** .session-card 基座块定位（含 background 声明的那个，tdd-sidebar-card-outline-verify 同口径）。 */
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
function ruleBlock(src: string, selector: string): string {
  const idx = src.indexOf(selector);
  assert.ok(idx > -1, `样式源中未找到选择器字面 ${selector}`);
  return sliceBalanced(src, idx);
}

// ── 最小 Session 构造（tdd-sidebar-card-pin-verify 同款） ──
function session(id: string, workingDir: string | null, pinnedAt: number | null = null): Session {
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
    createdAt: '2026-08-24T00:00:00.000Z',
    updatedAt: '2026-08-24T00:00:00.000Z',
    lastContextTokens: null,
    lastContextUpdatedAt: null,
  } as unknown as Session;
}

// ── 存储桩（可注入异常与初始值，读写调用计数可观测） ──
interface StorageStub {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  dump(): Record<string, string>;
  setCalls(): number;
}
function makeStorage(opts: { initial?: Record<string, string>; throwOnGet?: Error; throwOnSet?: Error } = {}): StorageStub {
  const map = new Map<string, string>(Object.entries(opts.initial ?? {}));
  let sets = 0;
  return {
    getItem(key) {
      if (opts.throwOnGet) throw opts.throwOnGet;
      return map.has(key) ? (map.get(key) as string) : null;
    },
    setItem(key, value) {
      if (opts.throwOnSet) throw opts.throwOnSet;
      sets += 1;
      map.set(key, value);
    },
    dump() { return Object.fromEntries(map); },
    setCalls() { return sets; },
  };
}

console.log('\n=== P1-N4 · 折叠持久化读写与键常量（L1） ===');

check('N4-1 键常量字面 cl.sidebarCollapsedProjects（localStorage 独立键，与 rail 折叠键不冲突）', () => {
  assert.equal(SIDEBAR_COLLAPSED_PROJECTS_KEY, 'cl.sidebarCollapsedProjects');
});
check('N4-2 write → read 全量往返一致（持久化唯一事实源）', () => {
  const st = makeStorage();
  writeCollapsedProjectKeys(st, ['D:/a/p1', 'D:/b/p2']);
  assert.deepEqual([...readCollapsedProjectKeys(st)], ['D:/a/p1', 'D:/b/p2']);
});
check('N4-3 折叠 → 重启（新读）仍折叠：read 反序列化还原同一集合', () => {
  const st = makeStorage();
  let keys = readCollapsedProjectKeys(st);
  keys = toggleCollapsedProjectKey(keys, 'D:/a/p1');
  writeCollapsedProjectKeys(st, keys);
  const reopened = readCollapsedProjectKeys(st);
  assert.ok(isProjectGroupCollapsed('D:/a/p1', true, reopened, ''), '重启后折叠态丢失');
});
check('N4-4 解析后仅保留非空 string 键（数字/空串/嵌套垃圾全过滤）', () => {
  const st = makeStorage({ initial: { [SIDEBAR_COLLAPSED_PROJECTS_KEY]: JSON.stringify(['ok', '', 123, null, ['x'], { a: 1 }]) } });
  assert.deepEqual([...readCollapsedProjectKeys(st)], ['ok']);
});
check('N4-5 null/undefined 存储回退空 Set（无 localStorage 环境不抛）', () => {
  assert.equal(readCollapsedProjectKeys(null).size, 0);
  assert.equal(readCollapsedProjectKeys(undefined).size, 0);
  writeCollapsedProjectKeys(undefined, ['a']);
  writeCollapsedProjectKeys(null, ['a']);
});

console.log('\n=== P1-E1 · 异常存储与损坏 JSON 兜底（L1） ===');

check('E1-1 getItem 抛 SecurityError → 空 Set 静默降级（不抛未捕获异常）', () => {
  const st = makeStorage({ throwOnGet: Object.assign(new Error('denied'), { name: 'SecurityError' }) });
  assert.equal(readCollapsedProjectKeys(st).size, 0);
});
check('E1-2 setItem 抛 QuotaExceededError → 静默（不抛）且内存态不受影响', () => {
  const st = makeStorage({ throwOnSet: Object.assign(new Error('quota'), { name: 'QuotaExceededError' }) });
  assert.doesNotThrow(() => writeCollapsedProjectKeys(st, ['D:/a/p1']));
  const keys = toggleCollapsedProjectKey(new Set<string>(), 'D:/a/p1');
  assert.ok(keys.has('D:/a/p1'), '内存折叠态应可正常切换');
});
check('E1-3 损坏 JSON（"{bad" / "123" / "null" / 非数组对象）→ 全部回退空 Set', () => {
  for (const bad of ['{bad', '123', 'null', '"str"', '{"a":1}']) {
    const st = makeStorage({ initial: { [SIDEBAR_COLLAPSED_PROJECTS_KEY]: bad } });
    assert.equal(readCollapsedProjectKeys(st).size, 0, `损坏输入 ${bad} 未回退空 Set`);
  }
});

console.log('\n=== P1-B3 · __pinned__ 与日期组隔离（L1） ===');

check('B3-1 __pinned__ 恒不折叠（集合含 __pinned__ 也返回 false）', () => {
  const keys = new Set(['__pinned__']);
  assert.equal(isProjectGroupCollapsed('__pinned__', true, keys, ''), false);
});
check('B3-2 按日期分组（groupByProject=false）恒不折叠（项目折叠集合不外溢日期桶）', () => {
  const keys = new Set(['today', 'D:/a/p1']);
  assert.equal(isProjectGroupCollapsed('today', false, keys, ''), false);
  assert.equal(isProjectGroupCollapsed('D:/a/p1', false, keys, ''), false);
});
check('B3-3 真实项目路径正常折叠，与 __pinned__ 键互不干扰（命名空间隔离）', () => {
  const keys = new Set(['D:/a/p1', '__pinned__']);
  assert.equal(isProjectGroupCollapsed('D:/a/p1', true, keys, ''), true);
  assert.equal(isProjectGroupCollapsed('D:/a/p2', true, keys, ''), false);
});

console.log('\n=== P1-N7 + P1-B4 + P1-C1 · 搜索临时展开零污染（L1） ===');

check('N7-1 搜索期间（非空 searchQuery）命中折叠组临时展开（恒 false）', () => {
  const keys = new Set(['D:/a/p1']);
  assert.equal(isProjectGroupCollapsed('D:/a/p1', true, keys, '关键字'), false);
});
check('N7-2 搜索期间绝不改写折叠集合与 localStorage（集合不变 + setItem 零调用）', () => {
  const st = makeStorage({ initial: { [SIDEBAR_COLLAPSED_PROJECTS_KEY]: JSON.stringify(['D:/a/p1']) } });
  const before = readCollapsedProjectKeys(st);
  isProjectGroupCollapsed('D:/a/p1', true, before, '关键字');
  assert.equal(st.setCalls(), 0, 'isProjectGroupCollapsed 是纯读计算层，不得写 localStorage');
  assert.deepEqual([...before], ['D:/a/p1'], '传入集合被就地改写');
});
check('N7-3 清空搜索词后原折叠集合自然恢复（has 语义精确还原）', () => {
  const keys = new Set(['D:/a/p1']);
  assert.equal(isProjectGroupCollapsed('D:/a/p1', true, keys, ''), true);
});
check('B4-1 纯空白搜索词 "   "（trim 后为空）不触发临时展开：折叠组仍折叠', () => {
  const keys = new Set(['D:/a/p1']);
  assert.equal(isProjectGroupCollapsed('D:/a/p1', true, keys, '   '), true);
});
check('B4-2 无命中关键字时不渲染任何分组头（空 displayedSessions → 零组，未命中项目不展开）', () => {
  assert.deepEqual(groupSessionsByProject([]), []);
});
check('C1-1 过期防抖回调不可能回写折叠态：搜索链路（searchQuery ↔ store.searchSessions）与折叠集合分离', () => {
  const fnIdx = sidebar.indexOf('function onSearchInput(');
  assert.ok(fnIdx > -1, '缺 onSearchInput');
  const body = sliceBalanced(sidebar, fnIdx);
  assert.ok(body.includes('store.searchSessions'), '搜索防抖回调缺 store.searchSessions');
  assert.ok(!body.includes('collapsed'), '搜索防抖回调触碰折叠集合（临时态污染持久化）');
  assert.ok(!body.includes('localStorage'), '搜索防抖回调触碰 localStorage');
});
check('C1-2 搜索态点击折叠头不改写持久化折叠集合：onToggleProjectGroup 首行 searchQuery.trim() 守卫（R1-S1）', () => {
  const fnIdx = sidebar.indexOf('function onToggleProjectGroup(');
  assert.ok(fnIdx > -1, '缺 onToggleProjectGroup');
  const body = sliceBalanced(sidebar, fnIdx);
  assert.match(body, /if\s*\(store\.searchQuery\.trim\(\)\.length > 0\)\s*return;/, '折叠头点击缺搜索态守卫（搜索期间可静默改写持久化折叠集合）');
  assert.ok(body.indexOf('searchQuery.trim()') < body.indexOf('toggleCollapsedProjectKey'), '守卫须先于折叠集合改写（首行拦截）');
});

console.log('\n=== P1-E2 · 陈旧键容错（L1） ===');

check('E2-1 持久化集合含已删除项目路径键：现存分组折叠判定不受影响、无空引用异常', () => {
  const keys = new Set(['D:/deleted/ghost', 'D:/gone/tombstone', 'D:/a/p1']);
  assert.doesNotThrow(() => isProjectGroupCollapsed('D:/a/p1', true, keys, ''));
  assert.equal(isProjectGroupCollapsed('D:/a/p1', true, keys, ''), true);
  assert.equal(isProjectGroupCollapsed('D:/a/p2', true, keys, ''), false);
});
check('E2-2 陈旧键不产生任何分组头渲染输入（分组源自 sessions 而非折叠集合）', () => {
  const keys = new Set(['D:/deleted/ghost']);
  const groups = groupSessionsByProject([session('a', 'D:/a/p1')]);
  assert.equal(groups.length, 1, '陈旧键不得凭空产生分组');
  assert.equal(isProjectGroupCollapsed(groups[0]!.key, true, keys, ''), false);
});

console.log('\n=== P1-N5 + P1-N6 · 折叠头聚合状态（L1） ===');

check('N5-1 优先级 retrying > network_interrupted > running（组内多态取最高告警）', () => {
  const sessions = [session('r1', null), session('r2', null), session('r3', null)];
  const s = summarizeGroupStatus(
    sessions,
    (id) => (id === 'r1' ? 'running' : id === 'r2' ? 'network_interrupted' : 'retrying'),
    () => 0,
    null,
  );
  assert.equal(s.urgentStatus, 'retrying', 'retrying 应压过 network_interrupted/running');
});
check('N5-2 network_interrupted > running', () => {
  const s = summarizeGroupStatus(
    [session('r1', null), session('r2', null)],
    (id) => (id === 'r1' ? 'running' : 'network_interrupted'),
    () => 0,
    null,
  );
  assert.equal(s.urgentStatus, 'network_interrupted');
});
check('N5-3 组内仅 running → running；全 idle → null（idle 不产生告警点）', () => {
  const running = summarizeGroupStatus([session('a', null)], () => 'running', () => 0, null);
  assert.equal(running.urgentStatus, 'running');
  const idle = summarizeGroupStatus([session('a', null), session('b', null)], () => 'idle', () => 0, null);
  assert.equal(idle.urgentStatus, null);
});
check('N5-4 pendingCount 为组内累加（含多会话求和；非数/NaN 防御为 0）', () => {
  const s = summarizeGroupStatus(
    [session('a', null), session('b', null), session('c', null)],
    () => 'idle',
    (id) => (id === 'a' ? 2 : id === 'b' ? 1 : Number.NaN),
    null,
  );
  assert.equal(s.pendingCount, 3);
});
check('N6-1 活跃会话在组内 → hasActive=true；切出（activeSessionId 指向他组）→ false', () => {
  const sessions = [session('s1', null), session('s2', null)];
  assert.equal(summarizeGroupStatus(sessions, () => 'idle', () => 0, 's1').hasActive, true);
  assert.equal(summarizeGroupStatus(sessions, () => 'idle', () => 0, 's2').hasActive, true);
  assert.equal(summarizeGroupStatus(sessions, () => 'idle', () => 0, 'other').hasActive, false);
  assert.equal(summarizeGroupStatus(sessions, () => 'idle', () => 0, null).hasActive, false);
});
check('N6-2 空组不抛（activeSessionId 非空但组空 → hasActive=false）', () => {
  assert.equal(summarizeGroupStatus([], () => 'idle', () => 0, 's1').hasActive, false);
});

console.log('\n=== P1-C2 + toggle 不可变（L1） ===');

check('C2-1 toggle 返回新 Set（不可变切换，原集合不被就地修改）', () => {
  const current = new Set(['D:/a/p1']);
  const next = toggleCollapsedProjectKey(current, 'D:/b/p2');
  assert.ok(next.has('D:/b/p2') && !current.has('D:/b/p2'), '新集合应含新键');
  assert.equal(current.size, 1, '原集合被就地修改（不可变契约破坏）');
  assert.notEqual(next, current, '应返回新 Set 实例');
});
check('C2-2 连点 5 次（奇数次）终态=折叠，与第 5 次点击结果严格一致', () => {
  let keys: ReadonlySet<string> = new Set<string>();
  for (let i = 0; i < 5; i += 1) keys = toggleCollapsedProjectKey(keys, 'D:/a/p1');
  assert.equal(keys.size, 1, `连点 5 次后集合大小应为 1，实际 ${keys.size}`);
  assert.equal(isProjectGroupCollapsed('D:/a/p1', true, keys, ''), true);
});
check('C2-3 页签切换（按项目↔按日期）不重置折叠集合：切换接线为纯布尔赋值', () => {
  for (const line of sidebar.split('\n')) {
    if (!line.includes('groupByProject = true') && !line.includes('groupByProject = false')) continue;
    assert.ok(!line.includes('collapsed'), `页签接线触碰折叠集合：${line.trim()}`);
    assert.ok(!line.includes('localStorage'), `页签接线触碰持久化：${line.trim()}`);
  }
});

console.log('\n=== P1-N1/N2/N3 · 单行轻盈与状态点（L2 结构钉） ===');

check('N1-1 静默单行基座：min-height 30px（28–32 区间）+ 零实体边框/底色/投影', () => {
  const base = baseCardBlock(sidebar);
  const m = /min-height:\s*(\d+(?:\.\d+)?)px/.exec(base);
  assert.ok(m, '基座缺 min-height 声明（单行高度失锚）');
  const h = Number(m[1]);
  assert.ok(h >= 28 && h <= 32, `单行 min-height ${h}px 超出 28–32 区间`);
  assert.ok(base.includes('border: 1px solid transparent;'), '静默态应无实体描边（transparent）');
  assert.ok(base.includes('background: transparent;'), '静默态应无实体底色（transparent）');
  assert.ok(base.includes('box-shadow: none;'), '静默态应无卡片投影');
});
check('N1-2 双行卡结构移除：无 row1/row2/proj 模板节点（项目信息走分组头；时间列已由 U7 恢复行内节点，不在退场清单）', () => {
  for (const gone of ['session-card__row1', 'session-card__row2', 'session-card__proj']) {
    assert.ok(!sidebar.includes(gone), `P1 后仍残留 ${gone}`);
  }
});
check('N2-1 悬停柔底（panel-soft 语义变量）且悬停不改边框（零垂直抖动）', () => {
  const hover = ruleBlock(sidebar, '.session-card:hover {');
  assert.ok(hover.includes('background: var(--color-panel-soft);'), '悬停底未落 panel-soft 语义变量');
  assert.ok(!/border/.test(hover), '悬停规则改边框（列表跳动风险）');
});
check('N2-2 活跃项：accent 11% × panel-soft 混色底 + accent-strong 加粗标题（font-weight ≥ 600）', () => {
  const active = ruleBlock(sidebar, '.session-card.active {');
  assert.ok(
    active.includes('background: color-mix(in srgb, var(--color-accent) 11%, var(--color-panel-soft));'),
    '活跃底色未按方案 C accent 11% 混色',
  );
  const bold = /\.session-card\.active \.session-card__name\s*\{([^}]*)\}/.exec(sidebar);
  assert.ok(bold, '缺活跃标题加粗规则');
  const fw = /font-weight:\s*(\d+)/.exec(bold[1]!);
  assert.ok(fw && Number(fw[1]) >= 600, '活跃标题字重 < 600');
  assert.ok(sidebar.includes('color: var(--color-accent-strong);'), '活跃态缺 accent-strong 语义色');
});
check('N3-1 idle 不渲染状态点：状态 span 带 v-if="displayStatus(session.id) !== \'idle\'" 门控', () => {
  const m = /<span\s+v-if="displayStatus\(session\.id\) !== 'idle'"\s+class="session-card__status"/.exec(sidebar);
  assert.ok(m, '状态点缺 idle 不渲染门控（v-if 在 class 之前）');
});
check('N3-2 其余四态各自渲染：四态修饰类 + --session-status-color 着色链保留', () => {
  for (const cls of ["'session-card--running'", "'session-card--retrying'", "'session-card--completed'", "'session-card--network-interrupted'"]) {
    assert.ok(sidebar.includes(cls), `缺状态修饰类 ${cls}`);
  }
  assert.ok(sidebar.includes('--session-status-color: var(--color-warn)'));
  assert.ok(sidebar.includes('--session-status-color: var(--color-danger)'));
  assert.ok(sidebar.includes('--session-status-color: var(--color-success)'));
});

console.log('\n=== P1 · 方案 C 圆角微容器与折叠头（L2 结构钉） ===');

check('C-1 项目分组微容器：border-radius 12px + var(--color-panel) 底 + border 80% 混色浅边 + 8px 间距', () => {
  const pod = ruleBlock(sidebar, '.sidebar__pod {');
  assert.ok(pod.includes('border-radius: 12px;'), '微容器圆角 ≠ 12px');
  assert.ok(pod.includes('background: var(--color-panel);'), '微容器底未落 var(--color-panel)');
  assert.ok(
    pod.includes('border: 1px solid color-mix(in srgb, var(--color-border) 80%, transparent);'),
    '微容器浅边未按 80% 混色配方',
  );
  assert.ok(/margin-top:\s*8px/.test(pod), '容器间距 ≠ 8px');
});
check('C-2 折叠头按钮：type=button + collapsible 类 + aria-expanded 取非绑定 + data-group-key + 点击接线', () => {
  const m = /<button\s+v-if="isProjectPod\(group\)"\s+type="button"\s+class="sidebar__group sidebar__group--collapsible"/.exec(sidebar);
  assert.ok(m, '缺可折叠项目头按钮（类/type 形态不符）');
  assert.ok(sidebar.includes(':aria-expanded="!isGroupCollapsed(group.key)"'), '缺 aria-expanded 取非绑定');
  assert.ok(sidebar.includes(':data-group-key="group.key"'), '缺 data-group-key');
  assert.ok(sidebar.includes('@click="onToggleProjectGroup(group.key)"'), '缺折叠切换接线');
});
check('C-3 首字母方章彻底移除（U6：零 sidebar__group__ico / 零 groupInitial）+ 项目短名 title 完整路径', () => {
  // U6（2026-11-30 ui-polish-8items）删除首字母方章与取字函数：项目头仅保留名称/计数/箭头。
  assert.ok(!sidebar.includes('sidebar__group__ico'), '仍残留 sidebar__group__ico（模板或 CSS 未删净）');
  assert.ok(!sidebar.includes('groupInitial'), '仍残留 groupInitial（函数或调用未删净）');
  assert.ok(template.includes(':title="group.dir ?? undefined"'), '项目头缺完整路径 title');
  assert.ok(!template.includes('group.label.slice(0, 2)'), '仍按首两字符直切取字（中文出双字、英文保持小写）');
});
check('C-4 折叠列表不渲染不可见行：items 容器 v-if="!isGroupCollapsed(group.key)"（键盘 Tab 天然跳过）', () => {
  assert.equal(countOccurrences(template, 'v-if="!isGroupCollapsed(group.key)"'), 1, '折叠门控应恰 1 处');
});
check('S3-1 会话行键盘可达性：行容器 role="button" + tabindex="0" + Enter/Space 接线（R1-S3）', () => {
  assert.match(sidebar, /role="button"\s+tabindex="0"/, '会话行容器缺 role=button + tabindex=0');
  assert.ok(sidebar.includes('@keydown.enter='), '会话行缺 Enter 键接线');
  assert.ok(sidebar.includes('@keydown.space='), '会话行缺 Space 键接线');
  const fnIdx = sidebar.indexOf('function onRowKeydown(');
  assert.ok(fnIdx > -1, '缺行级键盘处理器 onRowKeydown');
  const body = sliceBalanced(sidebar, fnIdx);
  assert.ok(body.includes('toggleSelected') && body.includes('openSession'), '键盘激活未复用点击双动作（批量勾选/打开会话）');
  assert.ok(body.includes('preventDefault'), '键盘激活缺 preventDefault（Space 默认滚动泄漏）');
  assert.ok(body.includes("tagName === 'BUTTON'") && body.includes("tagName === 'INPUT'"), '键盘处理器缺行内原生控件豁免（防一次按键双动作）');
});
check('C-5 聚合指示齐备：色态小圆点三态类 + ⏳ 角标 + contains-active 轻高亮', () => {
  assert.ok(sidebar.includes("'sidebar__group__dot--retrying'") || sidebar.includes('`sidebar__group__dot--${'), '缺色态圆点类绑定');
  assert.ok(sidebar.includes('.sidebar__group__dot--running'), '缺 running 圆点样式');
  assert.ok(sidebar.includes('.sidebar__group__dot--retrying'), '缺 retrying 圆点样式');
  assert.ok(sidebar.includes('.sidebar__group__dot--network_interrupted'), '缺 network_interrupted 圆点样式');
  assert.ok(sidebar.includes('sidebar__group--contains-active'), '缺活跃归属轻高亮类');
  assert.ok(template.includes('class="sidebar__group__pending"'), '缺 ⏳ 角标节点');
  assert.ok(template.includes('{{ group.sessions.length }}'), '折叠头缺会话计数');
});
check('C-6 平滑旋转箭头 + prefers-reduced-motion 降级', () => {
  const chev = ruleBlock(sidebar, '.sidebar__group__chev {');
  assert.ok(chev.includes('transition: transform'), '箭头缺平滑旋转 transition');
  assert.ok(sidebar.includes("[aria-expanded='false'] .sidebar__group__chev"), '折叠态箭头未旋转');
  const mediaIdx = sidebar.indexOf('@media (prefers-reduced-motion: reduce)');
  assert.ok(mediaIdx > -1, '缺 prefers-reduced-motion 块');
  const chevIdx = sidebar.indexOf('.sidebar__group__chev');
  assert.ok(mediaIdx > chevIdx, 'reduced-motion 块应在箭头规则之后（同特异性后声明胜出）');
});
check('C-7 按日期分组与 __pinned__ 保持普通不可点击 div（v-else 分支 + 非按钮）', () => {
  assert.ok(template.includes('isProjectPod(group)'), '缺项目 pod 判定分支');
  assert.ok(sidebar.includes("group.key !== '__pinned__'"), '__pinned__ 未被排除出可折叠分支');
  const plainIdx = template.indexOf('class="sidebar__group"');
  assert.ok(plainIdx > -1, '普通分组头 div 丢失');
});

console.log('\n=== P1 · HEAD 能力保留清单（L2 结构钉） ===');

check('K-1 48px 整栏收起 rail 保留（sidebar--collapsed / sidebar__rail / 48px 双钉；R2 重钉：P4 ui-v2 起根折叠类为派生态 effectiveCollapsed 数组形态，与 tdd-sidebar-collapse-verify T4-A3 同语义）', () => {
  // R2-F7 重钉：旧字面 "'sidebar--collapsed': store.sidebarCollapsed" 曾被 AppSidebar 注释
  // 喂绿（守卫失能）；现钉真绑定派生形态，且源码注释已同步去敏（两字面均不得回落进注释）。
  assert.ok(sidebar.includes("'sidebar--collapsed': effectiveCollapsed"), '根折叠类绑定丢失（P4 ui-v2 起为派生态 effectiveCollapsed，勿直绑 store 原值）');
  assert.ok(template.includes('class="sidebar__rail"'), '折叠窄轨丢失');
  const cssIdx = sidebar.indexOf('.sidebar--collapsed {', sidebar.indexOf('<style'));
  assert.ok(cssIdx > -1, '缺 .sidebar--collapsed 样式块');
  const block = sliceBalanced(sidebar, cssIdx);
  assert.ok(block.includes('width: 48px') && block.includes('min-width: 48px'), 'rail 48px 钉丢失');
});
check('K-2 搜索框 250ms 防抖与 watch 同步清空保留（HEAD 字面）', () => {
  assert.ok(sidebar.includes('}, 250);'), '搜索防抖 250ms 字面漂移');
  assert.match(sidebar, /watch\(\s*\(\) => store\.searchQuery,\s*\(q\) => \{\s*searchQuery\.value = q;\s*\},?\s*\);/);
});
check('K-3 批量勾选删除保留（batchMode / selectedIds / 全选 / 批量删除只删已勾选）', () => {
  assert.ok(template.includes('class="session-card__check"'), '复选框丢失');
  assert.ok(sidebar.includes('toggleSelectAll'), '全选丢失');
  const fnIdx = sidebar.indexOf('async function confirmBatchDelete(');
  assert.ok(fnIdx > -1, '缺 confirmBatchDelete');
  const body = sliceBalanced(sidebar, fnIdx);
  assert.ok(body.includes('store.deleteSessions([...selectedIds.value])'), '批量删除范围 ≠ 已勾选集合');
});
check('K-4 1s 长按中断（U9 2026-11-30 同步：composable 本体 1000ms 常量保留——会话内 AbortHoldButton 消费；侧栏接线零残留负断言）', () => {
  assert.ok(holdComposable.includes('options.durationMs ?? 1000'), '长按阈值 ≠ 1000ms');
  for (const id of ['holdTargetId', 'interruptHolding', 'canInterrupt', 'interruptHold']) {
    assert.equal(countOccurrences(sidebar, id), 0, `侧栏仍残留 ${id}（U9 后应绝迹）`);
  }
});
check('K-5 居中细滚动条容器保留（margin-right -5px + padding 0 7px 8px 2px）', () => {
  const idx = sidebar.indexOf('.sidebar__sessions {');
  const block = sliceBalanced(sidebar, idx);
  assert.ok(block.includes('margin-right: -5px;'), '滚动条容器 margin-right 钉丢失');
  assert.ok(block.includes('padding: 0 7px 8px 2px;'), '滚动条容器 padding 钉丢失');
});
check('K-6 onUnmounted 清理 debounceTimer 与全局 keydown 保留（最后卸载钩子形态）', () => {
  const blocks: string[] = [];
  let from = 0;
  for (;;) {
    const idx = sidebar.indexOf('onUnmounted(', from);
    if (idx === -1) break;
    blocks.push(sliceBalanced(sidebar, idx));
    from = idx + 1;
  }
  assert.ok(blocks.length > 0, '无 onUnmounted');
  const last = blocks[blocks.length - 1]!;
  assert.ok(last.includes("removeEventListener('keydown'"), 'keydown 反注册丢失');
  assert.match(last, /if\s*\(debounceTimer\)\s*\{\s*clearTimeout\(debounceTimer\);/);
});
check('K-7 ops 组保留删除钮（U9 2026-11-30 同步：中断钮移除，ops 仅删除单钮；置顶钮在左侧 lead 单槽）', () => {
  assert.ok(countOccurrences(sidebar, 'class="session-card__pinbtn"') === 1, '置顶钮应恰 1 处');
  assert.ok(countOccurrences(sidebar, '@click.stop="store.togglePin(session.id)"') === 1, '置顶钮 @click.stop 丢失');
  const opsIdx = sidebar.indexOf('class="session-card__ops"');
  assert.ok(opsIdx > -1, '缺 ops 容器');
  const opsSlice = sidebar.slice(opsIdx, sidebar.indexOf('</div>', opsIdx));
  assert.equal((opsSlice.match(/<button/g) ?? []).length, 1, 'ops 内应仅删除单钮（U9 后零中断钮零置顶钮）');
  assert.ok(opsSlice.includes('class="session-card__delete"'), 'ops 唯一按钮非删除钮');
  for (const gone of ['session-card__interrupt', 'canInterrupt']) {
    assert.ok(!sidebar.includes(gone), `侧栏仍残留 ${gone}（U9 后应绝迹）`);
  }
});

console.log('\n=== R1 round-2 · P2-1 批量全选可见行收敛（L2 结构钉） ===');

check('P2-1a toggleSelectAll 按 visibleIds 灌/清（折叠组内不可见会话不再被全选）', () => {
  assert.ok(sidebar.includes('const visibleIds = computed('), '缺 visibleIds 可见集合计算');
  assert.ok(sidebar.includes('collectVisibleSessionIds(renderGroups.value, isGroupCollapsed,'), 'visibleIds 未收口 collectVisibleSessionIds（折叠门控随谓词迁移）');
  const fnIdx = sidebar.indexOf('function toggleSelectAll(');
  assert.ok(fnIdx > -1, '缺 toggleSelectAll');
  const body = sliceBalanced(sidebar, fnIdx);
  assert.ok(body.includes('visibleIds'), 'toggleSelectAll 未按 visibleIds 灌/清');
  assert.ok(!body.includes('store.displayedSessions'), 'toggleSelectAll 仍按全量 displayedSessions 灌选（折叠组不可见会话可被全选删除）');
});
check('P2-1b allSelected 按 visibleIds 全含判定（与灌选范围同源）', () => {
  const idx = sidebar.indexOf('const allSelected = computed(');
  assert.ok(idx > -1, '缺 allSelected 计算');
  const body = sliceBalanced(sidebar, idx);
  assert.ok(body.includes('visibleIds.value.length > 0'), 'allSelected 缺可见集合非空判定');
  assert.ok(body.includes('visibleIds.value.every'), 'allSelected 缺可见集合全含判定');
  assert.ok(!body.includes('store.displayedSessions'), 'allSelected 仍按全量 displayedSessions 判定');
});

console.log('\n=== P1 · 语义 token 与混合形态（L2 全局钉） ===');

check('T-1 style 段零硬编码 #hex', () => {
  const hexes = style.match(/#[0-9a-fA-F]{3,8}\b/g) || [];
  assert.deepEqual(hexes, [], `style 段发现硬编码色值：${hexes.join(', ')}`);
});
check('T-2 style 段零裸 rgb()/rgba()（全部走 var()/color-mix()/transparent）', () => {
  const rgbUses = style.match(/\brgba?\(/g) || [];
  assert.deepEqual(rgbUses, [], `style 段发现裸 rgb()/rgba()：${rgbUses.length} 处`);
});
check('T-3 持久化折叠只经纯函数层写 localStorage（组件不裸写折叠键）', () => {
  const fnIdx = sidebar.indexOf('function onToggleProjectGroup(');
  assert.ok(fnIdx > -1, '缺 onToggleProjectGroup');
  const body = sliceBalanced(sidebar, fnIdx);
  assert.ok(body.includes('toggleCollapsedProjectKey'), '折叠切换未走纯函数（不可变切换丢失）');
  assert.ok(body.includes('writeCollapsedProjectKeys'), '折叠切换未持久化');
  assert.ok(!body.includes('localStorage.'), '组件内裸写 localStorage（应经纯函数层）');
});

console.log('\n=== R1 round-1 修复轮钉 · P2-6 批量折叠收缩 selectedIds（L2 真实行为直测） ===');

check('P2-6a watch(visibleIds) 注册于脚本层（模板段之前）', () => {
  const scriptSection = sidebar.slice(0, tplStart);
  assert.ok(scriptSection.includes('watch(visibleIds,'), '缺 watch(visibleIds, ...) 注册——批量折叠后隐藏勾选不收缩');
});

check('P2-6b 真实执行收缩回调：批量开+勾选含隐藏项 → 收缩为可见交集；批量关不动；全可见零改写', () => {
  const scriptSection = sidebar.slice(0, tplStart);
  const idx = scriptSection.indexOf('watch(visibleIds,');
  const body = sliceBalanced(scriptSection, idx);
  const arrowStart = body.indexOf('(ids) =>');
  assert.ok(arrowStart > -1, 'watch 回调非 (ids) => 箭头形态（抽取契约失锚）');
  const arrow = body.slice(arrowStart);
  const make = new Function('batchMode', 'selectedIds', `"use strict"; return (${arrow});`);
  // 批量开 + 已选含折叠隐藏项 → 收缩为可见交集（先勾选后折叠不再残留隐藏勾选进删除集合）
  const selMixed = { value: new Set(['vis-1', 'vis-2', 'fold-hidden']) };
  make({ value: true }, selMixed)(['vis-1', 'vis-2']);
  assert.deepEqual([...selMixed.value], ['vis-1', 'vis-2'], '批量模式折叠后隐藏勾选未剔除（confirmBatchDelete 将误删不可见会话，P2-6 复现）');
  // 批量关 → 不越权改写勾选（退出批量由 toggleBatchMode 清空）
  const selOff = { value: new Set(['keep-me']) };
  make({ value: false }, selOff)([]);
  assert.equal(selOff.value.size, 1, 'batchMode=false 时回调越权改写勾选集合');
  // 已选全部可见 → 内容零改写
  const selFull = { value: new Set(['a', 'b']) };
  make({ value: true }, selFull)(['a', 'b']);
  assert.deepEqual([...selFull.value], ['a', 'b'], '已选全部可见时回调误改勾选集合');
});

check('P2-6b-4 空交集显式钉：batchMode=true + visibleIds=[] → sel 收缩为空集（全折叠残留勾选全剔除）', () => {
  const scriptSection = sidebar.slice(0, tplStart);
  const idx = scriptSection.indexOf('watch(visibleIds,');
  const body = sliceBalanced(scriptSection, idx);
  const arrowStart = body.indexOf('(ids) =>');
  assert.ok(arrowStart > -1, 'watch 回调非 (ids) => 箭头形态（抽取契约失锚）');
  const arrow = body.slice(arrowStart);
  const make = new Function('batchMode', 'selectedIds', `"use strict"; return (${arrow});`);
  // B-M1（fix-r2 round-002）：batchMode=true 且可见列表为空（全部折叠）→ 收缩为空集——
  // 行为已实测正确，补钉防回退（残留隐藏勾选进 confirmBatchDelete 即误删不可见会话）。
  const selEmpty = { value: new Set(['fold-hidden-a', 'fold-hidden-b']) };
  make({ value: true }, selEmpty)([]);
  assert.deepEqual([...selEmpty.value], [], 'batchMode=true + visibleIds=[] 空交集未收缩为空集（P2-6b 回退）');
});

console.log('\n=== R1 round-1 修复轮钉 · P2-7 搜索置空掐灭挂起防抖 ===');

check('P2-7a 源码序：handleSearchClear 先掐防抖（if 守卫 + clearTimeout + 落 null）再直写 store 搜索态', () => {
  const fnIdx = sidebar.indexOf('function handleSearchClear(evt: Event)');
  assert.ok(fnIdx > -1, '缺 handleSearchClear（签名漂移）');
  const body = sliceBalanced(sidebar, fnIdx);
  assert.match(
    body,
    /if\s*\(debounceTimer\)\s*\{\s*clearTimeout\(debounceTimer\);\s*debounceTimer = null;/,
    '缺防抖掐灭三连——<250ms 快输并清空后过期回调把旧词写回搜索态',
  );
  const clearIdx = body.indexOf('clearTimeout(debounceTimer)');
  const directIdx = body.indexOf("store.searchSessions('')");
  assert.ok(clearIdx > -1 && directIdx > -1, '掐防抖或 store 搜索态直写缺失');
  assert.ok(clearIdx < directIdx, '掐防抖应先于 store.searchSessions(\'\') 直写（竞态窗口）');
});

console.log('\n=== R1 round-1 修复轮钉 · P3-2 → R2-P2-2 中断钮写槽收口（U9 2026-11-30 同步为负断言） ===');

// U9（2026-11-30 ui-polish-8items）：侧栏中断钮整链移除（中断收口至会话内部 AbortHoldButton +
// ChatPage Esc 急停）——R2-P2-2 写槽守卫与 @focusin 顾虑随钮消失，本段改负断言防回潮。
check('R2-P2-2a (U9 负断言) 中断钮绝迹：零 session-card__interrupt / 零写槽守卫 / 零 @focusin', () => {
  assert.ok(!sidebar.includes('session-card__interrupt'), '侧栏仍残留中断钮（U9 后应绝迹）');
  assert.ok(!sidebar.includes('onInterruptPointerDown'), '仍残留指针写槽守卫');
  assert.ok(!sidebar.includes('onInterruptKeydown'), '仍残留键盘写槽守卫');
  assert.ok(!/@focusin/.test(sidebar), '仍残留 @focusin 绑定（中断钮移除后不应有焦点写槽）');
});

check('R2-P2-2b (U9 负断言) 守卫函数体随中断钮移除：零函数可抽取（防半删残留）', () => {
  assert.ok(sidebar.indexOf('function onInterruptPointerDown(') === -1, '仍残留 onInterruptPointerDown 函数体');
  assert.ok(sidebar.indexOf('function onInterruptKeydown(') === -1, '仍残留 onInterruptKeydown 函数体');
});

// P2-7b 真实行为直测（真计时器）：抽取 handleSearchClear 函数体执行——置空瞬间必须掐灭
// 挂起的 60ms 防抖回调（旧实现不清 timer → 120ms 窗口内旧词回调仍触发 = 红灯复现）。
// 异步段与汇总收口在 async IIFE（本仓 tsx 输出 CJS，顶层 await 不可用）。
void (async () => {
  await checkAsync('P2-7b 真实行为：置空瞬间掐灭挂起防抖计时器（120ms 内旧词回调不再触发）', async () => {
    const fnIdx = sidebar.indexOf('function handleSearchClear(evt: Event)');
    assert.ok(fnIdx > -1, '缺 handleSearchClear（签名漂移）');
    const body = sliceBalanced(sidebar, fnIdx);
    const inner = body.slice(body.indexOf('{'));
    const run = new Function('evt', 'debounceTimer', 'searchQuery', 'store', inner.replace(' as HTMLInputElement', ''));
    let staleFired = false;
    const pending = setTimeout(() => { staleFired = true; }, 60);
    const calls: string[] = [];
    const store = { searchSessions(q: string): void { calls.push(q); } };
    const searchQuery = { value: '旧词' };
    run({ target: { value: '' } }, pending, searchQuery, store);
    assert.equal(searchQuery.value, '', '本地输入缓冲未置空');
    assert.deepEqual(calls, [''], 'store 搜索态未被直写置空');
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal(staleFired, false, '挂起的防抖回调未被掐灭——旧词在清空后被写回搜索态（P2-7 复现）');
  });

  console.log(`\n===== tdd-sidebar-collapse-lightweight-verify: ${pass} pass / ${fail} fail =====`);
  if (fail > 0) process.exit(1);
})();
