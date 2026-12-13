// tdd-config-core-g1-g5-verify.ts
// G 配置页核心（G1~G5）共用契约脚本 · G1 小节「CLI 检测三态/路径/重检钮迁 CLI 诊断弹窗」
//   （2026-11-30 fix-f5 D8 重钉：旧页面顶横幅断言转负钉防回潮 + 三态/路径 code/重检钮/低动效
//     正钉 cli-diag 诊断弹窗对应分支，ConfigPage.vue 弹窗节点 Teleport to body + 样式段）
// （slate-ui-completion-1108-1428 round-001 点 G1；用例正本 = docs/ui-completion/tests/G-config-core-cases.md
//   G1 节 G1-01~G1-08；行为规范 = docs/ui-completion/10-behavior-specs.md §G1；实现细节 =
//   docs/ui-completion/impl/G-config-core-impl.md §1）。
// 全部为纯 node 读文件 + 字面/正则断言，不 import Electron、不跑 DB。
//
// 覆盖（G1；2026-11-30 fix-f5 D8 重钉——P4（ui-v2）已将页面顶 CLI 横幅整体迁 CLI 诊断弹窗
//   （Teleport to body，开关单源 cliDiagModalOpen；弹窗节点+样式段均在 ConfigPage.vue），
//   旧「横幅居 wb-connection 首位」形态 HEAD 未落盘，断言面按现形态重钉）：
//   G1-01 横幅块已迁弹窗：wb-connection 降级纯包裹容器（内仅 ProviderManager，负钉）；
//         页面级不再存在任何横幅渲染块/样式选择器（负钉防回潮）；弹窗 Teleport to body /
//         开合 v-if（cliDiagModalOpen）/遮罩 @click.self 关闭 / role=dialog 形态在场（正钉）；
//         页面级 toast 列内通栏形态不动（selftest-settings-mapping 同源钉）。
//   G1-02 （CDP 面）其他 7 tab 激活/深链 ?tab= 直达时弹窗不可见——落点 scripts/cdp-layout-e2e.mjs
//         配置页组（本组 CDP 挂载点），本脚本只钉其挂载接线存在（静态半边）。
//   G1-03 三态呈现重钉弹窗语义色文本态：检测中=muted / 已安装=ok / 未检测到=warn（图标化形态随
//         弹窗改版退役——弹窗三态为纯文本+语义色，无 SVG 图标；✅/⚠️ emoji 字面全文件归零
//         负断言继续承担防回潮）；低动效半边=弹窗样式段零 animation 声明（迁移零新增动效）。
//   G1-04 三态文案逐字保留 + 安装命令/路径 <code class="cli-diag__mono"> 包裹（括号留在文本流）。
//   G1-05 路径 mono 渲染（ui-monospace 系）+ 弹窗形态改换行不截断（word-break: break-all）
//         + :title 全路径绑定随迁。
//   G1-06 「重新检测」钮（弹窗 cli-diag__redetect）：:disabled="store.detectingCli" 防重入 +
//         @click=reDetectCli（守卫 + 直调既有 store.detectCli()，无 showToast 包装=成功零 toast）
//         + 失败走既有 store.error 页级 toast 通道（钉通道在场）。
//   G1-07 低动效兜底：ConfigPage 全部 infinite 动画选择器均有 prefers-reduced-motion 停转覆盖
//         （assertReducedMotionCoverage 同源语义，本文件级；banner spin 退役后义务面不减）。
//   G1-08 检测状态源与进页时机不变（保全钉，转写即绿属预期）：config-store detectCli 形态不重写
//         （detectingCli 置位/error 置 null/finally 复位/error 兜底）；performInit 链内
//         await store.detectCli() 保持；store.detectingCli/cliStatus 消费点仅横幅分支。
//
// G2 小节（点 G2，2026-11-09 增；用例正本 = 同卷 G2 节 G2-01~G2-08；实现细节 = impl §2）：
//   G2-01 色板卡原生 button[type=button] + :aria-pressed 与选中态同源 + 点击仍 emit select
//         （负断言：不再有 div 形态 palette-card；aria-pressed 不得写死恒值）。
//   G2-02 swatch 四格=bg/panel/panelSoft/accent 依次绑定（负断言：text/textMuted 格消失）；
//         数据半边（行为组）：THEME_PALETTES 每套四键均非空 string（转写即绿属预期）。
//   G2-03 名称行条件徽章：默认板「默认」muted / 暗板「暗色」accent，两条件独立 v-if 可并存；
//         徽章三块样式在场且全 token（无硬编码 hex）。
//   G2-04 CDP 挂载半边：cdp-layout-e2e.mjs 存在 runG2Scenario 定义与 main 流程挂载（静态钉）。
//   G2-05 focus-visible 焦点环：outline 形态 + var(--color-accent) + outline-offset，块内零硬编码 hex。
//   G2-06 active 态 accent 描边 + auto-fill 网格保持（保全钉，转写即绿属预期）。
//   G2-07 12 套自动渲染：数据面 length===12（与 A1 selftest-settings-mapping #43 同源一致）；
//         模板 v-for 遍历（负断言：组件文件零色板 id 字面=无手工写死卡；「当前·本方案」「当前使用」
//         类自注徽章字面归零）。
//   G2-08 切换即时生效链路不变（保全钉）：ConfigPage 绑定形态保持；handleThemeSelect→applyTheme
//         链不重写；组件内不自建选中态（script 仅 defineProps.selectedId 一处引用）。
//   附：A1 一致性核对——默认板 id=inkstone、首位=inkstone、isDark 白名单仅 terminal-pro、
//         默认板恰 1 套（徽章语义良定义），与 selftest-settings-mapping L1298-1301 四钉对齐。
//
// G4 小节（点 G4）：失焦既有通道保全三钉（G4-03④ 端口零 toast / G4-06a @blur 双接线各恰一 /
//   G4-06b 端口 type=number min/max 与 Host placeholder 逐字）。
// 【2026-11-29 裁定】onWaEnter（网页访问 Enter 失焦/IME 守卫/去重）为 slate-ui 线既有未实现特性
//   （HEAD 全树 0 命中），断言面裁剪；特性立项后按 docs/ui-completion §G4 重钉。
//   裁剪段 = round-001 F5/D9 共 11 条 check：G4-01×2（端口/Host Enter 接线 + preventDefault/blur）、
//   G4-02、G4-03①②、G4-04a/b、G4-05a/b、G4-06c、G4 附 CDP 挂载（runG4Scenario 静态钉——该函数
//   留在 cdp-layout-e2e.mjs 未挂载，不在本脚本文件圈，不动）。
//
// 运行：npx tsx scripts/tdd-config-core-g1-g5-verify.ts（已登记 scripts/selftest-static-list.txt 尾部
//   ＋ tsconfig.tdd.json include 类型闸门）。G2 数据半边 import shared/constants（纯数据，无
//   Electron 依赖；tdd-tokens-inkstone-verify.ts 同型先例），其余仍为纯 node 读文件＋字面/正则断言。

import { strict as assert } from 'node:assert';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_THEME_PALETTE_ID, FONT_SCALE_SIZES, THEME_PALETTES } from '../src/shared/constants';
// pinia 行为面（G1-09b）走顶部静态 import——tsx 下动态 import('pinia') 可能解析到独立模块实例，
// setActivePinia 对 store 所在实例不生效（先例 tdd-a4-bg-subagent-frontend-verify.ts 头注同款坑）。
import { createPinia, setActivePinia } from 'pinia';
// config-store 同走顶部静态 import（tsx ESM 动态 import 实例分裂规避——先例 tdd-a4 同款坑）。
import { useConfigStore } from '../src/renderer/stores/config-store';
// IR1-P3-06（Round 1 P3）：可编辑字段清单断言改为运行态 import——源码文本 includes 对注释掉的
// 字段行照样命中，必须直接读数组成员才能防注释欺骗。
import { CONFIG_PERSISTED_FIELDS } from '../src/shared/config-editable-fields';

const repoRoot = join(__dirname, '..');
// 读取统一折叠 CRLF→LF：G1 含跨行模板块与 CSS 块切片断言，折叠后对行尾不敏感。
const read = (rel: string): string => readFileSync(join(repoRoot, rel), 'utf8').replace(/\r\n/g, '\n');

const cp = read('src/renderer/pages/ConfigPage.vue');
const configStore = read('src/renderer/stores/config-store.ts');
const staticList = read('scripts/selftest-static-list.txt');
const tsconfigTdd = read('tsconfig.tdd.json');
const cdpLayout = read('scripts/cdp-layout-e2e.mjs');
// P4（ui-v2 round-001）同步读取面：横向 Tab 栏撤除后，tab 导航语义落点迁侧栏 ZCode 分组导航
//（AppSidebar.vue）；设置子页白名单/解析单源迁 use-settings-nav-bridge.ts。
const sidebarFile = read('src/renderer/components/layout/AppSidebar.vue');
const settingsBridgeFile = read('src/renderer/composables/use-settings-nav-bridge.ts');
// G2：ThemeSelector 组件三切片（script/template/style，折叠 CRLF 后按字面与正则断言）。
const tsFile = read('src/renderer/components/config/ThemeSelector.vue');
const tsScript = tsFile.slice(0, tsFile.indexOf('<template>'));
const tsTemplate = tsFile.slice(tsFile.indexOf('<template>'), tsFile.lastIndexOf('</template>'));
const tsStyle = tsFile.slice(tsFile.indexOf('<style'));

const tplStart = cp.indexOf('<template>');
const template = cp.slice(tplStart, cp.lastIndexOf('</template>'));
const style = cp.slice(cp.indexOf('<style'));

// wb-connection 切片：自容器开标签起到 ProviderManager 挂载点止。
// 2026-11-30 fix-f5 D8 重钉：P4（ui-v2）起页面顶横幅整体迁 CLI 诊断弹窗，wb-connection 降级纯
// 包裹容器（内仅 ProviderManager），切片锚随实形改取容器开标签（原 v-show+class 复合锚已失效）。
const wbOpen = template.indexOf('<div class="wb-connection">');
const pmIdx = template.indexOf('<ProviderManager />');

// CLI 诊断弹窗切片（fix-f5 D8 正钉落点）：开合 v-if 起至所属 </Teleport> 止；CLI 三态节取首个
// <section class="cli-diag__section">（存储/诊断两节带 v-if 前缀，开标签字面可区分）；样式段取
// .cli-diag-mask { 起至 .cli-diag__redetect:focus-visible { 规则闭合（弹窗样式组连续段）。
const cliModalAt = template.indexOf('<div v-if="cliDiagModalOpen"');
const cliModal = cliModalAt === -1 ? '' : template.slice(cliModalAt, template.indexOf('</Teleport>', cliModalAt));
const cliSectionAt = cliModal.indexOf('<section class="cli-diag__section">');
const cliDiagCliSection = cliSectionAt === -1 ? '' : cliModal.slice(cliSectionAt, cliModal.indexOf('</section>', cliSectionAt));
const cliDiagStyle = (() => {
  const start = style.indexOf('.cli-diag-mask {');
  if (start === -1) return '';
  const fv = style.indexOf('.cli-diag__redetect:focus-visible {', start);
  return fv === -1 ? '' : style.slice(start, style.indexOf('}', fv) + 1);
})();

function countOccurrences(haystack: string, needle: string): number {
  let n = 0;
  let i = haystack.indexOf(needle);
  while (i > -1) { n += 1; i = haystack.indexOf(needle, i + needle.length); }
  return n;
}

// CSS 单层规则块切片：自选择器起至首个 `}`（本文件样式无嵌套）。
function cssBlock(src: string, selector: string): string {
  const start = src.indexOf(selector);
  assert.ok(start !== -1, `未找到样式选择器 ${selector}`);
  return src.slice(start, src.indexOf('}', start));
}

