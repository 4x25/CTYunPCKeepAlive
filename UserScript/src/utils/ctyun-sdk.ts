import type { ICTYun, ICTYunAuth, ICTYunDesktop, ICTYunSDKApp } from "../types/ctyun";

const CHUNK_GLOBAL = "webpackChunkclink_web";
const INVS_MARKER = "@inversifyjs/core";
const DEFAULT_RUNTIME_TIMEOUT_MS = 20_000;
const DEFAULT_SERVICE_WAIT_MS = 5_000;
const DEFAULT_POLL_MS = 100;

export interface SDKTimers {
  setTimeout(callback: () => void, ms: number): number;
  clearTimeout(timer: number): void;
}

const defaultTimers: SDKTimers = {
  setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
  clearTimeout: (timer) => globalThis.clearTimeout(timer),
};

export interface WebpackRequire {
  (id: string | number): Record<string, unknown>;
  m: Record<string, (module: unknown, exports: Record<string, unknown>, require: WebpackRequire) => void>;
}

type WebpackChunkRuntime = (require: WebpackRequire) => void;
type WebpackChunk = [unknown[], Record<string, unknown>, WebpackChunkRuntime?];

interface WebpackChunkQueue extends Array<WebpackChunk> {
  push(chunk: WebpackChunk): number;
}

export type SDKWindow = Window & {
  webpackChunkclink_web?: WebpackChunkQueue;
};

export interface CaptureOptions {
  timeoutMs?: number;
  timers?: SDKTimers;
}

export interface RuntimeOptions extends CaptureOptions {
  waitMs?: number;
  pollMs?: number;
}

interface ContainerLike {
  get(token: unknown): unknown;
  bind(token: unknown): unknown;
  isBound(token: unknown): boolean;
  _bindingDictionary?: {
    _map?: Map<unknown, unknown>;
  };
}

type ServiceCheck = (proto: Record<string, unknown>) => boolean;

function sourceOf(req: WebpackRequire, id: string): string | undefined {
  try {
    return String(req.m[id]);
  } catch {
    return undefined;
  }
}

function isContainer(value: unknown): value is ContainerLike {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<ContainerLike>;
  return typeof candidate.get === "function"
    && typeof candidate.bind === "function"
    && typeof candidate.isBound === "function";
}

export function isCTYunSDKApp(value: unknown): value is ICTYunSDKApp {
  if (!value || typeof value !== "object") return false;
  const app = value as Partial<ICTYunSDKApp>;
  return typeof app.desktop?.getDesktopPageList === "function"
    && typeof app.desktop?.createDesktopConnection === "function"
    && typeof app.desktop?.deleteDesktopConnection === "function"
    && typeof app.desktop?.connectDesktop === "function"
    && typeof app.clink?.run === "function"
    && typeof app.clink?.stop === "function"
    && typeof app.clink?.exit === "function";
}

/**
 * 向官方页面的 webpack 运行时投递一个假 chunk，拿到 __webpack_require__。
 * runtime 已加载时会同步回调；尚未加载时等 runtime 启动后回放。
 */
export function captureWebpackRequire(
  win: SDKWindow,
  { timeoutMs = DEFAULT_RUNTIME_TIMEOUT_MS, timers = defaultTimers }: CaptureOptions = {},
): Promise<WebpackRequire> {
  return new Promise((resolve, reject) => {
    const queue = win.webpackChunkclink_web ?? (win.webpackChunkclink_web = [] as WebpackChunkQueue);
    let settled = false;
    let timer: number | undefined;

    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) timers.clearTimeout(timer);
      reject(error);
    };

    timer = timers.setTimeout(() => {
      fail(new Error("官方 webpack 运行时未就绪"));
    }, timeoutMs);

    const chunk: WebpackChunk = [
      [`ctyun-sdk-${Date.now()}-${Math.random().toString(36).slice(2)}`],
      {},
      (req) => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) timers.clearTimeout(timer);
        resolve(req);
      },
    ];

    try {
      queue.push(chunk);
    } catch (error) {
      fail(error);
    }
  });
}

/**
 * 通过 Inversify 核心模块标记定位容器模块，再取出容器单例。
 */
export function findCTYunContainer(req: WebpackRequire): ContainerLike | undefined {
  const ids = Object.keys(req.m ?? {});
  const inversifyId = ids.find((id) => sourceOf(req, id)?.includes(INVS_MARKER));
  if (!inversifyId) return undefined;

  const importerMarker = `(${inversifyId})`;
  const importers = ids.filter((id) => sourceOf(req, id)?.includes(importerMarker));
  // 优先只执行“构造容器”的模块，避免提前执行无关服务模块。
  const constructors = importers.filter((id) => /\bnew\s+[\w$]+\.[\w$]+/.test(sourceOf(req, id) ?? ""));
  const candidates = constructors.length ? constructors : importers;

  for (const id of candidates) {
    let exports: Record<string, unknown>;
    try {
      exports = req(id);
    } catch {
      continue;
    }
    for (const value of Object.values(exports)) {
      if (isContainer(value)) return value;
    }
  }

  return undefined;
}

function boundTokens(container: ContainerLike): Function[] {
  const map = container._bindingDictionary?._map;
  if (!(map instanceof Map)) return [];
  return [...map.keys()].filter((token): token is Function => typeof token === "function");
}

function isDesktopProto(proto: Record<string, unknown>): boolean {
  return typeof proto.getDesktopPageList === "function"
    && typeof proto.getDesktopList === "function"
    && typeof proto.createDesktopConnection === "function"
    && typeof proto.deleteDesktopConnection === "function"
    && typeof proto.connectDesktop === "function";
}

