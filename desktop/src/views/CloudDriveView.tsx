import { useEffect, useMemo, useRef, useState } from 'react';
import { Cloud, Clock, Loader2, Play, RefreshCw, Shuffle, CornerDownRight, Trash2, Upload, Music2, Search, X } from 'lucide-react';
import { cloudQualityLabel, shuffleItems } from '@lx/core';
import { useWyAccountStore } from '@/stores/wyAccountStore';
import { useCloudDriveStore } from '@/stores/cloudDriveStore';
import { useCloudUploadStore } from '@/stores/cloudUploadStore';
import { usePlayerStore } from '@/stores/playerStore';
import { useUiStore } from '@/stores/uiStore';
import { CloudUploadPanel } from '@/components/CloudUploadPanel';
import { SongAddMenuButton } from '@/components/SongAddMenuButton';
import { DownloadQualityButton } from '@/components/DownloadQualityButton';
import { confirmAction } from '@/components/ui/ConfirmDialog';
import { showToast } from '@/components/ui/Toast';
import { VirtualList } from '@/components/VirtualList';
import { deleteCloudSong, pickCloudAudioFiles } from '@/services/cloudUploadService';
import { formatDuration } from '@/lib/utils';
import { coverSrc } from '@/utils/imageReferrerPolicy';
import { formatBytes } from '@/utils/formatBytes';

import { usePlayNextAction } from "@/hooks/usePlayNextAction";
type PendingPlayAction = 'play-all' | 'shuffle' | `track:${number}` | null;

/** 容量展示：无数据/0 显示占位「—」，其余交给共享的 formatBytes（与下载页同一实现）。 */
function formatCapacity(bytes?: number): string {
  return bytes ? formatBytes(bytes) : '—';
}

/**
 * 音乐云盘页。
 *
 * 数据来自 weapi `/v1/cloud/get`（见 `services/wyAccountService.getCloudSongs`），
 * **不是搜索结果**：实测账号内 161 条里只有 40 条被网易云匹配到在线曲目、能被
 * `cloudsearch` 命中，剩下 121 条仅自己可见。所以这个页面是「浏览云盘」而不是
 * 「搜索云盘」。
 *
 * 条目由 `@lx/core` 的 `toCloudMusicInfos` 映射成带 `wyCloud: true` 的 MusicInfo，
 * 播放链路据此跳过网关/自定义源与试听判定（见 `services/playback/playbackResolver`）。
 */
