import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.includes("/UserScript/src/") && specifier.startsWith(".") && !/\.[a-z]+$/i.test(specifier)) {
      return { url: new URL(`${specifier}.ts`, context.parentURL).href, shortCircuit: true };
    }
    return next(specifier, context);
  },
});
const { isAssistantHttpReady, requestAssistantJson, sendAssistantMessage } = await import("../src/utils/assistant-http.ts");
const { readAssistantIdentity } = await import("../src/utils/assistant-identity.ts");

function fixture() {
  const store = {
    state: { ipcRendererData: { xuid: "fixture-device", env: "pubWeb", versionCode: "fixture-version" },
      userInfo: { userConfig: { currentTenantIdStr: "fixture-tenant" } } },
    getters: { "industry/curIndustryModel": "fixture-model" },
  };
  const modules = {
    auth: { getter() { void "ylauon"; return "Bearer fixture-token"; } },
    signing: {
      headers({ headers, params, data }) {
        void "YL-Main-Version"; void "YL-Product-Id";
        if (data) assert.equal(JSON.parse(data).messages[0].content, "fixture question");
        return { ...headers, "Web-Signature": "fixture-signature", ...(params ? { "Web-Params": JSON.stringify(params) } : {}) };
      },
      url(value) { return value.replace("/ai/portal/v", "/ai/portal/wenc/v"); },
    },
    store: { value: store },
  };
  const ids = Object.fromEntries(Object.keys(modules).map((key) => [key, crypto.randomUUID()]));
  const runtime = (id) => modules[Object.keys(ids).find((key) => ids[key] === id)];
  runtime.m = {
    [ids.auth]: function () { void "ylauon"; void "YL-Authorization"; },
    [ids.signing]: function () { void "Web-Signature"; void "YL-Product-Id"; },
    [ids.store]: function () { return { ipcRendererData: null, asideHistory: null, userInfo: null }; },
  };
  const chunks = [];
  chunks.push = (chunk) => chunk[2](runtime);
  const win = {
    document: { querySelectorAll: () => [] }, location: new URL("https://eaichat.ctyun.cn/chat/#/aichat"),
    webpackChunkecloud_ai_assistant_web: chunks, AbortController,
    async fetch(url, init) {
      assert.equal(this, win, "使用 iframe 的 fetch 上下文");
      assert.equal(url, "https://eaichat.ctyun.cn/ai/portal/wenc/v3/openai/chat/completions");
      assert.equal(init.credentials, "include");
      assert.equal(init.redirect, "error");
      assert.equal(init.headers["YL-Authorization"], "Bearer fixture-token");
      assert.equal(init.headers["Web-Signature"], "fixture-signature");
      assert.equal(JSON.parse(init.body).key_model, "fixture-model");
      return new Response('data: {"choices":[{"delta":{"content":"fixture answer"},"finish_reason":"stop"}]}\n\n',
        { headers: { "content-type": "text/event-stream" } });
    },
  };
  return { win, modules, store };
}

test("按协议特征发现 SDK，使用 iframe fetch、认证、租户和签名直接完成对话", async () => {
  const { win } = fixture();
  assert.equal(await isAssistantHttpReady(win), true);
  const result = await sendAssistantMessage(win, "fixture question");
  assert.equal(result.text, "fixture answer");
  assert.equal(result.finishReason, "stop");
});

function esmFixture() {
  const result = fixture();
  const { win, modules, store } = result;
  delete win.webpackChunkecloud_ai_assistant_web;
  win.location = new URL("https://eaichat.ctyun.cn/chat/#/mindo/s");
  const moduleUrl = "https://eaichat.ctyun.cn/chat/js/apis-fixture.js";
  const exports = {
    ...modules.auth, ...modules.signing,
    store, storeAlias: store,
    // 新版将接口函数一起导出，不能把含 wenc 路径的业务函数误认成 URL 转换器。
    queryCloudDesktop: () => "/ai/portal/wenc/v1/cospace/queryYunComputerStatus",
    tenantList: () => {
      void "/ai/portal/v2/user/queryUserTenantInfo";
      return { data: { data: { data: [{ tenantIdStr: "fixture-tenant" }] } } };
    },
  };
  win.document.querySelectorAll = () => [
    { getAttribute: (name) => name === "href" ? moduleUrl : null },
    { getAttribute: (name) => name === "href" ? "/chat/js/apis-fixture.js" : null },
    { getAttribute: () => "https://example.invalid/chat/js/apis-fixture.js" },
  ];
  result.imports = 0;
  result.load = async () => exports;
  win.Function = function (arg, body) {
    assert.equal(this, win, "使用助手 iframe 的模块执行环境");
    assert.equal(arg, "url");
    assert.equal(body, "return import(url)");
    return (url) => {
      assert.equal(url, moduleUrl, "只导入官方页面资源清单中的同源协议模块");
      result.imports++;
      return result.load();
    };
  };
  return result;
}

