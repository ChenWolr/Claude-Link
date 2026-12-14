// queue-status-strip.ts
// U4（2026-11-30 UI polish 八项，裁决 D4）：队列状态轻量指示条文案派生纯函数单源。
// 背景：开启队列模式后普通直发也由主进程 beginUserTurn 把 queueState.status 置为 'running'，
// ChatPage 原据此渲染冗余执行中横条——与内卡顶部 TurnTimer 重复且误导，U4 移除
//（旧「执行中」文案整体下线，本模块与调用方源码均不得再出现该字面量，负断言钉死）。
// 派生规则（优先级自上而下）：
//   1. queueRecovering（刷新恢复门未过）→「队列状态恢复中…」（最高优先，与 ChatPage 接线中
//      queueRecovering computed 的 queueEnabled 前提呼应）；
//   2. !queueEnabled / !sessionMatches → null（队列关闭或非本会话状态一律不渲染，跨会话守卫）；
//   3. countdown →「队列倒计时 Xs · 队列 N 条」+ 进度百分比（percent 按
//      intervalSeconds/countdownRemaining clamp 0~100；intervalSeconds 缺省/0/负值/NaN 一律 clamp 回落 1 防除零与负 total 抬分；
//      countdownRemaining 缺省或非有限数（NaN）一律兜底 0，percent/文案不出 NaN 读数）；
//   4. running → 显式早退 null（U4 核心：移除冗余「队列任务执行中」条，且防止穿透到下方
//      paused/halt 分支——运行态恒不渲染横条，TurnTimer 与右栏任务面板承载运行态展示）；
//   5. standbyReason halt_failed/halt_interrupted → 熔断双因文案（warn:true，附 N 条已暂停）；
//   6. pausedTasks > 0 →「N 条任务已暂停」（warn:true）；
//   7. 其余（空闲 standby）→ null（右栏面板已覆盖常规待命态）。
// 纯函数零副作用：不 import 主进程/引擎/store，输入输出均为纯数据（Node 侧可直测）。

export type QueueStripLine =
  | { kind: 'recovering'; text: string; warn: boolean }
  | { kind: 'countdown'; text: string; warn: boolean; percent: number }
  | { kind: 'halt'; text: string; warn: boolean }
  | { kind: 'paused'; text: string; warn: boolean };

export interface QueueStatusStripInput {
  queueEnabled: boolean;
  queueRecovering: boolean;
  sessionMatches: boolean;
  status: 'standby' | 'countdown' | 'running';
  standbyReason?: string | null;
  countdownRemaining?: number;
  intervalSeconds?: number | null;
  totalTasks: number;
  pausedTasks: number;
}

export function deriveQueueStatusStrip(input: QueueStatusStripInput): QueueStripLine | null {
  if (input.queueRecovering) return { kind: 'recovering', text: '队列状态恢复中…', warn: false };
  if (!input.queueEnabled) return null;
  if (!input.sessionMatches) return null;
  if (input.status === 'countdown') {
    const total = Math.max(1, typeof input.intervalSeconds === 'number' && Number.isFinite(input.intervalSeconds) ? input.intervalSeconds : 1); // R4-P1（2026-12-01）：typeof+Number.isFinite 收窄 NaN/null/undefined→1（Number.isFinite 无 TS 谓词，typeof 补窄化；钦定单守卫形态实测 TS2345 不过 strict），Math.max 拦非正；覆盖 R2-M1/R3-M2/R4-P1 三代防御目标
    // R3-H1（2026-12-01，round-002 R2-M4）：NaN ?? 0 不兜底（NaN 非 nullish），percent/文案会透出
    //   NaN 读数——typeof 收窄 + Number.isFinite 复判，非有限数（NaN/undefined/null）一律兜底 0。
    const remaining =
      typeof input.countdownRemaining === 'number' && Number.isFinite(input.countdownRemaining)
        ? input.countdownRemaining
        : 0;
    return {
      kind: 'countdown',
      // 文案「队列 N 条」消歧（M-C）：totalTasks 含 paused 任务，原「N 条待执行」与暂停态并存时读作歧义。
      text: `队列倒计时 ${remaining}s · 队列 ${input.totalTasks} 条`,
      warn: false,
      percent: Math.max(0, Math.min(100, ((total - remaining) / total) * 100)),
    };
  }
  // U4：running 态显式早退 null（移除冗余「队列任务执行中」条，且防止穿透到下方 paused/halt 分支）。
  if (input.status === 'running') return null;
  if (input.standbyReason === 'halt_failed') {
    return { kind: 'halt', text: `队列已熔断（回合失败）${input.pausedTasks ? ` · ${input.pausedTasks} 条已暂停` : ''}`, warn: true };
  }
  if (input.standbyReason === 'halt_interrupted') {
    return { kind: 'halt', text: `队列已熔断（已中断）${input.pausedTasks ? ` · ${input.pausedTasks} 条已暂停` : ''}`, warn: true };
  }
  if (input.pausedTasks > 0) return { kind: 'paused', text: `${input.pausedTasks} 条任务已暂停`, warn: true };
  return null;
}
