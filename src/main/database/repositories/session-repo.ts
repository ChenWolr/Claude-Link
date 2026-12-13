import { v4 as uuidv4 } from 'uuid';
import type { Session } from '../../../shared/types/session';
import { isValidThinkingLevel } from '../../../shared/types/thinking';
import { isValidPermissionMode } from '../../../shared/permission-resolver';
import { isAutoSessionName, deriveNameSource, isUpgradableNameSource, buildFirstInputSessionName } from '../../../shared/auto-session-name';
import type { SessionNameSource } from '../../../shared/types/session';
import { getConnection } from '../connection';
import { parseSessionSkillOverrides } from '../../modules/sdk-skill-overrides';
import { parseSessionMcpOverrides } from '../../modules/mcp/sdk-mcp';
import { normalizeSearchText } from '../../utils/search-normalizer';
import { normalizeDbTime } from '../../../shared/time';

interface SessionRow {
  id: string;
  name: string;
  // P4 会话自动命名：名源标记（NULL = 功能前存量行，toSession 读取侧派生）。
  name_source: string | null;
  cli_session_id: string | null;
  model: string;
  provider_override: string | null;
  model_override: string | null;
  working_dir: string | null;
  permission_mode: Session['permissionMode'];
  max_turns: number;
  thinking_level: string | null;
  skill_overrides: string | null;
  mcp_overrides: string | null;
  // P2 会话置顶（点 S4）：置顶时刻 epoch ms；NULL = 未置顶。
  pinned_at: number | null;
  created_at: string;
  updated_at: string;
  last_context_tokens: number | null;
  last_context_updated_at: string | null;
  last_context_window: number | null;
  last_context_used: number | null;
  last_context_used_capacity: number | null;
  last_context_used_at: number | null;
  last_effective_effort: string | null;
  last_turn_duration_ms: number | null;
  last_turn_ended_at: number | null;
}

function toSession(row: SessionRow): Session {
  return {
    id: row.id,
    name: row.name,
    // P4：名源——DB 显式值直用；NULL/脏值按名称形态派生（存量行零扰动）。
    nameSource: deriveNameSource(row.name_source, row.name),
    cliSessionId: row.cli_session_id,
    model: row.model,
    providerOverride: row.provider_override ?? null,
    modelOverride: row.model_override ?? null,
    workingDir: row.working_dir,
    // 脏值兜底：DB 值非法（手改/历史脏数据）时回落 null（= 跟随全局默认）。
    permissionMode: isValidPermissionMode(row.permission_mode) ? row.permission_mode : null,
    maxTurns: row.max_turns,
    // 脏值兜底：DB 值非法（手改/历史脏数据）时回落 null（= 跟随全局默认）。
    thinkingLevel: isValidThinkingLevel(row.thinking_level) ? row.thinking_level : null,
    // 脏值兜底：NULL/空串/脏 JSON/非法值一律回落 null（= 全启用，与功能前存量会话一致）。
    skillOverrides: parseSessionSkillOverrides(row.skill_overrides),
    // 脏值兜底：NULL/空串/脏 JSON/无合法条目一律回落 null（= 未钉住/功能前存量，
    // 注入链回退当前全局 mcpOverrides，§3.14）。
    mcpOverrides: parseSessionMcpOverrides(row.mcp_overrides),
    // P2 会话置顶：epoch ms；NULL = 未置顶（功能前存量会话天然未置顶）。
    pinnedAt: row.pinned_at ?? null,
    createdAt: normalizeDbTime(row.created_at),
    updatedAt: normalizeDbTime(row.updated_at),
    lastContextTokens: row.last_context_tokens,
    lastContextUpdatedAt: normalizeDbTime(row.last_context_updated_at),
    lastContextWindow: row.last_context_window,
    lastContextUsed: row.last_context_used,
    lastContextUsedCapacity: row.last_context_used_capacity,
    lastContextUsedAt: row.last_context_used_at,
    lastEffectiveEffort: row.last_effective_effort ?? null,
    lastTurnDurationMs: row.last_turn_duration_ms,
    lastTurnEndedAt: row.last_turn_ended_at,
  };
}

