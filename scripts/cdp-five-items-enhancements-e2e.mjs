// scripts/cdp-five-items-enhancements-e2e.mjs
// 五项增强与修复（P3–P8，plan docs/plans/2026-12-01-five-items-enhancements-plan.md）
// 真窗 CDP E2E 收口卷：在真实构建后的隔离 Electron 实例 + headless Chrome 网页端按点验证
// 运行时行为契约（各点静态契约卷 scripts/tdd-*-verify.ts 钉源码面/纯函数面，本卷钉真窗观测面）。
//
// 用法：
//   node scripts/cdp-five-items-enhancements-e2e.mjs                # 全量（已实现段；未实现段 SKIP）
//   node scripts/cdp-five-items-enhancements-e2e.mjs --only=P3      # 单段
//   node scripts/cdp-five-items-enhancements-e2e.mjs --only=P3,P5   # 任意子集
//
// 段注册表（后续点实现时追加 run 实现；--only 指到未实现段打印 SKIP 不报错）：
//   P3  多会话模型独立存档与新建默认模型严格隔离（本卷已实现，3 链路）：
//     ① 暂态会话切模型后首发物化：会话存档钉死所选 (P,M) 且全局默认同步更新（P3-TC01 主链）
//     ② 既有已物化会话切模型：自身存档更新、全局默认保持不变（P3-TC03 主链）
//     ③ 思考强度菜单展开后按普通字符键不关菜单、仅 Escape 关闭（P3-TC10 主链，裁决 D-02）
//   P5  运行中「中途引导（Steer）」与后台保活 / 转后台（本卷已实现，3 用例组）：
//     ① TC01/TC02 主链：前台运行中纯文本引导不杀进程 + 「中途引导」标签 + 落库刷新零重复
//       （loopback Mock Anthropic hold 流形态——01-sdk-probe-report 同款零计费方法）
//     ② TC07：纯空白拒收（steerChat 前置校验 + 零空白 DB 行）
//     ③ TC17：转后台 D-04 门控（空/未就绪 toolUseId 后端拒 + 页面零转后台钮）
//   P6  手动打断优雅增强与半截思考摘要桥接（本卷已实现，3 用例组）：
//     ① TC02/TC03 主链：思考期打断 → 半截思考落库（thinking:interrupted）+ 胶囊渲染与预览
//       （loopback Mock Anthropic thinking 流形态——先流 thinking_delta 再 hold，Esc 中断）
//     ② TC09/TC15 主链：点 [×] 后双端同步消失（网页端 9224 Chrome 驱动）
//     ③ TC05 主链：下条消息发送成功后胶囊一次性消费消失
//   P7  最后一条用户消息编辑重发与彻底撤回（本卷已实现，5 用例组）：
//     ① TC01/TC02/TC22/TC11：编辑钮唯一归属 / 编辑态状态条 / D-06 禁用态 / 取消恢复草稿
//     ② TC30（R1-P1-13/P2-17 补强）：运行中进入编辑态并提交 → 真实停稳（上游 hold 请求被
//        中止）→ 撤回（旧 user 行被替换）→ 重发（mock 收到携编辑文本的续跑流式帧）
//     ③ TC31（R1-P2-17 补强）：Write 工具回合后「对话 + 文件重置」可用 → 提交 → CLI
//        rewindFiles 磁盘文件真实还原（改后内容 → 改前内容逐字比对）+ 撤回重发链
//   P8  后台任务与子 Agent 独立长按 1 秒中断（本卷已实现，3 用例组：
//     TC01/TC07 长按链带真实 stopRunningTask IPC 拦截计数（R1-P1-13 补强：850ms===0、
//     1100ms===1 且参数为 (sessionId, taskId)）+ 500ms hint 气泡可见未裁切检查；
//     TC02 播种有/无匹配 taskId 子 Agent 分组（headRows>=1 硬断言，R1-P2-17 补强）；
//     TC12 结构化返回通道）
//   P4  队列开关显式路由（本卷已实现，R1-P1-09/P2-17 补强真窗链）：
//     queueEnabled=true 且【队列】钮未点亮（aria-pressed=false）→ 运行中发消息 2 真实走
//     CHAT_STEER（DB user:steer + mock 续跑帧）而非入队（taskStore 零任务），且运行态不把
//     开关顶亮（R1-P1-09 回归面）；显式点击翻转亮/灭真窗面。
//
// 隔离红线（仓库 AGENTS.md + CLAUDE.md）：独立临时 --user-data-dir（缓存根
// CLAUDE_LINK_CACHE_ROOT 下 mkdtempSync 自举、finally taskkill /T /F + 删除），全程零写入
// 用户真实配置。零真实计费：P3 段供应商库全部播种 .invalid 假端点（DNS 必败，任何 LLM 请求
// 不可能到达真实上游），发送仅验证 CHAT_SEND 受理链（spawn 占坑 + 全局默认写点），不等待
// 也不需要真实模型回复。
// 端口：Electron 9223（桌面 attach 备用）/ Chrome headless 9224，被占用即 exit 2 拒跑。
// 退出码：0=全过 / 1=存在回归（断言失败）/ 2=环境不满足（构建失败、端口占用、启动失败）。
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync, readFileSync, openSync, closeSync, copyFileSync } from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import assert from 'node:assert/strict';

const REPO_ROOT = path.resolve(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const MAIN_OUT = path.join(REPO_ROOT, 'out', 'main', 'index.js');
const RENDERER_OUT = path.join(REPO_ROOT, 'out', 'renderer');
const APP_CDP_PORT = 9223;   // 隔离 Electron 调试口（桌面 page attach 备用源）
const CHROME_CDP_PORT = 9224; // headless Chrome 网页端口
const require = createRequire(import.meta.url);
// 隔离红线指定：临时目录一律落缓存根（CLAUDE_LINK_CACHE_ROOT 优先，缺省 <系统临时目录>/
// claude-link-cache，源码不拼本机用户名与本机盘符路径，跨机可移植——cdp-ui-polish 同款）。
const CACHE_ROOT = process.env.CLAUDE_LINK_CACHE_ROOT || path.join(os.tmpdir(), 'claude-link-cache');
const REAL_CONFIG_PATH = path.join(process.env.APPDATA ?? '', 'claude-link', 'claude-link-config.json');

// R2-F-M-3（round-002 F2）：日志输出行本地路径脱敏——仓库绝对路径转仓库相对、用户临时/配置
// 目录转 %TEMP%/%APPDATA%/%LOCALAPPDATA% 占位（证据日志零本机用户名与盘符字面，跨机可移植）。
// REPO_ROOT 复用上方 :58 既有 URL 派生定义（.mjs 无 __dirname）。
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
const log = (m) => console.log(`[five-items-e2e] ${m}`);
class PreconditionError extends Error {}

async function check(name, fn) {
  try { const r = await fn(); pass++; log(`  ✅ ${name}`); return r === undefined ? true : r; }
  catch (e) { fail++; log(`  ❌ ${name} — ${String(e.message).split('\n')[0]}`); return false; }
}

// ── 段注册表（run=null = 未实现段：--only 指到即 SKIP，不报错） ──
const SEGMENTS = [
  { id: 'P3', title: 'P3 多会话模型独立存档与新建默认模型严格隔离', run: runP3 },
  { id: 'P4', title: 'P4 队列开关显式路由（运行中未点亮=steer 不入队）', run: runP4 },
  { id: 'P5', title: 'P5 运行中中途引导与后台保活/转后台', run: runP5 },
  { id: 'P6', title: 'P6 手动打断优雅增强与半截思考摘要桥接', run: runP6 },
  { id: 'P7', title: 'P7 最后一条用户消息编辑重发与彻底撤回', run: runP7 },
  { id: 'P8', title: 'P8 后台任务与子 Agent 独立长按 1 秒中断', run: runP8 },
];
function parseOnly() {
  const i = process.argv.indexOf('--only');
  const inline = process.argv.find((a) => a.startsWith('--only='));
  const raw = inline ? inline.slice('--only='.length) : (i >= 0 ? process.argv[i + 1] : null);
  if (!raw) return SEGMENTS.map((s) => s.id);
  const wanted = raw.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
  const unknown = wanted.filter((w) => !SEGMENTS.some((s) => s.id === w));
  if (unknown.length) throw new PreconditionError(`未知段：${unknown.join(',')}（合法：${SEGMENTS.map((s) => s.id).join(',')}）`);
  return wanted;
}

// ── CDP 基元（形态对齐 cdp-ui-polish-8items-e2e.mjs） ──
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
async function waitFor(label, fn, timeoutMs = 12000, everyMs = 250) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    try { last = await fn(); if (last) return last; } catch (e) { last = e.message; }
    await sleep(everyMs);
  }
  throw new Error(`等待超时（${timeoutMs}ms）：${label}${last !== null && typeof last === 'string' ? `；最后：${last}` : ''}`);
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
async function storeDo(ws, storeName, js, label = 'store 操作') {
  const r = await evalExpr(ws, piniaExpr(storeName, js));
  if (r === null || r === undefined) throw new Error(`${label}失败：store ${storeName} 不可达或返回空`);
  return r;
}
async function connectWs(url) {
  const ws = new WebSocket(url);
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve); ws.addEventListener('error', () => reject(new Error('WS connect failed: ' + url))); });
  return ws;
}
async function getPageTargets(port) {
  const resp = await fetch(`http://127.0.0.1:${port}/json`);
  return resp.json();
}

// ── 隔离自举（红线：mkdtempSync 于缓存根下 + finally taskkill /T /F + 删除；端口独占 9223/9224） ──
const ISO_ROOT = (() => {
  if (!existsSync(CACHE_ROOT)) mkdirSync(CACHE_ROOT, { recursive: true });
  return mkdtempSync(path.join(CACHE_ROOT, 'claude-link-five-items-e2e-'));
})();
const ISO_APP_DIR = path.join(ISO_ROOT, 'app');       // electron --user-data-dir
const ISO_CHROME_DIR = path.join(ISO_ROOT, 'chrome'); // chrome --user-data-dir
const ISO_CONFIG_PATH = path.join(ISO_APP_DIR, 'claude-link-config.json');
const ISO_FIXTURE_DIR = path.join(ISO_ROOT, 'fixture'); // seed workingDirectory
const APP_LOG_PATH = path.join(ISO_ROOT, 'electron-main.log'); // P6 诊断：主进程 stdout/stderr 捕获

// ── 真实 CLI 家目录隔离守卫（r4 P2-1，移植 cdp-web-access-e2e.mjs 同族底稿）──────────────
// spawn 应用 env 注入 CLAUDE_CONFIG_DIR（应用经 buildSpawnEnv { ...process.env } 起底透传给子 CLI），
// CLI transcript/配置读写全落 ISO 隔离家目录，随 ISO_ROOT teardown 一并删除。本脚本无 --config
// 外部备环境模式（裸跑即 ISO 自举），故 ISO_CLAUDE_HOME 直接指向隔离根下 claude-home。
const ISO_CLAUDE_HOME = path.join(ISO_ROOT, 'claude-home');
// 合成 .claude.json 结构键（smoke-iso 实测形态：CLI 2.1.280 起跑只需这些键；userID/machineID 为
// 合成占位，projects 占位空对象——应用侧与会话/项目指针无关）。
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
// settings.json 只摘真实配置里 CLI 起跑必需的 env 键（键名白名单；值原样透传进 ISO 底稿、不打印）。
const SETTINGS_ENV_KEYS_REQUIRED = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_DEFAULT_FABLE_MODEL',
];
// 恒合成键（非凭据非本机信息）：MAX_THINKING_TOKENS=CLI 思考门槛触发；DISABLE_AUTOUPDATER=1
// 禁 CLI 自更新（J11 裁定⑤）。
const SYNTHETIC_SETTINGS_ENV = { MAX_THINKING_TOKENS: '60000', DISABLE_AUTOUPDATER: '1' };

// 运行前后只读列举真实 ~/.claude/projects/：出现与本次夹具路径对应的新目录（或残留目录内
// 新增文件）判失败；并打印隔离目录内是否出现 projects/ 证明 transcript 落隔离目录。
// munge 口径与 CLI 落盘同源（src/shared/effort-truth.ts mungeProjectDirName）。
function mungeProjectDirNameF4(cwd) {
  return cwd.replace(/[^A-Za-z0-9]/g, '-');
}
function realClaudeProjectsDirF4() {
  return path.join(process.env.USERPROFILE || os.homedir(), '.claude', 'projects');
}
function snapshotRealProjectsF4() {
  const root = realClaudeProjectsDirF4();
  const snap = {};
  try {
    for (const name of readdirSync(root)) {
      try { snap[name] = readdirSync(path.join(root, name)).length; } catch { snap[name] = -1; }
    }
  } catch { /* 真实 projects 根不存在 = 空快照 */ }
  return snap;
}
function seedIsoClaudeHomeF4() {
  if (!ISO_CLAUDE_HOME) return;
  mkdirSync(ISO_CLAUDE_HOME, { recursive: true });
  // CLI 启动门槛：全新 config dir 缺 hasCompletedOnboarding/凭据 → CLI 报「Not logged in」拒跑
  //（F1 smoke-iso 实测）。底稿取合成最小形态——零真实 ~/.claude.json 读取（旧整文件复制把用户
  // 私有 CLI 配置与本机路径带进临时目录）；settings.json 仅白名单摘取 CLI 起跑必需 env 键
  //（值原样透传、零落日志）+ 合成思考/自更新键。本脚本用例全部走 loopback Mock Anthropic /
  // .invalid 假端点，不触真实推理，故不引 claudeHomeSeedUsable SKIP 旗标。
  writeFileSync(path.join(ISO_CLAUDE_HOME, '.claude.json'), JSON.stringify(SEED_CLAUDE_JSON), 'utf8');
  let pickedCount = 0;
  try {
    const realSettings = JSON.parse(readFileSync(path.join(process.env.USERPROFILE || os.homedir(), '.claude', 'settings.json'), 'utf8'));
    const synthetic = { env: {} };
    for (const key of SETTINGS_ENV_KEYS_REQUIRED) {
      if (realSettings?.env?.[key] !== undefined) { synthetic.env[key] = realSettings.env[key]; pickedCount++; }
    }
    for (const [k, v] of Object.entries(SYNTHETIC_SETTINGS_ENV)) synthetic.env[k] = v;
    writeFileSync(path.join(ISO_CLAUDE_HOME, 'settings.json'), JSON.stringify(synthetic, null, 2), 'utf8');
  } catch (e) {
    // 真实 settings.json 不可读：合成键仍写入 ISO 底稿，不阻塞本脚本（P4–P7 含 loopback CLI 回合，零真实外部 API 计费）。
    const synthetic = { env: { ...SYNTHETIC_SETTINGS_ENV } };
    writeFileSync(path.join(ISO_CLAUDE_HOME, 'settings.json'), JSON.stringify(synthetic, null, 2), 'utf8');
    log(`[iso-seed] 真实 settings.json 不可读（${disp(String(e.message)).slice(0, 100)}）——仅写合成 env 键（P4–P7 含 loopback CLI 回合、零真实外部 API 计费，不降级）`);
  }
  log(`[iso-seed] 隔离 CLI 家目录底稿=合成最小形态（.claude.json 结构键占位 + settings.json 摘取 ${pickedCount}/${SETTINGS_ENV_KEYS_REQUIRED.length} 枚白名单 env 键 + ${Object.keys(SYNTHETIC_SETTINGS_ENV).length} 枚合成键，值不落日志）`);
}
function diffRealProjectsF4(before, label) {
  const after = snapshotRealProjectsF4();
  const expectedNames = [mungeProjectDirNameF4(ISO_FIXTURE_DIR)];
  const mungePrefix = mungeProjectDirNameF4(CACHE_ROOT);
  const isLeakName = (k) => expectedNames.includes(k) || k.startsWith(mungePrefix);
  const leakedNew = Object.keys(after).filter((k) => !(k in before));
  const leakedGrown = Object.keys(after).filter((k) => k in before && before[k] >= 0 && after[k] > before[k]);
  const hitNew = leakedNew.filter(isLeakName);
  const hitGrown = leakedGrown.filter(isLeakName);
  log(`[claude-home-guard ${label}] before=${Object.keys(before).length} after=${Object.keys(after).length} 新增=${leakedNew.length}（夹具名命中=${hitNew.length}）增长=${leakedGrown.length}（夹具名命中=${hitGrown.length}）`);
  if (hitNew.length > 0) throw new Error(`真实 ~/.claude/projects/ 出现本次夹具新目录：${hitNew.join(', ')}（CLI 家目录隔离失效）`);
  if (hitGrown.length > 0) throw new Error(`真实 ~/.claude/projects/ 残留目录新增文件：${hitGrown.join(', ')}（CLI 家目录隔离失效）`);
}