test("新版 ESM 页面共享官方模块单例，兼容合并导出及新路由", async () => {
  const fixture = esmFixture();
  const ready = await Promise.all(Array.from({ length: 20 }, () => isAssistantHttpReady(fixture.win)));
  assert.ok(ready.every(Boolean));
  assert.equal(fixture.imports, 1);
  assert.deepEqual(await readAssistantIdentity(fixture.win), { tenantIds: ["fixture-tenant"] });
  assert.equal((await sendAssistantMessage(fixture.win, "fixture question")).text, "fixture answer");
  assert.equal(fixture.imports, 1);
});

test("Token 登录就绪不依赖旧聊天模型，发送聊天时仍验证模型", async () => {
  const { win, store } = esmFixture();
  delete store.getters["industry/curIndustryModel"];
  assert.equal(await isAssistantHttpReady(win), true);
  assert.equal(await isAssistantHttpReady(win, { requireModel: true }), false);
  win.fetch = async () => new Response(JSON.stringify({ resultCode: 0, data: {} }));
  assert.deepEqual(await requestAssistantJson(win, "/ai/portal/v1/platform/cp/usage/summry"), { resultCode: 0, data: {} });
  await assert.rejects(sendAssistantMessage(win, "fixture question"), /云端模型尚未就绪/);
  store.getters["industry/curIndustryModel"] = "__local__fixture";
  assert.equal(await isAssistantHttpReady(win, { requireModel: true }), false);
  store.getters["industry/curIndustryModel"] = "fixture-model";
  assert.equal(await isAssistantHttpReady(win, { requireModel: true }), true);
});

test("ESM 加载失败只尝试一次，重复探测保留具体错误而不反复导入", async () => {
  const fixture = esmFixture();
  fixture.load = async () => { throw new Error("fixture import failed"); };
  for (let i = 0; i < 3; i++) {
    await assert.rejects(isAssistantHttpReady(fixture.win), /协议模块加载失败/);
  }
  assert.equal(fixture.imports, 1);
});

test("ESM 导入挂起有期限，迟到完成不能恢复已失败文档的探测", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const fixture = esmFixture();
  let finish;
  fixture.load = () => new Promise((resolve) => { finish = resolve; });
  const result = assert.rejects(isAssistantHttpReady(fixture.win), /协议模块加载超时/);
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(15_000);
  await result;
  finish({});
  await assert.rejects(isAssistantHttpReady(fixture.win), /协议模块加载超时/);
  assert.equal(fixture.imports, 1);
});

test("ESM 导入期间换页，旧模块不会被缓存成新页面会话", async () => {
  const fixture = esmFixture();
  const originalLoad = fixture.load;
  let finish;
  fixture.load = () => new Promise((resolve) => { finish = resolve; });
  const ready = isAssistantHttpReady(fixture.win);
  await new Promise((resolve) => setImmediate(resolve));
  fixture.win.document = { ...fixture.win.document };
  finish(await originalLoad());
  assert.equal(await ready, false);
  fixture.load = originalLoad;
  assert.equal(await isAssistantHttpReady(fixture.win), true);
  assert.equal(fixture.imports, 2);
});

test("来源不符、SDK 缺失和签名跳转外域均在发送前失败", async () => {
  const { win } = fixture();
  win.location = new URL("https://example.invalid/");
  assert.equal(await isAssistantHttpReady(win), false);
  await assert.rejects(sendAssistantMessage(win, "fixture question"), /来源不匹配/);
  win.location = new URL("https://eaichat.ctyun.cn/chat/#/aichat");
  delete win.webpackChunkecloud_ai_assistant_web;
  await assert.rejects(sendAssistantMessage(win, "fixture question"), /尚未加载/);
  const other = fixture();
  other.modules.signing.url = function (value) { void "/ai/portal/v"; void "/ai/portal/wenc/v"; return value.replace("eaichat.ctyun.cn", "example.invalid"); };
  await assert.rejects(sendAssistantMessage(other.win, "fixture question"), /接口地址不匹配/);
});

