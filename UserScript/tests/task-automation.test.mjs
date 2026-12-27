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
  durationChunkMs,
  durationHoldMs,
  pointTaskCanRun,
  pointDailyTasksComplete,
  pointTaskIsComplete,
  pointTaskKey,
  pointTaskKind,
  pointTaskNeedsAction,
  taskSnapshotNeedsConfirmation,
  tokenTaskIsComplete,
  tokenDailyTasksComplete,
  tokenTaskKey,
  tokenTaskKind,
  tokenTaskNeedsAction,
} = await import("../src/utils/task-automation.ts");

const durationTask = (overrides = {}) => ({
  taskDefId: 1003,
  taskDefName: "使用1小时",
  taskCalendarType: 5,
  pointsList: [],
  currentProgress: 0,
  totalProgress: 3600,
  status: 0,
  isDisplayProgress: null,
  ...overrides,
});

const tokenTask = (overrides = {}) => ({
  taskDefId: 3001,
  taskDefName: "每日签到",
  taskCalendarType: 5,
  pointsList: [],
  currentProgress: 0,
  totalProgress: 7,
  status: 0,
  isDisplayProgress: null,
  canReceive: true,
  isSatisfiedCondition: false,
  receiveProgressMap: {},
  taskSort: 0,
  ...overrides,
});

test("任务目录按 ID 映射，浏览器与客户端均可执行 AI 对话", () => {
  assert.equal(pointTaskKind(1002), "login");
  assert.equal(pointTaskKind(1003), "duration");
  assert.equal(pointTaskKind(1105), "duration");
  assert.equal(pointTaskKind(1004), "chat");
  assert.equal(pointTaskKind(1102), "chat");
  assert.equal(pointTaskKind(9999), null);
  assert.equal(pointTaskKey(1002), "point:1002");
  assert.equal(tokenTaskKey(3001), "token:3001");

  assert.equal(pointTaskCanRun(1002), true);
  assert.equal(pointTaskCanRun(1003), true);
  assert.equal(pointTaskCanRun(1004), true);
  assert.equal(pointTaskCanRun(1102), true);
  assert.equal(pointTaskCanRun(9999), false);
});

test("积分任务完成与可执行状态覆盖状态、时长达标和未知任务", () => {
  assert.equal(pointTaskNeedsAction(durationTask()), true);
  assert.equal(pointTaskNeedsAction(durationTask({ status: 2 })), false);
  assert.equal(pointTaskNeedsAction(durationTask({ status: 1 })), false);
  assert.equal(pointTaskNeedsAction(durationTask({ currentProgress: 3600 })), false);
  assert.equal(pointTaskIsComplete(durationTask({ currentProgress: 3600 })), true);
  assert.equal(pointTaskIsComplete(durationTask({ status: 2 })), true);
  assert.equal(pointTaskIsComplete(durationTask({ status: 3, currentProgress: 3600 })), false);
  assert.equal(pointTaskIsComplete(durationTask({ currentProgress: 100 })), false);

  const login = durationTask({ taskDefId: 1002, totalProgress: 1, currentProgress: 1 });
  assert.equal(pointTaskIsComplete(login), false, "非时长任务不按进度判定完成");
  assert.equal(pointTaskNeedsAction(login), true);
});

test("时长任务按桌面数分摊剩余秒数并加一分钟容错", () => {
  assert.equal(durationHoldMs(durationTask(), 3), 1_260_000);
  assert.equal(durationHoldMs(durationTask({ currentProgress: 3000 }), 3), 260_000);
  assert.equal(durationHoldMs(durationTask({ currentProgress: 3600 }), 2), 61_000);
  assert.equal(durationHoldMs(durationTask(), 0), 0);
});

test("时长任务缺少 totalProgress 时按任务名兜底，无法识别则拒绝分摊", () => {
  const named = durationTask({
    taskDefId: 1105,
    taskDefName: "使用2小时",
    totalProgress: 1,
  });
  assert.equal(durationHoldMs(named, 1), 7_260_000);
  assert.equal(pointTaskIsComplete(named), false);

  const minutes = durationTask({
    taskDefId: 1106,
    taskDefName: "使用90分钟",
    totalProgress: 1,
  });
  assert.equal(durationHoldMs(minutes, 1), 5_460_000);

  const unknown = durationTask({ taskDefId: 1105, taskDefName: "时长任务", totalProgress: 1 });
  assert.equal(durationHoldMs(unknown, 2), 0);
});

