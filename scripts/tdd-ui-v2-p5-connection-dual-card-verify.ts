// tdd-ui-v2-p5-connection-dual-card-verify.ts
// UI-V2 round-001 点 P5「连接页左右双卡视口等高占位 + 独立滚动 + 浮层防裁切」契约脚本
//（用例正本 = 点指令测试用例清单 P5-T1~T16；视觉基准 =
// docs/prototypes/ui-five-points-2026-11-29/option-a-zcode-native-v2.html 连接页
// conn-grid / conn-list-card / conn-detail / conn-models-body / conn-form-body /
// win-pop 六区）。真窗四视口（1600×1000 / 1280×800 / 1280×720 / 1024×580）几何由
// P9 CDP 收口，本脚本钉源码级布局契约（高度链 token / 内部滚动 / 滚底保位 / 浮层防裁切）。
//
// 覆盖：
//   · P5-T1  外层零滚动条 + 双卡等高（is-conn-layout 全高弹性链 + grid stretch）
//   · P5-T2  左列表内部滚动、头部固定（plist-items 内滚 + pitem 不收缩）
//   · P5-T3  右详情态内部滚动、头表尾固定（mscroll 内滚 + d-head/card-head/pm-foot 不缩）
//   · P5-T4  表单态内部滚动、底部按钮常驻（pform 内滚 + frow flex:none + border-top）
//   · P5-T5  上下文窗口浮层应用/清除后徽标即时更新（set-window 链 + 徽标双态绑定）
//   · P5-T6  0~3 个供应商左卡不塌缩（plist height:100% 链，非 auto）
//   · P5-T7  高度链零写死 px/vh 高度（缩放不溢出的静态不变量）
//   · P5-T8  极窄容器单列降级（@container 460px 断点保留 + grid 单列）
//   · P5-T9  底行浮层自动上翻（230px 阈值 + 视口内夹紧）
//   · P5-T10 查询模型下拉不被裁切（.dd z-index/max-height + .card overflow:visible）
//   · P5-T11 滚动模型列表浮层自动收起（.mscroll scroll 监听 + 卸载清理）
//   · P5-T12 缩放窗口浮层自动收起（window resize 监听 + 卸载清理）
//   · P5-T13 切换供应商左列表保位（selectProvider 不碰 scrollTop）
//   · P5-T14 新建供应商保存后左列表滚底（nextTick + scrollHeight，仅创建路径）
//   · P5-T15 新增模型后右列表滚底（同供应商 len 增长守卫 + nextTick）
//   · P5-T16 删除/测试模型保位（删除路径与行内测试零 scrollTop 触达）
// 运行：npx tsx scripts/tdd-ui-v2-p5-connection-dual-card-verify.ts
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const repoRoot = join(__dirname, '..');
const read = (rel: string): string => readFileSync(join(repoRoot, rel), 'utf8').replace(/\r\n/g, '\n');

const pm = read('src/renderer/components/providers/ProviderManager.vue');
const pe = read('src/renderer/components/providers/ProviderEditor.vue');
const pml = read('src/renderer/components/providers/ProviderModelList.vue');
const pmp = read('src/renderer/components/providers/ProviderModelPicker.vue');
const cp = read('src/renderer/pages/ConfigPage.vue');

const pmTpl = pm.slice(pm.indexOf('<template>'), pm.indexOf('<style'));
const pmStyle = pm.slice(pm.indexOf('<style'));
const peTpl = pe.slice(pe.indexOf('<template>'), pe.indexOf('<style'));
const peStyle = pe.slice(pe.indexOf('<style'));
const pmlTpl = pml.slice(pml.indexOf('<template>'), pml.indexOf('<style'));
const pmlStyle = pml.slice(pml.indexOf('<style'));
const pmpStyle = pmp.slice(pmp.indexOf('<style'));

let pass = 0;
let fail = 0;
function check(name: string, fn: () => void): void {
  try { fn(); pass++; console.log(`  ✅ ${name}`); }
  catch (e) { fail++; console.log(`  ❌ ${name} — ${e instanceof Error ? e.message : String(e)}`); }
}

