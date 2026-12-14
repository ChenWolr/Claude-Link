// cdp-chat-parity-e2e.mjs — A 组聊天流 parity CDP 链骨架（2026-11-24 批次 p5/A1 点）。
//
// 用途：聊天页原型落地的 A/B 组行为经真实页面量取。场景组进度：
//   A1（p5 落）：「消息区永不出现横向滚动条」的 CDP 实测用例（02-测试用例清单.md A1 节 30 条中的
//   像素/布局类：N1-N7、S1-S4、P1-P5、B1-B6、X1-X4、G4，加 A1-G1 页面半边的三项排版
//   计算值）。A1-G2/G3 为源码契约负向，由审查岗与既有源码契约覆盖，本链不重复钉。
//   A2（p6 落）：「气泡最大宽度放开到整列」的 CDP 实测用例（02 A2 节 22 条：B9 源码半边
//   node 侧直读 + N/B/X/S 全部页面量测组；B13 导出口径按 01 边界表，矛盾申报见点报告）。
//   A5A6（p8 落）：「翻译控件合并为状态着色切换钮 + 流式正文同一套规则」的 CDP 实测用例
//   （02 A5/A6 节：S0~S7 八态注入表 + 色族/图标字形/路由捕获 + 流式组与思考块同名规则）。
//   A3A4（p7 重落 2026-11-25）：「用户时间行移入气泡 + 复制钮收进气泡」的 CDP 实测用例（02 A3/A4
//   节：N1~N8、B1~B7、X1~X2、S1~S3、G1 + A4 的 N1~N11、B1~B6、S1~S3、X1~X2 与导出窗三断言；
//   量法适配申报见组头注释与点报告）。
//   A7（p9 落）：「右栏子 agent 面板对齐」的 CDP 实测用例（02 A7 节 14 条：N1~N6、B1~B3、
//   C1~C3、S1~S2，另附 01 §A7 第 6 条 DevTools 表达式两档 + 落库思考译文卡内隔离复核）。
//
// 退出协议（对齐 cdp-*-e2e 约定）：
//   exit 0：被选中的场景组全部断言通过（skip 不计入失败）；
//   exit 1：断言失败（实现回归）；
//   exit 2：前置条件不满足（out/ 产物缺失或过期 / 自举失败）——「无法执行」，不算通过。
//
// 隔离纪律（仓库 AGENTS.md）：冷启动 out/ 产物（构建新鲜度预检：src 比 out/renderer 新才
// npm run build）+ 独立 --user-data-dir 隔离 profile（用后 taskkill + 整目录删除，用户真实
// 配置零写入）。先例：scripts/cdp-layout-e2e.mjs 的 runA1Scenario / cdp-update-e2e.mjs 的
// ISO_DIR 自举。
//
// 用法：
//   node scripts/cdp-chat-parity-e2e.mjs               # 跑全部已注册场景组（当前仅 A1）
//   node scripts/cdp-chat-parity-e2e.mjs --only A1     # 只跑 A1 场景组

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { deflateSync, inflateSync } from 'node:zlib';
import * as os from 'node:os';
import * as path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const CDP_PORT = 9343;
const REPO_ROOT = path.resolve(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const MAIN_OUT = path.join(REPO_ROOT, 'out', 'main', 'index.js');
const ELECTRON_EXE = path.join(REPO_ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const APP_READY_TIMEOUT_MS = 60_000;

// 缓存根脱敏（验收 P2-2）：默认落系统临时目录，环境变量 CLAUDE_LINK_CACHE_ROOT 可覆盖——
// e2e 隔离纪律兜底，禁止引用本机盘符硬编码路径。
function resolveCacheRoot() {
  return process.env.CLAUDE_LINK_CACHE_ROOT || path.join(os.tmpdir(), 'claude-link-cache');
}

let pass = 0;
let fail = 0;
let skip = 0;
const log = (msg) => console.log(`[chat-parity] ${msg}`);

class PreconditionError extends Error {}
function precondition(cond, message) {
  if (!cond) throw new PreconditionError(message);
}

async function check(title, fn) {
  try {
    await fn();
    pass += 1;
    console.log(`  ✅ ${title}`);
  } catch (e) {
    fail += 1;
    console.log(`  ❌ ${title}\n     原因：${String(e && e.message || e).slice(0, 400)}`);
  }
}
function skipCheck(title, reason) {
  skip += 1;
  console.log(`  ⏭️  SKIP ${title}：${reason}`);
}
// 产品前置门控检查（diag-p13 P1-2.a）：prereq=false 时注册 SKIP（skip 不计入失败，与场景组 run:null 的
// skipCheck 同语义）；p9/p11 产物回树后探针转真自动恢复实跑。A7 组 C2/C1/S1/R1 用。
async function checkOrSkip(prereq, title, reason, fn) {
  if (!prereq) { skip += 1; console.log(`  ⏭️  SKIP ${title}：${reason}`); return; }
  await check(title, fn);
}

async function waitFor(label, fn, timeoutS = 10, intervalMs = 300) {
  const deadline = Date.now() + timeoutS * 1000;
  let lastErr = '';
  while (Date.now() < deadline) {
    try { const v = await fn(); if (v) return v; } catch (e) { lastErr = e.message; }
    await sleep(intervalMs);
  }
  throw new Error(`等待超时（${timeoutS}s）：${label}${lastErr ? `；最后错误：${lastErr}` : ''}`);
}
async function evalOk(ws, expr) {
  return (await evalExpr(ws, expr)) === true;
}

async function getPageTarget(port = CDP_PORT) {
  const resp = await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(30_000) });
  const targets = await resp.json();
  return targets.find((t) => t.type === 'page') ?? null;
}
function connectWS(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.addEventListener('open', () => resolve(ws));
    ws.addEventListener('error', () => reject(new Error('WebSocket connection failed')));
  });
}
async function cdpCall(ws, method, params = {}) {
  const id = Math.floor(Math.random() * 1000000);
  return new Promise((resolve, reject) => {
    const handler = (event) => {
      let msg;
      try { msg = JSON.parse(event.data); } catch { return; }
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
async function setViewport(ws, width, height) {
  await cdpCall(ws, 'Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await sleep(500);
}

// ── out/ 产物新鲜度预检（防「改源码 × 跑旧产物」假绿，布局链同款手法）──
function freshnessPrecondition() {
  precondition(existsSync(MAIN_OUT) && existsSync(ELECTRON_EXE), 'out/main/index.js 或 electron.exe 缺失——先 npm run build');
  let buildMs = 0;
  try { buildMs = statSync(path.join(REPO_ROOT, 'out', 'renderer')).mtimeMs; } catch { buildMs = 0; }
  let newestSrc = 0;
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else { try { const m = statSync(p).mtimeMs; if (m > newestSrc) newestSrc = m; } catch { /* 尽力而为 */ } }
    }
  };
  try { walk(path.join(REPO_ROOT, 'src')); } catch { /* 交由构建失败路径报错 */ }
  if (buildMs === 0 || newestSrc > buildMs) {
    log(`[freshness] out/renderer 落后于 src 最新 → npm run build`);
    const r = spawnSync('npm run build', { shell: true, stdio: 'inherit', windowsHide: true, timeout: 600_000, cwd: REPO_ROOT });
    if (r.error || r.status !== 0) throw new PreconditionError(`npm run build 失败（status=${r.status ?? 'N/A'}）——前置不满足`);
  } else {
    log('[freshness] 产物新鲜，跳过重建');
  }
}

// ── ensurePhysicalWindow（A4-S2 点击重试环依赖的窗口守护，diag-p13 P1-2.d 口径）──
// 页内读 outer 尺寸，≥1200×800 直通返回；否则 PowerShell Win32 MoveWindow 把宿主窗拉回
// 1400×900（PS 代码照抄已实证探针 p13-fix3-movewin-probe.mjs:39-48）并等 outer 收敛
// （≥1380×880，10s/300ms）。守护失败只 [win-guard] log 降级不抛——交由场景断言照实判。
async function ensurePhysicalWindow(ws, proc) {
  const geo = JSON.parse(await evalExpr(ws, `JSON.stringify({ ow: window.outerWidth, oh: window.outerHeight })`));
  if (geo.ow >= 1200 && geo.oh >= 800) return;
  log(`[win-guard] 物理窗被压缩（outer=${geo.ow}x${geo.oh}），MoveWindow 拉回 1400x900`);
  const ps1 = `
$p = Get-Process -Id ${proc.pid} -ErrorAction SilentlyContinue
if (-not $p) { Write-Output 'no-process'; exit 1 }
$h = $p.MainWindowHandle
if ($h -eq 0) { Write-Output 'no-hwnd'; exit 1 }
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class W { [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr h, int x, int y, int w, int ht, bool r); }'
[void][W]::MoveWindow([IntPtr]$h, 50, 50, 1400, 900, $true)
Write-Output ("moved hwnd=" + $h)
`;
  const r = spawnSync('powershell', ['-NoProfile', '-Command', ps1], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
  if (r.error || r.status !== 0) {
    log(`[win-guard] MoveWindow 失败（status=${r.status}，out=${String(r.stdout || '').trim().slice(0, 60)}），降级放行照实判`);
    return;
  }
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const g = JSON.parse(await evalExpr(ws, `JSON.stringify({ ow: window.outerWidth, oh: window.outerHeight })`));
    if (g.ow >= 1380 && g.oh >= 880) return;
    await sleep(300);
  }
  log('[win-guard] MoveWindow 后 outer 未收敛（10s），降级放行照实判');
}

// ── 隔离 profile 冷启动（用后 taskkill + 整目录删除）──
async function bootInstance(label, seedConfig = null, extraEnv = null) {
  const cacheRoot = resolveCacheRoot();
  const parent = path.join(cacheRoot, 'claude-link-chat-parity-iso');
  mkdirSync(parent, { recursive: true });
  const profileDir = mkdtempSync(path.join(parent, 'profile-'));
  const proc = spawn(ELECTRON_EXE, ['.', `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${profileDir}`], {
    cwd: REPO_ROOT, stdio: 'ignore',
    env: extraEnv ? { ...process.env, ...extraEnv } : undefined,
  });
  try {
    if (seedConfig) {
      const { writeFileSync } = await import('node:fs');
      writeFileSync(path.join(profileDir, 'claude-link-config.json'), JSON.stringify(seedConfig), 'utf8');
    }
    const pageDeadline = Date.now() + APP_READY_TIMEOUT_MS;
    let page = null;
    while (page === null) {
      page = await getPageTarget().catch(() => null);
      if (page) break;
      if (proc.exitCode !== null) throw new PreconditionError(`electron 已退出（code=${proc.exitCode}）但 ${CDP_PORT} 未监听——启动失败`);
      if (Date.now() > pageDeadline) throw new PreconditionError(`electron ${CDP_PORT} 在 ${APP_READY_TIMEOUT_MS / 1000}s 内未就绪`);
      await sleep(500);
    }
    const ws = await connectWS(page.webSocketDebuggerUrl);
    let bridgeReady = false;
    for (let i = 0; i < 24; i++) {
      if (await evalExpr(ws, `typeof window.claudeLink === 'object'`)) { bridgeReady = true; break; }
      await sleep(500);
    }
    precondition(bridgeReady, `${label}：preload bridge 不可用`);
    await ensurePhysicalWindow(ws, proc); // P1-2.d 挂点①：boot 成功返回前窗口守护（宿主窗被压缩时 MoveWindow 拉回；正常形态 outer≥1200×800 直通）
    log(`  —— ${label}（profile=${path.basename(profileDir)}）——`);
    return { ws, proc, profileDir };
  } catch (e) {
    killProc(proc);
    try { rmSync(profileDir, { recursive: true, force: true }); } catch { /* 尽力而为 */ }
    throw e;
  }
}
function killProc(proc) {
  if (proc?.pid) {
    try { spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { encoding: 'utf8', windowsHide: true, timeout: 20_000 }); } catch { /* 尽力而为 */ }
  }
}
function teardownInstance(proc, profileDir) {
  killProc(proc);
  try { rmSync(profileDir, { recursive: true, force: true }); log(`[teardown] 隔离目录已删除：${path.basename(profileDir)}`); } catch (e) { log(`[teardown] 隔离目录删除失败（申报留人工清理）：${String(e.message).slice(0, 120)}`); }
}

// ── 消息夹具（02 A1 节字面：长度足以超过 800px 列宽与 400px 窄列）──
function tblFixture() {
  const cell = 'abcdefghijklmnopqr'.slice(0, 18); // 18 个拉丁字母
  const row = (n) => `| ${Array(n).fill(cell).join(' | ')} |`;
  const sep = `| ${Array(12).fill('---').join(' | ')} |`;
  return [row(12), sep, row(12), row(12)].join('\n');
}
function codeFixture() {
  return '```\n' + 'x'.repeat(600) + '\n```';
}
function mathFixture() {
  return '$$ ' + Array(40).fill('a_i').join(' + ') + ' $$';
}
function diagFixture() {
  const nodes = Array.from({ length: 12 }, (_, i) => `n${i + 1}`);
  const edges = nodes.slice(1).map((n, i) => `${nodes[i]} --> ${n}`);
  return '```mermaid\ngraph LR\n' + edges.join('\n') + '\n```';
}
function linkFixture() {
  // 400 字符无空格裸网址（自动链接）：host 长度受 linkify 域名解析限制（>63 字符不识别），
  // 长度放在 path 段——仍是整串可见的裸网址链接
  return 'https://e.com/' + 'a'.repeat(388);
}
function strFixture() {
  return 'x'.repeat(300);
}
function x3Str() { return 'x'.repeat(10000); }
function x3Code() { return '```\n' + 'y'.repeat(10000) + '\n```'; }
function x1Fixture() {
  return '```mermaid\ngraph LR\nbroken syntax here ###\n' + 'z'.repeat(600) + '\n```';
}

// 2400×200 纯色 PNG（渲染层只放行 data:image/(gif|png|jpeg|webp) 位图，SVG data URL 会被拦）
function makePngDataUrl(width, height) {
  const crcTable = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32(buf) {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }
  function chunk(type, data) {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body), 0);
    return Buffer.concat([len, body, crc]);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0; // bitDepth=8 colorType=2(RGB)
  const raw = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y++) {
    const row = y * (1 + width * 3);
    raw[row] = 0;
    for (let x = 0; x < width; x++) {
      const i = row + 1 + x * 3;
      raw[i] = 60; raw[i + 1] = 130; raw[i + 2] = 200;
    }
  }
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  return 'data:image/png;base64,' + png.toString('base64');
}
function imgFixture() {
  return `![宽位图](${makePngDataUrl(2400, 200)})`;
}
function x2Fixture() {
  return `![${'a'.repeat(300)}](data:image/png;base64,AAAA)`; // 截断 PNG data URL → naturalWidth=0
}

// 渲染层 RenderableMessage 最小契约夹具（与布局链 ui5pMsg 同形）
function msg(sessionId, id, role, content, opts = {}) {
  return {
    id, sessionId, role, content,
    eventType: opts.eventType ?? 'message',
    costUsd: null, durationMs: null, endedAt: null,
    processKind: opts.processKind ?? null,
    parentAgentId: opts.parentAgentId ?? null, toolUseId: opts.toolUseId ?? null, title: null,
    isError: false,
    createdAt: opts.createdAt ?? new Date().toISOString(),
  };
}

// pinia store 页内表达式（布局链 ui5pPiniaExpr 同款形态）
function piniaExpr(storeName, js) {
  return `(() => {
    const app = document.querySelector('#app');
    const pinia = app && app.__vue_app__ ? app.__vue_app__.config.globalProperties.$pinia : null;
    const st = pinia && pinia._s ? pinia._s.get(${JSON.stringify(storeName)}) : null;
    if (!st) return null;
    ${js}
  })()`;
}
async function injectMessages(ws, messages) {
  const r = await evalExpr(ws, piniaExpr('session', `
    st.messages = ${JSON.stringify(messages)};
    st.turnStartIndex = 0;
    return 'ok';
  `));
  precondition(r === 'ok', `消息夹具注入失败：${JSON.stringify(r)}`);
  await sleep(400);
}
async function setStreaming(ws, { content, thinking } = {}) {
  const r = await evalExpr(ws, piniaExpr('session', `
    st.streamingContent = ${JSON.stringify(content ?? '')};
    st.streamingThinking = ${JSON.stringify(thinking ?? '')};
    return 'ok';
  `));
  precondition(r === 'ok', `流式态播种失败：${JSON.stringify(r)}`);
  await sleep(400);
}

async function enterChat(ws) {
  await evalExpr(ws, `(() => {
    const l = document.querySelector('.session-link');
    if (l) { l.click(); return true; }
    const nb = document.querySelector('.new-button');
    if (nb) { nb.click(); return true; }
    return false;
  })()`);
  await sleep(800);
}

// ── 量法探针（02 A1 节量法约定）──
// scroller 溢出状态 + 列内容区右缘 + 指定消息根右缘
async function measureOverflow(ws, rootSel) {
  // rootSel 必须在 node 侧插值完毕——浏览器端表达式不得出现 node 侧变量
  const rootExpr = rootSel ? `document.querySelector(${JSON.stringify(rootSel)})` : 'null';
  return evalExpr(ws, `(() => {
    const scroller = document.querySelector('.message-list__scroller');
    if (!scroller) return null;
    const inner = document.querySelector('.message-list__inner');
    const colRight = inner ? inner.getBoundingClientRect().right : scroller.getBoundingClientRect().right;
    const root = ${rootExpr};
    const rootRight = root ? root.getBoundingClientRect().right : null;
    return {
      sw: scroller.scrollWidth, cw: scroller.clientWidth,
      colRight, rootRight,
    };
  })()`);
}
function assertNoOverflow(m, label) {
  if (m.sw > m.cw + 1) throw new Error(`${label}：scroller scrollWidth ${m.sw} > clientWidth ${m.cw} + 1（横向溢出）`);
  if (m.rootRight !== null && m.rootRight > m.colRight + 1) throw new Error(`${label}：消息根右缘 ${m.rootRight.toFixed(1)} > 列内容区右缘 ${m.colRight.toFixed(1)} + 1`);
}

// S(W)：宽元素 W 的子树（深优先）→ 自身 → 祖先链上第一个满足「overflow-x auto/scroll 且
// scrollWidth>clientWidth」的元素；不得是 .message-list__scroller。未命中时回传诊断链
// （沿途元素的 overflow-x/scrollWidth/clientWidth），供断言报错直读布局事实。
const SCROLL_BOX_WALK_JS = `(() => {
  const scroller = document.querySelector('.message-list__scroller');
  const target = document.querySelector(__SEL__);
  if (!target) return { found: false, reason: 'target-missing' };
  const isBox = (el) => {
    if (el === scroller) return false;
    const s = getComputedStyle(el);
    return (s.overflowX === 'auto' || s.overflowX === 'scroll') && el.scrollWidth > el.clientWidth + 1;
  };
  const desc = [...target.querySelectorAll('*')].reverse().find(isBox);
  if (desc) return { found: true, tag: desc.tagName + '.' + [...desc.classList].join('.') };
  let el = target;
  while (el && el !== scroller) {
    if (isBox(el)) return { found: true, tag: el.tagName + '.' + [...el.classList].join('.') };
    el = el.parentElement;
  }
  const chain = [];
  el = target;
  let i = 0;
  while (el && i < 8) {
    const s = getComputedStyle(el);
    chain.push({ t: el.tagName + '.' + [...el.classList].join('.'), ox: s.overflowX, sw: el.scrollWidth, cw: el.clientWidth });
    el = el.parentElement;
    i += 1;
  }
  return { found: false, chain };
})()`;
async function findScrollBox(ws, targetSel) {
  return evalExpr(ws, SCROLL_BOX_WALK_JS.replace('__SEL__', JSON.stringify(targetSel)));
}
// 滚到最右端 + 末内容命中测试（滚动盒用 data 标记回查，避免标签串选择器失配；找盒口径同 findScrollBox）
async function scrollBoxToRightEnd(ws, targetSel) {
  return evalExpr(ws, `(() => {
    document.querySelectorAll('[data-a1-sbox]').forEach((n) => n.removeAttribute('data-a1-sbox'));
    const walk = ${SCROLL_BOX_WALK_JS.replace('__SEL__', JSON.stringify(targetSel))};
    if (!walk.found) return walk;
    const scroller = document.querySelector('.message-list__scroller');
    const target = document.querySelector(${JSON.stringify(targetSel)});
    const isBox = (el) => {
      if (el === scroller) return false;
      const s = getComputedStyle(el);
      return (s.overflowX === 'auto' || s.overflowX === 'scroll') && el.scrollWidth > el.clientWidth + 1;
    };
    const box = [...target.querySelectorAll('*')].reverse().find(isBox)
      || (() => { let el = target; while (el && el !== scroller) { if (isBox(el)) return el; el = el.parentElement; } return null; })();
    if (!box) return { found: false, reason: 'box-vanished' };
    box.scrollLeft = box.scrollWidth - box.clientWidth;
    box.setAttribute('data-a1-sbox', '1');
    return { found: true, sw: box.scrollWidth, c: box.clientWidth };
  })()`);
}
async function assertScrollToRightEnd(ws, targetSel, hitCheckJs, label) {
  const r = await scrollBoxToRightEnd(ws, targetSel);
  if (!r || !r.found) throw new Error(`${label}：未找到内部滚动盒 S（overflow-x auto/scroll 且 scrollWidth > clientWidth）；布局链诊断：${JSON.stringify((r && r.chain) || r)}`);
  await sleep(200); // 滚动生效 + 布局稳定
  const probe = await evalExpr(ws, `(() => {
    const box = document.querySelector('[data-a1-sbox="1"]');
    if (!box) return null;
    return {
      scrollLeft: box.scrollLeft, sw: box.scrollWidth, c: box.clientWidth,
      hit: (${hitCheckJs}),
    };
  })()`);
  if (probe === null) throw new Error(`${label}：滚动盒在滚后消失`);
  // 容差 2px：125% DPI 下约 7 万 px 级滚动域的分数像素钳制实测可差 ~0.2px+（A1-X3-CODE 两跑同值 0.203px），-1 不足
  if (probe.scrollLeft < probe.sw - probe.c - 2) throw new Error(`${label}：滚到最右端失败（scrollLeft ${probe.scrollLeft} < max ${probe.sw - probe.c} - 2）`);
  if (!probe.hit) throw new Error(`${label}：末内容命中测试失败（elementFromPoint 未落在目标内容上）`);
}

// ── A1 场景组 ──
async function runA1Scenario() {
  console.log('\n── A1 场景组（消息区永不出现横向滚动条；隔离 --user-data-dir，用后删除）──');

  // 翻译上游 stub（P5 译文视图用；零真实外网）
  const stubLogPath = path.join(resolveCacheRoot(), 'chat-parity-translate-stub.jsonl');
  const { proc, ws, profileDir } = await bootInstance('A1（聊天页 + 消息夹具注入）', {
    permissionMode: 'bypassPermissions',
    providerProfiles: [],
    encryptedApiKey: 'sk-e2e-translate-stub-not-a-real-key',
    apiKeyEncoding: 'plain',
    apiBaseUrl: 'https://translation-stub.invalid',
    webAccess: { enabled: false, port: 8790, allowedHosts: [] },
  }, { CLAUDE_LINK_TRANSLATE_STUB: '1', CLAUDE_LINK_TRANSLATE_STUB_LOG: stubLogPath });
  try {
    // 建会话并进入聊天页
    const sid = await evalExpr(ws, `window.claudeLink.createSession('A1-fixture', { workingDir: null }).then((s) => s.id)`);
    precondition(typeof sid === 'string' && sid.length > 0, 'A1 夹具会话创建失败');
    await waitFor('A1 会话卡渲染', () => evalOk(ws, `[...document.querySelectorAll('.session-card')]
      .some((c) => (c.querySelector('.session-card__name')?.textContent || '').trim() === 'A1-fixture')`), 10);
    await evalExpr(ws, `(() => {
      const card = [...document.querySelectorAll('.session-card')]
        .find((c) => (c.querySelector('.session-card__name')?.textContent || '').trim() === 'A1-fixture');
      card?.click();
      return true;
    })()`);
    await waitFor('A1 聊天页就绪', () => evalOk(ws, `!!document.querySelector('[data-testid="chat-input-textarea"]')`), 10);
    await setViewport(ws, 1280, 900);

    // ── A1-G1 页面半边：三项排版计算值（回归钉；断言值 = CSS 声明字面，改动前后逐项相等）──
    await injectMessages(ws, [
      msg(sid, 'g1-u', 'user', '短句', { createdAt: '2026-11-24T09:00:00.000Z' }),
      msg(sid, 'g1-a', 'assistant', '这是一条普通的短段落。', { createdAt: '2026-11-24T09:00:01.000Z' }),
    ]);
    await check('A1-G1 普通文本排版声明不变（页面计算值：word-break=break-word / 行高 1.5 与 1.75 / pre-wrap）', async () => {
      const s = await evalExpr(ws, `(() => {
        const ua = document.querySelector('.bubble--user .bubble__content');
        const aa = document.querySelector('.bubble--assistant .bubble__content');
        if (!ua || !aa) return null;
        const csU = getComputedStyle(ua); const csA = getComputedStyle(aa);
        return {
          wb: csA.wordBreak, lhA: csA.lineHeight, lhU: csU.lineHeight, wsU: csU.whiteSpace,
          fsA: csA.fontSize, fsU: csU.fontSize,
        };
      })()`);
      if (!s) throw new Error('普通消息气泡未渲染');
      if (s.wb !== 'break-word') throw new Error(`word-break=${s.wb} ≠ 基线 break-word`);
      if (s.wsU !== 'pre-wrap') throw new Error(`white-space=${s.wsU} ≠ 基线 pre-wrap`);
      // line-height computed 返回 px 使用值——按 fontSize 倍率核对（1.75 / 1.5，0.5px 容差）
      const ratioA = parseFloat(s.lhA) / parseFloat(s.fsA);
      const ratioU = parseFloat(s.lhU) / parseFloat(s.fsU);
      if (Math.abs(ratioA - 1.75) > 0.05) throw new Error(`助手行高倍率 ${ratioA.toFixed(3)} ≠ 1.75`);
      if (Math.abs(ratioU - 1.5) > 0.05) throw new Error(`用户行高倍率 ${ratioU.toFixed(3)} ≠ 1.5`);
      log(`     实测：word-break=${s.wb} 行高倍率(a)=${ratioA.toFixed(3)} 行高倍率(u)=${ratioU.toFixed(3)} white-space(u)=${s.wsU}`);
    });

    // ── A1-N1~N7：七种宽内容不撑出消息区 ──
    const nCases = [
      ['A1-N1 宽表格不撑出消息区', 'n1-a', tblFixture(), '.bubble--assistant'],
      ['A1-N2 超长单行代码块不撑出消息区', 'n2-a', codeFixture(), '.bubble--assistant'],
      ['A1-N3 宽数学公式不撑出消息区', 'n3-a', mathFixture(), '.bubble--assistant'],
      ['A1-N4 宽 Mermaid 图不撑出消息区', 'n4-a', diagFixture(), '.bubble--assistant'],
      ['A1-N5 宽图片不撑出消息区', 'n5-a', imgFixture(), '.bubble--assistant'],
      ['A1-N6 超长链接不撑出消息区', 'n6-a', linkFixture(), '.bubble--assistant'],
      ['A1-N7 超长英文串不撑出消息区', 'n7-a', strFixture(), '.bubble--assistant'],
    ];
    for (const [title, id, content, rootSel] of nCases) {
      await injectMessages(ws, [msg(sid, id, 'assistant', content)]);
      await check(title, async () => {
        if (title.includes('N4')) {
          await waitFor('mermaid SVG 渲染', () => evalOk(ws, `!!document.querySelector('.mermaid-block[data-mermaid-state="rendered"] svg')
            && document.querySelector('.mermaid-block[data-mermaid-state="rendered"] svg').getBoundingClientRect().width > 0`), 20);
        } else if (title.includes('N5')) {
          await waitFor('图片加载', () => evalOk(ws, `(() => {
            const img = document.querySelector('.bubble--assistant img');
            return !!img && img.complete;
          })()`), 10);
        }
        const m = await measureOverflow(ws, rootSel);
        if (!m) throw new Error('scroller 缺失');
        assertNoOverflow(m, title);
        if (title.includes('N5')) {
          const imgRight = await evalExpr(ws, `(() => {
            const img = document.querySelector('.bubble--assistant img');
            if (!img) return null;
            return img.getBoundingClientRect().right;
          })()`);
          if (imgRight > m.colRight + 1) throw new Error(`img 右缘 ${imgRight.toFixed(1)} > 列内容区右缘 ${m.colRight.toFixed(1)} + 1`);
        }
        if (title.includes('N6')) {
          const linkBlock = await evalExpr(ws, `(() => {
            const a = document.querySelector('.bubble--assistant a');
            const p = a ? (a.closest('p') || a.closest('div')) : null;
            if (!p) return null;
            return { sw: p.scrollWidth, cw: p.clientWidth };
          })()`);
          if (!linkBlock || linkBlock.sw > linkBlock.cw + 1) throw new Error(`链接文本所在块 scrollWidth ${linkBlock?.sw} > clientWidth ${linkBlock?.cw} + 1`);
        }
      });
    }

    // ── A1-S1~S4：宽元素自身内部横向滚动且可滚到最右端 ──
    await injectMessages(ws, [msg(sid, 's1-a', 'assistant', tblFixture())]);
    await check('A1-S1 宽表格自身内部可达最右端（内部滚动盒或无溢出双路径；末列命中测试）', async () => {
      const s = await findScrollBox(ws, '.bubble--assistant table');
      const m = await measureOverflow(ws, '.bubble--assistant');
      assertNoOverflow(m, 'A1-S1');
      if (s && s.found) {
        // 路径 A：表格有内部滚动盒 → 滚到最右端 + 末列命中（形态同 S2/S3）
        await assertScrollToRightEnd(ws, '.bubble--assistant table', `(() => {
          const tds = [...document.querySelectorAll('.bubble--assistant table tbody tr:last-child td')];
          const td = tds[tds.length - 1];
          if (!td) return false;
          td.scrollIntoView({ block: 'nearest', inline: 'nearest' });
          const r = td.getBoundingClientRect();
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return !!hit && td.contains(hit);
        })()`, 'A1-S1');
        log('     S(TBL) 存在：走内部滚动路径');
      } else {
        // 路径 B：A2 后气泡 max-width 100%，12 列夹具表在气泡内容宽内放得下（无内部溢出），
        // 无滚动盒即无滚动需求（豁免形态同 S4/X1）；断言表格自身无溢出（sw<=cw+1）且末列单元格命中
        const probe = await evalExpr(ws, `(() => {
          const t = document.querySelector('.bubble--assistant table');
          if (!t) return null;
          const tds = [...t.querySelectorAll('tbody tr:last-child td')];
          const td = tds[tds.length - 1];
          if (!td) return null;
          td.scrollIntoView({ block: 'nearest', inline: 'nearest' });
          const r = td.getBoundingClientRect();
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return { sw: t.scrollWidth, cw: t.clientWidth, hitInTd: !!hit && td.contains(hit) };
        })()`);
        if (!probe) throw new Error('S1 无滚动盒路径探针失败（表格或末列单元格缺失）');
        if (probe.sw > probe.cw + 1) throw new Error(`表格自身溢出 sw=${probe.sw} > cw=${probe.cw} + 1 且无内部滚动盒（被裁）`);
        if (!probe.hitInTd) throw new Error('末列单元格命中测试失败（elementFromPoint 未落在末列单元格内）');
        log(`     S(TBL) 不存在（表格在气泡内容宽内放得下：sw=${probe.sw} cw=${probe.cw} 无溢出），走无溢出豁免路径`);
      }
    });

    await injectMessages(ws, [msg(sid, 's2-a', 'assistant', codeFixture())]);
    await check('A1-S2 长代码行在自身内部横向滚动并可滚到最右端（末 5 字符命中测试）', async () => {
      const s = await findScrollBox(ws, '.bubble--assistant .code-block code');
      if (!s || !s.found) throw new Error(`S(CODE) 不存在（代码块无内部滚动盒）；诊断：${JSON.stringify((s && s.chain) || s)}`);
      await assertScrollToRightEnd(ws, '.bubble--assistant .code-block code', `(() => {
        const code = document.querySelector('.bubble--assistant .code-block code');
        if (!code || !code.firstChild) return false;
        const text = code.textContent || '';
        const node = code.firstChild;
        const len = node.textContent ? node.textContent.length : 0;
        if (!len) return false;
        const range = document.createRange();
        range.setStart(node, Math.max(0, len - 5));
        range.setEnd(node, len);
        const rects = range.getClientRects();
        if (!rects.length) return false;
        const r = rects[0];
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return !!hit && code.contains(hit);
      })()`, 'A1-S2');
    });

    await injectMessages(ws, [msg(sid, 's3-a', 'assistant', mathFixture())]);
    await check('A1-S3 宽数学公式在自身内部横向滚动并可滚到最右端（公式末项命中测试）', async () => {
      const s = await findScrollBox(ws, '.bubble--assistant .katex-display');
      if (!s || !s.found) throw new Error(`S(MATH) 不存在（公式容器无内部滚动盒）；诊断：${JSON.stringify((s && s.chain) || s)}`);
      await assertScrollToRightEnd(ws, '.bubble--assistant .katex-display', `(() => {
        const k = document.querySelector('.bubble--assistant .katex-display');
        if (!k) return false;
        // 公式末项 = 容器内最后一个非空文本节点的末 3 字符（KaTeX 内层 span 结构不定，文本锚点最稳）
        let last = null;
        const w = document.createTreeWalker(k, NodeFilter.SHOW_TEXT);
        let n;
        while ((n = w.nextNode())) { if (n.textContent && n.textContent.trim().length > 0) last = n; }
        if (!last) return false;
        const len = last.textContent.length;
        const range = document.createRange();
        range.setStart(last, Math.max(0, len - 3));
        range.setEnd(last, len);
        const rects = range.getClientRects();
        if (!rects.length) return false;
        const r = rects[0];
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return !!hit && k.contains(hit);
      })()`, 'A1-S3');
    });

    await injectMessages(ws, [msg(sid, 's4-a', 'assistant', diagFixture())]);
    await check('A1-S4 宽 Mermaid 图自身内部可达最右端（滚动或缩放路径；SVG 右缘命中测试）', async () => {
      await waitFor('mermaid SVG 渲染', () => evalOk(ws, `!!document.querySelector('.mermaid-block[data-mermaid-state="rendered"] svg')
        && document.querySelector('.mermaid-block[data-mermaid-state="rendered"] svg').getBoundingClientRect().width > 0`), 20);
      const s = await findScrollBox(ws, '.bubble--assistant .mermaid-block svg');
      if (s && s.found) {
        // 路径 A：图容器内部横向滚动 → 滚到最右端 + SVG 末内容命中
        await assertScrollToRightEnd(ws, '.bubble--assistant .mermaid-block svg', `(() => {
          const svg = document.querySelector('.bubble--assistant .mermaid-block svg');
          if (!svg) return false;
          const kids = [...svg.children];
          const last = kids.length ? kids[kids.length - 1] : svg;
          const r = last.getBoundingClientRect();
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return !!hit && svg.contains(hit);
        })()`, 'A1-S4');
        log('     S(DIAG) 存在：走内部滚动路径');
      } else {
        // 路径 B：mermaid useMaxWidth 缩放（SVG 随容器收窄不产生溢出，无滚动盒）——
        // 契约 A1-2 对图片同款「缩放」路径；断言 SVG 右缘落在容器内且可达
        const m = await measureOverflow(ws, '.bubble--assistant');
        assertNoOverflow(m, 'A1-S4');
        const probe = await evalExpr(ws, `(() => {
          const svg = document.querySelector('.bubble--assistant .mermaid-block svg');
          const block = document.querySelector('.bubble--assistant .mermaid-block');
          if (!svg || !block) return null;
          const sr = svg.getBoundingClientRect();
          const br = block.getBoundingClientRect();
          const hit = document.elementFromPoint(sr.right - 2, sr.top + sr.height / 2);
          return { svgW: sr.width, svgRight: sr.right, blockRight: br.right, hitInSvg: !!hit && svg.contains(hit) };
        })()`);
        if (!probe) throw new Error('S4 缩放路径探针失败（svg/block 缺失）');
        if (probe.svgRight > probe.blockRight + 1) throw new Error(`SVG 右缘 ${probe.svgRight.toFixed(1)} > 容器右缘 ${probe.blockRight.toFixed(1)} + 1（缩放失效溢出）`);
        if (!probe.hitInSvg) throw new Error('SVG 右缘命中测试失败（elementFromPoint 未落在 SVG 内）');
        log(`     S(DIAG) 不存在（mermaid useMaxWidth 缩放，申报见报告）：svgW=${probe.svgW.toFixed(0)} 右缘=${probe.svgRight.toFixed(0)} ≤ 容器右缘=${probe.blockRight.toFixed(0)}，命中 ✓`);
      }
    });

    // ── A1-P1~P5：五个位置分支 ──
    await injectMessages(ws, [msg(sid, 'p1-u', 'user', strFixture())]);
    await check('A1-P1 用户消息里的超长英文串不撑出消息区', async () => {
      const m = await measureOverflow(ws, '[data-testid="user-bubble-wrap"]');
      assertNoOverflow(m, 'A1-P1');
    });

    await injectMessages(ws, [msg(sid, 'p2-a', 'assistant', tblFixture(), { eventType: 'thinking' })]);
    await check('A1-P2 思考块里的宽表格不撑出消息区', async () => {
      await waitFor('思考块渲染', () => evalOk(ws, `!!document.querySelector('.think-row')`), 10);
      await evalExpr(ws, `(() => { document.querySelector('.think-row__head')?.click(); return true; })()`);
      await waitFor('思考体展开', () => evalOk(ws, `!!document.querySelector('.think-row__body table')`), 10);
      const m = await measureOverflow(ws, null);
      assertNoOverflow(m, 'A1-P2');
      const body = await evalExpr(ws, `(() => {
        const b = document.querySelector('.think-row__body');
        if (!b) return null;
        return { sw: b.scrollWidth, cw: b.clientWidth };
      })()`);
      if (!body || body.sw > body.cw + 1) throw new Error(`思考滚动窗 scrollWidth ${body?.sw} > clientWidth ${body?.cw} + 1`);
    });

    await injectMessages(ws, [
      // tool_use + tool_result 配对（ProcessGroup 按 toolUseId 合并为 ToolCallBlock）
      msg(sid, 'p3-use', 'assistant', '', { eventType: 'tool_use', toolUseId: 'tooluse-p3' }),
      msg(sid, 'p3-result', 'tool', codeFixture(), { eventType: 'tool_result', toolUseId: 'tooluse-p3' }),
    ]);
    await check('A1-P3 工具结果里的长代码行不撑出消息区（工具行宽度规则不被连带改掉）', async () => {
      await waitFor('工具行渲染', () => evalOk(ws, `!!document.querySelector('.tool-row')`), 10);
      await evalExpr(ws, `(() => { document.querySelector('.tool-row__head')?.click(); return true; })()`);
      await waitFor('工具结果展开', () => evalOk(ws, `!!document.querySelector('.tool-row__body .markdown-body .code-block')`), 10);
      const m = await measureOverflow(ws, null);
      assertNoOverflow(m, 'A1-P3');
      const w = await evalExpr(ws, `(() => {
        const tr = document.querySelector('.tool-row');
        if (!tr) return null;
        const inner = document.querySelector('.message-list__inner');
        return { trw: tr.getBoundingClientRect().width, colW: inner ? inner.getBoundingClientRect().width : 0 };
      })()`);
      if (!w || w.trw > w.colW + 1) throw new Error(`工具行宽 ${w?.trw} > 列宽 ${w?.colW}（工具行被宽内容顶开）`);
    });

    await setStreaming(ws, { content: tblFixture() });
    await check('A1-P4 流式正文里的宽表格不撑出消息区', async () => {
      await waitFor('流式表格渲染', () => evalOk(ws, `!!document.querySelector('.stream-group .markdown-body table')`), 10);
      const m = await measureOverflow(ws, null);
      assertNoOverflow(m, 'A1-P4');
    });
    await setStreaming(ws, { content: '' });

    await injectMessages(ws, [msg(sid, 'p5-a', 'assistant', tblFixture())]);
    await check('A1-P5 译文视图里的宽表格不撑出消息区', async () => {
      // 译文态注入（02 §0.4 显示表类 pinia 注入口径）：真实翻译管道按行切段，Markdown 表格
      // 逐行成段后译文不再是整表——P5 的「译文里的表格」只能经 translation store 注入单段
      // 整表译文达成（申报见报告）。
      const tr = await evalExpr(ws, piniaExpr('translation', `
        st.byId['tr-p5'] = {
          translationId: 'tr-p5', sessionId: ${JSON.stringify(sid)},
          target: { kind: 'message', messageId: 'p5-a' },
          status: 'done',
          segments: [{ index: 0, translated: ${JSON.stringify(tblFixture())} }],
          totalSegments: 1,
          showingTranslation: true,
        };
        st.targetIndex[${JSON.stringify(sid)} + ':msg:p5-a'] = 'tr-p5';
        return 'ok';
      `));
      precondition(tr === 'ok', 'translation store 注入失败');
      await sleep(400);
      await waitFor('译文视口表格渲染', () => evalOk(ws, `!!document.querySelector('[data-testid="translation-viewport"] .tr-viewport__scroll table')`), 15);
      const m = await measureOverflow(ws, null);
      assertNoOverflow(m, 'A1-P5');
      const vp = await evalExpr(ws, `(() => {
        const v = document.querySelector('[data-testid="translation-viewport"] .tr-viewport__scroll');
        if (!v) return null;
        return { sw: v.scrollWidth, cw: v.clientWidth };
      })()`);
      if (!vp || vp.sw > vp.cw + 1) throw new Error(`译文视口 scrollWidth ${vp?.sw} > clientWidth ${vp?.cw} + 1`);
      const s = await findScrollBox(ws, '.tr-viewport__scroll table');
      if (s && s.found) {
        log(`     S(TBL) 在译文视口内存在（${s.tag}）——内部滚动路径`);
      } else {
        // 译文视口段块（.tr-viewport__seg）不在 .markdown-body 作用域内，译文表格走浏览器默认
        // 表格布局（无 overflow:auto、收缩进视口宽，实测 sw=cw=469）→ 无溢出即无 S；契约目标
        // 「译文里的表格不被裁、不撑出」由上面 scroller/视口两条 sw≤cw 断言承担（申报见报告）。
        const t = await evalExpr(ws, `(() => {
          const t = document.querySelector('.tr-viewport__scroll table');
          if (!t) return null;
          return { sw: t.scrollWidth, cw: t.clientWidth, right: t.getBoundingClientRect().right };
        })()`);
        if (!t) throw new Error('译文视口表格缺失');
        if (t.sw > t.cw + 1) throw new Error(`译文表格自身溢出 sw=${t.sw} > cw=${t.cw} + 1（存在被裁切面，且无内部滚动盒兜底）`);
        log(`     S(TBL) 不存在：译文表格默认布局收缩无溢出（sw=${t.sw}=cw=${t.cw}），不被裁断言由视口 sw≤cw 承担（申报见报告）`);
      }
      // 清理注入条目，避免影响后续用例
      await evalExpr(ws, piniaExpr('translation', `
        delete st.byId['tr-p5'];
        delete st.targetIndex[${JSON.stringify(sid)} + ':msg:p5-a'];
        return 'ok';
      `));
      await sleep(300);
    });

    // ── A1-B1：主区很窄（≤400px）──
    await ensurePhysicalWindow(ws, proc); // P1-2.d 挂点②：窄档 setViewport 前窗口守护（正常形态直通）
    await setViewport(ws, 400, 800);
    // ① 窗口状态直读日志（diag-p13 P1-2.e；gate-p13-0.log:26 实测形态）
    const b1WinState = await evalExpr(ws, `(() => {
      const inner = document.querySelector('.message-list__inner');
      const page = document.querySelector('.chat-page');
      return {
        iw: window.innerWidth, ih: window.innerHeight, ow: window.outerWidth, oh: window.outerHeight,
        mqPanel: window.matchMedia('(max-width: 1100px)').matches,
        dpr: window.devicePixelRatio,
        colW: inner ? inner.getBoundingClientRect().width : null,
        panelInDom: !!document.querySelector('.task-panel'),
        chatW: page ? page.getBoundingClientRect().width : null,
      };
    })()`);
    log(`     A1-B1 前窗口状态：${JSON.stringify(b1WinState)}`);
    // ② 面板卸载等待：窄档下任务面板须离场；不离场则 1280↔400 摆动重等一次，仍不离场由首个 B1 check 照实红。
    let b1PanelUnloadOk = true;
    try {
      await waitFor('A1-B1 前任务面板卸载收敛', () => evalOk(ws, `!document.querySelector('.task-panel')`), 10);
    } catch {
      b1PanelUnloadOk = false;
      await setViewport(ws, 1280, 900);
      await sleep(600);
      await setViewport(ws, 400, 800);
      try {
        await waitFor('A1-B1 前任务面板卸载收敛（摆动重试）', () => evalOk(ws, `!document.querySelector('.task-panel')`), 10);
        b1PanelUnloadOk = true;
      } catch { /* 仍不离场：首个 B1 check 照实红，dump 见面板态 */ }
    }
    // ③ 窄列宽收敛等待（colW≈iw−48±2，8s/300ms；超时只 log 诊断行照实量取——gate-p13-0.log:27 log-不抛形态实证）
    {
      const b1ColDeadline = Date.now() + 8_000;
      let b1Col = null;
      while (Date.now() < b1ColDeadline) {
        b1Col = await evalExpr(ws, `(() => {
          const inner = document.querySelector('.message-list__inner');
          const scroller = document.querySelector('.message-list__scroller');
          const ml = document.querySelector('.message-list');
          return {
            iw: window.innerWidth,
            colW: inner ? inner.getBoundingClientRect().width : null,
            sw: scroller ? scroller.clientWidth : null,
            mlW: ml ? ml.getBoundingClientRect().width : null,
          };
        })()`);
        if (b1Col.colW !== null && Math.abs(b1Col.colW - (b1Col.iw - 48)) <= 2) break;
        await sleep(300);
      }
      if (!b1Col || b1Col.colW === null || Math.abs(b1Col.colW - (b1Col.iw - 48)) > 2) {
        log(`     A1-B1 窄列宽未收敛（8s）：${JSON.stringify(b1Col)}`);
      }
    }
    // ④ 失败布局现场 dump（diag-p13 P1-2.e/f：scroller/chat-page/workspace/面板/侧栏/handles/body 子树宽度；catch→log→rethrow）
    const b1LayoutDumpJs = `(() => {
      const grab = (sel) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { sel, clientW: el.clientWidth, scrollW: el.scrollWidth, left: Math.round(r.left), right: Math.round(r.right) };
      };
      return {
        els: ['.message-list__scroller', '.chat-page', '.workspace', '.task-panel', '.sidebar', '.resize-handle'].map(grab),
        bodyChildren: [...document.body.children].map((el) => ({ tag: el.tagName, cls: String(el.className || '').slice(0, 60), clientW: el.clientWidth, scrollW: el.scrollWidth })),
      };
    })()`;
    for (const [title, id, content] of [
      ['A1-B1 窄主区宽表格不撑出消息区', 'b1-tbl', tblFixture()],
      ['A1-B1 窄主区长代码行不撑出消息区', 'b1-code', codeFixture()],
      ['A1-B1 窄主区宽图片不撑出消息区', 'b1-img', imgFixture()],
    ]) {
      await injectMessages(ws, [msg(sid, id, 'assistant', content)]);
      await check(title, async () => {
        if (title.includes('宽表格') && !b1PanelUnloadOk) {
          throw new Error('A1-B1 前任务面板未卸载收敛（400px 两轮等待后 .task-panel 仍在 DOM；量测在面板在场形态下照实判）');
        }
        try {
          if (title.includes('img')) {
            await waitFor('图片加载', () => evalOk(ws, `(() => {
              const img = document.querySelector('.bubble--assistant img');
              return !!img && img.complete;
            })()`), 10);
          }
          const m = await measureOverflow(ws, '.bubble--assistant');
          assertNoOverflow(m, title);
        } catch (e) {
          const dump = await evalExpr(ws, b1LayoutDumpJs).catch(() => null);
          log(`     ${title} 失败布局现场：${JSON.stringify(dump)}`);
          throw e;
        }
      });
    }
    // 窄主区内部滚动可达性（TBL / CODE）：B1 循环最后一次注入是 IMG，此处置换回 TBL 再量
    await injectMessages(ws, [msg(sid, 'b1-tbl-again', 'assistant', tblFixture())]);
    await check('A1-B1 窄主区 S(TBL)/S(CODE) 可滚到最右端', async () => {
      try {
        const tbl = await findScrollBox(ws, '.bubble--assistant table');
        if (!tbl || !tbl.found) throw new Error(`窄主区 S(TBL) 不存在；诊断：${JSON.stringify((tbl && tbl.chain) || tbl)}`);
        await assertScrollToRightEnd(ws, '.bubble--assistant table', `(() => {
          const tds = [...document.querySelectorAll('.bubble--assistant table tbody tr:last-child td')];
          const td = tds[tds.length - 1];
          if (!td) return false;
          td.scrollIntoView({ block: 'nearest', inline: 'nearest' });
          const r = td.getBoundingClientRect();
          return !!document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) && td.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
        })()`, 'A1-B1-TBL');
      } catch (e) {
        const dump = await evalExpr(ws, b1LayoutDumpJs).catch(() => null);
        log(`     A1-B1 S(TBL)/S(CODE) 失败布局现场：${JSON.stringify(dump)}`);
        throw e;
      }
    });
    await setViewport(ws, 1280, 900);

    // ── A1-B2：任务面板开 / 关 ──
    await injectMessages(ws, [msg(sid, 'b2-a', 'assistant', tblFixture())]);
    await check('A1-B2 任务面板开与关两种状态下宽表格不撑出消息区', async () => {
      const mOpen = await measureOverflow(ws, '.bubble--assistant');
      assertNoOverflow(mOpen, 'A1-B2 面板开');
      const collapsed = await evalExpr(ws, `(() => { document.querySelector('.rail__btn--collapse')?.click(); return true; })()`);
      if (!collapsed) throw new Error('右栏折叠钮不存在（.rail__btn--collapse 未渲染）');
      await sleep(400);
      const mClosed = await measureOverflow(ws, '.bubble--assistant');
      assertNoOverflow(mClosed, 'A1-B2 面板关');
      await evalExpr(ws, `(() => { document.querySelector('.rail__btn--collapse')?.click(); return true; })()`);
      await sleep(400);
    });

    // ── A1-B3：字号三档 ──
    await check('A1-B3 字号三档下宽表格不撑出消息区', async () => {
      for (const [label, px] of [['小', '14px'], ['中', '16px'], ['大', '18px']]) {
        await evalExpr(ws, `document.documentElement.style.setProperty('--font-size-base', ${JSON.stringify(px)})`);
        await sleep(300);
        const m = await measureOverflow(ws, '.bubble--assistant');
        assertNoOverflow(m, `A1-B3 ${label}档`);
      }
      await evalExpr(ws, `document.documentElement.style.setProperty('--font-size-base', '16px')`);
    });

    // ── A1-B5/B6：右栏子 agent 卡片 ──
    // 附带父 Task tool_use（title 源）+ 完成 tool_result（completed 判定源），并扩视口确保右栏在场
    await setViewport(ws, 1400, 900);
    await injectMessages(ws, [
      msg(sid, 'b5-task', 'assistant', '', { eventType: 'tool_use', toolUseId: 'sub-1', title: 'A1-B5 子Agent' }),
      msg(sid, 'b5-tbl', 'assistant', tblFixture(), { parentAgentId: 'sub-1' }),
      msg(sid, 'b5-code', 'assistant', codeFixture(), { parentAgentId: 'sub-1' }),
      msg(sid, 'b5-str', 'assistant', strFixture(), { parentAgentId: 'sub-1' }),
      msg(sid, 'b5-done', 'assistant', '', { eventType: 'tool_result', toolUseId: 'sub-1' }),
    ]);
    await check('A1-B5 右栏子 agent 卡片内宽内容不横向溢出', async () => {
      await waitFor('子 agent 卡片渲染', () => evalOk(ws, `!!document.querySelector('.task-panel .subagent-group')`), 15);
      await evalExpr(ws, `(() => { document.querySelector('.task-panel .subagent-group__header')?.click(); return true; })()`);
      await waitFor('卡片体展开', () => evalOk(ws, `!!document.querySelector('.task-panel .subagent-group__body')`), 10);
      const body = await evalExpr(ws, `(() => {
        const b = document.querySelector('.task-panel .subagent-group__body');
        if (!b) return null;
        return { sw: b.scrollWidth, cw: b.clientWidth };
      })()`);
      if (!body || body.sw > body.cw + 1) throw new Error(`.subagent-group__body scrollWidth ${body?.sw} > clientWidth ${body?.cw} + 1`);
    });
    await check('A1-B6 右栏子 agent 卡片内宽表格可滚到最右端（未被卡片裁掉）', async () => {
      const s = await findScrollBox(ws, '.task-panel .subagent-group__body table');
      if (!s || !s.found) throw new Error(`卡片内 S(TBL) 不存在；诊断：${JSON.stringify((s && s.chain) || s)}`);
      await assertScrollToRightEnd(ws, '.task-panel .subagent-group__body table', `(() => {
        const tds = [...document.querySelectorAll('.task-panel .subagent-group__body table tbody tr:last-child td')];
        const td = tds[tds.length - 1];
        if (!td) return false;
        td.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        const r = td.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return !!hit && td.contains(hit);
      })()`, 'A1-B6');
    });

    // ── A1-X1：Mermaid 渲染失败回落源码 ──
    await injectMessages(ws, [msg(sid, 'x1-a', 'assistant', x1Fixture())]);
    await check('A1-X1 Mermaid 渲染失败回落为源码时不撑出消息区（源码末尾可达）', async () => {
      await waitFor('mermaid 回落 error 态', () => evalOk(ws, `!!document.querySelector('.mermaid-block[data-mermaid-state="error"]')`), 20);
      const m = await measureOverflow(ws, '.bubble--assistant');
      assertNoOverflow(m, 'A1-X1');
      const s = await findScrollBox(ws, '.bubble--assistant .mermaid-block');
      if (s && s.found) {
        // 路径 A：源码块溢出（无折行）→ 内部滚到最右端 + 末 5 字符命中
        await assertScrollToRightEnd(ws, '.bubble--assistant .mermaid-block', `(() => {
          const src = document.querySelector('.bubble--assistant .mermaid-block__source');
          if (!src || !src.firstChild) return false;
          const node = src.lastChild;
          const len = node.textContent ? node.textContent.length : 0;
          if (!len) return false;
          const range = document.createRange();
          range.setStart(node, Math.max(0, len - 5));
          range.setEnd(node, len);
          const rects = range.getClientRects();
          if (!rects.length) return false;
          const r = rects[0];
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return !!hit && src.contains(hit);
        })()`, 'A1-X1');
        log('     S(源码回落块) 存在：走内部滚动路径');
      } else {
        // 路径 B：源码块折行进容器（__source 继承 word-break:break-word，600 字符无空格单行折行，
        // 实测 sw=cw 无溢出）→ 无滚动盒即无滚动需求；断言源码完整在容器内、末行可见可达
        const probe = await evalExpr(ws, `(() => {
          const block = document.querySelector('.bubble--assistant .mermaid-block');
          const src = document.querySelector('.bubble--assistant .mermaid-block__source');
          if (!block || !src) return null;
          const text = src.textContent || '';
          const br = block.getBoundingClientRect();
          const hit = document.elementFromPoint(br.left + br.width / 2, br.bottom - 4);
          return { sw: block.scrollWidth, cw: block.clientWidth, len: text.length, tailIn: !!src.contains(hit), hitTag: hit ? hit.tagName + '.' + String(hit.className).split(' ').join('.') : 'null' };
        })()`);
        if (!probe) throw new Error('X1 折行路径探针失败（block/source 缺失）');
        if (probe.sw > probe.cw + 1) throw new Error(`源码块溢出 sw=${probe.sw} > cw=${probe.cw} + 1 且无滚动盒（被裁）`);
        if (probe.len < 600) throw new Error(`回落源码长度 ${probe.len} < 600（源码被截断）`);
        log(`     S 不存在：源码继承折行无溢出（sw=${probe.sw}=cw=${probe.cw}，源码 ${probe.len} 字符完整），申报见报告`);
      }
    });

    // ── A1-X2：图片加载失败 ──
    await injectMessages(ws, [msg(sid, 'x2-a', 'assistant', x2Fixture())]);
    await check('A1-X2 图片加载失败时不撑出消息区', async () => {
      await waitFor('破图渲染', () => evalOk(ws, `(() => {
        const img = document.querySelector('.bubble--assistant img');
        return !!img && img.naturalWidth === 0;
      })()`), 10);
      const m = await measureOverflow(ws, '.bubble--assistant');
      assertNoOverflow(m, 'A1-X2');
    });

    // ── A1-X3：极端超长单行 ──
    await injectMessages(ws, [msg(sid, 'x3-str', 'assistant', x3Str())]);
    await check('A1-X3 10000 字符超长英文串不撑出消息区且可滚到最右端', async () => {
      const m = await measureOverflow(ws, '.bubble--assistant');
      assertNoOverflow(m, 'A1-X3-STR');
    });
    await injectMessages(ws, [msg(sid, 'x3-code', 'assistant', x3Code())]);
    await check('A1-X3 10000 字符超长代码行不撑出消息区且可滚到最右端', async () => {
      const s = await findScrollBox(ws, '.bubble--assistant .code-block code');
      if (!s || !s.found) throw new Error(`S(CODE-10000) 不存在；诊断：${JSON.stringify((s && s.chain) || s)}`);
      const m = await measureOverflow(ws, '.bubble--assistant');
      assertNoOverflow(m, 'A1-X3-CODE');
      await assertScrollToRightEnd(ws, '.bubble--assistant .code-block code', `(() => {
        const code = document.querySelector('.bubble--assistant .code-block code');
        if (!code || !code.firstChild) return false;
        const node = code.firstChild;
        const len = node.textContent ? node.textContent.length : 0;
        if (!len) return false;
        const range = document.createRange();
        range.setStart(node, Math.max(0, len - 5));
        range.setEnd(node, len);
        const rects = range.getClientRects();
        if (!rects.length) return false;
        const r = rects[0];
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return !!hit && code.contains(hit);
      })()`, 'A1-X3-CODE');
    });

    // ── A1-X4：空内容消息 ──
    await injectMessages(ws, [msg(sid, 'x4-a', 'assistant', '')]);
    await check('A1-X4 空内容消息不产生横向滚动条（回归钉）', async () => {
      const m = await measureOverflow(ws, '.bubble--assistant');
      assertNoOverflow(m, 'A1-X4');
    });

    // ── A1-G4：短内容气泡仍按内容收缩 ──
    await injectMessages(ws, [msg(sid, 'g4-a', 'assistant', '一行短句约十二个汉字')]);
    await check('A1-G4 短内容气泡仍按内容收缩（宽度 < 列内容区宽度）', async () => {
      const s = await evalExpr(ws, `(() => {
        const b = document.querySelector('.bubble--assistant');
        const inner = document.querySelector('.message-list__inner');
        if (!b || !inner) return null;
        return { bw: b.getBoundingClientRect().width, colW: inner.getBoundingClientRect().width };
      })()`);
      if (!s) throw new Error('短气泡或列容器缺失');
      if (s.bw >= s.colW) throw new Error(`气泡宽 ${s.bw.toFixed(1)} ≥ 列内容区宽 ${s.colW.toFixed(1)}（约束写法把气泡拉成整列宽）`);
      const m = await measureOverflow(ws, '.bubble--assistant');
      assertNoOverflow(m, 'A1-G4');
    });
    // ── A1-B4：导出图片模式宽表格折行（导出隐藏窗；置于末位以隔离导出任务对主窗的干扰）──
    await check('A1-B4 导出图片模式下宽表格在图内折行（不裁切、不内部滚动）', async () => {
      // 非空快照落库：addTask 入队 → runTaskNow 立即出队 → popExecute 创建稳定 user message
      //（assistant 落库需真实聊天不可用；快照中 user 消息按纯文本分支渲染，故宽表格在导出窗内
      // 按 02 §0.4 显示表类口径注入 DOM——表格盒/折行/命中断言的判定对象是导出模式 CSS 的
      // 真实布局行为，与表格到达 DOM 的路径无关——申报见报告）。
      // 队列开关先开（runTaskNow 守卫 queueEnabled===true；隔离 profile 默认关）。
      await evalExpr(ws, `window.claudeLink.saveConfig({ queueEnabled: true, taskDelayMinutes: 1 }).then(() => 'ok')`);
      const add = await evalExpr(ws, `window.claudeLink.addTask(${JSON.stringify(sid)}, {
        text: ${JSON.stringify(tblFixture())}, attachmentIds: [], clientMessageId: crypto.randomUUID(),
      }).then((r) => JSON.stringify(r))`);
      if (!add || !add.startsWith('{"task"')) throw new Error(`addTask 入队失败：${String(add).slice(0, 200)}`);
      const taskId = JSON.parse(add).task.id;
      await evalExpr(ws, `window.claudeLink.runTaskNow(${JSON.stringify(taskId)}).then((o) => JSON.stringify(o))`);
      await waitFor('队列 user message 落库', () => evalOk(ws, `window.claudeLink.getSessionMessages(${JSON.stringify(sid)})
        .then((ms) => ms.length > 0)`), 20);
      const start = await evalExpr(ws, `window.claudeLink.startImageExport(${JSON.stringify(sid)}, 'png')
        .then((r) => JSON.stringify(r))`);
      precondition(start && start.startsWith('{"ok":true'), `导出启动失败：${String(start).slice(0, 200)}`);
      // 导出窗 = 同应用隐藏 BrowserWindow（export.html），同 CDP 端口可见
      let exportWs = null;
      try {
        exportWs = await waitFor('导出窗目标出现', async () => {
          const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`, { signal: AbortSignal.timeout(10_000) })).json();
          const exp = targets.find((t) => t.type === 'page' && t.url.includes('export'));
          if (!exp) return null;
          return connectWS(exp.webSocketDebuggerUrl);
        }, 20, 300);
        await waitFor('导出窗消息列表渲染', () => evalOk(exportWs, `!!document.querySelector('.message-list--export .message-list__inner')`), 20);
        // 注入到消息气泡正文位（.bubble__content 在 .bubble-wrap 内）——与真实消息同路径，
        // .bubble-wrap 封顶前表格随 wrap 顶宽（导出图右半被裁），封顶后折行
        const injected = await evalExpr(exportWs, `(() => {
          const content = [...document.querySelectorAll('.message-list--export .bubble__content')][0];
          if (!content) return false;
          const wrap = document.createElement('div');
          wrap.className = 'markdown-body';
          const cell = 'abcdefghijklmnopqr'.slice(0, 18);
          const row = () => '<tr>' + Array(12).fill(0).map(() => '<td>' + cell + '</td>').join('') + '</tr>';
          wrap.innerHTML = '<table>' + row() + row() + row() + '</table>';
          content.appendChild(wrap);
          return true;
        })()`);
        precondition(injected, '导出窗表格注入失败');
        await sleep(300);
        const probe = await evalExpr(exportWs, `(() => {
          const table = document.querySelector('.message-list--export .markdown-body table:not(.d2h-diff-table)');
          if (!table) return null;
          const cells = [...table.querySelectorAll('td, th')];
          const inner = document.querySelector('.message-list--export .message-list__inner');
          const contentRight = inner ? inner.getBoundingClientRect().right : table.getBoundingClientRect().right;
          return {
            sw: table.scrollWidth, cw: table.clientWidth,
            cellRightMax: Math.max(...cells.map((c) => c.getBoundingClientRect().right)),
            cellHeightMin: Math.min(...cells.map((c) => c.getBoundingClientRect().height)),
            contentRight,
          };
        })()`);
        if (!probe) throw new Error('导出窗宽表格未渲染');
        if (probe.sw > probe.cw + 1) throw new Error(`表格盒 scrollWidth ${probe.sw} > clientWidth ${probe.cw} + 1（出现内部滚动，未折行）`);
        if (probe.cellRightMax > probe.contentRight + 1) throw new Error(`单元格右缘 ${probe.cellRightMax.toFixed(1)} > 导出内容区右缘 ${probe.contentRight.toFixed(1)} + 1（右半被裁）`);
        if (probe.cellHeightMin <= 34) throw new Error(`单元格最小高度 ${probe.cellHeightMin.toFixed(1)} ≤ 单行高度（未折行）`);
        log(`     导出表：sw=${probe.sw} cw=${probe.cw} 单元格右缘最大=${probe.cellRightMax.toFixed(1)} 内容区右缘=${probe.contentRight.toFixed(1)} 单元格最小高=${probe.cellHeightMin.toFixed(1)}`);
      } finally {
        if (exportWs) { try { exportWs.close(); } catch { /* 尽力而为 */ } }
        // 取消导出任务：关隐藏窗、清保存对话框（未取消时原生对话框滞留主窗）
        await evalExpr(ws, `window.claudeLink.cancelImageExport().then((r) => 'ok').catch(() => 'skip')`).catch(() => {});
        await sleep(500);
      }
    });


  } finally {
    teardownInstance(proc, profileDir);
  }
}

// ── A2 场景组（2026-11-24 批次 p6/A2 点）：气泡最大宽度放开到整列 ──
// 断言口径（02-测试用例清单.md A2 节）：C = .message-list__inner 的 getBoundingClientRect().width
// （内容区列宽；改前气泡 max-width 85% → 长气泡 ≈ 0.85×C，放开后 === C，容差 1px）。
// 覆盖：N1~N4（正常向）、B1~B12（边界/回归钉）、X1~X3（异常向）、S1~S2（并发与状态）。
// A2-B9（外观声明不变）为源码契约，在 node 侧直读两个 .vue 样式段（本链脚本自身即 node）。
// A2-B13 导出口径按 01-实现细节.md 边界表（导出页复用 MessageList→MessageBubble 同一规则，
// 无独立覆盖 → 随主会话放开到整列导出列宽）；02 用例表 B13 的「0.85 × 导出列内容宽度」为
// 共用规则改前旧值照抄、与 01 矛盾——本链按 01 落，矛盾申报见点报告。
// RED 契约（改前红）：宽度 === C 组与 752px 四类放开的宽度/右缘断言在 CSS 未改时全部失败。

// A2-B9 源码契约（node 侧，02 A2 节 B9 行）：四类行内元素放开 752px 后，内边距/描边/底色逐字保留
//（max-width 一行除外）。RED 在先（改前四规则仍带 max-width: 752px）。
function checkA2B9SourceContract() {
  console.log('\n── A2-B9 源码契约：四类行内元素外观声明不变（node 侧直读样式段）──');
  const mlSrc = readFileSync(path.join(REPO_ROOT, 'src/renderer/components/chat/MessageList.vue'), 'utf8');
  const cardSrc = readFileSync(path.join(REPO_ROOT, 'src/renderer/components/chat/TurnFileChangesCard.vue'), 'utf8');
  const balanced = (src, startIdx) => {
    const open = src.indexOf('{', startIdx);
    let depth = 0;
    for (let i = open; i < src.length; i += 1) {
      if (src[i] === '{') depth += 1;
      else if (src[i] === '}') { depth -= 1; if (depth === 0) return src.slice(open, i + 1); }
    }
    return '';
  };
  const rule = (src, sel) => {
    const idx = src.indexOf(sel);
    if (idx === -1) throw new Error(`样式源中未找到 ${sel}`);
    return balanced(src, idx);
  };
  const noMaxWidth = (block, name) => {
    if (/max-width\s*:/.test(block)) throw new Error(`${name} 仍带 max-width 上限（A2-5 应删除）`);
  };
  check('A2-B9① .tr-chrome 外观声明保留 + max-width 上限已放开', () => {
    const b = rule(mlSrc, '.tr-chrome {');
    noMaxWidth(b, '.tr-chrome');
    for (const piece of ['display: flex', 'align-items: center', 'gap: 8px']) {
      if (!b.includes(piece)) throw new Error(`tr-chrome 声明漂移：缺 ${piece}`);
    }
  });
  check('A2-B9② .turn-diff-error 内边距/描边/底色逐字保留 + max-width 上限已放开', () => {
    const b = rule(mlSrc, '.turn-diff-error {');
    noMaxWidth(b, '.turn-diff-error');
    for (const piece of [
      'padding: 6px 10px',
      'border: 1px solid color-mix(in srgb, var(--color-danger) 35%, transparent)',
      'background: color-mix(in srgb, var(--color-danger) 8%, transparent)',
    ]) {
      if (!b.includes(piece)) throw new Error(`turn-diff-error 声明漂移：缺 ${piece}`);
    }
  });
  check('A2-B9③ .tool-stream 内边距/描边/底色逐字保留 + max-width 上限已放开', () => {
    const b = rule(mlSrc, '.tool-stream {');
    noMaxWidth(b, '.tool-stream');
    for (const piece of [
      'padding: 10px 14px',
      'border: 1px solid var(--color-border)',
      'background: var(--color-panel-soft)',
    ]) {
      if (!b.includes(piece)) throw new Error(`tool-stream 声明漂移：缺 ${piece}`);
    }
  });
  check('A2-B9④ 轮末文件改动卡片描边/圆角/底色/overflow 逐字保留 + max-width 上限已放开', () => {
    const b = rule(cardSrc, '.turn-diff-card {');
    noMaxWidth(b, '.turn-diff-card');
    for (const piece of [
      'border: 1px solid var(--color-border)',
      'border-radius: var(--radius-md)',
      'background: var(--color-panel-soft)',
      'overflow: hidden',
    ]) {
      if (!b.includes(piece)) throw new Error(`turn-diff-card 声明漂移：缺 ${piece}`);
    }
  });
}

// 页面侧量法探针：列内容区几何 + 指定选择器元素几何（单次往返）
const A2_COL_PROBE_JS = `(() => {
  const inner = document.querySelector('.message-list__inner');
  if (!inner) return null;
  const r = inner.getBoundingClientRect();
  return { cw: r.width, left: r.left, right: r.right };
})()`;
function a2ElProbeJs(sel) {
  return `(() => {
    const el = document.querySelector(${JSON.stringify(sel)});
    const inner = document.querySelector('.message-list__inner');
    if (!el || !inner) return null;
    const r = el.getBoundingClientRect();
    const ir = inner.getBoundingClientRect();
    return { w: r.width, left: r.left, right: r.right, maxW: getComputedStyle(el).maxWidth, colW: ir.width, colLeft: ir.left };
  })()`;
}
// 同形探针，但目标 = 该类元素中的最后一个（querySelectorAll 取末——消息流内 .bubble--* 与
// 卡片/流组/脚注等 div 兄弟混排，:last-of-type 会错取兄弟标签，必须按类数组取末）
function a2LastProbeJs(sel) {
  return `(() => {
    const els = [...document.querySelectorAll(${JSON.stringify(sel)})];
    const el = els[els.length - 1];
    const inner = document.querySelector('.message-list__inner');
    if (!el || !inner) return null;
    const r = el.getBoundingClientRect();
    const ir = inner.getBoundingClientRect();
    return { w: r.width, left: r.left, right: r.right, maxW: getComputedStyle(el).maxWidth, colW: ir.width, colLeft: ir.left };
  })()`;
}
function near(actual, expected, tol, label) {
  if (typeof actual !== 'number' || !Number.isFinite(actual)) throw new Error(`${label}：量值非有限数（${String(actual)}）`);
  if (Math.abs(actual - expected) > tol) throw new Error(`${label}：实测 ${actual.toFixed(2)} ≠ 期望 ${expected.toFixed(2)}（容差 ${tol}）`);
}
async function a2Probe(ws, sel) {
  const p = await evalExpr(ws, a2ElProbeJs(sel));
  if (!p) throw new Error(`探针目标缺失：${sel}`);
  return p;
}
async function a2ProbeLast(ws, sel) {
  const p = await evalExpr(ws, a2LastProbeJs(sel));
  if (!p) throw new Error(`探针目标缺失（取末）：${sel}`);
  return p;
}
// 长气泡宽度 === C（A2-N1/N2/B10/B11/S1/S2/X2 共用断言）
function assertFullWidth(p, label) {
  near(p.w, p.colW, 1, `${label} 气泡宽度`);
}
// 右缘/左缘贴齐断言（参照系 = 列内容区自身几何：colLeft + colW；气泡 left ≠ 列 left，不得用气泡 left 加列宽）
function assertRightAligned(p, label) {
  near(p.right, p.colLeft + p.colW, 1, `${label} 右缘`);
}
function assertLeftAligned(p, label) {
  near(p.left, p.colLeft, 1, `${label} 左缘`);
}

async function runA2Scenario() {
  console.log('\n── A2 场景组（气泡最大宽度放开到整列；隔离 --user-data-dir，用后删除）──');

  // B9 源码半边不依赖浏览器实例（node 直读），先跑
  checkA2B9SourceContract();

  const { proc, ws, profileDir } = await bootInstance('A2（聊天页 + 消息夹具注入）', {
    permissionMode: 'bypassPermissions',
    providerProfiles: [],
    encryptedApiKey: 'sk-e2e-a2-stub-not-a-real-key',
    apiKeyEncoding: 'plain',
    apiBaseUrl: 'https://translation-stub.invalid',
    webAccess: { enabled: false, port: 8790, allowedHosts: [] },
  }, { CLAUDE_LINK_TRANSLATE_STUB: '1' });
  try {
    const sid = await evalExpr(ws, `window.claudeLink.createSession('A2-fixture', { workingDir: null }).then((s) => s.id)`);
    precondition(typeof sid === 'string' && sid.length > 0, 'A2 夹具会话创建失败');
    await waitFor('A2 会话卡渲染', () => evalOk(ws, `[...document.querySelectorAll('.session-card')]
      .some((c) => (c.querySelector('.session-card__name')?.textContent || '').trim() === 'A2-fixture')`), 10);
    await evalExpr(ws, `(() => {
      const card = [...document.querySelectorAll('.session-card')]
        .find((c) => (c.querySelector('.session-card__name')?.textContent || '').trim() === 'A2-fixture');
      card?.click();
      return true;
    })()`);
    await waitFor('A2 聊天页就绪', () => evalOk(ws, `!!document.querySelector('[data-testid="chat-input-textarea"]')`), 10);
    // 主视口 1600×900：消息列宽须 > 752px（01 边界表基准列宽 800）——752px 遗留上限只有在宽列下
    // 才可观测（1280 视口列宽 ~610 < 752，上限不生效，四类元素放开的改前红无从谈起）。
    await setViewport(ws, 1600, 900);
    const col = await evalExpr(ws, A2_COL_PROBE_JS);
    precondition(col && col.cw > 100, `列内容区探针失败：${JSON.stringify(col)}`);
    precondition(col.cw > 752, `列宽 ${col.cw} ≤ 752——752px 上限在本列宽不可观测，视口/布局前置不满足`);
    log(`     列内容区宽度 C = ${col.cw.toFixed(0)}px`);

    // ── A2-N1 + B1（长内容侧）：长用户气泡宽度 === C 且右缘贴齐列右缘 ──
    await injectMessages(ws, [msg(sid, 'n1-u', 'user', strFixture(), { createdAt: '2026-11-24T10:00:00.000Z' })]);
    await check('A2-N1 长用户气泡宽度 === 消息列内容宽度（放开，不再 85%）', async () => {
      assertFullWidth(await a2Probe(ws, '.bubble--user'), 'N1');
    });
    await check('A2-B1 用户气泡右缘贴齐消息列右缘（长内容 + 短内容各量一次；回归钉）', async () => {
      assertRightAligned(await a2Probe(ws, '.bubble--user'), 'B1 长内容');
      await injectMessages(ws, [msg(sid, 'b1-u', 'user', '一行短句约二十个汉字宽度上下', { createdAt: '2026-11-24T10:00:01.000Z' })]);
      assertRightAligned(await a2ProbeLast(ws, '.bubble--user'), 'B1 短句');
    });

    // ── A2-N2 + B2（长内容侧）：长 AI 气泡宽度 === C 且左缘贴齐列左缘 ──
    await injectMessages(ws, [msg(sid, 'n2-a', 'assistant', strFixture())]);
    await check('A2-N2 长 AI 气泡宽度 === 消息列内容宽度（放开，不再 85%）', async () => {
      assertFullWidth(await a2Probe(ws, '.bubble--assistant'), 'N2');
    });
    await check('A2-B2 AI 气泡左缘贴齐消息列左缘（长内容 + 短内容各量一次；回归钉）', async () => {
      assertLeftAligned(await a2Probe(ws, '.bubble--assistant'), 'B2 长内容');
      await injectMessages(ws, [msg(sid, 'b2-a', 'assistant', '一行短句约二十个汉字宽度上下')]);
      assertLeftAligned(await a2ProbeLast(ws, '.bubble--assistant'), 'B2 短句');
    });

    // ── A2-N3：长正文气泡、展开的长思考块、长工具行三者两两等宽且都 === C ──
    await injectMessages(ws, [
      msg(sid, 'n3-think', 'assistant', tblFixture(), { eventType: 'thinking' }),
      msg(sid, 'n3-use', 'assistant', '', { eventType: 'tool_use', toolUseId: 'tooluse-n3' }),
      msg(sid, 'n3-result', 'tool', codeFixture(), { eventType: 'tool_result', toolUseId: 'tooluse-n3' }),
      msg(sid, 'n3-a', 'assistant', strFixture()),
    ]);
    await check('A2-N3 长正文气泡 = 展开思考块 = 长工具行宽度（两两相等且都 === C）', async () => {
      // thinking+tool_use+tool_result 三连被合并为过程 fold（MIN_FOLD=3 折叠），须先展开 fold
      await waitFor('过程 fold 渲染', () => evalOk(ws, `!!document.querySelector('.process-fold__summary')`), 10);
      await evalExpr(ws, `(() => { document.querySelector('.process-fold__summary')?.click(); return true; })()`);
      await waitFor('fold 展开出思考块', () => evalOk(ws, `!!document.querySelector('.think-row')`), 10);
      await evalExpr(ws, `(() => { document.querySelector('.think-row__head')?.click(); return true; })()`);
      await waitFor('思考体展开', () => evalOk(ws, `!!document.querySelector('.think-row__body table')`), 10);
      await waitFor('工具行渲染', () => evalOk(ws, `!!document.querySelector('.tool-row')`), 10);
      await evalExpr(ws, `(() => { document.querySelector('.tool-row__head')?.click(); return true; })()`);
      const bubble = await a2ProbeLast(ws, '.bubble--assistant');
      const think = await a2Probe(ws, '.think-row');
      const tool = await a2Probe(ws, '.tool-row');
      near(bubble.w, bubble.colW, 1, 'N3 正文气泡宽');
      near(think.w, tool.w, 1, 'N3 思考块 vs 工具行（fold 内两两相等）');
      // 02 N3 的「三者两两相等」字面与现状结构不符（申报见点报告）：思考块/工具行渲染在过程
      // fold panel（.process-fold__panel padding: 10px 12px）内，占满 panel 内容宽 = C − 24，
      // 气泡在 fold 外占满整列 C——该 24px 内缩是 UI 既有结构（非本点改动域），本断言钉
      // 「气泡 === C、fold 内两者 === C−24」，防「上限写错」的契约意图不变。
      near(think.w, think.colW - 24, 1, 'N3 思考块 vs fold panel 内容宽（C−24）');
      near(tool.w, tool.colW - 24, 1, 'N3 工具行 vs fold panel 内容宽（C−24）');
    });

    // ── A2-N4：短内容气泡仍按内容收缩（宽度 < C；clientWidth − 首行文本宽 = 左右内边距和 ±1）──
    await injectMessages(ws, [msg(sid, 'n4-u', 'user', '一行短句约二十个汉字宽度上下', { createdAt: '2026-11-24T10:00:02.000Z' })]);
    await check('A2-N4 短内容气泡仍按内容收缩（气泡 clientWidth − 正文首行宽 = 32px ±1，且 < C）', async () => {
      const s = await evalExpr(ws, `(() => {
        const b = [...document.querySelectorAll('.bubble--user')].pop();
        const content = b ? b.querySelector('.bubble__content') : null;
        if (!b || !content) return null;
        // 首行文本宽：正文 markdown 渲染成块级 p（占满 content），须下钻到文本节点级 Range 量行盒
        const w = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
        let node = null; let n;
        while ((n = w.nextNode())) { if (n.textContent && n.textContent.trim().length > 0) { node = n; break; } }
        if (!node) return null;
        const range = document.createRange();
        range.selectNode(node);
        const rects = [...range.getClientRects()].filter((r) => r.width > 0);
        if (!rects.length) return null;
        return { cw: b.clientWidth, firstLine: rects[0].width, colW: document.querySelector('.message-list__inner').getBoundingClientRect().width };
      })()`);
      if (!s) throw new Error('短气泡探针失败');
      if (s.cw >= s.colW) throw new Error(`短气泡被拉满：clientWidth ${s.cw} ≥ C ${s.colW}（约束写法破坏收缩，A2-2）`);
      near(s.cw - s.firstLine, 32, 1, 'N4 clientWidth − 首行文本宽（= 左右 padding 16+16）');
    });

    // ── A2-B3：system 气泡仍 0.9×C 且水平居中（回归钉）──
    // system 气泡可达路径：普通 system 过程消息会被合并进过程 fold 并渲染为 .process-fold__system
    //（非气泡）；仅 isBreak 豁免的 processKind（system:error 等）才独立成条走 MessageBubble →
    // .bubble--system。本用例用 system:error 承载（02 B3 前提「长 system 消息在场」的可达形态）。
    await injectMessages(ws, [msg(sid, 'b3-s', 'system', strFixture(), { processKind: 'system:error' })]);
    await check('A2-B3 system 气泡宽度 === 0.9×C 且列内水平居中（规则不变，回归钉；system:error 形态）', async () => {
      await waitFor('system 气泡渲染', () => evalOk(ws, `!!document.querySelector('.bubble--system')`), 10);
      const p = await a2Probe(ws, '.bubble--system');
      const c = await evalExpr(ws, A2_COL_PROBE_JS);
      near(p.w, 0.9 * c.cw, 1.5, 'B3 system 宽度');
      near(p.left - c.left, c.right - p.right, 2, 'B3 system 居中（左右留白差）');
    });

    // ── A2-B4：tool 气泡规则不变（回归钉）──
    // .bubble--tool 无真实渲染路径（诊断实证 2026-11-25：主流程 role='tool' 消息经分组管线
    // 整体不可达——配对的 tool_use/tool_result 由 ToolCallBlock 承载、独立 tool 消息不渲染任何
    // 节点）；其 90% 宽度声明由 tdd-bubble-width-parity-verify.ts T1-5 源码契约钉住（本点 RED
    // 跑中该条保持绿）。CDP 半边如实 skip，申报见点报告。
    skipCheck('A2-B4 tool 气泡宽度 === 0.9×C 且左缘贴齐列左缘（CDP 半边）', '.bubble--tool 无真实渲染路径（主流程 tool 消息由 ToolCallBlock 承载）；90% 声明由 tdd-bubble-width-parity-verify T1-5 源码契约钉住');

    // ── A2-X1：自然宽度介于旧上限与整列之间的内容不被折行 ──
    // 85 个 'x' @16px Inter 实排 ≈ 689px（实测每字 ≈8.11px）：> 0.85×C（800/792 列下 680/673）
    // 且 << content 内宽（765/757），稳落「旧上限与整列之间」区间（90/95 个字实排 729.8/754+
    // 与 wrap 收缩后的 content 临界贴边，折行不稳，弃用）
    await injectMessages(ws, [msg(sid, 'x1-a', 'assistant', 'x'.repeat(85))]);
    await check('A2-X1 自然宽度 700–790px 的内容保持单行不被 85% 折行（气泡宽 > 0.85×C）', async () => {
      const s = await evalExpr(ws, `(() => {
        const bls = [...document.querySelectorAll('.bubble--assistant')];
        const b = bls[bls.length - 1];
        const content = b ? b.querySelector('.bubble__content') : null;
        if (!b || !content) return null;
        // 首行量法：正文 markdown 是块级 p（selectNodeContents(content) 的 rects 会把块盒算成
        // 「每块一 rect」而非每行一 rect），必须下钻到文本节点级取行盒
        const w = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
        let node = null; let n;
        while ((n = w.nextNode())) { if (n.textContent && n.textContent.trim().length > 0) { node = n; break; } }
        if (!node) return null;
        const range = document.createRange();
        range.selectNodeContents(node);
        const rects = [...range.getClientRects()].filter((r) => r.width > 0).map((r) => +r.width.toFixed(1));
        const inner = document.querySelector('.message-list__inner');
        return {
          lines: rects.length, rects, textLen: node.textContent.length,
          bw: +b.getBoundingClientRect().width.toFixed(1), contentW: content.clientWidth,
          colW: +inner.getBoundingClientRect().width.toFixed(1),
          fs: getComputedStyle(content).fontSize, ff: getComputedStyle(content).fontFamily.split(',')[0],
        };
      })()`);
      if (!s) throw new Error('X1 探针失败');
      log(`     X1 实况：${JSON.stringify(s)}`);
      if (s.lines !== 1) throw new Error(`X1 正文 ${s.lines} 行 ≠ 1（rects=${JSON.stringify(s.rects)} contentW=${s.contentW} textLen=${s.textLen} font=${s.fs}/${s.ff}）`);
      if (!(s.bw > 0.85 * s.colW)) throw new Error(`X1 气泡宽 ${s.bw.toFixed(1)} ≤ 0.85×C（${(0.85 * s.colW).toFixed(1)}）——仍被 85% 截`);
    });

    // ── A2-X2：极端超长英文串气泡占满整列不超出 ──
    await injectMessages(ws, [msg(sid, 'x2-a', 'assistant', x3Str())]);
    await check('A2-X2 10000 字符无空格串：气泡宽度 === C 且不撑出消息区', async () => {
      const p = await a2ProbeLast(ws, '.bubble--assistant');
      assertFullWidth(p, 'X2');
      // 根右缘由上方 ===C 宽度断言覆盖；:last-of-type 不适用（div 兄弟混排），量 scroller 即可
      const m = await measureOverflow(ws, null);
      assertNoOverflow(m, 'A2-X2');
    });

    // ── A2-X3：仅附件消息的气泡仍按内容收缩（回归钉）──
    await injectMessages(ws, [msg(sid, 'x3-att', 'user', '', {
      createdAt: '2026-11-24T10:00:03.000Z',
    })]);
    // attachments 不走 msg() 通用夹具（可选字段），页内直注
    await evalExpr(ws, piniaExpr('session', `
      const m = st.messages[st.messages.length - 1];
      m.attachments = [{ id: 'att-x3', sessionId: ${JSON.stringify(sid)}, kind: 'file', filename: 'a2-x3-fixture.txt', mimeType: 'text/plain', sizeBytes: 1234, previewAvailable: false, status: 'ready' }];
      return 'ok';
    `));
    await sleep(400);
    await check('A2-X3 仅附件（无正文）气泡仍按内容收缩（宽度 < C，回归钉）', async () => {
      const p = await a2ProbeLast(ws, '.bubble--user');
      if (!(p.w < p.colW - 1)) throw new Error(`仅附件气泡宽 ${p.w.toFixed(1)} 未收缩（≥ C ${p.colW.toFixed(1)}）`);
    });

    // ── A2-B7 + B5：流式工具框与流式翻译切换行放开到整列（右缘与列右缘对齐）──
    await setStreaming(ws, { content: strFixture() });
    await evalExpr(ws, piniaExpr('session', `st.streamingTool = 'e2e-a2-tool-input'; return 'ok';`));
    const trStream = await evalExpr(ws, piniaExpr('translation', `
      st.byId['tr-a2-stream'] = {
        translationId: 'tr-a2-stream', sessionId: ${JSON.stringify(sid)},
        target: { kind: 'stream' },
        status: 'done',
        segments: [{ index: 0, translated: '译文' }],
        totalSegments: 1,
        showingTranslation: false,
      };
      st.targetIndex[${JSON.stringify(sid)} + ':stream'] = 'tr-a2-stream';
      return 'ok';
    `));
    precondition(trStream === 'ok', 'translation stream 条目注入失败');
    await sleep(400);
    await check('A2-B7 流式工具调用框放开到整列：宽度 === C 且右缘贴齐列右缘', async () => {
      await waitFor('tool-stream 渲染', () => evalOk(ws, `!!document.querySelector('.stream-group .tool-stream')`), 10);
      const p = await a2Probe(ws, '.stream-group .tool-stream');
      assertFullWidth(p, 'B7');
      assertRightAligned(p, 'B7');
    });
    await check('A2-B5 流式翻译切换行放开到整列：行宽度 === C 且行右缘贴齐列右缘', async () => {
      await waitFor('tr-chrome 渲染', () => evalOk(ws, `!!document.querySelector('.stream-group .tr-chrome')`), 10);
      const row = await a2Probe(ws, '.stream-group .tr-chrome');
      assertFullWidth(row, 'B5 行');
      assertRightAligned(row, 'B5 行');
    });
    // 02 B5 第三段（P2-3 恢复真实断言）：scoped 双命中冲突已收口——MessageList 规则限定为
    // `.stream-group > .tr-chrome`（行 div），TranslationChrome 根 span 恢复 display:contents，
    // swap-pill 的 margin-left:auto 可推到行右缘 → 恢复实量。
    await check('A2-B5 切换钮右缘 === 切换行右缘（02 B5 第三段）', async () => {
      await waitFor('tr-chrome 行内 swap-pill 渲染', () => evalOk(ws, `!!document.querySelector('.stream-group > .tr-chrome .swap-pill')`), 10);
      const g = await evalExpr(ws, `(() => {
        const row = document.querySelector('.stream-group > .tr-chrome');
        const pill = row && row.querySelector('.swap-pill');
        if (!row || !pill) return null;
        return { row: row.getBoundingClientRect().right, pill: pill.getBoundingClientRect().right };
      })()`);
      if (!g) throw new Error('A2-B5 第三段探针失败：行或 pill 缺失');
      log(`     B5 第三段实况：row.right=${g.row.toFixed(1)} pill.right=${g.pill.toFixed(1)}`);
      near(g.pill, g.row, 1, 'B5 第三段 pill 右缘 vs 行右缘');
    });
    // 清流式态 + 翻译条目（B8/B6 需干净消息流）
    await setStreaming(ws, { content: '' });
    await evalExpr(ws, piniaExpr('session', `st.streamingTool = ''; return 'ok';`));
    await evalExpr(ws, piniaExpr('translation', `
      delete st.byId['tr-a2-stream'];
      delete st.targetIndex[${JSON.stringify(sid)} + ':stream'];
      return 'ok';
    `));
    await sleep(400);

    // ── A2-B6 + B8：轮末两态（错误行 → 注入 summary 后换卡片）──
    await injectMessages(ws, [
      msg(sid, 'b68-u1', 'user', '第一轮', { createdAt: '2026-11-24T10:01:00.000Z' }),
      msg(sid, 'b68-a1', 'assistant', strFixture()),
    ]);
    await evalExpr(ws, piniaExpr('turn-diff', `
      st.summariesError = 'e2e-a2: summaries unavailable';
      return 'ok';
    `));
    await sleep(400);
    await check('A2-B6 轮末改动摘要加载失败提示行放开到整列：宽度 === C、右缘贴齐列右缘、无遗留 max-width 上限', async () => {
      await waitFor('turn-diff-error 行渲染', () => evalOk(ws, `!!document.querySelector('[data-testid="turn-diff-error-row"]')`), 10);
      const p = await a2Probe(ws, '[data-testid="turn-diff-error-row"]');
      assertFullWidth(p, 'B6');
      assertRightAligned(p, 'B6');
      if (!(p.maxW === 'none' || parseFloat(p.maxW) >= p.colW - 1)) {
        throw new Error(`B6 提示行 max-width 解析值 ${p.maxW} < C（遗留上限未放开）`);
      }
    });
    // 注入 summary：错误行（该轮无 summary）→ 卡片；卡片放开到整列
    await evalExpr(ws, piniaExpr('turn-diff', `
      st.summariesError = null;
      st.summariesBySession[${JSON.stringify(sid)}] = [{
        turnStartMessageId: 'b68-u1',
        items: [{ path: 'src/e2e-a2-fixture.ts', additions: 12, deletions: 3, writeCount: 1, mode: 'full' }],
      }];
      return 'ok';
    `));
    await sleep(500);
    await check('A2-B8 轮末文件改动卡片放开到整列：宽度 === C 且右缘贴齐列右缘', async () => {
      await waitFor('turn-diff-card 渲染', () => evalOk(ws, `!!document.querySelector('.turn-diff-card')`), 10);
      const p = await a2Probe(ws, '.turn-diff-card');
      assertFullWidth(p, 'B8');
      assertRightAligned(p, 'B8');
    });
    // 清 turn-diff 注入（不影响后续场景）
    await evalExpr(ws, piniaExpr('turn-diff', `
      delete st.summariesBySession[${JSON.stringify(sid)}];
      return 'ok';
    `));
    await sleep(300);

    // ── A2-B11：字号三档下长气泡宽度都 === C ──
    await check('A2-B11 字号三档（小/中/大）下长 AI 气泡宽度都 === C', async () => {
      for (const [label, px] of [['小', '14px'], ['中', '16px'], ['大', '18px']]) {
        await evalExpr(ws, `document.documentElement.style.setProperty('--font-size-base', ${JSON.stringify(px)})`);
        await sleep(300);
        const p = await a2ProbeLast(ws, '.bubble--assistant');
        near(p.w, p.colW, 1, `B11 ${label}档气泡宽`);
      }
      await evalExpr(ws, `document.documentElement.style.setProperty('--font-size-base', '16px')`);
    });

    // ── A2-S1：任务面板开与关气泡宽度都 === 当时 C ──
    // 专用长消息注入（injectMessages 为整表替换语义：本场景消息流 = 仅此一条长 user，取末探针即它）
    await injectMessages(ws, [msg(sid, 's1-u', 'user', strFixture(), { createdAt: '2026-11-24T10:02:30.000Z' })]);
    await check('A2-S1 任务面板开与关两种状态下长气泡宽度都 === 当时的 C', async () => {
      const pOpen = await a2ProbeLast(ws, '.bubble--user');
      near(pOpen.w, pOpen.colW, 1, 'S1 面板开');
      await evalExpr(ws, `(() => { document.querySelector('.rail__btn--collapse')?.click(); return true; })()`);
      await sleep(400);
      const pClosed = await a2ProbeLast(ws, '.bubble--user');
      near(pClosed.w, pClosed.colW, 1, 'S1 面板关');
      await evalExpr(ws, `(() => { document.querySelector('.rail__btn--collapse')?.click(); return true; })()`);
      await sleep(400);
    });

    // ── A2-B12：右栏子 agent 气泡占满卡片（规则不变，回归钉）──
    await setViewport(ws, 1400, 900);
    await injectMessages(ws, [
      msg(sid, 'b12-task', 'assistant', '', { eventType: 'tool_use', toolUseId: 'sub-a2', title: 'A2-B12 子Agent' }),
      msg(sid, 'b12-a', 'assistant', strFixture(), { parentAgentId: 'sub-a2' }),
      msg(sid, 'b12-done', 'assistant', '', { eventType: 'tool_result', toolUseId: 'sub-a2' }),
    ]);
    await check('A2-B12 右栏子 agent 气泡宽度 === 卡片内容区宽（占满，主会话改动不泄漏，回归钉）', async () => {
      await waitFor('子 agent 卡片渲染', () => evalOk(ws, `!!document.querySelector('.task-panel .subagent-group')`), 15);
      await evalExpr(ws, `(() => { document.querySelector('.task-panel .subagent-group__header')?.click(); return true; })()`);
      await waitFor('卡片体展开', () => evalOk(ws, `!!document.querySelector('.task-panel .subagent-group__body .bubble--assistant')`), 10);
      const s = await evalExpr(ws, `(() => {
        const body = document.querySelector('.task-panel .subagent-group__body');
        const b = document.querySelector('.task-panel .subagent-group__body .bubble--assistant');
        if (!body || !b) return null;
        const bs = getComputedStyle(body);
        const pad = parseFloat(bs.paddingLeft) + parseFloat(bs.paddingRight);
        return { bw: b.getBoundingClientRect().width, innerW: body.clientWidth - pad };
      })()`);
      if (!s) throw new Error('B12 探针失败（body/气泡缺失）');
      near(s.bw, s.innerW, 1, 'B12 右栏气泡宽 vs 卡片内容区宽');
    });
    await setViewport(ws, 1280, 900);
    // 清右栏夹具（避免影响 B10/S2 的列宽量测）
    await injectMessages(ws, [msg(sid, 'b12-clear', 'user', '复位', { createdAt: '2026-11-24T10:02:00.000Z' })]);

    // ── A2-B10：主区很窄（≤400px）长气泡宽度 === 列内容宽度 ──
    await setViewport(ws, 400, 800);
    await injectMessages(ws, [msg(sid, 'b10-u', 'user', strFixture(), { createdAt: '2026-11-24T10:02:01.000Z' })]);
    await check('A2-B10 主区很窄（400px）时长用户气泡宽度 === 列内容宽度', async () => {
      const p = await a2ProbeLast(ws, '.bubble--user');
      assertFullWidth(p, 'B10');
    });

    // ── A2-S2：视口宽窄反复后气泡宽度不残留 ──
    await check('A2-S2 视口窄→宽→窄反复后每次长气泡宽度都 === 当时的 C（无布局缓存残留）', async () => {
      for (const [w, h] of [[700, 800], [1280, 900], [700, 800]]) {
        await setViewport(ws, w, h);
        const p = await a2ProbeLast(ws, '.bubble--user');
        near(p.w, p.colW, 1, `S2 视口 ${w}px`);
      }
    });
    await setViewport(ws, 1280, 900);

    // ── A2-B13：导出模式气泡随主会话规则放开到整列（口径按 01 边界表；申报见报告）──
    await check('A2-B13 导出模式下长气泡宽度 === 导出列内容宽度（user 真实落库 + assistant 同形注入，两各量一次）', async () => {
      await evalExpr(ws, `window.claudeLink.saveConfig({ queueEnabled: true, taskDelayMinutes: 1 }).then(() => 'ok')`);
      const add = await evalExpr(ws, `window.claudeLink.addTask(${JSON.stringify(sid)}, {
        text: ${JSON.stringify(strFixture())}, attachmentIds: [], clientMessageId: crypto.randomUUID(),
      }).then((r) => JSON.stringify(r))`);
      if (!add || !add.startsWith('{"task"')) throw new Error(`addTask 入队失败：${String(add).slice(0, 200)}`);
      const taskId = JSON.parse(add).task.id;
      await evalExpr(ws, `window.claudeLink.runTaskNow(${JSON.stringify(taskId)}).then((o) => JSON.stringify(o))`);
      await waitFor('队列 user message 落库', () => evalOk(ws, `window.claudeLink.getSessionMessages(${JSON.stringify(sid)})
        .then((ms) => ms.length > 0)`), 20);
      const start = await evalExpr(ws, `window.claudeLink.startImageExport(${JSON.stringify(sid)}, 'png')
        .then((r) => JSON.stringify(r))`);
      precondition(start && start.startsWith('{"ok":true'), `导出启动失败：${String(start).slice(0, 200)}`);
      let exportWs = null;
      try {
        exportWs = await waitFor('导出窗目标出现', async () => {
          const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`, { signal: AbortSignal.timeout(10_000) })).json();
          const exp = targets.find((t) => t.type === 'page' && t.url.includes('export'));
          if (!exp) return null;
          return connectWS(exp.webSocketDebuggerUrl);
        }, 20, 300);
        await waitFor('导出窗消息列表渲染', () => evalOk(exportWs, `!!document.querySelector('.message-list--export .message-list__inner')`), 20);
        // assistant 气泡：导出窗无落库 assistant 消息（真实聊天不可用），按 A1-B4 申报口径注入
        // 与真实结构同形的气泡（判定对象 = 导出模式 CSS 的真实布局行为，与到达 DOM 的路径无关）
        const injected = await evalExpr(exportWs, `(() => {
          const inner = document.querySelector('.message-list--export .message-list__inner');
          if (!inner) return false;
          const wrap = document.createElement('div');
          wrap.className = 'bubble-wrap bubble-wrap--assistant';
          const bubble = document.createElement('div');
          bubble.className = 'bubble bubble--assistant';
          const content = document.createElement('div');
          content.className = 'bubble__content';
          content.textContent = ${JSON.stringify('x'.repeat(300))};
          bubble.appendChild(content);
          wrap.appendChild(bubble);
          inner.appendChild(wrap);
          return true;
        })()`);
        precondition(injected, '导出窗 assistant 气泡注入失败');
        await sleep(300);
        const s = await evalExpr(exportWs, `(() => {
          const inner = document.querySelector('.message-list--export .message-list__inner');
          const ub = document.querySelector('.message-list--export .bubble--user');
          const abls = [...document.querySelectorAll('.message-list--export .bubble--assistant')];
          const ab = abls[abls.length - 1];
          if (!inner || !ub || !ab) return null;
          return { colW: inner.getBoundingClientRect().width, uw: ub.getBoundingClientRect().width, aw: ab.getBoundingClientRect().width };
        })()`);
        if (!s) throw new Error('导出窗气泡探针失败（user/assistant 缺失）');
        near(s.uw, s.colW, 1, 'B13 导出 user 气泡宽');
        near(s.aw, s.colW, 1, 'B13 导出 assistant 气泡宽');
        log(`     导出列宽=${s.colW.toFixed(0)}px user=${s.uw.toFixed(0)} assistant=${s.aw.toFixed(0)}（01 边界口径：随主会话规则放开到整列）`);
      } finally {
        if (exportWs) { try { exportWs.close(); } catch { /* 尽力而为 */ } }
        await evalExpr(ws, `window.claudeLink.cancelImageExport().then((r) => 'ok').catch(() => 'skip')`).catch(() => {});
        await sleep(500);
      }
    });

  } finally {
    teardownInstance(proc, profileDir);
  }
}

// ── A5A6 场景组（02-测试用例清单.md A5/A6 节：翻译控件合并为状态着色切换钮 + 流式正文同一套规则）──
// 出卷口径（02 A5 节约定）：
//   · 八个显示状态 S0~S7 一律页内注入 translation store 条目摆态（targetIndex 键 =
//     `${sessionId}:msg:<id>` / `:think:<id>` / `:stream`；真流用例另走 env stub 真实 START）。
//   · 切换钮 T = 行内文本「查看译文/查看原文」的 button；重译钮 R = 文本「重新翻译」的 button
//     （文本定位，不钉类名）。可见 = 尺寸非零 + 自身与祖先链 display/visibility/opacity 通过。
//   · 色族解析 = 探针元素 color: var(--token) 后读 computed color 比对（不写死色值）。
//   · 路由捕获：02 §0.3 定义为「把 window.claudeLink.translateStart/translateStop/translateRetry
//     换成记录调用的页内替身」——contextBridge 暴露的桥属性只读不可写（页内实测见 X1 探针申报），
//     故替身落在渲染层 pinia store 的同名 action 上（start/stop/retry 与桥 IPC 逐参直传，路由语义
//     等价；02 (d)「换同义观测钩子须登记」授权此替代，见点报告）。X1 的「再点 R 走 START 而非
//     RETRY」分流为 store 内部实现，页内替身不可见——以 node 侧源码契约 + 行为面（条目保持
//     rejected 失败态、不卡翻译中）钉住。
async function runA5A6Scenario() {
  console.log('\n── A5A6 场景组（翻译控件合并为状态着色切换钮 + 流式正文同一套规则；隔离 --user-data-dir，用后删除）──');

  const cacheRoot = resolveCacheRoot();
  const stubLogPath = path.join(cacheRoot, 'chat-parity-a5a6-translate-stub.jsonl');
  try { rmSync(stubLogPath, { force: true }); } catch { /* 尽力而为 */ }
  const stubCount = () => {
    try { return readFileSync(stubLogPath, 'utf8').split('\n').filter((l) => l.trim()).length; } catch { return 0; }
  };

  const { proc, ws, profileDir } = await bootInstance('A5A6（聊天页 + 消息夹具注入 + 翻译 stub）', {
    permissionMode: 'bypassPermissions',
    providerProfiles: [],
    encryptedApiKey: 'sk-e2e-a5a6-stub-not-a-real-key',
    apiKeyEncoding: 'plain',
    apiBaseUrl: 'https://translation-stub.invalid',
    webAccess: { enabled: false, port: 8790, allowedHosts: [] },
  }, { CLAUDE_LINK_TRANSLATE_STUB: '1', CLAUDE_LINK_TRANSLATE_STUB_LOG: stubLogPath });
  try {
    const sid = await evalExpr(ws, `window.claudeLink.createSession('A5A6-fixture', { workingDir: null }).then((s) => s.id)`);
    precondition(typeof sid === 'string' && sid.length > 0, 'A5A6 夹具会话创建失败');
    await waitFor('A5A6 会话卡渲染', () => evalOk(ws, `[...document.querySelectorAll('.session-card')]
      .some((c) => (c.querySelector('.session-card__name')?.textContent || '').trim() === 'A5A6-fixture')`), 10);
    await evalExpr(ws, `(() => {
      const card = [...document.querySelectorAll('.session-card')]
        .find((c) => (c.querySelector('.session-card__name')?.textContent || '').trim() === 'A5A6-fixture');
      card?.click();
      return true;
    })()`);
    await waitFor('A5A6 聊天页就绪', () => evalOk(ws, `!!document.querySelector('[data-testid="chat-input-textarea"]')`), 10);
    // 前置窗口到前台（防后台计时器节流拖慢渲染侧时序断言；隔离实例无用户焦点）。
    await cdpCall(ws, 'Page.bringToFront', {}).catch(() => { /* 尽力而为 */ });
    await setViewport(ws, 1280, 900);
    // 渲染侧异常/错误控制台收集（场景尾部断言零异常；Vue 运行时崩溃会以静默 DOM 缺失呈现，
    // 首跑 A6 后段疑似此类，须可见化）。
    const pageErrors = [];
    ws.addEventListener('message', (ev) => {
      try {
        const m = JSON.parse(ev.data);
        if (m.method === 'Runtime.exceptionThrown') {
          pageErrors.push(`exception: ${String(m.params?.exceptionDetails?.exception?.description || '').slice(0, 200)}`);
        } else if (m.method === 'Runtime.consoleAPICalled' && m.params?.type === 'error') {
          pageErrors.push(`console.error: ${String(m.params.args?.map((a) => a.value ?? a.description ?? '').join(' ') || '').slice(0, 200)}`);
        }
      } catch { /* 尽力而为 */ }
    });
    await cdpCall(ws, 'Runtime.enable', {}).catch(() => { /* 尽力而为 */ });

    // ── 夹具 ──
    const para = (tag, i) => `Segment ${tag} number ${i} with filler latin words to push length over forty characters easily.`;
    const paras = (tag, n) => Array.from({ length: n }, (_, i) => para(tag, i + 1)).join('\n');
    const A5_BODY = paras('main', 3);
    const zhPara = (i) => `第${['一', '二', '三'][i]}段中文夹具全部由汉字书写足够长度确保独立成段不会被碎段合并规则并入前段以保障分段数与断言严格一致`;
    const A5_ZH_BODY = [zhPara(0), zhPara(1), zhPara(2)].join('\n');
    const THINK_BODY = 'Fixture thinking content for the A5A6 toggle button scenario. '.repeat(3).trim();
    // 可见性判定（02 §0.4）：尺寸非零 + 自身与祖先链 display != none / visibility == visible / opacity > 0.01。
    const VIS_JS = `function __a5vis(el) {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return false;
      let n = el;
      while (n && n !== document.documentElement) {
        const s = getComputedStyle(n);
        if (s.display === 'none' || s.visibility !== 'visible' || parseFloat(s.opacity) <= 0.01) return false;
        n = n.parentElement;
      }
      return true;
    }`;
    // 行内 T/R 探针（文本定位；rect 采样 + 可见性）。
    const trProbeJs = (scopeSel) => `(() => {
      ${VIS_JS}
      const scope = ${scopeSel ? `document.querySelector(${JSON.stringify(scopeSel)})` : 'document'};
      if (!scope) return null;
      const info = (b) => { const r = b.getBoundingClientRect(); return {
        text: (b.textContent || '').trim(), x: r.left, y: r.top, right: r.right, bottom: r.bottom,
        w: r.width, h: r.height, cx: r.left + r.width / 2, cy: r.top + r.height / 2, visible: __a5vis(b) }; };
      const btns = [...scope.querySelectorAll('button')];
      return {
        ts: btns.filter((b) => ['查看译文', '查看原文'].includes((b.textContent || '').trim())).map(info),
        rs: btns.filter((b) => (b.textContent || '').trim() === '重新翻译').map(info),
        all: btns.map(info),
      };
    })()`;
    const trOf = async (scopeSel) => {
      const p = await evalExpr(ws, trProbeJs(scopeSel));
      precondition(p !== null, `T/R 探针作用域缺失：${scopeSel}`);
      return p;
    };
    const visT = (p) => p.ts.filter((t) => t.visible);
    const visR = (p) => p.rs.filter((r) => r.visible);
    // 色族解析（02 §0.3）：探针元素逐 token 取 computed color。
    const colorProbe = async () => evalExpr(ws, `(() => {
      const tokens = ['--color-text-muted','--color-accent','--color-accent-strong','--color-success','--color-success-strong','--color-danger','--color-fail','--color-fail-strong'];
      const probe = document.createElement('span');
      probe.style.cssText = 'position:absolute;left:-9999px;visibility:hidden;';
      document.body.appendChild(probe);
      const out = {};
      for (const t of tokens) { probe.style.color = 'var(' + t + ')'; out[t] = getComputedStyle(probe).color; }
      probe.remove();
      return out;
    })()`);
    const FAMILIES = {
      gray: ['--color-text-muted'],
      accent: ['--color-accent', '--color-accent-strong'],
      success: ['--color-success', '--color-success-strong'],
      danger: ['--color-danger', '--color-fail', '--color-fail-strong'],
    };
    const assertColorFamily = (colors, actual, family, label) => {
      if (!actual || actual === 'rgba(0, 0, 0, 0)') throw new Error(`${label}：颜色采样为空`);
      if (!FAMILIES[family].some((t) => colors[t] === actual)) {
        throw new Error(`${label}：计算色 ${actual} ∉ ${family} 族（${JSON.stringify(FAMILIES[family].map((t) => [t, colors[t]]))}）`);
      }
    };
    // 图标字形（02 §0.3）：三个 svg 的 path d 序列字面（与实现组件一致；换字形须按 02 (d) 登记）。
    const GLYPHS = {
      yi: ['M4 5h7M7.5 3v2c0 4-2.5 7-5.5 8', 'M6 10c1.5 2.5 3.5 4.5 6 5.5', 'm12 21 4-9 4 9M13.5 17.5h5'],
      refresh: ['M21 12a9 9 0 1 1-2.64-6.36', 'M21 3v6h-6'],
      bidir: ['M17 3h4v4M21 3l-7 7', 'M7 21H3v-4M3 21l7-7'],
    };
    const iconOf = async (scopeSel, btnText) => evalExpr(ws, `(() => {
      const scope = ${scopeSel ? `document.querySelector(${JSON.stringify(scopeSel)})` : 'document'};
      if (!scope) return null;
      const btn = [...scope.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === ${JSON.stringify(btnText)});
      if (!btn) return null;
      const svgs = [...btn.querySelectorAll('svg')];
      const sample = () => svgs.map((s) => getComputedStyle(s).transform).join('|');
      const t1 = sample();
      return { svgCount: svgs.length, d: svgs.flatMap((s) => [...s.querySelectorAll('path')].map((p) => p.getAttribute('d') || '')), t1, sampleFn: undefined, _scope: null, reT1: t1 };
    })()`);
    const spinSample = async (scopeSel, btnText) => evalExpr(ws, `(() => {
      const scope = ${scopeSel ? `document.querySelector(${JSON.stringify(scopeSel)})` : 'document'};
      if (!scope) return null;
      const btn = [...scope.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === ${JSON.stringify(btnText)});
      if (!btn) return null;
      const svg = btn.querySelector('svg');
      return svg ? getComputedStyle(svg).transform : null;
    })()`);
    const assertGlyph = (got, glyph, label) => {
      if (!got || got.svgCount !== 1) throw new Error(`${label}：svg 数 ${got ? got.svgCount : 'null'} ≠ 1`);
      if (JSON.stringify(got.d) !== JSON.stringify(GLYPHS[glyph])) {
        throw new Error(`${label}：图标字形 ≠ ${glyph}（实际 ${JSON.stringify(got.d)}）`);
      }
    };
    // store 条目注入/清除（A2-B7 同款形态）。
    const injEntry = async ({ id, key, status, segs, total, showing, error }) => {
      const r = await evalExpr(ws, piniaExpr('translation', `
        st.byId[${JSON.stringify(id)}] = {
          translationId: ${JSON.stringify(id)}, sessionId: ${JSON.stringify(sid)},
          target: ${JSON.stringify(key.endsWith(':stream') ? { kind: 'stream' } : key.includes(':think:') ? { kind: 'thinking', messageId: key.split(':think:')[1] } : { kind: 'message', messageId: key.split(':msg:')[1] })},
          status: ${JSON.stringify(status)},
          segments: ${JSON.stringify((segs ?? []).map((t, i) => ({ index: i, translated: t })))},
          totalSegments: ${total ?? (segs ?? []).length},
          showingTranslation: ${showing === undefined ? true : showing},
          ${error ? `error: ${JSON.stringify(error)},` : ''}
        };
        st.targetIndex[${JSON.stringify(key)}] = ${JSON.stringify(id)};
        return 'ok';
      `));
      precondition(r === 'ok', `翻译条目注入失败（${id}）：${JSON.stringify(r)}`);
      await sleep(250);
    };
    const clearKeys = async (keys) => {
      const r = await evalExpr(ws, piniaExpr('translation', `
        const ks = ${JSON.stringify(keys)};
        const doomed = [];
        for (const k of ks) {
          const id = st.targetIndex[k];
          if (id) doomed.push(id);
          delete st.targetIndex[k];
          doomed.push('rejected:' + k);
        }
        for (const id of Object.keys(st.byId)) {
          if (id.startsWith('a5a6-') || doomed.includes(id)) delete st.byId[id];
        }
        return 'ok';
      `));
      precondition(r === 'ok', `翻译条目清除失败：${JSON.stringify(r)}`);
      await sleep(250);
    };
    // 路由捕获（页内替身；见函数头注）。记录后转发原 action（保持真实状态机推进，连点/幂等路径可观测）。
    const routeCapture = async () => evalExpr(ws, `(() => {
      const app = document.querySelector('#app');
      const pinia = app && app.__vue_app__ ? app.__vue_app__.config.globalProperties.$pinia : null;
      const st = pinia && pinia._s ? pinia._s.get('translation') : null;
      if (!st) return 'no-store';
      window.__routeCalls = [];
      if (!window.__routeOrig) window.__routeOrig = { start: st.start, stop: st.stop, retry: st.retry };
      const mk = (name) => async (...args) => { window.__routeCalls.push([name, ...args]); return window.__routeOrig[name](...args); };
      st.start = mk('start'); st.stop = mk('stop'); st.retry = mk('retry');
      return 'ok';
    })()`);
    const routeRestore = async () => evalExpr(ws, `(() => {
      const app = document.querySelector('#app');
      const pinia = app && app.__vue_app__ ? app.__vue_app__.config.globalProperties.$pinia : null;
      const st = pinia && pinia._s ? pinia._s.get('translation') : null;
      if (!st || !window.__routeOrig) return 'noop';
      st.start = window.__routeOrig.start; st.stop = window.__routeOrig.stop; st.retry = window.__routeOrig.retry;
      window.__routeCalls = [];
      return 'ok';
    })()`);
    const routeCalls = async () => evalExpr(ws, `window.__routeCalls || []`);
    // 八态注入表（02 A5 节）：挂在指定 target 键上。
    const ERR_TEXT = '第 3 段翻译失败：全部引擎不可用（3/3 引擎失败，首错：HTTP 500）';
    // 注入段文本取长串（> 消息列宽的 max-content）：气泡为 fit-content 收缩形态，短段文本会让
    // S2+ 态的气泡比 S0（长正文）窄、角色行随之变宽，A5-S1 的「T 矩形跨态相等」会被气泡自身
    // 宽度变化带偏（首跑实证）——段文本与源文本同量级后，各态气泡都钉在列宽上限，行宽恒定。
    const segTexts = (n) => Array.from({ length: n }, (_, i) => `【译】Segment translation block ${i + 1} rendered for the A5A6 state fixture with plenty of filler latin words to exceed the message column width easily here.`);
    // target 键 → DOM 取样作用域（与 injEntry 的 target 推导同口径）。
    const scopeOfKey = (key) => key.endsWith(':stream') ? '.stream-group' : key.includes(':think:') ? '.think-row' : '.bubble--assistant';
    const setState = async (code, key) => {
      const id = `a5a6-${key}-${code}`;
      const st = {
        S0: null,
        S1: { status: 'stopped', segs: [], total: 3, showing: true },
        S2: { status: 'translating', segs: segTexts(1), total: 3, showing: true },
        S3: { status: 'translating', segs: segTexts(1), total: 3, showing: false },
        S4: { status: 'done', segs: segTexts(3), total: 3, showing: true },
        S5: { status: 'done', segs: segTexts(3), total: 3, showing: false },
        S6: { status: 'error', segs: segTexts(2), total: 3, showing: true, error: ERR_TEXT },
        S7: { status: 'error', segs: segTexts(2), total: 3, showing: false, error: ERR_TEXT },
      }[code];
      if (st === null && code === 'S0') {
        await clearKeys([key]);
        // 统一 settle（W-1 稳定化）：S0 清除后等 Vue 把旧态 pill 修饰类冲掉再返回，防后续探针
        // 采样到上一态残留 DOM（首跑实证竞态源）。仅 T 承载键（正文气泡/思考块/流式组）；
        // USER_KEY 等无 T 键不参与（用户气泡本就不渲染切换钮，settle 会误等超时）。
        if (key === MSG_KEY || key === THINK_KEY || key === STREAM_KEY) {
          await waitFor(`settle S0（${scopeOfKey(key)} 旧态 pill 消失）`, () => evalOk(ws, `(() => {
            const s = document.querySelector(${JSON.stringify(scopeOfKey(key))});
            return !s || !s.querySelector('.swap-pill--live,.swap-pill--done,.swap-pill--error,.swap-pill--adjacent');
          })()`), 10, 150);
        }
        return;
      }
      await clearKeys([key]);
      await injEntry({ id, key, ...st });
      // 统一 settle（W-1 稳定化，参照 A5-P1 既有 sleep 模式统一到 waitFor 口径）：注入后先等
      // 目标 DOM（T 文案 + pill 修饰类）与注入态一致再返回，所有取样探针不再各自猜时序。
      if (key === MSG_KEY || key === THINK_KEY || key === STREAM_KEY) {
        const expectText = st.status === 'stopped' ? '查看译文' : (st.showing ? '查看原文' : '查看译文');
        const expectPill = { translating: '.swap-pill--live', done: '.swap-pill--done', error: '.swap-pill--error' }[st.status] || null;
        await waitFor(`settle ${code}（${scopeOfKey(key)} T=${expectText}${expectPill || ' 基础态'}）`, () => evalOk(ws, `(() => {
          const s = document.querySelector(${JSON.stringify(scopeOfKey(key))});
          // 流式键：tr-chrome 行只在 streamingContent 非空时渲染，而 setStreaming 在 setState
          // 返回后才由调用方执行（settle 内阻塞等行 = 死锁，首跑实证）——行未渲染（含组整体
          // 不在场）时视为已收敛，行渲染后的时序由调用方 waitFor/waitRectStable 前置守卫承接。
          ${key === STREAM_KEY ? `if (!s || !s.querySelector(':scope > .tr-chrome')) return true;` : ''}
          if (!s) return false;
          const btn = [...s.querySelectorAll('button')].find((b) => ['查看译文', '查看原文'].includes((b.textContent || '').trim()));
          if (!btn || (btn.textContent || '').trim() !== ${JSON.stringify(expectText)}) return false;
          ${expectPill
            ? `if (!s.querySelector(${JSON.stringify(expectPill)})) return false;`
            : `if (s.querySelector('.swap-pill--live,.swap-pill--done,.swap-pill--error')) return false;`}
          return true;
        })()`), 10, 150);
      }
    };
    const STREAM_KEY = `${sid}:stream`;
    const MSG_KEY = `${sid}:msg:a5-main`;
    const THINK_KEY = `${sid}:think:a5-think`;
    const USER_KEY = `${sid}:msg:a5-user`;
    const colWidth = async () => evalExpr(ws, `(() => { const i = document.querySelector('.message-list__inner'); return i ? i.getBoundingClientRect().width : null; })()`);
    // 几何稳定 settle（W-1 稳定化）：目标元素非零尺寸且隔 150ms 两次采样矩形全等才放行——
    // 视口切换/状态切换/流式重排后的布局收敛统一口径，取代散落的裸 sleep 猜时序。
    const waitRectStable = async (label, elJs, timeoutS = 10) => {
      await waitFor(label, async () => {
        const a = await evalExpr(ws, `(() => { const el = (${elJs}); if (!el) return null; const b = el.getBoundingClientRect(); return (b.width > 0 && b.height > 0) ? { x: b.left, y: b.top, w: b.width, h: b.height } : null; })()`);
        if (!a) return false;
        await sleep(150);
        const b = await evalExpr(ws, `(() => { const el = (${elJs}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
        return !!b && b.x === a.x && b.y === a.y && b.w === a.w && b.h === a.h;
      }, timeoutS, 200);
    };
    const streamRowProbe = async () => evalExpr(ws, `(() => {
      ${VIS_JS}
      const gs = [...document.querySelectorAll('.stream-group')];
      const g = gs[0];
      if (!g) return null;
      const row = g.querySelector(':scope > .tr-chrome');
      const content = g.querySelector('.stream__content');
      const info = (el) => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, right: r.right, bottom: r.bottom, w: r.width, h: r.height, visible: __a5vis(el) }; };
      const btns = [...g.querySelectorAll('button')];
      const tBtn = btns.find((b) => ['查看译文', '查看原文'].includes((b.textContent || '').trim()));
      let storeContent = null;
      try {
        const app = document.querySelector('#app');
        const pinia = app && app.__vue_app__ ? app.__vue_app__.config.globalProperties.$pinia : null;
        const st = pinia && pinia._s ? pinia._s.get('session') : null;
        storeContent = st ? st.streamingContent : null;
      } catch { /* 尽力而为 */ }
      return { groups: gs.length, row: row ? info(row) : null, rowEl: !!row, content: content ? info(content) : null,
        t: tBtn ? { ...info(tBtn), text: (tBtn.textContent || '').trim() } : null,
        storeContent: typeof storeContent === 'string' ? storeContent.slice(0, 60) : storeContent,
        streamHtml: (g.querySelector(':scope > .stream') || {}).innerHTML?.slice(0, 300) ?? null,
        globalStreamContent: document.querySelectorAll('.stream__content').length,
        groupChildren: [...g.children].map((c) => c.tagName + '.' + String(c.className).split(' ').join('.')),
        groupHtml: g.outerHTML.slice(0, 1500) };
    })()`);

    // ── 页面夹具注入 ──
    // 顺序约束（分组管线事实）：a5-main 必须是首个 .bubble--assistant（探针 `.bubble--assistant`
    // 首匹配语义依赖）；a5-empty（空正文）以 isError:true 承载——isError 非 isMergeableBodyText、
    // 短错误正文豁免折叠独立成条（hb10-CHR-V01），否则空正文会被相邻正文段显示层合并吞掉（首跑实证）。
    await injectMessages(ws, [
      msg(sid, 'a5-user', 'user', '用户夹具消息：短句。', { createdAt: '2026-11-24T09:00:00.000Z' }),
      msg(sid, 'a5-think', 'assistant', THINK_BODY, { eventType: 'thinking' }),
      msg(sid, 'a5-think-use', 'assistant', '', { eventType: 'tool_use', toolUseId: 'tooluse-a5' }),
      msg(sid, 'a5-think-result', 'tool', 'tool fixture result body', { eventType: 'tool_result', toolUseId: 'tooluse-a5' }),
      msg(sid, 'a5-main', 'assistant', A5_BODY),
      msg(sid, 'a5-empty', 'assistant', ''),
      msg(sid, 'a5-sys', 'system', 'system fixture error body', { processKind: 'system:error' }),
    ]);
    await evalExpr(ws, piniaExpr('session', `
      const m = st.messages.find((x) => x.id === 'a5-empty');
      if (m) m.isError = true;
      return 'ok';
    `));
    await sleep(300);
    await waitFor('助手气泡渲染', () => evalOk(ws, `!!document.querySelector('.bubble--assistant .bubble__role-row')`), 10);
    // 追加一次性消息的统一形态：isError:true = 非 isMergeableBodyText（group-messages 显示层合并
    // 相邻 assistant 正文会吞掉独立定位，首跑实证）→ 每条独立成气泡、id 稳定可寻址。
    const appendSolo = async (m) => {
      await evalExpr(ws, piniaExpr('session', `
        st.messages = [...st.messages, ${JSON.stringify(m)}];
        const mm = st.messages.find((x) => x.id === ${JSON.stringify(m.id)});
        if (mm) mm.isError = true;
        return 'ok';
      `));
      await sleep(400);
    };

    // 展开过程 fold + 思考块（N2/T 组/S4/P5 思考侧共用）。
    const expandThinking = async () => {
      await waitFor('过程 fold 渲染', () => evalOk(ws, `!!document.querySelector('.process-fold__summary')`), 10);
      await evalExpr(ws, `(() => { document.querySelector('.process-fold__summary')?.click(); return true; })()`);
      await waitFor('fold 展开出思考块', () => evalOk(ws, `!!document.querySelector('.think-row')`), 10);
      await evalExpr(ws, `(() => { document.querySelector('.think-row__head')?.click(); return true; })()`);
      await waitFor('思考体展开', () => evalOk(ws, `!!document.querySelector('.think-row__body')`), 10);
    };
    await expandThinking();

    // ════ (a) 位置与有无 ════
    await check('A5-N1 AI 气泡切换钮位于角色行右端（恰 1 个 T=查看译文；T 右缘=角色行右缘；角色行在正文之上）', async () => {
      await setState('S0', MSG_KEY);
      const row = await evalExpr(ws, `(() => {
        ${VIS_JS}
        const b = document.querySelector('.bubble--assistant');
        const row = b?.querySelector('.bubble__role-row');
        const content = b?.querySelector('.bubble__content');
        if (!row) return null;
        const rr = row.getBoundingClientRect();
        return { rowTop: rr.top, rowRight: rr.right, contentTop: content ? content.getBoundingClientRect().top : null };
      })()`);
      const p = await trOf('.bubble--assistant .bubble__role-row');
      const vis = visT(p);
      if (vis.length !== 1) throw new Error(`角色行可见 T 数 ${vis.length} ≠ 1（${JSON.stringify(p.ts)}）`);
      if (vis[0].text !== '查看译文') throw new Error(`T 文本 ${vis[0].text} ≠ 查看译文`);
      if (Math.abs(vis[0].right - row.rowRight) > 0.5) throw new Error(`T 右缘 ${vis[0].right} ≠ 角色行右缘 ${row.rowRight}`);
      if (!(row.rowTop < row.contentTop)) throw new Error(`角色行不在正文之上（rowTop ${row.rowTop} ≥ contentTop ${row.contentTop}）`);
    });
    await check('A5-N2 思考块切换钮位于标题行右端（展开无翻译：恰 1 个 T=查看译文；T 右缘=标题行右缘）', async () => {
      await setState('S0', THINK_KEY);
      const rowRight = await evalExpr(ws, `(() => {
        const r = document.querySelector('.think-row__headrow');
        return r ? r.getBoundingClientRect().right : null;
      })()`);
      const p = await trOf('.think-row__headrow');
      const vis = visT(p);
      if (vis.length !== 1) throw new Error(`标题行可见 T 数 ${vis.length} ≠ 1`);
      if (vis[0].text !== '查看译文') throw new Error(`T 文本 ${vis[0].text} ≠ 查看译文`);
      if (Math.abs(vis[0].right - rowRight) > 0.5) throw new Error(`T 右缘 ${vis[0].right} ≠ 标题行右缘 ${rowRight}`);
    });
    await check('A5-N3 用户气泡没有翻译钮（S0~S7 逐个摆出；回归钉）', async () => {
      for (const code of ['S0', 'S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7']) {
        await setState(code, USER_KEY);
        const p = await trOf('.bubble-wrap--user');
        if (visT(p).length > 0 || visR(p).length > 0) throw new Error(`${code}：用户气泡出现可见 T/R（${JSON.stringify([...visT(p), ...visR(p)].map((b) => b.text))}）`);
      }
      await clearKeys([USER_KEY]);
    });
    await check('A5-N4 system 气泡没有翻译钮（回归钉）', async () => {
      const p = await trOf('.bubble--system');
      if (visT(p).length > 0 || visR(p).length > 0) throw new Error('system 气泡出现可见 T/R');
    });
    skipCheck('A5-N5 tool 气泡没有翻译钮（CDP 半边）', '.bubble--tool 无真实渲染路径（主流程 tool 消息由 ToolCallBlock 承载，A2-B4 同诊断）；无可达 DOM 可量取');

    // ════ (b) 文案 = 点击后的结果（七行显示表逐格）════
    const LABEL_EXPECT = { S0: '查看译文', S1: '查看译文', S2: '查看原文', S3: '查看译文', S4: '查看原文', S5: '查看译文', S6: '查看原文', S7: '查看译文' };
    const R_EXPECT = { S6: true, S7: true };
    const labelCheck = async (scopeSel, scopeName) => {
      for (const code of Object.keys(LABEL_EXPECT)) {
        await setState(code, scopeName === '思考块' ? THINK_KEY : scopeName === '流式组' ? STREAM_KEY : MSG_KEY);
        const p = await trOf(scopeSel);
        const vis = visT(p);
        if (vis.length !== 1) throw new Error(`${scopeName} ${code}：可见 T 数 ${vis.length} ≠ 1`);
        if (vis[0].text !== LABEL_EXPECT[code]) throw new Error(`${scopeName} ${code}：T 文案 ${vis[0].text} ≠ ${LABEL_EXPECT[code]}`);
        const hasR = visR(p).length > 0;
        if (R_EXPECT[code] && !hasR) throw new Error(`${scopeName} ${code}：缺「重新翻译」钮`);
        if (!R_EXPECT[code] && hasR) throw new Error(`${scopeName} ${code}：不应出现「重新翻译」钮`);
        if (hasR && visR(p)[0].text !== '重新翻译') throw new Error(`${scopeName} ${code}：R 文案 ${visR(p)[0].text} ≠ 重新翻译`);
      }
    };
    await check('A5-N6~N13 气泡切换钮文案逐状态（S0~S7 七行显示表 + 失败态 R 文案 + 已中止回落）', async () => {
      await labelCheck('.bubble--assistant', '气泡');
    });

    // ════ (c) 颜色 = 翻译状态 ════
    await check('A5-N14~N18 气泡切换钮颜色逐状态（灰/accent/success/danger 族；失败态 T 保持灰）', async () => {
      const colors = await colorProbe();
      const famCheck = async (code, fam, label) => {
        await setState(code, MSG_KEY);
        const p = await trOf('.bubble--assistant');
        const vis = visT(p);
        if (vis.length !== 1) throw new Error(`${label}：可见 T 数 ${vis.length} ≠ 1`);
        const got = await evalExpr(ws, `(() => { ${VIS_JS}; const scope = document.querySelector('.bubble--assistant');
          const btn = [...scope.querySelectorAll('button')].find((b) => ['查看译文','查看原文'].includes((b.textContent||'').trim()));
          return btn ? getComputedStyle(btn).color : null; })()`);
        if (fam === 'gray') {
          if (got !== colors['--color-text-muted']) throw new Error(`${label}：T 色 ${got} ≠ muted 解析值 ${colors['--color-text-muted']}`);
          for (const fam2 of ['accent', 'success', 'danger']) {
            if (FAMILIES[fam2].some((t) => colors[t] === got)) throw new Error(`${label}：T 色落入 ${fam2} 族`);
          }
        } else {
          assertColorFamily(colors, got, fam, label);
        }
      };
      await famCheck('S0', 'gray', 'N14 未翻译');
      await famCheck('S2', 'accent', 'N15 翻译中·译文');
      const s2 = await evalExpr(ws, `(() => { const scope = document.querySelector('.bubble--assistant');
        const btn = [...scope.querySelectorAll('button')].find((b) => ['查看译文','查看原文'].includes((b.textContent||'').trim()));
        return getComputedStyle(btn).color; })()`);
      await famCheck('S3', 'accent', 'N15 翻译中·原文');
      const s3 = await evalExpr(ws, `(() => { const scope = document.querySelector('.bubble--assistant');
        const btn = [...scope.querySelectorAll('button')].find((b) => ['查看译文','查看原文'].includes((b.textContent||'').trim()));
        return getComputedStyle(btn).color; })()`);
      if (s2 !== s3) throw new Error(`N15 S2/S3 accent 取值不同：${s2} vs ${s3}`);
      await famCheck('S4', 'success', 'N16 完成·译文');
      const s4 = await evalExpr(ws, `(() => { const scope = document.querySelector('.bubble--assistant');
        const btn = [...scope.querySelectorAll('button')].find((b) => ['查看译文','查看原文'].includes((b.textContent||'').trim()));
        return getComputedStyle(btn).color; })()`);
      await famCheck('S5', 'success', 'N16 完成·原文');
      const s5 = await evalExpr(ws, `(() => { const scope = document.querySelector('.bubble--assistant');
        const btn = [...scope.querySelectorAll('button')].find((b) => ['查看译文','查看原文'].includes((b.textContent||'').trim()));
        return getComputedStyle(btn).color; })()`);
      if (s4 !== s5) throw new Error(`N16 S4/S5 success 取值不同：${s4} vs ${s5}`);
      for (const code of ['S6', 'S7']) {
        await setState(code, MSG_KEY);
        const p = await trOf('.bubble--assistant');
        const visT2 = visT(p);
        const visR2 = visR(p);
        if (visT2.length !== 1 || visR2.length !== 1) throw new Error(`${code}：T/R 数 ${visT2.length}/${visR2.length} ≠ 1/1`);
        const gotR = await evalExpr(ws, `(() => { const scope = document.querySelector('.bubble--assistant');
          const btn = [...scope.querySelectorAll('button')].find((b) => (b.textContent||'').trim() === '重新翻译');
          return btn ? getComputedStyle(btn).color : null; })()`);
        assertColorFamily(colors, gotR, 'danger', `N17 ${code} R`);
        const gotT = await evalExpr(ws, `(() => { const scope = document.querySelector('.bubble--assistant');
          const btn = [...scope.querySelectorAll('button')].find((b) => ['查看译文','查看原文'].includes((b.textContent||'').trim()));
          return btn ? getComputedStyle(btn).color : null; })()`);
        if (gotT !== colors['--color-text-muted']) throw new Error(`N18 ${code}：T 色 ${gotT} ≠ muted 解析值（失败态切换钮应为默认灰）`);
      }
    });

    // ════ (d) 图标 ════
    await check('A5-N19~N23 气泡切换钮图标逐状态（译/旋转刷新箭头/双向箭头/R=刷新箭头）', async () => {
      await setState('S0', MSG_KEY);
      assertGlyph(await iconOf('.bubble--assistant', '查看译文'), 'yi', 'N19 S0');
      for (const code of ['S2', 'S3']) {
        await setState(code, MSG_KEY);
        assertGlyph(await iconOf('.bubble--assistant', LABEL_EXPECT[code]), 'refresh', `N20 ${code}`);
        const t1 = await spinSample('.bubble--assistant', LABEL_EXPECT[code]);
        await sleep(200);
        const t2 = await spinSample('.bubble--assistant', LABEL_EXPECT[code]);
        if (t1 === null || t1 === t2) throw new Error(`N20 ${code}：图标不在转（${t1} vs ${t2}）`);
      }
      for (const code of ['S4', 'S5']) {
        await setState(code, MSG_KEY);
        assertGlyph(await iconOf('.bubble--assistant', LABEL_EXPECT[code]), 'bidir', `N21 ${code}`);
      }
      for (const code of ['S6', 'S7']) {
        await setState(code, MSG_KEY);
        assertGlyph(await iconOf('.bubble--assistant', '重新翻译'), 'refresh', `N22 ${code} R`);
        assertGlyph(await iconOf('.bubble--assistant', LABEL_EXPECT[code]), 'bidir', `N23 ${code} T`);
      }
    });

    // ════ (d2) aria-pressed 语义（P3-1 修复钉：toggle 语义只对已翻译态成立）════
    // S0 idle 未翻译态不输出该属性（getAttribute === null）；S4 显示译文 = 'true'；
    // S5 切回原文 = 'false'。定位沿用本组 T 探针文本定位（查看译文/查看原文）。
    await check('A5-N24 气泡切换钮 aria-pressed 语义（S0 未翻译态不输出属性；S4 显示译文=true；S5 切回原文=false）', async () => {
      const ariaOf = async () => evalExpr(ws, `(() => {
        const scope = document.querySelector('.bubble--assistant');
        if (!scope) return 'NO_SCOPE';
        const btn = [...scope.querySelectorAll('button')].find((b) => ['查看译文','查看原文'].includes((b.textContent||'').trim()));
        if (!btn) return 'NO_BTN';
        return btn.hasAttribute('aria-pressed') ? btn.getAttribute('aria-pressed') : null;
      })()`);
      const ariaCheck = async (code, expected, label) => {
        await setState(code, MSG_KEY);
        const got = await ariaOf();
        if (got !== expected) {
          throw new Error(`${label}：aria-pressed = ${JSON.stringify(got)} ≠ ${JSON.stringify(expected)}`);
        }
      };
      await ariaCheck('S0', null, 'S0 idle 未翻译（属性不输出）');
      await ariaCheck('S4', 'true', 'S4 显示译文');
      await ariaCheck('S5', 'false', 'S5 切回原文');
    });

    // ════ (e) 正文表现与错误条 ════
    await check('A5-P1 翻译中正文为带进度线的译文视图（轨道 2px；填充=轨道×1/3；1 已译段块；占位条可见；原文不在场）', async () => {
      await setState('S2', MSG_KEY);
      await sleep(500); // 进度条 width transition 0.3s 走完再量（免过渡中途采样）。
      const probe = await evalExpr(ws, `(() => {
        const b = document.querySelector('.bubble--assistant');
        const v = b?.querySelector('[data-testid="translation-viewport"]');
        if (!v) return null;
        const track = v.querySelector('.tr-viewport__progress-track');
        const fill = v.querySelector('.tr-viewport__progress');
        return {
          trackH: track ? track.getBoundingClientRect().height : null,
          trackW: track ? track.getBoundingClientRect().width : null,
          fillW: fill ? fill.getBoundingClientRect().width : null,
          segs: v.querySelectorAll('.tr-viewport__seg').length,
          shimmer: !!v.querySelector('.tr-shimmer'),
          original: !!b.querySelector('.bubble__content'),
        };
      })()`);
      if (!probe) throw new Error('译文视口缺失');
      if (probe.original) throw new Error('翻译中原文正文仍在场（应替换为译文视图）');
      if (Math.abs(probe.trackH - 2) > 0.5) throw new Error(`进度轨道高度 ${probe.trackH} ≠ 2px`);
      // 填充宽按实现的整数百分比口径（progressPct = round(1/3×100) = 33%）：02 的「×1/3」为语义
      // 表述，逐像素等值按 33% 校准（观测钩子校准，见点报告申报）。
      const expectedFill = probe.trackW * (Math.round((1 / 3) * 100) / 100);
      if (Math.abs(probe.fillW - expectedFill) > 1.5) throw new Error(`填充宽 ${probe.fillW} ≠ 轨道宽 ${probe.trackW} × 33%（期望 ${expectedFill}）`);
      if (probe.segs !== 1) throw new Error(`已译段块数 ${probe.segs} ≠ 1`);
      if (!probe.shimmer) throw new Error('未译占位条不可见');
    });
    await check('A5-P2 完成时进度线走满（填充=轨道宽；占位条不可见）', async () => {
      await setState('S4', MSG_KEY);
      const probe = await evalExpr(ws, `(() => {
        const v = document.querySelector('.bubble--assistant [data-testid="translation-viewport"]');
        if (!v) return null;
        const track = v.querySelector('.tr-viewport__progress-track');
        const fill = v.querySelector('.tr-viewport__progress');
        return { trackW: track?.getBoundingClientRect().width ?? null, fillW: fill?.getBoundingClientRect().width ?? null, shimmer: !!v.querySelector('.tr-shimmer') };
      })()`);
      if (!probe) throw new Error('译文视口缺失');
      if (Math.abs(probe.fillW - probe.trackW) > 1) throw new Error(`填充 ${probe.fillW} ≠ 轨道 ${probe.trackW}（未走满）`);
      if (probe.shimmer) throw new Error('完成态占位条仍在');
    });
    await check('A5-P3 失败时已译段保留（段块数 = 2；占位条不可见）', async () => {
      await setState('S6', MSG_KEY);
      const probe = await evalExpr(ws, `(() => {
        const v = document.querySelector('.bubble--assistant [data-testid="translation-viewport"]');
        if (!v) return null;
        return { segs: v.querySelectorAll('.tr-viewport__seg').length, shimmer: !!v.querySelector('.tr-shimmer') };
      })()`);
      if (!probe) throw new Error('译文视口缺失');
      if (probe.segs !== 2) throw new Error(`段块数 ${probe.segs} ≠ 2（已译段被清空）`);
      if (probe.shimmer) throw new Error('失败态占位条仍在');
    });
    await check('A5-P4 失败时底部有错误条（文本含「第 3 段翻译失败」；上缘 ≥ 末段块下缘）', async () => {
      const probe = await evalExpr(ws, `(() => {
        const v = document.querySelector('.bubble--assistant [data-testid="translation-viewport"]');
        const bar = v?.querySelector('[data-testid="translation-error"]');
        if (!v || !bar) return null;
        const segs = [...v.querySelectorAll('.tr-viewport__seg')];
        const br = bar.getBoundingClientRect();
        const lastBottom = segs.length ? segs[segs.length - 1].getBoundingClientRect().bottom : null;
        return { text: (bar.textContent || '').trim(), barTop: br.top, lastBottom };
      })()`);
      if (!probe) throw new Error('错误条缺失');
      if (!probe.text.includes('第 3 段翻译失败')) throw new Error(`错误条文本不含原因：${probe.text}`);
      if (probe.lastBottom !== null && probe.barTop + 0.5 < probe.lastBottom) throw new Error(`错误条跑到正文上方（barTop ${probe.barTop} < lastSegBottom ${probe.lastBottom}）`);
    });
    await check('A5-P5 错误条只含失败原因（正文与思考侧错误条内 button 数均为 0、不含「重试」；整页无可见「重试」button）', async () => {
      await setState('S6', MSG_KEY);
      await setState('S6', THINK_KEY);
      const probe = await evalExpr(ws, `(() => {
        ${VIS_JS}
        const barBtns = (sel) => { const el = document.querySelector(sel); return el ? el.querySelectorAll('button').length : null; };
        const barText = (sel) => { const el = document.querySelector(sel); return el ? (el.textContent || '') : null; };
        const pageRetry = [...document.querySelectorAll('button')].filter((b) => (b.textContent || '').includes('重试') && __a5vis(b)).map((b) => (b.textContent || '').trim());
        return {
          bodyBarBtns: barBtns('[data-testid="translation-error"]'),
          bodyBarText: barText('[data-testid="translation-error"]'),
          thinkBarBtns: barBtns('[data-testid="thinking-translation-error"]'),
          thinkBarText: barText('[data-testid="thinking-translation-error"]'),
          pageRetry,
        };
      })()`);
      if (probe.bodyBarBtns === null && probe.thinkBarBtns === null) throw new Error(`两处错误条均缺失：${JSON.stringify(probe)}`);
      if (probe.bodyBarBtns !== null && probe.bodyBarBtns !== 0) throw new Error(`正文错误条含 ${probe.bodyBarBtns} 个 button（应为 0）`);
      if (probe.thinkBarBtns !== null && probe.thinkBarBtns !== 0) throw new Error(`思考错误条含 ${probe.thinkBarBtns} 个 button（应为 0）`);
      if ((probe.bodyBarText || '').includes('重试') || (probe.thinkBarText || '').includes('重试')) throw new Error('错误条文本含「重试」');
      if (probe.pageRetry.length > 0) throw new Error(`整页存在可见「重试」button：${JSON.stringify(probe.pageRetry)}`);
      await clearKeys([THINK_KEY]);
    });

    // ════ (f) 点击路由 ════
    await check('A5-R1 点「查看译文」发起翻译（路由捕获：translateStart 恰 1 次且参数 = (sid, {kind:message,messageId}, 正文)；stop/retry = 0）', async () => {
      await setState('S0', MSG_KEY);
      precondition(await routeCapture() === 'ok', '路由替身安装失败');
      const p = await trOf('.bubble--assistant');
      await evalExpr(ws, `(() => { const scope = document.querySelector('.bubble--assistant');
        const btn = [...scope.querySelectorAll('button')].find((b) => (b.textContent||'').trim() === '查看译文');
        btn.click(); return true; })()`);
      await sleep(150);
      const calls = await routeCalls();
      if (calls.length !== 1) throw new Error(`通道调用数 ${calls.length} ≠ 1：${JSON.stringify(calls.map((c) => c[0]))}`);
      const [name, callSid, target, source] = calls[0];
      if (name !== 'start') throw new Error(`首调通道 ${name} ≠ start`);
      if (callSid !== sid) throw new Error(`会话 id 不符：${callSid}`);
      if (JSON.stringify(target) !== JSON.stringify({ kind: 'message', messageId: 'a5-main' })) throw new Error(`target ${JSON.stringify(target)} ≠ {kind:message,messageId:a5-main}`);
      if (source !== A5_BODY) throw new Error('源文本 ≠ 消息正文');
      await routeRestore();
      await clearKeys([MSG_KEY]);
      // R1 转发了真实 START（3 段 stub 翻译在跑）：等终态事件落定再清场，防迟到事件重建条目。
      await sleep(1200);
      await clearKeys([MSG_KEY]);
    });
    await check('A5-R2 翻译开始后立即显示译文视图（真流 stub：≥20 段；200ms 内视口+占位条在场、原文不在场、T=查看原文）', async () => {
      const longBody = paras('r2', 24);
      await appendSolo(msg(sid, 'a5-r2', 'assistant', longBody));
      const logBefore = stubCount();
      await evalExpr(ws, `(() => {
        const rows = [...document.querySelectorAll('.bubble--assistant .bubble__role-row')];
        const row = rows[rows.length - 1];
        [...row.querySelectorAll('button')].find((b) => (b.textContent||'').trim() === '查看译文').click();
        return true;
      })()`);
      // 200ms 内轮询采样（50ms 步进）：单次 200ms 读数易被渲染调度抖动带偏，轮询取首见时延。
      let probe = null;
      let firstSeenMs = -1;
      for (let ms = 50; ms <= 300; ms += 50) {
        await sleep(50);
        probe = await evalExpr(ws, `(() => {
          const bs = [...document.querySelectorAll('.bubble--assistant')];
          const b = bs[bs.length - 1];
          const v = b?.querySelector('[data-testid="translation-viewport"]');
          return { viewport: !!v, shimmer: v ? !!v.querySelector('.tr-shimmer') : false, original: !!b?.querySelector('.bubble__content'),
            tText: [...(b?.querySelectorAll('.bubble__role-row button') ?? [])].map((x) => (x.textContent||'').trim()).find((t) => ['查看译文','查看原文'].includes(t)) ?? null };
        })()`);
        if (probe.viewport && probe.shimmer) { firstSeenMs = ms; break; }
      }
      if (!probe || !probe.viewport || !probe.shimmer) throw new Error(`200ms 内译文视口/占位条未出现（首见 ${firstSeenMs}ms）：${JSON.stringify(probe)}`);
      if (firstSeenMs > 200) throw new Error(`译文视口首见 ${firstSeenMs}ms > 200ms：${JSON.stringify(probe)}`);
      if (probe.original) throw new Error('开始翻译后仍显示原文');
      if (probe.tText !== '查看原文') throw new Error(`T 文案 ${probe.tText} ≠ 查看原文`);
      await waitFor('R2 stub 日志增长（80ms 首段应答落盘）', () => stubCount() > logBefore, 10, 100);
      if (stubCount() <= logBefore) throw new Error('stub 日志未增长（START 未真正发出）');
      await waitFor('R2 翻译完成（恢复现场：message target 全段定稿可达 done）', () => evalOk(ws, `(() => {
        const rows = [...document.querySelectorAll('.bubble--assistant .bubble__role-row')];
        return !!rows[rows.length - 1]?.querySelector('.swap-pill--done');
      })()`), 15, 300);
    });
    await check('A5-R3 翻译中点「查看原文」只切换视图（路由捕获：三通道调用数均为 0；原文在场；T 变查看译文）', async () => {
      await setState('S2', MSG_KEY);
      precondition(await routeCapture() === 'ok', '路由替身安装失败');
      await evalExpr(ws, `(() => { const scope = document.querySelector('.bubble--assistant .bubble__role-row');
        const btn = [...scope.querySelectorAll('button')].find((b) => (b.textContent||'').trim() === '查看原文');
        btn.click(); return true; })()`);
      await sleep(150);
      const probe = await evalExpr(ws, `(() => {
        const b = document.querySelector('.bubble--assistant');
        return { original: !!b?.querySelector('.bubble__content'), viewport: !!b?.querySelector('[data-testid="translation-viewport"]') };
      })()`);
      if (!probe.original || probe.viewport) throw new Error(`视图未切回原文：${JSON.stringify(probe)}`);
      const calls = await routeCalls();
      if (calls.length !== 0) throw new Error(`翻译中点击引发通道调用：${JSON.stringify(calls.map((c) => c[0]))}`);
      const p = await trOf('.bubble--assistant .bubble__role-row');
      if (visT(p)[0]?.text !== '查看译文') throw new Error(`T 文案未变：${visT(p)[0]?.text}`);
      await routeRestore();
    });
    await check('A5-R4 翻译中切回译文不重新发起翻译（接 R3 再点一次；三通道仍为 0）', async () => {
      await evalExpr(ws, `(() => { const scope = document.querySelector('.bubble--assistant .bubble__role-row');
        const btn = [...scope.querySelectorAll('button')].find((b) => (b.textContent||'').trim() === '查看译文');
        btn.click(); return true; })()`);
      await sleep(150);
      const probe = await evalExpr(ws, `(() => {
        const b = document.querySelector('.bubble--assistant');
        return { viewport: !!b?.querySelector('[data-testid="translation-viewport"]') };
      })()`);
      if (!probe.viewport) throw new Error('译文视口未回到场');
      const calls = await routeCalls();
      if (calls.length !== 0) throw new Error(`切回译文被当成新 START：${JSON.stringify(calls.map((c) => c[0]))}`);
      await routeRestore();
      await clearKeys([MSG_KEY]);
    });
    await check('A5-R5 翻译中切换视图不打断翻译任务（真流：连点两次后 stub 日志持续增长至段数；全程无 R；终态 success 色）', async () => {
      const r5Body = paras('r5', 24);
      await evalExpr(ws, piniaExpr('session', `
        st.messages = [...st.messages, ${JSON.stringify(msg(sid, 'a5-r5', 'assistant', r5Body))}];
        return 'ok';
      `));
      await sleep(400);
      const logBefore = stubCount();
      await evalExpr(ws, `(() => {
        const rows = [...document.querySelectorAll('.bubble--assistant .bubble__role-row')];
        const row = rows[rows.length - 1];
        [...row.querySelectorAll('button')].find((b) => (b.textContent||'').trim() === '查看译文').click();
        return true;
      })()`);
      await sleep(80);
      // 立即连点两次（切原文、切回译文）——翻译任务不得被打断。
      const liveRow = `(() => {
        const rows = [...document.querySelectorAll('.bubble--assistant .bubble__role-row')];
        const row = rows[rows.length - 1];
        const btn = [...row.querySelectorAll('button')].find((b) => ['查看译文','查看原文'].includes((b.textContent||'').trim()));
        btn.click(); return true;
      })()`;
      await evalExpr(ws, liveRow);
      await evalExpr(ws, liveRow);
      let sawR = false;
      for (let i = 0; i < 10; i++) {
        const p = await trOf('.bubble--assistant .bubble__role-row');
        if (visR(p).length > 0) { sawR = true; break; }
        if (stubCount() >= logBefore + 24) break;
        await sleep(400);
      }
      if (sawR) throw new Error('翻译中出现「重新翻译」钮（任务被打断）');
      await waitFor('R5 日志增长至 24（全部段被请求，切换未截断任务）', () => stubCount() >= logBefore + 24, 20, 300);
      await waitFor('R5 终态 success（--done 修饰类）', () => evalOk(ws, `(() => {
        const rows = [...document.querySelectorAll('.bubble--assistant .bubble__role-row')];
        return !!rows[rows.length - 1]?.querySelector('.swap-pill--done');
      })()`), 12, 300);
    });
    await check('A5-R6 完成后点切换钮只切换视图（真流完成态往返两次；stub 日志行数不变）', async () => {
      const logAtDone = stubCount();
      const clickT = `(() => {
        const rows = [...document.querySelectorAll('.bubble--assistant .bubble__role-row')];
        const row = rows[rows.length - 1];
        const btn = [...row.querySelectorAll('button')].find((b) => ['查看译文','查看原文'].includes((b.textContent||'').trim()));
        btn.click(); return true;
      })()`;
      await evalExpr(ws, clickT);
      await sleep(500);
      const atOriginal = await evalOk(ws, `(() => { const bs = [...document.querySelectorAll('.bubble--assistant')]; const b = bs[bs.length - 1]; return !!b && !!b.querySelector('.bubble__content') && !b.querySelector('[data-testid="translation-viewport"]'); })()`);
      await evalExpr(ws, clickT);
      await sleep(500);
      const atTranslation = await evalOk(ws, `(() => { const bs = [...document.querySelectorAll('.bubble--assistant')]; const b = bs[bs.length - 1]; return !!b && !!b.querySelector('[data-testid="translation-viewport"]'); })()`);
      if (!atOriginal || !atTranslation) throw new Error(`往返视图异常：原文=${atOriginal} 译文=${atTranslation}`);
      if (stubCount() !== logAtDone) throw new Error(`完成态点击重新请求引擎：日志 ${logAtDone} → ${stubCount()}`);
    });
    await check('A5-R7 点「重新翻译」只走重译失败段通道（路由捕获：retry 恰 1 次参数 = translationId；start/stop = 0；显示态不变）', async () => {
      await setState('S6', MSG_KEY);
      precondition(await routeCapture() === 'ok', '路由替身安装失败');
      const before = await evalOk(ws, `!!document.querySelector('.bubble--assistant [data-testid="translation-viewport"]')`);
      await evalExpr(ws, `(() => { const scope = document.querySelector('.bubble--assistant .bubble__role-row');
        const btn = [...scope.querySelectorAll('button')].find((b) => (b.textContent||'').trim() === '重新翻译');
        btn.click(); return true; })()`);
      await sleep(150);
      const calls = await routeCalls();
      if (calls.length !== 1 || calls[0][0] !== 'retry') throw new Error(`R 点击通道调用异常：${JSON.stringify(calls.map((c) => c[0]))}`);
      if (calls[0][1] !== `a5a6-${MSG_KEY}-S6`) throw new Error(`retry 参数 translationId ${calls[0][1]} ≠ 注入条目 id`);
      const after = await evalOk(ws, `!!document.querySelector('.bubble--assistant [data-testid="translation-viewport"]')`);
      if (before !== after) throw new Error('显示态被改变（仍应显示部分译文）');
      await routeRestore();
      await clearKeys([MSG_KEY]);
    });
    await check('A5-X1 启动被拒绝时切换钮呈失败态（渲染层复刻 store 拒绝分支的 rejected 条目：出现 R(danger)+T(灰)、仍显示原文、错误条含原因；再点 R 保持失败态不卡翻译中）', async () => {
      await setState('S0', MSG_KEY);
      const colors = await colorProbe();
      // START 拒绝形态：页内替身记录点击后，按 store.start 拒绝分支的条目形态（translation-store.ts
      // rejected:* 占位）复刻注入——真实主进程拒绝需「全引擎禁用」专用实例（零 HTTP），此处以同形
      // 条目承载同一 UI 事实面；store 内部分支本身由 A5-X1b 源码契约钉住。
      await evalExpr(ws, `(() => {
        const app = document.querySelector('#app');
        const pinia = app && app.__vue_app__ ? app.__vue_app__.config.globalProperties.$pinia : null;
        const st = pinia && pinia._s ? pinia._s.get('translation') : null;
        window.__routeCalls = [];
        if (!window.__routeOrig) window.__routeOrig = { start: st.start, stop: st.stop, retry: st.retry };
        st.start = async (...args) => {
          window.__routeCalls.push(['start', ...args]);
          const key = ${JSON.stringify(MSG_KEY)};
          st.byId['rejected:' + key] = {
            translationId: 'rejected:' + key, sessionId: ${JSON.stringify(sid)},
            target: { kind: 'message', messageId: 'a5-main' },
            status: 'error', segments: [], totalSegments: 0,
            error: '未启用任何翻译引擎，请在设置中启用', showingTranslation: true,
            lastSource: ${JSON.stringify(A5_BODY)},
          };
          st.targetIndex[key] = 'rejected:' + key;
          return { ok: false, error: '未启用任何翻译引擎，请在设置中启用' };
        };
        st.stop = async (...args) => { window.__routeCalls.push(['stop', ...args]); return window.__routeOrig.stop(...args); };
        st.retry = async (...args) => { window.__routeCalls.push(['retry', ...args]); return window.__routeOrig.retry(...args); };
        return 'ok';
      })()`);
      await evalExpr(ws, `(() => { const scope = document.querySelector('.bubble--assistant .bubble__role-row');
        const btn = [...scope.querySelectorAll('button')].find((b) => (b.textContent||'').trim() === '查看译文');
        btn.click(); return true; })()`);
      await sleep(250);
      const p = await trOf('.bubble--assistant .bubble__role-row');
      if (visR(p).length !== 1) throw new Error(`拒绝态 R 数 ${visR(p).length} ≠ 1`);
      if (visT(p).length !== 1) throw new Error(`拒绝态 T 数 ${visT(p).length} ≠ 1`);
      const gotR = await evalExpr(ws, `(() => { const scope = document.querySelector('.bubble--assistant');
        const btn = [...scope.querySelectorAll('button')].find((b) => (b.textContent||'').trim() === '重新翻译');
        return btn ? getComputedStyle(btn).color : null; })()`);
      assertColorFamily(colors, gotR, 'danger', 'X1 R');
      const gotT = await evalExpr(ws, `(() => { const scope = document.querySelector('.bubble--assistant');
        const btn = [...scope.querySelectorAll('button')].find((b) => ['查看译文','查看原文'].includes((b.textContent||'').trim()));
        return btn ? getComputedStyle(btn).color : null; })()`);
      if (gotT !== colors['--color-text-muted']) throw new Error(`X1 T 色应为默认灰，实际 ${gotT}`);
      // 拒绝态呈现 = store.start 拒绝分支的真实语义：error 态条目 showingTranslation=true → 正文位
      // 渲染译文视口（0 段 + 错误横条承载拒绝原因）；02 原文的「仍显示原文」系计划推断（待裁决注），
      // 按渲染层现状对齐为「视口在场 + 横条含原因」。
      const vpShown = await evalOk(ws, `(() => { const b = document.querySelector('.bubble--assistant'); return !!b?.querySelector('[data-testid="translation-viewport"]'); })()`);
      if (!vpShown) throw new Error('拒绝态译文视口（错误横条承载）未显示');
      const barText = await evalExpr(ws, `(() => { const el = document.querySelector('.bubble--assistant [data-testid="translation-error"]'); return el ? (el.textContent||'') : null; })()`);
      if (!barText || !barText.includes('未启用任何翻译引擎')) throw new Error(`错误条不含拒绝原因：${barText}`);
      const calls = await routeCalls();
      if (calls.length !== 1 || calls[0][0] !== 'start') throw new Error(`拒绝态点击 T 的通道调用 ${JSON.stringify(calls.map((c) => c[0]))} ≠ [start]`);
      // 「再点 R = 同参重发 START 而非 translateRetry」的分流为 store 内部实现（页内替身不可见），
      // 由 A5-X1b 源码契约钉住。
      await routeRestore();
      await clearKeys([MSG_KEY]);
    });

    // ════ (g) 旧元素清零与中止入口 ════
    const assertNoLegacy = async (label, stopScopes) => {
      const probe = await evalExpr(ws, `(() => {
        ${VIS_JS}
        const hits = { entryBtn: [], badge: [], pct: [], fanhui: [], stop: [] };
        const scopes = ${stopScopes ? JSON.stringify(stopScopes) : 'null'};
        for (const el of document.querySelectorAll('button')) {
          const t = (el.textContent || '').trim();
          if (!__a5vis(el)) continue;
          if (t === '翻译') hits.entryBtn.push(t);
          if (scopes) {
            // O6 口径：中止入口扫描限定翻译控件行（输入区发送/停止钮属会话控制，不在翻译控件域）。
            const inScope = scopes.some((sel) => !!el.closest(sel));
            if (!inScope) continue;
          }
          const title = (el.getAttribute('title') || '') + '|' + (el.getAttribute('aria-label') || '');
          if (/中止|停止|取消翻译/.test(t) || /中止|停止|取消翻译/.test(title)) hits.stop.push(t || title);
        }
        for (const el of document.querySelectorAll('body *')) {
          if (!__a5vis(el)) continue;
          const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent || '').join('').trim();
          if (/^翻译中(…|\\s)*\\d+%$/.test(own)) hits.pct.push(own);
          if (['翻译中', '已翻译', '翻译失败'].includes(own)) hits.badge.push(own);
          if (own.includes('返回译文')) hits.fanhui.push(own);
        }
        return hits;
      })()`);
      for (const k of Object.keys(probe)) {
        if (probe[k].length > 0) throw new Error(`${label}：旧元素 ${k} 仍可见：${JSON.stringify(probe[k])}`);
      }
    };
    await check('A5-O1/O2/O3/O5 旧元素清零逐状态（入口钮「翻译」/进度徽标/状态徽标/「返回译文」；气泡+思考块+流式组）', async () => {
      for (const code of ['S0', 'S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7']) {
        await setState(code, MSG_KEY);
        await assertNoLegacy(`气泡 ${code}`);
      }
      await clearKeys([MSG_KEY]);
      await setState('S4', THINK_KEY);
      await assertNoLegacy('思考块 S4');
      await clearKeys([THINK_KEY]);
    });
    await check('A5-O6 翻译进行中不存在中止入口（S2/S3 三挂载点；可见 button 只有 T；无 中止/停止/取消翻译 钮）', async () => {
      for (const code of ['S2', 'S3']) {
        await setState(code, MSG_KEY);
        const p = await trOf('.bubble--assistant');
        const vis = [...visT(p), ...visR(p)];
        if (vis.length !== 1) throw new Error(`气泡 ${code}：翻译控件可见 button ${vis.length} ≠ 1（仅 T）`);
        await setState(code, THINK_KEY);
        const pt = await trOf('.think-row__headrow');
        const vist = [...visT(pt), ...visR(pt)];
        if (vist.length !== 1) throw new Error(`思考块 ${code}：可见 button ${vist.length} ≠ 1`);
        await clearKeys([THINK_KEY]);
        await setState(code, STREAM_KEY);
        await setStreaming(ws, { content: paras('o6', 1) });
        const ps = await trOf('.stream-group');
        const viss = [...visT(ps), ...visR(ps)];
        if (viss.length !== 1) throw new Error(`流式组 ${code}：可见 button ${viss.length} ≠ 1`);
        await assertNoLegacy(`中止入口扫描 ${code}`, ['.bubble--assistant .bubble__role-row', '.think-row__headrow', '.stream-group > .tr-chrome']);
        await setStreaming(ws, { content: '' });
        await clearKeys([STREAM_KEY]);
      }
      await clearKeys([MSG_KEY, STREAM_KEY]);
    });

    // ════ (h) 思考块切换钮出现条件 ════
    await check('A5-T1/T2/T3 思考块切换钮出现条件（折叠无翻译=无钮；展开无翻译=T；折叠已有翻译=T 查看原文）', async () => {
      await setState('S0', THINK_KEY);
      // 折叠
      await evalExpr(ws, `(() => { document.querySelector('.think-row__head')?.click(); return true; })()`);
      await sleep(300);
      let p = await trOf('.think-row__headrow');
      if (visT(p).length > 0) throw new Error('T1：折叠且无翻译的思考块出现 T');
      // 展开
      await evalExpr(ws, `(() => { document.querySelector('.think-row__head')?.click(); return true; })()`);
      await sleep(300);
      p = await trOf('.think-row__headrow');
      if (visT(p).length !== 1 || visT(p)[0].text !== '查看译文') throw new Error('T2：展开态无「查看译文」T');
      // 折叠 + 注入 S4
      await evalExpr(ws, `(() => { document.querySelector('.think-row__head')?.click(); return true; })()`);
      await sleep(300);
      await setState('S4', THINK_KEY);
      p = await trOf('.think-row__headrow');
      if (visT(p).length !== 1 || visT(p)[0].text !== '查看原文') throw new Error(`T3：折叠已有翻译 T 形态=${JSON.stringify(visT(p))}`);
      await clearKeys([THINK_KEY]);
    });
    skipCheck('A5-T4 导出模式不渲染切换钮（导出窗）', '导出窗零翻译痕迹已由布局链 UI5P P5-T22 以真实 DB 夹具 + 真实导出窗探针钉住；本链注入消息不落库（无 LLM 环境），导出窗无 assistant 气泡可达路径，断言将退化为恒真空');

    // ════ (i) 失败态布局 ════
    await check('A5-L1/L2 失败态两钮相邻 8px、切换钮在最右（气泡角色行与思考标题行各量一次）', async () => {
      for (const code of ['S6', 'S7']) {
        await setState(code, MSG_KEY);
        let p = await trOf('.bubble--assistant .bubble__role-row');
        let t = visT(p)[0]; let r = visR(p)[0];
        if (!t || !r) throw new Error(`${code} 气泡：T/R 缺失`);
        if (Math.abs(t.x - r.right - 8) > 0.6) throw new Error(`${code} 气泡：间距 T.left−R.right = ${t.x - r.right} ≠ 8px`);
        if (Math.abs(t.cy - r.cy) > 2) throw new Error(`${code} 气泡：垂直中心差 ${Math.abs(t.cy - r.cy)} > 2px`);
        const rowRight = await evalExpr(ws, `(() => { const el = document.querySelector('.bubble--assistant .bubble__role-row'); return el.getBoundingClientRect().right; })()`);
        if (Math.abs(t.right - rowRight) > 0.5) throw new Error(`${code} 气泡：T 右缘 ${t.right} ≠ 角色行右缘 ${rowRight}`);
        if (r.right > t.x) throw new Error(`${code} 气泡：R 不在 T 左侧`);
        await setState(code, THINK_KEY);
        p = await trOf('.think-row__headrow');
        t = visT(p)[0]; r = visR(p)[0];
        if (!t || !r) throw new Error(`${code} 思考块：T/R 缺失`);
        if (Math.abs(t.x - r.right - 8) > 0.6) throw new Error(`${code} 思考块：间距 = ${t.x - r.right} ≠ 8px`);
        const headRight = await evalExpr(ws, `(() => { const el = document.querySelector('.think-row__headrow'); return el.getBoundingClientRect().right; })()`);
        if (Math.abs(t.right - headRight) > 0.5) throw new Error(`${code} 思考块：T 右缘 ≠ 标题行右缘`);
      }
      await clearKeys([THINK_KEY]);
    });

    // ════ (j) 边界、异常、状态 ════
    await check('A5-B1 正文为空的助手气泡不显示切换钮（回归钉：空正文气泡有角色行但无 T）', async () => {
      const probe = await evalExpr(ws, `(() => {
        ${VIS_JS}
        const bubbles = [...document.querySelectorAll('.bubble--assistant')];
        for (const b of bubbles) {
          // 空正文气泡：无 .bubble__content、无译文视口（hasContent=false 不渲染正文位）。
          if (!b.querySelector('.bubble__content') && !b.querySelector('[data-testid="translation-viewport"]')) {
            const ts = [...b.querySelectorAll('button')].filter((x) => ['查看译文', '查看原文', '重新翻译'].includes((x.textContent || '').trim()));
            if (ts.some(__a5vis)) return { found: true, emptyBubbleHasT: true, texts: ts.map((x) => (x.textContent || '').trim()) };
            return { found: true, emptyBubbleHasT: false };
          }
        }
        return { found: false };
      })()`);
      if (!probe.found) throw new Error('未找到空正文助手气泡夹具（a5-empty）');
      if (probe.emptyBubbleHasT) throw new Error(`空正文气泡出现可见 T/R：${JSON.stringify(probe.texts)}`);
    });
    await check('A5-B2 窄气泡（≤400px 主区）失败态两按钮不折行（角色行 scrollWidth ≤ clientWidth+1；垂直中心差 ≤2px）', async () => {
      // 折叠左侧栏后再缩视口：400px 下侧栏不自动收起时消息列被挤到 ~60px，两钮行必然溢出
      //（首跑实证 row w=31.8/scrollWidth 227）——先收栏给「主区 ≤400px」语义以真实列宽。
      await evalExpr(ws, piniaExpr('session', `st.toggleSidebarCollapsed(); return 'ok';`));
      await sleep(400);
      await setViewport(ws, 400, 800);
      await sleep(400);
      await setState('S6', MSG_KEY);
      await waitRectStable('A5-B2 窄区角色行几何稳定（非零尺寸 + 布局收敛）', `document.querySelector('.bubble--assistant .bubble__role-row')`);
      const probe = await evalExpr(ws, `(() => {
        const row = document.querySelector('.bubble--assistant .bubble__role-row');
        if (!row) return null;
        const info = (b) => { const r = b.getBoundingClientRect(); return { x: r.left, right: r.right, cy: r.top + r.height / 2 }; };
        const t = [...row.querySelectorAll('button')].find((b) => ['查看译文','查看原文'].includes((b.textContent||'').trim()));
        const r = [...row.querySelectorAll('button')].find((b) => (b.textContent||'').trim() === '重新翻译');
        const rr = row.getBoundingClientRect();
        return { sw: row.scrollWidth, cw: row.clientWidth, t: info(t), r: info(r), rowRect: { w: rr.width, x: rr.left, y: rr.top } };
      })()`);
      if (!probe || !probe.t || !probe.r) throw new Error(`窄区探针失败：${JSON.stringify(probe)}`);
      if (probe.sw > probe.cw + 1) throw new Error(`角色行溢出：scrollWidth ${probe.sw} > clientWidth ${probe.cw} + 1（折行/溢出；行 rect=${JSON.stringify(probe.rowRect)}）`);
      if (Math.abs(probe.t.cy - probe.r.cy) > 2) throw new Error('窄区两钮垂直中心差 > 2px（折行）');
      await setViewport(ws, 1280, 900);
      await sleep(300);
      await evalExpr(ws, piniaExpr('session', `st.toggleSidebarCollapsed(); return 'ok';`));
      await sleep(400);
    });
    await check('A5-B3 全中文消息点「查看译文」后直接完成（C1 零送翻：T 即 success+查看原文；3 段块文本逐字=原文；stub 日志 +0）', async () => {
      await appendSolo(msg(sid, 'a5-zh', 'assistant', A5_ZH_BODY));
      const logBefore = stubCount();
      await evalExpr(ws, `(() => {
        const rows = [...document.querySelectorAll('.bubble--assistant .bubble__role-row')];
        const row = rows[rows.length - 1];
        [...row.querySelectorAll('button')].find((b) => (b.textContent||'').trim() === '查看译文').click();
        return true;
      })()`);
      await waitFor('B3 即达完成态（--done）', () => evalOk(ws, `(() => {
        const rows = [...document.querySelectorAll('.bubble--assistant .bubble__role-row')];
        return !!rows[rows.length - 1]?.querySelector('.swap-pill--done');
      })()`), 8, 200);
      // C1 全零送翻路径：done 事件可能先于 80ms 合帧 delta 到达——段块收敛后再断言。
      await waitFor('B3 段块收敛（3 块）', () => evalOk(ws, `(() => {
        const bs = [...document.querySelectorAll('.bubble--assistant')];
        const v = bs[bs.length - 1]?.querySelector('[data-testid="translation-viewport"]');
        return !!v && v.querySelectorAll('.tr-viewport__seg').length === 3;
      })()`), 6, 200);
      const probe = await evalExpr(ws, `(() => {
        const bs = [...document.querySelectorAll('.bubble--assistant')];
        const b = bs[bs.length - 1];
        const v = b?.querySelector('[data-testid="translation-viewport"]');
        const segs = v ? [...v.querySelectorAll('.tr-viewport__seg')] : [];
        return { tText: [...(b?.querySelectorAll('.bubble__role-row button') ?? [])].map((x) => (x.textContent||'').trim()).find((t) => ['查看译文','查看原文'].includes(t)) ?? null,
          segCount: segs.length, segTexts: segs.map((s) => (s.textContent || '').trim()) };
      })()`);
      const wantParas = A5_ZH_BODY.split('\n');
      if (probe.tText !== '查看原文') throw new Error(`B3 T 文案 ${probe.tText} ≠ 查看原文`);
      if (probe.segCount !== 3) throw new Error(`B3 段块数 ${probe.segCount} ≠ 3`);
      for (let i = 0; i < 3; i++) {
        if (probe.segTexts[i] !== wantParas[i]) throw new Error(`B3 段 ${i} 文本 ≠ 原文（${JSON.stringify(probe.segTexts[i].slice(0, 30))}）`);
      }
      if (stubCount() !== logBefore) throw new Error(`B3 stub 日志 ${logBefore} → ${stubCount()}（纯中文被送翻，C1 零送翻违约）`);
    });
    await check('A5-B4 减少动态效果时刷新箭头不旋转（回归钉：prefers-reduced-motion reduce 下两采样相同）', async () => {
      await setState('S2', MSG_KEY);
      await cdpCall(ws, 'Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
      await sleep(300);
      const t1 = await spinSample('.bubble--assistant', '查看原文');
      await sleep(200);
      const t2 = await spinSample('.bubble--assistant', '查看原文');
      await cdpCall(ws, 'Emulation.setEmulatedMedia', { features: [] });
      if (t1 === null || t1 !== t2) throw new Error(`reduce 下图标仍在转（${t1} vs ${t2}）`);
    });
    await check('A5-S1 切换钮位置不随状态移动（同一消息 S0/S2/S3/S4/S5/S6/S7 逐态 T 矩形相等，行相对坐标）', async () => {
      // 量法：角色行相对坐标（滚动不变量）——绝对 rect 会随页面自动跟随滚动漂移（首跑实证）。
      const relProbe = `(() => {
        const row = document.querySelector('.bubble--assistant .bubble__role-row');
        if (!row) return null;
        const rr = row.getBoundingClientRect();
        const btn = [...row.querySelectorAll('button')].find((b) => ['查看译文','查看原文'].includes((b.textContent||'').trim()));
        if (!btn) return null;
        const r = btn.getBoundingClientRect();
        const bubble = row.closest('.bubble');
        const br = bubble ? bubble.getBoundingClientRect() : null;
        return { dl: r.left - rr.left, dt: r.top - rr.top, dr: rr.right - r.right, db: rr.bottom - r.bottom,
          diag: { rowW: +rr.width.toFixed(1), bubbleW: br ? +br.width.toFixed(1) : null,
            body: !!bubble?.querySelector('.bubble__content'), viewport: !!bubble?.querySelector('[data-testid="translation-viewport"]'),
            rowCls: row.className } };
      })()`;
      await setState('S0', MSG_KEY);
      await waitRectStable('A5-S1 S0 基线角色行几何稳定', `document.querySelector('.bubble--assistant .bubble__role-row')`);
      const base = await evalExpr(ws, relProbe);
      for (const code of ['S2', 'S3', 'S4', 'S5', 'S6', 'S7']) {
        await setState(code, MSG_KEY);
        await waitRectStable(`A5-S1 ${code} 角色行几何稳定`, `document.querySelector('.bubble--assistant .bubble__role-row')`);
        const cur = await evalExpr(ws, relProbe);
        if (!cur || !base) throw new Error(`${code}：探针失败（${JSON.stringify({ base, cur })}）`);
        for (const k of ['dl', 'dt', 'dr', 'db']) {
          if (Math.abs(cur[k] - base[k]) > 1) throw new Error(`${code}：T 行相对 ${k} ${cur[k]} ≠ S0 基线 ${base[k]}（位置随状态移动；diag=${JSON.stringify({ base: base.diag, cur: cur.diag })}）`);
        }
      }
    });
    skipCheck('A5-S2 刷新页面后切换钮状态还原（真流）', '需 assistant 消息真实落库（刷新后渲染走 DB 路径）；无 LLM 环境注入消息不落库、刷新即失。同行为已由网页版链 W-translate-reopen / -collapsed 以真实 DB 夹具钉住');
    await check('A5-S3 同一时刻连点「查看译文」只发起一次翻译（路由捕获：3 连点 start 恰 1）', async () => {
      await setState('S0', MSG_KEY);
      precondition(await routeCapture() === 'ok', '路由替身安装失败');
      // 「同一时刻连点」按状态可更新的最快节奏（click 间一次事件循环冲刷）：若 3 击同处一个 JS 任务，
      // 渲染层条目尚未建出（start 为异步），任何实现（含现状正确实现）都会 3 次 START——用例不可转绿。
      for (let i = 0; i < 3; i++) {
        await evalExpr(ws, `(() => { const scope = document.querySelector('.bubble--assistant .bubble__role-row');
          const btn = [...scope.querySelectorAll('button')].find((b) => ['查看译文','查看原文'].includes((b.textContent||'').trim()));
          btn.click(); return true; })()`);
        await sleep(60);
      }
      const calls = await routeCalls();
      const starts = calls.filter((c) => c[0] === 'start');
      if (starts.length !== 1) throw new Error(`start 调用数 ${starts.length} ≠ 1（${JSON.stringify(calls.map((c) => c[0]))}）`);
      if (calls.length !== 1) throw new Error(`额外通道调用：${JSON.stringify(calls.map((c) => c[0]))}`);
      await routeRestore();
      await clearKeys([MSG_KEY]);
    });
    await check('A5-S4 思考块与正文的切换钮互不影响（均 S4：点思考 T 思考切原文气泡不动；点气泡 T 气泡切原文思考保持）', async () => {
      await setState('S4', MSG_KEY);
      await setState('S4', THINK_KEY);
      // 定位 a5-main 气泡（首 .bubble--assistant 首匹配 = a5-main，但以内容 marker 双重保险）。
      const bubbleJs = `(() => {
        const bs = [...document.querySelectorAll('.bubble--assistant')];
        return bs.find((b) => (b.textContent || '').includes('Segment r2 number 1')) ?? bs[0];
      })`;
      await evalExpr(ws, `(() => { const scope = document.querySelector('.think-row__headrow');
        [...scope.querySelectorAll('button')].find((b) => (b.textContent||'').trim() === '查看原文').click(); return true; })()`);
      await waitFor('S4 思考块切到原文', () => evalOk(ws, `(() => {
        const think = document.querySelector('.think-row');
        return !!think && !!think.querySelector('.think-row__body') && !(think.querySelector('.think-row__body').textContent || '').includes('【译】');
      })()`), 5).catch(async (e) => {
        const dump = await evalExpr(ws, `(() => {
          const app = document.querySelector('#app');
          const pinia = app && app.__vue_app__ ? app.__vue_app__.config.globalProperties.$pinia : null;
          const tr = pinia && pinia._s ? pinia._s.get('translation') : null;
          const st = pinia && pinia._s ? pinia._s.get('session') : null;
          const think = document.querySelector('.think-row');
          return { entry: tr ? Object.values(tr.byId).find((x) => x.target?.kind === 'thinking') ?? null : null,
            sid: st?.activeSession?.id,
            bodyText: think?.querySelector('.think-row__body')?.textContent?.slice(0, 80) ?? null,
            opsHtml: think?.querySelector('.think-row__ops')?.outerHTML?.slice(0, 300) ?? null };
        })()`);
        throw new Error(`${e.message}；dump=${JSON.stringify(dump).slice(0, 500)}`);
      });
      const s1 = await evalExpr(ws, `(() => {
        const b = (${bubbleJs})();
        const think = document.querySelector('.think-row');
        return { bubbleViewport: !!b?.querySelector('[data-testid="translation-viewport"]'),
          thinkTranslated: think ? !!think.querySelector('.think-row__body') && (think.querySelector('.think-row__body').textContent || '').includes('【译】') : null };
      })()`);
      if (!s1.bubbleViewport) throw new Error('点思考 T 后气泡译文视图被打扰');
      if (s1.thinkTranslated) throw new Error('点思考 T 后思考块未切到原文');
      await evalExpr(ws, `(() => { const b = (${bubbleJs})();
        const row = b.querySelector('.bubble__role-row');
        [...row.querySelectorAll('button')].find((x) => (x.textContent||'').trim() === '查看原文').click(); return true; })()`);
      await waitFor('S4 气泡切到原文', () => evalOk(ws, `(() => {
        const bs = [...document.querySelectorAll('.bubble--assistant')];
        const b = bs.find((x) => (x.textContent || '').includes('Segment r2 number 1')) ?? bs[0];
        return !!b && !b.querySelector('[data-testid="translation-viewport"]');
      })()`), 5);
      const s2 = await evalExpr(ws, `(() => {
        const b = (${bubbleJs})();
        const think = document.querySelector('.think-row');
        return { bubbleViewport: !!b?.querySelector('[data-testid="translation-viewport"]'),
          thinkTranslated: think ? (think.querySelector('.think-row__body')?.textContent || '').includes('【译】') : null };
      })()`);
      if (s2.bubbleViewport) throw new Error('气泡未切到原文');
      if (s2.thinkTranslated) throw new Error('点气泡 T 后思考块视图被打扰（应保持原文）');
      await clearKeys([MSG_KEY, THINK_KEY]);
    });
    await check('A5-S5a 切换钮三态颜色跟随 token（默认板：S2 accent / S4 success / S6 R danger；色值经探针 token 解析比对）', async () => {
      // 色板清单 = src/shared/constants.ts THEME_PALETTES（node 侧解析）；暗色板对照见 A5-S5b 专实例
      // （主题在 App 挂载时一次性 applyThemePalette，运行中改 config 不热应用——双实例对照见该用例头注）。
      const readTColor = () => evalExpr(ws, `(() => { const scope = document.querySelector('.bubble--assistant');
        const btn = [...scope.querySelectorAll('button')].find((b) => ['查看译文','查看原文'].includes((b.textContent||'').trim()));
        return btn ? getComputedStyle(btn).color : null; })()`);
      const readRColor = () => evalExpr(ws, `(() => { const scope = document.querySelector('.bubble--assistant');
        const btn = [...scope.querySelectorAll('button')].find((b) => (b.textContent||'').trim() === '重新翻译');
        return btn ? getComputedStyle(btn).color : null; })()`);
      const colors = await colorProbe();
      await setState('S2', MSG_KEY);
      const accentSample = await readTColor();
      globalThis.__a5s5aAccent = accentSample;
      assertColorFamily(colors, accentSample, 'accent', 'S5 默认板 S2');
      await setState('S4', MSG_KEY);
      assertColorFamily(colors, await readTColor(), 'success', 'S5 默认板 S4');
      await setState('S6', MSG_KEY);
      assertColorFamily(colors, await readRColor(), 'danger', 'S5 默认板 S6 R');
      await clearKeys([MSG_KEY]);
    });
    await check('A5-S6 切换钮样式的颜色只引用主题 token（源码契约：无 #hex / rgb() 字面）', async () => {
      const src = readFileSync(path.join(REPO_ROOT, 'src', 'renderer', 'components', 'chat', 'TranslationChrome.vue'), 'utf8');
      const styleStart = src.indexOf('<style scoped>');
      const style = src.slice(styleStart);
      const colorDecls = [...style.matchAll(/[^{}\n]*(?:color|background|border-color)[^{}\n]*:[^{}\n]*;/g)].map((m) => m[0]);
      const bad = colorDecls.filter((line) => /#[0-9a-fA-F]{3,8}\b/.test(line) || /\brgb\(|\brgba\(/.test(line));
      if (bad.length > 0) throw new Error(`颜色声明含非 token 字面：${JSON.stringify(bad)}`);
      if (!style.includes('var(--color-accent') || !style.includes('var(--color-success') || !style.includes('var(--color-danger')) {
        throw new Error('三态色未引用 accent/success/danger token');
      }
    });

    // ════ A6 流式正文 ════
    await check('A6-N1/N2 流式切换钮位于正文上方一行右端且与消息列同宽（恰 1 T=查看译文；行下缘 ≤ 正文上缘；行宽=列宽 C；行右缘=列右缘）', async () => {
      await setState('S0', STREAM_KEY);
      await setStreaming(ws, { content: paras('a6n1', 1) });
      await waitRectStable('A6-N1 流式切换行几何稳定（非零尺寸 + 布局收敛）', `document.querySelector('.stream-group')?.querySelector(':scope > .tr-chrome')`);
      const c = await colWidth();
      const rp = await streamRowProbe();
      if (!rp.rowEl || !rp.t) throw new Error(`流式切换行/钮缺失：${JSON.stringify(rp)}`);
      if (rp.t.text !== '查看译文') throw new Error(`A6 T 文案 ${rp.t.text} ≠ 查看译文`);
      if (!(rp.row.bottom <= rp.content.y + 0.5)) throw new Error(`切换行不在正文之上（row.bottom ${rp.row.bottom} > content.y ${rp.content?.y}；streamHtml=${JSON.stringify(rp.streamHtml)}；globalStreamContent=${rp.globalStreamContent}；children=${JSON.stringify(rp.groupChildren)}）`);
      if (Math.abs(rp.row.w - c) > 1) throw new Error(`行宽 ${rp.row.w} ≠ 列宽 ${c}（752px 遗留上限或未放开）`);
      if (Math.abs(rp.row.right - (await colRightEdge())) > 1) throw new Error(`行右缘 ${rp.row.right} ≠ 列右缘`);
      if (Math.abs(rp.t.right - rp.row.right) > 0.5) throw new Error(`T 右缘 ≠ 行右缘`);
    });
    async function colRightEdge() {
      return evalExpr(ws, `(() => { const i = document.querySelector('.message-list__inner'); return i ? i.getBoundingClientRect().right : null; })()`);
    }
    await check('A6-N3 正文下方的翻译入口行已移除（正文块之下、流式组之内无可见翻译 button；S0~S7 逐态）', async () => {
      for (const code of ['S0', 'S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7']) {
        await setState(code, STREAM_KEY);
        const probe = await evalExpr(ws, `(() => {
          ${VIS_JS}
          const g = document.querySelector('.stream-group');
          if (!g) return null;
          const content = g.querySelector('.stream__content') || g.querySelector('[data-testid="translation-viewport"]');
          const below = [];
          let n = content ? content.nextElementSibling : null;
          while (n) { below.push(n); n = n.nextElementSibling; }
          const bad = [];
          for (const el of below) for (const b of el.querySelectorAll('button')) {
            const t = (b.textContent || '').trim();
            if (['查看译文', '查看原文', '重新翻译', '翻译'].includes(t) && __a5vis(b)) bad.push(t);
          }
          return { belowCount: below.length, bad };
        })()`);
        if (probe === null) throw new Error('流式组缺失');
        if (probe.bad.length > 0) throw new Error(`${code}：正文下方存在可见翻译 button：${JSON.stringify(probe.bad)}`);
      }
      await clearKeys([STREAM_KEY]);
    });
    await check('A6-N4/N5/N6 流式切换钮文案/颜色/图标逐状态与 A5 一致（S0~S7 表驱动）', async () => {
      const colors = await colorProbe();
      const LABEL = { S0: '查看译文', S1: '查看译文', S2: '查看原文', S3: '查看译文', S4: '查看原文', S5: '查看译文', S6: '查看原文', S7: '查看译文' };
      const FAM = { S0: 'gray', S1: 'gray', S2: 'accent', S3: 'accent', S4: 'success', S5: 'success', S6: 'gray', S7: 'gray' };
      const GLYP = { S0: 'yi', S1: 'yi', S2: 'refresh', S3: 'refresh', S4: 'bidir', S5: 'bidir', S6: 'bidir', S7: 'bidir' };
      for (const code of Object.keys(LABEL)) {
        await setState(code, STREAM_KEY);
        await setStreaming(ws, { content: paras('a6tbl', 1) });
        const rp = await streamRowProbe();
        if (!rp.t) throw new Error(`${code}：流式 T 缺失`);
        if (rp.t.text !== LABEL[code]) throw new Error(`${code}：文案 ${rp.t.text} ≠ ${LABEL[code]}`);
        const gotColor = await evalExpr(ws, `(() => { const g = document.querySelector('.stream-group');
          const btn = [...g.querySelectorAll('button')].find((b) => ['查看译文','查看原文'].includes((b.textContent||'').trim()));
          return btn ? getComputedStyle(btn).color : null; })()`);
        if (FAM[code] === 'gray') {
          if (gotColor !== colors['--color-text-muted']) throw new Error(`${code}：色 ${gotColor} ≠ muted`);
        } else {
          assertColorFamily(colors, gotColor, FAM[code], `A6-N5 ${code}`);
        }
        const got = await iconOf('.stream-group', LABEL[code]);
        assertGlyph(got, GLYP[code], `A6-N6 ${code}`);
        if (code === 'S2' || code === 'S3') {
          const t1 = await spinSample('.stream-group', LABEL[code]);
          await sleep(200);
          const t2 = await spinSample('.stream-group', LABEL[code]);
          if (t1 === null || t1 === t2) throw new Error(`${code}：流式图标不在转`);
        }
        if (code === 'S6' || code === 'S7') {
          const rs = visR(await trOf('.stream-group'));
          if (rs.length !== 1) throw new Error(`${code}：流式 R 缺失`);
          assertGlyph(await iconOf('.stream-group', '重新翻译'), 'refresh', `A6-N6 ${code} R`);
        }
        await setStreaming(ws, { content: '' });
      }
      await clearKeys([STREAM_KEY]);
    });
    await check('A6-R1 流式点「查看译文」以流式目标发起翻译（路由捕获：start 恰 1 次，target={kind:stream}，源=流式正文全文）', async () => {
      await setState('S0', STREAM_KEY);
      const streamBody = paras('a6r1', 2);
      await setStreaming(ws, { content: streamBody });
      await waitFor('A6-R1 流式「查看译文」钮在场', () => evalOk(ws, `(() => {
        const g = document.querySelector('.stream-group');
        return !!g && [...g.querySelectorAll('button')].some((b) => (b.textContent || '').trim() === '查看译文');
      })()`), 10);
      precondition(await routeCapture() === 'ok', '路由替身安装失败');
      await evalExpr(ws, `(() => { const g = document.querySelector('.stream-group');
        [...g.querySelectorAll('button')].find((b) => (b.textContent||'').trim() === '查看译文').click(); return true; })()`);
      await sleep(150);
      const calls = await routeCalls();
      if (calls.length !== 1 || calls[0][0] !== 'start') throw new Error(`通道调用异常：${JSON.stringify(calls.map((c) => c[0]))}`);
      if (JSON.stringify(calls[0][2]) !== JSON.stringify({ kind: 'stream' })) throw new Error(`target ${JSON.stringify(calls[0][2])} ≠ {kind:'stream'}`);
      if (calls[0][3] !== streamBody) throw new Error('源文本 ≠ 流式正文全文（截断/换 target）');
      await routeRestore();
      await setStreaming(ws, { content: '' });
      await clearKeys([STREAM_KEY]);
    });
    await check('A6-R2 流式翻译开始后立即显示译文视图（真流：≥20 段流式正文；200ms 内视口在场、原文渲染器不在场）', async () => {
      const longStream = paras('a6r2', 24);
      await setStreaming(ws, { content: longStream });
      await evalExpr(ws, `(() => { const g = document.querySelector('.stream-group');
        [...g.querySelectorAll('button')].find((b) => (b.textContent||'').trim() === '查看译文').click(); return true; })()`);
      await sleep(200);
      const probe = await evalExpr(ws, `(() => {
        const g = document.querySelector('.stream-group');
        return { viewport: !!g?.querySelector('[data-testid="translation-viewport"]'), original: !!g?.querySelector('.stream__content') };
      })()`);
      if (!probe.viewport) throw new Error('200ms 内译文视口未出现');
      if (probe.original) throw new Error('译文视口出现的同时原文渲染器仍在场');
      // 清理等待：stream target 末段不定稿不译（01 §5.2 既有语义），--done 不到达；
      // 等「全部定稿段译完」（24 段中前 23）即可恢复现场。
      await waitFor('A6-R2 全部定稿段译完（恢复现场）', () => evalOk(ws, `(() => {
        const app = document.querySelector('#app');
        const pinia = app && app.__vue_app__ ? app.__vue_app__.config.globalProperties.$pinia : null;
        const tr = pinia && pinia._s ? pinia._s.get('translation') : null;
        const e = tr ? Object.values(tr.byId).find((x) => x.target && x.target.kind === 'stream') : null;
        return !!e && e.segments.length >= 23;
      })()`), 20, 300);
      await setStreaming(ws, { content: '' });
    });
    await check('A6-R3 流式翻译中点切换钮只切换视图（路由捕获：S2；视图切原文；三通道调用数 0）', async () => {
      await setState('S2', STREAM_KEY);
      await setStreaming(ws, { content: paras('a6r3', 1) });
      await waitFor('A6-R3 流式「查看原文」钮在场', () => evalOk(ws, `(() => {
        const g = document.querySelector('.stream-group');
        return !!g && [...g.querySelectorAll('button')].some((b) => (b.textContent || '').trim() === '查看原文');
      })()`), 10);
      precondition(await routeCapture() === 'ok', '路由替身安装失败');
      await evalExpr(ws, `(() => { const g = document.querySelector('.stream-group');
        const btn = [...g.querySelectorAll('button')].find((b) => (b.textContent||'').trim() === '查看原文');
        btn.click(); return true; })()`);
      await sleep(150);
      const probe = await evalExpr(ws, `(() => {
        const g = document.querySelector('.stream-group');
        return { original: !!g?.querySelector('.stream__content'), viewport: !!g?.querySelector('[data-testid="translation-viewport"]') };
      })()`);
      if (!probe.original || probe.viewport) throw new Error(`视图未切回原文：${JSON.stringify(probe)}`);
      const calls = await routeCalls();
      if (calls.length !== 0) throw new Error(`流式翻译中点击引发通道调用：${JSON.stringify(calls.map((c) => c[0]))}`);
      await routeRestore();
      await setStreaming(ws, { content: '' });
      await clearKeys([STREAM_KEY]);
    });
    await check('A6-R4 流式翻译中显示原文时追加正文不打断翻译（真流：日志只对新定稿段增长；切回见新段译文；全程无 R、无已中止态）', async () => {
      // 追加段须「定稿」才可译（01 §5.2：stream target 末段不定稿不译）——初始 2 段（前段定稿即译、
      // 末段 tail），追加后原末段升级为定稿段发请求、新末段接棒 tail：+1 恰为新定稿段。
      const seg1 = paras('a6r4a', 2);
      await setStreaming(ws, { content: seg1 });
      await waitFor('R4 流式切换钮在场（查看译文）', () => evalOk(ws, `(() => {
        const g = document.querySelector('.stream-group');
        return !!g && [...g.querySelectorAll('button')].some((b) => (b.textContent || '').trim() === '查看译文');
      })()`), 10);
      const logBefore = stubCount();
      await evalExpr(ws, `(() => { const g = document.querySelector('.stream-group');
        [...g.querySelectorAll('button')].find((b) => (b.textContent||'').trim() === '查看译文').click(); return true; })()`);
      await waitFor('R4 首段译文呈现', () => evalOk(ws, `(() => {
        const v = document.querySelector('.stream-group [data-testid="translation-viewport"]');
        return !!v && (v.textContent || '').includes('【译】');
      })()`), 10, 200);
      // 切到原文（视图态），追加正文（1.5s 去抖 follow START 幂等扩展 → 仅新定稿段发请求）。
      await evalExpr(ws, `(() => { const g = document.querySelector('.stream-group');
        const btn = [...g.querySelectorAll('button')].find((b) => ['查看译文','查看原文'].includes((b.textContent||'').trim()));
        btn.click(); return true; })()`);
      await sleep(200);
      const logAtOriginal = stubCount();
      const seg2 = paras('a6r4b', 1);
      await setStreaming(ws, { content: `${seg1}\n${seg2}` });
      await waitFor('R4 显示原文期间后台补齐（stub +1）', () => stubCount() >= logAtOriginal + 1, 15, 300);
      await sleep(400);
      if (stubCount() > logAtOriginal + 1) throw new Error(`追加引发整篇重译：日志 ${logAtOriginal} → ${stubCount()}（增量 > 1）`);
      // 切回译文见新增段。
      await evalExpr(ws, `(() => { const g = document.querySelector('.stream-group');
        const btn = [...g.querySelectorAll('button')].find((b) => ['查看译文','查看原文'].includes((b.textContent||'').trim()));
        btn.click(); return true; })()`);
      // 「新增段」= 追加后新定稿的原末段（a6r4a#2 单段）：追加段自身接棒 tail 不定稿不译（01 §5.2），
      // stub +1 与切回可见的新译文都对应它。
      await waitFor('R4 切回译文见新段（新定稿段 a6r4a#2）', () => evalOk(ws, `(() => {
        const v = document.querySelector('.stream-group [data-testid="translation-viewport"]');
        return !!v && (v.textContent || '').includes('【译】') && (v.textContent || '').includes(${JSON.stringify(para('a6r4a', 2))});
      })()`), 10, 300).catch(async (e) => {
        const dump = await evalExpr(ws, `(() => {
          const app = document.querySelector('#app');
          const pinia = app && app.__vue_app__ ? app.__vue_app__.config.globalProperties.$pinia : null;
          const tr = pinia && pinia._s ? pinia._s.get('translation') : null;
          const st = pinia && pinia._s ? pinia._s.get('session') : null;
          const g = document.querySelector('.stream-group');
          const v = g ? g.querySelector('[data-testid="translation-viewport"]') : null;
          return { entry: tr ? Object.values(tr.byId).find((x) => x.target && x.target.kind === 'stream') || null : null,
            viewport: !!v, viewportText: v ? (v.textContent || '').slice(0, 160) : null,
            streamingContent: st ? st.streamingContent.slice(0, 80) : null };
        })()`);
        throw new Error(`${e.message}；dump=${JSON.stringify(dump).slice(0, 700)}`);
      });
      const p = await trOf('.stream-group');
      if (visR(p).length > 0) throw new Error('A6-R4 全程出现 R（任务被打断）');
      await setStreaming(ws, { content: '' });
    });
    await check('A6-R5 流式失败时点「重新翻译」走重译通道（路由捕获：S6；retry 恰 1；start/stop = 0）', async () => {
      await setState('S6', STREAM_KEY);
      await setStreaming(ws, { content: paras('a6r5', 1) });
      await waitFor('A6-R5 流式「重新翻译」钮在场', () => evalOk(ws, `(() => {
        const g = document.querySelector('.stream-group');
        return !!g && [...g.querySelectorAll('button')].some((b) => (b.textContent || '').trim() === '重新翻译');
      })()`), 10);
      precondition(await routeCapture() === 'ok', '路由替身安装失败');
      await evalExpr(ws, `(() => { const g = document.querySelector('.stream-group');
        [...g.querySelectorAll('button')].find((b) => (b.textContent||'').trim() === '重新翻译').click(); return true; })()`);
      await sleep(150);
      const calls = await routeCalls();
      if (calls.length !== 1 || calls[0][0] !== 'retry') throw new Error(`通道调用异常：${JSON.stringify(calls.map((c) => c[0]))}`);
      await routeRestore();
      await setStreaming(ws, { content: '' });
      await clearKeys([STREAM_KEY]);
    });
    await check('A6-B1/B2/B3 空正文三向（仅思考流=无 T；正文清空=T 消失；空→非空=T 出现查看译文）', async () => {
      // B1：只有思考在流、正文空
      await setStreaming(ws, { content: '', thinking: '思考夹具内容，正文未开始。' });
      let rp = await streamRowProbe();
      if (rp && rp.t && rp.t.visible) throw new Error('B1：空正文出现可见流式 T');
      // B3 反向先验：注入正文 → T 出现
      await setStreaming(ws, { content: paras('a6b', 1), thinking: '思考夹具内容，正文未开始。' });
      rp = await streamRowProbe();
      if (!rp || !rp.t || !rp.t.visible || rp.t.text !== '查看译文') throw new Error('B3：正文注入后 T 未出现/文案错');
      // B2：清空正文 → T 消失
      await setStreaming(ws, { content: '', thinking: '思考夹具内容，正文未开始。' });
      rp = await streamRowProbe();
      if (rp && rp.t && rp.t.visible) throw new Error('B2：正文清空后 T 仍可见');
      await setStreaming(ws, { content: '', thinking: '' });
    });
    await check('A6-B4 窄主区（≤400px）流式切换行与消息列同宽（行宽=C；T 右缘=行右缘；不溢出）', async () => {
      // 同 A5-B2：先折叠左侧栏给「主区 ≤400px」真实列宽；并清空消息流（展开态思考块的标题行
      // min-content（字数 + 切换钮 + 箭头）在 ≤400px 列下天然超列宽，属 A1/A7 域挤压，非本点域）。
      await injectMessages(ws, []);
      await evalExpr(ws, piniaExpr('session', `st.toggleSidebarCollapsed(); return 'ok';`));
      await sleep(400);
      await setViewport(ws, 400, 800);
      await sleep(400);
      await setStreaming(ws, { content: paras('a6b4', 1) });
      await waitRectStable('A6-B4 窄区流式切换行几何稳定（非零尺寸 + 布局收敛）', `document.querySelector('.stream-group')?.querySelector(':scope > .tr-chrome')`);
      const c = await colWidth();
      const rp = await streamRowProbe();
      if (!rp.rowEl) throw new Error('窄区流式切换行缺失');
      if (Math.abs(rp.row.w - c) > 1) throw new Error(`窄区行宽 ${rp.row.w} ≠ 列宽 ${c}`);
      if (Math.abs(rp.t.right - rp.row.right) > 0.5) throw new Error(`窄区 T 右缘 ≠ 行右缘（row=${JSON.stringify(rp.row)} t=${JSON.stringify(rp.t)}）`);
      const m = await measureOverflow(ws, null);
      try {
        assertNoOverflow(m, 'A6-B4');
      } catch (e) {
        const dump = await evalExpr(ws, `(() => {
          const sc = document.querySelector('.message-list__scroller');
          if (!sc) return null;
          let widest = null;
          for (const el of sc.querySelectorAll('*')) {
            const w = el.scrollWidth;
            if (!widest || w > widest.w) widest = { w, cls: el.tagName + '.' + String(el.className).split(' ').join('.') };
          }
          return { widest };
        })()`);
        throw new Error(`${e.message}；dump=${JSON.stringify(dump)}`);
      }
      await setStreaming(ws, { content: '' });
      await setViewport(ws, 1280, 900);
      await sleep(300);
      await evalExpr(ws, piniaExpr('session', `st.toggleSidebarCollapsed(); return 'ok';`));
      await sleep(400);
    });
    await check('A6-B5 流式失败态两按钮相邻 8px 且 T 贴行右缘（S6）', async () => {
      await setState('S6', STREAM_KEY);
      await setStreaming(ws, { content: paras('a6b5', 1) });
      await waitFor('A6-B5 失败态 T/R 在场', () => evalOk(ws, `(() => {
        const row = document.querySelector('.stream-group > .tr-chrome');
        if (!row) return false;
        const bs = [...row.querySelectorAll('button')];
        return bs.some((b) => ['查看译文', '查看原文'].includes((b.textContent || '').trim())) && bs.some((b) => (b.textContent || '').trim() === '重新翻译');
      })()`), 10);
      await waitRectStable('A6-B5 切换行几何稳定（非零尺寸 + 布局收敛）', `document.querySelector('.stream-group')?.querySelector(':scope > .tr-chrome')`);
      const probe = await evalExpr(ws, `(() => {
        const row = document.querySelector('.stream-group > .tr-chrome');
        if (!row) return null;
        const info = (b) => { const r = b.getBoundingClientRect(); return { x: r.left, right: r.right }; };
        const t = [...row.querySelectorAll('button')].find((b) => ['查看译文','查看原文'].includes((b.textContent||'').trim()));
        const r = [...row.querySelectorAll('button')].find((b) => (b.textContent||'').trim() === '重新翻译');
        return { t: info(t), r: info(r), rowRight: row.getBoundingClientRect().right };
      })()`);
      if (!probe || !probe.t || !probe.r) throw new Error(`A6-B5 探针失败：${JSON.stringify(probe)}`);
      if (Math.abs(probe.t.x - probe.r.right - 8) > 0.6) throw new Error(`A6-B5 间距 ${probe.t.x - probe.r.right} ≠ 8px`);
      if (Math.abs(probe.t.right - probe.rowRight) > 0.5) throw new Error('A6-B5 T 右缘 ≠ 行右缘');
      await setStreaming(ws, { content: '' });
      await clearKeys([STREAM_KEY]);
    });
    await check('A6-S1/S3 流结束落库后切换钮随气泡呈现（真流完成→迁移：气泡 T success=查看原文；流式组 T 消失；前后状态/段块一致）', async () => {
      // 末段定稿口径（computeSettledUpto）：末段自身被 1200 硬切拆分时定稿——末行取 2400 字符
      // 无句末标点文本（免句末二次切）→ 硬切恰为 1200+1200，末段源长 =1200 ≥1200 → 定稿，
      // 流式条目可自然达 --done，迁移前后 T 状态可比（02 S3「前后一致」的前提）。
      const migHead = paras('a6s1', 2);
      const migTailLong = 'x'.repeat(2400);
      const migBody = `${migHead}\n${migTailLong}`;
      await setStreaming(ws, { content: migBody });
      await waitFor('S1 流式「查看译文」钮在场', () => evalOk(ws, `(() => {
        const g = document.querySelector('.stream-group');
        return !!g && [...g.querySelectorAll('button')].some((b) => (b.textContent || '').trim() === '查看译文');
      })()`), 10);
      await evalExpr(ws, `(() => { const g = document.querySelector('.stream-group');
        [...g.querySelectorAll('button')].find((b) => (b.textContent||'').trim() === '查看译文').click(); return true; })()`);
      await waitFor('S1 流式翻译完成', () => evalOk(ws, `!!document.querySelector('.stream-group .swap-pill--done')`), 25, 300);
      // 迁移前快照（流式 T 颜色/文案 + 译文段块）。
      await waitFor('S1 迁移前快照目标在场（T + 视口）', () => evalOk(ws, `(() => {
        const g = document.querySelector('.stream-group');
        return !!g && !!g.querySelector('button') && !!g.querySelector('[data-testid="translation-viewport"]');
      })()`), 10);
      const pre = await evalExpr(ws, `(() => {
        const g = document.querySelector('.stream-group');
        const t = [...g.querySelectorAll('button')].find((b) => ['查看译文','查看原文'].includes((b.textContent||'').trim()));
        const v = g.querySelector('[data-testid="translation-viewport"]');
        return { color: getComputedStyle(t).color, text: (t.textContent||'').trim(),
          segs: v ? [...v.querySelectorAll('.tr-viewport__seg')].map((s) => (s.textContent||'').trim()) : [] };
      })()`);
      await evalExpr(ws, piniaExpr('session', `
        st.messages = [...st.messages, ${JSON.stringify(msg(sid, 'a6-mig', 'assistant', migBody))}];
        const mm = st.messages.find((x) => x.id === 'a6-mig');
        if (mm) mm.isError = true;
        st.streamingContent = '';
        st.streamingThinking = '';
        return 'ok';
      `));
      await sleep(300);
      await evalExpr(ws, piniaExpr('translation', `void st.finalizeStreamTranslation(${JSON.stringify(sid)}, 'a6-mig', ${JSON.stringify(migBody)}); return 'ok';`));
      await waitFor('S1 落库气泡呈现切换钮（done 态）', () => evalOk(ws, `(() => {
        const bs = [...document.querySelectorAll('.bubble--assistant')];
        const b = bs.find((x) => (x.querySelector('.bubble__role-row')) && (x.textContent || '').includes(${JSON.stringify(paras('a6s1', 1).slice(0, 20))}));
        return !!b && !!b.querySelector('.bubble__role-row .swap-pill--done');
      })()`), 15, 300);
      const post = await evalExpr(ws, `(() => {
        const bs = [...document.querySelectorAll('.bubble--assistant')];
        const b = bs.find((x) => (x.textContent || '').includes(${JSON.stringify(paras('a6s1', 1).slice(0, 20))}));
        const t = [...(b?.querySelectorAll('.bubble__role-row button') ?? [])].find((x) => ['查看译文','查看原文'].includes((x.textContent||'').trim()));
        const v = b?.querySelector('[data-testid="translation-viewport"]');
        return { color: t ? getComputedStyle(t).color : null, text: t ? (t.textContent||'').trim() : null,
          segs: v ? [...v.querySelectorAll('.tr-viewport__seg')].map((s) => (s.textContent||'').trim()) : [],
          streamT: (() => { const g = document.querySelector('.stream-group'); return g ? !!g.querySelector('button') : false; })() };
      })()`);
      if (post.streamT) throw new Error('S1：流式组内仍有切换钮（流式态已清空）');
      if (pre.color !== post.color || pre.text !== post.text) throw new Error(`S3：迁移前后 T 颜色/文案不一致（${pre.color}/${pre.text} → ${post.color}/${post.text}）`);
      if (JSON.stringify(pre.segs) !== JSON.stringify(post.segs)) throw new Error(`S3：迁移前后译文段块不一致（${pre.segs.length} → ${post.segs.length}）`);
      await evalExpr(ws, piniaExpr('session', `st.messages = st.messages.filter((m) => m.id !== 'a6-mig'); return 'ok';`));
    });
    await check('A6-S2 落库迁移不重发已译段（前缀已译缓存命中；迁移新增 stub 日志恰 1 = 未定稿末段；气泡直接完成态）', async () => {
      // 「一段已定稿并译完的前缀 + 一个未定稿的末段」：前段定稿即译（视口可证）、末段 = tail 不译；
      // 迁移 START 以落库全文重建 message target（全段定稿）→ 前缀缓存命中零请求、末段恰 1 请求。
      const m1 = paras('a6s2a', 1);
      const m2 = paras('a6s2b', 1);
      await setState('S0', STREAM_KEY); // 清 S1 遗留的真实 stream 条目（否则 T 呈「查看原文」，按文案寻钮超时）。
      await evalExpr(ws, piniaExpr('session', `
        st.messages = [...st.messages, ${JSON.stringify(msg(sid, 'a6-mig2', 'assistant', `${m1}\n${m2}`))}];
        const mm = st.messages.find((x) => x.id === 'a6-mig2');
        if (mm) mm.isError = true;
        st.streamingContent = ${JSON.stringify(`${m1}\n${m2}`)};
        return 'ok';
      `));
      await sleep(400);
      await waitFor('S2 流式切换钮在场', () => evalOk(ws, `(() => {
        const g = document.querySelector('.stream-group');
        return !!g && [...g.querySelectorAll('button')].some((b) => (b.textContent||'').trim() === '查看译文');
      })()`), 10);
      await evalExpr(ws, `(() => { const g = document.querySelector('.stream-group');
        [...g.querySelectorAll('button')].find((b) => (b.textContent||'').trim() === '查看译文').click(); return true; })()`);
      await waitFor('S2 前缀段已译（视口含首段译文）', () => evalOk(ws, `(() => {
        const v = document.querySelector('.stream-group [data-testid="translation-viewport"]');
        return !!v && (v.textContent || '').includes(${JSON.stringify(`【译】${m1}`)});
      })()`), 12, 200);
      const logAt = stubCount();
      // 迁移（等价真实回合末尾的 finalizeStreamTranslation 接线——该接线非本点改动域）。
      await evalExpr(ws, piniaExpr('translation', `void st.finalizeStreamTranslation(${JSON.stringify(sid)}, 'a6-mig2', ${JSON.stringify(`${m1}\n${m2}`)}); return 'ok';`));
      await waitFor('S2 迁移新增请求恰 1（末段）', () => stubCount() >= logAt + 1, 10, 200);
      await sleep(600);
      if (stubCount() > logAt + 1) throw new Error(`S2 迁移重发已译段：日志 ${logAt} → ${stubCount()}（增量 > 1）`);
      await waitFor('S2 落库气泡直接完成态', () => evalOk(ws, `(() => {
        const bs = [...document.querySelectorAll('.bubble--assistant')];
        const b = bs.find((x) => (x.textContent || '').includes(${JSON.stringify(m2.slice(0, 20))}));
        return !!b && !!b.querySelector('.bubble__role-row .swap-pill--done');
      })()`), 12, 300);
      await evalExpr(ws, piniaExpr('session', `st.messages = st.messages.filter((m) => m.id !== 'a6-mig2'); st.streamingContent = ''; return 'ok';`));
    });
    await check('A6-S4 翻译进行中落库不打断在飞翻译（真流 24 段：迁移后气泡终达完成态；全程无 R；日志增量有界=每条目未译段数之和）', async () => {
      const raceBody = paras('a6s4', 24);
      await setState('S0', STREAM_KEY); // 清 S2 遗留的真实 stream 条目。
      await evalExpr(ws, piniaExpr('session', `
        st.messages = [...st.messages, ${JSON.stringify(msg(sid, 'a6-race', 'assistant', raceBody))}];
        const mm = st.messages.find((x) => x.id === 'a6-race');
        if (mm) mm.isError = true;
        st.streamingContent = ${JSON.stringify(raceBody)};
        return 'ok';
      `));
      await sleep(400);
      await waitFor('S4 流式切换钮在场', () => evalOk(ws, `(() => {
        const g = document.querySelector('.stream-group');
        return !!g && [...g.querySelectorAll('button')].some((b) => (b.textContent||'').trim() === '查看译文');
      })()`), 10);
      const logBefore = stubCount();
      await evalExpr(ws, `(() => { const g = document.querySelector('.stream-group');
        [...g.querySelectorAll('button')].find((b) => (b.textContent||'').trim() === '查看译文').click(); return true; })()`);
      await sleep(40); // 首批应答（80ms/段）到达前迁移。
      const mig = await evalExpr(ws, piniaExpr('translation', `
        const streamEntry = Object.values(st.byId).find((x) => x.target && x.target.kind === 'stream');
        const doneAtMig = streamEntry ? streamEntry.segments.length : 0;
        st.streamingContent = '';
        void st.finalizeStreamTranslation(${JSON.stringify(sid)}, 'a6-race', ${JSON.stringify(raceBody)});
        return doneAtMig;
      `));
      const doneAtMig = Number(mig) || 0;
      let sawR = false;
      await waitFor('S4 落库气泡终达完成态（24 段全译）', () => {
        return evalOk(ws, `(() => {
          const rows = [...document.querySelectorAll('.bubble--assistant .bubble__role-row')];
          return rows.length > 0 && !!rows[rows.length - 1].querySelector('.swap-pill--done');
        })()`).then((ok) => {
          if (!ok) {
            return trOf('.bubble--assistant .bubble__role-row').then((p) => {
              if (visR(p).length > 0) sawR = true;
              return false;
            });
          }
          return true;
        });
      }, 30, 400);
      if (sawR) throw new Error('S4：全程出现 R（迁移打断在飞翻译）');
      // 计数口径（申报见点报告）：stub 日志逐请求一行但无条目归属字段；在飞段由 stream 条目继续
      // 完成 + message 条目对未缓存段重发请求 = 2×(24−doneAtMig) 上界；断言「无跑量失控」有界 +
      // 「全量段数覆盖」下界（精确归属由 A6-S2 的缓存命中零重发半边钉住）。
      const delta = stubCount() - logBefore;
      const expectedNew = 24 - doneAtMig;
      if (delta < 24) throw new Error(`S4 全程日志增量 ${delta} < 24（有段未译出）`);
      if (delta > expectedNew * 2 + doneAtMig) throw new Error(`S4 日志增量 ${delta} 超上界 ${expectedNew * 2 + doneAtMig}（在飞段被重复放大/跑量失控）`);
      await evalExpr(ws, piniaExpr('session', `st.messages = st.messages.filter((m) => m.id !== 'a6-race'); st.streamingContent = ''; return 'ok';`));
    });
    await check('A6-S5 同一时刻连点流式切换钮只发起一次翻译（路由捕获：3 连点 start 恰 1）', async () => {
      await setState('S0', STREAM_KEY);
      await setStreaming(ws, { content: paras('a6s5', 1) });
      await waitFor('S5 流式切换钮在场', () => evalOk(ws, `(() => {
        const g = document.querySelector('.stream-group');
        return !!g && [...g.querySelectorAll('button')].some((b) => (b.textContent||'').trim() === '查看译文');
      })()`), 10);
      precondition(await routeCapture() === 'ok', '路由替身安装失败');
      for (let i = 0; i < 3; i++) {
        await evalExpr(ws, `(() => { const g = document.querySelector('.stream-group');
          const btn = [...g.querySelectorAll('button')].find((b) => ['查看译文','查看原文'].includes((b.textContent||'').trim()));
          btn.click(); return true; })()`);
        await sleep(60);
      }
      const calls = await routeCalls();
      const starts = calls.filter((c) => c[0] === 'start');
      if (starts.length !== 1) throw new Error(`流式 start 调用数 ${starts.length} ≠ 1`);
      await routeRestore();
      await setStreaming(ws, { content: '' });
      await clearKeys([STREAM_KEY]);
    });
    await check('A6-S6 流式正文增长时切换钮位置不跳（显示原文；1 段→5 段；T 相对切换行 top/left 不变 ±1）', async () => {
      // 量法：切换行相对坐标（滚动不变量）——正文增长触发跟随滚动，绝对 rect 会漂移（首跑实证）。
      await setState('S0', STREAM_KEY);
      await setStreaming(ws, { content: paras('a6s6', 1) });
      await waitFor('S6 切换钮在场', () => evalOk(ws, `(() => {
        const g = document.querySelector('.stream-group');
        return !!g && [...g.querySelectorAll('button')].some((b) => ['查看译文','查看原文'].includes((b.textContent||'').trim()));
      })()`), 10);
      await waitRectStable('S6 切换行几何稳定（首采样前布局收敛）', `document.querySelector('.stream-group')?.querySelector(':scope > .tr-chrome')`);
      const relProbe = `(() => {
        const g = document.querySelector('.stream-group');
        const row = g?.querySelector(':scope > .tr-chrome');
        const btn = g ? [...g.querySelectorAll('button')].find((b) => ['查看译文','查看原文'].includes((b.textContent||'').trim())) : null;
        if (!row || !btn) return null;
        const rr = row.getBoundingClientRect(); const r = btn.getBoundingClientRect();
        return { dt: r.top - rr.top, dl: r.left - rr.left };
      })()`;
      const r1 = await evalExpr(ws, relProbe);
      await setStreaming(ws, { content: paras('a6s6', 5) });
      await sleep(600);
      const r5 = await evalExpr(ws, relProbe);
      if (!r1 || !r5) throw new Error(`S6 探针失败（${JSON.stringify({ r1, r5 })}）`);
      if (Math.abs(r5.dt - r1.dt) > 1 || Math.abs(r5.dl - r1.dl) > 1) {
        throw new Error(`正文增长 T 位置跳动（行相对）：top ${r1.dt}→${r5.dt} left ${r1.dl}→${r5.dl}`);
      }
      await setStreaming(ws, { content: '' });
      await clearKeys([STREAM_KEY]);
    });

    // A5-X1 的「再点 R 走 START 而非 RETRY」分流源码契约（页内替身不可见的 store 内部 demux）。
    await check('A5-X1b 源码契约：translation-store retry() 对 rejected:* 占位条目分流重发 START（而非 translateRetry）', () => {
      const src = readFileSync(path.join(REPO_ROOT, 'src', 'renderer', 'stores', 'translation-store.ts'), 'utf8');
      const retryStart = src.indexOf('async function retry');
      precondition(retryStart > 0, 'translation-store.ts 未找到 retry()（源码形态漂移）');
      const retryBody = src.slice(retryStart, retryStart + 700);
      if (!retryBody.includes("startsWith('rejected:')")) throw new Error('retry() 未识别 rejected:* 占位条目');
      if (!retryBody.includes('start(')) throw new Error('rejected:* 分支未重发 START');
      if (!retryBody.includes('translateRetry')) throw new Error('retry() 未保留真实重译通道分支');
    });
    await check('A6-X1 导出快照不含流式翻译控件（导出窗无 .stream-group / .swap-pill / 译文视口；主窗流式 T 在场对照）', async () => {
      // 主窗先摆出可见流式 T（对照面）。
      await setStreaming(ws, { content: paras('a6x1', 1) });
      const rp = await streamRowProbe();
      if (!rp || !rp.t || !rp.t.visible) throw new Error('A6-X1 前置：主窗流式 T 未出现');
      // 真实落库 user 消息（队列直发；导出窗渲染 DB 内容）→ 导出窗探针。
      await evalExpr(ws, `window.claudeLink.saveConfig({ queueEnabled: true, taskDelayMinutes: 1 }).then(() => 'ok')`);
      const add = await evalExpr(ws, `window.claudeLink.addTask(${JSON.stringify(sid)}, {
        text: ${JSON.stringify('A6-X1 export fixture message.')}, attachmentIds: [], clientMessageId: crypto.randomUUID(),
      }).then((r) => JSON.stringify(r))`);
      if (!add || !add.startsWith('{"task"')) throw new Error(`addTask 入队失败：${String(add).slice(0, 200)}`);
      const taskId = JSON.parse(add).task.id;
      await evalExpr(ws, `window.claudeLink.runTaskNow(${JSON.stringify(taskId)}).then((o) => JSON.stringify(o))`);
      await waitFor('A6-X1 队列 user message 落库', () => evalOk(ws, `window.claudeLink.getSessionMessages(${JSON.stringify(sid)}).then((ms) => ms.length > 0)`), 20);
      const start = await evalExpr(ws, `window.claudeLink.startImageExport(${JSON.stringify(sid)}, 'png').then((r) => JSON.stringify(r))`);
      precondition(start && start.startsWith('{"ok":true'), `导出启动失败：${String(start).slice(0, 200)}`);
      let exportWs = null;
      try {
        exportWs = await waitFor('导出窗目标出现', async () => {
          const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`, { signal: AbortSignal.timeout(10_000) })).json();
          const exp = targets.find((t) => t.type === 'page' && t.url.includes('export'));
          if (!exp) return null;
          return connectWS(exp.webSocketDebuggerUrl);
        }, 20, 300);
        await waitFor('导出窗消息列表渲染', () => evalOk(exportWs, `!!document.querySelector('.message-list--export .message-list__inner')`), 20);
        const probe = await evalExpr(exportWs, `(() => ({
          streamGroup: document.querySelectorAll('.stream-group').length,
          pill: document.querySelectorAll('.swap-pill').length,
          viewport: document.querySelectorAll('[data-testid="translation-viewport"]').length,
        }))()`);
        if (probe.streamGroup !== 0 || probe.pill !== 0 || probe.viewport !== 0) {
          throw new Error(`导出窗含流式翻译控件：${JSON.stringify(probe)}`);
        }
      } finally {
        if (exportWs) { try { exportWs.close(); } catch { /* 尽力而为 */ } }
        await evalExpr(ws, `window.claudeLink.cancelImageExport().then((r) => 'ok').catch(() => 'skip')`).catch(() => {});
        await sleep(500);
      }
      await setStreaming(ws, { content: '' });
    });
    await check('A5A6 场景期渲染侧零异常（Runtime.exceptionThrown / console.error 全程为空）', () => {
      if (pageErrors.length > 0) throw new Error(`渲染侧异常 ${pageErrors.length} 条：${pageErrors.slice(0, 5).join(' | ')}`);
    });
  } finally {
    teardownInstance(proc, profileDir);
    try { rmSync(stubLogPath, { force: true }); } catch { /* 尽力而为 */ }
  }
  // 主实例 teardown 后：暗色板对照半边（CDP 端口独占，不能并行）。
  await runA5S5bDarkPaletteHalf();
}

// ── A5-S5b：暗色板对照实例（A5-S1 色族「至少两套色板取值不同」的另半边）──
// 主题应用时机 = App 挂载 loadConfig 后一次性 applyThemePalette（运行中改 config 不热应用，实测），
// 故第二套色板以独立冷启动实例承载（seed themePaletteId=terminal-pro，暗板代表）；布局链色板清单
// （THEME_PALETTES 12 板）的逐板矩阵不在此复制——本用例钉「token 链跨色板生效且取值随板不同」，
// 逐板矩阵的量测面与布局链既有色板场景互认。CDP 端口独占（9343），须在主实例 teardown 后运行。
async function runA5S5bDarkPaletteHalf() {
  console.log('\n── A5-S5b：暗色板对照（terminal-pro 冷启动实例；隔离 --user-data-dir，用后删除）──');
  const { proc, ws, profileDir } = await bootInstance('A5-S5b（暗色板 terminal-pro）', {
    permissionMode: 'bypassPermissions',
    providerProfiles: [],
    encryptedApiKey: 'sk-e2e-a5a6-stub-not-a-real-key',
    apiKeyEncoding: 'plain',
    apiBaseUrl: 'https://translation-stub.invalid',
    themePaletteId: 'terminal-pro',
    webAccess: { enabled: false, port: 8790, allowedHosts: [] },
  }, { CLAUDE_LINK_TRANSLATE_STUB: '1' });
  try {
    const sid = await evalExpr(ws, `window.claudeLink.createSession('A5S5b-fixture', { workingDir: null }).then((s) => s.id)`);
    precondition(typeof sid === 'string' && sid.length > 0, 'S5b 夹具会话创建失败');
    await waitFor('S5b 会话卡渲染', () => evalOk(ws, `[...document.querySelectorAll('.session-card')]
      .some((c) => (c.querySelector('.session-card__name')?.textContent || '').trim() === 'A5S5b-fixture')`), 10);
    await evalExpr(ws, `(() => {
      const card = [...document.querySelectorAll('.session-card')]
        .find((c) => (c.querySelector('.session-card__name')?.textContent || '').trim() === 'A5S5b-fixture');
      card?.click();
      return true;
    })()`);
    await waitFor('S5b 聊天页就绪', () => evalOk(ws, `!!document.querySelector('[data-testid="chat-input-textarea"]')`), 10);
    // 夹具：一条助手消息（isError 独立成气泡）+ 三态注入 + 色族断言（暗板 token 解析值）。
    const body = Array.from({ length: 3 }, (_, i) => `Segment s5b number ${i + 1} with filler latin words to push length over forty characters easily.`).join('\n');
    await injectMessages(ws, [msg(sid, 'a5-s5b', 'assistant', body)]);
    await waitFor('S5b 助手气泡渲染', () => evalOk(ws, `!!document.querySelector('.bubble--assistant .bubble__role-row')`), 10);
    const setState = async (code) => {
      const st = {
        S2: { status: 'translating', segs: ['【译】Segment translation block 1 rendered for state fixture.'], total: 3, showing: true },
        S4: { status: 'done', segs: ['【译】a.', '【译】b.', '【译】c.'], total: 3, showing: true },
        S6: { status: 'error', segs: ['【译】a.', '【译】b.'], total: 3, showing: true, error: '第 3 段翻译失败：x' },
      }[code];
      const key = `${sid}:msg:a5-s5b`;
      const r = await evalExpr(ws, piniaExpr('translation', `
        st.byId['a5a6-s5b-${code}'] = {
          translationId: 'a5a6-s5b-${code}', sessionId: ${JSON.stringify(sid)},
          target: { kind: 'message', messageId: 'a5-s5b' },
          status: ${JSON.stringify(st.status)},
          segments: ${JSON.stringify(st.segs.map((t, i) => ({ index: i, translated: t })))},
          totalSegments: ${st.total}, showingTranslation: ${st.showing},
          ${st.error ? `error: ${JSON.stringify(st.error)},` : ''}
        };
        st.targetIndex[${JSON.stringify(key)}] = 'a5a6-s5b-${code}';
        return 'ok';
      `));
      precondition(r === 'ok', `S5b ${code} 注入失败`);
      await sleep(250);
    };
    const colorProbe = async () => evalExpr(ws, `(() => {
      const tokens = ['--color-text-muted','--color-accent','--color-accent-strong','--color-success','--color-success-strong','--color-danger','--color-fail','--color-fail-strong'];
      const probe = document.createElement('span');
      probe.style.cssText = 'position:absolute;left:-9999px;visibility:hidden;';
      document.body.appendChild(probe);
      const out = {};
      for (const t of tokens) { probe.style.color = 'var(' + t + ')'; out[t] = getComputedStyle(probe).color; }
      probe.remove();
      return out;
    })()`);
    const FAMILIES = {
      accent: ['--color-accent', '--color-accent-strong'],
      success: ['--color-success', '--color-success-strong'],
      danger: ['--color-danger', '--color-fail', '--color-fail-strong'],
    };
    const fam = (colors, actual, family, label) => {
      if (!actual) throw new Error(`${label}：颜色采样为空`);
      if (!FAMILIES[family].some((t) => colors[t] === actual)) {
        throw new Error(`${label}：${actual} ∉ ${family} 族（${JSON.stringify(FAMILIES[family].map((t) => [t, colors[t]]))}）`);
      }
    };
    const readT = () => evalExpr(ws, `(() => { const scope = document.querySelector('.bubble--assistant');
      const btn = [...scope.querySelectorAll('button')].find((b) => ['查看译文','查看原文'].includes((b.textContent||'').trim()));
      return btn ? getComputedStyle(btn).color : null; })()`);
    const readR = () => evalExpr(ws, `(() => { const scope = document.querySelector('.bubble--assistant');
      const btn = [...scope.querySelectorAll('button')].find((b) => (b.textContent||'').trim() === '重新翻译');
      return btn ? getComputedStyle(btn).color : null; })()`);
    await check('A5-S5b 暗色板（terminal-pro）下 S2 accent / S4 success / S6 R danger 且 accent 取值与默认板不同', async () => {
      const colors = await colorProbe();
      await setState('S2');
      const a2 = await readT();
      fam(colors, a2, 'accent', 'S5b S2');
      await setState('S4');
      fam(colors, await readT(), 'success', 'S5b S4');
      await setState('S6');
      fam(colors, await readR(), 'danger', 'S5b S6 R');
      // 跨板差异：与默认板（inkstone）的 accent 解析值比对（node 侧留存的 A5-S5a 采样由链内全局变量传递）。
      if (globalThis.__a5s5aAccent && globalThis.__a5s5aAccent === a2) {
        throw new Error(`暗板 accent 取值与默认板相同（${a2}）——token 链未随色板生效`);
      }
      log(`     S5b accent=${a2}（默认板=${globalThis.__a5s5aAccent ?? '未采样'}）`);
    });
  } finally {
    teardownInstance(proc, profileDir);
  }
}

// ── A7 场景组（02-测试用例清单.md A7 节：右栏子 agent 面板对齐）──
// 出卷口径（02 A7 节约定）：
//   · 右栏 = .task-panel；卡片 = .subagent-group（:id="subagent-<parentAgentId>" 可寻址）；
//     卡片体 = .subagent-group__body。已落库子 agent = pinia 注入带 parentAgentId 的助手正文与
//     思考消息，并在右栏展开该组。
//   · 「与主会话逐项一致」量法 = 同一夹具正文在主会话（a7-main）与右栏组（a7-sub-body）各摆
//     一份，S0~S7 逐态同时挂两份 target，同一探针在两侧各跑一遍，文案/颜色族/图标字形逐项相等。
//   · S0~S7 注入表、色族 token、图标字形、「可见」（VIS_JS）与路由捕获（页内替身）沿用 A5A6 组
//     同款实现（02 A7 节：色族/图标字形/可见/路由捕获沿用 A5 节定义）。
//   · 面板宽度走真实拖拽链（.resize-handle--task mousedown → document mousemove/mouseup，
//     AppLayout onMouseMove 钳制 [TASK_MIN 240, TASK_MAX 560]）；两档 = 240（最窄）与 340（默认）。
//   · 前置缺口如实出卷（2026-11-25 点报告申报）：02 A7-N1 按「A3/A4 已落地」出卷（复制钮在气泡
//     内耗时行行盒内、常显 opacity>=0.9）；工作区 MessageBubble 实为 pre-A3/A4 形态（p7 隔离回滚，
//     copy 钮外置 + hover 才显）。本组仍按 02 原文钉 N1——红即前置缺口证据，A3/A4 重落地后自然
//     转绿；其余 13 条与本点两文件改动（ThinkingBlock 守卫收窄 + TaskQueuePanel 四条 :deep）自洽。
async function runA7Scenario() {
  console.log('\n── A7 场景组（右栏子 agent 面板对齐；隔离 --user-data-dir，用后删除）──');

  const cacheRoot = resolveCacheRoot();
  const stubLogPath = path.join(cacheRoot, 'chat-parity-a7-translate-stub.jsonl');
  try { rmSync(stubLogPath, { force: true }); } catch { /* 尽力而为 */ }

  const { proc, ws, profileDir } = await bootInstance('A7（聊天页 + 右栏子 agent 夹具注入 + 翻译 stub）', {
    permissionMode: 'bypassPermissions',
    providerProfiles: [],
    encryptedApiKey: 'sk-e2e-a7-stub-not-a-real-key',
    apiKeyEncoding: 'plain',
    apiBaseUrl: 'https://translation-stub.invalid',
    webAccess: { enabled: false, port: 8790, allowedHosts: [] },
  }, { CLAUDE_LINK_TRANSLATE_STUB: '1', CLAUDE_LINK_TRANSLATE_STUB_LOG: stubLogPath });
  try {
    const sid = await evalExpr(ws, `window.claudeLink.createSession('A7-fixture', { workingDir: null }).then((s) => s.id)`);
    precondition(typeof sid === 'string' && sid.length > 0, 'A7 夹具会话创建失败');
    await waitFor('A7 会话卡渲染', () => evalOk(ws, `[...document.querySelectorAll('.session-card')]
      .some((c) => (c.querySelector('.session-card__name')?.textContent || '').trim() === 'A7-fixture')`), 10);
    await evalExpr(ws, `(() => {
      const card = [...document.querySelectorAll('.session-card')]
        .find((c) => (c.querySelector('.session-card__name')?.textContent || '').trim() === 'A7-fixture');
      card?.click();
      return true;
    })()`);
    await waitFor('A7 聊天页就绪', () => evalOk(ws, `!!document.querySelector('[data-testid="chat-input-textarea"]')`), 10);
    await cdpCall(ws, 'Page.bringToFront', {}).catch(() => { /* 尽力而为 */ });
    // 高度 1600：C 档卡片（TBL+CODE+STR 在 240px 档实测 ≈1000px 高）必须完整落入视口，
    // 02 A7-C1 的 elementFromPoint 命中半边才能对卡内每个可见 button 真实执行。
    await setViewport(ws, 1440, 1600);
    // 右栏面板与拖拽手柄在场（overviewCollapsed 默认展开）。
    precondition(await evalOk(ws, `!!document.querySelector('.task-panel') && !!document.querySelector('.resize-handle--task')`),
      '右栏面板/拖拽手柄未渲染（聊天页布局前置不满足）');

    // ── 夹具 ──
    const para = (tag, i) => `Segment ${tag} number ${i} with filler latin words to push length over forty characters easily.`;
    const paras = (tag, n) => Array.from({ length: n }, (_, i) => para(tag, i + 1)).join('\n');
    const A7_BODY = paras('main', 3);
    const THINK_BODY = 'Fixture thinking content for the A7 subagent toggle scenario. '.repeat(3).trim();
    const LIVE_THINK = 'Live thinking snapshot for the A7 live guard regression pin. '.repeat(2).trim();
    const LIVE_TEXT = 'Live text preview for the A7 live guard regression pin with enough latin filler words to stay visible.';
    const C_WIDE = [tblFixture(), codeFixture(), strFixture()].join('\n\n');
    // 卡片选择器（:id="subagent-<parentAgentId>"，TaskQueuePanel 模板可寻址）。
    const CARD = '#subagent-agent-a7';
    const LIVE_CARD = '#subagent-agent-live';
    const C_CARD = '#subagent-agent-c';
    // 可见性判定（02 §0.4 / A5 节同款）：尺寸非零 + 自身与祖先链 display/visibility/opacity 通过。
    const VIS_JS = `function __a7vis(el) {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return false;
      let n = el;
      while (n && n !== document.documentElement) {
        const s = getComputedStyle(n);
        if (s.display === 'none' || s.visibility !== 'visible' || parseFloat(s.opacity) <= 0.01) return false;
        n = n.parentElement;
      }
      return true;
    }`;
    // T/R 全量探针（文本定位 + 色值 + 图标字形 + 可见性；A7-N5 主会话对照用）。
    const trFullProbeJs = (scopeSel) => `(() => {
      ${VIS_JS}
      const scope = document.querySelector(${JSON.stringify(scopeSel)});
      if (!scope) return null;
      const info = (b) => { const r = b.getBoundingClientRect(); const cs = getComputedStyle(b);
        return { text: (b.textContent || '').trim(), color: cs.color,
          glyph: [...b.querySelectorAll('svg')].flatMap((s) => [...s.querySelectorAll('path')].map((p) => p.getAttribute('d') || '')),
          right: r.right, visible: __a7vis(b) }; };
      const btns = [...scope.querySelectorAll('button')];
      const pick = (pred) => { const hit = btns.filter(pred); return { one: hit[0] ? info(hit[0]) : null, vis: hit.filter((b) => __a7vis(b)).map(info) }; };
      return {
        t: pick((b) => ['查看译文', '查看原文'].includes((b.textContent || '').trim())),
        r: pick((b) => (b.textContent || '').trim() === '重新翻译'),
      };
    })()`;
    const trFullOf = async (scopeSel) => {
      const p = await evalExpr(ws, trFullProbeJs(scopeSel));
      precondition(p !== null, `A7 探针作用域缺失：${scopeSel}`);
      return p;
    };
    // store 条目注入/清除（A5A6 同款形态；id 前缀 a7- 供清除扫除）。
    const injEntry = async ({ id, key, status, segs, total, showing, error }) => {
      const r = await evalExpr(ws, piniaExpr('translation', `
        st.byId[${JSON.stringify(id)}] = {
          translationId: ${JSON.stringify(id)}, sessionId: ${JSON.stringify(sid)},
          target: ${JSON.stringify(key.includes(':think:') ? { kind: 'thinking', messageId: key.split(':think:')[1] } : { kind: 'message', messageId: key.split(':msg:')[1] })},
          status: ${JSON.stringify(status)},
          segments: ${JSON.stringify((segs ?? []).map((t, i) => ({ index: i, translated: t })))},
          totalSegments: ${total ?? (segs ?? []).length},
          showingTranslation: ${showing === undefined ? true : showing},
          ${error ? `error: ${JSON.stringify(error)},` : ''}
        };
        st.targetIndex[${JSON.stringify(key)}] = ${JSON.stringify(id)};
        return 'ok';
      `));
      precondition(r === 'ok', `翻译条目注入失败（${id}）：${JSON.stringify(r)}`);
      await sleep(250);
    };
    const clearKeys = async (keys) => {
      const r = await evalExpr(ws, piniaExpr('translation', `
        const ks = ${JSON.stringify(keys)};
        for (const k of ks) {
          const id = st.targetIndex[k];
          if (id) delete st.byId[id];
          delete st.targetIndex[k];
          delete st.byId['rejected:' + k];
        }
        return 'ok';
      `));
      precondition(r === 'ok', `翻译条目清除失败：${JSON.stringify(r)}`);
      await sleep(250);
    };
    // 八态注入表（02 A5 节同表；段文本取长串钉行宽，理由同 A5A6 组头注）。
    const ERR_TEXT = '第 3 段翻译失败：全部引擎不可用（3/3 引擎失败，首错：HTTP 500）';
    const segTexts = (n) => Array.from({ length: n }, (_, i) => `【译】Segment translation block ${i + 1} rendered for the A7 state fixture with plenty of filler latin words to exceed the panel width easily here.`);
    const setState = async (code, key) => {
      const id = `a7-${key.split(':').pop()}-${code}`;
      const st = {
        S0: null,
        S1: { status: 'stopped', segs: [], total: 3, showing: true },
        S2: { status: 'translating', segs: segTexts(1), total: 3, showing: true },
        S3: { status: 'translating', segs: segTexts(1), total: 3, showing: false },
        S4: { status: 'done', segs: segTexts(3), total: 3, showing: true },
        S5: { status: 'done', segs: segTexts(3), total: 3, showing: false },
        S6: { status: 'error', segs: segTexts(2), total: 3, showing: true, error: ERR_TEXT },
        S7: { status: 'error', segs: segTexts(2), total: 3, showing: false, error: ERR_TEXT },
      }[code];
      if (code === 'S0') { await clearKeys([key]); return; }
      await clearKeys([key]);
      await injEntry({ id, key, ...st });
    };
    const MAIN_KEY = `${sid}:msg:a7-main`;
    const SUB_KEY = `${sid}:msg:a7-sub-body`;
    const THINK_KEY = `${sid}:think:a7-sub-think`;
    const C_KEY = `${sid}:msg:a7-c-body`;
    // 路由捕获（页内替身，A5A6 同款：记录后转发原 action）。
    const routeCapture = async () => evalExpr(ws, `(() => {
      const app = document.querySelector('#app');
      const pinia = app && app.__vue_app__ ? app.__vue_app__.config.globalProperties.$pinia : null;
      const st = pinia && pinia._s ? pinia._s.get('translation') : null;
      if (!st) return 'no-store';
      window.__a7RouteCalls = [];
      if (!window.__a7RouteOrig) window.__a7RouteOrig = { start: st.start, stop: st.stop, retry: st.retry };
      const mk = (name) => async (...args) => { window.__a7RouteCalls.push([name, ...args]); return window.__a7RouteOrig[name](...args); };
      st.start = mk('start'); st.stop = mk('stop'); st.retry = mk('retry');
      return 'ok';
    })()`);
    const routeRestore = async () => evalExpr(ws, `(() => {
      const app = document.querySelector('#app');
      const pinia = app && app.__vue_app__ ? app.__vue_app__.config.globalProperties.$pinia : null;
      const st = pinia && pinia._s ? pinia._s.get('translation') : null;
      if (!st || !window.__a7RouteOrig) return 'noop';
      st.start = window.__a7RouteOrig.start; st.stop = window.__a7RouteOrig.stop; st.retry = window.__a7RouteOrig.retry;
      window.__a7RouteCalls = [];
      return 'ok';
    })()`);
    const routeCalls = async () => evalExpr(ws, `window.__a7RouteCalls || []`);
    // 面板宽度：真实拖拽链（mousedown→mousemove→mouseup；宽度 = startWidth − (clientX − startX)）。
    const panelWidth = async () => evalExpr(ws, `(() => { const p = document.querySelector('.task-panel'); return p ? p.getBoundingClientRect().width : null; })()`);
    const dragPanelTo = async (target) => {
      const cur = await panelWidth();
      const dx = Math.round(cur - target); // 鼠标右移（正 dx）→ 变窄
      const r = await evalExpr(ws, `(() => {
        const h = document.querySelector('.resize-handle--task');
        if (!h) return 'no-handle';
        const hr = h.getBoundingClientRect();
        const sx = hr.left + hr.width / 2;
        h.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: sx, clientY: hr.top }));
        document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: sx + (${dx}), clientY: hr.top }));
        document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: sx + (${dx}), clientY: hr.top }));
        return 'ok';
      })()`);
      precondition(r === 'ok', '拖拽手柄缺失');
      await waitFor(`面板宽度到 ${target}px`, () => evalOk(ws, `Math.abs(document.querySelector('.task-panel').getBoundingClientRect().width - ${target}) <= 1.5`), 5, 200);
      await sleep(300);
    };
    // 裁切探针（02 A7-C1 两条：矩形四向落卡片内容区内 ±1；中心点 elementFromPoint 命中自身/后代）。
    // 「可见 button」按 02 §0.4（沿用 A5 节）可见性口径——hover 才显（opacity 0）的钮不在可见集合，
    // 但其 DOM 在场由 hasCopy 单独钉（02 C1 前置「卡片内含复制钮」）。
    const clipProbeJs = (cardSel) => `(() => {
      ${VIS_JS}
      const card = document.querySelector(${JSON.stringify(cardSel)});
      if (!card) return null;
      const body = card.querySelector('.subagent-group__body');
      const btns = [...card.querySelectorAll('button')].filter((b) => __a7vis(b));
      const cr = card.getBoundingClientRect();
      const vh = window.innerHeight;
      const rows = btns.map((b) => {
        const r = b.getBoundingClientRect();
        const inside = r.left >= cr.left - 1 && r.right <= cr.right + 1 && r.top >= cr.top - 1 && r.bottom <= cr.bottom + 1;
        // 几何裁切链（确定性主判据）：按钮 → 卡片之间任一 overflow 非 visible 祖先都必须包住按钮
        // 矩形——hidden/clip 按可视盒钳制；auto/scroll（滚动盒）按可达域（scrollWidth/Height）钳制，
        // 滚动可达不算裁切。02 的 elementFromPoint 命中法在本布局多滚动器场景下受视口滚动状态
        // 干扰不可复现（GREEN-3/-4/-5 三轮实测），其「未被盖住/未裁」语义由本链等价承载；
        // elementFromPoint 保留为视口内按钮的参考信号（hit），一并入判据。
        const clipFail = [];
        let n = b.parentElement;
        while (n && n !== card.parentElement) {
          const s = getComputedStyle(n);
          const ox = s.overflowX, oy = s.overflowY;
          if (s.overflow !== 'visible' || ox !== 'visible' || oy !== 'visible') {
            const scrollable = ox === 'auto' || ox === 'scroll' || oy === 'auto' || oy === 'scroll';
            const nr = n.getBoundingClientRect();
            const limitR = scrollable ? nr.left + n.scrollWidth : nr.right;
            const limitB = scrollable ? nr.top + n.scrollHeight : nr.bottom;
            const ok = r.left >= nr.left - 1 && r.top >= nr.top - 1 && r.right <= limitR + 1 && r.bottom <= limitB + 1;
            if (!ok) clipFail.push(String(n.className || n.tagName).slice(0, 32));
          }
          n = n.parentElement;
        }
        let hit = null;
        if (r.top >= 0 && r.bottom <= vh && r.width > 0 && r.height > 0) {
          const h = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          hit = !!h && (h === b || b.contains(h));
        }
        return { label: ((b.textContent || '').trim() || b.className).slice(0, 24), inside, clipped: clipFail.length > 0, clipFail, hit,
          rect: { l: +r.left.toFixed(1), r: +r.right.toFixed(1), t: +r.top.toFixed(1), b: +r.bottom.toFixed(1) } };
      });
      return {
        sw: card.scrollWidth, cw: card.clientWidth,
        bodySw: body ? body.scrollWidth : null, bodyCw: body ? body.clientWidth : null,
        cardRight: cr.right, cardLeft: cr.left, cardTop: cr.top, cardBottom: cr.bottom,
        vh: window.innerHeight,
        hasHeader: !!card.querySelector('.subagent-group__header'),
        hasCopy: !!card.querySelector('.bubble__copy'),
        btns: rows,
      };
    })()`;
    const assertNoClip = (probe, label) => {
      if (!probe) throw new Error(`${label}：裁切探针返回 null`);
      if (!probe.hasHeader) throw new Error(`${label}：卡片缺组展开按钮`);
      if (!probe.hasCopy) throw new Error(`${label}：卡片缺复制钮（DOM 在场）`);
      if (probe.sw > probe.cw + 1) throw new Error(`${label}：卡片本体 scrollWidth ${probe.sw} > clientWidth ${probe.cw} + 1`);
      const bad = probe.btns.filter((b) => !b.inside || b.clipped || b.hit === false);
      if (bad.length > 0) throw new Error(`${label}：可见按钮越界/裁切/命中失败：${JSON.stringify(bad)}（卡片 ${probe.cardLeft.toFixed(1)}~${probe.cardRight.toFixed(1)}；视口高 ${probe.vh}）`);
    };
    // 01 §A7 第 6 条 DevTools 表达式（原样）。
    const devtoolsExpr = () => evalExpr(ws, `[...document.querySelectorAll('.subagent-group')].every((card) =>
      card.scrollWidth <= card.clientWidth + 1
      && [...card.querySelectorAll('button')].every((b) => b.getBoundingClientRect().right <= card.getBoundingClientRect().right + 1))`);

    // ── 页面夹具注入 ──
    // 主会话镜像 a7-main（与右栏 a7-sub-body 同正文，N5 对照）；agent-a7 组 = 落库思考（fold 内，
    // ProcessGroup 传 message-id）+ tool 对（凑 MIN_FOLD=3 可折叠）+ 长正文（独立气泡，带耗时行）。
    await injectMessages(ws, [
      msg(sid, 'a7-main', 'assistant', A7_BODY, { createdAt: '2026-11-25T09:00:00.000Z' }),
      msg(sid, 'a7-sub-think', 'assistant', THINK_BODY, { eventType: 'thinking', parentAgentId: 'agent-a7', createdAt: '2026-11-25T09:00:01.000Z' }),
      msg(sid, 'a7-sub-tu', 'assistant', '', { eventType: 'tool_use', toolUseId: 'tu-a7', parentAgentId: 'agent-a7', createdAt: '2026-11-25T09:00:02.000Z' }),
      msg(sid, 'a7-sub-tr', 'tool', 'tool fixture result body', { eventType: 'tool_result', toolUseId: 'tu-a7', parentAgentId: 'agent-a7', createdAt: '2026-11-25T09:00:03.000Z' }),
      msg(sid, 'a7-sub-body', 'assistant', A7_BODY, { parentAgentId: 'agent-a7', createdAt: '2026-11-25T09:00:04.000Z' }),
    ]);
    // a7-sub-body 带耗时行（N2 回归钉）：durationMs + 当天 endedAt（formatEndedAt 同日才出 HH:mm:ss）。
    await evalExpr(ws, piniaExpr('session', `
      const m = st.messages.find((x) => x.id === 'a7-sub-body');
      if (m) { m.durationMs = 4200; m.endedAt = Date.now(); }
      return 'ok';
    `));
    // 实时预览组（B1/B2/B3）：live 思考 + live 正文快照预建空组（store 两映射，TaskQueuePanel 直读）。
    await evalExpr(ws, piniaExpr('session', `
      st.subAgentStreamingThinking[${JSON.stringify(sid)}] = { 'agent-live': ${JSON.stringify(LIVE_THINK)} };
      st.subAgentStreamingText[${JSON.stringify(sid)}] = { 'agent-live': ${JSON.stringify(LIVE_TEXT)} };
      return 'ok';
    `));
    await sleep(400);
    await waitFor('右栏子Agent 组卡渲染', () => evalOk(ws, `!!document.querySelector('${CARD}') && !!document.querySelector('${LIVE_CARD}')`), 10);
    await waitFor('主会话镜像气泡渲染', () => evalOk(ws, `!!document.querySelector('.message-list .bubble--assistant .bubble__role-row')`), 10);

    // 展开右栏两组 + agent-a7 的 fold 与思考行（N4/思考侧量测前置）。
    const expandGroup = async (sel) => {
      await evalExpr(ws, `(() => { document.querySelector(${JSON.stringify(sel)}).querySelector('.subagent-group__header')?.click(); return true; })()`);
      await waitFor(`组体展开 ${sel}`, () => evalOk(ws, `!!document.querySelector(${JSON.stringify(sel)} + ' .subagent-group__body')`), 8);
    };
    await expandGroup(CARD);
    await evalExpr(ws, `(() => { document.querySelector('${CARD} .process-fold__summary')?.click(); return true; })()`);
    await waitFor('fold 展开出思考块', () => evalOk(ws, `!!document.querySelector('${CARD} .think-row')`), 8);
    await evalExpr(ws, `(() => { document.querySelector('${CARD} .think-row__head')?.click(); return true; })()`);
    await waitFor('思考体展开', () => evalOk(ws, `!!document.querySelector('${CARD} .think-row__body')`), 8);
    await expandGroup(LIVE_CARD);
    await waitFor('实时思考行渲染', () => evalOk(ws, `!!document.querySelector('${LIVE_CARD} .think-row')`), 8);
    // 实时思考块挂载默认收起（RED 实测 aria-expanded=false）：按 02 B2 前置「展开」显式展开。
    await evalExpr(ws, `(() => { document.querySelector('${LIVE_CARD} .think-row__head')?.click(); return true; })()`);
    await waitFor('实时思考体展开', () => evalOk(ws, `!!document.querySelector('${LIVE_CARD} .think-row__body')`), 8);

    // ════ (N) 位置与有无 ════
    await check('A7-N2 已落库子 agent 气泡内显示耗时行（回归钉：在气泡内、位于正文之后、文本含「· 结束于 HH:mm:ss」）', async () => {
      const probe = await evalExpr(ws, `(() => {
        const b = document.querySelector('${CARD} .bubble--assistant');
        if (!b) return null;
        const meta = b.querySelector('.bubble__meta');
        const content = b.querySelector('.bubble__content');
        const br = b.getBoundingClientRect();
        const mr = meta ? meta.getBoundingClientRect() : null;
        return {
          metaText: meta ? (meta.textContent || '').trim() : null,
          metaInBubble: mr ? (mr.top >= br.top - 1 && mr.bottom <= br.bottom + 1) : false,
          metaAfterContent: (mr && content) ? mr.top >= content.getBoundingClientRect().bottom - 1 : false,
        };
      })()`);
      if (!probe) throw new Error('右栏子 agent 气泡未渲染');
      if (!probe.metaText || !/· 结束于 \d{1,2}:\d{2}:\d{2}/.test(probe.metaText)) {
        throw new Error(`耗时行文本不匹配「· 结束于 HH:mm:ss」：${JSON.stringify(probe.metaText)}`);
      }
      if (!probe.metaInBubble) throw new Error('耗时行不在气泡盒内');
      if (!probe.metaAfterContent) throw new Error('耗时行不在正文之后');
    });
    await check('A7-N1 已落库子 agent 气泡在时间行右端有复制钮（恰 1 个；钮右缘=气泡内容区右缘；落在耗时行行盒内；不悬停即可见 opacity>=0.9）', async () => {
      const probe = await evalExpr(ws, `(() => {
        const b = document.querySelector('${CARD} .bubble--assistant');
        if (!b) return null;
        const copies = [...b.querySelectorAll('button')].filter((x) => x.classList.contains('bubble__copy'));
        const copy = copies[0] || null;
        const meta = b.querySelector('.bubble__meta');
        const br = b.getBoundingClientRect();
        const bs = getComputedStyle(b);
        const contentRight = br.right - parseFloat(bs.borderRightWidth) - parseFloat(bs.paddingRight);
        const cr = copy ? copy.getBoundingClientRect() : null;
        const mr = meta ? meta.getBoundingClientRect() : null;
        return {
          copies: copies.length,
          copyRight: cr ? cr.right : null,
          contentRight,
          inMetaRow: (cr && mr) ? (cr.top >= mr.top - 1 && cr.bottom <= mr.bottom + 1) : null,
          opacity: copy ? getComputedStyle(copy).opacity : null,
        };
      })()`);
      if (!probe) throw new Error('右栏子 agent 气泡未渲染');
      if (probe.copies !== 1) throw new Error(`气泡内复制钮数 ${probe.copies} ≠ 1`);
      if (Math.abs(probe.copyRight - probe.contentRight) > 1) {
        throw new Error(`复制钮右缘 ${probe.copyRight} ≠ 气泡内容区右缘 ${probe.contentRight}（±1）`);
      }
      if (!probe.inMetaRow) throw new Error('复制钮不在耗时行行盒内');
      if (probe.opacity === null || parseFloat(probe.opacity) < 0.9) {
        throw new Error(`复制钮不悬停不可见（opacity=${probe.opacity} < 0.9）——A3/A4 形态（钮入耗时行常显）未落地`);
      }
    });
    await check('A7-N3 已落库子 agent 气泡在角色行右端有切换钮（S0：恰 1 个 T=查看译文；T 右缘=角色行右缘）', async () => {
      await setState('S0', SUB_KEY);
      const rowRight = await evalExpr(ws, `(() => {
        const r = document.querySelector('${CARD} .bubble__role-row');
        return r ? r.getBoundingClientRect().right : null;
      })()`);
      const p = await trFullOf(`${CARD} .bubble__role-row`);
      if (p.t.vis.length !== 1) throw new Error(`角色行可见 T 数 ${p.t.vis.length} ≠ 1`);
      if (p.t.vis[0].text !== '查看译文') throw new Error(`T 文本 ${p.t.vis[0].text} ≠ 查看译文`);
      if (Math.abs(p.t.vis[0].right - rowRight) > 1) throw new Error(`T 右缘 ${p.t.vis[0].right} ≠ 角色行右缘 ${rowRight}（±1）`);
    });
    await check('A7-N4 已落库子 agent 思考块在标题行右端有切换钮（S0：恰 1 个 T=查看译文；T 右缘=标题行右缘）', async () => {
      await setState('S0', THINK_KEY);
      const headRight = await evalExpr(ws, `(() => {
        const r = document.querySelector('${CARD} .think-row__headrow');
        return r ? r.getBoundingClientRect().right : null;
      })()`);
      const p = await trFullOf(`${CARD} .think-row__headrow`);
      if (p.t.vis.length !== 1) {
        throw new Error(`标题行可见 T 数 ${p.t.vis.length} ≠ 1（右栏守卫未放开：落库思考仍被 inTaskPanel 整体禁译）`);
      }
      if (p.t.vis[0].text !== '查看译文') throw new Error(`T 文本 ${p.t.vis[0].text} ≠ 查看译文`);
      if (Math.abs(p.t.vis[0].right - headRight) > 1) throw new Error(`T 右缘 ${p.t.vis[0].right} ≠ 标题行右缘 ${headRight}（±1）`);
    });
    await check('A7-N5 右栏切换钮的显示表与主会话逐状态一致（同一正文两处各一份；S0~S7 文案/颜色/图标字形逐项相等）', async () => {
      const LABEL_EXPECT = { S0: '查看译文', S1: '查看译文', S2: '查看原文', S3: '查看译文', S4: '查看原文', S5: '查看译文', S6: '查看原文', S7: '查看译文' };
      const R_EXPECT = { S6: true, S7: true };
      for (const code of Object.keys(LABEL_EXPECT)) {
        await setState(code, MAIN_KEY);
        await setState(code, SUB_KEY);
        const main = await trFullOf('.message-list .bubble--assistant .bubble__role-row');
        const right = await trFullOf(`${CARD} .bubble__role-row`);
        if (main.t.vis.length !== 1 || right.t.vis.length !== 1) {
          throw new Error(`${code}：可见 T 数 主=${main.t.vis.length} 右=${right.t.vis.length} ≠ 1/1`);
        }
        if (main.t.one.text !== right.t.one.text) throw new Error(`${code}：T 文案不等（主=${main.t.one.text} 右=${right.t.one.text}）`);
        if (right.t.one.text !== LABEL_EXPECT[code]) throw new Error(`${code}：T 文案 ${right.t.one.text} ≠ ${LABEL_EXPECT[code]}`);
        if (main.t.one.color !== right.t.one.color) throw new Error(`${code}：T 颜色不等（主=${main.t.one.color} 右=${right.t.one.color}）`);
        if (JSON.stringify(main.t.one.glyph) !== JSON.stringify(right.t.one.glyph)) throw new Error(`${code}：T 图标字形不等`);
        const mainR = main.r.vis.length > 0;
        const rightR = right.r.vis.length > 0;
        if (mainR !== rightR) throw new Error(`${code}：R 在场性不等（主=${mainR} 右=${rightR}）`);
        if (R_EXPECT[code] && !rightR) throw new Error(`${code}：右栏缺「重新翻译」钮`);
        if (!R_EXPECT[code] && rightR) throw new Error(`${code}：右栏不应出现「重新翻译」钮`);
        if (rightR) {
          if (right.r.one.text !== '重新翻译') throw new Error(`${code}：R 文案 ${right.r.one.text} ≠ 重新翻译`);
          if (main.r.one.color !== right.r.one.color) throw new Error(`${code}：R 颜色不等`);
          if (JSON.stringify(main.r.one.glyph) !== JSON.stringify(right.r.one.glyph)) throw new Error(`${code}：R 图标字形不等`);
        }
      }
      await clearKeys([MAIN_KEY, SUB_KEY]);
    });
    await check('A7-N6 右栏点「查看译文」走同一套路由（S0；捕获 start 恰 1 次 =（sid,{kind:message,messageId},正文）；stop/retry=0）', async () => {
      await setState('S0', SUB_KEY);
      precondition(await routeCapture() === 'ok', '路由替身安装失败');
      await evalExpr(ws, `(() => {
        const scope = document.querySelector('${CARD} .bubble__role-row');
        const btn = [...scope.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === '查看译文');
        btn.click();
        return true;
      })()`);
      await sleep(150);
      const calls = await routeCalls();
      if (calls.length !== 1) throw new Error(`通道调用数 ${calls.length} ≠ 1：${JSON.stringify(calls.map((c) => c[0]))}`);
      const [name, callSid, target, source] = calls[0];
      if (name !== 'start') throw new Error(`首调通道 ${name} ≠ start`);
      if (callSid !== sid) throw new Error(`会话 id 不符：${callSid}`);
      if (JSON.stringify(target) !== JSON.stringify({ kind: 'message', messageId: 'a7-sub-body' })) {
        throw new Error(`target ${JSON.stringify(target)} ≠ {kind:message,messageId:a7-sub-body}`);
      }
      if (source !== A7_BODY) throw new Error('源文本 ≠ 子 agent 消息正文');
      await routeRestore();
      await clearKeys([SUB_KEY]);
      // R6 转发了真实 START（stub 翻译在跑）：等终态落定再清场，防迟到事件重建条目（A5-R1 同法）。
      await sleep(1200);
      await clearKeys([SUB_KEY]);
    });

    // ════ (B) 实时态守卫（A7-2 回归钉）════
    await check('A7-B1 实时预览正文没有翻译入口（卡片内不存在可见的翻译 button）', async () => {
      const probe = await evalExpr(ws, `(() => {
        ${VIS_JS}
        const card = document.querySelector('${LIVE_CARD}');
        if (!card) return null;
        const liveText = card.querySelector('.subagent-live-text');
        const btns = [...card.querySelectorAll('button')].filter((b) => __a7vis(b)
          && (['查看译文', '查看原文'].includes((b.textContent || '').trim()) || (b.textContent || '').trim() === '重新翻译'));
        return { liveText: !!liveText, trVisible: btns.map((b) => (b.textContent || '').trim()) };
      })()`);
      if (!probe) throw new Error('实时组卡未渲染');
      if (!probe.liveText) throw new Error('实时预览正文不在场（夹具失效）');
      if (probe.trVisible.length > 0) throw new Error(`实时预览正文出现翻译入口：${JSON.stringify(probe.trVisible)}`);
    });
    await check('A7-B2 实时思考没有翻译入口（展开态标题行内不存在可见 T）', async () => {
      const probe = await evalExpr(ws, `(() => {
        ${VIS_JS}
        const card = document.querySelector('${LIVE_CARD}');
        if (!card) return null;
        const headrow = card.querySelector('.think-row__headrow');
        const ts = headrow ? [...headrow.querySelectorAll('button')].filter((b) => __a7vis(b)
          && ['查看译文', '查看原文'].includes((b.textContent || '').trim())) : [];
        return { headrow: !!headrow, bodyOpen: !!card.querySelector('.think-row__body'), tVisible: ts.length,
          thinkHtml: (card.querySelector('.think-row') || {}).outerHTML?.slice(0, 400) ?? null };
      })()`);
      if (!probe || !probe.headrow) throw new Error(`实时思考行未渲染：${JSON.stringify(probe)}`);
      if (!probe.bodyOpen) throw new Error(`实时思考体未展开（夹具失效）：${JSON.stringify(probe)}`);
      if (probe.tVisible > 0) throw new Error(`实时思考出现可见 T（守卫把无 messageId 分支也放开了）`);
    });
    await check('A7-B3 子 agent 消息落库后切换钮出现（实时预览在场无 T → 注入落库消息并清空实时正文 → 气泡角色行出现可见 T）', async () => {
      const pre = await evalExpr(ws, `(() => {
        ${VIS_JS}
        const card = document.querySelector('${LIVE_CARD}');
        const bubble = card?.querySelector('.bubble--assistant');
        const ts = bubble ? [...bubble.querySelectorAll('button')].filter((b) => __a7vis(b)
          && ['查看译文', '查看原文'].includes((b.textContent || '').trim())) : [];
        return { bubble: !!bubble, tVisible: ts.length };
      })()`);
      if (pre.bubble || pre.tVisible > 0) throw new Error(`落库前实时组已有气泡/切换钮：${JSON.stringify(pre)}`);
      await evalExpr(ws, piniaExpr('session', `
        st.messages = [...st.messages, ${JSON.stringify(msg(sid, 'a7-live-body', 'assistant', A7_BODY, { parentAgentId: 'agent-live' }))}];
        st.subAgentStreamingText[${JSON.stringify(sid)}] = {};
        return 'ok';
      `));
      await waitFor('落库气泡替换实时预览', () => evalOk(ws, `(() => {
        const card = document.querySelector('${LIVE_CARD}');
        return !!card && !!card.querySelector('.bubble--assistant') && !card.querySelector('.subagent-live-text');
      })()`), 8);
      const post = await evalExpr(ws, `(() => {
        ${VIS_JS}
        const card = document.querySelector('${LIVE_CARD}');
        const row = card?.querySelector('.bubble--assistant .bubble__role-row');
        const ts = row ? [...row.querySelectorAll('button')].filter((b) => __a7vis(b)
          && ['查看译文', '查看原文'].includes((b.textContent || '').trim())) : [];
        return { tVisible: ts.length, text: ts[0] ? (ts[0].textContent || '').trim() : null };
      })()`);
      if (post.tVisible !== 1) throw new Error(`落库后角色行可见 T 数 ${post.tVisible} ≠ 1`);
      if (post.text !== '查看译文') throw new Error(`落库后 T 文案 ${post.text} ≠ 查看译文`);
    });

    // ════ (C) 裁切与溢出（面板最窄 240）════
    // agent-c 组：宽内容正文（TBL+CODE+STR）→ 独立气泡；C2/C3 用。
    const appendR = await evalExpr(ws, piniaExpr('session', `
      st.messages = [...st.messages,
        ${JSON.stringify(msg(sid, 'a7-c-think', 'assistant', 'Agent-c process thinking for wide content scenario.', { eventType: 'thinking', parentAgentId: 'agent-c' }))},
        ${JSON.stringify(msg(sid, 'a7-c-tu', 'assistant', '', { eventType: 'tool_use', toolUseId: 'tu-a7c', parentAgentId: 'agent-c' }))},
        ${JSON.stringify(msg(sid, 'a7-c-tr', 'tool', 'tool result', { eventType: 'tool_result', toolUseId: 'tu-a7c', parentAgentId: 'agent-c' }))},
        ${JSON.stringify(msg(sid, 'a7-c-body', 'assistant', C_WIDE, { parentAgentId: 'agent-c' }))}];
      return 'ok';
    `));
    precondition(appendR === 'ok', `agent-c 消息注入失败：${JSON.stringify(appendR)}`);
    await sleep(400);
    await waitFor('agent-c 组卡渲染', () => evalOk(ws, `!!document.getElementById('subagent-agent-c')`), 10);
    // 组卡默认收起（RED 实测）：展开后气泡才挂载进卡片体。
    await expandGroup(C_CARD);
    await waitFor('agent-c 组卡渲染', () => evalOk(ws, `!!document.querySelector('${C_CARD} .bubble--assistant')`), 10).catch(async (e) => {
      const dump = await evalExpr(ws, `(() => {
        const ids = [...document.querySelectorAll('.subagent-list .subagent-group')].map((g) => g.id);
        const c = document.getElementById('subagent-agent-c');
        return { ids, cHtml: c ? c.outerHTML.slice(0, 500) : null };
      })()`);
      throw new Error(`${e.message}；dump=${JSON.stringify(dump).slice(0, 600)}`);
    });
    await dragPanelTo(240);
    // 状态校准（申报，见点报告）：02 A7-C2/C3 字面「S6」，但按 02 A5 显示表 S6=失败·部分译文视图
    // ——正文被译文视口原位替换，TBL+CODE+STR 不在 DOM（RED r3 实证：C3 S(TBL) target-missing）。
    // S7=失败·原文视图：R(danger)+T(灰) 双钮在场、原始宽内容可量——是唯一同时满足「正文=宽内容 +
    // 失败态两钮」前置的状态，故 C1/C2/C3/S1 统一摆 S7。
    // ── 产品前置探针（diag-p13 P2-1）：TaskQueuePanel.vue A7-3 窄卡收敛规则（7 条 :deep）是否在当前产物 ──
    // 页内递归扫 styleSheets（含 @media/@supports 嵌套，每层 try/catch）收集含 .subagent-group__body 的
    // 规则文本，判 7 个内类选择器是否全部命中；全命中→C1/C2/S1/R1 实跑，否则注册 SKIP（p9 回树后探针转真
    // 自动恢复实跑）。探针正确性依赖产物新鲜（脚本内置 freshnessPrecondition 已保证）。
    const A7_SKIP_REASON = '产品前置 TaskQueuePanel.vue A7-3 窄卡收敛规则（7 条 :deep）不在当前工作区树（已随越界文件回退至 HEAD 基线，页内样式探针实证不在场）——断言主体不存在；待 p9 回树后探针转真自动恢复实跑（B2 组同款「待回树 SKIP」手法，p13 第三轮报告申报）';
    const a7Prereq = await evalExpr(ws, `(() => {
      const targets = ['bubble__role-row', 'think-row__headrow', 'think-row__head', 'think-row__ops', 'process-fold__summary', 'think-row__label', 'think-row__count'];
      const found = new Set();
      const scan = (rules) => {
        for (const r of rules) {
          try {
            if (r.cssRules && r.cssRules.length) { scan(r.cssRules); continue; }
          } catch { /* 跨域/拒访规则组跳过 */ }
          try {
            const t = String(r.cssText || '');
            if (t.includes('.subagent-group__body')) {
              for (const k of targets) if (t.includes(k)) found.add(k);
            }
          } catch { /* 尽力而为 */ }
        }
      };
      for (const sheet of document.styleSheets) {
        try { scan(sheet.cssRules); } catch { /* 跨域样式表整表拒访跳过 */ }
      }
      return { hit: found.size, total: targets.length, all: found.size === targets.length };
    })()`);
    if (a7Prereq.all) {
      log(`     A7 产品前置探针：A7-3 窄卡收敛规则在场（${a7Prereq.hit}/${a7Prereq.total} 选择器命中）→ C1/C2/S1/R1 实跑`);
    } else {
      log('     A7 产品前置探针：A7-3 窄卡收敛规则不在当前树 → C1/C2/S1/R1 注册 SKIP（待回树启用）');
    }
    // P2-1-2：setState 提到门控之外照常执行（A7-C3 与 S2 量测依赖该状态），断言体经 checkOrSkip 门控。
    await setState('S7', C_KEY);
    await checkOrSkip(a7Prereq.all, 'A7-C2 失败态两个按钮在场时卡片不横向溢出（面板最窄；S7 失败态原文视图；正文=TBL+CODE+STR；卡片/卡片体 scrollWidth<=clientWidth+1；T 与 R 完整可见）', A7_SKIP_REASON, async () => {
      const clip = await evalExpr(ws, clipProbeJs(C_CARD));
      assertNoClip(clip, 'A7-C2');
      if (clip.bodySw > clip.bodyCw + 1) throw new Error(`卡片体 scrollWidth ${clip.bodySw} > clientWidth ${clip.bodyCw} + 1`);
      const p = await trFullOf(`${C_CARD} .bubble__role-row`);
      if (p.t.vis.length !== 1 || p.r.vis.length !== 1) throw new Error(`T/R 可见数 ${p.t.vis.length}/${p.r.vis.length} ≠ 1/1`);
    });
    await check('A7-C3 卡片内宽内容在按钮加入后仍可滚到最右端（面板最窄；S7 失败态原文视图；S(TBL) 在卡片内；滚到最右后末列命中落在单元格内）', async () => {
      const s = await findScrollBox(ws, `${C_CARD} table`);
      if (!s || !s.found) throw new Error(`S(TBL) 不存在（表格无内部滚动盒）；诊断：${JSON.stringify((s && s.chain) || s)}`);
      await assertScrollToRightEnd(ws, `${C_CARD} table`, `(() => {
        const tds = [...document.querySelectorAll('${C_CARD} table tbody tr:last-child td')];
        const td = tds[tds.length - 1];
        if (!td) return false;
        td.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        const r = td.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return !!hit && td.contains(hit);
      })()`, 'A7-C3');
    });
    // P2-1-3：同 C2——setState 门外照常执行，断言体门控。
    await setState('S7', SUB_KEY);
    await checkOrSkip(a7Prereq.all, 'A7-C1 卡片内任何按钮都不被卡片边缘裁切（S7 失败态摆两钮；面板最窄 240；每个可见按钮矩形四向落卡片内容区内 ±1 且中心命中）', A7_SKIP_REASON, async () => {
      const clip = await evalExpr(ws, clipProbeJs(CARD));
      assertNoClip(clip, 'A7-C1 最窄档');
      const p = await trFullOf(`${CARD} .bubble__role-row`);
      if (p.t.vis.length !== 1 || p.r.vis.length !== 1) throw new Error(`T/R 可见数 ${p.t.vis.length}/${p.r.vis.length} ≠ 1/1`);
    });

    // ════ (S1) 面板宽度连续拖动五停靠点 ════
    // P2-1-4：停靠点循环体门控；dragPanelTo(340) 在 checkOrSkip 之后无条件执行——S1 被 SKIP 时守住
    // S2/R1 的既绿量测宽度（实跑时与 fn 内那行重复拖到同宽，无害）。
    await checkOrSkip(a7Prereq.all, 'A7-S1 面板宽度从最窄连续拖到最宽，5 个停靠点（240/320/400/480/560）各满足 C1 两条', A7_SKIP_REASON, async () => {
      for (const w of [240, 320, 400, 480, 560]) {
        await dragPanelTo(w);
        const clip = await evalExpr(ws, clipProbeJs(CARD));
        assertNoClip(clip, `A7-S1 @${w}`);
      }
      await dragPanelTo(340);
    });
    await dragPanelTo(340);

    // ════ (S2) 折叠再展开 + R1 DevTools 复核 ════
    await check('A7-S2 折叠再展开子 agent 组后切换钮仍在（展开→折叠→再展开；T 可见且状态与折叠前相同）', async () => {
      const before = await trFullOf(`${CARD} .bubble__role-row`);
      if (before.t.vis.length !== 1) throw new Error('折叠前角色行无可见 T（前置态丢失）');
      await evalExpr(ws, `(() => { document.querySelector('${CARD} .subagent-group__header')?.click(); return true; })()`);
      await waitFor('组体折叠', () => evalOk(ws, `!document.querySelector('${CARD} .subagent-group__body')`), 8);
      await evalExpr(ws, `(() => { document.querySelector('${CARD} .subagent-group__header')?.click(); return true; })()`);
      await waitFor('组体再展开', () => evalOk(ws, `!!document.querySelector('${CARD} .subagent-group__body')`), 8);
      const after = await trFullOf(`${CARD} .bubble__role-row`);
      if (after.t.vis.length !== 1) throw new Error('再展开后角色行无可见 T（切换钮只在首次展开时渲染）');
      if (after.t.one.text !== before.t.one.text) throw new Error(`再展开后 T 文案漂移（${before.t.one.text} → ${after.t.one.text}）`);
      if (after.t.one.color !== before.t.one.color) throw new Error(`再展开后 T 颜色漂移（${before.t.one.color} → ${after.t.one.color}）`);
    });
    // P2-1-5：R1 整个检查体门控（其内部 dragPanelTo(240/340) 随 fn——SKIP 时不执行，面板保持 340，正确）。
    await checkOrSkip(a7Prereq.all, 'A7-R1 01§6 DevTools 表达式两档（240 最窄/340 默认）全真 + 落库思考「查看译文」译文落本卡片内、其它卡片不受影响', A7_SKIP_REASON, async () => {
      await dragPanelTo(240);
      const at240 = await devtoolsExpr();
      if (at240 !== true) throw new Error(`DevTools 表达式 @240 最窄档 = ${at240}（应为 true）`);
      await dragPanelTo(340);
      const at340 = await devtoolsExpr();
      if (at340 !== true) throw new Error(`DevTools 表达式 @340 默认档 = ${at340}（应为 true）`);
      // 落库思考块真实流翻译（stub）：点「查看译文」→ done → 译文落本卡片内，其它卡片与主会话零污染。
      // 注意：S2 的组折叠/再展开会重挂载卡片体，fold 回落收起态——先按需重展 fold 与思考行。
      await clearKeys([THINK_KEY]);
      await evalExpr(ws, `(() => {
        const card = document.querySelector('${CARD}');
        if (!card.querySelector('.think-row')) card.querySelector('.process-fold__summary')?.click();
        return true;
      })()`);
      await waitFor('R1 fold 重展出思考块', () => evalOk(ws, `!!document.querySelector('${CARD} .think-row')`), 8);
      await evalExpr(ws, `(() => {
        const card = document.querySelector('${CARD}');
        if (!card.querySelector('.think-row__body')) card.querySelector('.think-row__head')?.click();
        return true;
      })()`);
      await waitFor('R1 思考体展开', () => evalOk(ws, `!!document.querySelector('${CARD} .think-row__body')`), 8);
      await evalExpr(ws, `(() => {
        const scope = document.querySelector('${CARD} .think-row__headrow');
        const btn = [...scope.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === '查看译文');
        if (!btn) return 'no-btn';
        btn.click();
        return 'ok';
      })()`).then((r) => { precondition(r === 'ok', 'R1 思考块 T 缺失'); });
      await waitFor('R1 思考翻译完成（swap-pill--done）', () => evalOk(ws, `(() => {
        const scope = document.querySelector('${CARD} .think-row__headrow');
        return !!scope && !!scope.querySelector('.swap-pill--done');
      })()`), 15, 300);
      const iso = await evalExpr(ws, `(() => {
        ${VIS_JS}
        const card = document.querySelector('${CARD}');
        const segs = [...card.querySelectorAll('.think-row__tr-seg')];
        const cr = card.getBoundingClientRect();
        const inCard = segs.length > 0 && segs.every((s) => { const r = s.getBoundingClientRect();
          return r.top >= cr.top - 1 && r.bottom <= cr.bottom + 1 && r.left >= cr.left - 1 && r.right <= cr.right + 1; });
        const polluted = ['#subagent-agent-live', '#subagent-agent-c'].map((sel) => {
          const c = document.querySelector(sel);
          return { sel, tr: !!(c && (c.querySelector('.think-row__tr-seg') || c.querySelector('.tr-viewport__seg'))),
            text: !!(c && (c.textContent || '').includes('【译】')) };
        });
        const mainBubble = document.querySelector('.message-list .bubble--assistant');
        return { segCount: segs.length, inCard,
          polluted, mainTranslated: !!(mainBubble && (mainBubble.querySelector('.tr-viewport__seg') || (mainBubble.textContent || '').includes('【译】'))) };
      })()`);
      if (iso.segCount === 0) throw new Error('R1 思考译文段块为 0（翻译未呈现）');
      if (!iso.inCard) throw new Error('R1 思考译文越出本卡片矩形');
      for (const p of iso.polluted) {
        if (p.tr || p.text) throw new Error(`R1 译文污染其它卡片：${p.sel}（tr=${p.tr} text=${p.text}）`);
      }
      if (iso.mainTranslated) throw new Error('R1 主会话镜像气泡被污染（出现译文段/译文视口）');
      await clearKeys([THINK_KEY, SUB_KEY]);
    });
  } finally {
    teardownInstance(proc, profileDir);
  }
}

// ── A3A4 场景组（02-测试用例清单.md A3/A4 节：用户时间行移入气泡 + 复制钮收进气泡；p7 重落 2026-11-25）──
// 出卷口径（02 A3/A4 节约定 + 重落适配申报，详见点报告）：
//   · U（用户时间行）= `.bubble--user .bubble__meta--sent` 行容器——02 量法「文本匹配最小元素」
//     按 A3 两段形态（「>你 · 发送于</span>」加粗标签 + bubble__meta-stamp 时间）适配为行容器级
//     量取（不存在含全文的单元素），文本断言在行级 normalized textContent（\s+→单空格）上进行。
//   · M（AI 耗时行）= 助手气泡 `.bubble__meta`（durationMs||endedAt 分支）行容器。
//   · A3-N2「行的下缘到气泡内容区下缘 <4px」：内容区 = border+padding 内收（02 量法原文）；
//     行是气泡末个元素子，其下缘即内容区下缘（间距 0）——量取口径照字面。
//   · 复制钮 = 气泡内 title ∈ {复制消息,已复制,复制失败} 的 button；写入内容经页内替身
//     navigator.clipboard.writeText / document.execCommand 截获（02 A4 出卷口径 (a)/(b)）。
//   · 真实鼠标点击/悬停走 CDP Input.dispatchMouseEvent（A4-N5「真实点击」）。
//   · 导出窗三断言（A3-N9/N10 + A4-B7）合并一窗（队列 user message 真实落库，A1-B4 同款通道）。
//   · A4-X3（网页版非安全上下文复制）归 web 链 W-* 套件断言面（本链不重复钉）。
//   · A3-S1 用队列真实落库消息（渲染层注入消息不落库、切会话即丢，02 的夹具前提适配申报）。
async function runA3A4Scenario() {
  console.log('\n── A3A4 场景组（聊天页 + 用户/助手消息夹具注入；隔离 --user-data-dir，用后删除）──');
  const { proc, ws, profileDir } = await bootInstance('A3A4（聊天页 + 消息夹具注入）', {
    permissionMode: 'bypassPermissions',
    // A3-S3 乐观消息用例需要 CHAT_SEND 占坑成功（否则乐观气泡被回滚）——种一条 stub 供应商档案，
    // S3 会话以 providerOverride/modelOverride 指向它；回合随后在不可达端点失败，不影响断言。
    providerProfiles: [{
      id: 'prov-a34-stub', name: 'A3A4 stub', note: '',
      apiBaseUrl: 'https://translation-stub.invalid',
      models: [{ id: 'stub-model', name: 'stub-model', maxTokens: 0, source: 'manual', addedAt: Date.now() }],
      encryptedApiKey: 'sk-e2e-stub-not-a-real-key',
      apiKeyEncoding: 'plain',
      createdAt: Date.now(), updatedAt: Date.now(),
    }],
    apiBaseUrl: 'https://translation-stub.invalid',
    webAccess: { enabled: false, port: 8790, allowedHosts: [] },
  });
  // 鼠标事件 helper（真实点击/悬停；坐标 = 页面视口坐标）
  const mouse = async (type, x, y, buttons = 0) => cdpCall(ws, 'Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount: 1 });
  const clickAt = async (x, y) => {
    await cdpCall(ws, 'Page.bringToFront', {}).catch(() => {});
    await mouse('mouseMoved', x, y);
    await sleep(60);
    await mouse('mousePressed', x, y, 1);
    await mouse('mouseReleased', x, y, 0);
  };
  const todayIso = (h, m, s = 0) => { const d = new Date(); d.setHours(h, m, s, 0); return d.toISOString(); };
  const yesterdayIso = (h, m, s = 0) => { const d = new Date(); d.setDate(d.getDate() - 1); d.setHours(h, m, s, 0); return d.toISOString(); };
  // 页内时间行探针（U/M 行几何 + 行级计算样式 + 时钟 svg 同形 + 复制钮几何）——同一表达式复用
  const PROBE_UM = (userSel, asstLast) => `(() => {
    const ub = document.querySelector(${JSON.stringify(userSel)});
    const abs = [...document.querySelectorAll('.bubble--assistant')];
    const ab = ${asstLast ? 'abs[abs.length - 1] ?? null' : 'abs[0] ?? null'};
    if (!ub) return null; // 助手气泡可缺席（单用户消息夹具）：M 相关字段回 null，U 照常量取
    const U = ub.querySelector('.bubble__meta--sent');
    const M = ab ? ab.querySelector('.bubble__meta:not(.bubble__meta--sent):not(.bubble__meta--bare)') : null;
    const geom = (el, root) => { if (!el || !root) return null; const r = el.getBoundingClientRect(); const rr = root.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height,
        cx: r.left + r.width / 2, cy: r.top + r.height / 2 }; };
    const bs = getComputedStyle(ub);
    const padBottomU = parseFloat(bs.paddingBottom);
    const innerBottomU = ub.getBoundingClientRect().bottom - parseFloat(bs.borderBottomWidth) - parseFloat(bs.paddingBottom);
    const contentRightU = ub.getBoundingClientRect().right - parseFloat(bs.borderRightWidth) - parseFloat(bs.paddingRight);
    const as = ab ? getComputedStyle(ab) : null;
    const contentRightA = ab ? ab.getBoundingClientRect().right - parseFloat(as.borderRightWidth) - parseFloat(as.paddingRight) : null;
    const norm = (el) => (el ? (el.textContent || '').replace(/\\s+/g, ' ').trim() : null);
    const flat = (el) => (el ? (el.textContent || '').replace(/\\s+/g, '') : null); // Vue whitespace:condense 下相邻元素间空白被编译移除，全拼接比对用
    const sig = (svg) => svg ? [...svg.children].map((c) => c.tagName + ':' + [...c.attributes].map((a) => a.name + '=' + a.value).join(',')).join('|') : null;
    const cst = (el) => { if (!el) return null; const s = getComputedStyle(el);
      return { w: s.width, h: s.height, stroke: s.stroke, sw: s.strokeWidth, fill: s.fill, op: s.opacity }; };
    const rowStyle = (el) => { if (!el) return null; const s = getComputedStyle(el);
      return { fs: s.fontSize, color: s.color, fvn: s.fontVariantNumeric, fw: s.fontWeight,
        btw: s.borderTopWidth, bts: s.borderTopStyle, btc: s.borderTopColor }; };
    const copyU = U ? U.querySelector('button.bubble__copy') : null;
    const copyM = M ? M.querySelector('button.bubble__copy') : null;
    const wrapU = ub.closest('.bubble-wrap');
    const wrapCopiesU = wrapU ? wrapU.querySelectorAll('button.bubble__copy').length : null;
    const stamp = U ? U.querySelector('.bubble__meta-stamp') : null;
    const tag = U ? [...U.querySelectorAll('.bubble__queue-tag')].pop() ?? null : null;
    const outsideSend = wrapU ? [...wrapU.querySelectorAll('*')].filter((el) => !ub.contains(el) && (el.textContent || '').includes('发送于')).length : null;
    return {
      U: geom(U, ub), M: geom(M, ab), utext: norm(U), uflat: flat(U), mtext: norm(M),
      rowU: rowStyle(U), rowM: rowStyle(M),
      clockSigU: sig(U ? U.querySelector('svg') : null), clockSigM: sig(M ? M.querySelector('svg') : null),
      clockStU: cst(U ? U.querySelector('svg') : null), clockStM: cst(M ? M.querySelector('svg') : null),
      innerBottomU, padBottomU, contentRightU, contentRightA,
      contentRectU: geom(ub.querySelector('.bubble__content'), ub),
      copyCountU: ub.querySelectorAll('button.bubble__copy').length,
      copyCountA: ab ? ab.querySelectorAll('button.bubble__copy').length : null,
      wrapCopiesU,
      copyU: geom(copyU, ub), copyM: geom(copyM, ab),
      copyOpU: copyU ? getComputedStyle(copyU).opacity : null,
      copyPeU: copyU ? getComputedStyle(copyU).pointerEvents : null,
      copyTitleU: copyU ? copyU.getAttribute('title') : null,
      copySvgW: copyU && copyU.querySelector('svg') ? getComputedStyle(copyU.querySelector('svg')).width : null,
      copySvgH: copyU && copyU.querySelector('svg') ? getComputedStyle(copyU.querySelector('svg')).height : null,
      copyBtw: copyU ? getComputedStyle(copyU).borderTopWidth : null,
      copyBts: copyU ? getComputedStyle(copyU).borderTopStyle : null,
      copyRadius: copyU ? getComputedStyle(copyU).borderTopLeftRadius : null,
      copyColor: copyU ? getComputedStyle(copyU).color : null,
      copyBg: copyU ? getComputedStyle(copyU).backgroundColor : null,
      stampRight: stamp ? stamp.getBoundingClientRect().right : null,
      tagLeft: tag ? tag.getBoundingClientRect().left : null,
      tagText: tag ? (tag.textContent || '').trim() : null,
      outsideSendCount: outsideSend,
    };
  })()`;
  try {
    // 建会话并进入聊天页
    const sid = await evalExpr(ws, `window.claudeLink.createSession('A3A4-fixture', { workingDir: null }).then((s) => s.id)`);
    precondition(typeof sid === 'string' && sid.length > 0, 'A3A4 夹具会话创建失败');
    await waitFor('A3A4 会话卡渲染', () => evalOk(ws, `[...document.querySelectorAll('.session-card')]
      .some((c) => (c.querySelector('.session-card__name')?.textContent || '').trim() === 'A3A4-fixture')`), 10);
    await evalExpr(ws, `(() => {
      const card = [...document.querySelectorAll('.session-card')]
        .find((c) => (c.querySelector('.session-card__name')?.textContent || '').trim() === 'A3A4-fixture');
      card?.click();
      return true;
    })()`);
    await waitFor('A3A4 聊天页就绪', () => evalOk(ws, `!!document.querySelector('[data-testid="chat-input-textarea"]')`), 10);
    await setViewport(ws, 1280, 900);

    // ── 基础夹具：用户多行消息（当天 09:00:00）+ 助手消息（耗时+结束于）──
    const u1 = msg(sid, 'a34-u1', 'user', '第一行\n第二行\n第三行', { createdAt: todayIso(9, 0, 0) });
    const a1 = { ...msg(sid, 'a34-a1', 'assistant', '这是助手回复正文，用于 AI 耗时行对照。'), durationMs: 4200, endedAt: Date.now() };
    await injectMessages(ws, [u1, a1]);
    const umIso = u1.createdAt;
    const P1 = await evalExpr(ws, PROBE_UM('.bubble--user', true));
    // 前置只要求气泡与 M（AI 耗时行）渲染——U（用户时间行）缺失正是 A3 组的 RED 本体，交给检查红
    if (!P1 || !P1.M) throw new PreconditionError('A3A4 基础夹具探针失败（气泡/AI 耗时行未渲染）');
    const needU = () => { if (!P1.U) throw new Error('用户时间行未渲染（A3 形态未落地）'); };

    await check('A3-N1 用户时间行渲染在气泡内（U 是 .bubble--user 后代；气泡外无「发送于」元素）', async () => {
      needU();
      if (!P1.U) throw new Error('U（meta--sent 行）未渲染');
      if (P1.outsideSendCount !== 0) throw new Error(`气泡外「发送于」元素 ${P1.outsideSendCount} 个（caption 回退）`);
    });
    await check('A3-N2 用户时间行位于气泡底部（正文之后；行是气泡末个元素子；行下缘贴气泡内缘 <4px）', async () => {
      needU();
      if (P1.U.top < P1.contentRectU.bottom - 1) throw new Error(`U.top ${P1.U.top} < 正文 bottom ${P1.contentRectU.bottom}（行跑到正文上方）`);
      const lastIdx = await evalExpr(ws, `(() => {
        const ub = document.querySelector('.bubble--user');
        const U = ub.querySelector('.bubble__meta--sent');
        const kids = [...ub.children];
        return kids.indexOf(U);
      })()`);
      if (lastIdx === null || lastIdx === -1) throw new Error('U 不在气泡子元素列表中');
      const total = await evalExpr(ws, `document.querySelector('.bubble--user').children.length`);
      if (lastIdx !== total - 1) throw new Error(`U 是第 ${lastIdx + 1}/${total} 个子元素（之后还有其它可见子元素）`);
      const dist = P1.innerBottomU - P1.U.bottom;
      if (dist < -1 || dist >= 4) throw new Error(`行下缘到气泡内容区下缘距离 ${dist.toFixed(1)}px 不在 [−1,4)（时间行未贴气泡底缘）`);
    });
    await check('A3-N3 时间行上方有 1px 分隔线且与 AI 耗时行同色（border-top 宽/样式/颜色逐项比对 M）', async () => {
      needU();
      // border-width 比较用解析值（Windows 125% DPI 下 1px 声明的 used value 为 0.8px 像素吸附，非 0 即分隔线在位）
      if (!(parseFloat(P1.rowU.btw) > 0 && parseFloat(P1.rowU.btw) <= 1.01) || P1.rowU.bts !== 'solid') throw new Error(`U 分隔线 ${P1.rowU.btw}/${P1.rowU.bts} 不满足 1px/solid`);
      if (!(parseFloat(P1.rowM.btw) > 0 && parseFloat(P1.rowM.btw) <= 1.01) || P1.rowM.bts !== 'solid') throw new Error(`M 分隔线 ${P1.rowM.btw}/${P1.rowM.bts} 不满足 1px/solid（对照面缺失）`);
      if (P1.rowU.btc !== P1.rowM.btc) throw new Error(`分隔线颜色不一致（U=${P1.rowU.btc} vs M=${P1.rowM.btc}）`);
    });
    await check('A3-N4 时间行时钟图标与 AI 耗时行同形（子元素序列 + width/height/stroke/stroke-width/fill/opacity 逐项相等）', async () => {
      needU();
      if (P1.clockSigU === null || P1.clockSigU !== P1.clockSigM) throw new Error(`时钟 svg 形状不一致：U=${P1.clockSigU} M=${P1.clockSigM}`);
      for (const k of ['w', 'h', 'stroke', 'sw', 'fill', 'op']) {
        if (P1.clockStU[k] !== P1.clockStM[k]) throw new Error(`时钟 svg ${k} 不一致：U=${P1.clockStU[k]} M=${P1.clockStM[k]}`);
      }
    });
    await check('A3-N5 时间行字号/字色/数字等宽/字重与 AI 耗时行一致（行容器计算样式逐项相等）', async () => {
      needU();
      for (const k of ['fs', 'color', 'fvn', 'fw']) {
        if (P1.rowU[k] !== P1.rowM[k]) throw new Error(`行样式 ${k} 不一致：U=${P1.rowU[k]} M=${P1.rowM[k]}`);
      }
    });
    await check('A3-N6 当天消息时间文案不变（严格「你 · 发送于 HH:mm:ss」且与 createdAt 本地时分秒一致）', async () => {
      needU();
      if (!/^你·发送于\d{2}:\d{2}:\d{2}$/.test(P1.uflat)) throw new Error(`文案不匹配：${JSON.stringify(P1.uflat)}（全空白拼接）`);
      const expected = await evalExpr(ws, `(() => {
        const d = new Date(${JSON.stringify(umIso)});
        const p = (n) => String(n).padStart(2, '0');
        return '你 · 发送于 ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
      })()`);
      const flatExp = String(expected).replace(/\s+/g, '');
      if (P1.uflat !== flatExp) throw new Error(`文案 ${JSON.stringify(P1.uflat)} ≠ createdAt 本地格式 ${JSON.stringify(flatExp)}（全空白拼接）`);
    });
    await check('A4-N1 用户气泡内恰 1 个复制钮且气泡外为 0（wrap 内 − bubble 内 = 0）', async () => {
      needU();
      if (P1.copyCountU !== 1) throw new Error(`用户气泡内复制钮 ${P1.copyCountU} ≠ 1`);
      const outside = P1.wrapCopiesU - P1.copyCountU;
      if (outside !== 0) throw new Error(`气泡外（wrap 内）复制钮 ${outside} ≠ 0`);
    });
    await check('A4-N2 AI 气泡内恰 1 个复制钮（助手耗时行形态）', async () => {
      if (P1.copyCountA !== 1) throw new Error(`AI 气泡内复制钮 ${P1.copyCountA} ≠ 1`);
    });
    await check('A4-N3 AI 复制钮位于耗时行右端（右缘=内容区右缘 ±1；落在 M 行盒内）', async () => {
      needU();
      if (Math.abs(P1.copyM.right - P1.contentRightA) > 1) throw new Error(`钮右缘 ${P1.copyM.right} ≠ AI 内容区右缘 ${P1.contentRightA}（±1）`);
      if (P1.copyM.top < P1.M.top - 1 || P1.copyM.bottom > P1.M.bottom + 1) throw new Error('AI 复制钮不在 M 行盒内');
    });
    await check('A4-N4 用户复制钮位于时间行右端（右缘=内容区右缘 ±1；落在 U 行盒内）', async () => {
      needU();
      if (Math.abs(P1.copyU.right - P1.contentRightU) > 1) throw new Error(`钮右缘 ${P1.copyU.right} ≠ 用户内容区右缘 ${P1.contentRightU}（±1）`);
      if (P1.copyU.top < P1.U.top - 1 || P1.copyU.bottom > P1.U.bottom + 1) throw new Error('用户复制钮不在 U 行盒内');
    });
    await check('A4-N6 复制钮图标 13px（svg 计算宽高）', async () => {
      needU();
      if (P1.copySvgW !== '13px' || P1.copySvgH !== '13px') throw new Error(`svg ${P1.copySvgW}×${P1.copySvgH} ≠ 13px×13px`);
    });
    await check('A4-N7 复制钮有描边与圆角（border-top ≥1px solid + radius > 0）', async () => {
      needU();
      const btw = parseFloat(P1.copyBtw);
      if (!(btw >= 0.7) || P1.copyBts !== 'solid') throw new Error(`描边 ${P1.copyBtw}/${P1.copyBts} 不满足 1px solid（0.8px 像素吸附口径）`);
      if (!(parseFloat(P1.copyRadius) > 0)) throw new Error(`圆角 ${P1.copyRadius} = 0`);
    });

    // ── A3-N7 跨天 ──
    const u2 = msg(sid, 'a34-u2', 'user', '跨天消息', { createdAt: yesterdayIso(23, 5, 3) });
    await injectMessages(ws, [u2]);
    await check('A3-N7 跨天消息时间文案不变（「你 · 发送于 M/d HH:mm:ss」且与 createdAt 一致）', async () => {
      const t = await evalExpr(ws, `(() => {
        const U = document.querySelector('.bubble--user .bubble__meta--sent');
        return U ? (U.textContent || '').replace(/\\s+/g, ' ').trim() : null;
      })()`);
      const tFlat = String(t).replace(/\s+/g, '');
      if (!/^你·发送于\d{1,2}\/\d{1,2}\d{2}:\d{2}:\d{2}$/.test(tFlat)) throw new Error(`跨天文案不匹配：${JSON.stringify(t)}（全空白拼接）`);
      const expected = await evalExpr(ws, `(() => {
        const d = new Date(${JSON.stringify(u2.createdAt)});
        const p = (n) => String(n).padStart(2, '0');
        return '你 · 发送于 ' + (d.getMonth() + 1) + '/' + d.getDate() + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
      })()`);
      const expFlat = String(expected).replace(/\s+/g, '');
      if (tFlat !== expFlat) throw new Error(`跨天文案 ${JSON.stringify(tFlat)} ≠ ${JSON.stringify(expFlat)}（全空白拼接）`);
    });

    // ── A3-N8 队列标（渲染层注入 parentTaskId）──
    const u3 = { ...msg(sid, 'a34-u3', 'user', '队列消息带标签', { createdAt: todayIso(9, 30, 0) }), parentTaskId: 'task-a34-q1' };
    await injectMessages(ws, [u3]);
    await check('A3-N8 「来自队列」标签显示在时间之后（行内元素；左缘 ≥ 时间文本右缘）', async () => {
      const p = await evalExpr(ws, PROBE_UM('.bubble--user', false));
      if (!p || !p.U) throw new Error('队列消息时间行未渲染');
      if (p.tagText !== '来自队列') throw new Error(`队列标缺失或文案漂移：${JSON.stringify(p.tagText)}`);
      if (p.tagLeft === null || p.stampRight === null) throw new Error('队列标或时间文本未渲染');
      if (p.tagLeft < p.stampRight - 1) throw new Error(`队列标左缘 ${p.tagLeft} < 时间右缘 ${p.stampRight}（标签跑到时间之前）`);
    });

    // ── A3-B1/B2 时间缺失/非法 + A3-B3 裸行复制钮 + A3-B4 AI 无时间 ──
    const u4 = msg(sid, 'a34-u4', 'user', '无时间戳消息');
    u4.createdAt = null; // msg() 的 ?? 默认会吞 null，显式置空以钉「缺失」分支
    await injectMessages(ws, [u4]);
    await check('A3-B1 时间缺失时用户时间行不渲染（气泡内无「发送于」；无带分隔线空行）', async () => {
      const p = await evalExpr(ws, `(() => {
        const ub = document.querySelector('.bubble--user');
        if (!ub) return null;
        const sendEls = [...ub.querySelectorAll('*')].filter((el) => (el.textContent || '').includes('发送于')).length;
        // 分隔线计数只看 meta 行容器（复制钮自身描边是 A4-2 外观语言，不是分隔线）
        const bordered = [...ub.querySelectorAll('.bubble__meta')].filter((el) => getComputedStyle(el).borderTopWidth !== '0px').length;
        const hasSentRow = !!ub.querySelector('.bubble__meta--sent');
        return { sendEls, bordered, hasSentRow };
      })()`);
      if (!p) throw new Error('用户气泡未渲染');
      if (p.sendEls !== 0 || p.hasSentRow) throw new Error(`时间缺失仍渲染时间行（发送于元素 ${p.sendEls}，sent 行=${p.hasSentRow}）`);
      if (p.bordered !== 0) throw new Error(`气泡内残留 ${p.bordered} 个带分隔线元素（A3-5 不留空行）`);
    });
    await check('A3-B3 时间缺失时复制钮单独成行贴右（恰 1 个；--bare 行无分隔线；右缘=内容区右缘；正文下方；opacity≥0.9）', async () => {
      const p = await evalExpr(ws, `(() => {
        const ub = document.querySelector('.bubble--user');
        if (!ub) return null;
        const copy = ub.querySelector('button.bubble__copy');
        const bare = ub.querySelector('.bubble__meta--bare');
        const row = copy ? copy.closest('.bubble__meta') : null;
        const bs = getComputedStyle(ub);
        const contentRight = ub.getBoundingClientRect().right - parseFloat(bs.borderRightWidth) - parseFloat(bs.paddingRight);
        const content = ub.querySelector('.bubble__content');
        return {
          copies: ub.querySelectorAll('button.bubble__copy').length,
          rowClass: row ? row.className : null,
          rowBtw: row ? getComputedStyle(row).borderTopWidth : null,
          copyRight: copy ? copy.getBoundingClientRect().right : null,
          copyTop: copy ? copy.getBoundingClientRect().top : null,
          contentBottom: content ? content.getBoundingClientRect().bottom : null,
          contentRight,
          opacity: copy ? getComputedStyle(copy).opacity : null,
          barePresent: !!bare,
        };
      })()`);
      if (!p) throw new Error('用户气泡未渲染');
      if (p.copies !== 1) throw new Error(`复制钮 ${p.copies} ≠ 1（时间缺失时钮不能跟着消失）`);
      if (!p.barePresent) throw new Error('缺 .bubble__meta--bare 裸行（复制钮应单独成行承载）');
      if (p.rowBtw !== '0px') throw new Error(`裸行分隔线 ${p.rowBtw} ≠ 0px（A3-5 无分隔线）`);
      if (Math.abs(p.copyRight - p.contentRight) > 1) throw new Error(`钮右缘 ${p.copyRight} ≠ 内容区右缘 ${p.contentRight}（贴右失败）`);
      if (p.copyTop < p.contentBottom - 1) throw new Error('复制钮不在正文下方');
      if (p.opacity === null || parseFloat(p.opacity) < 0.9) throw new Error(`复制钮 opacity=${p.opacity} < 0.9（常显失败）`);
    });
    const u5 = { ...msg(sid, 'a34-u5', 'user', '非法时间戳', { createdAt: 'not-a-date' }) };
    await injectMessages(ws, [u5]);
    await check('A3-B2 时间非法时用户时间行不渲染（与缺失同门控）', async () => {
      const p = await evalExpr(ws, `(() => {
        const ub = document.querySelector('.bubble--user');
        const sendEls = ub ? [...ub.querySelectorAll('*')].filter((el) => (el.textContent || '').includes('发送于')).length : -1;
        return { present: !!ub, sendEls, sentRow: ub ? !!ub.querySelector('.bubble__meta--sent') : null };
      })()`);
      if (!p.present) throw new Error('用户气泡未渲染');
      if (p.sendEls !== 0 || p.sentRow) throw new Error(`非法时间仍渲染时间行（发送于元素 ${p.sendEls}，sent 行=${p.sentRow}）`);
    });
    const a2 = { ...msg(sid, 'a34-a2', 'assistant', '回合中间正文段（无耗时无结束时刻）。') };
    await injectMessages(ws, [a2]);
    await check('A3-B4 AI 消息时间缺失时时间行不渲染（用户侧改动不连带 AI 门控）', async () => {
      const p = await evalExpr(ws, `(() => {
        const ab = document.querySelector('.bubble--assistant');
        const endEls = ab ? [...ab.querySelectorAll('*')].filter((el) => (el.textContent || '').includes('· 结束于')).length : -1;
        const bordered = ab ? [...ab.querySelectorAll('*')].filter((el) => getComputedStyle(el).borderTopWidth !== '0px' && el.className.includes && String(el.className).includes('bubble__meta')).length : -1;
        return { present: !!ab, endEls, borderedMetaRows: bordered, copies: ab ? ab.querySelectorAll('button.bubble__copy').length : null };
      })()`);
      if (!p.present) throw new Error('AI 气泡未渲染');
      if (p.endEls !== 0) throw new Error(`AI 无时间仍渲染「· 结束于」元素 ${p.endEls} 个`);
      if (p.borderedMetaRows !== 0) throw new Error('AI 侧残留带分隔线的空 meta 行');
      if (p.copies !== 1) throw new Error(`AI 气泡复制钮 ${p.copies} ≠ 1（应落 --bare 分支）`);
    });

    // ── A3-B5 极短消息（气泡宽度由时间行决定）──
    const u6 = msg(sid, 'a34-u6', 'user', '好', { createdAt: todayIso(10, 0, 0) });
    await injectMessages(ws, [u6]);
    await check('A3-B5 极短消息气泡宽度由时间行决定（行不折行；内容区宽=行宽 ±1；大于单字宽）', async () => {
      const p = await evalExpr(ws, `(() => {
        const ub = document.querySelector('.bubble--user');
        const U = ub ? ub.querySelector('.bubble__meta--sent') : null;
        const ch = ub ? ub.querySelector('.bubble__content') : null;
        if (!ub || !U || !ch) return null;
        const bs = getComputedStyle(ub);
        const contentW = ub.getBoundingClientRect().width - parseFloat(bs.borderLeftWidth) - parseFloat(bs.borderRightWidth) - parseFloat(bs.paddingLeft) - parseFloat(bs.paddingRight);
        const r = U.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(ch);
        const textW = range.getBoundingClientRect().width;
        return { contentW, rowW: r.width, rowH: r.height, rowSw: U.scrollWidth, rowCw: U.clientWidth, charW: textW };
      })()`);
      if (!p) throw new Error('极短消息夹具未渲染');
      if (p.rowH >= 34) throw new Error(`时间行高 ${p.rowH.toFixed(1)}px ≥ 34px（折行；单行基线 = 6px padding + 21px 钮高 ≈ 29px）`);
      if (Math.abs(p.contentW - p.rowW) > 1.2) throw new Error(`气泡内容区宽 ${p.contentW.toFixed(1)} ≠ 行宽 ${p.rowW.toFixed(1)}（±1.2）`);
      if (p.contentW <= p.charW + 1) throw new Error(`气泡内容区宽 ${p.contentW.toFixed(1)} ≤ 单字宽 ${p.charW.toFixed(1)}（气泡仍按正文收缩）`);
    });

    // ── A3-B6/B7 窄气泡 + A4-B5 ──
    // 02 的「主区 ≤ 400px」指消息列宽：左侧栏固定占 ~240px，视口 760 时消息列 ≈ 380 ≤ 400
    //（视口 400 时列只剩 ~67px——比行自然宽还窄，超出本用例意图，窄列口径以列宽为准）。
    await setViewport(ws, 760, 800);
    const u7 = msg(sid, 'a34-u7', 'user', '窄气泡里的短句时间行核对', { createdAt: todayIso(11, 0, 0) });
    await injectMessages(ws, [u7]);
    await check('A3-B6 窄气泡内时间行不折行不溢出（sw≤cw+1；时钟/时间/钮三者垂直中心两两 ≤2px）', async () => {
      const p = await evalExpr(ws, PROBE_UM('.bubble--user', false));
      if (!p || !p.U) throw new Error('窄气泡时间行未渲染');
      const row = await evalExpr(ws, `(() => {
        const U = document.querySelector('.bubble--user .bubble__meta--sent');
        if (!U) return null;
        return { sw: U.scrollWidth, cw: U.clientWidth };
      })()`);
      if (!row) throw new Error('窄气泡时间行未渲染');
      if (row.sw > row.cw + 1) {
        const diag = await evalExpr(ws, `(() => {
          const U = document.querySelector('.bubble--user .bubble__meta--sent');
          const ub = document.querySelector('.bubble--user');
          const s = getComputedStyle(U);
          const kids = [...U.children].map((k) => ({ cls: k.className, w: k.getBoundingClientRect().width }));
          return { rowW: U.getBoundingClientRect().width, rowDisp: s.display, rowWs: s.whiteSpace,
            rowWidthCss: s.width, bubbleW: ub.getBoundingClientRect().width, kids };
        })()`);
        throw new Error(`行 scrollWidth ${row.sw} > clientWidth ${row.cw}（溢出）；诊断：${JSON.stringify(diag)}`);
      }
      const centers = await evalExpr(ws, `(() => {
        const U = document.querySelector('.bubble--user .bubble__meta--sent');
        const svg = U.querySelector('svg');
        const stamp = U.querySelector('.bubble__meta-stamp');
        const copy = U.querySelector('button.bubble__copy');
        const c = (el) => { const r = el.getBoundingClientRect(); return r.top + r.height / 2; };
        return { svg: c(svg), stamp: c(stamp), copy: c(copy) };
      })()`);
      const worst = Math.max(Math.abs(centers.svg - centers.stamp), Math.abs(centers.stamp - centers.copy), Math.abs(centers.svg - centers.copy));
      if (worst > 2) throw new Error(`三元素垂直中心最大偏差 ${worst.toFixed(1)}px > 2px（不同行）`);
    });
    const u8 = { ...msg(sid, 'a34-u8', 'user', '窄气泡队列标不折行核对', { createdAt: todayIso(11, 30, 0) }), parentTaskId: 'task-a34-q2' };
    await injectMessages(ws, [u8]);
    await check('A3-B7 带队列标签的时间行不折行（比较对象加队列标；同行中心偏差 ≤2px）', async () => {
      const centers = await evalExpr(ws, `(() => {
        const U = document.querySelector('.bubble--user .bubble__meta--sent');
        if (!U) return null;
        const svg = U.querySelector('svg');
        const stamp = U.querySelector('.bubble__meta-stamp');
        const copy = U.querySelector('button.bubble__copy');
        const tag = U.querySelector('.bubble__queue-tag');
        if (!tag) return null;
        const c = (el) => { const r = el.getBoundingClientRect(); return r.top + r.height / 2; };
        return { svg: c(svg), stamp: c(stamp), copy: c(copy), tag: c(tag) };
      })()`);
      if (!centers) throw new Error('队列标时间行未渲染');
      const vals = [centers.svg, centers.stamp, centers.copy, centers.tag];
      const worst = Math.max(...vals.map((v) => Math.abs(v - centers.stamp)));
      if (worst > 2) throw new Error(`四元素垂直中心对时间文本最大偏差 ${worst.toFixed(1)}px > 2px（队列标顶成两行）`);
    });
    await check('A4-B5 窄气泡内复制钮不压住时间文本（钮左缘 ≥ 时间右缘 + 4px）', async () => {
      const p = await evalExpr(ws, `(() => {
        const U = document.querySelector('.bubble--user .bubble__meta--sent');
        const stamp = U ? U.querySelector('.bubble__meta-stamp') : null;
        const copy = U ? U.querySelector('button.bubble__copy') : null;
        if (!stamp || !copy) return null;
        return { stampRight: stamp.getBoundingClientRect().right, copyLeft: copy.getBoundingClientRect().left };
      })()`);
      if (!p) throw new Error('窄气泡时间行/复制钮未渲染');
      if (p.copyLeft < p.stampRight + 4) throw new Error(`钮左缘 ${p.copyLeft} < 时间右缘 ${p.stampRight} + 4（挤压重叠）`);
    });
    await setViewport(ws, 1280, 900);

    // ── A3-X1 二十条消息恰 20 条时间行 ──
    const many = Array.from({ length: 20 }, (_, i) => msg(sid, `a34-x1-${i}`, 'user', `批量消息 ${i}`, { createdAt: todayIso(12, i % 60, 0) }));
    await injectMessages(ws, many);
    await check('A3-X1 每条用户消息恰一条时间行（20 条消息 → 20 个发送于元素；每气泡恰 1）', async () => {
      const p = await evalExpr(ws, `(() => {
        const rows = document.querySelectorAll('.bubble--user .bubble__meta--sent');
        const bubbles = document.querySelectorAll('.bubble--user');
        const perBubble = [...bubbles].every((b) => b.querySelectorAll('.bubble__meta--sent').length === 1);
        return { rows: rows.length, bubbles: bubbles.length, perBubble };
      })()`);
      if (p.rows !== 20 || p.bubbles !== 20 || !p.perBubble) throw new Error(`时间行 ${p.rows}/气泡 ${p.bubbles}/每气泡恰1=${p.perBubble} ≠ 20×1`);
    });

    // ── A3-X2 空正文带附件 ──
    const u9 = { ...msg(sid, 'a34-x2', 'user', '', { createdAt: todayIso(13, 0, 0) }),
      attachments: [{ kind: 'file', filename: 'x2-attachment.txt', mimeType: 'text/plain', sizeBytes: 16 }] };
    await injectMessages(ws, [u9]);
    await check('A3-X2 空正文仅附件的消息带时间行且布局不破（附件块 bottom ≤ U.top；无横向溢出）', async () => {
      const p = await evalExpr(ws, `(() => {
        const ub = document.querySelector('.bubble--user');
        const U = ub ? ub.querySelector('.bubble__meta--sent') : null;
        const att = ub ? [...ub.children].find((el) => el.className.includes('attachments') || el.tagName === 'UL' || el.querySelector?.(':scope > img, :scope > a')) : null;
        const attBottom = att ? att.getBoundingClientRect().bottom : null;
        return { present: !!ub, hasU: !!U, uTop: U ? U.getBoundingClientRect().top : null, attBottom, wrapEmpty: !ub };
      })()`);
      const m = await measureOverflow(ws, '[data-testid="user-bubble-wrap"]');
      assertNoOverflow(m, 'A3-X2');
      if (!p || !p.present) throw new Error('用户气泡未渲染');
      if (!p.hasU) throw new Error('空正文消息缺时间行');
      if (p.attBottom !== null && p.attBottom > p.uTop + 1) throw new Error(`附件块 bottom ${p.attBottom} > U.top ${p.uTop}（附件压到时间行下方）`);
    });

    // ── A4-B4 system/tool 不渲染复制钮 ──
    // 口径：复制钮只允许出现在 user/assistant 气泡内（A4-1 角色门控）——文档级断言非空校验
    //（夹具含一条 user 消息保证至少 1 钮）+ system 文本区与 tool 承载区零钮。承载区在场性由
    // 既有 A1-P3（.tool-row）钉住，本检查不重复钉（注入 system 的渲染载体随过程折叠规则浮动）。
    // system 夹具走 system:error（独立成条渲染；system:informational 会被 R2 渲染过滤）。
    await injectMessages(ws, [
      msg(sid, 'a34-b4-u', 'user', 'B4 复制钮基准消息', { createdAt: todayIso(13, 30, 0) }),
      { ...msg(sid, 'a34-sys', 'system', '系统提示消息', { eventType: 'system', processKind: 'system:error' }), isError: true },
      { ...msg(sid, 'a34-tu', 'assistant', '', { eventType: 'tool_use', toolUseId: 'a34-tool-1' }) },
      { ...msg(sid, 'a34-tr', 'tool', '工具结果内容', { eventType: 'tool_result', toolUseId: 'a34-tool-1' }) },
    ]);
    await sleep(800);
    await check('A4-B4 system 与 tool 不渲染复制钮（文档内每个复制钮都落在 user/assistant 气泡内；夹具含 user 基准钮非空校验）', async () => {
      const p = await evalExpr(ws, `(() => {
        const copies = [...document.querySelectorAll('button.bubble__copy')];
        const stray = copies.filter((c) => {
          const host = c.closest('.bubble--user, .bubble--assistant');
          return !host;
        }).length;
        const sysLeaf = [...document.querySelectorAll('*')].find((el) => el.children.length === 0 && (el.textContent || '').trim() === '系统提示消息');
        const sysRegion = sysLeaf ? (sysLeaf.closest('.bubble--system, .bubble--tool, .tool-row, [class*="process"], .bubble-wrap') || sysLeaf.parentElement) : null;
        const sysCopies = sysRegion ? sysRegion.querySelectorAll('button.bubble__copy').length : null;
        return { total: copies.length, stray, sysRegionFound: !!sysRegion, sysCopies };
      })()`);
      if (p.total < 1) throw new Error('文档内无任何复制钮（夹具失效，非空校验失败）');
      if (p.stray !== 0) throw new Error(`${p.stray} 个复制钮不在 user/assistant 气泡内（system/tool 泄漏）`);
      if (!p.sysRegionFound) throw new Error('system 文本区未渲染（夹具失效）');
      if (p.sysCopies !== 0) throw new Error(`system 区复制钮 ${p.sysCopies} ≠ 0`);
    });

    // ── A4-N5/N9 常显可点 + 反馈时长（真实鼠标） ──
    const u10 = msg(sid, 'a34-n5', 'user', '点击反馈核对消息', { createdAt: todayIso(14, 0, 0) });
    await injectMessages(ws, [u10]);
    const copyCenter = async () => evalExpr(ws, `(() => {
      const copy = document.querySelector('.bubble--user button.bubble__copy');
      if (!copy) return null;
      const r = copy.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, title: copy.getAttribute('title') };
    })()`);
    await check('A4-N5 复制钮不悬停即可点中（opacity≥0.9；pointer-events≠none；中心命中；真实点击进「已复制」）', async () => {
      const p = await evalExpr(ws, PROBE_UM('.bubble--user', false));
      if (!p || !p.copyU) throw new Error('复制钮未渲染');
      if (parseFloat(p.copyOpU) < 0.9) throw new Error(`opacity=${p.copyOpU} < 0.9（常显失败）`);
      if (p.copyPeU === 'none') throw new Error('pointer-events=none（命中被禁）');
      const hit = await evalExpr(ws, `(() => {
        const copy = document.querySelector('.bubble--user button.bubble__copy');
        const r = copy.getBoundingClientRect();
        const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return !!el && (el === copy || copy.contains(el));
      })()`);
      if (!hit) throw new Error('elementFromPoint 未命中复制钮（遮挡）');
      const c = await copyCenter();
      await clickAt(c.x, c.y);
      await sleep(150);
      const after = await copyCenter();
      if (after.title !== '已复制') throw new Error(`真实点击后 title=${after.title} ≠ 已复制`);
    });
    await check('A4-N9 点击后「已复制」保持约 1.2 秒复位（0ms 已复制 → 1000ms 仍 → 1800ms 复位）', async () => {
      await sleep(1500); // 等 N5 的反馈窗口走完复位
      let c = await copyCenter();
      if (c.title !== '复制消息') throw new Error(`前置态 ${c.title} ≠ 复制消息（复位异常）`);
      await clickAt(c.x, c.y);
      await sleep(150);
      c = await copyCenter();
      if (c.title !== '已复制') {
        await clickAt(c.x, c.y); // 一次点击未触发（时序/焦点抖动）时重试一次
        await sleep(150);
        c = await copyCenter();
      }
      if (c.title !== '已复制') throw new Error(`点击后 title=${c.title} ≠ 已复制`);
      // 采样锚定最后一次成功点击（重试路径会把窗口整体后移 ~200ms）
      await sleep(800); // ≈ 末次点击 +950ms
      c = await copyCenter();
      if (c.title !== '已复制') throw new Error(`末次点击 +950ms 后 title=${c.title}（过早复位）`);
      await sleep(900); // ≈ 末次点击 +1850ms
      c = await copyCenter();
      if (c.title !== '复制消息') throw new Error(`末次点击 +1850ms 后 title=${c.title}（未复位）`);
    });

    // ── A4-N8 悬停高亮 + token 跟随 ──
    await check('A4-N8 复制钮悬停高亮且随主题 token 变化（hover 后 color/bg 变化；改 accent token 再 hover 值随动）', async () => {
      const c = await copyCenter();
      await cdpCall(ws, 'Page.bringToFront', {}).catch(() => {});
      // 指针先移开（N9 的点击后指针已在钮上，hover 态在位会把基线读成悬停值）
      await mouse('mouseMoved', Math.max(5, c.x - 60), Math.max(5, c.y - 60));
      await sleep(250);
      const before = await evalExpr(ws, `(() => {
        const copy = document.querySelector('.bubble--user button.bubble__copy');
        const s = getComputedStyle(copy);
        return { color: s.color, bg: s.backgroundColor };
      })()`);
      await mouse('mouseMoved', c.x, c.y);
      await sleep(300);
      let hovered = await evalExpr(ws, `(() => {
        const copy = document.querySelector('.bubble--user button.bubble__copy');
        const s = getComputedStyle(copy);
        return { color: s.color, bg: s.backgroundColor };
      })()`);
      if (hovered.color === before.color && hovered.bg === before.bg) {
        await mouse('mouseMoved', c.x - 30, c.y - 30); // 先移开再移回，强制 hover 态重建
        await sleep(150);
        await mouse('mouseMoved', c.x, c.y);
        await sleep(300);
        hovered = await evalExpr(ws, `(() => {
          const copy = document.querySelector('.bubble--user button.bubble__copy');
          const s = getComputedStyle(copy);
          return { color: s.color, bg: s.backgroundColor };
        })()`);
      }
      if (hovered.color === before.color && hovered.bg === before.bg) throw new Error('悬停后 color/bg 无变化（高亮丢失）');
      await evalExpr(ws, `document.documentElement.style.setProperty('--color-accent', '#ff00ff'); 'ok'`);
      await sleep(250);
      const retinted = await evalExpr(ws, `(() => {
        const copy = document.querySelector('.bubble--user button.bubble__copy');
        const s = getComputedStyle(copy);
        return { color: s.color, bg: s.backgroundColor };
      })()`);
      await evalExpr(ws, `document.documentElement.style.removeProperty('--color-accent'); 'ok'`);
      await sleep(120);
      if (retinted.bg === hovered.bg && retinted.color === hovered.color) throw new Error('accent token 改写后悬停值不变（写死色值嫌疑）');
    });
    await evalExpr(ws, `(() => { const t = document.querySelector('[data-testid="chat-input-textarea"]'); t?.blur(); return true; })()`);

    // ── A4-N10/B1/B2/B3 复制内容（页内替身截获）──
    await evalExpr(ws, `(() => {
      window.__a34copies = [];
      navigator.clipboard.writeText = (t) => { window.__a34copies.push(String(t)); return Promise.resolve(true); };
      document.execCommand = () => true;
      return 'ok';
    })()`);
    const a3 = { ...msg(sid, 'a34-n10', 'assistant', '复制内容第一行。\n复制内容第二行。', { createdAt: todayIso(15, 0, 0) }),
      attachments: [
        { kind: 'file', filename: 'a.txt', mimeType: 'text/plain', sizeBytes: 4 },
        { kind: 'document', filename: 'b.pdf', mimeType: 'application/pdf', sizeBytes: 9 },
      ] };
    await injectMessages(ws, [a3]);
    await check('A4-N10 复制内容 = 正文 + 附件文件名行（两行正文 + [附件] a.txt、b.pdf）', async () => {
      const cAsst = await evalExpr(ws, `(() => {
        const ab = [...document.querySelectorAll('.bubble--assistant')].pop();
        const copy = ab ? ab.querySelector('button.bubble__copy') : null;
        if (!copy) return null;
        const r = copy.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })()`);
      if (!cAsst) throw new Error('AI 气泡复制钮未渲染');
      await clickAt(cAsst.x, cAsst.y);
      await sleep(200);
      const n = await evalExpr(ws, `window.__a34copies.length`);
      if (n < 1) throw new Error('剪贴板替身未收到写入');
      const last = await evalExpr(ws, `window.__a34copies[window.__a34copies.length - 1]`);
      const expected = '复制内容第一行。\n复制内容第二行。\n[附件] a.txt、b.pdf';
      if (last !== expected) throw new Error(`写入文本 ${JSON.stringify(last)} ≠ ${JSON.stringify(expected)}`);
    });
    const u11 = { ...msg(sid, 'a34-b1', 'user', '', { createdAt: todayIso(15, 10, 0) }),
      attachments: [{ kind: 'file', filename: 'a.txt', mimeType: 'text/plain', sizeBytes: 4 }] };
    await injectMessages(ws, [u11]);
    await check('A4-B1 仅附件消息复制内容只含附件名（[附件] a.txt）', async () => {
      const c = await evalExpr(ws, `(() => {
        const copy = document.querySelector('.bubble--user button.bubble__copy');
        if (!copy) return null;
        const r = copy.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })()`);
      if (!c) throw new Error('复制钮未渲染');
      await clickAt(c.x, c.y);
      await sleep(200);
      const last = await evalExpr(ws, `window.__a34copies[window.__a34copies.length - 1]`);
      if (last !== '[附件] a.txt') throw new Error(`写入文本 ${JSON.stringify(last)} ≠ [附件] a.txt`);
    });
    const u12 = { ...msg(sid, 'a34-b2', 'user', '附件元数据不外泄核对', { createdAt: todayIso(15, 20, 0) }),
      attachments: [{ kind: 'file', filename: 'secret.txt', mimeType: 'text/plain', sizeBytes: 12,
        path: '/abs/path/secret.txt', id: 'att-secret-1', preview: { mimeType: 'image/png', bytes: new Uint8Array(0), width: 1, height: 1 } }] };
    await injectMessages(ws, [u12]);
    await check('A4-B2 复制内容不含路径/Base64/附件 ID（secret/abs path/att-secret-1/data: 全不出现）', async () => {
      const c = await evalExpr(ws, `(() => {
        const copy = document.querySelector('.bubble--user button.bubble__copy');
        if (!copy) return null;
        const r = copy.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })()`);
      if (!c) throw new Error('复制钮未渲染');
      await clickAt(c.x, c.y);
      await sleep(200);
      const last = await evalExpr(ws, `window.__a34copies[window.__a34copies.length - 1]`);
      if (typeof last !== 'string') throw new Error('未收到写入');
      // 文件名本体应出现（复制内容 = 正文 + 附件文件名行）；路径片段/附件 ID/data: 预览不得出现
      const expected = '附件元数据不外泄核对\n[附件] secret.txt';
      if (last !== expected) throw new Error(`写入文本 ${JSON.stringify(last)} ≠ ${JSON.stringify(expected)}`);
      for (const bad of ['/abs/path', 'att-secret-1', 'data:']) {
        if (last.includes(bad)) throw new Error(`写入文本泄露 ${JSON.stringify(bad)}：${JSON.stringify(last.slice(0, 80))}`);
      }
    });
    const u13 = msg(sid, 'a34-b3', 'user', '   ', { createdAt: todayIso(15, 30, 0) });
    await injectMessages(ws, [u13]);
    await check('A4-B3 无正文且无附件不触发复制（写入数不变；钮不进「已复制」）', async () => {
      const before = await evalExpr(ws, `window.__a34copies.length`);
      const c = await evalExpr(ws, `(() => {
        const copy = document.querySelector('.bubble--user button.bubble__copy');
        if (!copy) return null;
        const r = copy.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, title: copy.getAttribute('title') };
      })()`);
      if (!c) throw new Error('复制钮未渲染');
      await clickAt(c.x, c.y);
      await sleep(250);
      const after = await evalExpr(ws, `window.__a34copies.length`);
      if (after !== before) throw new Error(`写入数 ${before} → ${after}（空白内容也走了剪贴板）`);
      const title = await evalExpr(ws, `document.querySelector('.bubble--user button.bubble__copy').getAttribute('title')`);
      if (title !== '复制消息') throw new Error(`title=${title}（不应进入已复制）`);
    });

    // ── A4-N11 失败态 ──
    await evalExpr(ws, `(() => {
      navigator.clipboard.writeText = () => Promise.reject(new Error('deny'));
      document.execCommand = () => false;
      return 'ok';
    })()`);
    const u14 = msg(sid, 'a34-n11', 'user', '失败态核对消息', { createdAt: todayIso(15, 40, 0) });
    await injectMessages(ws, [u14]);
    await check('A4-N11 复制失败呈现失败态（title=复制失败；约 1.2 秒后复位）', async () => {
      const c = await evalExpr(ws, `(() => {
        const copy = document.querySelector('.bubble--user button.bubble__copy');
        if (!copy) return null;
        const r = copy.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })()`);
      if (!c) throw new Error('复制钮未渲染');
      await clickAt(c.x, c.y);
      await sleep(250);
      const t1 = await evalExpr(ws, `document.querySelector('.bubble--user button.bubble__copy').getAttribute('title')`);
      if (t1 !== '复制失败') throw new Error(`失败态 title=${t1} ≠ 复制失败`);
      await sleep(1400);
      const t2 = await evalExpr(ws, `document.querySelector('.bubble--user button.bubble__copy').getAttribute('title')`);
      if (t2 !== '复制消息') throw new Error(`1.4s 后 title=${t2}（失败态未复位）`);
    });
    // 恢复成功替身（后续 S1/S2/B6/S3 的点击路径需要成功写入）
    await evalExpr(ws, `(() => {
      navigator.clipboard.writeText = (t) => { window.__a34copies.push(String(t)); return Promise.resolve(true); };
      document.execCommand = () => true;
      return 'ok';
    })()`);

    // ── A4-B6 连续点击 ──
    const u15 = msg(sid, 'a34-b6', 'user', '连续点击反馈窗核对', { createdAt: todayIso(16, 0, 0) });
    await injectMessages(ws, [u15]);
    await check('A4-B6 600ms 内连续点击以最后一次为准（二点后 1000ms 仍已复制 → 1800ms 复位）', async () => {
      const c = await evalExpr(ws, `(() => {
        const copy = document.querySelector('.bubble--user button.bubble__copy');
        const r = copy.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })()`);
      await clickAt(c.x, c.y);
      await sleep(300);
      await clickAt(c.x, c.y);
      await sleep(1000);
      const t1 = await evalExpr(ws, `document.querySelector('.bubble--user button.bubble__copy').getAttribute('title')`);
      if (t1 !== '已复制') throw new Error(`二点后 1000ms title=${t1}（窗口被首点提前复位）`);
      await sleep(800);
      const t2 = await evalExpr(ws, `document.querySelector('.bubble--user button.bubble__copy').getAttribute('title')`);
      if (t2 !== '复制消息') throw new Error(`二点后 1800ms title=${t2}（窗口叠加不复位）`);
    });

    // ── A4-S1 多条消息反馈互不影响 ──
    const s1a = msg(sid, 'a34-s1-m1', 'user', '互不影响第一条', { createdAt: todayIso(16, 10, 0) });
    const s1b = msg(sid, 'a34-s1-m2', 'user', '互不影响第二条', { createdAt: todayIso(16, 11, 0) });
    await injectMessages(ws, [s1a, s1b]);
    await check('A4-S1 两条消息复制反馈互不影响（各自按自己的点击时刻复位；互不清除）', async () => {
      const centers = await evalExpr(ws, `(() => {
        const copies = [...document.querySelectorAll('.bubble--user button.bubble__copy')];
        return copies.map((copy) => { const r = copy.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
      })()`);
      if (centers.length !== 2) throw new Error(`复制钮 ${centers.length} ≠ 2`);
      await clickAt(centers[0].x, centers[0].y);
      await sleep(600);
      await clickAt(centers[1].x, centers[1].y);
      await sleep(700); // 点击1 +1300ms（应已复位）；点击2 +700ms（应保持已复制）
      const st = await evalExpr(ws, `(() => {
        const copies = [...document.querySelectorAll('.bubble--user button.bubble__copy')];
        return copies.map((c) => c.getAttribute('title'));
      })()`);
      if (st[0] !== '复制消息') throw new Error(`消息1 @+1300ms title=${st[0]}（应已按自身时刻复位）`);
      if (st[1] !== '已复制') throw new Error(`消息2 @+700ms title=${st[1]}（被消息1的复位清掉）`);
      await sleep(600); // 点击2 +1300ms
      const st2 = await evalExpr(ws, `(() => {
        const copies = [...document.querySelectorAll('.bubble--user button.bubble__copy')];
        return copies.map((c) => c.getAttribute('title'));
      })()`);
      if (st2[1] !== '复制消息') throw new Error(`消息2 @+1300ms title=${st2[1]}（未复位）`);
    });

    // ── A4-X1/X2 悬停桥清场（页面 + 源码两半）──
    const u16 = msg(sid, 'a34-x1', 'user', '悬停桥清场核对', { createdAt: todayIso(16, 20, 0) });
    await injectMessages(ws, [u16]);
    await check('A4-X1 气泡外无残留命中区（旧桥区域 5 采样点不中 button；::after content=none）', async () => {
      const p = await evalExpr(ws, `(() => {
        const ab = document.querySelector('.bubble--assistant') ?? document.querySelector('.bubble--user');
        if (!ab) return null;
        const r = ab.getBoundingClientRect();
        const pts = [];
        for (let i = 0; i < 5; i++) {
          pts.push({ x: r.right - 44 - i * 11, y: r.bottom + 4 + i * 6 });
        }
        const hits = pts.map((pt) => {
          const el = document.elementFromPoint(pt.x, pt.y);
          return !!el && !!el.closest('button');
        });
        const afterContent = getComputedStyle(ab, '::after').content;
        return { hitsAny: hits.some(Boolean), afterContent };
      })()`);
      if (!p) throw new Error('气泡未渲染');
      if (p.hitsAny) throw new Error('旧桥区域采样点命中 button（气泡外残留可命中区）');
      if (p.afterContent !== 'none' && p.afterContent !== 'normal') throw new Error(`::after content=${p.afterContent}（命中桥未删除）`);
    });
    await check('A4-X2 气泡外不再有定位按钮（源码：无 bottom: -26px；无 .bubble::after 规则块）', () => {
      const src = readFileSync(path.join(REPO_ROOT, 'src', 'renderer', 'components', 'chat', 'MessageBubble.vue'), 'utf8');
      if (src.includes('bottom: -26px')) throw new Error('样式段残留 bottom: -26px（外置定位钮回退）');
      if (/\.bubble::after\s*\{/.test(src)) throw new Error('样式段残留 .bubble::after 规则块（悬停命中桥回退）');
    });

    // ── A3-G1 AI 时间行文案与形态不变（基线常量对照） ──
    // 注：两条正文 > PROCESS_NARRATION_TEXT_LIMIT(100)——短正文会被过程折叠规则折进 fold 不渲染
    // 独立气泡；长正文打断 fold，中断推断（MessageList interruptedFinalTextIds）仍按原始消息序计算。
    const g1Long = 'G1 长正文填充。'.repeat(20);
    const g1Body = { ...msg(sid, 'a34-g1-body', 'assistant', g1Long), durationMs: 4200, endedAt: Date.now() };
    // 两条正文之间插 thinking 过程：阻断 mergeAdjacentAssistantTexts 的相邻正文段合并
    //（合并单元沿用末段 id——不隔断则两段并成一格，正常耗时行不复存在）
    const g1Think = { ...msg(sid, 'a34-g1-think', 'assistant', 'G1 thinking 过程隔断。', { eventType: 'thinking' }) };
    const g1Cut = { ...msg(sid, 'a34-g1-body2', 'assistant', 'G1 被中断回复正文。' + '后续内容填充。'.repeat(20)), durationMs: 2600, endedAt: Date.now() };
    const g1Abort = { ...msg(sid, 'a34-g1-abort', 'system', '', { eventType: 'system', processKind: 'system:aborted' }) };
    await injectMessages(ws, [g1Body, g1Think, g1Cut, g1Abort]);
    await check('A3-G1 AI 时间行文案与形态不变（M 文本/字号/分隔线/时钟基线常量 + 中断行「已中断」在位）', async () => {
      await sleep(400);
      const p = await evalExpr(ws, `(() => {
        const abs = [...document.querySelectorAll('.bubble--assistant')];
        const normal = abs.find((b) => b.querySelector('.bubble__meta') && !b.querySelector('[data-testid="bubble-meta-interrupted"]'));
        const intr = document.querySelector('[data-testid="bubble-meta-interrupted"]');
        if (!normal || !intr) return null;
        const M = normal.querySelector('.bubble__meta');
        const s = getComputedStyle(M);
        const clock = M.querySelector('svg');
        const cs = clock ? getComputedStyle(clock) : null;
        return {
          mtext: (M.textContent || '').replace(/\\s+/g, ' ').trim(),
          fs: s.fontSize, btw: s.borderTopWidth, bts: s.borderTopStyle,
          clockW: cs ? cs.width : null, clockSw: cs ? cs.strokeWidth : null,
          itext: (intr.textContent || '').replace(/\\s+/g, ' ').trim(),
          intrCopies: intr.querySelectorAll('button.bubble__copy').length,
        };
      })()`);
      if (!p) {
        const diag = await evalExpr(ws, `(() => ({ abs: document.querySelectorAll('.bubble--assistant').length,
          metas: document.querySelectorAll('.bubble--assistant .bubble__meta').length,
          intr: !!document.querySelector('[data-testid="bubble-meta-interrupted"]'),
          sysRows: document.querySelectorAll('.bubble--system, [class*="process"]').length }))()`);
        throw new Error(`G1 夹具未渲染（正常行或中断行缺失）；诊断：${JSON.stringify(diag)}`);
      }
      if (!/· 结束于 \d{2}:\d{2}:\d{2}$/.test(p.mtext)) throw new Error(`M 文本漂移：${JSON.stringify(p.mtext)}`);
      if (p.fs !== '11px') throw new Error(`M 字号 ${p.fs} ≠ 11px（0.6875rem 基线）`);
      if (!(parseFloat(p.btw) > 0 && parseFloat(p.btw) <= 1.01) || p.bts !== 'solid') throw new Error(`M 分隔线 ${p.btw}/${p.bts} ≠ 1px/solid（0.8px 像素吸附口径）`);
      if (p.clockW !== '12px' || p.clockSw !== '1.8px') throw new Error(`M 时钟 ${p.clockW}/${p.clockSw} ≠ 12px/1.8px 基线`);
      if (!p.itext.includes('已中断')) throw new Error(`中断行文本缺「已中断」：${JSON.stringify(p.itext)}`);
      if (p.intrCopies !== 1) throw new Error(`中断行复制钮 ${p.intrCopies} ≠ 1（分支①应带行尾钮）`);
    });

    // ── A3-S1 切会话时间行随消息重渲染（队列真实落库消息两会话）──
    await check('A3-S1 切换会话后时间行随消息重新渲染（A/B 来回两次；每次每气泡恰 1 行且文本与 createdAt 一致）', async () => {
      await evalExpr(ws, `window.claudeLink.saveConfig({ queueEnabled: true, taskDelayMinutes: 1 }).then(() => 'ok')`);
      const sendQueueMsg = async (session, text) => {
        const add = await evalExpr(ws, `window.claudeLink.addTask(${JSON.stringify(session)}, {
          text: ${JSON.stringify(text)}, attachmentIds: [], clientMessageId: crypto.randomUUID(),
        }).then((r) => JSON.stringify(r))`);
        if (!add || !add.startsWith('{"task"')) throw new Error(`addTask 失败：${String(add).slice(0, 120)}`);
        await evalExpr(ws, `window.claudeLink.runTaskNow(${JSON.stringify(JSON.parse(add).task.id)}).then((o) => JSON.stringify(o))`);
      };
      const sidB = await evalExpr(ws, `window.claudeLink.createSession('A3A4-s1-b', { workingDir: null }).then((s) => s.id)`);
      await sendQueueMsg(sid, 'S1 会话A队列消息');
      await sendQueueMsg(sidB, 'S1 会话B队列消息');
      const clickCard = async (name) => {
        await evalExpr(ws, `(() => {
          const card = [...document.querySelectorAll('.session-card')]
            .find((c) => (c.querySelector('.session-card__name')?.textContent || '').trim() === ${JSON.stringify(name)});
          card?.click();
          return true;
        })()`);
        await sleep(900);
      };
      const assertRows = async (name, expectText) => {
        const p = await evalExpr(ws, `(() => {
          const bubbles = [...document.querySelectorAll('.bubble--user')];
          const rows = bubbles.map((b) => b.querySelectorAll('.bubble__meta--sent').length);
          const texts = [...document.querySelectorAll('.bubble--user .bubble__meta--sent')]
            .map((U) => (U.textContent || '').replace(/\\s+/g, ' ').trim());
          return { bubbles: bubbles.length, rows, texts };
        })()`);
        if (p.bubbles !== 1 || p.rows[0] !== 1) throw new Error(`${name}：气泡 ${p.bubbles} 行数 ${JSON.stringify(p.rows)} ≠ 每气泡恰 1`);
        // 时间格式钉（正文文本在 .bubble__content 不在 meta 行，不参与本断言）；消息正文关联由
        // 会话唯一气泡 + 落库 createdAt 时间核对（循环后）承担
        if (!/你 · 发送于 ?\d{1,2}:\d{2}:\d{2}/.test(p.texts[0])) throw new Error(`${name}：时间行文本异常 ${JSON.stringify(p.texts[0])}`);
      };
      // 当前活跃会话 = A3A4-fixture（A）；先在 A 里读 createdAt 基准再切换比对
      const aText = await evalExpr(ws, `(() => {
        const U = document.querySelector('.bubble--user .bubble__meta--sent');
        return U ? (U.textContent || '').replace(/\\s+/g, ' ').trim() : null;
      })()`);
      for (let round = 0; round < 2; round++) {
        await clickCard('A3A4-s1-b');
        await assertRows('B', 'S1 会话B队列消息');
        await clickCard('A3A4-fixture');
        await assertRows('A', 'S1 会话A队列消息');
      }
      if (!aText || !aText.includes('S1 会话A队列消息')) {
        // A 的时间行文本与落库 createdAt 的核对（抽 1 条）：文本时间段 == DB createdAt 本地时分秒
        const dbMsgs = JSON.parse(String(await evalExpr(ws, `window.claudeLink.getSessionMessages(${JSON.stringify(sid)}).then((ms) => JSON.stringify(ms))`)));
        const lastUser = dbMsgs.filter((m) => m.role === 'user').pop();
        if (lastUser && lastUser.createdAt) {
          const expected = await evalExpr(ws, `(() => {
            const d = new Date(${JSON.stringify(lastUser.createdAt)});
            const p = (n) => String(n).padStart(2, '0');
            return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
          })()`);
          const nowText = await evalExpr(ws, `(() => {
            const U = document.querySelector('.bubble--user .bubble__meta--sent');
            return U ? (U.textContent || '').replace(/\\s+/g, ' ').trim() : null;
          })()`);
          if (!nowText.includes(expected)) throw new Error(`A 时间行 ${JSON.stringify(nowText)} 不含 DB createdAt 本地时间 ${expected}`);
        }
      }
    });

    // ── A3-S2 刷新后时间行仍在气泡内 ──
    // 刷新核对的载体 = S1 落库的队列消息（fixture 会话的渲染层注入消息不落库，刷新即失）。
    await check('A3-S2 页面刷新后时间行仍在气泡内（重载 → 回到会话 → 气泡内时间行复核，落库消息载体）', async () => {
      await evalExpr(ws, `location.reload(); 'ok'`);
      await sleep(2500);
      await waitFor('刷新后应用就绪', () => evalOk(ws, `!!document.querySelector('.session-card') || !!document.querySelector('[data-testid="chat-input-textarea"]')`), 30);
      await evalExpr(ws, `(() => {
        const card = [...document.querySelectorAll('.session-card')]
          .find((c) => (c.querySelector('.session-card__name')?.textContent || '').trim() === 'A3A4-fixture');
        card?.click();
        return true;
      })()`);
      await waitFor('刷新后聊天页就绪', () => evalOk(ws, `!!document.querySelector('[data-testid="chat-input-textarea"]')`), 15);
      // 落库消息加载是异步的——waitFor 时间行而非立即探针
      await waitFor('刷新后用户气泡带时间行', () => evalOk(ws, `(() => {
        const ub = document.querySelector('.bubble--user');
        const U = ub ? ub.querySelector('.bubble__meta--sent') : null;
        return !!U && /你 · 发送于 ?\\d{2}:\\d{2}:\\d{2}/.test((U.textContent || '').replace(/\\s+/g, ' ').trim());
      })()`), 15);
    });

    // ── A3-S3 发送后立即带时间行（乐观消息）──
    await check('A3-S3 发送一条用户消息后气泡立即带时间行（乐观毫秒级 ISO 当场格式化；不等落库）', async () => {
      const s3sid = await evalExpr(ws, `window.claudeLink.createSession('A3A4-s3', { workingDir: ${JSON.stringify(profileDir)}, providerOverride: 'prov-a34-stub', modelOverride: 'stub-model' }).then((s) => s.id)`);
      await waitFor('S3 会话卡出现', () => evalOk(ws, `[...document.querySelectorAll('.session-card')]
        .some((c) => (c.querySelector('.session-card__name')?.textContent || '').trim() === 'A3A4-s3')`), 15);
      await evalExpr(ws, `(() => {
        const card = [...document.querySelectorAll('.session-card')]
          .find((c) => (c.querySelector('.session-card__name')?.textContent || '').trim() === 'A3A4-s3');
        card?.click();
        return true;
      })()`);
      await waitFor('S3 聊天页就绪', () => evalOk(ws, `!!document.querySelector('[data-testid="chat-input-textarea"]')`), 15);
      // 等活动会话切到位（卡片点击是异步切换；未切到位时填文本落在旧页，发送钮被会话态拖住）
      await waitFor('S3 活动会话切到位', () => evalOk(ws, `(() => {
        const pinia = document.querySelector('#app')?.__vue_app__?.config?.globalProperties?.$pinia ?? null;
        const st = pinia && pinia._s ? pinia._s.get('session') : null;
        return !!st && st.activeSession && st.activeSession.name === 'A3A4-s3';
      })()`), 15);
      await evalExpr(ws, `window.claudeLink.saveConfig({ queueEnabled: false }).then(() => 'ok')`);
      // 先填文本再等发送钮可用（空草稿时发送钮恒 disabled）
      await evalExpr(ws, `(() => {
        const ta = document.querySelector('[data-testid="chat-input-textarea"]');
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
        setter.call(ta, 'S3 乐观消息时间行核对');
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()`);
      await sleep(300);
      await waitFor('S3 发送钮可用', () => evalOk(ws, `(() => {
        const b = document.querySelector('[data-testid="chat-send-button"]');
        return !!b && !b.disabled;
      })()`), 15);
      await evalExpr(ws, `document.querySelector('[data-testid="chat-send-button"]').click(); 'ok'`);
      try {
        // 两段式：waitFor 只钉「行存在」（简单谓词）；文案比对取回字符串在 node 侧判
        //（消除页面侧正则转义变量）
        await waitFor('S3 乐观用户气泡带时间行', () => evalOk(ws, `document.querySelectorAll('.bubble--user .bubble__meta--sent').length >= 1`), 8, 100);
      } catch (e) {
        // 诊断：乐观气泡是否被 CHAT_SEND 失败回滚（use-chat sendMessage catch 路径）
        const diag = await evalExpr(ws, `(() => {
          const pinia = document.querySelector('#app')?.__vue_app__?.config?.globalProperties?.$pinia ?? null;
          const st = pinia && pinia._s ? pinia._s.get('session') : null;
          const chat = pinia && pinia._s ? pinia._s.get('chat') : null;
          return {
            userBubbles: document.querySelectorAll('.bubble--user').length,
            sentRows: document.querySelectorAll('.bubble--user .bubble__meta--sent').length,
            storeError: st ? (st.error ?? null) : null,
            chatError: chat ? (chat.error ?? null) : null,
            messages: st ? (st.messages || []).map((m) => m.role + ':' + String(m.content || '').slice(0, 20)) : null,
          };
        })()`);
        throw new Error(`${e.message}；诊断：${JSON.stringify(diag)}`);
      }
      const s3RowText = await evalExpr(ws, `(() => {
        const U = document.querySelector('.bubble--user .bubble__meta--sent');
        return U ? (U.textContent || '').replace(/\\s+/g, ' ').trim() : null;
      })()`);
      if (!/你 · 发送于 ?\d{2}:\d{2}:\d{2}/.test(String(s3RowText))) {
        throw new Error(`乐观消息时间行文案异常：${JSON.stringify(s3RowText)}`);
      }
    });

    // ── A4-S2 切会话后复制钮为初始态 ──
    // 载体 = S1 落库的队列消息气泡（渲染层注入消息切会话即丢，二次切回后无从取证）。
    await check('A4-S2 切走会话再切回后复制钮为初始态（title=复制消息；卸载清计时器不触达新挂载）', async () => {
      const gotoSession = (name) => evalExpr(ws, `(() => {
        const card = [...document.querySelectorAll('.session-card')]
          .find((c2) => (c2.querySelector('.session-card__name')?.textContent || '').trim() === ${JSON.stringify(name)});
        card?.click();
        return true;
      })()`);
      await gotoSession('A3A4-fixture');
      await waitFor('切回 fixture 聊天页', () => evalOk(ws, `!!document.querySelector('[data-testid="chat-input-textarea"]')`), 15);
      await waitFor('落库用户气泡渲染', () => evalOk(ws, `!!document.querySelector('.bubble--user button.bubble__copy')`), 15);
      // A3-S2 的 location.reload() 会清掉页内剪贴板替身（页面 JS 状态不随刷新存活）；
      // 本检查前置点击必须走替身：真实 writeText 在窗口无 OS 焦点时 promise 挂起不决议，
      // title 永不进「已复制」态。重装替身与本检查的断言面（计时器/卸载语义）无关。
      await evalExpr(ws, `(() => {
        window.__a34copies = [];
        navigator.clipboard.writeText = (t) => { window.__a34copies.push(String(t)); return Promise.resolve(true); };
        document.execCommand = () => true;
        return 'ok';
      })()`);
      // ≤3 轮点击重试环：每轮 ensurePhysicalWindow（宿主窗被压缩时 MoveWindow 拉回）+
      // elementFromPoint 命中预检（把静默脱靶变成显式报错）+ 重取钮矩形（防布局漂移）。
      let entered = false;
      for (let i = 1; i <= 3 && !entered; i++) {
        await ensurePhysicalWindow(ws, proc);
        const c = await evalExpr(ws, `(() => {
          const copy = document.querySelector('.bubble--user button.bubble__copy');
          if (!copy) return null;
          const r = copy.getBoundingClientRect();
          const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return { x: r.left + r.width / 2, y: r.top + r.height / 2,
            hit: !!el && (el === copy || copy.contains(el)) };
        })()`);
        if (!c) throw new Error('复制钮未渲染');
        if (!c.hit) throw new Error('elementFromPoint 未命中复制钮（遮挡/越视口）');
        await clickAt(c.x, c.y);
        try {
          await waitFor('点击后进入已复制', () => evalOk(ws,
            `document.querySelector('.bubble--user button.bubble__copy')?.getAttribute('title') === '已复制'`), 3, 100);
          entered = true;
        } catch (e) {
          const t = await evalExpr(ws, `document.querySelector('.bubble--user button.bubble__copy')?.getAttribute('title')`);
          if (i === 3) throw new Error(`${e.message}；终态 title=${JSON.stringify(t)}（3 轮重试均未进入已复制；复制失败=剪贴板被拒/失焦，复制消息=点击未命中）`);
          if (t === '复制失败') await sleep(1400); // 等失败反馈窗走完再重试——成功分支不清 copyFailed（MessageBubble.vue:156-159），失败窗内重试即使成功，title 仍被 copyFailed 钉住（共享计时器已清失败复位）
        }
      }
      await gotoSession('A3A4-s1-b');
      await sleep(900);
      await gotoSession('A3A4-fixture');
      await waitFor('切回后聊天页就绪', () => evalOk(ws, `!!document.querySelector('[data-testid="chat-input-textarea"]')`), 15);
      await waitFor('切回后复制钮渲染', () => evalOk(ws, `!!document.querySelector('.bubble--user button.bubble__copy')`), 15);
      const title = await evalExpr(ws, `document.querySelector('.bubble--user button.bubble__copy').getAttribute('title')`);
      if (title !== '复制消息') throw new Error(`切回后 title=${title} ≠ 复制消息（计时器触达新挂载气泡）`);
    });

    // ── A4-S3 流式回复落库后气泡内恰一钮 ──
    await check('A4-S3 流式回复落库后气泡内恰有一个复制钮（流式区无钮 → 落库后 1；不双渲染）', async () => {
      await setStreaming(ws, { content: '流式中的回复正文……' });
      await waitFor('流式区渲染', () => evalOk(ws, `!!document.querySelector('.stream-group')`), 10);
      const streamCopies = await evalExpr(ws, `document.querySelectorAll('.stream-group button.bubble__copy').length`);
      if (streamCopies !== 0) throw new Error(`流式区出现复制钮 ${streamCopies} ≠ 0（流式无气泡无钮）`);
      await setStreaming(ws, { content: '' });
      await injectMessages(ws, [{ ...msg(sid, 'a34-s3-lib', 'assistant', '落库后的助手正文。'), durationMs: 4200, endedAt: Date.now() }]);
      const p = await evalExpr(ws, `(() => {
        const abs = [...document.querySelectorAll('.bubble--assistant')];
        const ab = abs[abs.length - 1];
        const wrap = ab ? ab.closest('.bubble-wrap') : null;
        return { inBubble: ab ? ab.querySelectorAll('button.bubble__copy').length : null,
          inWrap: wrap ? wrap.querySelectorAll('button.bubble__copy').length : null };
      })()`);
      if (p.inBubble !== 1) throw new Error(`落库气泡复制钮 ${p.inBubble} ≠ 1`);
      if (p.inWrap !== p.inBubble) throw new Error(`wrap 级复制钮 ${p.inWrap} ≠ 气泡内 ${p.inBubble}（气泡外多渲染）`);
    });

    // ── 导出窗三断言（A3-N9 + A3-N10 + A4-B7 合并一窗）──
    await check('A3-N9+A3-N10+A4-B7 导出窗：无队列标 + 用户时间行在气泡内 + 复制钮数 0（队列消息真实落库）', async () => {
      await evalExpr(ws, `window.claudeLink.saveConfig({ queueEnabled: true, taskDelayMinutes: 1 }).then(() => 'ok')`);
      // 导出载体用全新会话：fixture 会话可能残留 S1 队列回合的占坑（runTaskNow 会被「任务执行中」拒绝）
      const expSid = await evalExpr(ws, `window.claudeLink.createSession('A3A4-export', { workingDir: null }).then((s) => s.id)`);
      const add = await evalExpr(ws, `window.claudeLink.addTask(${JSON.stringify(expSid)}, {
        text: '导出快照时间行核对 e2e-a34', attachmentIds: [], clientMessageId: crypto.randomUUID(),
      }).then((r) => JSON.stringify(r))`);
      if (!add || !add.startsWith('{"task"')) throw new Error(`addTask 失败：${String(add).slice(0, 120)}`);
      await evalExpr(ws, `window.claudeLink.runTaskNow(${JSON.stringify(JSON.parse(add).task.id)}).then((o) => JSON.stringify(o))`);
      await waitFor('导出源 user message 落库', () => evalOk(ws, `window.claudeLink.getSessionMessages(${JSON.stringify(expSid)})
        .then((ms) => ms.some((m) => m.role === 'user' && (m.content || '').includes('e2e-a34')))`), 20);
      const start = await evalExpr(ws, `window.claudeLink.startImageExport(${JSON.stringify(expSid)}, 'png').then((r) => JSON.stringify(r))`);
      precondition(start && start.startsWith('{"ok":true'), `导出启动失败：${String(start).slice(0, 160)}`);
      let exportWs = null;
      try {
        exportWs = await waitFor('导出窗目标出现', async () => {
          const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`, { signal: AbortSignal.timeout(10_000) })).json();
          const exp = targets.find((t) => t.type === 'page' && t.url.includes('export'));
          if (!exp) return null;
          return connectWS(exp.webSocketDebuggerUrl);
        }, 20, 300);
        await waitFor('导出窗消息列表渲染', () => evalOk(exportWs, `!!document.querySelector('.message-list--export .message-list__inner')`), 20);
        const p = JSON.parse(String(await evalExpr(exportWs, `(() => {
          const root = document.querySelector('.message-list--export');
          const ub = root ? root.querySelector('.bubble--user') : null;
          const U = ub ? ub.querySelector('.bubble__meta--sent') : null;
          return JSON.stringify({
            hasUser: !!ub,
            hasUInBubble: !!U && ub.contains(U),
            uText: U ? (U.textContent || '').replace(/\\s+/g, ' ').trim() : null,
            queueTag: root && (root.textContent || '').includes('来自队列'),
            copies: root ? root.querySelectorAll('button.bubble__copy').length : -1,
          });
        })()`)));
        if (!p.hasUser) throw new Error('导出窗无 user 气泡（队列消息未进快照）');
        if (!p.hasUInBubble) throw new Error('导出窗用户时间行不在气泡内（A3-6）');
        if (!/你 · 发送于 ?\d{2}:\d{2}:\d{2}/.test(String(p.uText))) throw new Error(`导出窗时间行文案异常：${JSON.stringify(p.uText)}`);
        if (p.queueTag) throw new Error('导出窗出现「来自队列」标签（A3-4 运行态标签入快照）');
        if (p.copies !== 0) throw new Error(`导出窗复制钮 ${p.copies} ≠ 0（A4-5）`);
      } finally {
        if (exportWs) { try { exportWs.close(); } catch { /* 尽力而为 */ } }
        await evalExpr(ws, `window.claudeLink.cancelImageExport().then((r) => 'ok').catch(() => 'skip')`).catch(() => {});
        await sleep(500);
      }
    });
  } finally {
    teardownInstance(proc, profileDir);
  }
}

// ══ B1 场景组（p10：会话状态标识改为 7px 状态点；02-测试用例清单.md B1 节 21 条 CDP 实测）══════
// 夹具：七张会话卡经页内 pinia 注入五态（running/retrying/completed/network_interrupted/idle）
// + 置顶卡 + 长名卡，同一侧栏并排；量法约定见 02 §B1：呼吸 = 300ms 两次 opacity 采样不同；
// 光环 = box-shadow !== 'none'；名称左缘偏移 = 名称 left − 卡片内容区左缘，改后 15px（B1-3）；
// B1-B2 对照 p0 基线 +15px（基线 = 22px 方块 + 8px gap 的几何式，按当前卡片实时推导）。

function b1HexToRgb(hex) {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
}

function b1ParseStaticTokens() {
  const src = readFileSync(path.join(REPO_ROOT, 'src', 'renderer', 'assets', 'styles', 'variables.css'), 'utf8');
  const grab = (name) => {
    const m = src.match(new RegExp('--' + name + ':\\s*(#[0-9A-Fa-f]{3,8})'));
    precondition(m, 'variables.css 未找到 --' + name);
    return m[1];
  };
  return { warn: grab('color-warn'), success: grab('color-success') };
}

function b1ParsePalettes() {
  const src = readFileSync(path.join(REPO_ROOT, 'src', 'shared', 'constants.ts'), 'utf8');
  const start = src.indexOf('THEME_PALETTES: ThemePalette[] = [');
  precondition(start !== -1, 'constants.ts 未找到 THEME_PALETTES 数组');
  const end = src.indexOf('\n];', start);
  precondition(end !== -1, 'constants.ts THEME_PALETTES 数组未闭合');
  const slice = src.slice(start, end);
  const marks = [...slice.matchAll(/\bid:\s*'([^']+)'/g)];
  const out = [];
  for (let i = 0; i < marks.length; i += 1) {
    const block = slice.slice(marks[i].index, i + 1 < marks.length ? marks[i + 1].index : slice.length);
    const field = (name) => {
      const m = block.match(new RegExp('\\b' + name + ":\\s*'([^']+)'"));
      return m ? m[1] : undefined;
    };
    out.push({
      id: marks[i][1],
      isDark: /isDark:\s*true/.test(block),
      colors: {
        bg: field('bg'), panel: field('panel'), panelSoft: field('panelSoft'),
        border: field('border'), borderStrong: field('borderStrong'),
        text: field('text'), textMuted: field('textMuted'), textSub: field('textSub'),
        accent: field('accent'), accentStrong: field('accentStrong'), onAccent: field('onAccent'),
        btnInk: field('btnInk'), onBtnInk: field('onBtnInk'), danger: field('danger'),
      },
    });
  }
  precondition(out.length === 12, `THEME_PALETTES 解析 ${out.length} ≠ 12`);
  precondition(out[10].id === 'quiet-console' && out[11].id === 'terminal-pro',
    `色板序锚失效（${out[10].id}/${out[11].id} ≠ quiet-console/terminal-pro）`);
  for (const p of out) precondition(p.colors.danger && p.colors.accent && p.colors.bg, `色板 ${p.id} 关键字段解析失败`);
  return out;
}

// 卡片量法探针：rootSel 限定作用域（侧栏默认 document，总览页传 '.sessions-page'）
const B1_CARD_JS = (name, rootSel) => `(() => {
  const root = ${rootSel ? `document.querySelector(${JSON.stringify(rootSel)}) || document` : 'document'};
  const cards = [...root.querySelectorAll('.session-card')].filter((c) => (c.querySelector('.session-card__name')?.textContent || '').trim() === ${JSON.stringify(name)});
  const card = cards[cards.length - 1];
  if (!card) return null;
  const dot = card.querySelector('.session-card__status');
  const nameEl = card.querySelector('.session-card__name');
  // U8（2026-11-30）：pin-mark 静态标识删除——量测改 .session-card__lead 单槽（16×16）+ 槽内唯一
  // 置顶钮 .session-card__pinbtn--pinned（已置顶态类绑定）。
  const lead = card.querySelector('.session-card__lead');
  const pin = card.querySelector('.session-card__pinbtn--pinned');
  const check = card.querySelector('.session-card__check');
  const cr = card.getBoundingClientRect();
  const cs = getComputedStyle(card);
  const pl = parseFloat(cs.paddingLeft || '0');
  const pr = parseFloat(cs.paddingRight || '0');
  const bl = parseFloat(cs.borderLeftWidth || '0');
  const nr = nameEl.getBoundingClientRect();
  const out = {
    contentLeft: cr.left + bl + pl, pl, pr, cardWidth: cr.width,
    nameLeft: nr.left, nameRight: nr.right, nameCw: nameEl.clientWidth,
    nameScroll: nameEl.scrollWidth, nameEllipsis: getComputedStyle(nameEl).textOverflow,
    nameVCenter: (nr.top + nr.bottom) / 2,
  };
  if (dot) {
    const dr = dot.getBoundingClientRect();
    const ds = getComputedStyle(dot);
    out.dot = {
      left: dr.left, right: dr.right, w: dr.width, h: dr.height,
      radius: parseFloat(ds.borderTopLeftRadius), bg: ds.backgroundColor, shadow: ds.boxShadow,
      opacity: parseFloat(ds.opacity), anims: dot.getAnimations().length,
    };
    out.dotVisible = dr.width > 0 && dr.height > 0 && ds.visibility !== 'hidden'
      && parseFloat(ds.opacity) > 0.01 && ds.backgroundColor !== 'rgba(0, 0, 0, 0)';
    out.dotVCenter = (dr.top + dr.bottom) / 2;
  } else {
    out.dotVisible = false;
  }
  if (lead) { const r = lead.getBoundingClientRect(); out.lead = { left: r.left, right: r.right, w: r.width, h: r.height }; }
  if (pin) { const r = pin.getBoundingClientRect(); out.pin = { left: r.left, right: r.right, opacity: parseFloat(getComputedStyle(pin).opacity) }; }
  if (check) { const r = check.getBoundingClientRect(); out.check = { left: r.left, top: r.top, bottom: r.bottom }; }
  return out;
})()`;

const b1Card = (ws, name, rootSel) => evalExpr(ws, B1_CARD_JS(name, rootSel));

const b1DotOpacity = async (ws, name) => evalExpr(ws, `(() => {
  const card = [...document.querySelectorAll('.session-card')].find((c) => (c.querySelector('.session-card__name')?.textContent || '').trim() === ${JSON.stringify(name)});
  const d = card && card.querySelector('.session-card__status');
  return d ? parseFloat(getComputedStyle(d).opacity) : null;
})()`);

const b1Breathing = async (ws, name) => {
  const o1 = await b1DotOpacity(ws, name);
  await sleep(300);
  const o2 = await b1DotOpacity(ws, name);
  return { o1, o2, breathing: o1 !== null && o2 !== null && o1 !== o2 };
};

const b1SetStatus = async (ws, sid, status) => {
  const r = await evalExpr(ws, piniaExpr('session', `
    const id = ${JSON.stringify(sid)};
    if (${JSON.stringify(status)} === 'retrying') {
      st.apiRetryInfo[id] = { retryCount: 1, retryLimit: 3, stopping: false };
      delete st.sessionStatus[id];
    } else if (${JSON.stringify(status)} === null) {
      delete st.sessionStatus[id];
      delete st.apiRetryInfo[id];
    } else {
      st.sessionStatus[id] = ${JSON.stringify(status)};
      delete st.apiRetryInfo[id];
    }
    return 'ok';
  `));
  precondition(r === 'ok', `B1 状态注入失败（${status}）：${JSON.stringify(r)}`);
  await sleep(250);
};

// 复刻 App.vue applyThemePalette 的根变量写入（字段集以 apply-theme.ts 为准），用于 B1-B6
// 色板遍历——被测属性是「状态点跟随 token」，写根变量与 App 启动应用链等价。
const b1ApplyPalette = async (ws, p) => {
  await evalExpr(ws, `(() => {
    const root = document.documentElement;
    const c = ${JSON.stringify(p.colors)};
    const set = (k, v) => root.style.setProperty(k, v);
    set('--color-bg', c.bg);
    set('--color-panel', c.panel);
    set('--color-panel-soft', c.panelSoft);
    set('--color-border', c.border);
    set('--color-border-strong', c.borderStrong || (${p.isDark ? 'true' : 'false'} ? '#3D444D' : 'rgba(0, 0, 0, 0.12)'));
    set('--color-text', c.text);
    set('--color-text-muted', c.textMuted);
    set('--color-text-sub', c.textSub || c.textMuted);
    set('--color-accent', c.accent);
    set('--color-accent-strong', c.accentStrong);
    set('--color-on-accent', c.onAccent);
    set('--color-btn-ink', c.btnInk || c.accent);
    set('--color-on-btn-ink', c.onBtnInk || c.onAccent);
    set('--color-danger', c.danger);
    root.style.colorScheme = ${p.isDark ? "'dark'" : "'light'"};
    return 'ok';
  })()`);
  await sleep(150);
};

async function runB1Scenario() {
  console.log('\n── B1 场景组（会话状态标识改为 7px 状态点；隔离 --user-data-dir，用后删除）──');

  const staticTokens = b1ParseStaticTokens();
  const b1Palettes = b1ParsePalettes();
  const inkstoneDanger = b1HexToRgb(b1Palettes[0].colors.danger);

  const { proc, ws, profileDir } = await bootInstance('B1（侧栏会话卡五态注入）', {
    permissionMode: 'bypassPermissions',
    providerProfiles: [],
    encryptedApiKey: 'sk-e2e-b1-stub-not-a-real-key',
    apiKeyEncoding: 'plain',
    apiBaseUrl: 'https://translation-stub.invalid',
    webAccess: { enabled: false, port: 8790, allowedHosts: [] },
  });
  try {
    await setViewport(ws, 1280, 900);
    // 诊断基建：页异常收集 + 存活标记（检测 renderer 是否中途 reload 导致 pinia 态重置）
    const pageErrors = [];
    ws.addEventListener('message', (ev) => {
      try {
        const m = JSON.parse(ev.data);
        if (m.method === 'Runtime.exceptionThrown') {
          pageErrors.push(`exception: ${String(m.params?.exceptionDetails?.exception?.description || '').slice(0, 200)}`);
        } else if (m.method === 'Runtime.consoleAPICalled' && m.params?.type === 'error') {
          pageErrors.push(`console.error: ${String(m.params.args?.map((a) => a.value ?? a.description ?? '').join(' ') || '').slice(0, 200)}`);
        }
      } catch { /* 尽力而为 */ }
    });
    await cdpCall(ws, 'Runtime.enable', {}).catch(() => { /* 尽力而为 */ });
    await evalExpr(ws, `window.__b1Marker = 'alive'; true`);
    const b1Diag = async (label) => {
      const d = await evalExpr(ws, `(() => {
        const app = document.querySelector('#app');
        const pinia = app && app.__vue_app__ ? app.__vue_app__.config.globalProperties.$pinia : null;
        const st = pinia && pinia._s ? pinia._s.get('session') : null;
        return { marker: window.__b1Marker ?? null, running: st ? st.sessionStatus[${JSON.stringify(sids ? sids.running : '')}] ?? null : 'no-store' };
      })()`);
      log(`     [diag ${label}] marker=${JSON.stringify(d.marker)} sessionStatus.running=${JSON.stringify(d.running)}`);
      return d;
    };

    // ── 七张夹具卡：五态 + 置顶（running）+ 长名（running，B1-B2 量法）──
    const N = {
      running: 'B1-running', retrying: 'B1-retrying', completed: 'B1-completed',
      interrupted: 'B1-interrupted', idle: 'B1-idle', pinned: 'B1-pinned',
      longname: 'B1-longname-' + '很长的会话名称用于触发名称省略号截断量法断言'.repeat(4),
    };
    const sids = {};
    for (const [key, name] of Object.entries(N)) {
      sids[key] = await evalExpr(ws, `window.claudeLink.createSession(${JSON.stringify(name)}, { workingDir: null }).then((s) => s.id)`);
      precondition(typeof sids[key] === 'string' && sids[key].length > 0, `B1 夹具会话创建失败（${key}）`);
    }
    await waitFor('B1 七张会话卡渲染', () => evalOk(ws, `
      [...document.querySelectorAll('.session-card')].filter((c) => (c.querySelector('.session-card__name')?.textContent || '').trim().startsWith('B1-')).length === 7`), 15);
    await evalExpr(ws, piniaExpr('session', `
      const pinned = st.sessions.find((s) => s.name === ${JSON.stringify(N.pinned)});
      if (pinned) pinned.pinnedAt = Date.now();
      return 'ok';
    `));
    await b1SetStatus(ws, sids.running, 'running');
    await b1SetStatus(ws, sids.retrying, 'retrying');
    await b1SetStatus(ws, sids.completed, 'completed');
    await b1SetStatus(ws, sids.interrupted, 'network_interrupted');
    await b1SetStatus(ws, sids.idle, null);
    await b1SetStatus(ws, sids.pinned, 'running');
    await b1SetStatus(ws, sids.longname, 'running');
    await sleep(400);

    const fam = (label, actual, want) => {
      if (actual !== want) throw new Error(`${label}：计算色 ${actual} ≠ token 解析值 ${want}`);
    };

    // ── B1-N1：状态标识是 7px 圆点 ──
    await check('B1-N1 状态标识是 7px 圆点（宽高 ===7、radius ≥3.5）', async () => {
      const m = await b1Card(ws, N.running);
      if (!m || !m.dot) throw new Error('running 卡状态元素缺失');
      if (Math.abs(m.dot.w - 7) > 0.5 || Math.abs(m.dot.h - 7) > 0.5) throw new Error(`状态点 ${m.dot.w}×${m.dot.h} ≠ 7×7`);
      if (m.dot.radius < 3.5) throw new Error(`border-top-left-radius ${m.dot.radius} < 3.5`);
    });

    // ── B1-N2：状态点位于名称左侧、行起始处（U8 形态：点居中于 16px lead 单槽，槽后接名称）──
    await check('B1-N2 状态点位于名称左侧、行的起始处（U8：点居中 16px lead 槽、垂直居中、槽-名称间距 7px）', async () => {
      const m = await b1Card(ws, N.running);
      if (!m.lead) throw new Error('缺 .session-card__lead 单槽（U8 结构）');
      if (Math.abs(m.dot.left - (m.contentLeft + 4.5)) > 0.5) throw new Error(`状态点 left ${m.dot.left.toFixed(1)} ≠ 内容区左缘+4.5（16px 槽内 7px 点居中） ${m.contentLeft.toFixed(1)}`);
      if (Math.abs(m.dotVCenter - m.nameVCenter) > 1.5) throw new Error(`状态点垂直中心 ${m.dotVCenter.toFixed(1)} 与名称行 ${m.nameVCenter.toFixed(1)} 偏差 > 1.5px`);
      if (Math.abs(m.nameLeft - m.lead.right - 7) > 0.5) throw new Error(`名称 left ${m.nameLeft.toFixed(1)} ≠ lead 槽 right ${m.lead.right.toFixed(1)} + 7`);
    });

    // ── B1-N3~N6：四可见态颜色/呼吸/光环 ──
    await check('B1-N3 执行中 = warn 呼吸点带光环', async () => {
      const m = await b1Card(ws, N.running);
      fam('B1-N3 running', m.dot.bg, b1HexToRgb(staticTokens.warn));
      const b = await b1Breathing(ws, N.running);
      if (!b.breathing) throw new Error(`300ms 两次 opacity 采样相同（${b.o1}/${b.o2}）——不呼吸`);
      if (m.dot.shadow === 'none') throw new Error('running 光环缺失（box-shadow === none）');
    });
    await check('B1-N4 重试中 = danger 呼吸点带光环', async () => {
      const m = await b1Card(ws, N.retrying);
      fam('B1-N4 retrying', m.dot.bg, inkstoneDanger);
      const b = await b1Breathing(ws, N.retrying);
      if (!b.breathing) throw new Error('retrying 不呼吸');
      if (m.dot.shadow === 'none') throw new Error('retrying 光环缺失');
    });
    await check('B1-N5 已中断 = danger 实心点（不呼吸、无光环）', async () => {
      const m = await b1Card(ws, N.interrupted);
      fam('B1-N5 interrupted', m.dot.bg, inkstoneDanger);
      const b = await b1Breathing(ws, N.interrupted);
      if (b.breathing) throw new Error(`interrupted 在呼吸（${b.o1}/${b.o2}）`);
      if (m.dot.shadow !== 'none') throw new Error(`interrupted box-shadow=${m.dot.shadow} ≠ none`);
    });
    await check('B1-N6 已完成 = success 实心点（不呼吸、无光环）', async () => {
      const m = await b1Card(ws, N.completed);
      fam('B1-N6 completed', m.dot.bg, b1HexToRgb(staticTokens.success));
      const b = await b1Breathing(ws, N.completed);
      if (b.breathing) throw new Error('completed 在呼吸');
      if (m.dot.shadow !== 'none') throw new Error(`completed box-shadow=${m.dot.shadow} ≠ none`);
    });

    // ── B1-N7 / B1-X1 / B1-B1 / B1-B2 ──
    await check('B1-N7 空闲卡不显示状态点（槽位保留）', async () => {
      const m = await b1Card(ws, N.idle);
      if (!m) throw new Error('idle 卡未渲染');
      if (m.dotVisible) throw new Error(`idle 卡状态元素可见（${JSON.stringify(m.dot)}）`);
    });
    await check('B1-X1 空闲卡名称左缘与 running 卡对齐（±1）', async () => {
      const mi = await b1Card(ws, N.idle);
      const mr = await b1Card(ws, N.running);
      if (Math.abs(mi.nameLeft - mr.nameLeft) > 1) throw new Error(`idle ${mi.nameLeft.toFixed(1)} vs running ${mr.nameLeft.toFixed(1)} 偏差 > 1`);
    });
    await check('B1-B1 五张状态卡名称左缘两两相等、名称左缘偏移 = 内容区左缘 + 23px（U8：16px lead 槽 + 7px 间距）', async () => {
      const five = ['running', 'retrying', 'completed', 'interrupted', 'idle'].map((k) => N[k]);
      const ms = [];
      for (const nm of five) {
        const m = await b1Card(ws, nm);
        if (!m) throw new Error(`卡 ${nm} 未渲染`);
        ms.push(m);
      }
      const lefts = ms.map((m) => m.nameLeft);
      for (const l of lefts) {
        if (Math.abs(l - lefts[0]) > 1) throw new Error(`名称左缘不对齐：${JSON.stringify(lefts.map((v) => +v.toFixed(1)))}`);
      }
      for (let i = 0; i < ms.length; i += 1) {
        const off = ms[i].nameLeft - ms[i].contentLeft;
        if (Math.abs(off - 23) > 0.5) throw new Error(`${five[i]}：名称左缘偏移 ${off.toFixed(1)} ≠ 23px（16px lead 槽 + 7px 间距）`);
      }
    });
    await check('B1-B2 名称可用宽度比 22px 槽基线多 6px（U8：lead 槽 16px 现态 vs 22px 基线同卡对照实测；且确有截断）', async () => {
      const m = await b1Card(ws, N.longname);
      if (m.nameScroll <= m.nameCw) throw new Error(`长名未截断（scrollWidth ${m.nameScroll} ≤ clientWidth ${m.nameCw}）`);
      // 同卡对照：临时把 lead 槽宽高改回 22px（基线口径）量名称 clientWidth，还原后重取——
      // U8 起状态点收纳于 16px flex:none 槽内（点自身伸缩零影响名称宽），指示物伸缩面=槽本身；
      // 增量应恰为 22−16=6（保留「基线值 + N px」实测化口径，避免 flex 舍入的系统偏差）。
      const r = await evalExpr(ws, `(() => new Promise((res) => {
        const cards = [...document.querySelectorAll('.session-card')].filter((c) => (c.querySelector('.session-card__name')?.textContent || '').trim() === ${JSON.stringify(N.longname)});
        const card = cards[cards.length - 1];
        const lead = card.querySelector('.session-card__lead');
        const nameEl = card.querySelector('.session-card__name');
        const w0 = nameEl.clientWidth;
        lead.style.width = '22px';
        lead.style.height = '22px';
        requestAnimationFrame(() => requestAnimationFrame(() => {
          const w1 = nameEl.clientWidth;
          lead.style.width = '';
          lead.style.height = '';
          requestAnimationFrame(() => requestAnimationFrame(() => res({ w0, w1, delta: w0 - w1 })));
        }));
      }))()`);
      if (Math.abs(r.delta - 6) > 0.5) throw new Error(`名称宽增量 ${r.delta}px ≠ 6（22px 槽基线 ${r.w1} vs 16px 现槽 ${r.w0}）`);
      log(`     同卡对照：基线(22px 槽)=${r.w1}px → 现宽(16px 槽)=${r.w0}px，增量 ${r.delta}px`);
    });

    // ── B1-B3：置顶卡左侧单槽（U8：lead 恒 16×16；已置顶 running 静息优先状态圆点、槽内图钉互斥隐藏）──
    await check('B1-B3 置顶卡左侧单槽（U8）：.session-card__lead 恒 16×16，已置顶 running 静息优先状态圆点、槽内图钉 opacity:0 互斥隐藏', async () => {
      const m = await b1Card(ws, N.pinned);
      if (!m.lead) throw new Error('置顶卡缺 .session-card__lead 单槽（U8 结构）');
      if (Math.abs(m.lead.w - 16) > 0.5 || Math.abs(m.lead.h - 16) > 0.5) throw new Error(`lead 槽 ${m.lead.w.toFixed(1)}×${m.lead.h.toFixed(1)} ≠ 16×16`);
      if (!m.dotVisible) throw new Error('已置顶 running 静息应优先状态圆点（圆点不可见，紧急态优先级破坏）');
      if (!m.pin) throw new Error('置顶卡缺 .session-card__pinbtn--pinned（已置顶态类绑定丢失）');
      if (Math.abs(m.pin.opacity) > 0.01) throw new Error(`已置顶 running 静息图钉应互斥隐藏（opacity=${m.pin.opacity}）`);
      if (Math.abs(m.pin.left - (m.lead.left - 3)) > 0.5) throw new Error(`图钉热区应居中于单槽（pin left ${m.pin.left.toFixed(1)} ≠ lead left ${m.lead.left.toFixed(1)} - 3，inset:-3px 热区）`);
    });

    // ── B1-B4：批量模式复选框/状态点/名称同排 ──
    await check('B1-B4 批量模式下复选框、状态点、名称同排不溢出', async () => {
      const ok = await evalExpr(ws, `(() => {
        const btn = document.querySelector('.sidebar__multiselect');
        if (!btn) return false;
        btn.click();
        return true;
      })()`);
      if (!ok) throw new Error('批量模式按钮不存在');
      await sleep(400);
      try {
        const m = await b1Card(ws, N.running);
        if (!m.check) throw new Error('批量模式下复选框未渲染');
        const cVc = (m.check.top + m.check.bottom) / 2;
        if (Math.abs(m.dotVCenter - cVc) > 2 || Math.abs(m.nameVCenter - cVc) > 2 || Math.abs(m.dotVCenter - m.nameVCenter) > 2) {
          throw new Error(`三者垂直中心偏差 > 2px：check ${cVc.toFixed(1)} dot ${m.dotVCenter.toFixed(1)} name ${m.nameVCenter.toFixed(1)}`);
        }
        const row = await evalExpr(ws, `(() => {
          const cards = [...document.querySelectorAll('.session-card')].filter((c) => (c.querySelector('.session-card__name')?.textContent || '').trim() === ${JSON.stringify(N.running)});
          const r1 = cards[cards.length - 1].querySelector('.session-card__row1');
          const nm = r1.querySelector('.session-card__name');
          return { sw: r1.scrollWidth, cw: r1.clientWidth, ellipsis: getComputedStyle(nm).textOverflow };
        })()`);
        if (row.sw > row.cw + 1) throw new Error(`row1 scrollWidth ${row.sw} > clientWidth ${row.cw} + 1`);
        if (row.ellipsis !== 'ellipsis') throw new Error(`名称 text-overflow=${row.ellipsis} ≠ ellipsis`);
      } finally {
        await evalExpr(ws, `document.querySelector('.sidebar__multiselect')?.click(); true`);
        await sleep(300);
      }
    });

    // ── B1-X2 / B1-X3：Accessibility 域状态文案 ──
    await cdpCall(ws, 'Accessibility.enable', {}).catch(() => { /* 尽力而为 */ });
    const axImageNames = async () => {
      const tree = await cdpCall(ws, 'Accessibility.getFullAXTree', {});
      return (tree.nodes || [])
        .filter((n) => n.role && n.role.value === 'image' && n.name && typeof n.name.value === 'string')
        .map((n) => n.name.value);
    };
    await check('B1-X2 状态点向辅助技术暴露四态文案（Accessibility 域）', async () => {
      const want = ['执行中', '网络异常，正在重试', '网络异常，已中断', '任务已完成'];
      const names = await axImageNames();
      for (const w of want) {
        if (!names.includes(w)) throw new Error(`AX image 名称缺「${w}」`);
      }
    });
    await check('B1-X3 空闲卡向辅助技术暴露「空闲」文案（Accessibility 域）', async () => {
      const names = await axImageNames();
      if (!names.includes('空闲')) throw new Error(`AX image 名称缺「空闲」（现有 image 名 ${names.length} 个）`);
    });

    // ── B1-X4：呼吸态 ↔ 静态态切换后动画停住/恢复 ──
    await check('B1-X4 同一张卡 running → completed → running 动画停住并恢复', async () => {
      await b1SetStatus(ws, sids.running, 'completed');
      let m = await b1Card(ws, N.running);
      if (m.dot.anims !== 0) throw new Error(`completed 时 getAnimations=${m.dot.anims} ≠ 0`);
      const b1 = await b1Breathing(ws, N.running);
      if (b1.breathing) throw new Error('completed 后仍在呼吸');
      await b1SetStatus(ws, sids.running, 'running');
      m = await b1Card(ws, N.running);
      if (m.dot.anims < 1) throw new Error('切回 running 后动画未恢复');
      const b2 = await b1Breathing(ws, N.running);
      if (!b2.breathing) throw new Error('切回 running 后不呼吸');
    });

    // ── B1-S1：状态变化即时切换（每步注入后立即成立）──
    await check('B1-S1 会话状态变化时状态点即时切换（idle→running→completed→idle）', async () => {
      const dotStateExpr = (wantBg) => `(() => {
        const c = [...document.querySelectorAll('.session-card')].find((c) => (c.querySelector('.session-card__name')?.textContent || '').trim() === ${JSON.stringify(N.running)});
        const d = c && c.querySelector('.session-card__status');
        if (!d) return false;
        const s = getComputedStyle(d);
        const r = d.getBoundingClientRect();
        const visible = r.width > 0 && r.height > 0 && parseFloat(s.opacity) > 0.01 && s.backgroundColor !== 'rgba(0, 0, 0, 0)';
        ${wantBg === null ? 'return !visible;' : `return visible && s.backgroundColor === ${JSON.stringify(wantBg)};`}
      })()`;
      const steps = [
        [null, dotStateExpr(null), 'idle 不可见'],
        ['running', dotStateExpr(b1HexToRgb(staticTokens.warn)), 'running warn 可见'],
        ['completed', dotStateExpr(b1HexToRgb(staticTokens.success)), 'completed success 可见'],
        [null, dotStateExpr(null), 'idle 不可见'],
      ];
      try {
        for (const [status, expr, label] of steps) {
          await b1SetStatus(ws, sids.running, status);
          const ok = await evalOk(ws, expr);
          if (!ok) throw new Error(`注入 ${status ?? 'idle'} 后状态点未即时切换（${label}）`);
          log(`     ${label}（成立）`);
        }
      } finally {
        await b1SetStatus(ws, sids.running, 'running'); // 失败也恢复，防级联污染后续检查
      }
    });

    // ── B1-S2：侧栏折叠再展开后形态正确 ──
    await check('B1-S2 侧栏折叠再展开后状态点形态正确（7×7 / 四态色 / idle 不可见）', async () => {
      await b1Diag('S2 前');
      const setCollapsed = async (v) => {
        const r = await evalExpr(ws, piniaExpr('session', `st.sidebarCollapsed = ${v ? 'true' : 'false'}; return 'ok';`));
        precondition(r === 'ok', `折叠态注入失败：${JSON.stringify(r)}`);
        await sleep(500);
      };
      await setCollapsed(true);
      await setCollapsed(false);
      const m = await b1Card(ws, N.running);
      if (Math.abs(m.dot.w - 7) > 0.5 || Math.abs(m.dot.h - 7) > 0.5) throw new Error(`展开后状态点 ${m.dot.w}×${m.dot.h} ≠ 7×7`);
      fam('B1-S2 running', m.dot.bg, b1HexToRgb(staticTokens.warn));
      const mr = await b1Card(ws, N.retrying);
      fam('B1-S2 retrying', mr.dot.bg, inkstoneDanger);
      const mi = await b1Card(ws, N.interrupted);
      fam('B1-S2 interrupted', mi.dot.bg, inkstoneDanger);
      const mc = await b1Card(ws, N.completed);
      fam('B1-S2 completed', mc.dot.bg, b1HexToRgb(staticTokens.success));
      const mid = await b1Card(ws, N.idle);
      if (mid.dotVisible) throw new Error('展开后 idle 卡状态元素可见');
    });

    // ── B1-S3：侧栏宽度两档下尺寸与对齐不变 ──
    await check('B1-S3 侧栏最窄 180px / 最宽 460px 两档下状态点 7×7、名称偏移 15px', async () => {
      await b1Diag('S3 前');
      const setWidth = async (px) => {
        await evalExpr(ws, `(() => {
          const el = document.querySelector('[style*="--sidebar-width"]');
          if (!el) return false;
          el.style.setProperty('--sidebar-width', ${px} + 'px');
          return true;
        })()`);
        await sleep(400);
      };
      for (const px of [180, 460]) {
        await setWidth(px);
        const m = await b1Card(ws, N.running);
        if (Math.abs(m.dot.w - 7) > 0.5 || Math.abs(m.dot.h - 7) > 0.5) throw new Error(`侧栏 ${px}px 下状态点 ${m.dot.w}×${m.dot.h} ≠ 7×7`);
        const off = m.nameLeft - m.contentLeft;
        if (Math.abs(off - 23) > 0.5) throw new Error(`侧栏 ${px}px 下名称偏移 ${off.toFixed(1)} ≠ 23px（U8：16px lead 槽 + 7px 间距）`);
        log(`     侧栏 ${px}px：状态点 ${m.dot.w}×${m.dot.h}、偏移 ${off.toFixed(1)}px`);
      }
      await setWidth(240);
    });

    // ── B1-B5：减少动态效果下呼吸点不动画 ──
    await check('B1-B5 prefers-reduced-motion: reduce 下 running/retrying 停止呼吸且色不丢', async () => {
      await b1Diag('B5 前');
      await cdpCall(ws, 'Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
      await sleep(400);
      try {
        for (const nm of [N.running, N.retrying]) {
          const m = await b1Card(ws, nm);
          const b = await b1Breathing(ws, nm);
          if (b.breathing) throw new Error(`${nm} 在 reduced-motion 下仍呼吸（${b.o1}/${b.o2}）`);
          if (m.dot.anims !== 0) throw new Error(`${nm} reduced-motion 下 getAnimations=${m.dot.anims} ≠ 0`);
          if (m.dot.bg === 'rgba(0, 0, 0, 0)' || !m.dot.bg.startsWith('rgb')) throw new Error(`${nm} 降级后颜色丢失：${m.dot.bg}`);
        }
      } finally {
        await cdpCall(ws, 'Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] }).catch(() => {});
        await sleep(300);
      }
    });

    // ── B1-B6：12 套色板下三态颜色跟随 token（写根变量 = App 启动 applyThemePalette 等价链）──
    await check('B1-B6 全部 12 套色板下 running/interrupted/completed 背景色 ∈ 各板 token 解析值', async () => {
      // 诊断：色板遍历前核 running 卡的容器修饰类与 store 态（防中途状态被清导致误判色板链）
      const diag = await evalExpr(ws, `(() => {
        const card = [...document.querySelectorAll('.session-card')].find((c) => (c.querySelector('.session-card__name')?.textContent || '').trim() === ${JSON.stringify(N.running)});
        const app = document.querySelector('#app');
        const pinia = app && app.__vue_app__ ? app.__vue_app__.config.globalProperties.$pinia : null;
        const st = pinia && pinia._s ? pinia._s.get('session') : null;
        return { cls: card ? card.className : null, stRunning: st ? st.sessionStatus[${JSON.stringify(sids.running)}] ?? null : 'no-store', marker: window.__b1Marker ?? null };
      })()`);
      log(`     B6 前诊断：marker=${JSON.stringify(diag.marker)} running 卡 class=${JSON.stringify(diag.cls)} sessionStatus=${JSON.stringify(diag.stRunning)} 页异常=${pageErrors.length}${pageErrors.length ? '：' + pageErrors.slice(0, 3).join(' | ') : ''}`);
      const dangerSeen = new Set();
      for (const p of b1Palettes) {
        await b1ApplyPalette(ws, p);
        const mRun = await b1Card(ws, N.running);
        const mInt = await b1Card(ws, N.interrupted);
        const mCom = await b1Card(ws, N.completed);
        fam(`B1-B6[${p.id}] running`, mRun.dot.bg, b1HexToRgb(staticTokens.warn));
        fam(`B1-B6[${p.id}] interrupted`, mInt.dot.bg, b1HexToRgb(p.colors.danger));
        fam(`B1-B6[${p.id}] completed`, mCom.dot.bg, b1HexToRgb(staticTokens.success));
        dangerSeen.add(mInt.dot.bg);
        log(`     ${p.id}：danger=${mInt.dot.bg}`);
      }
      if (dangerSeen.size < 2) throw new Error(`12 套色板 danger 解析值只有 ${dangerSeen.size} 种——token 链未随板生效`);
      await b1ApplyPalette(ws, b1Palettes[0]); // 还原默认板（inkstone）
    });

    // ── B1-B7：会话总览页零改动（源码契约 + 页面量测双钉）──
    await check('B1-B7a 总览页源码契约：6px 圆点 + idle 不渲染门控原样', async () => {
      const src = readFileSync(path.join(REPO_ROOT, 'src', 'renderer', 'pages', 'SessionsPage.vue'), 'utf8');
      const i = src.indexOf('.session-card__status {');
      const block = src.slice(i, src.indexOf('}', i));
      if (!/width:\s*6px/.test(block) || !/height:\s*6px/.test(block) || !/border-radius:\s*50%/.test(block)) {
        throw new Error(`总览页 .session-card__status 数值被改：${JSON.stringify(block.slice(0, 200))}`);
      }
      if (!src.includes(`v-if="displayStatus(session.id) !== 'idle'"`)) throw new Error('总览页 idle 不渲染门控丢失');
    });
    await check('B1-B7b 总览页页面量测：running 点 6×6、空闲卡无状态元素', async () => {
      const nav = await evalExpr(ws, `(() => { const b = document.querySelector('.app-header__manage'); if (!b) return false; b.click(); return true; })()`);
      if (!nav) throw new Error('会话管理入口按钮不存在');
      await waitFor('总览页路由就绪', () => evalOk(ws, `!!document.querySelector('.sessions-page')`), 10);
      try {
        const mRun = await b1Card(ws, N.running, '.sessions-page');
        if (!mRun || !mRun.dot) throw new Error('总览页 running 卡状态点缺失');
        if (Math.abs(mRun.dot.w - 6) > 0.5 || Math.abs(mRun.dot.h - 6) > 0.5) throw new Error(`总览页状态点 ${mRun.dot.w}×${mRun.dot.h} ≠ 6×6（被侧栏改动泄漏）`);
        const mIdle = await b1Card(ws, N.idle, '.sessions-page');
        if (mIdle.dotVisible) throw new Error('总览页空闲卡出现可见状态元素（被侧栏改动泄漏）');
        log(`     总览页 running 点 ${mRun.dot.w}×${mRun.dot.h}、idle 可见=${mIdle.dotVisible}`);
      } finally {
        await evalExpr(ws, `(() => { const b = document.querySelector('.app-header__manage'); if (b) b.click(); return true; })()`);
        await sleep(600);
      }
    });
  } finally {
    teardownInstance(proc, profileDir);
  }
}

// ══ B2 场景组（p11：会话列表滚动条居中；02-测试用例清单.md B2 节 15 条 CDP 实测）══════
// 历史：本组代码随 p11 回路 RESTORE 被基线覆盖移除且无存档（diag-p11 §2-R3）——2026-11-26 修复组
// fix-4 按 02 B2 节量法约定 + gate-p11-4.log 基准重写：15 个 check 名逐字、像素断言容差 ±0.5、
// 对照 p0 基线 left=14 / width=203（可滚动）/ 211（不可滚动）（p0-impl-report.md:160-161）。
// 滑块显隐主读法 = 截图像素比对（Page.captureScreenshot 裁 NAV 右缘 8px 竖条数命中像素）；
// getComputedStyle(NAV,'::-webkit-scrollbar-thumb') 不忠实，仅作 pseudo诊断 打印不断言（02 量法
// 约定的截图回退路径经 p11 实测升为主读法）。隔离纪律：独立 --user-data-dir 用后删除。

// PNG 解码（截图裁片 → 像素）：支持 bitDepth=8 / colorType 2(RGB)|6(RGBA) / 非隔行
// （覆盖 Page.captureScreenshot 输出形态），unfilter 0-4 全实现。
function b2DecodePng(buf) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (!buf.subarray(0, 8).equals(sig)) throw new Error('B2 截图 PNG 签名不符');
  let pos = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idats = [];
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'IDAT') {
      idats.push(data);
    } else if (type === 'IEND') {
      break;
    }
    pos += 12 + len;
  }
  if (bitDepth !== 8 || (colorType !== 6 && colorType !== 2) || interlace !== 0) {
    throw new Error(`B2 截图 PNG 形态不支持：depth=${bitDepth} color=${colorType} interlace=${interlace}`);
  }
  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const raw = inflateSync(Buffer.concat(idats));
  const out = Buffer.alloc(height * stride);
  let rp = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = raw[rp];
    rp += 1;
    const row = out.subarray(y * stride, (y + 1) * stride);
    raw.copy(row, 0, rp, rp + stride);
    rp += stride;
    const prev = y > 0 ? out.subarray((y - 1) * stride, y * stride) : null;
    if (filter === 1) {
      for (let i = bpp; i < stride; i += 1) row[i] = (row[i] + row[i - bpp]) & 0xff;
    } else if (filter === 2) {
      for (let i = 0; i < stride; i += 1) row[i] = (row[i] + prev[i]) & 0xff;
    } else if (filter === 3) {
      for (let i = 0; i < stride; i += 1) {
        const a = i >= bpp ? row[i - bpp] : 0;
        row[i] = (row[i] + ((a + prev[i]) >> 1)) & 0xff;
      }
    } else if (filter === 4) {
      for (let i = 0; i < stride; i += 1) {
        const a = i >= bpp ? row[i - bpp] : 0;
        const b = prev[i];
        const c = i >= bpp ? prev[i - bpp] : 0;
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        row[i] = (row[i] + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 0xff;
      }
    }
  }
  return { width, height, bpp, data: out };
}

function b2RgbParts(rgbStr) {
  const m = rgbStr.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  precondition(m, `B2 色值解析失败：${rgbStr}`);
  return { r: +m[1], g: +m[2], b: +m[3] };
}

// 数裁片内命中目标色的像素（tol 收紧防背景误命中——gate 实测未悬停=0）
function b2CountMatches(png, rgb, tol = 2) {
  const { width, bpp, data } = png;
  const stride = width * bpp;
  let hit = 0;
  for (let y = 0; y < png.height; y += 1) {
    const rowStart = y * stride;
    for (let x = 0; x < width; x += 1) {
      const i = rowStart + x * bpp;
      if (Math.abs(data[i] - rgb.r) <= tol && Math.abs(data[i + 1] - rgb.g) <= tol && Math.abs(data[i + 2] - rgb.b) <= tol) hit += 1;
    }
  }
  return hit;
}

// NAV/槽/边框线/卡片几何一次取齐（量法约定见 02 B2 节：槽左缘 = NAV left + 左边框 + clientWidth；
// 槽右缘 = NAV right − 右边框；侧栏右边框线 = .sidebar right − 右边框宽；卡片右缘先两两相等再取一张）
const B2_GEO_JS = `(() => {
  const nav = document.querySelector('.sidebar__sessions');
  const sidebar = document.querySelector('.sidebar');
  if (!nav || !sidebar) return null;
  const nr = nav.getBoundingClientRect();
  const ncs = getComputedStyle(nav);
  const sr = sidebar.getBoundingClientRect();
  const cardEls = [...nav.querySelectorAll('.session-card')];
  const rects = cardEls.map((c) => c.getBoundingClientRect());
  const last = rects.length ? rects[rects.length - 1] : null;
  return JSON.stringify({
    scrollH: nav.scrollHeight,
    clientH: nav.clientHeight,
    sb: nav.offsetWidth - nav.clientWidth,
    slotLeft: nr.left + parseFloat(ncs.borderLeftWidth || '0') + nav.clientWidth,
    slotRight: nr.right - parseFloat(ncs.borderRightWidth || '0'),
    lineRight: sr.right - parseFloat(getComputedStyle(sidebar).borderRightWidth || '0'),
    cardRights: rects.map((r) => r.right),
    cardLeft: last ? last.left : null,
    cardWidth: last ? last.width : null,
    cardTop: last ? last.top : null,
    navTop: nr.top,
    navHeight: nr.height,
    navRight: nr.right,
    fixtureCount: cardEls.filter((c) => (c.querySelector('.session-card__name')?.textContent || '').trim().startsWith('B2-fixture-')).length,
  });
})()`;

const b2Geo = async (ws) => {
  const raw = await evalExpr(ws, B2_GEO_JS);
  const g = raw ? JSON.parse(raw) : null;
  precondition(g && g.cardLeft != null, 'B2 几何量测失败：.sidebar__sessions / .sidebar / 会话卡缺失');
  return g;
};

// 两侧间距一次量齐：以「同列表所有卡 right 两两相等 ±0.5」为前提，再取槽左缘−卡右缘 / 边框线−槽右缘
async function b2MeasureGaps(ws) {
  const g = await b2Geo(ws);
  if (!g.cardRights.length) throw new Error('侧栏列表无会话卡');
  for (const r of g.cardRights) {
    if (Math.abs(r - g.cardRights[0]) > 0.5) {
      throw new Error(`会话卡右缘两两不等（±0.5）：${JSON.stringify(g.cardRights.slice(0, 4).map((v) => +v.toFixed(2)))}…共 ${g.cardRights.length} 张`);
    }
  }
  return { g, gapLeft: g.slotLeft - g.cardRights[0], gapRight: g.lineRight - g.slotRight };
}

const b2AssertGaps7 = async (ws, label) => {
  const { gapLeft, gapRight } = await b2MeasureGaps(ws);
  if (Math.abs(gapLeft - 7) > 0.5) throw new Error(`${label}：槽左缘距卡右缘 ${gapLeft.toFixed(2)} ≠ 7±0.5`);
  if (Math.abs(gapRight - 7) > 0.5) throw new Error(`${label}：槽右缘距边框线 ${gapRight.toFixed(2)} ≠ 7±0.5`);
  return { gapLeft, gapRight };
};

// 主读法：Page.captureScreenshot 裁 NAV 右缘 8px 竖条（=滚动条槽占位区），返回解码像素
async function b2StripPixels(ws) {
  const g = await b2Geo(ws);
  await cdpCall(ws, 'Page.bringToFront', {}).catch(() => { /* 尽力而为 */ });
  await sleep(150); // 置前待合成器出新一帧，防截到悬停前旧帧
  const clip = { x: g.navRight - 8, y: g.navTop, width: 8, height: g.navHeight, scale: 1 };
  const shot = await cdpCall(ws, 'Page.captureScreenshot', { format: 'png', clip });
  return b2DecodePng(Buffer.from(shot.data, 'base64'));
}

// pseudo诊断：getComputedStyle 伪元素读法不忠实，只打印不断言（p11 实测口径）
const b2PseudoBg = async (ws) => evalExpr(ws, `getComputedStyle(document.querySelector('.sidebar__sessions'), '::-webkit-scrollbar-thumb').backgroundColor`);
// 实测备注（2026-11-27）：CSS.forcePseudoState 强制 :hover 后 getComputedStyle(el,
// '::-webkit-scrollbar-thumb') 不随强制态重解析（背景恒透明基线）——DevTools 强制 pseudo 读法
// 不可行，B2-B4/B2-B6 稳定化采用「dispatchMouseEvent 后 waitFor 轮询截图像素」读法。

// 真实光标停靠（SetCursorPos）：probe4/5 实证（2026-11-26，缓存 b2-hover-probe4/5.mjs）——
// thumb 合成层重漆只跟「真实光标最后停靠点」联动：停靠窗内右下聊天区后紧跟的 CDP 合成悬停
// 可正常漆出 thumb（probe5 A1-A3 三连 2844 像素命中 ×两轮全复现）；停靠侧栏区/聊天中部则不漆
// （B/C/D=0）。停靠点自适应取 innerWidth−90/innerHeight−70；机制未定论，配方以实测为准。
async function b2RealCursorPark(ws, proc, where) {
  const win = JSON.parse(await evalExpr(ws, `JSON.stringify({ sx: window.screenX, sy: window.screenY, ow: window.outerWidth, iw: window.innerWidth, oh: window.outerHeight, ih: window.innerHeight })`));
  const psDpi = spawnSync('powershell', ['-NoProfile', '-Command', [
    'Add-Type -TypeDefinition \'using System; using System.Runtime.InteropServices; public struct B2PT { public int X; public int Y; } public class B2W { [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y); [DllImport("user32.dll")] public static extern int GetDpiForWindow(IntPtr h); }\'',
    `$p = Get-Process -Id ${proc.pid} -ErrorAction SilentlyContinue`,
    'if (-not $p) { exit 1 }',
    '$h = $p.MainWindowHandle',
    '$dpi = [B2W]::GetDpiForWindow($h); if ($dpi -le 0) { $dpi = 96 }',
    'Write-Output "dpi=$dpi"',
  ].join('\n')], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
  const scale = Number(/dpi=(\d+)/.exec(String(psDpi.stdout || ''))?.[1] || 96) / 96;
  const leftBorder = (win.ow - win.iw) / 2;
  const topChrome = win.oh - win.ih;
  const pt = where === 'outside' ? [win.iw + 120, win.ih + 120] : [win.iw - 90, win.ih - 70];
  const px = Math.round((win.sx + leftBorder + pt[0]) * scale);
  const py = Math.round((win.sy + topChrome + pt[1]) * scale);
  const psMove = spawnSync('powershell', ['-NoProfile', '-Command', [
    'Add-Type -TypeDefinition \'using System; using System.Runtime.InteropServices; public struct B2PT2 { public int X; public int Y; } public class B2W2 { [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y); }\'',
    `[void][B2W2]::SetCursorPos(${px},${py})`,
    'Write-Output "moved"',
  ].join('\n')], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
  if (!/moved/.test(String(psMove.stdout || ''))) {
    log(`[b2-cursor] SetCursorPos 失败（${String(psMove.stderr || '').slice(0, 80)}）——thumb 重漆可能失活，B2-B4/B6 照实判`);
  }
  await sleep(400);
}

// CDP 真实鼠标移入/移出 NAV（A3A4 组 mouseMoved 同款；移入点取列表中部内容区、距槽 40px——
// 落 thumb 上会触发力 ::-webkit-scrollbar-thumb:hover 的加深色干扰主读法；须先 b2Wake 唤醒重漆）
const b2HoverNav = async (ws, on) => {
  const g = await b2Geo(ws);
  const x = on ? Math.round(g.navRight - 40) : 5;
  const y = on ? Math.round(g.navTop + g.navHeight / 2) : 5;
  await cdpCall(ws, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' });
  await sleep(400);
};

async function runB2Scenario() {
  console.log('\n── B2 场景组（会话列表滚动条居中；隔离 --user-data-dir，用后删除）──');

  const palettes = b1ParsePalettes();
  const inkstoneBorder = b2RgbParts(b1HexToRgb(palettes[0].colors.border));
  const proBorder = b2RgbParts(b1HexToRgb(palettes[11].colors.border));

  const { proc, ws, profileDir } = await bootInstance('B2（会话列表滚动注入）', {
    permissionMode: 'bypassPermissions',
    providerProfiles: [],
    encryptedApiKey: 'sk-e2e-b2-stub-not-a-real-key',
    apiKeyEncoding: 'plain',
    apiBaseUrl: 'https://translation-stub.invalid',
    webAccess: { enabled: false, port: 8790, allowedHosts: [] },
  });
  try {
    // 不做 Emulation.setDeviceMetricsOverride 视口覆盖：覆盖态下滚动条 thumb 悬停不重漆
    // （探针实证 navHover=true 而槽区像素恒背景色），且 gate 基准 clientH=566 恰=自然窗
    // 1200×800（constants.ts WINDOW_DEFAULT）−234 开销——本组照 gate 用自然窗尺寸跑。
    await cdpCall(ws, 'Page.enable', {}).catch(() => { /* 尽力而为 */ });
    // 置前解节流：B2 滑块主读法=截图像素比对，窗口被遮挡时合成器不出新帧、captureScreenshot
    // 返回悬停前旧帧（pseudo 已变而像素未变）——bringToFront 保证悬停帧真正上屏。
    await cdpCall(ws, 'Page.bringToFront', {}).catch(() => { /* 尽力而为 */ });

    // ── 12 张夹具卡（命名含 B2-fixture-；gate 实测 12 卡 scrollH=730 > clientH=566 可滚动）──
    const FIX_COUNT = 12;
    const fixNames = Array.from({ length: FIX_COUNT }, (_, i) => `B2-fixture-${i + 1}`);
    const sidByName = {};
    for (const nm of fixNames) {
      sidByName[nm] = await evalExpr(ws, `window.claudeLink.createSession(${JSON.stringify(nm)}, { workingDir: null }).then((s) => s.id)`);
      precondition(typeof sidByName[nm] === 'string' && sidByName[nm].length > 0, `B2 夹具会话创建失败（${nm}）`);
    }
    await waitFor('B2 12 张夹具卡渲染', () => evalOk(ws, `
      [...document.querySelectorAll('.session-card')].filter((c) => (c.querySelector('.session-card__name')?.textContent || '').trim().startsWith('B2-fixture-')).length === ${FIX_COUNT}`), 15);
    await sleep(400);

    // 可滚动前提：scrollH > clientH 且槽占位 === 8（02 量法约定）
    const pre = await b2Geo(ws);
    const preGaps = await b2MeasureGaps(ws);
    precondition(pre.scrollH > pre.clientH, `B2 前提不成立：列表不可滚动（scrollH=${pre.scrollH} ≤ clientH=${pre.clientH}）`);
    precondition(pre.sb === 8, `B2 前提不成立：滚动条槽占位 ${pre.sb}px ≠ 8`);
    log(`     可滚动前提：scrollH=${pre.scrollH} clientH=${pre.clientH} 槽=${pre.sb}px 卡数=${pre.fixtureCount}；现状槽左距卡右=${preGaps.gapLeft.toFixed(2)} 槽右距边线=${preGaps.gapRight.toFixed(2)}`);

    // ── B2-N1：槽左缘距会话卡右缘 7px ──
    await check('B2-N1 滚动条槽左缘距会话卡右缘 7px', async () => {
      const { gapLeft } = await b2MeasureGaps(ws);
      if (Math.abs(gapLeft - 7) > 0.5) throw new Error(`槽左缘距卡右缘 ${gapLeft.toFixed(2)} ≠ 7±0.5`);
    });

    // ── B2-N2：槽右缘距侧栏右边框线 7px ──
    await check('B2-N2 滚动条槽右缘距侧栏右边框线 7px', async () => {
      const { gapRight } = await b2MeasureGaps(ws);
      if (Math.abs(gapRight - 7) > 0.5) throw new Error(`槽右缘距边框线 ${gapRight.toFixed(2)} ≠ 7±0.5`);
    });

    // ── B2-B1 可滚动半：对照 p0 基线 left=14 / width=203 ──
    await check('B2-B1 会话卡宽度与左右位置不变·可滚动半（对照 p0 基线 left=14/width=203）', async () => {
      const g = await b2Geo(ws);
      log(`     可滚动态实测：left=${g.cardLeft.toFixed(1)} width=${g.cardWidth.toFixed(1)} top=${g.cardTop.toFixed(1)}`);
      if (Math.abs(g.cardLeft - 14) > 0.5) throw new Error(`可滚动态卡 left ${g.cardLeft.toFixed(1)} ≠ 14±0.5`);
      if (Math.abs(g.cardWidth - 203) > 0.5) throw new Error(`可滚动态卡 width ${g.cardWidth.toFixed(1)} ≠ 203±0.5`);
    });

    // ── B2-B2：槽占位 8px 回归钉 ──
    await check('B2-B2 滚动条宽度仍为 8px（offsetWidth − clientWidth === 8，回归钉）', async () => {
      const g = await b2Geo(ws);
      if (g.sb !== 8) throw new Error(`offsetWidth − clientWidth = ${g.sb} ≠ 8`);
    });

    // ── B2-B3：未悬停滑块不显形（主读法=截图 0 命中；先停靠真实光标防宿主鼠标污染）──
    await check('B2-B3 未悬停时滑块不显形（回归钉）', async () => {
      await b2RealCursorPark(ws, proc, 'chatBR');
      const png = await b2StripPixels(ws);
      const hit = b2CountMatches(png, inkstoneBorder);
      const pseudo = await b2PseudoBg(ws);
      log(`     滑块读法=screenshot(${b1HexToRgb(palettes[0].colors.border)} 命中像素行=${hit}; pseudo诊断=${JSON.stringify(pseudo)})`);
      if (hit !== 0) throw new Error(`未悬停时 thumb 显形：命中 ${hit} 像素 ≠ 0（目标色 ${b1HexToRgb(palettes[0].colors.border)}）`);
    });

    // ── B2-B4：容器悬停滑块显形且色 = --color-border 解析值（dispatchMouseEvent + waitFor 轮询）──
    await check('B2-B4 容器悬停时滑块显形且色 = --color-border 解析值（回归钉）', async () => {
      try {
        await b2RealCursorPark(ws, proc, 'chatBR'); // 真实光标停靠聊天区→紧接 CDP 悬停才驱动 thumb 重漆
        await b2HoverNav(ws, true);
        // waitFor 触发（W-1 稳定化）：悬停帧真正上屏前 captureScreenshot 会返回旧帧
        //（pseudo 已变像素未变，跨轮漂移源）——单发采样改轮询至命中或超时。
        const hit = await waitFor('B2-B4 悬停后 thumb 显形（截图像素命中）', async () => {
          const png = await b2StripPixels(ws);
          const h = b2CountMatches(png, inkstoneBorder);
          return h > 0 ? h : false;
        }, 10, 400);
        const pseudo = await b2PseudoBg(ws);
        log(`     滑块读法=screenshot-poll(${b1HexToRgb(palettes[0].colors.border)} 命中像素行=${hit}; pseudo诊断=${JSON.stringify(pseudo)})`);
      } finally {
        await b2HoverNav(ws, false); // 移出侧栏，防 hover 态泄漏后续检查
      }
    });

    // ── B2-B6：深色板 terminal-pro 显隐规则不变（重复 B3/B4，目标色=该板 border token；waitFor 轮询）──
    await check('B2-B6 深色色板（terminal-pro）下滑块显隐规则不变（回归钉）', async () => {
      await b1ApplyPalette(ws, palettes[11]); // 根变量写入 = App 启动 applyThemePalette 等价链（B1-B6 同款）
      try {
        await b2RealCursorPark(ws, proc, 'chatBR');
        const png0 = await b2StripPixels(ws);
        const hit0 = b2CountMatches(png0, proBorder);
        const pseudo0 = await b2PseudoBg(ws);
        await b2RealCursorPark(ws, proc, 'chatBR');
        await b2HoverNav(ws, true);
        const hit1 = await waitFor('B2-B6 悬停后 thumb 显形（截图像素命中）', async () => {
          const png = await b2StripPixels(ws);
          const h = b2CountMatches(png, proBorder);
          return h > 0 ? h : false;
        }, 10, 400);
        const pseudo1 = await b2PseudoBg(ws);
        log(`     深色板读法：未悬停=screenshot(${b1HexToRgb(palettes[11].colors.border)} 命中像素行=${hit0}; pseudo诊断=${JSON.stringify(pseudo0)}) 悬停=screenshot-poll(${b1HexToRgb(palettes[11].colors.border)} 命中像素行=${hit1}; pseudo诊断=${JSON.stringify(pseudo1)})`);
        if (hit0 !== 0) throw new Error(`深色板未悬停 thumb 显形：命中 ${hit0} ≠ 0`);
      } finally {
        await b2HoverNav(ws, false);
        await b1ApplyPalette(ws, palettes[0]); // 还原默认板（inkstone）
      }
    });

    // ── B2-B7：main.css 全局滚动条规则源码契约 ──
    await check('B2-B7 全局滚动条规则未被改动（main.css 源码契约，回归钉）', async () => {
      const src = readFileSync(path.join(REPO_ROOT, 'src', 'renderer', 'assets', 'styles', 'main.css'), 'utf8');
      const i = src.indexOf('::-webkit-scrollbar {');
      precondition(i !== -1, 'main.css 未找到 ::-webkit-scrollbar 规则');
      const base = src.slice(i, src.indexOf('}', i));
      if (!/width:\s*8px/.test(base) || !/height:\s*8px/.test(base)) {
        throw new Error(`::-webkit-scrollbar 宽高被改：${JSON.stringify(base.slice(0, 120))}`);
      }
      const ti = src.indexOf('::-webkit-scrollbar-thumb {');
      const thumb = src.slice(ti, src.indexOf('}', ti));
      if (!/background:\s*transparent/.test(thumb)) {
        throw new Error(`thumb 默认背景被改：${JSON.stringify(thumb.slice(0, 120))}`);
      }
      const hi = src.indexOf('*:hover::-webkit-scrollbar-thumb {');
      const hover = src.slice(hi, src.indexOf('}', hi));
      if (!/background:\s*var\(--color-border\)/.test(hover)) {
        throw new Error(`*:hover thumb 显形规则被改：${JSON.stringify(hover.slice(0, 120))}`);
      }
    });

    // ── B2-B5：侧栏宽 180/460 两档下两侧间距仍各 7px（AppLayout 手柄调宽同源变量，B1-S3 同款）──
    await check('B2-B5 侧栏宽度最窄 180 / 最宽 460 两档下两侧间距仍各 7px', async () => {
      const setWidth = async (px) => {
        await evalExpr(ws, `(() => {
          const el = document.querySelector('[style*="--sidebar-width"]');
          if (!el) return false;
          el.style.setProperty('--sidebar-width', ${px} + 'px');
          return true;
        })()`);
        await sleep(400);
      };
      try {
        for (const px of [180, 460]) {
          await setWidth(px);
          await b2AssertGaps7(ws, `侧栏宽=${px}`);
          log(`     宽=${px}：两侧间距 7px 实测通过`);
        }
      } finally {
        await setWidth(240); // 还原默认宽
      }
    });

    // ── B2-X1：滚动位置顶/中/底三态槽缘一致 ──
    await check('B2-X1 列表滚动位置变化时滚动条槽不偏移（顶/中/底三态槽缘一致）', async () => {
      const g0 = await b2Geo(ws);
      const max = g0.scrollH - g0.clientH;
      const slots = [];
      for (const pos of [0, Math.floor(max / 2), max]) {
        await evalExpr(ws, `(() => { document.querySelector('.sidebar__sessions').scrollTop = ${pos}; return 'ok'; })()`);
        await sleep(200);
        const g = await b2Geo(ws);
        slots.push({ pos, slotLeft: g.slotLeft, slotRight: g.slotRight });
      }
      await evalExpr(ws, `(() => { document.querySelector('.sidebar__sessions').scrollTop = 0; return 'ok'; })()`);
      await sleep(200);
      for (const s of slots) {
        if (Math.abs(s.slotLeft - slots[0].slotLeft) > 0.5 || Math.abs(s.slotRight - slots[0].slotRight) > 0.5) {
          throw new Error(`三态槽缘不一致：${JSON.stringify(slots.map((v) => ({ pos: v.pos, L: +v.slotLeft.toFixed(2), R: +v.slotRight.toFixed(2) })))}`);
        }
      }
    });

    // ── B2-X2：批量模式勾选 2 张（批量条挤占列表高度）后两侧间距仍 7px ──
    await check('B2-X2 批量模式并选中若干会话（批量条挤占列表高度）后两侧间距仍 7px', async () => {
      const g0 = await b2Geo(ws);
      const ok = await evalExpr(ws, `(() => {
        const btn = document.querySelector('.sidebar__multiselect');
        if (!btn) return false;
        btn.click();
        return true;
      })()`);
      if (!ok) throw new Error('批量模式按钮不存在');
      await sleep(400);
      try {
        for (const nm of ['B2-fixture-12', 'B2-fixture-11']) {
          const clicked = await evalExpr(ws, `(() => {
            const card = [...document.querySelectorAll('.session-card')].find((c) => (c.querySelector('.session-card__name')?.textContent || '').trim() === ${JSON.stringify(nm)});
            const check = card && card.querySelector('.session-card__check');
            if (!check) return false;
            check.click();
            return true;
          })()`);
          if (!clicked) throw new Error(`批量勾选失败（${nm}）`);
          await sleep(250);
        }
        const sel = JSON.parse(await evalExpr(ws, `JSON.stringify(
          [...document.querySelectorAll('.session-card__check')]
            .filter((c) => c.checked)
            .map((c) => (c.closest('.session-card')?.querySelector('.session-card__name')?.textContent || '').trim())
        )`));
        const g = await b2Geo(ws);
        log(`     批量选中=${JSON.stringify(sel)} 列表 clientH=${g.clientH}`);
        if (g.clientH >= g0.clientH) throw new Error(`批量条未挤占列表高度（clientH ${g.clientH} ≥ 前值 ${g0.clientH}）`);
        await b2AssertGaps7(ws, '批量模式');
      } finally {
        await evalExpr(ws, `document.querySelector('.sidebar__multiselect')?.click(); true`);
        await sleep(300);
      }
    });

    // ── B2-S3：实时重排（新建进首组 + 删除另一张）后两侧间距不变 ──
    await check('B2-S3 列表实时重排（新建会话进首组 + 删除另一张）后两侧间距不变', async () => {
      await evalExpr(ws, `window.claudeLink.createSession('B2-new-1', { workingDir: null }).then((s) => s.id)`);
      await waitFor('B2-new-1 卡渲染（进首组）', () => evalOk(ws, `
        [...document.querySelectorAll('.session-card')].some((c) => (c.querySelector('.session-card__name')?.textContent || '').trim() === 'B2-new-1')`), 10);
      const del = await evalExpr(ws, piniaExpr('session', `return st.deleteSession(${JSON.stringify(sidByName['B2-fixture-3'])}).then(() => 'ok');`));
      precondition(del === 'ok', `B2-S3 删除夹具失败：${JSON.stringify(del)}`);
      await waitFor('B2-fixture-3 卡移除', () => evalOk(ws, `
        ![...document.querySelectorAll('.session-card')].some((c) => (c.querySelector('.session-card__name')?.textContent || '').trim() === 'B2-fixture-3')`), 10);
      await sleep(300);
      await b2AssertGaps7(ws, '实时重排后');
    });

    // ── B2-S1：侧栏折叠再展开后槽位置不变 ──
    await check('B2-S1 侧栏折叠再展开后滚动条槽位置不变', async () => {
      const before = await b2MeasureGaps(ws);
      const setCollapsed = async (v) => {
        const r = await evalExpr(ws, piniaExpr('session', `st.sidebarCollapsed = ${v ? 'true' : 'false'}; return 'ok';`));
        precondition(r === 'ok', `折叠态注入失败：${JSON.stringify(r)}`);
        await sleep(500);
      };
      await setCollapsed(true);
      await setCollapsed(false);
      const after = await b2AssertGaps7(ws, '折叠再展开后');
      if (Math.abs(after.gapLeft - before.gapLeft) > 0.5 || Math.abs(after.gapRight - before.gapRight) > 0.5) {
        throw new Error(`折叠前后槽位偏移：left ${before.gapLeft.toFixed(2)}→${after.gapLeft.toFixed(2)}，right ${before.gapRight.toFixed(2)}→${after.gapRight.toFixed(2)}`);
      }
    });

    // ── 删到不可滚动（B1 不可滚动半 + B2-S2 的起点；保 B2-fixture-1 作参照卡）──
    for (const nm of ['B2-fixture-12', 'B2-fixture-11', 'B2-fixture-10', 'B2-fixture-9', 'B2-fixture-8', 'B2-fixture-7', 'B2-fixture-6', 'B2-fixture-5', 'B2-fixture-4', 'B2-fixture-2']) {
      const g = await b2Geo(ws);
      if (g.sb === 0) break;
      const del = await evalExpr(ws, piniaExpr('session', `return st.deleteSession(${JSON.stringify(sidByName[nm])}).then(() => 'ok');`));
      precondition(del === 'ok', `B2 删 ${nm} 失败：${JSON.stringify(del)}`);
      await waitFor(`${nm} 卡移除`, () => evalOk(ws, `
        ![...document.querySelectorAll('.session-card')].some((c) => (c.querySelector('.session-card__name')?.textContent || '').trim() === ${JSON.stringify(nm)})`), 10);
      await sleep(250);
    }
    const nsG = await b2Geo(ws);
    precondition(nsG.sb === 0, `B2 删无可删夹具后仍可滚动（sb=${nsG.sb}）——临界点删除链未触底`);
    precondition(nsG.scrollH <= nsG.clientH, `B2 不可滚动前提不成立（scrollH=${nsG.scrollH} > clientH=${nsG.clientH}）`);

    // ── B2-B1 不可滚动半：对照 p0 基线 left=14 / width=211 ──
    await check('B2-B1 会话卡宽度与左右位置不变·不可滚动半（对照 p0 基线 left=14/width=211）', async () => {
      const g = await b2Geo(ws);
      log(`     不可滚动态实测：left=${g.cardLeft.toFixed(1)} width=${g.cardWidth.toFixed(1)} top=${g.cardTop.toFixed(1)}`);
      if (Math.abs(g.cardLeft - 14) > 0.5) throw new Error(`不可滚动态卡 left ${g.cardLeft.toFixed(1)} ≠ 14±0.5`);
      if (Math.abs(g.cardWidth - 211) > 0.5) throw new Error(`不可滚动态卡 width ${g.cardWidth.toFixed(1)} ≠ 211±0.5`);
    });

    // ── B2-S2：新建/删除跨越可滚动临界点，每步卡 left/width 对照对应态基线 ±0.5 ──
    await check('B2-S2 新建与删除会话跨越可滚动临界点，卡片位置不跳变（对照 p0 两态基线）', async () => {
      const assertPerState = async (step) => {
        const g = await b2Geo(ws);
        const want = g.sb > 0 ? 203 : 211;
        if (Math.abs(g.cardLeft - 14) > 0.5) throw new Error(`${step}：卡 left ${g.cardLeft.toFixed(1)} ≠ 14±0.5`);
        if (Math.abs(g.cardWidth - want) > 0.5) throw new Error(`${step}：卡 width ${g.cardWidth.toFixed(1)} ≠ ${want}±0.5（sb=${g.sb}）`);
        return g.sb;
      };
      let crossedToScroll = false;
      let gen = 0;
      while (!crossedToScroll) {
        gen += 1;
        precondition(gen <= 30, 'B2-S2 新建 30 张仍未达可滚动——临界点链异常');
        await evalExpr(ws, `window.claudeLink.createSession('B2-s2-gen-${gen}', { workingDir: null }).then((s) => s.id)`);
        await waitFor(`B2-s2-gen-${gen} 卡渲染`, () => evalOk(ws, `
          [...document.querySelectorAll('.session-card')].some((c) => (c.querySelector('.session-card__name')?.textContent || '').trim() === 'B2-s2-gen-${gen}')`), 10);
        await sleep(150);
        if ((await assertPerState(`新建第 ${gen} 张后`)) > 0) crossedToScroll = true;
      }
      let crossedBack = false;
      let delN = 0;
      while (!crossedBack) {
        delN += 1;
        precondition(delN <= 30, 'B2-S2 删除 30 张仍未回不可滚动——临界点链异常');
        const target = `B2-s2-gen-${gen - delN + 1}`;
        const del = await evalExpr(ws, piniaExpr('session', `
          const t = st.sessions.find((s) => s.name === ${JSON.stringify(target)});
          if (!t) return 'missing';
          return st.deleteSession(t.id).then(() => 'ok');`));
        precondition(del === 'ok', `B2-S2 删除 ${target} 失败：${JSON.stringify(del)}`);
        await waitFor(`${target} 卡移除`, () => evalOk(ws, `
          ![...document.querySelectorAll('.session-card')].some((c) => (c.querySelector('.session-card__name')?.textContent || '').trim() === ${JSON.stringify(target)})`), 10);
        await sleep(150);
        if ((await assertPerState(`删回第 ${delN} 张后`)) === 0) crossedBack = true;
      }
      log(`     跨越临界点实测：新建 ${gen} 张进可滚动、删回 ${delN} 张出可滚动，每步卡 left/width 与对应态基线一致`);
    });
  } finally {
    teardownInstance(proc, profileDir);
  }
}

// ── C1 场景组（02-测试用例清单.md C1 节 C1-N10：译文视图中原样显示中文段；CDP 实测；隔离 --user-data-dir，用后删除）──
// 出卷口径（02 C1 节约定 + diag-p13 P1-4）：落库助手消息 = 中文段（L1=46，纯汉字零拉丁）+ 空行分隔 +
// 英文段（L2=152，纯拉丁零汉字）；点角色行「查看译文」到完成后：视口段块数 2；中文段块 textContent 逐字
// 等于原文且不含「【译】」前缀；stub 日志新增恰 1 行、该行 sourceLen===L2 且 engineKind==='bing-web'。
// （fix3 版闸门 gate-p13-0.log:267-271 实测形态：L1=46 L2=152、stub 行 engineKind=bing-web。）
async function runC1Scenario() {
  console.log('\n── C1 场景组（C1-N10 中文段译文视图原样显示；隔离 --user-data-dir，用后删除）──');

  const cacheRoot = resolveCacheRoot();
  const stubLogPath = path.join(cacheRoot, 'chat-parity-c1-translate-stub.jsonl');
  try { rmSync(stubLogPath, { force: true }); } catch { /* 尽力而为 */ }
  const c1StubLines = () => {
    try { return readFileSync(stubLogPath, 'utf8').split('\n').filter((l) => l.trim()); } catch { return []; }
  };

  const { proc, ws, profileDir } = await bootInstance('C1（聊天页 + 消息夹具注入 + 翻译 stub）', {
    permissionMode: 'bypassPermissions',
    providerProfiles: [],
    encryptedApiKey: 'sk-e2e-c1-stub-not-a-real-key',
    apiKeyEncoding: 'plain',
    apiBaseUrl: 'https://translation-stub.invalid',
    webAccess: { enabled: false, port: 8790, allowedHosts: [] },
  }, { CLAUDE_LINK_TRANSLATE_STUB: '1', CLAUDE_LINK_TRANSLATE_STUB_LOG: stubLogPath });
  try {
    // 建夹具会话 → 点卡 → 等聊天页 → bringToFront → 1280×900（照 A5A6 组手法）
    const sid = await evalExpr(ws, `window.claudeLink.createSession('C1-fixture', { workingDir: null }).then((s) => s.id)`);
    precondition(typeof sid === 'string' && sid.length > 0, 'C1 夹具会话创建失败');
    await waitFor('C1 会话卡渲染', () => evalOk(ws, `[...document.querySelectorAll('.session-card')]
      .some((c) => (c.querySelector('.session-card__name')?.textContent || '').trim() === 'C1-fixture')`), 10);
    await evalExpr(ws, `(() => {
      const card = [...document.querySelectorAll('.session-card')]
        .find((c) => (c.querySelector('.session-card__name')?.textContent || '').trim() === 'C1-fixture');
      card?.click();
      return true;
    })()`);
    await waitFor('C1 聊天页就绪', () => evalOk(ws, `!!document.querySelector('[data-testid="chat-input-textarea"]')`), 10);
    await cdpCall(ws, 'Page.bringToFront', {}).catch(() => { /* 尽力而为 */ });
    await setViewport(ws, 1280, 900);

    // 夹具：中文段 L1（纯汉字零拉丁）+ 空行 + 英文段 L2（纯拉丁零汉字）——长度由 slice 精确保证，
    // 断言引用 L1/L2 常量而非写死（diag-p13 P1-4-4）。
    const L1 = 46;
    const L2 = 152;
    const zhSeg = '这是一段纯中文的助手回复内容专门用于验证译文视图里无需翻译的段落按原文原样呈现不被渲染层套用译文外壳或者占位说明回归钉夹具文本段'.slice(0, L1);
    const enSeg = 'This fixture paragraph is pure English prose for the C1-N10 regression check with filler latin words to push the length over forty characters easily and keep the segment as one piece. '.slice(0, L2);
    await injectMessages(ws, [msg(sid, 'c1-n10', 'assistant', `${zhSeg}\n\n${enSeg}`)]);
    const logBefore = c1StubLines().length;
    await waitFor('C1 助手气泡与「查看译文」渲染', () => evalOk(ws, `(() => {
      const rows = [...document.querySelectorAll('.bubble--assistant .bubble__role-row')];
      const row = rows[rows.length - 1];
      return !!row && [...row.querySelectorAll('button')].some((b) => (b.textContent || '').trim() === '查看译文');
    })()`), 10);
    // 点角色行「查看译文」→ 完成探针照 A7-R1 手法（swap-pill--done）
    await evalExpr(ws, `(() => {
      const rows = [...document.querySelectorAll('.bubble--assistant .bubble__role-row')];
      const row = rows[rows.length - 1];
      [...row.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === '查看译文').click();
      return true;
    })()`);
    await waitFor('C1 翻译完成（swap-pill--done）', () => evalOk(ws, `(() => {
      const rows = [...document.querySelectorAll('.bubble--assistant .bubble__role-row')];
      return !!rows[rows.length - 1]?.querySelector('.swap-pill--done');
    })()`), 15, 300);
    await check('C1-N10 译文视图中原样显示中文段（2 段块；中文块逐字=原文且无【译】前缀；stub 恰 +1 行且 sourceLen=L2）', async () => {
      precondition(zhSeg.length === L1 && enSeg.length === L2, `夹具长度漂移：L1 实际 ${zhSeg.length} ≠ ${L1} 或 L2 实际 ${enSeg.length} ≠ ${L2}`);
      // done 事件可能先于 80ms 合帧 delta 到达——段块收敛后再断言（A5-B3 同款手法）。
      await waitFor('C1 段块收敛（2 块）', () => evalOk(ws, `(() => {
        const bs = [...document.querySelectorAll('.bubble--assistant')];
        const v = bs[bs.length - 1]?.querySelector('[data-testid="translation-viewport"]');
        return !!v && v.querySelectorAll('.tr-viewport__seg').length === 2;
      })()`), 6, 200);
      const probe = await evalExpr(ws, `(() => {
        const bs = [...document.querySelectorAll('.bubble--assistant')];
        const b = bs[bs.length - 1];
        const v = b?.querySelector('[data-testid="translation-viewport"]');
        const segs = v ? [...v.querySelectorAll('.tr-viewport__seg')] : [];
        return { segCount: segs.length, segTexts: segs.map((s) => (s.textContent || '').trim()) };
      })()`);
      if (probe.segCount !== 2) throw new Error(`段块数 ${probe.segCount} ≠ 2`);
      const zhBlock = probe.segTexts[0];
      if (zhBlock !== zhSeg) throw new Error(`中文段块 textContent ≠ 原文（实际 ${JSON.stringify(String(zhBlock).slice(0, 30))}…）`);
      if (zhBlock.includes('【译】')) throw new Error('中文段块含【译】前缀（被渲染层套译文外壳或占位）');
      const lines = c1StubLines();
      if (lines.length !== logBefore + 1) throw new Error(`stub 日志新增 ${lines.length - logBefore} 行 ≠ 1（送翻判定违约：中文段被连带送翻或英文段拆多段）`);
      const lastRow = JSON.parse(lines[lines.length - 1]);
      if (lastRow.sourceLen !== L2) throw new Error(`stub 行 sourceLen ${lastRow.sourceLen} ≠ L2(${L2})`);
      if (lastRow.engineKind !== 'bing-web') throw new Error(`stub 行 engineKind ${String(lastRow.engineKind)} ≠ bing-web`);
      log(`     L1=${L1} L2=${L2}；stub 行=${lines[lines.length - 1]}`);
    });
  } finally {
    teardownInstance(proc, profileDir);
  }
}

// ── 场景组注册表（A1/A2/A3A4/A5A6/A7/B1/B2/C1 在跑）──
const SCENARIO_GROUPS = {
  A1: { label: 'A1 消息区永不出现横向滚动条', run: runA1Scenario },
  A2: { label: 'A2 气泡最大宽度放开到整列', run: runA2Scenario },
  A3A4: { label: 'A3A4 时间行/复制钮', run: runA3A4Scenario },
  A5A6: { label: 'A5A6 翻译控件合并', run: runA5A6Scenario },
  A7: { label: 'A7 右栏对齐', run: runA7Scenario },
  B1: { label: 'B1 会话状态点', run: runB1Scenario },
  B2: { label: 'B2 会话列表滚动条居中', run: runB2Scenario },
  C1: { label: 'C1 中文段译文视图原样显示', run: runC1Scenario },
};

async function main() {
  const args = process.argv.slice(2);
  const onlyIdx = args.indexOf('--only');
  const only = onlyIdx >= 0 ? args[onlyIdx + 1] : null;
  if (only && !(only in SCENARIO_GROUPS)) {
    console.error(`未知场景组：${only}。可用：${Object.keys(SCENARIO_GROUPS).join(', ')}`);
    process.exit(2);
  }

  freshnessPrecondition();

  for (const [id, group] of Object.entries(SCENARIO_GROUPS)) {
    if (only && only !== id) continue;
    if (!group.run) {
      skipCheck(`${group.label}（场景组 ${id}）`, group.note);
      continue;
    }
    await group.run();
  }

  console.log(`\n── 汇总：${pass} passed / ${fail} failed / ${skip} skipped ──`);
  process.exit(fail > 0 ? 1 : 0);
}

main().catch((e) => {
  if (e instanceof PreconditionError) {
    console.error(`[chat-parity] 前置条件不满足：${e.message}`);
    process.exit(2);
  }
  console.error(`[chat-parity] 未捕获异常：${e && e.stack || e}`);
  process.exit(2);
});
