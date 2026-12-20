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
          warn: (...args) => globalThis.__captureTest.logs.push(args),
          error: (...args) => globalThis.__captureTest.logs.push(args)
        };`,
      };
      if (stubs[specifier]) return { url: `data:text/javascript,${encodeURIComponent(stubs[specifier])}`, shortCircuit: true };
    }
    return next(specifier, context);
  },
});
const { installCredentialCapture, isPreparingCredentials } = await import("../src/utils/credential-capture.ts");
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
  const field = (value) => Object.assign(new HTMLInputElement(), {
    value, getClientRects: () => [{}],
    closest: (selector) => selector === ".form" ? state.form : null,
  });
  state.username = field("fixture-user");
  state.password = field("fixture-password");
  state.form = {
    isConnected: true,
    closest: (selector) => selector === ".form" ? state.form : null,
    querySelector: (selector) => selector.includes('[type="text"]') ? state.username :
      selector.includes('[type="password"]') ? state.password : null,
  };
  globalThis.document = {
    addEventListener: (name, handler) => listeners.set(name, handler),
    removeEventListener: (name) => listeners.delete(name),
  };
  globalThis.window = new EventTarget();
  for (const name of ["CTYunPCKeepAlive:credentials-saved", "CTYunPCKeepAlive:credentials-unavailable"]) {
    window.addEventListener(name, () => state.events.push(name));
  }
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
const submit = (textContent = "安全登录", trusted = true, outside = false) => state.listeners.get("click")({
  type: "click", isTrusted: trusted,
  target: {
    closest: (selector) => {
      if (outside) return null;
      if (selector === ".form") return state.form;
      if (selector.includes("button.btn-submit")) return { disabled: false, textContent };
      return null;
    },
  },
});

for (const label of [" 登录 ", " 安全登录 ", "登录并继续"]) {
  test(`密码登录表单：${label.trim()}，路由事件可立即确认主站认证`, async () => {
    submit(label);
    assert.equal(isPreparingCredentials(), true);
    state.storage.set("authData", "next-auth");
    location.hash = "#/desktop-list";
    window.dispatchEvent(new Event("replacestate"));
    window.dispatchEvent(new Event("hashchange"));
    await flush();
    assert.equal(isPreparingCredentials(), false);
    assert.equal(state.storage.get(key), "next-encrypted");
    assert.deepEqual(state.events, ["CTYunPCKeepAlive:credentials-saved"]);
  });
}

test("Enter 和原生表单提交只确认一次，输入修改或切换验证码登录会丢弃待确认的输入", async (t) => {
  const enter = () => state.listeners.get("keydown")({ type: "keydown", key: "Enter", isTrusted: true, target: state.password });
  enter();
  assert.equal(isPreparingCredentials(), true);
  state.listeners.get("input")({ target: state.username, isTrusted: true });
  assert.equal(isPreparingCredentials(), false);
  enter();
  state.listeners.get("click")({ type: "click", target: { textContent: "验证码登录", closest: (s) => s.includes(".psd-wrapper") ? {} : null }, isTrusted: true });
  assert.equal(isPreparingCredentials(), false);
  enter();
  state.listeners.get("submit")({ type: "submit", isTrusted: true, target: state.form });
  state.storage.set("authData", "next-auth");
  location.hash = "#/desktop-list";
  t.mock.timers.tick(200);
  await flush();
  assert.deepEqual(state.events, ["CTYunPCKeepAlive:credentials-saved"]);
});

test("登录提交后的无关点击和其他验证操作不影响等待，切换登录方式立即结束", () => {
  submit("登录");
  state.listeners.get("click")({ target: { closest: () => null }, isTrusted: true });
  state.listeners.get("input")({ target: Object.assign(new HTMLInputElement(), { closest: () => null }), isTrusted: true });
  assert.equal(isPreparingCredentials(), true);
  state.listeners.get("click")({
    type: "click", isTrusted: true,
    target: { closest: (selector) => selector.includes(".psd-wrapper") ? {} : null },
  });
  assert.equal(isPreparingCredentials(), false);
});

test("合成事件、表单外操作、隐藏密码和验证码登录均不保存", async (t) => {
  submit("登录", false);
  assert.equal(isPreparingCredentials(), false);
  submit("登录", true, true);
  assert.equal(isPreparingCredentials(), false);
  state.password.getClientRects = () => [];
  submit("登录");
  state.listeners.get("keydown")({ type: "keydown", key: "Enter", isTrusted: true, target: state.password });
  assert.equal(isPreparingCredentials(), false);
  state.storage.set("authData", "next-auth");
  location.hash = "#/desktop-list";
  t.mock.timers.tick(200);
  await flush();
  assert.equal(state.storage.get(key), "previous-encrypted");
  assert.deepEqual(state.events, []);
});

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

test("加密存储挂起时释放登录等待，迟到结果无法写入", async (t) => {
  const blocked = Promise.withResolvers();
  const save = state.save;
  state.save = async (...args) => { await blocked.promise; return save(...args); };
  submit("登录");
  location.hash = "#/desktop-list";
  state.storage.set("authData", "next-auth");
  window.dispatchEvent(new Event("pushstate"));
  assert.equal(isPreparingCredentials(), true);
  t.mock.timers.tick(10_000);
  assert.equal(isPreparingCredentials(), false);
  blocked.resolve();
  await flush();
  assert.equal(state.storage.get(key), "previous-encrypted");
  assert.deepEqual(state.events, ["CTYunPCKeepAlive:credentials-unavailable"]);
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
