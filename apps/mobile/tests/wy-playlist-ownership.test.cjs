const assert = require("node:assert/strict");
const test = require("node:test");
const { createLoader, deferred, mobileRequire } = require("./helpers/loadTs.cjs");

const song = { id: "100", source: "wy", name: "歌曲", singer: "歌手" };
const owned = {
  id: "1", source: "wy", name: "自建", trackCount: 23, subscribed: false,
  creator: { userId: "A", nickname: "A" },
};
const reference = { id: "2", source: "wy", name: "同步引用", trackCount: 0 };
const other = { ...owned, id: "3", creator: { userId: "B", nickname: "B" } };
const collected = { ...other, id: "4", subscribed: true };
const loadModel = createLoader({});
const selection = loadModel("src/services/localPlaylistSelectionModel.ts");
const groups = loadModel("src/services/libraryPlaylistGroups.ts");
const detail = loadModel("src/services/playlistDetailActions.ts");

test("添加候选仅包含当前账号创建的歌单，未知归属不能被 subscribed=false 授权", () => {
  const playlists = [owned, reference, other, collected, { ...reference, id: "5", subscribed: false }];
  const options = selection.buildOwnedWyPlaylistSongOptions(playlists, song, "A");
  assert.deepEqual(options.map(item => item.id), [owned.id]);
  assert.equal(options[0].trackCount, 23);
});

test("本人空歌单、红心歌单和缺少收藏标记的本人歌单仍可添加", () => {
  const playlists = [
    { ...owned, trackCount: 0 },
    { ...owned, id: "2", specialType: 5 },
    { ...owned, id: "3", subscribed: undefined },
    { ...owned, id: "4", subscribed: true },
  ];
  const options = selection.buildOwnedWyPlaylistSongOptions(playlists, song, "A");
  assert.deepEqual(options.map(item => item.id), ["1", "2", "3"]);
  assert.equal(options[0].trackCount, 0);
});

test("未登录和非网易云歌曲不能得到云端写入候选", () => {
  assert.deepEqual(selection.buildOwnedWyPlaylistSongOptions([owned], song, undefined), []);
  assert.deepEqual(selection.buildOwnedWyPlaylistSongOptions([owned], song, ""), []);
  assert.deepEqual(selection.buildOwnedWyPlaylistSongOptions([owned], { ...song, source: "tx" }, "A"), []);
});

test("歌单分组和详情删除入口使用相同账号归属规则", () => {
  const playlists = [owned, reference, other, collected, { ...owned, id: "5", source: "tx" }];
  const result = groups.buildWyPlaylistGroups(playlists, "A", undefined);
  assert.deepEqual(result[0].playlists.map(item => item.id), [owned.id]);
  assert.deepEqual(result[1].playlists.map(item => item.id), [collected.id]);
  for (const playlist of playlists) {
    assert.equal(detail.canRemoveSongsFromPlaylistDetail(playlist, "A"), playlist === owned);
  }
  assert.equal(detail.canRemoveSongsFromPlaylistDetail(owned, undefined), false);
});

function fixture({ userId = "A", read = async () => [owned], write = async () => [], readSongs = async () => [song] } = {}) {
  const { createStore } = mobileRequire("zustand/vanilla");
  const account = createStore(() => ({ isLoggedIn: Boolean(userId), user: userId ? { userId } : null }));
  const calls = [];
  const load = createLoader({
    zustand: { create: createStore },
    "@react-native-async-storage/async-storage": { getItem: async () => null, setItem: async () => {} },
    "./accountStore": { useAccountStore: account },
    "../services/txPlaylistService": {},
    "@/services/logger": { logger: { warn() {} } },
    "../services/wyPlaylistService": {
      getUserPlaylists: read,
      getPlaylistDetail: readSongs,
      deleteWyPlaylist: async (...args) => { calls.push(["delete", ...args]); await write(); },
      subscribePlaylist: async (...args) => { calls.push(["subscribe", ...args]); await write(); },
      addPlaylistTracks: async (...args) => { calls.push(["add", ...args]); return write(); },
      removePlaylistTracks: async (...args) => { calls.push(["del", ...args]); return write(); },
    },
  });
  const store = load("src/stores/playlistStore.ts").usePlaylistStore;
  return { store, account, calls };
}

