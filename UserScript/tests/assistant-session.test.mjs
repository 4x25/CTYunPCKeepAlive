import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, next) {
    if (/\/src\/utils\/assistant(?:-page)?\.ts$/.test(context.parentURL || "")) {
      const stubs = {
        "./env": "export const isElectronClient = true;",
        "./credentials": `export const getCredentialStatus = () => ({ saved: Boolean(globalThis.__assistantSessionTest.revision), revision: globalThis.__assistantSessionTest.revision });
           export const getCurrentAccountId = () => globalThis.__assistantSessionTest.accountId;
           export const loadCredentials = async () => {
             if (globalThis.__assistantSessionTest.decryptionError) throw new Error("fixture decryption failed");
             return { username: "fixture-user", password: "fixture-password", revision: globalThis.__assistantSessionTest.revision };
           };
           export const prepareAssistantCredentials = async () => () => true;`,
        "./assistant-http": `import { AssistantHttpError } from ${JSON.stringify(new URL("../src/utils/assistant-response.ts", import.meta.url).href)};
          export const isAssistantHttpReady = (win) => win.document.fixtureSessionReady;
           export const requestAssistantJson = async () => ({});
           export const preventPowerStrategy = async (win, params) => {
             globalThis.__assistantSessionTest.keepalive = { win, params };
             return true;
           };
          export async function sendAssistantMessage() {
            const runtime = globalThis.__assistantSessionTest;
            runtime.sent.push(runtime.revision);
            const receipt = await runtime.receipt(runtime.observe());
            if (receipt.kind !== "response") throw new AssistantHttpError("timeout", "HTTP 对话结果未确认");
            if (receipt.status === 401) throw new AssistantHttpError("unauthorized", "登录失效", 401, true);
            return { status: receipt.status, text: "fixture reply", finishReason: "stop", format: "sse", eventCount: 2 };
          }`,
        "./nativeFunctions": "export const setTimeout = (...args) => globalThis.setTimeout(...args); export const clearTimeout = (...args) => globalThis.clearTimeout(...args);",
      };
      if (stubs[specifier]) return { url: `data:text/javascript,${encodeURIComponent(stubs[specifier])}`, shortCircuit: true };
    }
    if (context.parentURL?.includes("/UserScript/src/") && specifier.startsWith(".") && !/\.[a-z]+$/i.test(specifier)) {
      return { url: new URL(`${specifier}.ts`, context.parentURL).href, shortCircuit: true };
    }
    return next(specifier, context);
  },
});
const {
  doMission4, ensureAssistantSession, handleAssistantMessage, cancelManualAssistantLogin, checkAssistantLogin,
  requestAssistantFrameKeepalive,
} = await import("../src/utils/assistant.ts");
const { default: useAssistant } = await import("../src/hooks/useAssistant.ts");
const originals = new Map(["document", "location", "localStorage"].map((key) => [key, globalThis[key]]));
const bindingKey = "CTYunPCKeepAlive_ASSISTANT_SESSION";
const flush = () => new Promise((resolve) => setImmediate(resolve));
let runtime;

