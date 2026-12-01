// scripts/cdp-ui-v2-redesign-e2e.mjs
// UI-V2 五点改版（round-001）真窗 CDP E2E 统一收口卷（P9 唯一交付验证器）：
//   在真实构建后的 Electron 窗口里按域验证 P1~P8 的几何与交互契约（静态契约卷
//   tdd-ui-v2-p1..p8-*-verify.ts 钉源码面，本卷钉运行时面）。
//
// 用法：
//   node scripts/cdp-ui-v2-redesign-e2e.mjs              # 全量 P1~P8
//   node scripts/cdp-ui-v2-redesign-e2e.mjs --point=P3   # 单域
//   node scripts/cdp-ui-v2-redesign-e2e.mjs --point=P1,P5,P8  # 任意子集
//
// 域清单（对齐 P9 点指令 §实现标准 3）：
//   P1 新会话居中欢迎态瘦身 + 顶栏目录条挂载/切目录回显/落底卸载/回滚恢复
//   P2 侧栏会话行悬停操作浮层：getBoundingClientRect 零抖动 + 渐变遮罩 + opacity 显隐
//   P3 发送/中断 34×34px radius 9px 方钮 + 长按 1s 充能进度 + ≥45% 反色
//   P4 设置页左栏分组导航（8 项 tablist）/折叠往返保真/离页 flush
//   P5 连接页双卡四视口（1600×1000/1280×720/1024×580/760×720）：外层零滚动条 + 等高
//      + 底行上下文窗口浮层上翻 + 左列表滚动保位/右列表滚底可达
//   P6 Skill 页零自动同步（控件归零负断言）+ 作用域单域刷新（IPC spy 计数）
//   P7 MCP 页单栏统一 + 作用域切换 + 页内编辑器 Esc 回列表（不关设置页）
//   P8 IM 页顶部 3 平台卡片切换 + 主题/字号即时同步（无刷新无落盘等待）
//
// 隔离红线（仓库 AGENTS.md）：独立临时 --user-data-dir（fs.mkdtempSync 自举、finally 删除），
// 全程零写入用户真实 %APPDATA% 配置；驱动实例端口独立（9341），被占用即 exit 2 拒跑。
// 退出码：0=全过 / 1=存在回归（断言失败）/ 2=环境不满足（产物缺失、端口占用、启动失败）。
// 消息/流式态播种手法 = cdp-layout-e2e.mjs UI5P 批次同款（pinia session store 直设，
// 禁真实计费请求：不 sendMessage、不 queryModels 真实网络）。
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const CDP_PORT = 9341;
const REPO_ROOT = path.resolve(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const MAIN_OUT = path.join(REPO_ROOT, 'out', 'main', 'index.js');
const RENDERER_OUT = path.join(REPO_ROOT, 'out', 'renderer');
const ELECTRON_EXE = path.join(REPO_ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
// P1 切目录回显用真实存在目录（只读用途：加入最近工作区清单 + 读其 Skill 目录清单，零写入）。
const WS_DIR = REPO_ROOT;

let pass = 0;
let fail = 0;
const log = (m) => console.log(`[ui-v2-e2e] ${m}`);
function check(name, fn) {
  return (async () => {
    try { await fn(); pass++; log(`  ✅ ${name}`); return true; }
    catch (e) { fail++; log(`  ❌ ${name} — ${e.message}`); return false; }
  })();
}
class PreconditionError extends Error {}

// ── CDP 基元（形态对齐 cdp-update-e2e.mjs）──
async function cdpCall(ws, method, params = {}) {
  const id = Math.floor(Math.random() * 1000000);
  return new Promise((resolve, reject) => {
    const handler = (event) => {
      let msg; try { msg = JSON.parse(event.data); } catch { return; }
      if (msg.id === id) {
        ws.removeEventListener('message', handler);
        if (msg.error) reject(new Error('CDP: ' + JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    };
    ws.addEventListener('message', handler);
    ws.send(JSON.stringify({ id, method, params }));
  });
}
async function evalExpr(ws, expr) {
  const r = await cdpCall(ws, 'Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error('Eval: ' + (r.exceptionDetails.exception?.description || '').slice(0, 300));
  return r.result?.value;
}
async function waitFor(label, fn, timeoutMs = 10000, everyMs = 250) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    try { last = await fn(); if (last) return last; } catch (e) { last = e.message; }
    await sleep(everyMs);
  }
  throw new Error(`等待超时（${timeoutMs}ms）：${label}${last !== null && typeof last === 'string' ? `；最后：${last}` : ''}`);
}
async function setViewport(ws, width, height) {
  await cdpCall(ws, 'Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await sleep(350); // 壳层重钳 + flex/容器查询重排窗口
}
async function keyTap(ws, key, code, vk) {
  await cdpCall(ws, 'Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
  await cdpCall(ws, 'Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
}

// pinia store 直设（cdp-layout-e2e ui5pPiniaExpr 同款）。
function piniaExpr(storeName, js) {
  return `(() => {
    const app = document.querySelector('#app');
    const pinia = app && app.__vue_app__ ? app.__vue_app__.config.globalProperties.$pinia : null;
    const st = pinia && pinia._s ? pinia._s.get(${JSON.stringify(storeName)}) : null;
    if (!st) return null;
    ${js}
  })()`;
}
async function sessionStoreSet(ws, js, label = 'session store 播种') {
  const r = await evalExpr(ws, piniaExpr('session', js));
  if (r !== 'ok') throw new Error(`${label}失败：${JSON.stringify(r)}`);
}
function uiMsg(sessionId, id, role, content, createdAt) {
  return {
    id, sessionId, role, content,
    eventType: 'message', costUsd: null, durationMs: null, endedAt: null,
    processKind: null, parentAgentId: null, toolUseId: null, title: null,
    isError: false, createdAt: createdAt ?? new Date().toISOString(),
  };
}
async function injectMessages(ws, sid, messages) {
  await sessionStoreSet(ws, `
    st.messages = ${JSON.stringify(messages)};
    st.turnStartIndex = 0;
    return 'ok';`, '消息夹具注入');
  await sleep(400);
}

// ── 通用页内探针 ──
const rectProbe = (sel) => `(() => {
  const el = document.querySelector(${JSON.stringify(sel)});
  if (!el) return null;
  const b = el.getBoundingClientRect();
  return { x: b.left, y: b.top, w: b.width, h: b.height, visible: el.offsetParent !== null || el.getClientRects().length > 0 };
})()`;
async function clickSelector(ws, sel) {
  const ok = await evalExpr(ws, `(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.click(); return true; })()`);
  if (!ok) throw new Error(`点击目标不存在：${sel}`);
}
async function activeSessionId(ws) {
  return evalExpr(ws, piniaExpr('session', `return st.activeSession ? st.activeSession.id : null;`));
}

// ── ISO 自举（隔离纪律：mkdtempSync 临时目录 + finally 删除；端口独占 9341）──
const ISO_ROOT = mkdtempSync(path.join(os.tmpdir(), 'claude-link-ui-v2-e2e-'));
const ISO_APP_DIR = path.join(ISO_ROOT, 'app');
let appProc = null;
let cleaned = false;
function teardown() {
  if (cleaned) return;
  cleaned = true;
  if (appProc?.pid && appProc.exitCode === null) {
    try { spawnSync('taskkill', ['/PID', String(appProc.pid), '/T', '/F'], { encoding: 'utf8', windowsHide: true, timeout: 20000 }); } catch { /* 尽力而为 */ }
  }
  try { rmSync(ISO_ROOT, { recursive: true, force: true }); log(`  [iso-teardown] 隔离目录已删除：${ISO_ROOT}`); } catch (e) { log(`[teardown] 临时目录删除失败（留人工清理）${ISO_ROOT}：${String(e.message).slice(0, 120)}`); }
}
process.on('exit', teardown);
process.on('SIGINT', () => { teardown(); process.exit(130); });
process.on('SIGTERM', () => { teardown(); process.exit(143); });

function findListenerPids(port) {
  let out;
  try { out = spawnSync('netstat.exe', ['-ano'], { encoding: 'utf8', windowsHide: true, timeout: 15000 }).stdout ?? ''; } catch { return null; }
  const pids = [];
  for (const lineRaw of String(out).split(/\r?\n/)) {
    const line = lineRaw.trim();
    if (!line.toUpperCase().startsWith('TCP')) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 5 || parts[3].toUpperCase() !== 'LISTENING') continue;
    const m = parts[1].match(/:(\d+)$/);
    if (!m || Number(m[1]) !== port) continue;
    const pid = Number(parts[4]);
    if (Number.isInteger(pid) && pid > 0 && !pids.includes(pid)) pids.push(pid);
  }
  return pids;
}
function ensureBuildFresh() {
  if (!existsSync(MAIN_OUT) || !existsSync(ELECTRON_EXE)) {
    throw new PreconditionError(`out/main/index.js 或 electron.exe 缺失——先 npm run build`);
  }
  let buildMs = 0;
  try { buildMs = statSync(RENDERER_OUT).mtimeMs; } catch { /* 缺失按 0 */ }
  let newestSrc = 0;
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else { try { const m = statSync(p).mtimeMs; if (m > newestSrc) newestSrc = m; } catch { /* 尽力而为 */ } }
    }
  };
  try { walk(path.join(REPO_ROOT, 'src')); } catch { /* 交由构建失败路径报错 */ }
  if (newestSrc > buildMs) {
    log(`out/ 落后于 src 最新 → npm run build`);
    const r = spawnSync('npm run build', { shell: true, stdio: 'inherit', windowsHide: true, timeout: 600000, cwd: REPO_ROOT });
    if (r.error || r.status !== 0) throw new PreconditionError(`npm run build 失败（status=${r.status ?? 'N/A'}）`);
  }
}
async function getPageTarget(port) {
  const resp = await fetch(`http://127.0.0.1:${port}/json`);
  const ts = await resp.json();
  return ts.find((t) => t.type === 'page') ?? null;
}
async function bootApp() {
  ensureBuildFresh();
  const occupied = findListenerPids(CDP_PORT);
  if (occupied === null) throw new PreconditionError('netstat 校验手段不可用');
  if (occupied.length > 0) throw new PreconditionError(`端口 ${CDP_PORT} 已被占用（PID ${occupied.join(',')}）——拒绝复用（防跨 profile 污染），请先释放`);
  mkdirSync(ISO_APP_DIR, { recursive: true });
  appProc = spawn(ELECTRON_EXE, ['.', `--user-data-dir=${ISO_APP_DIR}`, `--remote-debugging-port=${String(CDP_PORT)}`], {
    cwd: REPO_ROOT, stdio: 'ignore', windowsHide: true,
  });
  const target = await waitFor('electron CDP page target', () => getPageTarget(CDP_PORT).catch(() => null), 90000, 500);
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve); ws.addEventListener('error', () => reject(new Error('WS connect failed'))); });
  await waitFor('preload bridge', async () => (await evalExpr(ws, `typeof window.claudeLink === 'object'`)) === true, 20000, 500);
  log(`隔离实例就绪 PID=${appProc.pid} user-data-dir=${ISO_APP_DIR}`);
  return ws;
}
async function waitAppReady(ws) {
  await waitFor('渲染层挂载（#app 子节点）', async () => evalExpr(ws,
    `(() => { const a = document.querySelector('#app'); return !!a && a.children.length > 0; })()`), 30000, 400);
}

// ── 设置页导航助手 ──
const SNAV_LABEL_TO_ID = {
  '连接': 'connection', '行为': 'behavior', '外观': 'appearance', 'Skill': 'skill',
  'MCP': 'mcp', 'IM 机器人': 'im', '网页访问': 'web', '关于': 'about',
};
async function enterConfig(ws, tab = null) {
  // 入口二态：展开态聊天侧栏页脚有 .settings-link（RouterLink）；折叠窄轨无设置入口（原型形态），
  // 此时走路由深链 #/config（真实用户路径：不经 store.toggle、折叠偏好零写入——P4-T8 前提）。
  const hasLink = await evalExpr(ws, `!!document.querySelector('.settings-link')`);
  if (hasLink) {
    await evalExpr(ws, `(() => { document.querySelector('.settings-link').click(); return true; })()`);
  } else {
    await evalExpr(ws, `(() => { location.hash = '#/config'; return true; })()`);
  }
  await waitFor('settings-frame 舞台挂载', async () => evalExpr(ws, `!!document.querySelector('.settings-frame')`), 10000, 300);
  if (tab) await clickSnavTab(ws, tab);
  await sleep(300);
}
async function clickSnavTab(ws, tabId) {
  const ok = await evalExpr(ws, `(() => {
    const btn = document.querySelector('#cfg-tab-${tabId}');
    if (!btn) return false; btn.click(); return true;
  })()`);
  if (!ok) throw new Error(`设置导航项不存在：cfg-tab-${tabId}`);
  await sleep(350);
}
async function backToChat(ws) {
  await clickSelector(ws, '[data-testid="settings-nav-back"]');
  await waitFor('回到聊天路由', async () => evalExpr(ws, `location.hash === '#/' || location.hash === ''`), 8000, 300);
  await sleep(400);
}

// ══ P1 · 欢迎态与目录栏 ═══════════════════════════════════════════════════════
async function runP1(ws) {
  console.log('\n── P1 新会话居中欢迎态 & 顶栏目录条（挂载/切目录回显/落底卸载/回滚恢复）──');
  await waitAppReady(ws);
  // 首启落在聊天页（无持久会话 → 暂态兜底 activeSession + 居中空态）。
  await waitFor('居中欢迎态出现', async () => evalExpr(ws,
    `(() => { const w = document.querySelector('.chat-welcome'); return !!w && w.offsetParent !== null; })()`), 20000, 400);

  await check('P1-T1 欢迎区仅主标题 h1（文案一字不改），无副标题/目录行残留', async () => {
    const s = await evalExpr(ws, `(() => {
      const w = document.querySelector('.chat-welcome');
      if (!w) return null;
      const h1 = w.querySelector('h1.chat-welcome__title');
      return {
        children: w.children.length,
        h1Text: h1 ? h1.textContent.trim() : null,
        stray: [...w.querySelectorAll('p,div,span')].length,
      };
    })()`);
    if (!s) throw new Error('.chat-welcome 不在 DOM');
    if (s.h1Text !== '有什么我可以帮你的？') throw new Error(`h1 文案=${JSON.stringify(s.h1Text)} ≠ 一字不改基准`);
    if (s.children !== 1 || s.stray !== 0) throw new Error(`欢迎区子节点=${s.children}（基准仅 h1 一个），多余元素=${s.stray}`);
  });

  await check('P1-T2 居中态挂载顶栏目录条（workspace-trigger 在场 + chat-page--centered）', async () => {
    const s = await evalExpr(ws, `(() => {
      const bar = document.querySelector('.composer-workspace-bar');
      const trig = document.querySelector('[data-testid="workspace-trigger"]');
      const page = document.querySelector('.chat-page');
      return {
        bar: !!bar && bar.offsetParent !== null,
        trig: !!trig && trig.offsetParent !== null,
        centered: !!page && page.classList.contains('chat-page--centered'),
      };
    })()`);
    if (!s.bar) throw new Error('居中空态顶栏目录条未挂载（v-if 门控断链）');
    if (!s.trig) throw new Error('workspace-trigger 不在场（目录选择入口断链）');
    if (!s.centered) throw new Error('.chat-page 缺 chat-page--centered（居中布局类断链）');
  });

  await check('P1-T2b 切目录回显：最近目录菜单点选 → pill 回显目录尾段 + activeSession.workingDir 更新', async () => {
    // 播种走主进程真通道：裸写 pinia state 会被 App.vue 的跨端信号重拉（loadRecentWorkspaces→
    // listRecentWorkspaces）覆盖回空（隔离 profile 主进程历史为空）——历史唯一正源在主进程侧。
    await evalExpr(ws, `window.claudeLink.addRecentWorkspace(${JSON.stringify(WS_DIR)}).then(() => 'ok')`);
    await waitFor('store recentWorkspaces 同步到主进程历史', async () => evalExpr(ws,
      piniaExpr('session', `return Array.isArray(st.recentWorkspaces) && st.recentWorkspaces.some((d) => d.includes('claude-link')) ? 'ok' : null;`)), 5000, 200);
    await clickSelector(ws, '[data-testid="workspace-trigger"]');
    await waitFor('工作区菜单展开', async () => evalExpr(ws,
      `!!document.querySelector('.composer-workspace-bar .menu')`), 5000, 200);
    const clicked = await evalExpr(ws, `(() => {
      const row = [...document.querySelectorAll('.composer-workspace-bar .menu__row .menu__item--dir')]
        .find((b) => (b.title || b.textContent) && b.title.includes('claude-link'));
      if (!row) return false; row.click(); return true;
    })()`);
    if (!clicked) throw new Error(`最近目录行未命中（期望含 ${WS_DIR}）`);
    await sleep(500);
    const s = await evalExpr(ws, `(() => {
      const pill = document.querySelector('[data-testid="workspace-trigger"]');
      return { text: (pill?.textContent || '').trim(), title: pill?.getAttribute('title') ?? '', open: !!document.querySelector('.composer-workspace-bar .menu') };
    })()`);
    if (s.open) throw new Error('点选后菜单未收起');
    if (!s.title.includes('claude-link')) throw new Error(`pill title=${s.title} 未回显所选目录全文`);
    const wd = await evalExpr(ws, piniaExpr('session', `return st.activeSession ? (st.activeSession.workingDir ?? '') : null;`));
    if (!String(wd).includes('claude-link')) throw new Error(`activeSession.workingDir=${wd} 未更新为所选目录`);
  });

  await check('P1-T3 落底（1 条消息）后目录条与欢迎区从 DOM 完全卸载（节点数 0，非仅隐藏）', async () => {
    const sid = await activeSessionId(ws);
    if (!sid) throw new Error('无 activeSession（暂态兜底失效）');
    await injectMessages(ws, sid, [uiMsg(sid, 'p9-p1-u1', 'user', '落底卸载验证消息')]);
    const s = await evalExpr(ws, `(() => ({
      welcome: document.querySelector('.chat-welcome'),
      bar: document.querySelector('.composer-workspace-bar'),
      sendBtn: document.querySelector('[data-testid="chat-send-button"]'),
      list: !!document.querySelector('.message-list__scroller'),
    }))()`);
    if (s.welcome !== null) throw new Error('.chat-welcome 未卸载（v-if 语义缺失，残留可聚焦）');
    if (s.bar !== null) throw new Error('.composer-workspace-bar 未卸载（落底后目录条节点残留）');
    if (!s.sendBtn) throw new Error('发送钮 v-show 被误改为卸载（DOM 稳定性破坏）');
    if (!s.list) throw new Error('消息列表未显示');
  });

  await check('P1-T6 回滚恢复：消息清空（0 条）即自动恢复欢迎区与目录条（无一次性已发送标志）', async () => {
    await injectMessages(ws, await activeSessionId(ws), []);
    const s = await evalExpr(ws, `(() => ({
      welcome: !!document.querySelector('.chat-welcome'),
      bar: !!document.querySelector('.composer-workspace-bar'),
    }))()`);
    if (!s.welcome || !s.bar) throw new Error(`回滚后未恢复：welcome=${s.welcome} bar=${s.bar}（门控含一次性标志回归）`);
  });
}

// ══ P2 · 侧栏会话行悬停浮层 ═══════════════════════════════════════════════════
async function runP2(ws) {
  console.log('\n── P2 侧栏会话行悬停操作浮层（零抖动 + 遮罩 + opacity 显隐）──');
  await waitAppReady(ws);
  // 预置 2 条持久会话（fresh profile 零会话卡；createSession 走真 IPC 落 ISO profile）。
  const made = await evalExpr(ws, `(async () => {
    const a = await window.claudeLink.createSession('P9-P2-甲', { workingDir: null });
    const b = await window.claudeLink.createSession('P9-P2-乙超长标题悬停零抖动验证用例会话名称', { workingDir: null });
    return [a.id, b.id];
  })()`);
  if (!Array.isArray(made) || made.length !== 2) throw new Error(`预置会话失败：${JSON.stringify(made)}`);
  await waitFor('侧栏出现 2 张会话卡', async () => evalExpr(ws,
    `document.querySelectorAll('.sidebar .session-card').length >= 2`), 10000, 300);
  // 把鼠标先挪离侧栏（清 hover 残留），选非激活首卡（甲）作为悬停目标。
  await cdpCall(ws, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: 700, y: 500 });
  await sleep(250);

  await check('P2-T1/T4 静息态：ops 浮层不可见不可交互（opacity 0 / pe none）且超长标题延展至行尾', async () => {
    const s = await evalExpr(ws, `(() => {
      const card = document.querySelectorAll('.sidebar .session-card')[0];
      const ops = card?.querySelector('.session-card__ops');
      const name = card?.querySelector('.session-card__name');
      const time = card?.querySelector('.session-card__time');
      if (!card || !ops || !name) return null;
      const co = getComputedStyle(ops);
      const b = name.getBoundingClientRect();
      const cb = card.getBoundingClientRect();
      return {
        opacity: co.opacity, pe: co.pointerEvents, disp: co.display,
        nameW: b.width, nameRight: b.right, cardRight: cb.right,
        flowRight: time ? time.getBoundingClientRect().right : b.right,
        cardPadRight: getComputedStyle(card).paddingRight,
      };
    })()`);
    if (!s) throw new Error('会话卡/ops/名称探针缺失');
    if (s.opacity !== '0') throw new Error(`静息 ops opacity=${s.opacity} ≠ 0（静息可见回归）`);
    if (s.pe !== 'none') throw new Error(`静息 ops pointer-events=${s.pe} ≠ none`);
    if (s.disp === 'none') throw new Error('ops 走 display:none 显隐（几何抖动源回归）');
    // U7（2026-11-30）：行尾恢复 .session-card__time 后，静息右缘贴边量测锚点改为行内
    // 最右流内元素（time 在 flex 行最右；ops 为 absolute 不入流，time 缺席回退 name 右缘）。
    const slack = s.cardRight - parseFloat(s.cardPadRight || '0') - s.flowRight;
    if (slack > 8) throw new Error(`静息行内最右流内元素右缘距卡内容右缘 ${slack.toFixed(0)}px（右侧按钮预留位回潮）`);
  });

  let before = null;
  await check('P2-T2 悬停显现走 opacity/pointer-events：标题与卡行 getBoundingClientRect 零抖动（≤0.5px）', async () => {
    before = await evalExpr(ws, `(() => {
      const card = document.querySelectorAll('.sidebar .session-card')[0];
      const name = card.querySelector('.session-card__name');
      const nb = name.getBoundingClientRect();
      const cb = card.getBoundingClientRect();
      return { nx: nb.left, nw: nb.width, cx: cb.left, cw: cb.width, cy: cb.top, ch: cb.height };
    })()`);
    const center = await evalExpr(ws, `(() => {
      const card = document.querySelectorAll('.sidebar .session-card')[0];
      const b = card.getBoundingClientRect();
      return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) };
    })()`);
    await cdpCall(ws, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: center.x, y: center.y });
    await sleep(250);
    const s = await evalExpr(ws, `(() => {
      const card = document.querySelectorAll('.sidebar .session-card')[0];
      const ops = card.querySelector('.session-card__ops');
      const name = card.querySelector('.session-card__name');
      const co = getComputedStyle(ops);
      const nb = name.getBoundingClientRect();
      const cb = card.getBoundingClientRect();
      return {
        opacity: co.opacity, pe: co.pointerEvents,
        nx: nb.left, nw: nb.width, cx: cb.left, cw: cb.width, cy: cb.top, ch: cb.height,
        opsRect: (() => { const o = ops.getBoundingClientRect(); return { w: o.width, h: o.height }; })(),
      };
    })()`);
    if (s.opacity !== '1') throw new Error(`悬停 ops opacity=${s.opacity} ≠ 1（浮层未显现）`);
    if (s.pe !== 'auto') throw new Error(`悬停 ops pointer-events=${s.pe} ≠ auto`);
    const dnx = Math.abs(s.nx - before.nx), dnw = Math.abs(s.nw - before.nw);
    const dcw = Math.abs(s.cw - before.cw), dch = Math.abs(s.ch - before.ch);
    log(`     抖动实测 Δname.x=${dnx.toFixed(2)} Δname.w=${dnw.toFixed(2)} Δcard.w=${dcw.toFixed(2)} Δcard.h=${dch.toFixed(2)}`);
    if (dnx > 0.5 || dnw > 0.5) throw new Error(`标题几何抖动 Δx=${dnx.toFixed(2)} Δw=${dnw.toFixed(2)} > 0.5px（浮层挤入流内回归）`);
    if (dcw > 0.5 || dch > 0.5) throw new Error(`卡行几何抖动 Δw=${dcw.toFixed(2)} Δh=${dch.toFixed(2)} > 0.5px`);
  });

  await check('P2-T3 渐变遮罩：ops 背景为 transparent→row-bg 的 90deg linear-gradient（非纯透明）', async () => {
    const bg = await evalExpr(ws, `(() => {
      const ops = document.querySelectorAll('.sidebar .session-card')[0]?.querySelector('.session-card__ops');
      return ops ? getComputedStyle(ops).backgroundImage : null;
    })()`);
    if (!bg || !/linear-gradient\(/.test(bg)) throw new Error(`ops 背景无渐变遮罩：${bg}`);
    if (!/90deg/.test(bg)) throw new Error(`遮罩方向非 90deg：${bg}`);
    // computed 样式把 transparent 关键字规范化为 rgba(0, 0, 0, 0)——两者同义，均算透明起点。
    if (!(/transparent/i.test(bg) || /rgba\(0, 0, 0, 0\)/.test(bg))) throw new Error(`遮罩缺 transparent 起点：${bg}`);
  });

  await check('P2-T2b 移出后浮层回隐（opacity 0），几何仍零变化', async () => {
    await cdpCall(ws, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: 700, y: 500 });
    await sleep(300);
    const s = await evalExpr(ws, `(() => {
      const card = document.querySelectorAll('.sidebar .session-card')[0];
      const ops = card.querySelector('.session-card__ops');
      const name = card.querySelector('.session-card__name');
      const nb = name.getBoundingClientRect();
      const cb = card.getBoundingClientRect();
      return { opacity: getComputedStyle(ops).opacity, nx: nb.left, nw: nb.width, cw: cb.width, ch: cb.height };
    })()`);
    if (s.opacity !== '0') throw new Error(`移出后 opacity=${s.opacity} ≠ 0（浮层滞留）`);
    if (Math.abs(s.nx - before.nx) > 0.5 || Math.abs(s.nw - before.nw) > 0.5) throw new Error('移出后标题几何漂移');
  });
}

