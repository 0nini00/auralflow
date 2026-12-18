// @vitest-environment jsdom
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const stateRefs = vi.hoisted(() => {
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
    songAddRenders: 0,
    playQueue: vi.fn(),
    progressListeners: new Set<() => void>(),
    interpolatedTime: 10,
    setProgress: vi.fn(),
  };
});

vi.mock('@lx/tauri-bridge', () => ({
  TAURI_EVENTS: {
    LYRIC_WINDOW_STATE: 'lyric-window-state',
    LYRIC_WINDOW_CLOSED: 'lyric-window-closed',
  },
  listenTauriEvent: vi.fn(async () => () => {}),
  isLyricWindowOpen: vi.fn(async () => false),
  getLyricWindowState: vi.fn(async () => ({ locked: false })),
  setLyricWindowPinned: vi.fn(),
  setLyricWindowLocked: vi.fn(),
  prepareLyricWindowLock: vi.fn(),
  setLyricWindowHeight: vi.fn(),
  toggleLyricWindow: vi.fn(),
  loadSettings: vi.fn(async () => ({})),
  patchSettings: vi.fn(async (p: object) => p),
  readRecentLog: vi.fn(async () => 'log line'),
}));

vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({
    startDragging: vi.fn(),
    outerSize: vi.fn(async () => ({ width: 640, height: 120 })),
    scaleFactor: vi.fn(async () => 1),
    show: vi.fn(async () => {}),
    hide: vi.fn(async () => {}),
  }),
}));

vi.mock('@tauri-apps/plugin-dialog', () => ({ save: vi.fn() }));
vi.mock('@tauri-apps/plugin-fs', () => ({ writeTextFile: vi.fn() }));

vi.mock('@/hooks/useInterpolatedPlaybackProgress', async () => {
  const { useSyncExternalStore } = await import('react');
  return {
    useInterpolatedPlaybackProgress: () =>
      useSyncExternalStore(
        (listener) => {
          stateRefs.progressListeners.add(listener);
          return () => stateRefs.progressListeners.delete(listener);
        },
        () => stateRefs.interpolatedTime,
      ),
  };
});

