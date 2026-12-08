const assert = require('node:assert/strict');
const test = require('node:test');
const { createHash } = require('node:crypto');
const { createLoader, deferred } = require('./helpers/loadTs.cjs');

const APK = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(2044, 7)]);
const expected = { size: APK.length, sha256: createHash('sha256').update(APK).digest('hex') };
const finalPath = '/cache/updates/app.apk';
const url = 'https://example.invalid/app.apk';
async function until(predicate) {
  for (let i = 0; i < 100; i++) {
    if (predicate()) return;
    await new Promise(setImmediate);
  }
  assert.fail('未到达 APK 下载检查点');
}

function setup(initial = {}) {
  const files = new Map(Object.entries(initial));
  const jobs = [], stopped = [], moves = [], warnings = [];
  const rnfs = {
    CachesDirectoryPath: '/cache',
    mkdir: async () => {},
    exists: async path => files.has(path),
    stat: async path => {
      if (!files.has(path)) throw new Error('ENOENT');
      return { size: files.get(path).length, isFile: () => true };
    },
    read: async (path, length, offset, encoding) => files.get(path).subarray(offset, offset + length).toString(encoding),
    hash: async (path, algorithm) => createHash(algorithm).update(files.get(path)).digest('hex'),
    unlink: async path => { if (!files.delete(path)) throw new Error('ENOENT'); },
    downloadFile: request => {
      const gate = deferred();
      const jobId = jobs.length + 1;
      files.set(request.toFile, APK.subarray(0, 1100));
      jobs.push({ request, gate, finish(body = APK, statusCode = 200, bytesWritten = body.length) {
        files.set(request.toFile, body);
        gate.resolve({ statusCode, bytesWritten });
      } });
      return { jobId, promise: gate.promise };
    },
    // RNFS 停止只标记，不保证立即结束原生写入。
    stopDownload: id => stopped.push(id),
  };
  const load = createLoader({
    'react-native-fs': rnfs,
    'react-native': { Platform: { OS: 'android' }, NativeModules: {
      ApkInstallerModule: { installApk: async () => true },
      DownloadFileModule: { commitDownload: async (from, to) => {
        assert.equal(files.has(to), false, '不得覆盖已有正式安装包');
        moves.push([from, to]); files.set(to, files.get(from)); files.delete(from);
      } },
    } },
    '@/services/logger': { logger: { warn: (...args) => warnings.push(args) } },
  });
  return { service: load('src/services/apkInstallService.ts'), files, jobs, stopped, moves, warnings, rnfs };
}

test('下载未完成不能命中正式 APK；校验后才原子发布', async () => {
  const h = setup();
  const pending = h.service.downloadApk(url, finalPath, { ...expected }, () => {});
  await until(() => h.jobs.length === 1);
  const completeDuringDownload = await h.service.isApkDownloaded(finalPath, expected);
  h.jobs[0].finish(); await pending;
  assert.equal(completeDuringDownload, false);
  assert.match(h.jobs[0].request.toFile, /\.part$/);
  assert.equal(h.files.has(h.jobs[0].request.toFile), false);
  assert.equal(h.moves.length, 1);
  assert.deepEqual(h.files.get(finalPath), APK);
  assert.equal(await h.service.isApkDownloaded(finalPath, expected), true);
});

for (const body of [APK.subarray(0, 1100), Buffer.alloc(APK.length, 32), Buffer.concat([APK.subarray(0, 100), Buffer.alloc(APK.length - 100, 1)])]) {
  test(`旧损坏缓存不会被当作完成：${body.length}-${body[100]}`, async () => {
    const h = setup({ [finalPath]: body });
    assert.equal(await h.service.isApkDownloaded(finalPath, expected), false);
    assert.equal(h.files.has(finalPath), false);
  });
}

for (const [name, body, status, written] of [
  ['后台截断仍返回200', APK.subarray(0, 1100), 200, 1100],
  ['下载计数与文件不同', APK, 200, 2047],
  ['镜像返回网页', Buffer.alloc(APK.length, 60), 200, APK.length],
  ['下载内容SHA256不符', Buffer.concat([APK.subarray(0, 100), Buffer.alloc(APK.length - 100, 1)]), 200, APK.length],
  ['未请求续传却返回206', APK, 206, APK.length],
  ['空HTTP响应', APK, 204, APK.length],
]) {
  test(`${name}不得发布安装包`, async () => {
    const h = setup();
    const pending = h.service.downloadApk(url, finalPath, { ...expected }, () => {});
    const failure = assert.rejects(pending, /下载|安装包|校验|HTTP/);
    await until(() => h.jobs.length === 1);
    h.jobs[0].finish(body, status, written); await failure;
    assert.equal(h.files.has(finalPath), false);
    assert.equal(h.files.has(h.jobs[0].request.toFile), false);
    assert.equal(h.moves.length, 0);
  });
}

