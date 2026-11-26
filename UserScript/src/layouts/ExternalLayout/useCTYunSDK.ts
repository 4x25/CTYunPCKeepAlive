import { unsafeWindow } from "$";
import { useEffect, useRef } from "react";
import { useExternal, useRequest } from "ahooks";
import { fetch } from "../../utils/nativeFunctions";
import { logger } from "../../utils/logger";

export default function useCTYunSDK() {
  const startedAt = useRef(Date.now());
  const stage = useRef("查找官方脚本");
  const reported = useRef("");
  const { data, error } = useRequest(async () => {
    startedAt.current = Date.now();
    stage.current = "查找官方脚本";
    const scriptUrl = document.querySelector('script[src*="main."]')?.getAttribute("src");
    if (!scriptUrl) throw new Error("未找到官方 main 脚本");
    stage.current = "下载官方脚本";
    const response = await fetch(scriptUrl);
    if (!response.ok) throw new Error(`官方脚本下载失败：HTTP ${response.status}`);
    let jsCode = await response.text();
    stage.current = "注入 SDK 接口";
    if (!jsCode.includes('.mount("#app")') || !/\w+\.kL\.get\(\w+\.Q\)/.test(jsCode)) {
      throw new Error("官方脚本结构发生变化，SDK 注入位置未匹配");
    }
    jsCode = jsCode
      .replace('.mount("#app")', ".version")
      .replace(/\w+\.kL\.get\(\w+\.Q\)/, (str) => `(window.__APP__ = ${str})`);
    const blob = new Blob([jsCode], { type: "application/javascript" });
    const blobUrl = URL.createObjectURL(blob);
    stage.current = "加载 SDK";
    return blobUrl;
  });

  const status = useExternal(data, {
    type: "js",
  });

  const app = (unsafeWindow || window).__APP__;
  const valid = typeof app?.desktop?.getDesktopPageList === "function" && typeof app?.clink?.run === "function";
  const result = error || status === "error" || status === "ready" && !valid ? "error" : status;

  useEffect(() => {
    if (result !== "ready" && result !== "error") return;
    const key = `${data}:${result}:${String(error)}`;
    if (reported.current === key) return;
    reported.current = key;
    const durationMs = Date.now() - startedAt.current;
    if (result === "ready") {
      logger.info("sdk", "sdk.ready", "云电脑 SDK 已就绪", { durationMs });
    } else {
      logger.error("sdk", "sdk.failed", "云电脑 SDK 初始化失败", {
        stage: stage.current, durationMs,
        error: error ?? new Error(status === "ready" ? "SDK 已加载，但桌面或连接接口缺失" : "SDK 脚本加载失败"),
      });
    }
  }, [data, error, result, status]);

  return result;
}
