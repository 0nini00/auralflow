import type { MusicInfo } from "@lx/core";
import { normalizeWyMvId } from "@/services/neteasePlaylistUtils";
import { getWyCookie } from "@/services/wyAccountService";
import { sendWyWeapi } from "@/services/wyRequest";

export type MvResolution = 1080 | 720 | 480;

export interface MvPlaybackSource {
  mvId: string;
  url: string;
  resolution: MvResolution;
  type?: "mp4" | "hls";
}

interface WyMvUrlData {
  code?: number;
  url?: unknown;
  r?: unknown;
  msg?: string;
}

const RESOLUTIONS: readonly MvResolution[] = [1080, 720, 480];
const GLOBAL_FAILURE_CODES = new Set([301, 302, 401, 403, 407, 429]);
const MV_ID_CACHE_MAX = 200;

/** songId -> 官方 mvId（null 表示已查确认无 MV）。仅缓存明确结果，不缓存网络错误。 */
const mvIdCache = new Map<string, string | null>();
const inflightMvIdLookups = new Map<string, Promise<string | null>>();

function setCachedMvId(songId: string, mvId: string | null): void {
  if (mvIdCache.has(songId)) {
    mvIdCache.delete(songId);
  } else if (mvIdCache.size >= MV_ID_CACHE_MAX) {
    const oldest = mvIdCache.keys().next().value;
    if (oldest !== undefined) mvIdCache.delete(oldest);
  }
  mvIdCache.set(songId, mvId);
}

export function __clearWyMvIdCacheForTests(): void {
  mvIdCache.clear();
  inflightMvIdLookups.clear();
}

/**
 * 同步读取歌曲已知的 MV ID：
 * - `string`：确定有 MV；
 * - `null`：确定无 MV（非网易云源、无效 ID 或已查确认无 MV）；
 * - `undefined`：尚未确认（歌曲未带 mvId 且未命中缓存），需异步调用 `resolveWySongMvId`。
 */
export function getCachedWySongMvId(
  song: Pick<MusicInfo, "source" | "id" | "mvId"> | null | undefined,
): string | null | undefined {
  if (!song || song.source !== "wy") return null;
  const direct = normalizeWyMvId(song.mvId);
  if (direct) return direct;

  const songId = String(song.id ?? "").trim();
  const numericId = Number(songId);
  if (!Number.isFinite(numericId) || numericId <= 0) return null;

  if (mvIdCache.has(songId)) return mvIdCache.get(songId) ?? null;
  return undefined;
}

function getResolutionCandidates(preferred: MvResolution): MvResolution[] {
  const start = RESOLUTIONS.indexOf(preferred);
  return start >= 0 ? RESOLUTIONS.slice(start) : [...RESOLUTIONS];
}

function isSafeMediaUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

