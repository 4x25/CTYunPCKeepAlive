/**
 * 云智助手 Token 任务：每日签到 + 连续 7 天奖励领取。
 *
 * 流程与 magpie-provider-eaichat 的 checkin 实现保持一致：
 * - 每日签到以 canReceive 为准（领取后 status 变为 2）；
 * - 连续 7 天奖励领取后 canReceive 仍可能为 true，必须同时检查 status；
 * - 每日签到会推进连续签到进度，领取成功后要重新拉取任务再判断。
 */
import type { TokenTask } from "../types/dashboard";
import {
  TOKEN_DAILY_TASK_ID,
  TOKEN_WEEKLY_TASK_ID,
  sumRewards,
} from "./task-summary";

const RECEIVED_STATUS = 2;
/** 签到后复查失败时的重试间隔（出网 DNS 经常抖动）。 */
const RECHECK_DELAY_MS = 500;

export type TokenCheckinOutcome =
  | { outcome: "claimed"; credit: number; streak: number; message: string }
  | { outcome: "done" | "inactive" | "failed"; message: string };

export type TokenCheckinPlan =
  | { kind: "claim"; progress: number; credit: number; streak: number }
  | { kind: "done" }
  | { kind: "inactive" };

export type TokenStreakPlan =
  | { kind: "claim"; progress: number; credit: number; streak: number }
  | { kind: "none" };

export interface TokenCheckinOptions {
  daily?: boolean;
  streak?: boolean;
}

export interface TokenCheckinIo {
  readTasks: () => Promise<TokenTask[]>;
  initialTasks?: TokenTask[];
  receive: (taskDefId: number, progress: number) => Promise<void>;
  sleep?: (ms: number) => Promise<void>;
  log?: (message: string) => void;
}

function errorText(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error);
}

function checkedDays(task: TokenTask): number {
  return Object.values(task.receiveProgressMap).filter((value) => value === 1).length;
}

function streakOf(tasks: TokenTask[]): TokenTask | undefined {
  return tasks.find((task) => task.taskDefId === TOKEN_WEEKLY_TASK_ID);
}

function streakClaimable(task: TokenTask): boolean {
  return task.status !== 3 && task.canReceive && task.status !== RECEIVED_STATUS;
}

export function planDailyCheckin(tasks: TokenTask[]): TokenCheckinPlan {
  const daily = tasks.find((task) => task.taskDefId === TOKEN_DAILY_TASK_ID);
  if (!daily || daily.status === 3) return { kind: "inactive" };
  if (!daily.canReceive) return { kind: "done" };
  return {
    kind: "claim",
    progress: daily.currentProgress,
    credit: sumRewards(daily),
    streak: checkedDays(daily),
  };
}

export function planStreakCheckin(tasks: TokenTask[]): TokenStreakPlan {
  const streak = streakOf(tasks);
  if (!streak || !streakClaimable(streak)) return { kind: "none" };
  return {
    kind: "claim",
    progress: streak.currentProgress,
    credit: sumRewards(streak),
    streak: checkedDays(streak),
  };
}

export function planToOutcome(plan: Exclude<TokenCheckinPlan, { kind: "claim" }>): TokenCheckinOutcome {
  switch (plan.kind) {
    case "done":
      return { outcome: "done", message: "今日已签到" };
    case "inactive":
      return { outcome: "inactive", message: "每日签到任务未下发（当前可能没有签到活动）" };
  }
}

export function claimedOf(credit: number, streak: number): TokenCheckinOutcome {
  return {
    outcome: "claimed",
    credit,
    streak,
    message: `签到成功，+${credit} Token（预计 1 分钟内到账）`,
  };
}

export function withStreakReward(
  outcome: TokenCheckinOutcome,
  reward: { credit: number; streak: number },
): TokenCheckinOutcome {
  const bonus = `连续7天签到奖励 +${reward.credit} Token`;
  switch (outcome.outcome) {
    case "claimed":
      return {
        outcome: "claimed",
        credit: outcome.credit + reward.credit,
        streak: Math.max(outcome.streak, reward.streak),
        message: `签到成功，+${outcome.credit + reward.credit} Token（含${bonus}，预计 1 分钟内到账）`,
      };
    case "done":
      return {
        outcome: "claimed",
        credit: reward.credit,
        streak: reward.streak,
        message: outcome.message
          ? `今日已签到；${bonus}，领取成功（预计 1 分钟内到账）`
          : `${bonus}，领取成功（预计 1 分钟内到账）`,
      };
    case "inactive":
      return {
        outcome: "claimed",
        credit: reward.credit,
        streak: reward.streak,
        message: `每日签到任务未下发；${bonus}，领取成功（预计 1 分钟内到账）`,
      };
    case "failed":
      /* 每日签到仍可重试，不能用 claimed 掩盖失败。 */
      return {
        outcome: "failed",
        message: `${bonus}，领取成功（预计 1 分钟内到账）；每日签到失败：${outcome.message}`,
      };
  }
}

