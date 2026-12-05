import { create } from "zustand";
import AsyncStorage from "@react-native-async-storage/async-storage";
import type { WyPlaylistInfo } from "../services/wyPlaylistService";
import { getTxPlaylistDetail } from "../services/txPlaylistService";
import {
  buildSongKey,
  canDeleteWyPlaylist,
  dropRemovedSourceEntries,
  mergeWebdavCloudPlaylists,
  mergeWebdavLocalPlaylists,
  scrubSyncedCloudPlaylistRefs,
  type MusicInfo,
} from "@lx/core";
import { useAccountStore } from "./accountStore";
import { logger } from "@/services/logger";
import { LatestRequestGate } from "@/services/latestRequestGate";
import { isOwnedWyPlaylist } from "@/services/wyPlaylistOwnership";
import { createSerialTaskQueue } from "@/utils/serialTaskQueue";
import type { CreateLocalPlaylistInput, CreateLocalPlaylistWithSongInput, CreateLocalPlaylistWithSongsInput, LocalPlaylist } from "../services/localPlaylistModel";
import {
  addSongsToLocalPlaylist as addSongsToLocalPlaylistModel,
  addSongToLocalPlaylist as addSongToLocalPlaylistModel,
  createLocalPlaylist as createLocalPlaylistModel,
  createLocalPlaylistWithSongs as createLocalPlaylistWithSongsModel,
  createLocalPlaylistWithSong as createLocalPlaylistWithSongModel,
  deleteLocalPlaylist as deleteLocalPlaylistModel,
  duplicateLocalPlaylist as duplicateLocalPlaylistModel,
  type DuplicateLocalPlaylistOptions,
  removeSongFromLocalPlaylist as removeSongFromLocalPlaylistModel,
  removeSongsFromLocalPlaylist as removeSongsFromLocalPlaylistModel,
  renameLocalPlaylist as renameLocalPlaylistModel,
  updateLocalPlaylistInfo as updateLocalPlaylistInfoModel,
  type UpdateLocalPlaylistInfoInput,
} from "../services/localPlaylistModel";
import {
  addPlaylistTracks,
  getUserPlaylists,
  getPlaylistDetail,
  removePlaylistTracks,
  subscribePlaylist,
  createWyPlaylist as createWyPlaylistApi,
  updateWyPlaylistInfo as updateWyPlaylistInfoApi,
  deleteWyPlaylist as deleteWyPlaylistApi,
} from "../services/wyPlaylistService";

export interface PlaylistState {
  playlists: WyPlaylistInfo[];
  playlistsLoading: boolean;
  playlistsError: string | null;
  currentPlaylist: WyPlaylistInfo | null;
  currentPlaylistSongs: MusicInfo[];
  localPlaylists: LocalPlaylist[];
  loading: boolean;
  error: string | null;
}

export type FetchPlaylistsResult = { ok: true } | { ok: false; error: string };

