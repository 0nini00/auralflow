import { useCallback, useEffect, useRef, useState } from 'react';
import { useDiscoveryStore } from '@/stores/discoveryStore';
import { useWyAccountStore } from '@/stores/wyAccountStore';
import { usePlayerStore } from '@/stores/playerStore';
import { useUiStore } from '@/stores/uiStore';
import { SongAddMenuButton } from '@/components/SongAddMenuButton';
import { SongCommentsModal } from '@/components/SongCommentsModal';
import { SimilarSongsModal } from '@/components/SimilarSongsModal';
import { MvPlayerModal } from '@/components/MvPlayerModal';
import { useSongMvId } from '@/hooks/useSongMvId';
import type { MusicInfo } from '@lx/core';
import { DETAIL_COVER_CSS_SIZE, coverSrc } from '@/utils/imageReferrerPolicy';
import { Radio, Play, Pause, SkipForward, ThumbsDown, Loader2, Music, MessageSquare, Sparkles, Film } from 'lucide-react';

export function PersonalFmView() {
  const openWyLoginModal = useUiStore((s) => s.openWyLoginModal);
  const account = useWyAccountStore((s) => s.account);
  const isWyLoaded = useWyAccountStore((s) => s.isLoaded);

  const fmQueue = useDiscoveryStore((s) => s.fmQueue);
  const fmIndex = useDiscoveryStore((s) => s.fmIndex);
  const fmLoading = useDiscoveryStore((s) => s.fmLoading);
  const fmError = useDiscoveryStore((s) => s.fmError);
  const loadFm = useDiscoveryStore((s) => s.loadFm);
  const resetFm = useDiscoveryStore((s) => s.fmReset);
  const fmNext = useDiscoveryStore((s) => s.fmNext);
  const fmDislike = useDiscoveryStore((s) => s.fmDislike);

  const current = usePlayerStore((s) => s.current);
  const status = usePlayerStore((s) => s.status);
  const play = usePlayerStore((s) => s.play);
  const pause = usePlayerStore((s) => s.pause);
  const resume = usePlayerStore((s) => s.resume);
  const fmMode = usePlayerStore((s) => s.fmMode);
  const enterFmMode = usePlayerStore((s) => s.enterFmMode);

  const [acting, setActing] = useState(false);
  const [communityModal, setCommunityModal] = useState<'comments' | 'similar' | 'mv' | null>(null);
  const currentMvId = useSongMvId(current);
  const mvSong = current && currentMvId ? { ...current, mvId: currentMvId } : current;
  const autoStartPending = useRef(false);
  const initializedAccount = useRef<string | null | undefined>(undefined);
  const accountUid = account?.uid ?? null;
  // 下面的 effect 只关心「有没有登录」，用布尔值而不是 account 对象做依赖，
  // 避免账号详情每次刷新都触发一次 soft 进入 FM 模式。
  const hasAccount = Boolean(account);

  /** 拉下一首并播放；解析失败则继续跳，避免卡死链 */
  const playFmTrackWithFallback = useCallback(async (first?: MusicInfo | null) => {
    let track: MusicInfo | null | undefined = first;
    for (let attempt = 0; attempt < 5; attempt++) {
      if (!track) {
        track = await fmNext();
      }
      if (!track) return false;
      await play(track);
      const st = usePlayerStore.getState();
      const failed =
        st.status === 'error' &&
        st.current != null &&
        st.current.source === track.source &&
        st.current.id === track.id;
      if (!failed) return true;
      track = null;
    }
    return false;
  }, [fmNext, play]);


  const currentIsFmTrack = Boolean(
    current && fmQueue.some((track) => track.source === current.source && track.id === current.id),
  );
  const hasExternalCurrent = Boolean(current && !currentIsFmTrack);

  // loading/空队列是请求结果，不是新的初始化事件；账号变化使旧队列请求失效。
  useEffect(() => {
    if (!isWyLoaded || initializedAccount.current === accountUid) return;
    if (initializedAccount.current !== undefined) resetFm();
    initializedAccount.current = accountUid;
    if (accountUid) void loadFm();
  }, [accountUid, isWyLoaded, loadFm, resetFm]);

  // 如果当前已经是 FM 队列里的歌，只 soft 挂上 FM 模式，不要 stop 打断播放。
  useEffect(() => {
    if (hasAccount && currentIsFmTrack && !fmMode && useDiscoveryStore.getState().fmQueue === fmQueue) {
      enterFmMode({ soft: true });
    }
  }, [hasAccount, currentIsFmTrack, enterFmMode, fmMode, fmQueue]);

  // 没有当前播放时才自动起播；已有普通歌曲播放时等待用户显式开始。
  useEffect(() => {
    if (!accountUid || current || fmQueue.length === 0 || autoStartPending.current) return;
    if (useDiscoveryStore.getState().fmQueue !== fmQueue) return;

    autoStartPending.current = true;
    void (async () => {
      try {
        enterFmMode();
        await playFmTrackWithFallback();
      } finally {
        autoStartPending.current = false;
      }
    })();
  }, [accountUid, current, enterFmMode, fmQueue, playFmTrackWithFallback]);

  if (!isWyLoaded) {
    return (
      <div className="af-fm-view">
        <div className="af-empty-state">
          <Loader2 size={32} className="af-spin" />
          <p>加载中...</p>
        </div>
      </div>
    );
  }

  if (!account) {
    return (
      <div className="af-fm-view">
        <div className="af-empty-state">
          <Radio size={48} strokeWidth={1.5} />
          <p>请先登录网易云账号</p>
          <span>私人 FM 根据你的听歌偏好推荐</span>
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

  if (fmError) {
    return (
      <div className="af-fm-view">
        <div className="af-empty-state">
          <p>加载失败</p>
          <span>{fmError}</span>
          <button className="af-btn-primary" style={{ marginTop: 16 }} onClick={() => loadFm(true)}>
            重试
          </button>
        </div>
      </div>
    );
  }

  const handleStartFm = async () => {
    if (acting || fmQueue.length === 0) return;
    setActing(true);
    try {
      enterFmMode();
      await playFmTrackWithFallback();
    } finally {
      setActing(false);
    }
  };

  if (hasExternalCurrent && fmQueue.length > 0) {
    return (
      <div className="af-fm-view">
        <div className="af-empty-state">
          <Radio size={48} strokeWidth={1.5} />
          <p>私人 FM 已准备好</p>
          <span>开始后会切换到推荐播放</span>
          <button
            className="af-btn-primary"
            style={{ marginTop: 16 }}
            onClick={handleStartFm}
            disabled={acting}
          >
            开始私人 FM
          </button>
        </div>
      </div>
    );
  }

  if (!fmLoading && fmQueue.length === 0) {
    return (
      <div className="af-fm-view">
        <div className="af-empty-state">
          <p>暂无推荐</p>
          <span>暂时没有可用的私人 FM 曲目，请稍后重试。</span>
          <button type="button" className="af-btn-primary" onClick={() => loadFm(true)}>重试</button>
        </div>
      </div>
    );
  }

  if (fmLoading || !current) {
    return (
      <div className="af-fm-view">
        <div className="af-empty-state">
          <Loader2 size={32} className="af-spin" />
          <p>正在为你挑选歌曲...</p>
        </div>
      </div>
    );
  }

  const isPlaying = status === 'playing';
  const upcoming = fmQueue.slice(fmIndex);

  const handleSkip = async () => {
    if (acting) return;
    setActing(true);
    try {
      if (!fmMode) enterFmMode({ soft: currentIsFmTrack });
      await playFmTrackWithFallback();
    } finally {
      setActing(false);
    }
  };

  const handleDislike = async () => {
    if (acting || !current) return;
    setActing(true);
    try {
      await fmDislike(current);
      if (!fmMode) enterFmMode({ soft: true });
      await playFmTrackWithFallback();
    } finally {
      setActing(false);
    }
  };

  const handlePlayPause = () => {
    if (isPlaying) {
      pause();
      return;
    }
    // error / idle：resume 拉不起来时重新 play 当前曲
    if (status === 'paused') {
      resume();
      return;
    }
    if (current) {
      void play(current);
    }
  };

  return (
    <div className="af-fm-view">
      <div className="af-fm-header">
        <span className="af-page-kicker">Personal FM</span>
        <h1>私人 FM</h1>
        <p>{`正在为 ${account.nickname} 播放推荐曲目`}</p>
      </div>

      <div className="af-fm-stage">
        <div className="af-fm-cover">
          {current.img ? (
            <img src={coverSrc(current.img, DETAIL_COVER_CSS_SIZE)} alt={current.name} />
          ) : (
            <div className="af-cover-placeholder"><Music size={64} /></div>
          )}
        </div>

        <div className="af-fm-info">
          <h2 className="af-fm-track-title">{current.name}</h2>
          <p className="af-fm-track-artist">{current.singer}</p>
          {current.albumName && <p className="af-fm-track-album">{current.albumName}</p>}

          <div className="af-fm-actions">
            <button
              type="button"
              className="af-fm-action-secondary"
              onClick={handleDislike}
              disabled={acting}
              aria-label="不感兴趣，从推荐中移除"
              title="不感兴趣，从推荐中移除"
            >
              <ThumbsDown size={20} aria-hidden="true" />
            </button>

            <SongAddMenuButton
              song={current}
              className="af-fm-action-secondary"
              iconSize={20}
              title="添加到我的喜欢或歌单"
            />

            <button
              type="button"
              className="af-fm-action-primary"
              onClick={handlePlayPause}
              aria-label={isPlaying ? '暂停' : '播放'}
              title={isPlaying ? '暂停' : '播放'}
            >
              {isPlaying ? <Pause size={28} fill="currentColor" aria-hidden="true" /> : <Play size={28} fill="currentColor" aria-hidden="true" />}
            </button>

            <button
              type="button"
              className="af-fm-action-secondary"
              onClick={handleSkip}
              disabled={acting}
              aria-label="下一首"
              title="下一首"
            >
              <SkipForward size={20} aria-hidden="true" />
            </button>
          </div>

          {current.source === 'wy' && (
            <div className="af-fm-community-actions" role="group" aria-label="歌曲扩展操作">
              <button
                type="button"
                className="af-fm-chip-btn"
                onClick={() => setCommunityModal('comments')}
              >
                <MessageSquare size={14} aria-hidden="true" />
                <span>歌曲评论</span>
              </button>
              <button
                type="button"
                className="af-fm-chip-btn"
                onClick={() => setCommunityModal('similar')}
              >
                <Sparkles size={14} aria-hidden="true" />
                <span>相似歌曲</span>
              </button>
              {currentMvId && (
                <button
                  type="button"
                  className="af-fm-chip-btn"
                  onClick={() => setCommunityModal('mv')}
                >
                  <Film size={14} aria-hidden="true" />
                  <span>播放 MV</span>
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {upcoming.length > 0 && (
        <div className="af-fm-upcoming">
          <h3>接下来</h3>
          <ul>
            {upcoming.slice(0, 5).map((track, idx) => (
              <li key={`${track.source}:${track.id}:${idx}`}>
                <span className="af-fm-upcoming-num">{idx + 1}</span>
                <span className="af-fm-upcoming-name">{track.name}</span>
                <span className="af-fm-upcoming-artist">{track.singer}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <SongCommentsModal
        open={communityModal === 'comments'}
        song={current}
        onClose={() => setCommunityModal(null)}
      />
      <SimilarSongsModal
        open={communityModal === 'similar'}
        song={current}
        onClose={() => setCommunityModal(null)}
      />
      <MvPlayerModal
        open={communityModal === 'mv'}
        song={mvSong}
        onClose={() => setCommunityModal(null)}
      />

      <style>{`
        /* 横向留白由 .af-content-scroll 统一给（32px），这里只保留纵向节奏 */
        .af-fm-view {
          padding: 32px 0;
          max-width: 1200px;
          margin: 0 auto;
          container: fm / inline-size;
        }
        .af-fm-header {
          margin-bottom: 32px;
        }
        .af-fm-header h1 {
          font-size: 32px;
          font-weight: 700;
          margin: 8px 0;
          color: var(--af-text-primary);
        }
        .af-fm-header p {
          color: var(--af-text-secondary);
          font-size: 14px;
        }
        .af-fm-stage {
          display: flex;
          gap: 40px;
          align-items: center;
          padding: 32px;
          background: var(--af-bg-secondary);
          border-radius: var(--af-radius-xl);
          margin-bottom: 32px;
        }
        .af-fm-cover {
          width: 240px;
          height: 240px;
          border-radius: var(--af-radius-lg);
          overflow: hidden;
          background: var(--af-bg-hover);
          flex-shrink: 0;
          box-shadow: 0 12px 40px rgba(0,0,0,.25);
        }
        .af-fm-cover img {
          width: 100%;
          height: 100%;
          object-fit: cover;
        }
        .af-fm-cover .af-cover-placeholder {
          width: 100%;
          height: 100%;
          display: flex;
          align-items: center;
          justify-content: center;
          color: var(--af-text-tertiary);
        }
        .af-fm-info {
          flex: 1;
          min-width: 0;
        }
        .af-fm-track-title {
          font-size: 24px;
          font-weight: 700;
          color: var(--af-text-primary);
          margin-bottom: 8px;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .af-fm-track-artist {
          font-size: 16px;
          color: var(--af-text-secondary);
          margin-bottom: 4px;
        }
        .af-fm-track-album {
          font-size: 14px;
          color: var(--af-text-tertiary);
          margin-bottom: 24px;
        }
        .af-fm-actions {
          display: flex;
          gap: 16px;
          align-items: center;
          margin-top: 28px;
        }
        .af-fm-action-secondary,
        .af-fm-action-primary {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          border: 1px solid transparent;
          cursor: pointer;
          transition:
            background var(--af-transition-fast),
            border-color var(--af-transition-fast),
            color var(--af-transition-fast),
            transform var(--af-transition-fast),
            box-shadow var(--af-transition-fast),
            opacity var(--af-transition-fast);
        }
        .af-fm-action-secondary {
          width: 44px;
          height: 44px;
          border-radius: var(--af-button-radius);
          border-color: var(--af-button-secondary-border);
          background: var(--af-button-secondary-bg);
          color: var(--af-text-secondary);
        }
        .af-fm-action-primary {
          width: 64px;
          height: 64px;
          border-radius: 20px;
          border-color: var(--af-button-secondary-border);
          background: var(--af-button-secondary-bg);
          color: var(--af-text-primary);
          box-shadow: var(--af-button-secondary-shadow);
        }
        .af-fm-action-secondary:hover:not(:disabled),
        .af-fm-action-primary:hover {
          transform: translateY(-1px);
        }
        .af-fm-action-secondary:hover:not(:disabled) {
          border-color: var(--af-button-secondary-hover-border);
          background: var(--af-button-secondary-hover-bg);
          color: var(--af-text-primary);
        }
        .af-fm-action-primary:hover {
          border-color: var(--af-button-secondary-hover-border);
          background: var(--af-button-secondary-hover-bg);
        }
        .af-fm-action-secondary:disabled {
          opacity: 0.5;
          cursor: not-allowed;
        }
        .af-fm-action-secondary.af-liked {
          color: var(--af-accent-strong);
          border-color: var(--af-button-active-border);
          background: var(--af-button-active-bg);
          box-shadow: var(--af-button-active-shadow);
        }
        .af-fm-community-actions {
          display: flex;
          flex-wrap: wrap;
          gap: 8px;
          margin-top: 14px;
        }
        .af-fm-chip-btn {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          padding: 6px 12px;
          border: 1px solid var(--af-border-secondary);
          border-radius: var(--af-radius-full);
          background: transparent;
          color: var(--af-text-secondary);
          font: inherit;
          font-size: var(--af-font-size-xs);
          font-weight: 500;
          cursor: pointer;
          transition: background var(--af-transition-fast), color var(--af-transition-fast), border-color var(--af-transition-fast);
        }
        .af-fm-chip-btn:hover {
          background: var(--af-bg-hover);
          border-color: var(--af-border-primary);
          color: var(--af-text-primary);
        }
        .af-fm-chip-btn:focus-visible {
          outline: 2px solid var(--af-border-focus);
          outline-offset: 2px;
        }
        .af-fm-upcoming h3 {
          font-size: 16px;
          font-weight: 600;
          color: var(--af-text-secondary);
          margin-bottom: 12px;
        }
        .af-fm-upcoming ul {
          list-style: none;
          padding: 0;
          margin: 0;
        }
        .af-fm-upcoming li {
          display: grid;
          grid-template-columns: 32px minmax(0,2fr) minmax(0,1fr);
          gap: 16px;
          padding: 8px 12px;
          border-radius: var(--af-radius-sm);
          color: var(--af-text-secondary);
          font-size: 13px;
        }
        .af-fm-upcoming li:hover {
          background: var(--af-bg-hover);
        }
        .af-fm-upcoming-num {
          color: var(--af-text-tertiary);
          font-variant-numeric: tabular-nums;
        }
        .af-fm-upcoming-name {
          color: var(--af-text-primary);
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .af-fm-upcoming-artist {
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        @container fm (max-width: 640px) {
          .af-fm-stage {
            flex-direction: column;
            align-items: flex-start;
            gap: 20px;
            padding: 20px;
          }
          .af-fm-cover {
            width: 180px;
            height: 180px;
          }
          .af-fm-info {
            width: 100%;
          }
          .af-fm-actions {
            flex-wrap: wrap;
            gap: 12px;
            margin-top: 20px;
          }
        }
      `}</style>
    </div>
  );
}
