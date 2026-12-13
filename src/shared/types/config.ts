// Claude Code 的模型类型别名（CLI 通过 env.ANTHROPIC_DEFAULT_<ALIAS>_MODEL 映射到实际模型）。
export type ModelAlias = 'sonnet' | 'haiku' | 'opus' | 'fable';
import type { NonAutoThinkingLevel } from './thinking';
import type { PermissionMode } from '../permission-resolver';

// ── AI 回复翻译引擎组（2026-11-19 UI 五点批次 P5；2026-11-20 第三轮 R6 免费网页 MT 引擎终稿）──
// 出厂种子常量在 shared/translation-core.ts（DEFAULT_TRANSLATION_ENGINES，单一真相源，config-manager
// 与渲染层 defaultConfig 共用；先例 WEB_ACCESS_DEFAULT_PORT 于 shared/web-access-protocol.ts）。
// sanitize 纪律（§5.2.2）：写路径不清洗、读路径 getConfig 恒产出该键（sanitizeTranslationConfig）；
// 旧配置缺键读出种子不报错、不迁移不升版。

// 2026-11-22 扩容批次 p7/W4 终态五 kind：google-gtx（用户裁决「谷歌先剔除掉」）与 baidu-web
// （死引擎清理）已移出联合类型——适配器/端点常量/种子同步整链删除，存量条目经
// sanitizeTranslationConfig 读路径剔除+规范种子补齐归一（见 shared/translation-core.ts）。
// 2026-12-01 五项增强批次 P1：2026-11-24 停服下线的原第三位免费引擎移出联合类型，
// volcengine-web（火山翻译免费网页接口）接入——存量死条目经 sanitize 读路径剔除 +
// seed-volcengine-web 补齐归一（同上，D-07 order 连续重赋）。
export type TranslationEngineKind = 'bing-web' | 'alibaba-web' | 'volcengine-web' | 'sogou-web'
                                  | 'youdao-web';

export interface TranslationEngineConfig {
  // uuid（出厂种子用稳定可读字面 id）
  id: string;
  kind: TranslationEngineKind;
  enabled: boolean;
  // 优先级，小者先；探测「按结果应用」按延迟升序改写此值
  order: number;
  // 存量配置兼容只读废键（2026-12-01 五项增强批次 P2）：5 引擎固定官方域、endpoint 无任何
  // 配置语义；sanitizeTranslationConfig 读路径统一剥离（含 bing-web，空白/域名/带协议脏值均剥），
  // 产出条目不含 'endpoint' 键——字段保留仅为旧配置反序列化不报错（旧 UI 输入框已整节点拆除）
  endpoint?: string;
  // 出站经代理（出厂种子全直连缺省；字段与 sanitize 透传保留——机械休眠面，评审 P3-7 口径：
  // 无出厂/UI 入口消费者，将来引擎加回即恢复消费）
  useProxy?: boolean;
}

export interface TranslationConfig {
  // 出厂种子五条（P1 2026-12-01 终态序）：bing-web(0)/alibaba-web(1)/volcengine-web(2)/
  // sogou-web(3)/youdao-web(4)，全 enabled 全直连；存量配置经 sanitize 读路径归一恰五引擎
  //（含停服引擎死条目剔除 + seed-volcengine-web 补齐 + order 连续重赋）
  engines: TranslationEngineConfig[];
  // 翻译专用出站代理地址字段已随 2026-11-22 扩容批次 p8/W4 P1-B 代理面回撤整链删除——它存在的
  // 唯一理由是 google（已剔除）；存量键经 sanitizeTranslationConfig 读路径剥离，出站代理仅剩
  // env（HTTPS_PROXY 等）> Electron 系统代理链（useProxy:true 引擎消费）。
}

// 网页访问（局域网直连）配置（docs/plans/2026-10-20-web-access-plan.md P1）。默认关：
// enabled=false 时完全不监听任何端口。allowedHosts 是 Host 白名单（防 DNS rebinding）的
// 隧道/反代域名预留（默认 []，本期局域网直连不内置 tunnel 客户端）；清洗规则见
// shared/web-access-protocol.ts 的 sanitizeWebAccessConfig（[1024,65535] 端口、上限 8 条、
// trim/去重/小写化）。
// token 刻意不在此形状内：存 electron-store 独立键 webAccessToken（config-manager 的
// getWebAccessToken/setWebAccessToken 存取），与 providerProfiles 先例一致——不进 defaults、
// 不进公开 AppConfig 形状，config:get 等公开读路径永不携带。
export interface WebAccessConfig {
  enabled: boolean;
  port: number;
  allowedHosts: string[];
}

