import { buildSongKey, orderPlaybackCandidates, type MusicInfo } from '@lx/core';
import { getLyrics, type LyricResponse } from '@/services/lyricsService';
import { playerEngine } from '@/services/playerEngine';
import { customSourceAccess } from '@/stores/customSourceStore';
import { canReuseCustomSourceResult, usesCustomSourceRuntime } from '@/services/customSourceAccess';
import { isLocalCachedPlaybackUrl } from '@/services/persistentCache';
import { snapshotCustomSourceAccess } from '@/services/customSourceGate';
import { useVariantPinStore } from '@/stores/variantPinStore';
import { buildStreamHeaders } from './streamHeaders';
import { probeStreamUrl } from './streamProbe';
import { resolvePlaybackUrl } from './playbackResolver';
import { waitWithSignal, throwIfAborted } from './cancellation';
import {
  buildPlaybackPrefetchEntry,
  type PlaybackPrefetchEntry,
  type PrefetchResolvedUrl,
} from './prefetchModel';

type RepeatMode = 'off' | 'all' | 'one';

export interface PrefetchNearbyTracksOptions {
  queue: MusicInfo[];
  currentIndex: number;
  repeatMode: RepeatMode;
  isShuffle?: boolean;
  fmMode?: boolean;
  resolvePlaybackUrl?: (
    music: MusicInfo,
    variants?: MusicInfo[],
    preferredQuality?: string,
    options?: { cacheMedia?: boolean; signal?: AbortSignal; bypassCache?: boolean },
  ) => Promise<PrefetchResolvedUrl | null | undefined>;
  getLyrics?: (music: MusicInfo, variants?: MusicInfo[], signal?: AbortSignal) => Promise<LyricResponse>;
  preloadUrl?: (url: string) => void;
  preloadCoverUrl?: (url: string) => void;
  /**
   * 校验预取到的地址是否真的可播；返回 `false` 表示服务端明确拒绝。
   *
   * 缺省用 `probeStreamUrl`（1 字节 Range，走 Rust 出站代理 + SSRF 守卫）。
   * 刻意不用 lx-music 那种「静音 Audio 元素试加载」：那会真的拉一段音频，
   * 而且本仓库的出站请求必须过 Rust 侧的 SSRF 判定，WebView 直连绕不过它。
   *
   * 只有「服务端明确拒绝」才算不可用（`definitive`）；超时 / 抖动 / 5xx
   * 下不了结论时放行，由播放器的错误回调兵底——与解析期探活同一套语义。
   */
  verifyUrl?: (
    url: string,
    music: MusicInfo,
    signal?: AbortSignal,
  ) => Promise<boolean>;
  now?: () => number;
}

const PREFETCH_TTL_MS = 10 * 60 * 1000;
/**
 * 预取校验的超时：只值一次 1 字节请求，不能把预取窗口拖住。
 *
 * 比解析期探活的 5s 短得多：预取是后台任务，结论「下不了」时直接放行
 * 交给播放器兵底，不值得为它占用出站连接。
 */
const PREFETCH_VERIFY_TIMEOUT_MS = 2_000;
const PREFETCH_OFFSETS = [-1, 1, 2] as const;
const SHUFFLE_PREFETCH_OFFSETS = [1, 2, -1] as const;
const prefetchCache = new Map<string, PlaybackPrefetchEntry>();
let cacheGeneration = 0;
interface PrefetchProducer {
  controller: AbortController;
  promise: Promise<void>;
  ready: Promise<PlaybackPrefetchEntry | undefined>;
  background: boolean;
  consumers: number;
  selectionKey: string;
}
const producers = new Map<string, PrefetchProducer>();

function releaseUnusedProducer(key: string, producer: PrefetchProducer): void {
  if (producer.background || producer.consumers > 0) return;
  producer.controller.abort();
  if (producers.get(key) === producer) producers.delete(key);
}

function replaceBackgroundWindow(tracks: MusicInfo[]): void {
  const keys = new Set(tracks.map(getTrackKey));
  for (const [key, producer] of producers) {
    producer.background = keys.has(key);
    releaseUnusedProducer(key, producer);
  }
}

/** 前台只租用生产者，切歌只释放自己的消费者；窗口维护（background 标记）完全由
 * replaceBackgroundWindow 负责，消费路径不批量降级其它预取——否则未命中缓存的
 * 歌会把所有空闲预取 abort 掉，随后 preloadNext 又原样重建，白耗一轮解析。 */
