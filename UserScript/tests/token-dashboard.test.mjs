import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, next) {
    if (!context.parentURL?.includes("/UserScript/src/")) return next(specifier, context);
    const stubs = {
      "./credentials": `export const getCurrentAccountId = () => globalThis.__dashboard.account;
        export const getCredentialStatus = () => ({ revision: globalThis.__dashboard.revision });
        export const CREDENTIALS_STORAGE_KEY = 'fixture-credentials';`,
      "./credential-capture": `export const CREDENTIALS_SAVED = 'credentials-saved';
        export const CREDENTIALS_UNAVAILABLE = 'credentials-unavailable';
        export const isPreparingCredentials = () => globalThis.__dashboard.preparing;`,
      "./nativeFunctions": `export const setTimeout = (...args) => globalThis.setTimeout(...args);
        export const clearTimeout = (...args) => globalThis.clearTimeout(...args);`,
      "./logger": "export const logger = { debug() {}, warn() {}, error() {} };",
      "./assistant": `export const invalidateAssistantAccount = () => globalThis.__dashboard.invalidations++;
        export const ensureAssistantSession = (options) => globalThis.__dashboard.login(options);`,
      "./token-api": "export const fetchTokenSnapshot = (options) => globalThis.__dashboard.fetch(options);",
    };
    if (stubs[specifier]) return { url: `data:text/javascript,${encodeURIComponent(stubs[specifier])}`, shortCircuit: true };
    if (specifier.startsWith(".") && !specifier.endsWith(".ts")) {
      return { url: new URL(`${specifier}.ts`, context.parentURL).href, shortCircuit: true };
    }
    return next(specifier, context);
  },
});

const { createTokenDashboard, emptyTokenView } = await import("../src/utils/token-dashboard.ts");
const { default: useAssistant } = await import("../src/hooks/useAssistant.ts");
const flush = () => new Promise((resolve) => setImmediate(resolve));

function sdkEvent() {
  const listeners = new Set();
  return {
    on: (listener) => listeners.add(listener), off: (listener) => listeners.delete(listener),
    emit: () => listeners.forEach((listener) => listener()), listeners,
  };
}

let state, view, dashboard, auth, stop;
beforeEach(() => {
  globalThis.window = new EventTarget();
  globalThis.location = { hash: "#/desktop-list" };
  state = globalThis.__dashboard = {
    account: "a", revision: undefined, preparing: false, invalidations: 0, requests: [],
    fetch(options) {
      const request = Promise.withResolvers();
      this.requests.push({ ...request, options });
      return request.promise;
    },
    async login(options) {
      assert.equal(options.manual, true);
      useAssistant.setState({ status: "ready" });
    },
  };
  auth = { onLogin: sdkEvent(), onLogout: sdkEvent() };
  view = emptyTokenView();
  dashboard = createTokenDashboard((patch) => Object.assign(view, patch));
  useAssistant.setState({ status: "idle" });
});
afterEach(() => {
  stop?.();
  delete globalThis.window;
  delete globalThis.location;
  delete globalThis.__dashboard;
});

test("先挂载后准备完成：等保存事件再查一次，SDK、路由及并发刷新不重复请求", async () => {
  state.preparing = true;
  stop = dashboard.start(auth);
  assert.equal(view.mainStatus, "waiting");
  assert.equal(await dashboard.refreshToken(), null);
  assert.equal(state.requests.length, 0);
  state.preparing = false;
  state.revision = "saved";
  window.dispatchEvent(new Event("credentials-saved"));
  auth.onLogin.emit();
  window.dispatchEvent(new Event("hashchange"));
  await flush();
  const first = dashboard.refreshToken();
  assert.equal(dashboard.refreshToken(), first);
  assert.equal(state.requests.length, 1);
  assert.equal(state.requests[0].options.silent, true);
  state.requests[0].resolve({ updatedDate: 10 });
  await first;
  assert.equal(view.token.updatedDate, 10);
  assert.equal(view.tokenLoading, false);
});

test("刷新桌面、验证码登录和加密失败都能检查已有会话；SDK 事件缺失时支持迟到的账号", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
  state.account = null;
  stop = dashboard.start(undefined);
  assert.equal(state.requests.length, 0);
  state.account = "a";
  t.mock.timers.tick(200);
  assert.equal(state.requests.length, 1);
  stop();
  stop = dashboard.start(undefined);
  window.dispatchEvent(new Event("credentials-unavailable"));
  assert.equal(state.requests.length, 1);
  state.requests[0].resolve({ updatedDate: 15 });
  await flush();
  assert.equal(view.token.updatedDate, 15);
});

