import { clearCredentials, saveCredentials, type Credentials } from "./credentials";
import { clearTimeout, setTimeout } from "./nativeFunctions";
import { logger } from "./logger";

/** 主站密码登录确认成功后保存；返回清理函数供开发热更新使用。 */
export function installCredentialCapture(): () => void {
  if (location.origin !== "https://pc.ctyun.cn" || window.top !== window) return () => {};
  let pending: { credentials: Credentials; previousAuth: string | null; expires: number } | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;

  const cancel = () => {
    pending = null;
    if (timer !== undefined) clearTimeout(timer);
    generation++;
  };
  const checkLogin = async () => {
    const attempt = pending;
    if (!attempt) return;
    const auth = localStorage.getItem("authData");
    if (location.hash.startsWith("#/desktop-list") && auth && auth !== attempt.previousAuth) {
      const currentGeneration = generation;
      const current = () => generation === currentGeneration &&
        location.hash.startsWith("#/desktop-list") && localStorage.getItem("authData") === auth;
      pending = null;
      try {
        const revision = await saveCredentials(attempt.credentials, current);
        if (!revision || !current()) return;
        logger.info("assistant", "credentials.saved", "主站登录成功，账号密码已加密保存");
        window.dispatchEvent(new CustomEvent("CTYunPCKeepAlive:credentials-saved"));
      } catch {
        if (!current()) return;
        clearCredentials();
        logger.error("assistant", "credentials.save.failed", "登录凭据加密保存失败，请重新登录主站");
        window.dispatchEvent(new CustomEvent("CTYunPCKeepAlive:credentials-unavailable"));
      }
      return;
    }
    if (Date.now() >= attempt.expires) { cancel(); return; }
    timer = setTimeout(checkLogin, 200);
  };
  const capture = () => {
    if (!location.hash.startsWith("#/login")) return;
    const username = document.querySelector<HTMLInputElement>('input[placeholder="请输入手机号/邮箱/账号"]')?.value.trim();
    const password = document.querySelector<HTMLInputElement>('input[placeholder="请输入密码"]')?.value;
    if (!username || !password) return;
    cancel();
    pending = { credentials: { username, password }, previousAuth: localStorage.getItem("authData"), expires: Date.now() + 90_000 };
    timer = setTimeout(checkLogin, 200);
  };
  const onClick = (event: MouseEvent) => {
    const target = event.target as Element | null;
    if (target?.closest("button")?.textContent?.includes("安全登录")) capture();
    else if (target?.textContent?.trim() === "验证码登录") cancel();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Enter" && event.target instanceof HTMLInputElement) capture();
  };
  const onInput = (event: Event) => {
    if (pending && event.isTrusted && event.target instanceof HTMLInputElement) cancel();
  };
  document.addEventListener("click", onClick, true);
  document.addEventListener("submit", capture, true);
  document.addEventListener("keydown", onKeyDown, true);
  document.addEventListener("input", onInput, true);
  return () => {
    cancel();
    document.removeEventListener("click", onClick, true);
    document.removeEventListener("submit", capture, true);
    document.removeEventListener("keydown", onKeyDown, true);
    document.removeEventListener("input", onInput, true);
  };
}
