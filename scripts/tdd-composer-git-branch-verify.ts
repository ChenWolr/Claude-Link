// tdd-composer-git-branch-verify.ts
// P4b（Wave 2）契约钉：Git 3 通道 IPC/web-bridge 接线 + ZCode 方案 C 双层会话框（无 worktree）
// + 新会话居中落底（01-实现细节.md §4.1(4) / §4.2 / §4.3、§7.1.4）。
//
// 覆盖 02-测试用例清单.md §4/§5 指定用例：
//   P4-N1（顶栏三元素 + 零 worktree）       P4-N2（内卡底栏 + 无死麦克风 + 无虚标 @）
//   P4-N4（单容器 v-show 无双份 ChatInput） P4-N5（居中条件含 messages===0 && !sending）
//   P4-N8（bypassPermissions 琥珀警示）     P4-B3（IME/Shift+Enter/空白守卫保活）
//   P4-C1（reqSeq 请求代际丢弃过期响应）     X-N1（GIT_BRANCH_* 三处同步 + web-bridge 对齐）
// 纯函数用例沿用 src/shared/git-branch.ts 既有断言（P4a tdd-git-branch-core-verify 承接，此处
// 仅钉渲染层消费形态 + 抽验执行）；真实临时 Git 仓行为已由 P4a tdd-git-branch-core-verify.ts
// 承接，本脚本不重复建仓（附录 §9「沿用」授权）。
//
// 运行：node node_modules/tsx/dist/cli.mjs scripts/tdd-composer-git-branch-verify.ts

import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { validateGitBranchName } from '../src/shared/git-branch';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { listGitBranches, switchGitBranch, createGitBranch } = require('../src/main/modules/git-branch');

// ── R2-P2-7/R2-P3-3 真实行为测试基建（形态沿用 tdd-bugfix-p2-17-switchsession-race-verify
// 先例：可控 deferred IPC stub + pinia；stub 先于 session-store 挂载）──
const pendingMsgs = new Map<string, Array<(v: unknown[]) => void>>();
const ipcCallLog: string[] = [];
let deleteSessionImpl: (id: string) => Promise<void> = async () => {};
// R3-F4/F-C-1 交错卷用：物化通道 stub（默认同 id 建「DB 行」形态，spec 驱动 workingDir 透传）。
let createSessionImpl: (name: string, spec: Record<string, unknown>) => Promise<unknown> = async (name, spec) =>
  ({ id: spec.id, name, transient: false, workingDir: spec.workingDir ?? null });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
(globalThis as any).window = {
  claudeLink: {
    getSessionMessages: (sid: string) =>
      new Promise<unknown[]>((resolve) => {
        const q = pendingMsgs.get(sid) ?? [];
        q.push(resolve);
        pendingMsgs.set(sid, q);
      }),
    deleteSession: (id: string) => deleteSessionImpl(id),
    createSession: (name: string, spec: Record<string, unknown>) => createSessionImpl(name, spec),
    addRecentWorkspace: (dir: string) => {
      ipcCallLog.push(`addRecentWorkspace:${dir}`);
      return Promise.resolve([dir]);
    },
    updateSession: (id: string, patch: Record<string, unknown>) => {
      ipcCallLog.push(`updateSession:${id}`);
      return Promise.resolve({ id, name: 'stub', transient: false, ...patch });
    },
    onContextUpdate: () => () => { /* no-op */ },
  },
};
/** 放行下一发挂起的 getSessionMessages（先进先出，双击同会话多请求按序回包）。 */
const resolveNextMessages = (sid: string, msgs: unknown[]): void => {
  const r = pendingMsgs.get(sid)?.shift();
  if (r) r(msgs);
};
const { createPinia, setActivePinia } = require('pinia');
setActivePinia(createPinia());
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { useSessionStore } = require('../src/renderer/stores/session-store');

const repo = (p: string): string => readFileSync(join(__dirname, '..', p), 'utf8');

let pass = 0;
let fail = 0;
function check(name: string, fn: () => void): void {
  try { fn(); pass++; console.log('  OK ' + name); }
  catch (e) { fail++; console.log('  FAIL ' + name + ' - ' + (e as Error).message.split('\n')[0]); }
}

const ipcTypes = repo('src/shared/types/ipc.ts');
const preloadApi = repo('src/preload/api.ts');
const handlers = repo('src/main/ipc-handlers.ts');
const webBridge = repo('src/renderer/web/web-bridge.ts');
const chatPage = repo('src/renderer/pages/ChatPage.vue');
const chatInput = repo('src/renderer/components/chat/ChatInput.vue');
const toolbar = repo('src/renderer/components/chat/SessionToolbar.vue');
// U2（2026-11-30）：中断钮迁至独立组件，底栏右端 34×34 单槽位由其与发送钮原地互斥接管。
const abortHoldBtn = repo('src/renderer/components/chat/AbortHoldButton.vue');
const selector = repo('src/renderer/components/chat/GitBranchSelector.vue');
const workspaceBar = repo('src/renderer/components/chat/ComposerWorkspaceBar.vue');
const sharedGit = repo('src/shared/git-branch.ts');

console.log('\n=== X-N1 - GIT_BRANCH_* 三处同步 + web-bridge 对齐 ===');

check("IPC_CHANNELS 含 GIT_BRANCH_LIST: 'git:listBranches'", () => {
  assert.ok(ipcTypes.includes("GIT_BRANCH_LIST: 'git:listBranches'"));
});

check("IPC_CHANNELS 含 GIT_BRANCH_SWITCH: 'git:switchBranch'", () => {
  assert.ok(ipcTypes.includes("GIT_BRANCH_SWITCH: 'git:switchBranch'"));
});

check("IPC_CHANNELS 含 GIT_BRANCH_CREATE: 'git:createBranch'", () => {
  assert.ok(ipcTypes.includes("GIT_BRANCH_CREATE: 'git:createBranch'"));
});

check('ClaudeLinkAPI 声明三成员（listGitBranches/switchGitBranch/createGitBranch 签名）', () => {
  assert.ok(/listGitBranches:\s*\(workingDir:\s*string\s*\|\s*null\)\s*=>\s*Promise<GitBranchListResult>;/.test(preloadApi),
    'ClaudeLinkAPI 缺 listGitBranches 成员');
  assert.ok(/switchGitBranch:\s*\(workingDir:\s*string,\s*branchName:\s*string\)\s*=>\s*Promise<GitBranchMutateResult>;/.test(preloadApi),
    'ClaudeLinkAPI 缺 switchGitBranch 成员');
  assert.ok(/createGitBranch:\s*\(workingDir:\s*string,\s*branchName:\s*string\)\s*=>\s*Promise<GitBranchMutateResult>;/.test(preloadApi),
    'ClaudeLinkAPI 缺 createGitBranch 成员');
});

check('preload createApi() 实现三方法（invoke 对应通道）', () => {
  assert.ok(preloadApi.includes('ipcRenderer.invoke(IPC_CHANNELS.GIT_BRANCH_LIST, workingDir)'));
  assert.ok(preloadApi.includes('ipcRenderer.invoke(IPC_CHANNELS.GIT_BRANCH_SWITCH, workingDir, branchName)'));
  assert.ok(preloadApi.includes('ipcRenderer.invoke(IPC_CHANNELS.GIT_BRANCH_CREATE, workingDir, branchName)'));
});

check('api.ts 头注方法总数 129 -> 134（P5–P8 五通道同步；P4b 先例 126→129）', () => {
  const header = /(\d+)\s*个方法/.exec(preloadApi);
  assert.ok(header, '头注缺「N 个方法」');
  assert.equal(header![1], '134', '头注方法数=' + header![1] + '（应为 134，P5–P8 后）');
});

