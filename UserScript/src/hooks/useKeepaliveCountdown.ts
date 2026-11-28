import { useState } from "react";
import { useInterval, useLatest, useUpdateEffect } from "ahooks";

/**
 * 云电脑 Tab 的圆形计时器：每 1% 走一格，走满后执行一次续命任务。
 * 返回当前进度和是否正在执行，供 Tab 图标展示。
 */
export default function useKeepaliveCountdown(
  intervalMinutes: number,
  onEnd: () => void | Promise<void>,
) {
  const [percent, setPercent] = useState(0);
  const [running, setRunning] = useState(false);
  const percentRef = useLatest(percent);
  const runningRef = useLatest(running);
  const onEndRef = useLatest(onEnd);

  useUpdateEffect(() => {
    setPercent(0);
  }, [intervalMinutes]);

  useInterval(
    async () => {
      if (runningRef.current) return;
      const next = Math.min(100, percentRef.current + 1);
      setPercent(next);
      if (next < 100) return;

      setRunning(true);
      try {
        await onEndRef.current();
      } finally {
        setPercent(0);
        setRunning(false);
      }
    },
    running ? undefined : (intervalMinutes / 100) * 60 * 1000,
  );

  return { percent, running };
}