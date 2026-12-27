import type {
  PointTask,
  PointTypeTotal,
  TaskReward,
  TaskStatus,
  TokenSnapshot,
  TokenSummary,
  TokenTask,
} from "../types/dashboard";

/** 积分中心未下发 pointsList 时，用 points JSON 兜底补文案 */
const POINT_TYPE_NAMES: Record<number, string> = {
  1: "通用积分",
  10: "专属积分",
  20: "九江专属积分",
  500: "云智手机通用积分",
  600: "Token",
};

/** 时长型任务：单位秒 */
export const DURATION_TASK_IDS = [1003, 1105, 1106] as const;

/** 按天计数的任务（连续登录） */
export const DAY_TASK_IDS = [1104] as const;

/** 云智助手 Token 每日签到任务 */
export const TOKEN_DAILY_TASK_ID = 3001;
/** 云智助手 Token 连续 7 天签到任务 */
export const TOKEN_WEEKLY_TASK_ID = 3002;

function toNumber(value: unknown): number | null {
  if (value == null || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function toStringValue(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function clampStatus(value: number | null): TaskStatus {
  return value === 1 || value === 2 || value === 3 ? value : 0;
}

function normalizeDisplayProgress(value: unknown): boolean | null {
  if (value === false || value === 0) return false;
  if (value == null) return null;
  return true;
}

export interface RawTaskReward {
  type?: unknown;
  typeDesc?: unknown;
  value?: unknown;
}

export interface RawPointRow {
  pointType?: unknown;
  pointTypeName?: unknown;
  points?: unknown;
  willOutDate?: unknown;
}

export interface RawPointTask {
  taskDefId?: unknown;
  taskDefName?: unknown;
  taskCalendarType?: unknown;
  points?: unknown;
  pointsList?: unknown;
  currentProgress?: unknown;
  totalProgress?: unknown;
  status?: unknown;
  isDisplayProgress?: unknown;
}

export interface RawTokenTask extends RawPointTask {
  canReceive?: unknown;
  isSatisfiedCondition?: unknown;
  receiveProgressMap?: unknown;
  taskSort?: unknown;
}

export interface RawTokenUsage {
  totalTokens?: unknown;
  usedTokens?: unknown;
  expTokens?: unknown;
  remainTokens?: unknown;
}

function normalizeRewards(value: unknown, fallbackTypeDesc = "积分"): TaskReward[] {
  if (!Array.isArray(value)) return [];
  const rewards: TaskReward[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const raw = item as RawTaskReward;
    const type = toNumber(raw.type);
    const amount = toNumber(raw.value);
    if (type == null || amount == null) continue;
    rewards.push({
      type,
      typeDesc: toStringValue(raw.typeDesc) || POINT_TYPE_NAMES[type] || fallbackTypeDesc,
      value: amount,
    });
  }
  return rewards;
}

function rewardsFromPointsJson(value: unknown, fallbackTypeDesc: string): TaskReward[] {
  if (typeof value !== "string" || !value) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];
    return Object.entries(parsed as Record<string, unknown>).flatMap(([key, amount]) => {
      const type = toNumber(key);
      const value = toNumber(amount);
      if (type == null || value == null) return [];
      return [{ type, typeDesc: POINT_TYPE_NAMES[type] || fallbackTypeDesc, value }];
    });
  } catch {
    return [];
  }
}

/** 积分概览：过滤「即将过期」行并按 pointType 分组累加。 */
export function aggregatePointRows(rows: readonly RawPointRow[]): PointTypeTotal[] {
  const grouped = new Map<number, PointTypeTotal>();
  for (const row of rows) {
    if (row.willOutDate) continue;
    const pointType = toNumber(row.pointType);
    const points = toNumber(row.points);
    if (pointType == null || points == null) continue;
    const hit = grouped.get(pointType);
    if (hit) hit.points += points;
    else {
      grouped.set(pointType, {
        pointType,
        pointTypeName: toStringValue(row.pointTypeName) || POINT_TYPE_NAMES[pointType] || "积分",
        points,
      });
    }
  }
  return [...grouped.values()].sort((a, b) => a.pointType - b.pointType);
}

export function normalizePointTask(raw: RawPointTask): PointTask | null {
  const taskDefId = toNumber(raw.taskDefId);
  if (taskDefId == null) return null;
  const rewards = normalizeRewards(raw.pointsList);
  if (!rewards.length) rewards.push(...rewardsFromPointsJson(raw.points, "积分"));
  const totalProgress = toNumber(raw.totalProgress);
  return {
    taskDefId,
    taskDefName: toStringValue(raw.taskDefName) || `任务 ${taskDefId}`,
    taskCalendarType: toNumber(raw.taskCalendarType) ?? 5,
    pointsList: rewards,
    currentProgress: toNumber(raw.currentProgress) ?? 0,
    totalProgress: totalProgress == null || totalProgress <= 0 ? 1 : totalProgress,
    status: clampStatus(toNumber(raw.status)),
    isDisplayProgress: normalizeDisplayProgress(raw.isDisplayProgress),
  };
}

export function normalizeTokenUsage(raw: RawTokenUsage): TokenSummary {
  const totalTokens = Math.max(0, toNumber(raw.totalTokens) ?? 0);
  const usedTokens = Math.max(0, toNumber(raw.usedTokens) ?? 0);
  const expTokens = Math.max(0, toNumber(raw.expTokens) ?? 0);
  const remainRaw = toNumber(raw.remainTokens);
  return {
    totalTokens,
    usedTokens,
    expTokens,
    /* 与 Token 中心 z3 兜底一致：缺少 remainTokens 时只扣已消耗，不再扣即将过期量 */
    remainTokens: Math.max(0, remainRaw == null ? totalTokens - usedTokens : remainRaw),
  };
}

export function normalizeTokenTask(raw: RawTokenTask): TokenTask | null {
  const taskDefId = toNumber(raw.taskDefId);
  if (taskDefId == null) return null;
  const rewards = normalizeRewards(raw.pointsList, "Token");
  if (!rewards.length) rewards.push(...rewardsFromPointsJson(raw.points, "Token"));
  const progressMap: Record<string, number> = {};
  if (raw.receiveProgressMap && typeof raw.receiveProgressMap === "object" && !Array.isArray(raw.receiveProgressMap)) {
    for (const [key, value] of Object.entries(raw.receiveProgressMap as Record<string, unknown>)) {
      const checked = toNumber(value);
      if (checked != null) progressMap[key] = checked;
    }
  }
  const totalProgress = toNumber(raw.totalProgress);
  return {
    taskDefId,
    taskDefName: toStringValue(raw.taskDefName) || `任务 ${taskDefId}`,
    taskCalendarType: toNumber(raw.taskCalendarType) ?? 5,
    pointsList: rewards,
    currentProgress: toNumber(raw.currentProgress) ?? 0,
    /* 0 表示上游未下发总量；进度函数再按签到 map / 每日 7 天兜底 */
    totalProgress: totalProgress == null || totalProgress <= 0 ? 0 : totalProgress,
    status: clampStatus(toNumber(raw.status)),
    isDisplayProgress: normalizeDisplayProgress(raw.isDisplayProgress),
    canReceive: raw.canReceive === true,
    isSatisfiedCondition: raw.isSatisfiedCondition === true,
    receiveProgressMap: progressMap,
    taskSort: toNumber(raw.taskSort) ?? 0,
  };
}

export function sortTokenTasks(tasks: TokenTask[]): TokenTask[] {
  return [...tasks].sort((a, b) => a.taskSort - b.taskSort || a.taskDefId - b.taskDefId);
}

/** 积分数字：千分位，避免长数字难读 */
export function formatPointNumber(value: number): string {
  return Number.isFinite(value) ? value.toLocaleString("en-US") : "0";
}

/** Token 数量：按「万 / 亿」压缩，去掉多余小数（200000 → 20万） */
export function formatTokenCount(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0";
  const trim = (number: number) => number.toFixed(2).replace(/\.?0+$/, "");
  if (value >= 100_000_000) return `${trim(value / 100_000_000)}亿`;
  if (value >= 10_000) return `${trim(value / 10_000)}万`;
  return value.toLocaleString("en-US");
}

export function formatDuration(value: number): string {
  const total = Math.max(0, Math.floor(value));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) return minutes > 0 ? `${hours}小时${minutes}分` : `${hours}小时`;
  if (minutes > 0) return seconds > 0 ? `${minutes}分${seconds}秒` : `${minutes}分`;
  return `${seconds}秒`;
}

