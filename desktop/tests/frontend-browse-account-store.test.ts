import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MusicInfo } from '@lx/core';
import { useWyAccountStore } from '../src/stores/wyAccountStore';

const api = vi.hoisted(() => ({
  check: vi.fn(), lists: vi.fn(), songs: vi.fn(), patch: vi.fn(),
  add: vi.fn(), remove: vi.fn(), subscribe: vi.fn(), deletePlaylist: vi.fn(), cookie: '',
}));
vi.mock('@lx/tauri-bridge', () => ({ patchSettings: api.patch }));
vi.mock('@/services/wyAccountService', () => ({
  setWyCookie: (value: string) => { api.cookie = value; return value; },
  getWyCookie: async () => api.cookie,
  checkAccount: api.check, getUserPlaylists: api.lists, getPlaylistDetail: api.songs,
  addPlaylistTracks: api.add, removePlaylistTracks: api.remove, subscribePlaylist: api.subscribe,
  deleteWyPlaylist: api.deletePlaylist,
  getWyTrackId: (song: MusicInfo) => song.source === 'wy' ? String(song.id) : null,
}));
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const song = (name: string, id = 'track'): MusicInfo => ({ id, source: 'wy', name, singer: 'Artist', interval: 100 } as MusicInfo);
const account = (uid: string) => ({ uid, nickname: uid });
const lists = (uid: string, subscribed = false) => [{
  id: 'shared', name: `${uid}-playlist`, author: uid, trackCount: 5, subscribed,
  creator: { userId: uid, nickname: uid },
}];
const store = () => useWyAccountStore.getState();
async function login(uid: string) {
  api.check.mockResolvedValueOnce(account(uid));
  api.lists.mockResolvedValueOnce(lists(uid));
  await store().load(`cookie-${uid}`);
}
async function beginLoginWithPendingLists(uid: string) {
  const pending = deferred<ReturnType<typeof lists>>();
  api.check.mockResolvedValueOnce(account(uid));
  api.lists.mockImplementationOnce(() => pending.promise);
  const loading = store().load(`cookie-${uid}`);
  await vi.waitFor(() => expect(store().account?.uid).toBe(uid));
  return { pending, loading };
}
beforeEach(async () => {
  api.patch.mockReset().mockResolvedValue(undefined);
  await store().logout();
  vi.clearAllMocks();
  api.check.mockReset(); api.lists.mockReset(); api.songs.mockReset();
  api.add.mockReset().mockResolvedValue(['track']);
  api.remove.mockReset().mockResolvedValue([]);
  api.subscribe.mockReset().mockResolvedValue(undefined);
  api.deletePlaylist.mockReset().mockResolvedValue(undefined);
});

