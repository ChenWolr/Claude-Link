<script setup lang="ts">
import { ref, watch, onMounted, onUnmounted, computed } from 'vue';
import { useRouter, useRoute } from 'vue-router';
import { useSessionStore } from '../../stores/session-store';
import { useInteractionStore } from '../../stores/interaction-store';
import { useUpdateStore } from '../../stores/update-store';
import { useProviderStore } from '../../stores/provider-store';
import { useConfigStore } from '../../stores/config-store';
import { sessionDisplayStatusMeta, type SessionDisplayStatus } from '../../../shared/session-display-status';
import { groupSessionsByProject, type SessionGroup } from '../../utils/group-sessions';
import { groupSessionsByDate } from '../../utils/group-sessions-by-date';
import { formatSessionTime } from '../../utils/format-session-time';
import {
  isProjectGroupCollapsed,
  readCollapsedProjectKeys,
  summarizeGroupStatus,
  toggleCollapsedProjectKey,
  writeCollapsedProjectKeys,
} from '../../utils/sidebar-group-collapse';
import { useHoldAction } from '../../composables/use-hold-action';
import { useChat } from '../../composables/use-chat';
import {
  cliDiagModalOpen,
  mcpStalePending,
  resolveSettingsTab,
  settingsNavMeta,
  type SettingsTabId,
} from '../../composables/use-settings-nav-bridge';

const store = useSessionStore();
const router = useRouter();
const route = useRoute();
const interactionStore = useInteractionStore();
const updateStore = useUpdateStore();
const providerStore = useProviderStore();
const configStore = useConfigStore();

// 侧栏展示状态统一经 store.sessionDisplayStatus 解析（completed > network_interrupted
// > retrying > running > idle），此处只做投影，供模板绑定 class 与可访问文案。
function displayStatus(sessionId: string): SessionDisplayStatus {
  return store.sessionDisplayStatus(sessionId);
}
function statusLabel(sessionId: string): string {
  const label = sessionDisplayStatusMeta(displayStatus(sessionId)).label;
  // idle 元数据 label 为空串；P1（方案 C）后 idle 会话不渲染状态点（v-if 门控），此兜底仅
  // 防御性保留（万一门控外泄仍有无障碍文案可读，不只依赖颜色）。
  return label || '空闲';
}

// ── UI13-P3：侧栏中断（委托式长按，条目 12 + 契约 #3）──
// v-for 内不能每行各持一个 useHoldAction 实例——单一 hold 状态 + holdTargetId 单槽位委托：
// 槽位写入收敛到两个守卫函数（R2-P2-2 round-002：@focusin 移除，焦点不再参与写槽——焦点写槽会
// 在持按中途劫持目标、并使键盘持有误中断上一指针目标）：onInterruptPointerDown 仅左键且未持按
// 写槽；onInterruptKeydown 仅 Space/Enter 且 !repeat 且未持按写槽（键盘长按目标随真实按键落位）。
// 模板绑定顺序 = 先守卫写槽再委托计时启动（onPointerDown/onKeydown）。完成回调按槽位触发中断
// （canInterrupt 复查防幽灵 abort：长按进行中回合自然结束、按钮 v-if 卸载后 rAF 仍在跑，最迟 1s
// 迟发——复查终态已翻 false 即 no-op）。活动会话走 useChat().abort()（乐观清流式/复位 sending 全套，
// 与聊天区 SessionToolbar 同链路）；后台会话直调 abortChat IPC，终态由主进程 aborted 事件
// 收口（后台事件按 sessionId 停表投影），侧栏不乐观改态。
const holdTargetId = ref<string | null>(null);
const { abort: abortActive } = useChat();
async function interruptSession(session: { id: string }): Promise<void> {
  if (session.id === store.activeSession?.id) await abortActive();
  else await window.claudeLink.abortChat(session.id).catch(() => { /* 终态事件兜底，IPC 失败静默 */ });
}
const interruptHold = useHoldAction(() => {
  const target = holdTargetId.value;
  if (target && canInterrupt(target)) void interruptSession({ id: target });
});
const { holdProgress: interruptHoldProgress, holding: interruptHolding } = interruptHold;
function canInterrupt(sessionId: string): boolean {
  const s = displayStatus(sessionId);
  return s === 'running' || s === 'retrying';
}
// R2-P2-2（round-002 review）：写槽守卫——条件不满足（非左键/非空格回车/repeat/持按中）一律不写，
// 防跨会话劫持（@focusin 移除后焦点不再参与写槽）。守卫必须先于 interruptHold.onPointerDown /
// onKeydown 执行（模板绑定顺序），槽位在计时启动前落位。
function onInterruptPointerDown(sessionId: string, e: PointerEvent): void {
  if (e.button === 0 && !interruptHolding.value) holdTargetId.value = sessionId;
}
function onInterruptKeydown(sessionId: string, e: KeyboardEvent): void {
  if (!e.repeat && (e.key === ' ' || e.key === 'Enter') && !interruptHolding.value) holdTargetId.value = sessionId;
}
const searchQuery = ref('');
let debounceTimer: ReturnType<typeof setTimeout> | null = null;

// 项目分组开关：false=全部（按日期分组，默认），true=按项目（workingDir）分组展示。
// 点击「项目」切换分组，再点「全部」取消分组。
const groupByProject = ref(false);

// 「全部」视图改日期分组（今天/昨天/本周更早/更早）；分组作用于 displayedSessions，
// 天然兼容搜索态（searchResults）。
const dateGroups = computed(() => groupSessionsByDate(store.displayedSessions));

// 项目分组视图：按 workingDir 分组（UI13-P3 起置顶跨组提取为 __pinned__ 组）。
const viewGroups = computed<SessionGroup[]>(() => groupSessionsByProject(store.displayedSessions));

// UI13-P3：双视图模板收敛——日期组（DateSessionGroup 无 dir 字段）归一为 SessionGroup 形态
//（dir: null，分组头 :title 不渲染），单一卡片模板 v-for renderGroups 消除日期/项目两份重复块。
const renderGroups = computed<SessionGroup[]>(() =>
  groupByProject.value ? viewGroups.value : dateGroups.value.map((g) => ({ key: g.key, label: g.label, dir: null, sessions: g.sessions })),
);

// ── P2-1（R1 round-2 审查）：批量「全选」只作用于当前可见行 ──
// 折叠组内的行因折叠门控不渲染（复选框不可见、也无法取消勾选）；若按全量 displayedSessions
// 灌选，用户会在确认框只披露数量的情况下永久删除从未展示的会话。visibleIds 按
// renderGroups × 折叠门控投影「当前可见会话 id」：按日期视图/搜索态/置顶区在纯函数层
// isProjectGroupCollapsed 恒 false（即全量），仅按项目视图的折叠组被剔除。
const visibleIds = computed(() =>
  renderGroups.value.flatMap((g) => (isGroupCollapsed(g.key) ? [] : g.sessions.map((s) => s.id))),
);

// ── P1（2026-11-27 方案 C 批次）：按项目分组折叠 ──
// 折叠集合持久化唯一经 sidebar-group-collapse 纯函数层（读写全量 try/catch：隐私模式/损坏 JSON
// 回退空集合＝全展开，写失败静默降级为会话内存态）。搜索期间 isProjectGroupCollapsed 在计算层
// 临时展开命中分组、绝不改写持久化集合——清空搜索词后原折叠态自然恢复（P1-C1/N7）。
// localStorage 属性访问本身在隐私模式可抛错，经 safeStorage 收敛为 null（纯函数层对 null 静默）。
function safeStorage(): Pick<Storage, 'getItem' | 'setItem'> | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}
const collapsedProjectKeys = ref<ReadonlySet<string>>(readCollapsedProjectKeys(safeStorage()));

function isGroupCollapsed(groupKey: string): boolean {
  return isProjectGroupCollapsed(groupKey, groupByProject.value, collapsedProjectKeys.value, store.searchQuery);
}

function onToggleProjectGroup(groupKey: string): void {
  // S1（R1 round-2 审查）：搜索态一律忽略折叠头点击——纯计算层（isProjectGroupCollapsed）在
  // 搜索期间把命中分组临时展开（界面恒展开态），若此处仍改写集合会零可见反馈地污染用户
  // 折叠偏好（清空搜索后折叠态与点击前相反）。守卫口径与纯函数层一致：trim 非空即拦截。
  if (store.searchQuery.trim().length > 0) return;
  const next = toggleCollapsedProjectKey(collapsedProjectKeys.value, groupKey);
  collapsedProjectKeys.value = next;
  writeCollapsedProjectKeys(safeStorage(), next);
}

// 方案 C pod 判定：仅「按项目」视图的非置顶分组升级为圆角微容器（置顶区与日期组保持平铺普通头）。
function isProjectPod(group: SessionGroup): boolean {
  return groupByProject.value && group.key !== '__pinned__';
}

