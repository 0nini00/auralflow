const assert = require('node:assert/strict');
const test = require('node:test');
const { createImmersiveScreen } = require('./helpers/immersiveScreen.cjs');

for (const source of ['wy', 'tx', 'local']) {
  test(`竖屏心形按钮为 ${source} 歌曲打开歌单选择，不直接改变喜欢状态`, async t => {
    const song = { id: 'a', source, name: '歌曲 A', singer: '歌手' };
    let toggles = 0;
    const h = await createImmersiveScreen(t, {
      controller: { currentSong: song, handleLike: () => toggles++ },
    });
    assert.equal(h.root.root.findAllByType('AddToLocalPlaylistModal').length, 0);
    await h.invoke('ImmersiveTransport', 'onAddToPlaylist');
    assert.equal(h.props('AddToLocalPlaylistModal').visible, true);
    assert.equal(h.props('AddToLocalPlaylistModal').song, song);
    assert.equal(toggles, 0);
    assert.equal(h.background().active, false);
    await h.invoke('AddToLocalPlaylistModal', 'onClose');
    assert.equal(h.root.root.findAllByType('AddToLocalPlaylistModal').length, 0);
    assert.equal(h.background().active, true);
  });
}

test('已喜欢的歌曲也打开歌单选择，自动切歌不改变本次添加目标', async t => {
  let toggles = 0;
  const h = await createImmersiveScreen(t, { controller: { isLiked: true, handleLike: () => toggles++ } });
  await h.invoke('ImmersiveTransport', 'onAddToPlaylist');
  const selected = h.props('AddToLocalPlaylistModal').song;
  const nextSong = { id: 'b', source: 'wy', name: '歌曲 B', singer: '歌手' };
  await h.change({ currentSong: nextSong });
  assert.equal(h.props('AddToLocalPlaylistModal').song, selected);
  assert.equal(toggles, 0);
  await h.invoke('AddToLocalPlaylistModal', 'onClose');
  await h.invoke('ImmersiveTransport', 'onAddToPlaylist');
  assert.equal(h.props('AddToLocalPlaylistModal').song, nextSong);
});

test('播放器离开或隐藏后关闭歌单选择，返回不恢复旧弹窗', async t => {
  const h = await createImmersiveScreen(t);
  for (const change of [h.focus, h.setVisible]) {
    await h.invoke('ImmersiveTransport', 'onAddToPlaylist');
    await change(false);
    assert.equal(h.root.root.findAllByType('AddToLocalPlaylistModal').length, 0);
    await change(true);
    assert.equal(h.root.root.findAllByType('AddToLocalPlaylistModal').length, 0);
  }
});

test('横屏继续使用原有喜欢操作', async t => {
  let toggles = 0;
  const h = await createImmersiveScreen(t, {
    dimensions: { width: 844, height: 390 },
    controller: { handleLike: () => toggles++ },
  });
  assert.equal(h.props('ImmersiveTransport').onAddToPlaylist, undefined);
  await h.invoke('ImmersiveTransport', 'onToggleLike');
  assert.equal(toggles, 1);
  assert.equal(h.root.root.findAllByType('AddToLocalPlaylistModal').length, 0);
});
