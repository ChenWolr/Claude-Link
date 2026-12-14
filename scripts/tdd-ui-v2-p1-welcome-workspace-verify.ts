// tdd-ui-v2-p1-welcome-workspace-verify.ts
// UI-v2 五点改版 round-001 点 P1「新会话居中态瘦身 & 发送落底移除目录栏」契约卷
// （用例正本 = docs/plans/2026-11-29-ui-redesign-option-a-v2/implementation-plan.md 点 P1 用例清单 P1-T1～T8；
//   视觉 1:1 唯一基准 = docs/prototypes/ui-five-points-2026-11-29/option-a-zcode-native-v2.html
//   ——原型欢迎区仅 <h1 class="chat-welcome__title">有什么我可以帮你的？</h1> 一个子节点
//   （L1065-1067），workspace-bar 在 hasMsgs || STATE.sending 时隐藏、居中空态显现（renderChat
//   L1546-1564）；实现侧升级为 v-if 完全卸载（落底后目录条节点数 0，非仅隐藏））。
// 静态/接线契约卷：能静态验证的逐条落断言；需真窗才能验证的行为项（切换目录回显/发送落底/
// 失败回滚恢复/跨会话切换重算）映射到对应源码接线锚点并在注释标注用例号，真窗行为验证由
// P9 CDP 统一收口（本卷不重复架真窗）。
// 形态对齐 tdd-ui-e-input-area-verify.ts：check/readRel、`结果：N 通过 / M 失败` 末行、
// fail>0 则 process.exit(1)。运行：npx tsx scripts/tdd-ui-v2-p1-welcome-workspace-verify.ts
// （登记 scripts/selftest-static-list.txt 与 tsconfig.tdd.json 由 P9 统一登记，本卷不自钉登记）。

import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';

let pass = 0;
let fail = 0;
function check(name: string, fn: () => void): void {
  try { fn(); pass++; console.log(`  ✅ ${name}`); }
  catch (e) { fail++; console.log(`  ❌ ${name} — ${(e as Error).message}`); }
}
function readRel(p: string): string {
  const abs = path.resolve(__dirname, '..', p);
  if (!fs.existsSync(abs)) return '';
  return fs.readFileSync(abs, 'utf8');
}

const cp = readRel('src/renderer/pages/ChatPage.vue');
const barSrc = readRel('src/renderer/components/chat/ComposerWorkspaceBar.vue');
const composerGate = readRel('scripts/tdd-composer-git-branch-verify.ts');

// 欢迎块切片：`<div v-if="isCenteredEmpty" class="chat-welcome">` 起点至其闭 `</div>`
// （欢迎块内只允许 h1 直接子节点，无嵌套 div，首个 </div> 即块尾）。
function welcomeSlice(): string {
  const at = cp.indexOf('<div v-if="isCenteredEmpty" class="chat-welcome">');
  assert.ok(at > -1, '欢迎块 v-if="isCenteredEmpty" 锚点缺失（居中空态门控被拆）');
  const end = cp.indexOf('</div>', at);
  assert.ok(end > at, '欢迎块闭 </div> 未找到');
  return cp.slice(at, end + '</div>'.length);
}

// 顶栏挂载标签切片：`<ComposerWorkspaceBar` → `/>`。
function wsBarTag(): string {
  const at = cp.indexOf('<ComposerWorkspaceBar');
  assert.ok(at > -1, 'ChatPage 缺 <ComposerWorkspaceBar 挂载');
  const end = cp.indexOf('/>', at);
  assert.ok(end > at, 'ComposerWorkspaceBar 自闭标签未找到');
  return cp.slice(at, end + 2);
}

// isCenteredEmpty computed 切片：`const isCenteredEmpty` → `);`。
function centeredSlice(): string {
  const at = cp.indexOf('const isCenteredEmpty');
  assert.ok(at > -1, '缺 isCenteredEmpty computed');
  const end = cp.indexOf(');', at);
  assert.ok(end > at, 'isCenteredEmpty computed 右界未找到');
  return cp.slice(at, end + 2);
}

