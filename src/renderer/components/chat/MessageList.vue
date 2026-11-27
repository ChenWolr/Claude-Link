<script setup lang="ts">
import { ref, watch, nextTick, computed, onMounted, onBeforeUnmount } from 'vue';
import type { Message } from '../../../shared/types/session';
import type { TurnFileDiffItem, TurnFileDiffTurnSummary } from '../../../shared/types/turn-file-diff';
import MessageBubble from './MessageBubble.vue';
import StreamRenderer from './StreamRenderer.vue';
import ProcessGroup from './ProcessGroup.vue';
import ThinkingBlock from './ThinkingBlock.vue';
import StalledBanner from './StalledBanner.vue';
import ApiRetryBanner from './ApiRetryBanner.vue';
import TurnFileChangesCard from './TurnFileChangesCard.vue';
import TurnDiffDialog from './TurnDiffDialog.vue';
import TranslateButton from './TranslateButton.vue';
import TranslationChrome from './TranslationChrome.vue';
import TranslationViewport from './TranslationViewport.vue';
import { groupMessagesForRender, computeStats, type RenderItem } from '../../utils/group-messages';
import type { RenderableMessage } from '../../../shared/types/export-image';
import { copyTextToClipboard } from '../../utils/clipboard';
import { mapFinalTextToTurnStart } from '../../utils/turn-diff-attach';
import { useSessionStore } from '../../stores/session-store';
import { useTurnDiffStore, type TurnDiffPatchTarget } from '../../stores/turn-diff-store';
import { useTranslationStore } from '../../stores/translation-store';
import { shouldHidePersistedForStreaming } from '../../../shared/turn-boundary';
// P4（2026-11-21 批次）：turnFootnote interrupted/error 分支的耗时数字与②气泡脚注同一时钟格式
// 入口（formatDurationClock 恒 m:ss/H:MM:SS）。本组件无 formatDurationMs 消费（streamTimerText
// 已随计时器迁移出 MessageList，历史 C4 钉在 tdd-c-chat-stream 卷基线红面中）。
import { formatDurationClock } from '../../../shared/format-duration';

const props = defineProps<{
  messages: Message[];
  streamingContent: string;
  streamingThinking: string;
  streamingTool: string;
  sending?: boolean;
  // 导出模式：直接渲染稳定 RenderItem 切片（隐藏 renderer 预分组好），不重复分组、不流式去重、
  // 不自动滚底、不短会话贴底、关闭交互。exportItems 存在时优先用它。
  exportMode?: boolean;
  exportItems?: RenderItem[];
}>();

const sessionStore = useSessionStore();
const translationStore = useTranslationStore();
const container = ref<HTMLElement | null>(null);
// OPT-6：内层内容 wrapper（ResizeObserver 观察面）。
const innerRef = ref<HTMLElement | null>(null);

// 主聊天流：parentAgentId === null 的消息（子 agent 过程抽到右侧「子Agent」Tab）。
// 分组规则（最小颗粒度 + 因果配对 + 正文独立气泡）见 utils/group-messages.ts。
const mainFlowMessages = computed(() => props.messages.filter((m) => !m.parentAgentId));

// C6（UI 补全）：中断回合最终正文 id 集合。渲染层推断（00-review-summary §5-D2② 裁决）：
// 本回合存在中止系统行（system:aborted，cli-shared.ts:208 单点）且该气泡为回合最终正文，
// 零 IPC/落库改动。合并单元沿用末段 id（ec67675）→ 推断 id 与渲染气泡 message.id 恒等。
const interruptedFinalTextIds = computed<Set<string>>(() => {
  const source: RenderableMessage[] = props.exportItems
    ? props.exportItems.flatMap((it) => (it.type === 'fold' ? it.messages : [it.message]))
    : mainFlowMessages.value;
  const out = new Set<string>();
  let aborted = false;
  let lastBodyId: string | null = null;
  const settle = (): void => {
    if (aborted && lastBodyId) out.add(lastBodyId);
    aborted = false;
    lastBodyId = null;
  };
  for (const m of source) {
    if (m.role === 'user') { settle(); continue; } // 新回合边界：结算上一回合
    if (m.eventType === 'system' && m.processKind === 'system:aborted') aborted = true;
    if (m.role === 'assistant' && m.eventType === 'message' && m.processKind === null) lastBodyId = m.id;
  }
  settle(); // 末回合
  return out;
});

