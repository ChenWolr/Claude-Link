<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue';
import type { RenderableMessage } from '../../../shared/types/export-image';
import { renderMarkdown } from '../../utils/markdown';
import { copyTextToClipboard } from '../../utils/clipboard';
import { useFileLinkMenuStore } from '../../stores/file-link-menu-store';
import { enrichMarkdown as vEnrich } from '../../directives/enrich-markdown';
import { formatDurationClock, formatEndedAt, formatEndedAtMinute, formatSentAt } from '../../../shared/format-duration';
import { isReasoningReplayApiError } from '../../../shared/upstream-errors';
import MessageAttachments from './MessageAttachments.vue';
import TranslateButton from './TranslateButton.vue';
import TranslationChrome from './TranslationChrome.vue';
import TranslationViewport from './TranslationViewport.vue';
import { useTranslationStore } from '../../stores/translation-store';

const props = defineProps<{ message: RenderableMessage; exportMode?: boolean; interrupted?: boolean }>();

// 导出模式用 export profile：Mermaid 渲染、代码换行、图片 eager、无灯箱按钮化。
// 第五轮方案替换（2026-09-27）：user 气泡不再走 markdown 渲染——CommonMark 把 ≥2 连续空行
// 折叠成一个段距、用户消息中的 markdown 语法（粗体/行内 code/围栏/图片）被渲染成样式，均与
// 输入字面不符。user 气泡纯文本回显见模板分支（插值 + white-space: pre-wrap）。
const renderedContent = computed(() => renderMarkdown(props.message.content, props.exportMode ? 'export' : 'rich'));
const hasContent = computed(() => props.message.content.trim().length > 0);
const attachments = computed(() => props.message.attachments ?? []);

// ── P5 挂载点 A（2026-11-19 UI 五点批次）：assistant 正文位译文/原文二选一（变体三·沉浸替换式）──
// 译文 entry 按 target {kind:'message', messageId} 从 translation-store 投影查得（状态源在主进程）。
// exportMode 一律渲染原文：切换钮、译文视口全部排除（entry 在导出模式恒 undefined
// ——导出快照不受翻译态污染，硬约束）；user 纯文本逐字回显分支不涉翻译；tool/system 不给入口。
const translationStore = useTranslationStore();
const translationEntry = computed(() => {
  if (props.exportMode || props.message.role !== 'assistant' || !hasContent.value) return undefined;
  return translationStore.forTarget(props.message.sessionId, { kind: 'message', messageId: props.message.id });
});
// 替换呈现判定：showingTranslation（变体三视图态）且未中止。stopped=已中止回落原文；
// error 态仍显示视口（错误横条，不整块消失）。
const showTranslation = computed(() => {
  const e = translationEntry.value;
  return !!e && e.showingTranslation && e.status !== 'stopped';
});
// chrome（徽标 + swap pill）可见性：翻译激活且非 stopped（stopped 回落激活前观感，入口钮仍可重开）。
const chromeVisible = computed(() => {
  const e = translationEntry.value;
  return !!e && e.status !== 'stopped';
});
const translationProgress = computed(() => {
  const e = translationEntry.value;
  if (!e || e.totalSegments === 0) return 0;
  return Math.round((e.segments.length / e.totalSegments) * 100);
});
const translateState = computed<'idle' | 'translating' | 'done' | 'error'>(() => {
  const s = translationEntry.value?.status;
  if (s === 'translating') return 'translating';
  if (s === 'error') return 'error';
  if (s === 'done') return 'done';
  return 'idle'; // 无 entry / stopped
});

// 入口钮点击路由（状态语义严格分离）：idle/stopped→START（stopped 重开=缓存前缀命中零重复计费）；
// translating→STOP（唯一「中止」路径：abort 在飞段 + 回落原文）；done→toggleShowing（纯视图切换）；
// error→RETRY（仅失败段）。swap pill 只切视图（toggleShowing），绝不 STOP。
function onTranslateEntryClick(): void {
  const e = translationEntry.value;
  const sid = props.message.sessionId;
  if (!sid) return;
  if (!e || e.status === 'stopped') {
    void translationStore.start(sid, { kind: 'message', messageId: props.message.id }, props.message.content);
    return;
  }
  if (e.status === 'translating') void translationStore.stop(e.translationId);
  else if (e.status === 'error') void translationStore.retry(e.translationId);
  else translationStore.toggleShowing(e.translationId);
}
function onTranslationSwap(): void {
  const e = translationEntry.value;
  if (e) translationStore.toggleShowing(e.translationId);
}
function onTranslationRetry(): void {
  const e = translationEntry.value;
  if (e) void translationStore.retry(e.translationId);
}

