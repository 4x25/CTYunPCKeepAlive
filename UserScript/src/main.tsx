import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { hookWindow } from "./utils";
import { unsafeWindow } from "$";
import { appVersion, scriptVersion, isElectronClient } from "./utils/env";
import { logger } from "./utils/logger";
import { installCredentialCapture } from "./utils/credential-capture";
import "./main.less";

// 移除冗余属性
logger.info("app", "app.started", "保活脚本启动", {
  scriptVersion, appVersion, environment: isElectronClient ? "Electron" : "UserScript",
});
try {
  hookWindow(unsafeWindow || window);
} catch (error) {
  logger.error("app", "app.initialization_failed", "页面环境初始化失败", { error });
  throw error;
}

const stopCredentialCapture = installCredentialCapture();
if (import.meta.hot) import.meta.hot.dispose(stopCredentialCapture);

ReactDOM.createRoot(
  (() => {
    const main = document.createElement("main");
    main.setAttribute("id", "CTYunPCKeepAlive");
    document.body.insertBefore(main, document.body.firstChild);
    return main;
  })()
).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
