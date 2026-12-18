import { Scroll, Text, View } from 'nsh'
import { lastCell } from '../lib/derive'
import { isKeepaliveCountedRun } from '../lib/time'
import type { Account, PcInstance } from '../../shared/types'
import type { Model } from '../model'
import { Action, Badge, card, dim, Empty, header, label, row, Stat, Toggle } from './Controls'

const status = {
  running: ['运行中', 'success'], starting: ['启动中', 'warning'], stopping: ['关机中', 'warning'],
  stopped: ['已关机', 'subtle'], error: ['异常', 'error'],
}

function countdown(pc: PcInstance) {
  if (pc.link != null) return '任务占用'
  if (!pc.auto) return '未开启'
  if (pc.left == null) return '已暂停'
  if (!pc.left) return '等待执行'
  return [Math.floor(pc.left / 60), pc.left % 60].map(n => String(n).padStart(2, '0')).join(':')
}

export function Desktops(props: { model: Model; account: Account }) {
  const m = props.model
  const a = () => props.account
  const key = () => `refresh:${a().userId}`
  function refresh() {
    void m.act(key(), async () => {
      await m.service.listDesktops(a().userId)
      return '云电脑列表已刷新'
    })
  }
  return <View class="flex-1 gap-4">
    <View class={`${card} flex-row items-center px-6 py-4`}>
      <Stat title="全部实例" value={`${a().pcs.length} 台`} />
      <Stat title="运行中" value={`${a().pcs.filter(p => p.run === 'running').length} 台`} tone="success" />
      <Stat title="自动保活" value={`${a().pcs.filter(p => p.auto).length} 台`} tone="primary" />
      <Stat title="保活间隔" value={`${a().interval} 分钟`} />
      <Action text="调整间隔" icon="settings" onPress={() => m.dialog.set('settings')} />
    </View>
    <View class={`${card} flex-1`}>
      <View class="flex-row items-center gap-4 px-4 py-3">
        <Text class="font-semibold text-base-content">云电脑列表</Text>
        <Text class={`${dim} flex-1`}>{m.snapshot()?.refreshedAt ? `上次刷新 ${m.snapshot()?.refreshedAt}` : ''}</Text>
        <Action text={m.busy(key()) ? '刷新中' : '刷新列表'} icon="refresh" disabled={m.busy(key())} onPress={refresh} />
      </View>
      <View class={header}>
        <Text class={`${dim} flex-1`}>实例名称 / ID</Text>
        <Text class={`${dim} w-20`}>状态</Text>
        <Text class={`${dim} w-28`}>下次保活</Text>
        <Text class={`${dim} w-36`}>最近结果</Text>
        <Text class={`${dim} w-28`}>手动操作</Text>
        <Text class={`${dim} w-11`}>自动</Text>
      </View>
      <If when={a().pcs.length > 0} else={<Empty title="暂无云电脑" hint="刷新列表后查看可用实例" />}>
        <Scroll class="flex-1">
          <Each of={a().pcs} key={pc => pc.desktopId}>
            {pc => <DesktopRow model={m} account={a()} pc={pc()} />}
          </Each>
        </Scroll>
      </If>
    </View>
  </View>
}

function DesktopRow(props: { model: Model; account: Account; pc: PcInstance }) {
  const m = props.model
  const pc = () => props.pc
  const uid = () => props.account.userId
  const key = () => `pc:${uid()}:${pc().desktopId}`
  const busy = () => m.busy(key())
  const blocked = () => !isKeepaliveCountedRun(pc().run) || !props.account.eaichat.ok
  const last = () => lastCell(pc())
  function run() {
    const target = pc()
    void m.act(key(), async () => {
      const result = await m.service.keepalive(uid(), target.desktopId)
      if (!result.ok) throw new Error(result.lastMsg)
      return `${target.desktopName} · ${result.lastMsg}`
    })
  }
  function change(auto: boolean) {
    void m.act(key(), async () => { await m.service.setDesktopAuto(uid(), pc().desktopId, auto) })
  }
  return <View class={`${row} h-[62px] hover:bg-base-200/60`}>
    <View class="flex-1 gap-1 pr-2">
      <Text class={`${label} truncate`}>{pc().desktopName}</Text>
      <Text class={`${dim} truncate`}>{`${pc().osType} · ${pc().desktopId}`}</Text>
    </View>
    <View class="w-20"><Badge text={status[pc().run][0]} tone={status[pc().run][1]} /></View>
    <Text class={`w-28 ${pc().left != null ? 'font-mono text-sm font-medium text-primary' : dim}`}>{countdown(pc())}</Text>
    <View class="w-36 gap-1 pr-2">
      <Text class="text-[13px] font-mono text-base-content">{last().at}</Text>
      <If when={last().summary}><Text class={`text-xs truncate ${last().failed ? 'text-error' : 'text-subtle'}`}>{last().summary}</Text></If>
    </View>
    <View class="w-28 items-start">
      <Action id={`run-${pc().desktopId}`} kind="soft" text={busy() ? '处理中…' : '立即保活'} onPress={run}
        disabled={busy() || blocked() || pc().link != null} />
    </View>
    <View class="w-11"><Toggle on={pc().auto} disabled={busy() || (blocked() && !pc().auto)} name={`${pc().desktopName}自动保活`} change={change} /></View>
  </View>
}
