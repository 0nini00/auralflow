// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => {
  if (typeof window !== 'undefined' && typeof window.matchMedia !== 'function') {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    });
  }
  return {
    search: vi.fn(),
    getAudioInfo: vi.fn(),
    loadSettings: vi.fn(),
    patchSettings: vi.fn(),
  };
});

vi.mock('@lx/tauri-bridge', () => ({
  getAudioInfo: api.getAudioInfo,
  loadSettings: api.loadSettings,
  patchSettings: api.patchSettings,
  debugLog: vi.fn(),
  getSongCacheStats: vi.fn(async () => ({ audioCacheSize: 0, coverCacheSize: 0 })),
  getDownloadDir: vi.fn(async () => ''),
  isLyricWindowOpen: vi.fn(async () => false),
  setLyricWindowPinned: vi.fn(),
}));
vi.mock('@/services/sources', () => ({
  registry: { get: (id: string) => ({ id, supportedSearchTypes: ['song'], search: api.search }) },
}));
vi.mock('@/services/search/searchSuggestions', () => ({
  buildSearchSuggestions: () => [],
  fetchWySearchSuggestions: async () => [],
  mergeSearchSuggestions: () => [],
  recordSearchKeyword: vi.fn(),
}));
vi.mock('@/components/SongAddMenuButton', () => ({ SongAddMenuButton: () => null }));
vi.mock('@/components/DownloadQualityButton', () => ({ DownloadQualityButton: () => null }));
vi.mock('@/components/VariantPickerButton', () => ({ VariantPickerButton: () => null }));
vi.mock('@/stores/playerStore', () => ({
  usePlayerStore: (select: (state: any) => unknown) => select({
    playQueue: vi.fn(),
    current: null,
    status: 'idle',
    fmMode: false,
    enterFmMode: vi.fn(),
    next: vi.fn(),
    togglePlay: vi.fn(),
  }),
}));
vi.mock('@/stores/libraryPersistence', async () => ({
  createLibraryStore: (await import('zustand')).create,
  attachLibraryPersistence: vi.fn(() => ({ ready: Promise.resolve(), loadError: null, flush: vi.fn(async () => {}) })),
}));
vi.mock('@/stores/wyAccountStore', async () => {
  const { create } = await import('zustand');
  return {
    useWyAccountStore: create(() => ({
      account: null,
      playlists: [],
      isLoading: false,
      isLoaded: true,
      error: '',
      load: vi.fn(),
      logout: vi.fn(),
      refreshPlaylists: vi.fn(),
      preloadPlaylistSongs: vi.fn(),
    })),
  };
});
vi.mock('@/stores/discoveryStore', async () => {
  const { create } = await import('zustand');
  return {
    useDiscoveryStore: create(() => ({
      daily: [],
      dailyLoading: false,
      dailyError: null,
      dailyDates: [],
      dailyActiveDate: null,
      dailyDate: '',
      dailyHistory: [],
      dailySelectedDate: null,
      initializeDaily: vi.fn(),
      refreshDaily: vi.fn(),
      selectToday: vi.fn(),
      loadDaily: vi.fn(),
      loadDailyDates: vi.fn(),
      selectDailyDate: vi.fn(),
      fmQueue: [],
      fmIndex: 0,
      fmLoading: false,
      fmError: null,
      loadFm: vi.fn(),
      fmReset: vi.fn(),
      fmNext: vi.fn(),
      fmDislike: vi.fn(),
      fmTrash: vi.fn(),
    })),
  };
});
vi.mock('@/stores/cloudDriveStore', async () => {
  const { create } = await import('zustand');
  return {
    useCloudDriveStore: create(() => ({
      songs: [],
      loading: false,
      error: null,
      hasMore: false,
      totalCount: 0,
      usedBytes: 0,
      maxBytes: 0,
      count: 0,
      loaded: false,
      loadingMore: false,
      initialize: vi.fn(),
      refresh: vi.fn(),
      load: vi.fn(),
      loadMore: vi.fn(),
      deleteSong: vi.fn(),
      reset: vi.fn(),
    })),
  };
});
vi.mock('@/stores/libraryStore', () => ({
  useLibraryStore: (select: (state: any) => unknown) => select({ updateSong: vi.fn(), localSongs: [] }),
}));
vi.mock('@/services/sources/sourceService', () => ({ getSource: vi.fn() }));
vi.mock('@/services/playlistLinkImportService', () => ({ fetchPlaylistSongsFromLink: vi.fn() }));
vi.mock('@/services/playlistTransferService', () => ({ exportPlaylists: vi.fn(), importPlaylists: vi.fn() }));
vi.mock('@/components/ui/ConfirmDialog', () => ({ confirmAction: vi.fn(async () => true) }));

