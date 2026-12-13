import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { beforeEach, test } from "node:test";
import { createKeepaliveScheduler } from "../src/utils/keepalive-scheduler.ts";
import { logStore } from "../src/utils/logger.ts";
import { createDesktopListRequest } from "../src/utils/sdk-request.ts";

const MINUTE = 60_000;
const flush = () => new Promise((resolve) => setImmediate(resolve));

beforeEach((t) => {
  for (const level of ["debug", "info", "warn", "error"]) t.mock.method(console, level, () => {});
  logStore.setState({ logs: [], debugEnabled: false });
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 1_000_000 });
});

function fixture(t, { visible = false, onEnd, now = () => Date.now() } = {}) {
  const page = Object.assign(new EventTarget(), { visibilityState: visible ? "visible" : "hidden" });
  const changeVisibility = (visibilityState) => {
    page.visibilityState = visibilityState;
    page.dispatchEvent(new Event("visibilitychange"));
  };
  const states = [];
  const run = t.mock.fn(onEnd);
  const scheduler = createKeepaliveScheduler({
    timers: globalThis, page, now,
    onChange: (state) => states.push(state),
    onEnd: run,
  });
  t.after(scheduler.stop);
  return { scheduler, page, changeVisibility, states, run };
}

test("后台每分钟唤醒一次时，19 分钟到期后的首次唤醒即保活，日志记录实际延迟", async (t) => {
  const { scheduler, states, run } = fixture(t);
  scheduler.start(19);
  const ready = logStore.getState().logs[0];
  // 模拟后台批量唤醒，第一次在 42 秒后，之后每分钟一次。
  t.mock.timers.tick(42_000);
  for (let i = 0; i < 18; i++) t.mock.timers.tick(MINUTE);
  assert.equal(run.mock.callCount(), 0);
  assert.deepEqual(states, [{ percent: 0, running: false }]);
  t.mock.timers.tick(MINUTE);
  assert.equal(run.mock.callCount(), 1);
  const triggered = logStore.getState().logs[0];
  assert.equal(triggered.event, "schedule.triggered");
  assert.equal(triggered.level, "warn");
  assert.deepEqual(triggered.context, {
    intervalMinutes: 19, expectedAt: ready.context.expectedAt, triggeredAt: new Date().toISOString(),
    delayMs: 42_000, visibilityState: "hidden", trigger: "timer",
  });
  await flush();
  assert.deepEqual(states.at(-1), { percent: 0, running: false });
});

test("前后台切换按实际经过时间校准进度，保持原定到期时间", (t) => {
  const { scheduler, states, changeVisibility, run } = fixture(t, { visible: true });
  scheduler.start(10);
  t.mock.timers.tick(MINUTE);
  assert.equal(states.at(-1).percent, 10);
  changeVisibility("hidden");
  const count = states.length;
  t.mock.timers.tick(6 * MINUTE);
  assert.equal(states.length, count);
  changeVisibility("visible");
  assert.equal(states.at(-1).percent, 70);
  t.mock.timers.tick(3 * MINUTE - 1);
  assert.equal(run.mock.callCount(), 0);
  t.mock.timers.tick(1);
  assert.equal(run.mock.callCount(), 1);
  assert.equal(logStore.getState().logs[0].level, "info");
});

test("恢复可见时已逾期多轮，和到期回调相撞也只补跑一次", async (t) => {
  const { scheduler, changeVisibility, run, states } = fixture(t);
  scheduler.start(1);
  // 只推进时钟，模拟到期定时器仍排队等待派发。
  t.mock.timers.setTime(Date.now() + 4 * MINUTE);
  changeVisibility("visible");
  assert.deepEqual(states.at(-1), { percent: 100, running: true });
  assert.equal(logStore.getState().logs[0].context.trigger, "visibilitychange");
  changeVisibility("hidden");
  changeVisibility("visible");
  t.mock.timers.tick(0);
  await flush();
  t.mock.timers.tick(MINUTE - 1);
  assert.equal(run.mock.callCount(), 1);
  t.mock.timers.tick(1);
  assert.equal(run.mock.callCount(), 2);
});

