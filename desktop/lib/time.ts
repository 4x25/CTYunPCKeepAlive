import { LINK_TOTAL_SECONDS } from '../../shared/constants'
import type { Account, PcInstance, RunState } from '../../shared/types'

export function isKeepaliveCountedRun(run: RunState): boolean {
  return run !== 'stopped' && run !== 'starting' && run !== 'stopping'
}

/**
 * 每秒推进倒计时，返回新数组（无变化时返回原数组，便于避免无谓渲染）。
 * - left：auto && 非关机/过渡态 && left != null 时 -1，减到 0 停住；
 * - link：本期恒为 null，投影逻辑保留（到 0 回卷），供后续版本启用。
 */
export function projectCountdowns(accounts: Account[], linkTotalSeconds = LINK_TOTAL_SECONDS): Account[] {
  let touched = false

  const next = accounts.map((account) => {
    let pcs: PcInstance[] | null = null

    account.pcs.forEach((pc, index) => {
      if (pc.link != null) {
        pcs ||= account.pcs.map((item) => ({ ...item }))
        const rest = pc.link - 1
        pcs[index].link = rest <= 0 ? linkTotalSeconds : rest
        return
      }
      if (pc.auto && isKeepaliveCountedRun(pc.run) && pc.left != null && pc.left > 0) {
        pcs ||= account.pcs.map((item) => ({ ...item }))
        pcs[index].left = pc.left - 1
      }
    })

    if (!pcs) return account
    touched = true
    return { ...account, pcs }
  })

  return touched ? next : accounts
}
