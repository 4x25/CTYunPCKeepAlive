/** GitHub Release 版本信息。两种 tag：`v1.3.0`（客户端）和 `@2026.09.16`（用户脚本）。 */
export interface ReleaseInfo {
  tag_name: string;
  html_url: string;
  draft?: boolean;
  prerelease?: boolean;
}

export type ReleaseChannel = "electron" | "userscript";

const TAG_PATTERNS: Record<ReleaseChannel, RegExp> = {
  electron: /^v\d/,
  userscript: /^@\d/,
};

/** 去掉 tag 前缀，只保留版本号 */
export function releaseVersion(tag: string): string {
  return tag.replace(/^[@v]/, "").trim();
}

function numericParts(version: string): number[] | null {
  const parts = releaseVersion(version).split(".");
  const numbers = parts.map((part) => Number.parseInt(part, 10));
  return numbers.every((part) => Number.isFinite(part)) ? numbers : null;
}

/** 按点分段比较版本；日期版本（2026.09.16）与语义版本（1.3.0）同样适用 */
export function compareVersions(left: string, right: string): number {
  const a = numericParts(left);
  const b = numericParts(right);
  if (!a || !b) {
    const plainA = releaseVersion(left);
    const plainB = releaseVersion(right);
    return plainA === plainB ? 0 : plainA > plainB ? 1 : -1;
  }
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const diff = (a[index] ?? 0) - (b[index] ?? 0);
    if (diff) return diff > 0 ? 1 : -1;
  }
  return 0;
}

/** 在 Release 列表中寻找当前环境的最新正式版本（列表需按发布时间倒序） */
export function findLatestRelease(
  releases: readonly ReleaseInfo[],
  channel: ReleaseChannel,
): ReleaseInfo | null {
  return releases.find((release) => TAG_PATTERNS[channel].test(release.tag_name) &&
    !release.draft && !release.prerelease) ?? null;
}

export function hasNewerRelease(currentVersion: string, release: ReleaseInfo | null): boolean {
  return Boolean(release) && compareVersions(release!.tag_name, currentVersion) > 0;
}