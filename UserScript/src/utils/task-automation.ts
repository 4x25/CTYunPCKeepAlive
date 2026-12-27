import type { PointTask, TokenTask } from "../types/dashboard";
import {
  DURATION_TASK_IDS,
  TOKEN_DAILY_TASK_ID,
  TOKEN_WEEKLY_TASK_ID,
} from "./task-summary";

/** 积分任务：连接任意一台云电脑并保持很短时间即可完成。 */
export const LOGIN_POINT_TASK_IDS = [1002] as const;
/** 积分任务：需要云电脑在线累计时长。 */
export const DURATION_POINT_TASK_IDS = DURATION_TASK_IDS;
/** 积分任务：发起一次云智助手 chat/completions 调用即可完成。 */
export const CHAT_POINT_TASK_IDS = [1004, 1102] as const;

export type PointTaskKind = "login" | "duration" | "chat";
export type TokenTaskKind = "daily" | "weekly";

export function pointTaskKey(taskDefId: number): string {
  return `point:${taskDefId}`;
}

export function tokenTaskKey(taskDefId: number): string {
  return `token:${taskDefId}`;
}

export function pointTaskKind(taskDefId: number): PointTaskKind | null {
  if ((LOGIN_POINT_TASK_IDS as readonly number[]).includes(taskDefId)) return "login";
  if ((DURATION_POINT_TASK_IDS as readonly number[]).includes(taskDefId)) return "duration";
  if ((CHAT_POINT_TASK_IDS as readonly number[]).includes(taskDefId)) return "chat";
  return null;
}

/** 当前脚本支持代执行的积分任务。 */
export function pointTaskCanRun(taskDefId: number): boolean {
  return pointTaskKind(taskDefId) != null;
}

export function tokenTaskKind(taskDefId: number): TokenTaskKind | null {
  if (taskDefId === TOKEN_DAILY_TASK_ID) return "daily";
  if (taskDefId === TOKEN_WEEKLY_TASK_ID) return "weekly";
  return null;
}

function durationTotalSeconds(
  task: Pick<PointTask, "taskDefId" | "taskDefName" | "totalProgress">,
): number {
  if (task.totalProgress > 1) return task.totalProgress;
  /* 上游偶尔缺少总量时，从任务名兜底（如「使用1小时」「使用90分钟」）。 */
  const match = task.taskDefName?.match(/使用\s*(\d+(?:\.\d+)?)\s*(小时|钟头|分钟)/);
  if (match) {
    const amount = Number(match[1]);
    if (Number.isFinite(amount) && amount > 0) {
      return Math.round(amount * (match[2] === "分钟" ? 60 : 3600));
    }
  }
  return task.taskDefId === 1003 ? 3600 : 0;
}

/** 已完成或时长已达标，都不再重复执行。 */
export function pointTaskIsComplete(
  task: Pick<PointTask, "taskDefId" | "taskDefName" | "status" | "currentProgress" | "totalProgress">,
): boolean {
  if (task.status === 3) return false;
  if (task.status === 2) return true;
  if (pointTaskKind(task.taskDefId) !== "duration") return false;
  const total = durationTotalSeconds(task);
  return total > 0 && task.currentProgress >= total;
}

export function pointTaskNeedsAction(
  task: Pick<PointTask, "taskDefId" | "taskDefName" | "status" | "currentProgress" | "totalProgress">,
): boolean {
  return task.status === 0 && !pointTaskIsComplete(task);
}

/** 积分面板的每日任务全部完成时，当天无需继续自动刷新。 */
export function pointDailyTasksComplete(tasks: readonly PointTask[]): boolean {
  const dailyTasks = tasks.filter((task) => task.taskCalendarType === 5 && task.status !== 3);
  return dailyTasks.length > 0 && dailyTasks.every(pointTaskIsComplete);
}

/** 任务快照不是今天的数据，或缓存里仍有待执行任务时，需要请求最新状态确认。 */
export function taskSnapshotNeedsConfirmation(
  updatedDate: number,
  hasCandidates: boolean,
  dataAvailable = true,
): boolean {
  if (hasCandidates || !dataAvailable || !updatedDate) return true;
  const cached = new Date(updatedDate);
  const today = new Date();
  return cached.getFullYear() !== today.getFullYear() ||
    cached.getMonth() !== today.getMonth() ||
    cached.getDate() !== today.getDate();
}

/** 每台云电脑分摊任务剩余时长，并额外加 1 分钟容错。 */
export function durationHoldMs(
  task: Pick<PointTask, "taskDefId" | "taskDefName" | "currentProgress" | "totalProgress">,
  desktopCount: number,
): number {
  if (desktopCount <= 0) return 0;
  const total = durationTotalSeconds(task);
  if (total <= 0) return 0;
  const remaining = Math.max(0, total - task.currentProgress);
  const shareMs = remaining > 0 ? Math.ceil((remaining * 1000) / desktopCount) : 1000;
  return shareMs + 60_000;
}

/**
 * 单次连接的最长保持时间。
 *
 * 所有桌面共用同一个 SDK 连接队列，不能让一台桌面连续占满全部分摊时长，
 * 否则其余桌面会长时间得不到续命。按桌面数量和周期保活间隔切成轮转块，
 * 保证同一桌面两次连接之间的间隔仍小于正常续命间隔。
 */
export function durationChunkMs(
  totalPerDesktopMs: number,
  desktopCount: number,
  keepaliveIntervalMs: number,
): number {
  if (totalPerDesktopMs <= 0) return 0;
  /* 单连接过长容易被上游会话策略或页面刷新打断，统一限制在 10 分钟内。 */
  const maxChunkMs = 10 * 60_000;
  if (desktopCount <= 1 || keepaliveIntervalMs <= 0) {
    return Math.min(totalPerDesktopMs, maxChunkMs);
  }
  const gapBudget = Math.floor(keepaliveIntervalMs / (desktopCount - 1)) - 60_000;
  return Math.min(totalPerDesktopMs, maxChunkMs, Math.max(60_000, gapBudget));
}

export function tokenTaskNeedsAction(
  task: Pick<TokenTask, "taskDefId" | "canReceive" | "status">,
): boolean {
  if (task.status === 3) return false;
  const kind = tokenTaskKind(task.taskDefId);
  if (kind === "daily") return task.canReceive;
  if (kind === "weekly") return task.canReceive && task.status !== 2;
  return false;
}

export function tokenTaskIsComplete(
  task: Pick<TokenTask, "taskDefId" | "canReceive" | "status">,
): boolean {
  if (task.status === 3) return false;
  const kind = tokenTaskKind(task.taskDefId);
  if (kind === "daily") return !task.canReceive;
  if (kind === "weekly") return task.status === 2;
  return false;
}

/** Token 面板按每日签到判断；连续 7 天奖励不影响当天是否完成。 */
export function tokenDailyTasksComplete(tasks: readonly TokenTask[]): boolean {
  const dailyTasks = tasks.filter((task) => task.taskDefId === TOKEN_DAILY_TASK_ID && task.status !== 3);
  return dailyTasks.length > 0 && dailyTasks.every(tokenTaskIsComplete);
}
