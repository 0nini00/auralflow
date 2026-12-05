const assert = require("node:assert/strict");
const test = require("node:test");
const { createLoader, mobileRequire } = require("./helpers/loadTs.cjs");

const HISTORY_KEY = "auralflow.mobile.playHistory";
const HISTORY_TS_KEY = "auralflow.mobile.playHistoryTimestamps";

function storage(initial = {}) {
  const memory = new Map(Object.entries(initial));
  const writes = [];
  return {
    memory, writes,
    storage: {
      getItem: async key => memory.get(key) ?? null,
      setItem: async (key, value) => { writes.push(key); memory.set(key, value); },
      removeItem: async key => { memory.delete(key); },
      multiGet: async keys => keys.map(key => [key, memory.get(key) ?? null]),
      multiSet: async pairs => { for (const [key, value] of pairs) memory.set(key, value); },
      multiRemove: async keys => { for (const key of keys) memory.delete(key); },
    },
  };
}

function recordingLogger() {
  const logs = [];
  const logger = Object.fromEntries(["debug", "info", "warn", "error"].map(level => [level, (...args) => logs.push([level, ...args])]));
  return { logs, logger };
}

const song = id => ({ id, source: "wy", name: `song-${id}`, singer: "fixture", albumName: "", interval: 200 });
const entryOf = (id, playedAt) => ({ key: `wy:${id}`, song: song(id), playedAt });

function setup(initial) {
  const s = storage(initial);
  const log = recordingLogger();
  const load = createLoader({
    zustand: mobileRequire("zustand"),
    "@react-native-async-storage/async-storage": s.storage,
    "@/services/logger": { logger: log.logger },
  });
  return { ...s, ...log, store: load("src/stores/historyStore.ts").useHistoryStore };
}

test("并发 addToHistory 与 mergeHistory 串行执行，合并结果不丢任何一方", async () => {
  const h = setup({
    [HISTORY_KEY]: JSON.stringify([entryOf("base", Date.now() - 60_000)]),
  });
  await h.store.getState().loadHistory();

  // 同一基线上并发发起：云端合并（整体覆盖语义）与本地新增。
  const merge = h.store.getState().mergeHistory([
    { key: "wy:cloud", song: song("cloud"), playedAt: Date.now() - 30_000 },
  ]);
  const add = h.store.getState().addToHistory(song("local"));
  await Promise.all([merge, add]);

  const keys = h.store.getState().entries.map(entry => entry.key);
  assert.ok(keys.includes("wy:local"), "本地新增必须保留");
  assert.ok(keys.includes("wy:cloud"), "云端合并条目不能被并发的本地写入覆盖");
  assert.ok(keys.includes("wy:base"), "原有条目不能丢");
});

test("并发两次 addToHistory 各自生效，后写者不整体覆盖先写者", async () => {
  const h = setup();
  await h.store.getState().loadHistory();
  await Promise.all([
    h.store.getState().addToHistory(song("first")),
    h.store.getState().addToHistory(song("second")),
  ]);
  const keys = h.store.getState().entries.map(entry => entry.key).sort();
  assert.deepEqual(keys, ["wy:first", "wy:second"]);
  // 落盘与内存一致（两条都在盘上）
  const persisted = JSON.parse(h.memory.get(HISTORY_KEY)).map(entry => entry.key).sort();
  assert.deepEqual(persisted, keys);
});

test("写盘失败的 addToHistory 只记日志不抛，mergeHistory 仍上抛", async () => {
  const h = setup();
  await h.store.getState().loadHistory();
  h.memory.set("readonly", true);
  // 让 multiSet 失败
  const originalMultiSet = h.storage.multiSet;
  h.storage.multiSet = async () => { throw new Error("disk unavailable"); };

  await h.store.getState().addToHistory(song("a"));
  assert.ok(h.logs.some(([level, message]) => level === "warn" && message === "[历史] 写入播放记录失败"), "写失败必须留痕");

  await assert.rejects(
    h.store.getState().mergeHistory([{ key: "wy:z", song: song("z"), playedAt: Date.now() }]),
    /disk unavailable/,
  );
  h.storage.multiSet = originalMultiSet;
});
