import { beforeEach, describe, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({
  saved: null as Record<string, unknown> | null,
  pick: null as null | ((state: unknown) => Record<string, unknown>),
  flush: vi.fn(),
  deepTest: vi.fn(),
  checkUpdate: vi.fn(),
  clearRuntimes: vi.fn(),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("@tauri-apps/plugin-fs", () => ({ readTextFile: vi.fn() }));
vi.mock("../src/services/customSourceRuntime", () => ({
  testCustomSourceDeep: fixture.deepTest,
  checkCustomSourceUpdate: fixture.checkUpdate,
  invalidateRuntimeCache: vi.fn(),
  invalidateAllRuntimeCaches: fixture.clearRuntimes,
}));
vi.mock("../src/stores/libraryPersistence", async () => ({
  createLibraryStore: (await import('zustand')).create,
  attachLibraryPersistence: (store: { setState: (value: unknown) => void }, options: {
    pick: (state: unknown) => Record<string, unknown>;
    apply: (slice: unknown, set: (value: unknown) => void) => void;
  }) => {
    fixture.pick = options.pick;
    if (fixture.saved) options.apply(fixture.saved, store.setState);
    return { ready: Promise.resolve(), loadError: null, flush: fixture.flush };
  },
}));
const source = {
  id: "test-source", name: "测试源", description: "", script: "// test source",
  enabled: false, allowShowUpdateAlert: false, testStatus: "idle", updateStatus: "idle",
  createdAt: 1, updatedAt: 1,
};
async function load() {
  const module = await import("../src/stores/customSourceStore");
  await module.customSourcePersistence.ready;
  return module;
}
beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  fixture.saved = null;
  fixture.pick = null;
});
describe("更新检查与取链测试互不覆盖", () => {
  const alert = { log: "无法连接到服务器，请手动查看更新", updateUrl: "https://example.com/manual" };
  const sources = { wy: { type: "music", actions: ["musicUrl"], qualitys: ["128k"] } };
  it("重新注册平台后清除旧初始化错误，即使取链失败也不谎报版本已是最新", async () => {
    fixture.saved = { sources: [{ ...source, updateStatus: "failed", updateCheckedAt: 42,
      updateMessage: "自定义音源 测试源 (test-source) 初始化失败: Cannot read properties of undefined (reading 'fromCharCode')" }] };
    fixture.deepTest.mockResolvedValueOnce({ ok: false, message: "取链失败", sources });
    const { useCustomSourceStore } = await load();
    await useCustomSourceStore.getState().testSource(source.id);
    expect(useCustomSourceStore.getState().sources[0]).toMatchObject({
      sources, testStatus: "failed", testMessage: "取链失败", updateStatus: "idle", updateMessage: undefined,
      updateCheckedAt: undefined,
    });
  });

  it("测试期间开始检查更新时，保留正在检查的状态", async () => {
    fixture.saved = { sources: [source] };
    let finish!: (value: unknown) => void;
    fixture.checkUpdate.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    fixture.deepTest.mockResolvedValueOnce({ ok: true, message: "取链成功", sources, updateAlert: alert });
    const { useCustomSourceStore } = await load();
    const state = useCustomSourceStore.getState;
    const testing = state().testSource(source.id);
    const checking = state().checkSourceUpdate(source.id);
    await testing;
    expect(state().sources[0]).toMatchObject({ testStatus: "ok", updateStatus: "checking" });
    finish({ sources });
    await checking;
    expect(state().sources[0].updateStatus).toBe("latest");
  });

  it("检查更新保留取链结果，深度测试没有上报时保留更新检查结果", async () => {
    fixture.saved = { sources: [{ ...source, testStatus: "failed", testMessage: "取链失败" }] };
    fixture.checkUpdate.mockResolvedValueOnce({ sources, updateAlert: alert });
    const { useCustomSourceStore } = await load();
    const state = useCustomSourceStore.getState;
    await state().checkSourceUpdate(source.id);
    expect(state().sources[0]).toMatchObject({
      sources, testStatus: "failed", testMessage: "取链失败", updateStatus: "failed", updateUrl: alert.updateUrl,
    });
    fixture.deepTest.mockResolvedValueOnce({ ok: true, message: "取链成功", sources });
    await state().testSource(source.id);
    expect(state().sources[0]).toMatchObject({
      testStatus: "ok", testMessage: "取链成功", updateStatus: "failed", updateUrl: alert.updateUrl,
    });
  });

  it("播放时的连接失败只更新检查状态，后续真实更新仍能提示", async () => {
    fixture.saved = { sources: [{ ...source, testStatus: "ok", sources }] };
    const { useCustomSourceStore } = await load();
    const state = useCustomSourceStore.getState;
    state().applyRuntimeUpdateAlert(source.id, alert);
    expect(state().sources[0]).toMatchObject({ sources, testStatus: "ok", updateStatus: "failed", updateUrl: alert.updateUrl });
    state().applyRuntimeUpdateAlert(source.id, { log: "新版已发布" });
    expect(state().sources[0]).toMatchObject({ updateStatus: "available", updateLog: "新版已发布", updateUrl: undefined });
  });

  it("检查抛错时清除上次的更新地址和日志", async () => {
    fixture.saved = { sources: [{ ...source, updateStatus: "available", updateLog: "旧版本", updateUrl: alert.updateUrl }] };
    fixture.checkUpdate.mockRejectedValueOnce(new Error("请求超时"));
    const { useCustomSourceStore } = await load();
    await useCustomSourceStore.getState().checkSourceUpdate(source.id);
    expect(useCustomSourceStore.getState().sources[0]).toMatchObject({
      updateStatus: "failed", updateMessage: "请求超时", updateUrl: undefined, updateLog: undefined,
    });
  });
});

describe("LX 功能开关", () => {
  it("新安装恢复完成后默认关闭", async () => {
    const { useCustomSourceStore } = await load();
    expect(useCustomSourceStore.getState().featureEnabled).toBe(false);
    expect(useCustomSourceStore.getState().featureReady).toBe(true);
  });
  it("旧版已有音源迁移为开启，但保留逐源停用状态", async () => {
    fixture.saved = { sources: [source] };
    const { useCustomSourceStore } = await load();
    expect(useCustomSourceStore.getState().featureEnabled).toBe(true);
    expect(useCustomSourceStore.getState().sources[0].enabled).toBe(false);
  });
  it("显式关闭不会因已有音源被重新开启", async () => {
    fixture.saved = { featureEnabled: false, sources: [source] };
    const { useCustomSourceStore } = await load();
    expect(useCustomSourceStore.getState().featureEnabled).toBe(false);
    expect(useCustomSourceStore.getState().sources).toHaveLength(1);
  });
  it("开关保存到原命名空间且不更改源数据", async () => {
    fixture.saved = { sources: [source] };
    const { useCustomSourceStore } = await load();
    const original = useCustomSourceStore.getState().sources;
    await useCustomSourceStore.getState().setFeatureEnabled(false);
    expect(fixture.pick!(useCustomSourceStore.getState()).featureEnabled).toBe(false);
    expect(useCustomSourceStore.getState().sources).toEqual(original);
    expect(fixture.flush).toHaveBeenCalled();
    await useCustomSourceStore.getState().setFeatureEnabled(true);
    expect(useCustomSourceStore.getState().sources).toEqual(original);
  });
  it("关闭时导入、测试与更新显式拒绝且不执行脚本", async () => {
    const { useCustomSourceStore } = await load();
    await expect(useCustomSourceStore.getState().importScript("// script")).rejects.toThrow("未启用");
    await expect(useCustomSourceStore.getState().testSource(source.id)).rejects.toThrow("未启用");
    await expect(useCustomSourceStore.getState().checkAllUpdates()).rejects.toThrow("未启用");
    expect(fixture.deepTest).not.toHaveBeenCalled();
    expect(fixture.checkUpdate).not.toHaveBeenCalled();
  });
  it("关闭再开启也不能复活旧操作", async () => {
    fixture.saved = { sources: [source] };
    const { useCustomSourceStore, customSourceAccess } = await load();
    const operation = customSourceAccess.capture();
    await useCustomSourceStore.getState().setFeatureEnabled(false);
    await useCustomSourceStore.getState().setFeatureEnabled(true);
    expect(operation.isActive()).toBe(false);
    expect(operation.signal.aborted).toBe(true);
    expect(() => operation.assertActive()).toThrow();
    expect(customSourceAccess.capture().isActive()).toBe(true);
  });
  it("关闭中途的测试结果不能覆盖重新开启后的状态", async () => {
    fixture.saved = { sources: [source] };
    let finish!: (value: unknown) => void;
    fixture.deepTest.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const { useCustomSourceStore } = await load();
    const testing = useCustomSourceStore.getState().testSource(source.id);
    await Promise.resolve();
    await useCustomSourceStore.getState().setFeatureEnabled(false);
    await useCustomSourceStore.getState().setFeatureEnabled(true);
    finish({ ok: true, message: "旧结果", updateAlert: { log: "旧更新", updateUrl: "https://example.com" } });
    await testing;
    expect(useCustomSourceStore.getState().sources[0].testStatus).toBe("idle");
    expect(useCustomSourceStore.getState().sources[0].updateStatus).toBe("idle");
  });
});
