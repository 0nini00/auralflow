import { useState } from "react";
import { Film, MessageSquare, Music2, Sparkles, X } from "lucide-react";
import { usePlayerStore } from "@/stores/playerStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { removeQueueItem } from "@/services/queueEditing";
import { useUiStore } from "@/stores/uiStore";
import { useLyrics } from "@/hooks/useLyrics";
import { useLyricAutoScroll } from "@/hooks/useLyricAutoScroll";
import { useSongMvId } from "@/hooks/useSongMvId";
import { coverSrc, NP_COVER_CSS_SIZE, ROW_COVER_CSS_SIZE } from "@/utils/imageReferrerPolicy";
import { DownloadQualityButton } from "@/components/DownloadQualityButton";
import { SongAddMenuButton } from "@/components/SongAddMenuButton";
import { SongContextMenu, useSongContextMenu } from "@/components/SongContextMenu";
import { SongCommentsModal } from "@/components/SongCommentsModal";
import { SimilarSongsModal } from "@/components/SimilarSongsModal";
import { MvPlayerModal } from "@/components/MvPlayerModal";
import { VirtualList } from "@/components/VirtualList";
import { formatTime } from '@/utils/formatTime';
import { SaveQueueButton, ClearQueueButton, QueueMoveHandle, dropQueueItem } from './QueueTools';

/**
 * 「正在播放」右栏。
 *
 * 队列从弹层挪到这里：弹层一开就盖住内容、且切歌时看不到下一首。
 * 封面与歌词复用播放条已有的数据源，不额外发请求。
 */
export function NowPlayingPanel() {
  const close = useUiStore((s) => s.setNowPlayingOpen);
  const [tab, setTab] = useState<"queue" | "lyrics">("queue");
  const [communityModal, setCommunityModal] = useState<"comments" | "similar" | "mv" | null>(null);
  const current = usePlayerStore((s) => s.current);
  const queueLength = usePlayerStore((s) => s.queue.length);
  const currentMvId = useSongMvId(current);
  const mvSong = current && currentMvId ? { ...current, mvId: currentMvId } : current;

  const coverUrl = current ? coverSrc(current.img || current.picUrl || "", NP_COVER_CSS_SIZE) : "";

  return (
    <aside className="af-now-playing" aria-label="正在播放">
      <div className="af-np-head">
        <span className="af-np-title">正在播放</span>
        <button type="button" className="af-icon-btn af-icon-btn-sm" onClick={() => close(false)} aria-label="收起正在播放面板">
          <X size={16} strokeWidth={1.8} />
        </button>
      </div>

      <div className="af-np-tabs" role="tablist" aria-label="正在播放视图">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "queue"}
          className={`af-np-tab ${tab === "queue" ? "af-active" : ""}`}
          onClick={() => setTab("queue")}
        >
          播放队列
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "lyrics"}
          className={`af-np-tab ${tab === "lyrics" ? "af-active" : ""}`}
          onClick={() => setTab("lyrics")}
        >
          歌词
        </button>
      </div>

      {current ? (
        <>
          <div className="af-np-cover">
            {coverUrl ? (
              <img src={coverUrl} alt="" className="af-np-cover-img" />
            ) : (
              <div className="af-np-cover-placeholder" aria-hidden="true">
                <Music2 size={28} strokeWidth={1.5} />
              </div>
            )}
          </div>
          <div className="af-np-song" title={current.name}>{current.name}</div>
          <div className="af-np-artist" title={current.singer}>{current.singer}</div>
          <div className="af-np-tools">
            <SongAddMenuButton song={current} className="af-icon-btn af-icon-btn-sm" iconSize={16} title="添加到我的喜欢或歌单" />
            <DownloadQualityButton song={current} className="af-icon-btn af-icon-btn-sm" iconSize={16} title="下载" />
            {current.source === "wy" && (
              <>
                <button
                  type="button"
                  className="af-icon-btn af-icon-btn-sm"
                  aria-label="歌曲评论"
                  title="歌曲评论"
                  onClick={() => setCommunityModal("comments")}
                >
                  <MessageSquare size={15} strokeWidth={1.8} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="af-icon-btn af-icon-btn-sm"
                  aria-label="相似歌曲"
                  title="相似歌曲"
                  onClick={() => setCommunityModal("similar")}
                >
                  <Sparkles size={15} strokeWidth={1.8} aria-hidden="true" />
                </button>
                {currentMvId && (
                  <button
                    type="button"
                    className="af-icon-btn af-icon-btn-sm"
                    aria-label="播放 MV"
                    title="播放 MV"
                    onClick={() => setCommunityModal("mv")}
                  >
                    <Film size={15} strokeWidth={1.8} aria-hidden="true" />
                  </button>
                )}
              </>
            )}
          </div>
        </>
      ) : (
        <div className="af-np-empty">还没有正在播放的歌曲</div>
      )}

      {tab === "queue" ? <QueueList /> : <LyricsPane />}

      {tab === "queue" && queueLength === 0 && <div className="af-np-hint">队列是空的，从任意列表播放一首就会出现在这里</div>}

      <SongCommentsModal
        open={communityModal === "comments"}
        song={current}
        onClose={() => setCommunityModal(null)}
      />
      <SimilarSongsModal
        open={communityModal === "similar"}
        song={current}
        onClose={() => setCommunityModal(null)}
      />
      <MvPlayerModal
        open={communityModal === "mv"}
        song={mvSong}
        onClose={() => setCommunityModal(null)}
      />
    </aside>
  );
}