export function withStreakFailure(outcome: TokenCheckinOutcome, why: string): TokenCheckinOutcome {
  switch (outcome.outcome) {
    case "claimed":
      return { ...outcome, message: `${outcome.message}；连续7天签到奖励领取失败：${why}` };
    case "done":
      return {
        outcome: "failed",
        message: outcome.message
          ? `今日已签到；连续7天签到奖励领取失败：${why}`
          : `连续7天签到奖励领取失败：${why}`,
      };
    case "inactive":
      return { outcome: "failed", message: `每日签到任务未下发；连续7天签到奖励领取失败：${why}` };
    case "failed":
      return { outcome: "failed", message: `${outcome.message}；连续7天签到奖励领取失败：${why}` };
  }
}

export function settleAfterRefused(tasks: TokenTask[], why: string): TokenCheckinOutcome {
  const daily = tasks.find((task) => task.taskDefId === TOKEN_DAILY_TASK_ID);
  if (daily && !daily.canReceive) {
    return { outcome: "done", message: "今日已签到" };
  }
  return { outcome: "failed", message: why };
}

function delay(io: TokenCheckinIo, ms: number): Promise<void> {
  return io.sleep
    ? io.sleep(ms)
    : new Promise<void>((resolve) => setTimeout(resolve, ms));
}

async function recheckTasks(io: TokenCheckinIo): Promise<TokenTask[]> {
  try {
    return await io.readTasks();
  } catch (first) {
    io.log?.(`连续7天签到奖励状态复查失败，稍后重试（${errorText(first)}）`);
    await delay(io, RECHECK_DELAY_MS);
    return await io.readTasks();
  }
}

export async function runTokenCheckin(
  io: TokenCheckinIo,
  options: TokenCheckinOptions = {},
): Promise<TokenCheckinOutcome> {
  const dailyEnabled = options.daily !== false;
  const streakEnabled = options.streak !== false;
  let tasks = io.initialTasks ?? await io.readTasks();
  let outcome: TokenCheckinOutcome;
  let dailyChanged = false;

  if (!dailyEnabled) {
    outcome = { outcome: "done", message: "" };
  } else {
    const plan = planDailyCheckin(tasks);
    if (plan.kind === "claim") {
      try {
        await io.receive(TOKEN_DAILY_TASK_ID, plan.progress);
        outcome = claimedOf(plan.credit, plan.streak);
        dailyChanged = true;
      } catch (error) {
        const why = errorText(error);
        const again = await io.readTasks().catch(() => null);
        if (again) {
          tasks = again;
          outcome = settleAfterRefused(again, why);
        } else {
          outcome = { outcome: "failed", message: why };
        }
      }
    } else {
      outcome = planToOutcome(plan);
    }
  }

  if (dailyChanged && streakEnabled) {
    try {
      tasks = await recheckTasks(io);
    } catch (error) {
      io.log?.(`连续7天签到奖励状态复查失败（${errorText(error)}）`);
    }
  }

  if (!streakEnabled) {
    return outcome.message
      ? outcome
      : { outcome: "done", message: "没有可执行的签到任务" };
  }

  const streak = planStreakCheckin(tasks);
  if (streak.kind !== "claim") {
    return outcome.message
      ? outcome
      : { outcome: "done", message: "暂无可领取的连续7天签到奖励" };
  }

  try {
    await io.receive(TOKEN_WEEKLY_TASK_ID, streak.progress);
    return withStreakReward(outcome, { credit: streak.credit, streak: streak.streak });
  } catch (error) {
    const why = errorText(error);
    const after = await io.readTasks().catch(() => null);
    const afterStreak = after ? streakOf(after) : undefined;
    if (afterStreak && !streakClaimable(afterStreak)) {
      io.log?.(`连续7天签到奖励领取返回错误，但任务已不在可领取状态（${why}）`);
      return outcome.message
        ? outcome
        : { outcome: "done", message: "连续7天签到奖励已领取" };
    }
    return withStreakFailure(outcome, why);
  }
}
