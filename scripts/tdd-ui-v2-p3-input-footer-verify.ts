// tdd-ui-v2-p3-input-footer-verify.ts
// UI-v2 五点改版 round-001 点 P3「输入框底栏升级（模型全名去前缀 + 样板图控件 +
// 方角发送/充能变红中断钮）」契约卷
// （用例正本 = docs/plans/2026-11-29-ui-redesign-option-a-v2/implementation-plan.md 点 P3 用例清单 P3-T1～T17；
//   视觉 1:1 唯一基准 = docs/prototypes/ui-five-points-2026-11-29/option-a-zcode-native-v2.html
//   ——原型输入区底栏 .model-trigger（L399-409 全名 pill）/ .send-btn（L414-423 34×34 radius 9px）/
//   .stop-btn（L426-471 左→右充能 + ≥45% 反色 + 12×12 方块图标 + 停止提示气泡））。
// A 组：src/shared/composer-ui.ts 纯函数行为（真实 import 实测）；B/C 组：源码接线契约（静态锚点）；
// 需真窗才能验证的行为项（充能动画像素级/扫满派发时序/级联点击选型/悬停 title 渲染）映射到对应
// 源码接线锚点并标注用例号，真窗行为验证由 P9 CDP 统一收口（本卷不重复架真窗）。
// 形态对齐 tdd-ui-e-input-area-verify.ts / tdd-ui-v2-p1-welcome-workspace-verify.ts：
// check/readRel、`结果：N 通过 / M 失败` 末行、fail>0 则 process.exit(1)。
// 运行：npx tsx scripts/tdd-ui-v2-p3-input-footer-verify.ts
// （登记 scripts/selftest-static-list.txt 与 tsconfig.tdd.json 由 P9 统一登记，本卷不自钉登记）。

import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';

let pass = 0;
let fail = 0;
async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  try { await fn(); pass++; console.log(`  ✅ ${name}`); }
  catch (e) { fail++; console.log(`  ❌ ${name} — ${(e as Error).message}`); }
}
function readRel(p: string): string {
  const abs = path.resolve(__dirname, '..', p);
  if (!fs.existsSync(abs)) return '';
  return fs.readFileSync(abs, 'utf8');
}

const pms = readRel('src/renderer/components/chat/ProviderModelSelector.vue');
const tls = readRel('src/renderer/components/chat/ThinkingLevelSelector.vue');
const st = readRel('src/renderer/components/chat/SessionToolbar.vue');
// U2（2026-11-30）：中断钮（逻辑/模板/样式）迁入独立组件——下列 P3-T5/T6/T10~T12/X-1
// 读取目标随迁至 ab（断言字面零放松）；P3-T4/T13 同步单槽位互斥语义。
const ab = readRel('src/renderer/components/chat/AbortHoldButton.vue');
const ci = readRel('src/renderer/components/chat/ChatInput.vue');
const cp = readRel('src/renderer/pages/ChatPage.vue');
const holdSrc = readRel('src/renderer/composables/use-hold-action.ts');
const selftestSrc = readRel('scripts/selftest-session-model-selector.ts');
const composerGateSrc = readRel('scripts/tdd-composer-git-branch-verify.ts');

// composer-ui 纯函数模块装载（A 组；不存在时 A 组逐条红，B/C 组照常出卷）。
type ComposerUi = typeof import('../src/shared/composer-ui');
let ui: ComposerUi | null | undefined;
async function loadUi(): Promise<ComposerUi | null> {
  if (ui === undefined) {
    try { ui = await import('../src/shared/composer-ui'); }
    catch { ui = null; }
  }
  return ui;
}

