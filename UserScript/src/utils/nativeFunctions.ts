import { MAIN_ORIGIN } from "./assistant-auth";

const { fetch, setTimeout, setInterval, clearTimeout, clearInterval } = (() => {
  let nativeWindow: Window = window;
  if (window.location.origin === MAIN_ORIGIN) {
    const iframe = document.createElement("iframe");
    iframe.style.display = "none";
    document.body.appendChild(iframe);
    nativeWindow = iframe.contentWindow!;
  }

  const fetch = nativeWindow.fetch.bind(window);
  const setTimeout = nativeWindow.setTimeout.bind(window);
  const setInterval = nativeWindow.setInterval.bind(window);
  const clearTimeout = nativeWindow.clearTimeout.bind(window);
  const clearInterval = nativeWindow.clearInterval.bind(window);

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
