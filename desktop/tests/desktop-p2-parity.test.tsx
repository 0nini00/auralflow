// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MusicInfo } from "@lx/core";

const mocks = vi.hoisted(() => ({
  httpFetch: vi.fn(),
  getWyCookie: vi.fn<() => Promise<string>>(),
  sendWyWeapi: vi.fn(),
  playQueue: vi.fn(),
  playNext: vi.fn(),
  patchSettings: vi.fn(),
  loadSettings: vi.fn(),
  loadListeningStats: vi.fn(),
  saveListeningStatsMonth: vi.fn(),
  libraryReset: vi.fn(),
  wyAccount: { account: { uid: "1001", nickname: "Tester", avatarUrl: "", vipType: 0 } as null | { uid: string; nickname: string; avatarUrl: string; vipType: number } },
}));

vi.mock("@tauri-apps/plugin-http", () => ({ fetch: mocks.httpFetch }));
vi.mock("@tauri-apps/plugin-shell", () => ({ open: vi.fn(async () => {}) }));
vi.mock("@/services/wyAccountService", () => ({ getWyCookie: mocks.getWyCookie }));
vi.mock("@/services/wyRequest", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/wyRequest")>();
  return { ...actual, sendWyWeapi: mocks.sendWyWeapi };
});
vi.mock("@/stores/wyAccountStore", () => ({
  useWyAccountStore: (selector: (s: typeof mocks.wyAccount) => unknown) => selector(mocks.wyAccount),
}));
vi.mock("@/stores/playerStore", () => {
  const state = { playQueue: mocks.playQueue, playNext: mocks.playNext };
  return {
    usePlayerStore: Object.assign(
      (selector?: (s: typeof state) => unknown) => (selector ? selector(state) : state),
      { getState: () => state },
    ),
  };
});
vi.mock("@/components/SongAddMenuButton", () => ({
  SongAddMenuButton: () => <button type="button" aria-label="添加到歌单">+</button>,
}));
vi.mock("@/components/CustomSourceUpdateModal", () => ({
  openCustomSourceUpdateModal: vi.fn(),
}));
vi.mock("@/components/ui/Toast", () => ({ showToast: vi.fn() }));
vi.mock("@/services/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/stores/customSourceStore", () => ({
  useCustomSourceStore: (selector: (s: { featureEnabled: boolean; featureReady: boolean }) => unknown) =>
    selector({ featureEnabled: true, featureReady: true }),
}));
vi.mock("@lx/tauri-bridge", () => ({
  loadSettings: mocks.loadSettings,
  patchSettings: mocks.patchSettings,
  loadListeningStats: mocks.loadListeningStats,
  saveListeningStatsMonth: mocks.saveListeningStatsMonth,
  libraryReset: mocks.libraryReset,
}));

import { fetchWySimilarSongs, fetchWySongComments, sendWySongComment } from "../src/services/wyCommunityService";
import { SongCommentsModal } from "../src/components/SongCommentsModal";
import { SimilarSongsModal } from "../src/components/SimilarSongsModal";
import { StatsView } from "../src/views/StatsView";
import { SyncSettingsSection } from "../src/views/settings/SyncSettingsSection";
import { SourcesSettingsSection } from "../src/views/settings/SourcesSettingsSection";
import { __resetSettingsStoreForTests, useSettingsStore } from "../src/stores/settingsStore";
import { useListeningStatsStore } from "../src/stores/listeningStatsStore";
import { seedSettings } from "./helpers/settingsFixture";
import type { SourcesSettingsModel } from "../src/views/useSettingsViewModel";

let root: Root;
let container: HTMLDivElement;

const songA: MusicInfo = {
  id: "12345",
  source: "wy",
  name: "稻香",
  singer: "周杰伦",
  albumName: "魔杰座",
  interval: 223,
  picUrl: "https://example.com/a.jpg",
};

