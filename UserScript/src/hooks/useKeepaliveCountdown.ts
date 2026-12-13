import { useEffect, useState } from "react";
import { useLatest } from "ahooks";
import nativeFunctions from "../utils/nativeFunctions";
import { createKeepaliveScheduler } from "../utils/keepalive-scheduler";

export default function useKeepaliveCountdown(
  intervalMinutes: number,
  onEnd: () => void | Promise<void>,
) {
  const [state, setState] = useState({ percent: 0, running: false });
  const onEndRef = useLatest(onEnd);
  const [scheduler] = useState(() => createKeepaliveScheduler({
    timers: nativeFunctions,
    page: document,
    onChange: setState,
    onEnd: () => onEndRef.current(),
  }));

  useEffect(() => {
    scheduler.start(intervalMinutes);
    return scheduler.stop;
  }, [intervalMinutes, scheduler]);

  return state;
}