vi.mock('@/hooks/useArtworkAmbience', () => ({ useArtworkAmbience: vi.fn() }));
vi.mock('@/hooks/useWindowDrag', () => ({ useWindowDrag: () => ({}), runWindowCommand: vi.fn() }));
vi.mock('@/hooks/useLyrics', () => ({
  useLyrics: () => ({
    lyrics: [
      { time: 0, text: '第一行歌词', translation: '' },
      { time: 5, text: '第二行歌词', translation: '' },
    ],
    currentLine: 0,
  }),
}));
vi.mock('@/stores/playerSync', () => ({
  dispatchLyricAction: vi.fn(),
  setupSecondaryPlayerSync: () => () => {},
}));
vi.mock('@/stores/appearanceSync', () => ({ subscribeAppearance: () => () => {} }));
vi.mock('@/services/logger', () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock('@/utils/desktopLyricToggle', () => ({ toggleDesktopLyricFromPlayer: vi.fn() }));
vi.mock('@/components/ImmersiveLyricsOverlay', () => ({ ImmersiveLyricsOverlay: () => null }));
vi.mock('@/components/DownloadQualityButton', () => ({ DownloadQualityButton: () => null }));
vi.mock('@/components/SongAddMenuButton', () => ({
  SongAddMenuButton: () => {
    stateRefs.songAddRenders += 1;
    return null;
  },
}));
vi.mock('@/services/search/searchSuggestions', () => ({
  buildSearchSuggestions: () => [],
  fetchWySearchSuggestions: async () => [],
  mergeSearchSuggestions: () => [],
}));
vi.mock('@/services/search/searchHistory', () => ({ addSearchHistory: vi.fn() }));
vi.mock('@/services/updateService', () => ({ readAppVersion: vi.fn(async () => '1.2.1') }));
vi.mock('@/stores/customSourceStore', () => ({
  useCustomSourceStore: (select: (state: { featureEnabled: boolean; featureReady: boolean }) => unknown) =>
    select({ featureEnabled: true, featureReady: true }),
}));

vi.mock('@/stores/playerStore', async () => {
  const { create } = await import('zustand');
  const store = create(() => ({
    current: { id: 'track-1', source: 'wy', name: 'Test Song', singer: 'Tester', interval: 200 },
    status: 'playing',
    error: null,
    progress: 10,
    progressSampledAt: Date.now(),
    duration: 200,
    volume: 0.7,
    isMuted: false,
    playbackRate: 1,
    repeatMode: 'all',
    isShuffle: false,
    queue: [{ id: 'track-1', source: 'wy', name: 'Test Song', singer: 'Tester', interval: 200 }],
    togglePlay: vi.fn(),
    toggleMute: vi.fn(),
    setVolume: vi.fn(),
    next: vi.fn(),
    prev: vi.fn(),
    setPlayMode: vi.fn(),
    setProgress: stateRefs.setProgress,
    playQueue: stateRefs.playQueue,
    addToQueue: vi.fn(),
    playNext: vi.fn(),
    playbackNotice: null,
  }));
  return { usePlayerStore: store };
});

vi.mock('@/stores/sleepTimerStore', () => ({
  useSleepTimerStore: (select: (s: any) => unknown) =>
    select({
      mode: 'off',
      remainingSec: 0,
      remainingSongs: 0,
      startTimer: vi.fn(),
      startSongs: vi.fn(),
      cancel: vi.fn(),
    }),
}));

vi.mock('@/stores/discoveryStore', async () => {
  const { create } = await import('zustand');
  return {
    useDiscoveryStore: create(() => ({
      daily: [{ id: 'd1', source: 'wy', name: '日推歌曲', singer: '歌手A', albumName: '专辑A', interval: 180, img: '' }],
      dailyLoading: false,
      dailyError: null,
      dailyDate: '2026-12-16',
      dailyHistory: [],
      dailySelectedDate: null,
      initializeDaily: vi.fn(),
      refreshDaily: vi.fn(),
      selectDailyDate: vi.fn(),
      selectToday: vi.fn(),
    })),
  };
});

vi.mock('@/stores/wyAccountStore', async () => {
  const { create } = await import('zustand');
  return {
    useWyAccountStore: create(() => ({
      account: { userId: '1', nickname: '测试用户', avatarUrl: '' },
      isLoaded: true,
      playlists: [],
    })),
  };
});

vi.mock('@/stores/downloadStore', async () => {
  const { create } = await import('zustand');
  return {
    useDownloadStore: create(() => ({
      tasks: [
        {
          id: 'dl-1',
          music: { id: 's1', source: 'wy', name: '已下歌曲', singer: '歌手B' },
          fileName: 'song.flac',
          downloaded: 1024,
          total: 1024,
          status: 'completed',
          filePath: '/music/song.flac',
        },
      ],
      downloadDir: '/music',
      chooseDownloadDir: vi.fn(async () => null),
      clearCompleted: vi.fn(),
      cancelTask: vi.fn(),
      retryTask: vi.fn(),
      removeTask: vi.fn(),
      toLocalMusic: vi.fn((task: { id: string; music: Record<string, unknown> }) => ({
        ...task.music,
        id: `local:${task.id}`,
        source: 'local',
      })),
    })),
  };
});

import { PlayerBar } from '../src/components/PlayerBar';
import { Topbar } from '../src/components/Layout/Topbar';
import { LyricWindowView } from '../src/views/LyricWindowView';
import { DesktopLyricSettingsSection } from '../src/views/settings/DesktopLyricSettingsSection';
import { DailyRecommendView } from '../src/views/DailyRecommendView';
import { DownloadsView } from '../src/views/DownloadsView';
import { usePlaybackMirrorStore } from '../src/stores/playbackMirrorStore';
import { __resetSettingsStoreForTests } from '../src/stores/settingsStore';
import { seedSettings } from './helpers/settingsFixture';

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.clearAllMocks();
  stateRefs.songAddRenders = 0;
  stateRefs.interpolatedTime = 10;
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  __resetSettingsStoreForTests();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.querySelectorAll('.af-dialog-overlay, .af-immersive-lyrics, [data-test-overlay]').forEach((el) => el.remove());
  vi.unstubAllGlobals();
});

