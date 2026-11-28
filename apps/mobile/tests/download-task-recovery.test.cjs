const assert = require('node:assert/strict');
const test = require('node:test');
const { createLoader, deferred, mobileRequire } = require('./helpers/loadTs.cjs');
const KEY = 'auralflow.mobile.downloadTasks.v1';
const song = { id: 'one', source: 'tx', name: '歌曲', singer: '歌手', albumName: '专辑',
  txMeta: { strMediaMid: 'media-mid', songId: '123', albumMid: 'album-mid' } };
const record = (id, status = 'pending') => ({ song: { ...song, id }, quality: 'flac', status, updatedAt: 100 });

function setup(storage = new Map(), options = {}) {
  const starts = [], writes = [], logs = [];
  class DownloadInterruptedError extends Error { constructor(reason) { super(reason); this.reason = reason; } }
  const load = createLoader({
    zustand: mobileRequire('zustand'),
    '@lx/core': { buildSongKey: item => `${item.source}:${item.id}` },
    '@react-native-async-storage/async-storage': {
      getItem: async key => {
        if (options.failRead && key === KEY) throw new Error('task read denied');
        const raw = storage.get(key) ?? null;
        if (key === KEY && options.readGate) await options.readGate.promise;
        return raw;
      },
      setItem: async (key, raw) => {
        if (options.failWrite && key === KEY) throw new Error('task write denied');
        writes.push([key, raw]); storage.set(key, raw);
      },
    },
    '@/services/downloadService': {
      DownloadInterruptedError, loadDownloads: async () => {
        if (options.completedGate) await options.completedGate.promise;
        return options.completed ?? [];
      }, saveDownloads: async () => {},
      downloadSong: (track, progress, quality, warnings, complete) => {
        const gate = deferred(); starts.push({ song: track, quality, gate, complete }); return gate.promise;
      },
      pauseDownload: () => { starts.at(-1)?.gate.reject(new DownloadInterruptedError('paused')); return true; },
      cancelDownload: () => starts.at(-1)?.gate.reject(new DownloadInterruptedError('cancelled')),
      isDownloadPaused: () => true, cancelAllDownloads: async () => {}, clearDownloadedFiles: async () => {},
      getDownloadedFileSize: async () => 200, removeDownloadedByPath: async () => {}, removeDownloadedFile: async () => {},
    },
    '@/stores/playbackSettingsStore': { usePlaybackSettingsStore: { getState: () => ({ defaultQuality: 'flac' }) } },
    '@/services/hapticService': { hapticSuccess() {} },
    '@/services/logger': { logger: { warn: (...args) => logs.push(args), error: (...args) => logs.push(args) } },
  });
  return { store: load('src/stores/downloadStore.ts').useDownloadStore, storage, starts, writes, logs };
}

async function until(predicate) {
  for (let index = 0; index < 100; index++) { if (predicate()) return; await new Promise(setImmediate); }
  assert.fail('未到达异步检查点');
}

test('重新启动恢复排队、暂停与失败任务为中断记录，不自动启动网络下载', async () => {
  const h = setup(new Map([[KEY, JSON.stringify({ version: 1, tasks: [record('a'), record('b', 'paused'), record('c', 'failed')] })]]));
  await h.store.getState().loadDownloads();
  assert.deepEqual(h.store.getState().failedDownloads.map(item => item.song.id), ['a', 'b', 'c']);
  assert.ok(h.store.getState().failedDownloads.every(item => /中断|暂停|失败/.test(item.error)));
  assert.equal(h.store.getState().downloading.length, 0);
  assert.equal(h.starts.length, 0);
  assert.deepEqual(h.store.getState().failedDownloads[0].song.txMeta, song.txMeta);
});

test('下载开始前落盘白名单元数据，失败原因和URL凭证不进入恢复文件', async () => {
  const h = setup();
  const pending = h.store.getState().downloadSong({ ...song, url: 'https://secret.invalid/token', picUrl: 'https://secret.invalid/cover',
    cookie: 'secret-cookie', headers: { Authorization: 'secret' } }, 'flac');
  await until(() => h.starts.length === 1);
  assert.ok(h.storage.has(KEY), '原生下载开始前必须先保存任务');
  const saved = h.storage.get(KEY);
  assert.doesNotMatch(saved, /secret|url|headers|cookie/i);
  assert.equal(JSON.parse(saved).tasks[0].status, 'pending');
  h.starts[0].gate.reject(new Error('https://secret.invalid/failed?token=secret'));
  assert.equal((await pending).status, 'failed');
  assert.doesNotMatch(h.storage.get(KEY), /secret|url|headers|cookie/i);
  const restarted = setup(h.storage);
  await restarted.store.getState().loadDownloads();
  assert.equal(restarted.store.getState().failedDownloads.length, 1);
  assert.match(restarted.store.getState().failedDownloads[0].error, /失败/);
});

test('任务记录损坏或读取失败时拒绝覆盖和启动，明确显示错误', async () => {
  for (const [raw, options] of [['{broken', {}], ['{}', {}], [JSON.stringify({ version: 1, tasks: [] }), { failRead: true }]]) {
    const h = setup(new Map([[KEY, raw]]), options);
    await h.store.getState().loadDownloads();
    assert.ok(h.store.getState().error);
    const result = await h.store.getState().downloadSong(song, 'flac');
    assert.equal(result.status, 'failed');
    assert.equal(h.starts.length, 0);
    assert.equal(h.storage.get(KEY), raw);
    assert.equal(h.writes.length, 0);
  }
});

