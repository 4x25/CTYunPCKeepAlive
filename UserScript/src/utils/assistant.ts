import dayjs from "dayjs";
import useAssistant from "../hooks/useAssistant";
import { createRunId, logger, normalizeLogValue, type LogContext, type LogValue, type TriggerSource } from "./logger";
import { isElectronClient } from "./env";
import {
  getCredentialStatus, getCurrentAccountId, loadCredentials, prepareAssistantCredentials, type Credentials,
} from "./credentials";
import { clearTimeout, setTimeout } from "./nativeFunctions";
import { AssistantHttpError } from "./assistant-response";
import {
  ASSISTANT_CREDENTIAL_CHANNEL, assistantFrameClient, disposeAssistantFrame, type AssistantCredentialMessage,
} from "./assistant-bridge";
import { styleAssistantLogin, type AssistantPageRequest, type AssistantPageState } from "./assistant-page";
import {
  ASSISTANT_FRAME_ID,
  ASSISTANT_ORIGIN,
  ASSISTANT_URL,
  type AssistantKeepaliveParams,
  IAM_ORIGIN,
  assistantReturnUrl,
  isAssistantWorkspace,
} from "./assistant-auth";

export { ASSISTANT_FRAME_ID } from "./assistant-auth";
const SESSION_BINDING_KEY = "CTYunPCKeepAlive_ASSISTANT_SESSION";
const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const MANUAL_CREDENTIAL_TTL = 120_000;

interface CredentialCapture {
  pageId: string;
  challenge: string;
  revision: string;
  generation: number;
  flight: LoginFlight;
  privateKey: CryptoKey;
  expiresAt: number;
  ready: boolean;
  processing: boolean;
  attempt: number;
  closing: boolean;
  timer: ReturnType<typeof setTimeout>;
}

interface PreparedAssistantCredential {
  pageId: string;
  challenge: string;
  attempt: number;
  commit: () => boolean;
  expiresAt: number;
}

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
  generation: number;
  context: LogContext;
  reportFailure: boolean;
  revision?: string;
  submittedPageId?: string;
  confirmedRevision?: string;
  returningFromSSO?: boolean;
  silent?: boolean;
  forceReset?: boolean;
  release?: () => void;
  manual?: boolean;
  finishManual?: () => void;
  sessionReady?: boolean;
  credentialCandidatePageId?: string;
  saveOnReady?: PreparedAssistantCredential;
  cancelled?: boolean;
}
let accountGeneration = 0;
let loginFlight: LoginFlight | null = null;
let manualCheck: { flight: LoginFlight | null; explicit: boolean; controller: AbortController; promise: Promise<boolean> } | undefined;
let verifiedPage: { pageId: string; revision: string } | undefined;
let pendingSSO: { frame: HTMLIFrameElement; revision: string } | undefined;
let missionFlight: { promise: Promise<void>; revision?: string; generation: number } | null = null;
const interactionLocks = new Map<HTMLIFrameElement, number>();
const pageRequests = new Set<Promise<unknown>>();
const guardedDocuments = new WeakSet<Document>();
const credentialCaptures = new WeakMap<HTMLIFrameElement, CredentialCapture>();
const credentialArms = new WeakMap<HTMLIFrameElement, Promise<void>>();

const encodeBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const decodeBase64 = (text: string) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));

function clearCredentialCapture(frame: HTMLIFrameElement | null, challenge?: string, invalidateAttempt = true) {
  if (!frame) return;
  const capture = credentialCaptures.get(frame);
  if (!capture) {
    try {
      frame.contentWindow?.postMessage({
        channel: ASSISTANT_CREDENTIAL_CHANNEL, type: "clear", pageId: "", challenge: "",
      }, IAM_ORIGIN);
    } catch { /* 导航期间 iframe 可能已经不可访问。 */ }
    return;
  }
  if (challenge && capture.challenge !== challenge) return;
  const flight = capture.flight;
  const preserveLateCandidate = !invalidateAttempt && flight.sessionReady && !flight.cancelled &&
    flight.revision === capture.revision && verifiedPage?.revision === capture.revision;
  if (invalidateAttempt) {
    capture.attempt++;
    capture.processing = false;
  } else if (preserveLateCandidate) {
    capture.closing = true;
  }
  if (invalidateAttempt && flight?.revision === capture.revision && flight.saveOnReady?.challenge === capture.challenge) {
    flight.saveOnReady = undefined;
  }
  if (!preserveLateCandidate) {
    clearTimeout(capture.timer);
    credentialCaptures.delete(frame);
  }
  try {
    frame.contentWindow?.postMessage({
      channel: ASSISTANT_CREDENTIAL_CHANNEL, type: "clear", pageId: capture.pageId, challenge: capture.challenge,
    }, IAM_ORIGIN);
  } catch { /* 导航期间 iframe 可能已经不可访问。 */ }
}