// reasoning_replay（DeepSeek thinking 回传 400）错误气泡：附行动建议。
// 结构化标记优先（落库路径打标）；老消息无标记时用共享谓词兜底，兼容历史数据。
const reasoningReplayAdviceVisible = computed(() => {
  if (props.message.role !== 'assistant' || props.message.isError !== true) return false;
  return props.message.apiErrorKind === 'reasoning_replay' || isReasoningReplayApiError(props.message.content);
});

// 本次回复耗时文案（结束后气泡脚注）；P4：恒时钟格式 formatDurationClock（m:ss 补零 0:07 /
// ≥1h H:MM:SS，floor 截断不进位）——不再出现 6.8s 小数秒形态。TurnTimer④与工具行耗时维持
// formatDurationMs 口径（口径差异已知会保留）。
const durationText = computed(() =>
  props.message.durationMs != null ? formatDurationClock(props.message.durationMs) : '',
);

// B3：回合结束时刻（ended_at 持久化）文案；与 TurnTimer 完成态同口径（zh-CN 24 小时制）。
// 老消息/中断回合无记录时不显示（诚实不造数）。
const endedAtText = computed(() => formatEndedAt(props.message.endedAt));

// C6：中断回合脚注。分钟级结束时刻（正常回合保持 formatEndedAt 的 HH:mm:ss 口径，
// 其签名被 tdd-user-message-time-verify S2 钉死勿动——分钟级走新单源 formatEndedAtMinute）。
// isError 气泡不叠中断脚注（发送失败红条路径不与此混淆——规范 C6 边界）。
const interruptedVisible = computed(() =>
  props.interrupted === true && props.message.role === 'assistant' && props.message.isError !== true,
);
const endedAtMinuteText = computed(() =>
  interruptedVisible.value ? formatEndedAtMinute(props.message.endedAt) : '',
);

// S3：用户消息发送时刻（created_at，DB 带 Z UTC / 内存乐观毫秒级 ISO）文案——A3（2026-11-23
// 批次）起渲染于气泡内底部时间行「你 · 发送于 {HH:mm:ss}」（与 AI 耗时行同一 meta 行形态；
// P3 升秒级 2026-11-21——formatSentAt 单源，当天 HH:mm:ss / 跨天 M/d HH:mm:ss）。
// 仅 user 气泡显示；缺失/非法返回空串不渲染（诚实不造数，与 endedAt 同原则）。
const sentAtText = computed(() =>
  props.message.role === 'user' ? formatSentAt(props.message.createdAt) : '',
);

// P6-B（2026-11-21）：markdown 正文文件链接右键委托（事件冒泡到内容容器，.md-file-link 由
// markdown.ts link_open 规则产出、data-clip-path 携带解析后的绝对路径）。左键零动作——右键
// 菜单是唯一交互入口（弹 useFileLinkMenuStore 5 项上下文菜单）。非文件链接（含 http 外链）
// 不拦截（closest 不命中即 return），系统右键菜单照旧；exportMode（导出快照）不弹。
function onContentContextMenu(e: MouseEvent): void {
  const el = (e.target as HTMLElement | null)?.closest?.('.md-file-link') as HTMLElement | null;
  if (!el) return;
  e.preventDefault();
  const p = el.getAttribute('data-clip-path');
  if (p) useFileLinkMenuStore().open(p, e.clientX, e.clientY);
}