// E1 修复（round-002）：兄弟卷残留实例占用 9223/9224 的自愈——带特征护栏的 taskkill + 清理后重检。
// 护栏：仅当占用进程命令行含 --user-data-dir= 或 --remote-debugging-port=9223/9224 才自动 taskkill /T /F
//（防误杀用户真实浏览器）；netstat/PowerShell 手段不可用或占用进程无特征 → 报错退出，交人工处理。
function pidHasE2eMarker(pid) {
  let out;
  try {
    out = spawnSync('powershell.exe', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').CommandLine`], { encoding: 'utf8', windowsHide: true, timeout: 15000 }).stdout ?? '';
  } catch {
    return null; // 探测手段不可用 → 调用方按「无特征」保守处理
  }
  const cmd = String(out).trim();
  return cmd.includes('--user-data-dir=') || /--remote-debugging-port=(9223|9224)\b/.test(cmd);
}
// R5-P3-05（round-002 FIX-D）：移植 cdp-turn-sync-e2e.mjs 同族 pidExists 判活——tasklist /FI 的
// /NH 文本判活有「名字/内存列含目标数字即误判」缺陷（P3-02），改用 /FO CSV /NH 逐行解析，
// 按第 2 列去引号后字符串全等判活；探测失败（error/signal/status 非 0）按存活保守处理。
function pidExists(pid) {
  let r;
  try {
    r = spawnSync('tasklist.exe', ['/FI', `PID eq ${pid}`, '/NH', '/FO', 'CSV'], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
  } catch { return true; } // 同步抛错 → 探测不可用按存活保守处理
  if (r?.error || r?.signal || (typeof r?.status === 'number' && r.status !== 0)) return true;
  const out = r?.stdout ?? '';
  return String(out).split(/\r?\n/).some((line) => {
    const m = line.match(/^\s*"[^"]*","(\d+)"/);
    return !!m && m[1] === String(pid);
  });
}
// R5-P3-05：freeE2ePorts 改 async——无特征占用者先给 20s 观察窗（上一条兄弟卷 teardown 后垂死
// Electron 的命令行常读不到、端口随后自行释放）；窗口耗尽仍占用才按既有语义拒绝清理（疑似用户
// 真实实例，绝不终止）。有特征占用者照旧 taskkill + 收口轮询。语义与 cdp-turn-sync /
// cdp-web-access 同族实现逐行一致（R2-P2-07 移植）。
async function freeE2ePorts() {
  for (const [port, what] of [[CHROME_CDP_PORT, 'Chrome 9224'], [APP_CDP_PORT, 'Electron 9223']]) {
    let pids = findListenerPids(port);
    if (pids === null) throw new PreconditionError('netstat 校验手段不可用——端口占用探测无法进行');
    if (pids.length > 0 && pids.some((pid) => pidHasE2eMarker(pid) !== true)) {
      await waitPortIdle(port, what);
      pids = findListenerPids(port);
      if (pids === null) throw new PreconditionError('netstat 校验手段不可用——端口占用探测无法进行');
      if (pids.length === 0) continue; // 观察窗内自行释放（垂死残留收尾完成）
    }
    if (pids.length === 0) continue;
    for (const pid of pids) {
      const marked = pidHasE2eMarker(pid);
      if (marked !== true) {
        throw new PreconditionError(`端口 ${port}（${what}）被 PID ${pid} 占用且命令行无 E2E 特征（--user-data-dir= / --remote-debugging-port=9223/9224）——疑似用户真实实例，拒绝自动清理，请人工释放`);
      }
      let out;
      try { out = spawnSync('powershell.exe', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').CommandLine`], { encoding: 'utf8', windowsHide: true, timeout: 15000 }).stdout ?? ''; } catch { out = ''; }
      const cmdLine = String(out).trim().slice(0, 200);
      log(`[port-heal] 端口 ${port} 被残留 E2E 进程占用：PID=${pid} cmd=${cmdLine} → taskkill /T /F`);
      try { spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { encoding: 'utf8', windowsHide: true, timeout: 20000 }); } catch { /* 尽力而为 */ }
    }
    // R5-P3-02：删旧 5s 轮询与早抛——被杀进程立即转僵尸 socket 超 5s 会提前失败、绕过尾部
    // waitPortIdle 的 180s 僵尸等待。taskkill 后直接交 waitPortIdle 统一承接（活进程 20s 重杀上限
    // + 僵尸 socket 180s 等待）；端口空闲确认由尾部 waitPortIdle 把关，该日志行时点相应前移（真值语义改为 taskkill 动作完成，空闲确认见 [port-wait]）。
    log(`[port-heal] 端口 ${port} 已 taskkill（端口空闲收口见 [port-wait] 行）`);
  }
  // R2-P2-07：guarded 清理返回 ≠ 端口已释放——统一轮询至「端口无监听」（[port-wait] 行见 waitPortIdle）。
  await waitPortIdle(CHROME_CDP_PORT, 'Chrome 9224');
  await waitPortIdle(APP_CDP_PORT, 'Electron 9223');
}
// R5-P3-05：端口等待同族语义（cdp-turn-sync-e2e.mjs:846-907 逐条移植，语义零漂移）：
// 上一条套件 teardown 返回后 Electron/Chrome 的端口监听仍会残留一小段。残留两态：
//  ① 僵尸 socket：占用 PID 已被 taskkill、进程查无（tasklist 无此 PID），netstat 条目因孤儿句柄
//    未清而滞留——纯 OS 清理延迟，无进程可拒绝/清理，延长等待（180s 上限）；
//  ② 活进程占用：命令行带 E2E 特征 = 本套件族残留实例 → 重杀（既有清理语义）；无特征 = 疑似
//    用户真实实例 → 指令窗口（20s）后按既有语义拒绝，绝不终止。
// 轮询间隔 500ms；发生过等待打印 [port-wait] 行；超时抛既有 PreconditionError（exit 2 语义）。
async function waitPortIdle(port, what, timeoutMs = 20_000, deadResidualCapMs = 180_000) {
  const startedAt = Date.now();
  let lastProgressLog = 0;
  for (;;) {
    const pids = findListenerPids(port);
    if (pids === null) throw new PreconditionError('netstat 校验手段不可用——端口空闲等待无法进行');
    if (pids.length === 0) {
      if (Date.now() - startedAt > 500) log(`[port-wait] ${port} 等待 ${Date.now() - startedAt}ms 后空闲`);
      return;
    }
    const waited = Date.now() - startedAt;
    // 分类：活进程 vs 僵尸 socket（进程查无）。
    const alivePids = pids.filter((pid) => pidExists(pid));
    if (alivePids.length === 0) {
      // ① 纯僵尸 socket 残留：无进程可清理/拒绝，等待 OS 收尾（孤儿句柄释放）。
      if (waited > deadResidualCapMs) {
        throw new PreconditionError(`端口 ${port}（${what}）的僵尸监听条目（PID ${pids.join(',')}，进程均已不存在）等待 180s 未清——OS 孤儿句柄清理异常，请人工核查`);
      }
      if (waited - lastProgressLog >= 10_000) {
        lastProgressLog = waited;
        log(`[port-wait] ${port} 僵尸监听条目（PID ${pids.join(',')}，进程已死）等待中 ${waited}ms…`);
      }
    } else {
      // ② 活进程占用：带 E2E 特征 = 残留实例（taskkill 未尽）→ 重杀；无特征 = 疑似用户真实实例 →
      // 指令 20s 窗口后拒绝（不延长）。
      for (const pid of alivePids) {
        const marked = pidHasE2eMarker(pid);
        if (marked === true) {
          // R5-P3-01：marked 残留杀不死时外层 for(;;) 会每 500ms 无限循环重杀——此处补有界超时
          // （与下方无特征分支共用 timeoutMs=20s 窗口），超时抛既有 PreconditionError（exit 2 语义）。
          if (waited > timeoutMs) {
            throw new PreconditionError(`端口 ${port}（${what}）被无法终止的残留 E2E 进程 PID ${pid} 占用（taskkill 重杀 ${waited}ms 仍未清）——请人工核查`);
          }
          log(`[port-wait] 端口 ${port} 残留 E2E 实例 PID=${pid} 仍在（taskkill 未尽）→ 重杀`);
          try { spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { encoding: 'utf8', windowsHide: true, timeout: 20000 }); } catch { /* 尽力而为 */ }
        } else if (waited > timeoutMs) {
          throw new PreconditionError(`端口 ${port}（${what}）被 PID ${alivePids.join(',')} 占用且命令行无 E2E 特征（--user-data-dir= / --remote-debugging-port=9223/9224）——疑似用户真实实例，拒绝自动清理，请人工释放`);
        }
      }
    }
    await sleep(500);
  }
}
// E2 修复（round-002）+ R5-P3-03：teardown EBUSY——taskkill 后等进程消失再删目录；残留不阻塞退出仅告警。
// R5-P3-03：改用同文件已移植的精确 CSV 判活 pidExists（:287）——旧 /NH 子串匹配会把「名字/内存列
// 含目标数字」误判存活，且 tasklist 失败返回空串时 !out.includes(pid) 会 fail-open 误判已退出。
// R5-M-02①：超时且 pidExists(pid) 仍为真时经 disp 打印一行告警，返回 false/超时语义不变。
function waitForPidGone(pid, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (!pidExists(pid)) return true; // 精确 CSV 第 2 列判活：目标 PID 确已消失
    if (Date.now() > deadline) {
      log(disp(`[teardown] 告警：PID ${pid} 在 ${timeoutMs}ms 后仍存活（判活手段或残留进程异常），按超时处理`));
      return false;
    }
    spawnSync('timeout', ['/t', '1', '/nobreak'], { shell: true, windowsHide: true, timeout: 5000 });
  }
}
function removeIsoDirRobust() {
  for (const [name, proc] of [['electron', appProc], ['chrome', chromeProc]]) {
    if (proc?.pid) waitForPidGone(proc.pid);
  }
  try { rmSync(ISO_ROOT, { recursive: true, force: true }); log(`  [iso-teardown] 隔离目录已删除：${disp(ISO_ROOT)}`); }
  catch (e) { log(`[teardown] 隔离目录删除失败（不阻塞退出，留人工清理）${disp(ISO_ROOT)}：${String(e.message).slice(0, 120)}`); }
}
let appProc = null;
let chromeProc = null;
let cleaned = false;
// R5-M-04（round-002 FIX-D）：退出后补验块已击杀并确认 appProc 消失 → 置位本旗标，teardown 据此
// 跳过对同一 PID 的二次 taskkill。旗标不触碰 appProc.exitCode（补验不改 exitCode 语义——同步
// waitForPidGone 阻塞期间事件循环未投递 exit 事件，exitCode 仍为 null 不能用作「已收口」判据）。
let appProcReapedByPostVerify = false;
function teardown() {
  if (cleaned) return;
  cleaned = true;
  // P6 诊断：失败时保留主进程日志（拷贝到仓库 docs/reports/ 诊断区，ISO 目录本体照删）。
  try {
    if (existsSync(APP_LOG_PATH)) {
      const diagDir = path.join(REPO_ROOT, 'docs', 'reports', 'web-e2e-screenshots');
      if (!existsSync(diagDir)) mkdirSync(diagDir, { recursive: true });
      copyFileSync(APP_LOG_PATH, path.join(diagDir, `run-five-items-electron-main.log`));
    }
  } catch { /* 尽力而为 */ }
  for (const [name, proc] of [['electron', appProc], ['chrome', chromeProc]]) {
    if (proc?.pid && proc.exitCode === null) {
      // R5-M-04：exitCode 守卫未被绕过——补验块击杀并确认消失后的进程以旗标显式跳过；
      // 之外再加 pidExists 存在守卫，已消失 PID 一律不重复 taskkill（只注明，不报错）。
      if (proc === appProc && appProcReapedByPostVerify === true) {
        log(`  [iso-teardown] ${name} PID ${proc.pid} 已由退出后补验块击杀并确认消失 → 跳过二次 taskkill`);
        continue;
      }
      if (!pidExists(proc.pid)) {
        log(`  [iso-teardown] ${name} PID ${proc.pid} 已消失（pidExists=false）→ 跳过二次 taskkill`);
        continue;
      }
      try { spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { encoding: 'utf8', windowsHide: true, timeout: 20000 }); log(`  [iso-teardown] ${name} PID ${proc.pid} 已 taskkill /T /F`); } catch { /* 尽力而为 */ }
    }
  }
  removeIsoDirRobust();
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
  if (buildMs === 0 || newestSrc > buildMs) {
    log(`out/ 落后于 src 最新 → npm run build`);
    const r = spawnSync('npm run build', { shell: true, stdio: 'inherit', windowsHide: true, timeout: 600000, cwd: REPO_ROOT });
    if (r.error || r.status !== 0) throw new PreconditionError(`npm run build 失败（status=${r.status ?? 'N/A'}）`);
  }
}

// P3 播种供应商库（.invalid 假端点：DNS 必败零真实计费；apiKeyEncoding 'plain' 免 safeStorage）。
function fakeProfile(id, name, models) {
  const now = Date.now();
  return {
    id, name, note: '',
    apiBaseUrl: `https://${id}.invalid`,
    models: models.map((m) => ({ id: m, name: m, maxTokens: 0, source: 'manual', addedAt: now })),
    createdAt: now, updatedAt: now,
    encryptedApiKey: `sk-p3-e2e-fake-${id}`,
    apiKeyEncoding: 'plain',
  };
}
const SEED_P1 = 'p3-e2e-p1';
const SEED_P2 = 'p3-e2e-p2';
const SEED_M1 = 'p3-e2e-m1';
const SEED_M1B = 'p3-e2e-m1b';
const SEED_M2 = 'p3-e2e-m2';

function seedIsoConfig(webPort) {
  let base = null;
  try { base = JSON.parse(readFileSync(REAL_CONFIG_PATH, 'utf8')); } catch { base = null; }
  if (!base || typeof base.webAccessToken !== 'string' || base.webAccessToken.length === 0) {
    throw new PreconditionError(disp(`ISO 自举需真实配置 ${REAL_CONFIG_PATH} 含非空 webAccessToken 作底稿（只读不改）`));
  }
  mkdirSync(ISO_APP_DIR, { recursive: true });
  mkdirSync(ISO_FIXTURE_DIR, { recursive: true });
  // seed = 真实配置浅拷贝 + 覆盖：webAccess 指空闲口；供应商库/lastUsed/工作目录按 P3 场景播种
  //（providerProfiles 键存在即视为已迁移，ensureProviderMigration 幂等跳过）。
  // P5（2026-12-01）：main() 引导前置启动了 loopback Mock Anthropic（p5MockReady.port）——
  // P5 段供应商直接随 seed 落盘（electron-store 内存缓存启动即快照，启动后改文件不生效，
  // 故必须在 boot 前入库；P5 段 run 时仅复用）。
  const seed = { ...base };
  seed.webAccess = { ...(base.webAccess ?? {}), enabled: true, port: webPort };
  seed.workingDirectory = ISO_FIXTURE_DIR;
  seed.providerProfiles = [
    fakeProfile(SEED_P1, 'P3E2E-P1', [SEED_M1, SEED_M1B]),
    fakeProfile(SEED_P2, 'P3E2E-P2', [SEED_M2]),
  ];
  if (p4MockReady) {
    seed.providerProfiles.push(sseSpikeP4Profile(p4MockReady.port));
  }
  if (p5MockReady) {
    seed.providerProfiles.push(sseSpikeP5Profile(p5MockReady.port));
  }
  if (p6MockReady) {
    seed.providerProfiles.push(sseSpikeP6Profile(p6MockReady.port));
  }
  if (p7MockReady) {
    seed.providerProfiles.push(sseSpikeP7Profile(p7MockReady.port));
  }
  seed.lastUsedProviderId = SEED_P1;
  seed.lastUsedModelId = SEED_M1;
  writeFileSync(ISO_CONFIG_PATH, JSON.stringify(seed, null, 2), 'utf8');
  return { token: base.webAccessToken, port: webPort };
}

function pickFreePort(start) {
  for (let p = start; p < start + 20; p++) {
    const pids = findListenerPids(p);
    if (pids === null) throw new PreconditionError('netstat 校验手段不可用——ISO 自举端口选择无法进行');
    if (pids.length === 0) return p;
  }
  return null;
}

async function waitForListener(port, timeoutMs, what, proc) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const pids = findListenerPids(port);
    if (pids && pids.length > 0) return;
    if (proc && proc.exitCode !== null) throw new PreconditionError(`${what}：进程已退出（code=${proc.exitCode}）但端口 ${port} 未监听——启动失败`);
    if (Date.now() > deadline) throw new PreconditionError(`${what}：端口 ${port} 在 ${timeoutMs}ms 内未进入 LISTENING——启动超时`);
    await sleep(500);
  }
}

