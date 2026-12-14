import type { CliEvent, CliDetectionResult } from './cli';
import type { AttachmentSummary } from './attachment';
import type { ContextUsageSource, ContextUsageFreshness, ContextSamplePhase } from '../context-usage';
import type { ThinkingLevel } from './thinking';
import type { PermissionMode } from '../permission-resolver';

// 命令快照类型 re-export：payload/快照在 ./command 定义，这里对外统一出口（main/preload/renderer 共用）。
export type {
  CommandChangedPayload,
  CommandGlobalChangedPayload,
  SessionCommandSnapshot,
  SdkCommand,
  CommandSnapshotStatus,
  CommandSnapshotSource,
  CommandProvenance,
} from './command';

export const IPC_CHANNELS = {
  CLI_DETECT: 'cli:detect',
  CLI_GET_STATUS: 'cli:getStatus',
  CONFIG_GET: 'config:get',
  CONFIG_SAVE: 'config:save',
  CONFIG_CLEAR: 'config:clear',
  CONFIG_STORAGE_INFO: 'config:storageInfo',
  // 应用内检查更新（electron-updater / GitHub Releases；实现见 modules/app-updater.ts）。
  APP_UPDATE_GET_INFO: 'appUpdate:getInfo',
  APP_UPDATE_CHECK: 'appUpdate:check',
  APP_UPDATE_INSTALL: 'appUpdate:install',
  APP_UPDATE_STATE_CHANGED: 'appUpdate:stateChanged',
  // settings.json 导入/自动检测死链路通道（config:importSettings / config:pickSettingsFile /
  // config:autoDetect）已于 2026-09-20 整链删除。
  // 流式测试连接通道已删除（测试收敛到 PROVIDER_TEST_MODEL 行内直返）。
  // Task 3 Step 5：原生 settings 诊断（resolveSettings 摘要，脱敏：只回来源/路径/键名，绝不含值）。
  SETTINGS_GET_DIAGNOSTIC: 'settings:getDiagnostic',
  // 工作空间选目录通道（workspace:pickDir）已于 T3 整链删除——选择动作改渲染层自绘 FilePickerDialog。
  WORKSPACE_LIST_RECENT: 'workspace:listRecent',
  WORKSPACE_ADD_RECENT: 'workspace:addRecent',
  WORKSPACE_REMOVE_RECENT: 'workspace:removeRecent',
  // 主→渲染推送：最近目录历史变更信号（ADD/REMOVE 成功返回前发射，LIST 不推）。信号型空载荷
  // {}——渲染层收到后重拉 listRecentWorkspaces（不带列表载荷，避免与重拉竞态）；桌面/网页
  // 渲染层同代码同生效（2026-10-24 web-sync 计划 §2）。
  WORKSPACES_CHANGED: 'workspaces:changed',
  // 自绘 FilePickerDialog 的只读文件系统元数据通道（列根/列目录/新建文件夹/查存在）；文件内容读取仍在主进程。
  FS_LIST_ROOTS: 'fs:listRoots',
  FS_LIST_DIR: 'fs:listDir',
  FS_MKDIR: 'fs:mkdir',
  FS_STAT: 'fs:stat',
  // 文件操作补齐三通道（docs/plans/2026-10-14-picker-file-ops-idea-parity-plan.md §2 P2）：
  // rename=同目录重命名（主进程 renamePath）；trash=多选移入回收站（shell.trashItem 串行尽力而为）；
  // showInExplorer=资源管理器定位（shell.showItemInFolder）。
  FS_RENAME: 'fs:rename',
  FS_TRASH: 'fs:trash',
  FS_SHOW_IN_EXPLORER: 'fs:showInExplorer',
  // 聊天工具行打开生成文件（p3 2026-10-27）：绝对路径直达（default=系统默认程序+win 降级 /
  // choose=win 原生打开方式对话框）。
  FS_OPEN_PATH: 'fs:openPath',
  // 文件预览面板只读读取通道（2026-11-04）：主进程强制 workspace 边界校验（fail-closed）。
  FS_READ_PREVIEW: 'fs:readPreview',
  // 导出目标协商（主→渲染请求 + 渲染→主应答；#3/#4 原生保存框替换）。
  EXPORT_RESOLVE_TARGET: 'export-image:resolveTarget',
  EXPORT_REQUEST_TARGET: 'export-image:requestTarget',
  // 项目级 Skill 管理左栏数据（方案 B 双栏 master-detail）：最近工作区 ∪ 默认工作区（存在性过滤）
  // + 每目录直读 .claude\skills\<子目录>\SKILL.md 的项目 Skill 全集 + 会话计数。只读、无副作用。
  SKILL_PROJECT_DIRS_GET: 'skills:projectDirsGet',
  // UI13-P8 主→渲染推送：项目 Skill 目录清单/内容变化信号（command-source-watcher 指纹变化
  // 即广播；空载荷 {}，渲染层 Skill tab 活跃时收到即重拉 SKILL_PROJECT_DIRS_GET）。广播不受
  // skillAutoSync 门控（项目清单 fs 重拉 ≠ 引擎重探）；桌面/网页渲染层同代码同生效
  //（WORKSPACES_CHANGED 同款推送形态）。
  SKILL_PROJECT_DIRS_CHANGED: 'skills:projectDirsChanged',
  // MCP 管理（设置页 MCP Tab）四通道（docs/plans/2026-10-12-mcp-management-plan.md §2 P4）。
  // SNAPSHOT_GET：无参 invoke → McpSnapshot（{ userServers, projectDirs, userScopeError? }，
  //   用户级/项目级只读脱敏视图，env/headers 只回 key 列表）；现查无副作用（同上先例）。
  // MANAGED_SAVE：body = McpManagedSaveEntry[]（管理库全量替换；McpManagedServer + 瞬态改名
  //   hint envRenameFrom/headersRenameFrom，主进程哨兵还原后剥离）→ { ok: true }；走主进程
  //   saveConfig 互斥链（复用渲染层 config-store 既有并发保护，handler 不直写 store）。
  // OVERRIDE_SET：body = { key: string; enabled: boolean }（key 须带作用域前缀
  //   managed:<name> / user:<name> / project:<dirKey>:<name>）→ { overrides }（最新全量
  //   mcpOverrides）；主进程内直接改 config 再 saveConfig，不经渲染层整包 config。
  // PROBE：body = { target: 'all' } | { target: 'single'; name: string } →
  //   McpProbeReport[]（all=管理库并发探活，60s 缓存逐 key 判定未命中才探；single=主进程按
  //   name 定位已存条目现探、自取明文 env/headers，单元素数组。§1.3 渲染层零明文约束优先于
  //   计划 §2 P4 的 server 字面形状——渲染层不回传 server 定义）。
  MCP_SNAPSHOT_GET: 'mcp:snapshotGet',
  MCP_MANAGED_SAVE: 'mcp:managedSave',
  MCP_OVERRIDE_SET: 'mcp:overrideSet',
  MCP_PROBE: 'mcp:probe',
  // P8 双向写入：user → ~/.claude.json / project → <dir>/.mcp.json 顶层 mcpServers 条目
  // upsert/remove（实现 src/main/modules/mcp/mcp-writer.ts）。body = { scope, dir?, entry, mode }
  // → { overwrote }；project 的 dir 须属已知项目目录集（与 snapshot 同源列表，防任意路径写）；
  // 哨兵值由 writer 按原文件还原，瞬态改名 hint 还原后剥离。
  MCP_WRITE_SCOPED: 'mcp:writeScoped',
  // 作用域导出 JSON（2026-10-18）：body = { scope: 'managed' | 'user' | 'project', dir? } →
  // { ok: true, count }。主进程内取明文（managed=config store / user、project=磁盘 raw 直读）
  // → buildMcpServersExportJson（{"mcpServers":{…}} 形态）→ electron clipboard 写剪贴板。
  // §1.3 渲染层零明文：JSON 文本与 env/headers 明文全程不出主进程，渲染层只拿 count。
  // project 的 dir 须属已知项目目录集（与 WRITE_SCOPED 同源校验）；count = 导出条数，
  // 0 = 当前作用域无服务器（渲染层按钮已按空表禁用，此处防御性兜底，不动剪贴板）。
  MCP_EXPORT_SCOPED: 'mcp:exportScoped',
  // 单服务器 JSON 解析（2026-10-19 mcp-settings-plan-a 点2，表单⇄JSON 双模式的「JSON → 表单」
  // 方向）：body = string（导入 JSON 文本）→ parseMcpServersJson 直转（{ ok: true, servers } |
  // { ok: false, error }）。纯解析无副作用：不落盘、不读配置；三形态导入口径与导入弹窗一致
  //（mcp-config.ts 唯一解析源）。
  MCP_PARSE_JSON: 'mcp:parseMcpJson',
  // E2（2026-11-15 eight-issues）主→渲染推送：MCP 配置外部变更/目录集变更快照失效信号。
  // 空载荷 {}——渲染层 MCP tab 活跃时收到即重拉 MCP_SNAPSHOT_GET；非活跃仅标 stale，
  // 进 tab 时既有现查兜底。发射源：mcp-source-watcher 指纹实变 / WORKSPACE_ADD_RECENT
  // 锚点（E3）。桌面/网页渲染层同代码同生效（SKILL_PROJECT_DIRS_CHANGED 同款形态）。
  MCP_SNAPSHOT_CHANGED: 'mcp:snapshotChanged',
  // 多供应商模型库（设置页=可选项库；密钥明文只在 save 时进主进程，test/query 由主进程自行解密，出主进程只有掩码视图）。
  PROVIDER_LIST: 'config:listProviders',
  PROVIDER_SAVE: 'config:saveProvider',
  PROVIDER_DELETE: 'config:deleteProvider',
  PROVIDER_RESTORE: 'config:restoreProvider',
  PROVIDER_QUERY_MODELS: 'config:queryProviderModels',
  PROVIDER_TEST_MODEL: 'config:testProviderModel',
  // 主→渲染推送：库内容变更（增删改/撤销）后通知所有缓存方（设置页 + 会话选择器）刷新。
  PROVIDERS_CHANGED: 'providers:changed',
  SESSION_LIST: 'session:list',
  SESSION_CREATE: 'session:create',
  SESSION_GET: 'session:get',
  SESSION_DELETE: 'session:delete',
  SESSION_UPDATE: 'session:update',
  // P2 会话置顶（点 S4，方案 A）：body = (sessionId: string, pinned: boolean) → Session | null
  //（null = 会话不存在）。pinned=true 主进程写 Date.now()（epoch ms），false 写 NULL；专用通道 +
  // repo.setSessionPinned（不 bump updated_at）；成功后广播 SESSIONS_CHANGED(upsert) 跨端同步。
  SESSION_SET_PINNED: 'session:setPinned',
  // P4 会话自动命名（计划 2026-10-24-web-sync §3.2.1-6）：首输入兜底名写入。
  // body = (sessionId: string, text: string) → boolean（false = 会话不存在 / 名源不可升级
  // slot|first_input / 文本归一后为空）。主进程 buildFirstInputSessionName 归一（首行/折叠
  // 空白/≤20 截断）；成功后广播 SESSIONS_CHANGED(upsert) 跨端同步标题。
  SESSION_SET_FALLBACK_NAME: 'session:setFallbackName',
  // B1：回合元数据持久化（渲染层回合 result 到达时 fire-and-forget 调用，一次写 messages 三列 cost_usd/duration_ms/ended_at + sessions 两列 last_turn_duration_ms/last_turn_ended_at）。
  SESSION_RECORD_TURN_META: 'session:recordTurnMeta',
  // OPT-10：会话级「单独改 model_override」通道（'session:updateModelOverride'）已删除——全链无调用方。
  SESSION_SEARCH: 'session:search',
  SESSION_ANALYZE_TOPIC: 'session:analyzeTopic',
  MESSAGE_GET_BY_SESSION: 'message:getBySession',
  CHAT_SEND: 'chat:send',
  CHAT_ABORT: 'chat:abort',
  // P5（五项增强 2026-12-01）：运行中「中途引导（Steer）」——长开流 push priority:'next'
  // 温和不中断注入（T1）；附件双轨门控（D-03：直传图片原生直通 / 未挂载非图片 fail-closed）。
  CHAT_STEER: 'chat:steer',
  // P5：前台工具「转后台」——显式带参 query.backgroundTasks(toolUseId)（D-04/T3：严禁无参，
  // 未收 task_started 前无参调用会假阳返 true）。
  CHAT_BACKGROUND_TASK: 'chat:backgroundTask',
  // P8（五项增强 2026-12-01）：后台任务/子 Agent 独立长按 1 秒单任务停止——SDK
  // Query.stopTask(taskId)（8s 有界超时 + 同任务在飞去重，零连坐）；桥接只读双拦截（D-10）。
  CHAT_STOP_TASK: 'chat:stopTask',
  // P6（五项增强 2026-12-01）：点胶囊 [×] 主动清除待桥接思考摘要（broadcast=true 推
  // thinking_bridge_changed(bridge=null) 双端同步消失；幂等——无摘要时 no-op）。
  CHAT_DISMISS_THINKING_BRIDGE: 'chat:dismissThinkingBridge',
  // P7（五项增强 2026-12-01）：最后一条用户消息编辑重发与彻底撤回——原子 7 步（预检 →
  // 停稳 → 可选 rewindFiles → CLI 截断/forkSession → 单事务清 DB+写本会话配置 → 广播
  // session_rewound → 发新回合）；web 端超时 120s（见 web-bridge CHANNEL_TIMEOUT_MS）。
  CHAT_EDIT_LAST_USER_MESSAGE: 'chat:editLastUserMessage',
  // 批次二 #3：运行中回合中途切权限档（streaming input 控制请求，setPermissionMode）。
  CHAT_SET_PERMISSION_MODE: 'chat:setPermissionMode',
  CHAT_EVENT: 'chat:event',
  // SA-2（回合投影只读查询，计划 2026-10-21「回合投影 + 标题质量」）：主进程内存投影旁路
  // 快照/概览。RUNTIME_SNAPSHOT：body = sessionId → TurnProjectionSnapshot | null（无记录/
  // 终态保留期满返回 null）；RUNNING_OVERVIEW：无参 → TurnRunningEntry[]（仅未 ended 投影，
  // 无在跑回合为空数组）。只读、无副作用，不影响既有事件流与落库。
  CHAT_RUNTIME_SNAPSHOT: 'chat:getRuntimeSnapshot',
  CHAT_RUNNING_OVERVIEW: 'chat:getRunningOverview',
  INTERACTION_REQUEST: 'interaction:request',
  INTERACTION_RESPOND: 'interaction:respond',
  INTERACTION_CANCEL: 'interaction:cancel',
  INTERACTION_GET_PENDING: 'interaction:getPending',
  INTERACTION_HISTORY_GET: 'interaction:history:get',
  INTERACTION_HISTORY_RECORD: 'interaction:history:record',
  CONTEXT_UPDATE: 'context:update',
  // 会话改动面板：列出 workingDir 的 git 改动 + 按需取单文件 diff（不抓快照，按需 git diff）。
  CHANGES_LIST: 'changes:list',
  CHANGES_DIFF: 'changes:diff',
  // Git 分支切换器三通道（2026-11-27 UI plan P4b；01-实现细节.md §4.1(4)）：
  // LIST=列本地分支（目录无效/非仓库/git 缺失均静默降级 ok:true+isRepo:false，不报错）；
  // SWITCH=checkout 既有分支；CREATE=checkout -b 新建并切换。workingDir 白名单校验在
  // ipc-handlers isGitBranchAllowedDir（E4 统一目录源 ∪ 默认目录 ∪ 会话库）——防 web 端
  // 对任意宿主机路径执行 git checkout。载荷类型在 shared/git-branch.ts（三端共用纯逻辑单源）。
  GIT_BRANCH_LIST: 'git:listBranches',
  GIT_BRANCH_SWITCH: 'git:switchBranch',
  GIT_BRANCH_CREATE: 'git:createBranch',
  // 点文件「打开」：shell.openPath 用系统默认程序打开，失败时 Windows 降级弹「打开方式」对话框（仓库根解析 + 越界守卫，绝不 resolve(workingDir, rel)）。
  CHANGES_OPEN_FILE: 'changes:openFile',
  // 轮末文件改动（turn-diff，docs/plans/2026-10-26-turn-file-changes-diff-and-web-changes-fix-plan §3.4）：
  // LIST=按会话聚合每轮每文件轻量摘要（轮区间由主进程从 messages 表推导——主流程 user 消息分界，
  // plan-notes N2）；FILE_PATCH=单文件懒加载 patch（渲染层显式传 turnStart/endMessageId，rowid 转区间；
  // 'unavailable' 回空 patch 不抛错）。只读、无副作用、不新推 WS 事件。
  TURN_DIFF_LIST_SUMMARIES: 'turnDiff:listSummaries',
  TURN_DIFF_FILE_PATCH: 'turnDiff:filePatch',
  TASK_ADD: 'task:add',
  TASK_REMOVE: 'task:remove',
  TASK_GET_ALL: 'task:getAll',
  TASK_REORDER: 'task:reorder',
  TASK_SET_PAUSED: 'task:setPaused',
  // D 点：后台任务（task_* 编排）终态输出文件只读（入参 { outputFile }，主进程 512KB 上限 + 截断标记）。
  TASK_OUTPUT_READ: 'task:outputRead',
  // v3 语义：跳过倒计时立即出队（非队首=插队）；熔断后一键全部恢复；面板全量数据拉取。
  TASK_RUN_NOW: 'task:run-now',
  QUEUE_RESUME_ALL: 'queue:resumeAll',
  QUEUE_GET_OVERVIEW: 'queue:getOverview',
  QUEUE_EVENT: 'queue:event',
  // Claude 计划快照：按会话读取 TodoWrite / Task 工具的计划状态。
  CLAUDE_PLAN_GET: 'claude-plan:get',
  // 附件：路径暂存（自绘选中）/ 暂存字节（粘贴·拖放）/ 受控预览 / 移除草稿。
  // 统一发送载荷 ChatSendPayload 经 CHAT_SEND / TASK_ADD 透传，不另设通道。
  // 附件路径暂存（自绘选择器渲染层选中后交主进程读盘/校验/暂存；旧原生 dialog 选择通道 attachment:pick 已删除）。
  ATTACHMENT_STAGE_PATHS: 'attachment:stagePaths',
  ATTACHMENT_STAGE_BYTES: 'attachment:stageBytes',
  ATTACHMENT_PREVIEW: 'attachment:preview',
  ATTACHMENT_REMOVE_DRAFT: 'attachment:removeDraft',
  // 克隆历史消息附件为草稿（异步发送失败后重新编辑用）。
  ATTACHMENT_CLONE_MESSAGE: 'attachment:cloneMessage',
  // 会话导出长图（v3 JPEG / v4.1 PNG 双格式）。可见 renderer ↔ 主进程 ↔ 隐藏 export renderer。
  EXPORT_IMAGE_START: 'export-image:start',
  EXPORT_IMAGE_PROGRESS: 'export-image:progress',
  // B4（D13-F3）：用户取消导出（仅捕获/编码阶段；保存对话框自带取消不占此通道）。
  EXPORT_IMAGE_CANCEL: 'export-image:cancel',
  EXPORT_RENDER_GET_JOB: 'export-render:getJob',
  EXPORT_RENDER_CAPTURE_SELF: 'export-render:captureSelf',
  EXPORT_RENDER_PROGRESS: 'export-render:progress',
  EXPORT_RENDER_WRITE_PAGE_CHUNK: 'export-render:writePageChunk',
  EXPORT_RENDER_FINISH: 'export-render:finish',
  // v4.1 PNG 长图页协议（renderer → 主进程）。JPEG 路径沿用上面 5 个通道不变（其中 PROGRESS 为单向推送）。
  EXPORT_RENDER_PROBE_SELF: 'export-render:probeSelf',
  EXPORT_RENDER_BEGIN_PAGE: 'export-render:beginPage',
  EXPORT_RENDER_FINISH_PAGE: 'export-render:finishPage',
  // 原生 Slash Commands 命令快照：主进程按 sessionId 维护并清洗；renderer 拉取 + 监听全量替换。
  // 独立于 CHAT_EVENT——命令能力是 transient 状态，不被当成聊天消息持久化。
  COMMANDS_GET: 'commands:get',
  COMMANDS_CHANGED: 'commands:changed',
  // D4：全局兜底快照热刷新广播（globalFallback 变化时主→渲染推送）。不经 isSessionActive 守卫——
  // 暂态会话不在 activeSessions，但正是它最需要这路广播；renderer 自行决定覆盖/回填。
  COMMANDS_GLOBAL_CHANGED: 'commands:globalChanged',
  // S5（2026-10-22 six-issues §7.1）：Skill 页「立即刷新」——绕过 60s 节流与「仅空时生效」条件
  // 直接重探全局兜底快照，返回探测后快照（成功 ready/empty；失败 degraded/error 显式终态）。
  // 在飞去重：探测中等待同一 promise，不并发 spawn。
  COMMANDS_REFRESH_GLOBAL: 'commands:refreshGlobal',
  // Task 8：命令来源 provenance 诊断（从已清洗快照派生的脱敏视图：origin/availability 计数 +
  // unknown/hidden 命令名，不含 Query 句柄或原始数据）。只读、无副作用，不触发 probe。
  COMMANDS_GET_DIAGNOSTIC: 'commands:getDiagnostic',
  // IM 机器人（飞书/微信 bridge）：凭据掩码读写 / 状态 / 连通测试 / 扫码登录 / 绑定管理。
  BRIDGE_CONFIG_GET: 'bridge:configGet',
  BRIDGE_CONFIG_SAVE: 'bridge:configSave',
  BRIDGE_STATUS_GET: 'bridge:statusGet',
  BRIDGE_FEISHU_TEST: 'bridge:feishuTest',
  BRIDGE_WECHAT_QRCODE: 'bridge:wechatQrcode',
  BRIDGE_WECHAT_QRCODE_STATUS: 'bridge:wechatQrcodeStatus',
  BRIDGE_BINDING_LIST: 'bridge:bindingList',
  // 平台重启（生命周期修复批次2.4）：设置页「重连」按钮后端——startPlatform 全链（stop→create→start）。
  BRIDGE_PLATFORM_RESTART: 'bridge:platformRestart',
  // 主→渲染推送：平台状态变化。
  BRIDGE_STATUS_CHANGED: 'bridge:statusChanged',
  // 主→渲染推送：桥接运行期自动建会话（首联/悬空重建 /new）成功落库（A3，D01-F2/D12-F4）。
  // 载荷 { sessionId }；渲染层据此去抖重拉会话列表（新会话 ≤1s 进侧栏）并放行该会话的后台事件。
  BRIDGE_SESSIONS_UPSERTED: 'bridge:sessionsUpserted',
  // 主→渲染推送（「网页访问」P2 4a，docs/plans/2026-10-20-web-access-plan.md §3-P2-4a）：
  // 跨端会话列表同步通用信号——主进程在 SESSION_CREATE/SESSION_UPDATE 成功（upsert）与
  // SESSION_DELETE 成功（delete）后经 pushToMainWindow 发射。载荷 { kind, sessionId }；
  // 渲染层（P4）去抖重拉会话列表，delete 命中活动会话先切回暂态。与 BRIDGE_SESSIONS_UPSERTED
  // 并存不合并（桥接通道语义与消费链保持不动，本通道是通用信号）。
  SESSIONS_CHANGED: 'sessions:changed',
  // 「网页访问（局域网）」P3（docs/plans/2026-10-20-web-access-plan.md §3-P3-4）：设置页
  // 信息卡（URL/二维码/令牌）/ 令牌重生成（踢全部已认证连接）/ 复制链接（白名单校验）。
  WEB_ACCESS_GET_INFO: 'webAccess:getInfo',
  WEB_ACCESS_REGENERATE_TOKEN: 'webAccess:regenerateToken',
  WEB_ACCESS_COPY_LINK: 'webAccess:copyLink',
  // ── AI 回复翻译（2026-11-19 UI 五点批次 P5；2026-11-20 修订：+思考块对象、变体三呈现）──
  // START：body = (sessionId, target, sourceText) → TranslationStartResult（立即返回，
  //   译文增量走 TRANSLATION_EVENT 推送——invoke 不携带长任务，规避 web 桥 60s 超时）。
  //   target = { kind:'message'; messageId } | { kind:'thinking'; messageId } |
  //            { kind:'stream' } | { kind:'thinking-stream' }
  //   （流式中正文=stream、流式中思考=thinking-stream；回合落库后由渲染层以
  //   message/thinking + messageId 重建——同文段命中缓存零重译零重复计费）。
  //   幂等扩展语义：同 target 重复 START = 更新源文本续译（流式增长）/缓存全命中即完成（重开）。
  // STOP：body = (translationId) → boolean。收起译文 + abort 在飞段请求（缓存保留）。
  // RETRY：body = (translationId) → boolean。仅重译失败段（已完成段走缓存不重复计费）。
  // GET_STATE：body = (sessionId) → TranslationStateView[]。刷新/重连后重挂载（状态源在主进程）。
  TRANSLATE_START: 'translate:start',
  TRANSLATE_STOP: 'translate:stop',
  TRANSLATE_RETRY: 'translate:retry',
  TRANSLATE_GET_STATE: 'translate:getState',
  // PROBE（2026-11-20 第三轮 R6）：body = (apply?: boolean) → TranslationProbeResult。
  //   一键探测：对启用引擎逐个（串行）发固定短测试文本，返回每引擎 {ok, latencyMs, error}；
  //   apply=true 时把 ok 引擎按 latencyMs 升序重排 order 落盘（失败引擎保序殿后、不自动禁用），
  //   返回携带 appliedOrder 供 UI 显示新序（类型在 shared/translation-core.ts）。
  //   web 桥 120s 超时覆盖（CHANNEL_TIMEOUT_MS，web-bridge.ts）——串行探测 4~6 引擎最坏 ~50s
  //   超 60s 默认；探测可被测试 stub 拦截（__setTranslationTransportForTest，引擎尝试契约）。
  TRANSLATE_PROBE: 'translate:probe',
  // 主→渲染推送：翻译增量/进度/终态（载荷 TranslationEventPayload，携 sessionId 供渲染层过滤；
  //   经 push-bus 桌面 IPC + 网页 WS 同点广播；delta 类在主进程 80ms 节流合帧）。
  TRANSLATION_EVENT: 'translation:event',
} as const;