check('ipc-handlers 注册 3 处 regInvokeHandler(IPC_CHANNELS.GIT_BRANCH_*（总数 96 -> 99）', () => {
  assert.ok(handlers.includes('regInvokeHandler(IPC_CHANNELS.GIT_BRANCH_LIST'));
  assert.ok(handlers.includes('regInvokeHandler(IPC_CHANNELS.GIT_BRANCH_SWITCH'));
  assert.ok(handlers.includes('regInvokeHandler(IPC_CHANNELS.GIT_BRANCH_CREATE'));
  const n = (handlers.match(/regInvokeHandler\(/g) ?? []).length;
  assert.equal(n, 104, 'regInvokeHandler( 总数=' + n + '（应为 104，P5–P8 后）');
});

check('WEB_CHANNEL_TABLE 三键映射（与 ClaudeLinkAPI 严格一一对应）', () => {
  assert.ok(webBridge.includes('listGitBranches: IPC_CHANNELS.GIT_BRANCH_LIST'));
  assert.ok(webBridge.includes('switchGitBranch: IPC_CHANNELS.GIT_BRANCH_SWITCH'));
  assert.ok(webBridge.includes('createGitBranch: IPC_CHANNELS.GIT_BRANCH_CREATE'));
});

check('Git 通道 handler workingDir 白名单校验（listRecentAndSessionProjectDirs ∪ 默认目录 ∪ 会话库，非法路径直接拒绝）', () => {
  assert.ok(handlers.includes('isGitBranchAllowedDir'), '缺 isGitBranchAllowedDir 白名单判定');
  assert.ok(handlers.includes('listRecentAndSessionProjectDirs'), '白名单未用 E4 统一目录源');
  const listAt = handlers.indexOf('regInvokeHandler(IPC_CHANNELS.GIT_BRANCH_LIST');
  const switchAt = handlers.indexOf('regInvokeHandler(IPC_CHANNELS.GIT_BRANCH_SWITCH');
  const createAt = handlers.indexOf('regInvokeHandler(IPC_CHANNELS.GIT_BRANCH_CREATE');
  assert.ok(handlers.slice(listAt, switchAt).includes('isGitBranchAllowedDir'), 'list handler 未过白名单');
  assert.ok(handlers.slice(switchAt, createAt).includes('isGitBranchAllowedDir'), 'switch handler 未过白名单');
  assert.ok(handlers.slice(createAt, createAt + 600).includes('isGitBranchAllowedDir'), 'create handler 未过白名单');
});

check('白名单归一比较用 normalizeDirKey + 会话库 workingDir 并入（同 MCP_PROBE project 分支先例）', () => {
  const at = handlers.indexOf('const isGitBranchAllowedDir');
  const seg = handlers.slice(at, at + 1400);
  assert.ok(seg.includes('normalizeDirKey'), '白名单未用 normalizeDirKey 归一');
  assert.ok(seg.includes('sessionRepo.listSessions()'), '白名单未并入会话库 workingDir');
});

console.log('\n=== P4-N1 - 外托盘顶栏三元素 + 全局零 worktree ===');

check('ComposerWorkspaceBar 存在工作目录切换器 workspace-trigger', () => {
  assert.ok(workspaceBar.includes('data-testid="workspace-trigger"'), '顶栏缺工作目录切换器');
});

check('ComposerWorkspaceBar 挂 GitBranchSelector（workspace-trigger 之后左对齐紧密编排）', () => {
  const wsAt = workspaceBar.indexOf('data-testid="workspace-trigger"');
  const gbAt = workspaceBar.indexOf('<GitBranchSelector');
  assert.ok(gbAt > -1, '顶栏缺 GitBranchSelector');
  assert.ok(wsAt > -1 && gbAt > wsAt, '分支切换器须在工作目录切换器之后');
});

console.log('\n=== P4b 迁移收口 - workspace-trigger 唯一挂载（顶栏为唯一工作目录 pill） ===');

check('workspace-trigger 唯一挂载：SessionToolbar 零残留 + ComposerWorkspaceBar 恰 1 处（迁移裁决收口钉）', () => {
  assert.ok(!toolbar.includes('workspace-trigger'), 'SessionToolbar 残留 workspace-trigger（复制而非上移，双挂载未收口）');
  assert.equal((workspaceBar.match(/data-testid="workspace-trigger"/g) ?? []).length, 1,
    'ComposerWorkspaceBar workspace-trigger 恰 1 处（顶栏唯一工作目录 pill）');
});

check('SessionToolbar 零工作目录下拉死代码（toggleWorkspaceMenu/loadRecentWorkspaces/pickDirectory/chooseRecent/removeRecent/clearWorkspace）', () => {
  for (const dead of ['toggleWorkspaceMenu', 'loadRecentWorkspaces', 'pickDirectory', 'chooseRecent', 'removeRecent', 'clearWorkspace'] as const) {
    assert.ok(!toolbar.includes(dead), 'SessionToolbar 残留工作目录死代码 ' + dead);
  }
});

check('ComposerWorkspaceBar 工作目录能力零丢失（trigger/menu/最近列表/逐条删除/浏览选择/清除；U1 起 + 按钮移除）', () => {
  // R2-P3-3：'addRecentWorkspace' 已从顶栏直调收口进 store（setActiveSessionWorkingDir 前置单点），
  // 顶栏源码不再直调——能力零丢失断言随收口同步移出该项。
  // U1（2026-11-30）：workspace-add-quick 快捷添加按钮与 quickAddWorkspace 移出 keep（已删实体，
  // 归入下方负断言），目录选择统一收口下拉菜单。
  for (const keep of ['data-testid="workspace-trigger"', 'menu__item--accent', 'menu__recent-list', 'menu__row-delete', '清除工作空间', 'setActiveSessionWorkingDir'] as const) {
    assert.ok(workspaceBar.includes(keep), 'ComposerWorkspaceBar 缺 ' + keep);
  }
});

check('ComposerWorkspaceBar 快捷添加目录 + 按钮已移除（U1），菜单目录选择仍走自绘 FilePickerDialog', () => {
  assert.ok(!workspaceBar.includes('workspace-add-quick'), '顶栏残留 + 快捷添加按钮（U1 未删净）');
  assert.ok(!workspaceBar.includes('quickAddWorkspace'), '顶栏残留快捷添加死代码（U1 未删净）');
  assert.ok(workspaceBar.includes("openFilePicker({ mode: 'directory'"), '菜单目录选择未走自绘 FilePickerDialog');
  assert.ok(!workspaceBar.includes('showOpenDialog'), '出现原生 dialog.showOpenDialog（网页版必挂死）');
});

check('Composer 相关源码零 worktree 字样（GitBranchSelector/ComposerWorkspaceBar/ChatInput/SessionToolbar）', () => {
  for (const [label, src] of [
    ['GitBranchSelector', selector],
    ['ComposerWorkspaceBar', workspaceBar],
    ['ChatInput', chatInput],
    ['SessionToolbar', toolbar],
  ] as const) {
    assert.ok(!src.toLowerCase().includes('worktree'), label + ' 含 worktree 字样（严令禁止）');
  }
});

console.log('\n=== P4-N2 - 内卡底栏 + 无死麦克风 + 无虚标 @ ===');

check('ChatPage 内卡顺序契约：TurnTimer -> AttachmentDraftList -> ChatInput（regression-tests 四索引链零改动）', () => {
  const idxComposer = chatPage.indexOf('class="chat-composer"');
  const idxList = chatPage.indexOf('<AttachmentDraftList');
  const idxTimer = chatPage.indexOf('<TurnTimer');
  const idxInput = chatPage.indexOf('<ChatInput');
  assert.ok(idxComposer > -1 && idxList > -1 && idxTimer > -1 && idxInput > -1, '四元素缺失');
  assert.ok(idxComposer < idxTimer && idxTimer < idxList && idxList < idxInput, '顺序破');
});

check('SessionToolbar 保留添加附件钮 + 权限盾牌 + 模型/思考触发器（5 种权限模式与 perm-foot 不动）', () => {
  assert.ok(toolbar.includes('attachment-add-btn'), '缺添加附件钮');
  assert.ok(toolbar.includes('data-testid="permission-trigger"'), '缺权限盾牌');
  assert.ok(toolbar.includes('<ProviderModelSelector'), '缺模型触发器');
  assert.ok(toolbar.includes('<ThinkingLevelSelector'), '缺思考触发器');
  assert.ok(toolbar.includes('perm-foot'), '缺 perm-foot');
  assert.ok(toolbar.includes('value: null'), 'null（跟随全局默认）档缺失');
  assert.ok((toolbar.match(new RegExp("value:" + String.fromCharCode(92) + "s*" + String.fromCharCode(39), "g")) ?? []).length >= 4, "5 种权限模式不全");
});

check('bypassPermissions「自动模式」琥珀警示（--color-warn / --color-warn-strong 软底 + 文字警示）', () => {
  // 切片锚取最后一个 bypassPermissions（PERMISSIONS 表与触发器绑定在前部，琥珀 CSS 规则
  // 位于其后方——从最后一个字面起后方 2600 字符覆盖 .ctl__btn--warn-bypass 规则块）。
  const tplAt = toolbar.lastIndexOf('bypassPermissions');
  const seg = toolbar.slice(Math.max(0, tplAt - 800), tplAt + 2600);
  assert.ok(seg.includes('--color-warn-strong'), 'warn-strong 文字警示缺失');
  assert.ok(seg.includes('--color-warn'), 'warn 琥珀软底缺失');
});

check('SessionToolbar/ChatInput 零死麦克风、零语音入口、零虚标 @', () => {
  for (const [label, src] of [['SessionToolbar', toolbar], ['ChatInput', chatInput]] as const) {
    assert.ok(!/麦克风|microphone|语音输入|voice-input/i.test(src), label + ' 出现麦克风/语音痕迹');
    assert.ok(!/placeholder="[^"]*@/.test(src), label + ' placeholder 虚标 @');
  }
});

