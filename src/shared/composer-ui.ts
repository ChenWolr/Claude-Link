// composer-ui.ts — 输入区底栏 UI-v2 改版纯逻辑单源（shared：渲染层组件与契约卷共用，无副作用）。
// 点 P3（2026-11-29）三件事：
//   ① 模型触发按钮去供应商前缀：formatModelTriggerDisplay 输出 label（恒为模型全名，不拼
//      供应商名或「/」分隔符）+ showDefaultTag（跟随默认标记）+ tooltip（悬停保留完整
//      供应商 / 模型上下文与「下一条消息起生效」时机提示）。
//   ② 中断钮充能反色阈值：ABORT_CHARGE_MIDPOINT_PCT / isAbortChargeMidpoint——充能进度
//      跨过 45% 起中央停止方块翻为高对比反色（--color-on-danger），阈值单源防实现漂移。
//   ③ 中断钮提示文案：getAbortHintText——按住显示实时充能百分比（钳制 0~100 后四舍五入），
//      静息显示「长按 1 秒充能中断」操作提示。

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
 * 中断钮提示文案：按住中显示实时充能百分比（进度钳制 0~100 后四舍五入，异常值按 0 计），
 * 静息显示操作提示。
 */
export function getAbortHintText(holding: boolean, progress: number): string {
  if (!holding) return ABORT_HINT_IDLE;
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
