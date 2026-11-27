export const ASSISTANT_URL = "https://eaichat.ctyun.cn/chat/#/aichat";
export const ASSISTANT_ORIGIN = "https://eaichat.ctyun.cn";
export const IAM_ORIGIN = "https://desk.ctyun.cn";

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
