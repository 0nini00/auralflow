import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { MemoryRouter, Route, Routes, useNavigate, type NavigateFunction } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MusicInfo, SearchType } from '@lx/core';
import { SearchView } from '../src/views/SearchView';
import { PersonalFmView } from '../src/views/PersonalFmView';
import { PlaylistDetailView } from '../src/views/PlaylistDetailView';
import { useWyAccountStore } from '../src/stores/wyAccountStore';
import { useDiscoveryStore } from '../src/stores/discoveryStore';
import { usePlayerStore } from '../src/stores/playerStore';
import { usePlaylistStore } from '../src/stores/playlistStore';
import { searchResultCache } from '../src/services/search/searchResultCache';

const api = vi.hoisted(() => ({
  wySearch: vi.fn(), txSearch: vi.fn(), remote: vi.fn(), fm: vi.fn(),
  accountSongs: vi.fn(), accountRefresh: vi.fn(), subscribe: vi.fn(), remove: vi.fn(),
  deletePlaylist: vi.fn(), confirm: vi.fn(),
}));
vi.mock('@/components/ui/ConfirmDialog', () => ({ confirmAction: api.confirm }));
vi.mock('@/services/sources', () => ({ registry: { get: (source: string) => ({
  id: source,
  supportedSearchTypes: ['song', 'playlist', 'singer', 'album'],
  search: source === 'wy' ? api.wySearch : api.txSearch,
}) } }));
vi.mock('@/services/sources/sourceService', () => ({ getSource: () => ({ getPlaylistDetail: api.remote }) }));
vi.mock('@/services/search/searchSuggestions', () => ({
  buildSearchSuggestions: () => [], fetchWySearchSuggestions: async () => [],
  mergeSearchSuggestions: () => [], recordSearchKeyword: vi.fn(),
}));
vi.mock('@/components/SongAddMenuButton', () => ({ SongAddMenuButton: () => null, SongAddMenu: () => null }));
vi.mock('@/components/DownloadQualityButton', () => ({ DownloadQualityButton: () => null, DownloadQualityMenu: () => null }));
vi.mock('@/components/VirtualList', () => ({ VirtualList: ({ items, renderItem }: any) => <>{items.map((item: MusicInfo, index: number) => <div key={`${item.source}:${item.id}`}>{renderItem(item, index)}</div>)}</> }));
vi.mock('@/stores/wyAccountStore', async () => {
  const { create } = await import('zustand');
  return { useWyAccountStore: create(() => ({ account: null, isLoaded: true, playlists: [],
    getPlaylistSongs: api.accountSongs, refreshPlaylistSongs: api.accountRefresh,
    setSubscribed: api.subscribe, removeTracks: api.remove, deletePlaylist: api.deletePlaylist,
  })) };
});
vi.mock('@/stores/playerStore', async () => {
  const { create } = await import('zustand');
  return { usePlayerStore: create(() => ({ current: null, status: 'paused', fmMode: false,
    playQueue: vi.fn(async () => {}), playNext: vi.fn(), play: vi.fn(async () => {}),
    pause: vi.fn(), resume: vi.fn(), enterFmMode: vi.fn(),
  })) };
});
vi.mock('@/stores/playlistStore', async () => {
  const { create } = await import('zustand');
  return { usePlaylistStore: create(() => ({ playlists: [], removeSongFromPlaylist: vi.fn(),
    importPlaylist: vi.fn(() => ({ id: 'imported' })), updatePlaylistCover: vi.fn(),
  })) };
});
vi.mock('@/stores/favoritesStore', async () => {
  const { create } = await import('zustand');
  return { useFavoritesStore: create(() => ({ favorites: [], removeFavorite: vi.fn() })) };
});
vi.mock('@/stores/discoveryStore', async () => {
  const { create } = await import('zustand');
  const { createPersonalFmQueueController } = await import('../src/services/personalFmQueue');
  return { useDiscoveryStore: create((set: any, get: any) => {
    const controller = createPersonalFmQueueController({ getState: get, setState: set,
      fetchTracks: api.fm, trashTrack: vi.fn(async () => {}),
    });
    return { fmQueue: [], fmIndex: 0, fmLoading: false, fmPrefetching: false, fmError: '',
      loadFm: controller.load, fmNext: controller.next, fmReset: controller.reset, fmDislike: controller.dislike,
    };
  }) };
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const song = (id: string): MusicInfo => ({ id, source: 'wy', name: id, singer: 'Artist', interval: 120 } as MusicInfo);
const account = (uid: string) => ({ uid, nickname: uid } as any);
let renderer: ReactTestRenderer | undefined;
let navigate: NavigateFunction;
function Navigation() { navigate = useNavigate(); return null; }
async function mount(path: string) {
  await act(async () => { renderer = create(<MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
    <Navigation /><Routes>
      <Route path="/search" element={<SearchView />} />
      <Route path="/fm" element={<PersonalFmView />} />
      <Route path="/playlist/:id" element={<PlaylistDetailView />} />
      <Route path="/playlists" element={<h1>歌单列表</h1>} />
    </Routes>
  </MemoryRouter>); });
}
function text(node: ReactTestInstance): string {
  if (node.type === 'style' || node.type === 'svg') return '';
  return node.children.map(child => typeof child === 'string' ? child : text(child)).join('');
}
const page = () => text(renderer!.root);
function button(label: string) {
  return renderer!.root.findAllByType('button').find(node => text(node).trim() === label)!;
}
async function click(label: string) { await act(async () => { button(label).props.onClick(); }); }
async function tab(label: string) {
  await act(async () => { renderer!.root.findAllByProps({ role: 'tab' }).find(node => text(node).startsWith(label))!.props.onClick(); });
}
async function go(path: string) { await act(async () => { navigate(path); }); }
beforeEach(() => {
  vi.clearAllMocks();
  const storage = { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() };
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('window', { localStorage: storage, setTimeout, clearTimeout });
  searchResultCache.clear();
  api.wySearch.mockReset().mockResolvedValue({});
  api.txSearch.mockReset().mockResolvedValue({});
  api.remote.mockReset().mockResolvedValue([]);
  api.accountSongs.mockReset().mockResolvedValue([]);
  api.accountRefresh.mockReset().mockResolvedValue([]);
  api.deletePlaylist.mockReset().mockResolvedValue(undefined);
  api.confirm.mockReset().mockResolvedValue(true);
  api.fm.mockReset().mockImplementation(() => new Promise(() => {}));
  useWyAccountStore.setState({ account: account('user-A'), isLoaded: true, playlists: [
    { id: 'owned', name: 'Owned playlist', subscribed: false, creator: { userId: 'user-A', nickname: 'A' } },
  ] as any });
  usePlaylistStore.setState({ playlists: [{ id: 'local', name: 'Local playlist', songs: [song('Local-song')], createdAt: 0, updatedAt: 0 }] as any });
  usePlayerStore.setState({ current: song('External-song'), status: 'paused', fmMode: false });
  useDiscoveryStore.getState().fmReset();
});
afterEach(() => { act(() => renderer?.unmount()); renderer = undefined; vi.unstubAllGlobals(); });

describe('搜索分类的成功、警告、空和失败', () => {
  it('另一分类失败不挡成功单曲，失败分类不能伪装为空，重试恢复', async () => {
    const songs = deferred<any>(), albums = deferred<any>();
    api.wySearch.mockImplementation((_q, type: SearchType) => type === 'song' ? songs.promise : type === 'album' ? albums.promise : Promise.resolve({}));
    api.txSearch.mockImplementation((_q, type: SearchType) => type === 'album' ? albums.promise : Promise.resolve({}));
    await mount('/search?q=alpha');
    await act(async () => { songs.resolve({ songs: [song('Success-song')] }); albums.reject(new Error('album unavailable')); });
    expect(page()).toContain('Success-song');
    // 来源失败不再向用户展示（只记日志），但**失败分类不能伪装为空**：
    // 切到专辑页时既不能显示「没有找到专辑」，也不能显示错误文本。
    expect(page()).not.toContain('album unavailable');
    await tab('专辑');
    expect(page()).not.toContain('没有找到专辑');
    expect(page()).not.toContain('album unavailable');
    api.wySearch.mockImplementation(async (_q, type) => type === 'album' ? { albums: [{ id: 'album', name: 'Recovered-album', source: 'wy' }] } : {});
    api.txSearch.mockResolvedValue({});
    // 提示条已隐藏，但「加载更多专辑」现在也充当重试入口（canLoadMore 把 error 计入），
    // 所以失败分类可以直接从界面恢复，不必重新搜索。
    await click('加载更多专辑');
    expect(page()).toContain('Recovered-album');
    expect(page()).not.toContain('album unavailable');
  });

  it('同分类部分音源失败仍呈现成功结果，不伪装为空', async () => {
    api.wySearch.mockImplementation(async (_q, type) => type === 'song' ? { songs: [song('Wy-success')] } : {});
    api.txSearch.mockImplementation(async (_q, type) => { if (type === 'song') throw new Error('tx unavailable'); return {}; });
    await mount('/search?q=alpha');
    expect(page()).toContain('Wy-success');
    expect(page()).not.toContain('tx unavailable');
    await tab('专辑');
    // 专辑页两个来源都成功返回空 → 正常的「没有找到」
    expect(page()).toContain('没有找到专辑');
    expect(page()).not.toContain('tx unavailable');
  });

  it('有成功空响应时，部分失败不能展示为完整无结果', async () => {
    api.wySearch.mockImplementation(async (_q, type) => { if (type === 'song') throw new Error('wy failed'); return {}; });
    await mount('/search?q=alpha');
    // 关键不变量：wy 失败 + tx 空响应 ≠ 「没找到」。提示条已隐藏，
    // 所以这里断言的是「不谎报」——既不显示错误文本，也不显示空状态。
    expect(page()).not.toContain('没有找到相关内容');
    expect(page()).not.toContain('wy failed');
  });

  it('全部成功但为空才展示无结果；全部失败不谎报为空', async () => {
    await mount('/search?q=empty');
    expect(page()).toContain('没有找到相关内容');
    expect(button('修改关键词')).toBeDefined();
    api.wySearch.mockRejectedValue(new Error('offline'));
    api.txSearch.mockRejectedValue(new Error('offline'));
    await go('/search?q=failed');
    // 全部失败时提示条已隐藏：不能显示「没有找到相关内容」（那是谎报），
    // 也不能显示错误文本。界面宁可空白，也不给用户错误的信息。
    expect(page()).not.toContain('没有找到相关内容');
    expect(page()).not.toContain('搜索失败');
    expect(page()).not.toContain('offline');
  });
});

describe('搜索请求和缓存身份', () => {
  it('慢分类和慢来源未完成时，快来源的单曲立即可见', async () => {
    const slow = deferred<any>();
    api.wySearch.mockImplementation(async (_q, type) => type === 'song' ? { songs: [song('Fast-song')], hasMore: false } : slow.promise);
    api.txSearch.mockImplementation(() => slow.promise);
    await mount('/search?q=progressive');
    expect(page()).toContain('Fast-song');
    await act(async () => { slow.resolve({}); });
  });

  it('只重试当前分类失败的来源，已成功结果不清空、不重发', async () => {
    api.wySearch.mockImplementation(async (_q, type) => type === 'song' ? { songs: [song('Kept-result')], hasMore: false } : {});
    api.txSearch.mockImplementation(async (_q, type) => {
      if (type === 'song') throw new Error('QQ song failed');
      if (type === 'album') throw new Error('QQ album failed');
      return {};
    });
    await mount('/search?q=retry');
    await tab('单曲');
    const recovered = deferred<any>();
    api.txSearch.mockImplementation((_q, type) => type === 'song' ? recovered.promise : Promise.resolve({}));
    api.wySearch.mockClear();
    api.txSearch.mockClear();
    // 提示条已隐藏，但「加载更多」现在也充当重试入口（canLoadMore 把 error 计入）。
    await click('加载更多单曲');
    expect(page()).toContain('Kept-result');
    // wy 已成功且 hasMore: false → 不重发；tx 失败 → 只重试它。
    expect(api.wySearch).not.toHaveBeenCalled();
    expect(api.txSearch).toHaveBeenCalledExactlyOnceWith('retry', 'song', 1);
    await act(async () => { recovered.resolve({ songs: [song('Recovered-result')], hasMore: false }); });
    expect(page()).toContain('Recovered-result');
    await tab('专辑');
    // 专辑页两个来源都失败：不能显示错误文本（已隐藏）。
    expect(page()).not.toContain('QQ album failed');
  });

  it('加载更多发送下一页，去重追加结果且不重查其他分类', async () => {
    api.wySearch.mockImplementation(async (_q, type, pageNumber) => type === 'song'
      ? { songs: pageNumber === 1 ? [song('Page-one')] : [song('Page-one'), song('Page-two')], hasMore: pageNumber === 1 }
      : {});
    await mount('/search?q=paging');
    await tab('单曲');
    api.wySearch.mockClear();
    api.txSearch.mockClear();
    await click('加载更多单曲');
    expect(api.wySearch).toHaveBeenCalledExactlyOnceWith('paging', 'song', 2);
    expect(api.txSearch).not.toHaveBeenCalled();
    expect(page()).toContain('Page-one');
    expect(page()).toContain('Page-two');
    expect(renderer!.root.findAllByProps({ className: 'af-result-title' }).map(text)).toEqual(['Page-one', 'Page-two']);
    expect(button('加载更多单曲')).toBeUndefined();
  });

  it('缓存恢复已加载页，继续请求下一页；TTL 到期重新请求第一页', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1000);
    api.wySearch.mockImplementation(async (q, type, pageNumber) => type === 'song'
      ? { songs: [song(`${q}-${pageNumber}`)], hasMore: true }
      : {});
    try {
      await mount('/search?q=alpha');
      await tab('单曲');
      await click('加载更多单曲');
      await go('/search?q=beta');
      api.wySearch.mockClear();
      await go('/search?q=alpha');
      expect(api.wySearch).not.toHaveBeenCalled();
      expect(page()).toContain('alpha-1');
      expect(page()).toContain('alpha-2');
      await click('加载更多单曲');
      expect(api.wySearch).toHaveBeenCalledExactlyOnceWith('alpha', 'song', 3);
      await go('/search?q=beta');
      now.mockReturnValue(1000 + 5 * 60 * 1000);
      api.wySearch.mockClear();
      await go('/search?q=alpha');
      expect(api.wySearch).toHaveBeenCalledWith('alpha', 'song', 1);
      expect(page()).not.toContain('alpha-3');
    } finally {
      now.mockRestore();
    }
  });

  it('下一页失败保留第一页，「加载更多」仍可重试且不重发成功来源', async () => {
    api.wySearch.mockImplementation(async (_q, type, pageNumber) => {
      if (type !== 'song') return {};
      if (pageNumber === 2) throw new Error('page two failed');
      return { songs: [song('Kept-first-page')], hasMore: true };
    });
    await mount('/search?q=paging-error');
    await tab('单曲');
    await click('加载更多单曲');
    // 第一页必须保留（失败不清空已成功结果）。
    expect(page()).toContain('Kept-first-page');
    // 错误文本已隐藏（提示条已移除）。
    expect(page()).not.toContain('page two failed');
    // 提示条没了之后，「加载更多」是唯一的恢复入口：canLoadMore 把 error 状态也计入，
    // 所以按钮仍在，点它会同时走 loadMore（ready && hasMore）与 retry（error）。
    expect(button('加载更多单曲')).toBeDefined();
    api.wySearch.mockClear().mockResolvedValue({ songs: [song('Recovered-second-page')], hasMore: false });
    api.txSearch.mockClear();
    await click('加载更多单曲');
    // 只重试失败的那一页，不重发已成功的来源。
    expect(api.wySearch).toHaveBeenCalledExactlyOnceWith('paging-error', 'song', 2);
    expect(api.txSearch).not.toHaveBeenCalled();
    expect(page()).toContain('Kept-first-page');
    expect(page()).toContain('Recovered-second-page');
  });

  it('关键词切换后旧分页成功不得污染新关键词或缓存', async () => {
    const oldPage = deferred<any>();
    api.wySearch.mockImplementation((q, type, pageNumber) => type !== 'song' ? Promise.resolve({})
      : q === 'old' && pageNumber === 2 ? oldPage.promise
      : Promise.resolve({ songs: [song(`${q}-${pageNumber}`)], hasMore: true }));
    await mount('/search?q=old');
    await tab('单曲');
    await click('加载更多单曲');
    await go('/search?q=new');
    await act(async () => { oldPage.resolve({ songs: [song('Old-page-late')], hasMore: false }); });
    expect(page()).toContain('new-1');
    expect(page()).not.toContain('Old-page-late');
    await go('/search?q=old');
    expect(page()).toContain('old-1');
    expect(page()).not.toContain('Old-page-late');
    expect(button('加载更多单曲')).toBeDefined();
  });

  it('部分成功的分类状态随结果缓存恢复，不向用户展示警告文本', async () => {
    api.wySearch.mockImplementation(async (q, type) => q === 'alpha' && type === 'song' ? { songs: [song('Cached-song')] } : {});
    api.txSearch.mockImplementation(async (q, type) => { if (q === 'alpha' && type === 'song') throw new Error('cached warning'); return {}; });
    await mount('/search?q=alpha');
    await tab('单曲');
    await go('/search?q=beta');
    const requests = api.wySearch.mock.calls.length;
    await go('/search?q=alpha');
    // 缓存命中：不重新请求（失败状态随结果一起缓存）。
    expect(api.wySearch).toHaveBeenCalledTimes(requests);
    expect(page()).toContain('Cached-song');
    // 警告文本已隐藏（原先断言它必须显示）。
    expect(page()).not.toContain('cached warning');
    expect(renderer!.root.findAllByProps({ role: 'tab', 'aria-selected': true }).map(text)).toEqual(['单曲']);
  });

  it('迟到的旧搜索失败不覆盖新关键词成功结果', async () => {
    const old = deferred<any>();
    api.wySearch.mockImplementation((q, type) => q === 'old' ? old.promise : Promise.resolve(type === 'song' ? { songs: [song('New-song')] } : {}));
    api.txSearch.mockImplementation((q) => q === 'old' ? old.promise : Promise.resolve({}));
    await mount('/search?q=old');
    await go('/search?q=new');
    await act(async () => { old.reject(new Error('old search failed')); });
    expect(page()).toContain('New-song');
    expect(page()).not.toContain('old search failed');
  });
});

