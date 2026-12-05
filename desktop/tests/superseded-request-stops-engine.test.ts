/**
 * 「被取代的播放请求不打断引擎」缺陷的行为测试：
 * 旧请求在 playThroughEngine 的 await 期间被新请求取代时，引擎里尚未出声的旧播放链
 * 必须由**新请求**在接管时作废（cancelPendingPlay），旧请求自己不得再停引擎——
 * 后者分不清「被新请求取代」和「被用户暂停」，暂停时会把 paused 变成 idle。
 * 引擎 stop 推来的 idle 也不得覆盖新请求刚写入的 loading。
 */
import { beforeEach, expect, it, vi } from 'vitest';
import type { MusicInfo } from '@lx/core';

const fixture = vi.hoisted(() => ({
  state: { featureEnabled: true, featureReady: true, sources: [] },
  persistence: { ready: Promise.resolve() },
  setVolume: vi.fn(), subscribe: vi.fn(), play: vi.fn(), pause: vi.fn(), stop: vi.fn(), resume: vi.fn(),
  getEngineState: vi.fn(), cancelPendingPlay: vi.fn(), resolve: vi.fn(), cached: vi.fn(), history: vi.fn(),
  cacheMedia: vi.fn(), invalidatePersistent: vi.fn(), invalidatePrefetched: vi.fn(), preview: vi.fn(), rejectPlayback: vi.fn(),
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
vi.mock('../src/services/playback/crossSourceFallbackService', () => ({ findTxVariants: vi.fn(async () => []), describeCrossSourceFailure: () => '无候选' }));
vi.mock('../src/stores/historyStore', () => ({ useHistoryStore: { getState: () => ({ add: fixture.history }) } }));
vi.mock('../src/stores/sleepTimerStore', () => ({ useSleepTimerStore: { getState: () => ({ mode: 'off', remainingSec: 0 }) } }));
vi.mock('../src/stores/discoveryStore', () => ({ useDiscoveryStore: { getState: () => ({ fmQueue: [], fmIndex: 0 }) } }));
vi.mock('@lx/tauri-bridge', () => ({ libraryLoad: vi.fn().mockResolvedValue(null), librarySave: vi.fn().mockResolvedValue(undefined), debugLog: vi.fn(), patchSettings: vi.fn() }));

const songA: MusicInfo = { id: 'a', source: 'wy', name: '歌A', singer: '歌手' };
const songB: MusicInfo = { id: 'b', source: 'wy', name: '歌B', singer: '歌手' };

function resolved(music: MusicInfo, url: string) {
  return { music, backend: 'builtinNetease', url, quality: '128k', trace: [], resolverName: 'builtinNetease' };
}

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  fixture.state.featureEnabled = true;
  fixture.state.featureReady = true;
  fixture.persistence.ready = Promise.resolve();
  fixture.getEngineState.mockReturnValue({ currentMusic: null });
  fixture.invalidatePersistent.mockResolvedValue(undefined);
});

async function load() {
  const { usePlayerStore } = await import('../src/stores/playerStore');
  return { usePlayerStore };
}

it('旧请求被新请求取代时由新请求作废引擎的旧播放链，旧请求不再 stop 引擎', async () => {
  const { usePlayerStore } = await load();
  let releaseFirst!: () => void;
  const firstPlayGate = new Promise<void>((done) => { releaseFirst = done; });
  fixture.resolve.mockImplementation(async (music: MusicInfo) => {
    if (music.id === songA.id) {
      // 歌A解析成功，但 playerEngine.play 挂在装载阶段（旧请求 await 中）
      fixture.play.mockImplementationOnce(() => firstPlayGate);
      return resolved(songA, 'https://audio/a');
    }
    return resolved(songB, 'https://audio/b');
  });

  void usePlayerStore.getState().play(songA);
  // 等旧请求走到引擎装载阶段（playerEngine.play 已被调用且挂起）
  await vi.waitFor(() => expect(fixture.play).toHaveBeenCalledTimes(1));
  expect(usePlayerStore.getState().status).toBe('loading');
  expect(usePlayerStore.getState().current?.id).toBe('a');

  // 新请求取代旧请求
  void usePlayerStore.getState().play(songB);
  expect(usePlayerStore.getState().status).toBe('loading');
  expect(usePlayerStore.getState().current?.id).toBe('b');

  // 新请求接管引擎时作废旧播放链；旧请求被取代后不得再 stop 引擎
  expect(fixture.cancelPendingPlay).toHaveBeenCalledTimes(2);
  await vi.waitFor(() => expect(fixture.play.mock.calls.at(-1)?.[1]).toBe('https://audio/b'));
  expect(fixture.stop).not.toHaveBeenCalled();

  // 引擎 stop 推来的 idle 推送不得覆盖新请求的 loading（目标键仍指向新歌）
  const emit = fixture.subscribe.mock.calls[0][0];
  emit({ currentMusic: null, currentUrl: null, status: 'idle', currentTime: 0, currentTimeSampledAt: Date.now(), duration: 0, volume: .8, playbackRate: 1, error: null });
  expect(usePlayerStore.getState().status).toBe('loading');

  releaseFirst();
});
