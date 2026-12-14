import { v4 as uuidv4 } from 'uuid';
import type { Message } from '../../../shared/types/session';
import type { RenderableMessage } from '../../../shared/types/export-image';
import { getConnection } from '../connection';
import { normalizeDbTime } from '../../../shared/time';
import * as attachmentRepo from './attachment-repo';

interface MessageRow {
  id: string;
  session_id: string;
  role: Message['role'];
  content: string;
  raw_event: string | null;
  event_type: string | null;
  cost_usd: number | null;
  duration_ms: number | null;
  ended_at: number | null;
  parent_task_id: string | null;
  process_kind: string | null;
  parent_agent_id: string | null;
  tool_use_id: string | null;
  title: string | null;
  is_error: number;
  api_error_kind: string | null;
  // P7（五项增强 2026-12-01，V17）：SDK 消息唯一 UUID + 提交配置快照（仅 user 写入）。
  sdk_message_uuid: string | null;
  submitted_provider_id: string | null;
  submitted_model_id: string | null;
  submitted_thinking_level: string | null;
  submitted_permission_mode: string | null;
  created_at: string;
}

function toMessage(row: MessageRow): Message {
  return {
    id: row.id,
    sessionId: row.session_id,
    role: row.role,
    content: row.content,
    rawEvent: row.raw_event,
    eventType: row.event_type,
    costUsd: row.cost_usd,
    durationMs: row.duration_ms,
    endedAt: row.ended_at,
    parentTaskId: row.parent_task_id,
    processKind: row.process_kind,
    parentAgentId: row.parent_agent_id,
    toolUseId: row.tool_use_id,
    title: row.title,
    isError: !!row.is_error,
    apiErrorKind: row.api_error_kind ?? null,
    // P7：SDK 锚点与提交配置快照透出（可选字段，导出渲染忽略）。
    sdkMessageUuid: row.sdk_message_uuid ?? null,
    submittedProviderId: row.submitted_provider_id ?? null,
    submittedModelId: row.submitted_model_id ?? null,
    submittedThinkingLevel: (row.submitted_thinking_level ?? null) as Message['submittedThinkingLevel'],
    submittedPermissionMode: (row.submitted_permission_mode ?? null) as Message['submittedPermissionMode'],
    createdAt: normalizeDbTime(row.created_at),
  };
}

/** 批量填充消息附件（无附件的消息赋空数组，避免消费处再 ?? []）。 */
function fillMessageAttachments(messages: Message[]): void {
  if (messages.length === 0) return;
  const map = attachmentRepo.getAttachmentsByMessageIds(messages.map((m) => m.id));
  for (const m of messages) m.attachments = map.get(m.id) ?? [];
}

function fillRenderableAttachments(messages: RenderableMessage[]): void {
  if (messages.length === 0) return;
  const map = attachmentRepo.getAttachmentsByMessageIds(messages.map((m) => m.id));
  for (const m of messages) m.attachments = map.get(m.id) ?? [];
}

export interface CreateMessageInput {
  sessionId: string;
  role: Message['role'];
  content: string;
  eventType?: string | null;
  rawEvent?: string | null;
  parentTaskId?: string | null;
  // 过程类型分类键（见 src/shared/process-kind.ts）。
  processKind?: string | null;
  // 子 agent 归属（assistant 消息的 parent_tool_use_id）。
  parentAgentId?: string | null;
  // 工具调用 ID（tool_use / tool_result 配对）。
  toolUseId?: string | null;
  // 子 agent 友好标题。
  title?: string | null;
  // 工具结果是否失败（tool_result.is_error）。
  isError?: boolean;
  // 上游错误结构化分类键（assistant API Error 命中 isReasoningReplayApiError 时为 'reasoning_replay'）。
  apiErrorKind?: string | null;
  /** 受校验的消息 ID（renderer 乐观消息与 DB 消息共用同一 ID）；缺省则生成 uuid。 */
  id?: string;
  /** 按显示顺序的草稿附件 ID；非空时在同一事务内关联。 */
  attachments?: string[];
  /**
   * 是否在关联后把附件 status 升为 message。
   * 默认 true（流式 assistant 等路径无附件时无影响）。
   * CHAT_SEND 传 false：等 SDK query 真正启动成功后再升格，失败可保持 draft 重试。
   */
  promoteAttachments?: boolean;
  // ── P7（五项增强 2026-12-01，V17）──
  /** SDK 消息唯一 UUID：user 存宿主传入的 SDKUserMessage.uuid（rewindFiles 锚点）；
   *  assistant 存每条 SDKAssistantMessage.uuid（forkSession 截断锚点）。 */
  sdkMessageUuid?: string | null;
  /** 提交配置快照（仅 user 写入；编辑态回填工具栏三项配置）。 */
  submittedProviderId?: string | null;
  submittedModelId?: string | null;
  submittedThinkingLevel?: string | null;
  submittedPermissionMode?: string | null;
  // ── A3（2026-12-05 七项修复）：后台任务终态通知专用——真实耗时与终态时刻直写 messages
  // 行（duration_ms / ended_at 列已存在于既有 schema；缺省 null 对既有调用方零影响）。
  durationMs?: number | null;
  endedAt?: number | null;
}

