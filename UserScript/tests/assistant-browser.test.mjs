import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { registerHooks } from "node:module";
import { createAssistantFrame, memoryStorage } from "./helpers/assistant-frame.mjs";

registerHooks({
  resolve(specifier, context, next) {
    if (/\/src\/utils\/assistant(?:-keepalive)?\.ts$/.test(context.parentURL || "")) {
      const stubs = {
        "./env": "export const isElectronClient = false;",
        "./nativeFunctions": "export const setTimeout = (...args) => globalThis.setTimeout(...args); export const clearTimeout = (...args) => globalThis.clearTimeout(...args);",
        "./credentials": `export const getCredentialStatus = (source = "main") => source === "assistant"
            ? ({ saved: globalThis.__browserAssistantSaved, revision: globalThis.__browserAssistantRevision })
            : ({ saved: globalThis.__browserSaved, revision: globalThis.__browserRevision });
           export const getCurrentAccountId = () => "user-a";
           export const loadCredentials = async (source = "main") => {
             globalThis.__browserCredentialLoads.push(source);
             await globalThis.__browserBeforeCredentials?.();
             if (source === "assistant" && globalThis.__browserAssistantSaved) {
               return { username: "assistant-fixture-user", password: "assistant-fixture-password", revision: globalThis.__browserAssistantRevision };
             }
             return { username: "fixture-user", password: "fixture-password", revision: globalThis.__browserRevision };
           };
           export const prepareAssistantCredentials = async (value) => {
              await globalThis.__browserBeforePrepareAssistant?.();
              globalThis.__browserPreparedAssistant = { ...value };
              return () => { globalThis.__browserCommittedAssistant = true; return true; };
            };`,
      };
      if (stubs[specifier]) return { url: `data:text/javascript,${encodeURIComponent(stubs[specifier])}`, shortCircuit: true };
    }
    if (context.parentURL?.endsWith("/src/utils/assistant-page.ts")) {
      const stubs = {
        "./assistant-http": `export const isAssistantHttpReady = (win, options = {}) => {
            if (win.httpError) throw new Error("fixture incompatible SDK");
            return win.httpReady && (!options.requireModel || win.modelReady !== false);
          };
          export const sendAssistantMessage = (...args) => globalThis.__browserChat(...args);
          export const preventPowerStrategy = (...args) => globalThis.__browserKeepalive(...args);
          export const requestAssistantJson = (...args) => globalThis.__browserJson(...args);`,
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
  doMission4, ensureAssistantSession, handleAssistantMessage, requestAssistantFrameJson,
  cancelManualAssistantLogin, checkAssistantLogin, closeAssistantDrawer, refreshAssistantFrame, releaseAssistantFrame,
  invalidateAssistantAccount,
} = await import("../src/utils/assistant.ts");
const { fetchTokenSnapshot, receiveTokenTask } = await import("../src/utils/token-api.ts");
const { prepareAssistantKeepalive } = await import("../src/utils/assistant-keepalive.ts");
const { installAssistantReceiver } = await import("../src/utils/assistant-bridge.ts");
const { AssistantHttpError } = await import("../src/utils/assistant-response.ts");
const { default: useAssistant } = await import("../src/hooks/useAssistant.ts");
const { logStore } = await import("../src/utils/logger.ts");
const originals = new Map(["window", "document", "location", "localStorage"].map((key) => [key, globalThis[key]]));
const bindingKey = "CTYunPCKeepAlive_ASSISTANT_SESSION";
let fixture;

beforeEach((t) => {
  for (const level of ["debug", "info", "warn", "error"]) t.mock.method(console, level, () => {});
  useAssistant.setState({ active: false, open: false, debugOpen: false, busy: false, status: "idle", message: "" });
  logStore.getState().clear();
  globalThis.__browserSaved = true;
  globalThis.__browserRevision = "account-a";
  globalThis.__browserAssistantSaved = false;
  globalThis.__browserAssistantRevision = undefined;
  globalThis.__browserCredentialLoads = [];
  globalThis.__browserPreparedAssistant = undefined;
  globalThis.__browserCommittedAssistant = false;
  globalThis.__browserBeforeCredentials = undefined;
  globalThis.__browserBeforePrepareAssistant = undefined;
  globalThis.__browserChat = async () => ({ status: 200, text: "fixture reply", finishReason: "stop", format: "sse", eventCount: 2 });
  globalThis.__browserJson = async () => ({ resultCode: 0, data: {} });
  globalThis.__browserKeepalive = async () => true;
  fixture = createAssistantFrame(installAssistantReceiver);
  fixture.onNavigate = (url) => url.includes("/cas/logout") ? "https://eaichat.ctyun.cn/chat/#/login" : url;
  fixture.onSubmit = () => setImmediate(() => fixture.loginSuccess());
  globalThis.window = fixture.parent;
  globalThis.document = { getElementById: () => fixture.frame };
  globalThis.location = new URL("https://pc.ctyun.cn/#/desktop-list");
  globalThis.localStorage = memoryStorage([
    [bindingKey, "account-a"],
    ["authData", JSON.stringify({ userId: "user-a", tenantId: "tenant-a" })],
  ]);
  window.addEventListener("message", handleAssistantMessage);
});

afterEach(() => {
  releaseAssistantFrame();
  fixture.stop();
  for (const [key, value] of originals) {
    if (value === undefined) delete globalThis[key];
    else globalThis[key] = value;
  }
});

function waitForManualPage() {
  if (useAssistant.getState().open && useAssistant.getState().status === "manual") return Promise.resolve();
  return new Promise((resolve) => {
    const unsubscribe = useAssistant.subscribe((state) => {
      if (state.open && state.status === "manual") { unsubscribe(); resolve(); }
    });
  });
}

function holdStateReply(nth = 1) {
  const emit = fixture.parent.emit;
  const held = Promise.withResolvers();
  fixture.parent.emit = (type, event) => {
    if (event.data?.value?.pageId && --nth === 0) {
      fixture.parent.emit = emit;
      held.resolve(() => emit(type, event));
    } else emit(type, event);
  };
  return held.promise;
}

test("浏览器通过消息通道完成对话和 Token 查询，全程无需跨域 DOM 访问", async () => {
  const first = doMission4();
  assert.equal(doMission4(), first);
  await first;
  assert.equal(useAssistant.getState().status, "ready");
  assert.equal(useAssistant.getState().open, false);
  assert.equal(fixture.sent.filter((item) => item.data.request?.action === "chat").length, 1);
  assert.deepEqual(await requestAssistantFrameJson("/ai/portal/v1/platform/cp/usage/summry"), { resultCode: 0, data: {} });
});

test("新工作台路由完成会话检查，不会被改回旧路由或重复进入登录", async () => {
  fixture.navigate("https://eaichat.ctyun.cn/chat/#/mindo/s");
  await ensureAssistantSession();
  assert.equal(useAssistant.getState().status, "ready");
  assert.equal(fixture.child.location.hash, "#/mindo/s");
  assert.equal(fixture.loginClicks, 0);
});

test("协议不兼容立即结束初始化，返回明确原因并释放占用", async () => {
  fixture.child.httpError = true;
  await assert.rejects(ensureAssistantSession(), /助手协议初始化失败/);
  assert.equal(useAssistant.getState().status, "error");
  assert.equal(fixture.frame.inert, false);
  assert.equal(fixture.loginClicks, 0);
  assert.equal(fixture.sent.filter((item) => item.data.request?.action === "state").length, 1);
});

for (const option of ["refresh", "retryInitialization"]) {
  test(`协议初始化失败后 ${option} 只重载一次并恢复会话`, async () => {
    fixture.child.httpError = true;
    await assert.rejects(ensureAssistantSession(), /助手协议初始化失败/);
    fixture.onNavigate = (url) => {
      fixture.child.httpError = false;
      return url;
    };
    await ensureAssistantSession({ [option]: true });
    assert.equal(useAssistant.getState().status, "ready");
    assert.equal(fixture.sent.filter((item) => item.data.request?.action === "reload").length, 1);
    assert.equal(fixture.loginClicks, 0);
  });
}

test("显式恢复后仍不兼容时停止，不循环刷新", async () => {
  fixture.child.httpError = true;
  await assert.rejects(ensureAssistantSession({ retryInitialization: true }), /助手协议初始化失败/);
  assert.equal(fixture.sent.filter((item) => item.data.request?.action === "reload").length, 1);
  assert.equal(fixture.frame.inert, false);
});

test("登录态先于模型就绪时 Token 可以查询，对话等待模型后只发送一次", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  fixture.child.modelReady = false;
  await ensureAssistantSession();
  assert.equal(useAssistant.getState().status, "ready");
  assert.deepEqual(await requestAssistantFrameJson("/ai/portal/v1/platform/cp/usage/summry"), { resultCode: 0, data: {} });
  const operation = doMission4();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(fixture.sent.filter((item) => item.data.request?.action === "chat").length, 0);
  fixture.child.modelReady = true;
  t.mock.timers.tick(200);
  await operation;
  assert.equal(fixture.sent.filter((item) => item.data.request?.action === "chat").length, 1);
  assert.equal(fixture.loginClicks, 0);
});

test("模型一直未就绪时到期结束，对话没有发送也不触发重新登录", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  fixture.child.modelReady = false;
  const operation = assert.rejects(doMission4(), /云端模型加载超时/);
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(45_000);
  await operation;
  assert.equal(fixture.sent.filter((item) => item.data.request?.action === "chat").length, 0);
  assert.equal(fixture.loginClicks, 0);
  assert.equal(fixture.frame.inert, false);
});

test("已有助手会话可以直接绑定，不退出或提交密码", async () => {
  localStorage.removeItem(bindingKey);
  await ensureAssistantSession({ silent: true });
  assert.equal(fixture.loginClicks, 0);
  assert.equal(localStorage.getItem(bindingKey), "account-a");
  assert.ok(!fixture.sent.some((item) => ["clearSession", "submitLogin"].includes(item.data.request?.action)));
});

test("刷新后重新绑定新页面，同页检查可复用绑定结果", async () => {
  await ensureAssistantSession({ silent: true });
  await ensureAssistantSession({ silent: true });
  fixture.navigate("https://eaichat.ctyun.cn/chat/#/aichat");
  await assert.rejects(requestAssistantFrameJson("/ai/portal/v1/platform/cp/usage/summry"), /重新登录/);
  await ensureAssistantSession({ silent: true });
  assert.equal(localStorage.getItem(bindingKey), "account-a");
  assert.equal(useAssistant.getState().status, "ready");
});

test("无密码时通过官方统一认证直接回跳后绑定", async () => {
  globalThis.__browserSaved = false;
  globalThis.__browserRevision = undefined;
  localStorage.removeItem(bindingKey);
  fixture.navigate("https://eaichat.ctyun.cn/chat/#/login");
  const login = ensureAssistantSession({ silent: true });
  await new Promise((resolve) => setImmediate(resolve));
  fixture.loginSuccess();
  await login;
  assert.equal(localStorage.getItem(bindingKey), "account:user-a");
  assert.equal(useAssistant.getState().status, "ready");
  assert.equal(useAssistant.getState().open, false);
  assert.ok(!fixture.sent.some((item) => item.data.request?.action === "submitLogin"));
});

test("未绑定的助手会话可以直接复用且不会清除会话", async () => {
  localStorage.removeItem(bindingKey);
  await ensureAssistantSession({ silent: true });
  assert.equal(useAssistant.getState().status, "ready");
  assert.equal(useAssistant.getState().open, false);
  assert.equal(localStorage.getItem(bindingKey), "account-a");
  assert.ok(!fixture.sent.some((item) => ["clearSession", "submitLogin", "json"].includes(item.data.request?.action)));
});

test("已有助手会话不需要额外操作即可绑定", async () => {
  localStorage.removeItem(bindingKey);
  const operation = ensureAssistantSession({ manual: true });
  await operation;
  assert.equal(useAssistant.getState().open, false);
  assert.equal(localStorage.getItem(bindingKey), "account-a");
});

test("统一登录回跳晚于后台检查结束时，恢复会话并更新状态", async () => {
  globalThis.__browserSaved = false;
  globalThis.__browserRevision = undefined;
  fixture.navigate("https://desk.ctyun.cn/cloudB/dy/iam/#/universal/login?scope=password");
  await assert.rejects(ensureAssistantSession({ silent: true }), /统一登录需要人工登录/);
  fixture.loginSuccess();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(useAssistant.getState().status, "ready");
  assert.equal(localStorage.getItem(bindingKey), "account:user-a");
  assert.equal(fixture.loginClicks, 0);
});

test("无已存密码时仍检查官方入口，需要操作才提示，点击登录可继续", async () => {
  globalThis.__browserSaved = false;
  globalThis.__browserRevision = undefined;
  fixture.navigate("https://eaichat.ctyun.cn/chat/#/login");
  await assert.rejects(ensureAssistantSession({ silent: true }), /统一登录需要人工登录/);
  assert.equal(fixture.loginClicks, 1);
  assert.equal(useAssistant.getState().status, "manual");
  assert.equal(useAssistant.getState().open, false);
  assert.equal(fixture.frame.inert, false);
  const operation = ensureAssistantSession({ manual: true });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(useAssistant.getState().open, true);
  fixture.loginSuccess();
  await operation;
  assert.equal(useAssistant.getState().status, "ready");
  assert.equal(useAssistant.getState().open, false);
});

test("明确失效时退出旧会话，并复用官方 login-success 回跳", async () => {
  localStorage.removeItem(bindingKey);
  await ensureAssistantSession({ forceReset: true });
  assert.equal(fixture.loginClicks, 1);
  assert.equal(localStorage.getItem(bindingKey), "account-a");
  assert.equal(useAssistant.getState().open, false);
  const login = fixture.sent.find((item) => item.data.request?.action === "submitLogin");
  assert.equal(login.targetOrigin, "https://desk.ctyun.cn");
});

test("统一登录回跳后短暂显示登录入口时等待认证恢复，不再次点击或提交", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  fixture.navigate("https://desk.ctyun.cn/cloudB/dy/iam/#/universal/login?scope=password");
  let announceSubmit;
  const submitted = new Promise((resolve) => { announceSubmit = resolve; });
  let submissions = 0;
  fixture.onSubmit = () => {
    submissions++;
    setImmediate(() => {
      fixture.loginSuccess("https://eaichat.ctyun.cn/chat/#/login");
      announceSubmit();
    });
  };
  const operation = ensureAssistantSession();
  await submitted;
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(200);
    assert.equal(useAssistant.getState().open, false);
    assert.notEqual(useAssistant.getState().status, "manual");
  }
  assert.equal(fixture.child.location.hash, "#/login");
  assert.equal(fixture.loginClicks, 0);
  assert.equal(submissions, 1);
  fixture.child.location.hash = "#/aichat";
  fixture.child.httpReady = true;
  t.mock.timers.tick(200);
  await operation;
  assert.equal(useAssistant.getState().status, "ready");
});

