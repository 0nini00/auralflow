const assert = require("node:assert/strict");
const test = require("node:test");
const { createLoader, mobileRequire } = require("./helpers/loadTs.cjs");

// 并发 play 的核心缺陷：两个请求各自基于 getQueue 快照做 skip/remove，
// 交错提交会让后发请求的 skip 落在先发请求刚加入的轨上、先发请求的 remove
// 删掉后发请求的活动轨。修复后：原生写入经同一屏障串行，被取代的请求
// 在拿到屏障时直接放弃（不再提交任何原生写入，含 remove）。

const song = (id) => ({ id, source: "tx", name: id, singer: "Test", interval: 100 });
const GAP = "__auralflow_silence_gap__";

function setup() {
  const events = [];
  const nativeQueue = [];
  const native = {};
  for (const name of ["setupPlayer", "updateOptions", "setRepeatMode", "setRate", "setVolume", "play", "pause", "stop", "reset", "seekTo", "setPlayWhenReady"]) {
    native[name] = async () => { events.push(name); };
  }
  native.getQueue = async () => [...nativeQueue];
  native.add = async (tracks) => { events.push(`add:${tracks[0].id}`); nativeQueue.push(...tracks); };
  native.skip = async (index) => { events.push(`skip:${index}`); };
  native.remove = async (indexes) => { events.push(`remove:${indexes.join(",")}`); const set = new Set(indexes); for (let i = nativeQueue.length - 1; i >= 0; i--) if (set.has(i)) nativeQueue.splice(i, 1); };
  const cache = {
    getCachedPlaybackUrl: async (track) => ({ url: `https://fixture.invalid/${track.id}`, quality: "320k" }),
    saveCachedPlaybackUrl: async () => {},
    invalidateCachedPlaybackUrl: async () => {},
  };
  const tracker = { startListeningSession() {}, resetListeningSession() {}, onPlaybackProgress() {}, seekListeningSession() {}, flushListeningSession: async () => {} };
  const load = createLoader({
    zustand: mobileRequire("zustand"),
    "@/services/logger": { logger: { info() {}, warn() {}, error() {} } },
    "react-native": { AppState: { addEventListener: () => ({ remove() {} }) } },
    "@react-native-async-storage/async-storage": { getItem: async () => null, setItem: async () => {} },
    "react-native-track-player": { __esModule: true, default: native, State: { Playing: "playing", Buffering: "buffering", Paused: "paused" }, RepeatMode: { Off: 0 }, Event: {}, AppKilledPlaybackBehavior: {}, Capability: {} },
    "@/services/androidPitchService": { syncPlaybackParameters: () => {} },
    "@/services/playbackUrlCache": cache, "./playbackUrlCache": cache,
    "@/services/playbackFailurePolicy": {},
    "@/services/lyricOverlayService": { isLyricOverlaySupported: () => false },
    "@/services/listenTrackerService": tracker, "./listenTrackerService": tracker,
    "./musicApi": { getLyrics: async () => [], buildStreamHeaders: () => ({}) },
    "./wyDirectProvider": {}, "./wyPlaylistService": {}, "./customSourceRuntime": {},
    "./hiddenFallbackService": { startHiddenSearch: async () => [], resolveHiddenFromGroups: async () => null, resolveHiddenFallback: async () => null },
    "../stores/customSourceStore": {}, "./streamProbe": {},
    "@/services/crossSourceFallbackService": {},
    "@/stores/playbackSettingsStore": { usePlaybackSettingsStore: { getState: () => ({ defaultQuality: "320k" }) } },
    "./cacheService": { CACHEABLE_AUDIO_SOURCES: new Set(), getCachedLyrics: async () => [], cacheCover: async () => {}, cacheLyrics: async () => {} },
  });
  const store = load("src/stores/playerStore.ts").usePlayerStore;
  return { store, native, events, nativeQueue };
}

const settle = async (rounds = 80) => { for (let i = 0; i < rounds; i++) await Promise.resolve(); };

test("顺序两次 play：先入请求的原生段完整收尾（add→skip→remove 清旧轨），队列不留双重占位", async () => {
  const h = setup();
  await h.store.getState().play(song("A"), "https://fixture.invalid/A");
  assert.deepEqual(h.nativeQueue.map(t => t.id), ["tx-A", GAP]);
  h.events.length = 0;

  await h.store.getState().play(song("B"), "https://fixture.invalid/B");
  // B 的写入序列：add 在 2/3 → skip(2) 指向自己的轨 → remove(0,1) 清 A 的旧轨
  assert.equal(h.events.includes("skip:2"), true, `B 的 skip 必须指向自己的轨：${h.events.join("|")}`);
  assert.equal(h.events.includes("remove:0,1"), true, "B 必须清理 A 的旧轨");
  assert.equal(h.store.getState().currentSong.id, "B");
  // 最终队列：只剩 B 的真实轨 + 一条占位（旧轨与旧占位都被清掉）
  assert.deepEqual(h.nativeQueue.map(t => t.id), ["tx-B", GAP]);
});

test("并发 play（第一个的原生段在途时发起第二个）：被取代的请求不提交 remove，后发请求的活动轨不被删", async () => {
  const h = setup();
  const aGate = { entered: null, block: null };
  aGate.entered = new Promise(resolve => { aGate.block = { resolve }; });
  const originalAdd = h.native.add;
  h.native.add = async (tracks) => {
    originalAdd(tracks);
    if (tracks[0].id === "tx-A") { await aGate.entered; }
  };
  const a = h.store.getState().play(song("A"), "https://fixture.invalid/A");
  await settle();
  const b = h.store.getState().play(song("B"), "https://fixture.invalid/B");
  await settle();
  aGate.block.resolve();
  await Promise.all([a.catch(() => {}), b.catch(() => {})]);
  await settle();

  assert.equal(h.store.getState().currentSong.id, "B");
  // A 的原生段被取代点阻塞：它不得再提交 skip/remove（B 的活动轨不被旧请求删除）。
  // 出现的 remove:0,1 必须来自 B 自己清理 A 的旧轨（快照长度 2 → staleIndexes 0..1），
  // B 的 skip(2) 落在自己的轨上 —— 这正是缺陷要防的「skip 落到别人刚入队的轨」的反面。
  assert.deepEqual(h.events.filter(e => e.startsWith("skip:")), ["skip:2"], `skip 必须只有 B 那一次且指向自己的轨：${h.events.join("|")}`);
  assert.deepEqual(h.events.filter(e => e.startsWith("remove:")), ["remove:0,1"], `remove 必须只有 B 清旧轨那一次：${h.events.join("|")}`);
  assert.deepEqual(h.nativeQueue.map(t => t.id), ["tx-B", GAP], "最终队列只留 B 的双轨");
});
