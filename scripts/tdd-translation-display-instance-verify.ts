// scripts/tdd-translation-display-instance-verify.ts
// use-translation-display 多实例同 tid 契约卷（2026-11-28 R4：复审 N1 修复「节流器私有化」转正）。
// 规格 = .plan-loop/03-实施计划-1127-1115/round-003/review-input-r3-transui.md §3 N1（复审运行时
// 探针三场景转正为契约断言）。回归根因 = 模块级节流表「创建者闭包绑定」：同 tid 第二实例从表里
// 复用首实例的节流器，帧只写创建者实例 refs → 非创建者实例 displayTranslation/blocks 恒空
//（视口空白 / 气泡复制所见即所得退回原文，二者必现其一，谁先创建由实例化时序决定）。
// 修复 = 节流表移入 composable 实例作用域（同实例内按 tid 复用、跨实例零共享）；迟到帧守卫
//（translationId 已切换丢帧）与 onScopeDispose 清理语义等价保留；禁止回到模块级共享（⑤ 结构钉）。
//
// 覆盖（check() 计数，失败 exit 1；真实 composable + pinia + vue，tsx 直跑，零外部依赖）：
//   ① 重进会话（entry 已在场，气泡先建 / 视口后建）：同 tid 双实例各自 refs 回填一致
//   ② 新建翻译流程（气泡先挂载、entry 后出现、视口抢建）：done 态气泡 displayTranslation 非空
//     （MessageBubble copyMessage 复制所见即所得的取材源）+ 双实例一致
//   ③ tid 切换：视口 tid 切走后，旧 tid 挂起节流帧不串写新目标；在途实例照常收帧（守卫语义）
//   ④ 视口卸载 → 后台续译 → 重挂载（P5-T21/T9「复用死实例闭包」回归钉）：重挂载实例 refs 非空
//   ⑤ 结构钉：模块顶层零节流表声明（禁回归模块级共享）+ 表落位实例作用域 + onScopeDispose 在位
//     （边角注记：stripComments 仅剔块注释，模块顶层【行注释】若含「const throttles」字面会假红
//      ⑤-1——当前零命中，保持现状不加处理逻辑；勿在 use-translation-display.ts 顶层行注释书写该字面。）
//
// RED 留证：对未修复工作树首跑 → ①-1/①-3、②-2/②-3、③-1、④-2 红（B.blocks=[] /
// A.displayTranslation=""），与复审探针（Cache review-r3-transui-logs/throttle-steal-probe*.ts，
// 未入仓库）实测三场景一致。
// 运行：node node_modules/tsx/dist/cli.mjs scripts/tdd-translation-display-instance-verify.ts

import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createPinia, setActivePinia } from 'pinia';
import { effectScope, nextTick, ref } from 'vue';
import { useTranslationStore } from '../src/renderer/stores/translation-store';
import { useTranslationDisplay } from '../src/renderer/composables/use-translation-display';
import type { TranslationDisplayBlock } from '../src/renderer/composables/use-translation-display';
import type { TranslationEventPayload } from '../src/shared/translation-core';

let pass = 0;
let fail = 0;
function check(name: string, fn: () => void): void {
  try { fn(); pass++; console.log(`  ✅ ${name}`); }
  catch (e) { fail++; console.log(`  ❌ ${name} — ${(e as Error).message.split('\n')[0]}`); }
}

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
function read(rel: string): string {
  return readFileSync(`${repoRoot}/${rel}`, 'utf8');
}
/** 剔除块注释（断言只认声明本身，不认注释里的提及；行注释不在剔除范围）。 */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '');
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
// makeThrottle 周期 50ms：等待 > 一帧余量，让挂起尾拍确定落地。
const WAIT = 160;