describe('网易云曲目写后快照', () => {
  it.each(['add', 'remove'] as const)('%s 使用远端全集计数与排序，重复操作不累加也不伪造歌曲', async (operation) => {
    await login('A');
    const first = song('First', 'first'), last = song('Last', 'last'), stale = song('Stale', 'stale');
    const changed = song('Changed');
    api.songs.mockResolvedValueOnce([first, stale, changed, last]);
    await store().getPlaylistSongs('shared');
    const trackIds = operation === 'add' ? ['last', 'unknown', 'track', 'first'] : ['last', 'unknown', 'first'];
    (operation === 'add' ? api.add : api.remove).mockResolvedValue(trackIds);
    const mutate = () => operation === 'add'
      ? store().addTracks('shared', [changed, changed]) : store().removeTracks('shared', [changed]);
    await mutate(); await mutate();
    expect(store().playlists[0].trackCount).toBe(trackIds.length);
    expect(await store().getPlaylistSongs('shared')).toEqual(operation === 'add' ? [last, changed, first] : [last, first]);
    expect(api.songs).toHaveBeenCalledTimes(1);
  });

  it.each(['add', 'remove'] as const)('%s 核验失败不修改缓存或计数', async (operation) => {
    await login('A');
    const cached = [song('Cached')];
    api.songs.mockResolvedValueOnce(cached);
    await store().getPlaylistSongs('shared');
    (operation === 'add' ? api.add : api.remove).mockRejectedValueOnce(new Error('远端歌曲未确认'));
    const mutation = operation === 'add' ? store().addTracks('shared', cached) : store().removeTracks('shared', cached);
    await expect(mutation).rejects.toThrow('远端歌曲未确认');
    expect(store().playlists).toEqual(lists('A'));
    expect(await store().getPlaylistSongs('shared')).toEqual(cached);
  });

  it.each([
    ['add', 'success'], ['add', 'failure'], ['remove', 'success'], ['remove', 'failure'],
  ] as const)('%s 使旧详情 %s 失效，旧 Promise 只能取得最新请求的曲目', async (operation, outcome) => {
    await login('A');
    const old = deferred<MusicInfo[]>(), fresh = deferred<MusicInfo[]>();
    api.songs.mockImplementationOnce(() => old.promise).mockImplementationOnce(() => fresh.promise);
    const oldRequest = store().getPlaylistSongs('shared');
    const confirmed = [song('Confirmed', 'confirmed')];
    (operation === 'add' ? api.add : api.remove).mockResolvedValueOnce(['confirmed']);
    if (operation === 'add') await store().addTracks('shared', confirmed);
    else await store().removeTracks('shared', [song('Removed')]);
    const currentRequest = store().getPlaylistSongs('shared');
    expect(api.songs).toHaveBeenCalledTimes(2);
    if (outcome === 'success') old.resolve([song('Obsolete')]);
    else old.reject(new Error('旧详情失败'));
    fresh.resolve(confirmed);
    expect(await oldRequest).toEqual(confirmed);
    expect(await currentRequest).toEqual(confirmed);
    expect(await store().getPlaylistSongs('shared')).toEqual(confirmed);
  });

  it('写后没有缓存或新请求时，旧详情明确失效且不自动重读', async () => {
    await login('A');
    const old = deferred<MusicInfo[]>();
    const confirmed = [song('Confirmed')];
    api.songs.mockImplementationOnce(() => old.promise);
    const oldRequest = store().getPlaylistSongs('shared');
    const failure = expect(oldRequest).rejects.toThrow('歌单请求已失效');
    await store().addTracks('shared', confirmed);
    old.resolve([song('Obsolete')]);
    await failure;
    expect(api.songs).toHaveBeenCalledTimes(1);
  });

  it('写后新详情读取失败，迟到的旧响应不能恢复旧曲目或再次发起请求', async () => {
    await login('A');
    const old = deferred<MusicInfo[]>();
    api.songs.mockImplementationOnce(() => old.promise).mockRejectedValueOnce(new Error('新详情读取失败'));
    const oldRequest = store().getPlaylistSongs('shared');
    const oldFailure = expect(oldRequest).rejects.toThrow('歌单请求已失效');
    await store().addTracks('shared', [song('Confirmed')]);
    await expect(store().getPlaylistSongs('shared')).rejects.toThrow('新详情读取失败');
    old.resolve([song('Obsolete')]);
    await oldFailure;
    expect(api.songs).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['add', 'success'], ['add', 'failure'], ['remove', 'success'], ['remove', 'failure'],
  ] as const)('%s 成功后旧整表 %s 不能覆盖新计数、结束新刷新或清除缓存', async (operation, outcome) => {
    await login('A');
    api.songs.mockResolvedValueOnce([song('Cached')]);
    await store().getPlaylistSongs('shared');
    const old = deferred<ReturnType<typeof lists>>(), fresh = deferred<ReturnType<typeof lists>>();
    api.lists.mockImplementationOnce(() => old.promise).mockImplementationOnce(() => fresh.promise);
    const oldRefresh = store().refreshPlaylists();
    const trackIds = operation === 'add' ? ['track'] : [];
    (operation === 'add' ? api.add : api.remove).mockResolvedValueOnce(trackIds);
    if (operation === 'add') await store().addTracks('shared', [song('Added')]);
    else await store().removeTracks('shared', [song('Removed')]);
    expect(store().isLoading).toBe(false);
    const currentRefresh = store().refreshPlaylists();
    if (outcome === 'success') old.resolve(lists('A'));
    else old.reject(new Error('旧列表失败'));
    await oldRefresh;
    expect(store().playlists[0].trackCount).toBe(trackIds.length);
    expect(store().isLoading).toBe(true);
    expect(store().error).toBe('');
    expect((await store().getPlaylistSongs('shared')).map(item => item.id)).toEqual(trackIds);
    expect(api.songs).toHaveBeenCalledTimes(1);
    fresh.resolve([{ ...lists('A')[0], trackCount: trackIds.length }]);
    await currentRefresh;
  });
});