test("Token 中心 GET 请求带上参数与签名并解析 JSON", async () => {
  const { win } = fixture();
  win.fetch = async function (url, init) {
    assert.equal(this, win, "使用 iframe 的 fetch 上下文");
    assert.equal(
      url,
      "https://eaichat.ctyun.cn/ai/portal/wenc/v1/cp/mgr/api/openApi/marketing/api/userPoints/getTaskList?displayTypes=5",
    );
    assert.equal(init.method, "GET");
    assert.equal(init.credentials, "include");
    assert.equal(init.redirect, "error");
    assert.equal(init.headers["Web-Params"], JSON.stringify({ displayTypes: 5 }));
    assert.equal(init.headers["Web-Signature"], "fixture-signature");
    assert.equal(init.headers["YL-Authorization"], "Bearer fixture-token");
    return new Response(
      JSON.stringify({ resultCode: 0, data: { code: 0, data: [{ taskDefId: 3001 }] } }),
      { headers: { "content-type": "application/json" } },
    );
  };
  const result = await requestAssistantJson(
    win,
    "/ai/portal/v1/cp/mgr/api/openApi/marketing/api/userPoints/getTaskList",
    { displayTypes: 5 },
  );
  assert.deepEqual(result, { resultCode: 0, data: { code: 0, data: [{ taskDefId: 3001 }] } });
});

test("助手 JSON 接口拒绝非助手路径、业务失败与非法地址", async () => {
  const { win } = fixture();
  await assert.rejects(requestAssistantJson(win, "/api/other"), /路径不匹配/);
  win.fetch = async () => new Response(
    JSON.stringify({ resultCode: 500, resultMsg: "fixture failure" }),
    { headers: { "content-type": "application/json" } },
  );
  await assert.rejects(requestAssistantJson(win, "/ai/portal/v1/platform/cp/usage/summry"), /fixture failure/);

  const other = fixture();
  other.modules.signing.url = function (value) {
    void "/ai/portal/v";
    void "/ai/portal/wenc/v";
    return value.replace("eaichat.ctyun.cn", "example.invalid");
  };
  await assert.rejects(requestAssistantJson(other.win, "/ai/portal/v1/platform/cp/usage/summry"), /接口地址不匹配/);
});

test("助手 JSON 接口的 HTTP 401、超时和非法 JSON 有明确分类", async () => {
  const unauthorized = fixture();
  unauthorized.win.fetch = async () => new Response("", { status: 401 });
  await assert.rejects(
    requestAssistantJson(unauthorized.win, "/ai/portal/v1/platform/cp/usage/summry"),
    (error) => error.kind === "unauthorized" && error.retryableAuth === true,
  );

  const expired = fixture();
  expired.win.fetch = async () => new Response(
    JSON.stringify({ resultCode: 40401, resultMsg: "fixture expired" }),
    { headers: { "content-type": "application/json" } },
  );
  await assert.rejects(
    requestAssistantJson(expired.win, "/ai/portal/v1/platform/cp/usage/summry"),
    (error) => error.kind === "unauthorized" && error.retryableAuth === true,
  );

  const timeout = fixture();
  timeout.win.fetch = () => new Promise(() => {});
  await assert.rejects(
    requestAssistantJson(timeout.win, "/ai/portal/v1/platform/cp/usage/summry", {}, { timeoutMs: 5 }),
    (error) => error.kind === "timeout",
  );

  const invalidJson = fixture();
  invalidJson.win.fetch = async () => new Response("not json", { headers: { "content-type": "text/plain" } });
  await assert.rejects(
    requestAssistantJson(invalidJson.win, "/ai/portal/v1/platform/cp/usage/summry"),
    (error) => error.kind === "protocol",
  );
});

test("HTTP 与响应读取有统一超时，未知结果不伪装为鉴权重试", async () => {
  const { win } = fixture();
  win.fetch = () => new Promise(() => {});
  await assert.rejects(sendAssistantMessage(win, "fixture question", { timeoutMs: 5 }),
    (error) => error.kind === "timeout" && !error.retryableAuth);
  const second = fixture();
  second.win.fetch = async () => new Response(new ReadableStream(), { headers: { "content-type": "text/event-stream" } });
  await assert.rejects(sendAssistantMessage(second.win, "fixture question", { timeoutMs: 5 }),
    (error) => error.kind === "timeout");
});
