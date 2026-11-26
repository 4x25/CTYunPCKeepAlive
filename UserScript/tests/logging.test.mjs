import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { runInNewContext } from "node:vm";
import {
  formatLogEntry, logger, logStore, LOG_LIMIT, normalizeLogValue,
} from "../src/utils/logger.ts";

beforeEach((t) => {
  for (const level of ["debug", "info", "warn", "error"]) t.mock.method(console, level, () => {});
  logStore.setState({ logs: [], debugEnabled: false });
});

test("默认关闭 debug，既不写内存也不通知订阅者或控制台", () => {
  let updates = 0;
  const unsubscribe = logStore.subscribe(() => updates++);
  logger.debug("sdk", "test.detail", "诊断信息");
  assert.equal(updates, 0);
  assert.equal(logStore.getState().logs.length, 0);
  assert.equal(console.debug.mock.callCount(), 0);
  logStore.getState().setDebugEnabled(true);
  logger.debug("sdk", "test.detail", "诊断信息");
  assert.equal(logStore.getState().logs[0].level, "debug");
  assert.equal(console.debug.mock.callCount(), 1);
  unsubscribe();
});

test("错误、嵌套 cause、循环对象可读，日志是快照，两个输出均已脱敏", () => {
  const details = {
    desktopId: "desk-1",
    token: "token-fixture",
    clientKey: "key-fixture",
    key: "generic-key-fixture",
    caCert: "cert-fixture",
    credentials: { password: "password-fixture" },
  };
  details.self = details;
  const error = new Error("请求失败 https://example.test/?access_token=query-fixture", {
    cause: new Error("Bearer bearer-fixture"),
  });
  error.code = "ECONNRESET";
  logger.error("keepalive", "test.failure", "保活失败", { error, details });
  details.desktopId = "modified";
  const entry = logStore.getState().logs[0];
  const text = formatLogEntry(entry);
  const consoleText = JSON.stringify(console.error.mock.calls[0].arguments);
  for (const output of [text, consoleText]) {
    assert.match(output, /ECONNRESET/);
    assert.match(output, /Circular/);
    assert.match(output, /desk-1/);
    assert.doesNotMatch(output, /token-fixture|key-fixture|cert-fixture|password-fixture|query-fixture|bearer-fixture|modified/);
  }
  assert.equal(entry.context.error.name, "Error");
  assert.ok(entry.context.error.stack);
  assert.equal(console.error.mock.calls[0].arguments[1].event, entry.event);
});

test("非 Error 异常、BigInt 和不可读取属性也能记录", () => {
  const bad = Object.defineProperty({}, "value", { enumerable: true, get() { throw new Error("getter failed"); } });
  assert.doesNotThrow(() => logger.warn("sdk", "test.unknown", "外部异常", { error: "timeout", bad, size: 12n }));
  const context = logStore.getState().logs[0].context;
  assert.equal(context.error, "timeout");
  assert.equal(context.bad, "[Unserializable]");
  assert.equal(context.size, "12");
  assert.deepEqual(normalizeLogValue(new AggregateError([new Error("first"), "second"], "all failed")).errors
    .map((error) => typeof error === "string" ? error : error.message), ["first", "second"]);
});

test("跨执行环境的 Error 保留 message、stack、code 和 cause，单个属性不可读时其余字段仍可用", () => {
  const error = runInNewContext(`Object.assign(
    new Error("SDK request failed ?ticket=ticket-fixture", { cause: new TypeError("nested failure") }),
    { code: "SDK_FAILED" }
  )`);
  assert.equal(error instanceof Error, false);
  logger.error("sdk", "test.foreign_error", "SDK 异常", { error });
  let snapshot = logStore.getState().logs[0].context.error;
  assert.match(snapshot.message, /SDK request failed/);
  assert.match(snapshot.stack, /Error/);
  assert.equal(snapshot.code, "SDK_FAILED");
  assert.equal(snapshot.cause.message, "nested failure");
  assert.doesNotMatch(JSON.stringify(snapshot), /ticket-fixture/);
  Object.defineProperty(error, "stack", { get() { throw new Error("unreadable"); } });
  logger.error("sdk", "test.unreadable_stack", "SDK 异常", { error });
  snapshot = logStore.getState().logs[0].context.error;
  assert.match(snapshot.message, /SDK request failed/);
  assert.equal(snapshot.stack, "[Unreadable]");
});

test("最近 1000 条有独立 ID，清空后可以继续记录", () => {
  for (let index = 0; index < LOG_LIMIT + 3; index++) {
    logger.info("app", "test.record", `record-${index}`);
  }
  const { logs } = logStore.getState();
  assert.equal(logs.length, LOG_LIMIT);
  assert.equal(new Set(logs.map((entry) => entry.id)).size, LOG_LIMIT);
  assert.equal(logs[0].message, `record-${LOG_LIMIT + 2}`);
  assert.equal(logs.at(-1).message, "record-3");
  logStore.getState().clear();
  logger.info("app", "test.after_clear", "继续记录");
  assert.equal(logStore.getState().logs.length, 1);
});
