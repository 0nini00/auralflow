// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MusicInfo } from "@lx/core";

const mocks = vi.hoisted(() => ({
  playQueue: vi.fn(async () => {}),
  playNext: vi.fn(),
  play: vi.fn(async () => {}),
  pause: vi.fn(),
  resume: vi.fn(),
  enterFmMode: vi.fn(),
  removeSongFromPlaylist: vi.fn(),
  removeFavorite: vi.fn(),
  refreshDaily: vi.fn(async () => {}),
  initializeDaily: vi.fn(async () => {}),
  openCommentsFor: vi.fn(),
  openSimilarFor: vi.fn(),
  openMvFor: vi.fn(),
  lastVirtualProps: null as null | { items: MusicInfo[]; scrollToIndex?: number },
  playlists: [] as Array<{ id: string; name: string; songs: MusicInfo[]; createdAt: number; updatedAt: number }>,
  currentTrack: null as MusicInfo | null,
  daily: [] as MusicInfo[],
  dailyError: "",
}));

vi.mock("@/stores/playlistStore", () => ({
  usePlaylistStore: () => ({
    playlists: mocks.playlists,
    removeSongFromPlaylist: mocks.removeSongFromPlaylist,
    importPlaylist: vi.fn(),
  }),
}));
vi.mock("@/stores/favoritesStore", () => ({
  useFavoritesStore: (selector: (s: { favorites: MusicInfo[]; removeFavorite: typeof mocks.removeFavorite }) => unknown) =>
    selector({ favorites: [], removeFavorite: mocks.removeFavorite }),
}));
const wyAccountState = {
  account: { uid: "u1", nickname: "乐迷", avatarUrl: "", vipType: 0 },
  isLoaded: true,
  playlists: [],
  getPlaylistSongs: vi.fn(async () => []),
  refreshPlaylistSongs: vi.fn(async () => []),
  removeTracks: vi.fn(async () => {}),
  setSubscribed: vi.fn(async () => {}),
  deletePlaylist: vi.fn(async () => {}),
};
vi.mock("@/stores/wyAccountStore", () => ({
  useWyAccountStore: (selector: (s: typeof wyAccountState) => unknown) =>
    selector(wyAccountState),
}));
vi.mock("@/stores/playerStore", () => {
  const getState = () => ({
    current: mocks.currentTrack,
    status: "playing",
    fmMode: true,
    playQueue: mocks.playQueue,
    playNext: mocks.playNext,
    play: mocks.play,
    pause: mocks.pause,
    resume: mocks.resume,
    enterFmMode: mocks.enterFmMode,
  });
  return {
    usePlayerStore: Object.assign(
      (selector?: (s: ReturnType<typeof getState>) => unknown) => {
        const st = getState();
        return selector ? selector(st) : st;
      },
      { getState },
    ),
  };
});
vi.mock("@/stores/discoveryStore", () => {
  const getState = () => ({
    daily: mocks.daily,
    dailyLoading: false,
    dailyError: mocks.dailyError,
    dailyDate: "2026-12-17",
    dailyHistory: [{ date: "2026-12-17" }],
    dailySelectedDate: "2026-12-17",
    initializeDaily: mocks.initializeDaily,
    refreshDaily: mocks.refreshDaily,
    selectDailyDate: vi.fn(),
    selectToday: vi.fn(),
    fmQueue: mocks.currentTrack ? [mocks.currentTrack] : [],
    fmIndex: 0,
    fmLoading: false,
    fmError: "",
    loadFm: vi.fn(async () => {}),
    fmReset: vi.fn(),
    fmNext: vi.fn(async () => null),
    fmDislike: vi.fn(async () => {}),
  });
  return {
    useDiscoveryStore: Object.assign(
      (selector?: (s: ReturnType<typeof getState>) => unknown) => {
        const st = getState();
        return selector ? selector(st) : st;
      },
      { getState },
    ),
  };
});
vi.mock("@/stores/uiStore", () => ({
  useUiStore: (selector: (s: { openWyLoginModal: () => void }) => unknown) =>
    selector({ openWyLoginModal: vi.fn() }),
}));
vi.mock("@/hooks/usePlayNextAction", () => ({ usePlayNextAction: () => mocks.playNext }));
vi.mock("@/components/SongAddMenuButton", () => ({
  SongAddMenuButton: () => <button type="button" aria-label="添加到歌单">+</button>,
  SongAddMenu: () => null,
}));
vi.mock("@/components/DownloadQualityButton", () => ({
  DownloadQualityButton: () => <button type="button" aria-label="下载">↓</button>,
  DownloadQualityMenu: () => null,
}));
vi.mock("@/components/SongCommentsModal", () => ({
  SongCommentsModal: ({ open, song }: { open: boolean; song: MusicInfo | null }) =>
    open ? <div data-testid="fm-comments-modal">{song?.name}</div> : null,
}));
vi.mock("@/components/SimilarSongsModal", () => ({
  SimilarSongsModal: ({ open, song }: { open: boolean; song: MusicInfo | null }) =>
    open ? <div data-testid="fm-similar-modal">{song?.name}</div> : null,
}));
vi.mock("@/components/MvPlayerModal", () => ({
  MvPlayerModal: ({ open, song }: { open: boolean; song: MusicInfo | null }) =>
    open ? <div data-testid="fm-mv-modal">{song?.name}</div> : null,
}));
vi.mock("@/components/VirtualList", () => ({
  VirtualList: ({ items, scrollToIndex, renderItem }: { items: MusicInfo[]; scrollToIndex?: number; renderItem: (item: MusicInfo, index: number) => React.ReactNode }) => {
    mocks.lastVirtualProps = { items, scrollToIndex };
    return <div>{items.map((item, idx) => <div key={`${item.source}:${item.id}:${idx}`}>{renderItem(item, idx)}</div>)}</div>;
  },
}));