// ── 文件预览（fs:readPreview）载荷类型：主进程 modules/fs-preview.ts 为实现真相源，桌面/网页渲染层共用。 ──
// （请求载荷为 invoke 直传 [path, confirmOutsideRoot?]：path 字符串 + 可选布尔（用户已在抽屉确认工作区外预览，默认缺省=false 走 fail-closed）；无接口形。）

/** blob 类预览的分类（决定展示组件与上限档）。 */
export type FsPreviewBlobCategory = 'image' | 'media' | 'pdf' | 'docx' | 'xlsx' | 'pptx';

/** 文件预览结果（判别联合）：文本（≤256KB，可截断）/ blob（base64，分类上限截停）/ missing / 失败。
 * 失败形态仅 containment 拒绝携带 code:'outside-root'（2026-11-06 点1：抽屉据此渲染「仍然预览」行动项）；其余失败恒无 code，按 message 消费的既有调用方零影响。 */
export type FsPreviewResult =
  | { ok: true; kind: 'text'; content: string; size: number; truncated: boolean }
  | { ok: true; kind: 'blob'; category: FsPreviewBlobCategory; base64: string; mime: string; size: number }
  | { ok: true; kind: 'missing' }
  | { ok: false; message: string; code?: 'outside-root' };

/** 无引用残留（且类型文件不应有运行时常量）：流式上屏节流间隔真相源在 use-stream.ts 硬编码 50ms（hb12-CHR-01 节流，非防抖），改本值无效。 */
export const STREAM_DEBOUNCE_MS = 50;
export const MODEL_CACHE_TTL_MS = 60 * 60 * 1000;