export interface AppConfig {
  provider: 'anthropic' | 'openrouter' | 'bedrock' | 'vertex';
  providerName: string;
  providerNote: string;
  apiKey: string;
  // hb10 P2-4：全局 apiKey safeStorage 解密失败时为 true（renderer 出口 apiKey 置空串）；
  // 未损坏时省略（undefined）。
  apiKeyBroken?: boolean;
  // hb10-CFG-04：最近一次 saveConfig 的 settings.local.json 投影是否成功（渲染层保存徽标用）。
  // 仅 saveConfig 返回值携带；CONFIG_GET 返回值不含（省略=undefined）。
  projectionOk?: boolean;
  apiBaseUrl: string;
  defaultModel: string;
  advancedJson: string;
  cliPath: string | null;
  cliVersion: string | null;
  workingDirectory: string | null;
  // 全局默认权限档（新会话与未单独设权限的会话回落到此值）。会话级 Session.permissionMode
  // 为 null = 跟随此全局默认，非 null = 该会话显式选定档（见 permission-resolver）。
  permissionMode: PermissionMode;
  maxTurns: number;
  // 队列任务总开关（默认关）。开：回复生成中会话框可继续输入发送并入队 + 回合结束后按间隔自动
  // 执行队列；关：回复生成中禁止发送（旧行为），队列不自动执行，「立即执行」/「全部恢复」同样
  // 被开关闸拦下（仅「全部恢复」可解除暂停、不计时）——开关关即队列完全冻结，任务保持 pending。
  queueEnabled: boolean;
  // 队列任务间隔（分钟，1-60，默认 5）。
  taskDelayMinutes: number;
  themePaletteId: string;
  fontScale: 'small' | 'medium' | 'large';
  // 默认思考强度档位（新会话与未单独设档的会话回落到此值）。
  // 'auto' 在全局层无意义（全局默认本身就是 auto 的回落目标），用 NonAutoThinkingLevel 编译期拦截。
  defaultThinkingLevel: NonAutoThinkingLevel;
  // 引擎后台请求六开关（默认全开=注入六键，UI 已隐藏——用户定案 09-05；存量配置显式 false 优先）。
  // 勾选/true 时向全部引擎子进程注入对应 env 键='1'（双通道：buildSpawnEnv 进程 env +
  // buildClaudeLinkSettingsBlock settings.env，子进程继承）。永不注入 '0'（引擎对这类键按
  // env 存在/非空直判 truthy，'0' 亦视为开）。disableNonessentialTraffic 字段名沿用旧单开关
  //（存量配置免费迁移），语义=版本检查/错误上报/反馈通道等非模型类联网；对模型类后台
  // 小请求无效（2026-09-05 取证定案：洪流本体=count_tokens 404 后的 mt=1 计数 fallback）。
  disableAutoMemory: boolean;
  disableBackgroundTasks: boolean;
  disableCron: boolean;
  disableFeedbackSurvey: boolean;
  disableTelemetry: boolean;
  disableNonessentialTraffic: boolean;
  // 子 Agent 默认后台运行（2026-12-05 七项修复 A3，决策 D1/D8）：开启时①压过历史隐藏开关
  // disableBackgroundTasks——buildSpawnEnv / buildClaudeLinkSettingsBlock 不注入
  // CLAUDE_CODE_DISABLE_BACKGROUND_TASKS（启用=不注入该禁用键，绝不赋 '0'）；②生产
  // buildSdkOptions 挂 PreToolUse('Agent|Task') 自动后台化 + 追加精简系统引导；③防吞唤醒
  // 竞态闭环（hasPendingBgNotificationDuringTurn + 10s 空等收口）。关闭时完整恢复旧行为
  //（尊重 disableBackgroundTasks、零 hook、零引导）。必填：主进程 getConfig 归一化恒产出该键
  //（?? true 兜底，不覆盖用户显式 false）、渲染层 defaultConfig 有默认 true。
  subagentAlwaysBackground: boolean;
  // 多供应商库（r3-r9）：「最近一次会话选用」的记忆性字段，只作新会话初始值，不是选用语义。
  // 供应商档案本体（含加密 key）只在主进程 config-manager 内部，经 config:listProviders 以
  // ProviderProfileView（掩码）出主进程，故不进 AppConfig 公开形状。
  lastUsedProviderId: string | null;
  lastUsedModelId: string | null;
  // 失焦系统通知开关：主窗口未聚焦时，会话完成 / 网络异常中断是否弹桌面右下角系统通知。
  // 仅控制「离开会话后」的通知；窗口聚焦时本就静默（见 session-completion-notifier 守卫）。
  notifyOnLeave: boolean;
  // 后台运行开关：为 true 时托盘图标常驻（启动即创建，运行中右下角可见），点击窗口关闭
  // 按钮只把主窗口隐藏到系统托盘，而非退出进程；需在托盘图标右键「退出」才真正结束程序。
  // 为 false 时无托盘，关闭窗口直接退出（现状行为）。
  minimizeToTray: boolean;
  // reasoning_replay（DeepSeek thinking 回传 400）自动重试开关：回合结束后主进程以相同
  // 用户文本自动重发一次（单次、~2s 延迟、同文本防重入）。默认开（同形状重放大概率通过）。
  autoRetryReasoningReplay: boolean;
  // 全局 skill 禁用开关（配置页「Skill 管理」节维护）。仅 Claude Link 生效：经 Options.settings
  //（flag 层）按会话钉住值注入引擎，不写入用户 ~/.claude/settings.json。键为 skill canonical 名。
  // 必填：主进程 getConfig sanitize 恒产出该键、渲染层 defaultConfig 有默认 {}（全启用）。
  skillOverrides: Record<string, 'off'>;
  // MCP 管理库（docs/plans/2026-10-12-mcp-management-plan.md P1）：Claude Link 自有的
  // MCP 服务器集合（设置页 MCP Tab 增删改/JSON 导入），默认 []。
  // 必填：主进程 getConfig sanitize 恒产出该键（同 skillOverrides 的兜底语义：写路径不清洗、
  // 读路径 sanitize，旧配置缺键不报错读出 []）；渲染层 defaultConfig 有默认 []。
  mcpServers: McpManagedServer[];
  // MCP 启停 override（三层作用域共用一张二值表），默认 {}（全启用）。键空间（带作用域前缀）：
  //   'managed:<name>' | 'user:<name>' | 'project:<normalizeDirKey(dir)>:<name>'
  // 键存在且值 === 'off' = 禁用；键缺失 = 启用（与 skillOverrides 二值语义一致：拨开=delete、
  // 拨关=置 'off'）。必填：主进程 getConfig sanitize 恒产出该键、渲染层 defaultConfig 有默认 {}。
  mcpOverrides: Record<string, 'off'>;
  // 网页访问（局域网）开关，默认关（形状见 WebAccessConfig）。必填：主进程 getConfig sanitize
  // 恒产出该键（老配置缺键读出默认值不报错、不迁移不升版，同 mcpServers 先例）；渲染层
  // defaultConfig 有默认值。token 刻意不在此形状内：存 electron-store 独立键 webAccessToken
  //（与 providerProfiles 先例一致），config:get 永不携带。
  webAccess: WebAccessConfig;
  // P6（2026-11-29 ui-v2）：已彻底停用自动同步，默认 false（兼容存量字段保留）；watcher
  // triggerGlobalProbe 恒跳过，重探仅经手动单作用域刷新与会话开启探测（README 同步）。
  skillAutoSync: boolean;
  // AI 回复翻译引擎组（R6；形状见上方 TranslationConfig）。可选字段是刻意的：主进程 getConfig
  // sanitize 恒产出该键（sanitizeTranslationConfig 兜底种子），渲染层 defaultConfig（config-store）
  // 不携带亦可经类型检查——消费侧一律 `?? DEFAULT_TRANSLATION_ENGINES` 双保险（零配置开箱）。
  translation?: TranslationConfig;
}

