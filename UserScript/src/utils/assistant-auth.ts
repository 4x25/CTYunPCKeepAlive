export const MAIN_ORIGIN = "https://pc.ctyun.cn";
export const ASSISTANT_URL = "https://eaichat.ctyun.cn/chat/#/aichat";
export const ASSISTANT_ORIGIN = "https://eaichat.ctyun.cn";
export const IAM_ORIGIN = "https://desk.ctyun.cn";
export const ASSISTANT_FRAME_ID = "CTYunPCKeepAlive-assistant";

export const ASSISTANT_KEEPALIVE_TIMEOUT_MS = 30_000;
export interface AssistantKeepaliveParams {
  desktopName: string;
  desktopUuid: string;
  /** 主站与 iframe 共享的绝对截止时间，包含会话检查与重试。 */
  deadline: number;
}

export const TOKEN_USAGE_PATH = "/ai/portal/v1/platform/cp/usage/summry";
export const TOKEN_TASKS_PATH = "/ai/portal/v1/cp/mgr/api/openApi/marketing/api/userPoints/getTaskList";
export const TOKEN_RECEIVE_PATH = "/ai/portal/v1/cp/mgr/api/openApi/marketing/api/userPoints/receivePointsV2";

export function isAssistantWorkspace(hash: string): boolean {
  return /^#\/(?:aichat|aitoken|mindo)(?:[/?]|$)/.test(hash);
}

export function isAssistantLoginRoute(hash: string): boolean {
  return /^#\/(?:universal\/)?login\/?(?:\?|$)/.test(hash);
}

/** 使用 IAM 官方 scope 参数选择网页登录方式，保留原有回跳及业务参数。 */
export function assistantWebLoginUrl(value: string): string | null {
  const url = new URL(value);
  if (url.origin !== IAM_ORIGIN || !isAssistantDocument(url) || !isAssistantLoginRoute(url.hash)) return null;
  const separator = url.hash.indexOf("?");
  const path = separator < 0 ? url.hash : url.hash.slice(0, separator);
  const params = new URLSearchParams(separator < 0 ? "" : url.hash.slice(separator + 1));
  const scopes = params.getAll("scope");
  if (scopes.length === 1 && scopes[0] && !scopes[0].split(",").includes("vm")) return null;
  const modes = scopes.length && scopes.some(Boolean)
    ? scopes.flatMap((scope) => scope.split(",")).filter((mode) => mode && mode !== "vm")
    : ["scan", "password", "ctyun", "q189", "wx"];
  params.set("scope", [...new Set(modes.length ? modes : ["scan", "password"])].join(","));
  url.hash = `${path}?${params}`;
  return url.href;
}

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
