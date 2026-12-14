<script setup lang="ts">
// 中断长按钮（U2 从 SessionToolbar.vue 原样迁出的独立 scoped 组件）：
// 由 ChatPage 经 ChatInput #footer-right 插槽挂入底栏最右 34×34 单一动作槽（与发送钮
// 同尺寸同位原地互斥接管——sending 槽位信号翻 false 的瞬间本组件 v-if 卸载、发送钮
// v-show 复原，任何状态都不并排出现第二个主按钮）。
// 独立成组件的原因：完整保留 `.ctl__btn--abort` 全套样式而不污染 ChatInput.vue 的裸
// `button { ... }` 选择器块（tdd-tokens-inkstone / tdd-ui-e-input-area 契约零修改的前提）。
// 逻辑零改动迁入：useHoldAction 长按 1 秒防误触（问题⑥）、abortHint 充能提示
//（UI-v2 点 P3 单源文案/阈值）、watch(props.sending) 防幽灵中断（P2 补做）——sending
// 转 false（回合自然结束/中断完成）或变 true 前的槽位切换（队列模式粘贴/打字切入队态、
// 切会话）都会立即清零 rAF/doneTimer，绝不迟发幽灵 abort。
import { computed, watch } from 'vue';
import { getAbortHintText, getAbortTitleText, isAbortChargeMidpoint } from '../../../shared/composer-ui';
import { useHoldAction } from '../../composables/use-hold-action';

const props = withDefaults(defineProps<{
  sending?: boolean;
  /** M4（round-002 G3）：所属会话 id（ChatPage 传 activeSessionId）。running→running 切会话
   * 时 sending 恒 true（per-active-session getter）、watch(sending) 不触发——以本 prop 变更
   * 为清零通道，杜绝满 1s 的 abort 落在新激活会话上。 */
  sessionKey?: string;
  /** A4（2026-12-05 裁决 R1）：当前会话运行中后台子任务数（ChatPage 传
   * store.activeBackgroundTaskCount）。>0 时悬停 title/aria-label 与充能提示诚实告知
   * 「中止主回合将同时中止运行中的 N 个后台子任务」；0（缺省）与现状逐字一致。 */
  backgroundTaskCount?: number;
}>(), { sending: false, backgroundTaskCount: 0 });

const emit = defineEmits<{
  abort: [];
}>();

// 问题⑥：中断按钮长按 1 秒防误触——单击不再立即 abort（误触曾硬杀当前回合 + 熔断整个
// 任务队列）。按住时按钮内横向进度填充，<1s 松开/滑出/取消均无动作；满 1s 走既有
// emit('abort')（abort 链/主进程零改动）。键盘 Space/Enter 按住 1 秒等效（可达性）。
const {
  holding: abortHolding,
  holdProgress: abortHoldProgress,
  onPointerDown: onAbortPointerDown,
  onPointerMove: onAbortPointerMove,
  onPointerUp: onAbortPointerUp,
  onPointerLeave: onAbortPointerLeave,
  onPointerCancel: onAbortPointerCancel,
  onKeydown: onAbortKeydown,
  onKeyup: onAbortKeyup,
  onBlur: onAbortBlur,
  resetHold: resetAbortHold,
} = useHoldAction(() => emit('abort'));

// UI-v2 点 P3：中断钮悬停/按住提示文案（静息=操作提示；按住=实时充能百分比，钳制取整
// 在 shared/composer-ui 单源）。
// A4 裁决 R1：第 3 参传 backgroundTaskCount——有活跃后台子任务时静息提示诚实告知连带中止。
const abortHint = computed(() => getAbortHintText(abortHolding.value, abortHoldProgress.value, props.backgroundTaskCount));
// A4 裁决 R1：title/aria-label 动态绑定（0 后台任务时与原静态字面逐字一致）。
const abortTitle = computed(() => getAbortTitleText(props.backgroundTaskCount));
const abortAriaLabel = computed(() => (props.backgroundTaskCount > 0 ? abortTitle.value : '长按 1 秒中断回复'));

