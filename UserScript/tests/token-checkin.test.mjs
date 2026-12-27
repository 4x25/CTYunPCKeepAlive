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
  planDailyCheckin,
  planStreakCheckin,
  runTokenCheckin,
} = await import("../src/utils/token-checkin.ts");

const task = (overrides = {}) => ({
  taskDefId: 3001,
  taskDefName: "每日签到",
  taskCalendarType: 5,
  pointsList: [{ type: 600, typeDesc: "TOKEN通用积分", value: 100_000 }],
  currentProgress: 0,
  totalProgress: 7,
  status: 0,
  isDisplayProgress: null,
  canReceive: true,
  isSatisfiedCondition: false,
  receiveProgressMap: {},
  taskSort: 1,
  ...overrides,
});

const streak = (overrides = {}) => task({
  taskDefId: 3002,
  taskDefName: "连续7天签到",
  pointsList: [{ type: 600, typeDesc: "TOKEN通用积分", value: 1_000_000 }],
  currentProgress: 7,
  status: 1,
  canReceive: true,
  receiveProgressMap: { 1: 1, 2: 1, 3: 1, 4: 1, 5: 1, 6: 1, 7: 1 },
  taskSort: 2,
  ...overrides,
});

const io = (state) => ({
  readTasks: async () => {
    state.reads += 1;
    return state.tasks;
  },
  receive: async (taskDefId, progress) => {
    state.calls.push([taskDefId, progress]);
    if (state.onReceive) await state.onReceive(taskDefId, progress);
  },
  sleep: async () => {},
  log: (message) => {
    state.logs.push(message);
  },
});

test("每日签到以 canReceive 为准，连续奖励以 canReceive + status 为准", () => {
  assert.deepEqual(planDailyCheckin([task()]), {
    kind: "claim",
    progress: 0,
    credit: 100_000,
    streak: 0,
  });
  assert.equal(planDailyCheckin([task({ canReceive: false })]).kind, "done");
  assert.equal(planDailyCheckin([streak()]).kind, "inactive");
  assert.equal(planDailyCheckin([task({ status: 2, canReceive: true })]).kind, "claim");

  assert.deepEqual(planStreakCheckin([streak()]), {
    kind: "claim",
    progress: 7,
    credit: 1_000_000,
    streak: 7,
  });
  assert.equal(planStreakCheckin([streak({ canReceive: false })]).kind, "none");
  assert.equal(planStreakCheckin([streak({ status: 2, canReceive: true })]).kind, "none");
  assert.equal(planStreakCheckin([task()]).kind, "none");
});

test("已失效的每日签到和连续奖励都不会发起领取", async () => {
  assert.equal(planDailyCheckin([task({ status: 3, canReceive: true })]).kind, "inactive");
  assert.equal(planStreakCheckin([streak({ status: 3, canReceive: true })]).kind, "none");

  const state = {
    tasks: [task({ status: 3, canReceive: true }), streak({ status: 3, canReceive: true })],
    calls: [],
    reads: 0,
    logs: [],
  };
  const outcome = await runTokenCheckin(io(state));
  assert.deepEqual(state.calls, []);
  assert.equal(outcome.outcome, "inactive");
  assert.match(outcome.message, /每日签到任务未下发/);
});

test("自动任务扫描传入已确认任务时，签到流程复用快照作为首次读取", async () => {
  const state = {
    tasks: [task({ canReceive: false, status: 2 })],
    calls: [],
    reads: 0,
    logs: [],
  };
  const outcome = await runTokenCheckin({
    ...io(state),
    initialTasks: state.tasks,
  }, { streak: false });

  assert.equal(outcome.outcome, "done");
  assert.equal(state.reads, 0);
});

test("每日签到后重新读取任务并领取刚达成的连续 7 天奖励", async () => {
  const state = {
    tasks: [task(), streak({ canReceive: false, status: 0 })],
    calls: [],
    reads: 0,
    logs: [],
    onReceive: async (taskDefId) => {
      if (taskDefId === 3001) {
        state.tasks = [task({ canReceive: false, status: 2 }), streak()];
      } else {
        state.tasks = [task({ canReceive: false, status: 2 }), streak({ status: 2 })];
      }
    },
  };
  const outcome = await runTokenCheckin(io(state));
  assert.deepEqual(state.calls, [[3001, 0], [3002, 7]]);
  assert.equal(state.reads, 2);
  assert.equal(outcome.outcome, "claimed");
  assert.equal(outcome.credit, 1_100_000);
  assert.match(outcome.message, /连续7天签到奖励/);
});