// 复制反馈：点击后「已复制」保持 1.2s 再复位（与 InteractionPreview 一致）。
// 复制内容 = 正文 + 附件文件名列表；不含绝对路径/Base64/附件 ID。
const copied = ref(false);
// hb12-CHR-04：复制失败态（复用 copied 的限时反馈机制）。
const copyFailed = ref(false);
// UI13-P11（条目 9）：复制反馈 1.2s 计时器句柄组件级收敛——重复点击先清旧 timer（反馈窗口
// 不叠加），卸载清除（长会话滚动中气泡销毁后 timer 不再触达 reactive 状态）。
let copyFeedbackTimer: number | null = null;
function scheduleCopyFeedbackReset(reset: () => void): void {
  if (copyFeedbackTimer) clearTimeout(copyFeedbackTimer);
  copyFeedbackTimer = window.setTimeout(() => {
    copyFeedbackTimer = null;
    reset();
  }, 1200);
}
onBeforeUnmount(() => {
  if (copyFeedbackTimer) {
    clearTimeout(copyFeedbackTimer);
    copyFeedbackTimer = null;
  }
});
async function copyMessage(): Promise<void> {
  const text = props.message.content;
  const names = attachments.value.map((a) => a.filename);
  const parts: string[] = [];
  if (text.trim()) parts.push(text);
  if (names.length > 0) parts.push(`[附件] ${names.join('、')}`);
  const out = parts.join('\n');
  if (!out.trim()) return;
  // hb12-CHR-04：复制失败置错误态，不再静默。（SA-2：改走 copyTextToClipboard 统一回退——
  // 网页端非安全上下文 clipboard 为 undefined 时降级 execCommand，仍失败返回 false 进此分支，
  // 不再是 ?. 链静默无操作。）
  const ok = await copyTextToClipboard(out);
  if (!ok) {
    copyFailed.value = true;
    scheduleCopyFeedbackReset(() => {
      copyFailed.value = false;
    });
    return;
  }
  copied.value = true;
  scheduleCopyFeedbackReset(() => {
    copied.value = false;
  });
}
</script>

