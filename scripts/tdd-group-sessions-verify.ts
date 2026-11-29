// tdd-group-sessions-verify.ts
// 会话侧栏「项目分组」纯函数契约：projectLabel + groupSessionsByProject（曾属会话管理页，后随分组入口移入 AppSidebar 侧栏）。
// 运行：npx tsx scripts/tdd-group-sessions-verify.ts
import { strict as assert } from 'node:assert';
import * as nodePath from 'node:path';
import { tmpdir } from 'node:os';
import { projectLabel, groupSessionsByProject } from '../src/renderer/utils/group-sessions';
import type { Session } from '../src/shared/types/session';

let pass = 0;
let fail = 0;
function check(name: string, fn: () => void): void {
  try { fn(); pass++; console.log(`  ✅ ${name}`); }
  catch (e) { fail++; console.log(`  ❌ ${name} — ${(e as Error).message}`); }
}

function session(id: string, workingDir: string | null, pinnedAt: number | null = null): Session {
  return {
    id,
    name: `会话-${id}`,
    cliSessionId: null,
    model: 'glm-5.2',
    providerOverride: null,
    modelOverride: null,
    workingDir,
    permissionMode: null,
    maxTurns: 10,
    thinkingLevel: null,
    pinnedAt,
    createdAt: '2026-08-24T00:00:00.000Z',
    updatedAt: '2026-08-24T00:00:00.000Z',
    lastContextTokens: null,
    lastContextUpdatedAt: null,
    lastContextWindow: null,
    lastContextUsed: null,
    lastContextUsedCapacity: null,
    lastContextUsedAt: null,
  } as unknown as Session;
}

check('projectLabel 取末段目录名（正斜杠）', () => {
  // 夹具去盘符字面（fix-r4 round-004 备忘-3，原为实仓 MSYS 形路径字面量）：os.tmpdir() 推导后
  // split(path.sep).join('/') 正斜杠形（与同文件既有 tmpdir 夹具同款），取末段语义不变。
  const fixtureDir = nodePath.join(tmpdir(), 'claude-link-tdd-group-fixture');
  assert.equal(projectLabel(fixtureDir.split(nodePath.sep).join('/')), 'claude-link-tdd-group-fixture');
});

check('projectLabel 兼容 Windows 反斜杠路径', () => {
  // 夹具去盘符字面（fix-r3 round-003 C-备-2，原为实仓绝对路径反斜杠转义字面量）：os.tmpdir() 推导
  // 反斜杠形态（win32 nodePath.join 产出），projectLabel 取末段语义不变。
  assert.equal(projectLabel(nodePath.join(tmpdir(), 'claude-link-tdd-group-fixture')), 'claude-link-tdd-group-fixture');
});

check('projectLabel 对只有根斜杠/空段不抛错且回落原文', () => {
  assert.equal(projectLabel('/'), '/');
  assert.equal(projectLabel(''), '');
});

check('按项目分组：同 workingDir 归一组，顺序按首次出现', () => {
  const a1 = session('a1', '/d/p1');
  const b1 = session('b1', '/d/p2');
  const a2 = session('a2', '/d/p1');
  const groups = groupSessionsByProject([a1, b1, a2]);
  assert.equal(groups.length, 2);
  assert.deepEqual(groups.map((g) => g.label), ['p1', 'p2']);
  assert.deepEqual(groups[0].sessions.map((s) => s.id), ['a1', 'a2']);
  assert.deepEqual(groups[1].sessions.map((s) => s.id), ['b1']);
});

check('无工作空间的会话归入「未选择工作空间」', () => {
  const n1 = session('n1', null);
  const p1 = session('p1', '/d/p1');
  const n2 = session('n2', null);
  const groups = groupSessionsByProject([n1, p1, n2]);
  assert.equal(groups.length, 2);
  const none = groups.find((g) => g.key === '__none__')!;
  assert.equal(none.label, '未选择工作空间');
  assert.deepEqual(none.sessions.map((s) => s.id), ['n1', 'n2']);
});

