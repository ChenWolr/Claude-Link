// composer-ui.ts — 输入区底栏 UI-v2 改版纯逻辑单源（shared：渲染层组件与契约卷共用，无副作用）。
// 点 P3（2026-11-29）三件事：
//   ① 模型触发按钮去供应商前缀：formatModelTriggerDisplay 输出 label（恒为模型全名，不拼
//      供应商名或「/」分隔符）+ showDefaultTag（跟随默认标记）+ tooltip（悬停保留完整
//      供应商 / 模型上下文与「下一条消息起生效」时机提示）。
//   ② 中断钮充能反色阈值：ABORT_CHARGE_MIDPOINT_PCT / isAbortChargeMidpoint——充能进度
//      跨过 45% 起中央停止方块翻为高对比反色（--color-on-danger），阈值单源防实现漂移。
//   ③ 中断钮提示文案：getAbortHintText——按住显示实时充能百分比（钳制 0~100 后四舍五入），
//      静息显示「长按 1 秒充能中断」操作提示。
// 点 P4（2026-12-01 五项增强）两件事（既有导出零触碰，P8 直接复用）：
//   ④ 发送路由真值表单源 resolveComposerSendRoute——队列亮起时按「前台忙 / 后台子任务未结 /
//      队列已有 pending 或 countdown」三条件任一成立入队，三者全假直发；队列未亮按常态路由
//      （前台忙 steer、空闲直发）；无草稿 disabled；编辑态合法目标 edit_submit 优先。
//   ⑤ 5 态槽位判定 resolveComposerSlotAction——'send-disabled'|'send-ready'|'steer'|'enqueue'|'abort'，
//      供 ChatPage 派生 ChatInput title/steer-mode 等 UI 态（与路由同源防漂移）。

/** 充能进度跨过该百分比（%）后中央停止方块翻反色（原型 .stop-btn.holding-mid 对齐值）。 */
export const ABORT_CHARGE_MIDPOINT_PCT = 45;

/**
 * 充能进度是否已达反色中点。非有限数（NaN/±Infinity）一律视为未达——进度异常时保持
 * 常规前景色，不得误翻反色误导「已充能过半」。
 */
export function isAbortChargeMidpoint(progress: number): boolean {
  return Number.isFinite(progress) && progress >= ABORT_CHARGE_MIDPOINT_PCT;
}

export interface ModelTriggerDisplay {
  /** 触发按钮直接展示的文本：恒为模型全名（不含供应商名与「/」）；无模型时兜底「未选择」。 */
  label: string;
  /** 是否展示「默认」徽标（会话未钉供应商/模型 override、跟随最近使用默认时为真）。 */
  showDefaultTag: boolean;
  /** 悬停 title：完整供应商与模型信息 + 生效时机提示（前缀从按钮退场后上下文全靠它承载）。 */
  tooltip: string;
}

const MODEL_TRIGGER_TIMING_HINT = '下一条消息起生效';

/**
 * 计算模型触发按钮的显示三元组。label 只取模型全名——供应商名与「/」分隔符一律不进
 * （模型 ID 自身含「/」属模型名的一部分，原样保留，本函数不额外添加）；tooltip 始终
 * 携带供应商与模型全名，空模型兜底「未选择」。
 */
export function formatModelTriggerDisplay(
  providerName: string | null | undefined,
  modelId: string | null | undefined,
  followsDefault: boolean,
): ModelTriggerDisplay {
  const model = (modelId ?? '').trim();
  const provider = (providerName ?? '').trim();
  const label = model || '未选择';
  const where = provider ? `${provider} / ${label}` : label;
  const followMark = followsDefault ? '；当前跟随默认（最近使用），未在本会话固定' : '';
  const tooltip = model
    ? `切换本会话使用的供应商与模型（${MODEL_TRIGGER_TIMING_HINT}）；当前 ${where}${followMark}`
    : `切换本会话使用的供应商与模型（${MODEL_TRIGGER_TIMING_HINT}）；当前未选择模型`;
  return { label, showDefaultTag: followsDefault, tooltip };
}

/** 中断钮静息态提示文案（原型 .stop-hint 同款）。 */
const ABORT_HINT_IDLE = '长按 1 秒充能中断';

/**
 * 中断钮悬停 title（A4 裁决 R1，2026-12-05）：有活跃后台子任务时如实告知连带中止效果
 * （底层 query.interrupt() 实测会一并中止运行中的后台子任务——不向用户隐瞒）。
 * n === 0（无后台任务）保持原字面「长按 1 秒中断」零回归。
 */
export function getAbortTitleText(backgroundTaskCount = 0): string {
  const n = Number.isFinite(backgroundTaskCount) && backgroundTaskCount > 0 ? Math.floor(backgroundTaskCount) : 0;
  return n > 0
    ? `长按 1 秒中断（中止主回合将同时中止运行中的 ${n} 个后台子任务）`
    : '长按 1 秒中断';
}