function launchIsoElectron() {
  const electronBin = require('electron');
  if (typeof electronBin !== 'string' || !existsSync(electronBin)) {
    throw new PreconditionError(`electron 二进制不可解析（require('electron')=${String(electronBin)}）——node_modules 未安装？`);
  }
  // P6 诊断增强：主进程 stdout/stderr 捕获到 ISO 目录（诊断中断后续跑链路；不影响断言）。
  // r4 P2-1：注入 CLAUDE_CONFIG_DIR 隔离真实 CLI 家目录（透传子 CLI，transcript/配置读写全落隔离目录）。
  const out = openSync(APP_LOG_PATH, 'a');
  // R5-M-01：spawn() 同步抛错时也要关掉父进程 fd——try/finally 包住而非顺序执行，防 fd 泄漏。
  try {
    return spawn(electronBin, ['.', `--user-data-dir=${ISO_APP_DIR}`, `--remote-debugging-port=${String(APP_CDP_PORT)}`], {
      cwd: REPO_ROOT, stdio: ['ignore', out, out], windowsHide: true,
      env: { ...process.env, ...(ISO_CLAUDE_HOME ? { CLAUDE_CONFIG_DIR: ISO_CLAUDE_HOME } : {}) },
    });
  } finally {
    // R4-M-03：spawn() dup 了 fd 后立刻 closeSync 父进程句柄——Windows 上保留父句柄会锁住
    //   APP_LOG_PATH，使 ISO teardown 的 rmSync(ISO_ROOT) 触发 EBUSY（子进程自身仍持有 fd 写日志）。
    closeSync(out);
  }
}
function findChromiumBinary() {
  // R1-P2-20（round-001 B7 批）脱敏：Chrome/Edge 探测路径一律由系统环境变量派生
  //（ProgramFiles / ProgramFiles(x86) + path.join），零盘符字面量入库——基线 7cc410e
  // 对 cdp-web-access-e2e 同款探测的既定写法，本卷对齐。
  const programFiles = process.env.ProgramFiles ?? '';
  const programFilesX86 = process.env['ProgramFiles(x86)'] ?? '';
  const candidates = [
    process.env.CLAUDE_LINK_E2E_CHROME,
    programFiles ? path.join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe') : null,
    programFilesX86 ? path.join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe') : null,
    path.join(process.env.LOCALAPPDATA ?? '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    programFilesX86 ? path.join(programFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe') : null,
    programFiles ? path.join(programFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe') : null,
  ].filter(Boolean);
  for (const c of candidates) { try { if (existsSync(c)) return c; } catch { /* 尽力而为 */ } }
  return null;
}
function launchIsoChrome(chromeBin) {
  return spawn(chromeBin, [
    '--headless=new', `--remote-debugging-port=${String(CHROME_CDP_PORT)}`, `--user-data-dir=${ISO_CHROME_DIR}`,
    '--no-first-run', '--no-default-browser-check', '--window-size=1440,900', 'about:blank',
  ], { stdio: 'ignore', windowsHide: true });
}

async function bootIsoEnvironment() {
  ensureBuildFresh();
  // E1（round-002）：带特征护栏的端口占用自动清理自愈（清理失败仍走下方拒绝复用报错）。
  // R5-P3-05：freeE2ePorts 改 async（无特征占用者 20s 观察窗 + 收尾统一 waitPortIdle 至端口无监听）。
  await freeE2ePorts();
  for (const [port, what] of [[APP_CDP_PORT, 'Electron 9223'], [CHROME_CDP_PORT, 'Chrome 9224']]) {
    const pids = findListenerPids(port);
    if (pids === null) throw new PreconditionError('netstat 校验手段不可用——ISO 自举无法进行');
    if (pids.length > 0) throw new PreconditionError(`端口 ${port}（${what}）已被占用（PID ${pids.join(',')}）——拒绝复用（防跨 profile 污染），请先释放`);
  }
  const webPort = pickFreePort(8791);
  if (webPort === null) throw new PreconditionError('8791-8810 无空闲端口——ISO 自举无法选口');
  const { token } = seedIsoConfig(webPort);
  // r4 P2-1：种子隔离 CLI 家目录（.claude.json/settings.json 只读底稿，剥 projects 指针）。
  seedIsoClaudeHomeF4();
  appProc = launchIsoElectron();
  await waitForListener(webPort, 90_000, 'electron web access', appProc);
  await waitFor('electron CDP page target', async () => {
    const ts = await getPageTargets(APP_CDP_PORT).catch(() => []);
    return ts.find((t) => t.type === 'page') ?? null;
  }, 90_000, 500);
  const chromeBin = findChromiumBinary();
  if (!chromeBin) throw new PreconditionError('未发现 Chrome/Edge 可执行文件（搜索过 ProgramFiles 环境变量与 LOCALAPPDATA 标准路径；可用 CLAUDE_LINK_E2E_CHROME 显式指定）');
  chromeProc = launchIsoChrome(chromeBin);
  await waitFor('chrome CDP page target', async () => {
    const ts = await getPageTargets(CHROME_CDP_PORT).catch(() => []);
    return ts.find((t) => t.type === 'page') ?? null;
  }, 30_000, 500);
  log(`ISO 自举完成：web access 端口=${webPort}，electron PID=${appProc?.pid}（${APP_CDP_PORT}），chrome PID=${chromeProc?.pid}（${disp(chromeBin)}）`);
  return { webPort, token };
}

async function connectWebPage(webPort, token) {
  const targets = await getPageTargets(CHROME_CDP_PORT);
  const target = targets.find((t) => t.type === 'page');
  if (!target) throw new PreconditionError('Chrome 9224 无 page target');
  const ws = await connectWs(target.webSocketDebuggerUrl);
  await cdpCall(ws, 'Runtime.enable');
  await cdpCall(ws, 'Page.enable');
  await cdpCall(ws, 'Page.navigate', { url: `http://127.0.0.1:${webPort}/#token=${encodeURIComponent(token)}` });
  await waitFor('网页端渲染 + claudeLink 桥就绪', async () => evalExpr(ws,
    `(() => { const app = document.querySelector('#app'); return !!(app && app.childElementCount > 0) && !!window.claudeLink; })()`), 30_000, 500);
  log(`网页端已连接：http://127.0.0.1:${webPort}/`);
  return ws;
}

// ══ P3 段：多会话模型独立存档与新建默认模型严格隔离（3 链路） ═══════════════
// 供应商库播种：P1(m1, m1b) / P2(m2)，全局默认 (P1,m1)；假端点 .invalid 零真实计费。
// 链路序：TC03（既有会话切模型零全局写，需默认仍为 (P1,m1)）→ TC01（暂态首发物化写全局）→
// TC10（思考强度菜单键盘行为，独立于模型状态）。
async function runP3(ws) {
  console.log('\n── P3 多会话模型独立存档与新建默认模型严格隔离 ──');
  const cfg = () => evalExpr(ws, `window.claudeLink.getConfig().then((c) => ({ p: c.lastUsedProviderId, m: c.lastUsedModelId }))`);
  await waitFor('种子默认模型就绪 (P1,m1)', async () => {
    const c = await cfg();
    return c && c.p === SEED_P1 && c.m === SEED_M1;
  }, 15_000, 400);

  // ── 链路② P3-TC03：既有已物化会话切模型——自身存档更新、全局默认保持不变 ──
  await check(`P3-TC03 既有会话切 (P2,m2)：自身存档更新 + 全局默认保持 (P1,m1) + 新建空白会话默认仍 (P1,m1)`, async () => {
    const created = await evalExpr(ws, `window.claudeLink.createSession('P3-TC03 既有会话').then((s) => ({ id: s.id, p: s.providerOverride, m: s.modelOverride }))`);
    if (!created?.id) throw new Error('createSession 失败');
    // 建行即钉死（P3-TC02 真窗面）：新行存档立即为解析默认 (P1,m1)，非 NULL。
    if (created.p !== SEED_P1 || created.m !== SEED_M1) throw new Error(`建行存档未钉死解析默认：(${created.p},${created.m}) ≠ (${SEED_P1},${SEED_M1})`);
    // 经渲染层 store 切模型（SESSION_UPDATE 通道真窗走法）：先等 SESSIONS_CHANGED 去抖重拉
    // 把新行带进渲染层列表，再 switchSession + setActiveSessionProviderModel。
    await waitFor('TC03 会话进入渲染层列表', async () => {
      return (await storeDo(ws, 'session', `return st.sessions.some((s) => s.id === ${JSON.stringify(created.id)}) ? 'yes' : 'no';`, '查列表')) === 'yes';
    }, 10_000, 300);
    await storeDo(ws, 'session', `
      const target = st.sessions.find((s) => s.id === ${JSON.stringify(created.id)});
      if (!target) return 'no-row';
      await st.switchSession(JSON.parse(JSON.stringify(target)));
      await st.setActiveSessionProviderModel(${JSON.stringify(SEED_P2)}, ${JSON.stringify(SEED_M2)});
      return 'ok';
    `, 'TC03 切模型') === 'ok' || (() => { throw new Error('TC03 切模型 store 调用失败'); })();
    const row = await evalExpr(ws, `window.claudeLink.getSession(${JSON.stringify(created.id)}).then((s) => ({ p: s.providerOverride, m: s.modelOverride }))`);
    if (row.p !== SEED_P2 || row.m !== SEED_M2) throw new Error(`会话自身存档未更新：(${row.p},${row.m}) ≠ (${SEED_P2},${SEED_M2})`);
    const g = await cfg();
    if (g.p !== SEED_P1 || g.m !== SEED_M1) throw new Error(`既有会话切模型污染全局默认：(${g.p},${g.m}) ≠ (${SEED_P1},${SEED_M1})`);
    // 新建空白会话（暂态）默认解析仍 (P1,m1)：暂态触发器显示由 provider store lastUsed 解析。
    const blank = await storeDo(ws, 'session', `
      st.startTransientSession();
      await new Promise((r) => setTimeout(r, 300));
      const a = st.activeSession;
      return a && a.transient === true && (a.providerOverride ?? null) === null && (a.modelOverride ?? null) === null
        ? 'blank-transient'
        : 'unexpected:' + JSON.stringify({ t: a?.transient ?? null, p: a?.providerOverride ?? null, m: a?.modelOverride ?? null });
    `, 'TC03 新建空白暂态');
    if (blank !== 'blank-transient') throw new Error(`新建空白会话非干净暂态：${blank}`);
    const lastUsed = await storeDo(ws, 'provider', `
      await st.ensureReload();
      return { p: st.lastUsedProviderId ?? null, m: st.lastUsedModelId ?? null };
    `, 'TC03 读 provider lastUsed');
    if (lastUsed.p !== SEED_P1 || lastUsed.m !== SEED_M1) throw new Error(`渲染层触发器默认已漂移：(${lastUsed.p},${lastUsed.m}) ≠ (${SEED_P1},${SEED_M1})`);
  });

  // ── 链路① P3-TC01：暂态会话切模型后首发物化——存档钉死所选 (P,M) + 全局默认同步更新 ──
  await check(`P3-TC01 暂态切 (P2,m2) 首发：建行存档钉死 (P2,m2) 且 CHAT_SEND 受理后全局默认同步更新为 (P2,m2)`, async () => {
    // 干净暂态（上一 check 末尾已新建；此处确保仍处暂态且无 override 残留）。
    const isTransient = await storeDo(ws, 'session', `return st.activeSession?.transient === true ? 'yes' : 'no';`, '确认暂态');
    if (isTransient !== 'yes') {
      await storeDo(ws, 'session', `st.startTransientSession ? st.startTransientSession() : null; return 'restarted';`, '重建暂态');
    }
    await storeDo(ws, 'session', `await st.setActiveSessionProviderModel(${JSON.stringify(SEED_P2)}, ${JSON.stringify(SEED_M2)}); return 'ok';`, '暂态选模型');
    const mat = await storeDo(ws, 'session', `
      const s = await st.materializeActiveTransient();
      return s ? { id: s.id, p: s.providerOverride, m: s.modelOverride } : null;
    `, '物化暂态');
    if (!mat?.id) throw new Error('materializeActiveTransient 失败');
    if (mat.p !== SEED_P2 || mat.m !== SEED_M2) throw new Error(`物化行未钉死所选模型：(${mat.p},${mat.m}) ≠ (${SEED_P2},${SEED_M2})`);
    const rowBeforeSend = await evalExpr(ws, `window.claudeLink.getSession(${JSON.stringify(mat.id)}).then((s) => ({ p: s.providerOverride, m: s.modelOverride }))`);
    if (rowBeforeSend.p !== SEED_P2 || rowBeforeSend.m !== SEED_M2) throw new Error('DB 行存档与物化回包不一致');
    const g0 = await cfg();
    if (g0.p !== SEED_P1 || g0.m !== SEED_M1) throw new Error(`前置失真：发送前全局默认应为 (P1,m1)，实际 (${g0.p},${g0.m})`);
    // 首条发送（受理链验证；假端点零真实计费——只需 CHAT_SEND 同步受理成功走到消费点）。
    await evalExpr(ws, `window.claudeLink.sendMessage(${JSON.stringify(mat.id)}, { text: 'P3-TC01 首发物化受理链探测（假端点零计费）', attachmentIds: [], clientMessageId: ${JSON.stringify(randomUUID())} }).then(() => 'sent')`);
    await waitFor('全局默认同步更新为 (P2,m2)', async () => {
      const g = await cfg();
      return g && g.p === SEED_P2 && g.m === SEED_M2;
    }, 15_000, 400);
  });

  // ── 链路③ P3-TC10：思考强度菜单展开后普通字符键不关菜单、仅 Escape 关闭（裁决 D-02） ──
  await check('P3-TC10 思考强度菜单：a/Space/Tab/ArrowUp/Enter 均不关菜单，仅 Escape 关闭', async () => {
    await waitFor('思考强度触发钮可见', async () => evalExpr(ws,
      `(() => { const t = document.querySelector('[data-testid="thinking-trigger"]'); return !!t && t.offsetParent !== null; })()`), 15_000, 300);
    await evalExpr(ws, `(() => { document.querySelector('[data-testid="thinking-trigger"]').click(); return 'ok'; })()`);
    await waitFor('思考菜单展开', async () => evalExpr(ws, `!!document.querySelector('.tl-menu')`), 5000, 200);
    const keys = [
      ['a', 'KeyA', 65], [' ', 'Space', 32], ['Tab', 'Tab', 9],
      ['ArrowUp', 'ArrowUp', 38], ['Enter', 'Enter', 13],
    ];
    for (const [key, code, vk] of keys) {
      await cdpCall(ws, 'Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
      await cdpCall(ws, 'Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
      await sleep(200);
      const stillOpen = await evalExpr(ws, `!!document.querySelector('.tl-menu')`);
      if (!stillOpen) throw new Error(`按普通键 ${JSON.stringify(key)} 误关菜单（handleEscape 漏判 event.key 回潮）`);
    }
    await cdpCall(ws, 'Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
    await cdpCall(ws, 'Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
    await waitFor('仅 Escape 关闭菜单', async () => evalExpr(ws, `!document.querySelector('.tl-menu')`), 5000, 200);
  });

  // 网页端收尾断言（双端一致性最低限）：配置层终态复核。
  await check('P3 终态复核：全局默认 = 暂态首发物化结果 (P2,m2)', async () => {
    const g = await cfg();
    if (g.p !== SEED_P2 || g.m !== SEED_M2) throw new Error(`终态失真：(${g.p},${g.m}) ≠ (${SEED_P2},${SEED_M2})`);
  });
}

// ══ P4 段：队列开关显式路由（R1-P1-09 真窗回归面，R1-P2-17 双端/真窗缺项补强） ═══════════════
// 计费红线同 P5/P6/P7：供应商 apiBaseUrl 指向脚本自起的本地 loopback Mock Anthropic（零真实计费）。
// Mock 行为：首个流式请求（消息 1 主回合）hold P4_HOLD_MS 后自动收口；后续流式请求（消息 2 的
// steer 续跑帧）即到即收——与 P5 同款校准形态（CLI 把中途引导排队至当前流结束）。
// 真窗断言链（计划 §4-P4.1 #4 + P4-TC04 真窗面）：
//   ① queueEnabled=true（经 config store + saveConfig 真实设置链开启）且【队列】钮未点亮
//     （aria-pressed === "false"——queueToggleOn = ref(false) 纯显式开关）；
//   ② 发消息 1 运行中（hold）→ 开关仍 aria-pressed === "false"（运行态绝不顶亮，R1-P1-09 回归）；
//   ③ 运行中发消息 2（UI 发送钮真实点击走 handleSend 路由单源）→ 真实 CHAT_STEER：
//     DB 恰 1 条 user:steer + mock 续跑帧携 P4-STEER-MARK + taskStore 零任务（绝不入队）；
//   ④ 显式点击翻转：aria-pressed false → true → false（亮/灭真窗往返）。
const P4_PROVIDER_ID = 'p4-e2e-loopback';
const P4_MODEL_ID = 'p4-e2e-model';
const P4_MSG1 = 'P4 主发言（运行中；队列未点亮）';
const P4_STEER_TEXT = 'P4-STEER-MARK 队列未亮运行中引导';
const P4_HOLD_MS = 30_000; // 消息 1 hold：覆盖「send → 运行态 → 断言开关未亮 → steer 注入」窗口

/** 本地 Mock Anthropic Messages API：首个流式请求 hold P4_HOLD_MS；其余流式请求即到即收。 */
function startP4MockAnthropic() {
  const requestBodies = [];
  let holdRes = null; // 首个流式请求的挂起 response（消息 1 主回合）
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      requestBodies.push({ url: String(req.url), body, at: Date.now() });
      if (String(req.url).includes('/count_tokens')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ input_tokens: 100 }));
        return;
      }
      if (!String(req.url).includes('/v1/messages') || !body.includes('"stream":true')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: 'msg_validate', type: 'message', role: 'assistant', model: P4_MODEL_ID, content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      const sseChunk = (obj) => res.write(`event: ${obj.type}\ndata: ${JSON.stringify(obj)}\n\n`);
      const finish = () => {
        sseChunk({ type: 'message_start', message: { id: `msg_p4_${requestBodies.length}`, role: 'assistant', usage: { input_tokens: 8, output_tokens: 1 } } });
        sseChunk({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
        sseChunk({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: `P4 回复 #${requestBodies.length}（loopback mock）` } });
        sseChunk({ type: 'content_block_stop', index: 0 });
        sseChunk({ type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 6 } });
        sseChunk({ type: 'message_stop' });
        res.end();
      };
      if (!holdRes) {
        // 首个流式请求（消息 1 主回合）：hold P4_HOLD_MS 后自动收口。
        holdRes = { res, finish };
        setTimeout(() => {
          const h = holdRes;
          holdRes = null;
          if (h) { try { h.finish(); } catch { /* 客户端已断开 */ } }
        }, P4_HOLD_MS);
      } else {
        // 后续流式请求（steer 续跑帧）：立即收口，并兜底收掉仍在 hold 的旧请求（防泄漏）。
        const h = holdRes;
        holdRes = null;
        if (h) { try { h.finish(); } catch { /* 尽力而为 */ } }
        try { finish(); } catch { /* 尽力而为 */ }
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      resolve({ server, port, requestBodies });
    });
  });
}

function sseSpikeP4Profile(port) {
  const now = Date.now();
  return {
    id: P4_PROVIDER_ID,
    name: 'P4E2E-Loopback',
    note: 'P4 段专用 loopback Mock Anthropic（零真实计费；apiBaseUrl=127.0.0.1 mock 端口）',
    apiBaseUrl: `http://127.0.0.1:${port}`,
    models: [{ id: P4_MODEL_ID, name: P4_MODEL_ID, maxTokens: 0, source: 'manual', addedAt: now }],
    createdAt: now,
    updatedAt: now,
    encryptedApiKey: 'sk-p4-e2e-loopback-not-a-real-key',
    apiKeyEncoding: 'plain',
  };
}

let p4MockReady = null; // boot 前置启动（同 P5/P6/P7：electron-store 启动即快照，必须 boot 前入库）
let p4Mock = null;

async function prepareP4MockAndSeed() {
  if (!p4MockReady) throw new PreconditionError('P4 mock 未在引导前置启动（main 流程断言失败）');
  p4Mock = p4MockReady;
  log(`P4 mock Anthropic 已就绪：127.0.0.1:${p4Mock.port}（零真实计费）`);
}

/** UI 输入面：composer textarea 置文本（native value 赋值 + input 事件，v-model 同源吸收）。
 *  选择器用 chat-input-textarea（ChatInput 渲染面与 web-access 驱动同源）；缺失/禁用直接抛错。 */
async function setComposerText(ws, text) {
  const r = await evalExpr(ws, `(() => {
    const ta = document.querySelector('[data-testid="chat-input-textarea"]');
    if (!ta || ta.disabled) return 'no-ta';
    ta.value = ${JSON.stringify(text)};
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    return 'ok';
  })()`);
  if (r !== 'ok') throw new Error(`composer textarea 置文本失败（${r}）：输入框缺失或禁用`);
}

async function runP4(ws) {
  console.log('\n── P4 队列开关显式路由（运行中未点亮=steer 不入队） ──');
  await prepareP4MockAndSeed();

  // ── 前置：queueEnabled=true（真实设置链：config store 直设 + saveConfig 持久化，与主进程
  // onQueueEnabledChanged 联动；用例收尾恢复 seed 前值不在申报面——ISO 隔离实例用后即焚）。──
  await check('P4-前置 queueEnabled=true 真实设置链：config store + saveConfig + 开关钮渲染', async () => {
    const r = await storeDo(ws, 'config', `
      st.config.queueEnabled = true;
      await st.saveConfig();
      return st.config.queueEnabled === true ? 'on' : 'fail';
    `, 'P4 开启 queueEnabled');
    if (r !== 'on') throw new Error(`queueEnabled 置 true 失败：${r}`);
    await waitFor('【队列】开关钮渲染（queueEnabled 门控 v-if）', async () => {
      return evalExpr(ws, `document.querySelector('[data-testid="queue-mode-toggle"]') ? 'yes' : null`);
    }, 10_000, 250);
    // 新建专用 loopback 会话（消息 1 的回合载体）。UI 发送路径 handleSend 有 ensureWorkspace
    // 前置（activeSession.workingDir 非空才放行）——物化后显式钉工作目录（ISO 隔离夹具）。
    const mat = await storeDo(ws, 'session', `
      st.startTransientSession();
      await new Promise((r) => setTimeout(r, 300));
      await st.setActiveSessionProviderModel(${JSON.stringify(P4_PROVIDER_ID)}, ${JSON.stringify(P4_MODEL_ID)});
      const s = await st.materializeActiveTransient();
      if (s && !s.workingDir) {
        await st.setActiveSessionWorkingDir(${JSON.stringify(ISO_FIXTURE_DIR)});
      }
      const cur = st.activeSession;
      return s ? { id: s.id, p: s.providerOverride, wd: cur ? cur.workingDir : null } : null;
    `, 'P4 物化 loopback 会话');
    if (!mat?.id || mat.p !== P4_PROVIDER_ID) throw new Error(`会话供应商未钉 loopback：${JSON.stringify(mat)}`);
    if (!mat.wd) throw new Error(`会话 workingDir 为空（UI 发送路径 ensureWorkspace 会拦截）：${JSON.stringify(mat)}`);
    runP4._sid = mat.id;
    return { sessionId: mat.id };
  });

  // ── 主链 P4-TC04 真窗面：未点亮 + 运行中 → steer 不入队 ──
  await check('P4-TC04 队列未点亮运行中发消息 2：aria-pressed 恒 false（运行态不顶亮）+ 真实 CHAT_STEER（user:steer 落库 + mock 续跑帧）+ 零入队', async () => {
    const sid = runP4._sid;
    // ① 初始未点亮（queueToggleOn = ref(false) 纯显式开关——R1-P1-09 主断言面前半）。
    const pressed0 = await evalExpr(ws, `document.querySelector('[data-testid="queue-mode-toggle"]')?.getAttribute('aria-pressed') ?? 'missing'`);
    if (pressed0 !== 'false') throw new Error(`开关初始态 aria-pressed=${pressed0} ≠ "false"（被非显式来源顶亮——R1-P1-09 回归）`);
    // ② UI 发消息 1（真实 handleSend 路由：空闲直发）→ mock hold → 运行中。
    await setComposerText(ws, P4_MSG1);
    const sendProbe = await evalExpr(ws, `(() => {
      const ta = document.querySelector('[data-testid="chat-input-textarea"]');
      const btn = document.querySelector('[data-testid="chat-send-button"]');
      const app = document.querySelector('#app');
      const pinia = app && app.__vue_app__ ? app.__vue_app__.config.globalProperties.$pinia : null;
      const ds = pinia && pinia._s ? pinia._s.get('chatDraft') : null;
      const ss = pinia && pinia._s ? pinia._s.get('session') : null;
      return JSON.stringify({
        taValue: ta ? ta.value.slice(0, 30) : null,
        btn: btn ? { disabled: btn.disabled, title: btn.getAttribute('title') ?? '', visible: btn.getClientRects().length > 0 } : null,
        activeSid: ss && ss.activeSession ? ss.activeSession.id.slice(0, 8) : null,
        draft: ds && ss && ss.activeSession ? (ds.getText(ss.activeSession.id) ?? '').slice(0, 30) : null,
        transient: !!(ss && ss.activeSession && ss.activeSession.transient),
      });
    })()`);
    log(`P4 发送前置探针：${sendProbe}`);
    await evalExpr(ws, `document.querySelector('[data-testid="chat-send-button"]')?.click(), true`);
    await waitFor('消息 1 受理（user 气泡落库）', async () => {
      return evalExpr(ws, `window.claudeLink.getSessionMessages(${JSON.stringify(sid)}).then((m) => m.some((x) => x.role === 'user' && (x.content || '').includes(${JSON.stringify(P4_MSG1)})) ? 'yes' : null)`);
    }, 20_000, 400);
    try {
      await waitFor('主回合进入运行态（turn_started 驱动 running）', async () => {
        return (await storeDo(ws, 'session', `return st.runningSessions.includes(${JSON.stringify(sid)}) ? 'yes' : 'no';`, '查 running')) === 'yes';
      }, 30_000, 400);
    } catch (e) {
      // 诊断出口（P5 同款）：回主回合未 running 的证据（store 态 / mock 命中形态 / DB 行）。
      const diag = await storeDo(ws, 'session', `return JSON.stringify({ running: st.runningSessions.includes(${JSON.stringify(sid)}), status: st.sessionStatus?.[${JSON.stringify(sid)}] ?? null, err: st.error ?? null, msgs: (await window.claudeLink.getSessionMessages(${JSON.stringify(sid)})).length });`, '诊断态');
      const mockHits = p4Mock.requestBodies.map((r) => `stream=${String(r.body).includes('"stream":true')} len=${String(r.body).length}`).join(' | ');
      throw new Error(`主回合未进入运行态（诊断 ${diag}；mock 命中 ${p4Mock.requestBodies.length} 条 [${mockHits.slice(0, 200)}]）：${String(e.message).slice(0, 80)}`);
    }
    // ②′ 流式就绪门控（R6-P3-02 冷启动稳定化，P5 同款前置）：主回合的流式 Req#1 必须已真实
    // 抵达 loopback mock 之后才发起 steer 注入。归因：runningSessions 由 turn_started 驱动，
    // 而 turn_started 在 ipc-handlers.ts CHAT_SEND 的 spawnForChat 之后即发射，早于 sdk-backend
    // runQuery 的 entry.state='running' / streamingPrompt 赋值 / startSdkQuery（CLI spawn 与首个
    // HTTP 请求）。P4_HOLD_MS 的 30s hold 计时从 Req#1 抵达 mock 起算，若以 runningSessions 为
    // 唯一就绪信号，冷启动（out/ 重建后首跑，CLI 首启更慢）会出现「steer 先落库、Req#1 后抵达」，
    // 续跑帧须等 hold 到期才发出——「spawn 延迟 + hold」叠加可击穿 40s 续跑帧预算（复审两次失败
    // 跑均带 out/ 重建、失败点均为该 40s 等待）。本门控不放宽任何断言：仅把 steer 注入时点前移
    // 到「流已建立」的确定态（Req#1 已抵 = CLI 已起且在跑本回合）。
    const gateStart = Date.now();
    try {
      await waitFor('mock 收到消息 1 主回合流式请求（Req#1 携 P4 主发言文本命中 loopback）', async () => {
        return p4Mock.requestBodies.some((r) => String(r.body).includes('"stream":true') && String(r.body).includes(P4_MSG1)) ? 'yes' : null;
      }, 30_000, 400);
    } catch (e) {
      const mockHits = p4Mock.requestBodies.map((r) => `stream=${String(r.body).includes('"stream":true')} msg1=${String(r.body).includes(P4_MSG1)} mark=${String(r.body).includes('P4-STEER-MARK')} len=${String(r.body).length}`).join(' | ');
      throw new Error(`主回合流式请求未抵达 loopback mock（mock 命中 ${p4Mock.requestBodies.length} 条 [${mockHits.slice(0, 240)}]）：${String(e.message).slice(0, 100)}`);
    }
    log(`P4 流式就绪：Req#1 已抵 mock（门控等待 ${Date.now() - gateStart}ms，steer 注入时点前移完成）`);
    // ③ 运行中断言：开关仍 aria-pressed === "false"（排单态/运行态绝不强制拉亮——R1-P1-09 主断言面后半）。
    const pressedRun = await evalExpr(ws, `document.querySelector('[data-testid="queue-mode-toggle"]')?.getAttribute('aria-pressed') ?? 'missing'`);
    if (pressedRun !== 'false') throw new Error(`运行态把开关顶亮：aria-pressed=${pressedRun} ≠ "false"（R1-P1-09 回归）`);
    // ④ UI 发消息 2（运行中 + 未点亮 → 路由单源判 steer）：先输入草稿（运行中无草稿时槽位呈
    // abort、发送钮 v-show 隐藏），随后发送钮 title 三态自证 steer 后再点击。
    await setComposerText(ws, P4_STEER_TEXT);
    const sendTitle = await evalExpr(ws, `(() => { const b = document.querySelector('[data-testid="chat-send-button"]'); return JSON.stringify({ title: b ? b.getAttribute('title') ?? '' : null, visible: b ? b.getClientRects().length > 0 : false }); })()`);
    const stp = JSON.parse(sendTitle);
    if (!stp.visible || !stp.title.includes('中途引导')) throw new Error(`发送钮非 steer 态（title=${JSON.stringify(stp.title)} visible=${stp.visible}）——路由单源漂移`);
    // ⑤ steer 落库（有界重试点击：spawn 窗口内 steer 会被「当前没有正在运行的回合」瞬态拒绝
    //——P5 同款机制；失败发送保留草稿，重试点击即重发）。UI 点击走真实 handleSend 路由单源。
    const steerDeadline = Date.now() + 40_000;
    let steerRow = 0;
    for (;;) {
      steerRow = await evalExpr(ws, `window.claudeLink.getSessionMessages(${JSON.stringify(sid)}).then((m) => m.filter((x) => x.role === 'user' && x.processKind === 'user:steer' && (x.content || '').includes(${JSON.stringify(P4_STEER_TEXT)})).length)`);
      if (steerRow === 1) break;
      if (Date.now() > steerDeadline) throw new Error(`消息 2 未以 user:steer 落库（重试后仍失败；rows=${steerRow}）`);
      await evalExpr(ws, `document.querySelector('[data-testid="chat-send-button"]')?.click(), true`);
      await new Promise((r) => setTimeout(r, 2500));
    }
    await waitFor('消息 2 恰 1 条 user:steer（零重复落库）', async () => {
      const n = await evalExpr(ws, `window.claudeLink.getSessionMessages(${JSON.stringify(sid)}).then((m) => m.filter((x) => x.role === 'user' && x.processKind === 'user:steer' && (x.content || '').includes(${JSON.stringify(P4_STEER_TEXT)})).length)`);
      return n === 1 ? 'yes' : null;
    }, 8_000, 400);
    await waitFor('mock 收到 steer 续跑流式帧（Req#2 携 P4-STEER-MARK）', async () => {
      const hits = p4Mock.requestBodies.filter((r) => String(r.body).includes('"stream":true') && String(r.body).includes('P4-STEER-MARK'));
      return hits.length >= 1 ? 'yes' : null;
    }, 40_000, 400);
    const taskCount = await storeDo(ws, 'task', `return (st.tasks ?? []).length;`, '查 taskStore 任务数');
    if (taskCount !== 0) throw new Error(`运行中发消息 2 误入队：taskStore ${taskCount} 条 ≠ 0`);
    // ⑥ steer 注入后开关依旧未点亮（全程零隐式拉亮）。
    const pressedAfter = await evalExpr(ws, `document.querySelector('[data-testid="queue-mode-toggle"]')?.getAttribute('aria-pressed') ?? 'missing'`);
    if (pressedAfter !== 'false') throw new Error(`steer 后开关态漂移：aria-pressed=${pressedAfter} ≠ "false"`);
    // 等主回合收口（mock 已收口 hold + steer 两波），不留挂起回合。
    await waitFor('回合自然收口（sending 释放）', async () => {
      return (await storeDo(ws, 'session', `return st.runningSessions.includes(${JSON.stringify(sid)}) ? 'no' : 'yes';`, '等收口')) === 'yes';
    }, 90_000, 500);
  });

  // ── 显式翻转真窗面：点击亮 → 再点灭（aria-pressed 往返）──
  await check('P4-显式翻转：点击开关 aria-pressed false→true→false（queueToggleOn 纯用户显式开关）', async () => {
    await evalExpr(ws, `document.querySelector('[data-testid="queue-mode-toggle"]')?.click(), true`);
    await waitFor('点击后点亮（aria-pressed=true）', async () => {
      return evalExpr(ws, `document.querySelector('[data-testid="queue-mode-toggle"]')?.getAttribute('aria-pressed') === 'true' ? 'yes' : null`);
    }, 5_000, 200);
    await evalExpr(ws, `document.querySelector('[data-testid="queue-mode-toggle"]')?.click(), true`);
    await waitFor('再点击后熄灭（aria-pressed=false）', async () => {
      return evalExpr(ws, `document.querySelector('[data-testid="queue-mode-toggle"]')?.getAttribute('aria-pressed') === 'false' ? 'yes' : null`);
    }, 5_000, 200);
  });

  if (p4Mock) {
    try { p4Mock.server.close(); } catch { /* 尽力而为 */ }
    log('P4 mock Anthropic 已关闭');
  }
}