// createMessage 委托 createMessageWithAttachments：无附件时事务内 link 跳过，行为与历史一致，
// 但统一支持受校验 id 与附件关联，避免发送链路绕过附件事务。
export function createMessage(input: CreateMessageInput): Message {
  return createMessageWithAttachments(input);
}

export function createMessageWithAttachments(input: CreateMessageInput): Message {
  const db = getConnection();
  const id = input.id ?? uuidv4();
  const attachmentIds = input.attachments ?? [];
  const promoteAttachments = input.promoteAttachments !== false;

  const {
    sessionId,
    role,
    content,
    eventType = null,
    rawEvent = null,
    parentTaskId = null,
    processKind = null,
    parentAgentId = null,
    toolUseId = null,
    title = null,
    isError = false,
    apiErrorKind = null,
    sdkMessageUuid = null,
    submittedProviderId = null,
    submittedModelId = null,
    submittedThinkingLevel = null,
    submittedPermissionMode = null,
    durationMs = null,
    endedAt = null,
  } = input;

  const insert = db.prepare(
    `INSERT INTO messages (id, session_id, role, content, event_type, raw_event, parent_task_id,
                           process_kind, parent_agent_id, tool_use_id, title, is_error, api_error_kind,
                           sdk_message_uuid, submitted_provider_id, submitted_model_id,
                           submitted_thinking_level, submitted_permission_mode, duration_ms, ended_at)
     VALUES (@id, @sessionId, @role, @content, @eventType, @rawEvent, @parentTaskId,
             @processKind, @parentAgentId, @toolUseId, @title, @isError, @apiErrorKind,
             @sdkMessageUuid, @submittedProviderId, @submittedModelId,
             @submittedThinkingLevel, @submittedPermissionMode, @durationMs, @endedAt)`,
  );

  const transaction = db.transaction(() => {
    insert.run({
      id,
      sessionId,
      role,
      content,
      eventType,
      rawEvent,
      parentTaskId,
      processKind,
      parentAgentId,
      toolUseId,
      title,
      isError: isError ? 1 : 0,
      apiErrorKind,
      sdkMessageUuid,
      submittedProviderId,
      submittedModelId,
      submittedThinkingLevel,
      submittedPermissionMode,
      durationMs,
      endedAt,
    });
    if (attachmentIds.length > 0) {
      attachmentRepo.linkAttachmentsToMessage(id, attachmentIds);
      if (promoteAttachments) {
        attachmentRepo.markAttachmentsStatus(attachmentIds, 'message');
      }
    }
  });
  transaction();

  // 无附件时不额外查询（流式回复高频路径）；有附件时回读摘要供调用方返回。
  const attachments = attachmentIds.length > 0
    ? (attachmentRepo.getAttachmentsByMessageIds([id]).get(id) ?? [])
    : [];

  return {
    id,
    sessionId,
    role,
    content,
    rawEvent,
    eventType,
    costUsd: null,
    // 返回值语义 =「新建消息尚未结束」（b3 契约钉 :97 字面 + 脚注即时面）：durationMs/endedAt
    // 的真实值直写 messages 行（上方 INSERT），返回镜像保持 null——渲染层 persisted_message
    // upsert 不误标「已结束」；冷加载读路径经 toMessage/toRenderable 从行值还原（A3-08B）。
    durationMs: null,
    endedAt: null,
    parentTaskId,
    processKind,
    parentAgentId,
    toolUseId,
    title,
    isError,
    sdkMessageUuid,
    submittedProviderId,
    submittedModelId,
    submittedThinkingLevel: submittedThinkingLevel as Message['submittedThinkingLevel'],
    submittedPermissionMode: submittedPermissionMode as Message['submittedPermissionMode'],
    createdAt: new Date().toISOString(),
    attachments,
  };
}