beforeEach((t) => {
  for (const level of ["debug", "info", "warn", "error"]) t.mock.method(console, level, () => {});
  useAssistant.setState({ active: false, open: false, busy: false, status: "idle", message: "" });
  const storage = new Map([[bindingKey, "account-a"], ["authData", JSON.stringify({ userId: "user-a", tenantId: "tenant-a" })]]);
  globalThis.localStorage = {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: (key) => storage.delete(key),
  };
  globalThis.location = { hash: "#/desktop-list" };
  const pending = new Map();
  const ready = [];
  const waiting = [];
  let sequence = 0;
  runtime = {
    revision: "account-a", accountId: "user-a", decryptionError: false, sent: [], loginClicks: 0, reloads: 0,
    observe() {
      const id = String(++sequence);
      let resolve;
      const promise = new Promise((done) => { resolve = done; });
      pending.set(id, { promise, resolve });
      return id;
    },
    receipt(id) {
      const entry = pending.get(id);
      if (waiting.length) waiting.shift()(entry);
      else ready.push(entry);
      return entry.promise;
    },
    nextReceipt() {
      return ready.length ? Promise.resolve(ready.shift()) : new Promise((done) => waiting.push(done));
    },
  };
  const win = {
    Event, localStorage: globalThis.localStorage, sessionStorage: globalThis.localStorage,
    location: new URL("https://eaichat.ctyun.cn/chat/#/aichat"),
    history: { state: null, replaceState(_state, _title, url) { win.location.href = url; } },
    getComputedStyle: () => ({ display: "block", visibility: "visible" }),
    HTMLInputElement: class {
      set value(value) { this.current = value; }
      get value() { return this.current || ""; }
      dispatchEvent() {}
    },
  };
  function makeDocument(login = false, iam = false) {
    const input = new win.HTMLInputElement();
    const doc = {
      readyState: "complete", defaultView: win, location: win.location, fixtureSessionReady: !login && !iam,
      listeners: new Map(),
      addEventListener(name, handler) { this.listeners.set(name, handler); },
      getElementById: () => ({}),
      querySelector: (selector) => {
        assert.ok(!selector.includes("input-box") && !selector.includes("send-button"), "对话只通过 HTTP 发送");
        return selector.includes("placeholder=") && iam ? input : null;
      },
      querySelectorAll: (selector) => selector !== "button" ? [] :
        login ? [button] : iam ? [{ textContent: "安全登录", disabled: false, click: () => runtime.submit() }] : [],
    };
    const button = {
      textContent: "立即登录", ownerDocument: doc, getClientRects: () => [{}],
      click() {
        runtime.loginClicks++;
        win.location.href = "https://desk.ctyun.cn/cloudB/dy/iam/#/universal/login";
        runtime.document = makeDocument(false, true);
      },
    };
    return doc;
  }
  runtime.document = makeDocument();
  runtime.makeDocument = makeDocument;
  runtime.win = win;
  Object.defineProperty(win, "document", { get: () => runtime.document });
  win.location.reload = () => {
    runtime.reloads++;
    const iam = win.location.origin === "https://desk.ctyun.cn";
    runtime.document = makeDocument(!iam && win.location.hash.startsWith("#/login"), iam);
  };
  win.location.replace = (url) => {
    win.location.href = url;
    runtime.document = makeDocument(url.includes("#/login"));
  };
  const frame = new EventTarget();
  frame.contentWindow = win;
  Object.defineProperty(frame, "contentDocument", { get: () => runtime.document });
  runtime.frame = frame;
  runtime.submit = () => {
    handleAssistantMessage({
      source: win, origin: "https://desk.ctyun.cn",
      data: { eventType: "login-success", payload: { returnUrl: "https://eaichat.ctyun.cn/chat/#/aichat" } },
    });
    return { revision: runtime.revision };
  };
  globalThis.document = { getElementById: () => frame };
  globalThis.__assistantSessionTest = runtime;
});
afterEach(() => {
  for (const [key, value] of originals) {
    if (value === undefined) delete globalThis[key];
    else globalThis[key] = value;
  }
  delete globalThis.__assistantSessionTest;
});

test("Electron 在已绑定助手文档内执行保活，拒绝跨文档沿用旧绑定", async () => {
  await ensureAssistantSession({ silent: true });
  const params = { desktopName: "电脑", desktopUuid: "fixture", deadline: Date.now() + 30_000 };
  await requestAssistantFrameKeepalive(params);
  assert.equal(runtime.keepalive.win, runtime.win);
  assert.deepEqual(runtime.keepalive.params, params);
  runtime.document = runtime.makeDocument();
  await assert.rejects(requestAssistantFrameKeepalive(params), /页面已变化/);
});

test("同账号并发任务共享结果，只发送一次", async () => {
  const first = doMission4();
  const response = await runtime.nextReceipt();
  assert.equal(runtime.frame.inert, true);
  let blocked = false;
  runtime.document.listeners.get("click")({
    isTrusted: true, preventDefault: () => { blocked = true; }, stopImmediatePropagation() {},
  });
  assert.equal(blocked, true);
  const second = doMission4();
  assert.equal(first, second);
  response.resolve({ kind: "response", status: 200 });
  await Promise.all([first, second]);
  assert.equal(runtime.frame.inert, false);
  assert.equal(useAssistant.getState().open, false);
  assert.deepEqual(runtime.sent, ["account-a"]);
});

