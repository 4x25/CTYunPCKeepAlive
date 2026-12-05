/**
 * 云智助手 Token 数据：与 token 中心页（#/aitoken）使用同一组接口，
 * 通过常驻助手 iframe 的运行时完成登录态与签名。
 */
import {
  ASSISTANT_FRAME_ID,
  ensureAssistantSession,
  invalidateAssistantSession,
} from "./assistant";
import { requestAssistantJson } from "./assistant-http";
import { AssistantHttpError } from "./assistant-response";
import { logger } from "./logger";
import { upstreamMessage } from "./errors";
import {
  normalizeTokenTask,
  normalizeTokenUsage,
  sortTokenTasks,
  type RawTokenTask,
  type RawTokenUsage,
} from "./task-summary";
import type { TokenSnapshot, TokenSummary, TokenTask } from "../types/dashboard";

const TOKEN_TASK_DISPLAY_TYPE = 5;
const TOKEN_USAGE_PATH = "/ai/portal/v1/platform/cp/usage/summry";
const TOKEN_TASKS_PATH = "/ai/portal/v1/cp/mgr/api/openApi/marketing/api/userPoints/getTaskList";
const TOKEN_RECEIVE_PATH = "/ai/portal/v1/cp/mgr/api/openApi/marketing/api/userPoints/receivePointsV2";

function assistantWindow(): Window {
  const frame = document.getElementById(ASSISTANT_FRAME_ID) as HTMLIFrameElement | null;
  const win = frame?.contentWindow;
  if (!win || win.location.href === "about:blank") throw new Error("云智助手页面尚未就绪");
  return win;
}

function bodyData(value: unknown, what: string): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`Token 中心${what}格式异常`);
  }
  return (value as { data?: unknown }).data;
}

function parseUsage(value: unknown): RawTokenUsage {
  const data = bodyData(value, "用量");
  /* 官方 Token 中心对 null 用量按「无套餐」处理，展示为全 0，而不是整体失败 */
  if (data == null) return {};
  if (typeof data !== "object" || Array.isArray(data)) {
    throw new Error("Token 中心用量数据格式异常");
  }
  return data as RawTokenUsage;
}

function parseTasks(value: unknown): RawTokenTask[] {
  const data = bodyData(value, "任务列表");
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("Token 中心任务列表格式异常");
  }
  const body = data as { code?: unknown; msg?: unknown; data?: unknown };
  if (Number(body.code) !== 0) {
    throw new Error(upstreamMessage(body.msg, "Token 中心任务列表获取失败"));
  }
  return Array.isArray(body.data) ? (body.data as RawTokenTask[]) : [];
}

function isRetryableAuthError(error: unknown): error is AssistantHttpError {
  return error instanceof AssistantHttpError &&
    error.kind === "unauthorized" && error.retryableAuth;
}

/** 助手接口统一登录与 401 重登；只重试明确未被接收的鉴权失败。 */
async function withAssistantRetry<T>(action: () => Promise<T>): Promise<T> {
  await ensureAssistantSession({ reportFailure: false });
  try {
    return await action();
  } catch (error) {
    if (!isRetryableAuthError(error)) throw error;
    invalidateAssistantSession();
    await ensureAssistantSession({ refresh: true, forceReset: true, reportFailure: false });
    return action();
  }
}

function joinWarnings(...parts: (string | null)[]): string | null {
  const list = parts.filter((part): part is string => Boolean(part));
  return list.length ? list.join("；") : null;
}

interface TokenBodies {
  usageBody: unknown | null;
  tasksBody: unknown | null;
  warning: string | null;
}

async function readTokenBodies(): Promise<TokenBodies> {
  const win = assistantWindow();

  const results = await Promise.allSettled([
    requestAssistantJson(win, TOKEN_USAGE_PATH),
    requestAssistantJson(win, TOKEN_TASKS_PATH, { displayTypes: TOKEN_TASK_DISPLAY_TYPE }),
  ]);
  const authError = results.find(
    (result): result is PromiseRejectedResult =>
      result.status === "rejected" && isRetryableAuthError(result.reason),
  );
  if (authError) throw authError.reason;

  const usageBody = results[0].status === "fulfilled" ? results[0].value : null;
  const tasksBody = results[1].status === "fulfilled" ? results[1].value : null;
  if (usageBody == null && tasksBody == null) {
    const rejected = results.find(
      (result): result is PromiseRejectedResult => result.status === "rejected",
    );
    throw rejected?.reason instanceof Error ? rejected.reason : new Error("Token 中心数据获取失败");
  }

  return {
    usageBody,
    tasksBody,
    warning: joinWarnings(
      usageBody == null ? "Token 用量获取失败，已展示其余数据" : null,
      tasksBody == null ? "Token 任务列表获取失败，已展示其余数据" : null,
    ),
  };
}