export function CloudDriveView() {
  const openWyLoginModal = useUiStore((s) => s.openWyLoginModal);
  const account = useWyAccountStore((s) => s.account);
  const isWyLoaded = useWyAccountStore((s) => s.isLoaded);

  const songs = useCloudDriveStore((s) => s.songs);
  const count = useCloudDriveStore((s) => s.count);
  const usedBytes = useCloudDriveStore((s) => s.usedBytes);
  const maxBytes = useCloudDriveStore((s) => s.maxBytes);
  const loading = useCloudDriveStore((s) => s.loading);
  const loadingMore = useCloudDriveStore((s) => s.loadingMore);
  const error = useCloudDriveStore((s) => s.error);
  const loaded = useCloudDriveStore((s) => s.loaded);
  const initialize = useCloudDriveStore((s) => s.initialize);
  const loadMore = useCloudDriveStore((s) => s.loadMore);
  const refresh = useCloudDriveStore((s) => s.refresh);
  const uploadRunning = useCloudUploadStore((s) => s.running);

  const playNext = usePlayNextAction();
  const playQueue = usePlayerStore((s) => s.playQueue);
  const [pendingPlayAction, setPendingPlayAction] = useState<PendingPlayAction>(null);
  const [filterQuery, setFilterQuery] = useState('');
  const isPlayAllPending = pendingPlayAction === 'play-all';
  const isShufflePending = pendingPlayAction === 'shuffle';
  const normalizedFilter = filterQuery.trim().toLowerCase();
  const visibleSongs = useMemo(() => {
    if (!normalizedFilter) return songs;
    return songs.filter((song) =>
      `${song.name} ${song.singer ?? ''} ${song.albumName ?? ''}`
        .toLowerCase()
        .includes(normalizedFilter),
    );
  }, [songs, normalizedFilter]);

  // 用接口给的 hasMore，而不是「已加载条数 < 总数」：映射会丢掉缺 id 的条目，
  // 两者不相等时前者才是真实结论（见 getCloudSongs 的 nextOffset 说明）。
  const hasMore = useCloudDriveStore((s) => s.hasMore);

  // 触底自动加载：接口按 200 条一页，绝大多数云盘一次就到位；这条兜底只对
  // 更大的库生效，避免用户必须反复点「加载更多」才能翻到底。
  const loadMoreSentinelRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const node = loadMoreSentinelRef.current;
    if (!node || !hasMore) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) void loadMore();
      },
      { rootMargin: '400px' },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasMore, loadMore, songs.length]);

  // 换账号 / 退出登录都要重算列表：store 用 uid 判定归属，传空串会清空。
  useEffect(() => {
    void initialize(account?.uid ?? '');
  }, [account?.uid, initialize]);

  const headerCoverUrl = useMemo(
    () => coverSrc(songs[0]?.picUrl || songs[0]?.img || '', 240) || '',
    [songs],
  );

  const runPlayQueueAction = async (
    action: Exclude<PendingPlayAction, null>,
    queueToPlay: typeof songs,
    startIndex = 0,
  ) => {
    if (pendingPlayAction) return;
    setPendingPlayAction(action);
    try {
      await playQueue(queueToPlay, startIndex);
    } finally {
      setPendingPlayAction(null);
    }
  };

  const handleUpload = async () => {
    try {
      const files = await pickCloudAudioFiles();
      if (files.length > 0) void useCloudUploadStore.getState().upload(files);
    } catch (error) {
      showToast(`选择文件失败：${error instanceof Error ? error.message : String(error)}`, { kind: 'error' });
    }
  };

  const handleDelete = async (song: (typeof songs)[number]) => {
    const confirmed = await confirmAction({
      title: '从云盘删除',
      message: `确定删除「${song.name}」？删除后需要重新上传才能恢复。`,
      confirmLabel: '删除',
      danger: true,
    });
    if (!confirmed) return;
    try {
      await deleteCloudSong(song.id);
      showToast('已从云盘删除');
      await refresh();
    } catch (error) {
      showToast(`删除失败：${error instanceof Error ? error.message : String(error)}`, { kind: 'error' });
    }
  };

  if (!isWyLoaded) {
    return (
      <div className="af-playlist-detail-view">
        <div className="af-empty-state">
          <Loader2 size={32} className="af-spin" />
          <p>加载中...</p>
        </div>
      </div>
    );
  }

  // 云盘是账号私有资源：未登录时不渲染内容，也不宣传"登录后可用"以外的任何东西。
  if (!account) {
    return (
      <div className="af-playlist-detail-view">
        <div className="af-empty-state">
          <Cloud size={48} strokeWidth={1.5} />
          <p>请先登录网易云账号</p>
          <span>音乐云盘里的文件只对你自己可见，需要登录后读取</span>
          <button
            type="button"
            className="af-btn-primary"
            style={{ marginTop: 16 }}
            onClick={openWyLoginModal}
          >
            去登录
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="af-playlist-detail-view">
      <div className="af-playlist-detail-header">
        <div className="af-playlist-detail-info">
          <div className="af-playlist-detail-cover">
            {headerCoverUrl ? (
              <img src={headerCoverUrl} alt="云盘封面" />
            ) : (
              <div className="af-cover-placeholder" style={{ background: 'var(--af-accent-gradient)' }}>
                <Cloud size={64} color="white" />
              </div>
            )}
          </div>

          <div className="af-playlist-detail-meta">
            <h1>音乐云盘</h1>
            <p className="af-playlist-description">
              你自己上传到网易云的文件 · 已用 {formatCapacity(usedBytes)} / {formatCapacity(maxBytes)}
            </p>
            <p className="af-playlist-stats">
              {count} 首歌曲{songs.length < count ? ` · 已加载 ${songs.length} 首` : ''}
            </p>

            <div className="af-playlist-actions">
              <button
                className="af-btn-primary"
                onClick={() => visibleSongs.length > 0 && runPlayQueueAction('play-all', visibleSongs, 0)}
                disabled={visibleSongs.length === 0 || loading || isPlayAllPending}
              >
                {isPlayAllPending ? <Loader2 size={16} className="af-spin" /> : <Play size={16} fill="currentColor" />}
                <span>{isPlayAllPending ? '加载中' : '播放全部'}</span>
              </button>
              <button
                className="af-btn-secondary"
                onClick={() => visibleSongs.length > 0 && runPlayQueueAction('shuffle', shuffleItems(visibleSongs), 0)}
                disabled={visibleSongs.length === 0 || loading || isShufflePending}
              >
                {isShufflePending ? <Loader2 size={16} className="af-spin" /> : <Shuffle size={16} />}
                <span>{isShufflePending ? '加载中' : '随机播放'}</span>
              </button>
              <button
                className="af-btn-secondary"
                onClick={() => void refresh()}
                disabled={loading || loadingMore}
                title="重新读取云盘列表"
              >
                <RefreshCw size={16} className={loading ? 'af-spin' : ''} />
                <span>{loading ? '刷新中' : '刷新'}</span>
              </button>
              <button
                className="af-btn-secondary"
                onClick={() => void handleUpload()}
                disabled={uploadRunning || loading}
                title="上传本地音频到音乐云盘"
              >
                {uploadRunning ? <Loader2 size={16} className="af-spin" /> : <Upload size={16} />}
                <span>{uploadRunning ? '上传中' : '上传'}</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      <CloudUploadPanel />

      {error && (
        <div className="af-empty-state">
          <p>加载失败</p>
          <span>{error}</span>
        </div>
      )}

      {!error && loading && songs.length === 0 && (
        <div className="af-empty-state">
          <Loader2 size={32} className="af-spin" />
          <p>正在读取云盘...</p>
        </div>
      )}

      {!error && !loading && loaded && songs.length === 0 && (
        <div className="af-empty-state">
          <p>云盘里没有歌曲</p>
          <span>点上方「上传」把本地音频放进云盘，也可以继续使用网易云客户端上传</span>
        </div>
      )}

      {songs.length > 0 && (
        <div className="af-playlist-songs">
          <div className="af-list-filter-bar">
            <Search size={15} className="af-list-filter-icon" aria-hidden="true" />
            <input
              type="text"
              className="af-list-filter-input"
              aria-label="筛选云盘歌曲"
              placeholder="筛选云盘内的歌曲、歌手或专辑…"
              value={filterQuery}
              onChange={(event) => setFilterQuery(event.target.value)}
            />
            {filterQuery && (
              <button
                type="button"
                className="af-list-filter-clear"
                aria-label="清空云盘筛选"
                onClick={() => setFilterQuery('')}
              >
                <X size={14} aria-hidden="true" />
              </button>
            )}
          </div>

          {visibleSongs.length === 0 ? (
            <div className="af-empty-state">
              <p>没有匹配的云盘歌曲</p>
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

              <div className="af-song-list-body">
                <VirtualList items={visibleSongs} rowHeight={52} scrollRootSelector=".af-content-scroll"
                  getItemKey={(song) => `${song.source}:${song.id}`} renderItem={(song, index) => {
                  const qualityLabel = cloudQualityLabel(song.cloudMeta?.bitrate);
                  const rowKey = `${song.source}-${song.id}-${index}`;
                  return (
                    <div
                      key={rowKey}
                      className="af-song-list-row"
                      role="button"
                      tabIndex={0}
                      aria-label={`播放 ${song.name}`}
                      onKeyDown={(event) => {
                        if (event.target !== event.currentTarget || !['Enter', ' '].includes(event.key)) return;
                        event.preventDefault();
                        void runPlayQueueAction(`track:${index}`, visibleSongs, index);
                      }}
                      onClick={() => runPlayQueueAction(`track:${index}`, visibleSongs, index)}
                      title="单击播放"
                    >
                  <div className="af-col-index">{index + 1}</div>

                  <div className="af-col-title">
                    <div className="af-song-cover">
                      {song.picUrl || song.img ? (
                        <img src={coverSrc(song.picUrl || song.img, 48)} alt={song.name} />
                      ) : (
                        <div className="af-cover-placeholder">
                          <Music2 size={16} aria-hidden="true" />
                        </div>
                      )}
                    </div>
                    <span>{song.name}</span>
                    {qualityLabel && <span className="af-song-quality-tag">{qualityLabel}</span>}
                  </div>

                  <div className="af-col-artist">{song.singer}</div>
                  <div className="af-col-album">{song.albumName || '-'}</div>
                  <div className="af-col-duration">{formatDuration(song.interval || 0)}</div>

                  <div className="af-col-actions" onClick={(e) => e.stopPropagation()}>
                    <button
                      className="af-action-btn"
                      onClick={() => playNext(song)}
                      title="下一首播放"
                      aria-label="下一首播放"
                    >
                      <CornerDownRight size={14} />
                    </button>
                    <SongAddMenuButton song={song} iconSize={14} title="添加到我的喜欢或歌单" />
                    <DownloadQualityButton song={song} iconSize={14} title="下载" />
                    <button
                      className="af-action-btn af-delete-btn"
                      onClick={() => void handleDelete(song)}
                      disabled={uploadRunning}
                      title="从云盘删除"
                      aria-label="从云盘删除"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
              );
            }} />
          </div>
          </>
          )}
        </div>
      )}

      {hasMore && (
        <div ref={loadMoreSentinelRef} className="af-empty-state" style={{ paddingTop: 8, paddingBottom: 24 }}>
          <button
            className="af-btn-secondary"
            onClick={() => void loadMore()}
            disabled={loadingMore || loading}
          >
            {loadingMore ? <Loader2 size={16} className="af-spin" /> : null}
            <span>{loadingMore ? '加载中' : '加载更多'}</span>
          </button>
        </div>
      )}
    </div>
  );
}
