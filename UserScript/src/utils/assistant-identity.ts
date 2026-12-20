import { loadAssistantModule } from "./assistant-runtime";

type AnyFunction = (...args: any[]) => any;

export interface AssistantIdentity {
  tenantIds: string[];
  userId?: string;
}

/**
 * 读取当前助手账号的租户列表，用于人工登录后的账号一致性校验。
 * 仅调用助手官方已加载的只读接口，不接触凭据或聊天内容。
 */
export async function readAssistantIdentity(win: Window): Promise<AssistantIdentity> {
  const exports = await loadAssistantModule(win, (source) =>
    /\/ai\/portal\/v\d+\/user\/queryUserTenantInfo/.test(source),
  );
  if (!exports) throw new Error("助手账号信息接口尚未加载");
  const loader = Object.values(exports).find(
    (value): value is AnyFunction => typeof value === "function" &&
      value.length === 0 && Function.prototype.toString.call(value).includes("queryUserTenantInfo"),
  );
  if (!loader) throw new Error("助手账号信息接口不兼容");
  let tenants: unknown;
  try {
    const response = await loader();
    tenants = response?.data?.data?.data ?? response?.data?.data;
  } catch {
    throw new Error("助手账号信息读取失败");
  }
  if (!Array.isArray(tenants)) throw new Error("助手账号信息格式不兼容");
  const users = new Set<string>();
  const tenantIds = tenants.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const row = item as Record<string, unknown>;
    const id = row.tenantIdStr ?? row.tenantId;
    const userId = row.userIdStr ?? row.userId;
    if ((typeof userId === "string" && userId.trim()) || Number.isSafeInteger(userId)) users.add(String(userId));
    return typeof id === "string" || typeof id === "number" ? [String(id)] : [];
  });
  if (users.size > 1) throw new Error("云智助手账号标识不一致");
  return users.size ? { tenantIds, userId: [...users][0] } : { tenantIds };
}

export function assertAssistantIdentity(identity: AssistantIdentity): void {
  const { tenantId, userId } = JSON.parse(localStorage.getItem("authData") || "null") ?? {};
  const current = typeof tenantId === "string" || typeof tenantId === "number" ? String(tenantId) : "";
  if (!current || !identity.tenantIds.includes(current) ||
    (identity.userId && (userId == null || String(userId) !== identity.userId))) {
    throw new Error("云智助手登录账号与当前天翼云电脑账号不一致，请使用当前账号登录");
  }
}
