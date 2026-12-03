const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { createLoader, mobileRoot } = require("./helpers/loadTs.cjs");

const readSource = (file) => fs.readFileSync(path.join(mobileRoot, "src", file), "utf8");

test("我的不再通过专用登录条件添加资产入口", () => {
  assert.equal(/isWyLoggedIn|wyAccountActions/.test(readSource("screens/MyMusicScreen.tsx")), false);
});

for (const screen of ["FollowedArtistsScreen", "SubscribedAlbumsScreen"]) {
  test(`${screen} 专属页面已删除`, () => {
    assert.equal(fs.existsSync(path.join(mobileRoot, "src/screens", `${screen}.tsx`)), false);
  });
}

test("移动端不再保留专属入口、路由、服务或歌手专辑订阅调用", () => {
  const sourceRoot = path.join(mobileRoot, "src");
  const removedFeature = /FollowedArtists|SubscribedAlbums|关注(?:的)?歌手|收藏(?:的)?专辑|\/(?:artist|album)\/(?:sub|unsub|follow|unfollow)|(?:artist|album)[._](?:sub|unsub|follow)|(?:subscribe|unsubscribe|follow|unfollow)(?:Artist|Album)/i;
  const offenders = fs.readdirSync(sourceRoot, { recursive: true })
    .filter((file) => /\.[jt]sx?$/.test(file))
    .filter((file) => removedFeature.test(readSource(file)));
  assert.deepEqual(offenders, []);
});

test("普通详情、歌曲收藏、歌单和相似歌曲的路由注册及类型仍保留", () => {
  const navigator = readSource("navigation/RootNavigator.tsx");
  const types = readSource("navigation/types.ts");
  for (const route of ["ArtistDetail", "AlbumDetail", "LikedSongs", "History", "PlaylistDetail", "LocalPlaylistDetail", "SimilarSongs", "ListeningStats"]) {
    assert.match(navigator, new RegExp(`name="${route}"`));
    assert.match(types, new RegExp(`\\b${route}:`));
  }
  for (const screen of ["ArtistDetailScreen", "AlbumDetailScreen", "LikedSongsScreen"]) {
    assert.equal(fs.existsSync(path.join(mobileRoot, "src/screens", `${screen}.tsx`)), true);
  }
});

test("普通歌手和专辑详情保持 push 导航及父歌手参数", () => {
  const dispatched = [];
  const load = createLoader({
    "@react-navigation/native": {
      // 2026-10 重构：根容器从 Drawer 改为 Stack，push 直接派发给根栈，
      // 不再需要 getRootState() 定位 Main 分支的 key。
      createNavigationContainerRef: () => ({
        isReady: () => true,
        dispatch: (action) => dispatched.push(action),
      }),
      StackActions: { push: (name, params) => ({ type: "PUSH", payload: { name, params } }) },
    },
    "@/stores/settingsCategoryStore": {},
    "@/stores/librarySectionStore": {
      useLibrarySectionStore: { getState: () => ({ requestSection: () => {} }) },
    },
  });
  const navigation = load("src/navigation/navigationRef.ts");
  assert.equal(navigation.openFollowedArtistsScreen, undefined);
  assert.equal(navigation.openSubscribedAlbumsScreen, undefined);
  const artist = { id: "artist-1", name: "歌手", source: "wy" };
  const album = { id: "album-1", name: "专辑", artistName: "歌手", source: "wy" };
  navigation.openArtistDetailScreen(artist);
  navigation.openAlbumDetailScreen(album, artist);
  assert.deepEqual(dispatched, [
    { type: "PUSH", payload: { name: "ArtistDetail", params: { artist } } },
    { type: "PUSH", payload: { name: "AlbumDetail", params: { album, parentArtist: artist } } },
  ]);
});

function loadAssets(cookie, postWyWeapi) {
  return createLoader({
    "./wyAccountService": { getWyCookie: async () => cookie },
    "./wyPlaylistService": { postWyWeapi },
  })("src/services/wyAssetService.ts");
}

test("资产服务不再导出歌手关注和专辑收藏 API", () => {
  const assets = loadAssets("test-cookie", () => assert.fail("加载模块不应发起网络请求"));
  assert.equal(assets.getFollowedArtists, undefined);
  assert.equal(assets.getSubscribedAlbums, undefined);
  assert.equal(typeof assets.getSimilarSongs, "function");
});

test("相似歌曲保留原请求、真实歌曲映射及无 ID 过滤", async () => {
  const requests = [];
  const assets = loadAssets("test-cookie", async (...args) => {
    requests.push(args);
    return { code: 200, songs: [{ id: 42, name: "歌曲", ar: [{ id: 7, name: "歌手" }], al: { name: "专辑" }, dt: 120000 }, {}] };
  });
  const songs = await assets.getSimilarSongs("song-1", 10, 20);
  assert.deepEqual(requests, [["/v1/discovery/simiSong", { songid: "song-1", limit: 10, offset: 20 }, "test-cookie"]]);
  assert.equal(songs.length, 1);
  assert.equal(songs[0].id, "42");
  assert.equal(songs[0].singer, "歌手");
  assert.equal(songs[0].albumName, "专辑");
  assert.equal(songs[0].interval, 120);
});

test("相似歌曲未登录和远端失败仍明确抛错", async () => {
  const signedOut = loadAssets(null, () => assert.fail("未登录不得发起请求"));
  await assert.rejects(signedOut.getSimilarSongs("song-1"), /请先登录/);
  const rejected = loadAssets("test-cookie", async () => ({ code: 500, message: "服务错误" }));
  await assert.rejects(rejected.getSimilarSongs("song-1"), /服务错误/);
});

test("歌单订阅请求和收藏歌单分组不受歌手专辑移除影响", async () => {
  const load = createLoader({});
  const { changeWyPlaylistSubscription } = load("../../packages/core/src/wy-playlist.ts");
  const { buildWyPlaylistGroups } = load("src/services/libraryPlaylistGroups.ts");
  for (const subscribe of [true, false]) {
    const requests = [];
    await changeWyPlaylistSubscription("12345", subscribe, async (...args) => { requests.push(args); return { code: 200 }; });
    assert.deepEqual(requests, [[`/playlist/${subscribe ? "subscribe" : "unsubscribe"}`, { id: "12345" }, { pcCookie: true }]]);
  }
  const playlist = { id: "playlist-1", source: "wy", subscribed: true };
  const collected = buildWyPlaylistGroups([playlist], "user-1", undefined).find((group) => group.key === "collected");
  assert.deepEqual(collected.playlists, [playlist]);
  assert.equal(collected.count, 1);
});
