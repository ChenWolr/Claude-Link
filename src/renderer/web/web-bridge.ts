// web-bridge.ts
// 「网页访问（局域网）」P4：渲染层 web 桥（docs/plans/2026-10-20-web-access-plan.md §3-P4）。
// 浏览器（局域网设备）无 preload——本模块经 WebSocket 把 window.claudeLink 的全部 117 方法
// 代理到主进程 WS RPC（invoke 分发 + 全量事件广播客户端本地过滤），并负责：
//   - token 读取：location.hash #token=（扫码/复制链接入口）→ localStorage.clWebToken →
//     history.replaceState 清除地址栏 hash（token 不进任何 HTTP 请求行，仅 WS 升级 query）；
//   - 登录浮层（纯 DOM，无 token 时）/ 重连浮层（断线退避重连，1/2/4/8/15s 封顶）；
//   - close 4001（令牌无效或已更换）→ 清 stored token → 回登录浮层；
//   - 移动端生命周期加速：online / visibilitychange(visible) 立即重试、跳过当次退避等待；
//   - 断线期间所有 invoke reject new Error('Web 桥未连接')；
//   - 重连 welcome 后执行状态对齐序列（loadSessions / switchSession 重入 /
//     interaction reconcile 重水合 / update-store 幂等重拉，见 runRealignSequence 注）；
//   - welcome 帧 buildRev 捕获（welcomedBuildRevRef）：供 App.vue「渲染产物滞后」诊断横条
//     比对渲染 bundle 的 BUILD_REV（2026-10-30 计划 §1.B；纯可见化，不改构建管线）；
//   - welcome 帧 devMode 捕获（welcomedDevModeRef）：主进程 !app.isPackaged 下发，供 App.vue
//     dev 横幅（八问题批次 D2；旧主进程无该字段缺省 false 不误报）。
// 仅在无 window.claudeLink 的浏览器环境由 main.ts 动态 import 触发（Electron 路径本 chunk 不加载）。

import { ref, type Ref } from 'vue';
import type { ClaudeLinkAPI } from '../../preload/api';
// R3-P1-02：type-only 引入（编译期擦除，零运行时加载——不破坏本模块引导早期禁加载 store 约束），
// 仅供 reconcileRunningOverviewAndSnapshot 的 sessionStore 形参类型推断。
import type { useSessionStore } from '../stores/session-store';
import { IPC_CHANNELS } from '../../shared/constants';
import { encodeWireValue, decodeWireValue } from '../../shared/web-access-protocol';

// ── WS 协议 v1 帧形状（与服务端 src/main/modules/web-access/web-access-server.ts 对齐）──

// 客户端 → 服务端 invoke 帧内联构造于 invokeOverWire：{ v:1, kind:'invoke', id, channel, args }。

type WireServerFrame =
  | { v: 1; kind: 'welcome'; appVersion: string; buildRev: string; devMode?: boolean }
  | { v: 1; kind: 'resolve'; id: string; ok: true; result: unknown }
  | { v: 1; kind: 'resolve'; id: string; ok: false; error: string }
  | { v: 1; kind: 'event'; channel: string; args: unknown[] }
  | { v: 1; kind: 'bye'; reason: string };