// Claude Link 管理库内的单台 MCP 服务器（§1.1 数据模型）。只承载定义，不含启停状态
//（启停在 AppConfig.mcpOverrides，按作用域前缀键引用本表 name）。
export interface McpManagedServer {
  id: string; // crypto.randomUUID()
  // 唯一，^[A-Za-z0-9_-]{1,64}$（工具名 mcp__<name>__<tool> 对 name 的约束；重名 sanitize 保留第一条）。
  name: string;
  description: string; // 默认 ''
  transport: 'stdio' | 'http' | 'sse';
  command?: string; // stdio 必填（transport 与必填不匹配 → sanitize 整条丢弃）
  args?: string[];
  env?: Record<string, string>;
  url?: string; // http/sse 必填
  headers?: Record<string, string>;
  // 探活超时覆盖（2026-10-19 mcp-settings-plan-a 点1；2026-10-27 p2 默认 10s→30s）：可选正整数（1..120000，毫秒），
  // 缺省沿用探活默认 30s（运行时生效值经 mcp-probe resolveProbeTimeoutMs：非法/缺省 → 30000（DEFAULT_PROBE_TIMEOUT_MS）、
  // 超配封顶 120000）。仅影响探活与导出/写盘（sanitize/export/writer/视图/解析全链透传），
  // 不注入 SDK 会话（toSdkMcpServerConfig 不携带本字段，会话行为零变化）。
  timeoutMs?: number;
  createdAt: number;
  updatedAt: number;
}

