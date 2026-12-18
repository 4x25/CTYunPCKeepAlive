import { signal, Text, View } from 'nsh'
import { Dialog, Input } from 'nsh/base'
import { accountLabel } from '../lib/derive'
import { MAX_INTERVAL_MINUTES, MIN_INTERVAL_MINUTES } from '../../shared/constants'
import { isHm } from '../../shared/utils'
import { message, type Model } from '../model'
import { Action, dim, field, label } from './Controls'

export function AccountDialog(props: { model: Model }) {
  const m = props.model
  const mode = m.dialog()!
  const account = m.account()
  const editing = mode === 'edit'
  const credentials = editing || mode === 'add'
  const title = { add: '添加账号', edit: '重新登录', settings: '自动任务设置', delete: '删除账号', clear: '清空日志' }[mode]
  const logHint = m.demo ? '演示日志' : '界面日志'
  const user = signal(editing ? account!.userAccount : '')
  const password = signal('')
  const alias = signal(editing ? account!.alias : '')
  const interval = signal(String(account?.interval ?? ''))
  const start = signal(account?.pointsWindow.winStart ?? '')
  const end = signal(account?.pointsWindow.winEnd ?? '')
  const error = signal('')
  const saving = signal(false)
  const close = () => { if (!saving()) m.dialog.set(null) }

  async function submit() {
    if (saving()) return
    error.set('')
    saving.set(true)
    try {
      let focus: number | undefined
      let text = ''
      if (credentials) {
        if (!user().trim() || !password()) throw new Error('请填写账号和密码')
        if (user().trim().length > 128) throw new Error('账号过长')
        if (password().length > 256) throw new Error('密码过长')
        if (alias().trim().length > 12) throw new Error('备注名过长（最多 12 个字符）')
        const body = { userAccount: user().trim(), password: password(), alias: alias().trim() }
        const result = editing ? await m.service.updateCredentials(account!.userId, body) : await m.service.createAccount(body)
        focus = result.account.userId
        text = result.warnings.join(' · ') || (result.replacedAlias ? `已替换账号 ${result.replacedAlias}` : '登录成功')
      } else if (mode === 'settings') {
        const minutes = Number(interval())
        if (!Number.isInteger(minutes) || minutes < MIN_INTERVAL_MINUTES || minutes > MAX_INTERVAL_MINUTES) {
          throw new Error(`保活间隔需为 ${MIN_INTERVAL_MINUTES}–${MAX_INTERVAL_MINUTES} 分钟`)
        }
        if (!isHm(start()) || !isHm(end()) || start() >= end()) throw new Error('请按 HH:mm 填写，结束时间应晚于开始时间')
        const changed = start() !== account!.pointsWindow.winStart || end() !== account!.pointsWindow.winEnd
        if (changed || minutes !== account!.interval) {
          await m.service.updateSettings(account!.userId, {
            interval: minutes === account!.interval ? undefined : minutes,
            pointsWindow: changed ? { winStart: start(), winEnd: end() } : undefined,
          })
        }
        text = '自动任务设置已保存'
      } else if (mode === 'delete') {
        await m.service.deleteAccount(account!.userId)
        text = '账号已删除'
      } else {
        await m.act('clear', async () => { await m.service.clearLogs(account!.userId); return '界面日志已清空' })
        m.dialog.set(null)
        return
      }
      if (focus) m.select(focus)
      m.dialog.set(null)
      m.notify(text)
    } catch (e) {
      error.set(message(e))
    } finally { saving.set(false) }
  }
  return <Dialog animation="fade" closeOnEscape={!saving()} closeOnBackdropPress={!saving()}
    onOpenChange={e => { if (!e.open) close() }} accessibilityLabel={title}
    backdropClass="bg-black/35" class="m-auto w-[420px] rounded-2xl bg-base-100 p-6 gap-4 shadow-lg">
    <Text class="text-lg font-semibold text-base-content">{title}</Text>
    <If when={credentials}>
      <If when={m.demo}><Text class={dim}>演示模式仅在内存中生效，填写任意模拟账号和密码即可。</Text></If>
      <Text class={label}>账号</Text>
      <Input testID="username" class={field} value={user()} onChange={e => user.set(e.value)} placeholder="手机号、邮箱或账号" />
      <Text class={label}>密码</Text>
      <Input testID="password" masked class={field} value={password()} onChange={e => password.set(e.value)} placeholder="请输入密码" onSubmit={submit} />
      <Text class={label}>别名</Text>
      <Input testID="alias" class={field} value={alias()} onChange={e => alias.set(e.value)} placeholder="可选" onSubmit={submit} />
    </If>
    <If when={mode === 'settings'}>
      <Text class={label}>保活间隔（分钟）</Text>
      <Input testID="minutes" class={field} value={interval()} onChange={e => interval.set(e.value)} />
      <Text class={label}>积分任务执行时段</Text>
      <View class="flex-row items-center gap-3">
        <Input testID="start" class={`${field} flex-1`} value={start()} onChange={e => start.set(e.value)} />
        <Text class={dim}>至</Text>
        <Input testID="end" class={`${field} flex-1`} value={end()} onChange={e => end.set(e.value)} />
      </View>
    </If>
    <If when={mode === 'delete' || mode === 'clear'}>
        <Text class="text-sm text-subtle">{mode === 'delete' ? `删除 ${accountLabel(account!)} 并停止该账号的所有自动任务？` : `清空 ${accountLabel(account!)} 的${logHint}？${m.demo ? '' : '磁盘日志将保留。'}`}</Text>
    </If>
    <If when={error()}><Text class="text-sm text-error">{error()}</Text></If>
    <View class="flex-row justify-end gap-3 pt-2">
      <Action text="取消" disabled={saving()} onPress={close} />
      <Action id="confirm" kind={mode === 'delete' || mode === 'clear' ? 'danger' : 'primary'} disabled={saving()}
        text={saving() ? '正在处理…' : credentials ? '登录' : mode === 'settings' ? '保存' : '确认'} onPress={submit} />
    </View>
  </Dialog>
}