console.log('=== UI-v2 P1 契约 · 新会话居中态瘦身 & 发送落底移除目录栏 ===');

// ── P1-T1（正常路径）新空会话居中态仅展示主标题，不含旧副标题与目录文案行 ──
// 断言源码+模板切片双口径：旧副标题/「当前目录：」/computed 残留任一命中即红
// （回归：旧副标题或「当前目录：...」未清理/被误回退）。h1 文案一字不改（合并裁决 D1）。
check('P1-T1 欢迎区仅主标题：h1 一字不改，旧副标题/「当前目录：」/computed 全源零残留', () => {
  const ws = welcomeSlice();
  assert.ok(
    ws.includes('<h1 class="chat-welcome__title">有什么我可以帮你的？</h1>'),
    '欢迎区缺主标题 h1 或文案被改动（合并裁决 D1：一字不改）',
  );
  assert.ok(!/<p[\s>]/.test(ws), '欢迎区残留 <p> 子节点（原型 L1065-1067 仅 h1 一个子节点）');
  for (const dead of ['chat-welcome__sub', 'chat-welcome__dir', 'activeWorkingDirSummary', '当前目录：', '新会话默认居中输入，发送首条消息后平滑落底进入对话流']) {
    const hit = cp.indexOf(dead);
    assert.ok(hit === -1, `ChatPage 源码残留「${dead}」（居中态瘦身未清理/被误回退）`);
  }
});
check('P1-T1 样式瘦身：.chat-welcome(margin 1.5rem 对齐原型 24px)/.chat-welcome__title 保留，死样式删除', () => {
  const at = cp.indexOf('.chat-welcome {');
  assert.ok(at > -1, '.chat-welcome 样式块被误删');
  const block = cp.slice(at, at + 200);
  assert.ok(/\.chat-welcome \{[^}]*margin-bottom:\s*1\.5rem;/s.test(block), '.chat-welcome margin-bottom 未对齐基准 1.5rem（原型 24px）');
  const titleAt = cp.indexOf('.chat-welcome__title {');
  assert.ok(titleAt > -1, '.chat-welcome__title 样式块被误删');
  assert.ok(/font-weight:\s*700/.test(cp.slice(titleAt, titleAt + 160)), '.chat-welcome__title 缺 font-weight: 700');
  assert.ok(!cp.includes('.chat-welcome__sub'), '死样式 .chat-welcome__sub 未删除');
  assert.ok(!cp.includes('.chat-welcome__dir'), '死样式 .chat-welcome__dir 未删除');
});

// ── P1-T2（正常路径）居中态展示工作区目录条并支持切换目录 ──
// 静态锚点：顶栏 v-if 收口表达式（居中空态挂载）；切换链路接线=ComposerWorkspaceBar 内
// chooseRecent/pickDirectory → sessionStore.setActiveSessionWorkingDir（组件零改动，钉链路在）。
// 「切换至目录 B 后绑定更新且界面回显」的真窗行为由 P9 CDP 收口。
check('P1-T2 居中态挂载工作区目录条：v-if="!bridgeLocked && isCenteredEmpty"，切换链路 setActiveSessionWorkingDir 在场', () => {
  const tag = wsBarTag();
  assert.ok(
    tag.includes('v-if="!bridgeLocked && isCenteredEmpty"'),
    '顶栏 v-if 未收口为 "!bridgeLocked && isCenteredEmpty"（居中态目录条缺失或落底仍挂载）',
  );
  assert.ok(barSrc.includes('data-testid="workspace-trigger"'), '目录条缺 workspace-trigger（目录选择入口断链）');
  assert.ok(barSrc.includes('GitBranchSelector'), '目录条缺 GitBranchSelector（分支切换器断链）');
  assert.ok(/function chooseRecent[\s\S]{0,220}setActiveSessionWorkingDir/.test(barSrc), 'chooseRecent 未接 setActiveSessionWorkingDir（切目录断链）');
  assert.ok(/function pickDirectory[\s\S]{0,260}setActiveSessionWorkingDir/.test(barSrc), 'pickDirectory 未接 setActiveSessionWorkingDir（选目录断链）');
});

