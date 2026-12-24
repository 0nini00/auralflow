import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Film, Loader2, RotateCcw, X } from "lucide-react";
import type { MusicInfo } from "@lx/core";
import { useDialogFocus } from "@/hooks/useDialogFocus";
import {
  fetchWyMvPlaybackSource,
  resolveWySongMvId,
  type MvPlaybackSource,
  type MvResolution,
} from "@/services/wyMvService";
import { logger } from "@/services/logger";
import { usePlayerStore } from "@/stores/playerStore";
import { coverSrc, IMMERSIVE_COVER_CSS_SIZE } from "@/utils/imageReferrerPolicy";

interface MvPlayerModalProps {
  open: boolean;
  song: MusicInfo | null;
  onClose: () => void;
}

interface ResolvedMvSource extends MvPlaybackSource {
  requestId: number;
  songId: string;
}

const QUALITY_OPTIONS: readonly MvResolution[] = [1080, 720, 480];

function formatVideoMediaError(mediaError: MediaError | null): string {
  switch (mediaError?.code) {
    case 2:
      return "MV 视频网络加载失败，请重试或切换清晰度";
    case 3:
      return "MV 视频解码失败，请尝试切换清晰度或重试";
    case 4:
      return "当前 MV 视频格式或地址不受支持，请尝试切换清晰度或重试";
    default:
      return "视频播放失败，请尝试切换清晰度或重试";
  }
}

/** 会话级清晰度记忆：下次打开 MV 默认沿用上次手动选择的档位。 */
let lastPreferredResolution: MvResolution = 1080;

export function __resetMvPreferredResolutionForTests(): void {
  lastPreferredResolution = 1080;
}