<template>
  <!-- UI13-P5：根元素包一层 bubble-wrap wrapper（单根保 attrs 透传——MessageList 的 msg-transition
       class 走 fallthrough，多根 fragment 会静默丢类）。对齐方向自 .bubble--* 迁移到 wrap：
       wrap 承接原 align-self；A3（2026-11-23）后时间行在气泡内，wrap 内只有气泡一个子元素。 -->
  <div :class="['bubble-wrap', `bubble-wrap--${message.role}`]"
       :data-testid="message.role === 'user' ? 'user-bubble-wrap' : undefined">
    <div :class="['bubble', `bubble--${message.role}`, { 'bubble--error': message.isError === true }]">
      <!-- UI13-P5：user 的「你」角色头移除（元信息迁至时间行；A3（2026-11-23）后在气泡内 meta--sent
           行）；system 本无角色头，
           assistant/tool 的「Claude」头保留（渲染逐字节不变）。v-if 排除 user 后 role 类型收窄，
           原 `role === 'user' ? '你' : 'Claude'` 三元成不可达死代码且 vue-tsc 报 TS2367，
           故直书 Claude 字面。
           P5 挂载点 A：role 行包进 .bubble__role-row（flex，原型 role-row :161 形态）——
           role 文本右侧挂 TranslationChrome（翻译激活且非 stopped 时显示；swap pill 推行尾）。 -->
      <div v-if="message.role !== 'system' && message.role !== 'user'" class="bubble__role-row">
        <span class="bubble__role">Claude</span>
        <TranslationChrome
          v-if="translationEntry && chromeVisible"
          :status="translationEntry.status"
          :progress="translationProgress"
          :showing-translation="showTranslation"
          @swap="onTranslationSwap"
        />
      </div>
      <!-- user 气泡纯文本逐字回显（第五轮方案，2026-09-27）：插值自动 HTML 转义防 XSS，
           white-space: pre-wrap 按原文显示——气泡显示文本 === 实际发送文本 === 落库文本。
           不挂 v-enrich（mermaid/灯箱增强仅适用 markdown HTML）、不挂 markdown-body
           （纯文本无子元素，其语义失效）。 -->
      <div v-if="hasContent && message.role === 'user'" class="bubble__content">{{ message.content }}</div>
      <!-- P5 挂载点 A：assistant 正文位原文/译文二选一（变体三·沉浸替换式——译文原位替换正文
           渲染，非追加块）。showTranslation=false（未翻译/已切原文/已中止/导出模式）回落原文
           markdown 分支，渲染逐字节不变。 -->
      <TranslationViewport
        v-else-if="hasContent && showTranslation && translationEntry"
        :translation-id="translationEntry.translationId"
        @retry="onTranslationRetry"
      />
      <!-- assistant/系统/工具仍走 markdown 渲染（v-html + 灯箱/mermaid 增强），行为零变化。
           P6-B：文件链接交互入口唯一化为右键菜单（@contextmenu 委托，exportMode 不弹）；左键零动作。 -->
      <div v-else-if="hasContent" class="bubble__content markdown-body" v-html="renderedContent" v-enrich @contextmenu="!exportMode && onContentContextMenu($event)" />
      <!-- A3/A4（2026-11-23）：气泡内底部 meta 行——时间行 + 行尾复制钮，四条互斥分支共用 .bubble__meta：
           ①中断脚注（assistant）②用户发送时间 ③AI 耗时·结束于 ④无时间行时只承载复制钮。
           时间缺失 / 非法时对应分支不渲染（诚实不造数）；导出模式渲染 ①②③（无复制钮、无队列标）。 -->
      <!-- A3（2026-11-23）：user「发送于」时刻渲染于气泡内底部时间行（meta 链分支②，与 AI 耗时行
           同形态）；门控同口径（缺失/非法 sentAtText 空串整行不渲染、无空行残留）。 -->
      <div v-if="reasoningReplayAdviceVisible" class="bubble__advice" data-testid="reasoning-replay-advice">
        <span class="bubble__meta-spacer"></span>
        <button
          v-if="!exportMode && (message.role === 'user' || message.role === 'assistant')"
          type="button"
          class="bubble__copy"
          :title="copyFailed ? '复制失败' : copied ? '已复制' : '复制消息'"
          @click="copyMessage"
        >
          <svg v-if="!copied" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M16 1H4a2 2 0 0 0-2 2v12h2V3h12V1zm3 4H8a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2zm0 16H8V7h11v14z" />
          </svg>
          <svg v-else viewBox="0 0 24 24" aria-hidden="true">
            <path d="M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41L9 16.17z" />
          </svg>
        </button>
      </div>
      <div v-else-if="message.role === 'user' && sentAtText" class="bubble__meta bubble__meta--sent">
        <svg class="bubble__meta-clock" viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7v5l3.5 2" />
        </svg>
        <span class="bubble__meta-duration">你 · 发送于</span>
        <span class="bubble__meta-stamp">{{ sentAtText }}</span>
        <span
          v-if="!exportMode && message.parentTaskId"
          class="bubble__queue-tag"
          title="此消息由队列任务到点/立即执行时发送"
        >来自队列</span>
        <span class="bubble__meta-spacer"></span>
        <button
          v-if="!exportMode && (message.role === 'user' || message.role === 'assistant')"
          type="button"
          class="bubble__copy"
          :title="copyFailed ? '复制失败' : copied ? '已复制' : '复制消息'"
          @click="copyMessage"
        >
          <svg v-if="!copied" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M16 1H4a2 2 0 0 0-2 2v12h2V3h12V1zm3 4H8a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2zm0 16H8V7h11v14z" />
          </svg>
          <svg v-else viewBox="0 0 24 24" aria-hidden="true">
            <path d="M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41L9 16.17z" />
          </svg>
        </button>
        <div class="bubble__advice-title">已自动重试一次；若仍失败，可：</div>
        <ul class="bubble__advice-list">
          <li>手动重试（重新发送上一条消息）</li>
          <li>压缩会话后重试（/compact，缩短需回传的思考历史）</li>
          <li>更换供应商：Anthropic 直连或 GLM Anthropic 端点（不经 OpenAI 转换桥）</li>
        </ul>
      </div>
      <MessageAttachments v-if="attachments.length" :attachments="attachments" :export-mode="exportMode" />
        <span class="bubble__meta-spacer"></span>
        <button
          v-if="!exportMode && (message.role === 'user' || message.role === 'assistant')"
          type="button"
          class="bubble__copy"
          :title="copyFailed ? '复制失败' : copied ? '已复制' : '复制消息'"
          @click="copyMessage"
        >
          <svg v-if="!copied" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M16 1H4a2 2 0 0 0-2 2v12h2V3h12V1zm3 4H8a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2zm0 16H8V7h11v14z" />
          </svg>
          <svg v-else viewBox="0 0 24 24" aria-hidden="true">
            <path d="M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41L9 16.17z" />
          </svg>
        </button>
      </div>
      <div v-else-if="!exportMode && (message.role === 'user' || message.role === 'assistant')" class="bubble__meta bubble__meta--bare">
        <span class="bubble__meta-spacer"></span>
        <button
          type="button"
          class="bubble__copy"
          :title="copyFailed ? '复制失败' : copied ? '已复制' : '复制消息'"
          @click="copyMessage"
        >
          <svg v-if="!copied" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M16 1H4a2 2 0 0 0-2 2v12h2V3h12V1zm3 4H8a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2zm0 16H8V7h11v14z" />
          </svg>
          <svg v-else viewBox="0 0 24 24" aria-hidden="true">
            <path d="M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41L9 16.17z" />
          </svg>
        </button>
      <!-- C6：中断回合脚注——「已中断 · 结束于 {HH:MM}」；endedAt 缺失（老数据）只显「已中断」
           （无数据不造数）。中断回合 durationMs/endedAt 虽照常落库，此处不再显示正常耗时。
           B3：正常块只展示 耗时 + 结束时间（费用不再展示）；门控 durationMs || endedAt（hb13-v 批C
           注释纠偏：原「门控仅 durationMs」漏 B3 扩的 endedAt 半边），老消息无结束时刻只显示耗时。 -->
      <div v-if="interruptedVisible" class="bubble__meta" data-testid="bubble-meta-interrupted">
        <span class="bubble__meta-interrupted">已中断</span>
        <span v-if="endedAtMinuteText" class="bubble__meta-end">· 结束于 {{ endedAtMinuteText }}</span>
      </div>
      <div v-else-if="message.durationMs || message.endedAt" class="bubble__meta">
        <svg v-if="durationText" class="bubble__meta-clock" viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7v5l3.5 2" />
        </svg>
        <span v-if="durationText" class="bubble__meta-duration">{{ durationText }}</span>
        <span v-if="endedAtText" class="bubble__meta-end">· 结束于 {{ endedAtText }}</span>
  max-width: 100%;
      </div>
      <!-- 仅 user / assistant 消息提供复制按钮；tool / system 不需要。
           流式布局放在内容正下方独立一行，避免与正文重叠。
           P5 挂载点 A：copy 行同排追加翻译入口钮（用户裁决「仍在 copy 行」）——绝对定位并排
           （copy 钮 right:0 不动，译钮 right:44px）；翻译激活（translating/error）时常显以承接
           「进行中再点=中止 / 失败可重试」，否则随 hover 显现（与 copy 行既有语言一致）。 -->
      <button
        v-if="!exportMode && (message.role === 'user' || message.role === 'assistant')"
        type="button"
        class="bubble__copy"
        :title="copyFailed ? '复制失败' : copied ? '已复制' : '复制消息'"
        @click="copyMessage"
      >
        <svg v-if="!copied" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M16 1H4a2 2 0 0 0-2 2v12h2V3h12V1zm3 4H8a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2zm0 16H8V7h11v14z" />
        </svg>
        <svg v-else viewBox="0 0 24 24" aria-hidden="true">
          <path d="M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41L9 16.17z" />
        </svg>
      </button>
      <TranslateButton
        v-if="!exportMode && message.role === 'assistant' && hasContent"
        class="bubble__translate"
        :class="{ 'bubble__translate--active': translateState === 'translating' || translateState === 'error' }"
        :state="translateState"
        :progress="translationProgress"
        :error-text="translationEntry?.error"
        @click="onTranslateEntryClick"
      />
    </div>
    <!-- UI13-P5：user 消息元信息行（气泡正下方、随气泡右对齐）——「你 · 发送于 {HH:mm:ss}」
         （formatSentAt 单源：P3 升秒级——当天 HH:mm:ss、跨天 M/d HH:mm:ss；缺失/非法为空串
         整行不渲染，诚实不造数）+ 时钟 svg（P3 对齐②脚注视觉语言，同 .bubble__meta-clock 同形）
         +「来自队列」标签（自原角色头迁入，导出快照不含运行态标签）。 -->
    <div v-if="message.role === 'user' && sentAtText" class="bubble-caption">
      <svg class="bubble-caption-clock" viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="12" cy="12" r="9" />
        <path d="M12 7v5l3.5 2" />
      </svg>
      你 · 发送于 {{ sentAtText }}
      <!-- 队列任务到点/立即执行发出的消息标（导出快照不含运行态标签） -->
      <span
        v-if="!exportMode && message.parentTaskId"
        class="bubble__queue-tag"
        title="此消息由队列任务到点/立即执行时发送"
      >来自队列</span>
    </div>
  </div>
