import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { beforeEach, test } from "node:test";
import { runInNewContext } from "node:vm";
import { createKeepaliveRunner } from "../src/utils/keepalive-task.ts";
import { logStore } from "../src/utils/logger.ts";

const flush = () => new Promise((resolve) => setImmediate(resolve));
const desktop = (id = "desk-1") => ({ id, objName: `电脑 ${id}`, useStatus: "25", useStatusText: "运行中" });
const terminalLogs = () => logStore.getState().logs.filter((entry) =>
  ["keepalive.completed", "keepalive.unconfirmed", "keepalive.failed"].includes(entry.event));

function fixture({ autoConnect = true, observable = true, browserPage, prepareAssistant = () => {
  throw new Error("积分预览不应准备助手请求");
} } = {}) {
  const listeners = new Set();
  const calls = [];
  let connections = 0;
  const emit = (state) => { for (const listener of listeners) listener({ state }); };
  const app = {
    desktop: {
      deleteDesktopConnection: async (id) => { calls.push(["delete", id]); },
      createDesktopConnection: async (item) => { calls.push(["create", item.id]); },
      connectDesktop: async (id) => ({ connectionInfo: { desktopInfo: { desktopId: id } } }),
    },
    clink: {
      context: "",
      ...(observable ? { onClinkStateChange: { on: (fn) => listeners.add(fn), off: (fn) => listeners.delete(fn) } } : {}),
      run: (config) => {
        app.clink.context = `context-${++connections}`;
        calls.push(["run", config.desktopId]);
        if (autoConnect) emit(2);
        return app.clink.context;
      },
      stop: () => { calls.push(["stop"]); app.clink.context = ""; },
      exit: () => { calls.push(["exit"]); },
    },
  };
  const runner = createKeepaliveRunner({
    getApp: () => app,
    prepareAssistant,
    browserPage,
    now: () => Date.now(),
    createConfig: (info) => ({ desktopId: info.desktopId, token: "connection-token-fixture" }),
  });
  // 既有 SDK 生命周期用例只测试预览，双路用例显式选择 keepalive。
  const run = Object.assign((item, options) => runner(item, options.task === "keepalive"
    ? options : { task: "point-login", holdMs: 8_000, ...options }), runner);
  return { app, run, calls, emit, listeners };
}

beforeEach((t) => {
  for (const level of ["debug", "info", "warn", "error"]) t.mock.method(console, level, () => {});
  logStore.setState({ logs: [], debugEnabled: false });
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
});

test("SDK 确认连接后才开始保持计时，整条任务共享 ID 且只有一个终态", async (t) => {
  const { run, emit, listeners } = fixture({ autoConnect: false });
  const flight = run(desktop(), { source: "scheduled", batchId: "batch-1" });
  await flush();
  t.mock.timers.tick(5000);
  assert.equal(terminalLogs().length, 0);
  emit(2);
  emit(2);
  t.mock.timers.tick(7999);
  await flush();
  assert.equal(terminalLogs().length, 0);
  t.mock.timers.tick(1);
  const result = await flight;
  assert.equal(result.status, "completed");
  assert.equal(listeners.size, 0);
  const logs = logStore.getState().logs;
  assert.equal(logs.filter((entry) => entry.event === "connection.connected").length, 1);
  assert.ok(logs.every((entry) => entry.context.runId === result.runId && entry.context.batchId === "batch-1"));
  assert.equal(terminalLogs().length, 1);
  assert.equal(terminalLogs()[0].context.connectedDurationMs, 8000);
  assert.doesNotMatch(JSON.stringify(logs), /connection-token-fixture/);
});

test("连接准备失败及清理失败一起保留，通知边界可以读取原始主错误", async () => {
  const { run, app } = fixture();
  const primary = new Error("连接信息请求失败");
  app.desktop.connectDesktop = async () => { throw primary; };
  let deletes = 0;
  app.desktop.deleteDesktopConnection = async () => {
    if (++deletes === 2) throw new Error("清理请求失败");
  };
  const result = await run(desktop(), { source: "manual" });
  assert.equal(result.status, "failed");
  assert.equal(result.error, primary);
  assert.equal(terminalLogs().length, 1);
  const entry = terminalLogs()[0];
  assert.equal(entry.context.stage, "获取连接信息");
  assert.equal(entry.context.error.message, primary.message);
  assert.equal(entry.context.cleanupErrors[0].error.message, "清理请求失败");
});

