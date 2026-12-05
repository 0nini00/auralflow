// 睡眠定时 pause 失败后定时器重排：原生持续失败时不得形成紧密重试循环。
const assert = require("node:assert/strict");
const test = require("node:test");
const { createLoader, mobileRequire } = require("./helpers/loadTs.cjs");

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

test("pause 持续失败时按最小间隔重试，不形成 0ms 紧密循环", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_000_000 });
  let pauseAttempts = 0;
  const h = setup({ pause: async () => { pauseAttempts += 1; throw new Error("native pause rejected"); } });
  await h.store.getState().play(song, "file:one");
  h.store.setState({ isPlaying: true });
  h.store.getState().startSleepTimer(1);

  // 第一次到点触发 pause 并失败
  t.mock.timers.tick(60_000);
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(pauseAttempts, 1);
  assert.equal(h.store.getState().sleepTimerActive, true);

  // 失败后紧接的 5 秒内不得重试（重排定时器以最小间隔计时）
  t.mock.timers.tick(5_000);
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(pauseAttempts, 1, "失败后的下一次结算不应立即重试 pause");

  // 重试间隔过后才再次尝试
  t.mock.timers.tick(60_000);
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(pauseAttempts >= 2, true, "重试间隔过后应再次尝试停播");
});
