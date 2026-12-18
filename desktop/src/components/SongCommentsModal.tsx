import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { Heart, Loader2, MessageSquare, Send, User, X } from "lucide-react";
import type { MusicInfo } from "@lx/core";
import { useDialogFocus } from "@/hooks/useDialogFocus";
import {
  fetchWySongComments,
  sendWySongComment,
  type WySongComment,
} from "@/services/wyCommunityService";
import { useWyAccountStore } from "@/stores/wyAccountStore";
import { coverSrc, ROW_COVER_CSS_SIZE } from "@/utils/imageReferrerPolicy";

interface SongCommentsModalProps {
  open: boolean;
  song: MusicInfo | null;
  onClose: () => void;
}

const PAGE_SIZE = 20;

function formatCommentTime(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return "";
  const date = new Date(timestamp);
  const now = new Date();
  const diffSec = Math.floor((now.getTime() - date.getTime()) / 1000);
  if (diffSec < 60 && diffSec >= 0) return "刚刚";
  if (diffSec < 3600 && diffSec >= 0) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400 && diffSec >= 0) return `${Math.floor(diffSec / 3600)} 小时前`;
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  if (date.getFullYear() === now.getFullYear()) {
    return `${month}-${day} ${hh}:${mm}`;
  }
  return `${date.getFullYear()}-${month}-${day}`;
}

