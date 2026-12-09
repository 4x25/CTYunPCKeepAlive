import { useEffect, useRef } from "react";
import { useExternal, useRequest } from "ahooks";
import { fetch, setTimeout, clearTimeout } from "../../utils/nativeFunctions";
import { pageWindow } from "../../utils/page-window";
import { logger } from "../../utils/logger";
import {
  acquireCTYunRuntime,
  createPatchedSDKUrl,
  isCTYunSDKApp,
  type SDKWindow,
} from "../../utils/ctyun-sdk";

const RUNTIME_TIMEOUT_MS = 20_000;
const SERVICE_WAIT_MS = 5_000;

export default function useCTYunSDK() {
  const startedAt = useRef(Date.now());
  const stage = useRef("获取官方运行时");
  const reported = useRef("");
  const win = pageWindow as SDKWindow;

  const { data, error } = useRequest(async () => {
    startedAt.current = Date.now();
    stage.current = "获取官方运行时";

    try {
      const app = await acquireCTYunRuntime(win, {
        timeoutMs: RUNTIME_TIMEOUT_MS,
        waitMs: SERVICE_WAIT_MS,
        timers: { setTimeout, clearTimeout },
      });
      win.__APP__ = app;
      return { source: "runtime" as const, url: undefined };
    } catch (runtimeError) {
      stage.current = "回退到补丁脚本";
      logger.warn("sdk", "sdk.runtime_unavailable", "无法从官方运行时获取 SDK，回退到补丁脚本", {
        error: runtimeError,
      });
      stage.current = "下载官方脚本";
      const url = await createPatchedSDKUrl(fetch, document);
      stage.current = "加载 SDK";
      return { source: "patched" as const, url };
    }
  });

  const externalStatus = useExternal(data?.url, { type: "js" });
  const app = win.__APP__;

  let result: "loading" | "ready" | "error" = "loading";
  if (error || externalStatus === "error") {
    result = "error";
  } else if (data?.source === "runtime") {
    result = isCTYunSDKApp(app) ? "ready" : "error";
  } else if (data?.source === "patched" && externalStatus === "ready") {
    result = isCTYunSDKApp(app) ? "ready" : "error";
  }

  useEffect(() => {
    if (result === "loading") return;
    const key = `${data?.source}:${result}:${String(error)}`;
    if (reported.current === key) return;
    reported.current = key;
    const durationMs = Date.now() - startedAt.current;
    if (result === "ready") {
      logger.info("sdk", "sdk.ready", "云电脑 SDK 已就绪", { durationMs, source: data?.source });
    } else {
      logger.error("sdk", "sdk.failed", "云电脑 SDK 初始化失败", {
        stage: stage.current,
        durationMs,
        source: data?.source,
        error: error ?? new Error(
          data?.source === "patched" && externalStatus === "ready"
            ? "SDK 已加载，但桌面或连接接口缺失"
            : "SDK 脚本加载失败",
        ),
      });
    }
  }, [data?.source, error, externalStatus, result]);

  return result;
}