describe('Batch 2 Desktop P1: 帧隔离、玻璃对比度、CSS 修正、歌词与无障碍', () => {
  it('PlayerBar 高频进度更新只重渲染进度条子组件，不触发外层按钮重渲染', async () => {
    await act(async () => {
      root.render(<PlayerBar />);
    });
    expect(stateRefs.songAddRenders).toBe(1);

    await act(async () => {
      stateRefs.interpolatedTime = 11.5;
      stateRefs.progressListeners.forEach((fn) => fn());
    });
    await act(async () => {
      stateRefs.interpolatedTime = 12.75;
      stateRefs.progressListeners.forEach((fn) => fn());
    });

    expect(stateRefs.songAddRenders).toBe(1);
    const slider = host.querySelector<HTMLInputElement>('input.af-progress-input[aria-label="进度"]');
    expect(slider?.value).toBe('12.75');
  });

  it('theme.css 在亮暗主题声明 --af-popover-bg 且浮层消费它；样式表无畸形 multi-property transition', () => {
    const stylesDir = resolve(__dirname, '../src/styles');
    const themeCss = readFileSync(join(stylesDir, 'theme.css'), 'utf8');
    expect(themeCss).toMatch(/--af-popover-bg:\s*#ffffff/);
    expect(themeCss).toMatch(/--af-popover-bg:\s*#141816/);

    const playerCss = readFileSync(join(stylesDir, 'player.css'), 'utf8');
    expect(playerCss).toMatch(/\.af-immersive-popover[\s\S]*?background:\s*var\(--af-popover-bg\)/);
    expect(playerCss).not.toMatch(/\.af-immersive-controls\s+\.af-immersive-control-right\s*\{[^}]*pointer-events:\s*none/);

    const playlistsCss = readFileSync(join(stylesDir, 'playlists.css'), 'utf8');
    expect(playlistsCss).toMatch(/\.af-history-calendar[\s\S]*?background:\s*var\(--af-popover-bg\)/);

    const buttonsCss = readFileSync(join(stylesDir, 'buttons.css'), 'utf8');
    expect(buttonsCss).not.toContain('.af-section-action');

    const localCss = readFileSync(join(stylesDir, 'local-library-browser.css'), 'utf8');
    const baseHeaderIdx = localCss.indexOf('.af-local-header {');
    const containerHeaderIdx = localCss.indexOf('@container local-page (max-width: 620px)');
    expect(baseHeaderIdx).toBeGreaterThan(-1);
    expect(containerHeaderIdx).toBeGreaterThan(baseHeaderIdx);

    const settingsCss = readFileSync(join(stylesDir, 'settings.css'), 'utf8');
    expect(settingsCss).toContain('container: settings / inline-size');
    expect(settingsCss).toContain('@container settings (max-width: 560px)');

    // 检查所有 CSS 与 PersonalFmView 无漏写时长的逗号 transition 简写（如 `transition: a, b var(...)`）
    const malformed: string[] = [];
    const checkMalformedTransition = (label: string, source: string) => {
      for (const match of source.matchAll(/transition:\s*([^;]+);/g)) {
        const parts = match[1].split(',').map((s) => s.trim()).filter(Boolean);
        if (parts.length > 1 && parts.some((part) => !/\s/.test(part))) {
          malformed.push(`${label}: ${match[0].trim()}`);
        }
      }
    };
    for (const file of readdirSync(stylesDir)) {
      if (file.endsWith('.css')) checkMalformedTransition(file, readFileSync(join(stylesDir, file), 'utf8'));
    }
    checkMalformedTransition('PersonalFmView.tsx', readFileSync(resolve(__dirname, '../src/views/PersonalFmView.tsx'), 'utf8'));
    expect(malformed).toEqual([]);
  });

  it('LyricWindowView 标准 LRC 行消费 --af-lyric-unplayed-color 且所有工具栏按钮带 aria-label', async () => {
    seedSettings({
      lyricFontSize: 26,
      lyricLineGap: 8,
      lyricMaxLineNum: 2,
      lyricNextLineScale: 0.72,
      lyricUnplayedColor: '#334455',
      lyricActiveColor: '#11aa66',
      lyricActiveColorFollowsAccent: false,
      lyricNextColor: '#8899aa',
    });
    usePlaybackMirrorStore.setState({
      current: { id: 'm1', source: 'wy', name: '镜面曲', singer: '歌手', interval: 180 },
      status: 'playing',
      progress: 2,
      progressSampledAt: Date.now(),
      duration: 180,
      playbackRate: 1,
    });

    await act(async () => {
      root.render(<LyricWindowView />);
    });

    const currentLineEl = host.querySelector<HTMLElement>('.af-lyric-line-now');
    expect(currentLineEl).not.toBeNull();
    expect(currentLineEl?.style.getPropertyValue('--af-lyric-unplayed-color')).toBe('#334455');

    const toolbarButtons = Array.from(host.querySelectorAll<HTMLButtonElement>('.af-lyric-tools button'));
    expect(toolbarButtons.length).toBeGreaterThanOrEqual(8);
    for (const btn of toolbarButtons) {
      expect(btn.getAttribute('aria-label')?.trim()).toBeTruthy();
    }
  });

  it('DesktopLyricSettingsSection 修正悬停隐藏文案并为下一行大小滑块绑定可见 label', async () => {
    seedSettings({ lyricNextLineScale: 0.72, lyricHoverHide: false });
    await act(async () => {
      root.render(<DesktopLyricSettingsSection />);
    });

    expect(host.textContent).toContain('鼠标悬停在歌词窗口上时淡化隐藏');
    expect(host.textContent).not.toContain('鼠标不在歌词窗口上时淡化隐藏');

    const layoutTab = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
      .find((tab) => tab.textContent === '排版');
    await act(async () => {
      layoutTab!.click();
    });

    const nextScaleLabel = Array.from(host.querySelectorAll<HTMLLabelElement>('label'))
      .find((l) => l.textContent?.trim() === '下一行大小');
    expect(nextScaleLabel).toBeDefined();
    expect(nextScaleLabel!.control).toBeInstanceOf(HTMLInputElement);
    expect((nextScaleLabel!.control as HTMLInputElement).closest('.af-lyric-setting-row')).toBeNull();
  });

  it('DailyRecommendView 缺封面显示图标而非文字且歌曲行支持 Enter/Space 键盘播放', async () => {
    await act(async () => {
      root.render(
        <MemoryRouter>
          <DailyRecommendView />
        </MemoryRouter>,
      );
    });

    const row = host.querySelector<HTMLElement>('.af-song-list-row');
    expect(row).not.toBeNull();
    expect(row?.getAttribute('role')).toBe('button');
    expect(row?.getAttribute('tabindex')).toBe('0');
    expect(row?.textContent).not.toContain('暂无封面');
    expect(row?.querySelector('.af-song-cover svg')).not.toBeNull();

    await act(async () => {
      row!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    expect(stateRefs.playQueue).toHaveBeenCalledTimes(1);
  });

  it('Topbar Ctrl+K 在存在弹窗或沉浸式浮层时退避，不抢占焦点', async () => {
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/']}>
          <Topbar />
        </MemoryRouter>,
      );
    });

    const searchInput = host.querySelector<HTMLInputElement>('.af-topbar-search-input');
    expect(searchInput).not.toBeNull();

    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('data-test-overlay', '1');
    document.body.appendChild(dialog);

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }));
    });
    expect(document.activeElement).not.toBe(searchInput);

    dialog.remove();
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }));
    });
    expect(document.activeElement).toBe(searchInput);
  });

  it('DownloadsView 行操作图标按钮全部提供无障碍名称', async () => {
    await act(async () => {
      root.render(
        <MemoryRouter>
          <DownloadsView />
        </MemoryRouter>,
      );
    });

    const buttons = Array.from(host.querySelectorAll<HTMLButtonElement>('.af-download-actions button'));
    expect(buttons.length).toBeGreaterThanOrEqual(2);
    for (const btn of buttons) {
      expect(btn.getAttribute('aria-label')?.trim()).toBeTruthy();
    }
  });
});
