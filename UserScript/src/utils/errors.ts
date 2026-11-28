/**
 * 上游错误文案只作为可读提示：合并空白并限制长度，
 * 避免大段原始响应直接进入 UI / 日志。不是脱敏函数。
 */
export function upstreamMessage(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const text = value.replace(/\s+/g, " ").trim();
  return text ? text.slice(0, 200) : fallback;
}