describe('删除网易云自建歌单', () => {
  it('等待服务器成功才移除目标并清缓存，其他歌单和缓存保留', async () => {
    await login('A');
    const other = { ...lists('A')[0], id: 'other' };
    useWyAccountStore.setState({ playlists: [...lists('A'), other] });
    const before = store().playlists;
    api.songs.mockResolvedValueOnce([song('Cached')]).mockResolvedValueOnce([song('Other')])
      .mockResolvedValueOnce([song('Refetched')]);
    await store().getPlaylistSongs('shared');
    await store().getPlaylistSongs('other');
    const pending = deferred<void>();
    api.deletePlaylist.mockImplementationOnce(() => pending.promise);

    const deletion = store().deletePlaylist('shared');
    expect(api.deletePlaylist).toHaveBeenCalledWith('shared');
    expect(store().playlists).toBe(before);
    expect(await store().getPlaylistSongs('shared')).toEqual([song('Cached')]);
    expect(api.songs).toHaveBeenCalledTimes(2);

    pending.resolve();
    await deletion;
    expect(store().playlists).toEqual([other]);
    expect(await store().getPlaylistSongs('other')).toEqual([song('Other')]);
    expect(await store().getPlaylistSongs('shared')).toEqual([song('Refetched')]);
    expect(api.songs).toHaveBeenCalledTimes(3);
  });

  it('删除失败抛出原始错误，保留歌单与歌曲缓存', async () => {
    await login('A');
    const before = store().playlists;
    api.songs.mockResolvedValueOnce([song('Kept')]);
    await store().getPlaylistSongs('shared');
    const error = new Error('服务器拒绝删除');
    api.deletePlaylist.mockRejectedValueOnce(error);

    await expect(store().deletePlaylist('shared')).rejects.toBe(error);
    expect(store().playlists).toBe(before);
    expect(await store().getPlaylistSongs('shared')).toEqual([song('Kept')]);
    expect(api.songs).toHaveBeenCalledTimes(1);
    expect(store().error).toBe('');
  });

  it('删除成功使在途详情失效，迟到响应不能恢复旧缓存或移除新请求', async () => {
    await login('A');
    const old = deferred<MusicInfo[]>(), fresh = deferred<MusicInfo[]>();
    api.songs.mockImplementationOnce(() => old.promise).mockImplementationOnce(() => fresh.promise);
    const oldRequest = store().getPlaylistSongs('shared');
    await store().deletePlaylist('shared');
    const freshRequest = store().getPlaylistSongs('shared');
    expect(api.songs).toHaveBeenCalledTimes(2);
    old.resolve([song('Deleted-cache')]);
    const duplicate = store().getPlaylistSongs('shared');
    expect(api.songs).toHaveBeenCalledTimes(2);
    fresh.resolve([song('Fresh')]);
    expect(await oldRequest).toEqual([song('Fresh')]);
    await freshRequest;
    expect(await duplicate).toEqual([song('Fresh')]);
    expect(await store().getPlaylistSongs('shared')).toEqual([song('Fresh')]);
    expect(store().playlists).toEqual([]);
  });

  it.each([
    ['默认喜欢歌单', { specialType: 5 }],
    ['收藏歌单', { subscribed: true }],
    ['他人歌单', { creator: { userId: 'B', nickname: 'B' } }],
    ['归属未知', { creator: undefined }],
  ])('%s 在请求前拒绝删除', async (_label, changes) => {
    await login('A');
    useWyAccountStore.setState({ playlists: [{ ...lists('A')[0], ...changes }] });
    const before = store().playlists;
    await expect(store().deletePlaylist('shared')).rejects.toThrow('只能删除当前账号创建的普通歌单');
    expect(api.deletePlaylist).not.toHaveBeenCalled();
    expect(store().playlists).toBe(before);
  });

  it.each(['未登录', '目标不存在'])('%s 时不能直接调用删除', async (reason) => {
    await login('A');
    if (reason === '未登录') useWyAccountStore.setState({ account: null });
    else useWyAccountStore.setState({ playlists: [] });
    await expect(store().deletePlaylist('shared')).rejects.toThrow('只能删除当前账号创建的普通歌单');
    expect(api.deletePlaylist).not.toHaveBeenCalled();
  });

  it('归属明确且缺少收藏标记的普通歌单仍可删除', async () => {
    await login('A');
    useWyAccountStore.setState({ playlists: [{ ...lists('A')[0], subscribed: undefined }] as any });
    await store().deletePlaylist('shared');
    expect(api.deletePlaylist).toHaveBeenCalledWith('shared');
    expect(store().playlists).toEqual([]);
  });

  it.each(['A', 'B'])('旧账号删除晚到不能影响随后登录的 %s 的同 ID 歌单及缓存', async (uid) => {
    await login('A');
    const pending = deferred<void>();
    api.deletePlaylist.mockImplementationOnce(() => pending.promise);
    const deletion = store().deletePlaylist('shared');
    const rejection = expect(deletion).rejects.toThrow('网易云账号已变更，请重新加载歌单');
    await store().logout();
    await login(uid);
    api.songs.mockResolvedValueOnce([song('New-session')]);
    await store().getPlaylistSongs('shared');
    pending.resolve();
    await rejection;
    expect(store().playlists).toEqual(lists(uid));
    expect(await store().getPlaylistSongs('shared')).toEqual([song('New-session')]);
    expect(api.songs).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['delete', 'success'], ['delete', 'failure'],
    ['unsubscribe', 'success'], ['unsubscribe', 'failure'],
  ])('%s 成功后先前刷新 %s 晚到不能恢复列表、污染错误或清除其他缓存', async (operation, outcome) => {
    await login('A');
    const target = lists('A', operation === 'unsubscribe')[0];
    const other = { ...lists('A')[0], id: 'other' };
    useWyAccountStore.setState({ playlists: [target, other] });
    api.songs.mockResolvedValueOnce([song('Other-cache')]);
    await store().getPlaylistSongs('other');
    const oldLists = deferred<typeof target[]>();
    api.lists.mockImplementationOnce(() => oldLists.promise);
    const refresh = store().refreshPlaylists();
    expect(store().isLoading).toBe(true);

    if (operation === 'delete') await store().deletePlaylist(target.id);
    else await store().setSubscribed(target.id, false);
    expect(store().playlists).toEqual([other]);
    expect(store().isLoading).toBe(false);

    const freshLists = deferred<typeof target[]>();
    api.lists.mockImplementationOnce(() => freshLists.promise);
    const freshRefresh = store().refreshPlaylists();
    expect(api.lists).toHaveBeenCalledTimes(3);
    if (outcome === 'success') oldLists.resolve([target, other]);
    else oldLists.reject(new Error('obsolete refresh failed'));
    await refresh;
    expect(store().playlists).toEqual([other]);
    expect(store().error).toBe('');
    expect(store().isLoading).toBe(true);
    expect(await store().getPlaylistSongs('other')).toEqual([song('Other-cache')]);
    expect(api.songs).toHaveBeenCalledTimes(1);
    freshLists.resolve([other]);
    await freshRefresh;
    expect(store().isLoading).toBe(false);
    expect(store().playlists).toEqual([other]);
  });

  it('删除成功后旧收藏操作的列表刷新也不能恢复被删歌单', async () => {
    await login('A');
    const oldLists = deferred<ReturnType<typeof lists>>();
    api.lists.mockImplementationOnce(() => oldLists.promise).mockResolvedValueOnce([]);
    const subscription = store().setSubscribed('another', true);
    await vi.waitFor(() => expect(api.lists).toHaveBeenCalledTimes(2));
    await store().deletePlaylist('shared');
    oldLists.resolve(lists('A'));
    await subscription;
    expect(store().playlists).toEqual([]);
    expect(api.lists).toHaveBeenCalledTimes(3);
  });
});

