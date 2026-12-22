import {
  ASSISTANT_ORIGIN, IAM_ORIGIN, isAssistantDocument, ASSISTANT_KEEPALIVE_TIMEOUT_MS, type AssistantKeepaliveParams,
  assistantWebLoginUrl, isAssistantLoginRoute,
  TOKEN_USAGE_PATH, TOKEN_TASKS_PATH, TOKEN_RECEIVE_PATH,
} from "./assistant-auth";
import { isAssistantHttpReady, preventPowerStrategy, requestAssistantJson, sendAssistantMessage } from "./assistant-http";
import { AssistantHttpError, type AssistantChatResult } from "./assistant-response";
import type { Credentials } from "./credentials";

export interface AssistantPageState {
  pageId: string;
  origin: string;
  hash: string;
  sessionReady: boolean;
  chatReady: boolean;
  initializationError?: string;
  verificationRequired: boolean;
  loginEntryReady: boolean;
  loginFormReady: boolean;
  loginError: boolean;
}

export type AssistantPageRequest =
  | { action: "state" }
  | { action: "reload" }
  | { action: "startLogin" }
  | { action: "submitLogin"; credentials: Credentials }
  | { action: "clearSession" }
  | { action: "chat"; question: string }
  | { action: "keepalive"; params: AssistantKeepaliveParams }
  | { action: "json"; path: string; params: Record<string, unknown> };

export interface AssistantPageResults {
  state: AssistantPageState | null;
  reload: void;
  startLogin: boolean;
  submitLogin: "submitted" | "verification-required";
  clearSession: void;
  chat: AssistantChatResult;
  keepalive: true;
  json: unknown;
}

const pageIds = new WeakMap<Document, string>();
const preparingLogin = new WeakSet<Document>();

/** 重建一次登录文档，终止旧页面已开始的本机客户端探测，后续状态轮询保持只读。 */
export function prepareAssistantLogin(win: Window): boolean {
  if (preparingLogin.has(win.document)) return true;
  const url = assistantWebLoginUrl(win.location.href);
  if (!url) return false;
  preparingLogin.add(win.document);
  // hash 变化不会销毁旧页面；先同步更新地址，再 reload 才能清理旧 SDK 的连接和定时器。
  win.history.replaceState(win.history.state, "", url);
  win.location.reload();
  return true;
}

export function assistantPageId(doc: Document): string {
  let id = pageIds.get(doc);
  if (!id) {
    id = crypto.randomUUID();
    pageIds.set(doc, id);
  }
  return id;
}

function visible(element: Element): boolean {
  const win = element.ownerDocument.defaultView!;
  if (win.innerWidth !== 0 || win.innerHeight !== 0) {
    const style = win.getComputedStyle(element);
    return style.display !== "none" && style.visibility !== "hidden" && element.getClientRects().length > 0;
  }
  // 抽屉收起时 iframe 的视口和所有 rect 均为 0，按文档内的样式判断登录按钮及验证控件。
  for (let current: Element | null = element; current; current = current.parentElement) {
    const style = win.getComputedStyle(current);
    if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") return false;
  }
  return true;
}

function loginForm(doc: Document) {
  const username = doc.querySelector<HTMLInputElement>('input[placeholder="手机号/邮箱/账号名"]');
  const password = doc.querySelector<HTMLInputElement>('input[placeholder="密码"]');
  const button = Array.from(doc.querySelectorAll<HTMLButtonElement>("button")).find(
    (item) => item.textContent?.replace(/\s/g, "") === "安全登录",
  );
  return username && password && button && !button.disabled ? { username, password, button } : null;
}

function loginEntry(doc: Document) {
  return Array.from(doc.querySelectorAll("button")).find(
    (item) => item.textContent?.trim() === "立即登录" && visible(item),
  );
}

function requiresVerification(doc: Document, origin: string): boolean {
  const controls = 'input[autocomplete="one-time-code"], input[placeholder*="验证码"], .geetest_panel, .yidun_popup' +
    (origin === IAM_ORIGIN ? ", .fgt-capt-ct" : "");
  if (Array.from(doc.querySelectorAll(controls)).some(visible)) return true;
  // 官方提示可能先于图形验证码组件出现，且提示不一定使用 error 类型。
  return Array.from(doc.querySelectorAll(
    '.el-message, .el-notification, .el-form-item__error, [role="alert"]',
  )).some((element) => visible(element) &&
    /本次登录需要(?:进行)?验证/.test(element.textContent?.replace(/\s/g, "") || ""));
}

export async function readAssistantPage(win: Window): Promise<AssistantPageState | null> {
  if (win.location.href === "about:blank") return null;
  const url = new URL(win.location.href);
  if (!isAssistantDocument(url)) throw new Error("助手跳转到了不匹配的登录地址");
  if (prepareAssistantLogin(win)) return null;
  const doc = win.document;
  if (doc.readyState === "loading") return null;
  let sessionReady = false;
  let chatReady = false;
  let initializationError: string | undefined;
  if (url.origin === ASSISTANT_ORIGIN) {
    try {
      sessionReady = await isAssistantHttpReady(win);
      chatReady = sessionReady && await isAssistantHttpReady(win, { requireModel: true });
    } catch (error) {
      initializationError = error instanceof AssistantHttpError ? error.message : "助手协议初始化失败，请刷新页面";
    }
  }
  if (win.document !== doc || win.location.href !== url.href) return null;
  const error = doc.querySelector(".el-message--error, .el-form-item__error");
  const verificationRequired = requiresVerification(doc, url.origin);
  return {
    pageId: assistantPageId(doc),
    origin: url.origin,
    hash: url.hash.split("?")[0],
    sessionReady, chatReady,
    ...(initializationError ? { initializationError } : {}),
    verificationRequired,
    loginEntryReady: url.origin === ASSISTANT_ORIGIN && Boolean(loginEntry(doc)),
    loginFormReady: !verificationRequired && url.origin === IAM_ORIGIN &&
      isAssistantLoginRoute(url.hash) && Boolean(loginForm(doc)),
    loginError: Boolean(error && visible(error)),
  };
}

