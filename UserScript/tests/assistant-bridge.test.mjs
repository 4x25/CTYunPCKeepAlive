import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { registerHooks } from "node:module";
import { createAssistantFrame } from "./helpers/assistant-frame.mjs";

registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.endsWith("/src/utils/assistant-page.ts")) {
      const stubs = {
        "./assistant-http": `export const isAssistantHttpReady = (win) => win.httpReady;
          export const sendAssistantMessage = (...args) => globalThis.__bridgeChat(...args);
          export const requestAssistantJson = (...args) => globalThis.__bridgeJson(...args);`,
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

const { AssistantFrameClient, installAssistantReceiver } = await import("../src/utils/assistant-bridge.ts");
const { AssistantHttpError } = await import("../src/utils/assistant-response.ts");
const originalWindow = globalThis.window;
const cleanups = [];
const flush = () => new Promise((resolve) => setImmediate(resolve));
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  if (originalWindow === undefined) delete globalThis.window;
  else globalThis.window = originalWindow;
});

function setup(url) {
  const fixture = createAssistantFrame(installAssistantReceiver, url);
  globalThis.window = fixture.parent;
  const client = new AssistantFrameClient(fixture.frame, false);
  cleanups.push(() => { client.dispose(); fixture.stop(); });
  return Object.assign(fixture, { client });
}

test("跨域状态探测后使用精确 origin 和页面 ID 请求，复用助手接口和身份读取", async () => {
  const fixture = setup();
  const state = await fixture.client.call({ action: "state" });
  assert.equal(state.chatReady, true);
  assert.equal(fixture.client.pageId, state.pageId);
  globalThis.__bridgeJson = async (win, path, params) => {
    assert.equal(win, fixture.child);
    return { path, params };
  };
  const path = "/ai/portal/v1/platform/cp/usage/summry";
  assert.deepEqual(await fixture.client.call({ action: "json", path, params: {} }), { path, params: {} });
  assert.deepEqual(await fixture.client.call({ action: "identity" }), { tenantIds: ["tenant-a"] });
  assert.equal(fixture.sent[0].targetOrigin, "*");
  for (const entry of fixture.sent.slice(1)) {
    assert.equal(entry.targetOrigin, "https://eaichat.ctyun.cn");
    assert.equal(entry.data.pageId, state.pageId);
  }
});

test("助手已认证时登录态不受工作台路由白名单限制", async () => {
  const fixture = setup("https://eaichat.ctyun.cn/chat/#/setting");
  assert.equal((await fixture.client.call({ action: "state" })).sessionReady, true);
  fixture.child.location.hash = "#/knowledge";
  assert.equal((await fixture.client.call({ action: "state" })).sessionReady, true);
  fixture.child.location.hash = "#/login";
  assert.equal((await fixture.client.call({ action: "state" })).sessionReady, true);
  fixture.child.httpReady = false;
  fixture.child.location.hash = "#/aichat";
  assert.equal((await fixture.client.call({ action: "state" })).sessionReady, false);
});

test("统一登录页通过同一通道填表，凭据只发给登录 origin", async () => {
  const fixture = setup("https://desk.ctyun.cn/cloudB/dy/iam/#/universal/login?returnUrl=fixture&scope=scan,password");
  let submitted;
  fixture.onSubmit = (value) => { submitted = value; };
  const state = await fixture.client.call({ action: "state" });
  assert.equal(state.loginFormReady, true);
  assert.equal(state.hash, "#/universal/login");
  assert.equal(await fixture.client.call({
    action: "submitLogin", credentials: { username: "fixture-user", password: "fixture-password" },
  }), "submitted");
  assert.deepEqual(submitted, { username: "fixture-user", password: "fixture-password" });
  assert.equal(fixture.sent.at(-1).targetOrigin, "https://desk.ctyun.cn");
});

test("登录 iframe 通过官方 scope 停止本机探测，重载一次后持续探测不重复导航", async () => {
  const fixture = setup("https://desk.ctyun.cn/cloudB/dy/iam/#/login?returnUrl=fixture");
  await flush();
  assert.equal(fixture.reloads, 1);
  assert.equal(fixture.child.history.state.fixture, true);
  assert.equal(new URLSearchParams(fixture.child.location.hash.split("?")[1]).get("scope"), "scan,password,ctyun,q189,wx");
  for (let i = 0; i < 20; i++) {
    assert.equal((await fixture.client.call({ action: "state" })).loginFormReady, true);
  }
  assert.equal(fixture.reloads, 1);
  let submitted;
  fixture.onSubmit = (value) => { submitted = value; };
  await fixture.client.call({ action: "submitLogin", credentials: { username: "fixture-user", password: "fixture-password" } });
  assert.deepEqual(submitted, { username: "fixture-user", password: "fixture-password" });
});

test("独立 IAM 页面不安装 iframe 接收端，也不改写登录 scope", () => {
  const fixture = setup("https://desk.ctyun.cn/cloudB/dy/iam/#/login?scope=password");
  fixture.child.parent = fixture.child;
  fixture.child.location.hash = "#/login";
  installAssistantReceiver(fixture.child)();
  assert.equal(fixture.child.location.hash, "#/login");
  assert.equal(fixture.reloads, 0);
});

