<script setup lang="ts">
// TaskStopHoldButton.vue（P8 五项增强 2026-12-01 新建）：
// 右侧活动面板「后台任务」与「子 Agent」运行中卡片的独立长按 1 秒停止按钮。
// 100% 复用 useHoldAction（默认 1000ms 零覆写——阈值单源，绝不另设时长）、
// isAbortChargeMidpoint（45% 反色中点）与 getAbortHintText（充能提示文案）——
// 与发送槽中断长按钮同一手感，但零触碰该组件（4 份既有契约脚本字面钉死）。
// 防幽灵停止（双通道清零）：watch(props.stopping) 变真（停止中态接管）与
// watch(props.targetKey) 变更（切目标/切会话/终态卸载重建）均立即 resetHold()。
// 触摸抗干扰（裁决 D-13）：touch-action:none / user-select:none（含 -webkit 前缀与
// -webkit-touch-callout）防移动端长按弹系统菜单/误选文本；模板 @contextmenu.prevent
// 拦右键菜单、@pointerdown.prevent.stop 防手势接管触发 pointercancel 误取消、
// @click.stop / @keydown.stop 不冒泡触发展开/折叠。
import { computed, watch } from 'vue';
import { getAbortHintText, isAbortChargeMidpoint } from '../../../shared/composer-ui';
import { useHoldAction } from '../../composables/use-hold-action';

const props = withDefaults(defineProps<{
  /** 停止目标键（`${sessionId}:${taskId}`）——变更即清零（切目标/切会话防幽灵停止）。 */
  targetKey: string;
  /** 停止请求在飞（按钮禁用 + aria-busy）；变真立即清零进行中的长按。 */
  stopping?: boolean;
  /** 悬停/按住提示主文案（默认「停止任务」）。 */
  label?: string;
}>(), { stopping: false, label: '停止任务' });

const emit = defineEmits<{
  stop: [];
}>();

// 长按 1 秒防误触（useHoldAction 默认 1000ms 零覆写）：按住横向充能，<1s 松开/移出/
// 取消/失焦均无动作；满 1s emit('stop')（父级在飞去重 + 10s 兜底复位，D-12）。
const {
  holding,
  holdProgress,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerLeave,
  onPointerCancel,
  onKeydown,
  onKeyup,
  onBlur,
  resetHold,
} = useHoldAction(() => { if (!props.stopping) emit('stop'); });

// 充能提示（静息=操作提示；按住=实时百分比，shared/composer-ui 单源钳制）。
const hint = computed(() => getAbortHintText(holding.value, holdProgress.value));

// D-12/防幽灵：stopping 变真（请求受理接管）或目标键变更（切目标/切会话/终态卸载重建）
// 立即取消进行中的长按——resetHold 幂等（未持有时 no-op），绝不迟发幽灵 stop。
watch(() => props.stopping, (v) => { if (v) resetHold(); });
watch(() => props.targetKey, () => { resetHold(); });
</script>

<template>
  <!-- R1-P2-08（round-001 B6 批）：外层 wrap（零 overflow）包按钮，hint 移为 </button> 兄弟
       节点——hint（bottom: calc(100% + 6px)）原是 overflow:hidden 按钮的子节点，充能百分比
       气泡 100% 被按钮自身裁切不可见。结构对齐发送槽中断长按钮（chat/ 下红线组件 :71-91）
       的 wrap + 兄弟 hint 形态，该红线文件本身零触碰。 -->
  <div class="task-stop-hold-wrap">
    <button
      type="button"
      class="task-stop-hold-btn"
      :class="{ 'task-stop-hold-btn--holding': holding, 'task-stop-hold-btn--mid': isAbortChargeMidpoint(holdProgress) }"
      data-testid="task-stop-hold-btn"
      :data-task-key="targetKey"
      :disabled="stopping"
      :aria-busy="stopping ? 'true' : undefined"
      :title="stopping ? '停止请求处理中…' : `长按 1 秒${label}`"
      :aria-label="stopping ? '停止请求处理中' : `长按 1 秒${label}`"
      @click.stop
      @pointerdown.prevent.stop="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointerleave="onPointerLeave"
      @pointercancel="onPointerCancel"
      @keydown.stop="onKeydown"
      @keyup="onKeyup"
      @blur="onBlur"
      @contextmenu.prevent
    >
      <span class="task-stop-hold-btn__fill" :style="{ width: `${holdProgress}%` }" aria-hidden="true"></span>
      <span class="task-stop-hold-btn__icon" aria-hidden="true"></span>
    </button>
    <span class="task-stop-hold-btn__hint" aria-hidden="true">{{ hint }}</span>
  </div>