check('ChatInput placeholder 诚实文案（/ 命令或技能 + Shift+Enter 换行，无 @ 无语音）', () => {
  const m = /placeholder="([^"]*)"/.exec(chatInput);
  assert.ok(m, '缺 placeholder');
  assert.ok(m![1].includes('输入消息'), 'placeholder 未以「输入消息」开头');
  assert.ok(m![1].includes('/'), 'placeholder 未提及 / 命令');
  assert.ok(m![1].includes('技能'), 'placeholder 未提及技能');
  assert.ok(m![1].includes('Shift+Enter'), 'placeholder 未提示 Shift+Enter 换行');
  assert.ok(!m![1].includes('@'), 'placeholder 虚标 @');
});

check('ChatInput 保留圆形向上发送钮 chat-send-button 与禁用判定字面（regression-tests:771 零改动）', () => {
  assert.ok(chatInput.includes('data-testid="chat-send-button"'), '缺发送钮');
  assert.ok(chatInput.includes('disabled || (!modelValue.trim() && !hasAttachments)'), '禁用判定字面被动');
});

console.log('\n=== P4-N2/D4 - 内卡底栏左右分组 + 34px 圆形发送钮同位接管 ===');

check('ChatInput 底栏 footer 双插槽（footer-left 注入 SessionToolbar；发送钮居 footer-right 最右）', () => {
  assert.ok(chatInput.includes('<div class="chat-input__footer">'), '缺 .chat-input__footer 底栏容器');
  assert.ok(/<slot name="footer-left" \/>/.test(chatInput), '缺 footer-left 插槽');
  assert.ok(/<slot name="footer-right" \/>/.test(chatInput), '缺 footer-right 插槽');
  const footerAt = chatInput.indexOf('<div class="chat-input__footer">');
  const sendAt = chatInput.indexOf('data-testid="chat-send-button"');
  assert.ok(sendAt > footerAt, '发送钮不在底栏容器之后（须居底栏右端）');
});

check('发送钮 34×34px 方角方块（border-radius: 9px，UI-v2 P3 对齐原型 .send-btn）+ 向上箭头；ink 对语义色保持', () => {
  const rule = /button\s*\{[^}]*\}/.exec(chatInput)?.[0] ?? '';
  assert.ok(rule.includes('width: 34px') && rule.includes('height: 34px'), '发送钮非 34×34px（方案 C c-send）');
  assert.ok(rule.includes('border-radius: 9px'), '发送钮非 9px 方角（UI-v2 P3 对齐原型 .send-btn）');
  assert.ok(!rule.includes('border-radius: 50%'), '发送钮残留圆形 border-radius: 50%（P3 方角化未收口）');
  assert.ok(rule.includes('background: var(--color-btn-ink)'), '发送钮底色未走 ink 语义对');
  const tplAt = chatInput.indexOf('data-testid="chat-send-button"');
  const tpl = chatInput.slice(chatInput.lastIndexOf('<button', tplAt), chatInput.indexOf('</button>', tplAt));
  assert.ok(tpl.includes('M12 19V5'), '发送钮非向上箭头图标');
  assert.ok(tpl.includes('aria-label="发送"'), '发送钮缺 aria-label「发送」（可达性名随圆形化由文本节点转属性承载）');
  assert.ok(/v-show="!hideSend"/.test(chatInput), '发送钮缺 hideSend 隐藏门（中断钮同位接管依赖）');
});

check('ChatPage SessionToolbar 注入 footer-left 插槽（紧邻发送槽左侧）+ hide-send 信号（showAbortControl，U2）+ footer-right 挂 AbortHoldButton', () => {
  const inputAt = chatPage.indexOf('<ChatInput');
  const footerSlotAt = chatPage.indexOf('<template #footer-left>');
  assert.ok(inputAt > -1 && footerSlotAt > inputAt, 'footer-left 插槽不在 ChatInput 开标签之后');
  const slotSeg = chatPage.slice(footerSlotAt, chatPage.indexOf('</template>', footerSlotAt));
  assert.ok(slotSeg.includes('<SessionToolbar'), 'SessionToolbar 未注入 footer-left 插槽（仍在 ChatInput 之外整行铺排）');
  // U2（2026-11-30）：hide-send 改由 showAbortControl（primaryAction === 'abort'，shared 4 态
  // 单源派生）驱动——发送清空草稿后无论队列开关一律原地变中断钮，不再只看 !queueEnabled。
  assert.ok(/:hide-send="showAbortControl"/.test(chatPage), 'ChatPage 未传 hide-send=showAbortControl（U2 单槽位互斥信号断链）');
  assert.ok(/<template #footer-right>/.test(chatPage), 'ChatPage 缺 #footer-right 插槽（中断钮无处挂载）');
  const frAt = chatPage.indexOf('<template #footer-right>');
  const frSeg = chatPage.slice(frAt, chatPage.indexOf('</template>', frAt));
  assert.ok(frSeg.includes('<AbortHoldButton'), '#footer-right 未挂载 AbortHoldButton（U2 中断钮迁移断链）');
  // R3-H1（2026-12-01，round-002 R2-P1a）：M4 后挂载增 :session-key="activeSessionId"（ChatPage.vue:733），
  //   契约锚同步至现形态（照 tdd-u2 同款），保留 :sending/@abort 绑定断言。
  // A4（2026-12-05）裁决 R1：挂载再增 :background-task-count="store.activeBackgroundTaskCount"
  //   （主钮 hover/充能提示诚实告知连带中止的后台子任务数）——契约锚随之同步，其余绑定零变化。
  assert.ok(/<AbortHoldButton :sending="showAbortControl" :session-key="activeSessionId" :background-task-count="store\.activeBackgroundTaskCount" @abort="abort" \/>/.test(frSeg), 'AbortHoldButton 绑定形态漂移（须 :sending="showAbortControl" :session-key="activeSessionId" :background-task-count="store.activeBackgroundTaskCount" @abort="abort"）');
});

check('SessionToolbar 底栏左右分组：附件 → 权限 → 上下文（左组）；模型+思考联合胶囊（右组，margin-left:auto）', () => {
  const iAttach = toolbar.indexOf('attachment-add-btn');
  const iPerm = toolbar.indexOf('data-testid="permission-trigger"');
  const iCtx = toolbar.indexOf('<ContextButton');
  const iModel = toolbar.indexOf('<ProviderModelSelector');
  const iTl = toolbar.indexOf('<ThinkingLevelSelector');
  assert.ok(iAttach > -1 && iPerm > -1 && iCtx > -1, '左组元素缺失');
  assert.ok(iAttach < iPerm && iPerm < iCtx, '左组顺序须为 附件 → 权限 → 上下文（方案 C c-bar）');
  assert.ok(iModel > -1 && iTl > -1 && iCtx < iModel && iModel < iTl, '右组联合胶囊须在左组之后且模型在思考之前');
  const capsuleAt = toolbar.indexOf('ctl--capsule');
  assert.ok(capsuleAt > -1 && capsuleAt < iModel, '缺模型+思考联合视觉胶囊容器（ctl--capsule）');
});

check('U2 中断钮迁出 SessionToolbar：工具栏零 ctl__btn--abort 残留，AbortHoldButton.vue 承接全套中断钮', () => {
  assert.equal(toolbar.indexOf('ctl__btn--abort'), -1, 'SessionToolbar 仍残留中断钮（U2 迁出未净）');
  assert.ok(abortHoldBtn.includes('ctl__btn--abort'), 'AbortHoldButton.vue 未承接 .ctl__btn--abort（中断钮丢失）');
  const iTl = toolbar.indexOf('<ThinkingLevelSelector');
  assert.ok(iTl > -1, 'SessionToolbar 缺思考选择器（U2 同步误伤右组胶囊）');
});

check('ChatInput textarea 视觉无外框但保留透明边 + 高度算式（autosize 契约零改动）', () => {
  const rule = /textarea \{[^}]*\}/.exec(chatInput)?.[0] ?? '';
  assert.ok(rule.includes('border: 1px solid transparent'), 'textarea 未改透明边（视觉无外框）');
  assert.ok(rule.includes('min-height: 42px'), 'min-height: 42px 被动');
  assert.ok(rule.includes('max-height: calc(0.875rem * 1.5 * 8 + 22px)'), '8 行封顶算式被动');
  assert.ok(rule.includes('overflow-y: auto'), 'overflow-y 被动');
  const fnBody = /function autoResize\(\): void \{[\s\S]*?\n\}/.exec(chatInput)?.[0] ?? '';
  assert.ok(fnBody.includes('cs.borderTopWidth') && fnBody.includes('cs.borderBottomWidth'), 'autoResize 边框补偿被动');
});

