// tdd-sidebar-card-outline-verify.ts
// 2026-11-19 UI 五点批次 P2「会话卡片轮廓可见但浅」源码契约脚本（03 §3 R1 裁决 panelSoft 方案）。
// 2026-11-27 P1（方案 C 批次）最小口径同步：侧栏回归 v0.4.16 单行轻盈无框——空闲态无厚重描边/
//   底色/投影（transparent + box-shadow: none，min-height 30px），悬浮/选中态一律语义 CSS 变量
//   （零 #hex / 裸 rgb()）；T1-3（1px 描边宽度保留几何零变化）与 T3-2（hover 不改描边）原样保留。
// 对应 docs/plans/2026-11-27-ui-skill-translation-composer/01-实现细节.md §1（P1-N1/N2 口径）：
//   P2-T1 正常向：.session-card 基座静默态 `border: 1px solid transparent;` + `background: transparent;`
//                + `box-shadow: none;`（悬浮/选中才落柔底）；描边仍为 1px 宽度（几何零变化）。
//   P2-T3 回归钉：
//     ① hover 底色微调规则语义保留——底色为语义变量 var(--color-panel-soft)、hover 规则不改描边；
//     ② .session-card.active 的 accent 11% × panel-soft 混色底逐字面保留 + accent-strong 加粗标题，
//        无厚重描边补偿（border-color 不覆写）。
//   P2-T6 回归门：内联 spawn 两既有侧栏契约脚本（tdd-sidebar-card-pin-verify.ts 含 T3-I2 零硬编码钉 /
//     tdd-sidebar-structure-verify.ts），退出码均 0。
// spawn 门稳态化沿用 5272e6e 先例：仅非零退出重跑（≤2 次重试）吸收 npx/tsx 冷启动抖动，
//   exit 0 唯一通过判定不变，真回归在重试耗尽后照常红。
// 运行：npx tsx scripts/tdd-sidebar-card-outline-verify.ts（登记 scripts/selftest-static-list.txt 尾部）。
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { strict as assert } from 'node:assert';

const repoRoot = path.resolve(__dirname, '..');
const sidebar = fs.readFileSync(path.join(repoRoot, 'src/renderer/components/layout/AppSidebar.vue'), 'utf8');

let pass = 0;
let fail = 0;
/** assert 回调风格用例：抛错即 FAIL，消息首行进失败行（tdd-mcp-manual-scan-verify 同款）。 */
function check(name: string, fn: () => void): void {
  try { fn(); pass += 1; console.log(`  ✅ ${name}`); }
  catch (e) { fail += 1; console.log(`  ❌ ${name} — ${(e as Error).message.split('\n')[0]}`); }
}

/** 从锚点下标起切配平的 {…} 块（tdd-sidebar-card-pin-verify sliceBalanced 同口径）。 */
function blockFrom(src: string, startIdx: number): string {
  const open = src.indexOf('{', startIdx);
  assert.ok(open > -1, '锚点后未找到 { ');
  let depth = 0;
  for (let i = open; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(open, i + 1);
    }
  }
  assert.fail('样式块花括号不配平');
}

/** 选择器字面 → 配平样式块。 */
function ruleBlock(src: string, selector: string): string {
  const idx = src.indexOf(selector);
  assert.ok(idx > -1, `样式源中未找到选择器字面 ${selector}`);
  return blockFrom(src, idx);
}

/** .session-card 基座块（顶层有两个 .session-card { 块：入场动画块 / 基座块）——以含 background 声明辨认。 */
function baseCardBlock(src: string): string {
  let from = 0;
  for (;;) {
    const idx = src.indexOf('.session-card {', from);
    assert.ok(idx > -1, '未找到含 background 声明的 .session-card 基座块');
    const block = blockFrom(src, idx);
    if (/\bbackground\s*:/.test(block)) return block;
    from = idx + 1;
  }
}

const base = baseCardBlock(sidebar);

console.log('\n=== P2-T1 · 基座描边与底色（P1 方案 C：v0.4.16 单行轻盈无框） ===');

check('T1-1 静默态描边为透明占位：border: 1px solid transparent（无厚重实体描边）', () => {
  assert.match(base, /border:\s*1px solid transparent;/, '基座静默描边应为 1px transparent 占位（P1 主契约）');
  assert.doesNotMatch(base, /border:[^;]*var\(--color-border\)/, '基座静默态不得恢复实体 var(--color-border) 描边（双行厚卡回潮）');
});
check('T1-2 静默态底色透明且零投影：background: transparent + box-shadow: none（v0.4.16 无框轻感）', () => {
  assert.match(base, /background:\s*transparent;/, '基座静默底应为 transparent（P1）');
  assert.match(base, /box-shadow:\s*none;/, '基座静默态应无卡片投影');
});
check('T1-3 描边仍为 1px 宽度（1px 占位原本就在，几何零变化）', () => {
  assert.match(base, /border:\s*1px\b/, '描边宽度不是 1px（加宽/补偿会引发卡片列表跳动）');
});

