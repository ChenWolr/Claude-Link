<script setup lang="ts">
// 会话底部工具栏（P4b 方案 C 内卡底栏 c-bar 1:1，经 ChatInput footer-left 插槽注入）：
// 左组 = + 添加附件 → 权限盾牌 →【队列】显式开关（P4，queueEnabled 时）→ 上下文占用环；
// 右组 = 模型 + 思考强度联合视觉胶囊（margin-left:auto 推到最右）。
// U2（2026-11-30）：sending 中「长按 1 秒充能中断」钮已迁出至独立 AbortHoldButton.vue——
// 由 ChatPage 经 ChatInput #footer-right 插槽挂入底栏最右 34×34 单一动作槽，与发送钮
// 原地互斥接管（不再有并排双钮）。props.sending 仅剩 ContextButton 的运行中禁用绑定消费
//（P4：附件钮已解除 sending 锁，运行中带图引导/带附件入队）。
// P4（2026-12-01 五项增强）：queueEnabled 总开关开启时在权限钮右侧渲染显式【队列】切换钮
//（data-testid="queue-mode-toggle"，aria-pressed 表亮起态，点击 emit('toggleQueue') 交
// ChatPage 翻转 queueToggleOn；编辑态不渲染）。亮起态 .ctl__btn--queue-active 走语义
// accent token + color-mix 柔底，浅深色板清晰可辨。
// 工作空间选择器已上移 ComposerWorkspaceBar 顶栏（P4b 迁移裁决：顶栏为唯一工作目录 pill）。
import { ref, computed, onMounted, onUnmounted } from 'vue';
import { useSessionStore } from '../../stores/session-store';
import { useConfigStore } from '../../stores/config-store';
// P7：编辑态工具栏配置隔离（仅内存 editConfig，不提前写 DB）。
import { useComposerEditStore } from '../../stores/composer-edit-store';
import ProviderModelSelector from './ProviderModelSelector.vue';
import ThinkingLevelSelector from './ThinkingLevelSelector.vue';
import ContextButton from './ContextButton.vue';
import type { Session } from '../../../shared/types/session';

// sending 仅由模板（ContextButton 的 disabled 绑定）消费，script 内无读者，不解构
//（noUnusedLocals）。U2 起中断钮 watch 已随迁 AbortHoldButton.vue；P7 编辑态委托面需读
// props.editing（消费面 editingEdit computed）。
const props = defineProps<{
  sending?: boolean;
  // P4：队列总开关（设置页 queueEnabled）——false 时【队列】钮整块不渲染。
  queueEnabled?: boolean;
  // P4：【队列】钮亮起态（ChatPage 本地 ref，关闭总开关时由 watch 复位）。
  queueToggleOn?: boolean;
  // P4：编辑重发态（ComposerEditBar 在场时工具栏不渲染队列钮，编辑提交不经队列）。
  editing?: boolean;
}>();

const emit = defineEmits<{
  compress: [];
  addAttachment: [];
  // U3b：模型切换即时轻提示文案透传（ProviderModelSelector → ChatPage showNotice）。
  modelSwitched: [message: string];
  // P4：【队列】钮点击（翻转请求交 ChatPage 持有 queueToggleOn 单一事实源）。
  toggleQueue: [];
}>();

const sessionStore = useSessionStore();
const activeSession = computed(() => sessionStore.activeSession);
// P7（五项增强 2026-12-01）：编辑态权限档委托——读/写仅走 composer-edit-store 内存 editConfig，
// 绝不提前写 DB / 不发 CHAT_SET_PERMISSION_MODE（§3.3-P7「编辑态工具栏配置隔离」）。
const composerEditStore = useComposerEditStore();
const editingEdit = computed(() =>
  props.editing && activeSession.value
    ? composerEditStore.activeEdit(activeSession.value.id)
    : undefined,
);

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

// P4（附件钮解锁）：桥接只读会话禁用附件钮——与 ChatPage bridgeLocked 同源判据
//（activeSession.bridgePlatform != null；普通会话恒 false，不破坏运行中可用性）。
const toolbarBridgeLocked = computed(() => activeSession.value?.bridgePlatform != null);

// 全局默认权限档名（null 档 tooltip 回显实际回落目标）。
const globalDefaultPermissionLabel = computed(() => {
  const g = useConfigStore().config.permissionMode;
  return PERMISSIONS.find((p) => p.value === g)?.label ?? '默认模式';
});