test('任务保存失败不假装已排队，也不启动原生下载', async () => {
  const h = setup(new Map(), { failWrite: true });
  const pending = h.store.getState().downloadSong(song, 'flac');
  await until(() => h.starts.length > 0 || h.store.getState().error);
  assert.equal(h.starts.length, 0);
  const result = await pending;
  assert.equal(result.status, 'failed');
  assert.match(h.store.getState().error, /write denied/);
  assert.equal(h.starts.length, 0);
});

test('完成记录优先，过期任务不再出现；移除中断记录持久生效', async () => {
  const h = setup(new Map([[KEY, JSON.stringify({ version: 1, tasks: [record('done'), record('retry')] })]]),
    { completed: [{ song: { ...song, id: 'done' }, quality: 'flac', downloadDate: 1 }] });
  await h.store.getState().loadDownloads();
  assert.deepEqual(h.store.getState().failedDownloads.map(item => item.song.id), ['retry']);
  h.store.getState().removeFailedDownload({ ...song, id: 'retry' }, 'flac');
  await until(() => h.storage.has(KEY) && JSON.parse(h.storage.get(KEY)).tasks.length === 0);
  const restart = setup(h.storage);
  await restart.store.getState().loadDownloads();
  assert.equal(restart.store.getState().failedDownloads.length, 0);
});

test('移除已完成记录时同时清理其过期恢复元数据', async () => {
  const completed = { song: { ...song, id: 'done' }, quality: 'flac', downloadDate: 1, localPath: '/mock/done.flac' };
  const h = setup(new Map([[KEY, JSON.stringify({ version: 1, tasks: [record('done')] })]]), { completed: [completed] });
  await h.store.getState().loadDownloads();
  await h.store.getState().removeDownloadRecord(completed.song, 'flac');
  assert.deepEqual(JSON.parse(h.storage.get(KEY)).tasks, []);
});

test('暂停和取消任务均写入恢复状态，进度变化不反复落盘', async () => {
  const h = setup();
  const pending = h.store.getState().downloadSong(song, 'flac');
  await until(() => h.starts.length === 1);
  const count = h.writes.length;
  h.store.getState().downloadProgress({ ...song, quality: 'flac' }, { progress: 0.5, bytesWritten: 10, contentLength: 20, speed: 2 });
  await new Promise(setImmediate);
  assert.equal(h.writes.length, count);
  h.store.getState().pauseDownload(song, 'flac');
  await pending;
  await until(() => JSON.parse(h.storage.get(KEY)).tasks[0]?.status === 'paused');
  h.store.getState().cancelDownload(song, 'flac');
  await until(() => JSON.parse(h.storage.get(KEY)).tasks.length === 0);
});

test('首次读取期间取消不启动下载，也不复活同一歌曲的旧中断任务', async () => {
  const readGate = deferred();
  const h = setup(new Map([[KEY, JSON.stringify({ version: 1, tasks: [record(song.id)] })]]), { readGate });
  const pending = h.store.getState().downloadSong(song, 'flac');
  h.store.getState().cancelDownload(song, 'flac');
  readGate.resolve();
  assert.equal((await pending).status, 'cancelled');
  await until(() => JSON.parse(h.storage.get(KEY)).tasks.length === 0);
  assert.equal(h.starts.length, 0);
  assert.equal(h.store.getState().failedDownloads.length, 0);
});

test('清空下载等待在途任务读取结束，不让旧快照复活已清空的记录', async () => {
  const readGate = deferred();
  const h = setup(new Map([[KEY, JSON.stringify({ version: 1, tasks: [record('old')] })]]), { readGate });
  const loading = h.store.getState().loadDownloads();
  await new Promise(setImmediate);
  const clearing = h.store.getState().clearDownloads();
  await new Promise(setImmediate);
  readGate.resolve();
  await Promise.all([loading, clearing]);
  assert.equal(h.store.getState().failedDownloads.length, 0);
  assert.deepEqual(JSON.parse(h.storage.get(KEY)).tasks, []);
});

test('清空开始后才进入任务恢复读取，旧任务也不能在清空结束后重新出现', async () => {
  const completedGate = deferred();
  const readGate = deferred();
  const h = setup(new Map([[KEY, JSON.stringify({ version: 1, tasks: [record('old')] })]]), { completedGate, readGate });
  const loading = h.store.getState().loadDownloads();
  await new Promise(setImmediate);
  const clearing = h.store.getState().clearDownloads();
  await new Promise(setImmediate);
  completedGate.resolve();
  await new Promise(setImmediate);
  readGate.resolve();
  await Promise.all([loading, clearing]);
  assert.deepEqual(h.store.getState().failedDownloads, []);
  assert.deepEqual(JSON.parse(h.storage.get(KEY)).tasks, []);
});

test('重试全部使用原音质重新下载，完成后从恢复清单移除，未重试的暂停状态保留', async () => {
  const h = setup(new Map([[KEY, JSON.stringify({ version: 1, tasks: [record('a'), record('b', 'paused')] })]]));
  await h.store.getState().loadDownloads();
  const first = h.store.getState().downloadSong({ ...song, id: 'a' }, 'flac');
  await until(() => h.starts.length === 1);
  assert.equal(JSON.parse(h.storage.get(KEY)).tasks.find(item => item.song.id === 'b').status, 'paused');
  h.starts[0].gate.reject(new Error('temporary failure'));
  await first;
  const retry = h.store.getState().retryFailedDownloads();
  await until(() => h.starts.length === 3);
  for (const task of h.starts.slice(1)) {
    assert.equal(task.quality, 'flac');
    await task.complete(`/mock/${task.song.id}.flac`, { isActive: () => true, commit() {} }, 200);
    task.gate.resolve(`/mock/${task.song.id}.flac`);
  }
  await retry;
  assert.equal(h.store.getState().failedDownloads.length, 0);
  assert.deepEqual(JSON.parse(h.storage.get(KEY)).tasks, []);
});