describe('FM 初始化请求生命周期', () => {
  it.each(['empty', 'failed'] as const)('%s 结束后不自动循环，显式重试可重新发起', async (outcome) => {
    const first = deferred<MusicInfo[]>();
    api.fm.mockImplementationOnce(() => first.promise);
    await mount('/fm');
    expect(api.fm).toHaveBeenCalledTimes(1);
    await act(async () => { outcome === 'empty' ? first.resolve([]) : first.reject(new Error('FM offline')); });
    expect(api.fm).toHaveBeenCalledTimes(1);
    expect(page()).not.toContain('正在为你挑选歌曲');
    expect(page()).toContain(outcome === 'empty' ? '暂无推荐' : 'FM offline');
    await click('重试');
    expect(api.fm).toHaveBeenCalledTimes(2);
  });

  it('同 uid 更新不重启，账号改变可使旧请求失效并初始化新账号', async () => {
    const first = deferred<MusicInfo[]>(), second = deferred<MusicInfo[]>();
    api.fm.mockImplementationOnce(() => first.promise).mockImplementationOnce(() => second.promise);
    await mount('/fm');
    await act(async () => { useWyAccountStore.setState({ account: account('user-A') }); });
    expect(api.fm).toHaveBeenCalledTimes(1);
    await act(async () => { useWyAccountStore.setState({ account: account('user-B') }); });
    expect(api.fm).toHaveBeenCalledTimes(2);
    await act(async () => { second.resolve([song('B-fm')]); first.resolve([song('A-fm')]); });
    expect(useDiscoveryStore.getState().fmQueue.map(track => track.id)).toEqual(['B-fm']);
    expect(usePlayerStore.getState().play).not.toHaveBeenCalled();
  });

  it('等待账号加载，登出使请求失效，再登录可以重新初始化', async () => {
    const pending = deferred<MusicInfo[]>();
    api.fm.mockImplementationOnce(() => pending.promise);
    useWyAccountStore.setState({ isLoaded: false });
    await mount('/fm');
    expect(api.fm).not.toHaveBeenCalled();
    await act(async () => { useWyAccountStore.setState({ isLoaded: true }); });
    expect(api.fm).toHaveBeenCalledTimes(1);
    await act(async () => { useWyAccountStore.setState({ account: null }); });
    await act(async () => { pending.resolve([song('Logged-out-song')]); });
    expect(useDiscoveryStore.getState().fmQueue).toEqual([]);
    expect(page()).toContain('请先登录网易云账号');
    await act(async () => { useWyAccountStore.setState({ account: account('user-A') }); });
    expect(api.fm).toHaveBeenCalledTimes(2);
  });

});