test("恢复可见时补跑和焦点刷新共享最新的桌面列表，下一轮重新请求", async (t) => {
  const getDesktopPageList = t.mock.fn(async () => [{ id: "新开机的桌面", useStatus: "25" }]);
  const list = createDesktopListRequest(() => ({ getDesktopPageList }), globalThis);
  let displayed;
  let targets;
  const refresh = () => { displayed = list.load(); };
  const { scheduler, changeVisibility } = fixture(t, {
    onEnd: async () => { targets = await list.refreshForBatch(refresh); },
  });
  scheduler.start(1);
  t.mock.timers.setTime(Date.now() + MINUTE);
  changeVisibility("visible");
  refresh();
  await flush();
  assert.equal(getDesktopPageList.mock.callCount(), 1);
  assert.deepEqual(targets, [{ id: "新开机的桌面", useStatus: "25" }]);
  assert.equal(targets, await displayed);
  await list.load();
  assert.equal(getDesktopPageList.mock.callCount(), 2);
});

test("桌面列表超时后释放在途请求，迟到的旧结果不会覆盖后续刷新", async (t) => {
  const old = Promise.withResolvers();
  const current = Promise.withResolvers();
  let calls = 0;
  const list = createDesktopListRequest(() => ({
    getDesktopPageList: () => ++calls === 1 ? old.promise : current.promise,
  }), globalThis);
  const first = list.load();
  await flush();
  t.mock.timers.tick(30_000);
  await assert.rejects(first, /获取桌面列表超时/);
  const second = list.load();
  old.resolve([{ id: "旧桌面" }]);
  await flush();
  const batch = list.refreshForBatch(() => assert.fail("已有刷新请求"));
  current.resolve([{ id: "新桌面" }]);
  assert.deepEqual(await batch, [{ id: "新桌面" }]);
  assert.equal(await second, await batch);
  assert.equal(calls, 2);
});

test("修改间隔重新计时，停止后旧定时器和页面事件都不会触发", (t) => {
  const { scheduler, page, run, changeVisibility, states } = fixture(t, { visible: true });
  scheduler.start(1);
  t.mock.timers.tick(30_000);
  scheduler.start(2);
  assert.equal(states.at(-1).percent, 0);
  t.mock.timers.tick(MINUTE);
  assert.equal(states.at(-1).percent, 50);
  scheduler.stop();
  const count = states.length;
  assert.equal(getEventListeners(page, "visibilitychange").length, 0);
  t.mock.timers.tick(3 * MINUTE);
  changeVisibility("visible");
  assert.equal(run.mock.callCount(), 0);
  assert.equal(states.length, count);
});

test("执行中修改间隔，待本轮完成后按新间隔计时，卸载后不会再启动", async (t) => {
  let finish;
  const { scheduler, page, run } = fixture(t, { onEnd: () => new Promise((resolve) => { finish = resolve; }) });
  scheduler.start(1);
  t.mock.timers.tick(MINUTE);
  scheduler.stop();
  scheduler.start(2);
  t.mock.timers.tick(3 * MINUTE);
  assert.equal(run.mock.callCount(), 1);
  finish();
  await flush();
  t.mock.timers.tick(2 * MINUTE - 1);
  assert.equal(run.mock.callCount(), 1);
  t.mock.timers.tick(1);
  assert.equal(run.mock.callCount(), 2);
  scheduler.stop();
  finish();
  await flush();
  assert.equal(getEventListeners(page, "visibilitychange").length, 0);
  t.mock.timers.tick(3 * MINUTE);
  assert.equal(run.mock.callCount(), 2);
});

test("提前唤醒时只等待剩余时长，保活异常后仍安排下一轮", async (t) => {
  let monotonicTime = 0;
  const { scheduler, run } = fixture(t, {
    now: () => monotonicTime,
    onEnd: async () => { throw new Error("本轮失败"); },
  });
  scheduler.start(1);
  monotonicTime = MINUTE - 1;
  t.mock.timers.tick(MINUTE);
  assert.equal(run.mock.callCount(), 0);
  monotonicTime = MINUTE;
  t.mock.timers.tick(1);
  await flush();
  assert.equal(run.mock.callCount(), 1);
  assert.ok(logStore.getState().logs.some((entry) => entry.event === "batch.failed"));
  monotonicTime += MINUTE;
  t.mock.timers.tick(MINUTE);
  assert.equal(run.mock.callCount(), 2);
});
