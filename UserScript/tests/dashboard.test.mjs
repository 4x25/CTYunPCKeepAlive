import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.includes("/UserScript/src/") && specifier.startsWith(".") && !/\.[a-z]+$/i.test(specifier)) {
      return { url: new URL(`${specifier}.ts`, context.parentURL).href, shortCircuit: true };
    }
    return next(specifier, context);
  },
});
const {
  aggregatePointRows,
  formatTokenCount,
  normalizePointTask,
  normalizeTokenTask,
  normalizeTokenUsage,
  pointProgressPercent,
  pointProgressText,
  pointRewardText,
  pointTaskStatus,
  todayDone,
  tokenRewardText,
  tokenTaskProgress,
  tokenTaskStatus,
  tokenUsageRatio,
  tokenUsageText,
} = await import("../src/utils/task-summary.ts");
const { upstreamMessage } = await import("../src/utils/errors.ts");

test("积分按类型聚合，过滤即将过期的行", () => {
  const groups = aggregatePointRows([
    { pointType: 10, pointTypeName: "专属积分", points: 5 },
    { pointType: 1, pointTypeName: "通用积分", points: "100" },
    { pointType: 1, pointTypeName: "通用积分", points: 20 },
    { pointType: 1, pointTypeName: "通用积分", points: 999, willOutDate: 123 },
  ]);
  assert.deepEqual(groups, [
    { pointType: 1, pointTypeName: "通用积分", points: 120 },
    { pointType: 10, pointTypeName: "专属积分", points: 5 },
  ]);
});

test("积分任务优先使用 pointsList，缺失时从 points JSON 兜底", () => {
  const rich = normalizePointTask({
    taskDefId: 1003,
    taskDefName: "使用1小时",
    taskCalendarType: 5,
    pointsList: [{ type: 1, typeDesc: "通用积分", value: 100 }],
    currentProgress: 182,
    totalProgress: 3600,
    status: 0,
    isDisplayProgress: null,
  });
  assert.equal(rich.taskDefName, "使用1小时");
  assert.equal(rich.totalProgress, 3600);
  assert.equal(rich.isDisplayProgress, null);
  assert.deepEqual(rich.pointsList, [{ type: 1, typeDesc: "通用积分", value: 100 }]);

  const fallback = normalizePointTask({
    taskDefId: 1002,
    points: '{"1":100}',
    totalProgress: 0,
    status: 2,
  });
  assert.equal(fallback.taskDefName, "任务 1002");
  assert.equal(fallback.totalProgress, 1);
  assert.deepEqual(fallback.pointsList, [{ type: 1, typeDesc: "通用积分", value: 100 }]);
});

test("奖励与进度文案覆盖时长、布尔和明确不展示三种情况", () => {
  const task = normalizePointTask({
    taskDefId: 1003,
    taskDefName: "使用1小时",
    pointsList: [{ type: 1, typeDesc: "通用积分", value: 100 }],
    currentProgress: 182,
    totalProgress: 3600,
    status: 0,
  });
  assert.equal(pointRewardText(task), "100 通用积分");
  assert.equal(pointProgressText(task), "3分2秒 / 1小时");
  assert.equal(pointProgressPercent(task), 5);

  const loginDays = normalizePointTask({
    taskDefId: 1104,
    pointsList: [{ type: 1, typeDesc: "通用积分", value: 50 }],
    currentProgress: 2,
    totalProgress: 3,
    status: 0,
  });
  assert.equal(pointProgressText(loginDays), "2 / 3 天");

  const hidden = normalizePointTask({
    taskDefId: 1101,
    pointsList: [{ type: 10, typeDesc: "专属积分", value: 50 }],
    totalProgress: 1,
    currentProgress: 0,
    status: 1,
    isDisplayProgress: false,
  });
  assert.equal(pointProgressText(hidden), "—");
  assert.equal(pointProgressPercent(hidden), 0);
  assert.deepEqual(pointTaskStatus(hidden), { label: "待领取", color: "processing" });
});

test("Token 用量与万/亿展示", () => {
  assert.equal(formatTokenCount(0), "0");
  assert.equal(formatTokenCount(12_345), "1.23万");
  assert.equal(formatTokenCount(200_000), "20万");
  assert.equal(formatTokenCount(100_000_000), "1亿");
  const usage = normalizeTokenUsage({ totalTokens: "55000000", usedTokens: 30000000 });
  assert.deepEqual(usage, {
    totalTokens: 55000000,
    usedTokens: 30000000,
    expTokens: 0,
    remainTokens: 25000000,
  });
  assert.equal(tokenUsageText(usage), "已消耗 3000万 / 共 5500万");
  assert.equal(tokenUsageRatio(usage), 30000000 / 55000000);
  const expiring = normalizeTokenUsage({ totalTokens: 1000, usedTokens: 200, expTokens: 300 });
  assert.equal(expiring.remainTokens, 800, "缺少 remainTokens 时与 Token 中心一致，只扣已消耗");
});

