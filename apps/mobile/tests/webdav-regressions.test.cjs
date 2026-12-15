const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createLoader, deferred, mobileRequire } = require("./helpers/loadTs.cjs");
const { createStore } = mobileRequire("zustand/vanilla");

const LOCAL_TIME = 200000;
const REMOTE_TIME = 100000;
const CONFIG_KEY = "auralflow.mobile.webdavConfig";
const META_PREFIX = "auralflow.mobile.webdavMeta:";
const FAVORITES_KEY = "auralflow.mobile.favorites.v1";
const PLAYLISTS_KEY = "auralflow.mobile.localPlaylists";
const FIXTURE_ORIGIN = "https://webdav-fixture.invalid";

function song(id, name = id) {
  return { id, name, source: "wy", singer: "fixture", albumName: "fixture" };
}

function localPlaylist(id, songs) {
  return { id, name: id, description: "本地较新简介", songs, createdAt: 1, updatedAt: LOCAL_TIME };
}

function remoteFile(lastModified = REMOTE_TIME) {
  return {
    version: "3",
    lastModified,
    data: {
      loveList: [song("common", "云端旧标题"), song("remote-favorite")],
      defaultList: [],
      userList: [
        { id: "shared", name: "云端旧歌单名", description: "云端旧简介", source: "local", list: [song("common", "云端旧标题"), song("remote-song")], createdAt: 1, updatedAt: REMOTE_TIME },
        { id: "remote-only", name: "云端独有歌单", source: "local", list: [song("remote-only-song")], createdAt: 1, updatedAt: REMOTE_TIME },
        { id: "101", name: "云端旧引用名", source: "wy", list: [song("cloud-song")], updatedAt: REMOTE_TIME },
        { id: "202", name: "云端独有引用", source: "wy", list: [song("cloud-only-song")], updatedAt: REMOTE_TIME },
      ],
    },
    playHistory: [],
  };
}

function response(status, body = "") {
  return { status, ok: status >= 200 && status < 300, statusText: `fixture-${status}`, text: async () => body };
}

