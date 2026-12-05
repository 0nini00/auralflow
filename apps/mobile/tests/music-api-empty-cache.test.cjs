const test = require("node:test");
const assert = require("node:assert/strict");
const { createLoader, deferred } = require("./helpers/loadTs.cjs");

// 锁「空结果不当真没有缓存」的豁免同时覆盖直连与网关兜底两条链路（首页 page=1）。
function setup({ gatewaySongs = [] } = {}) {
  const calls = [];
  const cache = new Map();
  const gate = deferred();
  let releaseDirect = false;
  const load = createLoader({
    "@lx/core": {
      createBuiltinMusicApiClient: () => ({
        searchSongs: async (...args) => {
          calls.push(["gateway", ...args]);
          if (gatewaySongs.length === 0 && !releaseDirect) await gate.promise;
          return gatewaySongs;
        },
      }),
      normalizeSearchKeyword: s => s.trim(),
    },
    "./searchResultCache": {
      getCachedResult: (_s, q, n) => cache.get(`${q}:${n}`),
      setCachedResult: (_s, q, r, n) => cache.set(`${q}:${n}`, r),
    },
    "./songMetadataMerge": { mergeDuplicateSongs: songs => songs },
    "./txPlaylistService": {
      searchTxSongs: async (...args) => { calls.push(["tx-direct", ...args]); return []; },
      searchTxPlaylists: async () => [],
    },
    "./wySearchService": {
      searchWySongsViaCloudSearch: async (...args) => {
        calls.push(["wy-direct", ...args]);
        if (!releaseDirect) await gate.promise;
        return [];
      },
    },
    "./wyMusicMapper": {}, "./wyDirectProvider": {},
    "@/utils/fetchWithTimeout": { fetchWithTimeout: async () => { throw new Error("no http"); } },
  });
  return {
    api: load("src/services/musicApi.ts"),
    calls,
    cache,
    release: () => { releaseDirect = true; gate.resolve(); },
  };
}

test("直连与网关都返回空结果时首页不写缓存", async () => {
  const h = setup();
  const first = h.api.searchSongs("wy", "song", 1);
  h.release();
  assert.deepEqual(await first, []);
  assert.equal(h.cache.size, 0, "首页空结果可能是风控软拒，不能缓存");
});

test("首页空结果后重试会再次请求两个来源", async () => {
  const h = setup();
  const first = h.api.searchSongs("wy", "song", 1);
  h.release();
  await first;
  await h.api.searchSongs("wy", "song", 1);
  assert.equal(h.calls.filter(call => call[0] === "wy-direct").length, 2, "未缓存则第二次仍走直连");
});

test("网关返回结果时正常写入缓存", async () => {
  const h = setup({ gatewaySongs: [{ id: "g1", source: "wy", name: "G", singer: "S", albumName: "A" }] });
  const first = h.api.searchSongs("wy", "song", 1);
  h.release();
  const songs = await first;
  assert.equal(songs[0].id, "g1");
  assert.equal(h.cache.size, 1);
});

test("非首页空结果按真实末页缓存", async () => {
  const h = setup();
  const page2 = h.api.searchSongs("wy", "song", 2);
  h.release();
  assert.deepEqual(await page2, []);
  assert.equal(h.cache.size, 1, "第二页的空是真实末页，缓存避免重复请求");
});
