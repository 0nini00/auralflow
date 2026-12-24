import React, { useEffect, useRef, useState } from 'react';
import { usePlayerStore } from '@/stores/playerStore';
import { useFavoritesStore } from '@/stores/favoritesStore';
import { useInterpolatedPlaybackProgress } from '@/hooks/useInterpolatedPlaybackProgress';
import { useSleepTimerStore } from '@/stores/sleepTimerStore';
import { useUiStore } from '@/stores/uiStore';
import { ImmersiveLyricsOverlay } from '@/components/ImmersiveLyricsOverlay';
import { SongAddMenuButton } from '@/components/SongAddMenuButton';
import { showToast } from '@/components/ui/Toast';
import { toggleDesktopLyricFromPlayer } from '@/utils/desktopLyricToggle';
import { getNextPlayMode, getPlayModeControl } from '@/services/playback/playModeControl';
import { PLAYER_COVER_CSS_SIZE, coverSrc } from '@/utils/imageReferrerPolicy';
import { formatTime } from '@/utils/formatTime';
import {
  Play,
  Pause,
  Loader2,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
  Repeat,
  Repeat1,
  Shuffle,
  ListMusic,
  Timer,
  Mic2,
  Heart,
  X,
} from 'lucide-react';
import { TAURI_EVENTS, getLyricWindowState, isLyricWindowOpen, listenTauriEvent } from '@lx/tauri-bridge';
import { useArtworkAmbience } from '@/hooks/useArtworkAmbience';
import { useScrubSeek } from '@/hooks/useScrubSeek';

