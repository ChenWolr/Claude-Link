// tdd-ui-polish-u2-single-send-slot-verify.ts
// U2（2026-11-30 UI polish 八项）契约脚本：发送后发送按钮原地变为中断按钮（不额外多出按钮）。
// 用例正本 = docs/plans/2026-11-30-ui-polish-8items/02-test-cases.md §U2（U2-TC1~TC15）
// 实现基准 = docs/plans/2026-11-30-ui-polish-8items-plan.md 点 U2 节（裁决 D2：4 态单源）
// 行为规范 = docs/plans/2026-11-30-ui-polish-8items/00-behavior-spec.md §U2
//
// 覆盖形态（出卷隔离约定）：
//   A 组 = resolveComposerPrimaryAction 4 态纯函数 Node 行为直测（U2-TC8/TC9/TC10/TC13 全量
//          边界 + shouldShowAbortControl 8 态真值表委托 + 16 态全组合单值性/一致性性质检查；
//          shared 导出保留供 P8/既有卷复用——ChatPage 消费面已于 R1-P1-10 切至 5 态单源）。
//   B 组 = AbortHoldButton.vue（新组件）/ SessionToolbar.vue（移除中断钮）/ ChatInput.vue
//          （34×34 单槽位 + enqueueMode）/ ChatPage.vue（slotAction 5 态接线——R1-P1-10
//          最小同步，断言零放松）的结构契约
//          （U2-TC1~TC7/TC11/TC12/TC14/TC15 的结构侧）。
//   U2-TC1~TC7/TC11~TC15 的真窗 CDP 行为半由收口点 scripts/cdp-ui-polish-8items-e2e.mjs
//   U2 段统一覆盖（本点不执行任何 CDP E2E）。
//   登记归收口点（selftest-static-list.txt / tsconfig.tdd.json 由 p-W6 统一登记）。
// 形态对齐 tdd-ui-polish-u1-workdir-verify.ts / tdd-ui-v2-p3-input-footer-verify.ts：
// async check/readRel、`结果：N 通过 / M 失败` 末行、fail>0 则 process.exit(1)。
// 运行：node node_modules/tsx/dist/cli.mjs scripts/tdd-ui-polish-u2-single-send-slot-verify.ts

import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';

let pass = 0;
let fail = 0;
async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  try { await fn(); pass++; console.log(`  ✅ ${name}`); }
  catch (e) { fail++; console.log(`  ❌ ${name} — ${(e as Error).message.split('\n')[0]}`); }
}
function readRel(p: string): string {
  const abs = path.resolve(__dirname, '..', p);
  if (!fs.existsSync(abs)) return '';
  return fs.readFileSync(abs, 'utf8');
}

// ── 切片器（形态同 tdd-ui-v2-p3-input-footer-verify.ts）──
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

const st = readRel('src/renderer/components/chat/SessionToolbar.vue');
const ci = readRel('src/renderer/components/chat/ChatInput.vue');
const cp = readRel('src/renderer/pages/ChatPage.vue');
const ab = readRel('src/renderer/components/chat/AbortHoldButton.vue');
const holdSrc = readRel('src/renderer/composables/use-hold-action.ts');

