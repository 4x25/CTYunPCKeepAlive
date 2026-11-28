import dayjs from "dayjs";
import useAssistant from "../hooks/useAssistant";
import { createRunId, logger, normalizeLogValue, type LogContext, type LogValue, type TriggerSource } from "./logger";
import { isElectronClient } from "./env";
import { getCredentialStatus, getCurrentAccountId, loadCredentials } from "./credentials";
import { setTimeout } from "./nativeFunctions";
import { isAssistantHttpReady, sendAssistantMessage } from "./assistant-http";
import { assertAssistantIdentity, readAssistantIdentity } from "./assistant-identity";
import { AssistantHttpError } from "./assistant-response";
import {
  ASSISTANT_ORIGIN,
  ASSISTANT_URL,
  IAM_ORIGIN,
  assistantReturnUrl,
  isAssistantDocument,
} from "./assistant-auth";

export const ASSISTANT_FRAME_ID = "CTYunPCKeepAlive-assistant";
const SESSION_BINDING_KEY = "CTYunPCKeepAlive_ASSISTANT_SESSION";
const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

class AssistantError extends Error {
  cause?: LogValue;

  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = new.target.name;
    if (cause !== undefined) this.cause = normalizeLogValue(cause);
  }
}
class SessionExpiredError extends AssistantError {}
class ManualLoginRequiredError extends AssistantError {}

interface LoginFlight {
  promise: Promise<void>;
  context: LogContext;
  reportFailure: boolean;
  revision?: string;
  submittedDocument?: Document;
  confirmedRevision?: string;
  uncontrolledLogin?: boolean;
  release?: () => void;
  manual?: boolean;
  manualConfirmed?: boolean;
  cancelled?: boolean;
}
let loginFlight: LoginFlight | null = null;
let missionFlight: { promise: Promise<void>; revision?: string } | null = null;
const interactionLocks = new Map<HTMLIFrameElement, number>();
const guardedDocuments = new WeakSet<Document>();

function getFrame() {
  return document.getElementById(ASSISTANT_FRAME_ID) as HTMLIFrameElement | null;
}

function guardInteractions(frame: HTMLIFrameElement, doc: Document) {
  if (guardedDocuments.has(doc)) return;
  guardedDocuments.add(doc);
  const stopManualInput = (event: Event) => {
    if (event.isTrusted && interactionLocks.has(frame)) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  };
  for (const name of ["pointerdown", "pointerup", "click", "keydown", "beforeinput", "submit"]) {
    doc.addEventListener(name, stopManualInput, true);
  }
}

function lockInteractions(frame: HTMLIFrameElement) {
  interactionLocks.set(frame, (interactionLocks.get(frame) || 0) + 1);
  frame.inert = true;
  useAssistant.setState({ busy: true });
  const doc = frame.contentDocument;
  if (doc) {
    (doc.activeElement as HTMLElement | null)?.blur?.();
    guardInteractions(frame, doc);
  }
  return () => {
    const count = (interactionLocks.get(frame) || 1) - 1;
    if (count) interactionLocks.set(frame, count);
    else interactionLocks.delete(frame);
    frame.inert = Boolean(count);
    useAssistant.setState({ busy: interactionLocks.size > 0 });
  };
}

function context(frame: HTMLIFrameElement) {
  const win = frame.contentWindow;
  if (!win || win.location.href === "about:blank") return null;
  const url = new URL(win.location.href);
  if (!isAssistantDocument(url)) throw new AssistantError("助手跳转到了不匹配的登录地址");
  const doc = win.document;
  return doc.readyState === "loading" ? null : { win, doc, url };
}

function visible(element: Element): boolean {
  const win = element.ownerDocument.defaultView!;
  const style = win.getComputedStyle(element);
  return style.display !== "none" && style.visibility !== "hidden" &&
    element.getClientRects().length > 0;
}

function isChat(ctx: NonNullable<ReturnType<typeof context>>): boolean {
  return ctx.url.origin === ASSISTANT_ORIGIN && ctx.url.hash.startsWith("#/aichat") &&
    isAssistantHttpReady(ctx.win);
}

async function waitFor<T>(read: () => T | null | false, message: string, timeout = 45_000): Promise<T> {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = read();
    if (value) return value;
    await delay(200);
  }
  throw new AssistantError(message);
}