// 折叠态项目头聚合指示（urgentStatus 色点 / hasActive 轻高亮 / pendingCount ⏳）：
// 按组预聚合一次，避免模板内每渲染帧重复遍历组内会话（日期组无聚合指示，缺省全空）。
const groupSummaries = computed(() => {
  const map = new Map<string, ReturnType<typeof summarizeGroupStatus>>();
  for (const g of viewGroups.value) {
    map.set(
      g.key,
      summarizeGroupStatus(
        g.sessions,
        (id) => displayStatus(id),
        (id) => interactionStore.pendingRemoteCountBySession[id] ?? 0,
        store.activeSession?.id ?? null,
      ),
    );
  }
  return map;
});
function groupSummary(groupKey: string): ReturnType<typeof summarizeGroupStatus> {
  return groupSummaries.value.get(groupKey) ?? { hasActive: false, urgentStatus: null, pendingCount: 0 };
}

// 单行轻盈化后，完整标题 + 项目路径 + 相对时间改走原生 title 悬停提示（P1-N1，回归 v0.4.16）。
function sessionRowTitle(session: { name: string; workingDir: string | null; updatedAt: string }): string {
  return [session.name, session.workingDir, formatSessionTime(session.updatedAt)]
    .filter((part): part is string => typeof part === 'string' && part.length > 0)
    .join('\n');
}

// P3-6（R1 round-1 审查）：项目首字母章取字——英文取首两字符并大写、中文（Han）取单字
//（1:1 对齐效果图 pod-ico 样例 CL / A2 / 未）；码位切分用扩展运算防 UTF-16 代理对截断，
// 空 label 回空串（空章不渲染字符）。非拉丁非 Han 首字符（数字/符号）按原样大写透传。
function groupInitial(label: string): string {
  const chars = [...label.trim()];
  const first = chars[0] ?? '';
  if (!first) return '';
  if (/\p{Script=Han}/u.test(first)) return first;
  return chars.slice(0, 2).join('').toUpperCase();
}

// 批量删除模式：开启后会话显示复选框、点击切换选中（不再跳转会话），
// 底部批量操作条提供全选/删除所选。删除走 store.deleteSessions → 单个删除同一条
// 物理删除 IPC 链（停 query/队列 → DELETE 级联删库 → 清理附件物理文件）。
const batchMode = ref(false);
const selectedIds = ref(new Set<string>());

// P2-1：全选态判定与灌选同源（visibleIds），折叠组隐藏行不计入——否则「全选」勾选框在
// 存在折叠组时恒不可达 checked，且隐藏行可被静默删库。
const allSelected = computed(() => {
  return visibleIds.value.length > 0 && visibleIds.value.every((id) => selectedIds.value.has(id));
});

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
  // P2-1：灌/清均按可见集合（全选=选中所有可见行，再点=清空；折叠组内隐藏行不受影响）。
  selectedIds.value = allSelected.value
    ? new Set()
    : new Set(visibleIds.value);
}

// P2-6（R1 round-1 审查）：批量模式下可见集合收缩时，把已勾选集合收缩为可见交集——
// 「先勾选后折叠」残留的隐藏勾选不再进入 confirmBatchDelete 的删除集合（折叠行不渲染、
// 复选框不可见也无法取消勾选，删除确认框只披露可见勾选数，却按全量勾选集删库）。
// batchMode 关闭时不越权（退出批量由 toggleBatchMode 统一清空）；已选全部可见时不重建
// 集合，避免无谓响应式抖动。搜索态过滤同样按此收缩：删除范围恒 ⊆ 当前可见行。
watch(visibleIds, (ids) => {
  if (!batchMode.value) return;
  const visible = new Set(ids);
  if ([...selectedIds.value].every((id) => visible.has(id))) return;
  selectedIds.value = new Set([...selectedIds.value].filter((id) => visible.has(id)));
});

async function confirmBatchDelete() {
  const count = selectedIds.value.size;
  if (!count) return;
  const ok = await interactionStore.requestConfirm({
    title: '批量删除会话',
    message: `确定删除选中的 ${count} 个会话？会话及其全部消息、任务与附件将被永久删除，此操作不可撤销。`,
    confirmText: '删除',
    cancelText: '取消',
    danger: true,
  });
  if (!ok) return;
  await store.deleteSessions([...selectedIds.value]);
  batchMode.value = false;
  selectedIds.value = new Set();
}

onMounted(() => {
  store.loadSessions();
});

function handleNewSession() {
  // 新会话延迟持久化：不落库，进入/回到暂态草稿；已有暂态则原地回到它（内容保留）。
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

// S3（R1 round-2 审查）：会话行键盘可达性——行容器 role="button" + tabindex="0"，Enter/Space
// 与 @click 同一动作（批量=勾选切换，否则打开会话）。preventDefault 放在守卫之后而非模板
// .prevent 修饰符：修饰符会在处理器之前无条件 preventDefault，焦点落在行内原生控件（中断/
// 置顶/删除按钮、批量复选框）时会把它们的原生 Enter/Space 激活一并吞掉（如焦点在删除钮上
// 回车既不再确认删除还误开会话）；守卫先豁免行内 BUTTON/INPUT/可编辑目标，行级再拦截
// 默认行为（Space 在可滚动列表上的滚动泄漏）。
function onRowKeydown(e: KeyboardEvent, session: { id: string }): void {
  const t = e.target;
  if (t instanceof HTMLElement && (t.tagName === 'BUTTON' || t.tagName === 'INPUT' || t.isContentEditable)) return;
  e.preventDefault();
  if (batchMode.value) toggleSelected(session.id);
  else void openSession(session);
}

// 侧栏搜索与 SessionsPage 行为对齐：250ms 防抖 → store.searchSessions
// （IPC 仅匹配会话标题，不含会话内消息/附件）。store 通过 searchResults 视图态隔离，不污染全量 sessions。
function onSearchInput() {
  if (debounceTimer) clearTimeout(debounceTimer);
  const q = searchQuery.value.trim();
  debounceTimer = setTimeout(() => {
    store.searchSessions(q);
  }, 250);
}

// hb12-SMG-03：query 唯一存 store——本地 ref 仅作输入缓冲；store 变化（SessionsPage 搜索、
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
  // P2-7（R1 round-1 审查）：置空前先掐灭挂起的防抖回调——<250ms 内「快输并清空」时，
  // 过期定时器到期会以旧词 store.searchSessions(q) 把旧搜索态写回 store（searchQuery watch
  // 再回写本地输入框），清空动作被吞。掐灭后落 null，与卸载清理（onUnmounted）同形态。
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  searchQuery.value = '';
  store.searchSessions('');
}

// 全局快捷键：Ctrl+N 新会话；/ 聚焦搜索（输入态/IME 组合态/可编辑焦点不触发）。
// 不监听 Escape——ChatPage 的 Esc 急停通道独占该键，零冲突。
const searchInputRef = ref<HTMLInputElement | null>(null);
function isEditableTarget(t: EventTarget | null): boolean {
  return t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement ||
    (t instanceof HTMLElement && t.isContentEditable);
}
function onGlobalKeydown(e: KeyboardEvent) {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') { e.preventDefault(); handleNewSession(); return; }
  if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.isComposing && !isEditableTarget(e.target)) {
    e.preventDefault(); searchInputRef.value?.focus();
  }
}
onMounted(() => window.addEventListener('keydown', onGlobalKeydown));
onUnmounted(() => {
  window.removeEventListener('keydown', onGlobalKeydown);
  // UI13-P11（条目 9）：卸载清搜索防抖计时器（设置页↔聊天往返卸载重挂不留悬挂 timer）。
  // P3 侧栏卡片化改版重写本组件时必须保留此清理。
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
});

// ── P4（ui-v2 round-001）：设置态 ZCode 分组导航 ─────────────────────────────
// 三分流根派生：isConfigRoute 首臂渲染设置导航（聊天态主体 v-else-if / 折叠窄轨 v-else 保持
// 原样）。effectiveCollapsed 仅在聊天态消费 store 折叠偏好——折叠态进 /config 自动完整展开
// 设置导航，返回 / 原样恢复折叠态；全程不写 localStorage 折叠偏好（写点唯 store.toggle）。
const isConfigRoute = computed(() => route.name === 'config');
const effectiveCollapsed = computed(() => !isConfigRoute.value && store.sidebarCollapsed);

// 活动设置子页与切换：与 ConfigPage 深链同源解析（resolveSettingsTab 白名单，非法回落
// connection）；router.replace 落 query，ConfigPage watch route.query 双向同步（无历史堆积）。
const activeSettingsTab = computed<SettingsTabId>(() => resolveSettingsTab(route.query.tab));
function selectSettingsTab(tab: SettingsTabId): void {
  void router.replace({ path: '/config', query: { tab } });
}

