import { TASK_DURATION_IDS, TOKEN_DAILY_TASK_ID } from '../../shared/constants'
import type { Account, PcInstance, PointTask, TokenSummary, TokenTask } from '../../shared/types'
import { formatHms, formatTokenCount, maskOf } from '../../shared/utils'
import { tokenCheckedDays, tokenRewardOf } from '../../core/token'

export function accountLabel(account: Account): string {
  return (account.alias ? account.alias + ' ' : '') + maskOf(account.userAccount)
}

/** 文件名优先用别名，否则使用掩码，并替换文件系统中的非法字符。 */
export function accountFileSlug(account: Account): string {
  const raw = account.alias || maskOf(account.userAccount)
  return raw.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim() || 'export'
}

export function lastCell(pc: PcInstance) {
  if (pc.lastAt == null) return { at: '—', summary: null, failed: false }
  const at = formatHms(pc.lastAt)
  const message = pc.lastMsg ?? ''
  if (message.includes('失败')) {
    const reason = message.split(/失败[:：·]\s*/)[1]?.replace(/[（，,].*$/, '').trim()
    return { at, summary: reason ? `失败 · ${reason.slice(0, 24)}` : '失败', failed: true }
  }
  return { at, summary: message.includes('成功') ? '成功' : message, failed: false }
}

export function taskProgressText(task: PointTask): string {
  if (task.isDisplayProgress === false) return '—'
  if ((TASK_DURATION_IDS as readonly number[]).includes(task.taskDefId)) {
    return `${Math.floor(task.currentProgress / 60)} / ${Math.floor(task.totalProgress / 60)} 分钟`
  }
  return `${task.currentProgress} / ${task.totalProgress} 次`
}

export function taskProgressRatio(task: PointTask): number {
  if (task.isDisplayProgress === false || !task.totalProgress) return 0
  return Math.max(0, Math.min(1, task.currentProgress / task.totalProgress))
}

export function taskStatus(task: PointTask): string {
  return ['未完成', '发放中', '已完成', '已失效'][task.status] ?? '未知'
}

export function rewardOf(task: PointTask): number {
  return task.pointsList.reduce((sum, item) => sum + item.value, 0)
}

export function pointsText(value: number): string {
  return value.toLocaleString('en-US')
}

export function todayDone(tasks: PointTask[]): string {
  return `${tasks.filter(task => task.status === 2).length} / ${tasks.length}`
}

export function tokenUsageText(token: TokenSummary): string {
  return `已消耗 ${formatTokenCount(token.usedTokens)} / 共 ${formatTokenCount(token.totalTokens)}`
}

export function tokenUsageRatio(token: TokenSummary): number {
  if (!token.totalTokens) return 0
  return Math.max(0, Math.min(1, token.usedTokens / token.totalTokens))
}

/** 连续签到进度可能延迟一天，取已发放天数与当前进度的较大值。 */
export function tokenTaskProgress(task: TokenTask) {
  const total = task.totalProgress > 0 ? task.totalProgress : Math.max(1, Object.keys(task.receiveProgressMap).length)
  const current = Math.min(total, Math.max(task.currentProgress, tokenCheckedDays(task)))
  return { text: task.isDisplayProgress === false ? '—' : `${current} / ${total} 天`, ratio: current / total }
}

export function tokenTaskRewardText(task: TokenTask): string {
  return `+${formatTokenCount(tokenRewardOf(task))} Token`
}

export function tokenTaskAction(task: TokenTask) {
  const daily = task.taskDefId === TOKEN_DAILY_TASK_ID
  if (task.busy) return { status: '操作中', label: daily ? '签到中…' : '领取中…', disabled: true }
  if (task.status === 0 && task.canReceive) {
    const label = daily ? '签到' : '领取'
    return { status: `可${label}`, label, disabled: false }
  }
  const pending = daily ? (task.isSatisfiedCondition ? '已签到' : '未完成') : '未达标'
  const status = [pending, '发放中', '已完成', '已失效'][task.status] ?? '未知'
  return { status, label: status, disabled: true }
}

/** 日志时间由 nowStr 统一生成为 YYYY-MM-DD HH:mm:ss。 */
export function logTime(t: string): string {
  return t.length === 19 ? t.slice(11) : t
}