function fail(error: unknown): AssistantError {
  const safeError = error instanceof AssistantError ? error : new AssistantError("助手操作失败，请重新尝试", error);
  if (!useAssistant.getState().open) {
    useAssistant.setState({ status: "error", message: safeError.message });
  }
  return safeError;
}

function sessionIdentity(): string | undefined {
  const revision = getCredentialStatus().revision;
  if (revision) return revision;
  const accountId = getCurrentAccountId();
  return accountId ? `account:${accountId}` : undefined;
}

export function cancelManualAssistantLogin() {
  if (loginFlight?.manual) loginFlight.cancelled = true;
  useAssistant.setState({ open: false });
}

export function handleAssistantMessage(event: MessageEvent) {
  const frame = getFrame();
  if (
    !frame || event.source !== frame.contentWindow || event.origin !== IAM_ORIGIN ||
    event.data?.eventType !== "login-success"
  ) return;
  const returnUrl = assistantReturnUrl(event.data?.payload?.returnUrl);
  if (!returnUrl) {
    logger.warn("assistant", "assistant.redirect.rejected", "忽略了不匹配的登录回跳地址");
    return;
  }
  if (loginFlight?.manual) {
    if (loginFlight.cancelled || loginFlight.revision !== sessionIdentity()) return;
    loginFlight.manualConfirmed = true;
  } else if (!loginFlight?.submittedDocument || loginFlight.submittedDocument !== frame.contentDocument) {
    localStorage.removeItem(SESSION_BINDING_KEY);
    if (loginFlight) loginFlight.uncontrolledLogin = true;
    useAssistant.setState({ status: "idle", message: "助手登录已变化，下次任务将重新核验账号" });
    logger.info("assistant", "assistant.account.unbound", "检测到助手手动登录，已失效原账号绑定");
  } else {
    loginFlight.confirmedRevision = loginFlight.revision;
  }
  // 回跳地址携带一次性登录票据，只用于导航，不输出到日志。
  frame.contentWindow!.location.replace(returnUrl);
  logger.debug("assistant", "assistant.sso.redirect", "统一登录成功，正在返回助手");
}

export function styleAssistantFrame() {
  const frame = getFrame();
  if (!frame) return;
  try {
    const ctx = context(frame);
    if (ctx) guardInteractions(frame, ctx.doc);
    if (
      ctx?.url.origin === ASSISTANT_ORIGIN && ctx.url.hash.startsWith("#/login") &&
      !loginFlight
    ) {
      localStorage.removeItem(SESSION_BINDING_KEY);
      useAssistant.setState({ status: "idle", message: "登录状态已失效，任务时将自动重登" });
    }
    if (!ctx || ctx.url.origin !== IAM_ORIGIN || ctx.doc.getElementById("keepalive-login-style")) return;
    const style = ctx.doc.createElement("style");
    style.id = "keepalive-login-style";
    style.textContent = `
      .lo-form { position: fixed !important; inset: 0 !important; overflow: auto; }
      .lgm-main-ct, .lgm-footer { flex-direction: column !important; }
      .lgm-form { border-left: none !important; padding-left: 0 !important; }
      .lgm-title3 { text-align: center !important; }
      .lgm-protocol, .lgm-ssos { margin: 0 !important; position: static !important; }
    `;
    ctx.doc.head.appendChild(style);
  } catch {
    // 导航过程中 document 暂不可用，下一次 load 会重试。
  }
}

function requiresVerification(doc: Document) {
  return Array.from(doc.querySelectorAll(
    'input[autocomplete="one-time-code"], input[placeholder*="验证码"], .geetest_panel, .yidun_popup',
  )).some(visible);
}

export function invalidateAssistantAccount() {
  localStorage.removeItem(SESSION_BINDING_KEY);
  useAssistant.setState({ status: "idle", message: "主站账号已更新，助手将在任务前重新登录" });
  logger.info("assistant", "assistant.account.changed", "主站凭据已更新，助手会话需要重新绑定");
}

/** 使当前助手账号绑定失效；下一次登录检查会走 resetAssistantSession 清理旧认证后再登录。 */
export function invalidateAssistantSession() {
  localStorage.removeItem(SESSION_BINDING_KEY);
  useAssistant.setState({ status: "idle", message: "助手登录状态已失效，任务时将重新登录" });
  logger.warn("assistant", "assistant.session.invalidated", "助手会话已标记失效，下次任务将重新登录");
}