// P2 补做：长按进行中回合自然结束（sending 翻 false）时按钮被 v-if 卸载，但 composable 的
// rAF/doneTimer 仍在跑，最迟 1s 后会迟发一次幽灵 abort 落在空闲会话上（组件级
// onBeforeUnmount 不覆盖 v-if 卸载路径）。sending 翻 false 即取消进行中的长按——只取消、
// 绝不触发 abort（resetHold 幂等：未持有时 no-op；恰逢满时长已完成时清掉 doneTimer 不二次触发）。
// U2 接线语义：ChatPage 传 :sending="showAbortControl"，因此队列模式下粘贴/打字切入队态、
// 或切换会话导致槽位信号翻 false 的瞬间同样立即清零（U2-TC14/TC15 竞态清零单通道）。
watch(() => props.sending, (v) => { if (!v) resetAbortHold(); });

// M4（round-002 G3）：sending 是 per-active-session getter——长按充能中从 A(running) 切到
// B(running) 时 sending 保持 true、上面的 watch 不触发、计时继续，满 1s 的 abort 会落在
// 新激活会话 B 上（跨会话幽灵中断）。补 sessionKey 维度清零：activeSessionId 一变立即取消
// 进行中的长按（resetHold 幂等，未持有时 no-op；idle→running/running→idle 等已由 sending
// watch 与 v-if 卸载覆盖，本通道只钉 running→running 盲区）。
watch(() => props.sessionKey, () => { resetAbortHold(); });
</script>

<template>
  <!-- 仅发送中槽位信号（sending）在场时渲染——与发送钮 v-show 严格互斥（单槽位，零并排）。
       问题⑥：长按 1 秒才中断（进度填充可视反馈），单击不动作；Esc 急停见 ChatPage。
       UI-v2 点 P3：充能层从左到右扫满变红（linear-gradient 90deg），进度 ≥45% 起中央
       停止方块翻反色（ctl__btn--abort-mid → --color-on-danger）；松手/移出/取消/失焦
       平滑回退归零（width 140ms 过渡，按住中 transition:none 即扫即显）。 -->
  <div v-if="sending" class="ctl__abort-wrap">
    <button
      type="button"
      class="ctl__btn ctl__btn--abort"
      :class="{ 'ctl__btn--abort-holding': abortHolding, 'ctl__btn--abort-mid': isAbortChargeMidpoint(abortHoldProgress) }"
      :title="abortTitle"
      :aria-label="abortAriaLabel"
      @pointerdown.prevent="onAbortPointerDown"
      @pointermove="onAbortPointerMove"
      @pointerup="onAbortPointerUp"
      @pointerleave="onAbortPointerLeave"
      @pointercancel="onAbortPointerCancel"
      @keydown="onAbortKeydown"
      @keyup="onAbortKeyup"
      @blur="onAbortBlur"
    >
      <span class="ctl__abort-fill" :style="{ width: `${abortHoldProgress}%` }" aria-hidden="true"></span>
      <span class="ctl__abort-icon" aria-hidden="true"></span>
    </button>
    <span class="ctl__abort-hint" aria-hidden="true">{{ abortHint }}</span>
  </div>
</template>

<style scoped>
/* UI-v2 点 P3：中断钮 = 与发送钮同尺寸的 34×34 / radius 9px 小圆角方块（原型 .stop-btn 1:1）：
   danger 软底 + danger 描边 + danger 文字；长按中充能层从左到右扫满变红，进度 ≥45%
   （isAbortChargeMidpoint，shared/composer-ui 单源）起中央停止方块翻 --color-on-danger 反色。
   全部颜色走色板 token / color-mix（零硬编码色）。
   U2 迁出显式补齐：原从 SessionToolbar `.ctl` 容器继承的居中/手型指针/34×34 定形一律
   在 .ctl__abort-wrap 与 .ctl__btn--abort 显式声明（独立组件后无 .ctl 可继承）。 */