test("删除自建歌单只允许当前账号的普通网易云歌单", async () => {
  for (const playlist of [reference, other, collected, { ...owned, specialType: 5 }, { ...owned, source: "tx" }]) {
    const h = fixture();
    h.store.setState({ playlists: [playlist] });
    await assert.rejects(h.store.getState().deleteWyPlaylist(playlist.id));
    assert.deepEqual(h.calls, []);
    assert.deepEqual(h.store.getState().playlists, [playlist]);
  }
});

for (const operation of ["delete", "unsubscribe"]) {
  const target = operation === "delete" ? owned : collected;
  const run = h => operation === "delete"
    ? h.store.getState().deleteWyPlaylist(target.id)
    : h.store.getState().setWyPlaylistSubscribed("A", target, false);

  test(`${operation} 服务端确认前保留歌单，成功后移除列表与当前详情`, async () => {
    const pending = deferred();
    const h = fixture({ write: () => pending.promise });
    const sameIdOtherSource = { ...target, source: "tx" };
    h.store.setState({ playlists: [target, sameIdOtherSource], currentPlaylist: target, currentPlaylistSongs: [song] });
    const request = run(h);
    assert.equal(h.store.getState().playlists.length, 2);
    assert.deepEqual(h.store.getState().currentPlaylistSongs, [song]);
    pending.resolve(); await request;
    assert.deepEqual(h.store.getState().playlists, [sameIdOtherSource]);
    assert.equal(h.store.getState().currentPlaylist, null);
    assert.deepEqual(h.store.getState().currentPlaylistSongs, []);
  });

  test(`${operation} 失败保留可见歌曲、列表和错误对象`, async () => {
    const failure = new Error("code=501");
    const h = fixture({ write: async () => { throw failure; } });
    h.store.setState({ playlists: [target], currentPlaylist: target, currentPlaylistSongs: [song], error: null });
    await assert.rejects(run(h), error => error === failure);
    assert.deepEqual(h.store.getState().playlists, [target]);
    assert.deepEqual(h.store.getState().currentPlaylistSongs, [song]);
    assert.equal(h.store.getState().error, null, "操作错误由弹窗处理，不能用详情错误隐藏已加载歌曲");
  });

  test(`${operation} 不清除其他来源同 ID 的详情`, async () => {
    const h = fixture();
    const opened = { ...target, source: "tx" };
    h.store.setState({ playlists: [target], currentPlaylist: opened, currentPlaylistSongs: [song] });
    await run(h);
    assert.deepEqual(h.store.getState().currentPlaylist, opened);
    assert.deepEqual(h.store.getState().currentPlaylistSongs, [song]);
  });

  test(`${operation} 完成后旧列表和旧详情响应不能恢复歌单`, async () => {
    const lists = deferred(), songs = deferred();
    const h = fixture({ read: () => lists.promise, readSongs: () => songs.promise });
    h.store.setState({ playlists: [target], currentPlaylist: target, currentPlaylistSongs: [song] });
    const oldList = h.store.getState().fetchPlaylists("A");
    const oldDetail = h.store.getState().fetchPlaylistDetail(target.id, "wy", target);
    await run(h);
    lists.resolve([target]); songs.resolve([song]);
    await oldList; await oldDetail;
    assert.deepEqual(h.store.getState().playlists, []);
    assert.equal(h.store.getState().currentPlaylist, null);
    assert.deepEqual(h.store.getState().currentPlaylistSongs, []);
    assert.equal(h.store.getState().loading, false);
    assert.equal(h.store.getState().playlistsLoading, false);
  });

  test(`${operation} 旧账号响应不修改新账号歌单或详情`, async () => {
    const pending = deferred();
    const h = fixture({ write: () => pending.promise });
    h.store.setState({ playlists: [target], currentPlaylist: target, currentPlaylistSongs: [song] });
    const request = run(h);
    const failure = assert.rejects(request, /账号已变更/);
    h.account.setState({ user: { userId: "B" } });
    const replacement = { ...target, name: "B 的歌单" };
    h.store.setState({ playlists: [replacement], currentPlaylist: replacement, error: null });
    pending.resolve(); await failure;
    assert.deepEqual(h.store.getState().playlists, [replacement]);
    assert.deepEqual(h.store.getState().currentPlaylist, replacement);
    assert.equal(h.store.getState().error, null);
  });

  test(`${operation} 同账号资料刷新不能使成功的删除失效`, async () => {
    const pending = deferred();
    const h = fixture({ write: () => pending.promise });
    h.store.setState({ playlists: [target] });
    const request = run(h);
    h.account.setState({ user: { userId: "A", nickname: "新昵称" } });
    pending.resolve(); await request;
    assert.deepEqual(h.store.getState().playlists, []);
  });
}