for (const step of ["等待助手登录入口", "等待统一登录表单", "等待统一登录成功回跳"]) {
  test(`登录超时明确标出${step}并记录安全状态`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
    const url = step === "等待助手登录入口"
      ? "https://eaichat.ctyun.cn/chat/#/login?ticket=fixture-sensitive-ticket"
      : "https://desk.ctyun.cn/cloudB/dy/iam/#/universal/login?scope=password&ticket=fixture-sensitive-ticket";
    fixture.navigate(url);
    if (step === "等待助手登录入口") fixture.child.document.querySelectorAll = () => [];
    if (step === "等待统一登录表单") fixture.child.document.querySelector = () => null;
    let submissions = 0;
    fixture.onSubmit = () => { submissions++; };
    const manual = waitForManualPage();
    const operation = ensureAssistantSession();
    const cancelled = assert.rejects(operation, /取消手动登录/);
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(45_000);
    await manual;
    const message = useAssistant.getState().message;
    const timeout = logStore.getState().logs.find((entry) => entry.event === "assistant.login.timeout");
    cancelManualAssistantLogin();
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(500);
    await cancelled;
    assert.ok(message.includes(step));
    assert.equal(timeout.context.step, step);
    assert.equal(timeout.context.loginSubmissions, step === "等待统一登录成功回跳" ? 1 : 0);
    assert.equal(submissions, step === "等待统一登录成功回跳" ? 1 : 0);
    assert.equal(timeout.context.loginConfirmed, false);
    assert.doesNotMatch(JSON.stringify(logStore.getState().logs), /fixture-sensitive-ticket|fixture-password/);
  });
}