export async function consumePrefetchedTrack(music: MusicInfo, signal?: AbortSignal): Promise<PlaybackPrefetchEntry | undefined> {
  const key = getTrackKey(music);
  const cached = getPrefetchedTrack(music);
  if (cached) return cached;
  const producer = producers.get(key);
  if (!producer || producer.selectionKey !== getSelectionKey(music)) return undefined;
  producer.consumers++;
  try {
    const entry = await waitWithSignal(producer.ready, signal);
    return entry && !producer.controller.signal.aborted && isEntryAccessible(entry) && producer.selectionKey === getSelectionKey(music) ? entry : undefined;
  } finally {
    producer.consumers--;
    releaseUnusedProducer(key, producer);
  }
}


function getTrackKey(music: MusicInfo): string {
  return `${music.source}:${music.id}`;
}

function getCoverUrl(music: MusicInfo): string | undefined {
  return music.img || music.picUrl || undefined;
}

function getQueueIndex(queueLength: number, currentIndex: number, offset: number, repeatMode: RepeatMode): number | null {
  if (queueLength <= 0 || currentIndex < 0 || currentIndex >= queueLength) return null;
  const rawIndex = currentIndex + offset;
  if (rawIndex >= 0 && rawIndex < queueLength) return rawIndex;
  if (repeatMode !== 'all') return null;
  return ((rawIndex % queueLength) + queueLength) % queueLength;
}

function getNearbyTracks(
  queue: MusicInfo[],
  currentIndex: number,
  repeatMode: RepeatMode,
  isShuffle: boolean,
): MusicInfo[] {
  const seen = new Set<string>();
  const result: MusicInfo[] = [];
  const offsets = isShuffle ? SHUFFLE_PREFETCH_OFFSETS : PREFETCH_OFFSETS;

  for (const offset of offsets) {
    const index = getQueueIndex(queue.length, currentIndex, offset, repeatMode);
    if (index == null || index === currentIndex) continue;

    const music = queue[index];
    if (!music) continue;

    const key = getTrackKey(music);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(music);
  }

  return result;
}

function isFreshEntry(entry: PlaybackPrefetchEntry | undefined, now: number): boolean {
  return entry != null && now - entry.fetchedAt < PREFETCH_TTL_MS;
}

function getLocalAudioUrl(music: MusicInfo): string | undefined {
  if ('isLocal' in music && music.isLocal && 'url' in music && music.url) {
    return String(music.url);
  }
  return undefined;
}

function getPlaybackVariants(music: MusicInfo): MusicInfo[] {
  return orderPlaybackCandidates(music, useVariantPinStore.getState().getPinnedVariantKey(buildSongKey(music)));
}

function getSelectionKey(music: MusicInfo): string {
  return JSON.stringify([
    useVariantPinStore.getState().getPinnedVariantKey(buildSongKey(music)),
    getPlaybackVariants(music).map(getTrackKey),
  ]);
}

function defaultPreloadCover(url: string): void {
  if (typeof Image === 'undefined') return;
  const image = new Image();
  image.decoding = 'async';
  image.src = url;
}

/**
 * 预取到的地址是否值得交给前台。
 *
 * 本地文件（已落盘的音频 / 本地曲）不需要也不应该校验：它们不走网络，
 * 探活对 `asset:` / `file://` 无意义，而 `probeStreamUrl` 对非 http(s)
 * 直接返回 ok。远端地址才做一次廉价探活。
 *
 * 只有「服务端明确拒绝」（403/404/410/451）才判不可用：超时 / 抖动 / 5xx
 * 下不了结论，放行给播放器的错误回调与同曲换源链路兵底——与解析期探活
 * 同一套语义，避免把网络抖动误判成死链而白丢一个可能可用的地址。
 */
