/**
 * 「跨源降级后队列仍指向原曲」缺陷的行为测试：
 * wy 解析失败自动切 QQ 同名曲后，queue[currentIndex] 必须同步替换为降级后的曲目。
 */
import { beforeEach, expect, it, vi } from 'vitest';
import type { MusicInfo } from '@lx/core';

const fixture = vi.hoisted(() => ({
  state: { featureEnabled: true, featureReady: true, sources: [] },
  persistence: { ready: Promise.resolve() },
  setVolume: vi.fn(), subscribe: vi.fn(), play: vi.fn(), pause: vi.fn(), stop: vi.fn(), resume: vi.fn(),
  getEngineState: vi.fn(), cancelPendingPlay: vi.fn(), resolve: vi.fn(), cached: vi.fn(), history: vi.fn(),
  cacheMedia: vi.fn(), invalidatePersistent: vi.fn(), invalidatePrefetched: vi.fn(), preview: vi.fn(), rejectPlayback: vi.fn(),
  findTxVariants: vi.fn(),
}));
vi.mock('@/stores/libraryStore', () => ({ useLibraryStore: { getState: () => ({ localSongs: [] }), subscribe: vi.fn() } }));
vi.mock('../src/stores/customSourceStore', async () => {
  const { createCustomSourceAccess } = await import('../src/services/customSourceAccess');
  return {
    useCustomSourceStore: { getState: () => fixture.state },
    customSourcePersistence: fixture.persistence,
    customSourceAccess: createCustomSourceAccess(() => fixture.state.featureReady && fixture.state.featureEnabled),
  };
});
vi.mock('../src/services/playerEngine', () => ({ playerEngine: {
  play: fixture.play, pause: fixture.pause, stop: fixture.stop, resume: fixture.resume, getState: fixture.getEngineState, cancelPendingPlay: fixture.cancelPendingPlay,
  setVolume: fixture.setVolume, subscribe: fixture.subscribe, onEnded: vi.fn(), onPreviewDetected: fixture.preview, rejectCurrentPlayback: fixture.rejectPlayback,
} }));
vi.mock('../src/services/playback/playbackResolver', () => ({ resolvePlaybackUrl: fixture.resolve }));
vi.mock('../src/services/playback/prefetchService', () => ({ consumePrefetchedTrack: vi.fn(async () => undefined), getPrefetchedTrack: fixture.cached, prefetchNearbyTracks: vi.fn(async () => {}), prefetchTracks: vi.fn(async () => {}), invalidatePrefetchedTrack: fixture.invalidatePrefetched }));
vi.mock('../src/services/persistentCache', () => ({ invalidateCachedPlaybackUrl: fixture.invalidatePersistent, isLocalCachedPlaybackUrl: () => false }));
vi.mock('../src/services/mediaCache', () => ({ removeCachedAudioForMusic: vi.fn(async () => {}), cacheResolvedPlaybackMedia: fixture.cacheMedia }));
vi.mock('../src/services/playback/crossSourceFallbackService', () => ({ findTxVariants: fixture.findTxVariants, describeCrossSourceFailure: () => '无候选' }));
vi.mock('../src/stores/historyStore', () => ({ useHistoryStore: { getState: () => ({ add: fixture.history }) } }));
vi.mock('../src/stores/sleepTimerStore', () => ({ useSleepTimerStore: { getState: () => ({ mode: 'off', remainingSec: 0 }) } }));
vi.mock('../src/stores/discoveryStore', () => ({ useDiscoveryStore: { getState: () => ({ fmQueue: [], fmIndex: 0 }) } }));
vi.mock('@lx/tauri-bridge', () => ({ libraryLoad: vi.fn().mockResolvedValue(null), librarySave: vi.fn().mockResolvedValue(undefined), debugLog: vi.fn(), patchSettings: vi.fn() }));

const wySong: MusicInfo = { id: 'wy-1', source: 'wy', name: '同名曲', singer: '歌手' };
const txSong: MusicInfo = { id: 'tx-1', source: 'tx', name: '同名曲', singer: '歌手' };

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  fixture.state.featureEnabled = true;
  fixture.state.featureReady = true;
  fixture.persistence.ready = Promise.resolve();
  fixture.getEngineState.mockReturnValue({ currentMusic: null });
  fixture.cacheMedia.mockImplementation(async (_m: unknown, resolved: { url: string }) => resolved);
  fixture.invalidatePersistent.mockResolvedValue(undefined);
});

async function load() {
  const { usePlayerStore } = await import('../src/stores/playerStore');
  return { usePlayerStore };
}

it('wy 解析失败自动切 QQ 后，队列当前项替换为 QQ 曲且长度与下标不变', async () => {
  const { usePlayerStore } = await load();
  const other: MusicInfo = { id: 'wy-0', source: 'wy', name: '前一首', singer: '歌手' };
  usePlayerStore.setState({ queue: [other, wySong], currentIndex: 1 });

  // wy 解析失败
  fixture.resolve.mockImplementation(async (music: MusicInfo) => {
    if (music.source === 'tx') return { music: txSong, backend: 'builtinTencent', url: 'https://audio/tx', quality: '128k', trace: [], resolverName: 'builtinTencent' };
    throw new Error('wy 解析失败');
  });
  fixture.findTxVariants.mockResolvedValue([txSong]);

  await usePlayerStore.getState().play(wySong);

  const state = usePlayerStore.getState();
  expect(state.current?.source).toBe('tx');
  expect(state.current?.id).toBe('tx-1');
  expect(state.queue).toHaveLength(2);
  expect(state.currentIndex).toBe(1);
  expect(state.queue[1]?.source).toBe('tx');
  expect(state.queue[1]?.id).toBe('tx-1');
  expect(state.queue[0]?.id).toBe('wy-0');
});