test("浏览器人工登录成功后收起抽屉并继续任务", async () => {
  globalThis.__browserSaved = false;
  fixture.navigate("https://desk.ctyun.cn/cloudB/dy/iam/#/universal/login");
  const manual = waitForManualPage();
  const operation = doMission4();
  await manual;
  assert.equal(useAssistant.getState().status, "manual");
  fixture.loginSuccess();
  await operation;
  assert.equal(useAssistant.getState().open, false);
  assert.equal(useAssistant.getState().status, "ready");
});

test("我已登录在自动轮询暂停时立即恢复原任务，连点只检查和发送一次", { timeout: 3000 }, async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  globalThis.__browserSaved = false;
  localStorage.removeItem(bindingKey);
  fixture.navigate("https://desk.ctyun.cn/cloudB/dy/iam/#/universal/login?scope=password");
  const operation = doMission4();
  await waitForManualPage();
  await new Promise((resolve) => setImmediate(resolve));
  fixture.navigate("https://eaichat.ctyun.cn/chat/#/mindo/s");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(useAssistant.getState().open, true);
  const start = fixture.sent.length;
  const first = checkAssistantLogin();
  assert.equal(checkAssistantLogin(), first);
  assert.equal(await first, true);
  await operation;
  assert.equal(useAssistant.getState().open, false);
  assert.equal(useAssistant.getState().status, "ready");
  assert.equal(localStorage.getItem(bindingKey), "account-a");
  assert.deepEqual(fixture.sent.slice(start).map(item => item.data.request?.action).filter(Boolean),
    ["state", "state", "chat"]);
  assert.equal(logStore.getState().logs.filter(l => l.event === "assistant.login.manual_succeeded").length, 1);
});

