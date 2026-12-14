<script setup lang="ts">
// ToolCallBlock —— openhanako 行式工具行（ToolIndicator 风格）。
// 默认一行：图标 + 标签 + mono 细节（summarizeToolUse 提取的文件名/命令/查询）+ ✓/✗/···；
// 点击展开看完整入参与结果（保留 claude-link 的详情能力 + 长结果渐进披露）。
// 子 Agent（Agent/Task/Workflow/Skill，见 SUB_AGENT_TOOL_NAMES）行带「查看过程 →」锚点，点击定位右侧子Agent Tab。
import { computed, ref, watch, nextTick, onBeforeUnmount, useId } from 'vue';
import type { RenderableMessage } from '../../../shared/types/export-image';
import type { BackgroundTaskOutcome } from '../../../shared/task-notification';
import { isDiffContent, renderMarkdown } from '../../utils/markdown';
import { synthesizeToolDiff } from '../../utils/tool-diff';
import { getProcessKindMeta, summarizeToolUse } from '../../utils/process-kind';
import { SUB_AGENT_TOOL_NAMES } from '../../../shared/process-kind';
import { useSessionStore } from '../../stores/session-store';
import { openToolDiffDialog } from '../../composables/useToolDiffDialog';
// R1-P2-01（round-002 修复）：兜底耗时时钟源——computed 内裸 Date.now() 无响应式依赖永不重算
//（无 tool_progress 推流时秒数永挂首值不跳动）。用 useNow：
// bgRunning 期间每 100ms 跳动，兜底分支以 now.value 起算。
import { useNow } from '../../composables/use-now';
// p4（2026-11-04）：chip 单击打开文件预览抽屉（与 MessageBubble 文件链接同款薄壳入口）。
import { useFilePreview } from '../../composables/useFilePreview';
// P6-B（2026-11-21）：tool_result md 文件链接右键委托入口（左键零动作，右键菜单为唯一交互）。
import { useFileLinkMenuStore } from '../../stores/file-link-menu-store';

const props = defineProps<{
  use: RenderableMessage | null;
  result: RenderableMessage | null;
  running?: boolean;
  elapsedSeconds?: number;
  backgroundRunning?: boolean;
  exportMode?: boolean;
  // A4（2026-12-05）：终态元数据（MessageList/ProcessGroup 从持久化 system:task_notification
  // + live 任务卡聚合的 toolUseId → outcome 映射）——实时、冷加载、导出长图三态同源真实终态。
  backgroundOutcome?: BackgroundTaskOutcome | null;
}>();

const store = useSessionStore();
// 导出模式：工具详情保持默认闭合、不可展开。
const expanded = ref(false);
// hb10-CHR-09：大结果折叠态懒渲染——body 由 v-show 常驻改 v-if+已展开过标记（首次展开后
// 常驻），到达瞬间不再全量渲染折叠块；展开过一次后保持 DOM（v-show 接管显隐）。
const everExpanded = ref(false);
function toggleExpand(): void {
  if (props.exportMode) return;
  expanded.value = !expanded.value;
  if (expanded.value) everExpanded.value = true;
}
const bodyId = useId();

const useParsed = computed<{ name?: string; input?: unknown } | null>(() => {
  if (!props.use) return null;
  try {
    return JSON.parse(props.use.content) as { name?: string; input?: unknown };
  } catch {
    return null;
  }
});

const toolName = computed(() => useParsed.value?.name ?? '工具');
const meta = computed(() => getProcessKindMeta(`tool:${toolName.value}`));

// ── A4（2026-12-05）：后台子 Agent 工具行真实终态 ─────────────────────────
// 防假绿勾兜底判定在 ProcessGroup（backgroundRunning 入参已融合 live 反查 + 异步回执命中），
// 模板分支字面保持 C3-1 既有 6 分支（regression 链序钉零碰撞）。本组件只消费入参并渲染。
const bgRunning = computed(() => props.backgroundRunning === true);
// R1-P2-01：useNow 时钟源（bgRunning 期间保活跳动；失活即停，组件卸载自清）。
const { now } = useNow(() => bgRunning.value);
// 终态（持久化通知优先，live 终态卡兜底——冷加载/导出/刷新三态同源）。
const bgOutcomeStatus = computed(() => props.backgroundOutcome?.status ?? null);
// 运行中实时耗时：ProcessGroup 传 elapsedSeconds（tool_progress）优先；后台任务无 tool_progress
// 流时按 use 消息 createdAt 起算的客户端跳动秒数兜底（与 TaskQueuePanel 同口径）。
const bgElapsedSeconds = computed(() => {
  if (typeof props.elapsedSeconds === 'number' && props.elapsedSeconds >= 0) return props.elapsedSeconds;
  if (!bgRunning.value || !props.use) return null;
  const created = new Date(props.use.createdAt).getTime();
  if (!Number.isFinite(created)) return null;
  return Math.max(0, (now.value - created) / 1000);
});
// 终态真实耗时（绝不回退 10ms 启动耗时）。
const bgTerminalSeconds = computed(() => {
  const ms = props.backgroundOutcome?.durationMs;
  return typeof ms === 'number' && ms > 0 ? ms / 1000 : null;
});
const bgTerminalText = computed(() => {
  if (!bgOutcomeStatus.value) return '';
  const secs = bgTerminalSeconds.value;
  const label = bgOutcomeStatus.value === 'completed' ? '✓ 已完成' : bgOutcomeStatus.value === 'stopped' ? '已停止' : '✗ 已失败';
  return secs != null ? `${label} · ${secs.toFixed(1)}s` : label;
});

