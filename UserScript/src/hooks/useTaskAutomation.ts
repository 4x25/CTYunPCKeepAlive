import { useCallback, useEffect, useRef, useState } from "react";
import { App } from "antd";
import {
  clearInterval as nativeClearInterval,
  clearTimeout as nativeClearTimeout,
  setInterval as nativeSetInterval,
  setTimeout as nativeSetTimeout,
} from "../utils/nativeFunctions";
import { canKeepalive, doMission4, runKeepalive } from "../utils";
import { KEEPALIVE_BUSY_REASON } from "../utils/keepalive-task";
import { createRunId, logger, type TriggerSource } from "../utils/logger";
import { fetchPointTasks } from "../utils/points-api";
import { fetchTokenTasks, receiveTokenTask } from "../utils/token-api";
import { runTokenCheckin, type TokenCheckinOutcome } from "../utils/token-checkin";
import {
  durationChunkMs,
  durationHoldMs,
  pointTaskCanRun,
  pointTaskIsComplete,
  pointTaskKey,
  pointTaskKind,
  pointTaskNeedsAction,
  taskSnapshotNeedsConfirmation,
  tokenTaskIsComplete,
  tokenTaskKey,
  tokenTaskKind,
  tokenTaskNeedsAction,
} from "../utils/task-automation";
import { TOKEN_DAILY_TASK_ID, TOKEN_WEEKLY_TASK_ID } from "../utils/task-summary";
import useSettings from "./useSettings";
import type { IDesktopListItem } from "../types/ctyun";
import type { PointTask, PointsSnapshot, TokenSnapshot } from "../types/dashboard";

const LOGIN_HOLD_MS = 8_000;
/** 任务时长按在线分钟级统计，每分钟复查一次，避免请求过密。 */
const DURATION_POLL_MS = 60_000;
/** 自动任务检查间隔：没有时间窗口，按固定间隔检查未完成任务。 */
const AUTO_TASK_TICK_MS = 10 * 60_000;

interface TaskRunSummary {
  message: string;
  warning?: boolean;
}

export type TaskRunResult = "completed" | "partial" | "failed" | "skipped" | "deferred";

interface TaskRunOptions {
  quiet?: boolean;
  confirmedPoints?: PointsSnapshot;
  confirmedToken?: TokenSnapshot;
}

export interface TaskAutomationControls {
  runningKeys: ReadonlySet<string>;
  isAutoEnabled: (key: string) => boolean;
  setAutoEnabled: (key: string, enabled: boolean) => void;
  isKeepaliveBusy: () => boolean;
  runPointTask: (taskDefId: number, source?: TriggerSource, options?: TaskRunOptions) => Promise<TaskRunResult>;
  runTokenTask: (taskDefId: number, source?: TriggerSource, options?: TaskRunOptions) => Promise<TaskRunResult>;
}

interface Options {
  desktops?: IDesktopListItem[];
  points: PointsSnapshot;
  token: TokenSnapshot;
  keepaliveIntervalMs: number;
  activeTab: string;
  refreshPoints: (options?: { quiet?: boolean }) => Promise<PointsSnapshot | null>;
  refreshToken: (options?: { silent?: boolean; quiet?: boolean }) => Promise<TokenSnapshot | null>;
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : "任务执行失败";
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => nativeSetTimeout(resolve, ms));
}

function isOutcomeWarning(outcome: TokenCheckinOutcome): boolean {
  return outcome.outcome === "claimed" && outcome.message.includes("失败");
}