let pass = 0;
let fail = 0;
// round-004 G1：check 串行 promise 链——async check（G1-09b/c pinia 行为面）完成后再跑下一
// 个 check，末尾 process.exit 前全链已收敛（防 async 检查被同步 exit 截断假绿/假红）。
let checkChain: Promise<void> = Promise.resolve();
function check(name: string, fn: () => void | Promise<void>): void {
  checkChain = checkChain.then(async () => {
    try {
      await fn();
      pass += 1;
      console.log(`  ✅ ${name}`);
    } catch (e) {
      fail += 1;
      console.log(`  ❌ ${name} — ${e instanceof Error ? e.message : String(e)}`);
    }
  });
}

console.log('\n=== G 配置页核心契约（G1 小节）===\n');

console.log('── G1-01 横幅块已迁 CLI 诊断弹窗（旧页面顶横幅负钉防回潮）──');
// P4（ui-v2 round-001）同步：连接面板升级为 tabpanel（role/aria 前缀），内部保留 wb-connection
// 复合面板容器 + 页头；本钉改锚「连接页三锚有序」（panel < wb-connection < ProviderManager）。
check('G1-01a 连接面板容器（conn-panel tabpanel）+ wb-connection + ProviderManager 挂载点有序在场（切片锚有效）', () => {
  const panelIdx = template.indexOf('<div v-show="activeTab === \'connection\'" role="tabpanel"');
  const wbIdx = template.indexOf('<div class="wb-connection">');
  assert.ok(panelIdx !== -1, '连接面板（conn-panel tabpanel）开标签未找到');
  assert.ok(wbIdx !== -1, 'wb-connection 容器开标签未找到');
  assert.ok(pmIdx !== -1, '<ProviderManager /> 挂载点未找到');
  assert.ok(panelIdx < wbIdx && wbIdx < pmIdx, '连接页三锚次序漂移（须 panel < wb-connection < ProviderManager）');
});
check('G1-01b 横幅块已整体迁 CLI 诊断弹窗（负钉：wb-connection 切片零横幅残留）+ 弹窗 Teleport to body/开合 v-if/遮罩自点关闭/dialog 形态在场', () => {
  const slice = template.slice(wbOpen, pmIdx);
  assert.ok(!slice.includes('banner--'), 'wb-connection 切片内横幅残留（防回潮）');
  assert.ok(!slice.includes('store.detectingCli'), 'wb-connection 切片内 CLI 检测态残留（应只在弹窗内）');
  assert.ok(cliModalAt !== -1, 'CLI 诊断弹窗开合 v-if（cliDiagModalOpen）未找到');
  const tpOpen = template.lastIndexOf('<Teleport', cliModalAt);
  assert.ok(tpOpen !== -1 && /^<Teleport to="body">/.test(template.slice(tpOpen)), '弹窗宿主非 Teleport to body');
  assert.ok(cliModal.includes('<div v-if="cliDiagModalOpen" class="cli-diag-mask" @click.self="closeCliDiag">'), '弹窗遮罩/开合 v-if/自点关闭形态漂移');
  assert.ok(cliModal.includes('<div class="cli-diag" role="dialog" aria-modal="true" aria-label="CLI 与数据存储目录">'), '弹窗 dialog 形态漂移');
});
check('G1-01c wb-connection 降级纯包裹容器：开标签到 ProviderManager 之间仅空白/注释（负钉：无横幅等其它子元素）', () => {
  const head = template.slice(template.indexOf('>', wbOpen) + 1, pmIdx);
  const stripped = head.replace(/<!--[\s\S]*?-->/g, '').trim();
  assert.strictEqual(stripped, '', `wb-connection 内出现其它子元素：${JSON.stringify(stripped.slice(0, 80))}`);
});
check('G1-01d 页面级顶部（page-head 后至 tabs-row 前）不再存在横幅渲染块', () => {
  const pageLevel = template.slice(0, wbOpen);
  assert.ok(!pageLevel.includes('class="banner'), 'wb-connection 之前仍有横幅渲染块（未移位或残留副本）');
  const afterPanel = template.slice(template.indexOf('<ProviderManager />') + '<ProviderManager />'.length);
  assert.ok(!afterPanel.includes('class="banner'), 'wb-connection 之后仍有横幅渲染块（残留副本）');
});
check('G1-01e 三态 class 重钉弹窗（负钉：banner banner--in-panel 全文件归零）+ cli-diag__val muted/ok/warn 三态语义 class 在场', () => {
  assert.ok(!cp.includes('banner banner--in-panel'), '旧横幅三态 class 形态残留（防回潮）');
  assert.ok(cliDiagCliSection.includes('class="cli-diag__val cli-diag__val--muted"'), '检测中态 class（cli-diag__val--muted）漂移');
  assert.ok(cliDiagCliSection.includes('class="cli-diag__val cli-diag__val--ok"'), '已安装态 class（cli-diag__val--ok）漂移');
  assert.ok(cliDiagCliSection.includes('class="cli-diag__val cli-diag__val--warn"'), '未检测到态 class（cli-diag__val--warn）漂移');
});
// P4（ui-v2 round-001）同步：CLI 横幅三态随页面顶横幅撤除整体迁 CLI 诊断弹窗（Teleport to
// body）——成功态配色与页面级共宽组两钉随迁重锚（弹窗成功态 accent 配色 + toast 列内通栏）。
check('G1-01f CLI 状态成功态配色口径不变（accent 系三件；P4 起落位 cli-diag 弹窗 ok 态）', () => {
  const blk = cssBlock(style, '.cli-diag__val--ok {');
  assert.ok(blk.includes('color: var(--color-success-strong);'), '成功态文字色漂移（须 success-strong）');
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(blk), '成功态块内硬编码色值');
});
check('G1-01g 页内提示条 toast 列内通栏（P4 起共宽组由 .settings-col 居中承担）', () => {
  const blk = cssBlock(style, '.toast {');
  assert.ok(blk.includes('width: 100%;') && blk.includes('flex: none;'), 'toast 列内通栏形态漂移');
  assert.ok(/\.settings-col\s*\{[^}]*margin:\s*0 auto;[^}]*\}/s.test(style), '.settings-col 居中锚丢失');
});
check('G1-01h 旧横幅样式段归零（负钉：style 内零 .banner 选择器）+ 弹窗遮罩样式在场（cli-diag-mask fixed 全屏定位）', () => {
  assert.strictEqual(countOccurrences(style, '.banner'), 0, `旧横幅样式选择器残留 ${countOccurrences(style, '.banner')} 处`);
  const blk = cssBlock(style, '.cli-diag-mask {');
  assert.ok(blk.includes('position: fixed;') && blk.includes('z-index: 900;'), '弹窗遮罩 fixed 全屏定位形态漂移');
});

console.log('\n── G1-02 CDP 挂载接线（运行时断言落点 cdp-layout-e2e.mjs 配置页组）──');
check('G1-02 cdp-layout-e2e.mjs 配置页组在场（G 组 runner 已挂入 main 流程）', () => {
  assert.ok(/runG(?:1|Group)?Scenarios?\s*\(/.test(cdpLayout), 'cdp-layout-e2e.mjs 缺 G 组 runner 定义/挂载');
});

console.log('\n── G1-03 三态呈现（重钉弹窗语义色文本态；emoji 归零）──');
check('G1-03a 检测中分支=弹窗 muted 文本态（v-if=detectingCli + cli-diag__val--muted + 逐字文案；图标化形态随弹窗改版退役，emoji 归零负断言由 G1-03d 继续承担）', () => {
  assert.ok(
    cliDiagCliSection.includes('<div v-if="store.detectingCli" class="cli-diag__val cli-diag__val--muted">正在检测 Claude Code CLI...</div>'),
    '检测中分支（muted 文本态）形态/文案漂移',
  );
});
check('G1-03b 已安装分支=弹窗 ok 语义色文本态（v-else-if=installed + cli-diag__val--ok + 版本文案骨架）', () => {
  const okAt = cliDiagCliSection.indexOf('v-else-if="store.cliStatus?.installed"');
  assert.ok(okAt !== -1, '弹窗内缺已安装分支');
  const branch = cliDiagCliSection.slice(okAt, cliDiagCliSection.indexOf('</div>', okAt));
  assert.ok(branch.includes('class="cli-diag__val cli-diag__val--ok"'), '已安装态 ok 语义 class 漂移');
  assert.ok(branch.includes('Claude Code CLI 已安装 — {{ store.cliStatus.version }}'), '已安装文案骨架漂移');
});
check('G1-03c 未检测到分支=弹窗 warn 语义色文本态（v-else + cli-diag__val--warn + 安装指引文案）', () => {
  const warnAt = cliDiagCliSection.indexOf('<div v-else class="cli-diag__val cli-diag__val--warn">');
  assert.ok(warnAt !== -1, '弹窗内缺未检测到分支');
  const branch = cliDiagCliSection.slice(warnAt, cliDiagCliSection.indexOf('</div>', warnAt));
  assert.ok(branch.includes('未检测到 Claude Code CLI。请先安装：'), '未检测到文案漂移');
});
check('G1-03d ✅/⚠️ emoji 字面全文件归零（负断言）', () => {
  assert.strictEqual(countOccurrences(cp, '✅'), 0, '✅ emoji 残留');
  assert.strictEqual(countOccurrences(cp, '⚠️'), 0, '⚠️ emoji 残留');
});
check('G1-03e 低动效重钉弹窗半边（负钉：banner__spin 旋转形态全文件归零）+ 弹窗样式段零 animation 声明（迁移零新增动效）', () => {
  assert.ok(!cp.includes('banner__spin'), '旧 banner__spin 旋转形态残留（防回潮）');
  assert.ok(cliDiagStyle !== '', '弹窗样式段（.cli-diag-mask 起连续组）未找到');
  assert.ok(!cliDiagStyle.includes('animation'), '弹窗样式段出现 animation 声明（迁移引入新增动效）');
});

console.log('\n── G1-04 文案逐字保留 + 安装命令 code 包裹 ──');
check('G1-04a 三态文案字面逐字', () => {
  assert.ok(template.includes('正在检测 Claude Code CLI...'), '①检测中文案漂移');
  assert.ok(template.includes('Claude Code CLI 已安装 — {{ store.cliStatus.version }}'), '②已安装文案骨架漂移');
  assert.ok(template.includes('未检测到 Claude Code CLI。请先安装：'), '③未检测到文案漂移');
});
check('G1-04b 安装命令以弹窗 mono code 包裹（cli-diag__mono；banner-code 形态随横幅退役）', () => {
  assert.ok(cliDiagCliSection.includes('<code class="cli-diag__mono">npm install -g @anthropic-ai/claude-code</code>'), '安装命令未以 cli-diag__mono code 元素包裹');
});
check('G1-04c 路径以弹窗 mono code 包裹且括号留在文本流（:title 全路径绑定随迁）', () => {
  assert.ok(cliDiagCliSection.includes('(<code class="cli-diag__mono" :title="store.cliStatus?.path ?? undefined">{{ store.cliStatus.path }}</code>)'), '路径 code 包裹/括号位置漂移');
});

console.log('\n── G1-05 路径 mono 渲染 + 弹窗换行形态 + title 全路径 ──');
check('G1-05a 弹窗路径 mono 渲染（.cli-diag__mono ui-monospace 系）+ 弹窗形态改换行不截断（word-break: break-all）', () => {
  const blk = cssBlock(style, '.cli-diag__mono {');
  assert.ok(blk.includes('font-family: ui-monospace,'), '缺 mono 字体族');
  assert.ok(blk.includes('word-break: break-all;'), '缺弹窗换行形态（word-break: break-all）');
});
check('G1-05b :title 绑定全路径（store.cliStatus.path；null→undefined 归一是 CliDetectionResult.path: string|null 的类型闸门要求）', () => {
  assert.ok(template.includes(':title="store.cliStatus?.path ?? undefined"'), 'title 全路径绑定丢失');
});

console.log('\n── G1-06 「重新检测」钮（防重入 + 零新 toast + 既有错误通道）──');
check('G1-06a 弹窗「重新检测」钮：type=button cli-diag__redetect + :disabled 防重入 + @click=reDetectCli（守卫+直调 store.detectCli()）', () => {
  assert.ok(/<button type="button" class="cli-diag__redetect" :disabled="store\.detectingCli" @click="reDetectCli">重新检测<\/button>/.test(cliDiagCliSection), '重检钮形态/绑定/文案漂移');
  const fnAt = cp.indexOf('async function reDetectCli(');
  assert.ok(fnAt !== -1, 'reDetectCli 包装缺失');
  const blk = cp.slice(fnAt, cp.indexOf('}', fnAt) + 1);
  assert.ok(blk.includes('if (store.detectingCli) return;'), '重入守卫漂移');
  assert.ok(blk.includes('await store.detectCli();'), '未直调既有 store.detectCli()');
});
check('G1-06b 横幅区零 showToast（成功态由 v-if 链自动切换，无 toast 包装）', () => {
  const slice = template.slice(wbOpen, pmIdx);
  assert.ok(!slice.includes('showToast'), '横幅切片内出现 showToast（旁路 toast）');
});
check('G1-06c 失败走既有错误通道：store.error 页级 toast 展示位保持在场', () => {
  assert.ok(template.includes('<div v-if="store.error && !toast" class="toast toast--error">{{ store.error }}</div>'), '既有 store.error 通道展示位被移除/改形');
});
check('G1-06d 弹窗重检钮样式三态在场（cursor:pointer 基础态 / disabled not-allowed / focus-visible outline 且零硬编码 hex）', () => {
  const base = cssBlock(style, '.cli-diag__redetect {');
  assert.ok(base.includes('cursor: pointer;'), '重检钮基础样式漂移');
  assert.ok(style.includes('.cli-diag__redetect:disabled {') && cssBlock(style, '.cli-diag__redetect:disabled {').includes('cursor: not-allowed;'), 'disabled 态缺失');
  const fv = cssBlock(style, '.cli-diag__redetect:focus-visible {');
  assert.ok(/outline:\s*2px solid/.test(fv), 'focus-visible 缺失');
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(fv), 'focus-visible 块内硬编码色值');
});