// 行内 mono 细节（对齐 openhanako extractToolDetail：read→文件名、bash→命令…）。
const detail = computed(() => (props.use ? summarizeToolUse(props.use.content) : ''));
// p3（2026-10-27）：生成文件工具家族——折叠态 basename 升级为可点击 chip。
// p4（2026-11-04）：chip 单击改开预览抽屉；「默认打开 / 选择打开方式」迷你菜单改由 chip 右键与 ▾ 触发。
// chip 只依赖 file_path/notebook_path 存在，不依赖 diff 合成家族。
const FILE_TOOLS: readonly string[] = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'];
const filePath = computed<string | null>(() => {
  if (!useParsed.value || !FILE_TOOLS.includes(useParsed.value.name ?? '')) return null;
  const input = useParsed.value.input;
  if (!input || typeof input !== 'object') return null;
  const p = (input as Record<string, unknown>).file_path ?? (input as Record<string, unknown>).notebook_path;
  return typeof p === 'string' && p.length > 0 ? p : null;
});
const fileBase = computed(() => (filePath.value ? (filePath.value.split(/[\\/]/).pop() ?? '') : ''));
const fileMenuOpen = ref(false);
const fileToast = ref('');
let fileToastTimer: ReturnType<typeof setTimeout> | null = null;
async function openGeneratedFile(mode: 'default' | 'choose'): Promise<void> {
  if (!filePath.value) return;
  fileMenuOpen.value = false;
  try {
    const res = await window.claudeLink.fsOpenPath(filePath.value, mode);
    fileToast.value = res.ok ? (mode === 'choose' ? `已调起打开方式：${fileBase.value}` : `已打开 ${fileBase.value}`) : res.message;
  } catch (e) {
    fileToast.value = `打开失败：${(e as Error).message ?? e}`;
  }
  if (fileToastTimer) clearTimeout(fileToastTimer);
  fileToastTimer = setTimeout(() => { fileToast.value = ''; }, 4000);
}
// 菜单外点关闭（head/ chip 内的点交由 @click.stop 自管，这里只关菜单）。
function onFileMenuDocDown(e: PointerEvent): void {
  if ((e.target as Element | null)?.closest?.('.tool-row__filewrap')) return;
  fileMenuOpen.value = false;
}
watch(fileMenuOpen, (v) => {
  if (v) document.addEventListener('pointerdown', onFileMenuDocDown);
  else document.removeEventListener('pointerdown', onFileMenuDocDown);
});
// round-002 M1：卸载时同时清 pending 的 fileToastTimer，避免卸载后 4s 对已卸载组件 ref 赋值。
onBeforeUnmount(() => {
  if (fileToastTimer) clearTimeout(fileToastTimer);
  document.removeEventListener('pointerdown', onFileMenuDocDown);
});
// 与 process-kind.isSubAgentToolUse 共用同一份工具名清单：Agent/Task/Workflow/Skill 派生的
// 子 agent 都显示「查看过程」锚点（原先只认 Agent/Task，Workflow/Skill 漏掉）。
const isSubAgent = computed(() => (SUB_AGENT_TOOL_NAMES as readonly string[]).includes(toolName.value));

function focusSubAgent(): void {
  if (props.use?.toolUseId) store.focusSubAgent(props.use.toolUseId);
}

// ── P5（五项增强 2026-12-01）：前台工具「转后台」────────────────────────
// D-04 四条件门控：running && !exportMode && use?.toolUseId && sessionStore.isToolUseBackgroundable
// （后两条保证只对已收到 system/task_started(toolUseId) 且未终态的任务渲染；普通短工具不渲染）。
// R1-P2-14（round-001）：第五条件 bridgePlatform == null——桥接只读会话严禁暴露「转后台」
// 控制钮（CLAUDE.md 红线；后端 bridgeBindingList 纵深拦截之外的前端同源门）。
const showBackgroundButton = computed(() =>
  props.running === true
  && props.exportMode !== true
  && !!props.use?.toolUseId
  && store.isToolUseBackgroundable(props.use.toolUseId)
  && store.activeSession?.bridgePlatform == null,
);
// 显式带参调用（后端再过 backgroundableToolUseIds.has 双保险；严禁无参 backgroundTasks——T3）。
async function backgroundThisTool(): Promise<void> {
  const toolUseId = props.use?.toolUseId;
  if (!toolUseId) return;
  try {
    const r = await window.claudeLink.backgroundRunningTask(store.activeSession?.id ?? '', toolUseId);
    if (!r?.ok) store.fail(r?.message || '转后台失败或任务已结束');
  } catch (e) {
    store.fail(e instanceof Error ? e.message : '转后台失败或任务已结束');
  }
}