async function main(): Promise<void> {
console.log('=== U2 · A 组 resolveComposerPrimaryAction 4 态行为（Node 直测，U2-TC8/TC9/TC10/TC13） ===');

// composer-ui 纯函数模块装载（形态对齐 p3-input-footer「缺失不崩、逐条红」容错）。
type ComposerUi = typeof import('../src/shared/composer-ui');
let ui: ComposerUi | null | undefined;
async function loadUi(): Promise<ComposerUi | null> {
  if (ui === undefined) {
    try { ui = await import('../src/shared/composer-ui'); }
    catch { ui = null; }
  }
  return ui;
}

await check('U2-TC8① 空闲纯空白："   \\n\\t" 无附件 → send-disabled（漏 trim 即红）', async () => {
  const m = await loadUi();
  assert.ok(m, 'src/shared/composer-ui.ts 模块不存在或装载失败');
  assert.equal(typeof m.resolveComposerPrimaryAction, 'function', 'resolveComposerPrimaryAction 未导出');
  assert.equal(
    m.resolveComposerPrimaryAction({ sending: false, queueEnabled: false, hasDraftText: '   \n\t'.trim().length > 0, hasDraftAttachments: false }),
    'send-disabled',
    '纯空白草稿不得按有草稿处理（trim 缺失回归）',
  );
  assert.equal(
    m.resolveComposerPrimaryAction({ sending: false, queueEnabled: true, hasDraftText: false, hasDraftAttachments: false }),
    'send-disabled',
    '完全空草稿空闲态应为 send-disabled',
  );
});

await check('U2-TC8② 空闲仅附件：空文本 + 1 附件 → send-ready（漏计附件即红）；有文本 → send-ready', async () => {
  const m = await loadUi();
  assert.ok(m, 'composer-ui 模块不存在');
  assert.equal(
    m.resolveComposerPrimaryAction({ sending: false, queueEnabled: false, hasDraftText: false, hasDraftAttachments: true }),
    'send-ready',
    '仅附件草稿空闲态应可发送（send-ready）',
  );
  assert.equal(
    m.resolveComposerPrimaryAction({ sending: false, queueEnabled: true, hasDraftText: true, hasDraftAttachments: false }),
    'send-ready',
    '有文本草稿空闲态应为 send-ready',
  );
});

await check('U2-TC9 队列关运行中恒 abort：无草稿/有文本/仅附件/全有 4 组合全部 abort（漏 !queueEnabled 判定即红）', async () => {
  const m = await loadUi();
  assert.ok(m, 'composer-ui 模块不存在');
  const combos: Array<{ hasDraftText: boolean; hasDraftAttachments: boolean }> = [
    { hasDraftText: false, hasDraftAttachments: false },
    { hasDraftText: true, hasDraftAttachments: false },
    { hasDraftText: false, hasDraftAttachments: true },
    { hasDraftText: true, hasDraftAttachments: true },
  ];
  for (const c of combos) {
    assert.equal(
      m.resolveComposerPrimaryAction({ sending: true, queueEnabled: false, ...c }),
      'abort',
      `队列关运行中（${JSON.stringify(c)}）应恒为 abort（打字顶掉中断钮回归）`,
    );
  }
});

await check('U2-TC10 队列开运行中：空文本+1 附件 → enqueue；删附件（全空）→ 立刻回 abort', async () => {
  const m = await loadUi();
  assert.ok(m, 'composer-ui 模块不存在');
  assert.equal(
    m.resolveComposerPrimaryAction({ sending: true, queueEnabled: true, hasDraftText: false, hasDraftAttachments: true }),
    'enqueue',
    '运行中仅附件草稿应切入队态（漏计附件回归）',
  );
  assert.equal(
    m.resolveComposerPrimaryAction({ sending: true, queueEnabled: true, hasDraftText: false, hasDraftAttachments: false }),
    'abort',
    '附件移除后（草稿全空）应立刻复原中断态',
  );
  assert.equal(
    m.resolveComposerPrimaryAction({ sending: true, queueEnabled: true, hasDraftText: true, hasDraftAttachments: false }),
    'enqueue',
    '运行中有新文本应切入队态',
  );
  assert.equal(
    m.resolveComposerPrimaryAction({ sending: true, queueEnabled: true, hasDraftText: true, hasDraftAttachments: true }),
    'enqueue',
    '运行中文本+附件全有应切入队态',
  );
});

await check('U2-TC13 提交失败未清草稿保持 enqueue：失败后输入未变仍 enqueue；对照——提交成功清草稿同 tick 翻 abort（派生语义双向钉）', async () => {
  const m = await loadUi();
  assert.ok(m, 'composer-ui 模块不存在');
  // 提交失败：sending 未复位、队列仍开、草稿未被清 → 模式必须仍是 enqueue（不得闪跳回 abort）。
  assert.equal(
    m.resolveComposerPrimaryAction({ sending: true, queueEnabled: true, hasDraftText: true, hasDraftAttachments: true }),
    'enqueue',
    '提交失败未清草稿应稳定保持 enqueue（本地抢先 flag 误跳回归）',
  );
  // 对照：提交成功清空草稿的同一瞬间（sending 仍 true）→ 立即回 abort（原地变中断）。
  assert.equal(
    m.resolveComposerPrimaryAction({ sending: true, queueEnabled: true, hasDraftText: false, hasDraftAttachments: false }),
    'abort',
    '提交清草稿瞬间应立即翻回 abort',
  );
  // 派生纯度：同输入必同输出（无隐藏状态/计时器残留影响判定）。
  const a = m.resolveComposerPrimaryAction({ sending: true, queueEnabled: true, hasDraftText: true, hasDraftAttachments: false });
  const b = m.resolveComposerPrimaryAction({ sending: true, queueEnabled: true, hasDraftText: true, hasDraftAttachments: false });
  assert.equal(a, b, '同输入两次求解输出不一致（判定含隐藏状态）');
});

await check('U2-TC8/TC9 补充 shouldShowAbortControl 8 态真值表（委托 4 态实现）', async () => {
  const m = await loadUi();
  assert.ok(m, 'composer-ui 模块不存在');
  assert.equal(typeof m.shouldShowAbortControl, 'function', 'shouldShowAbortControl 未导出');
  // sending=false：4 组合恒 false（显示发送钮）。
  for (const [queueEnabled, hasDraft] of [[false, false], [false, true], [true, false], [true, true]] as const) {
    assert.equal(
      m.shouldShowAbortControl(false, queueEnabled, hasDraft),
      false,
      `空闲态（queue=${queueEnabled}, draft=${hasDraft}）应显示发送钮（false）`,
    );
  }
  // sending=true, queueEnabled=false：恒 true（无论是否有草稿）。
  assert.equal(m.shouldShowAbortControl(true, false, false), true, '队列关运行中无草稿应为 true');
  assert.equal(m.shouldShowAbortControl(true, false, true), true, '队列关运行中有草稿也应为 true（中断不被顶掉）');
  // sending=true, queueEnabled=true：无草稿 true / 有草稿 false。
  assert.equal(m.shouldShowAbortControl(true, true, false), true, '队列开运行中空草稿应为 true（原地中断）');
  assert.equal(m.shouldShowAbortControl(true, true, true), false, '队列开运行中有草稿应为 false（切入队发送钮）');
});

await check('U2 性质检查：16 态全组合输出恒为 4 态单值之一，且与 shouldShowAbortControl/enqueue 语义一致', async () => {
  const m = await loadUi();
  assert.ok(m, 'composer-ui 模块不存在');
  const LEGAL = new Set(['send-disabled', 'send-ready', 'abort', 'enqueue']);
  for (const sending of [false, true]) {
    for (const queueEnabled of [false, true]) {
      for (const hasDraftText of [false, true]) {
        for (const hasDraftAttachments of [false, true]) {
          const out = m.resolveComposerPrimaryAction({ sending, queueEnabled, hasDraftText, hasDraftAttachments });
          assert.ok(LEGAL.has(out), `输出 ${String(out)} 越出 4 态合法集（${JSON.stringify({ sending, queueEnabled, hasDraftText, hasDraftAttachments })}）`);
          const hasDraft = hasDraftText || hasDraftAttachments;
          // 单值一致性：abort 档与 shouldShowAbortControl 必须一致（单一输出，杜绝双钮并存）。
          assert.equal(
            out === 'abort',
            m.shouldShowAbortControl(sending, queueEnabled, hasDraft),
            `abort 判定与 shouldShowAbortControl 不一致（${JSON.stringify({ sending, queueEnabled, hasDraftText, hasDraftAttachments })}）`,
          );
          // enqueue 语义：当且仅当 sending && queueEnabled && hasDraft。
          assert.equal(
            out === 'enqueue',
            sending && queueEnabled && hasDraft,
            `enqueue 判定语义漂移（${JSON.stringify({ sending, queueEnabled, hasDraftText, hasDraftAttachments })} → ${out}）`,
          );
        }
      }
    }
  }
});

console.log('=== U2 · B 组 结构契约（单槽互斥 / 34×34 / 竞态清零 / 桥接只读） ===');

// ── U2-TC1/TC3/TC4 单槽互斥：ChatInput footer-right 恒定 34×34 单槽 + 发送钮 v-show 门 ──
await check('U2-TC1/TC5 footer-right 锁定恒定 34×34 单槽位：position:relative/居中/34×34/flex-shrink:0 且无 gap（零水平跳动结构前提）', async () => {
  assert.ok(ci, 'ChatInput.vue 不存在');
  const block = cssBlock(ci, '.chat-input__footer-right', '发送槽容器');
  for (const decl of ['position: relative', 'display: flex', 'align-items: center', 'justify-content: center', 'width: 34px', 'height: 34px', 'flex-shrink: 0']) {
    assert.ok(block.includes(decl), `.chat-input__footer-right 缺声明「${decl}」（单槽位恒定几何破功）`);
  }
  assert.ok(!/gap:/.test(block), 'footer-right 不得保留 gap（v-show 隐藏钮残留间隙会水平推移左胶囊）');
});

await check('U2-TC1 发送钮字面保留：v-show="!hideSend" + testid + :disabled 判定 + aria-label（裸 button 样式块零触碰）', async () => {
  assert.ok(/v-show="!hideSend"/.test(ci), '发送钮缺 v-show="!hideSend"（v-if 卸载语义回归）');
  assert.ok(ci.includes('data-testid="chat-send-button"'), '缺发送钮 testid');
  assert.ok(ci.includes(':disabled="disabled || (!modelValue.trim() && !hasAttachments)"'), '发送钮 :disabled 判定被动');
  assert.ok(ci.includes('aria-label="发送"'), '发送钮缺 aria-label「发送」');
  const rule = /button\s*\{[^}]*\}/.exec(ci.slice(ci.indexOf('<style scoped>')))?.[0] ?? '';
  assert.ok(rule.includes('width: 34px') && rule.includes('border-radius: 9px'), 'ChatInput 裸 button 样式块被触碰（红线）');
});

