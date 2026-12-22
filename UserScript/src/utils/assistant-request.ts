import { captureAssistantAccount, ensureAssistantSession } from "./assistant";
import { AssistantHttpError } from "./assistant-response";
import type { TriggerSource } from "./logger";

export interface AssistantRequestOptions {
  retryInitialization?: boolean;
  silent?: boolean;
  runId?: string;
  source?: TriggerSource;
}

export function isRetryableAuthError(error: unknown): error is AssistantHttpError {
  return error instanceof AssistantHttpError && error.kind === "unauthorized" && error.retryableAuth;
}

/** 只重试明确的鉴权失败。旧账号或已超时任务的回执不能触发重登。 */
export async function withAssistantRetry<T>(
  action: () => Promise<T>, options: AssistantRequestOptions = {}, checkActive = captureAssistantAccount(),
): Promise<T> {
  checkActive();
  const session = { ...options, reportFailure: false, checkActive };
  await ensureAssistantSession(session);
  checkActive();
  try {
    const response = await action();
    checkActive();
    return response;
  } catch (error) {
    checkActive();
    if (!isRetryableAuthError(error)) throw error;
    await ensureAssistantSession({ ...session, refresh: true, forceReset: true });
    checkActive();
    const response = await action();
    checkActive();
    return response;
  }
}
