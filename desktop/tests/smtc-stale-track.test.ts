import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PlaybackSnapshot } from "../src/services/playback/playbackSnapshot";

const mocks = vi.hoisted(() => ({
  updateTrack: vi.fn(),
  updateProgress: vi.fn(),
  setEnabled: vi.fn(),
  listen: vi.fn(async () => () => undefined),
  lookupCover: vi.fn(),
  warn: vi.fn(),
  subscribers: new Set<() => void>(),
  snapshot: { current: null, status: "playing", progress: 0, duration: 0 } as unknown as PlaybackSnapshot,
}));
vi.mock("@lx/tauri-bridge", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@lx/tauri-bridge")>()),
  smtcSetEnabled: mocks.setEnabled,
  smtcUpdateTrack: mocks.updateTrack,
  smtcUpdateProgress: mocks.updateProgress,
  listenTauriEvent: mocks.listen,
}));
vi.mock("@/stores/playerStore", () => ({
  usePlayerStore: {
    subscribe: (callback: () => void) => {
      mocks.subscribers.add(callback);
      return () => mocks.subscribers.delete(callback);
    },
    getState: () => ({}),
  },
}));
vi.mock("@/services/playback/playbackSnapshot", () => ({
  getPlaybackSnapshotFromStore: () => mocks.snapshot,
}));
vi.mock("@/services/mediaCache", () => ({ lookupCachedCoverPath: mocks.lookupCover }));
vi.mock("@/services/logger", () => ({ logger: { warn: mocks.warn } }));
import { setupSystemMediaControls } from "../src/services/smtcService";
import { __resetSettingsStoreForTests } from "../src/stores/settingsStore";
import { seedSettings } from "./helpers/settingsFixture";

function track(source: string, id: string) {
  return { source, id, name: `${source}-${id}`, singer: "歌手", albumName: "专辑" };
}

/** 挂起封面查询：测试在 await 挂起期间切歌 */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

let dispose: (() => void) | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  __resetSettingsStoreForTests();
  seedSettings({ followSystemMediaControl: true });
  mocks.subscribers.clear();
  mocks.snapshot = { current: null, status: "playing", progress: 0, duration: 0 } as unknown as PlaybackSnapshot;
  mocks.setEnabled.mockResolvedValue(undefined);
  mocks.updateTrack.mockResolvedValue(undefined);
  mocks.lookupCover.mockResolvedValue(null);
});
afterEach(() => {
  dispose?.();
  dispose = undefined;
  vi.clearAllTimers();
  vi.useRealTimers();
});

async function start() {
  dispose = setupSystemMediaControls();
  await vi.advanceTimersByTimeAsync(0);
}

async function publish(next: Partial<PlaybackSnapshot>) {
  mocks.snapshot = { ...mocks.snapshot, ...next };
  mocks.subscribers.forEach((callback) => callback());
  await vi.advanceTimersByTimeAsync(0);
}

it("await 封面期间切歌：旧曲恢复后不得覆盖新曲", async () => {
  const gate = deferred<string | null>();
  mocks.lookupCover.mockImplementation(() => gate.promise);

  await start();
  // 曲目 A 开始推送，封面查询挂起
  await publish({ current: track("wy", "A") as PlaybackSnapshot["current"] });
  expect(mocks.lookupCover).toHaveBeenCalledTimes(1);

  // A 挂起期间切到 B，B 的推送完成
  mocks.lookupCover.mockResolvedValue(null);
  await publish({ current: track("wy", "B") as PlaybackSnapshot["current"] });
  const bTitle = mocks.updateTrack.mock.calls.at(-1)![0].title;
  expect(bTitle).toBe("wy-B");

  // A 的封面查询恢复：不得再推送 A
  gate.resolve(null);
  await vi.advanceTimersByTimeAsync(0);
  const titles = mocks.updateTrack.mock.calls.map((call) => call[0].title);
  expect(titles.filter((title: string) => title === "wy-A")).toHaveLength(0);
  expect(titles.at(-1)).toBe("wy-B");
});

it("封面补推定时器触发前切歌：不再补推旧曲", async () => {
  await start();
  await publish({ current: track("wy", "A") as PlaybackSnapshot["current"] });

  // 2 秒补推窗口内切歌：A 的补推定时器触发时被曲目守卫挡掉；
  // B 自己的补推仍会触发一次（既有合法行为）
  await publish({ current: track("wy", "B") as PlaybackSnapshot["current"] });
  await vi.advanceTimersByTimeAsync(2000);
  const titles = mocks.updateTrack.mock.calls.map((call) => call[0].title);
  expect(titles.filter((title: string) => title === "wy-A")).toHaveLength(1);
  expect(titles.filter((title: string) => title === "wy-B")).toHaveLength(2);
  expect(titles.at(-1)).toBe("wy-B");
});
