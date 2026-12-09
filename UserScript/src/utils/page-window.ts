import { unsafeWindow } from "$";

/**
 * 页面真实 window。
 * 用户脚本管理器的沙箱里 window 是包装对象，原生方法或页面全局必须用它；
 * Electron 主世界注入时没有 unsafeWindow，回退到 window。
 */
export const pageWindow = (unsafeWindow || window) as Window & typeof globalThis;