export function sumRewards(task: { pointsList: TaskReward[] }): number {
  return task.pointsList.reduce((sum, item) => sum + item.value, 0);
}

export function pointRewardText(task: Pick<PointTask, "pointsList">): string {
  if (!task.pointsList.length) return "—";
  return task.pointsList.map((item) => `${formatPointNumber(item.value)} ${item.typeDesc}`).join(" + ");
}

export function tokenRewardText(task: Pick<TokenTask, "pointsList">): string {
  return `+${formatTokenCount(sumRewards(task))} Token`;
}

export function isDurationTask(taskDefId: number): boolean {
  return (DURATION_TASK_IDS as readonly number[]).includes(taskDefId);
}

export function isDayTask(taskDefId: number): boolean {
  return (DAY_TASK_IDS as readonly number[]).includes(taskDefId);
}

export function pointProgressText(task: PointTask): string {
  if (task.isDisplayProgress === false) return "—";
  if (isDurationTask(task.taskDefId)) {
    return `${formatDuration(task.currentProgress)} / ${formatDuration(task.totalProgress)}`;
  }
  if (isDayTask(task.taskDefId)) {
    return `${formatPointNumber(task.currentProgress)} / ${formatPointNumber(task.totalProgress)} 天`;
  }
  return `${formatPointNumber(task.currentProgress)} / ${formatPointNumber(task.totalProgress)}`;
}