test("Electron 直接通道同样配置网页登录，一次重载后自动填表登录", async () => {
  runtime.win.location.href = "https://desk.ctyun.cn/cloudB/dy/iam/#/login";
  runtime.document = runtime.makeDocument(false, true);
  await ensureAssistantSession();
  assert.equal(runtime.reloads, 1);
  assert.equal(useAssistant.getState().status, "ready");
  assert.equal(useAssistant.getState().open, false);
});

for (const status of [200, 401]) {
  test(`在途账号切换后不复用旧账号 HTTP ${status}，新账号任务独立发送`, async () => {
    const first = doMission4().catch((error) => error);
    const firstResponse = await runtime.nextReceipt();
    runtime.revision = "account-b";
    localStorage.setItem(bindingKey, "account-b");
    const second = doMission4();
    firstResponse.resolve({ kind: "response", status });
    assert.match((await first).message, /账号已变化/);
    const secondResponse = await runtime.nextReceipt();
    secondResponse.resolve({ kind: "response", status: 200 });
    await second;
    assert.deepEqual(runtime.sent, ["account-a", "account-b"]);
  });
}

test("提交后结果未知时不自动重发", async () => {
  const task = doMission4();
  const response = await runtime.nextReceipt();
  response.resolve({ kind: "timeout" });
  await assert.rejects(task, /结果未确认/);
  assert.deepEqual(runtime.sent, ["account-a"]);
  assert.equal(useAssistant.getState().open, false);
});

test("CAS 退出必须等新 Document，旧登录页不能提前满足退出等待", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  localStorage.removeItem(bindingKey);
  runtime.document = runtime.makeDocument(true);
  runtime.win.location.hash = "#/login";
  let logoutStarted;
  const started = new Promise((resolve) => { logoutStarted = resolve; });
  runtime.win.location.replace = (url) => {
    if (url.includes("/cas/logout")) logoutStarted();
    else {
      runtime.win.location.href = url;
      runtime.document = runtime.makeDocument();
    }
  };
  const login = ensureAssistantSession({ forceReset: true });
  await started;
  await flush();
  assert.equal(runtime.loginClicks, 0);
  runtime.document = runtime.makeDocument(true);
  for (let i = 0; i < 4; i++) {
    t.mock.timers.tick(200);
    await flush();
  }
  await login;
  assert.equal(runtime.loginClicks, 1);
  assert.equal(useAssistant.getState().open, false);
});

function prepareManualLogin() {
  runtime.win.location.href = "https://desk.ctyun.cn/cloudB/dy/iam/#/universal/login";
  runtime.document = runtime.makeDocument(false, true);
  runtime.decryptionError = true;
}

function waitForManualPage() {
  if (useAssistant.getState().open && useAssistant.getState().status === "manual") return Promise.resolve();
  return new Promise((resolve) => {
    const unsubscribe = useAssistant.subscribe((state) => {
      if (state.open && state.status === "manual") { unsubscribe(); resolve(); }
    });
  });
}

test("自动登录失败后才显示人工页，登录成功自动隐藏并继续复用会话", { timeout: 3000 }, async () => {
  prepareManualLogin();
  const ready = waitForManualPage();
  const operation = ensureAssistantSession();
  await ready;
  assert.equal(runtime.frame.inert, false);
  assert.equal(useAssistant.getState().busy, false);
  runtime.submit();
  await operation;
  assert.equal(useAssistant.getState().open, false);
  assert.equal(useAssistant.getState().status, "ready");
  assert.equal(localStorage.getItem(bindingKey), "account-a");
  await ensureAssistantSession();
  assert.equal(useAssistant.getState().open, false);
});