// P6-B（2026-11-21）：tool_result md 文件链接右键委托——与 MessageBubble.onContentContextMenu
// 同款手法（closest('.md-file-link') 命中后取 data-clip-path 弹 useFileLinkMenuStore 右键菜单；
// 左键零动作，右键菜单是唯一交互入口）。挂在 .tool-row__result 容器上，head 折叠/展开按钮与
// 「展开全部」按钮不受影响（closest 不命中即直接返回，外链系统菜单照旧）；exportMode 不弹。
// chip（生成文件）的左键预览 + 右键 filemenu 是独立入口，本点零触碰。
function onResultContextMenu(e: MouseEvent): void {
  const el = (e.target as HTMLElement | null)?.closest?.('.md-file-link') as HTMLElement | null;
  if (!el) return;
  e.preventDefault();
  const p = el.getAttribute('data-clip-path');
  if (p) useFileLinkMenuStore().open(p, e.clientX, e.clientY);
}

const resultContent = computed(() => props.result?.content ?? '');
const isDiff = computed(() => !!props.result && isDiffContent(props.result.content));
// Edit/Write/MultiEdit 的 tool_result 只是一句成功提示（无 diff），从 tool_use 入参合成片段意图 diff。
// 真实全文件 diff 由右侧「改动」面板按需 git diff 提供，这里只展示本次工具的意图。
const toolDiff = computed(() => {
  if (!useParsed.value) return null;
  return synthesizeToolDiff(useParsed.value.name ?? '', useParsed.value.input ?? {});
});
// 折叠态 +/− 徽标：renderer 依 tool_use 入参本地合成 diff 并统计 additions/deletions（tool-diff.ts，截断前按全量变更计数）。
const diffCounts = computed(() =>
  toolDiff.value ? { additions: toolDiff.value.additions, deletions: toolDiff.value.deletions } : null,
);
// 有可对比的改动：Edit/Write/MultiEdit 的合成 diff（其 result 恒为成功提示，绝不可能是真 diff，
// 且 result 文本若恰含 ---/+++/@@ 会误判 isDiff 压制合成 diff）> 其它工具的真 diff（如 Bash git diff）。
// 不再内嵌 diff2html 渲染，改为「查看改动对比」按钮 → ToolDiffDialog（与右侧改动面板同款渲染器）。
const hasDiffView = computed(() => !!toolDiff.value || isDiff.value);
const diffTitle = computed(() => toolDiff.value?.filePath ?? 'Diff');
const diffBtn = ref<HTMLButtonElement | null>(null);
function openDiff(): void {
  if (toolDiff.value) {
    openToolDiffDialog({ title: toolDiff.value.filePath, diffText: toolDiff.value.diff, trigger: diffBtn.value });
    return;
  }
  if (isDiff.value && props.result) {
    openToolDiffDialog({ title: diffTitle.value, diffText: props.result.content, trigger: diffBtn.value });
  }
}
const renderedMarkdown = computed(() => (resultContent.value ? renderMarkdown(resultContent.value, 'static') : ''));
// 实际展示源（仅非 diff 结果的溢出测量用；diff 走弹窗，不内嵌测量）。
const displayedSource = computed(() => (hasDiffView.value ? '' : resultContent.value));

// F1（2026-11-15 八问题批次）：meta 展示源（旧版仅以 costUsd 单字段选源，工具块 meta 行被
// costUsd!=null+展开双门压死——纯工具回合看不到终态）。改与 MessageBubble 同口径：
// use/result 任一 durationMs!=null||endedAt!=null 即取；costUsd 降级为可选伴随项（有则显示）。
const metaMsg = computed<RenderableMessage | null>(() => {
  if (props.use && (props.use.durationMs != null || props.use.endedAt != null)) return props.use;
  if (props.result && (props.result.durationMs != null || props.result.endedAt != null)) return props.result;
  return null;
});

