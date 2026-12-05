const assert = require("node:assert/strict");
const test = require("node:test");
const { createLoader, mobileRequire } = require("./helpers/loadTs.cjs");

const SETTINGS_KEY = "auralflow.mobile.playbackSettings";
const backupKey = `${SETTINGS_KEY}.corrupt-backup`;
const CORRUPT = "{not json";

function storage(initial = {}, options = {}) {
  const memory = new Map(Object.entries(initial));
  const writes = [];
  return {
    memory, writes,
    storage: {
      getItem: async key => {
        if (options.failRead?.(key)) throw new Error("storage read unavailable");
        return memory.get(key) ?? null;
      },
      setItem: async (key, value) => {
        if (options.failWrite?.(key)) throw new Error("storage write unavailable");
        writes.push(key);
        memory.set(key, value);
      },
      removeItem: async key => { memory.delete(key); },
    },
  };
}

function recordingLogger() {
  const logs = [];
  const logger = Object.fromEntries(["debug", "info", "warn", "error"].map(level => [level, (...args) => logs.push([level, ...args])]));
  return { logs, logger };
}

function setup(initial, options) {
  const s = storage(initial, options);
  const log = recordingLogger();
  const load = createLoader({
    zustand: mobileRequire("zustand"),
    "@react-native-async-storage/async-storage": s.storage,
    "@/services/logger": { logger: log.logger },
  });
  return { ...s, ...log, store: load("src/stores/playbackSettingsStore.ts").usePlaybackSettingsStore };
}

for (const [label, raw] of [["JSON 解析失败", CORRUPT], ["不是对象", "[1,2]"]]) {
  test(`播放设置损坏（${label}）先备份原值并留痕，再按默认值启动`, async () => {
    const h = setup({ [SETTINGS_KEY]: raw });
    await h.store.getState().loadFromStorage();
    assert.equal(h.memory.get(backupKey), raw, "原始值必须先备份");
    assert.equal(h.memory.get(SETTINGS_KEY), raw, "读盘阶段不得改写原键");
    assert.ok(h.logs.some(([level]) => level === "error" || level === "warn"), "必须留日志");
    const state = h.store.getState();
    assert.equal(state.loaded, true);
    // 之后用户改任意一项会覆盖原键，备份仍保留
    await h.store.getState().setEnableScrobble(false);
    assert.equal(JSON.parse(h.memory.get(SETTINGS_KEY)).enableScrobble, false);
    assert.equal(h.memory.get(backupKey), raw);
  });
}

test("播放设置：备份写不进去时不得静默落默认值，错误上抛", async () => {
  const h = setup({ [SETTINGS_KEY]: CORRUPT }, { failWrite: key => key === backupKey });
  await assert.rejects(h.store.getState().loadFromStorage(), /storage write unavailable/);
  assert.equal(h.store.getState().loaded, false, "未落默认值前 loaded 不置真");
  assert.equal(h.memory.get(SETTINGS_KEY), CORRUPT);
});

test("播放设置：键不存在或有效数据不写备份也不报错", async () => {
  const empty = setup();
  await empty.store.getState().loadFromStorage();
  assert.deepEqual(empty.writes.filter(key => key === backupKey), []);
  assert.deepEqual(empty.logs, []);
  assert.equal(empty.store.getState().loaded, true);

  const valid = setup({ [SETTINGS_KEY]: JSON.stringify({ v: 1, defaultQuality: "flac", enableScrobble: false }) });
  await valid.store.getState().loadFromStorage();
  assert.equal(valid.memory.get(backupKey), undefined);
  assert.deepEqual(valid.logs, []);
  assert.equal(valid.store.getState().defaultQuality, "flac");
  assert.equal(valid.store.getState().enableScrobble, false);
});
