import { describe, expect, it, vi } from 'vitest';
import * as core from './index';

describe('队列编辑凭据', () => {
  it('撤销只能作用于删除后的原队列一次，换队列后拒绝写入', () => {
    const original = ['A', 'C'];
    let queue = original;
    const restore = vi.fn(() => { queue = ['A', 'B', 'C']; });
    const undo = core.createQueueUndo(original, () => queue, restore);
    expect(undo()).toBe(true);
    expect(undo()).toBe(false);
    expect(restore).toHaveBeenCalledTimes(1);
    const stale = core.createQueueUndo(queue, () => queue, restore);
    queue = ['X', 'Y'];
    expect(stale()).toBe(false);
    expect(queue).toEqual(['X', 'Y']);
    expect(restore).toHaveBeenCalledTimes(1);
  });

  it('同内容的新数组也使旧撤销失效', () => {
    const original = ['A', 'C'];
    const restore = vi.fn();
    expect(core.createQueueUndo(original, () => [...original], restore)()).toBe(false);
    expect(restore).not.toHaveBeenCalled();
  });

  it('移动重复曲目的特定槽位，同步映射当前曲和历史', () => {
    const song = { id: 'duplicate' };
    const input = [song, { id: 'B' }, song, { id: 'D' }];
    const result = core.moveQueueSlot(input, 2, 0);
    expect(result.items).toEqual([song, song, input[1], input[3]]);
    expect([0, 2, 1, 2].map(result.remap)).toEqual([1, 0, 2, 0]);
    expect(result.remap(-1)).toBe(-1);
    expect(input[1].id).toBe('B');
    expect(() => core.moveQueueSlot(input, 0, 8)).toThrow();
  });
});