async function armAssistantCredentialCapture(frame: HTMLIFrameElement, pageId: string, revision: string) {
  const previous = credentialCaptures.get(frame);
  if (previous?.pageId === pageId && previous.revision === revision && !previous.closing && Date.now() < previous.expiresAt) return;
  if (previous) clearCredentialCapture(frame);
  const generation = accountGeneration;
  const pair = await crypto.subtle.generateKey({
    name: "RSA-OAEP", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256",
  }, false, ["encrypt", "decrypt"]);
  if (loginFlight?.cancelled || !loginFlight?.manual || loginFlight.revision !== revision ||
    generation !== accountGeneration || client(frame).pageId !== pageId || !useAssistant.getState().open) return;
  const challenge = crypto.randomUUID();
  const capture: CredentialCapture = {
    pageId, challenge, revision, generation, flight: loginFlight!, privateKey: pair.privateKey,
    expiresAt: Date.now() + MANUAL_CREDENTIAL_TTL, ready: false, processing: false, attempt: 0, closing: false,
    timer: undefined as unknown as ReturnType<typeof setTimeout>,
  };
  capture.timer = setTimeout(() => clearCredentialCapture(frame, challenge), MANUAL_CREDENTIAL_TTL);
  (capture.timer as unknown as { unref?: () => void }).unref?.();
  credentialCaptures.set(frame, capture);
  const publicKey = await crypto.subtle.exportKey("spki", pair.publicKey);
  if (credentialCaptures.get(frame) !== capture || client(frame).pageId !== pageId) {
    clearCredentialCapture(frame, challenge);
    return;
  }
  frame.contentWindow?.postMessage({
    channel: ASSISTANT_CREDENTIAL_CHANNEL, type: "arm", pageId, challenge,
    publicKey: encodeBase64(new Uint8Array(publicKey)),
  }, IAM_ORIGIN);
}

function requestCredentialCapture(frame: HTMLIFrameElement, pageId: string, revision: string) {
  const previous = credentialArms.get(frame);
  if (previous) return previous;
  const pending = armAssistantCredentialCapture(frame, pageId, revision).catch(() => {});
  credentialArms.set(frame, pending);
  void pending.finally(() => {
    if (credentialArms.get(frame) === pending) credentialArms.delete(frame);
  }).catch(() => {});
  return pending;
}

