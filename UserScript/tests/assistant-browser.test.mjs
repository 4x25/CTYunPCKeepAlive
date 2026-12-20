import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { registerHooks } from "node:module";
import { createAssistantFrame, memoryStorage } from "./helpers/assistant-frame.mjs";

registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.endsWith("/src/utils/assistant.ts")) {
      const stubs = {
        "./env": "export const isElectronClient = false;",
        "./nativeFunctions": "export const setTimeout = (...args) => globalThis.setTimeout(...args);",
        "./credentials": `export const getCredentialStatus = () => ({ saved: globalThis.__browserSaved, revision: globalThis.__browserRevision });
          export const getCurrentAccountId = () => "user-a";
          export const loadCredentials = async () => {
            await globalThis.__browserBeforeCredentials?.();
            return { username: "fixture-user", password: "fixture-password", revision: globalThis.__browserRevision };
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
          export const requestAssistantJson = (...args) => globalThis.__browserJson(...args);`,
        "./assistant-identity": `export const readAssistantIdentity = async (win) => {
          win.identityReads = (win.identityReads || 0) + 1;
          return win.readIdentity ? win.readIdentity() : { tenantIds: win.tenantIds, userId: "user-a" };
        };`,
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
  cancelManualAssistantLogin, releaseAssistantFrame,
  checkAssistantLogin, refreshAssistantFrame, invalidateAssistantAccount,
} = await import("../src/utils/assistant.ts");
const { fetchTokenSnapshot } = await import("../src/utils/token-api.ts");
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
  globalThis.__browserBeforeCredentials = undefined;
  globalThis.__browserChat = async () => ({ status: 200, text: "fixture reply", finishReason: "stop", format: "sse", eventCount: 2 });
  globalThis.__browserJson = async () => ({ resultCode: 0, data: {} });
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

test("浏览器通过消息通道完成对话和 Token 查询，全程无需跨域 DOM 访问", async () => {
  const first = doMission4();
  assert.equal(doMission4(), first);
  await first;
  assert.equal(useAssistant.getState().status, "ready");
  assert.equal(useAssistant.getState().open, false);
  assert.equal(fixture.sent.filter((item) => item.data.request.action === "chat").length, 1);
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
  assert.equal(fixture.sent.length, 1);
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
    assert.equal(fixture.sent.filter((item) => item.data.request.action === "reload").length, 1);
    assert.equal(fixture.loginClicks, 0);
  });
}

test("显式恢复后仍不兼容时停止，不循环刷新", async () => {
  fixture.child.httpError = true;
  await assert.rejects(ensureAssistantSession({ retryInitialization: true }), /助手协议初始化失败/);
  assert.equal(fixture.sent.filter((item) => item.data.request.action === "reload").length, 1);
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
  assert.equal(fixture.sent.filter((item) => item.data.request.action === "chat").length, 0);
  fixture.child.modelReady = true;
  t.mock.timers.tick(200);
  await operation;
  assert.equal(fixture.sent.filter((item) => item.data.request.action === "chat").length, 1);
  assert.equal(fixture.loginClicks, 0);
});

test("模型一直未就绪时到期结束，对话没有发送也不触发重新登录", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  fixture.child.modelReady = false;
  const operation = assert.rejects(doMission4(), /云端模型加载超时/);
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(45_000);
  await operation;
  assert.equal(fixture.sent.filter((item) => item.data.request.action === "chat").length, 0);
  assert.equal(fixture.loginClicks, 0);
  assert.equal(fixture.frame.inert, false);
});

test("同账号已有会话在重绑前先核验身份，不退出或提交密码", async () => {
  localStorage.removeItem(bindingKey);
  await ensureAssistantSession({ silent: true });
  assert.equal(fixture.child.identityReads, 1);
  assert.equal(fixture.loginClicks, 0);
  assert.equal(localStorage.getItem(bindingKey), "account-a");
  assert.ok(!fixture.sent.some((item) => ["clearSession", "submitLogin"].includes(item.data.request.action)));
});

