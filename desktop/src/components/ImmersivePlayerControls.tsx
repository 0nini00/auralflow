import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type { PlaybackProgressClock } from '@lx/core';
import { useInterpolatedPlaybackProgress } from '@/hooks/useInterpolatedPlaybackProgress';
import { useScrubSeek } from '@/hooks/useScrubSeek';
import { Ellipsis, Gauge, ListMusic, Pause, Play, Repeat, Repeat1, Share2, Shuffle, SkipBack, SkipForward, Languages, Volume2, VolumeX } from 'lucide-react';
import { IMMERSIVE_QUEUE_CLASSES, QueuePanel } from '@/components/QueuePanel';
import { Select } from '@/components/ui/Select';
import { formatTime } from '@/utils/formatTime';

type Panel = 'more' | 'lyrics' | 'queue';
export type LyricDisplayOption = 'translation' | 'romanization' | 'ruby';
export interface ImmersivePlayerControlsHandle {
  dismissPanel: () => boolean;
}
export interface ImmersivePlayerControlsProps {
  playback: {
    isPlaying: boolean;
    volume: number;
    isMuted: boolean;
    playbackRate: number;
    mode: { id: string; label: string };
  };
  actions: {
    togglePlay: () => void;
    toggleMute: () => void;
    setVolume: (volume: number) => void;
    prev: () => void;
    next: () => void;
    cycleMode: () => void;
    setPlaybackRate: (rate: number) => void;
    share: () => void;
  };
  timeline: { current: number; duration: number; onSeek: (value: number) => void; onSeekStart: (current?: number) => void; onSeekEnd: () => void;
    clock?: PlaybackProgressClock; scrubbing?: boolean };
  lyrics: {
    showTranslation: boolean;
    showRomanization: boolean;
    showRuby: boolean;
    pending: boolean;
    onToggle: (option: LyricDisplayOption) => void;
    offsetMs?: number;
    onChangeOffset?: (nextMs: number) => void;
  };
  queue: {
    tracks: ReadonlyArray<{ id: string | number; source: string; name: string; singer: string }>;
    currentIndex: number;
    play: (index: number) => void;
    remove: (index: number) => void;
    tools?: ReactNode;
    renderMove?: (index: number, name: string) => ReactNode;
    onDropItem?: (index: number) => void;
  };
  desktopLyrics: { open: boolean; label: string; toggle: () => void };
  onPanelOpenChange: (open: boolean) => void;
  error?: string;
  shareStatus?: string;
  children?: ReactNode;
}

const PLAYBACK_RATES = [0.5, 0.75, 1, 1.25, 1.5, 2];

