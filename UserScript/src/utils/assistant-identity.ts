type AnyFunction = (...args: any[]) => any;
type WebpackRuntime = ((id: string) => Record<string, unknown>) & {
  m: Record<string, AnyFunction>;
};

export interface AssistantIdentity {
  tenantIds: string[];
}

/**
 * 读取当前助手账号的租户列表，用于人工登录后的账号一致性校验。
 * 仅调用助手官方已加载的只读接口，不接触凭据或聊天内容。
 */
export async function readAssistantIdentity(win: Window): Promise<AssistantIdentity> {
  const chunks = (win as unknown as Record<string, any>).webpackChunkecloud_ai_assistant_web;
  if (!Array.isArray(chunks)) throw new Error("助手账号信息接口尚未加载");
  let runtime: WebpackRuntime | undefined;
  chunks.push([[`ctyun-keepalive-identity-${crypto.randomUUID()}`], {}, (value: WebpackRuntime) => { runtime = value; }]);
  if (!runtime?.m) throw new Error("助手账号信息接口不兼容");
  const id = Object.keys(runtime.m).find((key) =>
    /\/ai\/portal\/v\d+\/user\/queryUserTenantInfo/.test(Function.prototype.toString.call(runtime!.m[key])),
  );
  if (!id) throw new Error("助手账号信息接口不兼容");
  const loader = Object.values(runtime(id)).find(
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
  const tenantIds = tenants.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const id = (item as Record<string, unknown>).tenantIdStr ?? (item as Record<string, unknown>).tenantId;
    return typeof id === "string" || typeof id === "number" ? [String(id)] : [];
  });
  return { tenantIds };
}

export function assertAssistantIdentity(identity: AssistantIdentity): void {
  const tenantId = JSON.parse(localStorage.getItem("authData") || "null")?.tenantId;
  const current = typeof tenantId === "string" || typeof tenantId === "number" ? String(tenantId) : "";
  if (!current || !identity.tenantIds.includes(current)) {
    throw new Error("云智助手登录账号与当前天翼云电脑账号不一致，请使用当前账号登录");
  }
}