test("今日已签到时仍补领连续 7 天奖励", async () => {
  const state = {
    tasks: [task({ canReceive: false, status: 2 }), streak()],
    calls: [],
    reads: 0,
    logs: [],
  };
  const outcome = await runTokenCheckin(io(state));
  assert.deepEqual(state.calls, [[3002, 7]]);
  assert.equal(outcome.outcome, "claimed");
  assert.equal(outcome.credit, 1_000_000);
  assert.match(outcome.message, /今日已签到/);
});

test("每日签到关闭时只领取连续 7 天奖励", async () => {
  const state = {
    tasks: [task(), streak()],
    calls: [],
    reads: 0,
    logs: [],
  };
  const outcome = await runTokenCheckin(io(state), { daily: false, streak: true });
  assert.deepEqual(state.calls, [[3002, 7]]);
  assert.equal(outcome.outcome, "claimed");
  assert.match(outcome.message, /连续7天签到奖励/);
  assert.doesNotMatch(outcome.message, /今日已签到/);
});

test("连续 7 天奖励关闭时只完成每日签到", async () => {
  const state = {
    tasks: [task(), streak()],
    calls: [],
    reads: 0,
    logs: [],
  };
  const outcome = await runTokenCheckin(io(state), { daily: true, streak: false });
  assert.deepEqual(state.calls, [[3001, 0]]);
  assert.equal(outcome.outcome, "claimed");
  assert.match(outcome.message, /签到成功/);
});

test("每日签到被拒后复查已签到按完成处理", async () => {
  const state = {
    tasks: [task()],
    calls: [],
    reads: 0,
    logs: [],
    onReceive: async () => {
      state.tasks = [task({ canReceive: false, status: 2 })];
      throw new Error("重复签到");
    },
  };
  const outcome = await runTokenCheckin(io(state), { streak: false });
  assert.deepEqual(state.calls, [[3001, 0]]);
  assert.equal(outcome.outcome, "done");
  assert.equal(outcome.message, "今日已签到");
});

test("每日签到成功但连续奖励领取失败时保留已到手结果", async () => {
  const state = {
    tasks: [task(), streak()],
    calls: [],
    reads: 0,
    logs: [],
    onReceive: async (taskDefId) => {
      if (taskDefId === 3001) {
        state.tasks = [task({ canReceive: false, status: 2 }), streak()];
        return;
      }
      throw new Error("网络请求失败");
    },
  };
  const outcome = await runTokenCheckin(io(state));
  assert.equal(outcome.outcome, "claimed");
  assert.equal(outcome.credit, 100_000);
  assert.match(outcome.message, /连续7天签到奖励领取失败/);
});

test("每日签到失败但连续奖励领取成功时仍报告失败", async () => {
  const state = {
    tasks: [task(), streak()],
    calls: [],
    reads: 0,
    logs: [],
    onReceive: async (taskDefId) => {
      if (taskDefId === 3001) throw new Error("网络请求失败");
    },
  };
  const outcome = await runTokenCheckin(io(state));
  assert.deepEqual(state.calls, [[3001, 0], [3002, 7]]);
  assert.equal(outcome.outcome, "failed");
  assert.match(outcome.message, /每日签到失败/);
});

test("连续奖励领取报错但复查已领取时保留原有结果", async () => {
  const state = {
    tasks: [task({ canReceive: false, status: 2 }), streak()],
    calls: [],
    reads: 0,
    logs: [],
    onReceive: async (taskDefId) => {
      if (taskDefId !== 3002) return;
      state.tasks = [task({ canReceive: false, status: 2 }), streak({ status: 2 })];
      throw new Error("重复领取");
    },
  };
  const outcome = await runTokenCheckin(io(state));
  assert.equal(outcome.outcome, "done");
  assert.equal(outcome.message, "今日已签到");
  assert.match(state.logs[0], /已不在可领取状态/);
});
