import { test } from "node:test";
import assert from "node:assert/strict";
import { assistantReturnUrl, assistantWebLoginUrl, isAssistantDocument } from "../src/utils/assistant-auth.ts";

test("允许官方助手和统一登录页回跳，保留一次性票据", () => {
  for (const url of [
    "https://eaichat.ctyun.cn:443/chat/?ticket=test-fixture#/aichat",
    "https://desk.ctyun.cn/cloudB/dy/iam/api/auth/iam/cas?ticket=test-fixture",
  ]) {
    assert.equal(assistantReturnUrl(url), new URL(url).href);
    assert.equal(isAssistantDocument(new URL(url)), true);
  }
});

test("拒绝外域、相似域名、其他协议端口和不匹配路径的凭据回跳", () => {
  for (const url of [
    null, {}, "/chat/", "javascript:alert(1)", "http://eaichat.ctyun.cn/chat/",
    "https://eaichat.ctyun.cn.evil.invalid/chat/",
    "https://eaichat.ctyun.cn:8443/chat/", "https://eaichat.ctyun.cn/other/",
    "https://desk.ctyun.cn/other/", "https://user:pass@eaichat.ctyun.cn/chat/",
  ]) assert.equal(assistantReturnUrl(url), null);
});

test("IAM 网页登录 scope 排除本机探测，原有回跳和登录方式完整保留", () => {
  for (const path of ["/login", "/universal/login"]) {
    const original = new URL(`https://desk.ctyun.cn/cloudB/dy/iam/?service=fixture#${path}`);
    const query = new URLSearchParams({ returnUrl: "https://eaichat.ctyun.cn/chat/?ticket=fixture#/aichat", consent: "false" });
    original.hash += `?${query}`;
    const normalized = new URL(assistantWebLoginUrl(original.href));
    const params = new URLSearchParams(normalized.hash.split("?")[1]);
    assert.equal(normalized.search, original.search);
    assert.equal(params.get("returnUrl"), query.get("returnUrl"));
    assert.equal(params.get("consent"), "false");
    assert.equal(params.get("scope"), "scan,password,ctyun,q189,wx");
    assert.equal(assistantWebLoginUrl(normalized.href), null);
  }
  const base = "https://desk.ctyun.cn/cloudB/dy/iam/#/login?scope=";
  assert.equal(new URL(assistantWebLoginUrl(base + "scan,vm,password")).hash, "#/login?scope=scan%2Cpassword");
  assert.equal(new URL(assistantWebLoginUrl(base + "vm")).hash, "#/login?scope=scan%2Cpassword");
  assert.equal(assistantWebLoginUrl(base + "password"), null);
});

test("只配置 IAM 登录路由，助手、资料页和 CAS 回跳保持原样", () => {
  for (const url of [
    "https://eaichat.ctyun.cn/chat/#/login",
    "https://example.invalid/cloudB/dy/iam/#/login",
    "https://desk.ctyun.cn/cloudB/dy/iam/#/universal/fa2",
    "https://desk.ctyun.cn/cloudB/dy/iam/#/user/profile",
    "https://desk.ctyun.cn/cloudB/dy/iam/api/auth/iam/cas/logout?service=fixture",
  ]) assert.equal(assistantWebLoginUrl(url), null);
});
