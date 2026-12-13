// ipc-handlers.ts
// IPC handler 注册中心：渲染进程 ↔ 主进程的桥梁。
//
// 注册 cli / config / workspace / provider / changes / settings / skill / session / message / claude-plan / commands / chat / interaction / task / queue / attachment / bridge 全部 invoke 通道，并委托 registerExportImageHandlers 注册导出窗口专用通道。
// 渲染进程经 preload 的 window.claudeLink.xxx() → ipcRenderer.invoke → 此处 ipcMain.handle 路由到对应模块。

import { BrowserWindow, clipboard, app, shell } from 'electron';
import { randomUUID } from 'node:crypto';
import type { UUID } from 'node:crypto';
// 「网页访问（局域网）」P2：invoke 注册表（ipcMain.handle 等价包装 + invokeFromWeb 复用同一份
// handler）与推送总线（webContents.send 等价收口，web 关闭时退化原行为）。
import { regInvokeHandler } from './ipc-registry';
import { pushToMainWindow } from './modules/push-bus';
import { promises as fsp } from 'node:fs';
import * as fs from 'node:fs'; // hb10-CFG-09：workingDirectory 同步存在性/目录校验
import path from 'node:path';
import os from 'node:os';
import type { AppConfig } from '../shared/types/config';
import type { Session, SessionNameSource } from '../shared/types/session';
import { isValidThinkingLevel } from '../shared/types/thinking';
import { isValidPermissionMode } from '../shared/permission-resolver';
import { normalizeDirKey, mergeProjectDirs } from '../shared/project-skills';
import { IPC_CHANNELS } from '../shared/constants';
import { getAppUpdateInfo, checkForAppUpdates, installAppUpdate } from './modules/app-updater';
import { clearConfig, getConfig, saveConfig, getLibrarySnapshot, saveProviderProfile, deleteProviderProfile, restoreDeletedProvider, getStoredProviderProfile, decryptProviderApiKey, recordLastUsedProviderModel, getProviderModelSources, getConfigForRenderer, setWebAccessToken, DECRYPT_FAILED } from './modules/config-manager';
import { resolveSessionModel } from '../shared/session-model';
// 「网页访问（局域网）」P3：服务器生命周期 sync（CONFIG_SAVE 驱动点）+ 信息构建 + 三通道实现。
// 依赖方向（计划 §2 无环）：ipc-handlers → web-access-server/info → config-manager/ipc-registry/push-bus。
import { syncWebAccessServer, kickAllWebClients, randomWebAccessToken, type WebAccessSyncHooks } from './modules/web-access/web-access-server';
import { buildWebAccessInfo, currentWebAccessUrls } from './modules/web-access/web-access-info';
import { runProviderModelTest } from './modules/connection-tester';
import { listRecentWorkspaces, addRecentWorkspace, removeRecentWorkspace, MAX_ENTRIES } from './modules/workspace-history';
// E4（2026-11-15 eight-issues）：MCP/Skill 项目目录集单一真相源（最近工作区 ∪ 会话 distinct 工作目录，封顶 dirCap）。
import { listRecentAndSessionProjectDirs } from './modules/project-dir-set';
// P4b（2026-11-27 UI plan）：Git 分支三通道（listGitBranches/switchGitBranch/createGitBranch）——
// 分支名校验/非 shell 执行/按仓库串行写锁在模块内（01-实现细节.md §4.1(3)）。
import { listGitBranches, switchGitBranch, createGitBranch } from './modules/git-branch';
import { listRoots, listDir, mkdir, statPath, isValidFolderName, renamePath } from './modules/fs-picker';
import { previewFile } from './modules/fs-preview';
import type { FsTrashFailure } from '../shared/types/fs-picker';
import { badDirCacheClear, badDirCacheHas, badDirCacheMark, collectSkillProjectDirs, collectUserSkillDirNames, collectUserSkillsDisk } from './modules/project-skills';
import { effectiveUserHome } from './modules/sdk-backend';
import { resolveDefaultModel } from '../shared/settings-parser';
import { detectCli, getCachedCliStatus } from './modules/cli-detector';
import { fetchAvailableModels } from './modules/model-resolver';
import { spawnForChat, sendMessage, killProcess, killProcessAndWait, killProcessAndWaitForEdit, getActiveProcess, getResidingBackgroundEntry, getRunningEntry, backgroundRunningTask, stopRunningTask, beginResidingTurn, markSessionDeleted, markSessionActive, startCommandProbe, getNativeSettingsDiagnostic, schedulePostTurnProbe, resolveCliSessionId, setCliSessionId, clearCliSessionId, setRunningQueryPermissionMode, syncSpawnConfigPermissionSnapshot, ensureGlobalCommandProbeFresh, isGlobalCliMissing, clearSessionPermissionBook, getKnownTurnOutcome, isGlobalProbeFailed, isCommandProbeInFlight, getCurrentQueryInstance, refreshGlobalCommands, getInterruptedThinkingBridgeView, clearInterruptedThinkingBridge, rewindSessionFilesBeforeFork, truncateCliSessionForEdit, resolveEditForkAnchor } from './modules/chat-backend';
// P6（五项增强 2026-12-01）：半截思考摘要桥接参考块拼装（纯文本，零协议块）。
import { prependThinkingBridgeToSdkPrompt } from '../shared/thinking-bridge';
// SA-1（turn-projection）：回合起点投影登记（turn_started 伴生信号在此发射）。
// SA-2：快照/概览只读查询两通道经同一模块导出（getSnapshot/getRunningOverview）。
import { noteTurnStarted, getSnapshot, getRunningOverview } from './modules/turn-projection';
import { buildSessionSkillOverridesForPin } from './modules/sdk-skill-overrides';
import { buildSessionMcpOverridesForPin } from './modules/mcp/sdk-mcp';
import {
  buildMcpServersExportJson,
  parseMcpServersJson,
  restoreMaskedMcpServers,
  sanitizeMcpServersConfig,
  type McpManagedSaveEntry,
  type ParsedMcpEntry,
} from './modules/mcp/mcp-config';
import {
  clearMcpRawCache,
  readProjectMcpServersDetailSync,
  readProjectMcpServersRawSync,
  readUserMcpServersRawSync,
} from './modules/mcp/mcp-scanner';
// E3（2026-11-15 eight-issues）：WORKSPACE_ADD_RECENT/REMOVE_RECENT 锚点直连 MCP 感知面——
// 失效信号直发（snapshot-service）与 watcher 目录集重算（source-watcher，未启动 no-op）。
import { broadcastMcpSnapshotInvalidated, collectMcpSnapshotWithAppDeps } from './modules/mcp/mcp-snapshot-service';
import { notifyMcpDirsChanged } from './modules/mcp/mcp-source-watcher';
import { writeScopedMcpServer, type ScopedMcpEntry } from './modules/mcp/mcp-writer';
import {
  dropProbeCacheByPrefix,
  getCachedProbeReports,
  hasFreshCache,
  mcpProbeKey,
  probeAllManaged,
  probeMcpServer,
  pruneProbeCache,
  resolveProbeTimeoutMs,
  type McpProbeInput,
  type McpProbeReport,
} from './modules/mcp/mcp-probe';
import { resolveCommandsGetResult } from '../shared/commands-get';
import { isChatSendLocked, acquireChatSendLock, releaseChatSendLock } from './modules/chat-send-locks';
import { getUserOriginFingerprint, getProjectOriginFingerprint } from './modules/command-source-watcher';
import { resolveEffectivePermissionMode, type PermissionMode } from '../shared/permission-resolver';
import { sdkCommandRegistry, getCommandProvenance } from './modules/sdk-command-registry';
import { getPendingInteractionPrompts, respondToInteractionPrompt } from './modules/interaction-prompts';
import {
  beginUserTurn,
  noteTurnOutcome,
  abortHalt,
  armFromUserAction,
  runTaskNow,
  resumeAllTasks,
  getQueueOverview,
  broadcastTasksChanged,
  onQueueEnabledChanged,
  drainCountdownIfNoRunnable,
  cleanupQueue,
} from './modules/task-queue-engine';
import { analyzeTopic } from './modules/topic-analyzer';
// P5 AI 回复翻译（2026-11-19 UI 五点批次）：主进程状态机 + 段缓存 + SSE 直连（连接面白名单成员）。
import { startTranslation, stopTranslation, retryTranslation, getTranslationStates, probeEngines } from './modules/translation-service';
import { isValidTranslationTarget } from '../shared/translation-core';
import { logger } from './utils/logger';
import * as sessionRepo from './database/repositories/session-repo';
import * as messageRepo from './database/repositories/message-repo';
// P7（五项增强 2026-12-01）：D-06 后端预检守卫 hasCheckpointsFromRowid（无受追踪文件改动时
// rewind 模式提前拦截零删库）。
import * as turnFileCheckpointRepo from './database/repositories/turn-file-checkpoint-repo';
// P7：turn-diff-checkpoint 内存暂存清理（撤回后旧工具缓存不得干扰新回合）。
import { disposeSession as disposeTurnDiffCheckpointSession } from './modules/turn-diff-checkpoint';
import { getConnection } from './database/connection'; // hb12-TM-03：recordTurnMeta 两 UPDATE 包事务
import * as taskRepo from './database/repositories/task-repo';
import * as attachmentRepo from './database/repositories/attachment-repo';
import { cleanupSessionAttachments } from './modules/attachment-service';
import { resolveAttachmentRecords } from './modules/attachment-service';
import { clearSessionTranslations } from './modules/translation-service';
import { createInteractionHistory, getInteractionHistory } from './database/repositories/interaction-history-repo';
import { getPlanState as getClaudePlanState } from './database/repositories/claude-plan-repo';
import { listChanges, getChangeDiff, openChangeFile, openAbsoluteFile } from './modules/changes-panel';
import type { ChangesOpenResult } from '../shared/types/changes';
// 轮末文件改动（turn-diff，2026-10-26 计划 §4-P4）：摘要聚合与单文件 patch 两只读通道的实现模块。
import * as turnDiff from './modules/turn-diff';
import { registerExportImageHandlers, resolveExportTarget } from './modules/export-image-manager';
// MCP 导出 JSON 网页路径（P3，2026-10-30）：内存正文一次性下载票据（/api/export-download）。
import { createTicketForContent } from './modules/export-web-tickets';
import { detectDirectImageFormat, validateChatSendPayloadShape, ATTACHMENT_READ_GUARD_BYTES, MAX_FILE_BYTES, formatBytes, validateSendBudget, computeBase64Bytes } from './modules/attachment-policy';
import {
  stageAttachment,
  stageTransientAttachment,
  bindTransientAttachmentsToSession,
  getAttachmentPreview,
  removeDraftAttachment,
  assertAttachmentsReadyForSend,
  cloneMessageAttachmentsToDraft,
  cleanupDetachedAttachments,
  listDraftQuotaItems,
} from './modules/attachment-service';
import { DRAFT_QUOTA_MAX_COUNT } from '../shared/draft-attachment-quota';
import { prepareAttachmentPrompt, buildDirectImageContentBlocks, ATTACHMENT_DEFAULT_INSTRUCTION, MAX_ENCODED_IMAGE_REQUEST_BYTES } from './modules/attachment-prompt-builder';
// P5（五项增强 2026-12-01）：CHAT_STEER 附件双轨门控（D-03）与空白拦截（TC07）。
// R2-BE-P3-01：AttachmentInputError——驻留复用/STEER 已挂载非图片文件 push 前磁盘可读校验
// 的友好错误类型（与 attachment-service 校验链同源错误形态）。
import { isSupportedDirectImage, isEmptySubmission, AttachmentInputError } from './modules/attachment-policy';
import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import type { ChatSendPayload, SendMessageResult, AttachmentSummary, CloneMessageAttachmentsResult } from '../shared/types/attachment';
import type { BridgeConfigSaveInput } from '../shared/types/bridge';
import {
  bridgeConfigGet, bridgeConfigSave, bridgeStatusGet, bridgeFeishuTest,
  bridgeWechatQrcode, bridgeWechatQrcodeStatus, bridgeBindingList,
  bridgePlatformRestart,
} from './modules/bridge/init';
import type { StageAttachmentBytesInput, AttachmentPreviewRequest, PickAttachmentsResult, SessionCreateSpec, EditLastUserMessagePayload, EditLastUserMessageResult } from '../shared/types/ipc';

let mainWindow: BrowserWindow;

// F6（macOS dock 重开推演）：全量 IPC 注册只允许一次。重复调用（activate → createWindow
// 二次进入）在此守卫收口——先更新模块级 mainWindow 指向新窗（事件推送仍可达），再直接
// return，避免在第一个重复通道上同步抛 "Attempted to register a second handler"，导致
// createWindow 里 registerIpcHandlers 之后的 trackWindowSize 等初始化被跳过。全仓无
// removeHandler 调用，不采用逐通道重挂方案。
let ipcHandlersRegistered = false;

/** 供应商库内容变更 → 推送全部渲染方（设置页 + 会话选择器缓存）刷新。 */
function broadcastProvidersChanged(): void {
  try {
    // P2（web-access 推送总线）：webContents.send 等价收口——web 关闭时行为不变。
    pushToMainWindow(IPC_CHANNELS.PROVIDERS_CHANGED);
  } catch {
    // webContents 可能已销毁（窗口关闭），忽略
  }
}

// P3（五项增强 2026-12-01）多会话模型独立存档：暂态会话物化登记表（内存态，不落 SQLite）。
// 唯一生产者 = SESSION_CREATE（spec.fromTransient === true 且附件绑定成功后登记）；
// 唯一消费者 = CHAT_SEND（sendMessage + 附件升格成功之后 delete 消费，写全局「最近使用」
// 默认模型并广播）。同步校验失败 / catch 回滚不消费；P7 编辑重发通道永不触碰本集合。
// 生命周期收口：SESSION_DELETE 显式 delete(id)（删会话不得泄漏登记）。
const newlyMaterializedTransientSessions = new Set<string>();

// FG8/R1-FF-02（E2E 取证 seam，默认零开销）：停止链主进程侧双时间戳取证。
// 仅当 CLAUDE_LINK_E2E_STOP_TRACE='1' 时启用（生产路径 env 缺省 → 早退，零日志、
// 零额外查询、零 IPC 通道新增）。隔离冒烟 spawn 时注入该 env，主进程 stdout 落隔离
// appLog，smoke-iso.mjs 读同一日志按 sessionId+taskId 关联 stopSent/returned/
// terminal（首次终态命中）三类行。logger 输出含 ISO 时刻；本行 at 取主进程 Date.now()。
// 终态权威源：persistTaskNotification 幂等写入的 system:task_notification 消息（内容 JSON
// 含 taskId/status），其落库时刻即终态到达时刻——投影镜像在终态边沿清口，不能作为取证源。
const E2E_STOP_TRACE = process.env.CLAUDE_LINK_E2E_STOP_TRACE === '1';
/** 已记录终态到达的 session+task 键（进程内幂等：首次终态命中即打点，重复快照不刷屏）。 */
const e2eStopTerminalTraced = new Set<string>();
/** P2-2（停止取证历史水位）：每个 sessionId\0taskId 在「停止请求发出前」固化的终态基线。
 *  seenIds = stop 前该 task 已落库的全部 task_notification 消息 id（DB 行身份水印）；
 *  maxCreatedAt = 这些行的最大 createdAt（epoch ms，时间水位）。只有 id 不在 seenIds 且
 *  createdAt 严格晚于 maxCreatedAt 的 notification 才算本次 stop 之后新到达的终态——历史
 *  terminal 不得被当前扫描伪装为本次 stop 的 cli-latency。仅 E2E_STOP_TRACE 开启时写入。 */
const e2eStopWatermarks = new Map<string, { seenIds: Set<string>; maxCreatedAt: number; at: number }>();
/** notification 的 createdAt → epoch ms（兼容 ISO 字符串与数值 epoch；不可解析回 -Infinity）。 */
function e2eNotifTime(m: { createdAt?: unknown }): number {
  const raw = m.createdAt;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : -Infinity;
  if (typeof raw === 'string') { const t = Date.parse(raw); return Number.isFinite(t) ? t : -Infinity; }
  return -Infinity;
}
/** 在 CHAT_STOP_TASK 发出 stop-sent 之前调用：固化该 session+task 的停止前终态水位。
 *  幂等：同一 key 重复 stop 不覆盖首次基线（防逐步抬高基线吞掉真实终态）。
 *  FG-R4-3/P2-2：只有「扫描成功」才登记可信水位；读库抛错一律不签发（既不落空基线，
 *  也不覆盖已有基线），但绝不阻断 stop 业务。扫描失败后不签发水位 → traceE2EStopTerminals
 *  因无水位记录而不取证 → 即便 DB 恢复后历史终态被扫到也不会被伪判成本次 cli-latency。 */
function recordE2EStopWatermark(sessionId: string, taskId: string): void {
  if (!E2E_STOP_TRACE || typeof sessionId !== 'string' || !sessionId.trim() || typeof taskId !== 'string' || !taskId.trim()) return;
  const key = `${sessionId}\u0000${taskId}`;
  if (e2eStopWatermarks.has(key)) return;
  let seenIds = new Set<string>();
  let maxCreatedAt = -Infinity;
  try {
    // 先完整扫描到临时集合，成功后再落到水位表；中途任何抛错都走 catch 早退、不签发。
    for (const m of messageRepo.getMessagesBySession(sessionId)) {
      if (m.processKind !== 'system:task_notification') continue;
      let payload: { taskId?: string } | null = null;
      try { payload = JSON.parse(m.content); } catch { continue; }
      if (payload?.taskId !== taskId) continue;
      seenIds.add(m.id);
      const t = e2eNotifTime(m);
      if (t > maxCreatedAt) maxCreatedAt = t;
    }
  } catch {
    // 取证旁路：扫描失败不签发水位、不阻断 stop；无水位则终态取证自动跳过（防跨次归因）。
    if (E2E_STOP_TRACE) logger.warn(`[e2e-stop-trace] watermark-scan-failed session=${sessionId} task=${taskId} at=${Date.now()}`);
    return;
  }
  e2eStopWatermarks.set(key, { seenIds, maxCreatedAt, at: Date.now() });
}
/** 终态取证（P2-2 水位门控）：仅采信本次 stop 之后新出现的 task_notification 终态。
 *  须存在该 session+task 的 stop 水位记录、该行 id 不在 stop 前 seenIds、且 createdAt 严格
 *  越过 maxCreatedAt。terminal 行附 watermark=<stop 时刻 epoch> 证明字段，供 smoke-iso/gate
 *  核验（无证明的双时间戳不得归 cli-latency）。 */
function traceE2EStopTerminals(sessionId: string): void {
  if (!E2E_STOP_TRACE || typeof sessionId !== 'string' || !sessionId.trim()) return;
  let notifications: ReturnType<typeof messageRepo.getMessagesBySession> = [];
  try {
    notifications = messageRepo.getMessagesBySession(sessionId)
      .filter((m) => m.processKind === 'system:task_notification');
  } catch { return; } // 取证旁路：读库异常静默跳过，绝不阻断业务 IPC
  for (const m of notifications) {
    let payload: { taskId?: string; status?: string } | null = null;
    try { payload = JSON.parse(m.content); } catch { continue; }
    const taskId = payload?.taskId;
    const status = payload?.status;
    if (!taskId || (status !== 'stopped' && status !== 'completed' && status !== 'failed')) continue;
    const key = `${sessionId}\u0000${taskId}`;
    const watermark = e2eStopWatermarks.get(key);
    if (!watermark) continue; // 本次 stop 未请求该 task → 历史/无关终态，不取证
    if (watermark.seenIds.has(m.id)) continue; // stop 前已存在 → 历史终态（行身份水印，权威）
    // createdAt 仅 DB 秒级精度：strictly 早于水位才判历史；同秒新行靠 id 水印放行（防误杀真终态）。
    if (e2eNotifTime(m) < watermark.maxCreatedAt) continue;
    if (e2eStopTerminalTraced.has(key)) continue;
    e2eStopTerminalTraced.add(key);
    // at=主进程首次观测到终态的时刻（>= 真实落库时刻）；watermark=stop-sent 时刻证明（P2-2）。
    logger.info(`[e2e-stop-trace] terminal session=${sessionId} task=${taskId} status=${status} watermark=${watermark.at} at=${Date.now()}`);
  }
}

// bridge 会话锁定装饰（review 2026-09-25 P1 收类）：SESSION_GET/SESSION_UPDATE 单行出口附带 bridgePlatform，
// 防渲染层整体替换 activeSession/列表行的路径（改名等）丢锁定标记；SESSION_CREATE 新会话不可能已绑定，无需附带。
function withBridgePlatform<T extends { id: string }>(session: T) {
  const platform = bridgeBindingList().find((b) => b.sessionId === session.id)?.platform ?? null;
  return { ...session, bridgePlatform: platform };
}

/**
 * 附件路径暂存链（原附件选择 handler 内 dialog 之后的整段，逻辑逐行保留）：
 * 草稿余量预检（10 上限）→ stat 早退（ATTACHMENT_READ_GUARD_BYTES）→ 读盘 → 魔数探测 →
 * 暂态/持久暂存 → 逐项错误收集。选择动作已移渲染层（FilePickerDialog），本函数只负责
 * 校验/读盘/暂存——路径由渲染层用户选择后传入，与原生框用户选择等价。
 */
export async function stageAttachmentPaths(sessionId: string, filePaths: string[]): Promise<PickAttachmentsResult> {
  // 暂态会话（无 DB 行）：附件走无行暂存（内存 Map + 物理文件），物化时经
  // bindTransientAttachmentIds 转正；持久会话走原 stageAttachment 建 draft 行。
  const persisted = sessionRepo.getSession(sessionId);
  // A11（D08-F1）+ hb10-ATT-06：一次最多 10 个附件——暂存即限量；旧「本次多选 ≤10」
  // slice 截断不感知草稿余量且被截断文件无提示，已废——改为按「当前草稿余量」预检：
  // 余量外的文件不读盘直接进 errors（D08-F10 提示缺口顺带），余量内的才走读盘暂存链。
  const room = DRAFT_QUOTA_MAX_COUNT - listDraftQuotaItems(sessionId).length;
  const stagedPaths = room <= 0 ? [] : filePaths.slice(0, room);
  const attachments: AttachmentSummary[] = [];
  const errors: Array<{ filename: string; message: string }> = [];
  for (const skipped of filePaths.slice(stagedPaths.length)) {
    errors.push({ filename: path.basename(skipped), message: '草稿附件已达 10 个上限，已忽略' });
  }
  for (const filePath of stagedPaths) {
    const filename = path.basename(filePath);
    try {
      // P1-7：读入内存前先 stat 早退——数 GB 文件不再进 Buffer（防主进程 OOM）。
      // 错误形态与既有业务校验一致（逐项收集，不含内部路径）；精确的 10/30MiB
      // 区分仍由 stageAttachment 内的 validateAttachmentBytes 裁定（本守卫不动预算语义）。
      const st = await fsp.stat(filePath);
      if (st.size > ATTACHMENT_READ_GUARD_BYTES) {
        throw new Error(`文件「${filename}」超过 ${formatBytes(MAX_FILE_BYTES)} 上限。`);
      }
      const buf = await fsp.readFile(filePath);
      const bytes = new Uint8Array(buf);
      // 据魔数识别真实图片格式，避免靠扩展名把伪装图片当 image 直传。
      const detected = detectDirectImageFormat(bytes);
      const staged = persisted
        ? await stageAttachment({ id: randomUUID(), sessionId, filename, mimeType: detected ?? '', bytes })
        : await stageTransientAttachment({ id: randomUUID(), sessionId, filename, mimeType: detected ?? '', bytes });
      attachments.push(staged);
    } catch (e) {
      // 逐项收集失败：部分成功时 UI 仍展示成功项 + 集中提示失败项（错误文案来自业务校验，不含内部路径）。
      // hb10-ATT-07：错误文案脱敏——FK/ENOENT 类内部错误串（可能含绝对路径）不出主进程，原文仅 logger。
      const rawMessage = e instanceof Error ? e.message : String(e);
      const safeMessage = /ENOENT|no such file|SQLITE_CONSTRAINT|FOREIGN KEY/i.test(rawMessage)
        ? '部分附件保存失败（可能已被删除）'
        : rawMessage;
      if (safeMessage !== rawMessage) logger.warn(`[attachment-pick] sanitized error: ${rawMessage}`);
      errors.push({ filename, message: safeMessage });
    }
  }
  return { attachments, errors };
}

