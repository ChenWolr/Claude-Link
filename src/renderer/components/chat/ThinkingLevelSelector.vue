<script setup lang="ts">
// 会话级思考强度选择器：复刻 SessionToolbar 权限面板的内联下拉模式（项目无通用 Dropdown 组件）。
// 触发按钮显示当前档位文字（会话 override 档名；auto=跟随全局默认时直接显示全局默认档名）；点击向上展开卡片选项；click outside / Escape 关闭。
// 选中后调 sessionStore.setActiveSessionThinkingLevel，与 setActiveSessionPermissionMode 同构。
import { ref, computed, onMounted, onUnmounted } from 'vue';
import { useSessionStore } from '../../stores/session-store';
import { useConfigStore } from '../../stores/config-store';
// P7（五项增强 2026-12-01）：编辑态思考档委托——读/写仅走 composer-edit-store 内存
// editConfig，绝不提前写 DB（§3.3-P7「编辑态工具栏配置隔离」）。
import { useComposerEditStore } from '../../stores/composer-edit-store';
import type { ThinkingLevel } from '../../../shared/types/thinking';

const props = withDefaults(defineProps<{ disabled?: boolean }>(), { disabled: false });
const sessionStore = useSessionStore();
const configStore = useConfigStore();
const composerEditStore = useComposerEditStore();
const editingEdit = computed(() =>
  sessionStore.activeSession ? composerEditStore.activeEdit(sessionStore.activeSession.id) : undefined,
);
const showMenu = ref(false);
const menuRef = ref<HTMLElement | null>(null);

// 档位元信息：value 对齐 ThinkingLevel 联合；label/desc 仅 UI 展示。
// desc 文案为中性描述（thinking_tokens 估算批次 B 已上线；effort 对其实际影响的量化
// 细化未见落地，文案维持中性；原始设计文档已不在仓库，口径以此注释为准）。
interface ThinkingOption {
  value: ThinkingLevel;
  label: string;
  desc: string;
  danger?: boolean;
}
const LEVELS: ThinkingOption[] = [
  { value: 'auto',      label: '自动',   desc: '跟随全局默认档位' },
  { value: 'low',       label: '低',     desc: '快速响应，成本最低' },
  { value: 'medium',    label: '中',     desc: '平衡（默认推荐）' },
  { value: 'high',      label: '高',     desc: '更深入分析' },
  { value: 'xhigh',     label: '超高',   desc: '复杂推理' },
  { value: 'max',       label: '极限',   desc: '最高强度，成本最高' },
  { value: 'ultracode', label: '工作流', desc: 'xhigh + 动态工作流编排（Beta）', danger: true },
];

const CHECK_PATH = 'M20 6 9 17l-5-5';

// 当前档位：会话 thinkingLevel（null→'auto'）。'auto' 时 tooltip 追加全局默认档名。
// P7：编辑态读 editConfig.thinkingLevel（仅内存，不读 DB）。
const activeValue = computed<ThinkingLevel>(() =>
  editingEdit.value ? editingEdit.value.editConfig.thinkingLevel ?? 'auto' : sessionStore.activeSession?.thinkingLevel ?? 'auto');
const activeOption = computed<ThinkingOption>(
  () => LEVELS.find((l) => l.value === activeValue.value) ?? LEVELS[0],
);
const isCustom = computed(() => activeValue.value !== 'auto');

// 'auto' 时显示全局默认档名，让用户知道「自动」实际是哪一档。
const globalDefaultLabel = computed(() => {
  const g = configStore.config.defaultThinkingLevel;
  return LEVELS.find((l) => l.value === g)?.label ?? '中';
});

// 触发按钮显示的档名：'auto'（跟随全局默认）时直接展示全局默认档名（如「高」/「低」），
// 而非展示「自动」这个中间态；非 auto 档展示本会话显式选定的档名。
const triggerLabel = computed(() =>
  activeValue.value === 'auto' ? globalDefaultLabel.value : activeOption.value.label,
);

const triggerTitle = computed(
  () => `思考强度：${triggerLabel.value}${activeValue.value === 'auto' ? `（跟随全局默认）` : `（${activeOption.value.desc}）`}；下一条消息起生效`,
);

// 上回合 CLI 实际生效档（JSONL 真值；null=尚无回合/读取失败）。非枚举值原样展示。
const lastEffortLabel = computed(() => {
  const e = sessionStore.activeSession?.lastEffectiveEffort;
  if (!e) return null;
  return LEVELS.find((l) => l.value === e)?.label ?? e;
});

async function onSelect(level: ThinkingLevel) {
  showMenu.value = false;
  // P7：编辑态写 editConfig（不写 DB）；非编辑态照常走会话存档。
  if (editingEdit.value) {
    composerEditStore.patchEditConfig(editingEdit.value.sessionId, { thinkingLevel: level });
    return;
  }
  await sessionStore.setActiveSessionThinkingLevel(level);
}

function handleClickOutside(event: MouseEvent) {
  if (showMenu.value && menuRef.value && !menuRef.value.contains(event.target as Node)) {
    showMenu.value = false;
  }
}
function handleEscape(event: KeyboardEvent) {
  // P3（五项增强 2026-12-01，裁决 D-02）：先按 event.key 严格早退——仅 Escape 才走关菜单
  // 分支；其他一切按键（普通字符、Space、Tab、方向键、Enter 等）不被本监听吞掉或误关菜单
  //（修复旧版漏判 event.key 导致任意 keydown 都误关菜单）。消费 Esc 关菜单时 preventDefault：
  // 与 ChatInput 斜杠菜单同口径，给 Esc 急停的 defaultPrevented 让位加双保险。
  if (event.key !== 'Escape') return;
  if (showMenu.value) {
    event.preventDefault();
    showMenu.value = false;
  }
}

