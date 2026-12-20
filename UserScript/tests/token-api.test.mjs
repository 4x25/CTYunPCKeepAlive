import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";

globalThis.__ensureCalls = 0;
globalThis.__ensureOptions = [];
globalThis.__invalidateCalls = 0;

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "./assistant") {
      return {
        url: "data:text/javascript,export const captureAssistantAccount = () => () => {}; export const ensureAssistantSession = async (options = {}) => { globalThis.__ensureCalls += 1; globalThis.__ensureOptions.push(options); }; export const invalidateAssistantSession = () => { globalThis.__invalidateCalls += 1; }; export const requestAssistantFrameJson = (path, params) => globalThis.__requestToken(undefined, path, params);",
        shortCircuit: true,
      };
    }
    if (specifier === "./logger") {
      return {
        url: "data:text/javascript,export const logger = { info() {}, warn() {}, error() {}, debug() {} };",
        shortCircuit: true,
      };
    }
    if (context.parentURL?.includes("/UserScript/src/") && specifier.startsWith(".") && !/\.[a-z]+$/i.test(specifier)) {
      return { url: new URL(`${specifier}.ts`, context.parentURL).href, shortCircuit: true };
    }
    return next(specifier, context);
  },
});

const { AssistantHttpError } = await import("../src/utils/assistant-response.ts");
const { fetchTokenSnapshot, fetchTokenTasks, receiveTokenTask } = await import("../src/utils/token-api.ts");

const usageBody = {
  resultCode: 0,
  data: { totalTokens: 1000, usedTokens: 200, expTokens: 300, remainTokens: 800 },
};
const tasksBody = {
  resultCode: 0,
  data: {
    code: 0,
    data: [
      {
        taskDefId: 3001,
        taskDefName: "每日签到",
        pointsList: [{ type: 600, typeDesc: "TOKEN通用积分", value: 200000 }],
        currentProgress: 6,
        totalProgress: 7,
        status: 0,
        canReceive: false,
        isSatisfiedCondition: true,
        receiveProgressMap: { 6: 1 },
        taskSort: 1,
      },
      {
        taskDefId: 3002,
        taskDefName: "连续7天签到",
        pointsList: [{ type: 600, typeDesc: "TOKEN通用积分", value: 1000000 }],
        currentProgress: 6,
        totalProgress: 7,
        status: 0,
        canReceive: false,
        isSatisfiedCondition: true,
        receiveProgressMap: { 6: 1 },
        taskSort: 2,
      },
    ],
  },
};

const state = { mode: "ok", calls: 0 };

function reset(mode) {
  state.mode = mode;
  state.calls = 0;
  globalThis.__ensureCalls = 0;
  globalThis.__ensureOptions = [];
  globalThis.__invalidateCalls = 0;
  globalThis.__requestToken = async (_win, path) => {
    state.calls += 1;
    if (state.mode === "auth" && state.calls <= 2) {
      throw new AssistantHttpError("unauthorized", "fixture auth", 401, true);
    }
    if (state.mode === "usage-null" && path.includes("usage")) {
      return { resultCode: 0, data: null };
    }
    if (state.mode === "usage-empty" && path.includes("usage")) {
      return { resultCode: 0, data: {} };
    }
    if (state.mode === "usage-fail" && path.includes("usage")) {
      throw new Error("fixture usage network");
    }
    if (state.mode === "tasks-fail" && path.includes("getTaskList")) {
      throw new Error("fixture task network");
    }
    if (state.mode === "tasks-business" && path.includes("getTaskList")) {
      return { resultCode: 0, data: { code: 500, msg: "fixture task business" } };
    }
    return path.includes("usage") ? usageBody : tasksBody;
  };
}

test("usage 为 null/空对象时按 0 展示，任务列表仍保留", async () => {
  reset("usage-null");
  const snapshot = await fetchTokenSnapshot();
  assert.deepEqual(snapshot.token, { totalTokens: 0, usedTokens: 0, expTokens: 0, remainTokens: 0 });
  assert.equal(snapshot.tasks.length, 2);
  assert.equal(snapshot.usageAvailable, true);
  assert.equal(snapshot.warning, null);

  reset("usage-empty");
  const empty = await fetchTokenSnapshot();
  assert.deepEqual(empty.token, { totalTokens: 0, usedTokens: 0, expTokens: 0, remainTokens: 0 });
  assert.equal(empty.tasks.length, 2);
  assert.equal(empty.usageAvailable, true);
});

