import { abortable, AssistantHttpError, readAssistantResponse } from "./assistant-response";
import { ASSISTANT_ORIGIN } from "./assistant-auth";
import { upstreamMessage } from "./errors";
import { loadAssistantModule } from "./assistant-runtime";

const CHAT_PATH = "/ai/portal/v3/openai/chat/completions";
type AnyFunction = (...args: any[]) => any;
interface AssistantRuntime {
  authorization: () => string;
  sign: (input: {
    headers: Record<string, string>;
    params?: Record<string, unknown>;
    data?: string | null;
  }) => Record<string, string>;
  url: (value: string) => string;
  store: { state: Record<string, any>; getters: Record<string, unknown> };
}
const runtimes = new WeakMap<Document, AssistantRuntime>();
const source = (value: AnyFunction) => Function.prototype.toString.call(value);

function requireOne<T>(items: T[], message: string): T {
  if (items.length !== 1) throw new AssistantHttpError("configuration", message);
  return items[0];
}

async function getRuntime(win: Window): Promise<AssistantRuntime | undefined> {
  if (win.location.origin !== ASSISTANT_ORIGIN) {
    throw new AssistantHttpError("configuration", "助手 HTTP 请求来源不匹配");
  }
  const doc = win.document;
  const cached = runtimes.get(doc);
  if (cached) return cached;
  const auth = await loadAssistantModule(win, (text) => text.includes("ylauon") && text.includes("YL-Authorization"));
  if (win.document !== doc) return;
  if (!auth) return;
  const signing = await loadAssistantModule(win, (text) => text.includes("Web-Signature") && text.includes("YL-Product-Id"));
  const stores = await loadAssistantModule(win, (text) => /ipcRendererData\s*:/.test(text) && /asideHistory\s*:/.test(text) && /userInfo\s*:/.test(text));
  if (win.document !== doc) return;
  if (!signing || !stores) return;
  const findFunction = (exports: Record<string, unknown>, matches: (fn: AnyFunction) => boolean) =>
    requireOne([...new Set(Object.values(exports))].filter(
      (value): value is AnyFunction => typeof value === "function" && matches(value as AnyFunction),
    ), "助手 HTTP 协议函数不兼容");
  const result: AssistantRuntime = {
    authorization: findFunction(auth, (fn) => fn.length === 0 && source(fn).includes("ylauon") && source(fn).includes("Bearer")) as AssistantRuntime["authorization"],
    sign: findFunction(signing, (fn) => source(fn).includes("YL-Main-Version") && source(fn).includes("YL-Product-Id")) as AssistantRuntime["sign"],
    url: findFunction(signing, (fn) => source(fn).includes("/ai/portal/v") &&
      source(fn).includes("/ai/portal/wenc/v") && source(fn).includes(".replace(")) as AssistantRuntime["url"],
    store: requireOne([...new Set(Object.values(stores))].filter((value): value is AssistantRuntime["store"] =>
      Boolean(value && typeof value === "object" && "state" in value && "getters" in value)),
    "助手 HTTP 会话状态不可用"),
  };
  runtimes.set(doc, result);
  return result;
}

export async function isAssistantHttpReady(win: Window, options: { requireModel?: boolean } = {}): Promise<boolean> {
  if (win.location.origin !== ASSISTANT_ORIGIN) return false;
  const runtime = await getRuntime(win);
  // 登录和 Token 查询不依赖聊天模型；发送对话时再检查云端模型是否可用。
  if (!runtime?.authorization()) return false;
  if (!options.requireModel) return true;
  const model = runtime.store.getters["industry/curIndustryModel"];
  return typeof model === "string" && Boolean(model) && !model.includes("__local__");
}

async function requireRuntime(win: Window): Promise<AssistantRuntime> {
  const runtime = await getRuntime(win);
  if (!runtime) throw new AssistantHttpError("configuration", "助手 HTTP SDK 尚未加载");
  return runtime;
}

