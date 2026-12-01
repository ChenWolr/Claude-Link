// tdd-ui-polish-u3b-model-switch-toast-verify.ts
// U3b（2026-11-30 UI polish 八项追加）契约脚本：切换模型成功后的即时轻提示文案。
// 用例正本 = docs/plans/2026-11-30-ui-polish-8items-plan.md §点 U3b（U3b-TC1~TC12）
//           + docs/plans/2026-11-30-ui-polish-8items/02-test-cases-addon.md §U3b
// 实现基准 = docs/plans/2026-11-30-ui-polish-8items-plan.md §点 U3b 代码块（裁决 D7）
// 行为规范 = docs/plans/2026-11-30-ui-polish-8items/00-behavior-spec.md §追加补充规范 §U3b
//
// 覆盖形态（出卷隔离约定）：
//   A 组 = formatModelSwitchedToast 纯函数 Node 行为直测：
//          TC1 同供应商切模型精确文案、TC3 跨供应商切同名模型照常弹出、
//          TC5 点相同组合不重弹（含 trim 等价）、TC6 A→B→A 切回重新触发、
//          TC8 特殊字符与超长名精确保留、TC10 空/缺失字段无 null/undefined 字面量、
//          trim 归一边界、首次钉选（prev 全空）照常弹出、轻提示不落库纯度（零 IO 面）。
//   B 组 = emit 链路结构契约：ProviderModelSelector（捕获旧值→await→生效一致守卫→非空
//          emit、失败不弹）→ SessionToolbar（emits 声明 + @model-switched 透传）→
//          ChatPage（@model-switched="showNotice" + 连切重置定时 + 切会话 watch 清理）。
//   TC2 自动消失 / TC4 落库时机 / TC7 新会话首发言 / TC11 连切竞态 / TC12 切会话清空
//   的真窗 CDP 行为半由收口点 scripts/cdp-ui-polish-8items-e2e.mjs U3b 段统一覆盖
//   （本点不执行任何 CDP E2E）。
//   登记归收口点（selftest-static-list.txt / tsconfig.tdd.json 由收口点统一登记）。
// 形态对齐 tdd-ui-polish-u1-workdir-verify.ts：check/readRel、`结果：N 通过 / M 失败`
// 末行、fail>0 则 process.exit(1)。
// 运行：node node_modules/tsx/dist/cli.mjs scripts/tdd-ui-polish-u3b-model-switch-toast-verify.ts

import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';

let pass = 0;
let fail = 0;
function check(name: string, fn: () => void): void {
  try { fn(); pass++; console.log(`  ✅ ${name}`); }
  catch (e) { fail++; console.log(`  ❌ ${name} — ${(e as Error).message.split('\n')[0]}`); }
}
function readRel(p: string): string {
  const abs = path.resolve(__dirname, '..', p);
  if (!fs.existsSync(abs)) return '';
  return fs.readFileSync(abs, 'utf8');
}

console.log('=== U3b 模型切换轻提示 · A 组 纯函数行为（Node 直测） ===');

// composer-ui 纯函数模块装载（形态对齐 U1 先例：缺失/装载失败时 A 组逐条红、B 组照常
// 出卷，保证 RED 阶段全量证据输出）。
// W6 收口登记修正（tsconfig.tdd.json 编译面）：typeof import(...) 的索引访问只暴露模块
// 「值」成员（函数/常量），接口等纯类型成员须走 import type 成员语法（TypeScript 5.9
// 实测：ComposerUi['ModelSwitchedToastInput'] 报 TS2339，import('...').T 正常）。
type ComposerUi = typeof import('../src/shared/composer-ui');
type ModelSwitchedToastInput = import('../src/shared/composer-ui').ModelSwitchedToastInput;
let formatModelSwitchedToast: ComposerUi['formatModelSwitchedToast'] | undefined;
try {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  ({ formatModelSwitchedToast } = require('../src/shared/composer-ui'));
} catch { /* 模块缺失：A 组逐条红 */ }

function fmt(input: Partial<ModelSwitchedToastInput>): string | null {
  return formatModelSwitchedToast!({
    prevProviderId: null,
    prevModelId: null,
    nextProviderId: null,
    nextProviderName: null,
    nextModelId: null,
    ...input,
  });
}

// ── U3b-TC1（正常）：同供应商切模型 → 精确文案 ──
check('U3b-TC1 同供应商切模型：sub2api t-glm→t-deepseek-flash → 精确「模型已切换 为 sub2api / t-deepseek-flash」', () => {
  assert.equal(typeof formatModelSwitchedToast, 'function', 'formatModelSwitchedToast 未定义或未导出');
  const msg = fmt({
    prevProviderId: 'sub2api', prevModelId: 't-glm-5.3-flash',
    nextProviderId: 'sub2api', nextProviderName: 'sub2api', nextModelId: 't-deepseek-flash',
  });
  assert.equal(msg, '模型已切换 为 sub2api / t-deepseek-flash', '同供应商切模型文案失配');
});

