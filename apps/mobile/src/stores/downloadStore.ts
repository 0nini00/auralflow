import { create } from "zustand";
import type { MusicInfo } from "@lx/core";
import {
  type DownloadedItem,
  type DownloadCompletion,
  DownloadInterruptedError,
  type DownloadProgressInfo,
  type DownloadQuality,
  cancelAllDownloads,
  cancelDownload,
  clearDownloadedFiles,
  downloadSong,
  getDownloadedFileSize,
  loadDownloads,
  pauseDownload,
  removeDownloadedByPath,
  removeDownloadedFile,
  isDownloadPaused,
  saveDownloads,
} from "@/services/downloadService";
import { buildSongKey } from "@lx/core";
import { usePlaybackSettingsStore } from "@/stores/playbackSettingsStore";
import { hapticSuccess } from "@/services/hapticService";
import { logger } from "@/services/logger";
import { loadDownloadTasks, saveDownloadTasks, type DownloadTaskMetadata } from "@/services/downloadTaskPersistence";
import { createSerialTaskQueue } from "@/utils/serialTaskQueue";

/** 重新导出音质类型，供组件使用 */
export type { DownloadQuality };

export type DownloadSongResult = {
  status: "completed" | "skipped" | "failed" | "cancelled" | "inProgress";
  error?: string;
};

/**
 * 下载管理 Store
 */

/** 进行中的下载项（含排队等待与暂停状态） */
export interface DownloadingItem {
  song: MusicInfo;
  quality: DownloadQuality;
  /** 0 ~ 1 */
  progress: number;
  bytesWritten: number;
  contentLength: number;
  /** 下载速度（字节/秒），进行中实时更新 */
  speed: number;
  /** waiting: 排队未开始 | downloading: 下载中 | paused: 已暂停可继续 */
  status: "waiting" | "downloading" | "paused";
  error?: string;
}

export interface FailedDownloadItem {
  song: MusicInfo;
  quality: DownloadQuality;
  error: string;
  failedAt: number;
  recoveryStatus?: DownloadTaskMetadata["status"];
}

interface DownloadState {
  /** 已下载歌曲列表 */
  downloads: DownloadedItem[];
  /** 当前下载中的歌曲（含进度） */
  downloading: DownloadingItem[];
  /** 最近失败的下载，供歌曲行显示重试入口 */
  failedDownloads: FailedDownloadItem[];
  loading: boolean;
  error: string | null;
}

interface DownloadActions {
  /** 从持久化存储加载已下载列表 */
  loadDownloads: () => Promise<void>;
  /** 触发下载（编排：进入 waiting -> 串行队列下载 -> 落入 downloads） */
  downloadSong: (song: MusicInfo, quality?: DownloadQuality) => Promise<DownloadSongResult>;
  /** 取消某首歌的下载 */
  cancelDownload: (song: MusicInfo, quality?: DownloadQuality) => void;
  /** 暂停某首歌的下载（可继续） */
  pauseDownload: (song: MusicInfo, quality?: DownloadQuality) => void;
  /** 继续已暂停的下载 */
  resumeDownload: (song: MusicInfo, quality?: DownloadQuality) => void;
  /** 新增一条已下载记录 */
  addDownload: (
    song: MusicInfo,
    localPath: string,
    quality?: DownloadQuality,
    warnings?: string[],
    completion?: DownloadCompletion,
    fileSize?: number,
  ) => Promise<void>;
  /** 移除一条已下载记录（只删记录不动文件，重新下载时按文件名约定秒完成） */
  removeDownloadRecord: (song: MusicInfo, quality?: DownloadQuality) => Promise<{ ok: boolean; error?: string }>;
  /** 删除某条已下载记录并连同本地文件一起删除 */
  removeDownload: (song: MusicInfo, quality?: DownloadQuality) => Promise<void>;
  /** 移除失败下载记录（不触碰本地文件） */
  removeFailedDownload: (song: MusicInfo, quality?: DownloadQuality) => void;
  retryFailedDownloads: () => Promise<void>;
  /** 清空所有已下载文件 */
  clearDownloads: () => Promise<void>;
  /** 更新下载进度 */
  downloadProgress: (song: MusicInfo, info: DownloadProgressInfo) => void;
}

