<script lang="ts">
// hb13-v A3（hb10-CHR-03 修复落地）：展开态 Map 必须「模块级 + 响应式」——旧实现把非响应式
// 普通 Map 声明在 setup 体内：每实例各建一份、Map.set 不触发 computed 重算，折叠/
// 展开点击完全无效、跨实例存续目标未达成。reactive Map 使 manualOpen/manualClosed/open 的
// .get 依赖收集生效；本普通 script 块的模块级声明使展开态跨实例（重挂载/fold 重建）存续。
import { reactive } from 'vue';

const foldOpenState = reactive(new Map<string, boolean>());

export default { name: 'ProcessGroup' };
</script>
<script setup lang="ts">
// ProcessGroup —— openhanako 风格的「过程折叠」。
// 一整段连续过程（思考 + 工具）合并成一个 fold：折叠态是一行居中摘要
// 「✨ Claude 忙活了一阵子 · N 个工具 · N 次思考 ›」，展开态是半透明 panel 内的行式列表。
// 少于 MIN_FOLD 条过程不折叠（直接展开行式）。对齐 openhanako ProcessFoldBlock。
import { computed, useId } from 'vue';
import type { RenderableMessage } from '../../../shared/types/export-image';
import type { Message } from '../../../shared/types/session';
import { isAsyncAgentLaunchResult, type BackgroundTaskOutcome } from '../../../shared/task-notification';
import { SUB_AGENT_TOOL_NAMES } from '../../../shared/process-kind';
import { isFoldable, type FoldStats } from '../../utils/group-messages';
import { useSessionStore } from '../../stores/session-store';
import ThinkingBlock from './ThinkingBlock.vue';
import ToolCallBlock from './ToolCallBlock.vue';
import ApiRetryRecord from './ApiRetryRecord.vue';

const store = useSessionStore();
// 折叠面板唯一 id，供 aria-controls 指向（多实例不能硬编码）。
const panelId = useId();

// C：后台任务反查——该 toolUseId 是否有运行中的后台任务（task_* 的 toolUseId 匹配）。
// 主流程工具行据此标注「后台运行中」（后台 Bash 的 tool_result 已回但实际后台仍在跑）。
// P5（2026-10-22）：只反查当前活动会话的后台任务桶（activeBackgroundTasks）。
// A4（2026-12-05，A4-05）：追加异步启动回执命中——配对 tool_use 为 Agent/Task 类且其
// tool_result 内容是「异步已启动」（isAsyncAgentLaunchResult 单源判定）且无终态通知时视作
// 仍在后台运行（防 10ms 假绿勾/防过程组静默收起），绝不把该行判成默认 ✓。
// R1-F-A4-02（round-002）：工具类型约束不可省——普通 Read 正文也含 async_launched 字样。
const backgroundToolUseIds = computed(() => {
  // R1-LN-P3-2（round-002 裁定）：去掉 exportMode 早退——导出长图仍须把运行中后台行
  // 渲染成「🔁 后台运行中」（:202 成员判定），不再因早退落回 v-else-if="result" 的默认 ✓。
  // 内层 hasRunningBackgroundTool 自带 exportMode 早退，A4-06b（导出下停止钮不渲染）不变。
  const ids = new Set<string>();
  // B4（2026-12-10，F-P1-06 配套）：终态 live 卡（有 status）单独收进 terminalLiveIds——
  // 异步回执兜底须排除它们（终态已到达时不再判「后台运行中」，避免实时终态刚到时误回运行态）。
  const terminalLiveIds = new Set<string>();
  for (const t of Object.values(store.activeBackgroundTasks)) {
    if (!t.toolUseId) continue;
    // R3-P3-04（2026-12-10 独立评审 round3）：滞留 !status 的 live 卡不得卡住已有终态的
    // 工具行——持久化/聚合终态（taskOutcomes）在场时不再标「后台运行中」。
    if (!t.status && !props.taskOutcomes?.[t.toolUseId]) ids.add(t.toolUseId);
    else terminalLiveIds.add(t.toolUseId);
  }
  // R1-F-A4-02（round-002）：异步回执兜底必须限定「配对 tool_use 是 Agent/Task 类」——
  // 识别器只按 tool_result 正文判断，普通 Read 文件正文若含 async_launched 字样会被误判为
  // 后台运行。共享识别器在 subagent-groups.ts:251-255 由 subAgentIds（子 Agent 派生 id）
  // 约束后才消费，此处同口径：先按本组 tool_use 的 processKind 建工具名反查表。
  // processKind 由 shared/process-kind 统一产 'tool:<name>'（主进程与渲染层同源）。
  const toolNameByUseId = new Map<string, string>();
  for (const m of props.messages) {
    if (m.eventType === 'tool_use' && m.toolUseId && m.processKind?.startsWith('tool:')) {
      toolNameByUseId.set(m.toolUseId, m.processKind.slice('tool:'.length));
    }
  }
  for (const m of props.messages) {
    if (m.eventType === 'tool_result' && m.toolUseId && !ids.has(m.toolUseId)
      && !terminalLiveIds.has(m.toolUseId)
      && (SUB_AGENT_TOOL_NAMES as readonly string[]).includes(toolNameByUseId.get(m.toolUseId) ?? '')
      && isAsyncAgentLaunchResult(m.content) && !props.taskOutcomes?.[m.toolUseId]) {
      ids.add(m.toolUseId);
    }
  }
  return ids;
});