async function fixture({ remote = remoteFile(), read, write, put } = {}) {
  const initialLocal = [localPlaylist("shared", [song("common", "本地新标题"), song("local-song")]), localPlaylist("local-only", [song("local-only-song")])];
  const initialFavorites = [song("common", "本地新标题"), song("local-favorite")];
  const memory = new Map([
    [CONFIG_KEY, JSON.stringify({ url: FIXTURE_ORIGIN, username: "fixture", autoSyncPlaylists: true })],
    [META_PREFIX + "playlists", JSON.stringify({ lastModified: LOCAL_TIME, itemCount: 3 })],
    [META_PREFIX + "sources", JSON.stringify({ lastModified: LOCAL_TIME, itemCount: 1 })],
    [FAVORITES_KEY, JSON.stringify(initialFavorites)],
    [PLAYLISTS_KEY, JSON.stringify(initialLocal)],
  ]);
  const requests = [];
  const uploads = [];
  const sourceStore = createStore(set => ({
    sources: [{ id: "local-source", name: "local", script: "fixture-script" }],
    replaceAll: sources => set({ sources }),
    loadFromStorage: async () => {},
  }));
  const loadCore = createLoader({});
  const core = {
    ...loadCore("../../packages/core/src/webdav-merge.ts"),
    ...loadCore("../../packages/core/src/webdav-sync-error.ts"),
    ...loadCore("../../packages/core/src/user-apis-sync.ts"),
    // 云端音源按脚本头部注释解析名称等字段
    ...loadCore("../../packages/core/src/custom-source/script-header.ts"),
    ...loadCore("../../packages/core/src/removed-source.ts"),
    // webdavSyncService 的歌曲键已收敛到 core 的 buildSongKey
    ...loadCore("../../packages/core/src/song-variant.ts"),
    // 历史按天口径：webdav 解析与 historyStore 合并都直接用了这些纯函数
    ...loadCore("../../packages/core/src/history/day-groups.ts"),
    ...loadCore("../../packages/core/src/history/entries.ts"),
  };
  const load = createLoader({
    zustand: { create: createStore },
    "@react-native-async-storage/async-storage": {
      getItem: async key => memory.get(key) ?? null,
      setItem: async (key, value) => { if (write) await write(key, value); memory.set(key, value); },
      removeItem: async key => { memory.delete(key); },
      // historyStore 用批量 API 落盘：少了它们，写入会在 catch 里静默失败，
      // 用例就会把「历史一条都没变」误判成业务逻辑问题。
      multiGet: async keys => keys.map(key => [key, memory.get(key) ?? null]),
      multiSet: async pairs => { for (const [key, value] of pairs) memory.set(key, value); },
      multiRemove: async keys => { for (const key of keys) memory.delete(key); },
    },
    // 只加载被测模块使用的 core 纯函数，不加载平台服务入口。
    "@lx/core": core,
    "../services/txPlaylistService": {},
    "../services/wyPlaylistService": {},
    "./accountStore": {},
    "../stores/customSourceStore": { useCustomSourceStore: sourceStore },
    pako: mobileRequire("pako"),
    "@/services/secureStorageService": {
      getSecureItem: async () => "fixture-only-not-a-real-secret",
      setSecureItem: async () => assert.fail("不应写入凭证"),
      removeSecureItem: async () => assert.fail("不应删除凭证"),
    },
    "@/services/webdavUrlModel": {
      assertHttpsWebdavUrl: url => assert.equal(new URL(url).origin, FIXTURE_ORIGIN),
    },
    "@/services/logger": { logger: { warn: (...args) => assert.fail(`意外告警：${args.join(" ")}`) } },
    "@/utils/fetchWithTimeout": {
      fetchWithTimeout: async (url, init) => {
        assert.equal(new URL(url).origin, FIXTURE_ORIGIN);
        requests.push({ method: init.method, path: new URL(url).pathname });
        if (init.method === "GET") {
          if (read) return read(new URL(url).pathname);
          return response(200, typeof remote === "string" ? remote : JSON.stringify(remote));
        }
        if (init.method === "PROPFIND") return response(207);
        if (init.method === "PUT") {
          const result = put?.(init);
          if (result && !result.ok) return result;
          uploads.push(JSON.parse(init.body));
          return response(201);
        }
        assert.fail(`禁止真实 IO 或未声明的请求：${init.method}`);
      },
    },
  });
  const playlists = load("src/stores/playlistStore.ts").usePlaylistStore;
  const favorites = load("src/stores/favoritesStore.ts").useFavoritesStore;
  const history = load("src/stores/historyStore.ts").useHistoryStore;
  await playlists.getState().loadLocalPlaylists();
  await favorites.getState().loadFromStorage();
  await history.getState().loadHistory();
  playlists.setState({ playlists: [{ id: "101", source: "wy", name: "本地新引用名", updatedAt: LOCAL_TIME }] });
  const service = load("src/services/webdavSyncService.ts");
  const errors = core;
  return { service, playlists, favorites, history, sourceStore, memory, requests, uploads, errors };
}

function ids(items) {
  return items.map(item => item.id).sort();
}

function assertMerged(f) {
  const local = f.playlists.getState().localPlaylists;
  assert.deepEqual(ids(local), ["local-only", "remote-only", "shared"]);
  const shared = local.find(item => item.id === "shared");
  assert.equal(shared.name, "shared");
  assert.equal(shared.description, "本地较新简介");
  assert.equal(shared.updatedAt, LOCAL_TIME);
  assert.deepEqual(ids(shared.songs), ["common", "local-song", "remote-song"]);
  assert.equal(shared.songs.find(item => item.id === "common").name, "本地新标题");
  assert.deepEqual(ids(local.find(item => item.id === "remote-only").songs), ["remote-only-song"]);
  assert.deepEqual(ids(f.favorites.getState().favorites), ["common", "local-favorite", "remote-favorite"]);
  assert.equal(f.favorites.getState().favorites.find(item => item.id === "common").name, "本地新标题");
  assert.deepEqual(ids(f.playlists.getState().playlists), ["101", "202"]);
  assert.equal(f.playlists.getState().playlists.find(item => item.id === "101").name, "本地新引用名");
  assert.deepEqual(JSON.parse(f.memory.get(PLAYLISTS_KEY)), JSON.parse(JSON.stringify(local)));
  assert.deepEqual(JSON.parse(f.memory.get(FAVORITES_KEY)), f.favorites.getState().favorites);
}

