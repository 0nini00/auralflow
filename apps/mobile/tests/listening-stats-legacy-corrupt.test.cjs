const assert = require('node:assert/strict');
const test = require('node:test');
const { createLoader, mobileRequire } = require('./helpers/loadTs.cjs');

const LEGACY_KEY = 'af-listening-events-v1';
const song = { id: 'one', source: 'tx', name: 'Song', singer: 'Artist', albumName: '', interval: 300 };

function setup(initial = {}) {
  const memory = new Map(Object.entries(initial));
  const removed = [];
  const files = new Map();
  const load = createLoader({
    zustand: mobileRequire('zustand'),
    '@react-native-async-storage/async-storage': {
      getItem: async key => memory.get(key) ?? null,
      removeItem: async key => { memory.delete(key); removed.push(key); },
      setItem: async () => { throw new Error('统计不得写入业务AsyncStorage'); },
    },
    'react-native': { NativeModules: { ListeningStatsStore: {
      listMonths: async () => [...files.keys()],
      readMonth: async month => files.get(month) ?? null,
      writeMonth: async (month, value) => { files.set(month, value); },
    } } },
    '@/stores/historyStore': { useHistoryStore: { getState: () => ({ addToHistory: async () => {} }) } },
    '@/stores/playbackSettingsStore': { usePlaybackSettingsStore: { getState: () => ({ enableScrobble: false }) } },
    './wyScrobbleService': { scrobbleWySong: async () => {} },
    '@/services/logger': { logger: { warn() {}, error() {}, info() {} } },
  });
  const tracker = load('src/services/listenTrackerService.ts');
  const stats = load('src/stores/listeningStatsStore.ts').useListeningStatsStore;
  return { tracker, stats, memory, removed, files };
}

test('旧版遗留键是坏 JSON 时整次 load 不失败，新月份统计照常落盘', async () => {
  const h = setup({ [LEGACY_KEY]: '{broken legacy json' });
  h.tracker.startListeningSession(song, 0, 1, 0);
  h.tracker.onPlaybackProgress(1, true, 1, 5000);
  await h.tracker.flushListeningSession();
  assert.equal(h.stats.getState().loaded, true);
  assert.ok([...h.files.values()].length >= 1, '新月份必须写进月度文件');
  assert.equal(h.removed.filter(key => key === LEGACY_KEY).length, 0, '坏遗留键不得被删除覆盖');
});

test('旧版遗留键结构无效（能解析但事件坏）仍拒绝，不让坏数据冒充正常历史', async () => {
  const h = setup({ [LEGACY_KEY]: '[{"playedAt":123}]' });
  await assert.rejects(h.tracker.flushListeningSession(), /无效事件/);
  assert.equal([...h.files.values()].length, 0, '拒绝后不得写盘');
});

test('合法遗留数据迁移后删除遗留键（既有行为不变）', async () => {
  const h = setup({ [LEGACY_KEY]: JSON.stringify([{ sessionId: 'legacy', song, startedAt: 1, listenedMs: 1000 }]) });
  await h.stats.getState().flush();
  assert.equal(h.removed.filter(key => key === LEGACY_KEY).length, 1);
  assert.ok([...h.files.values()].flatMap(v => JSON.parse(v)).some(event => event.sessionId === 'legacy'));
});