console.log('\n── G1-07 低动效兜底（infinite 动画 × reduced-motion 停转全覆盖）──');
check('G1-07 ConfigPage 全部 infinite 动画选择器均有 prefers-reduced-motion 停转覆盖（assertReducedMotionCoverage 同源语义，本文件级）', () => {
  const rule = /([^{}]+)\{([^{}]*)\}/g;
  const stripComments = (v: string): string => v.replace(/\/\*[\s\S]*?\*\//g, '');
  const required = new Set<string>();
  const covered = new Set<string>();
  for (const m of style.matchAll(rule)) {
    if (!/(?:animation\s*:|animation-iteration-count\s*:)\s*[^;}]*\binfinite\b/.test(m[2])) continue;
    for (const sel of stripComments(m[1]).split(',').map((s) => s.trim())) {
      if (sel && !sel.startsWith('@')) required.add(sel);
    }
  }
  const mediaRe = /@media\s*\(\s*prefers-reduced-motion:\s*reduce\s*\)\s*\{/g;
  for (const mm of style.matchAll(mediaRe)) {
    const open = (mm.index ?? 0) + mm[0].length - 1;
    let depth = 0;
    for (let i = open; i < style.length; i += 1) {
      if (style[i] === '{') depth += 1;
      else if (style[i] === '}' && --depth === 0) {
        for (const rm of style.slice(open + 1, i).matchAll(rule)) {
          if (/(?:animation\s*:|animation-iteration-count\s*:)\s*none\b/.test(rm[2])) {
            for (const sel of stripComments(rm[1]).split(',').map((s) => s.trim())) {
              if (sel && !sel.startsWith('@')) covered.add(sel);
            }
          }
        }
        break;
      }
    }
  }
  const missing = [...required].filter((s) => !covered.has(s));
  assert.ok(required.size > 0, '本文件未检出 infinite 动画（扫描器锚失效）');
  assert.strictEqual(missing.length, 0, `infinite 动画选择器缺 reduced-motion 停转覆盖：${missing.join(', ')}`);
});

console.log('\n── G1-09 装载期编辑保护（round-004 G1，R3-P2-01：loadConfig 慢回包不覆写在飞编辑）──');
// stripComments：行注释与块注释剥离（防「代码被注释掉但字面仍在」的假绿——round-003 F2 突变
// 自证失效教训：includes 匹配对注释内容照样命中）。字符串字面量整段保留（防字符串内 // 被误剥）。
function stripComments(src: string): string {
  let out = '';
  let i = 0;
  const n = src.length;
  while (i < n) {
    const ch = src[i];
    const next = src[i + 1];
    if (ch === '/' && next === '/') {
      const end = src.indexOf('\n', i);
      i = end === -1 ? n : end;
    } else if (ch === '/' && next === '*') {
      const end = src.indexOf('*/', i + 2);
      i = end === -1 ? n : end + 2;
    } else if (ch === "'" || ch === '"' || ch === '`') {
      out += ch;
      i++;
      while (i < n && src[i] !== ch) {
        if (src[i] === '\\' && i + 1 < n) { out += src[i] + src[i + 1]; i += 2; continue; }
        out += src[i];
        i++;
      }
      if (i < n) { out += src[i]; i++; }
    } else {
      out += ch;
      i++;
    }
  }
  return out;
}
check('G1-09a config-store loadConfig 在飞编辑保护：before 留底 + mergePreservedEdits 合并 + 返回 preservedFields（剥注释后匹配）', () => {
  const stripped = stripComments(configStore);
  const blk = stripped.slice(stripped.indexOf('async loadConfig()'), stripped.indexOf('async loadStorageInfo()'));
  assert.ok(blk.includes('const before = JSON.parse(JSON.stringify(this.config))'), 'loadConfig 缺请求前序列化留底 before（慢回包覆写在飞编辑的根因未堵）');
  assert.ok(blk.includes('const merged = mergePreservedEdits(before, this.config, loaded)'), 'loadConfig 缺 mergePreservedEdits 合并（回包无条件整对象赋值回归）');
  assert.ok(blk.includes('this.config = merged.config'), '回包赋值未改为 merged.config（保护链断裂）');
  assert.ok(blk.includes('return merged.preservedFields'), 'loadConfig 未返回 preservedFields（页面收口无从感知保留集）');
  assert.ok(!/this\.config\s*=\s*await window\.claudeLink\.getConfig\(\)/.test(blk), 'loadConfig 仍存在回包无条件整对象赋值（R3-P2-01 根因回归）');
  // IR1-P3-01（Round 1 P3）：单调递增请求序号代际守卫——每次请求前 ++ 取号，回包处理前校验
  // 「本回包取号 === 当前最新号」，过期回包（早发晚回）整体丢弃。取号形态允许模块级 let 计数
  // 或 store state 字段两种等价写法（纯行为由 G1-09e 独立钉死），但 ++ 必须发生在 getConfig
  // 之前、守卫必须在回包之后 / merge 之前（剥注释后匹配）。
  const reqRe = /const (\w+) = \+\+(?:this\.\w+|\w+);/;
  const reqM = reqRe.exec(blk);
  assert.ok(reqM, 'loadConfig 缺 ++ 取号（单调请求序号发起点）');
  const seqVar = reqM![1];
  const guardRe = new RegExp(`if \\(${seqVar} !== (?:this\\.\\w+|\\w+)\\) return \\[\\];`);
  const guardM = guardRe.exec(blk);
  assert.ok(guardM, `loadConfig 回包前缺「${seqVar} !== 最新序号 → 丢弃（return []）」代际守卫（早发晚回污染 config）`);
  // 模块级 let 计数形态：确认 ++ 的计数源在 loadConfig 外有 let 声明（防止取一个恒为局部的伪计数）。
  const seqSource = reqM![0].slice(reqM![0].indexOf('++') + 2).replace(/;$/, '');
  if (!seqSource.startsWith('this.')) {
    assert.ok(new RegExp(`let ${seqSource} = 0;`).test(configStore), `++ 计数源 ${seqSource} 缺模块级 let 声明（伪计数）`);
  }
  const reqAt = blk.search(reqRe);
  const guardAt = blk.search(guardRe);
  const respAt = blk.indexOf('window.claudeLink.getConfig()');
  const mergeAt = blk.indexOf('mergePreservedEdits(');
  assert.ok(reqAt !== -1 && guardAt !== -1 && respAt > reqAt && guardAt > respAt && mergeAt > guardAt, 'loadConfig 代际守卫顺序错误（须：++ 取号 → 发起 getConfig → 回包后 merge 前校验序号）');
});
check('G1-09e 行为：loadConfig 并发乱序回包丢弃旧代际（真实 useConfigStore + 受控 Promise 替身，IR1-P3-01）', async () => {
  // 两次 loadConfig 交叠：请求 1 先发、请求 2 后发；回包按 2→1 乱序到达。断言旧回包（1）被
  // 整体丢弃：不覆盖 config、不参与 preserved 合并、不触发任何快照联动（loadingConfig 也不被
  // 旧回包的 finally 提前清掉——由最后一个 settle 负责）；另覆盖 catch 路径不破坏序号语义。
  setActivePinia(createPinia());
  type AnyRec = Record<string, unknown>;
  const base: AnyRec = { provider: 'anthropic', defaultModel: 'model-a', permissionMode: 'default', maxTurns: 200 };
  const reply1: AnyRec = { ...base, defaultModel: 'reply-1', permissionMode: 'plan', maxTurns: 101 };
  const reply2: AnyRec = { ...base, defaultModel: 'reply-2', permissionMode: 'bypassPermissions', maxTurns: 102 };
  const g = globalThis as unknown as { window: Record<string, unknown> | undefined };
  const pendings: Array<{ resolve: (v: AnyRec) => void; reject: (e: Error) => void }> = [];
  const fakeApi: Record<string, unknown> = {
    getConfig: () => new Promise<AnyRec>((resolve, reject) => { pendings.push({ resolve, reject }); }),
  };
  const prevWindow = g.window;
  g.window = { claudeLink: fakeApi };
  try {
    const store = useConfigStore();
    store.config = JSON.parse(JSON.stringify(base)) as typeof store.config;
    const p1 = store.loadConfig();
    const p2 = store.loadConfig();
    assert.strictEqual(pendings.length, 2, '两次 loadConfig 未各发起一次 getConfig');
    assert.strictEqual(store.loadingConfig, true, '两次请求在飞时 loadingConfig 必须为 true');
    // 乱序回包：先发的请求 1（过期）先回，后发的请求 2 仍在飞。
    pendings[0].resolve(reply1);
    const r1 = await p1;
    assert.deepEqual(r1, [], '过期回包 preservedFields 必须为空（不得参与 preserved 合并）');
    assert.strictEqual(store.loadingConfig, true, '过期回包先结束时不得清除 loadingConfig（最新请求仍在飞）');
    assert.strictEqual(store.config.defaultModel, 'model-a', '过期回包覆盖了尚未回包的初始 config（代际守卫失效）');
    // 后发的请求 2 最后回：整体采纳并清 loading。
    pendings[1].resolve(reply2);
    const r2 = await p2;
    assert.deepEqual(r2, [], '最新回包 preservedFields 应为空（对照组：无在飞编辑）');
    assert.strictEqual(store.config.defaultModel, 'reply-2', '最新回包未被采纳（新回包路径须与现逻辑一致）');
    assert.strictEqual(store.config.maxTurns, 102, '最新回包未整体采纳');
    assert.strictEqual(store.config.permissionMode, 'bypassPermissions', '过期回包覆盖了最新 config（代际守卫失效）');
    assert.strictEqual(store.loadingConfig, false, '最新请求 resolve 后必须清除 loadingConfig');
    // catch 路径不破坏序号语义：请求 3 在飞期间发请求 4；请求 3 抛错被吞，
    // 请求 4 正常回包须被采纳，其后迟到的请求 3 不得影响任何状态。
    store.config = JSON.parse(JSON.stringify(base)) as typeof store.config;
    const p3 = store.loadConfig();
    const p4 = store.loadConfig();
    assert.strictEqual(pendings.length, 4, 'catch 对照组发起次数异常');
    assert.strictEqual(store.loadingConfig, true, '请求 3/4 在飞时 loadingConfig 必须为 true');
    pendings[2].reject(new Error('stale failure'));
    const r3 = await p3;
    assert.deepEqual(r3, [], '抛错请求返回 preservedFields 空数组');
    assert.strictEqual(store.loadingConfig, true, '过期拒绝先结束时不得清除 loadingConfig（最新请求仍在飞）');
    pendings[3].resolve(reply2);
    await p4;
    assert.strictEqual(store.loadingConfig, false, '最新请求 resolve 后必须清除 loadingConfig');
    assert.strictEqual(store.config.defaultModel, 'reply-2', 'catch 路径破坏了后续最新回包的采纳');
    assert.strictEqual(store.error, null, '过期抛错污染了最新回包的 error（catch 代际守卫缺失）');
    // 最新请求 reject 也必须清 loading（独立第五/六次请求对）。
    const p5 = store.loadConfig();
    const p6 = store.loadConfig();
    assert.strictEqual(pendings.length, 6, 'reject 对照组发起次数异常');
    pendings[4].resolve(reply2); // 旧请求先回
    await p5;
    assert.strictEqual(store.loadingConfig, true, '旧 resolve 先回时 loadingConfig 不应被清');
    pendings[5].reject(new Error('latest failure')); // 最新请求 reject
    await p6;
    assert.strictEqual(store.loadingConfig, false, '最新请求 reject 后必须清除 loadingConfig');
  } finally {
    g.window = prevWindow;
  }
});
check('G1-09b 行为：loadConfig 慢回包不覆写装载期编辑（真实 useConfigStore + 受控 Promise 替身）', async () => {
  // pinia 行为面（参考既有运行时行为卷形态）：受控 Promise 替身替换 window.claudeLink.getConfig，
  // 装载在飞期间改一个可编辑字段，回包 B 后断言该字段保留、其余取 B、preservedFields 记录该字段。
  setActivePinia(createPinia());
  type AnyRec = Record<string, unknown>;
  const baselineA: AnyRec = {
    provider: 'anthropic', defaultModel: 'model-a', permissionMode: 'default',
    maxTurns: 200, themePaletteId: 'inkstone', fontScale: 'medium',
    advancedJson: '{}', skillOverrides: {}, mcpServers: [], notifyOnLeave: true,
  };
  const loadedB: AnyRec = {
    provider: 'anthropic', defaultModel: 'model-b', permissionMode: 'plan',
    maxTurns: 100, themePaletteId: 'dark-zcode', fontScale: 'large',
    advancedJson: '{"env":{}}', skillOverrides: { demo: 'off' }, mcpServers: [], notifyOnLeave: true,
  };
  // 替身：挂到 globalThis.window.claudeLink（store 读形为 window.claudeLink.getConfig），用后
  // 清理。getConfig 替身返回受控 Promise——② 调 loadConfig 不 await，③ 在飞期间编辑，④ resolve。
  const g = globalThis as unknown as { window: Record<string, unknown> | undefined };
  let pending: { resolve: (v: AnyRec) => void } | null = null;
  let callCount = 0 as number;
  const fakeApi: Record<string, unknown> = {
    getConfig: () => new Promise<AnyRec>((resolve) => {
      callCount++;
      pending = { resolve };
    }),
  };
  const prevWindow = g.window;
  g.window = { claudeLink: fakeApi };
  try {
    const store = useConfigStore();
    // ① store.config 置基线 A（模拟「已装载一次后的再装载」——编辑保护对该形态生效）。
    store.config = JSON.parse(JSON.stringify(baselineA)) as typeof store.config;
    // ② 调 loadConfig 但不 await（在飞窗口）。
    const loadPromise = store.loadConfig();
    assert.ok(callCount === 1, `getConfig 替身未被调用（替身接线失效；callCount=${callCount}）`);
    // ③ 在飞期间编辑一个可编辑字段。
    store.config.defaultModel = 'user-edit-x';
    // ④ 以主进程值 B resolve 替身。
    pending!.resolve(loadedB);
    const preserved = await loadPromise;
    // ⑤ 断言：编辑字段保留为 X；其余字段等于 B；preservedFields 含该字段。
    assert.strictEqual(store.config.defaultModel, 'user-edit-x', '装载期编辑被慢回包覆写（R3-P2-01 回归）');
    assert.strictEqual(store.config.permissionMode, 'plan', '未编辑字段未取回包 B（合并面漂移）');
    assert.strictEqual(store.config.maxTurns, 100, '未编辑字段未取回包 B（合并面漂移）');
    assert.strictEqual(store.config.fontScale, 'large', '未编辑字段未取回包 B（合并面漂移）');
    assert.ok(preserved.includes('defaultModel'), `preservedFields 缺 defaultModel（实得 ${JSON.stringify(preserved)}）`);
    // 对照组：不做编辑 → 结果等于 B、preservedFields 为空。
    store.config = JSON.parse(JSON.stringify(baselineA)) as typeof store.config;
    pending = null;
    const p2 = store.loadConfig();
    assert.ok((callCount as number) === 2, '对照组 getConfig 替身未被调用');
    pending!.resolve(loadedB);
    const preserved2 = await p2;
    assert.strictEqual(store.config.defaultModel, 'model-b', '无编辑时回包未整体采纳');
    assert.strictEqual(store.config.permissionMode, 'plan', '无编辑时回包未整体采纳');
    assert.strictEqual(preserved2.length, 0, `无编辑时 preservedFields 应为空（实得 ${JSON.stringify(preserved2)}）`);
  } finally {
    g.window = prevWindow;
  }
});
check('G1-09c mergePreservedEdits 纯函数三态（改一字段只保该字段 / 无编辑等于回包 / 改回原值不算编辑）', async () => {
  const { mergePreservedEdits, CONFIG_PERSISTED_FIELDS } = await import('../src/shared/config-editable-fields');
  assert.ok(CONFIG_PERSISTED_FIELDS.length >= 20, 'CONFIG_PERSISTED_FIELDS 清单非原样上移（元素数异常）');
  assert.ok(CONFIG_PERSISTED_FIELDS.includes('defaultModel' as never) && CONFIG_PERSISTED_FIELDS.includes('permissionMode' as never) && CONFIG_PERSISTED_FIELDS.includes('webAccess' as never), 'CONFIG_PERSISTED_FIELDS 关键字段缺失');
  // ① 改一个字段 → 只保留该字段，其余取 loaded。
  const r1 = mergePreservedEdits(
    { fontScale: 'medium', maxTurns: 200 },
    { fontScale: 'large', maxTurns: 200 },
    { fontScale: 'small', maxTurns: 100 },
  );
  assert.strictEqual(r1.config.fontScale, 'large', '被改字段未保留 current 值');
  assert.strictEqual(r1.config.maxTurns, 100, '未改字段未取 loaded');
  assert.deepEqual(r1.preservedFields, ['fontScale'], 'preservedFields 应恰含 fontScale');
  // ② 无编辑 → 等于回包，preserved 为空。
  const cur: Record<string, unknown> = { fontScale: 'medium', maxTurns: 200 };
  const r2 = mergePreservedEdits({ fontScale: 'medium', maxTurns: 200 }, cur, { fontScale: 'small', maxTurns: 100 });
  assert.strictEqual(r2.config.fontScale, 'small', '无编辑时应整体取 loaded');
  assert.strictEqual(r2.config.maxTurns, 100, '无编辑时应整体取 loaded');
  assert.strictEqual(r2.preservedFields.length, 0, '无编辑时 preservedFields 应为空');
  // ③ 改回原值（序列化相等）→ 不算编辑。
  const r3 = mergePreservedEdits({ skillOverrides: { a: 'off' } }, { skillOverrides: { a: 'off' } }, { skillOverrides: {} });
  assert.strictEqual(r3.config.skillOverrides && JSON.stringify(r3.config.skillOverrides), '{}', '改回原值应视为未编辑（取 loaded）');
  assert.strictEqual(r3.preservedFields.length, 0, '改回原值不应入 preservedFields');
});
check('G1-09d ConfigPage PERSISTED_FIELDS 单源改挂 shared（const PERSISTED_FIELDS = CONFIG_PERSISTED_FIELDS;）且 shared 清单含全部原字段', () => {
  const scriptSection = cp.slice(cp.indexOf('<script setup'), cp.indexOf('</script>'));
  assert.ok(scriptSection.includes('const PERSISTED_FIELDS = CONFIG_PERSISTED_FIELDS;'), 'ConfigPage 未改挂 shared 单源清单');
  assert.ok(scriptSection.includes("import { CONFIG_PERSISTED_FIELDS } from '../../shared/config-editable-fields';"), 'ConfigPage 缺 shared 清单导入');
  // IR1-P3-06（Round 1 P3）：直接 import 运行态清单逐成员断言（源码文本匹配对注释掉的字段行
  // 照样命中——注释欺骗型假绿）；原字段清单保留，另加数组长度/无重复一致性钉，强度只增不减。
  // M-3（round-001 备忘 3）：测试名称称「全部字段」，逐成员表只钉 18 个——把余下 10 个
  // 逐值补齐，使运行态集合与 28 元素清单 1:1（等长替换任一成员即红，注释掉字段行也红）。
  for (const f of [
    'provider', 'apiKey', 'advancedJson', 'permissionMode', 'maxTurns', 'queueEnabled', 'taskDelayMinutes', 'themePaletteId', 'fontScale', 'defaultThinkingLevel', 'notifyOnLeave', 'minimizeToTray', 'autoRetryReasoningReplay', 'skillOverrides', 'skillAutoSync', 'subagentAlwaysBackground', 'webAccess', 'translation',
    'providerName', 'providerNote', 'apiBaseUrl', 'defaultModel', 'disableAutoMemory', 'disableBackgroundTasks', 'disableCron', 'disableFeedbackSurvey', 'disableTelemetry', 'disableNonessentialTraffic',
  ]) {
    assert.ok(CONFIG_PERSISTED_FIELDS.includes(f as never), `CONFIG_PERSISTED_FIELDS 运行态成员缺 '${f}'（原数组字面上移缩水）`);
  }
  assert.strictEqual(CONFIG_PERSISTED_FIELDS.length, 28, `CONFIG_PERSISTED_FIELDS 元素数 ${CONFIG_PERSISTED_FIELDS.length} ≠ 28（原数组字段增删/注释掉字段行）`);
  assert.strictEqual(new Set(CONFIG_PERSISTED_FIELDS).size, CONFIG_PERSISTED_FIELDS.length, 'CONFIG_PERSISTED_FIELDS 存在重复字段');
});

console.log('\n── G1-08 检测状态源与进页时机不变（保全钉，转写即绿属预期）──');
check('G1-08a config-store detectCli 形态不重写', () => {
  const blk = configStore.slice(configStore.indexOf('async detectCli()'), configStore.indexOf('async detectCli()') + 700);
  assert.ok(blk.includes('this.detectingCli = true;'), 'detectingCli 置位漂移');
  assert.ok(blk.includes('this.error = null;'), '入口 error 清理漂移');
  assert.ok(blk.includes('await window.claudeLink.detectCli();'), 'IPC 调用漂移');
  assert.ok(blk.includes('finally {') && blk.includes('this.detectingCli = false;'), 'finally 复位漂移');
  assert.ok(blk.includes("error instanceof Error ? error.message : '检测 Claude Code CLI 失败'"), 'error 兜底漂移');
});
check('G1-08b performInit 进页检测链不动（loadConfig → detectCli 顺序保持；round-004 G1/R3-P3-02 收紧：两 await 之间只允许注释行与装载基线取值一行——顺序契约不变，不再允许任意 ≤400 字符代码）', () => {
  // 收紧钉（round-004 G1，R3-P3-02；取代改前「[\s\S]{0,400}?」任意代码宽容正则）：两 await 之间只允许——
  //   ① 行注释行（// 开头）；② 空行；③ 装载基线取值一行 const loadedSnapshot = configSnapshot();
  // 其余任何代码（新增调用/赋值/控制流）均视为顺序契约破坏。同时要求 loadConfig 调用形态为
  // preservedDuringLoad 接收（round-004 G1 R3-P2-01 收口补存的输入半边）。
  const m = /const preservedDuringLoad = await store\.loadConfig\(\);\s*\n([\s\S]*?)await store\.detectCli\(\);/.exec(cp);
  assert.ok(m, 'loadConfig→detectCli 切片提取失败（缺 preservedDuringLoad 接收或顺序漂移）');
  const codeLines = m[1].split('\n').map((l) => l.trim()).filter((l) => l.length > 0 && !l.startsWith('//'));
  assert.deepEqual(codeLines, ['const loadedSnapshot = configSnapshot();'], `两 await 之间出现契约外代码行：${JSON.stringify(codeLines)}`);
});
check('G1-08c store.detectingCli 消费点仅横幅三分支体系（v-if + 钮 disabled，恰 2 处）', () => {
  assert.strictEqual(countOccurrences(template, 'store.detectingCli'), 2, `detectingCli 模板消费点 ${countOccurrences(template, 'store.detectingCli')} 处 ≠ 2`);
});
check('G1-08d store.cliStatus 消费点仅 ok 分支（恰 4 处：installed 判定/version/path title/path 文本）', () => {
  assert.strictEqual(countOccurrences(template, 'store.cliStatus'), 4, `cliStatus 模板消费点 ${countOccurrences(template, 'store.cliStatus')} 处 ≠ 4`);
});

console.log('\n=== G 配置页核心契约（G2 小节：ThemeSelector button 化 + swatch 四格 + 徽章 + focus 环）===\n');

console.log('── G2-01 色板卡原生 button + aria-pressed 同源（含负断言）──');
check('G2-01a 卡容器为 <button v-for>（div 形态归零，负断言）', () => {
  assert.ok(/<button\s*\n\s*v-for="palette in THEME_PALETTES"/.test(tsTemplate), '卡容器不是 <button v-for="palette in THEME_PALETTES">');
  assert.ok(!/<div[^>]*palette-card/.test(tsTemplate), '仍存在 div 形态 palette-card（键盘不可达）');
});
check('G2-01b button 带 type="button"', () => {
  const openEnd = tsTemplate.indexOf('>', tsTemplate.indexOf('<button'));
  const open = tsTemplate.slice(tsTemplate.indexOf('<button'), openEnd);
  assert.ok(/\btype="button"/.test(open), 'button 开标签缺 type="button"');
});
check('G2-01c :aria-pressed 与选中态同源（palette.id === selectedId）', () => {
  assert.ok(tsTemplate.includes(':aria-pressed="palette.id === selectedId"'), 'aria-pressed 绑定缺失或与 active 判定不同源');
});
check('G2-01d aria-pressed 不得写死恒值（负断言）', () => {
  assert.ok(!tsTemplate.includes('aria-pressed="true"'), 'aria-pressed 写死 "true"');
  assert.ok(!tsTemplate.includes('aria-pressed="false"'), 'aria-pressed 写死 "false"');
});
check('G2-01e 点击仍 emit select（接线保持）', () => {
  assert.ok(tsTemplate.includes('@click="emit(\'select\', palette.id)"'), '@click emit select 接线漂移');
});

console.log('\n── G2-02 swatch 四格=bg/panel/panelSoft/accent（模板 + 数据半边）──');
check('G2-02a 恰 4 个 swatch 且 :style 依次取 colors.bg/panel/panelSoft/accent', () => {
  assert.strictEqual(countOccurrences(tsTemplate, 'class="swatch"'), 4, `swatch 元素 ${countOccurrences(tsTemplate, 'class="swatch"')} 个 ≠ 4`);
  const idx = [
    tsTemplate.indexOf('{ background: palette.colors.bg }'),
    tsTemplate.indexOf('{ background: palette.colors.panel }'),
    tsTemplate.indexOf('{ background: palette.colors.panelSoft }'),
    tsTemplate.indexOf('{ background: palette.colors.accent }'),
  ];
  idx.forEach((v, i) => assert.ok(v !== -1, `第 ${i + 1} 格绑定缺失（期望序：bg/panel/panelSoft/accent）`));
  for (let i = 1; i < idx.length; i += 1) {
    assert.ok(idx[i] > idx[i - 1], `swatch 绑定顺序漂移（${['bg', 'panel', 'panelSoft', 'accent'][i]} 不在第 ${i - 1} 格之后）`);
  }
});
check('G2-02b 旧 text 格消失（负断言：swatch 不再引用 colors.text/textMuted）', () => {
  assert.ok(!tsTemplate.includes('palette.colors.text }'), 'text 格残留');
  assert.ok(!tsTemplate.includes('palette.colors.textMuted'), 'textMuted 误入 swatch');
});
check('G2-02c 数据半边：每套色板 bg/panel/panelSoft/accent 均为非空 string（转写即绿属预期）', () => {
  for (const p of THEME_PALETTES) {
    for (const k of ['bg', 'panel', 'panelSoft', 'accent'] as const) {
      const v = p.colors[k];
      assert.ok(typeof v === 'string' && v.length > 0, `色板 ${p.id}.${k} 非非空 string`);
    }
  }
});

console.log('\n── G2-03 名称行条件徽章（默认 muted / 暗色 accent，独立可并存）──');
check('G2-03a 默认色板「默认」徽章（muted 语义 class，v-if 按 DEFAULT_THEME_PALETTE_ID）', () => {
  assert.ok(tsTemplate.includes('<span v-if="palette.id === DEFAULT_THEME_PALETTE_ID" class="palette-badge palette-badge--muted">默认</span>'), '默认徽章字面/条件/class 漂移');
});
check('G2-03b 暗色板「暗色」徽章（accent 语义 class，v-if 按 isDark）', () => {
  assert.ok(tsTemplate.includes('<span v-if="palette.isDark" class="palette-badge palette-badge--accent">暗色</span>'), '暗色徽章字面/条件/class 漂移');
});
check('G2-03c 两条件相互独立（各自 v-if，非 else-if 链；未来默认板为暗色可并存）', () => {
  assert.strictEqual(countOccurrences(tsTemplate, 'v-if="palette.id === DEFAULT_THEME_PALETTE_ID"'), 1, '默认徽章条件出现次数漂移');
  assert.strictEqual(countOccurrences(tsTemplate, 'v-if="palette.isDark"'), 1, '暗色徽章条件出现次数漂移');
  assert.ok(!tsTemplate.includes('v-else-if="palette.isDark"'), '暗色徽章被写成 else-if（条件耦合，违背独立语义）');
});
check('G2-03d 徽章位于名称行（palette-name 切片内，名称插值在前）', () => {
  const nameStart = tsTemplate.indexOf('<span class="palette-name">');
  assert.ok(nameStart !== -1, 'palette-name 行缺失');
  const nameZone = tsTemplate.slice(nameStart, tsTemplate.indexOf('</button>', nameStart));
  assert.ok(nameZone.includes('{{ palette.name }}'), '名称插值不在名称行');
  assert.ok(nameZone.includes('palette-badge--muted') && nameZone.includes('palette-badge--accent'), '徽章不在名称行切片内');
});
check('G2-03e 徽章三块样式在场且全 token（无硬编码 hex）', () => {
  const base = cssBlock(tsStyle, '.palette-badge {');
  assert.ok(base.includes('padding:') && base.includes('font-size:') && base.includes('border-radius: var(--radius-pill);'), '徽章基础样式漂移');
  const muted = cssBlock(tsStyle, '.palette-badge--muted {');
  assert.ok(muted.includes('var(--color-text-muted)'), 'muted 变体未引用 token');
  const accent = cssBlock(tsStyle, '.palette-badge--accent {');
  assert.ok(accent.includes('var(--color-accent'), 'accent 变体未引用 token');
  for (const [n, blk] of [['base', base], ['muted', muted], ['accent', accent]] as const) {
    assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(blk), `.palette-badge${n === 'base' ? '' : '--' + n} 块内出现硬编码 hex`);
  }
});

