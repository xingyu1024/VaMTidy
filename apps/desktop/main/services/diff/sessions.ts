/**
 * 批量差异取消登记表。
 *
 * 渲染层每次批量对比生成一个 sessionId 随 invoke 传进来；取消通道按同一个
 * sessionId abort。服务层本身早就接受 `AbortSignal`，这里只负责把跨 IPC 的
 * 两次调用对上号。取消不产生部分结果（`VarDiffService.diffBatch` 直接抛
 * `aborted`），所以 UI 不需要处理半批数据。
 */
export class DiffBatchSessions {
  private readonly active = new Map<string, AbortController>()

  /** 无 sessionId 时返回空句柄，保持旧的单向调用兼容。 */
  begin(sessionId?: string): { signal?: AbortSignal; finish: () => void } {
    if (!sessionId) return { signal: undefined, finish: () => undefined }
    const controller = new AbortController()
    this.active.set(sessionId, controller)
    return {
      signal: controller.signal,
      finish: () => {
        // 同一 id 被复用启动第二批时，旧批次的 finish 不能删掉新控制器。
        if (this.active.get(sessionId) === controller) this.active.delete(sessionId)
      }
    }
  }

  cancel(sessionId: string): boolean {
    const controller = this.active.get(sessionId)
    if (!controller) return false
    controller.abort()
    return true
  }

  get size(): number {
    return this.active.size
  }
}
