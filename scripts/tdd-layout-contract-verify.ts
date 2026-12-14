// tdd-layout-contract-verify.ts
// 配置页布局接线契约（结构文本契约）：钉住「配置页不再用 aspect-ratio:3/2 锁死工作区、
// 不再用 ResizeObserver 实测舞台、舞台 flex:1 填满主区剩余高度、连接页复合面板撑满」这一套
// 消除「最大化 vs 还原不一致」的接线不变量。
// P4（ui-v2 round-001）同步留痕：设置页外壳升级 ZCode 内嵌舞台 .settings-frame >
// __scroll > .settings-col（旧 .settings-inner/--col-w 800px 列/.stage/.workbench 四件随
// 横向 Tab 栏撤除整体退役），舞台/列宽契约按新外壳重锚（断言面=ConfigPage + AppLayout）。
// 运行：npx tsx scripts/tdd-layout-contract-verify.ts
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

let pass = 0;
let fail = 0;
function check(name: string, fn: () => void): void {
  try { fn(); pass++; console.log(`  ✅ ${name}`); }
  catch (e) { fail++; console.log(`  ❌ ${name} — ${(e as Error).message}`); }
}

const src = readFileSync(join(__dirname, '../src/renderer/pages/ConfigPage.vue'), 'utf8');
const layoutSrc = readFileSync(join(__dirname, '../src/renderer/components/layout/AppLayout.vue'), 'utf8');
const pmSrc = readFileSync(join(__dirname, '../src/renderer/components/providers/ProviderManager.vue'), 'utf8');
const mlSrc = readFileSync(join(__dirname, '../src/renderer/components/providers/ProviderModelList.vue'), 'utf8');

check('配置页不再锁 aspect-ratio（3:2 锁死已移除）', () => {
  // 匹配真实 CSS 声明（aspect-ratio: 带冒号），不误伤注释里的「aspect-ratio」文字。
  assert.ok(!/aspect-ratio\s*:/i.test(src), '仍含 aspect-ratio 声明——工作区仍被锁死比例');
});

check('配置页不再用 ResizeObserver 实测舞台尺寸', () => {
  // 匹配真实构造调用（new ResizeObserver / ResizeObserver(），不误伤注释文字。
  assert.ok(!/new\s+ResizeObserver\s*\(/.test(src), '仍含 new ResizeObserver——保留 JS 往返列宽逻辑');
});

check('配置页不再用 min(舞台宽, 舞台高×1.5) 双变量公式', () => {
  assert.ok(!/Math\.min\(w,\s*h\s*\*\s*1\.5\)/.test(src), '仍含 Math.min(w, h*1.5)——保留双变量取小');
});

check('舞台 .settings-frame 用 flex:1 填满主区剩余高度（min-height:0 解除最小尺寸钳制）', () => {
  assert.ok(
    /\.settings-frame\s*\{[^}]*flex:\s*1[^}]*min-height:\s*0[^}]*\}/s.test(src),
    '.settings-frame 未用 flex:1 填满（可能仍是 flex:none）',
  );
});

check('设置态主区 workspace-main--config：panel 底 + 8px 内嵌（左贴侧栏零边距，右上呼吸）', () => {
  assert.ok(layoutSrc.includes("'workspace-main--config': isConfigRoute"), 'AppLayout 缺 config 修饰类绑定');
  assert.ok(/\.workspace-main--config\s*\{[^}]*background:\s*var\(--color-panel\);[^}]*padding:\s*8px 8px 8px 0;[^}]*\}/s.test(layoutSrc),
    '.workspace-main--config 形态漂移（须 panel 底 + 8px 8px 8px 0）');
});

