const test = require("node:test");
const assert = require("node:assert/strict");
const { createLoader } = require("./helpers/loadTs.cjs");

// compareVersions 未导出：经 checkForUpdates 的 hasUpdate 行为验证。
// prerelease tag（rc/beta/alpha）不得被 parseInt 归零而与正式版判等；
// 纯数字 tag 的既有行为保持不变。
function loadWithRelease(tag) {
  const packageJson = JSON.parse(require("node:fs").readFileSync(require("node:path").resolve(__dirname, "../package.json"), "utf8"));
  const load = createLoader({
    "@/utils/fetchWithTimeout": {
      fetchWithTimeout: async () => Response.json({
        tag_name: tag,
        html_url: "https://github.com/x/r/1",
        name: tag,
        body: "notes",
        assets: [],
      }),
    },
    "./mobileVersion": { CURRENT_VERSION: packageJson.version },
  });
  return load("src/services/updateService.ts");
}

async function hasUpdate(tag) {
  return (await loadWithRelease(tag).checkForUpdates()).hasUpdate;
}

test("正式版高于当前版本时提示更新（纯数字 tag 行为不变）", async () => {
  assert.equal(await hasUpdate("v999.0.0"), true);
});

test("当前版本高于远端正式版时不提示更新", async () => {
  assert.equal(await hasUpdate("v0.0.1"), false);
});

test("预发布远端不高于当前正式版（v1.1.0-rc1 < v1.1.0 不报更新）", async () => {
  // 旧实现 parseInt('1-rc1')→1 与 1.1.0 判等 → hasUpdate=false 靠巧合；
  // 新实现显式把 prerelease 排在同版本正式版之前。当前版本 1.1.0：
  // v1.1.0-rc1 不报更新是正确行为。
  assert.equal(await hasUpdate("v1.1.0-rc1"), false);
});

test("预发布远端高于当前版本时正常报更新（数字部分更大）", async () => {
  assert.equal(await hasUpdate("v999.0.0-rc1"), true);
});

test("跨主版本数字比较不受 prerelease 影响", async () => {
  assert.equal(await hasUpdate("v2.0.0-beta"), true);
  assert.equal(await hasUpdate("v1.0.0-alpha"), false);
});
