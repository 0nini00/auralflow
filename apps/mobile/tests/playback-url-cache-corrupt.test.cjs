const assert = require("node:assert/strict");
const test = require("node:test");
const { createLoader } = require("./helpers/loadTs.cjs");

const STORAGE_KEY = "auralflow:playback-url-cache:v2";
const song = { id: "a", source: "wy", name: "A", singer: "S", albumName: "", interval: 100 };

function setup(initial = {}, readErrorRef = { failed: false }) {
  const memory = new Map(Object.entries(initial));
  const writes = [];
  const load = createLoader({
    "@react-native-async-storage/async-storage": {
      getItem: async key => {
        if (readErrorRef.failed) throw new Error("storage read unavailable");
        return memory.get(key) ?? null;
      },
      setItem: async (key, value) => { writes.push(key); memory.set(key, value); },
      removeItem: async key => { memory.delete(key); },
    },
    "@/services/logger": { logger: { warn: () => {}, error: () => {}, info: () => {} } },
  });
  const cache = load("src/services/playbackUrlCache.ts");
  return { cache, memory, writes, readErrorRef };
}

test("读盘失败时留痕且本会话不写回：原缓存不被空数据全量覆盖", async () => {
  const original = JSON.stringify({ version: 2, playbackUrls: { "wy:a:320k": { url: "https://old.invalid/a", quality: "320k", cachedAt: 1, expiresAt: Number.MAX_SAFE_INTEGER } } });
  const h = setup({ [STORAGE_KEY]: original });
  h.readErrorRef.failed = true;
  // 读失败：返回空缓存（查不到命中是正确语义），但必须有留痕且拒绝写回
  const hit = await h.cache.getCachedPlaybackUrl(song, ["320k"]);
  assert.equal(hit, null);
  await h.cache.saveCachedPlaybackUrl(song, { url: "https://new.invalid/a", quality: "320k" });
  assert.deepEqual(h.writes, [], "读盘失败期间不得写盘覆盖原缓存");
  assert.equal(h.memory.get(STORAGE_KEY), original, "磁盘上的原缓存原样保留");
});

test("重新加载成功后写路径恢复（会话内失败状态只维持到下次成功读盘）", async () => {
  const h = setup({ [STORAGE_KEY]: "{broken" });
  const hit = await h.cache.getCachedPlaybackUrl(song, ["320k"]);
  assert.equal(hit, null);
  // 存储恢复（坏值被换掉）+ 内存重置（与冷启动同路径）：下次读盘成功后写回必须恢复
  h.readErrorRef.failed = false;
  h.memory.delete(STORAGE_KEY);
  h.cache.resetPlaybackUrlCacheMemory();
  await h.cache.saveCachedPlaybackUrl(song, { url: "https://new.invalid/a", quality: "320k" });
  assert.ok(h.writes.includes(STORAGE_KEY), "成功读盘后写路径恢复");
});

test("读盘正常时写回照常工作（既有行为不变）", async () => {
  const h = setup();
  await h.cache.saveCachedPlaybackUrl(song, { url: "https://cdn.invalid/a", quality: "320k" });
  const hit = await h.cache.getCachedPlaybackUrl(song, ["320k"]);
  assert.equal(hit?.url, "https://cdn.invalid/a");
  assert.ok(h.writes.includes(STORAGE_KEY));
});