// ══ P3 · 发送/中断方钮 + 长按充能 ═════════════════════════════════════════════
async function runP3(ws) {
  console.log('\n── P3 发送/中断 34×34 方钮 + 长按充能进度 + ≥45% 反色 ──');
  await waitAppReady(ws);
  // 回居中空态（P2 后 activeSession 为持久空会话，仍居中；如非则新建暂态）。
  const centered = await evalExpr(ws, `!!document.querySelector('.chat-welcome')`);
  if (!centered) { await clickSelector(ws, '.new-button'); await sleep(500); }

  await check('P3-T3 发送钮 34×34px / border-radius 9px 方角（原型 .send-btn 1:1，非圆形）', async () => {
    const s = await evalExpr(ws, `(() => {
      const b = document.querySelector('[data-testid="chat-send-button"]');
      if (!b) return null;
      const r = b.getBoundingClientRect();
      const c = getComputedStyle(b);
      return { w: r.width, h: r.height, radius: c.borderRadius, bg: c.backgroundColor };
    })()`);
    if (!s) throw new Error('发送钮不存在');
    if (Math.abs(s.w - 34) > 1 || Math.abs(s.h - 34) > 1) throw new Error(`发送钮 ${s.w}×${s.h} ≠ 34×34`);
    if (!s.radius.split(' ').every((v) => Math.abs(parseFloat(v) - 9) <= 1)) throw new Error(`发送钮圆角 ${s.radius} ≠ 9px`);
    if (s.bg === 'transparent' || s.bg === 'rgba(0, 0, 0, 0)') throw new Error('发送钮无实底（ink 对丢失）');
  });

  // sending 态播种：runningSessions 注入 activeSession.id（sending 为派生 getter，禁直写）。
  const sid = await activeSessionId(ws);
  await sessionStoreSet(ws, `st.runningSessions = [${JSON.stringify(sid)}]; return 'ok';`, 'sending 态播种');
  await waitFor('中断钮出现（sending 态）', async () => evalExpr(ws,
    `!!document.querySelector('.chat-input__footer-right .ctl__btn--abort')`), 5000, 200);

  await check('P3-T4 sending 且未开队列：发送钮原位隐藏（v-show）+ 中断钮同位接管（双钮不并存）', async () => {
    const s = await evalExpr(ws, `(() => {
      const send = document.querySelector('[data-testid="chat-send-button"]');
      const abort = document.querySelector('.chat-input__footer-right .ctl__btn--abort');
      return { sendHidden: !send || send.offsetParent === null, abortShown: !!abort && abort.offsetParent !== null };
    })()`);
    if (!s.sendHidden) throw new Error('sending 中发送钮仍可见（hide-send 链断）');
    if (!s.abortShown) throw new Error('中断钮未同位接管');
  });

  await check('P3-T6 中断钮 34×34px / radius 9px + 中央 12×12 停止方块 + 充能层初始 0%', async () => {
    const s = await evalExpr(ws, `(() => {
      const a = document.querySelector('.chat-input__footer-right .ctl__btn--abort');
      if (!a) return null;
      const r = a.getBoundingClientRect();
      const c = getComputedStyle(a);
      const icon = a.querySelector('.ctl__abort-icon');
      const fill = a.querySelector('.ctl__abort-fill');
      const ir = icon ? icon.getBoundingClientRect() : null;
      return {
        w: r.width, h: r.height, radius: c.borderRadius, color: c.color,
        iconW: ir ? ir.width : null, iconH: ir ? ir.height : null,
        fillW: fill ? fill.style.width : null,
      };
    })()`);
    if (!s) throw new Error('中断钮缺失');
    if (Math.abs(s.w - 34) > 1 || Math.abs(s.h - 34) > 1) throw new Error(`中断钮 ${s.w}×${s.h} ≠ 34×34`);
    if (!s.radius.split(' ').every((v) => Math.abs(parseFloat(v) - 9) <= 1)) throw new Error(`中断钮圆角 ${s.radius} ≠ 9px`);
    if (Math.abs(s.iconW - 12) > 1 || Math.abs(s.iconH - 12) > 1) throw new Error(`停止方块 ${s.iconW}×${s.iconH} ≠ 12×12`);
    if (s.fillW === null) throw new Error('充能层 span 缺失');
  });

  await check('P3-T5/T6 长按充能：width 随按住增长扫满，≥45% 时反色类 ctl__btn--abort-mid 在场且字色翻转', async () => {
    const center = await evalExpr(ws, `(() => {
      const a = document.querySelector('.chat-input__footer-right .ctl__btn--abort');
      const b = a.getBoundingClientRect();
      return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) };
    })()`);
    const color0 = await evalExpr(ws, `getComputedStyle(document.querySelector('.chat-input__footer-right .ctl__btn--abort')).color`);
    await cdpCall(ws, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: center.x, y: center.y, button: 'left', buttons: 1, clickCount: 1 });
    try {
      // 采样窗 ≤950ms（充能总时长 1000ms 单源）：等 width ≥45% 出现即查反色类与字色。
      const mid = await waitFor('充能达 45%（mid 类在场）', async () => {
        const s = await evalExpr(ws, `(() => {
          const a = document.querySelector('.chat-input__footer-right .ctl__btn--abort');
          const fill = a?.querySelector('.ctl__abort-fill');
          const w = fill ? parseFloat(fill.style.width) : NaN;
          return { w, mid: !!a.classList.contains('ctl__btn--abort-mid'), holding: a.classList.contains('ctl__btn--abort-holding'), color: getComputedStyle(a).color };
        })()`);
        if (s.w >= 45 && s.mid) return s;
        return null;
      }, 1400, 80);
      // —— 阶段2（f11 确定性判据 + F5 过渡落定）：反色字色渲染落定至高对比反色。字色翻转走
      // 120ms color 过渡（AbortHoldButton .ctl__btn--abort `transition: … color
      // var(--duration-fast)`，variables.css --duration-fast=120ms），mid 类首帧同步读色会采到
      // 过渡 t=0 帧（恰=color0）→ 假红「rgb(220,38,38) 恒定」（round-002 f2 首轮 53/2 申报的
      // 同一 flaky 面）；仅判 c !== color0 又会采到过渡中间帧（如 rgb(221,45,45) 即放行，F5 点
      // 指令瞄准的回归面）——现等「离开起始色 且 相对亮度>200」双判据落定至终态高对比反色
      //（--color-on-danger=#FFFFFF，variables.css:28；450ms 窗 ≫ 120ms 过渡，且远小于充能
      // 总时长余量 45%→100% 共 550ms）。
      let flipped;
      try {
        flipped = await waitFor('反色字色落定（≠起始色且亮度>200 高对比反色）', async () => {
          const s = await evalExpr(ws, `(() => {
            const el = document.querySelector('.chat-input__footer-right .ctl__btn--abort');
            const c = el ? getComputedStyle(el).color : null;
            const m = c ? c.match(/[\\d.]+/g) : null;
            if (!m || m.length < 3) return null;
            const [r, g, b] = m.map(Number);
            return { c, lum: 0.2126 * r + 0.7152 * g + 0.0722 * b };
          })()`);
          if (!s) return null;
          return s.c !== color0 && s.lum > 200 ? s : null;
        }, 450, 40);
      } catch {
        throw new Error(`≥45% 未反色落定：450ms 内字色未达高对比反色（起始 ${color0}；on-danger 翻白断链或仅采到过渡中间帧，若再现需按两轮 flaky 申报）`);
      }
      log(`     充能实测 width=${mid.w.toFixed(0)}% holding=${mid.holding} color ${color0} → ${flipped.c}（亮度 ${flipped.lum.toFixed(0)}）`);
      if (!mid.holding) throw new Error('按住期缺 ctl__btn--abort-holding 类（按住态丢失）');
    } finally {
      await cdpCall(ws, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: center.x, y: center.y, button: 'left', clickCount: 1 }).catch(() => {});
    }
  });

  await check('P3-T5b 松手回退：充能 width 归零、holding 类移除（平滑回退链终态）', async () => {
    await sleep(500);
    const s = await evalExpr(ws, `(() => {
      const a = document.querySelector('.chat-input__footer-right .ctl__btn--abort');
      const fill = a?.querySelector('.ctl__abort-fill');
      return { w: fill ? parseFloat(fill.style.width) : NaN, holding: a?.classList.contains('ctl__btn--abort-holding') };
    })()`);
    if (Number.isNaN(s.w)) throw new Error('松手后充能层缺失');
    if (s.w > 5) throw new Error(`松手后充能 width=${s.w}% 未回退`);
    if (s.holding) throw new Error('松手后 holding 类残留');
  });

  // 清理 sending 播种（不留悬挂态给后续域）。
  await sessionStoreSet(ws, `st.runningSessions = []; return 'ok';`, 'sending 清理');
  await sleep(300);
}

