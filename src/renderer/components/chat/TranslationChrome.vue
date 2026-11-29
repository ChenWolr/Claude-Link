<script setup lang="ts">
// TranslationChrome —— 翻译切换钮（2026-11-23 A5：翻译控件合并）。角色行 / 思考标题行 / 流式 chrome 行复用。
// 文案 = 点击后的结果（查看译文 / 查看原文）；颜色 = 翻译状态（灰=未翻译，蓝=翻译中，绿=完成，红=重新翻译）。
// 本组件只 emit，不做路由：toggle = 「查看译文 / 查看原文」被点击（未翻译时由挂载点开始翻译并显示译文，
// 其余为纯视图切换，绝不 STOP）；retry = 「重新翻译」被点击（仅 error 态出现，只重译失败段）。
import { computed } from 'vue';

export type TranslationToggleState = 'idle' | 'translating' | 'done' | 'error';

const props = defineProps<{
  /** idle = 无翻译条目 / 已中止（未翻译外观）。 */
  state: TranslationToggleState;
  /** 当前是否显示译文：true→文案「查看原文」；false→「查看译文」。 */
  showingTranslation: boolean;
  /** 真实后台完成段数（含尚未释放的后方缓冲段；P3 2026-11-27 进度计数展示，缺省 0）。 */
  translatedCount?: number;
  /** 当前切段总数（0 = 未切出段，进度显示「翻译中…」）。 */
  totalSegments?: number;
}>();

defineEmits<{ toggle: []; retry: [] }>();

const titleText = computed(() => {
  if (props.state === 'idle') return '翻译并查看译文';
  if (props.state === 'translating') return props.showingTranslation ? '翻译进行中；点击查看原文' : '翻译进行中';
  if (props.state === 'error') return props.showingTranslation ? '当前显示部分译文；点击查看原文' : '当前显示原文；点击查看译文';
  return props.showingTranslation ? '当前显示译文；点击查看原文' : '当前显示原文；点击查看译文';
});

// P3（2026-11-27）：translating 态切换胶囊左侧轻量进度文本——totalSegments>0 → 「翻译中 X/Y 段」
// （X = 真实后台完成数经 Math.min 钳制不越总数；等待第 0 段时也推进，不再僵在 0/5）；
// totalSegments=0（流未切段）→ 「翻译中…」。其余态不渲染。
const progressText = computed(() => {
  if (props.state !== 'translating') return '';
  const total = props.totalSegments ?? 0;
  if (total <= 0) return '翻译中…';
  const done = Math.min(props.translatedCount ?? 0, total);
  return `翻译中 ${done}/${total} 段`;
});
</script>

<template>
  <!-- display:contents：钮直接参与父级 flex 行布局，swap-pill 的 margin-left:auto 把自己推到行右端。
       P3（2026-11-27）：translating 态在切换胶囊左侧渲染轻量进度文本（tr-chrome__progress）。 -->
  <span class="tr-chrome">
    <span v-if="state === 'translating'" class="tr-chrome__progress">{{ progressText }}</span>
    <button
      v-if="state === 'error'"
      type="button"
      class="swap-pill swap-pill--error"
      title="仅重译失败段（已完成段不重复计费）"
      @click="$emit('retry')"
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M21 12a9 9 0 1 1-2.64-6.36" />
        <path d="M21 3v6h-6" />
      </svg>
      <span>重新翻译</span>
    </button>
    <button
      type="button"
      class="swap-pill"
      :class="{
        'swap-pill--live': state === 'translating',
        'swap-pill--done': state === 'done',
        'swap-pill--adjacent': state === 'error' || state === 'translating',
      }"
      :aria-pressed="state === 'idle' ? undefined : showingTranslation"
      :title="titleText"
      @click="$emit('toggle')"
    >
      <svg v-if="state === 'translating'" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M21 12a9 9 0 1 1-2.64-6.36" />
        <path d="M21 3v6h-6" />
      </svg>
      <svg v-else-if="state === 'idle'" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M4 5h7M7.5 3v2c0 4-2.5 7-5.5 8" />
        <path d="M6 10c1.5 2.5 3.5 4.5 6 5.5" />
        <path d="m12 21 4-9 4 9M13.5 17.5h5" />
      </svg>
      <svg v-else viewBox="0 0 24 24" aria-hidden="true">
        <path d="M17 3h4v4M21 3l-7 7" />
        <path d="M7 21H3v-4M3 21l7-7" />
      </svg>
      <span aria-live="polite">{{ showingTranslation ? '查看原文' : '查看译文' }}</span>
    </button>
  </span>