interface PendingInvoke {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

/** 单条 invoke 的默认超时毫秒（UI13-P11 条目 9：服务端丢帧时 pending promise 永悬 +
 *  Map 条目长存的历史泄漏点；导出供契约脚本结构钉）。 */
export const INVOKE_TIMEOUT_MS = 60_000;

/** 通道级超时覆盖表（UI13-P2-C）：默认 60s 会腰斩已知合法长操作——testProviderModel 上游
 *  90s 封顶（connection-tester.ts 防误报特意留的余量）、probeMcpServers 合法可配至 120s
 *  （mcp-probe.ts）、COMMANDS_REFRESH_GLOBAL / COMMANDS_GET 全局与会话级命令重探统一 120s
 *  预算（D3-3，2026-11-15 eight-issues 批次），网页端 60s 先到先斩。键与 WEB_CHANNEL_TABLE
 *  同源取 IPC_CHANNELS 常量，未列通道回落 INVOKE_TIMEOUT_MS 60s 默认。导出供契约脚本结构钉。 */
export const CHANNEL_TIMEOUT_MS: Record<string, number> = {
  [IPC_CHANNELS.PROVIDER_TEST_MODEL]: 100_000,
  [IPC_CHANNELS.MCP_PROBE]: 130_000,
  // D3-3：全局/会话级命令重探为 spawn CLI query 的长操作（与 probeMcpServers 同量级），
  // 60s 默认会腰斩合法重探 → 客户端「invoke 超时」误报。统一 120s 预算
  //（低于 probeMcpServers 的 130s 封顶口径；sdk-command-registry 幂等锁在飞去重，重放无害）。
  [IPC_CHANNELS.COMMANDS_REFRESH_GLOBAL]: 120_000,
  [IPC_CHANNELS.COMMANDS_GET]: 120_000,
  // P5b（2026-11-20 第三轮 R6）：翻译一键探测——串行逐启用引擎发测试文本（8s/引擎 + 页面
  // token 抓取），4~6 引擎最坏 ~50s，超 60s 默认 → 照 PROVIDER_TEST_MODEL 100s 覆盖先例给
  // 120s 预算（01 §5.2.4「探测与翻译同网络语义」：网页版配置页同按钮同语义=远控）。
  [IPC_CHANNELS.TRANSLATE_PROBE]: 120_000,
  // P7（五项增强 2026-12-01）：编辑重发与彻底撤回——含优雅停稳（≤5.5s）+ 可选 rewindFiles
  //（短命控制 query）+ forkSession + 单事务清库 + 新回合发起，120s 预算（计划 §3.4-B）。
  [IPC_CHANNELS.CHAT_EDIT_LAST_USER_MESSAGE]: 120_000,
};

/** 契约脚本注入用的计时器接口（签名与 globalThis 同形；生产恒用默认 globalThis）。 */
interface InvokeTimerApi {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/** 注册一条带 60s 超时的 pending invoke，返回包装后的 { resolve, reject }（调用方
 *  pendingInvokes.set(id, …)）：
 *  - 超时回调：身份比较（map.get(id)?.reject === wrapped.reject）命中才删键并 reject——
 *    已回包/已断线清理的条目到期 no-op，不误删后来者（id 随机不重，防御性）；
 *  - 正常回包（dispatchServerFrame）与断线批量 fail（failAllPendingInvokes）走包装后的
 *    resolve/reject → clearTimeout，无悬挂定时器（T11-F 竞态面）。
 *  timeoutMs / timers 仅契约脚本 tdd-memleak-fixes-verify 注入直测（T11-D/E/F fake timer），
 *  生产调用恒省略取默认值。 */
export function armPendingInvoke(
  id: string,
  map: Pick<Map<string, PendingInvoke>, 'get' | 'delete'>,
  resolve: (value: unknown) => void,
  reject: (error: Error) => void,
  timeoutMs: number = INVOKE_TIMEOUT_MS,
  timers: InvokeTimerApi = globalThis as unknown as InvokeTimerApi,
): PendingInvoke {
  const timer = timers.setTimeout(() => {
    if (map.get(id)?.reject === wrapped.reject) {
      map.delete(id);
      reject(new Error('invoke 超时'));
    }
  }, timeoutMs);
  const wrapped: PendingInvoke = {
    resolve: (value: unknown) => {
      timers.clearTimeout(timer);
      resolve(value);
    },
    reject: (error: Error) => {
      timers.clearTimeout(timer);
      reject(error);
    },
  };
  return wrapped;
}

interface BridgeConnection {
  ws: WebSocket;
  /** welcome 到达即 resolve；close 先到则按 close code reject（4001 → WebBridgeAuthError）。 */
  welcome: Promise<void>;
  /** 连接关闭恒 resolve（携 close code），供已连接后的断线判定，无 unhandled rejection。 */
  closed: Promise<number>;
}

/** close code 4001：令牌无效/已更换/被踢——与「网络断开」区分的唯一信号（计划 §2）。 */
class WebBridgeAuthError extends Error {}

const TOKEN_STORAGE_KEY = 'clWebToken';
/** 重连退避表：1/2/4/8/15s，15s 封顶（计划 §3-P4-2）。 */
const BACKOFF_SCHEDULE_MS = [1000, 2000, 4000, 8000, 15000];

// ── 模块级状态（订阅/待决 invoke 跨重连存活——重连不重建 api 对象，App.vue 持有的
//    反注册闭包在重连后仍然有效）──

/** on* 订阅：channel → 回调集（服务端全量广播，客户端按 channel 本地过滤）。 */
const eventSubscribers = new Map<string, Set<(payload: unknown) => void>>();
const pendingInvokes = new Map<string, PendingInvoke>();
let currentSocket: WebSocket | null = null;
let apiInstalled = false;
let reconnectAttempt = 0;
let cancelBackoffWait: (() => void) | null = null;
let lifecycleBound = false;
let installPromise: Promise<void> | null = null;

/** welcome 帧携带的主进程 buildRev（'' = 尚未收到 welcome）。ref 化：App.vue 横条随重连 welcome 自动更新。 */
const welcomedBuildRev = ref('');
/** 供非响应式读取方（诊断/测试）取当前值。 */
export function getWelcomedBuildRev(): string {
  return welcomedBuildRev.value;
}
/** 供渲染层模板消费的响应式引用（App.vue 产物滞后横条）。 */
export const welcomedBuildRevRef: Ref<string> = welcomedBuildRev;

/** welcome 帧携带的开发模式标记（D2：主进程 !app.isPackaged 经 welcome 帧下发——渲染层无既有
 *  通道可读 isPackaged，welcome 帧是唯一零新通道搭载面）。可选字段：旧主进程无该字段时缺省
 *  false 不误报（捕获严格 === true 门）。ref 化：App.vue dev 横条随重连 welcome 自动更新。 */
const welcomedDevMode = ref(false);
/** 供渲染层模板消费的响应式引用（App.vue dev 横幅，对齐 welcomedBuildRevRef 导出形态）。 */
export const welcomedDevModeRef: Ref<boolean> = welcomedDevMode;

// ── 全量通道表：键集 === ClaudeLinkAPI 成员集（Record<keyof, string> 由 TS 强制完备，
//    值全部引用 IPC_CHANNELS 常量；键集对等契约由 scripts/tdd-web-access-wiring-verify.ts
//    §11.2 与 preload/api.ts 双向比对钉死）。通道对应关系逐一对照 preload/api.ts createApi。 ──
const WEB_CHANNEL_TABLE: Record<keyof ClaudeLinkAPI, string> = {
  detectCli: IPC_CHANNELS.CLI_DETECT,
  getCliStatus: IPC_CHANNELS.CLI_GET_STATUS,
  getConfig: IPC_CHANNELS.CONFIG_GET,
  saveConfig: IPC_CHANNELS.CONFIG_SAVE,
  clearConfig: IPC_CHANNELS.CONFIG_CLEAR,
  getStorageInfo: IPC_CHANNELS.CONFIG_STORAGE_INFO,
  getUpdateInfo: IPC_CHANNELS.APP_UPDATE_GET_INFO,
  checkForAppUpdate: IPC_CHANNELS.APP_UPDATE_CHECK,
  installAppUpdate: IPC_CHANNELS.APP_UPDATE_INSTALL,
  onUpdateStateChanged: IPC_CHANNELS.APP_UPDATE_STATE_CHANGED,
  removeUpdateStateListener: IPC_CHANNELS.APP_UPDATE_STATE_CHANGED,
  listRecentWorkspaces: IPC_CHANNELS.WORKSPACE_LIST_RECENT,
  addRecentWorkspace: IPC_CHANNELS.WORKSPACE_ADD_RECENT,
  removeRecentWorkspace: IPC_CHANNELS.WORKSPACE_REMOVE_RECENT,
  // P2 目录历史跨端同步：WORKSPACES_CHANGED 信号（on* 本地订阅 / remove*Listener 清订阅由
  // createWebApi 泛型分派处理，与 onSessionsChanged 同一机制；空载荷 {}，渲染层收到重拉列表）。
  onWorkspacesChanged: IPC_CHANNELS.WORKSPACES_CHANGED,
  removeWorkspacesListener: IPC_CHANNELS.WORKSPACES_CHANGED,
  // UI13-P8：项目 Skill 目录清单变化信号（同 WORKSPACES_CHANGED 机制——on* 本地订阅 /
  // remove*Listener 清订阅由 createWebApi 泛型分派处理；web-access-server 经 push-bus webSink
  // 全量广播自动到达，服务端零改动；Skill tab 活跃时渲染层收到即重拉项目清单）。
  onSkillsProjectDirsChanged: IPC_CHANNELS.SKILL_PROJECT_DIRS_CHANGED,
  removeSkillsProjectDirsListener: IPC_CHANNELS.SKILL_PROJECT_DIRS_CHANGED,
  // E2：MCP 快照失效信号（同 WORKSPACES_CHANGED 机制——on* 本地订阅 / remove*Listener
  // 清订阅由 createWebApi 泛型分派处理；web-access-server 经 push-bus webSink 全量广播
  // 自动到达，服务端零改动；MCP tab 活跃时渲染层收到即重拉快照）。
  onMcpSnapshotChanged: IPC_CHANNELS.MCP_SNAPSHOT_CHANGED,
  removeMcpSnapshotListener: IPC_CHANNELS.MCP_SNAPSHOT_CHANGED,
  listProviders: IPC_CHANNELS.PROVIDER_LIST,
  saveProvider: IPC_CHANNELS.PROVIDER_SAVE,
  deleteProvider: IPC_CHANNELS.PROVIDER_DELETE,
  restoreProvider: IPC_CHANNELS.PROVIDER_RESTORE,
  queryProviderModels: IPC_CHANNELS.PROVIDER_QUERY_MODELS,
  testProviderModel: IPC_CHANNELS.PROVIDER_TEST_MODEL,
  onProvidersChanged: IPC_CHANNELS.PROVIDERS_CHANGED,
  removeProvidersListener: IPC_CHANNELS.PROVIDERS_CHANGED,
  listSessions: IPC_CHANNELS.SESSION_LIST,
  createSession: IPC_CHANNELS.SESSION_CREATE,
  getSession: IPC_CHANNELS.SESSION_GET,
  getSessionMessages: IPC_CHANNELS.MESSAGE_GET_BY_SESSION,
  deleteSession: IPC_CHANNELS.SESSION_DELETE,
  updateSession: IPC_CHANNELS.SESSION_UPDATE,
  // P2 会话置顶（点 S4）：网页端与桌面同能力（键集完备性契约由 tdd-web-access-wiring-verify §11.2 钉死）。
  setSessionPinned: IPC_CHANNELS.SESSION_SET_PINNED,
  // P4 会话自动命名：首输入兜底名写入（网页端同能力；invoke 通道照相邻键形态）。
  setFallbackSessionName: IPC_CHANNELS.SESSION_SET_FALLBACK_NAME,
  recordTurnMeta: IPC_CHANNELS.SESSION_RECORD_TURN_META,
  searchSessions: IPC_CHANNELS.SESSION_SEARCH,
  analyzeTopic: IPC_CHANNELS.SESSION_ANALYZE_TOPIC,
  // ── AI 回复翻译（2026-11-19 UI 五点批次 P5）：4 invoke + onTranslationEvent/removeTranslationListener
  // 推送双键（同 onChatEvent/removeChatListener 形态；网页版与桌面同能力——翻译跑在桌面主机网络与
  // 凭据上=远控语义；键集完备性契约由 tdd-web-access-wiring-verify §11.2 钉死）。
  translateStart: IPC_CHANNELS.TRANSLATE_START,
  translateStop: IPC_CHANNELS.TRANSLATE_STOP,
  translateRetry: IPC_CHANNELS.TRANSLATE_RETRY,
  getTranslationStates: IPC_CHANNELS.TRANSLATE_GET_STATE,
  // PROBE（P5b/R6）：一键探测 invoke（网页版配置页同能力；超时覆盖 120s 见 CHANNEL_TIMEOUT_MS
  // ——探测跑在桌面主机网络与凭据上，远控语义）。
  translateProbe: IPC_CHANNELS.TRANSLATE_PROBE,
  onTranslationEvent: IPC_CHANNELS.TRANSLATION_EVENT,
  removeTranslationListener: IPC_CHANNELS.TRANSLATION_EVENT,
  sendMessage: IPC_CHANNELS.CHAT_SEND,
  // P5（五项增强 2026-12-01）：中途引导 / 转后台（网页端与桌面同能力；键集完备性契约由
  // tdd-web-access-wiring-verify §11.2 双向断言钉死）。
  steerChat: IPC_CHANNELS.CHAT_STEER,
  backgroundRunningTask: IPC_CHANNELS.CHAT_BACKGROUND_TASK,
  // P8（五项增强 2026-12-01）：后台任务/子 Agent 独立单任务停止（默认 60s 超时远大于
  // 后端 8s 有界超时；键集完备性由 tdd-web-access-wiring-verify §11.2 双向断言钉死）。
  stopRunningTask: IPC_CHANNELS.CHAT_STOP_TASK,
  // P6（五项增强 2026-12-01）：点胶囊 [×] 清除待桥接思考摘要（网页端与桌面同能力——
  // 键集完备性由 tdd-web-access-wiring-verify §11.2 双向断言钉死）。
  dismissInterruptedThinkingBridge: IPC_CHANNELS.CHAT_DISMISS_THINKING_BRIDGE,
  // P7（五项增强 2026-12-01）：最后一条用户消息编辑重发与彻底撤回（网页端与桌面同能力；
  // 超时 120s 见 CHANNEL_TIMEOUT_MS——含优雅停稳 + rewindFiles + forkSession 长操作）。
  editLastUserMessage: IPC_CHANNELS.CHAT_EDIT_LAST_USER_MESSAGE,
  abortChat: IPC_CHANNELS.CHAT_ABORT,
  setRunningPermissionMode: IPC_CHANNELS.CHAT_SET_PERMISSION_MODE,
  // SA-2（回合投影只读查询）：快照/概览两通道（值直引 IPC_CHANNELS 常量）。
  getRuntimeSnapshot: IPC_CHANNELS.CHAT_RUNTIME_SNAPSHOT,
  getRunningOverview: IPC_CHANNELS.CHAT_RUNNING_OVERVIEW,
  onChatEvent: IPC_CHANNELS.CHAT_EVENT,
  removeChatListener: IPC_CHANNELS.CHAT_EVENT,
  onInteractionRequest: IPC_CHANNELS.INTERACTION_REQUEST,
  onInteractionCancel: IPC_CHANNELS.INTERACTION_CANCEL,
  getPendingInteractions: IPC_CHANNELS.INTERACTION_GET_PENDING,
  respondInteraction: IPC_CHANNELS.INTERACTION_RESPOND,
  getInteractionHistory: IPC_CHANNELS.INTERACTION_HISTORY_GET,
  recordInteractionHistory: IPC_CHANNELS.INTERACTION_HISTORY_RECORD,
  onContextUpdate: IPC_CHANNELS.CONTEXT_UPDATE,
  removeContextListener: IPC_CHANNELS.CONTEXT_UPDATE,
  // Git 分支三通道（P4b）：与 ClaudeLinkAPI 严格一一对应，走 JSON invoke（自动经
  // web-access-protocol 复用现有协议与鉴权）；键集完备性契约由 tdd-web-access-wiring-verify §11.2 钉死。
  listGitBranches: IPC_CHANNELS.GIT_BRANCH_LIST,
  switchGitBranch: IPC_CHANNELS.GIT_BRANCH_SWITCH,
  createGitBranch: IPC_CHANNELS.GIT_BRANCH_CREATE,
  listChanges: IPC_CHANNELS.CHANGES_LIST,
  getChangeDiff: IPC_CHANNELS.CHANGES_DIFF,
  openChangeFile: IPC_CHANNELS.CHANGES_OPEN_FILE,
  // 轮末文件改动（turn-diff）：摘要列表 + 单文件懒加载 patch（invoke 通道；键集完备性契约由
  // tdd-web-access-wiring-verify §11.2 钉死，网页版与桌面同能力）。
  listTurnDiffSummaries: IPC_CHANNELS.TURN_DIFF_LIST_SUMMARIES,
  getTurnFilePatch: IPC_CHANNELS.TURN_DIFF_FILE_PATCH,
  addTask: IPC_CHANNELS.TASK_ADD,
  removeTask: IPC_CHANNELS.TASK_REMOVE,
  readTaskOutput: IPC_CHANNELS.TASK_OUTPUT_READ,
  getTasks: IPC_CHANNELS.TASK_GET_ALL,
  reorderTasks: IPC_CHANNELS.TASK_REORDER,
  setTaskPaused: IPC_CHANNELS.TASK_SET_PAUSED,
  runTaskNow: IPC_CHANNELS.TASK_RUN_NOW,
  resumeAllQueue: IPC_CHANNELS.QUEUE_RESUME_ALL,
  getQueueOverview: IPC_CHANNELS.QUEUE_GET_OVERVIEW,
  getClaudePlanState: IPC_CHANNELS.CLAUDE_PLAN_GET,
  stageAttachmentPaths: IPC_CHANNELS.ATTACHMENT_STAGE_PATHS,
  stageAttachmentBytes: IPC_CHANNELS.ATTACHMENT_STAGE_BYTES,
  getAttachmentPreview: IPC_CHANNELS.ATTACHMENT_PREVIEW,
  removeDraftAttachment: IPC_CHANNELS.ATTACHMENT_REMOVE_DRAFT,
  cloneMessageAttachments: IPC_CHANNELS.ATTACHMENT_CLONE_MESSAGE,
  onQueueEvent: IPC_CHANNELS.QUEUE_EVENT,
  removeQueueListener: IPC_CHANNELS.QUEUE_EVENT,
  // P5：第 3 参 webOrigin 经下方泛型分派（...args → invokeOverWire(channel, args)）透传，
  // 通道名不变、无表新键；wire codec 对 boolean 原样透传（encode/decode 原始值直通）。
  startImageExport: IPC_CHANNELS.EXPORT_IMAGE_START,
  onImageExportProgress: IPC_CHANNELS.EXPORT_IMAGE_PROGRESS,
  cancelImageExport: IPC_CHANNELS.EXPORT_IMAGE_CANCEL,
  getSessionCommands: IPC_CHANNELS.COMMANDS_GET,
  onCommandChanged: IPC_CHANNELS.COMMANDS_CHANGED,
  removeCommandListener: IPC_CHANNELS.COMMANDS_CHANGED,
  onGlobalCommandsChanged: IPC_CHANNELS.COMMANDS_GLOBAL_CHANGED,
  // S5：Skill 页「立即刷新」（绕过节流重探全局兜底快照；键集完备性契约由 tdd-web-access-wiring-verify §11.2 钉死）。
  refreshGlobalCommands: IPC_CHANNELS.COMMANDS_REFRESH_GLOBAL,
  getNativeSettingsDiagnostic: IPC_CHANNELS.SETTINGS_GET_DIAGNOSTIC,
  getCommandDiagnostics: IPC_CHANNELS.COMMANDS_GET_DIAGNOSTIC,
  getSkillProjectDirs: IPC_CHANNELS.SKILL_PROJECT_DIRS_GET,
  getMcpSnapshot: IPC_CHANNELS.MCP_SNAPSHOT_GET,
  saveMcpManaged: IPC_CHANNELS.MCP_MANAGED_SAVE,
  setMcpOverride: IPC_CHANNELS.MCP_OVERRIDE_SET,
  probeMcpServers: IPC_CHANNELS.MCP_PROBE,
  writeMcpScoped: IPC_CHANNELS.MCP_WRITE_SCOPED,
  exportMcpScoped: IPC_CHANNELS.MCP_EXPORT_SCOPED,
  parseMcpJson: IPC_CHANNELS.MCP_PARSE_JSON,
  bridgeGetConfig: IPC_CHANNELS.BRIDGE_CONFIG_GET,
  bridgeSaveConfig: IPC_CHANNELS.BRIDGE_CONFIG_SAVE,
  bridgeGetStatus: IPC_CHANNELS.BRIDGE_STATUS_GET,
  bridgeTestFeishu: IPC_CHANNELS.BRIDGE_FEISHU_TEST,
  bridgeWechatQrcode: IPC_CHANNELS.BRIDGE_WECHAT_QRCODE,
  bridgeWechatQrcodeStatus: IPC_CHANNELS.BRIDGE_WECHAT_QRCODE_STATUS,
  bridgeListBindings: IPC_CHANNELS.BRIDGE_BINDING_LIST,
  bridgePlatformRestart: IPC_CHANNELS.BRIDGE_PLATFORM_RESTART,
  onBridgeStatusChanged: IPC_CHANNELS.BRIDGE_STATUS_CHANGED,
  onBridgeSessionsUpserted: IPC_CHANNELS.BRIDGE_SESSIONS_UPSERTED,
  onSessionsChanged: IPC_CHANNELS.SESSIONS_CHANGED,
  webAccessGetInfo: IPC_CHANNELS.WEB_ACCESS_GET_INFO,
  webAccessRegenerateToken: IPC_CHANNELS.WEB_ACCESS_REGENERATE_TOKEN,
  webAccessCopyLink: IPC_CHANNELS.WEB_ACCESS_COPY_LINK,
  fsListRoots: IPC_CHANNELS.FS_LIST_ROOTS,
  fsListDir: IPC_CHANNELS.FS_LIST_DIR,
  fsMkdir: IPC_CHANNELS.FS_MKDIR,
  fsStat: IPC_CHANNELS.FS_STAT,
  fsRename: IPC_CHANNELS.FS_RENAME,
  fsTrash: IPC_CHANNELS.FS_TRASH,
  fsShowInExplorer: IPC_CHANNELS.FS_SHOW_IN_EXPLORER,
  fsOpenPath: IPC_CHANNELS.FS_OPEN_PATH,
  readFilePreview: IPC_CHANNELS.FS_READ_PREVIEW,
  resolveExportTarget: IPC_CHANNELS.EXPORT_RESOLVE_TARGET,
  onExportTargetRequested: IPC_CHANNELS.EXPORT_REQUEST_TARGET,
};

// ── token 读取 ──

/** ① location.hash 中 #token=…（扫码/复制链接入口）：读出即 history.replaceState 清除地址栏
 *  hash（token 不随任何后续 HTTP 请求行发送），由调用方存入 localStorage。 */
function takeTokenFromHash(): string | null {
  if (!location.hash.startsWith('#token=')) return null;
  const raw = location.hash.slice('#token='.length);
  history.replaceState(null, '', location.pathname + location.search);
  try {
    const token = decodeURIComponent(raw).trim();
    return token || null;
  } catch {
    return null;
  }
}

/** ② 已存的 localStorage.clWebToken（上次扫码/登录持久化）。 */
function readStoredToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

// ── WS 连接（单次）──

function isSocketOpen(): boolean {
  return currentSocket !== null && currentSocket.readyState === WebSocket.OPEN;
}

/** 服务端帧分发：resolve → 待决 invoke；event → 本地按 channel 过滤派发（cb 收 args[0]）；
 *  bye 仅告示，连接终止以 close 事件为准。 */
function dispatchServerFrame(frame: WireServerFrame): void {
  if (frame.kind === 'resolve') {
    const pending = pendingInvokes.get(frame.id);
    if (!pending) return;
    pendingInvokes.delete(frame.id);
    if (frame.ok) pending.resolve(decodeWireValue(frame.result));
    else pending.reject(new Error(frame.error));
    return;
  }
  if (frame.kind === 'event') {
    const set = eventSubscribers.get(frame.channel);
    if (!set || set.size === 0) return;
    const args = decodeWireValue(frame.args) as unknown[];
    const payload = args[0];
    for (const cb of [...set]) cb(payload);
  }
}

function failAllPendingInvokes(): void {
  for (const pending of pendingInvokes.values()) pending.reject(new Error('Web 桥未连接'));
  pendingInvokes.clear();
}

function openConnection(token: string): BridgeConnection {
  // 隧道 HTTPS 场景自动 wss；WS 升级 query 是 token 进入网络请求行的唯一位置（计划 §2）。
  const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${scheme}://${location.host}/ws?token=${encodeURIComponent(token)}`);
  let settled = false;
  let resolveWelcome!: () => void;
  let rejectWelcome!: (error: Error) => void;
  const welcome = new Promise<void>((resolve, reject) => {
    resolveWelcome = resolve;
    rejectWelcome = reject;
  });
  let resolveClosed!: (code: number) => void;
  const closed = new Promise<number>((resolve) => {
    resolveClosed = resolve;
  });
  ws.onmessage = (ev: MessageEvent) => {
    let frame: WireServerFrame;
    try {
      frame = JSON.parse(String(ev.data)) as WireServerFrame;
    } catch {
      return; // 非 JSON 帧（理论不可达）忽略
    }
    if (frame.kind === 'welcome') {
      // 产物滞后诊断：捕获主进程 buildRev——重连 welcome 同样更新（与「重连 welcome 后再对齐」
      // 语义一致），故写在 if (!settled) 之外。
      welcomedBuildRev.value = typeof frame.buildRev === 'string' ? frame.buildRev : '';
      // D2：devMode 捕获同处（重连 welcome 亦更新；旧主进程无该字段 → undefined !== true → false 不误报）。
      welcomedDevMode.value = frame.devMode === true;
      if (!settled) {
        settled = true;
        resolveWelcome();
      }
      return;
    }
    dispatchServerFrame(frame);
  };
  ws.onclose = (ev: CloseEvent) => {
    if (currentSocket === ws) currentSocket = null;
    failAllPendingInvokes();
    if (!settled) {
      settled = true;
      rejectWelcome(
        ev.code === 4001
          ? new WebBridgeAuthError('令牌无效或已更换')
          : new Error(`连接关闭（code ${ev.code}）`),
      );
    }
    resolveClosed(ev.code);
  };
  ws.onerror = () => {
    // close 事件随后必然到达，统一在 onclose 收口，此处不重复处理
  };
  return { ws, welcome, closed };
}

// ── invoke 通道 ──

function newInvokeId(): string {
  // http 局域网 IP 非安全上下文时 crypto.randomUUID 可能缺席，回退时间戳+随机串（服务端不校验格式）
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function invokeOverWire(channel: string, args: unknown[]): Promise<unknown> {
  const ws = currentSocket;
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    return Promise.reject(new Error('Web 桥未连接'));
  }
  const id = newInvokeId();
  return new Promise<unknown>((resolve, reject) => {
    // UI13-P11/P2-C：pending 条目带超时（armPendingInvoke 包装 resolve/reject——回包/断线
    // 批量 fail 走包装即 clearTimeout；超时身份比较防误删后来者）。超时窗按通道取
    // CHANNEL_TIMEOUT_MS 覆盖值（testProviderModel 100s / probeMcpServers 130s /
    // COMMANDS_REFRESH_GLOBAL·COMMANDS_GET 120s，D3-3），未列通道 60s 默认。
    pendingInvokes.set(id, armPendingInvoke(id, pendingInvokes, resolve, reject, CHANNEL_TIMEOUT_MS[channel] ?? INVOKE_TIMEOUT_MS));
    try {
      // encodeWireValue 对数组整体编解码（返回 unknown；此处入参恒为数组，断言回数组形状）
      ws.send(JSON.stringify({
        v: 1,
        kind: 'invoke',
        id,
        channel,
        args: encodeWireValue(args) as unknown[],
      }));
    } catch (error) {
      pendingInvokes.delete(id);
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

// ── window.claudeLink 全量代理构建 ──

function createWebApi(): ClaudeLinkAPI {
  // P1-5：web 形态标记——渲染层（session-store）据此判定 web 模式（sessionStorage 恢复
  // active 会话）；本文件仅网页端加载（桌面 Electron 路径不含本 chunk），桌面恒无此标记。
  ;(window as any).__claudeLinkWebBridge = true;
  const api: Record<string, unknown> = {};
  for (const key of Object.keys(WEB_CHANNEL_TABLE) as Array<keyof ClaudeLinkAPI>) {
    const channel = WEB_CHANNEL_TABLE[key];
    if (key.startsWith('on')) {
      // on* → 本地订阅注册 + 返回反注册函数（cb 收 args[0]）；订阅无需通知服务端（全量广播本地过滤）
      api[key] = (callback: (payload: unknown) => void): (() => void) => {
        let set = eventSubscribers.get(channel);
        if (!set) {
          set = new Set();
          eventSubscribers.set(channel, set);
        }
        set.add(callback);
        return () => {
          set.delete(callback);
        };
      };
    } else if (key.startsWith('remove') && key.endsWith('Listener')) {
      // remove*Listener → 清空对应 channel 全部本地回调（对齐 preload removeAllListeners 语义）。
      // 注意仅限 *Listener 后缀：removeTask / removeRecentWorkspace / removeDraftAttachment 是
      // 普通 invoke（若按「remove 前缀一律清订阅」分派会静默吞掉这三个业务调用）。
      api[key] = (): void => {
        eventSubscribers.delete(channel);
      };
    } else if (key === 'readTaskOutput') {
      // R3-P2-07（round-003 F4）：D 点通道入参形状双端对齐——桌面 preload 将
      // (outputFile) 包装成 { outputFile } 载荷 invoke（api.ts:637-638），web 通道此前裸传
      // 字符串，主进程 handler 读 req.outputFile 得 undefined →「输出文件不可读：路径无效」
      //（网页端「查看输出」恒 toast 失败，W-B6-03 真窗用例坐实）。此处对齐 preload 包装形态，
      // 主进程 handler 入参形状双端一致；web-only 通路，桌面路径零改动。
      api[key] = (outputFile: string): Promise<unknown> => invokeOverWire(channel, [{ outputFile }]);
    } else {
      // 其余 → invoke(channel, [...args])（Promise，经 wire codec 双向编解码）
      api[key] = (...args: unknown[]): Promise<unknown> => invokeOverWire(channel, args);
    }
  }
  return api as unknown as ClaudeLinkAPI;
}

// ── 浮层（纯 DOM，样式内联贴近应用 warm-paper 主题；此时应用主题 CSS 尚未挂载）──

interface OverlayRefs {
  root: HTMLDivElement;
  msg: HTMLDivElement;
  err: HTMLDivElement;
  input: HTMLInputElement;
  btn: HTMLButtonElement;
}

let overlayRefs: OverlayRefs | null = null;

function ensureOverlay(): OverlayRefs {
  if (overlayRefs) return overlayRefs;
  const root = document.createElement('div');
  const panel = document.createElement('div');
  const brand = document.createElement('div');
  const msg = document.createElement('div');
  const input = document.createElement('input');
  const btn = document.createElement('button');
  const err = document.createElement('div');
  const setStyle = (el: HTMLElement, styles: Partial<CSSStyleDeclaration>): void => {
    Object.assign(el.style, styles);
  };
  setStyle(root, {
    position: 'fixed', inset: '0', zIndex: '99999', display: 'none',
    alignItems: 'center', justifyContent: 'center',
    background: 'rgba(248,244,237,0.96)', fontFamily: 'system-ui, -apple-system, sans-serif',
  });
  setStyle(panel, {
    background: '#F4F0EA', border: '1px solid rgba(122,96,88,0.18)', borderRadius: '12px',
    padding: '28px 32px', width: 'min(360px, 88vw)', boxSizing: 'border-box',
    boxShadow: '0 8px 32px rgba(59,61,63,0.14)',
  });
  setStyle(brand, { fontSize: '18px', fontWeight: '600', color: '#3B3D3F', marginBottom: '10px' });
  brand.textContent = 'Claude Link';
  setStyle(msg, { fontSize: '13px', color: '#6A6C70', lineHeight: '1.5' });
  setStyle(input, {
    display: 'block', width: '100%', padding: '8px 10px', marginTop: '12px',
    border: '1px solid rgba(122,96,88,0.28)', borderRadius: '8px', fontSize: '14px',
    background: '#FCFAF5', color: '#3B3D3F', boxSizing: 'border-box',
  });
  input.type = 'password';
  input.placeholder = '访问令牌';
  setStyle(btn, {
    display: 'block', width: '100%', padding: '9px 0', marginTop: '12px',
    background: '#537D96', color: '#FFFFFF', border: 'none', borderRadius: '8px',
    fontSize: '14px', cursor: 'pointer',
  });
  btn.textContent = '连接';
  setStyle(err, { fontSize: '12px', color: '#8B3A3A', minHeight: '16px', marginTop: '8px' });
  panel.append(brand, msg, input, btn, err);
  root.append(panel);
  document.body.append(root);
  overlayRefs = { root, msg, err, input, btn };
  return overlayRefs;
}

/** 登录浮层（纯 DOM）：品牌名 + 令牌输入框 + 连接按钮 + 错误行。用户提交后 resolve(token)。 */
function showLoginOverlay(errorMessage: string): Promise<string> {
  return new Promise<string>((resolve) => {
    const ui = ensureOverlay();
    ui.msg.textContent = '请输入访问令牌';
    ui.err.textContent = errorMessage;
    ui.input.value = '';
    ui.input.disabled = false;
    ui.btn.disabled = false;
    ui.input.style.display = 'block';
    ui.btn.style.display = 'block';
    ui.root.style.display = 'flex';
    const submit = (): void => {
      const value = ui.input.value.trim();
      if (!value) {
        ui.err.textContent = '请输入令牌';
        return;
      }
      ui.input.disabled = true;
      ui.btn.disabled = true;
      resolve(value);
    };
    ui.btn.onclick = (): void => submit();
    ui.input.onkeydown = (e: KeyboardEvent): void => {
      if (e.key === 'Enter') submit();
    };
    ui.input.focus();
  });
}

/** 重连浮层：已安装后断线「连接已断开，正在重连…（第 N 次）」；首次安装期连不上「无法连接服务器，
 *  正在重试…（第 N 次）」。隐藏输入行（重试无需用户输入）。 */
function showReconnectOverlay(attempt: number, installed: boolean): void {
  const ui = ensureOverlay();
  ui.msg.textContent = installed
    ? `连接已断开，正在重连…（第 ${attempt} 次）`
    : `无法连接服务器，正在重试…（第 ${attempt} 次）`;
  ui.err.textContent = '';
  ui.input.style.display = 'none';
  ui.btn.style.display = 'none';
  ui.root.style.display = 'flex';
}

function hideOverlay(): void {
  if (overlayRefs) overlayRefs.root.style.display = 'none';
}

// ── 移动端生命周期加速：online / visibilitychange(visible) → 立即重试、跳过当次退避等待 ──

function ensureLifecycleRetryListeners(): void {
  if (lifecycleBound) return;
  lifecycleBound = true;
  window.addEventListener('online', () => {
    if (!isSocketOpen()) cancelBackoffWait?.();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !isSocketOpen()) cancelBackoffWait?.();
  });
}

function backoffWait(): Promise<void> {
  const delay = BACKOFF_SCHEDULE_MS[Math.min(reconnectAttempt, BACKOFF_SCHEDULE_MS.length) - 1] ?? 15000;
  return new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      cancelBackoffWait = null;
      resolve();
    }, delay);
    cancelBackoffWait = (): void => {
      clearTimeout(timer);
      cancelBackoffWait = null;
      resolve();
    };
  });
}

// ── 重连成功（welcome）后的状态对齐序列 ──

/** 计划 §3-P4-2 补充：断线期间推送事件不补推，重连 welcome 后立即执行——
 *  ① sessionStore.loadSessions() 重拉列表；
 *  ② 当前活动会话为持久会话时重入 switchSession（复用既有「DB 重载 + 流式快照恢复」路径，
 *     不新写合并逻辑；列表内取最新对象，缺失时退回当前对象）；
 *  ③ interaction-store.reconcile() 重水合待决交互弹窗——该 action 即启动水合逻辑的可重入形态，
 *     内部经 getPendingInteractions 对账（主进程仍挂起的补挂、已答复/取消的本地移除）；
 *  ④ update-store 经 getUpdateInfo 幂等重拉当前态（applyState 幂等应用）。
 *  执行形态：stores 经动态 import 于真实调用时求值——本模块在引导早期（pinia 挂载前）运行，
 *  但对齐只发生在重连 welcome 后；installWebBridge resolve 后 boot 同步 mount（其后再无 await），
 *  任何后续 WS 事件必然晚于 pinia 安装，store 访问安全。整体 try/catch 兜底，对齐失败由
 *  后续广播与既有对账机制自愈。 */
// R3-P1-02（2026-12-11）：概览/快照对账抽为导出薄函数——行为单测可直接注入会 reject /
// resolve([]) 的 bridgeApi 桩驱动真实对账逻辑（不再靠中文注释正则凑绿），验证对账失败时本地
// 运行中驻留态与任务卡不被当作 [] 清理、正常空概览时正常清口。sessionStore 以 type-only 引入
//（编译期擦除，不破坏本模块「引导早期不加载 store」约束）；bridgeApi 取 ClaudeLinkAPI 的
// 结构子集（生产传 window.claudeLink 全量对象，桩只需实现两方法）。try/catch 静默语义与
// 原注释原样保留（对齐失败不致命，由后续广播与既有对账机制自愈）。
export async function reconcileRunningOverviewAndSnapshot(
  sessionStore: ReturnType<typeof useSessionStore>,
  bridgeApi: Pick<ClaudeLinkAPI, 'getRunningOverview' | 'getRuntimeSnapshot'>,
): Promise<void> {
  try {
    // R1-P3-01（round-002 修复）：请求前取驻留事件序号快照并透传——IPC 往返期间若
    // background_residency_changed 事件先到，迟到的概览/快照不再把事件结果覆盖回旧值。
    const residencySeq = sessionStore.residencySeqSnapshot();
    const overview = await bridgeApi.getRunningOverview();
    sessionStore.applyRunningOverview(overview, residencySeq);
    const current = sessionStore.activeSession;
    if (current && !current.transient) {
      const snap = await bridgeApi.getRuntimeSnapshot(current.id);
      if (snap) sessionStore.applyRuntimeSnapshot(snap, residencySeq);
      else sessionStore.clearProjectionMirrors(current.id, residencySeq);
    }
  } catch {
    // 概览/快照对齐失败不致命
  }
}

async function runRealignSequence(): Promise<void> {
  try {
    const { useSessionStore } = await import('../stores/session-store');
    const { useInteractionStore } = await import('../stores/interaction-store');
    const { useUpdateStore } = await import('../stores/update-store');
    const sessionStore = useSessionStore();
    await sessionStore.loadSessions();
    const active = sessionStore.activeSession;
    if (active && !active.transient) {
      const fresh = sessionStore.sessions.find((s) => s.id === active.id) ?? active;
      await sessionStore.switchSession(fresh);
    }
    // UI13-P1：重连对齐补拉队列——同 id 重入 switchSession 不触发 activeSession?.id watch，
    // TaskQueuePanel 的 loadOverview 不重跑，断线窗口内错过的 tasks_changed 由这里补拉
    // （幂等全量替换）覆盖。active 会话非空才拉；失败静默，不阻断后续对齐步骤。
    try {
      const { useTaskStore } = await import('../stores/task-store');
      if (sessionStore.activeSession) useTaskStore().loadOverview(sessionStore.activeSession.id);
    } catch {
      /* 队列对齐失败不致命 */
    }
    // SA-4（P5 恢复接线）追加①：running 概览重对齐——断线期间开始的回合在重连后恢复侧栏
    // 黄灯/计时（无 running 会话时 overview=[] 为 no-op；已在 runningSessions 的会话由
    // action 内部跳过，不重复 markRunning）。追加②：active 为持久会话即拉细快照灌流式累加器
    // 与附着三态（applyRuntimeSnapshot 按长度规则采用；R1-P1-05：不再要求命中 running 清单——
    // 空闲但带胶囊/驻留/任务卡的会话同样恢复；快照 null 时清理本地过期镜像，运行置位由
    // isForegroundLive 门控承担）。顺序：先订阅（App.vue 挂载（先于 loadConfig/恢复接线）注册
    // CHAT_EVENT 订阅，断线不注销）→ 后拉快照，与 SA-3 竞态协议一致。独立 try/catch：投影对齐
    // 失败静默，不阻断后续 reconcile/updateInfo 步骤。
    // R3-P1-02：try/catch 静默语义随对账体一并抽入上方导出的 reconcileRunningOverviewAndSnapshot
    //（本处直接调用，行为零改动）。
    await reconcileRunningOverviewAndSnapshot(sessionStore, window.claudeLink);
    void useInteractionStore().reconcile();
    const info = await window.claudeLink.getUpdateInfo();
    useUpdateStore().applyState(info.state);
  } catch {
    // 对齐失败不致命
  }
  // P6-R1：对齐序列收口即通知（放在 try/catch 之后——部分对齐步骤失败被上方兜底吞掉时，
  // 重连本身已成立，changes 强制重拉是保守自愈，不因部分失败而豁免）。
  notifyRealigned();
}

// ── 重连对齐完成回调（P6-R1：changes-store 断线自愈挂钩）──

/** 已注册的重连对齐回调（Set 保序；模块级，与订阅/待决表同生命周期——跨重连存活）。 */
const realignedCallbacks = new Set<() => void>();

/** P6-R1：注册「重连对齐序列收口」回调（changes-store 借此在断线重连后强制重拉当前会话
 *  改动）。返回解绑函数；通知由 notifyRealigned 在 runRealignSequence 收尾依次发出。 */
export function onRealigned(cb: () => void): () => void {
  realignedCallbacks.add(cb);
  return () => {
    realignedCallbacks.delete(cb);
  };
}

/** 依次通知已注册回调：每个回调独立 try 包裹——单个异常不阻断后续（重连风暴下多次通知
 *  即多次重拉，invoke 轻量可接受）。导出仅供契约脚本最小桩验证调用序。 */
export function notifyRealigned(): void {
  for (const cb of [...realignedCallbacks]) {
    try {
      cb();
    } catch {
      // 单个回调异常不阻断后续通知
    }
  }
}

// ── 安装入口 ──

/** 引导入口（main.ts 在 !window.claudeLink 时动态 import 调用）：读取 token → 建立 WS →
 *  首个 welcome 赋值 window.claudeLink 并 resolve（boot 继续 mount）；此后断线在本模块内
 *  自愈重连（重连浮层 + 退避 + 生命周期加速 + 对齐序列），仅 4001 清 token 回登录浮层。 */
export async function installWebBridge(): Promise<void> {
  if (installPromise) return installPromise;
  installPromise = runBridgeLifecycle();
  return installPromise;
}

async function runBridgeLifecycle(): Promise<void> {
  const webApi = createWebApi();
  // token 读取顺序：① hash（扫码/复制链接入口，读后即清地址栏）→ 存 localStorage；② 已存值。
  const hashToken = takeTokenFromHash();
  if (hashToken) {
    try {
      localStorage.setItem(TOKEN_STORAGE_KEY, hashToken);
    } catch {
      // 持久化失败不阻断本次连接（隐私模式等），仅失去刷新免登录
    }
  }
  let token: string | null = hashToken ?? readStoredToken();
  let firstConnectDone = false;
  let loginError = '';
  let resolveBootGate!: () => void;
  const bootGate = new Promise<void>((resolve) => {
    resolveBootGate = resolve;
  });
  // 移动端生命周期加速（round-008 R1-F5 自 welcome 分支上移）：主循环开始前绑定一次——首连
  // 失败期 online/visibilitychange 也能跳过当次退避等待。回调内 isSocketOpen() 判定 +
  // cancelBackoffWait?.() 空安全，登录浮层等待期触发为 no-op，无副作用。
  ensureLifecycleRetryListeners();
  // 主生命周期循环：连接 → 断线 → 退避重连 → …；仅 close 4001 回登录浮层。
  void (async () => {
    for (;;) {
      if (!token) token = await showLoginOverlay(loginError);
      reconnectAttempt += 1;
      const conn = openConnection(token);
      currentSocket = conn.ws;
      let authFail = false;
      let connectFailed = false;
      try {
        await conn.welcome;
      } catch (error) {
        if (error instanceof WebBridgeAuthError) authFail = true;
        else connectFailed = true;
      }
      if (!authFail && !connectFailed) {
        // P0-3：welcome 成功即 token 已被服务端验证有效——手输令牌同样回写 localStorage
        //（刷新免重输）。与 4001 分支不冲突（有效才存、无效即清）；hash 入口的写入逻辑
        // 在上方保留不动。
        try {
          localStorage.setItem(TOKEN_STORAGE_KEY, token);
        } catch {
          // 隐私模式等持久化失败不阻断连接,仅失去刷新免登录
        }
        // welcome：赋值 window.claudeLink（仅首次；订阅/待决表模块级跨重连存活）→ 收起浮层
        hideOverlay();
        if (!apiInstalled) {
          apiInstalled = true;
          window.claudeLink = webApi;
        } else {
          void runRealignSequence();
        }
        reconnectAttempt = 0;
        if (!firstConnectDone) {
          firstConnectDone = true;
          resolveBootGate();
        }
        const code = await conn.closed;
        if (code === 4001) authFail = true;
        else connectFailed = true;
      }
      if (authFail) {
        // 令牌无效或已更换：清 stored token → 回登录浮层
        try {
          localStorage.removeItem(TOKEN_STORAGE_KEY);
        } catch {
          // 清理失败不阻断登录流程
        }
        token = null;
        loginError = '令牌无效或已更换';
        reconnectAttempt = 0;
        continue;
      }
      // 断线/连接失败：重连浮层 + 退避（online/visible 立即重试跳过等待）
      showReconnectOverlay(reconnectAttempt, firstConnectDone);
      await backoffWait();
    }
  })();
  return bootGate;
}
