// tdd-ui-polish-u7-session-time-verify.ts
// U7（2026-11-30 UI polish 八项）契约脚本：全部与项目视图会话行恢复显示会话时间（含「前天」粒度）。
// 用例正本 = docs/plans/2026-11-30-ui-polish-8items/02-test-cases.md §U7（U7-TC1~TC13）
// 实现基准 = docs/plans/2026-11-30-ui-polish-8items/01-impl-details.md §U7
// 行为规范 = docs/plans/2026-11-30-ui-polish-8items/00-behavior-spec.md §U7
//
// 覆盖形态（出卷隔离约定）：
//   TC1~TC5、TC8~TC12（Node 半）= now 注入直测 formatSessionTime 5 档阶梯
//     （今天 HH:mm / 昨天 / 前天 / 同年 M月D日 / 跨年 YYYY年M月D日 / 非法空值 '' 不抛错）。
//   TC6/TC7/TC12（结构半）/TC13 = AppSidebar.vue 源码结构断言（DOM 时间列与 title 接线、
//     hover 淡出零位移、双视图单模板同源刷新）；真窗行为半由收口点
//     scripts/cdp-ui-polish-8items-e2e.mjs U7 段统一覆盖（本点不执行任何 CDP E2E）。
//   登记归收口点（selftest-static-list.txt / tsconfig.tdd.json 由收口点统一登记）。
// 形态对齐 tdd-ui-polish-u6-project-avatar-remove-verify.ts：check/readRel/topRuleBlock、
// `结果：N 通过 / M 失败` 末行、fail>0 则 process.exit(1)。
// 运行：node node_modules/tsx/dist/cli.mjs scripts/tdd-ui-polish-u7-session-time-verify.ts

import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { formatSessionTime } from '../src/renderer/utils/format-session-time';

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
// W6 登记修正（tsconfig.tdd.json 编译面）：原 ruleBlock（任意位置定位变体）未被任何用例
// 消费，noUnusedLocals 下报 TS6133，已移除——顶格变体 topRuleBlock 为唯一消费形态，保留。
/** 顶格规则块定位：selector 前必须紧跟换行（列 0 顶格），避免命中 reduced-motion 媒体块内
    缩进的同名内层规则（style 源序中媒体块先于基础块）。 */
function topRuleBlock(src: string, selector: string): string {
  const idx = src.indexOf(`\n${selector}`);
  assert.ok(idx > -1, `样式源中未找到顶格选择器字面 ${selector}`);
  return sliceBalanced(src, idx + 1);
}

// 本地墙钟 → ISO（解析回同一时刻，本地零点计算与构造时一致）
function iso(y: number, m: number, d: number, hh = 12, mm = 0): string {
  return new Date(y, m - 1, d, hh, mm, 0).toISOString();
}

// 固定「现在」：2026-11-30（周一）15:00 本地时间（getDay 锚点自校验，防出卷日历错）
const NOW = new Date(2026, 10, 30, 15, 0, 0);
assert.equal(NOW.getDay(), 1, '出卷锚点自校验：2026-11-30 应为周一');

const sidebar = readRel('../src/renderer/components/layout/AppSidebar.vue');
const tplStart = sidebar.indexOf('<template>');
const tplEnd = sidebar.lastIndexOf('</template>');
const template = sidebar.slice(tplStart, tplEnd);
const style = sidebar.slice(sidebar.indexOf('<style'));
const fmtSrc = readRel('../src/renderer/utils/format-session-time.ts');

// ════════════════ Node 直测：5 档无歧义阶梯 ════════════════

console.log('\n=== U7 · formatSessionTime 5 档阶梯（now 注入直测） ===');