interface PlaylistActions {
  fetchPlaylists: (userId: string) => Promise<FetchPlaylistsResult>;
  /** 新建网易云自建歌单成功后刷新歌单列表。 */
  createWyPlaylist: (name: string, description?: string) => Promise<void>;
  /** 编辑网易云自建歌单（名称/简介），成功后更新本地歌单缓存。 */
  updateWyPlaylistInfo: (playlistId: string, changes: { name?: string; description?: string }) => Promise<void>;
  /** 删除网易云自建歌单。 */
  deleteWyPlaylist: (playlistId: string) => Promise<void>;
  fetchPlaylistDetail: (playlistId: string, source?: WyPlaylistInfo["source"], playlist?: WyPlaylistInfo) => Promise<void>;
  setWyPlaylistSubscribed: (
    userId: string,
    playlist: Pick<WyPlaylistInfo, "id">,
    subscribed: boolean,
  ) => Promise<void>;
  clearPlaylists: () => void;
  loadLocalPlaylists: () => Promise<void>;
  createLocalPlaylist: (input: CreateLocalPlaylistInput) => Promise<void>;
  createLocalPlaylistWithSong: (input: CreateLocalPlaylistWithSongInput) => Promise<void>;
  createLocalPlaylistWithSongs: (input: CreateLocalPlaylistWithSongsInput) => Promise<void>;
  replaceLocalPlaylists: (localPlaylists: LocalPlaylist[]) => Promise<void>;
  duplicateLocalPlaylist: (playlistId: string, options?: DuplicateLocalPlaylistOptions) => Promise<LocalPlaylist>;
  updateLocalPlaylistInfo: (playlistId: string, input: UpdateLocalPlaylistInfoInput) => Promise<void>;
  renameLocalPlaylist: (playlistId: string, name: string, now?: number) => Promise<void>;
  deleteLocalPlaylist: (playlistId: string) => Promise<void>;
  addSongToLocalPlaylist: (playlistId: string, song: MusicInfo, now?: number) => Promise<void>;
  addSongsToLocalPlaylist: (playlistId: string, songs: MusicInfo[]) => Promise<{ addedCount: number; skippedCount: number }>;
  addSongToWyPlaylist: (playlistId: string, song: MusicInfo) => Promise<void>;
  removeSongFromWyPlaylist: (playlistId: string, song: MusicInfo) => Promise<void>;
  removeSongFromLocalPlaylist: (playlistId: string, song: Pick<MusicInfo, "source" | "id">, now?: number) => Promise<void>;
  removeSongsFromLocalPlaylist: (playlistId: string, songs: Array<Pick<MusicInfo, "source" | "id">>, now?: number) => Promise<void>;
  /** WebDAV 同步覆盖：替换云端歌单列表（收藏在 favoritesStore、本地歌单单独替换）。 */
  replaceAllFromSync: (playlists: WyPlaylistInfo[]) => void;
  /** WebDAV 同步合并：云端歌单/本地歌单与远端合并（不丢本地独有项）。 */
  mergeFromSync: (input: {
    cloudPlaylists: WyPlaylistInfo[];
    localPlaylists: LocalPlaylist[];
  }) => Promise<void>;
}

const LOCAL_PLAYLISTS_KEY = "auralflow.mobile.localPlaylists";

async function persistLocalPlaylists(localPlaylists: LocalPlaylist[]): Promise<void> {
  await AsyncStorage.setItem(LOCAL_PLAYLISTS_KEY, JSON.stringify(localPlaylists));
}

const LOCAL_PLAYLISTS_SCRUB_BACKUP_KEY = "auralflow.mobile.localPlaylists.scrub-backup";

/** 把被清理掉的条目先备份再丢弃：这是数据修复，但绝不能表现为静默销毁。 */
async function backupScrubbedLocalPlaylists(dropped: LocalPlaylist[]): Promise<void> {
  try {
    const raw = await AsyncStorage.getItem(LOCAL_PLAYLISTS_SCRUB_BACKUP_KEY);
    const previous = raw ? ((JSON.parse(raw) as { dropped?: LocalPlaylist[] }).dropped ?? []) : [];
    await AsyncStorage.setItem(
      LOCAL_PLAYLISTS_SCRUB_BACKUP_KEY,
      JSON.stringify({ savedAt: Date.now(), dropped: [...previous, ...dropped] }),
    );
  } catch (error) {
    // 备份失败不阻断清理：被剔除的条目本地均为 0 首（纯引用），没有用户数据可丢
    logger.warn("[歌单] 备份被清理的本地歌单失败（清理仍会继续）", error);
  }
}

/**
 * 清理被误物化成本地歌单的云端歌单引用。
 *
 * 成因：旧版移动端按 `source === "local"` 归类（不看 id），而旧版桌面端把云端歌单引用以
 * `source:"local"` + 纯数字 id 上传，于是这批引用被物化成本地歌单并落盘。归类守卫修好后
 * **已落盘的那批不会自己消失**，合并又「不丢本地独有项」，于是永久留存并每次同步再传回
 * 云端（与桌面端的清洗形成乒乓）。判定规则在 `@lx/core`，两端共用。
 *
 * 未发生清理时原样返回入参，调用方据此跳过多余的写盘。
 */
