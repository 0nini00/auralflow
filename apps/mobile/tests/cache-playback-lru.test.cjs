const assert = require("node:assert/strict");
const test = require("node:test");
const { createLoader, deferred, mobileRequire } = require("./helpers/loadTs.cjs");

const audioDir = "/cache/auralflow/audio";
const file = id => `${audioDir}/wy-${id}-flac.audio`;
const song = { source: "wy", id: "A", name: "Song", singer: "Artist", interval: 300 };
const GiB = 1024 ** 3;
const flush = () => new Promise(setImmediate);

function setup(ids = ["A", "B", "C"]) {
  const events = new Map();
  const touched = [];
  const warnings = [];
  const state = { currentSong: song, currentUrl: "file://" + file("A"), isPlaying: true, loading: false };
  const files = new Map(ids.map((id, index) => [file(id), {
    path: file(id), name: "wy-" + id + "-flac.audio", size: GiB, mtime: new Date(index + 1), isFile: () => true,
  }]));
  const rnfs = {
    CachesDirectoryPath: "/cache",
    mkdir: async () => {},
    exists: async path => files.has(path) || path === audioDir || path === "/cache/auralflow",
    getFSInfo: async () => ({ freeSpace: 0 }),
    readDir: async path => path === audioDir ? [...files.values()] : [],
    stat: async path => files.get(path),
    touch: async (path, mtime) => {
      touched.push(path);
      files.get(path).mtime = mtime;
      return true;
    },
    unlink: async path => { files.delete(path); },
  };
  const load = createLoader({
    "react-native-track-player": {
      __esModule: true,
      default: { addEventListener: (name, handler) => events.set(name, handler) },
      Event: { PlaybackProgressUpdated: "progress" },
    },
    "react-native-fs": rnfs,
    "react-native": { Platform: { OS: "android" }, NativeModules: {} },
    "crypto-js": mobileRequire("crypto-js"),
    "@react-native-async-storage/async-storage": {},
    "@/stores/playerStore": {
      usePlayerStore: { getState: () => state }, setupPlayerStateListeners() {}, claimPreviewRejection: () => false,
    },
    "../services/playerService": { prefetchUpcomingSongNearEnd() {}, notePlaybackCandidateHealthy() {} },
    "@/services/logger": { logger: { warn: (...args) => warnings.push(args) } },
    "./playbackUrlCache": {},
    "./musicApi": {},
  });
  const cache = load("src/services/cacheService.ts");
  const request = load("src/services/playbackRequest.ts");
  load("src/player/playerListeners.ts").setupPlayerListeners();
  const progress = (position, duration = 300) => events.get("progress")({ position, duration });
  return { state, cache, request, files, rnfs, touched, warnings, progress };
}

test("预读和查缓存不续期，实际播放推进后保留旧音频，淘汰更久未听的文件", async () => {
  const h = setup();
  assert.equal(await h.cache.getCachedAudioFile(song, "flac"), h.state.currentUrl);
  assert.equal(await h.cache.cacheAudioFile("https://fixture.invalid/A", song, "flac"), h.state.currentUrl);
  assert.deepEqual(h.touched, []);
  h.progress(20);
  h.progress(20);
  await flush();
  assert.deepEqual(h.touched, []);
  h.progress(20.25);
  await flush();
  h.state.currentUrl = "https://fixture.invalid/other";
  await h.cache.enforceCacheSizeLimit();
  assert.deepEqual([...h.files.keys()], [file("A"), file("C")]);
  assert.deepEqual(h.touched, [file("A")]);
});

test("密集进度、异步写入和拖动都不会重复续期，重播允许新的一次访问", async () => {
  const h = setup();
  const gate = deferred();
  const touch = h.rnfs.touch;
  h.rnfs.touch = async (...args) => { await touch(...args); return gate.promise; };
  h.progress(0);
  h.request.notePlaybackSeek();
  h.progress(40);
  await flush();
  assert.deepEqual(h.touched, []);
  for (let i = 1; i <= 100; i++) h.progress(40 + i / 4);
  await flush();
  gate.resolve(true);
  await flush();
  h.request.notePlaybackSeek();
  h.progress(90);
  h.progress(90.25);
  await flush();
  assert.deepEqual(h.touched, [file("A")]);
  h.request.beginPlaybackRequest();
  h.progress(0);
  h.progress(0.25);
  await flush();
  assert.deepEqual(h.touched, [file("A"), file("A")]);
});

test("暂停、装载中、静音占位、试听、普通本地曲与目录外路径均不续期", async () => {
  const h = setup();
  for (const key of ["isPlaying", "loading", "onSilenceGap"]) {
    h.state[key] = key !== "isPlaying";
    h.progress(1);
    h.progress(1.25);
    h.state[key] = key === "isPlaying";
  }
  h.progress(2, 30);
  h.progress(2.25, 30);
  for (const url of ["file:///music/user.audio", "file://" + audioDir + "/../outside.audio", "https://fixture.invalid/A"]) {
    h.state.currentUrl = url;
    h.progress(1);
    h.progress(2);
  }
  await flush();
  assert.deepEqual(h.touched, []);
});

test("容量回收计入当前音频的体积，但只删除其它文件", async () => {
  const h = setup();
  await h.cache.enforceCacheSizeLimit();
  assert.deepEqual([...h.files.keys()], [file("A"), file("C")]);
});

test("回收过程中切歌，后续删除前会复核当前播放文件", async () => {
  const h = setup(["A", "B", "C", "D"]);
  const unlink = h.rnfs.unlink;
  h.rnfs.unlink = async path => {
    await unlink(path);
    h.state.currentUrl = "file://" + file("C");
  };
  await h.cache.enforceCacheSizeLimit();
  assert.equal(h.files.has(file("B")), false);
  assert.equal(h.files.has(file("C")), true);
});

test("容量回收读取文件列表失败时保留文件并记录失败目录", async () => {
  const h = setup();
  h.rnfs.readDir = async path => {
    if (path === audioDir) throw new Error("read failed");
    return [];
  };
  await h.cache.enforceCacheSizeLimit();
  assert.equal(h.files.size, 3);
  assert.equal(h.warnings.length, 1);
  assert.ok(h.warnings[0].join(" ").includes(audioDir));
  assert.match(h.warnings[0].join(" "), /read failed/);
});

test("设备低空间清理也必须保留正在播放的音频", async () => {
  const h = setup(["A", "B"]);
  await h.cache.autoCleanCache();
  assert.deepEqual([...h.files.keys()], [file("A")]);
});

for (const [label, failure] of [
  ["返回 false", async () => false],
  ["拒绝", async () => { throw new Error("permission denied"); }],
]) {
  test(`原生 touch ${label} 时明确告警且不打断播放`, async () => {
    const h = setup();
    h.rnfs.touch = failure;
    h.progress(1);
    h.progress(1.25);
    h.progress(1.5);
    await flush();
    assert.equal(h.warnings.length, 1);
    assert.match(h.warnings[0].join(" "), /音频缓存.*时间/);
    assert.equal(h.state.isPlaying, true);
  });
}