// ── 轮末文件改动卡片（turn-diff，计划 §4-P5）──
// 挂载链：回合最终 assistant 正文（attachMap 锚点）→ summary 命中该回合 → 卡片挂正文气泡后；
// 行点击打开 TurnDiffDialog（单例，懒加载单文件 patch）。fold 项后不挂；导出模式不挂。
const turnDiffStore = useTurnDiffStore();
// 挂载锚点：回合最终 assistant 正文消息 id → { turnStartMessageId, endMessageId }。
const turnDiffAttachMap = computed(() => mapFinalTextToTurnStart(mainFlowMessages.value));
// 当前活动会话的摘要按回合起点索引（null=尚未拉到 → 整体不出卡片）。
const summariesByTurnStart = computed<Map<string, TurnFileDiffTurnSummary> | null>(() => {
  const sid = sessionStore.activeSession?.id;
  if (!sid) return null;
  const list = turnDiffStore.summariesBySession[sid];
  if (!list) return null;
  const map = new Map<string, TurnFileDiffTurnSummary>();
  for (const s of list) map.set(s.turnStartMessageId, s);
  return map;
});
// 消息 id → 该消息之后要挂的卡片 summary。条件：attachMap 命中 + summary 存在且 items 非空
// + 非进行中回合（sending && 该回合起点 === 当前回合起点 → 上一轮 summary 可能是陈旧数据，
// 回合结束防抖重拉后自然显形）。
const turnDiffCards = computed<Map<string, TurnFileDiffTurnSummary>>(() => {
  const out = new Map<string, TurnFileDiffTurnSummary>();
  if (props.exportMode) return out;
  const byTurn = summariesByTurnStart.value;
  if (!byTurn) return out;
  for (const item of renderItems.value) {
    if (item.type !== 'message') continue;
    const attach = turnDiffAttachMap.value.get(item.message.id);
    if (!attach) continue;
    const summary = byTurn.get(attach.turnStartMessageId);
    if (!summary || summary.items.length === 0) continue;
    if (props.sending && summary.turnStartMessageId === turnDiffStore.currentTurnStartMessageId) continue;
    out.set(item.message.id, summary);
  }
  return out;
});
// R3：摘要拉取失败轻提示行——attachMap 命中但该轮 summary 未加载成功（该回合摘要缺席）且
// summariesError 非空时，在该轮正文气泡后出一条轻提示 +「重试」。样式对齐 ChangesPanel error
// 横条 token（--color-danger / --radius-sm / color-mix）。导出模式不出（与卡片一致）；
// 进行中回合不出（该轮尚未结束，摘要本就不存在，不得误报失败）；该轮已有 summary
//（含 items 为空的「无改动轮」）不出——那是合法空态，不是失败。
const turnDiffErrorRows = computed<Set<string>>(() => {
  const out = new Set<string>();
  if (props.exportMode) return out;
  if (!turnDiffStore.summariesError) return out;
  const byTurn = summariesByTurnStart.value;
  for (const item of renderItems.value) {
    if (item.type !== 'message') continue;
    const attach = turnDiffAttachMap.value.get(item.message.id);
    if (!attach) continue;
    if (byTurn?.has(attach.turnStartMessageId)) continue;
    if (props.sending && attach.turnStartMessageId === turnDiffStore.currentTurnStartMessageId) continue;
    out.add(item.message.id);
  }
  return out;
});
// 「重试」：强制重拉当前会话摘要（force 绕过缓存早退；失败不缓存故重拉即重试）。
function retryTurnDiffSummaries(): void {
  const sid = sessionStore.activeSession?.id;
  if (!sid) return;
  void turnDiffStore.loadSummaries(sid, true);
}
// 弹窗打开目标（单例 ref，弹窗挂本组件同级；关闭置 null 还原焦点）。
const turnDiffTarget = ref<TurnDiffPatchTarget | null>(null);
function openTurnDiff(messageId: string, item: TurnFileDiffItem): void {
  const sid = sessionStore.activeSession?.id;
  const attach = turnDiffAttachMap.value.get(messageId);
  if (!sid || !attach) return;
  turnDiffTarget.value = {
    sessionId: sid,
    turnStartMessageId: attach.turnStartMessageId,
    endMessageId: attach.endMessageId,
    path: item.path,
  };
}