console.log('\n── G2-04 CDP 挂载半边（运行时断言落点 cdp-layout-e2e.mjs 配置页组）──');
check('G2-04 cdp-layout-e2e.mjs 存在 runG2Scenario 定义且已挂入 main 流程', () => {
  assert.ok(cdpLayout.includes('async function runG2Scenario()'), 'runG2Scenario 定义缺失');
  assert.ok(cdpLayout.includes('await runG2Scenario();'), 'runG2Scenario 未挂入 main 流程');
});

console.log('\n── G2-05 focus-visible 焦点环（token 引用，禁硬编码）──');
check('G2-05 .palette-card:focus-visible 焦点环：outline + var(--color-accent) + offset，零硬编码 hex', () => {
  const blk = cssBlock(tsStyle, '.palette-card:focus-visible {');
  assert.ok(/outline:\s*2px solid/.test(blk), '缺 outline 焦点环');
  assert.ok(blk.includes('var(--color-accent)'), '焦点环未引用 --color-accent');
  assert.ok(blk.includes('outline-offset:'), '缺 outline-offset');
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(blk), '焦点环块内硬编码 hex');
});

console.log('\n── G2-06 active 态 accent 描边 + auto-fill 网格（保全钉，转写即绿属预期）──');
check('G2-06a .palette-card.active 描边仍 var(--color-accent)（禁硬编码）', () => {
  const blk = cssBlock(tsStyle, '.palette-card.active {');
  assert.ok(blk.includes('border-color: var(--color-accent);'), 'active 描边漂移');
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(blk), 'active 块内硬编码 hex');
});
check('G2-06b 网格 auto-fill 形态不动（裁决 D5-⑤）', () => {
  const blk = cssBlock(tsStyle, '.theme-selector {');
  assert.ok(/grid-template-columns:\s*repeat\(auto-fill,\s*minmax\(120px,\s*1fr\)\);/.test(blk), 'grid auto-fill 形态漂移');
});

