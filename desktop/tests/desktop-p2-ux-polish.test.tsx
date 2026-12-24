// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dayStartOf, type MusicInfo } from '@lx/core';

const refs = vi.hoisted(() => {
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
    setProgress: vi.fn(),
    playQueue: vi.fn(),
    playNext: vi.fn(),
    patchSettings: vi.fn(async (p: object) => p),
    loadSettings: vi.fn(async () => ({})),
  };
});

vi.mock('@lx/tauri-bridge', () => ({
  loadSettings: refs.loadSettings,
  patchSettings: refs.patchSettings,
  libraryLoad: vi.fn().mockResolvedValue(null),
  librarySave: vi.fn().mockResolvedValue(undefined),
}));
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
vi.mock('@/stores/playerStore', async () => {
  const { create } = await import('zustand');
  return {
    usePlayerStore: create(() => ({
      current: { id: 's1', source: 'wy', name: '夜曲', singer: '周杰伦', interval: 200 },
      progress: 5,
      duration: 200,
      status: 'playing',
      queue: [],
      currentIndex: -1,
      setProgress: refs.setProgress,
      playQueue: refs.playQueue,
      playNext: refs.playNext,
    })),
  };
});
vi.mock('@/stores/uiStore', () => ({
  useUiStore: (select: (s: any) => unknown) => select({ setNowPlayingOpen: vi.fn(), openWyLoginModal: vi.fn() }),
}));
vi.mock('@/stores/customSourceStore', () => ({
  useCustomSourceStore: (select: (s: any) => unknown) => select({ featureEnabled: true, featureReady: true }),
}));
vi.mock('@/stores/wyAccountStore', async () => {
  const { create } = await import('zustand');
  return {
    useWyAccountStore: create(() => ({
      account: { uid: '42', nickname: 'Tester', avatarUrl: '' },
      isLoaded: true,
    })),
  };
});
vi.mock('@/stores/cloudDriveStore', async () => {
  const { create } = await import('zustand');
  return {
    useCloudDriveStore: create(() => ({
      songs: [
        { id: 'c1', source: 'wy', name: '稻香', singer: '周杰伦', albumName: '魔杰座', interval: 220 },
        { id: 'c2', source: 'wy', name: '晴天', singer: '周杰伦', albumName: '叶惠美', interval: 269 },
      ],
      count: 2,
      usedBytes: 1024,
      maxBytes: 4096,
      loading: false,
      loadingMore: false,
      error: '',
      loaded: true,
      hasMore: false,
      initialize: vi.fn(),
      loadMore: vi.fn(),
      refresh: vi.fn(),
      removeSong: vi.fn(),
    })),
  };
});
vi.mock('@/stores/cloudUploadStore', async () => {
  const { create } = await import('zustand');
  return { useCloudUploadStore: create(() => ({ running: false, items: [], start: vi.fn() })) };
});
vi.mock('@/components/CloudUploadPanel', () => ({ CloudUploadPanel: () => null }));
vi.mock('@/components/SongAddMenuButton', () => ({ SongAddMenuButton: () => null, SongAddMenu: () => null }));
vi.mock('@/components/DownloadQualityButton', () => ({ DownloadQualityButton: () => null, DownloadQualityMenu: () => null }));
vi.mock('@/components/PlaybackHandoffControls', () => ({ PlaybackHandoffControls: () => null }));
vi.mock('@/services/lyricsService', () => ({
  getLocalLyricsOverride: () => null,
  peekCachedLyrics: () => [
    { time: 10, text: '第一句歌词' },
    { time: 25, text: '第二句歌词' },
  ],
  getLyrics: async () => ({ lines: [{ time: 10, text: '第一句歌词' }, { time: 25, text: '第二句歌词' }] }),
}));
vi.mock('@/services/queueEditing', () => ({ removeQueueItem: vi.fn() }));
vi.mock('@/components/QueueTools', () => ({ SaveQueueButton: () => null, ClearQueueButton: () => null, QueueMoveHandle: () => null, dropQueueItem: vi.fn() }));
vi.mock('@/components/VirtualList', () => ({
  VirtualList: ({ items, renderItem, getItemKey }: any) => (
    <div>{items.map((item: any, idx: number) => <div key={getItemKey(item, idx)}>{renderItem(item, idx)}</div>)}</div>
  ),
}));

import { ScrollingLyricsVisualizer } from '../src/components/playerVisualizers/ScrollingLyricsVisualizer';
import { NowPlayingPanel } from '../src/components/NowPlayingPanel';
import { ImmersivePlayerControls } from '../src/components/ImmersivePlayerControls';
import { CloudDriveView } from '../src/views/CloudDriveView';
import { HistoryView } from '../src/views/HistoryView';
import { SyncSettingsSection } from '../src/views/settings/SyncSettingsSection';
import { useHistoryStore, historyPersistence } from '../src/stores/historyStore';
import { __resetSettingsStoreForTests } from '../src/stores/settingsStore';
import { seedSettings } from './helpers/settingsFixture';

let root: Root;
let host: HTMLDivElement;

