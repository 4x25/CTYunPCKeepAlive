import { version } from "../../package.json";
import { pageWindow } from "./page-window";

export const appVersion =
  pageWindow.CTYunPCKeepAliveAppVersion || "0.0.0";

export const scriptVersion = version;

export const isElectronClient =
  Boolean(pageWindow.CTYunPCKeepAliveAppVersion) && /Electron\//.test(navigator.userAgent);
