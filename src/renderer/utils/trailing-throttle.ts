// trailing-throttle.ts
// 周期性 trailing throttle 调度器（2026-11-27 P3，01 §3.2.1）。彻底替代「重置式防抖」：
// 防抖在高频连续触发（LLM 流式每 50ms 吐 token、持续 10s+）下被无限重置而饿死——整个流式
// 期间追译一次都不触发。本调度器保证固定周期准时触发：schedule() 在已有挂起定时器时
// **绝不 clearTimeout**，仅置 trailing 脏位（hasPending）；定时器到点触发 fn（携带最新状态）
// 后，下一个 schedule() 重新排程下一周期；流停止后最多 intervalMs 内尾拍补齐最后一帧。
//
// 消费方：ChatPage.vue 流式跟随翻译（streamFollowThrottle / thinkingFollowThrottle，1300ms）。
// 纯 TS 模块零 Vue/Node 依赖（setTimeout 为全局），tsx 直跑可单测。
//
// 效果验证（01 §3.2.1）：每 50ms 一个 token 持续 10s、intervalMs=1300 → 第 0ms 挂起 1300ms
// 定时器；50..1250ms 后续 schedule() 不重置定时器只维持脏位；第 1300ms 准时触发 fn；第
// 1350ms 重新挂起下一周期……流停止后最多 1300ms 尾拍补齐（已译段命中主进程段缓存零重复计费）。

export interface TrailingThrottleHandle {
  /** 通知数据有新更新：若尚无待触发定时器则按 intervalMs 排程；已有定时器时绝不 clearTimeout，仅标记 trailing 脏位。 */
  schedule(): void;
  /** 立即取消挂起定时器与脏位（切换会话、停止翻译或卸载时调用）。 */
  cancel(): void;
  /** 测试与调试可观测：当前是否有挂起定时器。 */
  isPending(): boolean;
}

/**
 * 创建周期性 trailing throttle 句柄。状态机（逐字实现 01 §3.2.1）：
 * - schedule()：先置 hasPending=true；timer!==null 时直接返回（绝不 clearTimeout！）；否则
 *   排程 setTimeout——回调内**先复位 timer/hasPending 再调 fn**（fn 同步抛错也不腐化状态机，
 *   下一拍照常排程）。
 * - cancel()：清挂起定时器与脏位（再次 schedule 从干净状态重新排程，脏位不残留双拍）。
 */
export function createTrailingThrottle(fn: () => void, intervalMs: number): TrailingThrottleHandle {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let hasPending = false;
  return {
    schedule(): void {
      hasPending = true;
      if (timer !== null) return; // 绝不 clearTimeout——周期不被高频触发重置（防抖饿死根因）
      timer = setTimeout(() => {
        timer = null;
        if (!hasPending) return;
        hasPending = false;
        fn();
      }, intervalMs);
    },
    cancel(): void {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      hasPending = false;
    },
    isPending(): boolean {
      return timer !== null;
    },
  };
}
