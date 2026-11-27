import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.endsWith("/src/utils/credential-capture.ts")) {
      const stubs = {
        "./credentials": `export const saveCredentials = (...args) => globalThis.__captureTest.save(...args);
          export const clearCredentials = () => globalThis.__captureTest.clear();`,
        "./nativeFunctions": `export const setTimeout = (...args) => globalThis.setTimeout(...args);
          export const clearTimeout = (...args) => globalThis.clearTimeout(...args);`,
        "./logger": `export const logger = {
          info: (...args) => globalThis.__captureTest.logs.push(args),
          error: (...args) => globalThis.__captureTest.logs.push(args)
        };`,
      };
      if (stubs[specifier]) return { url: `data:text/javascript,${encodeURIComponent(stubs[specifier])}`, shortCircuit: true };
    }
    return next(specifier, context);
  },
});
const { installCredentialCapture } = await import("../src/utils/credential-capture.ts");
const originals = new Map(["document", "window", "location", "localStorage", "HTMLInputElement"]
  .map((name) => [name, globalThis[name]]));
const key = "CTYunPCKeepAlive_CREDENTIALS";
const flush = () => new Promise((resolve) => setImmediate(resolve));
let state;
let stop;

beforeEach((t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const storage = new Map([[key, "previous-encrypted"], ["authData", "previous-auth"]]);
  const listeners = new Map();
  state = {
    storage, listeners, events: [], logs: [],
    save: async (_value, current) => {
      if (!current()) return null;
      storage.set(key, "next-encrypted");
      return "next";
    },
    clear: () => storage.delete(key),
  };
  globalThis.__captureTest = state;
  globalThis.location = { origin: "https://pc.ctyun.cn", hash: "#/login" };
  globalThis.localStorage = { getItem: (name) => storage.get(name) ?? null };
  globalThis.HTMLInputElement = class {};
  globalThis.document = {
    addEventListener: (name, handler) => listeners.set(name, handler),
    removeEventListener: (name) => listeners.delete(name),
    querySelector: (selector) => ({ value: selector.includes("手机号") ? "fixture-user" : "fixture-password" }),
  };
  globalThis.window = { dispatchEvent: (event) => state.events.push(event.type) };
  window.top = window;
  stop = installCredentialCapture();
});
afterEach(() => {
  stop();
  for (const [name, value] of originals) {
    if (value === undefined) delete globalThis[name];
    else globalThis[name] = value;
  }
  delete globalThis.__captureTest;
});
const submit = () => state.listeners.get("click")({ target: { closest: () => ({ textContent: "安全登录" }) } });

test("填写和路由变化不提前保存，认证更新后才保存并通知", async (t) => {
  submit();
  location.hash = "#/desktop-list";
  t.mock.timers.tick(200);
  await flush();
  assert.equal(state.storage.get(key), "previous-encrypted");
  state.storage.set("authData", "next-auth");
  t.mock.timers.tick(200);
  await flush();
  assert.equal(state.storage.get(key), "next-encrypted");
  assert.deepEqual(state.events, ["CTYunPCKeepAlive:credentials-saved"]);
  assert.ok(!JSON.stringify(state.logs).includes("fixture-password"));
});

test("登录未完成或卸载监听时丢弃临时输入", async (t) => {
  submit();
  t.mock.timers.tick(90_001);
  await flush();
  assert.equal(state.storage.get(key), "previous-encrypted");
  assert.deepEqual(state.events, []);
  submit();
  stop();
  location.hash = "#/desktop-list";
  state.storage.set("authData", "next-auth");
  t.mock.timers.tick(200);
  assert.equal(state.listeners.size, 0);
  assert.equal(state.storage.get(key), "previous-encrypted");
});

test("新账号保存失败时清除旧密文，日志不含输入内容", async (t) => {
  state.save = async () => { throw new Error("fixture-password"); };
  submit();
  location.hash = "#/desktop-list";
  state.storage.set("authData", "next-auth");
  t.mock.timers.tick(200);
  await flush();
  assert.equal(state.storage.has(key), false);
  assert.deepEqual(state.events, ["CTYunPCKeepAlive:credentials-unavailable"]);
  assert.ok(!JSON.stringify(state.logs).includes("fixture-password"));
});

test("旧保存失败的迟到结果不会清除新账号记录", async (t) => {
  let reject;
  const originalSave = state.save;
  state.save = () => new Promise((_, fail) => { reject = fail; });
  submit();
  location.hash = "#/desktop-list";
  state.storage.set("authData", "first-auth");
  t.mock.timers.tick(200);
  await flush();
  state.save = originalSave;
  location.hash = "#/login";
  submit();
  location.hash = "#/desktop-list";
  state.storage.set("authData", "second-auth");
  t.mock.timers.tick(200);
  await flush();
  reject(new Error("old operation failed"));
  await flush();
  assert.equal(state.storage.get(key), "next-encrypted");
  assert.deepEqual(state.events, ["CTYunPCKeepAlive:credentials-saved"]);
});
