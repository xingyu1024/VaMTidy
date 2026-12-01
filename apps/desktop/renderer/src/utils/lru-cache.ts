/**
 * 定长 LRU 缓存 —— 专治「缩略图只增不减」。
 *
 * 背景（性能计划 P3）：`VarFilePage` 的 `thumbs` 是个裸 `Map`，只 `set`
 * 从不 `delete`，切库时也不清。base64 data URI 比原始字节大约 33%，
 * 一个 200 KB 的缩略图在 JS 字符串里 ≈ 270 KB；翻 50 页（1000 个包）就是
 * 约 270 MB 常驻内存。
 *
 * 这里用 `Map` 的插入顺序当 LRU 链（`delete` + `set` 即「提升到最近使用」），
 * 超过 `capacity` 就淘汰最旧的那条，并在淘汰时回调，便于释放 `objectURL`。
 */
export class LruCache<K, V> {
  private readonly store = new Map<K, V>()

  constructor(
    private readonly capacity: number,
    /** 条目被淘汰或清空时调用（如 `URL.revokeObjectURL`）。 */
    private readonly onEvict?: (key: K, value: V) => void
  ) {
    if (!Number.isFinite(capacity) || capacity < 1) {
      throw new RangeError(`LRU 容量必须是正整数，收到 ${capacity}`)
    }
  }

  get size(): number {
    return this.store.size
  }

  has(key: K): boolean {
    return this.store.has(key)
  }

  /** 命中会把它提升为「最近使用」。 */
  get(key: K): V | undefined {
    if (!this.store.has(key)) return undefined
    const value = this.store.get(key) as V
    this.store.delete(key)
    this.store.set(key, value)
    return value
  }

  set(key: K, value: V): void {
    if (this.store.has(key)) this.store.delete(key)
    this.store.set(key, value)
    while (this.store.size > this.capacity) {
      const oldest = this.store.keys().next().value
      if (oldest === undefined) break
      const evicted = this.store.get(oldest) as V
      this.store.delete(oldest)
      this.onEvict?.(oldest, evicted)
    }
  }

  delete(key: K): boolean {
    return this.store.delete(key)
  }

  clear(): void {
    if (this.onEvict) for (const [key, value] of this.store) this.onEvict(key, value)
    this.store.clear()
  }

  keys(): K[] {
    return [...this.store.keys()]
  }
}
