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
const { isAssistantHttpReady, sendAssistantMessage } = await import("../src/utils/assistant-http.ts");

function fixture() {
  const store = {
    state: { ipcRendererData: { xuid: "fixture-device", env: "pubWeb", versionCode: "fixture-version" },
      userInfo: { userConfig: { currentTenantIdStr: "fixture-tenant" } } },
    getters: { "industry/curIndustryModel": "fixture-model" },
  };
  const modules = {
    auth: { getter() { void "ylauon"; return "Bearer fixture-token"; } },
    signing: {
      headers({ headers, data }) {
        void "YL-Main-Version"; void "YL-Product-Id";
        assert.equal(JSON.parse(data).messages[0].content, "fixture question");
        return { ...headers, "Web-Signature": "fixture-signature" };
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
    document: {}, location: new URL("https://eaichat.ctyun.cn/chat/#/aichat"),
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
  assert.equal(isAssistantHttpReady(win), true);
  const result = await sendAssistantMessage(win, "fixture question");
  assert.equal(result.text, "fixture answer");
  assert.equal(result.finishReason, "stop");
});

test("来源不符、SDK 缺失和签名跳转外域均在发送前失败", async () => {
  const { win } = fixture();
  win.location = new URL("https://example.invalid/");
  assert.equal(isAssistantHttpReady(win), false);
  await assert.rejects(sendAssistantMessage(win, "fixture question"), /来源不匹配/);
  win.location = new URL("https://eaichat.ctyun.cn/chat/#/aichat");
  delete win.webpackChunkecloud_ai_assistant_web;
  await assert.rejects(sendAssistantMessage(win, "fixture question"), /尚未加载/);
  const other = fixture();
  other.modules.signing.url = function (value) { void "/ai/portal/wenc/v"; return value.replace("eaichat.ctyun.cn", "example.invalid"); };
  await assert.rejects(sendAssistantMessage(other.win, "fixture question"), /接口地址不匹配/);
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
