/**
 * 歌手详情页：头部信息 + 热门歌曲 / 专辑切换
 *
 * 数据走 wyAccountService.getArtistDetail/getArtistSongs/getArtistAlbums。
 * UI 风格对齐 PlaylistDetailView，复用同一套 song-list 类名。
 */

import { useEffect, useId, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  getArtistDetail,
  getArtistSongs,
  getArtistAlbums,
} from "@/services/wyAccountService";
import { usePlayerStore } from "@/stores/playerStore";
import { SongAddMenuButton } from "@/components/SongAddMenuButton";
import { DownloadQualityButton } from "@/components/DownloadQualityButton";
import { formatDuration } from "@/lib/utils";
import { shuffleItems, type MusicInfo, type AlbumInfo } from "@lx/core";
import { CARD_COVER_CSS_SIZE, DETAIL_COVER_CSS_SIZE, ROW_COVER_CSS_SIZE, coverSrc } from "@/utils/imageReferrerPolicy";
import { Play, Shuffle, Clock, User, Loader2, CornerDownRight, Music2, Search, X } from "lucide-react";

import { usePlayNextAction } from "@/hooks/usePlayNextAction";
interface ArtistInfo {
  id: string;
  name: string;
  picUrl: string;
  alias: string[];
  briefDesc: string;
  musicSize: number;
  albumSize: number;
}

