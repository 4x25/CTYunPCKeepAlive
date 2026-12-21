import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { registerHooks } from "node:module";
import { runInNewContext } from "node:vm";
import { logStore } from "../src/utils/logger.ts";

// Exercise the real assistant orchestration with a local DOM,
// keeping network, credentials and the running Electron entirely out of this test.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith("/src/utils/assistant.ts")) {
      const stubs = {
        "./env": "export const isElectronClient = true;",
        "./nativeFunctions": "export const setTimeout = (...args) => globalThis.setTimeout(...args); export const clearTimeout = (...args) => globalThis.clearTimeout(...args);",
      };
      if (stubs[specifier]) {
        return { url: `data:text/javascript,${encodeURIComponent(stubs[specifier])}`, shortCircuit: true };
      }
    }
    if (context.parentURL?.includes("/UserScript/src/") && specifier.startsWith(".") && !/\.[a-z]+$/i.test(specifier)) {
      return { url: new URL(`${specifier}.ts`, context.parentURL).href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});
const { ensureAssistantSession, doMission4 } = await import("../src/utils/assistant.ts");
const flush = () => new Promise((resolve) => setImmediate(resolve));
const originalDocument = globalThis.document;

beforeEach((t) => {
  for (const level of ["debug", "info", "warn", "error"]) t.mock.method(console, level, () => {});
  logStore.setState({ logs: [], debugEnabled: false });
  globalThis.document = { getElementById: () => null };
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
});
afterEach(() => {
  if (originalDocument === undefined) delete globalThis.document;
  else globalThis.document = originalDocument;
});

function inaccessibleFrame() {
  const error = runInNewContext('new Error("Navigation failed ?ticket=assistant-ticket-fixture")');
  return Object.defineProperty({}, "contentWindow", { get() { throw error; } });
}

test("助手未知异常对 UI 保持简明说明，日志保留脱敏后的跨 realm 原因", async () => {
  const frame = inaccessibleFrame();
  document.getElementById = () => frame;
  const error = await ensureAssistantSession().catch((error) => error);
  assert.equal(error.message, "助手操作失败，请重新尝试");
  const failures = logStore.getState().logs.filter((entry) => entry.level === "error");
  assert.equal(failures.length, 1);
  assert.equal(failures[0].event, "assistant.login.failed");
  assert.match(failures[0].context.error.cause.message, /Navigation failed/);
  assert.doesNotMatch(JSON.stringify(failures), /assistant-ticket-fixture/);
});

test("任务加入后台登录检查时接管失败上报，最终只有同一任务 ID 的失败记录", async (t) => {
  const background = ensureAssistantSession().catch((error) => error);
  await flush();
  const mission = doMission4({ source: "scheduled" }).catch((error) => error);
  const frame = inaccessibleFrame();
  document.getElementById = () => frame;
  t.mock.timers.tick(200);
  const [backgroundError, missionError] = await Promise.all([background, mission]);
  assert.equal(backgroundError, missionError);
  const logs = logStore.getState().logs;
  const started = logs.find((entry) => entry.event === "mission.ai.started");
  const failures = logs.filter((entry) => entry.level === "error");
  assert.equal(failures.length, 1);
  assert.equal(failures[0].event, "mission.ai.failed");
  assert.equal(failures[0].context.runId, started.context.runId);
  assert.equal(failures[0].context.source, "scheduled");
  assert.match(failures[0].context.error.cause.message, /Navigation failed/);
});

test("多个独立登录检查仍共享一个 Promise 和一个失败记录", async () => {
  const frame = inaccessibleFrame();
  document.getElementById = () => frame;
  const first = ensureAssistantSession();
  const second = ensureAssistantSession();
  assert.equal(first, second);
  await first.catch(() => {});
  assert.equal(logStore.getState().logs.filter((entry) => entry.level === "error").length, 1);
});