import { useUiStore } from '../src/stores/uiStore';
import { DailyRecommendView } from '../src/views/DailyRecommendView';
import { PersonalFmView } from '../src/views/PersonalFmView';
import { CloudDriveView } from '../src/views/CloudDriveView';
import { SearchView } from '../src/views/SearchView';
import { MetadataEditModal } from '../src/components/MetadataEditModal';
import { PlaylistsView } from '../src/views/PlaylistsView';
import { SettingsView } from '../src/views/SettingsView';
import { seedSettings } from './helpers/settingsFixture';
import { __resetSettingsStoreForTests } from '../src/stores/settingsStore';
import type { LocalSong } from '../src/services/localMusicService';

let root: Root;
let host: HTMLDivElement;
let lastLocation = '';

function LocationSpy() {
  const loc = useLocation();
  lastLocation = `${loc.pathname}${loc.search}`;
  return null;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  api.search.mockResolvedValue({ songs: [], hasMore: false });
  api.getAudioInfo.mockResolvedValue({ lyrics: '' });
  __resetSettingsStoreForTests();
  seedSettings({});
  useUiStore.setState({ nowPlayingOpen: false } as any);
  if ('closeWyLoginModal' in useUiStore.getState()) {
    (useUiStore.getState() as any).closeWyLoginModal();
  }
  document.body.innerHTML = '<div id="root"></div>';
  host = document.getElementById('root') as HTMLDivElement;
  root = createRoot(host);
  lastLocation = '';
});

afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

describe('D-P0-4: 去登录直接唤起登录弹窗且设置页提供账号入口', () => {
  it.each([
    ['DailyRecommendView', <DailyRecommendView />, '/daily'],
    ['PersonalFmView', <PersonalFmView />, '/fm'],
    ['CloudDriveView', <CloudDriveView />, '/cloud'],
  ])('%s 点击去登录直接打开登录弹窗而非跳转到 /settings', async (_name, element, initialPath) => {
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={[initialPath]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
          {element}
          <LocationSpy />
        </MemoryRouter>,
      );
    });
    const loginBtn = [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === '去登录');
    expect(loginBtn).toBeDefined();
    act(() => loginBtn!.click());

    expect((useUiStore.getState() as any).wyLoginModalOpen).toBe(true);
    expect(lastLocation).toBe(initialPath);
  });

  it('SettingsView 提供账号分类并可打开登录弹窗', async () => {
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/settings']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
          <SettingsView />
        </MemoryRouter>,
      );
    });
    const accountTab = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((t) =>
      t.textContent?.includes('账号'),
    );
    expect(accountTab).toBeDefined();
    act(() => accountTab!.click());
    const loginBtn = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('登录网易云'));
    expect(loginBtn).toBeDefined();
    act(() => loginBtn!.click());
    expect((useUiStore.getState() as any).wyLoginModalOpen).toBe(true);
  });
});