// U7-TC1 正常 · 今天（ago<=0，含时钟超前）→ HH:mm 24 小时两位补零
check('U7-TC1 今天 09:05/00:00/21:45 → HH:mm 两位补零（24 小时制）', () => {
  assert.equal(formatSessionTime(iso(2026, 11, 30, 9, 5), NOW), '09:05');
  assert.equal(formatSessionTime(iso(2026, 11, 30, 0, 0), NOW), '00:00');
  assert.equal(formatSessionTime(iso(2026, 11, 30, 21, 45), NOW), '21:45');
});

// U7-TC2 正常 · 相差 1 天 → 昨天
check('U7-TC2 相差 1 天（08:30 与 23:59 两时刻）→ 昨天', () => {
  assert.equal(formatSessionTime(iso(2026, 11, 29, 8, 30), NOW), '昨天');
  assert.equal(formatSessionTime(iso(2026, 11, 29, 23, 59), NOW), '昨天');
});

// U7-TC3 正常 · 相差 2 天一律「前天」（跨周/同周/跨月/跨年，绝不返回周X）
check('U7-TC3 ago===2 跨周/同周/跨月/跨年前天一律「前天」（不落周X 档）', () => {
  // 跨 ISO 周：now=周一，前推 2 天落在上周六
  assert.equal(new Date(2026, 10, 28).getDay(), 6, '出卷锚点自校验：2026-11-28 应为周六');
  assert.equal(formatSessionTime(iso(2026, 11, 28, 12, 0), NOW), '前天');
  // 同 ISO 周：now=周三（2026-09-23），前推 2 天为本周一（旧实现返回「周一」的回归钉）
  assert.equal(formatSessionTime(iso(2026, 9, 21, 12, 0), new Date(2026, 8, 23, 15, 0, 0)), '前天');
  // 跨月：now=2026-03-02（周一），前推 2 天为 2026-02-28（周六）
  assert.equal(formatSessionTime(iso(2026, 2, 28, 20, 0), new Date(2026, 2, 2, 15, 0, 0)), '前天');
  // 跨年：now=2026-01-02，前推 2 天为 2025-12-31
  assert.equal(formatSessionTime(iso(2025, 12, 31, 20, 0), new Date(2026, 0, 2, 15, 0, 0)), '前天');
  // 无歧义负向：结果绝不携带周X 字样
  for (const got of [
    formatSessionTime(iso(2026, 11, 28, 12, 0), NOW),
    formatSessionTime(iso(2026, 9, 21, 12, 0), new Date(2026, 8, 23, 15, 0, 0)),
  ]) assert.ok(!got.includes('周'), `前天档漏出周X：${got}`);
});

// U7-TC4 正常 · 同年且 ago>=3 → M月D日（无补零；同周相差 3 天不返回周X）
check('U7-TC4 同年相差≥3 天 → M月D日 无补零（同周差 3 天不返回周X）', () => {
  assert.equal(formatSessionTime(iso(2026, 11, 25, 10, 0), NOW), '11月25日');
  assert.equal(formatSessionTime(iso(2026, 1, 5, 9, 0), NOW), '1月5日');
  // 同周相差 3 天：now=周日（2026-09-27），输入周四（2026-09-24）→ 旧实现「周四」回归钉
  const sunday = new Date(2026, 8, 27, 12, 0, 0);
  assert.equal(sunday.getDay(), 0, '出卷锚点自校验：2026-09-27 应为周日');
  assert.equal(formatSessionTime(iso(2026, 9, 24, 9, 0), sunday), '9月24日');
  assert.ok(!formatSessionTime(iso(2026, 9, 24, 9, 0), sunday).includes('周'), '同周差 3 天漏出周X');
});

// U7-TC5 正常 · 跨年且 ago>=3 → YYYY年M月D日
check('U7-TC5 跨年相差≥3 天 → YYYY年M月D日（月日无补零）', () => {
  assert.equal(formatSessionTime(iso(2025, 12, 31, 9, 0), NOW), '2025年12月31日');
  assert.equal(formatSessionTime(iso(2025, 1, 3, 18, 0), NOW), '2025年1月3日');
});