/** 提取「选择器 { 声明区 }」首个扁平块（Vue scoped 样式无嵌套）。
 *  行首锚定（仅允许换行+缩进前缀）：排除窄容器断点块内「.pm .plist」等后代复合选择器
 *  的文本前缀误命中（容器块在源码序上先于基础块，宽松匹配会取到降级块）。 */
function cssBlock(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = css.match(new RegExp(`(?:^|\\n)\\s*(${escaped})\\s*\\{([^}]*)\\}`));
  assert.ok(m, `缺样式块 ${selector} { … }`);
  return m[2] ?? '';
}

/** 截取指定函数体（定义行 → 下一个顶层 function / </script>），形态同 context-window 脚本。 */
function functionBody(src: string, name: string): string {
  const idx = src.search(new RegExp(`(?:async )?function ${name}\\b`));
  assert.ok(idx >= 0, `缺函数 ${name}`);
  const rest = src.slice(idx);
  const next = rest.slice(1).search(/\n(?:async )?function \w|<\/script>/);
  return next === -1 ? rest : rest.slice(0, next + 1);
}

/** 截取 @container 块（起点 → 下一个顶层 @media / 文件尾），供内部子选择器断言。 */
function containerBlock(css: string): string {
  const start = css.indexOf('@container');
  assert.ok(start >= 0, '缺 @container 断点块');
  const rest = css.slice(start);
  const next = rest.slice(1).search(/@media|@container|<\/style>/);
  return next === -1 ? rest : rest.slice(0, next + 1);
}

function requireDecl(block: string, decl: RegExp, what: string): void {
  assert.ok(decl.test(block), `${what} 缺声明（期望 /${decl.source}/）`);
}

console.log('\n=== P5-T1 连接页外层零滚动条且左右双卡等高（全高弹性链） ===');
check('P5-T1a ConfigPage 壳就位（P4 前置）：__scroll.is-conn-layout overflow:hidden + 列/面板 min-height:0（本点零改动 ConfigPage）', () => {
  requireDecl(cssBlock(cp, '.settings-frame__scroll.is-conn-layout'), /overflow:\s*hidden/, '__scroll.is-conn-layout');
  requireDecl(cssBlock(cp, '.settings-col.is-conn-layout'), /min-height:\s*0/, '.settings-col.is-conn-layout');
  const wb = cssBlock(cp, '.wb-connection');
  requireDecl(wb, /min-height:\s*0/, '.wb-connection');
  requireDecl(wb, /container-type:\s*inline-size/, '.wb-connection（窄容器锚点）');
});
check('P5-T1b .pm 改 grid 双卡（clamp 列 + minmax(0,1fr)）+ flex:1/height:100%/min-height:0/stretch 等高占位', () => {
  const blk = cssBlock(pmStyle, '.pm');
  requireDecl(blk, /display:\s*grid/, '.pm');
  assert.ok(/grid-template-columns:\s*clamp\(188px,\s*26%,\s*248px\)\s*minmax\(0,\s*1fr\)/.test(blk), '.pm 列定义漂移（须 clamp(188px,26%,248px) minmax(0,1fr)）');
  requireDecl(blk, /gap:\s*clamp\(12px,\s*1\.6vw,\s*16px\)/, '.pm 双卡间距');
  requireDecl(blk, /flex:\s*1/, '.pm（wb-connection 列内撑满）');
  requireDecl(blk, /height:\s*100%/, '.pm');
  requireDecl(blk, /min-height:\s*0/, '.pm');
  requireDecl(blk, /align-items:\s*stretch/, '.pm 双卡等高');
});
check('P5-T1c 左卡 .plist 与右卡 .pdetail/.card 均挂 height:100% + min-height:0（等高齐平的占位链）', () => {
  const plist = cssBlock(pmStyle, '.plist');
  requireDecl(plist, /height:\s*100%/, '.plist');
  requireDecl(plist, /min-height:\s*0/, '.plist');
  const pdetail = cssBlock(pmStyle, '.pdetail');
  requireDecl(pdetail, /height:\s*100%/, '.pdetail');
  requireDecl(pdetail, /min-height:\s*0/, '.pdetail');
  const card = cssBlock(pmStyle, '.card');
  requireDecl(card, /height:\s*100%/, '.card');
  requireDecl(card, /min-height:\s*0/, '.card');
});

