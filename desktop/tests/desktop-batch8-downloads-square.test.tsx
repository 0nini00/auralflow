// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MusicInfo, PlaylistInfo } from "@lx/core";
import type { DownloadTask } from "../src/stores/downloadStore";

const mocks = vi.hoisted(() => ({
  tasks: [] as DownloadTask[],
  retryTask: vi.fn(async () => {}),
  removeTask: vi.fn(),
  cancelTask: vi.fn(async () => {}),
  clearCompleted: vi.fn(),
  chooseDownloadDir: vi.fn(async () => null),
  toLocalMusic: vi.fn((task: DownloadTask): MusicInfo | null =>
    task.status === "completed"
      ? { ...task.music, id: `local:${task.id}`, source: "local" }
      : null,
  ),
  playQueue: vi.fn(async () => {}),
  showToast: vi.fn(),
  fetchWyPlaylistsByCategory: vi.fn(),
}));

const downloadState = {
  get tasks() { return mocks.tasks; },
  downloadDir: "D:/Music",
  retryTask: mocks.retryTask,
  removeTask: mocks.removeTask,
  cancelTask: mocks.cancelTask,
  clearCompleted: mocks.clearCompleted,
  chooseDownloadDir: mocks.chooseDownloadDir,
  toLocalMusic: mocks.toLocalMusic,
};
const playerState = { playQueue: mocks.playQueue };

vi.mock("@/stores/downloadStore", () => ({
  useDownloadStore: (selector: (s: typeof downloadState) => unknown) => selector(downloadState),
}));
vi.mock("@/stores/playerStore", () => ({
  usePlayerStore: (selector: (s: typeof playerState) => unknown) => selector(playerState),
}));
vi.mock("@/components/ui/Toast", () => ({ showToast: mocks.showToast }));
vi.mock("@/services/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/services/wyDiscoverService", () => ({
  fetchWyPlaylistsByCategory: mocks.fetchWyPlaylistsByCategory,
}));
vi.mock("@/components/VirtualList", () => ({
  VirtualList: ({ items, renderItem }: { items: DownloadTask[]; renderItem: (item: DownloadTask) => React.ReactNode }) => (
    <div data-testid="virtual-list">
      {items.map((item) => <div key={item.id}>{renderItem(item)}</div>)}
    </div>
  ),
}));

import { DownloadsView } from "../src/views/DownloadsView";
import { PlaylistSquareView } from "../src/views/PlaylistSquareView";

let root: Root;
let container: HTMLDivElement;

function makeTask(id: string, name: string, status: DownloadTask["status"]): DownloadTask {
  return {
    id,
    status,
    music: { id, source: "wy", name, singer: "歌手", interval: 200 },
    quality: "320k",
    progress: status === "completed" ? 100 : 30,
    speed: 0,
    downloaded: 100,
    total: 200,
    fileName: `${name}.mp3`,
    error: status === "failed" ? "网络超时" : undefined,
  } as DownloadTask;
}

beforeEach(() => {
  vi.clearAllMocks();
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe("Batch 8 Desktop Downloads & PlaylistSquare", () => {
  it("DownloadsView 支持状态分组筛选、关键词搜索、批量重试失败和一键播放已完成歌曲", async () => {
    mocks.tasks = [
      makeTask("t1", "晴天", "completed"),
      makeTask("t2", "夜曲", "completed"),
      makeTask("t3", "稻香", "downloading"),
      makeTask("t4", "七里香", "failed"),
      makeTask("t5", "发如雪", "cancelled"),
    ];

    await act(async () => {
      root.render(
        <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
          <DownloadsView />
        </MemoryRouter>,
      );
    });

    expect(container.querySelectorAll(".af-download-item")).toHaveLength(5);

    // 切换到「已完成」标签页：仅展示 2 条已完成任务
    const tabs = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    const completedTab = tabs.find((b) => b.textContent?.includes("已完成"))!;
    await act(async () => { completedTab.click(); });
    expect(container.querySelectorAll(".af-download-item")).toHaveLength(2);

    // 关键词筛选「夜曲」
    const searchInput = container.querySelector<HTMLInputElement>('input[aria-label="筛选下载任务"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(searchInput, "夜曲");
      searchInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(container.querySelectorAll(".af-download-item")).toHaveLength(1);
    expect(container.textContent).toContain("夜曲");

    // 点击「播放已完成（1）」应播放筛选后的已完成曲目队列
    const playDoneBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button"))
      .find((b) => b.textContent?.includes("播放已完成"))!;
    await act(async () => { playDoneBtn.click(); });
    expect(mocks.playQueue).toHaveBeenCalledTimes(1);
    expect(mocks.playQueue.mock.calls[0][0]).toHaveLength(1);
    expect(mocks.playQueue.mock.calls[0][0][0].name).toBe("夜曲");

    // 点击「重试失败（2）」应仅重试 failed 与 cancelled 两条任务
    const retryAllBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button"))
      .find((b) => b.textContent?.includes("重试失败（2）"))!;
    await act(async () => { retryAllBtn.click(); });
    expect(mocks.retryTask.mock.calls.map(([id]) => id)).toEqual(["t4", "t5"]);
  });

  it("PlaylistSquareView 分页追加自动去重，且切换分类时清掉旧分类列表", async () => {
    const pl = (id: string, name: string): PlaylistInfo => ({ id, name, source: "wy", author: "A" });
    let pendingSwitch!: () => void;
    mocks.fetchWyPlaylistsByCategory
      .mockResolvedValueOnce({ playlists: [pl("1", "歌单1"), pl("2", "歌单2")], hasMore: true })
      // 第二页包含与第一页重叠的 id="2"
      .mockResolvedValueOnce({ playlists: [pl("2", "歌单2"), pl("3", "歌单3")], hasMore: false })
      .mockImplementationOnce(() => new Promise((resolve) => {
        pendingSwitch = () => resolve({ playlists: [pl("9", "华语新单")], hasMore: false });
      }));

    await act(async () => {
      root.render(
        <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
          <PlaylistSquareView />
        </MemoryRouter>,
      );
    });

    expect(container.querySelectorAll(".af-playlist-square-card")).toHaveLength(2);

    const loadMoreBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button"))
      .find((b) => b.textContent?.includes("加载更多"))!;
    await act(async () => { loadMoreBtn.click(); });
    const cardNames = Array.from(container.querySelectorAll(".af-playlist-square-name")).map((el) => el.textContent);
    expect(cardNames).toEqual(["歌单1", "歌单2", "歌单3"]);

    // 切换到「华语」在请求未返回时，应立刻清空「全部」分类的旧卡片并显示加载态
    const cnChip = Array.from(container.querySelectorAll<HTMLButtonElement>(".af-chip"))
      .find((b) => b.textContent === "华语")!;
    await act(async () => { cnChip.click(); });
    expect(container.querySelectorAll(".af-playlist-square-card")).toHaveLength(0);
    expect(container.textContent).toContain("正在加载歌单");

    await act(async () => { pendingSwitch(); });
    expect(Array.from(container.querySelectorAll(".af-playlist-square-name")).map((el) => el.textContent)).toEqual(["华语新单"]);
  });
});