// ══ P5 段：运行中「中途引导」与后台保活 / 转后台（真窗 4 用例） ═══════════════
// 计费红线：本段供应商 apiBaseUrl 指向脚本自起的本地 loopback Mock Anthropic Messages API
//（127.0.0.1:<port>，SSE 流式——01-sdk-probe-report.md 同款方法；DNS 不出环回、零真实上游）。
// Mock 行为（2026-12-02 按 CLI 实测校准）：Req #1（主发言流式）hold P5_HOLD_MS → 主会话保持
// 前台运行中（流未收口=回合未结束）；期间 steer 经 stdin 注入——CLI 把引导【排队至当前流结束】
// 才发续跑请求（T1 探针形态：Req#2 携引导文本），故 Req#1 hold 到期自动收口 → CLI 发 Req#2
//（body 含 P5-STEER-MARK）→ 立即收口。主链断言「引导注入时主回合未收口/未强杀」在 hold 窗口内
// 完成；Req#2 内容自证引导帧真实进入同轮续跑（零静默丢帧）。
// count_tokens 端点照实回 {input_tokens:N}（CLI 启动即探测多轮 token 计数，形态错会刷错日志）。
// 覆盖：TC01/TC02 主链（引导不杀进程 + 气泡「中途引导」标签 + 落库刷新零重复）、TC07（纯空白
// 拒收：steerChat 前置校验失败 + 零空白 DB 行）、TC17 门控侧（空 toolUseId/未就绪 toolUseId 后端
// 返回 { ok:false, message } + 普通短工具行不渲染「转后台」按钮）。
const P5_PROVIDER_ID = 'p5-e2e-loopback';
const P5_MODEL_ID = 'p5-e2e-model';
const P5_STEER_TEXT = 'P5-STEER-MARK 引导注入测试';
const P5_BLANK_TEXT = '   \n\t';
// Req#1 hold 时长：覆盖「send → CLI spawn → steer 注入」窗口（steer 有界重试最长 25s；
// hold 期结束前引导必须已入队——CLI 把引导排队至当前流结束，hold 收口后 Req#2 携引导文本发出）。
const P5_HOLD_MS = 30_000;

/** 本地 Mock Anthropic Messages API：Req#1 hold P5_HOLD_MS 后收口；Req#2（引导帧）即到即收。 */
function startP5MockAnthropic() {
  const requestBodies = [];
  let holdRes = null; // Req#1 的挂起 response
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      requestBodies.push({ url: String(req.url), body, at: Date.now() });
      try { log(`[mock-hit #${requestBodies.length}] url=${String(req.url)} stream=${body.includes('"stream":true')} len=${body.length}`); } catch { /* 尽力而为 */ }
      // count_tokens 端点：照实回 count_tokens 形态（CLI 启动即探测多轮 token 计数）。
      if (String(req.url).includes('/count_tokens')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ input_tokens: 100 }));
        return;
      }
      // setModel 的非流式验证请求（max_tokens=1）照实 200 短 JSON（T2 形态）。
      if (!String(req.url).includes('/v1/messages') || !body.includes('"stream":true')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: 'msg_validate', type: 'message', role: 'assistant', model: P5_MODEL_ID, content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }));
        return;
      }
      // 流式主请求：SSE 头，内容按序号编排。
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      const sseChunk = (obj) => res.write(`event: ${obj.type}\ndata: ${JSON.stringify(obj)}\n\n`);
      const finish = () => {
        sseChunk({ type: 'message_start', message: { id: `msg_${requestBodies.length}`, role: 'assistant', usage: { input_tokens: 8, output_tokens: 1 } } });
        sseChunk({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
        sseChunk({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: `P5 回复 #${requestBodies.length}（loopback mock）` } });
        sseChunk({ type: 'content_block_stop', index: 0 });
        sseChunk({ type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 6 } });
        sseChunk({ type: 'message_stop' });
        res.end();
      };
      // Hold 语义（CLI 侧实测校准，2026-12-02 诊断）：CLI 把中途引导经 stdin 注入后【排队至当前
      // 流结束】才发下一请求（T1 探针中 Req#2 携 steer 文本即此形态）——引导帧不会作为独立 HTTP
      // 请求打断 hold 中的 Req#1。故：首个流式请求（Req#1）hold HOLD_MS（覆盖 steer 注入窗口）后
      // 主动收口；CLI 随即发出 Req#2（携带 P5-STEER-MARK 的引导续跑帧）→ 立即收口。
      // TC01 断言「引导注入时主回合未收口」由有界重试侧完成（Req#1 hold 期 = 未收口）。
      if (!holdRes) {
        holdRes = { res, finish };
        setTimeout(() => {
          const h = holdRes;
          holdRes = null;
          if (h) { try { h.finish(); } catch { /* 客户端已断开 */ } }
        }, P5_HOLD_MS);
      } else {
        const h = holdRes;
        holdRes = null;
        // Req#2（引导续跑帧）立即收口，同时兜底收掉仍在 hold 的旧请求（防泄漏）。
        if (h) { try { h.finish(); } catch { /* 尽力而为 */ } }
        try { finish(); } catch { /* 尽力而为 */ }
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      resolve({ server, port, requestBodies });
    });
  });
}

function sseSpikeP5Profile(port) {
  const now = Date.now();
  return {
    id: P5_PROVIDER_ID,
    name: 'P5E2E-Loopback',
    note: 'P5 段专用 loopback Mock Anthropic（零真实计费；apiBaseUrl=127.0.0.1 mock 端口）',
    apiBaseUrl: `http://127.0.0.1:${port}`,
    models: [{ id: P5_MODEL_ID, name: P5_MODEL_ID, maxTokens: 0, source: 'manual', addedAt: now }],
    createdAt: now,
    updatedAt: now,
    encryptedApiKey: 'sk-p5-e2e-loopback-not-a-real-key',
    apiKeyEncoding: 'plain',
  };
}

// P5 段 loopback 供应商入库顺序约束：electron-store 启动即把磁盘文件快照进内存缓存，启动后
// 改磁盘文件运行时不可见 → mock 必须在 bootIsoEnvironment 之前启动（main() 段集合含 P5 时
// 前置启动），seedIsoConfig 把 p5MockReady.port 随 seed 落盘进隔离配置。
let p5MockReady = null; // boot 前置启动的 { server, port, requestBodies }（seedIsoConfig 消费）
let p5Mock = null; // runP5 段内别名（同一 server 引用）

async function prepareP5MockAndSeed() {
  // P5 段 run 时 mock 已在 main() 引导前置启动（p5MockReady）——此处仅校验 + 别名挂接。
  if (!p5MockReady) throw new PreconditionError('P5 mock 未在引导前置启动（main 流程断言失败）');
  p5Mock = p5MockReady;
  log(`P5 mock Anthropic 已就绪：127.0.0.1:${p5Mock.port}（零真实计费）`);
}

async function runP5(ws) {
  console.log('\n── P5 运行中中途引导与后台保活/转后台 ──');
  await prepareP5MockAndSeed();

  // ── 链路① TC01/TC02 主链：前台运行中发纯文本引导不杀进程 + 气泡「中途引导」+ 落库刷新零重复 ──
  await check('P5-TC01/TC02 前台运行中纯文本引导：主回合未被中止（Req#1 在引导注入后才收口）+ 引导气泡带「中途引导」标签 + 切回刷新零重复', async () => {
    // 用 loopback 供应商建会话（渲染层经 setActiveSessionProviderModel 钉死 (P5,m)）。
    const mat = await storeDo(ws, 'session', `
      st.startTransientSession();
      await new Promise((r) => setTimeout(r, 300));
      await st.setActiveSessionProviderModel(${JSON.stringify(P5_PROVIDER_ID)}, ${JSON.stringify(P5_MODEL_ID)});
      const s = await st.materializeActiveTransient();
      return s ? { id: s.id, p: s.providerOverride, m: s.modelOverride } : null;
    `, 'P5 物化 loopback 会话');
    if (!mat?.id || mat.p !== P5_PROVIDER_ID) throw new Error(`会话供应商未钉 loopback：${JSON.stringify(mat)}`);
    // 发主发言（Req#1 被 mock hold 住 → 前台运行中）。
    const sendResult = await evalExpr(ws, `window.claudeLink.sendMessage(${JSON.stringify(mat.id)}, { text: 'P5 主发言（hold 中）', attachmentIds: [], clientMessageId: ${JSON.stringify(randomUUID())} }).then(() => 'sent', (e) => 'err:' + String(e.message || e).slice(0, 200))`);
    if (sendResult !== 'sent') throw new Error(`主发言 CHAT_SEND 未受理：${sendResult}`);
    // 前置诊断：mock 必须收到【流式】主发言请求（stream=true 才是主回合 Req#1；topic-analyzer
    // 等非流式探测也走同一 mock 端点，只数总长度会把它们误当主回合命中——假阳导致 steer 过早）。
    await waitFor('mock 收到主发言流式请求（Req#1 命中 loopback）', async () => {
      return p5Mock.requestBodies.some((r) => String(r.body).includes('"stream":true')) ? 'yes' : null;
    }, 20_000, 400);
    // 等主进程真实 running（渲染层 runningSessions 由 turn_started 事件驱动——主进程权威）。
    let runningOk = false;
    try {
      await waitFor('主回合进入运行态（turn_started 事件驱动 sending）', async () => {
        return (await storeDo(ws, 'session', `return st.runningSessions.includes(${JSON.stringify(mat.id)}) ? 'yes' : 'no';`, '查 running')) === 'yes';
      }, 30_000, 400);
      runningOk = true;
    } catch {
      // 诊断出口：回主回合未 running 的证据（用户消息行数 / store.error / mock 命中形态）。
      const diag = await evalExpr(ws, `Promise.all([
        window.claudeLink.getSessionMessages(${JSON.stringify(mat.id)}).then((m) => m.length + 'rows'),
        Promise.resolve((window.claudeLink.getActiveProcess ? 'n/a' : 'n/a')),
      ]).then((r) => JSON.stringify({ msgs: r[0] }))`).catch(() => 'diag-failed');
      const state = await storeDo(ws, 'session', `return JSON.stringify({ running: st.runningSessions.includes(${JSON.stringify(mat.id)}), status: st.sessionStatus[${JSON.stringify(mat.id)}] ?? null, err: st.error });`, '诊断态');
      throw new Error(`主回合未进入运行态（诊断 msgs=${diag} state=${state} mockHits=${p5Mock.requestBodies.length}）`);
    }
    void runningOk;
    // 中途引导（有界重试）：runningSessions 由 CHAT_SEND 发射的 turn_started 置位，早于
    // runQuery 完成 SDK spawn（entry.query 赋值）；spawn 窗口内 steer 会被「当前没有正在
    // 运行的回合」拒绝——主进程权威态尚未就绪（瞬态竞态）。mock hold Req#1 期间主回合
    // 持续存活，故仅对这一种瞬态拒绝做有界重试（其余错误文案照实抛出）。
    let steerGate = '';
    const steerDeadline = Date.now() + 25_000;
    for (;;) {
      steerGate = await evalExpr(ws, `window.claudeLink.steerChat(${JSON.stringify(mat.id)}, { text: ${JSON.stringify(P5_STEER_TEXT)}, attachmentIds: [], clientMessageId: ${JSON.stringify(randomUUID())} }).then((r) => 'ok', (e) => 'err:' + String(e.message || e).slice(0, 160))`);
      if (steerGate === 'ok') break;
      if (!steerGate.includes('当前没有正在运行的回合') || Date.now() > steerDeadline) {
        throw new Error(`引导注入失败（前置链路断）：${steerGate}`);
      }
      await new Promise((r) => setTimeout(r, 600));
    }
    // 断言①：主回合未被中止——引导注入发生在 mock Req#1 hold 期（流未收口 = 回合未结束），
    // 且注入后主回合仍 running（未被 priority:'now' 强杀——T1：'now' 会立刻中止产出空 result）。
    await waitFor('引导注入后主回合仍存活（未被强杀）', async () => {
      return (await storeDo(ws, 'session', `return st.runningSessions.includes(${JSON.stringify(mat.id)}) ? 'yes' : 'no';`, '引导后 running')) === 'yes';
    }, 6_000, 300);
    // 断言①补强：mock 侧引导帧必须作为第二个流式请求抵达（Req#1 hold 收口后 CLI 续跑发出，
    // body 携带 P5-STEER-MARK 自证引导文本确实进入同轮续跑——零静默丢帧）。
    await waitFor('mock 收到引导续跑流式请求（Req#2 携 P5-STEER-MARK）', async () => {
      const streamHits = p5Mock.requestBodies.filter((r) => String(r.body).includes('"stream":true'));
      if (streamHits.length < 2) return null;
      const steerHit = streamHits.find((r) => String(r.body).includes('P5-STEER-MARK'));
      return steerHit ? 'yes' : null;
    }, 40_000, 400);
    // 断言②：引导气泡带「中途引导」标签（persisted_message → user:steer → MessageBubble tag）。
    await waitFor('引导气泡「中途引导」标签出现', async () => {
      return evalExpr(ws, `Array.from(document.querySelectorAll('.bubble__steer-tag')).some((el) => el.textContent.includes('中途引导')) ? 'yes' : null`);
    }, 20_000, 400);
    // 断言③：落库精确 1 条引导消息（DB 权威；TC02 主链）。
    const steerMsgs = await evalExpr(ws, `window.claudeLink.getSessionMessages(${JSON.stringify(mat.id)}).then((msgs) => msgs.filter((m) => m.role === 'user' && m.processKind === 'user:steer').length)`);
    if (steerMsgs !== 1) throw new Error(`引导消息落库数异常：${steerMsgs} ≠ 1`);
    // 断言④：切走再切回 + 刷新重载 → 零重复（DB 重载后 user:steer 仍恰 1 条）。
    await storeDo(ws, 'session', `
      const other = st.sessions.find((s) => s.id !== ${JSON.stringify(mat.id)});
      if (other) await st.switchSession(JSON.parse(JSON.stringify(other)));
      await new Promise((r) => setTimeout(r, 400));
      const back = st.sessions.find((s) => s.id === ${JSON.stringify(mat.id)});
      if (back) await st.switchSession(JSON.parse(JSON.stringify(back)));
      await new Promise((r) => setTimeout(r, 800));
      return 'ok';
    `, 'TC02 切走切回');
    const steerMsgsAfterReload = await evalExpr(ws, `window.claudeLink.getSessionMessages(${JSON.stringify(mat.id)}).then((msgs) => msgs.filter((m) => m.role === 'user' && m.processKind === 'user:steer').length)`);
    if (steerMsgsAfterReload !== 1) throw new Error(`刷新后引导消息重复：${steerMsgsAfterReload} ≠ 1`);
    // 等主回合终态收口（mock 已收口 Req#1/Req#2 两波流），不留挂起回合污染后续用例。
    await waitFor('主回合自然收口（sending 释放）', async () => {
      return (await storeDo(ws, 'session', `return st.runningSessions.includes(${JSON.stringify(mat.id)}) ? 'no' : 'yes';`, '等收口')) === 'yes';
    }, 90_000, 500);
  });

  // ── 链路② TC07：纯空白拒收（前置校验拦截 + 零空白 DB 行）──
  await check('P5-TC07 纯空白文本被前置拦截：steerChat 拒收 + DB 零空白 user 行', async () => {
    const mat = await storeDo(ws, 'session', `
      st.startTransientSession();
      await new Promise((r) => setTimeout(r, 300));
      await st.setActiveSessionProviderModel(${JSON.stringify(P5_PROVIDER_ID)}, ${JSON.stringify(P5_MODEL_ID)});
      const s = await st.materializeActiveTransient();
      return s ? { id: s.id } : null;
    `, 'TC07 物化会话');
    const steerResult = await evalExpr(ws, `window.claudeLink.steerChat(${JSON.stringify(mat.id)}, { text: ${JSON.stringify(P5_BLANK_TEXT)}, attachmentIds: [], clientMessageId: ${JSON.stringify(randomUUID())} }).then(() => 'ok', (e) => 'err:' + String(e.message || e).slice(0, 160))`);
    if (steerResult === 'ok') throw new Error('纯空白引导未被拦截（TC07 回归）');
    const blankRows = await evalExpr(ws, `window.claudeLink.getSessionMessages(${JSON.stringify(mat.id)}).then((msgs) => msgs.filter((m) => m.role === 'user' && (m.content ?? '').trim() === '').length)`);
    if (blankRows !== 0) throw new Error(`空白 user 行落库：${blankRows} ≠ 0`);
  });

  // ── 链路③ TC17 门控侧：D-04 双锁死（后端拒 + 前端普通短工具不渲染转后台钮）──
  await check('P5-TC17 转后台门控：空/未就绪 toolUseId 后端返 { ok:false, 固定文案 }；无运行中任务时页面零「转后台」按钮', async () => {
    // ① 后端：空 toolUseId → 拒（固定文案；ok:false 即拒，不假阳 true 即过）。
    const emptyRes = await evalExpr(ws, `window.claudeLink.backgroundRunningTask('nonexistent-session', '').then((r) => JSON.stringify(r), (e) => 'err:' + String(e.message || e).slice(0, 120))`);
    if (!emptyRes.startsWith('err:')) {
      const parsed = JSON.parse(emptyRes);
      if (parsed.ok === true) throw new Error(`空 toolUseId 未拒（假阳 true，D-04 回归）：${emptyRes}`);
      if (!String(parsed.message || '').includes('该任务尚未进入可转后台状态')) {
        throw new Error(`未就绪文案漂移：${emptyRes}`);
      }
    }
    // ② 后端：未就绪 toolUseId（非空但从未 task_started）→ 拒（同文案）。
    const notReadyRes = await evalExpr(ws, `window.claudeLink.backgroundRunningTask('nonexistent-session', 'tooluse-not-started').then((r) => JSON.stringify(r), (e) => 'err:' + String(e.message || e).slice(0, 120))`);
    if (!notReadyRes.startsWith('err:') && JSON.parse(notReadyRes).ok === true) {
      throw new Error(`未就绪 toolUseId 未拒（D-04 假阳回归）：${notReadyRes}`);
    }
    // ③ 前端：当前页面（无运行中前台工具）不渲染任何「转后台」按钮（.tool-row__bg-bar 零渲染）。
    await new Promise((r) => setTimeout(r, 400));
    const bgBtnCount = await evalExpr(ws, `document.querySelectorAll('.tool-row__bg-bar').length`);
    if (bgBtnCount !== 0) throw new Error(`页面出现 ${bgBtnCount} 个转后台容器（普通短工具误渲染回归）`);
  });

  if (p5Mock) {
    try { p5Mock.server.close(); } catch { /* 尽力而为 */ }
    log('P5 mock Anthropic 已关闭');
  }
}