export function handleCredentialFailure() {
  localStorage.removeItem(SESSION_BINDING_KEY);
  const message = "主站凭据加密保存失败，请重新使用账号密码登录主站";
  useAssistant.setState({ status: "error", message });
}

function assertCredentialRevision(revision: string) {
  if (!location.hash.startsWith("#/desktop-list") || sessionIdentity() !== revision) {
    throw new AssistantError("主站账号已变化，本次助手操作已停止");
  }
}

async function submitAssistantLogin(frame: HTMLIFrameElement, doc: Document, revision: string) {
  const url = new URL(doc.location.href);
  if (url.origin !== IAM_ORIGIN || !url.pathname.startsWith("/cloudB/dy/iam/") ||
    !url.hash.startsWith("#/universal/login")) throw new AssistantError("助手登录页面不匹配");
  const credentials = await loadCredentials();
  assertCredentialRevision(revision);
  if (!credentials || credentials.revision !== revision || frame.contentDocument !== doc) {
    throw new AssistantError("登录凭据或助手页面已变化，请重新执行任务");
  }
  const username = doc.querySelector<HTMLInputElement>('input[placeholder="手机号/邮箱/账号名"]');
  const password = doc.querySelector<HTMLInputElement>('input[placeholder="密码"]');
  const button = Array.from(doc.querySelectorAll<HTMLButtonElement>("button")).find(
    (item) => item.textContent?.replace(/\s/g, "") === "安全登录",
  );
  if (!username || !password || !button || button.disabled) throw new AssistantError("助手登录表单尚未就绪");
  const win = doc.defaultView!;
  const setValue = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")!.set!;
  for (const [input, value] of [[username, credentials.username], [password, credentials.password]] as const) {
    setValue.call(input, value);
    input.dispatchEvent(new win.Event("input", { bubbles: true }));
    input.dispatchEvent(new win.Event("change", { bubbles: true }));
  }
  credentials.password = "";
  await delay(200);
  assertCredentialRevision(revision);
  if (frame.contentDocument !== doc) throw new AssistantError("助手登录页面已变化，请重试");
  button.click();
}

