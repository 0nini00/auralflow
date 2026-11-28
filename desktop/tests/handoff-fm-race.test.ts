import { expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';
import type { PlayerStore } from '../src/stores/player/types';
const deps = vi.hoisted(() => ({ next: vi.fn(), store: null as any }));
vi.mock('@lx/tauri-bridge', () => ({ debugLog: vi.fn() }));
vi.mock('@/services/playerEngine', () => ({ playerEngine: { stop: vi.fn() } }));
vi.mock('@/services/playback/prefetchService', () => ({ prefetchTracks: vi.fn(async () => {}) }));
vi.mock('@/stores/discoveryStore', () => ({ useDiscoveryStore: { getState: () => ({ fmNext: deps.next }) } }));
vi.mock('../src/stores/player/playbackPipeline', () => ({ playAndDidFail: async (get: any, song: any) => { await get().play(song); return false; } }));
vi.mock('@/stores/playerStore', () => ({ usePlayerStore: { getState: () => deps.store.getState(), setState: (patch: any) => deps.store.setState(patch) } }));
import { createQueueActions } from '../src/stores/player/queueActions';
import { createQueueNavigation } from '../src/stores/player/queueNavigation';
import { restorePlaybackHandoff } from '../src/services/playbackHandoff';
it('FM拉取晚到不能覆盖接续队列或重新开播', async () => {
  let resolve!: (song: any) => void;
  deps.next.mockReturnValue(new Promise(yes => { resolve = yes; }));
  const play = vi.fn(async (current: any) => deps.store.setState({ current, status: 'playing' }));
  deps.store = createStore<PlayerStore>((set, get) => ({
    queue: [], current: null, currentIndex: -1, fmMode: true, fmHistory: [], playHistory: [], pinnedNextSong: null,
    repeatMode: 'all', isShuffle: false, playbackRate: 1, play, ...createQueueActions(set, get), ...createQueueNavigation(set, get),
  } as PlayerStore));
  const pending = deps.store.getState().next();
  const remote = { id: 'remote', source: 'wy' as const, name: 'Remote', singer: 'S', albumName: '' };
  restorePlaybackHandoff({ version: 1, device: 'Android', savedAt: Date.now(), queue: [remote], currentIndex: 0, position: 42 });
  resolve({ ...remote, id: 'late-fm' });
  await pending;
  expect(play).not.toHaveBeenCalled();
  expect(deps.store.getState()).toMatchObject({ current: remote, queue: [remote], status: 'idle', progress: 42, fmMode: false });
});
