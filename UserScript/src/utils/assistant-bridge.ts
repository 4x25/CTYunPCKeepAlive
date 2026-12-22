import {
  ASSISTANT_FRAME_ID, ASSISTANT_ORIGIN, IAM_ORIGIN, MAIN_ORIGIN,
  assistantReturnUrl, isAssistantDocument, isAssistantLoginRoute,
} from "./assistant-auth";
import {
  assistantPageId, executeAssistantPage, prepareAssistantLogin, styleAssistantLogin,
  type AssistantPageRequest, type AssistantPageResults,
} from "./assistant-page";
import { AssistantHttpError, type AssistantHttpErrorKind } from "./assistant-response";

const CHANNEL = "CTYunPCKeepAlive:assistant:v1";
export const ASSISTANT_CREDENTIAL_CHANNEL = "CTYunPCKeepAlive:assistant-credential-capture:v1";
export interface AssistantCredentialMessage {
  channel: typeof ASSISTANT_CREDENTIAL_CHANNEL;
  type: "ready" | "candidate" | "cancel" | "invalidate";
  pageId: string;
  challenge: string;
  attempt?: number;
  wrappedKey?: string;
  iv?: string;
  ciphertext?: string;
}
const clients = new WeakMap<HTMLIFrameElement, AssistantFrameClient>();
const actions = new Set(["state", "reload", "startLogin", "submitLogin", "clearSession", "chat", "json", "keepalive"]);

interface BridgeError {
  message: string;
  kind?: AssistantHttpErrorKind;
  status?: number;
  retryableAuth?: boolean;
}

function serializeError(error: unknown): BridgeError {
  if (error instanceof AssistantHttpError) {
    return { message: error.message, kind: error.kind, status: error.status, retryableAuth: error.retryableAuth };
  }
  return { message: error instanceof Error ? error.message : "助手页面操作失败" };
}

