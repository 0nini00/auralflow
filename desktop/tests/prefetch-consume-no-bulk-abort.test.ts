/**
 * 「预取消费路径 abort 全部空闲预取」缺陷的行为测试：
 * 播放未命中预取缓存的歌时，consumePrefetchedTrack 不得批量把其它 producer
 * 的 background 降级并 abort 空闲者——background 窗口只由 replaceBackgroundWindow 维护。
 */
import { beforeEach, expect, it, vi } from 'vitest';
import type { MusicInfo } from '@lx/core';

const fixture = vi.hoisted(() => ({
  resolve: vi.fn(),
  lyrics: vi.fn(),
  preloadUrl: vi.fn(),
  preloadCover: vi.fn(),
  pin: { getPinnedVariantKey: () => null },
}));
vi.mock('@lx/tauri-bridge', () => ({ debugLog: vi.fn(), patchSettings: vi.fn(), libraryLoad: vi.fn(async () => null), librarySave: vi.fn(async () => {}) }));
vi.mock('@/services/lyricsService', () => ({ getLyrics: fixture.lyrics }));
vi.mock('@/services/playerEngine', () => ({ playerEngine: { preload: fixture.preloadUrl, subscribe: vi.fn(), onEnded: vi.fn(), onPreviewDetected: vi.fn(), getState: () => ({ currentMusic: null }), preloadUrl: undefined } }));
vi.mock('@/services/customSourceGate', async () => {
  const actual = await vi.importActual<typeof import('../src/services/customSourceGate')>('../src/services/customSourceGate');
  return { ...actual, snapshotCustomSourceAccess: async () => ({ version: 0, operation: undefined }) };
});
vi.mock('@/services/customSourceAccess', async () => {
  const actual = await vi.importActual<typeof import('../src/services/customSourceAccess')>('../src/services/customSourceAccess');
  return actual;
});
vi.mock('@/stores/customSourceStore', () => ({
  useCustomSourceStore: { getState: () => ({ featureEnabled: false, sources: [] }) },
  customSourcePersistence: { ready: Promise.resolve() },
  customSourceAccess: { version: 0, isEnabled: () => false, invalidate: () => undefined },
}));
vi.mock('@/stores/variantPinStore', () => ({ useVariantPinStore: { getState: () => fixture.pin } }));
vi.mock('@/services/customSourceRuntime', () => ({
  testCustomSourceDeep: vi.fn(), checkCustomSourceUpdate: vi.fn(),
  invalidateRuntimeCache: vi.fn(), invalidateAllRuntimeCaches: vi.fn(),
}));

import {
  consumePrefetchedTrack,
  prefetchNearbyTracks,
  getPrefetchedTrack,
  clearPlaybackPrefetchCache,
} from '../src/services/playback/prefetchService';
import { waitWithSignal } from '../src/services/playback/cancellation';

const track = (id: string): MusicInfo => ({ id, source: 'wy', name: `歌${id}`, singer: '歌手' });
const resolved = (music: MusicInfo) => ({ music, url: `https://audio/${music.id}`, backend: 'builtinNetease', quality: '128k', trace: [], resolverName: 'builtinNetease' });

function options() {
  return {
    resolvePlaybackUrl: fixture.resolve,
    getLyrics: fixture.lyrics,
    preloadUrl: fixture.preloadUrl,
    preloadCoverUrl: fixture.preloadCover,
    now: () => Date.now(),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  clearPlaybackPrefetchCache();
});

it('消费未预取的歌不会 abort 其它正在进行的空闲预取', async () => {
  fixture.resolve.mockImplementation(async (music: MusicInfo) => {
    // 邻曲的解析挂着不返回（在途空闲预取）
    if (music.id === 'next') return new Promise(() => undefined);
    return resolved(music);
  });
  fixture.lyrics.mockResolvedValue({ lines: [] });

  const queue = [track('current'), track('next'), track('after')];
  await prefetchNearbyTracks({ queue, currentIndex: 0, repeatMode: 'off' });

  // 邻曲预取在途：消费一首不在预取缓存里的歌
  const outsider = track('outsider');
  const consumed = await waitWithSignal(consumePrefetchedTrack(outsider));
  expect(consumed).toBeUndefined();

  // outsider 已不在任何窗口里：下一次窗口刷新（replaceBackgroundWindow）会把它清掉，
  // 但本次消费不得把在途的 'next' 预取 abort —— 它仍在窗口内，等待结果即可。
  await prefetchNearbyTracks({ queue, currentIndex: 0, repeatMode: 'off' });
  await vi.waitFor(() => expect(getPrefetchedTrack(track('next'))).toBeDefined(), { timeout: 2000 });
  expect(getPrefetchedTrack(track('after'))).toBeDefined();
});
