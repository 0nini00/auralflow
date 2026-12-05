/**
 * 有界 Map：超过 maxEntries 时按插入序淘汰最旧条目。
 *
 * refreshOnGet=true 时读命中会移到末尾（LRU）；默认 false，只封顶、不调整顺序
 * （会话级模块缓存用这种更便宜的语义）。
 */
export interface BoundedMapOptions {
  refreshOnGet?: boolean;
}

export class BoundedMap<K, V> {
  private readonly entries = new Map<K, V>();

  constructor(
    private readonly maxEntries: number,
    private readonly options: BoundedMapOptions = {},
  ) {}

  get(key: K): V | undefined {
    const value = this.entries.get(key);
    if (this.options.refreshOnGet && this.entries.delete(key)) {
      this.entries.set(key, value as V);
    }
    return value;
  }

  has(key: K): boolean {
    return this.entries.has(key);
  }

  set(key: K, value: V): void {
    this.entries.delete(key);
    this.entries.set(key, value);
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  delete(key: K): boolean {
    return this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }

  get size(): number {
    return this.entries.size;
  }
}
