/**
 * 预取地址可播性校验的行为测试。
 *
 * 背景：预取原先只解析 URL + `playerEngine.preload(url)` 预热 HTTP 缓存，不验证
 * 地址是否真的可播。死链（签名过期 / 被下架）因此要等用户切到那首歌才暴露，
 * 那时用户已经在等了。校验把「切歌后才发现」提前到「切歌前」。
 *
 * 不变量：
 *  1. 服务端明确拒绝（403/404/410/451）才算死链 → 绕过缓存重解析一次。
 *  2. 超时 / 抖动 / 5xx 下不了结论 → 放行，交给播放器错误回调兜底，
 *     不能把网络抖动误判成死链而白丢一个可能可用的地址。
 *  3. 重解析仍失败 → 不把已知死链交给前台，让消费方走正常解析链。
 *  4. 本地文件（已落盘音频 / 本地曲）不校验：它们不走网络。
 */
import { beforeEach, expect, it, vi } from 'vitest';
import type { MusicInfo } from '@lx/core';

const fixture = vi.hoisted(() => ({
  resolve: vi.fn(),
  lyrics: vi.fn(),
  preloadUrl: vi.fn(),
  preloadCover: vi.fn(),
  verify: vi.fn(),
  pin: { getPinnedVariantKey: () => null },
}));
vi.mock('@lx/tauri-bridge', () => ({ debugLog: vi.fn(), patchSettings: vi.fn(), libraryLoad: vi.fn(async () => null), librarySave: vi.fn(async () => {}) }));
vi.mock('@/services/lyricsService', () => ({ getLyrics: fixture.lyrics }));
vi.mock('@/services/playerEngine', () => ({ playerEngine: { preload: fixture.preloadUrl, subscribe: vi.fn(), onEnded: vi.fn(), onPreviewDetected: vi.fn(), getState: () => ({ currentMusic: null }) } }));
vi.mock('@/services/customSourceGate', async () => {
  const actual = await vi.importActual<typeof import('../src/services/customSourceGate')>('../src/services/customSourceGate');
  return { ...actual, snapshotCustomSourceAccess: async () => ({ version: 0, operation: undefined }) };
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
  prefetchNearbyTracks,
  getPrefetchedTrack,
  clearPlaybackPrefetchCache,
} from '../src/services/playback/prefetchService';

const track = (id: string): MusicInfo => ({ id, source: 'wy', name: `歌${id}`, singer: '歌手' });
const resolved = (music: MusicInfo, url: string) => ({
  music, url, backend: 'builtinNetease', quality: '128k', trace: [], resolverName: 'builtinNetease',
});

function options() {
  return {
    resolvePlaybackUrl: fixture.resolve,
    getLyrics: fixture.lyrics,
    preloadUrl: fixture.preloadUrl,
    preloadCoverUrl: fixture.preloadCover,
    verifyUrl: fixture.verify,
    now: () => Date.now(),
  };
}

/**
 * 预取目标曲并取回它的条目。
 *
 * 用 prefetchNearbyTracks 而不是 prefetchTracks：后者把依赖写死、无法注入
 * verifyUrl；而单曲队列在 prefetchNearbyTracks 里窗口为空（offset ±1/2 都不存在），
 * 所以补两首垫曲让目标曲成为邻曲。这也贴合真实使用场景。
 */
async function prefetchOne(music: MusicInfo) {
  const queue = [track('pad-before'), music, track('pad-after')];
  await prefetchNearbyTracks({ queue, currentIndex: 0, repeatMode: 'off', ...options() });
  await vi.waitFor(() => expect(getPrefetchedTrack(music)).toBeDefined(), { timeout: 2000 });
  return getPrefetchedTrack(music);
}

beforeEach(() => {
  vi.clearAllMocks();
  clearPlaybackPrefetchCache();
  fixture.lyrics.mockResolvedValue({ lines: [] });
  fixture.verify.mockResolvedValue(true);
  // 垫曲：不关心它们的解析结果，给个能过的默认。
  fixture.resolve.mockImplementation(async (music: MusicInfo) => resolved(music, `https://audio/${music.id}`));
});

it('校验通过时直接采用预取地址，不重解析', async () => {
  const music = track('ok');
  fixture.resolve.mockImplementation(async (m: MusicInfo) => resolved(m, `https://audio/${m.id}`));

  const entry = await prefetchOne(music);

  expect(entry?.url).toBe('https://audio/ok');
  expect(fixture.verify).toHaveBeenCalledWith('https://audio/ok', music, expect.anything());
  // 目标曲只解析一次，且没有「绕过缓存」的重解析
  const targetCalls = fixture.resolve.mock.calls.filter((call) => call[0].id === 'ok');
  expect(targetCalls).toHaveLength(1);
  expect(targetCalls[0][3]).not.toMatchObject({ bypassCache: true });
});

it('服务端明确拒绝时绕过缓存重解析一次，并采用新地址', async () => {
  const music = track('dead');
  // 第一次给死链；绕过缓存的重解析给一条真正不同的地址。
  fixture.resolve.mockImplementation(async (m: MusicInfo, _v?: unknown, _q?: unknown, opts?: { bypassCache?: boolean }) =>
    m.id === 'dead' && !opts?.bypassCache
      ? resolved(m, 'https://audio/dead')
      : resolved(m, `https://audio/${m.id}-fresh`),
  );
  fixture.verify.mockImplementation(async (url: string) => url !== 'https://audio/dead');

  const entry = await prefetchOne(music);

  // 重解析的新地址也必须过校验才能采用
  expect(entry?.url).toBe('https://audio/dead-fresh');
  const targetCalls = fixture.resolve.mock.calls.filter((call) => call[0].id === 'dead');
  expect(targetCalls).toHaveLength(2);
  // 第二次必须绕过缓存，否则会原样拿回刚刚失败的那条
  expect(targetCalls[1][3]).toMatchObject({ cacheMedia: false, bypassCache: true });
  // 两次解析出的地址都被校验过
  const verifiedUrls = fixture.verify.mock.calls.map((call) => call[0]);
  expect(verifiedUrls).toContain('https://audio/dead');
});

it('重解析仍给不出可用地址时不把已知死链交给前台', async () => {
  const music = track('still-dead');
  // 两条解析（首次 + 绕过缓存）都给同一条死链：重解析也救不了。
  fixture.resolve.mockImplementation(async (m: MusicInfo) => resolved(m, `https://audio/${m.id}`));
  fixture.verify.mockImplementation(async (url: string) => !url.includes('still-dead'));

  const entry = await prefetchOne(music);

  // 交出去的是「没有地址」而不是一个已验证的死链：消费方会走正常解析链
  expect(entry?.url).toBeUndefined();
  // 元数据也要一并清掉，不能留一组自相矛盾的 backend / candidateId / quality
  expect(entry?.backend).toBeUndefined();
  expect(entry?.candidateId).toBeUndefined();
  expect(entry?.quality).toBeUndefined();
  // 两次解析都验过：重解析的结果同样要过校验
  const verifiedUrls = fixture.verify.mock.calls.map((call) => call[0]);
  expect(verifiedUrls.filter((url) => url.includes('still-dead'))).toHaveLength(2);
});

it('下不了结论（超时/抖动/5xx）时放行，不白丢可能可用的地址', async () => {
  const music = track('flaky');
  fixture.resolve.mockImplementation(async (m: MusicInfo) => resolved(m, `https://audio/${m.id}`));
  // 校验器按契约：非明确拒绝一律返回 true（默认实现只把 definitive 当死链）。
  fixture.verify.mockResolvedValue(true);

  const entry = await prefetchOne(music);

  expect(entry?.url).toBe('https://audio/flaky');
  const targetCalls = fixture.resolve.mock.calls.filter((call) => call[0].id === 'flaky');
  expect(targetCalls).toHaveLength(1);
});

it('本地曲不发起校验', async () => {
  const music = { ...track('local'), isLocal: true, url: 'file:///music/local.mp3' } as MusicInfo;
  fixture.resolve.mockImplementation(async (m: MusicInfo) =>
    m.id === 'local' ? resolved(m, 'file:///music/local.mp3') : resolved(m, `https://audio/${m.id}`),
  );

  await prefetchOne(music);

  const verifiedUrls = fixture.verify.mock.calls.map((call) => call[0]);
  expect(verifiedUrls).not.toContain('file:///music/local.mp3');
});