interface ParsedTokenBodies {
  token: TokenSummary;
  tasks: TokenTask[];
  usageAvailable: boolean;
  warning: string | null;
}

function parseTokenBodies(bodies: TokenBodies): ParsedTokenBodies {
  let token = normalizeTokenUsage({});
  let tasks: TokenTask[] = [];
  let usageParsed = false;
  let tasksParsed = false;
  let warning = bodies.warning;

  if (bodies.usageBody != null) {
    try {
      token = normalizeTokenUsage(parseUsage(bodies.usageBody));
      usageParsed = true;
    } catch {
      warning = joinWarnings(warning, "Token 用量数据解析失败");
    }
  }
  if (bodies.tasksBody != null) {
    try {
      tasks = sortTokenTasks(
        parseTasks(bodies.tasksBody)
          .map(normalizeTokenTask)
          .filter((task): task is NonNullable<typeof task> => task != null),
      );
      tasksParsed = true;
    } catch {
      warning = joinWarnings(warning, "Token 任务列表解析失败");
    }
  }
  if (!usageParsed && !tasksParsed) {
    throw new Error(warning || "Token 数据解析失败");
  }
  return { token, tasks, usageAvailable: usageParsed, warning };
}

function normalizeTokenTasks(rawTasks: RawTokenTask[]): TokenTask[] {
  return sortTokenTasks(
    rawTasks
      .map(normalizeTokenTask)
      .filter((task): task is NonNullable<typeof task> => task != null),
  );
}

/** 只读取 Token 任务列表；签到流程和执行前复查使用。 */
export async function fetchTokenTasks(): Promise<TokenTask[]> {
  const body = await withAssistantRetry(() =>
    requestAssistantJson(assistantWindow(), TOKEN_TASKS_PATH, {
      displayTypes: TOKEN_TASK_DISPLAY_TYPE,
    }),
  );
  return normalizeTokenTasks(parseTasks(body));
}

function assertReceiveAccepted(value: unknown): void {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Token 签到响应格式异常");
  }
  const outer = (value as { data?: unknown }).data;
  if (!outer || typeof outer !== "object" || Array.isArray(outer)) {
    throw new Error("Token 签到响应格式异常");
  }
  const body = outer as { code?: unknown; msg?: unknown; data?: unknown };
  if (Number(body.code) !== 0 || body.data !== true) {
    throw new Error(upstreamMessage(body.msg, "Token 签到请求被拒绝"));
  }
}

/** 签到 / 领取连续奖励共用同一接口；仅明确鉴权失败时重登重试一次。 */
export async function receiveTokenTask(taskDefId: number, progress: number): Promise<void> {
  const body = await withAssistantRetry(() =>
    requestAssistantJson(assistantWindow(), TOKEN_RECEIVE_PATH, { taskDefId, progress }),
  );
  assertReceiveAccepted(body);
  logger.info("mission", "token.checkin.received", "Token 任务领取成功", { taskDefId });
}

export async function fetchTokenSnapshot(): Promise<TokenSnapshot> {
  const bodies = await withAssistantRetry(readTokenBodies);

  const parsed = parseTokenBodies(bodies);
  const snapshot: TokenSnapshot = {
    token: parsed.token,
    tasks: parsed.tasks,
    updatedDate: Date.now(),
    usageAvailable: parsed.usageAvailable,
    warning: parsed.warning,
  };
  logger.info("assistant", "token.dashboard.loaded", "云智助手 Token 概览已更新", {
    tasks: parsed.tasks.length,
    completed: parsed.tasks.filter((task) => task.status === 2).length,
  });
  return snapshot;
}