/** 删除单条消息（message_attachments 级联删；attachments 行与物理文件保留，供失败重试）。 */
export function deleteMessage(id: string): void {
  getConnection().prepare('DELETE FROM messages WHERE id = ?').run(id);
}

/** B1：回合 result 元数据落库（气泡脚注的持久化）。B3：ended_at 同写（「结束于」永久落盘）。
 *  双守卫：messageId 必须属于 sessionId（AND session_id），防渲染层错配写脏其它会话。 */
export function updateResultMeta(
  id: string,
  sessionId: string,
  meta: { costUsd: number | null; durationMs: number | null; endedAt: number | null },
): boolean {
  const r = getConnection()
    .prepare('UPDATE messages SET cost_usd = ?, duration_ms = ?, ended_at = ? WHERE id = ? AND session_id = ?')
    .run(meta.costUsd, meta.durationMs, meta.endedAt, id, sessionId);
  return r.changes > 0;
}

/** B1 审查修复：定位「本回合主流程最后一条 assistant 行」的 DB id（新→旧，遇 user 边界即停）。
 *  渲染层内存消息 id（crypto.randomUUID）与 DB 行 id（主进程 uuidv4）是两套独立 uuid 永不相等，
 *  常态（活跃会话内）直传 messageId 命中不了；回合中切走再切回时 store 经 getSessionMessages
 *  重载出 DB-id 行，直传可命中（良性）——handler 在直传命中失败/为 null 时回落本查找。
 *  口径对齐 cli-shared.turnCheckRows：尾部 50 条窄查询，窗口打满且未见 user 边界时回落全量
 *  （防重工具回合把 user 标记推出窗外的假阴性）；只认 parentAgentId 为空的主流程行。
 *  排序契约（hb13-v A11/hb12-TM-02 后两路同序）：窄窗 getRecentMessagesForTurnCheck 与
 *  回落全量 getTurnCheckRowsAll 均为新→旧（DESC），无需 .reverse()，直接 walk。
 *  旧 getMessagesBySession（ASC + .reverse()）回落已废弃——勿混入 ASC 路径，否则从最老
 *  消息起步：长回合首条几乎必为 user → 恒返回 null（fallback 整体失效），最坏（首条非
 *  user 的会话）会把耗时/费用写到最老历史行。cli-shared.turnCheckRows 仍走旧
 *  getMessagesBySession+.reverse() 回落，两处契约不同勿混。 */
export function findLastTurnMainFlowAssistantId(
  sessionId: string,
  opts?: { endedAt?: number | null },
): string | null {
  let rows = getRecentMessagesForTurnCheck(sessionId, 50);
  // hb13-v A11（hb12-TM-01）：回落触发谓词补 parentAgentId == null 口径（与 walk 判据对齐）——
  // 尾窗打满且「无主流程 user 行」才回落；带 parent_agent_id 的 user 行不得误触发（当前 SDK
  // 不可达，防御性对齐，hb12 计划 :234 原文）。
  if (rows.length === 50 && !rows.some((m) => m.role === 'user' && m.parentAgentId == null)) {
    // hb13-v A11（hb12-TM-02）：回落全量改窄列无 LIMIT 查询——getMessagesBySession 是
    // SELECT * + 附件 JOIN 的全量物化，仅为挑一个 id；窄列两路同为新→旧（DESC），无需 reverse。
    rows = getTurnCheckRowsAll(sessionId);
  }
  // hb10-TM-01（时间下界）：fallback 返回的行必须不早于本回合窗（宽松 10min）——
  // 迟到旧 result 的 meta 不得脏写到更早回合的 assistant 行。
  const notBefore = typeof opts?.endedAt === 'number' && Number.isFinite(opts.endedAt)
    ? opts.endedAt - 10 * 60_000
    : null;
  for (const m of rows) {
    // P3-1：parentAgentId 守卫先于 user 边界（与渲染层 attachResultMetadata 同序）——
    // user 行若带 parent_agent_id 也不得误停（当前 SDK 不可达，防御性同序）。
    if (m.parentAgentId != null) continue;
    if (m.role === 'user') return null;
    if (m.role === 'assistant') {
      if (notBefore != null) {
        const t = Date.parse(m.createdAt);
        if (Number.isFinite(t) && t < notBefore) return null;
      }
      return m.id;
    }
  }
  return null;
}