// 导航分组数据（1:1 对齐原型 option-a-zcode-native-v2.html SETTINGS_GROUPS：基础设置 3 /
// Agent 能力 2 / 接入与系统 3；图标 path 原型逐字）。
interface SettingsNavItem {
  id: SettingsTabId;
  label: string;
  icon: string;
}
const SETTINGS_NAV_GROUPS: Array<{ label: string; items: SettingsNavItem[] }> = [
  {
    label: '基础设置',
    items: [
      { id: 'connection', label: '连接', icon: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>' },
      { id: 'behavior', label: '行为', icon: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3m0 14v3M4.93 4.93l2.12 2.12m9.9 9.9 2.12 2.12M2 12h3m14 0h3M4.93 19.07l2.12-2.12m9.9-9.9 2.12-2.12"/>' },
      { id: 'appearance', label: '外观', icon: '<circle cx="13.5" cy="6.5" r=".5" fill="currentColor"/><circle cx="17.5" cy="10.5" r=".5" fill="currentColor"/><circle cx="8.5" cy="7.5" r=".5" fill="currentColor"/><circle cx="6.5" cy="12.5" r=".5" fill="currentColor"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z"/>' },
    ],
  },
  {
    label: 'Agent 能力',
    items: [
      { id: 'skill', label: 'Skill', icon: '<path d="m21.64 3.64-1.28-1.28a1.21 1.21 0 0 0-1.72 0L2.36 18.64a1.21 1.21 0 0 0 0 1.72l1.28 1.28a1.21 1.21 0 0 0 1.72 0L21.64 5.36a1.21 1.21 0 0 0 0-1.72Z"/><path d="m14 7 3 3"/>' },
      { id: 'mcp', label: 'MCP', icon: '<path d="M12 22v-5M9 8V2M15 8V2M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z"/>' },
    ],
  },
  {
    label: '接入与系统',
    items: [
      { id: 'im', label: 'IM 机器人', icon: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>' },
      { id: 'web', label: '网页访问', icon: '<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20M2 12h20"/>' },
      { id: 'about', label: '关于', icon: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/>' },
    ],
  },
];

// 计数徽标：connection=供应商库计数（provider-store 全局快照）；skill/mcp=桥接元数据
//（ConfigPage 写入；null=未就绪隐藏徽标）；其余项无计数。
function navBadge(item: SettingsNavItem): number | null {
  if (item.id === 'connection') return providerStore.providers.length;
  if (item.id === 'skill') return settingsNavMeta.skillCount;
  if (item.id === 'mcp') return settingsNavMeta.mcpCount;
  return null;
}

// 状态点：im=任一平台在线 / web=局域网服务运行中（桥接元数据）；about=有可更新版本
//（updateStore 徽标同源）；绿色语义（about 用 accent 区分「更新」与「在线」）。
function navDot(item: SettingsNavItem): boolean {
  if (item.id === 'im') return settingsNavMeta.imActive;
  if (item.id === 'web') return settingsNavMeta.webAccessRunning;
  if (item.id === 'about') return updateStore.badgeVisible;
  return false;
}

// 底部 CLI 状态胶囊：读 config-store 检测态（ConfigPage 进入即 detectCli 刷新）；
// 点击置桥接 cliDiagModalOpen 打开 ConfigPage 的完整诊断弹窗。
const cliPillText = computed(() => {
  if (configStore.detectingCli) return 'CLI 检测中… · 存储诊断';
  if (configStore.cliStatus?.installed) return `CLI ${configStore.cliStatus.version} · 存储诊断`;
  return 'CLI 未检测到 · 存储诊断';
});
const cliPillOk = computed(() => configStore.cliStatus?.installed === true);

// 删除会话：用 interaction 队列的 requestConfirm 确认（避免 window.confirm 导致 Electron 焦点丢失）。
// 会话及消息由主进程级联清理。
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
</script>

<template>
  <aside :class="['sidebar', { 'sidebar--collapsed': effectiveCollapsed, 'sidebar--settings': isConfigRoute }]">
    <!-- UI13-P4 折叠：根类 sidebar--collapsed 由派生 effectiveCollapsed 驱动（窄轨 48px，
         本组件固定宽覆盖 AppLayout 的 --sidebar-width 记忆宽，展开即恢复）。折叠仅 v-if
         卸载展开态主体 DOM（R1 裁决：契约只要求状态不丢）——会话推送订阅全在 App.vue 全局
         （CHAT_EVENT/SESSIONS_CHANGED），store 数据持续更新，展开后列表/状态即时正确；
         批量模式 batchMode/selectedIds 为本组件 setup 层 ref，不随 v-if 卸载丢失。
         P4（ui-v2）：三分流——isConfigRoute 首臂渲染设置导航（覆盖折叠窄轨：设置页恒完整
         展开），聊天态主体降为 v-else-if 臂（原样不动），折叠窄轨保持 v-else 尾臂；
         effectiveCollapsed 只在聊天态消费折叠偏好，进出 /config 零 localStorage 折叠写入。
         折叠类由上方派生态 effectiveCollapsed 派生（真值表全等：折叠偏好 ∧ 非设置路由），
         勿直绑 store 原值——lightweight K-1 守卫已随 P4 同步钉派生形态，旧直绑字面与
         新钉字面都不得回落进注释，防守卫被注释喂绿失能。 -->

    <!-- 设置态：ZCode 分组导航（返回会话 + 三组 8 项 + 底部 CLI 状态胶囊）。
         视觉基准 docs/prototypes/ui-five-points-2026-11-29/option-a-zcode-native-v2.html 设置态左侧栏。 -->
    <template v-if="isConfigRoute">
      <button type="button" class="snav-back" data-testid="settings-nav-back" @click="router.push('/')">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="m12 19-7-7 7-7" />
          <path d="M19 12H5" />
        </svg>
        <span>返回会话</span>
      </button>
      <nav class="snav__scroll" role="tablist" aria-label="设置分类">
        <div v-for="group in SETTINGS_NAV_GROUPS" :key="group.label" class="snav__group">
          <div class="snav__group-label">{{ group.label }}</div>
          <button
            v-for="item in group.items"
            :id="`cfg-tab-${item.id}`"
            :key="item.id"
            type="button"
            role="tab"
            :class="['snav__item', {
              'snav__item--active': activeSettingsTab === item.id,
              'snav__item--stale': item.id === 'mcp' && mcpStalePending && activeSettingsTab !== 'mcp',
            }]"
            :aria-selected="activeSettingsTab === item.id"
            :title="item.id === 'mcp' && mcpStalePending && activeSettingsTab !== 'mcp' ? 'MCP 配置在非活跃期间有变化，进入查看最新快照' : undefined"
            @click="selectSettingsTab(item.id)"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true" v-html="item.icon"></svg>
            <span>{{ item.label }}</span>
            <span v-if="navBadge(item) !== null" class="snav__badge">{{ navBadge(item) }}</span>
            <span v-if="navDot(item)" class="snav__dot" :class="{ 'snav__dot--update': item.id === 'about' }" aria-hidden="true"></span>
          </button>
        </div>
      </nav>
      <div class="snav__foot">
        <button type="button" class="cli-pill" data-testid="cli-diag-entry" :title="cliPillText" @click="cliDiagModalOpen = true">
          <span class="cli-pill__dot" :class="{ 'cli-pill__dot--warn': !cliPillOk }" aria-hidden="true"></span>
          <span class="cli-pill__text">{{ cliPillText }}</span>
        </button>
      </div>
    </template>

    <template v-else-if="!effectiveCollapsed">
    <div class="sidebar__brand">
      <div class="brand-mark">CL</div>
      <h1>Claude Link</h1>
      <!-- 绿色「可更新」徽标——品牌行右端并排（2026-09-29 用户反馈：原叠加在新会话按钮
           右上角，侧栏窄时与按钮/标题重叠）。@click.stop 防冒泡误触发新会话。
           仅 available/downloading/downloaded 三态可见。 -->
      <button
        v-if="updateStore.badgeVisible"
        class="update-badge"
        type="button"
        data-testid="update-badge"
        :title="`发现新版本 v${updateStore.state.newVersion ?? ''}，点击查看`"
        @click.stop="router.push({ path: '/config', query: { tab: 'about', v: Date.now().toString(36) } })"
      >可更新</button>
    </div>

    <div class="sidebar__new-wrap">
      <button
        class="new-button"
        type="button"
        :class="{ 'new-button--active': store.activeSession?.transient }"
        @click="handleNewSession"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 5v14" />
          <path d="M5 12h14" />
        </svg>
        <span>新会话</span>
        <kbd>Ctrl N</kbd>
      </button>
    </div>

    <div class="sidebar__search-wrap">
      <svg class="sidebar__search-icon" viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="11" cy="11" r="7" />
        <path d="m20 20-3.5-3.5" />
      </svg>
      <input
        ref="searchInputRef"
        v-model="searchQuery"
        class="sidebar__search"
        type="search"
        placeholder="搜索会话标题"
        @input="onSearchInput"
        @search="handleSearchClear"
      />
      <span class="sidebar__search-slash" aria-hidden="true">/</span>
    </div>

    <div class="sidebar__tabs" role="group" aria-label="会话分组方式">
      <button
        type="button"
        :class="['sidebar__tab', { 'sidebar__tab--active': !groupByProject }]"
        @click="groupByProject = false"
      >
        全部
      </button>
      <button
        type="button"
        :class="['sidebar__tab', { 'sidebar__tab--active': groupByProject }]"
        @click="groupByProject = true"
      >
        项目
      </button>
      <button
        type="button"
        class="sidebar__multiselect"
        :class="{ 'sidebar__multiselect--active': batchMode }"
        :title="batchMode ? '退出批量删除' : '批量删除'"
        :aria-label="batchMode ? '退出批量删除' : '批量删除'"
        @click="toggleBatchMode"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3 6h18" />
          <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
          <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
          <path d="M10 11v6" />
          <path d="M14 11v6" />
        </svg>
      </button>
    </div>

    <nav class="sidebar__sessions" :class="{ batching: batchMode }">
      <!-- UI13-P3：双视图收敛——日期/项目两视图统一走 renderGroups，单一行模板。
           P1（2026-11-27 方案 C 批次）：按项目视图的普通项目组升级为圆角微容器
           （.sidebar__pod，1:1 对齐效果图 style-c-soft-studio.html 侧栏 proj-pod），
           项目头为可折叠 button（aria-expanded + data-group-key，折叠态聚合指示），
           折叠态不渲染行集合（v-if 门控，键盘 Tab 天然跳过）；
           按日期分组与 __pinned__ 置顶区保持普通不可点击 div 平铺。
           卡片点击：批量模式 checkbox 接管（toggleSelected），否则打开会话。 -->
      <template v-for="group in renderGroups" :key="group.key">
        <div :class="isProjectPod(group) ? 'sidebar__pod' : 'sidebar__group-block'">
          <button
            v-if="isProjectPod(group)"
            type="button"
            class="sidebar__group sidebar__group--collapsible"
            :class="{ 'sidebar__group--contains-active': groupSummary(group.key).hasActive }"
            :aria-expanded="!isGroupCollapsed(group.key)"
            :data-group-key="group.key"
            :title="group.dir ?? undefined"
            @click="onToggleProjectGroup(group.key)"
          >
            <span class="sidebar__group__ico" aria-hidden="true">{{ groupInitial(group.label) }}</span>
            <span class="sidebar__group__name">{{ group.label }}</span>
            <!-- 折叠态聚合指示：组内最高优先级告警色点（retrying/network_interrupted/running）。 -->
            <span
              v-if="groupSummary(group.key).urgentStatus"
              class="sidebar__group__dot"
              :class="`sidebar__group__dot--${groupSummary(group.key).urgentStatus}`"
              aria-hidden="true"
            ></span>
            <!-- 折叠态待确认弹窗角标（组内 pendingCount 累加 > 0）。 -->
            <span
              v-if="groupSummary(group.key).pendingCount > 0"
              class="sidebar__group__pending"
              title="该分组有待确认的弹窗"
            >⏳</span>
            <span class="sidebar__group__count">{{ group.sessions.length }}</span>
            <svg class="sidebar__group__chev" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M4 6l4 4 4-4" />
            </svg>
          </button>
          <div v-else class="sidebar__group" :title="group.dir ?? undefined">
            <span class="sidebar__group__label">{{ group.label }}</span>
            <span class="sidebar__group__count">{{ group.sessions.length }}</span>
          </div>
          <!-- 折叠态不渲染不可见行（折叠门控全模板恰一处）：批量模式勾选接管、否则打开会话。 -->
          <div v-if="!isGroupCollapsed(group.key)" :class="{ 'sidebar__pod-items': isProjectPod(group) }">
            <div
              v-for="session in group.sessions"
              :key="session.id"
              role="button"
              tabindex="0"
              :class="['session-card', {
                active: store.activeSession?.id === session.id,
                'session-card--selected': batchMode && selectedIds.has(session.id),
                'session-card--running': displayStatus(session.id) === 'running',
                'session-card--retrying': displayStatus(session.id) === 'retrying',
                'session-card--completed': displayStatus(session.id) === 'completed',
                'session-card--network-interrupted': displayStatus(session.id) === 'network_interrupted',
              }]"
              :title="sessionRowTitle(session)"
              @click="batchMode ? toggleSelected(session.id) : openSession(session)"
              @keydown.enter="onRowKeydown($event, session)"
              @keydown.space="onRowKeydown($event, session)"
            >
              <input
                v-if="batchMode"
                class="session-card__check"
                type="checkbox"
                :checked="selectedIds.has(session.id)"
                @click.stop="toggleSelected(session.id)"
              />
              <!-- 状态点（7px 圆点，v0.4.16 轻盈单行）：idle 不渲染（空闲会话不占圆点位）；
                   四态经 --session-status-color 变量着色；role="img" + aria/title 供辅助技术读取
                   （不只依赖颜色）。 -->
              <span
                v-if="displayStatus(session.id) !== 'idle'"
                class="session-card__status"
                :class="[`session-card__status--${displayStatus(session.id)}`]"
                role="img"
                :aria-label="statusLabel(session.id)"
                :title="statusLabel(session.id)"
              ></span>
              <!-- UI13-P3：置顶标识 pin 图标常驻标题左侧（accent 填充，非 hover 显隐）。 -->
              <svg class="session-card__pin-mark" v-if="session.pinnedAt != null" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M16 9V4h1c.55 0 1-.45 1-1s-.45-1-1-1H7c-.55 0-1 .45-1 1s.45 1 1 1h1v5c0 1.66-1.34 3-3 3v2h5.97v7l1 1 1-1v-7H19v-2c-1.66 0-3-1.34-3-3z" />
              </svg>
              <span class="session-card__name">{{ session.name }}</span>
              <!-- hb10-PERM-05：后台会话 pending 弹窗可见性 badge（⏳ 字面量为契约钉死，勿改图标） -->
              <span
                v-if="interactionStore.pendingRemoteCountBySession[session.id]"
                class="session-card__pending"
                title="该会话有待确认的弹窗"
              >⏳</span>
              <!-- 右侧操作浮层（中断/置顶/删除同排，点 p2 起绝对定位右锚覆盖、静息零占位）：
                   hover / focus-within / --holding（长按中断态，防指针微抖闪断）三路显隐（opacity
                   键盘可达，零布局跳动）；批量模式整组隐藏（中断钮批量不可达防误杀）。中断钮仅
                   running/retrying，长按 1 秒防误触；@click.stop 阻短按 click 冒泡（.prevent 不拦
                   click 派发，冒泡到卡片 @click 会误开会话——P2-B）。 -->
              <div
                v-if="!batchMode"
                class="session-card__ops"
                :class="{ 'session-card__ops--holding': interruptHolding && holdTargetId === session.id }"
              >
                <button
                  v-if="canInterrupt(session.id)"
                  type="button"
                  class="session-card__interrupt"
                  :class="{ 'session-card__interrupt--holding': interruptHolding && holdTargetId === session.id }"
                  title="长按 1 秒中断"
                  :aria-label="'中断会话 ' + session.name"
                  @pointerdown.prevent="onInterruptPointerDown(session.id, $event); interruptHold.onPointerDown($event)"
                  @pointermove="interruptHold.onPointerMove($event)"
                  @pointerup="interruptHold.onPointerUp($event)"
                  @pointerleave="interruptHold.onPointerLeave()"
                  @pointercancel="interruptHold.onPointerCancel()"
                  @click.stop
                  @keydown="onInterruptKeydown(session.id, $event); interruptHold.onKeydown($event)"
                  @keyup="interruptHold.onKeyup($event)"
                  @blur="interruptHold.onBlur()"
                >
                  <span class="session-card__interrupt-fill" :style="{ width: interruptHolding && holdTargetId === session.id ? `${interruptHoldProgress}%` : '0%' }" aria-hidden="true"></span>
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <rect x="6" y="6" width="12" height="12" rx="1.5" />
                  </svg>
                </button>
                <!-- P2 会话置顶（点 S4）语义沿用：暂态（未落库）隐藏；title/aria 随态切换；
                     已置顶态 --pinned accent 着色（效果图 button.pinned 同语义）。 -->
                <button
                  v-if="!session.transient"
                  type="button"
                  class="session-card__pinbtn"
                  :class="{ 'session-card__pinbtn--pinned': session.pinnedAt != null }"
                  :title="session.pinnedAt != null ? '取消置顶' : '置顶会话'"
                  :aria-label="(session.pinnedAt != null ? '取消置顶 ' : '置顶会话 ') + session.name"
                  @click.stop="store.togglePin(session.id)"
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M16 9V4h1c.55 0 1-.45 1-1s-.45-1-1-1H7c-.55 0-1 .45-1 1s.45 1 1 1h1v5c0 1.66-1.34 3-3 3v2h5.97v7l1 1 1-1v-7H19v-2c-1.66 0-3-1.34-3-3z" />
                  </svg>
                </button>
                <button
                  type="button"
                  class="session-card__delete"
                  title="删除会话"
                  @click.stop="confirmDelete(session)"
                >
                  ×
                </button>
              </div>
            </div>
          </div>
        </div>
      </template>
      <div v-if="!store.displayedSessions.length" class="sidebar__empty">
        {{ store.searchQuery ? '未找到匹配的会话' : '暂无会话' }}
      </div>
    </nav>

    <div v-if="batchMode" class="sidebar__batchbar">
      <label class="sidebar__batchbar__all">
        <input type="checkbox" :checked="allSelected" @change="toggleSelectAll" />
        <span>全选</span>
      </label>
      <button
        type="button"
        class="sidebar__batchbar__delete"
        :disabled="!selectedIds.size"
        @click="confirmBatchDelete"
      >
        删除{{ selectedIds.size ? ` (${selectedIds.size})` : '' }}
      </button>
    </div>

    <div class="sidebar__footer">
      <RouterLink class="settings-link" to="/config">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="3" />
          <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
        </svg>
        <span>配置</span>
      </RouterLink>
      <!-- UI13-P4：底缘折叠触发器（页脚尾追加，与右栏 rail 底部折叠钮镜像对称）——
           « 双箭头指左 = 把侧栏向左收起 -->
      <button
        type="button"
        class="sidebar__collapse"
        title="折叠侧栏"
        aria-label="折叠侧栏"
        @click="store.toggleSidebarCollapsed()"
      >
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M10.5 4 7 8l3.5 4M6.5 4 3 8l3.5 4" />
        </svg>
      </button>
    </div>
    </template>

    <!-- UI13-P4：折叠窄轨（48px 图标轨）——顶部 brand 方标（点击=展开）+ 新建会话图标钮 +
         底部「»」展开钮（与右栏 rail 底部折叠钮镜像对称，» 双箭头指右 = 把侧栏向右展开）。 -->
    <nav v-else class="sidebar__rail" aria-label="侧栏折叠轨">
      <button
        type="button"
        class="sidebar__rail__mark"
        title="展开侧栏"
        aria-label="展开侧栏"
        @click="store.toggleSidebarCollapsed()"
      >CL</button>
      <button
        type="button"
        class="sidebar__rail__new"
        title="新建会话"
        aria-label="新建会话"
        @click="handleNewSession"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 5v14" />
          <path d="M5 12h14" />
        </svg>
      </button>
      <div class="sidebar__rail__spacer" aria-hidden="true"></div>
      <button
        type="button"
        class="sidebar__rail__expand"
        title="展开侧栏"
        aria-label="展开侧栏"
        @click="store.toggleSidebarCollapsed()"
      >
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M5.5 4 9 8l-3.5 4M9.5 4 13 8l-3.5 4" />
        </svg>
      </button>
    </nav>
  </aside>