function formatDate(ts: number) {
  if (!ts) return "";
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function ArtistDetailView() {
  type PendingPlayAction = 'play-all' | 'shuffle' | `track:${number}` | null;
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const tabBaseId = useId();

  const [tab, setTab] = useState<"songs" | "albums">("songs");
  const [info, setInfo] = useState<ArtistInfo | null>(null);
  const [songs, setSongs] = useState<MusicInfo[]>([]);
  const [albums, setAlbums] = useState<AlbumInfo[]>([]);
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
      || song.singer.toLowerCase().includes(keyword)
      || (song.albumName ?? "").toLowerCase().includes(keyword),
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

    Promise.all([getArtistDetail(id), getArtistSongs(id), getArtistAlbums(id)])
      .then(([detail, songsRes, albumsRes]) => {
        if (cancelled) return;
        setInfo(detail);
        setSongs(songsRes.songs as unknown as MusicInfo[]);
        setAlbums(albumsRes.albums);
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
          <p>加载歌手信息...</p>
        </div>
      </div>
    );
  }

  if (error || !info) {
    return (
      <div className="af-playlist-detail-view">
        <div className="af-empty-state">
          <p>加载失败</p>
          <span>{error || "歌手不存在"}</span>
          <div className="af-playlist-actions" style={{ marginTop: 16 }}>
            <button
              type="button"
              className="af-btn-primary"
              onClick={() => setReloadSeed((seed) => seed + 1)}
            >
              重试
            </button>
            <button type="button" className="af-btn-secondary" onClick={() => navigate(-1)}>
              返回
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="af-playlist-detail-view">
      <div className="af-playlist-detail-header">
        <div className="af-playlist-detail-info">
          <div className="af-playlist-detail-cover" style={{ borderRadius: "50%" }}>
            {info.picUrl ? (
              <img src={coverSrc(info.picUrl, DETAIL_COVER_CSS_SIZE)} alt={info.name} />
            ) : (
              <div className="af-cover-placeholder"><User size={64} /></div>
            )}
          </div>

          <div className="af-playlist-detail-meta">
            <h1>{info.name}</h1>
            {info.alias.length > 0 && (
              <p className="af-playlist-description">别名：{info.alias.join(" / ")}</p>
            )}
            <p className="af-playlist-stats">
              {info.musicSize} 首作品 · {info.albumSize} 张专辑
            </p>
            {info.briefDesc && (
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
                  {info.briefDesc}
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
                <span>{isPlayAllPending ? '加载中' : '播放热门'}</span>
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

      <div className="af-artist-tabs" role="tablist" aria-label="歌手内容分类">
        <button
          id={`${tabBaseId}-tab-songs`}
          type="button"
          role="tab"
          aria-selected={tab === "songs"}
          aria-controls={`${tabBaseId}-panel-songs`}
          className={tab === "songs" ? "af-tab-active" : ""}
          onClick={() => setTab("songs")}
        >
          热门歌曲（{songs.length}）
        </button>
        <button
          id={`${tabBaseId}-tab-albums`}
          type="button"
          role="tab"
          aria-selected={tab === "albums"}
          aria-controls={`${tabBaseId}-panel-albums`}
          className={tab === "albums" ? "af-tab-active" : ""}
          onClick={() => setTab("albums")}
        >
          专辑（{albums.length}）
        </button>
      </div>

      {tab === "songs" && (
        <div
          id={`${tabBaseId}-panel-songs`}
          role="tabpanel"
          aria-labelledby={`${tabBaseId}-tab-songs`}
          className="af-playlist-songs"
        >
          {songs.length === 0 ? (
            <div className="af-empty-state"><p>暂无热门歌曲</p></div>
          ) : (
            <>
              <div className="af-list-filter-bar">
                <Search size={15} className="af-list-filter-icon" aria-hidden="true" />
                <input
                  type="text"
                  className="af-list-filter-input"
                  aria-label="筛选歌手热门歌曲"
                  placeholder="筛选热门歌曲或专辑…"
                  value={filterQuery}
                  onChange={(event) => setFilterQuery(event.target.value)}
                />
                {filterQuery && (
                  <button
                    type="button"
                    className="af-list-filter-clear"
                    aria-label="清空歌曲筛选"
                    onClick={() => setFilterQuery("")}
                  >
                    <X size={14} aria-hidden="true" />
                  </button>
                )}
              </div>
              {visibleSongs.length === 0 ? (
                <div className="af-empty-state">
                  <p>没有匹配的歌曲</p>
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
      )}

      {tab === "albums" && (
        <div
          id={`${tabBaseId}-panel-albums`}
          role="tabpanel"
          aria-labelledby={`${tabBaseId}-tab-albums`}
          className="af-artist-albums-grid"
        >
          {albums.length === 0 ? (
            <div className="af-empty-state"><p>暂无专辑</p></div>
          ) : (
            albums.map((album) => (
              <button
                key={album.id}
                type="button"
                className="af-album-card"
                onClick={() => navigate(`/album/${album.id}`)}
              >
                <div className="af-album-cover">
                  {album.picUrl ? <img src={coverSrc(album.picUrl, CARD_COVER_CSS_SIZE)} alt={album.name} /> : <div className="af-cover-placeholder"><Music2 size={32} aria-hidden="true" /></div>}
                </div>
                <div className="af-album-meta">
                  <h3 className="af-album-name">{album.name}</h3>
                  <p className="af-album-info">
                    {album.trackCount ? `${album.trackCount} 首` : ""}
                    {album.publishTime ? ` · ${formatDate(album.publishTime)}` : ""}
                  </p>
                </div>
              </button>
            ))
          )}
        </div>
      )}

      <style>{`
        .af-artist-tabs {
          display: flex;
          gap: 8px;
          padding: 16px 0;
          border-bottom: 1px solid var(--af-border-secondary);
          margin-bottom: 16px;
        }
        .af-artist-tabs button {
          padding: 8px 18px;
          background: var(--af-button-secondary-bg);
          border: 1px solid var(--af-button-secondary-border);
          color: var(--af-text-primary);
          font-size: 14px;
          font-weight: 600;
          cursor: pointer;
          border-radius: var(--af-radius-md);
        }
        .af-artist-tabs button:hover {
          border-color: var(--af-button-secondary-hover-border);
          background: var(--af-button-secondary-hover-bg);
        }
        .af-artist-tabs button.af-tab-active {
          color: var(--af-accent-strong);
          border-color: var(--af-button-active-border);
          background: var(--af-button-active-bg);
          box-shadow: var(--af-button-active-shadow);
        }
        .af-artist-albums-grid {
          display: grid;
          grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
          gap: 18px;
        }
        .af-album-card {
          display: flex;
          flex-direction: column;
          gap: 8px;
          padding: 0;
          background: transparent;
          border: none;
          cursor: pointer;
          text-align: left;
        }
        .af-album-cover {
          width: 100%;
          aspect-ratio: 1 / 1;
          border-radius: var(--af-radius-md);
          overflow: hidden;
          background: var(--af-bg-secondary);
          transition: transform 0.2s;
        }
        .af-album-cover img {
          width: 100%;
          height: 100%;
          object-fit: cover;
        }
        .af-album-card:hover .af-album-cover {
          transform: translateY(-2px);
        }
        .af-album-name {
          font-size: 14px;
          font-weight: 600;
          color: var(--af-text-primary);
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
          margin: 0;
        }
        .af-album-meta {
          min-width: 0;
          display: flex;
          flex-direction: column;
          gap: 2px;
        }
        .af-album-info {
          font-size: 12px;
          color: var(--af-text-secondary);
          margin: 0;
        }
      `}</style>
    </div>
  );
}