.ctl__abort-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  flex-shrink: 0;
  cursor: pointer;
}

.ctl__btn--abort {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  padding: 0;
  max-width: none;
  overflow: hidden;
  flex-shrink: 0;
  border: 1.5px solid color-mix(in srgb, var(--color-danger) 48%, var(--color-border-strong));
  border-radius: 9px;
  background: color-mix(in srgb, var(--color-danger) 9%, var(--color-panel-soft));
  color: var(--color-danger);
  font-weight: 600;
  cursor: pointer;
  user-select: none;
  touch-action: none;
  transition: border-color var(--duration-fast), box-shadow var(--duration-fast), color var(--duration-fast);
}

.ctl__btn--abort:hover {
  border-color: var(--color-danger);
  background: color-mix(in srgb, var(--color-danger) 14%, var(--color-panel-soft));
}

/* 问题⑥：长按进度填充——按住时红色渐变从左向右铺满（transition:none 即扫即显），
   满 1s 触发中断；松手/取消回 0% 走 140ms width 过渡平滑回退（reduced-motion 禁过渡）。 */
.ctl__abort-fill {
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: 0%;
  border-radius: inherit; /* 随按钮 9px 圆角裁剪，填充左右不露直角 */
  background: linear-gradient(90deg, var(--color-danger) 0%, var(--color-danger-ink) 100%);
  pointer-events: none;
  transition: width 140ms var(--ease-out);
}

/* 按住中禁用过渡：宽度逐帧跟手（rAF 驱动），不做补间。 */
.ctl__btn--abort-holding .ctl__abort-fill {
  transition: none;
}

/* 充能跨过中点（≥45%）反色：中央停止方块随之翻白（currentColor 联动）。 */
.ctl__btn--abort-mid {
  color: var(--color-on-danger);
}

/* 中央停止方块图标（原型 .stop-btn__icon 12×12 / radius 2.5px / background: currentColor）：
   反色态随按钮 color 切换（danger → on-danger），z-index 压在充能层之上。 */
.ctl__abort-icon {
  position: relative;
  z-index: 1;
  width: 12px;
  height: 12px;
  border-radius: 2.5px;
  background: currentColor;
  flex: none;
  transition: transform var(--duration-fast);
}

.ctl__btn--abort-holding .ctl__abort-icon {
  transform: scale(0.92);
}

/* holding 态「已武装」反馈：danger 描边 + 同色外圈光环（原型 .stop-btn.holding 同款 3px/28%）。 */
.ctl__btn--abort-holding {
  border-color: var(--color-danger);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--color-danger) 28%, transparent);
}

/* 悬停气泡（原型 .stop-hint 同位）：静息=操作提示；按住=实时充能百分比（getAbortHintText）。
   底/字走 ink 语义对（原型墨底白字气泡的 token 化形态，零硬编码色）。 */
.ctl__abort-hint {
  position: absolute;
  bottom: calc(100% + 8px);
  right: 0;
  z-index: 5;
  white-space: nowrap;
  font-size: 0.6875rem;
  font-weight: 600;
  padding: 4px 9px;
  border-radius: 7px;
  background: var(--color-btn-ink);
  color: var(--color-on-btn-ink);
  box-shadow: var(--elevation-2);
  pointer-events: none;
  opacity: 0;
  transform: translateY(3px);
  transition: opacity var(--duration-fast), transform var(--duration-fast);
}

.ctl__abort-wrap:hover .ctl__abort-hint,
.ctl__btn--abort-holding + .ctl__abort-hint {
  opacity: 1;
  transform: none;
}

/* reduced-motion：充能/回退/气泡/图标全部禁过渡（按住仍逐帧跟手，松手直接归零不中断）。 */
@media (prefers-reduced-motion: reduce) {
  .ctl__btn--abort,
  .ctl__abort-fill,
  .ctl__btn--abort-holding .ctl__abort-fill,
  .ctl__abort-icon,
  .ctl__abort-hint {
    transition: none;
  }
}
</style>
