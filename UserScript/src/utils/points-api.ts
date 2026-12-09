/**
 * 积分中心数据：与顶部「积分中心」按钮打开的 iframe（points.html）使用同一组
 * selforder 接口；请求头按 iframe 父页 getPublicParams 的口径重建。
 */
import { md5 } from "js-md5";
import { GM_xmlhttpRequest } from "$";
import { isElectronClient } from "./env";
import { logger } from "./logger";
import { upstreamMessage } from "./errors";
import {
  clearTimeout as nativeClearTimeout,
  fetch as nativeFetch,
  setTimeout as nativeSetTimeout,
} from "./nativeFunctions";
import {
  aggregatePointRows,
  normalizePointTask,
  type RawPointRow,
  type RawPointTask,
} from "./task-summary";
import type { PointTask, PointsSnapshot } from "../types/dashboard";

const POINTS_API = "https://desk.ctyun.cn/selforder/api/marketing/userPoints";
const POINTS_TIMEOUT_MS = 15_000;
/* 官方 Web 客户端请求头快照；官方大版本升级后需核对 */
const CTG_DEVICE_TYPE = "60";
const CTG_APP_MODEL = "2";
const CTG_CLIENT_VERSION = "204000100";
const CTG_SOFTWARE_CODE = "web_client";

interface CtyunAuthData {
  userId: number;
  tenantId: number;
  secretKey: string;
  timestamp: number;
}

interface GmResponse {
  status: number;
  responseText: string;
}

type GmRequest = (options: {
  method: string;
  url: string;
  headers: Record<string, string>;
  anonymous?: boolean;
  timeout?: number;
  onload?: (response: GmResponse) => void;
  onerror?: () => void;
  ontimeout?: () => void;
}) => unknown;

function readAuthData(): CtyunAuthData {
  let parsed: unknown;
  try {
    parsed = JSON.parse(localStorage.getItem("authData") || "null");
  } catch {
    parsed = null;
  }
  if (!parsed || typeof parsed !== "object") throw new Error("未获取到云电脑登录信息，请先登录");
  const raw = parsed as Record<string, unknown>;
  const userId = Number(raw.userId);
  const tenantId = Number(raw.tenantId);
  const timestamp = Number(raw.timestamp);
  const secretKey = typeof raw.secretKey === "string" ? raw.secretKey : "";
  if (!Number.isFinite(userId) || !Number.isFinite(tenantId) || !secretKey) {
    throw new Error("云电脑登录信息不完整，请重新登录");
  }
  return { userId, tenantId, secretKey, timestamp: Number.isFinite(timestamp) ? timestamp : Date.now() };
}

function deviceCode(): string {
  const key = "web_device_code";
  const existing = localStorage.getItem(key);
  if (existing) return existing;
  /* 官方 Web 设备码格式：web_ + 32 位随机字母数字 */
  const created = `web_${crypto.randomUUID().replaceAll("-", "")}`;
  localStorage.setItem(key, created);
  return created;
}

function nextRequestCounter(): number {
  const key = "_requestId";
  const current = Number(localStorage.getItem(key) || 0);
  const next = Number.isFinite(current) ? current + 1 : 1;
  localStorage.setItem(key, String(next));
  return next;
}

/** 与云电脑官方请求头同口径：签名依赖 requestId、时间偏移和 secretKey。 */
export function buildCtyunHeaders(auth: CtyunAuthData, now = Date.now()): Record<string, string> {
  const loginAt = Number(localStorage.getItem("loginAt") || 0);
  const offset = Number.isFinite(loginAt) && loginAt > 0 ? loginAt - auth.timestamp : 0;
  /* 官方 Web 端 requestId = 当前毫秒 + 自增计数，_requestId 只存计数 */
  const requestId = String(now + nextRequestCounter());
  const timestamp = String(now - offset);
  const signature = md5(
    `${CTG_DEVICE_TYPE}${requestId}${auth.tenantId}${timestamp}${auth.userId}${CTG_CLIENT_VERSION}${auth.secretKey}`,
  ).toUpperCase();
  return {
    Accept: "application/json, text/plain, */*",
    "Accept-Language": "zh-CN,zh;q=0.9",
    "Cache-Control": "no-cache",
    "If-Modified-Since": "0",
    Pragma: "no-cache",
    From: "App-web",
    "x-lang": "zh-CN",
    "CTG-APPCHANNEL": "1",
    "CTG-AUTHENTICATE": "1",
    "CTG-DEVICE-MODEL": "xiaomicc",
    "CTG-DEVICE-MANU": "Xiaomi",
    "CTG-APPMODEL": CTG_APP_MODEL,
    "CTG-DEVICECODE": deviceCode(),
    "CTG-DEVICETYPE": CTG_DEVICE_TYPE,
    "CTG-REQUESTID": requestId,
    "CTG-TIMESTAMP": timestamp,
    "CTG-VERSION": CTG_CLIENT_VERSION,
    "CTG-SOFTWARECODE": CTG_SOFTWARE_CODE,
    "CTG-USERID": String(auth.userId),
    "CTG-TENANTID": String(auth.tenantId),
    "CTG-SIGNATURESTR": signature,
  };
}

