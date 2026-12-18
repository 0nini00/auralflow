import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MusicInfo } from '@lx/core';

const fixture = vi.hoisted(() => ({
  settings: { playbackFailedAutoNext: false } as Record<string, unknown>,
  customState: { featureEnabled: false, featureReady: true, sources: [] },
  persistence: { ready: Promise.resolve() },
  setVolume: vi.fn(),
  subscribe: vi.fn(),
  play: vi.fn(),
  pause: vi.fn(),
  pauseAtEnd: vi.fn(),
  stop: vi.fn(),
  resume: vi.fn(),
  getEngineState: vi.fn(),
  cancelPendingPlay: vi.fn(),
  resolve: vi.fn(),
  history: vi.fn(),
}));

vi.mock('@/stores/libraryStore', () => ({ useLibraryStore: { getState: () => ({ localSongs: [] }), subscribe: vi.fn() } }));
vi.mock('@/stores/settingsStore', () => ({ useSettingsStore: { getState: () => ({ settings: fixture.settings }) } }));
vi.mock('../src/stores/customSourceStore', async () => {
  const { createCustomSourceAccess } = await import('../src/services/customSourceAccess');
  return {
    useCustomSourceStore: { getState: () => fixture.customState },
    customSourcePersistence: fixture.persistence,
    customSourceAccess: createCustomSourceAccess(() => false),
  };
});
vi.mock('../src/services/playerEngine', () => ({
  playerEngine: {
    play: fixture.play,
    pause: fixture.pause,
    pauseAtEnd: fixture.pauseAtEnd,
    stop: fixture.stop,
    resume: fixture.resume,
    getState: fixture.getEngineState,
    cancelPendingPlay: fixture.cancelPendingPlay,
    setVolume: fixture.setVolume,
    subscribe: fixture.subscribe,
    onEnded: vi.fn(),
    onPreviewDetected: vi.fn(),
    rejectCurrentPlayback: vi.fn(),
  },
}));
vi.mock('../src/services/playback/playbackResolver', () => ({ resolvePlaybackUrl: fixture.resolve }));
vi.mock('../src/services/playback/prefetchService', () => ({
  consumePrefetchedTrack: vi.fn(async () => undefined),
  getPrefetchedTrack: vi.fn(() => undefined),
  prefetchNearbyTracks: vi.fn(async () => {}),
  prefetchTracks: vi.fn(async () => {}),
  invalidatePrefetchedTrack: vi.fn(),
}));
vi.mock('../src/services/persistentCache', () => ({
  invalidateCachedPlaybackUrl: vi.fn(async () => {}),
  isLocalCachedPlaybackUrl: () => false,
}));
vi.mock('../src/services/mediaCache', () => ({
  removeCachedAudioForMusic: vi.fn(async () => {}),
  cacheResolvedPlaybackMedia: vi.fn(async (_m: unknown, r: unknown) => r),
}));
vi.mock('../src/services/playback/crossSourceFallbackService', () => ({
  findTxVariants: vi.fn(async () => []),
  describeCrossSourceFailure: () => '无候选',
}));
vi.mock('../src/stores/historyStore', () => ({ useHistoryStore: { getState: () => ({ add: fixture.history }) } }));
vi.mock('../src/stores/sleepTimerStore', () => ({ useSleepTimerStore: { getState: () => ({ mode: 'off' }) } }));
vi.mock('../src/stores/discoveryStore', () => ({ useDiscoveryStore: { getState: () => ({ fmQueue: [], fmIndex: 0 }) } }));
vi.mock('@lx/tauri-bridge', () => ({
  libraryLoad: vi.fn().mockResolvedValue(null),
  librarySave: vi.fn().mockResolvedValue(undefined),
  debugLog: vi.fn(),
  patchSettings: vi.fn(),
}));

const track = (id: string): MusicInfo => ({ id, source: 'tx', name: `Song ${id}`, singer: 'Singer' } as MusicInfo);

async function loadStore() {
  const { usePlayerStore } = await import('../src/stores/playerStore');
  return usePlayerStore;
}

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  fixture.settings = { playbackFailedAutoNext: false };
  fixture.play.mockResolvedValue(undefined);
  fixture.getEngineState.mockReturnValue({ currentMusic: null });
});

