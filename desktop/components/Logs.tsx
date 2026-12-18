import { computed, Scroll, signal, Text, View } from 'nsh'
import { Button, Input } from 'nsh/base'
import { pickSavePath } from 'nsh/desktop'
import { writeFile } from 'fs/promises'
import { accountFileSlug, accountLabel, logTime } from '../lib/derive'
import { LOG_LEVELS as levels, LOG_MODULES as modules } from '../../shared/constants'
import type { Account } from '../../shared/types'
import { message, type Model } from '../model'
import { Action, Badge, card, dim, Empty, field, header, row, Toggle } from './Controls'

const tone = { DEBUG: 'subtle', INFO: 'primary', WARN: 'warning', ERROR: 'error' }

function Filter(props: { options: string[]; value: string; choose: (value: string) => void }) {
  return <View class="flex-row items-center gap-1">
    <Each of={props.options}>{option =>
      <Button class={`rounded-md px-2 py-1 ${props.value === option() ? 'bg-selected' : 'hover:bg-base-200'}`}
        onPress={() => props.choose(option())}>
        <Text class={`text-xs ${props.value === option() ? 'text-primary font-medium' : 'text-subtle'}`}>{option()}</Text>
      </Button>
    }</Each>
  </View>
}

export function Logs(props: { model: Model; account: Account }) {
  const m = props.model
  const kw = signal('')
  const lv = signal('全部级别')
  const mod = signal('全部模块')
  const sys = signal(false)
  const uid = computed(() => props.account.userId)
  const query = () => ({
    userId: uid(), kw: kw().trim() || undefined, includeSys: sys(),
    lv: levels.find(l => lv() === l), mod: modules.find(s => mod() === s),
  })
  const data = computed(() => {
    m.revision()
    return m.service.queryLogs(query())
  })
  async function save() {
    try {
      const { rows } = m.service.queryLogs({ ...query(), limit: 1000 })
      const path = await pickSavePath({ title: '保存日志', fileName: `日志-${accountFileSlug(props.account)}.txt` })
      if (!path) return
      await writeFile(path, rows.map(r => `${r.t} [${r.lv}] [${r.mod}] ${r.msg}`).join('\n'))
      m.notify(`已导出 ${rows.length} 条日志`)
    } catch (error) { m.notify(message(error), true) }
  }
  return <View class={`${card} flex-1`}>
    <View class="gap-3 p-4">
      <View class="flex-row items-center gap-3">
        <Input testID="keyword" placeholder="搜索日志内容" class={`${field} flex-1`} value={kw()} onChange={e => kw.set(e.value)} />
        <Toggle name="包含系统日志" on={sys()} change={sys.set} /><Text class={dim}>包含系统日志</Text>
        <Action text="导出" onPress={save} disabled={!data().rows.length} />
        <Action text="清空" kind="danger" onPress={() => m.dialog.set('clear')} />
      </View>
      <View class="flex-row items-center justify-between">
        <Filter options={['全部级别', ...levels]} value={lv()} choose={lv.set} />
        <Filter options={['全部模块', ...modules]} value={mod()} choose={mod.set} />
      </View>
    </View>
    <View class={header}>
      <Text class={`${dim} w-24`}>时间</Text><Text class={`${dim} w-20`}>级别</Text>
      <Text class={`${dim} w-16`}>模块</Text><Text class={dim}>内容</Text>
    </View>
    <If when={data().rows.length} else={<Empty title="没有匹配的日志" />}>
      <Scroll class="flex-1">
        <Each of={data().rows} key={r => r.seq}>{r =>
          <View class={`${row} py-3`}>
            <Text class={`${dim} w-24 font-mono`}>{logTime(r().t)}</Text>
            <View class="w-20"><Badge text={r().lv} tone={tone[r().lv]} /></View>
            <Text class={`${dim} w-16`}>{r().mod}</Text>
            <Text class="flex-1 text-[13px] text-base-content">{r().msg}</Text>
          </View>
        }</Each>
      </Scroll>
    </If>
    <View class="px-4 py-3 border-t border-base-300">
      <Text class={dim}>{`${accountLabel(props.account)}    显示 ${data().rows.length} / ${data().total} 条 · 导出最近 1000 条匹配记录`}</Text>
    </View>
  </View>
}
