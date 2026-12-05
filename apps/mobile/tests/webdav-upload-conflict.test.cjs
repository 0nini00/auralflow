const assert = require("node:assert/strict");
const test = require("node:test");
const { createLoader, mobileRequire } = require("./helpers/loadTs.cjs");

// 上传方向冲突检测：上传前现读云端，云端 lastModified 比本地同步标记新（超出容忍窗）
// 时手动上传被拒绝并引导强制上传；云端时间无法解析时 fail-closed 拒绝；force=true 跳过守卫。
// 自动同步（先合并下载）的上传不做检查——它上传的就是刚与云端合并过的并集。

const CONFIG_KEY = "auralflow.mobile.webdavConfig";
const META_PREFIX = "auralflow.mobile.webdavMeta:";
const LOCAL_TIME = 200000;
const CLOUD_NEWER = 300000;
const CLOUD_OLDER = 100000;

function song(id) { return { id, name: id, source: "wy", singer: "fixture", albumName: "fixture" }; }

function remotePlaylists(lastModified) {
  return {
    version: "3",
    ...(lastModified === undefined ? {} : { lastModified }),
    data: { loveList: [], defaultList: [], userList: [{ id: "a", name: "a", source: "local", list: [song("x")], createdAt: 1, updatedAt: LOCAL_TIME }] },
    playHistory: [],
  };
}

function setup({ remote, initialMeta = { lastModified: LOCAL_TIME, itemCount: 1 } } = {}) {
  const memory = new Map([
    [CONFIG_KEY, JSON.stringify({ url: "https://fixture.invalid", username: "fixture", autoSyncPlaylists: false })],
  ]);
  if (initialMeta) {
    memory.set(META_PREFIX + "playlists", JSON.stringify(initialMeta));
    memory.set(META_PREFIX + "sources", JSON.stringify(initialMeta));
  }
  const requests = [];
  const uploads = [];
  const playlists = (() => {
    const { createStore } = mobileRequire("zustand/vanilla");
    return createStore(() => ({
      playlists: [], localPlaylists: [], currentPlaylist: null, currentPlaylistSongs: [],
      loadLocalPlaylists: async () => {}, mergeFromSync: async () => {}, replaceAllFromSync: () => {},
    }));
  })();
  const history = { getState: () => ({ entries: [], loadHistory: async () => {}, mergeHistory: async () => {}, replaceAllHistory: async () => {} }) };
  const favorites = { getState: () => ({ favorites: [], loadFromStorage: async () => {}, mergeAll: async () => {}, replaceAll: async () => {} }) };
  const sourceStore = { getState: () => ({ sources: [{ id: "s", script: "x" }], loadFromStorage: async () => {} }) };
  const load = createLoader({
    zustand: { create: playlists.init },
    "@react-native-async-storage/async-storage": {
      getItem: async key => memory.get(key) ?? null,
      setItem: async (key, value) => { memory.set(key, value); },
      removeItem: async key => { memory.delete(key); },
      multiGet: async keys => keys.map(k => [k, memory.get(k) ?? null]),
      multiSet: async pairs => { for (const [k, v] of pairs) memory.set(k, v); },
      multiRemove: async keys => { for (const k of keys) memory.delete(k); },
    },
    "../stores/playlistStore": { usePlaylistStore: playlists },
    "../stores/favoritesStore": { useFavoritesStore: favorites },
    "../stores/historyStore": { useHistoryStore: history },
    "../stores/customSourceStore": { useCustomSourceStore: sourceStore },
    pako: mobileRequire("pako"),
    "@/services/secureStorageService": { getSecureItem: async () => "fixture-only", setSecureItem: async () => {}, removeSecureItem: async () => {} },
    "@/services/webdavUrlModel": { assertHttpsWebdavUrl(url) { new URL(url); } },
    "@/services/logger": { logger: { warn() {}, error() {}, info() {} } },
    "@/utils/fetchWithTimeout": { fetchWithTimeout: async (_url, init) => {
      requests.push({ method: init.method, path: new URL(_url).pathname });
      if (init.method === "GET") {
        if (!remote) return { ok: false, status: 404, statusText: "Not Found", text: async () => "" };
        // 音源文件与歌单文件共用同一个 fixture：音源回一份带同样 lastModified 的 v2 文件。
        if (new URL(_url).pathname.endsWith("user_apis.json")) {
          return { ok: true, status: 200, text: async () => JSON.stringify({ version: "2", lastModified: remote.lastModified, data: [] }) };
        }
        return { ok: true, status: 200, text: async () => JSON.stringify(remote) };
      }
      if (init.method === "PROPFIND") return { ok: true, status: 207, statusText: "", text: async () => "" };
      if (init.method === "PUT") { uploads.push(JSON.parse(init.body)); return { ok: true, status: 201, statusText: "", text: async () => "" }; }
      return { ok: true, status: 200, statusText: "", text: async () => "" };
    } },
  });
  const service = load("src/services/webdavSyncService.ts");
  return { service, memory, requests, uploads, playlists, errors: (() => load("@lx/core")) };
}