/** SESSION_CREATE 的可选物化参数：暂态会话首条消息发送前由 renderer 携带。 */
export interface SessionCreateSpec {
  /** 暂态会话 id（renderer 预生成）：物化沿用同一 id，草稿/附件/乐观消息无需迁移 key。 */
  id?: string;
  workingDir?: string | null;
  providerOverride?: string;
  modelOverride?: string;
  /** 暂态期间选定的权限档（null = 跟随全局默认）；主进程按 SESSION_UPDATE 同语义白名单透传。 */
  permissionMode?: PermissionMode | null;
  /** 暂态期间选定的思考强度（null = 跟随全局默认）；白名单语义同上。 */
  thinkingLevel?: ThinkingLevel | null;
  /** 暂态期间无行暂存的附件 id：物化建行后绑定为 draft 记录。 */
  bindTransientAttachmentIds?: string[];
  /** P3（2026-12-01）：暂态会话物化标记——为 true 时建行登记 newlyMaterializedTransientSessions，
   *  CHAT_SEND 首次成功受理后消费该登记更新全局「最近使用」默认模型（唯一写入点）；缺省 false。 */
  fromTransient?: boolean;
}

/** 粘贴/拖放入参：把 renderer 的 Blob bytes 交给主进程暂存（不传文件路径）。 */
export interface StageAttachmentBytesInput {
  sessionId: string;
  filename: string;
  mimeType: string;
  bytes: Uint8Array;
}

