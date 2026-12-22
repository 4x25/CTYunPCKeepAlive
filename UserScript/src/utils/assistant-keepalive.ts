import type { IDesktopListItem } from "../types/ctyun";
import type { TriggerSource } from "./logger";
import { captureAssistantAccount, requestAssistantFrameKeepalive } from "./assistant";
import { ASSISTANT_KEEPALIVE_TIMEOUT_MS } from "./assistant-auth";
import { withAssistantRetry } from "./assistant-request";
import { AssistantHttpError } from "./assistant-response";
import { clearTimeout, setTimeout } from "./nativeFunctions";

/** 入队时绑定主站账号，轮到本桌面时才开始计时和检查助手会话。 */
export function prepareAssistantKeepalive(
  desktop: IDesktopListItem, context: { runId: string; source: TriggerSource },
) {
  const checkAccount = captureAssistantAccount();
  // SDK 为桌面池和抢占式实例生成的本地占位标识不能用于助手保活。
  const desktopUuid = [desktop.foreignDesktopId, desktop.uuid]
    .find((value) => typeof value === "string" && value.trim() && !/^(pool|preemption)-/.test(value.trim()))?.trim();
  const desktopName = desktop.desktopName || desktop.objName;
  return async () => {
    if (!desktopUuid) throw new Error("缺少云电脑 UUID");
    const deadline = Date.now() + ASSISTANT_KEEPALIVE_TIMEOUT_MS;
    const timeout = new AssistantHttpError("timeout", "云智助手保活超时（30 秒）");
    let expired = false;
    const checkActive = () => {
      if (expired || Date.now() >= deadline) throw timeout;
      checkAccount();
    };
    // 登录检查可与其他任务共享；本次等待结束后，迟到的登录结果不能再发送请求。
    let timer: number | undefined;
    const limit = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        expired = true;
        reject(timeout);
      }, ASSISTANT_KEEPALIVE_TIMEOUT_MS);
    });
    try {
      await Promise.race([limit, withAssistantRetry(
        () => requestAssistantFrameKeepalive({ desktopName, desktopUuid, deadline }, checkActive),
        { ...context, silent: true }, checkActive,
      )]);
    } finally {
      clearTimeout(timer);
    }
  };
}
