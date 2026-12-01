// scripts/tdd-ui-polish-u3-connection-drift-verify.ts
// UI 打磨批 U3（计划 2026-11-30-ui-polish-8items-plan 点 U3）：连接切换提示收窄为
// 「仅中途切换时展示」+ 精简文案。隔离用例卷 U3-TC1~TC11（02-test-cases.md）：
// Node 侧直测连接基线状态机（createConnectionDriftTracker）与格式化
// （formatConnectionDriftMessage）行为，外加 sdk-backend 接线结构契约（TC9 结构侧）。
// 覆盖四向：TC1~TC4 正常 / TC5~TC7 边界 / TC8~TC9 异常 / TC10~TC11 并发竞态。
// 运行：node node_modules/tsx/dist/cli.mjs scripts/tdd-ui-polish-u3-connection-drift-verify.ts

import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  createConnectionDriftTracker,
  formatConnectionDriftMessage,
  type ConnectionEndpointSnapshot,
} from '../src/shared/session-model';

const repoRoot = path.resolve(__dirname, '..');
const read = (rel: string): string => fs.readFileSync(path.join(repoRoot, rel), 'utf8');

let pass = 0;
let fail = 0;
function check(name: string, fn: () => void): void {
  try { fn(); pass += 1; console.log(`  ✅ ${name}`); }
  catch (e) { fail += 1; console.log(`  ❌ ${name} — ${(e as Error).message.slice(0, 240)}`); }
}

const A: ConnectionEndpointSnapshot = { providerId: 'p1', providerName: 'sub2api', modelId: 't-glm-5.3-flash' };
const B: ConnectionEndpointSnapshot = { providerId: 'p1', providerName: 'sub2api', modelId: 't-deepseek-flash' };
const C: ConnectionEndpointSnapshot = { providerId: 'p3', providerName: 'relay-c', modelId: 't-glm-5.3-flash' };

console.log('\n=== U3 正常路径（TC1~TC4）===');

// U3-TC1：新会话首回合 recordAndCheck 返回 null，不含「初始化」或旧提示。
check('U3-TC1（正常）: 新会话首回合静默建基线零提示（无「初始化」）', () => {
  const t = createConnectionDriftTracker();
  const r = t.recordAndCheck('tc1', A);
  assert.equal(r, null, `首回合应返回 null，实际 ${JSON.stringify(r)}`);
  assert.ok(!String(r).includes('初始化'), '首回合不得出现「初始化」文案');
});

// U3-TC2：同会话第二回合三元组全等 → null。
check('U3-TC2（正常）: 同会话第二回合三元组全等返回 null', () => {
  const t = createConnectionDriftTracker();
  t.recordAndCheck('tc2', A);
  const r = t.recordAndCheck('tc2', { providerId: 'p1', providerName: 'sub2api', modelId: 't-glm-5.3-flash' });
  assert.equal(r, null, `同连接第二回合应返回 null，实际 ${JSON.stringify(r)}`);
});

// U3-TC3：切模型产出精确精简文案，不含旧前后缀。
check('U3-TC3（正常）: 中途切模型返回精确精简文案（无旧前后缀）', () => {
  const t = createConnectionDriftTracker();
  t.recordAndCheck('tc3', A);
  const r = t.recordAndCheck('tc3', B);
  assert.equal(r, '已由sub2api / t-glm-5.3-flash 改变为 sub2api / t-deepseek-flash');
  assert.ok(!r!.includes('本回合起连接已切换'), '不得残留旧前缀「本回合起连接已切换：」');
  assert.ok(!r!.includes('若非你主动切换'), '不得残留旧冗余后缀「若非你主动切换」');
  assert.ok(!r!.includes('→'), '不得残留旧箭头分隔符');
});

// U3-TC4：切供应商产出消息并刷新基线；第 3 回合维持 B 返回 null。
check('U3-TC4（正常）: 切供应商产出消息并刷新基线，第 3 回合零输出', () => {
  const t = createConnectionDriftTracker();
  t.recordAndCheck('tc4', { providerId: 'p1', providerName: 'sub2api', modelId: 'm1' });
  const r2 = t.recordAndCheck('tc4', { providerId: 'p2', providerName: 'relay-b', modelId: 'm1' });
  assert.equal(r2, '已由sub2api / m1 改变为 relay-b / m1');
  const r3 = t.recordAndCheck('tc4', { providerId: 'p2', providerName: 'relay-b', modelId: 'm1' });
  assert.equal(r3, null, `基线刷新后第 3 回合应返回 null，实际 ${JSON.stringify(r3)}`);
});