export function createSession(
  name: string,
  model: string,
  workingDir: string | null = null,
  id?: string,
): Session {
  const db = getConnection();
  // id 可由调用方指定：暂态会话物化沿用 renderer 生成的 uuid，让草稿 key（chat-draft-store
  // 按 sessionId 索引）与附件 id 无需迁移。缺省时行为与旧版完全一致（自生成 uuid）。
  const sessionId = id ?? uuidv4();

  // permission_mode 显式写 NULL（= 跟随全局默认 AppConfig.permissionMode），
  // 不落 'default'——否则会钉死新会话为默认档，全局默认权限永远不生效。
  // P4（nameSource）：建行即落名源——物化名「会话 N」→ 'slot'（可升级）；用户暂态期间手工
  // 命名（自然名透传，hb13-v A5 物化契约）与桥接会话（`[平台] 昵称`，批次4.4 前缀 UX）→
  // 'custom'（自动命名/重试永不覆盖，对齐 F4 语义与实现标准 #3）。申报：计划 §3.2.1-4 字面为
  // 「显式写 'slot'」，会把上述两类自然名会话误标可升级（首输入兜底会覆盖用户名/桥接前缀名），
  // 故按名称形态派生，与 NULL 存量行读取侧 deriveNameSource 同一判据。
  const nameSource: SessionNameSource = isAutoSessionName(name) ? 'slot' : 'custom';
  db.prepare(
    `INSERT INTO sessions (id, name, model, working_dir, permission_mode, name_source)
     VALUES (@id, @name, @model, @workingDir, NULL, @nameSource)`,
  ).run({ id: sessionId, name, model, workingDir, nameSource });

  const session = getSession(sessionId);
  if (!session) {
    throw new Error(`Failed to create session ${sessionId}`);
  }

  return session;
}

export function getSession(id: string): Session | null {
  const row = getConnection()
    .prepare('SELECT * FROM sessions WHERE id = ?')
    .get(id) as SessionRow | undefined;
  return row ? toSession(row) : null;
}

export function listSessions(): Session[] {
  const rows = getConnection()
    // P2 会话置顶（点 S4）：置顶行最前（组序权威在 SQL，渲染层分组/视图只消费传入序），
    // 组内按置顶时刻 DESC（后置顶在前）；未置顶保持原 updated_at DESC, rowid DESC（p2-16 tiebreaker 保留）。
    // searchSessions 复用本函数，搜索态天然继承置顶排序。
    .prepare('SELECT * FROM sessions ORDER BY (pinned_at IS NOT NULL) DESC, pinned_at DESC, updated_at DESC, rowid DESC')
    .all() as SessionRow[];
  return rows.map(toSession);
}

