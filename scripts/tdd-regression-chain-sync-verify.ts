// scripts/tdd-regression-chain-sync-verify.ts
// T0「CDP 回归链陈旧场景同步」源码契约卷（2026-11-23 批次；用例正本 02-测试用例清单.md T0 节）。
//
//   T0-N5 布局链 T24 断言块保留三个观测点：从 `await check('UI5P P5-T24` 起到下一个 `await check(`
//        止的切片同时含条数（engines.length）、序别（sorted[0].kind 或整序比较 e.kind !== kinds[i]）、
//        stub 日志首行（engineKind）三处比较，且切片内零 google-gtx、零 `!== 4`——防「删钉凑绿」
//        （把条数/首位/日志首行断言删掉而不是重钉）。
//   T0-N6 网页版链 W-translate 场景保留首引擎观测：`currentCase = 'W-translate';` 到
//        `currentCase = '(cleanup)';` 的切片含 firstLogLine 与 engineKind（首行观测仍在），且切片
//        内零 google-gtx——同 T0-N5（网页版侧）。
//   T0-B3 被跳过场景的代码保留在脚本里：布局链全文仍定义 runUI5pP26Scenario 与 runUI5pP2829Scenario、
//        仍含五个检查名（UI5P P5-T26a / T26b / T28 / T28b / T29）与夹具字面 kind: 'google-gtx'、
//        kind: 'custom-template'——防「跳过 = 删码」（违反 T0-2「不删除场景代码」）。
//
// 被测对象 = 两条 CDP 链脚本本身（不是产品代码）；本卷只做文本契约，不启动 Electron。
// 运行：npx tsx scripts/tdd-regression-chain-sync-verify.ts（已登记 scripts/selftest-static-list.txt）

import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

let pass = 0;
let fail = 0;
function check(name: string, fn: () => void): void {
  try { fn(); pass++; console.log(`  ✅ ${name}`); }
  catch (e) { fail++; console.log(`  ❌ ${name} — ${(e as Error).message}`); }
}

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const layout = readFileSync(`${repoRoot}/scripts/cdp-layout-e2e.mjs`, 'utf8');
const webAccess = readFileSync(`${repoRoot}/scripts/cdp-web-access-e2e.mjs`, 'utf8');

// ── T0-N5：布局链 T24 断言块三个观测点 + 零陈旧字面 ─────────────────────────────
const t24Start = layout.indexOf("await check('UI5P P5-T24");
const t24End = layout.indexOf('await check(', t24Start + 1);
assert.ok(t24Start >= 0, '布局链未找到 `await check(\'UI5P P5-T24`（T24 检查体被删除）');
assert.ok(t24End > t24Start, 'T24 之后未找到下一个 `await check(`（切片右边界缺失）');
const t24Slice = layout.slice(t24Start, t24End);

check('T0-N5(1) T24 切片含条数观测：engines.length 比较', () => {
  assert.ok(t24Slice.includes('engines.length !=='), '切片缺少 engines.length 比较（条数断言被删）');
});
check('T0-N5(2) T24 切片含序别观测：sorted[0].kind 或整序比较', () => {
  const firstOnly = t24Slice.includes('sorted[0].kind !==');
  const wholeOrder = /\.kind !== kinds\[i\]/.test(t24Slice) || t24Slice.includes('kind !== kinds[i]');
  assert.ok(firstOnly || wholeOrder, '切片缺少 sorted[0].kind 或整序比较（序别断言被删）');
});
check('T0-N5(3) T24 切片含 stub 日志首行观测：engineKind 比较', () => {
  assert.ok(t24Slice.includes('engineKind !=='), '切片缺少 engineKind 比较（日志首行断言被删）');
});
check('T0-N5(4) T24 切片零 google-gtx、零 `!== 4`', () => {
  assert.ok(!t24Slice.includes('google-gtx'), '切片内残留 google-gtx（陈旧断言未同步）');
  assert.ok(!t24Slice.includes('!== 4'), '切片内残留 `!== 4`（条数仍写死 4）');
});

// ── T0-N6：网页版链 W-translate 场景首引擎观测 + 零陈旧字面 ─────────────────────
const wtStart = webAccess.indexOf("currentCase = 'W-translate';");
const wtEnd = webAccess.indexOf("currentCase = '(cleanup)';", wtStart + 1);
assert.ok(wtStart >= 0, '网页版链未找到 `currentCase = \'W-translate\';`（场景起点缺失）');
assert.ok(wtEnd > wtStart, '网页版链未找到 `currentCase = \'(cleanup)\';`（切片右边界缺失）');
const wtSlice = webAccess.slice(wtStart, wtEnd);

check('T0-N6(1) W-translate 切片含 firstLogLine 与 engineKind（首行观测仍在）', () => {
  assert.ok(wtSlice.includes('firstLogLine'), '切片缺少 firstLogLine（首行读取被删）');
  assert.ok(wtSlice.includes('engineKind'), '切片缺少 engineKind（首引擎观测被删）');
});
check('T0-N6(2) W-translate 切片零 google-gtx', () => {
  assert.ok(!wtSlice.includes('google-gtx'), '切片内残留 google-gtx（陈旧断言未同步）');
});

// ── T0-B3：被跳过场景的代码保留在布局链里 ───────────────────────────────────────
check('T0-B3(1) 场景函数仍定义：runUI5pP26Scenario / runUI5pP2829Scenario', () => {
  assert.ok(/function runUI5pP26Scenario\s*\(/.test(layout), 'runUI5pP26Scenario 函数定义消失（场景代码被删）');
  assert.ok(/function runUI5pP2829Scenario\s*\(/.test(layout), 'runUI5pP2829Scenario 函数定义消失（场景代码被删）');
});
check('T0-B3(2) 五个检查名仍在：P5-T26a / T26b / T28 / T28b / T29', () => {
  for (const name of ['UI5P P5-T26a', 'UI5P P5-T26b', 'UI5P P5-T28', 'UI5P P5-T28b', 'UI5P P5-T29']) {
    assert.ok(layout.includes(`'${name}`), `检查名 ${name} 消失（断言体被删）`);
  }
});
check('T0-B3(3) 夹具字面仍在：kind: \'google-gtx\' 与 kind: \'custom-template\'', () => {
  assert.ok(layout.includes("kind: 'google-gtx'"), "夹具字面 kind: 'google-gtx' 消失");
  assert.ok(layout.includes("kind: 'custom-template'"), "夹具字面 kind: 'custom-template' 消失");
});

const summary = `\n结果：${pass} 通过 / ${fail} 失败`;
console.log(summary);
process.exit(fail === 0 ? 0 : 1);