/**
 * 中断钮提示文案（A4 裁决 R1 扩展第 3 参，缺省 0 与既有 2 参调用 100% 兼容）：
 * - 按住中：实时充能百分比（原语义零变化，连带提示不覆盖按住态）；
 * - 静息且有活跃后台子任务（n > 0）：诚实连带中止提示；
 * - 静息且 n === 0：原操作提示逐字不变。
 */
export function getAbortHintText(holding: boolean, progress: number, backgroundTaskCount = 0): string {
  if (!holding) {
    const n = Number.isFinite(backgroundTaskCount) && backgroundTaskCount > 0 ? Math.floor(backgroundTaskCount) : 0;
    if (n > 0) return `中止主回合将同时中止运行中的 ${n} 个后台子任务`;
    return ABORT_HINT_IDLE;
  }
  const clamped = Math.max(0, Math.min(100, Number.isFinite(progress) ? progress : 0));
  return `充能中断中… ${Math.round(clamped)}%`;
}

export interface WorkspaceTriggerDisplay {
  /** 触发按钮直接展示的文本：未选兜底「工作目录」（U1），已选为目录末段名。 */
  label: string;
  /** 是否为未选警示态（bar-pill--warn 驱动源；空/纯空白/null/undefined 为真）。 */
  isUnset: boolean;
}

/**
 * 工作目录触发按钮的显示二元组（U1，裁决 D1 单源）：
 * - 先 `.trim()`：空串/纯空白/null/undefined 一律归「未选」→ { label: '工作目录', isUnset: true }；
 * - 已选：反斜杠归一为 `/` 后取末段（filter(Boolean) 保尾斜杠不截出空串）；
 *   根目录 `'/'` 归一后 parts 为空，回落原串 `'/'` 且 isUnset: false。
 */
export function resolveWorkspaceTriggerDisplay(
  workingDir: string | null | undefined,
): WorkspaceTriggerDisplay {
  const trimmed = (workingDir ?? '').trim();
  if (!trimmed) return { label: '工作目录', isUnset: true };
  const normalized = trimmed.replace(/\\/g, '/');
  const parts = normalized.split('/').filter(Boolean);
  return { label: parts[parts.length - 1] || trimmed, isUnset: false };
}

/** 底部输入栏最右侧单一 34×34px 动作槽的主操作 4 态（U2，裁决 D2：单值输出杜绝双钮并存）。 */
export type ComposerPrimaryAction = 'send-disabled' | 'send-ready' | 'abort' | 'enqueue';

export interface ComposerPrimaryActionInput {
  /** 是否处于回合运行中（sending）。 */
  sending: boolean;
  /** 队列模式是否开启（发送中仍可提交新任务入队）。 */
  queueEnabled: boolean;
  /** 当前草稿是否有非空白文本（trim 后判空）。 */
  hasDraftText: boolean;
  /** 当前草稿是否有附件。 */
  hasDraftAttachments: boolean;
}

/**
 * 单一主按钮槽位状态判定（U2）：
 * - 空闲（!sending）：有草稿（文本或附件）→ send-ready（可点发送），否则 send-disabled（禁用）；
 * - 发送中且队列开且草稿非空（sending && queueEnabled && hasDraft）→ enqueue（入队发送钮）；
 * - 其余发送中（队列关任意草稿 / 队列开草稿空）→ abort（原地中断钮——发送清空草稿后
 *   单槽位立即复原中断，绝不并排出现第二个主按钮）。
 */
export function resolveComposerPrimaryAction(
  input: ComposerPrimaryActionInput,
): ComposerPrimaryAction {
  const hasDraft = input.hasDraftText || input.hasDraftAttachments;
  if (!input.sending) return hasDraft ? 'send-ready' : 'send-disabled';
  if (input.queueEnabled && hasDraft) return 'enqueue';
  return 'abort';
}

/**
 * 是否显示中断钮（U2；3 参便捷形态，委托 4 态单源实现，语义恒等于
 * resolveComposerPrimaryAction(...) === 'abort'）。hasDraft 只看一个布尔（文本或附件
 * 已由调用方归并）。
 */
export function shouldShowAbortControl(
  sending: boolean,
  queueEnabled: boolean,
  hasDraft: boolean,
): boolean {
  return resolveComposerPrimaryAction({
    sending,
    queueEnabled,
    hasDraftText: hasDraft,
    hasDraftAttachments: false,
  }) === 'abort';
}

// ── U3b（2026-11-30，裁决 D7）：切换模型成功后的即时轻提示文案（纯函数，不落库）──

export interface ModelSwitchedToastInput {
  prevProviderId: string | null | undefined;
  prevModelId: string | null | undefined;
  nextProviderId: string | null | undefined;
  nextProviderName: string | null | undefined;
  nextModelId: string | null | undefined;
}

/**
 * 生成工具栏切换模型成功后的即时轻提示文案（U3b）：
 * - 供应商 ID 与模型 ID 均未变 → 返回 null（重复点击当前模型不弹提示）；
 * - 变更成功且目标供应商/模型有效 → 返回「模型已切换 为 <供应商> / <模型>」；
 * - 绝不返回含 null/undefined 的脏字符串。
 */
