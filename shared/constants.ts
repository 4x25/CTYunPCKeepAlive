/** 账号数量上限：避免并发请求过密（api.md §1.2 / backend-design §2.2） */
export const MAX_ACCOUNTS = 10

/** 保活间隔边界与默认值（backend-design §3.2） */
export const MIN_INTERVAL_MINUTES = 1
export const MAX_INTERVAL_MINUTES = 59
export const DEFAULT_INTERVAL_MINUTES = 19

/** 积分任务时间窗口默认值 */
export const DEFAULT_POINTS_WINDOW = { winStart: '09:00', winEnd: '11:30' } as const

/** 时长型任务的 totalProgress 单位为秒。 */
export const TASK_DURATION_IDS = [1003, 1105, 1106] as const

/**
 * 工具可代为执行的任务：只有「与AI对话1次」类（1004/1102）能通过 eaichat
 * 发一轮对话完成；其余任务需要真实桌面会话或官方渠道人工操作（backend-design §4.2）。
 */
export const TASK_EXECUTABLE_IDS = [1004, 1102] as const

/** 不可自动执行任务的固定提示（共用，不含任务 ID） */
export const TASK_UNSUPPORTED_REASON: Record<number, string> = {
  1002: '需真实连接云电脑后自动完成，工具不代为连接',
  1003: '需保持云电脑在线累计时长，本期不自动执行',
  1101: '需在官方渠道绑定手机号',
  1104: '需连续登录，工具不代为执行',
  1105: '需保持云电脑在线累计时长，本期不自动执行',
  1106: '需保持云电脑在线累计时长，本期不自动执行',
}

/** 「使用1小时」类任务本期不实现自动执行，link 恒为 null（backend-design §4.2） */
export const LINK_TOTAL_SECONDS = 3600

/** 云智助手每日签到任务 */
export const TOKEN_DAILY_TASK_ID = 3001
/** getTaskList 的 displayTypes 固定值（Token 中心口径） */
export const TOKEN_TASK_DISPLAY_TYPE = 5

/* ── 日志筛选 ───────────────────────── */

export const LOG_LEVELS = ['DEBUG', 'INFO', 'WARN', 'ERROR'] as const
export const LOG_MODULES = ['账号', '保活', '积分', '调度', '系统'] as const

/* ── 错误码 ───────────────────────────────────────────────── */

/** 本地业务错误码 */
export const ErrorCode = {
  AccountLimit: 10001,
  AccountNotFound: 10002,
  DesktopNotFound: 10003,
  InvalidParam: 10004,
  StateNotAllowed: 10005,
  UpstreamNetwork: 10006,
  TaskNotFound: 10007,
  EaichatUnavailable: 10008,
} as const

/** 默认用户可读文案（接口可覆盖） */
export const ERROR_MESSAGES: Record<number, string> = {
  [ErrorCode.AccountLimit]: `最多 ${MAX_ACCOUNTS} 个账号，避免并发请求过密`,
  [ErrorCode.AccountNotFound]: '账号不存在，请刷新后重试',
  [ErrorCode.DesktopNotFound]: '云电脑不存在，请刷新后重试',
  [ErrorCode.InvalidParam]: '参数校验失败',
  [ErrorCode.StateNotAllowed]: '账号或资源当前状态不允许该操作',
  [ErrorCode.UpstreamNetwork]: '上游网络异常或超时，请稍后重试',
  [ErrorCode.TaskNotFound]: '任务不存在，请刷新后重试',
  [ErrorCode.EaichatUnavailable]: '云智助手会话不可用，无感保活暂不可用',
}