function inferSourceType(url: string): MvPlaybackSource["type"] {
  const pathname = url.split(/[?#]/, 1)[0].toLowerCase();
  if (pathname.endsWith(".m3u8")) return "hls";
  if (pathname.endsWith(".mp4")) return "mp4";
  return undefined;
}

function isGlobalFailure(code: unknown, message?: string): boolean {
  if (typeof code === "number" && GLOBAL_FAILURE_CODES.has(code)) return true;
  return /登录|鉴权|认证|权限|禁止|限流|频繁|rate.?limit|forbidden|unauthorized/i.test(message ?? "");
}

function formatResolutionError(resolution: MvResolution, message: string): string {
  return `${resolution}p: ${message}`;
}

/**
 * 解析网易云歌曲对应的官方 MV ID：
 * 歌曲自带有效 mvId 或命中内存缓存时直接复用（零网络）；缺失时通过 /v3/song/detail 补查。
 */
export async function resolveWySongMvId(
  song: Pick<MusicInfo, "source" | "id" | "mvId">,
  signal?: AbortSignal,
): Promise<string | null> {
  if (song.source !== "wy") return null;
  const songId = String(song.id ?? "").trim();
  const direct = normalizeWyMvId(song.mvId);
  if (direct) {
    if (songId) setCachedMvId(songId, direct);
    return direct;
  }

  const numericId = Number(songId);
  if (!Number.isFinite(numericId) || numericId <= 0) return null;

  if (mvIdCache.has(songId)) {
    return mvIdCache.get(songId) ?? null;
  }

  let pending = inflightMvIdLookups.get(songId);
  if (!pending) {
    // 共享同曲目的补查请求不绑定单个调用方的 signal，避免一个组件卸载误取消其他入口的查询；
    // /v3/song/detail 的官方 mv 字段属公开元数据，匿名查询即可，避免被动探测触发设置读盘副作用。
    pending = (async () => {
      const body = await sendWyWeapi(
        "/v3/song/detail",
        {
          c: JSON.stringify([{ id: numericId }]),
          ids: JSON.stringify([numericId]),
        },
        "",
      );
      if (typeof body.code === "number" && body.code !== 200) {
        throw new Error(String(body.message || body.msg || `查询歌曲 MV 信息失败（code=${body.code}）`));
      }
      const songs = Array.isArray(body.songs) ? body.songs : [];
      const first = songs[0] as Record<string, unknown> | undefined;
      const resolved = normalizeWyMvId(first?.mv ?? first?.mvid) ?? null;
      setCachedMvId(songId, resolved);
      return resolved;
    })().finally(() => {
      inflightMvIdLookups.delete(songId);
    });
    inflightMvIdLookups.set(songId, pending);
  }

  const result = await pending;
  if (signal?.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }
  return result;
}

/**
 * 按首选清晰度向下回退（1080p → 720p → 480p）获取网易云 MV 播放地址。
 */
export async function fetchWyMvPlaybackSource(
  mvId: string,
  preferred: MvResolution = 1080,
  signal?: AbortSignal,
): Promise<MvPlaybackSource> {
  const normalizedMvId = normalizeWyMvId(mvId);
  if (!normalizedMvId) {
    throw new Error("缺少网易云 MV ID");
  }

  const cookie = (await getWyCookie()) ?? "";
  const candidates = getResolutionCandidates(preferred);
  const errors: string[] = [];

  for (const resolution of candidates) {
    const body = await sendWyWeapi(
      "/song/enhance/play/mv/url",
      { id: normalizedMvId, r: resolution },
      cookie,
      signal,
    );
    const outerMessage = typeof body.message === "string"
      ? body.message
      : typeof body.msg === "string"
        ? body.msg
        : undefined;
    if (body.code !== 200) {
      const message = outerMessage || `API code ${String(body.code)}`;
      if (isGlobalFailure(body.code, outerMessage)) {
        throw new Error(`获取网易云 MV 地址失败：${message}`);
      }
      errors.push(formatResolutionError(resolution, message));
      continue;
    }

    const data = (typeof body.data === "object" && body.data !== null ? body.data : {}) as WyMvUrlData;
    if (data.code != null && data.code !== 200) {
      const message = data.msg || `data.code ${data.code}`;
      if (isGlobalFailure(data.code, data.msg)) {
        throw new Error(`获取网易云 MV 地址失败：${message}`);
      }
      errors.push(formatResolutionError(resolution, message));
      continue;
    }

    const url = typeof data.url === "string" ? data.url.trim() : "";
    if (!url || !isSafeMediaUrl(url)) {
      errors.push(formatResolutionError(resolution, url ? "播放地址协议不受支持" : "播放地址为空"));
      continue;
    }

    const actualResolution = Number(data.r);
    const resolvedResolution = RESOLUTIONS.includes(actualResolution as MvResolution)
      ? (actualResolution as MvResolution)
      : resolution;

    return {
      mvId: normalizedMvId,
      url,
      resolution: resolvedResolution,
      type: inferSourceType(url),
    };
  }

  throw new Error(`网易云 MV ${normalizedMvId} 无可用播放地址：${errors.join("；")}`);
}
