import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePlaylistStore } from '@/stores/playlistStore';
import { useFavoritesStore } from '@/stores/favoritesStore';
import { usePlayerStore } from '@/stores/playerStore';
import { useWyAccountStore } from '@/stores/wyAccountStore';
import { getSource } from '@/services/sources/sourceService';
import { SongAddMenu } from '@/components/SongAddMenuButton';
import { confirmAction } from '@/components/ui/ConfirmDialog';
import { DownloadQualityMenu } from '@/components/DownloadQualityButton';
import { VirtualList } from '@/components/VirtualList';
import { formatDuration } from '@/lib/utils';
import { buildImportedPlaylistMarker, extractImportedPlaylistMarkers } from '@/utils/shared';
import { getPlaylistCover } from '@/utils/playlistCover';
import { DETAIL_COVER_CSS_SIZE, ROW_COVER_CSS_SIZE, coverSrc } from '@/utils/imageReferrerPolicy';
import { canDeleteWyPlaylist, formatPlayCount, shuffleItems, type MusicInfo, type PlaylistInfo, type SourceTag } from '@lx/core';
import { Play, Shuffle, Trash2, Clock, Loader2, CornerDownRight, Bookmark, BookmarkCheck, BookmarkX, RefreshCw, LocateFixed, ListPlus, Download, Music2, Search, X } from 'lucide-react';

import { usePlayNextAction } from "@/hooks/usePlayNextAction";
interface PlaylistSongsRequest {
  identity: string;
  status: 'loading' | 'ready' | 'error';
  songs: MusicInfo[] | null;
  error: string;
}

interface PlaylistRouteState {
  playlist?: PlaylistInfo;
}

/** 稳定的空数组：`?? []` 每次渲染都产生新引用，会让下游 useMemo 每帧重算。 */
const EMPTY_SONGS: MusicInfo[] = [];

