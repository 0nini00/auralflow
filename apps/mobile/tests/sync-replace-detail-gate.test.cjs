const assert = require("node:assert/strict");
const test = require("node:test");
const { createLoader, mobileRequire } = require("./helpers/loadTs.cjs");

const PLAYLISTS_KEY = "auralflow.mobile.localPlaylists";

function setup() {
  const memory = new Map();
  const storage = {
    getItem: async key => memory.get(key) ?? null,
    setItem: async (key, value) => { memory.set(key, value); },
    removeItem: async key => { memory.delete(key); },
    multiGet: async keys => keys.map(key => [key, memory.get(key) ?? null]),
    multiSet: async pairs => { for (const [key, value] of pairs) memory.set(key, value); },
    multiRemove: async keys => { for (const key of keys) memory.delete(key); },
  };
  const { createStore } = mobileRequire("zustand/vanilla");
  const load = createLoader({
    zustand: { create: createStore },
    "@react-native-async-storage/async-storage": storage,
    "../services/txPlaylistService": { getTxPlaylistDetail: async () => { throw new Error("tx fixture"); } },
    "../services/wyPlaylistService": {
      getUserPlaylists: async () => [],
      getPlaylistDetail: async () => [],
      addPlaylistTracks: async () => {},
      removePlaylistTracks: async () => {},
      subscribePlaylist: async () => {},
      createWyPlaylist: async () => {},
      updateWyPlaylistInfo: async () => {},
      deleteWyPlaylist: async () => {},
    },
    "./accountStore": { useAccountStore: { getState: () => ({ isLoggedIn: false, user: null }) } },
    "@/services/logger": { logger: { warn() {}, error() {}, info() {} } },
  });
  const store = load("src/stores/playlistStore.ts").usePlaylistStore;
  return { store };
}

test("同步覆盖歌单后，在途详情慢响应不能把已清除的详情写回", async () => {
  const { store } = setup();
  await store.getState().loadLocalPlaylists();
  store.setState({ playlists: [{ id: "101", source: "wy", name: "本地引用" }] });

  // 详情请求挂起（模拟慢网）：fetchPlaylistDetail 先清槽位并登记在途
  const playlist = { id: "101", source: "wy", name: "本地引用" };
  store.setState({ playlists: [playlist] });
  const pending = store.getState().fetchPlaylistDetail("101", "wy", playlist);
  await new Promise(setImmediate);

  // 同步整体覆盖：详情槽位被清空
  store.getState().replaceAllFromSync([]);
  assert.equal(store.getState().currentPlaylist, null);
  assert.deepEqual(store.getState().currentPlaylistSongs, []);

  // 慢详情返回：不得复活
  await pending.catch(() => {});
  assert.equal(store.getState().currentPlaylist, null, "同步覆盖后在途详情不能写回");
  assert.deepEqual(store.getState().currentPlaylistSongs, []);
});

test("clearPlaylists 后在途详情同样不复活（行为不变式保持）", async () => {
  const { store } = setup();
  const playlist = { id: "202", source: "wy", name: "另一引用" };
  store.setState({ playlists: [playlist] });
  const pending = store.getState().fetchPlaylistDetail("202", "wy", playlist);
  await new Promise(setImmediate);
  store.getState().clearPlaylists();
  await pending.catch(() => {});
  assert.equal(store.getState().currentPlaylist, null);
});