// 力度② turn-boundary 去重：发送中，若对应流式块非空（流式端点），隐藏本回合已落库的
// text/thinking（message 事件已即时落库为唯一真相，流式块负责实时预览，二者不重复显示）；
// 流式为空（非流式端点）则正常显示已落库内容。工具/系统组始终显示。回合结束(sending=false)
// 流式清空，已落库 text/thinking 接管显示——多段正文按原位穿插呈现（设计决策 #6）。
const renderItems = computed<RenderItem[]>(() => {
  // 导出模式：渲染隐藏 renderer 预分组好的稳定切片，不重复分组、不流式去重。
  if (props.exportItems) return props.exportItems;
  const all = groupMessagesForRender(mainFlowMessages.value);
  if (!props.sending) return all;
  const hideText = props.streamingContent !== '';
  const hideThinking = props.streamingThinking !== '';
  if (!hideText && !hideThinking) return all;
  // 本回合消息 id 集合（基于 store.messages 的 turnStartIndex）。
  const turnIds = new Set<string>();
  const msgs = sessionStore.messages;
  for (let i = sessionStore.turnStartIndex; i < msgs.length; i += 1) {
    turnIds.add(msgs[i].id);
  }
  // 去重：落库即清（P1-5）后流式块只含「未落库的当前段」，已落库早段不再被本回合批量隐藏、
  // 在后续段流式期间保持原位显示；去重谓词（N12）改「前缀匹配」——流式块以已落库内容为前缀
  // （或相等）即隐藏，覆盖后台快照残留（快照=已落库前缀+新尾巴，切回不再双显）。
  const out: RenderItem[] = [];
  for (const item of all) {
    if (item.type === 'message') {
      const isMainAssistantText = item.message.role === 'assistant' && item.message.eventType === 'message' && !item.message.parentAgentId;
      if (!(hideText && isMainAssistantText && turnIds.has(item.message.id) && shouldHidePersistedForStreaming(item.message.content, props.streamingContent))) out.push(item);
      continue;
    }
    if (hideThinking || hideText) {
      const filtered = item.messages.filter((m) => {
        if (!turnIds.has(m.id)) return true;
        // 前缀命中的已落库 thinking/正文才隐藏（残余双显窗口 + 后台快照前缀残留兜底）。
        if (hideThinking && m.role === 'assistant' && m.eventType === 'thinking' && !m.parentAgentId && shouldHidePersistedForStreaming(m.content, props.streamingThinking)) return false;
        if (hideText && m.role === 'assistant' && m.eventType === 'message' && !m.parentAgentId && shouldHidePersistedForStreaming(m.content, props.streamingContent)) return false;
        return true;
      });
      if (filtered.length === 0) continue;
      if (filtered.length !== item.messages.length) {
        out.push({ ...item, messages: filtered, stats: computeStats(filtered) });
        continue;
      }
    }
    out.push(item);
  }
  return out;
});

// F1（2026-11-15 八问题批次）：回合终态脚注——该回合最后内容块之后的独立载体（renderItems
// 循环后的列表尾，正文结尾/工具+思考结尾/纯工具/纯文本四形态共用同一载体，与尾部消息类型无关）。
// 数据源：当次回合内存 meta（use-chat turn_ended 两分支经 setTurnFootnote 无条件记账；markRunning
// 新回合边界清槽 → 恒只显最新回合）。
// P2（2026-11-21 批次）：success 形态不再渲染（信息无损——②气泡脚注与④TurnTimer 完成态在场）；
// DB lastTurn* 回落是 success 形态专用载体（V12 只在成功回合双写）→ 一并不渲染（原
// network_interrupted 让位判定随回落整体消失死亡代码化，一并删除）；interrupted/error 保留。
// exportMode 不渲染（导出面不新增载体）；sending 期间回合未终，不渲染。
const turnFootnote = computed<{ text: string; kind: 'interrupted' | 'error' } | null>(() => {
  if (props.exportMode) return null;
  if (props.sending) return null;
  const sid = sessionStore.activeSession?.id;
  if (!sid) return null;
  const note = sessionStore.turnFootnote[sid];
  if (note) {
    // P2：success 形态不再渲染（信息无损——②气泡脚注与④TurnTimer 完成态在场）。
    if (note.outcome === 'success') return null;
    // P4：耗时数字与②气泡脚注同一时钟格式入口（恒 m:ss/H:MM:SS，不再小数秒）。
    const dur = note.durationMs > 0 ? formatDurationClock(note.durationMs) : '';
    if (note.outcome === 'interrupted') {
      return { kind: 'interrupted', text: dur ? `已中断 · 运行 ${dur}` : '已中断' };
    }
    return { kind: 'error', text: dur ? `失败 · 运行 ${dur}` : '失败' };
  }
  return null;
});