const props = defineProps<{
  messages: RenderableMessage[];
  stats: FoldStats;
  active?: boolean;
  exportMode?: boolean;
  // A4（2026-12-05）：后台终态映射（toolUseId → outcome；MessageList 从持久化
  // system:task_notification + live 任务卡聚合）——本组工具行真实终态数据源。
  taskOutcomes?: Record<string, BackgroundTaskOutcome>;
}>();

const foldable = computed(() => isFoldable(props.messages.length));

// R1-F-A4-01 / lineage P2-2（round-002 裁定）：恢复组作用域——外层 computed 是全会话桶
// 成员判定源，但「本组是否含运行中后台工具」必须先确认该 toolUseId 属于本组 messages。
// 修复前 `backgroundToolUseIds.value.size > 0` 在会话内任何后台任务运行时把**所有**已完成
// 历史组一起展开（双血脉探针实证：本组 messages 不含 bg-1 仍 hasRunningBackgroundTool=true）。
// 保留 exportMode 早退（A4-06b：导出下停止钮不渲染），内层成员判定对导出面仍生效（P3-2）。
const hasRunningBackgroundTool = computed(() => {
  if (props.exportMode) return false;
  return props.messages.some((m) => m.toolUseId && backgroundToolUseIds.value.has(m.toolUseId));
});
// hb10-CHR-03：展开态跨实例存续——manualOpen/manualClosed 以 fold 首消息 id 为键，读模块级
// 响应式 Map foldOpenState（声明见本 SFC 顶部普通 <script> 块；hb13-v A3：reactive 使 toggle
// 的 Map.set 触发重算——旧实现非响应式 Map 置于 setup 体内，点击无效且不跨实例）。
const foldKey = computed(() => props.messages[0]?.id ?? '');
const manualOpen = computed(() => foldOpenState.get(foldKey.value));
// R4（问题 7）：用户显式收起标志，优先级高于 active——manualClosed（manualOpen === false）
// 前置短路，用户显式收起后即便 active（发送中焦点跟随自动展开）也保持收起；
// manualOpen 仅在非 nullish 时经 ?? 参与合并（false ?? x 求值为 false，?? 不跳过 false）。
const manualClosed = computed(() => manualOpen.value === false);
const open = computed(() => {
  if (props.exportMode) return true;
  // A4（A4-05）：含运行中后台工具的组不静默收起——manualClosed 让位（用户显式收起仍优先？不：
  // 后台运行中组连显式收起也保持展开态过于强制，取「未显式操作过 + 运行中 → 展开」；已显式
  // 收起的尊重用户）。实现：manualClosed 为真仍收起；否则 hasRunningBackgroundTool 强制展开。
  if (manualClosed.value) return false;
  if (hasRunningBackgroundTool.value) return true;
  return manualOpen.value ?? (props.active || !foldable.value);
});
function toggle(): void {
  if (props.exportMode) return; // 导出模式不可折叠/展开，保持默认可见态。
  foldOpenState.set(foldKey.value, !open.value);
}