check('U3b-TC1 供应商名优先于 ID：name=「Sub2API 官方」→ 文案用展示名而非 id', () => {
  const msg = fmt({
    prevProviderId: 'sub2api', prevModelId: 't-glm-5.3-flash',
    nextProviderId: 'sub2api', nextProviderName: 'Sub2API 官方', nextModelId: 't-deepseek-flash',
  });
  assert.equal(msg, '模型已切换 为 Sub2API 官方 / t-deepseek-flash', '未优先使用供应商展示名');
});

// ── U3b-TC3（正常 · Node 侧）：跨供应商切同名模型照常弹出 ──
check('U3b-TC3 跨供应商切同名模型：A/m-shared → B/m-shared 照常非 null 且精确', () => {
  const msg = fmt({
    prevProviderId: 'provider-a', prevModelId: 'm-shared',
    nextProviderId: 'provider-b', nextProviderName: '供应商B', nextModelId: 'm-shared',
  });
  assert.equal(msg, '模型已切换 为 供应商B / m-shared', '跨供应商切同名模型被误判为未变更');
});

// ── U3b-TC5（边界）：点相同组合不重弹 ──
check('U3b-TC5 相同组合不重弹：pid+mid 全同 → null（含供应商名不同也不弹）', () => {
  assert.equal(
    fmt({
      prevProviderId: 'sub2api', prevModelId: 't-glm-5.3-flash',
      nextProviderId: 'sub2api', nextProviderName: 'sub2api', nextModelId: 't-glm-5.3-flash',
    }),
    null, '相同组合误弹提示',
  );
  assert.equal(
    fmt({
      prevProviderId: 'sub2api', prevModelId: 't-glm-5.3-flash',
      nextProviderId: 'sub2api', nextProviderName: '另一个展示名', nextModelId: 't-glm-5.3-flash',
    }),
    null, '同组合仅改展示名时不得误弹（判定只看 pid+mid）',
  );
});

check('U3b-TC5 trim 等价：旧值带首尾空白与干净新值视为同组合 → null', () => {
  assert.equal(
    fmt({
      prevProviderId: '  sub2api  ', prevModelId: '\tt-glm-5.3-flash\n',
      nextProviderId: 'sub2api', nextProviderName: 'sub2api', nextModelId: 't-glm-5.3-flash',
    }),
    null, 'trim 归一后相同组合未判等（误弹）',
  );
});

// ── U3b-TC6（边界 · Node 侧）：A→B→A 切回重新触发 ──
check('U3b-TC6 A→B→A 切回：每一步迁移均非 null（切回不因「曾经选过」而哑火）', () => {
  const msgAB = fmt({
    prevProviderId: 'p-a', prevModelId: 'm-a',
    nextProviderId: 'p-b', nextProviderName: 'P B', nextModelId: 'm-b',
  });
  assert.equal(msgAB, '模型已切换 为 P B / m-b', 'A→B 首切未弹');
  const msgBA = fmt({
    prevProviderId: 'p-b', prevModelId: 'm-b',
    nextProviderId: 'p-a', nextProviderName: 'P A', nextModelId: 'm-a',
  });
  assert.equal(msgBA, '模型已切换 为 P A / m-a', 'B→A 切回未重新触发');
});

// ── U3b-TC8（边界）：特殊字符与超长名精确保留 ──
check('U3b-TC8 特殊字符：尖括号/引号/&/emoji/模型 ID 含「/」逐字保留', () => {
  const name = '<Weird>&"\' 供应商🚀';
  const model = 't-deepseek/flash-v2';
  const msg = fmt({
    prevProviderId: 'p1', prevModelId: 'm1',
    nextProviderId: 'p2', nextProviderName: name, nextModelId: model,
  });
  assert.equal(msg, `模型已切换 为 ${name} / ${model}`, '特殊字符被转义/吞字');
});

check('U3b-TC8 超长名：500 字符供应商名精确保留（不截断不破模板）', () => {
  const long = '超'.repeat(500);
  const msg = fmt({
    prevProviderId: 'p1', prevModelId: 'm1',
    nextProviderId: 'p2', nextProviderName: long, nextModelId: 'm2',
  });
  assert.equal(msg, `模型已切换 为 ${long} / m2`, '超长名被截断或改写');
  assert.ok(msg!.startsWith('模型已切换 为 '), '模板前缀失真');
});

