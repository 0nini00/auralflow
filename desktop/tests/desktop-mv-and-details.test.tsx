// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MusicInfo } from "@lx/core";

const mocks = vi.hoisted(() => ({
  getWyCookie: vi.fn<() => Promise<string>>(),
  sendWyWeapi: vi.fn(),
  getArtistDetail: vi.fn(),
  getArtistSongs: vi.fn(),
  getArtistAlbums: vi.fn(),
  getAlbumDetail: vi.fn(),
  playQueue: vi.fn(async () => {}),
  pause: vi.fn(),
  resume: vi.fn(),
  playerStatus: "playing" as "playing" | "paused" | "idle" | "loading",
}));

vi.mock("@/services/wyAccountService", () => ({
  getWyCookie: mocks.getWyCookie,
  getArtistDetail: mocks.getArtistDetail,
  getArtistSongs: mocks.getArtistSongs,
  getArtistAlbums: mocks.getArtistAlbums,
  getAlbumDetail: mocks.getAlbumDetail,
}));
vi.mock("@/services/wyRequest", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/wyRequest")>();
  return { ...actual, sendWyWeapi: mocks.sendWyWeapi };
});
vi.mock("@/stores/playerStore", () => {
  const getState = () => ({
    status: mocks.playerStatus,
    pause: () => {
      mocks.pause();
      mocks.playerStatus = "paused";
    },
    resume: () => {
      mocks.resume();
      mocks.playerStatus = "playing";
    },
    playQueue: mocks.playQueue,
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
vi.mock("@/components/SongAddMenuButton", () => ({
  SongAddMenuButton: () => <button type="button" aria-label="添加到歌单">+</button>,
}));
vi.mock("@/components/DownloadQualityButton", () => ({
  DownloadQualityButton: () => <button type="button" aria-label="下载">↓</button>,
}));
vi.mock("@/hooks/usePlayNextAction", () => ({
  usePlayNextAction: () => vi.fn(),
}));

import { mapWySong } from "../src/services/neteasePlaylistUtils";
import { __clearWyMvIdCacheForTests, fetchWyMvPlaybackSource, resolveWySongMvId } from "../src/services/wyMvService";
import { useSongMvId } from "../src/hooks/useSongMvId";
import { MvPlayerModal, __resetMvPreferredResolutionForTests } from "../src/components/MvPlayerModal";
import { ArtistDetailView } from "../src/views/ArtistDetailView";
import { AlbumDetailView } from "../src/views/AlbumDetailView";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.clearAllMocks();
  __resetMvPreferredResolutionForTests();
  __clearWyMvIdCacheForTests();
  mocks.playerStatus = "playing";
  mocks.getWyCookie.mockResolvedValue("MUSIC_U=token");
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

describe("Batch 6 Desktop MV Playback & Detail Views", () => {
  it("mapWySong 保留有效 mvId，wyMvService 支持详情补查与清晰度降档回退", async () => {
    const withMv = mapWySong({ id: 10, name: "晴天", ar: [{ name: "周杰伦" }], al: { name: "叶惠美" }, dt: 269000, mv: 5566 });
    const withoutMv = mapWySong({ id: 11, name: "纯音频", ar: [{ name: "歌手" }], al: { name: "专辑" }, dt: 180000, mv: 0 });
    expect(withMv.mvId).toBe("5566");
    expect(withoutMv.mvId).toBeUndefined();

    // 自带 mvId 时零网络直接返回
    expect(await resolveWySongMvId(withMv)).toBe("5566");
    expect(mocks.sendWyWeapi).not.toHaveBeenCalled();

    // 缺失 mvId 时走 /v3/song/detail 补查
    mocks.sendWyWeapi.mockResolvedValueOnce({ code: 200, songs: [{ id: 11, mv: 8899 }] });
    expect(await resolveWySongMvId(withoutMv)).toBe("8899");

    // 1080p 空链时自动降档到 720p
    mocks.sendWyWeapi
      .mockResolvedValueOnce({ code: 200, data: { code: 200, url: "" } })
      .mockResolvedValueOnce({ code: 200, data: { code: 200, url: "https://cdn.example.com/mv720.mp4", r: 720 } });
    const resolved = await fetchWyMvPlaybackSource("5566", 1080);
    expect(resolved).toEqual({
      mvId: "5566",
      url: "https://cdn.example.com/mv720.mp4",
      resolution: 720,
      type: "mp4",
    });

    // 非 http/https 协议的 MV 地址被安全拒绝
    mocks.sendWyWeapi
      .mockResolvedValueOnce({ code: 200, data: { code: 200, url: "javascript:alert(1)", r: 1080 } })
      .mockResolvedValueOnce({ code: 200, data: { code: 200, url: "https://cdn.example.com/safe720.mp4", r: 720 } });
    const safeResolved = await fetchWyMvPlaybackSource("5566", 1080);
    expect(safeResolved.url).toBe("https://cdn.example.com/safe720.mp4");

    // 403 全局风控立即失败，不继续尝试低档位
    mocks.sendWyWeapi.mockResolvedValueOnce({ code: 403, message: "forbidden" });
    await expect(fetchWyMvPlaybackSource("5566", 1080)).rejects.toThrow("forbidden");
  });

  it("MvPlayerModal 弹窗打开期间切歌不提前恢复音乐，切清晰度在途时关窗不再误暂停音乐", async () => {
    const songA: MusicInfo = { id: "201", source: "wy", name: "歌A", singer: "歌手", mvId: "1001", interval: 200 };
    const songB: MusicInfo = { id: "202", source: "wy", name: "歌B", singer: "歌手", mvId: "1002", interval: 200 };
    let resolveDeferredQuality!: (value: unknown) => void;
    const deferredQuality = new Promise((resolve) => { resolveDeferredQuality = resolve; });

    mocks.sendWyWeapi
      .mockResolvedValueOnce({ code: 200, data: { code: 200, url: "https://cdn.example.com/a-1080.mp4", r: 1080 } })
      .mockResolvedValueOnce({ code: 200, data: { code: 200, url: "https://cdn.example.com/b-1080.mp4", r: 1080 } })
      .mockReturnValueOnce(deferredQuality);

    await act(async () => {
      root.render(<MvPlayerModal open song={songA} onClose={vi.fn()} />);
    });
    expect(mocks.pause).toHaveBeenCalledTimes(1);
    expect(mocks.resume).not.toHaveBeenCalled();

    // 保持弹窗打开并切换歌曲 B：中途不得调用 resume() 造成短暂出声
    await act(async () => {
      root.render(<MvPlayerModal open song={songB} onClose={vi.fn()} />);
    });
    expect(mocks.resume).not.toHaveBeenCalled();
    expect(document.body.querySelector("video")?.getAttribute("src")).toBe("https://cdn.example.com/b-1080.mp4");

    // 点击切清晰度（请求挂起），随后立刻关闭弹窗恢复音乐，再让迟到请求 resolve
    const btn720 = Array.from(document.body.querySelectorAll<HTMLButtonElement>(".af-mv-quality-btn"))
      .find((btn) => btn.textContent === "720p")!;
    await act(async () => { btn720.click(); });
    mocks.pause.mockClear();
    await act(async () => {
      root.render(<MvPlayerModal open={false} song={songB} onClose={vi.fn()} />);
    });
    expect(mocks.resume).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveDeferredQuality({ code: 200, data: { code: 200, url: "https://cdn.example.com/b-720.mp4", r: 720 } });
      await Promise.resolve();
    });
    expect(mocks.pause).not.toHaveBeenCalled();
  });

  it("MvPlayerModal 播放时暂停音乐、支持切档记忆并在关闭后恢复播放，无 MV 不打断音乐", async () => {
    const songWithMv: MusicInfo = { id: "100", source: "wy", name: "七里香", singer: "周杰伦", mvId: "777", interval: 299 };
    mocks.sendWyWeapi
      .mockResolvedValueOnce({ code: 200, data: { code: 200, url: "https://cdn.example.com/1080.mp4", r: 1080 } })
      .mockResolvedValueOnce({ code: 200, data: { code: 200, url: "https://cdn.example.com/720.mp4", r: 720 } });

    await act(async () => {
      root.render(<MvPlayerModal open song={songWithMv} onClose={vi.fn()} />);
    });

    expect(mocks.pause).toHaveBeenCalledTimes(1);
    expect(document.body.querySelector("video")?.getAttribute("src")).toBe("https://cdn.example.com/1080.mp4");

    // 手动切换到 720p
    const btn720 = Array.from(document.body.querySelectorAll<HTMLButtonElement>(".af-mv-quality-btn"))
      .find((btn) => btn.textContent === "720p")!;
    await act(async () => { btn720.click(); });
    expect(document.body.querySelector("video")?.getAttribute("src")).toBe("https://cdn.example.com/720.mp4");

    // 关闭弹窗后自动恢复音乐播放
    await act(async () => {
      root.render(<MvPlayerModal open={false} song={songWithMv} onClose={vi.fn()} />);
    });
    expect(mocks.resume).toHaveBeenCalledTimes(1);

    // 无 MV 的歌曲不应暂停音乐
    mocks.pause.mockClear();
    mocks.sendWyWeapi.mockResolvedValueOnce({ code: 200, songs: [{ id: 101, mv: 0 }] });
    const songWithoutMv: MusicInfo = { id: "101", source: "wy", name: "无MV歌曲", singer: "歌手", interval: 200 };
    await act(async () => {
      root.render(<MvPlayerModal open song={songWithoutMv} onClose={vi.fn()} />);
    });
    expect(document.body.textContent).toContain("当前歌曲暂无官方 MV");
    expect(mocks.pause).not.toHaveBeenCalled();
  });

  it("MvPlayerModal 在歌曲 loading 时也会暂停音乐、视频报错后重试强制重新挂载、非网易云歌曲给出提示", async () => {
    mocks.playerStatus = "loading";
    const songWithMv: MusicInfo = { id: "300", source: "wy", name: "かわいくない", singer: "ユイカ", mvId: "34818496", interval: 220 };
    const sameUrl = "http://vodkgeyttp8.vod.126.net/cloudmusic/test.mp4";
    mocks.sendWyWeapi
      .mockResolvedValueOnce({ code: 200, data: { code: 200, url: sameUrl, r: 1080 } })
      .mockResolvedValueOnce({ code: 200, data: { code: 200, url: sameUrl, r: 1080 } });

    await act(async () => {
      root.render(<MvPlayerModal open song={songWithMv} onClose={vi.fn()} />);
    });
    expect(mocks.pause).toHaveBeenCalledTimes(1);

    const firstVideo = document.body.querySelector("video")!;
    expect(firstVideo).not.toBeNull();
    Object.defineProperty(firstVideo, "error", {
      configurable: true,
      value: { code: 2, message: "network error" },
    });
    await act(async () => {
      firstVideo.dispatchEvent(new Event("error"));
    });
    expect(document.body.textContent).toContain("网络加载失败");

    // 即使重试返回完全相同的 URL，也必须通过 requestId key 卸载旧节点并重新挂载新的 <video>
    const retryBtn = document.body.querySelector<HTMLButtonElement>(".af-mv-retry-btn")!;
    await act(async () => {
      retryBtn.click();
    });
    const secondVideo = document.body.querySelector("video")!;
    expect(secondVideo).not.toBeNull();
    expect(secondVideo).not.toBe(firstVideo);

    await act(async () => {
      root.render(<MvPlayerModal open={false} song={songWithMv} onClose={vi.fn()} />);
    });
    expect(mocks.resume).toHaveBeenCalledTimes(1);

    // 非网易云歌曲打开弹窗应展示明确提示，并卸载旧视频与清晰度栏，防止旧 MV 在遮罩后自动播放
    const txSong: MusicInfo = { id: "tx-1", source: "tx", name: "QQ歌曲", singer: "歌手", interval: 200 };
    await act(async () => {
      root.render(<MvPlayerModal open song={txSong} onClose={vi.fn()} />);
    });
    expect(document.body.textContent).toContain("仅支持播放网易云歌曲的官方 MV");
    expect(document.body.querySelector("video")).toBeNull();
    expect(document.body.querySelector(".af-mv-quality-bar")).toBeNull();
  });

  it("useSongMvId 按歌曲是否有 MV 控制入口显示，并缓存补查结果避免重复请求", async () => {
    function MvEntryProbe({ song }: { song: MusicInfo | null }) {
      const mvId = useSongMvId(song);
      return mvId ? <button type="button" data-mv-id={mvId}>播放 MV</button> : <span>无 MV</span>;
    }

    // 自带 mvId：零网络立即展示
    const directSong: MusicInfo = { id: "501", source: "wy", name: "带MV", singer: "歌手", mvId: "9001", interval: 200 };
    await act(async () => {
      root.render(<MvEntryProbe song={directSong} />);
    });
    expect(container.querySelector("button")?.getAttribute("data-mv-id")).toBe("9001");
    expect(mocks.sendWyWeapi).not.toHaveBeenCalled();

    // 旧数据缺失 mvId 且查出有 MV：补查后展示并缓存，重新挂载不重复发请求
    mocks.sendWyWeapi.mockResolvedValueOnce({ code: 200, songs: [{ id: 502, mv: 9002 }] });
    const legacyWithMv: MusicInfo = { id: "502", source: "wy", name: "旧数据有MV", singer: "歌手", interval: 200 };
    await act(async () => {
      root.render(<MvEntryProbe song={legacyWithMv} />);
    });
    expect(container.querySelector("button")?.getAttribute("data-mv-id")).toBe("9002");
    expect(mocks.sendWyWeapi).toHaveBeenCalledTimes(1);

    await act(async () => {
      root.render(<MvEntryProbe song={null} />);
    });
    await act(async () => {
      root.render(<MvEntryProbe song={legacyWithMv} />);
    });
    expect(container.querySelector("button")?.getAttribute("data-mv-id")).toBe("9002");
    expect(mocks.sendWyWeapi).toHaveBeenCalledTimes(1);

    // 查出 mv=0：不展示「播放 MV」按钮
    mocks.sendWyWeapi.mockResolvedValueOnce({ code: 200, songs: [{ id: 503, mv: 0 }] });
    const noMvSong: MusicInfo = { id: "503", source: "wy", name: "纯音频", singer: "歌手", interval: 200 };
    await act(async () => {
      root.render(<MvEntryProbe song={noMvSong} />);
    });
    expect(container.querySelector("button")).toBeNull();
    expect(container.textContent).toContain("无 MV");
  });

  it("ArtistDetailView 支持错误重试、tablist 语义及歌曲列表实时筛选", async () => {
    mocks.getArtistDetail.mockRejectedValueOnce(new Error("网络波动"));
    mocks.getArtistSongs.mockResolvedValueOnce({ songs: [], total: 0, hasMore: false });
    mocks.getArtistAlbums.mockResolvedValueOnce({ albums: [], hasMore: false });

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={["/artist/6452"]}>
          <Routes>
            <Route path="/artist/:id" element={<ArtistDetailView />} />
          </Routes>
        </MemoryRouter>,
      );
    });

    expect(container.textContent).toContain("网络波动");
    const retryBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button"))
      .find((btn) => btn.textContent === "重试")!;
    expect(retryBtn).toBeDefined();

    mocks.getArtistDetail.mockResolvedValueOnce({
      id: "6452", name: "周杰伦", picUrl: "", alias: [], briefDesc: "", musicSize: 2, albumSize: 0,
    });
    mocks.getArtistSongs.mockResolvedValueOnce({
      songs: [
        { id: "1", source: "wy", name: "稻香", singer: "周杰伦", albumName: "魔杰座", interval: 223 },
        { id: "2", source: "wy", name: "夜曲", singer: "周杰伦", albumName: "十一月的萧邦", interval: 226 },
      ],
      total: 2,
      hasMore: false,
    });
    mocks.getArtistAlbums.mockResolvedValueOnce({ albums: [], hasMore: false });

    await act(async () => { retryBtn.click(); });
    expect(container.querySelector('[role="tablist"]')).not.toBeNull();

    const filterInput = container.querySelector<HTMLInputElement>('input[aria-label="筛选歌手热门歌曲"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(filterInput, "夜曲");
      filterInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const rows = container.querySelectorAll<HTMLElement>(".af-song-list-row");
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain("夜曲");

    await act(async () => { rows[0].click(); });
    expect(mocks.playQueue).toHaveBeenCalledTimes(1);
    expect(mocks.playQueue.mock.calls[0][0]).toHaveLength(1);
    expect(mocks.playQueue.mock.calls[0][0][0].name).toBe("夜曲");

    // 筛选态点头部「播放热门」也应对齐筛选后的 visibleSongs，且 tablist/tabpanel 语义配对
    const playAllBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button"))
      .find((btn) => btn.textContent?.includes("播放热门"))!;
    await act(async () => { playAllBtn.click(); });
    expect(mocks.playQueue).toHaveBeenCalledTimes(2);
    expect(mocks.playQueue.mock.calls[1][0].map((s: MusicInfo) => s.name)).toEqual(["夜曲"]);
    const activeTab = container.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')!;
    const controlsId = activeTab.getAttribute("aria-controls");
    expect(controlsId).toBeTruthy();
    const panel = document.getElementById(controlsId!);
    expect(panel?.getAttribute("role")).toBe("tabpanel");
  });

  it("AlbumDetailView 支持错误重试与曲目实时筛选", async () => {
    mocks.getAlbumDetail
      .mockRejectedValueOnce(new Error("接口超时"))
      .mockResolvedValueOnce({
        info: {
          id: "99", name: "叶惠美", picUrl: "", artist: "周杰伦", artistId: "6452",
          publishTime: 0, trackCount: 2, description: "",
        },
        songs: [
          { id: "10", source: "wy", name: "晴天", singer: "周杰伦", albumName: "叶惠美", interval: 269 },
          { id: "11", source: "wy", name: "以父之名", singer: "周杰伦", albumName: "叶惠美", interval: 342 },
        ],
      });

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={["/album/99"]}>
          <Routes>
            <Route path="/album/:id" element={<AlbumDetailView />} />
          </Routes>
        </MemoryRouter>,
      );
    });

    expect(container.textContent).toContain("接口超时");
    const retryBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button"))
      .find((btn) => btn.textContent === "重试")!;
    await act(async () => { retryBtn.click(); });

    const filterInput = container.querySelector<HTMLInputElement>('input[aria-label="筛选专辑曲目"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(filterInput, "以父");
      filterInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const rows = container.querySelectorAll<HTMLElement>(".af-song-list-row");
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain("以父之名");

    const playAllBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button"))
      .find((btn) => btn.textContent?.includes("播放全部"))!;
    await act(async () => { playAllBtn.click(); });
    expect(mocks.playQueue).toHaveBeenCalledTimes(1);
    expect(mocks.playQueue.mock.calls[0][0].map((s: MusicInfo) => s.name)).toEqual(["以父之名"]);
  });
});