// ── 事件辅助：逐消息翻译 target（N1 影响面 = {kind:'message'} 气泡+视口双实例路径）──
const TARGET = { kind: 'message' as const, messageId: 'm1' };
function evt(
  translationId: string,
  kind: TranslationEventPayload['kind'],
  o: { idx?: number; text?: string; total?: number } = {},
): TranslationEventPayload {
  return {
    translationId,
    sessionId: 's1',
    target: TARGET,
    kind,
    totalSegments: o.total,
    segmentIndex: o.idx,
    text: o.text,
  };
}
function textsOf(blocks: TranslationDisplayBlock[]): string[] {
  return blocks.map((b) => b.text);
}

// ═══════════ ① 重进会话：entry 已在场，气泡先建、视口后建（同 tid 双实例） ═══════════
async function scenario1(): Promise<void> {
  console.log('\n=== ① 重进会话：同 tid 双实例各自 refs 回填一致 ===');
  setActivePinia(createPinia());
  const store = useTranslationStore();
  // entry 已完成 2 段（重进/restore 后的 store 形态）
  store.handleEvent(evt('T1', 'started', { total: 2 }));
  store.handleEvent(evt('T1', 'delta', { idx: 0, text: '段零译文', total: 2 }));
  store.handleEvent(evt('T1', 'delta', { idx: 1, text: '段一译文', total: 2 }));
  await nextTick();

  const tidA = ref<string | undefined>('T1'); // 气泡实例（父，setup 先于子挂载）
  const scopeA = effectScope();
  const A = scopeA.run(() => useTranslationDisplay(tidA))!;
  const tidB = ref<string | undefined>('T1'); // 视口实例（子，独立 tid ref）
  const scopeB = effectScope();
  const B = scopeB.run(() => useTranslationDisplay(tidB))!;
  await nextTick();

  check('①-1 双实例首帧各自回填（创建即非空，视口不得复用气泡节流器）', () => {
    assert.deepEqual(textsOf(A.blocks.value), ['段零译文', '段一译文'], `气泡 A.blocks=${JSON.stringify(textsOf(A.blocks.value))}`);
    assert.deepEqual(textsOf(B.blocks.value), ['段零译文', '段一译文'], `视口 B.blocks=${JSON.stringify(textsOf(B.blocks.value))}`);
  });

  // 再推一帧 delta（同 tid 后续任何更新），等节流落地
  store.handleEvent(evt('T1', 'delta', { idx: 1, text: '段一译文v2', total: 2 }));
  await nextTick();
  await sleep(WAIT);

  check('①-2 后续帧双实例同步回填（最新段文本双侧可见）', () => {
    assert.ok(textsOf(A.blocks.value).includes('段一译文v2'), `A 未收到 v2 帧：${JSON.stringify(textsOf(A.blocks.value))}`);
    assert.ok(textsOf(B.blocks.value).includes('段一译文v2'), `B 未收到 v2 帧：${JSON.stringify(textsOf(B.blocks.value))}`);
  });
  check('①-3 双实例 refs 恒一致（blocks 深等 + displayTranslation 相等非空）', () => {
    assert.deepEqual(textsOf(B.blocks.value), textsOf(A.blocks.value));
    assert.equal(B.displayTranslation.value, A.displayTranslation.value);
    assert.notEqual(A.displayTranslation.value, '', 'displayTranslation 不得为空串');
  });
  scopeA.stop();
  scopeB.stop();
}

