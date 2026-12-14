// tdd-ui-polish-u1-workdir-verify.ts
// U1（2026-11-30 UI polish 八项）契约脚本：工作目录按钮文案改为「工作目录」并移除冗余 + 按钮。
// 用例正本 = docs/plans/2026-11-30-ui-polish-8items/02-test-cases.md §U1（U1-TC1~TC10）
// 实现基准 = docs/plans/2026-11-30-ui-polish-8items/01-impl-details.md §U1
// 行为规范 = docs/plans/2026-11-30-ui-polish-8items/00-behavior-spec.md §U1
//
// 覆盖形态（出卷隔离约定）：
//   A 组 = resolveWorkspaceTriggerDisplay 纯函数 Node 行为直测（U1-TC7 全量边界 +
//          U1-TC2 已选态末段映射逻辑侧：null/undefined/""/"   " 四空值向、Windows/POSIX
//          尾斜杠、根目录「/」、混合分隔符）。
//   B 组 = ComposerWorkspaceBar.vue 与 shared 单源的结构契约（U1-TC1 空态文案/警示态/零
//          caret、TC3 零 + 按钮、TC4 菜单完整、TC5 Git 分支槽保留、TC6 双端单源、
//          TC8 清除回落链路、TC9 取消守卫、TC10 跨会话响应式无残影——均为结构侧）。
//   U1-TC2/TC4/TC5/TC6/TC8/TC9/TC10 的真窗 CDP 行为半由收口点
//   scripts/cdp-ui-polish-8items-e2e.mjs U1 段统一覆盖（本点不执行任何 CDP E2E）。
//   登记归收口点（selftest-static-list.txt / tsconfig.tdd.json 由 p-W6 统一登记）。
// 形态对齐 tdd-ui-e-input-area-verify.ts：check/readRel、`结果：N 通过 / M 失败` 末行、
// fail>0 则 process.exit(1)。运行：node node_modules/tsx/dist/cli.mjs scripts/tdd-ui-polish-u1-workdir-verify.ts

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

console.log('=== U1 工作目录按钮 · A 组 纯函数行为（Node 直测，U1-TC7 + TC2 逻辑侧） ===');

// composer-ui 纯函数模块装载（形态对齐 tdd-composer-git-branch-verify 的 require 先例 +
// tdd-ui-v2-p3-input-footer-verify 的「缺失不崩、逐条红」容错：不存在/装载失败时 A 组
// 逐条红，B 组照常出卷，保证 RED 阶段全量证据输出）。
type ComposerUi = typeof import('../src/shared/composer-ui');
let resolveWorkspaceTriggerDisplay: ComposerUi['resolveWorkspaceTriggerDisplay'] | undefined;
try {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  ({ resolveWorkspaceTriggerDisplay } = require('../src/shared/composer-ui'));
} catch { /* 模块缺失：A 组逐条红 */ }

check('U1-TC7 空值四向：null/undefined/""/"   " → { label: 工作目录, isUnset: true }', () => {
  assert.equal(typeof resolveWorkspaceTriggerDisplay, 'function', 'resolveWorkspaceTriggerDisplay 未定义或未导出');
  const f = resolveWorkspaceTriggerDisplay!;
  assert.deepEqual(f(null), { label: '工作目录', isUnset: true }, 'null 入参兜底失配');
  assert.deepEqual(f(undefined), { label: '工作目录', isUnset: true }, 'undefined 入参兜底失配');
  assert.deepEqual(f(''), { label: '工作目录', isUnset: true }, '空串入参兜底失配');
  assert.deepEqual(f('   '), { label: '工作目录', isUnset: true }, '纯空白未 trim，误按已选处理');
});

check('U1-TC7 Windows 尾斜杠（无盘符）："workspace\\desktop\\" → desktop（isUnset: false）', () => {
  const r = resolveWorkspaceTriggerDisplay!('workspace\\desktop\\');
  assert.deepEqual(r, { label: 'desktop', isUnset: false }, '尾斜杠截出空串或末段失配');
});

check('U1-TC7 POSIX 尾斜杠："/opt/claude-link/" → claude-link（isUnset: false）', () => {
  const r = resolveWorkspaceTriggerDisplay!('/opt/claude-link/');
  assert.deepEqual(r, { label: 'claude-link', isUnset: false }, 'POSIX 尾斜杠末段失配');
});

check('U1-TC7 根目录："/" → "/"（isUnset: false，非空串非兜底文案）', () => {
  const r = resolveWorkspaceTriggerDisplay!('/');
  assert.deepEqual(r, { label: '/', isUnset: false }, '根目录须回落原串 "/"');
  assert.notEqual(r.label, '未选择', '根目录不得回落旧文案「未选择」');
});

