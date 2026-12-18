import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { ListPlus, Loader2, Music2, Play, Sparkles, X } from "lucide-react";
import type { MusicInfo } from "@lx/core";
import { useDialogFocus } from "@/hooks/useDialogFocus";
import { SongAddMenuButton } from "@/components/SongAddMenuButton";
import { showToast } from "@/components/ui/Toast";
import { fetchWySimilarSongs } from "@/services/wyCommunityService";
import { usePlayerStore } from "@/stores/playerStore";
import { formatTime } from "@/utils/formatTime";
import { coverSrc, ROW_COVER_CSS_SIZE } from "@/utils/imageReferrerPolicy";

interface SimilarSongsModalProps {
  open: boolean;
  song: MusicInfo | null;
  onClose: () => void;
}

export function SimilarSongsModal({ open, song, onClose }: SimilarSongsModalProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const titleId = useId();
  const [tracks, setTracks] = useState<MusicInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const requestIdRef = useRef(0);
  const abortControllerRef = useRef<AbortController | null>(null);

  useDialogFocus({
    open: open && Boolean(song),
    containerRef: dialogRef,
    onClose,
  });

  const cancelInflight = useCallback(() => {
    requestIdRef.current += 1;
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
  }, []);

  const loadSimilar = useCallback(async (songId: string) => {
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const requestId = ++requestIdRef.current;
    setLoading(true);
    setError("");
    try {
      const list = await fetchWySimilarSongs(songId, 30, controller.signal);
      if (requestId !== requestIdRef.current || controller.signal.aborted) return;
      setTracks(list);
    } catch (err) {
      if (requestId !== requestIdRef.current || controller.signal.aborted) return;
      setError(err instanceof Error ? err.message : "相似歌曲加载失败");
    } finally {
      if (requestId === requestIdRef.current && !controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, []);

  const songId = song?.id ?? "";
  const songSource = song?.source ?? "";

  useEffect(() => {
    if (!open || !songId || songSource !== "wy") {
      cancelInflight();
      return;
    }
    setTracks([]);
    void loadSimilar(songId);
    return () => {
      cancelInflight();
    };
  }, [open, songId, songSource, loadSimilar, cancelInflight]);

  if (!open || !song) return null;

  const handlePlayTrack = (index: number) => {
    if (tracks.length === 0) return;
    void usePlayerStore.getState().playQueue(tracks, index);
  };

  const handlePlayNext = (track: MusicInfo) => {
    usePlayerStore.getState().playNext(track);
    showToast(`已将「${track.name}」设为下一首播放`);
  };

  const handleRowKeyDown = (event: ReactKeyboardEvent<HTMLElement>, index: number) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      handlePlayTrack(index);
    }
  };

  const modal = (
    <div
      className="af-dialog-overlay af-community-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="af-dialog af-community-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <div className="af-community-header">
          <div className="af-community-title-wrap">
            <h2 id={titleId} className="af-community-title">
              <Sparkles size={18} aria-hidden="true" />
              <span>相似歌曲</span>
              {tracks.length > 0 && <span className="af-community-count">{tracks.length}</span>}
            </h2>
            <p className="af-community-subtitle" title={`基于「${song.name}」推荐`}>
              基于「{song.name}」推荐
            </p>
          </div>
          <div className="af-community-header-actions">
            {tracks.length > 0 && (
              <button
                type="button"
                className="af-btn-primary af-similar-play-all"
                onClick={() => handlePlayTrack(0)}
              >
                <Play size={14} aria-hidden="true" />
                <span>播放全部</span>
              </button>
            )}
            <button
              type="button"
              className="af-icon-btn af-icon-btn-sm"
              onClick={onClose}
              aria-label="关闭相似歌曲"
              data-dialog-initial-focus
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="af-community-body">
          {loading ? (
            <div className="af-community-state" role="status">
              <Loader2 size={18} className="af-spin" aria-hidden="true" />
              <span>正在寻找相似歌曲…</span>
            </div>
          ) : error ? (
            <div className="af-community-state af-community-state-error" role="alert">
              <p>{error}</p>
              <button
                type="button"
                className="af-btn-secondary"
                onClick={() => { void loadSimilar(song.id); }}
              >
                重试
              </button>
            </div>
          ) : tracks.length === 0 ? (
            <div className="af-community-state">
              <span>暂未找到与这首歌相似的推荐歌曲</span>
            </div>
          ) : (
            <ul className="af-similar-list">
              {tracks.map((track, index) => {
                const thumb = coverSrc(track.img || track.picUrl || "", ROW_COVER_CSS_SIZE);
                return (
                  <li
                    key={`${track.source}:${track.id}:${index}`}
                    className="af-similar-row"
                    role="button"
                    tabIndex={0}
                    aria-label={`播放 ${track.name}`}
                    onClick={() => handlePlayTrack(index)}
                    onKeyDown={(event) => handleRowKeyDown(event, index)}
                  >
                    <div className="af-similar-cover">
                      {thumb ? (
                        <img src={thumb} alt="" />
                      ) : (
                        <Music2 size={15} aria-hidden="true" />
                      )}
                    </div>
                    <div className="af-similar-info">
                      <span className="af-similar-name" title={track.name}>{track.name}</span>
                      <span className="af-similar-meta" title={`${track.singer}${track.albumName ? ` · ${track.albumName}` : ""}`}>
                        {track.singer || "未知歌手"}{track.albumName ? ` · ${track.albumName}` : ""}
                      </span>
                    </div>
                    <span className="af-similar-dur">{formatTime(track.interval ?? 0)}</span>
                    <div className="af-similar-actions" onClick={(event) => event.stopPropagation()}>
                      <button
                        type="button"
                        className="af-icon-btn af-icon-btn-sm"
                        aria-label={`下一首播放 ${track.name}`}
                        title="下一首播放"
                        onClick={() => handlePlayNext(track)}
                      >
                        <ListPlus size={15} aria-hidden="true" />
                      </button>
                      <SongAddMenuButton
                        song={track}
                        className="af-icon-btn af-icon-btn-sm"
                        iconSize={15}
                        title="添加到我的喜欢或歌单"
                      />
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  );

  if (typeof HTMLElement !== "undefined" && document.body instanceof HTMLElement) {
    return createPortal(modal, document.body);
  }
  return modal;
}