async function receiveCredentialCandidate(frame: HTMLIFrameElement, data: AssistantCredentialMessage) {
  if (data?.channel !== ASSISTANT_CREDENTIAL_CHANNEL) return;
  const capture = credentialCaptures.get(frame);
  if (!capture || data.pageId !== capture.pageId || data.challenge !== capture.challenge) return;
  const flight = capture.flight;
  const completed = flight.sessionReady && !flight.cancelled && flight.revision === capture.revision &&
    verifiedPage?.revision === capture.revision && client(frame).pageId === verifiedPage.pageId;
  if (capture.closing && data.type !== "candidate") return;
  if (client(frame).pageId && client(frame).pageId !== capture.pageId && !completed) {
    clearCredentialCapture(frame, capture.challenge);
    return;
  }
  if (data.type === "cancel") {
    clearCredentialCapture(frame, capture.challenge);
    return;
  }
  if (data.type === "invalidate") {
    if (!Number.isSafeInteger(data.attempt) || data.attempt! <= capture.attempt) return;
    capture.attempt = data.attempt!;
    capture.processing = false;
    if (flight?.revision === capture.revision && flight.saveOnReady?.challenge === capture.challenge) {
      flight.saveOnReady = undefined;
    }
    return;
  }
  if (data.type === "ready" && !capture.closing) {
    capture.ready = true;
    return;
  }
  if (data.type !== "candidate" || !Number.isSafeInteger(data.attempt) || data.attempt !== capture.attempt ||
    !capture.ready || capture.processing || Date.now() >= capture.expiresAt ||
    flight.cancelled || flight.revision !== capture.revision || (!completed && (loginFlight !== flight || !flight.manual)) ||
    accountGeneration !== capture.generation || typeof data.wrappedKey !== "string" || data.wrappedKey.length > 1024 ||
    typeof data.iv !== "string" || data.iv.length > 32 || typeof data.ciphertext !== "string" || data.ciphertext.length > 65_536) return;
  capture.processing = true;
  const revision = capture.revision;
  const attempt = capture.attempt;
  flight.credentialCandidatePageId = capture.pageId;
  flight.saveOnReady = undefined;
  const canUseAttempt = () => capture.attempt === attempt && !flight.cancelled &&
    flight.generation === accountGeneration && flight.revision === revision && sessionIdentity() === revision &&
    ((loginFlight === flight && flight.manual) ||
      (flight.sessionReady && verifiedPage?.revision === revision && verifiedPage.pageId === client(frame).pageId));
  let credentials: Credentials | undefined;
  try {
    const rawKey = await crypto.subtle.decrypt({ name: "RSA-OAEP" }, capture.privateKey, decodeBase64(data.wrappedKey));
    const key = await crypto.subtle.importKey("raw", rawKey, { name: "AES-GCM" }, false, ["decrypt"]);
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: decodeBase64(data.iv), additionalData: new TextEncoder().encode(capture.challenge) },
      key, decodeBase64(data.ciphertext),
    );
    credentials = JSON.parse(new TextDecoder().decode(plaintext)) as Credentials;
    if (!credentials || typeof credentials.username !== "string" || !credentials.username.trim() ||
      credentials.username.length > 320 || typeof credentials.password !== "string" || !credentials.password ||
      credentials.password.length > 4096 || accountGeneration !== capture.generation || !capture.ready || !canUseAttempt()) return;
    const commit = await prepareAssistantCredentials(credentials);
    if (accountGeneration !== capture.generation || Date.now() >= capture.expiresAt || !canUseAttempt()) return;
    const prepared = { pageId: capture.pageId, challenge: capture.challenge, attempt, commit, expiresAt: capture.expiresAt };
    flight.saveOnReady = prepared;
    flight.credentialCandidatePageId = undefined;
    if (flight.sessionReady) {
      // 加密晚于登录完成时，重新确认当前文档仍已登录且无需验证。
      const ctx = await client(frame).call({ action: "state" }).catch(() => null);
      commitPreparedAssistantCredentials(frame, flight, prepared, ctx);
    }
  } catch {
    if (canUseAttempt()) {
      logger.warn("assistant", "credentials.assistant.prepare.failed", "云智助手登录凭据准备失败，当前登录仍可继续");
    }
  } finally {
    if (credentials && typeof credentials === "object" && typeof credentials.password === "string") {
      credentials.password = "";
    }
    if (capture.attempt === attempt) capture.processing = false;
    if (flight.credentialCandidatePageId === capture.pageId) {
      flight.credentialCandidatePageId = undefined;
    }
  }
}

function commitPreparedAssistantCredentials(
  frame: HTMLIFrameElement,
  flight: LoginFlight,
  prepared: PreparedAssistantCredential,
  ctx: AssistantPageState | null,
) {
  if (flight.saveOnReady !== prepared) return;
  flight.saveOnReady = undefined;
  const revision = flight.revision;
  const capture = credentialCaptures.get(frame);
  if (!ctx || !isSessionReady(ctx) || ctx.pageId !== verifiedPage?.pageId || client(frame).pageId !== ctx.pageId ||
    !revision || flight.cancelled || !flight.sessionReady || flight.generation !== accountGeneration ||
    !location.hash.startsWith("#/desktop-list") || sessionIdentity() !== revision || verifiedPage.revision !== revision ||
    !capture || capture.challenge !== prepared.challenge || capture.attempt !== prepared.attempt ||
    Date.now() >= prepared.expiresAt) return;
  try {
    if (prepared.commit()) logger.info("assistant", "credentials.assistant.saved", "云智助手密码登录凭据已在主站加密保存");
    else logger.warn("assistant", "credentials.assistant.save.stale", "登录状态已变化，云智助手凭据未保存");
  } catch {
    logger.warn("assistant", "credentials.assistant.save.failed", "云智助手凭据加密保存失败，当前登录仍可继续");
  }
}

function getFrame() {
  return document.getElementById(ASSISTANT_FRAME_ID) as HTMLIFrameElement | null;
}

