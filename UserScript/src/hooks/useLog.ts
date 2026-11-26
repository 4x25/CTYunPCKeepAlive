import { useStore } from "zustand";
import { logStore, type LogState } from "../utils/logger";

function useLog<T>(selector: (state: LogState) => T): T {
  return useStore(logStore, selector);
}

export default Object.assign(useLog, logStore);