// U7-TC8 边界 · 本地零点跨日按自然日差（非 24h 整除）
check('U7-TC8 本地零点跨日：00:05 看前日 23:55 → 昨天 / 再前日 → 前天 / 再前日 → 11月27日', () => {
  const justAfterMidnight = new Date(2026, 10, 30, 0, 5, 0);
  assert.equal(formatSessionTime(iso(2026, 11, 29, 23, 55), justAfterMidnight), '昨天'); // 仅差 10 分钟
  assert.equal(formatSessionTime(iso(2026, 11, 28, 23, 55), justAfterMidnight), '前天'); // 差 24h10m
  assert.equal(formatSessionTime(iso(2026, 11, 27, 23, 55), justAfterMidnight), '11月27日'); // 差 48h10m
});

// U7-TC9 边界 · 跨年临界：昨天/前天优先于跨年格式
check('U7-TC9 元旦看 12/31→昨天、12/30→前天、12/29→2025年12月29日', () => {
  const newYear = new Date(2026, 0, 1, 10, 0, 0);
  assert.equal(formatSessionTime(iso(2025, 12, 31, 20, 0), newYear), '昨天');
  assert.equal(formatSessionTime(iso(2025, 12, 30, 20, 0), newYear), '前天');
  assert.equal(formatSessionTime(iso(2025, 12, 29, 20, 0), newYear), '2025年12月29日');
});

// U7-TC10 边界 · 时钟轻微超前（ago<=0）归今天 HH:mm
check('U7-TC10 时钟超前归今天：同日超前 3 分钟 → 23:58；跨午夜超前 → 00:00', () => {
  const slightlyBehind = new Date(2026, 10, 30, 23, 55, 0);
  assert.equal(formatSessionTime(iso(2026, 11, 30, 23, 58), slightlyBehind), '23:58');
  assert.equal(formatSessionTime(iso(2026, 12, 1, 0, 0), slightlyBehind), '00:00');
});

// U7-TC11 边界 · now 注入独立生效 + 闰年 2024-02-29 连续 5 锚点
check('U7-TC11 闰年 2024-02-29 08:05 连续 5 锚点：今天/昨天/前天/2月29日/2024年2月29日', () => {
  const t = iso(2024, 2, 29, 8, 5);
  assert.equal(formatSessionTime(t, new Date(2024, 1, 29, 12, 0, 0)), '08:05');
  assert.equal(formatSessionTime(t, new Date(2024, 2, 1, 12, 0, 0)), '昨天');
  assert.equal(formatSessionTime(t, new Date(2024, 2, 2, 12, 0, 0)), '前天');
  assert.equal(formatSessionTime(t, new Date(2024, 2, 3, 12, 0, 0)), '2月29日');
  assert.equal(formatSessionTime(t, new Date(2025, 0, 10, 12, 0, 0)), '2024年2月29日');
});

// U7-TC12 异常 · Node 半：null/undefined/空串/非法串 → '' 不抛错、无脏文本
check('U7-TC12 空值与非法输入静默返回空串（null/undefined/空串/not-a-date/NaN）', () => {
  const bads: Array<string | null | undefined> = [null, undefined, '', 'not-a-date', 'NaN'];
  for (const bad of bads) {
    let got = '__SENTINEL__';
    try { got = formatSessionTime(bad, NOW); }
    catch (e) { throw new Error(`输入 ${JSON.stringify(bad)} 抛错：${(e as Error).message}`); }
    assert.equal(got, '', `输入 ${JSON.stringify(bad)} 应返回空串，实得 ${JSON.stringify(got)}`);
    assert.ok(!/NaN|Invalid|undefined/.test(got), `结果携带脏文本：${JSON.stringify(got)}`);
  }
});