// ═══════════ ② 新建翻译流程：气泡先挂载、entry 后出现、视口抢建 ═══════════
async function scenario2(): Promise<void> {
  console.log('\n=== ② 新建流程：done 态气泡 displayTranslation 非空（复制所见即所得） ===');
  setActivePinia(createPinia());
  const store = useTranslationStore();
  // 气泡先挂载（entry 尚不存在 → immediate 走 !tid 分支，不建节流器——与 app 时序一致）
  const tidA = ref<string | undefined>(undefined);
  const scopeA = effectScope();
  const A = scopeA.run(() => useTranslationDisplay(tidA))!;
  // 翻译开始（0 段 → 快照 JSON 与空快照同串 → 气泡 watch 不触发）
  store.handleEvent(evt('T5', 'started', { total: 2 }));
  await nextTick();
  tidA.value = 'T5';
  await nextTick();
  // 视口挂载（showing=true 默认）→ 抢建节流器
  const scopeB = effectScope();
  const B = scopeB.run(() => useTranslationDisplay(ref<string | undefined>('T5')))!;
  store.handleEvent(evt('T5', 'delta', { idx: 0, text: '段零译文', total: 2 }));
  store.handleEvent(evt('T5', 'delta', { idx: 1, text: '段一译文', total: 2 }));
  store.handleEvent(evt('T5', 'done', { total: 2 }));
  await nextTick();
  await sleep(WAIT);

  check('②-1 视口正常渲染两段（视口自身呈现不受本修复影响）', () => {
    assert.deepEqual(textsOf(B.blocks.value), ['段零译文', '段一译文']);
  });
  check('②-2 done 态气泡 displayTranslation 非空（copyMessage 复制译文的取材源）', () => {
    assert.notEqual(
      A.displayTranslation.value, '',
      `气泡 displayTranslation=${JSON.stringify(A.displayTranslation.value)}（复制所见即所得退回原文）`,
    );
  });
  check('②-3 气泡与视口 refs 一致（同 tid 双实例同帧）', () => {
    assert.deepEqual(textsOf(A.blocks.value), textsOf(B.blocks.value));
    assert.equal(A.displayTranslation.value, B.displayTranslation.value);
  });
  scopeA.stop();
  scopeB.stop();
}

// ═══════════ ③ tid 切换：迟到帧不串写新目标；在途实例照常收帧 ═══════════
async function scenario3(): Promise<void> {
  console.log('\n=== ③ tid 切换：挂起节流帧不得串写切走后的实例 ===');
  setActivePinia(createPinia());
  const store = useTranslationStore();
  store.handleEvent(evt('T6', 'started', { total: 3 }));
  const tidA = ref<string | undefined>('T6');
  const scopeA = effectScope();
  const A = scopeA.run(() => useTranslationDisplay(tidA))!;
  const tidB = ref<string | undefined>('T6');
  const scopeB = effectScope();
  const B = scopeB.run(() => useTranslationDisplay(tidB))!;

  store.handleEvent(evt('T6', 'delta', { idx: 0, text: '段零译文', total: 3 }));
  await nextTick();
  await sleep(WAIT);
  check('③-1 前置：双实例同 tid 各自回填首段', () => {
    assert.deepEqual(textsOf(A.blocks.value), ['段零译文']);
    assert.deepEqual(textsOf(B.blocks.value), ['段零译文'], `B.blocks=${JSON.stringify(textsOf(B.blocks.value))}`);
  });

  // idx1 = 领拍（距上次触发 > 周期）；idx2 紧随 = 挂起尾拍（+50ms 定时器待发）
  store.handleEvent(evt('T6', 'delta', { idx: 1, text: '段一译文', total: 3 }));
  await nextTick();
  store.handleEvent(evt('T6', 'delta', { idx: 2, text: '段二译文', total: 3 }));
  await nextTick();
  // 挂起帧在途时视口 tid 切走（切新目标：无 entry → 视口清空态）
  tidB.value = 'T6X';
  await nextTick();
  await sleep(WAIT);

  check('③-2 旧 tid 挂起帧不串写（视口 refs 保持清空态，不出现旧 tid 段文本）', () => {
    assert.deepEqual(
      textsOf(B.blocks.value), [],
      `B.blocks=${JSON.stringify(textsOf(B.blocks.value))}（迟到帧串写了已切走的目标）`,
    );
    assert.equal(B.displayTranslation.value, '', 'B.displayTranslation 应为空串');
  });
  check('③-3 在途实例照常收到挂起帧（守卫只丢跨目标帧，不丢在途帧）', () => {
    assert.deepEqual(textsOf(A.blocks.value), ['段零译文', '段一译文', '段二译文']);
  });
  scopeA.stop();
  scopeB.stop();
}