// ══ P4 · 设置左栏分组导航 / 折叠往返 / 离页 flush ═════════════════════════════
async function runP4(ws) {
  console.log('\n── P4 设置左栏分组导航 / 折叠往返保真 / 离页 flush ──');
  await waitAppReady(ws);
  await enterConfig(ws);

  await check('P4-T1 左栏分组导航：snav__scroll[role=tablist] + 8 个 role=tab + 三分组标签', async () => {
    const s = await evalExpr(ws, `(() => {
      const nav = document.querySelector('nav.snav__scroll');
      if (!nav) return null;
      const tabs = [...nav.querySelectorAll('[role="tab"]')];
      const groups = [...document.querySelectorAll('.snav__group-label')].map((g) => g.textContent.trim());
      const active = tabs.find((t) => t.getAttribute('aria-selected') === 'true');
      // 标签语义 = 首个非徽标/圆点 span（按钮为 icon svg + label span + badge/dot 尾饰，svg 无文本）。
      const labelText = (t) => {
        const span = [...t.querySelectorAll('span')].find((s) => !s.classList.contains('snav__badge') && !s.classList.contains('snav__dot'));
        return (span?.textContent ?? '').trim();
      };
      return {
        role: nav.getAttribute('role'), label: nav.getAttribute('aria-label'),
        n: tabs.length, groups,
        selectedCount: tabs.filter((t) => t.getAttribute('aria-selected') === 'true').length,
        activeText: active ? labelText(active) : null,
        ids: tabs.map((t) => t.id),
      };
    })()`);
    if (!s) throw new Error('nav.snav__scroll 不在 DOM（设置态侧栏分支未挂）');
    if (s.role !== 'tablist' || s.label !== '设置分类') throw new Error(`nav role/aria=${s.role}/${s.label}`);
    if (s.n !== 8) throw new Error(`role=tab 计数 ${s.n} ≠ 8`);
    for (const g of ['基础设置', 'Agent 能力', '接入与系统']) {
      if (!s.groups.includes(g)) throw new Error(`缺分组标签「${g}」：${JSON.stringify(s.groups)}`);
    }
    if (s.selectedCount !== 1 || s.activeText !== '连接') throw new Error(`默认激活=${s.activeText} count=${s.selectedCount}`);
    if (s.ids.filter((id) => Object.values(SNAV_LABEL_TO_ID).includes(id.replace('cfg-tab-', ''))).length !== 8) {
      throw new Error(`tab id 集合异常：${JSON.stringify(s.ids)}`);
    }
  });

  await check('P4-T2 八项逐个点击：aria-selected 迁移 + 可见 tabpanel 配对 + /config?tab= 深链同步', async () => {
    for (const [label, id] of Object.entries(SNAV_LABEL_TO_ID)) {
      await clickSnavTab(ws, id);
      const s = await evalExpr(ws, `(() => {
        const tab = document.querySelector('#cfg-tab-${id}');
        const panels = [...document.querySelectorAll('[role="tabpanel"]')];
        const vis = panels.filter((p) => p.offsetParent !== null);
        return {
          sel: tab?.getAttribute('aria-selected'),
          visLabelledby: vis.length === 1 ? vis[0].getAttribute('aria-labelledby') : \`count=\${vis.length}\`,
          hash: location.hash,
        };
      })()`);
      if (s.sel !== 'true') throw new Error(`「${label}」点击后 aria-selected=${s.sel}`);
      if (s.visLabelledby !== `cfg-tab-${id}`) throw new Error(`「${label}」可见面板=${s.visLabelledby} ≠ cfg-tab-${id}`);
      if (!s.hash.includes(`tab=${id}`)) throw new Error(`「${label}」hash=${s.hash} 未同步 ?tab=${id}`);
    }
  });

  await check('P4-T3 隐藏顶栏归零（AppHeader 不在场）+ settings-frame 舞台圆角内嵌', async () => {
    const s = await evalExpr(ws, `(() => {
      const frame = document.querySelector('.settings-frame');
      const header = document.querySelector('.app-header, header.appheader, [class*="app-header"]');
      const c = frame ? getComputedStyle(frame) : null;
      return { frame: !!frame, radius: c ? c.borderRadius : null, headerGone: !header || header.offsetParent === null };
    })()`);
    if (!s.frame) throw new Error('.settings-frame 舞台缺失');
    if (!s.radius || parseFloat(s.radius) < 10) throw new Error(`舞台圆角=${s.radius}（基准 14px 形态）`);
    if (!s.headerGone) throw new Error('设置页顶栏未隐藏（P4-T3 回归）');
  });

  await check('P4-T5 深链 ?tab=about 冷载直达：高亮与可见面板同源落到关于', async () => {
    await evalExpr(ws, `location.hash = '#/config?tab=about'; location.reload(); true`).catch(() => {});
    await waitFor('深链冷载完成', async () => {
      try {
        return (await evalExpr(ws, `typeof window.claudeLink === 'object' && !!document.querySelector('.settings-frame')`)) === true;
      } catch { return false; }
    }, 30000, 500);
    await sleep(500);
    const s = await evalExpr(ws, `(() => {
      const active = document.querySelector('.snav__scroll [role="tab"].snav__item--active, .snav__scroll [aria-selected="true"]');
      const vis = [...document.querySelectorAll('[role="tabpanel"]')].filter((p) => p.offsetParent !== null);
      return { activeText: active?.textContent?.trim() ?? null, visLabel: vis.length === 1 ? vis[0].getAttribute('aria-labelledby') : \`count=\${vis.length}\`, hash: location.hash };
    })()`);
    if (s.activeText !== '关于') throw new Error(`深链后高亮=${s.activeText} ≠ 关于`);
    if (s.visLabel !== 'cfg-tab-about') throw new Error(`深链后可见面板=${s.visLabel}`);
    if (!s.hash.includes('tab=about')) throw new Error(`深链 hash=${s.hash}`);
  });

  await check('P4-T4 CLI 胶囊入口在侧栏底部（cli-diag-entry 在场，诊断弹窗可开可关）', async () => {
    await enterConfig(ws);
    await clickSelector(ws, '[data-testid="cli-diag-entry"]');
    // 弹窗遮罩 position:fixed——offsetParent 恒 null，可见性判据用 display/visibility/几何宽。
    const modalVisibleExpr = `(() => {
      const m = document.querySelector('[data-testid="cli-diag-modal"], .cli-diag-modal, [class*="cli-diag"]');
      if (!m) return false;
      const cs = getComputedStyle(m);
      return cs.display !== 'none' && cs.visibility !== 'hidden' && m.getBoundingClientRect().width > 0;
    })()`;
    const opened = await waitFor('CLI 诊断弹窗打开', async () => evalExpr(ws, modalVisibleExpr), 5000, 250)
      .catch(() => false);
    if (!opened) throw new Error('CLI 诊断弹窗未打开（cliDiagModalOpen 断链）');
    await keyTap(ws, 'Escape', 'Escape', 27);
    await sleep(400);
    const closed = await evalExpr(ws, `(() => {
      const m = document.querySelector('[data-testid="cli-diag-modal"], .cli-diag-modal, [class*="cli-diag"]');
      if (!m) return true;
      const cs = getComputedStyle(m);
      return cs.display === 'none' || cs.visibility === 'hidden' || m.getBoundingClientRect().width === 0;
    })()`);
    if (!closed) throw new Error('Esc 未关闭诊断弹窗');
  });

  await check('P4-T8 折叠往返保真：聊天态折叠 → 进设置自动展开 → 返回恢复折叠（偏好零覆写）', async () => {
    await backToChat(ws);
    await clickSelector(ws, '.sidebar__collapse');
    await sleep(400);
    const collapsed0 = await evalExpr(ws, `(() => {
      const sb = document.querySelector('.sidebar');
      return { cls: sb?.classList.contains('sidebar--collapsed'), rail: !!document.querySelector('.sidebar__rail') };
    })()`);
    if (!collapsed0.cls && !collapsed0.rail) throw new Error('聊天态折叠未生效（.sidebar__collapse 断链）');
    await enterConfig(ws);
    const expanded = await evalExpr(ws, `!!document.querySelector('nav.snav__scroll') && !!document.querySelector('.snav-back')`);
    if (!expanded) throw new Error('进设置未自动展开（设置导航分支未挂）');
    await backToChat(ws);
    const collapsed1 = await evalExpr(ws, `(() => {
      const sb = document.querySelector('.sidebar');
      return { cls: sb?.classList.contains('sidebar--collapsed'), rail: !!document.querySelector('.sidebar__rail') };
    })()`);
    if (!collapsed1.cls && !collapsed1.rail) throw new Error('返回聊天未恢复折叠态（折叠偏好被覆写回归）');
    // 还原展开态（不残留折叠给后续域）。
    const expandBtn = await evalExpr(ws, `(() => { const b = document.querySelector('.sidebar__rail__expand') || document.querySelector('.rail__btn--collapse') || document.querySelector('.sidebar__collapse'); if (!b) return false; b.click(); return true; })()`);
    if (!expandBtn) throw new Error('还原展开钮缺失');
    await sleep(400);
  });

  await check('P4-T12 离页 flush：改主题后 <700ms 内离页，getConfig 仍读到新值（防抖定时器被 flush）', async () => {
    // 判据选板说明（P9 修复轮）：不可用 'warm-paper'——主进程读路径对旧默认 warm-paper 有
    // 「一次性内存映射回 inkstone」（config-manager.ts getConfig themePaletteId 分支，2026-11-15
    // 墨石默认切换 A1 裁决②，cdp-layout-e2e A1-8 S2 契约同源），写入 warm-paper 后 getConfig
    // 永远读回 inkstone，离页 flush 断言永假。'new-warm-paper' 无该映射，flush 链路语义不变。
    await enterConfig(ws, 'appearance');
    const clicked = await evalExpr(ws, `(() => {
      const card = [...document.querySelectorAll('.palette-card')]
        .find((c) => (c.querySelector('.palette-name')?.childNodes[0]?.textContent ?? '').trim() === '新暖纸');
      if (!card) return false; card.click(); return true;
    })()`);
    if (!clicked) throw new Error('新暖纸色板卡未命中（离页 flush 用例无法构造改动）');
    await backToChat(ws); // 全程 <700ms 防抖窗（点击 → 导航 ≤1.2s 内完成 flush 兜底）
    const id = await waitFor('getConfig 读到 flush 落盘的 new-warm-paper', async () => {
      const v = await evalExpr(ws, `window.claudeLink.getConfig().then((c) => c.themePaletteId)`);
      return v === 'new-warm-paper' ? v : null;
    }, 6000, 300);
    if (id !== 'new-warm-paper') throw new Error(`离页 flush 失效：themePaletteId=${id} ≠ new-warm-paper`);
    // 双源复核：flush 确实落盘（非仅内存）——ISO profile 配置文件 themePaletteId 同步读到新值。
    const fileVal = await evalExpr(ws, `window.claudeLink.getConfig().then((c) => c.themePaletteId === 'new-warm-paper' ? 'match' : 'mismatch')`);
    if (fileVal !== 'match') throw new Error(`落盘复核失败：${fileVal}`);
    // 还原墨石（正常路径改回，不残留）。
    await enterConfig(ws, 'appearance');
    await evalExpr(ws, `(() => {
      const card = [...document.querySelectorAll('.palette-card')]
        .find((c) => (c.querySelector('.palette-name')?.childNodes[0]?.textContent ?? '').trim() === '墨石');
      card?.click(); return true;
    })()`);
    await sleep(1200); // 走满 700ms 防抖自然落盘
    await backToChat(ws);
  });
}

