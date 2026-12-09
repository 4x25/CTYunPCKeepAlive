import dayjs from "dayjs";
import useAssistant from "../hooks/useAssistant";
import { createRunId, logger, normalizeLogValue, type LogContext, type LogValue, type TriggerSource } from "./logger";
import { isElectronClient } from "./env";
import { getCredentialStatus, getCurrentAccountId, loadCredentials } from "./credentials";
import { setTimeout } from "./nativeFunctions";
import { assertAssistantIdentity } from "./assistant-identity";
import { AssistantHttpError } from "./assistant-response";
import { assistantFrameClient, disposeAssistantFrame } from "./assistant-bridge";
import { styleAssistantLogin, type AssistantPageState } from "./assistant-page";
import {
  ASSISTANT_FRAME_ID,
  ASSISTANT_ORIGIN,
  ASSISTANT_URL,
  IAM_ORIGIN,
  assistantReturnUrl,
  isAssistantWorkspace,
} from "./assistant-auth";

export { ASSISTANT_FRAME_ID } from "./assistant-auth";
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
  submittedPageId?: string;
  confirmedRevision?: string;
  uncontrolledLogin?: boolean;
  release?: () => void;
  manual?: boolean;
  manualValidated?: boolean;
  cancelled?: boolean;
}
let loginFlight: LoginFlight | null = null;
let missionFlight: { promise: Promise<void>; revision?: string } | null = null;
const interactionLocks = new Map<HTMLIFrameElement, number>();
const guardedDocuments = new WeakSet<Document>();
let manualCheckGeneration = 0;
let manualCheck: { frame: HTMLIFrameElement; revision: string; promise: Promise<boolean> } | null = null;

function getFrame() {
  return document.getElementById(ASSISTANT_FRAME_ID) as HTMLIFrameElement | null;
}

function client(frame: HTMLIFrameElement) {
  return assistantFrameClient(frame, isElectronClient);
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
  const doc = isElectronClient ? frame.contentDocument : null;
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

async function context(frame: HTMLIFrameElement) {
  const state = await client(frame).call({ action: "state" });
  if (state?.initializationError) throw new AssistantError(state.initializationError);
  return state;
}

function isSessionReady(ctx: AssistantPageState): boolean {
  return ctx.sessionReady;
}

async function waitFor<T>(read: () => T | null | false | Promise<T | null | false>, message: string, timeout = 45_000): Promise<T> {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await read();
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
  manualCheckGeneration++;
  if (loginFlight?.manual) loginFlight.cancelled = true;
  useAssistant.setState({ open: false });
}

async function confirmManualLogin(frame: HTMLIFrameElement, revision: string): Promise<boolean> {
  assertCredentialRevision(revision);
  if (interactionLocks.has(frame)) return false;
  if (manualCheck?.frame === frame && manualCheck.revision === revision) return manualCheck.promise;
  const generation = manualCheckGeneration;
  const flight = loginFlight;
  const check = { frame, revision, promise: Promise.resolve(false) };
  check.promise = (async () => {
    const ctx = await client(frame).call({ action: "state" });
    if (!ctx || !isSessionReady(ctx) || ctx.verificationRequired) return false;
    assertAssistantIdentity(await client(frame).call({ action: "identity" }, ctx.pageId));
    assertCredentialRevision(revision);
    if (generation !== manualCheckGeneration || loginFlight !== flight ||
      flight?.cancelled || client(frame).pageId !== ctx.pageId) return false;
    if (!useAssistant.getState().open && !useAssistant.getState().debugOpen) return false;
    localStorage.setItem(SESSION_BINDING_KEY, revision);
    if (flight?.manual) flight.manualValidated = true;
    useAssistant.setState({ status: "ready", message: "", open: false, debugOpen: false });
    logger.info("assistant", "assistant.login.manual_succeeded", "人工登录成功，登录页已自动收起", flight?.context);
    return true;
  })().catch((error) => {
    if (generation !== manualCheckGeneration || loginFlight !== flight || flight?.cancelled) return false;
    throw error;
  }).finally(() => { if (manualCheck === check) manualCheck = null; });
  manualCheck = check;
  return check.promise;
}

/** 抽屉中的“我已登录”与自动检测共用身份校验，单次检查也可识别同一页面恢复的会话。 */
export async function checkAssistantLogin(): Promise<boolean> {
  const frame = getFrame();
  const revision = sessionIdentity();
  if (!frame || !revision) throw new AssistantError("请先登录天翼云电脑并打开助手");
  const ready = await confirmManualLogin(frame, revision);
  if (!ready && (useAssistant.getState().open || useAssistant.getState().debugOpen)) {
    useAssistant.setState({ message: "尚未检测到登录成功，请完成登录后再试" });
  }
  return ready;
}

/** 手动刷新当前 iframe；接收端无响应时回到助手入口，让用户恢复登录页面。 */
export async function refreshAssistantFrame(): Promise<void> {
  const frame = getFrame();
  if (!frame) throw new AssistantError("助手页面尚未创建");
  manualCheckGeneration++;
  const release = lockInteractions(frame);
  try {
    const ctx = await client(frame).call({ action: "state" });
    if (ctx) await client(frame).reload();
    else client(frame).navigate(ASSISTANT_URL);
  } finally {
    release();
  }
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
  } else if (!loginFlight?.submittedPageId || loginFlight.submittedPageId !== client(frame).pageId) {
    localStorage.removeItem(SESSION_BINDING_KEY);
    if (loginFlight) loginFlight.uncontrolledLogin = true;
    useAssistant.setState({ status: "idle", message: "助手登录已变化，下次任务将重新核验账号" });
    logger.info("assistant", "assistant.account.unbound", "检测到助手手动登录，已失效原账号绑定");
  } else {
    loginFlight.confirmedRevision = loginFlight.revision;
  }
  // 回跳地址携带一次性登录票据，只用于导航，不输出到日志。
  client(frame).navigate(returnUrl);
  logger.debug("assistant", "assistant.sso.redirect", "统一登录成功，正在返回助手");
}