for (const action of ["addSongToWyPlaylist", "removeSongFromWyPlaylist"]) {
  test(`${action} 拒绝收藏、同步引用、他人歌单及未登录的直接调用`, async () => {
    for (const playlist of [reference, other, collected, { ...reference, subscribed: false }]) {
      const h = fixture();
      h.store.setState({ playlists: [playlist] });
      await assert.rejects(h.store.getState()[action](playlist.id, song), /当前账号.*创建/);
      assert.equal(h.calls.length, 0);
      assert.deepEqual(h.store.getState().playlists, [playlist]);
    }
    const h = fixture({ userId: null });
    h.store.setState({ playlists: [owned] });
    await assert.rejects(h.store.getState()[action](owned.id, song), /当前账号.*创建/);
    assert.equal(h.calls.length, 0);
  });
}

test("本人添加成功后才发布歌曲和计数", async () => {
  const pending = deferred();
  const h = fixture({ write: () => pending.promise });
  h.store.setState({ playlists: [owned], currentPlaylist: owned, currentPlaylistSongs: [] });
  const request = h.store.getState().addSongToWyPlaylist(owned.id, song);
  assert.equal(h.store.getState().playlists[0].trackCount, 23);
  pending.resolve([song.id]);
  await request;
  assert.deepEqual(h.calls, [["add", owned.id, [song.id]]]);
  assert.equal(h.store.getState().playlists[0].trackCount, 1);
  assert.deepEqual(h.store.getState().currentPlaylistSongs, [song]);
});

