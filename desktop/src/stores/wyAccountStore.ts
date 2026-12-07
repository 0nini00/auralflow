import { create } from "zustand";
import { updateSettings } from "@/stores/settingsStore";
import { logger } from "@/services/logger";
import type { MusicInfo } from "@lx/core";
import { setVipOfficialFirst } from "@/services/playback/officialPriority";
import { WyAuthExpiredError, canDeleteWyPlaylist } from "@lx/core";
import {
  setWyCookie,
  getWyCookie,
  checkAccount,
  getUserPlaylists,
  getPlaylistDetail,
  addPlaylistTracks,
  removePlaylistTracks,
  subscribePlaylist,
  deleteWyPlaylist,
  getWyTrackId,
  type AccountInfo,
  type WyPlaylistInfo,
} from "@/services/wyAccountService";

interface WyAccountState {
  account: AccountInfo | null;
  playlists: WyPlaylistInfo[];
  isLoading: boolean;
  isLoaded: boolean;
  error: string;

  load: (cookieStr?: string) => Promise<void>;
  logout: () => Promise<void>;
  getPlaylistSongs: (id: string) => Promise<MusicInfo[]>;
  preloadPlaylistSongs: (id: string) => void;
  /** 刷新网易云歌单列表 */
  refreshPlaylists: () => Promise<void>;
  /** 强制刷新某个网易云歌单：清缓存并重新拉取详情 */
  refreshPlaylistSongs: (id: string) => Promise<MusicInfo[]>;

  /** 把 wy 歌曲加入自建歌单（非 wy 歌曲会被忽略并报错） */
  addTracks: (playlistId: string, songs: MusicInfo[]) => Promise<void>;
  /** 从自建歌单移除歌曲 */
  removeTracks: (playlistId: string, songs: MusicInfo[]) => Promise<void>;
  /** 收藏 / 取消收藏一个歌单。subscribe=false 时若是自建歌单会拒绝 */
  setSubscribed: (playlistId: string, subscribe: boolean) => Promise<void>;
  /** 删除当前账号创建的普通歌单，成功后移除列表项并清缓存。 */
  deletePlaylist: (playlistId: string) => Promise<void>;
}

function createAccountGeneration() {
  return {
    playlistListRevision: 0,
    playlistCache: new Map<string, MusicInfo[]>(),
    playlistRequestCache: new Map<string, Promise<MusicInfo[]>>(),
  };
}

// 世代由对象身份标识；相同 uid 退出后重新登录也不能复用上一会话。
let accountGeneration = createAccountGeneration();

function beginAccountGeneration() {
  accountGeneration = createAccountGeneration();
  return accountGeneration;
}

function clearPlaylistCaches(generation: ReturnType<typeof createAccountGeneration>) {
  generation.playlistCache.clear();
  generation.playlistRequestCache.clear();
}

function removeAccountPlaylist(playlistId: string, generation: ReturnType<typeof createAccountGeneration>) {
  if (generation !== accountGeneration) {
    throw new Error("网易云账号已变更，请重新加载歌单");
  }
  // 成功移除后，先前发出的整表读取不能恢复旧歌单或结束新的刷新。
  generation.playlistListRevision += 1;
  generation.playlistCache.delete(playlistId);
  generation.playlistRequestCache.delete(playlistId);
  useWyAccountStore.setState((state) => ({
    playlists: state.playlists.filter((playlist) => playlist.id !== playlistId),
    isLoading: false,
    isLoaded: true,
    error: "",
  }));
}

function fetchAndCachePlaylistSongs(id: string, force = false): Promise<MusicInfo[]> {
  const generation = accountGeneration;
  const { playlistCache, playlistRequestCache } = generation;
  if (!force) {
    const cached = playlistCache.get(id);
    if (cached) return Promise.resolve(cached);

    const pending = playlistRequestCache.get(id);
    if (pending) return pending;
  } else {
    playlistCache.delete(id);
    playlistRequestCache.delete(id);
  }

  const followCurrentRequest = (): Promise<MusicInfo[]> => {
    const current = playlistRequestCache.get(id);
    if (current) return current;
    const cached = playlistCache.get(id);
    if (cached) return Promise.resolve(cached);
    // 没有可用的新快照时明确失效，不返回旧曲目，也不隐式重试已经失败的新请求。
    return Promise.reject(new Error("网易云歌单请求已失效，请重新加载"));
  };

  let request: Promise<MusicInfo[]>;
  request = getPlaylistDetail(id)
    .then((songs) => {
      if (generation === accountGeneration) {
        if (playlistRequestCache.get(id) !== request) return followCurrentRequest();
        playlistCache.set(id, songs);
      }
      return songs;
    }, (error) => {
      if (generation === accountGeneration && playlistRequestCache.get(id) !== request) {
        return followCurrentRequest();
      }
      throw error;
    })
    .finally(() => {
      if (playlistRequestCache.get(id) === request) {
        playlistRequestCache.delete(id);
      }
    });

  playlistRequestCache.set(id, request);
  return request;
}

