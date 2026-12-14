// cli-shared.ts
// 公共工具函数：env 构造 / CliEvent 落库与回合去重。
// 被 sdk-backend.ts（默认后端）和 connection-tester.ts 复用。
//
// 这是从 process-manager.ts 提取的纯工具函数。process-manager.ts 的 spawn 入口
// 已删除（SDK 路径完全取代），但工具函数被 SDK 路径复用，故独立到此模块。

import type { CliInitEvent, CliSystemInitEvent, CliSystemInfoEvent, CliPermissionEvent, CliResultEvent, CliEvent, CliMessageEvent, CliMessageContentPart, CliAbortedEvent, CliErrorEvent } from '../../shared/types/cli';
import type { Message } from '../../shared/types/session';
import type { ThinkingLevel } from '../../shared/types/thinking';
import type { PermissionMode } from '../../shared/permission-resolver';
import { getConfig, DECRYPT_FAILED } from './config-manager';
import { resolveThinkingConfig } from '../../shared/thinking-resolver';
import { ENGINE_BACKGROUND_TOGGLE_ENV } from '../../shared/constants';
import { logger } from '../utils/logger';
import * as messageRepo from '../database/repositories/message-repo';
import * as sessionRepo from '../database/repositories/session-repo';
import { processKindFromPart, extractSubAgentTitle } from '../../shared/process-kind';
import { isDisplayableSystemInfo } from '../../shared/system-info';
import { isApiErrorAssistantText } from '../../shared/api-error-text';
import { isReasoningReplayApiError } from '../../shared/upstream-errors';
import { noteReasoningReplayError } from './reasoning-replay-auto-retry';
import { isErrorCliResult } from '../../shared/session-completion';
import { applySessionOverrideEnv } from '../../shared/session-model';

export interface SpawnOptions {
  model?: string;
  modelOverride?: string | null;
  /** 会话级供应商选用（ProviderProfile.id）；null/未设 = 用全局「最近使用」记忆。 */
  providerOverride?: string | null;
  workingDir?: string | null;
  maxTurns?: number;
  /** 每会话权限覆盖；null/未设 = 回落全局默认（config.permissionMode）。 */
  permissionMode?: PermissionMode | null;
  resumeSessionId?: string | null;
  /** 当前会话附件根目录等受控路径；合并进 SDK options.additionalDirectories，不覆盖 cwd。 */
  additionalDirectories?: string[];
  /** 每会话思考强度覆盖；null/未设=回落全局默认（config.defaultThinkingLevel）。 */
  thinkingLevel?: ThinkingLevel | null;
  /**
   * 原始用户命令文本（review-v2 P2）：带附件时 prompt 被转为 AsyncIterable，runQuery 无法从中反推
   * 命令名。调用方（ipc-handlers/task-queue）在 prepareAttachmentPrompt 前已知 payload.text，由此传入，
   * 供 /init 文件副作用诊断等命令判定使用。
   */
  userCommandText?: string;
  /**
   * 本回合是否带附件（N4）：CHAT_SEND 调用方按 prepared.attachmentIds 长度传入。
   * reasoning_replay 自动重试据此跳过带附件回合——重发载体是纯文本，照发会落一条
   * 无附件重复 user 行且模型看不到原图。
   */
  hasAttachments?: boolean;
}

// 会话当前实际模型的 spawn 覆盖（doc2 §5.1）：resolveSessionModel 的结果由调用方解析后传入。
// apiKey 可为空串（档案未配 key：baseUrl/model 仍生效，认证走外部登录态/环境）。
export interface SessionModelOverride {
  apiBaseUrl: string;
  apiKey: string;
  modelId: string;
}

