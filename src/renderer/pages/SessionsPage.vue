<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { useSessionStore } from '../stores/session-store';
import { useInteractionStore } from '../stores/interaction-store';
import { sessionDisplayStatusMeta, type SessionDisplayStatus } from '../../shared/session-display-status';
import { formatSessionTime } from '../utils/format-session-time';
import { projectLabel } from '../utils/group-sessions';

const store = useSessionStore();
const interactionStore = useInteractionStore();
const router = useRouter();
const searchQuery = ref('');
let debounceTimer: ReturnType<typeof setTimeout> | null = null;

// 状态灯投影（B3）：与侧栏（AppSidebar）同源消费 store.sessionDisplayStatus + sessionDisplayStatusMeta
// ——四态文案唯一事实源在 src/shared/session-display-status.ts，页面不另写死字符串（与侧栏逐字一致由同源保证）。
function displayStatus(sessionId: string): SessionDisplayStatus {
  return store.sessionDisplayStatus(sessionId);
}
function statusLabel(sessionId: string): string {
  return sessionDisplayStatusMeta(displayStatus(sessionId)).label;
}

// meta 换源（B3）：项目 chip（workingDir 末段目录名；空值返回 null → v-if 不渲染空壳）。
function projectChip(session: { workingDir: string | null }): string | null {
  return session.workingDir ? projectLabel(session.workingDir) : null;
}

// 卡片键盘可达（B3，B2 同款委托）：Enter/Space 命中 .session-card 容器转发 click；
// 原生控件（复选框/按钮等）自行处理，排除防双触发（排除先于 closest，B2-11 同序）。
function onListKeydown(e: KeyboardEvent) {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const t = e.target;
  if (t instanceof HTMLInputElement || t instanceof HTMLButtonElement ||
      t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement || t instanceof HTMLAnchorElement) return;
  const row = (t as HTMLElement | null)?.closest('.session-card') as HTMLElement | null;
  if (!row) return;
  e.preventDefault();
  row.click();
}

// 批量管理模式：开启后卡片显示复选框、点击卡片切换选中（不再跳转会话），
// 顶部工具条提供全选/删除所选。删除走 store.deleteSessions → 单个删除同一条
// 物理删除 IPC 链（停 query/队列 → DELETE 级联删库 → 清理附件物理文件）。
const batchMode = ref(false);
const selectedIds = ref(new Set<string>());

const allSelected = computed(
  () =>
    store.displayedSessions.length > 0 &&
    store.displayedSessions.every((s) => selectedIds.value.has(s.id)),
);

function toggleBatchMode() {
  batchMode.value = !batchMode.value;
  selectedIds.value = new Set();
}

