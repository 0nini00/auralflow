import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TAURI_EVENTS, type listenTauriEvent } from "@lx/tauri-bridge";
import App from "../src/App";
import { customSourcePersistence, useCustomSourceStore } from "../src/stores/customSourceStore";
import { __resetSettingsStoreForTests } from "../src/stores/settingsStore";

const dependencies = vi.hoisted(() => ({
  loadSettings: vi.fn(), checkForUpdate: vi.fn(), autoSyncPlaylistsOnce: vi.fn(),
  setVolume: vi.fn(), setPauseOnExternalPlayback: vi.fn(),
  setAvailable: vi.fn(), setupSystemMediaControls: vi.fn(), setupTaskbarThumbnails: vi.fn(),
  flush: vi.fn(), completeAppQuit: vi.fn(), showMainWindow: vi.fn(async () => {}),
  listen: vi.fn<typeof listenTauriEvent>(async () => vi.fn()), toast: vi.fn(),
}));
vi.mock("@/stores/customSourceStore", async () => {
  const { create } = await import("zustand");
  return {
    useCustomSourceStore: create(() => ({ featureEnabled: false, featureReady: true, checkAllUpdates: vi.fn() })),
    customSourcePersistence: { ready: Promise.resolve() },
  };
});
vi.mock("@lx/tauri-bridge", async (importOriginal) => ({
  TAURI_EVENTS: (await importOriginal<typeof import("@lx/tauri-bridge")>()).TAURI_EVENTS,
  listenTauriEvent: dependencies.listen,
  loadSettings: dependencies.loadSettings,
  completeAppQuit: dependencies.completeAppQuit,
  showMainWindow: dependencies.showMainWindow,
}));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ label: "main" }) }));
vi.mock("react-router-dom", () => ({
  BrowserRouter: ({ children }: { children: React.ReactNode }) => children,
  Routes: () => null, Route: () => null, Navigate: () => null,
}));
vi.mock("@/components/Layout/Layout", () => ({ Layout: () => null }));
vi.mock("@/components/PactModal", () => ({ PactModal: () => null }));
vi.mock("@/components/LibraryDegradedNotice", () => ({ LibraryDegradedNotice: () => null }));
vi.mock('@/components/ui/Toast', () => ({ showToast: dependencies.toast, ToastHost: () => null }));
vi.mock("@/components/CursorEffect", () => ({ CursorEffect: () => null }));
vi.mock("@/components/DeepLinkHandler", () => ({ DeepLinkHandler: () => null }));
vi.mock("@/components/UpdateModal", () => ({ UpdateModal: () => null }));
vi.mock("@/components/CustomSourceUpdateModal", () => ({ CustomSourceUpdateModal: () => null }));
vi.mock("@/views/HomeView", () => ({ HomeView: () => null }));
vi.mock("@/views/SearchView", () => ({ SearchView: () => null }));
vi.mock("@/views/SettingsView", () => ({ SettingsView: () => null }));
vi.mock("@/views/LocalMusicView", () => ({ LocalMusicView: () => null }));
vi.mock("@/views/PlaylistsView", () => ({ PlaylistsView: () => null }));
vi.mock("@/views/DownloadsView", () => ({ DownloadsView: () => null }));
vi.mock("@/views/HistoryView", () => ({ HistoryView: () => null }));
vi.mock("@/views/StatsView", () => ({ StatsView: () => null }));
vi.mock("@/views/PlaylistDetailView", () => ({ PlaylistDetailView: () => null }));
vi.mock("@/views/DailyRecommendView", () => ({ DailyRecommendView: () => null }));
vi.mock("@/views/PersonalFmView", () => ({ PersonalFmView: () => null }));
vi.mock("@/views/ArtistDetailView", () => ({ ArtistDetailView: () => null }));
vi.mock("@/views/AlbumDetailView", () => ({ AlbumDetailView: () => null }));
vi.mock("@/views/LyricWindowView", () => ({ LyricWindowView: () => null }));
vi.mock("@/views/LyricUnlockView", () => ({ LyricUnlockView: () => null }));
vi.mock("@/services/updateService", () => ({ checkForUpdate: dependencies.checkForUpdate }));
vi.mock("@/stores/updateStore", () => ({ useUpdateStore: (select: Function) => select({ setAvailable: dependencies.setAvailable }) }));
vi.mock("@/hooks/useKeyboardShortcuts", () => ({ useKeyboardShortcuts: vi.fn() }));
vi.mock("@/hooks/useNativeControls", () => ({ useNativeControls: vi.fn() }));
vi.mock("@/services/smtcService", () => ({ setupSystemMediaControls: dependencies.setupSystemMediaControls }));
vi.mock("@/services/taskbarService", () => ({ setupTaskbarThumbnails: dependencies.setupTaskbarThumbnails }));
vi.mock("@/stores/playerSyncMain", () => ({ setupMainPlayerSync: vi.fn() }));
vi.mock("@/stores/favoritesStore", () => ({ favoritesPersistence: { ready: Promise.resolve() } }));
vi.mock("@/stores/playlistStore", () => ({ playlistPersistence: { ready: Promise.resolve() } }));
vi.mock("@/stores/historyStore", () => ({ historyPersistence: { ready: Promise.resolve() } }));
vi.mock("@/stores/playerStore", () => ({ usePlayerStore: { getState: () => ({ setVolume: dependencies.setVolume }) } }));
vi.mock("@/services/playerEngine", () => ({ playerEngine: { setPauseOnExternalPlayback: dependencies.setPauseOnExternalPlayback } }));
vi.mock("@/services/logger", () => ({ logger: { warn: vi.fn() } }));
vi.mock("@/stores/libraryPersistence", () => ({ flushLibraryPersistence: dependencies.flush }));
// App 现在会挂载播放会话持久化；这条测试只关心音源检查生命周期，把它挡掉。
vi.mock("@/stores/playerPersistence", () => ({ attachPlaybackPersistence: vi.fn() }));
vi.mock("@/services/webdavSyncService", () => ({ autoSyncPlaylistsOnce: dependencies.autoSyncPlaylistsOnce }));