export const PlayerBar: React.FC = () => {
  // 窄选择器：整店订阅会让任何一次 store 变化（含每 250ms 的进度锚点）都重渲染整条播放栏。
  const currentTrack = usePlayerStore((s) => s.current);
  const status = usePlayerStore((s) => s.status);
  const duration = usePlayerStore((s) => s.duration);
  const volume = usePlayerStore((s) => s.volume);
  const isMuted = usePlayerStore((s) => s.isMuted);
  const playbackRate = usePlayerStore((s) => s.playbackRate);
  const repeatMode = usePlayerStore((s) => s.repeatMode);
  const isShuffle = usePlayerStore((s) => s.isShuffle);
  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const storeToggleMute = usePlayerStore((s) => s.toggleMute);
  const setVolume = usePlayerStore((s) => s.setVolume);
  const next = usePlayerStore((s) => s.next);
  const previous = usePlayerStore((s) => s.prev);
  const setPlayMode = usePlayerStore((s) => s.setPlayMode);
  const setProgress = usePlayerStore((s) => s.setProgress);
  const playbackNotice = usePlayerStore((s) => s.playbackNotice);
  const playbackError = usePlayerStore((s) => s.error);

  const nowPlayingOpen = useUiStore((s) => s.nowPlayingOpen);
  const toggleNowPlaying = useUiStore((s) => s.toggleNowPlaying);
  const isCurrentFavorite = useFavoritesStore((s) =>
    currentTrack ? s.favorites.some((item) => item.source === currentTrack.source && item.id === currentTrack.id) : false,
  );
  const toggleFavorite = useFavoritesStore((s) => s.toggleFavorite);

  const isPlaying = status === 'playing';

  const sleepMode = useSleepTimerStore((s) => s.mode);
  const sleepRemainingSec = useSleepTimerStore((s) => s.remainingSec);
  const sleepRemainingSongs = useSleepTimerStore((s) => s.remainingSongs);
  const startTimer = useSleepTimerStore((s) => s.startTimer);
  const startSongs = useSleepTimerStore((s) => s.startSongs);
  const cancelSleep = useSleepTimerStore((s) => s.cancel);
  const [sleepMenuOpen, setSleepMenuOpen] = useState(false);
  const sleepTriggerRef = useRef<HTMLButtonElement | null>(null);
  const [lyricOpen, setLyricOpen] = useState(false);
  const [lyricLocked, setLyricLocked] = useState(false);
  const [lyricError, setLyricError] = useState('');
  const [dismissedPlaybackError, setDismissedPlaybackError] = useState<string | null>(null);
  // 错误提示定时器句柄：连续失败时先清旧的再定新的，卸载时清理，避免旧定时器提前清掉新错误。
  const lyricErrorTimerRef = useRef<number | null>(null);
  useEffect(() => () => {
    if (lyricErrorTimerRef.current !== null) window.clearTimeout(lyricErrorTimerRef.current);
  }, []);
  const [immersiveLyricsOpen, setImmersiveLyricsOpen] = useState(false);
  const trackKey = currentTrack ? `${currentTrack.source}:${currentTrack.id}` : '';
  // 切歌或错误恢复后清空已关闭记录，避免新歌曲或重试遇到同类错误时被永久隐藏。
  useEffect(() => {
    setDismissedPlaybackError(null);
  }, [trackKey]);
  useEffect(() => {
    if (!playbackError) setDismissedPlaybackError(null);
  }, [playbackError]);

  useEffect(() => {
    void isLyricWindowOpen().then(setLyricOpen).catch(() => undefined);
    void getLyricWindowState()
      .then((state) => setLyricLocked(state.locked))
      .catch(() => undefined);
    const unlistenOpenPromise = listenTauriEvent(TAURI_EVENTS.lyricWindowOpenChanged, (payload) => {
      setLyricOpen(payload.open);
    });
    // 锁定是歌词窗的运行时状态，由 Rust 在变化时通知。
    const unlistenLockPromise = listenTauriEvent(TAURI_EVENTS.lyricSettingsChanged, (payload) => {
      setLyricLocked(payload.lyricLocked);
    });
    return () => {
      void unlistenOpenPromise.then((unlisten) => unlisten()).catch(() => undefined);
      void unlistenLockPromise.then((unlisten) => unlisten()).catch(() => undefined);
    };
  }, []);

  const sleepLabel = sleepMode === 'timer'
    ? `${Math.ceil(sleepRemainingSec / 60)} 分钟后关闭`
    : sleepMode === 'songs'
      ? `${sleepRemainingSongs} 首后关闭`
      : '定时关闭';

  const playModeControl = getPlayModeControl({ repeatMode, isShuffle });

  const handleTrackPlay = () => {
    togglePlay();
  };

  const handlePlayModeToggle = () => {
    setPlayMode(getNextPlayMode(playModeControl.id));
  };

  const handleVolumeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const newVolume = parseFloat(e.target.value);
    setVolume(newVolume);
  };

  const handleLyricToggle = async () => {
    try {
      const result = await toggleDesktopLyricFromPlayer(undefined, {
        knownOpen: lyricOpen,
        knownLocked: lyricLocked,
      });
      setLyricOpen(result.open);
      setLyricLocked(result.locked);
      window.setTimeout(() => {
        void isLyricWindowOpen().then(setLyricOpen).catch(() => undefined);
      }, 120);
    } catch (error) {
      // 失败时保持原状态并提示原因，不能静默写成“已关闭”误导用户。
      setLyricError(`桌面歌词失败：${error instanceof Error ? error.message : String(error)}`);
      if (lyricErrorTimerRef.current !== null) window.clearTimeout(lyricErrorTimerRef.current);
      lyricErrorTimerRef.current = window.setTimeout(() => {
        lyricErrorTimerRef.current = null;
        setLyricError('');
      }, 4000);
    }
  };

  useEffect(() => {
    if (!sleepMenuOpen || typeof window === 'undefined') return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setSleepMenuOpen(false);
      sleepTriggerRef.current?.focus();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [sleepMenuOpen]);

  // 必须在 early return 之前调用（hooks 规则）；无当前歌曲时它会清掉氛围变量。
  useArtworkAmbience();

  // 无歌时保留同高占位：播放条整条消失/出现会让内容区高度跳 88px。
  if (!currentTrack) return <div className="af-player-bar af-player-bar-empty" aria-hidden="true" />;

  const coverUrl = coverSrc(currentTrack.img || currentTrack.picUrl || '', PLAYER_COVER_CSS_SIZE);
  const lyricButtonLabel = lyricOpen
    ? lyricLocked
      ? '解锁桌面歌词'
      : '关闭桌面歌词'
    : '打开桌面歌词';

  return (
    <>
      <div className="af-player-bar">
        <div className="af-player-left">
          <div
            className="af-track-cover-wrapper"
            onClick={() => setImmersiveLyricsOpen(true)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') setImmersiveLyricsOpen(true);
            }}
            role="button"
            tabIndex={0}
            aria-label="打开整页歌词播放"
          >
            {coverUrl ? (
              <img src={coverUrl} alt={currentTrack.name} className="af-track-cover" />
            ) : (
              <div className="af-track-cover-placeholder">
                <svg width="22" height="22" fill="currentColor" viewBox="0 0 20 20">
                  <path d="M18 3a1 1 0 00-1.196-.98l-10 2A1 1 0 006 5v9.114A4.369 4.369 0 005 14c-1.657 0-3 .895-3 2s1.343 2 3 2 3-.895 3-2V7.82l8-1.6v5.894A4.37 4.37 0 0015 12c-1.657 0-3 .895-3 2s1.343 2 3 2 3-.895 3-2V3z" />
                </svg>
              </div>
            )}
          </div>
          <div className="af-track-details">
            <div className="af-track-name" title={currentTrack.name}>{currentTrack.name}</div>
            <div className="af-track-artist" title={currentTrack.singer}>{currentTrack.singer}</div>
            {playbackNotice && (
              <div className="af-track-notice" role="status">
                {playbackNotice}
              </div>
            )}
            {playbackError && dismissedPlaybackError !== playbackError && (
              <div className="af-track-notice af-track-notice-error af-track-error-row" role="alert">
                <span className="af-track-error-text" title={playbackError}>{playbackError}</span>
                <button
                  type="button"
                  className="af-track-error-action"
                  onClick={() => {
                    setDismissedPlaybackError(null);
                    handleTrackPlay();
                  }}
                >
                  重试
                </button>
                <button
                  type="button"
                  className="af-track-error-dismiss"
                  aria-label="关闭播放错误提示"
                  onClick={() => setDismissedPlaybackError(playbackError)}
                >
                  <X size={12} aria-hidden="true" />
                </button>
              </div>
            )}
            {lyricError && (
              <div className="af-track-notice af-track-notice-error" role="alert">
                {lyricError}
              </div>
            )}
          </div>
        </div>

        <div className="af-player-center">
          <div className="af-control-buttons">
            <button
              onClick={handlePlayModeToggle}
              className={`af-control-btn ${playModeControl.id !== 'sequence' ? 'af-active' : ''}`}
              aria-label={`播放模式：${playModeControl.label}`}
              data-tooltip={playModeControl.label}
            >
              {playModeControl.id === 'shuffle' ? (
                <Shuffle size={16} />
              ) : playModeControl.id === 'single-loop' ? (
                <Repeat1 size={16} />
              ) : (
                <Repeat size={16} />
              )}
            </button>

            <button onClick={previous} className="af-control-btn" aria-label="上一首" data-tooltip="上一首">
              <SkipBack size={18} fill="currentColor" />
            </button>

            <button
              onClick={handleTrackPlay}
              className="af-play-button"
              aria-label={isPlaying ? '暂停' : '播放'}
              data-tooltip={isPlaying ? '暂停' : '播放'}
            >
              {status === "loading" ? (
                <Loader2 size={19} className="af-spin" />
              ) : isPlaying ? (
                <Pause size={19} fill="currentColor" />
              ) : (
                <Play size={19} fill="currentColor" />
              )}
            </button>

            <button onClick={next} className="af-control-btn" aria-label="下一首" data-tooltip="下一首">
              <SkipForward size={18} fill="currentColor" />
            </button>

            <button
              onClick={toggleNowPlaying}
              className={`af-control-btn ${nowPlayingOpen ? 'af-active' : ''}`}
              aria-label="播放队列"
              data-tooltip="播放队列"
              aria-pressed={nowPlayingOpen}
            >
              <ListMusic size={17} />
            </button>
          </div>

          <PlayerProgressBar
            trackKey={trackKey}
            status={status}
            duration={duration}
            playbackRate={playbackRate}
            setProgress={setProgress}
          />
        </div>

        <div className="af-player-right">
          {playbackRate !== 1 && (
            <span
              className="af-playback-rate-badge"
              title={`当前播放速度 ${playbackRate}x`}
              aria-label={`当前播放速度 ${playbackRate} 倍`}
            >
              {playbackRate}x
            </span>
          )}
          {/* 一键喜欢/取消喜欢当前曲目，与添加到歌单菜单并排 */}
          <button
            type="button"
            onClick={() => {
              const wasFavorite = isCurrentFavorite;
              toggleFavorite(currentTrack);
              showToast(wasFavorite ? '已从我的喜欢移除' : '已加入我的喜欢');
            }}
            className={`af-control-btn af-favorite-toggle-btn ${isCurrentFavorite ? 'af-active' : ''}`}
            aria-label={isCurrentFavorite ? '取消喜欢当前歌曲' : '喜欢当前歌曲'}
            aria-pressed={isCurrentFavorite}
            data-tooltip={isCurrentFavorite ? '取消喜欢' : '喜欢'}
          >
            <Heart size={17} fill={isCurrentFavorite ? 'currentColor' : 'none'} aria-hidden="true" />
          </button>
          {/* 添加到我的喜欢/歌单：与右侧图标同尺寸，排在最左，紧贴中间控制区 */}
          <SongAddMenuButton
            song={currentTrack}
            className="af-control-btn"
            iconSize={17}
            title="添加到我的喜欢或歌单"
          />
          <button
            onClick={() => { void handleLyricToggle(); }}
            className={`af-control-btn ${lyricOpen ? 'af-active' : ''}`}
            aria-label={lyricButtonLabel}
            data-tooltip={lyricButtonLabel}
          >
            <Mic2 size={17} />
          </button>

          <div className="af-sleep-timer-wrapper">
            <button
              ref={sleepTriggerRef}
              type="button"
              onClick={() => setSleepMenuOpen((v) => !v)}
              className={`af-control-btn ${sleepMode !== 'off' ? 'af-active' : ''}`}
              aria-label={sleepLabel}
              aria-haspopup="menu"
              aria-expanded={sleepMenuOpen}
              data-tooltip={sleepLabel}
            >
              <Timer size={17} />
            </button>
            {sleepMenuOpen && (
              <>
                <div
                  className="af-sleep-backdrop"
                  onClick={() => setSleepMenuOpen(false)}
                  aria-hidden="true"
                />
                <div className="af-sleep-menu" role="menu">
                  <div className="af-sleep-menu-title">{sleepLabel}</div>
                  {[15, 30, 45, 60].map((m) => (
                    <button
                      key={m}
                      className="af-sleep-menu-item"
                      onClick={() => { startTimer(m); setSleepMenuOpen(false); }}
                    >
                      {m} 分钟后关闭
                    </button>
                  ))}
                  <button
                    className="af-sleep-menu-item"
                    onClick={() => { startSongs(1); setSleepMenuOpen(false); }}
                  >
                    播完当前歌曲
                  </button>
                  <button
                    className="af-sleep-menu-item"
                    onClick={() => { startSongs(10); setSleepMenuOpen(false); }}
                  >
                    10 首后关闭
                  </button>
                  {sleepMode !== 'off' && (
                    <button
                      className="af-sleep-menu-item af-sleep-menu-cancel"
                      onClick={() => { cancelSleep(); setSleepMenuOpen(false); }}
                    >
                      取消定时
                    </button>
                  )}
                </div>
              </>
            )}
          </div>

          <div className="af-player-volume">
            <button
              onClick={storeToggleMute}
              className="af-control-btn"
              aria-label={isMuted ? '取消静音' : '静音'}
            >
              {isMuted || volume === 0 ? <VolumeX size={17} /> : <Volume2 size={17} />}
            </button>
            <div className="af-volume-track">
              <div
                className="af-volume-fill"
                style={{ width: `${volume * 100}%` }}
              />
              <input
                type="range"
                min="0"
                max="1"
                step="0.01"
                value={volume}
                onChange={handleVolumeChange}
                className="af-volume-input"
                aria-label="音量"
              />
            </div>
          </div>
        </div>
      </div>
      <ImmersiveLyricsOverlay
        open={immersiveLyricsOpen}
        onClose={() => setImmersiveLyricsOpen(false)}
      />
    </>
  );
};