async function scrubLocalPlaylists(localPlaylists: LocalPlaylist[]): Promise<LocalPlaylist[]> {
  const { kept, dropped, suspicious } = scrubSyncedCloudPlaylistRefs(localPlaylists);

  if (suspicious.length > 0) {
    logger.warn(
      "[歌单] 检测到疑似同步污染的本地歌单（纯数字 id 但含歌曲），已保留未删除：",
      suspicious.map((playlist) => playlist.name),
    );
  }

  // 顺手清掉歌单里来源已被移除的歌曲（本版整体下线了 B 站）：歌单保留，只清点不动的行。
  let removedSongs = 0;
  const stripped = kept.map((playlist) => {
    const result = dropRemovedSourceEntries(playlist.songs ?? []);
    if (result.dropped.length === 0) return playlist;
    removedSongs += result.dropped.length;
    return { ...playlist, songs: result.kept };
  });
  if (removedSongs > 0) {
    logger.warn(`[歌单] 已清理 ${removedSongs} 首来源已下线的歌曲`);
  }

  if (dropped.length === 0) {
    // 没有歌单被剔除时，只有确实清掉了歌曲才需要写盘
    return removedSongs > 0 ? stripped : localPlaylists;
  }

  await backupScrubbedLocalPlaylists(dropped);
  logger.warn(
    `[歌单] 已清理 ${dropped.length} 个被 WebDAV 同步误导入的云端歌单（本地为 0 首）：` +
      `${dropped.map((playlist) => playlist.name).join("、")}。` +
      `原始数据已备份到 AsyncStorage:${LOCAL_PLAYLISTS_SCRUB_BACKUP_KEY}`,
  );
  return stripped;
}

function parseLocalPlaylists(raw: string | null): LocalPlaylist[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) throw new Error("本地歌单数据格式错误");
    return parsed as LocalPlaylist[];
  } catch (error) {
    throw error instanceof Error ? error : new Error("本地歌单数据格式错误");
  }
}

type PlaylistStore = PlaylistState & PlaylistActions;

const playlistDetailRequestGate = new LatestRequestGate();