test("收起抽屉的零视口 iframe 仍可点击登录入口，同时忽略文档内隐藏的验证控件", async () => {
  const fixture = setup();
  fixture.child.innerWidth = 0;
  fixture.child.innerHeight = 0;
  const doc = fixture.child.document;
  const original = doc.querySelectorAll.bind(doc);
  doc.querySelectorAll = (selector) => {
    if (selector.includes("one-time-code")) {
      return [{ ownerDocument: doc, getClientRects: () => [], parentElement: { display: "none", parentElement: null } }];
    }
    return original(selector).map((element) => ({ ...element, getClientRects: () => [] }));
  };
  const state = await fixture.client.call({ action: "state" });
  assert.equal(state.verificationRequired, false);
  assert.equal(await fixture.client.call({ action: "startLogin" }), true);
  assert.equal(fixture.loginClicks, 1);
});

test("识别实测 IAM 图形验证码容器，抽屉隐藏时也会阻止自动填表", async () => {
  const fixture = setup("https://desk.ctyun.cn/cloudB/dy/iam/#/login?scope=password");
  const doc = fixture.child.document;
  const original = doc.querySelectorAll.bind(doc);
  const parent = { display: "block", parentElement: null };
  const captcha = { ownerDocument: doc, className: "fgt-capt-ct", parentElement: parent, getClientRects: () => [] };
  fixture.child.innerWidth = 0;
  fixture.child.innerHeight = 0;
  doc.querySelectorAll = (selector) => selector.includes(".fgt-capt-ct") ? [captcha] : original(selector);
  let submissions = 0;
  fixture.onSubmit = () => { submissions++; };
  const state = await fixture.client.call({ action: "state" });
  assert.equal(state.verificationRequired, true);
  assert.equal(state.loginFormReady, false);
  assert.equal(await fixture.client.call({
    action: "submitLogin", credentials: { username: "fixture-user", password: "fixture-password" },
  }), "verification-required");
  assert.equal(submissions, 0);
  assert.equal(doc.querySelector('input[placeholder="手机号/邮箱/账号名"]').value, "");
  assert.equal(doc.querySelector('input[placeholder="密码"]').value, "");
  parent.display = "none";
  assert.equal((await fixture.client.call({ action: "state" })).verificationRequired, false);
});

test("验证码控件出现前识别需要验证的提示，忽略隐藏提示和普通密码错误", async () => {
  const fixture = setup("https://desk.ctyun.cn/cloudB/dy/iam/#/login?scope=password");
  fixture.verificationMessage = "本次登录需要验证，请输入图形验证码";
  let state = await fixture.client.call({ action: "state" });
  assert.equal(state.verificationRequired, true);
  assert.equal(state.loginError, false);
  assert.equal(state.loginFormReady, false);
  fixture.verificationMessageHidden = true;
  assert.equal((await fixture.client.call({ action: "state" })).verificationRequired, false);
  fixture.verificationMessageHidden = false;
  fixture.verificationMessage = "账号或密码错误";
  state = await fixture.client.call({ action: "state" });
  assert.equal(state.verificationRequired, false);
  assert.equal(state.loginFormReady, true);
});

test("官方新路由可就绪，未就绪时反复探测和寻找登录按钮都不会改写 hash", async () => {
  const fixture = setup("https://eaichat.ctyun.cn/chat/#/mindo/s");
  assert.equal((await fixture.client.call({ action: "state" })).chatReady, true);
  fixture.child.httpReady = false;
  fixture.child.document.querySelectorAll = () => [];
  let redirects = 0;
  const url = fixture.child.location;
  fixture.child.location = {
    get href() { return url.href; },
    get hash() { return url.hash; },
    set hash(value) { redirects++; url.hash = "#/mindo/s"; },
    get origin() { return url.origin; },
  };
  for (let i = 0; i < 20; i++) {
    assert.equal((await fixture.client.call({ action: "state" })).chatReady, false);
    assert.equal(await fixture.client.call({ action: "startLogin" }), false);
  }
  assert.equal(redirects, 0);
  assert.equal(fixture.loginClicks, 0);
});

test("官方监听器保持可用，拒绝错误来源、非父窗口和旧页面指令", async () => {
  const fixture = setup();
  let officialMessages = 0;
  fixture.child.addEventListener("message", () => { officialMessages++; });
  let sent = 0;
  globalThis.__bridgeChat = async () => { sent++; return { text: "fixture" }; };
  await fixture.client.call({ action: "state" });
  const envelope = { ...fixture.sent[0].data, requestId: "fixture-request", pageId: fixture.client.pageId, request: { action: "chat", question: "fixture" } };
  fixture.child.emit("message", { data: envelope, origin: "https://evil.invalid", source: fixture.parentProxy });
  fixture.child.emit("message", { data: envelope, origin: "https://pc.ctyun.cn", source: {} });
  fixture.child.emit("message", { data: { ...envelope, pageId: "old-page" }, origin: "https://pc.ctyun.cn", source: fixture.parentProxy });
  await flush();
  assert.equal(sent, 0);
  assert.equal(officialMessages, 4);
});