// ── 切片器（形态同 tdd-ui-e-input-area-verify.ts）──
function cssBlock(src: string, selector: string, label: string): string {
  const m = new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`).exec(src);
  assert.ok(m, `${label}：样式规则 ${selector} 不存在`);
  return m[1];
}
function styleSlice(src: string, label: string): string {
  const at = src.indexOf('<style scoped>');
  assert.ok(at > -1, `${label}：缺 <style scoped> 块`);
  return src.slice(at);
}
function templateSlice(src: string, label: string): string {
  const from = src.indexOf('<template>');
  const to = src.indexOf('</template>');
  assert.ok(from > -1 && to > from, `${label}：缺 <template> 块`);
  return src.slice(from, to);
}
function buttonSliceByAnchor(src: string, anchor: string, label: string): string {
  const idx = src.indexOf(anchor);
  assert.ok(idx !== -1, `${label}：锚点 ${anchor} 缺失`);
  const from = src.lastIndexOf('<button', idx);
  const to = src.indexOf('</button>', idx);
  assert.ok(from > -1 && to > from, `${label}：<button> 切片失败`);
  return src.slice(from, to);
}

async function main(): Promise<void> {
console.log('=== A 组 · composer-ui 纯函数行为（真实 import） ===');

await check('P3-A1 ABORT_CHARGE_MIDPOINT_PCT === 45（P3-T6 阈值单源）', async () => {
  const m = await loadUi();
  assert.ok(m, 'src/shared/composer-ui.ts 模块不存在（纯逻辑单源未建）');
  assert.equal(m.ABORT_CHARGE_MIDPOINT_PCT, 45, `反色阈值应为 45（实际 ${m.ABORT_CHARGE_MIDPOINT_PCT}）`);
});

await check('P3-A2 isAbortChargeMidpoint 边界：44 假 / 45 真 / 46 真 / NaN 假 / Infinity 假 / -1 假 / 0 假 / 100 真', async () => {
  const m = await loadUi();
  assert.ok(m, 'composer-ui 模块不存在');
  assert.equal(m.isAbortChargeMidpoint(44), false, '44 应为假（< 阈值）');
  assert.equal(m.isAbortChargeMidpoint(45), true, '45 应为真（恰达阈值）');
  assert.equal(m.isAbortChargeMidpoint(46), true, '46 应为真（> 阈值）');
  assert.equal(m.isAbortChargeMidpoint(Number.NaN), false, 'NaN 应为假（非有限数不翻色）');
  assert.equal(m.isAbortChargeMidpoint(Number.POSITIVE_INFINITY), false, 'Infinity 应为假（非有限数不翻色）');
  assert.equal(m.isAbortChargeMidpoint(-1), false, '-1 应为假');
  assert.equal(m.isAbortChargeMidpoint(0), false, '0 应为假');
  assert.equal(m.isAbortChargeMidpoint(100), true, '100 应为真');
});

await check('P3-A3 formatModelTriggerDisplay：label 恒为模型全名，不含供应商名与「/」分隔符（P3-T1）', async () => {
  const m = await loadUi();
  assert.ok(m, 'composer-ui 模块不存在');
  const d = m.formatModelTriggerDisplay('RelayA', 't-glm-5.3-flash', false);
  assert.equal(d.label, 't-glm-5.3-flash', `label 应为模型全名（实际 ${JSON.stringify(d.label)}）`);
  assert.ok(!d.label.includes('RelayA'), 'label 混入供应商名（前缀回潮）');
  assert.ok(!d.label.includes('/'), 'label 混入「/」分隔符');
  assert.equal(d.showDefaultTag, false, '非跟随默认时不得出默认标记');
});

await check('P3-A4 formatModelTriggerDisplay：tooltip 含完整供应商与模型信息 + 生效时机；默认标记跟随 followsDefault（P3-T7/T8）', async () => {
  const m = await loadUi();
  assert.ok(m, 'composer-ui 模块不存在');
  const pinned = m.formatModelTriggerDisplay('RelayA', 't-glm-5.3-flash', false);
  assert.ok(pinned.tooltip.includes('RelayA'), 'tooltip 缺供应商名（悬停上下文丢失）');
  assert.ok(pinned.tooltip.includes('t-glm-5.3-flash'), 'tooltip 缺模型全名');
  assert.ok(pinned.tooltip.includes('下一条消息起生效'), 'tooltip 缺生效时机提示');
  const follow = m.formatModelTriggerDisplay('RelayA', 't-glm-5.3-flash', true);
  assert.equal(follow.showDefaultTag, true, '跟随默认时 showDefaultTag 应为真（P3-T7 默认标记）');
  assert.equal(follow.label, pinned.label, '跟随默认不改变 label');
  assert.ok(follow.tooltip.includes('RelayA') && follow.tooltip.includes('t-glm-5.3-flash'), '跟随默认 tooltip 仍须含供应商与模型全名');
});

await check('P3-A5 formatModelTriggerDisplay 空值兜底：无模型 → 「未选择」，不出「/」残段', async () => {
  const m = await loadUi();
  assert.ok(m, 'composer-ui 模块不存在');
  for (const [p, mid] of [[null, null], [undefined, ''], ['RelayA', '  ']] as const) {
    const d = m.formatModelTriggerDisplay(p, mid, true);
    assert.equal(d.label, '未选择', `空模型 label 应兜底「未选择」（输入 ${JSON.stringify([p, mid])}，实际 ${JSON.stringify(d.label)}）`);
    assert.ok(!d.label.includes('/'), '空模型 label 不得含「/」');
  }
});

await check('P3-A6 getAbortHintText：按住=充能中断中…N%（四舍五入+钳制），静息=长按 1 秒充能中断', async () => {
  const m = await loadUi();
  assert.ok(m, 'composer-ui 模块不存在');
  assert.equal(m.getAbortHintText(false, 0), '长按 1 秒充能中断', '静息文案被动');
  assert.equal(m.getAbortHintText(true, 37.4), '充能中断中… 37%', '按住文案/取整被动');
  assert.equal(m.getAbortHintText(true, 120), '充能中断中… 100%', '进度须钳制到 100');
  assert.equal(m.getAbortHintText(true, -5), '充能中断中… 0%', '负进度须钳制到 0');
});

// U2（2026-11-30）A 组增补：resolveComposerPrimaryAction 4 态 / shouldShowAbortControl 委托。
await check('U2-A7 resolveComposerPrimaryAction 空闲两态：空草稿 send-disabled / 有草稿（文本或附件）send-ready（U2-TC8）', async () => {
  const m = await loadUi();
  assert.ok(m, 'composer-ui 模块不存在');
  assert.ok(m.resolveComposerPrimaryAction, 'resolveComposerPrimaryAction 未导出');
  assert.equal(m.resolveComposerPrimaryAction({ sending: false, queueEnabled: false, hasDraftText: false, hasDraftAttachments: false }), 'send-disabled', '空草稿空闲态应禁发');
  assert.equal(m.resolveComposerPrimaryAction({ sending: false, queueEnabled: true, hasDraftText: '   '.trim().length > 0, hasDraftAttachments: false }), 'send-disabled', '纯空白草稿空闲态应禁发（trim）');
  assert.equal(m.resolveComposerPrimaryAction({ sending: false, queueEnabled: false, hasDraftText: true, hasDraftAttachments: false }), 'send-ready', '有文本空闲态应可发');
  assert.equal(m.resolveComposerPrimaryAction({ sending: false, queueEnabled: false, hasDraftText: false, hasDraftAttachments: true }), 'send-ready', '仅附件空闲态应可发');
});

await check('U2-A8 resolveComposerPrimaryAction 发送中：队列关恒 abort / 队列开草稿空 abort·草稿非空 enqueue（U2-TC9/TC10）', async () => {
  const m = await loadUi();
  assert.ok(m, 'composer-ui 模块不存在');
  assert.equal(m.resolveComposerPrimaryAction({ sending: true, queueEnabled: false, hasDraftText: true, hasDraftAttachments: true }), 'abort', '队列关运行中有草稿也须 abort');
  assert.equal(m.resolveComposerPrimaryAction({ sending: true, queueEnabled: false, hasDraftText: false, hasDraftAttachments: false }), 'abort', '队列关运行中无草稿应 abort');
  assert.equal(m.resolveComposerPrimaryAction({ sending: true, queueEnabled: true, hasDraftText: false, hasDraftAttachments: false }), 'abort', '队列开运行中草稿空应 abort（发送清草稿后原地中断）');
  assert.equal(m.resolveComposerPrimaryAction({ sending: true, queueEnabled: true, hasDraftText: true, hasDraftAttachments: false }), 'enqueue', '队列开运行中有文本应 enqueue');
  assert.equal(m.resolveComposerPrimaryAction({ sending: true, queueEnabled: true, hasDraftText: false, hasDraftAttachments: true }), 'enqueue', '队列开运行中仅附件应 enqueue');
});

await check('U2-A9 shouldShowAbortControl 8 态真值表（委托 4 态单源，语义恒等 === \'abort\'）', async () => {
  const m = await loadUi();
  assert.ok(m, 'composer-ui 模块不存在');
  assert.ok(m.shouldShowAbortControl, 'shouldShowAbortControl 未导出');
  const table: Array<[boolean, boolean, boolean, boolean]> = [
    // [sending, queueEnabled, hasDraft, expected]
    [false, false, false, false], [false, false, true, false],
    [false, true, false, false], [false, true, true, false],
    [true, false, false, true], [true, false, true, true],
    [true, true, false, true], [true, true, true, false],
  ];
  for (const [sending, queueEnabled, hasDraft, want] of table) {
    assert.equal(m.shouldShowAbortControl(sending, queueEnabled, hasDraft), want, `真值表失配（sending=${sending}, queue=${queueEnabled}, draft=${hasDraft}）`);
    assert.equal(
      m.resolveComposerPrimaryAction({ sending, queueEnabled, hasDraftText: hasDraft, hasDraftAttachments: false }) === 'abort',
      want,
      `abort 判定与 shouldShowAbortControl 委托不一致（sending=${sending}, queue=${queueEnabled}, draft=${hasDraft}）`,
    );
  }
});

console.log('\n=== B 组 · 模型触发按钮（P3-T1/T2/T7/T8） ===');

await check('P3-T1 触发按钮移除供应商前缀与分隔符：model-trigger__provider / model-trigger__sep 死类零残留，label 由 formatModelTriggerDisplay 单源输出', () => {
  assert.ok(pms, 'ProviderModelSelector.vue 不存在');
  assert.ok(!pms.includes('model-trigger__provider'), '残留 model-trigger__provider（供应商前缀回潮）');
  assert.ok(!pms.includes('model-trigger__sep'), '残留 model-trigger__sep（「/」分隔符回潮）');
  assert.ok(pms.includes('formatModelTriggerDisplay'), '未接入 composer-ui formatModelTriggerDisplay（去前缀逻辑未单源）');
  const tpl = templateSlice(pms, 'ProviderModelSelector');
  assert.ok(tpl.includes('triggerDisplay.label'), '模板未渲染 triggerDisplay.label（全名输出断链）');
});

await check('P3-T1 常规长度不截断：.model-trigger max-width 放宽至 min(24rem, 46vw) + 单行省略兜底', () => {
  const block = cssBlock(pms, '.model-trigger', '模型触发钮');
  assert.ok(block.includes('max-width: min(24rem, 46vw)'), 'max-width 未放宽到 min(24rem, 46vw)（常规长度即截断回归）');
  assert.ok(block.includes('white-space: nowrap') || block.includes('nowrap'), '触发钮缺 nowrap（长名单行兜底）');
  assert.ok(block.includes('height: 30px'), '触发钮缺 height: 30px（样板图控件尺寸 1:1）');
  assert.ok(block.includes('padding: 0 10px'), '触发钮 padding 未对齐样板图（0 10px）');
});

await check('P3-T2 级联开关与选型回调接线在场：toggleOpen→.cascade、selectModel→setActiveSessionProviderModel', () => {
  assert.ok(pms.includes('function toggleOpen'), '缺 toggleOpen（级联展开断链）');
  assert.ok(pms.includes('class="cascade"'), '缺 .cascade 级联容器（两列菜单断链）');
  // U3b（2026-11-30）在 await 前插入旧值捕获三行+注释，head→call 实距 449——窗口 240→600
  // 放宽容量（仍须有界：保持「调用就在 selectModel 函数头附近」的就近性约束不松动）。
  assert.ok(/async function selectModel[\s\S]{0,900}setActiveSessionProviderModel/.test(pms), 'selectModel 未接 setActiveSessionProviderModel（选型回调断链）');
  assert.ok(pms.includes('aria-haspopup'), '触发钮缺 aria-haspopup（可达性退化）');
});

await check('P3-T7 「默认」标记保留且仅 followsDefault 时渲染（去前缀不误删标记）', () => {
  const tpl = templateSlice(pms, 'ProviderModelSelector');
  assert.ok(/v-if="followsDefault"[^>]*class="model-trigger__tag"|class="model-trigger__tag"[^>]*v-if="followsDefault"/.test(tpl.replace(/\n\s*/g, ' ')), '触发钮缺 v-if="followsDefault" 的默认标记（P3-T7 回归）');
  assert.ok(tpl.includes('>默认<'), '默认标记文案丢失');
});

await check('P3-T8 极长模型名单行省略 + title 完整上下文：.model-trigger__model 单行省略，:title 绑 tooltip（含供应商+模型）', () => {
  const block = cssBlock(pms, '.model-trigger__model', '模型名 span');
  assert.ok(block.includes('overflow: hidden') && block.includes('text-overflow: ellipsis'), '模型名缺单行省略（极长名撑裂底栏回归）');
  const tpl = templateSlice(pms, 'ProviderModelSelector');
  assert.ok(tpl.includes(':title="triggerDisplay.tooltip"'), '触发钮 :title 未绑定 tooltip（悬停丢供应商上下文）');
});

await check('P3-T7 accent 突出语义保留（E2-03 同源）：accent 描边 + accent 弱底 + accent-strong 文字', () => {
  const block = cssBlock(pms, '.model-trigger', '模型触发钮');
  assert.ok(block.includes('border: 1px solid var(--color-accent)'), 'accent 描边丢失');
  assert.ok(/background:\s*color-mix\(in srgb, var\(--color-accent\)/.test(block), 'accent 弱底（color-mix）丢失');
  assert.ok(block.includes('color: var(--color-accent-strong)'), 'accent-strong 文字丢失');
});

console.log('\n=== C 组 · 发送/中断按钮（P3-T3～T6/T9～T13/T16） ===');

await check('P3-T3 发送钮 34×34px、border-radius: 9px 方角方块（原型 .send-btn 1:1；不再 50% 圆形）', () => {
  const styleAt = ci.indexOf('<style scoped>');
  assert.ok(styleAt > -1, 'ChatInput 缺样式块');
  const rule = /button\s*\{[^}]*\}/.exec(ci.slice(styleAt))?.[0] ?? '';
  assert.ok(rule.includes('width: 34px') && rule.includes('height: 34px'), '发送钮非 34×34px');
  assert.ok(rule.includes('border-radius: 9px'), '发送钮圆角非 9px（退回圆形或尺寸偏离）');
  assert.ok(!rule.includes('50%'), '发送钮残留 border-radius: 50%（圆形未退场）');
  assert.ok(rule.includes('background: var(--color-btn-ink)'), '发送钮底色未走 ink 语义对');
  assert.ok(rule.includes('color: var(--color-on-btn-ink)'), '发送钮字色未走 ink 语义对');
  const tpl = buttonSliceByAnchor(ci, 'data-testid="chat-send-button"', '发送钮');
  assert.ok(tpl.includes('@click="submit"'), '发送钮 @click="submit" 断链');
  assert.ok(tpl.includes('aria-label="发送"'), '发送钮缺 aria-label「发送」');
});

await check('P3-T9 空输入且无附件禁发：:disabled 判定字面 + submit 早退分支在场（P3-T9 静态侧）', () => {
  assert.ok(ci.includes(':disabled="disabled || (!modelValue.trim() && !hasAttachments)"'), '发送钮 :disabled 判定被动（空输入不禁发回归）');
  assert.ok(/function submit\(\): void \{[\s\S]{0,200}\n\}/.test(ci), '缺 submit 函数');
  const fn = /function submit\(\): void \{[\s\S]*?\n\}/.exec(ci)?.[0] ?? '';
  assert.ok(fn.includes('if (props.disabled) return;') && fn.includes('!props.modelValue.trim() && !props.hasAttachments'), 'submit 早退分支被动');
  assert.ok(/button:disabled\s*\{[^}]*opacity:\s*0\.5/.test(ci), 'button:disabled opacity 0.5 被动（E1-03 同源）');
});

await check('P3-T4 发送中：发送钮 v-show 原位隐藏（不卸载）+ 中断钮（U2 迁 AbortHoldButton）v-if="sending" 同位接管（单槽位严格互斥，双钮不并存）', async () => {
  assert.ok(/v-show="!hideSend"/.test(ci), '发送钮未用 v-show（卸载语义会丢 DOM 稳定性/中断钮同位接管）');
  const btn = buttonSliceByAnchor(ci, 'data-testid="chat-send-button"', '发送钮');
  assert.ok(!/v-if=/.test(btn), '发送钮不得用 v-if（卸载重挂回归）');
  // U2：中断钮随迁独立组件 AbortHoldButton.vue（避免污染 ChatInput 裸 button 样式块）。
  assert.ok(ab, 'AbortHoldButton.vue 不存在（U2 迁移断链）');
  const abortAt = ab.indexOf('class="ctl__btn ctl__btn--abort"');
  assert.ok(abortAt > -1, 'AbortHoldButton 缺中断钮');
  const wrapAt = ab.lastIndexOf('<div', abortAt);
  assert.ok(/v-if="sending"/.test(ab.slice(wrapAt, abortAt)), '中断钮容器缺 v-if="sending"（空闲态残留中断钮）');
  assert.ok(!st.includes('ctl__btn--abort'), 'SessionToolbar 仍残留中断钮（U2 迁出未净）');
  // U2（round-001 B7 同步注）：hide-send 由 showAbortControl（slotAction === 'abort'）驱动；队列开+草稿
  // 非空时 showAbortControl=false → 槽位切回入队发送钮（单值互斥，绝不并排）。
  assert.ok(/:hide-send="showAbortControl"/.test(cp), 'ChatPage 缺 hide-send=showAbortControl（U2 单槽位互斥信号）');
  const frAt = cp.indexOf('<template #footer-right>');
  assert.ok(frAt > -1, 'ChatPage 缺 #footer-right 插槽');
  const frSeg = cp.slice(frAt, cp.indexOf('</template>', frAt));
  // R3-H1（2026-12-01，round-002 R2-P1a）：M4 后挂载增 :session-key="activeSessionId"（ChatPage.vue:733），
  //   契约锚同步至现形态（照 tdd-u2 同款），保留 :sending/@abort 绑定断言。
  // A4（2026-12-05 裁决 R1 同步）：挂载增 :background-task-count="store.activeBackgroundTaskCount"
  //（诚实连带中止提示数据源）；其余绑定字面零变化。
  assert.ok(/<AbortHoldButton :sending="showAbortControl" :session-key="activeSessionId" :background-task-count="store\.activeBackgroundTaskCount" @abort="abort" \/>/.test(frSeg), '#footer-right 未挂 <AbortHoldButton :sending :session-key :background-task-count @abort（A4 R1 同步形态）');
  // showAbortControl 派生链：primaryAction === 'abort' ← resolveComposerPrimaryAction（4 输入含 queueEnabled）。
  // round-001 B7 批撞钉最小同步（R1-P1-10 / B2 批申报变更）：槽位 UI 态单一真相源由 4 态
  // primaryAction 收敛为 5 态 slotAction（旧双真相源移除），派生字面随迁；断言语义不变。
  assert.ok(/const showAbortControl = computed\(\(\) => slotAction\.value === 'abort'\);/.test(cp), 'showAbortControl 未由 slotAction 派生');
  assert.ok(/const slotAction = computed\(\(\) => resolveComposerSlotAction\(\{[\s\S]{0,520}?queueEnabled: queueEnabled\.value[\s\S]{0,520}?\}\)/.test(cp), 'slotAction 未喂 queueEnabled（队列语义断链）');
  // A4（2026-12-05 裁决 R1 同步，P3-T4 扩）：getAbortHintText 3 参形态——n=0 缺省回退不变
  //（两参既有调用 100% 兼容）、n>0 静息显连带中止提示、按住中充能百分比优先。
  const uiMod = await import('../src/shared/composer-ui');
  assert.equal(uiMod.getAbortHintText(false, 0), '长按 1 秒充能中断', 'n=0 静息回退被动（A4 R1 零回归破坏）');
  assert.equal(uiMod.getAbortHintText(true, 37.4), '充能中断中… 37%', '按住文案被动');
  assert.equal(uiMod.getAbortHintText(false, 0, 0), '长按 1 秒充能中断', '显式 n=0 回退被动');
  assert.equal(uiMod.getAbortHintText(false, 0, 2), '中止主回合将同时中止运行中的 2 个后台子任务', 'n>0 静息缺连带中止提示');
  assert.equal(uiMod.getAbortHintText(true, 60, 2), '充能中断中… 60%', '按住中充能百分比被连带提示覆盖');
  assert.equal(uiMod.getAbortTitleText(0), '长按 1 秒中断', 'title n=0 零回归');
  assert.equal(uiMod.getAbortTitleText(2), '长按 1 秒中断（中止主回合将同时中止运行中的 2 个后台子任务）', 'title n>0 缺连带提示');
});

await check('P3-T13 队列开启单槽位语义（U2 重定义）：enqueue-mode=primaryAction === \'enqueue\' 传递 + hide-send 由同一 4 态派生（队列开草稿非空 → 入队发送钮，槽内互斥）', () => {
  const expr = /:hide-send="([^"]+)"/.exec(cp)?.[1] ?? '';
  assert.equal(expr, 'showAbortControl', `hide-send 表达式须恰为 showAbortControl（实际 ${expr}；U2 起槽位互斥由 4 态单源派生）`);
  assert.ok(/:enqueue-mode="slotAction === 'enqueue'"/.test(cp), 'ChatPage 缺 :enqueue-mode="slotAction === \'enqueue\'"（入队态 title 提示断链）');
  assert.ok(/enqueueMode\?: boolean;/.test(ci), 'ChatInput 缺 enqueueMode prop（入队语义无法传入）');
  // 队列维度经 primaryAction 输入进入判定（queueEnabled 进 resolveComposerPrimaryAction）。
  assert.ok(/queueEnabled\.value,/.test(cp), 'primaryAction 缺 queueEnabled 输入（队列开运行中入队切换断链）');
});

await check('P3-T5 充能层从左到右扫满：.ctl__abort-fill width 绑定 holdProgress + 90deg danger 渐变（零硬编码色）（U2 起读 AbortHoldButton）', () => {
  assert.ok(ab.includes('ctl__abort-fill'), '缺充能层 span');
  assert.ok(/width: `\$\{abortHoldProgress\}%`/.test(ab), '充能宽度未绑定 abortHoldProgress');
  const fill = cssBlock(ab, '.ctl__abort-fill', '充能层');
  assert.ok(
    fill.includes('linear-gradient(90deg, var(--color-danger) 0%, var(--color-danger-ink) 100%)'),
    '充能渐变非「左→右 danger→danger-ink」原型基准配方（option-a-zcode-native-v2 L451；方向错误或硬编码色）',
  );
  assert.ok(fill.includes('border-radius: inherit'), '充能层缺 border-radius: inherit（方角钮下露直角）');
  assert.ok(fill.includes('pointer-events: none'), '充能层未隔离指针事件');
});

await check('P3-T5/T10 按住即扫（transition: none）/松手平滑回退（width 140ms var(--ease-out)）（U2 起读 AbortHoldButton）', () => {
  assert.ok(/\.ctl__btn--abort-holding \.ctl__abort-fill\s*\{[^}]*transition:\s*none/.test(ab), '按住时充能层未禁用过渡（扫充滞后回归）');
  const fill = cssBlock(ab, '.ctl__abort-fill', '充能层');
  assert.ok(fill.includes('transition: width 140ms var(--ease-out)'), '松手回退缺 width 140ms var(--ease-out) 平滑过渡');
  assert.ok(/@media \(prefers-reduced-motion: reduce\)[\s\S]*transition:\s*none/.test(styleSlice(ab, 'AbortHoldButton')), '缺 reduced-motion 禁过渡（全局红线）');
});

await check('P3-T5 充能时长单源 1000ms：useHoldAction 默认 durationMs=1000 且 AbortHoldButton 未覆写（U2 起读 AbortHoldButton）', () => {
  assert.ok(holdSrc.includes('options.durationMs ?? 1000'), 'use-hold-action 默认时长非 1000ms（阈值改坏回归）');
  assert.ok(ab.includes("useHoldAction(() => emit('abort'))"), 'AbortHoldButton 未以默认 1000ms 挂 useHoldAction');
  assert.ok(!/useHoldAction\([\s\S]{0,80}durationMs/.test(ab), 'AbortHoldButton 覆写 durationMs（长按阈值被改）');
});

await check('P3-T6 充能 ≥45% 中央方块翻白：ctl__btn--abort-mid 类绑定 isAbortChargeMidpoint(abortHoldProgress) + color: var(--color-on-danger)（U2 起读 AbortHoldButton）', () => {
  assert.ok(/'ctl__btn--abort-mid':\s*isAbortChargeMidpoint\(abortHoldProgress\)/.test(ab), '缺 mid 类绑定 isAbortChargeMidpoint(abortHoldProgress)');
  const mid = cssBlock(ab, '.ctl__btn--abort-mid', '反色态');
  assert.ok(mid.includes('color: var(--color-on-danger)'), '反色态字色未走 var(--color-on-danger)（翻白回归）');
});

await check('P3-T6 中断钮为 34×34px / radius 9px 方块 + 12×12 中央停止方块图标（ctl__abort-icon，background: currentColor）（U2 起读 AbortHoldButton）', () => {
  const abort = cssBlock(ab, '.ctl__btn--abort', '中断钮');
  assert.ok(abort.includes('width: 34px') && abort.includes('height: 34px'), '中断钮非 34×34px（与发送钮不同位等尺寸）');
  assert.ok(abort.includes('border-radius: 9px'), '中断钮圆角非 9px');
  assert.ok(abort.includes('padding: 0'), '中断钮未清 padding（34px 框被挤压）');
  assert.ok(ab.includes('ctl__abort-icon'), '缺中央停止方块图标 span');
  const icon = cssBlock(ab, '.ctl__abort-icon', '停止方块');
  assert.ok(icon.includes('width: 12px') && icon.includes('height: 12px'), '停止方块非 12×12px');
  assert.ok(icon.includes('border-radius: 2.5px'), '停止方块圆角非 2.5px');
  assert.ok(icon.includes('background: currentColor'), '停止方块底色未随 currentColor（反色联动断链）');
});

await check('P3-T10/T11/T12 9 件套指针/键盘/失焦绑定完整保留（提前松手/移出/取消/失焦全取消；U2 起读 AbortHoldButton；A4 R1 同步：title 动态绑定 abortTitle）', () => {
  for (const binding of [
    '@pointerdown.prevent="onAbortPointerDown"',
    '@pointermove="onAbortPointerMove"',
    '@pointerup="onAbortPointerUp"',
    '@pointerleave="onAbortPointerLeave"',
    '@pointercancel="onAbortPointerCancel"',
    '@keydown="onAbortKeydown"',
    '@keyup="onAbortKeyup"',
    '@blur="onAbortBlur"',
    // A4（2026-12-05 裁决 R1 同步）：title 由静态「长按 1 秒中断」改 :title="abortTitle" 动态
    //（n>0 时含连带中止提示；getAbortTitleText(0) 与原字面逐字一致——行为断言在 P3-T4）。
    ':title="abortTitle"',
  ]) {
    assert.ok(ab.includes(binding), `中断钮缺绑定/属性 ${binding}`);
  }
  assert.ok(ab.includes('watch(() => props.sending, (v) => { if (!v) resetAbortHold(); });'), '缺 sending 翻 false 防幽灵中断 watch');
  assert.ok(holdSrc.includes("window.addEventListener('blur', resetHold)"), 'composable 缺窗口失焦取消监听（T12 异常路径回归）');
  assert.ok(!ab.includes("@click=\"emit('abort')\""), '单击中断旧路径回潮');
});

await check('P3-T16 键盘 Space/Enter 长按：composable repeat 屏蔽 + Space/Enter 限定（行为面由 tdd-hold-abort-verify B 组钉）', () => {
  const kd = /function onKeydown[\s\S]*?\n  \}/.exec(holdSrc)?.[0] ?? '';
  assert.ok(kd.includes('e.repeat'), 'onKeydown 未屏蔽 key repeat（长按连发误判）');
  assert.ok(kd.includes("' '") && kd.includes("'Enter'"), 'onKeydown 未限定 Space/Enter');
});

await check('P3-T17 全局 Esc 急停：ChatPage onGlobalKeydown Escape + sending 守卫 + abort 调用 + 避让判定在场', () => {
  const fn = /function onGlobalKeydown[\s\S]*?\n\}/.exec(cp)?.[0] ?? '';
  assert.ok(fn.includes("'Escape'"), '全局 keydown 未处理 Escape（急停断链）');
  assert.ok(fn.includes('sending.value'), '急停缺 sending 守卫');
  assert.ok(fn.includes('abort()'), '急停未调 abort');
  assert.ok(cp.includes('function escConsumerOpen'), '缺 Esc 避让判定（弹窗开时误急停）');
});

console.log('\n=== D 组 · 样板图控件统一对齐（P3-T14/T15）与旧契约同步锚 ===');

await check('P3-T14 运行中切权限即时生效通道零退化：权限钮/附件钮保留 :disabled="sending" 恰 2 处，选择器不被 sending 禁用', () => {
  // P4（2026-12-01）：附件钮解锁 sending 锁（改锁 toolbarBridgeLocked）——sending 禁用恰 1 处（ContextButton）。
  assert.equal((st.match(/:disabled="sending"/g) ?? []).length, 1, 'sending 禁用数被动（应为恰 1 处：ContextButton）');
  assert.ok(st.includes(':disabled="toolbarBridgeLocked"'), '附件钮缺 toolbarBridgeLocked 锁（P4 桥接只读门）');
  assert.ok(st.includes('<ProviderModelSelector'), '缺模型选择器挂载');
  assert.ok(st.includes('<ThinkingLevelSelector />'), '缺思考选择器挂载');
  assert.ok(!st.includes('ProviderModelSelector :disabled'), '模型选择器被 sending 禁用（运行中切档断链）');
  assert.ok(/async function onPermissionChange[\s\S]{0,300}setActiveSessionPermissionMode/.test(st), '权限切换回调断链');
});

await check('P3-T15 模型/思考「下一条消息起生效」提示与档位保留：两 foot 文案 + 全部档位（含工作流 Beta）', () => {
  assert.ok(pms.includes('下一条消息起生效'), '模型级联缺生效提示（P3-T15 回归）');
  assert.ok(tls.includes('下一条消息起生效'), '思考菜单缺生效提示（P3-T15 回归）');
  for (const v of ["'auto'", "'low'", "'medium'", "'high'", "'xhigh'", "'max'", "'ultracode'"]) {
    assert.ok(tls.includes(`value: ${v}`), `思考档位缺 ${v}（档位丢失回归）`);
  }
  assert.ok(tls.includes('Beta'), '工作流 Beta 标丢失');
  assert.ok(/async function onSelect[\s\S]{0,300}setActiveSessionThinkingLevel/.test(tls), '思考切换回调断链');
});

await check('P3-T15 思考触发钮对齐样板图控件：.tl-btn height 30px / padding 0 10px / radius-sm / color-border / panel-soft', () => {
  const block = cssBlock(tls, '.tl-btn', '思考触发钮');
  assert.ok(block.includes('height: 30px'), 'tl-btn 缺 height: 30px');
  assert.ok(block.includes('padding: 0 10px'), 'tl-btn padding 未对齐样板图（0 10px）');
  assert.ok(block.includes('border-radius: var(--radius-sm)'), 'tl-btn 圆角未对齐 var(--radius-sm)');
  assert.ok(block.includes('border: 1px solid var(--color-border)'), 'tl-btn 描边未走 var(--color-border)');
  assert.ok(block.includes('background: var(--color-panel-soft)'), 'tl-btn 底色未走 var(--color-panel-soft)');
});

await check('旧契约同步锚①：selftest-session-model-selector.ts 已改断言「无供应商前缀 + formatModelTriggerDisplay」', () => {
  assert.ok(selftestSrc, 'selftest-session-model-selector.ts 不存在');
  assert.ok(selftestSrc.includes("!pms.includes('model-trigger__provider')"), 'selftest 未同步「无供应商前缀」断言（两卷漂移）');
  assert.ok(selftestSrc.includes('formatModelTriggerDisplay'), 'selftest 未锚定 formatModelTriggerDisplay 接线');
  assert.ok(!selftestSrc.includes("'触发器显示 供应商名 / 模型ID + ⌃'"), 'selftest 残留旧「供应商名 / 模型ID」断言');
});

await check('旧契约同步锚②：tdd-composer-git-branch-verify.ts 发送钮断言已改 border-radius: 9px', () => {
  assert.ok(composerGateSrc, 'tdd-composer-git-branch-verify.ts 不存在');
  assert.ok(composerGateSrc.includes("rule.includes('border-radius: 9px')"), 'composer 闸门未同步 9px 方角断言（两卷漂移）');
  assert.ok(!composerGateSrc.includes("assert.ok(rule.includes('border-radius: 50%')"), 'composer 闸门残留圆形断言');
});

console.log('\n=== 全局红线回声 · 本点触碰样式段零硬编码色 ===');

await check('X-1 中断钮相关新增样式零 #hex / rgb()（U2 起读 AbortHoldButton，.ctl__btn--abort 起）', () => {
  const style = styleSlice(ab, 'AbortHoldButton');
  const segment = style.slice(style.indexOf('.ctl__btn--abort {'));
  const bad = segment.match(/#[0-9a-fA-F]{3,8}\b|\brgba?\(/g) || [];
  assert.deepEqual(bad, [], `中断钮样式段发现硬编码色：${bad.join(', ')}`);
});

await check('X-2 模型触发钮样式段（.model-trigger → .cascade 前）零 #hex / rgb()', () => {
  const seg = styleSlice(pms, 'ProviderModelSelector');
  const from = seg.indexOf('.model-trigger {');
  const to = seg.indexOf('.cascade {');
  assert.ok(from > -1 && to > from, '样式段切片失败');
  const bad = seg.slice(from, to).match(/#[0-9a-fA-F]{3,8}\b|\brgba?\(/g) || [];
  assert.deepEqual(bad, [], `模型触发钮样式段发现硬编码色：${bad.join(', ')}`);
});

await check('X-3 ChatInput button 规则块零 #hex / rgb()（ink 对语义色保持）', () => {
  const styleAt = ci.indexOf('<style scoped>');
  const rule = /button\s*\{[^}]*\}/.exec(ci.slice(styleAt))?.[0] ?? '';
  const bad = rule.match(/#[0-9a-fA-F]{3,8}\b|\brgba?\(/g) || [];
  assert.deepEqual(bad, [], `发送钮样式块发现硬编码色：${bad.join(', ')}`);
});

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
}

void main();
