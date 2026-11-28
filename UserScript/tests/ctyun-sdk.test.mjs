import assert from "node:assert/strict";
import { test } from "node:test";
import {
  acquireCTYunRuntime,
  captureWebpackRequire,
  findCTYunContainer,
  isCTYunSDKApp,
  patchOfficialBundle,
  resolveCTYunServices,
} from "../src/utils/ctyun-sdk.ts";

const realTimers = {
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (timer) => clearTimeout(timer),
};

const moduleFactory = (source, exports = {}) => {
  const factory = () => exports;
  factory.toString = () => source;
  return factory;
};

const createRequire = (modules) => {
  const req = (id) => {
    const factory = modules[id];
    if (!factory) throw new Error(`missing module ${id}`);
    return factory();
  };
  req.m = modules;
  return req;
};

function createContainer({ tokens = [], map = true, instances = new Map() } = {}) {
  const bindings = new Map(tokens.map((token) => [token, [{}]]));
  return {
    _bindingDictionary: map ? { _map: bindings } : undefined,
    get(token) {
      if (!instances.has(token)) instances.set(token, new token());
      return instances.get(token);
    },
    bind() {
      return this;
    },
    isBound(token) {
      return instances.has(token) || bindings.has(token);
    },
  };
}

class DesktopService {
  getDesktopPageList() {}
  getDesktopList() {}
  createDesktopConnection() {}
  deleteDesktopConnection() {}
  connectDesktop() {}
}

class ClinkService {
  run() {}
  stop() {}
  exit() {}
  getClinkVersion() {}
}

class AuthService {
  getAuthProfile() {}
  logout() {}
}

test("从容器 binding 中解析出 desktop/clink/auth 单例", () => {
  const container = createContainer({ tokens: [DesktopService, ClinkService, AuthService] });
  const app = resolveCTYunServices(container, createRequire({}));

  assert.ok(app);
  assert.equal(app.desktop, container.get(DesktopService));
  assert.equal(app.clink, container.get(ClinkService));
  assert.equal(app.auth, container.get(AuthService));
  assert.equal(isCTYunSDKApp(app), true);
});

test("没有 binding 字典时按公开方法名扫描模块导出", () => {
  const container = createContainer({ map: false });
  const req = createRequire({
    100: moduleFactory("class DesktopService { getDesktopPageList() {} }", { D: DesktopService }),
    101: moduleFactory("class ClinkService { getClinkVersion() {} }", { C: ClinkService }),
    102: moduleFactory("class AuthService { getAuthProfile() {} }", { A: AuthService }),
  });

  const app = resolveCTYunServices(container, req);

  assert.ok(app);
  assert.equal(app.desktop.constructor, DesktopService);
  assert.equal(app.clink.constructor, ClinkService);
  assert.equal(app.auth.constructor, AuthService);
});

test("缺少 desktop 或 clink 时返回 undefined，等待调用方重试", () => {
  const container = createContainer({ tokens: [DesktopService] });
  assert.equal(resolveCTYunServices(container, createRequire({})), undefined);
});

test("按 Inversify 标记和构造语句定位容器模块", () => {
  const container = { get() {}, bind() {}, isBound() {} };
  const req = createRequire({
    33077: moduleFactory("var r=n(50071); function x() {}", { B7: 1 }),
    50071: moduleFactory("/* @inversifyjs/core */", {}),
    74408: moduleFactory("var r=n(50071); const o=new r.mc;", { kL: container }),
  });

  assert.equal(findCTYunContainer(req), container);
});

test("找不到 Inversify 标记时不误判容器", () => {
  const req = createRequire({
    1: moduleFactory("const o=new r.mc;", { kL: { get() {}, bind() {}, isBound() {} } }),
  });
  assert.equal(findCTYunContainer(req), undefined);
});

test("runtime 已加载时 push 假 chunk 会同步拿到 require", async () => {
  const req = createRequire({});
  const win = {
    webpackChunkclink_web: {
      push(chunk) {
        chunk[2](req);
        return 1;
      },
    },
  };

  assert.equal(await captureWebpackRequire(win, { timeoutMs: 100, timers: realTimers }), req);
});

test("runtime 未加载时先排队，随后由 runtime 回放", async () => {
  const req = createRequire({});
  const queue = [];
  const win = { webpackChunkclink_web: queue };
  const promise = captureWebpackRequire(win, { timeoutMs: 1000, timers: realTimers });

  assert.equal(queue.length, 1);
  queue[0][2](req);
  assert.equal(await promise, req);
});

test("runtime 一直不出现时超时", async () => {
  const win = { webpackChunkclink_web: [] };
  const promise = captureWebpackRequire(win, { timeoutMs: 10, timers: realTimers });
  await assert.rejects(promise, /webpack 运行时未就绪/);
});

test("acquireCTYunRuntime 从官方 runtime 解析完整 SDK", async () => {
  const container = createContainer({ tokens: [DesktopService, ClinkService, AuthService] });
  const req = createRequire({
    50071: moduleFactory("/* @inversifyjs/core */", {}),
    74408: moduleFactory("var r=n(50071); const o=new r.mc;", { kL: container }),
  });
  const win = {
    webpackChunkclink_web: {
      push(chunk) {
        chunk[2](req);
        return 1;
      },
    },
  };

  const app = await acquireCTYunRuntime(win, {
    timeoutMs: 100,
    waitMs: 100,
    pollMs: 1,
    timers: realTimers,
  });

  assert.equal(app.desktop.constructor, DesktopService);
  assert.equal(app.clink.constructor, ClinkService);
  assert.equal(app.auth.constructor, AuthService);
});

test("补丁只替换挂载点和 kL.get(Q)", () => {
  const source = 'const a = x.mount("#app"); const b = y.kL.get(z.Q);';
  assert.equal(
    patchOfficialBundle(source),
    "const a = x.version; const b = (window.__APP__ = y.kL.get(z.Q));",
  );
});

test("官方脚本结构变化时补丁直接报错", () => {
  assert.throws(() => patchOfficialBundle("nothing to patch"), /SDK 注入位置未匹配/);
  assert.throws(() => patchOfficialBundle('x.mount("#app")'), /SDK 注入位置未匹配/);
});

test("SDK 校验覆盖桌面列表与保活所需接口", () => {
  assert.equal(isCTYunSDKApp({
    desktop: {
      getDesktopPageList() {},
      createDesktopConnection() {},
      deleteDesktopConnection() {},
      connectDesktop() {},
    },
    clink: { run() {}, stop() {}, exit() {} },
  }), true);
  assert.equal(isCTYunSDKApp({}), false);
  assert.equal(isCTYunSDKApp({
    desktop: {
      getDesktopPageList() {},
      createDesktopConnection() {},
      deleteDesktopConnection() {},
      connectDesktop() {},
    },
    clink: { run() {}, stop() {} },
  }), false);
});