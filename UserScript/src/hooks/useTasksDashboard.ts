import { useCallback, useEffect, useRef, useState } from "react";
import { useInterval } from "ahooks";
import { fetchPointsSnapshot } from "../utils/points-api";
import { fetchTokenSnapshot } from "../utils/token-api";
import { getCredentialStatus } from "../utils/credentials";
import { ensureAssistantSession } from "../utils/assistant";
import { logger } from "../utils/logger";
import { emptyTokenSnapshot } from "../utils/task-summary";
import useAssistant from "./useAssistant";
import type { PointsSnapshot, TokenSnapshot } from "../types/dashboard";

const AUTO_REFRESH_MS = 10 * 60 * 1000;
const EMPTY_POINTS: PointsSnapshot = { pointsList: [], tasks: [], updatedDate: 0 };
const NOT_LOGGED_IN = "云智助手尚未登录";

function messageOf(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

export interface TasksDashboardState {
  points: PointsSnapshot;
  token: TokenSnapshot;
  pointsLoading: boolean;
  tokenLoading: boolean;
  pointsError: string | null;
  tokenError: string | null;
  refreshPoints: (options?: { quiet?: boolean }) => Promise<PointsSnapshot | null>;
  refreshToken: (options?: { silent?: boolean; quiet?: boolean }) => Promise<TokenSnapshot | null>;
  loginAssistant: () => Promise<void>;
}

export default function useTasksDashboard(): TasksDashboardState {
  const assistantStatus = useAssistant((state) => state.status);
  const [points, setPoints] = useState<PointsSnapshot>(EMPTY_POINTS);
  const [token, setToken] = useState<TokenSnapshot>(emptyTokenSnapshot);
  const [pointsLoading, setPointsLoading] = useState(false);
  const [tokenLoading, setTokenLoading] = useState(false);
  const [pointsError, setPointsError] = useState<string | null>(null);
  const [tokenError, setTokenError] = useState<string | null>(null);
  const pointsFlight = useRef<Promise<PointsSnapshot | null> | null>(null);
  const tokenFlight = useRef<Promise<TokenSnapshot | null> | null>(null);
  const lastPointsError = useRef<string | undefined>(undefined);
  const lastTokenError = useRef<string | undefined>(undefined);

  const refreshPoints = useCallback((options: { quiet?: boolean } = {}) => {
    if (pointsFlight.current) return pointsFlight.current;
    if (!options.quiet) setPointsLoading(true);
    const flight = fetchPointsSnapshot()
      .then((snapshot) => {
        setPoints(snapshot);
        setPointsError(null);
        lastPointsError.current = undefined;
        return snapshot;
      })
      .catch((error): PointsSnapshot | null => {
        const message = messageOf(error, "积分数据获取失败");
        setPointsError(message);
        if (lastPointsError.current !== message) {
          lastPointsError.current = message;
          logger.error("mission", "points.dashboard.failed", "积分任务概览获取失败", { error, message });
        }
        return null;
      })
      .finally(() => {
        if (!options.quiet) setPointsLoading(false);
        pointsFlight.current = null;
      });
    pointsFlight.current = flight;
    return flight;
  }, []);

  const refreshToken = useCallback((options: { silent?: boolean; quiet?: boolean } = {}) => {
    if (tokenFlight.current) return tokenFlight.current;
    if (options.silent && !getCredentialStatus().saved && useAssistant.getState().status !== "ready") {
      setTokenError(NOT_LOGGED_IN);
      lastTokenError.current = NOT_LOGGED_IN;
      return Promise.resolve(null);
    }
    if (!options.quiet) setTokenLoading(true);
    const flight = fetchTokenSnapshot({ retryInitialization: !options.silent })
      .then((snapshot) => {
        setToken(snapshot);
        const warning = snapshot.warning ?? null;
        setTokenError(warning);
        if (warning) {
          if (lastTokenError.current !== warning) {
            lastTokenError.current = warning;
            logger.warn("assistant", "token.dashboard.partial", warning);
          }
        } else {
          lastTokenError.current = undefined;
        }
        return snapshot;
      })
      .catch((error): TokenSnapshot | null => {
        const message = messageOf(error, "Token 数据获取失败");
        setTokenError(message);
        if (lastTokenError.current !== message) {
          lastTokenError.current = message;
          logger.error("assistant", "token.dashboard.failed", "云智助手 Token 概览获取失败", { error, message });
        }
        return null;
      })
      .finally(() => {
        if (!options.quiet) setTokenLoading(false);
        tokenFlight.current = null;
      });
    tokenFlight.current = flight;
    return flight;
  }, []);

  const loginAssistant = useCallback(async () => {
    try {
      await ensureAssistantSession({ manual: true, source: "manual" });
      await refreshToken();
    } catch (error) {
      setTokenError(messageOf(error, "云智助手登录未完成"));
    }
  }, [refreshToken]);

  useEffect(() => {
    if (assistantStatus === "ready" && lastTokenError.current) {
      void refreshToken();
    }
  }, [assistantStatus, refreshToken]);

  useEffect(() => {
    void refreshPoints();
    void refreshToken({ silent: true });
  }, [refreshPoints, refreshToken]);

  useInterval(() => {
    if (document.hidden) return;
    void refreshPoints();
    void refreshToken({ silent: true });
  }, AUTO_REFRESH_MS);

  return {
    points,
    token,
    pointsLoading,
    tokenLoading,
    pointsError,
    tokenError,
    refreshPoints,
    refreshToken,
    loginAssistant,
  };
}
