// tdd-ui-polish-u10-cli-dialog-title-verify.ts
// 点 U10（ui-polish-8items round-001）结构钉组：「CLI 与数据存储目录」诊断弹窗移除第一节
//   冗余「Claude Code CLI」灰色小标题（ConfigPage.vue 模板唯一一行删除，零 CSS / 零逻辑改动）。
//
// 用例正本 = docs/plans/2026-11-30-ui-polish-8items/02-test-cases-addon.md U10 节
//   （U10-TC1 ~ U10-TC7；实施计划 docs/plans/2026-11-30-ui-polish-8items-plan.md「点 U10」节）。
//
// 覆盖（TC1~TC3 结构断言 + TC4~TC7 源码契约半边）：
//   U10-TC1 主标题保留：<h3 class="cli-diag__title">CLI 与数据存储目录</h3> + role=dialog /
//         aria-modal / aria-label 弹窗语义不动。
//   U10-TC2 第一节无独立 Claude Code CLI 小标题：弹窗内节小标题（cli-diag__label）总数 === 2、
//         第一节（CLI 三态检测节）切片零小标题、第一节开标签后直接以检测值行开头（无小标题插层）、
//         残留两枚小标题逐字 === 「配置与数据存储目录」「Claude Code 原生 settings 诊断」（含全
//         模板防回潮负钉：零 <div class="cli-diag__label">Claude Code CLI</div> 字面）。
//   U10-TC3 已安装结果行与「重新检测」钮保留；下方两节（存储目录 4 行 + 原生 settings 诊断）
//         小标题与内容完整。
//   U10-TC4 正在检测态：muted 分支逐字在场 + 三态互斥链 v-if / v-else-if / v-else 顺序保持。
//   U10-TC5 未检测到态：warn 分支逐字在场 + 安装指引 mono code 不动。
//   U10-TC6 检测异常态（源码契约半边；真窗由收口点 cdp-ui-polish-8items-e2e.mjs U10 段统一覆盖）：
//         config-store detectCli 失败兜底链（error = null 置底 / catch 置 this.error 含逐字兜底
//         文案 / finally 复位 detectingCli）+ ConfigPage 页级 toast--error 通道在场——异常态经既有
//         通道呈现，弹窗结构不因异常增减小标题（TC2 总数钉覆盖全状态）。
//   U10-TC7 连续 2 次「重新检测」往返（源码契约半边；真窗同上）：reDetectCli 在途守卫 +
//         按钮 :disabled 防重入 + @click 接线恰一 + 刷新链（detectCli + 原生 settings 诊断）不重写
//         + 关闭三路静态半边（遮罩 @click.self / 关闭钮 / Esc 监听挂卸）在场——往返全程弹窗
//         可正常关闭。
//
// 分层纪律：本脚本只钉**结构与源码契约字面**；CDP 真窗段（三态实渲 / 连点往返 / 关闭）
//   归收口点 cdp-ui-polish-8items-e2e.mjs U10 段，本脚本零重复。
// 运行：node node_modules/tsx/dist/cli.mjs scripts/tdd-ui-polish-u10-cli-dialog-title-verify.ts
//   （登记 scripts/selftest-static-list.txt 尾部 + tsconfig.tdd.json include 由收口点统一处理）。

import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const repoRoot = join(__dirname, '..');
// 读取统一折叠 CRLF→LF：切片与逐字断言对行尾不敏感（tdd-config-core-g1-g5-verify.ts 同型）。
const read = (rel: string): string => readFileSync(join(repoRoot, rel), 'utf8').replace(/\r\n/g, '\n');

const cp = read('src/renderer/pages/ConfigPage.vue');
const configStore = read('src/renderer/stores/config-store.ts');

const tplStart = cp.indexOf('<template>');
const template = cp.slice(tplStart, cp.lastIndexOf('</template>'));

// CLI 诊断弹窗切片：开合 v-if 起至所属 </Teleport> 止（tdd-config-core-g1-g5-verify.ts 同锚）。
const cliModalAt = template.indexOf('<div v-if="cliDiagModalOpen"');
const cliModal = cliModalAt === -1 ? '' : template.slice(cliModalAt, template.indexOf('</Teleport>', cliModalAt));

