import type { ICTYunDesktop, IDesktopListItem } from "../types/ctyun";
import type { SDKTimers } from "./ctyun-sdk";

export const SDK_TIMEOUT_MS = 30_000;

interface RequestOptions {
  timers: SDKTimers;
  now?: () => number;
  onTimeout?: () => void;
  onLate?: (outcome: "resolved" | "rejected", error?: unknown) => void;
}

/** 浏览器可能推迟超时回调，SDK 请求结算时也要检查截止时间。 */
export function requestSDK<T>(
  name: string,
  action: () => T | Promise<T>,
  { timers, now = () => performance.now(), onTimeout, onLate }: RequestOptions,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const deadline = now() + SDK_TIMEOUT_MS;
    let expired = false;
    const expire = () => {
      expired = true;
      onTimeout?.();
      reject(new Error(`${name}超时（30 秒）`));
    };
    const timer = timers.setTimeout(expire, SDK_TIMEOUT_MS);
    const isLate = () => {
      timers.clearTimeout(timer);
      if (!expired && now() >= deadline) expire();
      return expired;
    };
    Promise.resolve().then(action).then((value) => {
      if (isLate()) onLate?.("resolved");
      else resolve(value);
    }, (error) => {
      if (isLate()) onLate?.("rejected", error);
      else reject(error);
    });
  });
}

/** 每个桌面列表页面共享一次在途请求，保活直接等待 SDK 结果，避免焦点刷新取消等待。 */
export function createDesktopListRequest(getDesktop: () => ICTYunDesktop, timers: SDKTimers) {
  let flight: Promise<IDesktopListItem[]> | undefined;
  function load() {
    flight ??= requestSDK("获取桌面列表", () => getDesktop().getDesktopPageList({
      getCnt: 20,
      desktopTypes: ["1", "2001", "2002"],
      desktopStateFilter: "",
    }), { timers }).finally(() => { flight = undefined; });
    return flight;
  }

  function refreshForBatch(refresh: () => void) {
    if (!flight) refresh();
    return load();
  }

  return { load, refreshForBatch };
}