// 焦点跟随：发送中，最后一个 fold 自动展开（active）；用户手动展开过的保留。发送结束按 foldable 规则。
const activeFoldId = computed<string | null>(() => {
  if (!props.sending) return null;
  for (let i = renderItems.value.length - 1; i >= 0; i -= 1) {
    const it = renderItems.value[i];
    if (it.type === 'fold') return it.key;
  }
  return null;
});

// OPT-6：跟底滚动 + 回底按钮。核心约束：用户上滚阅读时不抢滚动。
// - nearBottom（距底 <80px）：新消息/流式内容增长/图片 KaTeX 异步撑高（ResizeObserver 兜住）
//   时自动跟底；
// - 距底超阈值（>400px）显示浮动「回到底部」按钮；
// - 导出模式禁用一切滚动干预（隐藏窗口无交互）。
const nearBottom = ref(true);
const showBackToBottom = ref(false);
let resizeObserver: ResizeObserver | null = null;

function updateBottomState(): void {
  const el = container.value;
  if (!el) return;
  const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
  nearBottom.value = distance < 80;
  showBackToBottom.value = distance > 400;
}

function onScroll(): void {
  updateBottomState();
}

// hb10-CHR-10：滚底 rAF 批处理——流式 delta 高频触发 watch，每帧至多执行一次实际滚动，
// 长流式的布局/滚动 CPU 峰值显著下降（帧内多次触发合并，用户无感知差异）。
let scrollRafId: number | null = null;

function scrollToBottom(): void {
  if (scrollRafId !== null) return; // 本帧已排程
  scrollRafId = requestAnimationFrame(() => {
    scrollRafId = null;
    const el = container.value;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    nearBottom.value = true;
    showBackToBottom.value = false;
  });
}

watch(
  () => [props.messages.length, props.streamingContent, props.streamingThinking, props.streamingTool] as const,
  async () => {
    if (props.exportMode) return;
    if (!nearBottom.value) return;
    await nextTick();
    scrollToBottom();
  },
);

// OPT-6：会话切换重置跟底状态——nearBottom 是组件级状态，跨会话残留（上一会话上滚未到底），
// 切到新会话时必须复位并滚底，否则新会话首屏停在旧滚动位置（基线行为回退）。
watch(
  () => sessionStore.activeSession?.id,
  async () => {
    if (props.exportMode) return;
    nearBottom.value = true;
    showBackToBottom.value = false;
    await nextTick();
    scrollToBottom();
  },
);

onMounted(() => {
  const el = container.value;
  if (!el || typeof ResizeObserver === 'undefined') return;
  resizeObserver = new ResizeObserver(() => {
    if (props.exportMode) return;
    if (nearBottom.value) {
      el.scrollTop = el.scrollHeight;
    }
    updateBottomState();
  });
  resizeObserver.observe(el);
  // 内容撑高（图片/KaTeX/代码高亮）反映在内层内容盒上：观察面=整个内容 wrapper（OPT-6：
  // 旧实现只盯首条消息，元素身份随内容漂移、非首条异步撑高兜不住）。
  if (innerRef.value) resizeObserver.observe(innerRef.value);
});

// UI13-P11（条目 9）：代码块复制反馈 1.5s 计时器句柄收敛（成功/失败两路共用）——卸载全清，
// 按钮已随 DOM 销毁，timer 到点不再触达已脱离的按钮元素。
const copyResetTimers = new Set<ReturnType<typeof setTimeout>>();

onBeforeUnmount(() => {
  resizeObserver?.disconnect();
  resizeObserver = null;
  // hb10-CHR-10：卸载时取消未执行的滚底帧（防泄漏/访存已销毁元素）。
  if (scrollRafId !== null) {
    cancelAnimationFrame(scrollRafId);
    scrollRafId = null;
  }
  // UI13-P11：代码块复制反馈计时器全清（含未到点的反馈窗口）。
  for (const timer of copyResetTimers) clearTimeout(timer);
  copyResetTimers.clear();
});