let renderer: ReactTestRenderer | undefined;
const settings = { customSourceAutoCheck: true, webdavAutoSyncPlaylists: true, webdavUrl: "https://example.test", webdavPassword: "test" };
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  __resetSettingsStoreForTests();
  vi.stubGlobal("window", Object.assign(new EventTarget(), {
    location: { hash: "" }, setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout,
  }));
  vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "visible" }));
  dependencies.loadSettings.mockResolvedValue(settings);
  dependencies.checkForUpdate.mockResolvedValue({ kind: "latest" });
  dependencies.autoSyncPlaylistsOnce.mockResolvedValue(undefined);
  dependencies.flush.mockResolvedValue(undefined);
  dependencies.completeAppQuit.mockResolvedValue(undefined);
  customSourcePersistence.ready = Promise.resolve();
  useCustomSourceStore.setState({ featureEnabled: false, featureReady: true, checkAllUpdates: vi.fn(async () => {}) });
});
afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
async function mount() {
  // App 按窗口懒加载主窗口模块（windowModules.ts）。先把模块预热进缓存，让 create()
  // 不必等一轮懒加载调度，断言才跑在挂载之后 —— 否则读到的是「还没挂载」而不是
  // 真实生命周期（退出应答、音源检查都会假通过）。
  await import("../src/MainWindow");
  await act(async () => { renderer = create(<App />); });
  expect(dependencies.listen).toHaveBeenCalled();
}
async function advance(time: number) { await act(async () => { await vi.advanceTimersByTimeAsync(time); }); }
async function feature(state: { featureEnabled?: boolean; featureReady?: boolean }) {
  await act(async () => { useCustomSourceStore.setState(state); });
}