test("SDK 同步抛错后清除定时器，稍后不会追加超时或完成日志", async (t) => {
  const { run, app, listeners } = fixture();
  app.clink.run = () => { throw new Error("run failed"); };
  assert.equal((await run(desktop(), { source: "manual" })).status, "failed");
  const count = logStore.getState().logs.length;
  t.mock.timers.tick(100_000);
  await flush();
  assert.equal(logStore.getState().logs.length, count);
  assert.equal(terminalLogs().length, 1);
  assert.equal(listeners.size, 0);
});

test("连接确认超时只产生失败终态，迟到的连接事件不起作用", async (t) => {
  const { run, emit, listeners } = fixture({ autoConnect: false });
  const flight = run(desktop(), { source: "scheduled" });
  await flush();
  t.mock.timers.tick(30_000);
  assert.equal((await flight).status, "failed");
  emit(2);
  t.mock.timers.tick(100_000);
  await flush();
  assert.equal(terminalLogs().length, 1);
  assert.match(terminalLogs()[0].context.error.message, /确认连接超时/);
  assert.equal(listeners.size, 0);
});

test("超时回调尚未派发时，超过 30 秒的 SDK 请求结果只解除占用，不恢复旧任务", async (t) => {
  const { run, app, calls } = fixture();
  const request = Promise.withResolvers();
  app.desktop.connectDesktop = () => request.promise;
  const flight = run(desktop(), { source: "scheduled" });
  await flush();
  t.mock.timers.setTime(Date.now() + 40_000);
  request.resolve({ connectionInfo: { desktopInfo: { desktopId: "desk-1" } } });
  const result = await flight;
  assert.equal(result.status, "failed");
  assert.match(result.error.message, /获取连接信息超时/);
  assert.deepEqual(calls, [["delete", "desk-1"], ["create", "desk-1"]]);
  assert.equal(run.blockedReason("desk-1"), undefined);
  t.mock.timers.tick(60_000);
  assert.equal(terminalLogs().length, 1);
  assert.equal(run.blockedReason("desk-1"), undefined);
});

test("后台连接确认在第 40 秒先于超时回调返回时，不进入保持阶段", async (t) => {
  const browserPage = Object.assign(new EventTarget(), { visibilityState: "hidden" });
  const { run, emit, listeners } = fixture({ autoConnect: false, browserPage });
  const flight = run(desktop(), { source: "scheduled" });
  await flush();
  t.mock.timers.setTime(Date.now() + 40_000);
  emit(2);
  const result = await flight;
  assert.equal(result.status, "failed");
  assert.match(result.error.message, /确认连接超时/);
  assert.equal(logStore.getState().logs.some((entry) => entry.event === "connection.connected"), false);
  assert.equal(listeners.size, 0);
  assert.equal(getEventListeners(browserPage, "visibilitychange").length, 0);
});

test("保持期间提前断开被记录为失败", async () => {
  const browserPage = Object.assign(new EventTarget(), { visibilityState: "hidden" });
  const { run, emit } = fixture({ browserPage });
  const flight = run(desktop(), { source: "manual" });
  await flush();
  emit(4);
  assert.equal((await flight).status, "failed");
  assert.equal(terminalLogs()[0].context.state, 4);
  assert.match(terminalLogs()[0].context.error.message, /提前断开/);
  assert.equal(getEventListeners(browserPage, "visibilitychange").length, 0);
});

test("保持中切到后台，恢复可见后两个回调一起晚到仍只清理一次", async (t) => {
  const browserPage = Object.assign(new EventTarget(), { visibilityState: "visible" });
  const { run, calls } = fixture({ browserPage });
  const flight = run(desktop(), { source: "scheduled" });
  await flush();
  browserPage.visibilityState = "hidden";
  browserPage.dispatchEvent(new Event("visibilitychange"));
  t.mock.timers.setTime(Date.now() + 60_000);
  browserPage.visibilityState = "visible";
  browserPage.dispatchEvent(new Event("visibilitychange"));
  t.mock.timers.tick(0);
  assert.equal((await flight).status, "completed");
  assert.equal(terminalLogs()[0].context.connectedDurationMs, 60_000);
  assert.equal(calls.filter(([action]) => action === "exit").length, 1);
  assert.equal(getEventListeners(browserPage, "visibilitychange").length, 0);
});

