import { beforeEach, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';
import type { PlayerStore } from '../src/stores/player/types';
const deps = vi.hoisted(() => ({ play: vi.fn(), store: null as any }));
vi.mock('@lx/tauri-bridge', () => ({ debugLog: vi.fn() }));
vi.mock('@/services/playerEngine', () => ({ playerEngine: { stop: vi.fn(), pauseAtEnd: vi.fn() } }));
vi.mock('@/services/playback/prefetchService', () => ({ prefetchTracks: vi.fn(async () => {}) }));
vi.mock('@/stores/discoveryStore', () => ({ useDiscoveryStore: { getState: () => ({}) } }));
vi.mock('../src/stores/player/playbackPipeline', () => ({ playAndDidFail: deps.play }));
vi.mock('@/stores/playerStore', () => ({ usePlayerStore: { getState: () => deps.store.getState(), setState: (patch: any) => deps.store.setState(patch) } }));
import { createQueueActions } from '../src/stores/player/queueActions';
import { createQueueNavigation } from '../src/stores/player/queueNavigation';
import { invalidatePlayRequest, requestSwitchStep, getSwitchStepGeneration, finishQueuedSwitchStep } from '../src/stores/player/playRequestState';
import { restorePlaybackHandoff } from '../src/services/playbackHandoff';
const song = (id: string) => ({ id, source: 'wy' as const, name: id, singer: 'S', albumName: '' });
beforeEach(() => {
  invalidatePlayRequest(); vi.clearAllMocks();
  deps.store = createStore<PlayerStore>((set, get) => ({ queue: [song('A'), song('B'), song('C')], current: song('B'),
    currentIndex: 1, fmMode: false, fmHistory: [], playHistory: [], pinnedNextSong: null,
    repeatMode: 'all', isShuffle: false, playbackRate: 1, play: vi.fn(),
    ...createQueueActions(set, get), ...createQueueNavigation(set, get),
  } as PlayerStore));
});
it.each(['next', 'prev', 'playByIndex'] as const)('%s 的旧失败不能回滚接续的索引', async action => {
  let fail!: (value: boolean) => void;
  deps.play.mockReturnValueOnce(new Promise(resolve => { fail = resolve; }));
  const pending = action === 'playByIndex' ? deps.store.getState().playByIndex(2) : deps.store.getState()[action]();
  fail(true);
  restorePlaybackHandoff({ version: 1, device: 'Android', savedAt: Date.now(), queue: [song('remote')], currentIndex: 0, position: 42 });
  await pending;
  expect(deps.store.getState()).toMatchObject({ currentIndex: 0, progress: 42, status: 'idle' });
});
it('编辑队列后完成旧导航会释放自身锁，不阻塞以后切歌', async () => {
  let finish!: (value: boolean) => void;
  deps.play.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const pending = deps.store.getState().next();
  deps.store.getState().addToQueue(song('D'));
  finish(false); await pending;
  expect(requestSwitchStep('next')).toBe(true);
});
it('旧切歌完成不会消费清空后新登记的补跳', () => {
  requestSwitchStep('next'); const old = getSwitchStepGeneration();
  invalidatePlayRequest(); requestSwitchStep('next'); const current = getSwitchStepGeneration();
  requestSwitchStep('prev');
  expect(finishQueuedSwitchStep(old)).toEqual({ shouldStep: false });
  expect(finishQueuedSwitchStep(current)).toMatchObject({ shouldStep: true, direction: 'prev' });
});
