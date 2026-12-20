import { clearCredentials, saveCredentials, type Credentials } from "./credentials";
import { clearTimeout, setTimeout } from "./nativeFunctions";
import { logger } from "./logger";

export const CREDENTIALS_SAVED = "CTYunPCKeepAlive:credentials-saved";
export const CREDENTIALS_UNAVAILABLE = "CTYunPCKeepAlive:credentials-unavailable";
let preparing = false;

export const isPreparingCredentials = () => preparing;

function passwordForm(target: EventTarget | null) {
  if (!location.hash.startsWith("#/login")) return null;
  const element = target as Element | null;
  const form = element?.closest?.<HTMLElement>(".form");
  if (!form?.isConnected) return null;
  const user = form.querySelector<HTMLInputElement>('.right-body__input input[type="text"]');
  const pass = form.querySelector<HTMLInputElement>('.right-body__input input[type="password"]');
  if (!user?.getClientRects().length || !pass?.getClientRects().length) return null;
  return { form, user, pass };
}

/** 路由切换时登录表单会卸载，保留已提交的保存操作直到主站确认结果。 */
export function installCredentialCapture(): () => void {
  if (location.origin !== "https://pc.ctyun.cn" || window.top !== window) return () => {};
  let pending: { credentials: Credentials; previousAuth: string | null; expires: number } | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;

  const finish = (event?: string) => {
    pending = null;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    generation++;
    preparing = false;
    if (event) window.dispatchEvent(new CustomEvent(event));
  };
  const checkLogin = async () => {
    const attempt = pending;
    if (!attempt) return;
    if (Date.now() >= attempt.expires) {
      finish(location.hash.startsWith("#/desktop-list") ? CREDENTIALS_UNAVAILABLE : undefined);
      return;
    }
    const auth = localStorage.getItem("authData");
    if (location.hash.startsWith("#/desktop-list") && auth && auth !== attempt.previousAuth) {
      const currentGeneration = generation;
      const current = () => generation === currentGeneration &&
        Date.now() < attempt.expires && location.hash.startsWith("#/desktop-list") && localStorage.getItem("authData") === auth;
      pending = null;
      // IndexedDB 被其他页面阻塞时也要结束等待，迟到的保存通过 current 失效。
      timer = setTimeout(() => {
        if (generation !== currentGeneration) return;
        logger.warn("assistant", "credentials.save.timeout", "加密保存超时，继续检查云智助手登录状态");
        finish(CREDENTIALS_UNAVAILABLE);
      }, Math.min(10_000, attempt.expires - Date.now()));
      let event = CREDENTIALS_UNAVAILABLE;
      try {
        const revision = await saveCredentials(attempt.credentials, current);
        if (!revision || !current()) return;
        event = CREDENTIALS_SAVED;
        logger.info("assistant", "credentials.saved", "主站登录成功，账号密码已加密保存");
      } catch {
        if (!current()) return;
        try { clearCredentials(); } catch { /* 存储不可用时仍需结束等待。 */ }
        logger.error("assistant", "credentials.save.failed", "登录凭据加密保存失败，请重新登录主站");
      } finally {
        if (generation === currentGeneration) finish(event);
      }
      return;
    }
    timer = setTimeout(checkLogin, 200);
  };
  const checkRoute = () => {
    if (!pending) return;
    if (timer !== undefined) clearTimeout(timer);
    void checkLogin();
  };
  const capture = (event: Event) => {
    if (!event.isTrusted) return;
    const fields = passwordForm(event.target);
    if (!fields) return;
    // 桌面和移动端共用密码表单，验证码模式下隐藏的旧输入不能参与保存。
    const { user, pass } = fields;
    if (event.type === "keydown" && event.target !== user && event.target !== pass) return;
    const username = user.value.trim();
    const password = pass.value;
    if (!username || !password) return;
    if (pending?.credentials.username === username && pending.credentials.password === password) return;
    finish();
    preparing = true;
    pending = { credentials: { username, password }, previousAuth: localStorage.getItem("authData"), expires: Date.now() + 90_000 };
    timer = setTimeout(checkLogin, 200);
  };
  const onClick = (event: MouseEvent) => {
    if (!event.isTrusted) return;
    const target = event.target as Element | null;
    const button = target?.closest?.<HTMLButtonElement>("button.btn-submit, button[type=submit]");
    if (button && !button.disabled && passwordForm(event.target)) capture(event);
    else if (pending && target?.closest?.(".psd-wrapper")) finish();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Enter" && !event.repeat) capture(event);
  };
  const onInput = (event: Event) => {
    if (!pending || !event.isTrusted) return;
    const fields = passwordForm(event.target);
    if (fields && (event.target === fields.user || event.target === fields.pass)) finish();
  };
  document.addEventListener("click", onClick, true);
  document.addEventListener("submit", capture, true);
  document.addEventListener("keydown", onKeyDown, true);
  document.addEventListener("input", onInput, true);
  const routes = ["hashchange", "pushstate", "replacestate"];
  for (const name of routes) window.addEventListener(name, checkRoute);
  return () => {
    finish();
    for (const name of routes) window.removeEventListener(name, checkRoute);
    document.removeEventListener("click", onClick, true);
    document.removeEventListener("submit", capture, true);
    document.removeEventListener("keydown", onKeyDown, true);
    document.removeEventListener("input", onInput, true);
  };
}