describe('D-P0-5 & D-P0-6: CSS 窄容器行操作与 Toast/弹窗层级', () => {
  it('窄容器 songlist 不再隐藏非末位操作按钮', () => {
    const css = readFileSync(resolve(__dirname, '../src/styles/playlists.css'), 'utf8');
    expect(css).not.toMatch(/\.af-action-btn:not\(:last-child\)\s*\{\s*display:\s*none/);
  });

  it('Toast 层级令牌 --af-z-toast 高于沉浸页，toast.css 引用该令牌', () => {
    const themeCss = readFileSync(resolve(__dirname, '../src/styles/theme.css'), 'utf8');
    const toastCss = readFileSync(resolve(__dirname, '../src/styles/toast.css'), 'utf8');
    const immersiveZ = Number(themeCss.match(/--af-z-immersive:\s*(\d+)/)?.[1]);
    const toastZ = Number(themeCss.match(/--af-z-toast:\s*(\d+)/)?.[1]);
    expect(toastZ).toBeGreaterThan(immersiveZ);
    expect(toastCss).toContain('z-index: var(--af-z-toast)');
  });

  it('MetadataEditModal 与 PlaylistsView 的弹窗均 portal 到 document.body（不在 #root 内）', async () => {
    const song = {
      id: 'local-1', path: 'C:\\a.mp3', title: 'Song', artist: 'Artist', album: 'Album',
      duration: 120, format: 'mp3', size: 100, isLocal: true, url: 'asset://a',
    } as LocalSong;
    await act(async () => {
      root.render(<MetadataEditModal song={song} onClose={vi.fn()} />);
    });
    const metaOverlay = document.querySelector('.af-dialog-overlay');
    expect(metaOverlay).not.toBeNull();
    expect(metaOverlay!.parentElement).toBe(document.body);
    expect(host.querySelector('.af-dialog-overlay')).toBeNull();

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/playlists']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
          <PlaylistsView />
        </MemoryRouter>,
      );
    });
    const createBtn = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('新建') || b.textContent?.includes('创建'));
    expect(createBtn).toBeDefined();
    act(() => createBtn!.click());
    const createOverlay = document.querySelector('.af-dialog-overlay');
    expect(createOverlay).not.toBeNull();
    expect(createOverlay!.parentElement).toBe(document.body);
    expect(host.querySelector('.af-dialog-overlay')).toBeNull();
  });

  it('ConfirmDialog 挂载 .af-confirm-overlay，且其样式层级压过沉浸页', async () => {
    const { confirmAction } = await vi.importActual<typeof import('../src/components/ui/ConfirmDialog')>('../src/components/ui/ConfirmDialog');
    const playlistsCss = readFileSync(resolve(__dirname, '../src/styles/playlists.css'), 'utf8');
    expect(playlistsCss).toMatch(/\.af-dialog-overlay\.af-confirm-overlay\s*\{[^}]*z-index:\s*calc\(var\(--af-z-immersive\)\s*\+\s*10\)/);

    let pending: Promise<boolean>;
    await act(async () => {
      pending = confirmAction({ title: '清空播放队列', message: '确认清空？', confirmLabel: '清空', danger: true });
    });
    const confirmOverlay = document.body.querySelector('.af-dialog-overlay.af-confirm-overlay');
    expect(confirmOverlay).not.toBeNull();
    const cancelBtn = Array.from(confirmOverlay!.querySelectorAll<HTMLButtonElement>('button'))
      .find((b) => b.textContent === '取消')!;
    await act(async () => { cancelBtn.click(); });
    expect(await pending!).toBe(false);
  });
});

describe('D-P0-7: 搜索框直接粘贴歌单链接可直达歌单详情', () => {
  it('在 SearchView 提交网易云 / QQ 音乐歌单链接直接导航到歌单详情，且不误伤纯数字歌名', async () => {
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/search']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
          <SearchView />
          <LocationSpy />
        </MemoryRouter>,
      );
    });
    const input = host.querySelector<HTMLInputElement>('#search-input')!;
    const form = host.querySelector<HTMLFormElement>('form[role="search"]')!;

    const setInput = (value: string) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    };

    await act(async () => {
      setInput('https://music.163.com/#/playlist?id=123456');
    });
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(lastLocation).toBe('/playlist/123456?source=wy');
    expect(api.search).not.toHaveBeenCalled();

    await act(async () => {
      setInput('https://y.qq.com/n/ryqq/playlist/987654');
    });
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(lastLocation).toBe('/playlist/987654?source=tx');
    expect(api.search).not.toHaveBeenCalled();

    // 纯数字歌名（例如 1973）必须走普通搜索，不能被当成歌单链接劫持
    await act(async () => {
      root.render(
        <MemoryRouter key="numeric" initialEntries={['/search']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
          <SearchView />
          <LocationSpy />
        </MemoryRouter>,
      );
    });
    const numericInput = host.querySelector<HTMLInputElement>('#search-input')!;
    const numericForm = host.querySelector<HTMLFormElement>('form[role="search"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(numericInput, '1973');
      numericInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      numericForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(lastLocation).toBe('/search?q=1973');
    expect(api.search).toHaveBeenCalled();
  });
});