// 第一节（CLI 三态检测节）：无 v-if 前缀的 <section class="cli-diag__section">，至所属 </section>。
const cliSectionAt = cliModal.indexOf('<section class="cli-diag__section">');
const cliDiagCliSection = cliSectionAt === -1 ? '' : cliModal.slice(cliSectionAt, cliModal.indexOf('</section>', cliSectionAt));

// 弹窗 script 半边：reDetectCli / 关闭三路监听所在 <script setup> 块。
const scriptStart = cp.indexOf('<script');
const script = scriptStart === -1 ? '' : cp.slice(scriptStart, cp.indexOf('</script>', scriptStart));

function countOccurrences(haystack: string, needle: string): number {
  let n = 0;
  let i = haystack.indexOf(needle);
  while (i > -1) { n += 1; i = haystack.indexOf(needle, i + needle.length); }
  return n;
}

let pass = 0;
let fail = 0;
function check(name: string, fn: () => void): void {
  try { fn(); pass++; console.log(`  ✅ ${name}`); }
  catch (e) { fail++; console.log(`  ❌ ${name} — ${(e as Error).message.split('\n')[0]}`); }
}

console.log('=== U10-TC1 主标题保留（弹窗语义不动） ===');
check('TC1-① 弹窗主标题逐字保留 <h3 class="cli-diag__title">CLI 与数据存储目录</h3>', () => {
  assert.ok(cliModal.includes('<h3 class="cli-diag__title">CLI 与数据存储目录</h3>'), '弹窗主标题缺失/漂移');
});
check('TC1-② role=dialog + aria-modal + aria-label 弹窗语义不动', () => {
  assert.ok(
    cliModal.includes('<div class="cli-diag" role="dialog" aria-modal="true" aria-label="CLI 与数据存储目录">'),
    '弹窗 dialog 语义形态漂移',
  );
});

console.log('=== U10-TC2 第一节无独立 Claude Code CLI 小标题（节小标题总数 === 2） ===');
check('TC2-① 弹窗内节小标题（cli-diag__label）总数 === 2', () => {
  const n = countOccurrences(cliModal, '<div class="cli-diag__label">');
  assert.strictEqual(n, 2, `弹窗内节小标题总数期望 2，实为 ${n}`);
});
check('TC2-② 第一节（CLI 三态检测节）切片零小标题', () => {
  assert.ok(cliDiagCliSection !== '', '第一节切片未找到');
  assert.strictEqual(
    countOccurrences(cliDiagCliSection, 'cli-diag__label'), 0,
    '第一节仍残留节小标题（冗余 Claude Code CLI 小标题未移除或移错位）',
  );
});
check('TC2-③ 第一节开标签后直接以检测值行开头（无小标题插层）', () => {
  const bodyStart = cliSectionAt + '<section class="cli-diag__section">'.length;
  const body = cliModal.slice(bodyStart).trimStart();
  assert.ok(
    body.startsWith('<div v-if="store.detectingCli"'),
    '第一节首元素不再是检测中值行（出现小标题/其他插层）',
  );
});
check('TC2-④ 残留两枚小标题逐字 =「配置与数据存储目录」「Claude Code 原生 settings 诊断」（顺序保持）', () => {
  const labels = [...cliModal.matchAll(/<div class="cli-diag__label">([^<]*)<\/div>/g)].map((m) => m[1]);
  assert.deepStrictEqual(
    labels, ['配置与数据存储目录', 'Claude Code 原生 settings 诊断'],
    `弹窗节小标题清单漂移：${JSON.stringify(labels)}`,
  );
});
check('TC2-⑤ 防回潮负钉：全模板零 <div class="cli-diag__label">Claude Code CLI</div> 字面', () => {
  const n = countOccurrences(template, '<div class="cli-diag__label">Claude Code CLI</div>');
  assert.strictEqual(n, 0, `冗余小标题字面残留 ${n} 处（防回潮）`);
});