type DownloadStore = DownloadState & DownloadActions;

// 此映射只表示 UI 所属尝试；取消和暂停状态由服务中的任务独占。
const downloadAttempts = new Map<string, object>();
const queueDownloadsMutation = createSerialTaskQueue();

/**
 * 下载记录是否已成功读入内存。读盘失败（含内容损坏）时内存里是空列表，
 * 此时任何「增删后整体回写」都会覆盖磁盘上读不出来的真实记录，所以未就绪前拒绝写盘。
 */
let downloadsHydrated = false;
let tasksHydrated = false;
const queueTaskMetadata = createSerialTaskQueue();
// 首次读取期间用户可能取消或重试；这些身份不能被旧磁盘快照重新加回来。
const editedTaskKeys = new Set<string>();

/** 仅在恢复记录提交队列内调用，读取和发布不能与清空交错。 */
async function ensureTaskMetadataLoaded(): Promise<void> {
  if (tasksHydrated) return;
  const tasks = await loadDownloadTasks();
  const state = useDownloadStore.getState();
  const existing = new Set([...state.downloads.map(itemDownloadKey), ...state.downloading.map(item => downloadKey(item.song, item.quality)),
    ...state.failedDownloads.map(failedDownloadKey), ...editedTaskKeys]);
  const recovered = tasks.filter(task => !existing.has(downloadKey(task.song, task.quality))).map(task => ({
    song: task.song, quality: task.quality, failedAt: task.updatedAt, recoveryStatus: task.status,
    error: task.status === "failed" ? "上次下载失败，可重试重新下载" : task.status === "paused"
      ? "上次下载已暂停，可重试重新下载" : "下载已中断，可重试重新下载",
  }));
  useDownloadStore.setState({ failedDownloads: [...state.failedDownloads, ...recovered] });
  tasksHydrated = true;
  editedTaskKeys.clear();
}

function persistTaskMetadata(): Promise<void> {
  return queueTaskMetadata(async () => {
    await ensureTaskMetadataLoaded();
    const state = useDownloadStore.getState();
    const completed = new Set(state.downloads.map(itemDownloadKey));
    const tasks: DownloadTaskMetadata[] = state.downloading.map(item => ({ song: item.song, quality: item.quality,
      status: item.status === "paused" ? "paused" : "pending", updatedAt: Date.now() }));
    const active = new Set(tasks.map(task => downloadKey(task.song, task.quality)));
    tasks.push(...state.failedDownloads.filter(item => !active.has(failedDownloadKey(item)))
      .map(item => ({ song: item.song, quality: item.quality, status: item.recoveryStatus ?? "failed", updatedAt: item.failedAt })));
    await saveDownloadTasks(tasks.filter(task => !completed.has(downloadKey(task.song, task.quality))));
  });
}

function reportTaskPersistenceError(error: unknown): void {
  const message = `保存下载任务失败：${error instanceof Error ? error.message : String(error)}`;
  logger.error("[下载] 任务恢复记录保存失败", error);
  useDownloadStore.setState({ error: message });
}

function saveTaskTransition(): Promise<void> {
  return persistTaskMetadata().catch(reportTaskPersistenceError);
}

/** 只在下载记录提交队列内读取和发布；刷新不能覆盖等待期间刚提交的新记录。 */
async function readCompletedDownloads(): Promise<void> {
  const items = await loadDownloads();
  downloadsHydrated = true;
  useDownloadStore.setState({ downloads: sortByDateDesc(items) });
}

