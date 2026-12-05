// 批量"下一首"顺序：勾选 A、B、C 后队列应为当前曲 -> A -> B -> C。
// queueSongToPlayNext 每次插在当前曲之后，批量入口必须倒序调用。
const test = require('node:test');
const assert = require('node:assert/strict');
const { createLoader } = require('./helpers/loadTs.cjs');

test('queueSongsToPlayNext 按勾选顺序插入（倒序调用逐首插入）', () => {
  const inserted = [];
  const loader = createLoader({
    '@/services/playerService': {
      queueSongToPlayNext: song => inserted.push(song.id),
    },
  });
  const { queueSongsToPlayNext } = loader('src/components/batchPlayNext.ts');
  const songs = [{ source: 'wy', id: 'A' }, { source: 'wy', id: 'B' }, { source: 'wy', id: 'C' }];
  queueSongsToPlayNext(songs);
  // 底层调用顺序是 C、B、A：每首插在当前曲之后，先插 C 再插 B、A，
  // 最终队列顺序才是 当前曲 -> A -> B -> C。断言倒序调用这一行为。
  assert.deepEqual(inserted, ['C', 'B', 'A']);
});

test('空列表不调用底层插入', () => {
  const inserted = [];
  const loader = createLoader({
    '@/services/playerService': {
      queueSongToPlayNext: song => inserted.push(song.id),
    },
  });
  const { queueSongsToPlayNext } = loader('src/components/batchPlayNext.ts');
  queueSongsToPlayNext([]);
  assert.deepEqual(inserted, []);
});

test('两个歌单详情页共用同一批量入口，避免双份真相', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const mobileRoot = path.resolve(__dirname, '..');
  for (const screen of ['PlaylistDetailScreen', 'LocalPlaylistDetailScreen']) {
    const source = fs.readFileSync(path.join(mobileRoot, `src/screens/${screen}.tsx`), 'utf8');
    assert.match(source, /queueSongsToPlayNext\(/, `${screen} 必须使用共享批量入口`);
    assert.doesNotMatch(source, /\.reverse\(\)/, `${screen} 不得自带倒序实现`);
    assert.doesNotMatch(source, /forEach\(\(song\) => queueSongToPlayNext/, `${screen} 不得逐首直插`);
  }
});