function toggleSelected(id: string) {
  const next = new Set(selectedIds.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  selectedIds.value = next;
}

function toggleSelectAll() {
  selectedIds.value = allSelected.value
    ? new Set()
    : new Set(store.displayedSessions.map((s) => s.id));
}

async function confirmBatchDelete() {
  // B5：提交前过滤悬空 id（批量中/确认弹窗打开期间会话可能被外部删除——跨端
  // SESSIONS_CHANGED delete）。守卫必须在 requestConfirm 之前=组件层。
  const ids = [...selectedIds.value].filter((id) => store.sessions.some((s) => s.id === id));
  const count = ids.length; // 计数按过滤后
  if (!count) return; // 过滤后为空：不弹窗、不报错、不退出批量模式
  const ok = await interactionStore.requestConfirm({
    title: '批量删除会话',
    message: `确定删除选中的 ${count} 个会话？会话及其全部消息、任务与附件将被永久删除，此操作不可撤销。`,
    confirmText: '删除',
    cancelText: '取消',
    danger: true,
  });
  if (!ok) return;
  await store.deleteSessions(ids);
  batchMode.value = false;
  selectedIds.value = new Set();
}

// B5：外部删除（跨端信号）后批量选中集合自动修剪——计数徽标与确认文案不再出现幽灵条目。
watch(
  () => store.sessions.map((s) => s.id),
  (ids) => {
    if (!batchMode.value || selectedIds.value.size === 0) return;
    const alive = new Set(ids);
    const next = new Set([...selectedIds.value].filter((id) => alive.has(id)));
    if (next.size !== selectedIds.value.size) selectedIds.value = next;
  },
);

// 单条删除与会话级另外三个入口同守卫（F1）：侧栏单删/侧栏批量删除（AppSidebar
// confirmDelete / confirmBatchDelete）与本页批量删除（confirmBatchDelete）都走
// requestConfirm（danger）确认——删除是不可逆物理删除
// （停 query/队列 → DELETE 级联删库 → 清理附件物理文件），卡片直删按钮紧邻点击区，
// 误触面真实存在，不得成为无守卫入口。文案逐字对齐 AppSidebar 单删版。
async function confirmDelete(session: { id: string; name: string }) {
  const ok = await interactionStore.requestConfirm({
    title: '删除会话',
    message: `确定删除会话「${session.name}」？此操作不可撤销。`,
    confirmText: '删除',
    cancelText: '取消',
    danger: true,
  });
  if (ok) await store.deleteSession(session.id);
}

onMounted(() => {
  store.loadSessions();
});

// H2：搜索防抖定时器随卸载清理——250ms 防抖窗口内导航走后，残留定时器触发
// searchSessions('旧词') 会把旧查询经 store.searchQuery 回写进跨路由存活的 AppSidebar
// 搜索框并套上过滤（hb12-SMG-03 后文本可见，但非用户当下意图）；hb10-SMG-03 后
// loadSessions 仅在无搜索词时清搜索态，该残留态只能由用户在任一搜索框清空
// （searchSessions('')）解除。对齐 ChatPage noticeTimer 先例。
onUnmounted(() => {
  if (debounceTimer) clearTimeout(debounceTimer);
});

function onSearchInput() {
  if (debounceTimer) clearTimeout(debounceTimer);
  const q = searchQuery.value.trim();
  // 空查询也走 store.searchSessions('')，由 store 清空搜索态。
  debounceTimer = setTimeout(() => {
    store.searchSessions(q);
  }, 250);
}

// hb12-SMG-03：query 唯一存 store——本地 ref 仅作输入缓冲；store 变化（侧栏搜索、
// loadSessions 条件清搜索态等）经 watch 回写本地，两侧搜索框与空态判断保持一致。
watch(
  () => store.searchQuery,
  (q) => {
    searchQuery.value = q;
  },
);

function handleSearchClear(evt: Event) {
  // A2（D01-F1）：type=search 的 @search 事件在按 Enter 时同样触发（Chromium 行为）——
  // 值非空即 Enter 确认，直接 return 保持过滤；点原生 X / 按 Esc 清除时浏览器已把值置空，
  // 守卫放行走清空逻辑恢复全量列表。
  if ((evt.target as HTMLInputElement).value !== '') return;
  // P2-7 同形（R1 round-001 review F-B-1）：置空前先掐灭挂起的防抖回调——<250ms 内「快输并清空」
  // 时，过期定时器到期会以旧词 store.searchSessions(q) 把旧搜索态写回 store（searchQuery watch
  // 再回写本地输入框），清空动作被吞。掐灭后落 null，与卸载清理（onUnmounted）同形态。
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  searchQuery.value = '';
  store.searchSessions('');
}

function createAndNavigate() {
  // 新会话延迟持久化：与侧栏/聊天页新会话入口统一走暂态（首条消息发送才落库）。
  store.startTransientSession();
  router.push('/');
}

async function openSession(session: { id: string }) {
  const found = store.sessions.find((s) => s.id === session.id);
  if (found) {
    await store.switchSession(found);
    router.push('/');
  }
}
</script>

<template>
  <section class="sessions-page">
    <header class="sessions-page__header">
      <div class="sessions-page__left">
        <!-- 返回钮在 header 内、列表外：列表空时仍可达（B3-7 边界）。文案逐字对齐 ConfigPage .back-button。 -->
        <button type="button" class="sessions-page__back" @click="router.push('/')">← 返回会话</button>
        <span class="sessions-page__count">全部 · {{ store.displayedSessions.length }}</span>
      </div>
      <div class="sessions-page__actions">
        <button
          type="button"
          class="sessions-page__batch"
          :class="{ 'sessions-page__batch--active': batchMode }"
          @click="toggleBatchMode"
        >
          {{ batchMode ? '退出批量' : '批量删除' }}
        </button>
        <button type="button" class="sessions-page__create" @click="createAndNavigate">
          + 新建会话
        </button>
      </div>
    </header>
    <div v-if="batchMode" class="sessions-page__batchbar">
      <label class="batchbar__select-all">
        <input type="checkbox" :checked="allSelected" @change="toggleSelectAll" />
        全选
      </label>
      <span class="batchbar__count">已选 {{ selectedIds.size }} 个会话</span>
      <button
        type="button"
        class="batchbar__delete"
        :disabled="!selectedIds.size"
        @click="confirmBatchDelete"
      >
        删除所选
      </button>
    </div>
    <input
      v-model="searchQuery"
      class="sessions-page__search"
      type="search"
      placeholder="搜索会话标题"
      @input="onSearchInput"
      @search="handleSearchClear"
    />
    <div class="sessions-list" @keydown="onListKeydown">
      <div
        v-for="session in store.displayedSessions"
        :key="session.id"
        :class="['session-card', { 'session-card--selected': batchMode && selectedIds.has(session.id) }]"
        :role="batchMode ? 'checkbox' : 'button'"
        :tabindex="0"
        :aria-checked="batchMode ? selectedIds.has(session.id) : undefined"
        :aria-label="batchMode ? '选择 ' + session.name : session.name"
        @click="batchMode ? toggleSelected(session.id) : openSession(session)"
      >
        <input
          v-if="batchMode"
          class="session-card__check"
          type="checkbox"
          :checked="selectedIds.has(session.id)"
          @click.stop="toggleSelected(session.id)"
        />
        <div class="session-card__r1">
          <span
            v-if="displayStatus(session.id) !== 'idle'"
            class="session-card__status"
            :class="[`session-card__status--${displayStatus(session.id)}`]"
            role="img"
            :aria-label="statusLabel(session.id)"
            :title="statusLabel(session.id)"
          ></span>
          <!-- P2 会话置顶（点 S4）：名称旁 pin 小标识（置顶时显示）。 -->
          <svg class="session-card__pinicon" v-if="session.pinnedAt != null" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M16 9V4h1c.55 0 1-.45 1-1s-.45-1-1-1H7c-.55 0-1 .45-1 1s.45 1 1 1h1v5c0 1.66-1.34 3-3 3v2h5.97v7l1 1 1-1v-7H19v-2c-1.66 0-3-1.34-3-3z" />
          </svg>
          <span class="session-card__name">{{ session.name }}</span>
        </div>
        <div class="session-card__r2">
          <span v-if="projectChip(session)" class="session-card__chip" :title="projectChip(session) ?? undefined">{{ projectChip(session) }}</span>
          <span class="session-card__time">{{ formatSessionTime(session.updatedAt) }}</span>
          <!-- P2 会话置顶（点 S4）：置顶文本钮（与删除钮同款文本钮形态），列表平铺继承 SQL 序自动置顶在前。 -->
          <button
            v-if="!batchMode"
            type="button"
            class="session-card__pin"
            @click.stop="store.togglePin(session.id)"
          >
            {{ session.pinnedAt != null ? '取消置顶' : '置顶' }}
          </button>
          <button v-if="!batchMode" type="button" class="session-card__delete" @click.stop="confirmDelete(session)">删除</button>
        </div>
      </div>
      <div v-if="!store.displayedSessions.length" class="empty">
        {{ store.searchQuery ? '未找到匹配的会话' : '暂无会话' }}
      </div>
    </div>
  </section>
</template>

<style scoped>
.sessions-page {
  /* 独立滚动区：外层 workspace-main overflow hidden，长列表在此自身滚动。
     width:100% + max-width + margin:0 auto 让整块内容在中间工作区内水平居中。 */
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 32px;
  width: 100%;
  max-width: 800px;
  margin: 0 auto;
}

.sessions-page__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 24px;
}

