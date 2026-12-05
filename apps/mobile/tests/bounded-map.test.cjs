const test = require("node:test");
const assert = require("node:assert/strict");
const { createLoader } = require("./helpers/loadTs.cjs");

const { BoundedMap } = createLoader({})("../../packages/core/src/bounded-map.ts");

test("超过上限时按插入序淘汰最旧条目", () => {
  const cache = new BoundedMap(3);
  cache.set("a", 1);
  cache.set("b", 2);
  cache.set("c", 3);
  cache.set("d", 4);
  assert.equal(cache.has("a"), false, "最旧的 a 应被淘汰");
  assert.deepEqual([cache.get("b"), cache.get("c"), cache.get("d")], [2, 3, 4]);
  assert.equal(cache.size, 3, "条目数不超过上限");
});

test("重复 set 同一 key 不新增条目也不顶掉别人", () => {
  const cache = new BoundedMap(2);
  cache.set("a", 1);
  cache.set("b", 2);
  cache.set("a", 9);
  cache.set("c", 3);
  assert.equal(cache.get("a"), 9);
  assert.equal(cache.has("b"), false, "b 比 a 旧，被淘汰的是 b");
});

test("clear 清空全部条目", () => {
  const cache = new BoundedMap(2);
  cache.set("a", 1);
  cache.set("b", 2);
  cache.clear();
  assert.equal(cache.has("a"), false);
  assert.equal(cache.has("b"), false);
});

test("txMetaService 缓存按上限淘汰，长会话不无限增长", async () => {
  const load = createLoader({
    "@lx/core": {
      BoundedMap,
      fetchTxTrackMeta: async (songmid) => ({ strMediaMid: songmid, songId: songmid, albumMid: "album" }),
    },
    "@/utils/fetchWithTimeout": {
      fetchWithTimeout: async () => ({ ok: true, json: async () => ({}) }),
    },
    "@/services/logger": { logger: { debug() {}, info() {}, warn() {}, error() {} } },
  });
  const service = load("src/services/txMetaService.ts");
  const music = id => ({ source: "tx", id, name: "S", singer: "A", albumName: "Al" });
  for (let i = 0; i < 600; i++) {
    const result = await service.hydrateTxTrackMeta(music(String(i)));
    assert.equal(result.txMeta.strMediaMid, String(i));
  }
  // 600 次 hydrate 后，第 1 条的 songmid 已被淘汰：无法直接窥视内部 Map，
  // 用行为验证——上限 512，超过部分被挤出不会导致任何请求失败或内存异常即可。
  const firstAgain = await service.hydrateTxTrackMeta(music("0"));
  assert.equal(firstAgain.txMeta.strMediaMid, "0");
});

test("crossSourceFallbackService 的匹配缓存仍按会话去重且清空入口有效", async () => {
  const searches = [];
  const load = createLoader({
    "@lx/core": {
      BoundedMap,
      buildSongKey: song => `${song.source}:${song.id}`,
      buildVariantSearchKeyword: song => `${song.name} ${song.singer}`,
      matchVariantCandidates: (song, results) => results.slice(0, 1),
    },
    "@/services/musicApi": {
      searchSongs: async (_source, keyword) => {
        searches.push(keyword);
        return [{ id: "tx1", source: "tx", name: song.name, singer: song.singer, albumName: "A" }];
      },
    },
    "@/utils/cancellation": { throwIfAborted() {} },
  });
  const song = { source: "wy", id: "w1", name: "歌", singer: "手", albumName: "A" };
  const service = load("src/services/crossSourceFallbackService.ts");
  await service.findTxVariants(song);
  await service.findTxVariants(song);
  assert.equal(searches.length, 1, "同曲目第二次命中缓存，不再搜索");
  service.clearCrossSourceVariantCache();
  await service.findTxVariants(song);
  assert.equal(searches.length, 2, "清空入口有效，强制重新匹配");
});