function client(frame: HTMLIFrameElement) {
  const bridge = assistantFrameClient(frame, isElectronClient);
  if (isElectronClient) bridge.onCredential = (message) => { void receiveCredentialCandidate(frame, message); };
  return bridge;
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
  return ctx.sessionReady && !ctx.verificationRequired;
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

function bindAssistantPage(frame: HTMLIFrameElement, ctx: AssistantPageState, revision: string) {
  assertCredentialRevision(revision);
  localStorage.setItem(SESSION_BINDING_KEY, revision);
  verifiedPage = { pageId: ctx.pageId, revision };
  if (!loginFlight) return;
  loginFlight.sessionReady = true;
  if (loginFlight.saveOnReady) commitPreparedAssistantCredentials(frame, loginFlight, loginFlight.saveOnReady, ctx);
}

function assertVerifiedPage(pageId: string, revision: string) {
  assertCredentialRevision(revision);
  if (verifiedPage?.pageId !== pageId || verifiedPage.revision !== revision) {
    throw new AssistantError("助手页面已变化，请重新登录");
  }
}

function stopManualCheck() {
  manualCheck?.controller.abort();
  manualCheck = undefined;
}

export function cancelManualAssistantLogin() {
  stopManualCheck();
  pendingSSO = undefined;
  clearCredentialCapture(getFrame());
  if (loginFlight?.manual) {
    loginFlight.cancelled = true;
    loginFlight.saveOnReady = undefined;
    loginFlight.finishManual?.();
  }
  useAssistant.setState({ open: false, debugOpen: false });
}

export function closeAssistantDrawer() {
  if (useAssistant.getState().open) return cancelManualAssistantLogin();
  stopManualCheck();
  useAssistant.setState({ debugOpen: false });
}

async function readManualState(frame: HTMLIFrameElement, explicit: boolean, current: () => boolean, signal: AbortSignal) {
  const bridge = client(frame);
  const ctx = await bridge.call({ action: "state" });
  // 工作台已打开但 SDK 没有恢复时，手动操作可重建一次文档。保留登录表单和验证现场。
  if (!explicit || !ctx || ctx.sessionReady || ctx.verificationRequired || ctx.loginFormReady ||
    ctx.origin !== ASSISTANT_ORIGIN || !isAssistantWorkspace(ctx.hash) ||
    (ctx.loginEntryReady && !ctx.initializationError) || !current() || bridge.pageId !== ctx.pageId) return ctx;
  useAssistant.setState({ message: "正在重新加载云智助手工作台并检查登录状态…" });
  // Electron 发起重载后立即返回。用新文档的 load 唤醒检查，定时器只负责兜底超时。
  await new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      frame.removeEventListener("load", finish);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, 5_000);
    frame.addEventListener("load", finish);
    signal.addEventListener("abort", finish);
    void bridge.reload().catch(finish);
  });
  if (!current()) return null;
  const next = await bridge.call({ action: "state" });
  return next?.pageId !== ctx.pageId ? next : null;
}

function checkManualLogin(frame: HTMLIFrameElement, revision: string, explicit: boolean): Promise<boolean> {
  const flight = loginFlight;
  if (interactionLocks.has(frame) || (flight && !flight.finishManual)) return Promise.resolve(false);
  // 点击可以抢先发起新探测；连点和后续轮询共用同一结果。
  if (manualCheck?.flight === flight && (!explicit || manualCheck.explicit)) {
    return manualCheck.promise;
  }
  stopManualCheck();
  const check = { flight, explicit, controller: new AbortController(), promise: Promise.resolve(false) };
  manualCheck = check;
  const { signal } = check.controller;
  const current = () => manualCheck === check && loginFlight === flight && !flight?.cancelled &&
    getFrame() === frame && !interactionLocks.has(frame) &&
    (useAssistant.getState().open || useAssistant.getState().debugOpen) &&
    location.hash.startsWith("#/desktop-list") && sessionIdentity() === revision;
  const run = async () => {
    assertCredentialRevision(revision);
    if (!current()) return false;
    let ctx = await readManualState(frame, explicit, current, signal).catch(() => null);
    if (!current()) return false;
    // 保存密码前再检查一次，所有异步检查通过后才同步绑定页面、提交密文并收起抽屉。
    if (flight?.saveOnReady && ctx && isSessionReady(ctx) && client(frame).pageId === ctx.pageId) {
      const pageId = ctx.pageId;
      ctx = await client(frame).call({ action: "state" }).catch(() => null);
      if (!current() || (ctx && ctx.pageId !== pageId)) return false;
    }
    if (ctx?.verificationRequired) clearCredentialCapture(frame);
    else if (flight && ctx?.origin === IAM_ORIGIN && ctx.loginFormReady) requestCredentialCapture(frame, ctx.pageId, revision);
    if (!ctx || ctx.pageId !== client(frame).pageId || !isSessionReady(ctx)) {
      if (explicit) {
        const message = ctx?.verificationRequired ? "请先完成验证码或二次验证。"
          : !ctx || ctx.initializationError ? "助手页面暂时无法读取登录状态，请点「刷新」后重试。"
          : "尚未检测到登录成功，请完成登录后再试。";
        useAssistant.setState({ message });
      }
      return false;
    }
    bindAssistantPage(frame, ctx, revision);
    useAssistant.setState({ status: "ready", message: "", open: false, debugOpen: false });
    logger.info("assistant", "assistant.login.manual_succeeded", "人工登录成功，登录页已自动收起", flight?.context);
    flight?.finishManual?.();
    return true;
  };
  const cancelled = new Promise<false>((resolve) => signal.addEventListener("abort", () => resolve(false), { once: true }));
  check.promise = Promise.race([run(), cancelled]).finally(() => {
    if (manualCheck === check) manualCheck = undefined;
  });
  return check.promise;
}