function isClinkProto(proto: Record<string, unknown>): boolean {
  return typeof proto.run === "function"
    && typeof proto.stop === "function"
    && typeof proto.exit === "function"
    && typeof proto.getClinkVersion === "function";
}

function isAuthProto(proto: Record<string, unknown>): boolean {
  return typeof proto.getAuthProfile === "function"
    && typeof proto.logout === "function";
}

/**
 * binding 字典不可用时的兜底：按公开方法名扫描模块导出。
 */
function scanModuleExports(req: WebpackRequire, marker: string, check: ServiceCheck): Function | undefined {
  for (const id of Object.keys(req.m ?? {})) {
    const source = sourceOf(req, id);
    if (!source?.includes(marker)) continue;

    let exports: Record<string, unknown>;
    try {
      exports = req(id);
    } catch {
      continue;
    }

    for (const value of Object.values(exports)) {
      if (typeof value === "function" && value.prototype && check(value.prototype as Record<string, unknown>)) {
        return value;
      }
    }
  }
  return undefined;
}

/**
 * 从官方容器解析当前项目需要的 SDK 服务。
 * 服务尚未注册时返回 undefined，由调用方轮询等待。
 */
export function resolveCTYunServices(
  container: ContainerLike,
  req: WebpackRequire,
): ICTYunSDKApp | undefined {
  const tokens = boundTokens(container);
  const useBindings = tokens.length > 0;

  const pick = (marker: string, check: ServiceCheck): Function | undefined => {
    if (useBindings) {
      return tokens.find((token) => {
        const proto = token.prototype as Record<string, unknown> | undefined;
        return proto ? check(proto) : false;
      });
    }
    return scanModuleExports(req, marker, check);
  };

  const desktopToken = pick("getDesktopPageList", isDesktopProto);
  const clinkToken = pick("getClinkVersion", isClinkProto);
  const authToken = pick("getAuthProfile", isAuthProto);
  if (!desktopToken || !clinkToken) return undefined;

  try {
    const desktop = container.get(desktopToken) as ICTYunDesktop;
    const clink = container.get(clinkToken) as ICTYun;
    const auth = authToken ? (container.get(authToken) as ICTYunAuth) : undefined;
    const app: ICTYunSDKApp = { desktop, clink, auth };
    return isCTYunSDKApp(app) ? app : undefined;
  } catch {
    return undefined;
  }
}

function sleep(ms: number, timers: SDKTimers): Promise<void> {
  return new Promise((resolve) => {
    timers.setTimeout(() => resolve(), ms);
  });
}

const runtimePromises = new WeakMap<SDKWindow, Promise<ICTYunSDKApp>>();

/**
 * 复用官方页面的 webpack 运行时解析 SDK 单例。
 * 同一个 window 只捕获一次；失败后清除缓存，允许下次重试。
 */
export function acquireCTYunRuntime(
  win: SDKWindow,
  options: RuntimeOptions = {},
): Promise<ICTYunSDKApp> {
  const cached = runtimePromises.get(win);
  if (cached) return cached;

  const { waitMs = DEFAULT_SERVICE_WAIT_MS, pollMs = DEFAULT_POLL_MS, timers = defaultTimers } = options;
  const promise = (async () => {
    const req = await captureWebpackRequire(win, options);
    const container = findCTYunContainer(req);
    if (!container) throw new Error("未找到官方依赖注入容器");

    const deadline = Date.now() + waitMs;
    for (;;) {
      const app = resolveCTYunServices(container, req);
      if (app) return app;
      if (Date.now() >= deadline) throw new Error("等待官方 SDK 服务注册超时");
      await sleep(pollMs, timers);
    }
  })().catch((error: unknown) => {
    runtimePromises.delete(win);
    throw error;
  });

  runtimePromises.set(win, promise);
  return promise;
}

/**
 * 旧兜底：下载官方 bundle，跳过挂载并注入 window.__APP__。
 */
export function patchOfficialBundle(source: string): string {
  if (!source.includes('.mount("#app")') || !/\w+\.kL\.get\(\w+\.Q\)/.test(source)) {
    throw new Error("官方脚本结构发生变化，SDK 注入位置未匹配");
  }
  return source
    .replace('.mount("#app")', ".version")
    .replace(/\w+\.kL\.get\(\w+\.Q\)/, (match) => `(window.__APP__ = ${match})`);
}

export async function createPatchedSDKUrl(
  fetchImpl: typeof fetch,
  doc: Document = document,
): Promise<string> {
  const scriptUrl = doc.querySelector('script[src*="main."]')?.getAttribute("src");
  if (!scriptUrl) throw new Error("未找到官方 main 脚本");
  const response = await fetchImpl(scriptUrl);
  if (!response.ok) throw new Error(`官方脚本下载失败：HTTP ${response.status}`);
  const code = patchOfficialBundle(await response.text());
  return URL.createObjectURL(new Blob([code], { type: "application/javascript" }));
}

export function hasOfficialDialog(): boolean {
  const dialog = document.getElementById("app")?.__vue_app__?.config.globalProperties.$dialog;
  return typeof dialog?.open === "function";
}

export function openOfficialDialog(name: string, options?: unknown): boolean {
  const dialog = document.getElementById("app")?.__vue_app__?.config.globalProperties.$dialog;
  if (!dialog || typeof dialog.open !== "function") return false;
  dialog.open(name, options);
  return true;
}