it('退出应答等待落盘完成，慢盘不会提前放行退出', async () => {
  let finish!: () => void;
  dependencies.flush.mockReturnValue(new Promise<void>((resolve) => { finish = resolve; }));
  await mount();
  const callback = (dependencies.listen.mock.calls as unknown as Array<[string, (event: unknown) => void]>).find(([name]) => name === 'app-before-quit')![1];
  await act(async () => { callback({ requestId: 'quit-1' }); });
  expect(dependencies.completeAppQuit).not.toHaveBeenCalled();
  await act(async () => { finish(); });
  expect(dependencies.completeAppQuit).toHaveBeenCalledWith('quit-1', null);
});

it('退出保存失败向原生应答错误，不能报告保存成功', async () => {
  dependencies.flush.mockRejectedValue(new Error('磁盘写入失败'));
  await mount();
  const callback = (dependencies.listen.mock.calls as unknown as Array<[string, (event: unknown) => void]>).find(([name]) => name === 'app-before-quit')![1];
  await act(async () => { callback({ requestId: 'quit-2' }); });
  expect(dependencies.completeAppQuit).toHaveBeenCalledWith('quit-2', '磁盘写入失败');
});

it('原生退出应答超时向用户显示失败原因', async () => {
  await mount();
  const callback = (dependencies.listen.mock.calls as unknown as Array<[string, (event: unknown) => void]>).find(([name]) => name === 'app-quit-failed')?.[1];
  expect(callback).toBeDefined();
  await act(async () => { callback!('等待保存完成超时，已取消退出'); });
  expect(dependencies.toast).toHaveBeenCalledWith('等待保存完成超时，已取消退出', { kind: 'error' });
});

it.each([
  { visibilityState: "visible", focused: true, locked: true, message: "设置桌面歌词锁定失败: 拒绝访问" },
  { visibilityState: "visible", focused: false, locked: false, message: "设置桌面歌词解锁失败: 无法关闭鼠标穿透" },
  { visibilityState: "hidden", focused: false, locked: false, message: "设置桌面歌词解锁失败: 窗口句柄已失效" },
])("主窗口 $visibilityState、焦点为 $focused 时显示原生错误", async ({ visibilityState, focused, locked, message }) => {
  Object.assign(document, { visibilityState, hasFocus: () => focused });
  let restore!: () => void;
  if (!focused) {
    dependencies.showMainWindow.mockImplementationOnce(() => new Promise<void>((resolve) => { restore = resolve; }));
  }
  await mount();
  const registrations = dependencies.listen.mock.calls.filter(([event]) => event === TAURI_EVENTS.lyricWindowLockFailed);
  expect(registrations).toHaveLength(1);
  await act(async () => { registrations[0][1]({ locked, message }); });
  expect(dependencies.showMainWindow).toHaveBeenCalledTimes(focused ? 0 : 1);
  if (!focused) {
    expect(dependencies.toast).not.toHaveBeenCalled();
    await act(async () => { restore(); });
  }
  expect(dependencies.toast).toHaveBeenCalledExactlyOnceWith(message, { kind: "error" });
});

it('设置读取失败时提示用户，不静默套用默认音量与播放策略', async () => {
  dependencies.loadSettings.mockRejectedValue(new Error('settings.json 无法读取'));
  await mount();
  await advance(0);
  expect(dependencies.toast).toHaveBeenCalledWith('读取设置失败，音量与播放策略未应用：settings.json 无法读取', { kind: 'error' });
  expect(dependencies.setVolume).not.toHaveBeenCalled();
  expect(dependencies.setPauseOnExternalPlayback).not.toHaveBeenCalled();
});