console.log('=== U10-TC3 已安装结果行与重新检测钮保留；下方两节完整 ===');
check('TC3-① 已安装结果行（ok 语义态 + 版本 + 路径 mono code）保留', () => {
  assert.ok(cliDiagCliSection.includes('v-else-if="store.cliStatus?.installed"'), '已安装分支缺失');
  assert.ok(
    cliDiagCliSection.includes('Claude Code CLI 已安装 — {{ store.cliStatus.version }}'),
    '已安装文案骨架漂移',
  );
  assert.ok(
    cliDiagCliSection.includes('(<code class="cli-diag__mono" :title="store.cliStatus?.path ?? undefined">{{ store.cliStatus.path }}</code>)'),
    '路径 mono code 包裹/括号位置漂移',
  );
});
check('TC3-② 「重新检测」钮逐字保留（:disabled 防重入 + @click=reDetectCli）', () => {
  assert.ok(
    cliDiagCliSection.includes('<button type="button" class="cli-diag__redetect" :disabled="store.detectingCli" @click="reDetectCli">重新检测</button>'),
    '重新检测钮形态/接线漂移',
  );
});
check('TC3-③ 「配置与数据存储目录」节：小标题 + 存储 4 行内容完整', () => {
  assert.ok(cliModal.includes('<div class="cli-diag__label">配置与数据存储目录</div>'), '存储目录节小标题缺失');
  for (const marker of ['store.storageInfo.userData', 'store.storageInfo.config', 'store.storageInfo.workspaces', 'store.storageInfo.db']) {
    assert.ok(cliModal.includes(marker), `存储目录节内容行缺失：${marker}`);
  }
});
check('TC3-④ 「Claude Code 原生 settings 诊断」节：小标题 + 内容行（cwd / env 警示）完整', () => {
  assert.ok(cliModal.includes('<div class="cli-diag__label">Claude Code 原生 settings 诊断</div>'), '原生诊断节小标题缺失');
  assert.ok(cliModal.includes('store.nativeSettingsDiagnostic.cwd'), '原生诊断节工作目录行缺失');
  assert.ok(cliModal.includes('envKeysBySource'), '原生诊断节 env 警示行缺失');
});

console.log('=== U10-TC4 正在检测态（源码契约半边，真窗归收口点 CDP 段） ===');
check('TC4-① muted 检测中分支逐字在场且位于第一节顶部', () => {
  assert.ok(
    cliDiagCliSection.includes('<div v-if="store.detectingCli" class="cli-diag__val cli-diag__val--muted">正在检测 Claude Code CLI...</div>'),
    '检测中分支（muted 文本态）形态/文案漂移',
  );
});
check('TC4-② 三态互斥链 v-if / v-else-if / v-else 顺序保持（检测中 → 已安装 → 未检测到）', () => {
  const atIf = cliDiagCliSection.indexOf('v-if="store.detectingCli"');
  const atInstalled = cliDiagCliSection.indexOf('v-else-if="store.cliStatus?.installed"');
  const atElse = cliDiagCliSection.indexOf('<div v-else class="cli-diag__val cli-diag__val--warn">');
  assert.ok(atIf !== -1 && atInstalled !== -1 && atElse !== -1, '三态分支缺失');
  assert.ok(atIf < atInstalled && atInstalled < atElse, `三态分支顺序漂移：${atIf}/${atInstalled}/${atElse}`);
});
check('TC4-③ 检测中文案不含小标题（该分支切片零 cli-diag__label）', () => {
  const at = cliDiagCliSection.indexOf('v-if="store.detectingCli"');
  const branch = cliDiagCliSection.slice(at, cliDiagCliSection.indexOf('v-else-if', at));
  assert.strictEqual(countOccurrences(branch, 'cli-diag__label'), 0, '检测中分支出现小标题');
});