/** 在提交队列内调用；不再递归排队公开加载动作，避免首读与写入相互等待。 */
async function ensureDownloadsLoaded(): Promise<void> {
  if (downloadsHydrated) return;
  try {
    await readCompletedDownloads();
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`下载记录未能读取，已拒绝写入以免覆盖原记录：${reason}`);
  }
}


function normalizeDownloadQuality(quality: unknown): DownloadQuality | undefined {
  return quality === "128k" ||
    quality === "192k" ||
    quality === "320k" ||
    quality === "flac" ||
    quality === "flac24bit"
    ? quality
    : undefined;
}

function downloadKey(song: MusicInfo, quality: DownloadQuality = "320k"): string {
  return `${buildSongKey(song)}:${quality}`;
}

function itemDownloadKey(item: Pick<DownloadedItem, "song" | "quality">): string {
  return downloadKey(item.song, item.quality ?? "320k");
}

function failedDownloadKey(item: Pick<FailedDownloadItem, "song" | "quality">): string {
  return downloadKey(item.song, item.quality);
}

function sortByDateDesc(items: DownloadedItem[]): DownloadedItem[] {
  return [...items].sort((a, b) => b.downloadDate - a.downloadDate);
}

export const useDownloadStore = create<DownloadStore>((set, get) => ({
  downloads: [],
  downloading: [],
  failedDownloads: [],
  loading: false,
  error: null,

  loadDownloads: async () => {
    try {
      set({ loading: true, error: null });
      await queueDownloadsMutation(readCompletedDownloads);
      await queueTaskMetadata(ensureTaskMetadataLoaded);
      set({ loading: false });
    } catch (error) {
      // 不向上抛是这个 action 的既有约定（调用方读 state.error）；但失败必须落盘留证
      logger.error("[下载] 加载下载记录失败", error);
      set({ loading: false, error: error instanceof Error ? error.message : "加载下载记录失败" });
    }
  },

  downloadSong: async (song: MusicInfo, requestedQuality?: DownloadQuality) => {
    const quality = requestedQuality ?? usePlaybackSettingsStore.getState().defaultQuality;
    const key = downloadKey(song, quality);

    // 已下载则跳过
    if (get().downloads.some((item) => itemDownloadKey(item) === key)) {
      return { status: "skipped" };
    }
    // 已在下载中则跳过
    if (get().downloading.some((item) => downloadKey(item.song, item.quality) === key)) {
      return { status: "inProgress" };
    }

    const attempt = {};
    downloadAttempts.set(key, attempt);
    if (!tasksHydrated) editedTaskKeys.add(key);
    const isCurrentAttempt = () => downloadAttempts.get(key) === attempt;

    // 进入 waiting（串行队列排队），等待前序任务完成后自动转 downloading
    set((state) => ({
      downloading: [
        ...state.downloading,
        { song, quality, progress: 0, bytesWritten: 0, contentLength: 0, speed: 0, status: "waiting" },
      ],
      failedDownloads: state.failedDownloads.filter((item) => failedDownloadKey(item) !== key),
      error: null,
    }));

    let fileDownloaded = false;
    try {
      await queueDownloadsMutation(ensureDownloadsLoaded);
      if (!isCurrentAttempt()) return { status: "cancelled" };
      // 首读前内存可能还没有完成记录，入服务队列前必须按已读基线再次去重。
      if (get().downloads.some(item => itemDownloadKey(item) === key)) {
        downloadAttempts.delete(key);
        set(state => ({ downloading: state.downloading.filter(item => downloadKey(item.song, item.quality) !== key) }));
        return { status: "skipped" };
      }
      await persistTaskMetadata();
      if (!isCurrentAttempt()) return { status: "cancelled" };
      let downloadTarget = song;
      if (song.isLocal && !song.url) {
        const { useLocalMusicStore } = await import("@/stores/localMusicStore");
        await useLocalMusicStore.getState().loadLocalSongs();
        const local = useLocalMusicStore.getState().localSongs.find(item => buildSongKey(item) === buildSongKey(song));
        if (!local?.url) throw new Error("本地文件已不在曲库，请重新添加文件后下载");
        downloadTarget = local;
      }
      if (!isCurrentAttempt()) return { status: "cancelled" };
      // 后处理警告经回调带出：音频已落盘成功，这些失败只作为提示，不影响任务的完成判定。
      let enhancerWarnings: string[] = [];
      await downloadSong(
        downloadTarget,
        (info) => {
          if (isCurrentAttempt()) get().downloadProgress({ ...song, quality }, info);
        },
        quality,
        (warnings) => {
          enhancerWarnings = warnings;
        },
        async (localPath, completion, fileSize) => {
          fileDownloaded = true;
          await get().addDownload(downloadTarget, localPath, quality, enhancerWarnings, completion, fileSize);
        },
      );
      if (!isCurrentAttempt()) return { status: "completed" };

      // 记录提交与文件清理仍在服务队列内，旧尝试不能移除同 key 的新任务。
      set((state) => ({
        downloading: state.downloading.filter((item) => downloadKey(item.song, item.quality) !== key),
        failedDownloads: state.failedDownloads.filter((item) => failedDownloadKey(item) !== key),
      }));
      downloadAttempts.delete(key);
      await saveTaskTransition();
      hapticSuccess();
      return { status: "completed" };
    } catch (error) {
      const cause = error instanceof Error ? error.message : fileDownloaded ? "未知错误" : "下载失败";
      const message = fileDownloaded ? `文件已下载，但记录保存失败：${cause}` : cause;
      if (error instanceof DownloadInterruptedError) {
        if (isCurrentAttempt()) {
          if (error.reason === "paused") {
            set((state) => ({
              downloading: state.downloading.map((item) =>
                downloadKey(item.song, item.quality) === key ? { ...item, status: "paused" as const } : item
              ),
            }));
          } else {
            downloadAttempts.delete(key);
            set((state) => ({
              downloading: state.downloading.filter((item) => downloadKey(item.song, item.quality) !== key),
            }));
          }
        }
        if (tasksHydrated) await saveTaskTransition();
        return { status: error.reason === "paused" ? "inProgress" : "cancelled" };
      }
      // 旧任务的真实错误仍需留证，但不得覆盖新任务的 UI。
      logger.warn(`下载失败：${song.name}（${quality}）`, message);
      if (!isCurrentAttempt()) return { status: "failed", error: message };
      downloadAttempts.delete(key);
      // 失败：移出 downloading，并记录错误
      set((state) => ({
        downloading: state.downloading.filter((item) => downloadKey(item.song, item.quality) !== key),
        failedDownloads: [
          { song, quality, error: message, failedAt: Date.now() },
          ...state.failedDownloads.filter((item) => failedDownloadKey(item) !== key),
        ],
        error: message,
      }));
      if (tasksHydrated) await saveTaskTransition();
      return { status: "failed", error: message };
    }
  },

  pauseDownload: (song: MusicInfo, quality?: DownloadQuality) => {
    const targetQuality = quality ?? normalizeDownloadQuality(song.quality);
    if (targetQuality) {
      const key = downloadKey(song, targetQuality);
      if (!pauseDownload(song, targetQuality)) return;
      set((state) => ({
        downloading: state.downloading.map((item) =>
          downloadKey(item.song, item.quality) === key
            ? { ...item, status: "paused" as const }
            : item
        ),
      }));
      void saveTaskTransition();
      return;
    }
    const key = buildSongKey(song);
    get().downloading.forEach((item) => {
      if (buildSongKey(item.song) === key) get().pauseDownload(item.song, item.quality);
    });
  },

  resumeDownload: (song: MusicInfo, quality?: DownloadQuality) => {
    const targetQuality = quality ?? normalizeDownloadQuality(song.quality);
    if (targetQuality) {
      const key = downloadKey(song, targetQuality);
      if (!isDownloadPaused(song, targetQuality)) return;
      // 先把 paused 项移出，再重新入队（downloadSong 会对已存在的 downloading 去重）
      set((state) => ({
        downloading: state.downloading.filter((item) => downloadKey(item.song, item.quality) !== key),
      }));
      void get().downloadSong(song, targetQuality);
      return;
    }
    const key = buildSongKey(song);
    const pausedItems = get().downloading.filter((item) => buildSongKey(item.song) === key && item.status === "paused");
    pausedItems.forEach((item) => get().resumeDownload(item.song, item.quality));
  },

  cancelDownload: (song: MusicInfo, quality?: DownloadQuality) => {
    const targetQuality = quality ?? normalizeDownloadQuality(song.quality);
    if (targetQuality) {
      const key = downloadKey(song, targetQuality);
      if (!tasksHydrated) editedTaskKeys.add(key);
      cancelDownload(song, targetQuality);
      downloadAttempts.delete(key);
      set((state) => ({
        downloading: state.downloading.filter((item) => downloadKey(item.song, item.quality) !== key),
      }));
      void saveTaskTransition();
      return;
    }

    const key = buildSongKey(song);
    cancelDownload(song);
    get().downloading.forEach((item) => {
      if (buildSongKey(item.song) === key) downloadAttempts.delete(downloadKey(item.song, item.quality));
    });
    set((state) => ({
      downloading: state.downloading.filter((item) => buildSongKey(item.song) !== key),
    }));
    void saveTaskTransition();
  },

  addDownload: async (
    song: MusicInfo,
    localPath: string,
    quality: DownloadQuality = "320k",
    warnings: string[] = [],
    completion?: DownloadCompletion,
    knownFileSize?: number,
  ) => {
    const key = downloadKey(song, quality);
    // 0 = 大小未知（列表显示「未知大小」）。取不到大小不影响已落盘的音频，但要留痕。
    let fileSize = knownFileSize && knownFileSize > 0 ? knownFileSize : 0;
    try {
      if (!fileSize) fileSize = await getDownloadedFileSize(localPath);
    } catch (error) {
      logger.warn(`[下载] 读取已下载文件大小失败，记录按未知大小保存：${localPath}`, error);
    }
    const nextItem: DownloadedItem = {
      song: { ...song, quality },
      quality,
      localPath,
      fileSize,
      downloadDate: Date.now(),
      warning: warnings.length > 0 ? warnings.join("；") : undefined,
    };
    await queueDownloadsMutation(async () => {
      await ensureDownloadsLoaded();
      if (completion && !completion.isActive()) return;
      const previousDownloads = get().downloads;
      const nextDownloads = sortByDateDesc([
        nextItem,
        ...previousDownloads.filter((item) => itemDownloadKey(item) !== key),
      ]);
      await saveDownloads(nextDownloads);
      if (completion && !completion.isActive()) {
        // AsyncStorage 写入不能中断；串行锁内回滚，避免覆盖后续任务的记录。
        await saveDownloads(previousDownloads);
        return;
      }
      completion?.commit();
      set({ downloads: nextDownloads });
    });
  },

  removeDownloadRecord: async (song: MusicInfo, quality?: DownloadQuality) => {
    const targetQuality = quality ?? normalizeDownloadQuality(song.quality) ?? "320k";
    const key = downloadKey(song, targetQuality);
    try {
      await queueDownloadsMutation(async () => {
        await ensureDownloadsLoaded();
        const nextDownloads = get().downloads.filter((item) => itemDownloadKey(item) !== key);
        await saveDownloads(nextDownloads);
        set((state) => ({
          downloads: nextDownloads,
          failedDownloads: state.failedDownloads.filter((item) => failedDownloadKey(item) !== key),
          error: null,
        }));
      });
      await saveTaskTransition();
      return { ok: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : "移除下载记录失败";
      set({ error: message });
      return { ok: false, error: message };
    }
  },

  removeDownload: async (song: MusicInfo, quality?: DownloadQuality) => {
    const targetQuality = quality ?? normalizeDownloadQuality(song.quality) ?? "320k";
    const key = downloadKey(song, targetQuality);
    try {
      await queueDownloadsMutation(async () => {
        await ensureDownloadsLoaded();
        const target = get().downloads.find((item) => itemDownloadKey(item) === key);
        const nextDownloads = get().downloads.filter((item) => itemDownloadKey(item) !== key);
        if (target) {
          await removeDownloadedByPath(target.localPath);
        } else {
          await removeDownloadedFile(song, targetQuality);
        }
        await saveDownloads(nextDownloads);
        set((state) => ({
          downloads: nextDownloads,
          failedDownloads: state.failedDownloads.filter((item) => failedDownloadKey(item) !== key),
        }));
      });
      await saveTaskTransition();
    } catch (error) {
      set({ error: error instanceof Error ? error.message : "删除下载失败" });
    }
  },

  removeFailedDownload: (song: MusicInfo, quality?: DownloadQuality) => {
    const targetQuality = quality ?? normalizeDownloadQuality(song.quality);
    if (targetQuality) {
      const key = downloadKey(song, targetQuality);
      set((state) => ({
        failedDownloads: state.failedDownloads.filter((item) => failedDownloadKey(item) !== key),
      }));
      void saveTaskTransition();
      return;
    }

    const key = buildSongKey(song);
    set((state) => ({
      failedDownloads: state.failedDownloads.filter((item) => buildSongKey(item.song) !== key),
    }));
    void saveTaskTransition();
  },

  retryFailedDownloads: async () => {
    const items = [...get().failedDownloads];
    await Promise.all(items.map(item => get().downloadSong(item.song, item.quality)));
  },

  clearDownloads: async () => {
    try {
      // 先中断全部排队与在途任务并等它们收尾（文件清理、记录回滚），再删记录与文件：
      // 否则被中断的任务会在清空之后把半成品或记录落回来。
      await cancelAllDownloads();
      downloadAttempts.clear();
      await queueDownloadsMutation(async () => {
        // 清空是用户明确要求的整体覆盖，不需要先读出旧记录——也是记录损坏后唯一的恢复途径。
        const targets = get().downloads;
        await saveDownloads([]);
        downloadsHydrated = true;
        await clearDownloadedFiles();
        // 用户选择了外部文件夹时记录指向 SAF，私有目录清理不会覆盖它们。
        await Promise.allSettled(targets
          .filter((item) => typeof item.localPath === "string" && item.localPath.startsWith("content://"))
          .map((item) => removeDownloadedByPath(item.localPath)));
        set({ downloads: [] });
      });
      // 恢复读取和清空共用提交队列，即使读取晚于清空开始也不能重新发布旧任务。
      await queueTaskMetadata(async () => {
        await saveDownloadTasks([]);
        tasksHydrated = true;
        editedTaskKeys.clear();
        set({ downloading: [], failedDownloads: [] });
      });
    } catch (error) {
      set({ error: error instanceof Error ? error.message : "清空下载失败" });
    }
  },

  downloadProgress: (song: MusicInfo, info: DownloadProgressInfo) => {
    const quality = normalizeDownloadQuality(song.quality) ?? "320k";
    const key = downloadKey(song, quality);
    set((state) => ({
      downloading: state.downloading.map((item) =>
        downloadKey(item.song, item.quality) === key
          ? {
              ...item,
              progress: info.progress,
              bytesWritten: info.bytesWritten,
              contentLength: info.contentLength,
              speed: info.speed,
              // 首次收到进度回调 → 进入真正下载中
              status: info.progress > 0 ? "downloading" : item.status,
              error: undefined,
            }
          : item
      ),
    }));
  },
}));