/** 「我已登录」直接唤醒原任务，不依赖下一轮定时检测。 */
export function checkAssistantLogin(): Promise<boolean> {
  const frame = getFrame();
  const revision = sessionIdentity();
  if (!frame || !revision) return Promise.reject(new AssistantError("请先登录天翼云电脑并打开助手"));
  if (loginFlight && loginFlight.revision !== revision) return Promise.resolve(false);
  return checkManualLogin(frame, revision, true);
}

/** 手动刷新当前 iframe；接收端无响应时回到助手入口，让用户恢复登录页面。 */
export async function refreshAssistantFrame(): Promise<void> {
  const frame = getFrame();
  if (!frame) throw new AssistantError("助手页面尚未创建");
  stopManualCheck();
  clearCredentialCapture(frame);
  if (loginFlight) loginFlight.saveOnReady = undefined;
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
  if (frame && event.source === frame.contentWindow && event.origin === IAM_ORIGIN) {
    void receiveCredentialCandidate(frame, event.data);
  }
  if (
    !frame || event.source !== frame.contentWindow || event.origin !== IAM_ORIGIN ||
    event.data?.eventType !== "login-success"
  ) return;
  const returnUrl = assistantReturnUrl(event.data?.payload?.returnUrl);
  if (!returnUrl) {
    logger.warn("assistant", "assistant.redirect.rejected", "忽略了不匹配的登录回跳地址");
    return;
  }
  const revision = sessionIdentity();
  if (!revision || !location.hash.startsWith("#/desktop-list") ||
    (loginFlight && (loginFlight.cancelled || loginFlight.revision !== revision))) return;
  const resume = !loginFlight && pendingSSO?.frame === frame && pendingSSO.revision === revision;
  if (loginFlight?.submittedPageId && loginFlight.submittedPageId === client(frame).pageId) {
    if (!loginFlight.manual || (event.isTrusted && new URL(returnUrl).origin === ASSISTANT_ORIGIN)) {
      loginFlight.confirmedRevision = loginFlight.revision;
    }
  } else if (loginFlight && !loginFlight.manual) {
    // 官方统一认证可能直接回跳，回跳后继续等待页面恢复。
    loginFlight.returningFromSSO = true;
  } else if (!loginFlight && !resume) {
    if (!useAssistant.getState().debugOpen) return;
    localStorage.removeItem(SESSION_BINDING_KEY);
    useAssistant.setState({ status: "idle", message: "助手登录已变化，下次任务将重新登录" });
    logger.info("assistant", "assistant.account.unbound", "检测到助手手动登录，已失效原账号绑定");
  }
  // 回跳地址携带一次性登录票据，只用于导航，不输出到日志。
  client(frame).navigate(returnUrl);
  logger.debug("assistant", "assistant.sso.redirect", "统一登录成功，正在返回助手");
  if (resume) {
    pendingSSO = undefined;
    void ensureAssistantSession({ silent: true, returningFromSSO: true }).catch(() => {});
  }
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
  stopManualCheck();
  pendingSSO = undefined;
  verifiedPage = undefined;
  clearCredentialCapture(getFrame());
  if (loginFlight?.manual) cancelManualAssistantLogin();
  const frame = getFrame();
  if (frame) disposeAssistantFrame(frame);
}

export function invalidateAssistantAccount() {
  accountGeneration++;
  clearCredentialCapture(getFrame());
  verifiedPage = undefined;
  localStorage.removeItem(SESSION_BINDING_KEY);
  cancelManualAssistantLogin();
  if (loginFlight) loginFlight.cancelled = true;
  useAssistant.setState({ status: "idle", message: "", debugOpen: false });
  logger.info("assistant", "assistant.account.changed", "主站认证状态已变化，需重新登录云智助手");
}

/** 失效绑定后需要重新登录；明确的鉴权失败由调用方请求强制重登。 */
export function invalidateAssistantSession() {
  verifiedPage = undefined;
  localStorage.removeItem(SESSION_BINDING_KEY);
  useAssistant.setState({ status: "idle", message: "助手登录状态已失效，任务时将重新登录" });
  logger.warn("assistant", "assistant.session.invalidated", "助手会话已标记失效，下次任务将重新登录");
}

