import { beforeEach, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';
import { createQueueActions } from '../src/stores/player/queueActions';
import type { PlayerStore } from '../src/stores/player/types';

vi.mock('@/services/playback/prefetchService', () => ({ prefetchTracks: vi.fn(async () => {}) }));
vi.mock('@/services/playerEngine', () => ({ playerEngine: { stop: vi.fn() } }));
vi.mock('../src/stores/player/playRequestState', () => ({ invalidatePlayRequest: vi.fn() }));
const deps = vi.hoisted(() => ({ state: {} as PlayerStore, toast: vi.fn() }));
vi.mock('@/stores/playerStore', () => ({ usePlayerStore: { getState: () => deps.state } }));
vi.mock('@/components/ui/Toast', () => ({ showToast: deps.toast }));
import { removeQueueItem } from '../src/services/queueEditing';

const song = (id: string) => ({ id, source: 'wy' as const, name: id, singer: 'Test' });
beforeEach(() => {
  vi.clearAllMocks();
  const store = createStore<PlayerStore>((set, get) => ({ queue: [song('A'), song('B'), song('A')],
    currentIndex: 2, playHistory: [0, 2], progress: 31, status: 'playing',
    play: vi.fn(async () => {}), ...createQueueActions(set, get) } as PlayerStore));
  deps.state = store.getState();
  store.subscribe(state => { deps.state = state; });
});

it('换队列后旧撤销不会插入歌曲，并提示队列已变化', () => {
  removeQueueItem(1);
  const undo = deps.toast.mock.calls[0][1].onAction;
  deps.state.playQueue([song('X'), song('Y')], 0);
  undo();
  expect(deps.state.queue.map(song => song.id)).toEqual(['X', 'Y']);
  expect(deps.toast).toHaveBeenLastCalledWith(expect.stringContaining('队列已变化'), { kind: 'info' });
});

it('未改队列可撤销且不重播当前曲', () => {
  removeQueueItem(1);
  deps.toast.mock.calls[0][1].onAction();
  expect(deps.state.queue.map(song => song.id)).toEqual(['A', 'B', 'A']);
  expect(deps.state.currentIndex).toBe(2);
  expect(deps.state.play).not.toHaveBeenCalled();
});

it('重排保留重复曲目位置与随机历史，拒绝旧拖拽', () => {
  const queue = deps.state.queue;
  expect(deps.state.reorderQueue(queue, 2, 0)).toBe(true);
  expect(deps.state.currentIndex).toBe(0);
  expect(deps.state.playHistory).toEqual([1, 0]);
  expect(deps.state.progress).toBe(31);
  expect(deps.state.play).not.toHaveBeenCalled();
  expect(deps.state.reorderQueue(queue, 1, 0)).toBe(false);
});
