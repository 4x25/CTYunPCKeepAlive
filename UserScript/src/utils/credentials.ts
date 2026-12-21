export const CREDENTIALS_STORAGE_KEY = "CTYunPCKeepAlive_CREDENTIALS";
export const ASSISTANT_CREDENTIALS_STORAGE_KEY = "CTYunPCKeepAlive_ASSISTANT_CREDENTIALS";
export const CREDENTIALS_DATABASE = "CTYunPCKeepAlive";

const storageKeys = { main: CREDENTIALS_STORAGE_KEY, assistant: ASSISTANT_CREDENTIALS_STORAGE_KEY };
type CredentialSource = keyof typeof storageKeys;

export interface Credentials {
  username: string;
  password: string;
}

interface EncryptedCredentials {
  version: 2;
  accountId: string;
  revision: string;
  iv: string;
  ciphertext: string;
}

const encoder = new TextEncoder();
const base64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const decode = (text: string) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
const additionalData = (storageKey: string, accountId: string, revision: string) =>
  encoder.encode(JSON.stringify([storageKey, 2, accountId, revision]));

function assertOrigin() {
  if (location.origin !== "https://pc.ctyun.cn") throw new Error("凭据仅在天翼云电脑页面使用");
}

function validate(value: unknown): Credentials {
  if (!value || typeof value !== "object") throw new Error("账号密码格式无效");
  const { username, password } = value as Credentials;
  if (
    typeof username !== "string" || !username.trim() || username.length > 320 ||
    typeof password !== "string" || !password || password.length > 4096
  ) throw new Error("账号密码格式无效");
  return { username: username.trim(), password };
}

export function getCurrentAccountId(): string | null {
  try {
    const id = JSON.parse(localStorage.getItem("authData") || "null")?.userId;
    return (typeof id === "string" && id.trim() && id.length <= 128) ||
      (typeof id === "number" && Number.isFinite(id)) ? String(id) : null;
  } catch {
    return null;
  }
}

function readRecord(storageKey: string): EncryptedCredentials | null {
  try {
    assertOrigin();
    const record = JSON.parse(localStorage.getItem(storageKey) || "null");
    if (
      record?.version !== 2 || typeof record.accountId !== "string" ||
      record.accountId !== getCurrentAccountId() || typeof record.revision !== "string" ||
      !/^[\w-]{1,64}$/.test(record.revision) ||
      typeof record.iv !== "string" || record.iv.length !== 16 ||
      typeof record.ciphertext !== "string" || !record.ciphertext || record.ciphertext.length > 65536 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(record.iv) ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(record.ciphertext)
    ) return null;
    return record;
  } catch {
    return null;
  }
}

async function getKey(create: boolean): Promise<CryptoKey> {
  const candidate = create
    ? await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"])
    : undefined;
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(CREDENTIALS_DATABASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore("keys");
    request.onerror = () => reject(new Error("本地加密密钥存储不可用"));
    request.onsuccess = () => resolve(request.result);
  });
  try {
    return await new Promise<CryptoKey>((resolve, reject) => {
      // 读写事务串行化首次创建，多个标签页共享同一个不可导出的随机密钥。
      const transaction = db.transaction("keys", create ? "readwrite" : "readonly");
      const store = transaction.objectStore("keys");
      const request = store.get("credentials");
      let key: CryptoKey | undefined;
      request.onsuccess = () => {
        key = request.result;
        if (!key && candidate) {
          key = candidate;
          store.add(key, "credentials");
        }
      };
      transaction.oncomplete = () => key ? resolve(key) : reject(new Error("本地加密密钥缺失"));
      transaction.onabort = transaction.onerror = () => reject(new Error("本地加密密钥读取失败"));
    });
  } finally {
    db.close();
  }
}

export function getCredentialStatus(source: CredentialSource = "main"): { saved: boolean; revision?: string } {
  const record = readRecord(storageKeys[source]);
  return { saved: Boolean(record), revision: record?.revision };
}

async function encrypt(value: Credentials, storageKey: string): Promise<EncryptedCredentials> {
  assertOrigin();
  const credentials = validate(value);
  const accountId = getCurrentAccountId();
  if (!accountId) throw new Error("请先登录天翼云电脑");
  try {
    const key = await getKey(true);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const revision = crypto.randomUUID();
    const ciphertext = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: additionalData(storageKey, accountId, revision) },
      key, encoder.encode(JSON.stringify(credentials)),
    );
    return {
      version: 2, accountId, revision, iv: base64(iv), ciphertext: base64(new Uint8Array(ciphertext)),
    };
  } catch {
    throw new Error("登录凭据加密保存失败");
  }
}

export async function saveCredentials(
  value: Credentials,
  shouldSave: () => boolean = () => true,
): Promise<string | null> {
  const record = await encrypt(value, CREDENTIALS_STORAGE_KEY);
  if (!shouldSave() || getCurrentAccountId() !== record.accountId) return null;
  localStorage.setItem(CREDENTIALS_STORAGE_KEY, JSON.stringify(record));
  // 新的主站密码已通过登录验证，后续优先使用它。
  localStorage.removeItem(ASSISTANT_CREDENTIALS_STORAGE_KEY);
  return record.revision;
}

/** 登录前仅在内存中准备密文，助手会话就绪后才提交。其他标签页更新过任一记录时放弃写入。 */
export async function prepareAssistantCredentials(value: Credentials): Promise<() => boolean> {
  assertOrigin();
  const main = localStorage.getItem(CREDENTIALS_STORAGE_KEY);
  const previous = localStorage.getItem(ASSISTANT_CREDENTIALS_STORAGE_KEY);
  const record = await encrypt(value, ASSISTANT_CREDENTIALS_STORAGE_KEY);
  return () => {
    assertOrigin();
    if (getCurrentAccountId() !== record.accountId || localStorage.getItem(CREDENTIALS_STORAGE_KEY) !== main ||
      localStorage.getItem(ASSISTANT_CREDENTIALS_STORAGE_KEY) !== previous) return false;
    localStorage.setItem(ASSISTANT_CREDENTIALS_STORAGE_KEY, JSON.stringify(record));
    return true;
  };
}

export async function loadCredentials(source: CredentialSource = "main"): Promise<(Credentials & { revision: string }) | null> {
  assertOrigin();
  const storageKey = storageKeys[source];
  const record = readRecord(storageKey);
  if (!record) return null;
  try {
    const key = await getKey(false);
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: decode(record.iv), additionalData: additionalData(storageKey, record.accountId, record.revision) },
      key, decode(record.ciphertext),
    );
    if (readRecord(storageKey)?.revision !== record.revision) return null;
    return { ...validate(JSON.parse(new TextDecoder().decode(plaintext))), revision: record.revision };
  } catch {
    throw new Error("登录凭据无法解密，请重新登录天翼云电脑");
  }
}

export function clearCredentials() {
  assertOrigin();
  localStorage.removeItem(CREDENTIALS_STORAGE_KEY);
  localStorage.removeItem(ASSISTANT_CREDENTIALS_STORAGE_KEY);
}
