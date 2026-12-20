import type { TokenSnapshot } from "../types/dashboard";
import type { ICTYunAuth } from "../types/ctyun";
import useAssistant from "../hooks/useAssistant";
import { ensureAssistantSession, invalidateAssistantAccount } from "./assistant";
import { readMainAuth, sameAuth, watchMainAuth, type MainAuth } from "./main-auth";
import { fetchTokenSnapshot } from "./token-api";
import { emptyTokenSnapshot } from "./task-summary";
import { logger } from "./logger";

export interface TokenView {
  token: TokenSnapshot;
  tokenLoading: boolean;
  tokenError: string | null;
  mainStatus: MainAuth["status"];
}

export const emptyTokenView = (): TokenView => ({
  token: emptyTokenSnapshot(), tokenLoading: false, tokenError: null, mainStatus: "waiting",
});

/** 每次账号或凭据版本变化都换一个对象，A → B → A 也不能接收第一次 A 的回执。 */
export function createTokenDashboard(update: (patch: Partial<TokenView>) => void) {
  let main: MainAuth | undefined;
  let active = false;
  let syncAuth: (() => void) | undefined;
  let flight: Promise<TokenSnapshot | null> | undefined;
  let lastError: string | null = null;
  const current = (owner: MainAuth) => active && main === owner && sameAuth(owner, readMainAuth());

  const refreshToken = (options: { silent?: boolean; quiet?: boolean } = {}): Promise<TokenSnapshot | null> => {
    syncAuth?.();
    const owner = main;
    if (owner?.status !== "ready" || !current(owner)) return Promise.resolve(null);
    if (flight) return flight;
    if (!options.quiet) update({ tokenLoading: true, tokenError: null });
    const request = fetchTokenSnapshot({ silent: options.silent, retryInitialization: !options.silent })
      .then((token) => {
        if (!current(owner)) return null;
        const warning = token.warning ?? null;
        update({ token, tokenError: warning });
        if (warning && warning !== lastError) logger.warn("assistant", "token.dashboard.partial", warning);
        lastError = warning;
        return token;
      })
      .catch((error) => {
        if (!current(owner)) return null;
        const message = error instanceof Error ? error.message : "Token 数据获取失败";
        update({ tokenError: message });
        if (message !== lastError && useAssistant.getState().status !== "manual") {
          logger.error("assistant", "token.dashboard.failed", "云智助手 Token 概览获取失败", { error, message });
        }
        lastError = message;
        return null;
      })
      .finally(() => {
        if (flight !== request) return;
        flight = undefined;
        if (active && !options.quiet) update({ tokenLoading: false });
      });
    flight = request;
    return request;
  };

  const loginAssistant = async () => {
    syncAuth?.();
    const owner = main;
    if (owner?.status !== "ready" || !current(owner)) return;
    try {
      await ensureAssistantSession({ manual: true, source: "manual" });
    } catch (error) {
      if (current(owner)) update({ tokenError: error instanceof Error ? error.message : "云智助手登录未完成" });
    }
  };

  const start = (auth: ICTYunAuth | undefined) => {
    active = true;
    const observer = watchMainAuth(auth, (next) => {
      if (main && sameAuth(main, next)) return;
      if (main?.status === "ready") invalidateAssistantAccount();
      main = next;
      flight = undefined;
      lastError = null;
      update({ ...emptyTokenView(), mainStatus: next.status });
      if (next.status === "ready") void refreshToken({ silent: true });
    });
    syncAuth = observer.sync;
    const unsubscribe = useAssistant.subscribe((state, previous) => {
      if (state.status === "ready" && previous.status !== "ready" && !flight &&
        (previous.status === "manual" || lastError)) void refreshToken();
    });
    return () => {
      active = false;
      syncAuth = undefined;
      unsubscribe();
      observer.stop();
    };
  };
  return { start, refreshToken, loginAssistant };
}
