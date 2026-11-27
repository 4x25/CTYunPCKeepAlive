export type AssistantHttpErrorKind =
  | "unauthorized" | "http" | "business" | "protocol" | "timeout" | "network" | "configuration";

export class AssistantHttpError extends Error {
  readonly kind: AssistantHttpErrorKind;
  readonly status?: number;
  readonly retryableAuth: boolean;

  constructor(
    kind: AssistantHttpErrorKind,
    message: string,
    status?: number,
    retryableAuth = false,
  ) {
    super(message);
    this.name = "AssistantHttpError";
    this.kind = kind;
    this.status = status;
    this.retryableAuth = retryableAuth;
  }
}

export interface AssistantChatResult {
  status: number;
  format: "sse" | "json";
  text: string;
  finishReason: string;
  eventCount: number;
  conversationId?: string;
  messageId?: string;
}

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_EVENT_LENGTH = 256 * 1024;

export async function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    void promise.catch(() => {});
    throw new AssistantHttpError("timeout", "助手 HTTP 对话超时，结果未确认");
  }
  let listener!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    listener = () => reject(new AssistantHttpError("timeout", "助手 HTTP 对话超时，结果未确认"));
    signal.addEventListener("abort", listener, { once: true });
  });
  try {
    return await Promise.race([promise, aborted]);
  } finally {
    signal.removeEventListener("abort", listener);
  }
}

/** 增量解析 SSE；兼容跨 chunk 的 UTF-8、CRLF、多行 data 和无末尾空行。 */
export function createEventParser(onEvent: (data: string, event: string) => void) {
  let line = "";
  let data: string[] = [];
  let event = "";
  let size = 0;
  let skipLF = false;
  const dispatch = () => {
    if (data.length) onEvent(data.join("\n"), event);
    data = [];
    event = "";
    size = 0;
  };
  const finishLine = () => {
    if (!line) dispatch();
    else if (!line.startsWith(":")) {
      const colon = line.indexOf(":");
      const name = colon < 0 ? line : line.slice(0, colon);
      const value = colon < 0 ? "" : line.slice(colon + 1).replace(/^ /, "");
      if (name === "data") data.push(value);
      else if (name === "event") event = value;
    }
    line = "";
  };
  return {
    push(text: string) {
      for (const char of text) {
        if (char === "\n" && skipLF) { skipLF = false; continue; }
        skipLF = false;
        if (++size > MAX_EVENT_LENGTH) throw new AssistantHttpError("protocol", "助手响应事件超过长度限制");
        if (char === "\r" || char === "\n") {
          finishLine();
          skipLF = char === "\r";
        } else line += char;
      }
    },
    finish() {
      if (line) finishLine();
      dispatch();
    },
  };
}

function safeId(value: unknown): string | undefined {
  return typeof value === "string" && /^[\w-]{1,128}$/.test(value) ? value : undefined;
}

function resultCollector(status: number, format: "sse" | "json") {
  const result: AssistantChatResult = { status, format, text: "", finishReason: "", eventCount: 0 };
  let accepted = false;
  const consume = (value: unknown, event = "") => {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new AssistantHttpError("protocol", "助手返回的对话数据格式无效", status);
    }
    const outer = value as Record<string, any>;
    const payload = outer.data && typeof outer.data === "object" && !Array.isArray(outer.data)
      ? outer.data as Record<string, any> : outer;
    const code = outer.resultCode ?? outer.code ?? outer.error?.code ?? payload.resultCode ?? payload.code;
    const failed = event === "error" || outer.error || payload.error ||
      ["fail", "failed", "error"].includes(String(payload.status)) ||
      (code !== undefined && ![0, "0", 200, "200"].includes(code));
    if (failed) {
      if ([401, "401"].includes(code)) {
        throw new AssistantHttpError("unauthorized", "助手接口报告登录状态失效", 401, !accepted);
      }
      throw new AssistantHttpError("business", "助手接口返回对话业务失败", status);
    }
    if (payload.audit_result === "block") {
      throw new AssistantHttpError("business", "助手对话未通过服务端审核", status);
    }
    if (++result.eventCount > 10_000) throw new AssistantHttpError("protocol", "助手响应事件过多", status);
    result.conversationId ||= safeId(payload.conversation_id);
    result.messageId ||= safeId(payload.message_id);
    const choices = Array.isArray(payload.choices) ? payload.choices : [];
    for (const choice of choices) {
      const delta = choice?.delta || choice?.message;
      if (delta && typeof delta === "object") {
        if (
          typeof delta.content === "string" &&
          (!delta.type || ["text", "markdown"].includes(delta.type))
        ) result.text += delta.content;
      }
      if (choice?.finish_reason != null && choice.finish_reason !== "") {
        if (!["stop", "end_turn", "completed"].includes(choice.finish_reason)) {
          throw new AssistantHttpError("business", "助手对话未正常结束", status);
        }
        result.finishReason = choice.finish_reason;
      }
    }
    if (["finish", "finished", "done", "completed"].includes(payload.status)) {
      result.finishReason ||= payload.status;
    }
    accepted = true;
  };
  return {
    result,
    consume,
    done() { result.finishReason ||= "done"; },
    finish() {
      if (!result.finishReason) throw new AssistantHttpError("protocol", "助手响应提前结束，未确认对话完成", status);
      if (!result.text.trim()) throw new AssistantHttpError("protocol", "助手对话结束但回复为空", status);
      return result;
    },
  };
}

export async function readAssistantResponse(response: Response, signal: AbortSignal): Promise<AssistantChatResult> {
  if (response.status === 401) {
    void response.body?.cancel().catch(() => {});
    throw new AssistantHttpError("unauthorized", "助手 HTTP 登录状态失效", 401, true);
  }
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    throw new AssistantHttpError("http", `助手 HTTP 请求失败（${response.status}）`, response.status);
  }
  const contentType = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  const format = contentType === "text/event-stream" ? "sse" :
    contentType === "application/json" || contentType?.endsWith("+json") ? "json" : null;
  if (!format || !response.body) {
    void response.body?.cancel().catch(() => {});
    throw new AssistantHttpError("protocol", "助手接口返回了非对话响应", response.status);
  }
  const collector = resultCollector(response.status, format);
  const parser = createEventParser((data, event) => {
    if (!data.trim()) return;
    if (data.trim() === "[DONE]") { collector.done(); return; }
    let value: unknown;
    try { value = JSON.parse(data); }
    catch { throw new AssistantHttpError("protocol", "助手流式响应解析失败", response.status); }
    collector.consume(value, event);
  });
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let json = "";
  try {
    while (true) {
      const chunk = await abortable(reader.read(), signal);
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > MAX_BYTES) throw new AssistantHttpError("protocol", "助手响应超过长度限制", response.status);
      const text = decoder.decode(chunk.value, { stream: true });
      if (format === "sse") {
        parser.push(text);
        if (collector.result.finishReason) return collector.finish();
      } else json += text;
    }
    if (format === "sse") {
      parser.push(decoder.decode());
      parser.finish();
    } else {
      let value: unknown;
      try { value = JSON.parse(json + decoder.decode()); }
      catch { throw new AssistantHttpError("protocol", "助手 JSON 响应解析失败", response.status); }
      collector.consume(value);
    }
    return collector.finish();
  } catch (error) {
    if (error instanceof AssistantHttpError) throw error;
    if (signal.aborted) throw new AssistantHttpError("timeout", "助手 HTTP 对话超时，结果未确认", response.status);
    throw new AssistantHttpError("network", "助手响应流中断，结果未确认", response.status);
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
