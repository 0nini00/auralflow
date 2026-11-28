const assert = require('node:assert/strict');
const test = require('node:test');
const { createLoader, mobileRequire } = require('./helpers/loadTs.cjs');
const favoritesKey = 'auralflow.mobile.favorites.v1';
const localKey = 'auralflow.mobile.localMusic';
const songs = ['a', 'b', 'c'].map(id => ({ id, source: 'local', name: id, singer: 'test', albumName: '', isLocal: true, url: `file:///${id}.mp3` }));

function setup(fail = false) {
  const storage = new Map([[localKey, JSON.stringify(songs)], [favoritesKey, JSON.stringify(songs)]]);
  const writes = [];
  const load = createLoader({
    zustand: mobileRequire('zustand'),
    '@react-native-async-storage/async-storage': {
      getItem: async key => storage.get(key) ?? null,
      setItem: async (key, raw) => { if (fail) throw new Error('disk denied'); writes.push(key); storage.set(key, raw); },
    },
    '../services/localMusicService': {},
    '@/services/logger': { logger: { warn() {} } },
  });
  return { storage, writes, local: load('src/stores/localMusicStore.ts').useLocalMusicStore,
    favorites: load('src/stores/favoritesStore.ts').useFavoritesStore };
}

for (const kind of ['local', 'favorites']) {
  test(`${kind}批量移除使用一次存储事务，不触碰设备文件`, async () => {
    const h = setup();
    const store = h[kind];
    const method = kind === 'local' ? 'removeLocalSongs' : 'removeFavorites';
    assert.equal(typeof store.getState()[method], 'function');
    await store.getState()[method]([songs[0], songs[2], { ...songs[1], source: 'tx' }]);
    assert.deepEqual((store.getState().localSongs ?? store.getState().favorites).map(s => s.id), ['b']);
    assert.equal(h.writes.length, 1);
  });

  test(`${kind}批量移除存储失败保留原列表`, async () => {
    const h = setup(true);
    const store = h[kind];
    const method = kind === 'local' ? 'removeLocalSongs' : 'removeFavorites';
    assert.equal(typeof store.getState()[method], 'function');
    await assert.rejects(store.getState()[method]([songs[0], songs[2]]), /disk denied/);
    assert.deepEqual((store.getState().localSongs ?? store.getState().favorites).map(s => s.id), ['a', 'b', 'c']);
    assert.equal(h.writes.length, 0);
  });
}