test("仅浏览器后台保持回调使用 90 秒宽限，超过宽限仍失败", async (t) => {
  for (const [visibilityState, elapsed, grace] of [
    [undefined, 60_000, 30], ["visible", 60_000, 30], ["hidden", 98_001, 90],
  ]) {
    const browserPage = visibilityState && Object.assign(new EventTarget(), { visibilityState });
    const { run } = fixture({ browserPage });
    const flight = run(desktop(), { source: "scheduled" });
    await flush();
    t.mock.timers.tick(elapsed);
    const result = await flight;
    assert.equal(result.status, "failed");
    assert.match(result.error.message, new RegExp(`宽限 ${grace} 秒`));
  }
});

test("成功保持但清理失败不会写成功日志，其他清理动作继续执行", async (t) => {
  const { run, app, calls } = fixture();
  app.clink.exit = () => { throw new Error("exit failed"); };
  const flight = run(desktop(), { source: "manual" });
  await flush();
  t.mock.timers.tick(8000);
  assert.equal((await flight).status, "failed");
  assert.equal(terminalLogs().length, 1);
  assert.equal(terminalLogs()[0].context.stage, "退出连接");
  assert.equal(calls.filter(([action]) => action === "delete").length, 2);
});

test("同一桌面重复触发被跳过，不同桌面串行持有共享 SDK", async (t) => {
  const { run, calls } = fixture();
  const { runningDesktops } = run;
  const snapshots = [];
  const unsubscribe = runningDesktops.subscribe((ids) => snapshots.push(ids));
  const first = run(desktop("a"), { source: "manual" });
  assert.deepEqual([...runningDesktops.getState()], ["a"]);
  assert.equal((await run(desktop("a"), { source: "scheduled" })).status, "skipped");
  const second = run(desktop("b"), { source: "scheduled" });
  assert.deepEqual([...runningDesktops.getState()], ["a", "b"]);
  await flush();
  assert.deepEqual(calls.filter(([action]) => action === "run"), [["run", "a"]]);
  t.mock.timers.tick(8000);
  const a = await first;
  assert.deepEqual([...runningDesktops.getState()], ["b"]);
  await flush();
  assert.deepEqual(calls.filter(([action]) => action === "run"), [["run", "a"], ["run", "b"]]);
  t.mock.timers.tick(8000);
  const b = await second;
  assert.equal(a.status, "completed");
  assert.equal(b.status, "completed");
  assert.notEqual(a.runId, b.runId);
  assert.equal(terminalLogs().length, 2);
  assert.equal(run.isRunning("a"), false);
  assert.equal(run.isRunning("b"), false);
  assert.deepEqual(snapshots.map((ids) => [...ids]), [["a"], ["a", "b"], ["b"], []]);
  unsubscribe();
});

test("任务提前完成时中止保持并清理连接", async (t) => {
  const { run, emit, calls, listeners } = fixture();
  const controller = new AbortController();
  const flight = run(desktop(), {
    source: "scheduled",
    holdMs: 8000,
    stopSignal: controller.signal,
  });
  await flush();
  emit(2);
  controller.abort();
  const result = await flight;
  assert.equal(result.status, "cancelled");
  assert.equal(run.runningDesktops.getState().size, 0);
  assert.equal(calls.filter(([action]) => action === "stop").length, 2);
  assert.equal(calls.filter(([action]) => action === "exit").length, 1);
  assert.equal(calls.filter(([action]) => action === "delete").length, 2);
  assert.equal(logStore.getState().logs.filter((entry) => entry.event === "keepalive.cancelled").length, 1);
  assert.equal(listeners.size, 0);
});

test("开始前已经中止时直接返回 cancelled，不触碰 SDK", async () => {
  const { run, calls } = fixture();
  const controller = new AbortController();
  controller.abort();
  const result = await run(desktop(), {
    source: "manual",
    holdMs: 8000,
    stopSignal: controller.signal,
  });
  assert.equal(result.status, "cancelled");
  assert.deepEqual(calls, []);
});

test("中止期间的真实请求超时仍返回失败并保留清理状态", async (t) => {
  const { run, app } = fixture();
  app.desktop.connectDesktop = () => new Promise(() => {});
  const controller = new AbortController();
  const flight = run(desktop(), {
    source: "manual",
    holdMs: 8000,
    stopSignal: controller.signal,
  });
  await flush();
  controller.abort();
  t.mock.timers.tick(30_000);
  const result = await flight;
  assert.equal(result.status, "failed");
  assert.match(result.error.message, /超时/);
  const failed = terminalLogs().find((entry) => entry.event === "keepalive.failed");
  assert.match(failed.context.cleanupSkipped, /等待超时请求结束后|超时请求尚未结束/);
});

