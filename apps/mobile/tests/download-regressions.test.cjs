const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { createLoader, deferred, mobileRequire } = require("./helpers/loadTs.cjs");
const loadCore = createLoader({});
const streamIntegrity = loadCore("../../packages/core/src/stream-integrity.ts");
const { cloudFileExtension } = loadCore("../../packages/core/src/sources/cloud.ts");

const DIRECTORY = "/mock/doc/auralflow/downloads";
const STORE_KEY = "auralflow.mobile.downloads";
const song = { source: "wy", id: "audit", name: "Audit", singer: "Mock", interval: 200 };
const secondSong = { ...song, id: "second" };
const url = { url: "https://mock.invalid/audio.flac", quality: "flac" };
const audioPath = `${DIRECTORY}/wy-audit-flac.flac`;
const lyricPath = `${DIRECTORY}/wy-audit-flac.lrc`;

async function until(predicate) {
  for (let i = 0; i < 200; i++) {
    if (predicate()) return;
    await new Promise(setImmediate);
  }
  assert.fail("未到达预期的异步检查点");
}

function setup(options = {}) {
  const files = new Map();
  const storage = new Map();
  const events = [];
  const jobs = [];
  const parses = [];
  const probes = [];
  const cloudResolutions = [];
  const saves = [];
  const tagWrites = [];
  const fileReads = [];
  const recordReads = [];
  let lyricsCalls = 0;
  let haptics = 0;
  const rnfs = {
    DocumentDirectoryPath: "/mock/doc",
    CachesDirectoryPath: "/mock/cache",
    exists: async (raw) => {
      const p = raw.replace(/^file:\/\//, "");
      if (p === "/mock/doc/auralflow" && options.directoryGate) await options.directoryGate.promise;
      return files.has(p) || p === "/mock/doc/auralflow" || p === DIRECTORY;
    },
    mkdir: async () => {},
    stat: async (p) => {
      if (!files.has(p)) throw new Error("ENOENT");
      return { size: options.audioSize && p.endsWith(".part") ? options.audioSize : Buffer.byteLength(files.get(p)) };
    },
    readDir: async (dir) => [...files].filter(([p]) => path.posix.dirname(p) === dir)
      .map(([p, data]) => ({ name: path.posix.basename(p), path: p, size: data.length, isFile: () => true })),
    unlink: async (p) => {
      if (options.failUnlink?.(p)) throw new Error("Mock unlink denied");
      if (!files.delete(p)) throw new Error("ENOENT");
      events.push(`unlink:${p}`);
    },
    moveFile: async (from, to) => {
      if (!files.has(from)) throw new Error("ENOENT");
      files.set(to, files.get(from)); files.delete(from);
      events.push(`move:${from}:${to}`);
    },
    writeFile: async (p, data) => {
      files.set(p, data); events.push(`write:${p}`);
    },
    readFile: async (p, encoding) => {
      fileReads.push({ path: p, encoding });
      if (!files.has(p)) throw new Error("ENOENT");
      return encoding === "base64" ? Buffer.from(files.get(p)).toString("base64") : files.get(p);
    },
    downloadFile: (request) => {
      const pending = deferred();
      const id = jobs.length + 1;
      files.set(request.toFile, `partial-${id}`);
      events.push(`start:${id}`);
      const job = {
        request, pending, stopped: false,
        finish() {
          files.set(request.toFile, `complete-audio-${id}`);
          pending.resolve({ statusCode: request.fromUrl.includes("cover") ? options.coverStatus ?? 200 : 200, bytesWritten: options.audioSize ?? 16 });
        },
      };
      jobs.push(job);
      if (!options.manualNative) job.finish();
      return { jobId: id, promise: pending.promise };
    },
    stopDownload: (id) => {
      const job = jobs[id - 1];
      job.stopped = true;
      events.push(`stop:${id}`);
      if (!options.manualStop) job.pending.reject(new Error("Download cancelled"));
    },
  };
  const load = createLoader({
    "@react-native-async-storage/async-storage": {
      getItem: async (key) => {
        const raw = storage.get(key) ?? null;
        if (key === STORE_KEY) {
          recordReads.push(raw);
          if (options.readGate) await options.readGate.promise;
        }
        return raw;
      },
      setItem: async (key, value) => {
        if (key === STORE_KEY) {
          saves.push(JSON.parse(value));
          if (saves.length === 1 && options.saveGate) await options.saveGate.promise;
        }
        storage.set(key, value);
      },
    },
    "react-native-fs": rnfs,
    "react-native": { NativeModules: {
      DownloadFileModule: { commitDownload: rnfs.moveFile },
      DownloadTagModule: { writeMp3Tags: async (audioFilePath, metadata, coverPath) => {
        tagWrites.push({ audioFilePath, metadata, coverPath });
        if (options.tagGate) await options.tagGate.promise;
        if (options.failTagWrite) throw new Error("ENOSPC");
      } },
    } },
    "@lx/core": {
      ...streamIntegrity,
      cloudFileExtension,
      DEFAULT_QUALITY_UPGRADE_WINDOW_MS: 0,
      raceForBestQuality: (attempts) => Promise.any(attempts),
      // 歌曲键规则（source:id）已收敛到 core，下载链路直接用
      buildSongKey: (song) => `${song.source}:${song.id}`,
    },
    "./musicApi": {
      parseUrl: (track) => {
        parses.push(track.id);
        return parses.length === 1 && options.parseGate ? options.parseGate.promise : Promise.resolve(options.resolvedUrl ?? url);
      },
      buildStreamHeaders: () => ({}),
      fetchSongLyrics: async () => {
        lyricsCalls++;
        if (lyricsCalls === 1 && options.lyricsGate) await options.lyricsGate.promise;
        return [{ time: 0, text: "mock lyric" }];
      },
    },
    "./playerService": {
      resolveUrlWithCustomSource: async () => { throw new Error("Mock source unavailable"); },
      resolveCloudSongUrl: async (track, quality) => {
        cloudResolutions.push({ track, quality });
        return options.resolvedUrl?.url ?? url.url;
      },
    },
    "./hiddenFallbackService": { resolveHiddenFallback: async () => null },
    "./streamProbe": { probeStreamUrl: async (streamUrl) => {
      probes.push(streamUrl);
      return options.probeResult ?? { ok: true };
    } },
    zustand: mobileRequire("zustand"),
    "@/stores/playbackSettingsStore": { usePlaybackSettingsStore: { getState: () => ({ defaultQuality: "flac" }) } },
    "@/services/hapticService": { hapticSuccess: () => { haptics++; } },
    "@/services/logger": { logger: {
      warn: (...args) => events.push(["warn", ...args]),
      error: (...args) => events.push(["error", ...args]),
    } },
  });
  const service = load("src/services/downloadService.ts");
  const store = load("src/stores/downloadStore.ts").useDownloadStore;
  return {
    files, storage, events, jobs, parses, probes, cloudResolutions, saves, service, store, tagWrites, fileReads, recordReads,
    saved: () => JSON.parse(storage.get(STORE_KEY) ?? "[]"),
    get lyricsCalls() { return lyricsCalls; },
    get haptics() { return haptics; },
  };
}

const settings = { timeout: 5000 };

test("30s 的 320k 试听被下载拒绝，不启动写入或保存完成记录", settings, async () => {
  const h = setup({
    resolvedUrl: { url: "https://mock.invalid/preview.mp3", quality: "320k" },
    probeResult: { ok: true, totalBytes: 1_200_000 },
  });
  const result = await h.store.getState().downloadSong(song, "320k");
  assert.equal(result.status, "failed");
  assert.match(result.error, /试听片段（约 30s）/);
  assert.equal(h.probes.length, 1);
  assert.equal(h.jobs.length, 0);
  assert.equal(h.files.size, 0);
  assert.deepEqual(h.saved(), []);
  assert.deepEqual(h.saves, []);
  assert.deepEqual(h.store.getState().downloads, []);
  assert.equal(h.store.getState().failedDownloads.length, 1);
  assert.equal(h.haptics, 0);
});

test("完整 320k 音频继续完成下载并保存记录", settings, async () => {
  const h = setup({
    resolvedUrl: { url: "https://mock.invalid/full.mp3", quality: "320k" },
    probeResult: { ok: true, totalBytes: 8_000_000 },
  });
  assert.equal((await h.store.getState().downloadSong(song, "320k")).status, "completed");
  assert.equal(h.jobs.length, 1);
  assert.equal(h.saved().length, 1);
});

test("云盘原文件继续绕过下载试听估算并保留真实扩展名", settings, async () => {
  const cloudSong = { ...song, wyCloud: true, cloudMeta: { fileName: "original.mp3" } };
  const h = setup({ probeResult: { ok: true, totalBytes: 1_200_000 } });
  assert.equal((await h.store.getState().downloadSong(cloudSong, "flac")).status, "completed");
  assert.deepEqual(h.cloudResolutions, [{ track: cloudSong, quality: "flac" }]);
  assert.equal(h.parses.length, 0);
  assert.equal(h.probes.length, 0);
  assert.equal(h.jobs.length, 1);
  assert.equal(h.saved()[0].localPath, `file://${DIRECTORY}/wy-audit-original.mp3`);
});

test("取消取链中的任务，不启动原生下载或保存完成记录", settings, async () => {
  const parseGate = deferred();
  const h = setup({ parseGate });
  const pending = h.store.getState().downloadSong(song, "flac");
  await until(() => h.parses.length === 1);
  h.store.getState().cancelDownload(song, "flac");
  parseGate.resolve(url);
  assert.equal((await pending).status, "cancelled");
  assert.equal(h.jobs.length, 0);
  assert.deepEqual(h.saved(), []);
  assert.equal(h.files.size, 0);
});

test("目录检查前取消，也不会在异步检查后重新入队", settings, async () => {
  const directoryGate = deferred();
  const h = setup({ directoryGate });
  const pending = h.store.getState().downloadSong(song, "flac");
  h.store.getState().cancelDownload(song, "flac");
  directoryGate.resolve();
  assert.equal((await pending).status, "cancelled");
  assert.equal(h.jobs.length, 0);
});

test("取消排队任务后同 key 重试，旧回调不得移除新任务", settings, async () => {
  const parseGate = deferred();
  const h = setup({ parseGate });
  const first = h.store.getState().downloadSong(song, "flac");
  await until(() => h.parses.length === 1);
  const old = h.store.getState().downloadSong(secondSong, "flac");
  await new Promise(setImmediate);
  h.store.getState().cancelDownload(secondSong, "flac");
  const retry = h.store.getState().downloadSong(secondSong, "flac");
  assert.equal((await old).status, "cancelled");
  assert.equal(h.store.getState().downloading.filter((item) => item.song.id === secondSong.id).length, 1);
  parseGate.resolve(url);
  assert.equal((await first).status, "completed");
  assert.equal((await retry).status, "completed");
  assert.equal(h.saved().length, 2);
});

test("取消原生下载后立即重试，不复用半成品或接受旧进度", settings, async () => {
  const h = setup({ manualNative: true, manualStop: true });
  const first = h.store.getState().downloadSong(song, "flac");
  await until(() => h.jobs.length === 1);
  h.store.getState().cancelDownload(song, "flac");
  const retry = h.store.getState().downloadSong({ ...song, name: "Retry" }, "flac");
  await new Promise(setImmediate);
  h.jobs[0].request.progress({ bytesWritten: 9, contentLength: 10 });
  assert.equal(h.store.getState().downloading[0]?.progress, 0);
  assert.deepEqual(h.saved(), []);
  h.jobs[0].finish();
  assert.equal((await first).status, "cancelled");
  await until(() => h.jobs.length === 2);
  h.jobs[1].finish();
  assert.equal((await retry).status, "completed");
  assert.equal(h.saved()[0].song.name, "Retry");
  assert.equal(h.files.get(audioPath), "complete-audio-2");
  assert.equal(h.haptics, 1);
});

test("暂停取链后继续，只允许继续后的任务下载", settings, async () => {
  const parseGate = deferred();
  const h = setup({ parseGate });
  const first = h.store.getState().downloadSong(song, "flac");
  await until(() => h.parses.length === 1);
  h.store.getState().pauseDownload(song, "flac");
  parseGate.resolve(url);
  assert.equal((await first).status, "inProgress");
  assert.equal(h.jobs.length, 0);
  assert.equal(h.store.getState().downloading[0].status, "paused");
  h.store.getState().resumeDownload(song, "flac");
  await until(() => h.saved().length === 1);
  assert.equal(h.jobs.length, 1);
});

test("原生下载暂停后立即继续，旧完成不得覆盖新任务", settings, async () => {
  const h = setup({ manualNative: true, manualStop: true });
  const first = h.store.getState().downloadSong(song, "flac");
  await until(() => h.jobs.length === 1);
  h.store.getState().pauseDownload(song, "flac");
  h.store.getState().resumeDownload(song, "flac");
  h.jobs[0].finish();
  assert.equal((await first).status, "inProgress");
  await until(() => h.jobs.length === 2);
  assert.equal(h.store.getState().downloading.length, 1);
  assert.deepEqual(h.saved(), []);
  h.jobs[1].finish();
  await until(() => h.saved().length === 1);
  assert.equal(h.files.get(audioPath), "complete-audio-2");
  assert.equal(h.haptics, 1);
});

test("记录持久化期间取消并重试，回滚旧记录且保留新文件", settings, async () => {
  const saveGate = deferred();
  const h = setup({ saveGate });
  const first = h.store.getState().downloadSong(song, "flac");
  await until(() => h.saves.length === 1);
  h.store.getState().cancelDownload(song, "flac");
  const retry = h.store.getState().downloadSong({ ...song, name: "Retry" }, "flac");
  saveGate.resolve();
  assert.equal((await first).status, "cancelled");
  assert.equal((await retry).status, "completed");
  assert.equal(h.saved().length, 1);
  assert.equal(h.saved()[0].song.name, "Retry");
  assert.equal(h.files.get(audioPath), "complete-audio-2");
  assert.equal(h.haptics, 1);
  assert.equal(h.store.getState().failedDownloads.length, 0);
});

test("歌词后处理期间取消，清理音频且不写完成记录", settings, async () => {
  const lyricsGate = deferred();
  const h = setup({ lyricsGate });
  const first = h.store.getState().downloadSong(song, "flac");
  await until(() => h.lyricsCalls === 1);
  h.store.getState().cancelDownload(song, "flac");
  lyricsGate.resolve();
  assert.equal((await first).status, "cancelled");
  assert.equal(h.files.size, 0);
  assert.deepEqual(h.saved(), []);
});

test("删除下载时同时删除对应歌词，再次下载必须获取音频", settings, async () => {
  const h = setup();
  assert.equal((await h.store.getState().downloadSong(song, "flac")).status, "completed");
  assert.equal(h.files.has(lyricPath), true);
  await h.store.getState().removeDownload(song, "flac");
  assert.equal(h.files.has(audioPath), false);
  assert.equal(h.files.has(lyricPath), false);
  assert.equal((await h.store.getState().downloadSong(song, "flac")).status, "completed");
  assert.equal(h.jobs.length, 2);
  assert.equal(h.saved()[0].localPath, `file://${audioPath}`);
});

test("遗留旁挂文件不是音频，不能短路重新下载", settings, async () => {
  const h = setup();
  for (const ext of ["lrc", "jpg", "json", "tmp"]) h.files.set(`${DIRECTORY}/wy-audit-flac.${ext}`, "sidecar");
  assert.equal((await h.store.getState().downloadSong(song, "flac")).status, "completed");
  assert.equal(h.jobs.length, 1);
  assert.equal(h.saved()[0].localPath, `file://${audioPath}`);
});

test("复用实际扩展名音频，删除时不影响其他音质的歌词", settings, async () => {
  const h = setup();
  const actualPath = `${DIRECTORY}/wy-audit-flac.m4a`;
  const otherLyric = `${DIRECTORY}/wy-audit-320k.lrc`;
  h.files.set(lyricPath, "lyric");
  h.files.set(actualPath, "complete-audio");
  h.files.set(otherLyric, "other lyric");
  assert.equal((await h.store.getState().downloadSong(song, "flac")).status, "completed");
  assert.equal(h.saved()[0].localPath, `file://${actualPath}`);
  assert.equal(h.jobs.length, 0);
  await h.store.getState().removeDownload(song, "flac");
  assert.equal(h.files.has(actualPath), false);
  assert.equal(h.files.has(lyricPath), false);
  assert.equal(h.files.has(otherLyric), true);
});


test("取链未返回也能取消并重试，迟到结果不得启动旧下载", settings, async () => {
  const parseGate = deferred();
  const h = setup({ parseGate });
  let outcome;
  const first = h.store.getState().downloadSong(song, "flac").then((value) => { outcome = value; });
  await until(() => h.parses.length === 1);
  h.store.getState().cancelDownload(song, "flac");
  await until(() => outcome !== undefined);
  assert.equal(outcome.status, "cancelled");
  assert.equal((await h.store.getState().downloadSong(song, "flac")).status, "completed");
  parseGate.resolve(url);
  await first;
  await new Promise(setImmediate);
  assert.equal(h.jobs.length, 1);
  assert.equal(h.files.get(audioPath), "complete-audio-1");
});

test("持久化期间仅取消不重试，磁盘记录和文件均为空", settings, async () => {
  const saveGate = deferred();
  const h = setup({ saveGate });
  const first = h.store.getState().downloadSong(song, "flac");
  await until(() => h.saves.length === 1);
  h.store.getState().cancelDownload(song, "flac");
  saveGate.resolve();
  assert.equal((await first).status, "cancelled");
  assert.deepEqual(h.saves.map((items) => items.length), [1, 0]);
  assert.deepEqual(h.saved(), []);
  assert.deepEqual(h.store.getState().downloads, []);
  assert.equal(h.files.size, 0);
  assert.equal(h.haptics, 0);
});

test("不带音质取消已暂停任务，再下载不残留暂停标记", settings, async () => {
  const h = setup({ manualNative: true });
  const first = h.store.getState().downloadSong(song, "flac");
  await until(() => h.jobs.length === 1);
  h.store.getState().pauseDownload(song, "flac");
  assert.equal((await first).status, "inProgress");
  h.store.getState().cancelDownload(song);
  assert.equal(h.service.isDownloadPaused(song, "flac"), false);
  assert.equal(h.files.size, 0);
  const retry = h.store.getState().downloadSong(song, "flac");
  await until(() => h.jobs.length === 2);
  h.jobs[1].finish();
  assert.equal((await retry).status, "completed");
});

test("继续操作只作用于暂停任务，不替换仍在运行的尝试", settings, async () => {
  const h = setup({ manualNative: true });
  const first = h.store.getState().downloadSong(song, "flac");
  await until(() => h.jobs.length === 1);
  h.store.getState().resumeDownload(song, "flac");
  h.jobs[0].finish();
  assert.equal((await first).status, "completed");
  await until(() => h.store.getState().downloading.length === 0);
  assert.equal(h.saves.length, 1);
  assert.equal(h.haptics, 1);
});

test("删除文件失败必须报告错误，不能提前丢弃持久化记录", settings, async () => {
  const h = setup({ failUnlink: (p) => p === audioPath });
  await h.store.getState().downloadSong(song, "flac");
  await h.store.getState().removeDownload(song, "flac");
  assert.equal(h.files.has(audioPath), true);
  assert.equal(h.saved().length, 1);
  assert.equal(h.store.getState().downloads.length, 1);
  assert.match(h.store.getState().error, /Mock unlink denied/);
});

test("暂停停止尚未完成时重复继续，不重复提交新尝试", settings, async () => {
  const h = setup({ manualNative: true, manualStop: true });
  const first = h.store.getState().downloadSong(song, "flac");
  await until(() => h.jobs.length === 1);
  h.store.getState().pauseDownload(song, "flac");
  h.store.getState().resumeDownload(song, "flac");
  h.store.getState().resumeDownload(song, "flac");
  h.jobs[0].finish();
  assert.equal((await first).status, "inProgress");
  await until(() => h.jobs.length === 2);
  h.jobs[1].finish();
  await until(() => h.store.getState().downloading.length === 0);
  assert.equal(h.saves.length, 1);
  assert.equal(h.haptics, 1);
});


test("音频下载和后处理结束前，不允许从最终路径读取半成品", settings, async () => {
  const lyricsGate = deferred();
  const h = setup({ manualNative: true, lyricsGate });
  const pending = h.store.getState().downloadSong(song, "flac");
  await until(() => h.jobs.length === 1);
  const duringDownload = await h.service.getDownloadedPath(song, "flac");
  h.jobs[0].finish();
  await until(() => h.lyricsCalls === 1);
  const duringProcessing = await h.service.getDownloadedPath(song, "flac");
  lyricsGate.resolve();
  assert.equal((await pending).status, "completed");
  assert.equal(duringDownload, null);
  assert.equal(duringProcessing, null);
  assert.ok(h.jobs[0].request.toFile.endsWith(".part"));
  assert.equal(await h.service.getDownloadedPath(song, "flac"), `file://${audioPath}`);
  assert.equal([...h.files.keys()].some(p => p.endsWith(".part")), false);
});

test("重新启动后的临时音频不能作为已下载文件且会被清理", settings, async () => {
  const h = setup();
  h.files.set(`${audioPath}.old.part`, "unfinished");
  assert.equal(await h.service.getDownloadedPath(song, "flac"), null);
  await h.service.ensureDownloadDirectory();
  assert.equal(h.files.size, 0);
});

test("200响应但实际为空时不能提交下载记录", settings, async () => {
  const h = setup({ manualNative: true });
  const pending = h.store.getState().downloadSong(song, "flac");
  await until(() => h.jobs.length === 1);
  h.files.set(h.jobs[0].request.toFile, "");
  h.jobs[0].pending.resolve({ statusCode: 200, bytesWritten: 0 });
  assert.equal((await pending).status, "failed");
  assert.deepEqual(h.saved(), []);
  assert.equal(h.files.size, 0);
});


test("MP3标签部分写入失败不得发布损坏音频", settings, async () => {
  const h = setup({ failTagWrite: true, resolvedUrl: { url: "https://mock.invalid/audio.mp3", quality: "320k" } });
  const result = await h.store.getState().downloadSong(song, "320k");
  assert.equal(result.status, "failed");
  assert.deepEqual(h.saved(), []);
  assert.equal(h.files.size, 0);
});

test("MP3 后处理仅向原生传路径与元数据，不把音频或封面读入 JS", settings, async () => {
  const h = setup({ resolvedUrl: { url: "https://mock.invalid/audio.mp3", quality: "320k" } });
  const track = { ...song, albumName: "Album", picUrl: "https://mock.invalid/cover.png" };
  assert.equal((await h.store.getState().downloadSong(track, "320k")).status, "completed");
  assert.equal(h.tagWrites.length, 1);
  assert.ok(h.tagWrites[0].audioFilePath.endsWith(".part"));
  assert.deepEqual(h.tagWrites[0].metadata, {
    title: "Audit", artist: "Mock", album: "Album", lyrics: "[00:00.000]mock lyric",
  });
  assert.equal(typeof h.tagWrites[0].coverPath, "string");
  assert.deepEqual(h.fileReads, []);
  assert.equal(h.files.has(h.tagWrites[0].coverPath), false);
});

test("原生标签未结束时取消等待原生收尾，随后清理且不发布文件", settings, async () => {
  const tagGate = deferred();
  const h = setup({ tagGate, resolvedUrl: { url: "https://mock.invalid/audio.mp3", quality: "320k" } });
  let settled = false;
  const pending = h.store.getState().downloadSong(song, "320k").then(result => { settled = true; return result; });
  await until(() => h.tagWrites.length === 1);
  h.store.getState().cancelDownload(song, "320k");
  await new Promise(setImmediate);
  assert.equal(settled, false);
  assert.equal(h.files.has(h.tagWrites[0].audioFilePath), true);
  tagGate.resolve();
  assert.equal((await pending).status, "cancelled");
  assert.equal(h.files.size, 0);
  assert.deepEqual(h.saved(), []);
});

test("大于旧25MiB限制的MP3仍执行原生标签写入", settings, async () => {
  const h = setup({ audioSize: 30 * 1024 * 1024, resolvedUrl: { url: "https://mock.invalid/audio.mp3", quality: "320k" } });
  assert.equal((await h.store.getState().downloadSong(song, "320k")).status, "completed");
  assert.equal(h.tagWrites.length, 1);
  assert.deepEqual(h.fileReads, []);
});

test("封面下载失败显式记录警告，音频标签仍写入并清理封面临时文件", settings, async () => {
  const h = setup({ coverStatus: 503, resolvedUrl: { url: "https://mock.invalid/audio.mp3", quality: "320k" } });
  const track = { ...song, picUrl: "https://mock.invalid/cover.png" };
  assert.equal((await h.store.getState().downloadSong(track, "320k")).status, "completed");
  assert.equal(h.tagWrites[0].coverPath, null);
  assert.match(h.saved()[0].warning, /下载内嵌封面失败.*503/);
  assert.equal([...h.files.keys()].some(p => p.endsWith(".tmp")), false);
});

test("标签与临时封面清理同时失败时两项错误都报告", settings, async () => {
  const h = setup({ failTagWrite: true, failUnlink: p => p.endsWith(".tmp"),
    resolvedUrl: { url: "https://mock.invalid/audio.mp3", quality: "320k" } });
  const result = await h.store.getState().downloadSong({ ...song, picUrl: "https://mock.invalid/cover.png" }, "320k");
  assert.equal(result.status, "failed");
  assert.match(result.error, /ENOSPC/);
  assert.match(result.error, /清理临时封面失败.*Mock unlink denied/);
});

test("清空下载先中断在途与排队任务，收尾后不落盘也不回写记录", settings, async () => {
  const h = setup({ manualNative: true, manualStop: true });
  const playing = h.store.getState().downloadSong(song, "flac");
  await until(() => h.jobs.length === 1);
  const queued = h.store.getState().downloadSong(secondSong, "flac");
  await new Promise(setImmediate);
  const cleared = h.store.getState().clearDownloads();
  await new Promise(setImmediate);
  // 清空必须先停掉在途的原生下载（排队任务同步被取消）
  assert.equal(h.jobs[0].stopped, true, "清空下载必须先停止在途原生任务");
  assert.equal((await queued).status, "cancelled");
  assert.deepEqual(h.saved(), []);
  // 在途任务收尾完成后，清空不得留下任何文件或记录
  h.jobs[0].finish();
  await cleared;
  assert.equal((await playing).status, "cancelled");
  assert.deepEqual(h.saved(), []);
  assert.equal(h.files.size, 0);
  assert.equal(h.store.getState().downloading.length, 0);
  assert.equal(h.store.getState().downloads.length, 0);
});

test("清空下载同时取消已暂停任务，不留下无法继续的残留", settings, async () => {
  const h = setup({ manualNative: true });
  const first = h.store.getState().downloadSong(song, "flac");
  await until(() => h.jobs.length === 1);
  h.store.getState().pauseDownload(song, "flac");
  assert.equal((await first).status, "inProgress");
  assert.equal(h.store.getState().downloading[0].status, "paused");
  await h.store.getState().clearDownloads();
  assert.equal(h.service.isDownloadPaused(song, "flac"), false);
  assert.equal(h.store.getState().downloading.length, 0);
  assert.deepEqual(h.saved(), []);
  assert.equal(h.files.size, 0);
});

const CORRUPT_RECORDS = [["JSON 解析失败", "{not json"], ["不是数组", JSON.stringify({ song })], ["null", "null"]];

test("下载记录：键不存在是空列表；读不懂必须抛错，不能当成没有下载", settings, async () => {
  const h = setup();
  assert.deepEqual(await h.service.loadDownloads(), []);
  for (const [label, raw] of CORRUPT_RECORDS) {
    h.storage.set(STORE_KEY, raw);
    await assert.rejects(h.service.loadDownloads(), undefined, label);
  }
});

for (const [label, raw] of CORRUPT_RECORDS) {
  test(`下载记录损坏（${label}）：读盘报错并留痕，新下载与删除都不得覆盖原记录`, settings, async () => {
    const h = setup();
    h.storage.set(STORE_KEY, raw);
    await h.store.getState().loadDownloads();
    assert.ok(h.store.getState().error, "读盘失败必须进入 state.error");
    assert.equal(h.events.filter(event => event[0] === "error" && event[1] === "[下载] 加载下载记录失败").length, 1);

    const result = await h.store.getState().downloadSong(song, "flac");
    assert.equal(result.status, "failed");
    assert.match(result.error, /已拒绝写入以免覆盖原记录/);
    assert.equal(h.store.getState().failedDownloads.length, 1);
    assert.deepEqual(h.store.getState().downloads, []);

    await h.store.getState().removeDownloadRecord(song, "flac");
    await h.store.getState().removeDownload(song, "flac");
    assert.match(h.store.getState().error, /已拒绝写入以免覆盖原记录/);

    assert.equal(h.storage.get(STORE_KEY), raw);
    assert.deepEqual(h.saves, []);
  });
}

test("下载记录损坏后，清空下载是明确的恢复途径，之后可正常记录", settings, async () => {
  const h = setup();
  h.storage.set(STORE_KEY, "{not json");
  await h.store.getState().loadDownloads();
  await h.store.getState().clearDownloads();
  assert.deepEqual(h.saved(), []);
  assert.equal((await h.store.getState().downloadSong(song, "flac")).status, "completed");
  assert.equal(h.saved().length, 1);
});

test("未先读盘就完成下载：先读入已有记录再追加，不覆盖旧记录", settings, async () => {
  const h = setup();
  const existing = { song: secondSong, quality: "flac", localPath: "file:///mock/second.flac", fileSize: 1, downloadDate: 1 };
  h.storage.set(STORE_KEY, JSON.stringify([existing]));
  assert.equal((await h.store.getState().downloadSong(song, "flac")).status, "completed");
  assert.deepEqual(h.saved().map(item => item.song.id).sort(), ["audit", "second"]);
});

test("刷新旧快照与完成提交串行，后续下载不覆盖刚完成的记录", settings, async () => {
  const options = { manualNative: true };
  const h = setup(options);
  await h.store.getState().loadDownloads();
  const first = h.store.getState().downloadSong(song, "flac");
  await until(() => h.jobs.length === 1);
  const readGate = deferred();
  options.readGate = readGate;
  const readCount = h.recordReads.length;
  const refreshing = h.store.getState().loadDownloads();
  await until(() => h.recordReads.length > readCount);
  h.jobs[0].finish();
  await new Promise(setImmediate);
  readGate.resolve();
  delete options.readGate;
  await Promise.all([first, refreshing]);

  const second = h.store.getState().downloadSong(secondSong, "flac");
  await until(() => h.jobs.length === 2);
  h.jobs[1].finish();
  await second;
  assert.deepEqual(h.store.getState().downloads.map(item => item.song.id).sort(), ["audit", "second"]);
  assert.deepEqual(h.saved().map(item => item.song.id).sort(), ["audit", "second"]);
});

test("首次读取发现同音质已下载后跳过，不重复写入外部目录文件", settings, async () => {
  const h = setup();
  const existing = { song, quality: "flac", localPath: "content://mock/finished.flac", fileSize: 16, downloadDate: 1 };
  h.storage.set(STORE_KEY, JSON.stringify([existing]));
  assert.equal((await h.store.getState().downloadSong(song, "flac")).status, "skipped");
  assert.equal(h.jobs.length, 0);
  assert.equal(h.parses.length, 0);
  assert.deepEqual(h.store.getState().downloading, []);
  assert.deepEqual(h.saved(), [existing]);
});

test("清空与在途完成记录读取串行，旧快照不会复活已清空记录", settings, async () => {
  const options = {};
  const h = setup(options);
  const existing = { song, quality: "flac", localPath: `file://${audioPath}`, fileSize: 16, downloadDate: 1 };
  h.storage.set(STORE_KEY, JSON.stringify([existing]));
  await h.store.getState().loadDownloads();
  const readGate = deferred();
  options.readGate = readGate;
  const readCount = h.recordReads.length;
  const reading = h.store.getState().loadDownloads();
  await until(() => h.recordReads.length > readCount);
  const clearing = h.store.getState().clearDownloads();
  await new Promise(setImmediate);
  readGate.resolve();
  delete options.readGate;
  await Promise.all([reading, clearing]);
  assert.deepEqual(h.store.getState().downloads, []);
  assert.deepEqual(h.saved(), []);
});

test("读取已下载文件大小失败：记录照常保存为未知大小，并留下告警", settings, async () => {
  const h = setup();
  await h.store.getState().addDownload(song, "/mock/missing.flac", "flac");
  assert.equal(h.saved().length, 1);
  assert.equal(h.saved()[0].fileSize, 0);
  const warnings = h.events.filter(event => event[0] === "warn");
  assert.equal(warnings.length, 1);
  assert.match(warnings[0][1], /读取已下载文件大小失败/);
  assert.match(String(warnings[0][2]), /ENOENT/);
});