export function SongCommentsModal({ open, song, onClose }: SongCommentsModalProps) {
  const isLoggedIn = useWyAccountStore((state) => Boolean(state.account));
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const titleId = useId();
  const [activeTab, setActiveTab] = useState<"hot" | "latest">("hot");
  const [hotComments, setHotComments] = useState<WySongComment[]>([]);
  const [comments, setComments] = useState<WySongComment[]>([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const [draft, setDraft] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const requestIdRef = useRef(0);
  const abortControllerRef = useRef<AbortController | null>(null);
  const loadMoreControllerRef = useRef<AbortController | null>(null);

  useDialogFocus({
    open: open && Boolean(song),
    containerRef: dialogRef,
    onClose,
  });

  const cancelInflight = useCallback(() => {
    requestIdRef.current += 1;
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    loadMoreControllerRef.current?.abort();
    loadMoreControllerRef.current = null;
  }, []);

  const loadInitial = useCallback(async (songId: string) => {
    abortControllerRef.current?.abort();
    loadMoreControllerRef.current?.abort();
    loadMoreControllerRef.current = null;
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const requestId = ++requestIdRef.current;
    setLoading(true);
    setLoadingMore(false);
    setError("");
    setSubmitError("");
    try {
      const page = await fetchWySongComments(songId, 0, PAGE_SIZE, controller.signal);
      if (requestId !== requestIdRef.current || controller.signal.aborted) return;
      setHotComments(page.hotComments);
      setComments(page.comments);
      setTotal(page.total);
      setHasMore(page.more);
      setActiveTab(page.hotComments.length > 0 ? "hot" : "latest");
    } catch (err) {
      if (requestId !== requestIdRef.current || controller.signal.aborted) return;
      setError(err instanceof Error ? err.message : "评论加载失败");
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
    setHotComments([]);
    setComments([]);
    setTotal(0);
    setHasMore(false);
    setDraft("");
    setSubmitting(false);
    setSubmitError("");
    void loadInitial(songId);
    return () => {
      cancelInflight();
    };
  }, [open, songId, songSource, loadInitial, cancelInflight]);

  if (!open || !song) return null;

  const handleLoadMore = async () => {
    if (loadingMore || !hasMore || song.source !== "wy") return;
    const requestId = requestIdRef.current;
    loadMoreControllerRef.current?.abort();
    const controller = new AbortController();
    loadMoreControllerRef.current = controller;
    setLoadingMore(true);
    setError("");
    try {
      const page = await fetchWySongComments(song.id, comments.length, PAGE_SIZE, controller.signal);
      if (requestId !== requestIdRef.current || controller.signal.aborted) return;
      setComments((prev) => {
        const seen = new Set(prev.map((item) => item.commentId));
        const next = page.comments.filter((item) => item.commentId === 0 || !seen.has(item.commentId));
        return [...prev, ...next];
      });
      setTotal(page.total);
      setHasMore(page.more);
    } catch (err) {
      if (requestId !== requestIdRef.current || controller.signal.aborted) return;
      setError(err instanceof Error ? err.message : "加载更多评论失败");
    } finally {
      if (requestId === requestIdRef.current && !controller.signal.aborted) {
        setLoadingMore(false);
      }
    }
  };

  const handleSubmit = async () => {
    const trimmed = draft.trim();
    if (!trimmed || submitting || song.source !== "wy") return;
    const submitRequestId = requestIdRef.current;
    const targetSongId = song.id;
    setSubmitting(true);
    setSubmitError("");
    try {
      const created = await sendWySongComment(targetSongId, trimmed);
      // 发送期间若弹窗已关闭或已切换到其他歌曲，丢弃本地列表写入，避免串写到新歌评论区。
      if (submitRequestId !== requestIdRef.current) return;
      setDraft("");
      setActiveTab("latest");
      if (created) {
        setComments((prev) => [created, ...prev]);
        setTotal((prev) => prev + 1);
      } else {
        await loadInitial(targetSongId);
      }
    } catch (err) {
      if (submitRequestId !== requestIdRef.current) return;
      setSubmitError(err instanceof Error ? err.message : "评论发送失败");
    } finally {
      if (submitRequestId === requestIdRef.current) {
        setSubmitting(false);
      }
    }
  };

  const handleComposerKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault();
      void handleSubmit();
    }
  };

  const displayedComments = activeTab === "hot" ? hotComments : comments;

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
              <MessageSquare size={18} aria-hidden="true" />
              <span>歌曲评论</span>
              {total > 0 && <span className="af-community-count">{total}</span>}
            </h2>
            <p className="af-community-subtitle" title={`${song.name} - ${song.singer}`}>
              {song.name}{song.singer ? ` · ${song.singer}` : ""}
            </p>
          </div>
          <button
            type="button"
            className="af-icon-btn af-icon-btn-sm"
            onClick={onClose}
            aria-label="关闭评论"
            data-dialog-initial-focus
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <div className="af-community-tabs" role="tablist" aria-label="评论分类">
          <button
            id={`${titleId}-tab-hot`}
            type="button"
            role="tab"
            aria-selected={activeTab === "hot"}
            aria-controls={`${titleId}-panel`}
            className={`af-community-tab${activeTab === "hot" ? " af-active" : ""}`}
            onClick={() => setActiveTab("hot")}
          >
            热门评论 ({hotComments.length})
          </button>
          <button
            id={`${titleId}-tab-latest`}
            type="button"
            role="tab"
            aria-selected={activeTab === "latest"}
            aria-controls={`${titleId}-panel`}
            className={`af-community-tab${activeTab === "latest" ? " af-active" : ""}`}
            onClick={() => setActiveTab("latest")}
          >
            最新评论 ({total > 0 ? total : comments.length})
          </button>
        </div>

        <div
          id={`${titleId}-panel`}
          role="tabpanel"
          aria-labelledby={`${titleId}-tab-${activeTab}`}
          className="af-community-body"
        >
          {loading ? (
            <div className="af-community-state" role="status">
              <Loader2 size={18} className="af-spin" aria-hidden="true" />
              <span>正在加载评论…</span>
            </div>
          ) : error && displayedComments.length === 0 ? (
            <div className="af-community-state af-community-state-error" role="alert">
              <p>{error}</p>
              <button
                type="button"
                className="af-btn-secondary"
                onClick={() => { void loadInitial(song.id); }}
              >
                重试
              </button>
            </div>
          ) : displayedComments.length === 0 ? (
            <div className="af-community-state">
              <span>{activeTab === "hot" ? "暂无热门评论，可切换到最新评论查看" : "暂时还没有评论"}</span>
            </div>
          ) : (
            <>
              <ul className="af-comment-list">
                {displayedComments.map((comment, idx) => (
                  <li key={`${activeTab}:${comment.commentId || idx}`} className="af-comment-item">
                    <div className="af-comment-avatar">
                      {comment.user.avatarUrl ? (
                        <img
                          src={coverSrc(comment.user.avatarUrl, ROW_COVER_CSS_SIZE)}
                          alt=""
                        />
                      ) : (
                        <User size={15} aria-hidden="true" />
                      )}
                    </div>
                    <div className="af-comment-main">
                      <div className="af-comment-meta">
                        <span className="af-comment-author">{comment.user.nickname}</span>
                        <span className="af-comment-time">{formatCommentTime(comment.time)}</span>
                        <span className="af-comment-likes" aria-label={`${comment.likedCount} 个赞`}>
                          <Heart size={12} aria-hidden="true" />
                          {comment.likedCount}
                        </span>
                      </div>
                      <p className="af-comment-content">{comment.content}</p>
                      {comment.beReplied && comment.beReplied.length > 0 && (
                        <div className="af-comment-replies">
                          {comment.beReplied.map((reply, replyIdx) => (
                            <p key={replyIdx} className="af-comment-reply">
                              <strong>@{reply.user.nickname}：</strong>
                              {reply.content}
                            </p>
                          ))}
                        </div>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
              {error && (
                <p className="af-community-inline-error" role="alert">{error}</p>
              )}
              {activeTab === "latest" && hasMore && (
                <div className="af-community-more">
                  <button
                    type="button"
                    className="af-btn-secondary"
                    disabled={loadingMore}
                    onClick={() => { void handleLoadMore(); }}
                  >
                    {loadingMore ? "加载中…" : "加载更多评论"}
                  </button>
                </div>
              )}
            </>
          )}
        </div>

        <div className="af-community-footer">
          {isLoggedIn ? (
            <div className="af-comment-composer">
              <textarea
                className="af-comment-input"
                aria-label="发表评论"
                placeholder="写下你的评论…（Ctrl+Enter 发送）"
                rows={2}
                maxLength={140}
                value={draft}
                disabled={submitting}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={handleComposerKeyDown}
              />
              <button
                type="button"
                className="af-btn-primary af-comment-submit"
                disabled={submitting || !draft.trim()}
                onClick={() => { void handleSubmit(); }}
              >
                <Send size={14} aria-hidden="true" />
                <span>{submitting ? "发送中" : "发送"}</span>
              </button>
            </div>
          ) : (
            <p className="af-community-login-hint">登录网易云账号后即可发表评论</p>
          )}
          {submitError && (
            <p className="af-community-inline-error" role="alert">{submitError}</p>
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
