/**
 * 专辑详情页：复用 PlaylistDetailView 同样的歌曲列表样式。
 */

import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { getAlbumDetail } from "@/services/wyAccountService";
import { usePlayerStore } from "@/stores/playerStore";
import { SongAddMenuButton } from "@/components/SongAddMenuButton";
import { DownloadQualityButton } from "@/components/DownloadQualityButton";
import { formatDuration } from "@/lib/utils";
import { shuffleItems, type MusicInfo } from "@lx/core";
import { DETAIL_COVER_CSS_SIZE, ROW_COVER_CSS_SIZE, coverSrc } from "@/utils/imageReferrerPolicy";
import { Play, Shuffle, Clock, Disc3, Loader2, CornerDownRight, Music2, Search, X } from "lucide-react";

import { usePlayNextAction } from "@/hooks/usePlayNextAction";
interface AlbumInfoFull {
  id: string;
  name: string;
  picUrl: string;
  artist: string;
  artistId: string;
  publishTime: number;
  trackCount: number;
  description: string;
}

function formatDate(ts: number) {
  if (!ts) return "";
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function AlbumDetailView() {
  type PendingPlayAction = 'play-all' | 'shuffle' | `track:${number}` | null;
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();

  const [info, setInfo] = useState<AlbumInfoFull | null>(null);
  const [songs, setSongs] = useState<MusicInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [descExpanded, setDescExpanded] = useState(false);
  const [filterQuery, setFilterQuery] = useState("");
  const [reloadSeed, setReloadSeed] = useState(0);
  const [pendingPlayAction, setPendingPlayAction] = useState<PendingPlayAction>(null);

  const visibleSongs = useMemo(() => {
    const keyword = filterQuery.trim().toLowerCase();
    if (!keyword) return songs;
    return songs.filter((song) =>
      song.name.toLowerCase().includes(keyword)
      || song.singer.toLowerCase().includes(keyword),
    );
  }, [songs, filterQuery]);

  const playNext = usePlayNextAction();
  const playQueue = usePlayerStore((s) => s.playQueue);
  const isPlayAllPending = pendingPlayAction === 'play-all';
  const isShufflePending = pendingPlayAction === 'shuffle';

  const runPlayQueueAction = async (action: Exclude<PendingPlayAction, null>, queueToPlay: MusicInfo[], startIndex = 0) => {
    if (pendingPlayAction) return;
    setPendingPlayAction(action);
    try {
      await playQueue(queueToPlay, startIndex);
    } finally {
      setPendingPlayAction(null);
    }
  };

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    setLoading(true);
    setError("");
    setFilterQuery("");

    getAlbumDetail(id)
      .then((data) => {
        if (cancelled) return;
        setInfo(data.info);
        setSongs(data.songs as unknown as MusicInfo[]);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [id, reloadSeed]);

  if (loading) {
    return (
      <div className="af-playlist-detail-view">
        <div className="af-empty-state">
          <Loader2 size={32} className="af-spin" />
          <p>加载专辑...</p>
        </div>
      </div>
    );
  }

  if (error || !info) {
    return (
      <div className="af-playlist-detail-view">
        <div className="af-empty-state">
          <p>加载失败</p>
          <span>{error || "专辑不存在"}</span>
          <div className="af-playlist-actions" style={{ marginTop: 16 }}>
            <button
              type="button"
              className="af-btn-primary"
              onClick={() => setReloadSeed((seed) => seed + 1)}
            >
              重试
            </button>
            <button type="button" className="af-btn-secondary" onClick={() => navigate(-1)}>返回</button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="af-playlist-detail-view">
      <div className="af-playlist-detail-header">
        <div className="af-playlist-detail-info">
          <div className="af-playlist-detail-cover">
            {info.picUrl ? (
              <img src={coverSrc(info.picUrl, DETAIL_COVER_CSS_SIZE)} alt={info.name} />
            ) : (
              <div className="af-cover-placeholder"><Disc3 size={64} /></div>
            )}
          </div>

          <div className="af-playlist-detail-meta">
            <h1>{info.name}</h1>
            <p className="af-playlist-description">
              {info.artistId ? (
                <button
                  type="button"
                  onClick={(e) => { e.preventDefault(); navigate(`/artist/${info.artistId}`); }}
                  style={{ color: "var(--af-accent-strong)", background: "none", border: "none", padding: 0, cursor: "pointer" }}
                >
                  {info.artist}
                </button>
              ) : info.artist}
              {info.publishTime ? ` · ${formatDate(info.publishTime)}` : ""}
            </p>
            <p className="af-playlist-stats">
              {info.trackCount} 首
            </p>
            {info.description && (
              <div style={{ marginTop: 12 }}>
                <p
                  className="af-playlist-description"
                  style={
                    descExpanded
                      ? {}
                      : {
                          maxHeight: 60,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          display: "-webkit-box",
                          WebkitLineClamp: 3,
                          WebkitBoxOrient: "vertical",
                        }
                  }
                >
                  {info.description}
                </p>
                <button
                  type="button"
                  className="af-desc-toggle"
                  onClick={() => setDescExpanded((v) => !v)}
                  style={{
                    background: "none",
                    border: "none",
                    color: "var(--af-accent-strong)",
                    fontSize: 13,
                    padding: "4px 0",
                    cursor: "pointer",
                  }}
                >
                  {descExpanded ? "收起" : "展开"}
                </button>
              </div>
            )}

            <div className="af-playlist-actions">
              <button
                className="af-btn-primary"
                onClick={() => visibleSongs.length > 0 && void runPlayQueueAction('play-all', visibleSongs, 0)}
                disabled={visibleSongs.length === 0 || isPlayAllPending}
              >
                {isPlayAllPending ? <Loader2 size={16} className="af-spin" /> : <Play size={16} fill="currentColor" />}
                <span>{isPlayAllPending ? '加载中' : '播放全部'}</span>
              </button>
              <button
                className="af-btn-secondary"
                onClick={() => visibleSongs.length > 0 && void runPlayQueueAction('shuffle', shuffleItems(visibleSongs), 0)}
                disabled={visibleSongs.length === 0 || isShufflePending}
              >
                {isShufflePending ? <Loader2 size={16} className="af-spin" /> : <Shuffle size={16} />}
                <span>{isShufflePending ? '加载中' : '随机播放'}</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      <div className="af-playlist-songs">
        {songs.length === 0 ? (
          <div className="af-empty-state"><p>暂无曲目</p></div>
        ) : (
          <>
            <div className="af-list-filter-bar">
              <Search size={15} className="af-list-filter-icon" aria-hidden="true" />
              <input
                type="text"
                className="af-list-filter-input"
                aria-label="筛选专辑曲目"
                placeholder="筛选专辑内的歌曲或歌手…"
                value={filterQuery}
                onChange={(event) => setFilterQuery(event.target.value)}
              />
              {filterQuery && (
                <button
                  type="button"
                  className="af-list-filter-clear"
                  aria-label="清空曲目筛选"
                  onClick={() => setFilterQuery("")}
                >
                  <X size={14} aria-hidden="true" />
                </button>
              )}
            </div>
            {visibleSongs.length === 0 ? (
              <div className="af-empty-state">
                <p>没有匹配的曲目</p>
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
              {visibleSongs.map((song, index) => (
                <div
                  key={`${song.source}-${song.id}-${index}`}
                  className="af-song-list-row"
                  role="button"
                  tabIndex={0}
                  aria-label={`播放 ${song.name}`}
                  onKeyDown={(event) => {
                    if (event.target !== event.currentTarget || !["Enter", " "].includes(event.key)) return;
                    event.preventDefault();
                    void runPlayQueueAction(`track:${index}`, visibleSongs, index);
                  }}
                  onClick={() => { void runPlayQueueAction(`track:${index}`, visibleSongs, index); }}
                >
                  <div className="af-col-index">{index + 1}</div>
                  <div className="af-col-title">
                    <div className="af-song-cover">
                      {song.img ? <img src={coverSrc(song.img, ROW_COVER_CSS_SIZE)} alt={song.name} /> : <div className="af-cover-placeholder"><Music2 size={16} aria-hidden="true" /></div>}
                    </div>
                    <span>{song.name}</span>
                  </div>
                  <div className="af-col-artist">{song.singer}</div>
                  <div className="af-col-album">{song.albumName || "-"}</div>
                  <div className="af-col-duration">{formatDuration(song.interval || 0)}</div>
                  <div className="af-col-actions" onClick={(e) => e.stopPropagation()}>
                    <button type="button" className="af-action-btn" onClick={() => playNext(song)} title="下一首播放" aria-label="下一首播放">
                      <CornerDownRight size={14} />
                    </button>
                    <SongAddMenuButton
                      song={song}
                      iconSize={14}
                      title="添加到我的喜欢或歌单"
                    />
                    <DownloadQualityButton
                      song={song}
                      iconSize={14}
                      title="下载"
                    />
                  </div>
                </div>
              ))}
            </div>
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