/** OPT-2：回合尾部分析窄查询——只取尾部 limit 条、窄列，替代全量 getMessagesBySession
 *  （SELECT * + 附件 JOIN）。消费方：cli-shared 去重谓词（经 turnCheckRows）与本文件
 *  findLastTurnMainFlowAssistantId。新→旧排序；谓词「从尾部遇 user 即停」的语义在
 *  limit 窗口内不变（窗口打满未见 user 时的回落由调用方处理）。
 *  不填附件（两类消费方均不需要）。
 *  hb13-v A11（hb10-TM-01/F-1）：SELECT 补 created_at——旧列集缺该列，toMessage 得
 *  createdAt=undefined，窄窗主路径 Date.parse(undefined)=NaN → 10min 时间下界恒被跳过。 */
export function getRecentMessagesForTurnCheck(sessionId: string, limit = 50): Message[] {
  const rows = getConnection()
    .prepare(
      `SELECT id, session_id, role, content, event_type, process_kind, parent_agent_id, created_at
       FROM messages WHERE session_id = ?
       ORDER BY created_at DESC, rowid DESC LIMIT ?`,
    )
    .all(sessionId, limit) as MessageRow[];
  return rows.map(toMessage);
}

/** hb13-v A11（hb12-TM-02 补实施）：findLastTurnMainFlowAssistantId 回落全量查询——窄列、
 *  不带 LIMIT、不填附件（复用 getRecentMessagesForTurnCheck 形态），替代
 *  getMessagesBySession（SELECT * + 附件 JOIN）全量物化。新→旧排序与窄窗一致，调用方
 *  无需 reverse。 */
export function getTurnCheckRowsAll(sessionId: string): Message[] {
  const rows = getConnection()
    .prepare(
      `SELECT id, session_id, role, content, event_type, process_kind, parent_agent_id, created_at
       FROM messages WHERE session_id = ?
       ORDER BY created_at DESC, rowid DESC`,
    )
    .all(sessionId) as MessageRow[];
  return rows.map(toMessage);
}

export function getMessagesBySession(sessionId: string): Message[] {
  const rows = getConnection()
    // created_at 是秒级精度（列默认 datetime('now')），同一回合的多个 part 常落在同一秒，
    // 仅按 created_at 排序在历史回读时顺序不确定，会把 tool_result 排到 tool_use 之前/错位，
    // 破坏连续同类合并与多段正文穿插。加 rowid（隐式自增，= 插入顺序）作确定性 tiebreaker，
    // 保证回读顺序与实时落库顺序一致（计划验证 #5）。
    .prepare('SELECT * FROM messages WHERE session_id = ? ORDER BY created_at ASC, rowid ASC')
    .all(sessionId) as MessageRow[];
  const messages = rows.map(toMessage);
  fillMessageAttachments(messages);
  return messages;
}

export function getMessagesByTask(taskId: string): Message[] {
  const rows = getConnection()
    .prepare('SELECT * FROM messages WHERE parent_task_id = ? ORDER BY created_at ASC, rowid ASC')
    .all(taskId) as MessageRow[];
  const messages = rows.map(toMessage);
  fillMessageAttachments(messages);
  return messages;
}

// —— 导出专用 projection ——
// 只选择 RenderableMessage 字段（不含 raw_event / parent_task_id 等图片渲染不需要的大列），
// 沿用与聊天历史一致的 ORDER BY created_at, rowid 稳定顺序。仅主流程（parent_agent_id IS NULL）
// 由调用方过滤；此处返回全部，让 snapshot 组装统一处理。附件摘要一并填充供导出快照使用。
interface ExportMessageRow {
  id: string;
  session_id: string;
  role: Message['role'];
  content: string;
  event_type: string | null;
  cost_usd: number | null;
  duration_ms: number | null;
  ended_at: number | null;
  process_kind: string | null;
  parent_agent_id: string | null;
  tool_use_id: string | null;
  title: string | null;
  is_error: number;
  api_error_kind: string | null;
  created_at: string;
}