console.log('\n=== P4-N4/N5 - 单容器居中态 ===');

check('ChatPage 单容器条件类 .chat-page--centered（:class 绑定在 .chat-page 上）', () => {
  assert.ok(chatPage.includes("'chat-page--centered'"), '缺居中条件类');
  assert.ok(/'chat-page--centered':\s*isCenteredEmpty/.test(chatPage), '条件类绑定形态被动');
});

check('MessageList 用 v-show="!isCenteredEmpty"（同一实例不卸载重挂——严禁 v-if/v-else 双份 ChatInput）', () => {
  assert.ok(chatPage.includes('<MessageList v-show="!isCenteredEmpty"'), 'MessageList 未用 v-show 居中门控');
  assert.ok(!/v-if[\s\S]{0,80}<ChatInput/.test(chatPage), 'ChatInput 前方出现 v-if 门控（会卸载重挂丢焦点/IME）');
  assert.ok(!/<ChatInput[\s\S]{0,300}v-if=/.test(chatPage), 'ChatInput 标签内出现 v-if');
  assert.equal((chatPage.match(/<ChatInput/g) ?? []).length, 1, 'ChatInput 挂载多份');
});

check('isCenteredEmpty computed 六条件齐全（bridgeLocked/messages/sending/displayContent/displayThinking/displayTool）', () => {
  const at = chatPage.indexOf('const isCenteredEmpty');
  const seg = chatPage.slice(at, at + 500);
  assert.ok(seg.includes('!bridgeLocked.value'), '缺 bridgeLocked 门');
  assert.ok(seg.includes('store.messages.length === 0'), '缺 messages===0');
  assert.ok(seg.includes('!sending.value'), '缺 !sending');
  assert.ok(seg.includes('!displayContent.value'), '缺 !displayContent');
  assert.ok(seg.includes('!displayThinking.value'), '缺 !displayThinking');
  assert.ok(seg.includes('!displayTool.value'), '缺 !displayTool');
});

check('无会话自动 startTransientSession（onMounted 恢复链后 + watch activeSession 空值守卫）', () => {
  assert.ok(/if\s*\(!store\.activeSession\)\s*void store\.startTransientSession\(\);/.test(chatPage),
    'onMounted 恢复链后缺自动暂态');
  assert.ok(/watch\(\s*\(\) => store\.activeSession,\s*\(s\) => \{[\s\S]{0,140}startTransientSession\(\)/.test(chatPage),
    '缺 activeSession 空值 watch 自动暂态');
});

check('escConsumerOpen 追加 .git-branch-menu（原选择器子串保留在前——hold-abort Section D 零冲突）', () => {
  // 追加形态原子串保留在前：'.menu, .perm-menu, .tl-menu, .cascade' 作为前缀（hold-abort
  // Section D 检查的 document.querySelector('.menu, .perm-menu, .tl-menu, .cascade'）前缀
  // 子串仍命中——同源检查不冲突）。
  assert.ok(chatPage.includes("'.menu, .perm-menu, .tl-menu, .cascade'"), '原选择器子串被动');
  assert.ok(chatPage.includes("if (document.querySelector('.git-branch-menu')) return true;"), '未追加 .git-branch-menu 探测');
});
check('分支切换联动 changesStore.refresh（branch-switched 消费）', () => {
  assert.ok(/function refreshChangesOnBranchSwitched[\s\S]{0,400}refresh\(/.test(chatPage) ||
    /@branch-switched[\s\S]{0,120}refresh/.test(chatPage), 'ChatPage 缺 branch-switched -> changesStore.refresh 联动');
});

check('居中态 CSS：--centered 布局算式 + reduced-motion 关闭动画 + 默认 stage 贴底', () => {
  assert.ok(chatPage.includes('.chat-page--centered'), '缺居中态 CSS');
  const centered = chatPage.slice(chatPage.indexOf('.chat-page--centered'));
  assert.ok(/\.chat-page--centered\s*\{[^}]*justify-content:\s*safe\s+center/.test(centered), '居中态缺 justify-content:safe center');
  assert.ok(/\.chat-page--centered\s*\{[^}]*align-items:\s*center/.test(centered), '居中态缺 align-items:center');
  assert.ok(/\.chat-page--centered\s*\{[^}]*padding-bottom:\s*8vh/.test(centered), '居中态缺 padding-bottom:8vh');
  assert.ok(/\.chat-page--centered\s+\.chat-stage\s*\{[^}]*flex:\s*0 0 auto/.test(centered), '居中态 .chat-stage 未 flex:0 0 auto');
  assert.ok(/\.chat-page--centered\s+\.chat-composer\s*\{[^}]*width:\s*min\(760px,\s*calc\(100% - 32px\)\)/.test(centered),
    '居中态 .chat-composer 宽度算式被动');
  assert.ok(/\.chat-stage\s*\{[^}]*flex:\s*1[^}]*min-height:\s*0/.test(chatPage), '默认 .chat-stage 未 flex:1;min-height:0');
  assert.ok(/@media \(prefers-reduced-motion: reduce\)[\s\S]{0,400}transition:\s*none/.test(chatPage),
    'reduced-motion 未关闭过渡动画');
});

check('外托盘 --color-panel-soft 软底 + 22px 圆角 + padding 5px + focus-within 淡蓝柔晕（方案 C 基准）', () => {
  const rule = /\.chat-composer\s*\{[^}]*\}/.exec(chatPage)?.[0] ?? '';
  assert.ok(rule.includes('background: var(--color-panel-soft)'), '外托盘底色未走 --color-panel-soft');
  assert.ok(rule.includes('border-radius: 22px'), '外托盘圆角非 22px');
  assert.ok(rule.includes('padding: 5px'), '外托盘 padding 非 5px');
  const focus = /\.chat-composer:focus-within\s*\{[^}]*\}/.exec(chatPage)?.[0] ?? '';
  assert.ok(focus.includes('color-mix(in srgb, var(--color-accent) 18%, transparent)'), 'focus-within 淡蓝柔晕被动');
});

check('内卡 --color-panel 底 + 18px 圆角 + .chat-composer__card 结构类', () => {
  assert.ok(chatPage.includes('chat-composer__card'), '缺内卡结构类');
  const rule = /\.chat-composer__card\s*\{[^}]*\}/.exec(chatPage)?.[0] ?? '';
  assert.ok(rule.includes('background: var(--color-panel)'), '内卡底色未走 --color-panel');
  assert.ok(rule.includes('border-radius: 18px'), '内卡圆角非 18px');
});

console.log('\n=== P4-C1 - 分支查询竞态 reqSeq ===');

