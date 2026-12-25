import { useEffect, useState } from "react";
import { useLatest } from "ahooks";
import nativeFunctions from "../utils/nativeFunctions";
import { createKeepaliveScheduler } from "../utils/keepalive-scheduler";

interface KeepaliveCountdownState {
  percent: number;
  running: boolean;
  nextAt?: number;
}

export default function useKeepaliveCountdown(
  intervalMinutes: number,
  onEnd: () => void | Promise<void>,
) {
  const [state, setState] = useState<KeepaliveCountdownState>({ percent: 0, running: false });
  const onEndRef = useLatest(onEnd);
  const [scheduler] = useState(() => createKeepaliveScheduler({
    timers: nativeFunctions,
    page: document,
    onChange: (next) => setState((current) => ({
      percent: next.percent,
      running: next.running,
      nextAt: next.running ? undefined : current.nextAt,
    })),
    onSchedule: (nextAt) => setState((current) => ({ ...current, nextAt })),
    onEnd: () => onEndRef.current(),
  }));

  useEffect(() => {
    scheduler.start(intervalMinutes);
    return scheduler.stop;
  }, [intervalMinutes, scheduler]);

  return state;
}