console.log('\n=== P5-T2 左列表内部滚动、头部固定 ===');
check('P5-T2a .plist-head flex:none（含「选择供应商」+ 数量 + ＋ 新建供应商），列表体 ref=plistItemsRef', () => {
  requireDecl(cssBlock(pmStyle, '.plist-head'), /flex:\s*none/, '.plist-head');
  assert.ok(pmTpl.includes('选择供应商'), '左卡头部缺「选择供应商」文案（原型 conn-list-card__meta）');
  assert.ok(pmTpl.includes('新建供应商'), '左卡头部缺「新建供应商」按钮文案');
  assert.ok(/ref="plistItemsRef"[^>]*class="plist-items"|class="plist-items"[^>]*ref="plistItemsRef"/.test(pmTpl), '.plist-items 缺 ref="plistItemsRef"');
});
check('P5-T2b .plist-items 仅列表区内部滚动（flex:1 + min-height:0 + overflow-y:auto + overflow-x:hidden）', () => {
  const blk = cssBlock(pmStyle, '.plist-items');
  requireDecl(blk, /flex:\s*1/, '.plist-items');
  requireDecl(blk, /min-height:\s*0/, '.plist-items');
  requireDecl(blk, /overflow-y:\s*auto/, '.plist-items');
  requireDecl(blk, /overflow-x:\s*hidden/, '.plist-items');
});
check('P5-T2c 子项 flex-shrink:0（不因列挤压塌缩）', () => {
  requireDecl(cssBlock(pmStyle, '.pitem'), /flex-shrink:\s*0/, '.pitem');
});

console.log('\n=== P5-T3 右详情态内部滚动、头/表头/尾固定 ===');
check('P5-T3a .d-head / .card-head（模型表头）/ .pm-foot 均 flex:none（详情态三段固定）', () => {
  requireDecl(cssBlock(pmStyle, '.d-head'), /flex:\s*none/, '.d-head');
  requireDecl(cssBlock(pmStyle, '.card-head'), /flex:\s*none/, '.card-head');
  requireDecl(cssBlock(pmStyle, '.pm-foot'), /flex:\s*none/, '.pm-foot');
});
check('P5-T3b .mscroll 仅模型列表内部滚动（flex:1 + min-height:0 + overflow-y:auto + overflow-x:hidden）', () => {
  const blk = cssBlock(pmStyle, '.mscroll');
  requireDecl(blk, /flex:\s*1/, '.mscroll');
  requireDecl(blk, /min-height:\s*0/, '.mscroll');
  requireDecl(blk, /overflow-y:\s*auto/, '.mscroll');
  requireDecl(blk, /overflow-x:\s*hidden/, '.mscroll');
});
check('P5-T3c .card overflow:visible（防 ProviderModelPicker 下拉被裁切）+ 顶/底块显式圆角', () => {
  const card = cssBlock(pmStyle, '.card');
  requireDecl(card, /overflow:\s*visible/, '.card');
  assert.ok(/border-radius:\s*var\(--radius-md\)/.test(card), '.card 缺整卡圆角（独立双卡形态）');
  assert.ok(/border-radius:\s*var\(--radius-md\)\s+var\(--radius-md\)\s+0\s+0/.test(cssBlock(pmStyle, '.d-head')), '.d-head 缺顶圆角（overflow:visible 后须显式补）');
  assert.ok(/border-radius:\s*0\s+0\s+var\(--radius-md\)\s+var\(--radius-md\)/.test(cssBlock(pmStyle, '.pm-foot')), '.pm-foot 缺底圆角');
});
check('P5-T3d 空态卡片 .pempty 亦 height:100% + min-height:0 + 垂直居中（0 供应商不塌缩）', () => {
  const blk = cssBlock(pmStyle, '.pempty');
  requireDecl(blk, /height:\s*100%/, '.pempty');
  requireDecl(blk, /min-height:\s*0/, '.pempty');
  requireDecl(blk, /justify-content:\s*center/, '.pempty');
  assert.ok(/class="card pempty"|'card',\s*'pempty'|\['card',\s*'pempty'\]/.test(pmTpl), '空态卡未挂 pempty 类');
});

