<script setup lang="ts">
// 会话底部工具栏（P4b 方案 C 内卡底栏 c-bar 1:1，经 ChatInput footer-left 插槽注入）：
// 左组 = + 添加附件 → 权限盾牌 → 上下文占用环；右组 = 模型 + 思考强度联合视觉胶囊
//（margin-left:auto 推到最右）→ sending 中「长按 1 秒充能中断」钮（与 ChatInput 34px
// 方角发送钮同尺寸同位——sending && !queueEnabled 时发送钮隐藏，中断钮接管同一按钮位；
// UI-v2 点 P3：充能层从左到右扫满变红，进度 ≥45% 中央停止方块翻反色）。
// 工作空间选择器已上移 ComposerWorkspaceBar 顶栏（P4b 迁移裁决：顶栏为唯一工作目录 pill）。
import { ref, computed, onMounted, onUnmounted, watch } from 'vue';
import { getAbortHintText, isAbortChargeMidpoint } from '../../../shared/composer-ui';
import { useSessionStore } from '../../stores/session-store';
import { useConfigStore } from '../../stores/config-store';
import { useHoldAction } from '../../composables/use-hold-action';
import ProviderModelSelector from './ProviderModelSelector.vue';
import ThinkingLevelSelector from './ThinkingLevelSelector.vue';
import ContextButton from './ContextButton.vue';
import type { Session } from '../../../shared/types/session';

const props = defineProps<{
  sending?: boolean;
}>();

const emit = defineEmits<{
  abort: [];
  compress: [];
  addAttachment: [];
}>();

const sessionStore = useSessionStore();
const activeSession = computed(() => sessionStore.activeSession);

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
const abortHint = computed(() => getAbortHintText(abortHolding.value, abortHoldProgress.value));

// P2 补做：长按进行中回合自然结束（sending 翻 false）时按钮被 v-if 卸载，但 composable 的
// rAF/doneTimer 仍在跑，最迟 1s 后会迟发一次幽灵 abort 落在空闲会话上（组件级
// onBeforeUnmount 不覆盖 v-if 卸载路径）。sending 翻 false 即取消进行中的长按——只取消、
// 绝不触发 abort（resetHold 幂等：未持有时 no-op；恰逢满时长已完成时清掉 doneTimer 不二次触发）。
watch(() => props.sending, (v) => { if (!v) resetAbortHold(); });

// 权限模式：value 对齐 Claude Code 原生字面值（default/acceptEdits/plan/bypassPermissions），
// 仅在 SDK 注入时生效；label/desc/icon 仅用于 UI 展示，不影响底层。
// 新增 null（跟随全局默认）：新会话默认不落库具体档，回落 AppConfig.permissionMode。
type PermIconKey = 'shield' | 'list' | 'bolt' | 'rocket' | 'follow';

const PERMISSIONS: Array<{
  value: Session['permissionMode'];
  label: string;
  desc: string;
  icon: PermIconKey;
}> = [
  { value: null,                label: '跟随全局默认', desc: '使用设置页配置的全局默认权限档',              icon: 'follow' },
  { value: 'default',           label: '默认模式', desc: '每次工具调用需手动确认',                     icon: 'shield' },
  { value: 'plan',              label: '规划模式', desc: '仅规划，工具需审批',                       icon: 'list' },
  { value: 'acceptEdits',       label: '代理模式', desc: '自动接受文件编辑，其余需确认',             icon: 'bolt' },
  { value: 'bypassPermissions', label: '自动模式', desc: '跳过所有权限确认【谨慎使用】',             icon: 'rocket' },
];

// 图标 SVG path（24×24，stroke 风格统一；仅权限面板菜单项使用，触发按钮的锁形图标为模板内独立 path）。
const PERM_ICON_PATHS: Record<PermIconKey, string> = {
  follow: 'M12 3v12 M7 10l5 5 5-5 M5 21h14',
  shield: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z',
  list:   'M8 6h13 M8 12h13 M8 18h13 M3 6h.01 M3 12h.01 M3 18h.01',
  bolt:   'M13 2L3 14h9l-1 8 10-12h-9l1-8z',
  rocket: 'M4.5 16.5 5 19l2.5-.5 M14.5 4.5 18 8 M12 2c3.5 2 6 5.5 6 10 0 2-1 4-1 4H7s-1-2-1-4c0-4.5 2.5-8 6-10z',
};
const CHECK_PATH = 'M20 6 9 17l-5-5';