describe('网易云自建歌单删除入口', () => {
  it.each([{ songs: [] }, { songs: [song('Owned-song')] }])('本人歌单无论是否有歌曲均可删除', async ({ songs }) => {
    api.accountSongs.mockResolvedValue(songs);
    await mount('/playlist/owned');
    expect(button('删除歌单')).toBeDefined();
    expect(button('取消收藏')).toBeUndefined();
  });

  it('等待确认和服务端成功后才返回歌单列表，处理中不能重复删除', async () => {
    const confirmation = deferred<boolean>(), deletion = deferred<void>();
    api.confirm.mockImplementationOnce(() => confirmation.promise);
    api.deletePlaylist.mockImplementationOnce(() => deletion.promise);
    api.accountSongs.mockResolvedValue([song('Owned-song')]);
    await mount('/playlist/owned');
    await click('删除歌单');
    expect(api.confirm).toHaveBeenCalledWith(expect.objectContaining({
      title: '删除歌单', message: expect.stringContaining('Owned playlist'), danger: true,
    }));
    expect(api.deletePlaylist).not.toHaveBeenCalled();
    await act(async () => { confirmation.resolve(true); });
    expect(api.deletePlaylist).toHaveBeenCalledExactlyOnceWith('owned');
    const pendingButton = button('处理中');
    expect(pendingButton.props.disabled).toBe(true);
    await act(async () => { pendingButton.props.onClick(); });
    expect(api.confirm).toHaveBeenCalledTimes(1);
    expect(api.deletePlaylist).toHaveBeenCalledTimes(1);
    expect(page()).toContain('Owned-song');
    expect(page()).not.toContain('歌单列表');
    await act(async () => { deletion.resolve(); });
    expect(page()).toBe('歌单列表');
  });

  it('取消确认时不删除、不跳转', async () => {
    api.confirm.mockResolvedValueOnce(false);
    await mount('/playlist/owned');
    await click('删除歌单');
    expect(api.deletePlaylist).not.toHaveBeenCalled();
    expect(page()).toContain('Owned playlist');
    expect(button('删除歌单').props.disabled).toBe(false);
  });

  it('删除失败显示原始错误、保留歌曲并允许重试', async () => {
    api.deletePlaylist.mockRejectedValueOnce(new Error('服务器拒绝删除'));
    api.accountSongs.mockResolvedValue([song('Kept-song')]);
    await mount('/playlist/owned');
    await click('删除歌单');
    expect(page()).toContain('删除失败：服务器拒绝删除');
    expect(page()).toContain('Kept-song');
    expect(button('删除歌单').props.disabled).toBe(false);
    expect(page()).not.toContain('歌单列表');
    await click('删除歌单');
    expect(api.deletePlaylist).toHaveBeenCalledTimes(2);
    expect(page()).toBe('歌单列表');
  });

  it('账号切换后旧删除被 store 拒绝时，不跳走新账号当前页面', async () => {
    const deletion = deferred<void>();
    api.deletePlaylist.mockImplementationOnce(() => deletion.promise);
    await mount('/playlist/owned');
    await click('删除歌单');
    await act(async () => {
      useWyAccountStore.setState({ account: account('user-B'), playlists: [{
        id: 'owned', name: 'B-playlist', author: 'B', subscribed: false,
        creator: { userId: 'user-B', nickname: 'B' },
      }] });
    });
    await act(async () => { deletion.reject(new Error('网易云账号已变更，请重新加载歌单')); });
    expect(page()).toContain('B-playlist');
    expect(page()).not.toContain('网易云账号已变更，请重新加载歌单');
    expect(page()).not.toContain('歌单列表');
  });

  it.each([
    ['默认喜欢歌单', { specialType: 5 }],
    ['收藏歌单', { subscribed: true }],
    ['他人歌单', { creator: { userId: 'user-B', nickname: 'B' } }],
    ['未知归属', { creator: undefined }],
  ])('%s 不显示在线删除入口', async (_label, changes) => {
    const owned = useWyAccountStore.getState().playlists[0];
    useWyAccountStore.setState({ playlists: [{ ...owned, ...changes }] });
    await mount('/playlist/owned');
    expect(button('删除歌单')).toBeUndefined();
  });

  it('未登录不显示在线删除入口', async () => {
    useWyAccountStore.setState({ account: null });
    await mount('/playlist/owned');
    expect(button('删除歌单')).toBeUndefined();
  });

  it.each(['/playlist/local', '/playlist/owned?source=tx', '/playlist/unknown?source=wy'])(
    '%s 不因 ID 或收藏标记得到在线删除入口', async (path) => {
      await mount(path);
      expect(button('删除歌单')).toBeUndefined();
    },
  );

  it('从远程网易云入口打开已确认归属的歌单也可删除', async () => {
    await mount('/playlist/owned?source=wy');
    await click('删除歌单');
    expect(api.deletePlaylist).toHaveBeenCalledExactlyOnceWith('owned');
    expect(page()).toBe('歌单列表');
  });

  it('本人歌单缺少收藏标记仍提供删除入口', async () => {
    const owned = useWyAccountStore.getState().playlists[0];
    useWyAccountStore.setState({ playlists: [{ ...owned, subscribed: undefined }] as any });
    await mount('/playlist/owned');
    expect(button('删除歌单')).toBeDefined();
  });

  it.each(['delete', 'unsubscribe'] as const)('%s 等待期间切换歌单，迟到成功不能跳离新页面', async (operation) => {
    const pending = deferred<void>();
    const target = useWyAccountStore.getState().playlists[0];
    useWyAccountStore.setState({ playlists: [
      { ...target, subscribed: operation === 'unsubscribe' },
      { ...target, id: 'other', name: 'Other playlist' },
    ] });
    const write = operation === 'delete' ? api.deletePlaylist : api.subscribe;
    write.mockImplementationOnce(() => pending.promise);
    await mount('/playlist/owned');
    await click(operation === 'delete' ? '删除歌单' : '取消收藏');
    await go('/playlist/other');
    expect(button('删除歌单').props.disabled).toBe(false);
    await act(async () => { pending.resolve(); });
    expect(page()).toContain('Other playlist');
    expect(page()).not.toContain('歌单列表');
  });

  it('旧删除失败不能污染新页面，也不能结束新页面的删除等待', async () => {
    const old = deferred<void>(), current = deferred<void>();
    const target = useWyAccountStore.getState().playlists[0];
    useWyAccountStore.setState({ playlists: [target, { ...target, id: 'other', name: 'Other playlist' }] });
    api.deletePlaylist.mockImplementationOnce(() => old.promise).mockImplementationOnce(() => current.promise);
    await mount('/playlist/owned'); await click('删除歌单');
    await go('/playlist/other'); await click('删除歌单');
    await act(async () => { old.reject(new Error('old failure')); });
    expect(page()).toContain('Other playlist');
    expect(page()).not.toContain('old failure');
    expect(button('处理中').props.disabled).toBe(true);
    await act(async () => { current.resolve(); });
    expect(page()).toBe('歌单列表');
  });

  it('确认框等待期间离开详情页，迟到确认不能发出删除请求', async () => {
    const pending = deferred<boolean>();
    api.confirm.mockImplementationOnce(() => pending.promise);
    await mount('/playlist/owned'); await click('删除歌单');
    await go('/playlists');
    await act(async () => { pending.resolve(true); });
    expect(api.deletePlaylist).not.toHaveBeenCalled();
    expect(page()).toBe('歌单列表');
  });
});

