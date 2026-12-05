/**
 * 发现页 / 排行榜页共用的网易云公开数据。
 *
 * 单独开一个 store 而不是各页自己 useState，有两个具体理由：
 *
 * 1. 发现页与排行榜页请求的是同一份榜单清单。各页各拉一次，切页就是两次 /api/toplist，
 *    弱网下还会出现「发现页有封面、排行榜页没有」的不一致。
 * 2. 首页排行榜区块要的是「首个官方榜的前 10 首」，那是一次 100 首的详情请求。用户
 *    在首页与排行榜页之间来回切时，这份数据应当还在（10 分钟 TTL），不然每切一次就
 *    白拉一次整榜。
 *
 * 所有数据都与账号无关：未登录用户进发现页也必须看到内容。因此这里不读 Cookie、
 * 不监听账号变化，也就没有「切账号竞态」这类问题需要防。
 */
import { create } from "zustand";
import type { MusicInfo, PlaylistInfo, WyLeaderboardBoard } from "@lx/core";
import {
  fetchWyLeaderboardBoards,
  fetchWyRecommendedPlaylists,
} from "@/services/wyDiscoverService";
import { getPersonalizedPlaylists } from "@/services/wyAccountService";
import { debugLog } from "@lx/tauri-bridge";
import { getSource } from "@/services/sources/sourceService";

/** 缓存有效期。榜单一天内变不了多少，推荐歌单更慢；10 分钟足够挡住切页抖动。 */
export const DISCOVER_FEED_TTL_MS = 10 * 60 * 1000;
/** 发现页排行榜区块展示的试读首数。 */
const PREVIEW_LIMIT = 10;
const RECOMMENDED_LIMIT = 12;

type SectionStatus = "idle" | "loading" | "ready" | "error";

interface DiscoverFeedState {
  recommended: PlaylistInfo[];
  recommendedStatus: SectionStatus;
  recommendedError: string;

  boards: WyLeaderboardBoard[];
  boardsStatus: SectionStatus;
  boardsError: string;
  /** `/api/toplist` 失败时为 true：榜单仍可点，但没有封面与 TOP3。 */
  boardsDegraded: boolean;

  previewBoardId: string;
  previewBoardName: string;
  previewSongs: MusicInfo[];
  previewStatus: SectionStatus;
  previewError: string;

  fetchedAt: number;
  load: (options?: { force?: boolean }) => Promise<void>;
}

function errorText(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message;
  const text = String(error ?? "").trim();
  return text || fallback;
}

