const assert = require("node:assert/strict");
const test = require("node:test");
const { createLoader, deferred, mobileRequire } = require("./helpers/loadTs.cjs");

// 同批邻近预读必须共享存活窗口：prefetchNearbySongs 对 FM 批内多首歌
// 循环调 prefetchSong，每次入口的「释放未使用预读」不得把同批前一首
// 刚启动的解析 abort 掉（缺陷形态：整批只剩最后一首存活）。

const song = (id) => ({ id, source: "tx", name: id, singer: "Test", interval: 100 });

function setup(getCachedAudioFile = async () => null) {
  const requests = [];
  const core = { ...createLoader({})("../../packages/core/src/index.ts"), isPreviewDuration: () => false };
  const native = {};
  for (const name of ["setupPlayer", "updateOptions", "setRepeatMode", "add", "skip", "remove", "setRate", "setVolume", "play", "stop", "reset", "pause", "seekTo"]) native[name] = async () => {};
  native.getQueue = async () => [];
  native.getState = async () => "playing";
  const cache = { getCachedPlaybackUrl: async () => null, saveCachedPlaybackUrl: async () => {}, invalidateCachedPlaybackUrl: async () => {} };
  const load = createLoader({
    zustand: mobileRequire("zustand"),
    "react-native-fs": { CachesDirectoryPath: "/tmp", DocumentDirectoryPath: "/tmp" },
    "react-native": { AppState: { addEventListener: () => ({ remove() {} }) } },
    "@react-native-async-storage/async-storage": { getItem: async () => null, setItem: async () => {} },
    "react-native-track-player": { __esModule: true, default: native, State: { Playing: "playing", Buffering: "buffering" }, RepeatMode: { Off: 0 }, Event: {}, AppKilledPlaybackBehavior: {}, Capability: {} },
    "@lx/core": core,
    "@/services/androidPitchService": { syncPlaybackParameters: () => {} },
    "@/services/playbackUrlCache": cache, "./playbackUrlCache": cache,
    "@/services/playbackFailurePolicy": {},
    "@/services/lyricOverlayService": { isLyricOverlaySupported: () => false },
    "@/services/listenTrackerService": { startListeningSession() {}, resetListeningSession() {}, onPlaybackProgress() {}, seekListeningSession() {}, flushListeningSession: async () => {} },
    "./listenTrackerService": { startListeningSession() {}, resetListeningSession() {}, onPlaybackProgress() {}, seekListeningSession() {}, flushListeningSession: async () => {} },
    // 解析链挂起点：每次请求登记 signal，由用例决定放行/中止
    "./musicApi": { getLyrics: async () => [], buildStreamHeaders: () => ({}),
      parseUrl: (track, quality, signal) => new Promise((resolve, reject) => {
        requests.push({ id: track.id, signal, resolve, reject });
        signal?.addEventListener("abort", () => reject(new Error("cancelled")), { once: true });
      }) },
    "./wyDirectProvider": {}, "./wyPlaylistService": { getPersonalFmSongs: async () => ({ songs: [], hasMore: false }) },
    "./customSourceRuntime": {}, "../stores/customSourceStore": {},
    "./streamProbe": { probeStreamUrl: async () => ({ ok: true }) },
    "@/services/crossSourceFallbackService": {},
    "@/stores/playbackSettingsStore": { usePlaybackSettingsStore: { getState: () => ({ defaultQuality: "320k" }) } },
    "./cacheService": { CACHEABLE_AUDIO_SOURCES: new Set(["tx"]), getCachedLyrics: async () => [], cacheCover: async () => {}, cacheLyrics: async () => {}, getCachedAudioFile, cacheAudioFile: async () => {}, deleteCachedAudioForMusic: async () => {}, isLocalFilePlayable: async () => false },
    "./txMetaService": { hydrateTxTrackMeta: async music => music },
    "./hiddenFallbackService": { startHiddenSearch: async () => [], resolveHiddenFromGroups: async () => null, resolveHiddenFallback: async () => null },
  });
  const store = load("src/stores/playerStore.ts").usePlayerStore;
  const service = load("src/services/playerService.ts");
  return { store, service, requests };
}

const settle = async (rounds = 40) => { for (let i = 0; i < rounds; i++) await Promise.resolve(); };

test("同曲缓存并发查询，按档位优先级而非响应先后选文件", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const requests = [];
  const top = deferred();
  const h = setup(async (_song, quality) => {
    requests.push(quality);
    return quality === "flac24bit" ? top.promise : "file:///" + quality;
  });
  const playing = h.service.playQueue([song("A")]);
  await settle();
  assert.deepEqual(requests, ["flac24bit", "flac", "320k", "192k", "128k"]);
  top.resolve("file:///best");
  await playing;
  assert.equal(h.store.getState().currentUrl, "file:///best");
  assert.equal(h.requests.length, 0);
});

test("切歌后旧的文件查询不能覆盖新播放请求", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const old = deferred();
  const h = setup(async track => track.id === "A" ? old.promise : "file:///new");
  const first = h.service.playQueue([song("A")]);
  await settle();
  await h.service.playQueue([song("B")]);
  old.resolve("file:///old");
  await first;
  assert.equal(h.store.getState().currentUrl, "file:///new");
});

test("FM 批内多首邻近预读共享存活窗口：批内前一首不被后一首入口释放", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = setup();
  // 播放缓冲头部 next2（越界推进 shift 缓冲）：批次 = [current, next1, next2]，
  // 缓冲剩 [next3, next4] —— 播放成功后 getNearbySongs = [next3, next4]（批内两首）。
  h.store.getState().setPersonalFmContext({
    currentBatch: [song("current"), song("next1")], currentBatchIndex: 1,
    buffer: [song("next2"), song("next3"), song("next4")], hasMore: true,
  });
  h.store.setState({ currentSong: song("next1") });

  const playing = h.service.playNextPersonalFmSong();
  await settle();
  const active = h.requests[0];
  assert.ok(active, "应有解析请求发出");
  active.resolve({ url: "https://fixture.invalid/active", quality: "320k" });
  await playing;
  // 800ms 延迟触发 prefetchNearbySongs
  t.mock.timers.tick(800);
  for (let turn = 0; turn < 300 && h.requests.filter(r => r.id !== active.id).length < 2; turn++) await settle();
  const batch = h.requests.filter(r => r.id !== active.id);
  assert.ok(batch.length >= 2, `批内至少两个预读应同时启动：${h.requests.map(r => r.id).join(",")}`);
  await settle();
  assert.equal(batch.every(r => !r.signal.aborted), true, "批内解析不得被同批后续入口 abort");
});

test("真实播放时批外旧预读仍被释放（keepKey 语义不变）", async () => {
  const h = setup();
  h.store.getState().setQueue([song("A"), song("B")], 0);
  // 先制造一个批外挂起预读
  h.service.prefetchSong(song("Z"));
  for (let turn = 0; turn < 100 && !h.requests.some(r => r.id === "Z"); turn++) await settle();
  const playing = h.service.playQueue([song("B")]);
  await settle();
  const z = h.requests.find(r => r.id === "Z");
  assert.ok(z, "批外预读应已启动");
  assert.equal(z.signal.aborted, true, "真实播放认领后批外预读应被释放");
  const b = h.requests.find(r => r.id === "B");
  b?.resolve({ url: "https://fixture.invalid/B", quality: "320k" });
  await playing.catch(() => {});
});