// 构造注入子进程/SDK 的 env：apiKey + baseUrl + advancedJson.env 块展开。
// spawn 路径和 SDK 路径都复用此函数，确保第三方端点配置一致。
// override（会话当前实际模型）最后应用：供应商端点/密钥与 ANTHROPIC_MODEL +
// 四别名 ANTHROPIC_DEFAULT_*_MODEL 全部钉到当前实际模型（唯一实际模型原则·第一层保险），
// 压过 advancedJson 里可能残留的旧映射 env。
export function buildSpawnEnv(override?: SessionModelOverride | null): Record<string, string> {
  const config = getConfig();
  const env: Record<string, string> = { ...process.env as Record<string, string> };

  // hb10 P2-4：解密失败哨兵按空处理（与损坏前注入行为一致），哨兵串不得注入 ANTHROPIC_API_KEY。
  if (config.apiKey && config.apiKey !== DECRYPT_FAILED) {
    env.ANTHROPIC_API_KEY = config.apiKey;
  }

  const baseUrl = config.apiBaseUrl?.trim();
  if (baseUrl && baseUrl !== 'https://api.anthropic.com') {
    env.ANTHROPIC_BASE_URL = baseUrl;
  }

  if (config.advancedJson && config.advancedJson !== '{}') {
    try {
      const advanced = JSON.parse(config.advancedJson) as Record<string, unknown>;
      // P2-6：不再把 advancedJson **顶层**字符串键当 env 注入——顶层是 settings 语义
      //（permissions/hooks/env 等字段，经 settings 投影通道生效），把 HOME/PATH 级键当 env
      // 展开既与投影通道语义分叉，也给误配置开了覆盖关键变量的口子。env 只认 advanced.env 块。
      const envBlock = advanced.env;
      if (envBlock && typeof envBlock === 'object' && !Array.isArray(envBlock)) {
        for (const [key, value] of Object.entries(envBlock as Record<string, unknown>)) {
          if (typeof value === 'string') {
            env[key] = value;
          }
        }
      }
    } catch {
      logger.warn('Failed to parse advancedJson for env injection');
    }
  }

  // 全局默认思考强度 env 注入：随 buildSpawnEnv 进入 SDK 的 Options.env 生效（本文件头所述
  // spawn CLI fallback 已删除）。注意 settings.env 是更高优先级通道（buildClaudeLinkSettingsBlock
  // 注入的键会压过此处），且可能被 ~/.claude/settings.json 的 env 块覆盖。
  // medium 不注入以尊重用户配置。effort 值严格匹配 EffortLevel 枚举。
  const level = config.defaultThinkingLevel;
  if (level !== 'medium') {
    const result = resolveThinkingConfig(level);
    if (result.effort) {
      env.CLAUDE_EFFORT = result.effort;
    }
  }

  // 引擎后台请求六开关（OPT-10：键列表收口到 shared/constants 单一常量，settings.env 通道同源）：
  // 勾选时注入 '1'，未勾选完全不注入（引擎默认）。
  // A3（2026-12-05 七项修复，D8）：subagentAlwaysBackground 开启时跳过注入
  // CLAUDE_CODE_DISABLE_BACKGROUND_TASKS——探针 D 铁证：该键注入会让 CLI 从 Agent schema
  // 剥离 run_in_background 且 PreToolUse 注入失效。启用=不注入该禁用键，严禁赋 '0'
  //（引擎按 env 存在/非空直判 truthy）。关闭态恢复尊重 disableBackgroundTasks 既有语义。
  for (const [envKey, configKey] of ENGINE_BACKGROUND_TOGGLE_ENV) {
    if (envKey === 'CLAUDE_CODE_DISABLE_BACKGROUND_TASKS' && config.subagentAlwaysBackground === true) {
      continue;
    }
    if ((config as unknown as Record<string, unknown>)[configKey] === true) {
      env[envKey] = '1';
    }
  }

  if (override) {
    // 连接三元组完整性：端点/密钥/模型的归一规则收口在 shared 纯函数，
    // 与 sdk-backend.buildClaudeLinkSettingsBlock（settings.env 通道）共用同一实现。
    applySessionOverrideEnv(env, override);
  }

  return env;
}