function assertCredentialRevision(revision: string) {
  if (!location.hash.startsWith("#/desktop-list") || sessionIdentity() !== revision ||
    (loginFlight?.cancelled && !loginFlight.manual && loginFlight.revision === revision)) {
    throw new AssistantError("主站账号已变化，本次助手操作已停止");
  }
}

/** 跨多次请求与重试的操作在每次产生副作用前核对同一代主站认证。 */
export function captureAssistantAccount() {
  const generation = accountGeneration;
  const revision = sessionIdentity();
  return () => {
    if (!revision || generation !== accountGeneration) throw new AssistantError("主站账号已变化，本次助手操作已停止");
    assertCredentialRevision(revision);
  };
}

async function submitAssistantLogin(frame: HTMLIFrameElement, pageId: string, revision: string) {
  const preferred = getCredentialStatus("assistant").revision;
  const assistant = preferred ? await loadCredentials("assistant").catch(() => {
    logger.warn("assistant", "credentials.assistant.unavailable", "助手凭据无法解密，尝试主站凭据");
    return null;
  }) : null;
  const credentials = assistant ?? await loadCredentials();
  if (!credentials) throw new AssistantError("请重新设置云智助手自动登录");
  try {
    assertCredentialRevision(revision);
    if (getCredentialStatus("assistant").revision !== preferred || credentials.revision !== (assistant ? preferred : revision) ||
      client(frame).pageId !== pageId) throw new AssistantError("登录凭据或助手页面已变化，请重新执行任务");
    const { username, password } = credentials;
    return await client(frame).call({ action: "submitLogin", credentials: { username, password } }, pageId);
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
  forceReset: boolean,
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
  if (forceReset) {
    logger.info("assistant", "assistant.account.reset", "助手鉴权已失效，重新进行统一登录", logContext);
    await resetAssistantSession(frame, revision);
  } else if (rebinding) {
    logger.info("assistant", "assistant.account.rebind", "正在恢复已有的云智助手登录", logContext);
  }
  if (refresh && !forceReset && !rebinding && !recovering) {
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
    const confirmed = loginFlight?.confirmedRevision === revision || Boolean(loginFlight?.returningFromSSO);
    const step = !ctx ? "等待助手页面响应"
      : isSessionReady(ctx) ? "确认助手会话已就绪"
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
    const ctx = await context(frame);
    assertCredentialRevision(revision);
    progress(ctx);
    if (!ctx) { await delay(200); continue; }
    if (ctx.verificationRequired) {
      throw new ManualLoginRequiredError("云智助手需要验证码或二次验证，请手动完成登录");
    }
    if (isSessionReady(ctx)) {
      bindAssistantPage(frame, ctx, revision);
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
    if (loginFlight?.confirmedRevision === revision || loginFlight?.returningFromSSO) {
      await delay(200);
      continue;
    }
    if (ctx.origin === ASSISTANT_ORIGIN) {
      if (ctx.loginEntryReady && !clicked.has(ctx.pageId)) {
        if (!await client(frame).call({ action: "startLogin" }, ctx.pageId)) {
          await delay(200);
          continue;
        }
        clicked.add(ctx.pageId);
        useAssistant.setState({ status: "logging-in", message: "正在进入云智助手统一登录…" });
        logger.info("assistant", "assistant.sso.started", "已进入云智助手官方统一登录流程", logContext);
      }
    } else if (ctx.origin === IAM_ORIGIN) {
      if (isElectronClient) styleAssistantLogin(frame.contentWindow!);
      if (ctx.loginFormReady && !submitted.has(ctx.pageId)) {
        if (!getCredentialStatus("assistant").saved && !getCredentialStatus().saved) {
          throw new ManualLoginRequiredError("统一登录需要人工登录，请完成云智助手登录");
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
    message: `${reason.message}。登录后将自动继续；若页面未收起，请点「我已登录」。`,
  });
  logger.warn("assistant", "assistant.login.manual_required", "自动登录需要人工介入", {
    ...flight.context, reason: reason.message,
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      flight.finishManual = resolve;
      const poll = () => {
        void checkManualLogin(frame, revision, false).then((ready) => {
          if (!ready && flight.finishManual && !flight.cancelled) timer = setTimeout(poll, 500);
        }, reject);
      };
      poll();
    });
    if (flight.cancelled) throw new AssistantError("已取消手动登录");
    assertCredentialRevision(revision);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    flight.finishManual = undefined;
    if (manualCheck?.flight === flight) stopManualCheck();
    flight.manual = false;
    clearCredentialCapture(frame, undefined, !flight.sessionReady);
    if (loginFlight === flight) useAssistant.setState({ open: false });
  }
}

export function ensureAssistantSession(options: {
  /** 用户主动打开登录抽屉，直接进入人工登录与自动检测。 */
  manual?: boolean;
  /** 后台刷新遇到人工验证时仅提示，等待用户主动打开抽屉。 */
  silent?: boolean;
  /** 官方回跳晚于后台检查的结束，恢复时只等待回跳完成。 */
  returningFromSSO?: boolean;
  refresh?: boolean;
  runId?: string;
  source?: TriggerSource;
  reportFailure?: boolean;
  /** 用户主动刷新时，允许重载此前初始化失败的文档一次。 */
  retryInitialization?: boolean;
  /** 等待当前登录检查结束后重新发起一次；用于 401 失效绑定后的强制复位 */
  forceReset?: boolean;
  /** 排队期间调用方可能已超时；只检查本次等待，不取消共享登录。 */
  checkActive?: () => void;
} = {}): Promise<void> {
  if (options.manual) {
    useAssistant.setState({
      active: true, open: true, debugOpen: false,
      message: "请登录云智助手，完成后将自动继续。",
    });
  }
  // 退出会导航共享 iframe。等已发出的领取、查询和对话收尾，再决定是否仍需重登。
  if (options.forceReset && !loginFlight?.forceReset && (loginFlight || pageRequests.size)) {
    const checkActive = options.checkActive ?? captureAssistantAccount();
    const pageId = verifiedPage?.pageId;
    const current = loginFlight;
    const manual = current?.manual;
    const pending = [...pageRequests];
    if (current) pending.push(current.promise);
    return Promise.allSettled(pending).then(() => {
      checkActive();
      if (verifiedPage && ((pageId && pageId !== verifiedPage.pageId) || (manual && current.sessionReady))) return;
      return ensureAssistantSession(options);
    });
  }
  if (loginFlight) {
    const revision = sessionIdentity();
    if (loginFlight.cancelled || (loginFlight.revision && revision !== loginFlight.revision)) {
      const generation = accountGeneration;
      return loginFlight.promise.catch(() => {}).then(() => {
        if (generation !== accountGeneration) throw new AssistantError("主站账号已变化，本次助手操作已停止");
        if (revision) assertCredentialRevision(revision);
        options.checkActive?.();
        return ensureAssistantSession(options);
      });
    }
    if (!options.silent) loginFlight.silent = false;
    if (options.reportFailure === false) {
      // 任务加入后台检查后，由任务统一记录失败原因。
      loginFlight.reportFailure = false;
      if (options.runId) loginFlight.context.runId = options.runId;
      if (options.source) loginFlight.context.source = options.source;
      logger.debug("assistant", "assistant.session.joined", "任务复用进行中的登录检查", loginFlight.context);
    }
    return loginFlight.promise;
  }
  if (options.forceReset) invalidateAssistantSession();
  const sessionRunId = createRunId("assistant");
  pendingSSO = undefined;
  const startedAt = Date.now();
  const flight: LoginFlight = {
    promise: Promise.resolve(),
    generation: accountGeneration,
    context: { runId: options.runId ?? sessionRunId, sessionRunId, source: options.source } as LogContext,
    reportFailure: options.reportFailure !== false,
    revision: sessionIdentity(),
    manual: Boolean(options.manual),
    silent: options.silent,
    forceReset: options.forceReset,
    returningFromSSO: options.returningFromSSO,
    release: undefined as (() => void) | undefined,
  };
  loginFlight = flight;
  const obsolete = () => flight.generation !== accountGeneration ||
    (flight.revision && (flight.revision !== sessionIdentity() || !location.hash.startsWith("#/desktop-list")));
  flight.promise = Promise.resolve().then(async () => {
    if (obsolete()) throw new AssistantError("主站账号已变化，本次助手操作已停止");
    if (options.manual) {
      await waitFor(() => {
        if (flight.cancelled) throw new AssistantError("已取消手动登录");
        return getFrame();
      }, "助手页面未创建", 10_000);
      throw new ManualLoginRequiredError("请手动登录云智助手");
    }
    return loginAssistant(
      Boolean(options.refresh), Boolean(options.retryInitialization), Boolean(options.forceReset), flight.context, flight.revision,
      (frame) => { flight.release = lockInteractions(frame); },
    );
  })
    .catch(async (error) => {
      if (obsolete()) throw error;
      if (error instanceof ManualLoginRequiredError) {
        if (flight.silent) {
          const frame = getFrame();
          if (frame && flight.revision) pendingSSO = { frame, revision: flight.revision };
          useAssistant.setState({ status: "manual", message: error.message, open: false });
          logger.info("assistant", "assistant.login.pending", "云智助手需要用户登录", {
            ...flight.context, reason: error.message,
          });
          throw error;
        }
        try {
          return await waitForManualLogin(flight, error);
        } catch (manualError) {
          error = manualError;
        }
      }
      if (obsolete()) throw error;
      const safeError = fail(error);
      if (flight.reportFailure) {
        logger.error("assistant", "assistant.login.failed", "助手登录检查失败", {
          ...flight.context, durationMs: Date.now() - startedAt, error: safeError,
        });
      }
      throw safeError;
    })
    .finally(() => {
      clearCredentialCapture(getFrame(), undefined, !flight.sessionReady);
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

function trackPageRequest<T>(request: Promise<T>): Promise<T> {
  pageRequests.add(request);
  return request.finally(() => { pageRequests.delete(request); });
}

async function sendQuestion(runId: string, revision: string) {
  const frame = getFrame()!;
  const release = lockInteractions(frame);
  try {
    return await trackPageRequest(sendQuestionLocked(frame, runId, revision));
  } finally {
    release();
  }
}

async function sendQuestionLocked(frame: HTMLIFrameElement, runId: string, revision: string) {
  assertCredentialRevision(revision);
  const ctx = await taskContext(frame);
  assertVerifiedPage(ctx.pageId, revision);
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

async function requestVerifiedPage(
  request: Extract<AssistantPageRequest, { action: "json" | "keepalive" }>, checkActive?: () => void,
) {
  const revision = sessionIdentity();
  if (!revision) throw new AssistantError("请先登录天翼云电脑");
  assertCredentialRevision(revision);
  const frame = getFrame();
  if (!frame) throw new AssistantError("助手页面尚未创建");
  const ctx = await context(frame);
  if (!ctx) throw new AssistantError("助手页面尚未就绪");
  checkActive?.();
  assertVerifiedPage(ctx.pageId, revision);
  const bridge = client(frame);
  try {
    return await bridge.call(request, ctx.pageId);
  } finally {
    assertCredentialRevision(revision);
    if (request.action === "keepalive" && (getFrame() !== frame || bridge.pageId !== ctx.pageId)) {
      throw new AssistantError("助手页面已变化，本次保活已停止");
    }
  }
}

export function requestAssistantFrameJson(path: string, params: Record<string, unknown> = {}) {
  return trackPageRequest(requestVerifiedPage({ action: "json", path, params }));
}

export async function requestAssistantFrameKeepalive(params: AssistantKeepaliveParams, checkActive?: () => void): Promise<void> {
  const confirmed = await trackPageRequest(requestVerifiedPage({ action: "keepalive", params }, checkActive));
  if (confirmed !== true) throw new AssistantError("未收到助手保活成功回执");
}

export function doMission4(options: { source?: TriggerSource } = {}): Promise<void> {
  const revision = sessionIdentity();
  const generation = accountGeneration;
  if (missionFlight) {
    if (missionFlight.revision === revision && missionFlight.generation === generation) return missionFlight.promise;
    return missionFlight.promise.catch(() => {}).then(() => {
      if (generation !== accountGeneration) throw new AssistantError("主站账号已变化，本次助手操作已停止");
      if (revision) assertCredentialRevision(revision);
      return doMission4(options);
    });
  }
  const runId = createRunId("ai");
  const started = Date.now();
  const logContext = { runId, source: options.source ?? "manual" };
  let stage = "登录检查";
  logger.info("mission", "mission.ai.started", "AI 对话任务开始", logContext);
  const flight = { promise: Promise.resolve(), revision, generation };
  const checkAccount = captureAssistantAccount();
  missionFlight = flight;
  flight.promise = (async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (revision) checkAccount();
      stage = "登录检查";
      await ensureAssistantSession({ refresh: true, forceReset: attempt > 0, ...logContext, reportFailure: false });
      try {
        stage = "HTTP 对话";
        if (!revision) throw new AssistantError("主站凭据已变化，请重新登录后执行任务");
        checkAccount();
        const result = await sendQuestion(runId, revision);
        checkAccount();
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
          checkAccount();
          logger.warn("assistant", "assistant.session.retry", "任务期间登录失效，重新登录后重试一次", { runId });
          continue;
        }
        throw error;
      }
    }
  })().catch((error) => {
    const obsolete = generation !== accountGeneration || revision !== sessionIdentity();
    const safeError = obsolete ? new AssistantError("主站账号已变化，本次助手操作已停止") : fail(error);
    logger.error("mission", "mission.ai.failed", "AI 对话任务未完成", {
      ...logContext, stage, durationMs: Date.now() - started, error: safeError,
    });
    throw safeError;
  }).finally(() => { if (missionFlight === flight) missionFlight = null; });
  return flight.promise;
}
