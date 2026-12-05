import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const deps = vi.hoisted(() => ({ state: {} as any, time: 73, seek: vi.fn(), toggleLyric: vi.fn() }));
vi.mock('@/stores/playerStore', () => ({ usePlayerStore: (selector?: unknown) => (typeof selector === 'function' ? (selector as (state: typeof deps.state) => unknown)(deps.state) : deps.state) }));
vi.mock('@/hooks/useInterpolatedPlaybackProgress', () => ({ useInterpolatedPlaybackProgress: () => deps.time }));
vi.mock('@/hooks/useArtworkAmbience', () => ({ useArtworkAmbience: vi.fn() }));
vi.mock('@/stores/sleepTimerStore', () => ({ useSleepTimerStore: (select: any) => select({ mode: 'off', remainingSec: 0, remainingSongs: 0, startTimer: vi.fn(), startSongs: vi.fn(), cancel: vi.fn() }) }));
vi.mock('@/components/ImmersiveLyricsOverlay', () => ({ ImmersiveLyricsOverlay: () => null }));
vi.mock('@/components/SongAddMenuButton', () => ({ SongAddMenuButton: () => null }));
vi.mock('@/utils/desktopLyricToggle', () => ({ toggleDesktopLyricFromPlayer: deps.toggleLyric }));
vi.mock('@lx/tauri-bridge', async (importOriginal) => ({ TAURI_EVENTS: (await importOriginal<typeof import('@lx/tauri-bridge')>()).TAURI_EVENTS, listenTauriEvent: async () => () => {}, isLyricWindowOpen: async () => false, getLyricWindowState: async () => ({ locked: false }) }));
import { PlayerBar } from '../src/components/PlayerBar';
let renderer: ReactTestRenderer;
beforeEach(async () => {
  vi.clearAllMocks();
  // node 环境没有 window：指回 globalThis，让 fake timers 控制 setTimeout/clearTimeout
  vi.stubGlobal('window', globalThis);
  deps.toggleLyric.mockRejectedValue(new Error('窗口创建失败'));
  deps.state = { current: { id: '1', source: 'wy', name: 'Song', singer: 'Singer' }, status: 'playing', progress: 73, duration: 180, volume: .6, isMuted: false, playbackRate: 1, repeatMode: 'all', isShuffle: false, setProgress: deps.seek, playbackNotice: null };
  await act(async () => { renderer = create(<PlayerBar />); });
});
afterEach(() => { act(() => renderer?.unmount()); vi.unstubAllGlobals(); });
const errorNotices = () => renderer.root.findAll(node => typeof node.type === 'string' && String(node.props.className ?? '').includes('af-track-notice'))
  .filter(node => String(node.props.children).includes('桌面歌词失败'));
const clickLyric = () => act(async () => { renderer.root.findByProps({ 'aria-label': '打开桌面歌词' }).props.onClick(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });

it('歌词失败提示与播放提示并列渲染，不互相覆盖', async () => {
  deps.state = { ...deps.state, playbackNotice: '音源降级' };
  await act(async () => { renderer.update(<PlayerBar />); });
  await clickLyric();
  const texts = renderer.root.findAll(node => typeof node.type === 'string' && String(node.props.className ?? '').includes('af-track-notice')).map(node => String(node.props.children));
  expect(texts).toContain('音源降级');
  expect(texts.some(text => text.includes('桌面歌词失败：窗口创建失败'))).toBe(true);
});

it('连续失败：旧定时器被清理，不提前清掉新错误，新错误按自己的 4 秒清除', async () => {
  vi.useFakeTimers();
  try {
    await clickLyric();
    // 第一次失败的定时器还有 500ms 到期时再次失败
    await act(async () => { vi.advanceTimersByTime(3500); });
    await clickLyric();
    await act(async () => { vi.advanceTimersByTime(500); });
    // 若旧定时器未清理，它此刻会触发并把第二次的错误提前清掉
    expect(errorNotices().length).toBe(1);
    // 第二次失败的定时器在其失败后 4 秒（即再 3500ms）触发
    await act(async () => { vi.advanceTimersByTime(3500); });
    expect(errorNotices().length).toBe(0);
  } finally { vi.useRealTimers(); }
});

it('卸载时清理错误定时器', async () => {
  vi.useFakeTimers();
  const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');
  try {
    await clickLyric();
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    act(() => renderer.unmount());
    expect(clearTimeoutSpy).toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); clearTimeoutSpy.mockRestore(); }
});