describe('歌单来源、身份及请求代次', () => {
  it.each(['remote', 'account'] as const)('%s A 刷新晚于 B 完成时，不能覆盖 B 数据', async (kind) => {
    const refresh = deferred<MusicInfo[]>();
    api.remote.mockResolvedValueOnce([song('A-song')]).mockImplementationOnce(() => refresh.promise).mockResolvedValueOnce([song('B-song')]);
    api.accountSongs.mockResolvedValueOnce([song('A-song')]).mockResolvedValueOnce([song('B-song')]);
    api.accountRefresh.mockImplementationOnce(() => refresh.promise);
    useWyAccountStore.setState({ playlists: ['A', 'B'].map(id => ({ id, name: id, subscribed: false })) as any });
    const suffix = kind === 'remote' ? '?source=tx' : '';
    await mount(`/playlist/A${suffix}`);
    await click('刷新');
    await go(`/playlist/B${suffix}`);
    expect(page()).toContain('B-song');
    await act(async () => { refresh.resolve([song('A-late')]); });
    expect(page()).toContain('B-song');
    expect(page()).not.toContain('A-late');
    await click('播放全部');
    expect(usePlayerStore.getState().playQueue).toHaveBeenLastCalledWith([song('B-song')], 0);
  });

  it('旧刷新失败不能覆盖新歌单的成功状态', async () => {
    const refresh = deferred<MusicInfo[]>();
    api.remote.mockResolvedValueOnce([song('A-song')]).mockImplementationOnce(() => refresh.promise).mockResolvedValueOnce([song('B-song')]);
    await mount('/playlist/A?source=tx'); await click('刷新'); await go('/playlist/B?source=tx');
    await act(async () => { refresh.reject(new Error('A late failure')); });
    expect(page()).toContain('B-song');
    expect(page()).not.toContain('A late failure');
  });

  it.each(['loading', 'error'] as const)('remote %s 切到 account/local，不残留 loading 或 error', async (phase) => {
    const remote = deferred<MusicInfo[]>();
    api.remote.mockImplementationOnce(() => remote.promise);
    api.accountSongs.mockResolvedValue([song('Owned-song')]);
    await mount('/playlist/A?source=tx');
    if (phase === 'error') await act(async () => { remote.reject(new Error('A failed')); });
    await go('/playlist/owned');
    expect(page()).toContain('Owned-song');
    expect(page()).not.toContain('正在加载歌曲');
    expect(page()).not.toContain('A failed');
    await go('/playlist/local');
    expect(page()).toContain('Local-song');
    expect(page()).not.toContain('正在加载歌曲');
    if (phase === 'loading') await act(async () => { remote.resolve([song('A late')]); });
    expect(page()).toContain('Local-song');
  });

  it('account 失败切到 remote 和 local 不残留错误；remote 可显式重试', async () => {
    api.accountSongs.mockRejectedValueOnce(new Error('owned failed'));
    api.remote.mockRejectedValueOnce(new Error('remote failed')).mockResolvedValueOnce([song('Recovered-song')]);
    await mount('/playlist/owned');
    await go('/playlist/A?source=tx');
    expect(page()).not.toContain('owned failed');
    expect(page()).toContain('remote failed');
    await click('重试');
    expect(page()).toContain('Recovered-song');
    await go('/playlist/local');
    expect(page()).toContain('Local-song');
  });

  it('远程空歌单提供重试且保持空状态稳定', async () => {
    await mount('/playlist/A?source=tx');
    expect(page()).toContain('歌单是空的');
    expect(button('重试')).toBeDefined();
    expect(api.remote).toHaveBeenCalledTimes(1);
  });

  it('A 刷新迟到不能结束 B 的 loading，B 失败也不能覆盖重新打开的 A', async () => {
    const oldA = deferred<MusicInfo[]>(), pendingB = deferred<MusicInfo[]>(), newA = deferred<MusicInfo[]>();
    api.remote.mockResolvedValueOnce([song('A-original')]).mockImplementationOnce(() => oldA.promise)
      .mockImplementationOnce(() => pendingB.promise).mockImplementationOnce(() => newA.promise);
    await mount('/playlist/A?source=tx'); await click('刷新');
    await go('/playlist/B?source=tx');
    await act(async () => { oldA.resolve([song('A-obsolete')]); });
    expect(page()).toContain('正在加载歌曲');
    expect(page()).not.toContain('A-obsolete');
    await go('/playlist/A?source=tx');
    await act(async () => { newA.resolve([song('A-new')]); pendingB.reject(new Error('B obsolete')); });
    expect(page()).toContain('A-new');
    expect(page()).not.toContain('B obsolete');
    expect(page()).not.toContain('正在加载歌曲');
  });

  it('歌单页头把来源、作者和远端总数各展示一次', async () => {
    useWyAccountStore.setState({ playlists: [{ id: 'owned', name: '[喜欢]', author: '温水-o', subscribed: false, trackCount: 412 }] });
    api.accountSongs.mockResolvedValueOnce([song('First')]);
    await mount('/playlist/owned');
    expect(renderer!.root.findByType('h1').children).toEqual(['[喜欢]']);
    const byline = renderer!.root.findByProps({ 'aria-label': '歌单信息' });
    expect(byline.findAllByType('li').map(text)).toEqual(['网易云音乐', '温水-o', '412 首歌曲']);
  });

  it('在线歌单总数未知时，加载完成前不把它显示成空歌单', async () => {
    const pending = deferred<MusicInfo[]>();
    api.remote.mockReturnValueOnce(pending.promise);
    await mount('/playlist/remote?source=tx');
    const byline = () => renderer!.root.findByProps({ 'aria-label': '歌单信息' }).findAllByType('li').map(text);
    expect(byline()).toEqual(['QQ 音乐']);
    await act(async () => { pending.resolve([]); });
    expect(byline()).toEqual(['QQ 音乐', '0 首歌曲']);
  });

  it('同一个 ID 切换 account/remote/local，各自仅展示当前来源歌曲', async () => {
    const owned = deferred<MusicInfo[]>();
    api.accountSongs.mockImplementationOnce(() => owned.promise);
    api.remote.mockResolvedValueOnce([song('Tx-song')]);
    await mount('/playlist/owned');
    await go('/playlist/owned?source=tx');
    expect(page()).toContain('Tx-song');
    await act(async () => { owned.reject(new Error('account obsolete')); });
    expect(page()).not.toContain('account obsolete');
    await go('/playlist/local');
    expect(page()).toContain('Local-song');
    expect(page()).not.toContain('Tx-song');
  });

  it('账号刷新失败可以重试，不误用远程音源；收藏与虚拟列表接口保持连接', async () => {
    api.accountSongs.mockRejectedValueOnce(new Error('owned failed'));
    api.accountRefresh.mockResolvedValueOnce([song('Owned-recovered')]);
    await mount('/playlist/owned'); await click('重试');
    expect(api.accountRefresh).toHaveBeenLastCalledWith('owned');
    expect(api.remote).not.toHaveBeenCalled();
    expect(page()).toContain('Owned-recovered');
    api.remote.mockResolvedValueOnce([song('Import-song')]);
    await go('/playlist/A?source=tx');
    await click('收藏到本地歌单');
    expect(usePlaylistStore.getState().importPlaylist).toHaveBeenCalledWith('QQ 音乐歌单', expect.stringContaining('[af-imported-playlist:tx:A]'), [song('Import-song')], undefined);
    expect(renderer!.root.findByProps({ rowHeight: 52 }).props.items).toEqual([song('Import-song')]);
    expect(renderer!.root.findByProps({ rowHeight: 52 }).props.scrollRootSelector).toBe('.af-content-scroll');
  });


  it('A 刷新经过 A-B-A 导航后迟到，即使身份相同也不能覆盖新代次', async () => {
    const oldA = deferred<MusicInfo[]>();
    api.remote.mockResolvedValueOnce([song('A-first')]).mockImplementationOnce(() => oldA.promise)
      .mockResolvedValueOnce([song('B-song')]).mockResolvedValueOnce([song('A-current')]);
    await mount('/playlist/A?source=tx'); await click('刷新');
    await go('/playlist/B?source=tx'); await go('/playlist/A?source=tx');
    await act(async () => { oldA.resolve([song('A-obsolete')]); });
    expect(page()).toContain('A-current');
    expect(page()).not.toContain('A-obsolete');
  });

});