await check('U2-TC4 ChatInput 新增可选 enqueueMode prop + title 按 enqueueMode 切换（入队/发送两文案）', async () => {
  assert.ok(/enqueueMode\?: boolean;/.test(ci), 'ChatInput props 缺可选 enqueueMode?: boolean');
  assert.ok(/hideSend\?: boolean;/.test(ci), 'ChatInput 既有 hideSend prop 丢失');
  assert.ok(ci.includes("'加入队列（Enter）；Shift+Enter 换行'"), '缺入队态 title 文案');
  assert.ok(ci.includes("'发送（Enter）；Shift+Enter 换行'"), '缺发送态 title 文案');
  assert.ok(/:title="enqueueMode \?/.test(ci), 'title 未按 enqueueMode 三元切换');
});

await check('U2-TC2/TC3/TC4 ChatPage 接线：slotAction 5 输入（R1-P1-10 单一真相源同步）+ showAbortControl + :hide-send/:enqueue-mode + #footer-right 挂 AbortHoldButton', async () => {
  assert.ok(cp, 'ChatPage.vue 不存在');
  assert.ok(cp.includes("from '../components/chat/AbortHoldButton.vue'"), 'ChatPage 未导入 AbortHoldButton');
  // R1-P1-10（2026-12-03 round1 评审）最小同步（计划 §6.2 #9，断言零放松）：ChatPage 槽位
  // 单一真相源由旧 4 态 primaryAction 切至 5 态 resolveComposerSlotAction——输入面在原 4 输入
  //（sending/queueEnabled/draftText.trim/draftAttachments.length）上加 isEditingValidTarget
  //（编辑态提交槽优先），单槽双真相源（primaryAction+slotAction 并存）必红。
  assert.ok(cp.includes('resolveComposerSlotAction'), 'ChatPage 未导入 resolveComposerSlotAction（5 态槽位单源缺失）');
  assert.ok(!/const primaryAction = computed/.test(cp) && !cp.includes('resolveComposerPrimaryAction'), 'ChatPage 仍消费旧 4 态 primaryAction（单槽双真相源并存）');
  assert.ok(
    /const slotAction = computed\(\(\) => resolveComposerSlotAction\(\{[\s\S]{0,320}?queueEnabled: queueEnabled\.value[\s\S]{0,320}?foregroundRunning: sending\.value[\s\S]{0,320}?draftText\.value\.trim\(\)\.length > 0[\s\S]{0,320}?draftAttachments\.value\.length > 0[\s\S]{0,320}?isEditingValidTarget: Boolean\(activeEdit\.value && !activeEdit\.value\.invalid\)[\s\S]{0,320}?\}\)\);/.test(cp),
    'slotAction computed 未按 5 输入（queueEnabled/foregroundRunning/draftText.trim/draftAttachments.length/isEditingValidTarget）接线',
  );
  assert.ok(/const showAbortControl = computed\(\(\) => slotAction\.value === 'abort'\);/.test(cp), "showAbortControl 未由 slotAction === 'abort' 派生（中断钮/发送钮真相源分叉）");
  assert.ok(/:hide-send="showAbortControl"/.test(cp), 'ChatPage 未传 :hide-send="showAbortControl"');
  assert.ok(/:enqueue-mode="slotAction === 'enqueue'"/.test(cp), "ChatPage 未传 :enqueue-mode=\"slotAction === 'enqueue'\"");
  assert.ok(/:steer-mode="slotAction === 'steer'"/.test(cp), "ChatPage 未传 :steer-mode=\"slotAction === 'steer'\"（5 态槽位 steer 面缺失）");
  const frAt = cp.indexOf('<template #footer-right>');
  assert.ok(frAt > -1, 'ChatPage 缺 #footer-right 插槽');
  const frSeg = cp.slice(frAt, cp.indexOf('</template>', frAt));
  // A4（2026-12-05 裁决 R1 同步）：挂载增 :background-task-count（诚实连带中止提示数据源）。
  assert.ok(/<AbortHoldButton :sending="showAbortControl" :session-key="activeSessionId" :background-task-count="store\.activeBackgroundTaskCount" @abort="abort" \/>/.test(frSeg), '#footer-right 未挂 <AbortHoldButton :sending="showAbortControl" :session-key="activeSessionId" @abort="abort" />');
});

await check('U2-TC2/TC3 SessionToolbar 移除中断钮：abort 逻辑/模板/CSS/emit 零残留，sending prop 与 ContextButton :disabled="sending" 保留（P4 同步：附件钮解锁后恰 1 处）', async () => {
  assert.ok(st, 'SessionToolbar.vue 不存在');
  for (const gone of ['ctl__btn--abort', 'useHoldAction', 'getAbortHintText', 'isAbortChargeMidpoint', 'ctl__abort-fill', 'ctl__abort-icon', 'ctl__abort-hint', 'abort: [];']) {
    assert.ok(!st.includes(gone), `SessionToolbar 残留中断钮痕迹「${gone}」（U2 未删净）`);
  }
  assert.ok(!st.includes("emit('abort')"), 'SessionToolbar 残留 emit(\'abort\') 调用');
  assert.ok(/sending\?: boolean;/.test(st), 'SessionToolbar sending prop 丢失（ContextButton 禁用依赖）');
  // P4（2026-12-01 五项增强）最小同步：附件钮解除 sending 锁（运行中带图引导/带附件入队），
  // sending 禁用计数 2 → 1（仅 ContextButton 保留）。
  assert.equal((st.match(/:disabled="sending"/g) ?? []).length, 1, 'sending 禁用数被动（P4 附件钮解锁后应为恰 1 处：上下文）');
  assert.ok(st.includes('@compress="emit(\'compress\')"') || st.includes("emit('compress')"), 'compress emit 丢失');
  assert.ok(st.includes("emit('addAttachment')"), 'addAttachment emit 丢失');
});

await check('U2-TC2 ChatPage footer-left SessionToolbar 不再带 @abort（中断入口唯一下沉 footer-right）', async () => {
  const flAt = cp.indexOf('<template #footer-left>');
  assert.ok(flAt > -1, 'ChatPage 缺 #footer-left 插槽');
  const flSeg = cp.slice(flAt, cp.indexOf('</template>', flAt));
  assert.ok(flSeg.includes('<SessionToolbar'), 'footer-left 未挂 SessionToolbar');
  assert.ok(!flSeg.includes('@abort'), 'footer-left SessionToolbar 仍带 @abort（中断入口未迁出）');
});

// ── U2-TC2/TC6/TC11 AbortHoldButton 迁移完整性 ──
// A4（2026-12-05 裁决 R1）：getAbortTitleText 行为断言（0=原字面；2=含连带中止提示）。
await check('A4-R1 getAbortTitleText 两档输出：getAbortTitleText(0) === 长按 1 秒中断 / getAbortTitleText(2) 含连带中止提示', async () => {
  const ui = await import('../src/shared/composer-ui');
  assert.equal(ui.getAbortTitleText(0), '长按 1 秒中断');
  assert.equal(ui.getAbortTitleText(2), '长按 1 秒中断（中止主回合将同时中止运行中的 2 个后台子任务）');
});

await check('U2-TC2 AbortHoldButton 独立组件形态：props.sending 默认 false + emits abort + useHoldAction/abortHint 迁入', async () => {
  assert.ok(ab, 'src/renderer/components/chat/AbortHoldButton.vue 不存在（新组件未建）');
  assert.ok(/sending\?: boolean;/.test(ab), 'props 缺可选 sending');
  assert.ok(/withDefaults\(defineProps<\{[\s\S]*?sending\?: boolean;[\s\S]*?\}\>\(\), \{ sending: false, backgroundTaskCount: 0 \}\)/.test(ab), 'props 缺 withDefaults 默认 sending: false（A4 增 backgroundTaskCount: 0 形态）');
  assert.ok(/abort: \[\];/.test(ab), 'emits 缺 abort: []');
  assert.ok(ab.includes("useHoldAction(() => emit('abort'))"), '缺 useHoldAction(() => emit(\'abort\')) 迁入');
  // A4（2026-12-05 裁决 R1 同步）：abortHint 增第 3 参 backgroundTaskCount（n>0 静息显连带中止提示）。
  assert.ok(/abortHint = computed\(\(\) => getAbortHintText\(abortHolding\.value, abortHoldProgress\.value, props\.backgroundTaskCount\)\)/.test(ab), 'abortHint computed 迁入形态漂移（A4 R1 三参形态）');
  assert.ok(ab.includes('<style scoped>'), 'AbortHoldButton 缺独立 <style scoped>（防裸 button 选择器污染 ChatInput）');
});

await check('U2-TC6 中断钮 9 件套绑定 + title/aria + 充能层/图标/提示三 span 迁入（v-if="sending" 渲染门）', async () => {
  const tpl = ab.slice(ab.indexOf('<template>'), ab.indexOf('</template>'));
  assert.ok(/v-if="sending"/.test(tpl), '中断钮容器缺 v-if="sending" 渲染门');
  assert.ok(tpl.includes('class="ctl__abort-wrap"'), '缺 .ctl__abort-wrap 容器');
  assert.ok(tpl.includes('class="ctl__btn ctl__btn--abort"'), '缺 button.ctl__btn.ctl__btn--abort');
  for (const binding of [
    '@pointerdown.prevent="onAbortPointerDown"',
    '@pointermove="onAbortPointerMove"',
    '@pointerup="onAbortPointerUp"',
    '@pointerleave="onAbortPointerLeave"',
    '@pointercancel="onAbortPointerCancel"',
    '@keydown="onAbortKeydown"',
    '@keyup="onAbortKeyup"',
    '@blur="onAbortBlur"',
  ]) {
    assert.ok(ab.includes(binding), `中断钮缺绑定 ${binding}`);
  }
  // A4（2026-12-05 裁决 R1 同步）：title/aria 动态绑定（0 后台任务时 getAbortTitleText(0) 与原字面逐字一致）。
  assert.ok(ab.includes(':title="abortTitle"'), '缺 :title="abortTitle" 动态绑定（A4 R1）');
  assert.ok(ab.includes(':aria-label="abortAriaLabel"'), '缺 :aria-label="abortAriaLabel" 动态绑定（A4 R1）');
  assert.ok(/width: `\$\{abortHoldProgress\}%`/.test(ab), '充能层宽度未绑定 abortHoldProgress');
  assert.ok(tpl.includes('ctl__abort-icon'), '缺中央停止方块图标 span');
  assert.ok(tpl.includes('ctl__abort-hint'), '缺充能提示 span');
  assert.ok(/'ctl__btn--abort-holding': abortHolding/.test(ab), 'holding 类绑定丢失');
  assert.ok(/'ctl__btn--abort-mid': isAbortChargeMidpoint\(abortHoldProgress\)/.test(ab), '反色中点类绑定丢失（isAbortChargeMidpoint 未接）');
});

await check('U2-TC5 中断钮 34×34 几何：.ctl__abort-wrap 与 .ctl__btn--abort 均显式 inline-flex 居中 34×34 + cursor:pointer', async () => {
  const wrap = cssBlock(ab, '.ctl__abort-wrap', '中断容器');
  for (const decl of ['display: inline-flex', 'align-items: center', 'justify-content: center', 'width: 34px', 'height: 34px', 'cursor: pointer']) {
    assert.ok(wrap.includes(decl), `.ctl__abort-wrap 缺声明「${decl}」`);
  }
  const btn = cssBlock(ab, '.ctl__btn--abort', '中断钮');
  for (const decl of ['display: inline-flex', 'align-items: center', 'justify-content: center', 'width: 34px', 'height: 34px', 'cursor: pointer']) {
    assert.ok(btn.includes(decl), `.ctl__btn--abort 缺显式声明「${decl}」（迁出 .ctl__btn 后丢失继承）`);
  }
  assert.ok(btn.includes('border-radius: 9px'), '中断钮圆角非 9px（与发送钮同形）');
  assert.ok(btn.includes('padding: 0'), '中断钮未清 padding（34px 框被挤压）');
});

await check('U2-TC6 充能样式迁移完整：danger→danger-ink 90deg 渐变 + holding transition:none + 松手 140ms 回退 + ≥45% 反色 + 12×12 方块 + reduced-motion', async () => {
  const fill = cssBlock(ab, '.ctl__abort-fill', '充能层');
  assert.ok(fill.includes('linear-gradient(90deg, var(--color-danger) 0%, var(--color-danger-ink) 100%)'), '充能渐变非原型基准配方');
  assert.ok(fill.includes('border-radius: inherit'), '充能层缺 border-radius: inherit');
  assert.ok(fill.includes('transition: width 140ms var(--ease-out)'), '松手回退缺 140ms 平滑过渡');
  assert.ok(/\.ctl__btn--abort-holding \.ctl__abort-fill\s*\{[^}]*transition:\s*none/.test(ab), '按住中未禁用过渡（扫充滞后）');
  const mid = cssBlock(ab, '.ctl__btn--abort-mid', '反色态');
  assert.ok(mid.includes('color: var(--color-on-danger)'), '反色态字色未走 var(--color-on-danger)');
  const icon = cssBlock(ab, '.ctl__abort-icon', '停止方块');
  assert.ok(icon.includes('width: 12px') && icon.includes('height: 12px'), '停止方块非 12×12px');
  assert.ok(icon.includes('border-radius: 2.5px'), '停止方块圆角非 2.5px');
  assert.ok(icon.includes('background: currentColor'), '停止方块底色未随 currentColor');
  assert.ok(/@media \(prefers-reduced-motion: reduce\)[\s\S]*transition:\s*none/.test(styleSlice(ab, 'AbortHoldButton')), '缺 reduced-motion 禁过渡降级');
  const styleAt = styleSlice(ab, 'AbortHoldButton');
  const seg = styleAt.slice(styleAt.indexOf('.ctl__btn--abort {'));
  const bad = seg.match(/#[0-9a-fA-F]{3,8}\b|\brgba?\(/g) || [];
  assert.deepEqual(bad, [], `中断钮样式段发现硬编码色：${bad.join(', ')}`);
});

await check('U2-TC11 提前松手不中断（结构侧）：无单击 @click 中断路径 + useHoldAction 默认 1000ms 未覆写', async () => {
  const tpl = ab.slice(ab.indexOf('<template>'), ab.indexOf('</template>'));
  assert.ok(!tpl.includes('@click'), '中断钮模板出现 @click（单击直接中断旧路径回潮）');
  assert.ok(ab.includes("useHoldAction(() => emit('abort'))"), '长按完成回调断链');
  assert.ok(!/useHoldAction\([\s\S]{0,80}durationMs/.test(ab), 'AbortHoldButton 覆写 durationMs（长按阈值被改）');
  assert.ok(holdSrc.includes('options.durationMs ?? 1000'), 'use-hold-action 默认时长非 1000ms');
});

// ── U2-TC14/TC15 竞态清零（结构侧）──
await check('U2-TC14/TC15 竞态清零：sending 翻 false watch 立即 resetAbortHold + :sending="showAbortControl"（入队切换/切会话同通道）', async () => {
  assert.ok(
    ab.includes('watch(() => props.sending, (v) => { if (!v) resetAbortHold(); });'),
    'AbortHoldButton 缺 sending 翻 false 防幽灵中断 watch',
  );
  assert.ok(ab.includes('resetHold: resetAbortHold'), '解构缺 resetHold: resetAbortHold');
  assert.ok(/:sending="showAbortControl"/.test(cp), 'ChatPage 未把 showAbortControl（而非裸 sending）传给 AbortHoldButton——入队切换/切会话翻 false 的竞态清零通道断链');
  assert.ok(holdSrc.includes('onBeforeUnmount'), 'composable 缺 onBeforeUnmount 清理（v-if 卸载路径兜底）');
});

// ── M4（round-002 G3，回路外既有）跨 running 会话长按切会话清零通道 ──
// sending 是 per-active-session getter（session-store），running→running 切会话时恒 true、
// watch(props.sending) 不触发——须补 sessionKey 维度清零通道，否则满 1s 的 abort 落在新会话。
await check('M4 跨 running 会话切换清零：sessionKey 可选 prop + sessionKey 变更 watch 即刻 resetAbortHold + ChatPage 传 :session-key="activeSessionId"（sending 在 running→running 切换恒 true 的盲区补通道）', async () => {
  assert.ok(/sessionKey\?: string;/.test(ab), 'AbortHoldButton props 缺可选 sessionKey?: string');
  assert.ok(
    ab.includes('watch(() => props.sessionKey, () => { resetAbortHold(); });'),
    'AbortHoldButton 缺 sessionKey 变更即清零 watch（跨 running 会话长按计时穿越回归）',
  );
  assert.ok(
    /<AbortHoldButton :sending="showAbortControl" :session-key="activeSessionId" :background-task-count="store\.activeBackgroundTaskCount" @abort="abort" \/>/.test(cp),
    'ChatPage 未向 AbortHoldButton 传 :session-key="activeSessionId"（切会话清零通道断链）',
  );
});

// ── U2-TC7 Esc 全局急停通道（结构回声）──
await check('U2-TC7 Esc 急停通道保持完好：onGlobalKeydown Escape + sending 守卫 + abort 调用 + escConsumerOpen 避让', async () => {
  const fn = /function onGlobalKeydown[\s\S]*?\n\}/.exec(cp)?.[0] ?? '';
  assert.ok(fn, 'ChatPage 缺 onGlobalKeydown');
  assert.ok(fn.includes("'Escape'"), '全局 keydown 未处理 Escape');
  assert.ok(fn.includes('sending.value'), '急停缺 sending 守卫');
  assert.ok(fn.includes('abort()'), '急停未调 abort');
  assert.ok(cp.includes('function escConsumerOpen'), '缺 Esc 避让判定');
});

// ── U2-TC12 桥接只读会话不暴露主操作（结构侧）──
await check('U2-TC12 桥接只读：bridge-lock v-if + template v-else 包裹 ChatInput（只读会话不渲染发送/中断主操作）', async () => {
  assert.ok(/v-if="bridgeLocked" class="bridge-lock"/.test(cp), '桥接只读提示条缺失');
  const lockAt = cp.indexOf('class="bridge-lock"');
  const elseAt = cp.indexOf('<template v-else>', lockAt);
  assert.ok(elseAt > -1 && elseAt < cp.indexOf('<ChatInput', lockAt), 'ChatInput 未在 bridgeLocked v-else 分支内（只读会话仍渲染主操作）');
  assert.ok(cp.includes('bridgeLocked'), '缺 bridgeLocked 状态');
});

await check('U2 单槽互斥收口确认：AbortHoldButton 承接 ctl__btn--abort，ChatInput 零中断钮痕迹（独立 scoped 防污染）', async () => {
  assert.ok(ab.includes('ctl__btn--abort'), 'AbortHoldButton 未承接 .ctl__btn--abort');
  assert.ok(!ci.includes('ctl__btn--abort'), 'ChatInput 出现中断钮痕迹（应留在独立 AbortHoldButton）');
  assert.ok(!ci.includes('useHoldAction'), 'ChatInput 出现长按逻辑（污染）');
});

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
}

void main();