// ── U3b-TC10（异常）：空/缺失字段不产出 null/undefined 字面量 ──
check('U3b-TC10 全空入参：null/undefined/空串/纯空白 → 一律 null（不抛错）', () => {
  assert.doesNotThrow(() => fmt({}));
  assert.equal(fmt({}), null, '全 null 入参未安全返回 null');
  assert.equal(
    fmt({ prevProviderId: undefined, prevModelId: undefined, nextProviderId: undefined, nextProviderName: undefined, nextModelId: undefined }),
    null, '全 undefined 入参未安全返回 null',
  );
  assert.equal(fmt({ nextModelId: '' }), null, 'nextModelId 空串未返回 null');
  assert.equal(fmt({ nextModelId: '   ' }), null, 'nextModelId 纯空白未 trim 判空');
});

check('U3b-TC10 供应商缺失：nextPid 与 name 双空 → null（绝不产出脏字符串）', () => {
  // 计划回落链 = trim(name) || nextPid：仅当 name 与 pid 两者皆空缺才 null；
  // name 空白但 pid 有效的变体属「回落 pid」正路，不在此列（见下一 check）。
  const variants: Array<Partial<ModelSwitchedToastInput>> = [
    { nextProviderId: null, nextProviderName: null },
    { nextProviderId: undefined, nextProviderName: undefined },
    { nextProviderId: '', nextProviderName: '' },
    { nextProviderId: '   ', nextProviderName: '   ' },
    { nextProviderId: undefined, nextProviderName: null },
    { nextProviderId: '   ', nextProviderName: '' },
  ];
  for (const v of variants) {
    const msg = fmt({ ...v, nextModelId: 'm-ok' });
    assert.equal(msg, null, `nextPid/name 双空变体 ${JSON.stringify(v)} 未返回 null`);
  }
});

check('U3b-TC10 产出串零 null/undefined 字面量：name 缺失/空白回落 pid，模板无脏值', () => {
  assert.equal(
    fmt({ prevProviderId: 'p0', prevModelId: 'm0', nextProviderId: 'p1', nextProviderName: null, nextModelId: 'm1' }),
    '模型已切换 为 p1 / m1', 'name 缺失未回落 pid',
  );
  // name 纯空白 + pid 有效：按计划回落链弹 pid 文案（非 null、非脏串）。
  assert.equal(
    fmt({ nextProviderId: 'p1', nextProviderName: '   ', nextModelId: 'm-ok' }),
    '模型已切换 为 p1 / m-ok', 'name 纯空白未回落 pid 弹出',
  );
  const msg = fmt({ nextProviderId: 'p1', nextProviderName: undefined, nextModelId: 'm1' }) ?? '';
  assert.ok(!msg.includes('null') && !msg.includes('undefined'), `文案含脏字面量：${msg}`);
  assert.ok(!/\bNaN\b/.test(msg), '文案含 NaN');
});

// ── 首次钉选（prev 全空）照常弹出（D3 语义：跟随默认→钉选亦是一次切换）──
check('U3b 附加边界：prev 双空（跟随默认未钉）→ 钉选组合照常弹精确文案', () => {
  const msg = fmt({
    prevProviderId: null, prevModelId: null,
    nextProviderId: 'sub2api', nextProviderName: 'sub2api', nextModelId: 't-deepseek-flash',
  });
  assert.equal(msg, '模型已切换 为 sub2api / t-deepseek-flash', '首次钉选未弹提示');
});