// ══ P6 段：手动打断优雅增强与半截思考摘要桥接（真窗 3 用例组） ═══════════════
// 计费红线同 P5：供应商 apiBaseUrl 指向脚本自起的本地 loopback Mock Anthropic（零真实计费）。
// Mock 行为（P6 形态）：Req#1 流式——先吐 thinking_delta ×N（内容含 P6-THINKING-TAIL-MARK 尾段），
// 随后 hold P6_HOLD_MS（主会话保持流式思考中）——脚本在此窗口经 CDP 派发 Esc 触发用户中断
//（两段式优雅窗 4500ms：半截思考被主进程捕获落库 thinking:interrupted + 登记桥接摘要）。
// Req#2（下条消息续跑帧，body 携 P6-SEND-MARK）立即收口——用于验证摘要作为纯文本参考块
// 进入发往模型的载荷（零伪造协议块）。count_tokens/非流式验证请求照实短 JSON。
// 覆盖：TC02/TC03 主链（半截思考落库 + 胶囊渲染与预览）、TC09/TC15 主链（点 [×] 双端同步消失，
// 网页端经 9224 Chrome）、TC05 主链（下条消息发送成功后胶囊一次性消费消失）。
const P6_PROVIDER_ID = 'p6-e2e-loopback';
const P6_MODEL_ID = 'p6-e2e-model';
const P6_THINKING_TAIL_MARK = 'P6-THINKING-TAIL-MARK 最新推理结论';
const P6_SEND_MARK = 'P6-SEND-MARK';
const P6_HOLD_MS = 60_000; // Req#1 hold：覆盖「send → 流式思考 → Esc 中断 → 优雅窗收口」窗口

/** 本地 Mock Anthropic Messages API：Req#1 先吐 thinking 流再 hold；其余流式请求立即收口。 */
function startP6MockAnthropic() {
  const requestBodies = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      requestBodies.push({ url: String(req.url), body, at: Date.now() });
      try { log(`[p6-mock-hit #${requestBodies.length}] url=${String(req.url)} stream=${body.includes('"stream":true')} len=${body.length}`); } catch { /* 尽力而为 */ }
      if (String(req.url).includes('/count_tokens')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ input_tokens: 100 }));
        return;
      }
      if (!String(req.url).includes('/v1/messages') || !body.includes('"stream":true')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: 'msg_validate', type: 'message', role: 'assistant', model: P6_MODEL_ID, content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }));
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      const sseChunk = (obj) => res.write(`event: ${obj.type}\ndata: ${JSON.stringify(obj)}\n\n`);
      const finishThinkingHold = () => {
        // thinking 块完整收口（content_block_stop + message_stop）——CLI 把流收掉走正常回合终态。
        sseChunk({ type: 'content_block_stop', index: 0 });
        sseChunk({ type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 6 } });
        sseChunk({ type: 'message_stop' });
        res.end();
      };
      const finishText = () => {
        sseChunk({ type: 'message_start', message: { id: `msg_${requestBodies.length}`, role: 'assistant', usage: { input_tokens: 8, output_tokens: 1 } } });
        sseChunk({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
        sseChunk({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: `P6 回复 #${requestBodies.length}（loopback mock）` } });
        sseChunk({ type: 'content_block_stop', index: 0 });
        sseChunk({ type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 6 } });
        sseChunk({ type: 'message_stop' });
        res.end();
      };
      // 流式主请求：SSE 头，内容按序号编排。
      // Hold 触发面：body 携带 hold 标记文本的流式请求（链路① 'P6 主发言' / 链路③ '会话B主发言'
      // ——链路②的续跑/收尾帧与 CLI resume 后的重放不 hold）。CLI resume 中断后 transcript 的
      // 重放帧（含被撕 thinking 块的会话）会到达 mock——一律立即收口，保证重放不悬挂。
      const isHoldRequest = body.includes('P6 主发言') || body.includes('P6 会话B主发言');
      if (isHoldRequest) {
        sseChunk({ type: 'message_start', message: { id: `msg_p6_think_${requestBodies.length}`, role: 'assistant', usage: { input_tokens: 8, output_tokens: 1 } } });
        sseChunk({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } });
        sseChunk({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '正在分析问题根源…' } });
        sseChunk({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: P6_THINKING_TAIL_MARK } });
        setTimeout(() => {
          const h = { res, finish: finishThinkingHold };
          if (h) { try { h.finish(); } catch { /* 客户端已断开 */ } }
        }, P6_HOLD_MS);
      } else {
        // 后续流式请求（中断续跑帧 / 重放帧 / 收尾帧）立即以正文收口。
        try { finishText(); } catch { /* 尽力而为 */ }
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      resolve({ server, port, requestBodies });
    });
  });
}

function sseSpikeP6Profile(port) {
  const now = Date.now();
  return {
    id: P6_PROVIDER_ID,
    name: 'P6E2E-Loopback',
    note: 'P6 段专用 loopback Mock Anthropic（零真实计费；apiBaseUrl=127.0.0.1 mock 端口）',
    apiBaseUrl: `http://127.0.0.1:${port}`,
    models: [{ id: P6_MODEL_ID, name: P6_MODEL_ID, maxTokens: 0, source: 'manual', addedAt: now }],
    createdAt: now,
    updatedAt: now,
    encryptedApiKey: 'sk-p6-e2e-loopback-not-a-real-key',
    apiKeyEncoding: 'plain',
  };
}

// P6 段 loopback 供应商入库顺序约束：同 P5（electron-store 启动即快照，必须 boot 前入库）。
let p6MockReady = null; // boot 前置启动的 { server, port, requestBodies }（seedIsoConfig 消费）
let p6Mock = null; // runP6 段内别名（同一 server 引用）

async function prepareP6MockAndSeed() {
  if (!p6MockReady) throw new PreconditionError('P6 mock 未在引导前置启动（main 流程断言失败）');
  p6Mock = p6MockReady;
  log(`P6 mock Anthropic 已就绪：127.0.0.1:${p6Mock.port}（零真实计费）`);
}

// 网页端（9224 Chrome）派发 Esc 中断（P6 段主驱动：网页端发起会话并打断——TC15 双端面）。
async function pressEscape(ws) {
  await cdpCall(ws, 'Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  await cdpCall(ws, 'Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
}

// ══ P7 段：最后一条用户消息编辑重发与彻底撤回（真窗 5 用例组） ═══════════════
// 计费红线同 P5/P6：供应商 apiBaseUrl 指向脚本自起的本地 loopback Mock Anthropic（零真实计费）。
// 覆盖（计划 §4-P7.4 E2E 门禁行指定的真窗最小集 + R1-P1-13/R1-P2-17 补强）：
//   ① TC01：仅最后一条真实用户消息渲染「编辑」钮（历史早期消息/助手/系统消息均不渲染）
//   ② TC02：进入编辑态——状态条（「正在编辑上一条消息」+「对话 + 文件重置」+「取消」）+
//     原气泡下方「✎ 正在下方编辑」占位出现（原气泡保留）
//   ③ TC11：取消编辑恢复原草稿（编辑态前草稿 D0 在取消后无损恢复 + 编辑态新文本被丢弃）
//   ④ TC22：无受追踪文件改动时「对话 + 文件重置」禁用 + tooltip 逐字（D-06）
//   ⑤ TC30（补强）：运行中（mock hold）点「编辑」进入编辑态并提交 → 真实停稳（上游 hold 请求
//     被中止=aborted 早于 finish）→ 撤回（DB 旧 user 行替换为编辑文本）→ 重发（mock 收到携
//     编辑文本、不含旧文本的续跑流式帧）→ 新回合收口（R1-P1-01 真窗主链面）
//   ⑥ TC31（补强）：Write 工具回合（bypassPermissions 真实落盘）→ 「对话 + 文件重置」可用
//     （D-06③）→ 提交 → CLI rewindFiles 磁盘文件真实还原（改后→改前逐字比对，T5 真窗面）
// 工具用例走 bypassPermissions 权限档；Write 落盘仅写 ISO 隔离目录夹具（用后随 ISO_ROOT 删除）。
const P7_PROVIDER_ID = 'p7-e2e-loopback';
const P7_MODEL_ID = 'p7-e2e-model';
const P7_DRAFT_TEXT = 'P7-TC11 原草稿D0（取消编辑后应无损恢复）';
const P7_HOLD_TEXT = 'P7-HOLD-MARK 运行中将被编辑的消息';
const P7_HOLD_MARK_SENTINEL = 'P7-HOLD-MARK'; // 请求体 ASCII 标记（JSON 转义不敏感）
const P7_EDITED_TEXT = 'P7-EDITED-MARK 编辑提交后的重发文本';
const P7_WRITE_MARK = 'P7-WRITE-MARK 请写入检查点夹具文件';
const P7_WRITE_MARK_SENTINEL = 'P7-WRITE-MARK'; // 请求体 ASCII 标记（JSON 转义不敏感）
const P7_FILE_BEFORE = 'P7-RESET-BEFORE-CONTENT 第一版（回合前基线）';
const P7_FILE_AFTER = 'P7-RESET-AFTER-CONTENT 第二版（Write 工具改后）';
const P7_RESET_DIR = path.join(ISO_ROOT, 'p7-reset-fixture');
const P7_RESET_FILE = path.join(P7_RESET_DIR, 'sample.txt');
const P7_HOLD_MS = 90_000; // TC30 hold：覆盖「send → CLI 非流式前置调用 → hold 流式帧 → 运行中 → 点编辑 → 提交 → 停稳」窗口

function startP7MockAnthropic() {
  const requestBodies = [];
  // TC30 hold 态：首个携 P7-HOLD-MARK 的流式请求挂起；aborted=true = 客户端（CLI 进程被
  // killProcessAndWaitForEdit 停稳）在 finish 前主动断开——「停稳」真窗证据。
  let holdState = null;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      requestBodies.push({ url: String(req.url), body, at: Date.now() });
      if (String(req.url).includes('/count_tokens')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ input_tokens: 100 }));
        return;
      }
      if (!String(req.url).includes('/v1/messages') || !body.includes('"stream":true')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: 'msg_validate', type: 'message', role: 'assistant', model: P7_MODEL_ID, content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }));
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      const sseChunk = (obj) => res.write(`event: ${obj.type}\ndata: ${JSON.stringify(obj)}\n\n`);
      const finishText = () => {
        sseChunk({ type: 'message_start', message: { id: `msg_p7_${requestBodies.length}`, role: 'assistant', usage: { input_tokens: 8, output_tokens: 1 } } });
        sseChunk({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
        sseChunk({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: `P7 回复 #${requestBodies.length}（loopback mock）` } });
        sseChunk({ type: 'content_block_stop', index: 0 });
        sseChunk({ type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 6 } });
        sseChunk({ type: 'message_stop' });
        res.end();
      };
      // TC31 Write 工具回合：首个携 P7-WRITE-MARK 且尚无 tool_result 的流式请求 → 发 tool_use
      //（Write 落盘 P7_RESET_FILE，绝对路径，内容=P7_FILE_AFTER）；CLI 执行后携 tool_result 的
      // 续跑帧走 finishText 收口（回合终态）。
      if (body.includes(P7_WRITE_MARK_SENTINEL) && !body.includes('"tool_result"')) {
        sseChunk({ type: 'message_start', message: { id: `msg_p7_wu_${requestBodies.length}`, role: 'assistant', usage: { input_tokens: 10, output_tokens: 1 } } });
        sseChunk({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_p7_write_1', name: 'Write', input: {} } });
        sseChunk({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify({ file_path: P7_RESET_FILE, content: P7_FILE_AFTER }) } });
        sseChunk({ type: 'content_block_stop', index: 0 });
        sseChunk({ type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 20 } });
        sseChunk({ type: 'message_stop' });
        res.end();
        return;
      }
      // TC30 hold：首个携 P7-HOLD-MARK 的流式请求挂起（运行中窗口）；P7_HOLD_MS 兜底收口防泄漏；
      // res close 且未写完 = CLI 进程被「停稳」中止（killProcessAndWaitForEdit 证据）。
      if (body.includes(P7_HOLD_MARK_SENTINEL)) {
        if (!holdState || holdState.done) {
          holdState = { aborted: false, done: false };
          res.on('close', () => { if (!res.writableEnded && holdState && !holdState.done) { holdState.aborted = true; holdState.done = true; } });
          setTimeout(() => {
            if (holdState && !holdState.done) {
              holdState.done = true;
              try { finishText(); } catch { /* 客户端已断开 */ }
            }
          }, P7_HOLD_MS);
          return; // hold：不写任何字节
        }
      }
      finishText();
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      resolve({ server, port, requestBodies, holdStateRef: () => holdState });
    });
  });
}

function sseSpikeP7Profile(port) {
  const now = Date.now();
  return {
    id: P7_PROVIDER_ID,
    name: 'P7E2E-Loopback',
    note: 'P7 段专用 loopback Mock Anthropic（零真实计费；apiBaseUrl=127.0.0.1 mock 端口）',
    apiBaseUrl: `http://127.0.0.1:${port}`,
    models: [{ id: P7_MODEL_ID, name: P7_MODEL_ID, maxTokens: 0, source: 'manual', addedAt: now }],
    createdAt: now,
    updatedAt: now,
    encryptedApiKey: 'sk-p7-e2e-loopback-not-a-real-key',
    apiKeyEncoding: 'plain',
  };
}

let p7MockReady = null; // boot 前置启动（同 P5/P6：electron-store 启动即快照，必须 boot 前入库）
let p7Mock = null;

async function prepareP7MockAndSeed() {
  if (!p7MockReady) throw new PreconditionError('P7 mock 未在引导前置启动（main 流程断言失败）');
  p7Mock = p7MockReady;
  log(`P7 mock Anthropic 已就绪：127.0.0.1:${p7Mock.port}（零真实计费）`);
}