function toRenderable(row: ExportMessageRow): RenderableMessage {
  return {
    id: row.id,
    sessionId: row.session_id,
    role: row.role,
    content: row.content,
    eventType: row.event_type,
    costUsd: row.cost_usd,
    durationMs: row.duration_ms,
    endedAt: row.ended_at,
    processKind: row.process_kind,
    parentAgentId: row.parent_agent_id,
    toolUseId: row.tool_use_id,
    title: row.title,
    isError: !!row.is_error,
    apiErrorKind: row.api_error_kind ?? null,
    createdAt: normalizeDbTime(row.created_at),
  };
}

export function getRenderableMessagesBySession(sessionId: string): RenderableMessage[] {
  const rows = getConnection()
    .prepare(
      `SELECT id, session_id, role, content, event_type, cost_usd, duration_ms, ended_at,
              process_kind, parent_agent_id, tool_use_id, title, is_error, api_error_kind, created_at
       FROM messages WHERE session_id = ? ORDER BY created_at ASC, rowid ASC`,
    )
    .all(sessionId) as ExportMessageRow[];
  const list = rows.map(toRenderable);
  fillRenderableAttachments(list);
  return list;
}

// ── P7（五项增强 2026-12-01）：编辑重发与彻底撤回的专用查询/事务方法 ──────────
// 口径铁律（计划 §4-P7.1-A4）：主流程 = parent_agent_id IS NULL；真实用户消息 = 主流程
// role='user' 且非 user:steer（user:steer 排除在调用方与 getLastRealUserMessage 语义内——
// 该消息不提供编辑入口，也不得成为撤回目标）。rowid 为隐式自增 = 插入顺序（getMessagesBySession
// tiebreaker 同源）。

/** 消息行 rowid（truncate 区间锚点）。不存在（他端已删）返 null。 */
export function getMessageRowid(sessionId: string, messageId: string): number | null {
  const row = getConnection()
    .prepare('SELECT rowid AS r FROM messages WHERE id = ? AND session_id = ?')
    .get(messageId, sessionId) as { r: number } | undefined;
  return row?.r ?? null;
}

/** 该会话最后一条真实用户消息（主流程 role='user'、parent_agent_id IS NULL；user:steer 由
 *  调用方核验 processKind 排除——SQL 只锚「最后一条主流程 user 行」）。返回含 rowid 供
 *  truncate 区间与 hasUserMessageBeforeRowid 复用；无 user 行（纯系统/导出会话）返 null。 */
export function getLastRealUserMessage(
  sessionId: string,
): (Message & { rowid: number }) | null {
  const row = getConnection()
    .prepare(
      `SELECT rowid AS r, * FROM messages
       WHERE session_id = ? AND role = 'user' AND parent_agent_id IS NULL
       ORDER BY rowid DESC LIMIT 1`,
    )
    .get(sessionId) as (MessageRow & { r: number }) | undefined;
  if (!row) return null;
  return { ...toMessage(row), rowid: row.r };
}

/** 该会话 rowid < targetRowid 区间是否已存在主流程 user 行（区分首条 vs 第 N 条用户消息）。 */
export function hasUserMessageBeforeRowid(sessionId: string, targetRowid: number): boolean {
  const row = getConnection()
    .prepare(
      `SELECT 1 AS hit FROM messages
       WHERE session_id = ? AND role = 'user' AND parent_agent_id IS NULL AND rowid < ?
       LIMIT 1`,
    )
    .get(sessionId, targetRowid) as { hit: number } | undefined;
  return row !== undefined;
}

/** T4 铁律锚点：严格取 rowid < targetRowid 的【最后一条】主流程 assistant 的 sdk_message_uuid
 *  （多块回复拆多条独立 uuid——forkSession 传首条会拦腰切掉正文！）。子 agent 行
 * （parent_agent_id 非 NULL）与无 uuid 行（升级前老消息）不入候选。找不到返 null
 * （调用方先走 getSessionMessages 反查兜底，再拿不到即 FORK_FAILED 提前中止）。 */
