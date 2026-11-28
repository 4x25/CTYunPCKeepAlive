import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";
import md5 from "js-md5";

const localStore = new Map();
globalThis.localStorage = {
  getItem: (key) => localStore.get(key) ?? null,
  setItem: (key, value) => localStore.set(key, String(value)),
  removeItem: (key) => localStore.delete(key),
};

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "$") {
      return {
        url: "data:text/javascript,export const GM_xmlhttpRequest = undefined;",
        shortCircuit: true,
      };
    }
    if (specifier === "./env") {
      return {
        url: "data:text/javascript,export const isElectronClient = true;",
        shortCircuit: true,
      };
    }
    if (specifier === "./nativeFunctions") {
      return {
        url: "data:text/javascript,export const fetch = globalThis.fetch; export const setTimeout = globalThis.setTimeout; export const clearTimeout = globalThis.clearTimeout;",
        shortCircuit: true,
      };
    }
    if (context.parentURL?.includes("/UserScript/src/") && specifier.startsWith(".") && !/\.[a-z]+$/i.test(specifier)) {
      return { url: new URL(`${specifier}.ts`, context.parentURL).href, shortCircuit: true };
    }
    return next(specifier, context);
  },
});

const { buildCtyunHeaders } = await import("../src/utils/points-api.ts");

test("积分请求头按官方 requestId / 时间偏移 / 大写 MD5 签名构造", () => {
  localStore.set("loginAt", "2000");
  localStore.set("_requestId", "0");
  localStore.set("web_device_code", "web_fixture");
  const auth = { userId: 7, tenantId: 3, secretKey: "fixture-secret", timestamp: 1000 };

  const headers = buildCtyunHeaders(auth, 5000);
  const signature = md5("605001340007204000100fixture-secret").toUpperCase();
  assert.equal(headers["CTG-REQUESTID"], "5001");
  assert.equal(headers["CTG-TIMESTAMP"], "4000");
  assert.equal(headers["CTG-USERID"], "7");
  assert.equal(headers["CTG-TENANTID"], "3");
  assert.equal(headers["CTG-DEVICECODE"], "web_fixture");
  assert.equal(headers["CTG-SIGNATURESTR"], signature);
  assert.equal(localStore.get("_requestId"), "1");

  const second = buildCtyunHeaders(auth, 5000);
  assert.equal(second["CTG-REQUESTID"], "5002");
  assert.equal(localStore.get("_requestId"), "2");
  assert.notEqual(second["CTG-SIGNATURESTR"], headers["CTG-SIGNATURESTR"]);
});

test("积分请求头在缺少 loginAt 时不使用负时间偏移", () => {
  localStore.set("_requestId", "0");
  localStore.delete("loginAt");
  const headers = buildCtyunHeaders(
    { userId: 1, tenantId: 2, secretKey: "s", timestamp: 1_700_000_000_000 },
    1_700_000_005_000,
  );
  assert.equal(headers["CTG-TIMESTAMP"], "1700000005000");
  assert.equal(headers["CTG-REQUESTID"], "1700000005001");
});