export const usePlaylistStore = create<PlaylistStore>((set, get) => {
  const enqueue = createSerialTaskQueue();
  const playlistListRequestGate = new LatestRequestGate();
  let detailTarget: { id: string; source: string } | null = null;
  let hydrated = false;

  function requirePlaylistAccount(userId?: string): () => void {
    const { isLoggedIn, user } = useAccountStore.getState();
    if (!isLoggedIn || !user || (userId !== undefined && user.userId !== userId)) {
      throw new Error("网易云账号已变更，请重新加载歌单");
    }
    return () => {
      const current = useAccountStore.getState();
      if (!current.isLoggedIn || current.user?.userId !== user.userId) {
        throw new Error("网易云账号已变更，请重新加载歌单");
      }
    };
  }

  function removeWyPlaylistReference(playlistId: string): void {
    playlistListRequestGate.invalidate();
    const state = get();
    const isCurrent = state.currentPlaylist?.source === "wy" && state.currentPlaylist.id === playlistId;
    const isPending = detailTarget?.source === "wy" && detailTarget.id === playlistId;
    if (isPending) {
      playlistDetailRequestGate.invalidate();
      detailTarget = null;
    }
    set({
      playlists: state.playlists.filter((playlist) => !(playlist.source === "wy" && playlist.id === playlistId)),
      playlistsLoading: false,
      playlistsError: null,
      ...(isCurrent || isPending ? { currentPlaylist: null, currentPlaylistSongs: [], loading: false, error: null } : {}),
    });
  }

  async function hydrateLocalPlaylists(): Promise<void> {
    if (hydrated) return;
    const loaded = parseLocalPlaylists(await AsyncStorage.getItem(LOCAL_PLAYLISTS_KEY));
    const localPlaylists = await scrubLocalPlaylists(loaded);
    if (localPlaylists !== loaded) await persistLocalPlaylists(localPlaylists);
    set({ localPlaylists, error: null });
    hydrated = true;
  }

  function withLocalPlaylists<T>(operation: () => Promise<T>): Promise<T> {
    return enqueue(async () => {
      try {
        await hydrateLocalPlaylists();
        return await operation();
      } catch (error) {
        set({ error: error instanceof Error ? error.message : "本地歌单操作失败" });
        throw error;
      }
    });
  }

  function commitLocalPlaylists(update: (current: LocalPlaylist[]) => LocalPlaylist[]): Promise<void> {
    return withLocalPlaylists(async () => {
      const localPlaylists = update(get().localPlaylists);
      await persistLocalPlaylists(localPlaylists);
      set({ localPlaylists, error: null });
    });
  }

  return ({
  playlists: [],
  playlistsLoading: false,
  playlistsError: null,
  currentPlaylist: null,
  currentPlaylistSongs: [],
  localPlaylists: [],
  loading: false,
  error: null,

  fetchPlaylists: async (userId: string) => {
    const matchesAccount = () => {
      const account = useAccountStore.getState();
      return account.isLoggedIn && account.user?.userId === userId;
    };
    if (!matchesAccount()) return { ok: false, error: "网易云账号已变更，请重新加载歌单" };
    const requestId = playlistListRequestGate.begin();
    const isCurrent = () => playlistListRequestGate.isCurrent(requestId) && matchesAccount();
    // 写入基线：用于检测网络等待期间 mergeFromSync 是否改过列表
    const baseline = get().playlists;
    set({ playlistsLoading: true, playlistsError: null });
    try {
      const playlists = await getUserPlaylists(userId);
      if (!isCurrent()) return { ok: false, error: "歌单请求已失效，请重试" };
      // 网络等待不能入队，但列表写入必须与 mergeFromSync 共用串行边界：
      // fetch 的写入在网络返回后才入队，合并可能已先执行，整体 set 会把合并结果覆盖掉。
      // 期间列表被同步改过（引用变化）时改为按 id 合并，两侧数据都不丢。
      await enqueue(async () => {
        if (!isCurrent()) return;
        const current = get().playlists;
        set({ playlists: current === baseline ? playlists : mergeWebdavCloudPlaylists(current, playlists) });
      });
      return { ok: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : "获取歌单失败";
      if (isCurrent()) set({ playlistsError: message });
      return { ok: false, error: message };
    } finally {
      if (playlistListRequestGate.isCurrent(requestId)) set({ playlistsLoading: false });
    }
  },

  createWyPlaylist: async (name, description) => {
    set({ playlistsLoading: true, playlistsError: null });
    try {
      await createWyPlaylistApi(name, { description });
      const { user } = useAccountStore.getState();
      if (user) {
        const playlists = await getUserPlaylists(user.userId);
        set({ playlists, playlistsLoading: false });
      } else {
        set({ playlistsLoading: false });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "创建歌单失败";
      set({ playlistsError: message, playlistsLoading: false });
      throw error;
    }
  },

  updateWyPlaylistInfo: async (playlistId, changes) => {
    set({ playlistsLoading: true, playlistsError: null });
    try {
      await updateWyPlaylistInfoApi(playlistId, changes);
      // 成功后本地乐观更新缓存字段。
      set((state) => ({
        playlistsLoading: false,
        playlistsError: null,
        playlists: state.playlists.map((pl) =>
          pl.id === playlistId && pl.source === "wy"
            ? {
                ...pl,
                name: changes.name !== undefined ? changes.name : pl.name,
                desc: changes.description !== undefined ? changes.description : pl.desc,
              }
            : pl,
        ),
      }));
    } catch (error) {
      const message = error instanceof Error ? error.message : "编辑歌单失败";
      set({ playlistsError: message, playlistsLoading: false });
      throw error;
    }
  },

  deleteWyPlaylist: async (playlistId) => {
    const assertAccount = requirePlaylistAccount();
    const target = get().playlists.find((playlist) => playlist.source === "wy" && playlist.id === playlistId);
    if (!target || !canDeleteWyPlaylist(target, useAccountStore.getState().user?.userId)) {
      throw new Error("只能删除当前账号创建的普通网易云歌单");
    }
    await deleteWyPlaylistApi(playlistId);
    assertAccount();
    removeWyPlaylistReference(playlistId);
  },

  fetchPlaylistDetail: async (playlistId, source = "wy", inputPlaylist) => {
    const requestId = playlistDetailRequestGate.begin();
    detailTarget = { id: playlistId, source };
    set({ loading: true, error: null });
    // 切换到不同歌单时先清空上一份详情：currentPlaylistSongs 是全局单槽，
    // 不清的话慢网下新歌单的页面会先滚出上一份歌单的完整歌曲列表，
    // 拉取失败时错误态下面也仍挂着旧歌单。同一歌单刷新（下拉）保留旧数据防闪空。
    const prev = get();
    const isSamePlaylist =
      prev.currentPlaylist != null &&
      String(prev.currentPlaylist.id) === String(playlistId) &&
      (prev.currentPlaylist.source ?? "wy") === source;
    if (!isSamePlaylist) {
      set({ currentPlaylist: null, currentPlaylistSongs: [] });
    }
    try {
      const { playlists } = get();
      const playlist = inputPlaylist || playlists.find((p) => p.id === playlistId && p.source === source) || null;
      const songs = source === "tx" && playlist
        ? await getTxPlaylistDetail(playlist)
        : await getPlaylistDetail(playlistId);
      if (!playlistDetailRequestGate.isCurrent(requestId)) return;
      set({
        currentPlaylist: playlist,
        currentPlaylistSongs: songs,
        loading: false,
      });
    } catch (error) {
      if (!playlistDetailRequestGate.isCurrent(requestId)) return;
      const message = error instanceof Error ? error.message : "获取歌单详情失败";
      set({ error: message, loading: false });
    }
  },

  setWyPlaylistSubscribed: async (userId, playlist, subscribed) => {
    const assertAccount = requirePlaylistAccount(userId);
    const existing = get().playlists.find((item) => item.id === playlist.id && item.source === "wy");
    if (!subscribed && existing?.subscribed === false) {
      throw new Error("自建歌单不能取消收藏");
    }

    await subscribePlaylist(playlist.id, subscribed);
    assertAccount();
    if (!subscribed) {
      removeWyPlaylistReference(playlist.id);
      return;
    }

    const result = await get().fetchPlaylists(userId);
    if (!result.ok) {
      throw new Error(`歌单已收藏，但列表刷新失败：${result.error}`);
    }
  },

  clearPlaylists: () => {
    playlistListRequestGate.invalidate();
    playlistDetailRequestGate.invalidate();
    detailTarget = null;
    set({
      playlists: [],
      playlistsLoading: false,
      playlistsError: null,
      currentPlaylist: null,
      currentPlaylistSongs: [],
      loading: false,
    });
  },


  loadLocalPlaylists: () => withLocalPlaylists(async () => undefined),


  createLocalPlaylist: (input) => commitLocalPlaylists((current) => createLocalPlaylistModel(current, input)),

  createLocalPlaylistWithSong: (input) => commitLocalPlaylists((current) => createLocalPlaylistWithSongModel(current, input)),

  createLocalPlaylistWithSongs: (input) => commitLocalPlaylists((current) => createLocalPlaylistWithSongsModel(current, input)),

  replaceLocalPlaylists: (localPlaylists) => commitLocalPlaylists(() => localPlaylists),

  duplicateLocalPlaylist: (playlistId, options) => withLocalPlaylists(async () => {
    const localPlaylists = duplicateLocalPlaylistModel(get().localPlaylists, playlistId, options);
    const duplicated = localPlaylists[localPlaylists.length - 1];
    if (!duplicated) throw new Error("歌单不存在");
    await persistLocalPlaylists(localPlaylists);
    set({ localPlaylists, error: null });
    return duplicated;
  }),

  updateLocalPlaylistInfo: (playlistId, input) => commitLocalPlaylists((current) => updateLocalPlaylistInfoModel(current, playlistId, input)),

  renameLocalPlaylist: (playlistId, name, now) => commitLocalPlaylists((current) => renameLocalPlaylistModel(current, playlistId, name, now)),

  deleteLocalPlaylist: (playlistId) => commitLocalPlaylists((current) => deleteLocalPlaylistModel(current, playlistId)),

  addSongToLocalPlaylist: (playlistId, song, now) => commitLocalPlaylists((current) => addSongToLocalPlaylistModel(current, playlistId, song, now)),

  addSongsToLocalPlaylist: (playlistId, songs) => withLocalPlaylists(async () => {
    const result = addSongsToLocalPlaylistModel(get().localPlaylists, playlistId, songs);
    await persistLocalPlaylists(result.playlists);
    set({ localPlaylists: result.playlists, error: null });
    return { addedCount: result.addedCount, skippedCount: result.skippedCount };
  }),

  addSongToWyPlaylist: async (playlistId, song) => {
    if (song.source !== "wy") {
      throw new Error("当前只支持添加网易云歌曲到网易云歌单");
    }

    const target = get().playlists.find((playlist) => playlist.id === playlistId && playlist.source === "wy");
    if (!target) {
      throw new Error("网易云歌单不存在");
    }
    const account = useAccountStore.getState();
    if (!isOwnedWyPlaylist(target, account.isLoggedIn ? account.user?.userId : undefined)) {
      throw new Error("只能向当前账号创建的网易云歌单添加歌曲");
    }

    // 加歌失败由弹窗展示，详情页用共享 error 决定是否显示曲目。
    await addPlaylistTracks(playlistId, [String(song.id)]);
    const key = buildSongKey(song);
    const { currentPlaylist, currentPlaylistSongs } = get();
    const shouldUpdateCurrentSongs = currentPlaylist?.source === "wy" && currentPlaylist.id === playlistId;
    const hasSongInCurrent = currentPlaylistSongs.some((item) => buildSongKey(item) === key);

    set({
      playlists: get().playlists.map((playlist) =>
        playlist.id === playlistId && playlist.source === "wy"
          ? { ...playlist, trackCount: (playlist.trackCount ?? 0) + 1 }
          : playlist,
      ),
      currentPlaylist: currentPlaylist && currentPlaylist.source === "wy" && currentPlaylist.id === playlistId
        ? { ...currentPlaylist, trackCount: (currentPlaylist.trackCount ?? 0) + 1 }
        : currentPlaylist,
      currentPlaylistSongs: shouldUpdateCurrentSongs && !hasSongInCurrent
        ? [song, ...currentPlaylistSongs]
        : currentPlaylistSongs,
      error: null,
    });
  },

  removeSongFromWyPlaylist: async (playlistId, song) => {
    try {
      if (song.source !== "wy") {
        throw new Error("当前只支持从网易云歌单删除网易云歌曲");
      }

      const target = get().playlists.find((playlist) => playlist.id === playlistId && playlist.source === "wy");
      if (!target) {
        throw new Error("网易云歌单不存在");
      }
      const account = useAccountStore.getState();
      if (!isOwnedWyPlaylist(target, account.isLoggedIn ? account.user?.userId : undefined)) {
        throw new Error("只能从当前账号创建的网易云歌单删除歌曲");
      }

      await removePlaylistTracks(playlistId, [String(song.id)]);
      const key = buildSongKey(song);
      const { currentPlaylist, currentPlaylistSongs } = get();
      const shouldUpdateCurrentSongs = currentPlaylist?.source === "wy" && currentPlaylist.id === playlistId;

      set({
        playlists: get().playlists.map((playlist) =>
          playlist.id === playlistId && playlist.source === "wy"
            ? { ...playlist, trackCount: Math.max(0, (playlist.trackCount ?? 0) - 1) }
            : playlist,
        ),
        currentPlaylist: currentPlaylist && currentPlaylist.source === "wy" && currentPlaylist.id === playlistId
          ? { ...currentPlaylist, trackCount: Math.max(0, (currentPlaylist.trackCount ?? 0) - 1) }
          : currentPlaylist,
        currentPlaylistSongs: shouldUpdateCurrentSongs
          ? currentPlaylistSongs.filter((item) => buildSongKey(item) !== key)
          : currentPlaylistSongs,
        error: null,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "从网易云歌单删除歌曲失败";
      set({ error: message });
      throw error;
    }
  },

  removeSongFromLocalPlaylist: (playlistId, song, now) => commitLocalPlaylists((current) => removeSongFromLocalPlaylistModel(current, playlistId, song, now)),

  removeSongsFromLocalPlaylist: (playlistId, songs, now) => commitLocalPlaylists((current) => removeSongsFromLocalPlaylistModel(current, playlistId, songs, now)),
  mergeFromSync: ({ cloudPlaylists, localPlaylists }) => withLocalPlaylists(async () => {
    const current = get();
    const mergedLocal = mergeWebdavLocalPlaylists(current.localPlaylists, localPlaylists);
    // 合并规则是「不丢本地独有项」，所以历史污染会一直活下来 —— 每次合并后都清一遍
    const scrubbedLocal = await scrubLocalPlaylists(mergedLocal);
    await persistLocalPlaylists(scrubbedLocal);
    set({
      playlists: mergeWebdavCloudPlaylists(get().playlists, cloudPlaylists),
      localPlaylists: scrubbedLocal,
      error: null,
    });
  }),
  replaceAllFromSync: (playlists) => {
    // 同步整体覆盖歌单列表后，在途的详情请求已失去归属对象：
    // 不失效的话慢请求返回会把已清除的旧详情重新写回（与 removeWyPlaylistReference 同一语义）。
    playlistListRequestGate.invalidate();
    playlistDetailRequestGate.invalidate();
    detailTarget = null;
    set({
      playlists,
      currentPlaylist: null,
      currentPlaylistSongs: [],
    });
  },
  });
});