export function updateSession(
  id: string,
  partial: Partial<
    Pick<Session, 'name' | 'nameSource' | 'model' | 'workingDir' | 'permissionMode' | 'maxTurns' | 'thinkingLevel' | 'skillOverrides' | 'mcpOverrides' | 'providerOverride' | 'modelOverride' | 'lastEffectiveEffort'>
  >,
): Session | null {
  // hb10-SMG-09：IPC 竞态防线（主进程侧复用 shared 判据）——仅拦截「写入自动形态名覆盖
  // 非自动名」方向：迟到的自动命名（analyzeTopic/附件名/物化名）不得抹掉用户手动名；
  // 用户手动改名（非自动形态）与「自动名→新自动名」照常放行。（P4 起为旧形态守卫，
  // 兼容不传 nameSource 的存量调用方；新形态守卫见下方名源判定。）
  if (partial.name !== undefined && isAutoSessionName(partial.name)) {
    const existing = getSession(id);
    if (existing && !isAutoSessionName(existing.name)) {
      partial = { ...partial, name: undefined };
    }
  }
  // P4（计划 §3.2.1-4）名源守卫：自动写（nameSource 非 custom）不得覆盖用户命名（custom）——
  // existing 经 toSession 已含 NULL 派生（存量行 custom/slot 判定与名称形态一致）。剥离
  // name+nameSource 双键，本次调用退化为无 name 写（其余键照常生效）。
  if (
    partial.name !== undefined &&
    partial.nameSource !== undefined &&
    partial.nameSource !== 'custom'
  ) {
    const existing = getSession(id);
    if (existing && existing.nameSource === 'custom') {
      partial = { ...partial, name: undefined, nameSource: undefined };
    }
  }
  const updates: string[] = [];
  const values: Record<string, unknown> = { id };

  if (partial.name !== undefined) {
    updates.push('name = @name');
    values.name = partial.name;
  }
  if (partial.nameSource !== undefined) {
    updates.push('name_source = @nameSource');
    values.nameSource = partial.nameSource;
  }
  if (partial.model !== undefined) {
    updates.push('model = @model');
    values.model = partial.model;
  }
  if (partial.providerOverride !== undefined) {
    updates.push('provider_override = @providerOverride');
    values.providerOverride = partial.providerOverride;
  }
  if (partial.modelOverride !== undefined) {
    updates.push('model_override = @modelOverride');
    values.modelOverride = partial.modelOverride;
  }
  if (partial.workingDir !== undefined) {
    updates.push('working_dir = @workingDir');
    values.workingDir = partial.workingDir;
  }
  if (partial.permissionMode !== undefined) {
    updates.push('permission_mode = @permissionMode');
    values.permissionMode = partial.permissionMode;
  }
  if (partial.maxTurns !== undefined) {
    updates.push('max_turns = @maxTurns');
    values.maxTurns = partial.maxTurns;
  }
  if (partial.thinkingLevel !== undefined) {
    updates.push('thinking_level = @thinkingLevel');
    values.thinkingLevel = partial.thinkingLevel;
  }
  if (partial.skillOverrides !== undefined) {
    updates.push('skill_overrides = @skillOverrides');
    values.skillOverrides = partial.skillOverrides && Object.keys(partial.skillOverrides).length
      ? JSON.stringify(partial.skillOverrides) : null;
  }
  if (partial.mcpOverrides !== undefined) {
    updates.push('mcp_overrides = @mcpOverrides');
    values.mcpOverrides = partial.mcpOverrides && Object.keys(partial.mcpOverrides).length
      ? JSON.stringify(partial.mcpOverrides) : null;
  }
  if (partial.lastEffectiveEffort !== undefined) {
    updates.push('last_effective_effort = @lastEffectiveEffort');
    values.lastEffectiveEffort = partial.lastEffectiveEffort;
  }

  if (!updates.length) {
    return getSession(id);
  }

  updates.push("updated_at = datetime('now')");
  getConnection()
    .prepare(`UPDATE sessions SET ${updates.join(', ')} WHERE id = @id`)
    .run(values);

  return getSession(id);
}

/** P4（计划 §3.2.1-6）：首输入兜底名写入——仅可升级名源（slot/first_input）生效；文本经
 *  buildFirstInputSessionName 归一（首行/折叠空白/≤20 截断），空文本不写（保持槽位）。
 *  repo 不依赖 push-bus：成功与否返回 boolean，SESSIONS_CHANGED 广播由 IPC handler 层做
 *  （原则：upgradable 才写 + 成功后广播）。守卫语义：existing 为 custom（含存量派生）时
 *  updateSession 名源守卫剥离 name+nameSource，此处仍可能返回 true（其余键为空的 no-op 写），
 *  广播无害（幂等 upsert 信号）。 */