test("积分预览缺少 SDK 状态事件时保留待确认结果", async (t) => {
  const { run } = fixture({ observable: false });
  const flight = run(desktop(), { source: "manual" });
  await flush();
  t.mock.timers.tick(8000);
  assert.equal((await flight).status, "unconfirmed");
  assert.equal(terminalLogs()[0].level, "warn");
  assert.equal(terminalLogs()[0].context.connected, false);
});

for (const preview of ["completed", "failed", "unconfirmed"]) {
  for (const assistant of ["completed", "failed"]) {
    test(`双路保活：只读预览 ${preview}，助手 ${assistant}，只报告一次最终结果`, async (t) => {
      const { run, app, listeners } = fixture({
        observable: preview !== "unconfirmed",
        prepareAssistant: () => async () => { if (assistant === "failed") throw new Error("助手网络异常"); },
      });
      if (preview === "failed") app.clink.run = () => { throw new Error("预览连接异常"); };
      let successes = 0;
      const flight = run(desktop(), {
        task: "keepalive", source: "manual", batchId: "test", onSuccess: () => successes++,
      });
      await flush();
      t.mock.timers.tick(8_000);
      const result = await flight;
      const succeeded = preview === "completed" || assistant === "completed";
      assert.equal(result.status, succeeded ? "completed" : "failed");
      assert.equal(successes, Number(succeeded));
      assert.equal(listeners.size, 0);
      assert.equal(run.isRunning("desk-1"), false);
      const logs = logStore.getState().logs;
      assert.ok(logs.every((log) => log.context.runId === result.runId && log.context.batchId === "test"));
      assert.equal(logs.filter((log) => log.level === "error").length, Number(!succeeded));
      assert.equal(terminalLogs().length, 1);
      assert.equal(terminalLogs()[0].context.preview, preview);
      assert.equal(terminalLogs()[0].context.assistant, assistant);
      if (!succeeded) {
        assert.match(result.reason, /云智助手：助手网络异常/);
        assert.match(result.reason, preview === "failed" ? /只读预览：预览连接异常/ : /只读预览：SDK 未确认连接/);
      }
    });
  }
}

test("助手与预览并发启动，助手先成功时等预览清理并释放桌面后再提示一次", async (t) => {
  const started = [];
  const assistant = Promise.withResolvers();
  const { run, calls } = fixture({ prepareAssistant: (item) => () => {
    started.push(item.id);
    return assistant.promise;
  } });
  const loadingAtSuccess = [];
  const first = run(desktop("a"), {
    task: "keepalive", source: "manual", onSuccess: () => loadingAtSuccess.push(run.isRunning("a")),
  });
  await flush();
  assert.deepEqual(started, ["a"]);
  assert.ok(calls.some(([action]) => action === "run"));
  assistant.resolve();
  await flush();
  assert.deepEqual(loadingAtSuccess, []);
  assert.equal(run.isRunning("a"), true);
  assert.equal((await run(desktop("a"), { task: "keepalive", source: "manual" })).status, "skipped");
  const second = run(desktop("b"), { task: "keepalive", source: "manual" });
  await flush();
  assert.deepEqual(started, ["a"]);
  t.mock.timers.tick(8_000);
  assert.equal((await first).status, "completed");
  assert.deepEqual(loadingAtSuccess, [false]);
  await flush();
  assert.deepEqual(started, ["a", "b"]);
  assert.ok(calls.findIndex(([action]) => action === "exit") < calls.findIndex(([action, id]) => action === "run" && id === "b"));
  t.mock.timers.tick(8_000);
  assert.equal((await second).status, "completed");
  assert.deepEqual(loadingAtSuccess, [false]);
});

test("预览先成功时等助手结束并释放桌面后再提示一次，助手失败只记录警告", async (t) => {
  const assistant = Promise.withResolvers();
  const { run } = fixture({ prepareAssistant: () => () => assistant.promise });
  const loadingAtSuccess = [];
  const flight = run(desktop(), {
    task: "keepalive", source: "scheduled", onSuccess: () => loadingAtSuccess.push(run.isRunning("desk-1")),
  });
  await flush();
  t.mock.timers.tick(8_000);
  await flush();
  assert.deepEqual(loadingAtSuccess, []);
  assert.equal(run.isRunning("desk-1"), true);
  assistant.reject(new Error("助手超时"));
  assert.equal((await flight).status, "completed");
  assert.deepEqual(loadingAtSuccess, [false]);
  assert.equal(terminalLogs().length, 1);
  assert.equal(logStore.getState().logs.some((log) => log.level === "error"), false);
});

