const test = require("node:test");
const assert = require("node:assert/strict");
const { createLoader } = require("./helpers/loadTs.cjs");

const playlist = { id: "p", name: "P", author: "A", source: "wy", trackCount: 1 };
const publicPlaylist = { id: "pub", name: "热门", author: "官方", source: "wy", trackCount: 2 };

function setup({ mixError = false, mixEmpty = false, dailyError = false, dailyEmpty = false } = {}) {
  const load = createLoader({
    "./wyPlaylistService": {
      fetchWyPersonalizedPlaylistMix: async () => {
        if (mixError) throw new Error("mix failed");
        return mixEmpty ? [] : [playlist];
      },
      fetchDailyRecommendedSongs: async () => ({ songs: [], hasMore: false }),
    },
    "./wyHomeFeedService": {
      getPersonalizedRecommendedPlaylists: async () => {
        if (dailyError) throw new Error("daily failed");
        return dailyEmpty ? [] : [playlist];
      },
      getPublicRecommendedPlaylists: async () => [publicPlaylist],
      getNewSongs: async () => [],
      getNewAlbums: async () => [],
    },
  });
  return { service: load("src/services/homeFeedService.ts") };
}

const loggedIn = { scopeKey: "wy:u1", isLoggedIn: true };

test("个性化推荐正常时分区就绪且不带降级标记", async () => {
  const h = setup();
  const section = await h.service.fetchHomeFeedSection("recommendedPlaylists", loggedIn);
  assert.equal(section.status, "ready");
  assert.equal(section.items[0].id, "p");
  assert.equal(section.degraded, undefined);
  assert.equal(section.fallbackReason, undefined);
});

test("个性化来源全失败时回退公开热门并带显式降级标记", async () => {
  const h = setup({ mixError: true, dailyError: true });
  const section = await h.service.fetchHomeFeedSection("recommendedPlaylists", loggedIn);
  // 回退不是抛错：分区仍就绪且内容是公开列表，但降级可被 store/UI 感知
  assert.equal(section.status, "ready");
  assert.equal(section.items[0].id, "pub");
  assert.equal(section.degraded, true);
  assert.match(section.fallbackReason, /降级/);
});

test("个性化来源返回空列表同样触发显式降级", async () => {
  const h = setup({ mixEmpty: true, dailyEmpty: true });
  const section = await h.service.fetchHomeFeedSection("recommendedPlaylists", loggedIn);
  assert.equal(section.degraded, true);
  assert.equal(section.items[0].id, "pub");
});

test("未登录直接使用公开列表，不算降级", async () => {
  const h = setup();
  const section = await h.service.fetchHomeFeedSection(
    "recommendedPlaylists",
    { scopeKey: "anonymous", isLoggedIn: false },
  );
  assert.equal(section.status, "ready");
  assert.equal(section.items[0].id, "pub");
  assert.equal(section.degraded, undefined);
});