export function setFirstInputFallbackName(id: string, text: string): boolean {
  const s = getSession(id);
  if (!s || !isUpgradableNameSource(s.nameSource)) return false;
  const n = buildFirstInputSessionName(text);
  if (!n) return false;
  // round-001 review-report FIX-1c：first_input 同值短路——已写过同值兜底名不重写
  // （不写库不 bump updated_at，侧栏排序不被重试链扰动）；slot→first_input 首写不受影响。
  if (s.nameSource === 'first_input' && s.name === n) return true;
  updateSession(id, { name: n, nameSource: 'first_input' });
  return true;
}

/** B1：记录会话最近一回合的耗时/结束时刻（epoch ms）。不 bump updated_at——
 *  侧栏排序由用户操作驱动，回合结束不得把会话顶到列表最前。 */
export function updateTurnMeta(
  id: string,
  meta: { durationMs: number | null; endedAt: number | null },
): void {
  getConnection()
    .prepare('UPDATE sessions SET last_turn_duration_ms = ?, last_turn_ended_at = ? WHERE id = ?')
    .run(meta.durationMs, meta.endedAt, id);
}

// P2 会话置顶（点 S4）：专用写入口，不并入 updateSession 通用通道——通用通道每次写都会
// bump 侧栏「最近操作」时间戳，置顶/取消置顶会因此打乱「最近操作」排序语义；对齐
// updateTurnMeta 轻量写先例。pinnedAt = epoch ms（置顶）| null（取消置顶，语义=未置顶，
// 排序回归按最近操作时间）。函数体注释随实现，本块说明不落函数体。
export function setSessionPinned(id: string, pinnedAt: number | null): Session | null {
  getConnection().prepare('UPDATE sessions SET pinned_at = ? WHERE id = ?').run(pinnedAt, id);
  return getSession(id);
}

// 项目级 Skill 管理左栏的会话计数：working_dir 原文分组计数（不做归一，归一在
// collectSkillProjectDirs 消费端做——sessions 表原文与 recentDirs 写法可能不同）。
export function listWorkingDirCounts(): Map<string, number> {
  const rows = getConnection()
    .prepare(
      "SELECT working_dir AS dir, COUNT(*) AS c FROM sessions WHERE working_dir IS NOT NULL AND working_dir != '' GROUP BY working_dir",
    )
    .all() as Array<{ dir: string; c: number }>;
  return new Map(rows.map((r) => [r.dir, r.c]));
}

/** UI13-P8：会话表 distinct 工作目录（按最近活动 MAX(updated_at) DESC，限量）。 */
export function listRecentWorkingDirs(limit = 20): string[] {
  const rows = getConnection()
    .prepare("SELECT working_dir AS dir, MAX(updated_at) AS latest FROM sessions WHERE working_dir IS NOT NULL AND working_dir != '' GROUP BY working_dir ORDER BY latest DESC LIMIT ?")
    .all(limit) as Array<{ dir: string }>;
  return rows.map((r) => r.dir);
}

export function searchSessions(query: string): Session[] {
  const normalizedQuery = normalizeSearchText(query);
  const sessions = listSessions();
  if (!normalizedQuery) {
    return sessions;
  }

  // 仅按会话标题匹配：不命中消息内容与附件文件名（会话内内容不参与搜索）。
  // 归一化唯一发生在主进程：normalizeSearchText（TS，小写+去空白）统一处理 query 与
  // 标题；渲染层仅 trim 判空后经 IPC 透传、无本地归一，不经 SQL REPLACE，
  // 避免归一化分歧导致漏匹配。
  return sessions.filter((session) => normalizeSearchText(session.name).includes(normalizedQuery));
}

// round-008 R1-F7：返回是否真删到行（changes>0）——调用方（SESSION_DELETE）据此门控
// SESSIONS_CHANGED(delete) 广播，未删到行（重复删/未知 id）不发信号。
export function deleteSession(id: string): boolean {
  return getConnection().prepare('DELETE FROM sessions WHERE id = ?').run(id).changes > 0;
}