// 长结果渐进披露（参考 openhanako #786）。
// Bug1：是否需要「展开全部」以真实 DOM 溢出为准（scrollHeight > 预览高度），不再只按行数判断。
// 旧行数 >30 才出按钮 → 单行/少行但超长内容（长 URL、压缩文本、minified 代码、14~30 行段落）
// 被 max-height:220px + overflow:hidden 永久裁断却无展开入口，后半段看不到。改用 DOM 实测后还天然
// 适配字号缩放（rem 迁移），不再与行数/字符阈值耦合。resultLineCount 仅用于按钮文案。
const RESULT_PREVIEW_PX = 220;
const resultLineCount = computed(() => (displayedSource.value ? displayedSource.value.split('\n').length : 0));
const resultExpanded = ref(false);
const resultInnerRef = ref<HTMLElement | null>(null);
const resultOverflow = ref(false);
function measureResultOverflow(): void {
  const el = resultInnerRef.value;
  // scrollHeight 不受 max-height/overflow:hidden 裁剪影响，恒为完整内容高度。
  resultOverflow.value = !!el && el.scrollHeight > RESULT_PREVIEW_PX + 2;
}
// 工具行展开后、或结果到达后，等 DOM 渲染完再测是否溢出。
watch([expanded, displayedSource], () => {
  if (expanded.value) nextTick(measureResultOverflow);
});

// C7③：入参 JSON 封顶 220px + 底部渐隐 + 展开切换（结果区既有封顶不变）。
// 溢出判定复用结果区的 DOM 实测口径（scrollHeight > 预览高 + 2），天然适配字号缩放。
// 冲突 C-C：展开钮文案复用结果区既有逐字。裁决 C7-7：不溢出不出钮（v-if 门控）。
const JSON_PREVIEW_PX = 220;
const jsonExpanded = ref(false);
const jsonInnerRef = ref<HTMLElement | null>(null);
const jsonOverflow = ref(false);
const jsonText = computed(() => {
  if (useParsed.value) return JSON.stringify(useParsed.value.input ?? {}, null, 2);
  return props.use?.content ?? ''; // hb12-CHR-03 非 JSON 回退原文，同一测量面
});
const jsonLineCount = computed(() => (jsonText.value ? jsonText.value.split('\n').length : 0));
function measureJsonOverflow(): void {
  const el = jsonInnerRef.value;
  jsonOverflow.value = !!el && el.scrollHeight > JSON_PREVIEW_PX + 2;
}
watch([expanded, jsonText], () => {
  if (expanded.value) nextTick(measureJsonOverflow);
});
</script>

