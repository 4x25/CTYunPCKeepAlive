import assert from "node:assert/strict";
import { test } from "node:test";
import {
  compareVersions,
  findLatestRelease,
  hasNewerRelease,
  releaseVersion,
} from "../src/utils/version-check.ts";

const releases = [
  { tag_name: "@2026.09.20", html_url: "script-new", prerelease: false },
  { tag_name: "@2026.09.16", html_url: "script-current", prerelease: false },
  { tag_name: "v1.4.0", html_url: "app-new", prerelease: false },
  { tag_name: "v1.3.0", html_url: "app-current", prerelease: false },
  { tag_name: "@2026.09.25", html_url: "script-draft", draft: true },
  { tag_name: "v1.5.0", html_url: "app-pre", prerelease: true },
];

test("版本号比较同时支持日期和语义版本", () => {
  assert.equal(compareVersions("@2026.09.20", "2026.09.16"), 1);
  assert.equal(compareVersions("v1.3.0", "1.3.0"), 0);
  assert.equal(compareVersions("v1.3.1", "1.3.0"), 1);
  assert.equal(compareVersions("v1.3", "1.3.0"), 0);
  assert.equal(compareVersions("v1.2.9", "1.3.0"), -1);
});

test("只选择当前环境的最新正式版本", () => {
  const script = findLatestRelease(releases, "userscript");
  assert.equal(script?.tag_name, "@2026.09.20");
  const app = findLatestRelease(releases, "electron");
  assert.equal(app?.tag_name, "v1.4.0");
  assert.equal(findLatestRelease([], "electron"), null);
});

test("根据当前环境版本判断是否有更新", () => {
  assert.equal(hasNewerRelease("2026.09.16", releases[0]), true);
  assert.equal(hasNewerRelease("2026.09.20", releases[0]), false);
  assert.equal(hasNewerRelease("1.3.0", releases[2]), true);
  assert.equal(hasNewerRelease("1.4.0", releases[2]), false);
  assert.equal(hasNewerRelease("1.3.0", null), false);
});

test("releaseVersion 去掉脚本和客户端 tag 前缀", () => {
  assert.equal(releaseVersion("@2026.09.16"), "2026.09.16");
  assert.equal(releaseVersion("v1.3.0"), "1.3.0");
  assert.equal(releaseVersion("1.3.0"), "1.3.0");
});