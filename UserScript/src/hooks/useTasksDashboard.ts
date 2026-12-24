import { useCallback, useEffect, useRef, useState } from "react";
import { useInterval } from "ahooks";
import { fetchPointsSnapshot } from "../utils/points-api";
import { createTokenDashboard, emptyTokenView, type TokenView } from "../utils/token-dashboard";
import { pageWindow } from "../utils/page-window";
import { logger } from "../utils/logger";
import { pointDailyTasksComplete, tokenDailyTasksComplete } from "../utils/task-automation";
import type { PointsSnapshot, TokenSnapshot } from "../types/dashboard";

const AUTO_REFRESH_MS = 60 * 60 * 1000;
const EMPTY_POINTS: PointsSnapshot = { pointsList: [], tasks: [], updatedDate: 0 };

function localDateKey(timestamp = Date.now()): string {
  const date = new Date(timestamp);
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}

function messageOf(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

export interface TasksDashboardState extends TokenView {
  points: PointsSnapshot;
  pointsLoading: boolean;
  pointsError: string | null;
  refreshPoints: (options?: { quiet?: boolean }) => Promise<PointsSnapshot | null>;
  refreshToken: (options?: { silent?: boolean; quiet?: boolean }) => Promise<TokenSnapshot | null>;
  loginAssistant: () => Promise<void>;
}

export default function useTasksDashboard(activeTab: string): TasksDashboardState {
  const [points, setPoints] = useState<PointsSnapshot>(EMPTY_POINTS);
  const [tokenView, setTokenView] = useState(emptyTokenView);
  const [{ start, refreshToken, loginAssistant }] = useState(() =>
    createTokenDashboard((patch) => setTokenView((view) => ({ ...view, ...patch }))),
  );
  const [pointsLoading, setPointsLoading] = useState(false);
  const [pointsError, setPointsError] = useState<string | null>(null);
  const pointsFlight = useRef<Promise<PointsSnapshot | null> | null>(null);
  const lastPointsError = useRef<string | undefined>(undefined);
  const pointsCompleteDate = useRef<string | null>(null);
  const tokenCompleteDate = useRef<string | null>(null);
  const lastPointsRefreshDate = useRef(localDateKey());
  const lastTokenRefreshDate = useRef(localDateKey());

  const refreshPoints = useCallback((options: { quiet?: boolean } = {}) => {
    if (pointsFlight.current) return pointsFlight.current;
    if (!options.quiet) setPointsLoading(true);
    const flight = fetchPointsSnapshot()
      .then((snapshot) => {
        setPoints(snapshot);
        if (pointDailyTasksComplete(snapshot.tasks)) {
          pointsCompleteDate.current = localDateKey(snapshot.updatedDate);
        }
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

  useEffect(() => start(pageWindow.__APP__?.auth), [start]);

  useEffect(() => {
    if (tokenView.token.updatedDate > 0 && tokenDailyTasksComplete(tokenView.token.tasks)) {
      tokenCompleteDate.current = localDateKey(tokenView.token.updatedDate);
    }
  }, [tokenView.token]);

  useEffect(() => {
    void refreshPoints();
  }, [refreshPoints]);

  useInterval(() => {
    const today = localDateKey();
    if (activeTab === "points") {
      const crossedDay = lastPointsRefreshDate.current !== today;
      lastPointsRefreshDate.current = today;
      if (crossedDay || !document.hidden) {
        if (crossedDay || pointsCompleteDate.current !== today) void refreshPoints();
      }
    } else if (activeTab === "token") {
      const crossedDay = lastTokenRefreshDate.current !== today;
      lastTokenRefreshDate.current = today;
      if (crossedDay || !document.hidden) {
        if (crossedDay || tokenCompleteDate.current !== today) void refreshToken({ silent: true });
      }
    }
  }, activeTab === "points" || activeTab === "token" ? AUTO_REFRESH_MS : undefined);

  return {
    points,
    ...tokenView,
    pointsLoading,
    pointsError,
    refreshPoints,
    refreshToken,
    loginAssistant,
  };
}