// 把 CliEvent 持久化到 DB（init 取 session_id；system 子类型分流落库；message 落各 part；result 兜底）。
export function persistCliEvent(sessionId: string, event: CliEvent): void {
  switch (event.type) {
    case 'init': {
      const initEvent = event as CliInitEvent;
      sessionRepo.updateCliSessionId(sessionId, initEvent.session_id);
      break;
    }

    case 'system': {
      const sysEvent = event as CliSystemInitEvent | CliSystemInfoEvent | CliPermissionEvent;
      if (sysEvent.subtype === 'init') {
        if (sysEvent.session_id) {
          sessionRepo.updateCliSessionId(sessionId, sysEvent.session_id);
        }
        break;
      }
      if (sysEvent.subtype === 'permission_denied' || sysEvent.subtype === 'permission_request') {
        const p = event as CliPermissionEvent;
        const toolName = p.tool_name ? `：${p.tool_name}` : '';
        messageRepo.createMessage({
          sessionId,
          role: 'system',
          content: p.message || (p.subtype === 'permission_request' ? `等待权限确认${toolName}` : `权限被拒绝${toolName}`),
          eventType: 'system',
          processKind: 'permission',
          toolUseId: p.tool_use_id ?? null,
        });
        break;
      }
      const info = event as CliSystemInfoEvent;
      // 问题 5：空文本 informational 不落库（每回合噪音「ℹ️ 系统提示」）。
      if (!isDisplayableSystemInfo(info.subtype, info.text)) break;
      const defaultText: Record<string, string> = {
        informational: '系统提示',
        compact_boundary: '上下文已达压缩边界',
        plugin_install: '插件安装',
        interaction_response: '用户已完成交互选择',
      };
      messageRepo.createMessage({
        sessionId,
        role: 'system',
        content: info.text || defaultText[info.subtype] || '系统提示',
        eventType: 'system',
        processKind: `system:${info.subtype}`,
      });
      break;
    }

    case 'message': {
      const msgEvent = event as CliMessageEvent;
      persistMessageParts(
        sessionId,
        msgEvent.content,
        msgEvent.role,
        msgEvent.parentToolUseId ?? null,
        // P7：主流程 SDK uuid 透传落库（子 agent 形态 parentToolUseId 非空时 uuid 无截断语义，
        // 原样随行不落锚点面——persistMessageParts 仅对 assistant 块写列，tool/user 行不落）。
        msgEvent.sdkMessageUuid ?? null,
      );
      break;
    }

    case 'stream_event':
      break;

    // SA-1/SA-2（turn-projection）：回合起止伴生信号——投影计时/取数载体，非对话历史。
    // 发射点直推 CHAT_EVENT、本就不经 forwardEvent 进此函数；显式跳过 case 自文档化，
    // 防未来有人把落库分流误加到这里。
    case 'turn_started':
    case 'turn_ended':
      break;

    case 'aborted': {
      // review-v2 §3.7：aborted 终态（用户中断/硬杀「已中断」——P3-1 统一文案 / 回合结束「回合已结束」）
      // 此前未落库——forwardEvent 推了 IPC 但 persistCliEvent 缺 case，导致重开会话后中断文本消失。
      const abortEvent = event as CliAbortedEvent;
      messageRepo.createMessage({
        sessionId,
        role: 'system',
        content: abortEvent.message,
        eventType: 'system',
        processKind: 'system:aborted',
      });
      break;
    }

    case 'error': {
      // hb10-ENG-12：error 事件落库（role:system，processKind 'system:error'，文案=事件文案）——
      // forwardEvent 推了 IPC 但此处缺 case，DB 无该行，重开会话看不到失败原因。
      const errorEvent = event as CliErrorEvent;
      messageRepo.createMessage({
        sessionId,
        role: 'system',
        content: errorEvent.message,
        eventType: 'system',
        processKind: 'system:error',
      });
      break;
    }

    case 'result': {
      const r = event as CliResultEvent;
      const text = r.result?.trim();
      if (!text) break;
      // F1：与 renderer 共用 isErrorCliResult 权威判定——错误 result（含缺失 subtype）不落库，
      // 避免把错误文案当成正常回答污染历史；error_during_execution（用户中断）不算错误、
      // 不经此拦截，是否落库由下方去重守卫决定。
      if (isErrorCliResult(r)) break;
      if (currentTurnHasMainFlowText(sessionId)) break;
      // Task 4 review P1-1：命令回合去重下沉到持久化层。SDK 对本地命令（/clear /usage 等）会同时
      // 返回 system:local_command_output（已由 persistLocalCommandOutput 落库为 system 消息）和
      // result.result（正文相同）。currentTurnHasMainFlowText 只查 assistant 正文，查不到 system
      // 消息，导致 result.result 再写一条 assistant 行 → DB 重复（重启后历史出现两条气泡）。
      // 此处与 renderer hasLocalCommandOutputMessage 同形判定（本回合内 system:local_command_output
      // 正文 trim 相同即跳过），保证 DB 与 renderer 用同一去重逻辑。
      if (currentTurnHasLocalCommandOutput(sessionId, text)) break;
      messageRepo.createMessage({
        sessionId, role: 'assistant', content: r.result, eventType: 'message', processKind: null,
      });
      break;
    }
  }
}