console.log('\n=== P2-T3 · 回归钉（P1 语义钉口径：悬浮/选中走语义变量，零 #hex / 裸 rgb()） ===');

check('T3-1 hover 底色微调规则语义保留：底色为语义变量 var(--color-panel-soft)（柔底反馈）', () => {
  const hover = ruleBlock(sidebar, '.session-card:hover {');
  assert.match(hover, /background:\s*var\(--color-panel-soft\);/, 'hover 规则底色应落 panel-soft 语义变量（悬停反馈行为丢失）');
  assert.doesNotMatch(hover, /#[0-9a-fA-F]{3,8}\b|\brgba?\(/, 'hover 规则出现硬编码色值');
});
check('T3-2 hover 规则不改描边（描边仍由基座声明承担）', () => {
  const hover = ruleBlock(sidebar, '.session-card:hover {');
  assert.doesNotMatch(hover, /border/, 'hover 规则不得改描边');
});
check('T3-3 .session-card.active accent 11% × panel-soft 混色底逐字面保留 + accent-strong 加粗标题（无描边补偿）', () => {
  const active = ruleBlock(sidebar, '.session-card.active {');
  assert.ok(
    active.includes('background: color-mix(in srgb, var(--color-accent) 11%, var(--color-panel-soft));'),
    'active 底色 accent 11% × panel-soft 混色逐字面钉失效',
  );
  assert.doesNotMatch(active, /border/, 'active 不得恢复厚重描边（P1 无框单行契约）');
  const nameIdx = sidebar.indexOf('.session-card.active .session-card__name {');
  assert.ok(nameIdx > -1, '缺活跃标题加粗规则');
  const nameBlock = blockFrom(sidebar, nameIdx);
  assert.ok(nameBlock.includes('color: var(--color-accent-strong);'), '活跃标题色未落 accent-strong 语义变量');
  const fw = /font-weight:\s*(\d+)/.exec(nameBlock);
  assert.ok(fw && Number(fw[1]) >= 600, '活跃标题字重 < 600');
});

console.log('\n=== P2-T6 · 既有侧栏契约链内联回归门（spawn） ===');

/** spawn 门稳态化（5272e6e 先例同款）：仅非零退出重跑 ≤2 次，exit 0 唯一通过判定不变。 */
function spawnGateWithRetry(args: string[]): { status: number | null; error?: Error; tail: string } {
  let lastStatus: number | null = null;
  let lastError: Error | undefined;
  let lastTail = '';
  for (let run = 1; run <= 3; run++) {
    const r = spawnSync('npx', args, { cwd: repoRoot, encoding: 'utf8', shell: process.platform === 'win32' });
    lastStatus = r.status;
    lastError = r.error ?? undefined;
    lastTail = `${r.stdout ?? ''}${r.stderr ?? ''}`.slice(-300).trim();
    if (r.status === 0) {
      if (run > 1) console.log(`  ⚠️ ${args[1]} 第 ${run} 次运行通过（前 ${run - 1} 次瞬态失败已吸收）`);
      return { status: lastStatus, error: lastError, tail: lastTail };
    }
  }
  return { status: lastStatus, error: lastError, tail: lastTail };
}

{
  const g = spawnGateWithRetry(['tsx', 'scripts/tdd-sidebar-card-pin-verify.ts']);
  check('T6-1 tdd-sidebar-card-pin-verify.ts exit 0（UI13-P3 卡片契约全卷；T3-I2 零硬编码钉自动覆盖新描边色——走 token 即绿；冷启动瞬态重试 ≤2 次）', () => {
    assert.equal(g.status, 0, `退出码 ${g.status}${g.error ? ` err=${String(g.error)}` : ''}\n${g.tail}`);
  });
}
{
  const g = spawnGateWithRetry(['tsx', 'scripts/tdd-sidebar-structure-verify.ts']);
  check('T6-2 tdd-sidebar-structure-verify.ts exit 0（侧栏结构契约不被轮廓改动破坏；冷启动瞬态重试 ≤2 次）', () => {
    assert.equal(g.status, 0, `退出码 ${g.status}${g.error ? ` err=${String(g.error)}` : ''}\n${g.tail}`);
  });
}

console.log(`\n===== tdd-sidebar-card-outline-verify: ${pass} pass / ${fail} fail =====`);
if (fail > 0) process.exit(1);
