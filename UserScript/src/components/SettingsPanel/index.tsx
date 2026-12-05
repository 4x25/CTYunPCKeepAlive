import { FC, useState } from "react";
import { Alert, Button, Flex, InputNumber, Space } from "antd";
import { BugTwoTone, SyncOutlined } from "@ant-design/icons";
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
  version: VersionUpdateState;
}

const SettingsPanel: FC<SettingsPanelProps> = ({
  interval,
  onIntervalChange,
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