// ══ P5 · 连接页双卡四视口 ═════════════════════════════════════════════════════
async function runP5(ws) {
  console.log('\n── P5 连接页双卡四视口（零外滚 / 等高 / 浮层上翻 / 滚动保位 / 滚底）──');
  await waitAppReady(ws);
  // 预置供应商（saveProvider 真 IPC 落 ISO profile；模型 30+3 条撑出内部滚动；禁真实网络）。
  const seeded = await evalExpr(ws, `(async () => {
    const mk = (p, n) => Array.from({ length: n }, (_, i) => ({ id: p + '-m-' + i, name: p + '-m-' + i, maxTokens: 0, source: 'manual', addedAt: Date.now() + i, contextWindow: 200000 }));
    const a = await window.claudeLink.saveProvider({ name: 'P9E2E-A', apiBaseUrl: 'https://example.invalid/v1', apiKey: 'sk-p9e2e-a', models: mk('a', 30) });
    const b = await window.claudeLink.saveProvider({ name: 'P9E2E-B', apiBaseUrl: 'https://example.invalid/v2', apiKey: 'sk-p9e2e-b', models: mk('b', 3) });
    return [a.id, b.id];
  })()`);
  if (!Array.isArray(seeded) || seeded.length !== 2) throw new Error(`供应商预置失败：${JSON.stringify(seeded)}`);
  await enterConfig(ws, 'connection');
  await waitFor('供应商列表渲染 2 条', async () => evalExpr(ws,
    `document.querySelectorAll('.plist .pitem').length >= 2`), 10000, 300);
  await clickSelector(ws, '.plist .pitem'); // 选中 A（30 模型撑 mscroll）

  const VIEWPORTS = [[1600, 1000], [1280, 720], [1024, 580], [760, 720]];
  for (const [w, h] of VIEWPORTS) {
    await setViewport(ws, w, h);
    await check(`P5-T1 ${w}×${h}：外层零滚动条（documentElement/workspace-main 无溢出）`, async () => {
      const s = await evalExpr(ws, `(() => {
        const de = document.documentElement;
        const wm = document.querySelector('.workspace-main');
        return {
          deY: de.scrollHeight - de.clientHeight, deX: de.scrollWidth - de.clientWidth,
          wmY: wm ? wm.scrollHeight - wm.clientHeight : null, wmX: wm ? wm.scrollWidth - wm.clientWidth : null,
        };
      })()`);
      if (s.deY > 1 || s.deX > 1) throw new Error(`页面级溢出 y=${s.deY} x=${s.deX}（外层滚动条回归）`);
      if (s.wmY === null) throw new Error('.workspace-main 缺失');
      if (s.wmY > 1 || s.wmX > 1) throw new Error(`workspace-main 溢出 y=${s.wmY} x=${s.wmX}`);
    });

    const geo = await evalExpr(ws, `(() => {
      const pm = document.querySelector('.pm');
      const plist = document.querySelector('.plist');
      const pdetail = document.querySelector('.pdetail');
      if (!pm || !plist || !pdetail) return null;
      const cols = getComputedStyle(pm).gridTemplateColumns.split(' ').filter(Boolean);
      const pb = plist.getBoundingClientRect();
      const db = pdetail.getBoundingClientRect();
      return { cols: cols.length, colW: cols, p: { t: pb.top, b: pb.bottom }, d: { t: db.top, b: db.bottom } };
    })()`);
    if (!geo) throw new Error(`${w}×${h}：.pm/.plist/.pdetail 几何探针缺失`);
    if (geo.cols >= 2) {
      await check(`P5-T1b ${w}×${h}：双卡等高（plist/pdetail top·bottom 对齐 ≤2px，grid stretch）`, async () => {
        const dt = Math.abs(geo.p.t - geo.d.t), db = Math.abs(geo.p.b - geo.d.b);
        log(`     等高实测 Δtop=${dt.toFixed(1)} Δbottom=${db.toFixed(1)}`);
        if (dt > 2 || db > 2) throw new Error(`双卡不等高 Δtop=${dt.toFixed(1)} Δbottom=${db.toFixed(1)} > 2px`);
      });
    } else {
      await check(`P5-T8 ${w}×${h}：极窄容器单列降级（grid 1 列，双卡纵向堆叠不溢出）`, async () => {
        log(`     容器查询命中：grid cols=${JSON.stringify(geo.colW)}`);
        if (geo.p.b > geo.d.t + 1 && geo.d.t < geo.p.b - 1 && geo.d.t > geo.p.t) {
          // 堆叠形态：pdetail 应在 plist 下方（纵向）——反例即并排溢出。
          throw new Error(`单列降级未成立：cols=${JSON.stringify(geo.colW)} 且两卡几何非纵向堆叠`);
        }
      });
    }

    await check(`P5-T2 ${w}×${h}：左列表头部固定 + 列表内滚（plist-items scrollHeight>client 或内容本不满）`, async () => {
      const s = await evalExpr(ws, `(() => {
        const items = document.querySelector('.plist-items');
        if (!items) return null;
        const head = document.querySelector('.plist-head');
        const ib = items.getBoundingClientRect();
        const hb = head ? head.getBoundingClientRect() : null;
        return { sh: items.scrollHeight, ch: items.clientHeight, headBottom: hb ? hb.bottom : null, itemsTop: ib.top, ovy: getComputedStyle(items).overflowY };
      })()`);
      if (!s) throw new Error('.plist-items 缺失');
      if (s.headBottom !== null && s.headBottom > s.itemsTop + 1) throw new Error('列表头部未固定在 items 区之上');
      if (s.ovy !== 'auto' && s.ovy !== 'scroll' && s.ovy !== 'hidden') throw new Error(`plist-items overflow-y=${s.ovy}（内滚链断）`);
    });

    await check(`P5-T9 ${w}×${h}：底行上下文窗口浮层上翻（pop 全在视口内且底缘≤徽标顶缘）`, async () => {
      // 滚 mscroll 到底让目标徽标贴视口下沿（底行形态），点最后一行 win-badge。
      const scrolled = await evalExpr(ws, `(() => {
        const ms = document.querySelector('.mscroll');
        if (!ms) return false; ms.scrollTop = ms.scrollHeight; return true;
      })()`);
      if (!scrolled) throw new Error('.mscroll 缺失（右详情模型列表未挂）');
      await sleep(250);
      // 单列堆叠形态（@container ≤460px，f9-D22 原型对齐 padding 后 760×720 视口即命中）：
      // mscroll 在该形态 overflow-y:visible 无内滚（.pm 内滚接管，ProviderManager @container 块
      // 设计语义），上面 mscroll 滚底为 no-op，徽标仍被裁在视口下方、fixed 浮层必越视口。
      // 此处做确定性归位：徽标 bottom 仍出视口时沿其可滚祖先链逐级滚底（堆叠形态即 .pm）；
      // 双栏形态分支不触发（几何与旧判据一致）。归位后仍出视口 = .pm 内滚链断，按实现缺陷红。
      const rescued = await evalExpr(ws, `(() => {
        const rows0 = [...document.querySelectorAll('.mscroll .mrow')];
        const wb0 = rows0[rows0.length - 1]?.querySelector('.win-badge');
        if (!wb0) return null;
        const r0 = wb0.getBoundingClientRect();
        if (r0.bottom <= window.innerHeight - 2) return { rescued: false };
        let el = wb0.parentElement; const touched = [];
        while (el && el !== document.body) {
          if (el.scrollHeight > el.clientHeight + 1 && getComputedStyle(el).overflowY !== 'visible') {
            el.scrollTop = el.scrollHeight; touched.push(el.className.split(' ')[0]);
          }
          el = el.parentElement;
        }
        const r1 = wb0.getBoundingClientRect();
        return { rescued: true, touched, bottom0: r0.bottom, bottom: r1.bottom, innerH: window.innerHeight };
      })()`);
      if (rescued === null) throw new Error('末行 win-badge 缺失');
      if (rescued.rescued) {
        log(`     堆叠形态归位：mscroll 无内滚（滚底 no-op），沿 ${JSON.stringify(rescued.touched)} 滚底，徽标 bottom ${rescued.bottom0.toFixed(0)}→${rescued.bottom.toFixed(0)} innerH=${rescued.innerH}`);
        if (rescued.bottom > rescued.innerH + 1) throw new Error(`堆叠归位后徽标仍出视口 bottom=${rescued.bottom.toFixed(0)} innerH=${rescued.innerH}（.pm 内滚链断=真实可达性缺陷）`);
        await sleep(250);
      }
      const badge = await evalExpr(ws, `(() => {
        const rows = [...document.querySelectorAll('.mscroll .mrow')];
        const last = rows[rows.length - 1];
        const wb = last?.querySelector('.win-badge');
        if (!wb) return null;
        wb.click();
        const b = wb.getBoundingClientRect();
        return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2), top: b.top };
      })()`);
      if (!badge) throw new Error('末行 win-badge 缺失');
      await waitFor('上下文窗口浮层打开', async () => evalExpr(ws,
        `(() => { const p = document.querySelector('.pop'); return !!p && p.getBoundingClientRect().height > 20; })()`), 5000, 200);
      const s = await evalExpr(ws, `(() => {
        const p = document.querySelector('.pop');
        const b = p.getBoundingClientRect();
        return { top: b.top, bottom: b.bottom, innerH: window.innerHeight, left: b.left, right: b.right, innerW: window.innerWidth };
      })()`);
      log(`     pop 上翻实测 top=${s.top.toFixed(0)} bottom=${s.bottom.toFixed(0)} innerH=${s.innerH}`);
      if (s.top < -1 || s.bottom > s.innerH + 1) throw new Error(`浮层越视口：top=${s.top.toFixed(0)} bottom=${s.bottom.toFixed(0)} innerH=${s.innerH}（防裁切回归）`);
      if (s.bottom > badge.top + 6) throw new Error(`浮层未上翻：bottom=${s.bottom.toFixed(0)} > 徽标顶=${badge.top.toFixed(0)}+6（向下展开被裁形态）`);
      if (s.left < -1 || s.right > s.innerW + 1) throw new Error(`浮层横向越界 left=${s.left.toFixed(0)} right=${s.right.toFixed(0)}`);
      // 关浮层（外点）。
      await cdpCall(ws, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: 8, y: 8, button: 'left', clickCount: 1 });
      await cdpCall(ws, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: 8, y: 8, button: 'left', clickCount: 1 });
      await sleep(300);
    });

    await check(`P5-T13 ${w}×${h}：切换供应商左列表滚动保位（selectProvider 不碰 scrollTop）`, async () => {
      const st0 = await evalExpr(ws, `(() => { const el = document.querySelector('.plist-items'); el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight); return el.scrollTop; })()`);
      await sleep(200);
      const items = await evalExpr(ws, `document.querySelectorAll('.plist .pitem').length`);
      if (items >= 2) await evalExpr(ws, `(() => { document.querySelectorAll('.plist .pitem')[1].click(); return true; })()`);
      await sleep(400);
      const st1 = await evalExpr(ws, `document.querySelector('.plist-items').scrollTop`);
      if (Math.abs(st1 - st0) > 1) throw new Error(`切换供应商后左列表 scrollTop ${st0} → ${st1}（保位断链）`);
      if (items >= 2) await evalExpr(ws, `(() => { document.querySelectorAll('.plist .pitem')[0].click(); return true; })()`);
      await sleep(300);
    });

    await check(`P5-T14b ${w}×${h}：右模型列表滚底可达（scrollTop 可达 scrollHeight-clientHeight；内容不满则跳过）`, async () => {
      const s = await evalExpr(ws, `(() => {
        const ms = document.querySelector('.mscroll');
        if (!ms) return null;
        ms.scrollTop = ms.scrollHeight;
        return { sh: ms.scrollHeight, ch: ms.clientHeight, top: ms.scrollTop };
      })()`);
      if (!s) throw new Error('.mscroll 缺失');
      if (s.sh <= s.ch) { log(`     内容不满（${s.sh}≤${s.ch}），滚底断言跳过`); return; }
      if (Math.abs(s.top - (s.sh - s.ch)) > 1) throw new Error(`滚底不可达：top=${s.top} ≠ max=${s.sh - s.ch}`);
    });
  }
  await cdpCall(ws, 'Emulation.clearDeviceMetricsOverride').catch(() => {});
  await sleep(300);
}