console.log('\n── G2-07 12 套自动渲染 + 自注徽章归零（行为组 + 结构钉 + 负断言）──');
check('G2-07a 数据面 THEME_PALETTES.length === 12（与 A1 selftest-settings-mapping #43 同源）', () => {
  assert.strictEqual(THEME_PALETTES.length, 12, `色板 ${THEME_PALETTES.length} 套 ≠ 12`);
});
check('G2-07b 模板 v-for 遍历 THEME_PALETTES 自动渲染', () => {
  assert.ok(tsTemplate.includes('v-for="palette in THEME_PALETTES"'), '卡片未由 v-for 遍历 THEME_PALETTES 渲染');
});
check('G2-07c 负断言：组件文件零色板 id 字面（无手工写死固定卡）', () => {
  for (const p of THEME_PALETTES) {
    assert.ok(!tsFile.includes(`'${p.id}'`), `组件文件出现色板 id 字面 '${p.id}'（手工写死卡或旁路默认判定）`);
  }
});
check('G2-07d 负断言：「当前·本方案」「当前使用」类自注徽章字面归零', () => {
  assert.ok(!tsFile.includes('当前·本方案'), '「当前·本方案」自注徽章回归');
  assert.ok(!tsFile.includes('当前使用'), '「当前使用」自注字面残留');
  assert.ok(!tsFile.includes('当前方案'), '「当前方案」自注字面残留');
});

