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
