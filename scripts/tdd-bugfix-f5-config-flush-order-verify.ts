// tdd-bugfix-f5-config-flush-order-verify.ts
// F5（P3，横切复查 2026-09-08）契约钉：ConfigPage 卸载自动保存 flush 顺序缺陷——
// onBeforeUnmount 里 lastSavedSnapshot = configSnapshot() 在 void store.saveConfig()
// 之前执行且不 await：保存失败（磁盘/IPC 异常）→ 基线已前移 → 「无变化」短路吞掉重试，
// 用户已导航离开、store.error 无展示位——纯静默丢失。对照同页手动保存（handleSave）
// 是 await+catch+toast 的正确形态。
//
// 修复语义：卸载 flush 改为 saveConfig() 完成后再前移基线（.then），失败进 .catch
// 置 error 态且不前移基线。
//
// 记账更正（B2 契约普查 2026-09-08）：本脚本原注释宣称「失败可重试/若组件仍存活 watch
// 可重试」——该语义已被 adversarial 复查否定（卸载后 watcher 随 setup 停止、saveStatus
// 卸载后无渲染），为无效修复发过绿灯。失败路径的跨卸载可感知与可重试现由 h1 承载
// （lastSaveFailed 模块级标志 + performInit 重存）；本脚本仅钉 flush 的**顺序形态**
// （.then 前移基线/.catch 置 error，结构契约），不再背书失效语义。
//
// 运行：npx tsx scripts/tdd-bugfix-f5-config-flush-order-verify.ts

import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';

const repoRoot = path.resolve(__dirname, '..');
const page = fs.readFileSync(path.join(repoRoot, 'src/renderer/pages/ConfigPage.vue'), 'utf8');

let pass = 0;
let fail = 0;
function check(name: string, cond: (() => void) | boolean): void {
  try {
    if (typeof cond === 'function') cond();
    else if (!cond) throw new Error('断言为假');
    pass += 1; console.log(`  ✅ ${name}`);
  }
  catch (e) { fail += 1; console.log(`  ✗ ${name} — ${(e as Error).message.slice(0, 200)}`); }
}

console.log('=== F5 设置页卸载 flush 顺序 ===');
{
  const at = page.indexOf('onBeforeUnmount(() => {');
  check('onBeforeUnmount flush 块存在', at !== -1);
  if (at !== -1) {
    const block = page.slice(at, page.indexOf('});', at) + 3);

    check('flush 块不再「基线先行」', !/lastSavedSnapshot = configSnapshot\(\);[\s\S]*store\.saveConfig\(\)/.test(block));
    check('flush 块不再裸 fire-and-forget（void store.saveConfig();）', !block.includes('void store.saveConfig();'));
    // P2-1 同步（2026-09-18）：flush 改走 saveUntilSettled 有界重试——撞在途保存（{saved:false}）
    // 时重试，仅真实落定才前移基线；原「.then(() => lastSavedSnapshot…)」无条件前移形态被
    // {saved} 信号语义取代（申报见实施报告）。
    check('保存真实落定（saved）后才前移基线', /\.then\(\(saved\) => \{\s*if \(saved\) lastSavedSnapshot = configSnapshot\(\);/.test(block));
    check('失败路径（!saved 与 .catch）不前移基线且置 error 态', /else saveStatus\.value = 'error';/.test(block) && /\.catch\(\(\) => \{\s*saveStatus\.value = 'error';\s*\}\)/.test(block));
    check('仍在防抖定时器存在时才 flush', block.includes('if (saveTimer)'));
  }

  // 回归：P4（ui-v2 round-001）同步——「立即保存」按钮与 handleSave 整链移除（所有设置即时生效，
  // 落盘唯一通道 = 防抖自动保存 + 卸载 flush），saveUntilSettled 有界重试仅由卸载 flush 消费。
  // 原「handleSave await+catch+toast」两钉随该 UI 撤除反向重写为负断言（防回潮）：
  // 手动保存入口若回归而卸载 flush 形态不回归，视为旧「立即保存」UI 复活（F5 顺序缺陷的温床）。
  check('handleSave / @click="handleSave" 已随「立即保存」移除（负断言，防回潮）',
    !page.includes('async function handleSave()') && !page.includes('@click="handleSave"'));
  check('saveUntilSettled 仍由卸载 flush 消费（撞在途保存不丢语义保留）',
    /onBeforeUnmount\(\(\) => \{[\s\S]*?saveUntilSettled\(\)/.test(page));
}

console.log(`\nverify 结果：${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
