import { FC, useEffect } from "react";
import { Drawer, Flex, Tag } from "antd";
import useAssistant from "../../hooks/useAssistant";
import { isElectronClient } from "../../utils/env";
import {
  ASSISTANT_FRAME_ID,
  cancelManualAssistantLogin,
  handleAssistantMessage,
  styleAssistantFrame,
} from "../../utils/assistant";
import { ASSISTANT_URL } from "../../utils/assistant-auth";
import "./index.less";

const LoginDrawer: FC = () => {
  const { active, open, message, busy } = useAssistant();
  useEffect(() => {
    window.addEventListener("message", handleAssistantMessage);
    return () => window.removeEventListener("message", handleAssistantMessage);
  }, []);

  if (!isElectronClient || !active) return null;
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
      <iframe
        id={ASSISTANT_FRAME_ID}
        name={ASSISTANT_FRAME_ID}
        inert={busy}
        title="常驻云智助手"
        src={ASSISTANT_URL}
        className="assistant-frame"
        onLoad={styleAssistantFrame}
      />
    </Drawer>
  );
};

export default LoginDrawer;