// ── P5 挂载点 B（2026-11-19 UI 五点批次）：流式中正文位原文/译文二选一（变体三·沉浸替换式）──
// stream target entry 从 translation-store 投影查得（状态源在主进程）。stream-group 无角色行
//（StreamRenderer.vue:23 注释提到的 .msg-label 标签行已不存在——stale 注释，不复活），chrome
// 行为正文视口正上方的独立 .tr-chrome 行。导出模式不接翻译（exportMode 恒 undefined）。
const streamEntry = computed(() => {
  if (props.exportMode) return undefined;
  return translationStore.forTarget(sessionStore.activeSession?.id, { kind: 'stream' });
});
const showStreamTranslation = computed(() => {
  const e = streamEntry.value;
  return !!e && e.showingTranslation && e.status !== 'stopped';
});
const streamChromeVisible = computed(() => {
  const e = streamEntry.value;
  return !!e && e.status !== 'stopped';
});
const streamProgress = computed(() => {
  const e = streamEntry.value;
  if (!e || e.totalSegments === 0) return 0;
  return Math.round((e.segments.length / e.totalSegments) * 100);
});
const streamTranslateState = computed<'idle' | 'translating' | 'done' | 'error'>(() => {
  const s = streamEntry.value?.status;
  if (s === 'translating') return 'translating';
  if (s === 'error') return 'error';
  if (s === 'done') return 'done';
  return 'idle';
});

// 入口钮点击路由（同挂载点 A）：无 entry/stopped→START（target {kind:'stream'}，源=当前流式全文）；
// translating→STOP（唯一「中止」路径）；done→toggleShowing；error→RETRY。
// swap pill 只切视图（toggleShowing）——切回原文期间原文照常流入，译文主进程后台继续补齐。
function onStreamEntryClick(): void {
  const sid = sessionStore.activeSession?.id;
  if (!sid) return;
  const e = streamEntry.value;
  if (!e || e.status === 'stopped') {
    if (!props.streamingContent.trim()) return;
    void translationStore.start(sid, { kind: 'stream' }, props.streamingContent);
    return;
  }
  if (e.status === 'translating') void translationStore.stop(e.translationId);
  else if (e.status === 'error') void translationStore.retry(e.translationId);
  else translationStore.toggleShowing(e.translationId);
}
function onStreamSwap(): void {
  const e = streamEntry.value;
  if (e) translationStore.toggleShowing(e.translationId);
}
function onStreamRetry(): void {
  const e = streamEntry.value;
  if (e) void translationStore.retry(e.translationId);
}

// 发送者角色：fold（思考/工具过程）算 assistant 侧，message 按 role 判断。
// 用于间距分组：同一发送者的连续消息间距收紧，发送者切换时间距加大。
function getEffectiveRole(item: RenderItem): 'user' | 'assistant' {
  if (item.type === 'fold') return 'assistant';
  return item.message.role === 'user' ? 'user' : 'assistant';
}

function isSenderTransition(idx: number): boolean {
  if (idx === 0) return false;
  return getEffectiveRole(renderItems.value[idx - 1]) !== getEffectiveRole(renderItems.value[idx]);
}

// 流式元素（status/thinking/tool/stream）都是 assistant 侧。
// 若上一条已落库消息来自 user，则此处发生发送者切换，需要加宽间距。
function isStreamTransition(): boolean {
  const items = renderItems.value;
  if (items.length === 0) return false;
  return getEffectiveRole(items[items.length - 1]) === 'user';
}

async function handleCopyClick(event: MouseEvent): Promise<void> {
  const target = event.target as HTMLElement;
  const button = target.closest<HTMLButtonElement>('.code-block__copy');
  if (!button) return;

  const code = button.dataset.code;
  if (!code) return;

  // SA-2：统一走 copyTextToClipboard（网页端非安全上下文降级 execCommand）；失败分支保留原按钮反馈。
  const ok = await copyTextToClipboard(code);
  if (ok) {
    button.textContent = '已复制';
    button.classList.add('code-block__copy--copied');
    const timer = setTimeout(() => {
      copyResetTimers.delete(timer);
      button.textContent = '复制';
      button.classList.remove('code-block__copy--copied');
    }, 1500);
    copyResetTimers.add(timer);
  } else {
    button.textContent = '失败';
    const timer = setTimeout(() => {
      copyResetTimers.delete(timer);
      button.textContent = '复制';
    }, 1500);
    copyResetTimers.add(timer);
  }
}
</script>