</template>

<style scoped>
.sidebar {
  display: flex;
  width: var(--sidebar-width);
  min-width: var(--sidebar-width);
  flex-direction: column;
  border-right: 1px solid var(--color-border-strong);
  /* S2（R1 round-2 审查）：壳底改 --color-bg——pod（--color-panel）靠 bg/panel 底色对比浮出
     （方案 C 基准 style-c-soft-studio.html：.sidebar=bg / .proj-pod=panel）；panel-on-panel
     时 pod 仅剩 1px 浅边可辨，深浅主题下对比皆不足。 */
  background: var(--color-bg);
  padding: 14px 12px 12px;
}

/* 品牌行：20px CL 方标（accent 底）+ 名称，无副标/版本号；可更新徽标右端并排。 */
.sidebar__brand {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 2px 4px 0;
  margin-bottom: 14px;
}

.brand-mark {
  display: grid;
  width: 20px;
  height: 20px;
  flex: none;
  place-items: center;
  border-radius: 6px;
  background: var(--color-accent);
  color: var(--color-on-accent);
  font-size: 0.59375rem;
  font-weight: 800;
  letter-spacing: 0.02em;
}

.sidebar__brand h1 {
  margin: 0;
  font-size: 0.8125rem;
  font-weight: 650;
  letter-spacing: -0.01em;
}