test("轮转块长保证同一桌面两次连接间隔不超过正常续命间隔", () => {
  assert.equal(durationChunkMs(1_860_000, 1, 1_140_000), 600_000);
  assert.equal(durationChunkMs(1_860_000, 2, 1_140_000), 600_000);
  assert.equal(durationChunkMs(1_860_000, 3, 1_140_000), 510_000);
  assert.equal(durationChunkMs(300_000, 1, 1_140_000), 300_000);
  assert.equal(durationChunkMs(0, 3, 1_140_000), 0);
});

test("Token 任务可执行状态区分每日签到与连续 7 天奖励", () => {
  assert.equal(tokenTaskKind(3001), "daily");
  assert.equal(tokenTaskKind(3002), "weekly");
  assert.equal(tokenTaskKind(9999), null);

  assert.equal(tokenTaskNeedsAction(tokenTask()), true);
  assert.equal(tokenTaskNeedsAction(tokenTask({ status: 2, canReceive: true })), true);
  assert.equal(tokenTaskNeedsAction(tokenTask({ canReceive: false })), false);
  assert.equal(tokenTaskNeedsAction(tokenTask({ status: 3 })), false);

  const weekly = tokenTask({ taskDefId: 3002, status: 0, canReceive: true });
  assert.equal(tokenTaskNeedsAction(weekly), true);
  assert.equal(tokenTaskNeedsAction({ ...weekly, status: 2 }), false);
  assert.equal(tokenTaskNeedsAction({ ...weekly, canReceive: false }), false);

  assert.equal(tokenTaskIsComplete(tokenTask({ canReceive: false })), true);
  assert.equal(tokenTaskIsComplete({ ...weekly, status: 2 }), true);
  assert.equal(tokenTaskIsComplete({ ...weekly, status: 0, canReceive: false }), false);
  assert.equal(tokenTaskIsComplete(weekly), false);
});

test("每日任务全部完成后停止当天的面板自动刷新判断", () => {
  assert.equal(pointDailyTasksComplete([]), false, "没有任务数据时不能判定当天已完成");
  assert.equal(pointDailyTasksComplete([
    durationTask({ currentProgress: 3600 }),
    durationTask({ taskDefId: 1105, taskCalendarType: 3, currentProgress: 0 }),
  ]), true, "非每日任务不影响今日完成状态");
  assert.equal(pointDailyTasksComplete([
    durationTask({ currentProgress: 3600 }),
    durationTask({ taskDefId: 1002, taskDefName: "登录", currentProgress: 0, totalProgress: 1 }),
  ]), false, "仍有未完成的每日任务时继续刷新");

  assert.equal(tokenDailyTasksComplete([]), false, "没有每日签到数据时不能判定当天已完成");
  assert.equal(tokenDailyTasksComplete([
    tokenTask({ canReceive: false }),
    tokenTask({ taskDefId: 3002, taskDefName: "连续7天签到", canReceive: true }),
  ]), true, "连续 7 天奖励不影响今日签到完成状态");
  assert.equal(tokenDailyTasksComplete([tokenTask()]), false);
});

test("当天无待执行任务时复用快照，否则确认最新任务状态", () => {
  const today = new Date();
  const todaySnapshot = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 12).getTime();
  const yesterdaySnapshot = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1, 12).getTime();

  assert.equal(taskSnapshotNeedsConfirmation(todaySnapshot, false), false);
  assert.equal(taskSnapshotNeedsConfirmation(todaySnapshot, true), true);
  assert.equal(taskSnapshotNeedsConfirmation(todaySnapshot, false, false), true);
  assert.equal(taskSnapshotNeedsConfirmation(yesterdaySnapshot, false), true);
  assert.equal(taskSnapshotNeedsConfirmation(0, false), true);
});
