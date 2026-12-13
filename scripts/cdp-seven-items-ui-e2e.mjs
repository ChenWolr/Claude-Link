// scripts/cdp-seven-items-ui-e2e.mjs
// 七项修复与后台子代理（A1–A7，plan docs/plans/2026-12-05-seven-items-fix-and-bg-subagent-plan.md）
// 收尾集成点 A8-INTEGRATE 交付的隔离真窗 CDP E2E 套件：桌面端 UI 几何与真实指针/键盘聚焦
// （A1/A5/A6/A7）+ 网页端子套件（A4-20/21、A7-09 网页半边）。
//
// 用法：
//   node scripts/cdp-seven-items-ui-e2e.mjs              # 全量 desktop + web
//   node scripts/cdp-seven-items-ui-e2e.mjs --group=desktop   # 仅桌面域
//   node scripts/cdp-seven-items-ui-e2e.mjs --group=web       # 仅网页端子套件
//
// 点清单（对齐 02-test-cases.md §3.3 真窗/CDP/双端验证表）：
//   A1-01/02/03/07/09  编辑钮与复制钮同行左邻像素几何 + 短气泡不折行 + 流式中编辑态取消复原
//   A5-03/04/05        行为页两下拉右缘齐平 ≤1px + 窄窗零溢出 + 同页数值框零回归
//   A5-07（桌面+网页）  快速连续切换两下拉并切出切回/刷新重进：回显=最后一次保存的去括号
//                      选项、右缘齐平差 ≤1px 无布局漂移（R1-P2-03，round-002 F3 补载体）
//   A6-01/02/04        翻译说明零残留 / 零空 <p> / 探针双钮与结果反馈保留
//   A7-01~08           置顶×运行态互斥显隐（真实鼠标点选移开不留焦盖灯 / 真实键盘 Tab
//                      聚焦临时显图钉 / 悬停显图钉移出复显 / 单槽几何不变）
//   A4-20              网页端非安全 http:// 上下文：后台任务条/触发头渲染、零 secure-only
//                      报错、单停与全部停止经统一后端接口（CHAT_STOP_TASK 结构化回包）
//   A4-21              网页端刷新重连：持久化唤醒触发头与「已停止」真实终态还原、桥接只读
//                      停止禁用（bridge_readonly 纵深拦截）
//   A7-09(web 半边)    网页端侧栏呼吸灯/图钉互斥零叠影（与桌面同源组件；真实驻留期刷新
//                      重连呼吸灯由受控真实 CLI 冒烟承担——本套件零真实计费纪律）
//
// 隔离红线（仓库 AGENTS.md）：桌面实例独立临时 --user-data-dir（缓存根 CLAUDE_LINK_CACHE_ROOT
// 下 mkdtempSync 自举、finally 删除），网页端子套件 ISO 自举同源（web-access-e2e 同款纪律）；
// 全程零写入用户真实配置/真实 DB；零真实计费（不发送真实回合、供应商/消息全部 pinia/DB 播种）。
// 退出码：0=全过 / 1=存在回归（断言失败）/ 2=环境不满足（产物缺失、端口占用、启动失败）。
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

// ── 端口分配（既有套件惯例：独立端口防跨 profile 污染；被占用即 exit 2）──
const DESKTOP_CDP_PORT = 9352;      // 桌面 Electron 实例
const WEB_APP_CDP_PORT = 9223;      // 网页端子套件 Electron（对齐 web-access 惯例）
const WEB_CHROME_CDP_PORT = 9224;   // 网页端子套件 headless Chrome（对齐 web-access 惯例）

