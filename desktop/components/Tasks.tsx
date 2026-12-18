import { computed, effect, Scroll, Text, untracked, View } from 'nsh'
import {
  pointsText, rewardOf, taskProgressRatio, taskProgressText, taskStatus, todayDone,
  tokenTaskAction, tokenTaskProgress, tokenTaskRewardText, tokenUsageRatio, tokenUsageText,
} from '../lib/derive'
import { isExecutableTask } from '../../core/points'
import { formatTokenCount } from '../../shared/utils'
import { TOKEN_DAILY_TASK_ID } from '../../shared/constants'
import type { Account, PointTask, TokenTask } from '../../shared/types'
import type { Model } from '../model'
import { Action, Badge, card, dim, Empty, header, label, Progress, row, Stat, Toggle } from './Controls'

export function Tasks(props: { model: Model; account: Account; token: boolean }) {
  const m = props.model
  const a = () => props.account
  const list = (): (PointTask | TokenTask)[] => props.token ? a().tokenTasks : a().tasks
  const key = () => `refresh:${props.token ? 'token' : 'points'}:${a().userId}`
  const ready = () => !!a().token.updatedDate
  function refresh(manual = true) {
    const token = props.token
    const uid = a().userId
    void m.act(key(), async () => {
      if (token) await m.service.getToken(uid)
      else await m.service.getPoints(uid)
      if (manual) return '任务已刷新'
    })
  }
  // 只在进入 Token 页或会话恢复时拉取，倒计时和快照更新不重复请求。
  const tokenUser = computed(() => props.token && a().eaichat.ok ? a().userId : null)
  effect(() => {
    if (tokenUser() != null) untracked(() => refresh(false))
  })
  return <View class="flex-1 gap-4">
    <View class={`${card} flex-row items-center px-6 py-5 gap-8`}>
      <If when={props.token} else={
        <>
          <Each of={a().points.pointsList} key={item => item.pointType}>
            {item => <Stat title={item().pointTypeName} value={pointsText(item().points)} tone="primary" />}
          </Each>
          <Stat title="今日已完成" value={todayDone(a().tasks)} />
          <View class="gap-2 items-start">
            <Text class={dim}>{`自动执行时段  ${a().pointsWindow.winStart} – ${a().pointsWindow.winEnd}`}</Text>
            <Action icon="settings" text="设置时段" onPress={() => m.dialog.set('settings')} />
          </View>
        </>
      }>
        <Stat title="可用 Token" value={ready() ? formatTokenCount(a().token.remainTokens) : '—'} tone="primary" />
        <View class="flex-1 gap-2">
          <Text class={label}>{ready() ? tokenUsageText(a().token) : m.busy(key()) ? '正在获取余额…' : '暂无用量数据'}</Text>
          <If when={ready()}><Progress ratio={tokenUsageRatio(a().token)} /></If>
        </View>
      </If>
    </View>
    <View class={`${card} flex-1`}>
      <View class="flex-row items-center gap-3 px-4 py-3">
        <Text class="flex-1 font-semibold text-base-content">{props.token ? '签到与奖励' : '今日任务'}</Text>
        <Action text={m.busy(key()) ? '刷新中' : '刷新任务'} icon="refresh" onPress={() => refresh()}
          disabled={m.busy(key()) || (props.token && !a().eaichat.ok)} />
      </View>
      <View class={header}>
        <Text class={`${dim} flex-1`}>任务</Text>
        <Text class={`${dim} w-32`}>奖励</Text>
        <Text class={`${dim} w-36`}>完成进度</Text>
        <Text class={`${dim} w-24`}>状态</Text>
        <Text class={`${dim} w-24`}>操作</Text>
        <Text class={`${dim} w-11`}>自动</Text>
      </View>
      <If when={list().length > 0} else={<Empty title={m.busy(key()) ? '正在获取任务…' : '暂无可用任务'} />}>
        <Scroll class="flex-1">
          <Each of={list()} key={item => item.taskDefId}>
            {item => <TaskRow model={m} account={a()} item={item()} />}
          </Each>
        </Scroll>
      </If>
      <View class="border-t border-base-300 px-4 py-3">
        <Text class={dim}>{props.token ? '每日签到可自动执行，连续签到达标后可手动领取奖励。' : 'AI 对话可在设定时段自动执行。登录、使用时长等任务需在官方客户端完成。'}</Text>
      </View>
    </View>
  </View>
}

function TaskRow(props: { model: Model; account: Account; item: PointTask | TokenTask }) {
  const m = props.model
  const uid = () => props.account.userId
  const item = () => props.item
  const key = () => `task:${uid()}:${item().taskDefId}`
  const busy = () => item().busy || m.busy(key())
  const view = computed(() => {
    const task = item()
    if ('canReceive' in task) {
      const action = tokenTaskAction(task)
      const progress = tokenTaskProgress(task)
      return {
        status: action.status, reward: tokenTaskRewardText(task), progress: progress.text,
        ratio: progress.ratio, action: action.label, disabled: action.disabled || !props.account.eaichat.ok,
        toggle: task.taskDefId === TOKEN_DAILY_TASK_ID,
      }
    }
    const runnable = isExecutableTask(task.taskDefId)
    return {
      status: taskStatus(task), reward: `+${rewardOf(task)} 积分`, progress: taskProgressText(task),
      ratio: taskProgressRatio(task), action: runnable ? '执行' : '客户端',
      disabled: !runnable || task.status !== 0 || !props.account.eaichat.ok, toggle: runnable || task.auto,
    }
  })
  function run() {
    const task = item()
    void m.act(key(), async () => {
      if ('canReceive' in task) {
        const result = await m.service.checkinTokenTask(uid(), task.taskDefId)
        if (!result.ok) throw new Error('操作未完成，请刷新后重试')
        return task.taskDefId === TOKEN_DAILY_TASK_ID ? '签到成功' : '奖励已领取'
      }
      await m.service.runTask(uid(), task.taskDefId)
      return '任务已受理，完成后将自动更新进度'
    })
  }
  function change(auto: boolean) {
    const task = item()
    void m.act(key(), async () => {
      if ('canReceive' in task) await m.service.setTokenTaskAuto(uid(), task.taskDefId, auto)
      else await m.service.setTaskAuto(uid(), task.taskDefId, auto)
    })
  }
  return <View class={`${row} h-[74px]`}>
    <Text class={`${label} flex-1 truncate`}>{item().taskDefName}</Text>
    <Text class="text-sm w-32 text-primary">{view().reward}</Text>
    <View class="w-36 pr-8 gap-1">
      <Text class={dim}>{view().progress}</Text>
      <Progress ratio={view().ratio} />
    </View>
    <View class="w-24"><Badge text={busy() ? '处理中' : view().status} tone={item().status === 2 || 'canReceive' in item() && !view().disabled ? 'success' : 'subtle'} /></View>
    <View class="w-24 items-start"><Action kind="soft" text={view().action} id={`task-${item().taskDefId}`} disabled={busy() || view().disabled} onPress={run} /></View>
    <View class="w-11"><If when={view().toggle} else={<Text class={dim}>—</Text>}>
      <Toggle on={item().auto} disabled={busy() || ('canReceive' in item() && !props.account.eaichat.ok)} name={`自动${item().taskDefName}`} change={change} />
    </If></View>
  </View>
}