export async function sendAssistantMessage(
  win: Window,
  question: string,
  options: { timeoutMs?: number } = {},
) {
  let runtime: AssistantRuntime;
  try { runtime = await requireRuntime(win); }
  catch (error) {
    if (error instanceof AssistantHttpError) throw error;
    throw new AssistantHttpError("configuration", "助手 HTTP SDK 初始化失败");
  }
  let authorization: string;
  try { authorization = runtime.authorization(); }
  catch { throw new AssistantHttpError("configuration", "助手 HTTP 登录状态读取失败"); }
  if (typeof authorization !== "string") throw new AssistantHttpError("configuration", "助手 HTTP 登录状态格式不兼容");
  if (!authorization) throw new AssistantHttpError("unauthorized", "助手登录凭证已失效", 401, true);
  const model = runtime.store.getters["industry/curIndustryModel"];
  if (typeof model !== "string" || !model || model.includes("__local__")) {
    throw new AssistantHttpError("configuration", "助手云端模型尚未就绪");
  }
  const device = runtime.store.state.ipcRendererData || {};
  const tenant = runtime.store.state.userInfo?.userConfig?.currentTenantIdStr;
  const body = JSON.stringify({
    key_model: model,
    messages: [{ role: "user", content: question }],
    stream: true,
    client_retry: false,
    web_search: true,
    enable_thinking: false,
    ...(tenant ? { tenantId: tenant } : {}),
  });
  let headers = Object.fromEntries(Object.entries({
    "Content-Type": "application/json",
    "x-eai-xuid": device.xuid,
    "x-eai-env": device.env,
    "x-eai-version": device.versionCode,
    "x-user-agent": device.xua,
    "x-eai-source": "web-eai",
    "x-eai-tenant-id": tenant,
    "x-eai-env-code": device.private_env_code,
    "YL-Authorization": authorization,
  }).filter(([, value]) => value !== undefined && value !== null).map(([key, value]) => [key, String(value)]));
  let url: URL;
  try {
    headers = runtime.sign({ headers, data: body });
    url = new URL(runtime.url(`${ASSISTANT_ORIGIN}${CHAT_PATH}`));
  } catch {
    throw new AssistantHttpError("configuration", "助手 HTTP 请求签名失败");
  }
  if (
    url.origin !== ASSISTANT_ORIGIN || url.username || url.password ||
    !/^\/ai\/portal\/(?:wenc\/)?v3\/openai\/chat\/completions$/.test(url.pathname)
  ) throw new AssistantHttpError("configuration", "助手 HTTP 接口地址不匹配");
  const iframeWindow = win as Window & typeof globalThis;
  const controller = new iframeWindow.AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 120_000);
  try {
    let response: Response;
    try {
      response = await abortable(win.fetch(url.href, {
        method: "POST", credentials: "include", redirect: "error",
        headers, body, signal: controller.signal,
      }), controller.signal);
    } catch (error) {
      if (error instanceof AssistantHttpError) throw error;
      if (controller.signal.aborted) throw new AssistantHttpError("timeout", "助手 HTTP 对话超时，结果未确认");
      throw new AssistantHttpError("network", "助手 HTTP 请求失败，结果未确认");
    }
    return await readAssistantResponse(response, controller.signal);
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

/**
 * 在助手 iframe 内发起带登录态和签名的只读 JSON 请求。
 * Token 中心（#/aitoken）与助手共用同一套 webpack 运行时和接口签名。
 */
export async function requestAssistantJson(
  win: Window,
  path: string,
  params: Record<string, unknown> = {},
  options: { timeoutMs?: number } = {},
): Promise<unknown> {
  if (!path.startsWith("/ai/portal/")) {
    throw new AssistantHttpError("configuration", "助手接口路径不匹配");
  }
  let runtime: AssistantRuntime;
  try {
    runtime = await requireRuntime(win);
  } catch (error) {
    if (error instanceof AssistantHttpError) throw error;
    throw new AssistantHttpError("configuration", "助手接口 SDK 初始化失败");
  }
  let authorization: string;
  try {
    authorization = runtime.authorization();
  } catch {
    throw new AssistantHttpError("configuration", "助手登录状态读取失败");
  }
  if (!authorization) throw new AssistantHttpError("unauthorized", "助手登录凭证已失效", 401, true);

  const device = runtime.store.state.ipcRendererData || {};
  const tenant = runtime.store.state.userInfo?.userConfig?.currentTenantIdStr;
  let headers: Record<string, string>;
  try {
    headers = runtime.sign({
      headers: Object.fromEntries(Object.entries({
        Accept: "application/json, text/plain, */*",
        "Content-Type": "application/json",
        "x-eai-xuid": device.xuid,
        "x-eai-env": device.env,
        "x-eai-version": device.versionCode,
        "x-user-agent": device.xua || navigator.userAgent,
        "x-eai-source": "web-eai",
        "x-eai-tenant-id": tenant,
        "x-eai-env-code": device.private_env_code,
        "x-eai-gw-code": device.gw_env_code,
        "YL-Authorization": authorization,
      }).filter(([, value]) => value !== undefined && value !== null).map(([key, value]) => [key, String(value)])),
      params,
      data: null,
    });
  } catch {
    throw new AssistantHttpError("configuration", "助手接口签名失败");
  }

  let url: URL;
  try {
    url = new URL(runtime.url(`${ASSISTANT_ORIGIN}${path}`));
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
    }
  } catch {
    throw new AssistantHttpError("configuration", "助手接口地址不可用");
  }
  if (
    url.origin !== ASSISTANT_ORIGIN || url.username || url.password ||
    !url.pathname.startsWith("/ai/portal/")
  ) {
    throw new AssistantHttpError("configuration", "助手接口地址不匹配");
  }

  const iframeWindow = win as Window & typeof globalThis;
  const controller = new iframeWindow.AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 15_000);
  try {
    let response: Response;
    try {
      response = await abortable(win.fetch(url.href, {
        method: "GET",
        credentials: "include",
        redirect: "error",
        headers,
        signal: controller.signal,
      }), controller.signal);
    } catch (error) {
      if (error instanceof AssistantHttpError) {
        if (error.kind === "timeout") throw new AssistantHttpError("timeout", "助手接口请求超时");
        throw error;
      }
      if (controller.signal.aborted) throw new AssistantHttpError("timeout", "助手接口请求超时");
      throw new AssistantHttpError("network", "助手接口请求失败");
    }
    if (response.status === 401) {
      void response.body?.cancel().catch(() => {});
      throw new AssistantHttpError("unauthorized", "助手登录状态失效", 401, true);
    }
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw new AssistantHttpError("http", `助手接口请求失败（${response.status}）`, response.status);
    }
    let text: string;
    try {
      text = await response.text();
    } catch {
      if (controller.signal.aborted) throw new AssistantHttpError("timeout", "助手接口响应超时");
      throw new AssistantHttpError("network", "助手接口响应中断");
    }
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new AssistantHttpError("protocol", "助手接口返回的不是 JSON", response.status);
    }
    if (json && typeof json === "object" && !Array.isArray(json)) {
      const body = json as Record<string, unknown>;
      const resultCode = Number(body.resultCode);
      if (resultCode === 40401) {
        throw new AssistantHttpError("unauthorized", "助手登录状态失效", 401, true);
      }
      if (Number.isFinite(resultCode) && resultCode !== 0) {
        const message = upstreamMessage(body.resultMsg, "助手接口返回业务失败");
        throw new AssistantHttpError("business", message, response.status);
      }
    }
    return json;
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}
