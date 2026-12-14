// sidebar-group-collapse.ts
// P1（2026-11-27 方案 C 批次）：左侧栏「按项目分组折叠」纯逻辑模块。
// 零 DOM / Electron 依赖——storage 以 Pick<Storage, ...> 结构化注入，可在 Node（tsx）下直接单测
//（scripts/tdd-sidebar-collapse-lightweight-verify.ts）。组件层（AppSidebar.vue）只做接线：
// 读 = state 初始化，写 = onToggleProjectGroup 持久化，判定 = isProjectGroupCollapsed 纯计算层。
//
// 边界契约（02-测试用例清单 §1）：
// - 隐私模式 / 配额超限 / 损坏 JSON：读写全量 try/catch，读回退空 Set（全展开）、写静默降级为会话内存态；
// - `__pinned__`（跨组置顶区）永不折叠，且与项目路径键命名空间天然隔离（目录键是归一化路径或 '__none__'）；
// - 搜索期间本模块只在计算层返回「展开」，绝不改写 collapsedKeys / localStorage——清空搜索词后
//   原折叠集合自然恢复（搜索临时态与持久化态严格分离，P1-C1）。

export const SIDEBAR_COLLAPSED_PROJECTS_KEY = 'cl.sidebarCollapsedProjects';

/** 折叠态项目头聚合告警状态；null = 组内无任何告警态会话（idle/completed 不告警）。 */
export type SidebarUrgentStatus = 'retrying' | 'network_interrupted' | 'running' | null;

export interface CollapsedGroupSummary {
  /** 当前活跃会话位于该组内（折叠头轻高亮 .sidebar__group--contains-active 的判定源）。 */
  hasActive: boolean;
  /** 组内最高优先级告警态（retrying > network_interrupted > running）；null = 无告警点。 */
  urgentStatus: SidebarUrgentStatus;
  /** 组内待确认远端交互数累加（折叠头 ⏳ 角标）。 */
  pendingCount: number;
}

/** 告警优先级表：下标越小优先级越高（retrying 最高）。 */
const URGENT_PRIORITY: readonly Exclude<SidebarUrgentStatus, null>[] = [
  'retrying',
  'network_interrupted',
  'running',
];

function isUrgent(status: string): status is Exclude<SidebarUrgentStatus, null> {
  return (URGENT_PRIORITY as readonly string[]).includes(status);
}

/** 读取折叠集合：损坏 JSON / 非数组 / 非字符串项 / 存储抛错一律回退空 Set（全展开）。 */
export function readCollapsedProjectKeys(storage: Pick<Storage, 'getItem'> | null | undefined): Set<string> {
  try {
    const raw = storage?.getItem(SIDEBAR_COLLAPSED_PROJECTS_KEY);
    if (typeof raw !== 'string') return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(
      parsed.filter((item): item is string => typeof item === 'string' && item.length > 0),
    );
  } catch {
    return new Set();
  }
}

/** 全量写入折叠集合：隐私模式 / 配额超限静默降级（折叠态退化为本次会话内存态）。 */
export function writeCollapsedProjectKeys(
  storage: Pick<Storage, 'setItem'> | null | undefined,
  keys: Iterable<string>,
): void {
  try {
    storage?.setItem(SIDEBAR_COLLAPSED_PROJECTS_KEY, JSON.stringify(Array.from(keys)));
  } catch {
    // 静默：存储不可用时折叠仅存活于内存，功能不中断。
  }
}

/**
 * 判定某分组当前是否折叠（纯计算层，零副作用）：
 * - 按日期分组（groupByProject=false）恒 false——项目折叠集合不外溢日期桶；
 * - `__pinned__` 跨组置顶区恒 false——置顶会话随时一眼可达；
 * - 搜索期间（searchQuery.trim() 非空）恒 false——命中分组临时全展开；纯空白词 trim 后为空、
 *   按持久化集合判定；本函数绝不改写 collapsedKeys / localStorage；
 * - 其余返回 collapsedKeys.has(groupKey)（陈旧键天然惰性：只按现存分组键查询，不遍历集合反查）。
 */
export function isProjectGroupCollapsed(
  groupKey: string,
  groupByProject: boolean,
  collapsedKeys: ReadonlySet<string>,
  searchQuery: string,
): boolean {
  if (!groupByProject) return false;
  if (groupKey === '__pinned__') return false;
  if (searchQuery.trim().length > 0) return false;
  return collapsedKeys.has(groupKey);
}

/** 不可变切换：返回新 Set，绝不就地修改入参（连点竞态下每次都以最新集合为基）。 */
export function toggleCollapsedProjectKey(current: ReadonlySet<string>, groupKey: string): Set<string> {
  const next = new Set(current);
  if (next.has(groupKey)) next.delete(groupKey);
  else next.add(groupKey);
  return next;
}

/**
 * 折叠态项目头聚合状态：urgentStatus 取组内最高优先级告警态（idle/completed 不产生告警点）；
 * hasActive = activeSessionId != null 且组内含该会话；pendingCount 为组内 getPendingCount 累加
 * （非有限数防御为 0）。零 DOM 依赖，纯同步函数。
 */
export function summarizeGroupStatus<T extends { id: string }>(
  sessions: readonly T[],
  getStatus: (id: string) => string,
  getPendingCount: (id: string) => number,
  activeSessionId: string | null,
): CollapsedGroupSummary {
  let urgentStatus: SidebarUrgentStatus = null;
  let urgentRank = Number.POSITIVE_INFINITY;
  let pendingCount = 0;
  let hasActive = false;
  for (const s of sessions) {
    if (activeSessionId != null && s.id === activeSessionId) hasActive = true;
    const pending = getPendingCount(s.id);
    pendingCount += Number.isFinite(pending) ? pending : 0;
    const status = getStatus(s.id);
    if (!isUrgent(status)) continue;
    const rank = URGENT_PRIORITY.indexOf(status);
    if (rank < urgentRank) {
      urgentRank = rank;
      urgentStatus = status;
    }
  }
  return { hasActive, urgentStatus, pendingCount };
}