/** 使用独立监听器，与官方 login-success 和其他消息处理器共同工作。 */
export function installAssistantReceiver(
  win: Window,
  receiveCredential?: (message: AssistantCredentialMessage) => void,
): () => void {
  if (!isAssistantDocument(new URL(win.location.href)) || win.parent === win || win.name !== ASSISTANT_FRAME_ID) {
    return () => {};
  }
  if (prepareAssistantLogin(win)) return () => {};
  const pageId = assistantPageId(win.document);
  const requests = new Map<string, Promise<unknown>>();
  let credentialCapture: {
    challenge: string;
    publicKey: CryptoKey;
    attempt: number;
    submitting: boolean;
    requestStarted: boolean;
    errorClearObserved: boolean;
  } | undefined;
  let receiverDisposed = false;
  let armGeneration = 0;
  let pendingArmChallenge: string | undefined;
  type LoginForm = NonNullable<ReturnType<typeof loginForm>>;
  type PendingSubmission = {
    form: LoginForm;
    username: string;
    password: string;
    usernameReadOnly: boolean;
    passwordReadOnly: boolean;
    timer: number;
  };
  let pendingSubmission: PendingSubmission | undefined;
  const encodeBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
  const decodeBase64 = (text: string) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
  const postCredential = (message: AssistantCredentialMessage) => {
    if (receiveCredential) receiveCredential(message);
    else win.parent.postMessage(message, MAIN_ORIGIN);
  };
  const loginForm = () => {
    if (win.location.origin !== IAM_ORIGIN || !isAssistantLoginRoute(win.location.hash)) return null;
    const username = win.document.querySelector<HTMLInputElement>('input[placeholder="手机号/邮箱/账号名"]');
    const password = win.document.querySelector<HTMLInputElement>('input[placeholder="密码"]');
    const button = Array.from(win.document.querySelectorAll<HTMLButtonElement>("button")).find(
      (item) => item.textContent?.replace(/\s/g, "") === "安全登录",
    );
    return username && password && button && !button.disabled ? { username, password, button } : null;
  };
  const postCandidate = async (
    usernameValue: string,
    password: string,
    capture: NonNullable<typeof credentialCapture>,
    attempt: number,
  ): Promise<boolean> => {
    const username = usernameValue.trim();
    if (!username || !password || username.length > 320 || password.length > 4096) return false;
    const aesKey = await win.crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]);
    const rawKey = await win.crypto.subtle.exportKey("raw", aesKey);
    const iv = win.crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await win.crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(capture.challenge) },
      aesKey, new TextEncoder().encode(JSON.stringify({ username, password })),
    );
    const wrappedKey = await win.crypto.subtle.encrypt({ name: "RSA-OAEP" }, capture.publicKey, rawKey);
    if (receiverDisposed || credentialCapture !== capture || capture.attempt !== attempt) return false;
    postCredential({
      channel: ASSISTANT_CREDENTIAL_CHANNEL,
      type: "candidate",
      pageId,
      challenge: capture.challenge,
      attempt,
      wrappedKey: encodeBase64(new Uint8Array(wrappedKey)),
      iv: encodeBase64(iv),
      ciphertext: encodeBase64(new Uint8Array(ciphertext)),
    });
    return true;
  };
  const hasVisibleLoginError = () => {
    const error = win.document.querySelector(".el-message--error, .el-form-item__error");
    if (!error) return false;
    const rects = typeof error.getClientRects === "function" ? error.getClientRects().length : 1;
    const style = win.getComputedStyle?.(error);
    return rects > 0 && style?.display !== "none" && style?.visibility !== "hidden";
  };
  const restorePendingForm = (pending: PendingSubmission) => {
    pending.form.username.readOnly = pending.usernameReadOnly;
    pending.form.password.readOnly = pending.passwordReadOnly;
    pending.username = "";
    pending.password = "";
  };
  const cancelPendingSubmission = () => {
    const pending = pendingSubmission;
    if (!pending) return;
    pendingSubmission = undefined;
    win.clearTimeout(pending.timer);
    restorePendingForm(pending);
  };
  const submitCapturedCredentials = (
    form: LoginForm,
    capture: NonNullable<typeof credentialCapture>,
    username: string,
    password: string,
    usernameReadOnly: boolean,
    passwordReadOnly: boolean,
  ) => {
    capture.submitting = true;
    capture.requestStarted = false;
    capture.errorClearObserved = !hasVisibleLoginError();
    capture.attempt++;
    const attempt = capture.attempt;
    postCredential({
      channel: ASSISTANT_CREDENTIAL_CHANNEL, type: "invalidate", pageId,
      challenge: capture.challenge, attempt,
    });
    form.username.readOnly = true;
    form.password.readOnly = true;
    void postCandidate(username, password, capture, attempt).catch(() => false).then(() => {
      form.username.readOnly = usernameReadOnly;
      form.password.readOnly = passwordReadOnly;
      if (!receiverDisposed && credentialCapture === capture && capture.attempt === attempt &&
        loginForm()?.button === form.button) {
        const nativeForm = (form.button as HTMLButtonElement).form;
        if (nativeForm && !nativeForm.checkValidity()) {
          capture.requestStarted = false;
          capture.submitting = false;
          return;
        }
        capture.requestStarted = true;
        form.button.click();
      }
    });
  };
  const resumePendingSubmission = (pending: PendingSubmission, capture?: typeof credentialCapture) => {
    if (pendingSubmission !== pending) return;
    pendingSubmission = undefined;
    win.clearTimeout(pending.timer);
    if (capture) {
      const { form, username, password, usernameReadOnly, passwordReadOnly } = pending;
      submitCapturedCredentials(form, capture, username, password, usernameReadOnly, passwordReadOnly);
      pending.username = "";
      pending.password = "";
      return;
    }
    restorePendingForm(pending);
    if (loginForm()?.button === pending.form.button) pending.form.button.click();
  };
  const submitWithCapture = (event: Event) => {
    if (!event.isTrusted) return;
    const form = loginForm();
    const target = event.target as Element | null;
    const isSubmit = (event.type === "click" && target?.closest?.("button") === form?.button) ||
      (event.type === "keydown" && (event as KeyboardEvent).key === "Enter" &&
        (target === form?.username || target === form?.password));
    if (!form || !isSubmit) return;
    const username = form.username.value;
    const password = form.password.value;
    const capture = credentialCapture;
    if (!capture && (!username.trim() || !password || username.length > 320 || password.length > 4096)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (pendingSubmission) return;
    if (!capture) {
      const pending: PendingSubmission = {
        form, username, password,
        usernameReadOnly: form.username.readOnly,
        passwordReadOnly: form.password.readOnly,
        timer: 0,
      };
      form.username.readOnly = true;
      form.password.readOnly = true;
      pendingSubmission = pending;
      pending.timer = win.setTimeout(() => resumePendingSubmission(pending, credentialCapture), 5_000);
      return;
    }
    if (capture.submitting) {
      if (hasVisibleLoginError() && capture.errorClearObserved) {
        // 官方拒绝凭据后可在同一页面直接重试；新尝试使旧候选失效。
        capture.submitting = false;
      } else {
        return;
      }
    }
    submitCapturedCredentials(form, capture, username, password, form.username.readOnly, form.password.readOnly);
  };
  const invalidateEditedCandidate = (event: Event) => {
    const target = event.target;
    if (!event.isTrusted || !credentialCapture ||
      (target !== loginForm()?.username && target !== loginForm()?.password)) return;
    const capture = credentialCapture;
    if (capture.submitting && !capture.requestStarted) capture.submitting = false;
    capture.attempt++;
    postCredential({
      channel: ASSISTANT_CREDENTIAL_CHANNEL, type: "invalidate", pageId,
      challenge: capture.challenge, attempt: capture.attempt,
    });
  };
  const MutationObserverConstructor = (win as unknown as { MutationObserver?: typeof MutationObserver }).MutationObserver;
  const errorObserver = typeof MutationObserverConstructor === "function" && win.document.documentElement
    ? new MutationObserverConstructor(() => {
      if (credentialCapture?.submitting && credentialCapture.requestStarted && !hasVisibleLoginError()) {
        credentialCapture.errorClearObserved = true;
      }
    })
    : undefined;
  errorObserver?.observe(win.document.documentElement, {
    subtree: true, childList: true, characterData: true, attributes: true,
  });
  const onCredentialMessage = (event: MessageEvent) => {
    if (event.origin !== MAIN_ORIGIN || event.source !== win.parent) return;
    const data = event.data;
    if (data?.channel !== ASSISTANT_CREDENTIAL_CHANNEL ||
      (data.pageId !== pageId && !(data.type === "clear" && data.challenge === ""))) return;
    if (data.type === "clear") {
      if (data.challenge === "") {
        armGeneration++;
        pendingArmChallenge = undefined;
        cancelPendingSubmission();
        credentialCapture = undefined;
      } else {
        const pendingArmMatches = pendingArmChallenge === data.challenge;
        const captureMatches = credentialCapture?.challenge === data.challenge;
        if (pendingArmMatches) {
          armGeneration++;
          pendingArmChallenge = undefined;
        }
        if (pendingArmMatches || captureMatches) cancelPendingSubmission();
        if (captureMatches) {
          credentialCapture = undefined;
        }
      }
      return;
    }
    if (win.location.origin !== IAM_ORIGIN || !isAssistantLoginRoute(win.location.hash) ||
      typeof data.challenge !== "string") return;
    if (data.type !== "arm" || data.challenge.length > 0x100 ||
      typeof data.publicKey !== "string" || data.publicKey.length > 2048) return;
    if (!win.crypto?.subtle) return;
    let publicKeyData: Uint8Array;
    try { publicKeyData = decodeBase64(data.publicKey); } catch { return; }
    const generation = ++armGeneration;
    pendingArmChallenge = data.challenge;
    void win.crypto.subtle.importKey(
      "spki", publicKeyData as unknown as BufferSource, { name: "RSA-OAEP", hash: "SHA-256" }, false, ["encrypt"],
    ).then((publicKey) => {
      if (!receiverDisposed && generation === armGeneration && pendingArmChallenge === data.challenge &&
        win.location.origin === IAM_ORIGIN && isAssistantLoginRoute(win.location.hash) &&
        assistantPageId(win.document) === pageId) {
        pendingArmChallenge = undefined;
        credentialCapture = {
          challenge: data.challenge, publicKey, attempt: 0, submitting: false,
          requestStarted: false, errorClearObserved: true,
        };
        postCredential({
          channel: ASSISTANT_CREDENTIAL_CHANNEL, type: "ready", pageId, challenge: data.challenge,
        });
        if (pendingSubmission) resumePendingSubmission(pendingSubmission, credentialCapture);
      }
    }).catch(() => {
      if (generation === armGeneration && pendingArmChallenge === data.challenge) pendingArmChallenge = undefined;
    });
  };
  win.addEventListener("message", onCredentialMessage);
  const canCaptureCredentials = typeof win.document.addEventListener === "function";
  if (canCaptureCredentials) {
    win.document.addEventListener("click", submitWithCapture, true);
    win.document.addEventListener("keydown", submitWithCapture, true);
    win.document.addEventListener("input", invalidateEditedCandidate, true);
  }
  const onMessage = (event: MessageEvent) => {
    if (event.origin !== MAIN_ORIGIN || event.source !== win.parent) return;
    const data = event.data;
    if (data?.channel !== CHANNEL || data.type !== "request" || typeof data.requestId !== "string" ||
      !actions.has(data.request?.action)) return;
    const request = data.request as AssistantPageRequest;
    if (request.action !== "state" && data.pageId !== pageId) return;
    let result = requests.get(data.requestId);
    if (!result) {
      result = Promise.resolve().then(() => executeAssistantPage(win, request));
      requests.set(data.requestId, result);
      // 只缓存本页面最近的回执；重复消息不会重复提交同一操作。
      void result.finally(() => {
        if (requests.size > 128) requests.delete(requests.keys().next().value!);
      }).catch(() => {});
    }
    void result.then(
      (value) => win.parent.postMessage({ channel: CHANNEL, type: "response", requestId: data.requestId, pageId, value }, MAIN_ORIGIN),
      (error) => win.parent.postMessage({ channel: CHANNEL, type: "response", requestId: data.requestId, pageId, error: serializeError(error) }, MAIN_ORIGIN),
    );
  };
  const onRouteChange = () => {
    if (win.location.origin === IAM_ORIGIN && isAssistantLoginRoute(win.location.hash)) return;
    armGeneration++;
    pendingArmChallenge = undefined;
    cancelPendingSubmission();
    credentialCapture = undefined;
  };
  win.addEventListener("hashchange", onRouteChange);
  win.addEventListener("popstate", onRouteChange);
  win.addEventListener("message", onMessage);
  styleAssistantLogin(win);
  return () => {
    receiverDisposed = true;
    armGeneration++;
    pendingArmChallenge = undefined;
    cancelPendingSubmission();
    credentialCapture = undefined;
    errorObserver?.disconnect();
    win.removeEventListener("hashchange", onRouteChange);
    win.removeEventListener("popstate", onRouteChange);
    win.removeEventListener("message", onCredentialMessage);
    win.removeEventListener("message", onMessage);
    if (canCaptureCredentials) {
      win.document.removeEventListener("click", submitWithCapture, true);
      win.document.removeEventListener("keydown", submitWithCapture, true);
      win.document.removeEventListener("input", invalidateEditedCandidate, true);
    }
  };
}