// 由隔离审查的 stale overwrite 复现转为正确行为断言，不涉及跨平台 ID 碰撞。
for (const [label, timestamp] of [["较旧", REMOTE_TIME], ["较新", 300000], ["未知", null]]) {
  test(`自动同步合并${label}云端，保留双方独有数据及本地同 ID 较新内容`, async () => {
    const remote = remoteFile(timestamp);
    if (timestamp === null) delete remote.lastModified;
    const f = await fixture({ remote });
    await f.service.autoSyncPlaylistsOnce();
    assertMerged(f);
    assert.equal(f.uploads.length, 1);
    const uploaded = f.uploads[0];
    assert.deepEqual(ids(uploaded.data.userList), ["101", "202", "local-only", "remote-only", "shared"]);
    assert.deepEqual(ids(uploaded.data.loveList), ["common", "local-favorite", "remote-favorite"]);
    assert.deepEqual(ids(uploaded.data.userList.find(item => item.id === "shared").list), ["common", "local-song", "remote-song"]);
    assert.equal(uploaded.data.userList.find(item => item.id === "shared").name, "shared");
    assert.deepEqual(ids(uploaded.data.userList.find(item => item.id === "remote-only").list), ["remote-only-song"]);
    assert.deepEqual(ids(uploaded.data.userList.find(item => item.id === "202").list), ["cloud-only-song"]);
  });
}

test("自动同步遇到并发写入时重读合并，保留另一台设备新增的收藏", async () => {
  const remote = remoteFile();
  const versions = [];
  const f = await fixture({
    read: () => {
      const version = versions.length ? '"b"' : '"a"';
      return { ...response(200, JSON.stringify(remote)), headers: new Headers({ ETag: version }) };
    },
    put: init => {
      versions.push(init.headers["If-Match"]);
      if (versions.length === 1) {
        remote.data.loveList.push(song("desktop-new"));
        return response(412);
      }
    },
  });
  await f.service.autoSyncPlaylistsOnce();
  assert.deepEqual(versions, ['"a"', '"b"']);
  assert.deepEqual(ids(f.uploads[0].data.loveList), ["common", "desktop-new", "local-favorite", "remote-favorite"]);
});

test("无强 ETag 时再次读取，发现其他设备新增收藏后重新合并", async () => {
  const remote = remoteFile();
  const f = await fixture({ read: () => {
    const snapshot = JSON.stringify(remote);
    if (remote.data.loveList.length === 2) remote.data.loveList.push(song("desktop-new"));
    return { ...response(200, snapshot), headers: new Headers({ ETag: 'W/"a"' }) };
  } });
  await f.service.autoSyncPlaylistsOnce();
  assert.ok(ids(f.uploads[0].data.loveList).includes("desktop-new"));
  assert.equal(f.uploads.length, 1);
});

test("新目录文件为空时可迁移旧目录内容，校验仍以写入目标为准", async () => {
  const f = await fixture({ read: path =>
    response(200, path.startsWith("/AuralFlow/") ? "" : JSON.stringify(remoteFile())) });
  await f.service.autoSyncPlaylistsOnce();
  assert.equal(f.uploads.length, 1);
  assert.ok(ids(f.uploads[0].data.loveList).includes("remote-favorite"));
});

test("默认下载模式也合并旧云端，不要求 force", async () => {
  const f = await fixture();
  await f.service.downloadPlaylistsSync();
  assertMerged(f);
  assert.equal(f.uploads.length, 0);
});

for (const [label, options, message] of [
  ["下载异常", { read: async () => { throw new Error("fixture-offline"); } }, /fixture-offline/],
  ["下载 HTTP 错误", { read: async () => response(503) }, /503/],
  ["JSON 解析失败", { remote: "{broken-json" }, /JSON/],
  ["迁移目录 HTTP 错误", { read: async path => response(path.startsWith("/AuralFlow/") ? 404 : 503) }, /503/],
  ["迁移目录下载异常", { read: async path => {
    if (path.startsWith("/AuralFlow/")) return response(404);
    throw new Error("fixture-legacy-offline");
  } }, /fixture-legacy-offline/],
]) {
  test(`自动同步${label}时拒绝且不执行 PUT`, async () => {
    const f = await fixture(options);
    await assert.rejects(f.service.autoSyncPlaylistsOnce(), message);
    assert.equal(f.uploads.length, 0);
    assert.ok(f.requests.every(request => request.method === "GET"));
  });
}

for (const stage of ["favorites", "playlists", "history"]) {
  test(`${stage} 合并失败时自动同步拒绝且不执行 PUT`, async () => {
    const f = await fixture({ remote: remoteFile(300000) });
    const error = new Error(`fixture-${stage}-merge`);
    const action = { favorites: "mergeAll", playlists: "mergeFromSync", history: "mergeHistory" }[stage];
    f[stage].setState({ [action]: async () => { throw error; } });
    await assert.rejects(f.service.autoSyncPlaylistsOnce(), e => e === error);
    assert.equal(f.uploads.length, 0);
  });
}