check('舞台滚动层 .settings-frame__scroll：flex:1 + 内部滚动；连接页变体 overflow:hidden + clamp 内距', () => {
  assert.ok(
    /\.settings-frame__scroll\s*\{[^}]*flex:\s*1[^}]*overflow-y:\s*auto;[^}]*\}/s.test(src),
    '.settings-frame__scroll 未承担舞台内部滚动',
  );
  assert.ok(
    /\.settings-frame__scroll\.is-conn-layout\s*\{[^}]*overflow:\s*hidden;[^}]*padding:\s*clamp\([^}]*\}/s.test(src),
    '连接页变体缺 overflow:hidden + clamp 内距',
  );
});

check('内容列 .settings-col 居中契约（默认 880px；连接页 980px）', () => {
  assert.ok(/\.settings-col\s*\{[^}]*max-width:\s*880px;[^}]*margin:\s*0 auto;[^}]*\}/s.test(src),
    '.settings-col 默认列宽/居中形态漂移');
  assert.ok(/\.settings-col\.is-conn-layout\s*\{[^}]*max-width:\s*980px;[^}]*\}/s.test(src),
    '.settings-col 连接页 980px 变体漂移');
});

// ── 批 A：连接页窄容器响应式降级 ──

check('连接页容器查询锚点声明在父级 .wb-connection（container-type:inline-size）', () => {
  // 容器查询不能作用于容器自身，锚点必须是 .pm 的父级 .wb-connection（在 ConfigPage.vue）。
  assert.ok(/\.wb-connection\s*\{[^}]*container-type\s*:\s*inline-size[^}]*\}/s.test(src), '.wb-connection 未声明 container-type:inline-size（容器查询锚点缺失）');
});

check('连接页窄容器 <460px 时双栏折为上下堆叠（列表栏全宽 + 整体滚动）', () => {
  assert.ok(/@container\s*\(\s*max-width\s*:\s*460px\s*\)/.test(pmSrc), '未找到 @container (max-width:460px) 断点');
  assert.ok(
    /@container\s*\(\s*max-width\s*:\s*460px\s*\)[\s\S]*?\.pm\s+\.plist\s*\{[\s\S]*?width\s*:\s*100%/.test(pmSrc),
    '窄容器下 .pm .plist 未改为 width:100%（双栏未折堆叠，或特异性不足）',
  );
  assert.ok(
    /@container\s*\(\s*max-width\s*:\s*460px\s*\)[\s\S]*?overflow-y\s*:\s*auto/.test(pmSrc),
    '窄容器下 .pm 未整体滚动（详情区内容不可达）',
  );
});

check('ProviderEditor 编辑/新建用 :key 隔离（避免编辑信息残留到新建）', () => {
  assert.ok(
    /:key="editing \? 'edit-' \+ \(current\?\.id \?\? ''\) : 'create'"/.test(pmSrc),
    'ProviderEditor 未加 :key（编辑→新建会残留旧表单值）',
  );
});

check('供应商标题/地址超长省略号截断（不换行堆叠挤高标题区）', () => {
  assert.ok(
    /\.d-title\s+h2\s*\{[^}]*text-overflow\s*:\s*ellipsis[^}]*\}/s.test(pmSrc),
    '.d-title h2 未加 ellipsis 截断',
  );
  assert.ok(
    /\.d-title\s+\.sub\s*\{[^}]*flex-wrap\s*:\s*nowrap[^}]*\}/s.test(pmSrc),
    '.d-title .sub 未改 nowrap（地址/备注仍换行堆叠）',
  );
});

// 模型行窄容器换行：.mid（模型名）不再被 auto 操作列压到 0，独占一行可读。
check('模型行窄容器下模型名独占一行（.mid flex-basis 100%，操作项换行）', () => {
  assert.ok(
    /@container\s*\(\s*max-width\s*:\s*460px\s*\)[\s\S]*?\.mrow\s+\.mid\s*\{[\s\S]*?flex\s*:\s*1\s+1\s+100%/.test(mlSrc),
    'ProviderModelList 未在窄容器下让 .mid 独占一行（模型名仍会被压到 0）',
  );
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