const REPO_ROOT = path.resolve(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const MAIN_OUT = path.join(REPO_ROOT, 'out', 'main', 'index.js');
const RENDERER_OUT = path.join(REPO_ROOT, 'out', 'renderer');
const ELECTRON_EXE = path.join(REPO_ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
// 隔离红线：临时目录一律落缓存根（CLAUDE_LINK_CACHE_ROOT 优先，缺省 <系统临时目录>/claude-link-cache，
// 源码零本机用户名与盘符字面，跨机可移植）。
const CACHE_ROOT = process.env.CLAUDE_LINK_CACHE_ROOT || path.join(os.tmpdir(), 'claude-link-cache');
// R5-M-05（round-002 FIX-D）：日志输出行本地路径脱敏——自 cdp-five-items-enhancements-e2e.mjs:73-84
// 同族 helper 原样移植（其源自 R2-F-M-3）：仓库绝对路径转仓库相对、用户临时/配置目录转
// %TEMP%/%APPDATA%/%LOCALAPPDATA% 占位（证据日志零本机用户名与盘符字面，跨机可移植）。
function disp(p) {
  let s = String(p ?? '');
  const tmp = process.env.TEMP || process.env.TMP || os.tmpdir();
  if (tmp) s = s.split(tmp).join('%TEMP%');
  const appdata = process.env.APPDATA;
  if (appdata) s = s.split(appdata).join('%APPDATA%');
  const local = process.env.LOCALAPPDATA;
  if (local) s = s.split(local).join('%LOCALAPPDATA%');
  const home = os.homedir();
  if (home) s = s.split(home).join('~');
  if (REPO_ROOT && s.startsWith(REPO_ROOT + path.sep)) s = s.slice(REPO_ROOT.length + 1);
  else if (s === REPO_ROOT) s = '.';
  return s;
}

let pass = 0;
let fail = 0;
const log = (m) => console.log(`[seven-items-e2e] ${m}`);
// FF-05/P2-01：结构层判据辅助——剥注释后匹配真实门。注释里复述 `bridgePlatform == null` /
// `bridge_readonly` 曾让「删掉真实门仍假绿」（审查实证）；两处必须在剥注释后的源码上匹配。
function stripCodeComments(text) {
  return String(text).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}
function checkOutput() {
  return { pass, fail };
}
function check(name, fn) {
  return (async () => {
    try { await fn(); pass++; log(`  ✅ ${name}`); return true; }
    catch (e) { fail++; log(`  ❌ ${name} — ${e.message}`); return false; }
  })();
}

// ══ 真实 CLI 家目录隔离守卫（round-002 F4，R1-P2-04）════════════════════════
// 缺陷（review round-001 R1-P2-04）：套件只隔离应用 --user-data-dir，未隔离真实 CLI 家目录
// → 真实 CLI 的 transcript 项目目录落进用户真实 ~/.claude/projects/（实证残留）。
// 修复：spawn 应用 env 注入 CLAUDE_CONFIG_DIR=<ISO_ROOT>/claude-home（应用经 buildSpawnEnv
// 的 { ...process.env } 起底透传给子 CLI），守卫分运行前快照/运行后对账两步：
//   · guardBefore：只读列举真实 ~/.claude/projects/ 目录名集合 + 各目录内条目数快照
//   · guardAfter：① 不得出现新目录（含以本次 ISO 夹具路径 munge 出的目录名）；
//                 ② 固定名残留目录内不得新增文件（web-access/turn-sync 残留已存在的口径）；
//                 ③ 隔离目录内出现 projects/ 即证明 transcript 落在隔离家目录。
function realClaudeProjectsDir() {
  return path.join(process.env.USERPROFILE || os.homedir(), '.claude', 'projects');
}
// 与 CLI 落盘同源（src/shared/effort-truth.ts mungeProjectDirName）：cwd 逐字符非 [A-Za-z0-9] → '-'。
function mungeProjectDirName(cwd) {
  return cwd.replace(/[^A-Za-z0-9]/g, '-');
}
function snapshotRealProjects() {
  const root = realClaudeProjectsDir();
  const snap = {};
  try {
    for (const name of readdirSync(root)) {
      try { snap[name] = readdirSync(path.join(root, name)).length; } catch { snap[name] = -1; }
    }
  } catch { /* 真实 projects 根不存在 = 空快照 */ }
  return snap;
}
function diffRealProjects(before, fixtureDirs, label) {
  const after = snapshotRealProjects();
  const mungePrefix = mungeProjectDirName(CACHE_ROOT);
  const expectedNames = fixtureDirs.map((d) => mungeProjectDirName(d));
  // 泄漏判定（双口径取并集）：夹具 munge 名精确命中，或新增目录名落在缓存根 munge 前缀下
  //（套件全部夹具目录都在 CACHE_ROOT 下——桌面组夹具 cwd 同样覆盖）。
  const isLeakName = (k) => expectedNames.includes(k) || k.startsWith(mungePrefix);
  const leakedNew = Object.keys(after).filter((k) => !(k in before));
  const leakedGrown = Object.keys(after).filter((k) => k in before && before[k] >= 0 && after[k] > before[k]);
  const hitNew = leakedNew.filter(isLeakName);
  const hitGrown = leakedGrown.filter(isLeakName);
  log(`[claude-home-guard ${label}] before=${Object.keys(before).length} after=${Object.keys(after).length} 新增=${leakedNew.length}（夹具名命中=${hitNew.length}）增长=${leakedGrown.length}（夹具名命中=${hitGrown.length}）`);
  if (hitNew.length > 0) throw new Error(`真实 ~/.claude/projects/ 出现本次夹具新目录：${hitNew.join(', ')}（CLI 家目录隔离失效）`);
  if (hitGrown.length > 0) throw new Error(`真实 ~/.claude/projects/ 残留目录新增文件：${hitGrown.join(', ')}（CLI 家目录隔离失效）`);
  return after;
}
class PreconditionError extends Error {}

// ══ 通用 CDP 基元（形态对齐 cdp-ui-polish-8items-e2e.mjs）════════════════════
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
async function pressTab(ws) {
  await cdpCall(ws, 'Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 });
  await cdpCall(ws, 'Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 });
  await sleep(300);
}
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
// ══ 环境自举 ═════════════════════════════════════════════════════════════
if (!existsSync(CACHE_ROOT)) mkdirSync(CACHE_ROOT, { recursive: true });
const ISO_ROOT = mkdtempSync(path.join(CACHE_ROOT, 'claude-link-seven-items-e2e-'));
const ISO_APP_DIR = path.join(ISO_ROOT, 'app');
// G3 修复（R1-W-03 + M-W02）：桌面真窗夹具 DB（隔离 --user-data-dir 内，用后随 ISO_ROOT 删除）。
const DESKTOP_DB_PATH = path.join(ISO_APP_DIR, 'claude-link.db');
// 网页端子套件 ISO（web-access 同款：app userData + chrome userData 分目录）
const WEB_DIR = path.join(ISO_ROOT, 'web');
const WEB_APP_DIR = path.join(WEB_DIR, 'app');
const WEB_CHROME_DIR = path.join(WEB_DIR, 'chrome');
const WEB_FIXTURE_DIR = path.join(WEB_DIR, 'fixture');
const WEB_CONFIG_PATH = path.join(WEB_APP_DIR, 'claude-link-config.json');
const WEB_DB_PATH = path.join(WEB_APP_DIR, 'claude-link.db');
// 真实 CLI 家目录隔离根（R1-P2-04）：随 ISO_ROOT teardown 一并删除。
const ISO_CLAUDE_HOME = path.join(ISO_ROOT, 'claude-home');
// CLI 启动门槛：全新 config dir 缺 hasCompletedOnboarding/凭据 → CLI 报「Not logged in」拒跑
//（F1 smoke-iso 实测）。R2-P2-01（round-003 F1）：底稿改合成最小形态——零真实 ~/.claude.json
// 读取（旧整文件复制会把用户私有 CLI 配置与本机路径带进临时目录）；settings.json 仅从用户真实
// ~/.claude/settings.json 白名单摘取 CLI 起跑必需 env 键（值原样透传、零落日志）+ 合成思考/
// 自更新键。真实 settings.json 缺失或摘不到 ANTHROPIC_API_KEY 时置 claudeHomeSeedUsable=false，
// 依赖真实 CLI 回合的用例按既有 SKIP 口径降级（.invalid stub 播种、不依赖真实推理的用例照常跑）。
// 实测（F5 报告）：全新合成底稿下真实 CLI 2.1.280 正常回合并派发后台子 Agent——无 Not logged in。
const SEED_CLAUDE_JSON = {
  numStartups: 1,
  hasCompletedOnboarding: true,
  lastOnboardingVersion: '2.1.280',
  migrationVersion: 1,
  userID: '0'.repeat(64),
  machineID: '0'.repeat(64),
  firstStartTime: '2026-01-01T00:00:00.000Z',
  tipsHistory: {},
  projects: {},
};
// settings.json 只摘真实配置里 CLI 起跑必需的 env 键（键名清单见上注记；值不打印）。
const SETTINGS_ENV_KEYS_REQUIRED = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_DEFAULT_FABLE_MODEL',
];
// 恒合成键（非凭据非本机信息）：MAX_THINKING_TOKENS=CLI 思考门槛触发；DISABLE_AUTOUPDATER=1
// 禁 CLI 自更新（J11 裁定⑤：冒烟期间实测 npm 全局启动垫片被自更新检查重写）。
const SYNTHETIC_SETTINGS_ENV = { MAX_THINKING_TOKENS: '60000', DISABLE_AUTOUPDATER: '1' };
let claudeHomeSeedUsable = true;
function seedIsoClaudeHome() {
  mkdirSync(ISO_CLAUDE_HOME, { recursive: true });
  writeFileSync(path.join(ISO_CLAUDE_HOME, '.claude.json'), JSON.stringify(SEED_CLAUDE_JSON), 'utf8');
  let pickedCount = 0;
  try {
    const realSettings = JSON.parse(readFileSync(path.join(process.env.USERPROFILE || os.homedir(), '.claude', 'settings.json'), 'utf8'));
    const synthetic = { env: {} };
    for (const key of SETTINGS_ENV_KEYS_REQUIRED) {
      if (realSettings?.env?.[key] !== undefined) { synthetic.env[key] = realSettings.env[key]; pickedCount++; }
    }
    for (const [k, v] of Object.entries(SYNTHETIC_SETTINGS_ENV)) synthetic.env[k] = v;
    if (!synthetic.env.ANTHROPIC_API_KEY) {
      claudeHomeSeedUsable = false;
      log(`[iso-seed] 缺 ANTHROPIC_API_KEY（真实 settings.json 无该键）——依赖真实 CLI 回合的用例将按 SKIP 口径降级，.invalid stub 播种用例照常跑`);
    }
    writeFileSync(path.join(ISO_CLAUDE_HOME, 'settings.json'), JSON.stringify(synthetic, null, 2), 'utf8');
  } catch (e) {
    claudeHomeSeedUsable = false;
    log(`[iso-seed] 缺 settings.json 底稿（真实 settings.json 不可读：${disp(String(e.message)).slice(0, 100)}）——依赖真实 CLI 回合的用例将按 SKIP 口径降级`);
  }
  log(`[iso-seed] 隔离家目录底稿=合成最小形态（.claude.json 结构键占位 + settings.json 摘取 ${pickedCount}/${SETTINGS_ENV_KEYS_REQUIRED.length} 枚白名单 env 键 + ${Object.keys(SYNTHETIC_SETTINGS_ENV).length} 枚合成键，值不落日志）`);
}
function spawnEnvWithIsoClaudeHome() {
  return { ...process.env, CLAUDE_CONFIG_DIR: ISO_CLAUDE_HOME };
}

let appProc = null;
let webElectronProc = null;
let webChromeProc = null;
let webPort = 0;
let webToken = '';
let cleaned = false;
function teardown() {
  if (cleaned) return;
  cleaned = true;
  for (const [name, proc] of [['desktop', appProc], ['web-electron', webElectronProc], ['web-chrome', webChromeProc]]) {
    if (proc?.pid && proc.exitCode === null) {
      try { spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { encoding: 'utf8', windowsHide: true, timeout: 20000 }); } catch { /* 尽力而为 */ }
    }
  }
  // R3-M-01 + P3-03：rmSync 原生重试（maxRetries:6 × retryDelay:500ms）覆盖进程退出后的短暂
  // EBUSY/EPERM 占用窗；目录被活进程占为 cwd 时 0-2ms 即抛 EBUSY，原生重试几乎无效——外层再加
  // 有总上限的目录级 EBUSY 重入。失败不阻塞退出，最终失败仍打印醒目残留路径行（留人工清理）。
  rmIsoDirWithBusyReentry(ISO_ROOT, 'iso-teardown');
}
// 同步 sleep（exit handler 内不可 await）：Atomics.wait 阻塞当前线程指定毫秒。
function syncSleepMs(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { /* 平台不支持则退化为不等待 */ }
}
// P3-03：目录级 EBUSY/EPERM 有界重入——外层总上限 8s，每次内层调用自带原生重试。
// 仅对 EBUSY/EPERM 重入；其它错误（如 ENOENT 已删）不吞。最终失败只告警不抛（非致命退出）。
function rmIsoDirWithBusyReentry(dir, label, totalCapMs = 8000, retryDelayMs = 500) {
  const deadline = Date.now() + totalCapMs;
  let lastErr = null;
  for (;;) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 500 });
      log(`  [${label}] 隔离目录已删除：${disp(dir)}`);
      return;
    } catch (e) {
      const code = e && (e.code || String(e.message).match(/EBUSY|EPERM/)?.[0]);
      if ((code === 'EBUSY' || code === 'EPERM' || /EBUSY|EPERM/.test(String(e.message))) && Date.now() < deadline) {
        lastErr = e;
        syncSleepMs(retryDelayMs);
        continue;
      }
      lastErr = e;
      break;
    }
  }
  log(`⚠️ [${label}] 临时目录删除失败（不阻塞退出，残留于 ${disp(dir)}）：${String(lastErr?.message).slice(0, 160)}`);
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
    throw new PreconditionError('out/main/index.js 或 electron.exe 缺失——先 npm run build');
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
    log('out/ 落后于 src 最新 → npm run build');
    const r = spawnSync('npm run build', { shell: true, stdio: 'inherit', windowsHide: true, timeout: 600000, cwd: REPO_ROOT });
    if (r.error || r.status !== 0) throw new PreconditionError(`npm run build 失败（status=${r.status ?? 'N/A'}）`);
  }
}
async function getPageTarget(port) {
  const resp = await fetch(`http://127.0.0.1:${port}/json`);
  const ts = await resp.json();
  return ts.find((t) => t.type === 'page') ?? null;
}
async function connectWs(port, label) {
  const target = await waitFor(`${label} CDP page target`, () => getPageTarget(port).catch(() => null), 90000, 500);
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve); ws.addEventListener('error', () => reject(new Error('WS connect failed'))); });
  return ws;
}
// ── 桌面实例自举（独立临时 --user-data-dir；端口独占；零真实计费——不发真实回合）──
// R2-P2-07（round-003 F1）端口等待共享助手：残留两态——① 僵尸 socket（占用 PID 进程已查无，
// netstat 孤儿句柄滞留，复审观测「一两分钟后消失」）→ 延长等待（180s 上限，无进程可拒绝/清理）；
// ② 活进程占用 → 指令 20s 窗口后按本套件既有语义拒绝复用（绝不终止，疑似用户真实实例）。
// 轮询间隔 500ms；发生过等待打印 [port-wait] 行；超时抛既有 PreconditionError（exit 2 语义）。
// R3-M-02/P3-04 判活精确化：tasklist /FI 可能把 "PID eq 04" 解释为 4（实测返回 System 的 4 行）；
// 注意：旧「整段输出包含 PID 字符串」在 /NH 文本 "System ... 4 ... 20 K" 下对目标 04 同样返 false，
// 即「04」并非旧逻辑失败样本（纠正旧注释/报告的相反叙述）。真正缺陷是「名字/内存列含目标数字但
// PID 列不同」（如 "SomeApp004.exe","1234"）旧子串判活会误判存活——改用 /FO CSV /NH 逐行解析，
// 按第 2 列去引号后字符串全等判活；失败（error/status 非 0/signal）按存活保守处理（P3-04）。
function pidExistsSvItems(pid) {
  let r;
  try {
    r = spawnSync('tasklist.exe', ['/FI', `PID eq ${pid}`, '/NH', '/FO', 'CSV'], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
  } catch { return true; } // 同步抛错 → 探测不可用按存活保守处理
  // 探测失败：spawnSync 报 error、被 signal 终止、status 非 0（正常 tasklist 为 0）→ 保守存活。
  if (r?.error || r?.signal || (typeof r?.status === 'number' && r.status !== 0)) return true;
  const out = r?.stdout ?? '';
  return String(out).split(/\r?\n/).some((line) => {
    const m = line.match(/^\s*"[^"]*","(\d+)"/);
    return !!m && m[1] === String(pid);
  });
}
async function waitPortIdleSevenItems(port, what) {
  const waitStart = Date.now();
  let lastProgressLog = 0;
  for (;;) {
    const occupied = findListenerPids(port);
    if (occupied === null) throw new PreconditionError('netstat 校验手段不可用');
    if (occupied.length === 0) {
      if (Date.now() - waitStart > 500) log(`[port-wait] ${port} 等待 ${Date.now() - waitStart}ms 后空闲`);
      return;
    }
    const waited = Date.now() - waitStart;
    const alivePids = occupied.filter((pid) => pidExistsSvItems(pid));
    if (alivePids.length === 0) {
      // 僵尸 socket 残留：等待 OS 收尾。
      if (waited > 180_000) throw new PreconditionError(`端口 ${port}（${what}）的僵尸监听条目（PID ${occupied.join(',')}，进程均已不存在）等待 180s 未清——OS 孤儿句柄清理异常，请人工核查`);
      if (waited - lastProgressLog >= 10_000) { lastProgressLog = waited; log(`[port-wait] ${port} 僵尸监听条目（PID ${occupied.join(',')}，进程已死）等待中 ${waited}ms…`); }
    } else if (waited > 20_000) {
      throw new PreconditionError(`端口 ${port}（${what}）等待 20s 后仍被活进程 PID ${alivePids.join(',')} 占用——拒绝复用（防跨 profile 污染），请先释放`);
    }
    await sleep(500);
  }
}
async function bootDesktop() {
  ensureBuildFresh();
  // R2-P2-07（round-003 F1）端口等待：上一条套件 teardown 返回 ≠ 端口已释放（Electron 收尾残留，
  // 编排器电池/门禁两处观测）——以「端口无监听」为准；本套件无自动清理（占用即拒绝复用，防跨
  // profile 污染既有语义不变），等待期内占用进程不终止。
  await waitPortIdleSevenItems(DESKTOP_CDP_PORT, '桌面 Electron 9352');
  mkdirSync(ISO_APP_DIR, { recursive: true });
  // R1-P2-04（F4）：真实 CLI 家目录隔离——CLAUDE_CONFIG_DIR 指向 ISO 隔离家目录，应用经
  // buildSpawnEnv（{ ...process.env } 起底）透传给子 CLI，transcript/配置读写全落隔离目录。
  appProc = spawn(ELECTRON_EXE, ['.', `--user-data-dir=${ISO_APP_DIR}`, `--remote-debugging-port=${String(DESKTOP_CDP_PORT)}`], {
    cwd: REPO_ROOT, stdio: 'ignore', windowsHide: true, env: spawnEnvWithIsoClaudeHome(),
  });
  const ws = await connectWs(DESKTOP_CDP_PORT, 'desktop');
  await waitFor('preload bridge', async () => (await evalExpr(ws, `typeof window.claudeLink === 'object'`)) === true, 20000, 500);
  log(`桌面隔离实例就绪 PID=${appProc.pid} user-data-dir=${disp(ISO_APP_DIR)}`);
  return ws;
}
async function waitAppReady(ws) {
  await waitFor('渲染层挂载（#app 子节点）', async () => evalExpr(ws,
    `(() => { const a = document.querySelector('#app'); return !!a && a.children.length > 0; })()`), 30000, 400);
}

// ── 设置页导航助手（形态对齐 cdp-ui-polish-8items-e2e.mjs）──
async function clickSelector(ws, sel) {
  const ok = await evalExpr(ws, `(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.click(); return true; })()`);
  if (!ok) throw new Error(`点击目标不存在：${sel}`);
}
async function clickSnavTab(ws, tabId) {
  const ok = await evalExpr(ws, `(() => {
    const btn = document.querySelector('#cfg-tab-${tabId}');
    if (!btn) return false; btn.click(); return true;
  })()`);
  if (!ok) throw new Error(`设置导航项不存在：cfg-tab-${tabId}`);
  await sleep(350);
}
async function enterConfig(ws, tab = null) {
  const hasLink = await evalExpr(ws, `!!document.querySelector('.settings-link')`);
  if (hasLink) await clickSelector(ws, '.settings-link');
  else await evalExpr(ws, `(() => { location.hash = '#/config'; return true; })()`);
  await waitFor('settings-frame 舞台挂载', async () => evalExpr(ws, `!!document.querySelector('.settings-frame')`), 10000, 300);
  if (tab) await clickSnavTab(ws, tab);
  await sleep(300);
}
async function backToChat(ws) {
  await clickSelector(ws, '[data-testid="settings-nav-back"]');
  await waitFor('回到聊天路由', async () => evalExpr(ws, `location.hash === '#/' || location.hash === ''`), 8000, 300);
  await sleep(400);
}
async function newSession(ws) {
  await clickSelector(ws, '.new-button');
  await sleep(500);
}
// ── 消息播种（U2 同款形态：pinia 直设 st.messages，零真实回合）──
async function seedMessage(ws, sid, fields) {
  await storeDo(ws, 'session', `
    const base = { id: ${JSON.stringify(fields.id)}, sessionId: ${JSON.stringify(sid)}, role: ${JSON.stringify(fields.role)},
      content: ${JSON.stringify(fields.content ?? '')}, eventType: ${JSON.stringify(fields.eventType ?? 'message')},
      costUsd: null, durationMs: ${JSON.stringify(fields.durationMs ?? null)}, endedAt: ${JSON.stringify(fields.endedAt ?? null)},
      processKind: ${JSON.stringify(fields.processKind ?? null)}, parentAgentId: ${JSON.stringify(fields.parentAgentId ?? null)},
      toolUseId: ${JSON.stringify(fields.toolUseId ?? null)}, title: ${JSON.stringify(fields.title ?? null)},
      isError: false, createdAt: ${JSON.stringify(fields.createdAt ?? new Date().toISOString())},
      thinking: null, attachments: [] };
    st.messages.push(base);
    return 'ok';`, '消息播种');
}
async function resetMessages(ws, sid, list) {
  await storeDo(ws, 'session', `
    st.messages = ${JSON.stringify(list)};
    st.turnStartIndex = 0;
    return 'ok';`, '消息表重置');
}

// ══ A1 · 编辑钮同行左邻像素几何（A1-01/02/03/07/09）════════════════════════
async function runA1(ws) {
  console.log('\n── A1 编辑钮内联左邻复制钮（像素几何）──');
  await waitAppReady(ws);
  await newSession(ws);
  const sid = await storeDo(ws, 'session', `return st.activeSession ? st.activeSession.id : null;`, '读 activeSession');
  if (!sid) throw new Error('无 activeSession');
  // A1-01：含发送时间的 meta--sent 形态。
  await resetMessages(ws, sid, [{
    id: 'a1-u1', sessionId: sid, role: 'user', content: 'A1 编辑钮几何锚消息',
    eventType: 'message', createdAt: new Date().toISOString(),
  }]);
  await sleep(500);

  const geoProbe = `(() => {
    const btn = document.querySelector('[data-testid="message-edit-btn"]');
    const wrap = btn ? btn.closest('.bubble__meta') : null;
    const copy = wrap ? wrap.querySelector('.bubble__copy') : null;
    if (!btn || !copy) return null;
    const er = btn.getBoundingClientRect();
    const cr = copy.getBoundingClientRect();
    const wrapCs = getComputedStyle(wrap);
    // DOM 序：编辑钮须在复制钮之前（同行左邻）。
    const domOrder = !!(er.left <= cr.left);
    return {
      sameRow: Math.abs((er.top + er.height / 2) - (cr.top + cr.height / 2)) <= 2,
      leftNeighbor: er.right <= cr.left + 0.01,
      domOrder,
      nowrap: wrapCs.flexWrap === 'nowrap',
      editH: er.height, copyH: cr.height,
      editVisible: er.width > 0 && er.height > 0,
      copyAria: copy.getAttribute('title') ?? copy.getAttribute('aria-label') ?? '',
    };
  })()`;

  await check('A1-01 含时间元信息栏：编辑钮紧邻复制钮左侧同行（editRect.right<=copyRect.left、垂直中心差≤2px、DOM 序先编辑后复制）', async () => {
    const g = await waitFor('编辑+复制钮几何可测', async () => evalExpr(ws, geoProbe), 8000, 300);
    if (!g.editVisible) throw new Error('编辑钮未渲染（meta--sent 分支缺失内联编辑钮）');
    if (!g.sameRow) throw new Error('编辑钮与复制钮不同一水平行（垂直中心差 >2px）');
    if (!g.leftNeighbor) throw new Error('编辑钮右边界越过复制钮左边界（editRect.right > copyRect.left）');
    if (!g.domOrder) throw new Error('DOM 序编辑钮不在复制钮左侧（被错放到右侧）');
    log(`     几何实测 sameRow/leftNeighbor 均成立`);
  });

  await check('A1-02 无时间元信息栏（bare 分支）：编辑钮仍在场且同行左邻（createdAt 缺失退化路径零丢失）', async () => {
    await resetMessages(ws, sid, [{
      id: 'a1-u1-bare', sessionId: sid, role: 'user', content: 'A1 bare 分支锚消息',
      eventType: 'message', createdAt: null,
    }]);
    await sleep(500);
    const g = await waitFor('bare 分支几何可测', async () => evalExpr(ws, geoProbe), 8000, 300);
    if (!g.editVisible) throw new Error('bare 分支（无时间）编辑钮丢失——仅改了 sent 分支遗漏 bare 对称内联');
    if (!g.sameRow || !g.leftNeighbor) throw new Error(`bare 分支几何破坏：sameRow=${g.sameRow} leftNeighbor=${g.leftNeighbor}`);
  });

  await check('A1-03 视觉家族：编辑钮与复制钮渲染高度差 ≤2px（同家族按钮尺寸）', async () => {
    await resetMessages(ws, sid, [{
      id: 'a1-u1-fam', sessionId: sid, role: 'user', content: 'A1 家族尺寸锚',
      eventType: 'message', createdAt: new Date().toISOString(),
    }]);
    await sleep(500);
    const g = await waitFor('家族几何可测', async () => evalExpr(ws, geoProbe), 8000, 300);
    if (Math.abs(g.editH - g.copyH) > 2) throw new Error(`高度差 ${Math.abs(g.editH - g.copyH).toFixed(1)}px > 2px（家族尺寸漂移）`);
    if (!g.nowrap) throw new Error(`元信息行 flex-wrap=${g.nowrap} ≠ nowrap（防换行约束缺失）`);
  });

  await check('A1-07 极短单字消息窄气泡不折行不裁切：编辑/复制仍同行左邻且无重叠', async () => {
    await resetMessages(ws, sid, [{
      id: 'a1-u1-short', sessionId: sid, role: 'user', content: '好',
      eventType: 'message', createdAt: new Date().toISOString(),
    }]);
    await sleep(500);
    const g = await evalExpr(ws, `(() => {
      const btn = document.querySelector('[data-testid="message-edit-btn"]');
      const wrap = btn ? btn.closest('.bubble__meta') : null;
      const copy = wrap ? wrap.querySelector('.bubble__copy') : null;
      if (!btn || !copy) return null;
      const er = btn.getBoundingClientRect();
      const cr = copy.getBoundingClientRect();
      return {
        sameRow: Math.abs((er.top + er.height / 2) - (cr.top + cr.height / 2)) <= 2,
        leftNeighbor: er.right <= cr.left + 0.01,
        noOverlap: er.left < cr.right && er.right <= cr.left + 0.01,
        editInViewport: er.right <= window.innerWidth && er.left >= 0,
      };
    })()`);
    if (!g) throw new Error('短消息编辑/复制钮不可测（渲染缺失或折行）');
    if (!g.sameRow || !g.leftNeighbor) throw new Error(`短气泡折行回归：sameRow=${g.sameRow} leftNeighbor=${g.leftNeighbor}`);
    if (!g.editInViewport) throw new Error('编辑钮被横向裁切出视口');
  });

  await check('A1-09 流式中进编辑态再取消：编辑态不挤破元信息行、取消后编辑钮立即复原且同行左邻', async () => {
    // 流式态播种：runningSessions 注入 sid（套件惯例，sending 态纯前端判定）。
    await storeDo(ws, 'session', `st.runningSessions = [${JSON.stringify(sid)}]; return 'ok';`, '流式态播种');
    await sleep(400);
    await resetMessages(ws, sid, [
      { id: 'a1-u1-live', sessionId: sid, role: 'user', content: 'A1 流式编辑锚消息', eventType: 'message', createdAt: new Date().toISOString() },
    ]);
    await sleep(500);
    // ① 点击编辑钮进编辑态（ComposerEditBar 出现、编辑钮按门控隐藏）。
    await clickSelector(ws, '[data-testid="message-edit-btn"]');
    await sleep(400);
    const editing = await evalExpr(ws, `(() => ({
      hint: !!document.querySelector('[data-testid="editing-below-hint"]'),
      editBtnGone: !document.querySelector('[data-testid="message-edit-btn"]'),
      copyStill: (() => { const c = document.querySelector('.bubble__meta .bubble__copy'); return c ? c.getClientRects().length > 0 : false; })(),
    }))()`);
    if (!editing.hint) throw new Error('点击编辑钮未进入编辑态（editing-below-hint 未出现）');
    if (!editing.copyStill) throw new Error('编辑态中复制钮被挤破/溢出（元信息行被长标签破坏）');
    // ② 取消编辑（ComposerEditBar 取消钮）。
    const cancelled = await evalExpr(ws, `(() => {
      const bar = document.querySelector('[class*="composer-edit"]');
      const btns = bar ? [...bar.querySelectorAll('button')] : [];
      const cancelBtn = btns.find((b) => (b.textContent || '').includes('取消'));
      if (!cancelBtn) return false; cancelBtn.click(); return true;
    })()`);
    if (!cancelled) throw new Error('未找到取消编辑按钮');
    await sleep(400);
    const g = await waitFor('取消后编辑钮复原', async () => evalExpr(ws, geoProbe), 6000, 300);
    if (!g.editVisible || !g.sameRow || !g.leftNeighbor) {
      throw new Error(`取消编辑后未复原：visible=${g.editVisible} sameRow=${g.sameRow} leftNeighbor=${g.leftNeighbor}（状态卡死或双钮残留）`);
    }
    await storeDo(ws, 'session', `st.runningSessions = st.runningSessions.filter((x) => x !== ${JSON.stringify(sid)}); return 'ok';`, '流式态清除');
  });
}

// ══ A5 · 行为页两下拉右缘齐平（A5-03/04/05）═══════════════════════════════
async function runA5(ws) {
  console.log('\n── A5 行为页下拉右对齐像素几何 ──');
  await enterConfig(ws, 'behavior');
  // 两下拉 = 默认思考强度 + 默认权限（.z-select 恰 2 个）；数值框 = .z-input-num。
  await check('A5-03 两下拉框右缘与所在行内容区右边界差 ≤1px 且彼此齐平 ≤1px', async () => {
    const g = await waitFor('行为页两下拉可测', async () => evalExpr(ws, `(() => {
      const selects = [...document.querySelectorAll('.z-row select.z-select')];
      if (selects.length !== 2) return null;
      const rows = selects.map((s) => s.closest('.z-row'));
      const out = [];
      for (let i = 0; i < 2; i++) {
        const sr = rows[i].getBoundingClientRect();
        const csr = getComputedStyle(rows[i]);
        const padR = parseFloat(csr.paddingRight) || 0;
        const borderR = parseFloat(csr.borderRightWidth) || 0;
        const selr = selects[i].getBoundingClientRect();
        out.push({ selRight: selr.right, rowInnerRight: sr.right - padR - borderR });
      }
      return {
        gap1: out[0].rowInnerRight - out[0].selRight,
        gap2: out[1].rowInnerRight - out[1].selRight,
        align: Math.abs(out[0].selRight - out[1].selRight),
        justifySelf: getComputedStyle(selects[0]).justifySelf,
      };
    })()`), 8000, 300);
    if (!g) throw new Error(`行为页 .z-row select.z-select 数量 ≠ 2（模板漂移）`);
    if (g.gap1 > 1.01 || g.gap2 > 1.01) throw new Error(`右缘空隙 gap1=${g.gap1.toFixed(2)} gap2=${g.gap2.toFixed(2)} > 1px（下拉未贴右）`);
    if (g.align > 1.01) throw new Error(`两下拉右缘彼此错位 ${g.align.toFixed(2)}px > 1px`);
    log(`     实测 gap1=${g.gap1.toFixed(2)}px gap2=${g.gap2.toFixed(2)}px align=${g.align.toFixed(2)}px justify-self=${g.justifySelf}`);
  });

  await check('A5-04 窄视口（720px）两下拉自动收窄：selectRect.right <= rowContentRight+1、selectRect.left >= labelRect.right、无水平溢出', async () => {
    await cdpCall(ws, 'Emulation.setDeviceMetricsOverride', { width: 720, height: 900, deviceScaleFactor: 1, mobile: false });
    await sleep(500);
    const g = await evalExpr(ws, `(() => {
      const selects = [...document.querySelectorAll('.z-row select.z-select')];
      if (selects.length !== 2) return null;
      return selects.map((s) => {
        const row = s.closest('.z-row');
        const main = row.querySelector('.z-row__main');
        const sr = s.getBoundingClientRect();
        const rr = row.getBoundingClientRect();
        const cs = getComputedStyle(row);
        const rowInnerRight = rr.right - (parseFloat(cs.paddingRight) || 0) - (parseFloat(cs.borderRightWidth) || 0);
        const lr = main.getBoundingClientRect();
        return {
          withinRow: sr.right <= rowInnerRight + 1.01,
          labelClear: main ? sr.left >= lr.right - 0.5 : true,
          pageNoOverflow: document.documentElement.scrollWidth <= window.innerWidth + 1,
          width: sr.width,
        };
      });
    })()`);
    if (!g) throw new Error('窄视口下两下拉不可测');
    for (let i = 0; i < 2; i++) {
      const t = g[i];
      if (!t.withinRow) throw new Error(`窄窗下拉${i + 1} 溢出行内容区（selectRect.right > rowContentRight+1）`);
      if (!t.labelClear) throw new Error(`窄窗下拉${i + 1} 压住左侧标签文本`);
      if (!t.pageNoOverflow) throw new Error('窄窗下页面出现水平滚动溢出');
    }
    log(`     窄窗实测宽度 ${g[0].width.toFixed(0)}px / ${g[1].width.toFixed(0)}px 零溢出零压标`);
  });

  await check('A5-05 同页数值框（最大轮次/队列间隔）右对齐零回归：右缘与下拉同基准、宽度无塌陷', async () => {
    const g = await evalExpr(ws, `(() => {
      const nums = [...document.querySelectorAll('.z-row input.z-input-num')];
      if (nums.length < 2) return null;
      const selRight = document.querySelector('.z-row select.z-select')?.getBoundingClientRect().right ?? null;
      return nums.slice(0, 2).map((n) => {
        const row = n.closest('.z-row');
        const rr = row.getBoundingClientRect();
        const cs = getComputedStyle(row);
        const rowInnerRight = rr.right - (parseFloat(cs.paddingRight) || 0) - (parseFloat(cs.borderRightWidth) || 0);
        const nr = n.getBoundingClientRect();
        return {
          gap: rowInnerRight - nr.right,
          width: nr.width,
          justifySelf: getComputedStyle(n).justifySelf,
          selRight,
          alignWithSelect: selRight != null ? Math.abs(selRight - nr.right) : null,
        };
      });
    })()`);
    if (!g) throw new Error('行为页数值框不可测（数量 <2）');
    for (const t of g) {
      if (t.gap > 1.01) throw new Error(`数值框右缘空隙 ${t.gap.toFixed(2)}px > 1px（右对齐回归）`);
      if (t.width < 40) throw new Error(`数值框宽度塌陷 ${t.width.toFixed(0)}px`);
    }
    // 恢复正常视口。
    await cdpCall(ws, 'Emulation.clearDeviceMetricsOverride');
    await sleep(400);
  });

  // A5-07（R1-P2-03，round-002 F3）：快速连续切换两下拉多项 → 切出设置页再切回 →
  // 回显为最后一次保存的去括号选项、右缘齐平差 ≤1px 无布局漂移；网页域刷新后回显与
  // 右对齐稳定（runWeb 内 A5-07-web 半边承担，走深链 #/config?tab=behavior）。
  // 派发形态：真实 <select> 经 Runtime.evaluate 设 value 后 dispatch new Event('change')
  // ——与用户在 select 上的变更事件同构（handleThinkingLevelChange/handlePermissionModeChange
  // 读 e.target.value 直写 store.config，PERSISTED_FIELDS 700ms 防抖自动保存）。
  // 确定性收口：切出设置页触发 onBeforeUnmount 卸载 flush（saveUntilSettled 有界重试至真实
  // 落定）——回查时静候 CONFIG_GET 回读值 === 目标值再断言回显，零时钟竞态。
  await check('A5-07 快速连续切换两下拉多项并切出切回设置页：回显=最后一次保存的去括号选项、两下拉右缘齐平差 ≤1px 无布局漂移', async () => {
    // 前置锚定：行为面板可见 + 行为切片恰 2 个 .z-select（模板漂移即早退，防误锚其它页下拉）。
    const pre = await evalExpr(ws, `(() => {
      const panel = document.querySelector('[aria-labelledby="cfg-tab-behavior"]');
      const sels = [...document.querySelectorAll('.z-row select.z-select')];
      return { visible: !!panel && panel.getBoundingClientRect().width > 0, count: sels.length };
    })()`);
    if (!pre || !pre.visible || pre.count !== 2) {
      throw new Error(`A5-07 前置失守：面板可见=${pre?.visible} .z-select 数=${pre?.count}（须在可见行为页且恰 2 下拉）`);
    }
    // 快速连续切换（无人工间隔）：思考强度 3 连发 low→xhigh→max、权限 3 连发 plan→acceptEdits→bypassPermissions。
    // 下拉锚定用 option 去括号文案（工作流=思考强度 / 自动模式=权限——编译后 DOM 无 :value 属性，
    // 文案锚定同时钉住 A5-01/02 去括号形态）。
    const fired = await evalExpr(ws, `(() => {
      const fire = (anchorText, val) => {
        const el = [...document.querySelectorAll('.z-row select.z-select')]
          .find((s) => [...s.options].some((o) => (o.textContent || '').trim() === anchorText));
        if (!el) throw new Error('找不到目标下拉：锚 ' + anchorText);
        el.value = val;
        el.dispatchEvent(new Event('change', { bubbles: true }));
      };
      fire('工作流', 'low');
      fire('自动模式', 'plan');
      fire('工作流', 'xhigh');
      fire('自动模式', 'acceptEdits');
      fire('工作流', 'max');
      fire('自动模式', 'bypassPermissions');
      return 'fired';
    })()`);
    if (fired !== 'fired') throw new Error('连续切换派发未完成');
    // 切出设置页（backToChat）→ 卸载 flush；再切回（enterConfig 走 settings-link）。
    await backToChat(ws);
    await enterConfig(ws, 'behavior');
    // 回显与几何同帧实测；store 值一并读出与 CONFIG_GET 持久层回读对账。
    const g = await waitFor('切回后回显与几何可测', async () => evalExpr(ws, `(() => {
      const sels = [...document.querySelectorAll('.z-row select.z-select')];
      if (sels.length !== 2) return null;
      const out = sels.map((s) => {
        const row = s.closest('.z-row');
        const rr = row.getBoundingClientRect();
        const cs = getComputedStyle(row);
        return {
          value: s.value,
          selRight: s.getBoundingClientRect().right,
          rowInnerRight: rr.right - (parseFloat(cs.paddingRight) || 0) - (parseFloat(cs.borderRightWidth) || 0),
        };
      });
      return {
        v1: out[0].value, v2: out[1].value,
        gap1: out[0].rowInnerRight - out[0].selRight,
        gap2: out[1].rowInnerRight - out[1].selRight,
        align: Math.abs(out[0].selRight - out[1].selRight),
        storedLevel: null, storedMode: null,
      };
    })()`), 8000, 300);
    if (!g) throw new Error('切回后行为页两下拉不可测');
    // 回显断言（去括号选项文本走 value 直读——枚举 value 与去括号文案由 tdd-a5 卷 A5-01/02 钉）。
    if (g.v1 !== 'max') throw new Error(`思考强度回显 ${g.v1} ≠ max（最后保存值丢失——重挂载回显断裂）`);
    if (g.v2 !== 'bypassPermissions') throw new Error(`权限回显 ${g.v2} ≠ bypassPermissions（最后保存值丢失）`);
    // 右对齐稳定（切回后重挂载不得布局漂移）。
    if (g.gap1 > 1.01 || g.gap2 > 1.01) throw new Error(`切回后右缘空隙 gap1=${g.gap1.toFixed(2)} gap2=${g.gap2.toFixed(2)} > 1px（布局漂移）`);
    if (g.align > 1.01) throw new Error(`切回后两下拉右缘彼此错位 ${g.align.toFixed(2)}px > 1px`);
    // 持久层对账：CONFIG_GET 回读 === 最后一次写入（卸载 flush 真实落定证据；waitFor 轮询消竞态）。
    const persisted = await waitFor('CONFIG_GET 回读与最后保存值一致', async () => evalExpr(ws, `(async () => {
      const cfg = await window.claudeLink.getConfig();
      return cfg && cfg.defaultThinkingLevel === 'max' && cfg.permissionMode === 'bypassPermissions';
    })()`), 8000, 400);
    if (!persisted) throw new Error('CONFIG_GET 回读 ≠ {max, bypassPermissions}（切出卸载 flush 未落定或回显断链）');
    log(`     A5-07 桌面域实测：回显 max/bypassPermissions；gap1=${g.gap1.toFixed(2)}px gap2=${g.gap2.toFixed(2)}px align=${g.align.toFixed(2)}px；CONFIG_GET 对账一致`);
    // 还原（下轮 A6/A7 沿用同实例）：切回 low/default，走同链 flush。
    const restoredFired = await evalExpr(ws, `(() => {
      const fire = (anchorText, val) => {
        const el = [...document.querySelectorAll('.z-row select.z-select')]
          .find((s) => [...s.options].some((o) => (o.textContent || '').trim() === anchorText));
        if (!el) throw new Error('还原找不到目标下拉：锚 ' + anchorText);
        el.value = val;
        el.dispatchEvent(new Event('change', { bubbles: true }));
      };
      fire('工作流', 'low');
      fire('自动模式', 'default');
      return 'restored';
    })()`);
    if (restoredFired !== 'restored') throw new Error('还原派发未完成');
    const restored = await waitFor('还原值落定', async () => evalExpr(ws, `(async () => {
      const cfg = await window.claudeLink.getConfig();
      return cfg && cfg.defaultThinkingLevel === 'low' && cfg.permissionMode === 'default';
    })()`), 8000, 400);
    if (!restored) throw new Error('还原值未落定（影响后续用例前置）');
    await backToChat(ws);
  });
}

// ══ A6 · 翻译说明移除零残留（A6-01/02/04）═════════════════════════════════
const A6_FORBIDDEN = [
  'AI 回复翻译默认走免费网页翻译引擎组',
  '按优先级依次尝试，失败自动降级下一引擎',
  '代码块不送翻',
  '2026-11-22 起',
  '仅内置五个免费网页翻译引擎，其余翻译通道已移除',
];
async function runA6(ws) {
  console.log('\n── A6 翻译引擎静态说明移除 ──');
  await enterConfig(ws, 'behavior');
  await check('A6-01 渲染 DOM 零目标子串（五段说明文案彻底移除，非 CSS 隐藏）', async () => {
    const pageText = (await evalExpr(ws, `(document.querySelector('.settings-frame')?.textContent || document.body.textContent || '')`)) ?? '';
    const hits = A6_FORBIDDEN.filter((s) => pageText.includes(s));
    if (hits.length > 0) throw new Error(`残留子串：${hits.join(' | ')}`);
    // 模板源码级复查（双保险：CSS 隐藏形态 DOM 断言可漏——源文件级 includes 兜底）。
    const tpl = await evalExpr(ws, 'null');
    void tpl;
  });

  await check('A6-01b 组件模板源文件零残留（读盘直查 ConfigPage.vue，杜绝 CSS 隐藏假绿）', async () => {
    const { readFileSync } = await import('node:fs');
    const tpl = readFileSync(path.join(REPO_ROOT, 'src', 'renderer', 'pages', 'ConfigPage.vue'), 'utf8');
    const hits = A6_FORBIDDEN.filter((s) => tpl.includes(s));
    if (hits.length > 0) throw new Error(`ConfigPage.vue 源残留：${hits.join(' | ')}`);
    if (/<p class="tr-eng-note">/.test(tpl)) throw new Error('静态说明 <p class="tr-eng-note"> 节点残留（仅删文字未删节点）');
  });

  await check('A6-02 翻译引擎卡片内零空 <p>/空占位说明节点（textContent.trim() 扫描）', async () => {
    const empty = await evalExpr(ws, `(() => {
      const card = document.querySelector('.z-card.tr-eng-section');
      if (!card) return 'no-card';
      const empties = [...card.querySelectorAll('p')].filter((p) => (p.textContent || '').trim() === '');
      return empties.length;
    })()`);
    if (empty === 'no-card') throw new Error('翻译引擎卡片（.z-card.tr-eng-section）未渲染');
    if (empty > 0) throw new Error(`卡片内空 <p> 占位节点 ${empty} 个（只删文字未删外层段落）`);
  });

  await check('A6-04 探针双钮（检查连通性/按结果应用）+ 说明 span 与结果区保留（探针反馈区未被连带删除）', async () => {
    const s = await evalExpr(ws, `(() => {
      const row = document.querySelector('.tr-probe-row');
      if (!row) return null;
      const btns = [...row.querySelectorAll('button.test-btn')].map((b) => (b.textContent || '').trim());
      return {
        btns,
        note: !!row.querySelector('.tr-eng-note'),
        resultArea: !!document.querySelector('[data-testid="translate-probe-result"], .tr-probe-result'),
        engines: document.querySelectorAll('.tr-eng-row').length,
      };
    })()`);
    if (!s) throw new Error('.tr-probe-row 探针行未渲染（误删动态区）');
    if (s.btns.length !== 2) throw new Error(`探针按钮数=${s.btns.length} ≠ 2：${JSON.stringify(s.btns)}`);
    if (!s.note) throw new Error('探针说明 .tr-eng-note span 丢失（误删相邻动态提示）');
    if (s.engines < 1) throw new Error('引擎列表行数 <1（引擎条目被连带删除）');
    log(`     探针双钮 [${s.btns.join(' / ')}]、引擎行 ${s.engines} 条`);
  });

  await backToChat(ws);
}

// ══ A7 · 置顶×运行态互斥（真实指针/键盘，A7-01~08）════════════════════════
const PIN_TARGET = 'a7-pin-target';
function cardExpr(name) {
  return `(() => [...document.querySelectorAll('.sidebar .session-card')]
    .find((c) => (c.querySelector('.session-card__name')?.textContent ?? '').trim() === ${JSON.stringify(name)}) ?? null)()`;
}
async function pinRowProbe(ws, name) {
  return evalExpr(ws, `(() => {
    const c = ${cardExpr(name)};
    if (!c) return null;
    const lead = c.querySelector('.session-card__lead');
    const pin = c.querySelector('.session-card__pinbtn');
    const dot = c.querySelector('.session-card__status');
    const lr = lead?.getBoundingClientRect();
    const pr = pin?.getBoundingClientRect();
    return {
      leadW: lr?.width ?? null,
      pinOpacity: pin ? getComputedStyle(pin).opacity : null,
      pinPe: pin ? getComputedStyle(pin).pointerEvents : null,
      pinTitle: pin?.getAttribute('title') ?? null,
      dotVisibility: dot ? getComputedStyle(dot).visibility : null,
      dotOpacity: dot ? getComputedStyle(dot).opacity : null,
      dotRunning: c.querySelector('.session-card__status--running') !== null,
      urgent: c.classList.contains('session-card--urgent'),
      nameLeft: c.querySelector('.session-card__name')?.getBoundingClientRect().left ?? null,
      rowH: c.getBoundingClientRect().height,
    };
  })()`);
}
async function hoverCard(ws, name) {
  const c = await evalExpr(ws, `(() => { const b = ${cardExpr(name)}?.getBoundingClientRect(); return b ? { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) } : null; })()`);
  if (!c) throw new Error(`悬停目标行不存在：${name}`);
  await mouseMove(ws, c.x, c.y);
}
// 移出到侧栏外安全点：优先侧栏右缘 +200px（确定性在聊天区），兜底窗口中央。
async function moveAwayFromSidebar(ws) {
  const spot = await evalExpr(ws, `(() => {
    const sb = document.querySelector('.sidebar');
    const r = sb?.getBoundingClientRect();
    if (r && r.right + 200 < window.innerWidth) return { x: Math.round(r.right + 200), y: Math.min(500, Math.round(window.innerHeight / 2)) };
    return { x: Math.round(window.innerWidth / 2), y: Math.round(window.innerHeight / 2) };
  })()`);
  await mouseMove(ws, spot.x, spot.y);
}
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
async function seedRunning(ws, name) {
  await storeDo(ws, 'session', `const s = st.sessions.find((x) => x.name === ${JSON.stringify(name)}); st.sessionStatus[s.id] = 'running'; return s.id;`, 'running 态播种');
}
async function clearRunning(ws, name) {
  await storeDo(ws, 'session', `const s = st.sessions.find((x) => x.name === ${JSON.stringify(name)}); delete st.sessionStatus[s.id]; return 'ok';`, 'running 态清除');
}
async function runA7(ws) {
  console.log('\n── A7 置顶呼吸灯优先与真实指针/键盘聚焦 ──');
  await waitAppReady(ws);
  // 夹具：持久会话（非暂态才可置顶）。
  await evalExpr(ws, `(() => {
    const app = document.querySelector('#app');
    const pinia = app && app.__vue_app__ ? app.__vue_app__.config.globalProperties.$pinia : null;
    const st = pinia && pinia._s ? pinia._s.get('session') : null;
    if (!st) return 'no-store';
    if (st.sessions.find((x) => x.name === ${JSON.stringify(PIN_TARGET)})) return 'ok';
    void window.claudeLink.createSession(${JSON.stringify(PIN_TARGET)}, {});
    return 'ok';
  })()`);
  await waitFor('夹具会话行出现', async () => evalExpr(ws, `${cardExpr(PIN_TARGET)} !== null`), 10000, 300);
  await togglePinUntil(ws, PIN_TARGET, true);
  await moveAwayFromSidebar(ws);

  await check('A7-01 已置顶运行态（紧急）非悬停非键焦：呼吸灯可见、图钉隐藏让位', async () => {
    await seedRunning(ws, PIN_TARGET);
    await sleep(500);
    await moveAwayFromSidebar(ws);
    await sleep(300);
    const s = await pinRowProbe(ws, PIN_TARGET);
    if (!s.urgent) throw new Error('已置顶 running 行缺 session-card--urgent 语义类');
    if (s.dotVisibility !== 'visible' || s.dotOpacity === '0') throw new Error(`呼吸灯未显：visibility=${s.dotVisibility} opacity=${s.dotOpacity}`);
    if (s.pinOpacity !== '0') throw new Error(`图钉盖住呼吸灯：pinOpacity=${s.pinOpacity}（A7 根因回归）`);
    if (Math.abs(s.leadW - 16) > 1) throw new Error(`单槽宽度漂移：${s.leadW} ≠ 16px`);
    await clearRunning(ws, PIN_TARGET);
    await sleep(300);
  });

  await check('A7-02 后台子 Agent 驻留期已置顶会话持续呼吸灯（backgroundResidency 三源判定）直至收口复显图钉', async () => {
    // 驻留态播种：applyBackgroundResidency（A7-02 主回合结束后台驻留语义）。
    await storeDo(ws, 'session', `const s = st.sessions.find((x) => x.name === ${JSON.stringify(PIN_TARGET)});
      st.applyBackgroundResidency(s.id, true, ['task-a7-02'], []); return 'ok';`, '驻留态播种');
    await sleep(500);
    await moveAwayFromSidebar(ws);
    await sleep(300);
    let s = await pinRowProbe(ws, PIN_TARGET);
    if (s.dotVisibility !== 'visible' || s.dotOpacity === '0') throw new Error(`驻留期呼吸灯未亮（判定源漏后台驻留）：visibility=${s.dotVisibility}`);
    if (s.pinOpacity !== '0') throw new Error(`驻留期图钉未让位：pinOpacity=${s.pinOpacity}`);
    // 收口 → 转空闲已置顶：呼吸灯灭（idle 态点节点自然卸载——null/hidden 均为灭）、图钉恢复。
    await storeDo(ws, 'session', `const s = st.sessions.find((x) => x.name === ${JSON.stringify(PIN_TARGET)});
      st.applyBackgroundResidency(s.id, false, [], []); return 'ok';`, '驻留收口');
    await waitFor('收口后互斥终态收敛', async () => {
      const s2 = await pinRowProbe(ws, PIN_TARGET);
      const dotOut = s2.dotVisibility === null || s2.dotVisibility === 'hidden' || s2.dotOpacity === '0';
      return dotOut && s2.pinOpacity === '1' ? s2 : null;
    }, 2500, 200);
  });

  await check('A7-03 真实鼠标悬停已置顶运行态行临时显图钉、移出侧栏立即复显呼吸灯', async () => {
    await seedRunning(ws, PIN_TARGET);
    await sleep(500);
    await moveAwayFromSidebar(ws);
    await sleep(300);
    await hoverCard(ws, PIN_TARGET);
    let s = await pinRowProbe(ws, PIN_TARGET);
    if (s.pinOpacity !== '1' || s.pinPe !== 'auto') throw new Error(`悬停未显图钉：opacity=${s.pinOpacity} pe=${s.pinPe}`);
    if (!(s.dotVisibility === 'hidden' || s.dotOpacity === '0')) throw new Error(`悬停时呼吸灯未让位：v=${s.dotVisibility} o=${s.dotOpacity}`);
    // 真实鼠标移出到侧栏外空白（聊天区）——终态用轮询判定（CDP mouseMoved 后 hover/transition
    // 收敛存在毫秒级抖动，2s 窗内必须收敛到目标终态；轮询不放松断言，仅消除采样竞态）。
    await moveAwayFromSidebar(ws);
    await waitFor('移出后图钉退/呼吸灯复显', async () => {
      const s2 = await pinRowProbe(ws, PIN_TARGET);
      return s2.pinOpacity === '0' && s2.dotVisibility === 'visible' ? s2 : null;
    }, 2500, 200);
    await clearRunning(ws, PIN_TARGET);
    await sleep(300);
    await moveAwayFromSidebar(ws);
  });

  await check('A7-04 真实键盘 Tab 聚焦已置顶运行态行：临时显图钉；焦点移走呼吸灯复显（零鼠标参与）', async () => {
    await seedRunning(ws, PIN_TARGET);
    await sleep(500);
    await moveAwayFromSidebar(ws);
    await sleep(300);
    // 确保焦点从 body 起步（先点空白处 → 但点行本身会触发 A7-08 场景；用地址栏外元素 blur）。
    await evalExpr(ws, `(() => { if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); return 'ok'; })()`);
    // 逐次 Tab 直到目标行成为 :focus-visible 焦点（上限 60 步）。
    let focused = false;
    for (let i = 0; i < 60 && !focused; i++) {
      await pressTab(ws);
      focused = await evalExpr(ws, `(() => {
        const c = ${cardExpr(PIN_TARGET)};
        if (!c) return false;
        return c.matches(':focus-visible') || (c.querySelector('.session-card__pinbtn')?.matches(':focus-visible') ?? false)
          || Boolean(c.querySelector('.session-card__pinbtn:focus-visible'));
      })()`);
    }
    if (!focused) throw new Error('60 次 Tab 内未聚焦到目标行或其图钉（键盘路径断裂）');
    let s = await pinRowProbe(ws, PIN_TARGET);
    if (s.pinOpacity !== '1') throw new Error(`键盘聚焦未临时显图钉：pinOpacity=${s.pinOpacity}（:focus-visible 规则缺失）`);
    if (!(s.dotVisibility === 'hidden' || s.dotOpacity === '0')) throw new Error(`键盘聚焦时呼吸灯未让位：v=${s.dotVisibility} o=${s.dotOpacity}`);
    // 焦点移走（继续 Tab）→ 图钉退、呼吸灯复显。
    await pressTab(ws);
    await pressTab(ws);
    s = await pinRowProbe(ws, PIN_TARGET);
    if (s.pinOpacity !== '0') throw new Error(`焦点移走后图钉未隐藏：pinOpacity=${s.pinOpacity}`);
    if (s.dotVisibility !== 'visible') throw new Error(`焦点移走后呼吸灯未复显：visibility=${s.dotVisibility}`);
    await clearRunning(ws, PIN_TARGET);
    await sleep(300);
    await moveAwayFromSidebar(ws);
  });

  await check('A7-05 已置顶静态空闲会话常态图钉可见（清除运行态后非悬停仍显高亮钮）', async () => {
    await moveAwayFromSidebar(ws);
    await sleep(300);
    const s = await pinRowProbe(ws, PIN_TARGET);
    if (s.pinOpacity !== '1') throw new Error(`静态已置顶行常态图钉被误隐：pinOpacity=${s.pinOpacity}`);
    if (s.pinTitle !== '取消置顶') throw new Error(`图钉 title=${JSON.stringify(s.pinTitle)} ≠ 取消置顶`);
  });

  await check('A7-06 未置顶运行态悬停置顶后移开鼠标：呼吸灯立即恢复、零样式残留', async () => {
    await togglePinUntil(ws, PIN_TARGET, false);
    await seedRunning(ws, PIN_TARGET);
    await sleep(500);
    await moveAwayFromSidebar(ws);
    await sleep(300);
    let s = await pinRowProbe(ws, PIN_TARGET);
    if (s.dotVisibility !== 'visible') throw new Error('未置顶运行态静息呼吸灯未显');
    await hoverCard(ws, PIN_TARGET);
    s = await pinRowProbe(ws, PIN_TARGET);
    if (s.pinOpacity !== '1') throw new Error('未置顶悬停图钉未显形');
    // 真实鼠标点击图钉完成置顶（真实指针路径）。
    const pc = await evalExpr(ws, `(() => { const p = ${cardExpr(PIN_TARGET)}?.querySelector('.session-card__pinbtn'); if (!p) return null; const r = p.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
    if (!pc) throw new Error('图钉钮不可定位');
    await mousePress(ws, pc.x, pc.y);
    await mouseRelease(ws, pc.x, pc.y);
    await waitFor('点击置顶生效', async () => (await storeDo(ws, 'session', `const s = st.sessions.find((x) => x.name === ${JSON.stringify(PIN_TARGET)}); return s.pinnedAt != null;`, '读置顶')) === true, 5000, 200);
    await moveAwayFromSidebar(ws);
    await waitFor('置顶后移开鼠标互斥收敛', async () => {
      const s2 = await pinRowProbe(ws, PIN_TARGET);
      return s2.pinOpacity === '0' && s2.dotVisibility === 'visible' ? s2 : null;
    }, 2500, 200);
    await clearRunning(ws, PIN_TARGET);
    await sleep(300);
    await moveAwayFromSidebar(ws);
  });

  await check('A7-07 单槽几何三态一致：槽宽恒 16px、行高不变、标题左缘零缩水（绝不双图标并排）', async () => {
    // 三态：已置顶空闲（当前态）→ 已置顶运行 → 未置顶运行。
    const states = [];
    const probeOnce = async (label) => {
      await moveAwayFromSidebar(ws);
      await sleep(300);
      const s = await pinRowProbe(ws, PIN_TARGET);
      if (s === null) throw new Error(`${label} 行不可测`);
      if (Math.abs(s.leadW - 16) > 1) throw new Error(`${label} 槽宽 ${s.leadW} ≠ 16px`);
      states.push({ leadW: s.leadW, rowH: s.rowH, nameLeft: s.nameLeft });
    };
    await probeOnce('已置顶空闲');
    await seedRunning(ws, PIN_TARGET);
    await sleep(400);
    await probeOnce('已置顶运行');
    await clearRunning(ws, PIN_TARGET);
    await sleep(400);
    await togglePinUntil(ws, PIN_TARGET, false);
    await seedRunning(ws, PIN_TARGET);
    await sleep(400);
    await probeOnce('未置顶运行');
    const leadMaxDelta = Math.max(...states.map((x) => Math.abs(x.leadW - 16)));
    const rowHDelta = Math.max(...states.map((x) => x.rowH)) - Math.min(...states.map((x) => x.rowH));
    const nameLeftDelta = Math.max(...states.map((x) => Math.abs(x.nameLeft - states[0].nameLeft)));
    if (leadMaxDelta > 1) throw new Error(`槽宽三态最大偏差 ${leadMaxDelta.toFixed(2)}px > 1px`);
    if (rowHDelta > 1) throw new Error(`行高三态漂移 ${rowHDelta.toFixed(2)}px > 1px（双图标撑行嫌疑）`);
    if (nameLeftDelta > 1) throw new Error(`标题左缘漂移 ${nameLeftDelta.toFixed(2)}px > 1px（标题可用宽度缩水）`);
    await clearRunning(ws, PIN_TARGET);
    await sleep(300);
    await moveAwayFromSidebar(ws);
  });

  await check('A7-08 真实鼠标点击已置顶运行态会话行（选中态+残留 :focus）后移开指针：图钉必须隐藏、呼吸灯清晰可见', async () => {
    await seedRunning(ws, PIN_TARGET);
    await sleep(500);
    await moveAwayFromSidebar(ws);
    await sleep(300);
    // 真实鼠标点选会话行（可能残留 :focus——A7-08 的被测根因）。
    const cc = await evalExpr(ws, `(() => { const b = ${cardExpr(PIN_TARGET)}?.getBoundingClientRect(); return b ? { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) } : null; })()`);
    if (!cc) throw new Error('目标行不可定位');
    await mousePress(ws, cc.x, cc.y);
    await mouseRelease(ws, cc.x, cc.y);
    await sleep(500);
    const focusState = await evalExpr(ws, `(() => { const c = ${cardExpr(PIN_TARGET)}; return { hasFocus: c ? c.contains(document.activeElement) || c === document.activeElement : false, fv: c ? c.matches(':focus-visible') : null }; })()`);
    log(`     点选后行残留焦点=${focusState.hasFocus} :focus-visible=${focusState.fv}`);
    // 移开指针到侧栏外——互斥收敛轮询判定（同 A7-03 采样竞态纪律）。
    await moveAwayFromSidebar(ws);
    await waitFor('点选残留焦点下互斥收敛（图钉隐/呼吸灯显）', async () => {
      const s2 = await pinRowProbe(ws, PIN_TARGET);
      return s2.pinOpacity === '0' && s2.dotVisibility === 'visible' && s2.dotOpacity !== '0' ? s2 : null;
    }, 2500, 200);
    // 收尾：取消置顶、清运行态（避免污染 web 域侧栏断言——不同实例互不相干，仅整洁）。
    await togglePinUntil(ws, PIN_TARGET, false);
    await clearRunning(ws, PIN_TARGET);
    await sleep(300);
    await moveAwayFromSidebar(ws);
  });
}

// ══ 桌面域编排 ═══════════════════════════════════════════════════════════
// G3 修复（R1-W-03 + M-W02）：B5 历史抽屉展开高亮 / B4 真窗长图导出的桌面真窗承载。
// 与 C 链双浏览器 page 互补——本函数由真实 Electron 桌面窗（port 9352，独立 --user-data-dir）
// 承载，零真实计费（消息经 pinia/隔离 DB 播种，导出走本地隐藏窗 + resolveExportTarget 直答）。
async function runB6DesktopEquivalents(ws) {
  console.log('\n── B6 同步项桌面真窗补齐：B5 历史抽屉展开高亮 / B4 真窗长图导出 ──');

  // ── A4-B5D-1：B5-06 等价真窗用例（子 Agent + 后台任务双通道）──────────────
  // 构造含历史子 Agent 的会话：pinia 直设消息 + 历史归档卡（st.archived=true）。
  // 子 Agent 组 parentAgentId=tu-b5d-1（Agent 工具调用），其唯一子消息 createdAt 早于
  // 当前回合边界（最后一条真实 user 消息）→ isHistorical=true 落入折叠历史抽屉。
  await check('A4-B5D-1 B5-06 桌面真窗：点旧回合「查看过程 →」→ 子Agent历史抽屉自动展开 + 目标卡滚动定位 + 短暂高亮（bgtask-history-drawer 对照同形态）', async () => {
    await waitAppReady(ws);
    // 瞬态会话：startTransientSession 同步置 activeSession 且 messagesLoading=false，无异步
    // getSessionMessages 回包竞态（createSession + switchSession 会被 sessions_changed 去抖重拉覆盖）。
    const realSid = await evalExpr(ws, piniaExpr('session', `
      st.startTransientSession();
      return st.activeSession ? st.activeSession.id : null;`));
    if (typeof realSid !== 'string' || !realSid) throw new Error('B5D 瞬态会话创建失败');
    await sleep(300);
    const now = Date.now();
    const old = new Date(now - 60000).toISOString();
    // 播种：旧 user → 旧 Agent tool_use（tu-b5d-1）→ 子消息 parentAgentId=tu-b5d-1 →
    // 新 user（确立回合边界，使旧子Agent组 isHistorical=true）。并置一条已归档终态后台卡。
    await storeDo(ws, 'session', `
      const sid = ${JSON.stringify(realSid)};
      const mk = (id, role, content, et, pk, tu, pa, title, at) => ({ id, sessionId: sid, role, content,
        eventType: et, processKind: pk, toolUseId: tu, parentAgentId: pa, title, isError: false,
        costUsd: null, durationMs: null, endedAt: null, createdAt: at, attachments: [] });
      st.messages = [
        mk('b5d-u-old', 'user', '开个子Agent查天气', 'message', 'message', null, null, null, ${JSON.stringify(old)}),
        mk('b5d-tool', 'assistant', JSON.stringify({name:'Agent',input:{description:'查天气',subagent_type:'Explore'}}), 'tool_use', 'tool:Agent', 'tu-b5d-1', null, '查天气', ${JSON.stringify(old)}),
        mk('b5d-child', 'assistant', '子消息：已查到', 'message', null, null, 'tu-b5d-1', null, ${JSON.stringify(old)}),
        mk('b5d-u-new', 'user', '新的回合', 'message', 'message', null, null, null, new Date().toISOString()),
      ];
      st.backgroundTasks[sid] = { 'bt-b5d-1': { taskId: 'bt-b5d-1', taskType: 'local_bash', status: 'completed', archived: true, description: '归档后台任务', startedAt: ${String(now - 90000)}, finishedAt: ${String(now - 60000)} } };
      return 'ok';`, 'B5D 消息/归档卡播种');
    await sleep(600);
    // 前置自证：两个历史抽屉均在场且默认折叠（aria-expanded=false）。
    const pre = await evalExpr(ws, `(() => ({
      sa: document.querySelector('[data-testid="subagent-history-drawer"] .tp-history-drawer__toggle')?.getAttribute('aria-expanded') ?? null,
      bg: document.querySelector('[data-testid="bgtask-history-drawer"] .tp-history-drawer__toggle')?.getAttribute('aria-expanded') ?? null,
      anchors: document.querySelectorAll('.tool-row__anchor').length,
    }))()`);
    if (pre.sa !== 'false' || pre.bg !== 'false') throw new Error(`历史抽屉初始态非折叠：sa=${pre.sa} bg=${pre.bg}`);
    if (pre.anchors < 1) throw new Error(`旧回合「查看过程 →」锚点未渲染（count=${pre.anchors}）`);
    // 真实点击「查看过程 →」（DOM click 触发 store.focusSubAgent → watch 展开历史抽屉 + 滚动 + 高亮）。
    const clicked = await evalExpr(ws, `(() => {
      const b = document.querySelector('.tool-row__anchor');
      if (!b) return false;
      b.click(); return true;
    })()`);
    if (clicked !== true) throw new Error('点击「查看过程 →」失败');
    // 轮询：抽屉展开 + 目标卡进入可视区 + 高亮类（1600ms 高亮窗，200ms 间隔可稳定捕获）。
    const observed = await waitFor('子Agent历史抽屉展开+定位+高亮', async () => evalExpr(ws, `(() => {
      const tog = document.querySelector('[data-testid="subagent-history-drawer"] .tp-history-drawer__toggle');
      const expanded = tog?.getAttribute('aria-expanded') === 'true';
      const card = document.getElementById('subagent-tu-b5d-1');
      if (!card) return null;
      const r = card.getBoundingClientRect();
      const inView = r.top < window.innerHeight && r.bottom > 0;
      const highlighted = card.classList.contains('subagent-group--focused');
      return { expanded, inView, highlighted, top: Math.round(r.top) } ;
    })()`), 8000, 200);
    if (!observed || !observed.expanded || !observed.inView || !observed.highlighted) {
      throw new Error(`子Agent抽屉定位断言失败：${JSON.stringify(observed)}`);
    }
    log(`     A4-B5D-1 子Agent：expanded=${observed.expanded} inView=${observed.inView} highlighted=${observed.highlighted}`);
    // 对照组：bgtask-history-drawer 同形态——经 store.focusBackgroundTask 定位归档后台卡，
    // watch 先展开抽屉再滚动高亮（与子 Agent watch 同源实现）。
    await storeDo(ws, 'session', `st.focusBackgroundTask('bt-b5d-1'); return 'ok';`, 'focus 归档后台卡');
    const bgObserved = await waitFor('后台任务历史抽屉展开+定位+高亮', async () => evalExpr(ws, `(() => {
      const tog = document.querySelector('[data-testid="bgtask-history-drawer"] .tp-history-drawer__toggle');
      const expanded = tog?.getAttribute('aria-expanded') === 'true';
      const card = document.getElementById('bg-task-bt-b5d-1');
      if (!card) return null;
      const r = card.getBoundingClientRect();
      const inView = r.top < window.innerHeight && r.bottom > 0;
      const highlighted = card.classList.contains('subagent-group--focused');
      return { expanded, inView, highlighted };
    })()`), 8000, 200);
    if (!bgObserved || !bgObserved.expanded || !bgObserved.inView || !bgObserved.highlighted) {
      throw new Error(`后台任务抽屉定位断言失败（对照）：${JSON.stringify(bgObserved)}`);
    }
    log(`     A4-B5D-1 后台任务对照：expanded=${bgObserved.expanded} inView=${bgObserved.inView} highlighted=${bgObserved.highlighted}`);
  });

  // ── A4-B4E-1：B4-03/04 + B4-08 等价真窗长图导出（PNG + JPEG 各一次）────────
  // 夹具经隔离 DB 直插（导出读 DB 而非 pinia）：会话 + 若干消息含 2 条 system:task_notification
  //（隐藏通知，导出计数口径 B4-08）+ 一条 Agent tool_use/tool_result（真实终态耗时 42s，B4-04）。
  const sid = await seedDesktopExportFixture();
  const exportOutDir = path.join(ISO_ROOT, 'desktop-export-out');
  mkdirSync(exportOutDir, { recursive: true });
  for (const fmt of ['png', 'jpeg']) {
    await check(`A4-B4E-1 B4-03/04/08 桌面真窗 ${fmt.toUpperCase()} 长图导出：成功完成 + 产物存在 + 零 measurement-mismatch + 导出图零通知胶囊`, async () => {
      // 两次导出间隔：终态 overlay 1.2s 复位定时器——未复位时新 start 被 running 守卫拒（error 相）。
      await sleep(1800);
      // 真窗订阅导出进度事件（捕获 error/终态 + measurement-mismatch 文案）。
      await evalExpr(ws, `(() => {
        window.__b4events = [];
        if (!window.__b4sub) window.__b4sub = window.claudeLink.onImageExportProgress((p) => window.__b4events.push({ phase: p.phase, message: p.message }));
        return 'ok';
      })()`);
      const baseTargets = await (await fetch(`http://127.0.0.1:${String(DESKTOP_CDP_PORT)}/json`, { signal: AbortSignal.timeout(10000) })).json();
      const baseIds = new Set(baseTargets.map((t) => t.id));
      const startRet = await evalExpr(ws, `window.claudeLink.startImageExport(${JSON.stringify(sid)}, '${fmt}').then((r) => JSON.stringify(r))`);
      const start = JSON.parse(String(startRet));
      if (!start.ok) throw new Error(`${fmt} 导出发起失败：${JSON.stringify(start)}`);
      // 导出隐藏窗 target（type=page 且 url 含 export）——同 CDP 端口可见。
      let exportWs = null;
      try {
        exportWs = await waitFor(`${fmt} 导出隐藏窗出现`, async () => {
          const targets = await (await fetch(`http://127.0.0.1:${String(DESKTOP_CDP_PORT)}/json`, { signal: AbortSignal.timeout(10000) })).json();
          const fresh = targets.find((t) => t.type === 'page' && !baseIds.has(t.id) && t.url.includes('export'));
          if (!fresh) return null;
          return connectWsDirect(fresh.webSocketDebuggerUrl);
        }, 20000, 400);
        // 导出窗结构断言：通知胶囊 DOM 节点零命中（B4-03 的 DOM 面）。
        // R3-P2-07（round-003 F4）：旧探针仅查 capsule===0（连 body>0 都未断言，空窗也绿）——
        // 补齐：① body 有真实渲染内容；② 异步 Agent 工具行渲染真实终态耗时 42s（夹具注入
        // durationMs:42000，B4-04 的 DOM 面）；③ 零「后台运行中」运行态残留文案。
        await waitFor(`${fmt} 导出窗消息渲染`, async () => evalExpr(exportWs, `!!document.querySelector('.message-list--export .message-list__inner')`), 20000, 300);
        const domProbe = await evalExpr(exportWs, `(() => {
          const text = document.body.textContent || '';
          return {
            capsule: document.querySelectorAll('[data-testid="task-notification-headline"], .bubble-task-notif').length,
            body: text.length,
            has42s: /42(?:\\.0)?s/.test(text),
            hasRunningBg: text.includes('后台运行中'),
          };
        })()`);
        if (domProbe.capsule !== 0) throw new Error(`${fmt} 导出窗渲染通知胶囊（count=${domProbe.capsule}，B4-03 必红）`);
        if (!(domProbe.body > 0)) throw new Error(`${fmt} 导出窗 body 为空（消息未真实渲染，空窗假绿必红）`);
        if (!domProbe.has42s) throw new Error(`${fmt} 导出窗未渲染子 Agent 真实终态耗时 42s（B4-04 DOM 面必红）`);
        if (domProbe.hasRunningBg) throw new Error(`${fmt} 导出窗残留「后台运行中」运行态文案（B4-03 必红）`);
        log(`     A4-B4E-1 ${fmt} 导出窗 DOM：capsule=0 bodyLen=${domProbe.body} 42s=${domProbe.has42s} 零后台运行中=${!domProbe.hasRunningBg}`);
      } finally {
        try { exportWs?.close(); } catch { /* 尽力而为 */ }
      }
      // resolveExportTarget 直答（免 FilePickerDialog）：轮询直到 capturing 完成挂起 pending。
      // 同时盯 error 事件——若导出已失败（如 measurement-mismatch），立即带真实原因退出，不空耗 90s。
      let resolved = 'false';
      const deadline = Date.now() + 90000;
      while (String(resolved) !== 'true' && Date.now() < deadline) {
        const earlyErr = await evalExpr(ws, `(() => (window.__b4events || []).find((e) => e.phase === 'error') ?? null)()`);
        if (earlyErr) throw new Error(`${fmt} 导出过程进入 error 相（目标协商未完成）：${JSON.stringify(earlyErr)}`);
        resolved = await evalExpr(ws, `window.claudeLink.resolveExportTarget(${JSON.stringify(start.jobId)}, { kind: 'save', dir: ${JSON.stringify(exportOutDir)}, filename: 'a4-b4e-${fmt}' }).then((r) => JSON.stringify(r))`);
        if (String(resolved) !== 'true') await sleep(1000);
      }
      if (String(resolved) !== 'true') throw new Error(`${fmt} 90s 内 resolveExportTarget 未命中 pending`);
      // 等终态（done 或 error）进度事件。
      await waitFor(`${fmt} 导出终态`, async () => evalExpr(ws, `(() => window.__b4events.some((e) => e.phase === 'done' || e.phase === 'error'))()`), 60000, 500);
      const events = await evalExpr(ws, `(() => window.__b4events.slice())()`);
      const bad = (events || []).filter((e) => e.phase === 'error' || /measurement-mismatch|测量/.test(e.message || ''));
      if (bad.length > 0) throw new Error(`${fmt} 导出过程出现错误/measurement-mismatch：${JSON.stringify(bad)}`);
      if (!(events || []).some((e) => e.phase === 'done')) throw new Error(`${fmt} 导出未到达 done 终态：${JSON.stringify(events)}`);
      // 产物存在（文件扩展名：png / jpg）。
      const ext = fmt === 'png' ? '.png' : '.jpg';
      const files = readdirSync(exportOutDir).filter((f) => f.toLowerCase().endsWith(ext));
      if (files.length === 0) throw new Error(`${fmt} 导出产物缺失（${exportOutDir} 无 ${ext} 文件）`);
      log(`     A4-B4E-1 ${fmt} 导出落盘：${files.join(', ')}，终态 done，零 measurement-mismatch`);
    });
  }
}

