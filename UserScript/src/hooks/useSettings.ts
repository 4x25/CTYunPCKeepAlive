import { create } from "zustand";
import { persist } from "zustand/middleware";
import { scriptVersion } from "../utils/env";
import { logger } from "../utils/logger";

localStorage.removeItem("CTYunPCKeepAlive_TICK_MAX");

interface SettingsState {
  interval: number;
  setInterval: (interval: number) => void;
  autoMission3: boolean;
  setAutoMission3: (autoMission3: boolean) => void;
  autoMission4: boolean;
  setAutoMission4: (autoMission4: boolean) => void;
}

const useSettings = create<SettingsState>()(
  persist(
    (set, get) => ({
      interval: 19,
      setInterval: (interval) => {
        const previous = get().interval;
        if (previous === interval) return;
        set({ interval });
        logger.info("settings", "interval.changed", "保活间隔已更新", {
          previousMinutes: previous, intervalMinutes: interval,
        });
      },
      autoMission3: false,
      setAutoMission3: (autoMission3) => {
        if (get().autoMission3 === autoMission3) return;
        set({ autoMission3 });
        logger.info("settings", "mission3.changed", `一小时积分任务已${autoMission3 ? "启用" : "关闭"}`);
      },
      autoMission4: false,
      setAutoMission4: (autoMission4) => {
        if (get().autoMission4 === autoMission4) return;
        set({ autoMission4 });
        logger.info("settings", "mission4.changed", `AI 积分任务已${autoMission4 ? "启用" : "关闭"}`);
      },
    }),
    {
      name: "CTYunPCKeepAlive_SETTINGS",
      version: Number(scriptVersion.replaceAll(".", "")),
    },
  ),
);

export default useSettings;