test("同页认证迟迟未完成时停止复查，后续登录事件可以恢复", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
  state.account = null;
  stop = dashboard.start(auth);
  t.mock.timers.tick(10_000);
  assert.equal(view.mainStatus, "signed-out");
  assert.equal(state.requests.length, 0);
  auth.onLogin.emit();
  state.account = "a";
  await flush();
  assert.equal(view.mainStatus, "ready");
  assert.equal(state.requests.length, 1);
});

test("SDK 先通知登录而旧账号仍在时重新核对；退出后保留凭据并通过刷新恢复", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
  stop = dashboard.start(auth);
  auth.onLogin.emit();
  await flush();
  state.account = "b";
  state.revision = "b-revision";
  t.mock.timers.tick(200);
  assert.equal(state.requests.length, 2);
  auth.onLogout.emit();
  assert.equal(state.revision, "b-revision");
  assert.equal(view.mainStatus, "signed-out");
  state.account = "c";
  state.revision = "c-revision";
  const load = dashboard.refreshToken();
  assert.equal(state.requests.length, 3);
  state.requests[2].resolve({ updatedDate: 30 });
  assert.equal((await load).updatedDate, 30);
});

test("主站登录尚未完成不会查询 Token，加密保存失败后仍可走统一认证", () => {
  location.hash = "#/login";
  stop = dashboard.start(auth);
  assert.equal(state.requests.length, 0);
  state.preparing = true;
  location.hash = "#/desktop-list";
  window.dispatchEvent(new Event("pushstate"));
  assert.equal(view.mainStatus, "waiting");
  assert.equal(state.requests.length, 0);
  state.preparing = false;
  window.dispatchEvent(new Event("credentials-unavailable"));
  assert.equal(view.mainStatus, "ready");
  assert.equal(state.requests.length, 1);
});

test("A → B → A：旧成功和旧错误均丢弃，也不能提前结束新请求的加载状态", async () => {
  stop = dashboard.start(auth);
  const first = dashboard.refreshToken();
  state.account = "b";
  window.dispatchEvent(Object.assign(new Event("storage"), { key: "authData" }));
  const second = dashboard.refreshToken();
  state.account = "a";
  auth.onLogin.emit();
  await flush();
  assert.equal(state.invalidations, 2);
  assert.equal(state.requests.length, 3);
  state.requests[0].resolve({ updatedDate: 11 });
  state.requests[1].reject(new Error("stale"));
  assert.deepEqual(await Promise.all([first, second]), [null, null]);
  assert.equal(view.token.updatedDate, 0);
  assert.equal(view.tokenLoading, true);
  assert.equal(view.tokenError, null);
  state.requests[2].resolve({ updatedDate: 33 });
  await flush();
  assert.equal(view.token.updatedDate, 33);
  auth.onLogout.emit();
  assert.equal(view.token.updatedDate, 0);
  assert.equal(view.mainStatus, "signed-out");
  assert.equal(await dashboard.refreshToken(), null);
});

test("同账号更新凭据后重新加载；卸载时注销监听和拒绝迟到回执", async () => {
  stop = dashboard.start(auth);
  state.revision = "new";
  window.dispatchEvent(new Event("credentials-saved"));
  assert.equal(state.requests.length, 2);
  const operation = dashboard.refreshToken();
  auth.onLogin.emit();
  stop();
  assert.equal(auth.onLogin.listeners.size, 0);
  assert.equal(auth.onLogout.listeners.size, 0);
  state.requests[1].resolve({ updatedDate: 20 });
  assert.equal(await operation, null);
  assert.equal(view.token.updatedDate, 0);
});

test("后台转人工后，登录成功只恢复一次 Token 请求", async () => {
  stop = dashboard.start(auth);
  useAssistant.setState({ status: "manual" });
  state.requests[0].reject(new Error("请完成验证"));
  await flush();
  assert.equal(view.tokenError, "请完成验证");
  await dashboard.loginAssistant();
  assert.equal(state.requests.length, 2);
  state.requests[1].resolve({ updatedDate: 40 });
  await flush();
  assert.equal(view.token.updatedDate, 40);
  assert.equal(view.tokenError, null);
});