</template>

<style scoped>
/* UI13-P5：消息根 wrapper（气泡；A3（2026-11-23）后时间行在气泡内，wrap 内只有气泡）。
   原 .bubble--* 的对齐方向迁移至此——
   MessageList 列布局（.message-list__inner flex column）下 wrap 成为直接子项：wrap 承接
   原 align-self；TaskQueuePanel 子 agent 域有
   :deep(.bubble-wrap){width:100%;align-self:stretch} 覆盖（wrap 先撑满、气泡 100% 仍成立）。
   A1（2026-11-23）：wrap 按内容自适应且此前无上限——Markdown 表格 / 代码块长行 / 行内公式 / Mermaid 的最小宽度把 wrap 顶开，内部 `overflow:auto` 永不触发、外层 scroller 出横向滚动条；封顶后宽元素回到自身内部滚动。 */
.bubble-wrap {
  display: flex;
  flex-direction: column;
}

.bubble-wrap--user {
  align-self: flex-end;
  align-items: flex-end;
}

.bubble-wrap--assistant,
.bubble-wrap--tool {
  align-self: flex-start;
  align-items: flex-start;
}

/* UI13 评审 r1 P3-2：system 气泡恢复批次前水平居中——原 .bubble--system{align-self:center}
   在收缩 wrap 内成 no-op，居中须由 wrap 承接（align-self: center 使 wrap 在列内水平居中，
   align-items: center 使内部气泡随之居中）。 */
