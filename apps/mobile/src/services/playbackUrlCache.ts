import AsyncStorage from "@react-native-async-storage/async-storage";
import { buildSongKey, orderPlaybackCandidates, type MusicInfo } from "@lx/core";
import { logger } from "@/services/logger";

/**
 * 移动端持久化播放 URL 缓存。
 * 对齐桌面端 desktop/src/services/persistentCache.ts 的 getCachedPlaybackUrl /
 * saveCachedPlaybackUrl / invalidateCachedPlaybackUrl，后端从 Tauri library 改为
 * AsyncStorage（移动端唯一可靠的持久化键值存储）。解析成功的 URL 落盘，
 * 冷启动 / 重启 app 后无需重新请求网关，节省流量与首播延迟。
 */

const STORAGE_KEY = "auralflow:playback-url-cache:v2";

export const PLAYBACK_URL_TTL_MS = 6 * 60 * 60 * 1000;
export const LOCAL_PLAYBACK_CACHE_TTL_MS = 365 * 24 * 60 * 60 * 1000;

const CACHE_VERSION = 2;
const MAX_PLAYBACK_URL_ENTRIES = 500;

interface CachedPlaybackUrlEntry {
  url: string;
  music: MusicInfo;
  quality: string;
  /** 需要自定义请求头的音源，缓存时一并保存以命中即播 */
  headers?: Record<string, string>;
  cachedAt: number;
  expiresAt: number;
}

interface PlaybackUrlCacheState {
  version: number;
  playbackUrls: Record<string, CachedPlaybackUrlEntry>;
}

export interface CachedPlaybackUrl {
  url: string;
  quality: string;
  headers?: Record<string, string>;
  /** 缓存写入时实际解析成功的那一条（可能是搜索变体）；旧版条目可能缺失 */
  music?: MusicInfo;
  fromCache: true;
}

function createEmptyCache(): PlaybackUrlCacheState {
  return { version: CACHE_VERSION, playbackUrls: {} };
}

function normalizeCache(value: unknown): PlaybackUrlCacheState {
  if (!value || typeof value !== "object") return createEmptyCache();
  const record = value as Record<string, unknown>;
  if (record.version !== CACHE_VERSION) return createEmptyCache();
  const playbackUrls =
    record.playbackUrls && typeof record.playbackUrls === "object"
      ? (record.playbackUrls as Record<string, CachedPlaybackUrlEntry>)
      : {};
  return { version: CACHE_VERSION, playbackUrls };
}

let cachePromise: Promise<PlaybackUrlCacheState> | null = null;
let writeQueue: Promise<void> = Promise.resolve();
/**
 * 读盘曾失败（键读不出来或内容解析不了）：磁盘上可能仍有旧缓存，
 * 此时任何内存写回都会把「看起来是空缓存」的状态全量落盘，静默销毁原数据。
 * 置位后本会话拒绝写盘，直到某次重新读盘成功（resetPlaybackUrlCacheMemory / 冷启动）。
 */
let cacheLoadFailed = false;

async function loadCache(): Promise<PlaybackUrlCacheState> {
  if (!cachePromise) {
    cachePromise = AsyncStorage.getItem(STORAGE_KEY)
      .then((raw) => {
        cacheLoadFailed = false;
        return raw ? normalizeCache(JSON.parse(raw)) : createEmptyCache();
      })
      .catch((error) => {
        cachePromise = null;
        cacheLoadFailed = true;
        logger.warn("[播放URL缓存] 读盘失败，本次会话停止写回以免覆盖原缓存", error);
        return createEmptyCache();
      });
  }
  return cachePromise;
}

function getCacheKey(music: Pick<MusicInfo, "source" | "id">, quality: string): string {
  return `${buildSongKey(music)}:${quality}`;
}

function ttlFor(music: MusicInfo, url: string): number {
  if (url.startsWith("file://") || music.source === "local") return LOCAL_PLAYBACK_CACHE_TTL_MS;
  return PLAYBACK_URL_TTL_MS;
}