<template>
  <div class="message-list" :class="{ 'message-list--export': exportMode }">
    <div ref="container" class="message-list__scroller" @click="handleCopyClick" @scroll.passive="onScroll">
      <!-- OPT-6：内层内容 wrapper——ResizeObserver 的观察面=整个内容 wrapper（内容整体撑高都
           触发跟底；旧实现只盯首条消息，元素身份随内容漂移、非首条异步撑高兜不住）。 -->
      <div ref="innerRef" class="message-list__inner">
        <template v-for="(item, idx) in renderItems" :key="item.key">
          <ProcessGroup
            v-if="item.type === 'fold'"
            :class="{ 'msg-transition': isSenderTransition(idx) }"
            :messages="item.messages"
            :stats="item.stats"
            :active="item.key === activeFoldId"
            :exportMode="exportMode"
          />
          <MessageBubble v-else :class="{ 'msg-transition': isSenderTransition(idx) }" :message="item.message" :exportMode="exportMode" :interrupted="interruptedFinalTextIds.has(item.message.id)" />
          <!-- 轮末文件改动卡（turn-diff）：仅挂 message 项后（fold 项不挂），见 turnDiffCards 计算注释。
               数据未拉到 / 进行中回合 / 无 summary 时整体缺席（sending 下降沿防抖重拉后自然显形）。 -->
          <TurnFileChangesCard
            v-if="item.type === 'message' && turnDiffCards.has(item.message.id)"
            :summary="turnDiffCards.get(item.message.id)!"
            @open="openTurnDiff(item.message.id, $event)"
          />
          <!-- R3：摘要拉取失败轻提示行（样式对齐 ChangesPanel error 横条 token）：attachMap 命中
               但该轮 summary 未加载成功且 summariesError 非空时出，「重试」强制重拉当前会话摘要。 -->
          <div
            v-else-if="item.type === 'message' && turnDiffErrorRows.has(item.message.id)"
            class="turn-diff-error"
            data-testid="turn-diff-error-row"
          >
            <span class="turn-diff-error__text">轮末改动摘要加载失败</span>
            <button type="button" class="turn-diff-error__retry" title="重新拉取轮末改动摘要" @click="retryTurnDiffSummaries">重试</button>
          </div>
        </template>
        <!-- F1（2026-11-15 八问题批次）：回合终态脚注独立载体——renderItems 循环后的列表尾
             （「该回合最后内容块之后」由载体位置结构性保证：turn-diff 卡片/R3 提示行均挂循环内
             item 后，脚注恒在其后；四形态一致可见）。sending 期间 stream-group 在场但脚注已被
             computed v-if 排除，无交错。三 kind 色分离：success=muted / interrupted=warn / error=fail。 -->
        <div v-if="turnFootnote" :class="['turn-footnote', `turn-footnote--${turnFootnote.kind}`]" data-testid="turn-footnote">
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3.5 2" /></svg>
          <span>{{ turnFootnote.text }}</span>
        </div>
        <div v-if="streamingContent || streamingThinking || streamingTool || sessionStore.activeStalledInfo || sessionStore.activeApiRetryInfo || sessionStore.activeApiRetryTerminalFallback" class="stream-group" :class="{ 'msg-transition': isStreamTransition() }">
          <!-- 卡死检测横幅：主进程看门狗判定无响应时显形，提供 继续等待/重试/中断。 -->
          <StalledBanner />
          <!-- Bug4/Bug5：API 重试瞬态指示器（不落库、不进聊天流），计数本回合累计递增。 -->
          <ApiRetryBanner />
          <ThinkingBlock v-if="streamingThinking" :content="streamingThinking" streaming />
          <div v-if="streamingTool" class="tool-stream">
            <span class="tool-stream__label">🔧 正在调用工具…</span>
            <pre class="tool-stream__content">{{ streamingTool }}</pre>
          </div>
          <!-- P5 挂载点 B：正文视口正上方独立 .tr-chrome 行（徽标 + swap pill；翻译激活且非
               stopped 时显示）。stream-group 无角色行——StreamRenderer.vue:23 提到的 .msg-label
               标签行已不存在（stale 注释，不复活）。 -->
          <div v-if="streamEntry && streamChromeVisible" class="tr-chrome">
            <TranslationChrome
              :status="streamEntry.status"
              :progress="streamProgress"
              :showing-translation="showStreamTranslation"
              @swap="onStreamSwap"
            />
          </div>
          <!-- P5 挂载点 B：正文位原文/译文二选一（变体三·沉浸替换式）——译文原位替换正文渲染，
               showStreamTranslation=false 时回落 StreamRenderer（渲染逐字节不变）。 -->
          <StreamRenderer v-if="streamingContent && !showStreamTranslation" :content="streamingContent" />
          <TranslationViewport
            v-else-if="streamingContent && showStreamTranslation && streamEntry"
            :translation-id="streamEntry.translationId"
            @retry="onStreamRetry"
          />
          <!-- P5 挂载点 B：.stream-tail 行（原型 :397-402 位置）——流式翻译入口钮（正文非空可见）。
               点击路由由钮内状态定：进行中再点=中止（P5.1b）、失败再点=重试。 -->
          <div v-if="!exportMode && streamingContent" class="stream-tail">
            <TranslateButton
              :state="streamTranslateState"
              :progress="streamProgress"
              :error-text="streamEntry?.error"
              @click="onStreamEntryClick"
            />
          </div>
        </div>
      </div>
    </div>
    <!-- OPT-6：回到底部浮动按钮（明显上滚时出现）。
         B2 修复：必须挂在 .message-list（滚动容器的父级）上，不能放进 scroller——
         absolute 定位以滚动容器为包含块时锚定的是「内容坐标」，按钮会随内容滚走
         （实测按钮内容坐标恒定、视口位置随 scrollTop 漂移出屏）。挂在父级才真正
         悬浮于聊天区视口右下角，随显隐逻辑（距底 >400px 出现 / 到底消失）工作。 -->
    <button
      v-if="showBackToBottom && !exportMode"
      type="button"
      class="message-list__back-bottom"
      data-testid="back-to-bottom"
      @click="scrollToBottom"
    >↓ 回到底部</button>
    <!-- 轮末改动 diff 弹窗（单例，挂本组件同级；Teleport 到 body，开启时才渲染内容） -->
    <TurnDiffDialog :target="turnDiffTarget" @close="turnDiffTarget = null" />
  </div>