// 居中摘要（对齐 openhanako buildProcessFoldSummary）。
const summary = computed(() => {
  const parts = ['✨ Claude 忙活了一阵子'];
  if (props.stats.toolCount > 0) parts.push(`${props.stats.toolCount} 个工具`);
  if (props.stats.thinkingCount > 0) parts.push(`${props.stats.thinkingCount} 次思考`);
  return parts.join(' · ');
});

const API_RETRY_TERMINAL_KINDS = new Set([
  'system:api_retry_recovered',
  'system:api_retry_stopped',
  'system:api_retry_exhausted',
]);

// hb10-CHR-04/11：思考行 sealed 收窄——中断后组内 tool_use 永无 result，组级 running 恒真，
// 思考行被永久钉在「思考中」。改判「组内仍有未回结果 use 且会话 sending」：
// 回合已结束（sending=false）或组内工具全部回结果 → sealed。
const thinkingSealed = computed(() => !(props.stats.running && store.sending));

interface GroupItem {
  key: string;
  type: 'thinking' | 'tool' | 'system' | 'api_retry' | 'narration';
  msg?: RenderableMessage;
  use?: RenderableMessage | null;
  result?: RenderableMessage | null;
}

// 按 toolUseId 把 tool_use 与 tool_result 配对成一项（行式合并）；保留原顺序。
const items = computed<GroupItem[]>(() => {
  const resultByToolUseId = new Map<string, RenderableMessage>();
  for (const m of props.messages) {
    if (m.eventType === 'tool_result' && m.toolUseId) resultByToolUseId.set(m.toolUseId, m);
  }
  const consumed = new Set<string>();
  const out: GroupItem[] = [];
  for (const m of props.messages) {
    if (m.eventType === 'thinking') {
      out.push({ key: m.id, type: 'thinking', msg: m });
    } else if (m.eventType === 'tool_use') {
      const result = m.toolUseId ? resultByToolUseId.get(m.toolUseId) ?? null : null;
      if (result) consumed.add(result.id);
      out.push({ key: m.id, type: 'tool', use: m, result });
    } else if (m.eventType === 'system' && API_RETRY_TERMINAL_KINDS.has(m.processKind ?? '')) {
      out.push({ key: m.id, type: 'api_retry', msg: m });
    } else if (m.eventType === 'system') {
      out.push({ key: m.id, type: 'system', msg: m });
    } else if (m.role === 'assistant' && m.eventType === 'message') {
      // 短过程叙事文本（group-messages 并入 fold 的正文），按原顺序渲染为一行可读文本。
      out.push({ key: m.id, type: 'narration', msg: m });
    }
  }
  for (const m of props.messages) {
    if (m.eventType === 'tool_result' && !consumed.has(m.id)) {
      out.push({ key: m.id, type: 'tool', use: null, result: m });
    }
  }
  return out;
});
</script>

<template>
  <div class="process-fold">
    <button
      v-if="foldable"
      type="button"
      class="process-fold__summary"
      :class="{ 'process-fold__summary--open': open }"
      :aria-expanded="open"
      :aria-controls="panelId"
      @click="toggle"
    >
      <span class="process-fold__title">
        <span class="process-fold__text">{{ summary }}</span>
        <span v-if="stats.running" class="process-fold__dots">···</span>
        <span class="process-fold__arrow">›</span>
      </span>
    </button>
    <div v-if="open" :id="panelId" class="process-fold__panel">
      <template v-for="item in items" :key="item.key">
        <ThinkingBlock
          v-if="item.type === 'thinking'"
          :content="item.msg!.content"
          :message-id="item.msg!.processKind === 'redacted_thinking' ? undefined : item.msg!.id"
          :sealed="thinkingSealed"
          :exportMode="exportMode"
          :interrupted="item.msg!.processKind === 'thinking:interrupted'"
        />
        <ApiRetryRecord
          v-else-if="item.type === 'api_retry'"
          :message="item.msg as Message"
        />
        <div v-else-if="item.type === 'system'" class="process-fold__system">
          <span>{{ item.msg!.content }}</span>
        </div>
        <div v-else-if="item.type === 'narration'" class="process-fold__narration">
          {{ item.msg!.content }}
        </div>
        <ToolCallBlock
          v-else
          :use="item.use ?? null"
          :result="item.result ?? null"
          :running="stats.running && !item.result && store.sending"
          :elapsedSeconds="item.use?.toolUseId ? store.toolProgress[item.use.toolUseId] : undefined"
          :backgroundRunning="item.use?.toolUseId ? backgroundToolUseIds.has(item.use.toolUseId) : false"
          :background-outcome="item.use?.toolUseId ? (props.taskOutcomes?.[item.use.toolUseId] ?? null) : null"
          :exportMode="exportMode"
        />
      </template>
    </div>
  </div>