describe('收藏后的列表同步', () => {
  it.each(['delete', 'unsubscribe'] as const)('%s 与收藏并发时重新同步，保留新收藏且不恢复已移除歌单', async (operation) => {
    await login('A');
    const removed = lists('A', operation === 'unsubscribe')[0];
    const collected = { ...lists('other', true)[0], id: 'new' };
    useWyAccountStore.setState({ playlists: [removed] });
    const oldLists = deferred<typeof removed[]>(), freshLists = deferred<typeof removed[]>();
    api.lists.mockImplementationOnce(() => oldLists.promise).mockImplementationOnce(() => freshLists.promise);
    let completed = false;
    const subscription = store().setSubscribed(collected.id, true).then(() => { completed = true; });
    await vi.waitFor(() => expect(api.lists).toHaveBeenCalledTimes(2));

    if (operation === 'delete') await store().deletePlaylist(removed.id);
    else await store().setSubscribed(removed.id, false);
    oldLists.resolve([removed, collected]);
    await vi.waitFor(() => expect(api.lists).toHaveBeenCalledTimes(3));
    expect(completed).toBe(false);
    expect(store().playlists).toEqual([]);

    freshLists.resolve([collected]);
    await subscription;
    expect(store().playlists).toEqual([collected]);
    expect(api.subscribe.mock.calls.filter(([id, subscribe]) => id === collected.id && subscribe)).toHaveLength(1);
    expect(api.lists).toHaveBeenCalledTimes(3);
  });

  it.each(['before-resync', 'during-resync'] as const)('新收藏在 %s 被取消，旧收藏响应不能回填它', async (phase) => {
    await login('A');
    const removed = lists('A')[0];
    const collected = { ...lists('other', true)[0], id: 'new' };
    const oldLists = deferred<typeof removed[]>(), freshLists = deferred<typeof removed[]>();
    api.lists.mockImplementationOnce(() => oldLists.promise)
      .mockImplementationOnce(() => freshLists.promise).mockResolvedValueOnce([]);
    const subscription = store().setSubscribed(collected.id, true);
    await vi.waitFor(() => expect(api.lists).toHaveBeenCalledTimes(2));
    await store().deletePlaylist(removed.id);
    if (phase === 'before-resync') await store().setSubscribed(collected.id, false);
    oldLists.resolve([removed, collected]);
    await vi.waitFor(() => expect(api.lists).toHaveBeenCalledTimes(3));
    if (phase === 'during-resync') await store().setSubscribed(collected.id, false);

    const snapshots: string[][] = [];
    const stop = useWyAccountStore.subscribe(state => snapshots.push(state.playlists.map(item => item.id)));
    try {
      freshLists.resolve(phase === 'during-resync' ? [collected] : []);
      await subscription;
      expect(store().playlists).toEqual([]);
      expect(snapshots.every(ids => !ids.includes(collected.id))).toBe(true);
      expect(api.subscribe.mock.calls).toEqual([[collected.id, true], [collected.id, false]]);
      expect(api.lists).toHaveBeenCalledTimes(phase === 'during-resync' ? 4 : 3);
    } finally {
      stop();
    }
  });

  it.each(['initial', 'resync'] as const)('%s 读取失败明确报告已收藏但同步失败，不重试网络错误', async (phase) => {
    await login('A');
    const oldLists = deferred<ReturnType<typeof lists>>();
    const networkError = new Error('同步离线');
    api.lists.mockImplementationOnce(() => oldLists.promise).mockRejectedValueOnce(networkError);
    const subscription = store().setSubscribed('new', true);
    const failure = expect(subscription).rejects.toThrow('歌单已收藏，但列表同步失败：同步离线');
    await vi.waitFor(() => expect(api.lists).toHaveBeenCalledTimes(2));
    if (phase === 'resync') {
      await store().deletePlaylist('shared');
      oldLists.resolve(lists('A'));
    } else {
      oldLists.reject(networkError);
    }
    await failure;
    expect(store().playlists).toEqual(phase === 'resync' ? [] : lists('A'));
    expect(api.subscribe).toHaveBeenCalledExactlyOnceWith('new', true);
    expect(api.lists).toHaveBeenCalledTimes(phase === 'resync' ? 3 : 2);
  });

  it.each(['success', 'failure'] as const)('重新同步 %s 晚到时不修改新账号，也不替新账号发请求', async (outcome) => {
    await login('A');
    const oldLists = deferred<ReturnType<typeof lists>>(), freshLists = deferred<ReturnType<typeof lists>>();
    api.lists.mockImplementationOnce(() => oldLists.promise).mockImplementationOnce(() => freshLists.promise);
    const subscription = store().setSubscribed('new', true);
    await vi.waitFor(() => expect(api.lists).toHaveBeenCalledTimes(2));
    await store().deletePlaylist('shared');
    oldLists.resolve(lists('A'));
    await vi.waitFor(() => expect(api.lists).toHaveBeenCalledTimes(3));
    await login('B');
    if (outcome === 'success') freshLists.resolve(lists('A'));
    else freshLists.reject(new Error('旧账号同步失败'));
    await subscription;
    expect(store().playlists).toEqual(lists('B'));
    expect(store().error).toBe('');
    expect(api.lists).toHaveBeenCalledTimes(4);
  });

  it('没有并发移除时只读取一次，不重复提交收藏', async () => {
    await login('A');
    const collected = { ...lists('other', true)[0], id: 'new' };
    api.lists.mockResolvedValueOnce([...lists('A'), collected]);
    await store().setSubscribed(collected.id, true);
    expect(store().playlists).toEqual([...lists('A'), collected]);
    expect(api.subscribe).toHaveBeenCalledExactlyOnceWith(collected.id, true);
    expect(api.lists).toHaveBeenCalledTimes(2);
  });
});