async function runP7(ws) {
  console.log('\n── P7 最后一条用户消息编辑重发与彻底撤回 ──');
  await prepareP7MockAndSeed();

  // 物化 loopback 会话 + 发两轮真实对话（每轮等终态收口——mock 立即收口零 hold）。
  // UI 提交路径（handleEditSubmit 的 ensureWorkspace 前置要求 activeSession.workingDir 非空）
  // ——物化后显式钉工作目录（ISO 隔离夹具），否则编辑提交被静默拦截（真窗运行实测锚定）。
  const mat = await storeDo(ws, 'session', `
    st.startTransientSession();
    await new Promise((r) => setTimeout(r, 300));
    await st.setActiveSessionProviderModel(${JSON.stringify(P7_PROVIDER_ID)}, ${JSON.stringify(P7_MODEL_ID)});
    const s = await st.materializeActiveTransient();
    if (s && !s.workingDir) {
      await st.setActiveSessionWorkingDir(${JSON.stringify(ISO_FIXTURE_DIR)});
    }
    const cur = st.activeSession;
    return s ? { id: s.id, p: s.providerOverride, m: s.modelOverride, wd: cur ? cur.workingDir : null } : null;
  `, 'P7 物化 loopback 会话');
  if (!mat?.id || mat.p !== P7_PROVIDER_ID) throw new PreconditionError(`P7 会话未钉 loopback 供应商：${JSON.stringify(mat)}`);
  if (!mat.wd) throw new PreconditionError(`P7 会话 workingDir 为空（编辑提交 ensureWorkspace 会拦截）：${JSON.stringify(mat)}`);
  const sid = mat.id;
  const sendAndWait = async (text, mark) => {
    const r = await evalExpr(ws, `window.claudeLink.sendMessage(${JSON.stringify(sid)}, { text: ${JSON.stringify(text)}, attachmentIds: [], clientMessageId: ${JSON.stringify(randomUUID())} }).then(() => 'sent', (e) => 'err:' + String(e.message || e).slice(0, 160))`);
    if (r !== 'sent') throw new Error(`${mark} 未受理：${r}`);
    await waitFor(`${mark} 回合收口`, async () => {
      return (await storeDo(ws, 'session', `return st.runningSessions.includes(${JSON.stringify(sid)}) ? 'no' : 'yes';`, '等收口')) === 'yes';
    }, 60_000, 500);
  };
  await sendAndWait('P7 第一轮（历史锚点，编辑入口必须排除我）', '第一轮');
  await sendAndWait('P7 第二轮（最后一条真实用户消息）', '第二轮');

  // ── 用例① P7-TC01：仅最后一条真实用户消息渲染「编辑」钮 ──
  await check('P7-TC01 仅最后一条真实用户消息渲染「编辑」钮：2 条用户消息恰 1 钮且挂在第二轮气泡', async () => {
    try {
      await waitFor('编辑钮出现（MessageList 反向扫描完成）', async () => {
        return evalExpr(ws, `document.querySelectorAll('[data-testid="message-edit-btn"]').length`);
      }, 20_000, 400);
    } catch (e) {
      // 诊断出口：转储消息数/当前会话/气泡数/按钮数，区分「消息未落库」与「渲染链断」。
      const diag = await evalExpr(ws, `Promise.all([
        window.claudeLink.getSessionMessages(${JSON.stringify(sid)}).then((m) => JSON.stringify(m.map((x) => x.role + ':' + (x.processKind ?? '')))),
      ]).then(async (r) => {
        const session = window.claudeLink.getSession(${JSON.stringify(sid)}).then((s) => s ? s.id.slice(0, 8) : 'null');
        return JSON.stringify({ dbRows: r[0], session: await session, bubbles: document.querySelectorAll('[data-testid="user-bubble-wrap"]').length, editBtns: document.querySelectorAll('[data-testid="message-edit-btn"]').length });
      })`).catch((ee) => 'diag-failed:' + String(ee).slice(0, 120));
      throw new Error(`编辑钮未出现（诊断 ${diag}）：${String(e.message).slice(0, 80)}`);
    }
    const info = await evalExpr(ws, `(() => {
      const btns = Array.from(document.querySelectorAll('[data-testid="message-edit-btn"]'));
      const wraps = Array.from(document.querySelectorAll('[data-testid="user-bubble-wrap"]'));
      const lastWrap = wraps[wraps.length - 1];
      return JSON.stringify({ count: btns.length, inLast: lastWrap ? lastWrap.contains(btns[0] ?? null) : false, users: wraps.length });
    })()`);
    const parsed = JSON.parse(info);
    if (parsed.count !== 1) throw new Error(`编辑钮数 ${parsed.count} ≠ 1（历史早期消息被误放开或入口缺失）`);
    if (!parsed.inLast) throw new Error('编辑钮未挂在最后一条用户气泡（TC01 归属面破坏）');
    if (parsed.users < 2) throw new Error(`用户气泡数 ${parsed.users} < 2（前置两轮对话未落库）`);
  });

  // ── 用例② P7-TC02：进入编辑态状态条 + 「正在下方编辑」占位 ──
  await check('P7-TC02 进入编辑态：状态条（正在编辑上一条消息 + 对话 + 文件重置 + 取消）+ 原气泡下方「✎ 正在下方编辑」占位', async () => {
    await evalExpr(ws, `(() => { document.querySelector('[data-testid="message-edit-btn"]').click(); return 'ok'; })()`);
    await waitFor('状态条渲染（正在编辑上一条消息）', async () => {
      return evalExpr(ws, `(() => { const b = document.querySelector('[data-testid="composer-edit-bar"]'); return b && b.textContent.includes('正在编辑上一条消息') ? 'yes' : null; })()`);
    }, 10_000, 300);
    await waitFor('「对话 + 文件重置」与「取消」按钮在位', async () => {
      return evalExpr(ws, `!!document.querySelector('[data-testid="edit-rewind-submit-btn"]') && !!document.querySelector('[data-testid="edit-cancel-btn"]') ? 'yes' : null`);
    }, 8_000, 300);
    await waitFor('原气泡下方「✎ 正在下方编辑」占位出现', async () => {
      return evalExpr(ws, `(() => { const h = document.querySelector('[data-testid="editing-below-hint"]'); return h && h.textContent.includes('正在下方编辑') ? 'yes' : null; })()`);
    }, 8_000, 300);
    // 输入框一帧回填原文本（TC03 回填面——直接读 textarea value）。
    await waitFor('输入框回填原消息文本', async () => {
      const filled = await evalExpr(ws, `(() => { const ta = document.querySelector('.chat-composer textarea'); return ta ? ta.value : ''; })()`);
      return filled.includes('P7 第二轮') ? 'yes' : null;
    }, 8_000, 300);
  });

  // ── 用例④ P7-TC22（D-06）：无受追踪文件改动时「对话 + 文件重置」禁用 + tooltip 逐字 ──
  await check('P7-TC22 无受追踪文件改动：「对话 + 文件重置」disabled + tooltip 逐字「本轮无受追踪的文件改动（不含 Bash 命令改动）」', async () => {
    const state = await evalExpr(ws, `(() => {
      const b = document.querySelector('[data-testid="edit-rewind-submit-btn"]');
      return JSON.stringify({ disabled: b ? b.disabled : null, tooltip: b ? (b.getAttribute('title') ?? '') : null });
    })()`);
    const parsed = JSON.parse(state);
    if (parsed.disabled !== true) throw new Error(`纯问答轮「对话 + 文件重置」未禁用（D-06 必红）：disabled=${parsed.disabled}`);
    if (parsed.tooltip !== '本轮无受追踪的文件改动（不含 Bash 命令改动）') {
      throw new Error(`tooltip 逐字漂移：${JSON.stringify(parsed.tooltip)}`);
    }
  });

  // ── 用例③ P7-TC11：取消编辑恢复原草稿（先置原草稿 D0 → 改文本 → 取消 → D0 无损恢复） ──
  await check('P7-TC11 取消编辑：编辑态改动文本后点「取消」→ 原草稿 D0 无损恢复、编辑态退出、消息零删除', async () => {
    // 进入编辑态前先置原草稿 D0（sessionId 键）。
    await storeDo(ws, 'chatDraft', `
      st.setText(${JSON.stringify(sid)}, ${JSON.stringify(P7_DRAFT_TEXT)});
      return st.getText(${JSON.stringify(sid)});
    `, '置原草稿D0');
    const beforeCount = await evalExpr(ws, `window.claudeLink.getSessionMessages(${JSON.stringify(sid)}).then((m) => m.length)`);
    // 已在编辑态（用例②）；改编辑态文本后点「取消」。
    await evalExpr(ws, `(() => { const ta = document.querySelector('.chat-composer textarea'); ta.focus(); return 'ok'; })()`);
    await cdpCall(ws, 'Input.insertText', { text: '（编辑态改动文本——取消后必须丢弃）' });
    await new Promise((r) => setTimeout(r, 400));
    await evalExpr(ws, `(() => { document.querySelector('[data-testid="edit-cancel-btn"]').click(); return 'ok'; })()`);
    await waitFor('编辑态退出（状态条消失）', async () => {
      return evalExpr(ws, `document.querySelector('[data-testid="composer-edit-bar"]') ? null : 'yes'`);
    }, 8_000, 300);
    // 原草稿 D0 无损恢复；编辑态改动文本被丢弃。
    const restored = await storeDo(ws, 'chatDraft', `return st.getText(${JSON.stringify(sid)}) ?? '';`, '读恢复后草稿');
    if (restored !== P7_DRAFT_TEXT) throw new Error(`取消后原草稿未恢复：${JSON.stringify(restored.slice(0, 60))}`);
    // 零消息删除（TC11 主链）。
    const afterCount = await evalExpr(ws, `window.claudeLink.getSessionMessages(${JSON.stringify(sid)}).then((m) => m.length)`);
    if (afterCount !== beforeCount) throw new Error(`取消编辑误删消息：${beforeCount} → ${afterCount}`);
    // 「正在下方编辑」占位随之消失。
    const hintGone = await evalExpr(ws, `document.querySelector('[data-testid="editing-below-hint"]') ? 'no' : 'yes'`);
    if (hintGone !== 'yes') throw new Error('取消后占位提示未消失');
  });

  // ── 用例⑤ P7-TC30（R1-P1-13/R1-P2-17 补强）：运行中进入编辑态并提交 → 停稳→撤回→重发 ──
  await check('P7-TC30 运行中编辑提交：上游 hold 请求被中止（真实停稳）+ DB 旧 user 行被撤换 + mock 收到携编辑文本且不含旧文本的重发帧 + 新回合收口', async () => {
    // 发携 hold 标记的消息 → mock hold → 运行中（与第一/二轮同会话——编辑目标即本条）。
    const sendResult = await evalExpr(ws, `window.claudeLink.sendMessage(${JSON.stringify(sid)}, { text: ${JSON.stringify(P7_HOLD_TEXT)}, attachmentIds: [], clientMessageId: ${JSON.stringify(randomUUID())} }).then(() => 'sent', (e) => 'err:' + String(e.message || e).slice(0, 160))`);
    if (sendResult !== 'sent') throw new Error(`hold 消息未受理：${sendResult}`);
    await waitFor('hold 消息进入运行态', async () => {
      return (await storeDo(ws, 'session', `return st.runningSessions.includes(${JSON.stringify(sid)}) ? 'yes' : 'no';`, '查 running')) === 'yes';
    }, 30_000, 400);
    // 前置：mock 已挂起 hold 流式帧（CLI 在流式主请求前有数量不定的非流式前置调用——
    // topic-analyzer/count_tokens 实测形态；hold 帧到齐再提交，停稳证据才有断言对象）。
    await waitFor('mock 已挂起 hold 流式帧（停稳证据前置）', async () => {
      const st = p7Mock.holdStateRef();
      return st && st.done === false ? 'yes' : null;
    }, 90_000, 500);
    // 运行中点「编辑」进入编辑态（R1-P1-01：运行中直接编辑合法）。
    await waitFor('运行中编辑钮在场（帧间隙重试）', async () => {
      return evalExpr(ws, `document.querySelector('[data-testid="message-edit-btn"]') ? 'yes' : null`);
    }, 10_000, 300);
    await evalExpr(ws, `(() => { document.querySelector('[data-testid="message-edit-btn"]').click(); return 'ok'; })()`);
    await waitFor('编辑态状态条在位', async () => {
      return evalExpr(ws, `document.querySelector('[data-testid="composer-edit-bar"]') ? 'yes' : null`);
    }, 8_000, 300);
    // 回填即原 hold 文本（TC03 回填面）；整体替换为编辑文本后点发送（route=edit_submit）。
    await setComposerText(ws, P7_EDITED_TEXT);
    await new Promise((r) => setTimeout(r, 300));
    await evalExpr(ws, `document.querySelector('[data-testid="chat-send-button"]')?.click(), true`);
    // 断言①停稳：CLI 进程被 killProcessAndWaitForEdit 停稳 → 上游 hold 请求在 finish 前被中止。
    try {
      await waitFor('上游 hold 请求被中止（停稳证据：close 早于 finish）', async () => {
        const st = p7Mock.holdStateRef();
        return st && st.aborted === true ? 'yes' : null;
      }, 20_000, 300);
    } catch (e) {
      const hits = p7Mock.requestBodies.map((r, i) => `#${i}:hold=${String(r.body).includes('P7-HOLD-MARK')} edit=${String(r.body).includes('P7-EDITED-MARK')} stream=${String(r.body).includes('"stream":true')}`).join(' ');
      throw new Error(`停稳证据缺失（holdState=${JSON.stringify(p7Mock.holdStateRef())}；mock 帧 [${hits}]）：${String(e.message).slice(0, 80)}`);
    }
    // 断言②撤回：DB 旧 hold 文本零行、编辑文本恰 1 条 user 行。
    await waitFor('DB 撤回生效（旧文本零行 + 编辑文本恰 1 行）', async () => {
      const r = await evalExpr(ws, `window.claudeLink.getSessionMessages(${JSON.stringify(sid)}).then((m) => JSON.stringify({
        old: m.filter((x) => (x.content || '').includes(${JSON.stringify(P7_HOLD_TEXT)})).length,
        edited: m.filter((x) => x.role === 'user' && (x.content || '').includes(${JSON.stringify(P7_EDITED_TEXT)})).length,
      }))`);
      const p = JSON.parse(r);
      return p.old === 0 && p.edited === 1 ? 'yes' : null;
    }, 20_000, 300);
    // 断言③重发：mock 收到携编辑文本的续跑流式帧，且帧内绝不含被撤回的旧文本（CLI 截断生效）。
    const resendHits = await waitFor('mock 收到重发帧（携编辑文本、不含旧文本）', async () => {
      const hits = p7Mock.requestBodies.filter((r) => String(r.body).includes('"stream":true') && String(r.body).includes('P7-EDITED-MARK'));
      if (hits.length === 0) return null;
      return hits;
    }, 30_000, 400);
    // 硬断言（waitFor 外）：重发帧绝不含被撤回的旧文本（CLI 截断生效）——泄漏即测试红。
    const leak = resendHits.filter((r) => String(r.body).includes('P7-HOLD-MARK'));
    assert.strictEqual(leak.length, 0, `重发帧泄漏被撤回旧文本（P7-HOLD-MARK 命中 ${leak.length} 帧，CLI 截断失效）`);
    // 新回合收口 + 编辑态退出。
    await waitFor('编辑重发回合收口（sending 释放）', async () => {
      return (await storeDo(ws, 'session', `return st.runningSessions.includes(${JSON.stringify(sid)}) ? 'no' : 'yes';`, '等收口')) === 'yes';
    }, 60_000, 500);
    await waitFor('编辑态退出（状态条消失）', async () => {
      return evalExpr(ws, `document.querySelector('[data-testid="composer-edit-bar"]') ? null : 'yes'`);
    }, 8_000, 300);
  });

  // ── 用例⑥ P7-TC31（R1-P2-17 补强）：Write 工具回合后「对话 + 文件重置」磁盘真实还原 ──
  await check('P7-TC31 文件重置：Write 回合真实落盘（bypassPermissions）→「对话 + 文件重置」可用（D-06③）→ 提交后 CLI rewindFiles 磁盘逐字还原 + 撤回重发链', async () => {
    // ① 磁盘夹具（ISO 隔离目录内，随 ISO_ROOT 删除；先置回合前基线内容）。
    mkdirSync(P7_RESET_DIR, { recursive: true });
    writeFileSync(P7_RESET_FILE, P7_FILE_BEFORE, 'utf8');
    // ② 新 loopback 会话 + 会话级 bypassPermissions（Write 工具真实执行的前提）。
    const mat2 = await storeDo(ws, 'session', `
      st.startTransientSession();
      await new Promise((r) => setTimeout(r, 300));
      await st.setActiveSessionProviderModel(${JSON.stringify(P7_PROVIDER_ID)}, ${JSON.stringify(P7_MODEL_ID)});
      await st.setActiveSessionPermissionMode('bypassPermissions');
      const s = await st.materializeActiveTransient();
      if (s && !s.workingDir) {
        await st.setActiveSessionWorkingDir(${JSON.stringify(ISO_FIXTURE_DIR)});
      }
      const cur = st.activeSession;
      return s ? { id: s.id, pm: s.permissionMode, wd: cur ? cur.workingDir : null } : null;
    `, 'TC31 物化 bypassPermissions 会话');
    if (!mat2?.id) throw new Error(`TC31 会话物化失败：${JSON.stringify(mat2)}`);
    if (mat2.pm !== 'bypassPermissions') throw new Error(`会话权限档漂移：${mat2.pm} ≠ bypassPermissions`);
    if (!mat2.wd) throw new Error(`TC31 会话 workingDir 为空（rewind 提交 ensureWorkspace 会拦截）：${JSON.stringify(mat2)}`);
    const sid2 = mat2.id;
    // ③ 发 Write 指令消息 → mock 发 tool_use（Write 落盘 AFTER）→ CLI 执行 → tool_result → 文本收口。
    const sendResult = await evalExpr(ws, `window.claudeLink.sendMessage(${JSON.stringify(sid2)}, { text: ${JSON.stringify(P7_WRITE_MARK + ' ' + P7_RESET_FILE)}, attachmentIds: [], clientMessageId: ${JSON.stringify(randomUUID())} }).then(() => 'sent', (e) => 'err:' + String(e.message || e).slice(0, 160))`);
    if (sendResult !== 'sent') throw new Error(`Write 指令消息未受理：${sendResult}`);
    await waitFor('Write 工具回合收口', async () => {
      return (await storeDo(ws, 'session', `return st.runningSessions.includes(${JSON.stringify(sid2)}) ? 'no' : 'yes';`, '等收口')) === 'yes';
    }, 90_000, 500);
    // 断言①：Write 真实落盘（磁盘 = 改后内容逐字）。
    const afterDisk = readFileSync(P7_RESET_FILE, 'utf8');
    if (afterDisk !== P7_FILE_AFTER) throw new Error(`Write 落盘失真：${JSON.stringify(afterDisk.slice(0, 60))} ≠ 改后内容`);
    // 断言②：DB 该回合携带检查点锚点（P0 同源：user 行 sdk_message_uuid 非空——rewind 目标）。
    const anchor = await evalExpr(ws, `window.claudeLink.getSessionMessages(${JSON.stringify(sid2)}).then((m) => JSON.stringify(m.filter((x) => x.role === 'user' && (x.content || '').includes('P7-WRITE-MARK')).map((x) => !!x.sdkMessageUuid)))`);
    const anchors = JSON.parse(anchor);
    if (anchors.length !== 1 || anchors[0] !== true) throw new Error(`Write 回合 user 行锚点失真：${anchor.slice(0, 100)}`);
    // ④ 点「编辑」→ D-06③：「对话 + 文件重置」可用（turn-diff 摘要在场 + 锚点在位）。
    await waitFor('编辑钮在场', async () => {
      return evalExpr(ws, `document.querySelector('[data-testid="message-edit-btn"]') ? 'yes' : null`);
    }, 15_000, 300);
    await evalExpr(ws, `(() => { document.querySelector('[data-testid="message-edit-btn"]').click(); return 'ok'; })()`);
    const rewindState = await waitFor('「对话 + 文件重置」可用（D-06③ 有受追踪改动 + 有锚点）', async () => {
      const s = await evalExpr(ws, `(() => { const b = document.querySelector('[data-testid="edit-rewind-submit-btn"]'); if (!b) return null; return JSON.stringify({ disabled: b.disabled, tooltip: b.getAttribute('title') ?? '' }); })()`);
      if (!s) return null;
      const p = JSON.parse(s);
      return p.disabled === false ? s : null;
    }, 20_000, 400);
    const rewindParsed = JSON.parse(rewindState);
    if (rewindParsed.tooltip !== '回滚本轮 Write/Edit/NotebookEdit 文件改动、重置对话并重发（不含 Bash 命令改动）') {
      throw new Error(`D-06③ tooltip 漂移：${JSON.stringify(rewindParsed.tooltip)}`);
    }
    // ⑤ 改文本 → 点「对话 + 文件重置」→ rewindFiles 还原 + fork + 重发。
    await setComposerText(ws, P7_EDITED_TEXT);
    await new Promise((r) => setTimeout(r, 300));
    await evalExpr(ws, `(() => { document.querySelector('[data-testid="edit-rewind-submit-btn"]').click(); return 'ok'; })()`);
    // 断言③：磁盘文件真实还原（rewindFiles：改后 → 改前逐字——T5 真窗主断言）。
    await waitFor('磁盘文件真实还原（改后→改前逐字）', async () => {
      try {
        return readFileSync(P7_RESET_FILE, 'utf8') === P7_FILE_BEFORE ? 'yes' : null;
      } catch { return null; }
    }, 30_000, 500);
    // 断言④：撤回重发链收口（新回合终态 + DB 编辑文本恰 1 条 + 旧 Write 指令文本零行）。
    await waitFor('rewind 重发回合收口', async () => {
      return (await storeDo(ws, 'session', `return st.runningSessions.includes(${JSON.stringify(sid2)}) ? 'no' : 'yes';`, '等收口')) === 'yes';
    }, 60_000, 500);
    const dbState = await evalExpr(ws, `window.claudeLink.getSessionMessages(${JSON.stringify(sid2)}).then((m) => JSON.stringify({
      oldWrite: m.filter((x) => (x.content || '').includes('P7-WRITE-MARK')).length,
      edited: m.filter((x) => x.role === 'user' && (x.content || '').includes(${JSON.stringify(P7_EDITED_TEXT)})).length,
    }))`);
    const dbp = JSON.parse(dbState);
    if (dbp.oldWrite !== 0 || dbp.edited !== 1) throw new Error(`rewind 后 DB 撤换失真：${dbState.slice(0, 100)}`);
    // 收尾：切回主会话（后续无用例，防悬空态）。
    await storeDo(ws, 'session', `
      const back = st.sessions.find((s) => s.id === ${JSON.stringify(sid)});
      if (back) await st.switchSession(JSON.parse(JSON.stringify(back)));
      return 'ok';
    `, 'TC31 切回主会话');
  });

  if (p7Mock) {
    try { p7Mock.server.close(); } catch { /* 尽力而为 */ }
    log('P7 mock Anthropic 已关闭');
  }
}