// 触发按钮显示的档名：null（跟随全局默认）时直接展示全局默认档名（如「默认模式」/「自动模式」），
// 而非展示「跟随全局默认」这个中间态；非 null 档展示本会话显式选定的档名。
// P7：编辑态读 editConfig.permissionMode（仅内存，不读 DB）。
const effectivePermissionMode = computed<Session['permissionMode']>(() =>
  editingEdit.value ? editingEdit.value.editConfig.permissionMode : activeSession.value?.permissionMode ?? null,
);
const permissionTriggerLabel = computed(() => {
  const mode = effectivePermissionMode.value;
  return mode === null ? globalDefaultPermissionLabel.value : PERMISSIONS.find((p) => p.value === mode)?.label ?? '';
});

async function onPermissionChange(mode: Session['permissionMode']) {
  showPermissionMenu.value = false;
  // P7：编辑态写 editConfig（不写 DB）；非编辑态照常走会话存档。
  if (editingEdit.value) {
    composerEditStore.patchEditConfig(editingEdit.value.sessionId, { permissionMode: mode });
    return;
  }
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
    <!-- 左组①：添加文件（方案 C c-bar 左组首位）：只发事件，粘贴/拖放由 ChatPage 容器处理。
         P4：解除原 :disabled sending 锁（运行中带图引导/带附件入队需要附件钮可用），仅桥接
         只读会话禁用（bridgeLocked 时整块输入区本已收起，此处为双保险）。 -->
    <div class="ctl">
      <button
        type="button"
        class="ctl__btn attachment-add-btn"
        :disabled="toolbarBridgeLocked"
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
        :title="`本会话 Claude Code 权限模式（${effectivePermissionMode === null ? `跟随全局默认：${globalDefaultPermissionLabel}` : permissionTriggerLabel}）；运行中切换即时生效`"
        :class="{ 'ctl__btn--warn-bypass': effectivePermissionMode === 'bypassPermissions' || (effectivePermissionMode === null && globalDefaultPermissionLabel === '自动模式') }"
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
          :class="['perm-item', {'perm-item--active': p.value === effectivePermissionMode }]"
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
            v-if="p.value === effectivePermissionMode"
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

    <!-- P4（五项增强 2026-12-01）：【队列】显式开关（权限钮紧邻右侧；仅总开关开启且非编辑态
         渲染）。亮起态由 aria-pressed + .ctl__btn--queue-active 双承载；点击只 emit 翻转请求
         （queueToggleOn 单一事实源在 ChatPage，关闭总开关自动复位）。 -->
    <div v-if="queueEnabled && !editing" class="ctl">
      <button
        type="button"
        data-testid="queue-mode-toggle"
        class="ctl__btn ctl__btn--queue"
        :class="{ 'ctl__btn--queue-active': queueToggleOn }"
        :aria-pressed="queueToggleOn ? 'true' : 'false'"
        :title="queueToggleOn ? '队列模式已开启：上个任务未完成或已有排队项时自动加入队列（点击关闭）' : '点击开启队列模式：将下一条消息排入任务队列'"
        @click="emit('toggleQueue')"
      >
        <svg class="ctl__btn-icon" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M4 6h16 M4 12h12 M4 18h8 M17 15l3 3-3 3" />
        </svg>
        队列
      </button>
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
      <!-- U3b：模型切换轻提示文案向上透传（ChatPage showNotice 接管展示与定时/切会话清理）。 -->
      <ProviderModelSelector @model-switched="emit('modelSwitched', $event)" />
      <ThinkingLevelSelector />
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
   （footer-right）6px 联合间隙。U2 起中断钮已迁 AbortHoldButton（ChatPage footer-right
   挂载），本栏右端恒为胶囊，无并排中断钮。 */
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

/* P4（2026-12-01 五项增强）：【队列】显式开关亮起态——语义 accent token + color-mix 柔底
   （同 warn-bypass 叠加先例：hover 排在 .ctl__btn:hover 之后同优先级后写胜出），浅深双板
   自动生效，与未亮态（panel-soft 底/普通描边）清晰可辨；零硬编码色。 */
.ctl__btn--queue-active {
  border-color: color-mix(in srgb, var(--color-accent-strong) 60%, transparent);
  background: color-mix(in srgb, var(--color-accent) 14%, transparent);
  color: var(--color-accent-strong);
}

.ctl__btn--queue-active:hover {
  border-color: var(--color-accent-strong);
}

/* U2（2026-11-30）：中断钮全套样式已随组件迁入 AbortHoldButton.vue（独立 scoped，
   含 prefers-reduced-motion 降级），本文件零残留。 */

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
