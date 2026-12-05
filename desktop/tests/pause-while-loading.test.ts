/**
 * 「loading 期间按暂停」缺陷的行为测试：
 * 1. pause 后引擎推来的 loading 状态不得把 store.status 拉回 loading；
 * 2. duration 等字段仍要同步；
 * 3. pause 后 togglePlay 走廉价 resume（不重新解析）。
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

const music: MusicInfo = { id: '1', source: 'wy', name: '歌曲', singer: '歌手' };

function engineState(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    currentMusic: music, currentUrl: 'https://audio/x', status: 'loading', currentTime: 0,
    currentTimeSampledAt: Date.now(), currentTimeSampledAtMonotonic: performance.now(),
    duration: 200, volume: .8, playbackRate: 1, error: null, ...overrides,
  };
}

/** 让 play 停在引擎装载阶段：playerEngine.play 永不 resolve，解析立即给出地址。 */
function holdEngineAtLoad() {
  fixture.resolve.mockResolvedValue({ music, backend: 'builtinNetease', url: 'https://audio/x', quality: '128k', trace: [], resolverName: 'builtinNetease' });
  fixture.play.mockReturnValue(new Promise(() => undefined));
}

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

it('loading 时 pause 后收到引擎 loading 推送，store.status 仍是 paused，duration 正常同步', async () => {
  holdEngineAtLoad();
  const { usePlayerStore } = await load();
  void usePlayerStore.getState().play(music);
  // 等请求真正走到引擎装载阶段（playerEngine.play 已被调用且挂起）
  await vi.waitFor(() => expect(fixture.play).toHaveBeenCalledOnce());
  expect(usePlayerStore.getState().status).toBe('loading');
  usePlayerStore.getState().pause();
  expect(usePlayerStore.getState().status).toBe('paused');

  // 引擎 loadedmetadata 后推 loading 状态：不得把 status 拉回 loading
  const emit = fixture.subscribe.mock.calls[0][0];
  emit(engineState({ status: 'loading', duration: 200 }));
  expect(usePlayerStore.getState().status).toBe('paused');
  expect(usePlayerStore.getState().duration).toBe(200);
});

it('loading 时 pause 后 togglePlay 走廉价 resume，不重新解析', async () => {
  holdEngineAtLoad();
  const { usePlayerStore } = await load();
  void usePlayerStore.getState().play(music);
  await vi.waitFor(() => expect(fixture.play).toHaveBeenCalledOnce());
  usePlayerStore.getState().pause();
  fixture.resolve.mockClear();

  // 引擎已装载同一首歌：resume 应直接 engine.resume
  fixture.getEngineState.mockReturnValue({ currentMusic: music });
  usePlayerStore.getState().togglePlay();
  expect(fixture.resume).toHaveBeenCalledOnce();
  expect(fixture.resolve).not.toHaveBeenCalled();
  expect(fixture.play).toHaveBeenCalledTimes(1);
});

it('loading 时 pause 不得让在途请求停掉引擎：store 保持 paused，引擎不被 stop', async () => {
  holdEngineAtLoad();
  const { usePlayerStore } = await load();
  void usePlayerStore.getState().play(music);
  await vi.waitFor(() => expect(fixture.play).toHaveBeenCalledOnce());
  usePlayerStore.getState().pause();

  // 在途请求的 catch 是异步收尾：等它跑完再断言
  await vi.waitFor(() => expect(usePlayerStore.getState().status).toBe('paused'));
  expect(fixture.stop).not.toHaveBeenCalled();
  expect(fixture.pause).toHaveBeenCalledOnce();

  // 真实引擎此时只会推 loading（loadedmetadata 的 duration），不得把 paused 拉回 loading
  const emit = fixture.subscribe.mock.calls[0][0];
  emit(engineState({ status: 'loading', duration: 200 }));
  expect(usePlayerStore.getState().status).toBe('paused');
});