test("自动探测回执卡住时可以点我已登录，迟到的回执不会重复完成", { timeout: 3000 }, async () => {
  const held = holdStateReply();
  const operation = ensureAssistantSession({ manual: true });
  const release = await held;
  assert.equal(await checkAssistantLogin(), true);
  await operation;
  release();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(useAssistant.getState().open, false);
  assert.equal(logStore.getState().logs.filter(l => l.event === "assistant.login.manual_succeeded").length, 1);
});

for (const recovers of [true, false]) {
  test(`工作台初始化失败时我已登录只重载一次，${recovers ? "恢复会话" : "仍失败时保留登录页"}`, { timeout: 4000 }, async () => {
    localStorage.removeItem(bindingKey);
    fixture.child.httpError = true;
    const operation = ensureAssistantSession({ manual: true });
    await waitForManualPage();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(fixture.reloads, 0);
    fixture.onNavigate = url => { fixture.child.httpError = !recovers; return url; };
    assert.equal(await checkAssistantLogin(), recovers);
    assert.equal(fixture.reloads, 1);
    assert.equal(fixture.loginClicks, 0);
    assert.equal(useAssistant.getState().open, !recovers);
    assert.equal(localStorage.getItem(bindingKey), recovers ? "account-a" : null);
    if (recovers) await operation;
    else {
      assert.match(useAssistant.getState().message, /刷新/);
      closeAssistantDrawer();
      await assert.rejects(operation, /取消手动登录/);
    }
  });
}

for (const action of ["关闭", "刷新", "切换账号"]) {
  test(`点击我已登录后${action}，迟到的成功回执不会绑定旧会话`, { timeout: 3000 }, async () => {
    localStorage.removeItem(bindingKey);
    useAssistant.setState({ active: true, debugOpen: true });
    const held = holdStateReply();
    const check = checkAssistantLogin();
    const release = await held;
    if (action === "关闭") closeAssistantDrawer();
    else if (action === "刷新") await refreshAssistantFrame();
    else {
      globalThis.__browserRevision = "account-b";
      invalidateAssistantAccount();
    }
    release();
    assert.equal(await check, false);
    assert.equal(localStorage.getItem(bindingKey), null);
    assert.notEqual(useAssistant.getState().status, "ready");
    assert.equal(fixture.frame.inert, false);
  });
}