check('GitBranchSelector reqSeq 单调递增丢弃过期响应（watch immediate + 代际自增 + 过期丢弃）', () => {
  assert.ok(/const reqSeq[\s\S]{0,80}= ref\(0\)/.test(selector) || /let reqSeq[\s\S]{0,80}= 0/.test(selector),
    '缺 reqSeq 代际计数');
  assert.ok(/watch\(\s*\(\) => props\.workingDir,\s*\(\) => void refreshBranches\(\),\s*\{\s*immediate:\s*true\s*\}\)/.test(selector),
    'watch workingDir 缺 immediate:true');
  const at = selector.indexOf('async function refreshBranches');
  const seg = selector.slice(at, at + 1400);
  assert.ok(seg.includes('++'), 'refreshBranches 缺代际自增');
  assert.ok(seg.includes('mySeq === reqSeq'), 'refreshBranches 缺过期响应丢弃');
});

console.log('\n=== P4-N8/B3 - GitBranchSelector 行为形态 ===');

check('非 Git 目录静默隐藏（v-if="state && state.ok && state.isRepo"）', () => {
  assert.ok(selector.includes('v-if="state && state.ok && state.isRepo"'), '非 Git 静默隐藏条件被动');
});

check('触发器 data-testid="git-branch-trigger" + detached HEAD 显示 HEAD · shortSha + 下拉箭头', () => {
  assert.ok(selector.includes('data-testid="git-branch-trigger"'), '缺触发器 testid');
  assert.ok(selector.includes('HEAD ·'), 'detached HEAD 文案缺失');
  assert.ok(selector.includes('⌄'), '缺下拉箭头');
});

check('弹出层 class 含 .git-branch-menu + 搜索过滤 + 当前分支勾选高亮 + 失败红色错误条', () => {
  assert.ok(selector.includes('git-branch-menu'), '缺弹出层类');
  assert.ok(/branchFilter/.test(selector), '缺搜索过滤');
  assert.ok(/b\.current/.test(selector), '缺当前分支勾选/高亮');
  assert.ok(/switchError/.test(selector), '缺切换失败错误条状态');
  assert.ok(/--color-fail/.test(selector), '错误条未用 fail 语义色');
});

check('切换/新建走 window.claudeLink.switchGitBranch/createGitBranch + validateGitBranchName 前端实时校验', () => {
  assert.ok(selector.includes('window.claudeLink.switchGitBranch'), '缺切换调用');
  assert.ok(selector.includes('window.claudeLink.createGitBranch'), '缺新建调用');
  assert.ok(selector.includes('validateGitBranchName'), '缺前端实时校验（shared 纯函数消费）');
});

check('成功 emit switched(branch) + 关弹窗刷新', () => {
  assert.ok(/emit<\{\s*switched:\s*\[branch:\s*string\]\s*\}>|'switched'/.test(selector), '缺 switched emit 声明');
  assert.ok(selector.includes("emit('switched'"), '缺 emit 调用');
});

check('R2-P3-4 禁用组合态覆盖切换中/新建中（触发器/分支项/新建输入/创建按钮 ≥4 处 disabled || switching || creating）', () => {
  const hits = (selector.match(/disabled \|\| switching \|\| creating/g) ?? []).length;
  assert.ok(hits >= 4, `禁用组合态命中 ${hits}/4（切换中新建中未全链覆盖）`);
  assert.ok(/:disabled="disabled \|\| switching \|\| creating \|\| !newBranchValidation \|\| !newBranchValidation\.valid"/.test(selector),
    '创建按钮缺实时校验守卫（组合态必须保留 !newBranchValidation 门）');
});

check('R2-P3-4 switched 仅在 refreshBranches 后仍处原目录时 emit（choose/create 两处 workingDir === targetDir 前置校验）', () => {
  const hits = (selector.match(/await refreshBranches\(\);[\s\S]{0,240}if \(props\.workingDir === targetDir\) emit\('switched', res\.branch\);/g) ?? []).length;
  assert.ok(hits >= 2, `switched 前置校验命中 ${hits}/2（慢返回过期目录误报给已切走的工作区）`);
});

check('Esc 关闭 .git-branch-menu（02 §4 P4-B3/边界自查项；document 级监听 + IME 组词让位 + 开态才消费）', () => {
  // ChatPage escConsumerOpen 只负责「识别开态 → 压制会话急停」，弹层自身须监听 Esc 自关；
  // document 级（先于 ChatPage 的 window 级派发）+ isComposing 守卫（组词取消 Esc 不误关）。
  assert.ok(/addEventListener\(\s*'keydown'/.test(selector), '弹层缺 document keydown 监听');
  const at = selector.indexOf("addEventListener('keydown'");
  const seg = selector.slice(Math.max(0, at - 700), at + 500);
  assert.ok(/e\.key === 'Escape'/.test(seg), 'keydown 处理缺 Escape 分支');
  assert.ok(/isComposing/.test(seg), 'Esc 处理缺 IME 组词守卫（组词取消不误关弹层）');
  assert.ok(/showMenu\.value = false/.test(seg), 'Escape 分支未关闭弹层');
  assert.ok(/removeEventListener\(\s*'keydown'/.test(selector), 'keydown 监听缺卸载清理');
});

console.log('\n=== Round-001 Fix-D2 · P1-3/P2-13/P2-15/M1/M2 真实行为断言 ===');

// P1-3：IM 桥接只读会话回归——工作目录/分支顶栏（ComposerWorkspaceBar）必须挂 !bridgeLocked
// 只读门；门信号为真实派生值（activeSession.bridgePlatform != null），联动为真实函数体
// （changesStore.refresh(true) 强制重拉），断言打在真实标记/代码表达式上，不命中注释字面。
// UI-v2 P1 收口规则（2026-11-29）：顶栏改为仅居中空态挂载——v-if 收口为
// "!bridgeLocked && isCenteredEmpty"，落底/有消息会话从 DOM 完全卸载（节点数 0，非仅隐藏），
// 回滚 0 消息/切回新空会话自动恢复；桥接守卫仍独立前置（双保险，isCenteredEmpty 口径即使
// 未来变动也不破只读门）。契约细则另见 tdd-ui-v2-p1-welcome-workspace-verify.ts P1-T2~T8。
check('P1-3 ComposerWorkspaceBar 挂 v-if="!bridgeLocked && isCenteredEmpty" 只读门 + 居中态收口 + sending 透传 + branch-switched 联动', () => {
  const at = chatPage.indexOf('<ComposerWorkspaceBar');
  assert.ok(at > -1, 'ChatPage 缺 <ComposerWorkspaceBar 挂载');
  const tagEnd = chatPage.indexOf('/>', at);
  const tag = chatPage.slice(at, tagEnd + 2);
  assert.ok(tag.includes('v-if="!bridgeLocked && isCenteredEmpty"'), '顶栏缺只读门+居中态收口 v-if="!bridgeLocked && isCenteredEmpty"（桥接会话可篡改目录/切分支，或落底残留目录栏）');
  assert.ok(tag.includes(':sending="sending"'), '顶栏缺 :sending 透传');
  assert.ok(tag.includes('@branch-switched="refreshChangesOnBranchSwitched"'), '顶栏缺 branch-switched 联动事件');
  const lockAt = chatPage.indexOf('const bridgeLocked');
  assert.ok(/const bridgeLocked = computed\(\(\) => store\.activeSession\?\.bridgePlatform != null\);/
    .test(chatPage.slice(lockAt, lockAt + 160)), 'bridgeLocked 非派生自 activeSession.bridgePlatform');
  const fnAt = chatPage.indexOf('function refreshChangesOnBranchSwitched');
  const fnBody = chatPage.slice(fnAt, fnAt + 300);
  assert.ok(fnBody.includes('changesStore.refresh(true)'), '联动函数体未强制重拉 changesStore.refresh(true)');
});

// P2-13：切入有历史消息的会话时 IPC 往返窗口内不闪居中欢迎页——居中空态判定叠加加载态；
// session-store 生命周期三迁移一并钉住：switchSession 先置 true 再清 messages / 加载终态
// finally 且仍当前会话才收敛（迟到回包不得误清新会话 loading）/ startTransientSession 直接收敛。
check('P2-13 isCenteredEmpty 叠加 !store.messagesLoading + session-store 生命周期三迁移', () => {
  const at = chatPage.indexOf('const isCenteredEmpty');
  assert.ok(at > -1, '缺 isCenteredEmpty');
  assert.ok(chatPage.slice(at, at + 500).includes('!store.messagesLoading'),
    'isCenteredEmpty 缺 !store.messagesLoading（IPC 往返窗口内闪居中欢迎页）');
  const sstore = repo('src/renderer/stores/session-store.ts');
  assert.ok(sstore.includes('messagesLoading: false as boolean'), 'session-store 缺 messagesLoading 初始 false');
  const swAt = sstore.indexOf('async switchSession(');
  const swSeg = sstore.slice(swAt, swAt + 9000);
  const trueAt = swSeg.indexOf('this.messagesLoading = true;');
  const clearAt = swSeg.indexOf('this.messages = [];');
  assert.ok(trueAt > -1 && clearAt > trueAt, 'switchSession 未先置 loading 再清 messages');
  assert.ok(swSeg.includes('if (this.activeSession?.id === session.id && reqSeq === switchMessagesSeq) this.messagesLoading = false;'),
    'getSessionMessages 终态缺「仍当前会话 + 代际未过期才收敛 loading」守卫（迟到回包误清新会话）');
  const stAt = sstore.indexOf('startTransientSession() {');
  const stSeg = sstore.slice(stAt, stAt + 9000);
  assert.ok(stSeg.includes('this.messagesLoading = false;'), 'startTransientSession 未收敛 loading');
});

// R2-P2-6（本点收口位）：窄屏（≤600px）双侧零裁切——.git-branch-selector static 化退出绝对定位链，
// 菜单转以最近定位祖先（.composer-workspace-bar position:relative）为基准锚定整条顶栏左右边界；
// 旧 480px 右锚定方案（left:auto / right:0 + 视口封顶）整体移除零残留。
check('R2-P2-6 GitBranchSelector 600px 断点：.git-branch-selector static + 菜单左右 0 全宽锚定', () => {
  assert.ok(/@media\s*\(max-width:\s*600px\)\s*\{[\s\S]*?\.git-branch-selector\s*\{[^}]*position:\s*static;[^}]*\}/.test(selector),
    '600px 断点缺 .git-branch-selector position: static');
  assert.ok(/@media\s*\(max-width:\s*600px\)\s*\{[\s\S]*?\.menu\.git-branch-menu\s*\{[^}]*left:\s*0;[^}]*right:\s*0;[^}]*min-width:\s*0;[^}]*max-width:\s*100%;/.test(selector),
    '600px 断点菜单未锚定顶栏左右边界（left:0/right:0/min-width:0/max-width:100%）');
});