describe("App 音源自动检查生命周期", () => {
  it("关闭时不检查 LX，但应用更新和启动同步照常运行", async () => {
    await mount();
    await advance(10000);
    expect(useCustomSourceStore.getState().checkAllUpdates).not.toHaveBeenCalled();
    expect(dependencies.checkForUpdate).toHaveBeenCalledTimes(1);
    expect(dependencies.autoSyncPlaylistsOnce).toHaveBeenCalledTimes(1);
  });

  it("待恢复时不检查，恢复并开启后才等待 4500ms 检查", async () => {
    useCustomSourceStore.setState({ featureEnabled: true, featureReady: false });
    await mount();
    await advance(10000);
    expect(useCustomSourceStore.getState().checkAllUpdates).not.toHaveBeenCalled();
    await feature({ featureReady: true });
    await advance(4499);
    expect(useCustomSourceStore.getState().checkAllUpdates).not.toHaveBeenCalled();
    await advance(1);
    expect(useCustomSourceStore.getState().checkAllUpdates).toHaveBeenCalledTimes(1);
  });

  it("每次重新开启安排检查，不重跑无关的更新、同步或原生控制初始化", async () => {
    await mount();
    await advance(10000);
    await feature({ featureEnabled: true });
    await advance(4500);
    expect(useCustomSourceStore.getState().checkAllUpdates).toHaveBeenCalledTimes(1);
    await feature({ featureEnabled: false });
    await feature({ featureEnabled: true });
    await advance(4500);
    expect(useCustomSourceStore.getState().checkAllUpdates).toHaveBeenCalledTimes(2);
    expect(dependencies.checkForUpdate).toHaveBeenCalledTimes(1);
    expect(dependencies.autoSyncPlaylistsOnce).toHaveBeenCalledTimes(1);
    expect(dependencies.setupSystemMediaControls).toHaveBeenCalledTimes(1);
    expect(dependencies.setupTaskbarThumbnails).toHaveBeenCalledTimes(1);
  });

  it("关闭会清除待执行计时器，旧回调也必须读取最新开关", async () => {
    useCustomSourceStore.setState({ featureEnabled: true });
    const schedule = vi.spyOn(window, "setTimeout");
    const clear = vi.spyOn(window, "clearTimeout");
    await mount();
    const timerIndex = schedule.mock.calls.findIndex(([, delay]) => delay === 4500);
    expect(timerIndex).toBeGreaterThanOrEqual(0);
    const callback = schedule.mock.calls[timerIndex][0] as () => void;
    const timerId = schedule.mock.results[timerIndex].value;
    act(() => {
      useCustomSourceStore.setState({ featureEnabled: false });
      callback();
    });
    expect(clear).toHaveBeenCalledWith(timerId);
    await advance(10000);
    expect(useCustomSourceStore.getState().checkAllUpdates).not.toHaveBeenCalled();
  });

  it("关闭后旧恢复任务完成也不会再安排音源检查", async () => {
    let finish!: () => void;
    customSourcePersistence.ready = new Promise<void>((resolve) => { finish = resolve; });
    useCustomSourceStore.setState({ featureEnabled: true });
    await mount();
    await feature({ featureEnabled: false });
    await act(async () => { finish(); });
    await advance(10000);
    expect(useCustomSourceStore.getState().checkAllUpdates).not.toHaveBeenCalled();
  });

  it("自动检测关闭时，开启 LX 也不安排更新检查", async () => {
    dependencies.loadSettings.mockResolvedValue({ ...settings, customSourceAutoCheck: false });
    useCustomSourceStore.setState({ featureEnabled: true });
    await mount();
    await advance(10000);
    expect(useCustomSourceStore.getState().checkAllUpdates).not.toHaveBeenCalled();
  });
});


it("旧配置启用 ReplayGain 不调用已删除接口，也不阻断普通播放设置恢复", async () => {
  dependencies.loadSettings.mockResolvedValue({ ...settings, replayGainEnabled: true, volume: 37, pauseOnExternalPlayback: false });
  await mount();
  expect(dependencies.setVolume).toHaveBeenCalledWith(0.37);
  expect(dependencies.setPauseOnExternalPlayback).toHaveBeenCalledWith(false);
});