</template>

<style scoped>
/* 外层：纯 flex 占位容器，承担父级分配的高度（flex: 1 + min-height: 0）。
 * 内层：用 height: 100% 拿到像素级确定高度，overflow-y: auto 稳定出现滚动条。
 * 这种"两层嵌套"是解决 flex 子项百分比基准解析不稳定的经典写法。 */
.message-list {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  /* B2：回底浮动按钮的定位锚——必须是滚动容器的「父级」。锚在 scroller 自身上时
     absolute 按钮锚定内容坐标随滚动漂移（B2 病根），锚在父级上才稳定悬浮视口右下。 */
  position: relative;
}

.message-list__scroller {
  height: 100%;
  overflow-y: auto;
  /* 水平 padding 动态：宽窗口撑开使消息内容限宽居中（≈800px），窄窗口回退 24px。
     scroller 全宽 → 垂直滚动条贴右侧边栏（任务面板），不再被挤到限宽列中央。 */
  padding: 20px max(24px, calc((100% - var(--chat-bottom-max-width)) / 2));
  display: flex;
  flex-direction: column;
  /* 同一发送者的连续消息间距收紧（0.25rem = 4px@medium）；
     发送者切换处由 :deep(.msg-transition) 叠加 margin-top 加宽至 2.25rem（二次修复后值，见下方注释）。 */
  gap: 0.25rem;
}

/* OPT-6：内层内容 wrapper——ResizeObserver 观察面；承接原 scroller 的纵向排列与
   消息间距（scroller 的 gap 只作用于直接子元素，包 wrapper 后移到这里）。 */
.message-list__inner {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
}

/* OPT-6：回到底部浮动按钮——明显上滚（距底 >400px）时出现，到底（<80px）消失，悬停高亮。
   定位锚 = .message-list（滚动容器父级，见模板 B2 注释）。 */
.message-list__back-bottom {
  position: absolute;
  right: 24px;
  bottom: 16px;
  z-index: 5;
  border: 1px solid var(--color-border);
  border-radius: 999px;
  background: color-mix(in srgb, var(--color-panel) 88%, transparent);
  color: var(--color-text);
  font-size: 0.75rem;
  padding: 6px 14px;
  cursor: pointer;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.12);
}
.message-list__back-bottom:hover {
  background: var(--color-panel-strong, var(--color-panel));
}

/* 发送者切换（user→assistant / assistant→user）：额外加宽间距（问题 4）。
   gap(0.25rem) + margin-top(2.25rem) ≈ 2.5rem 总间距（二次修复：用户反馈再大一点）。 */
:deep(.msg-transition) {
  margin-top: 2.25rem;
}

/* 流式元素容器：思考/工具/正文流式渲染都在此容器内，内部间距紧凑。
   容器本身的间距由 .msg-transition 控制（user→assistant 切换时加宽）。 */
.stream-group {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
}

/* P5 挂载点 B：stream chrome 行（正文视口正上方——徽标 + swap pill，swap pill 经
   display:contents 直查行 flex、margin-left:auto 推行尾）。 */