console.log('=== U10-TC5 未检测到态（源码契约半边，真窗归收口点 CDP 段） ===');
check('TC5-① warn 分支逐字在场：未检测到文案 + 安装指引 mono code', () => {
  assert.ok(cliDiagCliSection.includes('<div v-else class="cli-diag__val cli-diag__val--warn">'), '未检测到分支（warn 文本态）缺失');
  assert.ok(cliDiagCliSection.includes('未检测到 Claude Code CLI。请先安装：'), '未检测到文案漂移');
  assert.ok(
    cliDiagCliSection.includes('<code class="cli-diag__mono">npm install -g @anthropic-ai/claude-code</code>'),
    '安装命令未以 cli-diag__mono code 元素包裹',
  );
});
check('TC5-② 未检测到分支切片零小标题', () => {
  const at = cliDiagCliSection.indexOf('<div v-else class="cli-diag__val cli-diag__val--warn">');
  const branch = cliDiagCliSection.slice(at, cliDiagCliSection.indexOf('</section>', at));
  assert.strictEqual(countOccurrences(branch, 'cli-diag__label'), 0, '未检测到分支出现小标题');
});

console.log('=== U10-TC6 检测异常态（store.error 兜底通道源码契约，真窗归收口点 CDP 段） ===');
check('TC6-① config-store detectCli 失败兜底链：置位 → catch 置 error（含逐字兜底文案）→ finally 复位', () => {
  const at = configStore.indexOf('async detectCli() {');
  assert.ok(at !== -1, 'config-store 缺 detectCli 实现');
  const body = configStore.slice(at, configStore.indexOf('},', configStore.indexOf('finally', at)));
  assert.ok(body.includes('this.detectingCli = true;'), 'detectCli 未先置位 detectingCli');
  assert.ok(body.includes('this.error = null;'), 'detectCli 未先清空 error');
  assert.ok(
    body.includes("this.error = error instanceof Error ? error.message : '检测 Claude Code CLI 失败';"),
    'detectCli catch 兜底文案/形态漂移',
  );
  assert.ok(body.includes('finally') && body.includes('this.detectingCli = false;'), 'detectCli finally 未复位 detectingCli');
});
check('TC6-② 异常态经既有页级 toast--error 通道呈现（弹窗结构不因异常改动）', () => {
  assert.ok(
    cp.includes('<div v-if="store.error && !toast" class="toast toast--error">{{ store.error }}</div>'),
    '页级 toast--error 通道漂移',
  );
});

console.log('=== U10-TC7 连续 2 次重新检测往返（源码契约半边，真窗归收口点 CDP 段） ===');
check('TC7-① reDetectCli 在途守卫 + 刷新链（CLI 检测 + 原生 settings 诊断）不重写', () => {
  assert.ok(script.includes('if (store.detectingCli) return;'), 'reDetectCli 在途守卫缺失');
  assert.ok(script.includes('await store.detectCli();'), 'reDetectCli 未直调既有 store.detectCli()');
  assert.ok(
    script.includes('await refreshNativeSettingsDiagnostic(store.config.workingDirectory);'),
    'reDetectCli 原生 settings 诊断刷新链漂移',
  );
});
check('TC7-② 按钮 :disabled 防重入 + @click=reDetectCli 接线恰一（连点防抖）', () => {
  assert.strictEqual(countOccurrences(cliModal, '@click="reDetectCli"'), 1, `重新检测钮接线数期望 1，实为 ${countOccurrences(cliModal, '@click="reDetectCli"')}`);
  assert.ok(cliModal.includes(':disabled="store.detectingCli"'), '重新检测钮 :disabled 防重入绑定缺失');
});
check('TC7-③ 关闭三路静态半边在场（遮罩 @click.self / 关闭钮 / Esc 监听随开关联动挂卸）', () => {
  assert.ok(cliModal.includes('@click.self="closeCliDiag"'), '遮罩点击关闭接线缺失');
  assert.ok(cliModal.includes('aria-label="关闭" @click="closeCliDiag"'), '关闭钮接线缺失');
  assert.ok(script.includes("if (e.key === 'Escape') closeCliDiag();"), 'Esc 关闭分支缺失');
  assert.ok(script.includes("window.addEventListener('keydown', onCliDiagKeydown)"), 'Esc 监听挂载缺失');
  assert.ok(script.includes("window.removeEventListener('keydown', onCliDiagKeydown)"), 'Esc 监听卸载缺失');
});

console.log(`\n=== U10 结构钉结果：${pass} 通过 / ${fail} 失败 ===`);
if (fail > 0) process.exit(1);