// ═══════════ ④ 视口卸载 → 后台续译 → 重挂载（P5-T21/T9 回归钉） ═══════════
async function scenario4(): Promise<void> {
  console.log('\n=== ④ 卸载→后台续译→重挂载：重挂载实例 refs 非空（不复用死实例闭包） ===');
  setActivePinia(createPinia());
  const store = useTranslationStore();
  store.handleEvent(evt('T7', 'started', { total: 2 }));
  store.handleEvent(evt('T7', 'delta', { idx: 0, text: '段零译文', total: 2 }));
  store.handleEvent(evt('T7', 'delta', { idx: 1, text: '段一译文', total: 2 }));
  await nextTick();

  const scopeA = effectScope();
  const A = scopeA.run(() => useTranslationDisplay(ref<string | undefined>('T7')))!;
  const scopeB = effectScope();
  const B = scopeB.run(() => useTranslationDisplay(ref<string | undefined>('T7')))!;
  await nextTick();
  check('④-0 前置：视口初挂载有内容', () => {
    assert.deepEqual(textsOf(B.blocks.value), ['段零译文', '段一译文']);
  });

  // 用户切回原文 → 视口卸载（scope 停止）；后台继续译（设计内路径）
  scopeB.stop();
  store.handleEvent(evt('T7', 'delta', { idx: 1, text: '段一译文v3', total: 2 }));
  await nextTick();
  await sleep(WAIT);

  check('④-1 卸载视口后后台续译帧由在途气泡实例正常回填', () => {
    assert.ok(textsOf(A.blocks.value).includes('段一译文v3'), `A.blocks=${JSON.stringify(textsOf(A.blocks.value))}`);
  });
  // 用户切回译文 → 视口重挂载（新实例）
  const scopeB2 = effectScope();
  const B2 = scopeB2.run(() => useTranslationDisplay(ref<string | undefined>('T7')))!;
  await nextTick();
  await sleep(WAIT);
  check('④-2 重挂载实例 refs 非空且与气泡一致（禁止复用他实例节流器）', () => {
    assert.deepEqual(
      textsOf(B2.blocks.value), textsOf(A.blocks.value),
      `B2.blocks=${JSON.stringify(textsOf(B2.blocks.value))}`,
    );
    assert.equal(B2.displayTranslation.value, A.displayTranslation.value);
    assert.notEqual(B2.displayTranslation.value, '');
  });
  scopeA.stop();
  scopeB2.stop();
}

// ═══════════ ⑤ 结构钉：模块级节流表禁回归 ═══════════
function scenario5(): void {
  console.log('\n=== ⑤ 结构钉：节流表私有化形态（禁回到模块级共享） ===');
  const src = read('src/renderer/composables/use-translation-display.ts');
  const stripped = stripComments(src);
  const fnIdx = stripped.indexOf('export function useTranslationDisplay');
  assert.ok(fnIdx > -1, '未找到 useTranslationDisplay 声明');
  const topRegion = stripped.slice(0, fnIdx); // 模块顶层（import + 常量区）
  const fnBody = stripped.slice(fnIdx);

  check('⑤-1 模块顶层零节流表声明（禁回到模块级共享）', () => {
    assert.ok(!topRegion.includes('const throttles'), '模块顶层出现节流表声明（N1 根因回归）');
  });
  check('⑤-2 节流表落位实例作用域（composable 函数体内创建）', () => {
    assert.ok(fnBody.includes('const throttles = new Map'), '函数体内未见实例私有节流表');
  });
  check('⑤-3 清理语义保留（onScopeDispose 在位）', () => {
    assert.ok(fnBody.includes('onScopeDispose('), '实例卸载清理（onScopeDispose）缺失');
  });
}

async function main(): Promise<void> {
  await scenario1();
  await scenario2();
  await scenario3();
  await scenario4();
  scenario5();
  const summary = `\n结果：${pass} 通过 / ${fail} 失败`;
  console.log(summary);
  process.exit(fail === 0 ? 0 : 1);
}

void main();