.tr-chrome {
  display: flex;
  align-items: center;
  gap: 8px;
  max-width: 752px;
}

/* P5 挂载点 B：.stream-tail 行（原型 :397-402）——流式翻译入口钮行。 */
.stream-tail {
  margin-top: 6px;
  padding: 0 2px;
}

/* R3：轮末改动摘要加载失败轻提示——token 对齐 ChangesPanel .changes__error 横条
   （--color-danger / --radius-sm / color-mix），宽度对齐轮末改动卡片（max-width: 752px），
   作为消息流内的行内轻提示（区别于面板顶部横条，不占面板布局）。 */
.turn-diff-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  border: 1px solid color-mix(in srgb, var(--color-danger) 35%, transparent);
  border-radius: var(--radius-sm);
  background: color-mix(in srgb, var(--color-danger) 8%, transparent);
  max-width: 752px;
}
.turn-diff-error__text {
  flex: 1;
  min-width: 0;
  font-size: 0.75rem;
  line-height: 1.4;
  color: var(--color-danger);
  word-break: break-word;
}
.turn-diff-error__retry {
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-panel);
  color: var(--color-text);
  font-size: 0.75rem;
  padding: 2px 10px;
  cursor: pointer;
}
.turn-diff-error__retry:hover {
  border-color: var(--color-danger);
  color: var(--color-danger);
}

/* 消息少时贴底、消息多时可自由向上滚动。
 * 不能用 justify-content: flex-end——它会让溢出内容被推到 scrollTop=0 之上的
 * 不可访问区域，导致历史消息无法滚动查看。改用 ::before + margin-bottom:auto：
/* A1-4（2026-11-23）：导出快照是静态长图，无法滚动——宽表格在会话里靠表格自身横向滚动（main.css
   .markdown-body table 的 overflow:auto），进快照会被裁掉右半。导出模式改折行：块宽 fit-content，
   内层表格在块内收缩换行（单元格已有 overflow-wrap:anywhere）。放得下的表格宽度仍 = max-content，
   与改前一致。 */
.message-list--export :deep(.markdown-body table:not(.d2h-diff-table)) {
  width: fit-content;
}
 * 内容不足时 auto 吸收剩余空间把消息推到底部；溢出时 auto 归零，正常滚动。 */
.message-list__scroller::before {
  content: '';
  margin-bottom: auto;
}

/* 导出模式：自然文档高度、不滚底、不贴底伪元素、关闭动画/光标/选择。
 * 覆盖主聊天样式（height:100%/overflow:hidden → 自然高度），由隐藏 export renderer 复用同一组件。 */
.message-list--export {
  flex: none;
  min-height: 0;
}
.message-list--export .message-list__scroller {
  height: auto;
  overflow: visible;
  padding: 0;
  gap: 0.25rem;
}
.message-list--export .message-list__scroller::before {
  display: none;
}
.message-list--export :deep(*) {
  animation: none !important;
  transition: none !important;
  caret-color: transparent;
}
.message-list--export :deep(.code-block pre) {
  white-space: pre-wrap;
  word-break: break-word;
}

.tool-stream {
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-panel-soft);
  padding: 10px 14px;
  max-width: 752px;
  box-shadow: inset 0 1px 2px rgba(0,0,0,0.08);
}

.tool-stream__label {
  display: block;
  font-size: 0.6875rem;
  font-weight: 700;
  color: var(--color-accent-strong);
  text-transform: uppercase;
  margin-bottom: 6px;
  opacity: 0.7;
}

.tool-stream__content {
  margin: 0;
  white-space: pre-wrap;
  word-break: break-word;
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 0.75rem;
  color: var(--color-text-muted);
  max-height: 160px;
  overflow-y: auto;
}

/* F1（2026-11-15 八问题批次）：回合终态脚注载体——列表尾独立一行，与尾部消息类型无关。
   三 kind 色分离：success=muted（与 .bubble__meta 同族）/ interrupted=warn / error=fail；
   浅深双板全走 var()（零硬编码色值）；时钟 svg 与 bubble__meta-clock 同形（12px）。 */
.turn-footnote {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 2px 8px;
  font-size: 0.75rem;
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
}

.turn-footnote--interrupted {
  color: var(--color-warn-strong);
}

.turn-footnote--error {
  color: var(--color-fail-strong);
}

.turn-footnote svg {
  width: 0.75rem;
  height: 0.75rem;
  flex: none;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
  opacity: 0.85;
}
</style>