test("成功提示抛错不影响保活结果和下一台桌面的执行顺序", async (t) => {
  const { run, calls } = fixture({ prepareAssistant: () => async () => {} });
  const first = run(desktop("a"), {
    task: "keepalive", source: "manual", onSuccess: () => { throw new Error("提示异常"); },
  });
  const second = run(desktop("b"), { task: "keepalive", source: "manual" });
  await flush();
  assert.equal(run.isRunning("a"), true);
  assert.deepEqual(calls.filter(([action]) => action === "run"), [["run", "a"]]);
  t.mock.timers.tick(8_000);
  assert.equal((await first).status, "completed");
  await flush();
  assert.equal(calls.filter(([action]) => action === "exit").length, 1);
  t.mock.timers.tick(8_000);
  assert.equal((await second).status, "completed");
  assert.equal(terminalLogs().length, 2);
  assert.equal(logStore.getState().logs.filter((log) => log.event === "notification.failed").length, 1);
});

test("助手准备失败不妨碍预览，跨窗口的 SDK 错误可脱敏后展示", async () => {
  const { run, app } = fixture({ prepareAssistant: () => { throw new Error("助手初始化失败"); } });
  const error = runInNewContext('new Error("预览异常 token=fixture-private")');
  app.desktop.connectDesktop = async () => { throw error; };
  const result = await run(desktop(), { task: "keepalive", source: "manual" });
  assert.equal(result.status, "failed");
  assert.match(result.reason, /只读预览：预览异常 token=\[redacted\]/);
  assert.match(result.reason, /云智助手：助手初始化失败/);
  assert.doesNotMatch(JSON.stringify(logStore.getState().logs), /fixture-private/);
  assert.equal(terminalLogs().length, 1);
});

test("助手成功时预览清理超时仍隔离迟到请求，不改变本次成功结果", async (t) => {
  const { run, app } = fixture({ prepareAssistant: () => async () => {} });
  let deletes = 0;
  const late = Promise.withResolvers();
  app.desktop.deleteDesktopConnection = async () => { if (++deletes === 2) await late.promise; };
  const onSuccess = t.mock.fn();
  const result = run(desktop(), { task: "keepalive", source: "manual", onSuccess });
  await flush();
  t.mock.timers.tick(8_000);
  await flush();
  assert.equal(onSuccess.mock.callCount(), 0);
  t.mock.timers.tick(30_000);
  assert.equal((await result).status, "completed");
  assert.equal(onSuccess.mock.callCount(), 1);
  assert.match(run.blockedReason("desk-1"), /超时请求/);
  late.resolve();
  await flush();
  assert.equal(run.blockedReason("desk-1"), undefined);
  assert.equal(onSuccess.mock.callCount(), 1);
  assert.equal(terminalLogs().length, 1);
});

test("登录和时长任务只执行预览，相同保持时长也不会触发助手", async (t) => {
  const { run, calls } = fixture();
  for (const task of ["point-login", "point-duration"]) {
    const flight = run(desktop(), { source: "scheduled", task, holdMs: 8_000 });
    await flush();
    t.mock.timers.tick(8_000);
    assert.equal((await flight).status, "completed");
  }
  assert.equal(calls.filter(([action]) => action === "run").length, 2);
});

test("连接被外部操作接管时不清理对方连接", async (t) => {
  const { run, app, calls } = fixture();
  const flight = run(desktop(), { source: "manual" });
  await flush();
  app.clink.context = "external-connection";
  t.mock.timers.tick(8000);
  assert.equal((await flight).status, "failed");
  assert.equal(calls.filter(([action]) => action === "stop").length, 1);
  assert.equal(calls.filter(([action]) => action === "exit").length, 0);
  assert.equal(calls.filter(([action]) => action === "delete").length, 1);
});

