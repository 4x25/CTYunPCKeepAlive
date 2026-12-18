/** 账号、实例、任务与日志的领域类型。 */
/* ── 枚举取值 ─────────────────────────────────────────────── */

/** 账号状态点：正常 / 登录失败 / 需人工处理 / 登录中 */
export type DotTone = 'ok' | 'danger' | 'warn' | 'load'

/** 云电脑运行状态；starting/stopping 为上游电源操作过渡态 */
export type RunState = 'running' | 'starting' | 'stopping' | 'stopped' | 'error'

/** 任务状态（沿用上游语义）：0 未完成、1 待领取、2 已领取、3 已失效 */
export type TaskStatus = 0 | 1 | 2 | 3

/** 警示条语气：登录失败 / 需人工处理 / 纯提示（重试中） */
export type BannerTone = 'danger' | 'warn' | 'idle'

/** 警示条按钮动作：修正凭据 / 重试登录 / 无按钮 */
export type BannerAction = 'relogin' | 'retry' | null

export type LogLevel = 'DEBUG' | 'INFO' | 'WARN' | 'ERROR'

/** 日志模块归属 */
export type LogModule = '账号' | '保活' | '积分' | '调度' | '系统'

/* ── 数据模型 ────────────────────────────────── */

/** 账号级警示条 */
export interface Banner {
  tone: BannerTone
  act: BannerAction
  text: string
  btn: string | null
}

export interface PointsWindow {
  /** "HH:mm" */
  winStart: string
  /** "HH:mm" */
  winEnd: string
}

export interface PointTypeTotal {
  pointType: number
  pointTypeName: string
  points: number
}

/** 积分概览 */
export interface PointsSummary {
  /** 已按 pointType 分组累加、过滤即将过期积分 */
  pointsList: PointTypeTotal[]
  /** 最近一次拉取成功时间 */
  updatedDate: number
}

export interface TaskReward {
  type: number
  typeDesc: string
  value: number
}

/** 积分任务 */
export interface PointTask {
  taskDefId: number
  taskDefName: string
  /** 5 每日 3 每周 2 每月 1 每年 0 长期 */
  taskCalendarType: number
  /** 奖励明细，奖励列取 sum(value) */
  pointsList: TaskReward[]
  /** 时长任务单位为秒 */
  currentProgress: number
  /** 布尔任务为 1，时长任务为秒数 */
  totalProgress: number
  status: TaskStatus
  /** false 时进度列显示「—」 */
  isDisplayProgress: boolean | null
  /** 手动执行中 */
  busy: boolean
  /** 自动执行开关（本工具持久化） */
  auto: boolean
}

/** 云智助手 Token 用量概览（Token 中心「我的 Token」卡片） */
export interface TokenSummary {
  /** 已发放/购买的 Token 总量 */
  totalTokens: number
  /** 已消耗 Token */
  usedTokens: number
  /** 即将过期 Token（上游返回，当前页面不展示） */
  expTokens: number
  /** 当前可用 Token */
  remainTokens: number
  /** 最近一次拉取成功时间 */
  updatedDate: number
}

/** 云智助手 Token 任务（与云电脑积分任务分开维护） */
export interface TokenTask {
  taskDefId: number
  taskDefName: string
  /** 5 每日 3 每周 2 每月 1 每年 0 长期 */
  taskCalendarType: number
  /** 奖励明细（type 600 = TOKEN 通用积分） */
  pointsList: TaskReward[]
  currentProgress: number
  totalProgress: number
  status: TaskStatus
  /** false 时进度列显示「—」 */
  isDisplayProgress: boolean | null
  /** 当前是否可签到 / 领取 */
  canReceive: boolean
  /** 任务条件是否已满足 */
  isSatisfiedCondition: boolean
  /** 连续签到进度：key 为 "1".."7"，1 = 当天已签到 */
  receiveProgressMap: Record<string, number>
  /** 自动签到开关（仅每日签到支持；本工具持久化） */
  auto: boolean
  /** 签到 / 领取操作在途 */
  busy: boolean
}

/** 云电脑实例 */
export interface PcInstance {
  /** 用于确定操作目标的实例 ID */
  desktopId: string
  desktopName: string
  osType: string
  run: RunState
  /** 自动保活开关 */
  auto: boolean
  /** 距下次保活秒数；null = 未安排 */
  left: number | null
  /** 被积分任务占用的剩余秒；非 null 时本轮保活暂停 */
  link: number | null
  /** 最近一次保活时间戳（毫秒）；null = 从未执行 */
  lastAt: number | null
  /** 最近一次保活提示；null = 从未执行 */
  lastMsg: string | null
  /** 上游 expireDate，毫秒时间戳；null = 永不过期 */
  expireDate: number | null
}

