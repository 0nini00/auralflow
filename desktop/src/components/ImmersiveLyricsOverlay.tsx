import { useDialogFocus } from '@/hooks/useDialogFocus';
import { removeQueueItem } from '@/services/queueEditing';
import { SaveQueueButton, ClearQueueButton, QueueMoveHandle, dropQueueItem } from './QueueTools';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent } from 'react';
import { ImmersivePlayerControls, type ImmersivePlayerControlsHandle, type LyricDisplayOption } from '@/components/ImmersivePlayerControls';
import { ImmersiveBackground } from '@/components/ImmersiveBackground';
import { PlayerVisualizerRenderer } from '@/components/playerVisualizers/PlayerVisualizerRenderer';
import { SongAddMenuButton } from '@/components/SongAddMenuButton';
import { SongCommentsModal } from '@/components/SongCommentsModal';
import { SimilarSongsModal } from '@/components/SimilarSongsModal';
import { MvPlayerModal } from '@/components/MvPlayerModal';
import { Select } from '@/components/ui/Select';
import { useLyrics } from '@/hooks/useLyrics';
import { useSongMvId } from '@/hooks/useSongMvId';
import { getNextPlayMode, getPlayModeControl } from '@/services/playback/playModeControl';
import { resolveImmersiveKeyboardAction } from '@/services/playback/immersiveKeyboard';
import {
  getLyricAnimationIntensityScale,
  normalizeLyricAnimationIntensity,
} from '@/services/lyrics/animationIntensity';
import { updateSettings, useSettingsStore } from '@/stores/settingsStore';
import { usePlayerStore } from '@/stores/playerStore';
import { IMMERSIVE_BACKGROUND_OPTIONS, useThemeStore, type ImmersiveBackgroundMode } from '@/stores/themeStore';
import { buildMusicShareText } from '@/utils/shareLink';
import { toggleDesktopLyricFromPlayer } from '@/utils/desktopLyricToggle';
import { IMMERSIVE_COVER_CSS_SIZE, coverSrc } from '@/utils/imageReferrerPolicy';
import { useWindowDrag } from '@/hooks/useWindowDrag';
import { Film, MessageSquare, Sparkles, Waves, X } from 'lucide-react';
import { TAURI_EVENTS, getLyricWindowState, isLyricWindowOpen, listenTauriEvent } from '@lx/tauri-bridge';

interface ImmersiveLyricsOverlayProps {
  open: boolean;
  onClose: () => void;
}


function buildCssUrl(url: string): string {
  return `url(${JSON.stringify(url)})`;
}

function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return true;
  if (target instanceof HTMLSelectElement || target.isContentEditable) return true;
  return Boolean(target.closest("input, textarea, select, [contenteditable=''], [contenteditable='true']"));
}

export function ImmersiveLyricsOverlay({
  open,
  onClose,
}: ImmersiveLyricsOverlayProps) {
  return open ? <ImmersiveLyricsContent open onClose={onClose} /> : null;
}

