import { BoundedMap } from "@lx/core";

/**
 * 桌面端沿用 LRU 语义：读命中刷新条目顺序。
 * 通用实现见 @lx/core 的 BoundedMap；移动端模块缓存使用默认的插入序淘汰。
 */
export function createBoundedMap<K, V>(maxEntries: number): BoundedMap<K, V> {
  return new BoundedMap<K, V>(maxEntries, { refreshOnGet: true });
}