test("合并抛出的较旧数据拒绝不得被吞掉后继续上传", async () => {
  const f = await fixture({ remote: remoteFile(300000) });
  // 使用服务加载图中的同一个错误类，确保检查真实的 instanceof 分支。
  const error = new f.errors.CloudDataStaleError("fixture-merge-refused");
  f.playlists.setState({ mergeFromSync: async () => { throw error; } });
  await assert.rejects(f.service.autoSyncPlaylistsOnce(), e => e === error);
  assert.equal(f.uploads.length, 0);
});

for (const kind of ["playlists", "sources"]) {
  for (const [label, timestamp] of [["较旧", REMOTE_TIME], ["未知", null]]) {
    test(`${kind} 覆盖下载仍拒绝${label}云端且不改变本地数据`, async () => {
      const remote = remoteFile(timestamp);
      if (timestamp === null) delete remote.lastModified;
      const f = await fixture({ remote });
      const before = {
        playlists: structuredClone(f.playlists.getState().localPlaylists),
        favorites: structuredClone(f.favorites.getState().favorites),
        sources: structuredClone(f.sourceStore.getState().sources),
      };
      const operation = kind === "playlists"
        ? f.service.downloadPlaylistsSync({ merge: false })
        : f.service.downloadSourcesSync();
      await assert.rejects(operation, error => error.name === (timestamp === null ? "CloudSyncRefusalError" : "CloudDataStaleError"));
      assert.deepEqual(f.playlists.getState().localPlaylists, before.playlists);
      assert.deepEqual(f.favorites.getState().favorites, before.favorites);
      assert.deepEqual(f.sourceStore.getState().sources, before.sources);
      assert.equal(f.uploads.length, 0);
    });
  }
}

test("已确认 force 的覆盖下载仍可替换旧数据", async () => {
  const f = await fixture();
  await f.service.downloadPlaylistsSync({ merge: false, force: true });
  assert.deepEqual(ids(f.playlists.getState().localPlaylists), ["remote-only", "shared"]);
  assert.equal(f.playlists.getState().localPlaylists.find(item => item.id === "shared").name, "云端旧歌单名");
  assert.equal(f.uploads.length, 0);
});

test("覆盖下载等待收藏持久化完成，写盘失败必须拒绝", async () => {
  const f = await fixture();
  const pending = deferred();
  const entered = deferred();
  f.favorites.setState({ replaceAll: () => { entered.resolve(); return pending.promise; } });
  let completed = false;
  const download = f.service.downloadPlaylistsSync({ merge: false, force: true });
  const result = download.then(() => { completed = true; }, error => error);
  await entered.promise;
  await new Promise(setImmediate);
  const earlyCompletion = completed;
  const error = new Error("favorite persistence failed");
  // 当前实现未等待 replaceAll 时也先挂接处理器，避免测试自身制造未处理拒绝。
  void pending.promise.catch(() => undefined);
  pending.reject(error);
  const outcome = await result;
  assert.equal(earlyCompletion, false);
  assert.equal(outcome, error);
});

test("真实收藏写盘失败阻止自动同步 PUT", async () => {
  let failing = false;
  const f = await fixture({ write: async key => {
    if (failing && key === FAVORITES_KEY) throw new Error("favorite write unavailable");
  } });
  failing = true;
  await assert.rejects(f.service.autoSyncPlaylistsOnce(), /favorite write unavailable/);
  assert.equal(f.uploads.length, 0);
});

test("下载音源等待落盘且失败不推进同步元数据", async () => {
  const f = await fixture({ remote: { lastModified: 300000, data: [{ id: "fixture", name: "fixture", script: "/*\n * @name fixture\n */\nfixture script" }] } });
  const before = f.memory.get(META_PREFIX + "sources");
  const gate = deferred();
  const entered = deferred();
  f.sourceStore.setState({ replaceAll: () => { entered.resolve(); return gate.promise; } });
  const download = f.service.downloadSourcesSync({ force: true });
  const result = download.then(() => undefined, error => error);
  await entered.promise;
  await new Promise(setImmediate);
  const metadataBeforeCommit = f.memory.get(META_PREFIX + "sources");
  const error = new Error("source persistence failed");
  void gate.promise.catch(() => undefined);
  gate.reject(error);
  assert.equal(await result, error);
  assert.equal(metadataBeforeCommit, before);
  assert.equal(f.memory.get(META_PREFIX + "sources"), before);
});