/* 左组（B3）：返回钮 + 「全部 · N」计数头。返回钮在 header 内、列表外，列表空时恒可达。 */
.sessions-page__left {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}

/* 返回钮：对齐 ConfigPage .back-button 文本钮形态（透明底、border、hover panel-soft）。 */
.sessions-page__back {
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--color-text);
  padding: 0.5rem 1rem;
  font-size: 0.8125rem;
  cursor: pointer;
  transition: background 0.15s, transform var(--duration-fast) var(--ease-out);
}

.sessions-page__back:hover {
  background: var(--color-panel-soft);
}

/* 「全部 · N」计数头：N 绑定 displayedSessions.length，随搜索过滤联动（裁决 B3-5）。 */
.sessions-page__count {
  color: var(--color-text-muted);
  font-size: 0.75rem;
}

.sessions-page__actions {
  display: flex;
  gap: 8px;
}

.sessions-page__create {
  border: 0;
  border-radius: var(--radius-md);
  background: var(--color-accent);
  color: var(--color-on-accent);
  box-shadow: var(--ring-light-accent);
  padding: 8px 16px;
  font-weight: 700;
}

.sessions-page__batch {
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--color-text);
  padding: 8px 16px;
  font-weight: 600;
}

.sessions-page__batch--active {
  border-color: var(--color-danger);
  color: var(--color-danger);
}

.sessions-page__batchbar {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 12px;
  padding: 10px 12px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-panel-soft);
}

.batchbar__select-all {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 0.8125rem;
  cursor: pointer;
}

.batchbar__count {
  color: var(--color-text-muted);
  font-size: 0.8125rem;
}

.batchbar__delete {
  margin-left: auto;
  border: 1px solid var(--color-danger);
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-danger);
  padding: 4px 12px;
  font-size: 0.8125rem;
}

.batchbar__delete:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.sessions-page__search {
  width: 100%;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-panel-soft);
  color: var(--color-text);
  padding: 9px 10px;
  outline: none;
  margin-bottom: 16px;
}

