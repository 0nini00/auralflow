import { useEffect, useMemo, useState } from 'react';
import { useDiscoveryStore } from '@/stores/discoveryStore';
import { useWyAccountStore } from '@/stores/wyAccountStore';
import { usePlayerStore } from '@/stores/playerStore';
import { useUiStore } from '@/stores/uiStore';
import { SongAddMenuButton } from '@/components/SongAddMenuButton';
import { DownloadQualityButton } from '@/components/DownloadQualityButton';
import { Select } from '@/components/ui';
import { formatDuration } from '@/lib/utils';
import { DETAIL_COVER_CSS_SIZE, ROW_COVER_CSS_SIZE, coverSrc } from '@/utils/imageReferrerPolicy';
import { shuffleItems } from '@lx/core';
import { Calendar, Play, Shuffle, RefreshCw, Clock, Loader2, CornerDownRight, Music2, Search, X } from 'lucide-react';

import { usePlayNextAction } from "@/hooks/usePlayNextAction";
type PendingPlayAction = 'play-all' | 'shuffle' | `track:${number}` | null;

export function DailyRecommendView() {
  const openWyLoginModal = useUiStore((s) => s.openWyLoginModal);
  const account = useWyAccountStore((s) => s.account);
  const isWyLoaded = useWyAccountStore((s) => s.isLoaded);
  const daily = useDiscoveryStore((s) => s.daily);
  const dailyLoading = useDiscoveryStore((s) => s.dailyLoading);
  const dailyError = useDiscoveryStore((s) => s.dailyError);
  const dailyDate = useDiscoveryStore((s) => s.dailyDate);
  const dailyHistory = useDiscoveryStore((s) => s.dailyHistory);
  const dailySelectedDate = useDiscoveryStore((s) => s.dailySelectedDate);
  const initializeDaily = useDiscoveryStore((s) => s.initializeDaily);
  const refreshDaily = useDiscoveryStore((s) => s.refreshDaily);
  const selectDailyDate = useDiscoveryStore((s) => s.selectDailyDate);
  const selectToday = useDiscoveryStore((s) => s.selectToday);

  const playNext = usePlayNextAction();
  const playQueue = usePlayerStore((s) => s.playQueue);
  const [pendingPlayAction, setPendingPlayAction] = useState<PendingPlayAction>(null);
  const [filterQuery, setFilterQuery] = useState('');
  const isPlayAllPending = pendingPlayAction === 'play-all';
  const isShufflePending = pendingPlayAction === 'shuffle';
  const visibleDaily = useMemo(() => {
    const keyword = filterQuery.trim().toLowerCase();
    if (!keyword) return daily;
    return daily.filter((song) =>
      song.name.toLowerCase().includes(keyword)
      || song.singer.toLowerCase().includes(keyword)
      || (song.albumName ?? '').toLowerCase().includes(keyword),
    );
  }, [daily, filterQuery]);
  const dailyCoverUrl = coverSrc(daily[0]?.img || daily[0]?.picUrl || "", DETAIL_COVER_CSS_SIZE);
  const today = (() => {
    const date = new Date();
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  })();
  const isViewingHistory = Boolean(dailySelectedDate && dailySelectedDate !== today);

  const runPlayQueueAction = async (action: Exclude<PendingPlayAction, null>, queueToPlay: typeof daily, startIndex = 0) => {
    if (pendingPlayAction) return;
    setPendingPlayAction(action);
    try {
      await playQueue(queueToPlay as any, startIndex);
    } finally {
      setPendingPlayAction(null);
    }
  };

  useEffect(() => {
    void initializeDaily(account?.uid ?? '');
  }, [account?.uid, initializeDaily]);

  useEffect(() => {
    setFilterQuery('');
  }, [dailySelectedDate]);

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

  if (!account) {
    return (
      <div className="af-playlist-detail-view">
        <div className="af-empty-state">
          <Calendar size={48} strokeWidth={1.5} />
          <p>请先登录网易云账号</p>
          <span>每日推荐根据你的听歌偏好生成</span>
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
            {dailyCoverUrl ? (
              <img src={dailyCoverUrl} alt={daily[0]?.name || "每日推荐封面"} />
            ) : (
              <div className="af-cover-placeholder" style={{ background: 'var(--af-accent-gradient)' }}>
                <Calendar size={64} color="white" />
              </div>
            )}
          </div>

          <div className="af-playlist-detail-meta">
            <h1>每日歌曲推荐</h1>
            <p className="af-playlist-description">
              根据你的口味，每日 6:00 更新 · {dailyDate || '今日'}
            </p>
            <p className="af-playlist-stats">
              {daily.length} 首歌曲
            </p>

            <div className="af-daily-history-controls">
              <span className="af-daily-history-label">推荐日期</span>
              <Select
                label="推荐日期"
                triggerClassName="af-daily-date-trigger"
                options={dailyHistory.map(({ date }) => ({ value: date, label: date === today ? `今日 · ${date}` : date }))}
                value={dailySelectedDate}
                onChange={selectDailyDate}
                disabled={dailyHistory.length === 0 || dailyLoading}
              />
              {isViewingHistory && (
                <button className="af-btn-secondary" type="button" onClick={selectToday}>
                  返回今日
                </button>
              )}
            </div>

            <div className="af-playlist-actions">
              <button
                className="af-btn-primary"
                onClick={() => visibleDaily.length > 0 && runPlayQueueAction('play-all', visibleDaily, 0)}
                disabled={visibleDaily.length === 0 || dailyLoading || isPlayAllPending}
              >
                {isPlayAllPending ? <Loader2 size={16} className="af-spin" /> : <Play size={16} fill="currentColor" />}
                <span>{isPlayAllPending ? '加载中' : '播放全部'}</span>
              </button>
              <button
                className="af-btn-secondary"
                onClick={() => visibleDaily.length > 0 && runPlayQueueAction('shuffle', shuffleItems(visibleDaily as any), 0)}
                disabled={visibleDaily.length === 0 || dailyLoading || isShufflePending}
              >
                {isShufflePending ? <Loader2 size={16} className="af-spin" /> : <Shuffle size={16} />}
                <span>{isShufflePending ? '加载中' : '随机播放'}</span>
              </button>
              <button
                className="af-btn-secondary"
                onClick={() => isViewingHistory ? selectToday() : refreshDaily()}
                disabled={dailyLoading}
                title={isViewingHistory ? '返回今日推荐' : '重新获取每日推荐'}
              >
                <RefreshCw size={16} className={dailyLoading ? 'af-spin' : ''} />
                <span>{dailyLoading ? '刷新中' : isViewingHistory ? '今日推荐' : '刷新'}</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {dailyError && (
        <div className="af-empty-state">
          <p>加载失败</p>
          <span>{dailyError}</span>
          <button
            type="button"
            className="af-btn-primary"
            style={{ marginTop: 16 }}
            disabled={dailyLoading}
            onClick={() => void refreshDaily()}
          >
            重试
          </button>
        </div>
      )}

      {!dailyError && daily.length === 0 && !dailyLoading && (
        <div className="af-empty-state">
          <p>暂无推荐</p>
          <span>登录账号听一些歌，明天就有了</span>
        </div>
      )}

      {daily.length > 0 && (
        <div className="af-playlist-songs">
          <div className="af-list-filter-bar">
            <Search size={15} className="af-list-filter-icon" aria-hidden="true" />
            <input
              type="text"
              className="af-list-filter-input"
              aria-label="筛选每日推荐歌曲"
              placeholder="筛选每日推荐内的歌曲、歌手或专辑…"
              value={filterQuery}
              onChange={(event) => setFilterQuery(event.target.value)}
            />
            {filterQuery && (
              <button
                type="button"
                className="af-list-filter-clear"
                aria-label="清空推荐筛选"
                onClick={() => setFilterQuery('')}
              >
                <X size={14} aria-hidden="true" />
              </button>
            )}
          </div>

          {visibleDaily.length === 0 ? (
            <div className="af-empty-state">
              <p>没有匹配的推荐歌曲</p>
              <span>试试更换关键词，或清空筛选查看全部 {daily.length} 首歌曲</span>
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
            {visibleDaily.map((song, index) => (
              <div
                key={`${song.source}-${song.id}-${index}`}
                className="af-song-list-row"
                role="button"
                tabIndex={0}
                aria-label={`播放 ${song.name}`}
                onKeyDown={(event) => {
                  if (event.target !== event.currentTarget || !['Enter', ' '].includes(event.key)) return;
                  event.preventDefault();
                  void runPlayQueueAction(`track:${index}`, visibleDaily, index);
                }}
                onClick={() => runPlayQueueAction(`track:${index}`, visibleDaily, index)}
                title="单击播放"
              >
                <div className="af-col-index">{index + 1}</div>

                <div className="af-col-title">
                  <div className="af-song-cover">
                    {song.img ? (
                      <img src={coverSrc(song.img, ROW_COVER_CSS_SIZE)} alt={song.name} />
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
                    onClick={() => playNext(song as any)}
                    title="下一首播放"
                    aria-label="下一首播放"
                  >
                    <CornerDownRight size={14} />
                  </button>
                  <SongAddMenuButton
                    song={song as any}
                    iconSize={14}
                    title="添加到我的喜欢或歌单"
                  />
                  <DownloadQualityButton
                    song={song as any}
                    iconSize={14}
                    title="下载"
                  />
                </div>
              </div>
            ))}
          </div>
          </>
          )}
        </div>
      )}
    </div>
  );
}