export function findPrevTurnLastAssistantSdkUuid(
  sessionId: string,
  targetRowid: number,
): string | null {
  const row = getConnection()
    .prepare(
      `SELECT sdk_message_uuid FROM messages
       WHERE session_id = ? AND role = 'assistant' AND parent_agent_id IS NULL
         AND rowid < ? AND sdk_message_uuid IS NOT NULL
       ORDER BY rowid DESC LIMIT 1`,
    )
    .get(sessionId, targetRowid) as { sdk_message_uuid: string } | undefined;
  return row?.sdk_message_uuid ?? null;
}

/** truncate 会话配置 patch：更新本会话四项配置（绝不写全局 lastUsed 默认）。 */
export interface TruncateSessionConfigPatch {
  providerOverride?: string | null;
  modelOverride?: string | null;
  thinkingLevel?: string | null;
  permissionMode?: string | null;
}

/** A2：UUID 重映射参数（truncateSessionMessagesFromRowid 可选第 5 参）。
 *  map：forkSession 权威 oldUuid→newUuid 映射（保留行 sdk_message_uuid 同事务批量重映射）；
 *  clearUnmapped：true 时把未命中映射的保留行 sdk_message_uuid 清 NULL（过期脏锚点不留存，
 *  防误导下一次编辑/rewindFiles）；map 为空时整块跳过（无映射源时绝不误清全部锚点）；
 *  healLastAssistantUuid：末条保留主流程 assistant 缺锚点时的自愈回填值（null/缺省不回填）。
 *  全部写入与既有删除/配置 patch 同一 SQLite 事务——任意失败整体回滚。 */
export interface TruncateUuidRemap {
  map: Record<string, string>;
  clearUnmapped?: boolean;
  healLastAssistantUuid?: string | null;
}

/** P7 撤回截断主事务：单 SQLite 事务内——
 *  ① 查 rowid >= targetRowid 的消息 id 集（deletedMessageIds）；
 *  ② 删对应 turn_file_checkpoints（deleteByMessageIds 语义内联，带会话归属守卫）；
 *  ③ 删 messages 行（message_attachments 级联删；attachments 行与物理文件保留）；
 *  ④ keptAttachmentIds 改回 status='draft'（零拷贝复用 §3.3-P7：与新增草稿合并绑定新消息）；
 *  ⑤ 更新本会话 provider_override/model_override/thinking_level/permission_mode（不写全局默认）；
 *  ⑥ A2：uuidRemap 在场时——保留行（rowid < targetRowid）sdk_message_uuid 批量重映射、
 *     clearUnmapped 清未命中过期脏值、healLastAssistantUuid 回填末条缺锚点主流程 assistant。
 *  返回 { deletedMessageIds, orphanCandidateAttachmentIds }——orphans = 被删消息曾挂载、
 *  kept 集之外的附件 id，由调用方在事务外异步 cleanupDetachedAttachments。 */
