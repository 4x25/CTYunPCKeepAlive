import { unsafeWindow } from "$";
import { version } from "../../package.json";

export const appVersion =
  (unsafeWindow || window).CTYunPCKeepAliveAppVersion || "0.0.0";

export const scriptVersion = version;

export const isElectronClient =
  Boolean((unsafeWindow || window).CTYunPCKeepAliveAppVersion) && /Electron\//.test(navigator.userAgent);