for (const action of ["addSongToWyPlaylist", "removeSongFromWyPlaylist"]) {
  const adding = action === "addSongToWyPlaylist";
  const first = { ...song, id: "first" }, last = { ...song, id: "last" };
  const stale = { ...song, id: "stale" };
  const trackIds = adding ? [last.id, "unknown", song.id, first.id] : [last.id, "unknown", first.id];
  const expectedSongs = adding ? [last, song, first] : [last, first];

  test(`${action} 以远端全集计数、排序和去除旧歌曲，重复操作不累加`, async () => {
    const h = fixture({ write: async () => trackIds });
    h.store.setState({ playlists: [owned], currentPlaylist: owned, currentPlaylistSongs: [first, stale, song, last] });
    await h.store.getState()[action](owned.id, song);
    await h.store.getState()[action](owned.id, song);
    assert.equal(h.store.getState().playlists[0].trackCount, trackIds.length);
    assert.equal(h.store.getState().currentPlaylist.trackCount, trackIds.length);
    assert.deepEqual(h.store.getState().currentPlaylistSongs, expectedSongs);
  });

  for (const outcome of ["success", "failure"]) {
    test(`${action} 成功后旧详情与整表 ${outcome} 不能覆盖已确认的曲目和计数`, async () => {
      const lists = deferred(), songs = deferred();
      const h = fixture({ write: async () => trackIds, read: () => lists.promise, readSongs: () => songs.promise });
      h.store.setState({ playlists: [owned], currentPlaylist: owned, currentPlaylistSongs: [first, stale, song, last] });
      const oldList = h.store.getState().fetchPlaylists("A");
      const oldDetail = h.store.getState().fetchPlaylistDetail(owned.id, "wy", owned);
      await h.store.getState()[action](owned.id, song);
      if (outcome === "success") {
        lists.resolve([owned]); songs.resolve([stale]);
      } else {
        lists.reject(new Error("旧整表失败")); songs.reject(new Error("旧详情失败"));
      }
      await oldList; await oldDetail;
      assert.equal(h.store.getState().playlists[0].trackCount, trackIds.length);
      assert.equal(h.store.getState().currentPlaylist.trackCount, trackIds.length);
      assert.deepEqual(h.store.getState().currentPlaylistSongs, expectedSongs);
      assert.equal(h.store.getState().loading, false);
      assert.equal(h.store.getState().playlistsLoading, false);
      assert.equal(h.store.getState().error, null);
      assert.equal(h.store.getState().playlistsError, null);
    });
  }

  test(`${action} 等待期间切换账号，成功响应不得污染新账号`, async () => {
    const pending = deferred();
    const h = fixture({ write: () => pending.promise });
    h.store.setState({ playlists: [owned], currentPlaylist: owned, currentPlaylistSongs: [song] });
    const mutation = h.store.getState()[action](owned.id, song);
    const rejection = assert.rejects(mutation, /账号已变更/);
    h.account.setState({ user: { userId: "B" } });
    const replacement = { ...owned, creator: { userId: "B" }, name: "新账号歌单" };
    h.store.setState({ playlists: [replacement], currentPlaylist: replacement, error: null });
    pending.resolve(trackIds); await rejection;
    assert.deepEqual(h.store.getState().playlists, [replacement]);
    assert.deepEqual(h.store.getState().currentPlaylist, replacement);
    assert.deepEqual(h.store.getState().currentPlaylistSongs, [song]);
    assert.equal(h.store.getState().error, null);
  });

  test(`${action} 不取消另一歌单的详情请求或改变其曲目`, async () => {
    const pending = deferred();
    const h = fixture({ write: async () => trackIds, readSongs: () => pending.promise });
    h.store.setState({ playlists: [owned, other], currentPlaylist: owned, currentPlaylistSongs: [song] });
    const detail = h.store.getState().fetchPlaylistDetail(other.id, "wy", other);
    await h.store.getState()[action](owned.id, song);
    assert.equal(h.store.getState().loading, true);
    pending.resolve([last]); await detail;
    assert.equal(h.store.getState().currentPlaylist.id, other.id);
    assert.deepEqual(h.store.getState().currentPlaylistSongs, [last]);
  });
}

test("添加到另一歌单被拒绝时，弹窗收到错误原文，已打开的详情仍保留曲目和计数", async () => {
  const message = "检测到您的网络环境存在风险，请稍后再试";
  const { store } = fixture({ write: async () => { throw new Error(message); } });
  const opened = { ...collected, trackCount: 1 };
  store.setState({ playlists: [opened, owned], currentPlaylist: opened, currentPlaylistSongs: [song] });

  await assert.rejects(store.getState().addSongToWyPlaylist(owned.id, song), { message });

  const { error, currentPlaylist, currentPlaylistSongs, playlists } = store.getState();
  assert.equal(error, null, "详情页遇到错误会隐藏已加载的曲目");
  assert.deepEqual(currentPlaylistSongs, [song]);
  assert.equal(currentPlaylist.id, opened.id);
  assert.equal(currentPlaylist.trackCount, 1);
  assert.deepEqual(playlists.map((playlist) => playlist.trackCount), [1, 23]);
});

test("在线刷新替换同步引用并恢复真实歌曲数", async () => {
  const h = fixture();
  h.store.getState().replaceAllFromSync([{ ...reference, id: owned.id }]);
  assert.deepEqual(selection.buildOwnedWyPlaylistSongOptions(h.store.getState().playlists, song, "A"), []);
  assert.deepEqual(await h.store.getState().fetchPlaylists("A"), { ok: true });
  assert.equal(selection.buildOwnedWyPlaylistSongOptions(h.store.getState().playlists, song, "A")[0].trackCount, 23);
  await h.store.getState().mergeFromSync({ cloudPlaylists: [{ ...reference, id: owned.id, updatedAt: 9000 }, reference], localPlaylists: [] });
  assert.deepEqual(selection.buildOwnedWyPlaylistSongOptions(h.store.getState().playlists, song, "A").map(item => [item.id, item.trackCount]), [[owned.id, 23]]);
});

