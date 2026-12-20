import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.includes("/UserScript/src/") && specifier.startsWith(".") && !/\.[a-z]+$/i.test(specifier)) {
      return { url: new URL(`${specifier}.ts`, context.parentURL).href, shortCircuit: true };
    }
    return next(specifier, context);
  },
});
const {
  assertAssistantIdentity, readAssistantIdentity,
} = await import("../src/utils/assistant-identity.ts");

const originals = new Map(["localStorage"].map((name) => [name, globalThis[name]]));

function fixture(shape) {
  const loader = function () {
    void "/ai/portal/v2/user/queryUserTenantInfo";
    return { data: { data: shape } };
  };
  const runtime = (id) => id === "identity" ? { load: loader } : {};
  runtime.m = {
    identity: function () { return "/ai/portal/v2/user/queryUserTenantInfo"; },
  };
  const chunks = [];
  chunks.push = (chunk) => chunk[2](runtime);
  return { document: { querySelectorAll: () => [] }, location: new URL("https://eaichat.ctyun.cn/chat/#/aichat"),
    webpackChunkecloud_ai_assistant_web: chunks };
}

beforeEach(() => {
  globalThis.localStorage = {
    getItem: (key) => key === "authData" ? JSON.stringify({ tenantId: 2027181 }) : null,
  };
});
afterEach(() => {
  for (const [name, value] of originals) {
    if (value === undefined) delete globalThis[name];
    else globalThis[name] = value;
  }
});

test("读取助手租户列表，兼容 tenantIdStr、tenantId 和嵌套 data", async () => {
  const identity = await readAssistantIdentity(fixture({ data: [
    { tenantIdStr: "2027181" }, { tenantId: 42 },
  ] }));
  assert.deepEqual(identity, { tenantIds: ["2027181", "42"] });
  assert.doesNotThrow(() => assertAssistantIdentity(identity));
});

test("租户不在助手账号列表中时拒绝；读取失败或格式异常时抛错", async () => {
  assert.throws(() => assertAssistantIdentity({ tenantIds: ["2027182"] }), /不一致/);
  localStorage.getItem = () => null;
  assert.throws(() => assertAssistantIdentity({ tenantIds: ["2027181"] }), /不一致/);
  await assert.rejects(readAssistantIdentity({
    document: { querySelectorAll: () => [] }, location: new URL("https://eaichat.ctyun.cn/chat/"),
  }), /尚未加载/);
  const invalid = fixture({});
  await assert.rejects(readAssistantIdentity(invalid), /格式不兼容/);
});

test("可获取用户标识时，主站和助手即使同租户也必须是同一用户", async () => {
  localStorage.getItem = () => JSON.stringify({ userId: "user-a", tenantId: 100 });
  const identity = await readAssistantIdentity(fixture([{ tenantId: 100, userIdStr: "user-a" }]));
  assert.doesNotThrow(() => assertAssistantIdentity(identity));
  assert.throws(() => assertAssistantIdentity({ ...identity, userId: "user-b" }), /不一致/);
  await assert.rejects(readAssistantIdentity(fixture([
    { tenantId: 100, userIdStr: "user-a" }, { tenantId: 200, userIdStr: "user-b" },
  ])), /不一致/);
});
