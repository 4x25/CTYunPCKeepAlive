/** 同一轮业务操作可能同时改动实例、任务与日志。合并同步变更，避免展示中间状态。 */
export class RevisionCounter {
  private current = 0
  private queued = false
  private readonly listeners = new Set<() => void>()

  get value(): number {
    return this.current
  }

  subscribe(listener: () => void) {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  bump(): void {
    this.current++
    if (this.queued || !this.listeners.size) return
    this.queued = true
    queueMicrotask(() => {
      this.queued = false
      for (const listener of this.listeners) listener()
    })
  }
}
