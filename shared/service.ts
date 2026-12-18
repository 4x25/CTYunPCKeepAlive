import type {
  AddAccountResult,
  CheckinTokenTaskResult,
  CredentialsBody,
  DeleteAccountResult,
  DesktopsResult,
  KeepaliveResult,
  LogQuery,
  LogsClearResult,
  LogsResult,
  PatchSettingsBody,
  PatchSettingsResult,
  PointsResult,
  ReloginResult,
  RunTaskResult,
  SetDesktopAutoResult,
  SetTaskAutoResult,
  SetTokenTaskAutoResult,
  StateSnapshot,
  TokenResult,
  UpdateCredentialsResult,
} from './types'

/** TSX 直接调用的业务方法，本地与演示模式共用。 */
export interface DesktopService {
  start(): Promise<void>
  close(): Promise<void>
  subscribe(listener: () => void): () => void
  snapshot(): StateSnapshot
  /** 新增账号（同步） */
  createAccount(body: CredentialsBody): Promise<AddAccountResult>
  /** 修正凭据（同步） */
  updateCredentials(userId: number, body: CredentialsBody): Promise<UpdateCredentialsResult>
  /** 重试登录（同步） */
  relogin(userId: number): Promise<ReloginResult>
  /** 删除账号（同步） */
  deleteAccount(userId: number): Promise<DeleteAccountResult>
  /** 修改保活间隔 / 积分时间窗口 */
  updateSettings(userId: number, body: PatchSettingsBody): Promise<PatchSettingsResult>
  /** 刷新云电脑列表 */
  listDesktops(userId: number): Promise<DesktopsResult>
  /** 手动保活（同步） */
  keepalive(userId: number, desktopId: string): Promise<KeepaliveResult>
  /** 切换自动保活开关 */
  setDesktopAuto(userId: number, desktopId: string, auto: boolean): Promise<SetDesktopAutoResult>
  /** 刷新积分与任务 */
  getPoints(userId: number): Promise<PointsResult>
  /** 手动执行积分任务（异步受理） */
  runTask(userId: number, taskDefId: number): Promise<RunTaskResult>
  /** 切换任务自动开关 */
  setTaskAuto(userId: number, taskDefId: number, auto: boolean): Promise<SetTaskAutoResult>
  /** 刷新云智助手 Token 用量与任务 */
  getToken(userId: number): Promise<TokenResult>
  /** 签到 / 领取 Token 任务 */
  checkinTokenTask(userId: number, taskDefId: number): Promise<CheckinTokenTaskResult>
  /** 切换 Token 任务自动开关 */
  setTokenTaskAuto(userId: number, taskDefId: number, auto: boolean): Promise<SetTokenTaskAutoResult>
  /** 日志查询 */
  queryLogs(query: LogQuery): LogsResult
  /** 清空界面日志 */
  clearLogs(userId: number): Promise<LogsClearResult>
}