test("usage 或 tasks 单侧失败时展示另一侧并给出部分数据提示", async () => {
  reset("usage-fail");
  const usageFailed = await fetchTokenSnapshot();
  assert.equal(usageFailed.token.totalTokens, 0);
  assert.equal(usageFailed.tasks.length, 2);
  assert.equal(usageFailed.usageAvailable, false);
  assert.match(usageFailed.warning, /用量获取失败/);

  reset("tasks-fail");
  const tasksFailed = await fetchTokenSnapshot();
  assert.equal(tasksFailed.token.remainTokens, 800);
  assert.equal(tasksFailed.tasks.length, 0);
  assert.equal(tasksFailed.usageAvailable, true);
  assert.match(tasksFailed.warning, /任务列表获取失败/);

  reset("tasks-business");
  const businessFailed = await fetchTokenSnapshot();
  assert.equal(businessFailed.token.totalTokens, 1000);
  assert.equal(businessFailed.tasks.length, 0);
  assert.equal(businessFailed.usageAvailable, true);
  assert.match(businessFailed.warning, /任务列表解析失败/);
});

test("401 会先失效助手绑定，再重新登录并重试一次", async () => {
  reset("auth");
  const snapshot = await fetchTokenSnapshot();
  assert.equal(snapshot.tasks.length, 2);
  assert.equal(globalThis.__ensureCalls, 2);
  assert.equal(globalThis.__ensureOptions[1].forceReset, true);
  assert.equal(globalThis.__invalidateCalls, 1);
  assert.equal(state.calls, 4);
});

test("Token 页的后台检查及 401 重登都保持静默，用户刷新可以主动恢复初始化", async () => {
  reset("auth");
  await fetchTokenSnapshot({ silent: true });
  assert.deepEqual(globalThis.__ensureOptions.map((options) => options.silent), [true, true]);
  reset("ok");
  await fetchTokenSnapshot({ silent: false, retryInitialization: true });
  assert.equal(globalThis.__ensureOptions[0].silent, false);
  assert.equal(globalThis.__ensureOptions[0].retryInitialization, true);
});

test("两侧都失败时不返回伪快照", async () => {
  reset("both-fail");
  globalThis.__requestToken = async () => {
    throw new Error("fixture both network");
  };
  await assert.rejects(fetchTokenSnapshot(), /fixture both network/);
});

test("只读取 Token 任务列表时也复用助手登录态", async () => {
  reset("ok");
  const tasks = await fetchTokenTasks();
  assert.equal(tasks.length, 2);
  assert.deepEqual(tasks.map((task) => task.taskDefId), [3001, 3002]);
  assert.equal(globalThis.__ensureCalls, 1);
});

test("签到请求携带 taskDefId / progress 并校验嵌套成功标记", async () => {
  reset("ok");
  let received;
  globalThis.__requestToken = async (_win, path, params) => {
    assert.match(path, /receivePointsV2/);
    received = params;
    return { resultCode: 0, data: { code: 0, msg: "", data: true } };
  };
  await receiveTokenTask(3001, 6);
  assert.deepEqual(received, { taskDefId: 3001, progress: 6 });

  globalThis.__requestToken = async () => ({
    resultCode: 0,
    data: { code: 500, msg: "重复签到", data: false },
  });
  await assert.rejects(receiveTokenTask(3001, 6), /重复签到/);
});

test("签到接口的 401 只重登并重试一次", async () => {
  reset("ok");
  globalThis.__requestToken = async (_win, path) => {
    assert.match(path, /receivePointsV2/);
    state.calls += 1;
    if (state.calls === 1) {
      throw new AssistantHttpError("unauthorized", "fixture auth", 401, true);
    }
    return { resultCode: 0, data: { code: 0, msg: "", data: true } };
  };
  await receiveTokenTask(3001, 6);
  assert.equal(globalThis.__ensureCalls, 2);
  assert.equal(globalThis.__invalidateCalls, 1);
  assert.equal(globalThis.__ensureOptions[1].forceReset, true);
  assert.equal(state.calls, 2);
});