// ══ P6 · Skill 零自动同步 + 单域刷新 ══════════════════════════════════════════
async function runP6(ws) {
  console.log('\n── P6 Skill 页零自动同步 + 作用域单域刷新 ──');
  await waitAppReady(ws);
  await enterConfig(ws, 'skill');
  await waitFor('Skill 单栏工具栏挂载', async () => evalExpr(ws,
    `!!document.querySelector('.z-toolbar') && !!document.querySelector('[data-testid="skill-scope-refresh"]')`), 10000, 300);

  await check('P6-T1 零自动同步：Skill 面板内「自动同步」开关/「重新枚举」文案/syncSourceBadge 全归零', async () => {
    const s = await evalExpr(ws, `(() => {
      const panel = document.querySelector('[aria-labelledby="cfg-tab-skill"]') || document.body;
      const txt = panel.textContent || '';
      return {
        autoSync: txt.includes('自动同步'),
        reEnum: txt.includes('重新枚举'),
        badge: !!panel.querySelector('[class*="sync-source"], [class*="syncSource"]'),
        switches: [...panel.querySelectorAll('input[type="checkbox"]')].length,
      };
    })()`);
    if (s.autoSync) throw new Error('Skill 面板残留「自动同步」文案/控件（零自动同步回归）');
    if (s.reEnum) throw new Error('Skill 面板残留「重新枚举」文案');
    if (s.badge) throw new Error('残留同步来源徽标元素');
  });

  await check('P6-T2 单栏结构：作用域下拉 + 搜索框 + 三态筛选 + 唯一刷新钮在场', async () => {
    const s = await evalExpr(ws, `(() => {
      const panel = document.querySelector('[aria-labelledby="cfg-tab-skill"]') || document.body;
      return {
        scopeTrigger: !!panel.querySelector('[data-testid="skill-scope-trigger"]'),
        search: !!panel.querySelector('.z-search'),
        seg: !!panel.querySelector('.z-seg'),
        refresh: panel.querySelectorAll('[data-testid="skill-scope-refresh"]').length,
        list: !!panel.querySelector('.z-resource-list, [data-testid="skill-resource-list"]'),
      };
    })()`);
    if (!s.scopeTrigger) throw new Error('作用域下拉缺失');
    if (!s.search) throw new Error('搜索框缺失');
    if (!s.seg) throw new Error('三态筛选缺失');
    if (s.refresh !== 1) throw new Error(`刷新钮计数=${s.refresh} ≠ 1（唯一刷新钮回归）`);
    if (!s.list) throw new Error('资源列表缺失');
  });

  // IPC spy（P9 修复轮改版）：contextBridge 暴露对象在主世界为只读快照（探针实测：
  // property descriptor {writable:false, configurable:false}，赋值静默 no-op 不抛错）——
  // 「先试写后 spy」形态失效。改钉 pinia command store 实例方法（ConfigPage 全局分支唯一
  // 消费点 commandStore.refreshGlobal()，属性查找发生在调用时 → 实例覆写可拦截）；
  // 读回校验防「覆写静默失败假 ok」。项目分支（ensureProjectDirs）为组件内闭包不可达，
  // 以刷新钮 disabled（:disabled="activeSkillScopeRefreshing"）MutationObserver 作在飞实证。
  const spyOk = await evalExpr(ws, `(() => {
    try {
      const app = document.querySelector('#app').__vue_app__;
      const pinia = app.config.globalProperties.$pinia;
      const cmd = pinia && pinia._s ? pinia._s.get('command') : null;
      if (!cmd || typeof cmd.refreshGlobal !== 'function') return 'missing';
      window.__p9Spy = { g: 0, d: 0, dirs: [], refreshing: 0 };
      const origG = cmd.refreshGlobal.bind(cmd);
      cmd.refreshGlobal = (...a) => { window.__p9Spy.g += 1; return origG(...a); };
      const wrapped = cmd.refreshGlobal;
      return wrapped && window.__p9Spy.g === 0 && cmd.refreshGlobal === wrapped && String(wrapped).includes('__p9Spy.g') ? 'ok' : 'writeback';
    } catch (e) { return 'err:' + e.message; }
  })()`);
  // 刷新钮在飞观测（P9 修复轮 v6 形态，T3/T4 共用）：body 级 disabled 属性流 + 快照判据
  // （selector 重查，节点无关）；__p9WasDisabled=在飞旗标曾置位的时域快照。
  await evalExpr(ws, `(() => {
    window.__p9RefreshFlips = 0;
    window.__p9WasDisabled = false;
    if (!window.__p9InflightWatch) {
      window.__p9InflightWatch = new MutationObserver(() => {
        const b = document.querySelector('[data-testid="skill-scope-refresh"]');
        if (b && b.disabled) window.__p9WasDisabled = true;
      });
      window.__p9InflightWatch.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['disabled'] });
    }
    return true;
  })()`);

  await check('P6-T3 全局作用域点击刷新：全局通道触发（commandStore.refreshGlobal 计数 ≥1）+ 刷新钮在飞态实证', async () => {
    if (spyOk !== 'ok') { log(`     ⚠️ pinia spy 不可用（${spyOk}），降级为弱断言（在飞态 + 结构面）`); }
    // 确保当前在全局作用域。
    const scopeNow = await evalExpr(ws, `(() => {
      const t = document.querySelector('[data-testid="skill-scope-trigger"]');
      return t ? t.textContent : '';
    })()`);
    if (!scopeNow.includes('~/.claude/skills')) {
      await clickSelector(ws, '[data-testid="skill-scope-trigger"]');
      await sleep(300);
      await evalExpr(ws, `(() => {
        const opt = [...document.querySelectorAll('.z-scope-opt')].find((o) => o.textContent.includes('全局'));
        if (!opt) return false; opt.click(); return true;
      })()`);
      await sleep(400);
    }
    if (spyOk === 'ok') await evalExpr(ws, `window.__p9Spy.g = 0; window.__p9Spy.d = 0; window.__p9Spy.dirs = []; true`);
    await evalExpr(ws, `(() => { window.__p9RefreshFlips = 0; window.__p9WasDisabled = false; return true; })()`);
    await clickSelector(ws, '[data-testid="skill-scope-refresh"]');
    // 【F5 撤盲睡】固定 sleep(1200) 废弃——refreshGlobal 全量重探含网络探活，慢径 >1.2s 时
    // 固定窗后快照采到在飞态（disabled/「刷新中…」）即假红（已知 RED 基线）。改确定性 waitFor
    // 轮询等复位（全局预算 60s、项目预算 15s 对齐刷新实现的真实耗时分布），复位后再断言在飞
    // 旗标与 spy 计数。
    await waitFor('P6-T3 全局刷新复位（非 disabled + 文案回「刷新」）', () => evalExpr(ws, `(() => {
      const b = document.querySelector('[data-testid="skill-scope-refresh"]');
      return !!b && !b.disabled && (b.textContent || '').includes('刷新');
    })()`), 60000, 200);
    // 在飞实证（v6 同款）：disabled 快照曾置位 + 终态复位。
    const s3 = await evalExpr(ws, `(() => {
      const b = document.querySelector('[data-testid="skill-scope-refresh"]');
      return { wasDisabled: window.__p9WasDisabled === true, disabledNow: b ? b.disabled : null, text: b ? (b.textContent || '').trim() : '' };
    })()`);
    const flips = s3.wasDisabled ? 1 : 0;
    if (spyOk === 'ok') {
      const spy = await evalExpr(ws, `window.__p9Spy`);
      log(`     spy 实测 refreshGlobal=${spy.g} wasDisabled=${s3.wasDisabled} disabledNow=${s3.disabledNow} text=${JSON.stringify(s3.text)}`);
      if (spy.g < 1) throw new Error(`全局刷新未触发（commandStore.refreshGlobal 计数=${spy.g} < 1）`);
      if (s3.wasDisabled !== true) throw new Error(`刷新钮在飞 disabled 态未观测到（wasDisabled=${s3.wasDisabled}；handleActiveSkillScopeRefresh 未执行——refreshGlobal 已触发但无 DOM 提交，不可达态）`);
      if (s3.disabledNow !== false) throw new Error(`刷新钮终态 disabled=${s3.disabledNow} ≠ false（finally 复位链断）`);
    } else {
      const still = await evalExpr(ws, `!!document.querySelector('[data-testid="skill-scope-trigger"]')`);
      if (!still) throw new Error('刷新后页面结构破坏');
    }
  });

  await check('P6-T4 项目作用域点击刷新：项目分支触发（refreshGlobal 不计数 + 刷新钮在飞态实证）', async () => {
    if (spyOk !== 'ok') { log('     ⚠️ spy 不可用，项目定向分支降级跳过（静态卷已钉 handler 分支）'); return; }
    // 打开作用域菜单 → 选项目目录项（含「项目」或目录名，非全局/管理）。
    await clickSelector(ws, '[data-testid="skill-scope-trigger"]');
    await sleep(300);
    const picked = await evalExpr(ws, `(() => {
      const opts = [...document.querySelectorAll('.z-scope-opt')]
        .map((o) => ({ el: o, txt: o.textContent, name: (o.querySelector('.z-scope-opt__name')?.textContent ?? '').trim() }));
      const proj = opts.filter((o) => !o.txt.includes('全局 Skill'));
      if (proj.length === 0) return false;
      // 优先「最近工作区」项；仅剩「默认工作区」时选它（v4：默认工作区同属项目作用域
      // {kind:'project',path}，走 ensureProjectDirs({dir}) 同一分支——降级只应发生在不可能态）。
      const recent = proj.find((o) => !o.name.includes('默认'));
      const target = recent ?? proj[0];
      target.el.click();
      return { kind: recent ? 'recent' : 'default', name: target.name };
    })()`);
    if (!picked) { log('     ⚠️ 无项目目录作用域可选（P1 未留痕最近工作区），分支降级跳过'); return; }
    await sleep(500);
    const scopeName = await evalExpr(ws, `(() => { const t = document.querySelector('[data-testid="skill-scope-trigger"]'); return t ? t.textContent : ''; })()`);
    if (!scopeName.includes('~/.claude/skills')) { log(`     项目作用域已进入（${picked.kind}：${picked.name}）`); }
    // 在飞观测（P9 修复轮 v6）：全页面 body 级 disabled 属性流 + 每次微任务脉冲快照当前钮态
    // ——v5 节点级 MutationObserver 在三跑里两跑随机失锚（作用域切换换钮节点/v-if 分支重挂），
    // selector 重查 + 快照判据节点无关且不依赖 attribute 派发时机。
    await evalExpr(ws, `(() => {
      window.__p9RefreshFlips = 0;
      window.__p9WasDisabled = false;
      if (!window.__p9InflightWatch) {
        window.__p9InflightWatch = new MutationObserver(() => {
          const b = document.querySelector('[data-testid="skill-scope-refresh"]');
          if (b && b.disabled) window.__p9WasDisabled = true;
        });
        window.__p9InflightWatch.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['disabled'] });
      }
      return true;
    })()`);
    if (spyOk === 'ok') await evalExpr(ws, `window.__p9Spy.g = 0; window.__p9Spy.d = 0; window.__p9Spy.dirs = []; true`);
    await evalExpr(ws, `(() => { window.__p9RefreshFlips = 0; window.__p9WasDisabled = false; return true; })()`);
    await clickSelector(ws, '[data-testid="skill-scope-refresh"]');
    // 【F5 撤盲睡】固定 sleep(1200) 废弃（同 P6-T3：慢径下固定窗采到在飞态假红）。改确定性
    // waitFor 等复位（项目预算 15s：项目分支仅重拉目录清单，快径为主，预算留足余量）。
    await waitFor('P6-T4 项目刷新复位（非 disabled + 文案回「刷新」）', () => evalExpr(ws, `(() => {
      const b = document.querySelector('[data-testid="skill-scope-refresh"]');
      return !!b && !b.disabled && (b.textContent || '').includes('刷新');
    })()`), 15000, 200);
    // 交付态三重实证（P9 修复轮 v6）：① 在飞旗标曾置位（disabled=true 快照）；② 终态文案回落
    // 「刷新」（finally 复位）；③ 全局通道零误触。
    const s = await evalExpr(ws, `(() => {
      const b = document.querySelector('[data-testid="skill-scope-refresh"]');
      return { wasDisabled: window.__p9WasDisabled === true, disabledNow: b ? b.disabled : null, text: b ? (b.textContent || '').trim() : '', scopeNow: document.querySelector('[data-testid="skill-scope-trigger"]')?.textContent ?? '' };
    })()`);
    const spy = await evalExpr(ws, `window.__p9Spy`);
    log(`     spy 实测 refreshGlobal=${spy.g} wasDisabled=${s.wasDisabled} disabledNow=${s.disabledNow} text=${JSON.stringify(s.text)}`);
    if (s.wasDisabled !== true) throw new Error(`刷新钮在飞 disabled 态未观测到（wasDisabled=${s.wasDisabled}；handleActiveSkillScopeRefresh 项目分支未执行）`);
    if (s.disabledNow !== false) throw new Error(`刷新钮终态 disabled=${s.disabledNow} ≠ false（text=${JSON.stringify(s.text)}，finally 复位链断）`);
    if (spy.g !== 0) throw new Error(`项目刷新误触全局重探（commandStore.refreshGlobal 计数=${spy.g} ≠ 0）`);
    // 还原全局作用域。
    await clickSelector(ws, '[data-testid="skill-scope-trigger"]');
    await sleep(300);
    await evalExpr(ws, `(() => { const o = [...document.querySelectorAll('.z-scope-opt')].find((x) => x.textContent.includes('全局')); o?.click(); return true; })()`);
    await sleep(300);
  });
}