import { PlaylistDetailView } from "../src/views/PlaylistDetailView";
import { PersonalFmView } from "../src/views/PersonalFmView";
import { DailyRecommendView } from "../src/views/DailyRecommendView";

let root: Root;
let container: HTMLDivElement;

const songA: MusicInfo = { id: "1", source: "wy", name: "稻香", singer: "周杰伦", albumName: "魔杰座", interval: 223, mvId: "5566" };
const songB: MusicInfo = { id: "2", source: "wy", name: "晴天", singer: "周杰伦", albumName: "叶惠美", interval: 269 };
const songC: MusicInfo = { id: "3", source: "wy", name: "夜曲", singer: "周杰伦", albumName: "十一月的萧邦", interval: 226 };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.lastVirtualProps = null;
  mocks.playlists = [{ id: "local-1", name: "测试歌单", songs: [songA, songB, songC], createdAt: 1, updatedAt: 1 }];
  mocks.currentTrack = songA;
  mocks.daily = [songA, songB];
  mocks.dailyError = "";
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe("Batch 7 Desktop Browse Polish", () => {
  it("PlaylistDetailView 筛选后删除传递真实原索引，定位隐藏的当前曲会自动清空筛选", async () => {
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={["/playlist/local-1"]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
          <Routes>
            <Route path="/playlist/:id" element={<PlaylistDetailView />} />
          </Routes>
        </MemoryRouter>,
      );
    });

    // 筛选「夜曲」（原索引 2，过滤后索引 0）
    const input = container.querySelector<HTMLInputElement>('input[aria-label="筛选歌单歌曲"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "夜曲");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(mocks.lastVirtualProps?.items.map((s) => s.id)).toEqual(["3"]);

    // 右键歌曲行打开菜单并点击「从歌单移除」：必须传入原歌单索引 2，而不是过滤索引 0
    const row = container.querySelector<HTMLElement>(".af-song-list-row")!;
    await act(async () => {
      row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 100, clientY: 120 }));
    });
    const removeBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
      .find((btn) => btn.textContent?.includes("从歌单移除"))!;
    expect(removeBtn).toBeDefined();
    await act(async () => { removeBtn.click(); });
    expect(mocks.removeSongFromPlaylist).toHaveBeenCalledWith("local-1", 2);

    // 当前正在播放 songA（索引 0，被「夜曲」筛选隐藏）：点击「定位」应清空筛选并滚到索引 0
    const locateBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button"))
      .find((b) => b.textContent?.includes("定位"))!;
    await act(async () => { locateBtn.click(); });
    expect(input.value).toBe("");
    expect(mocks.lastVirtualProps?.items).toHaveLength(3);
    expect(mocks.lastVirtualProps?.scrollToIndex).toBe(0);
  });

  it("PersonalFmView 为网易云 FM 曲目提供评论、相似歌曲快捷入口，仅在歌曲有 MV 时展示播放 MV", async () => {
    await act(async () => {
      root.render(<PersonalFmView />);
    });

    const findChip = (label: string) =>
      Array.from(container.querySelectorAll<HTMLButtonElement>(".af-fm-chip-btn"))
        .find((node) => node.textContent?.includes(label));

    const clickChip = async (label: string) => {
      const btn = findChip(label)!;
      expect(btn).toBeDefined();
      await act(async () => { btn.click(); });
    };

    await clickChip("歌曲评论");
    expect(container.querySelector('[data-testid="fm-comments-modal"]')?.textContent).toBe("稻香");

    await clickChip("相似歌曲");
    expect(container.querySelector('[data-testid="fm-similar-modal"]')?.textContent).toBe("稻香");

    await clickChip("播放 MV");
    expect(container.querySelector('[data-testid="fm-mv-modal"]')?.textContent).toBe("稻香");

    // 切到无 mvId 曲目时，不展示「播放 MV」按钮
    mocks.currentTrack = songB;
    await act(async () => {
      root.render(<PersonalFmView />);
    });
    expect(findChip("歌曲评论")).toBeDefined();
    expect(findChip("相似歌曲")).toBeDefined();
    expect(findChip("播放 MV")).toBeUndefined();
  });

  it("DailyRecommendView 支持错误态重试与推荐列表实时筛选", async () => {
    mocks.dailyError = "服务暂时不可用";
    await act(async () => {
      root.render(<DailyRecommendView />);
    });

    const retryBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button"))
      .find((b) => b.textContent?.trim() === "重试")!;
    await act(async () => { retryBtn.click(); });
    expect(mocks.refreshDaily).toHaveBeenCalledTimes(1);

    // 筛选「晴天」并播放，验证队列与索引对齐筛选结果
    const input = container.querySelector<HTMLInputElement>('input[aria-label="筛选每日推荐歌曲"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "晴天");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const rows = container.querySelectorAll<HTMLElement>(".af-song-list-row");
    expect(rows).toHaveLength(1);
    await act(async () => { rows[0].click(); });
    expect(mocks.playQueue).toHaveBeenCalledTimes(1);
    expect(mocks.playQueue.mock.calls[0][0]).toHaveLength(1);
    expect(mocks.playQueue.mock.calls[0][0][0].name).toBe("晴天");
  });
});