.bubble-wrap--system {
  align-self: center;
  align-items: center;
}

.bubble {
  max-width: 75%;
  padding: 12px 16px;
  border-radius: var(--radius-md);
}

/* 用户气泡：accent 染色卡片——淡彩底 + 右侧 3px accent 色条 + accent 派生描边。
   color-mix 跟随主题变量，9 套主题自动适配；不再写死 accent 实心填充，避免饱和
   纯色块在暖纸/草香等柔和主题上突兀廉价。右色条镜像助手气泡左色条，共享卡片语言。 */
.bubble--user {
  /* UI13-P5：align-self: flex-end 迁移至 .bubble-wrap--user（wrap 承接，气泡经 align-items 同侧） */
  /* A2（2026-11-23）：上限放开到整列（与 .bubble--assistant 同值同参照系）；wrap 已由 A1 封顶 100%，两者一致 = 气泡最宽占满消息列、与工具行 / 思考块同宽。 */
  max-width: 100%;
  background: color-mix(in srgb, var(--color-accent) 12%, var(--color-panel-soft));
  color: var(--color-text);
  border: 1px solid color-mix(in srgb, var(--color-accent) 30%, transparent);
  border-right: 3px solid var(--color-accent);
  box-shadow: var(--ring-light), var(--elevation-1);
}

/* 助手消息：左对齐气泡（微信式分层）。panel-soft 底 + 边框与 bg 拉开层次；
   左侧 accent 色条作为「Claude 回复」强标识，让每条回复边界一眼可辨（claude-link
   无头像行，需靠色条+容器替代 openhanako 的头像锚点）。 */
.bubble--assistant {
  /* UI13-P5：align-self: flex-start 迁移至 .bubble-wrap--assistant（wrap 承接，气泡经 align-items 同侧） */
  max-width: 100%;
  padding: 12px 16px;
  background: var(--color-panel-soft);
  border: 1px solid var(--color-border);
  border-left: 3px solid var(--color-accent);
  border-radius: var(--radius-md);
  box-shadow: var(--ring-light), var(--elevation-1);
  row-gap: 4px;
}

