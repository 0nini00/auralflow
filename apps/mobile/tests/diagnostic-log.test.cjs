const test = require('node:test');
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const { createLoader, mobileRequire } = require('./helpers/loadTs.cjs');
// 使用 RNFS 同款严格 UTF-8 解码，不能用 Node 的宽松 Buffer.toString 掩盖截断错误。
const rnfsRequire = createRequire(mobileRequire.resolve('react-native-fs/package.json'));
const utf8 = rnfsRequire('utf8');

function fixture(content) {
  const bytes = Buffer.from(content);
  const reads = [];
  const fs = {
    DocumentDirectoryPath: '/data/user/0/test/files',
    exists: async () => true,
    readDir: async () => [{ name: 'app-2026-11-28.log', path: '/data/user/0/test/files/logs/app-2026-11-28.log',
      size: bytes.length, isFile: () => true }],
    read: async (_path, length, start, encoding) => {
      reads.push({ length, start, encoding });
      const slice = bytes.subarray(start, start + length);
      if (encoding === 'base64') return slice.toString('base64');
      if (encoding === 'ascii') return slice.toString('latin1');
      return utf8.decode(slice.toString('latin1'));
    },
  };
  const load = createLoader({ 'react-native-fs': fs });
  return { logger: load('src/services/logger.ts'), reads };
}

test('读取中文日志尾部先截完整行，再严格解码UTF-8', async () => {
  let text = '中'.repeat(23000) + '\n2026-11-28T08:00:00Z [ERROR] 中文错误\n';
  while ((Buffer.byteLength(text) - 64 * 1024) % 3 === 0) text += 'x';
  const h = fixture(text);
  const result = await h.logger.readRecentLog();
  assert.match(result, /中文错误/);
  assert.ok(h.reads.every(read => read.length <= 64 * 1024));
  assert.ok(!result.includes('\ufffd'));
});

test('短日志完整保留中文，真正损坏的完整行显式失败', async () => {
  const h = fixture('2026-11-28T08:00:00Z [INFO] 音乐已加载\n');
  assert.match(await h.logger.readRecentLog(), /音乐已加载/);
  const fs = { DocumentDirectoryPath: '/tmp', exists: async () => true,
    readDir: async () => [{ name: 'app-2026-11-28.log', path: '/tmp/log', size: 2, isFile: () => true }],
    read: async (_path, _length, _start, encoding) => encoding === 'ascii' ? '\xc3\x28' : utf8.decode('\xc3\x28') };
  await assert.rejects(createLoader({ 'react-native-fs': fs })('src/services/logger.ts').readRecentLog());
});
