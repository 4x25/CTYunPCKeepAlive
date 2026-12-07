import { FC, useEffect } from "react";
import { Drawer, Flex, Tag } from "antd";
import useAssistant from "../../hooks/useAssistant";
import {
  ASSISTANT_FRAME_ID,
  cancelManualAssistantLogin,
  handleAssistantMessage,
  releaseAssistantFrame,
  styleAssistantFrame,
} from "../../utils/assistant";
import { ASSISTANT_URL } from "../../utils/assistant-auth";
import "./index.less";

const LoginDrawer: FC = () => {
  const { active, open, message, busy } = useAssistant();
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
      open={open}
      onClose={cancelManualAssistantLogin}
      title="登录云智助手"
      size="100vw"
      styles={{ body: { padding: 0, display: "flex", flexDirection: "column" } }}
    >
      <Flex className="assistant-status" align="center" justify="space-between" gap={8}>
        <Tag color="orange">
          {message}
        </Tag>
      </Flex>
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