/* 主操作上位：新会话（描边扁平按钮 + Ctrl N 快捷键提示）。 */
.new-button {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  height: 34px;
  padding: 0 10px;
  border: 1px solid var(--color-border-strong);
  border-radius: var(--radius-sm);
  background: var(--color-panel);
  color: var(--color-text);
  font-size: 0.8125rem;
  font-weight: 600;
  cursor: pointer;
  transition: background var(--duration-fast) var(--ease-out), border-color var(--duration-fast) var(--ease-out);
}

.new-button:hover {
  background: var(--color-panel-soft);
}

.new-button svg {
  width: 14px;
  height: 14px;
  flex: none;
  fill: none;
  stroke: var(--color-text-muted);
  stroke-width: 2;
  stroke-linecap: round;
}

.new-button kbd {
  margin-left: auto;
  font-family: inherit;
  font-size: 0.65625rem;
  color: var(--color-text-muted);
  border: 1px solid var(--color-border);
  border-radius: 4px;
  padding: 1px 5px;
  background: var(--color-bg);
}

/* 暂态会话激活态（B14）：暂态不进列表、无高亮项，按钮 inset 左缘条标识「正在暂态草稿」。 */
.new-button--active {
  border-color: var(--color-accent);
  box-shadow: inset 2px 0 0 var(--color-accent);
}

/* 绿色「可更新」徽标：品牌行右端并排（2026-09-29 用户反馈，原叠加在新会话按钮右上角
   与按钮/标题重叠，改为文档流内 flex 项）。底色 --color-success-strong 恒深绿
   （不随色板），白字必须用专 token --color-on-success（on-accent 按各色板 accent 亮度选，
   四套色板下会落到近黑字、对比度 <AA，P3-1）；hover 不换浅底（--color-success 上白字
   仅 3.31:1），以浮起阴影作反馈。 */
.update-badge {
  margin-left: auto;
  flex: none;
  border: 1px solid var(--color-success-strong);
  border-radius: 999px;
  background: var(--color-success-strong);
  color: var(--color-on-success);
  padding: 1px 7px;
  font-size: 0.625rem;
  font-weight: 650;
  line-height: 1.4;
  cursor: pointer;
  box-shadow: var(--ring-light);
}

.update-badge:hover {
  box-shadow: var(--ring-light), var(--elevation-1);
}

/* 搜索框：放大镜 + 输入 + 「/」聚焦提示角标。 */
.sidebar__search-wrap {
  position: relative;
  margin-top: 10px;
}

.sidebar__search-icon {
  position: absolute;
  left: 9px;
  top: 50%;
  transform: translateY(-50%);
  width: 13px;
  height: 13px;
  fill: none;
  stroke: var(--color-text-muted);
  stroke-width: 2;
  stroke-linecap: round;
  pointer-events: none;
}

.sidebar__search {
  width: 100%;
  height: 30px;
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  background: var(--color-panel-soft);
  color: var(--color-text);
  padding: 0 30px 0 28px;
  font-size: 0.78125rem;
  outline: none;
  transition: border-color var(--duration-fast) var(--ease-out), background var(--duration-fast) var(--ease-out);
}

.sidebar__search::placeholder {
  color: var(--color-text-muted);
}

.sidebar__search:focus {
  border-color: var(--color-accent);
  background: var(--color-panel);
}

/* 原生 search 清除钮与「/」角标位置重叠，隐藏后清除走键盘/ESC（@search 事件保留）。 */
.sidebar__search::-webkit-search-cancel-button {
  -webkit-appearance: none;
  appearance: none;
}

.sidebar__search-slash {
  position: absolute;
  right: 8px;
  top: 50%;
  transform: translateY(-50%);
  font-size: 0.65625rem;
  color: var(--color-text-muted);
  border: 1px solid var(--color-border);
  border-radius: 4px;
  padding: 0 5px;
  background: var(--color-panel);
  pointer-events: none;
}

/* 页签行：文字页签 + 下划线活动态；批量删除图标钮收同一行右端（armed 红底）。 */
.sidebar__tabs {
  display: flex;
  align-items: center;
  gap: 2px;
  margin-top: 12px;
  padding: 0 4px;
  border-bottom: 1px solid var(--color-border);
}

