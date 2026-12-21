import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { IDBFactory } from "fake-indexeddb";
import {
  ASSISTANT_CREDENTIALS_STORAGE_KEY, CREDENTIALS_DATABASE, CREDENTIALS_STORAGE_KEY, clearCredentials,
  getCredentialStatus, loadCredentials, prepareAssistantCredentials, saveCredentials,
} from "../src/utils/credentials.ts";

const originals = new Map(["location", "localStorage", "indexedDB"].map((name) => [name, globalThis[name]]));
let storage;
beforeEach(() => {
  storage = new Map([["authData", JSON.stringify({ userId: "account-a" })]]);
  globalThis.location = { origin: "https://pc.ctyun.cn" };
  globalThis.localStorage = {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: (key) => storage.delete(key),
  };
  globalThis.indexedDB = new IDBFactory();
});
afterEach(() => {
  for (const [name, value] of originals) {
    if (value === undefined) delete globalThis[name];
    else globalThis[name] = value;
  }
});

async function storedKey() {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open(CREDENTIALS_DATABASE, 1);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const request = db.transaction("keys").objectStore("keys").get("credentials");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally { db.close(); }
}

test("AES-GCM 密文写入主站 localStorage，按需解密保留 Unicode 和密码空白", async () => {
  const value = { username: " test@example.invalid ", password: " 密码 🔐 with spaces " };
  const revision = await saveCredentials(value);
  const raw = storage.get(CREDENTIALS_STORAGE_KEY);
  const record = JSON.parse(raw);
  assert.deepEqual(Object.keys(record), ["version", "accountId", "revision", "iv", "ciphertext"]);
  assert.equal(record.version, 2);
  assert.equal(atob(record.iv).length, 12);
  assert.ok(!raw.includes(value.password) && !raw.includes("test@example.invalid"));
  assert.deepEqual(await loadCredentials(), { username: value.username.trim(), password: value.password, revision });
  assert.deepEqual(getCredentialStatus(), { saved: true, revision });
  assert.deepEqual([...storage.keys()].filter((key) => key !== "authData"), [CREDENTIALS_STORAGE_KEY]);
});

test("随机密钥保存在同源 IndexedDB，跨连接复用且不可导出", async () => {
  const value = { username: "fixture", password: "fixture-password" };
  await saveCredentials(value);
  const first = storage.get(CREDENTIALS_STORAGE_KEY);
  const key = await storedKey();
  assert.equal(key.extractable, false);
  assert.equal(key.algorithm.name, "AES-GCM");
  await assert.rejects(crypto.subtle.exportKey("raw", key));
  await saveCredentials(value);
  const second = storage.get(CREDENTIALS_STORAGE_KEY);
  assert.notEqual(first, second);
  assert.notEqual(JSON.parse(first).iv, JSON.parse(second).iv);
  storage.set(CREDENTIALS_STORAGE_KEY, first);
  assert.equal((await loadCredentials()).password, value.password);
});

test("并发首次保存共用一个密钥，最终密文可以解密", async () => {
  await Promise.all([
    saveCredentials({ username: "first", password: "first-password" }),
    saveCredentials({ username: "second", password: "second-password" }),
  ]);
  const value = await loadCredentials();
  assert.ok(["first", "second"].includes(value.username));
  assert.equal(value.password, `${value.username}-password`);
});

test("密文、随机 IV 和版本标识被篡改时拒绝解密", async () => {
  await saveCredentials({ username: "fixture", password: "private-fixture-password" });
  const record = JSON.parse(storage.get(CREDENTIALS_STORAGE_KEY));
  for (const field of ["iv", "ciphertext", "revision"]) {
    const changed = { ...record, [field]: (record[field][0] === "A" ? "B" : "A") + record[field].slice(1) };
    storage.set(CREDENTIALS_STORAGE_KEY, JSON.stringify(changed));
    await assert.rejects(loadCredentials(), (error) =>
      /无法解密/.test(error.message) && !error.message.includes("private-fixture-password"));
  }
});

test("密钥丢失时拒绝解密，保存操作失效时保持已有记录", async () => {
  await saveCredentials({ username: "fixture", password: "fixture-password" });
  const before = storage.get(CREDENTIALS_STORAGE_KEY);
  assert.equal(await saveCredentials({ username: "other", password: "other-password" }, () => false), null);
  assert.equal(storage.get(CREDENTIALS_STORAGE_KEY), before);
  await new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(CREDENTIALS_DATABASE);
    request.onsuccess = resolve;
    request.onerror = () => reject(request.error);
  });
  await assert.rejects(loadCredentials(), /无法解密/);
  assert.equal(await storedKey(), undefined);
  clearCredentials();
  assert.deepEqual(getCredentialStatus(), { saved: false, revision: undefined });
});

test("拒绝错误页面、无效输入与损坏记录", async () => {
  for (const value of [null, {}, { username: "", password: "fixture" },
    { username: "fixture", password: "" }, { username: "fixture", password: "x".repeat(4097) }]) {
    await assert.rejects(saveCredentials(value), /格式无效/);
  }
  for (const raw of ["not-json", "{}", JSON.stringify({ version: 2, revision: "x", iv: "!", ciphertext: "x" })]) {
    storage.set(CREDENTIALS_STORAGE_KEY, raw);
    assert.equal(await loadCredentials(), null);
    assert.equal(getCredentialStatus().saved, false);
  }
  location.origin = "https://eaichat.ctyun.cn";
  await assert.rejects(saveCredentials({ username: "fixture", password: "fixture" }), /天翼云电脑页面/);
  await assert.rejects(loadCredentials(), /天翼云电脑页面/);
});