// 权限面板
const showPermissionMenu = ref(false);
const permissionRef = ref<HTMLElement | null>(null);

const activePermission = computed(
  () => PERMISSIONS.find((p) => p.value === activeSession.value?.permissionMode) ?? PERMISSIONS[0],
);

// 全局默认权限档名（null 档 tooltip 回显实际回落目标）。
const globalDefaultPermissionLabel = computed(() => {
  const g = useConfigStore().config.permissionMode;
  return PERMISSIONS.find((p) => p.value === g)?.label ?? '默认模式';
});

// 触发按钮显示的档名：null（跟随全局默认）时直接展示全局默认档名（如「默认模式」/「自动模式」），
// 而非展示「跟随全局默认」这个中间态；非 null 档展示本会话显式选定的档名。
const permissionTriggerLabel = computed(() => {
  const mode = activeSession.value?.permissionMode;
  return mode === null ? globalDefaultPermissionLabel.value : activePermission.value.label;
});

async function onPermissionChange(mode: Session['permissionMode']) {
  showPermissionMenu.value = false;
  await sessionStore.setActiveSessionPermissionMode(mode);
}

function handleClickOutside(event: MouseEvent) {
  const target = event.target as Node;
  if (showPermissionMenu.value && permissionRef.value && !permissionRef.value.contains(target)) {
    showPermissionMenu.value = false;
  }
}

onMounted(() => {
  document.addEventListener('click', handleClickOutside);
});

onUnmounted(() => {
  document.removeEventListener('click', handleClickOutside);
});
</script>