<template>
  <div class="tool-row">
    <div class="tool-row__controls">
      <button type="button" class="tool-row__head" :aria-expanded="expanded" :aria-controls="bodyId" @click="toggleExpand">
        <span class="tool-row__icon">{{ meta.icon }}</span>
        <span class="tool-row__desc">{{ meta.label }}</span>
        <span v-if="filePath" class="tool-row__filewrap dlg-no-drag">
          <!-- p4（2026-11-04）：chip 单击=预览抽屉；「打开方式」菜单移到 chip 右键与 ▾ 入口。 -->
          <span class="tool-row__file" role="button" tabindex="0" :title="filePath"
            @click.stop="!exportMode && useFilePreview().open(filePath)"
            @keydown.enter.stop.prevent="!exportMode && useFilePreview().open(filePath)"
            @keydown.space.stop.prevent="!exportMode && useFilePreview().open(filePath)"
            @contextmenu.prevent="!exportMode && (fileMenuOpen = !fileMenuOpen)">{{ fileBase }}</span>
          <span v-if="!exportMode" class="tool-row__filemore" role="button" tabindex="0" title="打开方式" aria-label="打开方式菜单" @click.stop="!exportMode && (fileMenuOpen = !fileMenuOpen)" @contextmenu.prevent="!exportMode && (fileMenuOpen = true)" @keydown.enter.stop.prevent="!exportMode && (fileMenuOpen = !fileMenuOpen)" @keydown.space.stop.prevent="!exportMode && (fileMenuOpen = !fileMenuOpen)">▾</span>
        </span>
        <span v-else-if="detail" class="tool-row__detail">{{ detail }}</span>
        <span v-if="diffCounts" class="tool-row__diffcounts" :title="`新增 +${diffCounts.additions} · 删除 −${diffCounts.deletions}`">
          <span class="tool-row__diffcounts-add">+{{ diffCounts.additions }}</span>
          <span class="tool-row__diffcounts-del">−{{ diffCounts.deletions }}</span>
        </span>
        <span class="tool-row__status">
          <span v-if="running && elapsedSeconds != null" class="tool-row__elapsed">⏱{{ elapsedSeconds.toFixed(1) }}s</span>
          <span v-else-if="running" class="tool-row__dots"><span></span><span></span><span></span></span>
          <!-- C3（真实缺陷修复 + 设计收编）：sending 结束后仍未回结果的 tool_use 行——
               不再假「运行中」，显示中止态（fail 语义色；对齐原型 toolRowHtml 已中断态）。
               use 在（有 tool_use）且 result 缺席即推得，无需新数据、零 IPC。 -->
          <span v-else-if="use && !result" class="tool-row__interrupt">✗ 已中断</span>
          <!-- A4（2026-12-05）：后台运行中——「🔁 后台运行中 + 实时耗时」（绝不因 10ms 异步
               回执提前落 ✓；processGroup 传 backgroundRunning=true 或异步回执兜底判定）。
               C3-4 钉升级面：class="tool-row__bg" 字面保留。 -->
          <span v-else-if="backgroundRunning" class="tool-row__bg">🔁 后台运行中<span v-if="bgElapsedSeconds != null"> · ⏱{{ bgElapsedSeconds.toFixed(1) }}s</span></span>
          <!-- A4：真实终态三分支（持久化通知优先）——位于 backgroundRunning 之后、result 默认
               绿勾之前（C3-1 链序钉：新增分支不打乱既有 6 分支相对顺序）。已停止/已失败绝不
               误显绿勾；已完成显真实耗时（非 10ms 启动耗时）。 -->
          <span v-else-if="backgroundOutcome?.status === 'stopped'" class="tool-row__bg-stopped">{{ bgTerminalText }}</span>
          <span v-else-if="backgroundOutcome?.status === 'failed'" class="tool-row__bg-failed">{{ bgTerminalText }}</span>
          <span v-else-if="backgroundOutcome?.status === 'completed'" class="tool-row__bg-completed">{{ bgTerminalText }}</span>
          <span v-else-if="result && result.isError" class="tool-row__fail">✗</span>
          <span v-else-if="result" class="tool-row__done">✓</span>
        </span>
      </button>
      <button v-if="!exportMode && isSubAgent && use?.toolUseId" type="button" class="tool-row__anchor" @click="focusSubAgent">查看过程 →</button>
    </div>
    <!-- P5（五项增强 2026-12-01）：转后台独立容器——严守 regression-tests.ts:2919 契约钉
         （.tool-row__controls 内恰 2 button），按钮放 controls 之外紧邻下方的 .tool-row__bg-bar。
         D-04 门控：仅 running && !exportMode && use?.toolUseId && isToolUseBackgroundable
         （已收到 system/task_started(toolUseId) 且未终态）时渲染——普通短工具不渲染。
         B3（2026-12-10）：单任务停止钮已全界面收口（唯一归属右侧栏 TaskQueuePanel），
         主对话工具行零停止钮；本容器显式带 !exportMode && 门（tdd-a4 A4-06b 结构性契约）。 -->
    <div v-if="!exportMode && showBackgroundButton" class="tool-row__bg-bar">
      <button
        type="button"
        class="tool-row__bg-btn"
        title="将此前台任务转入后台继续执行，主会话立即恢复可交互"
        @click.stop="backgroundThisTool"
      >转后台</button>
    </div>
    <!-- p3（2026-10-27）：生成文件迷你菜单 + toast——tool-row 级（controls wrapper 外），
         不触 regression「控件 wrapper 内恰 2 button」钉；head 内 chip/▾ 是 span 非 button，HTML 合法。 -->
    <div v-if="fileMenuOpen" class="tool-row__filemenu" role="menu" aria-label="打开生成文件">
      <button type="button" role="menuitem" @click="openGeneratedFile('default')">用默认程序打开</button>
      <button type="button" role="menuitem" @click="openGeneratedFile('choose')">选择打开方式…</button>
    </div>
    <div v-if="fileToast" class="tool-row__filetoast" role="status">{{ fileToast }}</div>
    <div v-if="everExpanded" v-show="expanded" :id="bodyId" class="tool-row__body">
      <!-- C7③：入参 JSON 封顶 220px + 底部渐隐 + 展开切换。jsonText 已覆盖 useParsed 与
           非 JSON 回退原文两形态（hb12-CHR-03 语义不变）。裁决 C7-7：不溢出/导出不出钮；
           冲突 C-C：按钮文案复用结果区既有逐字（展开全部（N 行）▾ / 收起 ▴ / 展开全部 ▾）。 -->
      <div v-if="jsonText" class="tool-row__json" :class="{ 'tool-row__json--expanded': jsonExpanded }">
        <div ref="jsonInnerRef" class="tool-row__json-inner">
          <pre>{{ jsonText }}</pre>
        </div>
        <div v-if="jsonOverflow && !exportMode" class="tool-row__result-fade">
          <button type="button" class="tool-row__expand" @click.stop="jsonExpanded = !jsonExpanded">
            {{ jsonExpanded ? '收起 ▴' : (jsonLineCount > 1 ? `展开全部（${jsonLineCount} 行）▾` : '展开全部 ▾') }}
          </button>
        </div>
      </div>
      <div v-if="hasDiffView" class="tool-row__diffcta">
        <button ref="diffBtn" type="button" class="tool-row__diffbtn" @click="openDiff">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 7h10" /><path d="M8 12h10" /><path d="M8 17h10" /><path d="M4 7h.01" /><path d="M4 12h.01" /><path d="M4 17h.01" /></svg>
          查看改动对比
          <span class="tool-row__diffbtn-path">{{ diffTitle }}</span>
        </button>
        <div v-if="toolDiff?.truncated" class="tool-row__truncated">
          差异过大（{{ toolDiff.changeCount }} 行变更），弹窗中仅显示前部分
        </div>
      </div>
      <!-- P6-B：文件链接交互入口唯一化为右键菜单（@contextmenu 委托，exportMode 不弹）；左键零动作。 -->
      <div v-else-if="resultContent" class="tool-row__result" :class="{ 'tool-row__result--expanded': resultExpanded }" @contextmenu="!exportMode && onResultContextMenu($event)">
        <div ref="resultInnerRef" class="tool-row__result-inner">
          <div class="markdown-body" v-html="renderedMarkdown" />
        </div>
        <div v-if="resultOverflow && !exportMode" class="tool-row__result-fade">
          <button type="button" class="tool-row__expand" @click.stop="resultExpanded = !resultExpanded">
            {{ resultExpanded ? '收起 ▴' : (resultLineCount > 1 ? `展开全部（${resultLineCount} 行）▾` : '展开全部 ▾') }}
          </button>
        </div>
      </div>
      <div v-else-if="useParsed" class="tool-row__pending">（等待结果…）</div>
      <div v-if="metaMsg && (metaMsg.durationMs != null || metaMsg.endedAt != null)" class="tool-row__meta">
        <span v-if="metaMsg.costUsd != null">${{ metaMsg.costUsd.toFixed(4) }}</span><span v-if="metaMsg.costUsd != null && metaMsg.durationMs != null"> · </span><span v-if="metaMsg.durationMs != null">{{ (metaMsg.durationMs / 1000).toFixed(1) }}s</span><span v-if="(exportMode || expanded) && metaMsg.endedAt"> · 结束于 {{ new Date(metaMsg.endedAt).toLocaleTimeString('zh-CN', { hour12: false }) }}</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.tool-row {
  position: relative; /* p3：filemenu/filetoast 绝对定位锚点 */
  width: 100%;
}