export function PlaylistDetailView() {
  type PendingPlayAction = 'play-all' | 'shuffle' | `track:${number}` | null;
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const sourceParam = searchParams.get("source");
  const routePlaylist = (location.state as PlaylistRouteState | null)?.playlist;
  const routePlaylistSource = routePlaylist?.source === "wy" || routePlaylist?.source === "tx"
    ? routePlaylist.source
    : null;
  const explicitRemoteSource: Extract<SourceTag, "wy" | "tx"> | null =
    sourceParam === "wy" || sourceParam === "tx" ? sourceParam : routePlaylistSource;

  const {
    playlists,
    removeSongFromPlaylist,
    importPlaylist,
  } = usePlaylistStore();

  const favorites = useFavoritesStore((s) => s.favorites);
  const removeFavorite = useFavoritesStore((s) => s.removeFavorite);

  // 网易云歌单支持
  const wyPlaylists = useWyAccountStore((s) => s.playlists);
  const wyGetSongs = useWyAccountStore((s) => s.getPlaylistSongs);
  const wyRefreshSongs = useWyAccountStore((s) => s.refreshPlaylistSongs);
  const wyRemoveTracks = useWyAccountStore((s) => s.removeTracks);
  const wySetSubscribed = useWyAccountStore((s) => s.setSubscribed);
  const wyDeletePlaylist = useWyAccountStore((s) => s.deletePlaylist);
  const wyAccount = useWyAccountStore((s) => s.account);
  const [songsRequest, setSongsRequest] = useState<PlaylistSongsRequest | null>(null);
  const songsRequestSeq = useRef(0);
  const [wyActionPending, setWyActionPending] = useState(false);
  const actionRouteRef = useRef<object | null>(null);
  const [actionStatus, setActionStatus] = useState('');
  const [pendingPlayAction, setPendingPlayAction] = useState<PendingPlayAction>(null);
  const [addMenu, setAddMenu] = useState<{ song: MusicInfo; anchor: HTMLElement } | null>(null);
  const [downloadMenu, setDownloadMenu] = useState<{ song: MusicInfo; anchor: HTMLElement } | null>(null);
  const [locateScrollIndex, setLocateScrollIndex] = useState<number | undefined>(undefined);
  const [locateScrollKey, setLocateScrollKey] = useState(0);
  const [locatedSongIndex, setLocatedSongIndex] = useState<number | null>(null);
  const [filterQuery, setFilterQuery] = useState('');
  const locateHighlightTimerRef = useRef<number | null>(null);

  // 逐字段订阅：播放进度每帧推送一次，整表订阅会让整个列表跟着每帧重渲染
  const playQueue = usePlayerStore((s) => s.playQueue);
  const playNext = usePlayNextAction();
  const currentTrack = usePlayerStore((s) => s.current);

  const isFavoritesPlaylist = !explicitRemoteSource && id === 'favorites';
  const localPlaylist = !explicitRemoteSource && isFavoritesPlaylist
    ? {
        id: 'favorites',
        name: '我喜欢的音乐',
        songs: favorites,
        createdAt: 0,
        updatedAt: 0,
      }
    : !explicitRemoteSource
      ? playlists.find((p) => p.id === id)
      : undefined;
  const importedPlaylistMarkers = useMemo(
    () => extractImportedPlaylistMarkers(playlists),
    [playlists],
  );

  // 尝试匹配网易云歌单
  const wyPlaylist = !explicitRemoteSource && !localPlaylist && id ? wyPlaylists.find(p => p.id === id) : null;
  const fallbackRemoteSource: Extract<SourceTag, "wy"> | null =
    !explicitRemoteSource && !localPlaylist && !wyPlaylist && id && /^\d+$/.test(id) ? "wy" : null;
  const remoteSource: Extract<SourceTag, "wy" | "tx"> | null = explicitRemoteSource ?? fallbackRemoteSource;

  const remotePlaylistInfo = useMemo<PlaylistInfo | null>(() => {
    if (!id || !remoteSource) return null;
    return {
      id,
      name: routePlaylist?.name || (remoteSource === "tx" ? "QQ 音乐歌单" : "网易云歌单"),
      author: routePlaylist?.author || "",
      picUrl: routePlaylist?.picUrl,
      desc: routePlaylist?.desc,
      playCount: routePlaylist?.playCount,
      trackCount: routePlaylist?.trackCount,
      source: remoteSource,
    };
  }, [id, remoteSource, routePlaylist]);

  const wyPlaylistId = wyPlaylist?.id;
  const requestIdentity = JSON.stringify([
    localPlaylist ? 'local' : wyPlaylist ? 'account' : remoteSource,
    id,
    wyAccount?.uid ?? null,
  ]);
  const isAsyncPlaylist = Boolean(wyPlaylist || remotePlaylistInfo);

  useEffect(() => {
    // 路由离开后，即使再次返回同一歌单，旧操作也不能接管当前页面。
    actionRouteRef.current = {};
    setWyActionPending(false);
    setActionStatus('');
    return () => { actionRouteRef.current = null; };
  }, [location.key, wyAccount?.uid]);

  // 初载、刷新共用一个请求状态；来源/账号/ID 切换和新请求都会使旧响应失效。
  const loadPlaylistSongs = useCallback(async (refresh = false) => {
    if (!wyPlaylistId && !remotePlaylistInfo) return;
    const requestId = ++songsRequestSeq.current;
    setSongsRequest((previous) => ({
      identity: requestIdentity,
      status: 'loading',
      songs: refresh && previous?.identity === requestIdentity ? previous.songs : null,
      error: '',
    }));
    try {
      const fetchSongs = () => {
        if (wyPlaylistId) return refresh ? wyRefreshSongs(wyPlaylistId) : wyGetSongs(wyPlaylistId);
        const provider = getSource(remotePlaylistInfo!.source);
        if (!provider) throw new Error('未找到对应音源');
        return provider.getPlaylistDetail(remotePlaylistInfo!);
      };
      const songs = await fetchSongs();
      if (requestId !== songsRequestSeq.current) return;
      setSongsRequest({ identity: requestIdentity, status: 'ready', songs, error: '' });
    } catch (error) {
      if (requestId !== songsRequestSeq.current) return;
      setSongsRequest((previous) => ({
        identity: requestIdentity,
        status: 'error',
        songs: previous?.songs ?? null,
        error: error instanceof Error ? error.message : String(error),
      }));
    }
  }, [requestIdentity, wyPlaylistId, remotePlaylistInfo, wyGetSongs, wyRefreshSongs]);

  useEffect(() => {
    setFilterQuery('');
  }, [requestIdentity]);

  useEffect(() => {
    setActionStatus('');
    setAddMenu(null);
    setDownloadMenu(null);
    setLocateScrollIndex(undefined);
    setLocatedSongIndex(null);
    void loadPlaylistSongs();
    return () => { songsRequestSeq.current += 1; };
  }, [loadPlaylistSongs]);

  // render 也按身份取值，不能在新路由 effect 执行前短暂展示旧歌单。
  const activeRequest = songsRequest?.identity === requestIdentity ? songsRequest : null;
  const loadedSongs = activeRequest?.songs ?? EMPTY_SONGS;
  const songsError = activeRequest?.error ?? '';
  const isSongsLoading = isAsyncPlaylist && (!activeRequest || (activeRequest.status === 'loading' && activeRequest.songs === null));
  const isRefreshing = activeRequest?.status === 'loading' && activeRequest.songs !== null;
  const handleRefreshSongs = () => { void loadPlaylistSongs(true); };

  // 最终展示的歌单数据
  const resolvedPlaylist = localPlaylist
    ? localPlaylist
    : wyPlaylist
      ? { id: wyPlaylist.id, name: wyPlaylist.name, songs: loadedSongs, createdAt: 0, updatedAt: 0, description: undefined, cover: wyPlaylist.picUrl }
      : remotePlaylistInfo
        ? {
            id: remotePlaylistInfo.id,
            name: remotePlaylistInfo.name,
            songs: loadedSongs,
            createdAt: 0,
            updatedAt: 0,
            description: remotePlaylistInfo.desc,
            cover: remotePlaylistInfo.picUrl,
          }
      : null;

  const resolvedSongs = resolvedPlaylist?.songs ?? EMPTY_SONGS;
  const trimmedFilter = filterQuery.trim().toLowerCase();
  const visibleSongs = useMemo(() => {
    if (!trimmedFilter) return resolvedSongs;
    return resolvedSongs.filter((song) =>
      song.name.toLowerCase().includes(trimmedFilter)
      || song.singer.toLowerCase().includes(trimmedFilter)
      || (song.albumName ?? '').toLowerCase().includes(trimmedFilter),
    );
  }, [resolvedSongs, trimmedFilter]);

  const currentSongIndex = useMemo(() => {
    if (!currentTrack) return -1;
    return resolvedSongs.findIndex(
      (song) => song.source === currentTrack.source && String(song.id) === String(currentTrack.id),
    );
  }, [currentTrack, resolvedSongs]);

  const visibleCurrentSongIndex = useMemo(() => {
    if (!currentTrack) return -1;
    return visibleSongs.findIndex(
      (song) => song.source === currentTrack.source && String(song.id) === String(currentTrack.id),
    );
  }, [currentTrack, visibleSongs]);

  useEffect(() => {
    return () => {
      if (locateHighlightTimerRef.current != null) {
        window.clearTimeout(locateHighlightTimerRef.current);
      }
    };
  }, []);

  if (songsError && activeRequest?.songs === null) {
    return (
      <div className="af-playlist-detail-view">
        <div className="af-empty-state">
          <p>加载失败</p>
          <span>{songsError}</span>
          <button type="button" className="af-btn-primary" onClick={handleRefreshSongs} style={{ marginTop: 16 }}>重试</button>
          <button className="af-btn-secondary" onClick={() => remoteSource ? navigate(-1) : navigate('/playlists')} style={{ marginTop: 16 }}>返回</button>
        </div>
      </div>
    );
  }

  if (!localPlaylist && !wyPlaylist && !remotePlaylistInfo) {
    return (
      <div className="af-playlist-detail-view">
        <div className="af-empty-state">
          <p>歌单不存在</p>
          <button className="af-btn-secondary" onClick={() => navigate('/playlists')}>返回歌单列表</button>
        </div>
      </div>
    );
  }

  const playlist = resolvedPlaylist!;
  const isWyPlaylist = !!wyPlaylist;
  const isRemotePlaylist = !!remotePlaylistInfo;
  const playlistCoverUrl = coverSrc(getPlaylistCover(playlist), DETAIL_COVER_CSS_SIZE);
  const isWyOwned = isWyPlaylist && wyPlaylist!.subscribed === false;
  const isWySubscribed = isWyPlaylist && wyPlaylist!.subscribed === true;
  const deletableWyPlaylist = wyPlaylist || (remoteSource === 'wy' ? wyPlaylists.find((item) => item.id === id) : undefined);
  const canDeletePlaylist = !!deletableWyPlaylist && canDeleteWyPlaylist(deletableWyPlaylist, wyAccount?.uid);
  const remotePlaylistCollectionMarker = remotePlaylistInfo ? buildImportedPlaylistMarker(remotePlaylistInfo) : null;
  const isRemoteWyCollected = remotePlaylistInfo?.source === "wy"
    ? wyPlaylists.some((item) => item.id === remotePlaylistInfo.id)
    : false;
  const isRemoteTxCollected = remotePlaylistInfo?.source === "tx" && remotePlaylistCollectionMarker
    ? importedPlaylistMarkers.has(remotePlaylistCollectionMarker)
    : false;
  const isRemoteCollected = isRemoteWyCollected || isRemoteTxCollected;
  const remoteCollectLabel = remotePlaylistInfo?.source === "wy" ? "收藏到网易云账号" : "收藏到本地歌单";

  // 未登录网易云时不显示「收藏到网易云账号」这类需要账号的操作；tx 等来源是收藏到本地歌单，与登录无关
  const remoteCollectNeedsWyAccount = remotePlaylistInfo?.source === "wy";
  const songs = playlist.songs;
  const sourceLabel = localPlaylist ? '本地歌单' : remoteSource === 'tx' ? 'QQ 音乐' : '网易云音乐';
  const author = wyPlaylist?.author || remotePlaylistInfo?.author;
  const trackCount = wyPlaylist?.trackCount ?? remotePlaylistInfo?.trackCount ?? (isSongsLoading ? null : songs.length);
  const playCount = formatPlayCount(remotePlaylistInfo?.playCount);
  const isPlayAllPending = pendingPlayAction === 'play-all';
  const isShufflePending = pendingPlayAction === 'shuffle';

  const runPlayQueueAction = async (action: Exclude<PendingPlayAction, null>, queueToPlay: MusicInfo[], startIndex = 0) => {
    if (pendingPlayAction) return;
    setPendingPlayAction(action);
    try {
      await playQueue(queueToPlay, startIndex);
    } finally {
      setPendingPlayAction(null);
    }
  };

  const handlePlayAll = () => {
    if (visibleSongs.length > 0) {
      void runPlayQueueAction('play-all', visibleSongs, 0);
    }
  };

  const handleShufflePlay = () => {
    if (visibleSongs.length > 0) {
      void runPlayQueueAction('shuffle', shuffleItems(visibleSongs), 0);
    }
  };

  const handlePlayTrack = (index: number) => {
    void runPlayQueueAction(`track:${index}`, visibleSongs, index);
  };

  const handleLocateCurrentSong = () => {
    if (!currentTrack) {
      setActionStatus('当前没有正在播放的歌曲。');
      return;
    }
    if (currentSongIndex < 0) {
      setActionStatus('当前播放歌曲不在这个歌单里。');
      return;
    }
    let targetIndex = visibleCurrentSongIndex;
    if (targetIndex < 0) {
      // 当前歌曲被筛选词隐藏时先清空筛选，确保滚动与高亮落到真实条目。
      setFilterQuery('');
      targetIndex = currentSongIndex;
    }
    setActionStatus('');
    setLocateScrollIndex(targetIndex);
    setLocateScrollKey((value) => value + 1);
    setLocatedSongIndex(targetIndex);
    if (locateHighlightTimerRef.current != null) {
      window.clearTimeout(locateHighlightTimerRef.current);
    }
    locateHighlightTimerRef.current = window.setTimeout(() => {
      setLocatedSongIndex((value) => (value === targetIndex ? null : value));
      locateHighlightTimerRef.current = null;
    }, 1600);
  };

  const handlePlayNext = (song: MusicInfo) => {
    playNext(song);
  };

  const handleRemoveSong = (song: MusicInfo) => {
    setActionStatus('');
    if (isFavoritesPlaylist) {
      removeFavorite(song);
      return;
    }
    if (isWyOwned) {
      setWyActionPending(true);
      wyRemoveTracks(playlist.id, [song])
        .then(() => {
          setSongsRequest((previous) => previous?.identity === requestIdentity ? {
          ...previous,
          songs: previous.songs?.filter((item) => item.source !== song.source || item.id !== song.id) ?? null,
        } : previous);
          setActionStatus('已从网易云歌单移除');
        })
        .catch((err) => {
          setActionStatus(`移除失败：${err instanceof Error ? err.message : String(err)}`);
        })
        .finally(() => setWyActionPending(false));
      return;
    }
    if (!isWyPlaylist && !isRemotePlaylist) {
      const originalIndex = songs.findIndex(
        (item) => item.source === song.source && String(item.id) === String(song.id),
      );
      if (originalIndex >= 0) {
        removeSongFromPlaylist(playlist.id, originalIndex);
      }
    }
  };

  const handleRemoveWyPlaylist = async (action: 'delete' | 'unsubscribe') => {
    const deleting = action === 'delete';
    if (wyActionPending || !(deleting ? canDeletePlaylist : isWySubscribed)) return;
    const route = actionRouteRef.current;
    const isCurrentPage = () => route !== null && actionRouteRef.current === route;
    setWyActionPending(true);
    setActionStatus('');
    try {
      const ok = await confirmAction({
        title: deleting ? '删除歌单' : '取消收藏',
        message: deleting ? `确定删除「${playlist.name}」吗？此操作无法撤销。` : `取消收藏歌单「${playlist.name}」？`,
        confirmLabel: deleting ? '删除' : '取消收藏',
        danger: true,
      });
      if (!ok || !isCurrentPage()) return;
      if (deleting) await wyDeletePlaylist(playlist.id);
      else await wySetSubscribed(playlist.id, false);
      if (isCurrentPage()) navigate('/playlists');
    } catch (err) {
      if (isCurrentPage()) {
        setActionStatus(`${deleting ? '删除' : '取消收藏'}失败：${err instanceof Error ? err.message : String(err)}`);
      }
    } finally {
      if (isCurrentPage()) setWyActionPending(false);
    }
  };

  const handleCollectRemotePlaylist = async () => {
    if (!remotePlaylistInfo || isRemoteCollected) return;
    setWyActionPending(true);
    setActionStatus('');
    try {
      if (remotePlaylistInfo.source === "wy") {
        await wySetSubscribed(remotePlaylistInfo.id, true);
        setActionStatus("已收藏到网易云账号");
        return;
      }

      if (remotePlaylistInfo.source === "tx") {
        const marker = buildImportedPlaylistMarker(remotePlaylistInfo);
        const existing = playlists.find((item) => item.description?.includes(marker));
        if (existing) {
          setActionStatus(`本地歌单已存在：${existing.name}`);
          return;
        }

        const provider = getSource("tx");
        if (!provider) throw new Error("未找到 QQ 音乐源");
        const detailSongs = activeRequest?.songs ?? await provider.getPlaylistDetail(remotePlaylistInfo);
        const description = [remotePlaylistInfo.desc, marker].filter(Boolean).join('\n');
        const created = importPlaylist(remotePlaylistInfo.name, description || marker, detailSongs, remotePlaylistInfo.picUrl);
        setActionStatus(`已收藏到本地歌单：${created.name}`);
      }
    } catch (err) {
      setActionStatus(`收藏失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setWyActionPending(false);
    }
  };

  return (
    <div className="af-playlist-detail-view">
      <header className="af-playlist-detail-header">
        {playlistCoverUrl && <img className="af-playlist-detail-backdrop" src={playlistCoverUrl} alt="" aria-hidden="true" />}
        <div className="af-playlist-detail-info af-playlist-overview">
          <div className="af-playlist-detail-cover">
            {playlistCoverUrl ? (
              <img src={playlistCoverUrl} alt={playlist.name} />
            ) : (
              <div className="af-cover-placeholder">暂无封面</div>
            )}
          </div>

          <div className="af-playlist-detail-meta">
            <h1>{playlist.name}</h1>
            {songsError && (
              <div className="af-page-feedback" role="status">
                <strong>刷新失败</strong>
                <span>{songsError}</span>
                <button type="button" className="af-btn-secondary" onClick={handleRefreshSongs}>重试</button>
              </div>
            )}
            <ul className="af-playlist-byline" aria-label="歌单信息">
              <li>{sourceLabel}</li>
              {author && <li>{author}</li>}
              {trackCount != null && <li>{trackCount} 首歌曲</li>}
              {playCount && <li>{playCount}次播放</li>}
              {playlist.createdAt > 0 && <li>创建于 {new Date(playlist.createdAt).toLocaleDateString('zh-CN')}</li>}
            </ul>
            {playlist.description && <p className="af-playlist-description">{playlist.description}</p>}
          </div>

          <div className="af-playlist-actions">
            <button
              className="af-btn-primary"
              onClick={handlePlayAll}
              disabled={visibleSongs.length === 0 || isPlayAllPending}
            >
              {isPlayAllPending ? <Loader2 size={16} className="af-spin" /> : <Play size={16} fill="currentColor" />}
              <span>{isPlayAllPending ? '加载中' : '播放全部'}</span>
            </button>
            <button
              className="af-btn-secondary"
              onClick={handleShufflePlay}
              disabled={visibleSongs.length === 0 || isShufflePending}
            >
              {isShufflePending ? <Loader2 size={16} className="af-spin" /> : <Shuffle size={16} />}
              <span>{isShufflePending ? '加载中' : '随机播放'}</span>
            </button>
            <button
              className="af-btn-secondary af-playlist-tool"
              onClick={handleLocateCurrentSong}
              disabled={songs.length === 0}
              title={currentSongIndex >= 0 ? '定位当前播放歌曲' : '定位当前播放'}
            >
              <LocateFixed size={16} />
              <span>定位</span>
            </button>
            {isAsyncPlaylist && (
              <button
                className="af-btn-secondary af-playlist-tool"
                onClick={handleRefreshSongs}
                disabled={isRefreshing || isSongsLoading}
                title={isWyPlaylist ? "重新从网易云拉取最新歌单内容" : "重新拉取最新歌单内容"}
              >
                <RefreshCw size={16} className={isRefreshing ? 'af-spin' : ''} />
                <span>{isRefreshing ? '刷新中' : '刷新'}</span>
              </button>
            )}
            {isRemotePlaylist && remotePlaylistInfo && (!remoteCollectNeedsWyAccount || !!wyAccount) && (
              <button
                className="af-btn-secondary"
                onClick={() => { void handleCollectRemotePlaylist(); }}
                disabled={wyActionPending || isRemoteCollected}
                title={isRemoteCollected ? '已收藏' : remoteCollectLabel}
              >
                {isRemoteCollected ? <BookmarkCheck size={16} /> : <Bookmark size={16} />}
                <span>
                  {wyActionPending
                    ? '处理中'
                    : isRemoteCollected
                      ? '已收藏'
                      : remoteCollectLabel}
                </span>
              </button>
            )}
            {canDeletePlaylist && (
              <button
                className="af-btn-secondary"
                onClick={() => void handleRemoveWyPlaylist('delete')}
                disabled={wyActionPending}
                title="删除该网易云自建歌单"
              >
                <Trash2 size={16} />
                <span>{wyActionPending ? '处理中' : '删除歌单'}</span>
              </button>
            )}
            {isWySubscribed && (
              <button
                className="af-btn-secondary"
                onClick={() => void handleRemoveWyPlaylist('unsubscribe')}
                disabled={wyActionPending}
                title="取消收藏该歌单"
              >
                <BookmarkX size={16} />
                <span>{wyActionPending ? '处理中' : '取消收藏'}</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {actionStatus && <p className="af-playlist-action-status">{actionStatus}</p>}

      <div className="af-playlist-songs">
        {isSongsLoading ? (
          <div className="af-empty-state">
            <Loader2 size={32} className="af-spin" />
            <p>正在加载歌曲...</p>
          </div>
        ) : songs.length === 0 ? (
          <div className="af-empty-state">
            <p>歌单是空的</p>
            <span>{isAsyncPlaylist ? '该歌单暂未返回歌曲，可以稍后重试。' : '从搜索或其他地方添加歌曲'}</span>
            {isAsyncPlaylist && <button type="button" className="af-btn-secondary" onClick={handleRefreshSongs}>重试</button>}
          </div>
        ) : (
          <>
            <div className="af-list-filter-bar">
              <Search size={15} className="af-list-filter-icon" aria-hidden="true" />
              <input
                type="text"
                className="af-list-filter-input"
                aria-label="筛选歌单歌曲"
                placeholder="筛选歌单内的歌曲、歌手或专辑…"
                value={filterQuery}
                onChange={(event) => setFilterQuery(event.target.value)}
              />
              {filterQuery && (
                <button
                  type="button"
                  className="af-list-filter-clear"
                  aria-label="清空歌单筛选"
                  onClick={() => setFilterQuery('')}
                >
                  <X size={14} aria-hidden="true" />
                </button>
              )}
            </div>

            {visibleSongs.length === 0 ? (
              <div className="af-empty-state">
                <p>没有匹配的歌曲</p>
                <span>试试更换关键词，或清空筛选查看全部 {songs.length} 首歌曲</span>
              </div>
            ) : (
            <>
            <div className="af-song-list-header">
              <div className="af-col-index">#</div>
              <div className="af-col-title">标题</div>
              <div className="af-col-artist">艺术家</div>
              <div className="af-col-album">专辑</div>
              <div className="af-col-duration"><Clock size={16} /></div>
              <div className="af-col-actions"></div>
            </div>

            <VirtualList
              items={visibleSongs}
              rowHeight={52}
              className="af-song-list-virtual"
              scrollToIndex={locateScrollIndex}
              scrollToKey={locateScrollKey}
              scrollRootSelector=".af-content-scroll"
              onScroll={() => {
                setAddMenu(null);
                setDownloadMenu(null);
              }}
              renderItem={(song, index) => {
                const songCoverUrl = coverSrc(song.img?.trim() || song.picUrl, ROW_COVER_CSS_SIZE);
                const isCurrentSong = visibleCurrentSongIndex === index;
                const isLocatedSong = locatedSongIndex === index;

                return (
                  <div
                    className={`af-song-list-row ${isCurrentSong ? 'af-current-playing' : ''} ${isLocatedSong ? 'af-locate-hit' : ''}`}
                    role="button"
                    tabIndex={0}
                    aria-label={`播放 ${song.name}`}
                    onKeyDown={(event) => {
                      if (event.target !== event.currentTarget || !['Enter', ' '].includes(event.key)) return;
                      event.preventDefault();
                      handlePlayTrack(index);
                    }}
                    onClick={() => handlePlayTrack(index)}
                    title="单击播放"
                  >
                    <div className="af-col-index">
                      {isCurrentSong ? (
                        <span className="af-playing-bars" aria-label="正在播放">
                          <i /><i /><i />
                        </span>
                      ) : (
                        index + 1
                      )}
                    </div>

                    <div className="af-col-title">
                      <div className="af-song-cover">
                        {songCoverUrl ? (
                          <img src={songCoverUrl} alt={song.name} />
                        ) : (
                          <div className="af-cover-placeholder">
                            <Music2 size={16} aria-hidden="true" />
                          </div>
                        )}
                      </div>
                      <span>{song.name}</span>
                    </div>

                    <div className="af-col-artist">{song.singer}</div>
                    <div className="af-col-album">{song.albumName || '-'}</div>
                    <div className="af-col-duration">{formatDuration(song.interval || 0)}</div>

                    <div className="af-col-actions" onClick={(e) => e.stopPropagation()}>
                      <button
                        className="af-action-btn"
                        onClick={() => handlePlayNext(song)}
                        title="下一首播放"
                        aria-label="下一首播放"
                      >
                        <CornerDownRight size={14} />
                      </button>
                      <button
                        className="af-action-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          setAddMenu({ song, anchor: e.currentTarget });
                        }}
                        title="添加到我的喜欢或歌单"
                        aria-label="添加到我的喜欢或歌单"
                        aria-haspopup="menu"
                        aria-expanded={addMenu?.song === song}
                      >
                        <ListPlus size={14} />
                      </button>
                      <button
                        className="af-action-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          setDownloadMenu({ song, anchor: e.currentTarget });
                        }}
                        title="下载"
                        aria-label="下载"
                        aria-haspopup="menu"
                        aria-expanded={downloadMenu?.song === song}
                      >
                        <Download size={14} />
                      </button>
                      {((!isWyPlaylist && !isRemotePlaylist) || isWyOwned) && (
                        <button
                          className="af-action-btn"
                          onClick={() => handleRemoveSong(song)}
                          title="从歌单移除"
                          aria-label="从歌单移除"
                          disabled={wyActionPending}
                        >
                          <Trash2 size={14} />
                        </button>
                      )}
                    </div>
                  </div>
                );
              }}
            />
            </>
            )}
          </>
        )}
      </div>

      {addMenu && (
        <SongAddMenu
          key={`${addMenu.song.source}:${addMenu.song.id}`}
          song={addMenu.song}
          anchor={addMenu.anchor}
          onClose={() => setAddMenu(null)}
        />
      )}

      {downloadMenu && (
        <DownloadQualityMenu
          key={`${downloadMenu.song.source}:${downloadMenu.song.id}`}
          song={downloadMenu.song}
          anchor={downloadMenu.anchor}
          onClose={() => setDownloadMenu(null)}
        />
      )}

    </div>
  );
}