console.log('\n=== U3 边界值（TC5~TC7）===');

// U3-TC5：仅 providerName 变更或仅 providerId 变更（同名不同 ID）均触发。
check('U3-TC5（边界）: 仅供应商名变更 / 仅供应商 ID 变更均触发提示', () => {
  const tA = createConnectionDriftTracker();
  tA.recordAndCheck('tc5a', { providerId: 'p1', providerName: '旧名称', modelId: 'm1' });
  const rA = tA.recordAndCheck('tc5a', { providerId: 'p1', providerName: '新名称', modelId: 'm1' });
  assert.equal(rA, '已由旧名称 / m1 改变为 新名称 / m1', '仅 providerName 变更必须触发');

  const tB = createConnectionDriftTracker();
  tB.recordAndCheck('tc5b', { providerId: 'p1', providerName: '同名', modelId: 'm1' });
  const rB = tB.recordAndCheck('tc5b', { providerId: 'p2', providerName: '同名', modelId: 'm1' });
  assert.ok(typeof rB === 'string' && rB.length > 0, '仅 providerId 变更（同名不同 ID）必须触发');
  assert.equal(rB, '已由同名 / m1 改变为 同名 / m1');
});

// U3-TC6：库外空字段双向切换均产出可读占位，不含 null/undefined/初始化。
check('U3-TC6（边界）: 空字段双向切换占位可读，绝无 null/undefined/初始化 字面量', () => {
  const empty: ConnectionEndpointSnapshot = { providerId: null, providerName: null, modelId: '' };
  const t = createConnectionDriftTracker();
  t.recordAndCheck('tc6', empty);
  const fwd = t.recordAndCheck('tc6', { providerId: 'p1', providerName: 'sub2api', modelId: 'm2' });
  assert.ok(typeof fwd === 'string');
  assert.ok(!fwd.includes('null') && !fwd.includes('undefined') && !fwd.includes('初始化'), `空字段不得漏字面量：${fwd}`);
  assert.ok(fwd.includes('默认配置') && fwd.includes('默认模型'), `空字段须占位：${fwd}`);
  assert.equal(fwd, '已由默认配置 / 默认模型 改变为 sub2api / m2');

  // 反向切换（sub2api/m2 → 空字段）同样占位可读。
  const back = t.recordAndCheck('tc6', empty);
  assert.equal(back, '已由sub2api / m2 改变为 默认配置 / 默认模型');
  assert.ok(!back.includes('null') && !back.includes('undefined'), `反向空字段不得漏字面量：${back}`);

  // 纯空白字段同样落占位（trim 兜底）。
  const ws = formatConnectionDriftMessage({ providerName: '   ', modelId: '\t' }, { providerName: 'sub2api', modelId: 'm2' });
  assert.equal(ws, '已由默认配置 / 默认模型 改变为 sub2api / m2', `纯空白字段须占位：${ws}`);
});

// U3-TC7：连续切换 A→B→C，第 2 条旧侧必须为 B（基线逐轮递进）。
check('U3-TC7（边界）: 连续三次变更基线逐轮递进（A→B→C）', () => {
  const t = createConnectionDriftTracker();
  t.recordAndCheck('tc7', { providerId: 'pa', providerName: '供应商A', modelId: 'm1' });
  const r1 = t.recordAndCheck('tc7', { providerId: 'pb', providerName: '供应商B', modelId: 'm1' });
  assert.equal(r1, '已由供应商A / m1 改变为 供应商B / m1');
  const r2 = t.recordAndCheck('tc7', { providerId: 'pc', providerName: '供应商C', modelId: 'm1' });
  assert.equal(r2, '已由供应商B / m1 改变为 供应商C / m1', '第 2 条旧侧必须为 B（基线已递进），不得仍为 A');
});

console.log('\n=== U3 异常路径（TC8~TC9）===');