/** 受控预览请求：主进程校验会话归属后返回缩略图/原图 bytes，不返回路径。预览链（本 IPC 两参调用）无显式 maxBytes 读侧预检，界由附件暂存上限（图片 10MiB）间接保证；导出链才传显式 maxBytes。 */
export interface AttachmentPreviewRequest {
  sessionId: string;
  attachmentId: string;
  thumbnail: boolean;
}

/** 文件选择结果：逐项返回成功摘要与失败原因（部分成功不丢错误，便于 UI 集中提示）。 */
export interface PickAttachmentsResult {
  attachments: AttachmentSummary[];
  errors: Array<{ filename: string; message: string }>;
}

export interface ChatEventPayload {
  sessionId: string;
  event: CliEvent;
}

export type InteractionPromptKind = 'permission' | 'single-choice' | 'multi-choice' | 'text' | 'long-text' | 'form' | 'confirm';
export type InteractionPreviewKind = 'text' | 'markdown' | 'code' | 'diff' | 'table';

export interface InteractionPromptAction {
  id: string;
  label: string;
  description?: string;
  primary?: boolean;
  danger?: boolean;
}

export interface InteractionPromptPresentation {
  layout?: 'dialog' | 'sidebar' | 'sheet';
  density?: 'compact' | 'default' | 'comfortable';
  size?: 'sm' | 'md' | 'lg' | 'xl';
  accent?: string;
  showPreview?: boolean;
}