export function styleAssistantLogin(win: Window) {
  const doc = win.document;
  if (win.location.origin !== IAM_ORIGIN || doc.getElementById("keepalive-login-style")) return;
  const style = doc.createElement("style");
  style.id = "keepalive-login-style";
  style.textContent = `
    .lo-form { position: fixed !important; inset: 0 !important; overflow: auto; }
    .lgm-main-ct, .lgm-footer { flex-direction: column !important; }
    .lgm-form { border-left: none !important; padding-left: 0 !important; }
    .lgm-title3 { text-align: center !important; }
    .lgm-protocol, .lgm-ssos { margin: 0 !important; position: static !important; }
  `;
  doc.head.appendChild(style);
}

/** 浏览器接收端与 Electron 直接通道共用的页面操作。 */
export async function executeAssistantPage(win: Window, request: AssistantPageRequest): Promise<unknown> {
  const state = await readAssistantPage(win);
  if (request.action === "state") return state;
  if (!state) throw new Error("助手页面尚未就绪");
  const doc = win.document;
  switch (request.action) {
    case "reload":
      win.location.reload();
      return;
    case "startLogin": {
      if (state.origin !== ASSISTANT_ORIGIN) throw new Error("助手登录入口不匹配");
      const button = loginEntry(doc);
      button?.click();
      return Boolean(button);
    }
    case "submitLogin": {
      if (state.verificationRequired) return "verification-required";
      if (!state.loginFormReady) throw new Error("助手登录表单尚未就绪");
      const form = loginForm(doc)!;
      const { username, password } = request.credentials;
      if (typeof username !== "string" || !username || username.length > 320 ||
        typeof password !== "string" || !password || password.length > 4096) {
        throw new Error("助手登录凭据格式无效");
      }
      const pageWindow = win as Window & typeof globalThis;
      const setValue = Object.getOwnPropertyDescriptor(pageWindow.HTMLInputElement.prototype, "value")!.set!;
      for (const [input, value] of [[form.username, username], [form.password, password]] as const) {
        setValue.call(input, value);
        input.dispatchEvent(new pageWindow.Event("input", { bubbles: true }));
        input.dispatchEvent(new pageWindow.Event("change", { bubbles: true }));
      }
      request.credentials.password = "";
      form.button.click();
      return "submitted";
    }
    case "clearSession":
      if (state.origin !== ASSISTANT_ORIGIN) throw new Error("助手退出页面不匹配");
      for (const key of ["skcache", "clientKey", "ssopk", "ylauon"]) win.localStorage.removeItem(key);
      for (const name of ["YL-Token", "YL-Ssid"]) {
        doc.cookie = `${name}=; Max-Age=0; Path=/; Domain=.ctyun.cn; Secure`;
      }
      win.sessionStorage.setItem("logoutTag", "true");
      return;
    case "chat":
      if (!state.sessionReady) throw new AssistantHttpError("unauthorized", "助手登录状态已失效", 401, true);
      if (!state.chatReady) throw new AssistantHttpError("configuration", "助手云端模型尚未就绪");
      if (typeof request.question !== "string" || !request.question || request.question.length > 10_000) {
        throw new Error("助手对话参数无效");
      }
      return sendAssistantMessage(win, request.question);
    case "keepalive": {
      const params = request.params;
      if (state.origin !== ASSISTANT_ORIGIN || !params ||
        typeof params.desktopUuid !== "string" || !params.desktopUuid.trim() || params.desktopUuid.length > 256 ||
        typeof params.desktopName !== "string" || !params.desktopName.trim() || params.desktopName.length > 1024 ||
        !Number.isSafeInteger(params.deadline) || params.deadline > Date.now() + ASSISTANT_KEEPALIVE_TIMEOUT_MS) {
        throw new AssistantHttpError("configuration", "助手保活请求参数异常");
      }
      if (params.deadline <= Date.now()) throw new AssistantHttpError("timeout", "助手保活超时");
      if (!state.sessionReady || state.verificationRequired) {
        throw new AssistantHttpError("unauthorized", "请先完成云智助手登录");
      }
      return preventPowerStrategy(win, params);
    }
    case "json":
      if (state.origin !== ASSISTANT_ORIGIN ||
        ![TOKEN_USAGE_PATH, TOKEN_TASKS_PATH, TOKEN_RECEIVE_PATH].includes(request.path) ||
        !request.params || typeof request.params !== "object" || Array.isArray(request.params)) {
        throw new Error("助手接口参数不匹配");
      }
      return requestAssistantJson(win, request.path, request.params);
  }
}
