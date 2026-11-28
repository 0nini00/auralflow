const test = require('node:test');
const assert = require('node:assert/strict');
const { createLoader } = require('./helpers/loadTs.cjs');
const song = { id: 'a', source: 'wy', name: 'A', singer: 'S', albumName: '', interval: 180 };
function setup() {
  let finish;
  let state = { queue: [song], currentSong: song, currentIndex: 0, position: 42, isPlaying: true };
  let saves = 0;
  const store = { getState: () => state, setState: patch => { state = { ...state, ...patch }; } };
  state.clearQueue = () => {
    store.setState({ queue: [], currentSong: null, currentUrl: null, loading: false, isPlaying: false });
    return new Promise(resolve => { finish = resolve; });
  };
  const load = createLoader({ '@/stores/playerStore': { usePlayerStore: store },
    './playbackSnapshot': { savePlaybackSnapshot: async () => { saves++; } },
    '@/services/playbackSnapshot': { savePlaybackSnapshot: async () => { saves++; } } });
  return { api: load('src/services/playbackHandoff.ts'), store, finish: () => finish(), saves: () => saves };
}
test('接续清理原生旧曲后恢复暂停队列与进度', async () => {
  const h = setup();
  const pending = h.api.restorePlaybackHandoff(h.api.capturePlaybackHandoff());
  h.finish(); await pending;
  assert.equal(h.store.getState().position, 42);
  assert.equal(h.store.getState().isPlaying, false);
  assert.equal(h.store.getState().currentUrl, null);
  assert.equal(h.saves(), 1);
});
test('等待原生清理期间用户切歌，拒绝覆盖新队列', async () => {
  const h = setup();
  const pending = h.api.restorePlaybackHandoff(h.api.capturePlaybackHandoff());
  h.store.setState({ queue: [{ ...song, id: 'new' }], currentSong: { ...song, id: 'new' } });
  h.finish(); await assert.rejects(pending, /队列已变化/);
  assert.equal(h.store.getState().queue[0].id, 'new');
  assert.equal(h.saves(), 0);
});
test('自动换源后上传实际发声歌曲，原队列保持不变', () => {
  const h = setup();
  h.store.setState({ currentSong: { ...song, id: 'qqmid', source: 'tx', txMeta: { strMediaMid: 'media' } } });
  assert.equal(h.api.capturePlaybackHandoff().queue[0].source, 'tx');
  assert.equal(h.store.getState().queue[0].source, 'wy');
});