test("官方密码登录候选在登录成功后自动提交助手密文", async () => {
  globalThis.__browserSaved = false;
  globalThis.__browserRevision = undefined;
  fixture.navigate("https://desk.ctyun.cn/cloudB/dy/iam/#/universal/login?scope=password");
  const operation = ensureAssistantSession({ manual: true });
  await waitForManualPage();
  for (let attempt = 0; attempt < 100 && !fixture.sent.some((item) =>
    item.data.channel === "CTYunPCKeepAlive:assistant-credential-capture:v1" && item.data.type === "arm"); attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  for (let attempt = 0; attempt < 100 && !fixture.replies.some((item) =>
    item.data.channel === "CTYunPCKeepAlive:assistant-credential-capture:v1" && item.data.type === "ready"); attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.ok(fixture.replies.some((item) =>
    item.data.channel === "CTYunPCKeepAlive:assistant-credential-capture:v1" && item.data.type === "ready"));
  await new Promise((resolve) => setTimeout(resolve, 250));
  fixture.loginForm.username.value = "assistant-user";
  fixture.loginForm.password.value = "assistant-password";
  fixture.child.document.emit("click", {
    type: "click", isTrusted: true, target: fixture.loginForm.button,
    preventDefault() {}, stopImmediatePropagation() {},
  });
  await operation;
  assert.deepEqual(globalThis.__browserPreparedAssistant, {
    username: "assistant-user", password: "assistant-password",
  });
  assert.equal(globalThis.__browserCommittedAssistant, true);
  const candidate = fixture.replies.find((item) =>
    item.data.channel === "CTYunPCKeepAlive:assistant-credential-capture:v1" && item.data.type === "candidate");
  assert.ok(candidate);
  assert.equal(candidate.targetOrigin, "https://pc.ctyun.cn");
  assert.doesNotMatch(JSON.stringify(candidate.data), /assistant-user|assistant-password/);
  assert.equal(useAssistant.getState().status, "ready");
});

test("助手重登优先读取独立助手凭据", async () => {
  globalThis.__browserAssistantSaved = true;
  globalThis.__browserAssistantRevision = "assistant-revision";
  let submitted;
  fixture.onSubmit = (value) => { submitted = value; setImmediate(() => fixture.loginSuccess()); };
  fixture.navigate("https://desk.ctyun.cn/cloudB/dy/iam/#/universal/login?scope=password");
  await ensureAssistantSession();
  assert.deepEqual(globalThis.__browserCredentialLoads, ["assistant"]);
  assert.equal(submitted.username, "assistant-fixture-user");
  assert.equal(submitted.password, "assistant-fixture-password");
});

test("助手凭据不存在时沿用主站凭据完成自动登录", async () => {
  let submitted;
  fixture.onSubmit = (value) => { submitted = value; setImmediate(() => fixture.loginSuccess()); };
  fixture.navigate("https://desk.ctyun.cn/cloudB/dy/iam/#/universal/login?scope=password");
  await ensureAssistantSession();
  assert.deepEqual(globalThis.__browserCredentialLoads, ["main"]);
  assert.equal(submitted.username, "fixture-user");
  assert.equal(submitted.password, "fixture-password");
});

async function prepareManualPasswordLogin() {
  globalThis.__browserSaved = false;
  globalThis.__browserRevision = undefined;
  localStorage.removeItem(bindingKey);
  fixture.onSubmit = () => {};
  fixture.navigate("https://desk.ctyun.cn/cloudB/dy/iam/#/universal/login?scope=password");
  const operation = ensureAssistantSession({ manual: true });
  await waitForManualPage();
  for (let attempt = 0; attempt < 100 && !fixture.sent.some((item) =>
    item.data.channel === "CTYunPCKeepAlive:assistant-credential-capture:v1" && item.data.type === "arm"); attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  for (let attempt = 0; attempt < 100 && !fixture.replies.some((item) =>
    item.data.channel === "CTYunPCKeepAlive:assistant-credential-capture:v1" && item.data.type === "ready"); attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.ok(fixture.replies.some((item) =>
    item.data.channel === "CTYunPCKeepAlive:assistant-credential-capture:v1" && item.data.type === "ready"));
  fixture.loginForm.username.value = "assistant-user";
  fixture.loginForm.password.value = "assistant-password";
  fixture.child.document.emit("click", {
    type: "click", isTrusted: true, target: fixture.loginForm.button,
    preventDefault() {}, stopImmediatePropagation() {},
  });
  for (let attempt = 0; attempt < 100 && !globalThis.__browserPreparedAssistant; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.ok(globalThis.__browserPreparedAssistant);
  assert.equal(await checkAssistantLogin(), false);
  assert.equal(globalThis.__browserCommittedAssistant, false);
  assert.equal(useAssistant.getState().open, true);
  fixture.loginSuccess();
  await new Promise((resolve) => setImmediate(resolve));
  return { operation };
}

test("我已登录只在官方密码登录成功后保存一次助手凭据", { timeout: 5000 }, async () => {
  const { operation } = await prepareManualPasswordLogin();
  assert.equal(await checkAssistantLogin(), true);
  await operation;
  assert.equal(globalThis.__browserCommittedAssistant, true);
  assert.equal(logStore.getState().logs.filter(l => l.event === "credentials.assistant.saved").length, 1);
  assert.equal(useAssistant.getState().open, false);
});

test("点击我已登录后在保存前关闭抽屉，不留下会话绑定或迟到的凭据", { timeout: 5000 }, async () => {
  const { operation } = await prepareManualPasswordLogin();
  const held = holdStateReply(2);
  const check = checkAssistantLogin();
  const release = await held;
  assert.equal(localStorage.getItem(bindingKey), null);
  closeAssistantDrawer();
  await assert.rejects(operation, /取消手动登录/);
  assert.equal(await check, false);
  release();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(globalThis.__browserCommittedAssistant, false);
  assert.equal(localStorage.getItem(bindingKey), null);
  assert.notEqual(useAssistant.getState().status, "ready");
});

for (const change of ["出现验证码", "登录态失效"]) {
  test(`点我已登录后保存前${change}，继续等待有效登录`, { timeout: 5000 }, async () => {
    const { operation } = await prepareManualPasswordLogin();
    const held = holdStateReply();
    const check = checkAssistantLogin();
    const release = await held;
    if (change === "出现验证码") fixture.verificationRequired = true;
    else fixture.child.httpReady = false;
    release();
    assert.equal(await check, false);
    assert.equal(globalThis.__browserCommittedAssistant, false);
    assert.equal(localStorage.getItem(bindingKey), null);
    assert.equal(useAssistant.getState().status, "manual");
    assert.equal(useAssistant.getState().open, true);
    fixture.verificationRequired = false;
    fixture.child.httpReady = true;
    assert.equal(await checkAssistantLogin(), true);
    await operation;
    assert.equal(localStorage.getItem(bindingKey), "account:user-a");
    assert.equal(globalThis.__browserCommittedAssistant, change !== "出现验证码");
  });
}

test("密码错误提示仍显示时立即重试，旧候选失效且新密码仍保存", async () => {
  globalThis.__browserSaved = false;
  globalThis.__browserRevision = undefined;
  fixture.navigate("https://desk.ctyun.cn/cloudB/dy/iam/#/universal/login?scope=password");
  let submissions = 0;
  fixture.onSubmit = () => {
    submissions++;
    if (submissions === 1) fixture.loginError = true;
    else {
      fixture.loginError = false;
      setImmediate(() => fixture.loginSuccess());
    }
  };
  const operation = ensureAssistantSession({ manual: true });
  await waitForManualPage();
  for (let attempt = 0; attempt < 100 && !fixture.replies.some((item) => item.data.type === "ready"); attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  fixture.loginForm.username.value = "assistant-user";
  fixture.loginForm.password.value = "wrong-password";
  fixture.child.document.emit("click", {
    type: "click", isTrusted: true, target: fixture.loginForm.button,
    preventDefault() {}, stopImmediatePropagation() {},
  });
  for (let attempt = 0; attempt < 100 && !globalThis.__browserPreparedAssistant; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(globalThis.__browserCommittedAssistant, false);
  await new Promise((resolve) => setTimeout(resolve, 600));
  assert.equal(fixture.loginError, true);
  fixture.loginForm.password.value = "correct-password";
  fixture.child.document.emit("input", {
    type: "input", isTrusted: true, target: fixture.loginForm.password,
  });
  fixture.child.document.emit("click", {
    type: "click", isTrusted: true, target: fixture.loginForm.button,
    preventDefault() {}, stopImmediatePropagation() {},
  });
  for (let attempt = 0; attempt < 100 && submissions < 2; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  // 模拟没有捕获监听器时由登录页原生 click 提交，确保仍能检出漏存。
  if (submissions < 2) fixture.onSubmit({
    username: fixture.loginForm.username.value,
    password: fixture.loginForm.password.value,
  });
  await operation;
  for (let attempt = 0; attempt < 100 && !globalThis.__browserCommittedAssistant; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(submissions, 2);
  assert.equal(globalThis.__browserPreparedAssistant.password, "correct-password");
  assert.equal(globalThis.__browserCommittedAssistant, true);
});

test("密码密文准备晚于登录成功时仍在会话就绪后保存", async () => {
  globalThis.__browserSaved = false;
  globalThis.__browserRevision = undefined;
  fixture.navigate("https://desk.ctyun.cn/cloudB/dy/iam/#/universal/login?scope=password");
  let releasePreparation;
  const preparationStarted = Promise.withResolvers();
  globalThis.__browserBeforePrepareAssistant = () => {
    preparationStarted.resolve();
    return new Promise((resolve) => { releasePreparation = resolve; });
  };
  const operation = ensureAssistantSession({ manual: true });
  await waitForManualPage();
  for (let attempt = 0; attempt < 100 && !fixture.replies.some((item) => item.data.type === "ready"); attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  fixture.loginForm.username.value = "assistant-user";
  fixture.loginForm.password.value = "assistant-password";
  fixture.child.document.emit("click", {
    type: "click", isTrusted: true, target: fixture.loginForm.button,
    preventDefault() {}, stopImmediatePropagation() {},
  });
  await preparationStarted.promise;
  await operation;
  assert.equal(globalThis.__browserCommittedAssistant, false);
  releasePreparation();
  for (let attempt = 0; attempt < 100 && !globalThis.__browserCommittedAssistant; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(globalThis.__browserCommittedAssistant, true);
});

test("一次登录后出现验证提示立即转人工，验证码随后出现也不再次自动提交", async () => {
  fixture.navigate("https://desk.ctyun.cn/cloudB/dy/iam/#/universal/login?scope=password");
  let submissions = 0;
  fixture.onSubmit = () => {
    submissions++;
    fixture.verificationMessage = "本次登录需要验证";
  };
  const opened = waitForManualPage();
  const operation = ensureAssistantSession();
  await opened;
  assert.match(useAssistant.getState().message, /验证码或二次验证/);
  assert.equal(fixture.frame.inert, false);
  assert.equal(useAssistant.getState().busy, false);
  assert.equal(submissions, 1);
  fixture.verificationMessage = "";
  fixture.verificationRequired = true;
  assert.equal(useAssistant.getState().open, true);
  assert.equal(await checkAssistantLogin(), false);
  assert.match(useAssistant.getState().message, /验证码或二次验证/);
  assert.equal(useAssistant.getState().open, true);
  assert.equal(submissions, 1);
  fixture.verificationRequired = false;
  fixture.loginSuccess();
  await operation;
  assert.equal(useAssistant.getState().open, false);
  assert.equal(useAssistant.getState().status, "ready");
  assert.equal(submissions, 1);
});

test("探测就绪后才出现验证码，接收端阻止填表并让主站转人工", async () => {
  fixture.navigate("https://desk.ctyun.cn/cloudB/dy/iam/#/universal/login?scope=password");
  globalThis.__browserBeforeCredentials = () => { fixture.verificationRequired = true; };
  let submissions = 0;
  fixture.onSubmit = () => { submissions++; };
  const opened = waitForManualPage();
  const operation = ensureAssistantSession();
  await opened;
  assert.match(useAssistant.getState().message, /验证码或二次验证/);
  assert.equal(fixture.frame.inert, false);
  assert.equal(submissions, 0);
  assert.equal(fixture.child.document.querySelector('input[placeholder="密码"]').value, "");
  cancelManualAssistantLogin();
  await assert.rejects(operation, /取消手动登录/);
});

test("主动登录立即展开抽屉，保持人工输入与自动检测，不自动填表", async () => {
  fixture.navigate("https://desk.ctyun.cn/cloudB/dy/iam/#/universal/login?scope=password");
  const opened = waitForManualPage();
  const operation = ensureAssistantSession({ manual: true });
  assert.equal(useAssistant.getState().open, true);
  await opened;
  fixture.loginForm.username.value = "fixture-user";
  assert.equal(await checkAssistantLogin(), false);
  assert.match(useAssistant.getState().message, /尚未检测到登录成功/);
  assert.equal(fixture.loginForm.username.value, "fixture-user");
  assert.equal(fixture.reloads, 0);
  assert.equal(useAssistant.getState().open, true);
  assert.equal(fixture.sent.filter((item) => item.data.request?.action === "submitLogin").length, 0);
  fixture.loginSuccess();
  await operation;
  assert.equal(useAssistant.getState().open, false);
  assert.equal(useAssistant.getState().status, "ready");
});

test("打开抽屉时已登录，自动绑定并收起", async () => {
  localStorage.removeItem(bindingKey);
  const page = fixture.child.document;
  const operation = ensureAssistantSession({ manual: true });
  assert.equal(useAssistant.getState().open, true);
  await operation;
  assert.equal(fixture.child.document, page);
  assert.equal(localStorage.getItem(bindingKey), "account-a");
  assert.equal(useAssistant.getState().status, "ready");
  assert.equal(useAssistant.getState().open, false);
  assert.equal(fixture.loginClicks, 0);
});

test("同一文档延迟恢复登录态，自动检测不依赖 login-success", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  fixture.child.httpReady = false;
  const opened = waitForManualPage();
  const operation = ensureAssistantSession({ manual: true });
  await opened;
  await new Promise((resolve) => setImmediate(resolve));
  fixture.child.httpReady = true;
  t.mock.timers.tick(500);
  await operation;
  assert.equal(useAssistant.getState().open, false);
  assert.equal(useAssistant.getState().status, "ready");
  assert.equal(fixture.loginClicks, 0);
});

test("主动登录刚展开就关闭时取消初始化，不再次弹出抽屉", async () => {
  const operation = ensureAssistantSession({ manual: true });
  assert.equal(useAssistant.getState().open, true);
  cancelManualAssistantLogin();
  await assert.rejects(operation, /取消手动登录/);
  assert.equal(useAssistant.getState().open, false);
  assert.equal(fixture.sent.filter((item) => item.data.request).length, 0);
});

test("首次页面状态响应较慢时关闭抽屉，迟到响应不重新打开", async () => {
  const emit = fixture.parent.emit.bind(fixture.parent);
  let delayed;
  let announce;
  const received = new Promise((resolve) => { announce = resolve; });
  fixture.parent.emit = (type, event) => {
    if (!delayed && event.data?.value?.pageId) {
      delayed = [type, event];
      announce();
    } else emit(type, event);
  };
  const operation = ensureAssistantSession({ manual: true });
  await received;
  cancelManualAssistantLogin();
  emit(...delayed);
  await assert.rejects(operation, /取消手动登录/);
  assert.equal(useAssistant.getState().open, false);
});

test("同一页面恢复会话后自动收起登录抽屉", async () => {
  fixture.navigate("https://eaichat.ctyun.cn/chat/#/login");
  const opened = waitForManualPage();
  const operation = ensureAssistantSession({ manual: true });
  await opened;
  fixture.child.location.hash = "#/aichat";
  fixture.child.httpReady = true;
  await operation;
});

test("浏览器用户关闭人工登录后停止等待", async () => {
  globalThis.__browserSaved = false;
  fixture.navigate("https://desk.ctyun.cn/cloudB/dy/iam/#/universal/login");
  const manual = waitForManualPage();
  const operation = ensureAssistantSession();
  await manual;
  cancelManualAssistantLogin();
  await assert.rejects(operation, /取消手动登录/);
  assert.equal(useAssistant.getState().open, false);
});

test("浏览器明确 401 时重新登录一次，结果未知时保持单次发送", async () => {
  let calls = 0;
  globalThis.__browserChat = async () => {
    calls++;
    if (calls === 1) throw new AssistantHttpError("unauthorized", "fixture auth", 401, true);
    return { status: 200, text: "fixture reply", finishReason: "stop", format: "sse", eventCount: 2 };
  };
  await doMission4();
  assert.equal(calls, 2);
  calls = 0;
  globalThis.__browserChat = async () => { calls++; throw new AssistantHttpError("timeout", "结果未确认"); };
  await assert.rejects(doMission4(), /结果未确认/);
  assert.equal(calls, 1);
});

test("状态探测期间主站账号变化时不会发送旧账号的对话", async () => {
  const emit = fixture.parent.emit.bind(fixture.parent);
  fixture.parent.emit = (type, event) => {
    if (event.data?.value?.chatReady && useAssistant.getState().status === "ready") {
      globalThis.__browserRevision = "account-b";
    }
    emit(type, event);
  };
  await assert.rejects(doMission4(), /账号已变化/);
  assert.equal(fixture.sent.filter((item) => item.data.request?.action === "chat").length, 0);
});

test("Token 请求期间切换账号后，旧账号的鉴权回执不能触发新账号重登", async () => {
  await ensureAssistantSession();
  let rejectRequest;
  let started;
  const received = new Promise((resolve) => { started = resolve; });
  globalThis.__browserJson = () => new Promise((_, reject) => {
    rejectRequest = reject;
    started();
  });
  const operation = requestAssistantFrameJson("/ai/portal/v1/platform/cp/usage/summry");
  await received;
  globalThis.__browserRevision = "account-b";
  rejectRequest(new AssistantHttpError("unauthorized", "fixture auth", 401, true));
  await assert.rejects(operation, /账号已变化/);
});

test("Token 用量先返回 401、任务列表后结束，聚合完成不能让新账号退出", async () => {
  const pending = Promise.withResolvers();
  const started = Promise.withResolvers();
  globalThis.__browserJson = async (_win, path) => {
    if (path.includes("usage")) throw new AssistantHttpError("unauthorized", "fixture auth", 401, true);
    started.resolve();
    return pending.promise;
  };
  const load = fetchTokenSnapshot({ silent: true });
  await started.promise;
  await new Promise((resolve) => setImmediate(resolve));
  globalThis.__browserRevision = "account-b";
  invalidateAssistantAccount();
  await ensureAssistantSession();
  pending.resolve({ data: { code: 0, data: [] } });
  await assert.rejects(load, /账号已变化/);
  assert.ok(!fixture.sent.some((item) => item.data.request?.action === "clearSession"));
  assert.equal(localStorage.getItem(bindingKey), "account-b");
  assert.equal(useAssistant.getState().status, "ready");
});

test("旧账号的对话未完成时切换账号，迟到的失败只结束旧任务", async () => {
  const pending = Promise.withResolvers();
  const started = Promise.withResolvers();
  globalThis.__browserChat = async () => { started.resolve(); return pending.promise; };
  const mission = doMission4();
  await started.promise;
  globalThis.__browserRevision = "account-b";
  invalidateAssistantAccount();
  await ensureAssistantSession();
  pending.reject(new AssistantHttpError("timeout", "结果未确认"));
  await assert.rejects(mission, /账号已变化/);
  assert.equal(useAssistant.getState().status, "ready");
  assert.equal(localStorage.getItem(bindingKey), "account-b");
});

test("普通检查期间收到两次强制重登请求，仍复位一次", async () => {
  await Promise.all([ensureAssistantSession(), ensureAssistantSession({ forceReset: true }),
    ensureAssistantSession({ forceReset: true })]);
  assert.equal(fixture.sent.filter((item) => item.data.request?.action === "clearSession").length, 1);
  assert.equal(fixture.loginClicks, 1);
});

const prepare = (extra = {}) => prepareAssistantKeepalive({
  id: "internal", objName: "办公电脑", foreignDesktopId: "foreign-uuid", ...extra,
}, { runId: "test-keepalive", source: "scheduled" });
const keepaliveMessages = () => fixture.sent.filter((item) => item.data.request?.action === "keepalive");

test("助手保活只把名称、UUID 和截止时间发给已绑定的助手页面，无需聊天模型", async () => {
  fixture.child.modelReady = false;
  const before = Date.now();
  await prepare()();
  const [sent] = keepaliveMessages();
  assert.equal(sent.targetOrigin, "https://eaichat.ctyun.cn");
  assert.ok(sent.data.pageId);
  const { deadline, ...params } = sent.data.request.params;
  assert.deepEqual(params, { desktopName: "办公电脑", desktopUuid: "foreign-uuid" });
  assert.ok(deadline >= before + 30_000 && deadline <= Date.now() + 30_000);
  assert.equal(fixture.reloads, 0);
  assert.equal(useAssistant.getState().open, false);
  globalThis.__browserKeepalive = async () => undefined;
  await assert.rejects(prepare()(), /成功回执/);
});

test("缺少 UUID 或排队期间主站账号变化不发起助手登录及请求", async () => {
  for (const uuid of [undefined, "", "pool-123", "preemption-456"]) {
    await assert.rejects(prepare({ foreignDesktopId: null, uuid })(), /UUID/);
  }
  const queued = prepare();
  invalidateAssistantAccount();
  await assert.rejects(queued(), /账号已变化/);
  assert.equal(fixture.sent.filter((item) => item.data.request).length, 0);
});

test("官方 SDK 的 uuid 对应原始 foreignDesktopId，优先使用原始字段，保留显示名称", async () => {
  await prepare({ foreignDesktopId: undefined, uuid: "sdk-uuid" })();
  await prepare({ uuid: "other" })();
  assert.deepEqual(keepaliveMessages().map(({ data }) => [data.request.params.desktopUuid, data.request.params.desktopName]),
    [["sdk-uuid", "办公电脑"], ["foreign-uuid", "办公电脑"]]);
});

test("助手保活遇到人工验证时静默结束，不弹登录抽屉", async () => {
  fixture.verificationRequired = true;
  await assert.rejects(prepare()(), /验证/);
  assert.equal(useAssistant.getState().open, false);
  assert.equal(keepaliveMessages().length, 0);
});

test("保活首次 401 静默重登一次，第二次失败即结束，两次请求共用截止时间", async () => {
  globalThis.__browserKeepalive = async () => { throw new AssistantHttpError("unauthorized", "失效", 401, true); };
  await assert.rejects(prepare()(), /失效/);
  const sent = keepaliveMessages();
  assert.equal(sent.length, 2);
  assert.equal(sent[0].data.request.params.deadline, sent[1].data.request.params.deadline);
  assert.equal(fixture.loginClicks, 1);
  assert.equal(useAssistant.getState().open, false);
});

test("保活 401 等待在途 Token 领取完成，再失效绑定并重登一次", async () => {
  const started = Promise.withResolvers();
  const receipt = Promise.withResolvers();
  globalThis.__browserJson = () => { started.resolve(); return receipt.promise; };
  const claim = receiveTokenTask(3001, 1);
  await started.promise;
  let attempts = 0;
  globalThis.__browserKeepalive = async () => {
    if (++attempts === 1) throw new AssistantHttpError("unauthorized", "失效", 401, true);
    return true;
  };
  let bindingDuringLogin;
  fixture.onSubmit = () => {
    bindingDuringLogin = localStorage.getItem(bindingKey);
    setImmediate(() => fixture.loginSuccess());
  };
  const operation = prepare()();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(attempts, 1);
  assert.equal(localStorage.getItem(bindingKey), "account-a");
  assert.ok(!fixture.sent.some((item) => item.data.request?.action === "clearSession"));
  receipt.resolve({ data: { code: 0, data: true } });
  await claim;
  await operation;
  assert.equal(attempts, 2);
  assert.equal(bindingDuringLogin, null);
  assert.equal(localStorage.getItem(bindingKey), "account-a");
  assert.equal(fixture.loginClicks, 1);
  assert.equal(fixture.sent.filter((item) => item.data.request?.action === "json").length, 1);
});

test("对话持续超过保活期限时，排队的 401 重登不会中断对话或在结束后补跑", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_000_000 });
  const started = Promise.withResolvers();
  const response = Promise.withResolvers();
  globalThis.__browserChat = () => { started.resolve(); return response.promise; };
  const chat = doMission4();
  await started.promise;
  globalThis.__browserKeepalive = async () => { throw new AssistantHttpError("unauthorized", "失效", 401, true); };
  const expired = assert.rejects(prepare()(), /保活超时/);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(keepaliveMessages().length, 1);
  t.mock.timers.tick(30_000);
  await expired;
  response.resolve({ status: 200, text: "fixture reply", finishReason: "stop", format: "sse", eventCount: 2 });
  await chat;
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(!fixture.sent.some((item) => item.data.request?.action === "clearSession"));
  assert.equal(keepaliveMessages().length, 1);
  assert.equal(localStorage.getItem(bindingKey), "account-a");
});

for (const expired of [false, true]) {
  test(`保活 401 排队期间人工登录成功，${expired ? "已超时则停止" : "复用新会话重试"}，不会退出新会话`, async (t) => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_000_000 });
    const started = Promise.withResolvers();
    const first = Promise.withResolvers();
    globalThis.__browserKeepalive = () => { started.resolve(); return first.promise; };
    const operation = prepare()();
    await started.promise;
    fixture.child.httpReady = false;
    const login = ensureAssistantSession({ manual: true });
    await waitForManualPage();
    globalThis.__browserKeepalive = async () => true;
    first.reject(new AssistantHttpError("unauthorized", "失效", 401, true));
    await new Promise((resolve) => setImmediate(resolve));
    if (expired) {
      const timedOut = assert.rejects(operation, /保活超时/);
      t.mock.timers.tick(30_000);
      await timedOut;
    }
    fixture.child.httpReady = true;
    await checkAssistantLogin();
    await login;
    if (!expired) await operation;
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(keepaliveMessages().length, expired ? 1 : 2);
    assert.equal(localStorage.getItem(bindingKey), "account-a");
    assert.ok(!fixture.sent.some((item) => item.data.request?.action === "clearSession"));
  });
}

test("助手保活等待人工登录超时仅结束本次保活，原登录仍能继续且不会补发", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_000_000 });
  fixture.navigate("https://desk.ctyun.cn/cloudB/dy/iam/#/universal/login?scope=password");
  const login = ensureAssistantSession({ manual: true });
  await waitForManualPage();
  const rejected = assert.rejects(prepare()(), /保活超时/);
  t.mock.timers.tick(30_000);
  await rejected;
  assert.equal(useAssistant.getState().open, true);
  fixture.navigate("https://eaichat.ctyun.cn/chat/#/aichat");
  await new Promise((resolve) => setImmediate(resolve));
  await checkAssistantLogin();
  await login;
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(keepaliveMessages().length, 0);
  assert.equal(useAssistant.getState().status, "ready");
});

test("助手保活在途切换账号，旧请求迟到的 401 不触发重登", async () => {
  const pending = Promise.withResolvers();
  const started = Promise.withResolvers();
  globalThis.__browserKeepalive = () => { started.resolve(); return pending.promise; };
  const request = prepare()();
  await started.promise;
  globalThis.__browserRevision = "account-b";
  invalidateAssistantAccount();
  await ensureAssistantSession();
  pending.reject(new AssistantHttpError("unauthorized", "失效", 401, true));
  await assert.rejects(request, /账号已变化/);
  assert.equal(fixture.loginClicks, 0);
  assert.equal(localStorage.getItem(bindingKey), "account-b");
});
