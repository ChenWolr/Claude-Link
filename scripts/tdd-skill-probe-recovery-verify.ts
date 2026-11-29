// tdd-skill-probe-recovery-verify.ts
// P2（2026-11-27 ui-skill-translation-composer 批次）· 设置 → SKILL 启动探测与刷新根因修复（P2a）
// + 方案 C 视觉重构（P2b）契约脚本。对应 docs/plans/2026-11-27-ui-skill-translation-composer/
// 02-测试用例清单.md §2 全 17 条（P2a-N1–N6 / P2a-B1–B2 / P2a-E1–E4 / P2a-C1–C2 / P2b-N1 / B1 / E1）
// 与 01-实现细节.md §7.1.2。
//
// fix-r1（2026-11-28 round-001 修复点 A）补充覆盖：P1-1 applyGlobalProbeCommands 返回值化 +
// P2-5 terminalError/转等 + P2-1 bypass 清缓存分流（非法 dir 不升格整表）+ P2-4 bypassInFlight +
// P1-2 重试改走 handleGlobalSkillRefresh + P2-2 select 受控 :value + P2-3 userSkillsDisk 超时
// 不覆盖 + P3-3 映射补齐/:key composite + P3-4 flex-wrap + P3-5 添加目录兜底 + P3-1 README
// 108 invoke + P2-8 脱敏（夹具根改 CLAUDE_LINK_CACHE_ROOT ?? <tmpdir>/claude-link-cache）。
//
// fix-r2（2026-11-28 round-002 修复点 R2-A）补充覆盖（R2-P3-6 测试质量补强）：
//   ① P1-1 / R2-P3-1 / R2-P2-1 三组真实运行时行为测试（真实驱动探针生命周期，禁止只断言源码
//      字符串）——Module._load 桩（electron/connection/session-repo）+ __setSdkQueryFactoryForTest
//      假 query 工厂 + push-bus web sink 广播观测 + 真实 refreshGlobalCommands 调用：
//      组10 = P1-1 主链路三态（成功写 registry+广播 ready / 缺 supportedCommands / supportedCommands
//      抛错均返精确 error）+ R2-P3-1（buildProbeSdkOptions throw → failureReason 进终态文案）；
//      组11 = R2-P2-1 两场景（3 路链式 superseded R1→R2→R3 最终拿第 3 路结果不返假错；快后继先
//      失败清槽后慢探针沿 supersededBy 拿精确 terminalError）+ 接替守卫回归钉（被接替旧探针迟到
//      reject 不污染新轮成功）；
//      组12 = P2-1 真实 SKILL_PROJECT_DIRS_GET handler 行为分流（合法白名单目录单键清 + 正常枚举、
//      非法目录静默忽略不清全局负缓存、未传 dir 整表清）。
//
// fix-r3（2026-11-28 round-002 review R3-F1/M-A-1）补充覆盖：refreshGlobalCommands while 转接链双守卫
//（hops<16 上限 + next===decided 自环 break）此前仅有源形断言（组②），无运行时注入——真实代码路径
// 接替者恒为新 entry（if (stale && globalProbe) 守卫），环不可达。经最小 test-only 缝隙
// __getGlobalProbeEntryForTest（sdk-backend，生产逻辑零改动）取活跃 entry 注入链异常形态：
//   组11-B ⑪-4 supersededBy 自环 → next===decided 首轮 break（计跳 thenable 计 0 跳）+ 就地判定笼统兜底；
//   组11-B ⑪-5 二节点环（A↔B）→ hops<16 上限兜底终止（两 refresher 恰 16+16=32 跳）+ 不悬挂；
//   组11-B ⑪-6 链断（supersededBy 缺失 + globalProbe=null）→ !next 就地 break + 就地判定 + 不悬挂。
// 悬挂防线：每用例 3s 看门狗兜双守卫全失的微任务自旋饿死形态（常规单守卫退化由计跳断言红）。
//
// 覆盖：
// ① P2a-E1/E2/E3（+N1）sdk-backend 探测终态闭环：runGlobalCommandProbeInternal 三状态变量
//   （succeeded 仅 system/init+apply 后置 true / timedOut hardTimer abort 前置 / failureReason catch
//   记录）；finally（clearTimeout 后、globalProbe 清理前）superseded 静默退出；失败路强制置
//   globalProbeError 并构造显式终态快照（绝不向 registry 覆写空数组）广播 COMMANDS_GLOBAL_CHANGED；
//   仅 globalProbe === entry 才清引用。CLI 缺失/构建 throw/超时/EOF 无 init 四路全部覆盖。
// ② P2a-C1 refreshGlobalCommands：顶部标记旧探针 superseded + abort + fire-and-forget interrupt
//   （不阻塞等待僵死 donePromise）+ 重置旗标 + runGlobalCommandProbe 重启 + await 新 entry.donePromise。
// ③ P2a-N2/E4/B2 collectUserSkillsDisk 真实磁盘行为（夹具建临时缓存目录 CLAUDE_LINK_CACHE_ROOT
//   ?? <os.tmpdir>/claude-link-cache，P2-8 脱敏零本机盘符落码，用毕删）：返回
//   { dirNames, skills } 完整条目、null 原型 dirNames、不存在根=合法空非 null、损坏 SKILL.md 容错
//   跳过、超时注入归 null、与 collectUserSkillDirNames 共享在飞槽（并发仅一次底层枚举）。
// ④ P2a-N5 bypassCache 清坏目录负缓存（badDirCache mark→clear 行为级）+ ensureProjectDirs(opts?)
//   透传链 + 项目级「重新枚举」按钮带 { bypassCache: true, dir } + 忙碌态反馈。
// ⑤ P2a-N3 mergeGlobalUserSkills 合并去重行为（引擎 ready：attach dirName + (dirName ?? name)
//   小写键去重 + 磁盘补描述/补条目；引擎未就绪：磁盘直映 user-skill 秒开）+ X-1 底线
//   isStaleKeyScanReady 维持仅引擎 ready|empty 放行 + loadSkillProjectDirs 透传 userSkillsDisk。
// ⑥ 隐患修复 G：command-store.applyGlobalBroadcast（error/degraded 空广播不覆写已有 ready 列表，
//   仅更新 status/error/updatedAt；仅 ready|empty 才 applyGlobalFallback）+ App.vue 改调。
// ⑦ P2a-N4/B1 + P2b ConfigPage：isActiveScopePending 双分支解耦（项目级永不被全局探针遮挡）、
//   stat-grid/主列表/空态改由 !isActiveScopePending 门控、全局「立即刷新」解锁（仅
//   globalRefreshing 禁用）、「添加项目目录」入口（openFilePicker 跨端选择器 + addRecentWorkspace +
//   自动切换/轻提示）、状态提示条四层徽标（已与引擎同步·HH:mm:ss / 本地磁盘直读 / 正在探测 /
//   error+重试引擎探测）、方案 C 总览卡/3 列网格/34px 首字母章/悬停轻抬升。
// ⑧ P2b-N1/B1/E1 视觉契约：零 #7C5CFC/#5F3DC4 等硬编码紫色、新样式全走语义 var(--color-*)、
//   prefers-reduced-motion 停用卡面抬升与旋转、长名/长描述防溢出（min-width:0 + line-clamp）、
//   全部交互控件为原生可聚焦元素（button/input/select）。
// ⑨ IPC/preload/shared 接线：SKILL_PROJECT_DIRS_GET opts 白名单（非法路径静默忽略）+
//   effectiveUserHome() ?? os.homedir() 用户根锚点零破坏 + 载荷附带 userSkillsDisk（超时→[] +
//   TimedOut:true）；preload 透传 opts；命令总数契约不回归（regInvokeHandler 恒 99、
//   ClaudeLinkAPI 恒 129、GIT_BRANCH_* 三通道在场——P4b 实施后同步形态）。
//
// 运行：node node_modules/tsx/dist/cli.mjs scripts/tdd-skill-probe-recovery-verify.ts
// （未登记 scripts/selftest-static-list.txt——本批次 P5 点统一收口注册表）

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const repoRoot = path.resolve(__dirname, '..');
function readRel(p: string): string {
  const abs = path.resolve(repoRoot, p);
  if (!fs.existsSync(abs)) return '';
  return fs.readFileSync(abs, 'utf8');
}

let pass = 0;
let fail = 0;
function check(no: string, name: string, cond: boolean, detail = ''): void {
  if (cond) { pass += 1; console.log(`  ✅ ${no} ${name}`); }
  else { fail += 1; console.log(`  ❌ ${no} ${name}${detail ? ` — ${detail}` : ''}`); }
}

const sdkBackend = readRel('src/main/modules/sdk-backend.ts');
const sharedProjectSkills = readRel('src/shared/project-skills.ts');
const ipcHandlers = readRel('src/main/ipc-handlers.ts');
const preloadApi = readRel('src/preload/api.ts');
const cmdTypes = readRel('src/shared/types/command.ts');
const commandStore = readRel('src/renderer/stores/command-store.ts');
const appVue = readRel('src/renderer/App.vue');
const configPage = readRel('src/renderer/pages/ConfigPage.vue');

// 函数体截取：从 marker 起到 endMarker（缺省下一处 '\nexport '/'\nasync function'）。
function fnBody(src: string, marker: string, endMarker?: string): string {
  const at = src.indexOf(marker);
  if (at < 0) return '';
  let end = -1;
  if (endMarker) end = src.indexOf(endMarker, at + marker.length);
  if (end < 0) {
    for (const m of ['\nexport ', '\nasync function ', '\nfunction ']) {
      const cand = src.indexOf(m, at + marker.length);
      if (cand > -1 && (end < 0 || cand < end)) end = cand;
    }
  }
  return src.slice(at, end > -1 ? end : undefined);
}

// 被测模块（tsx CJS require 先例 tdd-skill-x123-verify 同款；导出缺失时断言降级 FAIL 不 crash）。
let sharedMod: any = null;
let sharedModErr = '';
try {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  sharedMod = require(path.resolve(repoRoot, 'src', 'shared', 'project-skills.ts'));
} catch (e) {
  sharedModErr = e instanceof Error ? e.message : String(e);
}
let mainSkillsMod: any = null;
let mainSkillsErr = '';
try {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  mainSkillsMod = require(path.resolve(repoRoot, 'src', 'main', 'modules', 'project-skills.ts'));
} catch (e) {
  mainSkillsErr = e instanceof Error ? e.message : String(e);
}

// 行为级夹具根（P2-8 脱敏，fix-r1 round-001）：临时缓存目录 CLAUDE_LINK_CACHE_ROOT ??
// <os.tmpdir>/claude-link-cache——零本机盘符绝对路径落码；用毕删除。
const FIXTURE_BASE = process.env.CLAUDE_LINK_CACHE_ROOT ?? path.join(os.tmpdir(), 'claude-link-cache');
const fixtureRoot = path.join(FIXTURE_BASE, `clink-p2-probe-fixture-${process.pid}-${Date.now()}`);

