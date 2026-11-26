import { unsafeWindow } from "$";
import dayjs from "dayjs";
import nativeFunctions, { clearTimeout, setTimeout } from "./nativeFunctions";
import { createKeepaliveRunner } from "./keepalive-task";
import { logger } from "./logger";
import useLog from "../hooks/useLog";
import useSettings from "../hooks/useSettings";

export { canKeepalive } from "./keepalive-task";

export const wait = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

export function hookWindow(win = window) {
  // 移除遥测
  win.localStorage.setItem("ctct.disabled", "1");
  // 设置云电脑纵向列表展示
  win.localStorage.setItem("currentDirection", "1");
  win.Object.defineProperty(win, "innerWidth", {
    value: screen.width,
    writable: false,
    configurable: false,
  });
  win.Object.defineProperty(win, "innerHeight", {
    value: screen.height,
    writable: false,
    configurable: false,
  });
  win.ctct = win.ctct || {};
  Object.assign(win.ctct, {
    identify: () => {},
    init: () => {},
    track: () => {},
  });

  const originalPushState = win.history.pushState;
  const originalReplaceState = win.history.replaceState;

  win.history.pushState = function (...args) {
    const event = new CustomEvent("pushstate", { detail: { args } });
    win.dispatchEvent(event);
    return originalPushState.apply(this, args);
  };
  win.history.replaceState = function (...args) {
    const event = new CustomEvent("replacestate", { detail: { args } });
    win.dispatchEvent(event);
    return originalReplaceState.apply(this, args);
  };

  (
    ["setTimeout", "setInterval", "clearTimeout", "clearInterval"] as const
  ).forEach((name) => {
    if (
      win[name].toString() !== nativeFunctions[name].toString() ||
      win[name].name !== nativeFunctions[name].name
    ) {
      try {
        Object.defineProperty(win, name, {
          value: nativeFunctions[name],
          writable: false,
          configurable: false,
          enumerable: true,
        });
        logger.debug("app", "timer.restored", "已恢复原生计时函数", { name });
      } catch (e) {
        logger.warn("app", "timer.restore_failed", "原生计时函数恢复失败，可能影响调度", { name, error: e });
      }
    }
  });
}

export interface IDesktopInfo {
  nickName: string;
  caCert: string;
  clientCert: string;
  clientKey: string;
  clientStrategy: number;
  clinkLvsInHost: string;
  clipBoardIn: boolean;
  clipBoardOut: boolean;
  desktopId: string;
  dragFileIn: boolean;
  dragFileOut: boolean;
  host: string;
  internalIp: string;
  internalPort: number;
  osName: string;
  osType: number;
  port: number;
  tenantMemberAccount: string;
  token: string;
}

export const runKeepalive = createKeepaliveRunner({
  getApp: () => (unsafeWindow || window).__APP__,
  timers: { setTimeout, clearTimeout },
  createConfig: (desktopInfo) => ({
    uri: `wss://${desktopInfo.clinkLvsInHost}/clinkProxy/${desktopInfo.desktopId}`,
    servername: `${desktopInfo.host}:${desktopInfo.port}`,
    host: desktopInfo.internalIp,
    port: desktopInfo.internalPort,
    cert: desktopInfo.clientCert,
    ca: desktopInfo.caCert,
    ssl: true,
    key: desktopInfo.clientKey,
    screen: {
      w: (unsafeWindow || window).innerWidth,
      h: (unsafeWindow || window).innerHeight,
    },
    desktopId: desktopInfo.desktopId,
    token: desktopInfo.token,
    deviceType: 60,
    deviceCode:
      localStorage.getItem("web_device_code") ||
      localStorage.getItem("web_phone_device_code"),
    osType: desktopInfo.osType,
    osName: desktopInfo.osName,
    userAccount: desktopInfo.tenantMemberAccount,
    clipBoardIn: desktopInfo.clipBoardIn,
    clipBoardOut: desktopInfo.clipBoardOut,
    dragFileIn: desktopInfo.dragFileIn,
    dragFileOut: desktopInfo.dragFileOut,
    clientStrategy: desktopInfo.clientStrategy,
    oqs: 0,
    flowChartConfig: 2,
    picUpperFrameRatio: 15,
    picQulity: 4,
    videoQulity: 3,
    subjpegQuality: 90,
    videoFrameRatio: 25,
  }),
});

export function doMission4(onLog = useLog.getState().addLog) {
  return new Promise<void>((resolve, reject) => {
    const iframe = document.createElement("iframe");
    iframe.setAttribute("src", "https://eaichat.ctyun.cn/chat/#/aichat");
    iframe.setAttribute(
      "style",
      "position: fixed; top: 100vh; display: block; width: 1920px; height: 1080px;",
    );
    iframe.onload = async () => {
      iframe.onload = null;
      try {
        onLog("【AI任务】页面已加载，等待3秒后填写提问");
        await wait(3 * 1000);
        const location = iframe.contentWindow?.location;
        const document = iframe.contentWindow?.document;
        if (
          !location ||
          location.origin !== "https://eaichat.ctyun.cn" ||
          location.hash.startsWith("#/login")
        ) {
          useSettings.getState().setAutoMission4(false);
          throw new Error("未检测到登录信息");
        }
        const input = document?.querySelector<HTMLElement>('.input-box[contenteditable="true"]');
        if (!input) {
          throw new Error("未找到提问输入框");
        }
        const question = `${dayjs().format("YYYY年MM月DD日")}新闻`;
        input.innerText = question;
        onLog(`【AI任务】[2/3] 已填写提问：${question}，等待3秒后发送`);
        await wait(3 * 1000);
        const sendButton = document?.querySelector<HTMLElement>(".send-button:has( > .iconfont-v3.icon-v3-fasong)");
        if (!sendButton) {
          throw new Error("未找到发送按钮");
        }
        sendButton.click();
        onLog("【AI任务】[3/3] 已点击发送按钮，等待3秒后清理页面");
        await wait(3 * 1000);
        onLog("【AI任务】提问发送流程完成");
        resolve();
      } catch (error) {
        onLog(`【AI任务】失败：${(error as Error).message}`);
        reject(error);
      } finally {
        iframe.remove();
        onLog("【AI任务】页面已清理");
      }
    };
    onLog("【AI任务】[1/3] 打开 https://eaichat.ctyun.cn/chat/#/aichat");
    document.body.appendChild(iframe);
  });
}
