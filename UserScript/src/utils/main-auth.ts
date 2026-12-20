import type { ICTYunAuth } from "../types/ctyun";
import { getCurrentAccountId, getCredentialStatus, CREDENTIALS_STORAGE_KEY } from "./credentials";
import { CREDENTIALS_SAVED, CREDENTIALS_UNAVAILABLE, isPreparingCredentials } from "./credential-capture";
import { clearTimeout, setTimeout } from "./nativeFunctions";
import { logger } from "./logger";

export type MainAuth = { status: "waiting" | "signed-out" } |
  { status: "ready"; account: string; revision?: string };

export function readMainAuth(): MainAuth {
  if (!location.hash.startsWith("#/desktop-list")) return { status: "signed-out" };
  const account = getCurrentAccountId();
  if (!account || isPreparingCredentials()) return { status: "waiting" };
  return { status: "ready", account, revision: getCredentialStatus().revision };
}

export function sameAuth(a: MainAuth, b: MainAuth): boolean {
  if (a.status === "ready" && b.status === "ready") {
    return a.account === b.account && a.revision === b.revision;
  }
  return a.status === b.status;
}

/** SDK 在桌面页就绪，首次登录事件可能已经过去。订阅后立即核对一次本页状态。 */
export function watchMainAuth(auth: ICTYunAuth | undefined, notify: (next: MainAuth) => void) {
  let previous: MainAuth | undefined;
  let timer: number | undefined;
  let waitingSince: number | undefined;
  let loggedOutAccount: string | undefined;
  let confirmLoginUntil = 0;
  let stopped = false;
  const sync = () => {
    if (stopped) return;
    if (timer !== undefined) clearTimeout(timer);
    let next = readMainAuth();
    if (loggedOutAccount && next.status === "ready") {
      if (loggedOutAccount === next.account) next = { status: "signed-out" };
      else loggedOutAccount = undefined;
    }
    // 同页写入 localStorage 不产生 storage 事件。仅在路由先于账号就绪时短暂复查。
    if (next.status === "waiting" && !isPreparingCredentials()) {
      waitingSince ??= Date.now();
      if (Date.now() - waitingSince < 10_000) timer = setTimeout(sync, 200);
      else next = { status: "signed-out" };
    } else {
      waitingSince = undefined;
      // onLogin 也可能先于旧账号被替换。覆盖同页写入不会产生 storage 通知的窗口。
      if (Date.now() < confirmLoginUntil) timer = setTimeout(sync, 200);
    }
    if (previous && sameAuth(previous, next)) return;
    previous = next;
    logger.debug("assistant", "main.auth.changed", "主站认证状态已更新", { status: next.status });
    notify(next);
  };
  const login = () => {
    loggedOutAccount = undefined;
    waitingSince = undefined;
    confirmLoginUntil = Date.now() + 10_000;
    queueMicrotask(sync);
  };
  const logout = () => {
    confirmLoginUntil = 0;
    if (previous?.status === "ready") {
      loggedOutAccount = previous.account;
    }
    if (timer !== undefined) clearTimeout(timer);
    previous = { status: "signed-out" };
    notify(previous);
  };
  const storage = (event: StorageEvent) => {
    if (event.key === null || event.key === "authData") {
      loggedOutAccount = undefined;
      sync();
    } else if (event.key === CREDENTIALS_STORAGE_KEY) sync();
  };
  const saved = () => { loggedOutAccount = undefined; sync(); };
  const events = ["hashchange", "pushstate", "replacestate", "pageshow", "focus", CREDENTIALS_UNAVAILABLE];
  for (const name of events) window.addEventListener(name, sync);
  window.addEventListener(CREDENTIALS_SAVED, saved);
  window.addEventListener("storage", storage);
  const unsubscribe: (() => void)[] = [];
  const listen = (event: ICTYunAuth["onLogin"], listener: () => void) => {
    if (typeof event?.on !== "function" || typeof event.off !== "function") return;
    try {
      event.on(listener);
      unsubscribe.push(() => event.off(listener));
    } catch {
      logger.debug("assistant", "main.auth.fallback", "主站认证事件不可用，使用页面状态检查");
    }
  };
  listen(auth?.onLogin, login);
  listen(auth?.onLogout, logout);
  sync();
  const stop = () => {
    stopped = true;
    if (timer !== undefined) clearTimeout(timer);
    for (const name of events) window.removeEventListener(name, sync);
    window.removeEventListener(CREDENTIALS_SAVED, saved);
    window.removeEventListener("storage", storage);
    for (const off of unsubscribe) off();
  };
  return { sync, stop };
}