test("重复消息只发送一次对话，序列化后保留 401 的重试边界", async () => {
  const fixture = setup();
  await fixture.client.call({ action: "state" });
  let calls = 0;
  globalThis.__bridgeChat = async () => { calls++; throw new AssistantHttpError("unauthorized", "fixture auth", 401, true); };
  const operation = fixture.client.call({ action: "chat", question: "fixture" });
  const duplicate = fixture.sent.at(-1).data;
  fixture.childProxy.postMessage(duplicate, "https://eaichat.ctyun.cn");
  await assert.rejects(operation, (error) => error instanceof AssistantHttpError && error.status === 401 && error.retryableAuth);
  assert.equal(calls, 1);
});

test("导航会终止在途操作，迟到回执不能恢复旧请求且不自动重发", async () => {
  const fixture = setup();
  await fixture.client.call({ action: "state" });
  const oldPageId = fixture.client.pageId;
  let finish;
  globalThis.__bridgeChat = () => new Promise((resolve) => { finish = resolve; });
  const operation = fixture.client.call({ action: "chat", question: "fixture" });
  await flush();
  fixture.navigate("https://eaichat.ctyun.cn/chat/#/aichat");
  await assert.rejects(operation, /页面已变化.*结果未确认/);
  finish({ text: "late reply" });
  await flush();
  const state = await fixture.client.call({ action: "state" });
  assert.notEqual(state.pageId, oldPageId);
  assert.equal(fixture.sent.filter((entry) => entry.data.request.action === "chat").length, 1);
  await assert.rejects(fixture.client.call({ action: "identity" }, oldPageId), /页面已变化/);
});

test("刷新同一助手 URL 通过页面内 reload 创建新文档", async () => {
  const fixture = setup();
  const previous = await fixture.client.call({ action: "state" });
  await fixture.client.reload();
  const next = await fixture.client.call({ action: "state" });
  assert.notEqual(next.pageId, previous.pageId);
  assert.equal(next.origin, previous.origin);
  assert.equal(fixture.sent.filter((entry) => entry.data.request.action === "reload").length, 1);
});

test("同一 Document 的首次 load 不会中断已开始的对话", async () => {
  const fixture = setup();
  fixture.child.document.readyState = "interactive";
  const state = await fixture.client.call({ action: "state" });
  let finish;
  globalThis.__bridgeChat = () => new Promise((resolve) => { finish = resolve; });
  const operation = fixture.client.call({ action: "chat", question: "fixture" });
  await flush();
  fixture.child.document.readyState = "complete";
  fixture.frame.emit("load", {});
  finish({ text: "completed reply" });
  assert.deepEqual(await operation, { text: "completed reply" });
  assert.equal(fixture.client.pageId, state.pageId);
});

test("导航前的迟到状态探测不会覆盖新页面身份", async () => {
  const fixture = setup();
  await fixture.client.call({ action: "state" });
  const emit = fixture.parent.emit.bind(fixture.parent);
  let delayed;
  let delayNext = true;
  fixture.parent.emit = (type, event) => {
    if (delayNext && event.data?.type === "response") {
      delayNext = false;
      delayed = event;
    } else emit(type, event);
  };
  const oldProbe = fixture.client.call({ action: "state" });
  await flush();
  fixture.navigate("https://desk.ctyun.cn/cloudB/dy/iam/#/universal/login");
  assert.equal(await oldProbe, null);
  await flush();
  const newPageId = fixture.client.pageId;
  assert.notEqual(newPageId, delayed.data.pageId);
  emit("message", delayed);
  assert.equal(fixture.client.pageId, newPageId);
});

test("消息超时和未安装接收端的状态探测能够结算", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const fixture = setup();
  const ready = fixture.client.call({ action: "state" });
  await flush();
  await ready;
  fixture.stop();
  const identity = fixture.client.call({ action: "identity" });
  t.mock.timers.tick(20_000);
  await assert.rejects(identity, (error) => error.kind === "timeout" && !error.retryableAuth);
  const state = fixture.client.call({ action: "state" });
  t.mock.timers.tick(1_000);
  assert.equal(await state, null);
});

test("接收端限制接口路径，统一登录页不能执行助手接口", async () => {
  const fixture = setup();
  await fixture.client.call({ action: "state" });
  await assert.rejects(fixture.client.call({ action: "json", path: "/ai/portal/other", params: {} }), /接口参数不匹配/);
  fixture.navigate("https://desk.ctyun.cn/cloudB/dy/iam/#/universal/login");
  await flush();
  await fixture.client.call({ action: "state" });
  await assert.rejects(fixture.client.call({ action: "json", path: "/ai/portal/v1/platform/cp/usage/summry", params: {} }), /接口参数不匹配/);
});