/** OPT-2 窄查询窗口（尾部 50 条、新→旧）。 */
const TURN_CHECK_WINDOW = 50;

/** OPT-2 补口（审计「设计缺陷：不绝对等价」）：窄查询窗口打满（返回条数=limit）且窗内未见
 *  user 边界时回落全量查询一次——重工具回合尾部 >50 条 assistant/tool 消息会把 user 标记
 *  推出窗外，「遇 user 即停」的回合窗口语义被破坏（假阴性）。窗口内已见 user、或窗口未满
 * （全量本就 ≤ limit）时不回落，保持窄查询快路径。
 *  排序契约：窄窗是新→旧（DESC）；回落全量 getMessagesBySession 是旧→新（ASC，历史回读
 *  顺序服务）——必须 .reverse() 反转后才符合本函数「新→旧遇 user 即停」的消费契约。 */
function turnCheckRows(sessionId: string): Message[] {
  const rows = messageRepo.getRecentMessagesForTurnCheck(sessionId, TURN_CHECK_WINDOW);
  if (rows.length === TURN_CHECK_WINDOW && !rows.some((m) => m.role === 'user')) {
    // B1 对抗二轮（邻接老 bug）：漏 .reverse() 时回落路径恒从最老消息起步（首条几乎必为
    // user）→ currentTurnHasMainFlowText 恒 false → result 文本重复落库，且 B1 的 fallback
    // 会把脚注盖到这条重复行上。
    return messageRepo.getMessagesBySession(sessionId).reverse();
  }
  return rows;
}

function currentTurnHasMainFlowText(sessionId: string): boolean {
  // OPT-2：窄查询只取尾部 50 条（新→旧），「遇 user 即停」语义不变；窗口打满未见 user 时
  // 回落全量一次（turnCheckRows，防 user 边界出窗的假阴性）。
  const rows = turnCheckRows(sessionId);
  for (const m of rows) {
    if (m.role === 'user') break;
    if (m.role === 'assistant' && m.eventType === 'message' && !m.parentAgentId) return true;
  }
  return false;
}

// Task 4 review P1-1：本回合内是否已有正文相同的 local_command_output 系统消息。
// 与 renderer hasLocalCommandOutputMessage 同形——只查最新用户消息之后，processKind
// system:local_command_output 且 content.trim() === text.trim()。命中则 result.result
// 不再重复落库（local_command_output 已是同一命令输出的权威落库）。
function currentTurnHasLocalCommandOutput(sessionId: string, text: string): boolean {
  const needle = text.trim();
  if (!needle) return false;
  // OPT-2：窄查询只取尾部 50 条（新→旧），「遇 user 即停」语义不变；窗口打满未见 user 时
  // 回落全量一次（turnCheckRows）。
  const rows = turnCheckRows(sessionId);
  for (const m of rows) {
    if (m.role === 'user') break;
    if (
      m.role === 'system' &&
      m.processKind === 'system:local_command_output' &&
      m.content?.trim() === needle
    ) {
      return true;
    }
  }
  return false;
}

export function normalizeToolResultContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((item) => {
        if (item && typeof item === 'object' && 'text' in item && typeof (item as { text?: unknown }).text === 'string') {
          return (item as { text: string }).text;
        }
        return JSON.stringify(item, null, 2);
      })
      .join('\n');
  }
  if (content === undefined || content === null) return '';
  return JSON.stringify(content, null, 2);
}