// U7 阶梯单源防线 · 旧周X 档（WEEKDAY_LABELS / 周一..周日）任何形态不得残留于格式化源
check('U7-阶梯源防线 format-session-time.ts 零 WEEKDAY_LABELS / 零周X 档残留', () => {
  assert.ok(!fmtSrc.includes('WEEKDAY_LABELS'), '仍残留 WEEKDAY_LABELS 常量');
  assert.ok(!fmtSrc.includes('周'), '格式化源仍含周X 档（字面或注释）');
  assert.ok(fmtSrc.includes("'昨天'") && fmtSrc.includes("'前天'"), '缺昨天/前天档');
});

// ════════════════ 结构断言：AppSidebar.vue DOM 时间列 / title / 淡出零位移 / 双视图同源 ════════════════

console.log('\n=== U7 · AppSidebar.vue 结构契约（DOM 时间与 title / hover 淡出零位移 / 双视图同源） ===');

// U7-TC6 正常 · 结构半：会话行时间列恢复 + 原生 title 保留 + 等宽数字
check('U7-TC6 行模板恢复 .session-card__time（pending 后 ops 前）+ title 保留完整格式化时间 + tabular-nums', () => {
  const spanAt = template.indexOf('<span class="session-card__time">');
  assert.ok(spanAt > -1, '行模板缺 <span class="session-card__time">（时间列未恢复）');
  const spanEnd = template.indexOf('</span>', spanAt);
  const spanBlock = template.slice(spanAt, spanEnd + '</span>'.length);
  assert.ok(
    spanBlock.includes('{{ formatSessionTime(session.updatedAt) }}'),
    '时间列未绑定 formatSessionTime(session.updatedAt)',
  );
  // 次序钉：name → pending → time → ops（单卡切片内）
  const cardIdx = template.indexOf(":class=\"['session-card', {");
  const card = template.slice(cardIdx, template.indexOf('class="sidebar__empty"'));
  const nameAt = card.indexOf('class="session-card__name"');
  const pendingAt = card.indexOf('class="session-card__pending"');
  const timeAt = card.indexOf('class="session-card__time"');
  const opsAt = card.indexOf('class="session-card__ops"');
  assert.ok(
    nameAt > -1 && pendingAt > nameAt && timeAt > pendingAt && opsAt > timeAt,
    `行内次序应为 name→pending→time→ops（name=${nameAt}, pending=${pendingAt}, time=${timeAt}, ops=${opsAt}）`,
  );
  // 原生 title：整行 :title=sessionRowTitle 保留，且 sessionRowTitle 内含 formatSessionTime
  assert.ok(template.includes(':title="sessionRowTitle(session)"'), '整行原生 title 绑定丢失');
  const rowTitleFn = /function sessionRowTitle\([\s\S]*?\n}/.exec(sidebar);
  assert.ok(rowTitleFn && rowTitleFn[0].includes('formatSessionTime(session.updatedAt)'),
    'sessionRowTitle 不再拼入 formatSessionTime（title 丢格式化时间）');
  // 等宽数字排版（视觉基准 preview.html .session-card__time 同语义）
  assert.ok(topRuleBlock(style, '.session-card__time {').includes('font-variant-numeric: tabular-nums;'),
    '时间列缺 tabular-nums 等宽数字排版');
});