export const useDiscoverFeedStore = create<DiscoverFeedState>((set, get) => {
  // 同一次刷新只发一轮请求：并发调用（发现页与排行榜页同时挂载）共享同一个 Promise。
  let inFlight: Promise<void> | null = null;
  // 代次：强制刷新会让上一轮的结果作废，避免旧响应覆盖新数据。
  let generation = 0;

  const loadPreview = async (board: WyLeaderboardBoard, requestGeneration: number) => {
    set({ previewBoardId: board.id, previewBoardName: board.name });
    const provider = getSource("wy");
    if (!provider?.getPlaylistDetail) {
      set({ previewStatus: "error", previewError: "未找到网易云音源", previewSongs: [] });
      return;
    }
    try {
      const songs = await provider.getPlaylistDetail({
        id: board.id,
        name: board.name,
        author: "网易云音乐",
        source: "wy",
      });
      if (requestGeneration !== generation) return;
      set({
        previewSongs: songs.slice(0, PREVIEW_LIMIT),
        previewStatus: songs.length > 0 ? "ready" : "error",
        previewError: songs.length > 0 ? "" : "这个榜单没有返回歌曲",
      });
    } catch (error) {
      if (requestGeneration !== generation) return;
      set({
        previewSongs: [],
        previewStatus: "error",
        previewError: errorText(error, "榜单试读加载失败"),
      });
    }
  };

  /**
   * 推荐歌单：优先 `personalized/playlist`（服务端按天给一批，客户端不洗牌），
   * 未登录或接口不可用时回退公开的「最新歌单」。
   */
  const loadRecommended = async (): Promise<PlaylistInfo[]> => {
    try {
      const personalized = await getPersonalizedPlaylists(RECOMMENDED_LIMIT);
      debugLog(`[discover] 个性化返回 ${personalized.length} 条`);
      if (personalized.length > 0) {
        return personalized
          .slice(0, RECOMMENDED_LIMIT)
          .map((item) => ({ ...item, source: "wy" as const }));
      }
    } catch (error) {
      // 失败是预期的（未登录 / 风控 / 接口变更）：仍然回退，但不静默——否则
      // 「个性化到底生效没有」在界面上完全看不出来，只能靠这条日志排查。
      debugLog(
        `[discover] 个性化失败：${error instanceof Error ? error.message : String(error)}`,
      );
    }
    try {
      const fallback = await fetchWyRecommendedPlaylists(RECOMMENDED_LIMIT);
      debugLog(`[discover] 公开兜底返回 ${fallback.length} 条`);
      return fallback;
    } catch (error) {
      debugLog(
        `[discover] 公开兜底失败：${error instanceof Error ? error.message : String(error)}`,
      );
      throw error;
    }
  };

  const run = async () => {
    const requestGeneration = ++generation;
    set({
      recommendedStatus: "loading",
      recommendedError: "",
      boardsStatus: "loading",
      boardsError: "",
      previewStatus: "loading",
      previewError: "",
    });

    const recommendedTask = loadRecommended().then((recommended) => {
      if (requestGeneration !== generation) return;
      set({
        recommended,
        recommendedStatus: recommended.length > 0 ? "ready" : "error",
        recommendedError: recommended.length > 0 ? "" : "推荐歌单为空",
      });
    }, (error: unknown) => {
      if (requestGeneration !== generation) return;
      set({
        recommended: [],
        recommendedStatus: "error",
        recommendedError: errorText(error, "推荐歌单加载失败"),
      });
    });

    const boardsTask = fetchWyLeaderboardBoards().then(async ({ boards, degraded }) => {
      if (requestGeneration !== generation) return;
      set({
        boards,
        boardsDegraded: degraded,
        boardsStatus: "ready",
        boardsError: "",
      });
      const firstOfficial = boards.find((board) => board.group === "official");
      if (firstOfficial) await loadPreview(firstOfficial, requestGeneration);
      else set({ previewSongs: [], previewStatus: "idle", previewError: "" });
    }, (error: unknown) => {
      if (requestGeneration !== generation) return;
      set({
        boards: [],
        boardsStatus: "error",
        boardsError: errorText(error, "排行榜加载失败"),
        previewSongs: [], previewStatus: "idle", previewError: "",
      });
    });
    await Promise.all([recommendedTask, boardsTask]);
    if (requestGeneration === generation) set({ fetchedAt: Date.now() });
  };

  return {
    recommended: [],
    recommendedStatus: "idle",
    recommendedError: "",
    boards: [],
    boardsStatus: "idle",
    boardsError: "",
    boardsDegraded: false,
    previewBoardId: "",
    previewBoardName: "",
    previewSongs: [],
    previewStatus: "idle",
    previewError: "",
    fetchedAt: 0,

    load: async (options) => {
      const force = options?.force === true;
      const { fetchedAt, recommendedStatus, boardsStatus } = get();
      const fresh = Date.now() - fetchedAt < DISCOVER_FEED_TTL_MS;
      if (!force && fresh && recommendedStatus !== "error" && boardsStatus !== "error") return;
      if (inFlight) {
        if (!force) return inFlight;
        // force 不复用在途轮：递增代次作废它（迟到结果不再写 store，finally 也不再
        // 清 inFlight），然后起新轮——否则强制刷新按钮在请求在途时静默无响应。
        generation += 1;
      }
      const task = run().finally(() => {
        // 只清自己的轮：被 force 作废的旧轮晚于新轮结束时，不能抹掉新轮的在途标记。
        if (inFlight === task) inFlight = null;
      });
      inFlight = task;
      return task;
    },
  };
});
