import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AssistantHttpError, createEventParser, readAssistantResponse,
} from "../src/utils/assistant-response.ts";

const signal = () => new AbortController().signal;
const event = (value) => `data: ${JSON.stringify(value)}\n\n`;
const textEvent = (content) => ({ status: "generating", conversation_id: "fixture-conversation",
  choices: [{ delta: { type: "text", content }, finish_reason: null }] });
const endEvent = { status: "generating", choices: [{ delta: {}, finish_reason: "stop" }] };
function sse(text, splitBytes = false) {
  const bytes = new TextEncoder().encode(text);
  return new Response(new ReadableStream({
    start(controller) {
      if (splitBytes) for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
      else controller.enqueue(bytes);
      controller.close();
    },
  }), { headers: { "content-type": "text/event-stream; charset=utf-8" } });
}

test("SSE 跨字节中文、CRLF、注释及 finish_reason 正确组成完整回复", async () => {
  const response = sse((`: heartbeat\n\n${event(textEvent("测试"))}${event(textEvent("成功"))}${event(endEvent)}`).replaceAll("\n", "\r\n"), true);
  const result = await readAssistantResponse(response, signal());
  assert.equal(result.text, "测试成功");
  assert.equal(result.finishReason, "stop");
  assert.equal(result.conversationId, "fixture-conversation");
  assert.equal(result.eventCount, 3);
});

test("SSE 多行 data、跨 chunk 的 CRLF 和末尾事件", () => {
  const received = [];
  const parser = createEventParser((data, type) => received.push({ data, type }));
  parser.push('event: message\r');
  parser.push('\ndata: {"a":\r\ndata: 1}\r\n\r');
  parser.push('\ndata: [DONE]');
  parser.finish();
  assert.deepEqual(received, [
    { data: '{"a":\n1}', type: "message" }, { data: "[DONE]", type: "" },
  ]);
});

test("支持 [DONE] 和完整 JSON 回复", async () => {
  assert.equal((await readAssistantResponse(sse(event(textEvent("ok")) + "data: [DONE]\n\n"), signal())).finishReason, "done");
  const json = new Response(JSON.stringify({ choices: [{ message: { content: "JSON answer" }, finish_reason: "stop" }] }),
    { headers: { "content-type": "application/json" } });
  assert.equal((await readAssistantResponse(json, signal())).text, "JSON answer");
});

test("HTTP 200 的业务失败、空回复、截断、错误格式均不能视为成功", async () => {
  for (const response of [
    sse(event({ status: "fail", choices: [] })),
    sse(event({ resultCode: 500, resultMsg: "fixture" })),
    sse(event(endEvent)),
    sse(event(textEvent("partial"))),
    sse(event(textEvent("partial")) + event({ choices: [{ delta: {}, finish_reason: "length" }] })),
    sse("data: {invalid}\n\n"),
    sse(event(textEvent("partial")) + event({ audit_result: "block" })),
    new Response("<html>login</html>", { headers: { "content-type": "text/html" } }),
    new Response(JSON.stringify({ resultCode: 500 }), { headers: { "content-type": "application/json" } }),
    new Response(JSON.stringify({ status: "generating", choices: [{ message: { content: "partial" }, finish_reason: null }] }),
      { headers: { "content-type": "application/json" } }),
  ]) await assert.rejects(readAssistantResponse(response, signal()), AssistantHttpError);
});

test("只有明确拒绝且未开始生成的鉴权失败可以重试", async () => {
  await assert.rejects(readAssistantResponse(new Response(null, { status: 401 }), signal()),
    (error) => error.kind === "unauthorized" && error.retryableAuth);
  await assert.rejects(readAssistantResponse(sse(event({ resultCode: 401 })), signal()),
    (error) => error.kind === "unauthorized" && error.retryableAuth);
  await assert.rejects(readAssistantResponse(sse(event(textEvent("partial")) + event({ resultCode: 401 })), signal()),
    (error) => error.kind === "unauthorized" && !error.retryableAuth);
  await assert.rejects(readAssistantResponse(new Response(null, { status: 500 }), signal()),
    (error) => error.kind === "http" && !error.retryableAuth);
});

test("流读取失败和取消不能误报成功，读取器会被释放", async () => {
  const failed = new Response(new ReadableStream({ start(controller) { controller.error(new Error("fixture")); } }),
    { headers: { "content-type": "text/event-stream" } });
  await assert.rejects(readAssistantResponse(failed, signal()), (error) => error.kind === "network");
  let cancelled = false;
  const controller = new AbortController();
  const response = new Response(new ReadableStream({ cancel() { cancelled = true; } }),
    { headers: { "content-type": "text/event-stream" } });
  const result = readAssistantResponse(response, controller.signal);
  controller.abort();
  await assert.rejects(result, (error) => error.kind === "timeout");
  assert.equal(cancelled, true);
  assert.equal(response.body.locked, false);
});