.bubble--system {
  align-self: center;
  background: transparent;
  border: 1px solid var(--color-border);
  color: var(--color-text-muted);
  max-width: 90%;
  font-size: 0.8125rem;
}

.bubble--tool {
  align-self: flex-start;
  background: var(--color-panel);
  border: 1px solid var(--color-border);
  max-width: 90%;
  box-shadow: var(--ring-light), var(--elevation-1);
}

/* 错误消息（isError 标记：API Error 文案 / system:interaction_cancelled 等）：fail 色
   红边红字，与 ChatPage .chat-error 同款 color-mix 配方。置于角色气泡规则之后，
   border-color 覆盖 user/assistant 的 accent 色条，整圈描边归一为红色系。 */
.bubble--error {
  border-color: color-mix(in srgb, var(--color-fail) 50%, transparent);
  background: color-mix(in srgb, var(--color-fail) 12%, transparent);
  color: var(--color-fail-strong);
}

/* reasoning_replay 行动建议：红气泡内的次级列表，边界线分隔正文与建议。 */
.bubble__advice {
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px solid color-mix(in srgb, var(--color-fail) 30%, transparent);
  font-size: 0.8125rem;
  line-height: 1.6;
}

.bubble__advice-title {
  font-weight: 600;
}

.bubble__advice-list {
  margin: 4px 0 0;
  padding-left: 1.1em;
  list-style: disc;
}

/* P5 挂载点 A：role 行容器（原型 .bubble__role-row :161 形态——flex + gap 8px + margin-bottom
   6px；原 .bubble__role 的 margin-bottom 迁入此行，role 文本样式不变）。 */
.bubble__role-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
}

.bubble__role {
  font-size: 0.6875rem;
  font-weight: 700;
  text-transform: uppercase;
  opacity: 0.7;
  display: flex;
  align-items: center;
  gap: 6px;
}

/* 队列任务消息标：accent 14% 底、accent-strong 字、pill */
.bubble__queue-tag {
  flex-shrink: 0;
  border-radius: 999px;
  background: color-mix(in srgb, var(--color-accent) 14%, transparent);
  color: var(--color-accent-strong);
  padding: 1px 7px;
  font-size: 0.625rem;
  text-transform: none;
  letter-spacing: 0;
}

.bubble--user .bubble__role,
.bubble--assistant .bubble__role,
.bubble--tool .bubble__role {
  color: var(--color-accent-strong);
}

.bubble__content {
  word-break: break-word;
  line-height: 1.5;
}

/* 助手正文行高加大到 1.75，长回复阅读更舒展（对齐 openhanako）。 */
.bubble--assistant .bubble__content {
  white-space: nowrap;
}

/* 无时间行的 meta 行（A3-5）：只剩行尾复制钮——不留分隔线与 8px 上间距。 */
.bubble__meta--bare {
  margin-top: 4px;
  padding-top: 0;
  border-top: 0;
}

.bubble__meta-spacer {
  flex: 1 1 0;
  min-width: 0;
}

/* 时间行文本项可收缩省略（A7-3）：右栏可拖到 240px，气泡内容宽只剩约 106px，小于整行宽度——
   文本项收缩省略，保证行尾复制钮不被挤出气泡、被卡片 overflow:hidden 裁切。
   常规宽度下整行不换行，行的 max-content 仍决定气泡宽度（A3-7 不受影响）。 */
.bubble__meta-duration,
.bubble__meta-end,
.bubble__meta-interrupted,
.bubble__meta-stamp {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  line-height: 1.75;
}

.bubble__content :deep(p) {
  margin: 0 0 0.25rem;
}

.bubble__content :deep(p:last-child) {
  margin-bottom: 0;
}

/* user 气泡纯文本逐字回显（第五轮方案）：white-space: pre-wrap 保留原文换行与连续空行，
   长行折行仍靠 .bubble__content 基础规则继承的 word-break: break-word。 */
.bubble--user .bubble__content {
  white-space: pre-wrap;
}

.bubble__content :deep(pre) {
  margin: 0;
}

/* 文件链接（p3/W2）：markdown 正文中的文件链接按钮化样式（对齐效果图 .file-link）——
   accent 色 + 点状下划线标示「可交互」（P6-B 起交互入口为右键菜单，左键零动作；cursor/样式
   系列保留仍可达），与普通网页外链区分；v-html 内容须 :deep 穿透。hover 切实线下划线给明确
   可交互反馈。 */