describe('桌面端失败自动跳歌与队列一致性', () => {
  it('开启 playbackFailedAutoNext 时，初始解析失败自动跳到下一首可播歌曲', async () => {
    vi.useFakeTimers();
    try {
      fixture.settings = { playbackFailedAutoNext: true };
      const q = [track('1'), track('2'), track('3')];
      fixture.resolve.mockImplementation(async (song: MusicInfo) => {
        if (song.id === '1') throw new Error('地址失效');
        return { music: song, url: `https://audio/${song.id}`, quality: '128k', backend: 'builtinNetease', resolverName: 'builtinNetease', trace: [] };
      });
      const store = await loadStore();
      await store.getState().playQueue(q, 0);
      expect(store.getState().status).toBe('error');

      await vi.advanceTimersByTimeAsync(300);
      expect(store.getState().current?.id).toBe('2');
      expect(store.getState().currentIndex).toBe(1);
      expect(store.getState().error).toBeNull();
      expect(fixture.play).toHaveBeenCalledWith(q[1], 'https://audio/2', expect.any(Function), undefined);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('全部歌曲连续失败时触发熔断（最多自动跳 3 次），不会无限循环', async () => {
    vi.useFakeTimers();
    try {
      fixture.settings = { playbackFailedAutoNext: true };
      const q = [track('1'), track('2'), track('3'), track('4'), track('5')];
      fixture.resolve.mockRejectedValue(new Error('offline'));
      const store = await loadStore();
      await store.getState().playQueue(q, 0);

      for (let step = 0; step < 6; step++) {
        await vi.advanceTimersByTimeAsync(300);
      }

      // 初始 1 首 + 最多自动跳 3 次 = 最多解析 4 首，随后熔断停止
      expect(fixture.resolve).toHaveBeenCalledTimes(4);
      expect(store.getState().status).toBe('error');
      expect(store.getState().current?.id).toBe('4');
      expect(store.getState().currentIndex).toBe(3);
      expect(store.getState().error).toContain('已停止自动切歌');
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('关闭自动跳歌时，next() 失败后 current 与 currentIndex 保持一致，再按 next() 可前进到下一首', async () => {
    fixture.settings = { playbackFailedAutoNext: false };
    const q = [track('1'), track('2'), track('3')];
    fixture.resolve.mockImplementation(async (song: MusicInfo) => {
      if (song.id === '2') throw new Error('歌曲 2 不可播');
      return { music: song, url: `https://audio/${song.id}`, quality: '128k', backend: 'builtinNetease', resolverName: 'builtinNetease', trace: [] };
    });
    const store = await loadStore();
    await store.getState().playQueue(q, 0);
    await store.getState().next();

    // B 失败后，current 与 currentIndex 都停在 B（index 1），不再分裂成 current=B / index=0
    expect(store.getState().status).toBe('error');
    expect(store.getState().current?.id).toBe('2');
    expect(store.getState().currentIndex).toBe(1);

    // 再按一次 next() 顺利前进到 C（index 2），不会原地反复重试 B
    await store.getState().next();
    expect(store.getState().current?.id).toBe('3');
    expect(store.getState().currentIndex).toBe(2);
    expect(store.getState().error).toBeNull();
  });

  it('短命流（起播不足 5 秒即运行期断流报错）不会归零跳歌计数，连续 3 次自动跳后仍触发熔断', async () => {
    vi.useFakeTimers();
    try {
      fixture.settings = { playbackFailedAutoNext: true };
      const q = [track('1'), track('2'), track('3'), track('4'), track('5')];
      let engineListener: ((state: Record<string, unknown>) => void) | null = null;
      fixture.subscribe.mockImplementation((cb: (state: Record<string, unknown>) => void) => {
        engineListener = cb;
        return () => {};
      });
      fixture.resolve.mockImplementation(async (song: MusicInfo) => ({
        music: song,
        url: `https://audio/${song.id}`,
        quality: '128k',
        backend: 'builtinNetease',
        resolverName: 'builtinNetease',
        trace: [],
      }));
      fixture.play.mockImplementation(async (song: MusicInfo, url: string) => {
        // 模拟短命坏流：刚发出 playing(0.2s) 随后立刻运行期报错，未达 5s 健康播放门槛
        engineListener?.({
          status: 'playing',
          currentMusic: song,
          currentUrl: url,
          currentTime: 0.2,
          currentTimeSampledAt: Date.now(),
          currentTimeSampledAtMonotonic: performance.now(),
          duration: 180,
          volume: 0.7,
          playbackRate: 1,
          error: null,
        });
      });

      const store = await loadStore();
      await store.getState().playQueue(q, 0);

      for (let step = 0; step < 6; step++) {
        const current = store.getState().current;
        if (!current || store.getState().status !== 'playing') break;
        engineListener?.({
          status: 'error',
          currentMusic: current,
          currentUrl: `https://audio/${current.id}`,
          currentTime: 0.5,
          currentTimeSampledAt: Date.now(),
          currentTimeSampledAtMonotonic: performance.now(),
          duration: 180,
          volume: 0.7,
          playbackRate: 1,
          error: '流中断',
        });
        await vi.advanceTimersByTimeAsync(300);
      }

      // 初始第 1 首 + 自动跳 3 次 = 共播放 4 首后熔断，绝不无限循环跳到第 5 首
      expect(fixture.play).toHaveBeenCalledTimes(4);
      expect(store.getState().status).toBe('error');
      expect(store.getState().current?.id).toBe('4');
      expect(store.getState().error).toContain('已停止自动切歌');
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });
});
