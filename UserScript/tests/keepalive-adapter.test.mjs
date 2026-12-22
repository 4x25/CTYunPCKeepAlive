import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { registerHooks } from "node:module";
import { logStore } from "../src/utils/logger.ts";

const asModule = (code) => `data:text/javascript,${encodeURIComponent(code)}`;
const windowModule = asModule(`export const unsafeWindow = {
  location: new URL("https://pc.ctyun.cn/"), innerWidth: 375, innerHeight: 850,
};`);

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (/\/src\/utils\/(index|nativeFunctions|page-window)\.ts(?:\?|$)/.test(context.parentURL ?? "")) {
      const replacements = {
        "$": windowModule,
        "./env": asModule("export const isElectronClient = false;"),
        "./assistant": asModule("export const doMission4 = async () => {};"),
        "./assistant-keepalive": asModule("export const prepareAssistantKeepalive = (desktop) => async () => globalThis.__assistantCalled(desktop.id);"),
      };
      if (replacements[specifier]) return { url: replacements[specifier], shortCircuit: true };
    }
    if (context.parentURL?.includes("/UserScript/src/") && specifier.startsWith(".") && !/\.[a-z]+$/i.test(specifier)) {
      return { url: new URL(`${specifier}.ts`, context.parentURL).href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const { unsafeWindow } = await import(windowModule);
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
const originalDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
const appendedFrames = [];
const rawFunctions = Object.fromEntries(["setTimeout", "setInterval", "clearTimeout", "clearInterval"].map((name) => [
  name,
  function (...args) {
    if (this !== unsafeWindow) throw new TypeError("Illegal invocation");
    return globalThis[name](...args);
  },
]));
rawFunctions.fetch = function (...args) {
  if (this !== unsafeWindow) throw new TypeError("Illegal invocation");
  return Promise.resolve(args);
};
Object.assign(unsafeWindow, rawFunctions);
Object.defineProperty(globalThis, "window", { configurable: true, value: unsafeWindow });
Object.defineProperty(globalThis, "document", {
  configurable: true,
  value: Object.assign(new EventTarget(), {
    visibilityState: "visible",
    createElement: () => ({ style: {}, contentWindow: rawFunctions }),
    body: { appendChild: (frame) => appendedFrames.push(frame) },
  }),
});
after(() => {
  if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
  else delete globalThis.window;
  if (originalDocument) Object.defineProperty(globalThis, "document", originalDocument);
  else delete globalThis.document;
});

const native = await import("../src/utils/nativeFunctions.ts");
const { hookWindow, runKeepalive } = await import("../src/utils/index.ts");

beforeEach((t) => {
  for (const level of ["debug", "info", "warn", "error"]) t.mock.method(console, level, () => {});
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 1_000_000 });
  logStore.setState({ logs: [], debugEnabled: false });
});

test("原生函数导出绑定当前 window，独立调用、对象方法调用和 call 均可使用", async (t) => {
  const { setTimeout, clearTimeout, setInterval, clearInterval, fetch } = native;
  let timeouts = 0;
  let intervals = 0;
  let cancelled = false;
  setTimeout(() => timeouts++, 20);
  const interval = { setInterval }.setInterval(() => intervals++, 5);
  const timeout = native.default.setTimeout(() => { cancelled = true; }, 10);
  clearTimeout.call({}, timeout);
  t.mock.timers.tick(5);
  clearInterval.call({}, interval);
  t.mock.timers.tick(15);
  assert.equal(timeouts, 1);
  assert.equal(intervals, 1);
  assert.equal(cancelled, false);
  assert.deepEqual(await fetch.call({}, "/fixture", { cache: "no-cache" }), ["/fixture", { cache: "no-cache" }]);
});

test("主站创建原生函数 iframe，助手页和统一登录页直接使用当前窗口", async (t) => {
  assert.equal(appendedFrames.length, 1);
  assert.equal(appendedFrames[0].style.display, "none");
  const mainLocation = unsafeWindow.location;
  t.after(() => { unsafeWindow.location = mainLocation; });

  for (const url of [
    "https://eaichat.ctyun.cn/chat/#/aichat",
    "https://desk.ctyun.cn/cloudB/dy/iam/#/universal/login",
  ]) {
    unsafeWindow.location = new URL(url);
    const { fetch } = await import(`../src/utils/nativeFunctions.ts?${unsafeWindow.location.hostname}`);
    assert.deepEqual(await fetch("/fixture"), ["/fixture"]);
    assert.equal(appendedFrames.length, 1);
  }
});