async function defaultVerifyUrl(url: string, music: MusicInfo, signal?: AbortSignal): Promise<boolean> {
  if (!/^https?:\/\//i.test(url) || isLocalCachedPlaybackUrl(url)) return true;
  try {
    const result = await probeStreamUrl(url, buildStreamHeaders(music.source), PREFETCH_VERIFY_TIMEOUT_MS, signal);
    return result.ok || !result.definitive;
  } catch {
    // 探活自身抛错（取消 / 出站守卫拒绝）不能反过来说地址不可用。
    return true;
  }
}

async function produceTrack(
  music: MusicInfo,
  options: Required<Pick<PrefetchNearbyTracksOptions, 'resolvePlaybackUrl' | 'getLyrics' | 'preloadUrl' | 'preloadCoverUrl' | 'verifyUrl' | 'now'>>,
  signal: AbortSignal,
  publish: (entry?: PlaybackPrefetchEntry) => void,
): Promise<void> {
  // 身份快照必须在第一个 await 之前取：调用之后才发生的清缓存/换选择，都要让本次结果作废。
  const generation = cacheGeneration;
  const selectionKey = getSelectionKey(music);
  const isCurrentSelection = () => !signal.aborted && generation === cacheGeneration && selectionKey === getSelectionKey(music);
  // 预取除了令牌还要代际：条目带着它供消费方比对；功能关着（没有令牌）时，
  // 也得靠它发现「预取期间被打开/换代」，见函数末尾。
  const access = await snapshotCustomSourceAccess();
  throwIfAborted(signal);
  const fetchedAt = options.now();
  const key = getTrackKey(music);
  if (getPrefetchedTrack(music, fetchedAt)) return;

  let entry: PlaybackPrefetchEntry = {
    ...buildPlaybackPrefetchEntry(music, null, fetchedAt),
    coverUrl: getCoverUrl(music),
    selectionKey,
  };

  if (entry.coverUrl) options.preloadCoverUrl(entry.coverUrl);

  try {
    const localUrl = getLocalAudioUrl(music);
    if (localUrl) {
      entry = {
        ...entry,
        ...buildPlaybackPrefetchEntry(music, { url: localUrl, quality: 'local', music }, fetchedAt),
        coverUrl: entry.coverUrl,
      };
    } else {
      const variants = getPlaybackVariants(music);
      const resolved = await waitWithSignal(options.resolvePlaybackUrl(music, variants, undefined, { cacheMedia: false, signal }), signal);
      if (resolved?.url) {
        // 同一 source 的链接也可能来自 LX（普通自定义源或隐藏兜底），不能用 source 推断权限。
        if (!canReuseCustomSourceResult(resolved.backend, access.operation)) return;
        entry = {
          ...entry,
          ...buildPlaybackPrefetchEntry(music, resolved, fetchedAt),
          customSourceVersion: usesCustomSourceRuntime(resolved.backend) ? access.version : undefined,
          coverUrl: entry.coverUrl,
        };
        // 预取到的地址先验一次可播性：死链（签名过期 / 被下架）在切歌前就换掉，
        // 而不是等用户切到它才报错。验不过时绕过缓存重解析一次
        // （bypassCache 摆脱的正是刚刚失败的那条）。
        //
        // 重解析得到的地址**必须再验一次**：bypassCache 只保证不走缓存，
        // 不保证新地址可用（音源可能仍然只给同一条死链）。只验第一次就把
        // 重解析的结果交出去，等于把「已知死链」换个姿势送回前台。
        if (await waitWithSignal(options.verifyUrl(resolved.url, resolved.music ?? music, signal), signal) === false) {
          if (!isCurrentSelection()) return;
          const refreshed = await waitWithSignal(
            options.resolvePlaybackUrl(music, variants, undefined, { cacheMedia: false, bypassCache: true, signal }),
            signal,
          );
          if (!isCurrentSelection()) return;
          const refreshedUrl = refreshed?.url;
          const refreshedUsable = !!refreshedUrl
            && canReuseCustomSourceResult(refreshed.backend, access.operation)
            && await waitWithSignal(options.verifyUrl(refreshedUrl, refreshed.music ?? music, signal), signal) !== false;
          if (refreshed && refreshedUsable) {
            entry = {
              ...entry,
              ...buildPlaybackPrefetchEntry(music, refreshed, fetchedAt),
              customSourceVersion: usesCustomSourceRuntime(refreshed.backend) ? access.version : undefined,
              coverUrl: entry.coverUrl,
            };
          } else {
            // 重解析也给不出可用地址：不交死链，让消费方走正常解析链。
            // 必须整体重建而不是只清 url —— entry 上还留着死链的 backend /
            // candidateId / quality，只清 url 会让消费方拿到一组自相矛盾的元数据。
            entry = { ...entry, url: undefined, backend: undefined, candidateId: undefined, quality: undefined, fallbacks: undefined };
          }
        }
      }
    }
    if (!isCurrentSelection()) return;
    if (entry.url) options.preloadUrl(entry.url);
  } catch (error) {
    entry.error = error instanceof Error ? error.message : String(error);
  }

  if (!isCurrentSelection()) return;
  // URL 阶段结束即交还前台；取链失败时也不能让歌词阻塞正常重解析。
  publish(entry.url && isEntryAccessible(entry) ? entry : undefined);
  try {
    entry.lyrics = await waitWithSignal(options.getLyrics(music, undefined, signal), signal);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    entry.error = entry.error ? `${entry.error}\n${message}` : message;
  }

  // 失效操作的空结果也不能占住 TTL，阻止重新开启后的新预取。
  if (!entry.url && customSourceAccess.version !== access.version) return;
  if (!isEntryAccessible(entry) || !isCurrentSelection()) return;
  prefetchCache.set(key, entry);
}

function prefetchTrack(music: MusicInfo, options: Parameters<typeof produceTrack>[1]): Promise<void> {
  const key = getTrackKey(music);
  if (getPrefetchedTrack(music, options.now())) return Promise.resolve();
  const selectionKey = getSelectionKey(music);
  const existing = producers.get(key);
  if (existing && existing.selectionKey === selectionKey && !existing.controller.signal.aborted) {
    existing.background = true;
    return existing.promise;
  }
  if (existing) existing.controller.abort();
  const controller = new AbortController();
  let publish!: (entry?: PlaybackPrefetchEntry) => void;
  const ready = new Promise<PlaybackPrefetchEntry | undefined>(resolve => { publish = resolve; });
  const producer: PrefetchProducer = { controller, selectionKey, consumers: 0, background: true, ready, promise: Promise.resolve() };
  producers.set(key, producer);
  producer.promise = produceTrack(music, options, controller.signal, publish).catch(error => {
    if (!controller.signal.aborted) throw error;
  }).finally(() => {
    publish();
    if (producers.get(key) === producer) producers.delete(key);
  });
  return producer.promise;
}

export async function prefetchNearbyTracks({
  queue,
  currentIndex,
  repeatMode,
  isShuffle = false,
  fmMode = false,
  resolvePlaybackUrl: resolveUrl = resolvePlaybackUrl,
  getLyrics: loadLyrics = getLyrics,
  preloadUrl = (url) => playerEngine.preload(url),
  preloadCoverUrl = defaultPreloadCover,
  verifyUrl = defaultVerifyUrl,
  now = () => Date.now(),
}: PrefetchNearbyTracksOptions): Promise<void> {
  if (fmMode || queue.length === 0) { replaceBackgroundWindow([]); return; }

  const dependencies = {
    resolvePlaybackUrl: resolveUrl,
    getLyrics: loadLyrics,
    preloadUrl,
    preloadCoverUrl,
    verifyUrl,
    now,
  };

  // 并行预取所有邻近歌曲，避免单首 URL 解析卡顿拖慢整体
  const tracks = getNearbyTracks(queue, currentIndex, repeatMode, isShuffle);
  replaceBackgroundWindow(tracks);
  await Promise.all(tracks.map((music) => prefetchTrack(music, dependencies)));
}

/**
 * 按曲目列表直接预取（供私人 FM 等非队列上下文使用）：
 * 解析播放 URL + 预取歌词/封面并写入缓存，切歌时 URL 命中预取缓存秒开。
 */
export async function prefetchTracks(musicList: MusicInfo[]): Promise<void> {
  replaceBackgroundWindow(musicList);
  if (musicList.length === 0) return;

  const dependencies = {
    resolvePlaybackUrl,
    getLyrics,
    preloadUrl: (url: string) => playerEngine.preload(url),
    preloadCoverUrl: defaultPreloadCover,
    verifyUrl: defaultVerifyUrl,
    now: () => Date.now(),
  };

  await Promise.all(musicList.map((music) => prefetchTrack(music, dependencies)));
}

function isEntryAccessible(entry: PlaybackPrefetchEntry): boolean {
  // 隐藏兜底与普通自定义源共用 LX 脚本生命周期：脚本停用/升级后预取条目必须失效。
  if (!usesCustomSourceRuntime(entry.backend)) return true;
  // 读缓存是同步的、手里没有令牌：直接问当前是否启用，并核对条目是不是这一代取到的。
  return customSourceAccess.isEnabled() && entry.customSourceVersion === customSourceAccess.version;
}

export function getPrefetchedTrack(music: MusicInfo, now = Date.now()): PlaybackPrefetchEntry | undefined {
  const key = getTrackKey(music);
  const entry = prefetchCache.get(key);
  if (entry && (!isFreshEntry(entry, now) || !isEntryAccessible(entry) || entry.selectionKey !== getSelectionKey(music))) {
    prefetchCache.delete(key);
    return undefined;
  }
  return entry;
}

export function clearPlaybackPrefetchCache(): void {
  cacheGeneration++;
  for (const producer of producers.values()) producer.controller.abort();
  producers.clear();
  prefetchCache.clear();
}

export function invalidatePrefetchedTrack(music: MusicInfo): void {
  const key = getTrackKey(music);
  producers.get(key)?.controller.abort();
  producers.delete(key);
  prefetchCache.delete(key);
}