</template>

<style scoped>
.tr-chrome {
  display: contents;
}

/* P3（2026-11-27）：translating 态进度文本（父级 flex 行布局内 flex:none 不收缩，accent-strong
   与 --live 态胶囊同色系；全部主题语义 token，零硬编码色值）。
   P3-7（2026-11-27 review round1）：增 margin-left: auto 右锚——与相邻胶囊同占行尾（原缺省
   居行最左端，与切换胶囊之间隔整条行宽），配 .swap-pill--adjacent（translating 态 pill
   margin-left:0）紧贴胶囊左侧。 */
.tr-chrome__progress {
  flex: none;
  margin-left: auto;
  min-width: 0;
  font-size: 0.6875rem;
  font-weight: 600;
  color: var(--color-accent-strong);
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

/* 基础态 = 未翻译：默认灰（原型 .swap-pill，现有规则原样保留）。 */
.swap-pill {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 26px;
  min-width: 0;
  padding: 2px 10px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--color-text-muted);
  font-size: 0.6875rem;
  font-weight: 600;
  font-family: inherit;
  cursor: pointer;
  white-space: nowrap;
  transition:
    color var(--duration-fast, 120ms) var(--ease-out, ease-out),
    border-color var(--duration-fast, 120ms) var(--ease-out, ease-out),
    background var(--duration-fast, 120ms) var(--ease-out, ease-out);
}

/* p13（2026-11-25）：极窄放行收缩兜底——≤400px 视口角色行换行后，行尾 pill 仍可能窄于自身
   nowrap 文本（A1-1 消息区永不横滚）。允许 pill 与文本收缩、文本省略号收尾；宽场景 fit-content
   下 pill 恒取自然宽，布局零变化。文案断言走 textContent（不受视觉省略影响），状态色/图标不变。 */
.swap-pill > span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.swap-pill:hover {
  color: var(--color-accent-strong);
  border-color: color-mix(in srgb, var(--color-accent) 40%, var(--color-border));
  background: color-mix(in srgb, var(--color-accent) 8%, transparent);
}

.swap-pill svg {
  width: 12px;
  height: 12px;
  flex: none;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.swap-pill:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 1px;
}

/* 翻译中：蓝（accent）；图标旋转。 */
.swap-pill--live {
  color: var(--color-accent-strong);
  border-color: color-mix(in srgb, var(--color-accent) 45%, transparent);
  background: color-mix(in srgb, var(--color-accent) 10%, var(--color-panel-soft));
}

.swap-pill--live:hover {
  color: var(--color-accent-strong);
  border-color: color-mix(in srgb, var(--color-accent) 65%, transparent);
  background: color-mix(in srgb, var(--color-accent) 14%, var(--color-panel-soft));
}

.swap-pill--live svg {
  animation: tr-spin 0.9s linear infinite;
}

@keyframes tr-spin {
  to {
    transform: rotate(360deg);
  }
}

/* 完成：绿（success）——无论当前显示译文还是原文。 */
.swap-pill--done {
  color: var(--color-success-strong);
  border-color: color-mix(in srgb, var(--color-success) 45%, transparent);
  background: color-mix(in srgb, var(--color-success) 12%, transparent);
}

.swap-pill--done:hover {
  color: var(--color-success-strong);
  border-color: color-mix(in srgb, var(--color-success) 70%, transparent);
  background: color-mix(in srgb, var(--color-success) 18%, transparent);
}

/* 失败：「重新翻译」红（danger）。 */
.swap-pill--error {
  color: var(--color-danger);
  border-color: color-mix(in srgb, var(--color-danger) 45%, transparent);
  background: color-mix(in srgb, var(--color-danger) 8%, transparent);
}

.swap-pill--error:hover {
  color: var(--color-danger);
  border-color: color-mix(in srgb, var(--color-danger) 80%, transparent);
  background: color-mix(in srgb, var(--color-danger) 14%, transparent);
}

/* 紧邻前元素（error 态「重新翻译」钮 / translating 态进度文本）之后的胶囊让位：抵消基础
   margin-left:auto 与前一元素相邻（间距 = 父行 gap 8px）。
   P3-7（2026-11-27 review round1）：判定扩至 translating——进度文本本态自带 margin-left:auto
   右锚，pill 须 margin-left:0 才能紧贴其右侧成「进度 + 胶囊」行尾簇。 */
.swap-pill--adjacent {
  margin-left: 0;
}

@media (prefers-reduced-motion: reduce) {
  .swap-pill--live svg {
    animation: none;
  }
}
</style>