describe('浏览页面紧凑反馈', () => {
  it('搜索部分失败不展示提示条，成功结果不被推远', async () => {
    api.wySearch.mockImplementation(async (_q, type) => type === 'song' ? { songs: [song('Visible-song')] } : {});
    api.txSearch.mockImplementation(async (_q, type) => { if (type === 'song') throw new Error('partial failure'); return {}; });
    await mount('/search?q=partial');
    expect(page()).toContain('Visible-song');
    // 提示条已按用户要求隐藏：不再有 af-page-feedback，也不得把成功结果换成空状态。
    expect(renderer!.root.findAllByProps({ className: 'af-page-feedback', role: 'status' })).toHaveLength(0);
    expect(page()).not.toContain('partial failure');
    expect(renderer!.root.findAllByProps({ className: 'af-empty-state' })).toHaveLength(0);
  });

  it.each(['remote', 'account'] as const)('%s 刷新失败保留列表和播放入口，在标题下 inline 提示并可重试', async (kind) => {
    const refresh = deferred<MusicInfo[]>();
    api.remote.mockResolvedValueOnce([song('Kept-song')]).mockImplementationOnce(() => refresh.promise).mockResolvedValueOnce([song('Refreshed-song')]);
    api.accountSongs.mockResolvedValueOnce([song('Kept-song')]);
    api.accountRefresh.mockImplementationOnce(() => refresh.promise).mockResolvedValueOnce([song('Refreshed-song')]);
    await mount(kind === 'remote' ? '/playlist/A?source=tx' : '/playlist/owned');
    await click('刷新');
    await act(async () => { refresh.reject(new Error('refresh unavailable')); });
    expect(page()).toContain('Kept-song');
    expect(renderer!.root.findByProps({ rowHeight: 52 }).props.items).toEqual([song('Kept-song')]);
    const meta = renderer!.root.findByProps({ className: 'af-playlist-detail-meta' });
    const feedback = meta.findByProps({ className: 'af-page-feedback', role: 'status' });
    expect(meta.children[0]).toMatchObject({ type: 'h1' });
    expect(meta.children[1]).toBe(feedback);
    expect(feedback.children).toHaveLength(3);
    expect(text(feedback)).toContain('refresh unavailable');
    expect(renderer!.root.findAllByProps({ className: 'af-empty-state' })).toHaveLength(0);
    await click('播放全部');
    expect(usePlayerStore.getState().playQueue).toHaveBeenLastCalledWith([song('Kept-song')], 0);
    await act(async () => { feedback.findByType('button').props.onClick(); });
    expect(page()).toContain('Refreshed-song');
    expect(page()).not.toContain('refresh unavailable');
    expect(renderer!.root.findAllByProps({ className: 'af-page-feedback' })).toHaveLength(0);
  });

  it.each(['remote', 'account'] as const)('%s 初次请求失败仍使用整页错误和重试', async (kind) => {
    api.remote.mockRejectedValueOnce(new Error('initial unavailable'));
    api.accountSongs.mockRejectedValueOnce(new Error('initial unavailable'));
    await mount(kind === 'remote' ? '/playlist/A?source=tx' : '/playlist/owned');
    const empty = renderer!.root.findByProps({ className: 'af-empty-state' });
    expect(text(empty)).toContain('initial unavailable');
    expect(button('重试')).toBeDefined();
    expect(renderer!.root.findAllByProps({ className: 'af-page-feedback' })).toHaveLength(0);
    expect(renderer!.root.findAllByProps({ rowHeight: 52 })).toHaveLength(0);
  });

  it('已有成功空歌单时刷新失败保留空歌单页面，不误判成初次失败', async () => {
    api.remote.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('empty refresh failed'));
    await mount('/playlist/A?source=tx');
    await click('刷新');
    expect(page()).toContain('歌单是空的');
    expect(renderer!.root.findByProps({ className: 'af-playlist-detail-meta' }).findByType('h1')).toBeDefined();
    expect(text(renderer!.root.findByProps({ className: 'af-page-feedback', role: 'status' }))).toContain('empty refresh failed');
  });
});


it('已有本地歌单无独立封面时详情取歌曲封面，行图片兼容仅picUrl且使用有效QQ尺寸', async () => {
  const url = 'https://y.gtimg.cn/music/photo_new/T002R300x300M0000041WVfh2vtlJE.jpg';
  usePlaylistStore.setState({ playlists: [{ id: 'local-cover', name: 'Cover list', songs: [
    song('without-cover'), { ...song('with-cover'), picUrl: url },
  ], createdAt: 0, updatedAt: 0 }] });
  await mount('/playlist/local-cover');
  const header = renderer!.root.findByProps({ className: 'af-playlist-detail-cover' });
  expect(header.findAllByType('img').map(node => node.props.src)).toEqual([url]);
  const row = renderer!.root.findAllByProps({ className: 'af-song-cover' })[1];
  expect(row.findAllByType('img').map(node => node.props.src)).toEqual([url.replace('R300x300', 'R150x150')]);
});
