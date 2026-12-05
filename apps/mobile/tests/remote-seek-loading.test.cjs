const assert = require("node:assert/strict");
const test = require("node:test");
const { createLoader, deferred, mobileRequire } = require("./helpers/loadTs.cjs");

// 只推进代次不接管播放的入口（锁屏 seek、媒体按键抢占解析）必须
// 要么不作废在途解析，要么在抢占时同步复位 loading——否则在途请求
// 的 catch/finally 都因「非当前请求」提前 return，UI 钉死在加载态。
// 复位由抢占方（playerService 的手动上一首 / 下一首）接手：解析模块本身不依赖 store。

const song = (id) => ({ id, source: "tx", name: id, singer: "Test", interval: 100 });

function setup() {
  const calls = [];
  const events = ["RemotePlay", "RemotePause", "RemoteStop", "RemoteNext", "RemotePrevious", "RemoteSeek", "RemoteDuck", "PlaybackState", "PlaybackActiveTrackChanged", "PlaybackQueueEnded", "PlaybackProgressUpdated", "PlaybackError"];
  const listeners = new Map();
  const native = { addEventListener: (e, cb) => { const s = listeners.get(e) ?? new Set(); s.add(cb); listeners.set(e, s); return { remove: () => s.delete(cb) }; },
    getPlaybackState: async () => ({ state: "playing" }), getPlayWhenReady: async () => true, getQueue: async () => [] };
  for (const m of ["setupPlayer", "updateOptions", "setRepeatMode", "add", "skip", "remove", "setRate", "setVolume", "play", "pause", "stop", "seekTo"]) native[m] = async () => { calls.push(m); };
  const state = { currentSong: song("A"), queue: [song("A"), song("B"), song("C")], currentIndex: 0, loading: false, isPlaying: true,
    playbackContext: { type: "queue" }, playMode: "list", shuffleHistory: [], playedIndices: [], volume: 1,
    flushListeningStats: async () => {}, seekTo: async () => { calls.push("seekTo"); } };
  const load = createLoader({
    "react-native-track-player": { __esModule: true, default: native, State: { Error: "error", Playing: "playing" }, Event: Object.fromEntries(events.map(e => [e, e])), RepeatMode: { Off: 0 }, AppKilledPlaybackBehavior: {}, Capability: {} },
    "react-native": { DeviceEventEmitter: { addListener: () => ({ remove() {} }) }, Platform: { OS: "android" } },
    "@/services/audioInterruptionPolicy": { getAudioInterruptionAction: () => ({ type: "none" }) },
    "@/services/queueNavigationModel": { getNextQueueNavigationState: () => ({ nextIndex: state.currentIndex + 1 < state.queue.length ? state.currentIndex + 1 : null }) },
    "@/stores/playbackSettingsStore": { usePlaybackSettingsStore: { getState: () => ({ autoSkipOnPlaybackError: true }) } },
    "@/stores/playerStore": { usePlayerStore: { getState: () => state, setState: patch => Object.assign(state, patch) }, shouldAttributePlaybackErrorToCurrentSong: () => true, SILENCE_GAP_TRACK_ID: "gap" },
    "@/player/playerListeners": { setupPlayerListeners: () => calls.push("setupPlayerListeners") },
    "@/services/logger": { logger: { info() {}, warn() {}, error() {} } },
    "@/services/listenTrackerService": { startListeningSession() {}, resetListeningSession() {}, onPlaybackProgress() {}, seekListeningSession() {}, flushListeningSession: async () => {} },
    "../services/playerService": {
      playNext: async () => { calls.push("playNext"); },
      playPrevious: async () => { calls.push("playPrevious"); },
      resumePlayback: async () => { calls.push("resumePlayback"); },
      prefetchUpcomingSongNearEnd() {},
      recoverCurrentSongPlayback: async () => {},
    },
    "@/services/switchStepSession": { cancelPendingPlayback: () => request.beginPlaybackRequest() },
  });
  const request = load("src/services/playbackRequest.ts");
  const service = load("src/player/playbackService.ts");
  const emit = async (event, payload) => { for (const cb of listeners.get(event) ?? []) await cb(payload); };
  return { service, request, emit, state, calls };
}

const settle = async (rounds = 40) => { for (let i = 0; i < rounds; i++) await Promise.resolve(); };

test("锁屏 RemoteSeek 不作废在途解析：代次不变，seek 命令照常执行", async () => {
  const h = setup();
  h.service({ serviceId: "seek-test" });
  h.state.loading = true;
  const before = h.request.getCurrentPlaybackRequestId();

  await h.emit("RemoteSeek", { position: 42 });
  await settle();

  assert.equal(h.request.getCurrentPlaybackRequestId(), before, "seek 不推进播放代次（不作废在途解析）");
  assert.ok(h.calls.includes("seekTo"), "seek 命令仍然执行");
});

test("媒体按键抢占解析：解析模块只推进代次，loading 由抢占方（playerService）接手复位", async () => {
  // 解析模块本身不依赖 store：抢占只推进代次。
  // 两个模块必须从同一个 loader 取——各自的模块级代次状态要共享。
  const load = createLoader({});
  const resolution = load("src/services/playbackResolution.ts");
  const request = load("src/services/playbackRequest.ts");
  const first = request.beginPlaybackRequest();
  const gate = deferred();
  const pending = resolution.runPlaybackResolution(() => gate.promise, first);
  const rejected = assert.rejects(pending, /替代/);
  await settle();
  assert.equal(resolution.interruptPlaybackResolution(), true, "有在途解析时可抢占");
  assert.notEqual(request.getCurrentPlaybackRequestId(), first, "抢占推进代次");
  gate.resolve("late");
  await rejected;
});
