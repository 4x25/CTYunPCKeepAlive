import { createStore } from "zustand/vanilla";
import type { IDesktopListItem, ICTYunConfig } from "../types/ctyun";
import type { IDesktopInfo } from "./index";
import type { SDKTimers } from "./ctyun-sdk";
import { createRunId, logger, type TriggerSource } from "./logger.ts";
import { requestSDK, SDK_TIMEOUT_MS } from "./sdk-request.ts";

export interface KeepaliveOptions {
  source: TriggerSource;
  holdMs?: number;
  batchId?: string;
  /** 任务提前完成时中止保持；已发出的 SDK 请求仍按原流程清理。 */
  stopSignal?: AbortSignal;
}

export interface KeepaliveResult {
  status: "completed" | "unconfirmed" | "failed" | "skipped" | "cancelled";
  runId: string;
  durationMs: number;
  reason?: string;
  error?: unknown;
}

export const KEEPALIVE_BUSY_REASON = "任务正在执行";

const HOLD_GRACE_MS = 30_000;
const BACKGROUND_HOLD_GRACE_MS = 90_000;

interface Dependencies {
  getApp: () => Window["__APP__"];
  createConfig: (info: IDesktopInfo) => ICTYunConfig;
  browserPage?: Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener">;
  timers?: SDKTimers;
  now?: () => number;
}

export function canKeepalive(desktop: IDesktopListItem): boolean {
  return desktop.useStatus === "25" || desktop.useStatusText === "运行中";
}