test("在线刷新失败显式返回错误，不能被调用者当作成功", async () => {
  const h = fixture({ read: async () => { throw new Error("offline"); } });
  h.store.setState({ playlists: [owned] });
  assert.deepEqual(await h.store.getState().fetchPlaylists("A"), { ok: false, error: "offline" });
  assert.equal(h.store.getState().playlistsLoading, false);
  assert.equal(h.store.getState().playlistsError, "offline");
});

for (const staleFailure of [false, true]) {
  test(`旧账号刷新${staleFailure ? "失败" : "成功"}不能覆盖新账号歌单`, async () => {
    const pending = deferred();
    const h = fixture({ read: id => id === "A" ? pending.promise : Promise.resolve([other]) });
    const oldRequest = h.store.getState().fetchPlaylists("A");
    h.account.setState({ user: { userId: "B" } });
    await h.store.getState().fetchPlaylists("B");
    if (staleFailure) pending.reject(new Error("old failure"));
    else pending.resolve([owned]);
    const result = await oldRequest;
    assert.deepEqual(h.store.getState().playlists, [other]);
    assert.equal(h.store.getState().error, null);
    assert.equal(result?.ok, false);
  });
}

test("同账号旧刷新晚到不能覆盖新刷新", async () => {
  const pending = deferred();
  let first = true;
  const latest = { ...owned, trackCount: 27 };
  const h = fixture({ read: () => { if (first) { first = false; return pending.promise; } return Promise.resolve([latest]); } });
  const oldRequest = h.store.getState().fetchPlaylists("A");
  await h.store.getState().fetchPlaylists("A");
  pending.resolve([owned]);
  const result = await oldRequest;
  assert.deepEqual(h.store.getState().playlists, [latest]);
  assert.equal(result?.ok, false);
});

test("退出账号或清空歌单后在途刷新不得恢复旧列表", async () => {
  for (const clear of [false, true]) {
    const pending = deferred();
    const h = fixture({ read: () => pending.promise });
    const request = h.store.getState().fetchPlaylists("A");
    if (clear) h.store.getState().clearPlaylists();
    else h.account.setState({ isLoggedIn: false, user: null });
    pending.resolve([owned]);
    const result = await request;
    assert.deepEqual(h.store.getState().playlists, []);
    assert.equal(result?.ok, false);
    assert.equal(h.store.getState().playlistsLoading, false);
  }
});

test("添加弹窗刷新列表失败不污染已打开的歌单详情", async () => {
  const pending = deferred();
  const h = fixture({ read: () => pending.promise });
  h.store.setState({ currentPlaylist: owned, currentPlaylistSongs: [song], loading: false, error: null });
  const request = h.store.getState().fetchPlaylists("A");
  assert.equal(h.store.getState().loading, false);
  assert.equal(h.store.getState().playlistsLoading, true);
  pending.reject(new Error("offline"));
  assert.deepEqual(await request, { ok: false, error: "offline" });
  assert.equal(h.store.getState().error, null);
  assert.equal(h.store.getState().playlistsError, "offline");
  assert.deepEqual(h.store.getState().currentPlaylistSongs, [song]);
});

test("列表刷新成功不清除另一项详情请求的加载和错误状态", async () => {
  const h = fixture();
  h.store.setState({ loading: true, error: "详情加载失败" });
  await h.store.getState().fetchPlaylists("A");
  assert.equal(h.store.getState().loading, true);
  assert.equal(h.store.getState().error, "详情加载失败");
  assert.equal(h.store.getState().playlistsLoading, false);
  assert.equal(h.store.getState().playlistsError, null);
});