for (const lateResult of ['success', 'failure']) {
  test(`取消立即重试，旧任务迟到${lateResult}不能修改或删除新安装包`, async () => {
    const h = setup(), controller = new AbortController();
    const events = [];
    const old = h.service.downloadApk(url, finalPath, { ...expected }, p => events.push(p), controller.signal);
    const oldFailure = assert.rejects(old, { name: 'AbortError' });
    await until(() => h.jobs.length === 1);
    controller.abort();
    const next = h.service.downloadApk(url, finalPath, { ...expected }, () => {});
    await until(() => h.jobs.length === 2);
    h.jobs[1].finish(); await next;
    h.jobs[0].request.progress({ bytesWritten: 1100, contentLength: APK.length });
    if (lateResult === 'success') h.jobs[0].finish(APK.subarray(0, 1100));
    else h.jobs[0].gate.reject(new Error('Download has been aborted'));
    await oldFailure;
    await until(() => !h.files.has(h.jobs[0].request.toFile));
    assert.notEqual(h.jobs[0].request.toFile, h.jobs[1].request.toFile);
    assert.deepEqual(h.files.get(finalPath), APK);
    assert.deepEqual(h.stopped, [1]);
    assert.deepEqual(events, []);
    assert.equal(h.moves.length, 1);
  });
}

test('创建目录期间取消不得启动原生下载', async () => {
  const h = setup(), mkdir = deferred(), controller = new AbortController();
  h.rnfs.mkdir = () => mkdir.promise;
  const pending = h.service.downloadApk(url, finalPath, { ...expected }, () => {}, controller.signal);
  const failure = assert.rejects(pending, { name: 'AbortError' });
  controller.abort(); mkdir.resolve();
  // 旧实现会错误开始下载，让用例得到明确失败而非挂起。
  await new Promise(setImmediate);
  if (h.jobs.length) h.jobs[0].finish();
  await failure;
  assert.equal(h.jobs.length, 0);
});

test('校验过程中取消，已完成临时包也不得提交', async () => {
  const h = setup(), hash = deferred(), controller = new AbortController();
  let hashing = false;
  h.rnfs.hash = () => { hashing = true; return hash.promise; };
  const pending = h.service.downloadApk(url, finalPath, { ...expected }, () => {}, controller.signal);
  const failure = assert.rejects(pending, { name: 'AbortError' });
  await until(() => h.jobs.length === 1);
  h.jobs[0].finish();
  // 旧实现没有校验，已自然完成，因此以到达完成或校验为界，不等待不存在的步骤。
  await new Promise(setImmediate);
  controller.abort(); hash.resolve(expected.sha256); await failure;
  assert.equal(hashing, true);
  assert.equal(h.moves.length, 0);
  assert.equal(h.files.has(finalPath), false);
  assert.equal(h.files.has(h.jobs[0].request.toFile), false);
});

test('提交前最后一次文件检查期间取消仍不能发布', async () => {
  const h = setup(), sniff = deferred(), controller = new AbortController();
  const read = h.rnfs.read;
  let checkingCommit = false;
  h.rnfs.read = (...args) => {
    if (args[3] !== 'utf8') return read(...args);
    checkingCommit = true; return sniff.promise;
  };
  const pending = h.service.downloadApk(url, finalPath, expected, () => {}, controller.signal);
  const failure = assert.rejects(pending, { name: 'AbortError' });
  await until(() => h.jobs.length === 1); h.jobs[0].finish();
  await until(() => checkingCommit);
  controller.abort(); sniff.resolve('PK'); await failure;
  assert.equal(h.moves.length, 0);
  assert.equal(h.files.has(h.jobs[0].request.toFile), false);
});

test('安装包没有发布摘要时仍校验完整大小和APK容器头', async () => {
  const h = setup();
  const pending = h.service.downloadApk(url, finalPath, { size: APK.length }, () => {});
  await until(() => h.jobs.length === 1); h.jobs[0].finish(); await pending;
  assert.equal(await h.service.isApkDownloaded(finalPath, { size: APK.length }), true);
  assert.ok(h.jobs[0].request.connectionTimeout > 0 && h.jobs[0].request.readTimeout > 0);
});

test('缓存读取权限错误必须暴露，不能静默解释成未下载', async () => {
  const h = setup(); h.rnfs.exists = async () => { throw new Error('permission denied'); };
  await assert.rejects(h.service.isApkDownloaded(finalPath, expected), /permission denied/);
});

test('缺失发布大小时拒绝开始下载，文件名必须留在updates目录', async () => {
  const h = setup();
  const failure = assert.rejects(h.service.downloadApk(url, finalPath, { size: 0 }, () => {}), /大小/);
  await new Promise(setImmediate);
  if (h.jobs.length) h.jobs[0].finish();
  await failure;
  assert.equal(h.jobs.length, 0);
  assert.throws(() => h.service.getApkDownloadPath('../outside.apk'), /文件名/);
});
