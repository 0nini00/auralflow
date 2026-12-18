import { fetch } from "@tauri-apps/plugin-http";
import type { MusicInfo } from "@lx/core";
import { mapWySong } from "@/services/neteasePlaylistUtils";
import { getWyCookie } from "@/services/wyAccountService";
import { assertWyOk, sendWyWeapi } from "@/services/wyRequest";

const COMMENT_HEADERS = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  Referer: "https://music.163.com/",
  Accept: "application/json, text/plain, */*",
};

export interface WySongCommentReply {
  user: {
    nickname: string;
  };
  content: string;
}

export interface WySongComment {
  commentId: number;
  content: string;
  time: number;
  likedCount: number;
  user: {
    userId: number;
    nickname: string;
    avatarUrl: string;
  };
  beReplied?: WySongCommentReply[];
}

export interface WySongCommentsPage {
  hotComments: WySongComment[];
  comments: WySongComment[];
  total: number;
  more: boolean;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function normalizeComment(raw: unknown): WySongComment | null {
  const item = asRecord(raw);
  const content = typeof item.content === "string" ? item.content : "";
  if (!content && item.commentId == null) return null;
  const user = asRecord(item.user);
  const rawReplies = Array.isArray(item.beReplied) ? item.beReplied : [];
  const beReplied: WySongCommentReply[] = rawReplies
    .map((reply) => {
      const r = asRecord(reply);
      const replyUser = asRecord(r.user);
      const replyContent = typeof r.content === "string" ? r.content : "";
      if (!replyContent) return null;
      return {
        user: { nickname: String(replyUser.nickname ?? "匿名用户") },
        content: replyContent,
      };
    })
    .filter((reply): reply is WySongCommentReply => reply !== null);

  return {
    commentId: Number(item.commentId ?? 0),
    content,
    time: Number(item.time ?? 0),
    likedCount: Number(item.likedCount ?? 0),
    user: {
      userId: Number(user.userId ?? 0),
      nickname: String(user.nickname ?? "网易云用户"),
      avatarUrl: String(user.avatarUrl ?? ""),
    },
    ...(beReplied.length > 0 ? { beReplied } : {}),
  };
}

/**
 * 获取网易云歌曲评论（热门 + 最新分页）。
 * 走公开评论接口，未登录亦可浏览。
 */
export async function fetchWySongComments(
  songId: string,
  offset = 0,
  limit = 20,
  signal?: AbortSignal,
): Promise<WySongCommentsPage> {
  const encodedId = encodeURIComponent(songId);
  const url = `https://music.163.com/api/v1/resource/comments/R_SO_4_${encodedId}?rid=R_SO_4_${encodedId}&offset=${offset}&total=${offset > 0}&limit=${limit}`;
  const resp = await fetch(url, {
    method: "GET",
    headers: COMMENT_HEADERS,
    signal,
  });
  if (!resp.ok) {
    throw new Error(`获取歌曲评论失败（HTTP ${resp.status}）`);
  }
  const text = await resp.text();
  let json: Record<string, unknown>;
  try {
    json = asRecord(JSON.parse(text));
  } catch {
    throw new Error("评论接口返回了无法解析的内容");
  }
  if (typeof json.code === "number" && json.code !== 200) {
    throw new Error(String(json.message || `获取歌曲评论失败（code=${json.code}）`));
  }

  const hotComments = (Array.isArray(json.hotComments) ? json.hotComments : [])
    .map(normalizeComment)
    .filter((item): item is WySongComment => item !== null);
  const comments = (Array.isArray(json.comments) ? json.comments : [])
    .map(normalizeComment)
    .filter((item): item is WySongComment => item !== null);
  const total = Number(json.total ?? comments.length);
  const more = Boolean(json.more);

  return {
    hotComments,
    comments,
    total: Number.isFinite(total) ? total : comments.length,
    more,
  };
}

/**
 * 向网易云歌曲发表评论（需要已登录网易云账号）。
 */
export async function sendWySongComment(
  songId: string,
  content: string,
): Promise<WySongComment | null> {
  const trimmed = content.trim();
  if (!trimmed) {
    throw new Error("评论内容不能为空");
  }
  const cookie = await getWyCookie();
  if (!cookie || !/MUSIC_U=/.test(cookie)) {
    throw new Error("请先登录网易云账号后再发表评论");
  }
  const body = await sendWyWeapi(
    "/resource/comments/add",
    {
      threadId: `R_SO_4_${songId}`,
      content: trimmed,
    },
    cookie,
  );
  assertWyOk(body);
  return body.comment ? normalizeComment(body.comment) : null;
}

/**
 * 获取网易云某首歌曲的相似推荐歌曲。
 */
export async function fetchWySimilarSongs(
  songId: string,
  limit = 30,
  signal?: AbortSignal,
): Promise<MusicInfo[]> {
  const cookie = await getWyCookie();
  const body = await sendWyWeapi(
    "/v1/discovery/simiSong",
    {
      songid: songId,
      limit,
      offset: 0,
    },
    cookie,
    signal,
  );
  assertWyOk(body);
  const rawSongs = Array.isArray(body.songs) ? body.songs : [];
  return rawSongs
    .map((item) => mapWySong(item))
    .filter((song) => Boolean(song.id));
}