console.log('\n── G2-08 切换即时生效链路不变（保全钉）──');
check('G2-08a ConfigPage 绑定形态保持（:selected-id + @select 接线不动）', () => {
  assert.ok(cp.includes('<ThemeSelector :selected-id="store.config.themePaletteId" @select="handleThemeSelect" />'), 'ThemeSelector 接线形态漂移');
});
check('G2-08b handleThemeSelect → store 赋值 + applyTheme 链不重写', () => {
  const start = cp.indexOf('function handleThemeSelect(');
  assert.ok(start !== -1, 'handleThemeSelect 缺失');
  const blk = cp.slice(start, cp.indexOf('}', start) + 1);
  assert.ok(blk.includes('store.config.themePaletteId = paletteId;'), '选中真相源写入链漂移');
  assert.ok(blk.includes('applyTheme(paletteId);'), 'applyTheme 调用链漂移');
});
check('G2-08c 组件内不自建选中态（script 切片零 ref/reactive，selectedId 仅 defineProps 一处）', () => {
  assert.ok(!/const\s+\w+\s*=\s*ref</.test(tsScript), '组件内出现 ref 选中态（真相源旁路）');
  assert.ok(!tsScript.includes('reactive('), '组件内出现 reactive 选中态（真相源旁路）');
  assert.strictEqual(countOccurrences(tsScript, 'selectedId'), 1, `script 切片 selectedId 出现 ${countOccurrences(tsScript, 'selectedId')} 次 ≠ 1（仅 defineProps）`);
});

console.log('\n── A1 一致性核对（12 卡断言与 selftest-settings-mapping L1298-1301 四钉同源）──');
check('A1-一致 · DEFAULT_THEME_PALETTE_ID === inkstone', () => {
  assert.strictEqual(DEFAULT_THEME_PALETTE_ID, 'inkstone', `默认板 id=${DEFAULT_THEME_PALETTE_ID} ≠ inkstone`);
});
check('A1-一致 · 首套色板 id 为 inkstone（居首=未知 id 兜底同源默认）', () => {
  assert.strictEqual(THEME_PALETTES[0]?.id, 'inkstone', `首套色板 id=${THEME_PALETTES[0]?.id} ≠ inkstone`);
});
check('A1-一致 · isDark 白名单仅 terminal-pro', () => {
  assert.ok(THEME_PALETTES.every((p) => (p.id === 'terminal-pro' ? p.isDark === true : p.isDark === false)), 'isDark 集合与 A1 mapping 白名单脱钩');
});
check('A1-一致 · 默认板恰 1 套（徽章语义良定义）', () => {
  assert.strictEqual(THEME_PALETTES.filter((p) => p.id === DEFAULT_THEME_PALETTE_ID).length, 1, '默认板 id 命中数 ≠ 1');
});

console.log('\n=== G 配置页核心契约（G3 小节）===\n');

// G3 切片：行为 tab / 外观 tab（含字号 field）/ 脚本区。
// P4（ui-v2 round-001）同步：nav.tabs 切片随横向 Tab 栏撤除退役，tab 导航断言面迁
// sidebarFile（侧栏 ZCode 分组导航，见 G3-02 组）。
const cpScript = cp.slice(0, tplStart);
const behaviorStart = template.indexOf("v-show=\"activeTab === 'behavior'\"");
const appearanceStart = template.indexOf("v-show=\"activeTab === 'appearance'\"");
const imStart = template.indexOf("v-show=\"activeTab === 'im'\"");
const behaviorSlice = behaviorStart >= 0 && appearanceStart > behaviorStart ? template.slice(behaviorStart, appearanceStart) : '';
const appearanceSlice = appearanceStart >= 0 && imStart > appearanceStart ? template.slice(appearanceStart, imStart) : '';

const G3_TAB_IDS = ['connection', 'behavior', 'appearance', 'skill', 'mcp', 'im', 'web', 'about'] as const;

console.log('── G3-01 返回钮（P4 ui-v2 同步：页内返回钮整链移除，返回会话迁侧栏设置导航首项）──');
check('G3-01s 页内返回钮已移除（back-button 模板/样式双形态负断言，防回潮）', () => {
  assert.ok(!template.includes('back-button'), 'back-button 模板残留');
  assert.ok(!style.includes('.back-button {'), '.back-button 样式残留');
});
check('G3-01s 「← 返回会话」由侧栏设置导航首项承担（router.push(\'/\') 接线）', () => {
  assert.ok(sidebarFile.includes('返回会话') && sidebarFile.includes("router.push('/')"), '侧栏设置导航缺返回会话项或接线漂移');
});

console.log('── G3-02 tab 导航语义三件套 + v-show 面板形态保持（P4：导航落点迁侧栏 ZCode 分组导航）──');
check('G3-02a 侧栏 nav.snav__scroll 加 role="tablist"（aria-label 既有文案不动）', () => {
  assert.ok(sidebarFile.includes('<nav class="snav__scroll" role="tablist" aria-label="设置分类">'), '侧栏设置导航缺 role="tablist" 或 aria-label 文案漂移');
});
check('G3-02b 8 个导航项经 v-for 带动态 id="cfg-tab-*" + role="tab" + :aria-selected 动态绑定', () => {
  const sbNavAt = sidebarFile.indexOf('<nav class="snav__scroll"');
  const sbNavEnd = sidebarFile.indexOf('</nav>', sbNavAt);
  const sbNavSlice = sidebarFile.slice(sbNavAt, sbNavEnd);
  assert.strictEqual(countOccurrences(sbNavSlice, 'role="tab"'), 1, 'role="tab" 模板点应恰 1 处（v-for 展开 8 项）');
  assert.strictEqual(countOccurrences(sbNavSlice, ':aria-selected="activeSettingsTab === item.id"'), 1, ':aria-selected 动态绑定缺失');
  assert.ok(sbNavSlice.includes(':id="`cfg-tab-${item.id}`"'), '缺动态 id="cfg-tab-*"');
  for (const id of G3_TAB_IDS) {
    assert.ok(sidebarFile.includes(`id: '${id}'`), `导航数据缺项 ${id}`);
  }
});
check('G3-02c 负断言：aria-selected 不得写死（无静态 aria-selected="true"/"false"）', () => {
  const sbNavAt = sidebarFile.indexOf('<nav class="snav__scroll"');
  const sbNavSlice = sidebarFile.slice(sbNavAt, sidebarFile.indexOf('</nav>', sbNavAt));
  assert.strictEqual(countOccurrences(sbNavSlice, 'aria-selected="true"'), 0, '存在写死 aria-selected="true"');
  assert.strictEqual(countOccurrences(sbNavSlice, 'aria-selected="false"'), 0, '存在写死 aria-selected="false"');
});
check('G3-02d 8 个 tab 面板均有 role="tabpanel" + aria-labelledby="cfg-tab-{id}"（配对）', () => {
  for (const id of G3_TAB_IDS) {
    assert.ok(template.includes(`role="tabpanel" aria-labelledby="cfg-tab-${id}"`), `缺 tabpanel 配对（${id}）`);
  }
  assert.strictEqual(countOccurrences(template, 'role="tabpanel"'), 8, `role="tabpanel" 计数 ≠ 8`);
});
check('G3-02e 面板仍为 v-show 常挂（负断言：不得改 v-if——IM 扫码链/Skill-MCP 探测态不重置）', () => {
  assert.strictEqual(countOccurrences(template, 'v-show="activeTab ==='), 8, `v-show="activeTab === 计数 ${countOccurrences(template, 'v-show="activeTab ===')} ≠ 8`);
  assert.strictEqual(countOccurrences(template, 'v-if="activeTab ==='), 0, '面板被改为 v-if（tab 切换会重置常挂态）');
});
check('G3-02f 导航项文案逐字保全（P4：落点迁侧栏设置导航组数据，IM 全称「IM 机器人」）', () => {
  // P4（ui-v2 round-001）同步：页内横向 tab 按钮撤除，文案钉随迁侧栏 SETTINGS_NAV_GROUPS
  // 组数据 label 字面（'IM' 与 'IM 机器人' 同义异形——钉后者，与原型 1:1）。
  for (const label of ['连接', '行为', '外观', 'Skill', 'MCP', 'IM 机器人', '网页访问', '关于']) {
    assert.ok(sidebarFile.includes(`label: '${label}'`), `导航项文案「${label}」漂移`);
  }
});

