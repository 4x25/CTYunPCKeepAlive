import { MAIN_ORIGIN } from "./assistant-auth";
import { pageWindow } from "./page-window";

const { fetch, setTimeout, setInterval, clearTimeout, clearInterval } = (() => {
  let nativeWindow: Window = window;
  if (window.location.origin === MAIN_ORIGIN) {
    const iframe = document.createElement("iframe");
    iframe.style.display = "none";
    document.body.appendChild(iframe);
    nativeWindow = iframe.contentWindow!;
  }

  // 原生方法必须绑定页面真实窗口，沙箱代理对象会触发 Illegal invocation。
  const fetch = nativeWindow.fetch.bind(pageWindow);
  const setTimeout = nativeWindow.setTimeout.bind(pageWindow);
  const setInterval = nativeWindow.setInterval.bind(pageWindow);
  const clearTimeout = nativeWindow.clearTimeout.bind(pageWindow);
  const clearInterval = nativeWindow.clearInterval.bind(pageWindow);

  return { fetch, setTimeout, setInterval, clearTimeout, clearInterval };
})();

export { fetch, setTimeout, setInterval, clearTimeout, clearInterval };

export default {
  fetch,
  setTimeout,
  setInterval,
  clearTimeout,
  clearInterval,
};
