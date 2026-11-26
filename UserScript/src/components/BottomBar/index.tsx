import { FC, Fragment, useRef, useState } from "react";
import { useRequest } from "ahooks";
import { Badge, Button, Flex, Tooltip } from "antd";
import { BugTwoTone, GithubOutlined } from "@ant-design/icons";
import { appVersion, scriptVersion } from "../../utils/env";
import { logger } from "../../utils/logger";
import LogDrawer from "../LogDrawer";
import "./index.less";

const BottomBar: FC<{}> = ({}) => {
  const [logVisible, setLogVisible] = useState(false);
  const [hasUpdate, setHasUpdate] = useState(!appVersion);
  const lastError = useRef<string | undefined>(undefined);
  const notifiedVersion = useRef("");

  const { data } = useRequest(
    async () => {
      const response = await fetch("https://api.github.com/repos/4x25/CTYunPCKeepAlive/releases/latest", {
        mode: "cors", cache: "no-cache",
      });
      if (!response.ok) throw new Error(`更新检查返回 HTTP ${response.status}`);
      const res = await response.json();
      if (typeof res.tag_name !== "string") throw new Error("更新检查响应缺少版本号");
      return res as {
        tag_name: string;
        html_url: string;
      };
    },
    {
      ready: !hasUpdate,
      pollingInterval: hasUpdate ? undefined : 60 * 60 * 1000,
      onError: (error) => {
        if (lastError.current === String(error)) return;
        lastError.current = String(error);
        logger.warn("update", "update.failed", "检查客户端更新失败", { error });
      },
      onSuccess: (data) => {
        if (lastError.current !== undefined) {
          logger.info("update", "update.recovered", "更新检查已恢复");
          lastError.current = undefined;
        }
        if (!appVersion) {
          setHasUpdate(true);
          return;
        }
        if (data.tag_name) {
          const [x, y, z] = appVersion
            .replace("v", "")
            .split(".")
            .map((i) => Number(i));
          const [newX, newY, newZ] = data.tag_name
            .replace("v", "")
            .split(".")
            .map((i) => Number(i));
          if (
            newX > x ||
            (newX === x && newY > y) ||
            (newX === x && newY === y && newZ > z)
          ) {
            if (notifiedVersion.current !== data.tag_name) {
              notifiedVersion.current = data.tag_name;
              logger.info("update", "update.available", "发现新的客户端版本", {
                currentVersion: appVersion, latestVersion: data.tag_name,
              });
            }
            setHasUpdate(true);
            return;
          }
        }
        setHasUpdate(false);
      },
    },
  );

  return (
    <Fragment>
      <Flex className="bottom-bar">
        <Button
          style={{ borderRadius: 0, flexGrow: 1 }}
          type="text"
          icon={<GithubOutlined />}
          target="_blank"
          href={
            hasUpdate
              ? data?.html_url ||
                "//github.com/4x25/CTYunPCKeepAlive/releases/tag/v1.1.0"
              : `//github.com/4x25/CTYunPCKeepAlive/releases/tag/@${scriptVersion}`
          }
        >
          {hasUpdate ? (
            <Badge count={`检测到新版本：${data?.tag_name || "v1.1.0"}`} />
          ) : (
            `UserScript@${scriptVersion}`
          )}
        </Button>

        <Tooltip title="运行日志">
          <Button
            style={{ borderRadius: 0 }}
            type="text"
            icon={<BugTwoTone />}
            aria-label="运行日志"
            onClick={() => setLogVisible(true)}
          />
        </Tooltip>
      </Flex>

      <LogDrawer visible={logVisible} onClose={() => setLogVisible(false)} />
    </Fragment>
  );
};

export default BottomBar;