for (const action of ["uploadPlaylistsSync", "downloadPlaylistsSync", "uploadSourcesSync", "downloadSourcesSync"]) {
  test(`${action} 必须等待本地数据初始化成功`, async () => {
    const f = await fixture();
    const error = new Error("local hydration failed");
    if (action.includes("Playlists")) f.playlists.setState({ loadLocalPlaylists: async () => { throw error; } });
    else f.sourceStore.setState({ loadFromStorage: async () => { throw error; } });
    await assert.rejects(f.service[action](), value => value === error);
    assert.equal(f.uploads.length, 0);
  });
}

test("首次同步新旧目录均 404 时允许上传本地数据", async () => {
  const f = await fixture({ read: async () => response(404) });
  await f.service.autoSyncPlaylistsOnce();
  assert.equal(f.uploads.length, 1);
  assert.deepEqual(ids(f.uploads[0].data.userList), ["101", "local-only", "shared"]);
  assert.deepEqual(ids(f.uploads[0].data.loveList), ["common", "local-favorite"]);
  assert.ok(f.requests.some(request => request.path === "/LX_Music/playlists.json"));
});

for (const remote of [{ unexpected: "not-a-backup" }, { data: { userList: "invalid" } }, []]) {
  test(`不认识或损坏的歌单结构不得当作空备份覆盖：${JSON.stringify(remote)}`, async () => {
    const f = await fixture({ remote });
    await assert.rejects(f.service.autoSyncPlaylistsOnce(), /结构|格式/);
    assert.equal(f.uploads.length, 0);
  });
}

/** 桌面端 `buildPlayHistorySync` 写出的条目形状（`{ id, musicInfo, playedAt, ... }`）。 */
function desktopHistoryItem(id, playedAt) {
  return {
    id: playedAt > 0 ? `wy_${id}_${playedAt}` : `wy_${id}`,
    musicInfo: song(id, `桌面-${id}`),
    playedAt,
    playTime: 0,
    maxTime: 200,
    listId: null,
    source: "List",
  };
}

test("桌面端写入的 playHistory 会落到移动端历史里，并原样带时间回写云端", async () => {
  const remote = remoteFile(300000);
  remote.playHistory = [
    desktopHistoryItem("desktop001", 1793775406370),
    // 时间未知的老条目：不能因为缺时间就被丢掉
    desktopHistoryItem("desktop002", 0),
  ];
  const f = await fixture({ remote });
  await f.service.autoSyncPlaylistsOnce();

  const entries = f.history.getState().entries;
  const keys = entries.map((entry) => entry.key).sort();
  assert.deepEqual(keys, ["wy:desktop001", "wy:desktop002"]);
  const real = entries.find((entry) => entry.key === "wy:desktop001");
  assert.equal(real.playedAt, 1793775406370);
  assert.notEqual(real.playedAtSynthetic, true);

  // 上传必须带上合并后的历史，且真实时间不被改写成占位值
  const uploaded = f.uploads[0].playHistory;
  assert.deepEqual(uploaded.map((item) => item.musicInfo.id).sort(), ["desktop001", "desktop002"]);
  assert.equal(uploaded.find((item) => item.musicInfo.id === "desktop001").playedAt, 1793775406370);
  assert.equal(uploaded.find((item) => item.musicInfo.id === "desktop002").playedAt, 0);
});

test("同一首歌不同天的云端历史合并后各自保留，未知时间被真实记录吸收", async () => {
  const remote = remoteFile(300000);
  const day1 = 1793775406370;
  const day2 = day1 + 24 * 60 * 60 * 1000;
  remote.playHistory = [
    desktopHistoryItem("repeat", day2),
    desktopHistoryItem("repeat", day1),
    // 同一首歌既有真实记录又有未知条目：未知条目不能单独留下
    desktopHistoryItem("mixed", day1),
    desktopHistoryItem("mixed", 0),
  ];
  const f = await fixture({ remote });
  await f.service.autoSyncPlaylistsOnce();

  const entries = f.history.getState().entries;
  const repeat = entries.filter((entry) => entry.key === "wy:repeat");
  assert.deepEqual(repeat.map((entry) => entry.playedAt).sort(), [day1, day2].sort());
  assert.ok(repeat.every((entry) => entry.playedAtSynthetic !== true));

  const mixed = entries.filter((entry) => entry.key === "wy:mixed");
  assert.deepEqual(mixed.map((entry) => entry.playedAt), [day1]);
  assert.notEqual(mixed[0].playedAtSynthetic, true);

  const uploaded = f.uploads[0].playHistory.filter((item) => item.musicInfo.id === "repeat");
  assert.deepEqual(uploaded.map((item) => item.playedAt).sort(), [day1, day2].sort());
});