.sessions-list {
  display: grid;
  gap: 12px;
}

.session-card {
  /* B3 双行卡：r1=状态灯+pin 标识+标题，r2=chip+时间+行尾操作；卡片本体由 flex row 改纵向两行，
     描边/panel-soft/radius-md/elevation/hover accent 描边 token 全保留（现状已 token 化）。 */
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 3px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-panel-soft);
  padding: 14px 16px;
  cursor: pointer;
  box-shadow: var(--ring-light), var(--elevation-1);
  transition: border-color var(--duration-fast) var(--ease-out), box-shadow var(--duration-fast) var(--ease-out);
}

.session-card:hover {
  border-color: var(--color-accent);
  box-shadow: var(--ring-light), var(--elevation-2);
}

.session-card--selected {
  border-color: var(--color-accent);
}

.session-card__check {
  flex-shrink: 0;
  width: 16px;
  height: 16px;
  accent-color: var(--color-accent);
  cursor: pointer;
}

/* 双行行容器（B3，B2 同形态）：r1=状态灯+pin 标识+标题；r2=chip+时间+行尾操作。 */
.session-card__r1 {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.session-card__r2 {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.session-card__name {
  flex: 1;
  min-width: 0;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* P2 会话置顶（点 S4）：名称旁 pin 小标识（accent 填充）。 */
.session-card__pinicon {
  flex: none;
  width: 12px;
  height: 12px;
  fill: var(--color-accent);
}

/* meta 换源（B3）：r2 chip（项目 chip，胶囊小标签形态对齐侧栏）+ formatSessionTime 短时间。 */
.session-card__chip {
  flex: none;
  max-width: 45%;
  font-size: 0.65625rem;
  line-height: 1.4;
  padding: 1px 6px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-xs);
  color: var(--color-text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.session-card__time {
  flex: none;
  font-size: 0.6875rem;
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
}

.session-card__status {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--session-status-color, var(--color-warn));
  box-shadow: 0 0 0 0 color-mix(in srgb, var(--session-status-color, var(--color-warn)) 55%, transparent);
  animation: session-card-status-pulse 1.2s ease-in-out infinite;
}
/* 会话状态灯（B3，自 AppSidebar 状态灯块逐行迁移）：类名换 session-card__status、keyframes 改名
   session-card-status-pulse、颜色经 --session-status-color 变量继承于 span 自身修饰类（规范卡片模板
   不含容器四态修饰绑定，色映射落在状态灯自身修饰类上）。
   running=黄灯呼吸；retrying=红灯呼吸（同一条 pulse）；completed=静态绿灯；network_interrupted=静态红灯
   （显式 animation:none）。idle 不渲染；文案经共享 util 的 aria-label/title 提供辅助可读（颜色不可省文案）。 */
.session-card__status--running {
  --session-status-color: var(--color-warn);
}
.session-card__status--retrying,
.session-card__status--network_interrupted {
  --session-status-color: var(--color-danger);
}
.session-card__status--completed {
  --session-status-color: var(--color-success);
}
.session-card__status--completed,
.session-card__status--network_interrupted {
  box-shadow: none;
  animation: none;
}

@keyframes session-card-status-pulse {
  0%,
  100% {
    opacity: 1;
    box-shadow: 0 0 0 0 color-mix(in srgb, var(--session-status-color, var(--color-warn)) 55%, transparent);
  }
  50% {
    opacity: 0.55;
    box-shadow: 0 0 0 4px transparent;
  }
}

/* reduced-motion 降级：必须位于基础动画声明与 keyframes 之后（同特异性后者胜，B2-13 同序钉）。
   卡片无入场动画（侧栏 stagger 为侧栏专属），只关状态灯 pulse。 */
@media (prefers-reduced-motion: reduce) {
  .session-card__status {
    animation: none;
  }
}

/* P2 会话置顶（点 S4）：置顶文本钮——右推锚点由本钮承担（margin-left:auto），删除钮紧随其后
   （卡片 gap 12px）；批量模式下两钮均不渲染，无「删除钮失去右推锚点」形态。 */
.session-card__pin {
  margin-left: auto;
  flex-shrink: 0;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-muted);
  padding: 4px 10px;
  font-size: 0.75rem;
  cursor: pointer;
  transition: border-color var(--duration-fast) var(--ease-out), color var(--duration-fast) var(--ease-out);
}

.session-card__pin:hover {
  border-color: var(--color-accent);
  color: var(--color-accent);
}

.session-card__delete {
  flex-shrink: 0;
  border: 1px solid var(--color-danger);
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-danger);
  padding: 4px 10px;
  font-size: 0.75rem;
}

.empty {
  color: var(--color-text-muted);
  text-align: center;
  padding: 40px;
}
</style>
