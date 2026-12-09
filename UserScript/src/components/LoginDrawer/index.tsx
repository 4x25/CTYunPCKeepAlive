import { FC, useEffect, useState } from "react";
import { Button, Drawer, Flex, Tag } from "antd";
import { ReloadOutlined } from "@ant-design/icons";
import useAssistant from "../../hooks/useAssistant";
import {
  ASSISTANT_FRAME_ID,
  cancelManualAssistantLogin,
  checkAssistantLogin,
  handleAssistantMessage,
  releaseAssistantFrame,
  refreshAssistantFrame,
  styleAssistantFrame,
} from "../../utils/assistant";
import { ASSISTANT_URL } from "../../utils/assistant-auth";
import "./index.less";

const LoginDrawer: FC = () => {
  const { active, open, debugOpen, message, busy } = useAssistant();
  const [refreshing, setRefreshing] = useState(false);
  const [checking, setChecking] = useState(false);
  const refresh = async () => {
    setRefreshing(true);
    try {
      await refreshAssistantFrame();
    } catch (error) {
      useAssistant.setState({ message: error instanceof Error ? error.message : "助手页面刷新失败，请重试" });
    } finally {
      setRefreshing(false);
    }
  };
  const checkLogin = async () => {
    setChecking(true);
    try {
      await checkAssistantLogin();
    } catch (error) {
      useAssistant.setState({ message: error instanceof Error ? error.message : "助手登录状态检测失败，请重试" });
    } finally {
      setChecking(false);
    }
  };
  useEffect(() => {
    window.addEventListener("message", handleAssistantMessage);
    return () => {
      window.removeEventListener("message", handleAssistantMessage);
      releaseAssistantFrame();
    };
  }, []);

  if (!active) return null;
  return (
    <Drawer
      forceRender
      destroyOnHidden={false}
      zIndex={1070}
      open={open || debugOpen}
      onClose={() => {
        useAssistant.setState({ debugOpen: false });
        if (open) cancelManualAssistantLogin();
      }}
      title={debugOpen ? "云智助手调试" : "登录云智助手"}
      extra={(
        <Flex gap={8}>
          <Button
            size="small"
            icon={<ReloadOutlined />}
            aria-label="刷新云智助手 iframe"
            loading={refreshing}
            disabled={busy || checking}
            onClick={() => void refresh()}
          >
            刷新
          </Button>
          <Button
            size="small"
            type="primary"
            loading={checking}
            disabled={busy || refreshing}
            onClick={() => void checkLogin()}
          >
            我已登录
          </Button>
        </Flex>
      )}
      size="100vw"
      styles={{ body: { padding: 0, display: "flex", flexDirection: "column" } }}
    >
      {message && (
        <Flex className="assistant-status" align="center" justify="space-between" gap={8}>
          <Tag color="orange">
            {message}
          </Tag>
        </Flex>
      )}
      {/* 开发脚本从本机 Vite 加载模块，跨域登录跳转后仍需要回环网络权限。 */}
      <iframe
        id={ASSISTANT_FRAME_ID}
        name={ASSISTANT_FRAME_ID}
        inert={busy}
        title="常驻云智助手"
        src={ASSISTANT_URL}
        allow={import.meta.env.DEV ? "local-network-access *; loopback-network *" : undefined}
        className="assistant-frame"
        onLoad={styleAssistantFrame}
      />
    </Drawer>
  );
};

export default LoginDrawer;
