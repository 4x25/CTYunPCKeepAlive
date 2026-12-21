export function memoryStorage(entries = []) {
  const values = new Map(entries);
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
  };
}

function eventTarget() {
  const listeners = new Map();
  return {
    addEventListener(type, handler) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(handler);
    },
    removeEventListener(type, handler) { listeners.get(type)?.delete(handler); },
    emit(type, event) {
      for (const handler of [...(listeners.get(type) || [])]) handler(event);
    },
  };
}

/** 使用稳定的 WindowProxy 和异步结构化克隆模拟跨域 iframe，父页面不能读取子页面 DOM。 */
export function createAssistantFrame(installReceiver, url = "https://eaichat.ctyun.cn/chat/#/aichat") {
  const parent = eventTarget();
  const child = {
    ...eventTarget(),
    name: "CTYunPCKeepAlive-assistant",
    location: new URL(url),
    history: {
      state: { fixture: true },
      replaceState(state, _title, value) { this.state = state; child.location.href = value; },
    },
    localStorage: memoryStorage(),
    sessionStorage: memoryStorage(),
    innerWidth: 900,
    innerHeight: 500,
    crypto: globalThis.crypto,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    getComputedStyle: (element) => ({ display: element.display || "block", visibility: element.visibility || "visible" }),
    Event,
    HTMLInputElement: class {
      readOnly = false;
      set value(value) { this.current = value; }
      get value() { return this.current || ""; }
      dispatchEvent() {}
    },
    httpReady: !new URL(url).hash.startsWith("#/login"),
  };
  const sent = [];
  const replies = [];
  const childProxy = {
    postMessage(data, targetOrigin) {
      sent.push({ data: structuredClone(data), targetOrigin });
      if (targetOrigin !== "*" && targetOrigin !== child.location.origin) return;
      const event = { data: structuredClone(data), origin: "https://pc.ctyun.cn", source: parentProxy };
      queueMicrotask(() => child.emit("message", event));
    },
  };
  Object.defineProperties(childProxy, {
    document: { get() { throw new Error("父页面不能读取跨域 document"); } },
    location: { get() { throw new Error("父页面不能读取跨域 location"); } },
  });
  const parentProxy = {
    postMessage(data, targetOrigin) {
      if (targetOrigin !== "https://pc.ctyun.cn") return;
      const event = { data: structuredClone(data), origin: child.location.origin, source: childProxy, targetOrigin };
      replies.push(event);
      queueMicrotask(() => parent.emit("message", event));
    },
  };
  child.parent = parentProxy;
  const frame = { ...eventTarget(), contentWindow: childProxy, inert: false };
  let stopReceiver = () => {};
  let currentSrc = url;
  const fixture = {
    parent, child, frame, childProxy, parentProxy, sent, replies,
    onNavigate: (value) => value,
    onSubmit: () => {},
    loginClicks: 0,
    reloads: 0,
    verificationRequired: false,
    verificationMessage: "",
    verificationMessageHidden: false,
    loginError: false,
    stop: () => stopReceiver(),
    navigate(value) {
      stopReceiver();
      child.location = new URL(fixture.onNavigate(value));
      child.httpReady = child.location.origin === "https://eaichat.ctyun.cn" &&
        !child.location.hash.startsWith("#/login");
      child.location.reload = reload;
      child.document = makeDocument();
      stopReceiver = installReceiver(child);
      frame.emit("load", {});
    },
    loginSuccess(returnUrl = "https://eaichat.ctyun.cn/chat/#/aichat") {
      parentProxy.postMessage({ eventType: "login-success", payload: { returnUrl } }, "https://pc.ctyun.cn");
    },
  };
  function makeDocument() {
    const username = new child.HTMLInputElement();
    const password = new child.HTMLInputElement();
    const documentEvents = eventTarget();
    const visibleElement = { getClientRects: () => [{}] };
    const loginButton = {
      textContent: "安全登录",
      disabled: false,
      closest(selector) { return selector === "button" ? loginButton : null; },
      click: () => fixture.onSubmit({ username: username.value, password: password.value }),
    };
    const loginEntry = {
      ...visibleElement,
      textContent: "立即登录",
      click() {
        fixture.loginClicks++;
        fixture.navigate("https://desk.ctyun.cn/cloudB/dy/iam/#/universal/login");
      },
    };
    const doc = {
      ...documentEvents,
      readyState: "complete", defaultView: child, location: child.location, cookie: "",
      getElementById: () => ({}),
      querySelector(selector) {
        if (selector.includes("el-message")) return fixture.loginError ? visibleElement : null;
        if (!/^#\/(?:universal\/)?login(?:\?|$)/.test(child.location.hash)) return null;
        if (selector.includes("手机号/邮箱/账号名")) return username;
        if (selector.includes('placeholder="密码"')) return password;
        return null;
      },
      querySelectorAll(selector) {
        if (selector.includes("one-time-code")) return fixture.verificationRequired ? [visibleElement] : [];
        if (selector.includes(".el-message")) return fixture.verificationMessage ? [{
          ...visibleElement, textContent: fixture.verificationMessage,
          display: fixture.verificationMessageHidden ? "none" : "block",
        }] : [];
        if (selector !== "button") return [];
        if (child.location.origin === "https://desk.ctyun.cn") {
          return [loginButton];
        }
        return [loginEntry];
      },
    };
    visibleElement.ownerDocument = doc;
    loginEntry.ownerDocument = doc;
    fixture.loginForm = { username, password, button: loginButton };
    return doc;
  }
  function reload() {
    fixture.reloads++;
    queueMicrotask(() => fixture.navigate(child.location.href));
  }
  Object.defineProperties(frame, {
    contentDocument: { get() { throw new Error("父页面不能读取跨域 contentDocument"); } },
    src: {
      get: () => currentSrc,
      set(value) { currentSrc = value; queueMicrotask(() => fixture.navigate(value)); },
    },
  });
  child.document = makeDocument();
  child.location.reload = reload;
  stopReceiver = installReceiver(child);
  return fixture;
}
