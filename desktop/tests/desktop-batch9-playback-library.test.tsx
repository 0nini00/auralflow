// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MusicInfo } from '@lx/core';

const mocks = vi.hoisted(() => {
  if (typeof window !== 'undefined' && typeof window.matchMedia !== 'function') {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    });
  }
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as typeof ResizeObserver;
  }
  return {
    favorites: [] as MusicInfo[],
    toggleFavorite: vi.fn(),
    addFavorite: vi.fn(),
    removeFavorite: vi.fn(),
    clearQueue: vi.fn(),
    playNext: vi.fn(),
    playQueue: vi.fn(async () => {}),
    togglePlay: vi.fn(),
    toggleNowPlaying: vi.fn(),
    removeScanPath: vi.fn(),
    confirmAction: vi.fn(async () => true),
    showToast: vi.fn(),
    playbackRate: 1.5,
  };
});

vi.mock('@lx/tauri-bridge', () => ({
  TAURI_EVENTS: { lyricWindowOpenChanged: 'lyric-open', lyricSettingsChanged: 'lyric-settings' },
  listenTauriEvent: vi.fn(async () => () => {}),
  isLyricWindowOpen: vi.fn(async () => false),
  getLyricWindowState: vi.fn(async () => ({ locked: false })),
  loadSettings: vi.fn(async () => ({})),
  patchSettings: vi.fn(async (p: object) => p),
  scanDirectory: vi.fn(),
  getAudioInfo: vi.fn(),
}));
vi.mock('@tauri-apps/api/core', () => ({ convertFileSrc: (path: string) => `asset://${path}` }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn() }));
vi.mock('@/hooks/useInterpolatedPlaybackProgress', () => ({ useInterpolatedPlaybackProgress: () => 20 }));
vi.mock('@/hooks/useArtworkAmbience', () => ({ useArtworkAmbience: vi.fn() }));
vi.mock('@/hooks/useLyricAutoScroll', () => ({
  useLyricAutoScroll: () => ({
    containerRef: { current: null },
    setLineRef: () => undefined,
    onWheel: () => undefined,
    onPointerDown: () => undefined,
    onPointerMove: () => undefined,
    onPointerUp: () => undefined,
    onPointerCancel: () => undefined,
    consumeDragSuppressedClick: () => false,
  }),
}));
vi.mock('@/hooks/useLyrics', () => ({
  useLyrics: () => ({
    lyrics: [
      { time: 0, text: 'Hello World', tr: '你好世界', roma: 'ni hao shi jie' },
    ],
    currentLine: 0,
    isLoading: false,
    error: null,
  }),
}));
vi.mock('@/utils/desktopLyricToggle', () => ({ toggleDesktopLyricFromPlayer: vi.fn() }));
vi.mock('@/components/ImmersiveLyricsOverlay', () => ({ ImmersiveLyricsOverlay: () => null }));
vi.mock('@/components/DownloadQualityButton', () => ({ DownloadQualityButton: () => null }));
vi.mock('@/components/MetadataEditModal', () => ({ MetadataEditModal: () => null }));
vi.mock('@/components/ui/ConfirmDialog', () => ({ confirmAction: mocks.confirmAction }));
vi.mock('@/components/ui/Toast', () => ({ showToast: mocks.showToast }));
vi.mock('@/services/logger', () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock('@/services/autostartService', () => ({
  isAutostartEnabled: vi.fn(async () => false),
  enableAutostart: vi.fn(async () => {}),
  disableAutostart: vi.fn(async () => {}),
}));
vi.mock('@/stores/sleepTimerStore', () => ({
  useSleepTimerStore: (sel: (s: any) => unknown) => sel({
    mode: 'off', remainingSec: 0, remainingSongs: 0,
    startTimer: vi.fn(), startSongs: vi.fn(), cancel: vi.fn(),
  }),
}));
vi.mock('@/stores/favoritesStore', () => {
  const getState = () => ({
    favorites: mocks.favorites,
    isFavorite: (song: MusicInfo) => mocks.favorites.some((item) => item.source === song.source && item.id === song.id),
    toggleFavorite: (song: MusicInfo) => {
      mocks.toggleFavorite(song);
      const exists = mocks.favorites.some((item) => item.source === song.source && item.id === song.id);
      mocks.favorites = exists
        ? mocks.favorites.filter((item) => !(item.source === song.source && item.id === song.id))
        : [song, ...mocks.favorites];
    },
    addFavorite: mocks.addFavorite,
    removeFavorite: mocks.removeFavorite,
  });
  return {
    useFavoritesStore: Object.assign(
      (sel: (s: ReturnType<typeof getState>) => unknown) => sel(getState()),
      { getState },
    ),
  };
});
vi.mock('@/stores/playlistStore', () => ({
  usePlaylistStore: (sel: (s: any) => unknown) => sel({ playlists: [], addSongToPlaylist: vi.fn() }),
}));
vi.mock('@/stores/wyAccountStore', () => ({
  useWyAccountStore: (sel: (s: any) => unknown) => sel({ account: null, playlists: [], addTracks: vi.fn() }),
}));
vi.mock('@/stores/uiStore', () => {
  const state = {
    nowPlayingOpen: false,
    setNowPlayingOpen: vi.fn(),
    toggleNowPlaying: mocks.toggleNowPlaying,
  };
  return {
    useUiStore: Object.assign((sel: (s: typeof state) => unknown) => sel(state), { getState: () => state }),
  };
});
vi.mock('@/stores/libraryStore', () => ({
  useLibraryStore: () => ({
    localSongs: [
      {
        id: 'local-1',
        title: '晴天本地版',
        artist: '周杰伦',
        album: '叶惠美',
        path: 'D:/Music/qingtian.flac',
        duration: 269,
        size: 1024,
        format: 'flac',
        isLocal: true,
      },
    ],
    scanPaths: ['D:/Music'],
    isScanning: false,
    addSongs: vi.fn(),
    removeSong: vi.fn(),
    setScanning: vi.fn(),
    addScanPath: vi.fn(),
    removeScanPath: mocks.removeScanPath,
    refreshLibrary: vi.fn(async () => ({ failedPaths: [] })),
  }),
}));
vi.mock('@/stores/playerStore', () => {
  const song: MusicInfo = { id: 's1', source: 'wy', name: '夜曲', singer: '周杰伦', interval: 220 };
  const getState = () => ({
    current: song,
    queue: [song],
    currentIndex: 0,
    status: 'playing' as const,
    progress: 20,
    progressSampledAt: Date.now(),
    duration: 220,
    volume: 0.7,
    isMuted: false,
    playbackRate: mocks.playbackRate,
    repeatMode: 'all' as const,
    isShuffle: false,
    error: null,
    playbackNotice: null,
    togglePlay: mocks.togglePlay,
    toggleMute: vi.fn(),
    setVolume: vi.fn(),
    next: vi.fn(),
    prev: vi.fn(),
    setPlayMode: vi.fn(),
    setProgress: vi.fn(),
    playQueue: mocks.playQueue,
    playByIndex: vi.fn(),
    playNext: mocks.playNext,
    clearQueue: mocks.clearQueue,
    removeFromQueue: vi.fn(),
    reorderQueue: vi.fn(),
  });
  return {
    usePlayerStore: Object.assign(
      (sel?: (s: ReturnType<typeof getState>) => unknown) => (sel ? sel(getState()) : getState()),
      { getState },
    ),
  };
});

import { PlayerBar } from '../src/components/PlayerBar';
import { SongAddMenuButton } from '../src/components/SongAddMenuButton';
import { NowPlayingPanel } from '../src/components/NowPlayingPanel';
import { LocalMusicView } from '../src/views/LocalMusicView';
import { MiscSettingsSection } from '../src/views/settings/MiscSettingsSection';
import { useKeyboardShortcuts } from '../src/hooks/useKeyboardShortcuts';
import { seedSettings } from './helpers/settingsFixture';

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.favorites = [];
  mocks.playbackRate = 1.5;
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  seedSettings({ lyricShowTranslation: true, lyricShowRomanization: true, lyricManualOffsetMs: 0 });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe('Batch 9 Desktop Favorites, Queue, Local Music & Shortcuts', () => {
  it('PlayerBar 展示非 1x 倍速角标与一键喜欢切换，SongAddMenu 支持取消喜欢', async () => {
    const song: MusicInfo = { id: 's1', source: 'wy', name: '夜曲', singer: '周杰伦', interval: 220 };
    await act(async () => {
      root.render(<PlayerBar />);
    });

    expect(host.querySelector('.af-playback-rate-badge')?.textContent).toBe('1.5x');
    const likeBtn = host.querySelector<HTMLButtonElement>('button[aria-label="喜欢当前歌曲"]')!;
    expect(likeBtn.getAttribute('aria-pressed')).toBe('false');
    await act(async () => { likeBtn.click(); });
    expect(mocks.toggleFavorite).toHaveBeenCalledWith(expect.objectContaining({ id: 's1' }));
    expect(mocks.showToast).toHaveBeenCalledWith('已加入我的喜欢');

    // SongAddMenu 在歌曲已收藏时应提供「从我的喜欢移除」而非禁用
    await act(async () => {
      root.render(<SongAddMenuButton song={song} />);
    });
    const menuTrigger = host.querySelector<HTMLButtonElement>('button[aria-label="添加到"]')!;
    await act(async () => { menuTrigger.click(); });
    const removeFavBtn = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menu"] button'))
      .find((btn) => btn.textContent?.includes('从我的喜欢移除'))!;
    expect(removeFavBtn).toBeTruthy();
    expect(removeFavBtn.disabled).toBe(false);
    await act(async () => { removeFavBtn.click(); });
    expect(mocks.removeFavorite).toHaveBeenCalledWith(song);
  });

  it('NowPlayingPanel 支持清空队列确认以及歌词译文与罗马音展示', async () => {
    await act(async () => {
      root.render(<NowPlayingPanel />);
    });

    const clearBtn = host.querySelector<HTMLButtonElement>('button[aria-label="清空队列"]')!;
    await act(async () => { clearBtn.click(); });
    expect(mocks.confirmAction).toHaveBeenCalledTimes(1);
    expect(mocks.clearQueue).toHaveBeenCalledTimes(1);

    const lyricsTab = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
      .find((tab) => tab.textContent === '歌词')!;
    await act(async () => { lyricsTab.click(); });
    expect(host.textContent).toContain('Hello World');
    expect(host.textContent).toContain('你好世界');
    expect(host.textContent).toContain('ni hao shi jie');
  });

  it('LocalMusicView 支持本地歌曲下一首播放与扫描目录移除', async () => {
    await act(async () => {
      root.render(<LocalMusicView />);
    });

    const trackRow = host.querySelector<HTMLElement>('.af-local-track')!;
    await act(async () => {
      trackRow.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 100, clientY: 120 }));
    });
    const nextBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
      .find((btn) => btn.textContent?.includes('下一首播放'))!;
    expect(nextBtn).toBeDefined();
    await act(async () => { nextBtn.click(); });
    expect(mocks.playNext).toHaveBeenCalledWith(expect.objectContaining({ source: 'local', id: 'local-1' }));

    const removePathBtn = host.querySelector<HTMLButtonElement>('button[aria-label="移除扫描目录 D:/Music"]')!;
    await act(async () => { removePathBtn.click(); });
    expect(mocks.confirmAction).toHaveBeenCalledTimes(1);
    expect(mocks.removeScanPath).toHaveBeenCalledWith('D:/Music');
  });

  it('快捷键 L 收藏当前曲、Q 切换播放队列，MiscSettingsSection 展示快捷键参考卡片', async () => {
    function Harness() {
      useKeyboardShortcuts();
      return <MiscSettingsSection />;
    }
    await act(async () => {
      root.render(<Harness />);
    });

    expect(host.querySelector('[aria-label="键盘快捷键参考"]')?.textContent).toContain('喜欢 / 取消喜欢当前歌曲');
    expect(host.querySelector('[aria-label="键盘快捷键参考"]')?.textContent).toContain('打开 / 收起播放队列');

    await act(async () => {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', bubbles: true, cancelable: true }));
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'q', bubbles: true, cancelable: true }));
    });
    expect(mocks.toggleFavorite).toHaveBeenCalledTimes(1);
    expect(mocks.toggleNowPlaying).toHaveBeenCalledTimes(1);
  });
});