export function truncateSessionMessagesFromRowid(
  sessionId: string,
  targetRowid: number,
  keptAttachmentIds: string[],
  sessionConfigPatch: TruncateSessionConfigPatch,
  uuidRemap?: TruncateUuidRemap,
): { deletedMessageIds: string[]; orphanCandidateAttachmentIds: string[] } {
  const db = getConnection();
  const keptSet = new Set(keptAttachmentIds);
  const tx = db.transaction((): { deletedMessageIds: string[]; orphanCandidateAttachmentIds: string[] } => {
    const rows = db
      .prepare('SELECT id FROM messages WHERE session_id = ? AND rowid >= ?')
      .all(sessionId, targetRowid) as { id: string }[];
    const deletedMessageIds = rows.map((r) => r.id);
    if (deletedMessageIds.length === 0) {
      return { deletedMessageIds: [], orphanCandidateAttachmentIds: [] };
    }
    // 被删消息关联的全部附件 id（orphan 候选全集）。
    const placeholders = deletedMessageIds.map(() => '?').join(', ');
    const attRows = db
      .prepare(
        `SELECT DISTINCT attachment_id FROM message_attachments WHERE message_id IN (${placeholders})`,
      )
      .all(...deletedMessageIds) as { attachment_id: string }[];
    const allOldAttachmentIds = attRows.map((r) => r.attachment_id);
    // ① checkpoints 删除（message_id 集合 + 会话归属守卫）。
    db.prepare(
      `DELETE FROM turn_file_checkpoints WHERE session_id = ? AND message_id IN (${placeholders})`,
    ).run(sessionId, ...deletedMessageIds);
    // ② messages 删除（message_attachments 级联；attachments 行/物理文件保留）。
    db.prepare(`DELETE FROM messages WHERE session_id = ? AND rowid >= ?`).run(sessionId, targetRowid);
    // ③ kept 附件改回 draft（零拷贝复用）。
    if (keptAttachmentIds.length > 0) {
      const keptPh = keptAttachmentIds.map(() => '?').join(', ');
      db.prepare(
        `UPDATE attachments SET status = 'draft' WHERE session_id = ? AND id IN (${keptPh})`,
      ).run(sessionId, ...keptAttachmentIds);
    }
    // ④ 本会话配置 patch（绝不写全局 lastUsed 默认）。
    const setParts: string[] = [];
    const values: Record<string, unknown> = { id: sessionId };
    if (sessionConfigPatch.providerOverride !== undefined) {
      setParts.push('provider_override = @providerOverride');
      values.providerOverride = sessionConfigPatch.providerOverride;
    }
    if (sessionConfigPatch.modelOverride !== undefined) {
      setParts.push('model_override = @modelOverride');
      values.modelOverride = sessionConfigPatch.modelOverride;
    }
    if (sessionConfigPatch.thinkingLevel !== undefined) {
      setParts.push('thinking_level = @thinkingLevel');
      values.thinkingLevel = sessionConfigPatch.thinkingLevel;
    }
    if (sessionConfigPatch.permissionMode !== undefined) {
      setParts.push('permission_mode = @permissionMode');
      values.permissionMode = sessionConfigPatch.permissionMode;
    }
    if (setParts.length > 0) {
      db.prepare(`UPDATE sessions SET ${setParts.join(', ')} WHERE id = @id`).run(values);
    }
    // ⑤ A2：uuidRemap 同事务重映射保留行 sdk_message_uuid（map 非空才执行；clearUnmapped
    //    清未命中过期脏锚点——防误导下一次编辑/rewindFiles；映射为空时绝不误清全部锚点）。
    if (uuidRemap) {
      const entries = Object.entries(uuidRemap.map ?? {});
      if (entries.length > 0) {
        const retained = db
          .prepare(
            `SELECT id, sdk_message_uuid FROM messages
             WHERE session_id = ? AND rowid < ? AND sdk_message_uuid IS NOT NULL`,
          )
          .all(sessionId, targetRowid) as Array<{ id: string; sdk_message_uuid: string }>;
        const updUuid = db.prepare('UPDATE messages SET sdk_message_uuid = ? WHERE id = ?');
        for (const row of retained) {
          const mapped = uuidRemap.map[row.sdk_message_uuid];
          if (mapped) {
            updUuid.run(mapped, row.id);
          } else if (uuidRemap.clearUnmapped) {
            // 清除未命中的历史脏锚点，防止误导下一次编辑或 rewindFiles。
            updUuid.run(null, row.id);
          }
        }
      }
      // ⑥ 存量异常会话自愈回补：末条保留主流程 assistant 的 sdk_message_uuid 为空时回填锚点。
      if (uuidRemap.healLastAssistantUuid) {
        const lastAsst = db
          .prepare(
            `SELECT id, sdk_message_uuid FROM messages
             WHERE session_id = ? AND rowid < ? AND role = 'assistant' AND parent_agent_id IS NULL
             ORDER BY rowid DESC LIMIT 1`,
          )
          .get(sessionId, targetRowid) as { id: string; sdk_message_uuid: string | null } | undefined;
        if (lastAsst && !lastAsst.sdk_message_uuid) {
          db.prepare('UPDATE messages SET sdk_message_uuid = ? WHERE id = ?')
            .run(uuidRemap.healLastAssistantUuid, lastAsst.id);
        }
      }
    }
    return {
      deletedMessageIds,
      orphanCandidateAttachmentIds: allOldAttachmentIds.filter((id) => !keptSet.has(id)),
    };
  });
  return tx();
}