export function pointProgressPercent(task: PointTask): number {
  if (task.isDisplayProgress === false || task.totalProgress <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((task.currentProgress / task.totalProgress) * 100)));
}

export interface TokenTaskProgress {
  current: number;
  total: number;
  ratio: number;
}

export function tokenTaskProgress(task: TokenTask): TokenTaskProgress {
  if (task.taskDefId === TOKEN_DAILY_TASK_ID) {
    /* canReceive=true 表示今天还没签到；不能再用 currentProgress 判断，否则会把昨天当成今天 */
    if (task.canReceive) return { current: 0, total: 1, ratio: 0 };
    if (task.status === 2) return { current: 1, total: 1, ratio: 1 };
    const days = task.totalProgress > 1 ? task.totalProgress : 7;
    const day = Math.max(1, Math.min(days, task.currentProgress || 1));
    const checked = task.receiveProgressMap[String(day)] === 1;
    return { current: checked ? 1 : 0, total: 1, ratio: checked ? 1 : 0 };
  }
  const total = task.totalProgress > 0
    ? task.totalProgress
    : task.taskDefId === TOKEN_WEEKLY_TASK_ID
      ? 7
      : Math.max(1, Object.keys(task.receiveProgressMap).length || 1);
  const checked = Object.values(task.receiveProgressMap).filter((value) => value === 1).length;
  const current = Math.max(0, Math.min(total, Math.max(task.currentProgress, checked)));
  return { current, total, ratio: total ? current / total : 0 };
}

export function tokenTaskProgressText(task: TokenTask): string {
  if (task.isDisplayProgress === false) return "—";
  const { current, total } = tokenTaskProgress(task);
  return `${current} / ${total} 天`;
}

export function tokenTaskProgressPercent(task: TokenTask): number {
  if (task.isDisplayProgress === false) return 0;
  return Math.round(tokenTaskProgress(task).ratio * 100);
}

export interface StatusBadge {
  label: string;
  color: "default" | "processing" | "success" | "warning" | "error";
}

export function pointTaskStatus(task: PointTask): StatusBadge {
  const map: Record<TaskStatus, StatusBadge> = {
    0: { label: "未完成", color: "default" },
    1: { label: "待领取", color: "processing" },
    2: { label: "已完成", color: "success" },
    3: { label: "已失效", color: "warning" },
  };
  return map[task.status] ?? map[0];
}

export function tokenTaskStatus(task: TokenTask): StatusBadge {
  if (task.status === 3) return { label: "已失效", color: "warning" };
  if (task.taskDefId === TOKEN_DAILY_TASK_ID) {
    /* 每日签到以 canReceive 为准；领取后 status=2 但进度可能仍指向昨天。 */
    if (task.canReceive) return { label: "可签到", color: "processing" };
    if (task.status === 1) return { label: "待领取", color: "processing" };
    return task.isSatisfiedCondition || task.status === 2
      ? { label: "已完成", color: "success" }
      : { label: "未完成", color: "default" };
  }
  if (task.status === 2) return { label: "已完成", color: "success" };
  if (task.status === 1) return { label: "待领取", color: "processing" };
  if (task.canReceive) return { label: "可领取", color: "processing" };
  return { label: "未达标", color: "warning" };
}

export function pointCycleLabel(taskCalendarType: number): string | null {
  const map: Record<number, string> = {
    5: "每日",
    3: "每周",
    2: "每月",
    1: "每年",
    0: "长期",
  };
  return map[taskCalendarType] ?? null;
}

export function todayDone(tasks: readonly {
  status: TaskStatus;
  taskCalendarType?: number;
}[]): { done: number; total: number; ratio: number } {
  /* 「今日」只统计每日任务；失效任务不进入分母，避免永远无法到 100% */
  const relevant = tasks.filter(
    (task) => (task.taskCalendarType === undefined || task.taskCalendarType === 5) && task.status !== 3,
  );
  const done = relevant.filter((task) => task.status === 2).length;
  const total = relevant.length;
  return { done, total, ratio: total ? done / total : 0 };
}

export function tokenUsageRatio(token: TokenSummary): number {
  if (!token.totalTokens) return 0;
  return Math.max(0, Math.min(1, token.usedTokens / token.totalTokens));
}

export function tokenUsageText(token: TokenSummary): string {
  return `已消耗 ${formatTokenCount(token.usedTokens)} / 共 ${formatTokenCount(token.totalTokens)}`;
}

export function formatUpdatedTime(timestamp: number): string {
  if (!timestamp) return "—";
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "—";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** 空快照：请求失败时保留页面结构 */
export function emptyTokenSnapshot(): TokenSnapshot {
  return {
    token: { totalTokens: 0, usedTokens: 0, expTokens: 0, remainTokens: 0 },
    tasks: [],
    updatedDate: 0,
    tasksAvailable: false,
  };
}