/** 账号 */
export interface Account {
  /** 登录响应 userId，账号唯一标识（去重只认它） */
  userId: number
  /** 用户备注，留空时从 userName 或 nickName 回填。 */
  alias: string
  /** 本次登录使用的完整账号 */
  userAccount: string
  dot: DotTone
  /** 保活间隔（分钟，1–59） */
  interval: number
  /** 账号级警示条；null = 无警示 */
  banner: Banner | null
  /** 积分任务自动执行时间窗口 */
  pointsWindow: PointsWindow
  eaichat: {
    /** 云智助手会话是否就绪（无感保活前置条件） */
    ok: boolean
    /** 未就绪原因文案；null = 正常 */
    msg: string | null
  }
  pcs: PcInstance[]
  points: PointsSummary
  tasks: PointTask[]
  /** 云智助手 Token 用量概览 */
  token: TokenSummary
  /** 云智助手 Token 任务 */
  tokenTasks: TokenTask[]
}

/** 日志 */
export interface LogEntry {
  /** 进程内全局单调递增序号 */
  seq: number
  /** "YYYY-MM-DD HH:mm:ss" */
  t: string
  lv: LogLevel
  mod: LogModule
  msg: string
}

/* ── 操作参数 ───────────────────────────────────────────────── */

export interface CredentialsBody {
  /** 手机号 / 邮箱 / 账号 */
  userAccount: string
  /** 仅用于登录和本地配置 */
  password: string
  /** 可选备注名 */
  alias?: string
}

export interface PatchSettingsBody {
  /** 可选，1–59 分钟 */
  interval?: number
  pointsWindow?: PointsWindow
}

/** 4.13 日志查询参数 */
export interface LogQuery {
  userId?: number
  lv?: LogLevel
  mod?: LogModule
  kw?: string
  includeSys?: boolean
  limit?: number
}

/* ── 操作结果 ──────────────────────────────────────── */

export interface StateSnapshot {
  /** 本次运行的状态版本 */
  revision: number
  maxAccounts: number
  /** 最近一次云电脑列表成功刷新时间（"HH:mm"，契约不接受 null） */
  refreshedAt: string
  accounts: Account[]
}

export interface AddAccountResult {
  /** 操作完成时的版本 */
  revision: number
  account: Account
  /** 因 userId 相同被顶替移除的账号标识；null = 无顶替 */
  replacedAlias: string | null
  /** 非阻断告警 */
  warnings: string[]
}

export type UpdateCredentialsResult = AddAccountResult

export interface ReloginResult {
  revision: number
  account: Account
}

export type DeleteAccountResult = null

export interface PatchSettingsResult {
  revision: number
  account: Account
}

export interface DesktopsResult {
  /** "HH:mm" */
  refreshedAt: string
  pcs: PcInstance[]
}

export interface KeepaliveResult {
  revision: number
  desktopId: string
  /** 上游保活是否成功 */
  ok: boolean
  /** 本次执行耗时 */
  elapsedMs: number
  lastAt: number
  lastMsg: string
  /** auto=true 时按 interval 重排的下次倒计时；否则 null */
  left: number | null
}

export interface SetDesktopAutoResult {
  revision: number
  desktopId: string
  auto: boolean
  left: number | null
}

export interface PointsResult {
  points: PointsSummary
  tasks: PointTask[]
  updatedDate: number
}

export interface RunTaskResult {
  revision: number
  taskDefId: number
  busy: boolean
}

export interface SetTaskAutoResult {
  revision: number
  taskDefId: number
  auto: boolean
}

export interface TokenResult {
  token: TokenSummary
  tasks: TokenTask[]
  updatedDate: number
}

export interface SetTokenTaskAutoResult {
  revision: number
  taskDefId: number
  auto: boolean
}

export interface CheckinTokenTaskResult {
  revision: number
  taskDefId: number
  /** 上游签到 / 领取是否成功 */
  ok: boolean
  /** 操作后的最新用量与任务（上游复查失败时为操作前的缓存值） */
  token: TokenSummary
  tasks: TokenTask[]
  updatedDate: number
}

export interface LogsResult {
  /** 当前筛选口径下的总条数（未截断） */
  total: number
  /** 按 seq 降序 */
  rows: LogEntry[]
}

export type LogsClearResult = null