// ── P1-T3（正常路径）发送首条消息落底后目录条从 DOM 完全卸载（节点数 0，非仅隐藏） ──
// v-if（非 v-show/v-bind hidden）= 卸载语义；落底翻面条件=isCenteredEmpty 在首条提交瞬间翻 false
// （messages 0→1 且/或 sending 翻 true）。
check('P1-T3 目录条 v-if 完全卸载（非 v-show 隐藏）：落底翻面条件 0 消息且非发送中在场', () => {
  const tag = wsBarTag();
  assert.ok(tag.includes('v-if='), '顶栏未用 v-if（卸载语义不成立，落底后残留可聚焦）');
  assert.ok(!tag.includes('v-show'), '顶栏不得用 v-show（仅隐藏≠DOM 卸载，残留节点可聚焦）');
  const cs = centeredSlice();
  assert.ok(cs.includes('store.messages.length === 0'), 'isCenteredEmpty 缺 0 消息判定（首条落库后不翻面）');
  assert.ok(cs.includes('!sending.value'), 'isCenteredEmpty 缺 !sending 判定（飞行窗口不翻面）');
  const ml = cp.indexOf('<MessageList');
  assert.ok(cp.slice(ml, ml + 200).includes('v-show="!isCenteredEmpty"'), 'MessageList 未用 v-show="!isCenteredEmpty"（落底单实例不变量被拆）');
});

// ── P1-T4（边界值）切换到已有历史消息会话时不渲染目录条与欢迎主标题 ──
// 回归：仅发送回调隐藏、未按消息数判定。严格 === 0 等值钉死（突变自检①：改 <= 1 即红）。
check('P1-T4 严格 0 消息判定：messages.length === 0 等值（<= 1 放宽即红），欢迎块同门控', () => {
  const cs = centeredSlice();
  assert.ok(/store\.messages\.length === 0/.test(cs), 'isCenteredEmpty 非 === 0 严格等值（历史会话窗口误判居中）');
  assert.ok(!cs.includes('messages.length <= 1'), 'isCenteredEmpty 出现 <= 1 放宽（1 条消息会话误显欢迎态）');
  const at = cp.indexOf('<div v-if="isCenteredEmpty" class="chat-welcome">');
  assert.ok(at > -1, '欢迎块未挂 isCenteredEmpty 同一门控（切历史会话主标题残留）');
});

// ── P1-T5（边界值）IM 桥接只读空会话不渲染目录条（漏「非桥接」守卫即红） ──
// 双保险口径：v-if 独立 !bridgeLocked 前置（即使 isCenteredEmpty 口径未来改动，桥接守卫仍在）；
// bridgeLocked 派生自 activeSession.bridgePlatform（tdd-composer-git-branch-verify P1-3 同源）。
check('P1-T5 桥接只读双保险：v-if 前置 !bridgeLocked 独立守卫 + bridgeLocked 派生自 bridgePlatform', () => {
  const tag = wsBarTag();
  assert.ok(tag.includes('!bridgeLocked'), '顶栏 v-if 缺独立 !bridgeLocked 守卫（桥接空会话可篡改目录）');
  const lockAt = cp.indexOf('const bridgeLocked');
  assert.ok(
    /const bridgeLocked = computed\(\(\) => store\.activeSession\?\.bridgePlatform != null\);/.test(cp.slice(lockAt, lockAt + 160)),
    'bridgeLocked 非派生自 activeSession.bridgePlatform',
  );
});