// U3-TC8：模拟重启 clearAll() 后既有会话首发言返回 null（静默重建基线）。
check('U3-TC8（异常）: clearAll 模拟重启后既有会话首发言静默重建基线', () => {
  const t = createConnectionDriftTracker();
  t.recordAndCheck('tc8', { providerId: 'p0', providerName: '旧连接', modelId: 'm0' });
  t.clearAll();
  const r = t.recordAndCheck('tc8', { providerId: 'p1', providerName: 'sub2api', modelId: 't-glm-5.3-flash' });
  assert.equal(r, null, `重启后首发言应静默建基线返回 null，实际 ${JSON.stringify(r)}`);
  assert.ok(!String(r).includes('初始化'), '重启重建基线不得误报「初始化」');
});

// U3-TC9：clearSession 后同 ID 首发言返回 null + sdk-backend 结构契约。
check('U3-TC9（异常·行为）: clearSession 后同 ID 首发言视为新基线', () => {
  const t = createConnectionDriftTracker();
  t.recordAndCheck('tc9', A);
  t.clearSession('tc9');
  const r = t.recordAndCheck('tc9', { providerId: 'p9', providerName: '新连接', modelId: 'm9' });
  assert.equal(r, null, `删除清理后同 ID 首发言应返回 null，实际 ${JSON.stringify(r)}`);
});
check('U3-TC9（异常·结构）: markSessionDeleted 显式调用 connectionDriftTracker.clearSession(sessionId)', () => {
  const backend = read('src/main/modules/sdk-backend.ts');
  const fnIdx = backend.indexOf('export function markSessionDeleted(');
  assert.ok(fnIdx > -1, '未找到 markSessionDeleted');
  const body = backend.slice(fnIdx, backend.indexOf('\n}', fnIdx));
  assert.match(body, /connectionDriftTracker\.clearSession\(sessionId\);/, 'markSessionDeleted 缺漂移基线清理（内存泄漏/串台风险）');
  assert.ok(!body.includes('sessionLastEffective'), 'markSessionDeleted 仍引用已废除的 sessionLastEffective');
});

console.log('\n=== U3 并发竞态（TC10~TC11）===');

// U3-TC10：多会话交替 S1(A)→S2(B)→S1(A)→S2(B)→S1(C)，前 4 次 null，仅第 5 次产出。
check('U3-TC10（并发）: 多会话交替基线严格按会话隔离', () => {
  const t = createConnectionDriftTracker();
  const B2: ConnectionEndpointSnapshot = { providerId: 'p2', providerName: 'b-relay', modelId: 't-deepseek-flash' };
  const r1 = t.recordAndCheck('s1', A);
  const r2 = t.recordAndCheck('s2', B2);
  const r3 = t.recordAndCheck('s1', A);
  const r4 = t.recordAndCheck('s2', B2);
  const r5 = t.recordAndCheck('s1', C);
  assert.equal(r1, null, 'S1 首回合应静默');
  assert.equal(r2, null, 'S2 首回合应静默');
  assert.equal(r3, null, 'S1 第二回合（仍 A）应静默');
  assert.equal(r4, null, 'S2 第二回合（仍 B）应静默');
  assert.equal(r5, '已由sub2api / t-glm-5.3-flash 改变为 relay-c / t-glm-5.3-flash', '第 5 次 S1 A→C 必须产出');
  assert.ok(!r5.includes('t-deepseek-flash'), 'S1 漂移消息不得参考 S2 的连接 B');
});

// U3-TC11：A→B 后重试 B（如 resume 重试），仅首次返回消息，重试不双发。
check('U3-TC11（并发）: 漂移后同连接重试不双发消息', () => {
  const t = createConnectionDriftTracker();
  t.recordAndCheck('tc11', A);
  const first = t.recordAndCheck('tc11', B);
  assert.equal(first, '已由sub2api / t-glm-5.3-flash 改变为 sub2api / t-deepseek-flash', 'A→B 首次必须产出');
  const retry = t.recordAndCheck('tc11', B);
  assert.equal(retry, null, `重试（仍 B）必须返回 null 不双发，实际 ${JSON.stringify(retry)}`);
  const retry2 = t.recordAndCheck('tc11', B);
  assert.equal(retry2, null, '再次重试仍不双发');
});

console.log('\n=== U3 格式化函数直测（formatConnectionDriftMessage）===');