// ── U3b-TC4（正常 · Node 侧）：轻提示不落库——纯函数零 IO 面 ──
check('U3b-TC4 轻提示不落库（Node 侧）：composer-ui 模块零 window/store/网络/持久化面', () => {
  const src = readRel('src/shared/composer-ui.ts');
  assert.ok(src.length > 0, 'src/shared/composer-ui.ts 不存在或为空');
  assert.ok(!/window\./.test(src), 'composer-ui 出现 window 访问（纯函数沾 IO）');
  assert.ok(!/fetch\(|localStorage|indexedDB|updateSession|claudeLink\./.test(src), 'composer-ui 出现持久化/网络调用面');
  assert.ok(!/^import /m.test(src), 'composer-ui 出现模块导入（应保持零依赖纯函数单源）');
});

console.log('=== U3b 模型切换轻提示 · B 组 emit 链路结构契约 ===');

const selectorSrc = readRel('src/renderer/components/chat/ProviderModelSelector.vue');
const toolbarSrc = readRel('src/renderer/components/chat/SessionToolbar.vue');
const chatPageSrc = readRel('src/renderer/pages/ChatPage.vue');

function functionSlice(src: string, startAnchor: string, nextAnchor: string, label: string): string {
  const from = src.indexOf(startAnchor);
  assert.ok(from !== -1, `${label}：锚点 ${startAnchor} 缺失`);
  const to = src.indexOf(nextAnchor, from + startAnchor.length);
  assert.ok(to > from, `${label}：终止锚点 ${nextAnchor} 未找到`);
  return src.slice(from, to);
}

// ── ProviderModelSelector：emit 声明 + selectModel 捕获/守卫/emit ──
check('U3b-TC9 失败不弹（结构侧·前半）：selectModel 在 await 后校验生效目标与入参一致，不一致即静默返回', () => {
  assert.ok(selectorSrc.length > 0, 'ProviderModelSelector.vue 不存在或为空');
  const body = functionSlice(selectorSrc, 'async function selectModel', '\nfunction ', 'selectModel');
  const awaitAt = body.indexOf('await sessionStore.setActiveSessionProviderModel(pid, modelId)');
  assert.ok(awaitAt !== -1, 'selectModel 未调用 setActiveSessionProviderModel(pid, modelId)');
  const guardAt = body.indexOf("if (resolved.value.provider?.id !== pid || resolved.value.modelId !== modelId) return;");
  assert.ok(guardAt > awaitAt, 'await 后缺「生效目标与入参一致」守卫（store 吞错路径会误弹）');
});

check('U3b-TC9 失败不弹（结构侧·后半）：emit 仅在非空文案守卫内触发，且一致守卫先于 formatModelSwitchedToast', () => {
  const body = functionSlice(selectorSrc, 'async function selectModel', '\nfunction ', 'selectModel');
  const guardAt = body.indexOf("if (resolved.value.provider?.id !== pid || resolved.value.modelId !== modelId) return;");
  const fmtAt = body.indexOf('formatModelSwitchedToast(');
  const emitAt = body.indexOf("emit('modelSwitched'");
  assert.ok(fmtAt > guardAt, 'formatModelSwitchedToast 须在一致守卫之后调用');
  assert.ok(emitAt > fmtAt, "emit('modelSwitched') 须晚于文案计算");
  assert.ok(/if\s*\(\s*msg\s*\)\s*emit\('modelSwitched',\s*msg\)/.test(body), 'emit 缺非空守卫（null 会被误 emit）');
});

check('U3b 链路·选择器：defineEmits 声明 modelSwitched:[message:string]，切换前捕获旧生效目标与新供应商名', () => {
  assert.ok(
    /defineEmits<\{\s*modelSwitched:\s*\[message:\s*string\]\s*\}>\(\)/.test(selectorSrc),
    'defineEmits 未按计划形态声明 modelSwitched:[message:string]',
  );
  const body = functionSlice(selectorSrc, 'async function selectModel', '\nfunction ', 'selectModel');
  const awaitAt = body.indexOf('await sessionStore.setActiveSessionProviderModel(pid, modelId)');
  for (const cap of [
    'const prevProviderId = resolved.value.provider?.id ?? null;',
    'const prevModelId = resolved.value.modelId ?? null;',
    'const nextProviderName = hoverProvider.value?.name ?? null;',
  ] as const) {
    const at = body.indexOf(cap);
    assert.ok(at !== -1 && at < awaitAt, `切换前捕获缺失或晚于 await：${cap}`);
  }
});

check('U3b 链路·选择器：消费 shared 单源 formatModelSwitchedToast 且入参为捕获三值 + pid/modelId', () => {
  assert.ok(
    selectorSrc.includes("import { formatModelTriggerDisplay, formatModelSwitchedToast } from '../../../shared/composer-ui'"),
    '未从 shared/composer-ui 导入 formatModelSwitchedToast',
  );
  const body = functionSlice(selectorSrc, 'async function selectModel', '\nfunction ', 'selectModel');
  assert.ok(
    /formatModelSwitchedToast\(\{\s*prevProviderId,\s*prevModelId,\s*nextProviderId:\s*pid,\s*nextProviderName,\s*nextModelId:\s*modelId,\s*\}\)/.test(body),
    'formatModelSwitchedToast 入参形态漂移（须为捕获三值 + pid/modelId）',
  );
});

check('U3b-TC4 不落库（结构侧）：selectModel 全程只经 store 方法，零直连持久化调用', () => {
  const body = functionSlice(selectorSrc, 'async function selectModel', '\nfunction ', 'selectModel');
  assert.ok(!body.includes('window.claudeLink'), 'selectModel 直连 window.claudeLink（绕过 store 落库面）');
  assert.ok(!body.includes('updateSession('), 'selectModel 直调 updateSession（轻提示点不得额外落库）');
  assert.ok(body.includes('await sessionStore.setActiveSessionProviderModel(pid, modelId)'), '唯一落库面须仍是既有 store 方法');
});

// ── SessionToolbar：emits 声明 + 透传 ──
check('U3b 链路·工具栏：defineEmits 新增 modelSwitched:[message:string]（compress/addAttachment 保留）', () => {
  assert.ok(toolbarSrc.length > 0, 'SessionToolbar.vue 不存在或为空');
  const emits = functionSlice(toolbarSrc, 'const emit = defineEmits<{', '}>();', 'SessionToolbar emits');
  assert.ok(emits.includes('modelSwitched: [message: string]'), 'emits 缺 modelSwitched:[message:string]');
  assert.ok(emits.includes('compress: [];'), '既有 compress emit 被误删');
  assert.ok(emits.includes('addAttachment: [];'), '既有 addAttachment emit 被误删');
});

check('U3b 链路·工具栏：<ProviderModelSelector @model-switched="emit(\'modelSwitched\', $event)" /> 透传', () => {
  const tagAt = toolbarSrc.indexOf('<ProviderModelSelector');
  assert.ok(tagAt !== -1, '模板缺 <ProviderModelSelector>');
  const tagEnd = toolbarSrc.indexOf('/>', tagAt);
  const tag = toolbarSrc.slice(tagAt, tagEnd + 2);
  assert.ok(
    /@model-switched="emit\('modelSwitched',\s*\$event\)"/.test(tag),
    'ProviderModelSelector 未透传 @model-switched → emit(\'modelSwitched\', $event)',
  );
});

// ── ChatPage：showNotice 接线 + 连切重置 + 切会话清理 ──
check('U3b 链路·页面：<SessionToolbar … @model-switched="showNotice" /> 接既有轻提示通道', () => {
  assert.ok(chatPageSrc.length > 0, 'ChatPage.vue 不存在或为空');
  const tagAt = chatPageSrc.indexOf('<SessionToolbar');
  assert.ok(tagAt !== -1, '模板缺 <SessionToolbar>');
  const tagEnd = chatPageSrc.indexOf('/>', tagAt);
  const tag = chatPageSrc.slice(tagAt, tagEnd + 2);
  assert.ok(tag.includes('@model-switched="showNotice"'), 'SessionToolbar 缺 @model-switched="showNotice" 绑定');
  assert.ok(tag.includes(':sending="sending"'), '既有 :sending 绑定被误删');
  assert.ok(tag.includes('@compress="handleCompress"'), '既有 @compress 绑定被误删');
  assert.ok(tag.includes('@add-attachment="onPickAttachments"'), '既有 @add-attachment 绑定被误删');
});

check('U3b-TC2 连切重置（结构侧）：showNotice 自带 clearTimeout(noticeTimer) + 定时自动置 null', () => {
  const fn = functionSlice(chatPageSrc, 'function showNotice(', '\n}', 'showNotice');
  assert.ok(fn.includes('notice.value = msg'), 'showNotice 未写入 notice');
  assert.ok(fn.includes('if (noticeTimer) clearTimeout(noticeTimer)'), 'showNotice 缺连切重置定时（旧定时器会提前掐灭新提示）');
  assert.ok(/setTimeout\(\(\)\s*=>\s*\{\s*notice\.value = null;\s*\}/.test(fn), 'showNotice 缺自动消失定时');
});

check('U3b-TC12 切会话清理（结构侧）：activeSession?.id watch 内 notice.value = null', () => {
  // 锚定切会话清理 watch：ChatPage 有多个 `() => store.activeSession?.id` watch（sync flush
  // 追译取消等），`(newId) => {` 唯一命中清理 watch（经 grep 核验全文件恰 1 处）。
  const cbAt = chatPageSrc.indexOf('(newId) => {');
  assert.ok(cbAt !== -1, '切会话清理 watch 回调缺失');
  const watchHead = chatPageSrc.lastIndexOf('watch(', cbAt);
  assert.ok(
    chatPageSrc.slice(watchHead, cbAt).includes('() => store.activeSession?.id'),
    'watch 触发源漂移（须仍为 activeSession?.id）',
  );
  const watchBody = chatPageSrc.slice(cbAt, chatPageSrc.indexOf(');', cbAt));
  assert.ok(watchBody.includes('notice.value = null;'), '切会话 watch 未清 notice（残留到目标会话）');
  assert.ok(watchBody.includes('error.value = null;'), '切会话 watch 既有 error 清理被误删');
});

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