.bubble__content :deep(.md-file-link) {
  color: var(--color-accent-strong);
  font-weight: 500;
  cursor: pointer;
  text-decoration: underline dotted;
  text-decoration-color: color-mix(in srgb, var(--color-accent) 55%, transparent);
  text-underline-offset: 4px;
}

.bubble__content :deep(.md-file-link:hover) {
  text-decoration-style: solid;
  color: var(--color-accent);
}

/* 回复脚注（耗时 + 结束时间，B3 起不再展示费用）：紧贴内容下方，细分隔线不打断正文流；
   muted 色 + 时钟图标，耗时数字 tabular-nums 固定宽度不抖动。
   A3/A4：行占满气泡内容宽，承载行尾复制钮；nowrap 使该行决定气泡最小宽度（A3-7）。 */
.bubble__meta {
  margin-top: 8px;
  padding-top: 6px;
  border-top: 1px solid var(--color-border);
  display: flex;
  width: 100%;
  align-items: center;
  gap: 5px;
  font-size: 0.6875rem;
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
}

/* C6：中断回合脚注「已中断」字样（fail 语义色 + 加粗，与 ToolCallBlock ✗ 已中断同族）。 */
.bubble__meta-interrupted {
  color: var(--color-fail-strong);
  font-weight: 600;
}

.bubble__meta-clock {
  width: 0.75rem;
  height: 0.75rem;
  fill: none;
  stroke: var(--color-accent-strong);
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
  opacity: 0.85;
}

.bubble__meta-duration {
  color: var(--color-text);
  font-weight: 600;
}

.bubble__meta-end {
  opacity: 0.8;
}

/* .bubble__meta-stamp 无自身样式：收缩省略由上方 duration/end/interrupted/stamp 组规则承载 */

/* A4（2026-11-23）后气泡内已无绝对定位子元素；保留 relative 作为后代定位锚点，不删。 */
.bubble {
  position: relative;
}

/* 复制钮（A4）：meta 行行尾的常显图标钮——13px 图标 + radius-sm + panel-soft 底 + border 描边。
   配色全走主题 token，11 套色板自动跟随。 */
.bubble__copy {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 4px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-panel-soft);
  color: var(--color-text-muted);
  cursor: pointer;
  transition: opacity 0.15s ease, background-color 0.15s ease, color 0.15s ease, border-color 0.15s ease;
}

.bubble__copy svg {
  width: 13px;
  height: 13px;
  fill: currentColor;
  display: block;
}

/* hover 按钮自身：切到主题 accent 色，给明确「可点」反馈 */
.bubble__copy:hover {
  opacity: 1;
  color: var(--color-accent-strong);
  background: color-mix(in srgb, var(--color-accent) 12%, var(--color-panel-soft));
  border-color: color-mix(in srgb, var(--color-accent) 40%, var(--color-border));
}

/* 复制成功瞬间：accent 强色 + 拉满不透明度，给明确反馈 */
.bubble__copy[title='已复制'] {
  opacity: 1;
  color: var(--color-accent-strong);
  background: color-mix(in srgb, var(--color-accent) 18%, var(--color-panel-soft));
  border-color: color-mix(in srgb, var(--color-accent) 50%, var(--color-border));
}

/* P5 翻译入口钮：copy 行并排（用户裁决「仍在 copy 行」）——绝对定位 right:44px（copy 钮
   right:0 不动）、同 bottom:-26px 槽位。默认随 hover 显现（与 copy 行既有语言一致）；
   翻译激活（translating=可中止 / error=可重试）时 --active 常显，中止/重试入口不要求悬停。
   z-index:1 压在 hover 命中桥（::after）之上，可达性同 copy 钮。 */
.bubble__translate {
  position: absolute;
  right: 44px;
  bottom: -26px;
  opacity: 0;
  pointer-events: none;
  z-index: 1;
  transition: opacity 0.15s ease;
}

.bubble:hover .bubble__translate,
.bubble__translate:focus-visible {
  opacity: 1;
  pointer-events: auto;
}

.bubble__translate--active {
  opacity: 1;
  pointer-events: auto;
}
</style>