.sidebar__tab {
  position: relative;
  border: 0;
  background: none;
  cursor: pointer;
  padding: 6px 8px 8px;
  font-size: 0.78125rem;
  font-weight: 600;
  color: var(--color-text-muted);
  transition: color var(--duration-fast) var(--ease-out);
}

.sidebar__tab--active {
  color: var(--color-text);
}

.sidebar__tab--active::after {
  content: '';
  position: absolute;
  left: 8px;
  right: 8px;
  bottom: -1px;
  height: 2px;
  border-radius: 2px;
  background: var(--color-accent);
}

.sidebar__multiselect {
  margin-left: auto;
  margin-bottom: 3px;
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-muted);
  cursor: pointer;
  transition: color var(--duration-fast) var(--ease-out),
    background-color var(--duration-fast) var(--ease-out);
}

.sidebar__multiselect:hover {
  background: var(--color-panel-soft);
  color: var(--color-danger);
}

.sidebar__multiselect--active {
  background: var(--color-danger);
  color: var(--color-on-danger);
}

.sidebar__multiselect svg {
  width: 14px;
  height: 14px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
}

/* 分组头：组名 + 计数（日期平铺头与方案 C 项目折叠头共用基座）。 */
.sidebar__group {
  display: flex;
  align-items: baseline;
  gap: 6px;
  padding: 14px 6px 5px;
}

/* 日期视图平铺块：首个组头贴紧页签行（原 .sidebar__group:first-child 规则随 pod 包装平移）。 */
.sidebar__group-block:first-child .sidebar__group {
  padding-top: 6px;
}

.sidebar__group__label {
  flex: 1;
  min-width: 0;
  font-size: 0.65625rem;
  font-weight: 650;
  letter-spacing: 0.07em;
  color: var(--color-text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sidebar__group__count {
  flex: none;
  font-size: 0.65625rem;
  font-weight: 600;
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
}

/* ── P1（2026-11-27 方案 C 批次）：按项目圆角微容器 ──
   仅按项目视图普通项目组升级 pod（isProjectPod 门控）；置顶区/日期组平铺。
   颜色全走语义变量（零硬编码色值），双主题与 prefers-reduced-motion 自适应；
   1:1 对齐效果图 style-c-soft-studio.html 侧栏 proj-pod（12px 圆角 / panel 底 / border 80% 浅边 / 8px 间距）。 */
.sidebar__pod {
  margin-top: 8px;
  padding: 5px;
  border-radius: 12px;
  background: var(--color-panel);
  border: 1px solid color-mix(in srgb, var(--color-border) 80%, transparent);
  transition: box-shadow var(--duration-fast) var(--ease-out);
}

/* 效果图 proj-pod:hover 柔和环境影（mockup 0 2px 8px 4% 黑——以语义 --elevation-1 等价落地，零裸色值）。 */
.sidebar__pod:hover {
  box-shadow: var(--elevation-1);
}

/* 侧M2（R1 round-2 审查）：首个 pod 贴紧页签行——列表容器 margin-top 8px 即基准间距，
   pod 自身 margin-top 不再叠加（原首距 16px）；对齐日期视图首组 first-child 收紧先例
   （.sidebar__group-block:first-child .sidebar__group）。非首位 pod 间距 8px 不变。 */
.sidebar__pod:first-child {
  margin-top: 0;
}

.sidebar__pod-items {
  display: flex;
  flex-direction: column;
  gap: 1px;
  margin-top: 3px;
  /* 效果图 pod-items 顶部淡分隔线（border 55% 混色 + 3px 呼吸距，1:1 对齐）。 */
  padding-top: 3px;
  border-top: 1px solid color-mix(in srgb, var(--color-border) 55%, transparent);
}

/* 可折叠项目头（button 形态，后声明覆盖基座 baseline/内边距）。 */
.sidebar__group--collapsible {
  width: 100%;
  align-items: center;
  padding: 5px 6px;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text);
  font-size: 0.78125rem;
  font-weight: 650;
  text-align: left;
  cursor: pointer;
  transition: background var(--duration-fast) var(--ease-out);
}

/* 活跃会话位于折叠组内：项目头轻高亮（accent 柔底 + 左缘条），告知当前上下文所在分组。
   P3-6（R1 round-1 审查）：本规则声明于 :hover 之前——同元素双命中（contains-active +
   悬停）时悬停反馈不被活跃高亮顶掉（:hover 特异性 0-2-0 恒高于本规则 0-1-0，声明顺序
   把「悬停反馈优先」显式化，防后续给本规则升特异性时压掉悬停）。 */
.sidebar__group--contains-active {
  background: color-mix(in srgb, var(--color-accent) 8%, transparent);
  box-shadow: inset 2px 0 0 var(--color-accent);
}

.sidebar__group--collapsible:hover {
  background: var(--color-panel-soft);
}

.sidebar__group--collapsible:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--color-accent) 55%, transparent);
  outline-offset: 1px;
}

/* 首字母软底章（22×22 圆角 7px，accent 12% 混底 + accent-strong 字色，效果图 pod-ico 同值）。 */
.sidebar__group__ico {
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  flex: none;
  border-radius: 7px;
  background: color-mix(in srgb, var(--color-accent) 12%, transparent);
  color: var(--color-accent-strong);
  font-size: 0.6875rem;
  font-weight: 700;
}

.sidebar__group__name {
  flex: 1;
  min-width: 0;
  text-align: left;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 折叠态聚合指示：组内最高优先级告警色点（retrying/network_interrupted 红、running 黄）。 */
.sidebar__group__dot {
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 50%;
}

.sidebar__group__dot--running {
  background: var(--color-warn);
}

.sidebar__group__dot--retrying,
.sidebar__group__dot--network_interrupted {
  background: var(--color-danger);
}

/* 折叠态待确认弹窗角标（组内 pendingCount 累加 > 0）。 */
.sidebar__group__pending {
  flex: none;
  font-size: 0.6875rem;
  line-height: 1;
  padding: 2px 4px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--color-warn) 16%, transparent);
}

/* 平滑旋转箭头（展开 ▾ / 折叠 ▸ 旋转 -90°）；prefers-reduced-motion 降级见文件尾媒体查询。 */
.sidebar__group__chev {
  flex: none;
  width: 12px;
  height: 12px;
  fill: none;
  stroke: var(--color-text-muted);
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
  transition: transform var(--duration-fast) var(--ease-out);
}

.sidebar__group--collapsible[aria-expanded='false'] .sidebar__group__chev {
  transform: rotate(-90deg);
}

.sidebar__sessions {
  display: flex;
  min-height: 0;
  flex: 1;
  flex-direction: column;
  margin-top: 8px;
  /* B2（2026-11-23）：列表盒向右延伸 5px（吃掉侧栏右内边距 12px 的一半），滚动条槽两侧各留 7px——
     槽左缘距卡片右缘 7px（padding-right），槽右缘距侧栏右边框线 7px（12 − 5）。卡片位置与宽度不变。 */
  margin-right: -5px;
  padding: 0 7px 8px 2px;
  overflow-y: auto;
}

/* ── UI13-P3 会话卡 → P1（2026-11-27 方案 C 批次）回归 v0.4.16 单行轻盈：静默态无框/无底/
   无投影，min-height 30px（28–32 规格区间）；完整标题/项目路径/相对时间改原生 title 悬停。
   类名兼容策略：保留 .session-card 及 --running/__status/__pinbtn/__pin-mark/__ops 基础类，
   仅移除两行卡结构（row1/row2/proj/time）与空闲态厚重描边。 ── */

/* 列表 stagger 入场（签名动效）：前 8 项 35ms 阶梯淡入上移，超出无延迟。
   尊重 prefers-reduced-motion（variables.css 已把动效时长压到 1ms，文件尾媒体查询再显式关停）。 */
.session-card {
  animation: session-enter var(--duration-base) var(--ease-out) both;
}
.session-card:nth-child(2) { animation-delay: 35ms; }
.session-card:nth-child(3) { animation-delay: 70ms; }
.session-card:nth-child(4) { animation-delay: 105ms; }
.session-card:nth-child(5) { animation-delay: 140ms; }
.session-card:nth-child(6) { animation-delay: 175ms; }
.session-card:nth-child(7) { animation-delay: 210ms; }
.session-card:nth-child(8) { animation-delay: 245ms; }

@keyframes session-enter {
  from { opacity: 0; transform: translateY(4px); }
  to { opacity: 1; transform: none; }
}

