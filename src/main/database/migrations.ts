import type Database from 'better-sqlite3';

const CURRENT_SCHEMA_VERSION = 17;

/** P1-10：表列集合查询（版本块守卫与自愈块共用同一谓词，防「列已存在」中间态复现抛错）。 */
function tableColumns(db: Database.Database, table: string): Set<string> {
  return new Set(
    (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name),
  );
}

export function runMigrations(db: Database.Database): void {
  // P1-10：整体事务化——SQLite DDL 可事务化，迁移中途崩溃/断电时整体回滚到旧版本态，
  // 不再产生「ALTER 已执行、版本号未写」的半应用残留；即便残留（老库已有），下方守卫亦可安全重放。
  const migrate = db.transaction(() => runMigrationStatements(db));
  migrate();
}

function runMigrationStatements(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_version (
      version INTEGER NOT NULL
    );
  `);

  const versionRow = db.prepare('SELECT version FROM schema_version LIMIT 1').get() as
    | { version: number }
    | undefined;
  const currentVersion = versionRow?.version ?? 0;

  if (currentVersion < 1) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        cli_session_id TEXT,
        model TEXT NOT NULL DEFAULT 'claude-sonnet-4-6',
        working_dir TEXT,
        -- NULL = 跟随全局默认权限（AppConfig.permissionMode）；createSession 显式写 NULL。
        permission_mode TEXT DEFAULT NULL,
        max_turns INTEGER DEFAULT 200,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK(role IN ('user','assistant','system','tool')),
        content TEXT NOT NULL,
        raw_event TEXT,
        event_type TEXT,
        cost_usd REAL,
        duration_ms INTEGER,
        -- 回合结束时刻（epoch ms，B3）：result 到达时随 cost/duration 一并写入，
        -- 气泡脚注「结束于 HH:mm:ss」永久落盘的数据源；老消息为 NULL（不显示）。
        ended_at INTEGER,
        parent_task_id TEXT,
        process_kind TEXT,
        parent_agent_id TEXT,
        tool_use_id TEXT,
        title TEXT,
        -- P7（五项增强 2026-12-01，V17）：SDK 消息唯一 UUID。user 存宿主传入的 SDKUserMessage.uuid
        --（T5 rewindFiles 检查点锚点）；assistant 存每条 SDKAssistantMessage.uuid（T4 forkSession
        -- 按该回合最后一条截断——多块回复拆多条独立 uuid，必须查末条）。
        sdk_message_uuid TEXT DEFAULT NULL,
        -- P7 提交配置快照（仅 role='user' 写入；编辑态回填工具栏三项配置；NULL=无快照/跟随默认）。
        submitted_provider_id TEXT DEFAULT NULL,
        submitted_model_id TEXT DEFAULT NULL,
        submitted_thinking_level TEXT DEFAULT NULL,
        submitted_permission_mode TEXT DEFAULT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session_id, created_at);

      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        prompt TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending'
          CHECK(status IN ('pending','queued','running','completed','failed','cancelled')),
        sort_order INTEGER NOT NULL DEFAULT 0,
        result TEXT,
        cost_usd REAL,
        duration_ms INTEGER,
        error_message TEXT,
        started_at TEXT,
        completed_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_tasks_session_order ON tasks(session_id, sort_order);
      CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status);
    `);
  }

  if (currentVersion < 2) {
    // P1-10：列存在守卫——「ALTER 已执行、版本号未写」中间态（升级中崩溃/断电）不再每次启动
    // 复现 duplicate column 抛错（与下方自愈块同一谓词，幂等可重放）。
    if (!tableColumns(db, 'sessions').has('model_override')) {
      db.exec(`
        ALTER TABLE sessions ADD COLUMN model_override TEXT DEFAULT NULL;
      `);
    }
  }

  // V8：会话级供应商选用 + 别名清洗。model_override 取值域从 sonnet/haiku/opus/fable 别名
  // 改为实际模型 ID（唯一实际模型原则）；旧别名值不再有意义，置 NULL 回退到「最近使用」。
  if (currentVersion < 8) {
    if (!tableColumns(db, 'sessions').has('provider_override')) {
      db.exec(`
        ALTER TABLE sessions ADD COLUMN provider_override TEXT DEFAULT NULL;
      `);
    }
    db.exec(`
      UPDATE sessions SET model_override = NULL
      WHERE model_override IN ('sonnet', 'haiku', 'opus', 'fable');
    `);
  }

  // 幂等自愈：某些 DB 的 schema_version 与实际列状态不一致（历史迁移把版本号推进了、
  // 或列已被部分加上）。按列是否存在补加，确保任何状态的 DB 都能修好，不阻塞启动。
  {
    const sessCols = db.prepare('PRAGMA table_info(sessions)').all() as { name: string }[];
    const hasCol = (n: string): boolean => sessCols.some((c) => c.name === n);
    // P1-10：model_override（V2）补进自愈清单——版本号已推进但列缺失的库（半应用/手工库）
    // 也能修好；V8 的别名清洗 UPDATE 引用该列，缺列会在自愈之后无条件执行时抛 no such column。
    if (!hasCol('model_override')) {
      db.exec('ALTER TABLE sessions ADD COLUMN model_override TEXT DEFAULT NULL');
    }
    if (!hasCol('last_context_tokens')) {
      db.exec('ALTER TABLE sessions ADD COLUMN last_context_tokens INTEGER DEFAULT NULL');
    }
    if (!hasCol('last_context_updated_at')) {
      db.exec('ALTER TABLE sessions ADD COLUMN last_context_updated_at TEXT DEFAULT NULL');
    }
    // 上下文窗口持久化：缓存 SDK result.modelUsage.contextWindow 的真实值，
    // 切换会话重建 contextStats 时直接复用，避免一律回到 200k 兜底（内置模型表/fallback 顶不住真实值）。
    if (!hasCol('last_context_window')) {
      db.exec('ALTER TABLE sessions ADD COLUMN last_context_window INTEGER DEFAULT NULL');
    }
    // 思考强度档位（V7）：null = 回落全局默认（AppConfig.defaultThinkingLevel）。
    // 脏值清洗在 session-repo.toSession / ipc-handlers 入参校验双层兜底。
    if (!hasCol('thinking_level')) {
      db.exec('ALTER TABLE sessions ADD COLUMN thinking_level TEXT DEFAULT NULL');
    }
    // 会话级供应商选用（V8）：幂等自愈补列（与版本块双保险，老库/半应用库不阻塞）。
    if (!hasCol('provider_override')) {
      db.exec('ALTER TABLE sessions ADD COLUMN provider_override TEXT DEFAULT NULL');
    }
    // post-turn 官方 /context 探针持久化（本计划）：回合末精确占用（used/capacity/时间戳）。
    // 与 last_context_tokens（历史累计 turn usage）分离；used 与模型无绑定关系，不设模型列。
    if (!hasCol('last_context_used')) {
      db.exec('ALTER TABLE sessions ADD COLUMN last_context_used INTEGER DEFAULT NULL');
    }
    if (!hasCol('last_context_used_capacity')) {
      db.exec('ALTER TABLE sessions ADD COLUMN last_context_used_capacity INTEGER DEFAULT NULL');
    }
    if (!hasCol('last_context_used_at')) {
      db.exec('ALTER TABLE sessions ADD COLUMN last_context_used_at INTEGER DEFAULT NULL');
    }
    // P2（effort 可见性）：上回合 CLI 实际生效 effort（JSONL 真值，静默降级后）。诊断信息，NULL=尚无回合。
    if (!hasCol('last_effective_effort')) {
      db.exec('ALTER TABLE sessions ADD COLUMN last_effective_effort TEXT DEFAULT NULL');
    }
    // V12 自愈：版本号已推进但列缺失的库（半应用/手工库）也能修好。
    if (!hasCol('last_turn_duration_ms')) {
      db.exec('ALTER TABLE sessions ADD COLUMN last_turn_duration_ms INTEGER DEFAULT NULL');
    }
    if (!hasCol('last_turn_ended_at')) {
      db.exec('ALTER TABLE sessions ADD COLUMN last_turn_ended_at INTEGER DEFAULT NULL');
    }
    // Skill 管理自愈：会话级 skill 禁用快照（创建时钉住）。落地时免升版（B3 先例），
    // 仅走幂等自愈补列；后续 V13/V14 已另行升版，本列的加列入口仍以本自愈块为准。
    if (!hasCol('skill_overrides')) {
      db.exec('ALTER TABLE sessions ADD COLUMN skill_overrides TEXT DEFAULT NULL');
    }
    // MCP 管理自愈：会话级 MCP 启停快照（创建时钉住，JSON 序列化 Record<string,'off'>，
    // 键空间 managed:/user:/project:<dirKey>: 前缀）。免升版（skill_overrides 先例），仅走幂等
    // 自愈补列；NULL = 未钉住/功能前存量会话（注入时回退当前全局 mcpOverrides，§3.14）。
    if (!hasCol('mcp_overrides')) {
      db.exec('ALTER TABLE sessions ADD COLUMN mcp_overrides TEXT DEFAULT NULL');
    }
    // P2 会话置顶（点 S4，方案 A）：置顶时刻 epoch ms；NULL = 未置顶。免升版（skill_overrides
    // 先例），仅走幂等自愈补列；排序消费在 session-repo.listSessions ORDER BY（置顶优先），
    // 取消置顶写 NULL（不删列），排序回归 updated_at。
    if (!hasCol('pinned_at')) {
      db.exec('ALTER TABLE sessions ADD COLUMN pinned_at INTEGER');
    }
    // P4 会话自动命名（计划 2026-10-24-web-sync §3.2.1-1）：名源标记
    //（'slot'|'first_input'|'generated'|'custom'）。免升版（pinned_at 先例），仅走幂等自愈补列；
    // NULL = 功能前存量行，session-repo 读取侧经 deriveNameSource 按名称形态派生
    //（isAutoSessionName → slot 可升级，否则 custom 永不自动改名）——存量会话零扰动。
    if (!hasCol('name_source')) {
      db.exec('ALTER TABLE sessions ADD COLUMN name_source TEXT DEFAULT NULL');
    }
  }

  // V8 别名清洗同样做幂等自愈：schema_version 已是 8 但列后补的库（或手工库）也清一遍。
  // 重复执行无害（别名值已为 NULL 时 UPDATE 不改变任何行）。
  db.exec(`
    UPDATE sessions SET model_override = NULL
    WHERE model_override IN ('sonnet', 'haiku', 'opus', 'fable');
  `);

  // V11（一次性存量清洗，N2 修复）：老版本 createSession 落的 'default' 是旧列默认值（幻影
  // 显式值，非用户选择），会把存量会话钉死在默认档、永不跟随全局默认权限。升级到 V11 时统一
  // 重置为 NULL（= 跟随全局默认）。**只在 currentVersion < 11 时执行一次**——'default' 此后是
  // UI/校验层的一等显式档（SessionToolbar 可选、SESSION_UPDATE 白名单放行），用户显式钉在
  // 安全档的会话重启后保留；旧实现（无版本守卫的启动块）每次启动都抹一遍，等于显式选择
  // 永不生效（全局为自动模式时=静默升权）。
  if (currentVersion < 11) {
    db.exec(`
      UPDATE sessions SET permission_mode = NULL
      WHERE permission_mode = 'default';
    `);
  }

  // 幂等自愈（messages 过程化四列）：老 DB（plan 落地前建库）的 messages 表没有
  // process_kind / parent_agent_id / tool_use_id / title。按列是否存在补加，老库升级后
  // 即可支持过程分组 / 子 Agent Tab，不阻塞启动、不动现有数据。
  {
    const msgCols = db.prepare('PRAGMA table_info(messages)').all() as { name: string }[];
    const hasMsgCol = (n: string): boolean => msgCols.some((c) => c.name === n);
    if (!hasMsgCol('process_kind')) {
      db.exec('ALTER TABLE messages ADD COLUMN process_kind TEXT');
    }
    if (!hasMsgCol('parent_agent_id')) {
      db.exec('ALTER TABLE messages ADD COLUMN parent_agent_id TEXT');
    }
    if (!hasMsgCol('tool_use_id')) {
      db.exec('ALTER TABLE messages ADD COLUMN tool_use_id TEXT');
    }
    if (!hasMsgCol('title')) {
      db.exec('ALTER TABLE messages ADD COLUMN title TEXT');
    }
    // V4：tool_result 失败标记（is_error）。INTEGER 0/1，幂等自愈补加，老库升级不阻塞。
    if (!hasMsgCol('is_error')) {
      db.exec('ALTER TABLE messages ADD COLUMN is_error INTEGER NOT NULL DEFAULT 0');
    }
    // reasoning_replay 结构化标记（api_error_kind）：assistant 正文命中
    // isReasoningReplayApiError 时写入 'reasoning_replay'，供错误气泡行动建议与审计
    // 按分类检索。幂等自愈补加，老库升级不阻塞。
    if (!hasMsgCol('api_error_kind')) {
      db.exec('ALTER TABLE messages ADD COLUMN api_error_kind TEXT');
    }
    // 回合结束时刻（epoch ms，B3）：气泡脚注「结束于 HH:mm:ss」永久落盘的数据源。
    // 幂等自愈补加（对齐 messages 加列免升版惯例），老库升级不阻塞；存量行为 NULL（不显示）。
    if (!hasMsgCol('ended_at')) {
      db.exec('ALTER TABLE messages ADD COLUMN ended_at INTEGER');
    }
    // V17（P7）幂等自愈补列：sdk_message_uuid + 4 个提交配置快照列（版本块守卫式 ALTER 的
    // 双保险——半应用/手工库按列存在性补加，任何状态的 DB 都能修好）。
    if (!hasMsgCol('sdk_message_uuid')) {
      db.exec('ALTER TABLE messages ADD COLUMN sdk_message_uuid TEXT DEFAULT NULL');
    }
    if (!hasMsgCol('submitted_provider_id')) {
      db.exec('ALTER TABLE messages ADD COLUMN submitted_provider_id TEXT DEFAULT NULL');
    }
    if (!hasMsgCol('submitted_model_id')) {
      db.exec('ALTER TABLE messages ADD COLUMN submitted_model_id TEXT DEFAULT NULL');
    }
    if (!hasMsgCol('submitted_thinking_level')) {
      db.exec('ALTER TABLE messages ADD COLUMN submitted_thinking_level TEXT DEFAULT NULL');
    }
    if (!hasMsgCol('submitted_permission_mode')) {
      db.exec('ALTER TABLE messages ADD COLUMN submitted_permission_mode TEXT DEFAULT NULL');
    }
  }

  // V5：任务稳定消息身份 client_message_id。入队时写入，执行/失败重试/应用重启都复用同一 ID
  // 创建 user message，禁止执行时重新生成（避免重复消息）。幂等自愈补列；部分唯一索引（NULL 不参与）。
  {
    const taskCols = db.prepare('PRAGMA table_info(tasks)').all() as { name: string }[];
    const hasTaskCol = (n: string): boolean => taskCols.some((c) => c.name === n);
    if (!hasTaskCol('client_message_id')) {
      db.exec('ALTER TABLE tasks ADD COLUMN client_message_id TEXT');
    }
  }
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_tasks_client_message_id
      ON tasks(client_message_id) WHERE client_message_id IS NOT NULL;
  `);

  // V9：任务级暂停标记 paused（INTEGER 0/1）。paused=1 的 pending 任务不参与队列调度（暂停顺延
  // 语义），恢复清 0。幂等自愈补列（PRAGMA 检查存在性），老库升级不阻塞；不动 status CHECK 约束。
  {
    const taskCols = db.prepare('PRAGMA table_info(tasks)').all() as { name: string }[];
    if (!taskCols.some((c) => c.name === 'paused')) {
      db.exec('ALTER TABLE tasks ADD COLUMN paused INTEGER NOT NULL DEFAULT 0');
    }
  }

  // OPT-8（V10）：messages.parent_task_id 索引。messageRepo.getMessagesByTask 的
  // WHERE parent_task_id=? 此前全表扫描（长会话消息多时明显）。幂等 CREATE INDEX IF NOT EXISTS，
  // 风格对齐既有迁移；无列新增，老库/新库均幂等可重放。
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_messages_parent_task ON messages(parent_task_id);
  `);

  // V12（B1）：会话级「最近一回合」元数据持久化——回合 result 的耗时与结束时刻。
  // TurnTimer 完成态（回合结束后保留显示 耗时+结束时间）与重启恢复的数据源。
  // null = 该会话尚无记录（旧会话/中断回合不产生记录）。
  // 注意：加列实际由上方幂等自愈块（本函数 157-163 行）先行完成，此版本块在任何库上
  // 均为 no-op（两列此时必已存在，ALTER 不触发），仅作版本语义占位保留；
  // 修改列定义须改自愈块，改这里无效。
  if (currentVersion < 12) {
    if (!tableColumns(db, 'sessions').has('last_turn_duration_ms')) {
      db.exec('ALTER TABLE sessions ADD COLUMN last_turn_duration_ms INTEGER DEFAULT NULL');
    }
    if (!tableColumns(db, 'sessions').has('last_turn_ended_at')) {
      db.exec('ALTER TABLE sessions ADD COLUMN last_turn_ended_at INTEGER DEFAULT NULL');
    }
  }

  // V13：bridge_bindings——IM 机器人（飞书/微信）平台用户 ↔ claude-link 会话绑定。
  // session_key 唯一（一个平台用户一条绑定）；session_id 外键级联：用户在 UI 删会话 →
  // 绑定行随之消失，bridge 侧按下条消息检测悬空重建（bridge-manager 职责）。
  if (currentVersion < 13) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS bridge_bindings (
        id TEXT PRIMARY KEY,
        platform TEXT NOT NULL,
        session_key TEXT NOT NULL UNIQUE,
        user_id TEXT NOT NULL,
        chat_id TEXT NOT NULL,
        display_name TEXT,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        created_at INTEGER NOT NULL,
        last_active_at INTEGER NOT NULL
      );
    `);
  }

  // V14（IM 生命周期修复批次1）：解绑墓碑列。解绑路径从 DELETE 改 UPDATE 置位（行保留、
  // get/list/touch 过滤），杜绝「解绑后 flush 把无绑定解释为悬空→自动重建」的接回复活；upsert
  // ON CONFLICT 清位 = IM 端发 /new 天然重新绑定。旧数据自动 NULL（= 未解绑）。
  // 列存在守卫（V12 同款）：版本号已推进但列缺失的半应用库不阻塞启动。
  if (currentVersion < 14) {
    if (!tableColumns(db, 'bridge_bindings').has('unbound_at')) {
      db.exec('ALTER TABLE bridge_bindings ADD COLUMN unbound_at INTEGER');
    }
  }

  // V15（回合文件改动 diff，计划 2026-10-26-turn-file-changes-diff-and-web-changes-fix-plan §3.3）：
  // turn_file_checkpoints——写文件类工具（Write/Edit 等）每次落盘成功的文件快照行，供回合级
  // diff 聚合（P4 经 JOIN messages 取 m.rowid 做回合区间比较）。message_id 不设外键（异常落库
  // 的孤儿行在聚合 JOIN 时自然丢弃，不得抛错）；session_id 级联：删会话 → 快照行随之消失。
  // 建表 SQL 与计划 §3.3 逐字一致；沿用事务化 + CREATE TABLE IF NOT EXISTS 守卫风格
  //（V13 bridge_bindings 同款：迁移整体事务化后无「表已建、版本未写」半应用态，无需自愈块）。
  if (currentVersion < 15) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS turn_file_checkpoints (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        message_id TEXT NOT NULL,
        path TEXT NOT NULL,
        tool_name TEXT NOT NULL,
        tool_use_id TEXT NOT NULL,
        input_json TEXT,
        input_truncated INTEGER NOT NULL DEFAULT 0,
        after_content TEXT,
        after_truncated INTEGER NOT NULL DEFAULT 0,
        binary INTEGER NOT NULL DEFAULT 0,
        snapshot_state TEXT NOT NULL DEFAULT 'disk'
      );
      CREATE INDEX IF NOT EXISTS idx_tfc_session ON turn_file_checkpoints(session_id, id);
      CREATE INDEX IF NOT EXISTS idx_tfc_session_path ON turn_file_checkpoints(session_id, path, id);
    `);
  }

  // V16（首改 git 基线，计划 docs/plans/2026-11-02-turn-diff-first-turn-git-baseline-plan.md §3/§4-P1）：
  // turn_file_git_baselines——首改文件 git HEAD 基线内容的首次解析时点冻结表。INSERT OR IGNORE
  // 一次性写入：正基线 = 首次解析时点 HEAD 内容；负结果（非 git/未跟踪/含 \0/超时等）落
  // content IS NULL 行永久免重试。此后 commit 前移 HEAD、重启、隔天再看，历史首改 diff 恒不漂移。
  // session_id 级联：删会话 → 基线行随之消失。列集/复合主键/外键形态由
  // scripts/tdd-turn-file-diff-verify.ts F-mig⑦a 钉板（声明顺序不可变）。
  if (currentVersion < 16) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS turn_file_git_baselines (
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        path_key TEXT NOT NULL,
        content TEXT,
        PRIMARY KEY(session_id, path_key)
      );
    `);
  }

  // V17（P7 最后一条用户消息编辑重发与彻底撤回，计划 2026-12-01-five-items §4-P7）：
  // messages 加 5 列——sdk_message_uuid（T5 rewindFiles 锚点 / T4 forkSession 截断锚点）+
  // 4 个提交配置快照列（仅 user 写入，编辑态回填工具栏三项配置）。列存在守卫（V14 同款）：
  // 版本号已推进但列缺失的半应用库不阻塞启动。
  if (currentVersion < 17) {
    const v17MsgCols = tableColumns(db, 'messages');
    for (const col of ['sdk_message_uuid', 'submitted_provider_id', 'submitted_model_id', 'submitted_thinking_level', 'submitted_permission_mode']) {
      if (!v17MsgCols.has(col)) {
        db.exec(`ALTER TABLE messages ADD COLUMN ${col} TEXT DEFAULT NULL`);
      }
    }
  }

  // V3-3：交互历史持久化表。每次用户提交/取消交互弹窗落库一条，
  // 切换会话或重启后仍可在 InteractionPrompt 底部"交互历史"区回看。
  // ON DELETE CASCADE 跟随会话删除清理。CREATE TABLE IF NOT EXISTS 本身幂等。
  db.exec(`
    CREATE TABLE IF NOT EXISTS interaction_history (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      kind TEXT NOT NULL,
      summary TEXT,
      action TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_interaction_history_session ON interaction_history(session_id, created_at DESC);
  `);

  // V4：会话附件（图片直传模型；文档与普通文件交给 Claude Code Read）。
  // 无条件 CREATE TABLE IF NOT EXISTS（不放进 currentVersion<1 初始块），保证 v3 老库升级也能拿到新表。
  // ON DELETE CASCADE：附件跟随 session/message/task 删除清理关联记录；物理文件由 attachment-service
  // 按引用计数清理（DB 级联只删行，不删文件）。storage_key UNIQUE 便于去重与孤儿清理定位。
  db.exec(`
    CREATE TABLE IF NOT EXISTS attachments (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      filename TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('image','document','file')),
      size_bytes INTEGER NOT NULL CHECK(size_bytes >= 0),
      sha256 TEXT NOT NULL,
      storage_key TEXT NOT NULL UNIQUE,
      width INTEGER,
      height INTEGER,
      status TEXT NOT NULL CHECK(status IN ('draft','message','task','failed')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_attachments_session ON attachments(session_id, created_at);

    CREATE TABLE IF NOT EXISTS message_attachments (
      message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      attachment_id TEXT NOT NULL REFERENCES attachments(id) ON DELETE CASCADE,
      ordinal INTEGER NOT NULL,
      PRIMARY KEY(message_id, attachment_id),
      UNIQUE(message_id, ordinal)
    );
    CREATE TABLE IF NOT EXISTS task_attachments (
      task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      attachment_id TEXT NOT NULL REFERENCES attachments(id) ON DELETE CASCADE,
      ordinal INTEGER NOT NULL,
      PRIMARY KEY(task_id, attachment_id),
      UNIQUE(task_id, ordinal)
    );
    CREATE INDEX IF NOT EXISTS idx_message_attachments_attachment ON message_attachments(attachment_id);
    CREATE INDEX IF NOT EXISTS idx_task_attachments_attachment ON task_attachments(attachment_id);
  `);

  // V6：Claude 计划状态快照表。TodoWrite（完整替换）与 TaskCreate/Update/List/Get（ID-keyed patch）
  // 的按会话隔离快照。独立于手动排队 tasks 表，不复用其 schema。ON DELETE CASCADE 跟随会话删除。
  // 无条件 CREATE TABLE IF NOT EXISTS（不放进 currentVersion<1 初始块），保证老库升级也能拿到新表。
  db.exec(`
    CREATE TABLE IF NOT EXISTS claude_plan_state (
      session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
      todos_json TEXT NOT NULL DEFAULT '[]',
      tasks_json TEXT NOT NULL DEFAULT '[]',
      revision INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  const upsertVersion = versionRow
    ? db.prepare('UPDATE schema_version SET version = ?')
    : db.prepare('INSERT INTO schema_version (version) VALUES (?)');
  upsertVersion.run(CURRENT_SCHEMA_VERSION);
}