export function formatModelSwitchedToast(input: ModelSwitchedToastInput): string | null {
  const prevPid = (input.prevProviderId ?? '').trim();
  const prevMid = (input.prevModelId ?? '').trim();
  const nextPid = (input.nextProviderId ?? '').trim();
  const nextMid = (input.nextModelId ?? '').trim();
  if (!nextMid) return null;
  if (prevPid === nextPid && prevMid === nextMid) return null;
  const providerLabel = (input.nextProviderName ?? '').trim() || nextPid;
  if (!providerLabel) return null;
  return `模型已切换 为 ${providerLabel} / ${nextMid}`;
}

// ── P4（2026-12-01 五项增强）：发送路由真值表单源与 5 态槽位判定（纯函数，零副作用） ──

/** 发送路由 5 态：禁用 / 直发 / 中途引导 / 入队 / 编辑提交。 */
export type ComposerSendRoute = 'disabled' | 'direct_send' | 'steer' | 'enqueue' | 'edit_submit';

/** 底栏主操作槽 5 态（P4 扩展 U2 4 态：steer 从 abort 中按路由拆出）。 */
export type ComposerSlotAction = 'send-disabled' | 'send-ready' | 'steer' | 'enqueue' | 'abort';

export interface ComposerSendRouteInput {
  /** 队列总开关（设置页 queueEnabled）。 */
  queueEnabled: boolean;
  /** 输入区【队列】显式按钮亮起态（queueEnabled=false 时无论何值都按未亮算）。 */
  queueToggleOn: boolean;
  /** 主会话前台回合运行中（sending）。 */
  foregroundRunning: boolean;
  /** 存在运行中后台子任务（条件 b；主进程快照派生，渲染层不臆断）。 */
  hasRunningBackgroundTasks: boolean;
  /** 队列已有未暂停 pending 或 countdown 项（条件 c；状态未知时由调用方保守置 true）。 */
  hasQueuedOrCountdownTasks: boolean;
  /** 草稿是否有非空白文本。 */
  hasDraftText: boolean;
  /** 草稿是否有附件。 */
  hasDraftAttachments: boolean;
  /** 编辑重发态且目标消息合法（优先于一切路由）。 */
  isEditingValidTarget?: boolean;
}

/**
 * 发送路由真值表单源（P4，ChatPage handleSend 唯一分发依据）：
 * - 无草稿（文本与附件皆空）→ disabled；
 * - isEditingValidTarget → edit_submit（编辑提交优先于一切队列/引导路由）；
 * - 队列亮（queueEnabled && queueToggleOn）：三条件（前台忙 / 后台子任务未结 /
 *   队列已有 pending 或 countdown）任一成立 → enqueue，三者全假 → direct_send
 *   （「上个任务已完整做完」时即便亮着也不入队干等——TC08）；
 * - 队列未亮：前台忙 → steer（P5 中途引导），空闲 → direct_send（存在运行中后台子任务
 *   但主会话空闲时同样直发——条件 b 不参与未亮分支，TC03）。
 */
export function resolveComposerSendRoute(input: ComposerSendRouteInput): ComposerSendRoute {
  const hasDraft = input.hasDraftText || input.hasDraftAttachments;
  if (!hasDraft) return 'disabled';
  if (input.isEditingValidTarget) return 'edit_submit';
  const effectiveQueueOn = input.queueEnabled && input.queueToggleOn;
  if (effectiveQueueOn) {
    const prevTaskIncomplete =
      input.foregroundRunning ||
      input.hasRunningBackgroundTasks ||
      input.hasQueuedOrCountdownTasks;
    return prevTaskIncomplete ? 'enqueue' : 'direct_send';
  }
  return input.foregroundRunning ? 'steer' : 'direct_send';
}

/**
 * 底栏主操作槽 5 态判定（P4；路由同源派生防 UI 态与实际分流漂移）：
 * - 编辑态合法目标：有草稿 send-ready（提交按钮），无草稿 send-disabled；
 * - 非前台运行：无草稿 send-disabled；有草稿路由为 enqueue 时呈 enqueue，否则 send-ready；
 * - 前台运行：无草稿 abort（中断钮原地接管）；有草稿按路由呈 enqueue 或 steer。
 */
export function resolveComposerSlotAction(input: ComposerSendRouteInput): ComposerSlotAction {
  const hasDraft = input.hasDraftText || input.hasDraftAttachments;
  if (input.isEditingValidTarget) return hasDraft ? 'send-ready' : 'send-disabled';
  const route = resolveComposerSendRoute(input);
  if (!input.foregroundRunning) {
    if (!hasDraft) return 'send-disabled';
    return route === 'enqueue' ? 'enqueue' : 'send-ready';
  }
  if (!hasDraft) return 'abort';
  return route === 'enqueue' ? 'enqueue' : 'steer';
}
