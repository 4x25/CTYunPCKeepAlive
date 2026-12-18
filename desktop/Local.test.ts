import { expect, test } from 'nsh/test'
import { readFile, readdir, writeFile } from 'fs/promises'
import { AccountManager } from '../core/manager'
import { AccountSession } from '../core/session'
import { RevisionCounter } from '../shared/changes'
import { CONFIG_DIR, CONFIG_PATH, LOG_DIR, loadConfig, saveConfig } from '../store/config'
import { flushLogs } from '../store/logs'
import type { CtyunClient } from '../upstream/ctyun-client'
import type { EaiChatClient } from '../upstream/eaichat-client'

const account = {
  userId: 42, userAccount: 'local@demo', password: 'offline', alias: '离线测试', interval: 19,
  pointsWindow: { winStart: '09:00', winEnd: '11:00' }, desktops: [], tasks: [], tokenTasks: [],
}

const sessionDeps = () => ({
  revision: new RevisionCounter(), log() {}, refreshed() {}, desktopsUpdated() {}, disposed() {}, planLeft: () => null,
})

test('重启后修正凭据，自动开关只随相同的实例和任务恢复', () => {
  const deps = sessionDeps()
  const before = new AccountSession({
    ...account, desktops: [{ desktopId: 'b', auto: true }], tasks: [{ taskDefId: 1004, auto: true }],
  }, deps)
  const after = new AccountSession(account, deps)
  const machines = ['a', 'b'].map(desktopId => ({
    desktopId, desktopName: desktopId, run: 'running' as const, osType: 'Windows', foreignDesktopId: null, expireDate: null,
  }))
  after.applyDesktopList(machines)
  after.applyTaskList([1002, 1004].map(taskDefId => ({
    taskDefId, taskDefName: String(taskDefId), taskCalendarType: 5, pointsList: [], currentProgress: 0,
    totalProgress: 1, status: 0, isDisplayProgress: true,
  })))
  after.inheritSettingsFrom(before)
  expect(after.toAccount().pcs.map(pc => pc.auto)).toEqual([false, true])
  expect(after.toAccount().tasks.map(task => task.auto)).toEqual([false, true])
  after.applyDesktopList(machines.reverse())
  expect(after.toAccount().pcs.map(pc => pc.auto)).toEqual([true, false])
})

test('签到后首次复查失败，后续自动复查会通知界面更新 Token 和积分余额', async () => {
  const deps = sessionDeps()
  const session = new AccountSession(account, deps)
  let signed = false
  let failOnce = true
  let submissions = 0
  const eai = {
    async checkinTokenTask() { signed = true; submissions++ },
    async getTokenTasks() {
      return [{
        taskDefId: 3001, taskDefName: '每日签到', taskCalendarType: 57, taskSort: 1,
        pointsList: [{ type: 600, typeDesc: 'Token', value: 20 }], currentProgress: Number(signed),
        totalProgress: 7, status: signed ? 2 : 0, isDisplayProgress: true, canReceive: !signed,
        isSatisfiedCondition: true, receiveProgressMap: {},
      }]
    },
    async getTokenUsage() {
      if (signed && failOnce) {
        failOnce = false
        throw new Error('用量暂时不可用')
      }
      const remainTokens = signed ? 195 : 175
      return { totalTokens: remainTokens, remainTokens, usedTokens: 0, expTokens: 0 }
    },
    async logout() {},
  } satisfies Pick<EaiChatClient, 'checkinTokenTask' | 'getTokenTasks' | 'getTokenUsage' | 'logout'>
  const ctyun = {
    async getTaskList() { return [] },
    async getUserPoints() { return [{ pointType: 1, pointTypeName: '通用积分', points: 100, willOutDate: null }] },
    async logout() {},
  } satisfies Pick<CtyunClient, 'getTaskList' | 'getUserPoints' | 'logout'>
  // 只替换两套上游连接，使用 NSH 的真实计时器和会话订阅。
  Object.assign(session, { eai, ctyun })
  try {
    await session.refreshToken()
    const first = await session.checkinTokenTask(3001)
    expect(first.token.remainTokens).toBe(175)
    session.scheduleRewardRefresh('points')
    await new Promise<void>(resolve => {
      const stop = deps.revision.subscribe(() => {
        const state = session.toAccount()
        if (state.token.remainTokens === 195 && state.points.pointsList[0]?.points === 100) {
          stop()
          resolve()
        }
      })
    })
    expect(session.toAccount().tokenTasks[0].canReceive).toBe(false)
    expect(submissions).toBe(1)
  } finally {
    session.dispose()
  }
}, 18_000)

// npm test 为宿主分配一次性主目录。直接运行 CLI 时仅注册纯内存测试。
if (/[\\/]ctyun-nsh-test-[\w-]+[\\/]\.ctyun-pc-keep-alive$/.test(CONFIG_DIR)) {
  test('损坏的配置先备份，遇到新版配置则保留原件', async () => {
    await saveConfig({ version: 1, accounts: [] })
    const newer = '{"version":2,"records":[]}'
    await writeFile(CONFIG_PATH, newer)
    await expect(loadConfig()).rejects.toThrow('版本 2')
    expect(await readFile(CONFIG_PATH, 'utf8')).toBe(newer)
    await writeFile(CONFIG_PATH, '{bad')
    expect((await loadConfig()).config.accounts).toEqual([])
    const backups = (await readdir(CONFIG_DIR)).filter(file => file.startsWith('config.json.bad-'))
    expect(backups.length).toBe(1)
    expect(await readFile(`${CONFIG_DIR}/${backups[0]}`, 'utf8')).toBe('{bad')
  })

  test('本地模式恢复配置，发布账号状态，保存设置并保留磁盘日志', async () => {
    const manager = new AccountManager()
    const originalFetch = globalThis.fetch
    const requests: string[] = []
    globalThis.fetch = async input => {
      requests.push(String(input))
      return Response.json({ code: 51010, msg: '测试登录失败' })
    }
    const statuses: string[] = []
    const unsubscribe = manager.subscribe(() => {
      const account = manager.snapshot().accounts[0]
      if (account) statuses.push(account.dot)
    })
    try {
      await saveConfig({ version: 1, accounts: [account] })
      await manager.start()
      await manager.restore()
      expect(requests.filter(url => url.endsWith('/getServData')).length).toBe(1)
      expect(requests.some(url => url.endsWith('/logout'))).toBe(true)
      expect(statuses.includes('load')).toBe(true)
      expect(statuses.includes('danger')).toBe(true)
      expect('password' in manager.snapshot().accounts[0]).toBe(false)
      await manager.updateSettings(42, { interval: 15 })
      const saved = JSON.parse(await readFile(CONFIG_PATH, 'utf8'))
      expect(saved.accounts[0].interval).toBe(15)
      expect(manager.queryLogs({ userId: 42 }).total > 0).toBe(true)
      await manager.clearLogs(42)
      expect(manager.queryLogs({ userId: 42 }).total).toBe(0)
      await flushLogs()
      const logs = (await readdir(LOG_DIR)).find(file => file.startsWith('log-42-'))
      expect(!!logs).toBe(true)
      const data = await readFile(`${LOG_DIR}/${logs}`, 'utf8')
      expect(data.includes('offline')).toBe(false)
      expect(data.trim().split('\n').length >= 2).toBe(true)
      await manager.deleteAccount(42)
      expect(JSON.parse(await readFile(CONFIG_PATH, 'utf8')).accounts.length).toBe(0)
    } finally {
      unsubscribe()
      await manager.close()
      globalThis.fetch = originalFetch
    }
  })
}