beforeEach(() => {
  vi.clearAllMocks();
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  __resetSettingsStoreForTests();
  mocks.wyAccount.account = { uid: "1001", nickname: "Tester", avatarUrl: "", vipType: 0 };
  mocks.getWyCookie.mockResolvedValue("MUSIC_U=token123; __csrf=abc");
  mocks.loadListeningStats.mockResolvedValue({ months: {}, legacy: null });
  mocks.saveListeningStatsMonth.mockResolvedValue(undefined);
  mocks.patchSettings.mockImplementation(async (patch: object) => ({
    ...useSettingsStore.getState().settings,
    ...patch,
  }));
  mocks.loadSettings.mockImplementation(async () => useSettingsStore.getState().settings);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = "";
});

describe("Batch 5 Desktop Parity & UX Polish", () => {
  it("wyCommunityService 正确解析评论、校验登录发评并映射相似歌曲", async () => {
    mocks.httpFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        code: 200,
        total: 42,
        more: true,
        hotComments: [{
          commentId: 1,
          content: "经典前奏",
          time: Date.now() - 120_000,
          likedCount: 999,
          user: { userId: 7, nickname: "乐迷A", avatarUrl: "https://example.com/u1.jpg" },
        }],
        comments: [{
          commentId: 2,
          content: "同意楼上",
          time: Date.now() - 30_000,
          likedCount: 5,
          user: { userId: 8, nickname: "乐迷B", avatarUrl: "" },
          beReplied: [{ user: { nickname: "乐迷A" }, content: "经典前奏" }],
        }],
      }),
    });

    const page = await fetchWySongComments("12345");
    expect(page.total).toBe(42);
    expect(page.more).toBe(true);
    expect(page.hotComments[0].content).toBe("经典前奏");
    expect(page.comments[0].beReplied?.[0]).toEqual({ user: { nickname: "乐迷A" }, content: "经典前奏" });

    mocks.getWyCookie.mockResolvedValueOnce("");
    await expect(sendWySongComment("12345", "好听")).rejects.toThrow("请先登录网易云账号");

    mocks.sendWyWeapi.mockResolvedValueOnce({
      code: 200,
      comment: {
        commentId: 3,
        content: "单曲循环",
        time: Date.now(),
        likedCount: 0,
        user: { userId: 1001, nickname: "Tester", avatarUrl: "" },
      },
    });
    const posted = await sendWySongComment("12345", "单曲循环");
    expect(posted?.content).toBe("单曲循环");
    expect(mocks.sendWyWeapi).toHaveBeenCalledWith(
      "/resource/comments/add",
      { threadId: "R_SO_4_12345", content: "单曲循环" },
      "MUSIC_U=token123; __csrf=abc",
    );

    mocks.sendWyWeapi.mockResolvedValueOnce({
      code: 200,
      songs: [{
        id: 67890,
        name: "七里香",
        artists: [{ name: "周杰伦" }],
        album: { name: "七里香", picUrl: "https://example.com/b.jpg" },
        duration: 299000,
      }],
    });
    const similar = await fetchWySimilarSongs("12345");
    expect(similar).toHaveLength(1);
    expect(similar[0]).toMatchObject({ id: "67890", name: "七里香", singer: "周杰伦", source: "wy" });
  });

  it("SongCommentsModal 支持热门/最新切换与登录后发表评论", async () => {
    mocks.httpFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        code: 200,
        total: 2,
        more: false,
        hotComments: [{
          commentId: 11,
          content: "热评第一条",
          time: Date.now(),
          likedCount: 88,
          user: { userId: 1, nickname: "热评君", avatarUrl: "" },
        }],
        comments: [{
          commentId: 12,
          content: "最新评论内容",
          time: Date.now(),
          likedCount: 1,
          user: { userId: 2, nickname: "路人甲", avatarUrl: "" },
          beReplied: [{ user: { nickname: "热评君" }, content: "热评第一条" }],
        }],
      }),
    });
    mocks.sendWyWeapi.mockResolvedValueOnce({
      code: 200,
      comment: {
        commentId: 13,
        content: "刚发的新评论",
        time: Date.now(),
        likedCount: 0,
        user: { userId: 1001, nickname: "Tester", avatarUrl: "" },
      },
    });

    await act(async () => {
      root.render(<SongCommentsModal open song={songA} onClose={vi.fn()} />);
    });

    expect(document.body.textContent).toContain("热评第一条");

    const tabs = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    await act(async () => { tabs[1].click(); });
    expect(document.body.textContent).toContain("最新评论内容");
    expect(document.body.textContent).toContain("@热评君");

    const textarea = document.body.querySelector<HTMLTextAreaElement>('textarea[aria-label="发表评论"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, "刚发的新评论");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const sendBtn = document.body.querySelector<HTMLButtonElement>(".af-comment-submit")!;
    await act(async () => { sendBtn.click(); });
    expect(document.body.textContent).toContain("刚发的新评论");

    // 竞态验证：发送评论请求挂起期间切换歌曲，迟到响应不得写入新歌评论列表
    let resolveDeferredSubmit!: (value: unknown) => void;
    const deferredSubmit = new Promise((resolve) => { resolveDeferredSubmit = resolve; });
    mocks.sendWyWeapi.mockReturnValueOnce(deferredSubmit);
    mocks.httpFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        code: 200,
        total: 1,
        more: false,
        hotComments: [],
        comments: [{
          commentId: 99,
          content: "歌曲B的原评论",
          time: Date.now(),
          likedCount: 2,
          user: { userId: 9, nickname: "听众B", avatarUrl: "" },
        }],
      }),
    });

    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, "属于歌曲A的迟到评论");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { sendBtn.click(); });

    const songB: MusicInfo = { id: "99999", source: "wy", name: "新歌B", singer: "歌手B", interval: 210 };
    await act(async () => {
      root.render(<SongCommentsModal open song={songB} onClose={vi.fn()} />);
    });
    expect(document.body.textContent).toContain("歌曲B的原评论");

    await act(async () => {
      resolveDeferredSubmit({
        code: 200,
        comment: {
          commentId: 14,
          content: "属于歌曲A的迟到评论",
          time: Date.now(),
          likedCount: 0,
          user: { userId: 1001, nickname: "Tester", avatarUrl: "" },
        },
      });
      await Promise.resolve();
    });
    expect(document.body.textContent).not.toContain("属于歌曲A的迟到评论");
  });

  it("SimilarSongsModal 渲染相似歌曲并支持点击播放与下一首播放", async () => {
    mocks.sendWyWeapi.mockResolvedValueOnce({
      code: 200,
      songs: [
        { id: 201, name: "晴天", artists: [{ name: "周杰伦" }], album: { name: "叶惠美" }, duration: 269000 },
        { id: 202, name: "夜曲", artists: [{ name: "周杰伦" }], album: { name: "十一月的萧邦" }, duration: 226000 },
      ],
    });

    await act(async () => {
      root.render(<SimilarSongsModal open song={songA} onClose={vi.fn()} />);
    });

    const rows = Array.from(document.body.querySelectorAll<HTMLElement>(".af-similar-row"));
    expect(rows).toHaveLength(2);

    await act(async () => { rows[1].click(); });
    expect(mocks.playQueue).toHaveBeenCalledTimes(1);
    expect(mocks.playQueue.mock.calls[0][1]).toBe(1);
    expect(mocks.playQueue.mock.calls[0][0][1].name).toBe("夜曲");

    await act(async () => {
      rows[0].dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 100, clientY: 120 }));
    });
    const nextBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
      .find((btn) => btn.textContent?.includes("下一首播放"))!;
    expect(nextBtn).toBeDefined();
    await act(async () => { nextBtn.click(); });
    expect(mocks.playNext).toHaveBeenCalledTimes(1);
    expect(mocks.playNext.mock.calls[0][0].name).toBe("晴天");
  });

  it("StatsView 支持点击播放 Top 歌曲、点击搜索 Top 歌手及近 7 天筛选", async () => {
    const now = Date.now();
    const oldSong: MusicInfo = { id: "old", source: "wy", name: "老歌", singer: "旧歌手", interval: 200 };
    const recentSong: MusicInfo = { id: "new", source: "wy", name: "新歌", singer: "新歌手", interval: 200 };

    useListeningStatsStore.setState({ loaded: true, error: null });
    useListeningStatsStore.getState().record({
      sessionId: "old-session",
      song: oldSong,
      startedAt: now - 45 * 24 * 60 * 60 * 1000,
      listenedMs: 180_000,
    });
    useListeningStatsStore.getState().record({
      sessionId: "new-session",
      song: recentSong,
      startedAt: now - 2 * 24 * 60 * 60 * 1000,
      listenedMs: 60_000,
    });

    let currentPath = "";
    function LocationProbe() {
      const loc = useLocation();
      currentPath = `${loc.pathname}${loc.search}`;
      return null;
    }

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={["/stats"]}>
          <LocationProbe />
          <StatsView />
        </MemoryRouter>,
      );
    });

    // 切换到「近 7 天」：应仅保留新歌，不含 45 天前的老歌
    const rangeTabs = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    const sevenDayTab = rangeTabs.find((btn) => btn.textContent?.includes("近 7 天"))!;
    await act(async () => { sevenDayTab.click(); });
    expect(container.textContent).toContain("新歌");
    expect(container.textContent).not.toContain("老歌");

    // 点击 Top 歌曲应调用 playQueue
    const trackRow = container.querySelector<HTMLElement>('[aria-label="播放 新歌"]')!;
    await act(async () => { trackRow.click(); });
    expect(mocks.playQueue).toHaveBeenCalledTimes(1);
    expect(mocks.playQueue.mock.calls[0][0][0].id).toBe("new");

    // 点击 Top 歌手应跳转到 /search?q=新歌手
    const artistRow = container.querySelector<HTMLElement>('[aria-label="搜索歌手 新歌手"]')!;
    await act(async () => { artistRow.click(); });
    expect(currentPath).toBe(`/search?q=${encodeURIComponent("新歌手")}`);
  });

  it("SyncSettingsSection 提供显式保存配置按钮，SourcesSettingsSection 提供测试全部按钮", async () => {
    seedSettings({
      webdavUrl: "https://dav.example.com/",
      webdavUsername: "alice",
      webdavPassword: "secret",
      webdavAutoSyncPlaylists: false,
    });

    await act(async () => { root.render(<SyncSettingsSection />); });
    const saveBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button"))
      .find((b) => b.textContent?.includes("保存配置"))!;
    expect(saveBtn.disabled).toBe(true);

    const urlInput = container.querySelector<HTMLInputElement>("input.af-settings-input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(urlInput, "https://dav.example.com/v2");
      urlInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(saveBtn.disabled).toBe(false);
    await act(async () => { saveBtn.click(); });
    expect(mocks.patchSettings).toHaveBeenCalledWith({ webdavUrl: "https://dav.example.com/v2" });

    const testSource = vi.fn(async () => {});
    const sourcesModel: SourcesSettingsModel = {
      featureEnabled: true,
      featureReady: true,
      customSourceFeaturePending: false,
      customSourceFeatureError: "",
      handleCustomSourceFeatureChange: vi.fn(),
      customScriptText: "",
      setCustomScriptText: vi.fn(),
      customSourceStatus: "",
      customSourceAutoCheck: false,
      customSources: [
        { id: "s1", name: "启用源1", description: "", script: "", enabled: true, allowShowUpdateAlert: true, testStatus: "idle", createdAt: 1, updatedAt: 1 },
        { id: "s2", name: "停用源", description: "", script: "", enabled: false, allowShowUpdateAlert: true, testStatus: "idle", createdAt: 1, updatedAt: 1 },
        { id: "s3", name: "启用源2", description: "", script: "", enabled: true, allowShowUpdateAlert: true, testStatus: "idle", createdAt: 1, updatedAt: 1 },
      ],
      removeSource: vi.fn(),
      toggleSource: vi.fn(),
      moveSource: vi.fn(),
      testSource,
      checkSourceUpdate: vi.fn(),
      checkAllUpdates: vi.fn(),
      toggleUpdateAlert: vi.fn(),
      handleCustomSourceAutoCheckToggle: vi.fn(),
      handleImportCustomSourceFile: vi.fn(),
      handleImportCustomSourceText: vi.fn(),
      getUpdateStatusMessage: () => "",
      getTestStatusMessage: () => "",
      getVersionLabel: () => "",
      getCapabilityTitle: () => "",
    };

    await act(async () => { root.render(<SourcesSettingsSection model={sourcesModel} />); });
    const testAllBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button"))
      .find((b) => b.textContent?.includes("测试全部"))!;
    await act(async () => { testAllBtn.click(); });
    expect(testSource.mock.calls.map(([id]) => id)).toEqual(["s1", "s3"]);
  });
});