const settle = () => new Promise(resolve => setImmediate(resolve));

test("本地 meta 落后于本会话看到的云端时间：手动上传被拒，force 放行", async () => {
  const h = setup({ remote: remotePlaylists(CLOUD_NEWER) });
  // 先下载（记录云端 lastModified 证据），再手动上传
  await h.service.downloadPlaylistsSync({ merge: true });
  await assert.rejects(h.service.uploadPlaylistsSync(), error => error.name === "CloudUploadConflictError");
  assert.equal(h.uploads.length, 0, "冲突时不得执行 PUT");

  await h.service.uploadPlaylistsSync({ force: true });
  assert.equal(h.uploads.length, 1, "force 后放行上传");
});

test("云端不比本地新：上传正常放行", async () => {
  const older = setup({ remote: remotePlaylists(CLOUD_OLDER) });
  await older.service.uploadPlaylistsSync();
  assert.equal(older.uploads.length, 1);
});

test("云端 lastModified 无法解析：fail-closed 拒绝上传，force 放行", async () => {
  const unknown = setup({ remote: remotePlaylists(undefined) });
  await assert.rejects(unknown.service.uploadPlaylistsSync(), error => error.name === "CloudSyncRefusalError");
  assert.equal(unknown.uploads.length, 0, "无法判断是否会覆盖时不得执行 PUT");
  await unknown.service.uploadPlaylistsSync({ force: true });
  assert.equal(unknown.uploads.length, 1, "用户明确确认后放行");
});

test("从未下载直接手动上传：同样做冲突检查（这是最容易覆盖其他设备修改的路径）", async () => {
  const h = setup({ remote: remotePlaylists(CLOUD_NEWER) });
  await assert.rejects(h.service.uploadPlaylistsSync(), error => error.name === "CloudUploadConflictError");
  assert.equal(h.uploads.length, 0, "冲突时不得执行 PUT");
});

test("云端文件不存在（首次上传）或本地无同步标记：放行", async () => {
  const missing = setup({ remote: null });
  await missing.service.uploadPlaylistsSync();
  assert.equal(missing.uploads.length, 1);

  const noMeta = setup({ remote: remotePlaylists(CLOUD_NEWER), initialMeta: null });
  await noMeta.service.uploadPlaylistsSync();
  assert.equal(noMeta.uploads.length, 1);
});

test("音源上传同样受冲突保护", async () => {
  const h = setup({ remote: remotePlaylists(CLOUD_NEWER) });
  // 音源与歌单共用同一个 fixture：远端文件按路径区分
  await assert.rejects(h.service.uploadSourcesSync(), error => error.name === "CloudUploadConflictError");
  assert.equal(h.uploads.length, 0);
});

test("自动同步上传合并后的并集，不做冲突检查", async () => {
  const h = setup({ remote: remotePlaylists(CLOUD_NEWER) });
  await h.service.autoSyncPlaylistsOnce();
  assert.equal(h.uploads.length, 1, "先合并下载再上传必须成功");
});
