// @vitest-environment jsdom
import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MusicInfo } from "@lx/core";

const mocks = vi.hoisted(() => ({
  sendWyWeapi: vi.fn(),
  getWyCookie: vi.fn(async () => ""),
  addDownload: vi.fn(async () => {}),
  showToast: vi.fn(),
  pause: vi.fn(),
  resume: vi.fn(),
  playQueue: vi.fn(async () => {}),
  playNext: vi.fn(),
}));

vi.mock("@/services/wyRequest", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/wyRequest")>();
  return { ...actual, sendWyWeapi: mocks.sendWyWeapi };
});
vi.mock("@/services/wyAccountService", () => ({
  getWyCookie: mocks.getWyCookie,
}));
vi.mock("@/components/ui/Toast", () => ({
  showToast: mocks.showToast,
}));
vi.mock("@/stores/downloadStore", () => {
  const state = { addDownload: mocks.addDownload };
  return {
    useDownloadStore: Object.assign(
      (selector: (s: typeof state) => unknown) => selector(state),
      { getState: () => state },
    ),
  };
});
vi.mock("@/stores/favoritesStore", () => ({
  useFavoritesStore: (selector: (s: { addFavorite: () => void; removeFavorite: () => void; isFavorite: () => boolean }) => unknown) =>
    selector({ addFavorite: vi.fn(), removeFavorite: vi.fn(), isFavorite: () => false }),
}));
vi.mock("@/stores/playlistStore", () => ({
  usePlaylistStore: (selector: (s: { playlists: []; addSongToPlaylist: () => void }) => unknown) =>
    selector({ playlists: [], addSongToPlaylist: vi.fn() }),
}));
vi.mock("@/stores/wyAccountStore", () => ({
  useWyAccountStore: (selector: (s: { account: null; playlists: []; addTracks: () => Promise<void> }) => unknown) =>
    selector({ account: null, playlists: [], addTracks: vi.fn(async () => {}) }),
}));
vi.mock("@/stores/playerStore", () => {
  const getState = () => ({
    status: "idle",
    queue: [] as MusicInfo[],
    currentIndex: -1,
    pause: mocks.pause,
    resume: mocks.resume,
    playQueue: mocks.playQueue,
    playNext: mocks.playNext,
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

import { SongContextMenu, useSongContextMenu } from "../src/components/SongContextMenu";
import { useDialogFocus } from "../src/hooks/useDialogFocus";
import { __clearWyMvIdCacheForTests } from "../src/services/wyMvService";
import { useDiscoverFeedStore } from "../src/stores/discoverFeedStore";
import { HomeView } from "../src/views/HomeView";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.clearAllMocks();
  __clearWyMvIdCacheForTests();
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = "";
});

function Harness({
  songs,
  onPlay,
  onPlayNext,
}: {
  songs: MusicInfo[];
  onPlay: (song: MusicInfo) => void;
  onPlayNext: (song: MusicInfo) => void;
}) {
  const { menuState, openContextMenu, closeContextMenu } = useSongContextMenu();
  return (
    <div>
      {songs.map((song) => (
        <div
          key={song.id}
          className="test-song-row"
          role="button"
          tabIndex={0}
          onClick={() => onPlay(song)}
          onContextMenu={(event) =>
            openContextMenu(event, {
              song,
              onPlayNext: () => onPlayNext(song),
            })
          }
        >
          {song.name}
        </div>
      ))}
      <SongContextMenu state={menuState} onClose={closeContextMenu} />
    </div>
  );
}

describe("SongContextMenu", () => {
  it("左键播放，右键按歌曲是否有 MV 动态显示「播放 MV」，并支持子菜单与 Esc 关闭", async () => {
    const withMv: MusicInfo = { id: "10", source: "wy", name: "晴天", singer: "周杰伦", mvId: "5566" };
    const withoutMv: MusicInfo = { id: "11", source: "wy", name: "纯音频", singer: "歌手" };
    const onPlay = vi.fn();
    const onPlayNext = vi.fn();
    mocks.sendWyWeapi.mockResolvedValue({ code: 200, songs: [{ id: 11, mv: 0 }] });

    await act(async () => {
      root.render(<Harness songs={[withMv, withoutMv]} onPlay={onPlay} onPlayNext={onPlayNext} />);
    });

    const rows = Array.from(container.querySelectorAll<HTMLElement>(".test-song-row"));
    await act(async () => { rows[0].click(); });
    expect(onPlay).toHaveBeenCalledWith(withMv);
    expect(document.body.querySelector('[role="menu"]')).toBeNull();

    // 右键有 MV 曲目：不触发播放，菜单包含下一首、加歌单、下载、播放 MV
    await act(async () => {
      rows[0].dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 200, clientY: 160 }));
    });
    expect(onPlay).toHaveBeenCalledTimes(1);
    const itemsA = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
    expect(itemsA.map((btn) => btn.textContent)).toEqual([
      "下一首播放",
      "添加到我的喜欢或歌单",
      "下载",
      "播放 MV",
    ]);

    // 点击「下载」切换到音质选择二级菜单
    await act(async () => { itemsA[2].click(); });
    expect(document.body.textContent).toContain("选择下载音质");

    // 按 Escape 关闭音质菜单
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(document.body.querySelector('[role="menu"]')).toBeNull();

    // 右键无 MV 曲目：不展示「播放 MV」
    await act(async () => {
      rows[1].dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 220, clientY: 180 }));
    });
    const itemsB = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
    expect(itemsB.map((btn) => btn.textContent)).toEqual([
      "下一首播放",
      "添加到我的喜欢或歌单",
      "下载",
    ]);

    // 点击「下一首播放」并关闭菜单
    await act(async () => { itemsB[0].click(); });
    expect(onPlayNext).toHaveBeenCalledWith(withoutMv);
    expect(document.body.querySelector('[role="menu"]')).toBeNull();
  });

  it("右键有 MV 曲目点击「播放 MV」会打开 MV 播放器弹窗", async () => {
    const withMv: MusicInfo = { id: "10", source: "wy", name: "かわいくない", singer: "ユイカ", mvId: "34818496" };
    mocks.sendWyWeapi.mockResolvedValueOnce({
      code: 200,
      data: { code: 200, url: "http://vodkgeyttp8.vod.126.net/cloudmusic/mv.mp4", r: 1080 },
    });

    await act(async () => {
      root.render(<Harness songs={[withMv]} onPlay={vi.fn()} onPlayNext={vi.fn()} />);
    });

    const row = container.querySelector<HTMLElement>(".test-song-row")!;
    await act(async () => {
      row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 180, clientY: 140 }));
    });
    const mvBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
      .find((btn) => btn.textContent?.includes("播放 MV"))!;
    expect(mvBtn).toBeDefined();
    await act(async () => {
      mvBtn.click();
      await Promise.resolve();
    });
    // 等待 lazy MvPlayerModal 加载与取链完成
    await vi.waitFor(() => {
      expect(document.body.querySelector("video")?.getAttribute("src")).toBe("http://vodkgeyttp8.vod.126.net/cloudmusic/mv.mp4");
    });
  });

  it("在 useDialogFocus 弹窗内打开右键菜单写入 aria-controls，按 Esc 只收起菜单并归还焦点，不误关弹窗", async () => {
    const song: MusicInfo = { id: "20", source: "wy", name: "稻香", singer: "周杰伦", albumName: "魔杰座" };
    const onCloseDialog = vi.fn();
    mocks.sendWyWeapi.mockResolvedValue({ code: 200, songs: [{ id: 20, mv: 0 }] });

    function DialogHarness() {
      const dialogRef = useRef<HTMLDivElement>(null);
      const { menuState, openContextMenu, closeContextMenu } = useSongContextMenu();
      useDialogFocus({ open: true, containerRef: dialogRef, onClose: onCloseDialog });
      return (
        <div ref={dialogRef} role="dialog" aria-modal="true" aria-label="相似歌曲测试弹窗">
          <button type="button" data-dialog-initial-focus>关闭</button>
          <div
            className="test-dialog-song-row"
            role="button"
            tabIndex={0}
            aria-controls="existing-panel"
            onContextMenu={(event) => openContextMenu(event, { song })}
          >
            {song.name}
          </div>
          <SongContextMenu state={menuState} onClose={closeContextMenu} />
        </div>
      );
    }

    await act(async () => {
      root.render(<DialogHarness />);
    });

    const row = container.querySelector<HTMLElement>(".test-dialog-song-row")!;
    await act(async () => {
      row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 160, clientY: 140 }));
    });

    const menu = document.body.querySelector<HTMLElement>('[role="menu"]')!;
    expect(menu).not.toBeNull();
    expect(menu.id).not.toBe("");
    const controls = (row.getAttribute("aria-controls") ?? "").split(/\s+/);
    expect(controls).toContain("existing-panel");
    expect(controls).toContain(menu.id);
    expect(menu.contains(document.activeElement)).toBe(true);

    // 按 Esc 仅关闭右键菜单，恢复原 aria-controls 与焦点，不触发外层弹窗关闭
    await act(async () => {
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(document.body.querySelector('[role="menu"]')).toBeNull();
    expect(onCloseDialog).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(row);
    expect(row.getAttribute("aria-controls")).toBe("existing-panel");
  });

  it("音乐云盘曲目右键直接下载云盘原文件（无音质子菜单），失败时 toast 提示", async () => {
    const cloudFlac: MusicInfo = {
      id: "30",
      source: "wy",
      name: "云盘无损",
      singer: "歌手",
      albumName: "专辑",
      wyCloud: true,
      cloudMeta: { bitrate: 999 },
    };
    const cloudPlain: MusicInfo = {
      id: "31",
      source: "wy",
      name: "云盘默认",
      singer: "歌手",
      albumName: "专辑",
      wyCloud: true,
    };
    mocks.sendWyWeapi.mockResolvedValue({ code: 200, songs: [] });

    await act(async () => {
      root.render(<Harness songs={[cloudFlac, cloudPlain]} onPlay={vi.fn()} onPlayNext={vi.fn()} />);
    });

    const rows = Array.from(container.querySelectorAll<HTMLElement>(".test-song-row"));
    await act(async () => {
      rows[0].dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 160, clientY: 140 }));
    });

    const downloadItem = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
      .find((btn) => btn.textContent?.includes("下载云盘原文件"))!;
    expect(downloadItem).toBeDefined();
    expect(downloadItem.textContent).toBe("下载云盘原文件（无损）");
    expect(downloadItem.getAttribute("aria-haspopup")).toBeNull();
    expect(downloadItem.querySelector(".af-context-menu-chevron")).toBeNull();

    await act(async () => {
      downloadItem.click();
      await Promise.resolve();
    });
    expect(document.body.querySelector('[role="menu"]')).toBeNull();
    expect(mocks.addDownload).toHaveBeenCalledWith(cloudFlac);
    expect(document.body.textContent).not.toContain("选择下载音质");

    // 无码率元数据 + 下载失败提示 toast
    mocks.addDownload.mockRejectedValueOnce(new Error("磁盘空间不足"));
    await act(async () => {
      rows[1].dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 160, clientY: 140 }));
    });
    const plainItem = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
      .find((btn) => btn.textContent?.includes("下载云盘原文件"))!;
    expect(plainItem.textContent).toBe("下载云盘原文件");
    await act(async () => {
      plainItem.click();
      await Promise.resolve();
    });
    expect(mocks.showToast).toHaveBeenCalledWith("下载失败：磁盘空间不足");
  });

  it("HomeView 排行榜歌曲卡片接入统一右键菜单并移除行内添加按钮", async () => {
    const chartTrack: MusicInfo = { id: "90", source: "wy", name: "榜单热曲", singer: "歌手甲", albumName: "热专", mvId: "7788" };
    useDiscoverFeedStore.setState({
      recommended: [],
      recommendedStatus: "ready",
      recommendedError: "",
      boards: [],
      boardsStatus: "ready",
      boardsError: "",
      boardsDegraded: false,
      previewBoardId: "19723756",
      previewBoardName: "飙升榜",
      previewSongs: [chartTrack],
      previewStatus: "ready",
      previewError: "",
      fetchedAt: Date.now(),
    });

    await act(async () => {
      root.render(
        <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
          <HomeView />
        </MemoryRouter>,
      );
    });

    expect(container.querySelector(".af-music-card-action-btn")).toBeNull();
    const card = container.querySelector<HTMLElement>(".af-music-card")!;
    expect(card).not.toBeNull();

    await act(async () => {
      card.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 200, clientY: 180 }));
    });
    const items = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
    expect(items.map((btn) => btn.textContent)).toEqual([
      "下一首播放",
      "添加到我的喜欢或歌单",
      "下载",
      "播放 MV",
    ]);

    await act(async () => { items[0].click(); });
    expect(mocks.playNext).toHaveBeenCalledWith(chartTrack);
  });
});