export function MvPlayerModal({ open, song, onClose }: MvPlayerModalProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const titleId = useId();

  const [mvId, setMvId] = useState<string | null>(null);
  const [source, setSource] = useState<ResolvedMvSource | null>(null);
  const [quality, setQuality] = useState<MvResolution>(lastPreferredResolution);
  const [loading, setLoading] = useState(false);
  const [noMv, setNoMv] = useState(false);
  const [error, setError] = useState("");

  const requestIdRef = useRef(0);
  const abortControllerRef = useRef<AbortController | null>(null);
  const pendingSeekRef = useRef<number | null>(null);
  const pausedMusicRef = useRef(false);

  const songId = song?.id ?? "";
  const songSource = song?.source ?? "";
  const songMvId = song?.mvId;

  const cancelInflightRequests = useCallback(() => {
    requestIdRef.current += 1;
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
  }, []);

  const createRequestScope = useCallback(() => {
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const requestId = ++requestIdRef.current;
    return { requestId, signal: controller.signal };
  }, []);

  useDialogFocus({
    open: open && Boolean(song),
    containerRef: dialogRef,
    onClose,
  });

  const pauseMusicForMv = useCallback(() => {
    if (pausedMusicRef.current) return;
    const player = usePlayerStore.getState();
    // loading 期间也必须暂停并取消在途起播，否则歌曲加载完成后会与 MV 重叠出声。
    if (player.status === "playing" || player.status === "loading") {
      pausedMusicRef.current = true;
      player.pause();
    }
  }, []);

  const restoreMusicAfterMv = useCallback(() => {
    if (!pausedMusicRef.current) return;
    pausedMusicRef.current = false;
    const player = usePlayerStore.getState();
    if (player.status === "paused") {
      player.resume();
    }
  }, []);

  const loadSourceForMvId = useCallback(async (
    targetMvId: string,
    preferred: MvResolution,
    seekTime?: number,
  ) => {
    const { requestId, signal } = createRequestScope();
    setLoading(true);
    setError("");
    try {
      const next = await fetchWyMvPlaybackSource(targetMvId, preferred, signal);
      if (requestId !== requestIdRef.current || signal.aborted) return;
      pendingSeekRef.current = seekTime != null && seekTime > 0 ? seekTime : null;
      setSource({ ...next, requestId, songId });
      setQuality(next.resolution);
      pauseMusicForMv();
    } catch (err) {
      if (requestId !== requestIdRef.current || signal.aborted) return;
      setError(err instanceof Error ? err.message : "MV 播放地址获取失败");
    } finally {
      if (requestId === requestIdRef.current && !signal.aborted) {
        setLoading(false);
      }
    }
  }, [songId, createRequestScope, pauseMusicForMv]);

  const loadInitial = useCallback(async () => {
    if (!songId || songSource !== "wy") return;
    const { requestId, signal } = createRequestScope();
    setLoading(true);
    setError("");
    setNoMv(false);
    setSource(null);
    setMvId(null);
    setQuality(lastPreferredResolution);

    try {
      const resolvedMvId = await resolveWySongMvId(
        { id: songId, source: "wy", mvId: songMvId },
        signal,
      );
      if (requestId !== requestIdRef.current || signal.aborted) return;
      if (!resolvedMvId) {
        setNoMv(true);
        setLoading(false);
        return;
      }
      setMvId(resolvedMvId);
      const next = await fetchWyMvPlaybackSource(resolvedMvId, lastPreferredResolution, signal);
      if (requestId !== requestIdRef.current || signal.aborted) return;
      pendingSeekRef.current = null;
      setSource({ ...next, requestId, songId });
      setQuality(next.resolution);
      pauseMusicForMv();
    } catch (err) {
      if (requestId !== requestIdRef.current || signal.aborted) return;
      setError(err instanceof Error ? err.message : "MV 加载失败");
    } finally {
      if (requestId === requestIdRef.current && !signal.aborted) {
        setLoading(false);
      }
    }
  }, [songId, songSource, songMvId, createRequestScope, pauseMusicForMv]);

  // 仅在弹窗关闭、切出网易云曲目或卸载时恢复音频：弹窗保持打开期间切歌不提前恢复，避免短暂出声。
  const modalActive = open && Boolean(songId) && songSource === "wy";
  useEffect(() => {
    if (!modalActive) {
      cancelInflightRequests();
      pendingSeekRef.current = null;
      setSource(null);
      setMvId(null);
      setError("");
      setNoMv(false);
      setLoading(false);
      restoreMusicAfterMv();
      return;
    }
    return () => {
      cancelInflightRequests();
      restoreMusicAfterMv();
    };
  }, [modalActive, cancelInflightRequests, restoreMusicAfterMv]);

  useEffect(() => {
    if (!modalActive) return;
    void loadInitial();
    return () => {
      cancelInflightRequests();
    };
  }, [modalActive, loadInitial, cancelInflightRequests]);

  if (!open || !song) return null;

  const posterUrl = coverSrc(song.img || song.picUrl || "", IMMERSIVE_COVER_CSS_SIZE);

  const handleQualityChange = (nextResolution: MvResolution) => {
    if (!mvId || loading || nextResolution === quality) return;
    lastPreferredResolution = nextResolution;
    setQuality(nextResolution);
    const currentTime = videoRef.current?.currentTime ?? 0;
    void loadSourceForMvId(mvId, nextResolution, currentTime);
  };

  const handleRetry = () => {
    if (mvId) {
      const currentTime = videoRef.current?.currentTime ?? 0;
      void loadSourceForMvId(mvId, quality, currentTime);
    } else {
      void loadInitial();
    }
  };

  const handleLoadedMetadata = () => {
    const seekTime = pendingSeekRef.current;
    pendingSeekRef.current = null;
    const video = videoRef.current;
    if (!video) return;
    if (seekTime != null && Number.isFinite(seekTime)) {
      video.currentTime = seekTime;
    }
    if (video.paused && typeof video.play === "function") {
      void Promise.resolve(video.play()).catch(() => undefined);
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
        className="af-dialog af-community-dialog af-mv-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <div className="af-community-header">
          <div className="af-community-title-wrap">
            <h2 id={titleId} className="af-community-title">
              <Film size={18} aria-hidden="true" />
              <span>播放 MV</span>
            </h2>
            <p className="af-community-subtitle" title={`${song.name} - ${song.singer}`}>
              {song.name}{song.singer ? ` · ${song.singer}` : ""}
            </p>
          </div>
          <div className="af-community-header-actions">
            {modalActive && mvId && (
              <div className="af-mv-quality-bar" role="group" aria-label="MV 清晰度">
                {QUALITY_OPTIONS.map((item) => (
                  <button
                    key={item}
                    type="button"
                    className={`af-mv-quality-btn${quality === item ? " af-active" : ""}`}
                    aria-pressed={quality === item}
                    disabled={loading}
                    onClick={() => handleQualityChange(item)}
                  >
                    {`${item}p`}
                  </button>
                ))}
              </div>
            )}
            <button
              type="button"
              className="af-icon-btn af-icon-btn-sm"
              onClick={onClose}
              aria-label="关闭 MV"
              data-dialog-initial-focus
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="af-mv-stage">
          {modalActive && source && source.songId === songId ? (
            <video
              ref={videoRef}
              key={`${source.requestId}:${source.mvId}:${source.resolution}`}
              className="af-mv-video"
              src={source.url}
              poster={posterUrl || undefined}
              controls
              autoPlay
              playsInline
              onLoadedMetadata={handleLoadedMetadata}
              onPlay={pauseMusicForMv}
              onError={(event) => {
                const mediaError = event.currentTarget.error;
                logger.warn("[MV] 桌面端视频播放失败", {
                  mvId: source.mvId,
                  resolution: source.resolution,
                  code: mediaError?.code,
                  message: mediaError?.message,
                });
                setError(formatVideoMediaError(mediaError));
              }}
            />
          ) : null}

          {songSource !== "wy" ? (
            <div className="af-mv-overlay-state">
              <Film size={28} aria-hidden="true" />
              <span>仅支持播放网易云歌曲的官方 MV</span>
            </div>
          ) : loading ? (
            <div className="af-mv-overlay-state" role="status">
              <Loader2 size={22} className="af-spin" aria-hidden="true" />
              <span>正在解析 MV 视频…</span>
            </div>
          ) : noMv ? (
            <div className="af-mv-overlay-state">
              <Film size={28} aria-hidden="true" />
              <span>当前歌曲暂无官方 MV</span>
            </div>
          ) : error ? (
            <div className="af-mv-overlay-state af-mv-overlay-error" role="alert">
              <p>{error}</p>
              <button type="button" className="af-btn-secondary af-mv-retry-btn" onClick={handleRetry}>
                <RotateCcw size={14} aria-hidden="true" />
                <span>重试</span>
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );

  if (typeof HTMLElement !== "undefined" && document.body instanceof HTMLElement) {
    return createPortal(modal, document.body);
  }
  return modal;
}