export interface InteractionPromptPreview {
  type: InteractionPreviewKind;
  content?: string;
  language?: string;
  headers?: string[];
  rows?: string[][];
}

export interface InteractionPromptOption {
  id: string;
  label: string;
  description?: string;
  value?: unknown;
  primary?: boolean;
  danger?: boolean;
  preview?: string | InteractionPromptPreview;
}

export interface InteractionFormField {
  id: string;
  label: string;
  /** G2：'number' = 数值输入——renderer 仍产出 string，提交侧按 numeric 标记转回数值。 */
  type: 'text' | 'textarea' | 'select' | 'checkbox' | 'number';
  required?: boolean;
  placeholder?: string;
  defaultValue?: string | boolean;
  options?: InteractionPromptOption[];
  /** G2：提交侧需要把 string 转回 number 的字段标记（number/integer 类型与数值 enum select）。 */
  numeric?: boolean;
}

export interface InteractionPromptQuestion {
  id: string;
  title: string;
  description?: string;
  source?: string;
  options: InteractionPromptOption[];
  multiSelect?: boolean;
  allowOther?: boolean;
  otherLabel?: string;
  defaultOptionIds?: string[];
}

export interface InteractionPromptPayload {
  id: string;
  sessionId: string;
  kind: InteractionPromptKind;
  title: string;
  description?: string;
  source?: string;
  toolName?: string;
  toolUseId?: string;
  input?: Record<string, unknown>;
  options?: InteractionPromptOption[];
  questions?: InteractionPromptQuestion[];
  fields?: InteractionFormField[];
  multiSelect?: boolean;
  allowOther?: boolean;
  otherLabel?: string;
  defaultOptionIds?: string[];
  suggestions?: unknown[];
  presentation?: InteractionPromptPresentation;
}
export interface InteractionPromptResponsePayload {
  id: string;
  action: 'submit' | 'cancel';
  // cancel 的来源：'user' = 用户主动拒绝（Esc/拒绝按钮）；'abort' = 系统取消（signal abort/窗口关闭/会话删除/IPC 失败）。
  // permission 映射据此区分——系统取消不能记成「用户拒绝该工具」喂给模型，否则模型在 resume 时读到该
  // tool_result(is_error) 会认定用户拒绝过该工具，本会话后续不再调用（并发误 deny 根因，见 plan-v1 §2-3）。
  // 缺省按 'abort'（中性）处理：宁可不指控用户，也不把非用户意图错记为用户拒绝。
  reason?: 'user' | 'abort';
  selectedOptionIds?: string[];
  questionAnswers?: Record<string, { selectedOptionIds?: string[]; otherText?: string }>;
  fieldValues?: Record<string, string | boolean>;
  otherText?: string;
}