function setInputValue(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  __resetSettingsStoreForTests();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe('Batch 4 Desktop P2: 歌词点按跳转与偏移校准、云盘/历史筛选删除、密码可见切换', () => {
  it('ScrollingLyricsVisualizer 与 NowPlayingPanel 支持点击和键盘 Enter 跳转歌词行', async () => {
    const onSeek = vi.fn();
    await act(async () => {
      root.render(
        <ScrollingLyricsVisualizer
          currentTrack={{ id: 's1', source: 'wy', name: '夜曲', singer: '周杰伦' }}
          coverUrl=""
          lyrics={[{ time: 10, text: '第一句' }, { time: 25, text: '第二句' }]}
          currentLyricIndex={0}
          currentTime={10}
          duration={200}
          progressPercent={5}
          isPlaying
          showTranslation={false}
          layoutKey="k"
          onSeek={onSeek}
        />,
      );
    });
    const rows = host.querySelectorAll<HTMLElement>('.af-scrolling-lyric-line');
    expect(rows[1].getAttribute('role')).toBe('button');
    await act(async () => { rows[1].click(); });
    expect(onSeek).toHaveBeenCalledWith(25);

    seedSettings({ lyricManualOffsetMs: 500 });
    await act(async () => { root.render(<NowPlayingPanel />); });
    const lyricTab = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
      .find((b) => b.textContent === '歌词')!;
    await act(async () => { lyricTab.click(); });
    const npRows = host.querySelectorAll<HTMLElement>('.af-np-lyric');
    expect(npRows.length).toBe(2);
    await act(async () => {
      npRows[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    expect(refs.setProgress).toHaveBeenCalledWith(24.5);
  });

  it('ImmersivePlayerControls 歌词工具弹层支持实时偏移微调与归零', async () => {
    const onChangeOffset = vi.fn();
    await act(async () => {
      root.render(
        <ImmersivePlayerControls
          playback={{ isPlaying: true, volume: 0.5, isMuted: false, playbackRate: 1, mode: { id: 'sequence', label: '顺序播放' } }}
          actions={{ togglePlay: vi.fn(), toggleMute: vi.fn(), setVolume: vi.fn(), prev: vi.fn(), next: vi.fn(), cycleMode: vi.fn(), setPlaybackRate: vi.fn(), share: vi.fn() }}
          timeline={{ current: 10, duration: 200, onSeek: vi.fn(), onSeekStart: vi.fn(), onSeekEnd: vi.fn() }}
          lyrics={{ showTranslation: true, showRomanization: false, showRuby: false, pending: false, onToggle: vi.fn(), offsetMs: 100, onChangeOffset }}
          queue={{ tracks: [], currentIndex: -1, play: vi.fn(), remove: vi.fn() }}
          desktopLyrics={{ open: false, label: '打开桌面歌词', toggle: vi.fn() }}
          onPanelOpenChange={vi.fn()}
        />,
      );
    });

    const trigger = host.querySelector<HTMLButtonElement>('[aria-label="歌词工具"]')!;
    await act(async () => { trigger.click(); });
    expect(host.textContent).toContain('+100ms');

    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="歌词偏移延后 50 毫秒"]')!.click(); });
    expect(onChangeOffset).toHaveBeenCalledWith(150);

    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="歌词偏移归零"]')!.click(); });
    expect(onChangeOffset).toHaveBeenCalledWith(0);
  });

  it('CloudDriveView 支持按关键词即时筛选云盘歌曲并清空', async () => {
    await act(async () => { root.render(<CloudDriveView />); });
    expect(host.textContent).toContain('稻香');
    expect(host.textContent).toContain('晴天');

    const input = host.querySelector<HTMLInputElement>('[aria-label="筛选云盘歌曲"]')!;
    await act(async () => { setInputValue(input, '晴天'); });
    expect(host.textContent).toContain('晴天');
    expect(host.textContent).not.toContain('稻香');

    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="清空云盘筛选"]')!.click(); });
    expect(host.textContent).toContain('稻香');
  });

  it('HistoryView 支持筛选当天历史及单条移除记录', async () => {
    await historyPersistence.ready;
    const today = dayStartOf(Date.now());
    const mk = (id: string, name: string): MusicInfo => ({ id, source: 'wy', name, singer: '歌手', albumName: '' });
    useHistoryStore.getState().replaceAll([
      { key: 'wy:h1', song: mk('h1', '历史曲一'), playedAt: today + 10_000 },
      { key: 'wy:h2', song: mk('h2', '历史曲二'), playedAt: today + 20_000 },
    ]);

    await act(async () => { root.render(<HistoryView />); });
    const filterInput = host.querySelector<HTMLInputElement>('[aria-label="筛选当天播放历史"]')!;
    await act(async () => { setInputValue(filterInput, '历史曲二'); });
    expect(host.textContent).toContain('历史曲二');
    expect(host.textContent).not.toContain('历史曲一');

    const row = host.querySelector<HTMLElement>('.af-song-list-row')!;
    await act(async () => {
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 100, clientY: 120 }));
    });
    const removeItem = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
      .find((btn) => btn.textContent?.includes('从当天历史移除'))!;
    expect(removeItem).toBeDefined();
    await act(async () => { removeItem.click(); });
    expect(useHistoryStore.getState().entries.map((e) => e.key)).toEqual(['wy:h1']);
  });

  it('SyncSettingsSection 支持 WebDAV 密码显隐切换', async () => {
    seedSettings({ webdavUrl: 'https://dav.example.com/', webdavUsername: 'u', webdavPassword: 'secret', webdavAutoSyncPlaylists: false });
    await act(async () => { root.render(<SyncSettingsSection />); });
    const passwordInput = Array.from(host.querySelectorAll<HTMLLabelElement>('label'))
      .find((l) => l.textContent?.trim() === '密码')!.control as HTMLInputElement;
    expect(passwordInput.type).toBe('password');

    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="显示密码"]')!.click(); });
    expect(passwordInput.type).toBe('text');

    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="隐藏密码"]')!.click(); });
    expect(passwordInput.type).toBe('password');
  });
});