function extractWyTrackIds(songs: MusicInfo[]): string[] {
  const ids: string[] = [];
  for (const song of songs) {
    const id = getWyTrackId(song);
    if (id) ids.push(id);
  }
  return ids;
}

function publishPlaylistTracks(
  playlistId: string,
  trackIds: string[],
  additions: MusicInfo[],
  generation: ReturnType<typeof createAccountGeneration>,
): void {
  if (generation !== accountGeneration) return;
  generation.playlistListRevision += 1;
  generation.playlistRequestCache.delete(playlistId);
  const cached = generation.playlistCache.get(playlistId);
  if (cached) {
    const knownSongs = new Map<string, MusicInfo>();
    for (const song of [...cached, ...additions]) {
      const id = getWyTrackId(song);
      if (id) knownSongs.set(id, song);
    }
    generation.playlistCache.set(playlistId, trackIds.flatMap((id) => {
      const song = knownSongs.get(id);
      return song ? [song] : [];
    }));
  }
  useWyAccountStore.setState((state) => ({
    playlists: state.playlists.map((playlist) => playlist.id === playlistId
      ? { ...playlist, trackCount: trackIds.length } : playlist),
    isLoading: false,
    isLoaded: true,
    error: "",
  }));
}

export const useWyAccountStore = create<WyAccountState>((set, get) => ({
  account: null,
  playlists: [],
  isLoading: false,
  isLoaded: false,
  error: "",

  load: async (cookieStr) => {
    // 在任何 await 之前隔离旧请求，同时撤下与待验证 Cookie 不再匹配的身份和列表。
    const generation = beginAccountGeneration();
    // 账号还没验完就先关掉会员直连：上一会话的会员状态不能沿用（可能是换号 / 过期）。
    setVipOfficialFirst(false);
    set({ account: null, playlists: [], isLoading: true, error: "" });
    try {
      const cookie = cookieStr ?? (await getWyCookie());
      if (generation !== accountGeneration) return;
      if (!cookie) {
        set({ isLoaded: true, isLoading: false, playlists: [], account: null, error: "" });
        return;
      }

      setWyCookie(cookie);

      // 先校验账号：成功就先落 account，避免歌单接口挂了把整登录态清掉
      const account = await checkAccount();
      if (generation !== accountGeneration) return;
      set({ account });
      // 会员会话：解析层把官方直连提到主源，不再先走网关 / 自定义音源。
      setVipOfficialFirst(account.isVip);

      const playlistListRevision = generation.playlistListRevision;
      try {
        const playlists = await getUserPlaylists(account.uid);
        if (generation !== accountGeneration || generation.playlistListRevision !== playlistListRevision) return;
        set({ playlists, isLoaded: true, isLoading: false, error: "" });
      } catch (playlistError) {
        if (generation !== accountGeneration || generation.playlistListRevision !== playlistListRevision) return;
        set({
          playlists: [],
          isLoaded: true,
          isLoading: false,
          // 账号仍有效，仅提示歌单拉取失败
          error: playlistError instanceof Error ? playlistError.message : String(playlistError),
        });
      }
    } catch (e) {
      if (generation !== accountGeneration) return;
      const msg = e instanceof Error ? e.message : String(e);
      // 登录态失效按错误类型判定，不匹配文案：「歌单 ID 无效」这类业务错误
      // 曾因消息里带关键词而被误判、把用户的 Cookie 清掉；改文案也会让判定静默失效。
      const authBroken = e instanceof WyAuthExpiredError;

      clearPlaylistCaches(generation);
      if (authBroken) {
        // 失效 Cookie 不要继续留在内存/设置里，否则下次启动会反复失败
        setWyCookie("");
        updateSettings({ wyCookie: null }).catch((error) => {
          // 写失败不阻断登出语义；但失效 Cookie 还留在设置里，下次启动会再失败一次，留痕。
          logger.warn("[网易云] 清除失效登录信息失败", error);
        });
      }
      set({
        account: null,
        playlists: [],
        error: msg,
        isLoading: false,
        isLoaded: true,
      });
    }
  },

  refreshPlaylists: async () => {
    const generation = accountGeneration;
    const playlistListRevision = generation.playlistListRevision;
    const account = get().account;
    if (!account || get().isLoading) return;

    set({ isLoading: true, error: "" });
    try {
      const playlists = await getUserPlaylists(account.uid);
      if (generation !== accountGeneration || generation.playlistListRevision !== playlistListRevision) return;
      clearPlaylistCaches(generation);
      set({ playlists, isLoaded: true, isLoading: false, error: "" });
    } catch (error) {
      if (generation !== accountGeneration || generation.playlistListRevision !== playlistListRevision) return;
      set({
        isLoading: false,
        isLoaded: true,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  },

  logout: async () => {
    const previous = get();
    const previousCookie = getWyCookie();
    const generation = beginAccountGeneration();
    setWyCookie("");
    setVipOfficialFirst(false);
    set({
      account: null,
      playlists: [],
      isLoading: false,
      isLoaded: true,
      error: "",
    });
    try {
      await updateSettings({ wyCookie: null });
    } catch (error) {
      const cookie = await previousCookie;
      if (generation === accountGeneration) {
        // 只回滚身份；注销前及注销期间的请求、缓存都不能随之复活。
        beginAccountGeneration();
        setWyCookie(cookie);
        setVipOfficialFirst(previous.account?.isVip === true);
        set({
          account: previous.account,
          playlists: previous.playlists,
          isLoading: false,
          isLoaded: previous.isLoaded,
          error: previous.error,
        });
      }
      throw error;
    }
  },

  getPlaylistSongs: async (id: string) => {
    return fetchAndCachePlaylistSongs(id);
  },

  preloadPlaylistSongs: (id: string) => {
    void fetchAndCachePlaylistSongs(id).catch(() => {
      // 预热失败不改 UI；正式进入详情页时仍会走可见错误路径。
    });
  },

  refreshPlaylistSongs: async (id: string) => {
    return fetchAndCachePlaylistSongs(id, true);
  },

  addTracks: async (playlistId, songs) => {
    const generation = accountGeneration;
    const target = get().playlists.find((p) => p.id === playlistId);
    if (target?.subscribed) throw new Error("收藏歌单不支持添加歌曲");

    const trackIds = extractWyTrackIds(songs);
    if (trackIds.length === 0) throw new Error("当前只支持添加网易云歌曲到网易云歌单");

    const confirmedTrackIds = await addPlaylistTracks(playlistId, trackIds);
    publishPlaylistTracks(playlistId, confirmedTrackIds, songs, generation);
  },

  removeTracks: async (playlistId, songs) => {
    const generation = accountGeneration;
    const target = get().playlists.find((p) => p.id === playlistId);
    if (target?.subscribed) throw new Error("收藏歌单不支持删除歌曲");

    const trackIds = extractWyTrackIds(songs);
    if (trackIds.length === 0) throw new Error("缺少网易云歌曲 ID");

    const confirmedTrackIds = await removePlaylistTracks(playlistId, trackIds);
    publishPlaylistTracks(playlistId, confirmedTrackIds, [], generation);
  },

  deletePlaylist: async (playlistId) => {
    const generation = accountGeneration;
    const { account, playlists } = get();
    const target = playlists.find((playlist) => playlist.id === playlistId);
    if (!target || !canDeleteWyPlaylist(target, account?.uid)) {
      throw new Error("只能删除当前账号创建的普通歌单");
    }

    await deleteWyPlaylist(playlistId);
    removeAccountPlaylist(playlistId, generation);
  },

  setSubscribed: async (playlistId, subscribe) => {
    const generation = accountGeneration;
    if (!subscribe) {
      const target = get().playlists.find((p) => p.id === playlistId);
      if (target && target.subscribed === false) {
        throw new Error("自建歌单不能取消收藏");
      }
    }

    await subscribePlaylist(playlistId, subscribe);

    if (!subscribe) {
      removeAccountPlaylist(playlistId, generation);
      return;
    }

    const account = get().account;
    if (!account) return;
    // 移除操作使快照失效时重新读取权威列表，不能丢掉新收藏，也不能回填已取消的收藏。
    // 仅 revision 变化触发再次同步；网络失败直接报告，不重试收藏写入或失败的读取。
    while (generation === accountGeneration) {
      const playlistListRevision = generation.playlistListRevision;
      let playlists: WyPlaylistInfo[];
      try {
        playlists = await getUserPlaylists(account.uid);
      } catch (error) {
        if (generation !== accountGeneration) return;
        throw new Error(`歌单已收藏，但列表同步失败：${error instanceof Error ? error.message : String(error)}`);
      }
      if (generation !== accountGeneration) return;
      if (generation.playlistListRevision !== playlistListRevision) continue;
      set({ playlists });
      return;
    }
  },
}));