describe('真实网易云 store 的账号世代隔离', () => {
  it.each(['get', 'preload', 'refresh'] as const)('%s 的 A 在途请求不能被 B 的同 ID 歌单复用', async (operation) => {
    await login('A');
    const a = deferred<MusicInfo[]>(), b = deferred<MusicInfo[]>();
    api.songs.mockImplementationOnce(() => a.promise).mockImplementationOnce(() => b.promise);
    const old = operation === 'preload' ? store().preloadPlaylistSongs('shared')
      : operation === 'refresh' ? store().refreshPlaylistSongs('shared') : store().getPlaylistSongs('shared');
    const loginB = await beginLoginWithPendingLists('B');
    const current = store().getPlaylistSongs('shared');
    expect(api.songs).toHaveBeenCalledTimes(2);
    b.resolve([song('B-song')]); a.resolve([song('A-song')]);
    expect(await current).toEqual([song('B-song')]);
    await old;
    loginB.pending.resolve(lists('B')); await loginB.loading;
    expect(await store().getPlaylistSongs('shared')).toEqual([song('B-song')]);
    expect(api.songs).toHaveBeenCalledTimes(2);
  });

  it('切账号立即丢弃已完成缓存，不等待新账号歌单列表', async () => {
    await login('A');
    api.songs.mockResolvedValueOnce([song('A-cached')]).mockResolvedValueOnce([song('B-song')]);
    await store().getPlaylistSongs('shared');
    const loginB = await beginLoginWithPendingLists('B');
    expect(await store().getPlaylistSongs('shared')).toEqual([song('B-song')]);
    loginB.pending.resolve(lists('B')); await loginB.loading;
  });

  it('退出在持久化等待期间即失效；迟到的退出不能清除随后登录的 B', async () => {
    await login('A');
    const a = deferred<MusicInfo[]>(), persisted = deferred<void>();
    api.songs.mockImplementationOnce(() => a.promise).mockResolvedValueOnce([song('B-song')]);
    const old = store().getPlaylistSongs('shared');
    api.patch.mockImplementationOnce(() => persisted.promise);
    const loggingOut = store().logout();
    expect(store().account).toBeNull();
    expect(store().playlists).toEqual([]);
    await login('B');
    expect(await store().getPlaylistSongs('shared')).toEqual([song('B-song')]);
    persisted.resolve(); a.resolve([song('A-late')]);
    await loggingOut; await old;
    expect(store().account?.uid).toBe('B');
    expect(api.cookie).toBe('cookie-B');
    expect(await store().getPlaylistSongs('shared')).toEqual([song('B-song')]);
  });

  it.each(['success', 'failure'] as const)('旧登录校验 %s 不得覆盖新账号或清其 Cookie', async (outcome) => {
    const oldCheck = deferred<ReturnType<typeof account>>();
    api.check.mockImplementationOnce(() => oldCheck.promise);
    const oldLoad = store().load('cookie-A');
    await login('B');
    if (outcome === 'success') oldCheck.resolve(account('A'));
    else oldCheck.reject(new Error('Cookie 过期，请重新登录'));
    await oldLoad;
    expect(store().account?.uid).toBe('B');
    expect(store().playlists).toEqual(lists('B'));
    expect(store().error).toBe('');
    expect(api.cookie).toBe('cookie-B');
    expect(api.patch).not.toHaveBeenCalled();
  });

  it.each(['success', 'failure'] as const)('旧账号歌单刷新 %s 不得覆盖 B 的列表/错误/缓存', async (outcome) => {
    await login('A');
    const oldLists = deferred<ReturnType<typeof lists>>();
    api.lists.mockImplementationOnce(() => oldLists.promise);
    const refresh = store().refreshPlaylists();
    await login('B');
    api.songs.mockResolvedValue([song('B-cached')]);
    await store().getPlaylistSongs('shared');
    if (outcome === 'success') oldLists.resolve(lists('A'));
    else oldLists.reject(new Error('A refresh failed'));
    await refresh;
    expect(store().playlists).toEqual(lists('B'));
    expect(store().error).toBe('');
    expect(await store().getPlaylistSongs('shared')).toEqual([song('B-cached')]);
    expect(api.songs).toHaveBeenCalledTimes(1);
  });

  it.each(['add', 'remove', 'unsubscribe'] as const)('旧账号 %s 响应不能修改 B 的同 ID 歌单', async (operation) => {
    await login('A');
    if (operation === 'unsubscribe') useWyAccountStore.setState({ playlists: lists('A', true) as any });
    const pending = deferred<void>();
    const method = operation === 'add' ? api.add : operation === 'remove' ? api.remove : api.subscribe;
    method.mockImplementationOnce(() => pending.promise);
    const mutation = operation === 'add' ? store().addTracks('shared', [song('A-added')])
      : operation === 'remove' ? store().removeTracks('shared', [song('A-removed')]) : store().setSubscribed('shared', false);
    const completion = operation === 'unsubscribe'
      ? expect(mutation).rejects.toThrow('网易云账号已变更，请重新加载歌单') : mutation;
    await login('B');
    api.songs.mockResolvedValueOnce([song('B-cached')]);
    await store().getPlaylistSongs('shared');
    pending.resolve(); await completion;
    expect(store().playlists).toEqual(lists('B'));
    expect(await store().getPlaylistSongs('shared')).toEqual([song('B-cached')]);
  });

  it('旧收藏触发的列表响应不能覆盖新账号', async () => {
    await login('A');
    const oldLists = deferred<ReturnType<typeof lists>>();
    api.lists.mockImplementationOnce(() => oldLists.promise);
    const subscribed = store().setSubscribed('shared', true);
    await vi.waitFor(() => expect(api.lists).toHaveBeenCalledTimes(2));
    await login('B');
    oldLists.resolve(lists('A')); await subscribed;
    expect(store().playlists).toEqual(lists('B'));
  });

  it('同账号仍合并请求，强制刷新后旧请求不能覆盖缓存或删除新在途请求', async () => {
    await login('A');
    const first = deferred<MusicInfo[]>(), refreshed = deferred<MusicInfo[]>();
    api.songs.mockImplementationOnce(() => first.promise).mockImplementationOnce(() => refreshed.promise);
    const initial = store().getPlaylistSongs('shared');
    const duplicate = store().getPlaylistSongs('shared');
    expect(api.songs).toHaveBeenCalledTimes(1);
    const refresh = store().refreshPlaylistSongs('shared');
    first.resolve([song('Old')]);
    const duringRefresh = store().getPlaylistSongs('shared');
    expect(api.songs).toHaveBeenCalledTimes(2);
    refreshed.resolve([song('New')]);
    expect(await initial).toEqual([song('New')]);
    expect(await duplicate).toEqual([song('New')]);
    expect(await duringRefresh).toEqual([song('New')]); await refresh;
    expect(await store().getPlaylistSongs('shared')).toEqual([song('New')]);
    expect(api.songs).toHaveBeenCalledTimes(2);
  });

  it('退出后重新登录同 uid 也是新世代', async () => {
    await login('A');
    const old = deferred<MusicInfo[]>();
    api.songs.mockImplementationOnce(() => old.promise).mockResolvedValueOnce([song('New-session')]);
    const request = store().getPlaylistSongs('shared');
    await store().logout(); await login('A');
    await store().getPlaylistSongs('shared');
    old.resolve([song('Old-session')]); await request;
    expect(await store().getPlaylistSongs('shared')).toEqual([song('New-session')]);
  });

  it.each(['success', 'failure'] as const)('旧登录列表 %s 不能结束 B 的加载或覆盖其状态', async (outcome) => {
    const loginA = await beginLoginWithPendingLists('A');
    const loginB = await beginLoginWithPendingLists('B');
    if (outcome === 'success') loginA.pending.resolve(lists('A'));
    else loginA.pending.reject(new Error('A list failed'));
    await loginA.loading;
    expect(store().account?.uid).toBe('B');
    expect(store().playlists).toEqual([]);
    expect(store().isLoading).toBe(true);
    expect(store().error).toBe('');
    loginB.pending.resolve(lists('B')); await loginB.loading;
  });

  it('旧歌曲请求失败清理时不能删除 B 的在途请求', async () => {
    await login('A');
    const a = deferred<MusicInfo[]>(), b = deferred<MusicInfo[]>();
    api.songs.mockImplementationOnce(() => a.promise).mockImplementationOnce(() => b.promise);
    const old = store().getPlaylistSongs('shared');
    const rejection = expect(old).rejects.toThrow('A songs failed');
    await login('B');
    const current = store().getPlaylistSongs('shared');
    a.reject(new Error('A songs failed')); await rejection;
    const duplicate = store().getPlaylistSongs('shared');
    expect(api.songs).toHaveBeenCalledTimes(2);
    b.resolve([song('B-song')]);
    expect(await current).toEqual([song('B-song')]);
    expect(await duplicate).toEqual([song('B-song')]);
  });

  it('注销写盘拒绝恢复 Cookie、账号和列表，但不恢复旧缓存或旧在途世代', async () => {
    await login('A');
    const oldSongs = deferred<MusicInfo[]>(), persisted = deferred<void>();
    api.songs.mockResolvedValueOnce([song('A-cached')]).mockImplementationOnce(() => oldSongs.promise)
      .mockResolvedValueOnce([song('A-fresh')]).mockResolvedValueOnce([song('A-current')]);
    await store().getPlaylistSongs('shared');
    const oldRequest = store().getPlaylistSongs('pending');
    api.patch.mockImplementationOnce(() => persisted.promise);
    const logout = store().logout();
    const failure = expect(logout).rejects.toThrow('settings write failed');
    expect(store().account).toBeNull();
    expect(store().playlists).toEqual([]);
    expect(api.cookie).toBe('');
    persisted.reject(new Error('settings write failed')); await failure;
    expect(store().account).toEqual(account('A'));
    expect(store().playlists).toEqual(lists('A'));
    expect(store().isLoading).toBe(false);
    expect(api.cookie).toBe('cookie-A');
    expect(await store().getPlaylistSongs('shared')).toEqual([song('A-fresh')]);
    const current = store().getPlaylistSongs('pending');
    expect(api.songs).toHaveBeenCalledTimes(4);
    expect(await current).toEqual([song('A-current')]);
    oldSongs.resolve([song('A-obsolete')]); await oldRequest;
    expect(await store().getPlaylistSongs('pending')).toEqual([song('A-current')]);
  });

  it.each(['ready', 'checking'] as const)('注销失败迟到不能覆盖期间的新登录（%s）', async (phase) => {
    await login('A');
    const persisted = deferred<void>(), checkB = deferred<ReturnType<typeof account>>();
    api.patch.mockImplementationOnce(() => persisted.promise);
    const logout = store().logout();
    const failure = expect(logout).rejects.toThrow('late logout failure');
    let loginB: Promise<void> | undefined;
    if (phase === 'ready') {
      await login('B');
    } else {
      api.check.mockImplementationOnce(() => checkB.promise);
      api.lists.mockResolvedValueOnce(lists('B'));
      loginB = store().load('cookie-B');
    }
    persisted.reject(new Error('late logout failure')); await failure;
    expect(api.cookie).toBe('cookie-B');
    if (phase === 'checking') {
      expect(store().account).toBeNull();
      expect(store().isLoading).toBe(true);
      checkB.resolve(account('B')); await loginB;
    }
    expect(store().account).toEqual(account('B'));
    expect(store().playlists).toEqual(lists('B'));
  });

});