export interface InteractionPromptCancelPayload {
  id: string;
  sessionId: string;
}

// V3-3：交互历史持久化。每次用户提交/取消交互弹窗落库一条，
// 切换会话或重启后仍可在 InteractionPrompt 底部"交互历史"区回看。
export interface InteractionHistoryEntry {
  id: string;
  sessionId: string;
  title: string;
  kind: string;
  summary: string | null;
  action: 'submit' | 'cancel';
  createdAt: string;
}

export interface RecordInteractionHistoryInput {
  sessionId: string;
  title: string;
  kind: string;
  summary?: string | null;
  action: 'submit' | 'cancel';
}

export interface ContextStatsPayload {
  sessionId: string;
  // ── 旧字段（过渡兼容，勿再当当前窗口主值）──
  inputTokens: number;       // 语义已降级为 turn usage（input+cache），保留仅供旧展示兜底
  outputTokens: number;      // 上一轮生成量（参考）
  windowSize: number;        // 上下文窗口容量（真实值或 200k 兜底）
  model: string | null;      // 当前会话模型
  compactedJustNow?: boolean; // CC 自动压缩事件（仅允许出现在压缩后 fresh payload）
  // ── 代际（review-v3 High-2，发布契约必填）──
  // 产生本 payload 的 query 代际（主进程 entry.queryInstance，全局单调递增）。
  // renderer 据此拒收旧回合迟到 payload 与缺代际的可疑 payload。
  queryGeneration: number;
  // 采样时间（Date.now()）：runtime 快照为捕获时刻，/context 终态为 result 时刻（review-v3 §5.1-3）。
  // 采样阶段（review-v4 High-1）：runtime 快照为 query-start/mid-turn/post-turn/post-compaction；
  // 非快照 payload（turn usage/pending/native 对账）为 null。
  refreshedAt: number | null;
  samplePhase: ContextSamplePhase | null;
  // ── 新 canonical 字段（Task 7/8；review-v3 §6.3 + review-v4 Medium-2 全量收紧必填）──
  // 当前窗口主值：可信时来自 SDK getContextUsage().totalTokens 或 native /context used。
  // 契约：所有 canonical 字段必须存在，无数据用 null；缺字段即协议错误（renderer 拒收）。
  currentContextUsedTokens: number | null;
  contextWindowCapacityTokens: number | null;
  currentContextUsedPercent: number | null;
  currentContextRemainingTokens: number | null;
  currentContextRemainingPercent: number | null;
  // turn usage 分解（仅参考，不得驱动圆环）
  turnInputTokens: number | null;
  turnCacheReadTokens: number | null;
  turnCacheCreationTokens: number | null;
  turnOutputTokens: number | null;
  // 来源/新鲜度/一致性（必填：主进程构造路径全部显式填写，renderer 不猜测默认值）
  source: ContextUsageSource;
  freshness: ContextUsageFreshness;
  consistency: 'reconciled' | 'mismatch' | 'unavailable';
  diagnostic: string | null;
  // ── 压缩账单（compact metadata display，纯附加全可选）──
  // 引擎在 compact_boundary 免费附带的账单：压缩前/后 token、清出量、耗时、触发方式。
  // 只在 compactedJustNow 成立的 payload 上挂载（post-compaction 快照 + post-turn 探针两处），
  // 且要求账单代际 === 本回合代际（旧回合账单不跨回合）。不进入 CANONICAL_REQUIRED_FIELDS。
  compactFromTokens?: number;
  compactToTokens?: number;
  compactDroppedTokens?: number;
  compactDurationMs?: number;
  compactTrigger?: string;
}