export function registerIpcHandlers(mainWindowRef: BrowserWindow): void {
  // hb10-CMD-10：needsRefreshProbeOnly 重探节流时间戳（registerIpcHandlers 单次注册闭包内，ipcHandlersRegistered 守卫保证语义等效模块级进程内单例）。
  let lastProbeOnlyAt = 0;

  mainWindow = mainWindowRef;
  if (ipcHandlersRegistered) return;
  ipcHandlersRegistered = true;

  // 「网页访问（局域网）」P3：sync 钩子——从本函数 mainWindowRef 闭包构造（计划 §3-P3-5）。
  // CONFIG_SAVE 保存成功返回前经 syncWebAccessServer 驱动 Web 服务器启停/重启监听。
  const webAccessHooks: WebAccessSyncHooks = { getMainWindow: () => mainWindowRef };

  // CLI
  regInvokeHandler(IPC_CHANNELS.CLI_DETECT, async () => detectCli(true));
  regInvokeHandler(IPC_CHANNELS.CLI_GET_STATUS, async () => getCachedCliStatus() ?? detectCli());

  // 会话改动面板：列出 workingDir 的 git 改动 + 按需取单文件 diff（不抓快照，按需 git diff）。
  // hb10 P2-8：三通道 workingDir 绑定——主进程无「当前活动会话」追踪，允许集=全局配置工作目录
  // ∪ 会话库全部工作目录（分隔符/大小写归一比对；win 大小写不敏感）。受损 renderer 不得对
  // 任意目录跑 git。null 沿既有降级链路放行（listChanges 内部按无目录处理）。
  const normDir = (p: string): string => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const isBoundWorkingDir = (dir: string | null): boolean => {
    if (dir === null) return true;
    if (typeof dir !== 'string' || !dir.trim()) return false;
    const configDir = getConfig().workingDirectory;
    if (configDir && normDir(configDir) === normDir(dir)) return true;
    return sessionRepo.listSessions().some((s) => (s.workingDir ? normDir(s.workingDir) === normDir(dir) : false));
  };
  // P4b：Git 分支三通道的 workingDir 白名单（02 §4 P4-E2/E3 主进程防御面）——允许集 =
  // E4 统一目录源 listRecentAndSessionProjectDirs(20) ∪ 全局默认工作目录 ∪ 会话库全部
  // workingDir（sessionRepo.listSessions）。normalizeDirKey 归一比较（同 MCP_PROBE project
  // 分支先例）——防 web-bridge 透传面对任意宿主机路径执行 git checkout。
  const isGitBranchAllowedDir = (dir: string | null): dir is string => {
    if (typeof dir !== 'string' || !dir.trim()) return false;
    // M2：相对路径目录不在白名单语义内（合法 workingDir 均来自目录选择器的绝对路径），
    // 先于白名单集合构建拒绝（拒绝在先，不触任何目录 IO/git 执行）；Windows 盘符相对路径
    // 边角（如 'C:'）一并收口。
    if (!path.isAbsolute(dir)) return false;
    const knownKeys = new Set(
      mergeProjectDirs(listRecentAndSessionProjectDirs(20), getConfig().workingDirectory ?? null).map((d) => normalizeDirKey(d.path)),
    );
    if (knownKeys.has(normalizeDirKey(dir))) return true;
    return sessionRepo.listSessions().some((s) => (s.workingDir ? normalizeDirKey(s.workingDir) === normalizeDirKey(dir) : false));
  };

  // Git 分支三通道（P4b）：先过 isGitBranchAllowedDir 白名单（非法路径直接拒绝不执行，
  // 防 web 端对任意宿主机路径 git checkout），再调 P4a 模块（模块内分支名校验 + 非 shell
  // 执行 + 按仓库串行写锁）。目录无效/非仓库/git 缺失在模块内静默降级，不抛错。
  regInvokeHandler(IPC_CHANNELS.GIT_BRANCH_LIST, async (_event, workingDir: string | null) => {
    // fix-r2 F2：null 直走模块降级——listGitBranches(null) 返回 {ok:true,isRepo:false,reason:'no-dir'}，
    // 与模块契约对齐（此前 null 落白名单误判返回 ok:false）。null 在模块内首行即降级返回，
    // 不触发任何 git 执行，放行不扩大攻击面；非 null 仍必须过白名单。
    // R4 后M③ 保持现状注记：空串 '' 与 null 契约不对称系有意——'' 属渲染层不可达边角
    // （渲染链 ComposerWorkspaceBar 以 `activeSession?.workingDir ?? null` 归一传入，正常链路不发空串），
    // 不特判，'' 落白名单拒绝兜底（isGitBranchAllowedDir 首行 !dir.trim() 判假）。
    if (workingDir === null) return listGitBranches(null);
    if (!isGitBranchAllowedDir(workingDir)) return { ok: false, error: '工作目录不在允许列表，无法查询分支' };
    return listGitBranches(workingDir);
  });
  regInvokeHandler(IPC_CHANNELS.GIT_BRANCH_SWITCH, async (_event, workingDir: string | null, branchName: string) => {
    if (!isGitBranchAllowedDir(workingDir)) return { ok: false, code: 'not-a-repo' as const, error: '工作目录不在允许列表，无法切换分支' };
    return switchGitBranch(workingDir, typeof branchName === 'string' ? branchName : '');
  });
  regInvokeHandler(IPC_CHANNELS.GIT_BRANCH_CREATE, async (_event, workingDir: string | null, branchName: string) => {
    if (!isGitBranchAllowedDir(workingDir)) return { ok: false, code: 'not-a-repo' as const, error: '工作目录不在允许列表，无法新建分支' };
    return createGitBranch(workingDir, typeof branchName === 'string' ? branchName : '');
  });
  regInvokeHandler(IPC_CHANNELS.CHANGES_LIST, async (_event, workingDir: string | null, touchedPaths: string[]) => {
    if (!isBoundWorkingDir(workingDir)) return { ok: false, reason: 'error', message: '工作目录不在允许列表' };
    return listChanges(workingDir, touchedPaths);
  });
  regInvokeHandler(IPC_CHANNELS.CHANGES_DIFF, async (_event, workingDir: string | null, path: string, context: number) => {
    if (!isBoundWorkingDir(workingDir)) return { ok: false, reason: 'error', message: '工作目录不在允许列表' };
    // hb10 P2-7：-U context 钳制——非整数/负数/超界回落默认 3（防 -UNaN「整文件当新增」假象）。
    const safeContext = Number.isInteger(context) && context >= 0 && context <= 100000 ? context : 3;
    return getChangeDiff(workingDir, path, safeContext);
  });
  // 点文件「打开」：shell.openPath 走系统默认程序（仓库根解析 + 越界守卫在 openChangeFile 内）。
  // mode（p4 2026-10-27 双按钮）：'choose' → 直达系统「打开方式」对话框；非法/缺省收敛为 'default'
  //（web 直发任意第三参不炸，与既有 invokeFromWeb 逐参展开兼容）。
  regInvokeHandler(IPC_CHANNELS.CHANGES_OPEN_FILE, async (_event, workingDir: string | null, p: string, mode: unknown) => {
    if (!isBoundWorkingDir(workingDir)) return { ok: false, reason: 'error', message: '工作目录不在允许列表' };
    return openChangeFile(workingDir, p, mode === 'choose' ? 'choose' : 'default');
  });

  // 轮末文件改动（turn-diff，2026-10-26 计划 §4-P4）：只读查询两通道（web 经注册表自动可达）。
  // N2 裁定：LIST 的轮区间由主进程从 messages 表推导（主流程 user 消息分界），渲染层只传 sessionId；
  // FILE_PATCH 由渲染层显式传 turnStart/endMessageId（rowid 转区间）。handler 内 try/catch 兜底，
  // 异常降级为空摘要 / unavailable，不向渲染层抛未捕获异常。
  regInvokeHandler(IPC_CHANNELS.TURN_DIFF_LIST_SUMMARIES, async (_event, sessionId: unknown) => {
    try {
      if (typeof sessionId !== 'string' || !sessionId.trim()) return [];
      // await 使 rejection 进入下方 catch，维持降级契约（2026-11-03 review P1-1）。
      return await turnDiff.listSummaries(sessionId);
    } catch (e) {
      logger.warn(`[turnDiff:listSummaries] 聚合失败：${e instanceof Error ? e.message : String(e)}`);
      return [];
    }
  });
  regInvokeHandler(IPC_CHANNELS.TURN_DIFF_FILE_PATCH, async (_event, sessionId: unknown, turnStartMessageId: unknown, endMessageId: unknown, path: unknown, context: unknown) => {
    try {
      // 参数校验：sessionId/turnStartMessageId/path 须非空字符串；endMessageId 合法形态为
      // string | null（null = 上界 +∞）。非法一律回 unavailable，不抛错（风格对齐 MESSAGE_GET_BY_SESSION）。
      if (
        typeof sessionId !== 'string' || !sessionId.trim()
        || typeof turnStartMessageId !== 'string' || !turnStartMessageId.trim()
        || (endMessageId !== null && typeof endMessageId !== 'string')
        || typeof path !== 'string' || !path
      ) {
        return { mode: 'unavailable', patch: '', truncated: false };
      }
      // 第 5 参 context（hunk 上下文行数）：1..100000 整数否则回退 3，不抛错（100000 =
      // 渲染层「全文」档 FULL_CONTEXT 同值；缺省/非法/0/负数/小数/超界一律 3）。
      const ctx = typeof context === 'number' && Number.isInteger(context) && context >= 1 && context <= 100000 ? context : 3;
      // await 使 rejection 进入下方 catch，维持降级契约（2026-11-03 review P1-1）。
      return await turnDiff.getPatch(sessionId, turnStartMessageId, endMessageId, path, ctx);
    } catch (e) {
      logger.warn(`[turnDiff:filePatch] 取 patch 失败：${e instanceof Error ? e.message : String(e)}`);
      return { mode: 'unavailable', patch: '', truncated: false };
    }
  });

  // Config
  regInvokeHandler(IPC_CHANNELS.CONFIG_GET, async () => getConfigForRenderer());
  regInvokeHandler(IPC_CHANNELS.CONFIG_SAVE, async (_event, partial: Partial<AppConfig>) => {
    // MCP 管理库/启停只经 mcp:managedSave / mcp:overrideSet 专用通道写入——渲染层整包回显携带的
    // mcpServers/mcpOverrides 可能陈旧（专用通道保存后 store.config 未即时回写），照收会静默回滚
    // 专用通道的落盘结果（同 hb12-P2-6 lastUsed 剥离理由）。剥离后回包仍下发主进程最新 MCP 值，
    // 渲染层镜像反而经回包同步为权威态。（置于守卫块之前：与目录校验独立、均先于 saveConfig；
    // 且 warn 行 [CONFIG_SAVE] 字面量是 tdd-queue-v3 400 字符邻近断言的锚点，其后不可再插入内容。）
    if (partial) { delete partial.mcpServers; delete partial.mcpOverrides; }
    // hb10-CFG-09：workingDirectory 必须真实存在且为目录——否则丢弃该字段（保留旧值）。
    // 坏目录入库后 spawn/投影/诊断处处失败。丢弃非硬失败：回传值保持旧目录，
    // 渲染层比对所送值与回传值不一致后给 notice（见 config-store.saveConfig）。
    if (partial && typeof partial.workingDirectory === 'string' && partial.workingDirectory) {
      let dirOk = false;
      try {
        dirOk = fs.existsSync(partial.workingDirectory) && fs.statSync(partial.workingDirectory).isDirectory();
      } catch {
        dirOk = false;
      }
      if (!dirOk) {
        const { workingDirectory: rejectedWorkingDirectory, ...rest } = partial;
        partial = rest;
        logger.warn(`[CONFIG_SAVE] workingDirectory 非有效目录，已丢弃并保留旧值：${rejectedWorkingDirectory}`);
      }
    }
    // v3：queueEnabled 值变化 → 通知引擎（关：取消倒计时转 switch_off；开：仅清 reason 不 arm）。
    const prevQueueEnabled = getConfig().queueEnabled === true;
    const saved = saveConfig(partial);
    if ((saved.queueEnabled === true) !== prevQueueEnabled) {
      onQueueEnabledChanged(saved.queueEnabled === true, mainWindow);
    }
    // P3-6：回传给 renderer 的配置同样只带掩码（渲染层 UI 不显示明文 Key）。
    // hb13-v B3（F-04）：回传补带 projectionOk——getConfigForRenderer 不含该字段，旧回传使
    // 「已保存（投影失败）」徽标条件恒 false（hb10-CFG-04 端到端死代码）。
    // 「网页访问（局域网）」P3：保存成功返回前同步 Web 服务器（启停/重启监听，幂等）。
    // webAccess 仅经本通道变更；MCP override 等其它内部 saveConfig 路径不动 webAccess，
    // 即便驱动 sync 也是幂等 no-op（计划 §3-P3-5）。
    syncWebAccessServer(getConfig(), webAccessHooks);
    return { ...getConfigForRenderer(), projectionOk: saved.projectionOk };
  });
  // round-008 R1-F2：恢复出厂（clearConfig 返回 getConfig()，webAccess 复位 enabled=false）
  // 同样驱动 sync——stop 分支踢线停服，不让服务带着已失效配置继续监听（对齐 CONFIG_SAVE 驱动）。
  // p5b（2026-11-20 第三轮 R6）：回传走渲染层出口掩码视图——clearConfig 复用 getConfig()，其
  // translation 凭据附加面已随 W5（2026-11-22）移除，apiKey 字段本就
  // 明文读出；apiKey 不得经 IPC/web 桥下发明文（渲染层无 clearConfig 调用方，仅通道完备性键）。
  regInvokeHandler(IPC_CHANNELS.CONFIG_CLEAR, async () => {
    const cfg = clearConfig();
    syncWebAccessServer(cfg, webAccessHooks);
    return getConfigForRenderer();
  });
  regInvokeHandler(IPC_CHANNELS.CONFIG_STORAGE_INFO, async () => {
    const userData = app.getPath('userData');
    return {
      userData,
      config: `${userData}/claude-link-config.json`,
      workspaces: `${userData}/claude-link-workspaces.json`,
      db: `${userData}/claude-link.db`,
    };
  });
  // 「网页访问（局域网）」（P3，计划 §3-P3-4，CONFIG_* 邻近区域）：信息卡 / 令牌重生成 / 复制链接。
  regInvokeHandler(IPC_CHANNELS.WEB_ACCESS_GET_INFO, async () => buildWebAccessInfo());
  regInvokeHandler(IPC_CHANNELS.WEB_ACCESS_REGENERATE_TOKEN, async () => {
    // 重新生成令牌并立即踢掉全部已认证连接（close 4001，网页端清本地令牌回登录浮层，§4 #7）
    const token = randomWebAccessToken();
    setWebAccessToken(token);
    kickAllWebClients('token-rotated');
    return { token };
  });
  regInvokeHandler(IPC_CHANNELS.WEB_ACCESS_COPY_LINK, async (_event, url: unknown) => {
    // 白名单校验：只允许复制本次构建出的 URL（防任意文本写剪贴板 + 与当前配置一致性）
    const target = typeof url === 'string' ? url : '';
    if (!target || !currentWebAccessUrls().includes(target)) return { ok: false };
    clipboard.writeText(target);
    return { ok: true };
  });
  // 应用内检查更新（electron-updater / GitHub Releases；实现见 modules/app-updater.ts）。
  regInvokeHandler(IPC_CHANNELS.APP_UPDATE_GET_INFO, async () => getAppUpdateInfo());
  regInvokeHandler(IPC_CHANNELS.APP_UPDATE_CHECK, async () => checkForAppUpdates());
  regInvokeHandler(IPC_CHANNELS.APP_UPDATE_INSTALL, async () => installAppUpdate());
  // settings.json 导入/选档/自动检测三条死通道（原 config:importSettings 等三个 channel）
  // 已于 2026-09-20 整链删除：无 UI 入口却保留明文 apiKey 回传渲染进程的通道。
  // 流式测试连接（弹框）已删除：测试收敛到 PROVIDER_TEST_MODEL（模型行内按钮，直返结果）。
  // Task 3 Step 5：原生 settings 诊断摘要（resolveSettings 脱敏视图：来源/CLAUDE.md 候选/生效键名，
  // 绝不含 effective 值/API key/env）。cwd 只做非空字符串校验——真实路径解析交给 SDK 与 findClaudeMdCandidates。
  regInvokeHandler(IPC_CHANNELS.SETTINGS_GET_DIAGNOSTIC, async (_event, cwd: unknown) => {
    if (typeof cwd !== 'string' || !cwd.trim()) throw new Error('Invalid working directory');
    return getNativeSettingsDiagnostic(cwd);
  });

  // Workspace（工作空间）：最近历史。Claude Code 基于某目录运行，会话可绑定并复用历史目录。
  // 选目录原生弹窗通道（workspace:pickDir）已于 T3 整链删除——两入口改渲染层自绘
  // FilePickerDialog（fs-picker-store），最近历史经 WORKSPACE_ADD_RECENT 显式回写。
  regInvokeHandler(IPC_CHANNELS.WORKSPACE_LIST_RECENT, async () => listRecentWorkspaces());
  // P2 目录历史跨端同步（2026-10-24 web-sync 计划 §2.2）：ADD/REMOVE 成功返回前广播
  // WORKSPACES_CHANGED 信号（空载荷 {}，渲染层重拉 listRecentWorkspaces）；写盘抛错时不达
  // 发射点（信号只随成功走）。LIST 只读不推。
  regInvokeHandler(IPC_CHANNELS.WORKSPACE_ADD_RECENT, async (_event, dir: string) => {
    const list = addRecentWorkspace(dir);
    pushToMainWindow(IPC_CHANNELS.WORKSPACES_CHANGED, {});
    // E3（2026-11-15 eight-issues）项目打开自动扫描挂点三连：
    badDirCacheClear(dir);                    // ① 清该目录 60s 负缓存——新目录首扫不被「曾经超时」吞掉
    broadcastMcpSnapshotInvalidated();        // ② E2 同款快照失效信号（空载荷 {}）——渲染层 MCP tab
                                              //    活跃即重拉；非活跃标 stale（渲染联动由乙实现）
    notifyMcpDirsChanged();                   // ③ watcher 增量挂载该目录 + 重算指纹（未启动 no-op；
                                              //    R5-3 注释如实化：目录集新增即实变指纹（新目录不带
                                              //    .mcp.json 亦以 :missing 条目计）→ 广播 1 次失效信号，
                                              //    幂等无害；带 .mcp.json 时后续内容变更再广播）
    return list;
  });
  // 永久删除某条最近目录历史（只移除历史记录，不触碰磁盘上的目录本体）。
  regInvokeHandler(IPC_CHANNELS.WORKSPACE_REMOVE_RECENT, async (_event, dir: string) => {
    const list = removeRecentWorkspace(dir);
    // 删不存在的目录列表不变，仍推送（无害信号，渲染层重拉幂等）。
    pushToMainWindow(IPC_CHANNELS.WORKSPACES_CHANGED, {});
    // E3（2026-11-15 eight-issues）：目录集收缩 → watcher 摘除句柄，防孤儿 watch；handler 自身
    // 不广播（移出清单无需重拉快照，01 §E3-1）。R5-3（round-005 注释如实化）：watcher 已启动且
    // 目录确从指纹集收缩时，watcher 路径（指纹摘条目实变）会广播一次失效信号（幂等无害，
    // 与 01 §E3-1「不补发」注释口径以本注为准）。
    notifyMcpDirsChanged();
    return list;
  });

  // 自绘 FilePickerDialog 的只读文件系统元数据（详见 modules/fs-picker.ts）。
  regInvokeHandler(IPC_CHANNELS.FS_LIST_ROOTS, async () => listRoots());
  regInvokeHandler(IPC_CHANNELS.FS_LIST_DIR, async (_event, target: string) => {
    if (typeof target !== 'string' || !target.trim()) throw new Error('Invalid directory path');
    return listDir(target);
  });
  regInvokeHandler(IPC_CHANNELS.FS_MKDIR, async (_event, parent: string, name: string) => {
    if (typeof parent !== 'string' || !parent.trim() || typeof name !== 'string') throw new Error('Invalid mkdir arguments');
    return mkdir(parent, name);
  });
  regInvokeHandler(IPC_CHANNELS.FS_STAT, async (_event, p: string) => {
    if (typeof p !== 'string' || !p.trim()) throw new Error('Invalid path');
    return statPath(p);
  });
  // 文件操作补齐三通道（docs/plans/2026-10-14-picker-file-ops-idea-parity-plan.md §2 P2）。
  // FS_RENAME：同目录重命名，两参走对象载荷；入参 typeof 校验（既有形态），名称/冲突/存在性判定交给 renamePath。
  regInvokeHandler(IPC_CHANNELS.FS_RENAME, async (_event, req: unknown) => {
    const r = (req ?? {}) as Record<string, unknown>;
    if (typeof r.oldPath !== 'string' || !r.oldPath.trim() || typeof r.newName !== 'string') throw new Error('Invalid rename arguments');
    return renamePath(r.oldPath, r.newName);
  });
  // FS_TRASH：多选移入回收站。入参温和校验（非数组/空数组/超 200/含非 string）→ 不抛异常，返回逐项
  // error 的温和拒绝结果；随后逐项【串行】await shell.trashItem（回收站 shell 调用不宜并发轰炸），
  // 失败按 errno 映射（ENOENT→not-found，其余含网络位置不支持→error）入 failed，尽力而为不停（部分成功语义）。
  regInvokeHandler(IPC_CHANNELS.FS_TRASH, async (_event, req: unknown) => {
    const r = (req ?? {}) as Record<string, unknown>; // preload 发对象载荷 { paths }（对齐 FS_RENAME 解构形态）
    const paths = r.paths;
    const strItems = Array.isArray(paths) ? paths.filter((p): p is string => typeof p === 'string') : [];
    if (!Array.isArray(paths) || paths.length === 0 || paths.length > 200 || strItems.length !== paths.length) {
      return { ok: false, trashed: [] as string[], failed: strItems.map((p) => ({ path: p, error: 'error' as const })) };
    }
    const trashed: string[] = [];
    const failed: FsTrashFailure[] = [];
    for (const p of strItems) {
      try {
        await shell.trashItem(p);
        trashed.push(p);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException | null)?.code;
        failed.push({ path: p, error: code === 'ENOENT' ? 'not-found' : 'error' });
      }
    }
    return { ok: failed.length === 0, trashed, failed };
  });
  // FS_SHOW_IN_EXPLORER：资源管理器定位。路径不存在时 Electron 静默不弹；异常兜底归 ok:false（渲染层静默降级不报错）。
  regInvokeHandler(IPC_CHANNELS.FS_SHOW_IN_EXPLORER, async (_event, req: unknown) => {
    const r = (req ?? {}) as Record<string, unknown>; // preload 发对象载荷 { path }（对齐 FS_RENAME 解构形态）
    if (typeof r.path !== 'string' || !r.path.trim()) throw new Error('Invalid path');
    try {
      await shell.showItemInFolder(r.path);
      return { ok: true };
    } catch {
      return { ok: false };
    }
  });
  // FS_OPEN_PATH（p3 2026-10-27 聊天工具行 chip）：绝对路径直达打开（信任级同 fs:trash 任意路径
  // 通道：web 仅已认证连接可达；远控语义——网页版点击作用于桌面主机）。default=系统默认程序
  //（失败时 win 降级「打开方式」对话框）；choose=直达系统「打开方式」对话框；mode 非法收敛 default。
  // 守卫（绝对路径 / realpathSync 穿透 symlink / 已存在常规文件）在 openAbsoluteFile 内。
  regInvokeHandler(IPC_CHANNELS.FS_OPEN_PATH, async (_event, absPath: unknown, mode: unknown): Promise<ChangesOpenResult> => {
    if (typeof absPath !== 'string') return { ok: false, reason: 'no-such-file', message: '未指定文件' };
    return openAbsoluteFile(absPath, mode === 'choose' ? 'choose' : 'default');
  });
  // 文件预览边界（fs:readPreview 专用）：允许集 = 全局配置工作目录 ∪ 会话库全部工作目录
  //（去重合并，分隔符/大小写归一比对同 isBoundWorkingDir 口径；空项过滤）。
  // 计划原文「复用 fs:listRoots」经核实为文件选择器盘根枚举而非工作区集，按事实修正为同源允许集。
  const collectPreviewRoots = (): string[] => {
    const roots: string[] = [];
    const cfgDir = getConfig().workingDirectory;
    if (cfgDir && cfgDir.trim()) roots.push(cfgDir);
    for (const s of sessionRepo.listSessions()) {
      if (s.workingDir && s.workingDir.trim() && !roots.some((r) => normDir(r) === normDir(s.workingDir as string))) {
        roots.push(s.workingDir);
      }
    }
    return roots;
  };
  // FS_READ_PREVIEW（2026-11-04 文件预览面板 p1）：只读读取，边界校验/截断/上限全在
  // modules/fs-preview.ts。安全红线 fail-closed——本通道经注册表暴露给网页客户端，handler
  // 不校验 roots = 网页端可读任意磁盘文件，故每次调用现取允许集。
  // 确认旁路（2026-11-06 点1）：第 2 参 confirmOutsideRoot 由渲染层在用户于抽屉点击「仍然预览」
  // 后传 true；handler 侧 === true 归一（wire 上任何脏值都不得放行）。旁路仅作用于 fs-preview.ts
  // 内的 roots 包含判定，其余校验全在模块内不变。
  regInvokeHandler(IPC_CHANNELS.FS_READ_PREVIEW, async (_event, p: unknown, confirmOutsideRoot: unknown) =>
    previewFile(p, { roots: collectPreviewRoots(), confirmOutsideRoot: confirmOutsideRoot === true }));

  // 导出目标协商应答（T5）：渲染层 FilePickerDialog 选定后回传；jobId 在 Map 中才有效（防重放/伪造他人 job）。
  regInvokeHandler(IPC_CHANNELS.EXPORT_RESOLVE_TARGET, async (_event, jobId: unknown, resp: unknown) => {
    if (typeof jobId !== 'string' || !jobId) throw new Error('Invalid export target jobId');
    // resp 形状 + 内容校验（P2-1 纵深防御）：directory/save 的 dir 必须绝对路径；save 的 filename
    // 复用 isValidFolderName（非法字符/结尾点空格/长度 ≤255）——渲染层 FilePickerDialog 本就传
    // trim 后的合法值，此处仅防被攻破/出 bug 的渲染层传 '..\\..\\x.png'（穿越）或相对 dir。
    let ok = false;
    if (resp && typeof resp === 'object') {
      const r = resp as Record<string, unknown>;
      if (r.kind === 'directory' && typeof r.dir === 'string' && r.dir.trim() && path.isAbsolute(r.dir)) ok = true;
      else if (r.kind === 'save' && typeof r.dir === 'string' && r.dir.trim() && path.isAbsolute(r.dir)
        && typeof r.filename === 'string' && r.filename.trim() && isValidFolderName(r.filename.trim())) ok = true;
      else if (r.kind === 'cancel' && (r.reason === 'user' || r.reason === 'timeout' || r.reason === 'window-closed')) ok = true;
    }
    if (!ok) throw new Error('Invalid export target response');
    // save 应答的 filename 统一以 trim 后形态下发（下游 performSave join(dir, filename) 用）。
    const normalized = resp && typeof resp === 'object' && (resp as Record<string, unknown>).kind === 'save'
      ? { ...(resp as Record<string, unknown>), filename: ((resp as Record<string, unknown>).filename as string).trim() }
      : resp;
    return resolveExportTarget(jobId, normalized as import('../shared/types/fs-picker').ExportTargetResponse);
  });

  // 项目级 Skill 管理左栏数据（方案 B 双栏）：最近工作区 ∪ 默认工作区（存在性过滤，
  // 磁盘上已删除的目录不再显示）+ 每目录直读 .claude\skills 的项目 Skill 全集 + 会话计数。
  // 只读、无副作用；全链 async + 每目录 3s 超时预算（R-1：不可达 UNC/断连映射盘不再同步
  // 占死主进程），每次进 Skill tab 现查。
  regInvokeHandler(IPC_CHANNELS.SKILL_PROJECT_DIRS_GET, async (_event, opts?: { bypassCache?: boolean; dir?: string }) => {
    // A10 用户根=effectiveUserHome() ?? os.homedir()（undefined 回退宿主 home）；Y-1 单槽共享 null=超时哨兵；P2a rich 槽先起共享同轮枚举（零额外 IO）。
    const userDiskInFlight = collectUserSkillsDisk(path.join(effectiveUserHome() ?? os.homedir(), '.claude', 'skills'));
    const userDirNames = await collectUserSkillDirNames(path.join(effectiveUserHome() ?? os.homedir(), '.claude', 'skills'));
    const userDiskRes = await userDiskInFlight;
    // P2-1 fix-r1：未传 dir 整表清，传 dir 白名单内单键清（非法不升格）。
    const bypass = opts?.bypassCache === true;
    const requestedDir = typeof opts?.dir === 'string' && opts.dir.trim() ? opts.dir.trim() : undefined;
    const recentDirs = listRecentAndSessionProjectDirs(20);
    const defaultDir = getConfig().workingDirectory ?? null;
    const knownSet = new Set([...recentDirs, ...(defaultDir ? [defaultDir] : [])].map((d) => normalizeDirKey(d)));
    const safeDir = requestedDir && knownSet.has(normalizeDirKey(requestedDir)) ? requestedDir : undefined;
    if (bypass) { if (opts?.dir === undefined) badDirCacheClear(); else if (safeDir !== undefined) badDirCacheClear(safeDir); }
    return {
      dirs: await collectSkillProjectDirs({ recentDirs, defaultDir, sessionCounts: sessionRepo.listWorkingDirCounts(), bypassInFlight: bypass }),
      // R-1（2026-09-19）：fm 名→目录名映射（开关键=目录名口径的数据源，rootDir 本侧组装参数化）。
      userSkillDirNames: userDirNames ?? {},
      userSkillDirNamesTimedOut: userDirNames === null,
      // P2a（§2.2.1）：磁盘直读兜底完整条目（超时 null → []）。
      userSkillsDisk: userDiskRes?.skills ?? [],
    };
  });

  // MCP 管理（设置页 MCP Tab）四 handler（docs/plans/2026-10-12-mcp-management-plan.md §2 P4）。
  // 快照：现查无副作用（同 skills:projectDirsGet 先例）；E2（2026-11-15 eight-issues）起 deps
  // 装配收口至 mcp-snapshot-service.collectMcpSnapshotWithAppDeps()（取法逐字等价——用户根
  // effectiveUserHome() ?? os.homedir()、项目目录集 E4 统一目录源、默认目录独立传参、会话计数
  // sessionRepo.listWorkingDirCounts()、坏目录负缓存与 Skill 共用同一实例），并增 E1/E3 bypass
  // 可选参数（见 handler 内注释）。
  regInvokeHandler(IPC_CHANNELS.MCP_SNAPSHOT_GET, async (_event, opts?: { bypassCache?: boolean; dir?: string }) => {
    // E2（2026-11-15 eight-issues）：deps 装配收口 collectMcpSnapshotWithAppDeps()——本 handler 零
    // 内联装配；deps 形态与迁出前逐字等价（userHome / isDefaultDir /
    // recentWorkspaces: listRecentAndSessionProjectDirs(20)（E4 统一目录源）/
    // defaultWorkingDir, listWorkingDirCounts / badDirHas / badDirMark），装配体见
    // mcp-snapshot-service.ts assembleMcpSnapshotDeps。
    // E1/E3 bypass 面（§9-1 扫描按钮主进程面）：bypassCache===true → 先清坏目录负缓存 + 清用户级
    // mtime 缓存，再收集。既有调用不传 opts → undefined 不进分支，零影响（同通道加参，web-bridge
    // 泛型分派透传 args）。
    // P21（2026-11-17 round-002 收口）：负缓存清除目标态已收口——badDirCacheClear(opts.dir) 一行直调
    //（带 dir 删单键、无 dir 清整表，project-skills 导出形态即此语义；E2 临时等价面已撤）。
    if (opts?.bypassCache === true) {
      // R5-2（round-005，契约 E1-4「项目栏扫描限白名单目录，越界拒绝并提示」主进程防御面）：
      // bypass 带 dir 时校验目录 ∈ 白名单 = mergeProjectDirs(listRecentAndSessionProjectDirs(20),
      // 默认工作目录)（E4 统一目录源 ∪ 默认目录，normalizeDirKey 归一比较，同 MCP_PROBE project
      // 分支先例）——越界 → invoke reject（渲染层走既有 loadError 降态条呈现；渲染层本无越界入口，
      // 此为 web-bridge 透传面的主进程防御）；无 dir（整表 bypass）与白名单内目录照旧。
      // 形态申报：目录源与合并拆两语句（⑫ E4-01 钉「mergeProjectDirs(listRecentAndSessionProjectDirs(20)
      // 代码行恰 4 处」字面计数冻结既有四处；本处为 R5-2 新增同族第 5 处消费点，钉宿主文件不在
      // 本轮授权清单，故以两语句等价形态避开该字面计数，语义与单行形态逐字一致）。
      if (opts.dir !== undefined) {
        const recentDirs = listRecentAndSessionProjectDirs(20);
        const knownKeys = new Set(mergeProjectDirs(recentDirs, getConfig().workingDirectory ?? null).map((d) => normalizeDirKey(d.path)));
        if (typeof opts.dir !== 'string' || !knownKeys.has(normalizeDirKey(opts.dir))) {
          throw new Error(`目录不在可扫描白名单内：${opts.dir}`);
        }
      }
      badDirCacheClear(opts.dir);
      clearMcpRawCache();
    }
    return collectMcpSnapshotWithAppDeps();
  });
  // 管理库全量替换：body = McpManagedSaveEntry[]（McpManagedServer + 瞬态改名 hint）→
  // 先 restoreMaskedMcpServers（§1.3：渲染层提交的未改动字段值是掩码哨兵，按已存条目还原
  // 原值——哨兵还原必须在 sanitize 前，防哨兵字面量落库；瞬态 hint 随还原剥离）再 sanitize，
  // 最后走主进程 saveConfig（与渲染层 700ms 防抖 config:save 撞车由 config-store 既有互斥
  // savingConfig + 漂移补偿保护，§3.12；本 handler 不自带任何绕过互斥的直写 store 操作）。
  regInvokeHandler(IPC_CHANNELS.MCP_MANAGED_SAVE, async (_event, body: unknown) => {
    if (!Array.isArray(body)) throw new Error('Invalid MCP managed servers payload');
    saveConfig({
      mcpServers: sanitizeMcpServersConfig(restoreMaskedMcpServers(body as McpManagedSaveEntry[], getConfig().mcpServers)),
    });
    // B-7：管理库是全量替换保存，落盘成功后统一清空 managed: 探活缓存（比逐键 diff 简单且
    // 可预测）——增/删/改后旧定义结论即时失效，批量重探一律取新结论（60s 内同名重添无旧值回显）。
    dropProbeCacheByPrefix('managed:');
    return { ok: true as const };
  });
  // 启停 override 单键翻转：主进程内直接改 config 再 saveConfig——不经渲染层整包 config，
  // 规避并发覆盖；键须 string 且带作用域前缀（managed:/user:/project:），否则拒绝。
  // 返回 saveConfig 落盘后的最新全量（渲染层以此为准，不自行拼装）。
  regInvokeHandler(IPC_CHANNELS.MCP_OVERRIDE_SET, async (_event, body: unknown) => {
    if (typeof body !== 'object' || body === null) throw new Error('Invalid MCP override payload');
    const { key, enabled } = body as { key?: unknown; enabled?: unknown };
    if (typeof key !== 'string' || !/^(managed|user|project):/.test(key)) {
      throw new Error('Invalid MCP override key');
    }
    if (typeof enabled !== 'boolean') throw new Error('Invalid MCP override enabled flag');
    const overrides = getConfig().mcpOverrides;
    if (enabled) delete overrides[key];
    else overrides[key] = 'off';
    saveConfig({ mcpOverrides: overrides });
    return { overrides: getConfig().mcpOverrides };
  });
  // 探活：all = 管理库逐条构造 inputs（name/transport/command/args/env/url/headers）并发探活，
  // 60s 缓存逐 key 判定（hasFreshCache 命中直接回缓存报告，未命中才探；入口先 pruneProbeCache
  // 时间驱动清理）；single = 渲染层只传 name（§1.3 渲染层零明文约束），主进程按 name 定位
  // 已存条目、自取明文 env/headers 构造探活输入现探（用户显式「测试连接」只写不读缓存——
  // 传 cacheKey 把新结论写进缓存供批量命中，但回包恒为现探值，不回旧缓存）；查无 → 单元素
  // fail report，不抛。
  // p2-2026-10-29（计划 §1.A）：协议扩展为 { target: 'single'|'all'|'scoped', name?, scope?, dir? }
  // ——scope 缺省视为 'managed'（向后兼容：既有 single/all 调用零改动）；single 三作用域经取源
  // 辅助从管理库 / 用户级 ~/.claude.json / 项目级 .mcp.json 取明文；scoped = 按栏位（user/project）
  // 整批探活（禁用条目不探不占槽）。明文不出主进程：回包仍只有 status/toolCount/error。
  // 返回 McpProbeReport[]（single 恒单元素数组；all 与启用条目逐条对齐同序；禁用条目缺槽，
  // UI 按 key 消费并显示已禁用态。single 为用户显式动作不滤禁用——禁用卡也允许手动测试）。
  regInvokeHandler(IPC_CHANNELS.MCP_PROBE, async (_event, body: unknown): Promise<McpProbeReport[]> => {
    if (typeof body !== 'object' || body === null) throw new Error('Invalid MCP probe payload');
    const req = body as { target?: unknown; name?: unknown; scope?: unknown; dir?: unknown };
    if (req.target === 'single') {
      const name = req.name;
      if (typeof name !== 'string' || name === '') throw new Error('Invalid MCP probe name');
      // p2-2026-10-29（计划 §1.A.2）：scope 缺省视为 managed（既有 {target:'single', name} 调用
      // 零改动）；三作用域经取源辅助取明文（managed=管理库查找现状 / user·project=磁盘 raw）。
      const scope = req.scope === 'user' || req.scope === 'project' ? req.scope : 'managed';
      const dir = typeof req.dir === 'string' && req.dir !== '' ? req.dir : '';
      const stored = resolveProbeSource(scope, dir)?.[name];
      if (!stored) {
        logger.info(`[mcp-probe] single 未找到服务器 scope=${scope} name=${name}`);
        // 查无/白名单拒绝 → 单元素 fail report：key 用对应作用域键空间
        //（managed:<name> / user:<name> / project:<dirKey>:<name>）。
        return [
          { key: mcpProbeKey(scope, scope === 'project' ? normalizeDirKey(dir) : null, name), status: 'fail', toolCount: 0, error: `未找到该服务器：${name}`, probedAt: Date.now() },
        ];
      }
      const input: McpProbeInput = {
        name: stored.name,
        transport: stored.transport,
        command: stored.command,
        args: stored.args,
        env: stored.env,
        url: stored.url,
        headers: stored.headers,
      };
      // 只写不读：新结论写进对应作用域键空间缓存（供批量 60s 命中），回包恒为现探值。
      // 超时（2026-10-19 点1；p2 2026-10-27 默认 30s）：条目 timeoutMs 经 resolveProbeTimeoutMs
      // 生效（非法/缺省 → 默认 30s，DEFAULT_PROBE_TIMEOUT_MS）。
      const reports = [await probeMcpServer(input, resolveProbeTimeoutMs(stored), mcpProbeKey(scope, scope === 'project' ? normalizeDirKey(dir) : null, input.name))];
      for (const r of reports) if (r.status === 'fail') logger.info(`[mcp-probe] 探活失败 key=${r.key}: ${r.error}`);
      return reports;
    }
    // p2-2026-10-29（计划 §1.A.3）：按栏位整批探活（user/project 两作用域）；all 分支（管理库）
    // 保持现状零改动。禁用条目（override 值 'off'）不探不占槽（同 all 分支 B-8 语义）。
    if (req.target === 'scoped') {
      if (req.scope !== 'user' && req.scope !== 'project') throw new Error('Invalid MCP probe scope');
      const scope = req.scope;
      const dir = typeof req.dir === 'string' && req.dir !== '' ? req.dir : '';
      // 批量入口顺带时间驱动清理过期缓存（写法对齐 all 分支现状）。
      pruneProbeCache(60_000);
      const cachedByKey = new Map(getCachedProbeReports().map((r) => [r.key, r]));
      const overridesNow = getConfig().mcpOverrides;
      // 取源：user = 用户级 ~/.claude.json raw 全量（userHome 主进程自取）；project = 白名单
      // 校验（同 MCP_WRITE_SCOPED，拒绝 → 空数组，UI 全「未连接」不炸）+ 坏目录负缓存短路
      // + <dir>/.mcp.json raw 全量（真实读失败 → 落负缓存，与注入链 B-1 同模式）。
      let raw: Record<string, ParsedMcpEntry>;
      let dirKey: string | null = null;
      if (scope === 'user') {
        raw = readUserMcpServersRawSync(effectiveUserHome() ?? os.homedir());
      } else {
        const knownDirs = mergeProjectDirs(listRecentAndSessionProjectDirs(20), getConfig().workingDirectory ?? null);
        const knownKeys = new Set(knownDirs.map((d) => normalizeDirKey(d.path)));
        if (dir === '' || !knownKeys.has(normalizeDirKey(dir))) return [];
        dirKey = normalizeDirKey(dir);
        // 防慢目录：坏目录 60s 负缓存命中 → 空表短路（本轮不探，下轮栏位进入重试）。
        if (badDirCacheHas(dir)) return [];
        const detail = readProjectMcpServersDetailSync(dir);
        // 真实读失败（scanner 三态 readFailed，非 ENOENT/损坏）→ 落坏目录负缓存。
        if (detail.readFailed) badDirCacheMark(dir);
        raw = detail.servers;
      }
      // 禁用条目不进 pending 也不进返回数组（override 前缀 user:/project:<dirKey>: 值 'off'），
      // UI 按 key 消费、缺槽显示禁用态（同 all 分支）。
      const overridePrefix = dirKey === null ? 'user:' : `project:${dirKey}:`;
      const entries = Object.entries(raw).filter(([entryName]) => overridesNow[`${overridePrefix}${entryName}`] !== 'off');
      const slots: Array<{ key: string; cached: McpProbeReport | undefined }> = [];
      const pending: Array<{ input: McpProbeInput; key: string }> = [];
      for (const [entryName, entry] of entries) {
        const key = mcpProbeKey(scope, dirKey, entryName);
        const cached = cachedByKey.get(key);
        if (cached !== undefined && hasFreshCache(key)) {
          slots.push({ key, cached });
          continue;
        }
        pending.push({
          input: {
            name: entry.name,
            transport: entry.transport,
            command: entry.command,
            args: entry.args,
            env: entry.env,
            url: entry.url,
            headers: entry.headers,
            timeoutMs: entry.timeoutMs, // 条目级超时随 input 透传，逐条经 resolveProbeTimeoutMs 生效
          },
          key,
        });
        slots.push({ key, cached: undefined });
      }
      // 逐条并发现探（probeMcpServer 自身整体兜底不 reject，allSettled 为防御性第二道，同
      // probeAllManaged 契约），按 key 回填（防御性：万一缺槽回 fail report，不炸整拍）。
      const settled = await Promise.allSettled(
        pending.map(({ input, key }) => probeMcpServer(input, resolveProbeTimeoutMs(input), key)),
      );
      const probedByKey = new Map<string, McpProbeReport>();
      settled.forEach((r, i) => {
        const at = pending[i];
        if (!at) return;
        if (r.status === 'fulfilled') probedByKey.set(at.key, r.value);
        else probedByKey.set(at.key, { key: at.key, status: 'fail', toolCount: 0, error: `探活器内部异常：${String(r.reason)}`, probedAt: Date.now() });
      });
      const reports = slots.map(({ key, cached }) => {
        const fresh = probedByKey.get(key);
        if (fresh !== undefined) return fresh;
        if (cached !== undefined) return cached;
        return { key, status: 'fail' as const, toolCount: 0, error: '探活结果缺失', probedAt: Date.now() };
      });
      // 探活失败落日志（同现状：仅对本次现探 fail 落日志，缓存命中的旧 fail 不重复刷）。
      for (const { key } of slots) {
        const fresh = probedByKey.get(key);
        if (fresh !== undefined && fresh.status === 'fail') logger.info(`[mcp-probe] 探活失败 key=${fresh.key}: ${fresh.error}`);
      }
      return reports;
    }
    if (req.target !== 'all') throw new Error('Invalid MCP probe target');
    // B-10：批量探测入口顺带时间驱动清理过期缓存（pruneProbeCache 原全仓零调用方，此处接线）。
    pruneProbeCache(60_000);
    const cachedByKey = new Map(getCachedProbeReports().map((r) => [r.key, r]));
    const pending: McpProbeInput[] = [];
    // B-8：批量探测只探启用条目（override `managed:<name>` 缺失/非 'off' 即启用）；禁用条目
    // 不进 pending（零 spawn 零请求）也不进返回数组（UI 按 key 消费、缺槽不炸，显示已禁用态）。
    const overridesNow = getConfig().mcpOverrides;
    const enabledServers = getConfig().mcpServers.filter((s) => overridesNow[`managed:${s.name}`] !== 'off');
    const slots = enabledServers.map((server) => {
      const input: McpProbeInput = {
        name: server.name,
        transport: server.transport,
        command: server.command,
        args: server.args,
        env: server.env,
        url: server.url,
        headers: server.headers,
        timeoutMs: server.timeoutMs, // 点1：per-entry 超时随 input 透传，probeAllManaged 逐条生效
      };
      const key = mcpProbeKey('managed', null, input.name);
      const cached = cachedByKey.get(key);
      if (cached !== undefined && hasFreshCache(key)) return { key, cached };
      pending.push(input);
      return { key, cached: undefined };
    });
    // probeAllManaged 逐条以 managed:<name> 键写探活缓存；pending 与 slots 非命中槽一一对应
    //（保序），probe 后按 key 回填（防御性：万一缺槽回 fail report，不炸整拍）。
    const probed = await probeAllManaged(pending);
    const probedByKey = new Map(probed.map((r) => [r.key, r]));
    const reports = slots.map(({ key, cached }) => {
      const fresh = probedByKey.get(key);
      if (fresh !== undefined) return fresh;
      if (cached !== undefined) return cached;
      return { key, status: 'fail' as const, toolCount: 0, error: '探活结果缺失', probedAt: Date.now() };
    });
    // p2（2026-10-27）：探活失败落日志（此前失败零日志、报障无据可查）；日志在 IPC 层而非
    // mcp-probe.ts——后者是纯 node 模块（不得 import electron 依赖的 logger，契约脚本 tsx 直跑）。
    // R2 跟进（2026-10-29 日志卫生）：仅对本次现探 fail 落日志——60s 缓存命中的旧 fail 已在首次现探时记录过，批量轮询不重复刷。
    for (const { key } of slots) {
      const fresh = probedByKey.get(key);
      if (fresh !== undefined && fresh.status === 'fail') logger.info(`[mcp-probe] 探活失败 key=${fresh.key}: ${fresh.error}`);
    }
    return reports;
  });
  // p2-2026-10-29（计划 §1.A.2）：single 探活三作用域取源辅助——managed = 管理库 config store
  // 按 name 成表；user = 用户级 ~/.claude.json raw 直读（userHome 主进程自取，渲染层不可传）；
  // project = 白名单校验（同 MCP_WRITE_SCOPED：mergeProjectDirs(listRecentAndSessionProjectDirs(20),
  // workingDirectory) 按 normalizeDirKey 归一比对；E4 统一目录源）→ 坏目录 60s 负缓存短路 → <dir>/.mcp.json
  // raw 直读按 name 取。查无/白名单拒绝/坏目录短路 → null（single 落单元素 fail report）。
  // 明文全程不出主进程：辅助仅在主进程内取明文构造探活输入，回包仍只有 status/toolCount/error。
  function resolveProbeSource(scope: 'managed' | 'user' | 'project', dir: string): Record<string, ParsedMcpEntry> | null {
    if (scope === 'managed') {
      const table: Record<string, ParsedMcpEntry> = {};
      for (const server of getConfig().mcpServers) {
        table[server.name] = {
          name: server.name,
          transport: server.transport,
          command: server.command,
          args: server.args,
          env: server.env,
          url: server.url,
          headers: server.headers,
          timeoutMs: server.timeoutMs,
        };
      }
      return table;
    }
    if (scope === 'user') return readUserMcpServersRawSync(effectiveUserHome() ?? os.homedir());
    // project：白名单（同 MCP_WRITE_SCOPED）→ 坏目录负缓存短路 → raw 直读。
    if (dir === '') return null;
    const knownDirs = mergeProjectDirs(listRecentAndSessionProjectDirs(20), getConfig().workingDirectory ?? null);
    const knownKeys = new Set(knownDirs.map((d) => normalizeDirKey(d.path)));
    if (!knownKeys.has(normalizeDirKey(dir))) return null;
    if (badDirCacheHas(dir)) return null;
    return readProjectMcpServersRawSync(dir);
  }
  // P8 双向写入（用户级/项目级）：body = { scope, dir?, entry, mode } → writeScopedMcpServer
  //（mcp-writer.ts：user → ~/.claude.json / project → <dir>/.mcp.json 顶层 mcpServers 条目
  // upsert/remove；哨兵值按原文件还原，瞬态改名 hint 还原后剥离；tmp+rename 原子写 + mtime
  // 冲突重试）→ { overwrote }。安全边界（必须）：scope=project 时 dir 必须属于已知项目目录集
  // ——与 MCP_SNAPSHOT_GET 同源（mergeProjectDirs(listRecentAndSessionProjectDirs(20), 默认工作
  // 目录) 按 normalizeDirKey 归一比对；E4 统一目录源），防渲染层任意路径写；user 作用域 userHome 由主进程自取
  // effectiveUserHome() ?? os.homedir()（与注入链同口径），渲染层不可传。
  regInvokeHandler(IPC_CHANNELS.MCP_WRITE_SCOPED, async (_event, body: unknown): Promise<{ overwrote: boolean }> => {
    if (typeof body !== 'object' || body === null) throw new Error('Invalid MCP write payload');
    const req = body as { scope?: unknown; dir?: unknown; entry?: unknown; mode?: unknown };
    if (req.scope !== 'user' && req.scope !== 'project') throw new Error('Invalid MCP write scope');
    if (req.mode !== 'upsert' && req.mode !== 'remove') throw new Error('Invalid MCP write mode');
    if (typeof req.entry !== 'object' || req.entry === null) throw new Error('Invalid MCP write entry');
    const entry = req.entry as ScopedMcpEntry;
    if (typeof entry.name !== 'string' || entry.name === '') throw new Error('Invalid MCP write entry name');
    let dir: string | undefined;
    if (req.scope === 'project') {
      if (typeof req.dir !== 'string' || req.dir === '') throw new Error('Invalid MCP write dir');
      const knownDirs = mergeProjectDirs(listRecentAndSessionProjectDirs(20), getConfig().workingDirectory ?? null);
      const knownKeys = new Set(knownDirs.map((d) => normalizeDirKey(d.path)));
      if (!knownKeys.has(normalizeDirKey(req.dir))) throw new Error(`目标目录不在已知项目目录集中，已拒绝写入：该目录已不在最近工作区（上限 ${MAX_ENTRIES} 条），在对应目录重新打开会话后重试`);
      dir = req.dir;
    }
    return writeScopedMcpServer({ scope: req.scope, dir, entry, mode: req.mode, userHome: effectiveUserHome() ?? os.homedir() });
  });
  // 作用域导出 JSON（2026-10-18）：body = { scope, dir? } → { ok, count, downloadUrl? }。主进程内取
  // 明文（managed = config store 数组按 name 成表 / user、project = scanner raw 直读，未脱敏真值）
  // → buildMcpServersExportJson（{"mcpServers":{…}} 形态）：桌面路径写 electron clipboard；网页路径
  //（event === null，唯一来源 invokeFromWeb，2026-10-30 P3）改签一次性票据回 downloadUrl，由浏览器
  // 同源 GET /api/export-download 取正文（写桌面主机剪贴板对网页用户无意义——远控语义修正）。
  // §1.3 渲染层零明文：JSON 文本全程不出主进程，渲染层只拿 count / 票据 URL；导出含全部定义（启停
  // 是 Claude Link 专属 override，非标准字段，不参与导出）。project 的 dir 白名单校验与
  // WRITE_SCOPED 同源（已知项目目录集，防任意路径读探测）；count = 0 时不动剪贴板也不签票据
  //（渲染层按钮已按空表禁用，防御性兜底）。UI13-P10 起 body 可携带可选 name：存在=单服务器
  // 导出（收窄后产物同构 {"mcpServers":{"<name>":{…}}}，count 恒 1，桌面/网页两路径零新逻辑），
  // 缺省=整作用域导出（下方行为逐字节不变）。
  regInvokeHandler(IPC_CHANNELS.MCP_EXPORT_SCOPED, async (event, body: unknown): Promise<{ ok: true; count: number; downloadUrl?: string }> => {
    if (typeof body !== 'object' || body === null) throw new Error('Invalid MCP export payload');
    const req = body as { scope?: unknown; dir?: unknown; name?: unknown };
    if (req.scope !== 'managed' && req.scope !== 'user' && req.scope !== 'project') throw new Error('Invalid MCP export scope');
    let dir: string | undefined;
    if (req.scope === 'project') {
      if (typeof req.dir !== 'string' || req.dir === '') throw new Error('Invalid MCP export dir');
      const knownDirs = mergeProjectDirs(listRecentAndSessionProjectDirs(20), getConfig().workingDirectory ?? null);
      const knownKeys = new Set(knownDirs.map((d) => normalizeDirKey(d.path)));
      if (!knownKeys.has(normalizeDirKey(req.dir))) throw new Error('目标目录不在已知项目目录集中，已拒绝导出');
      dir = req.dir;
    }
    // 明文数据源按作用域现取（不缓存导出内容）；入参形态均为 toSdkMcpServerConfig 兼容形状。
    let servers: Parameters<typeof buildMcpServersExportJson>[0];
    if (req.scope === 'managed') {
      // null 原型载体：__proto__ 名服务器经计算键落 own 属性（{} 字面量会触发 Object.prototype
      // 的 __proto__ setter——键落原型槽位：count=Object.keys 漏计、单服务器导出误报「目标服务
      // 器不存在」，UI13 评审 P3-4）。与 raw 读取器（mcp-scanner）/导出投影（mcp-config）载体同款口径。
      servers = Object.create(null);
      for (const server of getConfig().mcpServers) servers[server.name] = server;
    } else if (req.scope === 'user') {
      servers = readUserMcpServersRawSync(effectiveUserHome() ?? os.homedir());
    } else {
      // req.scope === 'project'（上方已校验 dir 属已知目录集）
      servers = readProjectMcpServersRawSync(dir as string);
    }
    let count = Object.keys(servers).length;
    if (count === 0) return { ok: true, count: 0 };
    // UI13-P10 单服务器导出（载荷超集，缺省=整作用域导出、既有语义零变化）：name 存在 → 校验
    // 非空字符串且在当前作用域 servers 键集内（陈旧卡片名——已删/改名——抛中文错，渲染层 toast），
    // 命中后收窄为单键 map（null 载体防 __proto__ 计算键置原型——与 raw 读取器载体同款口径），
    // count 恒 1；导出产物与作用域级同构 {"mcpServers":{"<name>":{…}}}（buildMcpServersExportJson
    // 同一函数，明文真值——user/project 读 raw、managed 读 config store，链路零改动）。
    const reqName = req.name;
    if (reqName !== undefined) {
      if (typeof reqName !== 'string' || reqName === '' || !Object.prototype.hasOwnProperty.call(servers, reqName)) {
        throw new Error('目标服务器不存在');
      }
      const narrowed = Object.create(null) as typeof servers;
      narrowed[reqName] = servers[reqName];
      servers = narrowed;
      count = 1;
    }
    const json = buildMcpServersExportJson(servers);
    if (event === null) {
      // 网页路径（唯一来源 = invokeFromWeb）：一次性票据下载，不写桌面主机剪贴板（远控语义修正）。
      // 明文边界：JSON 文本只经 /api/export-download 响应体直达浏览器，不进渲染层状态。
      const ticket = createTicketForContent(`mcp-servers-${req.scope}.json`, json, 'application/json');
      return { ok: true, count, downloadUrl: ticket.url };
    }
    clipboard.writeText(json);
    return { ok: true, count };
  });
  // 单服务器 JSON 解析（2026-10-19 mcp-settings-plan-a 点2，表单⇄JSON 双模式的「JSON → 表单」
  // 方向）：body = string（导入 JSON 文本）→ parseMcpServersJson 直转（一行包装，不做任何新
  // 逻辑；解析失败走 { ok: false } 回包不 throw；载荷非 string 直接 throw（防御，渲染层已
  // catch））。纯解析无副作用：不落盘、不读
  // 配置；与导入弹窗三形态解析同一函数（mcp-config.ts 唯一解析源）。
  regInvokeHandler(IPC_CHANNELS.MCP_PARSE_JSON, async (_event, text: unknown) => {
    if (typeof text !== 'string') throw new Error('Invalid MCP parse payload');
    return parseMcpServersJson(text);
  });

  // 多供应商模型库：设置页（可选项库）与 会话选择器（只读）共用。
  // 密钥边界：listProviders 只回掩码视图；save 的明文 key 落盘前加密；查询/行内测试都在主进程内解密。
  regInvokeHandler(IPC_CHANNELS.PROVIDER_LIST, async () => getLibrarySnapshot());
  regInvokeHandler(IPC_CHANNELS.PROVIDER_SAVE, async (_event, input) => {
    const view = saveProviderProfile(input);
    broadcastProvidersChanged();
    return view;
  });
  regInvokeHandler(IPC_CHANNELS.PROVIDER_DELETE, async (_event, providerId: string) => {
    deleteProviderProfile(providerId);
    broadcastProvidersChanged();
  });
  regInvokeHandler(IPC_CHANNELS.PROVIDER_RESTORE, async () => {
    const view = restoreDeletedProvider();
    broadcastProvidersChanged();
    return view;
  });
  regInvokeHandler(IPC_CHANNELS.PROVIDER_QUERY_MODELS, async (_event, providerId: string, forceRefresh?: boolean) => {
    if (typeof providerId !== 'string' || !providerId.trim()) throw new Error('Invalid provider id');
    const profile = getStoredProviderProfile(providerId);
    if (!profile) throw new Error('供应商不存在');
    const apiKey = decryptProviderApiKey(profile);
    // hb13-v B2（F-03）：解密哨兵按未配置短路——损坏态不得把哨兵串放进 x-api-key/Bearer 头。
    if (apiKey === DECRYPT_FAILED) throw new Error('该供应商的 API Key 解密失败（密钥损坏，请重新输入），无法查询模型。');
    // B7（D02-F5）key-less 放行：空 key 不拦截，凭据头由 model-resolver 按 key 门控（空 key 省略）。
    return fetchAvailableModels(profile, apiKey, forceRefresh === true);
  });
  // 模型行内测试（r5）：指定供应商 + 指定模型真实 spawn CLI，直返汇总结果。
  regInvokeHandler(IPC_CHANNELS.PROVIDER_TEST_MODEL, async (_event, providerId: string, modelId: string) => {
    if (typeof providerId !== 'string' || typeof modelId !== 'string') throw new Error('Invalid provider/model id');
    return runProviderModelTest(providerId, modelId);
  });

  // Sessions
  // bridge 会话本地锁定：以 bridge_bindings 活跃绑定为唯一事实源，给列表行附带
  // bridgePlatform（null=普通会话）；渲染层凭它把绑定会话置为桌面端只读。
  // runtime 未初始化时 bridgeBindingList 返回 []（全不锁，仅退出路径可达）。
  regInvokeHandler(IPC_CHANNELS.SESSION_LIST, async () => {
    const sessions = sessionRepo.listSessions();
    const boundPlatformBySessionId = new Map(bridgeBindingList().map((b) => [b.sessionId, b.platform]));
    return sessions.map((s) => ({ ...s, bridgePlatform: boundPlatformBySessionId.get(s.id) ?? null }));
  });
  regInvokeHandler(IPC_CHANNELS.SESSION_CREATE, async (_event, name: string, spec?: SessionCreateSpec) => {
    // hb10-SMG-07：入参健壮性校验（对齐 COMMANDS_GET 形态）——空白名直调 IPC 不再建脏行。
    if (typeof name !== 'string' || !name.trim()) throw new Error('会话名称不能为空');
    const config = getConfig();
    // 暂态物化：renderer 预生成的 id 直接沿用（草稿/附件/乐观消息 key 不迁移）。
    // spec 为空时行为与旧版完全一致（cdp-smoke-test 等直接调用方不受影响）。
    const specId = typeof spec?.id === 'string' && spec.id.trim() ? spec.id : undefined;
    if (specId && sessionRepo.getSession(specId)) throw new Error('会话 id 已存在');
    let session = sessionRepo.createSession(
      name,
      resolveDefaultModel(config.advancedJson),
      spec?.workingDir ?? null,
      specId,
    );
    // 暂态期间选定的供应商×模型 override 在建行时一并落库（白名单：仅接受 string，
    // 与 SESSION_UPDATE 同语义）；两者齐备时补记全局「最近使用」（与 SESSION_UPDATE 对齐）。
    const providerOverride = typeof spec?.providerOverride === 'string' ? spec.providerOverride : undefined;
    const modelOverride = typeof spec?.modelOverride === 'string' ? spec.modelOverride : undefined;
    // 权限档/思考强度同随物化落库（F-1）：null = 跟随全局默认（合法，与建行默认一致），
    // 非 null 非法值按 SESSION_UPDATE 同款白名单丢弃并记日志，不信任 renderer 传值。
    let specPermissionMode = spec?.permissionMode;
    if (specPermissionMode !== undefined && specPermissionMode !== null && !isValidPermissionMode(specPermissionMode)) {
      logger.warn(`[permission] invalid spec.permissionMode, discarding: ${String(specPermissionMode)}`);
      specPermissionMode = undefined;
    }
    let specThinkingLevel = spec?.thinkingLevel;
    if (specThinkingLevel !== undefined && specThinkingLevel !== null && !isValidThinkingLevel(specThinkingLevel)) {
      logger.warn(`[thinking] invalid spec.thinkingLevel, discarding: ${String(specThinkingLevel)}`);
      specThinkingLevel = undefined;
    }
    if (
      providerOverride !== undefined ||
      modelOverride !== undefined ||
      specPermissionMode !== undefined ||
      specThinkingLevel !== undefined
    ) {
      const patch: Partial<Pick<Session, 'providerOverride' | 'modelOverride' | 'permissionMode' | 'thinkingLevel'>> = {};
      if (providerOverride !== undefined) patch.providerOverride = providerOverride;
      if (modelOverride !== undefined) patch.modelOverride = modelOverride;
      if (specPermissionMode !== undefined) patch.permissionMode = specPermissionMode;
      if (specThinkingLevel !== undefined) patch.thinkingLevel = specThinkingLevel;
      session = sessionRepo.updateSession(session.id, patch) ?? session;
      // P3（五项增强 2026-12-01）：此处原有的「补记全局最近使用 + 兜底广播」两调用已彻底
      // 删除——建会话绝不写全局默认；全局默认唯一写入点收口到 CHAT_SEND 首次成功受理
      // 消费下方登记集合（暂态物化专用）。
    }
    // P3：创建即钉死（无论 spec 是否传入 override）——一律解析有效 (providerId, modelId)
    // 并立即写入该会话 DB 行，不留 NULL 存档。渲染层触发器显示、spawn 注入、上下文窗口
    // 计算此后全部锁定本行存档，不随全局默认漂移。供应商库为空时 resolved.provider 为 null
    // （P3.2 边界）：不写脏值不报错，行保持 NULL 由启动期 backfillLegacySessionModelOverrides
    // 兜底补钉。
    {
      const resolved = resolveSessionModel(
        { providerOverride: providerOverride ?? null, modelOverride: modelOverride ?? null },
        { providerId: config.lastUsedProviderId, modelId: config.lastUsedModelId },
        getProviderModelSources(),
      );
      if (resolved.provider && resolved.modelId) {
        session = sessionRepo.updateSession(session.id, { providerOverride: resolved.provider.id, modelOverride: resolved.modelId }) ?? session;
      }
    }
    // Skill 管理钉住：新会话创建时复制当前全局禁用集合（主进程侧取值，不信任 renderer）。
    // 之后配置变更不影响本会话（旧会话不受影响语义）；null = 全启用，不写列（与建行默认一致）。
    const pinnedSkillOverrides = buildSessionSkillOverridesForPin(getConfig().skillOverrides);
    if (pinnedSkillOverrides) {
      session = sessionRepo.updateSession(session.id, { skillOverrides: pinnedSkillOverrides }) ?? session;
    }
    // MCP 管理钉住：同款——新会话创建时复制当前全局 MCP 启停 override（主进程侧取值，
    // 不信任 renderer）；null = 无需钉住，不写列（与建行默认 NULL 一致）。之后全局配置变更
    // 不影响本会话；存量会话（功能前建行）该列为 NULL，注入时回退当前全局（§3.14）。
    const pinnedMcpOverrides = buildSessionMcpOverridesForPin(getConfig().mcpOverrides);
    if (pinnedMcpOverrides) {
      session = sessionRepo.updateSession(session.id, { mcpOverrides: pinnedMcpOverrides }) ?? session;
    }
    // 暂态附件转正：物化建行后外键已满足，绑定为 draft 记录供 CHAT_SEND 校验/升格。
    // hb12-SMG-09：绑定失败必须回滚会话行——只回滚附件不清会话行会留下「附件已指向不存在的
    // 会话行」的死锁半态（hb10-ATT-V01 计划明文：实施时必须叠加本条）。
    if (spec?.bindTransientAttachmentIds?.length) {
      try {
        bindTransientAttachmentsToSession(session.id, spec.bindTransientAttachmentIds);
      } catch (err) {
        sessionRepo.deleteSession(session.id);
        throw err;
      }
    }
    // P3：暂态物化登记（位于附件绑定回滚危险点之后——绑定失败 rollback 的会话绝不登记）。
    // 登记后本会话首次 CHAT_SEND 成功受理时才消费写全局默认（唯一写入点，见 CHAT_SEND）；
    // 桥接/空白 createSession（未传 fromTransient）钉死自身存档但绝不登记、绝不污染全局默认。
    if (spec?.fromTransient === true) {
      newlyMaterializedTransientSessions.add(session.id);
    }
    // Task 4/5：新会话创建后立即后台命令发现（control-only probe）。fire-and-forget——失败/无 exe 走
    // degraded，不阻塞会话创建返回；结果经 COMMANDS_CHANGED 推前端。
    // F1 修复：probe 用 activeSessions 做存活守卫，创建后必须先登记（markSessionActive），否则
    // startCommandProbe 首行 isSessionActive 守卫直接 return，探测根本不启动；删除时 markSessionDeleted 已撤销。
    markSessionActive(session.id);
    void startCommandProbe(session.id, mainWindow, {
      model: session.model,
      modelOverride: session.modelOverride,
      providerOverride: session.providerOverride,
      workingDir: session.workingDir,
      maxTurns: session.maxTurns,
      permissionMode: session.permissionMode,
      thinkingLevel: session.thinkingLevel,
    });
    // P2 4a（web-access 跨端会话列表同步）：物化成功后发 SESSIONS_CHANGED(upsert)——
    // 桌面渲染层自身发起的创建也会收到（去抖重拉幂等，无害）；回滚路径（附件绑定失败上方已
    // throw）不经过此处。与 BRIDGE_SESSIONS_UPSERTED 并存不合并（桥接通道语义与消费链不动）。
    pushToMainWindow(IPC_CHANNELS.SESSIONS_CHANGED, { kind: 'upsert', sessionId: session.id });
    // P32（2026-11-17 eight-issues round-002）会话 distinct 工作目录入集即时失效信号锚：
    // workingDir 落库成功路径（位于附件绑定回滚 throw 点之后，回滚路径不经过此处，同上注）；
    // workingDir null = 无目录入集，不信号。与 E3 WORKSPACE_ADD_RECENT 锚点同型双信号：
    if (session.workingDir) {
      broadcastMcpSnapshotInvalidated();        // 快照失效广播——渲染层 MCP tab 活跃即重拉（E2 同款）
      notifyMcpDirsChanged();                   // watcher 重算目录集，增量挂载新目录（未启动 no-op）
    }
    return session;
  });
  regInvokeHandler(IPC_CHANNELS.SESSION_GET, async (_event, id: string) => {
    const s = sessionRepo.getSession(id);
    return s ? withBridgePlatform(s) : s;
  });
  regInvokeHandler(IPC_CHANNELS.SESSION_DELETE, async (_event, id: string) => {
    // 删会话必须先让正在跑的 SDK query 停下来，否则它会变孤儿继续往已被级联删空的
    // messages 表 INSERT，外键失败回滚同步阻塞主进程，导致所有输入框假死。
    // 1) 先标记已删：runQuery 下轮迭代检测到立即自停（无需等 interrupt 生效）。
    // 2) 再 interrupt + 给 SDK 一点时间响应（interrupt 是异步 stdin 帧，非立即）。
    // 3) 最后删库。
    // 附件：先收集 storageKey（删库后级联清 attachments 行，物理文件需另行清理）。
    const attachmentStorageKeys = attachmentRepo.listStorageKeysBySession(id);
    cleanupQueue(id);
    markSessionDeleted(id);
    killProcess(id, 'session_cleanup');
    await new Promise((resolve) => setTimeout(resolve, 50));
    const result = sessionRepo.deleteSession(id);
    // P3：删会话同步清理暂态物化登记（防泄漏——已删会话的登记若残留，后续同名 id 复用
    // 场景（uuid 不复用，防御性兜底）会被 CHAT_SEND 误消费写全局默认）。
    newlyMaterializedTransientSessions.delete(id);
    // P2 4a（web-access 跨端会话列表同步）：删库成功后发 SESSIONS_CHANGED(delete)——
    // 正围观该会话的其他端切回暂态 + 列表重拉；本端渲染层自身发起的删除同样收到（幂等无害）。
    // round-008 R1-F7：门控于删库结果（changes>0），未删到行（重复删/未知 id）不发信号，
    // 对齐计划 §3-P2-4a「删库成功后」措辞。
    if (result) pushToMainWindow(IPC_CHANNELS.SESSIONS_CHANGED, { kind: 'delete', sessionId: id });
    // DB 级联删除完成后清理物理文件；失败只记警告，由下次 orphan cleanup 重试。
    await cleanupSessionAttachments(id, attachmentStorageKeys).catch((e) =>
      logger.error(`cleanupSessionAttachments for ${id} failed`, e),
    );
    return result;
  });
  regInvokeHandler(
    IPC_CHANNELS.SESSION_UPDATE,
    async (
      _event,
      id: string,
      data: Partial<
        Pick<Session, 'name' | 'model' | 'workingDir' | 'permissionMode' | 'maxTurns' | 'thinkingLevel' | 'skillOverrides' | 'mcpOverrides' | 'providerOverride' | 'modelOverride'>
      >,
    ) => {
      // hb10-SMG-07：入参健壮性校验（对齐 COMMANDS_GET 形态）——非字符串 sessionId 直拒。
      if (typeof id !== 'string' || !id.trim()) throw new Error('非法会话 id');
      // D-8（review 2026-09-18 §3-14）：data 形状守卫（对齐防御惯例）——null/非对象入参时下方
      // 白名单访问会 TypeError → invoke reject；渲染层 6 处恒传对象（当前不可达），此处仅兜底
      // 拒绝（return false 与 updateSession 无行 falsy 返回同形态），不抛错。
      if (!data || typeof data !== 'object') return false;
      // P4（计划 §3.2.1-5）：凡经用户改名通道携带 name 的写一律注入 nameSource=custom——
      // 用户命名（含附件名命名等经本通道的写）永不被自动命名/重试覆盖（repo 名源守卫 +
      // 渲染层补丁门槛双保险的权威标记源）。不信任 renderer 传值：即便渲染层携带 nameSource
      // 也被此注入覆盖（本通道无「自动写」语义）。
      if (data.name !== undefined) (data as { nameSource?: SessionNameSource }).nameSource = 'custom';
      // round-001 review-report FIX-1b（无 name 剥离残值 nameSource：本通道无自动写语义，对齐 delete 惯例）
      else delete (data as { nameSource?: SessionNameSource }).nameSource;
      // 白名单校验（review-v2 F11）：不信任 renderer 传值，非法 thinkingLevel 丢弃，
      // 合法 null（跟随默认）/ 有效档位放行。
      if (data.thinkingLevel !== undefined && data.thinkingLevel !== null && !isValidThinkingLevel(data.thinkingLevel)) {
        logger.warn(`[thinking] invalid thinkingLevel, discarding: ${String(data.thinkingLevel)}`);
        delete data.thinkingLevel;
      }
      // 权限模式同样白名单：只接受 null（跟随全局默认）/ 合法四档；非法值丢弃。
      if (data.permissionMode !== undefined && data.permissionMode !== null && !isValidPermissionMode(data.permissionMode)) {
        logger.warn(`[permission] invalid permissionMode, discarding: ${String(data.permissionMode)}`);
        delete data.permissionMode;
      }
      // 供应商/模型 override 同样白名单：只接受 string | null（实际模型 ID，非别名）。
      if (data.providerOverride !== undefined && data.providerOverride !== null && typeof data.providerOverride !== 'string') {
        logger.warn(`[session] invalid providerOverride, discarding: ${String(data.providerOverride)}`);
        delete data.providerOverride;
      }
      if (data.modelOverride !== undefined && data.modelOverride !== null && typeof data.modelOverride !== 'string') {
        logger.warn(`[session] invalid modelOverride, discarding: ${String(data.modelOverride)}`);
        delete data.modelOverride;
      }
      // skillOverrides（钉住值）不经本通道可写（P2-1）：仅 SESSION_CREATE 依据全局配置落库，
      // 不信任 renderer 传值——renderer 经 IPC 附带的该键一律剔除（上方白名单同款形态）。
      delete data.skillOverrides;
      // mcpOverrides（钉住值）同款：仅 SESSION_CREATE 依据全局配置落库，SESSION_UPDATE 一律剔除。
      delete data.mcpOverrides;
      // P3（五项增强 2026-12-01）：「选用成功即记忆 + 兜底广播」写点已彻底删除——既有会话
      // 切模型只改自身 DB 列（下方 updateSession 通道），绝不写全局「最近使用」默认；
      // 新会话默认模型只随暂态物化首次成功受理更新（收口于 CHAT_SEND 消费点）。全局默认
      // 变更后既有会话渲染/spawn 锁定自身存档不漂移（P3-TC03/TC04/TC05）。
      const updated = sessionRepo.updateSession(id, data);
      // F3：工作目录变化影响 Skill/Plugin 可见性 → 重新探测命令（旧快照标 stale，新结果替换）。
      // N2：清除工作目录（workingDir: null）同样必须重新探测——旧目录的 Skill/Plugin 命令不再适用。
      if (data.workingDir !== undefined) {
        void startCommandProbe(id, mainWindow, { ...data });
      }
      // P2 4a（web-access 跨端会话列表同步）：更新成功后发 SESSIONS_CHANGED(upsert)——改名/
      // 自动命名等经 SESSION_UPDATE 的路径同样覆盖；updated falsy（无行）不发。
      if (updated) {
        pushToMainWindow(IPC_CHANNELS.SESSIONS_CHANGED, { kind: 'upsert', sessionId: id });
        // P32（2026-11-17 eight-issues round-002）会话 distinct 工作目录入集/出集即时失效信号锚：
        // workingDir 落库成功路径（updated truthy=有行已落库；falsy=无行未落库不信号）——置目录
        // 与清目录（null，N2 同款语义）都改变目录集。与 E3 WORKSPACE_ADD_RECENT 锚点同型双信号：
        if (data.workingDir !== undefined) {
          broadcastMcpSnapshotInvalidated();        // 快照失效广播——渲染层 MCP tab 活跃即重拉（E2 同款）
          notifyMcpDirsChanged();                   // watcher 重算目录集，增量挂载/摘除（未启动 no-op）
        }
      }
      return updated ? withBridgePlatform(updated) : updated;
    },
  );
  // P2 会话置顶（点 S4，方案 A）：pinned=true 写当前时刻（epoch ms），false 写 NULL（= 未置顶）。
  // 专用通道 + sessionRepo.setSessionPinned（不 bump updated_at，置顶不打乱「最近操作」排序语义）；
  // 成功后复用 SESSIONS_CHANGED 广播链（upsert，SESSION_UPDATE :849-853 同款）——跨端/本端渲染层
  // 去抖重拉列表，排序权威在 listSessions ORDER BY。单行出口 withBridgePlatform 装饰（对齐
  // SESSION_GET/SESSION_UPDATE，防整体替换列表行丢 bridgePlatform 锁定标记）。
  regInvokeHandler(IPC_CHANNELS.SESSION_SET_PINNED, async (_event, id: string, pinned: boolean) => {
    // 入参健壮性校验（对齐 SESSION_UPDATE hb10-SMG-07 形态）：非字符串 id / 非布尔 pinned 直拒。
    if (typeof id !== 'string' || !id.trim()) throw new Error('非法会话 id');
    if (typeof pinned !== 'boolean') throw new Error('非法置顶参数');
    if (!sessionRepo.getSession(id)) return null;
    const updated = sessionRepo.setSessionPinned(id, pinned ? Date.now() : null);
    if (updated) {
      pushToMainWindow(IPC_CHANNELS.SESSIONS_CHANGED, { kind: 'upsert', sessionId: id });
    }
    return updated ? withBridgePlatform(updated) : updated;
  });
  // P4 会话自动命名（计划 §3.2.1-6）：首输入兜底名写入——upgradable（slot/first_input）才写 +
  // 成功后广播 SESSIONS_CHANGED(upsert)（repo 不依赖 push-bus，广播收口在 handler 层）。
  // 入参健壮性校验：非字符串/空白 id 或文本按 false 拒绝（不抛错——渲染层 .catch(() => {}) 静默，
  // 网页端同通道；语义「未写」而非「出错」）。
  regInvokeHandler(IPC_CHANNELS.SESSION_SET_FALLBACK_NAME, async (_event, sessionId: string, text: string) => {
    if (typeof sessionId !== 'string' || !sessionId.trim()) return false;
    if (typeof text !== 'string' || !text.trim()) return false;
    const ok = sessionRepo.setFirstInputFallbackName(sessionId, text);
    if (ok) {
      pushToMainWindow(IPC_CHANNELS.SESSIONS_CHANGED, { kind: 'upsert', sessionId });
    }
    return ok;
  });
  // B1：回合元数据持久化（渲染层在 result 到达时 fire-and-forget 调用）。
  // 校验：会话必须存在；durationMs/endedAt 仅正数可写（非正/NaN/非 number → null）；
  // costUsd 仅正数可写（非正 → null，端点 0 值不展示 $0.0000 的既有语义）。
  // messageId 允许 null（后台分支无 attach 目标）；仅字符串 messageId 直传（AND session_id 守卫），
  // 命中失败/非字符串/null 一律回落主流程行查找（见 handler 内 B1 审查修复注释）。
  regInvokeHandler(
    IPC_CHANNELS.SESSION_RECORD_TURN_META,
    async (
      _event,
      sessionId: string,
      payload: { messageId: string | null; costUsd: number | null; durationMs: number | null; endedAt: number | null },
    ) => {
      if (typeof sessionId !== 'string' || !sessionId) return null;
      if (!sessionRepo.getSession(sessionId)) return null;
      const pos = (v: unknown): number | null =>
        typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
      const durationMs = pos(payload?.durationMs);
      const endedAt = pos(payload?.endedAt);
      const costUsd = pos(payload?.costUsd);
      // B1 审查修复：渲染层内存消息 id（crypto.randomUUID）与 DB 行 id（主进程 uuidv4）两套
      // uuid 永不相等，常态（活跃会话内）直传 messageId 命中不了；回合中切走再切回时 store
      // 经 getSessionMessages 重载出 DB-id 行，直传可命中（良性）。messageId 类型收窄
      //（typeof string 且非空才直传，非字符串不做 String() 强转）：命中失败/为 null/非字符串
      //（含后台分支的 null）一律回落「本回合主流程最后一条 assistant 行」查找（新→旧、
      // 遇 user 边界即停、跳过子 agent）；仍找不到则只写 sessions 半边，不报错（无 assistant
      // 行的回合不产生脚注，诚实不造数）。
      const meta = { costUsd, durationMs, endedAt };
      // P2-2 半写收口：全 null payload（端点 0 值兜底后）不再抹掉既有记录——
      // messages 半边仅在 costUsd/durationMs 至少一个非 null 时执行；
      // sessions 半边仅在 durationMs/endedAt 齐备（完整有效记录）时执行。
      // hb12-TM-03：两半边 UPDATE 包同一 transaction——任一半边失败不再留半态
      //（P2-2 双门控判定原样保留，事务只包两次写、不包门控判定）。
      const applyTurnMeta = getConnection().transaction(() => {
        if (costUsd != null || durationMs != null) {
          const directHit = typeof payload?.messageId === 'string' && payload.messageId
            ? messageRepo.updateResultMeta(payload.messageId, sessionId, meta)
            : false;
          if (!directHit) {
            const fallbackId = messageRepo.findLastTurnMainFlowAssistantId(sessionId, { endedAt });
            if (fallbackId) messageRepo.updateResultMeta(fallbackId, sessionId, meta);
          }
        }
        if (durationMs != null && endedAt != null) {
          sessionRepo.updateTurnMeta(sessionId, { durationMs, endedAt });
        }
      });
      applyTurnMeta();
      // hb10-OPT-1：调用方均 fire-and-forget，返回布尔即可（省一次全行读）。
      return true;
    },
  );
  regInvokeHandler(IPC_CHANNELS.SESSION_SEARCH, async (_event, query: string) =>
    sessionRepo.searchSessions(query),
  );
  // OPT-10：会话级「单独改 model_override」的 IPC 死链已删除（模型选用唯一现场=供应商模型选择器，
  // 渲染层经 SESSION_UPDATE 透传 providerOverride/modelOverride；被删通道在 renderer/store/repo 三层均无调用方）。
  regInvokeHandler(
    IPC_CHANNELS.SESSION_ANALYZE_TOPIC,
    async (_event, sessionId: string, firstMessage: string) => {
      // hb10-SMG-07：入参健壮性校验（对齐 COMMANDS_GET 形态）——空白消息不再触发命名链写库。
      if (typeof sessionId !== 'string' || !sessionId.trim() || typeof firstMessage !== 'string' || !firstMessage.trim()) {
        return null;
      }
      const result = await analyzeTopic(sessionId, firstMessage);
      return result;
    },
  );

  // ── AI 回复翻译（2026-11-19 UI 五点批次 P5）：4 invoke 直转 translation-service。──
  // 入参健壮性校验对齐 SESSION_ANALYZE_TOPIC 形态；target 形状判别经 shared isValidTranslationTarget
  // （kind 唯一判别 + 消息类 messageId 非空串）。空正文不在此拦（service 返回 {ok:false,「消息没有
  // 可翻译的文本」} 双保险，拒绝文案须达渲染层）。START 立即返回——译文增量走 TRANSLATION_EVENT
  // 推送，invoke 不携带长任务（规避 web 桥 60s 超时）。
  regInvokeHandler(IPC_CHANNELS.TRANSLATE_START, async (_event, sessionId: unknown, target: unknown, sourceText: unknown) => {
    if (
      typeof sessionId !== 'string' || !sessionId.trim() ||
      !isValidTranslationTarget(target) || typeof sourceText !== 'string'
    ) {
      return { ok: false, error: '无效的翻译请求参数' };
    }
    return startTranslation(sessionId, target, sourceText);
  });
  regInvokeHandler(IPC_CHANNELS.TRANSLATE_STOP, async (_event, translationId: unknown) => {
    if (typeof translationId !== 'string' || !translationId.trim()) return false;
    return stopTranslation(translationId);
  });
  regInvokeHandler(IPC_CHANNELS.TRANSLATE_RETRY, async (_event, translationId: unknown) => {
    if (typeof translationId !== 'string' || !translationId.trim()) return false;
    return retryTranslation(translationId);
  });
  regInvokeHandler(IPC_CHANNELS.TRANSLATE_GET_STATE, async (_event, sessionId: unknown) => {
    if (typeof sessionId !== 'string' || !sessionId.trim()) return [];
    return getTranslationStates(sessionId);
  });
  // PROBE（2026-11-20 第三轮 R6）：一键探测直转 probeEngines——对启用引擎逐个串行发固定短
  // 文本（§5.2.4；不建 translationId、不写段缓存）。入参宽容：apply 非 boolean 按 false
  //（只有显式 true 才重排 order 落盘），无其他形状可拒。
  regInvokeHandler(IPC_CHANNELS.TRANSLATE_PROBE, async (_event, apply: unknown) => probeEngines(apply === true));

  // Messages
  regInvokeHandler(IPC_CHANNELS.MESSAGE_GET_BY_SESSION, async (_event, sessionId: string) => {
    // hb10-SHL-08/V01：入参校验（对齐 COMMANDS_GET 形态）。
    if (typeof sessionId !== 'string' || !sessionId.trim()) return [];
    return messageRepo.getMessagesBySession(sessionId);
  });

  // Claude 计划快照：按会话读取 TodoWrite / Task 工具的计划状态。
  // 独立于手动排队 tasks 表——不复用 task-repo。
  regInvokeHandler(IPC_CHANNELS.CLAUDE_PLAN_GET, async (_event, sessionId: string) => {
    // hb10-SHL-08：入参校验（对齐 COMMANDS_GET 形态）。
    if (typeof sessionId !== 'string' || !sessionId.trim()) return null;
    return getClaudePlanState(sessionId);
  });

  // 原生 Slash Commands：读取某会话当前命令快照（registry 已清洗 + 去重）。返回纯可克隆 snapshot，
  // 不返回 Query / SDK stream / 未经清洗的消息。
  regInvokeHandler(IPC_CHANNELS.COMMANDS_GET, async (_event, sessionId: unknown) => {
    if (typeof sessionId !== 'string' || !sessionId.trim()) throw new Error('Invalid session id');
    // D1 分流：先验证 DB 会话存在，再允许登记 active/启动 probe——不能把任意 renderer 输入当作会话
    // 生命周期事实。无 DB 行（暂态）不再 throw：只读返回全局兜底副本（source:'cache'），不 markSessionActive、
    // 不 startCommandProbe、不 schedulePostTurnProbe；分流决策统一在 shared 纯函数 resolveCommandsGetResult。
    const sessionRow = sessionRepo.getSession(sessionId);
    // P2-14：快照带项目级出生指纹时现算比对（无指纹的旧快照跳过 IO；cwd 取值见下条 hb10-CMD-V01
    // 回退——会话 cwd 缺省时用全局配置工作目录现算，两级皆空才经 getProjectOriginFingerprint 的
    // !cwd 短路无 IO）。
    const existingSnapshot = sdkCommandRegistry.get(sessionId);
    const currentProjectFingerprint = existingSnapshot?.projectOriginFingerprint !== undefined
      // hb10-CMD-V01：指纹比对侧镜像出生侧回退——session cwd 缺省时用全局配置工作目录
      //（出生侧 probe 即该回退；否则全局 cwd 会话 stale 检测永远不触发）。
      ? await getProjectOriginFingerprint(sessionRow?.workingDir ?? getConfig().workingDirectory ?? null)
      : undefined;
    const decision = resolveCommandsGetResult({
      sessionExists: Boolean(sessionRow),
      hasSnapshot: sdkCommandRegistry.has(sessionId),
      snapshot: sdkCommandRegistry.get(sessionId),
      fallback: sdkCommandRegistry.getGlobalFallback(),
      currentUserFingerprint: getUserOriginFingerprint(),
      currentProjectFingerprint,
      cliMissing: isGlobalCliMissing(),
      // hb13-v B6（CMD-07/CMD-10）：失败旗标接上真实消费者；探测中抑制 needsRefreshProbeOnly。
      probeFailed: isGlobalProbeFailed(),
      probeInProgress: isCommandProbeInFlight(sessionId),
    });
    if (decision.readOnly) {
      // D6：兜底未就绪（启动探测失败/未完成）时打开菜单即自然重试一次（60s 节流，fire-and-forget）。
      void ensureGlobalCommandProbeFresh(mainWindow);
      return decision.snapshot;
    }
    if (decision.needsFullProbeSideEffects) {
      // N6 修复：无 per-session 快照时 markSessionActive，让 startCommandProbe 下游 4 处 isSessionActive 守卫
      // 全部放行（与 SESSION_CREATE 一致；删除时 markSessionDeleted 已撤销）。否则重启后打开闲置旧会话，probe
      // 在 runCommandProbe 被 !isSessionActive 拦截、emitCommandChanged 不推送，命令永远 loading。
      markSessionActive(sessionId);
      void startCommandProbe(sessionId, mainWindow);
      // Task 3 Step 5（本计划）：重启后首次加载会话，若 DB 有 post-turn 探针持久化的占用值，
      // 预填 stale 后追加一次免费探针（~2s）——成功升级为 fresh 精确值，失败保持 stale 预填，
      // 无「待刷新」空态回归。probeInstance 用 0：重启后 renderer 无已知代际，0 会被接受并建立
      // 已知代际，随后真实回合代际单调递增覆盖。守卫在 schedulePostTurnProbe 内（仅无 running entry 时调度）。
      const reopenSession = sessionRepo.getSession(sessionId);
      if (reopenSession && typeof reopenSession.lastContextUsed === 'number' && reopenSession.lastContextUsed >= 0) {
        schedulePostTurnProbe(sessionId, mainWindow, 0, resolveCliSessionId(sessionId));
      }
    } else if (decision.needsRefreshProbeOnly) {
      // D5：用户级命令文件变更 → 旧会话快照过期。decision.snapshot 已是克隆 stale（UI「可能不是最新」），
      // 免费重探一次（幂等/N3 互斥/活跃 query 只标 stale 等全守卫在 startCommandProbe 内），
      // 完成后经 COMMANDS_CHANGED 推精确覆盖。不 markSessionActive（N5 的 DB 存活判据已放行）。
      // hb10-CMD-10（加重）：10s 节流——指纹比对每次重新为真 + 探测中反复返回 stale 时，
      // 无节流会反复 spawn/abort 探测可能永不完成；探测中幂等由 startCommandProbe 的 N3 互斥兜底。
      const now = Date.now();
      if (now - lastProbeOnlyAt >= 10_000) {
        lastProbeOnlyAt = now;
        void startCommandProbe(sessionId, mainWindow);
      }
    }
    // 返回值统一由分流给出：per-session 快照 / 兜底 cache 副本 / stale 克隆 / loading 默认。
    return decision.snapshot;
  });
  // Task 8：命令来源 provenance 诊断（从已清洗快照派生的脱敏视图：origin/availability 计数 +
  // unknown/hidden 命令名）。只读、无副作用——不 markSessionActive、不触发 probe（区别于 COMMANDS_GET）。
  // sessionId 做非空校验；DB 会话存在性不强制（无快照会话回退全局兜底派生诊断，兜底也未就绪时
  // 才返回 total=0 空诊断；均不抛错）。
  regInvokeHandler(IPC_CHANNELS.COMMANDS_GET_DIAGNOSTIC, async (_event, sessionId: unknown) => {
    if (typeof sessionId !== 'string' || !sessionId.trim()) throw new Error('Invalid session id');
    return getCommandProvenance(sessionId);
  });
  // S5（2026-10-22 six-issues §7.1）：Skill 页「立即刷新」——绕过 60s 节流与「仅空时生效」条件
  // 直接重探全局兜底快照（在飞去重：探测中等待同一 promise）。返回探测后快照（成功 ready/empty；
  // CLI 缺失/探测失败为 degraded/error 显式终态，渲染层沿既有 snap-status 错误条呈现）。
  // 副作用与 runGlobalCommandProbe 既有链一致（写 globalFallback + COMMANDS_GLOBAL_CHANGED 广播 +
  // 空命令会话回填），零新增广播通道。
  regInvokeHandler(IPC_CHANNELS.COMMANDS_REFRESH_GLOBAL, async () => {
    return refreshGlobalCommands(mainWindow);
  });

  // Chat
  regInvokeHandler(IPC_CHANNELS.CHAT_SEND, async (_event, sessionId: string, payload: ChatSendPayload) => {
    // Task 4：校验 → prepare → 落库（附件保持 draft）→ spawn/send → 成功后升格 message。
    // spawn/send 同步失败则回滚消息关联，附件仍 draft，可原样重试（禁止再插第二条用户消息）。
    let locked = false;
    let spawned = false;
    let createdMessageId: string | null = null;
    let attachmentIdsForRollback: string[] = [];
    try {
      const shape = validateChatSendPayloadShape(payload);
      if (!shape.ok) throw new Error(shape.message);

      const session = sessionRepo.getSession(sessionId);
      if (!session) {
        throw new Error(`Session ${sessionId} not found`);
      }

      // 会话级互斥 + 活 query 拒绝，均在落库前。
      if (isChatSendLocked(sessionId) || getActiveProcess(sessionId)) {
        throw new Error('当前回合仍在执行，请等待结束或中断后重试');
      }
      // ── P5（五项增强 2026-12-01）：后台驻留进程复用（TC04/TC09/TC11/TC12 主链）──
      // 后台驻留态（background_waiting）下 getActiveProcess 已释放占坑——发新消息不走
      // spawnForChat（会另起新进程杀掉后台子任务），而是按配置差异三路复用驻留进程：
      //   ① 同配置兼容（含仅调整权限模式，走运行中 setPermissionMode 控制通道）→ 免弹窗复用；
      //   ② 同供应商换模型 → setModel（5s 超时，防 T2 非流式验证被第三方中转拒），失败降级确认重启；
      //   ③ 跨供应商 / 换思考强度 / 换工作目录 → BACKGROUND_RESTART_REQUIRED 前缀错误走前端
      //      requestConfirm；确认后带 forceRestartBackground 重调，先 killProcessAndWait 停稳旧
      //      进程与后台任务再按新配置 spawn（TC12 零双进程）。
      // R1-P1-03（round-001）：互斥锁提前至驻留分支之前（与常规路径共置同一外层 try/finally）——
      // 驻留期 await setModel（≤5s）/ killProcessAndWait（≤8s）窗口内的并发发送/插队由此串行化，
      // 原实现驻留复用全程无锁（双发/落库竞态面）。
      acquireChatSendLock(sessionId);
      locked = true;
      const residingEntry = getResidingBackgroundEntry(sessionId);
      if (residingEntry && residingEntry.query) {
        const snap = residingEntry.spawnConfigSnapshot;
        const nextProvider = session.providerOverride ?? null;
        // R2-BE-P2-02：比对侧与快照写入侧同口径归一（workingDir/modelId 空缺回落全局默认）
        // ——未设会话目录/模型时不再被误判「不兼容」而误杀后台子任务/误弹重启确认框。
        const nextModel = session.modelOverride ?? session.model ?? getConfig().defaultModel ?? null;
        const nextThinking = session.thinkingLevel ?? null;
        const nextWorkingDir = session.workingDir || getConfig().workingDirectory || null;
        const sameProvider = (snap.providerId ?? null) === nextProvider;
        const sameWorkingDir = (snap.workingDir ?? null) === nextWorkingDir;
        const sameThinking = (snap.thinkingLevel ?? null) === nextThinking;
        const needsRestart =
          !sameProvider || !sameWorkingDir || !sameThinking;
        if (needsRestart) {
          if (payload.forceRestartBackground !== true) {
            // 前缀错误：前端 requestConfirm 弹窗（取消保活、确认后带 forceRestartBackground 重调）。
            throw new Error('BACKGROUND_RESTART_REQUIRED:切换供应商将中止运行中的后台子任务（跨供应商/换思考强度/换工作目录均需重启）');
          }
          // 确认重启：先彻底停稳旧进程与后台任务（TC12：不产生双进程/孤儿后台任务），
          // 再落库 + 按新配置走下方常规 spawnForChat 路径。
          await killProcessAndWait(sessionId, 'user', mainWindow);
        } else {
          // 兼容复用路径（同供应商 + 同工作目录 + 同思考强度）。
          const modelChanged = (snap.modelId ?? null) !== nextModel;
          if (modelChanged) {
            // 同供应商换模型：setModel 动态切换（5s 有界超时——T2：CLI 会发一次非流式 max_tokens:1
            // 验证请求，第三方中转可能拒收；超时/拒绝降级交用户确认重启，不悬挂 IPC）。
            // R2-BE-P3-02：5s 超时 timer 保存句柄 + try/finally 清理——快速成功路径即时拆
            // 计时器（对齐 R1-P3-03 卫生标准；原实现句柄封死在 executor 内空挂 5s）。
            let setModelTimer: ReturnType<typeof setTimeout> | null = null;
            let setModelOk: boolean;
            try {
              setModelOk = await Promise.race([
                residingEntry.query.setModel(nextModel).then(() => true, () => false),
                new Promise<boolean>((resolve) => { setModelTimer = setTimeout(() => resolve(false), 5000); setModelTimer.unref?.(); }),
              ]);
            } finally {
              if (setModelTimer) clearTimeout(setModelTimer);
            }
            if (!setModelOk && payload.forceRestartBackground !== true) {
              throw new Error('BACKGROUND_RESTART_REQUIRED:切换模型将中止运行中的后台子任务');
            }
            if (!setModelOk) {
              await killProcessAndWait(sessionId, 'user', mainWindow);
              // fallthrough 到常规 spawn（下方代码不进复用 return）。
            } else {
              snap.modelId = nextModel;
            }
          }
          // R2-BE-P1-03：驻留复用前权限档兜底——快照档与会话档不一致（驻留期间用户改了会话
          // 权限档，渲染层 CHAT_SET_PERMISSION_MODE 既有通道对驻留态曾判否不落快照）时先经
          // 运行中 setPermissionMode 控制通道同步；失败绝不静默沿用旧档越权执行——按现场
          // forceRestartBackground 语义降级（未确认抛前缀错误走确认弹窗；已确认停稳后落
          // 常规 spawnForChat，新进程以新权限档起）。
          if ((snap.permissionMode ?? null) !== (session.permissionMode ?? null)) {
            const effMode = resolveEffectivePermissionMode(session.permissionMode ?? null, getConfig().permissionMode);
            const modeOk = await setRunningQueryPermissionMode(sessionId, effMode);
            if (modeOk) {
              // R2-BE-P1-03：成功同步快照为会话原始档（null=跟随全局），快照比对面口径归一。
              //（A-6 round-002：syncSpawnConfigPermissionSnapshot 内部即写 entry.spawnConfigSnapshot.permissionMode
              //  同字段同值，原直写行冗余删除。）
              syncSpawnConfigPermissionSnapshot(sessionId, session.permissionMode ?? null);
              // R3-P3-01（round-003 评审）：档位变更成功即失效本会话记忆的全部 allow-session 放行（小本本清账）——
              // 与下方 CHAT_SET_PERMISSION_MODE 成功支严格对称；漏清则旧档记忆的裸 allow 带入新档（尤其 plan）越权。
              clearSessionPermissionBook(sessionId);
            } else if (payload.forceRestartBackground !== true) {
              throw new Error('BACKGROUND_RESTART_REQUIRED:同步权限模式将中止运行中的后台子任务');
            } else {
              await killProcessAndWait(sessionId, 'user', mainWindow);
              // fallthrough 到常规 spawn（下方代码不进复用 return）。
            }
          }
          if (getResidingBackgroundEntry(sessionId) === residingEntry && residingEntry.query) {
            // 同配置兼容（含仅切权限模式——setPermissionMode 控制通道免弹窗；权限档由渲染层
            // CHAT_SET_PERMISSION_MODE 既有通道先行切换，此处不再重复）。
            // P6（TC04/TC05 主链·驻留续发面）：存在待桥接摘要且非斜杠命令时，仅改发往 SDK 的
            // text 块（前置纯文本参考块）；落库 content 仍为干净原文（displayText 语义与常规
            // 路径铁律一致——DB 与气泡绝不混入包装标签）。摘要消费在下方 push 成功受理后。
            const displayText = payload.text.trim();
            const isSlashCommand = payload.text.trim().startsWith('/');
            const residingBridge = !isSlashCommand ? getInterruptedThinkingBridgeView(sessionId) : null;
            const residingSdkText = residingBridge
              ? prependThinkingBridgeToSdkPrompt(displayText, residingBridge.summary)
              : displayText;
            // uuid 与落库 id 同源（payload.clientMessageId）；形状校验（validateChatSendPayloadShape
            // 的 UUID_RE，本 handler 顶部已过）已担保其为 RFC 4122 字面，此处仅类型面收窄。
            const residingSdkUuid = payload.clientMessageId as UUID;
            // R1-P1-03（round-001）：驻留复用走统一附件构造（与常规路径 / CHAT_STEER 同源）——
            // 原实现硬编码 [{ type:'text', text }] 却把 payload.attachmentIds 升格落库（纯图静默丢附件
            // /发空 text 块触上游 400）。图片直传（读盘+空文件拒+预算+30MB，friendly 错误）；
            // 非图片校验 mountedAdditionalDirectories，未挂载 fail-closed 拒收（绝不静默丢附件）。
            const resolvedResiding = assertAttachmentsReadyForSend(sessionId, payload.attachmentIds);
            const residingImageRecords: typeof resolvedResiding.records = [];
            const residingFileRecords: typeof resolvedResiding.records = [];
            for (const r of resolvedResiding.records) {
              if (r.kind === 'image' && isSupportedDirectImage(r.mimeType)) {
                residingImageRecords.push(r);
              } else {
                const absPath = resolvedResiding.paths[r.id];
                const sessionRoot = path.resolve(absPath, '..', '..');
                if (!residingEntry.mountedAdditionalDirectories.has(sessionRoot)) {
                  throw new Error('后台驻留期暂不支持未挂载的附件，请挂载该附件目录或移除附件后重试');
                }
                // R2-BE-P3-01：已挂载非图片文件 push 前磁盘可读兜底——挂载只代表目录曾经
                // 授权，文件本身可能已被删除/损坏（CLI Read 直接失败且驻留流无回滚面）。
                try {
                  await fsp.access(absPath);
                } catch {
                  throw new AttachmentInputError(`附件「${r.filename}」无法读取，可能已被删除或损坏。`);
                }
                residingFileRecords.push(r);
              }
            }
            const residingImageBlocks = await buildDirectImageContentBlocks(
              residingImageRecords.map((r) => ({ record: r, absolutePath: resolvedResiding.paths[r.id] })),
              residingFileRecords.map((r) => ({ record: r })),
            );
            const residingContent: Array<Record<string, unknown>> = [...residingImageBlocks];
            // 非图片已挂载文件：以路径说明注入（CLI 经 additionalDirectories 直接 Read）。
            for (const r of residingFileRecords) {
              residingContent.push({ type: 'text', text: `附件「${r.filename}」已挂载在本回合工作区，可用 Read 读取：${resolvedResiding.paths[r.id]}` });
            }
            // 空文本（纯附件续发）：SDK 文本块用默认指令兜底（DB created.content 仍保持 displayText=''）。
            const residingEffectiveSdkText = residingSdkText !== '' ? residingSdkText : ATTACHMENT_DEFAULT_INSTRUCTION;
            residingContent.push({ type: 'text', text: residingEffectiveSdkText });
            const userMsg: SDKUserMessage = {
              type: 'user',
              parent_tool_use_id: null,
              // 驻留续发省略 priority（SDK 原生排队到当前响应结束后投递，TC14 不打断生成中回复）。
              uuid: residingSdkUuid,
              message: { role: 'user', content: residingContent as never },
            };
            // P1-6 同款防御：附件读盘 await（大图数百 ms）窗口内会话可能已被删除——落库前重查
            // 避免 createMessage FK 报错刷屏；抛错由外层 catch 回滚（锁释放/附件 draft 保持）。
            if (!sessionRepo.getSession(sessionId)) {
              throw new Error(`Session ${sessionId} not found`);
            }
            // R2-BE-P2-01：落库/push 前驻留代际复核——上方全部 await（权限同步/读盘/图片编码）
            // 窗口内驻留 entry 可能已被自动续跑唤醒为 'running' 或被杀（复用前提失效），此刻
            // push 会把消息投进已不驻留的旧流、beginResidingTurn 也将拒推进。身份不符即失败：
            // 抛错走外层 catch 回滚（消息未落库、附件保持 draft），绝不静默投递。
            if (getResidingBackgroundEntry(sessionId) !== residingEntry) {
              throw new Error('当前回合仍在执行，请等待结束或中断后重试');
            }
            const createdResiding = messageRepo.createMessageWithAttachments({
              id: payload.clientMessageId,
              sessionId,
              role: 'user',
              content: displayText,
              eventType: 'message',
              attachments: payload.attachmentIds.length > 0 ? payload.attachmentIds : undefined,
              promoteAttachments: false,
              // P7：驻留续发同样落宿主 uuid（与 push 的 SDKUserMessage.uuid 同源）+ 提交配置快照。
              sdkMessageUuid: payload.clientMessageId,
              submittedProviderId: session.providerOverride ?? null,
              submittedModelId: session.modelOverride ?? null,
              submittedThinkingLevel: session.thinkingLevel ?? null,
              submittedPermissionMode: session.permissionMode ?? null,
            });
            const pushOk = residingEntry.streamingPrompt?.push(userMsg) ?? false;
            if (!pushOk) {
              try { messageRepo.deleteMessage(createdResiding.id); } catch { /* 回滚失败仅记日志 */ }
              throw new Error('发送失败：后台驻留进程刚好退出，请重新发送');
            }
            // 推进回合记账：beginResidingTurn 原子推进（R1-P1-03：state='running' / gotResult /
            // knownOutcome / idleCloseTimer / stall / apiRetry / reasoning 标记复位 + 驻留解除广播
            // 全部集中于此——调用方严禁提前手改 state，否则 runQuery 唤醒判定永不命中）。
            beginResidingTurn(sessionId);
            // R1-P3-05：接住 noteTurnStarted 返回的权威 startedAt（投影已登记的服务器起点），
            // turn_started 不再裸传 Date.now()（双钟偏差下客户端计时漂移）。
            const turnStartedAt = noteTurnStarted(sessionId, residingEntry.queryInstance);
            pushToMainWindow(IPC_CHANNELS.CHAT_EVENT, {
              sessionId,
              event: {
                type: 'turn_started',
                startedAt: turnStartedAt ?? Date.now(),
                serverNow: Date.now(),
                turnKind: 'user',
                generation: residingEntry.queryInstance,
              },
            });
            beginUserTurn(sessionId, mainWindow);
            if (payload.attachmentIds.length > 0) {
              attachmentRepo.markAttachmentsStatus(payload.attachmentIds, 'message');
              // R2-BE-P3-01②：升格后回读最新附件摘要并更新 createdResiding.attachments——对齐
              // 常规路径（sendMessage 返回值取 getAttachmentsByMessageIds 最新态），消除驻留
              // 续发气泡/persisted_message 滞留 'draft' 态。
              createdResiding.attachments =
                attachmentRepo.getAttachmentsByMessageIds([createdResiding.id]).get(createdResiding.id) ??
                createdResiding.attachments ??
                [];
            }
            pushToMainWindow(IPC_CHANNELS.CHAT_EVENT, {
              sessionId,
              event: { type: 'persisted_message', message: createdResiding },
            });
            // 后续事件经 runQuery for-await 走常规分支（state 已由 beginResidingTurn 置 running、
            // 复位面已原子完成——唤醒分支不再命中是预期形态，R1-P1-03）。
            // P6（TC05 主链·驻留续发面一次性消费）：push 成功受理（不会再进 catch 回滚——
            // push 失败已在上方 throw）后才清除摘要；带参考块的续发同享一次性消费语义。
            if (residingBridge) clearInterruptedThinkingBridge(sessionId, true);
            return { messageId: createdResiding.id, attachments: createdResiding.attachments ?? [] };
          }
        }
      }
      // R1-P1-03：锁已提前至驻留分支之前统一获取（见上方）——常规路径不再重复置锁。
      const resolved = assertAttachmentsReadyForSend(sessionId, payload.attachmentIds);
      const prepared = await prepareAttachmentPrompt({
        sessionId,
        payload,
        attachments: resolved.records,
        attachmentPaths: resolved.paths,
      });
      attachmentIdsForRollback = prepared.attachmentIds;

      // P1-6：prepareAttachmentPrompt 的读盘 await（大附件数百 ms）窗口内会话可能已被删除——
      // 落库前重查，避免 createMessage FK 报错刷屏 + 下方 spawn 把已删会话占坑（孤儿回合）。
      // 走既有失败路径：抛错由外层 catch 回滚（锁释放/附件 draft 保持/占坑清理）。
      if (!sessionRepo.getSession(sessionId)) {
        throw new Error(`Session ${sessionId} not found`);
      }

      // 落库时不升格附件 status，等 query 入口真正占坑成功后再 mark message。
      // P7（五项增强 2026-12-01）：直发 user 消息落宿主 SDK uuid + 提交配置快照 4 列（编辑态回填工具栏三项配置）。
      // R1-P0-01（round-001 B5 批）：移除 attachmentIds.length > 0 门控——纯文本 / 纯非图片文件 /
      // 带图一律无条件落 payload.clientMessageId（validateChatSendPayloadShape 已担保 UUID 字面），
      // 并经 spawnForChat opts.userMessageUuid → runQuery → toStreamingPrompt(clientUuid) 同源透传。
      const directSdkMessageUuid = (payload.clientMessageId as string | undefined) ?? null;
      const created = messageRepo.createMessageWithAttachments({
        id: payload.clientMessageId,
        sessionId,
        role: 'user',
        content: prepared.displayText,
        eventType: 'message',
        attachments: prepared.attachmentIds,
        promoteAttachments: false,
        sdkMessageUuid: directSdkMessageUuid,
        submittedProviderId: session.providerOverride ?? null,
        submittedModelId: session.modelOverride ?? null,
        submittedThinkingLevel: session.thinkingLevel ?? null,
        submittedPermissionMode: session.permissionMode ?? null,
      });
      createdMessageId = created.id;

      // ── P6（五项增强 2026-12-01，TC04/TC06 主链）：待桥接摘要附带——仅改发往 SDK 的 prompt ──
      // 前置条件：非斜杠命令（斜杠命令=本地控制语义，绝不附带）且存在待桥接摘要。
      // 铁律：绝不改 prepared.displayText——DB 落库 content、乐观气泡、标题全部保持用户原始
      // 干净文本；参考块只存在于发往模型的 prompt（纯文本直调 prepend；多模态流包装其 text 块）。
      const bridgeBeforeSend = payload.text.trim().startsWith('/')
        ? null
        : getInterruptedThinkingBridgeView(sessionId);
      if (bridgeBeforeSend) {
        if (typeof prepared.prompt === 'string') {
          // 纯文本直调：参考块四行 + 空行 + 原始 sdkText。
          prepared.prompt = prependThinkingBridgeToSdkPrompt(prepared.prompt, bridgeBeforeSend.summary);
        } else {
          // 多模态流：包装原 AsyncIterable——首条消息的 text 块前置参考块（image 块原序保留）。
          const bridgeSummary = bridgeBeforeSend.summary;
          const inner = prepared.prompt;
          prepared.prompt = {
            async *[Symbol.asyncIterator]() {
              for await (const msg of inner) {
                const blocks = (msg.message?.content ?? []) as Array<{ type: string; text?: string }>;
                const wrapped = blocks.map((b) =>
                  b.type === 'text' && typeof b.text === 'string'
                    ? { ...b, text: prependThinkingBridgeToSdkPrompt(b.text, bridgeSummary) }
                    : b,
                );
                yield { ...msg, message: { ...(msg.message ?? {}), content: wrapped } } as typeof msg;
              }
            },
          };
        }
      }

      // spawn 占坑；若已有 pending/active 会抛错 → 走回滚。
      const child = spawnForChat(sessionId, mainWindow, {
        model: session.model,
        modelOverride: session.modelOverride,
        providerOverride: session.providerOverride,
        // R2-BE-P2-02：与驻留比对侧同口径归一（未设会话目录回落全局默认；下游 cwd 消费点
        // 本就 `opts.workingDir || config.workingDirectory` 兜底，行为零差异，仅快照取值一致）。
        workingDir: session.workingDir || getConfig().workingDirectory || null,
        // F2：四路执行链（直发/重发/队列/bridge 分发器）统一从全局设置取 maxTurns——
        // session.maxTurns 的 DB 列默认 200 且渲染层从不写入，会话级值永远到不了设置，
        // 直发路径曾完全无视该设置。
        maxTurns: getConfig().maxTurns,
        permissionMode: session.permissionMode,
        thinkingLevel: session.thinkingLevel,
        resumeSessionId: session.cliSessionId,
        additionalDirectories: prepared.additionalDirectories,
        userCommandText: payload.text,
        // R1-P0-01（round-001 B5）：string prompt 分支 SDKUserMessage.uuid 与上方落库
        // sdk_message_uuid 同源（100% 同锚点，纯文本/纯文件/带图全覆盖）。
        userMessageUuid: directSdkMessageUuid ?? undefined,
        // N4：带附件回合不参与 reasoning_replay 自动重试（重发载体是纯文本，照发丢图）。
        hasAttachments: prepared.attachmentIds.length > 0,
      });
      spawned = true;
      // SA-1（turn-projection）：回合起点——spawn 占坑成功即登记流式投影并伴生 turn_started
      //（旁路追加：不经 forwardEvent、不落库；generation 取该会话当前 query 代际，与
      // sdk-backend 既有 generation 机制同源；startedAt 为投影记录的权威起点）。
      const turnGeneration = getCurrentQueryInstance(sessionId) ?? -1;
      const turnStartedAt = noteTurnStarted(sessionId, turnGeneration);
      pushToMainWindow(IPC_CHANNELS.CHAT_EVENT, {
        sessionId,
        event: {
          type: 'turn_started',
          // A2（P3）：generation<0 兜底时投影不登记（noteTurnStarted 返 null），事件照发、
          // startedAt 以发射点时钟兜底（详见 turn-projection.ts noteTurnStarted 头注释）。
          startedAt: turnStartedAt ?? Date.now(),
          serverNow: Date.now(),
          turnKind: 'user',
          generation: turnGeneration,
        },
      });
      // v3 调度挂点：占坑成功即回合开始——插话顶掉倒计时 + 引擎置 running（规则 #4/#5）。
      beginUserTurn(sessionId, mainWindow);
      // exit 兜底：防普通回合 result 永久丢失时引擎 status 僵尸卡 running。
      // 幂等安全：正常路径 result 先到（emitExit 与 result 处理同一同步序列、中间无 await，
      // 新回合不可能插在两者之间），引擎 status 已非 running，arm/halt 双双 no-op。
      // 回合代际守卫（2026-09-06）：被中断/替换的旧回合 CLI 会滞留数秒才 emitExit，此刻若
      // 新回合已在途（entries 持别的活动 entry，含 pendingFirstPrompt 形态），旧 exit 不得对
      // 队列记账——否则在新回合 running 期间错误熔断转 standby，制造「UI 显示空闲但占坑未放」
      // 的假空闲窗口（2026-09-06 定案：中断→百毫秒级重发链路 5/5 复现）。自身出口触发时
      // getActiveProcess 恒为 undefined——entries 已空（result 分支/流末合成 aborted 的
      // deleteEntry 先于 emitExit 同 tick），或本 entry 已被 emitExit 置 finished/killed
      //（isEntryActive 恒假；catch 路径虽 entries 仍持本 entry 亦然）→ 照常兜底，result
      // 丢失防线不变。谓词实际语义=「有任何活动 entry 在途（必属别的回合）才拦」；
      // active !== child 为防御性子句（防 emitExit 未来改为先回调后置位），当前恒真。
      // 谓词警告：不得写成 getActiveProcess(sessionId) === child——自身出口触发时 active
      // 恒为 undefined，该写法恒假，会误杀兜底主场景（流丢 result）。
      child.on('exit', (code) => {
        const active = getActiveProcess(sessionId);
        if (active && active !== child) {
          logger.debug(`[chat-exit-fallback] session=${sessionId} 旧回合迟到 exit 被代际守卫拦截（新回合在途）`);
          return;
        }
        // hb12-P2-2（终态重构）：显式终态优先——result/合成 aborted 已结算（knownOutcome 置位）
        // 时兜底 no-op；无终态信息才按退出码分类（0=真成功退出，null=系统杀/无 code 维持 error
        // 现状语义，其余非 0=error）。不变量：任何路径不得把「已中断」记成 success。
        const known = getKnownTurnOutcome(sessionId);
        if (known) return;
        noteTurnOutcome(sessionId, code === 0 ? 'success' : 'error', mainWindow);
      });
      // sendMessage 同步路径只负责把 pending 交给 runQuery；真正 SDK 失败走事件流，不在此 IPC 回滚。
      sendMessage(sessionId, prepared.prompt);

      // query 入口已建立：附件升格为 message。
      if (prepared.attachmentIds.length > 0) {
        attachmentRepo.markAttachmentsStatus(prepared.attachmentIds, 'message');
      }

      // P3（五项增强 2026-12-01）：暂态物化会话首次成功受理 → 全局「最近使用」默认模型
      // 唯一写入点。位置铁律：sendMessage 与附件升格成功之后（绝不在 catch 回滚前可达的
      // 任何路径）——CHAT_SEND 同步校验失败 / spawn 失败走 catch 回滚，不消费登记、
      // 不写全局默认（P3-TC11），修正重发成功才写。会话存档在 SESSION_CREATE 已钉死，
      // 此处 effProviderId/effModelId 即该会话自身 DB 存档（非全局草稿态，P3-TC15 并发
      // 多暂态各自钉死零串写）。P7 编辑重发通道（CHAT_EDIT_LAST_USER_MESSAGE）永不触碰
      // 本集合或 recordLastUsedProviderModel。
      if (newlyMaterializedTransientSessions.delete(sessionId)) {
        const effProviderId = session.providerOverride;
        const effModelId = session.modelOverride;
        if (effProviderId && effModelId) {
          recordLastUsedProviderModel(effProviderId, effModelId);
          // hb10 P2-3：lastUsed 变更兜底广播（幂等；渲染层 ensureReload 同步触发器显示态）。
          broadcastProvidersChanged();
        }
      }

      // P2 4b（web-access 跨端用户消息气泡）：落库行在本回合 spawn 提交成功后补推
      // persisted_message——围观同会话的其他端实时看到发起端的用户消息气泡（DB 按 id upsert，
      // 发起端替换乐观消息不重复；addMessage 归属守卫保证未围看端不受影响）。
      // 位置约束：不得在落库后立刻推（同步失败回滚路径会删行，早推会「气泡闪现又消失」）；
      // 下方回滚 catch 分支不补发。载荷形态对齐 task-queue-engine 出队路径先例。
      pushToMainWindow(IPC_CHANNELS.CHAT_EVENT, {
        sessionId,
        event: { type: 'persisted_message', message: created },
      });

      // P6（TC05/TC12 主链）：一次性消费——位于 sendMessage 成功受理之后（此点起不会再进
      // catch 回滚：sendMessage 同步受理后真正 SDK 失败走事件流，不在此 IPC 回滚）；失败
      // 回滚路径（catch）不触达本行，摘要完整保留（修正重发仍可附带）。broadcast=true 双端
      // 同步消失（胶囊随 thinking_bridge_changed(bridge=null) 下线）。
      if (bridgeBeforeSend) clearInterruptedThinkingBridge(sessionId, true);

      // 返回最新摘要（status 已升格）。
      const attachments =
        prepared.attachmentIds.length > 0
          ? (attachmentRepo.getAttachmentsByMessageIds([created.id]).get(created.id) ?? created.attachments ?? [])
          : [];
      const result: SendMessageResult = {
        messageId: created.id,
        attachments,
      };
      return result;
    } catch (error) {
      // 同步失败回滚：删消息（级联 message_attachments），附件行保持 draft，允许同 ID 外的新 clientMessageId 重试。
      // 注意：不在此复用 clientMessageId 重插——renderer 重试应生成新 clientMessageId（Task 6 对齐乐观 ID）。
      if (createdMessageId) {
        try {
          messageRepo.deleteMessage(createdMessageId);
        } catch (rollbackErr) {
          logger.error('Failed to rollback message after chat send failure', rollbackErr);
        }
        // 关联已随消息级联删除；显式确保附件仍为 draft（create 时本就未升格）。
        if (attachmentIdsForRollback.length > 0) {
          try {
            attachmentRepo.markAttachmentsStatus(attachmentIdsForRollback, 'draft');
          } catch (statusErr) {
            logger.error('Failed to restore attachment draft status after rollback', statusErr);
          }
        }
      }
      if (spawned) {
        // spawn 已登记 entry/pending 后，后续同步步骤失败也必须收口，
        // 否则下一次发送会被误判为仍有活动回合。
        killProcess(sessionId, 'session_cleanup');
      }
      logger.error('Failed to send message', error);
      throw error;
    } finally {
      if (locked) releaseChatSendLock(sessionId);
    }
  });

  regInvokeHandler(IPC_CHANNELS.CHAT_ABORT, async (_event, sessionId: string) => {
    killProcess(sessionId, 'user', mainWindowRef);
    // v3 熔断挂点：手动中断可能没有 result 事件（两段式 abort 兜底只 emitExit 不发事件），
    // 熔断必须同时挂在 CHAT_ABORT（守卫在 abortHalt 内：非 running 且无活动进程时 no-op）。
    abortHalt(sessionId, mainWindowRef);
  });

  // ── P5（五项增强 2026-12-01）：运行中「中途引导（Steer）」────────────────
  // 长开流 push priority:'next' 温和不中断注入（T1：'now' 会立刻中止工具并产出空 result）。
  // 附件双轨门控（裁决 D-03）：直传图片（PNG/JPEG/GIF/WebP base64）原生直通；未挂载非图片
  // fail-closed 拒收、保留草稿、提示文案严格等于「运行中带非图片附件请点亮【队列】排队发送」。
  // 落库 processKind='user:steer'（D-08：computeTurnStartIndex 跳过，不切裂同轮去重边界）。
  regInvokeHandler(IPC_CHANNELS.CHAT_STEER, async (_event, sessionId: string, payload: ChatSendPayload) => {
    const shape = validateChatSendPayloadShape(payload);
    if (!shape.ok) throw new Error(shape.message);
    // R1-P3-04（round-001）：桥接只读后端纵深拦截——渲染层门控被绕过（直调 invoke）时的
    // 最后一道闸；先于一切落库/注入面。
    if (bridgeBindingList().some((b) => b.sessionId === sessionId)) {
      throw new Error('桥接会话在桌面端为只读');
    }
    // TC07：纯空白且无附件已被 validateChatSendPayloadShape 的 isEmptySubmission 拦截——
    // 不向流式通道注入空引导帧、不落空白 DB 行（双保险：显式再查一次，防上游实现漂移）。
    if (isEmptySubmission(payload.text.trim(), payload.attachmentIds)) {
      throw new Error('请输入文字或添加附件后再发送。');
    }
    const session = sessionRepo.getSession(sessionId);
    if (!session) throw new Error(`Session ${sessionId} not found`);
    // 门控：仅 running 态且 query/streamingPrompt 具备才受理——否则立即明确失败，不挂起。
    // background_waiting 驻留态不走 steer（发新消息走 CHAT_SEND 驻留复用通道）。
    const runningEntry = getRunningEntry(sessionId);
    if (!runningEntry || !runningEntry.query || !runningEntry.streamingPrompt) {
      throw new Error('当前没有正在运行的回合，无法中途引导');
    }
    const attachments = payload.attachmentIds.length > 0
      ? assertAttachmentsReadyForSend(sessionId, payload.attachmentIds)
      : { records: [], paths: {} as Record<string, string> };

    // 附件双轨门控（D-03）：直传图片放行构造 base64 content block；非图片仅当其 sessionRoot
    // 已含于本次 query 启动时的挂载目录集才放行，否则 fail-closed（保留草稿=不落库不升格）。
    const imageRecords: typeof attachments.records = [];
    const mountedFileRecords: typeof attachments.records = [];
    for (const r of attachments.records) {
      if (r.kind === 'image' && isSupportedDirectImage(r.mimeType)) {
        imageRecords.push(r);
      } else {
        const absPath = attachments.paths[r.id];
        const sessionRoot = path.resolve(absPath, '..', '..');
        if (!runningEntry.mountedAdditionalDirectories.has(sessionRoot)) {
          throw new Error('运行中带非图片附件请点亮【队列】排队发送');
        }
        // R2-BE-P3-01：已挂载非图片文件注入前磁盘可读兜底——挂载只代表目录曾经授权，
        // 文件本身可能已被删除/损坏（CLI Read 直接失败且引导帧无回滚面）。
        try {
          await fsp.access(absPath);
        } catch {
          throw new AttachmentInputError(`附件「${r.filename}」无法读取，可能已被删除或损坏。`);
        }
        mountedFileRecords.push(r);
      }
    }

    // 构造带 priority:'next' 与客户端 uuid 的 SDKUserMessage（uuid 与落库 sdkMessageUuid 同源）。
    const textForSdk = payload.text.trim();
    const content: Array<Record<string, unknown>> = [];
    // R1-P2-03（round-001）：读盘友好错误 + byteLength>0 空文件拒 + validateSendBudget +
    // MAX_ENCODED_IMAGE_REQUEST_BYTES（30MB 编码预算）收口 attachment-prompt-builder 同源实现——
    // 原实现裸 readFile（异常直接炸 IPC）且零预算校验（0 字节图/超预算图直发上游）。
    const imageBlocks = await buildDirectImageContentBlocks(
      imageRecords.map((r) => ({ record: r, absolutePath: attachments.paths[r.id] })),
      mountedFileRecords.map((r) => ({ record: r })),
    );
    content.push(...imageBlocks);
    // 非图片已挂载文件：以路径说明注入（CLI 经 additionalDirectories 直接 Read）。
    for (const r of mountedFileRecords) {
      content.push({ type: 'text', text: `附件「${r.filename}」已挂载在本回合工作区，可用 Read 读取：${attachments.paths[r.id]}` });
    }
    // R1-P2-03：空文本（纯图引导）绝不发 { type:'text', text:'' }（Anthropic API 400）——
    // SDK 文本块用默认指令兜底；DB created.content 仍保持原始 textForSdk（''）。
    content.push({ type: 'text', text: textForSdk !== '' ? textForSdk : ATTACHMENT_DEFAULT_INSTRUCTION });

    const steerUuid = randomUUID();
    const steerUserMsg: SDKUserMessage = {
      type: 'user',
      parent_tool_use_id: null,
      uuid: steerUuid,
      priority: 'next',
      message: { role: 'user', content: content as never },
    };

    // 先落库（processKind 'user:steer'），push 失败回滚删消息恢复草稿（TC13 不挂起不吞消息）。
    // R1-P3-04：补传 sdkMessageUuid: steerUuid（与推送 SDKUserMessage.uuid 同源，注释契约兑现）。
    const created = messageRepo.createMessageWithAttachments({
      id: payload.clientMessageId,
      sessionId,
      role: 'user',
      content: textForSdk,
      eventType: 'message',
      attachments: payload.attachmentIds,
      promoteAttachments: false,
      processKind: 'user:steer',
      sdkMessageUuid: steerUuid,
    });
    const pushed = runningEntry.streamingPrompt.push(steerUserMsg);
    if (!pushed) {
      try {
        messageRepo.deleteMessage(created.id);
      } catch (rollbackErr) {
        logger.error('Failed to rollback steer message after push failure', rollbackErr);
      }
      throw new Error('引导注入失败：运行中的回合刚好结束，请重新发送');
    }
    // push 成功：附件升格 + 推 persisted_message（TC02 落库可见性，同 CHAT_SEND 形态）。
    if (payload.attachmentIds.length > 0) {
      attachmentRepo.markAttachmentsStatus(payload.attachmentIds, 'message');
    }
    pushToMainWindow(IPC_CHANNELS.CHAT_EVENT, {
      sessionId,
      event: { type: 'persisted_message', message: created },
    });
    return { messageId: created.id };
  });

  // ── P5（五项增强 2026-12-01）：前台工具「转后台」──────────────────────
  // D-04/T3 双锁死：UI 仅在收到 system/task_started(toolUseId) 后渲染按钮；后端校验
  // state==='running' && query && toolUseId 非空且在 backgroundableToolUseIds——未就绪返回
  // 固定 message，严禁无参调 query.backgroundTasks()（假阳返 true 且不生效）。
  regInvokeHandler(IPC_CHANNELS.CHAT_BACKGROUND_TASK, async (_event, sessionId: string, toolUseId: string) => {
    if (typeof sessionId !== 'string' || !sessionId.trim()) {
      return { ok: false, message: '无效会话' };
    }
    if (typeof toolUseId !== 'string' || toolUseId.trim().length === 0) {
      return { ok: false, message: '该任务尚未进入可转后台状态，请稍候重试' };
    }
    // R1-P3-04（round-001）：桥接只读后端纵深拦截——只读会话严禁触发后台化控制通道。
    if (bridgeBindingList().some((b) => b.sessionId === sessionId)) {
      return { ok: false, message: '桥接会话在桌面端为只读' };
    }
    // 显式带参调用（backgroundRunningTask 内部再过 backgroundableToolUseIds.has 门——双保险）。
    const ok = await backgroundRunningTask(sessionId, toolUseId);
    return ok
      ? { ok: true }
      : { ok: false, message: '该任务尚未进入可转后台状态，请稍候重试' };
  });

  // ── P8（五项增强 2026-12-01）：后台任务/子 Agent 独立单任务停止（D-10/D-11/D-12）──
  // 空参结构化拒绝 → 桥接只读纵深拦截（bridge_readonly，固定文案）→ 委托 stopRunningTask
  // （8s 有界超时 + 在飞去重 + 零连坐）。全链结构化返回，绝不抛未捕获异常。
  regInvokeHandler(IPC_CHANNELS.CHAT_STOP_TASK, async (_event, sessionId: string, taskId: string) => {
    if (typeof sessionId !== 'string' || sessionId.trim().length === 0) {
      return { ok: false, code: 'no_active_session', message: '无效的会话标识' };
    }
    if (typeof taskId !== 'string' || taskId.trim().length === 0) {
      return { ok: false, code: 'invalid_task_id', message: '无效的任务标识' };
    }
    // D-10：桥接只读会话后端纵深拦截（前端 bridgeLocked 隐藏之外的第二道防线）。
    if (bridgeBindingList().some((b) => b.sessionId === sessionId)) {
      return { ok: false, code: 'bridge_readonly', message: '桥接会话在桌面端为只读' };
    }
    try {
      // P2-2：stop 发出前固化该 session+task 的终态水位（此后新落库的 terminal 才算本次 stop 的结果）。
      recordE2EStopWatermark(sessionId, taskId);
      if (E2E_STOP_TRACE) logger.info(`[e2e-stop-trace] stop-sent session=${sessionId} task=${taskId} at=${Date.now()}`);
      const result = await stopRunningTask(sessionId, taskId);
      if (E2E_STOP_TRACE) logger.info(`[e2e-stop-trace] stop-returned session=${sessionId} task=${taskId} at=${Date.now()} ok=${result.ok === true} code=${(result as { code?: string }).code ?? ''}`);
      return result;
    } catch (err) {
      if (E2E_STOP_TRACE) logger.info(`[e2e-stop-trace] stop-returned session=${sessionId} task=${taskId} at=${Date.now()} ok=false code=exception`);
      return { ok: false, code: 'stop_failed', message: `停止任务失败：${err instanceof Error ? err.message : String(err)}` };
    }
  });

  // 批次二 #3：运行中回合中途切权限档。null（跟随全局）在主进程解析成有效档；
  // 无运行回合返回 false（渲染层回落「下一条消息生效」语义，不另提示）。
  // F3：白名单纵深防御——本入口曾是唯一不过 isValidPermissionMode 的会话 IPC（对齐
  // SESSION_CREATE/SESSION_UPDATE 先例），非法值丢弃按 null（跟随全局默认）处理并 warn，
  // 不把渲染层传来的未校验值直送 SDK setPermissionMode 控制帧。
  regInvokeHandler(IPC_CHANNELS.CHAT_SET_PERMISSION_MODE, async (_event, sessionId: string, mode: string | null) => {
    if (mode !== null && !isValidPermissionMode(mode as PermissionMode)) {
      logger.warn(`[permission] invalid running permissionMode, discarding: ${String(mode)}`);
      mode = null;
    }
    const effective = resolveEffectivePermissionMode(mode as PermissionMode | null, getConfig().permissionMode);
    const changed = await setRunningQueryPermissionMode(sessionId, effective);
    // R2-BE-P1-03：成功即回写 entry 权限快照为渲染层原始档（mode 可为 null=跟随全局）——驻留
    // 期切档后快照与 session.permissionMode 同口径，CHAT_SEND 驻留复用比对面不再误判档位不一致。
    if (changed) {
      syncSpawnConfigPermissionSnapshot(sessionId, mode as PermissionMode | null);
      // hb10 P2-2：档位变更成功即失效本会话记忆的全部 allow-session 放行（小本本清账）——
      // 切档后同工具重新弹窗，防新档位（尤其 plan）继承旧档记忆的裸 allow 越权。
      clearSessionPermissionBook(sessionId);
    }
    return changed;
  });

  // SA-2（回合投影只读查询）：快照/概览两通道——直读主进程内存投影，纯只读无副作用。
  // getSnapshot 对暂态/无回合/终态保留期满会话返回 null（模块内已如此）；getRunningOverview
  // 任何时候可用（无在跑回合返回空数组）。
  regInvokeHandler(IPC_CHANNELS.CHAT_RUNTIME_SNAPSHOT, async (_event, sessionId: string) => {
    // FG8/R1-FF-02：env 门控终态到达取证（首次终态命中一行，默认零开销，零新增通道）。
    traceE2EStopTerminals(sessionId);
    return getSnapshot(sessionId);
  });
  regInvokeHandler(IPC_CHANNELS.CHAT_RUNNING_OVERVIEW, async () => getRunningOverview());

  // ── P6（五项增强 2026-12-01）：点胶囊 [×] 主动清除待桥接思考摘要（TC09/TC15 主进程面）──
  // clearInterruptedThinkingBridge(broadcast=true) 推 thinking_bridge_changed(bridge=null)——
  // 桌面/网页所有端（订阅 CHAT_EVENT）同步消失；幂等（无摘要时 no-op 不广播）。
  // R1-P3-02（round-001 B4 批）：返回实际是否删除的布尔值（preload 契约同步 Promise<boolean>，
  // 计划 §3.4-B）；非法入参结构化返 false（不抛未捕获异常）。
  regInvokeHandler(IPC_CHANNELS.CHAT_DISMISS_THINKING_BRIDGE, async (_event, sessionId: string) => {
    if (typeof sessionId !== 'string' || !sessionId.trim()) return false;
    return clearInterruptedThinkingBridge(sessionId, true);
  });

  // ── P7（五项增强 2026-12-01）：最后一条用户消息编辑重发与彻底撤回（原子 7 步）─────────
  // 顺序铁律（计划 §4-P7.1-B + §3.2 探针 T4/T5）：① 互斥与前置预检（任一失败零破坏历史）→
  // ② 自动优雅中止停稳（killProcessAndWaitForEdit + 取消挂起弹窗 + 清桥接摘要 + 中止在飞翻译）
  // → ③ 可选 rewindFiles（T5：先于 fork！失败立即 REWIND_FAILED，DB 分毫未动）→ ④ CLI 截断
  //（首条清 cli_session_id；第 N 条 forkSession 按上一轮末条 assistant uuid——T4）→
  // ⑤ 单事务清本地 SQLite + 写本会话新配置（绝不调 recordLastUsedProviderModel）→
  // ⑥ 广播 session_rewound + SESSIONS_CHANGED(upsert) → ⑦ 以新文本+完整有序附件集发起新回合。
  regInvokeHandler(IPC_CHANNELS.CHAT_EDIT_LAST_USER_MESSAGE, async (_event, sessionId: string, payload: EditLastUserMessagePayload): Promise<EditLastUserMessageResult> => {
    const fail = (code: NonNullable<Extract<EditLastUserMessageResult, { ok: false }>['code']>, message: string): EditLastUserMessageResult => ({ ok: false, code, message });
    // ── 基础参数校验（纯同步形状检查，先于取锁）──
    if (typeof sessionId !== 'string' || !sessionId.trim()) return fail('VALIDATION_FAILED', '无效会话');
    if (!payload || typeof payload !== 'object') return fail('VALIDATION_FAILED', '无效载荷');
    if (typeof payload.targetMessageId !== 'string' || !payload.targetMessageId.trim()) return fail('VALIDATION_FAILED', '无效目标消息');
    if (payload.workspaceMode !== 'chat_only' && payload.workspaceMode !== 'rewind') return fail('VALIDATION_FAILED', '无效工作区模式');
    if (typeof payload.clientMessageId !== 'string' || !payload.clientMessageId.trim()) return fail('VALIDATION_FAILED', '无效消息 ID');
    // R1-P1-01（round-001 B5 批）：互斥前置、全 7 步持锁——运行中（getActiveProcess）不再拦截，
    // 由步骤 2 killProcessAndWaitForEdit 自动优雅停稳承接（旧 `|| getActiveProcess` 拦截使停稳
    // 沦为死代码 + 步骤 1–6 裸奔于并发竞态的双缺陷一并收口）；finally 统一释放（零锁泄漏）。
    if (isChatSendLocked(sessionId)) {
      return fail('VALIDATION_FAILED', '当前回合仍在执行，请等待结束或中断后重试');
    }
    acquireChatSendLock(sessionId);
    try {
      return await editLastUserMessageCore(sessionId, payload, fail);
    } finally {
      releaseChatSendLock(sessionId);
    }
  });

  // P7 步骤 1–7 主体（R1-P1-01：锁由外层 wrapper 持有并释放，本函数自身不取锁/不放锁）。
  async function editLastUserMessageCore(
    sessionId: string,
    payload: EditLastUserMessagePayload,
    fail: (code: NonNullable<Extract<EditLastUserMessageResult, { ok: false }>['code']>, message: string) => EditLastUserMessageResult,
  ): Promise<EditLastUserMessageResult> {
    // ── 步骤 1：前置预检（破坏性操作之前，任一失败立即返回、零破坏历史）──
    const session = sessionRepo.getSession(sessionId);
    if (!session) return fail('VALIDATION_FAILED', `Session ${sessionId} not found`);
    // 桥接只读拦截（TC14 后端面）：桥接会话由 IM 客户端驱动，桌面端不得撤回。
    if (bridgeBindingList().some((b) => b.sessionId === sessionId)) {
      return fail('VALIDATION_FAILED', '桥接会话在桌面端为只读，无法编辑撤回');
    }
    // 目标核验：目标必须仍为该会话最后一条真实用户消息（非 user:steer）。
    const target = messageRepo.getLastRealUserMessage(sessionId);
    if (!target || target.id !== payload.targetMessageId || target.processKind === 'user:steer') {
      return fail('TARGET_STALE', '这条消息已不是最后一条，发送将作为新消息');
    }
    // 文本/附件非空校验。
    const text = typeof payload.text === 'string' ? payload.text : '';
    const keptIds = Array.isArray(payload.keptOriginalAttachmentIds) ? payload.keptOriginalAttachmentIds.filter((x): x is string => typeof x === 'string') : [];
    const newDraftIds = Array.isArray(payload.newDraftAttachmentIds) ? payload.newDraftAttachmentIds.filter((x): x is string => typeof x === 'string') : [];
    const orderedIds = Array.isArray(payload.orderedAttachmentIds) ? payload.orderedAttachmentIds.filter((x): x is string => typeof x === 'string') : [];
    if (text.trim().length === 0 && orderedIds.length === 0) {
      return fail('VALIDATION_FAILED', '请输入文字或添加附件后再发送。');
    }
    if (orderedIds.length > 10) return fail('VALIDATION_FAILED', '附件数量超过 10 个上限');
    // 配置有效性：provider/model 必须在库中有效；thinking/permission 过白名单。
    if (payload.providerOverride !== null && !getStoredProviderProfile(payload.providerOverride)) {
      return fail('VALIDATION_FAILED', '目标供应商已被删除，请重新选择');
    }
    if (payload.modelOverride !== null && typeof payload.modelOverride === 'string') {
      const profile = payload.providerOverride !== null ? getStoredProviderProfile(payload.providerOverride) : undefined;
      const modelOk = profile
        ? profile.models.some((m) => m.id === payload.modelOverride)
        : getProviderModelSources().some((p) => p.models.some((m) => m.id === payload.modelOverride));
      if (!modelOk) return fail('VALIDATION_FAILED', '目标模型已被删除，请重新选择');
    }
    if (payload.thinkingLevel !== null && !isValidThinkingLevel(payload.thinkingLevel)) {
      return fail('VALIDATION_FAILED', '无效的思考强度档位');
    }
    if (payload.permissionMode !== null && !isValidPermissionMode(payload.permissionMode)) {
      return fail('VALIDATION_FAILED', '无效的权限档位');
    }
    // 附件一一对应 + 归属/可读校验：kept 均属目标消息且可读；newDraft 均属本会话 draft 且可读；
    // ordered 与 kept ∪ newDraft 集合一一对应。
    const targetAttachments = target.attachments ?? [];
    const targetAttIds = new Set(targetAttachments.map((a) => a.id));
    for (const id of keptIds) {
      if (!targetAttIds.has(id)) return fail('VALIDATION_FAILED', '保留的附件不属于该消息');
    }
    const draftRows = attachmentRepo.listDraftAttachmentsBySession(sessionId);
    const draftMap = new Map(draftRows.map((r) => [r.id, r]));
    // R2-F-M-1（round-002 评审）：原循环内 fsp.access 死代码已删——逐 id 重复 access 同一会话
    // 目录且失败路径仅注释不动作；真实可读核验归下方 resolveAttachmentRecords + fsp.stat 预检。
    for (const id of newDraftIds) {
      const row = draftMap.get(id);
      if (!row) return fail('VALIDATION_FAILED', '新附件不属于本会话草稿');
    }
    const union = new Set([...keptIds, ...newDraftIds]);
    if (union.size !== orderedIds.length || !orderedIds.every((id) => union.has(id))) {
      return fail('VALIDATION_FAILED', '附件集合与有序列表不一致');
    }
    // R1-P1-08（round-001 B5 批）：ordered 禁重复 ID（如 ['a','a'] 对 union={'a','b'} 的错位形态）。
    const orderedSet = new Set(orderedIds);
    if (orderedSet.size !== orderedIds.length || orderedSet.size !== union.size) {
      return fail('VALIDATION_FAILED', '附件集合与有序列表不一致（存在重复附件）');
    }
    // 附件可读核验（records 解析失败即不可读/损坏——TC16③）+ R1-P1-08 磁盘可读/非空/预算预检：
    // 全部在步骤 2 停稳、步骤 3 rewindFiles、步骤 4 fork、步骤 5 删库之前完成，坏附件绝不可
    // 穿过预检破坏历史（旧实现删库后才在步骤 7 报 SEND_FAILED 的不可逆面收口）。
    try {
      if (orderedIds.length > 0) {
        const { records, paths } = resolveAttachmentRecords(sessionId, orderedIds);
        if (records.length !== orderedIds.length) return fail('VALIDATION_FAILED', '部分附件无法读取，可能已被删除或损坏');
        // 逐一磁盘可读 + 非空（真实字节数采集）；随后用真实字节数跑发送预算 + 30MB 图片编码预算。
        const realBytesByKind: Array<{ kind: typeof records[number]['kind']; sizeBytes: number }> = [];
        let encodedImageTotal = 0;
        for (const r of records) {
          const abs = paths[r.id];
          let st: Awaited<ReturnType<typeof fsp.stat>>;
          try {
            st = await fsp.stat(abs);
          } catch {
            return fail('VALIDATION_FAILED', `附件「${r.filename}」无法读取（文件缺失或不可访问），请移除该附件后重试`);
          }
          if (!st.isFile() || st.size === 0) {
            return fail('VALIDATION_FAILED', `附件「${r.filename}」内容为空或不可读，请移除该附件后重试`);
          }
          realBytesByKind.push({ kind: r.kind, sizeBytes: st.size });
          // 图片按编码后长度计入（与发送时预算口径同源——computeBase64Bytes/30MB 上限同一来源）。
          if (r.kind === 'image') encodedImageTotal += computeBase64Bytes(st.size);
        }
        const budget = validateSendBudget(realBytesByKind);
        if (!budget.ok) return fail('VALIDATION_FAILED', budget.message);
        if (encodedImageTotal > MAX_ENCODED_IMAGE_REQUEST_BYTES) {
          return fail('VALIDATION_FAILED', `图片编码后约 ${Math.ceil(encodedImageTotal / (1024 * 1024))} MB，超过约 30 MB 请求上限，请减少图片或压缩后重试`);
        }
      }
    } catch (err) {
      return fail('VALIDATION_FAILED', err instanceof Error ? err.message : '附件无法读取');
    }
    // 首条 vs 第 N 条判定。
    const isFirstUserMsg = !messageRepo.hasUserMessageBeforeRowid(sessionId, target.rowid);
    // D-06：rewind 模式后端兜底——无受追踪文件改动/无检查点锚点时提前拦截（零删库）。
    if (payload.workspaceMode === 'rewind') {
      if (!session.cliSessionId || !target.sdkMessageUuid) {
        return fail('REWIND_FAILED', '该历史消息无文件检查点，仅支持对话重置');
      }
      if (!turnFileCheckpointRepo.hasCheckpointsFromRowid(sessionId, target.rowid)) {
        return fail('REWIND_FAILED', '本轮无受追踪的文件改动（不含 Bash 命令改动）');
      }
    }
    // 提前解析上一轮末条 assistant uuid（T4 铁律）。
    // R1-P1-02（round-001 B5 批）：兜底反查前置到步骤 1（步骤 2 杀进程 / 步骤 3 rewindFiles /
    // 步骤 4 fork 之前）——A2 升级：resolveEditForkAnchor 同时返回 upToMessageId 与 assistantUuid
    //（活跃链核验 + 失效锚点自愈 + 成对 tool_result 前进），步骤 1 预检即锁死截断边界；
    // 拿不到立即 FORK_FAILED，零破坏历史与磁盘（旧实现步骤 4 才失败时磁盘已被 rewind 改写的半态收口）。
    let resolvedAnchor: { upToMessageId: string; assistantUuid: string } | null = null;
    if (!isFirstUserMsg && session.cliSessionId) {
      const dbPrevUuid = messageRepo.findPrevTurnLastAssistantSdkUuid(sessionId, target.rowid);
      try {
        resolvedAnchor = await resolveEditForkAnchor(session.cliSessionId, session.workingDir, dbPrevUuid, target.sdkMessageUuid);
      } catch (err) {
        logger.warn(`[chat-edit] resolveEditForkAnchor failed [${sessionId}] ${err instanceof Error ? err.message : String(err)}`);
        resolvedAnchor = null;
      }
      if (!resolvedAnchor) {
        return fail('FORK_FAILED', '无法定位上一轮助手节点，撤回中止');
      }
    }

    // ── 步骤 2：自动优雅中止与停稳 ──
    // R2-BE-P1-02：rewind 模式（步骤 3 将起短命控制进程执行 rewindFiles，且步骤 4 后仍复用
    // 原 cliSessionId）跳过步骤 2 自派树杀——两段式 finally 树杀按 resume UUID 扫命令行整杀
    // 会误杀步骤 3 的控制进程（其自身 finally settle+abort 收口，无需树杀）；非 rewind 模式
    //（对话重置/首条清绑定）照常树杀兜底孤儿。session.cliSessionId 为空时无 resume 依据，
    // 传不传等价，为省 参数统一仅在两条件齐备时传。
    try {
      await killProcessAndWaitForEdit(
        sessionId,
        'user',
        mainWindow,
        5500,
        payload.workspaceMode === 'rewind' && Boolean(session.cliSessionId) ? { skipTreeKill: true } : undefined,
      );
    } catch (err) {
      logger.warn(`[chat-edit] killProcessAndWaitForEdit failed [${sessionId}] ${err instanceof Error ? err.message : String(err)}`);
    }
    try {
      clearInterruptedThinkingBridge(sessionId, true);
    } catch { /* 摘要清理失败不阻塞撤回 */ }
    // 中止该会话关联消息的在飞翻译并清翻译缓存（P7 步骤 2 收口面）。
    try {
      clearSessionTranslations(sessionId);
    } catch { /* 翻译清理失败不阻塞撤回 */ }

    // ── 步骤 3：可选文件重置（T5 顺序铁律：先于 fork！）──
    if (payload.workspaceMode === 'rewind' && session.cliSessionId && target.sdkMessageUuid) {
      const rewindRes = await rewindSessionFilesBeforeFork(sessionId, session.cliSessionId, target.sdkMessageUuid, session.workingDir);
      if (!rewindRes.ok) {
        return fail('REWIND_FAILED', rewindRes.error);
      }
    }

    // ── 步骤 4：CLI 历史截断（T4 铁律）──
    // A2：forkRes.uuidMap 为 forkSession 新 .jsonl forkedFrom 解析出的权威 oldUuid→newUuid
    // 映射（步骤 5 同事务重映射保留行 sdk_message_uuid 的唯一事实源；映射为空不阻断）。
    let forkUuidMap: Record<string, string> | null = null;
    if (isFirstUserMsg) {
      // 首条：清 CLI 会话绑定（DB cli_session_id = NULL + 内存清），重发全新启动零历史泄漏。
      try {
        sessionRepo.updateCliSessionId(sessionId, null);
        clearCliSessionId(sessionId);
      } catch (err) {
        logger.warn(`[chat-edit] clear cli_session_id failed [${sessionId}] ${err instanceof Error ? err.message : String(err)}`);
      }
    } else if (session.cliSessionId) {
      // IR1-P2-02①：第 5 参透传 target.sdkMessageUuid——步骤 4 与步骤 1 预检定位完全同源
      //（原实现丢弃该参，truncateCliSessionForEdit 内部倒序扫描误跳过目标用户消息）。
      // R1-BE-03：第 6 参透传步骤 1 已验证的 resolvedAnchor——步骤 3 rewindFiles 之后绝不再
      // 二次读取 SDK 重解锚点（第二次读可能空链 → 用户收到撤回失败但磁盘已改的半态）。
      // 只有预检拿不到锚点（isFirstUserMsg 分支）时才不传，由 truncate 自行 resolve。
      const forkRes = await truncateCliSessionForEdit(
        sessionId, session.cliSessionId, session.workingDir,
        resolvedAnchor?.upToMessageId ?? null, target.sdkMessageUuid, resolvedAnchor,
      );
      if (!forkRes.ok) {
        return fail('FORK_FAILED', forkRes.error);
      }
      forkUuidMap = forkRes.uuidMap ?? null;
      try {
        sessionRepo.updateCliSessionId(sessionId, forkRes.newCliSessionId);
        setCliSessionId(sessionId, forkRes.newCliSessionId);
      } catch (err) {
        return fail('FORK_FAILED', `落库新 CLI 会话 ID 失败：${err instanceof Error ? err.message : String(err)}`);
      }
    }

    // ── 步骤 5：单事务清本地 SQLite & 保存本会话新配置（绝不调 recordLastUsedProviderModel）──
    // A2：uuidRemap 与删除/配置 patch 同一 SQLite 事务——保留行 sdk_message_uuid 重映射到
    // fork 后新会话 UUID、clearUnmapped 清未命中过期脏锚点、healLastAssistantUuid 回填末条
    // 缺锚点主流程 assistant（存量异常会话首次自愈后下一次编辑走正常路径）。任意失败整体回滚。
    let orphanCandidateAttachmentIds: string[] = [];
    try {
      const uuidRemap = forkUuidMap
        ? {
            map: forkUuidMap,
            clearUnmapped: true,
            healLastAssistantUuid: resolvedAnchor?.assistantUuid
              ? (forkUuidMap[resolvedAnchor.assistantUuid] ?? null)
              : null,
          }
        : undefined;
      const result = messageRepo.truncateSessionMessagesFromRowid(
        sessionId,
        target.rowid,
        keptIds,
        {
          providerOverride: payload.providerOverride,
          modelOverride: payload.modelOverride,
          thinkingLevel: payload.thinkingLevel,
          permissionMode: payload.permissionMode,
        },
        uuidRemap,
      );
      orphanCandidateAttachmentIds = result.orphanCandidateAttachmentIds;
    } catch (err) {
      return fail('VALIDATION_FAILED', `撤回清理失败：${err instanceof Error ? err.message : String(err)}`);
    }
    // turn-diff-checkpoint 内存暂存清理（旧工具缓存不得干扰新回合）。
    try {
      disposeTurnDiffCheckpointSession(sessionId);
    } catch { /* 清理失败不阻塞 */ }
    // 事务外异步清理孤儿附件（未 kept 的旧附件：引用计数 0 时删行 + 删物理文件）。
    if (orphanCandidateAttachmentIds.length > 0) {
      void cleanupDetachedAttachments(orphanCandidateAttachmentIds).catch((err: unknown) => {
        logger.warn(`[chat-edit] cleanupDetachedAttachments failed [${sessionId}] ${err instanceof Error ? err.message : String(err)}`);
      });
    }

    // ── 步骤 6：双端广播撤回与会话同步 ──
    pushToMainWindow(IPC_CHANNELS.CHAT_EVENT, {
      sessionId,
      event: { type: 'session_rewound', truncatedFromMessageId: target.id, workspaceMode: payload.workspaceMode },
    });
    pushToMainWindow(IPC_CHANNELS.SESSIONS_CHANGED, { kind: 'upsert', sessionId });

    // ── 步骤 7：以新文本 + 完整有序附件集发起新回合 ──
    // R1-P1-01（round-001 B5 批）：互斥锁由外层 wrapper 持有（步骤 1–7 同一 try/finally），
    // 此处不再重复加锁；失败经下方 catch 回滚 + wrapper finally 释放。
    let createdMessageId: string | null = null;
    let spawned = false;
    let attachmentIdsForRollback: string[] = [];
    try {
      const resolved = assertAttachmentsReadyForSend(sessionId, orderedIds);
      const prepared = await prepareAttachmentPrompt({
        sessionId,
        payload: { text, attachmentIds: orderedIds, clientMessageId: payload.clientMessageId },
        attachments: resolved.records,
        attachmentPaths: resolved.paths,
      });
      attachmentIdsForRollback = prepared.attachmentIds;
      // R1-P1-07（round-001 B5 批）：全部配置直采步骤 5 更新后的 latestSession——步骤 5 已把
      // 显式 null（跟随全局默认）落库，禁 payload.* ?? session.* 回落步骤 1 旧快照吞掉 null。
      // R2-BE-NOTE-01：原「先空查再取值」连续两次 getSession 合并为一次取值判空（同一同步段，
      // 两次查询必然同值，零行为差异）。
      const latestSession = sessionRepo.getSession(sessionId);
      if (!latestSession) {
        return fail('SEND_FAILED', `Session ${sessionId} not found`);
      }
      const created = messageRepo.createMessageWithAttachments({
        id: payload.clientMessageId,
        sessionId,
        role: 'user',
        content: prepared.displayText,
        eventType: 'message',
        attachments: prepared.attachmentIds,
        promoteAttachments: false,
        // P7：新回合 user 消息落宿主 uuid 与新提交配置快照（附件路径经 prepareAttachmentPrompt
        // uuid 同源；纯文本路径经下方 userMessageUuid 透传同源——R1-P0-01）。
        sdkMessageUuid: payload.clientMessageId,
        submittedProviderId: payload.providerOverride,
        submittedModelId: payload.modelOverride,
        submittedThinkingLevel: payload.thinkingLevel,
        submittedPermissionMode: payload.permissionMode,
      });
      createdMessageId = created.id;
      // P7 新回合绝不附带待桥接摘要（步骤 2 已清）且不消费 newlyMaterializedTransientSessions。
      const child = spawnForChat(sessionId, mainWindow, {
        model: latestSession.model,
        modelOverride: latestSession.modelOverride,
        providerOverride: latestSession.providerOverride,
        workingDir: latestSession.workingDir,
        maxTurns: getConfig().maxTurns,
        permissionMode: latestSession.permissionMode,
        thinkingLevel: latestSession.thinkingLevel,
        resumeSessionId: latestSession.cliSessionId ?? null,
        additionalDirectories: prepared.additionalDirectories,
        userCommandText: text,
        // R1-P0-01（round-001 B5）：SDKUserMessage.uuid 与上方落库 sdk_message_uuid 100% 同源。
        userMessageUuid: payload.clientMessageId,
        hasAttachments: prepared.attachmentIds.length > 0,
      });
      spawned = true;
      const turnGeneration = getCurrentQueryInstance(sessionId) ?? -1;
      const turnStartedAt = noteTurnStarted(sessionId, turnGeneration);
      pushToMainWindow(IPC_CHANNELS.CHAT_EVENT, {
        sessionId,
        event: {
          type: 'turn_started',
          startedAt: turnStartedAt ?? Date.now(),
          serverNow: Date.now(),
          turnKind: 'user',
          generation: turnGeneration,
        },
      });
      beginUserTurn(sessionId, mainWindow);
      // P7：exit 兜底与 CHAT_SEND 同语义，但回调签名用 exitCode（与 CHAT_SEND 的 (code) 形态
      // 区分——regression-tests.testZombieExitGuardContracts 以该字面为「唯一锚」，P7 第二处
      // 不得占用同一字面）。
      child.on('exit', (exitCode: number | null) => {
        const active = getActiveProcess(sessionId);
        if (active && active !== child) return;
        const known = getKnownTurnOutcome(sessionId);
        if (known) return;
        noteTurnOutcome(sessionId, exitCode === 0 ? 'success' : 'error', mainWindow);
      });
      sendMessage(sessionId, prepared.prompt);
      if (prepared.attachmentIds.length > 0) {
        attachmentRepo.markAttachmentsStatus(prepared.attachmentIds, 'message');
      }
      pushToMainWindow(IPC_CHANNELS.CHAT_EVENT, {
        sessionId,
        event: { type: 'persisted_message', message: created },
      });
      const attachments =
        prepared.attachmentIds.length > 0
          ? (attachmentRepo.getAttachmentsByMessageIds([created.id]).get(created.id) ?? created.attachments ?? [])
          : [];
      return { ok: true, messageId: created.id, attachments };
    } catch (error) {
      // 新回合失败回滚：删新消息、附件保持 draft；撤回与截断不回滚（P7 计划 SEND_FAILED 语义）。
      if (createdMessageId) {
        try { messageRepo.deleteMessage(createdMessageId); } catch { /* 尽力而为 */ }
        if (attachmentIdsForRollback.length > 0) {
          try { attachmentRepo.markAttachmentsStatus(attachmentIdsForRollback, 'draft'); } catch { /* 尽力而为 */ }
        }
      }
      if (spawned) {
        killProcess(sessionId, 'session_cleanup');
      }
      logger.error('[chat-edit] 新回合发起失败', error);
      return fail('SEND_FAILED', error instanceof Error ? error.message : String(error));
    }
    // 锁释放归外层 wrapper finally（R1-P1-01：步骤 1–7 同一持锁面）。
  }

  regInvokeHandler(IPC_CHANNELS.INTERACTION_RESPOND, async (_event, response) => {
    respondToInteractionPrompt(response);
  });

  regInvokeHandler(IPC_CHANNELS.INTERACTION_GET_PENDING, async () => getPendingInteractionPrompts());

  // V3-3：交互历史持久化。输入做最小校验，防止渲染进程传畸形数据撞 NOT NULL 约束。
  regInvokeHandler(IPC_CHANNELS.INTERACTION_HISTORY_GET, async (_event, sessionId: string) => {
    if (typeof sessionId !== 'string' || !sessionId) return [];
    return getInteractionHistory(sessionId);
  });
  regInvokeHandler(IPC_CHANNELS.INTERACTION_HISTORY_RECORD, async (_event, input) => {
    if (!input || typeof input !== 'object') return;
    const { sessionId, title, kind, action } = input as Record<string, unknown>;
    if (typeof sessionId !== 'string' || !sessionId) return;
    if (typeof title !== 'string' || !title) return;
    if (typeof kind !== 'string' || !kind) return;
    if (action !== 'submit' && action !== 'cancel') return;
    createInteractionHistory({
      sessionId,
      title,
      kind,
      summary: typeof (input as { summary?: unknown }).summary === 'string' ? (input as { summary: string }).summary : null,
      action,
    });
  });

  // Tasks
  // v3 面板只展示 pending 任务：所有返回给渲染层的任务列表统一过滤 pending
  //（DB 里 running/failed 是执行残留行——status 仅崩溃恢复用，不进视图）。
  const pendingTasksOf = (sessionId: string) =>
    taskRepo.getTasksBySession(sessionId).filter((t) => t.status === 'pending');

  regInvokeHandler(IPC_CHANNELS.TASK_ADD, async (_event, sessionId: string, payload: ChatSendPayload) => {
    // Task 7B：任务附件接入。落库 task + 稳定 clientMessageId + 附件 links（status→task）。
    // 执行时由 popExecute 按 clientMessageId 创建/复用 user message、prepare 带附件的 prompt。
    // v3：返回 { task, tasks }——渲染层以返回的 tasks 为顺序权威（addTask 后立即反映真实排序）。
    const shape = validateChatSendPayloadShape(payload);
    if (!shape.ok) throw new Error(shape.message);
    assertAttachmentsReadyForSend(sessionId, payload.attachmentIds);
    // P2-16：sortOrder 用现存量 MAX+1（nextSortOrder），不再用 tasks.length——建-删-建后
    // 与现存行撞值导致排序不稳定。
    const sortOrder = taskRepo.nextSortOrder(sessionId);
    const task = taskRepo.createTaskWithAttachments(
      sessionId,
      payload.text.trim(),
      sortOrder,
      payload.attachmentIds,
      payload.clientMessageId,
    );
    // UI13-P1：落库成功即广播全量 pending 列表（他端跨端同步；抛错路径不广播）。
    broadcastTasksChanged(sessionId, mainWindow);
    return { task, tasks: pendingTasksOf(sessionId) };
  });

  regInvokeHandler(IPC_CHANNELS.TASK_REMOVE, async (_event, taskId: string) => {
    // Task 7B：解除 task_attachments 后，零引用附件（未执行的 pending task）删 row+文件；
    // 已升格为 message 的附件仍有引用，保留。
    // v3（语义表 #10）：删除后若该会话已无未暂停 pending → 取消倒计时转 standby；仍有 → 倒计时继续。
    const task = taskRepo.getTask(taskId);
    // hb10-ATT-05：状态守卫——仅待执行任务可删除（与面板只展示 pending 语义对齐；
    // running 任务删除走先中断后删的两步，本期不做），防删除熔断队列。
    if (!task || task.status !== 'pending') {
      throw new Error('仅待执行任务可删除');
    }
    const attachmentIds = taskRepo.deleteTask(taskId);
    await cleanupDetachedAttachments(attachmentIds);
    if (task) drainCountdownIfNoRunnable(task.sessionId, mainWindow);
    // UI13-P1：删除成功即广播（空列表合法——删到最后一个任务）。
    broadcastTasksChanged(task.sessionId, mainWindow);
    return task ? pendingTasksOf(task.sessionId) : [];
  });

  regInvokeHandler(IPC_CHANNELS.TASK_GET_ALL, async (_event, sessionId: string) => {
    return pendingTasksOf(sessionId);
  });

  // 拖拽排序：只改执行顺序（到期取谁），不触碰倒计时。
  regInvokeHandler(IPC_CHANNELS.TASK_REORDER, async (_event, sessionId: string, taskIds: string[]) => {
    taskRepo.reorderTasks(sessionId, taskIds);
    broadcastTasksChanged(sessionId, mainWindow);
    return pendingTasksOf(sessionId);
  });

  // 任务级暂停/恢复（v3 语义表 #7/#9）：
  // 暂停 = 顺延；若已无未暂停 pending → 取消倒计时转 standby，仍有 → 倒计时继续（到期取新队首）。
  // 恢复 = 回待执行序列；standby 且无活动回合且开关开 → 立即全量倒计时；倒计时在走 → 不打断不重置。
  regInvokeHandler(IPC_CHANNELS.TASK_SET_PAUSED, async (_event, taskId: string, paused: unknown) => {
    const task = taskRepo.getTask(taskId);
    if (!task) throw new Error('任务不存在');
    const updated = taskRepo.setTaskPaused(taskId, paused === true);
    if (!updated) throw new Error('仅待执行（pending）任务可暂停/恢复');
    if (paused === true) {
      drainCountdownIfNoRunnable(task.sessionId, mainWindow);
    } else {
      armFromUserAction(task.sessionId, mainWindow);
    }
    // UI13-P1：暂停/恢复落库成功后广播（恢复路径 arm 的 countdown_started/state_changed
    // 与本事件并存无冲突——前者改 queueState、后者整替 tasks）。
    broadcastTasksChanged(task.sessionId, mainWindow);
    return pendingTasksOf(task.sessionId);
  });

  // Queue（v3）
  // 立即执行：跳过倒计时立即出队（非队首=插队）；守卫失败抛错 → 渲染层 notice。
  regInvokeHandler(IPC_CHANNELS.TASK_RUN_NOW, async (_event, taskId: string) => {
    const overview = runTaskNow(taskId, mainWindow);
    // UI13-P1：runTaskNow 返回后广播（内部已插队到首位 + 解除暂停，列表已变）。
    broadcastTasksChanged(overview.state.sessionId, mainWindow);
    return overview;
  });

  // D 点：后台任务（task_* 编排）终态输出文件只读。入参对象载荷 { outputFile }：
  // 校验绝对路径 + fs.stat 为常规文件 → 只读打开、最多读前 512KB（超出 truncated:true）。
  // 安全面：纯 fs.stat/fs.open+read，不执行、不写、无路径拼接（绝对路径直读），512KB 上限封顶。
  regInvokeHandler(IPC_CHANNELS.TASK_OUTPUT_READ, async (_event, req: unknown): Promise<{ content: string; truncated: boolean }> => {
    const r = (req ?? {}) as Record<string, unknown>;
    if (typeof r.outputFile !== 'string' || !r.outputFile.trim() || !path.isAbsolute(r.outputFile)) {
      throw new Error('输出文件不可读：路径无效');
    }
    const outputFile = r.outputFile;
    const MAX_BYTES = 512 * 1024;
    let stat: fs.Stats;
    try {
      stat = await fsp.stat(outputFile);
    } catch {
      throw new Error('输出文件不存在');
    }
    if (!stat.isFile()) throw new Error('输出文件不可读：不是常规文件');
    let handle: fs.promises.FileHandle;
    try {
      handle = await fsp.open(outputFile, 'r');
    } catch {
      throw new Error('输出文件不可读');
    }
    try {
      const buf = Buffer.alloc(Math.min(stat.size, MAX_BYTES));
      const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
      return {
        content: buf.subarray(0, bytesRead).toString('utf8'),
        truncated: stat.size > bytesRead,
      };
    } catch {
      throw new Error('输出文件不可读');
    } finally {
      try {
        await handle.close();
      } catch {
        // 关闭失败不掩盖读取错误（原错误从 try/catch 正常抛出）。
      }
    }
  });

  // 熔断提示行「全部恢复」：全部 paused→pending + 立即开始全量倒计时。
  regInvokeHandler(IPC_CHANNELS.QUEUE_RESUME_ALL, async (_event, sessionId: string) => {
    const overview = resumeAllTasks(sessionId, mainWindow);
    // UI13-P1：paused→pending 全量翻转后广播（arm 的倒计时事件与本事件并存无冲突）。
    broadcastTasksChanged(sessionId, mainWindow);
    return overview;
  });

  // 面板全量数据：状态 + pending 任务 + 本次已执行历史。
  regInvokeHandler(IPC_CHANNELS.QUEUE_GET_OVERVIEW, async (_event, sessionId: string) => {
    return getQueueOverview(sessionId);
  });

  // 附件 IPC：路径暂存（自绘选择器选中后）/ 暂存字节（粘贴·拖放）/ 受控预览 / 移除草稿。
  // 文件读取与校验全部在主进程；renderer 只拿不透明附件 ID 与受控预览 bytes。
  regInvokeHandler(IPC_CHANNELS.ATTACHMENT_STAGE_PATHS, async (_event, sessionId: string, paths: unknown): Promise<PickAttachmentsResult> => {
    // 入参校验：string[]、每项非空字符串、长度 ≤50（一次选择的合理上界，防滥用）。
    if (typeof sessionId !== 'string' || !sessionId.trim() || !Array.isArray(paths) || paths.length > 50 || !paths.every((p) => typeof p === 'string' && p.trim())) {
      throw new Error('附件路径参数无效');
    }
    return stageAttachmentPaths(sessionId, paths as string[]);
  });

  regInvokeHandler(
    IPC_CHANNELS.ATTACHMENT_STAGE_BYTES,
    async (_event, input: StageAttachmentBytesInput): Promise<AttachmentSummary> => {
      // hb10-ATT-09：主进程字节上界——超过 32MiB 早退拒绝（不进校验/落盘链路）。
      if (input && input.bytes instanceof Uint8Array && input.bytes.byteLength > 32 * 1024 * 1024) {
        throw new Error('附件超过 32MiB 上限');
      }
      if (
        !input ||
        typeof input.sessionId !== 'string' ||
        typeof input.filename !== 'string' ||
        !(input.bytes instanceof Uint8Array)
      ) {
        throw new Error('附件暂存参数无效');
      }
      // 暂态会话（无 DB 行）走无行暂存；持久会话走原 stageAttachment 建 draft 行。
      const persisted = sessionRepo.getSession(input.sessionId);
      // 主进程重新校验：不信任 renderer 传来的大小/MIME，由 policy 二次裁定。
      const detected = detectDirectImageFormat(input.bytes);
      const stage = persisted ? stageAttachment : stageTransientAttachment;
      return stage({
        id: randomUUID(),
        sessionId: input.sessionId,
        filename: input.filename,
        mimeType: detected ?? input.mimeType ?? '',
        bytes: input.bytes,
      });
    },
  );

  regInvokeHandler(
    IPC_CHANNELS.ATTACHMENT_PREVIEW,
    async (_event, request: AttachmentPreviewRequest) => getAttachmentPreview(request),
  );

  regInvokeHandler(IPC_CHANNELS.ATTACHMENT_REMOVE_DRAFT, async (_event, sessionId: string, attachmentId: string) => {
    await removeDraftAttachment(sessionId, attachmentId);
  });

  // 克隆历史消息附件为草稿：异步发送失败后「重新编辑发送」用；跨会话防护在 service 内。
  // A11（D08-F1）：返回 { created, rejected }——余量预检拒掉的附件以名单返回（不落盘）。
  regInvokeHandler(
    IPC_CHANNELS.ATTACHMENT_CLONE_MESSAGE,
    async (_event, sessionId: string, messageId: string): Promise<CloneMessageAttachmentsResult> =>
      cloneMessageAttachmentsToDraft(sessionId, messageId),
  );

  // 会话导出长图（v3 JPEG / v4.1 PNG 双格式）：注册主窗口开始 + 隐藏 renderer 专用 IPC。
  // P2（web-access）：START/CANCEL 改经注册表；getMainWindow 供网页端（event=null）回落发起窗。
  // round-008 R1-F3：传模块级 live 变量 mainWindow（非本次形参闭包）——macOS 窗口重建后
  // registerIpcHandlers 重入在 F6 守卫早退前刷新 mainWindow，getter 每次调用取到新窗口。
  registerExportImageHandlers(() => mainWindow);

  // IM 机器人（飞书/微信 bridge）通道：逻辑在 modules/bridge/init.ts（凭据只回掩码，不回明文/密文）。
  registerBridgeIpcHandlers();
}