export const ImmersivePlayerControls = forwardRef<ImmersivePlayerControlsHandle, ImmersivePlayerControlsProps>(
  function ImmersivePlayerControls({ playback, actions, timeline, lyrics, queue, desktopLyrics, onPanelOpenChange, error, shareStatus, children }, ref) {
    const trackKey = (() => {
      const track = queue.tracks[queue.currentIndex];
      return track ? `${track.source}:${track.id}` : '';
    })();
    // 拖动草稿只在指针拖动期间存在：平时为 null，外层控制栏（含虚拟队列与弹层）
    // 完全不参与 60fps 帧插值重渲染。
    const [scrubDraft, setScrubDraft] = useState<{ trackKey: string; value: number } | null>(null);
    const activeScrubValue = scrubDraft && scrubDraft.trackKey === trackKey ? scrubDraft.value : null;
    const [panel, setPanel] = useState<Panel | null>(null);
    const triggers = useRef<Partial<Record<Panel, HTMLButtonElement | null>>>({});

    const dismissPanel = () => {
      if (!panel) return false;
      const trigger = triggers.current[panel];
      setPanel(null);
      trigger?.focus();
      return true;
    };
    useImperativeHandle(ref, () => ({ dismissPanel }));
    useEffect(() => onPanelOpenChange(panel !== null), [panel, onPanelOpenChange]);

    const togglePanel = (next: Panel) => setPanel(current => current === next ? null : next);
    const triggerProps = (name: Panel) => ({
      ref: (node: HTMLButtonElement | null) => { triggers.current[name] = node; },
      className: `af-immersive-icon-btn${panel === name ? ' af-active' : ''}`,
      'aria-expanded': panel === name,
      'aria-haspopup': 'dialog' as const,
      'aria-controls': `af-immersive-${name}-panel`,
      onClick: () => togglePanel(name),
    });

    return (
      <footer className="af-immersive-controls" aria-label="播放控制" data-panel-open={panel !== null}
        onKeyDownCapture={event => {
          // 通过 portal 打开的子对话框有自己的焦点栈，Escape 只关闭最上层。
          if (!event.currentTarget.contains(event.target as Node)) return;
          if (event.key !== 'Escape' || document.querySelector('.af-add-menu, .af-dialog-overlay')) return;
          if (!dismissPanel()) return;
          event.preventDefault();
          event.stopPropagation();
        }}>
        {panel && <div className="af-immersive-popover-backdrop" onClick={dismissPanel} aria-hidden="true" />}
        {error && <div className="af-immersive-status" role="alert">{error}</div>}
        {shareStatus && <span className="af-immersive-share-status" role="status">{shareStatus}</span>}
        <ImmersiveProgressTrack
          timeline={timeline}
          trackKey={trackKey}
          onScrubDraftChange={(value) => setScrubDraft(value === null ? null : { trackKey, value })}
        />
        <div className="af-immersive-control-row">
          <ImmersiveCurrentTime timeline={timeline} scrubValue={activeScrubValue} />
          <div className="af-immersive-control-center">
            <button type="button" className="af-immersive-icon-btn" onClick={actions.toggleMute} aria-label={playback.isMuted ? '取消静音' : '静音'}>
              {playback.isMuted || playback.volume === 0 ? <VolumeX size={19} /> : <Volume2 size={19} />}
            </button>
            <div className="af-immersive-volume-track">
              <div className="af-immersive-volume-fill" />
              <input type="range" min="0" max="1" step="0.01" value={playback.volume}
                onChange={event => actions.setVolume(Number(event.target.value))} aria-label="音量" />
            </div>
            <button type="button" className="af-immersive-icon-btn" onClick={actions.prev} aria-label="上一首"><SkipBack size={20} fill="currentColor" /></button>
            <button type="button" className="af-immersive-play-btn af-immersive-main-play" data-dialog-initial-focus onClick={actions.togglePlay} aria-label={playback.isPlaying ? '暂停' : '播放'}>
              {playback.isPlaying ? <Pause size={26} fill="currentColor" /> : <Play size={26} fill="currentColor" />}
            </button>
            <button type="button" className="af-immersive-icon-btn" onClick={actions.next} aria-label="下一首"><SkipForward size={20} fill="currentColor" /></button>
            <button type="button" className={`af-immersive-icon-btn${playback.mode.id !== 'sequence' ? ' af-active' : ''}`}
              onClick={actions.cycleMode} aria-label={`播放模式：${playback.mode.label}`} data-tooltip={playback.mode.label}>
              {playback.mode.id === 'shuffle' ? <Shuffle size={18} /> : playback.mode.id === 'single-loop' ? <Repeat1 size={18} /> : <Repeat size={18} />}
            </button>
          </div>
          <div className="af-immersive-control-right">
            <div className="af-immersive-menu-anchor">
              <button type="button" {...triggerProps('lyrics')} aria-label="歌词工具" data-tooltip="歌词工具"><Languages size={18} /></button>
              {panel === 'lyrics' && (
                <div id="af-immersive-lyrics-panel" className="af-immersive-popover af-immersive-lyrics-panel" role="dialog" aria-label="歌词显示设置">
                  {([
                    ['translation', '译文', lyrics.showTranslation],
                    ['romanization', '罗马音', lyrics.showRomanization],
                    ['ruby', '注音', lyrics.showRuby],
                  ] as const).map(([option, label, enabled]) => (
                    <button key={option} type="button" className={enabled ? 'af-active' : ''} aria-label={label}
                      aria-pressed={enabled} disabled={lyrics.pending} onClick={() => lyrics.onToggle(option)}>{label}</button>
                  ))}
                  {lyrics.onChangeOffset && (
                    <div className="af-immersive-lyric-offset" role="group" aria-label="歌词偏移校准">
                      <span className="af-immersive-lyric-offset-label">偏移</span>
                      <button
                        type="button"
                        className="af-immersive-lyric-offset-step"
                        aria-label="歌词偏移提前 50 毫秒"
                        disabled={lyrics.pending || (lyrics.offsetMs ?? 0) <= -2000}
                        onClick={() => lyrics.onChangeOffset?.(Math.max(-2000, (lyrics.offsetMs ?? 0) - 50))}
                      >−</button>
                      <span className="af-immersive-lyric-offset-value">
                        {(lyrics.offsetMs ?? 0) > 0 ? `+${lyrics.offsetMs}ms` : `${lyrics.offsetMs ?? 0}ms`}
                      </span>
                      <button
                        type="button"
                        className="af-immersive-lyric-offset-step"
                        aria-label="歌词偏移延后 50 毫秒"
                        disabled={lyrics.pending || (lyrics.offsetMs ?? 0) >= 2000}
                        onClick={() => lyrics.onChangeOffset?.(Math.min(2000, (lyrics.offsetMs ?? 0) + 50))}
                      >+</button>
                      {(lyrics.offsetMs ?? 0) !== 0 && (
                        <button
                          type="button"
                          className="af-immersive-lyric-offset-reset"
                          aria-label="歌词偏移归零"
                          disabled={lyrics.pending}
                          onClick={() => lyrics.onChangeOffset?.(0)}
                        >归零</button>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
            <div className="af-immersive-menu-anchor">
              <button type="button" {...triggerProps('queue')} aria-label="播放列表" data-tooltip="播放列表"><ListMusic size={18} /></button>
              {panel === 'queue' && (
                <QueuePanel id="af-immersive-queue-panel" tracks={queue.tracks} currentIndex={queue.currentIndex}
                  tools={queue.tools} renderMove={queue.renderMove} onDropItem={queue.onDropItem}
                  play={queue.play} remove={queue.remove} classes={IMMERSIVE_QUEUE_CLASSES} onClose={dismissPanel} />
              )}
            </div>
            <button type="button" className={`af-immersive-icon-btn${desktopLyrics.open ? ' af-active' : ''}`} aria-label={desktopLyrics.label}
              aria-pressed={desktopLyrics.open} data-tooltip={desktopLyrics.label} onClick={() => { dismissPanel(); desktopLyrics.toggle(); }}><span>词</span></button>
            <div className="af-immersive-menu-anchor">
              <button type="button" {...triggerProps('more')} aria-label="更多" data-tooltip="更多"><Ellipsis size={20} /></button>
              {panel === 'more' && (
                <div id="af-immersive-more-panel" className="af-immersive-popover af-immersive-more-panel" role="dialog" aria-label="更多播放操作">
                  <div className="af-immersive-more-grid">
                    {children}
                    <div className="af-immersive-more-speed">
                      <Gauge size={18} aria-hidden="true" />
                      <span>播放速度</span>
                      <Select
                        label="播放速度"
                        triggerClassName="af-immersive-more-select"
                        options={PLAYBACK_RATES.map((rate) => ({ value: String(rate), label: `${rate}x` }))}
                        value={String(playback.playbackRate)}
                        onChange={(value) => actions.setPlaybackRate(Number(value))}
                      />
                    </div>
                    <button type="button" className="af-immersive-more-action" aria-label="复制歌曲链接"
                      onClick={() => { actions.share(); dismissPanel(); }}><Share2 size={18} /><span>复制歌曲链接</span></button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </footer>
    );
  },
);

function useTimelineCurrent(timeline: ImmersivePlayerControlsProps['timeline']): number {
  const clock = timeline.clock;
  const interpolated = useInterpolatedPlaybackProgress(clock
    ? { ...clock, progressSampledAt: clock.updatedAt }
    : { status: 'paused', progress: timeline.current, duration: timeline.duration, playbackRate: 1 });
  return timeline.scrubbing ? timeline.current : interpolated;
}

function ImmersiveProgressTrack({
  timeline,
  trackKey,
  onScrubDraftChange,
}: {
  timeline: ImmersivePlayerControlsProps['timeline'];
  trackKey: string;
  onScrubDraftChange: (value: number | null) => void;
}) {
  const current = useTimelineCurrent(timeline);
  const scrubSeek = useScrubSeek({ onSeek: timeline.onSeek, currentTime: current, trackKey });
  const scrubValue = scrubSeek.isScrubbing ? scrubSeek.scrubValue : current;
  const progressPercent = timeline.duration > 0
    ? Math.min(100, Math.max(0, (scrubValue / timeline.duration) * 100))
    : 0;

  return (
    <div className="af-immersive-progress-row">
      <div
        className="af-immersive-progress-track"
        style={{ '--af-immersive-progress': `${progressPercent}%` } as CSSProperties}
      >
        <div className="af-immersive-progress-fill" />
        <input
          type="range"
          min="0"
          max={timeline.duration || 0}
          value={scrubValue}
          onChange={event => {
            const next = Number(event.target.value);
            scrubSeek.onChange(next);
            if (scrubSeek.isScrubbing) onScrubDraftChange(next);
          }}
          onPointerDown={() => {
            scrubSeek.onSeekStart(current);
            timeline.onSeekStart(current);
            onScrubDraftChange(current);
          }}
          onPointerUp={() => {
            scrubSeek.onSeekEnd();
            timeline.onSeekEnd();
            onScrubDraftChange(null);
          }}
          onPointerCancel={() => {
            scrubSeek.cancel();
            timeline.onSeekEnd();
            onScrubDraftChange(null);
          }}
          onBlur={() => {
            scrubSeek.cancel();
            timeline.onSeekEnd();
            onScrubDraftChange(null);
          }}
          aria-label="播放进度"
        />
      </div>
    </div>
  );
}

function ImmersiveCurrentTime({
  timeline,
  scrubValue,
}: {
  timeline: ImmersivePlayerControlsProps['timeline'];
  scrubValue: number | null;
}) {
  const current = useTimelineCurrent(timeline);
  const display = scrubValue ?? current;
  return (
    <div className="af-immersive-time-group" aria-label="播放时间">
      <span className="af-immersive-time-current">{formatTime(display)}</span>
      <span className="af-immersive-time-total">{formatTime(timeline.duration)}</span>
    </div>
  );
}
