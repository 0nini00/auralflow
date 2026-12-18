import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const deps = vi.hoisted(() => ({
  state: {} as any,
  togglePlay: vi.fn(),
  immersiveError: '',
}));

vi.mock('@/stores/playerStore', () => ({
  usePlayerStore: (selector?: unknown) =>
    typeof selector === 'function' ? (selector as (state: typeof deps.state) => unknown)(deps.state) : deps.state,
}));
vi.mock('@/hooks/useInterpolatedPlaybackProgress', () => ({ useInterpolatedPlaybackProgress: () => 0 }));
vi.mock('@/hooks/useArtworkAmbience', () => ({ useArtworkAmbience: vi.fn() }));
vi.mock('@/stores/sleepTimerStore', () => ({
  useSleepTimerStore: (select: any) =>
    select({ mode: 'off', remainingSec: 0, remainingSongs: 0, startTimer: vi.fn(), startSongs: vi.fn(), cancel: vi.fn() }),
}));
vi.mock('@/components/ImmersiveLyricsOverlay', () => ({ ImmersiveLyricsOverlay: () => null }));
vi.mock('@/components/SongAddMenuButton', () => ({ SongAddMenuButton: () => null }));
vi.mock('@/utils/desktopLyricToggle', () => ({ toggleDesktopLyricFromPlayer: vi.fn() }));
vi.mock('@lx/tauri-bridge', async (importOriginal) => ({
  TAURI_EVENTS: (await importOriginal<typeof import('@lx/tauri-bridge')>()).TAURI_EVENTS,
  listenTauriEvent: async () => () => {},
  isLyricWindowOpen: async () => false,
  getLyricWindowState: async () => ({ locked: false }),
}));

import { PlayerBar } from '../src/components/PlayerBar';

function textOf(node: ReactTestInstance | string): string {
  return typeof node === 'string' ? node : node.children.map(textOf).join('');
}

let renderer: ReactTestRenderer;

beforeEach(async () => {
  vi.clearAllMocks();
  deps.state = {
    current: { id: '1', source: 'wy', name: 'Song', singer: 'Singer' },
    status: 'error',
    error: '当前播放方式没有返回可播放地址',
    progress: 0,
    progressSampledAt: 0,
    duration: 180,
    volume: 0.6,
    isMuted: false,
    playbackRate: 1,
    repeatMode: 'all',
    isShuffle: false,
    togglePlay: deps.togglePlay,
    toggleMute: vi.fn(),
    setVolume: vi.fn(),
    next: vi.fn(),
    prev: vi.fn(),
    setPlayMode: vi.fn(),
    setProgress: vi.fn(),
    playbackNotice: null,
  };
  await act(async () => {
    renderer = create(<PlayerBar />);
  });
});

afterEach(() => {
  act(() => renderer?.unmount());
});

it('PlayerBar 显示 playerStore.error，并提供重试入口', () => {
  const alerts = renderer.root.findAllByProps({ role: 'alert' });
  expect(alerts.some((node) => textOf(node).includes('当前播放方式没有返回可播放地址'))).toBe(true);

  const retryButton = renderer.root
    .findAllByType('button')
    .find((node) => textOf(node).trim() === '重试');
  expect(retryButton).toBeDefined();

  act(() => {
    retryButton!.props.onClick();
  });
  expect(deps.togglePlay).toHaveBeenCalledOnce();
});

it('PlayerBar 允许关闭当前播放错误，错误变化或清空后状态同步', async () => {
  const closeButton = renderer.root.findByProps({ 'aria-label': '关闭播放错误提示' });
  act(() => {
    closeButton.props.onClick();
  });
  expect(renderer.root.findAllByProps({ role: 'alert' })).toHaveLength(0);

  deps.state = { ...deps.state, error: '网络连接超时' };
  await act(async () => {
    renderer.update(<PlayerBar />);
  });
  expect(renderer.root.findAllByProps({ role: 'alert' }).some((n) => textOf(n).includes('网络连接超时'))).toBe(true);
});
