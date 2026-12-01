// scripts/cdp-ui-polish-8items-e2e.mjs
// UI 八项体验优化（U1~U11 含 U3b，plan docs/plans/2026-11-30-ui-polish-8items-plan.md）真窗
// CDP E2E 收口卷（W6 唯一交付验证器）：在真实构建后的 Electron 窗口里按点验证运行时行为契约
// （静态契约卷 scripts/tdd-ui-polish-u*-verify.ts 钉源码面/纯函数面，本卷钉真窗观测面）。
//
// 用法：
//   node scripts/cdp-ui-polish-8items-e2e.mjs              # 全量 U1..U11
//   node scripts/cdp-ui-polish-8items-e2e.mjs --point=U5   # 单点
//   node scripts/cdp-ui-polish-8items-e2e.mjs --point=U1,U2,U8  # 任意子集
//
// 点清单（每点对齐计划 §三 隔离测试用例清单中标 CDP 的真窗观测点）：
//   U1  工作目录文案「工作目录」/无 + 按钮/菜单完备/Git 分支切换（临时夹具仓库）/清除回落/切换竞态
//   U2  底部 34×34 单槽 4 态互斥/零水平跳动/长按满 1s 中断/短按不中断/Esc 急停/幽灵中断竞态
//   U3b 模型切换轻提示精确文案/自动消失/重复点不重弹/A→B→A/连切覆盖/切会话清理
//   U4  running 无「队列任务执行中」条/countdown·halt·paused·recovering 正常渲染/running 不穿透/会话切换无残影
//   U5  项目视图 5 条分页/更多 +5 递增/项目间独立/搜索联动恢复/批量全选仅可见行/连击封顶
//   U6  项目头零首字母方章/保留名·计数·箭头·完整路径 title/超长名省略截断
//   U7  全部·项目·置顶行时间列/hover·focus 淡出零位移/非法 updatedAt 无 NaN/双视图同步
//   U8  左侧 16px 单槽唯一置顶图标/紧急态圆点优先/批量模式复选框接管/标题 left ≤0.5px 零抖动
//   U9  侧栏全态零中断钮/.session-card__ops 仅删除钮/状态圆点保留/会话内中断与 Esc 完好
//   U10 CLI 诊断弹窗移除「Claude Code CLI」小标题/主标题·三态·重检·下方两节保留/重检往返
//   U11 聊天 textarea 零内层聚焦框/外层浮岛唯一聚焦反馈/附件分隔线随增删挂卸/设置页焦点环完好
//
// 隔离红线（仓库 AGENTS.md）：独立临时 --user-data-dir（缓存根 CLAUDE_LINK_CACHE_ROOT 下
// mkdtempSync 自举、finally 删除），全程零写入用户真实配置；驱动实例端口独立（9346），被占用
// 即 exit 2 拒跑。禁真实计费请求：不 sendMessage、不 queryModels 真实网络（sending 态经 pinia
// runningSessions 播种；供应商库经 pinia 播种，切换落暂态会话纯内存）。
// 退出码：0=全过 / 1=存在回归（断言失败）/ 2=环境不满足（产物缺失、端口占用、启动失败）。
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const CDP_PORT = 9346;
const REPO_ROOT = path.resolve(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const MAIN_OUT = path.join(REPO_ROOT, 'out', 'main', 'index.js');
const RENDERER_OUT = path.join(REPO_ROOT, 'out', 'renderer');
const ELECTRON_EXE = path.join(REPO_ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
// 隔离红线指定：临时目录一律落缓存根（CLAUDE_LINK_CACHE_ROOT 环境变量优先，缺省
// <系统临时目录>/claude-link-cache，源码不拼本机用户名与本机盘符路径，跨机可移植）。
const CACHE_ROOT = process.env.CLAUDE_LINK_CACHE_ROOT || path.join(os.tmpdir(), 'claude-link-cache');

let pass = 0;
let fail = 0;
const log = (m) => console.log(`[ui-polish-e2e] ${m}`);
function check(name, fn) {
  return (async () => {
    try { await fn(); pass++; log(`  ✅ ${name}`); return true; }
    catch (e) { fail++; log(`  ❌ ${name} — ${e.message}`); return false; }
  })();
}
class PreconditionError extends Error {}

// ── CDP 基元（形态对齐 cdp-ui-v2-redesign-e2e.mjs）──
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
async function keyTap(ws, key, code, vk) {
  await cdpCall(ws, 'Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
  await cdpCall(ws, 'Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
}

// ── pinia 直设（cdp-layout-e2e ui5pPiniaExpr 同款）──
// W6 修正：包一层 async IIFE——播种体可 await store action（如 togglePin），evalExpr 侧
// awaitPromise:true 统一解包（同步 return 照常兼容）。
function piniaExpr(storeName, js) {
  return `(async () => {
    const app = document.querySelector('#app');
    const pinia = app && app.__vue_app__ ? app.__vue_app__.config.globalProperties.$pinia : null;
    const st = pinia && pinia._s ? pinia._s.get(${JSON.stringify(storeName)}) : null;
    if (!st) return null;
    ${js}
  })()`;
}
async function storeDo(ws, storeName, js, label = 'store 播种') {
  const r = await evalExpr(ws, piniaExpr(storeName, js));
  if (r === null || r === undefined) throw new Error(`${label}失败：store ${storeName} 不可达或返回空（${JSON.stringify(r)}）`);
  return r;
}

// ── 通用页内探针 ──
async function clickSelector(ws, sel) {
  const ok = await evalExpr(ws, `(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.click(); return true; })()`);
  if (!ok) throw new Error(`点击目标不存在：${sel}`);
}
async function activeSessionId(ws) {
  return storeDo(ws, 'session', `return st.activeSession ? st.activeSession.id : null;`, '读 activeSession');
}
async function mouseMove(ws, x, y) {
  await cdpCall(ws, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await sleep(250);
}
async function mousePress(ws, x, y) {
  await cdpCall(ws, 'Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
}
async function mouseRelease(ws, x, y) {
  await cdpCall(ws, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
}
async function centerOf(ws, sel) {
  const c = await evalExpr(ws, `(() => {
    const el = document.querySelector(${JSON.stringify(sel)});
    if (!el) return null;
    const b = el.getBoundingClientRect();
    return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) };
  })()`);
  if (!c) throw new Error(`定位目标不存在：${sel}`);
  return c;
}
// 按 .session-card__name 精确找行（多行同名取第一张）。
function cardExpr(name) {
  return `(() => [...document.querySelectorAll('.sidebar .session-card')]
    .find((c) => (c.querySelector('.session-card__name')?.textContent ?? '').trim() === ${JSON.stringify(name)}) ?? null)()`;
}
async function clickCardByName(ws, name) {
  const ok = await evalExpr(ws, `(() => { const c = ${cardExpr(name)}; if (!c) return false; c.click(); return true; })()`);
  if (!ok) throw new Error(`会话卡未找到：${name}`);
  await sleep(500);
}
async function newSession(ws) {
  await clickSelector(ws, '.new-button');
  await sleep(500);
}
// 侧栏视图切换（true=项目 / false=全部）。
async function sidebarTab(ws, project) {
  const ok = await evalExpr(ws, `(() => {
    const tab = [...document.querySelectorAll('.sidebar__tab')]
      .find((t) => t.textContent.trim() === ${project ? "'项目'" : "'全部'"});
    if (!tab) return false; tab.click(); return true;
  })()`);
  if (!ok) throw new Error(`侧栏视图页签不存在：${project ? '项目' : '全部'}`);
  await sleep(450);
}
async function setSearch(ws, q) {
  const ok = await evalExpr(ws, `(() => {
    const i = document.querySelector('.sidebar__search');
    if (!i) return false;
    i.value = ${JSON.stringify(q)};
    i.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  if (!ok) throw new Error('侧栏搜索框不存在');
  await sleep(450);
}
// 防御助手：前置域中途异常可能残留批量态（影响 ops/lead/pinbtn 渲染与时间淡出规则）——
// 各侧栏域入口统一复位（幂等：非批量态零操作）。
async function ensureBatchOff(ws) {
  const on = await evalExpr(ws, `!!document.querySelector('.sidebar__sessions.batching')`);
  if (on) {
    await clickSelector(ws, '.sidebar__multiselect');
    await sleep(400);
  }
}
// togglePin 触发（fire-and-poll）：不在页内 await action 的 promise（真窗实测 awaitPromise
// 回包可因 loadSessions 整表重拉「Promise was collected」抖动；且失败重试会二次翻转）——
// 同步表达式触发 void action，随后按期望终态轮询 pinnedAt（幂等：已达标则零调用）。
async function togglePinUntil(ws, name, wantPinned) {
  const ok = await evalExpr(ws, `(() => {
    const app = document.querySelector('#app');
    const pinia = app && app.__vue_app__ ? app.__vue_app__.config.globalProperties.$pinia : null;
    const st = pinia && pinia._s ? pinia._s.get('session') : null;
    if (!st) return 'no-store';
    const s = st.sessions.find((x) => x.name === ${JSON.stringify(name)});
    if (!s) return 'no-session';
    const cur = s.pinnedAt != null;
    if (cur !== ${wantPinned}) void st.togglePin(s.id);
    return 'ok';
  })()`);
  if (ok !== 'ok') throw new Error(`togglePin 触发失败：${ok}`);
  await waitFor(`置顶态=${wantPinned}`, async () => {
    const v = await storeDo(ws, 'session', `const s = st.sessions.find((x) => x.name === ${JSON.stringify(name)}); return s ? (s.pinnedAt != null) === ${wantPinned} : null;`, '读置顶态');
    return v === true;
  }, 8000, 250);
}

// 项目 pod 探针：按组名定位 .sidebar__pod（head 文本精确匹配）。
function podExpr(label) {
  return `(() => [...document.querySelectorAll('.sidebar__pod')]
    .find((p) => (p.querySelector('.sidebar__group__name')?.textContent ?? '').trim() === ${JSON.stringify(label)}) ?? null)()`;
}
// 置顶分组行定位：__pinned__ 组在项目视图不是 pod（isProjectPod 排除 → group-block 平铺），
// 在日期视图同理。按「行所在组容器的头标签 === 置顶」判定，双视图通用。
function pinnedCardExpr(name) {
  return `(() => {
    const card = ${cardExpr(name)};
    if (!card) return null;
    const block = card.closest('.sidebar__pod, .sidebar__group-block');
    const label = block?.querySelector('.sidebar__group__name, .sidebar__group__label')?.textContent?.trim() ?? '';
    return label === '置顶' ? card : null;
  })()`;
}

// ── 隔离自举（红线：mkdtempSync 于缓存根 CLAUDE_LINK_CACHE_ROOT 下 + finally 删除；端口独占 9346）──
// M2 兜底：CACHE_ROOT 缺失（全新机/被清理）时自举目录，防 mkdtempSync 裸抛 ENOENT。
if (!existsSync(CACHE_ROOT)) mkdirSync(CACHE_ROOT, { recursive: true });
const ISO_ROOT = mkdtempSync(path.join(CACHE_ROOT, 'claude-link-ui-polish-e2e-'));
const ISO_APP_DIR = path.join(ISO_ROOT, 'app');
// U1 Git 分支切换夹具：一次性临时 git 仓库（隔离目录内，随意切换分支零污染真实仓库）。
const WS_REPO = path.join(ISO_ROOT, 'ws-repo');
// U5/U6 项目分组夹具目录（不要求真实存在于磁盘的完整工作区；仅作分组键与 title 文本）。
const PROJ_ALPHA = path.join(ISO_ROOT, 'proj-alpha');
const PROJ_BETA = path.join(ISO_ROOT, 'proj-beta');
const PROJ_ZH = path.join(ISO_ROOT, '前端项目');
const PROJ_LONG = path.join(ISO_ROOT, `long-${'x'.repeat(56)}`);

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

// 一次性夹具：临时 git 仓库（两分支）——分支切换用例完全落在隔离目录内。
function prepareWsRepo() {
  mkdirSync(WS_REPO, { recursive: true });
  const run = (args) => spawnSync('git', args, { cwd: WS_REPO, encoding: 'utf8', windowsHide: true });
  run(['init']);
  run(['config', 'user.email', 'e2e@example.invalid']);
  run(['config', 'user.name', 'e2e-fixture']);
  writeFileSync(path.join(WS_REPO, 'README.md'), '# ui-polish e2e fixture\n');
  run(['add', '.']);
  const c = run(['commit', '-m', 'init']);
  if (c.status !== 0) throw new PreconditionError(`夹具仓库首提交失败：${(c.stderr || c.stdout || '').slice(0, 200)}`);
  run(['branch', '-M', 'main']);
  run(['branch', 'e2e-second']);
}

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
  prepareWsRepo();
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

// ── 设置页导航助手（形态对齐 cdp-ui-v2-redesign-e2e.mjs）──
async function enterConfig(ws, tab = null) {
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

// ══ U1 · 工作目录文案 / 无 + 按钮 / 菜单 / Git 分支 / 清除回落 / 切换竞态 ═══════════════
async function runU1(ws) {
  console.log('\n── U1 工作目录按钮文案与冗余 + 按钮移除 ──');
  await waitAppReady(ws);
  await waitFor('居中欢迎态出现', async () => evalExpr(ws,
    `(() => { const w = document.querySelector('.chat-welcome'); return !!w && w.offsetParent !== null; })()`), 20000, 400);

  await check('U1-T1 空目录态：触发钮精确「工作目录」+ 警示态 + 无下拉小箭头（无 bar-pill-caret）', async () => {
    const s = await evalExpr(ws, `(() => {
      const t = document.querySelector('[data-testid="workspace-trigger"]');
      if (!t) return null;
      return {
        text: (t.textContent || '').trim(),
        warn: t.classList.contains('bar-pill--warn'),
        caret: !!t.querySelector('.bar-pill-caret') || (t.textContent || '').includes('⌄'),
        docCaret: !!document.querySelector('.composer-workspace-bar .bar-pill-caret'),
        title: t.getAttribute('title') ?? '',
      };
    })()`);
    if (!s) throw new Error('workspace-trigger 不在 DOM（居中空态目录条未挂载）');
    if (s.text !== '工作目录') throw new Error(`触发钮文本=${JSON.stringify(s.text)} ≠ '工作目录'`);
    if (!s.warn) throw new Error('未选警示态 bar-pill--warn 缺失');
    if (s.caret || s.docCaret) throw new Error('触发钮内残留下拉小箭头 ⌄/bar-pill-caret');
    if (!s.title.includes('未选择')) throw new Error(`title 警示文案丢失：${s.title}`);
  });

  await check('U1-T2 无独立 + 快捷添加按钮（DOM 零残留，非仅隐藏）', async () => {
    const s = await evalExpr(ws, `(() => ({
      quick: document.querySelector('[data-testid="workspace-add-quick"]'),
      iconPill: document.querySelector('.composer-workspace-bar .bar-pill--icon'),
      pills: document.querySelectorAll('.composer-workspace-bar .bar-pill').length,
    }))()`);
    if (s.quick) throw new Error('workspace-add-quick 节点残留（仅视觉隐藏或漏删）');
    if (s.iconPill) throw new Error('bar-pill--icon 死样式节点残留');
    if (s.pills !== 1) throw new Error(`顶栏 bar-pill 数=${s.pills} ≠ 1（出现第二个 + pill）`);
  });

  await check('U1-T3 下拉菜单完备：选择目录…/（加历史后）最近使用/逐条删除/清除工作空间', async () => {
    await clickSelector(ws, '[data-testid="workspace-trigger"]');
    await waitFor('工作区菜单展开', async () => evalExpr(ws, `!!document.querySelector('.composer-workspace-bar .menu')`), 5000, 200);
    const m0 = await evalExpr(ws, `(() => {
      const menu = document.querySelector('.composer-workspace-bar .menu');
      return {
        pick: !!menu.querySelector('.menu__item--accent'),
        pickText: (menu.querySelector('.menu__item--accent')?.textContent || '').trim(),
        recent: !!menu.querySelector('.menu__section'),
        clear: !!menu.querySelector('.menu__item--muted'),
      };
    })()`);
    if (!m0.pick || m0.pickText !== '📁 选择目录…') throw new Error(`菜单首项缺失或文案异常：${m0.pickText}`);
    if (m0.recent) throw new Error('无历史时不应出现最近使用区（历史为空仍渲染）');
    if (m0.clear) throw new Error('未选目录时不应出现清除工作空间项');
    // 走主进程真通道登记最近目录（隔离 profile 历史唯一正源在主进程，裸写 pinia 会被重拉覆盖）。
    // 注意 toggle 语义：菜单当前开着，先点触发钮收起，登记后再点开（触发钮 click 是翻转开关）。
    await clickSelector(ws, '[data-testid="workspace-trigger"]');
    await waitFor('工作区菜单收起', async () => evalExpr(ws, `!document.querySelector('.composer-workspace-bar .menu')`), 5000, 200);
    await evalExpr(ws, `window.claudeLink.addRecentWorkspace(${JSON.stringify(WS_REPO)}).then(() => 'ok')`);
    await waitFor('store recentWorkspaces 同步到主进程历史', async () => evalExpr(ws,
      piniaExpr('session', `return Array.isArray(st.recentWorkspaces) && st.recentWorkspaces.some((d) => d.endsWith('ws-repo')) ? 'ok' : null;`)), 5000, 200);
    await clickSelector(ws, '[data-testid="workspace-trigger"]');
    await waitFor('工作区菜单再次展开', async () => evalExpr(ws, `!!document.querySelector('.composer-workspace-bar .menu')`), 5000, 200);
    const m1 = await evalExpr(ws, `(() => {
      const menu = document.querySelector('.composer-workspace-bar .menu');
      const row = menu.querySelector('.menu__row');
      return {
        recent: (menu.querySelector('.menu__section')?.textContent || '').trim(),
        rowTitle: row?.querySelector('.menu__item--dir')?.getAttribute('title') ?? '',
        rowDelete: !!row?.querySelector('.menu__row-delete'),
        pick: !!menu.querySelector('.menu__item--accent'),
      };
    })()`);
    if (m1.recent !== '最近使用') throw new Error(`最近使用区缺失：${m1.recent}`);
    if (!m1.rowTitle.endsWith('ws-repo')) throw new Error(`最近目录行 title 非完整路径：${m1.rowTitle}`);
    if (!m1.rowDelete) throw new Error('逐条删除入口（menu__row-delete）缺失');
    if (!m1.pick) throw new Error('删除 + 后菜单首项选择目录…丢失');
  });

  await check('U1-T4 点选最近目录回显末段名 + 警示态退场（已选态文案）', async () => {
    await evalExpr(ws, `(() => { const r = [...document.querySelectorAll('.composer-workspace-bar .menu__item--dir')]
      .find((b) => (b.title || '').endsWith('ws-repo')); if (!r) return false; r.click(); return true; })()`);
    await sleep(500);
    const s = await evalExpr(ws, `(() => {
      const t = document.querySelector('[data-testid="workspace-trigger"]');
      return { text: (t?.textContent || '').trim(), warn: t?.classList.contains('bar-pill--warn'), open: !!document.querySelector('.composer-workspace-bar .menu') };
    })()`);
    if (s.open) throw new Error('点选后菜单未收起');
    if (s.text !== 'ws-repo') throw new Error(`已选态文本=${JSON.stringify(s.text)} ≠ 目录末段 ws-repo`);
    if (s.warn) throw new Error('已选态仍带未选警示 bar-pill--warn');
  });

  await check('U1-T5 Git 分支切换器：临时夹具仓库展示当前分支 + 菜单列表 + 切换往返（隔离目录内零污染）', async () => {
    await waitFor('git-branch-selector 显现（非 Git 静默隐藏语义的正面）', async () => evalExpr(ws,
      `(() => { const g = document.querySelector('.git-branch-selector'); return !!g && g.offsetParent !== null; })()`), 8000, 300);
    const label0 = await evalExpr(ws, `(document.querySelector('.git-branch-label')?.textContent || '').trim()`);
    if (label0 !== 'main') throw new Error(`分支触发钮 label=${JSON.stringify(label0)} ≠ 夹具仓库 main`);
    await clickSelector(ws, '[data-testid="git-branch-trigger"]');
    await waitFor('分支菜单展开', async () => evalExpr(ws, `!!document.querySelector('.git-branch-menu')`), 5000, 200);
    const list = await evalExpr(ws, `(() => {
      const items = [...document.querySelectorAll('.git-branch-menu__item')];
      return items.map((i) => ({ name: (i.querySelector('.git-branch-menu__name')?.textContent || '').trim(), active: i.classList.contains('git-branch-menu__item--active') }));
    })()`);
    const active = list.find((x) => x.active);
    if (!active || active.name !== 'main') throw new Error(`分支菜单当前项高亮异常：${JSON.stringify(list)}`);
    if (!list.some((x) => x.name === 'e2e-second')) throw new Error(`分支菜单缺 e2e-second：${JSON.stringify(list)}`);
    // 真实切换（隔离夹具仓库内）：main → e2e-second → main。
    await evalExpr(ws, `(() => { const i = [...document.querySelectorAll('.git-branch-menu__item')]
      .find((x) => (x.querySelector('.git-branch-menu__name')?.textContent || '').trim() === 'e2e-second'); if (!i) return false; i.click(); return true; })()`);
    await waitFor('分支切到 e2e-second（label 回显）', async () => evalExpr(ws,
      `(document.querySelector('.git-branch-label')?.textContent || '').trim() === 'e2e-second'`), 8000, 300);
    await clickSelector(ws, '[data-testid="git-branch-trigger"]');
    await waitFor('分支菜单再次展开', async () => evalExpr(ws, `!!document.querySelector('.git-branch-menu')`), 5000, 200);
    await evalExpr(ws, `(() => { const i = [...document.querySelectorAll('.git-branch-menu__item')]
      .find((x) => (x.querySelector('.git-branch-menu__name')?.textContent || '').trim() === 'main'); if (!i) return false; i.click(); return true; })()`);
    await waitFor('分支切回 main', async () => evalExpr(ws,
      `(document.querySelector('.git-branch-label')?.textContent || '').trim() === 'main'`), 8000, 300);
  });

  await check('U1-T6 清除工作空间后即时回落「工作目录」+ 警示态恢复', async () => {
    await clickSelector(ws, '[data-testid="workspace-trigger"]');
    await waitFor('工作区菜单展开', async () => evalExpr(ws, `!!document.querySelector('.composer-workspace-bar .menu')`), 5000, 200);
    const clearText = await evalExpr(ws, `(document.querySelector('.composer-workspace-bar .menu__item--muted')?.textContent || '').trim()`);
    if (clearText !== '清除工作空间') throw new Error(`清除项文案=${JSON.stringify(clearText)}`);
    await clickSelector(ws, '.composer-workspace-bar .menu__item--muted');
    await waitFor('回落工作目录', async () => evalExpr(ws, `(() => {
      const t = document.querySelector('[data-testid="workspace-trigger"]');
      return !!t && (t.textContent || '').trim() === '工作目录' && t.classList.contains('bar-pill--warn');
    })()`), 5000, 200);
  });

  await check('U1-T7 切换竞态：无目录会话 A ↔ ws-repo 会话 B 快速往返，文案与警示态严格跟随（无残影）', async () => {
    // B：持久会话（真 IPC 落 ISO profile），带夹具仓库工作目录。
    const made = await evalExpr(ws, `window.claudeLink.createSession('U1-B-wsrepo', { workingDir: ${JSON.stringify(WS_REPO)} }).then((s) => s.id)`);
    if (!made) throw new Error('会话 B 创建失败');
    await waitFor('侧栏出现会话 B 卡', async () => evalExpr(ws, `${cardExpr('U1-B-wsrepo')} !== null`), 8000, 300);
    for (let i = 0; i < 3; i++) {
      await newSession(ws); // → A（暂态，workingDir=null）
      let s = await evalExpr(ws, `(() => { const t = document.querySelector('[data-testid="workspace-trigger"]');
        return t ? { text: (t.textContent || '').trim(), warn: t.classList.contains('bar-pill--warn') } : null; })()`);
      if (!s || s.text !== '工作目录' || !s.warn) throw new Error(`第 ${i + 1} 轮切 A：${JSON.stringify(s)} ≠ 工作目录+警示`);
      await clickCardByName(ws, 'U1-B-wsrepo'); // → B
      s = await evalExpr(ws, `(() => { const t = document.querySelector('[data-testid="workspace-trigger"]');
        return t ? { text: (t.textContent || '').trim(), warn: t.classList.contains('bar-pill--warn') } : null; })()`);
      if (!s || s.text !== 'ws-repo' || s.warn) throw new Error(`第 ${i + 1} 轮切 B：${JSON.stringify(s)} ≠ ws-repo 非警示`);
    }
  });
}

// ══ U2 · 底部 34×34 单槽 4 态 / 零跳动 / 长按中断 / Esc / 幽灵中断竞态 ═══════════════
const slotProbeExpr = `(() => {
  const slot = document.querySelector('.chat-input__footer-right');
  if (!slot) return null;
  const btns = [...slot.querySelectorAll('button')];
  const vis = btns.filter((b) => b.offsetParent !== null);
  const send = document.querySelector('[data-testid="chat-send-button"]');
  const abort = slot.querySelector('.ctl__btn--abort');
  const r = vis[0] ? vis[0].getBoundingClientRect() : null;
  return {
    total: btns.length,
    visible: vis.length,
    sendVisible: !!send && send.offsetParent !== null,
    sendDisabled: send ? send.disabled : null,
    sendTitle: send ? (send.getAttribute('title') || '') : '',
    abortVisible: !!abort && abort.offsetParent !== null,
    w: r ? r.width : null, h: r ? r.height : null,
    cx: r ? r.left + r.width / 2 : null, cy: r ? r.top + r.height / 2 : null,
    fillW: abort ? (abort.querySelector('.ctl__abort-fill')?.style.width ?? null) : null,
  };
})()`;
async function slotProbe(ws) {
  const s = await evalExpr(ws, slotProbeExpr);
  if (!s) throw new Error('.chat-input__footer-right 单槽不存在');
  return s;
}
async function seedRunning(ws, sid, on) {
  await storeDo(ws, 'session', `st.runningSessions = ${on ? `[${JSON.stringify(sid)}]` : '[]'}; return 'ok';`, 'sending 态播种');
}
async function setDraftText(ws, sid, text) {
  await storeDo(ws, 'chatDraft', `st.textBySession[${JSON.stringify(sid)}] = ${JSON.stringify(text)}; return 'ok';`, '草稿文本播种');
  await sleep(200);
}
async function setQueueEnabled(ws, on) {
  await storeDo(ws, 'config', `st.config.queueEnabled = ${on ? 'true' : 'false'}; return 'ok';`, '队列开关播种');
}

async function runU2(ws) {
  console.log('\n── U2 发送后单槽原地变中断（34×34 / 零跳动 / 长按 / Esc / 竞态）──');
  await waitAppReady(ws);
  await newSession(ws); // 回到无目录暂态会话（欢迎态），输入栏在场
  const sid = await activeSessionId(ws);
  if (!sid) throw new Error('无 activeSession');
  // 注入 1 条消息落底（退出居中欢迎态）：居中态 composer 垂直居中，四态几何对比会混入
  // 布局固有的垂直位移；落底布局下槽位水平位置恒定，T5 的「零水平跳动」断言才钉在目标上。
  await storeDo(ws, 'session', `
    st.messages = [{ id: 'u2-geo-seed', sessionId: ${JSON.stringify(sid)}, role: 'user',
      content: 'U2 几何锚消息', eventType: 'message', costUsd: null, durationMs: null, endedAt: null,
      processKind: null, parentAgentId: null, toolUseId: null, title: null, isError: false,
      createdAt: new Date().toISOString() }];
    st.turnStartIndex = 0;
    return 'ok';`, 'U2 落底锚消息播种');
  await sleep(400);
  await setQueueEnabled(ws, false);
  await seedRunning(ws, sid, false);
  await setDraftText(ws, sid, '');

  const capsProbeExpr = `(() => {
    const m = document.querySelector('.model-trigger');
    const t = document.querySelector('[data-testid="thinking-trigger"]');
    const mr = m ? m.getBoundingClientRect() : null;
    const tr = t ? t.getBoundingClientRect() : null;
    return { ml: mr?.left ?? null, mr_: mr?.right ?? null, tl: tr?.left ?? null, tr_: tr?.right ?? null };
  })()`;

  await check('U2-T1 空闲有草稿：主操作区可见按钮 === 1 且 34×34（±1px）、可点发送', async () => {
    await setDraftText(ws, sid, '门禁E2E草稿');
    const s = await slotProbe(ws);
    if (s.visible !== 1) throw new Error(`可见主按钮数=${s.visible} ≠ 1`);
    if (!s.sendVisible) throw new Error('空闲态发送钮不可见');
    if (s.abortVisible) throw new Error('空闲态中断钮可见（并排双钮回归）');
    if (Math.abs(s.w - 34) > 1 || Math.abs(s.h - 34) > 1) throw new Error(`按钮 ${s.w}×${s.h} ≠ 34×34（±1px）`);
    if (s.sendDisabled !== false) throw new Error('有草稿时发送钮 disabled');
  });

  await check('U2-T2 队列关发送中：仍单按钮、中断钮原地接管、发送钮隐藏', async () => {
    await setDraftText(ws, sid, '');
    await seedRunning(ws, sid, true);
    await waitFor('中断钮出现', async () => (await slotProbe(ws)).abortVisible, 5000, 200);
    const s = await slotProbe(ws);
    if (s.visible !== 1) throw new Error(`队列关 sending 可见按钮数=${s.visible} ≠ 1`);
    if (s.sendVisible) throw new Error('sending 中发送钮仍可见');
    if (!s.abortVisible) throw new Error('中断钮未接管');
  });

  await check('U2-T3 队列开 + 空草稿：仍单按钮且为中断钮（绝不并排两钮）', async () => {
    await setQueueEnabled(ws, true);
    const s = await slotProbe(ws);
    if (s.visible !== 1 || !s.abortVisible || s.sendVisible) {
      throw new Error(`队列开空草稿 sending：${JSON.stringify({ visible: s.visible, abort: s.abortVisible, send: s.sendVisible })}`);
    }
  });

  await check('U2-T4 队列开 + 新文本 → 单槽切入队发送钮（title 加入队列）；清空 → 立刻复原中断钮', async () => {
    await setDraftText(ws, sid, '入队草稿');
    await waitFor('切为入队发送钮', async () => {
      const s = await slotProbe(ws);
      return s.sendVisible && s.sendTitle.includes('加入队列') && s.visible === 1;
    }, 5000, 200);
    await setDraftText(ws, sid, '');
    await waitFor('复原中断钮', async () => (await slotProbe(ws)).abortVisible, 5000, 200);
  });

  let geo = null;
  await check('U2-T5 四态几何：按钮恒 34×34、中心偏差 ≤1px、模型/思考胶囊 left/right 位移 ≤0.5px', async () => {
    const snap = async (tag, expect) => {
      // 先等槽位呈现期望形态（Vue patch 落定），再补一帧渲染稳定窗，几何采样才不含过渡帧。
      await waitFor(`${tag} 形态落定`, async () => {
        const s = await slotProbe(ws);
        return s.visible === 1 && (expect === 'abort' ? s.abortVisible : s.sendVisible) ? s : null;
      }, 5000, 100);
      await sleep(350);
      const s = await slotProbe(ws);
      const c = await evalExpr(ws, capsProbeExpr);
      if (s.visible !== 1 || s.w === null) throw new Error(`${tag} 态可见主按钮异常：${JSON.stringify(s)}`);
      if (Math.abs(s.w - 34) > 1 || Math.abs(s.h - 34) > 1) throw new Error(`${tag} 态按钮 ${s.w}×${s.h} ≠ 34×34`);
      return { tag, cx: s.cx, cy: s.cy, ...c };
    };
    const states = [];
    try {
      await setDraftText(ws, sid, ''); await seedRunning(ws, sid, false);
      states.push(await snap('空闲空草稿', 'send'));
      await setDraftText(ws, sid, '几何');
      states.push(await snap('空闲有草稿', 'send'));
      // 中断态前提 = 草稿已清（发送清草稿后的瞬间语义）：先清草稿再入 sending。
      await setDraftText(ws, sid, '');
      await seedRunning(ws, sid, true);
      states.push(await snap('队列开发送中断态', 'abort'));
      await setDraftText(ws, sid, '几何');
      states.push(await snap('队列开入队态', 'send'));
      geo = states;
      for (const st of states.slice(1)) {
        const dcx = Math.abs(st.cx - states[0].cx), dcy = Math.abs(st.cy - states[0].cy);
        if (dcx > 1 || dcy > 1) throw new Error(`${st.tag} 中心偏差 Δ=(${dcx.toFixed(2)},${dcy.toFixed(2)}) > 1px`);
        for (const k of ['ml', 'mr_', 'tl', 'tr_']) {
          const d = Math.abs((st[k] ?? 0) - (states[0][k] ?? 0));
          if (d > 0.5) throw new Error(`${st.tag} 胶囊 ${k} 位移 ${d.toFixed(2)}px > 0.5px（水平跳动回归）`);
        }
      }
      log(`     四态中心实测 Δ ≤ ${Math.max(...states.map((x) => Math.abs(x.cx - states[0].cx))).toFixed(2)}px`);
    } finally {
      // 无论成败都还原空闲态（防失败态泄漏污染 T6~T10 前置：残留 sending/草稿会翻转入队态）。
      await setDraftText(ws, sid, '').catch(() => {});
      await seedRunning(ws, sid, false).catch(() => {});
      await sleep(300);
    }
  });

  await check('U2-T6 长按满 1s：充能 ≥45% 反色（mid 类）→ 触发中断 → 槽位原地恢复发送钮', async () => {
    await seedRunning(ws, sid, true);
    await waitFor('中断钮出现', async () => (await slotProbe(ws)).abortVisible, 5000, 200);
    const c = await centerOf(ws, '.chat-input__footer-right .ctl__btn--abort');
    await mousePress(ws, c.x, c.y);
    try {
      const mid = await waitFor('充能达 45%（mid 反色类在场）', async () => {
        const s = await evalExpr(ws, `(() => {
          const a = document.querySelector('.chat-input__footer-right .ctl__btn--abort');
          if (!a) return null;
          const w = parseFloat(a.querySelector('.ctl__abort-fill')?.style.width || '0');
          return { w, mid: a.classList.contains('ctl__btn--abort-mid') };
        })()`);
        return s && s.w >= 45 && s.mid ? s : null;
      }, 1500, 80);
      if (!mid.mid) throw new Error('≥45% 时反色类 ctl__btn--abort-mid 不在场');
      // 45% 探测命中 ≠ 满 1s：继续按住穿越充能完成点（1000ms 单源）再松手，
      // 否则提前松手归零、中断永不触发（T7 短按路径的另一面）。
      await sleep(750);
    } finally {
      await mouseRelease(ws, c.x, c.y);
    }
    // 满 1s 充能完成即触发中断：sending 复位 → 中断钮退场、发送钮原地恢复。
    await waitFor('中断已触发（发送钮原地恢复）', async () => {
      const s = await slotProbe(ws);
      return s.sendVisible && !s.abortVisible;
    }, 4000, 200);
    const running = await storeDo(ws, 'session', `return st.runningSessions.includes(${JSON.stringify(sid)});`, '读 runningSessions');
    if (running) throw new Error('长按满 1s 后会话仍在 runningSessions（中断未生效）');
    // 让本次 abort() 注册的 abort-finally 兜底计时器（ABORT_FINALLY_MS=1200）在 running 已空
    // 状态下自然到期（幂等 no-op）：否则它会在 T7 重新播种 running 后撞上 generation 未变
    // 的守卫误 markStopped（真中断的迟到收尾，非产品缺陷——测试时序隔离）。
    await sleep(1300);
  });

  await check('U2-T7 长按 500ms 提前松手：充能归零、不触发中断（1200ms 后仍在 running）', async () => {
    await seedRunning(ws, sid, true);
    await waitFor('中断钮出现', async () => (await slotProbe(ws)).abortVisible, 5000, 200);
    const c = await centerOf(ws, '.chat-input__footer-right .ctl__btn--abort');
    await mousePress(ws, c.x, c.y);
    await sleep(500);
    await mouseRelease(ws, c.x, c.y);
    await sleep(250);
    const s = await slotProbe(ws);
    if (!s.abortVisible) throw new Error('短按松手后中断钮消失（误触发中断）');
    if (s.fillW !== null && parseFloat(s.fillW) > 0) throw new Error(`充能未归零：fill=${s.fillW}`);
    await sleep(1200);
    const s2 = await slotProbe(ws);
    if (!s2.abortVisible) throw new Error('1200ms 后中断钮消失（延迟幽灵中断）');
    const running = await storeDo(ws, 'session', `return st.runningSessions.includes(${JSON.stringify(sid)});`, '读 runningSessions');
    if (!running) throw new Error('短按松手后 runningSessions 被摘除（幽灵中断触发）');
  });

  await check('U2-T8 竞态：长按 600ms 期间回合自然结束（sending→false）→ 计时即刻取消、槽位立即复原且 1200ms 稳定', async () => {
    await seedRunning(ws, sid, true);
    await waitFor('中断钮出现', async () => (await slotProbe(ws)).abortVisible, 5000, 200);
    const c = await centerOf(ws, '.chat-input__footer-right .ctl__btn--abort');
    await mousePress(ws, c.x, c.y);
    await sleep(300);
    await seedRunning(ws, sid, false); // 模拟回合自然结束
    try {
      await waitFor('槽位立即复原发送钮（watcher 取消计时）', async () => {
        const s = await slotProbe(ws);
        return s.sendVisible && !s.abortVisible;
      }, 1500, 100);
    } finally {
      await mouseRelease(ws, c.x, c.y);
    }
    await sleep(1200);
    const s = await slotProbe(ws);
    if (!s.sendVisible || s.abortVisible) throw new Error('1200ms 稳定窗内槽位形态漂移（幽灵中断回归）');
  });

  await check('U2-T9 竞态：队列开长按 500ms 期间切入队态（草稿非空）→ 中断次数 === 0（running 保留）', async () => {
    await setQueueEnabled(ws, true);
    await seedRunning(ws, sid, true);
    await waitFor('中断钮出现', async () => (await slotProbe(ws)).abortVisible, 5000, 200);
    const c = await centerOf(ws, '.chat-input__footer-right .ctl__btn--abort');
    await mousePress(ws, c.x, c.y);
    await sleep(250);
    await setDraftText(ws, sid, '竞态入队'); // 槽位原地切为入队发送钮（中断钮卸载）
    try {
      await waitFor('槽位切为入队发送钮', async () => {
        const s = await slotProbe(ws);
        return s.sendVisible && s.sendTitle.includes('加入队列');
      }, 1500, 100);
    } finally {
      await mouseRelease(ws, c.x, c.y);
    }
    await sleep(1200);
    const running = await storeDo(ws, 'session', `return st.runningSessions.includes(${JSON.stringify(sid)});`, '读 runningSessions');
    if (!running) throw new Error('入队态切换后 runningSessions 被摘除（长按计时未取消 → 幽灵中断）');
    const s = await slotProbe(ws);
    if (!s.sendVisible) throw new Error('入队发送钮未保持');
    await setDraftText(ws, sid, '');
  });

  await check('U2-T10 Esc 急停通道（队列开/关两态）：回合退出、sending 复位', async () => {
    for (const q of [false, true]) {
      await setQueueEnabled(ws, q);
      await seedRunning(ws, sid, true);
      await waitFor('中断钮出现', async () => (await slotProbe(ws)).abortVisible, 5000, 200);
      await evalExpr(ws, `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), true`);
      await waitFor(`Esc 急停生效（队列${q ? '开' : '关'}）`, async () => {
        const s = await slotProbe(ws);
        return s.sendVisible && !s.abortVisible;
      }, 4000, 200);
      const running = await storeDo(ws, 'session', `return st.runningSessions.includes(${JSON.stringify(sid)});`, '读 runningSessions');
      if (running) throw new Error(`Esc 急停未生效（队列${q ? '开' : '关'}）`);
    }
    await setQueueEnabled(ws, true); // U4 延续队列开
  });

  await check('U2-T11（M4）竞态：A(running) 长按约 600ms 中切到 B(running) → 计时即刻取消（markStopped 全局中断计数 === 0、A/B 回合均保留）', async () => {
    // 前置沉降：T10 Esc abort 注册的 abort-finally 兜底计时器（1200ms）先自然到期，
    // 防其 markStopped 落进本检查的计数窗（T6 尾注同款时序隔离）。
    await sleep(1300);
    // B：真 IPC 持久会话（侧栏卡片可点切，形态同 U4-T8）。
    const sidB = await evalExpr(ws, `window.claudeLink.createSession('U2-T11-B', { workingDir: null }).then((s) => s.id)`);
    if (!sidB) throw new Error('会话 B 创建失败');
    await waitFor('侧栏出现 B 卡', async () => evalExpr(ws, `${cardExpr('U2-T11-B')} !== null`), 8000, 300);
    try {
      // A+B 双 running 播种（A 激活在场 → 中断钮在场；B running 是 bug 前提：切会话后
      // sending（per-active-session getter）恒 true、组件不卸载——旧实现计时穿越的盲区）。
      await storeDo(ws, 'session', `st.runningSessions = [${JSON.stringify(sid)}, ${JSON.stringify(sidB)}]; return 'ok';`, 'A/B 双 running 播种');
      await waitFor('中断钮出现', async () => (await slotProbe(ws)).abortVisible, 5000, 200);
      // 全局中断计数桩：markStopped 是 use-chat abort() 的同步必经点（乐观停机）。计数窗内
      // 无真实队列任务（task_settled 不触发）且零 sendMessage（失败回滚路径不触发），seeded
      // 态亦无 SDK 回合事件——计数 >0 当且仅当发生了一次 abort。卸桩还原原函数（finally）。
      const install = await storeDo(ws, 'session', `
        st.__e2eOrigMarkStopped = st.markStopped;
        st.__e2eStopCalls = 0;
        st.markStopped = function (...args) { st.__e2eStopCalls += 1; return st.__e2eOrigMarkStopped.apply(this, args); };
        return typeof st.__e2eOrigMarkStopped === 'function' ? 'ok' : 'bad';`, 'markStopped 中断计数桩安装');
      if (install !== 'ok') throw new Error(`计数桩安装失败：${install}`);
      const c = await centerOf(ws, '.chat-input__footer-right .ctl__btn--abort');
      await mousePress(ws, c.x, c.y); // 按下后刻意不松——修复前计时须穿越 1s 完成点才可观测
      try {
        await sleep(600); // 长按充能中（约 600ms，未满 1s）
        await clickCardByName(ws, 'U2-T11-B'); // 切到 B(running)（段内既有会话切换工具）
        const nowActive = await activeSessionId(ws);
        if (nowActive !== sidB) throw new Error(`切换未落位：active=${nowActive} ≠ B=${sidB}`);
        await sleep(1200); // 穿越 1s 完成点（修复前满 1s 的 abort 会落在新激活会话 B 上）
      } finally {
        await mouseRelease(ws, c.x, c.y).catch(() => {});
      }
      const after = await storeDo(ws, 'session', `return { calls: st.__e2eStopCalls ?? -1, a: st.runningSessions.includes(${JSON.stringify(sid)}), b: st.runningSessions.includes(${JSON.stringify(sidB)}) };`, '读中断计数与双 running');
      if (after.calls !== 0) throw new Error(`全局中断调用计数=${after.calls} ≠ 0（跨 running 会话长按计时穿越 → 幽灵 abort 落新会话）`);
      if (!after.a || !after.b) throw new Error(`回合被误中断：A running=${after.a}、B running=${after.b}`);
      const s = await slotProbe(ws);
      if (!s.abortVisible) throw new Error('B(running) 中断钮消失（sending 翻转 → 存在未取消的计时路径）');
    } finally {
      // 还原：卸计数桩 + running 清空（T10 后自然态即空；B 卡留侧栏无害，后续点自建自用）。
      await storeDo(ws, 'session', `
        if (st.__e2eOrigMarkStopped) { st.markStopped = st.__e2eOrigMarkStopped; delete st.__e2eOrigMarkStopped; }
        delete st.__e2eStopCalls;
        st.runningSessions = [];
        return 'ok';`, '计数桩卸载与 running 还原').catch(() => {});
    }
  });
}

// ══ U3b · 模型切换即时轻提示 ═══════════════════════════════════════════════════
async function seedProviderLib(ws) {
  const now = Date.now();
  const lib = [{
    id: 'prov-e2e', name: 'E2E供应商', note: '', apiBaseUrl: 'https://e2e.invalid/v1',
    models: [
      { id: 'model-a', name: 'model-a', maxTokens: 8192, source: 'manual', addedAt: now },
      { id: 'model-b', name: 'model-b', maxTokens: 8192, source: 'manual', addedAt: now },
    ],
    createdAt: now, updatedAt: now, apiKeyMasked: 'sk-…****e2e', hasApiKey: true,
  }];
  await storeDo(ws, 'provider', `
    st.providers = ${JSON.stringify(lib)};
    st.loaded = true; st.loading = false; st.error = null;
    st.lastUsedProviderId = 'prov-e2e'; st.lastUsedModelId = 'model-a';
    return 'ok';`, '供应商库播种');
}
async function openCascade(ws) {
  await clickSelector(ws, '[data-testid="model-trigger"]');
  await waitFor('级联菜单展开', async () => evalExpr(ws, `!!document.querySelector('.model-wrap .cascade')`), 5000, 200);
}
async function clickModelItem(ws, modelId) {
  const ok = await evalExpr(ws, `(() => {
    const item = [...document.querySelectorAll('.model-wrap .cascade .models .scroll .item')]
      .find((i) => (i.querySelector('.model-id')?.textContent || '').trim() === ${JSON.stringify(modelId)});
    if (!item) return false; item.click(); return true;
  })()`);
  if (!ok) throw new Error(`模型项不存在：${modelId}`);
  await sleep(300);
}
async function noticeText(ws) {
  return evalExpr(ws, `(document.querySelector('.notice')?.textContent || '').trim()`);
}

async function runU3b(ws) {
  console.log('\n── U3b 模型切换即时轻提示 ──');
  await waitAppReady(ws);
  await newSession(ws); // 暂态会话：setActiveSessionProviderModel 走纯内存分支（供应商库播种不被重拉冲掉）
  await storeDo(ws, 'session', `
    if (!st.activeSession) return 'no-session';
    st.activeSession.providerOverride = 'prov-e2e';
    st.activeSession.modelOverride = 'model-a';
    return 'ok';`, '会话 override 播种');
  await seedProviderLib(ws);
  await sleep(400);
  const label = await evalExpr(ws, `(document.querySelector('.model-trigger')?.textContent || '').trim()`);
  if (!label.includes('model-a')) throw new Error(`模型触发钮=${JSON.stringify(label)} 未回显 model-a（播种断链）`);

  await check('U3b-T1 跨模型切换弹出精确文案「模型已切换 为 E2E供应商 / model-b」', async () => {
    await openCascade(ws);
    const head = await evalExpr(ws, `(document.querySelector('.model-wrap .cascade .models .menu-head span')?.textContent || '').trim()`);
    if (head !== 'E2E供应商') throw new Error(`右列供应商名=${JSON.stringify(head)}`);
    await clickModelItem(ws, 'model-b');
    const t = await waitFor('轻提示出现', async () => {
      const n = await noticeText(ws);
      return n.includes('模型已切换') ? n : null;
    }, 4000, 150);
    if (!t.includes('模型已切换 为 E2E供应商 / model-b')) throw new Error(`轻提示文案=${JSON.stringify(t)}`);
    // 切换当下不落库（与 U3 分工）：消息列表为空、无 system 气泡。
    const persisted = await evalExpr(ws, `(() => {
      const list = document.querySelector('.message-list');
      return list ? (list.textContent || '').includes('已由') : false;
    })()`);
    if (persisted) throw new Error('切换当下聊天流出现落库的连接切换消息（U3/U3b 分工破坏）');
  });

  await check('U3b-T2 轻提示短暂展示后自动消失', async () => {
    await waitFor('轻提示自动消失', async () => ((await noticeText(ws)) === '' ? true : null), 6500, 300);
  });

  await check('U3b-T3 重复点同组合不重弹', async () => {
    await openCascade(ws);
    await clickModelItem(ws, 'model-b');
    await sleep(800);
    const t = await noticeText(ws);
    if (t !== '') throw new Error(`重复点同组合误弹：${JSON.stringify(t)}`);
  });

  await check('U3b-T4 A→B→A 切回重新触发', async () => {
    await openCascade(ws);
    await clickModelItem(ws, 'model-a');
    const t = await waitFor('切回 model-a 轻提示', async () => {
      const n = await noticeText(ws);
      return n.includes('模型已切换') ? n : null;
    }, 4000, 150);
    if (!t.includes('模型已切换 为 E2E供应商 / model-a')) throw new Error(`A→B→A 文案=${JSON.stringify(t)}`);
    await waitFor('提示消失后再操作', async () => ((await noticeText(ws)) === '' ? true : null), 6500, 300);
    await openCascade(ws);
    await clickModelItem(ws, 'model-a');
    await sleep(800);
    if ((await noticeText(ws)) !== '') throw new Error('同组合重复点击重弹');
  });

  await check('U3b-T5 连切覆盖：B 后 300ms 内切 A → 文案即时覆盖为最新目标且按新定时消亡', async () => {
    await openCascade(ws);
    await clickModelItem(ws, 'model-b');
    await sleep(300);
    await openCascade(ws);
    await clickModelItem(ws, 'model-a');
    const t = await waitFor('覆盖文案出现', async () => {
      const n = await noticeText(ws);
      return n.includes('model-a') && n.includes('模型已切换') ? n : null;
    }, 4000, 150);
    if (!t.includes('模型已切换 为 E2E供应商 / model-a')) throw new Error(`连切覆盖文案=${JSON.stringify(t)}`);
    await waitFor('按新定时消亡', async () => ((await noticeText(ws)) === '' ? true : null), 6500, 300);
  });

  await check('U3b-T6 展示中切会话立即清空不残留', async () => {
    await openCascade(ws);
    await clickModelItem(ws, 'model-b');
    await waitFor('提示在场', async () => ((await noticeText(ws)) !== '' ? true : null), 4000, 150);
    // 切会话目标：U1 段创建的持久会话（子集跑法下可能未创建——兜底补建）。
    let hasB = await evalExpr(ws, `${cardExpr('U1-B-wsrepo')} !== null`);
    if (!hasB) {
      await evalExpr(ws, `window.claudeLink.createSession('U1-B-wsrepo', { workingDir: null }).then((s) => s.id)`);
      await waitFor('兜底 B 卡片出现', async () => evalExpr(ws, `${cardExpr('U1-B-wsrepo')} !== null`), 8000, 300);
    }
    await clickCardByName(ws, 'U1-B-wsrepo');
    const t = await evalExpr(ws, `(document.querySelector('.notice')?.textContent || '').trim()`);
    if (t !== '') throw new Error(`切会话后提示残留：${JSON.stringify(t)}`);
  });
}

// ══ U4 · 移除「队列任务执行中」条 + 其余四态正常渲染 ═══════════════════════════════
function mkTask(sid, id, paused) {
  const now = new Date().toISOString();
  return {
    id, sessionId: sid, prompt: `队列任务 ${id}`, status: 'pending', sortOrder: 0,
    result: null, costUsd: null, durationMs: null, errorMessage: null,
    startedAt: null, completedAt: null, createdAt: now, updatedAt: now,
    attachments: [], clientMessageId: null, paused: !!paused,
  };
}
async function seedQueue(ws, sid, patch, tasks) {
  await storeDo(ws, 'task', `
    st.overviewReadyBySession[${JSON.stringify(sid)}] = true;
    st.queueState = { sessionId: ${JSON.stringify(sid)}, status: 'standby', standbyReason: null,
      countdownRemaining: 0, intervalSeconds: 1, ...${JSON.stringify(patch)} };
    st.tasks = ${JSON.stringify(tasks)};
    return 'ok';`, '队列状态播种');
  await sleep(250);
}
async function stripProbe(ws) {
  return evalExpr(ws, `(() => {
    const el = document.querySelector('[data-testid="queue-status-strip"]');
    const txt = (document.querySelector('.queue-strip__text')?.textContent || '').trim();
    return { present: !!el && el.offsetParent !== null, text: txt, bar: !!el && !!el.querySelector('.queue-strip__bar') };
  })()`);
}

async function runU4(ws) {
  console.log('\n── U4 移除「队列任务执行中」条与四态保活 ──');
  await waitAppReady(ws);
  await newSession(ws); // 暂态会话 A
  const sid = await activeSessionId(ws);
  if (!sid) throw new Error('无 activeSession');
  await setQueueEnabled(ws, true);

  await check('U4-T1 队列开直发 running：无状态条、整页零「队列任务执行中」', async () => {
    await seedRunning(ws, sid, true);
    await seedQueue(ws, sid, { status: 'running' }, []);
    const s = await stripProbe(ws);
    if (s.present || s.text !== '') throw new Error(`running 态状态条残留：${JSON.stringify(s)}`);
    const body = await evalExpr(ws, `(document.querySelector('.chat-page')?.textContent || '').includes('队列任务执行中')`);
    if (body) throw new Error('聊天页文本含「队列任务执行中」（字面残留）');
  });

  await check('U4-T2 countdown 态照常渲染「队列倒计时 5s · 队列 2 条」+ 进度条', async () => {
    await seedQueue(ws, sid, { status: 'countdown', countdownRemaining: 5, intervalSeconds: 10 }, [mkTask(sid, 't1', false), mkTask(sid, 't2', false)]);
    const s = await stripProbe(ws);
    if (!s.present) throw new Error('countdown 态状态条未渲染');
    if (s.text !== '队列倒计时 5s · 队列 2 条') throw new Error(`倒计时文案=${JSON.stringify(s.text)}`);
    if (!s.bar) throw new Error('countdown 进度条缺失');
  });

  await check('U4-T3 halt_failed 态照常渲染「队列已熔断（回合失败） · 1 条已暂停」+ warn', async () => {
    await seedQueue(ws, sid, { status: 'standby', standbyReason: 'halt_failed' }, [mkTask(sid, 'p1', true)]);
    const s = await stripProbe(ws);
    if (!s.present) throw new Error('halt 态状态条未渲染');
    if (s.text !== '队列已熔断（回合失败） · 1 条已暂停') throw new Error(`熔断文案=${JSON.stringify(s.text)}`);
    const warn = await evalExpr(ws, `!!document.querySelector('.queue-strip__text--warn')`);
    if (!warn) throw new Error('熔断态缺 warn 类');
  });

  await check('U4-T4 paused 态照常渲染「3 条任务已暂停」', async () => {
    await seedQueue(ws, sid, { status: 'standby', standbyReason: null }, [mkTask(sid, 'p1', true), mkTask(sid, 'p2', true), mkTask(sid, 'p3', true)]);
    const s = await stripProbe(ws);
    if (!s.present || s.text !== '3 条任务已暂停') throw new Error(`paused 文案=${JSON.stringify(s)}`);
  });

  await check('U4-T5 running + pausedTasks=3 显式早退 null（不穿透 paused 分支）', async () => {
    await seedQueue(ws, sid, { status: 'running' }, [mkTask(sid, 'p1', true), mkTask(sid, 'p2', true), mkTask(sid, 'p3', true)]);
    const s = await stripProbe(ws);
    if (s.present || s.text !== '') throw new Error(`running 态穿透渲染：${JSON.stringify(s)}`);
  });

  await check('U4-T6 recovering 态照常渲染「队列状态恢复中…」', async () => {
    await storeDo(ws, 'task', `st.overviewReadyBySession[${JSON.stringify(sid)}] = false; return 'ok';`, '恢复门播种');
    await sleep(250);
    const s = await stripProbe(ws);
    if (!s.present || s.text !== '队列状态恢复中…') throw new Error(`recovering 文案=${JSON.stringify(s)}`);
    await storeDo(ws, 'task', `st.overviewReadyBySession[${JSON.stringify(sid)}] = true; return 'ok';`, '恢复门复位');
  });

  await check('U4-T7 队列关：任意状态零状态条（空壳条不回潮）', async () => {
    await setQueueEnabled(ws, false);
    await seedQueue(ws, sid, { status: 'standby' }, [mkTask(sid, 'p1', true)]);
    const s = await stripProbe(ws);
    if (s.present || s.text !== '') throw new Error(`队列关仍渲染：${JSON.stringify(s)}`);
    await setQueueEnabled(ws, true);
  });

  await check('U4-T8 会话切换无残影：B(countdown) ↔ A(running) 文案严格跟随', async () => {
    const sidB = await evalExpr(ws, `window.claudeLink.createSession('U4-B-countdown', { workingDir: null }).then((s) => s.id)`);
    if (!sidB) throw new Error('会话 B 创建失败');
    await waitFor('侧栏出现 B 卡', async () => evalExpr(ws, `${cardExpr('U4-B-countdown')} !== null`), 8000, 300);
    await clickCardByName(ws, 'U4-B-countdown');
    await sleep(700);
    await seedQueue(ws, sidB, { status: 'countdown', countdownRemaining: 3, intervalSeconds: 5 }, [mkTask(sidB, 'b1', false)]);
    let s = await stripProbe(ws);
    if (!s.present || s.text !== '队列倒计时 3s · 队列 1 条') throw new Error(`B countdown=${JSON.stringify(s)}`);
    await newSession(ws); // → 暂态 A
    await sleep(500);
    await seedQueue(ws, sid, { status: 'running' }, []);
    s = await stripProbe(ws);
    if (s.present || s.text !== '') throw new Error(`切回 A(running) 残留 B 文案：${JSON.stringify(s)}`);
    await seedRunning(ws, sid, false);
  });

  await check('U4-T9（TC9）running→standby(halt_interrupted) 动态迁移：running 无条 → 熔断条即时在场', async () => {
    // 前置半：running 播种 → 稳态无条（seedQueue 自带 250ms 沉降，直探即确定态）。
    await seedQueue(ws, sid, { status: 'running' }, []);
    const before = await stripProbe(ws);
    if (before.present || before.text !== '') throw new Error(`running 前置残留：${JSON.stringify(before)}`);
    // 迁移半：running → standby+halt_interrupted 同帧播种 → waitFor 轮询断言熔断条即时
    // 在场且文案含「队列已熔断（已中断）」（迁移即时性：不要求捕获瞬帧，只断言到达稳态）。
    await seedQueue(ws, sid, { status: 'standby', standbyReason: 'halt_interrupted' }, [mkTask(sid, 'h1', true)]);
    const arrived = await waitFor('U4-T9 熔断条即时在场', async () => {
      const p = await stripProbe(ws);
      return p.present && p.text.includes('队列已熔断（已中断）') ? p : null;
    }, 3000, 100);
    if (!arrived.present || !arrived.text.includes('队列已熔断（已中断）')) {
      throw new Error(`迁移后熔断条不在场或文案不符：${JSON.stringify(arrived)}`);
    }
  });

  await check('U4-T11（TC11）countdown→running→countdown 三连播种：中段 running 稳态零条零文案（零闪烁口径）', async () => {
    // 首段 countdown 在场（承接 T8 后队列已开前置）。
    await seedQueue(ws, sid, { status: 'countdown', countdownRemaining: 4, intervalSeconds: 8 }, [mkTask(sid, 'q1', false)]);
    const c1 = await stripProbe(ws);
    if (!c1.present || !c1.text.includes('队列倒计时')) throw new Error(`首段 countdown 未渲染：${JSON.stringify(c1)}`);
    // 中段 running：断言稳态 present===false && text===''（零闪烁口径——不依赖时序快照，
    // waitFor 只等「退场完成」这一稳态成立，不尝试捕获过渡帧）。
    await seedQueue(ws, sid, { status: 'running' }, []);
    await waitFor('U4-T11 running 期状态条退场', async () => {
      const p = await stripProbe(ws);
      return p.present === false && p.text === '' ? true : null;
    }, 3000, 100);
    const mid = await stripProbe(ws);
    if (mid.present !== false || mid.text !== '') throw new Error(`running 中段残留：${JSON.stringify(mid)}`);
    // 末段 countdown 复现（第二轮任务倒计时重新挂条）。
    await seedQueue(ws, sid, { status: 'countdown', countdownRemaining: 6, intervalSeconds: 8 }, [mkTask(sid, 'q1', false)]);
    const c2 = await stripProbe(ws);
    if (!c2.present || !c2.text.includes('队列倒计时')) throw new Error(`末段 countdown 未复现：${JSON.stringify(c2)}`);
    // 收尾还原空闲态（文件既有卫生约定：防失败态/倒计时态泄漏污染 U5+ 前置）。
    await seedQueue(ws, sid, { status: 'standby', standbyReason: null }, []);
  });
}

// ══ U5 · 项目视图 5 条分页 / 更多递增 / 搜索联动 / 批量安全 / 连击封顶 ═══════════════
async function podProbe(ws, label) {
  return evalExpr(ws, `(() => {
    const pod = ${podExpr(label)};
    if (!pod) return null;
    const more = pod.querySelector('.sidebar__pod-more');
    return {
      rows: pod.querySelectorAll('.session-card').length,
      count: (pod.querySelector('.sidebar__group__count')?.textContent || '').trim(),
      more: more ? (more.textContent || '').trim() : null,
      moreKey: more?.getAttribute('data-more-group-key') ?? null,
      names: [...pod.querySelectorAll('.session-card__name')].map((n) => (n.textContent || '').trim()),
    };
  })()`);
}
async function runU5(ws) {
  console.log('\n── U5 项目视图 5 条分页与更多递增 ──');
  await waitAppReady(ws);
  // 播种：proj-alpha 12 条 + proj-beta 8 条（真 IPC 落 ISO profile；命名含搜索关键字）。
  await evalExpr(ws, `(async () => {
    for (let i = 1; i <= 12; i++) await window.claudeLink.createSession('alpha-' + String(i).padStart(2, '0'), { workingDir: ${JSON.stringify(PROJ_ALPHA)} });
    for (let i = 1; i <= 8; i++) await window.claudeLink.createSession('beta-' + String(i).padStart(2, '0'), { workingDir: ${JSON.stringify(PROJ_BETA)} });
    return 'ok';
  })()`);
  await waitFor('侧栏出现 alpha 会话卡', async () => evalExpr(ws, `${cardExpr('alpha-01')} !== null`), 12000, 300);
  await sidebarTab(ws, true); // 项目视图

  await check('U5-T1 非置顶项目默认 5 条：组头计数显总数 12、「更多（还有 7 个）」', async () => {
    const p = await waitFor('alpha pod 出现', async () => podProbe(ws, 'proj-alpha'), 8000, 300);
    if (p.rows !== 5) throw new Error(`默认渲染 ${p.rows} 条 ≠ 5`);
    if (p.count !== '12') throw new Error(`组头计数=${p.count} ≠ 总数 12（误用切片数回归）`);
    if (!p.more || !p.more.includes('还有 7 个')) throw new Error(`更多按钮文案=${JSON.stringify(p.more)}`);
    if (!p.moreKey) throw new Error('更多按钮缺 data-more-group-key');
  });

  await check('U5-T2 连点「更多」按 5 递增：5→10（还有 2 个）→12（按钮消失）', async () => {
    await evalExpr(ws, `(() => { const b = ${podExpr('proj-alpha')}?.querySelector('.sidebar__pod-more'); if (!b) return false; b.click(); return true; })()`);
    await sleep(400);
    let p = await podProbe(ws, 'proj-alpha');
    if (p.rows !== 10 || !p.more.includes('还有 2 个')) throw new Error(`第 1 次点更多：${p.rows} 条 / ${JSON.stringify(p.more)}`);
    await evalExpr(ws, `(() => { const b = ${podExpr('proj-alpha')}?.querySelector('.sidebar__pod-more'); if (!b) return false; b.click(); return true; })()`);
    await sleep(400);
    p = await podProbe(ws, 'proj-alpha');
    if (p.rows !== 12 || p.more !== null) throw new Error(`第 2 次点更多：${p.rows} 条 / more=${JSON.stringify(p.more)}（展满后按钮应消失）`);
  });

  await check('U5-T3 项目间分页独立：alpha 已展满 12，beta 仍 5 条 +「还有 3 个」+ 计数 8', async () => {
    const p = await podProbe(ws, 'proj-beta');
    if (!p) throw new Error('beta pod 未出现');
    if (p.rows !== 5 || p.count !== '8' || !p.more.includes('还有 3 个')) throw new Error(`beta=${JSON.stringify({ rows: p.rows, count: p.count, more: p.more })}`);
  });

  await check('U5-T4 搜索联动：非空搜索全量展示无「更多」；纯空白不展开；清空恢复既有上限', async () => {
    await setSearch(ws, 'alpha');
    let p = await podProbe(ws, 'proj-alpha');
    if (!p || p.rows !== 12 || p.more !== null) throw new Error(`搜索态 alpha=${JSON.stringify({ rows: p?.rows, more: p?.more })}（搜索态仍截断回归）`);
    await setSearch(ws, '   ');
    p = await podProbe(ws, 'proj-alpha');
    if (!p || p.rows !== 12 || p.more !== null) throw new Error(`纯空白搜索=${JSON.stringify({ rows: p?.rows, more: p?.more })}（未 trim 判空回归）`);
    await setSearch(ws, 'beta');
    const pb = await podProbe(ws, 'proj-beta');
    if (!pb || pb.rows !== 8 || pb.more !== null) throw new Error(`搜索态 beta=${JSON.stringify({ rows: pb?.rows, more: pb?.more })}`);
    await setSearch(ws, '');
    p = await podProbe(ws, 'proj-alpha');
    if (!p || p.rows !== 12 || p.more !== null) throw new Error(`清空搜索后 alpha 上限漂移：${JSON.stringify({ rows: p?.rows, more: p?.more })}`);
    const pb2 = await podProbe(ws, 'proj-beta');
    if (!pb2 || pb2.rows !== 5 || !pb2.more.includes('还有 3 个')) throw new Error(`清空搜索后 beta 未恢复 5 条上限：${JSON.stringify({ rows: pb2?.rows, more: pb2?.more })}`);
  });

  await check('U5-T5 批量安全：全选=当前屏幕全部可见行（跨组投影），被「更多」隐藏行绝不入选；展开后新增行纳入', async () => {
    await clickSelector(ws, '.sidebar__multiselect'); // 进批量
    await sleep(400);
    // 全选语义 = collectVisibleSessionIds（全部 pod 当前可见行投影，含 ws-repo / 未选目录等
    // 其余项目组）；断言勾选集合与「屏幕可见行集合」精确相等（隐藏行入选必然破坏相等性）。
    const visibleNamesExpr = `(() => [...document.querySelectorAll('.sidebar .session-card')]
      .map((c) => (c.querySelector('.session-card__name')?.textContent || '').trim()))()`;
    const checkedExpr = `(() => [...document.querySelectorAll('.session-card__check:checked')]
      .map((c) => (c.closest('.session-card')?.querySelector('.session-card__name')?.textContent || '').trim()))()`;
    const selectAll = () => evalExpr(ws, `(() => { const i = document.querySelector('.sidebar__batchbar__all input'); if (!i) return false; i.click(); return true; })()`);
    // 截断态（beta 仅 5 可见、6~8 隐藏）：全选后勾选 = 全部可见行，beta 隐藏行零入选。
    let names = await evalExpr(ws, visibleNamesExpr);
    await selectAll();
    await sleep(300);
    let checked = await evalExpr(ws, checkedExpr);
    if (JSON.stringify([...checked].sort()) !== JSON.stringify([...names].sort())) {
      throw new Error(`截断态全选≠可见行：选中 ${checked.length} / 可见 ${names.length}（越界选取回归）`);
    }
    let pb = await podProbe(ws, 'proj-beta');
    if (pb.rows !== 5 || pb.count !== '8') throw new Error(`前置失效：beta 非截断态（rows=${pb.rows} count=${pb.count}）`);
    // 组内排序 = updatedAt DESC（后建的在前）：隐藏行由「全部 8 - 可见 5」推导，不硬编码名字。
    const hiddenBeta = ['beta-01', 'beta-02', 'beta-03', 'beta-04', 'beta-05', 'beta-06', 'beta-07', 'beta-08']
      .filter((n) => !pb.names.includes(n));
    if (hiddenBeta.length !== 3) throw new Error(`前置失效：隐藏行推导=${JSON.stringify(hiddenBeta)}`);
    if (checked.some((n) => hiddenBeta.includes(n))) throw new Error(`被「更多」隐藏行被误选：${hiddenBeta.join(',')}`);
    // 展开 beta 后新增行纳入全选（5+5 封顶总数 8 → 一次点更多即展满）。
    await evalExpr(ws, `(() => { const b = ${podExpr('proj-beta')}?.querySelector('.sidebar__pod-more'); if (!b) return false; b.click(); return true; })()`);
    await sleep(400);
    names = await evalExpr(ws, visibleNamesExpr);
    await selectAll();
    await sleep(300);
    checked = await evalExpr(ws, checkedExpr);
    if (JSON.stringify([...checked].sort()) !== JSON.stringify([...names].sort())) {
      throw new Error(`展开后全选≠可见行：选中 ${checked.length} / 可见 ${names.length}`);
    }
    pb = await podProbe(ws, 'proj-beta');
    if (pb.rows !== 8 || pb.more !== null) throw new Error(`展开后 beta=${pb.rows} 条 more=${JSON.stringify(pb.more)}（min(5+5, 总数 8)=8 展满语义）`);
    // 折叠组不入选：折叠 alpha pod 后，先清空（全选为翻转语义，折叠收缩守卫后可见行仍全选中）
    // 再重新全选 → 勾选集 = 折叠后的可见行（零 alpha）。
    await evalExpr(ws, `(() => { const h = ${podExpr('proj-alpha')}?.querySelector('.sidebar__group--collapsible'); if (!h) return false; h.click(); return true; })()`);
    await sleep(400);
    names = await evalExpr(ws, visibleNamesExpr);
    await selectAll(); // 清空（此时可见行已全选中）
    await sleep(300);
    await selectAll(); // 重新选取当前可见行
    await sleep(300);
    checked = await evalExpr(ws, checkedExpr);
    if (JSON.stringify([...checked].sort()) !== JSON.stringify([...names].sort())) {
      throw new Error(`折叠态全选≠可见行：选中 ${checked.length} / 可见 ${names.length}`);
    }
    if (checked.some((n) => n.startsWith('alpha-'))) throw new Error(`折叠组行被全选误选：${checked.filter((n) => n.startsWith('alpha-')).join(',')}`);
    // 退出批量（本卷不做真实删除）。
    await clickSelector(ws, '.sidebar__multiselect');
    await sleep(400);
  });

  await check('U5-T6 连击封顶：beta 极快连点 5 次更多 → 展满 8 条、无重复、无负数文案', async () => {
    const r = await evalExpr(ws, `(() => {
      const pod = ${podExpr('proj-beta')};
      const clickMore = () => { const b = pod?.querySelector('.sidebar__pod-more'); if (b) { b.click(); return true; } return false; };
      let clicks = 0;
      for (let i = 0; i < 5; i++) { if (clickMore()) clicks++; }
      return clicks;
    })()`);
    await sleep(400);
    const p = await podProbe(ws, 'proj-beta');
    if (p.rows !== 8) throw new Error(`连击后渲染 ${p.rows} ≠ 8（封顶回归）`);
    if (p.more !== null) throw new Error(`连击后 more=${JSON.stringify(p.more)}（「还有 0 个」/负数回归）`);
    if (new Set(p.names).size !== p.names.length) throw new Error('连击后出现重复会话行');
    log(`     连击实际命中 ${r} 次（后 4 次目标已消失属预期）`);
  });

  await sidebarTab(ws, false); // 回「全部」，收敛后续域前置
}

// ══ U6 · 移除项目头首字母方章 ═══════════════════════════════════════════════════
async function runU6(ws) {
  console.log('\n── U6 项目头首字母方章移除 ──');
  await waitAppReady(ws);
  await ensureBatchOff(ws);
  // 中文目录 + 超长名目录各播种 1 条会话（分组键即目录串）。pod 只在项目视图渲染——
  // 先等会话卡（当前日期视图），再切项目视图等 pod。
  await evalExpr(ws, `(async () => {
    await window.claudeLink.createSession('zh-前端项目', { workingDir: ${JSON.stringify(PROJ_ZH)} });
    await window.claudeLink.createSession('long-超长目录', { workingDir: ${JSON.stringify(PROJ_LONG)} });
    return 'ok';
  })()`);
  await waitFor('中文目录会话卡出现', async () => evalExpr(ws, `${cardExpr('zh-前端项目')} !== null`), 8000, 300);
  await sidebarTab(ws, true);
  await waitFor('中文项目 pod 出现', async () => evalExpr(ws, `${podExpr('前端项目')} !== null`), 8000, 300);

  await check('U6-T1 全项目视图零首字母方章（.sidebar__group__ico 不存在、无 DE/CL/未 前缀）', async () => {
    const s = await evalExpr(ws, `(() => ({
      ico: document.querySelectorAll('.sidebar__group__ico').length,
      initials: [...document.querySelectorAll('.sidebar__group .sidebar__group__name')]
        .map((n) => (n.textContent || '').trim())
        .filter((t) => /^(DE|CL|未)$/.test(t)).length,
    }))()`);
    if (s.ico !== 0) throw new Error(`.sidebar__group__ico 节点 ${s.ico} 个（方章回潮）`);
    if (s.initials !== 0) throw new Error('分组名出现孤立首字母前缀');
  });

  await check('U6-T2 保留项：项目名+总数+折叠箭头完整、head title=完整目录路径', async () => {
    const s = await evalExpr(ws, `(() => {
      const pod = ${podExpr('proj-alpha')};
      const head = pod?.querySelector('.sidebar__group--collapsible');
      if (!head) return null;
      const hr = head.getBoundingClientRect();
      const count = head.querySelector('.sidebar__group__count');
      const chev = head.querySelector('.sidebar__group__chev');
      return {
        name: (head.querySelector('.sidebar__group__name')?.textContent || '').trim(),
        count: (count?.textContent || '').trim(),
        chev: !!chev,
        title: head.getAttribute('title') ?? '',
        countInside: count ? (() => { const c = count.getBoundingClientRect(); return c.right <= hr.right + 0.5 && c.top >= hr.top - 0.5 && c.bottom <= hr.bottom + 0.5; })() : false,
        chevInside: chev ? (() => { const c = chev.getBoundingClientRect(); return c.right <= hr.right + 0.5 && c.top >= hr.top - 0.5 && c.bottom <= hr.bottom + 0.5; })() : false,
      };
    })()`);
    if (!s) throw new Error('proj-alpha pod head 缺失');
    if (s.name !== 'proj-alpha' || s.count !== '12' || !s.chev) throw new Error(`保留项残缺：${JSON.stringify(s)}`);
    if (!s.title.endsWith('proj-alpha')) throw new Error(`head title 非完整路径：${s.title}`);
    if (!s.countInside || !s.chevInside) throw new Error('总数/箭头溢出 head 可视矩形');
  });

  await check('U6-T3 中英目录与超长名均无方章；超长名省略截断不挤出总数与箭头', async () => {
    for (const label of ['前端项目', 'proj-beta', `long-${'x'.repeat(56)}`]) {
      const p = await podProbe(ws, label);
      if (!p) throw new Error(`pod 未出现：${label.slice(0, 20)}…`);
    }
    const s = await evalExpr(ws, `(() => {
      const pod = ${podExpr(`long-${'x'.repeat(56)}`)};
      const head = pod?.querySelector('.sidebar__group--collapsible');
      const name = head?.querySelector('.sidebar__group__name');
      if (!head || !name) return null;
      const nr = name.getBoundingClientRect();
      const cs = getComputedStyle(name);
      const hr = head.getBoundingClientRect();
      const count = head.querySelector('.sidebar__group__count')?.getBoundingClientRect();
      const chev = head.querySelector('.sidebar__group__chev')?.getBoundingClientRect();
      return {
        truncated: name.scrollWidth > name.clientWidth + 1,
        ellipsis: cs.textOverflow === 'ellipsis',
        nowrap: cs.whiteSpace === 'nowrap',
        noOverlap: count && chev ? (nr.right <= count.left + 1 || count.left >= chev.left - 1) : true,
        inside: count && chev ? chev.right <= hr.right + 0.5 : false,
        ico: head.querySelectorAll('.sidebar__group__ico').length,
      };
    })()`);
    if (!s) throw new Error('超长名 pod head 缺失');
    if (s.ico !== 0) throw new Error('超长名分组头仍渲染方章');
    if (!s.truncated || !s.ellipsis || !s.nowrap) throw new Error(`超长名未省略截断：${JSON.stringify(s)}`);
    if (!s.inside) throw new Error('超长名下箭头溢出 head');
    if (!s.noOverlap) throw new Error('超长名与总数/箭头重叠');
  });

  await check('U6-T4 折叠/展开与活跃高亮正常（方章删除未破坏交互）', async () => {
    const headSel = `${podExpr('proj-beta')}?.querySelector('.sidebar__group--collapsible')`;
    await evalExpr(ws, `(() => { const h = ${headSel}; if (!h) return false; h.click(); return true; })()`);
    await sleep(350);
    let st = await evalExpr(ws, `(() => { const h = ${headSel}; return { expanded: h?.getAttribute('aria-expanded'), rows: ${podExpr('proj-beta')}?.querySelectorAll('.session-card').length ?? -1 }; })()`);
    if (st.expanded !== 'false' || st.rows !== 0) throw new Error(`折叠失败：${JSON.stringify(st)}`);
    await evalExpr(ws, `(() => { const h = ${headSel}; if (!h) return false; h.click(); return true; })()`);
    await sleep(350);
    st = await evalExpr(ws, `(() => { const h = ${headSel}; return { expanded: h?.getAttribute('aria-expanded'), rows: ${podExpr('proj-beta')}?.querySelectorAll('.session-card').length ?? -1 }; })()`);
    if (st.expanded !== 'true' || st.rows !== 8) throw new Error(`展开失败：${JSON.stringify(st)}`);
  });

  await sidebarTab(ws, false);
}

// ══ U7 · 会话行时间列 / hover 淡出零位移 / 非法值无 NaN ═══════════════════════════
async function runU7(ws) {
  console.log('\n── U7 会话行时间列恢复 ──');
  await waitAppReady(ws);
  await ensureBatchOff(ws);
  await sidebarTab(ws, false); // 全部视图

  await check('U7-T1 全部视图每行时间可见且为等宽 HH:mm，行 title 含格式化时间', async () => {
    const s = await evalExpr(ws, `(() => {
      const cards = [...document.querySelectorAll('.sidebar .session-card')];
      if (!cards.length) return null;
      return cards.map((c) => {
        const t = c.querySelector('.session-card__time');
        return {
          time: t ? (t.textContent || '').trim() : null,
          variant: t ? getComputedStyle(t).fontVariantNumeric : '',
          title: c.getAttribute('title') ?? '',
          opacity: t ? getComputedStyle(t).opacity : '',
        };
      });
    })()`);
    if (!s || !s.length) throw new Error('侧栏无会话卡');
    for (const [i, r] of s.entries()) {
      if (!/^\d{2}:\d{2}$/.test(r.time ?? '')) throw new Error(`第 ${i + 1} 行时间=${JSON.stringify(r.time)} ≠ HH:mm（今天档）`);
      if (!r.variant.includes('tabular-nums')) throw new Error('时间列未启用等宽数字排版');
      if (!r.title.includes(r.time)) throw new Error(`行 title 缺时间：title=${JSON.stringify(r.title.slice(0, 60))}`);
      if (r.opacity !== '0.85') throw new Error(`静息时间 opacity=${r.opacity} ≠ 0.85`);
    }
  });

  await check('U7-T2 项目视图与置顶分组行同样展示时间（置顶走真 togglePin）', async () => {
    await togglePinUntil(ws, 'alpha-01', true);
    await sidebarTab(ws, true); // 置顶组行在项目视图核验（group-block 形态）
    await waitFor('置顶分组出现', async () => evalExpr(ws, `${pinnedCardExpr('alpha-01')} !== null`), 8000, 300);
    const s = await evalExpr(ws, `(() => {
      const card = ${pinnedCardExpr('alpha-01')};
      const block = card?.closest('.sidebar__pod, .sidebar__group-block');
      return [...(block?.querySelectorAll('.session-card') ?? [])].map((c) => ({
        time: (c.querySelector('.session-card__time')?.textContent || '').trim(),
      }));
    })()`);
    if (!s.length) throw new Error('置顶分组零行');
    for (const r of s) if (!/^\d{2}:\d{2}$/.test(r.time)) throw new Error(`置顶行时间=${JSON.stringify(r.time)}`);
    const proj = await evalExpr(ws, `(() => {
      const pod = ${podExpr('proj-beta')};
      return [...(pod?.querySelectorAll('.session-card') ?? [])].map((c) => (c.querySelector('.session-card__time')?.textContent || '').trim());
    })()`);
    for (const t of proj) if (!/^\d{2}:\d{2}$/.test(t)) throw new Error(`项目视图行时间=${JSON.stringify(t)}`);
    await sidebarTab(ws, false);
  });

  await check('U7-T3 hover 淡出让位零位移：时间 opacity→0、标题 left 与行高偏差 ≤0.5px；键盘 focus 同效', async () => {
    const cardSel = cardExpr('beta-01');
    await mouseMove(ws, 700, 500); // 清 hover 残留
    const before = await evalExpr(ws, `(() => {
      const c = ${cardSel};
      const t = c?.querySelector('.session-card__time');
      const n = c?.querySelector('.session-card__name');
      const cr = c?.getBoundingClientRect();
      return { to: t ? getComputedStyle(t).opacity : null, nx: n?.getBoundingClientRect().left ?? null, ch: cr?.height ?? null };
    })()`);
    const c = await evalExpr(ws, `(() => { const b = ${cardSel}?.getBoundingClientRect(); return b ? { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) } : null; })()`);
    await mouseMove(ws, c.x, c.y);
    await sleep(350);
    const during = await evalExpr(ws, `(() => {
      const c = ${cardSel};
      const t = c?.querySelector('.session-card__time');
      const n = c?.querySelector('.session-card__name');
      const cr = c?.getBoundingClientRect();
      return { to: t ? getComputedStyle(t).opacity : null, nx: n?.getBoundingClientRect().left ?? null, ch: cr?.height ?? null };
    })()`);
    if (during.to !== '0') throw new Error(`hover 时间 opacity=${during.to} ≠ 0（淡出断链）`);
    if (Math.abs(during.nx - before.nx) > 0.5) throw new Error(`hover 标题 left 位移 ${Math.abs(during.nx - before.nx).toFixed(2)}px > 0.5px`);
    if (Math.abs(during.ch - before.ch) > 0.5) throw new Error('hover 行高变化（布局抖动）');
    await evalExpr(ws, `(() => { ${cardSel}?.focus(); return true; })()`);
    await sleep(300);
    const focused = await evalExpr(ws, `(() => { const t = ${cardSel}?.querySelector('.session-card__time'); return t ? getComputedStyle(t).opacity : null; })()`);
    if (focused !== '0') throw new Error(`focus-within 时间 opacity=${focused} ≠ 0`);
    await evalExpr(ws, `(() => { ${cardSel}?.blur(); return true; })()`);
    await mouseMove(ws, 700, 500);
    await sleep(350);
    const after = await evalExpr(ws, `(() => { const t = ${cardExpr('beta-01')}?.querySelector('.session-card__time'); return t ? getComputedStyle(t).opacity : null; })()`);
    if (after !== '0.85') throw new Error(`移出后 opacity=${after} ≠ 0.85（淡出未恢复）`);
  });

  await check('U7-T4 非法 updatedAt：时间空串、零 NaN/Invalid Date 脏文本；恢复后双视图同步刷新', async () => {
    const broken = await storeDo(ws, 'session', `
      const s = st.sessions.find((x) => x.name === 'beta-02');
      if (!s) return null;
      globalThis.__u7orig = s.updatedAt;
      s.updatedAt = 'not-a-date';
      return 'ok';`, '非法时间播种');
    if (broken !== 'ok') throw new Error('beta-02 未找到');
    await sleep(300);
    const s = await evalExpr(ws, `(() => {
      const c = ${cardExpr('beta-02')};
      const t = c?.querySelector('.session-card__time');
      const nav = document.querySelector('.sidebar__sessions');
      return { time: t ? (t.textContent || '').trim() : null, dirty: nav ? /NaN|Invalid Date|undefined/.test(nav.textContent || '') : true };
    })()`);
    if (s.time !== '') throw new Error(`非法值时间=${JSON.stringify(s.time)} ≠ 空串`);
    if (s.dirty) throw new Error('侧栏渲染出 NaN/Invalid Date/undefined 脏文本');
    await storeDo(ws, 'session', `const s = st.sessions.find((x) => x.name === 'beta-02'); s.updatedAt = globalThis.__u7orig; return 'ok';`, '时间还原');
    await sleep(300);
    const restored = await evalExpr(ws, `(() => { const t = ${cardExpr('beta-02')}?.querySelector('.session-card__time'); return (t?.textContent || '').trim(); })()`);
    if (!/^\d{2}:\d{2}$/.test(restored)) throw new Error(`还原失败：${JSON.stringify(restored)}`);
  });

  await check('U7-T5 竞态：置顶行实时更新后时间跨视图同步刷新（置顶组读一致）', async () => {
    // alpha-01 仍处置顶（U7-T2 播种未解除）：更新其 updatedAt 为当前时刻 → 置顶组行即时刷新。
    await storeDo(ws, 'session', `const s = st.sessions.find((x) => x.name === 'alpha-01'); s.updatedAt = new Date().toISOString(); return 'ok';`, '实时更新播种');
    await sidebarTab(ws, true); // 置顶组行在项目视图核验
    await sleep(300);
    const readTime = () => evalExpr(ws, `(() => {
      const c = ${pinnedCardExpr('alpha-01')};
      return c ? (c.querySelector('.session-card__time')?.textContent || '').trim() : null;
    })()`);
    const t = await readTime();
    if (!/^\d{2}:\d{2}$/.test(t ?? '')) throw new Error(`置顶组实时时间=${JSON.stringify(t)}`);
    const title = await evalExpr(ws, `(() => (${pinnedCardExpr('alpha-01')})?.getAttribute('title') ?? '')()`);
    if (!title.includes(t)) throw new Error('置顶行 title 未同步新时间');
    // 还原：解除置顶（不残留给 U8；U8 自行置顶其目标）。
    await togglePinUntil(ws, 'alpha-01', false);
    await sleep(400);
    await sidebarTab(ws, false);
  });
}

// ══ U8 · 左侧 16px 单槽置顶 / 紧急态圆点优先 / 批量 / 零抖动 ═══════════════════════
const PIN_TARGET = 'beta-03';
async function pinRowProbe(ws, name) {
  return evalExpr(ws, `(() => {
    const c = ${cardExpr(name)};
    if (!c) return null;
    const lead = c.querySelector('.session-card__lead');
    const pin = c.querySelector('.session-card__pinbtn');
    const dot = c.querySelector('.session-card__status');
    const ops = c.querySelector('.session-card__ops');
    const lr = lead?.getBoundingClientRect();
    return {
      leadW: lr?.width ?? null,
      pinOpacity: pin ? getComputedStyle(pin).opacity : null,
      pinPe: pin ? getComputedStyle(pin).pointerEvents : null,
      pinTitle: pin?.getAttribute('title') ?? null,
      pinnedClass: pin?.classList.contains('session-card__pinbtn--pinned') ?? false,
      pinColor: pin ? getComputedStyle(pin).color : '',
      dotOpacity: dot ? getComputedStyle(dot).opacity : null,
      dotVisibility: dot ? getComputedStyle(dot).visibility : null,
      dotRunning: c.querySelector('.session-card__status--running') !== null,
      urgent: c.classList.contains('session-card--urgent'),
      opsBtns: ops ? ops.querySelectorAll('button').length : null,
      opsPin: ops ? ops.querySelectorAll('.session-card__pinbtn').length : null,
      nameLeft: c.querySelector('.session-card__name')?.getBoundingClientRect().left ?? null,
    };
  })()`);
}
async function hoverCard(ws, name) {
  const c = await evalExpr(ws, `(() => { const b = ${cardExpr(name)}?.getBoundingClientRect(); return b ? { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) } : null; })()`);
  if (!c) throw new Error(`悬停目标行不存在：${name}`);
  await mouseMove(ws, c.x, c.y);
}
async function pinnedState(ws, name) {
  return storeDo(ws, 'session', `const s = st.sessions.find((x) => x.name === ${JSON.stringify(name)}); return s ? s.pinnedAt != null : null;`, '读置顶态');
}

async function runU8(ws) {
  console.log('\n── U8 单槽置顶重构与双图标消除 ──');
  await waitAppReady(ws);
  await ensureBatchOff(ws);
  await sidebarTab(ws, false);
  await waitFor('目标行出现', async () => evalExpr(ws, `${cardExpr(PIN_TARGET)} !== null`), 8000, 300);
  await mouseMove(ws, 700, 500);

  await check('U8-T1 未置顶空闲非悬停：16px 空槽、可见置顶图标 === 0、旧 pin-mark 类零残留', async () => {
    const s = await pinRowProbe(ws, PIN_TARGET);
    if (Math.abs(s.leadW - 16) > 0.5) throw new Error(`lead 槽宽=${s.leadW} ≠ 16`);
    if (s.pinOpacity !== '0' || s.pinPe !== 'none') throw new Error(`非悬停置顶钮可见：opacity=${s.pinOpacity} pe=${s.pinPe}`);
    const marks = await evalExpr(ws, `document.querySelectorAll('.session-card__pin-mark').length`);
    if (marks !== 0) throw new Error(`旧 .session-card__pin-mark 残留 ${marks} 个`);
  });

  await check('U8-T2 全行扫描：.session-card__ops 内置顶钮恒 === 0、行内可见置顶图标 ≤ 1', async () => {
    const s = await evalExpr(ws, `(() => {
      const cards = [...document.querySelectorAll('.sidebar .session-card')];
      return {
        opsPin: cards.reduce((n, c) => n + c.querySelectorAll('.session-card__ops .session-card__pinbtn').length, 0),
        rowPinMax: Math.max(...cards.map((c) => c.querySelectorAll('.session-card__pinbtn').length)),
        rows: cards.length,
      };
    })()`);
    if (s.opsPin !== 0) throw new Error(`右侧浮层置顶钮共 ${s.opsPin} 个（双图标回归）`);
    if (s.rowPinMax > 1) throw new Error(`单行置顶按钮峰值 ${s.rowPinMax} > 1`);
    if (s.rows === 0) throw new Error('无行可扫');
  });

  await check('U8-T3 未置顶 hover：原地显现唯一置顶钮（title=置顶会话），点击真实置顶', async () => {
    await hoverCard(ws, PIN_TARGET);
    let s = await pinRowProbe(ws, PIN_TARGET);
    if (s.pinOpacity !== '1' || s.pinPe !== 'auto') throw new Error(`hover 后置顶钮未显形：${s.pinOpacity}/${s.pinPe}`);
    if (s.pinTitle !== '置顶会话') throw new Error(`置顶钮 title=${JSON.stringify(s.pinTitle)}`);
    await evalExpr(ws, `(() => { const p = ${cardExpr(PIN_TARGET)}?.querySelector('.session-card__pinbtn'); if (!p) return false; p.click(); return true; })()`);
    const ok = await waitFor('置顶生效（store pinnedAt）', async () => ((await pinnedState(ws, PIN_TARGET)) === true ? true : null), 5000, 200);
    if (!ok) throw new Error('点击置顶钮未生效');
    await mouseMove(ws, 700, 500);
    await sleep(300);
    s = await pinRowProbe(ws, PIN_TARGET);
    if (s.pinOpacity !== '1' || !s.pinnedClass) throw new Error(`已置顶非悬停未常显高亮钮：opacity=${s.pinOpacity} pinned=${s.pinnedClass}`);
    if (s.pinTitle !== '取消置顶') throw new Error(`置顶态 title=${JSON.stringify(s.pinTitle)}`);
  });

  await check('U8-T4 点击取消置顶复原；ops 仅删除钮恒成立', async () => {
    await evalExpr(ws, `(() => { const p = ${cardExpr(PIN_TARGET)}?.querySelector('.session-card__pinbtn'); if (!p) return false; p.click(); return true; })()`);
    const ok = await waitFor('取消置顶生效', async () => ((await pinnedState(ws, PIN_TARGET)) === false ? true : null), 5000, 200);
    if (!ok) throw new Error('点击取消置顶未生效');
    await mouseMove(ws, 700, 500);
    await sleep(300);
    const s = await pinRowProbe(ws, PIN_TARGET);
    if (s.pinOpacity !== '0') throw new Error('取消置顶后非悬停仍显图钉');
    if (s.opsBtns !== 1 || s.opsPin !== 0) throw new Error(`ops 按钮数=${s.opsBtns} pin=${s.opsPin}（≠ 仅删除单钮）`);
  });

  await check('U8-T5 紧急运行态互斥：未置顶 running 静息显圆点、hover 原地切置顶钮（零叠显）', async () => {
    const id = await storeDo(ws, 'session', `const s = st.sessions.find((x) => x.name === ${JSON.stringify(PIN_TARGET)}); st.sessionStatus[s.id] = 'running'; return s.id;`, 'running 态播种');
    await sleep(400);
    await mouseMove(ws, 700, 500);
    await sleep(250);
    let s = await pinRowProbe(ws, PIN_TARGET);
    // running 点带 0.55~1 呼吸动画（opacity 恒波动）——「在场」判据 = 节点渲染且 visibility 可见。
    if (!s.dotRunning || s.dotVisibility !== 'visible') throw new Error(`静息状态点未显：running=${s.dotRunning} visibility=${s.dotVisibility}`);
    if (s.pinOpacity !== '0') throw new Error('静息置顶钮未隐藏（叠显回归）');
    await hoverCard(ws, PIN_TARGET);
    s = await pinRowProbe(ws, PIN_TARGET);
    if (s.pinOpacity !== '1') throw new Error('hover 置顶钮未显形');
    // 隐藏判据 = visibility:hidden（W6 生产补丁：呼吸动画压过静态 opacity，visibility 是
    // keyframes 未声明的属性、普通声明直接生效）或 opacity 已归零（静态点路径）。
    if (!(s.dotVisibility === 'hidden' || s.dotOpacity === '0')) {
      throw new Error(`hover 状态点未隐藏：visibility=${s.dotVisibility} opacity=${s.dotOpacity}（叠显回归）`);
    }
    await storeDo(ws, 'session', `delete st.sessionStatus[${JSON.stringify(id)}]; return 'ok';`, 'running 态清除');
    await mouseMove(ws, 700, 500);
  });

  await check('U8-T6 已置顶紧急态：静息圆点优先（图钉让位）、hover 切高亮取消置顶钮', async () => {
    const id = await storeDo(ws, 'session', `const s = st.sessions.find((x) => x.name === ${JSON.stringify(PIN_TARGET)}); st.sessionStatus[s.id] = 'running'; return s.id;`, 'running 态播种');
    await togglePinUntil(ws, PIN_TARGET, true);
    await sleep(500);
    await mouseMove(ws, 700, 500);
    await sleep(250);
    let s = await pinRowProbe(ws, PIN_TARGET);
    if (!s.urgent) throw new Error('已置顶 running 行缺 session-card--urgent 语义类');
    if (s.dotVisibility !== 'visible' || s.pinOpacity !== '0') {
      throw new Error(`紧急静息优先级破坏：dot.visibility=${s.dotVisibility} pin=${s.pinOpacity}（图钉盖告警回归）`);
    }
    await hoverCard(ws, PIN_TARGET);
    s = await pinRowProbe(ws, PIN_TARGET);
    if (s.pinOpacity !== '1' || s.pinTitle !== '取消置顶') throw new Error(`紧急 hover 未切取消置顶钮：${s.pinOpacity}/${s.pinTitle}`);
    if (!(s.dotVisibility === 'hidden' || s.dotOpacity === '0')) {
      throw new Error(`紧急 hover 圆点未让位：visibility=${s.dotVisibility} opacity=${s.dotOpacity}`);
    }
    await togglePinUntil(ws, PIN_TARGET, false);
    await storeDo(ws, 'session', `delete st.sessionStatus[${JSON.stringify(id)}]; return 'ok';`, 'running 态清除');
    await sleep(400);
    await mouseMove(ws, 700, 500);
  });

  await check('U8-T7 几何：未/已置顶 × 静息/悬停 4 态标题 left 偏差 ≤0.5px、槽宽恒 16px', async () => {
    const left = async (hover) => {
      if (hover) await hoverCard(ws, PIN_TARGET); else { await mouseMove(ws, 700, 500); await sleep(250); }
      const s = await pinRowProbe(ws, PIN_TARGET);
      if (Math.abs(s.leadW - 16) > 0.5) throw new Error(`lead 槽宽漂移：${s.leadW}`);
      return s.nameLeft;
    };
    const l1 = await left(false); // 未置顶静息
    const l2 = await left(true);  // 未置顶悬停
    await togglePinUntil(ws, PIN_TARGET, true);
    await sleep(400);
    const l3 = await left(false); // 已置顶静息
    const l4 = await left(true);  // 已置顶悬停
    const deltas = [l2, l3, l4].map((x) => Math.abs(x - l1));
    log(`     4 态标题 left 实测 Δ ≤ ${Math.max(...deltas).toFixed(2)}px`);
    if (Math.max(...deltas) > 0.5) throw new Error(`标题 left 偏差 ${Math.max(...deltas).toFixed(2)}px > 0.5px`);
    await togglePinUntil(ws, PIN_TARGET, false);
    await sleep(400);
  });

  await check('U8-T8 批量模式：复选框接管、置顶钮零渲染；退出即恢复常显', async () => {
    await togglePinUntil(ws, PIN_TARGET, true);
    await sleep(400);
    await mouseMove(ws, 700, 500);
    await clickSelector(ws, '.sidebar__multiselect');
    await sleep(400);
    let s = await pinRowProbe(ws, PIN_TARGET);
    const checkVisible = await evalExpr(ws, `(() => { const c = ${cardExpr(PIN_TARGET)}; return !!c?.querySelector('.session-card__check'); })()`);
    if (!checkVisible) throw new Error('批量模式复选框未接管');
    if (s.pinOpacity !== null) throw new Error(`批量模式置顶钮仍渲染（应 v-if 卸载）：opacity=${s.pinOpacity}`);
    await clickSelector(ws, '.sidebar__multiselect');
    await sleep(400);
    s = await pinRowProbe(ws, PIN_TARGET);
    if (s.pinOpacity !== '1' || s.pinTitle !== '取消置顶') throw new Error(`退出批量未恢复常显：${s.pinOpacity}/${s.pinTitle}`);
    await togglePinUntil(ws, PIN_TARGET, false);
    await sleep(400);
  });
}

// ══ U9 · 侧栏中断按钮移除 / ops 仅删除 / 会话内中断与 Esc 完好 ═════════════════════
async function interruptSweep(ws, tag, batchCtx = false) {
  const s = await evalExpr(ws, `(() => {
    const cards = [...document.querySelectorAll('.sidebar .session-card')];
    return {
      interrupt: document.querySelectorAll('.session-card__interrupt').length,
      holdingOps: document.querySelectorAll('.session-card__ops--holding').length,
      opsShape: cards.map((c) => {
        const ops = c.querySelector('.session-card__ops');
        if (!ops) return null;
        const btns = [...ops.querySelectorAll('button')];
        return { n: btns.length, allDelete: btns.every((b) => b.classList.contains('session-card__delete')) };
      }),
      runningDot: document.querySelectorAll('.session-card__status--running').length,
      retryDot: document.querySelectorAll('.session-card__status--retrying').length,
    };
  })()`);
  if (s.interrupt !== 0) throw new Error(`${tag}：侧栏中断钮 ${s.interrupt} 个（回潮）`);
  if (s.holdingOps !== 0) throw new Error(`${tag}：session-card__ops--holding 残留 ${s.holdingOps}`);
  for (const [i, r] of s.opsShape.entries()) {
    if (batchCtx) {
      // 批量模式：ops 整组 v-if 卸载（删除钮批量不可达防误杀）——缺席才是契约形态。
      if (r !== null) throw new Error(`${tag}：批量模式下第 ${i + 1} 行 ops 仍渲染（批量可达删除钮回归）`);
    } else {
      if (r === null) throw new Error(`${tag}：第 ${i + 1} 行 ops 缺失（v-if !batchMode 断链）`);
      if (r.n !== 1 || !r.allDelete) throw new Error(`${tag}：第 ${i + 1} 行 ops=${r.n} 按钮 allDelete=${r.allDelete}（≠ 仅删除单钮）`);
    }
  }
  return s;
}

async function runU9(ws) {
  console.log('\n── U9 侧栏会话行中断按钮移除 ──');
  await waitAppReady(ws);
  await ensureBatchOff(ws);
  await sidebarTab(ws, false);
  // 播种：alpha-01 running、alpha-02 retrying（红闪瞬态）。
  await storeDo(ws, 'session', `
    const a = st.sessions.find((x) => x.name === 'alpha-01');
    const b = st.sessions.find((x) => x.name === 'alpha-02');
    if (!a || !b) return null;
    st.sessionStatus[a.id] = 'running';
    st.apiRetryInfo[b.id] = { retryCount: 1, retryLimit: 3, stopping: false, errorStatus: 502, error: 'e2e' };
    return 'ok';`, 'running/retrying 播种');
  await sleep(400);

  await check('U9-T1 running/retrying 行静息态：零中断钮、ops 恰 1 删除钮、状态圆点保留', async () => {
    const s = await interruptSweep(ws, '静息');
    if (s.runningDot < 1) throw new Error('running 状态圆点丢失');
    if (s.retryDot < 1) throw new Error('retrying 状态圆点丢失');
  });

  await check('U9-T2 hover / focus 全交互态零中断钮（全部视图扫描）', async () => {
    await hoverCard(ws, 'alpha-01');
    await interruptSweep(ws, 'hover');
    await evalExpr(ws, `(() => { ${cardExpr('alpha-01')}?.focus(); return true; })()`);
    await sleep(250);
    await interruptSweep(ws, 'focus-within');
    await evalExpr(ws, `(() => { ${cardExpr('alpha-01')}?.blur(); return true; })()`);
    await mouseMove(ws, 700, 500);
  });

  await check('U9-T3 项目/置顶全分组零中断钮；后台运行行点进会话内立即可中断 + Esc 完好', async () => {
    await togglePinUntil(ws, 'alpha-03', true);
    await sleep(400);
    await sidebarTab(ws, true);
    await interruptSweep(ws, '项目视图');
    const pinned = await waitFor('置顶分组行出现', async () => evalExpr(ws, `${pinnedCardExpr('alpha-03')} !== null`), 8000, 300);
    if (!pinned) throw new Error('置顶分组未出现（U9-T3 前置失败）');
    await interruptSweep(ws, '置顶分组');
    await sidebarTab(ws, false);
    // 后台运行会话侧栏无钮（已扫）；点进会话 → 会话内底部长按中断钮在场（中断收口会话内）。
    // 播种 runningSessions（sending 源）——U9 前置只播了展示态 sessionStatus。
    await storeDo(ws, 'session', `const s = st.sessions.find((x) => x.name === 'alpha-01'); st.runningSessions = [s.id]; return 'ok';`, 'alpha-01 running 播种');
    await sleep(300);
    await clickCardByName(ws, 'alpha-01');
    const inChat = await waitFor('会话内中断钮在场', async () => evalExpr(ws,
      `(() => { const a = document.querySelector('.chat-input__footer-right .ctl__btn--abort'); return !!a && a.offsetParent !== null; })()`), 5000, 200);
    if (!inChat) throw new Error('进入运行会话后，会话内中断入口缺失');
    // Esc 急停通道完好：派发 Esc → markStopped → 侧栏/会话运行态解除。
    await evalExpr(ws, `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), true`);
    const cleared = await waitFor('Esc 急停清 running', async () => storeDo(ws, 'session',
      `return !st.runningSessions.includes(st.sessions.find((x) => x.name === 'alpha-01').id);`, '读 running'), 4000, 200);
    if (!cleared) throw new Error('Esc 急停未清除运行态');
  });

  await check('U9-T4 批量模式零中断残留；清理播种状态', async () => {
    await clickSelector(ws, '.sidebar__multiselect');
    await sleep(400);
    await interruptSweep(ws, '批量模式', true);
    await clickSelector(ws, '.sidebar__multiselect');
    await sleep(300);
    await ensureBatchOff(ws);
    await storeDo(ws, 'session', `
      const a = st.sessions.find((x) => x.name === 'alpha-01');
      const b = st.sessions.find((x) => x.name === 'alpha-02');
      delete st.sessionStatus[a.id];
      delete st.apiRetryInfo[b.id];
      return 'ok';`, '播种状态清理');
    await togglePinUntil(ws, 'alpha-03', false);
    await sleep(400);
    await mouseMove(ws, 700, 500);
  });
}

// ══ U10 · CLI 诊断弹窗冗余小标题移除 ═══════════════════════════════════════════
async function cliDialogProbe(ws) {
  return evalExpr(ws, `(() => {
    const mask = document.querySelector('.cli-diag-mask');
    if (!mask) return null;
    const labels = [...mask.querySelectorAll('.cli-diag__label')].map((l) => (l.textContent || '').trim());
    const val = mask.querySelector('.cli-diag__val');
    return {
      title: (mask.querySelector('.cli-diag__title')?.textContent || '').trim(),
      labels,
      standaloneCliLabel: labels.some((t) => t === 'Claude Code CLI'),
      valText: (val?.textContent || '').trim(),
      redetect: !!mask.querySelector('.cli-diag__redetect'),
      redetectDisabled: mask.querySelector('.cli-diag__redetect')?.disabled ?? null,
      sections: mask.querySelectorAll('.cli-diag__section').length,
      bodyHasCliWord: (mask.querySelector('.cli-diag__body')?.textContent || '').includes('Claude Code CLI'),
    };
  })()`);
}

async function runU10(ws) {
  console.log('\n── U10 CLI 诊断弹窗小标题移除 ──');
  await waitAppReady(ws);
  await enterConfig(ws);
  // 播种全局 workingDirectory（ISO profile 默认无全局工作目录 → 原生 settings 诊断节不渲染，
  // 「节小标题 === 2」在该环境下不可达）：播种后经「重新检测」真链路拉诊断（只读 IPC）。
  await storeDo(ws, 'config', `st.config.workingDirectory = ${JSON.stringify(REPO_ROOT)}; return 'ok';`, '全局工作目录播种');
  await clickSelector(ws, '[data-testid="cli-diag-entry"]');
  await waitFor('CLI 诊断弹窗打开', async () => evalExpr(ws, `!!document.querySelector('.cli-diag-mask')`), 6000, 250);
  await waitFor('三态检测出结果（退出正在检测）', async () => {
    const s = await cliDialogProbe(ws);
    return s && !s.valText.includes('正在检测') ? s : null;
  }, 20000, 300);
  // 经「重新检测」刷新诊断节（reDetectCli → loadNativeSettingsDiagnostic(workingDir)）。
  await clickSelector(ws, '.cli-diag__redetect');
  await waitFor('重检出结果', async () => {
    const s = await cliDialogProbe(ws);
    return s && !s.valText.includes('正在检测') ? s : null;
  }, 20000, 300);
  await sleep(400);

  await check('U10-T1 主标题保留「CLI 与数据存储目录」；第一节零「Claude Code CLI」小标题', async () => {
    const s = await cliDialogProbe(ws);
    if (s.title !== 'CLI 与数据存储目录') throw new Error(`主标题=${JSON.stringify(s.title)}`);
    if (s.standaloneCliLabel) throw new Error('冗余小标题「Claude Code CLI」仍在场');
    // 期望节小标题恒 ∈ {配置与数据存储目录, Claude Code 原生 settings 诊断}；两节都加载时
    // 恰 2 个且顺序稳定（ISO 环境诊断节可能因 getNativeSettingsDiagnostic 返回空而不渲染，
    // 此时按「在场节全对 + 被删小标题绝迹」口径判定，模板结构由 tdd-u10 静态卷钉死）。
    const expected = ['配置与数据存储目录', 'Claude Code 原生 settings 诊断'];
    const stranger = s.labels.filter((t) => !expected.includes(t));
    if (stranger.length > 0) throw new Error(`出现非预期节小标题：${JSON.stringify(stranger)}`);
    if (s.labels.length === 2 && (s.labels[0] !== expected[0] || s.labels[1] !== expected[1])) {
      throw new Error(`节小标题顺序/文案异常：${JSON.stringify(s.labels)}`);
    }
    log(`     节小标题实测 ${JSON.stringify(s.labels)}（诊断节${s.labels.length === 2 ? '已加载' : '本环境未渲染，按容错口径判定'}）`);
    if (!s.redetect || s.redetectDisabled) throw new Error('重新检测按钮缺失或仍禁用');
  });

  await check('U10-T2 三态结果行与三态文案形态保留（已安装/未检测到二选一在场）', async () => {
    const s = await cliDialogProbe(ws);
    const okState = s.valText.includes('Claude Code CLI 已安装');
    const missState = s.valText.includes('未检测到 Claude Code CLI');
    if (!okState && !missState) throw new Error(`检测结果行形态异常：${JSON.stringify(s.valText.slice(0, 80))}`);
    if (!s.bodyHasCliWord) throw new Error('三态文案字面（Claude Code CLI 已安装/未检测到）丢失');
  });

  await check('U10-T3 连续 2 次「重新检测」往返：无冗余小标题回潮、弹窗可正常关闭', async () => {
    for (let i = 1; i <= 2; i++) {
      await clickSelector(ws, '.cli-diag__redetect');
      await waitFor(`第 ${i} 轮重检出结果`, async () => {
        const s = await cliDialogProbe(ws);
        return s && !s.valText.includes('正在检测') ? s : null;
      }, 20000, 300);
      const s = await cliDialogProbe(ws);
      if (s.standaloneCliLabel) throw new Error(`第 ${i} 轮重检后冗余小标题回潮`);
      const stranger = s.labels.filter((t) => !['配置与数据存储目录', 'Claude Code 原生 settings 诊断'].includes(t));
      if (stranger.length > 0) throw new Error(`第 ${i} 轮重检后非预期小标题：${JSON.stringify(stranger)}`);
    }
    await clickSelector(ws, '.cli-diag__close');
    await waitFor('弹窗关闭', async () => evalExpr(ws, `!document.querySelector('.cli-diag-mask')`), 5000, 200);
    // 重开复核一遍（往返切换后状态不粘连）。
    await clickSelector(ws, '[data-testid="cli-diag-entry"]');
    await waitFor('弹窗重开', async () => evalExpr(ws, `!!document.querySelector('.cli-diag-mask')`), 6000, 250);
    await waitFor('重开后出结果', async () => {
      const s = await cliDialogProbe(ws);
      return s && !s.valText.includes('正在检测') ? s : null;
    }, 20000, 300);
    const s = await cliDialogProbe(ws);
    if (s.standaloneCliLabel) throw new Error(`重开后冗余小标题回潮：labels=${JSON.stringify(s.labels)}`);
    await clickSelector(ws, '.cli-diag__close');
    await waitFor('复检后关闭', async () => evalExpr(ws, `!document.querySelector('.cli-diag-mask')`), 5000, 200);
  });

  await backToChat(ws);
}

// ══ U11 · 输入框内层聚焦框移除 + 附件分隔线 ═════════════════════════════════════
async function taProbe(ws) {
  return evalExpr(ws, `(() => {
    const ta = document.querySelector('[data-testid="chat-input-textarea"]');
    if (!ta) return null;
    const cs = getComputedStyle(ta);
    const shell = document.querySelector('.chat-composer');
    return {
      outline: cs.outlineStyle,
      shadow: cs.boxShadow,
      border: cs.borderColor,
      borderW: cs.borderTopWidth,
      shellShadow: shell ? getComputedStyle(shell).boxShadow : null,
    };
  })()`);
}
async function dividerProbe(ws) {
  return evalExpr(ws, `(() => {
    const list = document.querySelector('.attachment-draft-list');
    if (!list) return { list: false, divider: 0, cards: 0 };
    return {
      list: true,
      divider: list.querySelectorAll('.attachment-draft-list__divider').length,
      cards: list.querySelectorAll('.att-card').length,
      h: list.querySelector('.attachment-draft-list__divider')?.getBoundingClientRect().height ?? null,
      borderW: getComputedStyle(list).borderTopWidth,
    };
  })()`);
}
function fakeAttachment(sid, i) {
  return {
    id: `att-e2e-${sid.slice(0, 6)}-${i}`, sessionId: sid, kind: 'file',
    filename: `e2e-fixture-${i}.txt`, mimeType: 'text/plain', sizeBytes: 120 + i,
    previewAvailable: false, status: 'draft',
  };
}

async function runU11(ws) {
  console.log('\n── U11 内层聚焦框移除与附件分隔线 ──');
  await waitAppReady(ws);
  await newSession(ws); // 干净暂态会话（0 消息、无附件）
  const sid = await activeSessionId(ws);

  await check('U11-T1 点击聚焦 textarea：内层零 outline/零 boxShadow/边框透明；外层浮岛唯一聚焦柔晕', async () => {
    const c = await centerOf(ws, '[data-testid="chat-input-textarea"]');
    await mouseMove(ws, c.x, c.y);
    await mousePress(ws, c.x, c.y);
    await mouseRelease(ws, c.x, c.y);
    await sleep(300);
    const s = await taProbe(ws);
    if (!s) throw new Error('textarea 不存在');
    if (s.outline !== 'none') throw new Error(`内层 outline=${s.outline} ≠ none（双套框回归）`);
    if (s.shadow !== 'none') throw new Error(`内层 boxShadow=${s.shadow} ≠ none`);
    if (s.borderW !== '0px' && !/rgba\(0, 0, 0, 0\)/.test(s.border)) throw new Error(`内层边框未透明：${s.border}/${s.borderW}`);
    if (s.shellShadow === 'none') throw new Error('外层浮岛聚焦柔晕丢失（唯一聚焦反馈断链）');
    const focused = await evalExpr(ws, `document.activeElement === document.querySelector('[data-testid="chat-input-textarea"]')`);
    if (!focused) throw new Error('点击后 textarea 未获焦');
  });

  await check('U11-T2 键盘 Tab 聚焦 textarea：同样零内层框（:focus-visible 覆写生效）', async () => {
    // 先 Shift+Tab 离开（键盘导航起点），再 Tab 回来 → :focus-visible 判定成立。
    await keyTap(ws, 'Shift', 'ShiftLeft', 16);
    await keyTap(ws, 'Tab', 'Tab', 9);
    await sleep(200);
    await keyTap(ws, 'Tab', 'Tab', 9);
    await sleep(300);
    const s = await taProbe(ws);
    if (!s) throw new Error('textarea 不存在');
    if (s.outline !== 'none' || s.shadow !== 'none') {
      throw new Error(`键盘聚焦内层框回归：outline=${s.outline} shadow=${String(s.shadow).slice(0, 60)}`);
    }
  });

  await check('U11-T3 无附件：分隔线 0、零占位、附件容器无边框', async () => {
    const s = await dividerProbe(ws);
    if (s.list) throw new Error('无附件时附件容器仍渲染（v-if 断链）');
    if (s.divider !== 0) throw new Error('无附件时分隔线残留');
  });

  await check('U11-T4 附件 0→1→3→0：分隔线恰 0→1→1→0，高度 ≤2px，容器零 border', async () => {
    await storeDo(ws, 'chatDraft', `st.attachmentsBySession[${JSON.stringify(sid)}] = [${JSON.stringify(fakeAttachment(sid, 1))}]; return 'ok';`, '附件 1 播种');
    await sleep(350);
    let d = await dividerProbe(ws);
    if (!d.list || d.cards !== 1 || d.divider !== 1) throw new Error(`1 附件：${JSON.stringify(d)}`);
    if (d.h === null || d.h > 2) throw new Error(`分隔线高度=${d.h} > 2px`);
    if (d.borderW !== '0px') throw new Error(`附件容器出现满宽边框：border-top=${d.borderW}`);
    await storeDo(ws, 'chatDraft', `const l = st.attachmentsBySession[${JSON.stringify(sid)}]; l.push(${JSON.stringify(fakeAttachment(sid, 2))}, ${JSON.stringify(fakeAttachment(sid, 3))}); return 'ok';`, '附件 3 播种');
    await sleep(350);
    d = await dividerProbe(ws);
    if (d.cards !== 3 || d.divider !== 1) throw new Error(`3 附件：cards=${d.cards} divider=${d.divider}（逐附件重复渲染回归）`);
    // 逐个点 × 移除（真组件动作 → store 移除 → 分隔线随 v-if 同步卸载）。
    for (let i = 3; i >= 1; i--) {
      await evalExpr(ws, `(() => { const b = [...document.querySelectorAll('.att-card__remove')].pop(); if (!b) return false; b.click(); return true; })()`);
      await sleep(300);
    }
    d = await dividerProbe(ws);
    if (d.list || d.divider !== 0) throw new Error(`清空后：${JSON.stringify(d)}（分隔线/容器残留）`);
  });

  await check('U11-T5 竞态：附件会话 B ↔ 无附件会话 A 快切，分隔线即时同步零残留', async () => {
    const sidB = await evalExpr(ws, `window.claudeLink.createSession('U11-B-附件', { workingDir: null }).then((s) => s.id)`);
    await storeDo(ws, 'chatDraft', `st.attachmentsBySession[${JSON.stringify(sidB)}] = [${JSON.stringify(fakeAttachment(sidB, 9))}]; return 'ok';`, 'B 附件播种');
    await waitFor('B 卡片出现', async () => evalExpr(ws, `${cardExpr('U11-B-附件')} !== null`), 8000, 300);
    await clickCardByName(ws, 'U11-B-附件');
    let d = await dividerProbe(ws);
    if (!d.list || d.divider !== 1) throw new Error(`切 B（有附件）：${JSON.stringify(d)}`);
    await newSession(ws); // → A（无附件）
    d = await dividerProbe(ws);
    if (d.list || d.divider !== 0) throw new Error(`切 A（无附件）残留：${JSON.stringify(d)}`);
  });

  await check('U11-T6 设置页表单键盘焦点环完好（全局 main.css 未受组件覆写波及）', async () => {
    await enterConfig(ws);
    await keyTap(ws, 'Tab', 'Tab', 9); // 键盘导航 → 首个可聚焦元素获 :focus-visible 焦点环
    await sleep(300);
    const s = await evalExpr(ws, `(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return null;
      const cs = getComputedStyle(el);
      return { tag: el.tagName, cls: el.className.slice(0, 40), outline: cs.outlineStyle, outlineW: cs.outlineWidth, shadow: cs.boxShadow };
    })()`);
    if (!s) throw new Error('Tab 后无聚焦元素');
    const ringOn = (s.outline !== 'none' && parseFloat(s.outlineW) > 0) || (s.shadow !== 'none');
    if (!ringOn) throw new Error(`设置页键盘焦点环丢失：${JSON.stringify(s)}（全局焦点环被波及回归）`);
    await backToChat(ws);
  });
}

// ── 编排 ──
const DOMAINS = { U1: runU1, U2: runU2, U3b: runU3b, U4: runU4, U5: runU5, U6: runU6, U7: runU7, U8: runU8, U9: runU9, U10: runU10, U11: runU11 };
function parsePoints(argv) {
  const arg = argv.find((a) => a.startsWith('--point='));
  if (!arg) return Object.keys(DOMAINS);
  const raw = arg.slice('--point='.length).split(',').map((s) => s.trim()).filter(Boolean);
  for (const p of raw) if (!DOMAINS[p]) throw new PreconditionError(`未知 --point 值：${p}（合法 U1/U2/U3b/U4..U11 或逗号子集）`);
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
  console.log(`=== UI Polish 8items CDP E2E（点：${points.join(' → ')}）===`);
  let ws = null;
  try {
    ws = await bootApp();
    for (const p of points) {
      try {
        await DOMAINS[p](ws);
      } catch (e) {
        fail++;
        log(`  ❌ 点 ${p} 中途异常 — ${e.message}`);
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
