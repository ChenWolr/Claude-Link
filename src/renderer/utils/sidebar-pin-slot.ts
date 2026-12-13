// sidebar-pin-slot.ts
// U8（2026-11-30 UI polish 八项，裁决 D5）：侧栏会话卡「标题左侧单一 16px leading 槽」5 态决策表。
// 纯逻辑模块，不依赖 Vue、Pinia、Electron——Node 侧 100% 可直测（tdd-ui-polish-u8-single-pin-slot-verify.ts
// A 组全枚举 80 组合），AppSidebar.vue 用同一状态机驱动模板 v-if 与语义类（--urgent 等）。
// CSS 显隐契约（A7 2026-12-05 同步）：零延迟互斥显隐走 :hover + :focus-visible +
// :has(.session-card__pinbtn:focus-visible) 三路（键盘 Tab 聚焦可达；鼠标点击残留焦点不显形），
// 左槽规则零 :focus-within（AppSidebar.vue 为该契约唯一事实源，本文件只描述不承载）。
//
// 对齐 ZCode TaskListItem（packages/ui/src/TaskListItem.tsx L516-624）：状态圆点与唯一置顶按钮
// 复用同一 leading 槽、互斥显示；右侧操作区绝无第二个图钉（双置顶图标结构级根绝）。
//
// 优先级规则（自上而下首条命中即返回）：
//   1. batchMode            → checkbox（批量删除模式复选框接管整槽，置顶钮消失）；
//   2. isTransient          → idle 为 empty（暂态空闲不占位），否则 status-dot（暂态永不置顶）；
//   3. !isPinned            → hover/focus 为 pin-button-idle，否则 idle 为 empty、非 idle 为 status-dot；
//   4. isPinned 非紧急      → pin-button-pinned（idle/completed 恒常显唯一高亮钮）；
//   5. isPinned 紧急        → hover/focus 为 pin-button-pinned，静息优先 status-dot
//                             （running/retrying/network_interrupted 告警不被图钉遮挡）。

import type { SessionDisplayStatus } from '../../shared/session-display-status';

/** 紧急运行态：图钉必须给状态圆点让位的三态（白名单，防漏 retrying/network_interrupted）。 */
export function isUrgentSessionStatus(status: SessionDisplayStatus): boolean {
  return status === 'running' || status === 'retrying' || status === 'network_interrupted';
}

/** 左侧 leading 槽 5 态：复选框 / 空槽 / 状态圆点 / 置顶钮（未置顶） / 置顶钮（已置顶高亮）。 */
export type SidebarLeadSlotKind =
  | 'checkbox'
  | 'empty'
  | 'status-dot'
  | 'pin-button-idle'
  | 'pin-button-pinned';

export interface SidebarLeadSlotInput {
  batchMode: boolean;
  isTransient: boolean;
  isPinned: boolean;
  status: SessionDisplayStatus;
  isHoveredOrFocused: boolean;
}

export function resolveSidebarLeadSlot(input: SidebarLeadSlotInput): SidebarLeadSlotKind {
  if (input.batchMode) return 'checkbox';
  if (input.isTransient) return input.status === 'idle' ? 'empty' : 'status-dot';
  if (!input.isPinned) {
    if (input.isHoveredOrFocused) return 'pin-button-idle';
    return input.status === 'idle' ? 'empty' : 'status-dot';
  }
  if (!isUrgentSessionStatus(input.status)) return 'pin-button-pinned';
  return input.isHoveredOrFocused ? 'pin-button-pinned' : 'status-dot';
}
