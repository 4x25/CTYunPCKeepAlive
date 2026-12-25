import { logger } from "./logger.ts";

interface SchedulerOptions {
  timers: Pick<Window, "setTimeout" | "clearTimeout" | "setInterval" | "clearInterval">;
  page: Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener">;
  now?: () => number;
  onChange: (state: { percent: number; running: boolean }) => void;
  onSchedule?: (nextAt: number | undefined) => void;
  onEnd: () => void | Promise<void>;
}

/** 每轮按单调时钟计时，页面可见时才刷新进度。 */
export function createKeepaliveScheduler({
  timers, page, now = () => performance.now(), onChange, onSchedule, onEnd,
}: SchedulerOptions) {
  let intervalMinutes: number | undefined;
  let running = false;
  let cancelCountdown: (() => void) | undefined;

  function beginCycle() {
    if (running || intervalMinutes === undefined) return;
    const intervalMs = intervalMinutes * 60_000;
    const startedAt = now();
    const deadline = startedAt + intervalMs;
    const nextAt = Date.now() + intervalMs;
    const schedule = { intervalMinutes, expectedAt: new Date(nextAt).toISOString() };
    let wakeTimer: number;
    let progressTimer: number | undefined;
    let cancelled = false;

    function stopProgress() {
      if (progressTimer !== undefined) timers.clearInterval(progressTimer);
      progressTimer = undefined;
    }

    function showProgress() {
      if (cancelled || page.visibilityState !== "visible") return;
      const percent = Math.min(100, Math.floor((now() - startedAt) * 100 / intervalMs));
      onChange({ percent, running: false });
    }

    function cancel() {
      cancelled = true;
      timers.clearTimeout(wakeTimer);
      stopProgress();
      page.removeEventListener("visibilitychange", onVisibilityChange);
      cancelCountdown = undefined;
    }

    function wake() {
      void checkDeadline("timer");
    }

    async function checkDeadline(trigger: "timer" | "visibilitychange") {
      if (cancelled) return;
      const lateness = now() - deadline;
      if (lateness < 0) {
        if (trigger === "timer") wakeTimer = timers.setTimeout(wake, Math.ceil(-lateness));
        return;
      }

      // 在首次 await 前撤销本轮的两个入口，避免切回前台和定时器同时触发。
      cancel();
      running = true;
      onChange({ percent: 100, running: true });
      const delayMs = Math.round(lateness);
      logger[delayMs > 30_000 ? "warn" : "info"]("scheduler", "schedule.triggered", "已触发自动保活", {
        ...schedule, triggeredAt: new Date().toISOString(), delayMs, visibilityState: page.visibilityState, trigger,
      });
      try {
        await onEnd();
      } catch (error) {
        logger.error("scheduler", "batch.failed", "自动保活调度异常", { error });
      } finally {
        running = false;
        beginCycle();
      }
    }

    function updateProgressTimer() {
      stopProgress();
      if (page.visibilityState === "visible") progressTimer = timers.setInterval(showProgress, intervalMs / 100);
    }

    function onVisibilityChange() {
      updateProgressTimer();
      if (page.visibilityState === "visible") {
        void checkDeadline("visibilitychange");
        showProgress();
      }
    }

    cancelCountdown = cancel;
    wakeTimer = timers.setTimeout(wake, intervalMs);
    page.addEventListener("visibilitychange", onVisibilityChange);
    onChange({ percent: 0, running: false });
    onSchedule?.(nextAt);
    updateProgressTimer();
    logger.info("scheduler", "schedule.ready", "已安排下一轮自动保活", schedule);
  }

  function start(minutes: number) {
    cancelCountdown?.();
    intervalMinutes = Number.isFinite(minutes) && minutes > 0 ? minutes : undefined;
    if (intervalMinutes === undefined) onSchedule?.(undefined);
    beginCycle();
  }

  function stop() {
    intervalMinutes = undefined;
    cancelCountdown?.();
  }

  return { start, stop };
}