check('U1-TC7 补充边界：混合分隔符 "workspace\\code/claude-link" → claude-link（反斜杠归一 / 后取末段）', () => {
  assert.deepEqual(
    resolveWorkspaceTriggerDisplay!('workspace\\code/claude-link'),
    { label: 'claude-link', isUnset: false },
    '反斜杠未归一为 / 导致末段失配',
  );
});

check('U1-TC2 已选态末段映射（逻辑侧）："workspace\\claude-link" → claude-link', () => {
  const r = resolveWorkspaceTriggerDisplay!('workspace\\claude-link');
  assert.deepEqual(r, { label: 'claude-link', isUnset: false }, '已选目录末段失配（防已选态被写死「工作目录」）');
});

console.log('=== U1 工作目录按钮 · B 组 结构契约（ComposerWorkspaceBar + shared 单源） ===');

const cwb = readRel('src/renderer/components/chat/ComposerWorkspaceBar.vue');
const sharedUi = readRel('src/shared/composer-ui.ts');

// 按锚点字符串取「按钮开标签→闭标签」切片（与 tdd-ui-e-input-area-verify 同形提取器）
function buttonSliceByAnchor(src: string, anchor: string, label: string): string {
  const idx = src.indexOf(anchor);
  assert.ok(idx !== -1, `${label}：锚点 ${anchor} 缺失（钮未加 testid 或结构漂移）`);
  const from = src.lastIndexOf('<button', idx);
  assert.ok(from !== -1, `${label}：<button 开标签未找到`);
  const to = src.indexOf('</button>', idx);
  assert.ok(to > from, `${label}：</button> 闭标签未找到`);
  return src.slice(from, to + '</button>'.length);
}

const triggerTpl = cwb ? buttonSliceByAnchor(cwb, 'data-testid="workspace-trigger"', '工作目录触发钮') : '';

// ── U1-TC1（正常 · 结构）：空态文案「工作目录」+ 警示态保留 + 零 ⌄ ──
check('U1-TC1 组件消费单源函数：import + workspaceDisplay/workspaceLabel computed（消费 resolveWorkspaceTriggerDisplay）', () => {
  assert.ok(cwb.includes("from '../../../shared/composer-ui'"), '组件未从 shared/composer-ui 导入');
  assert.ok(cwb.includes('resolveWorkspaceTriggerDisplay'), '组件未消费 resolveWorkspaceTriggerDisplay（U1 单源收口丢失）');
  assert.ok(
    /const\s+workspaceDisplay\s*=\s*computed\(\(\)\s*=>\s*resolveWorkspaceTriggerDisplay\(activeSession\.value\?\.workingDir\)\)/.test(cwb),
    'workspaceDisplay computed 定义形态漂移（须基于 activeSession 响应式直喂函数）',
  );
  assert.ok(/const\s+workspaceLabel\s*=\s*computed\(\(\)\s*=>\s*workspaceDisplay\.value\.label\)/.test(cwb),
    'workspaceLabel 须取 workspaceDisplay.value.label');
});

check('U1-TC1 空态文案：组件零「未选择」独立字面量、零旧兜底行（title 全文字样除外，属 E2-05 契约保留）', () => {
  assert.ok(!cwb.includes("'未选择'"), '组件残留独立字面量 \'未选择\'（空态默认文案未改「工作目录」）');
  assert.ok(!cwb.includes("if (!dir) return '未选择';"), '旧 workspaceLabel 兜底行残留');
  assert.ok(sharedUi.includes("'工作目录'"), 'shared/composer-ui.ts 空值分支缺「工作目录」兜底');
});

check('U1-TC1 触发按钮保留未选警示态：bar-pill--warn 由 workspaceDisplay.isUnset 驱动（E2-04 形态随 U1 同步）', () => {
  assert.ok(
    triggerTpl.includes("'bar-pill--warn': workspaceDisplay.isUnset"),
    '触发钮 warn 类绑定丢失或未随 U1 切到 isUnset 驱动',
  );
});

check('U1-TC1 零下拉小箭头：bar-pill-caret 与 ⌄ 全文件零残留（模板 + 死样式）', () => {
  assert.ok(!cwb.includes('bar-pill-caret'), 'bar-pill-caret 残留（span 或死样式）');
  assert.ok(!cwb.includes('⌄'), '下拉箭头字符 ⌄ 残留');
});

// ── U1-TC3（正常 · 结构）：顶栏零独立 + 快捷添加按钮 ──
check('U1-TC3 零 + 快捷添加按钮：workspace-add-quick / quickAddWorkspace / bar-pill--icon 死样式零残留', () => {
  assert.ok(!cwb.includes('workspace-add-quick'), 'workspace-add-quick 按钮残留（仅视觉隐藏未删 DOM 同判红）');
  assert.ok(!cwb.includes('quickAddWorkspace'), 'quickAddWorkspace 函数死代码残留');
  assert.ok(!cwb.includes('bar-pill--icon'), 'bar-pill--icon 死样式残留');
  assert.ok(!cwb.includes('M12 5v14'), '加号 svg path（M12 5v14）残留');
});

