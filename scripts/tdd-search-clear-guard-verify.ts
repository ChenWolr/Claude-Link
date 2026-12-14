// tdd-search-clear-guard-verify.ts
// A2（D01-F1，P2）契约钉：搜索框 Enter 不再误清空（AppSidebar.vue + SessionsPage.vue 两处同款）。
//
// 根因：type=search 输入框的 @search 事件在按 Enter 时同样触发（Chromium 行为，MDN
// HTMLElement: search event），而 handleSearchClear 无条件清空本地输入与 store 搜索态——
// 输入关键词按 Enter（「确认搜索」的本能操作）反而清空搜索词并把列表重置为全量。
//
// 修复语义：handleSearchClear(evt) 入口加守卫——evt.target.value 非空（= Enter 到达）直接
// return 保持过滤；点原生 X / 按 Esc 清除时浏览器已把 value 置空，守卫放行，走清空逻辑恢复
// 全量列表。中文输入法组合态 Enter 不触发 search 事件（Chromium 行为），无需额外处理。
//
// F-B-1（R1 round-001 review，P2-7 同形）：新增真计时器行为直测段——两处 handleSearchClear
// 置空瞬间必须掐灭挂起防抖（<250ms「快输即清」时，过期定时器不得以旧词回写搜索态）。
// B-M2：函数体提取换 sliceBalanced 稳健口径（`{` 后跟换行才起锚），防字符串/注释花括号带偏。
//
// 运行：npx tsx scripts/tdd-search-clear-guard-verify.ts

import { readFileSync } from 'node:fs';
import { strict as assert } from 'node:assert';

let pass = 0;
let fail = 0;
function check(name: string, fn: () => void): void {
  try {
    fn();
    pass++;
    console.log(`  ✅ ${name}`);
  } catch (e) {
    fail++;
    console.log(`  ❌ ${name} — ${(e as Error).message}`);
  }
}

const sidebar = readFileSync(new URL('../src/renderer/components/layout/AppSidebar.vue', import.meta.url), 'utf8');
const sessionsPage = readFileSync(new URL('../src/renderer/pages/SessionsPage.vue', import.meta.url), 'utf8');

/** 括号配对切片（tdd-sidebar-collapse-lightweight-verify sliceBalanced 同口径，B-M2）：
 * 起锚「`{` 后跟换行」（中间只允许空白），防字符串/注释内花括号把锚点或配对带偏。 */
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

function assertGuardedHandler(src: string, label: string): void {
  const idx = src.indexOf('function handleSearchClear(evt: Event)');
  assert.ok(idx > -1, `${label} 缺 handleSearchClear(evt: Event) 入口`);
  // 函数体经 sliceBalanced 稳健提取——此前两版缺陷：取首个 `}` 截断（P2-7 守卫块插入后全量误红）；
  // 裸深度计数起锚任意 `{`（字符串/注释内花括号会把配对带偏）。行为断言语义不变：
  // 守卫在先 + 清空随其后 + 搜索态重置。
  const body = sliceBalanced(src, idx);
  assert.ok(body.length > 0, `${label} handleSearchClear 函数体提取失败（锚点/花括号配对失守）`);
  // 守卫：值非空（Enter 到达）直接 return，且必须先于清空逻辑。
  const guardIdx = body.indexOf("(evt.target as HTMLInputElement).value !== ''");
  assert.ok(guardIdx > -1, `${label} 缺 value 非空守卫`);
  assert.match(body, /if \(\(evt\.target as HTMLInputElement\)\.value !== ''\) return;/, `${label} 守卫形态不符（应非空即 return）`);
  const clearIdx = body.indexOf("searchQuery.value = '';");
  assert.ok(clearIdx > -1 && clearIdx > guardIdx, `${label} 清空逻辑缺失或被提到守卫之前`);
  assert.match(body, /store\.searchSessions\(''\);/, `${label} 缺 store 搜索态重置`);
}

console.log('\n=== A2（D01-F1）：搜索框 @search 守卫（Enter 不再清空） ===');
check('AppSidebar.handleSearchClear 含 value 非空守卫（先守卫后清空）', () => {
  assertGuardedHandler(sidebar, 'AppSidebar');
});
check('SessionsPage.handleSearchClear 含 value 非空守卫（先守卫后清空）', () => {
  assertGuardedHandler(sessionsPage, 'SessionsPage');
});
check('两处 @search 绑定保留（Esc/X 清除路径不被断开）', () => {
  assert.match(sidebar, /@search="handleSearchClear"/, 'AppSidebar 缺 @search 绑定');
  assert.match(sessionsPage, /@search="handleSearchClear"/, 'SessionsPage 缺 @search 绑定');
});

// ── F-B-1（R1 round-001 review，P2-7 同形）真实行为直测（真计时器）──
// 抽取两处 handleSearchClear 函数体执行：置空瞬间必须掐灭挂起的 60ms 防抖回调
// （旧实现不清 timer → 120ms 窗口内旧词回调仍触发 = 红灯复现）。形态照抄
// tdd-sidebar-collapse-lightweight-verify.ts P2-7b。异步段与汇总收口在 async IIFE
// （本仓 tsx 输出 CJS，顶层 await 不可用）。
async function checkAsync(name: string, fn: () => Promise<void>): Promise<void> {
  try { await fn(); pass += 1; console.log(`  ✅ ${name}`); }
  catch (e) { fail += 1; console.log(`  ❌ ${name} — ${(e as Error).message.split('\n')[0]}`); }
}
async function assertClearKillsPendingTimer(src: string, label: string): Promise<void> {
  const fnIdx = src.indexOf('function handleSearchClear(evt: Event)');
  assert.ok(fnIdx > -1, `${label} 缺 handleSearchClear（签名漂移）`);
  const body = sliceBalanced(src, fnIdx);
  assert.ok(body.length > 0, `${label} handleSearchClear 函数体提取失败`);
  const inner = body.slice(body.indexOf('{'));
  const run = new Function('evt', 'debounceTimer', 'searchQuery', 'store', inner.replace(' as HTMLInputElement', ''));
  let staleFired = false;
  const pending = setTimeout(() => { staleFired = true; }, 60);
  const calls: string[] = [];
  const store = { searchSessions(q: string): void { calls.push(q); } };
  const searchQuery = { value: '旧词' };
  run({ target: { value: '' } }, pending, searchQuery, store);
  assert.equal(searchQuery.value, '', `${label} 本地输入缓冲未置空`);
  assert.deepEqual(calls, [''], `${label} store 搜索态未被直写置空`);
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.equal(staleFired, false, `${label} 挂起的防抖回调未被掐灭——旧词在清空后被写回搜索态（P2-7 同形复现）`);
}

console.log('\n=== F-B-1（P2-7 同形）：清空瞬间掐灭挂起防抖（真计时器直测） ===');
void (async () => {
  await checkAsync('F-B-1 真实行为：AppSidebar 清空瞬间掐灭挂起防抖计时器（120ms 内旧词回调不再触发）', async () => {
    await assertClearKillsPendingTimer(sidebar, 'AppSidebar');
  });
  await checkAsync('F-B-1 真实行为：SessionsPage 清空瞬间掐灭挂起防抖计时器（120ms 内旧词回调不再触发）', async () => {
    await assertClearKillsPendingTimer(sessionsPage, 'SessionsPage');
  });

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  process.exit(fail > 0 ? 1 : 0);
})();