check('R2-P2-6 旧 480px 右锚定方案零残留（无旧 left:auto 锚定、无 480px 断点；margin-left:auto 不误伤）', () => {
  assert.ok(!/(^|[^-])left:\s*auto/.test(selector), '残留 left: auto（旧右锚定方案）');
  assert.ok(!selector.includes('480px'), '残留 480px 断点');
});

check('R2-P2-6 ComposerWorkspaceBar .composer-workspace-bar 补 position: relative（static 菜单定位基准）', () => {
  assert.ok(/\.composer-workspace-bar\s*\{[^}]*position:\s*relative;/.test(workspaceBar),
    '.composer-workspace-bar 缺 position: relative（菜单失去定位基准会逃逸到视口）');
});

check('R2-P3-3 ComposerWorkspaceBar 零 addRecentWorkspace 直调（选目录双广播已收口进 store）', () => {
  assert.ok(!workspaceBar.includes('window.claudeLink.addRecentWorkspace'),
    '顶栏残留 addRecentWorkspace 直调（与 store 前置单点构成双广播）');
});

// P2-15（本点收口位）：贴底态安全边距——窄屏（<800px）零边距时外托盘柔晕/描边被视口裁切；
// 宽度收敛 min(列宽上限语义变量, calc(100% - 24px))；断言同时零 #hex / rgb 硬编码色值。
check('P2-15 贴底态 .chat-composer 宽度 min(var(--chat-bottom-max-width), calc(100% - 24px))（防贴底溢出）', () => {
  const rule = /\.chat-composer\s*\{[^}]*\}/.exec(chatPage)?.[0] ?? '';
  assert.ok(rule.includes('width: min(var(--chat-bottom-max-width), calc(100% - 24px))'),
    '贴底态宽度算式被动（窄屏裁切柔晕）');
  assert.ok(!/#(?:[0-9a-fA-F]{3,8})\b/.test(rule), '贴底态样式混入 #hex 硬编码色值');
  assert.ok(!/rgb\(/.test(rule), '贴底态样式混入 rgb() 硬编码色值');
});

// M1：短视口（手机横屏/软键盘弹起）下居中态内容超出视口时纵向可滚，欢迎抬头/发送钮不被裁切
//（.chat-page 基类 overflow:hidden 保持——只放开居中态的纵向溢出）。
// fix-r2 F-1：追加 justify-content: safe center 源形钉——列向 flex 容器主轴起始边溢出的内容
// 滚动不可达（css-flexbox-1 §4.5），safe 关键字在溢出时自动降级 flex-start，防起始边 data-loss。
check('M1 .chat-page--centered 增 overflow-y:auto + justify-content:safe center（短视口裁切兜底）', () => {
  const rule = /\.chat-page--centered\s*\{[^}]*\}/.exec(chatPage)?.[0] ?? '';
  assert.ok(rule.includes('overflow-y: auto'), '居中态缺 overflow-y:auto');
  assert.ok(rule.includes('justify-content: safe center'), '居中态缺 justify-content:safe center（起始边 data-loss 防裁切）');
});

// M2：白名单拒绝相对路径目录——Windows 盘符相对路径（如 'C:'）等非绝对路径在白名单集合
// 构建之前先拒（拒绝在先，不触任何目录 IO/git 执行）；既有白名单逻辑保持不变。
check('M2 isGitBranchAllowedDir 追加 path.isAbsolute(dir) 守卫（相对路径先于白名单拒绝）', () => {
  const at = handlers.indexOf('const isGitBranchAllowedDir');
  assert.ok(at > -1, '缺 isGitBranchAllowedDir');
  const body = handlers.slice(at, at + 600);
  assert.ok(/if\s*\(!path\.isAbsolute\(dir\)\)\s*return false;/.test(body),
    '白名单缺 path.isAbsolute(dir) 相对路径守卫');
  assert.ok(body.indexOf('path.isAbsolute') < body.indexOf('knownKeys'),
    '相对路径守卫须先于白名单集合构建（拒绝在先）');
});

console.log('\n=== 纯函数沿用 - shared validateGitBranchName 抽验执行 ===');

check('validateGitBranchName 拒前导 - / .. / $(whoami) / 空白（shared 单源抽验执行）', () => {
  assert.equal(sharedGit.includes("name.startsWith('-')"), true);
  assert.equal(sharedGit.includes("name.includes('..')"), true);
  assert.equal(validateGitBranchName('$(whoami)').valid, false, '$(whoami) 未被拒');
  assert.equal(validateGitBranchName('--orphan').valid, false, '--orphan 未被拒');
  assert.equal(validateGitBranchName('a..b').valid, false, 'a..b 未被拒');
  assert.equal(validateGitBranchName('feat; calc').valid, false, 'feat; calc 未被拒');
  assert.equal(validateGitBranchName('feature-x').valid, true, '合法名被误拒');
});

console.log('\n=== 真实临时 Git 仓行为（缓存根专用子目录，测完删除；步 9 字面要求） ===');

// 异步用例专用 check（await 后才计数——同步 check 传 async fn 会在主体运行前误计 OK）。
async function checkA(name: string, fn: () => Promise<void>): Promise<void> {
  try { await fn(); pass++; console.log('  OK ' + name); }
  catch (e) { fail++; console.log('  FAIL ' + name + ' - ' + (e as Error).message.split('\n')[0]); }
}

// 布尔形态便捷断言（R2-P2-7/R2-P3-3 异步编排段用——形态对齐 tdd-git-branch-core-verify 的 check）。
function checkBool(name: string, cond: boolean, detail = ''): void {
  if (cond) { pass++; console.log('  OK ' + name); }
  else { fail++; console.log('  FAIL ' + name + (detail ? ' - ' + detail : '')); }
}