export function persistMessageParts(
  sessionId: string,
  parts: CliMessageContentPart[],
  role: 'user' | 'assistant',
  parentAgentId: string | null = null,
  sdkMessageUuid: string | null = null,
): void {
  for (const part of parts) {
    const processKind = processKindFromPart(part);
    if (part.type === 'text' && 'text' in part) {
      // API Error 文案以 assistant 正文形态落库（isError=false 会被当普通回复展示），
      // 命中谓词即标错误——仅限 assistant，user 正文不受影响。
      const isAssistantApiError = role === 'assistant' && isApiErrorAssistantText(part.text);
      // reasoning_replay 结构化标记 + 韧性层回合标记：命中共享谓词即通知自动重试模块。
      const isReasoningReplay = role === 'assistant' && isReasoningReplayApiError(part.text);
      if (isReasoningReplay) noteReasoningReplayError(sessionId);
      messageRepo.createMessage({
        sessionId, role, content: part.text, eventType: 'message',
        processKind, parentAgentId,
        // P7：每条主流程 assistant 块落库自身 SDKAssistantMessage.uuid（T4 forkSession 截断锚点）。
        sdkMessageUuid,
        isError: isAssistantApiError,
        apiErrorKind: isReasoningReplay ? 'reasoning_replay' : null,
      });
    } else if (part.type === 'tool_use') {
      messageRepo.createMessage({
        sessionId,
        role: 'assistant',
        content: JSON.stringify({ name: part.name, input: part.input }, null, 2),
        eventType: 'tool_use',
        processKind,
        parentAgentId,
        // 问题 6：Anthropic ToolUseBlock 主键是 id（非 tool_use_id）；优先取 id，否则 tool_use_id 兜底。
        toolUseId: part.id ?? part.tool_use_id ?? null,
        title: extractSubAgentTitle(part),
        // P7：tool_use 块同属该 SDKAssistantMessage——同块 uuid（T4「最后一条 assistant uuid」
        // 口径要求 tool 块也带锚点，否则以 tool_use 收尾的回合查不到锚点）。
        sdkMessageUuid,
      });
    } else if (part.type === 'server_tool_use') {
      messageRepo.createMessage({
        sessionId,
        role: 'assistant',
        content: JSON.stringify({ name: part.name, input: part.input }, null, 2),
        eventType: 'tool_use',
        processKind,
        parentAgentId,
        // 问题 6：标准 server_tool_use 主键是 id；兼容少数代理端点用 tool_use_id。
        toolUseId: part.id ?? part.tool_use_id ?? null,
        sdkMessageUuid,
      });
    } else if (part.type === 'tool_result') {
      const resultText = normalizeToolResultContent((part as { content?: unknown }).content);
      messageRepo.createMessage({
        sessionId, role: 'tool', content: resultText, eventType: 'tool_result',
        processKind, parentAgentId, toolUseId: part.tool_use_id ?? null,
        isError: part.is_error === true,
      });
    } else if (
      part.type === 'web_search_tool_result' ||
      part.type === 'web_fetch_tool_result' ||
      part.type === 'code_execution_tool_result'
    ) {
      const resultText = normalizeToolResultContent((part as { content?: unknown }).content);
      messageRepo.createMessage({
        sessionId, role: 'tool', content: resultText, eventType: 'tool_result',
        processKind, parentAgentId, toolUseId: part.tool_use_id ?? null,
      });
    } else if (part.type === 'mcp_tool_use') {
      // L6：MCP 工具调用（name 形如 mcp__<server>__<tool>）。与 tool_use 同形落库。
      messageRepo.createMessage({
        sessionId,
        role: 'assistant',
        content: JSON.stringify({ name: part.name, input: part.input }, null, 2),
        eventType: 'tool_use',
        processKind,
        parentAgentId,
        // 问题 6：与 tool_use 同理，主键取 id（兼容 tool_use_id）。
        toolUseId: part.id ?? part.tool_use_id ?? null,
        title: extractSubAgentTitle(part),
        sdkMessageUuid,
      });
    } else if (part.type === 'mcp_tool_result') {
      // L6：MCP 工具结果。与 tool_result 同形落库（含 is_error）。
      const resultText = normalizeToolResultContent((part as { content?: unknown }).content);
      messageRepo.createMessage({
        sessionId, role: 'tool', content: resultText, eventType: 'tool_result',
        processKind, parentAgentId, toolUseId: part.tool_use_id ?? null,
        isError: part.is_error === true,
      });
    } else if (part.type === 'thinking' && 'thinking' in part) {
      messageRepo.createMessage({
        sessionId, role: 'assistant', content: part.thinking, eventType: 'thinking',
        processKind, parentAgentId,
        sdkMessageUuid,
      });
    } else if (part.type === 'redacted_thinking') {
      messageRepo.createMessage({
        sessionId, role: 'assistant', content: '（此段思考已被安全策略隐藏）',
        eventType: 'thinking', processKind, parentAgentId,
        sdkMessageUuid,
      });
    } else {
      // 兜底：未识别的 content block 类型不静默丢弃，记日志便于发现协议新形态
      // （当前不会出现；若未来 CC 新增 block 类型，这里留痕而非无声吞掉）。
      logger.warn(`[persistMessageParts] 未识别的 content block 类型，已跳过：${(part as { type: string }).type}`);
    }
  }
}
