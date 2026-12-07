export const MAIN_ORIGIN = "https://pc.ctyun.cn";
export const ASSISTANT_URL = "https://eaichat.ctyun.cn/chat/#/aichat";
export const ASSISTANT_ORIGIN = "https://eaichat.ctyun.cn";
export const IAM_ORIGIN = "https://desk.ctyun.cn";
export const ASSISTANT_FRAME_ID = "CTYunPCKeepAlive-assistant";

export const TOKEN_USAGE_PATH = "/ai/portal/v1/platform/cp/usage/summry";
export const TOKEN_TASKS_PATH = "/ai/portal/v1/cp/mgr/api/openApi/marketing/api/userPoints/getTaskList";
export const TOKEN_RECEIVE_PATH = "/ai/portal/v1/cp/mgr/api/openApi/marketing/api/userPoints/receivePointsV2";

export function isAssistantDocument(url: URL): boolean {
  return !url.username && !url.password && (
    (url.origin === ASSISTANT_ORIGIN && url.pathname.startsWith("/chat/")) ||
    (url.origin === IAM_ORIGIN && url.pathname.startsWith("/cloudB/dy/iam/"))
  );
}

export function assistantReturnUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return isAssistantDocument(url) ? url.href : null;
  } catch {
    return null;
  }
}
