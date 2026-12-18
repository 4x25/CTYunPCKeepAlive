/** 桌面本地配置。保留既有账号、设置、开关与顺序，密钥和运行态只驻留内存。 */
import { mkdir, readFile, readdir, stat, unlink } from 'fs/promises'
import { homedir } from 'os'
import path from 'path'
import { z } from 'zod'
import { replaceFile } from './files'

const home = homedir()
const override = process.env.CTYUN_PC_KEEPALIVE_HOME?.trim()
export const CONFIG_DIR = override
  ? path.normalize(override.replace(/^~(?=[\\/]|$)/, () => home))
  : path.join(home, '.ctyun-pc-keep-alive')
export const CONFIG_PATH = path.join(CONFIG_DIR, 'config.json')
/** 日志目录跟随配置根目录（沙箱下同样隔离） */
export const LOG_DIR = path.join(CONFIG_DIR, 'log')

function isSubdirectory(root: string, dir: string): boolean {
  const key = (value: string) => process.platform === 'windows' ? value.replaceAll('\\', '/').toLowerCase() : value
  const prefix = `${key(path.normalize(root)).replace(/\/+$/, '')}/`
  const target = key(dir)
  return target.startsWith(prefix) && target.length > prefix.length
}

const PointsWindowSchema = z.object({
  winStart: z.string(),
  winEnd: z.string(),
})

const DesktopSwitchSchema = z.object({
  desktopId: z.string(),
  auto: z.boolean(),
})

const TaskSwitchSchema = z.object({
  taskDefId: z.number().int(),
  auto: z.boolean(),
})

const PersistedAccountSchema = z.object({
  userId: z.number().int().positive(),
  userAccount: z.string().min(1),
  password: z.string().min(1),
  alias: z.string().default(''),
  interval: z.number().int().min(1).max(59),
  pointsWindow: PointsWindowSchema,
  desktops: z.array(DesktopSwitchSchema).default([]),
  tasks: z.array(TaskSwitchSchema).default([]),
  /** 云智助手 Token 任务自动开关（当前仅 3001 每日签到） */
  tokenTasks: z.array(TaskSwitchSchema).default([]),
})

const PersistedConfigSchema = z.object({
  version: z.number().int(),
  accounts: z.array(PersistedAccountSchema),
})

export type PersistedAccount = z.infer<typeof PersistedAccountSchema>
export type PersistedConfig = z.infer<typeof PersistedConfigSchema>

export interface LoadConfigResult {
  config: PersistedConfig
  /** 载入异常（已脱敏，可写系统日志）；正常为 null */
  error: string | null
}

function emptyConfig(): PersistedConfig {
  return { version: 1, accounts: [] }
}

/** 同一 userId 只保留最后一次出现（历史手工编辑容错），顺序按最后一次出现的位置 */
function dedupeAccounts(accounts: PersistedAccount[]): PersistedAccount[] {
  const lastIndex = new Map<number, number>()
  accounts.forEach((account, index) => lastIndex.set(account.userId, index))
  return accounts.filter((account, index) => lastIndex.get(account.userId) === index)
}

export async function ensureConfigDir(): Promise<void> {
  if (override && !isSubdirectory(home, CONFIG_DIR) && !(process.dataDir && isSubdirectory(process.dataDir, CONFIG_DIR))) {
    throw new Error('请将 CTYUN_PC_KEEPALIVE_HOME 设为用户主目录或应用数据目录下的子目录')
  }
  await mkdir(CONFIG_DIR, { recursive: true, mode: 0o700 })
  if (process.platform === 'linux' && ((await stat(CONFIG_DIR)).mode & 0o077)) {
    throw new Error(`请将配置目录 ${CONFIG_DIR} 的权限设为 700`)
  }
  await mkdir(LOG_DIR, { recursive: true, mode: 0o700 })
}

export async function loadConfig(): Promise<LoadConfigResult> {
  await ensureConfigDir()
  let text: string
  try {
    text = await readFile(CONFIG_PATH, 'utf8')
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return { config: emptyConfig(), error: null }
    throw new Error('配置文件读取失败，请检查目录权限')
  }

  let raw: unknown
  try { raw = JSON.parse(text) } catch {
    await backupCorruptConfig(text)
    return { config: emptyConfig(), error: '配置文件不是合法 JSON，已备份并重置为空配置' }
  }
  const version = z.object({ version: z.number().int() }).safeParse(raw)
  if (version.success && version.data.version !== 1) throw new Error(`无法载入版本 ${version.data.version} 的配置文件`)
  const parsed = PersistedConfigSchema.safeParse(raw)
  if (!parsed.success) {
    await backupCorruptConfig(text)
    return { config: emptyConfig(), error: '配置文件格式不正确，已备份并重置为空配置' }
  }
  return { config: { ...parsed.data, accounts: dedupeAccounts(parsed.data.accounts) }, error: null }
}

/** 损坏备份保留的最近份数 */
const BAD_BACKUP_KEEP = 2

async function backupCorruptConfig(text: string): Promise<void> {
  const target = `${CONFIG_PATH}.bad-${Date.now()}`
  await replaceFile(target, text)
  try {
    /* 只保留最近 BAD_BACKUP_KEEP 份 .bad-* 备份 */
    const entries = await readdir(CONFIG_DIR)
    const badFiles = entries.filter((name) => name.startsWith('config.json.bad-')).sort()
    for (const name of badFiles.slice(0, Math.max(0, badFiles.length - BAD_BACKUP_KEEP))) {
      await unlink(path.join(CONFIG_DIR, name)).catch(() => undefined)
    }
  } catch {
    /* 旧备份清理失败不阻断启动 */
  }
}

let writeQueue: Promise<void> = Promise.resolve()

export const flushConfig = () => writeQueue

async function writeConfigAtomic(config: PersistedConfig): Promise<void> {
  await ensureConfigDir()
  await replaceFile(CONFIG_PATH, `${JSON.stringify(config, null, 2)}\n`)
}

export function saveConfig(config: PersistedConfig): Promise<void> {
  const run = writeQueue.then(() => writeConfigAtomic(config))
  /* 失败不能把队列打断：下一个写操作仍应执行 */
  writeQueue = run.then(
    () => undefined,
    () => undefined,
  )
  return run
}