// 临时仓库基建（沿用 P4a tdd-git-branch-core-verify 同款形态）：缓存根专用子目录
//（P2-8 脱敏：process.env.CLAUDE_LINK_CACHE_ROOT ?? os.tmpdir()/claude-link-cache，不存在则
// mkdirSync 递归建），finally 递归删除零残留；对临时仓的一切 git 写操作均属测试行为。
// 用例严格串行 await——分支写操作走模块内 R1 同仓串行锁，用例层再按序编排，杜绝交错互踩。
const CACHE_BASE = process.env.CLAUDE_LINK_CACHE_ROOT ?? path.join(os.tmpdir(), 'claude-link-cache');
fs.mkdirSync(CACHE_BASE, { recursive: true });
const baseDir = fs.mkdtempSync(path.join(CACHE_BASE, 'p4b-composer-git-'));
const g = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });

async function runRealRepoChecks(): Promise<void> {
  try {
    const repoDir = path.join(baseDir, 'repo');
    fs.mkdirSync(repoDir, { recursive: true });
    g(repoDir, 'init', '-q');
    g(repoDir, 'config', 'user.email', 'test@example.com');
    g(repoDir, 'config', 'user.name', 'test');
    fs.writeFileSync(path.join(repoDir, 'a.txt'), 'v1\n', 'utf8');
    g(repoDir, 'add', '-A');
    g(repoDir, 'commit', '-q', '-m', 'init');
    g(repoDir, 'branch', '-M', 'main');

    await checkA('真实仓 listGitBranches：isRepo:true + 当前分支 main + 分支表含 main', async () => {
      const r = await listGitBranches(repoDir);
      assert.equal(r.ok, true);
      assert.equal(r.isRepo, true, 'isRepo 非 true');
      if (r.ok && r.isRepo) {
        assert.equal(r.currentBranch, 'main', `当前分支=${r.currentBranch}`);
        assert.ok(r.branches.some((b: { name: string }) => b.name === 'main'), '分支表缺 main');
      }
    });

    await checkA('真实仓 createGitBranch feat-new：磁盘 HEAD 落在 feat-new', async () => {
      const r = await createGitBranch(repoDir, 'feat-new');
      assert.equal(r.ok, true, `新建失败：${r.ok ? '' : r.error}`);
      assert.equal(g(repoDir, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), 'feat-new', '磁盘 HEAD 未切换');
    });

    await checkA('真实仓 switchGitBranch main：磁盘 HEAD 切回 main', async () => {
      const r = await switchGitBranch(repoDir, 'main');
      assert.equal(r.ok, true, `切换失败：${r.ok ? '' : r.error}`);
      assert.equal(g(repoDir, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), 'main', '磁盘 HEAD 未切回');
    });

    await checkA('非 Git 目录降级：isRepo:false（不抛错）+ 不存在目录 no-dir', async () => {
      const plain = path.join(baseDir, 'plain');
      fs.mkdirSync(plain, { recursive: true });
      const r = await listGitBranches(plain);
      assert.equal(r.ok, true);
      assert.equal(r.isRepo, false, '非 Git 目录未静默降级');
      const missing = await listGitBranches(path.join(baseDir, 'no-such-dir-xyz'));
      assert.equal(missing.ok, true);
      assert.equal(missing.isRepo, false, '不存在目录未降级');
    });

    await checkA('脏工作区冲突：切 feat-new 返回失败 + 友好中文错误 + 磁盘留在 main 且改动完好', async () => {
      // a.txt 在 main 与 feat-new 内容不同（制造切换冲突面）+ 工作区未提交改动
      g(repoDir, 'checkout', '-q', 'feat-new');
      fs.writeFileSync(path.join(repoDir, 'a.txt'), 'v2-on-feat-new\n', 'utf8');
      g(repoDir, 'commit', '-q', '-am', 'feat-new change');
      g(repoDir, 'checkout', '-q', 'main');
      fs.writeFileSync(path.join(repoDir, 'a.txt'), 'dirty local edit\n', 'utf8');
      const r = await switchGitBranch(repoDir, 'feat-new');
      assert.equal(r.ok, false, '脏工作区冲突被误报成功');
      if (!r.ok) {
        assert.ok(/提交|暂存|冲突/.test(r.error), `错误非友好中文提示：${r.error}`);
        assert.notEqual(r.code, 'invalid-name', '冲突被误判为名字非法');
      }
      assert.equal(g(repoDir, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), 'main', '失败后磁盘 HEAD 未留在原分支');
      assert.equal(fs.readFileSync(path.join(repoDir, 'a.txt'), 'utf8'), 'dirty local edit\n', '未提交改动丢失');
    });
  } finally {
    fs.rmSync(baseDir, { recursive: true, force: true });
  }
}

