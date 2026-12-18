import { batch, cleanup, computed, signal } from 'nsh'
import type { DesktopService } from '../shared/service'
import type { StateSnapshot } from '../shared/types'
import { projectCountdowns } from './lib/time'

export const pages = ['云电脑保活', '积分任务', '云智助手 Token', '运行日志'] as const
export type Page = typeof pages[number]
type DialogName = 'add' | 'edit' | 'delete' | 'settings' | 'clear'

export function createModel(service: DesktopService, demo: boolean) {
  const snapshot = signal<StateSnapshot | null>(null)
  const selected = signal(0)
  const account = computed(() => snapshot()?.accounts.find(a => a.userId === selected()))
  const page = signal<Page>(pages[0])
  const dialog = signal<DialogName | null>(null)
  const error = signal('')
  const pending = signal<string[]>([])
  const busy = (key: string) => pending().includes(key)
  const notice = signal<{ text: string; failed: boolean } | null>(null)
  let dismiss: ReturnType<typeof setTimeout>
  function notify(text: string, failed = false) {
    clearTimeout(dismiss)
    notice.set({ text, failed })
    dismiss = setTimeout(() => notice.set(null), failed ? 5500 : 2800)
  }

  function select(id: number) {
    batch(() => {
      selected.set(id)
      page.set(pages[0])
      dialog.set(null)
      notice.set(null)
    })
  }

  const revision = computed(() => snapshot()?.revision)
  let disposed = false
  function sync() {
    const data = service.snapshot()
    batch(() => {
      snapshot.set(data)
      if (!data.accounts.some(a => a.userId === selected())) {
        const first = data.accounts[0]?.userId ?? 0
        if (selected() !== first) select(first)
      }
    })
  }

  async function act(key: string, run: () => Promise<string | void>) {
    if (busy(key)) return
    pending.update(keys => [...keys, key])
    const original = selected()
    try {
      const text = await run()
      if (disposed) return
      if (text && original === selected()) notify(text)
    } catch (e) {
      if (!disposed && original === selected()) notify(message(e), true)
    } finally {
      if (!disposed) pending.update(keys => keys.filter(k => k !== key))
    }
  }

  let unsubscribe: (() => void) | undefined
  void service.start().then(() => {
    if (disposed) return
    unsubscribe = service.subscribe(sync)
    sync()
  }).catch(e => { if (!disposed) error.set(message(e)) })
  // 仅推进显示秒数。后台计划独立运行，执行结果通过订阅送达。
  let lastTick = Date.now()
  const tick = setInterval(() => {
    const state = snapshot()
    const now = Date.now()
    const elapsed = now - lastTick
    lastTick = now
    if (!state) return
    if (elapsed > 2000 || elapsed < 0) return sync()
    const accounts = projectCountdowns(state.accounts)
    if (accounts !== state.accounts) snapshot.set({ ...state, accounts })
  }, 1000)
  cleanup(() => {
    disposed = true
    unsubscribe?.()
    clearInterval(tick)
    clearTimeout(dismiss)
  })
  return { service, demo, snapshot, revision, account, selected, select, page, dialog, error, busy, act, notice, notify }
}

export const message = (e: unknown) => e instanceof Error ? e.message : String(e)
export type Model = ReturnType<typeof createModel>