async function resetAssistantSession(frame: HTMLIFrameElement) {
  let ctx = context(frame);
  if (!ctx || ctx.url.origin !== ASSISTANT_ORIGIN) {
    frame.src = ASSISTANT_URL;
    ctx = await waitFor(() => {
      const current = context(frame);
      return current?.url.origin === ASSISTANT_ORIGIN ? current : null;
    }, "助手账号切换超时");
  }
  // 与助手官方退出登录流程一致，仅清理认证数据，保留模型及界面设置。
  for (const key of ["skcache", "clientKey", "ssopk", "ylauon"]) ctx.win.localStorage.removeItem(key);
  for (const name of ["YL-Token", "YL-Ssid"]) {
    ctx.doc.cookie = `${name}=; Max-Age=0; Path=/; Domain=.ctyun.cn; Secure`;
  }
  ctx.win.sessionStorage.setItem("logoutTag", "true");
  const previousDocument = ctx.doc;
  ctx.win.location.replace(
    `${IAM_ORIGIN}/cloudB/dy/iam/api/auth/iam/cas/logout?service=${encodeURIComponent(
      `${ASSISTANT_ORIGIN}/chat/#/login`,
    )}`,
  );
  await waitFor(() => {
    const current = context(frame);
    return current?.doc !== previousDocument && current?.url.origin === ASSISTANT_ORIGIN &&
      current.url.hash.startsWith("#/login");
  }, "助手旧会话退出超时");
}

async function loginAssistant(
  refresh: boolean,
  logContext: LogContext,
  expectedRevision: string | undefined,
  onFrame: (frame: HTMLIFrameElement) => void,
) {
  if (!isElectronClient) throw new AssistantError("请在 Electron 客户端中使用云智助手");
  useAssistant.setState({ active: true, status: "checking", message: "检查助手登录状态…" });
  logger.debug("assistant", "assistant.session.check", "检查登录状态，复用常驻页面", logContext);
  const frame = await waitFor(getFrame, "助手页面未创建", 10_000);
  onFrame(frame);
  context(frame);
  const revision = sessionIdentity();
  if (!revision) throw new AssistantError("请先登录天翼云电脑");
  if (expectedRevision && revision !== expectedRevision) throw new AssistantError("主站账号已变化，请重新执行任务");
  const rebinding = localStorage.getItem(SESSION_BINDING_KEY) !== revision;
  let requireControlledLogin = rebinding;
  let manualRecovery = false;
  if (rebinding) {
    logger.info("assistant", "assistant.account.rebind", "主站凭据版本已变化，正在重新绑定助手账号", logContext);
    await resetAssistantSession(frame);
  }
  if (refresh && !rebinding) {
    const previous = frame.contentDocument;
    const current = context(frame);
    if (current?.url.origin === ASSISTANT_ORIGIN && current.url.hash.startsWith("#/aichat")) {
      current.win.location.reload();
      await waitFor(() => frame.contentDocument !== previous, "刷新助手页面超时");
    }
  }
  const end = Date.now() + 45_000;
  const clicked = new WeakSet<Document>();
  const submitted = new WeakSet<Document>();
  let performedLogin = false;
  while (Date.now() < end) {
    assertCredentialRevision(revision);
    if (loginFlight?.uncontrolledLogin) {
      if (manualRecovery) throw new AssistantError("助手登录被其他操作打断，请重试");
      manualRecovery = true;
      requireControlledLogin = true;
      loginFlight.uncontrolledLogin = false;
      loginFlight.submittedDocument = undefined;
      loginFlight.confirmedRevision = undefined;
      await resetAssistantSession(frame);
    }
    const ctx = context(frame);
    if (!ctx) { await delay(200); continue; }
    if (requiresVerification(ctx.doc)) {
      throw new ManualLoginRequiredError("云智助手需要验证码或二次验证，请手动完成登录");
    }
    if (isChat(ctx)) {
      if (requireControlledLogin && loginFlight?.confirmedRevision !== revision) {
        throw new AssistantError("尚未确认本次账号的统一登录，请重试");
      }
      localStorage.setItem(SESSION_BINDING_KEY, revision);
      useAssistant.setState({ status: "ready", message: "", open: false });
      logger[performedLogin ? "info" : "debug"](
        "assistant",
        performedLogin ? "assistant.login.succeeded" : "assistant.session.valid",
        performedLogin ? "账号密码自动登录成功，页面保持常驻" : "登录状态有效",
        logContext,
      );
      return;
    }
    if (ctx.url.origin === ASSISTANT_ORIGIN) {
      if (!ctx.url.hash.startsWith("#/login") && !ctx.url.hash.startsWith("#/aichat")) {
        ctx.win.location.hash = "#/aichat";
      }
      const loginButton = Array.from(ctx.doc.querySelectorAll("button")).find(
        (button) => button.textContent?.trim() === "立即登录" && visible(button),
      );
      if (loginButton && !clicked.has(ctx.doc)) {
        clicked.add(ctx.doc);
        loginButton.click();
        logger.warn("assistant", "assistant.session.expired", "登录状态失效，已进入统一登录流程", logContext);
      }
    } else if (ctx.url.origin === IAM_ORIGIN) {
      styleAssistantFrame();
      const username = ctx.doc.querySelector<HTMLInputElement>('input[placeholder="手机号/邮箱/账号名"]');
      const password = ctx.doc.querySelector<HTMLInputElement>('input[placeholder="密码"]');
      if (username && password && !submitted.has(ctx.doc)) {
        if (!getCredentialStatus().saved) {
          throw new ManualLoginRequiredError("自动登录缺少账号密码，请手动完成云智助手登录");
        }
        submitted.add(ctx.doc);
        if (loginFlight) loginFlight.submittedDocument = ctx.doc;
        useAssistant.setState({ status: "logging-in", message: "正在使用加密凭据自动登录…" });
        await submitAssistantLogin(frame, ctx.doc, revision).catch((error) => {
          throw new ManualLoginRequiredError("自动填表未完成，请手动登录云智助手", error);
        });
        performedLogin = true;
        logger.debug("assistant", "assistant.login.submitted", "已提交统一登录", logContext);
      } else if (submitted.has(ctx.doc)) {
        const error = ctx.doc.querySelector(".el-message--error, .el-form-item__error");
        if (error && visible(error)) throw new ManualLoginRequiredError("自动登录未通过，请手动完成云智助手登录");
      }
    }
    await delay(200);
  }
  const finalContext = context(frame);
  if (finalContext && (
    finalContext.url.origin === IAM_ORIGIN || finalContext.url.hash.startsWith("#/login")
  )) throw new ManualLoginRequiredError("自动登录超时，请手动完成云智助手登录");
  throw new AssistantError("助手页面初始化超时，请重试");
}

async function waitForManualLogin(flight: LoginFlight, reason: ManualLoginRequiredError) {
  const frame = getFrame();
  const revision = flight.revision;
  if (!frame || !revision) throw reason;
  assertCredentialRevision(revision);
  context(frame);
  flight.release?.();
  flight.release = undefined;
  await waitFor(() => {
    assertCredentialRevision(revision);
    return !interactionLocks.has(frame);
  }, "助手仍在处理上一项操作，请稍后重试", 125_000);
  const loginDocument = frame.contentDocument;
  const hadChallenge = Boolean(loginDocument && requiresVerification(loginDocument));
  flight.manual = true;
  useAssistant.setState({
    active: true, open: true, busy: false, status: "manual",
    message: `${reason.message}。请使用当前天翼云电脑账号登录，完成后将自动继续。`,
  });
  logger.warn("assistant", "assistant.login.manual_required", "自动登录需要人工介入", {
    ...flight.context, reason: reason.message,
  });
  let identityRejected = false;
  try {
    while (true) {
      if (flight.cancelled) throw new AssistantError("已取消手动登录");
      assertCredentialRevision(revision);
      const ctx = context(frame);
      if (ctx && isChat(ctx) && !requiresVerification(ctx.doc) && (
        flight.manualConfirmed || flight.confirmedRevision === revision ||
        ctx.doc !== loginDocument || hadChallenge
      )) {
        try {
          assertAssistantIdentity(await readAssistantIdentity(ctx.win));
        } catch (error) {
          if (identityRejected) { await delay(500); continue; }
          identityRejected = true;
          const message = error instanceof Error ? error.message : "无法确认云智助手登录账号";
          useAssistant.setState({ message: `${message}，请重新登录` });
          logger.warn("assistant", "assistant.login.identity_rejected", "人工登录的助手账号与主站不一致", {
            ...flight.context, reason: message,
          });
          await resetAssistantSession(frame);
          continue;
        }
        identityRejected = false;
        assertCredentialRevision(revision);
        localStorage.setItem(SESSION_BINDING_KEY, revision);
        useAssistant.setState({ status: "ready", message: "", open: false });
        logger.info("assistant", "assistant.login.manual_succeeded", "人工登录成功，登录页已自动收起", flight.context);
        return;
      }
      await delay(500);
    }
  } finally {
    flight.manual = false;
    if (loginFlight === flight) useAssistant.setState({ open: false });
  }
}

export function ensureAssistantSession(options: {
  refresh?: boolean;
  runId?: string;
  source?: TriggerSource;
  reportFailure?: boolean;
  /** 等待当前登录检查结束后重新发起一次；用于 401 失效绑定后的强制复位 */
  forceReset?: boolean;
} = {}): Promise<void> {
  if (loginFlight) {
    const revision = sessionIdentity();
    if (loginFlight.revision && revision !== loginFlight.revision) {
      return loginFlight.promise.catch(() => {}).then(() => {
        if (revision) assertCredentialRevision(revision);
        return ensureAssistantSession(options);
      });
    }
    if (options.forceReset) {
      return loginFlight.promise.catch(() => {}).then(() => {
        if (revision) assertCredentialRevision(revision);
        return ensureAssistantSession({ ...options, forceReset: false, refresh: true });
      });
    }
    if (options.reportFailure === false) {
      // A mission joining a background check becomes the reporting boundary.
      loginFlight.reportFailure = false;
      if (options.runId) loginFlight.context.runId = options.runId;
      if (options.source) loginFlight.context.source = options.source;
      logger.debug("assistant", "assistant.session.joined", "任务复用进行中的登录检查", loginFlight.context);
    }
    return loginFlight.promise;
  }
  const sessionRunId = createRunId("assistant");
  const startedAt = Date.now();
  const flight: LoginFlight = {
    promise: Promise.resolve(),
    context: { runId: options.runId ?? sessionRunId, sessionRunId, source: options.source } as LogContext,
    reportFailure: options.reportFailure !== false,
    revision: sessionIdentity(),
    release: undefined as (() => void) | undefined,
  };
  loginFlight = flight;
  flight.promise = Promise.resolve().then(() => loginAssistant(
    Boolean(options.refresh), flight.context, flight.revision,
    (frame) => { flight.release = lockInteractions(frame); },
  ))
    .catch(async (error) => {
      if (error instanceof ManualLoginRequiredError) {
        try {
          return await waitForManualLogin(flight, error);
        } catch (manualError) {
          error = manualError;
        }
      }
      const safeError = fail(error);
      if (flight.reportFailure) {
        logger.error("assistant", "assistant.login.failed", "助手登录检查失败", {
          ...flight.context, durationMs: Date.now() - startedAt, error: safeError,
        });
      }
      throw safeError;
    })
    .finally(() => {
      flight.release?.();
      if (loginFlight === flight) loginFlight = null;
    });
  return flight.promise;
}

function taskContext(frame: HTMLIFrameElement) {
  const ctx = context(frame);
  if (!ctx || !isChat(ctx)) throw new SessionExpiredError("任务期间登录状态失效");
  return ctx;
}

async function sendQuestion(runId: string, revision: string) {
  const frame = getFrame()!;
  const release = lockInteractions(frame);
  try {
    return await sendQuestionLocked(frame, runId, revision);
  } finally {
    release();
  }
}

async function sendQuestionLocked(frame: HTMLIFrameElement, runId: string, revision: string) {
  assertCredentialRevision(revision);
  const ctx = taskContext(frame);
  const question = `${dayjs().format("YYYY年MM月DD日")}新闻`;
  logger.debug("mission", "mission.ai.http.request", "在助手 iframe 中发起 HTTP 对话", { runId });
  try {
    const result = await sendAssistantMessage(ctx.win, question);
    assertCredentialRevision(revision);
    return result;
  } catch (error) {
    assertCredentialRevision(revision);
    if (error instanceof AssistantHttpError) {
      if (error.kind === "unauthorized" && error.retryableAuth) {
        throw new SessionExpiredError("助手 HTTP 鉴权失败，对话尚未被接收", error);
      }
      throw new AssistantError(error.message, error);
    }
    throw new AssistantError("助手 HTTP 对话失败，结果未确认");
  }
}

export function doMission4(options: { source?: TriggerSource } = {}): Promise<void> {
  const revision = sessionIdentity();
  if (missionFlight) {
    if (missionFlight.revision === revision) return missionFlight.promise;
    return missionFlight.promise.catch(() => {}).then(() => {
      if (revision) assertCredentialRevision(revision);
      return doMission4(options);
    });
  }
  const runId = createRunId("ai");
  const started = Date.now();
  const logContext = { runId, source: options.source ?? "manual" };
  let stage = "登录检查";
  logger.info("mission", "mission.ai.started", "AI 对话任务开始", logContext);
  const flight = { promise: Promise.resolve(), revision };
  missionFlight = flight;
  flight.promise = (async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (revision) assertCredentialRevision(revision);
      stage = "登录检查";
      await ensureAssistantSession({ refresh: true, ...logContext, reportFailure: false });
      try {
        stage = "HTTP 对话";
        if (!revision) throw new AssistantError("主站凭据已变化，请重新登录后执行任务");
        const result = await sendQuestion(runId, revision);
        useAssistant.setState({ status: "ready", message: "对话完成 · 页面常驻" });
        logger.info("mission", "mission.ai.completed", "AI HTTP 对话成功", {
          ...logContext, durationMs: Date.now() - started,
          status: result.status, format: result.format, finishReason: result.finishReason,
          replyCharacters: result.text.length, eventCount: result.eventCount,
          conversationId: result.conversationId, messageId: result.messageId,
          confirmation: "已收到有效回复及正常结束标记",
        });
        return;
      } catch (error) {
        if (error instanceof SessionExpiredError && attempt === 0) {
          assertCredentialRevision(revision!);
          localStorage.removeItem(SESSION_BINDING_KEY);
          logger.warn("assistant", "assistant.session.retry", "任务期间登录失效，重新登录后重试一次", { runId });
          continue;
        }
        throw error;
      }
    }
  })().catch((error) => {
    const safeError = fail(error);
    logger.error("mission", "mission.ai.failed", "AI 对话任务未完成", {
      ...logContext, stage, durationMs: Date.now() - started, error: safeError,
    });
    throw safeError;
  }).finally(() => { if (missionFlight === flight) missionFlight = null; });
  return flight.promise;
}