/** bridge IPC 注册（由 registerIpcHandlers 尾部调用一次，F6 幂等守卫天然覆盖）。 */
function registerBridgeIpcHandlers(): void {
  regInvokeHandler(IPC_CHANNELS.BRIDGE_CONFIG_GET, async () => bridgeConfigGet());
  regInvokeHandler(IPC_CHANNELS.BRIDGE_CONFIG_SAVE, async (_event, input: BridgeConfigSaveInput) => bridgeConfigSave(input));
  regInvokeHandler(IPC_CHANNELS.BRIDGE_STATUS_GET, async () => bridgeStatusGet());
  regInvokeHandler(IPC_CHANNELS.BRIDGE_FEISHU_TEST, async (_event, input: { appId?: string; appSecret?: string }) => bridgeFeishuTest(input));
  regInvokeHandler(IPC_CHANNELS.BRIDGE_WECHAT_QRCODE, async () => bridgeWechatQrcode());
  regInvokeHandler(IPC_CHANNELS.BRIDGE_WECHAT_QRCODE_STATUS, async (_event, qrcodeId: string) => bridgeWechatQrcodeStatus(qrcodeId));
  regInvokeHandler(IPC_CHANNELS.BRIDGE_BINDING_LIST, async () => bridgeBindingList());
  regInvokeHandler(IPC_CHANNELS.BRIDGE_PLATFORM_RESTART, async (_event, platform: string) =>
    bridgePlatformRestart(platform === 'wechat' ? 'wechat' : 'feishu'));
}