// ── 多供应商 × 无限模型库（设置页 = 可选项库，会话内选用）────────────────
// 公开形状不含任何密钥材料：明文只在主进程内存，密文只在 electron-store 落盘。
export interface ProviderProfile {
  id: string; // uuid
  name: string; // 显示名（必填）
  note: string; // 备注（可选）
  apiBaseUrl: string; // 必填
  models: ProviderModel[]; // 无限，顺序即展示序
  createdAt: number;
  updatedAt: number;
}

export interface ProviderModel {
  id: string; // 模型 ID（同供应商内唯一，重复添加报错）
  name: string; // display_name，手动添加时 = id
  maxTokens: number; // 端点返回的 max_output_tokens（中转网关缺省时回退 max_tokens/context_length），未知为 0
  source: 'queried' | 'manual';
  addedAt: number;
  // 手动指定的上下文窗口（token）；undefined/null/0 = 未设置。分母优先级：
  // per-model 手动 > SDK 上报（modelUsage.contextWindow）> 默认 200k。
  // 同 ID 模型在不同供应商下互不影响（窗口配置随各供应商库内自己的模型条目走）。
  contextWindow?: number | null;
}

// 落盘形状：encryptedApiKey 与全局 apiKey 同机制（safeStorage 优先，不可用时明文降级）。
export interface StoredProviderProfile extends ProviderProfile {
  encryptedApiKey: string | null;
  apiKeyEncoding: 'safeStorage' | 'plain' | null;
}

// 渲染层视图：apiKey 只剩掩码（sk-…****xxxx）。
export interface ProviderProfileView extends ProviderProfile {
  apiKeyMasked: string;
  hasApiKey: boolean;
  // hb10 P2-4：safeStorage 解密失败（换机/重装）= 密钥损坏——列表行显示「密钥损坏，请重新输入」。
  // 未损坏时省略（undefined），与 hasApiKey=true 的正常态区分。
  apiKeyBroken?: boolean;
}

// 保存档案的输入：apiKey 仅在创建/修改时以明文进入主进程，落盘前加密；
// 编辑时省略（undefined/null）、显式空串或掩码串（sk-…****）= 保留原密钥（不改动，
// hb12-CFG-02）；显式清除走 clearApiKey:true（见下方字段注释）。
// models 提供时整体替换（增删模型走此路径；renderer 持有完整无密钥列表）。
export interface ProviderSaveInput {
  id?: string | null;
  name: string;
  note?: string;
  apiBaseUrl: string;
  apiKey?: string | null;
  // hb13-v B4（F-06 / hb12-CFG-02）：显式清除通道——true=抹掉已存密文（渲染层暂无入口，
  // 供直调/后续 UI 使用）；省略=false=不触碰；apiKey:'' 仍为「不改动」（语义不变）。
  clearApiKey?: boolean;
  models?: ProviderModel[];
}

// config:listProviders 的返回：档案视图 + 最近选用记忆（会话选择器解析显示用）。
export interface ProviderLibrarySnapshot {
  providers: ProviderProfileView[];
  lastUsedProviderId: string | null;
  lastUsedModelId: string | null;
}

export interface ProviderInfo {
  id: string;
  name: string;
  apiBaseUrl: string;
  modelsEndpoint: string;
}

export interface ModelInfo {
  id: string;
  name: string;
  maxTokens: number;
}

// 自动检测 Claude Code 系统配置的类型（DetectedClaudeConfig / DetectedOauthAccount）已随
// 2026-09-20 死链路删除：检测通道无 UI 入口却保留明文 apiKey 回传渲染进程的能力。

/** 死类型（全项目零引用）：旧顶部「测试连接」弹框时代残留；现行测试结果由 connection-tester.ts 的 ProviderModelTestResult 承载。清理时可整接口删除。 */
export interface ConnectionTestResult {
  success: boolean;
  message: string;
  responsePreview?: string;
  durationMs?: number;
}