function prune(cache: PlaybackUrlCacheState, now: number): void {
  for (const [key, entry] of Object.entries(cache.playbackUrls)) {
    if (!entry || entry.expiresAt <= now) delete cache.playbackUrls[key];
  }
  const remaining = Object.entries(cache.playbackUrls);
  if (remaining.length <= MAX_PLAYBACK_URL_ENTRIES) return;
  remaining
    .sort(([, left], [, right]) => right.cachedAt - left.cachedAt)
    .slice(MAX_PLAYBACK_URL_ENTRIES)
    .forEach(([key]) => delete cache.playbackUrls[key]);
}

async function saveCache(cache: PlaybackUrlCacheState, now = Date.now()): Promise<void> {
  // 读盘失败期间的内存态不可信（可能是空缓存）：写回会用空数据全量覆盖磁盘上的原缓存。
  if (cacheLoadFailed) return;
  prune(cache, now);
  const snapshot = JSON.stringify(cache);
  writeQueue = writeQueue
    .catch(() => undefined)
    .then(() => AsyncStorage.setItem(STORAGE_KEY, snapshot));
  await writeQueue;
}

export function normalizeQualityKey(quality: string): string {
  const trimmed = quality.trim().toLowerCase();
  if (trimmed === "999") return "flac24bit";
  if (trimmed === "740") return "flac";
  if (/^\d+$/.test(trimmed)) return `${trimmed}k`;
  return trimmed;
}

/**
 * 按音质降级链查询持久化 URL 缓存。命中即返回（含请求头与命中条目），
 * 过期条目就地清理。variants 缺省时从 song.variants 推断主条目优先的候选序。
 */
export async function getCachedPlaybackUrl(
  song: MusicInfo,
  qualityPreference: string[],
  variants?: MusicInfo[],
  now = Date.now(),
): Promise<CachedPlaybackUrl | null> {
  const cache = await loadCache();
  const candidates = variants && variants.length ? variants : orderPlaybackCandidates(song);

  for (const music of candidates) {
    for (const quality of qualityPreference) {
      const key = getCacheKey(music, normalizeQualityKey(quality));
      const entry = cache.playbackUrls[key];
      if (!entry) continue;
      if (entry.expiresAt <= now) {
        delete cache.playbackUrls[key];
        void saveCache(cache, now);
        continue;
      }
      return {
        url: entry.url,
        quality: entry.quality,
        headers: entry.headers,
        music: entry.music,
        fromCache: true,
      };
    }
  }

  return null;
}

/**
 * 写入持久化 URL 缓存，索引在「实际解析成功的那条」上。
 * 调用方传解析确实用到的实体（可能是变体），主条目下次再来查时
 * 由候选链枚举命中（getCachedPlaybackUrl 的 candidates 覆盖变体主键）。
 */
export async function saveCachedPlaybackUrl(
  song: MusicInfo,
  resolved: { url: string; quality: string; headers?: Record<string, string> },
  now = Date.now(),
): Promise<void> {
  const cache = await loadCache();
  const qualityKey = normalizeQualityKey(resolved.quality);
  const entry: CachedPlaybackUrlEntry = {
    url: resolved.url,
    music: song,
    quality: qualityKey,
    headers: resolved.headers,
    cachedAt: now,
    expiresAt: now + ttlFor(song, resolved.url),
  };

  cache.playbackUrls[getCacheKey(song, qualityKey)] = entry;
  await saveCache(cache, now);
}

export async function invalidateCachedPlaybackUrl(
  music: MusicInfo,
  quality?: string,
): Promise<void> {
  const cache = await loadCache();
  const prefix = `${buildSongKey(music)}:`;
  let changed = false;

  if (quality) {
    const key = getCacheKey(music, normalizeQualityKey(quality));
    changed = key in cache.playbackUrls;
    delete cache.playbackUrls[key];
  } else {
    for (const key of Object.keys(cache.playbackUrls)) {
      if (!key.startsWith(prefix)) continue;
      delete cache.playbackUrls[key];
      changed = true;
    }
  }

  if (changed) await saveCache(cache);
}

export function resetPlaybackUrlCacheMemory(): void {
  // 置空而非预填空缓存：下次访问会重新从 AsyncStorage 加载，
  // 与冷启动（进程重启后 cachePromise 自然为 null）行为一致。
  cachePromise = null;
}

export async function clearPlaybackUrlCache(): Promise<void> {
  resetPlaybackUrlCacheMemory();
  await AsyncStorage.removeItem(STORAGE_KEY).catch(() => undefined);
}
