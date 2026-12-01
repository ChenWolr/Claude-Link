// sidebar-project-pagination.ts
// 点 U5（2026-11-30 ui-polish-8items）「项目视图同项目默认最多展示 5 条，点击『更多』按 5 条递增加载」
// 的纯切片/分页上限计算层（零 DOM/Electron 依赖，与 sidebar-group-collapse.ts / group-sessions.ts 同构，
// 抽纯函数供 Node 侧行为直测——项目无 jest/vitest，靠 tdd-*-verify.ts）。
// 行为契约（docs/plans/2026-11-30-ui-polish-8items/00-behavior-spec.md §U5）：
//   - 非置顶项目分组默认最多展示 PROJECT_PAGE_SIZE=5 条；
//   - 每点一次「更多」可见上限 +5，封顶为该组总会话数；不同项目按 group.key 分桶互不影响；
//   - 置顶分组（__pinned__）与「全部」视图日期分组（groupByProject=false）永不截断；
//   - 搜索态（searchQuery.trim() 非空）临时全量展示，不改写分页上限——清空后原上限自然恢复；
//   - collectVisibleSessionIds 投影「当前屏幕真正可见会话 id」：批量删除全选/已选集合唯一同源，
//     被「更多」隐藏或折叠的行绝不进入 selectedIds（数据安全红线，见 AppSidebar.vue visibleIds）。
//   - 分页上限属纯本地视图展开态（同折叠/搜索缓冲），存组件内存 ref，零持久化 API（不落盘）。

/** 默认每项目可见条数 = 递增步长（5 → 10 → 15 → ...，封顶总数）。 */
export const PROJECT_PAGE_SIZE = 5;

/**
 * 计算某分组在当前视图与搜索态下最多展示的会话条数（纯计算，零副作用）：
 * - 非项目视图（groupByProject=false）：不截断；
 * - 置顶分组（groupKey === '__pinned__'）：不截断；
 * - 搜索态（searchQuery.trim() 非空）：临时全量展示命中会话，不改写 limitsByGroup；
 * - 普通项目分组：读 limitsByGroup[groupKey]（缺省或非正有限数回退 PROJECT_PAGE_SIZE=5），
 *   以 safeTotal 封顶。
 */
export function resolveProjectVisibleLimit(
  groupKey: string,
  groupByProject: boolean,
  limitsByGroup: Readonly<Record<string, number>>,
  searchQuery: string,
  totalCount: number,
): number {
  const safeTotal = Math.max(0, Math.floor(Number.isFinite(totalCount) ? totalCount : 0));
  if (!groupByProject) return safeTotal;
  if (groupKey === '__pinned__') return safeTotal;
  if (searchQuery.trim().length > 0) return safeTotal;
  const raw = limitsByGroup[groupKey];
  const limit = typeof raw === 'number' && Number.isFinite(raw) && raw > 0
    ? Math.floor(raw)
    : PROJECT_PAGE_SIZE;
  return Math.min(limit, safeTotal);
}

/**
 * 按当前上限切片某分组的会话列表：返回「可见行 + 剩余数」。
 * remaining 封底 0（总数骤缩至已展开上限以下时不得出现负剩余）。
 */
export function sliceProjectGroupSessions<T>(
  sessions: readonly T[],
  groupKey: string,
  groupByProject: boolean,
  limitsByGroup: Readonly<Record<string, number>>,
  searchQuery: string,
): { visible: T[]; remaining: number } {
  const limit = resolveProjectVisibleLimit(
    groupKey,
    groupByProject,
    limitsByGroup,
    searchQuery,
    sessions.length,
  );
  const visible = limit >= sessions.length ? [...sessions] : sessions.slice(0, limit);
  return { visible, remaining: Math.max(0, sessions.length - visible.length) };
}

/** 不可变递增指定项目的可见上限（+PROJECT_PAGE_SIZE，以 totalCount 封顶），不影响其他项目。 */
export function expandProjectGroupLimit(
  currentLimits: Readonly<Record<string, number>>,
  groupKey: string,
  totalCount: number,
): Record<string, number> {
  const safeTotal = Math.max(0, Math.floor(Number.isFinite(totalCount) ? totalCount : 0));
  const raw = currentLimits[groupKey];
  const base = typeof raw === 'number' && Number.isFinite(raw) && raw > 0
    ? Math.floor(raw)
    : PROJECT_PAGE_SIZE;
  return { ...currentLimits, [groupKey]: Math.min(base + PROJECT_PAGE_SIZE, safeTotal) };
}

/**
 * 投影「当前屏幕真正可见的会话 id 列表」：折叠组整组剔除；项目视图下各非置顶组再按
 * 「更多」分页上限切片。批量删除的全选/已选集合唯一同源（AppSidebar.vue visibleIds）——
 * 被隐藏的会话绝不进入 selectedIds，不会被静默选中或删除；点击「更多」展开后新增
 * 可见行立即可勾选并参与全选。
 */
export function collectVisibleSessionIds<T extends { id: string }>(
  groups: ReadonlyArray<{ key: string; sessions: readonly T[] }>,
  isCollapsed: (groupKey: string) => boolean,
  groupByProject: boolean,
  limitsByGroup: Readonly<Record<string, number>>,
  searchQuery: string,
): string[] {
  return groups.flatMap((g) =>
    isCollapsed(g.key)
      ? []
      : sliceProjectGroupSessions(g.sessions, g.key, groupByProject, limitsByGroup, searchQuery)
        .visible.map((s) => s.id),
  );
}
