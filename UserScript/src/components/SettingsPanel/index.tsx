import { FC, useState } from "react";
import { Alert, Button, Flex, InputNumber, Space, Switch, Tooltip } from "antd";
import { BugTwoTone, QuestionCircleOutlined, SyncOutlined } from "@ant-design/icons";
import useLog from "../../hooks/useLog";
import { appVersion, isElectronClient, scriptVersion } from "../../utils/env";
import { LOG_LIMIT } from "../../utils/logger";
import { formatUpdatedTime } from "../../utils/task-summary";
import type { VersionUpdateState } from "../../hooks/useVersionUpdate";
import LogDrawer from "../LogDrawer";
import "./index.less";

export interface SettingsPanelProps {
  interval: number;
  onIntervalChange: (value: number) => void;
  autoMission3: boolean;
  onAutoMission3Change: (value: boolean) => void;
  missionTasksAvailable: boolean;
  autoMission4: boolean;
  onAutoMission4Change: (value: boolean) => void;
  enablingMission4: boolean;
  loadingMission3: boolean;
  loadingMission4: boolean;
  onRunMission3: () => void;
  onRunMission4: () => void;
  version: VersionUpdateState;
}

const SettingsPanel: FC<SettingsPanelProps> = ({
  interval,
  onIntervalChange,
  autoMission3,
  onAutoMission3Change,
  missionTasksAvailable,
  autoMission4,
  onAutoMission4Change,
  enablingMission4,
  loadingMission3,
  loadingMission4,
  onRunMission3,
  onRunMission4,
  version,
}) => {
  const [logVisible, setLogVisible] = useState(false);
  const logCount = useLog((state) => state.logs.length);

  return (
    <Flex vertical gap={12} className="settings-panel">
      <section className="settings-section">
        <div className="settings-section__title">续命设置</div>
        <Flex align="center" justify="space-between" gap={12} wrap>
          <span className="settings-label">续命间隔</span>
          <Space.Compact size="small" style={{ width: 150 }} className="settings-interval">
            <InputNumber
              mode="spinner"
              min={1}
              max={59}
              value={interval}
              onChange={(value) => value && onIntervalChange(value)}
            />
            <Space.Addon>分钟</Space.Addon>
          </Space.Compact>
        </Flex>
        <Flex align="center" justify="space-between" gap={12} wrap>
          <span className="settings-label">快捷选择</span>
          <Space.Compact size="small">
            {[9, 19, 29].map((item) => (
              <Button key={item} onClick={() => onIntervalChange(item)}>
                {item}分钟
              </Button>
            ))}
          </Space.Compact>
        </Flex>
      </section>

      {missionTasksAvailable && (
        <section className="settings-section">
          <Flex align="center" gap={4} className="settings-section__title">
            自动积分任务（测试功能）
            <Tooltip title="为避免影响白天使用云电脑功能，自动积分任务会在每天凌晨（3:00 ~ 4:00）期间执行">
              <QuestionCircleOutlined className="settings-help" />
            </Tooltip>
          </Flex>
          <Flex align="center" gap={8} wrap>
            <span className="settings-label">使用1小时</span>
            <Switch size="small" checked={autoMission3} onChange={onAutoMission3Change} />
            {autoMission3 && (
              <Button type="link" size="small" loading={loadingMission3} onClick={onRunMission3}>
                立即执行
              </Button>
            )}
          </Flex>
          {isElectronClient && (
            <Flex align="center" gap={8} wrap>
              <span className="settings-label">与AI对话1次</span>
              <Switch
                aria-label="与AI对话1次"
                size="small"
                checked={autoMission4}
                loading={enablingMission4}
                onChange={onAutoMission4Change}
              />
              {autoMission4 && (
                <Button type="link" size="small" loading={loadingMission4} onClick={onRunMission4}>
                  立即执行
                </Button>
              )}
            </Flex>
          )}
        </section>
      )}

      <section className="settings-section">
        <div className="settings-section__title">版本更新</div>
        <Flex align="center" justify="space-between" gap={12} wrap>
          <div className="settings-version">
            <span>当前版本：{isElectronClient ? `v${appVersion}` : scriptVersion}</span>
            {isElectronClient && (
              <span className="settings-version__secondary">脚本版本：{scriptVersion}</span>
            )}
          </div>
          <Button
            size="small"
            icon={<SyncOutlined spin={version.loading} />}
            disabled={version.loading}
            onClick={() => void version.check()}
          >
            检查版本更新
          </Button>
        </Flex>
        {version.error ? (
          <Alert
            className="settings-alert"
            type="warning"
            showIcon
            title={version.error}
          />
        ) : version.hasUpdate && version.latestVersion ? (
          <Alert
            className="settings-alert"
            type="info"
            showIcon
            title={`发现新版本 ${version.latestVersion}`}
            action={version.releaseUrl ? (
              <Button
                type="link"
                size="small"
                href={version.releaseUrl}
                target="_blank"
                rel="noreferrer"
              >
                查看
              </Button>
            ) : null}
          />
        ) : version.checkedAt && version.latestVersion ? (
          <div className="settings-hint">
            已是最新版本（{version.latestVersion}），检查于 {formatUpdatedTime(version.checkedAt)}
          </div>
        ) : version.loading ? (
          <div className="settings-hint">正在检查版本更新…</div>
        ) : (
          <div className="settings-hint">尚未检查版本更新</div>
        )}
      </section>

      <section className="settings-section">
        <Flex align="center" justify="space-between" gap={12} wrap>
          <div>
            <div className="settings-section__title">运行日志</div>
            <div className="settings-hint">
              内存中保留最近 {LOG_LIMIT} 条（当前 {logCount} 条），刷新页面后清空。
            </div>
          </div>
          <Button
            size="small"
            icon={<BugTwoTone />}
            aria-label="查看运行日志"
            onClick={() => setLogVisible(true)}
          >
            查看日志
          </Button>
        </Flex>
      </section>

      <LogDrawer visible={logVisible} onClose={() => setLogVisible(false)} />
    </Flex>
  );
};

export default SettingsPanel;