interface PendingRequest {
  action: AssistantPageRequest["action"];
  pageId?: string;
  origin?: string;
  generation: number;
  complete: (value: unknown, error?: Error) => void;
}

export class AssistantFrameClient {
  onCredential?: (message: AssistantCredentialMessage) => void;
  private frame: HTMLIFrameElement;
  private direct: boolean;
  private current?: { pageId: string; origin: string };
  private pending = new Map<string, PendingRequest>();
  private disposed = false;
  private generation = 0;
  private confirmedGeneration = -1;
  private loadCheck?: Promise<void>;
  private receiverDocument?: Document;
  private stopReceiver?: () => void;

  constructor(frame: HTMLIFrameElement, direct: boolean) {
    this.frame = frame;
    this.direct = direct;
    if (!direct) {
      window.addEventListener("message", this.onMessage);
      frame.addEventListener("load", this.onLoad);
    }
  }

  get pageId(): string | undefined {
    if (!this.direct) return this.current?.pageId;
    const doc = this.frame.contentDocument;
    return doc ? assistantPageId(doc) : undefined;
  }

  private onMessage = (event: MessageEvent) => {
    if (event.source !== this.frame.contentWindow || ![ASSISTANT_ORIGIN, IAM_ORIGIN].includes(event.origin)) return;
    const data = event.data;
    if (data?.channel !== CHANNEL || data.type !== "response" || typeof data.pageId !== "string") return;
    const pending = this.pending.get(data.requestId);
    if (!pending || (pending.pageId && pending.pageId !== data.pageId) ||
      (pending.origin && pending.origin !== event.origin)) return;
    if (pending.pageId && this.loadCheck) {
      void this.loadCheck.then(() => this.onMessage(event));
      return;
    }
    if (!pending.pageId && !data.error) {
      if (pending.generation !== this.generation) {
        pending.complete(null);
        return;
      }
      for (const previous of this.pending.values()) {
        if (previous.pageId && previous.pageId !== data.pageId) this.completeNavigation(previous);
      }
      this.current = { pageId: data.pageId, origin: event.origin };
      this.confirmedGeneration = this.generation;
    }
    const failure = data.error as BridgeError | undefined;
    let error: Error | undefined;
    if (failure) {
      error = failure.kind
        ? new AssistantHttpError(failure.kind, failure.message, failure.status, failure.retryableAuth)
        : new Error(failure.message);
    }
    pending.complete(data.value, error);
  };