export async function styleAssistantFrame() {
  const frame = getFrame();
  if (!frame) return;
  try {
    const ctx = await context(frame);
    if (ctx && isElectronClient) {
      guardInteractions(frame, frame.contentDocument!);
      styleAssistantLogin(frame.contentWindow!);
    }
    if (
      ctx?.origin === ASSISTANT_ORIGIN && ctx.hash.startsWith("#/login") &&
      !loginFlight
    ) {
      localStorage.removeItem(SESSION_BINDING_KEY);
      useAssistant.setState({ status: "idle", message: "登录状态已失效，任务时将自动重登" });
    }
  } catch {
    // 导航过程中 document 暂不可用，下一次 load 会重试。
  }
}

export function releaseAssistantFrame() {
  const frame = getFrame();
  if (frame) disposeAssistantFrame(frame);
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

async function submitAssistantLogin(frame: HTMLIFrameElement, pageId: string, revision: string) {
  const credentials = await loadCredentials();
  assertCredentialRevision(revision);
  if (!credentials || credentials.revision !== revision || client(frame).pageId !== pageId) {
    throw new AssistantError("登录凭据或助手页面已变化，请重新执行任务");
  }
  try {
    return await client(frame).call({ action: "submitLogin", credentials }, pageId);
  } finally {
    credentials.password = "";
  }
}

async function resetAssistantSession(frame: HTMLIFrameElement, revision: string) {
  let ctx = await context(frame);
  assertCredentialRevision(revision);
  if (!ctx || ctx.origin !== ASSISTANT_ORIGIN) {
    frame.src = ASSISTANT_URL;
    ctx = await waitFor(async () => {
      assertCredentialRevision(revision);
      const current = await context(frame);
      return current?.origin === ASSISTANT_ORIGIN ? current : null;
    }, "助手账号切换超时");
  }
  assertCredentialRevision(revision);
  await client(frame).call({ action: "clearSession" }, ctx.pageId);
  assertCredentialRevision(revision);
  const previousPageId = ctx.pageId;
  client(frame).navigate(
    `${IAM_ORIGIN}/cloudB/dy/iam/api/auth/iam/cas/logout?service=${encodeURIComponent(
      `${ASSISTANT_ORIGIN}/chat/#/login`,
    )}`,
  );
  await waitFor(async () => {
    assertCredentialRevision(revision);
    const current = await context(frame);
    return current?.pageId !== previousPageId && current?.origin === ASSISTANT_ORIGIN &&
      current.hash.startsWith("#/login");
  }, "助手旧会话退出超时");
}

async function loginAssistant(
  refresh: boolean,
  retryInitialization: boolean,
  logContext: LogContext,
  expectedRevision: string | undefined,
  onFrame: (frame: HTMLIFrameElement) => void,
) {
  useAssistant.setState({ active: true, status: "checking", message: "检查助手登录状态…" });
  logger.debug("assistant", "assistant.session.check", "检查登录状态，复用常驻页面", logContext);
  const frame = await waitFor(getFrame, "助手页面未创建", 10_000);
  onFrame(frame);
  const initial = await client(frame).call({ action: "state" });
  const recovering = Boolean(initial?.initializationError && (refresh || retryInitialization));
  if (initial?.initializationError && !recovering) throw new AssistantError(initial.initializationError);
  const revision = sessionIdentity();
  if (!revision) throw new AssistantError("请先登录天翼云电脑");
  if (expectedRevision && revision !== expectedRevision) throw new AssistantError("主站账号已变化，请重新执行任务");
  const rebinding = localStorage.getItem(SESSION_BINDING_KEY) !== revision;
  if (recovering) {
    await client(frame).reload();
    await waitFor(async () => {
      assertCredentialRevision(revision);
      const next = await client(frame).call({ action: "state" });
      if (!next || next.pageId === initial!.pageId) return null;
      if (next.initializationError) throw new AssistantError(next.initializationError);
      return next;
    }, "刷新助手页面超时");
  }
  let requireControlledLogin = rebinding;
  let manualRecovery = false;
  if (rebinding) {
    logger.info("assistant", "assistant.account.rebind", "主站凭据版本已变化，正在重新绑定助手账号", logContext);
    await resetAssistantSession(frame, revision);
  }
  if (refresh && !rebinding && !recovering) {
    const current = await context(frame);
    assertCredentialRevision(revision);
    if (current?.origin === ASSISTANT_ORIGIN && isAssistantWorkspace(current.hash)) {
      await client(frame).reload();
      await waitFor(async () => {
        const next = await context(frame);
        return next && next.pageId !== current.pageId;
      }, "刷新助手页面超时");
    }
  }
  const startedAt = Date.now();
  const end = startedAt + 45_000;
  const clicked = new Set<string>();
  const submitted = new Set<string>();
  let performedLogin = false;
  const observed: { state: AssistantPageState | null } = { state: null };
  let lastStep = "";
  let lastPageId: string | undefined;
  let unavailableResponses = 0;
  const progress = (ctx: AssistantPageState | null) => {
    if (ctx) observed.state = ctx;
    else unavailableResponses++;
    const confirmed = loginFlight?.confirmedRevision === revision;
    const step = !ctx ? "等待助手页面响应"
      : isSessionReady(ctx) ? "核验助手会话"
      : confirmed ? "等待助手恢复登录态"
      : ctx.origin === IAM_ORIGIN
        ? submitted.has(ctx.pageId) ? "等待统一登录成功回跳"
          : ctx.loginFormReady ? "提交账号密码" : "等待统一登录表单"
        : clicked.has(ctx.pageId) ? "等待进入统一登录页"
          : ctx.loginEntryReady ? "点击助手登录入口" : "等待助手登录入口";
    if (step !== lastStep || ctx?.pageId !== lastPageId) {
      lastStep = step;
      lastPageId = ctx?.pageId;
      logger.debug("assistant", "assistant.login.progress", step, {
        ...logContext, step, durationMs: Date.now() - startedAt,
        origin: ctx?.origin, route: ctx?.hash,
        loginEntryReady: ctx?.loginEntryReady, loginFormReady: ctx?.loginFormReady,
        loginConfirmed: confirmed,
      });
    }
  };
  while (Date.now() < end) {
    assertCredentialRevision(revision);
    if (loginFlight?.uncontrolledLogin) {
      if (manualRecovery) throw new AssistantError("助手登录被其他操作打断，请重试");
      manualRecovery = true;
      requireControlledLogin = true;
      loginFlight.uncontrolledLogin = false;
      loginFlight.submittedPageId = undefined;
      loginFlight.confirmedRevision = undefined;
      await resetAssistantSession(frame, revision);
    }
    const ctx = await context(frame);
    assertCredentialRevision(revision);
    progress(ctx);
    if (!ctx) { await delay(200); continue; }
    if (ctx.verificationRequired) {
      throw new ManualLoginRequiredError("云智助手需要验证码或二次验证，请手动完成登录");
    }
    if (isSessionReady(ctx)) {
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
    // 统一登录已确认后，助手会短暂显示登录页再完成票据交换；此时再次点击会打断回跳。
    if (loginFlight?.confirmedRevision === revision) {
      await delay(200);
      continue;
    }
    if (ctx.origin === ASSISTANT_ORIGIN) {
      if (!clicked.has(ctx.pageId) && await client(frame).call({ action: "startLogin" }, ctx.pageId)) {
        clicked.add(ctx.pageId);
        logger.warn("assistant", "assistant.session.expired", "登录状态失效，已进入统一登录流程", logContext);
      }
    } else if (ctx.origin === IAM_ORIGIN) {
      if (isElectronClient) styleAssistantLogin(frame.contentWindow!);
      if (ctx.loginFormReady && !submitted.has(ctx.pageId)) {
        if (!getCredentialStatus().saved) {
          throw new ManualLoginRequiredError("自动登录缺少账号密码，请手动完成云智助手登录");
        }
        submitted.add(ctx.pageId);
        if (loginFlight) loginFlight.submittedPageId = ctx.pageId;
        useAssistant.setState({ status: "logging-in", message: "正在使用加密凭据自动登录…" });
        const result = await submitAssistantLogin(frame, ctx.pageId, revision).catch((error) => {
          throw new ManualLoginRequiredError("自动填表未完成，请手动登录云智助手", error);
        });
        if (result === "verification-required") {
          submitted.delete(ctx.pageId);
          if (loginFlight?.submittedPageId === ctx.pageId) loginFlight.submittedPageId = undefined;
          throw new ManualLoginRequiredError("云智助手需要验证码或二次验证，请手动完成登录");
        }
        performedLogin = true;
        logger.debug("assistant", "assistant.login.submitted", "已提交统一登录", logContext);
      } else if (submitted.has(ctx.pageId) && ctx.loginError) {
        throw new ManualLoginRequiredError("自动登录未通过，请手动完成云智助手登录");
      }
    }
    await delay(200);
  }
  const finalContext = await context(frame);
  progress(finalContext);
  logger.warn("assistant", "assistant.login.timeout", `自动登录超时：${lastStep}`, {
    ...logContext, step: lastStep, durationMs: Date.now() - startedAt,
    origin: observed.state?.origin, route: observed.state?.hash,
    loginEntryReady: observed.state?.loginEntryReady, loginFormReady: observed.state?.loginFormReady,
    loginError: observed.state?.loginError, verificationRequired: observed.state?.verificationRequired,
    loginEntryClicks: clicked.size, loginSubmissions: submitted.size,
    loginConfirmed: loginFlight?.confirmedRevision === revision,
    pageResponding: Boolean(finalContext), unavailableResponses,
  });
  if (finalContext && (
    finalContext.origin === IAM_ORIGIN || finalContext.hash.startsWith("#/login")
  )) throw new ManualLoginRequiredError(`自动登录超时（${lastStep}），请手动完成云智助手登录`);
  throw new AssistantError(`助手页面初始化超时（${lastStep}），请重试`);
}

async function waitForManualLogin(flight: LoginFlight, reason: ManualLoginRequiredError) {
  if (flight.cancelled) throw new AssistantError("已取消手动登录");
  const frame = getFrame();
  const revision = flight.revision;
  if (!frame || !revision) throw reason;
  assertCredentialRevision(revision);
  await client(frame).call({ action: "state" });
  if (flight.cancelled) throw new AssistantError("已取消手动登录");
  flight.release?.();
  flight.release = undefined;
  await waitFor(() => {
    if (flight.cancelled) throw new AssistantError("已取消手动登录");
    assertCredentialRevision(revision);
    return !interactionLocks.has(frame);
  }, "助手仍在处理上一项操作，请稍后重试", 125_000);
  if (flight.cancelled) throw new AssistantError("已取消手动登录");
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
      if (flight.manualValidated) return;
      const ctx = await client(frame).call({ action: "state" });
      assertCredentialRevision(revision);
      if (ctx && isSessionReady(ctx) && !ctx.verificationRequired) {
        try {
          if (!await confirmManualLogin(frame, revision)) { await delay(500); continue; }
        } catch (error) {
          if (identityRejected) { await delay(500); continue; }
          identityRejected = true;
          const message = error instanceof Error ? error.message : "无法确认云智助手登录账号";
          useAssistant.setState({ message: `${message}，请重新登录` });
          logger.warn("assistant", "assistant.login.identity_rejected", "人工登录的助手账号与主站不一致", {
            ...flight.context, reason: message,
          });
          assertCredentialRevision(revision);
          await resetAssistantSession(frame, revision);
          continue;
        }
        identityRejected = false;
        assertCredentialRevision(revision);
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
  /** 用户主动打开登录抽屉，直接进入人工登录与自动检测。 */
  manual?: boolean;
  refresh?: boolean;
  runId?: string;
  source?: TriggerSource;
  reportFailure?: boolean;
  /** 用户主动刷新时，允许重载此前初始化失败的文档一次。 */
  retryInitialization?: boolean;
  /** 等待当前登录检查结束后重新发起一次；用于 401 失效绑定后的强制复位 */
  forceReset?: boolean;
} = {}): Promise<void> {
  if (options.manual) {
    useAssistant.setState({
      active: true, open: true, debugOpen: false,
      message: "请使用当前天翼云电脑账号登录，完成后将自动继续。",
    });
  }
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
    manual: Boolean(options.manual),
    release: undefined as (() => void) | undefined,
  };
  loginFlight = flight;
  flight.promise = Promise.resolve().then(async () => {
    if (options.manual) {
      await waitFor(() => {
        if (flight.cancelled) throw new AssistantError("已取消手动登录");
        return getFrame();
      }, "助手页面未创建", 10_000);
      throw new ManualLoginRequiredError("请手动登录云智助手");
    }
    return loginAssistant(
      Boolean(options.refresh), Boolean(options.retryInitialization), flight.context, flight.revision,
      (frame) => { flight.release = lockInteractions(frame); },
    );
  })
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

async function taskContext(frame: HTMLIFrameElement) {
  return waitFor(async () => {
    const ctx = await context(frame);
    if (!ctx || !isSessionReady(ctx)) throw new SessionExpiredError("任务期间登录状态失效");
    return ctx.chatReady ? ctx : null;
  }, "助手云端模型加载超时，请稍后重试");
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
  const ctx = await taskContext(frame);
  assertCredentialRevision(revision);
  const question = `${dayjs().format("YYYY年MM月DD日")}新闻`;
  logger.debug("mission", "mission.ai.http.request", "在助手 iframe 中发起 HTTP 对话", { runId });
  try {
    const result = await client(frame).call({ action: "chat", question }, ctx.pageId);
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

export async function requestAssistantFrameJson(path: string, params: Record<string, unknown> = {}) {
  const revision = sessionIdentity();
  if (!revision) throw new AssistantError("请先登录天翼云电脑");
  assertCredentialRevision(revision);
  const frame = getFrame();
  if (!frame) throw new AssistantError("助手页面尚未创建");
  const ctx = await context(frame);
  if (!ctx) throw new AssistantError("助手页面尚未就绪");
  assertCredentialRevision(revision);
  try {
    return await client(frame).call({ action: "json", path, params }, ctx.pageId);
  } finally {
    assertCredentialRevision(revision);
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