interface PlayerProgressBarProps {
  trackKey: string;
  status: 'idle' | 'loading' | 'playing' | 'paused' | 'error';
  duration: number;
  playbackRate: number;
  setProgress: (progress: number) => void;
}

/**
 * 独立进度条叶子：60fps 帧插值与进度拖动完全收敛在此，
 * 播放期间不再每帧重渲染整条 PlayerBar（封面、按钮、弹窗与沉浸页）。
 */
function PlayerProgressBar({ trackKey, status, duration, playbackRate, setProgress }: PlayerProgressBarProps) {
  const storeProgress = usePlayerStore((s) => s.progress);
  const progressSampledAt = usePlayerStore((s) => s.progressSampledAt);
  const interpolatedProgress = useInterpolatedPlaybackProgress({
    status,
    progress: storeProgress,
    progressSampledAt,
    duration,
    playbackRate,
  });
  const currentTime = status === 'playing' ? interpolatedProgress : storeProgress;
  const scrubSeek = useScrubSeek({ onSeek: setProgress, currentTime, trackKey });
  const displayTime = scrubSeek.isScrubbing ? scrubSeek.scrubValue : currentTime;

  return (
    <div className="af-progress-bar">
      <span className="af-time">{formatTime(displayTime)}</span>
      <div className="af-progress-track">
        <div
          className="af-progress-fill"
          style={{ width: `${duration ? (displayTime / duration) * 100 : 0}%` }}
        />
        <input
          type="range"
          min="0"
          max={duration || 0}
          value={displayTime || 0}
          onChange={(e) => scrubSeek.onChange(Number(e.target.value))}
          onPointerDown={() => scrubSeek.onSeekStart()}
          onPointerUp={scrubSeek.onSeekEnd}
          onPointerCancel={scrubSeek.cancel}
          onBlur={scrubSeek.cancel}
          className="af-progress-input"
          aria-label="进度"
        />
      </div>
      <span className="af-time af-time-end">{formatTime(duration)}</span>
    </div>
  );
}
