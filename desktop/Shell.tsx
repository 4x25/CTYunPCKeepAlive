import { cleanup, colorScheme, openUrl, Scroll, setColorScheme, Storage, Text, View } from 'nsh'
import { Button } from 'nsh/base'
import { Application, Window } from 'nsh/desktop'
import { demoService } from '../demo/service'
import { AccountManager } from '../core/manager'
import { maskOf } from '../shared/utils'
import type { Account } from '../shared/types'
import { createModel, pages, type Model } from './model'
import { Action, Badge, dim, Empty } from './components/Controls'
import { Icon } from './components/icons'
import { Desktops } from './components/Desktops'
import { Tasks } from './components/Tasks'
import { Logs } from './components/Logs'
import { AccountDialog } from './components/AccountDialog'

const dot = { ok: 'success', warn: 'warning', danger: 'error', load: 'primary' }
const icons = ['desktop', 'points', 'token', 'logs'] as const
const accountName = (a: Account) => a.alias || maskOf(a.userAccount)

export function Shell(props: { demo: boolean }) {
  cleanup(Application.on('reopen', () => Window.get('main')?.focus()))
  const service = props.demo ? demoService : new AccountManager()
  // 退出监听属于应用根节点。普通关窗先排空写入队列，系统退出时复用同一个清理操作。
  let closing: Promise<void> | undefined
  const close = () => closing ??= service.close()
  function quit() {
    if (!closing) void close().finally(() => Application.quit())
  }
  cleanup(Application.on('quit', close))
  cleanup(Application.on('quitRequest', quit))
  return <Window id="main" title="天翼云电脑保活助手" closeOnPress={false} onClosePress={quit}>
    <Content service={service} demo={props.demo} />
  </Window>
}

function Content(props: { service: Model['service']; demo: boolean }) {
  const m = createModel(props.service, props.demo)
  cleanup(Application.on('secondInstance', ({ args }) => {
    if (args.includes('--demo') !== m.demo) {
      m.notify(`当前为${m.demo ? '演示' : '本地'}模式，请先退出应用再切换模式`, true)
    }
  }))
  if (!props.demo) {
    void Storage.getItem('theme').then(theme => {
      if (theme === 'light' || theme === 'dark') setColorScheme(theme)
    })
  }
  return <View class="flex-1 flex-row bg-base-200">
    <Sidebar model={m} />
    <View class="flex-1 px-6 py-5 gap-4">
      <If when={m.error()}><Text class="text-error text-sm">{m.error()}</Text></If>
      <If when={m.snapshot()} else={<Empty title={m.error() ? '无法载入本地配置' : '正在载入账号…'} />}>
        <If when={m.account()} else={
          <Empty title="添加第一个云电脑账号" hint="登录后可管理云电脑保活、积分任务和每日签到。">
            <Action text="添加第一个账号" kind="primary" icon="add" onPress={() => m.dialog.set('add')} />
          </Empty>
        }>
          {account => <AccountPanel model={m} account={account()} />}
        </If>
      </If>
    </View>
    <If when={m.dialog()}><AccountDialog model={m} /></If>
    <If when={m.notice()}>{notice =>
      <View class="absolute bottom-5 right-8 max-w-[600px] rounded-xl border border-base-300 bg-base-100 px-5 py-3 shadow-lg">
        <Text class={notice().failed ? 'text-sm text-error' : 'text-sm text-success'}>{notice().text}</Text>
      </View>
    }</If>
  </View>
}