<template>
  <div v-if="activeSession" class="session-toolbar">
    <!-- 左组①：添加文件（方案 C c-bar 左组首位）：只发事件，粘贴/拖放由 ChatPage 容器处理。 -->
    <div class="ctl">
      <button
        type="button"
        class="ctl__btn attachment-add-btn"
        :disabled="sending"
        title="添加文件、图片；也支持粘贴和拖入"
        @click="emit('addAttachment')"
      >
        <svg class="ctl__add-icon" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M21.44 11.05 12.25 20.24a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66L9.41 17.41a2 2 0 0 1-2.83-2.83l8.49-8.48" />
        </svg>
      </button>
    </div>

    <!-- 左组②：权限：触发按钮显示当前模式，点击向上展开卡片面板（图标入钮 + data-testid） -->
    <div ref="permissionRef" class="ctl">
      <button
        type="button"
        data-testid="permission-trigger"
        class="ctl__btn"
        :title="`本会话 Claude Code 权限模式（${activeSession.permissionMode === null ? `跟随全局默认：${globalDefaultPermissionLabel}` : activePermission.label}）；运行中切换即时生效`"
        :class="{ 'ctl__btn--warn-bypass': activeSession.permissionMode === 'bypassPermissions' || (activeSession.permissionMode === null && globalDefaultPermissionLabel === '自动模式') }"
        @click="showPermissionMenu = !showPermissionMenu"
      >
        <svg class="ctl__btn-icon" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M5 11h14v10H5z M8 11V7a4 4 0 0 1 8 0v4" />
        </svg>
        {{ permissionTriggerLabel }}
      </button>
      <div v-if="showPermissionMenu" class="perm-menu">
        <button
          v-for="p in PERMISSIONS"
          :key="p.value ?? 'follow-default'"
          type="button"
          :class="['perm-item', { 'perm-item--active': p.value === activeSession.permissionMode }]"
          @click="onPermissionChange(p.value)"
        >
          <span class="perm-item__icon">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="PERM_ICON_PATHS[p.icon]" /></svg>
          </span>
          <span class="perm-item__text">
            <span class="perm-item__label">
              {{ p.value === null ? `默认：${globalDefaultPermissionLabel}` : p.label }}
            </span>
          </span>
          <svg
            v-if="p.value === activeSession.permissionMode"
            class="perm-item__check"
            viewBox="0 0 24 24"
            aria-hidden="true"
          >
            <path :d="CHECK_PATH" />
          </svg>
        </button>
        <!-- 生效时机提示（照 ProviderModelSelector foot 先例）。F2（验收 review）精确化：
             切档只对「切换后新发起」的工具请求即时生效——已在途的请求按旧档走完。
             自动模式（bypassPermissions）被 CLI 拒绝中途设置（须启动 flag），下一条生效——
             属 CLI 约束的已知例外：早期版本整条例外不在界面展示，hb10-PERM 后由下方
             foot 以简化文案「bypass 需下一条消息生效」有意补进界面（机制细节仍不在界面展开）。 -->
        <div class="perm-foot">对切换后新发起的工具请求即时生效；bypass 需下一条消息生效</div>
      </div>
    </div>

    <!-- 左组③：上下文（真实用量环 + 压缩）：圆环自解释，不加文字标签 -->
    <div class="ctl">
      <ContextButton :disabled="sending" @compress="emit('compress')" />
    </div>

    <!-- 右组：模型 + 思考强度联合视觉胶囊（方案 C c-grp 右组：margin-left:auto 推到最右，
         与 ChatInput 34px 圆形发送钮 6px 联合间隙）。
         模型：供应商 × 模型二级级联（向上弹出；整个会话统一当前实际模型）。
         思考强度：每会话切档（低=快速响应 … 工作流=xhigh+动态编排）；默认跟随全局配置。
         E2 一体化：图标在各触发钮内（ProviderModelSelector/ThinkingLevelSelector 自带）。 -->
    <div class="ctl ctl--capsule">
      <ProviderModelSelector />
      <ThinkingLevelSelector />
    </div>

    <!-- 右组尾：仅发送中显示中断——与 ChatInput 方角发送钮同尺寸同位；
         sending && !queueEnabled 时 ChatInput 发送钮隐藏（hideSend），本钮接管同一按钮位；
         sending && queueEnabled 时两者并排（排队消息可正常提交）。
         问题⑥：长按 1 秒才中断（进度填充可视反馈），单击不动作；Esc 急停见 ChatPage。
         UI-v2 点 P3：充能层从左到右扫满变红（linear-gradient 90deg），进度 ≥45% 起中央
         停止方块翻反色（ctl__btn--abort-mid → --color-on-danger）；松手/移出/取消/失焦
         平滑回退归零（width 140ms 过渡，按住中 transition:none 即扫即显）。 -->
    <div v-if="sending" class="ctl ctl__abort-wrap">
      <button
        type="button"
        class="ctl__btn ctl__btn--abort"
        :class="{ 'ctl__btn--abort-holding': abortHolding, 'ctl__btn--abort-mid': isAbortChargeMidpoint(abortHoldProgress) }"
        title="长按 1 秒中断"
        aria-label="长按 1 秒中断回复"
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
  </div>
</template>

<style scoped>
.session-toolbar {
  display: flex;
  align-items: center;
  /* P4b：经 ChatInput footer-left 注入——水平 padding/宽度由外层 footer 统一约束；
     左右组间 6px 同形间隙（方案 C c-grp gap；组内 .ctl 仍 6px）。 */
  gap: 6px;
  flex-wrap: wrap;
  width: 100%;
  padding: 0;
}

.ctl {
  position: relative;
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

/* P4b：右组（模型+思考联合胶囊）margin-left:auto 推到最右——与 ChatInput 圆形发送钮
   （footer-right）6px 联合间隙；中断钮 v-if 在场时紧随其后（并排），不在场时胶囊贴右。 */
.ctl--capsule {
  margin-left: auto;
}

/* E2 一体化：chip 内图标（stroke 用 currentColor 随钮文字色走——warn 态图标随 warn-strong、
   disabled 随整体半透明；与值同钮构成「图标+值」一体 pill）。 */
.ctl__btn-icon {
  flex-shrink: 0;
  width: 0.875rem;
  height: 0.875rem;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
  opacity: 0.85;
}

.ctl__btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 200px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-panel-soft);
  color: var(--color-text);
  padding: 5px 10px;
  font-size: 0.75rem;
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ctl__btn:hover {
  border-color: var(--color-accent);
}

.ctl__btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.ctl__btn:disabled:hover {
  border-color: var(--color-border);
}

