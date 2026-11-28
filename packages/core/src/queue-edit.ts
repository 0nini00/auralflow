/** 队列数组引用标识一次编辑后的版本；换队列或再编辑后不能恢复旧槽位。 */
export function createQueueUndo<T>(expected: readonly T[], read: () => readonly T[], restore: () => void): () => boolean {
  let consumed = false;
  return () => {
    if (consumed || read() !== expected) return false;
    consumed = true;
    restore();
    return true;
  };
}

export function moveQueueSlot<T>(queue: readonly T[], from: number, to: number): { items: T[]; remap: (index: number) => number } {
  if (![from, to].every(index => Number.isInteger(index) && index >= 0 && index < queue.length)) {
    throw new Error('队列移动位置无效');
  }
  const items = [...queue];
  const [item] = items.splice(from, 1);
  items.splice(to, 0, item);
  const remap = (index: number) => {
    if (index === from) return to;
    if (from < to && index > from && index <= to) return index - 1;
    if (from > to && index >= to && index < from) return index + 1;
    return index;
  };
  return { items, remap };
}