console.log('\n=== P5-T4 表单态内部滚动、底部按钮常驻 ===');
check('P5-T4a .pform 表单主体内部滚动（flex:1 + min-height:0 + overflow-y:auto）', () => {
  const blk = cssBlock(peStyle, '.pform');
  requireDecl(blk, /flex:\s*1/, '.pform');
  requireDecl(blk, /min-height:\s*0/, '.pform');
  requireDecl(blk, /overflow-y:\s*auto/, '.pform');
});
check('P5-T4b 底部按钮栏 .frow flex:none + border-top（保存/取消常驻不随表单卷走）', () => {
  const blk = cssBlock(peStyle, '.frow');
  requireDecl(blk, /flex:\s*none/, '.frow');
  requireDecl(blk, /border-top:\s*1px solid var\(--color-border\)/, '.frow');
});
check('P5-T4c 表单 submit 语义保留（.frow 仍处 <form> 内，Enter 提交不回归）', () => {
  const formStart = peTpl.indexOf('<form');
  const formEnd = peTpl.indexOf('</form>');
  assert.ok(formStart >= 0 && formEnd > formStart, 'ProviderEditor 缺 <form> 包裹');
  const form = peTpl.slice(formStart, formEnd);
  assert.ok(/@submit\.prevent="submit"/.test(peTpl.slice(formStart, peTpl.indexOf('>', formStart)) + '>'), 'form 缺 @submit.prevent');
  assert.ok(form.includes('class="frow"') || form.includes("'frow'"), '.frow 被移出 <form>（submit 按钮将失去表单语义）');
  assert.ok(form.includes('保存'), '表单缺保存按钮');
});

console.log('\n=== P5-T5 上下文窗口浮层应用/清除后徽标即时更新 ===');
check('P5-T5 set-window 链在位：applyWinPreset→winDraft 绑定→saveWinPop emit→Manager persistModels 落库→徽标双态绑定', () => {
  assert.ok(/function applyWinPreset/.test(pml), '缺 applyWinPreset（预设值/清除回填）');
  assert.ok(/:value="winDraft"/.test(pml), '浮层输入缺 winDraft 绑定（应用预设不回显）');
  assert.ok(/emit\('set-window', m, raw\)/.test(pml), 'saveWinPop 缺 emit(\'set-window\')');
  assert.ok(/@set-window="handleModelWindowSet"/.test(pm), 'Manager 缺 @set-window 接线');
  const body = functionBody(pm, 'handleModelWindowSet');
  assert.ok(/persistModels\(/.test(body), 'handleModelWindowSet 未走 persistModels 串行链（落库断链）');
  assert.ok(/:class="\['win-badge', windowOf\(m\) != null \? 'set' : 'unset'/.test(pml), '徽标缺 set/unset 双态绑定（落库后不即时更新）');
});

console.log('\n=== P5-T6 0~3 个供应商左卡不塌缩 ===');
check('P5-T6 .plist 基础态为 height:100% 占位（非 auto/非 content 塌缩），仅窄容器断点内允许 height:auto 降级', () => {
  const plist = cssBlock(pmStyle, '.plist');
  requireDecl(plist, /height:\s*100%/, '.plist');
  assert.ok(!/height:\s*auto/.test(plist), '.plist 基础态不得 height:auto（0 供应商时塌缩断层）');
  const items = cssBlock(pmStyle, '.plist-items');
  requireDecl(items, /flex:\s*1/, '.plist-items（空列表也占满剩余高度）');
});

console.log('\n=== P5-T7 高度链零写死 px/vh（缩放不溢出的静态不变量） ===');
check('P5-T7 .pm/.plist/.pdetail/.card/.mscroll/.plist-items 高度声明只允许 %/auto/flex/min-height:0，零 px/vh 字面', () => {
  const selectors = ['.pm', '.plist', '.pdetail', '.card', '.mscroll', '.plist-items'] as const;
  for (const sel of selectors) {
    const blk = cssBlock(pmStyle, sel);
    const bad = blk.match(/(min-height|height):\s*\d+(?:\.\d+)?(?:px|vh|rem)/);
    assert.ok(!bad, `${sel} 高度链出现写死尺寸「${bad?.[0]}」（放大/压矮即溢出）`);
  }
});

console.log('\n=== P5-T8 极窄容器单列降级 ===');
check('P5-T8 @container(max-width:460px) 断点保留：.pm 折 grid 单列 + 整体纵向滚动 + .pm .plist width:100%', () => {
  const blk = containerBlock(pmStyle);
  assert.ok(/@container\s*\(\s*max-width\s*:\s*460px\s*\)/.test(blk), '断点值漂移（须保留 460px）');
  assert.ok(/\.pm\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)[^}]*\}/.test(blk), '窄容器 .pm 未折单列');
  assert.ok(/\.pm\s*\{[^}]*overflow-y:\s*auto[^}]*\}/.test(blk), '窄容器 .pm 未整体纵向滚动');
  assert.ok(/\.pm\s+\.plist\s*\{[^}]*width:\s*100%/.test(blk), '窄容器 .pm .plist 未全宽');
  assert.ok(/\.pm\s+\.plist-items\s*\{[^}]*max-height:[^}]*\}/.test(blk), '窄容器 .plist-items 缺 max-height 界（列表撑爆堆叠视口）');
});