// ── P1-T6（异常路径）首条发送失败回滚至 0 消息时自动恢复居中态与目录条 ──
// 回归：一次性「已发送」标志致目录栏永久消失。门控必须是无状态纯派生 computed（无本地
// flag 写入、无一次性哨兵 ref）；重试链路接线（lastFailedCurrent/retryLastFailed）在场。
// 真窗回滚路径由 P9 CDP 收口。
check('P1-T6 门控为纯派生（无一次性已发送标志）+ 失败重试链路在场：状态回落 0 消息即自动恢复', () => {
  const cs = centeredSlice();
  assert.ok(!/\bref\(/.test(cs), 'isCenteredEmpty 内引入本地 ref（状态残留风险）');
  assert.ok(!/=\s*(true|false)\b/.test(cs), 'isCenteredEmpty 内出现标志写入（非纯派生）');
  assert.ok(!cp.includes('welcomeDismissed') && !cp.includes('hasSentOnce') && !cp.includes('centeredConsumed'),
    'ChatPage 出现一次性哨兵标志（回滚后目录栏永久消失回归形态）');
  const lf = cp.indexOf('const lastFailedCurrent');
  assert.ok(lf > -1, '失败重试链路 lastFailedCurrent 缺失');
  assert.ok(cp.includes('function retryLastFailed'), '失败重试链路 retryLastFailed 缺失');
});

// ── P1-T7（并发与状态）发送中尚未落库回复前即退出居中态并卸载目录条 ──
// 飞行窗口：首条提交瞬间 sending 翻 true（先于 messages 落库），流式三路（content/thinking/
// tool）任一活跃也不得回居中态。突变自检②：删 sending 守卫 → 本查红。
check('P1-T7 飞行窗口守卫：!sending + 流式三路（content/thinking/tool）+ 加载态全在门控链', () => {
  const cs = centeredSlice();
  assert.ok(cs.includes('!sending.value'), '缺 !sending（飞行窗口回居中态、目录条复活可篡改）');
  assert.ok(cs.includes('!displayContent.value'), '缺 !displayContent（流式回显中误回居中态）');
  assert.ok(cs.includes('!displayThinking.value'), '缺 !displayThinking（思考流中误回居中态）');
  assert.ok(cs.includes('!displayTool.value'), '缺 !displayTool（工具流中误回居中态）');
  assert.ok(cs.includes('!store.messagesLoading'), '缺 !store.messagesLoading（切入历史会话 IPC 窗口闪欢迎页，P2-13 回归）');
});

// ── P1-T8（并发与状态）从落底会话切回新建空会话恢复居中态与目录条 ──
// 回归：显隐状态残留上一会话未随激活会话重算。门控全部读当前激活会话派生量（无会话级缓存）；
// 暂态兜底 ensureTransientSession 在场（切回新空会话直接可输入）。真窗切换行为 P9 收口。
check('P1-T8 门控随激活会话实时重算（无会话级缓存）+ 居中布局类 + 暂态兜底在场', () => {
  const cs = centeredSlice();
  for (const banned of ['welcomeHiddenBySession', 'centeredCache', 'lastSessionWelcome']) {
    assert.ok(!cs.includes(banned), `门控链出现会话级缓存 ${banned}（切回新空会话不重算）`);
  }
  const clsAt = cp.indexOf(`'chat-page--centered': isCenteredEmpty`);
  assert.ok(clsAt > -1, '缺 chat-page--centered 条件类绑定（恢复居中布局断链）');
  const et = cp.indexOf('function ensureTransientSession');
  assert.ok(et > -1, '缺 ensureTransientSession 暂态兜底（切回新空会话不可输入回归）');
});

// ── 闸门锚同步（P1 精确修改方案 #2）：tdd-composer-git-branch-verify.ts 随收口同步锚定 ──
// 防两卷漂移：旧字面 v-if="!bridgeLocked" 若被单侧回退，任一脚本红即暴露。
check('P1 闸门锚同步：tdd-composer-git-branch-verify.ts 已锚定 v-if="!bridgeLocked && isCenteredEmpty"', () => {
  assert.ok(
    composerGate.includes(`tag.includes('v-if="!bridgeLocked && isCenteredEmpty"')`),
    'tdd-composer-git-branch-verify.ts 未同步锚定 P1 收口字面（两卷漂移）',
  );
});

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