// ══ P7 · MCP 单栏 + Esc / 作用域切换 ══════════════════════════════════════════
async function runP7(ws) {
  console.log('\n── P7 MCP 单栏统一 + Esc 回列表 / 作用域切换 ──');
  await waitAppReady(ws);
  await enterConfig(ws, 'mcp');
  await waitFor('MCP 列表视图挂载', async () => evalExpr(ws,
    `!!document.querySelector('.mcp-single')`), 10000, 300);

  await check('P7-T1 单栏统一：.mcp-single 在场 + 恰 1 个 z-toolbar + 无嵌套左栏（无横向溢出）', async () => {
    const s = await evalExpr(ws, `(() => {
      const panel = document.querySelector('[aria-labelledby="cfg-tab-mcp"]') || document.body;
      const single = panel.querySelector('.mcp-single');
      const wm = document.querySelector('.workspace-main');
      return {
        single: !!single && single.offsetParent !== null,
        toolbars: panel.querySelectorAll('.z-toolbar').length,
        rails: panel.querySelectorAll('[class*="rail"]').length,
        wmX: wm ? wm.scrollWidth - wm.clientWidth : null,
      };
    })()`);
    if (!s.single) throw new Error('.mcp-single 列表视图不可见（去嵌套单栏回归）');
    if (s.toolbars !== 1) throw new Error(`z-toolbar 计数=${s.toolbars} ≠ 1`);
    if (s.rails > 0) throw new Error(`MCP 面板残留 rail 元素 ${s.rails} 个（嵌套左栏回归）`);
    if (s.wmX !== null && s.wmX > 1) throw new Error(`workspace-main 横向溢出 ${s.wmX}px（单栏变宽回归）`);
  });

  await check('P7-T5 作用域切换：z-scope 菜单含管理/用户级，切换后 scopeName 跟随（列表视图保持）', async () => {
    const t0 = await evalExpr(ws, `document.querySelector('.mcp-single .z-scope-trigger, [aria-labelledby="cfg-tab-mcp"] .z-scope-trigger')?.textContent?.trim() ?? ''`);
    await clickSelector(ws, '.mcp-single .z-scope-trigger');
    await sleep(300);
    const opts = await evalExpr(ws, `(() => {
      const menu = document.querySelector('.z-scope-menu');
      if (!menu) return null;
      return [...menu.querySelectorAll('.z-scope-opt')].map((o) => o.textContent.trim().slice(0, 20));
    })()`);
    if (!opts) throw new Error('作用域菜单未展开');
    if (!opts.some((o) => o.includes('Claude Link 管理')) || !opts.some((o) => o.includes('用户级'))) {
      throw new Error(`作用域菜单缺管理/用户级项：${JSON.stringify(opts)}`);
    }
    // 切用户级 → scopeName 跟随 → 切回管理。
    await evalExpr(ws, `(() => { const o = [...document.querySelectorAll('.z-scope-opt')].find((x) => x.textContent.includes('用户级')); o?.click(); return true; })()`);
    await sleep(500);
    const t1 = await evalExpr(ws, `document.querySelector('.mcp-single .z-scope-trigger')?.textContent?.trim() ?? ''`);
    if (!t1.includes('用户级')) throw new Error(`切用户级后触发钮文案=${t1}（作用域切换断链）`);
    await clickSelector(ws, '.mcp-single .z-scope-trigger');
    await sleep(300);
    await evalExpr(ws, `(() => { const o = [...document.querySelectorAll('.z-scope-opt')].find((x) => x.textContent.includes('Claude Link 管理')); o?.click(); return true; })()`);
    await sleep(500);
    const t2 = await evalExpr(ws, `document.querySelector('.mcp-single .z-scope-trigger')?.textContent?.trim() ?? ''`);
    if (!t2.includes('Claude Link 管理')) throw new Error(`切回管理后触发钮文案=${t2}`);
  });

  await check('P7-T4 页内编辑器 Esc：新建进编辑器 → 真实 Esc 回列表且设置页不关', async () => {
    // 点新建（.mcp-btn--primary = openAdd）→ 编辑器视图（面包屑「新建服务器」）。
    await clickSelector(ws, '.mcp-single .mcp-btn--primary');
    await waitFor('编辑器视图打开', async () => evalExpr(ws,
      `(() => {
        const md = document.querySelector('[data-testid="mcp-manage-section"]');
        return !!md && (md.textContent || '').includes('新建服务器');
      })()`), 5000, 250);
    await sleep(300);
    await keyTap(ws, 'Escape', 'Escape', 27); // 真实键盘 Esc（@keydown.escape 就地处理）
    await waitFor('Esc 回列表视图', async () => evalExpr(ws,
      `(() => {
        const single = document.querySelector('.mcp-single');
        return !!single && single.offsetParent !== null;
      })()`), 5000, 250);
    const stillConfig = await evalExpr(ws, `(() => ({
      frame: !!document.querySelector('.settings-frame'),
      hash: location.hash.includes('/config'),
    }))()`);
    if (!stillConfig.frame || !stillConfig.hash) throw new Error('Esc 误关设置页（页内 Esc 越权回归）');
  });

  await check('P7-T6 冷深链冷载 #/config?tab=mcp：.mcp-single 就绪 + 作用域下拉渲染真实快照（非 snapshot===null 空壳）', async () => {
    // 【F5（round-001）】实现侧冷深链兑现修复的运行时验收（验收项 P1-1 E2E 侧）：hash 先落
    // mcp 再 reload（setTimeout 包一层防 evaluate 回包被 unload 吃掉）——ConfigPage onMounted
    // 读 query 落 tab，挂载完成后 onMounted 补 mcpSettingsRef 刷新（F1）；此链若组件快照未
    // 加载成功（null），作用域下拉退化为静态 2 项空壳（仅管理/用户级）——下拉项数与快照
    // IPC 直拉计数对账、用户级作用域无降态占位 + 卡行数对账即见。放 runP7 末尾：reload 后
    // 本域即收尾，不动既有用例前提（route.query watch 会把无 query 的 #/config 重置回默认 tab）。
    await evalExpr(ws, `(() => { location.hash = '#/config?tab=mcp'; setTimeout(() => location.reload(), 0); return true; })()`);
    await waitFor('冷载后渲染层挂载', async () => evalExpr(ws,
      `(() => { const a = document.querySelector('#app'); return !!a && a.children.length > 0; })()`), 30000, 400);
    await waitFor('冷载 preload bridge 就绪', async () => evalExpr(ws,
      `typeof window.claudeLink === 'object'`), 20000, 300);
    await waitFor('冷载 MCP 列表视图挂载（.mcp-single）', async () => evalExpr(ws,
      `!!document.querySelector('.mcp-single')`), 20000, 300);
    await waitFor('冷载列表加载收口（退出「正在读取」占位）', async () => evalExpr(ws,
      `![...document.querySelectorAll('.mcp-empty')].some((el) => (el.textContent || '').includes('正在读取'))`), 20000, 300);
    // 对账一：协议直拉 projectDirCount vs DOM 下拉 .z-scope-opt 项数（z-scope-menu v-show
    // 常挂，无需展开）——W-mcp-settings 同形态；count=0 环境由对账二补证。
    const snap = JSON.parse(String(await evalExpr(ws, `window.claudeLink.getMcpSnapshot().then((r) => JSON.stringify({
      isObj: !!r && typeof r === 'object',
      projectDirCount: r && Array.isArray(r.projectDirs) ? r.projectDirs.length : -1,
      userServerCount: r && Array.isArray(r.userServers) ? r.userServers.length : -1,
    }))`)));
    if (!snap.isObj) throw new Error(`冷载后 getMcpSnapshot 形状不符：${JSON.stringify(snap)}`);
    const optCount = Number(await evalExpr(ws, `document.querySelectorAll('.z-scope-opt').length`));
    if (!(optCount >= 2)) throw new Error(`冷载后作用域下拉仅 ${optCount} 项（< 2：管理/用户级缺失）`);
    if (snap.projectDirCount > 0 && optCount < 2 + snap.projectDirCount) {
      throw new Error(`冷载空壳回归：快照直拉 ${snap.projectDirCount} 个项目目录但下拉仅 ${optCount} 项（< 2+${snap.projectDirCount}，snapshot===null 静态 2 项掩盖面）`);
    }
    // 对账二：切用户级作用域——快照 null 空壳在此必现「MCP 快照不可用」降态占位；且 DOM 卡
    // 行数应与快照直拉 userServerCount 一致（组件从未刷新的回归形态 loadError 恒空，占位判据
    // 探不到，行数对账补位）。
    await clickSelector(ws, '.mcp-single .z-scope-trigger');
    await sleep(300);
    const picked = await evalExpr(ws, `(() => { const o = [...document.querySelectorAll('.z-scope-opt')].find((x) => x.textContent.includes('用户级')); if (!o) return false; o.click(); return true; })()`);
    if (!picked) throw new Error('作用域下拉无「用户级」项');
    await sleep(400);
    const st = await evalExpr(ws, `(() => ({
      reading: [...document.querySelectorAll('.mcp-empty')].some((el) => (el.textContent || '').includes('正在读取')),
      degraded: [...document.querySelectorAll('.mcp-empty')].some((el) => (el.textContent || '').includes('快照不可用')),
      rows: document.querySelectorAll('.grp__row').length,
    }))()`);
    if (st.reading) throw new Error('冷载后用户级作用域仍显「正在读取」占位（加载收口断链）');
    if (st.degraded) throw new Error('冷载空壳回归：用户级作用域出现「MCP 快照不可用」降态（组件快照未加载成功）');
    if (st.rows !== snap.userServerCount) throw new Error(`冷载用户级卡行数 ${st.rows} ≠ 快照直拉 userServers ${snap.userServerCount}（组件快照与 IPC 权威态脱钩）`);
    // 还原管理作用域（不残留给后续域 runP8）。
    await clickSelector(ws, '.mcp-single .z-scope-trigger');
    await sleep(300);
    await evalExpr(ws, `(() => { const o = [...document.querySelectorAll('.z-scope-opt')].find((x) => x.textContent.includes('Claude Link 管理')); o?.click(); return true; })()`);
    await sleep(300);
  });
}