/**
 * 原生 settings 诊断摘要（Task 3 Step 5，SDK resolveSettings 的可克隆脱敏视图）。
 * 只回来源级联（source + path）、可见 CLAUDE.md 候选、effective 键名——绝不回传 effective 的值
 * （可能含 env/API key 等秘密），日志与 IPC 一律脱敏。
 */
export interface NativeSettingsDiagnostic {
  cwd: string;
  /** 来源级联（低→高优先级）：managed / user / project / local / flag 等。 */
  sources: Array<{ source: string; path?: string }>;
  /** 从 cwd 向上可发现的 CLAUDE.md 候选（CC 会加载的上下文文件）。 */
  claudeMdCandidates: string[];
  /** effective settings 的顶层键名摘要（只取键，不含值）。 */
  effectiveKeys: string[];
  /** G2 警示：逐层（user/project/local）参与会话连接的敏感 env 键名（只回键名，绝不回值）；无敏感键的层不出现。 */
  envKeysBySource: Array<{ source: 'user' | 'project' | 'local'; path: string; envKeys: string[] }>;
}

// 队列事件（v3 语义）：state_changed 携带全量 QueueState 快照，是所有状态迁移的权威通道；
// task_settled 是中断路径（无 result）渲染层更新历史/收口 sending 的唯一信号。
// queue_auto_resumed（X10 followup）：自愈恢复（主进程内部 resumeAllPending，不经 IPC 返回值）
// 后的渲染层 paused 翻转信号——与 queue_halted 的置 true 完全对称。
// tasks_changed（UI13-P1）：任务列表跨端同步——任一端 CRUD 成功后广播该会话最新全量 pending
// 列表（data.tasks），渲染层整体替换 tasks（含顺序与暂停态）。
export type QueueEventType =
  | 'countdown_started'
  | 'countdown_tick'
  | 'state_changed'
  | 'task_started'
  | 'task_settled'
  | 'queue_halted'
  | 'queue_auto_resumed'
  | 'user_message_created'
  | 'tasks_changed';