test("输入长度上限内的 JSON 转义字符可以完整保存和读取", async () => {
  const value = { username: "fixture", password: "\0".repeat(4096) };
  await saveCredentials(value);
  assert.equal((await loadCredentials()).password, value.password);
});

test("验证码切换账号后凭据不可用，原账号刷新登录票据后仍可读取", async () => {
  await saveCredentials({ username: "account-a-login", password: "account-a-password" });
  const raw = storage.get(CREDENTIALS_STORAGE_KEY);
  storage.set("authData", JSON.stringify({ userId: "account-b" }));
  assert.equal(getCredentialStatus().saved, false);
  assert.equal(await loadCredentials(), null);
  assert.equal(storage.get(CREDENTIALS_STORAGE_KEY), raw);
  storage.set("authData", JSON.stringify({ userId: "account-a", timestamp: Date.now() }));
  assert.equal((await loadCredentials()).username, "account-a-login");
  assert.equal(getCredentialStatus().saved, true);
});

test("加密期间主站账号变化时放弃写入，并校验身份元数据完整性", async () => {
  const result = await saveCredentials({ username: "account-a-login", password: "fixture" }, () => {
    storage.set("authData", JSON.stringify({ userId: "account-b" }));
    return true;
  });
  assert.equal(result, null);
  assert.equal(storage.has(CREDENTIALS_STORAGE_KEY), false);
  await saveCredentials({ username: "account-b-login", password: "fixture" });
  const record = JSON.parse(storage.get(CREDENTIALS_STORAGE_KEY));
  storage.set("authData", JSON.stringify({ userId: "account-a" }));
  storage.set(CREDENTIALS_STORAGE_KEY, JSON.stringify({ ...record, accountId: "account-a" }));
  await assert.rejects(loadCredentials(), /无法解密/);
});

test("助手凭据使用独立密文条目，准备阶段不写入，提交后可按需解密", async () => {
  const commit = await prepareAssistantCredentials({ username: " assistant-user ", password: "assistant-password" });
  assert.equal(storage.has(ASSISTANT_CREDENTIALS_STORAGE_KEY), false);
  assert.deepEqual(getCredentialStatus("assistant"), { saved: false, revision: undefined });
  assert.equal(commit(), true);
  const raw = storage.get(ASSISTANT_CREDENTIALS_STORAGE_KEY);
  assert.ok(raw && !raw.includes("assistant-password") && !raw.includes("assistant-user"));
  const loaded = await loadCredentials("assistant");
  assert.equal(loaded.username, "assistant-user");
  assert.equal(loaded.password, "assistant-password");
  assert.deepEqual(getCredentialStatus("assistant"), { saved: true, revision: loaded.revision });
  assert.ok(storage.has(CREDENTIALS_STORAGE_KEY) === false);
});

test("主站和助手凭据密文可并存且仅各自解密", async () => {
  await saveCredentials({ username: "main-user", password: "main-password" });
  const commit = await prepareAssistantCredentials({ username: "assistant-user", password: "assistant-password" });
  assert.equal(commit(), true);
  assert.equal((await loadCredentials()).username, "main-user");
  assert.equal((await loadCredentials("assistant")).username, "assistant-user");
  const mainRecord = JSON.parse(storage.get(CREDENTIALS_STORAGE_KEY));
  const assistantRecord = JSON.parse(storage.get(ASSISTANT_CREDENTIALS_STORAGE_KEY));
  storage.set(CREDENTIALS_STORAGE_KEY, JSON.stringify(assistantRecord));
  await assert.rejects(loadCredentials(), /无法解密/);
  storage.set(CREDENTIALS_STORAGE_KEY, JSON.stringify(mainRecord));
  storage.set(ASSISTANT_CREDENTIALS_STORAGE_KEY, JSON.stringify(mainRecord));
  await assert.rejects(loadCredentials("assistant"), /无法解密/);
});

test("主站凭据保存会清理助手凭据，退出会同时清理两个条目", async () => {
  const commit = await prepareAssistantCredentials({ username: "assistant-user", password: "assistant-password" });
  assert.equal(commit(), true);
  assert.ok(storage.has(ASSISTANT_CREDENTIALS_STORAGE_KEY));
  await saveCredentials({ username: "main-user", password: "main-password" });
  assert.equal(storage.has(ASSISTANT_CREDENTIALS_STORAGE_KEY), false);
  assert.equal(storage.has(CREDENTIALS_STORAGE_KEY), true);
  clearCredentials();
  assert.equal(storage.has(CREDENTIALS_STORAGE_KEY), false);
  assert.equal(storage.has(ASSISTANT_CREDENTIALS_STORAGE_KEY), false);
});

test("助手密文提交前检测到其他标签页更新时放弃写入", async () => {
  const commit = await prepareAssistantCredentials({ username: "assistant-user", password: "assistant-password" });
  storage.set(CREDENTIALS_STORAGE_KEY, JSON.stringify({ changed: true }));
  assert.equal(commit(), false);
  assert.equal(storage.has(ASSISTANT_CREDENTIALS_STORAGE_KEY), false);
});

test("助手凭据只对保存时的主站账号可用", async () => {
  const commit = await prepareAssistantCredentials({ username: "assistant-user", password: "assistant-password" });
  assert.equal(commit(), true);
  const raw = storage.get(ASSISTANT_CREDENTIALS_STORAGE_KEY);
  storage.set("authData", JSON.stringify({ userId: "account-b" }));
  assert.equal(getCredentialStatus("assistant").saved, false);
  assert.equal(await loadCredentials("assistant"), null);
  assert.equal(storage.get(ASSISTANT_CREDENTIALS_STORAGE_KEY), raw);
  storage.set("authData", JSON.stringify({ userId: "account-a" }));
  assert.equal((await loadCredentials("assistant")).password, "assistant-password");
});