</template>

<style scoped>
/* R1-P2-08：外层 wrap——hint 气泡的定位基座（position:relative）。严禁声明 overflow：
   有 overflow 等于白包（气泡照被裁切）；24×24 定形与 flex-shrink:0 保持按钮在卡片
   head-row（align-items:stretch）内的占位与原 <button> 根完全一致。 */
.task-stop-hold-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  flex-shrink: 0;
}

/* 紧凑 24×24（右侧活动卡头部右侧兄弟位；danger 软底 + danger 描边，零硬编码色）。
   D-13 触摸抗干扰四件套：touch-action / user-select / -webkit-user-select / -webkit-touch-callout。
   按钮自身保留 overflow:hidden——只裁内部充能层（fill 随 6px 圆角），不裁外部 hint 气泡。 */
.task-stop-hold-btn {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  flex-shrink: 0;
  overflow: hidden;
  border: 1px solid color-mix(in srgb, var(--color-danger) 48%, var(--color-border-strong));
  border-radius: 6px;
  background: color-mix(in srgb, var(--color-danger) 9%, var(--color-panel-soft));
  color: var(--color-danger);
  cursor: pointer;
  touch-action: none;
  user-select: none;
  -webkit-user-select: none;
  -webkit-touch-callout: none;
  transition: border-color var(--duration-fast), box-shadow var(--duration-fast), color var(--duration-fast);
}

.task-stop-hold-btn:hover {
  border-color: var(--color-danger);
  background: color-mix(in srgb, var(--color-danger) 14%, var(--color-panel-soft));
}

.task-stop-hold-btn:disabled {
  cursor: default;
  opacity: 0.6;
}

/* 充能层：danger 渐变从左到右扫满（按住中 transition:none 即扫即显；松手 140ms 平滑回退）。 */
.task-stop-hold-btn__fill {
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: 0%;
  border-radius: inherit;
  background: linear-gradient(90deg, var(--color-danger) 0%, var(--color-danger-ink) 100%);
  pointer-events: none;
  transition: width 140ms var(--ease-out);
}

.task-stop-hold-btn--holding .task-stop-hold-btn__fill {
  transition: none;
}

/* ≥45%（isAbortChargeMidpoint）反色：中央停止方块随 color 翻 --color-on-danger。 */
.task-stop-hold-btn--mid {
  color: var(--color-on-danger);
}

.task-stop-hold-btn__icon {
  position: relative;
  z-index: 1;
  width: 8px;
  height: 8px;
  border-radius: 2px;
  background: currentColor;
  flex: none;
}

.task-stop-hold-btn--holding {
  border-color: var(--color-danger);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--color-danger) 28%, transparent);
}

/* 悬停气泡：静息=操作提示；按住=实时充能百分比（getAbortHintText）。ink 语义对，零硬编码色。 */
.task-stop-hold-btn__hint {
  position: absolute;
  bottom: calc(100% + 6px);
  right: 0;
  z-index: 5;
  white-space: nowrap;
  font-size: 0.6875rem;
  font-weight: 600;
  padding: 3px 8px;
  border-radius: 6px;
  background: var(--color-btn-ink);
  color: var(--color-on-btn-ink);
  box-shadow: var(--elevation-2);
  pointer-events: none;
  opacity: 0;
  transform: translateY(2px);
  transition: opacity var(--duration-fast), transform var(--duration-fast);
}

.task-stop-hold-wrap:hover .task-stop-hold-btn__hint,
.task-stop-hold-btn--holding + .task-stop-hold-btn__hint {
  opacity: 1;
  transform: none;
}

@media (prefers-reduced-motion: reduce) {
  .task-stop-hold-btn,
  .task-stop-hold-btn__fill,
  .task-stop-hold-btn--holding .task-stop-hold-btn__fill,
  .task-stop-hold-btn__hint {
    transition: none;
  }
}
</style>