test("缺少保存的密码时可人工登录，完成后自动收起", { timeout: 3000 }, async () => {
  runtime.revision = undefined;
  localStorage.setItem(bindingKey, "account:user-a");
  prepareManualLogin();
  const ready = waitForManualPage();
  const operation = ensureAssistantSession();
  await ready;
  runtime.submit();
  await operation;
  assert.equal(useAssistant.getState().open, false);
  assert.equal(localStorage.getItem(bindingKey), "account:user-a");
});

test("人工登录直接导航回助手时也会自动隐藏", { timeout: 3000 }, async () => {
  prepareManualLogin();
  const ready = waitForManualPage();
  const operation = ensureAssistantSession();
  await ready;
  runtime.win.location.href = "https://eaichat.ctyun.cn/chat/#/aichat";
  runtime.document = runtime.makeDocument();
  await operation;
  assert.equal(useAssistant.getState().open, false);
  assert.equal(localStorage.getItem(bindingKey), "account-a");
});

test("同一页面完成人工验证后自动隐藏", { timeout: 3000 }, async () => {
  let verificationRequired = true;
  const doc = runtime.document;
  const original = doc.querySelectorAll;
  doc.querySelectorAll = (selector) => selector.includes("one-time-code") && verificationRequired
    ? [{ ownerDocument: doc, getClientRects: () => [{}] }] : original(selector);
  const ready = waitForManualPage();
  const operation = ensureAssistantSession();
  await ready;
  verificationRequired = false;
  await operation;
  assert.equal(useAssistant.getState().open, false);
  assert.equal(runtime.document, doc);
});

test("Electron 点我已登录会保留未完成的验证，同页验证通过后立即恢复", { timeout: 3000 }, async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  localStorage.removeItem(bindingKey);
  const doc = runtime.document;
  const original = doc.querySelectorAll;
  doc.querySelectorAll = (selector) => selector.includes("one-time-code")
    ? [{ ownerDocument: doc, getClientRects: () => [{}] }] : original(selector);
  const operation = ensureAssistantSession();
  await waitForManualPage();
  assert.equal(await checkAssistantLogin(), false);
  assert.equal(localStorage.getItem(bindingKey), null);
  assert.equal(useAssistant.getState().open, true);
  doc.querySelectorAll = original;
  assert.equal(await checkAssistantLogin(), true);
  await operation;
  assert.equal(localStorage.getItem(bindingKey), "account-a");
  assert.equal(runtime.reloads, 0);
  assert.equal(useAssistant.getState().open, false);
});

test("Electron 定时器暂停时点我已登录，异步重载完成即可继续", { timeout: 3000 }, async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  localStorage.removeItem(bindingKey);
  runtime.document.fixtureSessionReady = false;
  runtime.win.location.reload = () => {
    runtime.reloads++;
    setImmediate(() => {
      runtime.document = runtime.makeDocument();
      runtime.frame.dispatchEvent(new Event("load"));
    });
  };
  const operation = ensureAssistantSession({ manual: true });
  await waitForManualPage();
  await flush();
  assert.equal(await checkAssistantLogin(), true);
  await operation;
  assert.equal(runtime.reloads, 1);
  assert.equal(localStorage.getItem(bindingKey), "account-a");
  assert.equal(useAssistant.getState().open, false);
});

test("用户关闭人工登录页后停止等待，不重新弹出", { timeout: 3000 }, async () => {
  prepareManualLogin();
  const ready = waitForManualPage();
  const operation = ensureAssistantSession();
  await ready;
  cancelManualAssistantLogin();
  await assert.rejects(operation, /取消手动登录/);
  assert.equal(useAssistant.getState().open, false);
  assert.equal(runtime.frame.inert, false);
});

test("人工登录期间主站账号变化会停止旧流程并隐藏页面", { timeout: 3000 }, async () => {
  prepareManualLogin();
  const ready = waitForManualPage();
  const operation = ensureAssistantSession();
  await ready;
  runtime.revision = "account-b";
  runtime.accountId = "user-b";
  await assert.rejects(operation, /账号已变化/);
  assert.equal(useAssistant.getState().open, false);
  assert.notEqual(localStorage.getItem(bindingKey), "account-b");
});