/* P4b（2026-11-27 UI plan 点4）：bypassPermissions「自动模式 / 完全访问」琥珀警示——
   选中（本会话显式档或 null 跟随到全局自动档）时琥珀软底 + warn-strong 文字警示；
   语义全走 --color-warn / --color-warn-strong（零硬编码色，浅深双板自动生效）。
   hover 排在 .ctl__btn:hover 之后同优先级后写胜出（E2-09 同款叠加可辨手法）。 */
.ctl__btn--warn-bypass {
  border-color: color-mix(in srgb, var(--color-warn) 50%, transparent);
  background: color-mix(in srgb, var(--color-warn) 10%, transparent);
  color: var(--color-warn-strong);
}

.ctl__btn--warn-bypass:hover {
  border-color: var(--color-warn);
}

.ctl__btn--danger {
  color: var(--color-danger);
  border-color: color-mix(in srgb, var(--color-fail) 50%, transparent);
}

/* UI-v2 点 P3：中断钮 = 与发送钮同尺寸的 34×34 / radius 9px 小圆角方块（原型 .stop-btn 1:1）：
   danger 软底 + danger 描边 + danger 文字；长按中充能层从左到右扫满变红，进度 ≥45%
   （isAbortChargeMidpoint，shared/composer-ui 单源）起中央停止方块翻 --color-on-danger 反色。
   全部颜色走色板 token / color-mix（零硬编码色）。 */
.ctl__btn--abort {
  position: relative;
  width: 34px;
  height: 34px;
  padding: 0;
  max-width: none;
  justify-content: center;
  overflow: hidden;
  flex-shrink: 0;
  border: 1.5px solid color-mix(in srgb, var(--color-danger) 48%, var(--color-border-strong));
  border-radius: 9px;
  background: color-mix(in srgb, var(--color-danger) 9%, var(--color-panel-soft));
  color: var(--color-danger);
  font-weight: 600;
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
.ctl__abort-wrap {
  position: relative;
}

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

/* 添加文件按钮内的小图标（回形针），与权限图标同 stroke 风格 */
.ctl__add-icon {
  flex-shrink: 0;
  width: 0.875rem;
  height: 0.875rem;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
  opacity: 0.85;
}

/* 权限弹出面板：尺寸用 rem，随字号档位等比缩放（迁移批次 2） */
.perm-menu {
  position: absolute;
  left: 0;
  bottom: calc(100% + 0.25rem);
  z-index: 100;
  min-width: 18.75rem;
  max-width: 23.75rem;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-panel);
  padding: 0.375rem;
  display: flex;
  flex-direction: column;
  gap: 0.125rem;
  box-shadow: var(--elevation-3), var(--ring-light);
}

/* 菜单底部生效时机提示（ProviderModelSelector .foot 同款）。 */
.perm-foot {
  height: 2.125rem;
  margin-top: 0.125rem;
  border-top: 1px solid var(--color-border);
  display: flex;
  align-items: center;
  padding: 0 0.6875rem;
  color: var(--color-text-muted);
  font-size: 0.625rem;
  flex: none;
}

.perm-item {
  display: flex;
  align-items: center;
  gap: 0.625rem;
  width: 100%;
  padding: 0.5rem 0.625rem;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text);
  text-align: left;
  cursor: pointer;
  transition: background-color 0.12s ease, transform var(--duration-fast) var(--ease-out);
}

.perm-item:hover,
.perm-item--active {
  background: var(--color-panel-soft);
}

.perm-item__icon {
  flex-shrink: 0;
  width: 2rem;
  height: 2rem;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  background: color-mix(in srgb, var(--color-text) 12%, var(--color-panel));
  color: var(--color-text);
}

.perm-item__icon svg {
  width: 1rem;
  height: 1rem;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.perm-item__text {
  display: flex;
  flex-direction: column;
  gap: 0.0625rem;
  min-width: 0;
  flex: 1;
}

.perm-item__label {
  font-size: 0.8125rem;
  font-weight: 600;
  line-height: 1.2;
}

.perm-item__check {
  flex-shrink: 0;
  width: 1rem;
  height: 1rem;
  color: var(--color-accent);
  fill: none;
  stroke: currentColor;
  stroke-width: 2.5;
  stroke-linecap: round;
  stroke-linejoin: round;
}
</style>