</template>

<style scoped>
/* 居中、轻量的折叠摘要（对齐 openhanako processFoldSummary：justify-content:center）。 */
.process-fold {
  width: 100%;
}

/* C7①：灰底胶囊条形态（原型 .procbar 基准；文案「✨ Claude 忙活了一阵子 · …」与
   running「···」逐字不变——tdd 钉：摘要文案在 ProcessGroup.summary computed，未触碰）。
   impl 字面 display:inline-flex 在块级父容器下 auto 水平边距解析为 0（CSS2.1 §10.3.6，
   inline 级盒不参与 auto margin 居中），胶囊会贴左、违背「居中摘要」语义——改 display:flex
   （块级 flex + fit-content + margin:0 auto 居中）保居中，申报见点报告。 */
.process-fold__summary {
  width: fit-content;
  /* P3-3 防溢出（与 TaskQueuePanel.vue 同形规则对齐）：极窄时钳制胶囊不超过容器宽，
     内层 .process-fold__text 的 min-width:0 + ellipsis 链接管收缩；常规宽度零视觉变化。 */
  max-width: 100%;
  min-width: 0;
  margin: 0 auto;
  display: flex;
  align-items: center;
  padding: 5px 14px;
  border-radius: var(--radius-pill);
  background: color-mix(in srgb, var(--color-text) 6%, var(--color-panel-soft));
  color: var(--color-text-muted);
  font-size: 0.8125rem;
  cursor: pointer;
  border: 0;
  font-family: inherit;
  transition: background 0.15s, color 0.15s, transform var(--duration-fast) var(--ease-out);
}

.process-fold__summary:hover {
  /* 胶囊 hover：同系加深（原 accent 12% hover 改同系，避免胶囊上色斑化）。 */
  background: color-mix(in srgb, var(--color-text) 10%, var(--color-panel-soft));
  color: var(--color-text);
}

.process-fold__summary--open {
  margin-bottom: 0;
}

.process-fold__title {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  max-width: 100%;
  min-width: 0;
}

.process-fold__text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: center;
}

.process-fold__dots {
  color: var(--color-accent-strong);
  letter-spacing: 0.12em;
  font-weight: 700;
}

.process-fold__arrow {
  color: var(--color-text-muted);
  font-size: 0.8125rem;
  transition: transform 0.15s;
}

.process-fold__summary--open .process-fold__arrow {
  transform: rotate(90deg);
}

/* 展开态 panel：半透明背景（对齐 openhanako processFoldPanel overlay-subtle 62%）。 */
.process-fold__panel {
  width: 100%;
  box-sizing: border-box;
  /* R-issue3：展开态 panel 与下方回复收紧（原 margin: 0 0 8px）。 */
  margin: 0 0 3px;
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  background: color-mix(in srgb, var(--color-panel-soft) 62%, transparent);
  box-shadow: var(--ring-light), var(--elevation-1);
}

.process-fold__system {
  padding: 4px 8px;
  font-size: 0.75rem;
  color: var(--color-text-muted);
}

/* fold 内短过程叙事文本：正文色（区别于 system 灰）、可换行，展开时按原顺序穿插在工具卡之间。 */
.process-fold__narration {
  padding: 4px 8px;
  font-size: 0.75rem;
  line-height: 1.5;
  color: var(--color-text);
  white-space: pre-wrap;
  word-break: break-word;
}
</style>
