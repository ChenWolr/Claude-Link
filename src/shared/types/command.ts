// command.ts
// 原生 Claude Code Slash Commands 跨进程模型。
// 主进程负责从 SDK SlashCommand（sdk.d.ts:6174）清洗成可结构化克隆的 SdkCommand，
// 按 Claude Link sessionId 隔离成 SessionCommandSnapshot；renderer 只消费、不二次持久化。
//
// 这些类型同时被 main（sdk-command-registry / sdk-backend / ipc-handlers）和
// renderer（command-store / ChatInput）引用，故只含可克隆字段（无函数、无 Query 句柄）。

/** 快照来源：标记当前命令列表是从哪条链路获得的，便于 UI 区分 loading/stale/权威。 */
export type CommandSnapshotSource = 'cache' | 'init' | 'probe' | 'changed' | 'degraded' | 'reset';

/** 快照状态：驱动 ChatInput `/` 菜单的 loading / ready / stale / 降级 / 空展示。 */
export type CommandSnapshotStatus = 'loading' | 'ready' | 'stale' | 'degraded' | 'empty' | 'error';

/**
 * 单命令来源（Task 2：区分 builtin / 用户 Skill / 插件 / 项目 / 内部 / 已移除 / 未知）。
 * - 这是单命令的 provenance，不是快照发现链路（CommandSnapshotSource）。
 * - `unknown` 只允许作为显式差异状态（待后续分类任务），不得当作已完成来源。
 */
export type CommandOrigin =
  | 'builtin'
  | 'user-skill'
  | 'project'
  | 'plugin'
  | 'internal'
  | 'removed'
  | 'unknown';

/** 命令可渲染状态：available=菜单可用；hidden=removed/internal 不展示；unknown=来源未知（非完成态）。 */
export type CommandAvailability = 'available' | 'hidden' | 'unknown';

/**
 * 来源分类所需上下文（来自 system.init 的 skills / plugins / slash_commands）。
 * project 文件来源无 SDK 结构化字段，经 evidence（sdk-command-origin 磁盘扫描）通道分类生效。
 */
export interface CommandOriginContext {
  skills: string[];
  plugins: string[];
  slashCommands: string[];
  /** 文件/插件元数据建立的可验证命令来源与 canonical name 映射。 */
  evidence?: {
    origins: Record<string, CommandOrigin>;
    canonicalNames: Record<string, string>;
  };
}

/** 空上下文：无 skills/plugins/evidence 时，命令靠结构化 provenance（若传入）、removed/internal/'(user)' 描述特征与已知 builtin 名称分类。 */
export const EMPTY_COMMAND_ORIGIN_CONTEXT: CommandOriginContext = {
  skills: [],
  plugins: [],
  slashCommands: [],
};

/**
 * SDK SlashCommand 经主进程 toSdkCommand 清洗后的可序列化形态。
 * 仅保留 UI 需要的字符串字段；aliases 缺省为 []。source 固定 'sdk'（Workflow/Agent Teams/
 * sub-agent 不伪造为 slash command，见计划 §0.3）。
 * origin / availability 由 toSdkCommand 依 CommandOriginContext 分类得出；SDK 当前没有结构化
 * provenance 字段，故这两项是 Claude Link 侧的可验证分类，不表示 SDK 官方来源标注。
 */
export interface SdkCommand {
  name: string;
  description: string;
  argumentHint: string;
  aliases: string[];
  source: 'sdk';
  /** 单命令来源分类（unknown 只作显式差异，不作完成）。 */
  origin: CommandOrigin;
  /** 可渲染状态：removed/internal → hidden；来源无法判断 → unknown；其余 available。 */
  availability: CommandAvailability;
}

/** 单会话命令快照：按 sessionId 隔离，commands_changed 全量替换（不 concat）。 */
export interface SessionCommandSnapshot {
  sessionId: string;
  commands: SdkCommand[];
  status: CommandSnapshotStatus;
  source: CommandSnapshotSource;
  updatedAt: string | null;
  error?: string;
  /**
   * 用户级命令来源目录（~/.claude/{commands,skills}）的出生指纹（D5 旧会话惰性刷新）。
   * replace 写入时由调用方附带（watcher 未启动时缺省 → 字段缺省，不触发指纹比对）。
   * 比用户级与项目级出生指纹：用户级变更影响所有会话（D5）；项目级变更经 P2-14 比对，重开菜单即判 stale 免费重探。
   */
  originFingerprint?: string;
  /**
   * P2-14：项目级命令来源目录（<会话 cwd>/.claude/{commands,skills}）的出生指纹。
   * probe 成功时由调用方附带；快照缺省 → 不做项目级比对（不误标 stale）。
   * 项目目录文件变更后，重开菜单经 isSnapshotOriginStale 判 stale 免费重探。
   */
  projectOriginFingerprint?: string;
}

/**
 * 主→渲染推送的命令变更 payload。
 * 独立于 ChatEventPayload——命令能力是 transient 状态，不被当成聊天消息持久化（计划 Task 2 Step 4）。
 */