// U7-TC7 正常 · 结构半：hover/focus 淡出零位移（仅 opacity，非批量门控；reduced-motion 降级）
check('U7-TC7 淡出仅切 opacity（非批量 hover/focus-within 门控）零 display/width 位移 + reduced-motion 禁过渡', () => {
  const timeBlock = topRuleBlock(style, '.session-card__time {');
  for (const must of [
    'flex: none;',
    'font-size: 0.6875rem;',
    'color: var(--color-text-muted);',
    'font-variant-numeric: tabular-nums;',
    'white-space: nowrap;',
    'opacity: 0.85;',
    'transition: opacity var(--duration-fast) var(--ease-out);',
  ]) assert.ok(timeBlock.includes(must), `.session-card__time 缺声明 ${must}`);
  // 非批量门控淡出规则：仅 opacity: 0，零 display/width/margin 切换（零布局位移）
  const fadeSel = '.sidebar__sessions:not(.batching) .session-card:hover .session-card__time';
  const fadeIdx = style.indexOf(fadeSel);
  assert.ok(fadeIdx > -1, '缺非批量 hover 淡出选择器（.sidebar__sessions:not(.batching) 门控）');
  const fadeBlk = sliceBalanced(style, fadeIdx);
  assert.ok(fadeBlk.includes('opacity: 0;'), '淡出块缺 opacity: 0');
  assert.ok(
    fadeBlk.includes('.session-card:focus-within .session-card__time'),
    '淡出块缺键盘 focus-within 通道',
  );
  assert.ok(!/display\s*:/.test(fadeBlk), '淡出走 display 切换（布局抖动源回归）');
  assert.ok(!/width\s*:|margin\s*:/.test(fadeBlk), '淡出块改 width/margin（布局抖动源回归）');
  // 批量模式保持可见：淡出规则必须带 :not(.batching) 门控（批量无 ops 浮层，时间不淡出）
  const unguarded = /\.session-card:hover \.session-card__time/.test(style.replace(/\.sidebar__sessions:not\(\.batching\) \.session-card:hover \.session-card__time/g, ''));
  assert.ok(!unguarded, '存在未带 :not(.batching) 门控的 hover 淡出规则（批量模式时间被误淡出）');
  // prefers-reduced-motion 显式禁过渡
  const mediaIdx = style.indexOf('@media (prefers-reduced-motion: reduce)');
  assert.ok(mediaIdx > -1, '缺 prefers-reduced-motion 媒体块');
  const mediaBlk = sliceBalanced(style, mediaIdx);
  const innerAt = mediaBlk.indexOf('.session-card__time');
  assert.ok(innerAt > -1, 'reduced-motion 块未覆盖 .session-card__time');
  const innerBlk = mediaBlk.slice(innerAt, mediaBlk.indexOf('}', innerAt));
  assert.ok(innerBlk.includes('transition: none;'), 'reduced-motion 块缺 transition: none');
  // 零硬编码色值（全局红线：新增 CSS 零 #hex/rgb()）
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(timeBlock) && !/rgb\(/.test(timeBlock),
    '时间列样式含硬编码色值（应走语义变量）');
});

// U7-TC13 并发竞态 · 结构半：全部/项目/置顶三视图共用同一行模板，时间与 title 同源自 session.updatedAt
check('U7-TC13 单行模板服务全部分组视图（时间与 title 同源 updatedAt 绑定，无视图分支快照残影）', () => {
  // 行模板恰一处：项目分组分支与日期分组分支共用同一 v-for 会话卡（时间列不分支复制）
  const timeCount = (template.match(/class="session-card__time"/g) || []).length;
  assert.equal(timeCount, 1, `时间列模板出现 ${timeCount} 次（应恰 1 处单模板，双视图共用）`);
  // 时间列与 title 均在会话卡 v-for 作用域内直读同一响应式 session 对象
  const vForAt = template.indexOf('v-for="session in');
  const spanAt = template.indexOf('<span class="session-card__time">');
  assert.ok(vForAt > -1 && spanAt > vForAt, '时间列不在会话 v-for 作用域内（视图切换不刷新）');
  assert.ok(template.includes('{{ formatSessionTime(session.updatedAt) }}'), '时间列绑定漂移');
  assert.ok(template.includes(':title="sessionRowTitle(session)"'), 'title 绑定漂移');
  // sessionRowTitle 消费同一 updatedAt 字段（title 与行内时间同步刷新的结构前提）
  const rowTitleFn = /function sessionRowTitle\([\s\S]*?\n}/.exec(sidebar);
  assert.ok(rowTitleFn && rowTitleFn[0].includes('session.updatedAt'), 'sessionRowTitle 未消费 session.updatedAt');
});

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