/** Owns the complete desktop operation, including preparation and cleanup. */
export function createKeepaliveRunner({
  getApp, createConfig, browserPage, timers = globalThis, now = () => performance.now(),
}: Dependencies) {
  const runningDesktops = createStore<ReadonlySet<string>>(() => new Set());
  const pendingRequests = new Map<string, { runId: string; stage: string }>();
  const isRunning = (id: string) => runningDesktops.getState().has(id);
  const blockedReason = (id: string) => isRunning(id) ? KEEPALIVE_BUSY_REASON :
    pendingRequests.has(id) ? "上次超时请求尚未结束，等待其返回后重试" : undefined;
  // The SDK exposes a single clink instance: overlapping runs would stop each other.
  let connectionQueue: Promise<unknown> = Promise.resolve();

  async function execute(desktop: IDesktopListItem, options: KeepaliveOptions, runId: string, queuedAt: number): Promise<KeepaliveResult> {
    const holdMs = options.holdMs ?? 8000;
    const stopSignal = options.stopSignal;
    const cancelledReason = "任务已提前完成，续命已提前终止";
    const abortError = new Error(cancelledReason);
    const startedAt = Date.now();
    const context = {
      runId,
      batchId: options.batchId,
      desktopId: desktop.id,
      desktopName: desktop.objName,
      source: options.source,
      task: holdMs > 8_000 ? "duration" : "keepalive",
      holdMs,
      queueWaitMs: startedAt - queuedAt,
    };
    logger.info("keepalive", "keepalive.started", "开始保活流程", context);

    let app: Window["__APP__"] | undefined;
    let recordTouched = false;
    let requestTimedOut = false;
    let connectionTouched = false;
    let holdTimer: number | undefined;
    let timeoutTimer: number | undefined;
    let stateListener: ((event: { state: number }) => void) | undefined;
    let connectedAt: number | undefined;
    let disconnectedAt: number | undefined;
    let connectionContext: string | undefined;
    let expectedContext: string | undefined;
    let lastState: number | undefined;
    let stage = "获取 SDK";
    let cancelled = false;
    let failure: { stage: string; error: unknown } | undefined;
    let cleanupSkipped: string | undefined;
    const cleanupErrors: { stage: string; error: unknown }[] = [];
    const assertActive = () => {
      if (stopSignal?.aborted) throw abortError;
    };
    const phase = (next: string) => {
      stage = next;
      logger.debug("keepalive", "keepalive.phase", next, context);
    };
    const ownsConnection = () => expectedContext === undefined || app?.clink.context === expectedContext;
    const assertOwnership = () => {
      if (!ownsConnection()) throw new Error("连接已被其他操作接管");
    };
    const request = <T>(name: string, action: () => T | Promise<T>): Promise<T> => {
      const pending = { runId, stage: name };
      return requestSDK(name, () => {
        assertOwnership();
        return action();
      }, {
        timers, now,
        onTimeout() {
          requestTimedOut = true;
          pendingRequests.set(desktop.id, pending);
        },
        onLate(outcome, error) {
          if (pendingRequests.get(desktop.id) !== pending) return;
          pendingRequests.delete(desktop.id);
          logger[outcome === "resolved" ? "info" : "warn"]("keepalive", "request.settled",
            "上次超时请求已结束，该桌面可在下一轮重试", { ...context, stage: name, outcome, error });
        },
      });
    };

    try {
      assertActive();
      app = getApp();
      expectedContext = app.clink.context;
      if (expectedContext) throw new Error("SDK 连接正在被其他操作使用");
      const currentApp = app;
      phase("删除前序连接记录");
      recordTouched = true;
      await request(stage, () => currentApp.desktop.deleteDesktopConnection(desktop.id));
      assertOwnership();
      assertActive();
      phase("创建连接记录");
      await request(stage, () => currentApp.desktop.createDesktopConnection(desktop));
      assertOwnership();
      assertActive();
      phase("获取连接信息");
      const result = await request(stage, () => currentApp.desktop.connectDesktop(desktop.id));
      assertOwnership();
      assertActive();
      phase("生成连接配置");
      const config = createConfig(result.connectionInfo.desktopInfo);
      phase("停止前序连接");
      connectionTouched = true;
      try {
        app.clink.stop();
      } finally {
        expectedContext = app.clink.context;
      }
      assertActive();
      phase("等待 SDK 确认连接");
      const client = app.clink;
      const requestedAt = Date.now();
      let onAbort: (() => void) | undefined;
      let holdGraceMs = HOLD_GRACE_MS;
      // 回到前台后才收到保持结束回调时，也要计入本次保持期间的后台节流。
      const trackVisibility = () => {
        if (browserPage?.visibilityState === "hidden") holdGraceMs = BACKGROUND_HOLD_GRACE_MS;
      };
      try {
        await new Promise<void>((resolve, reject) => {
          onAbort = () => {
            cancelled = true;
            resolve();
          };
          if (stopSignal?.aborted) {
            onAbort();
            return;
          }
          stopSignal?.addEventListener("abort", onAbort, { once: true });
          const startHold = () => {
            stage = connectedAt === undefined ? "保持连接请求" : "保持已确认连接";
            const holdStartedAt = now();
            if (timeoutTimer !== undefined) timers.clearTimeout(timeoutTimer);
            trackVisibility();
            browserPage?.addEventListener("visibilitychange", trackVisibility);
            // 后台可能将正常回调和兜底回调合并唤醒，两者按同一实际耗时判定。
            const finishHold = () => {
              trackVisibility();
              if (connectionContext !== undefined && client.context !== connectionContext) {
                reject(new Error("连接已被其他操作替换"));
              } else if (now() - holdStartedAt > holdMs + holdGraceMs) {
                reject(new Error(`保活等待超时（计划 ${holdMs / 1000} 秒，宽限 ${holdGraceMs / 1000} 秒）`));
              } else resolve();
            };
            holdTimer = timers.setTimeout(finishHold, holdMs);
            timeoutTimer = timers.setTimeout(finishHold, holdMs + holdGraceMs);
          };
          const observable = typeof client.onClinkStateChange?.on === "function" &&
            typeof client.onClinkStateChange?.off === "function";
          if (observable) {
            const confirmDeadline = now() + SDK_TIMEOUT_MS;
            const failConfirmation = () => reject(new Error("等待 SDK 确认连接超时（30 秒）"));
            stateListener = (event) => {
              if (connectionContext !== undefined && client.context !== connectionContext) return;
              if (lastState === event.state) return;
              lastState = event.state;
              // Verified against the official SDK: 2=CONNECTED, 3=FIRSTIMAGE, 4=DISCONNECTED, 5=CONNECTFAILED.
              if ((event.state === 2 || event.state === 3) && connectedAt === undefined) {
                if (now() >= confirmDeadline) return failConfirmation();
                connectedAt = Date.now();
                logger.info("keepalive", "connection.connected", "SDK 已确认云电脑连接", {
                  ...context, connectDurationMs: connectedAt - requestedAt,
                });
                startHold();
              } else if (event.state === 4 || event.state === 5) {
                disconnectedAt = Date.now();
                reject(new Error(event.state === 5 ? "SDK 报告连接失败" : "保活期间连接提前断开"));
              } else {
                logger.debug("keepalive", "connection.state", "SDK 连接状态变化", { ...context, state: event.state });
              }
            };
            timeoutTimer = timers.setTimeout(failConfirmation, SDK_TIMEOUT_MS);
            client.onClinkStateChange!.on(stateListener);
          }
          assertActive();
          try {
            client.run(config);
          } finally {
            connectionContext = client.context;
            expectedContext = client.context;
          }
          logger.debug("keepalive", "connection.submitted", "连接请求已提交", context);
          if (!observable) startHold();
        });
      } finally {
        if (onAbort) stopSignal?.removeEventListener("abort", onAbort);
        browserPage?.removeEventListener("visibilitychange", trackVisibility);
      }
      assertActive();
    } catch (error) {
      if (error === abortError) cancelled = true;
      else failure = { stage, error };
    } finally {
      if (holdTimer !== undefined) timers.clearTimeout(holdTimer);
      if (timeoutTimer !== undefined) timers.clearTimeout(timeoutTimer);
      const cleanup = (name: string, action: () => void) => {
        try {
          action();
        } catch (error) {
          cleanupErrors.push({ stage: name, error });
        }
      };
      if (app) {
        const currentApp = app;
        if (stateListener) {
          const listener = stateListener;
          cleanup("移除连接状态监听", () => currentApp.clink.onClinkStateChange?.off(listener));
        }
        if (!ownsConnection()) {
          cleanupSkipped = "连接已由其他操作接管";
          failure ??= { stage: "清理连接", error: new Error(cleanupSkipped) };
        } else {
          if (connectionTouched) {
            disconnectedAt ??= Date.now();
            cleanup("停止连接", () => {
              try { currentApp.clink.stop(); } finally { expectedContext = currentApp.clink.context; }
            });
            cleanup("退出连接", () => {
              try { currentApp.clink.exit(); } finally { expectedContext = currentApp.clink.context; }
            });
          }
          if (requestTimedOut) {
            cleanupSkipped = pendingRequests.has(desktop.id)
              ? "等待超时请求结束后，由下一轮重新整理连接记录"
              : "请求已超时，由下一轮重新整理连接记录";
          } else if (recordTouched && ownsConnection()) {
            try {
              await request("删除连接记录", () => currentApp.desktop.deleteDesktopConnection(desktop.id));
            } catch (error) {
              cleanupErrors.push({ stage: "删除连接记录", error });
            }
          }
        }
      }
    }

    if (cancelled && cleanupSkipped) {
      failure = { stage: "清理连接", error: new Error(cleanupSkipped) };
    }

    const durationMs = Date.now() - startedAt;
    const connectedDurationMs = connectedAt === undefined ? undefined : (disconnectedAt ?? Date.now()) - connectedAt;
    if (failure || cleanupErrors.length) {
      const detail = failure ?? cleanupErrors[0];
      logger.error("keepalive", "keepalive.failed", failure ? "保活流程失败" : "保活等待结束，但连接清理失败", {
        ...context, durationMs, connectedDurationMs, stage: detail.stage, state: lastState, error: detail.error, cleanupErrors,
        ...(cleanupSkipped ? { cleanupSkipped } : {}),
      });
      return { status: "failed", runId, durationMs, error: detail.error };
    }

    if (cancelled) {
      logger.info("keepalive", "keepalive.cancelled", cancelledReason, {
        ...context, durationMs, connectedDurationMs, state: lastState,
      });
      return { status: "cancelled", runId, durationMs, reason: cancelledReason };
    }

    const confirmed = connectedAt !== undefined;
    logger[confirmed ? "info" : "warn"]("keepalive", confirmed ? "keepalive.completed" : "keepalive.unconfirmed",
      confirmed ? "保活完成，连接已清理" : "连接请求保持流程结束，SDK 连接结果待确认", {
      ...context, durationMs, connected: confirmed, state: lastState,
      ...(confirmed ? { connectedDurationMs } : { reason: "SDK 状态事件不可用" }),
    });
    return { status: confirmed ? "completed" : "unconfirmed", runId, durationMs };
  }

  function run(desktop: IDesktopListItem, options: KeepaliveOptions): Promise<KeepaliveResult> {
    if (options.stopSignal?.aborted) {
      const runId = createRunId("stop");
      logger.info("keepalive", "keepalive.cancelled", "任务已提前完成，跳过续命", {
        runId, desktopId: desktop.id, desktopName: desktop.objName, source: options.source,
      });
      return Promise.resolve({ status: "cancelled", runId, durationMs: 0, reason: "任务已提前完成" });
    }
    const reason = blockedReason(desktop.id) ?? (!canKeepalive(desktop) ? "桌面状态不可执行" : undefined);
    if (reason) {
      const runId = createRunId("skip");
      logger.debug("keepalive", "keepalive.skipped", "跳过保活", {
        runId, desktopId: desktop.id, desktopName: desktop.objName, reason, source: options.source,
      });
      return Promise.resolve({ status: "skipped", runId, durationMs: 0, reason });
    }
    const runId = createRunId("keepalive");
    const queuedAt = Date.now();
    if (runningDesktops.getState().size) {
      logger.info("keepalive", "keepalive.queued", "等待前一台桌面的保活流程结束", {
        runId, batchId: options.batchId, desktopId: desktop.id, desktopName: desktop.objName, source: options.source,
      });
    }
    // Reserve synchronously, before any SDK calls, so manual and scheduled triggers share one guard.
    const flight = connectionQueue.then(() => execute(desktop, options, runId, queuedAt))
      .finally(() => {
        runningDesktops.setState((ids) => {
          const next = new Set(ids);
          next.delete(desktop.id);
          return next;
        }, true);
      });
    connectionQueue = flight.catch(() => {});
    runningDesktops.setState((ids) => new Set(ids).add(desktop.id), true);
    return flight;
  }

  return Object.assign(run, {
    isRunning,
    blockedReason,
    runningDesktops: {
      getState: runningDesktops.getState,
      getInitialState: runningDesktops.getInitialState,
      subscribe: runningDesktops.subscribe,
    },
  });
}