console.log('\n=== P5-T9 底行浮层自动上翻避让 ===');
check('P5-T9a .pop Teleport 到 body + position:fixed + z-index:260（逃出一切卡片裁剪层）', () => {
  assert.ok(/<Teleport to="body">[\s\S]*?:class="\['pop'[\s\S]*?<\/Teleport>/.test(pmlTpl), '.pop 未置于 <Teleport to="body">');
  const pop = cssBlock(pmlStyle, '.pop');
  requireDecl(pop, /position:\s*fixed/, '.pop');
  requireDecl(pop, /z-index:\s*260/, '.pop');
});
check('P5-T9b positionWinPop 按触发钮 getBoundingClientRect 定位 + 底部剩余 <230px 上翻 + 视口内夹紧', () => {
  const body = functionBody(pml, 'positionWinPop');
  assert.ok(/getBoundingClientRect\(\)/.test(body), '缺触发钮 getBoundingClientRect()（fixed 定位无锚不可用）');
  assert.ok(/230/.test(body), '缺 230px 底部剩余阈值（底行浮层不上翻）');
  assert.ok(/window\.innerHeight/.test(body), '缺视口底夹紧');
  assert.ok(/Math\.max\(/.test(body) && /Math\.min\(/.test(body), '缺 min/max 夹紧（浮层可越出视口）');
  assert.ok(/popAbove\.value\s*=\s*true/.test(body), '上翻态未置 popAbove（caret 不翻转）');
});

console.log('\n=== P5-T10 查询模型下拉不被卡片裁剪层裁切 ===');
check('P5-T10 .dd z-index:40 + max-height:min(260px,45vh) + overflow-y:auto（内滚不撑外层滚动条）', () => {
  const dd = cssBlock(pmpStyle, '.dd');
  requireDecl(dd, /z-index:\s*40/, '.dd');
  assert.ok(/max-height:\s*min\(260px,\s*45vh\)/.test(dd), '.dd 缺 max-height:min(260px,45vh)（矮视口下沿撑出外层裁剪）');
  requireDecl(dd, /overflow-y:\s*auto/, '.dd');
});

console.log('\n=== P5-T11 滚动模型列表浮层自动收起 ===');
check('P5-T11 .mscroll 滚动宿主监听 scroll 即时关闭（closest 定位 + passive + 关闭/卸载双向清理）', () => {
  assert.ok(/closest\('\.mscroll'\)/.test(pml), '浮层未绑定 .mscroll 滚动宿主');
  assert.ok(/addEventListener\('scroll',\s*onScrollHostScroll/.test(pml), '缺 scroll 自动收起监听');
  assert.ok(/removeEventListener\('scroll',\s*onScrollHostScroll/.test(pml), '缺 scroll 监听移除（泄漏/重开后双触发）');
  const unmount = pml.slice(pml.indexOf('onBeforeUnmount(() => {'));
  assert.ok(/detachScrollHost\(\)|removeEventListener\('scroll'/.test(unmount), 'onBeforeUnmount 缺 scroll 宿主清理');
});

console.log('\n=== P5-T12 缩放窗口浮层自动收起 ===');
check('P5-T12 window resize 监听收起浮层 + 卸载清理（既有 onWinResize 契约不回归）', () => {
  assert.ok(/window\.addEventListener\('resize',\s*onWinResize\)/.test(pml), '缺 window resize 监听');
  const body = functionBody(pml, 'onWinResize');
  assert.ok(/closeWinPop\(\)/.test(body), 'resize 回调未关闭浮层');
  assert.ok(/window\.removeEventListener\('resize',\s*onWinResize\)/.test(pml), '缺 resize 监听卸载清理');
});

console.log('\n=== P5-T13 切换供应商左列表保位 ===');
check('P5-T13 selectProvider 与库刷新兜底 watch 均不触达 plist scrollTop（切换不误滚顶）', () => {
  const sel = functionBody(pm, 'selectProvider');
  assert.ok(!/scrollTop/.test(sel), 'selectProvider 触达 scrollTop（切换强归零）');
  const providersWatch = pm.slice(pm.indexOf('watch(providers,'), pm.indexOf('// P5-T15/T16'));
  assert.ok(providersWatch.length > 0 && !/scrollTop/.test(providersWatch), 'providers 兜底 watch 触达 scrollTop');
});

console.log('\n=== P5-T14 新建供应商保存后左列表滚底 ===');
check('P5-T14 handleEditorSave 创建路径（!payload.id）nextTick 后 plistItemsRef 滚底呈现新项', () => {
  const body = functionBody(pm, 'handleEditorSave');
  assert.ok(/!payload\.id/.test(body), '缺创建路径守卫（编辑保存不得强滚）');
  assert.ok(/nextTick\(\)/.test(body), '创建保存后缺 nextTick（DOM 未挂新项即滚底无效）');
  assert.ok(/plistItemsRef\.value/.test(body) && /scrollHeight/.test(body), '缺 plistItemsRef 滚底（scrollTop = scrollHeight）');
});

console.log('\n=== P5-T15 新增模型后右列表滚底 ===');
check('P5-T15 模型数增长 watch：同供应商 + len 增长双守卫，nextTick 后 mscrollRef 滚底', () => {
  assert.ok(/ref="mscrollRef"/.test(pmTpl), '.mscroll 缺 ref="mscrollRef"');
  const watchIdx = pm.indexOf('watch(() => {');
  assert.ok(watchIdx >= 0, '缺模型数增长 watch');
  const body = pm.slice(watchIdx, pm.indexOf('});', watchIdx));
  assert.ok(/cur\.id !== prev\.id[\s\S]*?return|cur\.id === prev\.id/.test(body), '缺同供应商守卫（切换供应商误滚底）');
  assert.ok(/cur\.len > prev\.len/.test(body), '缺 len 增长守卫（删除/窗口改写误滚底）');
  assert.ok(/nextTick\(\)/.test(body), '缺 nextTick（新行未挂载即滚底无效）');
  assert.ok(/mscrollRef\.value/.test(body) && /scrollHeight/.test(body), '缺 mscrollRef 滚底');
});

console.log('\n=== P5-T16 删除/测试单个模型保位 ===');
check('P5-T16 handleModelRemove 与 runRowTest 均零 scrollTop 触达（不跳顶不强滚底）', () => {
  assert.ok(!/scrollTop/.test(functionBody(pm, 'handleModelRemove')), '删除模型触达 scrollTop（误滚顶/滚底）');
  assert.ok(!/scrollTop/.test(functionBody(pml, 'runRowTest')), '行内测试触达 scrollTop');
  assert.ok(!/scrollTop/.test(functionBody(pm, 'handleModelWindowSet')), '窗口改写触达 scrollTop');
});

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail > 0 ? 1 : 0);
