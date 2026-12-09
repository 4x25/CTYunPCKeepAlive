import { create } from "zustand";
import { persist } from "zustand/middleware";
import { scriptVersion } from "../utils/env";
import { logger } from "../utils/logger";

localStorage.removeItem("CTYunPCKeepAlive_TICK_MAX");

interface SettingsState {
  interval: number;
  setInterval: (interval: number) => void;
  /** 任务自动完成默认关闭，显式 true 才开启。 */
  autoTasks: Record<string, boolean>;
  setAutoTask: (key: string, enabled: boolean) => void;
}

function isEnabled(autoTasks: Record<string, boolean>, key: string): boolean {
  return autoTasks[key] === true;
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
      autoTasks: {},
      setAutoTask: (key, enabled) => {
        if (isEnabled(get().autoTasks, key) === enabled) return;
        set({ autoTasks: { ...get().autoTasks, [key]: enabled } });
        logger.info("settings", "task.auto.changed", `任务自动完成已${enabled ? "开启" : "关闭"}`, {
          task: key,
        });
      },
    }),
    {
      name: "CTYunPCKeepAlive_SETTINGS",
      version: Number(scriptVersion.replaceAll(".", "")),
      /* 旧版本的全局任务开关不再保留，避免陈旧设置继续影响任务。 */
      partialize: (state) => ({ interval: state.interval, autoTasks: state.autoTasks }),
      migrate: (persisted) => {
        const previous = persisted as Partial<SettingsState> | undefined;
        const autoTasks = previous?.autoTasks && typeof previous.autoTasks === "object"
          ? previous.autoTasks
          : {};
        return {
          interval: typeof previous?.interval === "number" ? previous.interval : 19,
          autoTasks,
        } as SettingsState;
      },
    },
  ),
);

export default useSettings;
