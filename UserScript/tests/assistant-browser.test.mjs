import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.endsWith("/src/utils/assistant.ts")) {
      const stubs = {
        "./env": "export const isElectronClient = false;",
        "./nativeFunctions": "export const setTimeout = (...args) => globalThis.setTimeout(...args);",
      };
      if (stubs[specifier]) return { url: `data:text/javascript,${encodeURIComponent(stubs[specifier])}`, shortCircuit: true };
    }
    if (context.parentURL?.includes("/UserScript/src/") && specifier.startsWith(".") && !/\.[a-z]+$/i.test(specifier)) {
      return { url: new URL(`${specifier}.ts`, context.parentURL).href, shortCircuit: true };
    }
    return next(specifier, context);
  },
});

test("浏览器环境直接调用助手任务也会在访问 iframe 前停止", async (t) => {
  for (const level of ["debug", "info", "warn", "error"]) t.mock.method(console, level, () => {});
  const { doMission4 } = await import("../src/utils/assistant.ts");
  const { default: useAssistant } = await import("../src/hooks/useAssistant.ts");
  await assert.rejects(doMission4(), /Electron 客户端/);
  assert.equal(useAssistant.getState().active, false);
  assert.equal(typeof globalThis.document, "undefined");
});
