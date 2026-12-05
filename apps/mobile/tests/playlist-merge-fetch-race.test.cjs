// fetchPlaylists 的列表写入必须与 mergeFromSync 共用串行边界：
// 云端列表晚于合并完成时，不得把合并结果整体覆盖掉。
const assert = require("node:assert/strict");
const test = require("node:test");
const { createLoader, deferred, mobileRequire } = require("./helpers/loadTs.cjs");

const cloud = id => ({ id, source: "wy", name: `云端 ${id}`, updatedAt: 100 });
const cloudNewer = (id, updatedAt) => ({ id, source: "wy", name: `云端新版 ${id}`, updatedAt });

function setup({ networkGate }) {
  const memory = new Map();
  const storage = {
    getItem: async key => memory.get(key) ?? null,
    setItem: async (key, value) => { memory.set(key, value); },
    removeItem: async key => { memory.delete(key); },
  };
  const { createStore } = mobileRequire("zustand/vanilla");
  const load = createLoader({
    zustand: { create: createStore },
    "@react-native-async-storage/async-storage": storage,
    "../services/wyPlaylistService": {
      getUserPlaylists: async () => { await networkGate.promise; return [cloudNewer("remote", 200)]; },
      getPlaylistDetail: async () => [],
      addPlaylistTracks: async () => {},
      removePlaylistTracks: async () => {},
      subscribePlaylist: async () => {},
      createWyPlaylist: async () => {},
      updateWyPlaylistInfo: async () => {},
      deleteWyPlaylist: async () => {},
    },
    "../services/txPlaylistService": {},
    "./accountStore": { useAccountStore: { getState: () => ({ isLoggedIn: true, user: { userId: "u1" } }) } },
    "@/services/logger": { logger: { warn() {}, error() {}, info() {} } },
  });
  return { store: load("src/stores/playlistStore.ts").usePlaylistStore };
}

test("fetchPlaylists 与 mergeFromSync 交错时合并结果不被覆盖", async () => {
  const networkGate = deferred();
  const { store } = setup({ networkGate });

  store.setState({ playlists: [cloud("existing")] });
  const fetching = store.getState().fetchPlaylists("u1");
  // 网络挂起期间同步合并落一笔（新增本地独有的云端引用）
  await store.getState().mergeFromSync({ cloudPlaylists: [cloud("merged")], localPlaylists: [] });
  assert.deepEqual(
    store.getState().playlists.map(p => p.id),
    ["existing", "merged"],
    "合并结果必须先落进状态",
  );

  // 网络返回（晚于合并完成）：fetch 的写入不得覆盖合并结果
  await actResolve(networkGate);
  const result = await fetching;
  assert.equal(result.ok, true);
  const ids = store.getState().playlists.map(p => p.id);
  assert.ok(ids.includes("merged"), `合并结果被 fetch 覆盖丢失：${ids}`);
  assert.ok(ids.includes("remote"), `fetch 结果未写入：${ids}`);
});

test("fetchPlaylists 失败不覆盖已合并的列表", async () => {
  const failing = { promise: Promise.reject(new Error("network down")) };
  failing.promise.catch(() => undefined);
  const { store } = setup({ networkGate: failing });
  store.setState({ playlists: [cloud("existing")] });
  const result = await store.getState().fetchPlaylists("u1");
  assert.equal(result.ok, false);
  await store.getState().mergeFromSync({ cloudPlaylists: [cloud("merged")], localPlaylists: [] });
  assert.ok(store.getState().playlists.some(p => p.id === "merged"));
  assert.equal(store.getState().playlistsError, "network down", "失败原因必须可见");
});

async function actResolve(gate) {
  gate.resolve();
  await new Promise(resolve => setImmediate(resolve));
}