test("Token 任务进度区分每日签到与连续 7 天", () => {
  const daily = normalizeTokenTask({
    taskDefId: 3001,
    taskDefName: "每日签到",
    pointsList: [{ type: 600, typeDesc: "TOKEN通用积分", value: 200000 }],
    currentProgress: 6,
    totalProgress: 7,
    status: 0,
    isDisplayProgress: 1,
    canReceive: false,
    isSatisfiedCondition: true,
    receiveProgressMap: { 1: 1, 2: 1, 3: 1, 4: 1, 5: 1, 6: 1, 7: 0 },
  });
  assert.equal(tokenRewardText(daily), "+20万 Token");
  assert.deepEqual(tokenTaskProgress(daily), { current: 1, total: 1, ratio: 1 });
  assert.deepEqual(tokenTaskStatus(daily), { label: "已完成", color: "success" });

  const pendingDaily = normalizeTokenTask({
    ...{
      taskDefId: 3001,
      pointsList: [{ type: 600, typeDesc: "TOKEN通用积分", value: 200000 }],
      currentProgress: 6,
      totalProgress: 7,
      status: 0,
      canReceive: true,
      isSatisfiedCondition: true,
      receiveProgressMap: { 1: 1, 2: 1, 3: 1, 4: 1, 5: 1, 6: 1, 7: 0 },
    },
  });
  assert.deepEqual(tokenTaskProgress(pendingDaily), { current: 0, total: 1, ratio: 0 });
  assert.deepEqual(tokenTaskStatus(pendingDaily), { label: "可签到", color: "processing" });

  const pendingAgain = { ...pendingDaily, status: 2 };
  assert.deepEqual(tokenTaskProgress(pendingAgain), { current: 0, total: 1, ratio: 0 });
  assert.deepEqual(tokenTaskStatus(pendingAgain), { label: "可签到", color: "processing" });

  const weekly = normalizeTokenTask({
    taskDefId: 3002,
    taskDefName: "连续7天签到",
    pointsList: [{ type: 600, typeDesc: "TOKEN通用积分", value: 1000000 }],
    currentProgress: 6,
    totalProgress: 7,
    status: 0,
    canReceive: false,
    isSatisfiedCondition: true,
    receiveProgressMap: { 1: 1, 2: 1, 3: 1, 4: 1, 5: 1, 6: 1, 7: 0 },
  });
  assert.equal(tokenRewardText(weekly), "+100万 Token");
  assert.deepEqual(tokenTaskProgress(weekly), { current: 6, total: 7, ratio: 6 / 7 });
  assert.deepEqual(tokenTaskStatus(weekly), { label: "未达标", color: "warning" });

  const expired = normalizeTokenTask({ taskDefId: 3002, status: 3, totalProgress: 7 });
  assert.deepEqual(tokenTaskStatus(expired), { label: "已失效", color: "warning" });
});

test("Token 任务缺少 totalProgress 时仍按 7 天签到周期兜底", () => {
  const daily = normalizeTokenTask({
    taskDefId: 3001,
    currentProgress: 6,
    status: 0,
    canReceive: false,
    receiveProgressMap: { 6: 1 },
  });
  assert.equal(daily.totalProgress, 0);
  assert.deepEqual(tokenTaskProgress(daily), { current: 1, total: 1, ratio: 1 });

  const weekly = normalizeTokenTask({
    taskDefId: 3002,
    currentProgress: 6,
    status: 0,
    receiveProgressMap: { 6: 1 },
  });
  assert.equal(weekly.totalProgress, 0);
  assert.deepEqual(tokenTaskProgress(weekly), { current: 6, total: 7, ratio: 6 / 7 });
});

test("今日完成度只统计每日、非失效任务", () => {
  assert.deepEqual(todayDone([]), { done: 0, total: 0, ratio: 0 });
  const tasks = [
    { status: 2, taskCalendarType: 5 },
    { status: 1, taskCalendarType: 5 },
    { status: 2, taskCalendarType: 5 },
    { status: 2, taskCalendarType: 5 },
    { status: 3, taskCalendarType: 5 },
    { status: 2, taskCalendarType: 3 },
  ];
  assert.deepEqual(todayDone(tasks), { done: 3, total: 4, ratio: 3 / 4 });
});

test("上游错误文案合并空白并限制长度", () => {
  assert.equal(upstreamMessage("  a\nb  ", "fallback"), "a b");
  assert.equal(upstreamMessage("x".repeat(300), "fallback").length, 200);
  assert.equal(upstreamMessage(undefined, "fallback"), "fallback");
});