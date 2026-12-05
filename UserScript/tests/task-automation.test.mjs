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
  pointTaskIsComplete,
  pointTaskKey,
  pointTaskKind,
  pointTaskNeedsAction,
  tokenTaskIsComplete,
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

test("任务目录按 ID 映射并区分浏览器可执行能力", () => {
  assert.equal(pointTaskKind(1002), "login");
  assert.equal(pointTaskKind(1003), "duration");
  assert.equal(pointTaskKind(1105), "duration");
  assert.equal(pointTaskKind(1004), "chat");
  assert.equal(pointTaskKind(1102), "chat");
  assert.equal(pointTaskKind(9999), null);
  assert.equal(pointTaskKey(1002), "point:1002");
  assert.equal(tokenTaskKey(3001), "token:3001");

  assert.equal(pointTaskCanRun(1002, false), true);
  assert.equal(pointTaskCanRun(1003, false), true);
  assert.equal(pointTaskCanRun(1004, false), false);
  assert.equal(pointTaskCanRun(1004, true), true);
  assert.equal(pointTaskCanRun(9999, true), false);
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
