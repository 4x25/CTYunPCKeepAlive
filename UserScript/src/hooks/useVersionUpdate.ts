import { useCallback, useRef, useState } from "react";
import { appVersion, isElectronClient, scriptVersion } from "../utils/env";
import { logger } from "../utils/logger";
import {
  clearTimeout as nativeClearTimeout,
  fetch as nativeFetch,
  setTimeout as nativeSetTimeout,
} from "../utils/nativeFunctions";
import {
  findLatestRelease,
  hasNewerRelease,
  releaseVersion,
  type ReleaseInfo,
} from "../utils/version-check";

const RELEASES_API = "https://api.github.com/repos/4x25/CTYunPCKeepAlive/releases?per_page=20";
const CHECK_TIMEOUT_MS = 15_000;

export interface VersionUpdateState {
  /** 当前环境对应的版本号 */
  currentVersion: string;
  latestVersion: string | null;
  hasUpdate: boolean;
  releaseUrl: string | null;
  loading: boolean;
  error: string | null;
  checkedAt: number | null;
  check: () => Promise<void>;
}

function messageOf(error: unknown): string {
  return error instanceof Error && error.message ? error.message : "检查版本更新失败";
}

async function fetchReleases(): Promise<ReleaseInfo[]> {
  const controller = new AbortController();
  const timer = nativeSetTimeout(() => controller.abort(), CHECK_TIMEOUT_MS);
  try {
    let response: Response;
    try {
      response = await nativeFetch(RELEASES_API, {
        headers: { Accept: "application/vnd.github+json" },
        cache: "no-store",
        signal: controller.signal,
      });
    } catch {
      if (controller.signal.aborted) throw new Error("检查版本更新超时");
      throw new Error("检查版本更新网络请求失败");
    }
    if (response.status === 403) {
      let detail = "";
      try {
        const body = await response.json() as { message?: unknown };
        detail = typeof body.message === "string" ? body.message : "";
      } catch {
        // 仅用于补充提示，响应体不可解析时按普通 HTTP 错误处理。
      }
      if (/rate limit/i.test(detail)) throw new Error("GitHub 接口请求次数已达上限，请稍后重试");
      throw new Error(`检查版本更新失败（HTTP ${response.status}）`);
    }
    if (!response.ok) throw new Error(`检查版本更新失败（HTTP ${response.status}）`);
    const data: unknown = await response.json();
    if (!Array.isArray(data)) throw new Error("检查版本更新响应格式异常");
    return data.filter((item): item is ReleaseInfo =>
      Boolean(item) && typeof item === "object" &&
      typeof (item as ReleaseInfo).tag_name === "string" &&
      typeof (item as ReleaseInfo).html_url === "string",
    );
  } finally {
    nativeClearTimeout(timer);
  }
}

/** 检查当前环境（Electron 客户端 / 用户脚本）是否有新版本。 */
export default function useVersionUpdate(): VersionUpdateState {
  const channel = isElectronClient ? "electron" : "userscript";
  const currentVersion = isElectronClient ? appVersion : scriptVersion;
  const [latestVersion, setLatestVersion] = useState<string | null>(null);
  const [hasUpdate, setHasUpdate] = useState(false);
  const [releaseUrl, setReleaseUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  const flight = useRef<Promise<void> | null>(null);
  const lastError = useRef<string | undefined>(undefined);

  const check = useCallback(() => {
    if (flight.current) return flight.current;
    setLoading(true);
    const promise = (async () => {
      try {
        const releases = await fetchReleases();
        const release = findLatestRelease(releases, channel);
        if (!release) throw new Error("未找到当前环境的最新版本");
        const latest = releaseVersion(release.tag_name);
        const newer = hasNewerRelease(currentVersion, release);
        setLatestVersion(latest);
        setHasUpdate(newer);
        setReleaseUrl(release.html_url);
        setCheckedAt(Date.now());
        setError(null);
        lastError.current = undefined;
        logger.info("update", "update.checked", "版本检查完成", {
          currentVersion, latestVersion: latest, hasUpdate: newer,
        });
        if (newer) {
          logger.info("update", "update.available", "发现新版本", {
            currentVersion, latestVersion: latest,
          });
        }
      } catch (cause) {
        const message = messageOf(cause);
        setError(message);
        if (lastError.current !== message) {
          lastError.current = message;
          logger.warn("update", "update.failed", "检查版本更新失败", { error: cause });
        }
      } finally {
        setLoading(false);
        flight.current = null;
      }
    })();
    flight.current = promise;
    return promise;
  }, [channel, currentVersion]);

  return {
    currentVersion,
    latestVersion,
    hasUpdate,
    releaseUrl,
    loading,
    error,
    checkedAt,
    check,
  };
}