test("刷新后即使存在本地绑定，也要核验新页面的账号，同页检查可复用核验结果", async () => {
  await ensureAssistantSession({ silent: true });
  await ensureAssistantSession({ silent: true });
  assert.equal(fixture.child.identityReads, 1);
  fixture.navigate("https://eaichat.ctyun.cn/chat/#/aichat");
  fixture.child.tenantIds = ["other"];
  await assert.rejects(requestAssistantFrameJson("/ai/portal/v1/platform/cp/usage/summry"), /重新核验/);
  await assert.rejects(ensureAssistantSession({ silent: true }), /同一账号/);
  assert.equal(fixture.child.identityReads, 2);
  assert.equal(localStorage.getItem(bindingKey), null);
  assert.equal(useAssistant.getState().status, "manual");
});

test("无密码时通过官方统一认证直接回跳，校验身份后才绑定", async () => {
  globalThis.__browserSaved = false;
  globalThis.__browserRevision = undefined;
  localStorage.removeItem(bindingKey);
  fixture.navigate("https://eaichat.ctyun.cn/chat/#/login");
  const login = ensureAssistantSession({ silent: true });
  await new Promise((resolve) => setImmediate(resolve));
  fixture.loginSuccess();
  await login;
  assert.equal(fixture.child.identityReads, 1);
  assert.equal(localStorage.getItem(bindingKey), "account:user-a");
  assert.equal(useAssistant.getState().status, "ready");
  assert.equal(useAssistant.getState().open, false);
  assert.ok(!fixture.sent.some((item) => item.data.request.action === "submitLogin"));
});

test("未绑定的助手账号与主站不匹配时，后台检查拒绝复用且不自动清除会话", async () => {
  localStorage.removeItem(bindingKey);
  fixture.child.tenantIds = ["other"];
  await assert.rejects(ensureAssistantSession({ silent: true }), /同一账号/);
  assert.equal(useAssistant.getState().status, "manual");
  assert.equal(useAssistant.getState().open, false);
  assert.equal(localStorage.getItem(bindingKey), null);
  assert.ok(!fixture.sent.some((item) => ["clearSession", "submitLogin", "json"].includes(item.data.request.action)));
});

test("仅有相同租户时，新绑定需手动确认，用户标识明确不匹配时拒绝绑定", async () => {
  localStorage.removeItem(bindingKey);
  fixture.child.readIdentity = () => ({ tenantIds: ["tenant-a"], userId: "user-b" });
  await assert.rejects(ensureAssistantSession({ silent: true }), /同一账号/);
  fixture.child.readIdentity = () => ({ tenantIds: ["tenant-a"] });
  await assert.rejects(ensureAssistantSession({ silent: true }), /核对助手账号/);
  const operation = ensureAssistantSession({ manual: true });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(useAssistant.getState().open, true);
  assert.equal(localStorage.getItem(bindingKey), null);
  assert.equal(await checkAssistantLogin(), true);
  await operation;
  assert.equal(useAssistant.getState().open, false);
  assert.equal(localStorage.getItem(bindingKey), "account-a");
});

test("统一登录回跳晚于后台检查结束时，恢复核验并更新状态", async () => {
  globalThis.__browserSaved = false;
  globalThis.__browserRevision = undefined;
  fixture.navigate("https://desk.ctyun.cn/cloudB/dy/iam/#/universal/login?scope=password");
  await assert.rejects(ensureAssistantSession({ silent: true }), /统一登录需要确认/);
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
  await assert.rejects(ensureAssistantSession({ silent: true }), /统一登录需要确认/);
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
  const login = fixture.sent.find((item) => item.data.request.action === "submitLogin");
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
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(45_000);
    await manual;
    const message = useAssistant.getState().message;
    const timeout = logStore.getState().logs.find((entry) => entry.event === "assistant.login.timeout");
    cancelManualAssistantLogin();
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(500);
    await assert.rejects(operation, /取消手动登录/);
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
  assert.equal(await checkAssistantLogin(), false);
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
  assert.equal(await checkAssistantLogin(), false);
  assert.equal(useAssistant.getState().open, true);
  assert.equal(fixture.sent.filter((item) => item.data.request.action === "submitLogin").length, 0);
  fixture.loginSuccess();
  await operation;
  assert.equal(useAssistant.getState().open, false);
  assert.equal(useAssistant.getState().status, "ready");
});