export interface QueueEventPayload {
  sessionId: string;
  type: QueueEventType;
  taskId?: string;
  data?: Record<string, unknown>;
}

// 流式测试连接事件（TestConnectionPhase / TestConnectionEventPayload）已随弹框测试删除：
// 测试收敛到 PROVIDER_TEST_MODEL（模型行内按钮，invoke 直返 ProviderModelTestResult）。

export type CliDetectionResultAlias = CliDetectionResult;

// ── 「网页访问（局域网）」P3 视图类型（docs/plans/2026-10-20-web-access-plan.md §3-P3-3/4）──
// 单一真相源：main 侧 web-access-server.ts 的 WebAccessRuntimeStatus 为本类型别名，
// preload 类型面（ClaudeLinkAPI.webAccessGetInfo 回包）与主进程同源零漂移。

export type WebAccessRuntimeStatusView =
  | { state: 'off' }
  | { state: 'running'; port: number }
  | { state: 'error'; port: number; message: string };

export interface WebAccessInfoView {
  enabled: boolean;
  status: WebAccessRuntimeStatusView;
  /** http://<IPv4>:<port>/#token=<token>（token 走 hash 片段，计划 §2；仅非 internal IPv4）。 */
  urls: string[];
  /** 令牌明文（桌面设置页展示/复制用；已认证网页端也可调，等同信任域——计划 §3-P3-4 注）。 */
  token: string | null;
  /** 首 URL 二维码 data URL（qrcode toDataURL；生成失败为 null，urls 仍可复制）。 */
  qrDataUrl: string | null;
}

// ── P7（五项增强 2026-12-01）：最后一条用户消息编辑重发与彻底撤回载荷（02-impl-design §3-P7-B）──

/** CHAT_EDIT_LAST_USER_MESSAGE 载荷：编辑态提交的完整有序附件集与新配置。 */
export interface EditLastUserMessagePayload {
  /** 编辑目标 = 该会话最后一条真实用户消息 id（预检不符即 TARGET_STALE）。 */
  targetMessageId: string;
  /** 编辑后的新文本（trim 后与附件集并集不得全空）。 */
  text: string;
  /** 保留的原消息附件 ID（有序，与 newDraftAttachmentIds 按 orderedAttachmentIds 合并）。 */
  keptOriginalAttachmentIds: string[];
  /** 编辑态新上传的草稿附件 ID。 */
  newDraftAttachmentIds: string[];
  /** 最终提交的完整有序附件 ID 列表（元素集 === kept ∪ newDraft，允许混合穿插顺序）。 */
  orderedAttachmentIds: string[];
  /** 'rewind' = 对话 + 文件重置（先 rewindFiles 再截断）；'chat_only' = 仅重置对话。 */
  workspaceMode: 'chat_only' | 'rewind';
  providerOverride: string | null;
  modelOverride: string | null;
  thinkingLevel: ThinkingLevel | null;
  permissionMode: PermissionMode | null;
  /** 新消息的受校验 id（渲染层乐观消息与 DB 行共用同一 ID，重发载荷复用 CHAT_SEND 惯例）。 */
  clientMessageId: string;
}

/** CHAT_EDIT_LAST_USER_MESSAGE 返回：ok 携新消息 id 与升格后附件摘要；失败码五类
 *  （TARGET_STALE 目标已非最后一条 / VALIDATION_FAILED 预检不通过 / REWIND_FAILED 文件回滚
 *  失败——DB 分毫未动 / FORK_FAILED CLI 截断失败 / SEND_FAILED 新回合发起失败）。 */
export type EditLastUserMessageResult =
  | { ok: true; messageId: string; attachments: AttachmentSummary[] }
  | { ok: false; code: 'TARGET_STALE' | 'VALIDATION_FAILED' | 'REWIND_FAILED' | 'FORK_FAILED' | 'SEND_FAILED'; message: string };

// ── P8（五项增强 2026-12-01）：后台任务/子 Agent 独立单任务停止（02-impl-design-p8 + 裁决 D-10/D-12）──

/** stopRunningTask 结构化失败码（小写蛇形，D-10 统一收口；严禁大写蛇形）。 */
export type StopRunningTaskErrorCode =
  | 'invalid_task_id'
  | 'bridge_readonly'
  | 'no_active_session'
  | 'stop_failed'
  | 'timeout';

/** CHAT_STOP_TASK 返回：ok=true（alreadyEnded=true 幂等已结束）/ ok=false（结构化失败，零未捕获异常）。 */
export type StopRunningTaskResult =
  | { ok: true; alreadyEnded?: boolean }
  | { ok: false; code: StopRunningTaskErrorCode; message: string };