check('U3 格式化: 正常切换逐字匹配精简模板', () => {
  const m = formatConnectionDriftMessage({ providerName: 'sub2api', modelId: 't-glm-5.3-flash' }, { providerName: 'sub2api', modelId: 't-deepseek-flash' });
  assert.equal(m, '已由sub2api / t-glm-5.3-flash 改变为 sub2api / t-deepseek-flash');
});
check('U3 格式化: 空值/undefined 入参占位且无 null/undefined 字面量', () => {
  // W6 收口登记修正（tsconfig.tdd.json 编译面）：签名形参为 Pick<ConnectionEndpointSnapshot>
  // = string | null，不含 undefined；防御性 undefined 变体以显式断言类型注入（运行时
  // fmt 的 ?? '' 链照常兜底为「默认模型」，测试意图不变）。
  const m = formatConnectionDriftMessage(
    { providerName: null, modelId: undefined as unknown as string | null },
    { providerName: 'sub2api', modelId: 'm2' },
  );
  assert.equal(m, '已由默认配置 / 默认模型 改变为 sub2api / m2');
  assert.ok(!m.includes('null') && !m.includes('undefined'), `不得输出 null/undefined 字面量：${m}`);
});

console.log('\n=== U3 接线结构契约（sdk-backend.ts / session-model.ts）===');

check('结构: backend 持有模块级 connectionDriftTracker 实例（替换 sessionLastEffective）', () => {
  const backend = read('src/main/modules/sdk-backend.ts');
  assert.match(backend, /const connectionDriftTracker = createConnectionDriftTracker\(\);/, '缺模块级 tracker 实例');
  assert.ok(!backend.includes('sessionLastEffective'), 'sessionLastEffective Map 残留（应被 tracker 替换）');
  assert.match(backend, /createConnectionDriftTracker/, 'backend 缺 createConnectionDriftTracker 导入');
});
check('结构: notifyEffectiveConnectionDrift 经 recordAndCheck 消费，null 直接 return', () => {
  const backend = read('src/main/modules/sdk-backend.ts');
  const fnIdx = backend.indexOf('function notifyEffectiveConnectionDrift(');
  assert.ok(fnIdx > -1, '未找到 notifyEffectiveConnectionDrift');
  const body = backend.slice(fnIdx, backend.indexOf('\n}', fnIdx));
  const consumeIdx = body.indexOf('connectionDriftTracker.recordAndCheck(sessionId, current)');
  assert.ok(consumeIdx > -1, '漂移未经 connectionDriftTracker.recordAndCheck 消费');
  const earlyReturnIdx = body.indexOf('if (!content) return;');
  assert.ok(earlyReturnIdx > consumeIdx, 'recordAndCheck 返回 null 未直接 return（首回合会误发消息）');
});
check('结构: 旧文案与「初始化」首回合发送已移除', () => {
  const backend = read('src/main/modules/sdk-backend.ts');
  assert.ok(!backend.includes('本回合起连接已切换'), '旧前缀文案残留');
  assert.ok(!backend.includes('若非你主动切换'), '旧冗余后缀残留');
  assert.ok(!backend.includes("modelId: '初始化'"), '首回合「初始化」发送残留');
  assert.ok(!backend.includes('function notifyDriftMessage('), '旧 notifyDriftMessage 共享函数残留');
});
check('结构: session-model.ts 导出 ConnectionEndpointSnapshot 三元组（含 providerId）', () => {
  const sm = read('src/shared/session-model.ts');
  assert.match(sm, /export interface ConnectionEndpointSnapshot \{[\s\S]*?providerId: string \| null;[\s\S]*?providerName: string \| null;[\s\S]*?modelId: string \| null;[\s\S]*?\}/, 'ConnectionEndpointSnapshot 缺三元组');
  assert.match(sm, /export function createConnectionDriftTracker\(\)/, '缺 createConnectionDriftTracker 工厂');
  assert.match(sm, /export function formatConnectionDriftMessage\(/, '缺 formatConnectionDriftMessage');
  assert.match(sm, /recordAndCheck\(sessionId: string, current: ConnectionEndpointSnapshot\): string \| null/, 'tracker 缺 recordAndCheck 签名');
  assert.match(sm, /clearSession\(sessionId: string\): void/, 'tracker 缺 clearSession');
  assert.match(sm, /clearAll\(\): void/, 'tracker 缺 clearAll');
});

console.log(`\nverify 结果：${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