/* 会话单行基座：静默 transparent 无框无投影（悬浮/选中态才落柔底），圆角 8px 对齐效果图 pod-row。
   --row-bg：右侧操作浮层渐变遮罩的「当前行衬底」局部变量（效果图原型三级方案 L193-199）——
   基座取壳底 bg（顶层行静息衬底）、pod 内取 panel（容器底）、hover/active 随行底覆盖，
   浮层显现时与所在行无缝融合（点 p2 零静息占位配套）。 */
.session-card {
  position: relative;
  display: flex;
  align-items: center;
  gap: 7px;
  min-height: 30px;
  padding: 2px 8px;
  border-radius: 8px;
  border: 1px solid transparent;
  background: transparent;
  box-shadow: none;
  color: var(--color-text);
  cursor: pointer;
  font-size: 0.8125rem;
  transition: background var(--duration-fast) var(--ease-out), color var(--duration-fast) var(--ease-out);
  --row-bg: var(--color-bg);
}

/* pod 内会话行静息衬底跟随容器底（壳底 bg / pod 底 panel，对齐效果图 .sidebar__pod .session-card）。 */
.sidebar__pod .session-card {
  --row-bg: var(--color-panel);
}

.session-card:hover {
  background: var(--color-panel-soft);
  --row-bg: var(--color-panel-soft);
}

/* S3（R1 round-2 审查）：行容器（role=button + tabindex=0）键盘聚焦可见性——与折叠头钮
   （.sidebar__group--collapsible:focus-visible）同一 focus-visible 语言（accent 55% 混色
   2px + 1px offset），鼠标点击不触发（仅键盘焦点呈现）。 */
.session-card:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--color-accent) 55%, transparent);
  outline-offset: 1px;
}

/* 活动行：accent 11% × panel-soft 柔蓝混底（效果图 pod-row.active 同配方）+ accent-strong 加粗标题。
   --row-bg 同步混色（浮层遮罩在活动行上无缝融合）。 */
.session-card.active {
  background: color-mix(in srgb, var(--color-accent) 11%, var(--color-panel-soft));
  --row-bg: color-mix(in srgb, var(--color-accent) 11%, var(--color-panel-soft));
}

.session-card.active .session-card__name {
  color: var(--color-accent-strong);
  font-weight: 600;
}

.session-card__name {
  flex: 1;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  font-weight: 500;
}

.session-card__status {
  /* 状态点（2026-11-23 B1，变体 A）：7px 圆点，位置不变。running / retrying = 呼吸点 + 柔和光环；
     completed / network_interrupted = 实心点；idle = 不渲染（P1 方案 C 起模板 v-if 门控整节点
     卸载、无 7px 槽位；--idle 修饰类关停规则降级为门控外泄兜底）。 */
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--session-status-color, var(--color-border));
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--session-status-color, var(--color-warn)) 18%, transparent);
  animation: session-status-pulse 1.2s ease-in-out infinite;
}

/* 状态点四态着色（颜色经 --session-status-color 继承，圆点底/pulse 光环共用变量）：
   running = 黄呼吸；retrying = 红呼吸（同一条 pulse keyframes）；completed = 静态绿；
   network_interrupted = 静态红；idle 整节点不渲染（P1 方案 C 起 v-if 门控，无 7px 槽位）。
   completed/network_interrupted 两静态态经状态点修饰类显式关停；模板动态修饰类插值仍含
   idle 形态（T3-H13 契约钉保留插值与 .session-card__status--idle 兜底关停规则——常态下
   v-if 先行卸载不命中，仅门控外泄时防运行态样式泄漏到静态态）。
   颜色不只依赖颜色本身——状态点带 role="img" + aria-label/title 供辅助技术读取
  （reduced-motion 下呼吸会停，文案不可省）。 */
.session-card--running {
  --session-status-color: var(--color-warn);
}
.session-card--retrying,
.session-card--network-interrupted {
  --session-status-color: var(--color-danger);
}
.session-card--completed {
  --session-status-color: var(--color-success);
}
.session-card__status--completed,
.session-card__status--network_interrupted {
  box-shadow: none;
  animation: none;
}
/* idle 兜底关停（评审 P2-A 规则保留；P1 方案 C 起 idle 由模板 v-if 门控整节点不渲染——常态
   不命中）：仅当门控外泄（v-if 被误改/他处复用）时兜底——无呼吸动画、无光环、transparent
   防继承底色，防运行态样式泄漏到静态态。T3-H13 契约钉保留本规则。 */
.session-card__status--idle {
  background: transparent;
  box-shadow: none;
  animation: none;
}

@keyframes session-status-pulse {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.55;
  }
}

/* F4：reduced-motion 块必须位于状态点基础动画声明与 keyframes 之后——媒体查询与基础规则
   同特异性时后声明的规则胜出，放前面会让 pulse 动画覆盖 animation: none，降级失效。
   P1 扩：折叠箭头平滑旋转一并降级（transition: none 即时切换到位）。 */
@media (prefers-reduced-motion: reduce) {
  .session-card {
    animation: none;
  }
  .session-card__status {
    animation: none;
  }
  .sidebar__group__chev {
    transition: none;
  }
}

/* 置顶标识：标题左侧 12px accent 填充 pin 图标（常驻，非 hover 显隐——置顶态一眼可辨）。 */
.session-card__pin-mark {
  flex: none;
  width: 12px;
  height: 12px;
  fill: var(--color-accent);
}

/* hb10-PERM-05：后台 pending 弹窗 badge（⏳ 字面量为契约钉死，勿改图标）。 */
.session-card__pending {
  flex: none;
  font-size: 0.6875rem;
  line-height: 1;
  padding: 2px 4px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--color-warn) 16%, transparent);
}

/* 右侧操作浮层（点 p2 零静息占位）：脱离文档流 absolute 右锚覆盖（静息不占标题行宽，长标题
   延展至行尾不提前截断）；静息 opacity:0 + pointer-events:none 不可见不可交互。显现时以
   --row-bg（随基座 bg / pod panel / hover panel-soft / active accent 混色四态跟随当前行衬底）
   自左 transparent 渐变实色遮罩，图标不与标题文字重叠穿帮。显隐仅切 opacity/pointer-events
   （零 display 切换 → 标题 left 与行宽零抖动）；批量模式整组 v-if 隐藏（模板层，中断钮批量
   不可达防误杀）。对齐效果图 .session-card__ops 原型（L208-216）。 */
.session-card__ops {
  position: absolute;
  right: 4px;
  top: 50%;
  transform: translateY(-50%);
  display: flex;
  align-items: center;
  gap: 2px;
  padding-left: 20px;
  padding-right: 2px;
  height: calc(100% - 2px);
  border-radius: 0 7px 7px 0;
  background: linear-gradient(90deg, transparent 0%, var(--row-bg) 26%, var(--row-bg) 100%);
  opacity: 0;
  pointer-events: none;
  transition: opacity var(--duration-fast) var(--ease-out);
}

.session-card:hover .session-card__ops,
.session-card:focus-within .session-card__ops,
.session-card__ops--holding {
  opacity: 1;
  pointer-events: auto;
}

.session-card__ops button {
  position: relative;
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-muted);
  cursor: pointer;
  overflow: hidden;
  transition: background var(--duration-fast) var(--ease-out), color var(--duration-fast) var(--ease-out);
}

.session-card__ops button:hover {
  background: color-mix(in srgb, var(--color-text) 8%, var(--color-panel-soft));
  color: var(--color-text);
}

.session-card__ops button:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 1px;
}

/* 已置顶态浮层置顶钮 accent 着色（效果图 .session-card__ops button.pinned 同语义；
   类数 2 特异度压过 button 基础 muted 色，hover 反馈仍由 button:hover 接管）。 */
.session-card__ops .session-card__pinbtn--pinned {
  color: var(--color-accent);
}

.session-card__ops svg {
  width: 13px;
  height: 13px;
  fill: currentColor;
}

/* 中断钮：hover 红（危险语义）；内层进度填充 span 长按可视（width 0→100%）。 */
.session-card__interrupt:hover {
  color: var(--color-danger);
}

.session-card__interrupt--holding {
  color: var(--color-danger);
}

.session-card__interrupt-fill {
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  background: color-mix(in srgb, var(--color-danger) 30%, transparent);
  pointer-events: none;
}

/* 批量删除：复选框 + 选中态高亮（accent 虚线描边，区别于活动卡混色）。 */
.session-card__check {
  flex: none;
  width: 16px;
  height: 16px;
  accent-color: var(--color-accent);
  cursor: pointer;
}

.session-card--selected {
  outline: 1.5px dashed color-mix(in srgb, var(--color-accent) 55%, transparent);
  outline-offset: -3px;
}

.session-card--selected:hover {
  background: color-mix(in srgb, var(--color-accent) 12%, var(--color-panel));
}

.sidebar__empty {
  color: var(--color-text-muted);
  font-size: 0.8125rem;
  padding: 12px;
  text-align: center;
}