// 关闭时卸载内容，使播放器订阅、歌词请求与动画时钟一起释放；再次打开重新读取设置。
function ImmersiveLyricsContent({ open, onClose }: ImmersiveLyricsOverlayProps) {
  const immersiveBackground = useThemeStore((state) => state.immersiveBackground);
  const patchAppearance = useThemeStore((state) => state.patchAppearance);
  const [backgroundError, setBackgroundError] = useState('');
  const reportBackgroundError = useCallback((message: string) => {
    setBackgroundError(message);
  }, []);
  const handleBackgroundChange = (mode: ImmersiveBackgroundMode) => {
    if (mode === 'cover') setBackgroundError('');
    patchAppearance({ immersiveBackground: mode });
  };
  // 窄选择器：整店订阅会让任何 store 变化都重渲染整页（含整篇歌词与可视化）。
  const currentTrack = usePlayerStore((s) => s.current);
  const queue = usePlayerStore((s) => s.queue);
  const currentIndex = usePlayerStore((s) => s.currentIndex);
  const status = usePlayerStore((s) => s.status);
  const playbackError = usePlayerStore((s) => s.error);
  const progress = usePlayerStore((s) => s.progress);
  const progressSampledAt = usePlayerStore((s) => s.progressSampledAt);
  const duration = usePlayerStore((s) => s.duration);
  const volume = usePlayerStore((s) => s.volume);
  const isMuted = usePlayerStore((s) => s.isMuted);
  const playbackRate = usePlayerStore((s) => s.playbackRate);
  const repeatMode = usePlayerStore((s) => s.repeatMode);
  const isShuffle = usePlayerStore((s) => s.isShuffle);
  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const toggleMute = usePlayerStore((s) => s.toggleMute);
  const setVolume = usePlayerStore((s) => s.setVolume);
  const setProgress = usePlayerStore((s) => s.setProgress);
  const setPlaybackRate = usePlayerStore((s) => s.setPlaybackRate);
  const setPlayMode = usePlayerStore((s) => s.setPlayMode);
  const playByIndex = usePlayerStore((s) => s.playByIndex);
  const prev = usePlayerStore((s) => s.prev);
  const next = usePlayerStore((s) => s.next);

  // 设置读不到时沉浸页仍然可用：歌词按最朴素的样子显示（不带译文/读音、字体用样式表自带的、
  // 不偏移），显示开关禁用——此时没有真实值可切换，更不能把这些占位写回设置。
  const settingsLoaded = useSettingsStore((s) => s.settings !== null);
  const showTranslation = useSettingsStore((s) => s.settings?.lyricShowTranslation === true);
  const showRomanization = useSettingsStore((s) => s.settings?.lyricShowRomanization === true);
  const showRuby = useSettingsStore((s) => s.settings?.lyricShowRuby === true);
  const immersiveLyricFontFamily = useSettingsStore((s) => s.settings?.immersiveLyricFontFamily);
  const animationIntensity = useSettingsStore((s) => normalizeLyricAnimationIntensity(s.settings?.lyricAnimationIntensity));
  const manualOffsetMs = useSettingsStore((s) => s.settings?.lyricManualOffsetMs ?? 0);
  const [lyricError, setLyricError] = useState('');
  const [shareStatus, setShareStatus] = useState('');
  const [panelOpen, setPanelOpen] = useState(false);
  const [communityModal, setCommunityModal] = useState<'comments' | 'similar' | 'mv' | null>(null);
  const [lyricSettingsPending, setLyricSettingsPending] = useState(false);
  const controlsRef = useRef<ImmersivePlayerControlsHandle>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  useDialogFocus({ open, containerRef: dialogRef, onClose: () => {
    if (!controlsRef.current?.dismissPanel()) onClose();
  } });
  const [desktopLyricOpen, setDesktopLyricOpen] = useState(false);
  const [desktopLyricLocked, setDesktopLyricLocked] = useState(false);
  const [isScrubbing, setIsScrubbing] = useState(false);

  const windowDrag = useWindowDrag();
  const isPlaying = status === 'playing';
  const coverUrl = coverSrc(currentTrack?.img || currentTrack?.picUrl || '', IMMERSIVE_COVER_CSS_SIZE);
  const playModeControl = getPlayModeControl({ repeatMode, isShuffle });
  const playbackClock = useMemo(() => ({ status, progress, updatedAt: progressSampledAt, duration, playbackRate }),
    [status, progress, progressSampledAt, duration, playbackRate]);
  const lyricTime = progress + manualOffsetMs / 1000;
  const { lyrics, currentLine: currentLyricIndex } = useLyrics(currentTrack, lyricTime);
  const currentMvId = useSongMvId(currentTrack, open);
  const mvTrack = currentTrack && currentMvId ? { ...currentTrack, mvId: currentMvId } : currentTrack;

  useEffect(() => {
    if (!open) return;

    const previousOverflow = document.body.style.overflow;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (communityModal) return;
      const action = resolveImmersiveKeyboardAction(event);
      if (!action) return;
      if (action !== 'close' && (isEditableKeyboardTarget(event.target) || document.querySelector('.af-dialog-overlay'))) return;
      if (action === 'toggle-play' && event.target instanceof HTMLElement
        && event.target.closest('button, a, [role="button"], [role="menuitem"]')) return;
      // 收藏/歌单菜单及 portal 对话框拥有自己的 Escape 监听，先让最上层关闭。
      if (action === 'close' && document.querySelector('.af-add-menu, .af-dialog-overlay')) {
        event.preventDefault();
        return;
      }

      event.preventDefault();
      const player = usePlayerStore.getState();
      switch (action) {
        case 'close':
          if (controlsRef.current?.dismissPanel()) break;
          onClose();
          break;
        case 'toggle-play':
          player.togglePlay();
          break;
        // duration 未知（0）时曲目尚未解析，seek 只会跳到 0：直接忽略。
        case 'seek-backward':
          if (player.duration > 0) player.setProgress(Math.max(0, player.progress - 5));
          break;
        case 'seek-forward': {
          if (player.duration <= 0) break;
          player.setProgress(Math.min(player.duration, player.progress + 5));
          break;
        }
        case 'previous':
          void player.prev();
          break;
        case 'next':
          void player.next();
          break;
        case 'volume-up':
          player.setVolume(Math.min(1, player.volume + 0.1));
          break;
        case 'volume-down':
          player.setVolume(Math.max(0, player.volume - 0.1));
          break;
        case 'toggle-mute':
          player.toggleMute();
          break;
      }
    };

    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [communityModal, onClose, open]);

  useEffect(() => {
    if (!open) return;

    void isLyricWindowOpen().then(setDesktopLyricOpen).catch(() => undefined);
    void getLyricWindowState()
      .then((state) => setDesktopLyricLocked(state.locked))
      .catch(() => undefined);
    const unlistenOpenPromise = listenTauriEvent(TAURI_EVENTS.lyricWindowOpenChanged, (payload) => {
      setDesktopLyricOpen(payload.open);
    });
    // 锁定是歌词窗的运行时状态，由 Rust 在变化时通知。
    const unlistenLockPromise = listenTauriEvent(TAURI_EVENTS.lyricSettingsChanged, (payload) => {
      setDesktopLyricLocked(payload.lyricLocked);
    });
    return () => {
      void unlistenOpenPromise.then((unlisten) => unlisten()).catch(() => undefined);
      void unlistenLockPromise.then((unlisten) => unlisten()).catch(() => undefined);
    };
  }, [open]);

  // 两阶段 scrub：onSeek 只在拖动抬起（或键盘/无障碍直接操作）时提交一次；
  // 拖动中的预览由 ImmersivePlayerControls 的本地草稿承担。
  const handleSeek = (nextProgress: number) => setProgress(nextProgress);

  const handleSeekEnd = () => setIsScrubbing(false);
  const closeControlPopovers = () => { controlsRef.current?.dismissPanel(); };
  const handlePlayModeToggle = () => {
    closeControlPopovers();
    setPlayMode(getNextPlayMode(playModeControl.id));
  };

  const handleLyricDisplayToggle = async (option: LyricDisplayOption) => {
    const options = {
      translation: { key: 'lyricShowTranslation', value: showTranslation, label: '译文' },
      romanization: { key: 'lyricShowRomanization', value: showRomanization, label: '罗马音' },
      ruby: { key: 'lyricShowRuby', value: showRuby, label: '注音' },
    } as const;
    const setting = options[option];
    setLyricSettingsPending(true);
    setLyricError('');
    try {
      await updateSettings({ [setting.key]: !setting.value });
    } catch (error) {
      setLyricError(`${setting.label}设置失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setLyricSettingsPending(false);
    }
  };

  const handleLyricLineSeek = useCallback((lineTimeSeconds: number) => {
    const raw = Math.max(0, lineTimeSeconds - manualOffsetMs / 1000);
    setProgress(duration > 0 ? Math.min(duration, raw) : raw);
  }, [duration, manualOffsetMs, setProgress]);

  const handleLyricOffsetChange = async (nextMs: number) => {
    const clamped = Math.max(-2000, Math.min(2000, Math.round(nextMs / 50) * 50));
    setLyricSettingsPending(true);
    setLyricError('');
    try {
      await updateSettings({ lyricManualOffsetMs: clamped });
    } catch (error) {
      setLyricError(`歌词偏移设置失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setLyricSettingsPending(false);
    }
  };

  const handleDesktopLyricToggle = () => {
    void toggleDesktopLyricFromPlayer(undefined, {
      knownOpen: desktopLyricOpen,
      knownLocked: desktopLyricLocked,
    })
      .then((result) => {
        setDesktopLyricOpen(result.open);
        setDesktopLyricLocked(result.locked);
        window.setTimeout(() => {
          void isLyricWindowOpen().then(setDesktopLyricOpen).catch(() => undefined);
        }, 120);
      })
      .catch((error) => {
        setLyricError(`桌面歌词失败：${error instanceof Error ? error.message : String(error)}`);
      });
  };

  const handleShare = async () => {
    if (!currentTrack) return;
    try {
      await navigator.clipboard.writeText(buildMusicShareText(currentTrack));
      setShareStatus('已复制');
      window.setTimeout(() => setShareStatus(''), 1600);
    } catch {
      setShareStatus('复制失败');
      window.setTimeout(() => setShareStatus(''), 1600);
    }
  };

  /**
   * 沉浸页是 fixed inset:0 的全窗表面，会把顶栏整个盖住 —— 而顶栏是唯一的窗口拖拽区，
   * 于是打开它之后窗口就拖不动了，只能先退出。这里把拖拽接回页面：
   * 空白处（封面、留白）按下即拖窗口、双击最大化；
   * 歌词区（自身支持拖拽滚动）、底部控件条、浮层面板里不接管，避免抢事件。
   * 「添加到」菜单是 portal 到 body 的固定遮罩，DOM 上不在上面任何一个容器里，
   * 但按下它时事件会经 React 树冒泡到这里 —— 不排除就会去调 startDragging，
   * 系统级拖动捕获了鼠标，随后的 click 永远不来，点空白关不掉菜单。
   */
  const isWindowDragExcluded = (target: EventTarget | null) =>
    Boolean((target as HTMLElement | null)?.closest?.(
      '.af-immersive-lyric-section, .af-immersive-controls, .af-immersive-popover, .af-add-menu-backdrop, .af-add-menu, .af-song-context-menu, .af-dialog-overlay, .af-dialog',
    ));

  const handleWindowDragStart = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (isWindowDragExcluded(event.target)) return;
    windowDrag.onMouseDown(event);
  };

  const handleWindowDragDoubleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (isWindowDragExcluded(event.target)) return;
    windowDrag.onDoubleClick(event);
  };

  if (!open) return null;

  // 拖动中的预览值由 ImmersivePlayerControls 的本地草稿承担，这里始终用实时进度。
  const displayProgress = progress;
  const progressPercent = duration > 0 ? Math.min(100, Math.max(0, (displayProgress / duration) * 100)) : 0;
  const volumePercent = Math.min(100, Math.max(0, volume * 100));
  // 动画强度仅用于歌词过渡，不改变新布局的封面尺寸。
  const animationIntensityScale = getLyricAnimationIntensityScale(animationIntensity);
  const desktopLyricButtonLabel = desktopLyricOpen
    ? desktopLyricLocked
      ? '解锁桌面歌词'
      : '关闭桌面歌词'
    : '打开桌面歌词';

  return (
    <div
      className={[
        'af-immersive-lyrics',
        'af-immersive-visualizer-scrolling',
        // 保留播放态给歌词表现层，不再驱动封面呼吸缩放。
        isPlaying ? 'af-immersive-playing' : '',
      ].filter(Boolean).join(' ')}
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label="沉浸式歌词"
      onMouseDown={handleWindowDragStart}
      onDoubleClick={handleWindowDragDoubleClick}
      data-anim-intensity={animationIntensity}
      data-panel-open={panelOpen}
      data-background={immersiveBackground}
      style={{
        '--af-immersive-progress': `${progressPercent}%`,
        '--af-immersive-volume': `${volumePercent}%`,
        '--af-immersive-lyric-font-family': immersiveLyricFontFamily,
        // 封面取色兜底：取色失败时 --af-artwork-rgb 未定义，回退到主题强调色
        '--af-immersive-artwork-rgb': 'var(--af-artwork-rgb, var(--af-accent-primary-rgb))',
        // 歌词过渡继续使用现有动画强度设置。
        '--af-immersive-anim-scale': animationIntensityScale,
      } as CSSProperties}
    >
      {immersiveBackground === 'cover' ? (
        <>
          {coverUrl && (
            <div
              className="af-immersive-cover-glow"
              style={{ backgroundImage: buildCssUrl(coverUrl) }}
              aria-hidden="true"
            />
          )}
          <div className="af-immersive-noise" aria-hidden="true" />
        </>
      ) : (
        <ImmersiveBackground playing={isPlaying} onError={reportBackgroundError} />
      )}

      {/*
        退出入口：常驻在顶部预留区右侧。以前只藏在「更多」面板里，主操作隐形、也不容易找到；
        这里保持唯一入口，避免两处都能退。
      */}
      <button
        type="button"
        className="af-immersive-exit"
        onClick={onClose}
        aria-label="退出沉浸式播放"
        title="退出沉浸式播放（Esc）"
      >
        <X size={18} aria-hidden="true" />
      </button>
      <main className="af-immersive-stage af-showcase-layout">
        <section className="af-immersive-cover-section" aria-label="歌曲封面">
          <div className="af-immersive-cover">
            {coverUrl ? (
              <img src={coverUrl} alt={currentTrack?.name ?? '歌曲封面'} />
            ) : (
              <div className="af-immersive-cover-placeholder">AuralFlow</div>
            )}
          </div>
          <div className="af-immersive-heading" key={`${currentTrack?.source ?? ''}:${currentTrack?.id ?? ''}`} aria-label="当前歌曲">
            <h1 className="af-immersive-heading-title">{currentTrack?.name ?? '未在播放'}</h1>
            <p className="af-immersive-heading-artist">{currentTrack?.singer || '请选择一首歌曲'}</p>
            <p className="af-immersive-heading-album">{currentTrack?.albumName || '未知专辑'}</p>
          </div>
        </section>
        <section className="af-immersive-lyric-section" aria-label="歌词">
          <PlayerVisualizerRenderer
            currentTrack={currentTrack}
            coverUrl={coverUrl}
            lyrics={lyrics}
            currentLyricIndex={currentLyricIndex}
            currentTime={lyricTime}
            duration={duration}
            progressPercent={progressPercent}
            isPlaying={isPlaying}
            showTranslation={showTranslation}
            showRomanization={showRomanization}
            showRuby={showRuby}
            layoutKey={`${immersiveLyricFontFamily}:${showTranslation}:${showRomanization}:${showRuby}:${animationIntensity}`}
            playbackClock={playbackClock}
            lyricOffsetSeconds={manualOffsetMs / 1000}
            onSeek={handleLyricLineSeek}
          />
        </section>
      </main>

      <ImmersivePlayerControls
        ref={controlsRef}
        playback={{ isPlaying, volume, isMuted, playbackRate, mode: playModeControl }}
        actions={{ togglePlay, toggleMute, setVolume, prev, next, cycleMode: handlePlayModeToggle, setPlaybackRate, share: handleShare }}
        timeline={{
          current: displayProgress,
          duration,
          clock: playbackClock,
          scrubbing: isScrubbing,
          onSeek: handleSeek,
          onSeekStart: () => setIsScrubbing(true),
          onSeekEnd: handleSeekEnd,
        }}
        lyrics={{
          showTranslation,
          showRomanization,
          showRuby,
          pending: lyricSettingsPending || !settingsLoaded,
          onToggle: handleLyricDisplayToggle,
          offsetMs: manualOffsetMs,
          onChangeOffset: handleLyricOffsetChange,
        }}
        queue={{ tracks: queue, currentIndex, play: playByIndex, remove: removeQueueItem,
          tools: <div className="af-queue-tools-row"><SaveQueueButton /><ClearQueueButton /></div>, renderMove: (index, name) => <QueueMoveHandle index={index} name={name} />, onDropItem: dropQueueItem }}
        desktopLyrics={{ open: desktopLyricOpen, label: desktopLyricButtonLabel, toggle: handleDesktopLyricToggle }}
        onPanelOpenChange={setPanelOpen}
        error={[
          playbackError,
          lyricError,
          immersiveBackground !== 'cover' && backgroundError
            ? `动态背景无法显示：${backgroundError}。可在“更多”中切换为封面背景。`
            : '',
        ].filter(Boolean).join(' ')}
        shareStatus={shareStatus}
      >
        <div className="af-immersive-more-speed">
          <Waves size={18} aria-hidden="true" />
          <span>背景效果</span>
          <Select
            label="沉浸式播放背景"
            triggerClassName="af-immersive-more-select"
            options={IMMERSIVE_BACKGROUND_OPTIONS}
            value={immersiveBackground}
            onChange={(value) => handleBackgroundChange(value)}
          />
        </div>
        {currentTrack?.source === 'wy' && (
          <>
            <button
              type="button"
              className="af-immersive-more-action"
              onClick={() => {
                controlsRef.current?.dismissPanel();
                setCommunityModal('comments');
              }}
            >
              <MessageSquare size={18} aria-hidden="true" />
              <span>歌曲评论</span>
            </button>
            <button
              type="button"
              className="af-immersive-more-action"
              onClick={() => {
                controlsRef.current?.dismissPanel();
                setCommunityModal('similar');
              }}
            >
              <Sparkles size={18} aria-hidden="true" />
              <span>相似歌曲</span>
            </button>
            {currentMvId && (
              <button
                type="button"
                className="af-immersive-more-action"
                onClick={() => {
                  controlsRef.current?.dismissPanel();
                  setCommunityModal('mv');
                }}
              >
                <Film size={18} aria-hidden="true" />
                <span>播放 MV</span>
              </button>
            )}
          </>
        )}
        {currentTrack && (
          <SongAddMenuButton
            song={currentTrack}
            className="af-immersive-more-action"
            iconSize={18}
            title="添加到我的喜欢或歌单"
            label="收藏 / 加入歌单"
            // 一次点空白把「添加到」菜单连同「更多」面板一起收起；只关菜单会留下
            // 一个只剩浮层的中间态，看起来就像点空白没反应。
            onDismiss={() => { controlsRef.current?.dismissPanel(); }}
          />
        )}
      </ImmersivePlayerControls>
      <SongCommentsModal
        open={communityModal === 'comments'}
        song={currentTrack}
        onClose={() => setCommunityModal(null)}
      />
      <SimilarSongsModal
        open={communityModal === 'similar'}
        song={currentTrack}
        onClose={() => setCommunityModal(null)}
      />
      <MvPlayerModal
        open={communityModal === 'mv'}
        song={mvTrack}
        onClose={() => setCommunityModal(null)}
      />
      {/* 面板挂在沉浸页内部：它自带 dialog 语义与焦点陷阱，会被 useDialogFocus 压在这一层之上。 */}
    </div>
  );
}
