import type { RenderableMessage } from './export-image';
import type { ThinkingLevel } from './thinking';
import type { PermissionMode } from '../permission-resolver';
import type { BridgePlatform } from './bridge';

/** P4 会话自动命名：名源值域（判定函数在 shared/auto-session-name.ts；类型放本文件与
 *  Session 接口同源，申报：计划二选一取 session.ts 方案）。 */
export type SessionNameSource = 'slot' | 'first_input' | 'generated' | 'custom';

export interface Session {
  id: string;
  name: string;
  // P4 会话自动命名（计划 2026-10-24-web-sync §3.2.1-3）：名源。DB 列 name_source NULL=存量行
  // （session-repo 读取侧经 deriveNameSource 按名称形态派生）；'slot'=「会话 N」未命名槽位、
  // 'first_input'=首输入兜底名、'generated'=LLM 概括名、'custom'=用户命名（自动命名永不覆盖）。
  // 渲染层 transient 草稿恒 'slot'。
  nameSource: SessionNameSource;
  cliSessionId: string | null;
  model: string;
  // 会话级供应商选用（ProviderProfile.id）；null = 用全局「最近使用」记忆。
  providerOverride: string | null;
  // 会话当前实际模型 ID（如 glm-4.6）。字段名保留 modelOverride（列已存在），
  // 但取值域已从 sonnet/haiku/opus/fable 别名改为实际模型 ID——别名只作 CC 内部兼容层。
  modelOverride: string | null;
  workingDir: string | null;
  // 该会话的权限档。null = 跟随全局默认（AppConfig.permissionMode），非 null = 该会话显式选定档。
  // UI 用「跟随全局默认」选项表达 null，注入层经 resolveEffectivePermissionMode 回落处理。
  permissionMode: PermissionMode | null;
  maxTurns: number;
  // 该会话的思考强度档位。null = 回落全局默认（AppConfig.defaultThinkingLevel）。
  // 'auto' 与 null 同义（UI 用 'auto' 显式表达「跟随默认」，注入层统一按回落处理）。
  thinkingLevel: ThinkingLevel | null;
  // 会话级 skill 禁用快照（创建时钉住的全局配置副本）；null = 全启用（含功能前存量会话）；
  // 引擎注入见 buildClaudeLinkSettingsBlock。
  skillOverrides: Record<string, 'off'> | null;
  // 会话级 MCP 启停快照（创建时钉住的全局 override 副本；键空间带作用域前缀：
  // 'managed:<name>' | 'user:<name>' | 'project:<normalizeDirKey(dir)>:<name>'）；
  // null = 未钉住/功能前存量会话（注入时回退当前全局 mcpOverrides，§3.14）；
  // 引擎注入见 mergeMcpServersIntoSettings（buildClaudeLinkSettingsBlock 内调用）。
  mcpOverrides: Record<string, 'off'> | null;
  createdAt: string;
  updatedAt: string;
  // P2 会话置顶（点 S4）：置顶时刻（epoch ms）；null = 未置顶（功能前存量会话/已取消）。
  // 排序权威在 listSessions ORDER BY（置顶优先）；侧栏「全部」视图归入「置顶」分组、
  // 项目视图浮到组内顶部，渲染层不自行排序。取消置顶写 null（不删列）。
  pinnedAt: number | null;
  lastContextTokens: number | null;
  lastContextUpdatedAt: string | null;
  // 该会话的上下文窗口容量（持久化）：优先取 SDK result.modelUsage.contextWindow 真值；
  // 缺失时落库 readContextWindow 估算窗口（hb13-v B7 只增不减守卫），post-turn runtime 快照
  // capacity 亦写入。切换会话重建 contextStats 时优先用它，避免回落到 200k 兜底。
  // null 表示尚未连通过（各写入路径均 null 不落库）。
  lastContextWindow: number | null;
  // post-turn 相位持久化的回合末精确占用（used/capacity/采样时间戳）。双来源：官方 /context
  // 探针，或 OPT-5 起成功的 post-turn runtime 快照（探针成功仍照写、后写覆盖）。
  // 重启/切回会话时预填 stale（诚实标注非实时），不冒充 fresh；与 lastContextTokens
  // （历史累计 turn usage）语义不同，此处是「当前窗口已用」的 last-known。
  lastContextUsed: number | null;
  lastContextUsedCapacity: number | null;
  lastContextUsedAt: number | null;
  // 上回合 CLI 实际生效的思考强度（JSONL 真值，静默降级后）。诊断信息：null = 尚无回合/读取失败。
  // 值域 'low'|'medium'|'high'|'xhigh'|'max'；由主进程回合 result 后写入，renderer 只读。
  lastEffectiveEffort: string | null;
  // 最近一回合（产生 result 事件的）耗时与结束时刻（epoch ms）。由渲染层回合结束时经
  // SESSION_RECORD_TURN_META 写入，切会话/重启后仍可显示「上次回复耗时 + 结束时间」。
  // null = 尚无记录（旧会话/用户中断的回合不产生记录）。两字段成对写入，判定以
  // lastTurnDurationMs != null && lastTurnEndedAt != null 为准。
  lastTurnDurationMs: number | null;
  lastTurnEndedAt: number | null;
  // IM 桥接标记（主进程 SESSION_LIST 装饰，非 DB 列）：非 null = 该会话正被对应平台
  // 活跃绑定驱动，桌面端只读（发言仅限 IM 客户端）；解绑/退出登录后回落 null。
  // undefined = 数据源未装饰（transient 草稿等），按未锁定处理。
  bridgePlatform?: BridgePlatform | null;
  // renderer-only 标记：true = 暂态会话（「新会话」草稿态，尚未落库）。
  // 主进程 DB 读出的会话永远没有此字段；首条消息发送前经 materializeActiveTransient
  // 物化为同 id 的 DB 行，物化返回值替换本对象（transient 随之消失）。
  transient?: boolean;
}

export interface Message extends RenderableMessage {
  // 数据库专用字段（导出图片渲染不需要，不进 RenderableMessage）：
  // 原始 CLI/SDK 事件 JSON（审计用，体积大）。
  rawEvent: string | null;
  // 任务队列发起的消息所属 taskId（任务执行链路用）。
  parentTaskId: string | null;
  // P7（五项增强 2026-12-01）：sdkMessageUuid / submittedProviderId / submittedModelId /
  // submittedThinkingLevel / submittedPermissionMode 五字段由 RenderableMessage 继承（可选），
  // message-repo 全量读写；编辑态（composer-edit-store）据此回填工具栏提交配置快照。
}