async function main(): Promise<void> {
  // ── 组1 P2a-E1/E2/E3/N1：探测终态闭环 + 广播（sdk-backend 源形钉）──
  console.log('\n=== 组1 P2a-E1/E2/E3/N1 探测终态闭环与广播 ===');
  {
    const internal = fnBody(sdkBackend, 'async function runGlobalCommandProbeInternal', '\nasync function applyGlobalProbeCommands');
    const sub: string[] = [];
    if (!internal) sub.push('缺 runGlobalCommandProbeInternal 函数体');
    // 三状态变量（01 §2.1 修复点 1.2）
    if (!internal.includes('let succeeded = false;')) sub.push('缺 succeeded 状态变量');
    if (!internal.includes('let timedOut = false;')) sub.push('缺 timedOut 状态变量');
    if (!internal.includes('let failureReason = \'\';')) sub.push('缺 failureReason 状态变量');
    // E3：hardTimer 回调 abort 前置 timedOut（可控推进至硬超时阈值时主动中止）
    const timerAt = internal.indexOf('const hardTimer = setTimeout');
    const timerBody = timerAt >= 0 ? internal.slice(timerAt, internal.indexOf('}, PROBE_TIMEOUT_MS')) : '';
    if (!timerBody.includes('timedOut = true;')) sub.push('hardTimer 回调未在 abort 前置 timedOut=true（P2a-E3）');
    if (timerBody.indexOf('timedOut = true;') > (timerBody.indexOf('entry.abortController.abort()') > -1 ? timerBody.indexOf('entry.abortController.abort()') : Number.MAX_SAFE_INTEGER)) {
      sub.push('timedOut 置位必须在 abort() 之前（P2a-E3）');
    }
    // N1：succeeded 仅在 system/init 分支完成 applyGlobalProbeCommands 后置 true
    const applyAt = internal.indexOf('await applyGlobalProbeCommands(');
    if (applyAt < 0 || internal.indexOf('succeeded = true;', applyAt) < 0) {
      sub.push('system/init 分支完成 applyGlobalProbeCommands 后未置 succeeded=true（P2a-N1）');
    }
    // finally 终态收口：superseded 静默退出 + 失败路强制置错 + 显式终态快照广播
    const finAt = internal.indexOf('finally {');
    const fin = finAt >= 0 ? internal.slice(finAt) : '';
    if (!fin) sub.push('缺 finally 块');
    else {
      const clearTimeoutAt = fin.indexOf('clearTimeout(hardTimer)');
      const termAt = fin.indexOf('if (!succeeded && !entry.superseded) {');
      if (clearTimeoutAt < 0 || termAt < 0) sub.push('finally 缺终态收口块（clearTimeout 后须有 !succeeded && !superseded 判定）');
      else {
        const clearAt2 = fin.indexOf('globalProbe === entry', termAt);
        const term = fin.slice(termAt, clearAt2 > -1 ? clearAt2 : undefined);
        if (!term.includes('const isMissing = globalCliMissing;')) sub.push('终态判定缺 const isMissing = globalCliMissing（P2a-E1①CLI 缺失路）');
        if (!term.includes('if (!isMissing) globalProbeError = true;')) sub.push('失败路未强制置 globalProbeError=true（超时/无 throw 中止/流提前结束三遗漏路径）');
        if (!term.includes('const existingReady = sdkCommandRegistry.getGlobalFallback();')) sub.push('终态快照未取 existingReady 兜底（保护已成功缓存）');
        if (!term.includes('commands: existingReady?.commands ?? []')) sub.push('终态 commands 未沿用 existingReady（绝不覆写空数组）');
        if (!term.includes("status: isMissing ? 'degraded' : 'error'")) sub.push('终态 status 三态缺失（isMissing→degraded / 其余→error）');
        if (!term.includes("source: 'cache'")) sub.push('终态 source 应为 cache');
        if (!term.includes('sessionId: GLOBAL_FALLBACK_SESSION_ID')) sub.push('终态快照 sessionId 哨兵缺失');
        if (!term.includes('未检测到 Claude Code CLI，无法从引擎探测全局命令')) sub.push('缺 CLI 缺失文案（P2a-E1①）');
        if (!term.includes('全局命令探测超时（>') || !term.includes('请检查网络或配置后点击重试')) sub.push('缺超时 >30s 重试文案（P2a-E3）');
        if (!term.includes('全局命令探测未能获取初始化响应，请点击重试')) sub.push('缺无 init 响应重试文案（P2a-E2）');
        if (!term.includes('failureReason ||')) sub.push('终态文案未兜底 failureReason（P2a-E1②构建 throw 路）');
        if (!term.includes('emitGlobalCommandsChanged(mainWindow, terminalSnap)')) sub.push('失败路未广播 COMMANDS_GLOBAL_CHANGED（渲染层永停 loading 根因）');
        if (term.includes('setGlobalFallback')) sub.push('失败路禁止向 sdkCommandRegistry.setGlobalFallback 覆写（保护已成功缓存）');
        // P2-5（fix-r1 round-001）：finally 写入与广播同源的 terminalError——refreshGlobalCommands
        // 失败分支据此精确复用文案（不再覆写笼统文案丢失超时/异常原因）。
        if (!term.includes('entry.terminalError = errorMsg;')) sub.push('finally 未写 entry.terminalError=errorMsg（失败分支精确复用文案，P2-5）');
        // E1：catch 记录 failureReason（构建 throw / spawn 失败路同样落入 finally 终态广播）
        if (!/failureReason = e instanceof Error \? e\.message : String\(e\);/.test(internal)) {
          sub.push('catch 未记录 failureReason（构建 throw/spawn 失败路文案兜底）');
        }
      }
      // 防旧探针误清新探针引用
      if (!fin.includes('if (globalProbe === entry) globalProbe = null;')) sub.push('缺 globalProbe === entry 守卫清引用（P2a-C1 竞态防线）');
      // GlobalProbeEntry 接口扩展（窗口 700：superseded 带语义注释）
      const iface = sdkBackend.slice(sdkBackend.indexOf('interface GlobalProbeEntry'), sdkBackend.indexOf('interface GlobalProbeEntry') + 1800);
      if (!iface.includes('superseded: boolean;')) sub.push('GlobalProbeEntry 缺 superseded 字段');
      if (!iface.includes('startedAt: number;')) sub.push('GlobalProbeEntry 缺 startedAt 字段');
      if (!iface.includes('terminalError?: string;')) sub.push('GlobalProbeEntry 缺 terminalError?: string 字段（P2-5）');
      // R2-P2-1（round-002 review）：接替链可追踪——旧探针记录其接替者（supersededBy），使
      // refreshGlobalCommands 的转接可沿链追至终态探针（单次 if 转接在 3 路并发/快后继清槽两形态
      // 下返假错/丢精确原因，行为级见组11）。
      if (!iface.includes('supersededBy?: GlobalProbeEntry;')) sub.push('GlobalProbeEntry 缺 supersededBy?: GlobalProbeEntry 字段（R2-P2-1 接替链）');
      // fix-r2 F1：两处 catch 的 globalProbeError=true 必须包进 !entry.superseded 守卫——
      // 被 refreshGlobalCommands 接替的旧探针迟到失败（abort 致 for-await throw / supportedCommands
      // 8s 定时器 reject），在新探针重置旗标之后到达时，不得把成功新探测误报为 error 终态。
      //（finally 的守卫由上方 termAt 判定钉住，此处钉两处 catch。）
      if (!internal.includes('if (!entry.superseded) globalProbeError = true;')) {
        sub.push('主 catch 的 globalProbeError=true 未包进 !entry.superseded 守卫（fix-r2 F1）');
      }
      // R2-P3-1（round-002 review）：buildProbeSdkOptions catch 必须记录 failureReason（否则 finally
      // 终态文案退化为笼统兜底、丢失真实构建异常原因），置错须同受 superseded 守卫（行为级见组10 ⑩）。
      const bpsAt = internal.indexOf('probeSdk = buildProbeSdkOptions({}, GLOBAL_PROBE_SESSION_ID);');
      const bpsEnd = internal.indexOf('const { options, exe } = probeSdk;');
      const bpsRegion = bpsAt >= 0 && bpsEnd > bpsAt ? internal.slice(bpsAt, bpsEnd) : '';
      if (!bpsRegion) sub.push('缺 buildProbeSdkOptions 调用区（R2-P3-1 锚漂移）');
      else {
        if (!bpsRegion.includes('failureReason = e instanceof Error ? e.message : String(e);')) {
          sub.push('buildProbeSdkOptions catch 未记录 failureReason（终态文案丢失真实构建异常原因，R2-P3-1）');
        }
        if (!bpsRegion.includes('if (!entry.superseded) globalProbeError = true;')) {
          sub.push('buildProbeSdkOptions catch 置错未包 !entry.superseded 守卫（被接替旧探针构建失败污染新轮旗标，R2-P3-1）');
        }
      }
      // P1-1（fix-r1 round-001）：applyGlobalProbeCommands 改返结果对象——成功仅 setGlobalFallback +
      // emitGlobalCommandsChanged 完成后返 { ok:true }；缺失 supportedCommands / aborted / catch
      // 三失败路均返 { ok:false, error }；旗标不再在 apply 内落（统一收敛到外层 finally 终态收口，
      // 杜绝「apply 失败但 succeeded 已置 true」第三失败路漏广播卡 loading）。superseded 静默语义
      // 由外层 finally 的 !entry.superseded 守卫承担（上方 termAt 钉住）。
      const applySigAt = sdkBackend.indexOf('async function applyGlobalProbeCommands');
      const applyEndAt = applySigAt >= 0 ? sdkBackend.indexOf('export async function cancelGlobalCommandProbe', applySigAt) : -1;
      const applyBody = applySigAt >= 0 && applyEndAt > applySigAt ? sdkBackend.slice(applySigAt, applyEndAt) : '';
      if (!applyBody) sub.push('缺 applyGlobalProbeCommands 函数体（P1-1）');
      else {
        if (!/async function applyGlobalProbeCommands\([\s\S]*?\): Promise<\{ ok: true \} \| \{ ok: false; error\?: string \}>/.test(applyBody)) {
          sub.push('签名未改返 Promise<{ ok: true } | { ok: false; error?: string }>（P1-1）');
        }
        if (!applyBody.includes('return { ok: true };')) sub.push('成功路未返 { ok: true }（P1-1）');
        const okTrueAt = applyBody.indexOf('return { ok: true };');
        const emitAt = applyBody.indexOf('emitGlobalCommandsChanged(mainWindow, written)');
        if (emitAt < 0 || okTrueAt < emitAt) sub.push('成功返回须晚于 setGlobalFallback+emitGlobalCommandsChanged（仅二者完成才 ok:true，P1-1）');
        const okFalseCount = (applyBody.match(/return \{ ok: false/g) ?? []).length;
        if (okFalseCount < 3) sub.push(`缺失 supportedCommands / aborted / catch 三失败路须均返 { ok:false, error }，实际 ${okFalseCount} 处（P1-1）`);
        // 剥注释后钉代码（不测注释）：旗标落置不得出现在 apply 函数体内（含返回值说明注释中的字样）
        const applyCode = applyBody.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
        if (/globalProbeError/.test(applyCode)) sub.push('applyGlobalProbeCommands 内仍直接落 globalProbeError 旗标（失败判定应统一收敛到外层 finally，P1-1）');
      }
      // 外层（runGlobalCommandProbeInternal）：succeeded 仅 res.ok === true 才置位；失败写 failureReason
      // 交 finally 统一置 globalProbeError 并广播 terminalSnap。
      const resApplyAt = internal.indexOf('await applyGlobalProbeCommands(');
      if (resApplyAt < 0) {
        sub.push('外层未调用 applyGlobalProbeCommands（P1-1）');
      } else {
        const brkAt = internal.indexOf('break;', resApplyAt);
        const seg = internal.slice(resApplyAt, brkAt > -1 ? brkAt : resApplyAt + 500);
        if (!seg.includes('res.ok')) sub.push('外层未接收 applyGlobalProbeCommands 结果并按 res.ok 判定（P1-1）');
        const okGateAt = seg.indexOf('res.ok');
        const succAt = seg.indexOf('succeeded = true;');
        if (succAt < 0 || okGateAt < 0 || okGateAt > succAt) sub.push('succeeded = true 未被 res.ok 门控（P1-1）');
        if (!seg.includes('failureReason = res.error')) sub.push('apply 失败路未写 failureReason（交 finally 统一置错广播，P1-1）');
      }
    }
    check('①', 'P2a-E1/E2/E3/N1：探测三状态变量 + finally 终态收口（superseded 静默/失败置错/终态快照广播/不覆写 registry/守卫清引用）', sub.length === 0, sub.join('; '));
  }

  // ── 组2 P2a-C1：refreshGlobalCommands 中止卡死探针并重启 ──
  console.log('\n=== 组2 P2a-C1 refreshGlobalCommands 中止重启 ===');
  {
    const body = fnBody(sdkBackend, 'export async function refreshGlobalCommands');
    const sub: string[] = [];
    if (!body) sub.push('缺 refreshGlobalCommands 函数体');
    else {
      if (!body.includes('stale.superseded = true;')) sub.push('旧探针未标记 superseded=true');
      if (!body.includes('globalProbe = null;')) sub.push('未清 globalProbe 引用（防幂等锁吞掉新探针）');
      if (!body.includes('stale.abortController.abort();')) sub.push('未中止旧探针（abortController.abort）');
      if (!body.includes('void stale.query?.interrupt().catch(() => {});')) sub.push('旧探针 interrupt 应 fire-and-forget（不阻塞等待僵死 donePromise）');
      if (!body.includes('globalProbeError = false;')) sub.push('未重置 globalProbeError');
      if (!body.includes('globalCliMissing = false;')) sub.push('未重置 globalCliMissing');
      if (!body.includes('runGlobalCommandProbe(mainWindow);')) sub.push('未重启新探针（runGlobalCommandProbe 字面，兼容 tdd-skill-refresh-verify）');
      if (!/const entry = globalProbe;/.test(body) || !/if \(entry\) await entry\.donePromise;/.test(body)) {
        sub.push('缺 await 新 entry.donePromise 字面结构（兼容 tdd-skill-refresh-verify:99-100）');
      }
      // 旧探针静默退出的代际防线由组① 的 finally !superseded 判定承担——此处防回踩注释存在性
      if (!body.includes('superseded')) sub.push('缺 superseded 接替语义（旧探针迟到结果不得回踩新探针）');
      // P2-5 → R2-P2-1（round-002 review 升级）：双端并发刷新接替面——被接替 entry 沿 supersededBy
      // 链追至终态探针再判定（单次 if 转接在「3 路重叠刷新 R1→R2→R3」与「快后继先失败清槽
      // globalProbe=null」两形态下返假错/丢精确 terminalError；行为级红绿见组11）。while 带 hops<16
      // 上限防自环；链断（无记录且无活跃探针）就地进行终态判定。
      if (!body.includes('while (decided?.superseded && hops < 16)')) sub.push('转接未改 while 链式追踪（hops<16 防自环，R2-P2-1）');
      if (!body.includes('const next = decided.supersededBy ?? globalProbe;')) sub.push('链追踪未按 supersededBy ?? globalProbe 回退（R2-P2-1）');
      if (!body.includes('if (!next || next === decided) break;')) sub.push('缺自环/断链就地终止守卫（R2-P2-1）');
      if (!body.includes('hops += 1;')) sub.push('缺 hops 递增（防死循环，R2-P2-1）');
      if (!body.includes('await decided.donePromise;')) sub.push('链上后继未 await donePromise（R2-P2-1）');
      if (/decided = globalProbe;/.test(body)) sub.push('仍残留单次 if 转接形态（decided = globalProbe;，R2-P2-1 回归）');
      // 接替链起点：新探针启动后旧探针记录接替者（须位于 runGlobalCommandProbe 之后——彼时
      // globalProbe 才是新探针 entry；标记 superseded 的顶部块内 globalProbe 已被清 null，写在那里
      // 守卫恒 false 链永远断裂）。
      const runAt2 = body.indexOf('runGlobalCommandProbe(mainWindow);');
      const sbpAt = body.indexOf('stale.supersededBy = globalProbe;');
      if (runAt2 < 0 || sbpAt < 0 || sbpAt < runAt2) sub.push('stale.supersededBy = globalProbe 缺失或未落在新探针启动之后（R2-P2-1 转接链起点）');
      if (!body.includes('if (stale && globalProbe)')) sub.push('接替者记录缺 if (stale && globalProbe) 守卫（R2-P2-1）');
      if (!body.includes('let hops = 0;')) sub.push('hops 未在循环前初始化为 0（R2-P2-1）');
      if (!body.includes('decided?.terminalError')) sub.push('失败分支未优先使用 terminalError（P2-5）');
    }
    check('②', 'P2a-C1：refreshGlobalCommands 标记接替 + abort + 不阻塞 interrupt + 旗标重置 + 重启并 await 新 donePromise', sub.length === 0, sub.join('; '));
  }

  // ── 组3 P2a-N2/E4/B2：collectUserSkillsDisk 真实磁盘行为 ──
  console.log('\n=== 组3 P2a-N2/E4/B2 collectUserSkillsDisk 真实 fs 行为 ===');
  try {
    fs.mkdirSync(fixtureRoot, { recursive: true });
    const skillsRoot = path.join(fixtureRoot, 'user-skills');
    fs.mkdirSync(path.join(skillsRoot, 'dir-a'), { recursive: true });
    fs.writeFileSync(path.join(skillsRoot, 'dir-a', 'SKILL.md'), '---\nname: Alpha Display\ndescription: 磁盘直读的 alpha 技能\n---\nbody', 'utf8');
    fs.mkdirSync(path.join(skillsRoot, 'dir-broken'), { recursive: true });
    fs.writeFileSync(path.join(skillsRoot, 'dir-broken', 'SKILL.md'), 'no frontmatter separator', 'utf8');

    const diskFn: unknown = mainSkillsMod?.collectUserSkillsDisk;
    const sub: string[] = [];
    if (typeof diskFn !== 'function') {
      sub.push(`导出 collectUserSkillsDisk 不可用${mainSkillsErr ? `（模块加载失败：${mainSkillsErr.slice(0, 120)}）` : ''}`);
    } else {
      const c = diskFn as (root: string, inject?: { enumerator?: unknown; timeoutMs?: number }) => Promise<{ dirNames: Record<string, string>; skills: Array<{ name: string; dirName: string; description: string }> } | null>;
      // N2：正常枚举——完整条目（name/dirName/description）+ null 原型 dirNames
      const res = await c(skillsRoot);
      if (!res) sub.push('正常根不应返回 null');
      else {
        if (res.dirNames['Alpha Display'] !== 'dir-a') sub.push(`dirNames 缺 fm 名→目录名映射，实际 ${JSON.stringify(res.dirNames)}`);
        const skill = res.skills.find((s) => s.dirName === 'dir-a');
        if (!skill || skill.name !== 'Alpha Display' || skill.description !== '磁盘直读的 alpha 技能') {
          sub.push('skills 未保留完整条目（name/dirName/description）——磁盘直读兜底秒开的数据源缺失');
        }
        if (Object.prototype.hasOwnProperty.call(res.skills.find((s) => s.dirName === 'dir-broken') ?? {}, 'name')) {
          sub.push('损坏 SKILL.md 条目应被容错跳过（P2a-E4）');
        }
        if (Object.getPrototypeOf(res.dirNames) !== null) sub.push('dirNames 应为 null 原型对象（防原型污染）');
      }
      // B2①：空目录=合法空（非 null、非 error）
      const emptyRoot = path.join(fixtureRoot, 'empty-root');
      fs.mkdirSync(emptyRoot, { recursive: true });
      const empty = await c(emptyRoot);
      if (!empty || empty.skills.length !== 0 || Object.keys(empty.dirNames).length !== 0) {
        sub.push('空目录应返回合法空 { dirNames:{}, skills:[] }（非 null 非报错，P2a-B2①）');
      }
      // 超时注入 → null 哨兵（40ms 受控预算，不等待真实 3s）
      const timedOutRes = await c(path.join(skillsRoot, 'probe'), {
        enumerator: () => new Promise<never>(() => {}),
        timeoutMs: 40,
      });
      if (timedOutRes !== null) sub.push('超时应返回 null 哨兵（载荷层 TimedOut 标记数据源）');
      // 与 collectUserSkillDirNames 共享在飞槽：并发双调共享同一底层枚举
      const dirNamesFn: unknown = mainSkillsMod?.collectUserSkillDirNames;
      if (typeof dirNamesFn !== 'function') {
        sub.push('导出 collectUserSkillDirNames 不可用（兼容面破坏）');
      } else {
        const dc = dirNamesFn as (root: string) => Promise<Record<string, string> | null>;
        const [m1, diskRes2] = await Promise.all([dc(skillsRoot), c(skillsRoot)]);
        if (!m1 || !diskRes2) sub.push('并发双调（dirNames+disk）应共享在飞槽并正常返回');
        else if (!Object.is(m1, diskRes2.dirNames)) sub.push('并发双调应共享同一底层枚举结果（dirNames 须同一对象——共享槽失效即双倍 IO）');
      }
    }
    // B2②：fm 名≠目录名时合并键空间走目录名（mergeGlobalUserSkills 行为级，组5 详细矩阵）
    check('③', 'P2a-N2/E4/B2：collectUserSkillsDisk 完整条目 + null 原型 + 合法空 + 超时 null + 损坏容错 + 与 dirNames 共享在飞槽', sub.length === 0, sub.join('; '));
  } catch (e) {
    check('③', 'collectUserSkillsDisk 真实 fs 行为', false, `夹具异常：${e instanceof Error ? e.message : String(e)}`);
  } finally {
    fs.rmSync(fixtureRoot, { recursive: true, force: true });
  }

  // ── 组4 P2a-N5：bypassCache 清坏目录负缓存 + 透传链 ──
  console.log('\n=== 组4 P2a-N5 bypassCache 清负缓存与透传链 ===');
  {
    const sub: string[] = [];
    // 行为级：badDirCacheMark → Has → Clear(dir) → !Has（E1 出口语义即 bypassCache 的主进程面）
    const mark: unknown = mainSkillsMod?.badDirCacheMark;
    const has: unknown = mainSkillsMod?.badDirCacheHas;
    const clear: unknown = mainSkillsMod?.badDirCacheClear;
    if (typeof mark !== 'function' || typeof has !== 'function' || typeof clear !== 'function') {
      sub.push(`badDirCache* 导出不可用${mainSkillsErr ? `（模块加载失败：${mainSkillsErr.slice(0, 120)}）` : ''}`);
    } else {
      const probeDir = path.join(fixtureRoot, 'bypass-probe-dir');
      (mark as (d: string) => void)(probeDir);
      if (!(has as (d: string) => boolean)(probeDir)) sub.push('badDirCacheMark 后 Has 应为 true');
      (clear as (d?: string) => void)(probeDir);
      if ((has as (d: string) => boolean)(probeDir)) sub.push('badDirCacheClear(dir) 后 Has 应为 false（bypassCache 语义面）');
      // P2-1 行为级（fix-r1 round-001）：单键清不连带整表、无参清才整表——handler 侧「非法 dir
      // 不升格整表清空」所依赖的数据面语义。
      const dirP21a = path.join(fixtureRoot, 'p21-dir-a');
      const dirP21b = path.join(fixtureRoot, 'p21-dir-b');
      (mark as (d: string) => void)(dirP21a);
      (mark as (d: string) => void)(dirP21b);
      (clear as (d?: string) => void)(dirP21a);
      if (!(has as (d: string) => boolean)(dirP21b)) sub.push('badDirCacheClear(dirA) 不得连带清 dirB（P2-1 单键清语义）');
      (clear as (d?: string) => void)();
      if ((has as (d: string) => boolean)(dirP21b)) sub.push('badDirCacheClear() 应整表清空（P2-1 未传 dir 路）');
    }
    // 源形：handler 接受 opts + bypass 清缓存 + 白名单静默忽略 + handler 侧透传链
    const at = ipcHandlers.indexOf('regInvokeHandler(IPC_CHANNELS.SKILL_PROJECT_DIRS_GET');
    const region = at >= 0 ? ipcHandlers.slice(at, at + 2600) : '';
    if (!region) sub.push('缺 SKILL_PROJECT_DIRS_GET handler');
    else {
      if (!/async \(_event, opts\?: \{ bypassCache\?: boolean; dir\?: string \}\)/.test(region)) sub.push('handler 缺 opts?: { bypassCache?: boolean; dir?: string } 参数');
      if (!region.includes('const bypass = opts?.bypassCache === true;')) sub.push('缺 bypass 归一（=== true 防脏值放行）');
      if (!region.includes('badDirCacheClear(safeDir)')) sub.push('bypass 时未清坏目录缓存（badDirCacheClear(safeDir)）');
      if (!region.includes('listRecentAndSessionProjectDirs(20)')) sub.push('白名单目录源缺 listRecentAndSessionProjectDirs(20)（E4 单源，防 Web 端越权探测任意路径）');
      if (!region.includes('getConfig().workingDirectory')) sub.push('白名单缺默认工作目录源');
      if (!region.includes('knownSet.has(normalizeDirKey(requestedDir))')) sub.push('缺白名单归一过滤（normalizeDirKey）');
      if (!region.includes('const safeDir = requestedDir && knownSet.has(normalizeDirKey(requestedDir)) ? requestedDir : undefined;')) {
        sub.push('非法路径应静默忽略（safeDir 归一 undefined，防越权 + 防注入）');
      }
      // P2-1（fix-r1 round-001）：区分「未传 dir」（整表清空=手动全量重扫语义）与「传入 dir」——
      // 白名单内单键清；传入非法 dir（safeDir 归一 undefined）严禁升级为整表清空。
      if (region.includes('if (bypass) badDirCacheClear(safeDir);')) sub.push('bypass 仍是无条件单行清缓存（非法 dir 会升级为整表清空，P2-1）');
      if (!region.includes('if (opts?.dir === undefined) badDirCacheClear();')) sub.push('未区分「未传 dir」整表清空路（P2-1）');
      if (!region.includes('else if (safeDir !== undefined) badDirCacheClear(safeDir);')) sub.push('非法 dir 未被挡在整表清空外（safeDir!==undefined 才单键清，P2-1）');
      // P2-4（fix-r1 round-001）：bypass 透传绕过 collectInFlight 在飞去重（负缓存清除后必须真实重扫）
      if (!region.includes('bypassInFlight: bypass')) sub.push('SKILL_PROJECT_DIRS_GET 未向 collectSkillProjectDirs 透传 bypassInFlight（P2-4）');
      if (!region.includes('collectUserSkillsDisk(')) sub.push('handler 未调用 collectUserSkillsDisk（磁盘直读兜底载荷源）');
      if (!region.includes('userSkillDirNames: userDirNames ?? {}')) sub.push('载荷缺 userSkillDirNames 恒对象语义（既有契约回归）');
      if (!region.includes('userSkillDirNamesTimedOut: userDirNames === null')) sub.push('载荷缺超时标记透传（Y-1 语义回归）');
      if (!region.includes('userSkillsDisk: userDiskRes?.skills ?? []')) sub.push('载荷缺 userSkillsDisk 附带（超时 null → []）');
      // R3 用户根锚点：tdd-skill-home-anchor-verify 零破坏（900 字符窗口字面直调形态）
      const win = region.slice(0, 900);
      if (!/collectUserSkillDirNames\(path\.join\(\s*effectiveUserHome\(\) \?\? os\.homedir\(\),\s*'\.claude',\s*'skills'\s*\)\)/.test(win)) {
        sub.push('缺 collectUserSkillDirNames(path.join(effectiveUserHome() ?? os.homedir(), …)) 字面（tdd-skill-home-anchor-verify 900 字符窗口零破坏）');
      }
      // 渲染层透传链
      if (!/async function ensureProjectDirs\(opts\?: \{ bypassCache\?: boolean; dir\?: string \}\)/.test(configPage)) sub.push('ensureProjectDirs 缺 opts? 参数');
      if (!configPage.includes('loadSkillProjectDirs(() => window.claudeLink.getSkillProjectDirs(opts))')) sub.push('ensureProjectDirs 未透传 opts → getSkillProjectDirs');
    }
    // preload 扩参透传
    if (!preloadApi.includes('getSkillProjectDirs: (opts?: { bypassCache?: boolean; dir?: string }) => Promise<SkillProjectDirsPayload>;')) {
      sub.push('preload 接口缺 getSkillProjectDirs(opts?) 声明');
    }
    if (!preloadApi.includes('ipcRenderer.invoke(IPC_CHANNELS.SKILL_PROJECT_DIRS_GET, opts)')) sub.push('preload 实现未透传 opts');
    // P2-4 行为级（fix-r1 round-001）：bypassInFlight 绕过在飞去重——不共享在飞 Promise、不置换
    // 在飞槽（真实模块并发行为；落定后槽清空恢复现查）。
    {
      const collectFn: unknown = mainSkillsMod?.collectSkillProjectDirs;
      if (typeof collectFn !== 'function') {
        sub.push(`导出 collectSkillProjectDirs 不可用${mainSkillsErr ? `（模块加载失败：${mainSkillsErr.slice(0, 120)}）` : ''}`);
      } else {
        const cf = collectFn as (i: { recentDirs: string[]; defaultDir: string | null; sessionCounts: Map<string, number>; bypassInFlight?: boolean }) => Promise<unknown>;
        const p24Dir = path.join(FIXTURE_BASE, `clink-p24-inflight-${process.pid}-${Date.now()}`);
        fs.mkdirSync(p24Dir, { recursive: true });
        try {
          const mk = (): { recentDirs: string[]; defaultDir: string | null; sessionCounts: Map<string, number> } => ({
            recentDirs: [p24Dir],
            defaultDir: null,
            sessionCounts: new Map<string, number>(),
          });
          const a = cf(mk());
          const b = cf(mk());
          const bypassed = cf({ ...mk(), bypassInFlight: true });
          const afterBypass = cf(mk());
          // 语义注（fix-r1 round-001）：collectSkillProjectDirs 为 async 函数——return 槽内 promise
          // 会被 async 包装为新 Promise，调用方共享的是**底层装载结果实例**（与 x123 ④「解析值
          // 同一对象」同口径），故行为级以解析值 Object.is 判共享，不以 Promise 对象同一性判定。
          const [ra, rb, rbp, rab] = await Promise.all([a, b, bypassed, afterBypass]);
          if (!Object.is(ra, rb)) sub.push('无 bypass 并发双调应共享同一装载结果（既有在飞共享语义，P2-4）');
          if (Object.is(ra, rbp)) sub.push('bypassInFlight:true 不得复用在飞装载结果（bypassCache 必须真实重扫，P2-4）');
          if (!Object.is(ra, rab)) sub.push('bypass 调用不得置换在飞槽（后续无 bypass 调用仍共享在飞结果，P2-4）');
          const fresh = await cf(mk());
          if (Object.is(fresh, ra)) sub.push('全部落定后应清槽重扫（新查询不得复用旧结果实例，P2-4）');
        } finally {
          fs.rmSync(p24Dir, { recursive: true, force: true });
        }
      }
    }
    check('④', 'P2a-N5：bypass 清负缓存行为级 + handler opts/白名单静默忽略/载荷 userSkillsDisk + home-anchor 锚点零破坏 + preload 透传', sub.length === 0, sub.join('; '));
  }

  // ── 组5 P2a-N3/B2：mergeGlobalUserSkills 合并去重行为 + X-1 底线 ──
  console.log('\n=== 组5 P2a-N3/B2 mergeGlobalUserSkills 合并与 X-1 底线 ===');
  {
    const sub: string[] = [];
    const fn: unknown = sharedMod?.mergeGlobalUserSkills;
    if (typeof fn !== 'function') {
      sub.push(`导出 mergeGlobalUserSkills 不可用${sharedModErr ? `（模块加载失败：${sharedModErr.slice(0, 120)}）` : ''}`);
    } else {
      const merge = fn as (
        engine: ReadonlyArray<{ name: string; description: string; source?: string; dirName?: string }>,
        disk: ReadonlyArray<{ name: string; dirName: string; description: string }>,
        names: Readonly<Record<string, string>>,
        ready: boolean,
      ) => Array<{ name: string; dirName?: string; description: string; source: string }>;
      const engine = [
        { name: 'dir-a', description: '', source: 'sdk' },
        { name: 'plugin-cmd-b', description: '引擎独占插件技能', source: 'sdk' },
      ];
      const names: Record<string, string> = { 'dir-a': 'dir-a' };
      const disk = [
        { name: 'Alpha Display', dirName: 'dir-a', description: '磁盘补齐的描述' },
        { name: 'fresh-new', dirName: 'fresh-new', description: '引擎未索引的新技能' },
      ];
      // N3：engineReady —— dir-a 去重合一 + 引擎独占保留 + 缺描述补齐 + 新条目补为 user-skill
      const merged = merge(engine, disk, names, true);
      const dirA = merged.filter((s) => (s.dirName ?? s.name).toLowerCase() === 'dir-a');
      if (dirA.length !== 1) sub.push(`同名条目应按 (dirName ?? name) 小写键去重为一，实际 ${dirA.length}`);
      if (dirA[0]?.description !== '磁盘补齐的描述') sub.push('引擎缺描述应由磁盘 description 补齐（P2a-N3）');
      if (!merged.some((s) => s.name === 'plugin-cmd-b')) sub.push('引擎独占条目不得被磁盘合并丢弃（P2a-N3）');
      const fresh = merged.find((s) => s.dirName === 'fresh-new');
      if (!fresh || fresh.source !== 'user-skill') sub.push('磁盘新条目应补为 source=user-skill（引擎未索引窗）');
      // B2②：fm 名≠目录名——键空间走 dirName（不以 frontmatter 名为开关键）
      const fmDiffEngine: Array<{ name: string; description: string; source?: string }> = [];
      const fmDiffDisk = [{ name: 'Beta Display', dirName: 'alpha-dir', description: 'fm 名与目录名不一致' }];
      const fmMerged = merge(fmDiffEngine, fmDiffDisk, {}, false);
      if (fmMerged.length !== 1 || fmMerged[0]?.dirName !== 'alpha-dir') sub.push('fm≠dir 条目应保留真实 dirName（开关键空间=目录名，P2a-B2②）');
      // engineReady=false：磁盘直映（秒开可用，source=user-skill），引擎条目不掺入
      const fallbackOnly = merge(engine, disk, {}, false);
      if (fallbackOnly.some((s) => s.name === 'plugin-cmd-b')) sub.push('引擎未就绪时不得掺入引擎条目（探测中/失败态）');
      if (!fallbackOnly.every((s) => s.source === 'user-skill')) sub.push('磁盘直映条目应 source=user-skill（设置页秒开且开关可操作）');
      if (fallbackOnly.length !== disk.length) sub.push('磁盘直映应全量映射磁盘条目');
      // 入参不可变（纯函数）：引擎数组对象不被改写
      if (engine[0]?.description !== '') sub.push('merge 不得改写入参引擎条目（纯函数）');
      // P3-3（fix-r1 round-001）：引擎 ready 但映射缺失/超时空槽——用磁盘直读补齐 name→dirName
      //（fm≠dir 引擎条目 dirName=undefined → 开关键回退 slash 名错位 + :key 碰撞双卡的根因）。
      const backfilled = merge(
        [{ name: 'Alpha Display', description: '', source: 'sdk' }],
        [{ name: 'Alpha Display', dirName: 'dir-a', description: '磁盘补齐' }],
        {},
        true,
      );
      const bf = backfilled.find((s) => s.name === 'Alpha Display');
      if (!bf || bf.dirName !== 'dir-a') sub.push('映射缺失时未用磁盘直读补齐 name→dirName（P3-3）');
      if (backfilled.filter((s) => (s.dirName ?? s.name).toLowerCase() === 'dir-a').length !== 1) sub.push('补齐后同名条目应合一（键=dirName，P3-3）');
      // 已有映射不被覆写（补齐仅限缺失——映射槽与磁盘同源，正常拍两者一致）
      const kept = merge(
        [{ name: 'Alpha Display', description: '', source: 'sdk' }],
        [{ name: 'Alpha Display', dirName: 'dir-a', description: 'x' }],
        { 'Alpha Display': 'mapped-dir' },
        true,
      );
      if (kept.find((s) => s.name === 'Alpha Display')?.dirName !== 'mapped-dir') sub.push('已有映射条目不得被磁盘覆写（补齐仅限缺失，P3-3）');
      // R2-P3-5（round-002 review）：__proto__ 原型污染键防御——effectiveDirNames 必须 null 原型
      //（Object.assign(Object.create(null), …)）。旧 {...} 展开形态下 `effectiveDirNames['__proto__'] =
      // dirName` 命中继承 setter 被静默丢弃 → 引擎 fm 名为 __proto__ 的条目 dirName 缺失 →
      // (dirName ?? name) 键空间分裂双卡。行为可观察断言：单卡合一 + dirName 精确。
      const protoMerged = merge(
        [{ name: '__proto__', description: '', source: 'sdk' }],
        [{ name: '__proto__', dirName: 'dir-evil', description: '磁盘补齐' }],
        {},
        true,
      );
      const protoItems = protoMerged.filter((s) => (s.dirName ?? s.name).toLowerCase() === 'dir-evil');
      if (protoItems.length !== 1) {
        sub.push(`__proto__ 名技能应与磁盘条目按键合一（单卡），实际 ${protoMerged.length} 条（R2-P3-5 原型 setter 吞写）`);
      }
      if (protoMerged.find((s) => s.name === '__proto__')?.dirName !== 'dir-evil') {
        sub.push('引擎 __proto__ 名条目未拿到磁盘 dirName 映射（effectiveDirNames 非隔离原型，R2-P3-5）');
      }
      // 源形钉：改写必须为指令指定的隔离原型形态（行为级红绿由上方两条承担）。
      if (!/Object\.assign\(Object\.create\(null\), userSkillDirNames\)/.test(sharedProjectSkills)) {
        sub.push('effectiveDirNames 未改 Object.assign(Object.create(null), userSkillDirNames)（R2-P3-5 源形）');
      }
    }
    // X-1 底线：isStaleKeyScanReady 维持仅引擎 ready|empty 放行（磁盘兜底绝不误标引擎独有键失效）
    const gate: unknown = sharedMod?.isStaleKeyScanReady;
    if (typeof gate !== 'function') {
      sub.push(`导出 isStaleKeyScanReady 不可用${sharedModErr ? `（模块加载失败：${sharedModErr.slice(0, 120)}）` : ''}`);
    } else {
      const g = gate as (i: { snapshotStatus: string | null | undefined; projectDirsPending: boolean; projectDirsError: string | null | undefined; userSkillDirNamesReady: boolean }) => boolean;
      const ok = { projectDirsPending: false, projectDirsError: null, userSkillDirNamesReady: true };
      if (g({ ...ok, snapshotStatus: 'ready' }) !== true) sub.push('X-1：ready 应放行（既有语义回归）');
      if (g({ ...ok, snapshotStatus: 'empty' }) !== true) sub.push('X-1：empty 应放行（既有语义回归）');
      for (const bad of ['loading', 'degraded', 'error', null, undefined]) {
        if (g({ ...ok, snapshotStatus: bad }) !== false) sub.push(`X-1：snapshotStatus=${String(bad)} 不得放行（磁盘兜底绝不误标失效）`);
      }
    }
    // loadSkillProjectDirs 透传 userSkillsDisk（缺失/异常回退 []）
    const loader: unknown = sharedMod?.loadSkillProjectDirs;
    if (typeof loader !== 'function') {
      sub.push('导出 loadSkillProjectDirs 不可用');
    } else {
      const ld = loader as (fetcher: () => Promise<unknown>) => Promise<{ ok: boolean; userSkillsDisk?: Array<unknown>; userSkillDirNames?: Record<string, string>; userSkillDirNamesTimedOut?: boolean }>;
      const withDisk = await ld(() => Promise.resolve({ dirs: [], userSkillDirNames: {}, userSkillsDisk: [{ name: 'n', dirName: 'd', description: 'x' }] }));
      if (!withDisk.ok || !Array.isArray(withDisk.userSkillsDisk) || withDisk.userSkillsDisk.length !== 1) sub.push('loadSkillProjectDirs 未透传 userSkillsDisk');
      const withoutDisk = await ld(() => Promise.resolve({ dirs: [], userSkillDirNames: {} }));
      if (!withoutDisk.ok || !Array.isArray(withoutDisk.userSkillsDisk) || withoutDisk.userSkillsDisk.length !== 0) sub.push('载荷缺 userSkillsDisk 时应回退 []');
      const timedOut = await ld(() => Promise.resolve({ dirs: [], userSkillDirNamesTimedOut: true }));
      if (!timedOut.ok || timedOut.userSkillDirNamesTimedOut !== true || (timedOut.userSkillsDisk ?? [1]).length !== 0) sub.push('超时载荷应 TimedOut:true + userSkillsDisk 回退 []');
    }
    // 类型层：SkillProjectDirsPayload 附带可选 userSkillsDisk（带磁盘直读兜底注释；窗口 1400 容注释）
    const payAt = cmdTypes.indexOf('export interface SkillProjectDirsPayload');
    const payBody = payAt >= 0 ? cmdTypes.slice(payAt, payAt + 1400) : '';
    if (!payBody.includes('userSkillsDisk?: ProjectDirSkill[]')) sub.push('SkillProjectDirsPayload 缺可选 userSkillsDisk?: ProjectDirSkill[]');
    if (!payBody.includes('磁盘直读')) sub.push('userSkillsDisk 缺磁盘直读兜底用途注释');
    check('⑤', 'P2a-N3/B2：mergeGlobalUserSkills 去重合并/补描述/补新条目/未就绪直映 + X-1 底线 + loadSkillProjectDirs 透传回退 + 载荷类型', sub.length === 0, sub.join('; '));
  }

  // ── 组6 隐患修复 G：command-store.applyGlobalBroadcast + App.vue ──
  console.log('\n=== 组6 广播保护：applyGlobalBroadcast + App.vue 改调 ===');
  {
    const sub: string[] = [];
    const sigAt = commandStore.indexOf('applyGlobalBroadcast(snapshot: SessionCommandSnapshot, activeSession: Session | null');
    if (sigAt < 0) sub.push('缺 applyGlobalBroadcast(snapshot, activeSession, skillOverrides?) 签名');
    else {
      const seg = commandStore.slice(sigAt, commandStore.indexOf('markTransientSession(sessionId', sigAt));
      if (!/snapshot\.status === 'error' \|\| snapshot\.status === 'degraded'/.test(seg)) sub.push('保护分支缺 error|degraded 判定');
      if (!seg.includes('current?.status === \'ready\'')) sub.push('保护分支缺当前 globalSnapshot ready 判定');
      if (!seg.includes('current.commands.length > 0')) sub.push('保护分支缺已有 commands>0 判定');
      if (!seg.includes('snapshot.commands.length === 0')) sub.push('保护分支缺来快照 commands 空判定');
      if (!seg.includes('{ ...current, status: snapshot.status, error: snapshot.error, updatedAt: snapshot.updatedAt }')) {
        sub.push('保护分支未保留既有 commands 仅更新 status/error/updatedAt（与 refreshGlobal 既有保护一致）');
      }
      const fallbackGate = seg.indexOf("snapshot.status === 'ready' || snapshot.status === 'empty'");
      const fallbackCall = seg.indexOf('this.applyGlobalFallback(snapshot, activeSession, skillOverrides)');
      if (fallbackGate < 0 || fallbackCall < 0 || fallbackCall < fallbackGate) sub.push('仅 ready|empty 才调 applyGlobalFallback（防 error/degraded 空广播污染活跃会话命令集）');
    }
    // App.vue 改调
    if (!appVue.includes('commandStore.applyGlobalBroadcast(payload.snapshot, sessionStore.activeSession, configStore.config.skillOverrides)')) {
      sub.push('App.vue onGlobalCommandsChanged 未改调 applyGlobalBroadcast');
    }
    if (/onGlobalCommandsChanged\(\(payload\) => \{\s*commandStore\.globalSnapshot = payload\.snapshot;/.test(appVue)) {
      sub.push('App.vue 仍在广播回调中直接覆写 globalSnapshot（后台失败空广播会清空已有 ready 列表）');
    }
    check('⑥', '隐患 G：applyGlobalBroadcast 保护已有 ready 列表 + 仅 ready|empty 回退 + App.vue 改调', sub.length === 0, sub.join('; '));
  }

  // ── 组7 P2a-N4/B1/N6/C2 + P2b ConfigPage 交互解耦与入口 ──
  console.log('\n=== 组7 ConfigPage 交互解耦 / 刷新解锁 / 添加目录 ===');
  {
    const sub: string[] = [];
    // N4：isActiveScopePending 双分支（项目级永不被全局探针遮挡）
    const gateAt = configPage.indexOf('const isActiveScopePending = computed');
    const gateBody = gateAt >= 0 ? configPage.slice(gateAt, gateAt + 700) : '';
    if (!gateBody) sub.push('缺 isActiveScopePending computed');
    else {
      if (!gateBody.includes("skillScope.value.kind === 'project'")) sub.push('isActiveScopePending 缺项目分支');
      if (!gateBody.includes('projectDirsPending.value && projectDirs.value.length === 0')) sub.push('项目分支应为 projectDirsPending && projectDirs.length===0');
      if (!gateBody.includes('skillProbePending.value && userSkillsDisk.value.length === 0 && projectDirsPending.value')) sub.push('全局分支应为 skillProbePending && 无磁盘数据 && projectDirsPending');
    }
    if (!/const engineGlobalReady = computed/.test(configPage)) sub.push('缺 engineGlobalReady computed（ready|empty）');
    const engineReadyAt = configPage.indexOf('const engineGlobalReady = computed');
    const engineReadyBody = engineReadyAt >= 0 ? configPage.slice(engineReadyAt, engineReadyAt + 260) : '';
    if (!(engineReadyBody.includes("s === 'ready'") && engineReadyBody.includes("s === 'empty'"))) sub.push('engineGlobalReady 应判定 ready|empty');
    if (!configPage.includes('mergeGlobalUserSkills(')) sub.push('userSkills 未改调 mergeGlobalUserSkills（磁盘兜底合并）');
    // 门控字面（J 同步后口径）：统计三卡 / 主列表 / 空态
    if (!configPage.includes('<div v-if="!isActiveScopePending" class="stat-grid">')) sub.push('统计三卡未改由 !isActiveScopePending 门控（项目级被全局探针遮挡根因）');
    if (!configPage.includes('v-if="!isActiveScopePending && visibleSkills.length === 0"')) sub.push('空态网格未改由 !isActiveScopePending 门控');
    const probeGateAt = configPage.indexOf('skill-md-probe');
    if (probeGateAt < 0 || !configPage.slice(probeGateAt - 200, probeGateAt + 200).includes('isActiveScopePending')) {
      sub.push('主列表探测占位未由 isActiveScopePending 门控');
    }
    // B1：全局刷新解锁（仅忙态禁用）
    if (/:disabled="commandStore\.globalRefreshing \|\| skillProbePending"/.test(configPage)) sub.push('刷新按钮仍被 skillProbePending 锁死（探测卡住时无法重试）');
    if (!/:disabled="commandStore\.globalRefreshing"\s*@click="handleGlobalSkillRefresh"/.test(configPage)) sub.push('刷新按钮应仅随 globalRefreshing 禁用并接 handleGlobalSkillRefresh');
    const hAt = configPage.indexOf('async function handleGlobalSkillRefresh');
    const hBody = hAt >= 0 ? configPage.slice(hAt, hAt + 400) : '';
    if (!hBody.includes('Promise.allSettled([commandStore.refreshGlobal(), ensureProjectDirs({ bypassCache: true })])')) {
      sub.push('handleGlobalSkillRefresh 应 Promise.allSettled 并发双刷（refreshGlobal + bypassCache 重拉磁盘）');
    }
    // N4 项目级重新枚举：bypassCache + dir + 忙碌态
    if (!configPage.includes('@click="ensureProjectDirs({ bypassCache: true, dir: activeProjectDir?.path })"')) sub.push('项目级重新枚举未带 bypassCache + dir（坏目录负缓存穿透）');
    const prAt = configPage.indexOf('data-testid="skill-project-refresh"');
    const prRegion = prAt >= 0 ? configPage.slice(Math.max(0, prAt - 300), prAt + 300) : '';
    if (!prRegion || !prRegion.includes(':disabled="projectDirsPending"')) sub.push('项目刷新按钮未随 projectDirsPending 忙态禁用');
    if (!configPage.includes('枚举中…') || !configPage.includes('重新枚举')) sub.push('缺忙碌态文案切换（枚举中…/重新枚举）');
    // N6：添加项目目录入口（跨端选择器，严禁 dialog.showOpenDialog）
    if (!configPage.includes("openFilePicker({ mode: 'directory', title: '添加项目目录以扫描 Skill' })")) sub.push('缺「添加项目目录」入口（fsPickerStore 跨端选择器）');
    if (/showOpenDialog\s*\(/.test(configPage)) sub.push('严禁 dialog.showOpenDialog 原生对话框调用（Electron 与网页版一致）');
    if (!configPage.includes('addRecentWorkspace(r.dir)') && !configPage.includes('await window.claudeLink.addRecentWorkspace')) sub.push('选中目录后未写入最近工作区');
    const addAt = configPage.indexOf('async function onAddSkillProjectDir');
    const addBody = addAt >= 0 ? configPage.slice(addAt, addAt + 900) : '';
    if (!addBody.includes('ensureProjectDirs({ bypassCache: true })')) sub.push('添加目录后未以 bypassCache 重拉项目清单');
    if (!addBody.includes("skillScope.value = { kind: 'project', path: matched.path }")) sub.push('新目录入列后未自动切到该作用域');
    // P1-2（fix-r1 round-001）：错误条「重试引擎探测」改走 handleGlobalSkillRefresh——原
    // ensureGlobalSnapshot 被 60s 节流与 globalFallback 非空守卫双重封死（探测失败后点击无效）；
    // 函数名保留（tdd-skill-probe-retry ⑦ 接线零破坏）+ 按钮随忙态禁用防重复触发。
    const retryFnAt = configPage.indexOf('function retryGlobalSnapshot');
    const retryFnBody = retryFnAt >= 0 ? configPage.slice(retryFnAt, retryFnAt + 300) : '';
    if (!retryFnBody.includes('void handleGlobalSkillRefresh()')) sub.push('retryGlobalSnapshot 未改调 void handleGlobalSkillRefresh()（节流/非空守卫封死重试无效，P1-2）');
    if (retryFnBody.includes('ensureGlobalSnapshot')) sub.push('retryGlobalSnapshot 仍走 ensureGlobalSnapshot（P1-2 回归）');
    const retryBtnAt = configPage.indexOf('class="snap-status__retry"');
    const retryBtnRegion = retryBtnAt >= 0 ? configPage.slice(Math.max(0, retryBtnAt - 500), retryBtnAt + 300) : '';
    if (!retryBtnRegion.includes('@click="retryGlobalSnapshot"')) sub.push('「重试引擎探测」按钮缺 @click=retryGlobalSnapshot（P1-2 接线回归）');
    if (!retryBtnRegion.includes(':disabled="commandStore.globalRefreshing"')) sub.push('「重试引擎探测」按钮缺忙态 :disabled（刷新中重复触发，P1-2）');
    // P2-2（fix-r1 round-001）：select 受控 :value 绑定 + 移除 option 多余 :selected（下拉选择一次
    // 后控件回显与 rail/幽灵回退脱节的根因）。锚点取 class 属性（模板 select 标签为多行属性形态）。
    const selAt = configPage.indexOf('class="skill-scope-select"');
    const selRegion = selAt >= 0 ? configPage.slice(selAt, selAt + 800) : '';
    if (!selRegion) sub.push('缺 skill-scope-select（P2-2）');
    else {
      if (!selRegion.includes(`:value="skillScope.kind === 'global' ? '__global__' : (activeProjectDir?.path ?? '__global__')"`)) sub.push('select 未受控绑定 :value（下拉一次后与 rail/回退脱节，P2-2）');
      if (/selected=/.test(selRegion)) sub.push('option 仍带 :selected（受控 :value 下多余且致回显脱节，P2-2）');
    }
    // P2-3（fix-r1 round-001）：userSkillsDisk 写入移入非超时 else 分支（超时拍不得清空磁盘直读卡片）。
    const ensAt2 = configPage.indexOf('async function ensureProjectDirs');
    const ensBody2 = ensAt2 >= 0 ? configPage.slice(ensAt2, ensAt2 + 1500) : '';
    const ifToAt = ensBody2.indexOf('if (r.userSkillDirNamesTimedOut)');
    const elseToAt = ifToAt >= 0 ? ensBody2.indexOf('} else {', ifToAt) : -1;
    const diskWriteAt = ensBody2.indexOf('userSkillsDisk.value = r.userSkillsDisk;');
    if (ifToAt < 0 || elseToAt < 0 || diskWriteAt < 0) sub.push('ensureProjectDirs 超时分支/磁盘写入结构缺失（P2-3）');
    else if (diskWriteAt < elseToAt) sub.push('userSkillsDisk 写入仍在超时判定之前（超时拍清空磁盘直读卡片，P2-3）');
    // P3-5（fix-r1 round-001）：添加目录失败兜底 + 修正 else 文案（collectSkillProjectDirs 收录
    // 无 skill 目录；R3-F2/M-A-3 修正归因：addRecentWorkspace 置顶保留 + mergeProjectDirs 无上限
    // 裁剪，「超展示上限」对刚添加目录不可达——满 12 条顶出的是最早条目，新目录始终可见）。
    const addFnAt2 = configPage.indexOf('async function onAddSkillProjectDir');
    // 窗宽 1600（fix-r3 round-003 A-备-1：原 1200 实测余量仅 ~117 字符，防函数头部再插入 ≥119 字符时误红；锚点与断言不动）。
    const addFnBody2 = addFnAt2 >= 0 ? configPage.slice(addFnAt2, addFnAt2 + 1600) : '';
    if (!addFnBody2.includes('try {') || !addFnBody2.includes('catch (')) sub.push('onAddSkillProjectDir 缺 try/catch 失败兜底（P3-5）');
    if (!addFnBody2.includes('已加入工作区列表，但未在当前项目清单中加载（可能目录不可访问）')) sub.push('else 分支提示文案与收录语义不符（P3-5/R3-F2 归因修正）');
    if (addFnBody2.includes('超过展示上限')) sub.push('toast 保留对刚添加目录不可达的「超展示上限」归因（R3-F2/M-A-3 回归）');
    // A-M1（fix-r2 round-002）：ensureProjectDirs 返回值化——代际守卫丢弃过期载荷时 return false；
    // onAddSkillProjectDir 接收返回值，false 走中性文案（不再把竞态让位误归因「不可访问/超上限」）
    // 并跳过作用域切换（载荷未落，切换无意义）；landed=true 的未命中路 P3-5 文案保持（上方钉）。
    if (!/async function ensureProjectDirs\(opts\?: \{ bypassCache\?: boolean; dir\?: string \}\): Promise<boolean>/.test(configPage)) {
      sub.push('ensureProjectDirs 签名未改返 Promise<boolean>（A-M1）');
    }
    if (!configPage.includes('if (requestId !== projectDirsRequestId) return false;')) {
      sub.push('代际守卫丢弃分支未 return false（A-M1 discarded 判定）');
    }
    if (!configPage.includes('landed = await ensureProjectDirs({ bypassCache: true })')) {
      sub.push('onAddSkillProjectDir 未接收 ensureProjectDirs 返回值（A-M1 接线）');
    }
    if (!configPage.includes("showToast('已加入工作区列表，清单刷新中，请稍后查看')")) {
      sub.push('缺代际丢弃中性文案 toast（A-M1）');
    }
    // P3-3 模板面（fix-r1 round-001）：skill-card v-for :key 改 composite（同名双卡 :key 碰撞）。
    if (!configPage.includes(':key="`${skillKey(skill)}::${skill.name}`"')) sub.push('skill-card v-for :key 未改 `${skillKey(skill)}::${skill.name}` composite 键（P3-3）');
    const vforAt = configPage.indexOf('v-for="skill in visibleSkills"');
    if (vforAt >= 0 && configPage.slice(vforAt, vforAt + 400).includes(':key="skill.name"')) sub.push('v-for 仍用 :key="skill.name"（P3-3 回归）');
    // C2：作用域代际守卫仍在（快枚举不被慢枚举回踩）
    if (!/requestId\s*!==\s*projectDirsRequestId/.test(configPage)) sub.push('缺项目目录请求代际守卫（P2a-C2 既有防线回归）');
    // 状态提示条四层徽标
    if (!configPage.includes('已与引擎同步 ·')) sub.push('缺「已与引擎同步 · HH:mm:ss」徽标');
    if (!configPage.includes('本地磁盘直读（引擎后台同步中…）')) sub.push('缺「本地磁盘直读（引擎后台同步中…）」层');
    if (!configPage.includes('正在从 Claude Code 引擎探测全局 Skill…')) sub.push('缺「正在从 Claude Code 引擎探测全局 Skill…」层');
    if (!configPage.includes('重试引擎探测')) sub.push('error/degraded 态缺醒目「重试引擎探测」按钮');
    check('⑦', 'P2a-N4/B1/N6/C2 + P2b：isActiveScopePending 解耦 / 刷新解锁 / 添加目录入口 / 四层状态徽标 / 代际守卫', sub.length === 0, sub.join('; '));
  }

  // ── 组8 P2b-N1/B1/E1：方案 C 视觉契约 ──
  console.log('\n=== 组8 P2b 方案 C 视觉契约（语义 token / reduced-motion / 防溢出） ===');
  {
    const sub: string[] = [];
    // N1：零硬编码紫色 + 新样式语义变量
    if (configPage.includes('#7C5CFC') || configPage.includes('#5F3DC4')) sub.push('Skill 页仍存在硬编码项目紫 #7C5CFC/#5F3DC4（须统一语义变量）');
    if (!configPage.includes('var(--color-info-strong)')) sub.push('项目作用域色未统一到语义变量 var(--color-info-strong)');
    const ovAt = configPage.indexOf('.skill-overview-card {');
    const ovBody = ovAt >= 0 ? configPage.slice(ovAt, ovAt + 320) : '';
    if (!ovBody) sub.push('缺 .skill-overview-card 总览卡样式');
    else {
      if (!ovBody.includes('border-radius: 16px')) sub.push('总览卡 border-radius 应为 16px（方案 C）');
      if (!ovBody.includes('var(--color-panel)')) sub.push('总览卡背景应为 var(--color-panel)');
      if (!ovBody.includes('var(--color-border)')) sub.push('总览卡描边应为 var(--color-border)');
    }
    // P3-4（fix-r1 round-001）：总览卡内同步条 flex-wrap: wrap（1050–1200px 关自动同步长提示撑破右栏根因）。
    const obBarAt = configPage.indexOf('.skill-overview-card .skill-sync-bar');
    const obBarBody = obBarAt >= 0 ? configPage.slice(obBarAt, obBarAt + 300) : '';
    if (!obBarBody) sub.push('缺 .skill-overview-card .skill-sync-bar 覆盖样式（P3-4）');
    else {
      if (!obBarBody.includes('flex-wrap: wrap')) sub.push('.skill-overview-card .skill-sync-bar 未改 flex-wrap: wrap（P3-4）');
      if (obBarBody.includes('nowrap')) sub.push('.skill-overview-card .skill-sync-bar 仍 nowrap（P3-4 回归）');
    }
    const gridAt = configPage.indexOf('.skill-grid {');
    const gridBody = gridAt >= 0 ? configPage.slice(gridAt, gridAt + 200) : '';
    if (!gridBody.includes('grid-template-columns: repeat(3, minmax(0, 1fr))')) sub.push('卡片网格应 3 列 repeat(3, minmax(0, 1fr))（中屏 2 列/窄屏 1 列）');
    if (!/\.skill-grid\s*\{[\s\S]{0,220}\}\s*@media[\s\S]{0,300}repeat\(2, minmax\(0, 1fr\)\)/.test(configPage)) sub.push('缺中屏 2 列断点');
    const monoAt = configPage.indexOf('.skill-card__monogram {');
    const monoBody = monoAt >= 0 ? configPage.slice(monoAt, monoAt + 320) : '';
    if (!monoBody) sub.push('缺 34×34 首字母软底图标章样式（skill-card__monogram）');
    else {
      if (!monoBody.includes('width: 34px') || !monoBody.includes('height: 34px')) sub.push('首字母章应为 34×34px（方案 C）');
      if (!monoBody.includes('var(--color-accent)') || !monoBody.includes('var(--color-accent-strong)')) sub.push('首字母章配色应走 accent 语义变量');
    }
    const cardAt = configPage.indexOf('.skill-card {');
    const cardBody = cardAt >= 0 ? configPage.slice(cardAt, cardAt + 420) : '';
    if (!cardBody.includes('border-radius: 14px')) sub.push('单卡 border-radius 应为 14px（方案 C）');
    if (!/\.skill-card:hover[\s\S]{0,200}transform: translateY\(-2px\)/.test(configPage)) sub.push('缺悬停轻抬升（translateY(-2px) + 阴影）');
    // B1：reduced-motion 停动效 + 原生可聚焦控件
    const rmAt = configPage.indexOf('@media (prefers-reduced-motion: reduce)');
    const rmCount = configPage.split('@media (prefers-reduced-motion: reduce)').length - 1;
    const rmBody = rmAt >= 0 ? configPage.slice(configPage.indexOf('@media (prefers-reduced-motion: reduce)', configPage.indexOf('.skill-card:hover')) , configPage.indexOf('.skill-card:hover') + 1200) : '';
    if (!(rmCount >= 2 && rmBody.includes('.skill-card:hover') && rmBody.includes('transform: none'))) sub.push('prefers-reduced-motion 下未停用卡面抬升（P2b-B1）');
    if (!/@media \(prefers-reduced-motion: reduce\) \{[\s\S]{0,200}\.skill-sync-bar__now--busy svg \{[\s\S]{0,80}animation:\s*none/.test(configPage)) sub.push('prefers-reduced-motion 下未停用刷新旋转（既有契约回归）');
    for (const ctrl of ['data-testid="skill-refresh-button"', 'data-testid="skill-project-refresh"', 'class="skill-scope-select"', 'skill-md-rail__add']) {
      if (!configPage.includes(ctrl)) sub.push(`缺可聚焦交互控件：${ctrl}`);
    }
    if (!configPage.includes('aria-label="切换 Skill 作用域"')) sub.push('作用域下拉缺 aria-label（键盘可达性）');
    // E1：长名/长描述防溢出
    const titleAt = configPage.indexOf('.skill-card__title {');
    const titleBody = titleAt >= 0 ? configPage.slice(titleAt, titleAt + 160) : '';
    if (!titleBody.includes('min-width: 0')) sub.push('卡片标题列缺 min-width: 0（长名挤出开关视口，P2b-E1）');
    if (!/\.skill-card__name\s*\{[\s\S]{0,220}(word-break|overflow-wrap)/.test(configPage)) sub.push('卡片名缺长词断行（word-break/overflow-wrap）');
    if (!/\.skill-card__desc\s*\{[\s\S]{0,320}-webkit-line-clamp:\s*3/.test(configPage)) sub.push('卡片描述应 3 行省略（方案 C 中部 2–3 行）');
    check('⑧', 'P2b-N1/B1/E1：零硬编码紫/语义 token/总览卡 16px/3 列网格/34px 章/14px 卡/reduced-motion/防溢出', sub.length === 0, sub.join('; '));
  }

  // ── 组9 IPC 总量与 Git 通道红线（Wave 2 P4b 已实施——原「P4b 前」交接钉同步为「P4b 后」形态）──
  console.log('\n=== 组9 IPC 总量红线：regInvokeHandler=99 / API=129 / GIT_BRANCH 三通道在场 ===');
  {
    const sub: string[] = [];
    const handlerCount = (ipcHandlers.match(/regInvokeHandler\(/g) ?? []).length;
    if (handlerCount !== 99) sub.push(`regInvokeHandler 总数应为 99（P4b 新增 GIT_BRANCH_* 三 handler），实际 ${handlerCount}`);
    if (!ipcHandlers.includes('GIT_BRANCH_LIST') || !ipcHandlers.includes('GIT_BRANCH_SWITCH') || !ipcHandlers.includes('GIT_BRANCH_CREATE')) sub.push('ipc-handlers 缺 GIT_BRANCH_* 三通道（P4b）');
    // fix-r2 F2：GIT_BRANCH_LIST 对 workingDir=null 直走模块降级（模块契约 {ok:true,isRepo:false,reason:'no-dir'}），
    // 不再返回 ok:false 让组件对 null 白跑一趟 invoke；非 null 仍过 isGitBranchAllowedDir 白名单。
    const listHandlerAt = ipcHandlers.indexOf('regInvokeHandler(IPC_CHANNELS.GIT_BRANCH_LIST');
    const listHandlerRegion = listHandlerAt >= 0 ? ipcHandlers.slice(listHandlerAt, ipcHandlers.indexOf('regInvokeHandler(IPC_CHANNELS.GIT_BRANCH_SWITCH')) : '';
    if (!listHandlerRegion.includes('if (workingDir === null) return listGitBranches(null);')) {
      sub.push('GIT_BRANCH_LIST 未对 workingDir=null 直走模块降级（fix-r2 F2）');
    }
    // fix-r2 F3：runGitRaw stderr 与 stdout 复用同款 decode helper（U+FFFD 占比>5% 重解 latin1）
    const changesPanelSrc = readRel('src/main/modules/changes-panel.ts');
    if (!changesPanelSrc.includes('decode(stderrBuf')) sub.push('changes-panel stderr 未复用 decode helper（fix-r2 F3）');
    if (!preloadApi.includes('129 个方法')) sub.push('ClaudeLinkAPI 方法总数注释应为 129（P4b +3）');
    if (!/listGitBranches|switchGitBranch|createGitBranch/.test(preloadApi)) sub.push('preload 缺 Git 分支 API（P4b）');
    // P3-1（fix-r1 round-001）：README invoke 总数同步（99 regInvokeHandler + 2 注册表 + 7 裸 handle = 108）。
    const readme = readRel('README.md');
    if (!readme.includes('全进程共 108 个 invoke')) sub.push('README 未同步「全进程共 108 个 invoke」总计（P3-1）');
    if (readme.includes('105 个 invoke')) sub.push('README 仍写「105 个 invoke」（P3-1）');
    // P2-8（fix-r1 round-001）：本点申报清单内源码零本机盘符绝对路径残留（只读扫描）。
    const pSkillsMainSrc = readRel('src/main/modules/project-skills.ts');
    const pSkillsSharedSrc = readRel('src/shared/project-skills.ts');
    for (const [nm, txt] of [
      ['sdk-backend', sdkBackend],
      ['ipc-handlers', ipcHandlers],
      ['project-skills(main)', pSkillsMainSrc],
      ['project-skills(shared)', pSkillsSharedSrc],
      ['ConfigPage', configPage],
    ] as const) {
      if (/D:\\software|C:\\Users/i.test(txt)) sub.push(`${nm} 仍残留本机盘符绝对路径（P2-8）`);
    }
    check('⑨', '红线：regInvokeHandler 恒 99 / ClaudeLinkAPI 恒 129 / GIT_BRANCH_* 三通道在场 + README 108 invoke（P3-1）+ 申报清单零本机路径（P2-8）', sub.length === 0, sub.join('; '));
  }

  // ── 组10/11/12 R2-P3-6 真实运行时行为（真实驱动探针生命周期，禁止只断言源码字符串）──
  // 夹具：Module._load 桩（electron/connection/session-repo）+ __setSdkQueryFactoryForTest 假 query
  // 工厂（FIFO 场景队列）+ push-bus web sink 广播观测 + 真实 refreshGlobalCommands / 真实
  // SKILL_PROJECT_DIRS_GET handler（ipc-registry.invokeFromWeb 同一闭包）。用毕恢复 _load/工厂/sink。
  console.log('\n=== 组10 P1-1/R2-P3-1 真实探针生命周期：主链路三态 + 构建异常精确文案 ===');
  await runProbeRuntimeGroups();

  console.log(`\n[P2 Skill 探测修复与方案 C 契约] 通过 ${pass} / 失败 ${fail}`);
  process.exit(fail === 0 ? 0 : 1);
}

// ── 运行时夹具（R2-P3-6）──────────────────────────────────────────────
// 可控假 query：mode 驱动五种真实形态——eof（流提前结束无 init）/ reject（spawn 后流抛错）/ ok
// （init + supportedCommands 正常返回）/ hang-ok（release 后才 init+apply，供重叠刷新编排）/
// no-sc（无 supportedCommands 方法）/ sc-throw（supportedCommands 抛错）。release 由测试显式放行。
interface FakeQueryCfg {
  mode: 'eof' | 'reject' | 'ok' | 'hang-ok' | 'no-sc' | 'sc-throw';
  cmds?: unknown[];
  reason?: string;
  release?: { resolve: () => void; promise: Promise<void> };
}
function makeDeferred(): { resolve: () => void; promise: Promise<void> } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => { resolve = r; });
  return { resolve, promise };
}
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
function buildFakeQuery(cfg: FakeQueryCfg): Record<string, unknown> {
  const release = cfg.release;
  const q: Record<string | symbol, unknown> = {};
  q[Symbol.asyncIterator] = async function* (): AsyncGenerator<Record<string, unknown>, void> {
    if (release) await release.promise;
    if (cfg.mode === 'eof') return; // EOF：流提前结束无 system/init
    if (cfg.mode === 'reject') throw new Error(cfg.reason ?? 'fake-stream-reject');
    yield { type: 'system', subtype: 'init', slash_commands: [] };
  };
  q.interrupt = async (): Promise<void> => {};
  if (cfg.mode === 'ok' || cfg.mode === 'hang-ok') {
    q.supportedCommands = async (): Promise<unknown[]> => cfg.cmds ?? [{ name: 'fake-cmd' }];
  } else if (cfg.mode === 'sc-throw') {
    q.supportedCommands = async (): Promise<unknown[]> => { throw new Error(cfg.reason ?? 'fake-sc-throw'); };
  } // no-sc：不暴露 supportedCommands 方法
  return q;
}

async function runProbeRuntimeGroups(): Promise<void> {
  const Module = require('module') as { _load: (req: string, parent: unknown, isMain: boolean) => unknown };
  const tmpUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'clink-r2-probe-rt-'));
  process.env.CLAUDE_LINK_TEST_USERDATA = tmpUserData;

  const fakeStmt = {
    run: () => ({ lastInsertRowid: 1, changes: 1 }),
    all: () => [] as unknown[],
    get: () => undefined,
    finalize(): void { /* no-op */ },
  };
  const fakeDb = {
    prepare: () => fakeStmt,
    transaction: (fn: () => unknown) => fn,
    pragma: () => undefined,
    exec: () => undefined,
    close(): void { /* no-op */ },
  };
  const fakeConnection = { getConnection: () => fakeDb, closeConnection: (): void => {} };

  const sessionRepoStub: Record<string, (...a: unknown[]) => unknown> = {
    getSession: () => null,
    listWorkingDirCounts: () => [],
    listRecentWorkingDirs: () => [],
    updateCliSessionId: () => null,
    updateLastContext: () => null,
    updateLastContextWindow: () => null,
    updateLastContextUsed: () => null,
  };
  let getSessionThrows: string | null = null;

  const electronStub: Record<string, unknown> = {
    app: {
      getPath: () => tmpUserData,
      getName: () => 'claude-link-test',
      getVersion: () => '0.0.0-tdd',
      setAppUserModelId: (): void => {},
      isReady: () => true,
      on: (): void => {},
      whenReady: () => Promise.resolve(),
    },
    safeStorage: { isEncryptionAvailable: () => false, encryptString: () => Buffer.alloc(0), decryptString: () => '' },
    Notification: class { static isSupported(): boolean { return false; } show(): void { /* no-op */ } },
    ipcMain: { handle: (): void => {}, on: (): void => {} },
    clipboard: { writeText: (): void => {}, readText: () => '' },
    shell: { openExternal: () => Promise.resolve(), showItemInFolder: (): void => {}, openPath: () => Promise.resolve('') },
    BrowserWindow: class {},
    dialog: { showOpenDialog: () => Promise.resolve({ canceled: true }), showSaveDialog: () => Promise.resolve({ canceled: true }) },
  };

  const origLoad = Module._load;
  Module._load = function (this: unknown, req: string): unknown {
    if (req === 'electron') return electronStub;
    if (/[\\/]connection$/.test(req)) return fakeConnection;
    if (/[\\/]session-repo$/.test(req)) {
      return new Proxy(sessionRepoStub, {
        get(t, k): unknown {
          if (k === 'getSession' && getSessionThrows) throw new Error(getSessionThrows);
          return (t as Record<string, unknown>)[k as string];
        },
      });
    }
    return origLoad.apply(this, arguments as unknown as Parameters<typeof Module._load>);
  };

  let qQueue: FakeQueryCfg[] = [];
  let sdk: any = null;
  let pushBus: any = null;
  let registry: any = null;
  const win = { webContents: { send: (): void => {} }, isDestroyed: () => false };

  try {
    sdk = require(path.join(repoRoot, 'src', 'main', 'modules', 'sdk-backend.ts'));
    const { saveConfig } = require(path.join(repoRoot, 'src', 'main', 'modules', 'config-manager.ts'));
    saveConfig({ cliPath: process.execPath });
    sdk.__setSdkQueryFactoryForTest(async () => buildFakeQuery(qQueue.shift() ?? { mode: 'eof' }));

    pushBus = require(path.join(repoRoot, 'src', 'main', 'modules', 'push-bus.ts'));
    const broadcasts: Array<{ channel: string; args: unknown[] }> = [];
    pushBus.setWebPushSink((ch: string, args: unknown[]) => { broadcasts.push({ channel: ch, args }); });

    registry = require(path.join(repoRoot, 'src', 'main', 'modules', 'sdk-command-registry.ts'));
    const IPC = require(path.join(repoRoot, 'src', 'shared', 'types', 'ipc.ts')).IPC_CHANNELS;

    // ── 组10 P1-1 主链路 + R2-P3-1 构建异常精确文案 ──
    {
      // ⑩-1 成功主链路：init → apply 成功 → registry 写入 + 广播 ready + 快照返回命令
      const before = broadcasts.length;
      qQueue = [{ mode: 'ok', cmds: [{ name: 'uniq-a1-cmd', description: 'A1 成功主链路命令' }] }];
      const r1 = await sdk.refreshGlobalCommands(win);
      const gb1 = registry.sdkCommandRegistry.getGlobalFallback();
      const newB = broadcasts.slice(before).filter((b) => b.channel === IPC.COMMANDS_GLOBAL_CHANGED);
      const snap1 = (newB[0]?.args?.[0] as { snapshot?: { status?: string; commands?: Array<{ name: string }> } } | undefined)?.snapshot;
      const s10: string[] = [];
      if (r1.status !== 'ready') s10.push(`成功主链路应返 ready 快照，实际 ${r1.status}${r1.error ? `（${r1.error}）` : ''}`);
      if (!r1.commands.some((c: { name: string }) => c.name === 'uniq-a1-cmd')) s10.push('成功主链路快照缺本次探测命令 uniq-a1-cmd');
      if (gb1?.status !== 'ready' || !gb1.commands.some((c: { name: string }) => c.name === 'uniq-a1-cmd')) {
        s10.push('成功主链路未写入 sdkCommandRegistry 全局兜底（P1-1 setGlobalFallback）');
      }
      if (newB.length < 1 || snap1?.status !== 'ready' || !snap1.commands?.some((c) => c.name === 'uniq-a1-cmd')) {
        s10.push('成功主链路未广播 COMMANDS_GLOBAL_CHANGED ready 快照（P1-1 emitGlobalCommandsChanged）');
      }
      check('⑩-1', 'P1-1 成功主链路（真实驱动）：registry 写入 + COMMANDS_GLOBAL_CHANGED ready 广播 + 快照携带命令', s10.length === 0, s10.join('; '));
      registry.sdkCommandRegistry.clearGlobalFallback();

      // ⑩-2 缺 supportedMethods → apply ok:false → 终态广播 + 精确 error（非笼统文案）
      const before2 = broadcasts.length;
      qQueue = [{ mode: 'no-sc' }];
      const r2 = await sdk.refreshGlobalCommands(win);
      const b2 = broadcasts.slice(before2).filter((b) => b.channel === IPC.COMMANDS_GLOBAL_CHANGED);
      const snap2 = (b2[0]?.args?.[0] as { snapshot?: { status?: string; error?: string } } | undefined)?.snapshot;
      const s102: string[] = [];
      if (r2.status !== 'error') s102.push(`缺 supportedCommands 应回落 error 终态，实际 ${r2.status}`);
      if (!(r2.error ?? '').includes('SDK 未暴露 supportedCommands')) {
        s102.push(`失败终态应精确复用 apply 失败原因，实际「${r2.error}」（P1-1）`);
      }
      if (b2.length < 1 || snap2?.status !== 'error' || (snap2.error ?? '') !== r2.error) {
        s102.push('失败路未广播 COMMANDS_GLOBAL_CHANGED error 终态快照（与 finally 广播同源，P1-1/P2-5）');
      }
      check('⑩-2', 'P1-1 缺 supportedCommands：真实驱动 → ok:false 落终态 + 精确 error + 广播同源', s102.length === 0, s102.join('; '));

      // ⑩-3 supportedCommands 抛错 → 精确原因进终态
      qQueue = [{ mode: 'sc-throw', reason: 'SC-EXPLODED-R2TDD-XYZ' }];
      const r3 = await sdk.refreshGlobalCommands(win);
      check('⑩-3', 'P1-1 supportedCommands 抛错：真实驱动 → 终态 error 携带精确异常原因', r3.status === 'error' && (r3.error ?? '').includes('SC-EXPLODED-R2TDD-XYZ'), `实际 status=${r3.status} error=${r3.error}`);

      // ⑩-4 R2-P3-1：buildProbeSdkOptions 构建 throw（sessionRepo.getSession 注入抛错）→
      // failureReason 必须进终态文案（旧实现退化为「全局命令探测未能获取初始化响应」笼统兜底）。
      qQueue = [{ mode: 'ok' }]; // 构建在 spawn 前抛错，工厂不应被消费
      getSessionThrows = 'BPS-EXPLODED-R2TDD-QQQ';
      const r4 = await sdk.refreshGlobalCommands(win);
      getSessionThrows = null;
      check('⑩-4', 'R2-P3-1 构建探测选项 throw：真实驱动 → failureReason 进终态文案（非笼统兜底）', r4.status === 'error' && (r4.error ?? '').includes('BPS-EXPLODED-R2TDD-QQQ'), `实际 error=${r4.error}`);
      registry.sdkCommandRegistry.clearGlobalFallback();
    }

    // ── 组11 R2-P2-1 两场景 + 接替守卫回归钉 ──
    console.log('\n=== 组11 R2-P2-1 真实重叠刷新：3 路链式 superseded + 快后继先失败清槽 ===');
    {
      // ⑪-1 3 路链式 superseded（R1→R2→R3 重叠刷新）：R1 被转等至 R2 后又被 R3 接替——最终必须
      // 拿到第 3 路真实结果（ready + uniq-c3-final），不得在 R2 静默落定时返假错误。
      const rel1 = makeDeferred();
      const rel2 = makeDeferred();
      const rel3 = makeDeferred();
      qQueue = [
        { mode: 'eof', release: rel1 },
        { mode: 'eof', release: rel2 },
        { mode: 'hang-ok', release: rel3, cmds: [{ name: 'uniq-c3-final', description: '第三代终态' }] },
      ];
      const f1 = sdk.refreshGlobalCommands(win);
      await sleep(15);
      const f2 = sdk.refreshGlobalCommands(win); // R2 接替 R1（记录 supersededBy 链）
      await sleep(15);
      rel1.resolve(); // R1 EOF → 转等 R2（此刻 R2 仍活跃）
      await sleep(30);
      const f3 = sdk.refreshGlobalCommands(win); // R3 接替 R2
      await sleep(15);
      rel2.resolve(); // R2 EOF → 旧单次 if 形态在此返假错误（R3 仍在探测、registry 为空）
      await sleep(20);
      rel3.resolve(); // R3 init+apply → 第三代命令落 registry
      const r11 = await f1;
      const r12 = await f2;
      const r13 = await f3;
      const s11: string[] = [];
      if (r11.status !== 'ready' || !r11.commands.some((c: { name: string }) => c.name === 'uniq-c3-final')) {
        s11.push(`R1 应沿接替链追至 R3 终态（ready + uniq-c3-final），实际 status=${r11.status} error=${r11.error ?? ''}`);
      }
      if (r12.status !== 'ready' || !r12.commands.some((c: { name: string }) => c.name === 'uniq-c3-final')) {
        s11.push(`R2 转等终态失败：status=${r12.status} error=${r12.error ?? ''}`);
      }
      if (r13.status !== 'ready') s11.push(`R3 自身应 ready：status=${r13.status}`);
      check('⑪-1', 'R2-P2-1 场景① 3 路链式 superseded：真实驱动 → 全部刷新沿链拿到第 3 路结果不返假错', s11.length === 0, s11.join('; '));
      registry.sdkCommandRegistry.clearGlobalFallback();

      // ⑪-2 快后继先失败清槽（globalProbe 已为 null）→ 慢探针唤醒仍沿 supersededBy 拿精确 terminalError
      const relSlow = makeDeferred();
      qQueue = [
        { mode: 'eof', release: relSlow },
        { mode: 'reject', reason: 'TERMINAL-ERR-R2TDD-快后继-UNIQ42' },
      ];
      const fD1 = sdk.refreshGlobalCommands(win);
      await sleep(15);
      const fD2 = sdk.refreshGlobalCommands(win);
      const rD2 = await fD2;
      relSlow.resolve(); // 慢探针在后继失败清槽之后才落定
      const rD1 = await fD1;
      const s112: string[] = [];
      if (!(rD2.error ?? '').includes('TERMINAL-ERR-R2TDD-快后继-UNIQ42')) {
        s112.push(`快后继自身终态应携带精确原因，实际「${rD2.error}」`);
      }
      if (!(rD1.error ?? '').includes('TERMINAL-ERR-R2TDD-快后继-UNIQ42')) {
        s112.push(`慢探针唤醒后应沿 supersededBy 拿精确 terminalError，实际「${rD1.error}」（R2-P2-1 场景②：globalProbe 已清槽）`);
      }
      check('⑪-2', 'R2-P2-1 场景② 快后继先失败清槽：真实驱动 → 慢探针沿链拿精确 terminalError', s112.length === 0, s112.join('; '));

      // ⑪-3 接替守卫回归钉（fix-r2 F1 同语义，真实驱动）：被接替旧探针迟到 reject 不得污染新轮
      // 成功——旧探针 reject 到达时新探针已重置旗标，守卫缺失会把成功新探测误报为 error。
      const relLate = makeDeferred();
      const relNew = makeDeferred();
      qQueue = [
        { mode: 'reject', reason: 'LATE-REJ-R2TDD-SUP', release: relLate },
        { mode: 'hang-ok', release: relNew, cmds: [{ name: 'uniq-guard-new', description: '新轮成功' }] },
      ];
      const fG1 = sdk.refreshGlobalCommands(win);
      await sleep(15);
      const fG2 = sdk.refreshGlobalCommands(win); // 接替旧探针（其迟后 reject 将被守卫吞掉）
      await sleep(20);
      relLate.resolve(); // 旧探针迟到失败（catch 守卫：superseded → 不落旗标）
      await sleep(20);
      relNew.resolve(); // 新探针成功
      const rG1 = await fG1;
      const rG2 = await fG2;
      const s113: string[] = [];
      if (rG1.status !== 'ready' || !rG1.commands.some((c: { name: string }) => c.name === 'uniq-guard-new')) {
        s113.push(`旧刷新转等新探针应 ready：status=${rG1.status} error=${rG1.error ?? ''}`);
      }
      if (rG2.status !== 'ready' || !rG2.commands.some((c: { name: string }) => c.name === 'uniq-guard-new')) {
        s113.push(`新轮成功被旧探针迟到失败污染：status=${rG2.status} error=${rG2.error ?? ''}（fix-r2 F1 守卫回归）`);
      }
      if (sdk.isGlobalProbeFailed() === true) s113.push('isGlobalProbeFailed 应为 false（被接替旧探针失败不得置全局错误态）');
      check('⑪-3', '接替守卫回归钉（真实驱动）：被接替旧探针迟到 reject 不污染新轮成功', s113.length === 0, s113.join('; '));
      registry.sdkCommandRegistry.clearGlobalFallback();
    }

    // ── 组11-B R2-P2-1 双守卫运行时注入（R3-F1/M-A-1，真实驱动 refreshGlobalCommands while 转接链）──
    // 经 __getGlobalProbeEntryForTest 取真实活跃 entry 注入链异常形态（真实代码不可达），断言有限跳
    // 终止 + 就地以当前 decided 判定。计跳手段：把 entry.donePromise 换成计跳 thenable——while 每经
    // `await decided.donePromise` 触发一次 then 计一跳；break 守卫（next===decided / !next）在 await
    // 之前，正确实现下自环/断链用例计 0 跳。注：R1 已在 `await entry.donePromise`（真实 promise）上
    // 挂起后才做替换，replace 只影响 while 循环内的读取，探针 finally 的 resolveDone 走闭包不受影响。
    console.log('\n=== 组11-B R2-P2-1 双守卫注入：自环 / 二节点环 / 断链（真实驱动） ===');
    {
      // 3s 看门狗：正确实现毫秒级返回；双守卫全失时 while 退化为对已落定 promise 的微任务无限自旋
      //（饿死事件循环、进程级挂死）——该极端形态由看门狗判 hung 红，单守卫退化由计跳断言红（不悬挂）。
      const withWatchdog = async <T>(p: Promise<T>, ms = 3000): Promise<{ hung: boolean; value?: T; error?: string }> => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const value = await Promise.race([
            p,
            new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error('R3F1-WATCHDOG-HANG')), ms); }),
          ]);
          clearTimeout(timer);
          return { hung: false, value };
        } catch (e) {
          clearTimeout(timer);
          const msg = e instanceof Error ? e.message : String(e);
          return msg === 'R3F1-WATCHDOG-HANG' ? { hung: true } : { hung: false, error: msg };
        }
      };
      // 计跳 thenable（形态见组11-B 头注释）
      const hopCounter = (cnt: { n: number }): Promise<void> =>
        ({ then: (res: (v: void) => void) => { cnt.n += 1; res(); } }) as unknown as Promise<void>;
      const GENERIC_ERR = '命令探测失败，可重试（点「立即刷新」重试）'; // refreshGlobalCommands 末尾笼统兜底文案

      // ⑪-4 supersededBy 自环（entry.supersededBy === entry 且 superseded 为真）→ while 经
      // next===decided 首轮 break（计 0 跳=break 先于 await），就地以 decided=E1 判定返回笼统兜底，不悬挂。
      // 退化形态：去 next===decided 守卫 → 16 跳自旋后才终止，计跳 16≠0 红。
      {
        registry.sdkCommandRegistry.clearGlobalFallback();
        const rel4 = makeDeferred();
        qQueue = [{ mode: 'eof', release: rel4 }];
        const f4 = sdk.refreshGlobalCommands(win);
        await sleep(15);
        const e1 = sdk.__getGlobalProbeEntryForTest();
        const cnt4 = { n: 0 };
        const sub4: string[] = [];
        if (!e1) sub4.push('缝隙 __getGlobalProbeEntryForTest 未取到活跃探针 entry（自环注入前提破坏）');
        else {
          e1.superseded = true;
          e1.supersededBy = e1; // 自环注入
          e1.donePromise = hopCounter(cnt4);
          rel4.resolve(); // eof → 探针 finally 静默收口（superseded 注入：不置旗标/不广播）→ R1 进 while
          await sleep(40);
          const w = await withWatchdog(f4);
          if (w.hung) sub4.push('自环形态悬挂（next===decided break 守卫失效）');
          else if (w.error) sub4.push(`自环形态下 refreshGlobalCommands 异常：${w.error}`);
          else {
            const r4 = w.value as { status?: string; error?: string };
            if (r4.status !== 'error' || (r4.error ?? '') !== GENERIC_ERR) {
              sub4.push(`应就地以当前 decided 判定返笼统兜底 error，实际 ${r4.status}「${r4.error ?? ''}」`);
            }
            if (cnt4.n !== 0) sub4.push(`next===decided 守卫应在 await 之前 break（计 0 跳），实际 ${cnt4.n} 跳`);
          }
        }
        check('⑪-4', 'R2-P2-1 注入① supersededBy 自环：next===decided 首轮 break（0 跳）+ 就地判定笼统兜底 + 不悬挂', sub4.length === 0, sub4.join('; '));
      }

      // ⑪-5 二节点环（A.supersededBy=B 由真实刷新写入、B.supersededBy=A 注入回边）→ hops<16 上限
      // 兜底终止：fA/fB 两 refresher 各自恰 16 跳自旋后跳出（两计跳 thenable 合计恰 32），就地判定
      // 笼统兜底，不悬挂。退化形态：上限去除 → 微任务无限自旋饿死（看门狗红）；上限改动 → 合计跳数
      // 偏离 32 红。
      {
        registry.sdkCommandRegistry.clearGlobalFallback();
        const relA = makeDeferred();
        const relB = makeDeferred();
        qQueue = [{ mode: 'eof', release: relA }, { mode: 'eof', release: relB }];
        const fA = sdk.refreshGlobalCommands(win);
        await sleep(15);
        const eA = sdk.__getGlobalProbeEntryForTest();
        const fB = sdk.refreshGlobalCommands(win); // 真实接替：eA.superseded=true、eA.supersededBy=eB
        await sleep(15);
        const eB = sdk.__getGlobalProbeEntryForTest();
        const cnt5 = { n: 0 };
        const sub5: string[] = [];
        if (!eA || !eB) sub5.push('缝隙未取到两代探针 entry（二节点环注入前提破坏）');
        else {
          eA.donePromise = hopCounter(cnt5);
          eB.donePromise = hopCounter(cnt5);
          eB.superseded = true;
          eB.supersededBy = eA; // 回边成环 A→B→A
          relA.resolve();
          relB.resolve(); // 两探针 eof 静默收口 → fA/fB 进 while 沿环自旋至 hops<16 上限
          await sleep(40);
          const wA = await withWatchdog(fA);
          const wB = await withWatchdog(fB);
          if (wA.hung || wB.hung) sub5.push(`二节点环悬挂（hops<16 上限失效，微任务自旋饿死）hungA=${wA.hung} hungB=${wB.hung}`);
          else if (wA.error || wB.error) sub5.push(`环形态下 refreshGlobalCommands 异常：${wA.error ?? ''}${wB.error ?? ''}`);
          else {
            const rA5 = wA.value as { status?: string; error?: string };
            const rB5 = wB.value as { status?: string; error?: string };
            if (rA5.status !== 'error' || (rA5.error ?? '') !== GENERIC_ERR) {
              sub5.push(`fA 应沿环自旋至上限后就地判定笼统兜底，实际 ${rA5.status}「${rA5.error ?? ''}」`);
            }
            if (rB5.status !== 'error' || (rB5.error ?? '') !== GENERIC_ERR) {
              sub5.push(`fB 应沿环自旋至上限后就地判定笼统兜底，实际 ${rB5.status}「${rB5.error ?? ''}」`);
            }
            if (cnt5.n !== 32) sub5.push(`两 refresher 各 16 跳触上限，合计应恰 32 跳，实际 ${cnt5.n}（上限漂移或守卫提前 break）`);
          }
        }
        check('⑪-5', 'R2-P2-1 注入② 二节点环：hops<16 上限兜底终止（恰 16+16=32 跳）+ 就地判定 + 不悬挂', sub5.length === 0, sub5.join('; '));
      }

      // ⑪-6 链断（supersededBy 缺失且 globalProbe=null）→ !next 守卫就地 break（0 跳），以当前
      // decided 判定返回笼统兜底，不悬挂。globalProbe=null 由探针 finally 先清引用后 resolveDone
      //（sdk-backend finally 尾序）保证——R1 进 while 时槽已空。退化形态：去 !next 守卫 → decided=null
      // 后 await null.donePromise 抛 TypeError → 看门狗 error 路红。
      {
        registry.sdkCommandRegistry.clearGlobalFallback();
        const rel6 = makeDeferred();
        qQueue = [{ mode: 'eof', release: rel6 }];
        const f6 = sdk.refreshGlobalCommands(win);
        await sleep(15);
        const e6 = sdk.__getGlobalProbeEntryForTest();
        const sub6: string[] = [];
        if (!e6) sub6.push('缝隙未取到活跃探针 entry（断链注入前提破坏）');
        else {
          e6.superseded = true;
          delete e6.supersededBy; // 链断注入（真实路径恒记录接替者）
          rel6.resolve();
          await sleep(40);
          const w = await withWatchdog(f6);
          if (w.hung) sub6.push('断链形态悬挂（!next 就地终止守卫失效）');
          else if (w.error) sub6.push(`断链形态下 refreshGlobalCommands 异常（!next 守卫失效）：${w.error}`);
          else {
            const r6 = w.value as { status?: string; error?: string };
            if (r6.status !== 'error' || (r6.error ?? '') !== GENERIC_ERR) {
              sub6.push(`断链应就地以当前 decided 判定返笼统兜底，实际 ${r6.status}「${r6.error ?? ''}」`);
            }
          }
        }
        check('⑪-6', 'R2-P2-1 注入③ 链断（supersededBy 缺失 + globalProbe=null）：!next 就地 break + 就地判定 + 不悬挂', sub6.length === 0, sub6.join('; '));
      }
    }

    // ── 组12 P2-1 真实 SKILL_PROJECT_DIRS_GET handler 行为分流 ──
    console.log('\n=== 组12 P2-1 真实 handler：合法目录单键清+正常枚举 / 非法目录不升格整表清 ===');
    {
      const reg2 = require(path.join(repoRoot, 'src', 'main', 'ipc-registry.ts'));
      const handlers = require(path.join(repoRoot, 'src', 'main', 'ipc-handlers.ts'));
      handlers.registerIpcHandlers(win);
      const pskills = require(path.join(repoRoot, 'src', 'main', 'modules', 'project-skills.ts'));
      const wsHist = require(path.join(repoRoot, 'src', 'main', 'modules', 'workspace-history.ts'));
      const dirValid = fs.mkdtempSync(path.join(os.tmpdir(), 'clink-r2-p21-valid-'));
      const dirBad = fs.mkdtempSync(path.join(os.tmpdir(), 'clink-r2-p21-bad-'));
      try {
        wsHist.addRecentWorkspace(dirValid); // 入白名单（listRecentAndSessionProjectDirs 目录源）
        pskills.badDirCacheMark(dirValid);
        pskills.badDirCacheMark(dirBad);
        const inv = await reg2.invokeFromWeb(IPC.SKILL_PROJECT_DIRS_GET, [{ bypassCache: true, dir: dirValid }]);
        const dirs = (inv.ok ? (inv.result as { dirs?: Array<{ path?: string }> }).dirs?.map((d) => d.path) : undefined) ?? [];
        const s12: string[] = [];
        if (!inv.ok) s12.push(`合法白名单目录 invoke 失败：${(inv as { error?: string }).error}`);
        if (!dirs.includes(dirValid)) s12.push('合法目录未正常枚举入列（P2-1「合法目录正常探测」行为面）');
        if (pskills.badDirCacheHas(dirValid)) s12.push('合法目录 bypass 后负缓存未单键清（badDirCacheClear(safeDir)）');
        if (!pskills.badDirCacheHas(dirBad)) s12.push('单键清不得连带清其他目录（P2-1 行为级）');
        check('⑫-1', 'P2-1 合法白名单目录：真实 handler → 正常枚举 + 仅单键清负缓存', s12.length === 0, s12.join('; '));

        // ⑫-1 已单键清 dirValid——此处重新双键标记，验证「传非法 dir」零连带（合法键不得被误清）。
        pskills.badDirCacheMark(dirValid);
        pskills.badDirCacheMark(dirBad);
        const inv2 = await reg2.invokeFromWeb(IPC.SKILL_PROJECT_DIRS_GET, [{ bypassCache: true, dir: 'D:/definitely/not/whitelisted/r2tdd-xyz' }]);
        const s122: string[] = [];
        if (!inv2.ok) s122.push('非法目录 invoke 不得失败（safeDir 归一 undefined 静默忽略路）');
        if (!pskills.badDirCacheHas(dirBad)) s122.push('非法目录严禁升格为整表清空（badDirCache 全局态被误伤，P2-1 复现）');
        if (!pskills.badDirCacheHas(dirValid)) s122.push('非法目录路径连合法键也被误清（P2-1）');
        check('⑫-2', 'P2-1 非法 opts.dir：真实 handler → 静默忽略 + 全局负缓存零误伤', s122.length === 0, s122.join('; '));

        const inv3 = await reg2.invokeFromWeb(IPC.SKILL_PROJECT_DIRS_GET, [{ bypassCache: true }]);
        const s123: string[] = [];
        if (!inv3.ok) s123.push('未传 dir invoke 失败');
        if (pskills.badDirCacheHas(dirBad) || pskills.badDirCacheHas(dirValid)) s123.push('未传 dir 应整表清空（P2-1 手动全量重扫语义）');
        check('⑫-3', 'P2-1 未传 dir：真实 handler → 整表清空语义保持', s123.length === 0, s123.join('; '));
      } finally {
        fs.rmSync(dirValid, { recursive: true, force: true });
        fs.rmSync(dirBad, { recursive: true, force: true });
      }
      registry.sdkCommandRegistry.clearGlobalFallback();
    }
  } catch (e) {
    check('⑩/⑪/⑫', 'R2-P3-6 真实运行时组', false, `夹具异常：${e instanceof Error ? e.message : String(e)}`);
  } finally {
    try { sdk?.__setSdkQueryFactoryForTest(null); } catch { /* 模块未加载 */ }
    try { pushBus?.setWebPushSink(null); } catch { /* 模块未加载 */ }
    Module._load = origLoad;
    delete process.env.CLAUDE_LINK_TEST_USERDATA;
    fs.rmSync(tmpUserData, { recursive: true, force: true });
  }
}

void main().catch((e: unknown) => {
  console.error('runner crash:', e);
  process.exit(1);
});