test("沙箱 window 与页面窗口不同时，原生函数仍绑定页面窗口", async (t) => {
  const sandboxWindow = { location: unsafeWindow.location };
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: sandboxWindow });
  t.after(() => {
    if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow);
    else delete globalThis.window;
  });

  const { setTimeout, clearTimeout, setInterval, clearInterval, fetch } = await import(
    "../src/utils/nativeFunctions.ts?sandbox"
  );
  let fired = 0;
  const timer = setTimeout(() => { fired += 1; }, 10);
  clearTimeout.call({}, timer);
  const interval = setInterval(() => { fired += 10; }, 10);
  clearInterval.call({}, interval);
  t.mock.timers.tick(20);
  assert.equal(fired, 0);
  assert.deepEqual(await fetch.call({}, "/sandbox-fixture"), ["/sandbox-fixture"]);
});

test("主站路由变更成功后才通知登录检查，通知不转发路由参数", (t) => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "screen");
  Object.defineProperty(globalThis, "screen", { configurable: true, value: { width: 1280, height: 720 } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "screen", previous);
    else delete globalThis.screen;
  });
  let hash = "#/login";
  const history = {
    pushState(_data, _title, path) { assert.equal(this, history); hash = path; },
    replaceState(_data, _title, path) {
      if (!path) throw new Error("invalid path");
      hash = path;
    },
  };
  const win = Object.assign(new EventTarget(), rawFunctions, { history, Object, localStorage: { setItem() {} } });
  const events = [];
  for (const type of ["pushstate", "replacestate"]) {
    win.addEventListener(type, (event) => events.push([event.type, hash, event.detail]));
  }
  hookWindow(win);
  history.pushState({}, "", "#/desktop-list");
  history.replaceState({}, "", "#/login");
  assert.throws(() => history.replaceState({}, "", null), /invalid path/);
  assert.deepEqual(events, [["pushstate", "#/desktop-list", null], ["replacestate", "#/login", null]]);
});

test("生产保活适配器使用真实 nativeFunctions 导出，完成计时与清理", async (t) => {
  const previousStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => null } });
  t.after(() => {
    if (previousStorage) Object.defineProperty(globalThis, "localStorage", previousStorage);
    else delete globalThis.localStorage;
  });

  const listeners = new Set();
  const calls = [];
  const configs = [];
  globalThis.__assistantCalled = (id) => calls.push(`assistant:${id}`);
  t.after(() => { delete globalThis.__assistantCalled; });
  const client = {
    context: "",
    onClinkStateChange: {
      on: (listener) => listeners.add(listener),
      off: (listener) => listeners.delete(listener),
    },
    stop: () => { client.context = ""; },
    run: (config) => {
      calls.push("run");
      configs.push(config);
      client.context = "adapter-test";
      for (const listener of listeners) listener({ state: 2 });
    },
    exit: () => { calls.push("exit"); },
  };
  unsafeWindow.__APP__ = {
    clink: client,
    desktop: {
      deleteDesktopConnection: async () => { calls.push("delete"); },
      createDesktopConnection: async () => {},
      connectDesktop: async () => ({ connectionInfo: { desktopInfo: { desktopId: "adapter-test" } } }),
    },
  };
  const flight = runKeepalive(
    { id: "adapter-test", objName: "测试桌面", useStatus: "25", useStatusText: "运行中" },
    { task: "keepalive", source: "manual" },
  );
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(8000);
  assert.equal((await flight).status, "completed");
  assert.equal(calls.filter((call) => call === "run").length, 1);
  assert.equal(calls.filter((call) => call === "assistant:adapter-test").length, 1);
  assert.equal(configs[0].deviceType, 100);
  assert.equal(configs[0].displayOnly, true);
  assert.equal(calls.filter((call) => call === "delete").length, 2);
  assert.ok(calls.includes("exit"));
  assert.equal(listeners.size, 0);
  assert.equal(logStore.getState().logs[0].event, "keepalive.completed");
});
