import { createStore } from "zustand/vanilla";
import {
  createLogEntry,
  LOG_LIMIT,
  writeLogToConsole,
  type LogContext,
  type LogEntry,
  type LogLevel,
  type LogScope,
} from "./logging.ts";

export * from "./logging.ts";

export interface LogState {
  logs: LogEntry[];
  debugEnabled: boolean;
  clear: () => void;
  setDebugEnabled: (enabled: boolean) => void;
}

export const logStore = createStore<LogState>((set) => ({
  logs: [],
  debugEnabled: false,
  clear: () => set({ logs: [] }),
  setDebugEnabled: (enabled) => set({ debugEnabled: enabled }),
}));

function write(level: LogLevel, scope: LogScope, event: string, message: string, context?: LogContext): void {
  if (level === "debug" && !logStore.getState().debugEnabled) return;
  const entry = createLogEntry(level, scope, event, message, context);
  logStore.setState((state) => ({ logs: [entry, ...state.logs].slice(0, LOG_LIMIT) }));
  writeLogToConsole(entry);
}

export const logger = {
  debug: (scope: LogScope, event: string, message: string, context?: LogContext) =>
    write("debug", scope, event, message, context),
  info: (scope: LogScope, event: string, message: string, context?: LogContext) =>
    write("info", scope, event, message, context),
  warn: (scope: LogScope, event: string, message: string, context?: LogContext) =>
    write("warn", scope, event, message, context),
  error: (scope: LogScope, event: string, message: string, context?: LogContext) =>
    write("error", scope, event, message, context),
};