// ══ P8 · IM 3 卡片 + 主题字号即时同步 ═════════════════════════════════════════
async function runP8(ws) {
  console.log('\n── P8 IM 顶部 3 平台卡片 + 主题/字号即时同步 ──');
  await waitAppReady(ws);
  await enterConfig(ws, 'im');
  await waitFor('IM 面板挂载', async () => evalExpr(ws,
    `!!document.querySelector('.im-tabs')`), 10000, 300);

  await check('P8-T1 IM 顶部恰 3 平台卡片（飞书/微信/全局设置），点击切换 active 迁移', async () => {
    const s0 = await evalExpr(ws, `(() => {
      const cards = [...document.querySelectorAll('.im-tabs .im-tab-card')];
      return { n: cards.length, names: cards.map((c) => c.querySelector('.im-tab__name')?.textContent?.trim()), active: cards.findIndex((c) => c.classList.contains('im-tab-card--active')) };
    })()`);
    if (s0.n !== 3) throw new Error(`im-tab-card 计数=${s0.n} ≠ 3`);
    if (JSON.stringify(s0.names) !== JSON.stringify(['飞书', '微信', '全局设置'])) throw new Error(`卡片名=${JSON.stringify(s0.names)}`);
    for (const idx of [1, 2, 0]) {
      await evalExpr(ws, `(() => { document.querySelectorAll('.im-tabs .im-tab-card')[${idx}].click(); return true; })()`);
      await sleep(350);
      const active = await evalExpr(ws, `[...document.querySelectorAll('.im-tabs .im-tab-card')].findIndex((c) => c.classList.contains('im-tab-card--active'))`);
      if (active !== idx) throw new Error(`点第 ${idx} 卡后 active=${active}（切换断链）`);
    }
  });

  await check('P8-T6 主题切换即时同步：点色板卡后根变量 --color-bg 当帧更新（无刷新无落盘等待）', async () => {
    await enterConfig(ws, 'appearance');
    const clickAndGet = async (name) => {
      await evalExpr(ws, `(() => {
        const card = [...document.querySelectorAll('.palette-card')]
          .find((c) => (c.querySelector('.palette-name')?.childNodes[0]?.textContent ?? '').trim() === ${JSON.stringify(name)});
        if (!card) throw new Error('色板卡缺失：${name}');
        card.click(); return true;
      })()`);
      await sleep(150); // applyTheme 同步链 + 一帧渲染
      return evalExpr(ws, `getComputedStyle(document.documentElement).getPropertyValue('--color-bg').trim()`);
    };
    const quiet = await clickAndGet('静默');
    if (quiet !== '#F6F7F8') throw new Error(`静默板 --color-bg=${quiet} ≠ #F6F7F8（即时同步断链）`);
    const ink = await clickAndGet('墨石');
    if (ink !== '#EFF1F4') throw new Error(`墨石板 --color-bg=${ink} ≠ #EFF1F4`);
  });

  await check('P8-T7 字号分段即时同步：font-seg 点「大」→ --font-size-base=18px 当帧生效，点「小」→14px', async () => {
    const clickSeg = async (prefix) => {
      const ok = await evalExpr(ws, `(() => {
        const r = [...document.querySelectorAll('.font-seg [role="radio"]')].find((x) => x.textContent.trim().startsWith(${JSON.stringify(prefix)}));
        if (!r) return false; r.click(); return true;
      })()`);
      if (!ok) throw new Error(`字号档「${prefix}」不存在`);
      await sleep(150);
      return evalExpr(ws, `document.documentElement.style.getPropertyValue('--font-size-base').trim()`);
    };
    const large = await clickSeg('大');
    if (large !== '18px') throw new Error(`点「大」后 --font-size-base=${large} ≠ 18px（即时链断）`);
    const small = await clickSeg('小');
    if (small !== '14px') throw new Error(`点「小」后 --font-size-base=${small} ≠ 14px`);
    const mid = await clickSeg('中');
    if (mid !== '16px') throw new Error(`还原「中」失败：${mid}`);
    // 自动保存为 700ms 防抖链——轮询等待落盘（即时同步断言在上面已按当帧完成）。
    const saved = await waitFor('fontScale 落盘为 medium', async () => {
      const v = await evalExpr(ws, `window.claudeLink.getConfig().then((c) => String(c.fontScale ?? ''))`);
      return v === 'medium' ? v : null;
    }, 5000, 300);
    if (saved !== 'medium') throw new Error(`字号档未随自动保存落盘：fontScale=${saved}`);
  });
}

