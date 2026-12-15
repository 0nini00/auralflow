const assert = require("node:assert/strict");
const test = require("node:test");
const { createLoader, deferred, mobileRequire } = require("./helpers/loadTs.cjs");
const KEY = "auralflow.mobile.customSources";
// store 按脚本头部注释解析名称（@lx/core 的真实实现），夹具脚本必须带合法头部。
const script = name => `/*\n * @name ${name}\n * @description fixture\n */`;
const source = id => ({ id, name: id, description: "fixture", script: script(id), enabled: true, allowShowUpdateAlert: true, testStatus: "idle", createdAt: 1, updatedAt: 1 });

function fixture(options = {}) {
  const memory = new Map([[KEY, JSON.stringify({ sources: options.sources ?? [source("old")], customSourceAutoCheck: true })]]);
  const writes = [];
  const invalidated = [];
  const runtime = {
    invalidateRuntimeCache: id => invalidated.push(id),
    testCustomSourceDeep: async () => ({ ok: true, message: "ok", sources: {} }),
    checkCustomSourceUpdate: async () => ({ sources: {} }),
  };
  const load = createLoader({
    zustand: mobileRequire("zustand"), "react-native-fs": {},
    "@react-native-async-storage/async-storage": {
      getItem: async key => { if (options.read) await options.read(); return memory.get(key) ?? null; },
      setItem: async (key, value) => { if (options.write) await options.write(); writes.push(value); memory.set(key, value); },
      removeItem: async key => memory.delete(key),
    },
    "@/services/customSourceRuntime": runtime,
    "@/services/crossSourceFallbackService": { clearCrossSourceVariantCache() {} },
    "@/services/logger": { logger: { error() {} } },
  });
  return { store: load("src/stores/customSourceStore.ts").useCustomSourceStore, memory, writes, invalidated, runtime };
}

test("音源读取失败不能发布空的就绪状态或允许后续写入", async () => {
  const h = fixture({ read: async () => { throw new Error("read unavailable"); } });
  await assert.rejects(h.store.getState().loadFromStorage(), /read unavailable/);
  assert.equal(h.store.getState().loaded, false);
  await assert.rejects(h.store.getState().importScript(script("new")), /read unavailable/);
  assert.equal(h.writes.length, 0);
});

for (const operation of ["import", "replace", "toggle", "remove", "setting"]) {
  test(`音源 ${operation} 写入失败拒绝且保留旧内存与磁盘`, async () => {
    const h = fixture({ write: async () => { throw new Error("write unavailable"); } });
    await h.store.getState().loadFromStorage();
    const before = structuredClone(h.store.getState().sources);
    const actions = {
      import: () => h.store.getState().importScript(script("new")),
      replace: () => h.store.getState().replaceAll([source("new")]),
      toggle: () => h.store.getState().toggleSource("old", false),
      remove: () => h.store.getState().removeSource("old"),
      setting: () => h.store.getState().setCustomSourceAutoCheck(false),
    };
    await assert.rejects(async () => actions[operation](), /write unavailable/);
    assert.deepEqual(h.store.getState().sources, before);
    assert.equal(h.store.getState().customSourceAutoCheck, true);
    assert.equal(h.invalidated.length, 0);
  });
}

test("音源导入等待初始化，并发变更基于上次成功提交", async () => {
  const h = fixture();
  await Promise.all([h.store.getState().importScript(script("A")), h.store.getState().importScript(script("B")), h.store.getState().toggleSource("old", false)]);
  assert.deepEqual(h.store.getState().sources.map(item => item.name), ["old", "A", "B"]);
  assert.equal(h.store.getState().sources[0].enabled, false);
  assert.deepEqual(JSON.parse(h.memory.get(KEY)).sources.map(item => item.script), ["old", "A", "B"].map(script));
});

test("音源检测结果和普通编辑在同一持久化边界提交", async () => {
  const h = fixture();
  await h.store.getState().loadFromStorage();
  const pending = deferred();
  h.runtime.testCustomSourceDeep = () => pending.promise;
  const testing = h.store.getState().testSource("old");
  await h.store.getState().toggleSource("old", false);
  pending.resolve({ ok: true, message: "ok", sources: {} });
  await testing;
  assert.equal(h.store.getState().sources[0].enabled, false);
  assert.equal(JSON.parse(h.memory.get(KEY)).sources[0].enabled, false);
});

test("脚本上报无法连接时不提示新版本，手动检查与取链结果各自保留", async () => {
  const h = fixture();
  const state = h.store.getState;
  const alert = { log: "无法连接到服务器，请手动查看更新", updateUrl: "https://example.com/manual" };
  await state().applyRuntimeUpdateAlert("old", alert);
  assert.equal(JSON.parse(h.memory.get(KEY)).sources[0].updateStatus, "failed");
  h.runtime.testCustomSourceDeep = async () => ({ ok: false, message: "取链失败", sources: {} });
  await state().testSource("old");
  assert.equal(state().sources[0].updateStatus, "failed");
  h.runtime.checkCustomSourceUpdate = async () => ({ sources: {}, updateAlert: alert });
  await state().checkSourceUpdate("old");
  assert.equal(state().sources[0].testMessage, "取链失败");
  assert.equal(state().sources[0].updateStatus, "failed");
  assert.equal(state().sources[0].updateUrl, alert.updateUrl);
  await state().applyRuntimeUpdateAlert("old", { log: "更新说明" });
  assert.equal(state().sources[0].updateStatus, "available");
});

test("批量更新检查跑完全部批次，失败在最后统一上报", async () => {
  // 3 个源、并发 2：首批判定失败后，第二批仍必须被检查
  const h = fixture({ sources: [source("a"), source("b"), source("c")], write: async () => { throw new Error("write unavailable"); } });
  const checks = [];
  h.runtime.checkCustomSourceUpdate = async (item) => { checks.push(item.id); return { sources: {} }; };
  // 失败仍要拒绝调用方，不能变成静默成功
  await assert.rejects(h.store.getState().checkAllUpdates(), /write unavailable/);
  assert.deepEqual(checks, ["a", "b", "c"]);
});