export default function useTaskAutomation({
  desktops,
  points,
  token,
  keepaliveIntervalMs,
  activeTab,
  refreshPoints,
  refreshToken,
}: Options): TaskAutomationControls {
  const { message, notification } = App.useApp();
  const { autoTasks, setAutoTask } = useSettings();
  const [runningKeys, setRunningKeys] = useState<Set<string>>(() => new Set());
  const runningRef = useRef<Set<string>>(new Set());
  const desktopRef = useRef(desktops);
  const pointsRef = useRef(points);
  const tokenRef = useRef(token);
  const autoTasksRef = useRef(autoTasks);
  const autoRunning = useRef(false);
  const checkinFlight = useRef<Promise<TaskRunResult> | null>(null);
  const sdkTaskBusy = useRef(false);
  const activeControllers = useRef<Set<AbortController>>(new Set());
  const delayedPointRefreshTimers = useRef<Set<number>>(new Set());
  const activeTabRef = useRef(activeTab);
  const alive = useRef(true);
  const runPointTaskRef = useRef<(taskDefId: number, source?: TriggerSource, options?: TaskRunOptions) => Promise<TaskRunResult>>(
    () => Promise.resolve("skipped"),
  );
  const runTokenTaskRef = useRef<(taskDefId: number, source?: TriggerSource, options?: TaskRunOptions) => Promise<TaskRunResult>>(
    () => Promise.resolve("skipped"),
  );
  const refreshPointsRef = useRef(refreshPoints);
  const refreshTokenRef = useRef(refreshToken);

  desktopRef.current = desktops;
  pointsRef.current = points;
  tokenRef.current = token;
  autoTasksRef.current = autoTasks;
  activeTabRef.current = activeTab;
  refreshPointsRef.current = refreshPoints;
  refreshTokenRef.current = refreshToken;
  const desktopReady = desktops !== undefined;

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      for (const controller of activeControllers.current) controller.abort();
      for (const timer of delayedPointRefreshTimers.current) nativeClearTimeout(timer);
      delayedPointRefreshTimers.current.clear();
    };
  }, []);

  const isAutoEnabled = useCallback(
    (key: string) => autoTasks[key] === true,
    [autoTasks],
  );

  const markRunning = useCallback((key: string, running: boolean) => {
    if (running) runningRef.current.add(key);
    else runningRef.current.delete(key);
    setRunningKeys(new Set(runningRef.current));
  }, []);

  const scheduleDelayedPointRefreshes = useCallback(() => {
    const scheduleRefresh = (delayMs: number, nextDelayMs?: number): void => {
      let timer = 0;
      timer = nativeSetTimeout(() => {
        delayedPointRefreshTimers.current.delete(timer);
        if (!alive.current) return;
        void refreshPointsRef.current({ quiet: true });
        if (nextDelayMs !== undefined) scheduleRefresh(nextDelayMs);
      }, delayMs);
      delayedPointRefreshTimers.current.add(timer);
    };

    scheduleRefresh(3_000, 9_000);
  }, []);

  const runLoginTask = useCallback(async (source: TriggerSource): Promise<TaskRunSummary> => {
    if (!alive.current) throw new Error("页面已关闭，续命已停止");
    const targets = (desktopRef.current ?? []).filter(canKeepalive);
    if (!targets.length) throw new Error("没有运行中的云电脑可执行续命");
    const batchId = createRunId("point-login");
    let lastError: unknown;
    for (const desktop of targets) {
      if (!alive.current) throw new Error("页面已关闭，续命已停止");
      const result = await runKeepalive(desktop, {
        task: "point-login",
        source,
        holdMs: LOGIN_HOLD_MS,
        batchId,
      });
      if (result.status === "unconfirmed") {
        return { message: `已执行【${desktop.objName}】只读预览，连接结果待确认` };
      }
      if (result.status === "completed") {
        return { message: `已连接【${desktop.objName}】进行只读预览` };
      }
      if (result.status === "failed") lastError = result.error;
      else if (result.status === "skipped") lastError = new Error(result.reason || "续命被跳过");
      else if (result.status === "cancelled") lastError = new Error(result.reason || "续命已终止");
    }
    throw lastError instanceof Error ? lastError : new Error("续命未执行");
  }, []);

  const runDurationTask = useCallback(async (
    task: PointTask,
    source: TriggerSource,
  ): Promise<TaskRunSummary> => {
    if (!alive.current) throw new Error("页面已关闭，续命已停止");
    const candidates = (desktopRef.current ?? []).filter(canKeepalive);
    const controller = new AbortController();
    activeControllers.current.add(controller);
    const waitStarted = Date.now();
    if (candidates.some((desktop) => runKeepalive.blockedReason(desktop.id))) {
      logger.info("mission", "point.task.duration.wait", "等待其他续命任务释放云电脑", {
        taskDefId: task.taskDefId,
        desktops: candidates.length,
      });
      while (
        !controller.signal.aborted &&
        Date.now() - waitStarted < 120_000 &&
        candidates.some((desktop) => runKeepalive.blockedReason(desktop.id))
      ) {
        await wait(500);
      }
    }
    const targets = candidates.filter((desktop) => !runKeepalive.blockedReason(desktop.id));
    const initialSkipped = candidates.length - targets.length;
    if (!targets.length) {
      activeControllers.current.delete(controller);
      throw new Error("没有运行中的云电脑可执行续命");
    }

    const totalPerDesktopMs = durationHoldMs(task, targets.length);
    if (totalPerDesktopMs <= 0) {
      activeControllers.current.delete(controller);
      throw new Error("任务总时长未知，无法分摊续命时长");
    }
    const chunkMs = durationChunkMs(totalPerDesktopMs, targets.length, keepaliveIntervalMs);
    const batchId = createRunId("point-duration");
    let pollTimer: number | undefined;
    let pollingStopped = false;
    let pollFlight: Promise<boolean> | null = null;
    let completedEarly = false;
    let abortedExternally = false;
    let lastError: unknown;

    const pollOnce = (): Promise<boolean> => {
      if (
        controller.signal.aborted ||
        document.visibilityState !== "visible" ||
        activeTabRef.current !== "points"
      ) return Promise.resolve(false);
      if (pollFlight) return pollFlight;
      const flight = (async () => {
        try {
          const tasks = await fetchPointTasks();
          const latest = tasks.find((item) => item.taskDefId === task.taskDefId);
          return latest ? !pointTaskNeedsAction(latest) : false;
        } catch (error) {
          logger.debug("mission", "point.task.poll_failed", "任务状态轮询失败", {
            taskDefId: task.taskDefId, error,
          });
          return false;
        }
      })();
      pollFlight = flight;
      void flight.finally(() => {
        if (pollFlight === flight) pollFlight = null;
      });
      return flight;
    };

    const stopForCompletion = () => {
      if (completedEarly) return;
      completedEarly = true;
      controller.abort();
      logger.info("mission", "point.task.completed_early", "任务已提前完成，终止剩余续命", {
        batchId, taskDefId: task.taskDefId, taskDefName: task.taskDefName,
      });
    };

    const tick = async () => {
      if (pollingStopped || controller.signal.aborted) return;
      if (document.visibilityState !== "visible" || activeTabRef.current !== "points") {
        pollTimer = nativeSetTimeout(() => void tick(), DURATION_POLL_MS);
        return;
      }
      if (await pollOnce()) {
        stopForCompletion();
        return;
      }
      if (!pollingStopped && !controller.signal.aborted) {
        pollTimer = nativeSetTimeout(() => void tick(), DURATION_POLL_MS);
      }
    };

    logger.info("mission", "point.task.duration.started", "开始按时长分摊执行续命", {
      batchId, taskDefId: task.taskDefId, taskDefName: task.taskDefName,
      candidates: candidates.length, desktops: targets.length, initialSkipped,
      perDesktopMs: totalPerDesktopMs, chunkMs,
    });
    pollTimer = nativeSetTimeout(() => void tick(), DURATION_POLL_MS);

    const startKeepalive = async (desktop: IDesktopListItem, holdMs: number) => {
      const preview = () => runKeepalive(desktop, {
        task: "point-duration",
        source,
        holdMs,
        batchId,
        stopSignal: controller.signal,
      });
      let result = await preview();
      /* 自动保活可能刚占用该桌面，短暂等待连接结束再重试。 */
      for (let attempt = 0;
        result.status === "skipped" && result.reason === KEEPALIVE_BUSY_REASON &&
        attempt < 20 && !controller.signal.aborted;
        attempt++) {
        await wait(500);
        result = await preview();
      }
      return result;
    };

    const remaining = new Map(targets.map((desktop) => [desktop.id, totalPerDesktopMs]));
    const failedIds = new Set<string>();
    const skippedIds = new Set<string>();
    let chunks = 0;

    try {
      let pending = targets;
      while (!controller.signal.aborted && pending.length) {
        let progressed = false;
        for (const desktop of pending) {
          if (controller.signal.aborted) break;
          const left = remaining.get(desktop.id) ?? 0;
          if (left <= 0) continue;
          const holdMs = Math.min(left, chunkMs);
          const result = await startKeepalive(desktop, holdMs);
          chunks += 1;
          if (result.status === "completed" || result.status === "unconfirmed") {
            remaining.set(desktop.id, Math.max(0, left - holdMs));
            progressed = true;
          } else if (result.status === "cancelled") {
            if (!completedEarly) abortedExternally = true;
            break;
          } else {
            if (result.status === "skipped") skippedIds.add(desktop.id);
            else {
              failedIds.add(desktop.id);
              lastError = result.error;
            }
            remaining.set(desktop.id, 0);
            progressed = true;
          }
          if (controller.signal.aborted) break;
          if (await pollOnce()) {
            stopForCompletion();
            break;
          }
        }
        if (completedEarly || abortedExternally || controller.signal.aborted) break;
        pending = targets.filter((desktop) =>
          (remaining.get(desktop.id) ?? 0) > 0 &&
          !failedIds.has(desktop.id) &&
          !skippedIds.has(desktop.id)
        );
        if (!progressed) break;
      }
    } finally {
      pollingStopped = true;
      if (pollTimer !== undefined) nativeClearTimeout(pollTimer);
      activeControllers.current.delete(controller);
    }

    const completed = targets.filter((desktop) =>
      (remaining.get(desktop.id) ?? 0) <= 0 &&
      !failedIds.has(desktop.id) &&
      !skippedIds.has(desktop.id)
    ).length;
    const failed = failedIds.size;
    const skipped = skippedIds.size + initialSkipped;

    logger.info("mission", "point.task.duration.completed", completedEarly
      ? "任务提前完成，已停止剩余续命"
      : "按时长分摊的续命流程结束", {
      batchId, taskDefId: task.taskDefId, taskDefName: task.taskDefName,
      candidates: candidates.length, desktops: targets.length, completed, failed, skipped,
      chunks, perDesktopMs: totalPerDesktopMs, chunkMs, completedEarly, abortedExternally,
      ...(lastError === undefined ? {} : { error: lastError }),
    });

    if (abortedExternally) {
      throw lastError instanceof Error ? lastError : new Error("续命已终止");
    }
    if (completedEarly) {
      return { message: "任务已提前完成，已停止剩余续命" };
    }
    if (!completed) {
      throw lastError instanceof Error ? lastError : new Error("所有云电脑续命均未完成");
    }
    if (failed || skipped) {
      return {
        message: `已完成 ${completed}/${candidates.length} 台云电脑续命，${failed} 台失败、${skipped} 台跳过`,
        warning: true,
      };
    }
    return {
      message: `已完成 ${completed} 台云电脑续命，每台累计约 ${Math.ceil(totalPerDesktopMs / 60_000)} 分钟`,
    };
  }, [keepaliveIntervalMs]);

  const runPointTask = useCallback(async (
    taskDefId: number,
    source: TriggerSource = "manual",
    options: TaskRunOptions = {},
  ): Promise<TaskRunResult> => {
    const quiet = options.quiet === true;
    if (!alive.current) return "failed";
    const key = pointTaskKey(taskDefId);
    const kind = pointTaskKind(taskDefId);
    const isSdkTask = kind === "login" || kind === "duration";
    if (runningRef.current.has(key)) return "deferred";
    if (isSdkTask && sdkTaskBusy.current) {
      logger.warn("mission", "point.task.busy", "已有续命类任务正在执行，本次已跳过", {
        taskDefId, source,
      });
      if (source === "manual" && !quiet) message.warning("已有续命类任务正在执行，请等待其完成");
      return "failed";
    }
    if (isSdkTask) sdkTaskBusy.current = true;
    markRunning(key, true);
    const startedAt = Date.now();
    let taskName = `任务 ${taskDefId}`;
    try {
      const snapshot = options.confirmedPoints
        ? options.confirmedPoints
        : await refreshPoints({ quiet: true });
      if (!snapshot) throw new Error("积分任务状态获取失败");
      const task = snapshot.tasks.find((item) => item.taskDefId === taskDefId);
      if (!task) {
        logger.warn("mission", "point.task.missing", "积分任务不存在，稍后重试", { taskDefId, source });
        if (source === "manual" && !quiet) message.warning(`未找到任务 ${taskDefId}`);
        return "deferred";
      }
      taskName = task.taskDefName;
      if (!alive.current) return "failed";
      if (!kind || !pointTaskCanRun(taskDefId)) {
        logger.info("mission", "point.task.unsupported", "当前环境不代执行该任务", { taskDefId, source });
        return "skipped";
      }
      if (pointTaskIsComplete(task)) {
        logger.info("mission", "point.task.already_completed", "任务已完成，无需重复执行", {
          taskDefId, taskDefName: taskName, source,
        });
        if (source === "manual" && !quiet) message.info(`「${taskName}」已完成，无需重复执行`);
        return "skipped";
      }
      if (!pointTaskNeedsAction(task)) {
        logger.info("mission", "point.task.not_actionable", "任务当前状态无需执行", {
          taskDefId, taskDefName: taskName, status: task.status, source,
        });
        if (source === "manual" && !quiet) message.info(`「${taskName}」当前状态无需执行`);
        return "skipped";
      }
      if (!alive.current) return "failed";

      logger.info("mission", "point.task.started", "开始执行积分任务", {
        taskDefId, taskDefName: taskName, kind, source,
      });
      let result: TaskRunSummary;
      if (kind === "login") result = await runLoginTask(source);
      else if (kind === "duration") result = await runDurationTask(task, source);
      else {
        await doMission4({ source });
        result = { message: "AI 对话已完成" };
      }
      logger.info("mission", "point.task.completed", "积分任务执行完成", {
        taskDefId, taskDefName: taskName, kind, source,
        durationMs: Date.now() - startedAt, result: result.message,
      });
      if (source === "manual" && !quiet) {
        if (result.warning) message.warning(`「${taskName}」${result.message}`);
        else message.success(`「${taskName}」${result.message}`);
      }
      return result.warning ? "partial" : "completed";
    } catch (error) {
      logger.error("mission", "point.task.failed", "积分任务执行失败", {
        taskDefId, taskDefName: taskName, source,
        durationMs: Date.now() - startedAt, error,
      });
      if (source === "manual" && !quiet) {
        notification.error({
          title: `「${taskName}」未完成`,
          description: errorMessage(error),
          duration: 0,
        });
      }
      return "failed";
    } finally {
      if (isSdkTask) sdkTaskBusy.current = false;
      markRunning(key, false);
      void refreshPoints({ quiet: true });
      if (alive.current) scheduleDelayedPointRefreshes();
    }
  }, [markRunning, message, notification, refreshPoints, runDurationTask, runLoginTask, scheduleDelayedPointRefreshes]);

  runPointTaskRef.current = runPointTask;

  const runTokenTask = useCallback((taskDefId: number, source: TriggerSource = "manual", options: TaskRunOptions = {}): Promise<TaskRunResult> => {
    const quiet = options.quiet === true;
    if (!alive.current) return Promise.resolve("failed");
    const key = tokenTaskKey(taskDefId);
    if (runningRef.current.has(key)) return Promise.resolve("deferred");
    if (checkinFlight.current) {
      logger.info("mission", "token.task.joined", "Token 签到任务进行中，等待其完成后继续本次请求", {
        taskDefId, source,
      });
      const ownsKey = !runningRef.current.has(key);
      if (ownsKey) markRunning(key, true);
      const previous = checkinFlight.current;
      return previous.catch((): TaskRunResult => "failed").then(async (previousResult) => {
        if (ownsKey) markRunning(key, false);
        if (!alive.current) return "failed";
        const result = await runTokenTaskRef.current(taskDefId, source, options);
        return previousResult === "failed" || previousResult === "partial" || previousResult === "deferred"
          ? previousResult
          : result;
      }).finally(() => {
        if (ownsKey) markRunning(key, false);
      });
    }

    const flight = (async (): Promise<TaskRunResult> => {
      markRunning(key, true);
      const startedAt = Date.now();
      let taskName = `Token 任务 ${taskDefId}`;
      const extraRunningKeys: string[] = [];
      try {
        const snapshot = options.confirmedToken ??
          await refreshToken({ silent: source === "scheduled", quiet: true });
        if (!snapshot) throw new Error("Token 任务状态获取失败");
        const task = snapshot.tasks.find((item) => item.taskDefId === taskDefId);
        if (!task) {
          logger.warn("mission", "token.task.missing", "Token 任务不存在，稍后重试", { taskDefId, source });
          if (source === "manual" && !quiet) message.warning(`未找到 Token 任务 ${taskDefId}`);
          return "deferred";
        }
        taskName = task.taskDefName;
        const kind = tokenTaskKind(taskDefId);
        if (!kind) {
          logger.info("mission", "token.task.unsupported", "当前环境不代执行该 Token 任务", { taskDefId, source });
          return "skipped";
        }
        if (tokenTaskIsComplete(task)) {
          logger.info("mission", "token.task.already_completed", "Token 任务已完成，无需重复执行", {
            taskDefId, taskDefName: taskName, source,
          });
          if (source === "manual" && !quiet) message.info(`「${taskName}」已完成，无需重复执行`);
          return "skipped";
        }
        if (!tokenTaskNeedsAction(task)) {
          logger.info("mission", "token.task.not_actionable", "Token 任务当前无可领取状态", {
            taskDefId, taskDefName: taskName, source,
          });
          if (source === "manual" && !quiet) message.info(`「${taskName}」当前没有可领取的奖励`);
          return "skipped";
        }

        const dailyKey = tokenTaskKey(TOKEN_DAILY_TASK_ID);
        const weeklyKey = tokenTaskKey(TOKEN_WEEKLY_TASK_ID);
        const dailyTask = snapshot.tasks.find((item) => item.taskDefId === TOKEN_DAILY_TASK_ID);
        const weeklyTask = snapshot.tasks.find((item) => item.taskDefId === TOKEN_WEEKLY_TASK_ID);
        const wantDaily = key === dailyKey || isAutoEnabled(dailyKey);
        const wantWeekly = key === weeklyKey || isAutoEnabled(weeklyKey);
        const daily = wantDaily && dailyTask != null && tokenTaskNeedsAction(dailyTask);
        const streak = wantWeekly && weeklyTask != null && tokenTaskNeedsAction(weeklyTask);
        if (daily && key !== dailyKey && !runningRef.current.has(dailyKey)) {
          markRunning(dailyKey, true);
          extraRunningKeys.push(dailyKey);
        }
        if (streak && key !== weeklyKey && !runningRef.current.has(weeklyKey)) {
          markRunning(weeklyKey, true);
          extraRunningKeys.push(weeklyKey);
        }
        if (!alive.current) return "failed";
        logger.info("mission", "token.task.started", "开始执行 Token 签到任务", {
          taskDefId, taskDefName: taskName, source, daily, streak,
        });
        const outcome = await runTokenCheckin({
          readTasks: fetchTokenTasks,
          initialTasks: snapshot.tasks,
          receive: receiveTokenTask,
          sleep: wait,
          log: (text) => logger.info("mission", "token.task.recheck", text, { taskDefId }),
        }, { daily, streak });
        if (outcome.outcome === "failed") throw new Error(outcome.message);
        logger.info("mission", "token.task.completed", "Token 签到任务执行完成", {
          taskDefId, taskDefName: taskName, source, outcome: outcome.outcome,
          durationMs: Date.now() - startedAt, result: outcome.message,
        });
        if (source === "manual" && !quiet) {
          if (isOutcomeWarning(outcome)) message.warning(`「${taskName}」${outcome.message}`);
          else message.success(`「${taskName}」${outcome.message}`);
        }
        return isOutcomeWarning(outcome) ? "partial" : "completed";
      } catch (error) {
        logger.error("mission", "token.task.failed", "Token 签到任务执行失败", {
          taskDefId, taskDefName: taskName, source,
          durationMs: Date.now() - startedAt, error,
        });
        if (source === "manual" && !quiet) {
          notification.error({
            title: `「${taskName}」未完成`,
            description: errorMessage(error),
            duration: 0,
          });
        }
        return "failed";
      } finally {
        for (const extraKey of extraRunningKeys) markRunning(extraKey, false);
        markRunning(key, false);
        void refreshToken({ silent: source === "scheduled", quiet: true });
      }
    })();

    checkinFlight.current = flight;
    return flight.finally(() => {
      if (checkinFlight.current === flight) checkinFlight.current = null;
    });
  }, [isAutoEnabled, markRunning, message, notification, refreshToken]);

  runTokenTaskRef.current = runTokenTask;

  useEffect(() => {
    const tick = async () => {
      if (autoRunning.current || !alive.current) return;
      if (desktopRef.current === undefined) return;
      if (!Object.values(autoTasksRef.current).some((enabled) => enabled === true)) return;
      autoRunning.current = true;
      const startedAt = Date.now();
      let allCompleted = true;
      logger.info("scheduler", "task.auto.started", "开始检查自动任务");
      try {
        const enabledPointTaskIds = new Set(
          Object.entries(autoTasksRef.current).flatMap(([key, enabled]) => {
            if (!enabled || !key.startsWith("point:")) return [];
            const taskDefId = Number(key.slice("point:".length));
            return Number.isFinite(taskDefId) && pointTaskCanRun(taskDefId) ? [taskDefId] : [];
          }),
        );
        if (enabledPointTaskIds.size > 0) {
          const cachedPoints = pointsRef.current;
          const cachedCandidates = cachedPoints.tasks.filter((task) =>
            enabledPointTaskIds.has(task.taskDefId) && pointTaskNeedsAction(task)
          );
          const pointsNeedConfirmation = taskSnapshotNeedsConfirmation(
            cachedPoints.updatedDate,
            cachedCandidates.length > 0,
          );
          if (pointsNeedConfirmation) {
            const confirmedPoints = await refreshPointsRef.current({ quiet: true });
            if (!confirmedPoints) {
              logger.warn("scheduler", "task.auto.points_unavailable", "积分任务状态获取失败，稍后重试");
              return;
            }
            const candidates = confirmedPoints.tasks.filter((task) =>
              enabledPointTaskIds.has(task.taskDefId) && pointTaskNeedsAction(task)
            );
            for (const task of candidates) {
              const result = await runPointTaskRef.current(task.taskDefId, "scheduled", {
                confirmedPoints,
              });
              if (result === "failed" || result === "partial" || result === "deferred") allCompleted = false;
            }
          }
        }
        const enabledTokenTaskIds = new Set(
          Object.entries(autoTasksRef.current).flatMap(([key, enabled]) => {
            if (!enabled || !key.startsWith("token:")) return [];
            const taskDefId = Number(key.slice("token:".length));
            return Number.isFinite(taskDefId) && tokenTaskKind(taskDefId) ? [taskDefId] : [];
          }),
        );
        if (enabledTokenTaskIds.size > 0) {
          const cachedToken = tokenRef.current;
          const cachedCandidates = cachedToken.tasks.filter((task) =>
            enabledTokenTaskIds.has(task.taskDefId) && tokenTaskNeedsAction(task)
          );
          const tokenNeedsConfirmation = taskSnapshotNeedsConfirmation(
            cachedToken.updatedDate,
            cachedCandidates.length > 0,
            cachedToken.tasksAvailable,
          );
          if (tokenNeedsConfirmation) {
            const confirmedToken = await refreshTokenRef.current({ silent: true, quiet: true });
            if (!confirmedToken) {
              logger.warn("scheduler", "task.auto.token_unavailable", "Token 任务状态获取失败，稍后重试");
              return;
            }
            const candidates = confirmedToken.tasks.filter((task) =>
              enabledTokenTaskIds.has(task.taskDefId) && tokenTaskNeedsAction(task)
            );
            const dailyEnabled = candidates.some((task) => task.taskDefId === TOKEN_DAILY_TASK_ID);
            const weeklyEnabled = candidates.some((task) => task.taskDefId === TOKEN_WEEKLY_TASK_ID);
            let tokenResult: TaskRunResult | null = null;
            if (dailyEnabled) {
              tokenResult = await runTokenTaskRef.current(TOKEN_DAILY_TASK_ID, "scheduled", { confirmedToken });
            } else if (weeklyEnabled) {
              tokenResult = await runTokenTaskRef.current(TOKEN_WEEKLY_TASK_ID, "scheduled", { confirmedToken });
            }
            if (tokenResult === "failed" || tokenResult === "partial" || tokenResult === "deferred") {
              allCompleted = false;
            }
          }
        }
        logger.info("scheduler", "task.auto.completed", allCompleted
          ? "自动任务检查结束"
          : "自动任务存在未完成项，等待下一轮检查", {
          durationMs: Date.now() - startedAt,
        });
      } catch (error) {
        logger.error("scheduler", "task.auto.failed", "自动任务检查异常", { error });
      } finally {
        autoRunning.current = false;
      }
    };
    const timer = nativeSetInterval(() => void tick(), AUTO_TASK_TICK_MS);
    void tick();
    return () => nativeClearInterval(timer);
  }, [desktopReady]);

  const setAutoEnabled = useCallback((key: string, enabled: boolean) => {
    const wasEnabled = autoTasksRef.current[key] === true;
    setAutoTask(key, enabled);
    if (!enabled || wasEnabled || !alive.current) return;
    void Promise.resolve().then(() => {
      if (key.startsWith("point:")) {
        const taskDefId = Number(key.slice("point:".length));
        if (Number.isFinite(taskDefId)) return runPointTask(taskDefId, "manual", { quiet: true });
      } else if (key.startsWith("token:")) {
        const taskDefId = Number(key.slice("token:".length));
        if (Number.isFinite(taskDefId)) return runTokenTask(taskDefId, "manual", { quiet: true });
      }
      return undefined;
    });
  }, [runPointTask, runTokenTask, setAutoTask]);

  return {
    runningKeys,
    isAutoEnabled,
    setAutoEnabled,
    isKeepaliveBusy: () => sdkTaskBusy.current,
    runPointTask,
    runTokenTask,
  };
}