// ── U1-TC4（正常 · 结构）：下拉菜单完整保留（删 + 不误伤菜单） ──
check('U1-TC4 下拉菜单完整：📁 选择目录… / 最近使用 / 逐条删除 / 清除工作空间 全保留', () => {
  for (const keep of ['📁 选择目录…', '最近使用', 'menu__row-delete', '清除工作空间'] as const) {
    assert.ok(cwb.includes(keep), `下拉菜单缺 ${keep}`);
  }
});

// ── U1-TC5（正常 · 结构）：Git 分支切换器槽位保留 ──
check('U1-TC5 GitBranchSelector 挂载保留：:working-dir / :disabled / @switched 三绑定不动', () => {
  const gbAt = cwb.indexOf('<GitBranchSelector');
  assert.ok(gbAt > -1, '顶栏缺 GitBranchSelector（分支槽被误删/遮挡）');
  const seg = cwb.slice(gbAt, cwb.indexOf('/>', gbAt) + 2);
  assert.ok(seg.includes(':working-dir="workingDir"'), 'GitBranchSelector :working-dir 绑定丢失');
  assert.ok(seg.includes(':disabled="sending"'), 'GitBranchSelector :disabled 绑定丢失');
  assert.ok(seg.includes('@switched="onBranchSwitched"'), 'GitBranchSelector @switched 绑定丢失');
});

// ── U1-TC6（正常 · 双端 · 结构侧）：文案逻辑单源，网页版无独立分支 ──
check('U1-TC6 双端单源：resolveWorkspaceTriggerDisplay 恰好 定义 1 处（shared）+ 消费 1 处（组件）', () => {
  const repoRoot = path.resolve(__dirname, '..');
  const roots = ['src/renderer', 'src/shared'];
  const hits: string[] = [];
  const walk = (dir: string): void => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (/\.(ts|vue)$/.test(ent.name)) {
        if (fs.readFileSync(p, 'utf8').includes('resolveWorkspaceTriggerDisplay')) {
          hits.push(path.relative(repoRoot, p).replace(/\\/g, '/'));
        }
      }
    }
  };
  for (const r of roots) walk(path.join(repoRoot, r));
  hits.sort();
  assert.deepEqual(
    hits,
    ['src/renderer/components/chat/ComposerWorkspaceBar.vue', 'src/shared/composer-ui.ts'],
    `工作目录文案逻辑须单源（定义 shared + 消费组件各 1 处），实际命中：${hits.join(' | ')}`,
  );
});

// ── U1-TC8（边界 · 结构侧）：清除工作空间后回落链路完整 ──
check('U1-TC8 清除回落链路：clearWorkspace → setActiveSessionWorkingDir(null) 保留（回落值由 computed 响应式重算）', () => {
  const fnAt = cwb.indexOf('async function clearWorkspace');
  assert.ok(fnAt > -1, 'clearWorkspace 函数缺失');
  const fnSeg = cwb.slice(fnAt, cwb.indexOf('}', cwb.indexOf('setActiveSessionWorkingDir', fnAt)) + 1);
  assert.ok(fnSeg.includes('setActiveSessionWorkingDir(null)'), '清除动作未置 null（回落「工作目录」无从触发）');
});

// ── U1-TC9（异常 · 结构侧）：取消选目录 null 不覆写 workingDir ──
check("U1-TC9 pickDirectory 取消守卫：if (r && r.kind === 'directory') 保留（取消 null 误清防线）", () => {
  const fnAt = cwb.indexOf('async function pickDirectory');
  assert.ok(fnAt > -1, 'pickDirectory 函数缺失');
  const fnSeg = cwb.slice(fnAt, cwb.indexOf('async function', fnAt + 10));
  assert.ok(fnSeg.includes("if (r && r.kind === 'directory')"), '取消对话框返回 null 的守卫丢失（误清目录回归）');
  assert.ok(fnSeg.includes('setActiveSessionWorkingDir(r.dir)'), '选中后未写回 r.dir');
  assert.ok(!cwb.includes('showOpenDialog'), '出现原生 dialog.showOpenDialog（网页版必挂死）');
});

// ── U1-TC10（并发竞态 · 结构侧）：跨会话切换文案随 activeSession 响应式刷新 ──
check('U1-TC10 响应式驱动：workspaceDisplay 基于 activeSession computed 直喂（无快照缓存残影）', () => {
  assert.ok(
    /resolveWorkspaceTriggerDisplay\(activeSession\.value\?\.workingDir\)/.test(cwb),
    'workspaceDisplay 未直喂 activeSession.value?.workingDir（跨会话快切可能残影）',
  );
  assert.ok(
    /const\s+activeSession\s*=\s*computed\(\(\)\s*=>\s*sessionStore\.activeSession\)/.test(cwb),
    'activeSession 非响应式 computed（store 状态变化不触发重算）',
  );
});

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