function Sidebar(props: { model: Model }) {
  const m = props.model
  const full = () => (m.snapshot()?.accounts.length ?? 0) >= (m.snapshot()?.maxAccounts ?? 0)
  function theme() {
    const next = colorScheme() === 'dark' ? 'light' : 'dark'
    setColorScheme(next)
    if (!m.demo) void Storage.setItem('theme', next)
  }
  return <View class="w-[208px] gap-4 border-r border-base-300 bg-base-100 px-3 py-5">
    <View class="flex-row items-center gap-3 px-2 pb-3">
      <View class="rounded-xl bg-primary p-2"><Icon name="cloud" size={24} color="primary-content" /></View>
      <View class="gap-0.5">
        <Text class="text-base font-semibold text-base-content">天翼云电脑</Text>
        <Text class={dim}>保活助手</Text>
      </View>
    </View>
    <View class="flex-row justify-between px-2">
      <Text class={dim}>我的账号</Text>
      <Text class={dim}>{m.snapshot() ? `${m.snapshot()!.accounts.length} / ${m.snapshot()!.maxAccounts}` : ''}</Text>
    </View>
    <Scroll class="flex-1">
      <Each of={m.snapshot()?.accounts ?? []} key={a => a.userId}>{a =>
        <Button onPress={() => m.select(a().userId)} testID={`account-${a().userId}`}
          class={`mb-1.5 flex-row gap-3 items-center rounded-xl p-3 ${m.selected() === a().userId ? 'bg-selected' : 'hover:bg-base-200'}`}>
          <View class={`size-2 rounded-full bg-${dot[a().dot]}`} />
          <View class="flex-1 gap-1">
            <Text class={`text-sm font-semibold truncate ${m.selected() === a().userId ? 'text-primary' : 'text-base-content'}`}>{accountName(a())}</Text>
            <Text class={dim}>{maskOf(a().userAccount)}</Text>
          </View>
        </Button>
      }</Each>
    </Scroll>
    <Action text="添加账号" icon="add" kind="primary" disabled={full()} onPress={() => m.dialog.set('add')} />
    <View class="border-t border-base-300 pt-4 gap-3">
      <View class="flex-row items-center justify-between px-1">
        <Badge text={m.demo ? '演示模式' : '本地模式'} tone={m.demo ? 'warning' : 'success'} />
        <Text class={dim}>v2.0.0</Text>
      </View>
      <View class="flex-row justify-between items-center">
        <Action text={colorScheme() === 'dark' ? '浅色' : '深色'} icon={colorScheme() === 'dark' ? 'sun' : 'moon'} kind="quiet" onPress={theme} />
        <Action text="GitHub" icon="github" kind="quiet" onPress={() => void openUrl('https://github.com/4x25/CTYunPCKeepAlive')} />
      </View>
    </View>
  </View>
}

function AccountPanel(props: { model: Model; account: Account }) {
  const m = props.model
  const a = () => props.account
  function retry() {
    if (a().banner?.act === 'relogin') m.dialog.set('edit')
    else void m.act('relogin', async () => { await m.service.relogin(a().userId) })
  }
  return <View class="flex-1 gap-4">
    <View class="flex-row items-center gap-3 h-10">
      <Text class="text-[22px] font-semibold text-base-content max-w-[300px] truncate">{accountName(a())}</Text>
      <Text class={`${dim} flex-1`}>{maskOf(a().userAccount)}</Text>
      <Action text="删除账号" icon="remove" kind="quiet" onPress={() => m.dialog.set('delete')} />
    </View>
    <If when={!a().banner} else={
      <Empty title={a().dot === 'danger' ? '登录失败' : a().dot === 'warn' ? '需要验证' : '正在登录'} hint={a().banner?.text}>
        <If when={a().banner?.btn}><Action kind="primary" text={a().banner?.btn ?? ''} disabled={m.busy('relogin')} onPress={retry} /></If>
      </Empty>
    }>
      <View class="flex-row gap-6 border-b border-base-300">
        <Each of={pages}>{(page, i) =>
          <Button onPress={() => m.page.set(page())} class={`flex-row items-center gap-2 pb-3 px-1 border-b-2 ${m.page() === page() ? 'border-primary' : 'border-transparent hover:border-track'}`}>
            <Icon name={icons[i()]} color={m.page() === page() ? 'primary' : 'subtle'} />
            <Text class={`text-sm font-medium ${m.page() === page() ? 'text-primary' : 'text-subtle'}`}>{page()}</Text>
          </Button>
        }</Each>
      </View>
      <If when={!a().eaichat.ok}>
        <View class="flex-row items-center gap-2 bg-warning/10 p-3 rounded-lg">
          <Icon name="warning" color="warning" /><Text class="text-warning text-sm flex-1">{a().eaichat.msg || '云智助手会话不可用'}</Text>
        </View>
      </If>
      <If when={m.page() === pages[0]}><Desktops model={m} account={a()} /></If>
      <If when={m.page() === pages[1] || m.page() === pages[2]}><Tasks model={m} account={a()} token={m.page() === pages[2]} /></If>
      <If when={m.page() === pages[3]}><Logs model={m} account={a()} /></If>
    </If>
  </View>
}