async function runP6(ws) {
  console.log('\n── P6 手动打断优雅增强与半截思考摘要桥接 ──');
  await prepareP6MockAndSeed();

  // ── 链路① TC02/TC03 主链：思考期打断 → 半截思考落库 + 胶囊渲染与预览 ──
  await check('P6-TC02/TC03 思考期 Esc 打断：半截思考落库（thinking:interrupted）+ 输入框上方胶囊渲染 + 点击展开预览（尾部标记）', async () => {
    // 用 loopback 供应商建会话（网页端驱动——TC15 双端同源主链）。
    const mat = await storeDo(ws, 'session', `
      st.startTransientSession();
      await new Promise((r) => setTimeout(r, 300));
      await st.setActiveSessionProviderModel(${JSON.stringify(P6_PROVIDER_ID)}, ${JSON.stringify(P6_MODEL_ID)});
      const s = await st.materializeActiveTransient();
      return s ? { id: s.id, p: s.providerOverride, m: s.modelOverride } : null;
    `, 'P6 物化 loopback 会话');
    if (!mat?.id || mat.p !== P6_PROVIDER_ID) throw new Error(`会话供应商未钉 loopback：${JSON.stringify(mat)}`);
    // 发主发言（Req#1 thinking 流被 mock hold 住 → 流式思考中）。
    const sendResult = await evalExpr(ws, `window.claudeLink.sendMessage(${JSON.stringify(mat.id)}, { text: 'P6 主发言（思考期将被打断）', attachmentIds: [], clientMessageId: ${JSON.stringify(randomUUID())} }).then(() => 'sent', (e) => 'err:' + String(e.message || e).slice(0, 200))`);
    if (sendResult !== 'sent') throw new Error(`主发言 CHAT_SEND 未受理：${sendResult}`);
    // 等 mock 收到流式主发言（thinking hold 在途）。
    await waitFor('mock 收到主发言流式请求（Req#1 命中 loopback）', async () => {
      return p6Mock.requestBodies.some((r) => String(r.body).includes('"stream":true')) ? 'yes' : null;
    }, 20_000, 400);
    // 等主进程真实 running（turn_started 驱动）。
    await waitFor('主回合进入运行态（turn_started 事件驱动 sending）', async () => {
      return (await storeDo(ws, 'session', `return st.runningSessions.includes(${JSON.stringify(mat.id)}) ? 'yes' : 'no';`, '查 running')) === 'yes';
    }, 30_000, 400);
    // 等渲染层思考流就位（streamingThinking 非空——思考增量已到达渲染层）。
    await waitFor('渲染层流式思考就位（streamingThinking 非空）', async () => {
      return (await storeDo(ws, 'session', `return (st.streamingThinking || '').includes(${JSON.stringify('P6-THINKING-TAIL-MARK')}) ? 'yes' : 'no';`, '查思考流')) === 'yes';
    }, 20_000, 400);
    // 思考期 Esc 打断（onGlobalKeydown → abort → CHAT_ABORT → killProcess('user') 优雅窗 4500ms）。
    await pressEscape(ws);
    // 等运行态收口（优雅窗内半截思考捕获落库 + 摘要登记 + turn_ended）。
    await waitFor('中断后回合收口（sending 释放）', async () => {
      return (await storeDo(ws, 'session', `return st.runningSessions.includes(${JSON.stringify(mat.id)}) ? 'no' : 'yes';`, '等收口')) === 'yes';
    }, 60_000, 500);
    // 断言①：半截思考落库（DB 权威——切会话/刷新后仍可见的 TC02 主链面）。
    await waitFor('半截思考落库 thinking:interrupted（含尾部标记）', async () => {
      const rows = await evalExpr(ws, `window.claudeLink.getSessionMessages(${JSON.stringify(mat.id)}).then((msgs) => JSON.stringify(msgs.filter((m) => m.role === 'assistant' && m.processKind === 'thinking:interrupted').map((m) => m.content.slice(-60))))`);
      return rows.includes('P6-THINKING-TAIL-MARK') ? 'yes' : null;
    }, 30_000, 500);
    // 断言①-B（R1-P1-13/R1-P2-17 补强）：该回合 eventType==='thinking' 消息 DB 严格 === 1
    // 且 processKind === 'thinking:interrupted'（重复落库/丢 processKind 必红——不只「存在」）。
    const thinkRows = JSON.parse(await evalExpr(ws, `window.claudeLink.getSessionMessages(${JSON.stringify(mat.id)}).then((msgs) => JSON.stringify(msgs.filter((m) => m.role === 'assistant' && m.eventType === 'thinking').map((m) => ({ pk: m.processKind ?? null, tail: (m.content ?? '').slice(-40) }))))`));
    if (!Array.isArray(thinkRows) || thinkRows.length !== 1) {
      throw new Error(`该回合 eventType=thinking 消息数 ${Array.isArray(thinkRows) ? thinkRows.length : typeof thinkRows} ≠ 1（重复落库或丢失——TC02 主链硬约束）`);
    }
    if (thinkRows[0].pk !== 'thinking:interrupted') {
      throw new Error(`thinking 行 processKind 漂移：${JSON.stringify(thinkRows[0].pk)} ≠ "thinking:interrupted"`);
    }
    if (!thinkRows[0].tail.includes('P6-THINKING-TAIL-MARK')) {
      throw new Error(`thinking 行尾部标记缺失：${JSON.stringify(thinkRows[0].tail)}`);
    }
    // 断言①-C（同补强）：DOM 同步面——已落库思考行在过程组折叠内渲染（回合终态后默认收起），
    // 真实用户动作展开本回合过程组后断言：含尾部标记的过程组面板恰 1 个 + 「（已中断）」标识
    // 恰 1 个（渲染层重复渲染/漏渲染必红；重载面见 TC15）。
    // 折叠形态两态兼容：内容 ≥MIN_FOLD(3) 条时折起（需点开 .process-fold__summary）；<3 条时
    // 折叠头不渲染、面板恒开（open=… || !foldable）。两态都收敛到「面板含尾部标记」断言。
    await waitFor('本回合过程组在场（fold/panel 渲染链通）', async () => {
      return evalExpr(ws, `(document.querySelector('.process-fold__summary') || document.querySelector('.process-fold__panel')) ? 'yes' : null`);
    }, 15_000, 300);
    await evalExpr(ws, `(() => { const s = document.querySelector('.process-fold__summary'); if (s && s.getAttribute('aria-expanded') !== 'true') s.click(); return 'ok'; })()`);
    await waitFor('DOM 含尾部标记的过程组面板恰 1', async () => {
      const n = await evalExpr(ws, `Array.from(document.querySelectorAll('.process-fold__panel')).filter((p) => (p.textContent || '').includes('P6-THINKING-TAIL-MARK')).length`);
      return n === 1 ? 'yes' : null;
    }, 8_000, 300);
    await waitFor('DOM「（已中断）」标识恰 1', async () => {
      const n = await evalExpr(ws, `document.querySelectorAll('.think-row__interrupted').length`);
      return n === 1 ? 'yes' : null;
    }, 8_000, 300);
    // 断言②：胶囊渲染（.chat-composer 外部紧上方；主进程 thinking_bridge_changed 广播驱动）。
    await waitFor('胶囊渲染（thinking-bridge-pill）', async () => {
      return evalExpr(ws, `document.querySelector('[data-testid="thinking-bridge-pill"]') ? 'yes' : null`);
    }, 20_000, 400);
    // 断言③：胶囊文案。（帧间隙重试同 TC09 形态——rerun4 实证文案空串同源竞态）
    await waitFor('胶囊文案在位（帧间隙重试）', async () => {
      const t = await evalExpr(ws, `document.querySelector('[data-testid="thinking-bridge-pill"]')?.textContent ?? ''`);
      return t.includes('将附带刚才被打断的思考摘要') ? 'ok' : null;
    }, 8_000, 150);
    // 断言④：点击展开预览摘要片段（尾部标记可见——D-05② 保尾语义真窗面）。main 按钮同帧间隙重试（同 TC09 close 形态）。
    await waitFor('胶囊 main 按钮可点（帧间隙重试）', async () => {
      return evalExpr(ws, `(() => { const m = document.querySelector('[data-testid="thinking-bridge-pill"] .thinking-bridge-pill__main'); if (!m) return null; m.click(); return 'ok'; })()`);
    }, 8_000, 150);;
    await waitFor('胶囊展开预览含尾部最新推理标记', async () => {
      return evalExpr(ws, `(document.querySelector('[data-testid="thinking-bridge-pill"] .thinking-bridge-pill__preview')?.textContent ?? '').includes('P6-THINKING-TAIL-MARK') ? 'yes' : null`);
    }, 8_000, 300);
    // 收起展开态（后续用例干净态）。
    await evalExpr(ws, `(() => { const m = document.querySelector('[data-testid="thinking-bridge-pill"] .thinking-bridge-pill__main'); if (m) m.click(); return 'ok'; })()`);
    return { sessionId: mat.id };
  }).then((r) => { runP6._lastSession = r?.sessionId ?? null; });

  // ── 链路② TC05 主链：下条消息发送成功后胶囊一次性消费消失 ──
  // 注：mock 载荷级断言（TC04 面——参考块进 LLM 载荷、零伪造协议块）由契约卷
  // tdd-graceful-abort-thinking-bridge-verify.ts 27 项承载（prepend 纯函数直测 + CHAT_SEND
  // 结构钉 + 零签名块字面禁绝）；本真窗段聚焦消费时序面——resume 场景下 CLI 新进程对中断后
  // transcript 的续跑稳定性不属本点断言面（CLI 外部行为）。
  await check('P6-TC05 下条消息发送成功：受理成功 + 胶囊一次性消费消失（主进程权威清态）+ 用户气泡干净原文', async () => {
    const sid = runP6._lastSession;
    if (!sid) throw new Error('链路① 会话未留痕（前置断言失败）');
    // 前置：胶囊在位。
    if (!(await evalExpr(ws, `!!document.querySelector('[data-testid="thinking-bridge-pill"]')`))) {
      throw new Error('发送前胶囊不在位（链路①态丢失）');
    }
    // 发下一条普通消息（P6-SEND-MARK）——受理成功后主进程 clear + broadcast（桥接一次性消费）。
    // 受理失败（中断收口竞态下占坑未释放等）做有界重试：TC05 主链关注「受理成功后消费」，
    // CLI 续跑稳定性不是本断言面（受理成功即触发 clear 链）。
    const sendDeadline = Date.now() + 30_000;
    let sendResult = '';
    for (;;) {
      sendResult = await evalExpr(ws, `window.claudeLink.sendMessage(${JSON.stringify(sid)}, { text: ${JSON.stringify(P6_SEND_MARK + ' 收尾确认')}, attachmentIds: [], clientMessageId: ${JSON.stringify(randomUUID())} }).then(() => 'sent', (e) => 'err:' + String(e.message || e).slice(0, 160))`);
      if (sendResult === 'sent') break;
      if (!sendResult.includes('当前回合仍在执行') || Date.now() > sendDeadline) {
        throw new Error(`下条消息未受理（前置链路断）：${sendResult}`);
      }
      // 占坑未释放（CLI resume 收口滞留）→ 主动中止兜底再试（对齐用户真实操作语义）。
      await evalExpr(ws, `window.claudeLink.abortChat(${JSON.stringify(sid)}).then(() => 'ok', () => 'err')`);
      await new Promise((r) => setTimeout(r, 1200));
    }
    // 断言①：胶囊消失（一次性消费——bridge=null 广播驱动）。
    await waitFor('发送成功后胶囊消失（一次性消费）', async () => {
      return evalExpr(ws, `document.querySelector('[data-testid="thinking-bridge-pill"]') ? null : 'yes'`);
    }, 15_000, 300);
    // 断言②：store 桥接态已清（渲染层镜像与主进程权威一致）。
    await waitFor('store thinkingBridgeBySession 已清', async () => {
      return (await storeDo(ws, 'session', `return !st.thinkingBridgeBySession[${JSON.stringify(sid)}] ? 'yes' : 'no';`, '查桥接态')) === 'yes';
    }, 10_000, 300);
    // 断言③：用户气泡干净原文（TC06——DB content 不含包装标签）。
    const userRows = await evalExpr(ws, `window.claudeLink.getSessionMessages(${JSON.stringify(sid)}).then((msgs) => JSON.stringify(msgs.filter((m) => m.role === 'user' && m.content.includes(${JSON.stringify(P6_SEND_MARK)})).map((m) => m.content)))`);
    if (userRows.includes('<interrupted_thinking_summary>')) throw new Error(`用户气泡混入包装标签（TC06 必红）：${userRows.slice(0, 160)}`);
    if (userRows === '[]') throw new Error('P6-SEND-MARK 用户行未落库（受理链断）');
  });

  // ── 链路③ TC09/TC15 主链：第二个新会话重新打断产生胶囊后点 [×] 双端同步消失 ──
  // 会话切换设计说明：链路②受理的续跑回合在 CLI resume 中断后 transcript（thinking 块被撕成
  // 残缺形态）时 CLI 自身 exit 1（计划 §4-P6.1 优雅窗注释引述的已知机制链——CLI 外部行为，
  // 非本点断言面），同会话第二轮流式思考无法重建。改用干净新会话重演链路①形态：新会话
  // transcript 干净、CLI 正常流出 thinking；同时叠加验证 D-05 sessionId 隔离（会话 B 的点 ×
  // 绝不触碰会话 A 状态——会话 A 摘要已在链路②一次性消费，双清口互不相干）。
  await check('P6-TC09/TC15 点 [×]：主进程摘要清除 + 广播 bridge=null 双端消失 + 刷新不复活（新会话 B 重演；sessionId 隔离叠加面）', async () => {
    // 新会话 B（loopback 供应商物化）。
    const mat = await storeDo(ws, 'session', `
      st.startTransientSession();
      await new Promise((r) => setTimeout(r, 300));
      await st.setActiveSessionProviderModel(${JSON.stringify(P6_PROVIDER_ID)}, ${JSON.stringify(P6_MODEL_ID)});
      const s = await st.materializeActiveTransient();
      return s ? { id: s.id } : null;
    `, 'TC09 新会话 B 物化');
    const sid = mat.id;
    // 发主发言 → 思考流 hold → Esc 打断 → 胶囊出现（同链路①全链）。
    const sendResult = await evalExpr(ws, `window.claudeLink.sendMessage(${JSON.stringify(sid)}, { text: 'P6 会话B主发言（打断后点×）', attachmentIds: [], clientMessageId: ${JSON.stringify(randomUUID())} }).then(() => 'sent', (e) => 'err:' + String(e.message || e).slice(0, 200))`);
    if (sendResult !== 'sent') throw new Error(`会话B主发言未受理：${sendResult}`);
    await waitFor('会话B流式思考就位（渲染层 thinking 流含尾部标记）', async () => {
      return (await storeDo(ws, 'session', `return (st.streamingThinking || '').includes(${JSON.stringify('P6-THINKING-TAIL-MARK')}) ? 'yes' : 'no';`, '查思考流B')) === 'yes';
    }, 60_000, 400);
    await pressEscape(ws);
    await waitFor('会话B胶囊出现（打断登记摘要）', async () => {
      return evalExpr(ws, `document.querySelector('[data-testid="thinking-bridge-pill"]') ? 'yes' : null`);
    }, 60_000, 500);
    // 前置守卫（D-05 隔离叠加面）：会话 A 的桥接态必须保持已清（链路②一次性消费后不得复活）。
    const staleA = (await storeDo(ws, 'session', `return st.thinkingBridgeBySession[${JSON.stringify(runP6._lastSession)}] ? 'dirty' : 'clean';`, '查会话A桥接态'));
    if (staleA !== 'clean') throw new Error('会话A桥接态复活（一次性消费被破坏或跨会话串写）');
    // 点 [×]（dismissInterruptedThinkingBridge → 主进程 clear + broadcast bridge=null）。
    // 帧时序鲁棒化（round-001 复跑取证：close 查询与胶囊挂载帧存在毫秒级窗口竞态——诊断实测
    // 「close null → 诊断 pill:true」同帧序列；重试窗口只覆盖渲染帧间隙，断言口径不变）。
    await waitFor('胶囊 close 按钮在场（帧间隙重试）', async () => {
      return evalExpr(ws, `(() => { const b = document.querySelector('[data-testid="thinking-bridge-pill"] .thinking-bridge-pill__close'); if (!b) return null; b.click(); return 'ok'; })()`);
    }, 8_000, 150);
    await waitFor('点×后胶囊消失（本端）', async () => {
      return evalExpr(ws, `document.querySelector('[data-testid="thinking-bridge-pill"]') ? null : 'yes'`);
    }, 15_000, 300);
    await waitFor('点×后 store 桥接态清除', async () => {
      return (await storeDo(ws, 'session', `return !st.thinkingBridgeBySession[${JSON.stringify(sid)}] ? 'yes' : 'no';`, '查桥接态B')) === 'yes';
    }, 10_000, 300);
    // 双端同步面（TC15）：主进程权威已清——页面重载后胶囊不复活（刷新不复活 = 主进程持有广播的
    // 双端一致判据；重载走 getRuntimeSnapshot 快照恢复，null 即不渲染）。
    await evalExpr(ws, `location.reload(); 'reloading'`).catch(() => {});
    await waitFor('页面重载后桥就绪', async () => evalExpr(ws,
      `(() => { const app = document.querySelector('#app'); return !!(app && app.childElementCount > 0) && !!window.claudeLink; })()`), 30_000, 500);
    await new Promise((r) => setTimeout(r, 1200));
    const pillAfterReload = await evalExpr(ws, `document.querySelector('[data-testid="thinking-bridge-pill"]') ? 'yes' : 'no'`);
    if (pillAfterReload !== 'no') throw new Error('刷新后胶囊复活（主进程状态未清/渲染层镜像复活——TC15 回归）');
    // 收尾：中止会话 B 可能仍在途的回合（mock hold 60s 兜底），不留挂起回合。
    await evalExpr(ws, `window.claudeLink.abortChat(${JSON.stringify(sid)}).then(() => 'ok', () => 'err')`).catch(() => {});
  });

  if (p6Mock) {
    try { p6Mock.server.close(); } catch { /* 尽力而为 */ }
    log('P6 mock Anthropic 已关闭');
  }
}


// ══ P8 段：后台任务与子 Agent 独立长按 1 秒中断（真窗 3 用例组） ═══════════════
// 覆盖（计划 §4-P8.4 E2E 门禁行真窗最小集；2026-12-03 实测校准——CLI 2.1.280 Windows 下经
// Agent 工具复现真实 task_started 时 CLI 侧以 ~2s 间隔持续派生新子任务（停止响应不可观测，
// 五连跑实证），本段改用 cdp-ui-polish-8items U2 既有先例：运行中任务卡经 pinia 播种渲染
// 真窗 TaskStopHoldButton，长按链走【真实】handleStopTask → 真实 CHAT_STOP_TASK IPC →
// 主进程 stopRunningTask 状态机 → 结构化返回 → 渲染层恢复；零连坐/幂等/超时状态机由
// 契约卷 tdd-task-subagent-hold-stop-verify.ts 48 断言钉死）：
//   ① TC01+TC07 合并长按链（R1-P1-13 补强后口径）：真实拦截/记录 stopRunningTask IPC 调用
//     （window.claudeLink 包装记录器）——850ms 松手调用次数 === 0（按钮不复位为禁用、卡保持
//     运行中；999ms 精确边界由契约卷假时钟直测覆盖）→ 1100ms 满按调用次数 === 1 且参数为
//     (sessionId, taskId)；长按 500ms 时刻 hint 气泡 getBoundingClientRect 宽高非零且完整在
//     视口内未被裁切（R1-P2-08 真窗面）→ 主进程返回 no_active_session 结构化失败（播种
//     taskId 不在主进程活跃集；旧注释谎称 alreadyEnded 已纠正）→ 渲染层自动解禁恢复可重试
//   ② TC02 门控侧（R1-P2-17 补强）：播种有/无匹配 taskId 子 Agent 分组各 1 组，headRows >= 1
//     硬断言 + 匹配组按钮携真实 taskId + 未匹配组隐藏按钮（零 toolUseId 冒传）
//   ③ TC12 结构化返回通道：无活进程会话直调 stopRunningTask 返 no_active_session（零未捕获异常）
const P8_PROVIDER_ID = 'p8-e2e-loopback';
const P8_MODEL_ID = 'p8-e2e-model';