test("准备请求挂起后失败并释放其他桌面，迟到返回不会继续旧任务或删除新连接", async (t) => {
  const { run, app, calls } = fixture();
  let settleRequest;
  app.desktop.connectDesktop = (id) => id === "a" ?
    new Promise((resolve) => { settleRequest = resolve; }) :
    Promise.resolve({ connectionInfo: { desktopInfo: { desktopId: id } } });
  const first = run(desktop("a"), { source: "scheduled" });
  const second = run(desktop("b"), { source: "scheduled" });
  await flush();
  t.mock.timers.tick(30_000);
  assert.equal((await first).status, "failed");
  await flush();
  assert.deepEqual(calls.filter(([action]) => action === "run"), [["run", "b"]]);
  assert.match(run.blockedReason("a"), /超时请求尚未结束/);
  assert.equal((await run(desktop("a"), { source: "manual" })).status, "skipped");
  settleRequest({ connectionInfo: { desktopInfo: { desktopId: "a" } } });
  await flush();
  assert.equal(run.blockedReason("a"), undefined);
  assert.deepEqual(calls.filter(([action]) => action === "run"), [["run", "b"]]);
  assert.equal(calls.filter(([action, id]) => action === "delete" && id === "a").length, 1);
  assert.equal(terminalLogs().filter((entry) => entry.context.desktopId === "a").length, 1);
  t.mock.timers.tick(8000);
  assert.equal((await second).status, "completed");
});

test("清理请求挂起有独立期限，队列恢复后仍隔离该桌面的迟到删除", async (t) => {
  const { run, app, calls } = fixture();
  let settleCleanup;
  let deletes = 0;
  app.desktop.deleteDesktopConnection = async (id) => {
    calls.push(["delete", id]);
    if (id === "a" && ++deletes === 2) {
      await new Promise((resolve) => { settleCleanup = resolve; });
    }
  };
  const first = run(desktop("a"), { source: "manual" });
  const second = run(desktop("b"), { source: "scheduled" });
  await flush();
  t.mock.timers.tick(8000);
  await flush();
  assert.deepEqual([...run.runningDesktops.getState()], ["a", "b"]);
  t.mock.timers.tick(30_000);
  assert.equal((await first).status, "failed");
  assert.deepEqual([...run.runningDesktops.getState()], ["b"]);
  await flush();
  assert.equal(terminalLogs()[0].context.stage, "删除连接记录");
  assert.deepEqual(calls.filter(([action]) => action === "run"), [["run", "a"], ["run", "b"]]);
  assert.match(run.blockedReason("a"), /超时请求尚未结束/);
  settleCleanup();
  await flush();
  assert.equal(run.blockedReason("a"), undefined);
  t.mock.timers.tick(8000);
  assert.equal((await second).status, "completed");
});

test("准备阶段出现外部接管后停止后续操作，也不再次删除连接记录", async () => {
  const { run, app, calls } = fixture();
  let finishCreate;
  app.desktop.createDesktopConnection = () => new Promise((resolve) => { finishCreate = resolve; });
  const flight = run(desktop(), { source: "manual" });
  await flush();
  app.clink.context = "external";
  finishCreate();
  assert.equal((await flight).status, "failed");
  assert.deepEqual(calls, [["delete", "desk-1"]]);
  assert.equal(app.clink.context, "external");
});

test("已有外部连接时保留现场并记录冲突原因", async () => {
  const { run, app, calls } = fixture();
  app.clink.context = "external";
  const result = await run(desktop(), { source: "manual" });
  assert.equal(result.status, "failed");
  assert.match(result.error.message, /其他操作使用/);
  assert.equal(calls.length, 0);
});

test("准备请求派发前的微任务接管会阻止首次删除", async () => {
  const { run, app, calls } = fixture();
  const flight = run(desktop(), { source: "manual" });
  queueMicrotask(() => { app.clink.context = "external"; });
  const result = await flight;
  assert.equal(result.status, "failed");
  assert.match(result.error.message, /接管/);
  assert.equal(calls.length, 0);
  assert.equal(app.clink.context, "external");
});

test("清理请求派发前的微任务接管会阻止删除连接记录", async (t) => {
  const { run, app, calls } = fixture();
  app.clink.exit = () => {
    calls.push(["exit"]);
    queueMicrotask(() => { app.clink.context = "external"; });
  };
  const flight = run(desktop(), { source: "manual" });
  await flush();
  t.mock.timers.tick(8000);
  const result = await flight;
  assert.equal(result.status, "failed");
  assert.match(result.error.message, /接管/);
  assert.equal(calls.filter(([action]) => action === "delete").length, 1);
  assert.equal(app.clink.context, "external");
});