function QueueList() {
  const queue = usePlayerStore((s) => s.queue);
  const currentIndex = usePlayerStore((s) => s.currentIndex);
  const playByIndex = usePlayerStore((s) => s.playByIndex);
  const { menuState: contextMenu, openContextMenu, closeContextMenu } = useSongContextMenu();

  const upcoming = queue.length - currentIndex - 1;

  return (
    <div className="af-np-body">
      <div className="af-np-queue-label">
        <span>{upcoming > 0 ? `接下来 ${upcoming} 首` : "队列"}</span>
        <span>{queue.length} 首</span>
      </div>
      <div className="af-queue-tools-row">
        <SaveQueueButton />
        <ClearQueueButton />
      </div>
      <VirtualList items={queue} rowHeight={46} scrollRootSelector=".af-np-body"
        scrollToIndex={currentIndex} scrollToKey={currentIndex} scrollAlign="center" scrollBehavior="auto"
        getItemKey={(song, index) => `${song.source}:${song.id}:${index}`}
        renderItem={(song, index) => {
        const active = index === currentIndex;
        return (
          <div
            key={`${song.source}:${song.id}:${index}`}
            className={`af-np-row ${active ? "af-active" : ""}`}
            onDoubleClick={() => playByIndex(index)}
            onContextMenu={(event) => openContextMenu(event, { song })}
            onDragOver={event => event.preventDefault()}
            onDrop={event => { event.preventDefault(); dropQueueItem(index); }}
          >
            <span className="af-np-row-index">
              {active ? (
                <span className="af-playing-bars" aria-label="正在播放">
                  <i /><i /><i />
                </span>
              ) : (
                index + 1
              )}
            </span>
            <button type="button" className="af-np-row-main" onClick={() => playByIndex(index)} title={song.name}>
              <span className="af-np-row-cover">
                {song.img || song.picUrl ? (
                  <img src={coverSrc(song.img || song.picUrl, ROW_COVER_CSS_SIZE)} alt="" />
                ) : null}
              </span>
              <span className="af-np-row-text">
                <span className="af-np-row-name">{song.name}</span>
                <span className="af-np-row-artist">{song.singer}</span>
              </span>
            </button>
            <span className="af-np-row-dur">{formatTime(song.interval ?? 0)}</span>
            <QueueMoveHandle index={index} name={song.name} />
            <button
              type="button"
              className="af-np-row-remove af-icon-btn af-icon-btn-sm"
              aria-label={`从队列移除 ${song.name}`}
              onClick={() => removeQueueItem(index)}
            >
              <X size={13} strokeWidth={2} />
            </button>
          </div>
        );
      }} />
      <SongContextMenu state={contextMenu} onClose={closeContextMenu} />
    </div>
  );
}

function LyricsPane() {
  const current = usePlayerStore((s) => s.current);
  const progress = usePlayerStore((s) => s.progress);
  const duration = usePlayerStore((s) => s.duration);
  const setProgress = usePlayerStore((s) => s.setProgress);
  const isPlaying = usePlayerStore((s) => s.status === "playing");
  const manualOffsetMs = useSettingsStore((s) => s.settings?.lyricManualOffsetMs ?? 0);
  const showTranslation = useSettingsStore((s) => s.settings?.lyricShowTranslation === true);
  const showRomanization = useSettingsStore((s) => s.settings?.lyricShowRomanization === true);
  const { lyrics, currentLine, isLoading } = useLyrics(current, progress + manualOffsetMs / 1000);
  const contentKey = `${current?.source}:${current?.id}:${lyrics.length}:${lyrics[0]?.time}:${lyrics[lyrics.length - 1]?.time}`;
  const layoutKey = `${contentKey}:${showTranslation}:${showRomanization}`;
  const bindings = useLyricAutoScroll<HTMLParagraphElement>({
    currentLineIndex: currentLine,
    contentKey,
    layoutKey,
    isPlaying,
  });

  const seekLine = (lineTime: number) => {
    const rawTarget = Math.max(0, lineTime - manualOffsetMs / 1000);
    setProgress(duration > 0 ? Math.min(duration, rawTarget) : rawTarget);
  };

  const handleSeekLine = (lineTime: number) => {
    if (bindings.consumeDragSuppressedClick()) return;
    seekLine(lineTime);
  };

  if (!current) return <div className="af-np-hint">还没有正在播放的歌曲</div>;
  if (isLoading && lyrics.length === 0) return <div className="af-np-hint">正在加载歌词…</div>;
  if (lyrics.length === 0) return <div className="af-np-hint">这首歌没有歌词</div>;

  return (
    <div
      ref={bindings.containerRef}
      className="af-np-lyrics"
      onWheel={bindings.onWheel}
      onPointerDown={bindings.onPointerDown}
      onPointerMove={bindings.onPointerMove}
      onPointerUp={bindings.onPointerUp}
      onPointerCancel={bindings.onPointerCancel}
      aria-label="正在播放歌词"
    >
      {lyrics.map((line, index) => (
        <p
          key={`${line.time}-${index}`}
          ref={bindings.setLineRef(index)}
          className={`af-np-lyric af-lyric-seekable ${index === currentLine ? "af-active" : ""}`}
          aria-current={index === currentLine ? "true" : undefined}
          role="button"
          tabIndex={0}
          title="点击跳转到此句"
          onClick={() => handleSeekLine(line.time)}
          onKeyDown={(event) => {
            if (event.target !== event.currentTarget || !["Enter", " "].includes(event.key)) return;
            event.preventDefault();
            seekLine(line.time);
          }}
        >
          <span>{line.text || "♪"}</span>
          {showTranslation && line.tr ? (
            <span className="af-np-lyric-sub">{line.tr}</span>
          ) : null}
          {showRomanization && line.roma ? (
            <span className="af-np-lyric-sub">{line.roma}</span>
          ) : null}
        </p>
      ))}
    </div>
  );
}
