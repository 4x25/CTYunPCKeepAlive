import { useCallback, useEffect, useRef, useState } from "react";
import { useInterval } from "ahooks";
import { fetchPointsSnapshot } from "../utils/points-api";
import { createTokenDashboard, emptyTokenView, type TokenView } from "../utils/token-dashboard";
import { pageWindow } from "../utils/page-window";
import { logger } from "../utils/logger";
import type { PointsSnapshot, TokenSnapshot } from "../types/dashboard";

const AUTO_REFRESH_MS = 10 * 60 * 1000;
const EMPTY_POINTS: PointsSnapshot = { pointsList: [], tasks: [], updatedDate: 0 };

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

export default function useTasksDashboard(): TasksDashboardState {
  const [points, setPoints] = useState<PointsSnapshot>(EMPTY_POINTS);
  const [tokenView, setTokenView] = useState(emptyTokenView);
  const [{ start, refreshToken, loginAssistant }] = useState(() =>
    createTokenDashboard((patch) => setTokenView((view) => ({ ...view, ...patch }))),
  );
  const [pointsLoading, setPointsLoading] = useState(false);
  const [pointsError, setPointsError] = useState<string | null>(null);
  const pointsFlight = useRef<Promise<PointsSnapshot | null> | null>(null);
  const lastPointsError = useRef<string | undefined>(undefined);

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

  useEffect(() => start(pageWindow.__APP__?.auth), [start]);

  useEffect(() => {
    void refreshPoints();
  }, [refreshPoints]);

  useInterval(() => {
    if (document.hidden) return;
    void refreshPoints();
    void refreshToken({ silent: true });
  }, AUTO_REFRESH_MS);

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