// 隔离 DB 直插导出夹具（导出读 DB：getRenderableMessagesBySession）。经 Electron as-node
// 进程 require better-sqlite3（与 seedWebFixture 同款），零真实用户配置写入（DESKTOP_DB_PATH 在
// 隔离 --user-data-dir 内，随 ISO_ROOT 用后删除）。
async function seedDesktopExportFixture() {
  const sid = `a4-b4e-desktop-${Date.now()}`;
  const electronBin = (await import('node:module')).createRequire(import.meta.url)('electron');
  const now = Date.now();
  const notif = (taskId, toolUseId, status, durationMs) => JSON.stringify({ version: 1, taskId, toolUseId, status, title: '后台任务', durationMs, taskType: 'local_agent' });
  const toolUseId = 'tu-b4e-agent';
  const script = `
    const Database = require('better-sqlite3');
    const db = new Database(${JSON.stringify(DESKTOP_DB_PATH)});
    db.pragma('busy_timeout = 3000');
    const tx = db.transaction(() => {
      db.prepare('INSERT INTO sessions (id, name, model) VALUES (?, ?, ?)').run(${JSON.stringify(sid)}, 'A4-B4E-desktop-fixture', 'e2e-stub');
      const ins = db.prepare('INSERT INTO messages (id, session_id, role, content, event_type, process_kind, parent_agent_id, tool_use_id, title, is_error, duration_ms, ended_at, created_at) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, 0, NULL, NULL, ?)');
      const at = (ms) => new Date(ms).toISOString();
      ins.run('b4e-u1', ${JSON.stringify(sid)}, 'user', '导出测试：派发一个后台子Agent', 'message', 'message', null, null, at(${String(now - 120000)}));
      ins.run('b4e-tool', ${JSON.stringify(sid)}, 'assistant', ${JSON.stringify(JSON.stringify({ name: 'Agent', input: { description: '后台任务', subagent_type: 'Explore' } }))}, 'tool_use', 'tool:Agent', ${JSON.stringify(toolUseId)}, '后台任务', at(${String(now - 119000)}));
      ins.run('b4e-result', ${JSON.stringify(sid)}, 'tool', ${JSON.stringify(JSON.stringify({ isAsync: true, status: 'async_launched' }))}, 'tool_result', 'tool_result', ${JSON.stringify(toolUseId)}, null, at(${String(now - 118000)}));
      // 两条隐藏通知（B4-08：测量器/渲染器口径须一致，零 measurement-mismatch）。
      ins.run('b4e-n1', ${JSON.stringify(sid)}, 'system', ${JSON.stringify(notif('t1', toolUseId, 'completed', 42000))}, 'task_notification', 'system:task_notification', null, null, at(${String(now - 60000)}));
      ins.run('b4e-n2', ${JSON.stringify(sid)}, 'system', ${JSON.stringify(notif('t2', 'tu-other', 'stopped', 3100))}, 'task_notification', 'system:task_notification', null, null, at(${String(now - 59000)}));
      ins.run('b4e-a1', ${JSON.stringify(sid)}, 'assistant', '子Agent 已完成，结果汇总如下。', 'message', null, null, null, at(${String(now - 58000)}));
    });
    tx(); db.close(); console.log('insert-ok');
  `;
  const r = spawnSync(electronBin, ['-e', script], { cwd: process.cwd(), encoding: 'utf8', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true, timeout: 30000 });
  if (r.status !== 0 || !String(r.stdout).includes('insert-ok')) {
    throw new PreconditionError(`A4-B4E 桌面夹具落库失败：status=${r.status} out=${String(r.stdout).slice(-120)} err=${String(r.stderr).slice(-160)}`);
  }
  log(`  [a4-b4e-desktop-fixture] 夹具落库 OK（sid=${sid}，DB 在隔离 user-data-dir 内）`);
  return sid;
}
// 直连给定 WS URL（getPageTarget 的 URL 版；导出窗 CDP target 专用）。
async function connectWsDirect(url) {
  const ws = new WebSocket(url);
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve); ws.addEventListener('error', () => reject(new Error('导出窗 WS connect failed'))); });
  return ws;
}