function gmRequest(url: string, headers: Record<string, string>, request: GmRequest): Promise<string> {
  return new Promise((resolve, reject) => {
    request({
      method: "GET",
      url,
      headers,
      anonymous: false,
      timeout: POINTS_TIMEOUT_MS,
      onload: (response) => {
        if (response.status < 200 || response.status >= 300) {
          reject(new Error(`积分中心接口返回 HTTP ${response.status}`));
          return;
        }
        resolve(response.responseText);
      },
      onerror: () => reject(new Error("积分中心接口网络请求失败")),
      ontimeout: () => reject(new Error("积分中心接口请求超时")),
    });
  });
}

async function requestPointsText(url: string, headers: Record<string, string>): Promise<string> {
  if (!isElectronClient && typeof GM_xmlhttpRequest === "function") {
    return gmRequest(url, headers, GM_xmlhttpRequest as GmRequest);
  }
  const controller = new AbortController();
  const timer = nativeSetTimeout(() => controller.abort(), POINTS_TIMEOUT_MS);
  try {
    let response: Response;
    try {
      response = await nativeFetch(url, {
        headers,
        credentials: "include",
        cache: "no-store",
        signal: controller.signal,
      });
    } catch {
      if (controller.signal.aborted) throw new Error("积分中心接口请求超时");
      throw new Error("积分中心接口请求失败，请检查网络后重试");
    }
    if (!response.ok) throw new Error(`积分中心接口返回 HTTP ${response.status}`);
    try {
      return await response.text();
    } catch {
      if (controller.signal.aborted) throw new Error("积分中心接口请求超时");
      throw new Error("积分中心接口响应中断，请稍后重试");
    }
  } finally {
    nativeClearTimeout(timer);
  }
}

function parseList<T>(text: string, what: string): T[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`积分中心${what}解析失败`);
  }
  if (!parsed || typeof parsed !== "object") throw new Error(`积分中心${what}格式异常`);
  const body = parsed as { code?: unknown; msg?: unknown; data?: unknown };
  const code = Number(body.code);
  if (code !== 0) {
    throw new Error(upstreamMessage(body.msg, `积分中心${what}获取失败`));
  }
  return Array.isArray(body.data) ? (body.data as T[]) : [];
}

function normalizePointTasks(rawTasks: RawPointTask[]): PointTask[] {
  return rawTasks
    .map(normalizePointTask)
    .filter((task): task is NonNullable<typeof task> => task != null)
    .sort((a, b) => a.taskDefId - b.taskDefId);
}

/** 只读取积分任务列表；任务执行前后的复查和轮询使用这个轻量接口。 */
export async function fetchPointTasks(): Promise<PointTask[]> {
  const auth = readAuthData();
  const text = await requestPointsText(`${POINTS_API}/getTaskList`, buildCtyunHeaders(auth));
  return normalizePointTasks(parseList<RawPointTask>(text, "任务列表"));
}

export async function fetchPointsSnapshot(): Promise<PointsSnapshot> {
  const auth = readAuthData();
  const [pointsText, tasksText] = await Promise.all([
    requestPointsText(`${POINTS_API}/getUserPoints`, buildCtyunHeaders(auth)),
    requestPointsText(`${POINTS_API}/getTaskList`, buildCtyunHeaders(auth)),
  ]);
  const rows = parseList<RawPointRow>(pointsText, "积分列表");
  const rawTasks = parseList<RawPointTask>(tasksText, "任务列表");
  const tasks = normalizePointTasks(rawTasks);
  const snapshot: PointsSnapshot = {
    pointsList: aggregatePointRows(rows),
    tasks,
    updatedDate: Date.now(),
  };
  logger.info("mission", "points.dashboard.loaded", "积分任务概览已更新", {
    pointGroups: snapshot.pointsList.length,
    tasks: tasks.length,
    completed: tasks.filter((task) => task.status === 2).length,
  });
  return snapshot;
}
