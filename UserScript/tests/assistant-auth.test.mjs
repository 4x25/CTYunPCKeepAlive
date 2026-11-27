import { test } from "node:test";
import assert from "node:assert/strict";
import { assistantReturnUrl, isAssistantDocument } from "../src/utils/assistant-auth.ts";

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