async function runDesktop(ws) {
  await runA1(ws);
  await runA5(ws);
  await runA6(ws);
  await runA7(ws);
  await runB6DesktopEquivalents(ws);
}

// ══ 网页端子套件（A4-20/21、A7-09 网页半边）═══════════════════════════════
// ISO 自举（web-access-e2e 同款纪律）：seed 配置（webAccess enabled + bypassPermissions）+
// 独立 userData + headless Chrome 经 LAN IP（非 127.0.0.1）访问；夹具 DB 直插触发头消息。
async function deriveLanIp() {
  const ifs = os.networkInterfaces();
  for (const list of Object.values(ifs)) {
    for (const i of list ?? []) {
      if (i.internal || i.family !== 'IPv4') continue;
      if (i.address.startsWith('100.64.') || i.address.startsWith('169.254.')) continue; // CGNAT/链路本地跳过
      return i.address;
    }
  }
  return null;
}
async function launchWebIso() {
  ensureBuildFresh();
  // R2-P2-07（round-003 F1）端口等待：桌面组 teardown 后 9223/9224 监听可能残留（含僵尸 socket
  // 形态，见 waitPortIdleSevenItems 注记）——两态等待；本套件无自动清理（占用即拒绝复用既有语义不变）。
  for (const [port, what] of [[WEB_APP_CDP_PORT, 'web Electron 9223'], [WEB_CHROME_CDP_PORT, 'web Chrome 9224']]) {
    await waitPortIdleSevenItems(port, what);
  }
  // 读真实配置作底稿（只读）：webAccessToken 必需。
  const { readFileSync } = await import('node:fs');
  const realCfgPath = path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'claude-link', 'claude-link-config.json');
  if (!existsSync(realCfgPath)) throw new PreconditionError(disp(`真实配置不可读（${realCfgPath}）：网页端子套件需 webAccessToken 底稿`));
  const base = JSON.parse(readFileSync(realCfgPath, 'utf8'));
  if (typeof base.webAccessToken !== 'string' || base.webAccessToken.length === 0) {
    throw new PreconditionError(disp('真实配置 webAccessToken 缺失——网页访问未初始化'));
  }
  // 空闲端口（8791 起避真实实例）。
  webPort = 0;
  for (let p = 8791; p < 8810; p++) {
    if ((findListenerPids(p) ?? [1]).length === 0) { webPort = p; break; }
  }
  if (!webPort) throw new PreconditionError('8791-8810 无空闲端口');
  webToken = base.webAccessToken;
  // seed 配置（web-access 同款三项覆盖 + stub 供应商（.invalid 假端点，零真实计费））。
  const seed = { ...base };
  seed.webAccess = { ...(base.webAccess ?? {}), enabled: true, port: webPort };
  seed.workingDirectory = WEB_FIXTURE_DIR;
  seed.permissionMode = 'bypassPermissions';
  seed.encryptedApiKey = 'sk-e2e-seven-items-stub-not-a-real-key';
  seed.apiKeyEncoding = 'plain';
  seed.providerProfiles = [
    ...(base.providerProfiles ?? []),
    {
      id: 'e2e-seven-items-stub',
      name: 'E2E Seven Items Stub',
      note: 'seven-items e2e 夹具专用（plain 测试密钥；.invalid 假端点，零真实计费）',
      apiBaseUrl: 'https://seven-items-stub.invalid',
      models: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
      encryptedApiKey: 'sk-e2e-seven-items-stub-not-a-real-key',
      apiKeyEncoding: 'plain',
    },
  ];
  mkdirSync(WEB_APP_DIR, { recursive: true });
  mkdirSync(WEB_FIXTURE_DIR, { recursive: true });
  writeFileSync(WEB_CONFIG_PATH, JSON.stringify(seed, null, 2), 'utf8');
  // R1-P2-04（F4）：网页端子套件同样隔离真实 CLI 家目录（透传链同桌面组 spawn）。
  webElectronProc = spawn(ELECTRON_EXE, ['.', `--user-data-dir=${WEB_APP_DIR}`, `--remote-debugging-port=${String(WEB_APP_CDP_PORT)}`], {
    cwd: REPO_ROOT, stdio: 'ignore', windowsHide: true, env: spawnEnvWithIsoClaudeHome(),
  });
  // 等 web access 端口监听。
  await waitFor('web access 端口监听', async () => {
    const pids = findListenerPids(webPort);
    return pids && pids.length > 0 ? pids[0] : null;
  }, 90000, 500);
  // headless Chrome。
  const programFiles = process.env['ProgramFiles'];
  const programFilesX86 = process.env['ProgramFiles(x86)'];
  const candidates = [
    process.env.CLAUDE_LINK_E2E_CHROME,
    programFiles && path.join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    programFilesX86 && path.join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(process.env.LOCALAPPDATA ?? '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    programFilesX86 && path.join(programFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    programFiles && path.join(programFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ].filter(Boolean);
  let chromeBin = null;
  for (const c of candidates) { try { if (existsSync(c)) { chromeBin = c; break; } } catch { /* 尽力而为 */ } }
  if (!chromeBin) throw new PreconditionError('未发现 Chrome/Edge 可执行文件（可用 CLAUDE_LINK_E2E_CHROME 显式指定）');
  webChromeProc = spawn(chromeBin, [
    '--headless=new', `--remote-debugging-port=${String(WEB_CHROME_CDP_PORT)}`, `--user-data-dir=${WEB_CHROME_DIR}`,
    '--no-first-run', '--no-default-browser-check', '--window-size=1440,900', 'about:blank',
  ], { stdio: 'ignore', windowsHide: true });
  await waitFor('chrome CDP target', () => getPageTarget(WEB_CHROME_CDP_PORT).catch(() => null), 30000, 500);
  log(`网页端 ISO 就绪：web 端口=${webPort} electron PID=${webElectronProc.pid} chrome PID=${webChromeProc.pid}`);
}
// 夹具 DB 直插：持久会话 + 触发头消息（system:task_notification 已停止终态）+ 子过程工具行消息。
async function seedWebFixture() {
  const now = Date.now();
  const sid = `a4-web-fixture-${now}`;
  const electronBin = (await import('node:module')).createRequire(import.meta.url)('electron');
  const toolUseId = 'toolu-a4-web-1';
  const notification = JSON.stringify({
    version: 1, taskId: 'task-a4-web-1', toolUseId, status: 'stopped',
    title: '上海天气查询', summary: '被用户停止', durationMs: 4200, taskType: 'local_agent', subagentType: 'Explore',
  });
  const script = `
    const Database = require('better-sqlite3');
    const db = new Database(${JSON.stringify(WEB_DB_PATH)});
    db.pragma('busy_timeout = 3000');
    const tx = db.transaction(() => {
      db.prepare('INSERT INTO sessions (id, name, provider_override, working_dir) VALUES (?, ?, ?, ?)')
        .run(${JSON.stringify(sid)}, 'A4-web-fixture', 'e2e-seven-items-stub', ${JSON.stringify(WEB_FIXTURE_DIR)});
      const ins = db.prepare('INSERT INTO messages (id, session_id, role, content, event_type, cost_usd, duration_ms, ended_at, process_kind, parent_agent_id, tool_use_id, title, is_error, created_at) VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL, ?, NULL, ?, ?, 0, ?)');
      ins.run(${JSON.stringify(`aw-u-${now}`)}, ${JSON.stringify(sid)}, 'user', '开 subagent 查询上海天气', 'message', 'message', null, null, ${JSON.stringify(new Date(now - 3000).toISOString())});
      // 子过程工具行（Agent 工具调用，已停止终态反查键=toolUseId）。
      ins.run(${JSON.stringify(`aw-tool-${now}`)}, ${JSON.stringify(sid)}, 'assistant', '{"name":"Agent","input":{"description":"上海天气","subagent_type":"Explore"}}', 'tool_use', 'tool:Agent', ${JSON.stringify(toolUseId)}, null, ${JSON.stringify(new Date(now - 2500).toISOString())});
      // 唤醒触发头（已停止真实终态，version=1 契约）。
      ins.run(${JSON.stringify(`aw-n-${now}`)}, ${JSON.stringify(sid)}, 'system', ${JSON.stringify(notification)}, 'task_notification', 'system:task_notification', null, null, ${JSON.stringify(new Date(now - 2000).toISOString())});
      ins.run(${JSON.stringify(`aw-a-${now}`)}, ${JSON.stringify(sid)}, 'assistant', '主会话唤醒回复：上海任务已按您的要求停止。', 'message', null, null, null, ${JSON.stringify(new Date(now - 1000).toISOString())});
    });
    tx();
    db.close();
    console.log('insert-ok');
  `;
  const r = spawnSync(electronBin, ['-e', script], { cwd: process.cwd(), encoding: 'utf8', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true, timeout: 30000 });
  if (r.status !== 0 || !String(r.stdout).includes('insert-ok')) {
    throw new PreconditionError(`A4 网页夹具落库失败：status=${r.status} out=${String(r.stdout).slice(-120)} err=${String(r.stderr).slice(-160)}`);
  }
  log(`  [a4-web-fixture] 夹具落库 OK（sid=${sid}）`);
  return sid;
}
async function runWeb(ws) {
  console.log('\n── A4-20/21 + A7-09 网页端子套件（非安全 http:// 上下文）──');
  await launchWebIso();
  const sid = await seedWebFixture();
  const chromeWs = await connectWs(WEB_CHROME_CDP_PORT, 'web-chrome');
  const lanIp = await deriveLanIp();
  if (!lanIp) throw new PreconditionError('未发现非 internal IPv4 网卡（A4-20 需真实非安全 http:// 上下文）');
  const webUrl = `http://${lanIp}:${webPort}/#token=${encodeURIComponent(webToken)}`;
  await cdpCall(chromeWs, 'Page.enable');
  await cdpCall(chromeWs, 'Runtime.enable');
  await cdpCall(chromeWs, 'Page.navigate', { url: webUrl });
  await waitFor('网页端桥连接', async () => evalExpr(chromeWs, `typeof window.claudeLink === 'object' && !!document.querySelector('#app') && document.querySelector('#app').children.length > 0`), 40000, 500);
  const webPinia = `(async () => {
    const app = document.querySelector('#app');
    const pinia = app && app.__vue_app__ ? app.__vue_app__.config.globalProperties.$pinia : null;
    return pinia && pinia._s ? pinia._s.get('session') : null;
  })()`;
  // 打开夹具会话。
  await waitFor('夹具会话进列表', async () => evalExpr(chromeWs, `(async () => { const st = await (${webPinia}); if (!st) return null; return st.sessions.find((x) => x.id === ${JSON.stringify(sid)}) ?? null; })()`), 20000, 400) !== null;
  await evalExpr(chromeWs, `(async () => { const st = await (${webPinia}); const s = st.sessions.find((x) => x.id === ${JSON.stringify(sid)}); if (!s) return 'no'; void st.switchSession(s); return 'ok'; })()`);
  await sleep(800);

  await check('A4-20① 非安全上下文零 secure-only 报错（crypto.randomUUID 可用 + 零 exceptionThrown 伴生）', async () => {
    const host = await evalExpr(chromeWs, 'location.host');
    if (host !== `${lanIp}:${webPort}`) throw new Error(`当前 origin=${host} 非 LAN IP 形态（A4-20 前提破坏）`);
    const uuidType = await evalExpr(chromeWs, 'typeof crypto.randomUUID');
    if (uuidType !== 'function') throw new Error(`typeof crypto.randomUUID=${uuidType}（非安全上下文 polyfill 失效）`);
    const proto = await evalExpr(chromeWs, 'location.protocol');
    if (proto !== 'http:') throw new Error(`protocol=${proto}（须为非安全 http://）`);
  });

  await check('A4-20② 主对话零胶囊 + 派发工具行真实终态 + 唤醒回复完整（B4 主对话流去噪，共享组件树网页端同源）', async () => {
    // B4：system:task_notification 不再渲染为独立通知胶囊；终态由派发工具行（ProcessGroup/
    // ToolCallBlock）反查 task-outcomes 收敛，主对话只保留工具行 + 唤醒回复。
    const s = await evalExpr(chromeWs, `(() => {
      const text = document.body.textContent || '';
      return {
        // 零胶囊：旧通知胶囊节点彻底移除（B4 结构钉）。
        zeroCapsule: document.querySelectorAll('[data-testid="task-notification-headline"], .bubble-task-notif').length === 0,
        // 派发工具行真实终态：Agent 工具行在场且带终态标记（已中断/已停止/已完成任一）。
        toolRowTerminal: text.includes('上海天气') && (text.includes('已中断') || text.includes('已停止') || text.includes('已完成')),
        // 唤醒回复正文可见。
        wakeupVisible: text.includes('主会话唤醒回复') || text.includes('按您的要求停止'),
        // 单槽唯一停止钮：停止控制只在右侧任务面板，主对话区零停止按钮（B3-08）。
        bodyLen: text.length,
      };
    })()`);
    if (!s.zeroCapsule) throw new Error('主对话仍渲染旧 system:task_notification 胶囊（B4 去噪未生效）');
    if (!s.toolRowTerminal) throw new Error('派发工具行未呈现真实终态（已中断/已停止/已完成）');
    if (!s.wakeupVisible) throw new Error('主会话唤醒回复正文未渲染（冷加载终态源断链）');
    log(`     零胶囊 + 工具行真实终态 + 唤醒正文均渲染（bodyLen=${s.bodyLen}）`);
  });

  await check('A4-20③ 单停/全停走统一后端接口：网页端调 stopRunningTask 得结构化回包（零「未知通道」）', async () => {
    // 空参纵深拦截面（结构化拒绝而非通道缺失——证明 CHAT_STOP_TASK 经注册表对网页可用）。
    const r1 = await evalExpr(chromeWs, `window.claudeLink.stopRunningTask('', '')`);
    const r2 = await evalExpr(chromeWs, `window.claudeLink.stopRunningTask(${JSON.stringify(sid)}, 'not-exist-task')`);
    if (!r1 || typeof r1 !== 'object') throw new Error(`stopRunningTask 空参回包异常：${JSON.stringify(r1)}`);
    if (r1.ok !== false || (!r1.code && !r1.message)) throw new Error(`空参未走结构化拒绝：${JSON.stringify(r1)}`);
    if (!r2 || typeof r2 !== 'object' || r2.ok === undefined) throw new Error(`stopRunningTask 未返回结构化对象（通道缺失或桥断）：${JSON.stringify(r2)}`);
    if (typeof r2.error === 'string' && r2.error.includes('未知通道')) throw new Error('CHAT_STOP_TASK 未进网页可调用注册表');
    log(`     空参回包 code=${r1.code ?? '-'}；不存在任务回包 ok=${r2.ok} code=${r2.code ?? '-'}`);
  });

  await check('A4-21① 刷新重连后持久化还原：主对话零胶囊 + 派发工具行「已中断」真实终态 + 唤醒回复完整（F5 等价 Page.navigate 重载，B4 去噪）', async () => {
    // 首载已把 token 落 localStorage.clWebToken（takeTokenFromHash 读出即存）——刷新用裸 origin
    // URL（无 hash），规避 hash 路由把 #token= 误解析为路由路径的竞态（token hash 仅首载入口语义）。
    await cdpCall(chromeWs, 'Page.navigate', { url: `http://${lanIp}:${webPort}/` });
    await waitFor('刷新后桥连接恢复', async () => evalExpr(chromeWs, `typeof window.claudeLink === 'object' && !!document.querySelector('#app') && document.querySelector('#app').children.length > 0 && (location.hash === '#/' || location.hash === '')`), 40000, 500);
    await waitFor('刷新后夹具会话恢复', async () => evalExpr(chromeWs, `(async () => { const st = await (${webPinia}); return st ? st.sessions.find((x) => x.id === ${JSON.stringify(sid)}) ?? null : null; })()`), 20000, 400) !== null;
    // 恢复 active 会话（切换回夹具会话）并等消息装载完成（getSessionMessages 异步回包）。
    await evalExpr(chromeWs, `(async () => { const st = await (${webPinia}); const s = st.sessions.find((x) => x.id === ${JSON.stringify(sid)}); if (st.activeSession?.id !== s.id) void st.switchSession(s); return 'ok'; })()`);
    await waitFor('刷新后消息装载', async () => evalExpr(chromeWs, `(async () => {
      const st = await (${webPinia});
      if (!st || st.activeSession?.id !== ${JSON.stringify(sid)}) return null;
      return st.messages.length > 0 ? st.messages.length : null;
    })()`), 20000, 400) !== null;
    await sleep(600);
    const s = await evalExpr(chromeWs, `(() => {
      const text = document.body.textContent || '';
      const stIds = [...document.querySelectorAll('[data-testid]')].map((n) => n.getAttribute('data-testid'));
      return {
        zeroCapsule: !stIds.includes('task-notification-headline') && !document.querySelector('.bubble-task-notif'),
        // 派发工具行（Agent）真实终态：no result + 已中断（B4 主对话零通知胶囊后由工具行承载终态）。
        toolRowTerminal: text.includes('上海天气') && text.includes('已中断'),
        wakeupPresent: text.includes('主会话唤醒回复') || text.includes('按您的要求停止'),
        noDegradedCompleted: !(text.includes('上海天气') && text.includes('已完成')),
        bodyLen: text.length,
      };
    })()`);
    if (!s.zeroCapsule) throw new Error('主对话仍渲染独立通知胶囊（B4 去噪未生效）');
    if (!s.toolRowTerminal) throw new Error('派发工具行未呈现真实终态「已中断」（冷加载终态源断链）');
    if (!s.wakeupPresent) throw new Error('主会话唤醒回复正文未渲染');
    if (!s.noDegradedCompleted) throw new Error('已中断退化为「已完成」绿勾（M-A4-2 反钉命中）');
    log(`     刷新重连还原完整（零胶囊 + 工具行已中断 + 唤醒正文保留，bodyLen=${s.bodyLen}）`);
  });

  await check('A4-21② 只读受限态停止禁用：可写对照可见 → 真桥接绑定后单停/全停消失 + 精确 bridge_readonly 拒绝码（FF-05/P2-01）', async () => {
    const { readFileSync: rfs } = await import('node:fs');
    // ── ① 结构层（B3/B4 口径）：派发工具行零停止钮 + 右侧任务面板唯一单停 + IPC bridge_readonly 拒绝先于委托 ──
    const panelRaw = rfs(path.join(REPO_ROOT, 'src', 'renderer', 'components', 'task', 'TaskQueuePanel.vue'), 'utf8');
    const toolRaw = rfs(path.join(REPO_ROOT, 'src', 'renderer', 'components', 'chat', 'ToolCallBlock.vue'), 'utf8');
    const ipcRaw = rfs(path.join(REPO_ROOT, 'src', 'main', 'ipc-handlers.ts'), 'utf8');
    const panel = stripCodeComments(panelRaw);
    const tool = stripCodeComments(toolRaw);
    const ipc = stripCodeComments(ipcRaw);
    // B3：bridgeLocked computed（右侧面板）+ 唯一单停 TaskStopHoldButton v-if 真门（无「全部停止」）。
    const panelBridgeLocked = /bridgeLocked\s*=\s*computed\(\(\)\s*=>\s*sessionStore\.activeSession\?\.bridgePlatform\s*!=\s*null\)/.test(panel);
    const panelSingleStop = /<TaskStopHoldButton[\s\S]{0,120}v-if="!bridgeLocked\s*&&\s*!t\.status\s*&&\s*Boolean\(t\.taskId\.trim\(\)\)"/.test(panel);
    const panelNoStopAll = !/bg-task-stop-all|handleStopAll/.test(panel);
    // B3：ToolCallBlock 主对话派发行零停止按钮（showBackgroundStopButton/bgStopTaskId 已彻底移除；
    // .tool-row__controls 恰 4 处出现 = template 容器 + 注释 ×2 + CSS 选择器，无 <TaskStopHoldButton>）。
    const toolNoStop = !/showBackgroundStopButton|bgStopTaskId|<TaskStopHoldButton/.test(tool)
      && /class="tool-row__controls"/.test(toolRaw);
    // IPC：CHAT_STOP_TASK handler 内绑定 sessionId 后、委托 stopRunningTask 之前的 bridge_readonly 拒绝分支。
    const handlerIdx = ipc.indexOf('regInvokeHandler(IPC_CHANNELS.CHAT_STOP_TASK');
    if (handlerIdx < 0) throw new Error('结构层失败：CHAT_STOP_TASK handler 不存在');
    const handlerSeg = ipc.slice(handlerIdx, handlerIdx + 1400);
    const rejectIdx = handlerSeg.indexOf("code: 'bridge_readonly'");
    const delegateIdx = handlerSeg.indexOf('stopRunningTask(sessionId, taskId)');
    const ipcRejectReal = rejectIdx >= 0 && delegateIdx >= 0 && rejectIdx < delegateIdx
      && /bridgeBindingList\(\)\.some\(\(b\)\s*=>\s*b\.sessionId\s*===\s*sessionId\)/.test(handlerSeg.slice(0, rejectIdx));
    if (!panelBridgeLocked || !panelSingleStop || !panelNoStopAll) throw new Error(`结构层失败：右侧面板单停门不全（bridgeLocked=${panelBridgeLocked} 单停=${panelSingleStop} 零全停=${panelNoStopAll}）`);
    if (!toolNoStop) throw new Error('结构层失败：ToolCallBlock 主对话派发行仍残留停止钮（B3 收口未生效）');
    if (!ipcRejectReal) throw new Error('结构层失败：CHAT_STOP_TASK bridge_readonly 拒绝分支未在委托前绑定 sessionId');
    log('     结构层（剥注释）：bridgeLocked + 右侧唯一单停 v-if + ToolCallBlock 零停止钮 + IPC 拒绝先于委托，全在位');

    // ── ② 可写对照：非桥接会话，活跃后台任务 → 右侧唯一单停钮可见；停止回包非 bridge_readonly ──
    const seedTasks = await evalExpr(chromeWs, `(async () => {
      const st = await (${webPinia});
      const s = st.sessions.find((x) => x.id === ${JSON.stringify(sid)});
      if (!s) return { ok: false, reason: 'no-session' };
      if (st.activeSession?.id !== s.id) void st.switchSession(s);
      st.backgroundTasks[${JSON.stringify(sid)}] = {
        'task-a4-web-1': { taskId: 'task-a4-web-1', toolUseId: 'toolu-a4-web-1', description: '可写对照任务1', startedAt: Date.now() },
        'task-a4-web-2': { taskId: 'task-a4-web-2', toolUseId: 'toolu-a4-web-2', description: '可写对照任务2', startedAt: Date.now() },
      };
      return { ok: true };
    })()`);
    if (!seedTasks || seedTasks.ok !== true) throw new Error(`可写对照播种失败：${JSON.stringify(seedTasks)}`);
    await sleep(600);
    // B3：主对话派发工具行零停止钮（旧 bar/stop-all 选择器已彻底移除，右侧面板才是停止唯一归属）。
    const writableVisible = await evalExpr(chromeWs, `({
      oldBar: !!document.querySelector('[data-testid="background-task-bar"]'),
      stopAll: !!document.querySelector('[data-testid="bg-task-stop-all"]'),
      toolRowStops: document.querySelectorAll('.tool-row__bg-bar, .tool-row__bg-stop').length,
    })`);
    // 主动读 activeSession.bridgePlatform（可写对照应为 null，即非桥接）
    const writablePlatform = await evalExpr(chromeWs, `(async () => { const st = await (${webPinia}); return st.activeSession ? (st.activeSession.bridgePlatform ?? null) : 'no-active'; })()`);
    if (writablePlatform !== null) throw new Error(`可写对照 bridgePlatform=${JSON.stringify(writablePlatform)}（预期 null）`);
    if (writableVisible.oldBar || writableVisible.stopAll) throw new Error(`B3 旧后台任务条/全停钮仍渲染：${JSON.stringify(writableVisible)}`);
    if (writableVisible.toolRowStops > 0) throw new Error(`主对话派发工具行仍渲染停止钮（B3 收口失效）：${JSON.stringify(writableVisible)}`);
    log(`     可写对照：bridgePlatform=null，主对话派发工具行零停止钮、无旧 bar/stop-all（停止唯一归属=右侧面板）`);
    const writableReply = await evalExpr(chromeWs, `window.claudeLink.stopRunningTask(${JSON.stringify(sid)}, 'task-a4-web-1')`);
    if (!writableReply || typeof writableReply !== 'object' || writableReply.ok === undefined) throw new Error(`可写对照停止回包非结构化：${JSON.stringify(writableReply)}`);
    if (writableReply.code === 'bridge_readonly') throw new Error(`可写对照被误判桥接只读：${JSON.stringify(writableReply)}`);
    log(`     可写对照停止回包 code=${writableReply.code ?? '-'}（非 bridge_readonly）`);

    // ── ③ 隔离真桥接绑定：向 ISO 库写 bridge_bindings 活跃行（platform=feishu），刷新走真实 SESSION_LIST 装饰 ──
    const bindScript = `
      const Database = require('better-sqlite3');
      const db = new Database(${JSON.stringify(WEB_DB_PATH)});
      db.pragma('busy_timeout = 3000');
      const now = Date.now();
      db.prepare("INSERT INTO bridge_bindings (id, platform, session_key, user_id, chat_id, display_name, session_id, created_at, last_active_at) VALUES (?, 'feishu', ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(session_key) DO UPDATE SET session_id=excluded.session_id, unbound_at=NULL, last_active_at=excluded.last_active_at")
        .run('a4-bridge-bind-e2e', 'e2e:a4-bridge-bind', 'e2e-user', 'e2e-chat', 'E2E Bridge', ${JSON.stringify(sid)}, now, now);
      console.log('bind-ok');
      db.close();
    `;
    const electronBin = (await import('node:module')).createRequire(import.meta.url)('electron');
    const br = spawnSync(electronBin, ['-e', bindScript], { cwd: process.cwd(), encoding: 'utf8', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true, timeout: 30000 });
    if (br.status !== 0 || !String(br.stdout).includes('bind-ok')) throw new PreconditionError(`桥接绑定播种失败：status=${br.status} out=${String(br.stdout).slice(-120)} err=${String(br.stderr).slice(-160)}`);
    // 真窗刷新重进 → listSessions 经 bridgeBindingList 装饰 bridgePlatform='feishu'（真实主进程数据）。
    await cdpCall(chromeWs, 'Page.navigate', { url: `http://${lanIp}:${webPort}/` });
    await waitFor('桥接态刷新后桥连接恢复', async () => evalExpr(chromeWs, `typeof window.claudeLink === 'object' && !!document.querySelector('#app') && document.querySelector('#app').children.length > 0`), 40000, 500);
    await waitFor('桥接态夹具会话恢复', async () => evalExpr(chromeWs, `(async () => { const st = await (${webPinia}); return st ? st.sessions.find((x) => x.id === ${JSON.stringify(sid)}) ?? null : null; })()`), 20000, 400) !== null;
    await evalExpr(chromeWs, `(async () => { const st = await (${webPinia}); const s = st.sessions.find((x) => x.id === ${JSON.stringify(sid)}); if (st.activeSession?.id !== s.id) void st.switchSession(s); return 'ok'; })()`);
    // 通过真实 IPC bridgeListBindings 交叉核验主进程绑定表（不是渲染层伪造）。
    const bindings = await evalExpr(chromeWs, `window.claudeLink.bridgeListBindings()`);
    if (!Array.isArray(bindings) || !bindings.some((b) => b.sessionId === sid && b.platform === 'feishu')) {
      throw new Error(`主进程 bridgeListBindings 未含夹具绑定：${JSON.stringify(bindings)}`);
    }
    // 等主进程装饰进入 store（switchSession 后 activeSession.bridgePlatform 由 listSessions 加载）。
    await waitFor('桥接标记进入 activeSession', async () => (await evalExpr(chromeWs, `(async () => { const st = await (${webPinia}); return st.activeSession ? (st.activeSession.bridgePlatform ?? null) : 'no-active'; })()`)) === 'feishu', 10000, 300);
    // 复播两条活跃任务（刷新清空内存桶）→ 只读态须隐藏单停/全停，工具行停止钮亦隐藏。
    await evalExpr(chromeWs, `(async () => {
      const st = await (${webPinia});
      st.backgroundTasks[${JSON.stringify(sid)}] = {
        'task-a4-web-1': { taskId: 'task-a4-web-1', toolUseId: 'toolu-a4-web-1', description: '桥接只读任务1', startedAt: Date.now() },
        'task-a4-web-2': { taskId: 'task-a4-web-2', toolUseId: 'toolu-a4-web-2', description: '桥接只读任务2', startedAt: Date.now() },
      };
      return 'ok';
    })()`);
    await sleep(600);
    const locked = await evalExpr(chromeWs, `({
      oldBar: !!document.querySelector('[data-testid="background-task-bar"]'),
      stopAll: !!document.querySelector('[data-testid="bg-task-stop-all"]'),
      singleStops: document.querySelectorAll('[data-testid="task-stop-hold-btn"]').length,
      toolStops: document.querySelectorAll('.tool-row__bg-bar, .tool-row__bg-stop').length,
    })`);
    if (locked.stopAll || locked.oldBar) throw new Error(`桥接只读态「全部停止」/旧后台任务条仍渲染：${JSON.stringify(locked)}`);
    if (locked.singleStops > 0) throw new Error(`桥接只读态右侧面板单停钮仍渲染（${locked.singleStops}）：${JSON.stringify(locked)}`);
    if (locked.toolStops > 0) throw new Error(`桥接只读态主对话派发工具行停止钮仍渲染（${locked.toolStops}）：${JSON.stringify(locked)}`);
    log(`     桥接只读：bridgePlatform=feishu（真实 IPC 绑定），全停/单停/工具行停止钮均隐藏（JSON=${JSON.stringify(locked)}）`);
    // 精确拒绝码：直调 stopRunningTask 必须返回 bridge_readonly（纵深拦截先于委托）。
    const readonlyReply = await evalExpr(chromeWs, `window.claudeLink.stopRunningTask(${JSON.stringify(sid)}, 'task-a4-web-1')`);
    if (!readonlyReply || readonlyReply.ok !== false || readonlyReply.code !== 'bridge_readonly') {
      throw new Error(`桥接停止未返回精确 bridge_readonly 拒绝码：${JSON.stringify(readonlyReply)}`);
    }
    log(`     桥接停止拒绝码=${readonlyReply.code}（精确）`);
    // 清除绑定（隔离库，随 ISO_ROOT teardown 删除）；恢复非桥接态供后续 A5-07/A7-09 用例。
    const unbindScript = `
      const Database = require('better-sqlite3');
      const db = new Database(${JSON.stringify(WEB_DB_PATH)});
      db.prepare("UPDATE bridge_bindings SET unbound_at = ? WHERE session_key = 'e2e:a4-bridge-bind'").run(Date.now());
      console.log('unbind-ok'); db.close();
    `;
    const ub = spawnSync(electronBin, ['-e', unbindScript], { cwd: process.cwd(), encoding: 'utf8', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true, timeout: 30000 });
    if (ub.status !== 0 || !String(ub.stdout).includes('unbind-ok')) log('⚠️ 桥接绑定清理失败（隔离库随 teardown 删除，不阻塞）');
  });

  // A5-07 网页域半边（R1-P2-03，round-002 F3）：切两下拉 → 整页刷新重进「设置 → 行为」→
  // 回显为最后一次保存的去括号选项、右缘齐平差 ≤1px 无布局漂移。改动只写 ISO 隔离配置
  //（web ISO 自举 seed 底稿，零真实配置触碰）；结束后还原聊天路由 + 夹具会话（A7-09 前置）。
  await check('A5-07(web 半边) 网页端切换两下拉后刷新重进行为页：回显=最后保存值、右缘齐平 ≤1px', async () => {
    // 深链进行为页（hash 路由，W-mcp-settings 同形态）。
    await evalExpr(chromeWs, `(location.hash = '#/config?tab=behavior'), true`);
    await waitFor('网页行为页两下拉可测', async () => evalExpr(chromeWs, `(() => {
      const panel = document.querySelector('[aria-labelledby="cfg-tab-behavior"]');
      if (!panel || panel.getBoundingClientRect().width <= 0) return null;
      const sels = [...document.querySelectorAll('.z-row select.z-select')];
      return sels.length === 2 ? sels.length : null;
    })()`), 15000, 400);
    // 等自动保存基线就绪（initialized=true）：面板 v-show 常挂、setup 后即可见可点，但
    // performInit（loadConfig→detectCli→loadStorageInfo→诊断）完成前 watch(configSnapshot)
    // 的 autosave 死（initialized=false 早退）——过早 fire 的直写只改内存、永不落盘
    //（diag 实证：store=high/plan 而 CONFIG_GET 恒 max/bypass）。现改守卫先行：
    // 静候 store.config 与 CONFIG_GET 主进程值一致（= 初始化装载完且基线建立）再 fire。
    await waitFor('网页 ConfigPage 初始化收口（store 与主进程回读一致）', async () => {
      const r = await evalExpr(chromeWs, `(async () => {
        const app = document.querySelector('#app');
        const pinia = app && app.__vue_app__ ? app.__vue_app__.config.globalProperties.$pinia : null;
        const st = pinia && pinia._s ? pinia._s.get('config') : null;
        const cfg = await window.claudeLink.getConfig();
        return st && cfg && st.config.defaultThinkingLevel === cfg.defaultThinkingLevel && st.config.permissionMode === cfg.permissionMode;
      })()`);
      return r === true;
    }, 20000, 400);
    // 切换（无间隔连发；option 去括号文案锚定，与桌面同构）。
    const fired = await evalExpr(chromeWs, `(() => {
      const fire = (anchorText, val) => {
        const el = [...document.querySelectorAll('.z-row select.z-select')]
          .find((s) => [...s.options].some((o) => (o.textContent || '').trim() === anchorText));
        if (!el) throw new Error('网页端找不到目标下拉：锚 ' + anchorText);
        el.value = val;
        el.dispatchEvent(new Event('change', { bubbles: true }));
      };
      fire('工作流', 'high');
      fire('规划模式', 'plan');
      return 'fired';
    })()`);
    if (fired !== 'fired') throw new Error('连续切换派发未完成');
    // 保存落定（round-003 F2，R2-P2-02：去掉 driver 显式 st.saveConfig() 绕行）：fire 直写
    // store.config 后不再由 driver 代为补存——页面的自动保存链（700ms 防抖；深链+刷新形态下
    // 由 performInit 收口补存兜住初始化窗口内编辑）承担真实落盘。判定语义不变：轮询主进程
    // CONFIG_GET 回读 === {high, plan} 才算保存落定（上限 15s）。
    const settle = await waitFor('网页端保存落定（CONFIG_GET 回读 high/plan）', async () => evalExpr(chromeWs, `(async () => {
      const cfg = await window.claudeLink.getConfig();
      return cfg && cfg.defaultThinkingLevel === 'high' && cfg.permissionMode === 'plan' ? true : null;
    })()`), 15000, 400);
    if (!settle) throw new Error('网页端保存落定超时（15s 内 CONFIG_GET 回读 ≠ {high, plan}——自动保存链未承接 fire 直写）');
    // 整页刷新（裸 origin，A4-21① 同形态）→ 重进行为页。
    await cdpCall(chromeWs, 'Page.navigate', { url: `http://${lanIp}:${webPort}/` });
    await waitFor('刷新后桥连接恢复', async () => evalExpr(chromeWs, `typeof window.claudeLink === 'object' && !!document.querySelector('#app') && document.querySelector('#app').children.length > 0 && (location.hash === '#/' || location.hash === '')`), 40000, 500);
    await evalExpr(chromeWs, `(location.hash = '#/config?tab=behavior'), true`);
    const g = await waitFor('刷新后网页行为页回显与几何可测', async () => evalExpr(chromeWs, `(() => {
      const sels = [...document.querySelectorAll('.z-row select.z-select')];
      if (sels.length !== 2) return null;
      const out = sels.map((s) => {
        const row = s.closest('.z-row');
        const rr = row.getBoundingClientRect();
        const cs = getComputedStyle(row);
        return {
          value: s.value,
          selRight: s.getBoundingClientRect().right,
          rowInnerRight: rr.right - (parseFloat(cs.paddingRight) || 0) - (parseFloat(cs.borderRightWidth) || 0),
        };
      });
      return {
        v1: out[0].value, v2: out[1].value,
        gap1: out[0].rowInnerRight - out[0].selRight,
        gap2: out[1].rowInnerRight - out[1].selRight,
        align: Math.abs(out[0].selRight - out[1].selRight),
      };
    })()`), 15000, 400);
    if (!g) throw new Error('刷新后网页行为页两下拉不可测');
    if (g.v1 !== 'high') throw new Error(`网页端思考强度刷新回显 ${g.v1} ≠ high（最后保存值丢失）`);
    if (g.v2 !== 'plan') throw new Error(`网页端权限刷新回显 ${g.v2} ≠ plan（最后保存值丢失）`);
    if (g.gap1 > 1.01 || g.gap2 > 1.01) throw new Error(`网页端刷新后右缘空隙 gap1=${g.gap1.toFixed(2)} gap2=${g.gap2.toFixed(2)} > 1px（布局漂移）`);
    if (g.align > 1.01) throw new Error(`网页端刷新后两下拉右缘彼此错位 ${g.align.toFixed(2)}px > 1px`);
    // 持久层对账：CONFIG_GET（统一注册表对网页可用）回读 === 最后保存值。
    const persisted = await waitFor('网页 CONFIG_GET 回读一致', async () => evalExpr(chromeWs, `(async () => {
      const cfg = await window.claudeLink.getConfig();
      return cfg && cfg.defaultThinkingLevel === 'high' && cfg.permissionMode === 'plan';
    })()`), 8000, 400);
    if (!persisted) throw new Error('网页端 CONFIG_GET 回读 ≠ {high, plan}（保存链或回显断链）');
    log(`     A5-07 网页域实测：刷新回显 high/plan；gap1=${g.gap1.toFixed(2)}px gap2=${g.gap2.toFixed(2)}px align=${g.align.toFixed(2)}px`);
    // 还原聊天路由 + 夹具会话（A7-09 前置：侧栏会话卡仅聊天路由渲染）。
    await cdpCall(chromeWs, 'Page.navigate', { url: `http://${lanIp}:${webPort}/` });
    await waitFor('还原聊天路由', async () => evalExpr(chromeWs, `(location.hash === '#/' || location.hash === '') && !!document.querySelector('#app') && document.querySelector('#app').children.length > 0`), 40000, 500);
    await evalExpr(chromeWs, `(async () => { const st = await (${webPinia}); const s = st.sessions.find((x) => x.id === ${JSON.stringify(sid)}); if (st.activeSession?.id !== s.id) void st.switchSession(s); return 'ok'; })()`);
    await waitFor('还原后夹具会话消息装载', async () => evalExpr(chromeWs, `(async () => {
      const st = await (${webPinia});
      if (!st || st.activeSession?.id !== ${JSON.stringify(sid)}) return null;
      return st.messages.length > 0 ? st.messages.length : null;
    })()`), 20000, 400);
    await sleep(600);
  });

  await check('A7-09(web 半边) 网页端侧栏呼吸灯/图钉互斥零叠影（同源组件 + sessionDisplayStatus 统一入口）', async () => {
    // 网页端侧栏与桌面同源（AppSidebar 同一组件树）——已置顶运行态呼吸灯与图钉互斥。
    await evalExpr(chromeWs, `(async () => { const st = await (${webPinia}); const s = st.sessions.find((x) => x.id === ${JSON.stringify(sid)}); if (s && s.pinnedAt == null) void st.togglePin(s.id); return 'ok'; })()`);
    await sleep(500);
    await evalExpr(chromeWs, `(async () => { const st = await (${webPinia}); const s = st.sessions.find((x) => x.id === ${JSON.stringify(sid)}); st.sessionStatus[s.id] = 'running'; return 'ok'; })()`);
    await sleep(600);
    const m = await evalExpr(chromeWs, `(() => {
      const cards = [...document.querySelectorAll('.sidebar .session-card')];
      const c = cards.find((x) => (x.querySelector('.session-card__name')?.textContent || '').trim() === 'A4-web-fixture');
      if (!c) return null;
      const pin = c.querySelector('.session-card__pinbtn');
      const dot = c.querySelector('.session-card__status');
      return {
        dotVisible: dot ? getComputedStyle(dot).visibility : null,
        pinOpacity: pin ? getComputedStyle(pin).opacity : null,
        urgent: c.classList.contains('session-card--urgent'),
      };
    })()`);
    if (!m) throw new Error('网页端侧栏目标行不可测');
    if (!m.urgent) throw new Error('网页端运行态行缺 --urgent 语义类（sessionDisplayStatus 统一入口未接入）');
    if (m.dotVisible !== 'visible') throw new Error(`网页端呼吸灯未显：visibility=${m.dotVisible}`);
    if (m.pinOpacity !== '0') throw new Error(`网页端图钉与呼吸灯叠影：pinOpacity=${m.pinOpacity}`);
    // 收口：呼吸灯灭 → 图钉复显（互斥另一侧）。
    await evalExpr(chromeWs, `(async () => { const st = await (${webPinia}); const s = st.sessions.find((x) => x.id === ${JSON.stringify(sid)}); delete st.sessionStatus[s.id]; return 'ok'; })()`);
    await sleep(600);
    const m2 = await evalExpr(chromeWs, `(() => {
      const cards = [...document.querySelectorAll('.sidebar .session-card')];
      const c = cards.find((x) => (x.querySelector('.session-card__name')?.textContent || '').trim() === 'A4-web-fixture');
      const pin = c?.querySelector('.session-card__pinbtn');
      const dot = c?.querySelector('.session-card__status');
      return { pinOpacity: pin ? getComputedStyle(pin).opacity : null, dotVisibility: dot ? getComputedStyle(dot).visibility : null };
    })()`);
    if (m2.pinOpacity !== '1') throw new Error(`收口后网页端图钉未复显：pinOpacity=${m2.pinOpacity}`);
    if (m2.dotVisibility === 'visible') throw new Error('收口后呼吸灯卡死不灭（叠影另一侧）');
    try { chromeWs.close(); } catch { /* 尽力而为 */ }
  });
}

// ── 编排 ──
const GROUPS = { desktop: runDesktop, web: runWeb };
function parseGroups(argv) {
  const arg = argv.find((a) => a.startsWith('--group='));
  if (!arg) return Object.keys(GROUPS);
  const raw = arg.slice('--group='.length).split(',').map((s) => s.trim()).filter(Boolean);
  for (const g of raw) if (!GROUPS[g]) throw new PreconditionError(`未知 --group 值：${g}（合法 desktop/web 或逗号子集）`);
  return raw;
}

async function main() {
  let groups;
  try {
    groups = parseGroups(process.argv.slice(2));
  } catch (e) {
    log(`前置不满足：${e.message}`);
    process.exit(2);
  }
  console.log(`=== Seven Items CDP E2E（组：${groups.join(' → ')}）===`);
  // R1-P2-04（F4）：起跑前种子隔离 CLI 家目录（.claude.json/settings.json 只读底稿，剥离 projects 指针）。
  seedIsoClaudeHome();
  // R1-M-8：据实消费种子可用旗标——本套件全部消息/供应商走 pinia/DB stub，零真实 CLI 回合，
  // 故 seedUsable=false 不改变 29 项判据，但仍须显式消费并留痕（禁止只赋值不读取）。
  log(`[iso-seed] claudeHomeSeedUsable=${claudeHomeSeedUsable}（本套件零真实 CLI 回合，旗标仅留痕不影响判据）`);
  // 真实 CLI 家目录隔离守卫（R1-P2-04）：运行前快照真实 ~/.claude/projects/，运行后对账。
  const guardBefore = snapshotRealProjects();
  log(`[claude-home-guard] 运行前真实 ~/.claude/projects/ 目录数=${Object.keys(guardBefore).length}`);
  try {
    if (groups.includes('desktop')) {
      const ws = await bootDesktop();
      try { await runDesktop(ws); }
      catch (e) { fail++; log(`  ❌ desktop 域中途异常 — ${e.message}`); }
      try { ws.close(); } catch { /* 尽力而为 */ }
      // 桌面实例收口后停几秒再起 web 域（同端口段防撞）。
      if (appProc?.pid && appProc.exitCode === null) {
        try { spawnSync('taskkill', ['/PID', String(appProc.pid), '/T', '/F'], { encoding: 'utf8', windowsHide: true, timeout: 20000 }); } catch { /* 尽力而为 */ }
      }
      await sleep(2000);
    }
    if (groups.includes('web')) {
      await runWeb(null);
    }
  } catch (e) {
    if (e instanceof PreconditionError) { log(`前置不满足：${e.message}`); process.exit(2); }
    log(`异常：${e.message}`);
    process.exit(1);
  }
  // 运行后对账（R1-P2-04）：真实 ~/.claude/projects/ 不得新增夹具目录/夹具残留目录内不得新增文件；
  // 隔离家目录内出现 projects/ 即证明 transcript 落在隔离目录。
  try {
    const isoProjectsDir = path.join(ISO_CLAUDE_HOME, 'projects');
    const isoHasProjects = existsSync(isoProjectsDir) && readdirSync(isoProjectsDir).length > 0;
    log(`[claude-home-guard] 隔离家目录 projects/=${isoHasProjects ? '出现（transcript 落隔离目录 ✅）' : '未出现'}`);
    diffRealProjects(guardBefore, [WEB_FIXTURE_DIR], '运行后');
    if (isoHasProjects) { pass++; log('  ✅ CLAUDE-HOME-ISOLATION — 真实 CLI 家目录零泄漏，transcript 落隔离目录'); }
  } catch (e) {
    fail++; log(`  ❌ CLAUDE-HOME-ISOLATION — ${e.message}`);
  }
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  process.exit(fail > 0 ? 1 : 0);
}
main().catch((e) => { log(`未捕获异常：${e.message}`); teardown(); process.exit(1); });
