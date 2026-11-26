import { FC, useState } from "react";
import { Progress } from "antd";
import { useInterval, useLatest, useUpdateEffect } from "ahooks";
import "./index.less";

interface ICountdownProgressProps {
  /** 倒计时，单位：分钟 */
  interval: number;

  /** 倒计时结束时触发 */
  onEnd: () => void | Promise<void>;
}

const CountdownProgress: FC<ICountdownProgressProps> = ({ interval, onEnd }) => {
  const [disabled, setDisabled] = useState(false);
  const [percent, setPercent] = useState(0);
  const percentRef = useLatest(percent);

  useUpdateEffect(() => {
    setPercent(0);
  }, [interval]);

  useInterval(
    async () => {
      const nextPercent = percentRef.current + 1;
      setPercent(nextPercent);
      if (nextPercent >= 100) {
        setDisabled(true);
        try {
          await onEnd?.();
        } finally {
          setPercent(0);
          setDisabled(false);
        }
      }
    },
    disabled ? undefined : (interval / 100) * 60 * 1000
  );

  return (
    <Progress className="countdown-progress" status="active" strokeLinecap="butt" showInfo={false} percent={percent} />
  );
};

export default CountdownProgress;