// CDP 指针长按：按下 → holdMs → （release=true 时）抬起。坐标经 getBoundingClientRect 实取。
// midExpr（可选，R1-P2-08 真窗面）：按下满 500ms 时刻求值的表达式（返回 JSON 字符串），
// 用于在按住态中途核对充能 hint 气泡可见性；其余时段行为与原版逐字段一致。
async function holdPointer(ws, selector, holdMs, release, midExpr = null) {
  const box = await evalExpr(ws, `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return JSON.stringify({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
  })()`);
  if (!box) throw new Error(`长按目标不在场：${selector}`);
  const { x, y } = JSON.parse(box);
  await cdpCall(ws, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await cdpCall(ws, 'Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
  let mid = null;
  if (midExpr) {
    await sleep(Math.min(500, holdMs));
    mid = await evalExpr(ws, midExpr);
    await sleep(Math.max(0, holdMs - 500));
  } else {
    await sleep(holdMs);
  }
  if (release) {
    await cdpCall(ws, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
  }
  return mid;
}

async function runP8(ws) {
  console.log('\n── P8 后台任务与子 Agent 独立长按 1 秒中断 ──');

  // 物化持久会话（运行中卡播种渲染 TaskQueuePanel 需要持久会话在列表中）。
  const mat = await storeDo(ws, 'session', `
    st.startTransientSession();
    await new Promise((r) => setTimeout(r, 300));
    await st.setActiveSessionProviderModel(${JSON.stringify(P8_PROVIDER_ID)}, ${JSON.stringify(P8_MODEL_ID)});
    const s = await st.materializeActiveTransient();
    return s ? { id: s.id, p: s.providerOverride } : null;
  `, 'P8 物化会话');
  if (!mat?.id) throw new PreconditionError(`P8 会话物化失败：${JSON.stringify(mat)}`);
  const sid = mat.id;

  // ── 用例① P8-TC01+TC07 合并长按链（真实 UI → IPC 拦截计数 → 主进程状态机 → 结构化返回 → UI 恢复）──
  await check('P8-TC01/TC07 长按链（R1-P1-13 补强）：真实拦截 stopRunningTask IPC——850ms 松手调用次数 === 0 + 500ms hint 气泡可见未裁切 + 1100ms 满按调用次数 === 1 且参数 (sessionId, taskId)', async () => {
    // R1-P1-13 补强：先装真实 IPC 拦截记录器（包装 window.claudeLink.stopRunningTask——
    // TaskStopHoldButton handleStopTask 的真实通道），零调用/参数冒传从此无法恒绿。
    await evalExpr(ws, `(() => {
      if (!window.__p8StopCalls) {
        window.__p8StopCalls = [];
        const orig = window.claudeLink.stopRunningTask.bind(window.claudeLink);
        window.claudeLink.stopRunningTask = (callSid, callTaskId) => {
          window.__p8StopCalls.push({ sid: callSid, taskId: callTaskId, at: Date.now() });
          return orig(callSid, callTaskId);
        };
      }
      return 'ok';
    })()`);
    // 播种 1 条运行中后台任务卡（无 status = 运行中；对齐 cdp-ui-polish U2 seedRunning 先例）。
    await storeDo(ws, 'session', `
      st.backgroundTasks[${JSON.stringify(sid)}] = {
        ...(st.backgroundTasks[${JSON.stringify(sid)}] ?? {}),
        'p8-e2e-task-1': { taskId: 'p8-e2e-task-1', toolUseId: 'toolu_p8_e2e_1', description: 'P8 E2E 播种任务', taskType: 'local_agent', startedAt: Date.now(), progressHistory: [] }
      };
      return 'ok';
    `, 'P8 播种运行中任务卡');
    await waitFor('停止按钮出现（运行中卡渲染 TaskStopHoldButton）', async () => {
      return evalExpr(ws, `document.querySelector('[data-testid="task-stop-hold-btn"]') ? 'yes' : null`);
    }, 10_000, 250);

    // 850ms 松手（<1000ms）：不得发出停止请求。长按中途（500ms）先核对 hint 气泡
    //（R1-P2-08 真窗面：宽高非零 + 完整落在视口内未被裁切），随后松手断言 IPC 零调用。
    const mid = JSON.parse(await holdPointer(ws, '[data-testid="task-stop-hold-btn"]', 850, true, `(() => {
      const h = document.querySelector('.task-stop-hold-btn__hint');
      if (!h) return JSON.stringify({ present: false });
      const r = h.getBoundingClientRect();
      return JSON.stringify({ present: true, w: r.width, h: r.height, left: r.left, top: r.top, right: r.right, bottom: r.bottom, vw: window.innerWidth, vh: window.innerHeight });
    })()`));
    if (mid.present !== true) throw new Error('长按 500ms 时 hint 气泡未渲染（充能提示缺失）');
    if (!(mid.w > 0 && mid.h > 0)) throw new Error(`长按 500ms hint 气泡零尺寸：${mid.w}x${mid.h}`);
    if (mid.left < 0 || mid.top < 0 || mid.right > mid.vw || mid.bottom > mid.vh) {
      throw new Error(`hint 气泡被视口裁切：rect=(${mid.left},${mid.top},${mid.right},${mid.bottom}) viewport=${mid.vw}x${mid.vh}（R1-P2-08 回归）`);
    }
    await new Promise((r) => setTimeout(r, 600));
    const callsAfterShort = await evalExpr(ws, `(window.__p8StopCalls ?? []).length`);
    if (callsAfterShort !== 0) throw new Error(`850ms 松手后 stopRunningTask IPC 调用 ${callsAfterShort} 次 ≠ 0（阈值下限击穿）`);
    const afterShort = await evalExpr(ws, `(() => {
      const btn = document.querySelector('[data-testid="task-stop-hold-btn"]');
      return JSON.stringify({ btnStill: !!btn, disabled: btn ? btn.disabled : null });
    })()`);
    const short = JSON.parse(afterShort);
    if (!short.btnStill) throw new Error('850ms 松手后按钮消失（提前触发停止——阈值下限击穿）');
    if (short.disabled) throw new Error('850ms 松手后按钮进入停止中禁用态（提前触发停止请求）');

    // 1100ms 满按：触发 handleStopTask → 真实 CHAT_STOP_TASK/stopRunningTask IPC 恰 1 次
    //（参数=该会话与播种 taskId）→ 主进程状态机返回 no_active_session 结构化失败（播种 taskId
    // 不在主进程活跃集；注释此前谎称 alreadyEnded——R1-P1-13 已纠正）→ 渲染层解禁恢复可重试。
    await holdPointer(ws, '[data-testid="task-stop-hold-btn"]', 1100, true);
    await waitFor('满按后恰 1 次 stopRunningTask IPC 且参数正确', async () => {
      const calls = JSON.parse(await evalExpr(ws, `JSON.stringify(window.__p8StopCalls ?? [])`));
      return calls.length === 1 ? 'yes' : null;
    }, 15_000, 300);
    const calls = JSON.parse(await evalExpr(ws, `JSON.stringify(window.__p8StopCalls ?? [])`));
    if (calls.length !== 1) throw new Error(`1100ms 满按后 IPC 调用 ${calls.length} 次 ≠ 1`);
    if (calls[0].sid !== sid) throw new Error(`IPC 参数 sessionId 冒传：${calls[0].sid} ≠ ${sid}`);
    if (calls[0].taskId !== 'p8-e2e-task-1') throw new Error(`IPC 参数 taskId 冒传/漂移：${calls[0].taskId} ≠ p8-e2e-task-1`);
    await waitFor('满按后 IPC 往返完成并自动解禁（结构化返回 → clearStoppingKey）', async () => {
      return evalExpr(ws, `(() => {
        const btn = document.querySelector('[data-testid="task-stop-hold-btn"]');
        return btn && !btn.disabled ? 'yes' : null;
      })()`);
    }, 15_000, 300);
    const finalState = await evalExpr(ws, `(() => {
      const btn = document.querySelector('[data-testid="task-stop-hold-btn"]');
      return JSON.stringify({ btn: !!btn, key: btn ? btn.getAttribute('data-task-key') : null });
    })()`);
    const fin = JSON.parse(finalState);
    if (!fin.btn || !(fin.key || '').includes('p8-e2e-task-1')) throw new Error(`停止链后按钮/卡状态漂移：${finalState}`);
  });

  // ── 用例② P8-TC02 门控侧（R1-P2-17 补强）：播种有/无匹配 taskId 子 Agent 分组，headRows>=1
  // 硬断言 + 匹配组渲染真 taskId、未匹配组隐藏按钮（零冒传）──
  await check('P8-TC02 子 Agent 分组门控（播种实组）：headRows >= 1 + 匹配组按钮 data-task-key 携真 taskId + 未匹配组零按钮 + 全局零 toolu_ 冒传', async () => {
    // 播种：1 条运行中后台任务（toolUseId=agent-match-1 ↔ taskId=p8-e2e-task-sub-1 可反查）
    // + 2 条带 parentAgentId 的渲染层消息（match 组可反查到运行中任务；orphan 组无匹配任务）。
    await storeDo(ws, 'session', `
      st.backgroundTasks[${JSON.stringify(sid)}] = {
        ...(st.backgroundTasks[${JSON.stringify(sid)}] ?? {}),
        'p8-e2e-task-sub-1': { taskId: 'p8-e2e-task-sub-1', toolUseId: 'agent-match-1', description: 'P8 E2E 匹配播种子任务', taskType: 'local_agent', startedAt: Date.now(), progressHistory: [] }
      };
      st.turnStartIndex = 0;
      st.messages.push(
        { id: 'p8-e2e-msg-match-1', sessionId: st.activeSession?.id ?? '', role: 'assistant', content: 'P8 匹配组正文（可反查）', eventType: 'text', parentAgentId: 'agent-match-1', createdAt: Date.now(), isError: false },
        { id: 'p8-e2e-msg-orphan-1', sessionId: st.activeSession?.id ?? '', role: 'assistant', content: 'P8 孤儿组正文（无匹配任务）', eventType: 'text', parentAgentId: 'agent-orphan-1', createdAt: Date.now() + 1, isError: false }
      );
      if (st.rightTab !== undefined) st.rightTab = 'all';
      return 'ok';
    `, 'P8 播种匹配/孤儿子 Agent 分组');
    await waitFor('匹配组 head-row 渲染（#subagent-agent-match-1）', async () => {
      return evalExpr(ws, `document.querySelector('#subagent-agent-match-1 .subagent-group__head-row') ? 'yes' : null`);
    }, 10_000, 250);
    await waitFor('孤儿组 head-row 渲染（#subagent-agent-orphan-1）', async () => {
      return evalExpr(ws, `document.querySelector('#subagent-agent-orphan-1 .subagent-group__head-row') ? 'yes' : null`);
    }, 10_000, 250);
    const gate = await evalExpr(ws, `(() => {
      const matchRow = document.querySelector('#subagent-agent-match-1 .subagent-group__head-row');
      const orphanRow = document.querySelector('#subagent-agent-orphan-1 .subagent-group__head-row');
      const matchBtn = matchRow ? matchRow.querySelector('[data-testid="task-stop-hold-btn"]') : null;
      const orphanBtn = orphanRow ? orphanRow.querySelector('[data-testid="task-stop-hold-btn"]') : null;
      const heads = Array.from(document.querySelectorAll('.subagent-group__head-row'));
      const btns = heads.map((h) => h.querySelector('[data-testid="task-stop-hold-btn"]')).filter(Boolean);
      const misuse = btns.filter((b) => (b.getAttribute('data-task-key') || '').includes('toolu_'));
      return JSON.stringify({
        headRows: heads.length,
        matchKey: matchBtn ? matchBtn.getAttribute('data-task-key') : null,
        orphanHasBtn: !!orphanBtn,
        stopBtns: btns.length,
        misuse: misuse.length,
      });
    })()`);
    const g = JSON.parse(gate);
    if (g.headRows < 1) throw new Error(`子 Agent 分组 head-row 数 ${g.headRows} < 1（分组渲染链断——空数组恒过已废除）`);
    if (!g.matchKey || !g.matchKey.includes('p8-e2e-task-sub-1')) {
      throw new Error(`匹配组按钮未渲染真 taskId：data-task-key=${JSON.stringify(g.matchKey)}`);
    }
    if (g.matchKey.includes('toolu_')) throw new Error(`匹配组按钮冒传 toolUseId：${g.matchKey}`);
    if (g.orphanHasBtn) throw new Error('孤儿组（无匹配 taskId）渲染了停止按钮（反查门控失守）');
    if (g.misuse > 0) throw new Error('停止按钮 data-task-key 携 toolUseId（冒传回归）');
  });

  // ── 用例③ P8-TC12 结构化返回通道：无活进程会话直调 stopRunningTask 零未捕获异常 ──
  await check('P8-TC12 结构化返回通道：无活进程会话直调 stopRunningTask 返 { ok:false, code:no_active_session }（零未捕获异常）', async () => {
    const r = await evalExpr(ws, `window.claudeLink.stopRunningTask('sess-nonexistent-p8-e2e', 'task-x').then((v) => JSON.stringify(v), (e) => 'throw:' + String(e).slice(0, 80))`);
    if (String(r).startsWith('throw:')) throw new Error(`stopRunningTask 抛未捕获异常：${r}`);
    const parsed = JSON.parse(r);
    if (parsed.ok !== false || parsed.code !== 'no_active_session' || !parsed.message) {
      throw new Error(`无活进程结构化返回漂移：${r}`);
    }
  });
}

// ══ 主流程 ══
async function main() {
  const only = parseOnly();
  log(`段选择：${only.join(',')}（全部=${SEGMENTS.map((s) => s.id).join(',')}）`);
  const pending = only.map((id) => SEGMENTS.find((s) => s.id === id));
  const runnable = pending.filter((s) => typeof s.run === 'function');
  for (const s of pending) {
    if (typeof s.run !== 'function') log(`SKIP ${s.id}（${s.title}）——该段尚未实现，后续点追加`);
  }
  if (runnable.length === 0) { log('无已实现段可跑，直接通过'); process.exit(0); }

  // P4/P5/P6（2026-12-01；P4 为 round-001 B7 批新增）：段集合含对应段 → 引导前置启动 loopback Mock Anthropic（零真实计费），
  // 端口随 seedIsoConfig 落盘进隔离配置——electron-store 启动即快照内存缓存，启动后改
  // 磁盘文件运行时不可见，故必须先于 bootIsoEnvironment 启动。
  if (runnable.some((s) => s.id === 'P4')) {
    p4MockReady = await startP4MockAnthropic();
    log(`P4 mock Anthropic 前置就绪：127.0.0.1:${p4MockReady.port}（零真实计费）`);
  }
  if (runnable.some((s) => s.id === 'P5')) {
    p5MockReady = await startP5MockAnthropic();
    log(`P5 mock Anthropic 前置就绪：127.0.0.1:${p5MockReady.port}（零真实计费）`);
  }
  if (runnable.some((s) => s.id === 'P6')) {
    p6MockReady = await startP6MockAnthropic();
    log(`P6 mock Anthropic 前置就绪：127.0.0.1:${p6MockReady.port}（零真实计费）`);
  }
  if (runnable.some((s) => s.id === 'P7')) {
    p7MockReady = await startP7MockAnthropic();
    log(`P7 mock Anthropic 前置就绪：127.0.0.1:${p7MockReady.port}（零真实计费）`);
  }

  // r4 P2-1：启动应用前快照真实 ~/.claude/projects/，用例跑完后对账零泄漏。
  const claudeHomeGuardBefore = snapshotRealProjectsF4();
  log(`[claude-home-guard] 运行前真实 ~/.claude/projects/ 目录数=${Object.keys(claudeHomeGuardBefore).length}`);

  const { webPort, token } = await bootIsoEnvironment();
  const ws = await connectWebPage(webPort, token);
  try {
    for (const s of runnable) {
      await s.run(ws);
    }
  } finally {
    try { ws.close(); } catch { /* 尽力而为 */ }
  }

  // r4 P2-1 真实 CLI 家目录隔离守卫终审：真实 ~/.claude/projects/ 零夹具新目录/残留目录
  //    零新增文件；隔离家目录内出现 projects/ 即证明 transcript 落在隔离目录（泄漏即判败）。
  // R4-P3-03：P4–P7 为 loopback CLI 回合（零真实外部 API 计费，但确实向 $CLAUDE_CONFIG_DIR
  //    projects/ 落 transcript）——若跑了这些段却没出现 projects/，属异常需告警，不再称「属预期」。
  const ranLoopbackCliSegments = runnable.filter((s) => ['P4', 'P5', 'P6', 'P7'].includes(s.id)).map((s) => s.id);
  try {
    const isoProjectsDir = path.join(ISO_CLAUDE_HOME, 'projects');
    const isoHasProjects = existsSync(isoProjectsDir) && readdirSync(isoProjectsDir).length > 0;
    if (isoHasProjects) {
      log('[claude-home-guard] 隔离家目录 projects/=出现（loopback CLI transcript 落隔离目录 ✅；零真实外部 API 计费）');
    } else if (ranLoopbackCliSegments.length > 0) {
      log(`[claude-home-guard] ⚠️ 告警：本轮含 ${ranLoopbackCliSegments.join('/')} loopback CLI 回合（零真实外部 API 计费），但隔离家目录 projects/ 未出现——transcript 落点异常，请人工核查`);
    } else {
      log('[claude-home-guard] 隔离家目录 projects/=未出现（本轮无 loopback CLI 回合，属预期）');
    }
    diffRealProjectsF4(claudeHomeGuardBefore, '运行后');
  } catch (e) {
    fail++;
    log(`  ❌ claude-home-guard 真实 CLI 家目录隔离泄漏 — ${String(e.message).slice(0, 300)}`);
  }
  // R4-M-03：appProc 退出后再补一次 diffRealProjectsF4——断言收口后应用内可能仍有延迟
  //    CLI 写盘；显式结束 appProc 并等其消失（waitForPidGone 有界 5s）再对账，零泄漏才算闭环。
  // R5-M-04：本块只负责「先击杀再确认消失」，不改 exitCode 语义；确认消失后置
  //   appProcReapedByPostVerify 旗标，teardown 的 exitCode 守卫据此跳过二次 taskkill。
  //   若 waitForPidGone 超时（进程仍在），不置旗标——teardown 的 pidExists 存在守卫照常击杀。
  try {
    if (appProc?.pid && appProc.exitCode === null) {
      // 先判存在：已消失则不 taskkill（exists 守卫）；仍存在才击杀并以 pidExists 复核消失。
      if (pidExists(appProc.pid)) {
        try { spawnSync('taskkill', ['/PID', String(appProc.pid), '/T', '/F'], { encoding: 'utf8', windowsHide: true, timeout: 20000 }); } catch { /* 尽力而为 */ }
        waitForPidGone(appProc.pid); // 有界 5s（同步阻塞）
      }
      // 以 pidExists（探测失败按存活保守）复核：确已消失才置旗标，teardown 据此跳过二次 taskkill。
      if (!pidExists(appProc.pid)) appProcReapedByPostVerify = true;
    }
    diffRealProjectsF4(claudeHomeGuardBefore, 'appProc 退出后');
  } catch (e) {
    fail++;
    log(`  ❌ claude-home-guard（appProc 退出后）真实 CLI 家目录隔离泄漏 — ${String(e.message).slice(0, 300)}`);
  }
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  process.exit(fail > 0 ? 1 : 0);
}

main().catch((e) => {
  if (e instanceof PreconditionError) {
    console.error(`[FATAL·环境] ${e.message}`);
    teardown();
    process.exit(2);
  }
  console.error('[FATAL]', e);
  teardown();
  process.exit(1);
});
