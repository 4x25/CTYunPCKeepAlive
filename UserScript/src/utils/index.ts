import nativeFunctions, { clearTimeout, setTimeout } from "./nativeFunctions";
import { createKeepaliveRunner } from "./keepalive-task";
import { prepareAssistantKeepalive } from "./assistant-keepalive";
import { isElectronClient } from "./env";
import { logger } from "./logger";
import { pageWindow } from "./page-window";

export { doMission4 } from "./assistant";
export { canKeepalive } from "./keepalive-task";

export const wait = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

export function hookWindow(win = pageWindow) {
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
    const result = originalPushState.apply(this, args);
    win.dispatchEvent(new CustomEvent("pushstate"));
    return result;
  };
  win.history.replaceState = function (...args) {
    const result = originalReplaceState.apply(this, args);
    win.dispatchEvent(new CustomEvent("replacestate"));
    return result;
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
  getApp: () => pageWindow.__APP__,
  prepareAssistant: prepareAssistantKeepalive,
  browserPage: isElectronClient ? undefined : document,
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
      w: pageWindow.innerWidth,
      h: pageWindow.innerHeight,
    },
    desktopId: desktopInfo.desktopId,
    token: desktopInfo.token,
    // 只读预览连接，不认领桌面交互会话。
    deviceType: 100,
    displayOnly: true,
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
