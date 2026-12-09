import { ASSISTANT_ORIGIN } from "./assistant-auth";
import { AssistantHttpError } from "./assistant-response";

type ModuleExports = Record<string, unknown>;
type WebpackRuntime = ((id: string) => ModuleExports) & {
  m: Record<string, (...args: any[]) => any>;
};
const webpackRuntimes = new WeakMap<Document, WebpackRuntime>();
const esmModules = new WeakMap<Document, Promise<ModuleExports>>();

/**
 * 复用助手页面的官方模块。新版从页面资源清单定位 ESM，旧版复用 webpack runtime。
 * 导入在助手窗口执行，保证拿到页面已有的认证、签名和 store 单例。
 */
export async function loadAssistantModule(
  win: Window,
  matches: (source: string) => boolean,
): Promise<ModuleExports | undefined> {
  if (win.location.origin !== ASSISTANT_ORIGIN) {
    throw new AssistantHttpError("configuration", "助手 HTTP 请求来源不匹配");
  }
  const doc = win.document;
  const existing = esmModules.get(doc);
  if (existing) return existing;

  const urls = new Set(Array.from(
    doc.querySelectorAll<HTMLLinkElement | HTMLScriptElement>('link[rel="modulepreload"][href], script[type="module"][src]'),
  ).flatMap((element) => {
    const value = element.getAttribute("href") || element.getAttribute("src");
    if (!value) return [];
    const url = new URL(value, win.location.href);
    return url.origin === ASSISTANT_ORIGIN && !url.username && !url.password &&
      /^\/chat\/js\/apis-[\w-]+\.js$/.test(url.pathname) && !url.search && !url.hash ? [url.href] : [];
  }));
  if (urls.size > 1) throw new AssistantHttpError("configuration", "助手协议模块存在多个版本，请刷新页面");
  if (urls.size === 1) {
    const url = [...urls][0];
    const flight = new Promise<ModuleExports>((resolve, reject) => {
      const timer = setTimeout(() => reject(new AssistantHttpError(
        "configuration", "助手协议模块加载超时，请刷新页面后重试",
      )), 15_000);
      // 使用 iframe 自己的 Function 和模块缓存，Electron 主站不能在自己的 realm 导入助手模块。
      Promise.resolve().then(() => {
        const pageWindow = win as Window & typeof globalThis;
        return pageWindow.Function("url", "return import(url)")(url) as Promise<ModuleExports>;
      }).then(resolve, () => reject(new AssistantHttpError(
        "configuration", "助手协议模块加载失败，请刷新页面后重试",
      ))).finally(() => clearTimeout(timer));
    });
    // 同一文档只导入一次；失败也保留结果，避免状态轮询重复加载或初始化官方模块。
    esmModules.set(doc, flight);
    return flight;
  }

  let runtime = webpackRuntimes.get(doc);
  if (!runtime) {
    const chunks = (win as unknown as Record<string, unknown>).webpackChunkecloud_ai_assistant_web;
    if (!Array.isArray(chunks)) return;
    const captured: { runtime?: WebpackRuntime } = {};
    chunks.push([[`ctyun-keepalive-runtime-${crypto.randomUUID()}`], {}, (value: WebpackRuntime) => { captured.runtime = value; }]);
    runtime = captured.runtime;
    if (!runtime?.m) return;
    webpackRuntimes.set(doc, runtime);
  }
  const ids = Object.keys(runtime.m).filter((key) => matches(Function.prototype.toString.call(runtime!.m[key])));
  if (ids.length !== 1) throw new AssistantHttpError("configuration", "无法识别助手协议模块，请刷新页面");
  return runtime(ids[0]);
}