export interface CommandChangedPayload {
  sessionId: string;
  snapshot: SessionCommandSnapshot;
}

/**
 * 全局兜底快照热刷新广播 payload（D4 COMMANDS_GLOBAL_CHANGED）。
 * snapshot 为哨兵 sessionId（GLOBAL_FALLBACK_SESSION_ID）的全局兜底快照；renderer 侧由
 * command-store.applyGlobalFallback 决定消费方式（暂态覆盖 / 空命令已物化会话回填）。
 */
export interface CommandGlobalChangedPayload {
  snapshot: SessionCommandSnapshot;
}

/** 新会话创建 / probe 进行中 / 无数据时的初始快照：loading + 空命令。 */
export function createDefaultCommandSnapshot(sessionId: string): SessionCommandSnapshot {
  return {
    sessionId,
    commands: [],
    status: 'loading',
    source: 'cache',
    updatedAt: null,
  };
}

// ── 项目级 Skill 管理（2026-09-17 方案 B 双栏 master-detail）──────────────────
// 主进程直读 <dir>\.claude\skills\<子目录>\SKILL.md 的枚举结果模型（只含可克隆字段）。

/**
 * 单个项目级 Skill：frontmatter 的 name/description（name 缺省子目录名，description 缺省空串）。
 * dirName = 真实子目录名（P2-3 键名口径，2026-09-18 Phase 0-2 实验裁决：引擎 skillOverrides
 * 只认目录名——模型清单过滤与键入拦截都在目录名层，frontmatter 名键零效果，渲染层开关键取此键）。
 */
export interface ProjectDirSkill {
  name: string;
  dirName: string;
  description: string;
}

/** 左栏一个项目目录条目：路径/目录名/是否默认工作区/会话计数/该目录的项目 Skill 全集。 */
export interface ProjectDirEntry {
  path: string;
  name: string;
  isDefault: boolean;
  sessionCount: number;
  skills: ProjectDirSkill[];
}

/** SKILL_PROJECT_DIRS_GET 的返回载荷（每次进 Skill tab 现查全量；recent ≤12 条，独立 defaultDir 并入时至多 13；本地目录毫秒级，坏目录单目录 3s 超时预算兜底）。 */
export interface SkillProjectDirsPayload {
  dirs: ProjectDirEntry[];
  /**
   * R-1（2026-09-19）：全局作用域（~/.claude/skills）skill 的 frontmatter 名→目录名映射
   * （键=目录名口径的数据源；同名 fm 冲突 first-wins，与项目枚举去重口径一致）。
   * ConfigPage 现查时写入 commandStore.userSkillDirNames，供开关键合并与 '/' 菜单过滤同源消费。
   */
  userSkillDirNames: Record<string, string>;
  /**
   * Y-1（2026-09-19 X-123 批独立评审 §2）：用户根（~/.claude/skills）枚举超时标记——
   * true=映射内容不可信（3s 预算耗尽），渲染层不得覆盖映射槽/不得置就绪旗标（X-1 清理门控与
   * X-2 开关禁用自然兜住）；缺省/false=真实枚举结果（含「不存在/读失败 → 空对象」合法空）。
   * userSkillDirNames 恒为对象（超时态由本标记表达，槽/seam/attach 消费链零触碰）。
   */
  userSkillDirNamesTimedOut?: boolean;
  /**
   * P2a（2026-11-27 计划 §2.2.1）：本地 ~/.claude/skills 磁盘直读出的完整 Skill 条目（与
   * userSkillDirNames 同一轮枚举产出，仅本地目录毫秒级 IO），用于引擎未就绪（探测中/超时失败/
   * CLI 缺失）时设置 → SKILL 秒开展示与降级兜底（渲染层 mergeGlobalUserSkills 合并消费）；
   * 超时（userSkillDirNamesTimedOut=true）时为 []。
   */
  userSkillsDisk?: ProjectDirSkill[];
}

/**
 * 命令来源诊断摘要（Task 8）：某会话命令列表的 provenance 脱敏视图，供 renderer 展示来源徽章。
 * 从已清洗的 SessionCommandSnapshot 派生（聚合计数 + unknown/hidden 命令名），只读、无副作用、
 * 不触发 probe；绝不回传 SDK Query 句柄或未经清洗的原始数据。origin=unknown 命令名显式列出，
 * 让「来源未知」作为可见差异状态（计划：unknown 不得当作 builtin 完成）。
 */
export interface CommandProvenance {
  sessionId: string;
  /** 命令总数（已清洗去重）。 */
  total: number;
  /** 按 origin 分桶计数。 */
  byOrigin: Record<CommandOrigin, number>;
  /** 按 availability 分桶计数。 */
  byAvailability: { available: number; hidden: number; unknown: number };
  /** 来源未知命令名（origin=unknown，显式差异，需后续分类任务）。 */
  unknownNames: string[];
  /** 隐藏命令名（removed/internal，菜单不展示但保留诊断可见性）。 */
  hiddenNames: string[];
  generatedAt: string;
}