/* 批量操作条：多选模式下置底（footer 之上），全选 + 删除所选。 */
.sidebar__batchbar {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 8px;
  padding: 8px 10px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-panel-soft);
}

.sidebar__batchbar__all {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 0.75rem;
  color: var(--color-text-muted);
  cursor: pointer;
}

.sidebar__batchbar__all input {
  width: 14px;
  height: 14px;
  accent-color: var(--color-accent);
  cursor: pointer;
}

.sidebar__batchbar__delete {
  margin-left: auto;
  border: 1px solid var(--color-danger);
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-danger);
  padding: 5px 12px;
  font-size: 0.75rem;
  font-weight: 600;
  cursor: pointer;
}

.sidebar__batchbar__delete:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

/* 页脚：分隔线 + 配置入口（图标+文字）；新会话已上移，无引擎 LED（renderer 无数据源，见计划 §6）。 */
.sidebar__footer {
  display: flex;
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--color-border);
}

.settings-link {
  display: flex;
  align-items: center;
  gap: 7px;
  height: 30px;
  padding: 0 8px;
  border-radius: var(--radius-sm);
  color: var(--color-text);
  font-size: 0.78125rem;
  text-decoration: none;
  transition: background var(--duration-fast) var(--ease-out);
}

.settings-link:hover {
  background: var(--color-panel-soft);
}

.settings-link svg {
  width: 14px;
  height: 14px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.7;
}

/* ── UI13-P4 左侧栏可折叠 ──
   折叠窄轨 48px：本类与 .sidebar 基础规则同特异性（单类），后声明胜出——固定宽覆盖
   width/min-width: var(--sidebar-width)，AppLayout 的 --sidebar-width 记忆宽不动，展开即恢复。
   契约 #4：折叠/展开瞬时切换，无 transition（对齐右栏 rail 折叠决策；T4-E 钉）。 */
.sidebar--collapsed {
  width: 48px;
  min-width: 48px;
  padding: 14px 8px 12px;
  align-items: center;
}

/* 窄轨：纵向图标列（方标 / 新建 / 弹性占位 / 底部展开钮）。 */
.sidebar__rail {
  display: flex;
  flex: 1;
  flex-direction: column;
  align-items: center;
  width: 100%;
  gap: 10px;
}

.sidebar__rail__mark {
  display: grid;
  width: 24px;
  height: 24px;
  padding: 0;
  place-items: center;
  border: 0;
  border-radius: 6px;
  background: var(--color-accent);
  color: var(--color-on-accent);
  font-size: 0.625rem;
  font-weight: 800;
  letter-spacing: 0.02em;
  cursor: pointer;
}

.sidebar__rail__new {
  display: grid;
  width: 26px;
  height: 26px;
  padding: 0;
  place-items: center;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-muted);
  cursor: pointer;
}

.sidebar__rail__new:hover {
  background: var(--color-panel-soft);
  color: var(--color-text);
}

/* D1（八问题批次）：:focus-visible 两轨统一（与 TaskQueuePanel .rail__btn 同值）。 */
.sidebar__rail__new:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--color-accent) 55%, transparent);
  outline-offset: 1px;
}

.sidebar__rail__new svg {
  width: 14px;
  height: 14px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
}

.sidebar__rail__spacer {
  flex: 1;
}

.sidebar__rail__expand {
  display: grid;
  width: 26px;
  height: 26px;
  padding: 0;
  place-items: center;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-muted);
  cursor: pointer;
}

.sidebar__rail__expand:hover {
  background: var(--color-panel-soft);
  color: var(--color-text);
}

.sidebar__rail__expand:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--color-accent) 55%, transparent);
  outline-offset: 1px;
}

.sidebar__rail__expand svg {
  width: 14px;
  height: 14px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.6;
  stroke-linecap: round;
  stroke-linejoin: round;
}

/* 底缘折叠钮（展开态页脚尾，右端并排）：« 双箭头指左 = 向左收起侧栏。 */
.sidebar__collapse {
  display: grid;
  width: 26px;
  height: 26px;
  margin-left: auto;
  padding: 0;
  place-items: center;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-muted);
  cursor: pointer;
}

.sidebar__collapse:hover {
  background: var(--color-panel-soft);
  color: var(--color-text);
}

.sidebar__collapse:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--color-accent) 55%, transparent);
  outline-offset: 1px;
}

.sidebar__collapse svg {
  width: 14px;
  height: 14px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.6;
  stroke-linecap: round;
  stroke-linejoin: round;
}

/* ── P4（ui-v2 round-001）：设置态 ZCode 分组导航 ──
   1:1 对齐原型 option-a-zcode-native-v2.html 设置态左侧栏（settings-nav-back / nav-scroll /
   nav-group / nav-item / footer cli-pill），色值全走语义 token；设置态去右边框（主区
   workspace-main--config 起内嵌舞台，分隔线由舞台边框承担）。 */
.sidebar--settings {
  border-right: none;
}

/* 顶部「← 返回会话」（原型 settings-nav-back：36px 高 / 10px 圆角 / muted→text 悬停）。 */
.snav-back {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  height: 36px;
  padding: 0 10px;
  border: 0;
  border-radius: 10px;
  background: transparent;
  color: var(--color-text-muted);
  font-size: 0.84375rem;
  font-weight: 550;
  cursor: pointer;
  margin-bottom: 14px;
}

.snav-back:hover {
  background: color-mix(in srgb, var(--color-text) 6%, transparent);
  color: var(--color-text);
}

.snav-back:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--color-accent) 55%, transparent);
  outline-offset: 1px;
}

.snav-back svg {
  width: 16px;
  height: 16px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.9;
  stroke-linecap: round;
  stroke-linejoin: round;
}

/* 导航滚动区（原型 settings-nav-scroll：独立滚动 + 18px 组距；短窗下底栏 CLI 胶囊恒可见）。 */
.snav__scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 18px;
  padding-bottom: 10px;
}

.snav__group {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.snav__group-label {
  padding: 0 10px 4px;
  font-size: 0.71875rem;
  font-weight: 550;
  color: var(--color-text-muted);
}

.snav__item {
  position: relative;
  display: flex;
  align-items: center;
  gap: 9px;
  width: 100%;
  height: 34px;
  padding: 0 10px;
  border: 0;
  border-radius: 10px;
  background: transparent;
  color: var(--color-text-muted);
  font-size: 0.84375rem;
  font-weight: 500;
  cursor: pointer;
  text-align: left;
  transition: background var(--duration-fast), color var(--duration-fast);
}

.snav__item svg {
  width: 15px;
  height: 15px;
  flex: none;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.snav__item:hover {
  background: color-mix(in srgb, var(--color-text) 5.5%, transparent);
  color: var(--color-text);
}

.snav__item:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--color-accent) 55%, transparent);
  outline-offset: 1px;
}

/* 活动态（原型 .active：panel-soft 底 + text 色 + 600 字重 + 微浮起；图标 accent 着色）。 */
.snav__item--active {
  background: var(--color-panel-soft);
  color: var(--color-text);
  font-weight: 600;
  box-shadow: var(--elevation-1);
}

.snav__item--active svg {
  color: var(--color-accent);
}

/* 计数徽标（原型 nav-item__badge：右缘 tabular 数字 muted）。 */
.snav__badge {
  margin-left: auto;
  font-size: 0.6875rem;
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
}

/* 状态绿点（原型 nav-item__dot：6px 实心 success）；about 更新点 accent 变体。 */
.snav__dot {
  margin-left: auto;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--color-success);
  flex: none;
}

.snav__dot--update {
  background: var(--color-accent);
}

/* MCP 待扫提示点（E1-5g 消费面迁移位：非活跃且 stale 时右上角 warn 点）。 */
.snav__item--stale::after {
  content: '';
  position: absolute;
  top: 7px;
  right: 8px;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--color-warn);
}

/* 底部 CLI 状态胶囊（原型 settings-nav-footer + cli-pill：顶部 hairline + 通栏胶囊）。 */
.snav__foot {
  margin-top: auto;
  padding-top: 10px;
  border-top: 1px solid var(--color-border);
}

.cli-pill {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  padding: 7px 10px;
  border: 1px solid var(--color-border);
  border-radius: 10px;
  background: var(--color-panel);
  color: var(--color-text-muted);
  font-size: 0.71875rem;
  cursor: pointer;
  text-align: left;
}

.cli-pill:hover {
  background: var(--color-panel-soft);
  border-color: var(--color-border-strong);
  color: var(--color-text);
}

.cli-pill:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--color-accent) 55%, transparent);
  outline-offset: 1px;
}

/* CLI 状态点：检测成功=success 绿；未检测到/检测中=warn 黄。 */
.cli-pill__dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--color-success);
  flex: none;
}

.cli-pill__dot--warn {
  background: var(--color-warn);
}

.cli-pill__text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
