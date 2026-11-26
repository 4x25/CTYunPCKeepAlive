export const LOG_LIMIT = 1000;
export const LOG_SCOPES = {
  app: "启动",
  sdk: "SDK",
  desktop: "桌面",
  scheduler: "调度",
  keepalive: "保活",
  assistant: "云智助手",
  mission: "积分任务",
  settings: "设置",
  update: "更新",
} as const;

export type LogLevel = "debug" | "info" | "warn" | "error";
export type LogScope = keyof typeof LOG_SCOPES;
export type TriggerSource = "manual" | "scheduled";
export type LogContext = Record<string, unknown>;
export type LogValue = string | number | boolean | null | LogValue[] | { [key: string]: LogValue };

export interface LogEntry {
  id: string;
  timestamp: number;
  level: LogLevel;
  scope: LogScope;
  event: string;
  message: string;
  context: Record<string, LogValue>;
}

let sequence = 0;
export function createRunId(prefix = "task"): string {
  return `${prefix}-${Date.now().toString(36)}-${(++sequence).toString(36)}`;
}

const sensitiveKey = /password|passwd|token|ticket|secret|credential|authorization|cookie|cert|private.?key|client.?key|api.?key|^key$|user.?account|username|phone|email/i;

function safeText(value: string): string {
  return value
    .replace(/-----BEGIN [^-]+-----[\s\S]*?-----END [^-]+-----/g, "[redacted]")
    .replace(/\bBearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/((?:password|passwd|token|secret|ticket|authorization|cookie|clientKey)\s*["']?\s*[:=]\s*["']?)[^&\s"',;}]+/gi, "$1[redacted]")
    .replace(/(https?:\/\/)[^/\s@]+@/gi, "$1[redacted]@")
    .slice(0, 8000);
}

/** Snapshot values before either sink sees them; SDK/request objects never go to console raw. */
export function normalizeLogValue(value: unknown): LogValue {
  const seen = new WeakSet<object>();
  const visit = (item: unknown, depth: number): LogValue => {
    if (item == null) return null;
    if (typeof item === "string") return safeText(item);
    if (typeof item === "number") return Number.isFinite(item) ? item : String(item);
    if (typeof item === "boolean") return item;
    if (typeof item !== "object") return safeText(String(item));
    if (seen.has(item)) return "[Circular]";
    if (depth >= 6) return "[MaxDepth]";
    seen.add(item);
    try {
      const tag = Object.prototype.toString.call(item);
      if (tag === "[object Date]") return Date.prototype.toISOString.call(item);
      if (item instanceof Error || tag === "[object Error]" || tag === "[object DOMException]") {
        // Errors from the host page/iframes have a different Error prototype and
        // non-enumerable fields. Read only diagnostic fields, independently.
        return Object.fromEntries(["name", "message", "stack", "code", "cause", "errors"].flatMap((key) => {
          let field: unknown;
          try { field = Reflect.get(item, key); } catch { field = "[Unreadable]"; }
          return field === undefined ? [] : [[key, visit(field, depth + 1)]];
        }));
      }
      if (Array.isArray(item)) {
        return item.slice(0, 30).map((child) => visit(child, depth + 1));
      }
      return Object.fromEntries(
        Object.entries(item).slice(0, 40).map(([key, child]) => [
          key,
          sensitiveKey.test(key) ? "[redacted]" : visit(child, depth + 1),
        ]),
      );
    } catch {
      return "[Unserializable]";
    } finally {
      seen.delete(item);
    }
  };
  return visit(value, 0);
}

export function createLogEntry(
  level: LogLevel,
  scope: LogScope,
  event: string,
  message: string,
  context: LogContext = {},
): LogEntry {
  return {
    id: createRunId("log"),
    timestamp: Date.now(),
    level,
    scope,
    event: safeText(event),
    message: safeText(message),
    context: normalizeLogValue(context) as Record<string, LogValue>,
  };
}

export function formatLogTime(timestamp: number): string {
  const date = new Date(timestamp);
  const pad = (value: number, width = 2) => String(value).padStart(width, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`;
}

export function formatLogEntry(entry: LogEntry): string {
  const details = Object.keys(entry.context).length ? `\n${JSON.stringify(entry.context, null, 2)}` : "";
  return `${formatLogTime(entry.timestamp)} [${entry.level.toUpperCase()}] ` +
    `[${LOG_SCOPES[entry.scope]}] ${entry.message} (${entry.event})${details}`;
}

export function writeLogToConsole(entry: LogEntry): void {
  console[entry.level](
    `[CTYunPCKeepAlive] ${formatLogTime(entry.timestamp)} [${entry.scope}] ${entry.message}`,
    { event: entry.event, ...entry.context },
  );
}
