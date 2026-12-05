const assert = require("node:assert/strict");
const test = require("node:test");
const { createLoader, deferred, mobileRequire } = require("./helpers/loadTs.cjs");

// 睡眠定时到点：pause 成功后才落定时器清除状态；pause 失败保留定时器状态
// （否则定时器已注销、音乐继续播，「定时关闭」再也不会触发）。

const song = { source: "tx", id: "one", name: "Song", singer: "Artist", albumName: "", interval: 300 };

function setup(nativeOverride = {}) {
  const calls = [];
  const native = {};
  for (const m of ["setupPlayer", "updateOptions", "setRepeatMode", "add", "skip", "remove", "setRate", "setVolume", "play", "pause", "stop", "seekTo", "setPlayWhenReady"]) {
    native[m] = async () => { calls.push(m); };
  }
  native.getQueue = async () => [];
  native.getPlayWhenReady = async () => true;
  native.getState = async () => "playing";
  Object.assign(native, nativeOverride);
  const load = createLoader({
    zustand: mobileRequire("zustand"),
    "react-native": { AppState: { addEventListener: () => ({ remove() {} }) }, DeviceEventEmitter: { addListener: () => ({ remove() {} }) } },
    "react-native-track-player": { __esModule: true, default: native, State: { Playing: "playing", Paused: "paused", Stopped: "stopped" }, Event: {}, RepeatMode: { Off: 0 }, AppKilledPlaybackBehavior: {}, Capability: {} },
    "@react-native-async-storage/async-storage": { getItem: async () => null, setItem: async () => {} },
    "@/services/switchStepSession": { cancelPendingPlayback: () => request.beginPlaybackRequest() },
    "@/services/logger": { logger: { info() {}, warn() {}, error(...a) { calls.push(["error", a[0]]); } } },
    "@/services/listenTrackerService": { startListeningSession() {}, resetListeningSession() {}, onPlaybackProgress() {}, seekListeningSession() {}, flushListeningSession: async () => {} },
    "@/services/lyricOverlayService": { isLyricOverlaySupported: () => false },
    "@/services/lyricOverlayPlayback": { syncLyricOverlayPlaybackClock: async () => {} },
    "@/services/playerService": { playNext: async () => {}, playPrevious: async () => {}, resumePlayback: async () => {}, prefetchUpcomingSongNearEnd() {}, notePlaybackCandidateHealthy() {} },
    "@/player/playerListeners": { setupPlayerListeners() {} },
    "@/services/audioInterruptionPolicy": { getAudioInterruptionAction: () => ({ type: "none" }) },
    "@/services/playbackFailurePolicy": {},
    "@/stores/playbackSettingsStore": { usePlaybackSettingsStore: { getState: () => ({ autoSkipOnPlaybackError: false }) } },
  });
  let request;
  request = load("src/services/playbackRequest.ts");
  const store = load("src/stores/playerStore.ts").usePlayerStore;
  return { store, native, calls, request };
}

test("定时到点 pause 成功后清除定时器状态（到点分支经真实定时器驱动）", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
  const h = setup();
  await h.store.getState().play(song, "file:one");
  h.store.setState({ isPlaying: true });
  h.store.getState().startSleepTimer(1);
  assert.equal(h.store.getState().sleepTimerActive, true);
  t.mock.timers.tick(60_000);
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.store.getState().sleepTimerActive, false, "pause 成功后定时器被清除");
  assert.equal(h.calls.includes("pause"), true, "到点必须触发 pause");
});

test("定时到点 pause 失败：错误可见、定时器状态保留、下次到点仍会尝试停播", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
  const h = setup({ pause: async () => { throw new Error("minute pause rejected"); } });
  await h.store.getState().play(song, "file:one");
  h.store.getState().startSleepTimer(1);
  t.mock.timers.tick(60_000);
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  assert.match(h.store.getState().error ?? "", /minute pause rejected/, "失败原因必须可见");
  assert.equal(h.store.getState().sleepTimerActive, true, "pause 失败不得清除定时器状态");
  assert.notEqual(h.store.getState().sleepTimerMinutes, null, "剩余分钟必须保留");
});