onMounted(() => {
  // 全局默认档名依赖 App.vue 启动时的 loadConfig()，此处无需额外拉取；
  // 下方 void configStore.config 是无副作用的空读取，无实际作用。
  void configStore.config;
  document.addEventListener('click', handleClickOutside);
  document.addEventListener('keydown', handleEscape);
});
onUnmounted(() => {
  document.removeEventListener('click', handleClickOutside);
  document.removeEventListener('keydown', handleEscape);
});
</script>

<template>
  <div ref="menuRef" class="tl-selector">
    <button
      type="button"
      data-testid="thinking-trigger"
      :class="['tl-btn', { 'tl-btn--custom': isCustom }]"
      :disabled="props.disabled"
      :title="triggerTitle"
      @click="showMenu = !showMenu"
    >
      <svg class="tl-btn__icon" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M9 18h6 M10 22h4 M15.09 14c.18-.98.65-1.74 1.41-2.5A4.65 4.65 0 0 0 18 8 6 6 0 0 0 6 8c0 1 .23 2.23 1.5 3.5.76.76 1.23 1.52 1.41 2.5" />
      </svg>
      {{ triggerLabel }}
    </button>
    <div v-if="showMenu" class="tl-menu">
      <button
        v-for="opt in LEVELS"
        :key="opt.value"
        type="button"
        :class="['tl-item', { 'tl-item--active': opt.value === activeValue, 'tl-item--danger': opt.danger }]"
        @click="onSelect(opt.value)"
      >
        <span class="tl-item__text">
          <span class="tl-item__label">
            {{ opt.value === 'auto' ? `默认：${globalDefaultLabel}` : opt.label }}
            <!-- E3：「工作流」Beta 标（00-review-summary D3-07 裁决）——desc 退出渲染后
                 Beta 语义由 chip 承载；desc 数据保留（title 仍消费）。 -->
            <span v-if="opt.value === 'ultracode'" class="tl-item__beta">Beta</span>
          </span>
        </span>
        <svg
          v-if="opt.value === activeValue"
          class="tl-item__check"
          viewBox="0 0 24 24"
          aria-hidden="true"
        >
          <path :d="CHECK_PATH" />
        </svg>
      </button>
      <!-- 生效时机提示（照 ProviderModelSelector foot 先例）：切换写入会话档，运行中回合不受影响。 -->
      <div class="tl-foot">下一条消息起生效</div>
      <!-- 上回合实际生效档（JSONL 真值，含静默降级）：有值才显示。 -->
      <div v-if="lastEffortLabel" class="tl-foot">上回合实际生效：{{ lastEffortLabel }}</div>
    </div>
  </div>
</template>

<style scoped>
.tl-selector {
  position: relative;
}

.tl-btn {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  /* UI-v2 点 P3：对齐 Option A v2 样板图控件（原型 .ctl-btn 30px 高 / 0 10px padding；
     圆角收 var(--radius-sm) 与 model-trigger 统一方角语言）。 */
  height: 30px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-panel-soft);
  color: var(--color-text);
  padding: 0 10px;
  font-size: 0.75rem;
  cursor: pointer;
  white-space: nowrap;
}

.tl-btn:hover {
  border-color: var(--color-accent);
}

.tl-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

/* E2 一体化：触发钮内图标（stroke 用 currentColor——tl-btn--custom 自定义态文字为
   accent-strong，图标随其走；与 .ctl__btn-icon 同款 stroke 规则）。 */
.tl-btn__icon {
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

/* 非自动档：触发按钮加 accent 边框，提示本会话已设自定义思考强度 */
.tl-btn--custom {
  border-color: color-mix(in srgb, var(--color-accent) 55%, transparent);
  color: var(--color-accent-strong);
}

/* 下拉向上展开（与权限/模型面板一致），尺寸用 rem 随字号档位等比缩放 */
.tl-menu {
  position: absolute;
  right: 0;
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

.tl-item {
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

.tl-item:hover,
.tl-item--active {
  background: var(--color-panel-soft);
}

/* ultracode 危险态：warn 边框提示 Beta / xhigh+工作流编排（成本高但非最高，最高为 max 档） */
.tl-item--danger {
  border: 1px solid color-mix(in srgb, var(--color-warn) 45%, transparent);
}

.tl-item__text {
  display: flex;
  flex-direction: column;
  gap: 0.0625rem;
  min-width: 0;
  flex: 1;
}

.tl-item__label {
  font-size: 0.8125rem;
  font-weight: 600;
  line-height: 1.2;
}

/* 「工作流」Beta 标（E3，00-review-summary D3-07 裁决）：desc 退出渲染后 Beta 语义由 chip 承载；
   fail/danger 语义族（03-doc §4.2 token 钉），不随色板漂移。 */
.tl-item__beta {
  margin-left: 0.375rem;
  padding: 0.0625rem 0.3125rem;
  border-radius: var(--radius-xs);
  border: 1px solid color-mix(in srgb, var(--color-fail) 30%, transparent);
  background: color-mix(in srgb, var(--color-fail) 10%, transparent);
  color: var(--color-fail-strong);
  font-size: 0.5625rem;
  font-weight: 700;
  line-height: 1;
  vertical-align: middle;
}

.tl-item__check {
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

.tl-foot {
  padding: 0.375rem 0.625rem 0.25rem;
  font-size: 0.6875rem;
  color: var(--color-text-muted);
  text-align: center;
}
</style>