check('同路径不同分隔符归一（正斜杠与反斜杠视为同一项目）', () => {
  // 夹具去盘符字面（fix-r3 round-003 C-备-2，原为实仓绝对路径字面量）：os.tmpdir() 推导
  // 同一路径的正/反斜杠两形态；归一为纯字符串折叠（group-sessions.ts replace(/\\/g,'/')），不触 fs。
  const fixtureDir = nodePath.join(tmpdir(), 'claude-link-tdd-group-fixture');
  const a = session('a', fixtureDir.split(nodePath.sep).join('/'));
  const b = session('b', fixtureDir);
  const groups = groupSessionsByProject([a, b]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].sessions.length, 2);
});

check('空列表返回空数组', () => {
  assert.deepEqual(groupSessionsByProject([]), []);
});

// ── UI13-P3 置顶跨组提取（原 P2 点 S4「组内置顶优先」行为按条目 4 升级：置顶一律浮顶整列表
//    最前，改钉记录见 docs/plans/2026-11-14-ui13-batch）──

check('置顶跨组提取：置顶会话齐集 __pinned__ 首组，原项目组不含置顶（组归属随提取变更）', () => {
  const a1 = session('a1', '/d/p1');
  const a2pin = session('a2-pin', '/d/p1', 2000);
  const b1 = session('b1', '/d/p2');
  const a3 = session('a3', '/d/p1');
  const groups = groupSessionsByProject([a1, a2pin, b1, a3]);
  assert.equal(groups.length, 3); // __pinned__ + p1 + p2（置顶提取不新建项目组）
  assert.equal(groups[0].key, '__pinned__');
  assert.equal(groups[0].label, '置顶');
  assert.deepEqual(groups[0].sessions.map((s) => s.id), ['a2-pin']);
  assert.deepEqual(groups[1].sessions.map((s) => s.id), ['a1', 'a3']); // p1 不含置顶
  assert.deepEqual(groups[2].sessions.map((s) => s.id), ['b1']); // p2 不含置顶
});

check('置顶组内按 pinnedAt DESC（后置顶在前，跨项目混合排序）', () => {
  const rest1 = session('r1', '/d/p1');
  const pinOld = session('pin-old', '/d/p1', 100);
  const rest2 = session('r2', '/d/p2');
  const pinNew = session('pin-new', '/d/p2', 900);
  const groups = groupSessionsByProject([rest1, pinOld, rest2, pinNew]);
  assert.equal(groups.length, 3);
  assert.equal(groups[0].key, '__pinned__');
  assert.deepEqual(groups[0].sessions.map((s) => s.id), ['pin-new', 'pin-old']);
  assert.deepEqual(groups[1].sessions.map((s) => s.id), ['r1']); // p1
  assert.deepEqual(groups[2].sessions.map((s) => s.id), ['r2']); // p2
});

check('无 pinnedAt 字段（旧数据 undefined）与 null 一致按未置顶处理', () => {
  const noField = session('nofield', '/d/p1');
  delete (noField as { pinnedAt?: number | null }).pinnedAt;
  const plain = session('plain', '/d/p1', null);
  const groups = groupSessionsByProject([noField, plain]);
  assert.equal(groups.length, 1); // 无 __pinned__ 组
  assert.deepEqual(groups[0].sessions.map((s) => s.id), ['nofield', 'plain']);
});

check('「未选择工作空间」的置顶会话同样跨组提取（null workingDir 不影响 __pinned__ 归集）', () => {
  const n1 = session('n1', null);
  const n2pin = session('n2-pin', null, 500);
  const n3 = session('n3', null);
  const groups = groupSessionsByProject([n1, n2pin, n3]);
  assert.equal(groups[0].key, '__pinned__');
  assert.deepEqual(groups[0].sessions.map((s) => s.id), ['n2-pin']);
  const none = groups.find((g) => g.key === '__none__')!;
  assert.deepEqual(none.sessions.map((s) => s.id), ['n1', 'n3']);
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