test("打开抽屉时已登录，自动校验当前账号并收起，无需回跳或手动确认", async () => {
  localStorage.removeItem(bindingKey);
  const page = fixture.child.document;
  const operation = ensureAssistantSession({ manual: true });
  assert.equal(useAssistant.getState().open, true);
  await operation;
  assert.equal(fixture.child.document, page);
  assert.equal(fixture.child.identityReads, 1);
  assert.equal(localStorage.getItem(bindingKey), "account-a");
  assert.equal(useAssistant.getState().status, "ready");
  assert.equal(useAssistant.getState().open, false);
  assert.equal(fixture.loginClicks, 0);
});

test("同一文档延迟恢复登录态，自动检测不依赖 login-success 或我已登录按钮", async (t) => {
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
  assert.equal(fixture.child.identityReads, 1);
  assert.equal(fixture.loginClicks, 0);
});

test("主动登录刚展开就关闭时取消初始化，不再次弹出抽屉", async () => {
  const operation = ensureAssistantSession({ manual: true });
  assert.equal(useAssistant.getState().open, true);
  cancelManualAssistantLogin();
  await assert.rejects(operation, /取消手动登录/);
  assert.equal(useAssistant.getState().open, false);
  assert.equal(fixture.sent.length, 0);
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

test("我已登录可检测同一页面恢复的会话，并合并同时触发的身份检查", async () => {
  fixture.navigate("https://eaichat.ctyun.cn/chat/#/login");
  const opened = waitForManualPage();
  const operation = ensureAssistantSession({ manual: true });
  await opened;
  fixture.child.location.hash = "#/aichat";
  fixture.child.httpReady = true;
  const checks = await Promise.all([checkAssistantLogin(), checkAssistantLogin()]);
  assert.deepEqual(checks, [true, true]);
  assert.equal(fixture.child.identityReads, 1);
  assert.equal(useAssistant.getState().open, false);
  await operation;
  assert.equal(fixture.child.identityReads, 1);
});

test("手动检查账号不一致时保留抽屉且不绑定会话", async () => {
  localStorage.removeItem(bindingKey);
  useAssistant.setState({ active: true, open: true });
  fixture.child.tenantIds = ["other-tenant"];
  await assert.rejects(checkAssistantLogin(), /账号不一致/);
  assert.equal(useAssistant.getState().open, true);
  assert.equal(localStorage.getItem(bindingKey), null);
});

test("检查期间关闭抽屉，迟到的身份结果不会确认登录", async () => {
  localStorage.removeItem(bindingKey);
  useAssistant.setState({ active: true, open: true });
  let finish;
  let announce;
  const started = new Promise((resolve) => { announce = resolve; });
  fixture.child.readIdentity = () => new Promise((resolve) => { finish = resolve; announce(); });
  const check = checkAssistantLogin();
  await started;
  cancelManualAssistantLogin();
  finish({ tenantIds: ["tenant-a"] });
  assert.equal(await check, false);
  assert.equal(useAssistant.getState().open, false);
  assert.equal(localStorage.getItem(bindingKey), null);
});

test("刷新 iframe 会失效旧身份检查，并释放页面交互锁", async () => {
  localStorage.removeItem(bindingKey);
  useAssistant.setState({ active: true, open: true });
  let finish;
  let announce;
  const started = new Promise((resolve) => { announce = resolve; });
  fixture.child.readIdentity = () => new Promise((resolve) => { finish = resolve; announce(); });
  const check = checkAssistantLogin();
  await started;
  await refreshAssistantFrame();
  assert.equal(await check, false);
  finish({ tenantIds: ["tenant-a"] });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(fixture.reloads, 1);
  assert.equal(fixture.frame.inert, false);
  assert.equal(useAssistant.getState().open, true);
  assert.equal(localStorage.getItem(bindingKey), null);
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
  assert.equal(fixture.sent.filter((item) => item.data.request.action === "chat").length, 0);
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
  assert.ok(!fixture.sent.some((item) => item.data.request.action === "clearSession"));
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
  assert.equal(fixture.sent.filter((item) => item.data.request.action === "clearSession").length, 1);
  assert.equal(fixture.loginClicks, 1);
});
