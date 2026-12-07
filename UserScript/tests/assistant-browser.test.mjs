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
          export const loadCredentials = async () => ({ username: "fixture-user", password: "fixture-password", revision: globalThis.__browserRevision });`,
      };
      if (stubs[specifier]) return { url: `data:text/javascript,${encodeURIComponent(stubs[specifier])}`, shortCircuit: true };
    }
    if (context.parentURL?.endsWith("/src/utils/assistant-page.ts")) {
      const stubs = {
        "./assistant-http": `export const isAssistantHttpReady = (win) => win.httpReady;
          export const sendAssistantMessage = (...args) => globalThis.__browserChat(...args);
          export const requestAssistantJson = (...args) => globalThis.__browserJson(...args);`,
        "./assistant-identity": "export const readAssistantIdentity = async (win) => ({ tenantIds: win.tenantIds });",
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
} = await import("../src/utils/assistant.ts");
const { installAssistantReceiver } = await import("../src/utils/assistant-bridge.ts");
const { AssistantHttpError } = await import("../src/utils/assistant-response.ts");
const { default: useAssistant } = await import("../src/hooks/useAssistant.ts");
const originals = new Map(["window", "document", "location", "localStorage"].map((key) => [key, globalThis[key]]));
const bindingKey = "CTYunPCKeepAlive_ASSISTANT_SESSION";
let fixture;

beforeEach((t) => {
  for (const level of ["debug", "info", "warn", "error"]) t.mock.method(console, level, () => {});
  useAssistant.setState({ active: false, open: false, busy: false, status: "idle", message: "" });
  globalThis.__browserSaved = true;
  globalThis.__browserRevision = "account-a";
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
  if (useAssistant.getState().open) return Promise.resolve();
  return new Promise((resolve) => {
    const unsubscribe = useAssistant.subscribe((state) => {
      if (state.open) { unsubscribe(); resolve(); }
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

test("浏览器账号重绑会退出旧会话，并复用官方 login-success 回跳", async () => {
  localStorage.removeItem(bindingKey);
  await ensureAssistantSession();
  assert.equal(fixture.loginClicks, 1);
  assert.equal(localStorage.getItem(bindingKey), "account-a");
  assert.equal(useAssistant.getState().open, false);
  const login = fixture.sent.find((item) => item.data.request.action === "submitLogin");
  assert.equal(login.targetOrigin, "https://desk.ctyun.cn");
});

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
