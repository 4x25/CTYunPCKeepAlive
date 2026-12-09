import {
  ASSISTANT_FRAME_ID, ASSISTANT_ORIGIN, IAM_ORIGIN, MAIN_ORIGIN,
  assistantReturnUrl, isAssistantDocument,
} from "./assistant-auth";
import {
  assistantPageId, executeAssistantPage, prepareAssistantLogin, styleAssistantLogin,
  type AssistantPageRequest, type AssistantPageResults,
} from "./assistant-page";
import { AssistantHttpError, type AssistantHttpErrorKind } from "./assistant-response";

const CHANNEL = "CTYunPCKeepAlive:assistant:v1";
const clients = new WeakMap<HTMLIFrameElement, AssistantFrameClient>();
const actions = new Set(["state", "reload", "startLogin", "submitLogin", "clearSession", "identity", "chat", "json"]);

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
export function installAssistantReceiver(win: Window): () => void {
  if (!isAssistantDocument(new URL(win.location.href)) || win.parent === win || win.name !== ASSISTANT_FRAME_ID) {
    return () => {};
  }
  if (prepareAssistantLogin(win)) return () => {};
  const pageId = assistantPageId(win.document);
  const requests = new Map<string, Promise<unknown>>();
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
  win.addEventListener("message", onMessage);
  styleAssistantLogin(win);
  return () => win.removeEventListener("message", onMessage);
}

interface PendingRequest {
  action: AssistantPageRequest["action"];
  pageId?: string;
  origin?: string;
  generation: number;
  complete: (value: unknown, error?: Error) => void;
}

export class AssistantFrameClient {
  private frame: HTMLIFrameElement;
  private direct: boolean;
  private current?: { pageId: string; origin: string };
  private pending = new Map<string, PendingRequest>();
  private disposed = false;
  private generation = 0;
  private confirmedGeneration = -1;
  private loadCheck?: Promise<void>;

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
      if (expectedPageId && this.pageId !== expectedPageId) throw new Error("助手页面已变化，请重试");
      return await executeAssistantPage(win, request) as AssistantPageResults[R["action"]];
    }
    const stateRequest = request.action === "state";
    const target = this.current;
    if (!stateRequest && (!target || (expectedPageId && expectedPageId !== target.pageId))) {
      throw new Error("助手页面已变化，请重试");
    }
    const requestId = crypto.randomUUID();
    const timeoutMs = stateRequest ? 1_000 : request.action === "chat" ? 125_000 : 20_000;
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