console.log('── G3-03 字号控件 seg 三档（radiogroup + 方向键可选 + 即时生效；静态半边）──');
check('G3-03a 负断言：字号 <select> 移除、旧 handleFontScaleChange 删除', () => {
  assert.strictEqual(countOccurrences(appearanceSlice, '<select'), 0, '外观 tab 残留 <select>（字号未 seg 化）');
  assert.ok(!cpScript.includes('handleFontScaleChange'), '旧 handler handleFontScaleChange 残留');
});
check('G3-03b 外层 label 改 div（裁决 C-G3-2：label 隐式激活 bug 消除）+ label span 加 id', () => {
  assert.ok(appearanceSlice.includes('<span id="cfg-font-scale-label" class="field-label">字号</span>'), '字号 label span 缺 id 或文案漂移');
  assert.strictEqual(countOccurrences(appearanceSlice, '<label class="field'), 0, '外观 tab 仍有 label.field 包裹（隐式激活 bug 未除）');
});
check('G3-03c seg 容器 role="radiogroup" + aria-labelledby + 方向键接线', () => {
  assert.ok(appearanceSlice.includes('<div class="font-seg" role="radiogroup" aria-labelledby="cfg-font-scale-label" @keydown="onFontScaleKeydown">'), 'seg 容器形态漂移（role/aria-labelledby/@keydown）');
});
check('G3-03d 三档 radio：v-for FONT_SCALE_OPTIONS + :aria-checked 动态 + roving tabindex', () => {
  assert.ok(appearanceSlice.includes('v-for="opt in FONT_SCALE_OPTIONS"'), '三档未由 v-for FONT_SCALE_OPTIONS 渲染');
  assert.ok(appearanceSlice.includes('role="radio"'), '缺 role="radio"');
  assert.ok(appearanceSlice.includes(':aria-checked="store.config.fontScale === opt.value"'), ':aria-checked 绑定漂移或写死');
  assert.ok(appearanceSlice.includes(':tabindex="store.config.fontScale === opt.value ? 0 : -1"'), 'roving tabindex 绑定漂移');
  assert.ok(appearanceSlice.includes('@click="selectFontScale(opt.value)"'), '点击接线漂移');
});
check('G3-03e 数值运行时派生自 FONT_SCALE_SIZES（裁决；常量三键值 14/16/18 不重定义）', () => {
  assert.strictEqual(FONT_SCALE_SIZES.small, '14px', `FONT_SCALE_SIZES.small=${FONT_SCALE_SIZES.small} ≠ 14px（常量被重定义）`);
  assert.strictEqual(FONT_SCALE_SIZES.medium, '16px', `FONT_SCALE_SIZES.medium=${FONT_SCALE_SIZES.medium} ≠ 16px（常量被重定义）`);
  assert.strictEqual(FONT_SCALE_SIZES.large, '18px', `FONT_SCALE_SIZES.large=${FONT_SCALE_SIZES.large} ≠ 18px（常量被重定义）`);
  assert.ok(cpScript.includes("(['small', 'medium', 'large'] as const).map((value) => ({"), 'FONT_SCALE_OPTIONS 未从固定档序派生');
  assert.ok(cpScript.includes('parseInt(FONT_SCALE_SIZES[value] ?? \'\', 10)'), '档位数值未由 parseInt(FONT_SCALE_SIZES…) 派生（硬编码漂移）');
  assert.ok(cpScript.includes('${FONT_SCALE_LABELS[value]} ${parseInt(FONT_SCALE_SIZES[value] ?? \'\', 10)}'), '按钮文案未按「小 14」形态派生');
});
check('G3-03f selectFontScale：写 store + applyFontScale（切换即时生效链，与旧 @change 链等价）', () => {
  const start = cpScript.indexOf('function selectFontScale(');
  assert.ok(start !== -1, 'selectFontScale 缺失');
  const blk = cpScript.slice(start, cpScript.indexOf('}', start) + 1);
  assert.ok(blk.includes('store.config.fontScale = scale;'), '真相源写入链漂移');
  assert.ok(blk.includes('applyFontScale(scale);'), '即时应用链漂移');
});
check('G3-03g onFontScaleKeydown：四方向键可选 + preventDefault + 焦点跟随', () => {
  const start = cpScript.indexOf('function onFontScaleKeydown(');
  assert.ok(start !== -1, 'onFontScaleKeydown 缺失');
  const blk = cpScript.slice(start, cpScript.indexOf('}', start) + 1);
  for (const k of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']) {
    assert.ok(blk.includes(`'${k}'`), `方向键 ${k} 未接线`);
  }
  assert.ok(blk.includes('e.preventDefault()'), '方向键未 preventDefault（页面滚动/焦点逃逸风险）');
  assert.ok(blk.includes('.focus()'), '焦点未跟随（roving tabindex 断裂）');
});
check('G3-03h 方向键到端点停不循环（Owner 裁决；impl §3.2 样例 % 循环按裁决修正）', () => {
  const start = cpScript.indexOf('function onFontScaleKeydown(');
  const blk = cpScript.slice(start, cpScript.indexOf('}', start) + 1);
  assert.ok(blk.includes('Math.min') && blk.includes('Math.max'), '端点未用 clamp 收敛（Math.min/Math.max 缺失）');
  assert.ok(!blk.includes('% opts.length'), '存在 % 循环回绕（违背端点停裁决）');
});
check('G3-03i .font-seg 组样式就近 hairline 规则之后 + 配色走 token（无硬编码 hex）', () => {
  const segPos = style.indexOf('.font-seg {');
  const hairlinePos = style.indexOf('.section .theme-selector + .field {');
  assert.ok(segPos > hairlinePos, '.font-seg 组样式未插在 theme-selector+field hairline 规则之后');
  // 组块 = 自 .font-seg { 起至 .font-seg__opt:focus-visible 规则闭合（G3 组连续规则段）。
  const fvPos = style.indexOf('.font-seg__opt:focus-visible', segPos);
  assert.ok(fvPos !== -1, '缺 .font-seg__opt:focus-visible 规则');
  const segBlk = style.slice(segPos, style.indexOf('}', fvPos) + 1);
  assert.ok(segBlk.includes('display: flex;'), '.font-seg 缺 flex 形制');
  assert.ok(segBlk.includes('color-mix(in srgb, var(--color-accent) 12%, transparent)'), 'active 底色非 accent 12% color-mix');
  assert.ok(segBlk.includes('var(--color-accent-strong)'), 'active 文字色非 accent-strong');
  const hex = segBlk.match(/#[0-9a-fA-F]{3,8}\b/g);
  assert.ok(!hex, `.font-seg 组样式出现硬编码色值：${hex?.join(', ')}`);
});

console.log('── G3-04 行为 tab 8 字段顺序与全部文案逐字保持（防倒退钉）──');
check('G3-04a 切片锚有效（behavior→appearance 之间）', () => {
  assert.ok(behaviorStart !== -1 && appearanceStart > behaviorStart, '行为/外观切片边界失效');
});
check('G3-04b 8 个 field-label 依序恰为既定清单（禁按原型重排）', () => {
  const labels = ['最大轮次', '开启队列任务', '队列任务间隔（分钟）', '默认思考强度', '默认权限', '离开会话后通知', '后台运行', '上游错误自动重试'];
  let pos = 0;
  for (const l of labels) {
    const at = behaviorSlice.indexOf(`>${l}</span>`, pos);
    assert.ok(at !== -1, `field-label「${l}」缺失或次序前移`);
    pos = at + l.length;
  }
});
check('G3-04c 8 条 field-desc 逐字锚保全', () => {
  const descs = [
    '单次会话最大工具调用轮数',
    '回复生成中可在会话框继续输入并发送',
    '回复结束 / 上一队列任务完成后，等待多少分钟执行下一个队列任务。手填 1-60，最低 1 分钟。',
    '新会话默认档；「工作流」档成本最高（Beta）。会话内可单独调整。',
    '新会话默认档；会话内可单独调整。',
    '窗口失焦时，任务完成/网络中断弹系统通知并闪烁任务栏',
    '开启后托盘图标常驻右下角',
    '命中 reasoning_replay 等上游错误时自动原样重试一次',
  ];
  for (const d of descs) {
    assert.ok(behaviorSlice.includes(d), `desc 字面漂移/丢失：「${d.slice(0, 18)}…」`);
  }
});
check('G3-04d desc code 标记保持（--max-turns <code> 包裹）+ section-title「行为」不动', () => {
  assert.ok(behaviorSlice.includes('<code>--max-turns</code>'), '--max-turns code 标记漂移');
  assert.ok(behaviorSlice.includes('<h3 class="section-title">行为</h3>'), '行为 section-title 漂移');
});
check('G3-04e 负断言：切片内「分组方式」归零（勿按原型新增分组项）+ select option 计数 10 + 去括号文案与不变枚举值（2026-12-05 A5 同步：原括号说明字面钉退役）', () => {
  assert.strictEqual(countOccurrences(behaviorSlice, '分组方式'), 0, '出现「分组方式」项（原型重排污染）');
  assert.strictEqual(countOccurrences(behaviorSlice, '<option'), 10, `select option 计数 ${countOccurrences(behaviorSlice, '<option')} ≠ 10（思考 6 + 权限 4）`);
  // A5（D7/D11/R7）：可见文案去括号，真实 <option value> 底层枚举零改动——逐项 value=文案 双钉。
  const opts = [...behaviorSlice.matchAll(/<option value="([^"]*)">([^<]*)<\/option>/g)].map((m) => `${m[1]}=${m[2]}`);
  assert.deepEqual(
    opts,
    [
      'low=低', 'medium=中', 'high=高', 'xhigh=超高', 'max=极限', 'ultracode=工作流',
      'default=默认模式', 'plan=规划模式', 'acceptEdits=代理模式', 'bypassPermissions=自动模式',
    ],
    `option value/文案漂移：${opts.join(', ')}`,
  );
  for (const [, text] of [...behaviorSlice.matchAll(/<option value="([^"]*)">([^<]*)<\/option>/g)]) {
    assert.ok(!text.includes('（') && !text.includes('('), `选项「${text}」残留括号解释`);
  }
  assert.ok(!behaviorSlice.includes('（平衡，默认）') && !behaviorSlice.includes('（xhigh + 动态工作流'), '旧括号说明字面残留（A5 应去净）');
});

console.log('── G3-05 自动保存/存储与诊断/深链保全（防倒退钉；P4 ui-v2 同步：徽标/立即保存随横向 Tab 栏撤除，报错改 Toast，存储与诊断迁 CLI 弹窗）──');
check('G3-05a 保存状态机保留 + 失败可见 Toast（P4：投影失败/catch 双路 showToast，徽标撤除防回潮）', () => {
  assert.ok(cpScript.includes("const saveStatus = ref<'idle' | 'saving' | 'saved' | 'error' | 'projection-failed'>('idle');"), 'saveStatus 状态机漂移');
  const schedAt = cpScript.indexOf('function scheduleAutoSave(');
  const sched = cpScript.slice(schedAt, cpScript.indexOf('async function saveUntilSettled', schedAt));
  assert.ok(sched.includes("store.config.projectionOk === false ? 'projection-failed' : 'saved'"), 'projection-failed→saved 状态映射漂移');
  assert.ok(sched.includes('showToast(\'设置保存失败（原生配置投影失败），请检查 settings.local.json 权限'), '投影失败缺错误 Toast');
  assert.ok(/catch\s*\{[\s\S]*?saveStatus\.value = 'error';[\s\S]*?showToast\(/.test(sched), 'catch 失败缺错误 Toast');
  assert.ok(!template.includes('save-badge'), '保存徽标残留（P4 已撤除，防回潮）');
});
check('G3-05b PERSISTED_FIELDS 自动保存链含 fontScale/themePaletteId（round-004 G1/J4 同步：单源改挂 shared CONFIG_PERSISTED_FIELDS——清单在 shared 配置面逐字段钉）', () => {
  const m = cpScript.match(/const PERSISTED_FIELDS = CONFIG_PERSISTED_FIELDS;/);
  assert.ok(m, 'PERSISTED_FIELDS 未改挂 shared 单源（const PERSISTED_FIELDS = CONFIG_PERSISTED_FIELDS; 漂移）');
  // IR1-P3-06（Round 1 P3）：同样改为运行态成员断言（彻底消除源码文本匹配）。
  assert.ok(CONFIG_PERSISTED_FIELDS.includes('fontScale'), 'CONFIG_PERSISTED_FIELDS 运行态成员缺 fontScale');
  assert.ok(CONFIG_PERSISTED_FIELDS.includes('themePaletteId'), 'CONFIG_PERSISTED_FIELDS 运行态成员缺 themePaletteId');
});
check('G3-05c 「立即保存」已移除（handleSave/@click 接线负断言，防回潮）', () => {
  assert.ok(!template.includes('@click="handleSave"'), 'handleSave 接线残留');
  assert.ok(!template.includes('立即保存'), '立即保存钮文案残留');
  assert.ok(!cpScript.includes('async function handleSave()'), 'handleSave 函数残留');
});
check('G3-05d 存储目录 + 原生 settings 诊断迁 CLI 诊断弹窗（四路径/警示文案逐字保留）', () => {
  const tpAt = template.indexOf('<Teleport to="body">');
  assert.ok(tpAt !== -1, '缺 CLI 诊断弹窗 Teleport');
  const modal = template.slice(tpAt);
  assert.ok(modal.includes('配置与数据存储目录'), '存储目录标签漂移');
  assert.ok(modal.includes('Claude Code 原生 settings 诊断'), '诊断标签漂移');
  for (const label of ['根目录', '配置文件', '工作空间历史', '会话数据库']) {
    assert.ok(modal.includes(label), `存储目录项缺失：「${label}」`);
  }
  assert.ok(modal.includes('原生 settings env 影响连接的键（值不显示）'), 'env 警示文案漂移（regression-tests 同源钉）');
});
check('G3-05e ?tab= 深链解析保持（白名单单源迁桥接层；query.tab 链 + resolveSettingsTab 回落）', () => {
  assert.ok(/SETTINGS_TAB_IDS = \['connection', 'behavior', 'appearance', 'skill', 'mcp', 'im', 'web', 'about'\] as const;/.test(settingsBridgeFile), '桥接白名单八值有序字面漂移');
  assert.ok(settingsBridgeFile.includes("export function resolveSettingsTab(raw: unknown): SettingsTabId {"), '桥接解析函数形态漂移');
  assert.ok(settingsBridgeFile.includes("(SETTINGS_TAB_IDS as readonly string[]).includes(raw)"), '非法 tab 白名单忽略链漂移');
  assert.ok(cpScript.includes('route.query.tab'), '深链解析 route.query.tab 漂移');
  assert.ok(cpScript.includes('resolveSettingsTab'), 'ConfigPage 未复用桥接白名单解析');
});

console.log('── G3-06 数字输入保留 type=number 与夹取链不变（保全钉）──');
check('G3-06a maxTurns：v-model.number + type=number + @blur 夹取（f2 同源字面）', () => {
  assert.ok(/v-model\.number="store\.config\.maxTurns"[^>]*@blur="clampMaxTurns"/.test(behaviorSlice), 'maxTurns 夹取链漂移');
  assert.ok(behaviorSlice.includes('type="number"'), 'maxTurns 输入 type=number 漂移');
});
check('G3-06b taskDelayMinutes：type=number + @blur 夹取保持', () => {
  assert.ok(behaviorSlice.includes('@blur="clampTaskDelayMinutes"'), 'taskDelayMinutes 夹取链漂移');
  const at = behaviorSlice.indexOf('v-model.number="store.config.taskDelayMinutes"');
  assert.ok(at !== -1, 'taskDelayMinutes 绑定漂移');
  assert.ok(behaviorSlice.slice(at, at + 220).includes('type="number"'), 'taskDelayMinutes 输入 type=number 漂移');
});
check('G3-06c 负断言：两数字输入未被改 select（骨架重做不得换控件）', () => {
  const mtAt = behaviorSlice.indexOf('v-model.number="store.config.maxTurns"');
  const tdAt = behaviorSlice.indexOf('v-model.number="store.config.taskDelayMinutes"');
  assert.ok(mtAt !== -1 && tdAt !== -1, '两数字输入绑定缺失');
  assert.ok(!behaviorSlice.slice(mtAt, mtAt + 220).includes('<select'), 'maxTurns 被改 select');
  assert.ok(!behaviorSlice.slice(tdAt, tdAt + 220).includes('<select'), 'taskDelayMinutes 被改 select');
});

// ════════ G4 小节（点 G4：端口/Host Enter 通道 + Host 变化 toast + 500ms 去重）════════
// 函数体切片：深度计数（模板串 ${…} 的花括号成对平衡，无需字符串态机——函数体含嵌套块时深度
// 正确归零）。锚缺失返回空串落为单条 ❌（G3 behaviorSlice 同款安全切片口径），不让模块加载期
// 崩溃吞掉其余小节结果。
function jsFnBody(src: string, name: string): string {
  const start = src.indexOf(`function ${name}(`);
  if (start === -1) return '';
  const open = src.indexOf('{', start);
  if (open === -1) return '';
  let depth = 0;
  for (let i = open; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  return '';
}

const clampWaPortBody = jsFnBody(cpScript, 'clampWaPort');

// 端口/Host 两个 input 标签切片（以 v-model 绑定为锚取 ±240 字符窗，覆盖属性追加形态）。
const waPortTag = (() => {
  const at = template.indexOf('v-model.number="waPort"');
  return at === -1 ? '' : template.slice(Math.max(0, at - 60), at + 240);
})();
const waHostTag = (() => {
  const at = template.indexOf('v-model="waAllowedHostsText"');
  return at === -1 ? '' : template.slice(Math.max(0, at - 60), at + 240);
})();

console.log('\n=== G 配置页核心契约（G4 小节）===\n');
// 【2026-11-29 裁定】onWaEnter（网页访问 Enter 失焦/IME 守卫/去重）为 slate-ui 线既有未实现特性
//（HEAD 全树 0 命中），断言面裁剪；特性立项后按 docs/ui-completion §G4 重钉。
// 裁剪段（round-001 F5/D9，共 11 条 check）：G4-01×2（端口/Host Enter 接线 + preventDefault/blur）、
// G4-02（Host Enter 同归一化链）、G4-03①②（Host 归一化 toast）、G4-04a/b（IME 守卫）、
// G4-05a/b（500ms 去重）、G4-06c（Enter 接线计数）、G4 附 CDP 挂载（runG4Scenario 静态钉——该函数
// 留在 cdp-layout-e2e.mjs 未挂载，不在本脚本文件圈，不动）。
// G4-03④ onWaEnter 半边已于 R3-M1 收窄（2026-11-30：:735 切片与 :758 恒真空断言删除）。
console.log('── G4-03④/G4-06 失焦既有通道保全（Enter 裁剪后唯一存活面：@blur 链与控件形态不动）──');
check('G4-03④ 端口零 toast 负断言：clampWaPort 体无 showToast（onWaEnter 半边随 D9 裁剪移除，2026-11-30 R3-M1）', () => {
  assert.ok(!clampWaPortBody.includes('showToast'), '端口夹取路径出现 toast（行为规范明示端口无 toast）');
});
check('G4-06a @blur="clampWaPort" 与 @blur="normalizeWaAllowedHosts" 字面各恰一在场', () => {
  assert.strictEqual(countOccurrences(template, '@blur="clampWaPort"'), 1, '@blur="clampWaPort" 保全失败');
  assert.strictEqual(countOccurrences(template, '@blur="normalizeWaAllowedHosts"'), 1, '@blur="normalizeWaAllowedHosts" 保全失败');
});
check('G4-06b 端口 type="number" min/max 与 Host placeholder 逐字保持', () => {
  assert.ok(waPortTag.includes('type="number" min="1024" max="65535"'), '端口 input type/min/max 漂移');
  assert.ok(waHostTag.includes('placeholder="隧道/反代域名，如 link.example.top"'), 'Host placeholder 漂移');
});

console.log('\n=== G 配置页核心契约（G5 小节）===\n');

// G5 小节（点 G5，2026-11-10 增；用例正本 = docs/ui-completion/tests/G-config-core-cases.md
//   G5 节 G5-01~G5-03；实现细节 = impl/G-config-core-impl.md §5（L484-501）；裁决：fallback
//   行号 591；--color-danger 变量定义于 variables.css（#8B3A3A）且 applyTheme 按板覆写，
//   fallback 永不生效——仅删 fallback 段，渲染零变化）：
//   G5-01 待删组件全仓删除且零引用残留：文件不存在 + src/ scripts/ 全树 + 根级 *.json /
//         tsconfig*.json 字面归零（负断言，防删文件留 import / 删一半）。
//   G5-02 3 处带 fallback 的 danger 引用清理：#d64545 字面归零 + var(--color-danger, 形态
//         归零 + 三目标选择器块仍保留 color: var(--color-danger);（防整条 color 声明删除的
//         过度清理）+ bare 引用计数快照钉 === 6 + 全文件无 , #hex fallback 形态 --color-* 引用。
//   G5-03 typecheck 验收门 = npm run typecheck（命令形态，见点测试命令，不在本脚本内断言）。
//   注意：本小节自身位于 scripts/ 树内且树扫描覆盖本文件——目标字面量必须以 join 构造，
//   本文件任何位置（含注释）不得出现拼接后的完整字面量。
const G5_NAME = ['Api', 'Key', 'Input'].join('');

function listTextFiles(dirAbs: string): string[] {
  const out: string[] = [];
  if (!existsSync(dirAbs)) return out;
  for (const e of readdirSync(dirAbs, { withFileTypes: true })) {
    const p = join(dirAbs, e.name);
    if (e.isDirectory()) out.push(...listTextFiles(p));
    else if (/\.(ts|tsx|vue|js|mjs|cjs|json|txt|md|css|scss|html)$/.test(e.name)) out.push(p);
  }
  return out;
}

const pmFile = read('src/renderer/components/providers/ProviderManager.vue');
const pmStyle = pmFile.slice(pmFile.indexOf('<style'));

check('G5-01a 待删组件文件不存在（清理已执行）', () => {
  assert.ok(!existsSync(join(repoRoot, 'src/renderer/components/config', `${G5_NAME}.vue`)), '组件文件仍存在（未删除或删一半）');
});
check('G5-01b src/ scripts/ 全树 + 根级 *.json / tsconfig*.json 目标字面归零（零引用残留）', () => {
  const scanRoots = [
    join(repoRoot, 'src'),
    join(repoRoot, 'scripts'),
    join(repoRoot, 'package.json'),
    join(repoRoot, 'package-lock.json'),
    join(repoRoot, 'tsconfig.json'),
    join(repoRoot, 'tsconfig.node.json'),
    join(repoRoot, 'tsconfig.scripts.json'),
    join(repoRoot, 'tsconfig.tdd.json'),
    join(repoRoot, 'tsconfig.web.json'),
  ];
  const files: string[] = [];
  for (const r of scanRoots) {
    if (existsSync(r) && statSync(r).isDirectory()) files.push(...listTextFiles(r));
    else if (existsSync(r)) files.push(r);
  }
  const hits: string[] = [];
  for (const f of files) {
    let s: string;
    try { s = readFileSync(f, 'utf8'); } catch { continue; }
    if (s.includes(G5_NAME)) hits.push(f);
  }
  assert.strictEqual(hits.length, 0, `目标字面残留 ${hits.length} 处：${hits.slice(0, 5).map((h) => h.replace(repoRoot, '.')).join(' ; ')}`);
});
check('G5-02a 硬编码 fallback 字面 #d64545 归零（负断言）', () => {
  assert.strictEqual(countOccurrences(pmFile, '#d64545'), 0, '残留 #d64545 fallback 字面');
});
check('G5-02b var(--color-danger, 带 fallback 形态归零（负断言，全文件）', () => {
  assert.strictEqual(countOccurrences(pmFile, 'var(--color-danger,'), 0, '残留带 fallback 段的 danger 引用');
});
check('G5-02c 三目标选择器块仍保留无 fallback 形态 color: var(--color-danger);（防整条删除的过度清理）', () => {
  for (const sel of ['.pitem .meta .key-broken {', '.plist-empty--error {', '.empty--error {']) {
    const blk = cssBlock(pmStyle, sel);
    assert.ok(blk.includes('color: var(--color-danger);'), `${sel} 块内 var 引用丢失或形态漂移`);
    assert.ok(!blk.includes('#'), `${sel} 块内出现硬编码色值`);
  }
});
check('G5-02d bare var(--color-danger) 引用计数快照钉 === 6（清理位 3 + 既有 color-mix/color 3）', () => {
  assert.strictEqual(countOccurrences(pmFile, 'var(--color-danger)'), 6, 'bare 引用计数漂移（过度清理或新增未申报改动）');
});
check('G5-02e 负断言：全文件无 , #hex fallback 形态的 --color-* 引用（通用红线落点）', () => {
  assert.ok(!/--color-[a-z-]+,\s*#/.test(pmFile), '存在 --color-* 带 #hex fallback 的引用');
});
console.log('  ℹ️ G5-03 typecheck 验收门 = npm run typecheck（node+web+scripts+tdd 四段，命令形态，见点测试命令）');

console.log('\n── 契约脚本注册（两处）──');
check('注册 · scripts/selftest-static-list.txt 尾部含本脚本', () => {
  assert.ok(staticList.includes('scripts/tdd-config-core-g1-g5-verify.ts'), 'static list 未登记');
});
check('注册 · tsconfig.tdd.json include 含本脚本', () => {
  assert.ok(tsconfigTdd.includes('scripts/tdd-config-core-g1-g5-verify.ts'), 'tsconfig.tdd.json include 未登记');
});

void (async () => {
  await checkChain;
  console.log(`\n[G 配置页核心契约 · G1+G2+G3+G4+G5] 通过 ${pass} / 失败 ${fail}`);
  process.exit(fail === 0 ? 0 : 1);
})();