export function updateCliSessionId(id: string, cliSessionId: string | null): Session | null {
  getConnection()
    .prepare("UPDATE sessions SET cli_session_id = ?, updated_at = datetime('now') WHERE id = ?")
    .run(cliSessionId, id);
  return getSession(id);
}

// OPT-10：updateModelOverride 已删除——会话级单独改 model_override 的 IPC 通道全链无调用方
//（模型选用唯一现场=供应商模型选择器，经 setActiveSessionProviderModel → SESSION_UPDATE 一次写两个
// override；无独立通道）。

export function updateLastContext(id: string, tokens: number, windowSize?: number): Session | null {
  getConnection()
    .prepare(
      "UPDATE sessions SET last_context_tokens = ?, last_context_window = ?, last_context_updated_at = datetime('now') WHERE id = ?",
    )
    .run(tokens, windowSize ?? null, id);
  return getSession(id);
}

// 仅持久化窗口容量（不写 last_context_tokens）。用于 turn usage 事件：turn usage 不是当前窗口，
// 不得写入 last_context_tokens 冒充当前上下文；容量才是有持久化价值的 provenance。
export function updateLastContextWindow(id: string, windowSize?: number): Session | null {
  getConnection()
    .prepare(
      "UPDATE sessions SET last_context_window = ?, last_context_updated_at = datetime('now') WHERE id = ?",
    )
    .run(windowSize ?? null, id);
  return getSession(id);
}

// post-turn 官方 /context 探针成功后持久化回合末精确占用（used/capacity/采样时间戳）。
// 与 last_context_tokens（历史累计 turn usage）分离：这里写的是「当前窗口已用」的 last-known，
// 重启/切回会话时预填 stale 恢复显示。used 与模型无绑定关系，故不设模型列。
export function updateLastContextUsed(id: string, used: number, capacity: number, at: number): Session | null {
  getConnection()
    .prepare(
      'UPDATE sessions SET last_context_used = ?, last_context_used_capacity = ?, last_context_used_at = ? WHERE id = ?',
    )
    .run(used, capacity, at, id);
  return getSession(id);
}

// P3（五项增强 2026-12-01）存量老会话模型存档一次性幂等补钉（非 DDL 数据迁移）：
// 查 provider_override / model_override 任一为 NULL 的行，对解析出非空双值的行在单事务内
// UPDATE 两列——**不修改 updated_at**（补钉是存储格式升级，不是用户操作，不得打乱
// 「最近操作」排序语义）。半边 NULL（如 (P1, NULL)）保留已有半边由 resolver 解析另一边；
// 已有双非空行不进查询结果原样保留；重复启动零命中零写入（幂等）。解析由调用方注入
// （index.ts 用 resolveSessionModel + 当前供应商库 + 全局默认），repo 层不依赖配置模块。
// 返回补钉行数（供启动日志留痕）。
export function backfillLegacySessionModelOverrides(
  resolveForSession: (row: { providerOverride: string | null; modelOverride: string | null }) => {
    providerId: string | null;
    modelId: string | null;
  },
): number {
  const db = getConnection();
  const rows = db
    .prepare(
      'SELECT id, provider_override, model_override FROM sessions WHERE provider_override IS NULL OR model_override IS NULL',
    )
    .all() as Array<{ id: string; provider_override: string | null; model_override: string | null }>;
  const update = db.prepare('UPDATE sessions SET provider_override = ?, model_override = ? WHERE id = ?');
  const transaction = db.transaction((list: Array<{ id: string; provider_override: string | null; model_override: string | null }>) => {
    let patched = 0;
    for (const row of list) {
      const resolved = resolveForSession({ providerOverride: row.provider_override, modelOverride: row.model_override });
      if (resolved.providerId && resolved.modelId) {
        update.run(resolved.providerId, resolved.modelId, row.id);
        patched++;
      }
    }
    return patched;
  });
  return transaction(rows);
}