.tool-row__controls {
  display: flex;
  align-items: center;
  min-width: 0;
  gap: 8px;
}

.tool-row__head {
  display: flex;
  align-items: center;
  flex: 1;
  gap: 8px;
  min-width: 0;
  padding: 4px 8px;
  font: inherit;
  font-size: 0.8125rem;
  color: var(--color-text);
  text-align: left;
  background: transparent;
  border: 0;
  cursor: pointer;
  border-radius: var(--radius-sm);
  transition: background 0.15s;
}

.tool-row__head:hover {
  background: color-mix(in srgb, var(--color-text) 6%, transparent);
}

.tool-row__icon {
  font-size: 0.875rem;
  flex-shrink: 0;
}

.tool-row__desc {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tool-row__detail {
  flex: 1;
  min-width: 0;
  font-size: 0.75rem;
  color: var(--color-text-muted);
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* p3（2026-10-27）：生成文件 chip + 迷你菜单 + toast。
   C7②：chip 胶囊化（描边 + mono + hover accent 弱底，旧 accent 下划线形态删除）；
   单击预览（@click.stop→useFilePreview）/右键菜单（@contextmenu）/键盘 Enter/Space/▾
   （tool-row__filemore）/title=filePath 全部零触碰，仅换皮——tdd-chat-file-open-verify
   钉模板接线逐字保全。 */
.tool-row__filewrap {
  flex: 1;
  min-width: 0;
  display: inline-flex;
  overflow: hidden;
}
.tool-row__file {
  color: var(--color-text);
  font-family: var(--font-mono);
  font-size: 0.6875rem;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-pill);
  padding: 1px 8px;
  cursor: pointer;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tool-row__file:hover,
.tool-row__file:focus-visible {
  /* hover accent 弱底（10% 混 transparent）+ 描边/文字切 accent-strong。 */
  background: color-mix(in srgb, var(--color-accent) 10%, transparent);
  border-color: var(--color-accent-strong);
  color: var(--color-accent-strong);
}
/* p4：▾「打开方式」入口（chip 右键同款菜单），弱化灰色不与 chip 争夺视觉焦点。 */
.tool-row__filemore {
  flex-shrink: 0;
  color: var(--color-text-muted);
  cursor: pointer;
  font-size: 0.6rem;
  padding: 0 2px;
  line-height: 1;
}
.tool-row__filemore:hover,
.tool-row__filemore:focus-visible {
  color: var(--color-text);
}
.tool-row__filemenu {
  position: absolute;
  left: 0; /* R1-F8：贴 tool-row 左缘、chip 行下方下拉（.tool-row 已有 position:relative 锚点）。 */
  top: 100%;
  z-index: 6;
  display: flex;
  flex-direction: column;
  min-width: 10rem;
  padding: 4px;
  gap: 2px;
  border: 1px solid var(--color-border-strong);
  border-radius: var(--radius-md);
  background: var(--color-panel);
  box-shadow: var(--elevation-2);
}
.tool-row__filemenu button {
  all: unset;
  cursor: pointer;
  padding: 6px 10px;
  border-radius: var(--radius-sm);
  font-size: 0.75rem;
  color: var(--color-text);
}
.tool-row__filemenu button:hover {
  background: color-mix(in srgb, var(--color-accent) 12%, transparent);
  color: var(--color-accent-strong);
}
.tool-row__filetoast {
  position: absolute;
  right: 0;
  bottom: calc(100% + 6px);
  max-width: 100%;
  padding: 6px 12px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-border);
  background: var(--color-panel-soft);
  color: var(--color-text);
  font-size: 0.72rem;
  box-shadow: var(--elevation-2);
}

/* 折叠态 +/− 行数徽标：一眼看出改动规模（additions/deletions 由渲染层 tool-diff.ts 本地统计，截断前按全量变更计数）。 */
.tool-row__diffcounts {
  flex-shrink: 0;
  display: inline-flex;
  gap: 6px;
  font-size: 0.6875rem;
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-variant-numeric: tabular-nums;
}
.tool-row__diffcounts-add {
  color: var(--color-accent-strong);
}
.tool-row__diffcounts-del {
  color: var(--color-danger);
}

/* 巨型 diff 截断提示。 */
.tool-row__truncated {
  margin-top: 4px;
  padding: 3px 8px;
  font-size: 0.6875rem;
  color: var(--color-text-muted);
  background: var(--color-panel-soft);
  border-radius: var(--radius-sm);
}

.tool-row__anchor {
  flex-shrink: 0;
  padding: 4px 0;
  font: inherit;
  font-size: 0.6875rem;
  color: var(--color-accent-strong);
  background: transparent;
  border: 0;
  cursor: pointer;
}

.tool-row__anchor:hover {
  text-decoration: underline;
}

/* P5：转后台独立容器（controls 外部紧邻下方；零碰撞 .tool-row__controls 恰 2 button 契约钉）。 */
.tool-row__bg-bar {
  display: flex;
  justify-content: flex-end;
  margin-top: 2px;
}

.tool-row__bg-btn {
  flex-shrink: 0;
  padding: 2px 10px;
  font: inherit;
  font-size: 0.6875rem;
  color: var(--color-info);
  background: color-mix(in srgb, var(--color-info) 10%, transparent);
  border: 1px solid color-mix(in srgb, var(--color-info) 40%, transparent);
  border-radius: 999px;
  cursor: pointer;
}

.tool-row__bg-btn:hover {
  background: color-mix(in srgb, var(--color-info) 18%, transparent);
}

.tool-row__head:focus-visible,
.tool-row__anchor:focus-visible {
  outline: 2px solid var(--color-accent-strong);
  outline-offset: 2px;
}

.tool-row__status {
  flex-shrink: 0;
  margin-left: auto;
}

.tool-row__dots {
  display: inline-flex;
  gap: 2px;
  align-items: center;
}
.tool-row__dots span {
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: var(--color-accent-strong);
  animation: tool-dot-pulse 1.4s infinite ease-in-out both;
}
.tool-row__dots span:nth-child(2) {
  animation-delay: 0.16s;
}
.tool-row__dots span:nth-child(3) {
  animation-delay: 0.32s;
}
@keyframes tool-dot-pulse {
  0%, 80%, 100% {
    opacity: 0.3;
    transform: scale(0.8);
  }
  40% {
    opacity: 1;
    transform: scale(1);
  }
}

@media (prefers-reduced-motion: reduce) {
  .tool-row__dots span,
  .tool-row__dots span:nth-child(2),
  .tool-row__dots span:nth-child(3) {
    animation: none;
    animation-delay: 0s;
  }
}

.tool-row__done {
  color: var(--color-accent-strong);
  font-weight: 700;
}

/* 工具失败（is_error）：红色 ✗，与成功的 ✓ 形成醒目对比。 */
.tool-row__fail {
  color: var(--color-fail-strong);
  font-weight: 700;
}

/* C3：中止态（回合结束后 tool_use 永未回结果——被中断或异常终止）。 */
.tool-row__interrupt {
  font-size: 0.6875rem;
  color: var(--color-fail-strong);
  font-weight: 700;
  white-space: nowrap;
}

/* C：工具运行实时耗时（tool_progress）。 */
.tool-row__elapsed {
  font-size: 0.6875rem;
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
}

/* C：后台运行标注（后台 Bash 的 tool_result 已回但实际后台仍在跑，区别于 ✓）。
   A4：文案升级为「🔁 后台运行中 · ⏱Ns」（实时耗时随行）。 */
.tool-row__bg {
  font-size: 0.6875rem;
  color: var(--color-accent-strong);
}

/* A4：后台真实终态三分支（已完成/已停止/已失败 + 真实耗时）——success/neutral/fail 语义
   token（零硬编码色），与 TaskQueuePanel 终态徽章色系对齐。 */
.tool-row__bg-completed {
  font-size: 0.6875rem;
  color: var(--color-success-strong);
  font-weight: 700;
  white-space: nowrap;
}

.tool-row__bg-stopped {
  font-size: 0.6875rem;
  color: var(--color-text-muted);
  font-weight: 700;
  white-space: nowrap;
}

.tool-row__bg-failed {
  font-size: 0.6875rem;
  color: var(--color-fail-strong);
  font-weight: 700;
  white-space: nowrap;
}

/* 展开态：左侧细引导线，缩进显示入参/结果。 */
.tool-row__body {
  padding: 8px 8px 10px;
  margin: 2px 0 2px 6px;
  border-left: 2px solid var(--color-border);
}

.tool-row__json pre {
  margin: 0 0 8px;
  font-size: 0.75rem;
  color: var(--color-text-muted);
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  white-space: pre-wrap;
  word-break: break-word;
  box-shadow: inset 0 1px 2px rgba(0,0,0,0.08);
}

/* C7③：入参 JSON 封顶 220px（结果区既有封顶零触碰，镜像其形态）。
   渐隐层复用 .tool-row__result-fade 类（scoped 按类命中，与宿主容器无关）；
   展开态转为静态，同结果区镜像。 */
.tool-row__json {
  position: relative;
}
.tool-row__json:not(.tool-row__json--expanded) .tool-row__json-inner {
  max-height: 220px;
  overflow: hidden;
}
.tool-row__json--expanded .tool-row__result-fade {
  position: static;
  padding-top: 8px;
  background: none;
}

.tool-row__result {
  position: relative;
}

/* 「查看改动对比」入口：diff 不再内嵌 diff2html，改为按钮触发弹窗。 */
.tool-row__diffcta {
  margin-bottom: 8px;
}
.tool-row__diffbtn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  padding: 5px 10px;
  font: inherit;
  font-size: 0.75rem;
  font-weight: 600;
  color: var(--color-text);
  background: var(--color-panel-soft);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  cursor: pointer;
  transition:
    border-color 0.15s,
    color 0.15s;
}
.tool-row__diffbtn:hover {
  border-color: var(--color-accent-strong);
  color: var(--color-accent-strong);
}
.tool-row__diffbtn:focus-visible {
  outline: 2px solid var(--color-accent-strong);
  outline-offset: 2px;
}
.tool-row__diffbtn svg {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
}
.tool-row__diffbtn-path {
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 0.6875rem;
  color: var(--color-text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}

.tool-row__result:not(.tool-row__result--expanded) .tool-row__result-inner {
  max-height: 220px;
  overflow: hidden;
}

.tool-row__result-fade {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  display: flex;
  justify-content: center;
  padding-top: 40px;
  background: linear-gradient(to bottom, transparent, var(--color-panel) 78%);
  pointer-events: none;
}

.tool-row__result--expanded .tool-row__result-fade {
  position: static;
  padding-top: 8px;
  background: none;
}

.tool-row__expand {
  pointer-events: auto;
  border: 1px solid var(--color-border);
  border-radius: 999px;
  background: var(--color-panel-soft);
  color: var(--color-text);
  padding: 3px 12px;
  font-size: 0.6875rem;
  font-weight: 600;
  cursor: pointer;
  font-family: inherit;
}

.tool-row__expand:hover {
  border-color: var(--color-accent-strong);
  color: var(--color-accent-strong);
}

.tool-row__pending {
  font-size: 0.75rem;
  color: var(--color-text-muted);
  font-style: italic;
}

.tool-row__meta {
  margin-top: 6px;
  font-size: 0.6875rem;
  color: var(--color-text-muted);
}

.tool-row__body :deep(.markdown-body p) {
  margin: 0 0 0.375rem;
}

/* 文件链接（p5，2026-11-04）：与 MessageBubble .bubble__content :deep(.md-file-link) 同款——
   accent 色 + 点状下划线标示「可点开预览」，与普通网页外链区分；v-html 内容须 :deep 穿透。
   hover 切实线下划线给明确可点反馈。 */
.tool-row__result :deep(.md-file-link) {
  color: var(--color-accent-strong);
  font-weight: 500;
  cursor: pointer;
  text-decoration: underline dotted;
  text-decoration-color: color-mix(in srgb, var(--color-accent) 55%, transparent);
  text-underline-offset: 4px;
}

.tool-row__result :deep(.md-file-link:hover) {
  text-decoration-style: solid;
  color: var(--color-accent);
}
</style>
