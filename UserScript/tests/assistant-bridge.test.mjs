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
          export const preventPowerStrategy = (...args) => globalThis.__bridgeKeepalive(...args);
          export const requestAssistantJson = (...args) => globalThis.__bridgeJson(...args);`,
      };
      if (stubs[specifier]) return { url: `data:text/javascript,${encodeURIComponent(stubs[specifier])}`, shortCircuit: true };
    }
    if (context.parentURL?.includes("/UserScript/src/") && specifier.startsWith(".") && !/\.[a-z]+$/i.test(specifier)) {
      return { url: new URL(`${specifier}.ts`, context.parentURL).href, shortCircuit: true };
    }
    return next(specifier, context);
  },
});

const { ASSISTANT_CREDENTIAL_CHANNEL, AssistantFrameClient, installAssistantReceiver } = await import("../src/utils/assistant-bridge.ts");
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

test("跨域状态探测后使用精确 origin 和页面 ID 请求，复用助手接口", async () => {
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

test("官方密码提交先在登录页加密候选凭据，跨 iframe 消息不含明文", async (t) => {
  const fixture = setup("https://desk.ctyun.cn/cloudB/dy/iam/#/universal/login?scope=password");
  const state = await fixture.client.call({ action: "state" });
  const pair = await crypto.subtle.generateKey({
    name: "RSA-OAEP", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256",
  }, false, ["encrypt", "decrypt"]);
  const publicKey = await crypto.subtle.exportKey("spki", pair.publicKey);
  const challenge = "fixture-challenge";
  fixture.childProxy.postMessage({
    channel: ASSISTANT_CREDENTIAL_CHANNEL,
    type: "arm",
    pageId: state.pageId,
    challenge,
    publicKey: btoa(String.fromCharCode(...new Uint8Array(publicKey))),
  }, "https://desk.ctyun.cn");
  await t.waitFor(() => assert.ok(fixture.replies.some((item) =>
    item.data.channel === ASSISTANT_CREDENTIAL_CHANNEL && item.data.type === "ready")));
  const submissions = [];
  fixture.onSubmit = (value) => submissions.push(value);
  fixture.loginForm.button.form = {
    checkValidity: () => Boolean(fixture.loginForm.username.value.trim() && fixture.loginForm.password.value),
  };
  fixture.loginForm.username.value = "";
  fixture.loginForm.password.value = " assistant-password ";
  fixture.child.document.emit("click", {
    type: "click", isTrusted: true, target: fixture.loginForm.button,
    preventDefault() {}, stopImmediatePropagation() {},
  });
  for (let attempt = 0; attempt < 20 && submissions.length === 0; attempt++) await flush();
  assert.deepEqual(submissions, []);
  assert.equal(fixture.replies.some((item) =>
    item.data.channel === ASSISTANT_CREDENTIAL_CHANNEL && item.data.type === "candidate"), false);
  fixture.loginForm.username.value = "assistant-user";
  const childCrypto = fixture.child.crypto;
  const nativeSubtle = childCrypto.subtle;
  let rejectNextEncryption = true;
  fixture.child.crypto = {
    getRandomValues: childCrypto.getRandomValues.bind(childCrypto),
    subtle: new Proxy(nativeSubtle, {
      get(target, property) {
        if (property === "encrypt") {
          return (...args) => {
            if (rejectNextEncryption) {
              rejectNextEncryption = false;
              return Promise.reject(new Error("fixture encryption failure"));
            }
            return target.encrypt(...args);
          };
        }
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }),
  };
  let typingWasPrevented = false;
  fixture.child.document.emit("keydown", {
    type: "keydown", key: "a", isTrusted: true, target: fixture.loginForm.username,
    preventDefault() { typingWasPrevented = true; }, stopImmediatePropagation() {},
  });
  assert.equal(typingWasPrevented, false);
  fixture.child.document.emit("keydown", {
    type: "keydown", key: "Tab", isTrusted: true, target: fixture.loginForm.button,
    preventDefault() { typingWasPrevented = true; }, stopImmediatePropagation() {},
  });
  assert.equal(typingWasPrevented, false);
  assert.equal(submissions.length, 0);
  const event = {
    type: "keydown", key: "Enter", isTrusted: true, target: fixture.loginForm.password,
    preventDefault() {}, stopImmediatePropagation() {},
  };
  fixture.child.document.emit("keydown", { ...event, isTrusted: false });
  await flush();
  assert.equal(fixture.replies.some((item) =>
    item.data.channel === ASSISTANT_CREDENTIAL_CHANNEL && item.data.type === "candidate"), false);
  fixture.child.document.emit("keydown", event);
  await t.waitFor(() => assert.equal(submissions.length, 1));
  assert.equal(rejectNextEncryption, false);
  assert.equal(fixture.loginForm.username.readOnly, false);
  assert.equal(fixture.loginForm.password.readOnly, false);
  assert.equal(fixture.replies.some((item) =>
    item.data.channel === ASSISTANT_CREDENTIAL_CHANNEL && item.data.type === "candidate"), false);
  fixture.loginError = true;
  fixture.child.document.emit("keydown", event);
  await t.waitFor(() => assert.ok(fixture.replies.some((item) =>
    item.data.channel === ASSISTANT_CREDENTIAL_CHANNEL && item.data.type === "candidate")));
  const reply = fixture.replies.find((item) =>
    item.data.channel === ASSISTANT_CREDENTIAL_CHANNEL && item.data.type === "candidate");
  assert.ok(reply);
  assert.ok(Number.isSafeInteger(reply.data.attempt) && reply.data.attempt > 0);
  assert.ok(fixture.replies.some((item) => item.data.channel === ASSISTANT_CREDENTIAL_CHANNEL &&
    item.data.type === "invalidate" && item.data.attempt === reply.data.attempt));
  assert.equal(reply.targetOrigin, "https://pc.ctyun.cn");
  assert.doesNotMatch(JSON.stringify(reply.data), /assistant-user|assistant-password/);
  const decode = (value) => Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
  const rawKey = await crypto.subtle.decrypt({ name: "RSA-OAEP" }, pair.privateKey, decode(reply.data.wrappedKey));
  const aesKey = await crypto.subtle.importKey("raw", rawKey, { name: "AES-GCM" }, false, ["decrypt"]);
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: decode(reply.data.iv), additionalData: new TextEncoder().encode(challenge) },
    aesKey, decode(reply.data.ciphertext),
  );
  assert.deepEqual(JSON.parse(new TextDecoder().decode(plaintext)), {
    username: "assistant-user", password: " assistant-password ",
  });
});

test("候选加密期间和官方请求等待期间重复点击都不会并发提交", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const fixture = setup("https://desk.ctyun.cn/cloudB/dy/iam/#/universal/login?scope=password");
  const state = await fixture.client.call({ action: "state" });
  const pair = await crypto.subtle.generateKey({
    name: "RSA-OAEP", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256",
  }, false, ["encrypt", "decrypt"]);
  const publicKey = await crypto.subtle.exportKey("spki", pair.publicKey);
  fixture.childProxy.postMessage({
    channel: ASSISTANT_CREDENTIAL_CHANNEL, type: "arm", pageId: state.pageId,
    challenge: "slow-candidate", publicKey: btoa(String.fromCharCode(...new Uint8Array(publicKey))),
  }, "https://desk.ctyun.cn");
  await t.waitFor(() => assert.ok(fixture.replies.some((item) => item.data.type === "ready")));

  const firstKey = Promise.withResolvers();
  let holdFirstKey = true;
  const nativeSubtle = fixture.child.crypto.subtle;
  fixture.child.crypto = {
    getRandomValues: globalThis.crypto.getRandomValues.bind(globalThis.crypto),
    subtle: new Proxy(nativeSubtle, {
      get(target, property) {
        if (property === "generateKey") return (...args) => {
          if (holdFirstKey) {
            holdFirstKey = false;
            return firstKey.promise.then(() => target.generateKey(...args));
          }
          return target.generateKey(...args);
        };
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }),
  };
  fixture.loginForm.username.value = "assistant-user";
  fixture.loginForm.password.value = "assistant-password";
  const submit = () => fixture.child.document.emit("click", {
    type: "click", isTrusted: true, target: fixture.loginForm.button,
    preventDefault() {}, stopImmediatePropagation() {},
  });
  const submissions = [];
  fixture.onSubmit = (credentials) => submissions.push(credentials);
  submit();
  await flush();
  submit();
  await flush();
  assert.deepEqual(submissions, []);

  firstKey.resolve();
  await t.waitFor(() => assert.equal(submissions.length, 1));
  const attempts = fixture.replies.filter((item) => item.data.channel === ASSISTANT_CREDENTIAL_CHANNEL &&
    item.data.type === "candidate").map((item) => item.data.attempt);
  assert.deepEqual(attempts, [1]);
  assert.deepEqual(submissions, [{ username: "assistant-user", password: "assistant-password" }]);
  t.mock.timers.tick(801);
  submit();
  await flush();
  assert.equal(submissions.length, 1);
});

test("官方显示登录错误后可用相同输入立即重试一次", async (t) => {
  const fixture = setup("https://desk.ctyun.cn/cloudB/dy/iam/#/universal/login?scope=password");
  const state = await fixture.client.call({ action: "state" });
  const pair = await crypto.subtle.generateKey({
    name: "RSA-OAEP", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256",
  }, false, ["encrypt", "decrypt"]);
  const publicKey = await crypto.subtle.exportKey("spki", pair.publicKey);
  fixture.childProxy.postMessage({
    channel: ASSISTANT_CREDENTIAL_CHANNEL, type: "arm", pageId: state.pageId,
    challenge: "quick-retry", publicKey: btoa(String.fromCharCode(...new Uint8Array(publicKey))),
  }, "https://desk.ctyun.cn");
  await t.waitFor(() => assert.ok(fixture.replies.some((item) => item.data.type === "ready")));
  fixture.loginForm.username.value = "assistant-user";
  fixture.loginForm.password.value = "assistant-password";
  const submissions = [];
  fixture.onSubmit = (credentials) => {
    submissions.push(credentials);
    if (submissions.length === 1) fixture.loginError = true;
  };
  const submit = () => fixture.child.document.emit("click", {
    type: "click", isTrusted: true, target: fixture.loginForm.button,
    preventDefault() {}, stopImmediatePropagation() {},
  });
  submit();
  await t.waitFor(() => assert.equal(submissions.length, 1));
  submit();
  await t.waitFor(() => assert.equal(submissions.length, 2));
  assert.equal(fixture.loginError, true);
  submit();
  await flush();
  assert.equal(submissions.length, 2);
  assert.deepEqual(fixture.replies.filter((item) => item.data.channel === ASSISTANT_CREDENTIAL_CHANNEL &&
    item.data.type === "candidate").map((item) => item.data.attempt), [1, 2]);
});

test("原生表单约束失败后修改输入仍可提交", async (t) => {
  const fixture = setup("https://desk.ctyun.cn/cloudB/dy/iam/#/universal/login?scope=password");
  const state = await fixture.client.call({ action: "state" });
  const pair = await crypto.subtle.generateKey({
    name: "RSA-OAEP", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256",
  }, false, ["encrypt", "decrypt"]);
  const publicKey = await crypto.subtle.exportKey("spki", pair.publicKey);
  fixture.childProxy.postMessage({
    channel: ASSISTANT_CREDENTIAL_CHANNEL, type: "arm", pageId: state.pageId,
    challenge: "native-validation", publicKey: btoa(String.fromCharCode(...new Uint8Array(publicKey))),
  }, "https://desk.ctyun.cn");
  await t.waitFor(() => assert.ok(fixture.replies.some((item) => item.data.type === "ready")));

  let valid = false;
  fixture.loginForm.button.form = { checkValidity: () => valid };
  fixture.loginForm.username.value = "assistant-user";
  fixture.loginForm.password.value = "assistant-password";
  const submissions = [];
  fixture.onSubmit = (credentials) => submissions.push(credentials);
  const submit = () => fixture.child.document.emit("click", {
    type: "click", isTrusted: true, target: fixture.loginForm.button,
    preventDefault() {}, stopImmediatePropagation() {},
  });
  submit();
  await t.waitFor(() => assert.ok(fixture.replies.some((item) =>
    item.data.type === "candidate" && item.data.attempt === 1)));
  assert.deepEqual(submissions, []);
  assert.equal(fixture.loginForm.username.readOnly, false);

  fixture.loginForm.password.value = "valid-password";
  fixture.child.document.emit("input", {
    type: "input", isTrusted: true, target: fixture.loginForm.password,
  });
  valid = true;
  submit();
  await t.waitFor(() => assert.equal(submissions.length, 1));
  assert.deepEqual(submissions, [{ username: "assistant-user", password: "valid-password" }]);
});

test("捕获公钥尚未就绪时暂存官方提交，收到 arm 后加密并继续提交", async (t) => {
  const fixture = setup("https://desk.ctyun.cn/cloudB/dy/iam/#/universal/login?scope=password");
  const state = await fixture.client.call({ action: "state" });
  fixture.loginForm.username.value = "assistant-user";
  fixture.loginForm.password.value = "assistant-password";
  const submissions = [];
  fixture.onSubmit = (credentials) => submissions.push(credentials);
  let defaultPrevented = false;
  fixture.child.document.emit("click", {
    type: "click", isTrusted: true, target: fixture.loginForm.button,
    preventDefault() { defaultPrevented = true; }, stopImmediatePropagation() {},
  });
  assert.equal(defaultPrevented, true);
  assert.deepEqual(submissions, []);
  assert.equal(fixture.loginForm.username.readOnly, true);

  const pair = await crypto.subtle.generateKey({
    name: "RSA-OAEP", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256",
  }, false, ["encrypt", "decrypt"]);
  const publicKey = await crypto.subtle.exportKey("spki", pair.publicKey);
  fixture.childProxy.postMessage({
    channel: ASSISTANT_CREDENTIAL_CHANNEL, type: "arm", pageId: state.pageId,
    challenge: "late-arm", publicKey: btoa(String.fromCharCode(...new Uint8Array(publicKey))),
  }, "https://desk.ctyun.cn");
  await t.waitFor(() => assert.equal(submissions.length, 1));
  assert.deepEqual(submissions, [{ username: "assistant-user", password: "assistant-password" }]);
  assert.equal(fixture.loginForm.username.readOnly, false);
  const candidate = fixture.replies.find((item) => item.data.channel === ASSISTANT_CREDENTIAL_CHANNEL &&
    item.data.type === "candidate");
  assert.ok(candidate);
  assert.equal(candidate.data.attempt, 1);
});

test("清理消息在 IAM 路由变化后仍会取消尚未就绪的暂存提交", async () => {
  const fixture = setup("https://desk.ctyun.cn/cloudB/dy/iam/#/universal/login?scope=password");
  fixture.loginForm.username.value = "assistant-user";
  fixture.loginForm.password.value = "assistant-password";
  const submissions = [];
  fixture.onSubmit = (credentials) => submissions.push(credentials);
  fixture.child.document.emit("click", {
    type: "click", isTrusted: true, target: fixture.loginForm.button,
    preventDefault() {}, stopImmediatePropagation() {},
  });
  assert.equal(fixture.loginForm.username.readOnly, true);
  fixture.child.location.hash = "#/mindo";
  fixture.childProxy.postMessage({
    channel: ASSISTANT_CREDENTIAL_CHANNEL, type: "clear", pageId: "", challenge: "",
  }, "https://desk.ctyun.cn");
  await flush();
  assert.equal(fixture.loginForm.username.readOnly, false);
  assert.deepEqual(submissions, []);
  assert.equal(fixture.replies.some((item) => item.data.type === "candidate"), false);
});

test("clear 在公钥导入期间使迟到的 arm 失效", async () => {
  const fixture = setup("https://desk.ctyun.cn/cloudB/dy/iam/#/universal/login?scope=password");
  const state = await fixture.client.call({ action: "state" });
  fixture.loginForm.username.value = "assistant-user";
  fixture.loginForm.password.value = "assistant-password";
  const submissions = [];
  fixture.onSubmit = (credentials) => submissions.push(credentials);
  fixture.child.document.emit("click", {
    type: "click", isTrusted: true, target: fixture.loginForm.button,
    preventDefault() {}, stopImmediatePropagation() {},
  });
  const importStarted = Promise.withResolvers();
  const finishImport = Promise.withResolvers();
  const nativeSubtle = fixture.child.crypto.subtle;
  fixture.child.crypto = {
    getRandomValues: globalThis.crypto.getRandomValues.bind(globalThis.crypto),
    subtle: new Proxy(nativeSubtle, {
      get(target, property) {
        if (property === "importKey") return (...args) => {
          if (args[0] === "spki") {
            importStarted.resolve();
            return finishImport.promise.then(() => target.importKey(...args));
          }
          return target.importKey(...args);
        };
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }),
  };
  const pair = await crypto.subtle.generateKey({
    name: "RSA-OAEP", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256",
  }, false, ["encrypt", "decrypt"]);
  const publicKey = await crypto.subtle.exportKey("spki", pair.publicKey);
  fixture.childProxy.postMessage({
    channel: ASSISTANT_CREDENTIAL_CHANNEL, type: "arm", pageId: state.pageId,
    challenge: "cancel-during-import", publicKey: btoa(String.fromCharCode(...new Uint8Array(publicKey))),
  }, "https://desk.ctyun.cn");
  await importStarted.promise;
  fixture.child.location.hash = "#/mindo";
  fixture.childProxy.postMessage({
    channel: ASSISTANT_CREDENTIAL_CHANNEL, type: "clear", pageId: state.pageId, challenge: "cancel-during-import",
  }, "https://desk.ctyun.cn");
  await flush();
  finishImport.resolve();
  await flush();
  assert.deepEqual(submissions, []);
  assert.equal(fixture.loginForm.username.readOnly, false);
  assert.equal(fixture.replies.some((item) => item.data.type === "ready"), false);
});

test("释放接收端后，迟到的候选加密不能继续触发表单", async (t) => {
  const fixture = setup("https://desk.ctyun.cn/cloudB/dy/iam/#/universal/login?scope=password");
  const state = await fixture.client.call({ action: "state" });
  const pair = await crypto.subtle.generateKey({
    name: "RSA-OAEP", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256",
  }, false, ["encrypt", "decrypt"]);
  const publicKey = await crypto.subtle.exportKey("spki", pair.publicKey);
  fixture.childProxy.postMessage({
    channel: ASSISTANT_CREDENTIAL_CHANNEL, type: "arm", pageId: state.pageId,
    challenge: "dispose-during-encryption", publicKey: btoa(String.fromCharCode(...new Uint8Array(publicKey))),
  }, "https://desk.ctyun.cn");
  await t.waitFor(() => assert.ok(fixture.replies.some((item) => item.data.type === "ready")));
  const generateStarted = Promise.withResolvers();
  const finishGenerate = Promise.withResolvers();
  const nativeSubtle = fixture.child.crypto.subtle;
  fixture.child.crypto = {
    getRandomValues: globalThis.crypto.getRandomValues.bind(globalThis.crypto),
    subtle: new Proxy(nativeSubtle, {
      get(target, property) {
        if (property === "generateKey") return (...args) => {
          generateStarted.resolve();
          return finishGenerate.promise.then(() => target.generateKey(...args));
        };
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }),
  };
  fixture.loginForm.username.value = "assistant-user";
  fixture.loginForm.password.value = "assistant-password";
  const submissions = [];
  fixture.onSubmit = (credentials) => submissions.push(credentials);
  fixture.child.document.emit("click", {
    type: "click", isTrusted: true, target: fixture.loginForm.button,
    preventDefault() {}, stopImmediatePropagation() {},
  });
  await generateStarted.promise;
  fixture.stop();
  finishGenerate.resolve();
  await t.waitFor(() => assert.equal(fixture.loginForm.username.readOnly, false));
  assert.deepEqual(submissions, []);
  assert.equal(fixture.replies.some((item) => item.data.type === "candidate"), false);
  assert.equal(fixture.loginForm.username.readOnly, false);
});

test("Electron 直接通道为当前登录文档安装候选监听器，释放后停止接收", async (t) => {
  const fixture = createAssistantFrame(installAssistantReceiver, "https://desk.ctyun.cn/cloudB/dy/iam/#/login?scope=password");
  fixture.stop();
  const direct = new AssistantFrameClient({ contentWindow: fixture.child, contentDocument: fixture.child.document }, true);
  const credentials = [];
  direct.onCredential = (message) => credentials.push(message);
  cleanups.push(() => { direct.dispose(); fixture.stop(); });
  const state = await direct.call({ action: "state" });
  await direct.call({ action: "state" });
  const pair = await crypto.subtle.generateKey({
    name: "RSA-OAEP", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256",
  }, false, ["encrypt", "decrypt"]);
  const publicKey = await crypto.subtle.exportKey("spki", pair.publicKey);
  const arm = {
    channel: ASSISTANT_CREDENTIAL_CHANNEL, type: "arm", pageId: state.pageId, challenge: "direct-fixture",
    publicKey: btoa(String.fromCharCode(...new Uint8Array(publicKey))),
  };
  fixture.childProxy.postMessage(arm, "https://desk.ctyun.cn");
  await t.waitFor(() => assert.equal(credentials.filter((item) => item.type === "ready").length, 1));
  fixture.loginForm.username.value = "assistant-user";
  fixture.loginForm.password.value = "assistant-password";
  fixture.child.document.emit("click", {
    type: "click", isTrusted: true, target: fixture.loginForm.button,
    preventDefault() {}, stopImmediatePropagation() {},
  });
  await t.waitFor(() => assert.equal(credentials.filter((item) => item.type === "candidate").length, 1));
  assert.equal(fixture.replies.length, 0);
  direct.dispose();
  fixture.childProxy.postMessage({ ...arm, challenge: "after-dispose" }, "https://desk.ctyun.cn");
  await flush();
  assert.equal(credentials.filter((item) => item.type === "ready").length, 1);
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
  await assert.rejects(fixture.client.call({ action: "chat", question: "fixture" }, oldPageId), /页面已变化/);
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
  const operation = fixture.client.call({ action: "chat", question: "fixture" });
  t.mock.timers.tick(125_000);
  await assert.rejects(operation, (error) => error.kind === "timeout" && !error.retryableAuth);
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

test("保活指令只允许助手工作台处理，拒绝缺失标识、过期请求及验证中的页面", async () => {
  const fixture = setup();
  const { client, navigate } = fixture;
  const { pageId } = await client.call({ action: "state" });
  const params = { desktopName: "电脑", desktopUuid: "fixture", deadline: Date.now() + 30_000 };
  let calls = 0;
  globalThis.__bridgeKeepalive = async () => { calls++; return true; };
  for (const invalid of [{ desktopUuid: "" }, { desktopName: 1 }, { deadline: Date.now() - 1 }, { deadline: Infinity }]) {
    await assert.rejects(client.call({ action: "keepalive", params: { ...params, ...invalid } }, pageId));
  }
  fixture.verificationRequired = true;
  await assert.rejects(client.call({ action: "keepalive", params }, pageId), /请先完成云智助手登录/);
  navigate("https://desk.ctyun.cn/cloudB/dy/iam/#/universal/login?scope=password");
  await flush();
  await client.call({ action: "state" });
  await assert.rejects(client.call({ action: "keepalive", params }), /参数异常/);
  assert.equal(calls, 0);
});