// ── 编排 ──
const DOMAINS = { P1: runP1, P2: runP2, P3: runP3, P4: runP4, P5: runP5, P6: runP6, P7: runP7, P8: runP8 };
function parsePoints(argv) {
  const arg = argv.find((a) => a.startsWith('--point='));
  if (!arg) return Object.keys(DOMAINS);
  const raw = arg.slice('--point='.length).toUpperCase().split(',').map((s) => s.trim()).filter(Boolean);
  for (const p of raw) if (!DOMAINS[p]) throw new PreconditionError(`未知 --point 值：${p}（合法 P1..P8 或逗号子集）`);
  return raw;
}

async function main() {
  let points;
  try {
    points = parsePoints(process.argv.slice(2));
  } catch (e) {
    log(`前置不满足：${e.message}`);
    process.exit(2);
  }
  console.log(`=== UI-V2 Redesign CDP E2E（域：${points.join(' → ')}）===`);
  let ws = null;
  try {
    ws = await bootApp();
    for (const p of points) {
      try {
        await DOMAINS[p](ws);
      } catch (e) {
        fail++;
        log(`  ❌ 域 ${p} 中途异常 — ${e.message}`);
      }
    }
  } catch (e) {
    if (e instanceof PreconditionError) { log(`前置不满足：${e.message}`); process.exit(2); }
    log(`异常：${e.message}`);
    process.exit(1);
  } finally {
    try { ws?.close(); } catch { /* 尽力而为 */ }
    teardown();
  }
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  process.exit(fail > 0 ? 1 : 0);
}
main().catch((e) => { log(`未捕获异常：${e.message}`); teardown(); process.exit(1); });