// ── R2-P2-7/R2-P3-3 真实行为（pinia store + deferred IPC stub，串行 await）──
async function runStoreGenerationAndBroadcastChecks(): Promise<void> {
  console.log('\n=== R2-P2-7/R2-P3-3 - session-store 代际守卫与留痕单点（真实行为） ===');
  const store = useSessionStore();
  const sessA = { id: 'r2c-sess-A', name: 'A' } as never;
  const sessB = { id: 'r2c-sess-B', name: 'B' } as never;

  // ① 双击同会话：第一发（过期）回包不清第二发在途的 messagesLoading、不写消息
  {
    const p1 = store.switchSession(sessA);
    const p2 = store.switchSession(sessA);
    resolveNextMessages('r2c-sess-A', ['stale-A1']);
    await p1;
    checkBool('R2-P2-7 ① 双击同会话：过期回包不清 messagesLoading（第二发仍在途）',
      store.messagesLoading === true, String(store.messagesLoading));
    checkBool('R2-P2-7 ① 双击同会话：过期回包不写消息',
      store.messages.length === 0, JSON.stringify(store.messages));
    resolveNextMessages('r2c-sess-A', ['fresh-A1', 'fresh-A2']);
    await p2;
    checkBool('R2-P2-7 ① 双击同会话：最新回包正常写入并收敛 loading',
      store.messages.length === 2 && store.messages[0] === 'fresh-A1' && store.messagesLoading === false,
      JSON.stringify({ m: store.messages, l: store.messagesLoading }));
  }
  // ② A→B→A：A 的迟到旧回包不得覆盖 B 的数据或 A 的最新请求
  {
    const p1 = store.switchSession(sessA);
    const p2 = store.switchSession(sessB);
    resolveNextMessages('r2c-sess-B', ['B1']);
    await p2;
    const p3 = store.switchSession(sessA);
    resolveNextMessages('r2c-sess-A', ['stale-late-A']);
    await p1;
    checkBool('R2-P2-7 ② A→B→A：A 旧请求迟到不清 messagesLoading（A 新请求仍在途）',
      store.messagesLoading === true, String(store.messagesLoading));
    resolveNextMessages('r2c-sess-A', ['A-fresh']);
    await p3;
    checkBool('R2-P2-7 ② A→B→A：最新回包写入 A 且 loading 收敛',
      store.activeSession?.id === 'r2c-sess-A' && store.messages.length === 1
      && store.messages[0] === 'A-fresh' && store.messagesLoading === false,
      JSON.stringify({ m: store.messages, l: store.messagesLoading, a: store.activeSession?.id }));
  }
  // ③ 删除活跃会话（成功路径）：loading 即时收敛，已删会话迟到回包不复活消息
  {
    const p1 = store.switchSession(sessA);
    deleteSessionImpl = async () => {};
    await store.deleteSession('r2c-sess-A');
    checkBool('R2-P2-7 ③ 删除活跃会话：messagesLoading 即时收敛（不等迟到回包）',
      store.messagesLoading === false, String(store.messagesLoading));
    resolveNextMessages('r2c-sess-A', ['late-A']);
    await p1;
    checkBool('R2-P2-7 ③ 已删会话迟到回包不复活消息、不回写 activeSession',
      store.messages.length === 0 && store.activeSession === null,
      JSON.stringify({ m: store.messages, a: store.activeSession?.id ?? null }));
  }
  // ④ deleteSession 失败回滚：activeSession 恢复且 loading 不卡死
  // （stub 受控延迟 reject：迟到回包先在「删除在途 + activeSession 已乐观置空」窗口内处理，
  //   随后才回滚——旧实现该窗口内 messagesLoading 卡死 true 且回滚无人收敛，必红）
  {
    store.sessions = [sessA];
    store.activeSession = sessA;
    const p1 = store.switchSession(sessA); // loading=true、messages=[]
    let releaseDelete: (() => void) | undefined;
    deleteSessionImpl = () => new Promise<void>((_resolve, reject) => {
      releaseDelete = () => reject(new Error('删除失败-stub'));
    });
    const del = store.deleteSession('r2c-sess-A');
    resolveNextMessages('r2c-sess-A', ['late-A']); // 删除在途窗口内迟到回包（activeSession 已被乐观置空）
    await p1;
    checkBool('R2-P2-7 ④ 删除在途：迟到回包不写消息',
      store.messages.length === 0, JSON.stringify(store.messages));
    checkBool('R2-P2-7 ④ 删除在途窗口：messagesLoading 已收敛（删除活跃会话即时置 false）',
      store.messagesLoading === false, String(store.messagesLoading));
    if (releaseDelete) releaseDelete();
    await del;
    checkBool('R2-P2-7 ④ 失败回滚：activeSession 恢复',
      store.activeSession?.id === 'r2c-sess-A', String(store.activeSession?.id));
    checkBool('R2-P2-7 ④ 失败回滚：messagesLoading 不卡死（回滚路径同样收敛）',
      store.messagesLoading === false, String(store.messagesLoading));
    checkBool('R2-P2-7 ④ 失败回滚：sessions 列表恢复',
      store.sessions.some((s: { id: string }) => s.id === 'r2c-sess-A'));
    store.sessions = [];
    store.activeSession = null;
  }
  // ⑤ R2-P3-3：setActiveSessionWorkingDir 每次仅 1 次 addRecentWorkspace，且先于 updateSession 落盘
  {
    const wsA = 'r2c-ws-alpha';
    const wsB = 'r2c-ws-beta';
    ipcCallLog.length = 0;
    store.activeSession = { id: 'r2c-ws-1', name: 'w1', transient: false } as never;
    store.sessions = [];
    await store.setActiveSessionWorkingDir(wsA);
    checkBool('R2-P3-3 ⑤ 持久会话选目录：store 侧 addRecentWorkspace 恰 1 次',
      ipcCallLog.filter((s) => s.startsWith('addRecentWorkspace')).length === 1, JSON.stringify(ipcCallLog));
    checkBool('R2-P3-3 ⑤ 留痕先于 updateSession 落盘（白名单先有据可查）',
      ipcCallLog[0]?.startsWith('addRecentWorkspace') && ipcCallLog[1]?.startsWith('updateSession'), JSON.stringify(ipcCallLog));
    checkBool('R2-P3-3 ⑤ workingDir 写入 activeSession',
      store.activeSession?.workingDir === wsA, String(store.activeSession?.workingDir));
    ipcCallLog.length = 0;
    store.activeSession = { id: 'r2c-ws-t', name: 't', transient: true } as never;
    await store.setActiveSessionWorkingDir(wsB);
    checkBool('R2-P3-3 ⑤ 暂态会话选目录：store 侧 addRecentWorkspace 恰 1 次',
      ipcCallLog.filter((s) => s.startsWith('addRecentWorkspace')).length === 1, JSON.stringify(ipcCallLog));
    checkBool('R2-P3-3 ⑤ 暂态会话不调 updateSession',
      !ipcCallLog.some((s) => s.startsWith('updateSession')), JSON.stringify(ipcCallLog));
    checkBool('R2-P3-3 ⑤ 暂态 workingDir 原位写入',
      store.activeSession?.workingDir === wsB, String(store.activeSession?.workingDir));
    ipcCallLog.length = 0;
    await store.setActiveSessionWorkingDir(null);
    checkBool('R3-F4 ⑤ 清除工作目录：零留痕调用', ipcCallLog.length === 0, JSON.stringify(ipcCallLog));
  }
  // ⑥ R4-F2（round-003，替代 R3-F4/F-C-1 旧交错卷）：暂态选目录 × 首条消息物化的生产可达
  // 交错——addRecentWorkspace 挂 Promise 门（延迟放行，同 ④ 受控 deferred 形态）制造留痕
  // await 窗口，窗口内发首条消息触发真实物化路径（暂态单例退场、同 id 物化行入列），放行后
  // 断言：物化会话（materialize 返回行 = SESSION_CREATE 首建行）workingDir === dir 且留痕恰
  // 1 次。方案 A（暂态 workingDir 同步写先于留痕）下物化 spec 首建即带目录、零补写；旧方案
  // B（留痕前置 await + find 兜底）窗口内物化读到旧值 null → 首建行落空、放行后靠 updateSession
  // 补写——「materialize 返回行 workingDir === dir」与「零 updateSession 补写」两条必红。
  {
    ipcCallLog.length = 0;
    let releaseRecent: (() => void) | undefined;
    const prevRecent = (globalThis as any).window.claudeLink.addRecentWorkspace;
    (globalThis as any).window.claudeLink.addRecentWorkspace = (dir: string) => {
      ipcCallLog.push(`addRecentWorkspace:${dir}`);
      return new Promise<string[]>((resolve) => { releaseRecent = () => resolve([dir]); });
    };
    const prevCreate = (globalThis as any).window.claudeLink.createSession;
    (globalThis as any).window.claudeLink.createSession = (name: string, spec: Record<string, unknown>) => {
      ipcCallLog.push(`createSession:${String(spec.id)}`);
      return Promise.resolve({ id: spec.id, name, transient: false, workingDir: spec.workingDir ?? null });
    };
    store.sessions = [];
    store.transientDraft = { id: 'r2c-t-m', name: '新会话', transient: true, workingDir: null } as never;
    store.activeSession = store.transientDraft;
    const setWd = store.setActiveSessionWorkingDir('r2c-ws-mat'); // 留痕挂门 → 交错窗口开启
    const mat = await store.materializeActiveTransient(); // 窗口内首条消息 → 真实物化路径
    checkBool('R4-F2 ⑥ 窗口内物化成功且暂态单例退场',
      !!mat && mat.id === 'r2c-t-m' && !mat.transient && store.transientDraft === null,
      JSON.stringify({ mat: mat?.id ?? null, draftAlive: store.transientDraft !== null }));
    checkBool('R4-F2 ⑥ 物化会话（SESSION_CREATE 首建行）workingDir === dir——spec 透传非事后补写',
      !!mat && mat.workingDir === 'r2c-ws-mat',
      JSON.stringify({ matWd: mat?.workingDir ?? null }));
    if (releaseRecent) releaseRecent();
    await setWd;
    checkBool('R4-F2 ⑥ activeSession workingDir === dir',
      store.activeSession?.id === 'r2c-t-m' && store.activeSession?.workingDir === 'r2c-ws-mat',
      JSON.stringify({ id: store.activeSession?.id, wd: store.activeSession?.workingDir }));
    checkBool('R4-F2 ⑥ sessions 列表物化行 workingDir === dir',
      store.sessions[0]?.id === 'r2c-t-m' && store.sessions[0]?.workingDir === 'r2c-ws-mat',
      JSON.stringify(store.sessions.map((s: { id: string; workingDir: string | null }) => ({ id: s.id, wd: s.workingDir }))));
    checkBool('R4-F2 ⑥ 交错路径零 updateSession 补写（首建即带目录，无需兜底）',
      !ipcCallLog.some((s) => s.startsWith('updateSession')), JSON.stringify(ipcCallLog));
    checkBool('R4-F2 ⑥ 留痕恰 1 次（交错不重复 addRecentWorkspace）',
      ipcCallLog.filter((s) => s.startsWith('addRecentWorkspace')).length === 1, JSON.stringify(ipcCallLog));
    (globalThis as any).window.claudeLink.addRecentWorkspace = prevRecent;
    (globalThis as any).window.claudeLink.createSession = prevCreate;
    store.sessions = [];
    store.activeSession = null;
    store.transientDraft = null;
  }
}

void runStoreGenerationAndBroadcastChecks()
  .catch((e: unknown) => {
    fail++;
    console.log('  FAIL store 代际守卫测试基建 - ' + (e as Error).message.split('\n')[0]);
  })
  .then(() => runRealRepoChecks())
  .catch((e: unknown) => {
    fail++;
    console.log('  FAIL 真实仓测试基建 - ' + (e as Error).message.split('\n')[0]);
  })
  .then(() => {
    console.log('\n' + pass + ' passed, ' + fail + ' failed');
    process.exit(fail === 0 ? 0 : 1);
  });