  private completeNavigation(pending: PendingRequest) {
    // 点击官方登录入口本来就会导航；下一轮状态检查继续跟踪统一登录页。
    if (pending.action === "startLogin") pending.complete(true);
    else if (pending.action === "reload") pending.complete(undefined);
    else pending.complete(null, new AssistantHttpError("network", "助手页面已变化，操作结果未确认"));
  }

  private onLoad = () => {
    const generation = ++this.generation;
    for (const pending of this.pending.values()) {
      if (pending.action === "state") pending.complete(null);
    }
    // document-body 接收端可能早于 load 就绪；核对页面 ID 后再决定哪些请求已经失效。
    const check = this.call({ action: "state" }).then(() => {
      if (this.generation === generation && this.confirmedGeneration !== generation) this.invalidate();
    }).finally(() => {
      if (this.loadCheck === check) this.loadCheck = undefined;
    });
    this.loadCheck = check;
    void check.catch(() => {});
  };

  private invalidate = () => {
    this.generation++;
    this.current = undefined;
    for (const pending of this.pending.values()) {
      this.completeNavigation(pending);
    }
  };

  async call<R extends AssistantPageRequest>(
    request: R,
    expectedPageId?: string,
  ): Promise<AssistantPageResults[R["action"]]> {
    if (this.disposed) throw new Error("助手页面已关闭");
    if (this.direct) {
      const win = this.frame.contentWindow;
      if (!win) throw new Error("助手页面尚未就绪");
      if (this.receiverDocument !== win.document) {
        this.stopReceiver?.();
        this.receiverDocument = win.document;
        // 直接通道的监听器属于主站执行环境，使用本地回调保留凭据消息的来源边界。
        this.stopReceiver = installAssistantReceiver(win, (message) => {
          if (this.receiverDocument === win.document && win.location.origin === IAM_ORIGIN) {
            this.onCredential?.(message);
          }
        });
      }
      if (expectedPageId && this.pageId !== expectedPageId) throw new Error("助手页面已变化，请重试");
      return await executeAssistantPage(win, request) as AssistantPageResults[R["action"]];
    }
    const stateRequest = request.action === "state";
    const target = this.current;
    if (!stateRequest && (!target || (expectedPageId && expectedPageId !== target.pageId))) {
      throw new Error("助手页面已变化，请重试");
    }
    const requestId = crypto.randomUUID();
    const timeoutMs = stateRequest ? 1_000 : request.action === "chat" ? 125_000 :
      request.action === "keepalive" ? request.params.deadline - Date.now() : 20_000;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) throw new AssistantHttpError("timeout", "助手保活超时");
    const result = await new Promise<unknown>((resolve, reject) => {
      const complete = (value: unknown, error?: Error) => {
        clearTimeout(timer);
        this.pending.delete(requestId);
        if (error && !stateRequest) reject(error);
        else resolve(error ? null : value);
      };
      const timer = setTimeout(() => complete(null, new AssistantHttpError(
        "timeout", "助手消息响应超时，操作结果未确认",
      )), timeoutMs);
      this.pending.set(requestId, {
        action: request.action, pageId: stateRequest ? undefined : target!.pageId,
        origin: stateRequest ? undefined : target!.origin, generation: this.generation, complete,
      });
      try {
        // 状态探测只携带协议与请求 ID，用于发现跨域跳转后的页面；业务指令始终指定精确 origin。
        this.frame.contentWindow?.postMessage({
          channel: CHANNEL, type: "request", requestId,
          pageId: stateRequest ? undefined : target!.pageId, request,
        }, stateRequest ? "*" : target!.origin);
      } catch {
        complete(null, new AssistantHttpError("network", "助手消息发送失败，操作结果未确认"));
      }
    });
    return result as AssistantPageResults[R["action"]];
  }

  navigate(url: string) {
    const checked = assistantReturnUrl(url);
    if (!checked) throw new Error("助手跳转地址不匹配");
    if (this.direct) this.frame.contentWindow!.location.replace(checked);
    else {
      this.invalidate();
      this.frame.src = checked;
    }
  }

  async reload() {
    if (this.direct) this.frame.contentWindow!.location.reload();
    else await this.call({ action: "reload" });
  }

  dispose() {
    this.disposed = true;
    this.stopReceiver?.();
    this.stopReceiver = undefined;
    this.receiverDocument = undefined;
    this.invalidate();
    if (!this.direct) {
      window.removeEventListener("message", this.onMessage);
      this.frame.removeEventListener("load", this.onLoad);
    }
  }
}

export function assistantFrameClient(frame: HTMLIFrameElement, direct: boolean): AssistantFrameClient {
  let client = clients.get(frame);
  if (!client) {
    client = new AssistantFrameClient(frame, direct);
    clients.set(frame, client);
  }
  return client;
}

export function disposeAssistantFrame(frame: HTMLIFrameElement) {
  clients.get(frame)?.dispose();
  clients.delete(frame);
}
