import { isLocalMediaSong, localMediaSongKey } from "./localMediaPlaybackModel";
import { localMediaInputKey } from "./localMediaAssetsService";
import type { MusicInfo } from "@lx/core";
import {
  PLAYBACK_RESOLUTION_BUDGET_MS,
  interruptPlaybackResolution,
  runPlaybackResolution,
} from "./playbackResolution";
import { logger } from "@/services/logger";
import { parseUrl, getLyrics, buildStreamHeaders } from "./musicApi";
import { resolveWySongUrl } from "./wyDirectProvider";
import { isVipOfficialFirst } from "./officialPriority";
import { usePlayerStore } from "../stores/playerStore";
import type { PlayMode } from "../stores/playerStore";
import { resetListeningSession } from "./listenTrackerService";
import { useCustomSourceStore } from "../stores/customSourceStore";
import { requestCustomSourceMusicUrl } from "./customSourceRuntime";
import { cacheCover, cacheLyrics, getCachedLyrics, cacheAudioFile, deleteCachedAudioForMusic, getCachedAudioFile, isLocalFilePlayable, CACHEABLE_AUDIO_SOURCES } from "./cacheService";
import { getCachedPlaybackUrl, saveCachedPlaybackUrl, invalidateCachedPlaybackUrl } from "./playbackUrlCache";
import { getPersonalFmSongs, trashPersonalFmSong } from "./wyPlaylistService";
import {
  buildSongKey,
  CANDIDATE_PROBE_TIMEOUT_MS,
  getChildPlaybackDeadline,
  CUSTOM_SOURCE_MIN_ATTEMPT_MS,
  CUSTOM_SOURCE_PROBE_RESERVE_MS,
  CUSTOM_SOURCE_RESOLVE_BUDGET_MS,
  CUSTOM_SOURCE_SPREAD_MS,
  MAX_INFLIGHT_CUSTOM_SOURCE_REQUESTS,
  orderPlaybackCandidates,
  PRIMARY_BUDGET_MS,
  withBudget,
  assessPlaybackCandidate,
  createPlaybackRequestScheduler,
  type PlaybackCandidateAssessment,
  getCustomSourcePlaybackQualities,
} from "@lx/core";
import { getNextQueueNavigationState, getPreviousQueueNavigationState } from "@/services/queueNavigationModel";
import { buildPlaybackCacheQualityOrder, buildPlaybackQualityTiers, getPlaybackQualityFallbacks, normalizePlaybackQuality, normalizeSourceQualityLabel, resolveEffectivePlaybackQuality, type PlaybackQuality } from "@/services/playbackQualityModel";
import {
  DEFAULT_QUALITY_UPGRADE_WINDOW_MS,
  DEFAULT_SOURCE_STAGGER_MS,
  findCurrentLyricLineIndex,
  LYRIC_LINE_ADVANCE_HYSTERESIS_SECONDS,
  raceForBestQuality,
  raceStaggeredPriority,
} from "@lx/core";
import { applySwitchStepRequest, finishSwitchStep } from "@lx/core";
import { usePlaybackSettingsStore } from "@/stores/playbackSettingsStore";
import { useVariantPinStore } from "@/stores/variantPinStore";
import { buildPlaybackPrefetchKey, isPlaybackPrefetchKeyForSong } from "@/services/playbackPrefetchModel";
import {
  describeCrossSourceFailure,
  findTxVariants,
} from "@/services/crossSourceFallbackService";
import { probeStreamUrl, type StreamProbeResult } from "./streamProbe";
import { hydrateTxTrackMeta } from "./txMetaService";
import {
  resolveHiddenFromGroups,
  startHiddenSearch,
  type HiddenCandidateGroup,
  type HiddenFallbackResult,
} from "./hiddenFallbackService";
import { beginPlaybackRequest, getCurrentPlaybackRequestId, getPlaybackSeekRevision, isCurrentPlaybackRequest } from "./playbackRequest";
import { getSwitchStepSession, resetSwitchStepSession, type SwitchStepSession } from "./switchStepSession";
import { createCancellationScope, throwIfAborted, waitWithSignal } from "@/utils/cancellation";

// ─────────────────────────────────────────────────────────────
// 预读下一首：模块级缓存，解析后只缓存 URL（不播放）
// ─────────────────────────────────────────────────────────────
interface PrefetchedUrl {
  url: string;
  headers?: Record<string, string>;
  fetchedAt: number;
  candidateId?: string;
}
/** 解析结果：url/headers 是可用地址，song 是真正解析出的实体（可能是搜索变体）。 */
interface ResolvedSongPlayback {
  url: string;
  headers?: Record<string, string>;
  song: MusicInfo;
  candidateId?: string;
}

interface PlaybackAttemptContext {
  deadlineAt: number;
  excludedUrls: Set<string>;
  excludedCandidateIds: Set<string>;
}

interface ActivePlaybackAttempt {
  requestId: number;
  song: MusicInfo;
  context: PlaybackAttemptContext;
  resolved?: ResolvedSongPlayback;
  healthy?: boolean;
  committed: boolean;
  previousPosition: number | null;
  healthyProgress: number;
  seekRevision: number;
}

let activePlaybackAttempt: ActivePlaybackAttempt | null = null;
const HEALTHY_CANDIDATE_PROGRESS_SECONDS = 5;
const MAX_CONTINUOUS_PROGRESS_STEP_SECONDS = 2;
const PREFETCH_TTL_MS = 10 * 60 * 1000;
/**
 * 并发竞速整条降级链的总时间预算。
 *
 * 每档内网关与自定义源并发，单次请求超时 15s；多档串行最坏仍会叠加，
 * 给整条链一个总 deadline，超时停止降档直接报错，切歌在可预期时间内出结果。
 * 与桌面端共用 @lx/core 的总预算：旧值 12s 比桌面少 2s，同一脚本在桌面能播、
 * 在移动端却会超时。
 */
const RESOLVE_RACE_BUDGET_MS = PLAYBACK_RESOLUTION_BUDGET_MS;
/** FM 当前批次（播放历史）上限：只保留最新 50 条，对齐桌面端 fmHistory 上限。 */
const FM_HISTORY_MAX = 50;
const prefetchCache = new Map<string, PrefetchedUrl>();
/** 预读缓存条数上限：TTL 只在命中路径上判断，没被再次查到的条目否则永远留着。 */
const PREFETCH_CACHE_MAX_ENTRIES = 200;

function setCachedPrefetch(key: string, entry: PrefetchedUrl): void {
  if (!prefetchCache.has(key) && prefetchCache.size >= PREFETCH_CACHE_MAX_ENTRIES) {
    let oldestKey: string | undefined;
    let oldestAt = Number.POSITIVE_INFINITY;
    for (const [candidateKey, candidate] of prefetchCache) {
      if (candidate.fetchedAt < oldestAt) {
        oldestAt = candidate.fetchedAt;
        oldestKey = candidateKey;
      }
    }
    if (oldestKey !== undefined) prefetchCache.delete(oldestKey);
  }
  prefetchCache.set(key, entry);
}

/** 在线音频流统一浏览器 UA / wy、tx CDN 防盗链头由 musicApi 共享（播放与下载共用）。 */

/** 解析候选链：pin 首选 → 主条目 → 搜索变体（匹配度原序，去重）。 */
function buildPlaybackCandidates(song: MusicInfo): MusicInfo[] {
  return orderPlaybackCandidates(
    song,
    useVariantPinStore.getState().getPinnedVariantKey(buildSongKey(song)),
  );
}

function getCachedPrefetch(
  songs: readonly MusicInfo[],
  qualities: string | readonly string[],
): { entry: PrefetchedUrl; song: MusicInfo } | undefined {
  const qualityCandidates = typeof qualities === "string" ? [qualities] : qualities;
  for (const song of songs) {
    for (const quality of qualityCandidates) {
      const key = buildPlaybackPrefetchKey(song, quality);
      const entry = prefetchCache.get(key);
      if (!entry) continue;
      if (Date.now() - entry.fetchedAt < PREFETCH_TTL_MS) return { entry, song };
      prefetchCache.delete(key);
    }
  }
  return undefined;
}

export function clearPrefetchCache(): void {
  prefetchCache.clear();
}

/** 清掉某首歌的预读缓存。 */
function invalidatePrefetchForSong(song: MusicInfo): void {
  for (const key of prefetchCache.keys()) {
    if (isPlaybackPrefetchKeyForSong(key, song)) prefetchCache.delete(key);
  }
}

const LOCAL_FILE_URL_PREFIX = "file://";

/** 这个播放地址是不是磁盘上的音频缓存文件（解析链命中磁盘缓存时返回的就是 file:// 地址）。 */
export function isLocalFilePlaybackUrl(url: string | null): boolean {
  return url?.startsWith(LOCAL_FILE_URL_PREFIX) === true;
}

/**
 * 一首歌的「已解析结果」作废：播放结果证明它不可用（原生报错、判定为试听片段）时的唯一入口。
 *
 * 解析结果存在三级里，解析链按这个顺序查、命中即返回：预读（内存）→ 磁盘音频文件 →
 * 持久化 URL。漏清任何一级，重新解析都会原样拿回同一份坏结果。
 *
 * - 持久化 URL 与预读：一律清。
 * - 磁盘音频文件：由调用方用 `includeDiskAudio` 说明它有没有嫌疑。原生报错时只有正在播的
 *   就是本地文件才算（见 isLocalFilePlaybackUrl）：出问题的是在线链接（过期、403）时文件
 *   本身没有嫌疑，删掉它等于丢掉用户的离线缓存，而重新解析时命中它恰恰是最好的恢复。
 *   试听判定则一律算：试听片段可能已经落盘。
 *
 * 顺序：先清落盘的两级，最后清预读。解析链命中前两者时会回填预读，反过来清的话，
 * 并发的一次解析可以在两步之间把刚清掉的预读又填回去。
 */
export async function invalidateResolvedPlayback(song: MusicInfo, { includeDiskAudio }: { includeDiskAudio: boolean }): Promise<void> {
  try {
    await Promise.all([
      invalidateCachedPlaybackUrl(song),
      includeDiskAudio ? deleteCachedAudioForMusic(song) : undefined,
    ]);
  } finally {
    invalidatePrefetchForSong(song);
  }
}

export interface CustomSourceResolution {
  url: string;
  quality: string;
  candidateId: string;
  assessment: PlaybackCandidateAssessment;
  probe: StreamProbeResult;
}

/** 补齐 txMeta 的等待上限：详情接口通常 <1s，但不能让它吃掉整个竞速预算。 */
const TX_META_HYDRATE_TIMEOUT_MS = 1_500;

/** 候选先检查死链与试听，再按已验证/无结论进入竞速。 */
async function verifyPlaybackCandidate(
  url: string,
  music: MusicInfo,
  quality: string,
  deadlineAt: number,
  signal?: AbortSignal,
  attempt?: PlaybackAttemptContext,
): Promise<{ probe: StreamProbeResult; assessment: PlaybackCandidateAssessment }> {
  if (attempt?.excludedUrls.has(url)) throw new Error("该播放地址已被拒绝");
  const budget = Math.min(CANDIDATE_PROBE_TIMEOUT_MS, getChildPlaybackDeadline(deadlineAt) - Date.now());
  if (budget <= 0) throw new Error("播放候选检查预算耗尽");
  const probe = await waitWithSignal(withBudget(probeStreamUrl(url, buildStreamHeaders(music.source), budget, signal), budget), signal)
    ?? { ok: false, definitive: false, reason: "候选探活超时" };
  const assessment = assessPlaybackCandidate({ probe, quality, expectedDurationSeconds: music.interval });
  if (assessment.status === "rejected") {
    attempt?.excludedUrls.add(url);
    throw new Error(`候选地址不可用(${assessment.reason})`);
  }
  return { probe, assessment };
}

/**
 * 自定义音源解析：按前端排列顺序交错启动竞速，取达标结果中音质最高者。
 *
 * 用户要求（2026-09）：前端拖拽排序 = 播放优先权。前一个源结算立即启动下一个，
 * 未结算最多等 DEFAULT_SOURCE_STAGGER_MS 并行启动——顺序是优先权而非独占权，
 * 慢脚本（走第三方代理，正常耗时 3s+）不再被固定 2.5s 预算系统性击杀。
 * 音质不低于本轮最低档即可参与裁决；无启用源时快速抛错，不阻塞并发的网关通道。
 */
export async function resolveUrlWithCustomSource(
  song: MusicInfo,
  qualities: string[],
  deadlineAt?: number,
  signal?: AbortSignal,
  attempt?: PlaybackAttemptContext,
): Promise<CustomSourceResolution> {
  throwIfAborted(signal);
  // 内外层竞速都跟随解析链的剩余预算，并给外层探活留出余量（对齐桌面）：
  // 否则源启动得越晚越能拿满整份固定预算，内层叠外层可超总预算。
  const availableBudget = deadlineAt
    ? getChildPlaybackDeadline(deadlineAt - CUSTOM_SOURCE_PROBE_RESERVE_MS) - Date.now()
    : CUSTOM_SOURCE_RESOLVE_BUDGET_MS;
  const budgetMs = Math.min(CUSTOM_SOURCE_RESOLVE_BUDGET_MS, availableBudget);
  if (budgetMs <= CUSTOM_SOURCE_MIN_ATTEMPT_MS) {
    throw new Error("播放解析总预算不足，未尝试自定义音源");
  }
  const budgetEndsAt = Date.now() + budgetMs;
  const qualityDeadlineAt = getChildPlaybackDeadline(budgetEndsAt);
  const enabledSources = useCustomSourceStore
    .getState()
    .sources.filter((source) => {
      if (!source.enabled) return false;
      return getCustomSourcePlaybackQualities(source, song.source, qualities)
        .some(quality => !attempt?.excludedCandidateIds.has(`custom:${source.id}:${buildSongKey(song)}:${quality}`));
    });
  if (enabledSources.length === 0) {
    throw new Error("无可用的自定义音源");
  }
  if (qualities.length === 0) {
    throw new Error("没有可尝试的音质档位");
  }

  // QQ 历史歌单可能缺 file.media_mid：脚本拿 songmid 顶替会拼出 403 的文件名。
  // 只补 tx 曲目，且没有声明 tx 能力的源时不发无谓请求；详情请求有独立上限，
  // 超时就用原条目继续（网络失败不阻塞播放）。
  const txCapable = enabledSources.some((source) => {
    const info = source.sources?.tx;
    return !info || info.actions.includes("musicUrl");
  });
  const hydrateBudget = Math.min(TX_META_HYDRATE_TIMEOUT_MS, budgetEndsAt - Date.now() - CUSTOM_SOURCE_MIN_ATTEMPT_MS);
  const shouldHydrate = song.source === "tx" && txCapable && hydrateBudget > 0;
  const hydrateResult = shouldHydrate
    ? await waitWithSignal(withBudget(hydrateTxTrackMeta(song), hydrateBudget), signal)
    : null;
  if (shouldHydrate && hydrateResult == null) {
    logger.debug(`[customSource] txMeta 补全超时，使用原条目: ${song.name}`);
  }
  const targetSong = hydrateResult ?? song;
  const floorQuality = qualities[qualities.length - 1];
  const outcomes = enabledSources.map<string | undefined>(() => undefined);
  // 竞速是「源 × 音质」二维展开，最坏会同时打出 20+ 个请求；对第三方公益
  // 代理是明显放大，被限流后所有源一起变慢，竞速会退化成一起超时。
  // 每个已启动候选持有固定期限，新增来源不会缩短它的执行时间。
  const scheduler = createPlaybackRequestScheduler({ limit: MAX_INFLIGHT_CUSTOM_SOURCE_REQUESTS });
  const scope = createCancellationScope(signal);
  // 每个源:源内部也走同一个交错竞速——最高档先发,未回就在交错期后并发降档;
  // 首个达标结果开启升级窗口,最高档在窗口内赶上仍可翻盘。
  // 旧实现按档位串行等待:服务端对高清单走慢回退路径(实测 flac24bit 18.7s 才回
  // 320k 兜底,而 flac 只要 2.1s)时,整源被拖死,真正可用的档位从未被请求。
  const launchers = enabledSources.map((source, index) => () => (async () => {
    const sourceQualities = getCustomSourcePlaybackQualities(source, targetSong.source, qualities)
      .filter(quality => !attempt?.excludedCandidateIds.has(`custom:${source.id}:${buildSongKey(song)}:${quality}`));
    if (!sourceQualities.length) throw new Error(`${source.name} 未声明支持请求的音质`);
    const qualityLaunchers = sourceQualities.map((requested, qualityIndex) => () => scheduler.run(async requestSignal => {
      try {
        throwIfAborted(requestSignal);
        // 取链期间脚本主动 send(updateAlert) 时写入 store,让全局更新弹窗能感知
        const result = await requestCustomSourceMusicUrl(source, targetSong, requested, (alert) => {
          void useCustomSourceStore.getState().applyRuntimeUpdateAlert(source.id, alert)
            .catch((error) => logger.warn("音源更新提示保存失败", error));
        }, undefined, requestSignal);
        throwIfAborted(requestSignal);
        // 与网关通道同样归一化:脚本可能回传 "flac24bit" 之外的别名；
        // 无法识别的标签退回请求档位，不静默当成 320k（与桌面端同一规则）。
        const quality = normalizeSourceQualityLabel(result.quality, requested);
        // 先判死链再参与裁决：死地址胜出后会被外层探活否掉，且同一地址会被
        // 后续每个音质轮次复用；在候选层换下一个源/档位才是有效兜底。
        const evidence = await verifyPlaybackCandidate(result.url, targetSong, quality, qualityDeadlineAt, requestSignal, attempt);
        return {
          url: result.url,
          quality,
          candidateId: `custom:${source.id}:${buildSongKey(song)}:${requested}`,
          ...evidence,
        };
      } catch (error) {
        throw new Error(`${requested}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }, scope.signal, qualityIndex * enabledSources.length + index));
    try {
      return await raceStaggeredPriority(qualityLaunchers, {
        signal: scope.signal,
        getQuality: (value) => value.quality,
        isVerified: (value) => value.assessment.status === "verified",
        floor: floorQuality,
        ceiling: qualities[0],
        staggerMs: DEFAULT_SOURCE_STAGGER_MS,
        maxSpreadMs: CUSTOM_SOURCE_SPREAD_MS,
        upgradeWindowMs: DEFAULT_QUALITY_UPGRADE_WINDOW_MS,
        // 源内竞速跟随本轮总预算：没有它，外层到期后内层仍会按交错间隔
        // 把剩下的音质一个个发出去，用户已经在听了请求还在打。
        deadlineMs: Math.max(0, qualityDeadlineAt - Date.now()),
        formatError: (errors) => {
          const detail = errors
            .map((error) => (error instanceof Error ? error.message : String(error)))
            .join(" | ");
          return new Error(detail || "全部音质档位解析失败");
        },
      });
    } catch (error) {
      outcomes[index] = `${source.name} 全部音质失败:${error instanceof Error ? error.message : String(error)}`;
      throw new Error(outcomes[index]);
    }
  })());

  try {
    const winner = await raceStaggeredPriority(launchers, {
      signal: scope.signal,
      getQuality: (value) => value.quality,
      isVerified: (value) => value.assessment.status === "verified",
      floor: floorQuality,
      ceiling: qualities[0],
      staggerMs: DEFAULT_SOURCE_STAGGER_MS,
      maxSpreadMs: CUSTOM_SOURCE_SPREAD_MS,
      upgradeWindowMs: DEFAULT_QUALITY_UPGRADE_WINDOW_MS,
      deadlineMs: Math.max(0, budgetEndsAt - Date.now()),
      formatError: (errors) => {
        const detail = errors
          .map((error) => (error instanceof Error ? error.message : String(error)))
          .join(";");
        return new Error(detail || "全部音质档位解析失败");
      },
    });
    return {
      url: winner.url,
      quality: winner.quality,
      candidateId: winner.candidateId,
      assessment: winner.assessment,
      probe: winner.probe,
    };
  } catch (error) {
    const detail = outcomes.filter((item): item is string => Boolean(item)).join(";");
    const capped = detail.length > 500 ? `${detail.slice(0, 500)}...` : detail;
    throw new Error(capped || (error instanceof Error ? error.message : String(error)) || "所有自定义音源均解析失败");
  } finally {
    // 定稿或失败后同时取消排队和在途候选，HTTP 名额在实际请求结算时归还。
    scope.dispose();
  }
}

/**
 * 单轮竞速：内置网关与自定义音源同时发起本轮全部音质档，取音质最高的成功结果。
 *
 * 旧链路是串行降级（网关全链失败才轮到自定义源），慢通道会阻塞切歌；
 * 用户要求（2026-08）：不低于所选音质的档位一起竞速，本轮全败才降下一档。
 * 择优而非先到先得：否则网关的低档结果会抢在自定义音源的高档结果前面。
 *
 * 自定义源由 getCustomAttempt 惰性提供：调用方按「完整降级链」只竞速一次并在
 * 轮次间复用（对齐桌面端 playbackResolver）。旧实现每轮次重新唤醒一遍全部音源，
 * 实测 tx 场景第一轮烧完预算失败后第二轮才从零开始，可用结果被轮次序列推过
 * 总 deadline。
 */
type RacedQualityResult = CustomSourceResolution;

async function raceQualityTier(
  song: MusicInfo,
  qualities: string[],
  getCustomAttempt: () => Promise<RacedQualityResult>,
  holdUntil: string,
  deadlineAt: number,
  preferOfficial = false,
  signal?: AbortSignal,
  attempt?: PlaybackAttemptContext,
): Promise<RacedQualityResult> {
  // 主源通道按音质从高到低顺序尝试，第一个成功的即本轮最高可用档。
  // 不对每档并发：gdstudio 是免费网关，同一首歌并发多档容易触发限流，
  // 且顺序高→低本身就等价于择优（对齐桌面端 builtinNeteaseBackend）。
  // 音质统一归一化为标签：网关返回的是 br 数字串（"740"/"999"），
  // 而预读/持久化缓存的 key 用的是音质标签，不归一化会导致缓存永远查不到。
  //
  // 会员会话（preferOfficial）改走网易云官方直连：weapi 带 Cookie，拿到的就是
  // 账号权限内的最高音质；网关对 VIP 曲只能给降档/试听。官方失败仍会走下面的
  // 竞速与最终兜底，所以这里只是把最可靠的那条提前，不改变兜底语义。
  const primaryAttempt = (async () => {
    const errors: string[] = [];
    for (const quality of qualities) {
      const candidateId = `${preferOfficial ? "official" : "gateway"}:${buildSongKey(song)}:${quality}`;
      if (attempt?.excludedCandidateIds.has(candidateId)) {
        errors.push(`${quality}: 该播放来源已被播放器拒绝`);
        continue;
      }
      throwIfAborted(signal);
      try {
        const result = preferOfficial
          ? { url: await resolveWySongUrl(song, quality as PlaybackQuality, signal), quality }
          : await parseUrl(song, quality, signal);
        const resolvedQuality = normalizeSourceQualityLabel(result.quality, quality);
        const evidence = await verifyPlaybackCandidate(result.url, song, resolvedQuality, deadlineAt, signal, attempt);
        return {
          url: result.url,
          // 网关/脚本没给可识别档位时退回本次请求的档位（与桌面端同一规则）
          quality: resolvedQuality,
          candidateId,
          ...evidence,
        };
      } catch (error) {
        throwIfAborted(signal);
        errors.push(`${quality}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    throw new Error(
      `${preferOfficial ? "网易云会员直连" : "内置音乐 API"} 解析失败：${errors.join(" | ")}`,
    );
  })();

  // 懒切(对齐桌面端 playbackResolver):主源先行 2.5s,达标即定稿,自定义源零唤醒
  const remainingRaceBudget = () => Math.max(0, deadlineAt - Date.now() - CUSTOM_SOURCE_PROBE_RESERVE_MS);
  const primaryHit = await waitWithSignal(withBudget(primaryAttempt, Math.min(PRIMARY_BUDGET_MS, remainingRaceBudget())), signal);
  if (primaryHit?.assessment.status === "verified" && primaryHit.quality === normalizePlaybackQuality(qualities[0])) {
    return primaryHit;
  }

  const primaryRetry = primaryHit
    ? Promise.resolve(primaryHit)
    : primaryAttempt.catch((error: unknown) => {
        throw new Error(error instanceof Error ? error.message : String(error));
      });
  const customAttempt = getCustomAttempt();

  return waitWithSignal(raceForBestQuality([primaryRetry, customAttempt], {
    getQuality: (value) => value.quality,
    isVerified: (value) => value.assessment?.status === "verified",
    upgradeWindowMs: DEFAULT_QUALITY_UPGRADE_WINDOW_MS,
    ceiling: qualities[0],
    // 主源低于用户选定音质时只当兜底：旧实现 800ms 窗口一到就拿低档定稿，
    // 慢 3s+ 的自定义源还没回，用户选 flac 却播 320k。
    holdUntil,
    // 截止时采用已有候选，外层仍保留完整探活预算。
    deadlineMs: remainingRaceBudget(),
    formatError: (errors) => {
      const detail = errors
        .map((error) => (error instanceof Error ? error.message : String(error)))
        .join(";");
      return new Error(detail || "该音质档位全部解析失败");
    },
  }), signal);
}

/**
 * 解析单首歌曲的播放地址（优先命中预读缓存）。
 * 解析成功后写入预读缓存，供 playNext/playPrevious 直接复用。
 */
/**
 * 云盘曲取链：官方直连（带 Cookie），不做试听判定。
 *
 * 单独导出给 `downloadService` 用，而不是让它直接 import `wyDirectProvider`：
 * 下载链路会连带把 weapi 的加密依赖（crypto-js）拉进模块图，而下载用例的加载器
 * 只放行显式 mock 过的模块。放在这里复用已有的依赖边，不必改测试脚手架。
 */
export async function resolveCloudSongUrl(song: MusicInfo, quality: string): Promise<string> {
  return resolveWySongUrl(song, quality as PlaybackQuality);
}

async function resolveSongUrl(
  song: MusicInfo,
  qualityOverride?: string | null,
  options?: { skipPrefetchInflight?: boolean; signal?: AbortSignal; attempt?: PlaybackAttemptContext },
): Promise<ResolvedSongPlayback> {
  const signal = options?.signal;
  const attempt = options?.attempt;
  throwIfAborted(signal);
  // 计算音质降级链（显式指定音质时跳过预读/持久化缓存，避免旧码率命中）
  const quality = qualityOverride
    ? resolveEffectivePlaybackQuality(qualityOverride, qualityOverride)
    : resolveEffectivePlaybackQuality(song.quality, usePlaybackSettingsStore.getState().defaultQuality);
  const qualityCandidates = getPlaybackQualityFallbacks(quality);
  // 分轮次表：首轮为「不低于选定音质」的全部档位，之后逐档下调。
  const qualityTiers = buildPlaybackQualityTiers(quality);
  // 缓存查询单独一份档位表：必须覆盖「本次解析可能写下的全部档位」。
  //
  // 写入用的是竞速实际拿到的音质（resolvedQuality），而首轮竞速的候选是
  // 「不低于选定音质」的全部档位。实际音质高于用户选定档位时（用户选 flac、
  // 音源给 flac24bit；网关回 br=3229 归一化为 flac24bit；脚本回 hires），
  // 落键在 qualityCandidates 之外，磁盘上的整曲与持久化 URL 永远查不到——
  // 每次重播都重走网络解析，网络侧一失败就是「明明缓存过却播不了」。
  const cacheQualityOrder = buildPlaybackCacheQualityOrder(quality);
  // 候选播放链：pin 首选 → 主条目 → 搜索变体（匹配度原序，去重）。
  const playbackCandidates = buildPlaybackCandidates(song);

  // 1. 命中预读缓存直接返回。
  // 缓存命中不再探活（URL 信任策略）：过期死链由 PlaybackError
  // → 清缓存自动重播一次的恢复链路收口。实际解析路径对新解析结果的探活保留
  // （黑盒死代理「TCP 连上不返回数据、ExoPlayer 无错误无限缓冲」主要发生在新解析，
  // 探活继续挡在那一步）。
  if (!qualityOverride) {
    const prefetched = getCachedPrefetch(playbackCandidates, cacheQualityOrder);
    if (prefetched && !attempt?.excludedUrls.has(prefetched.entry.url) && !attempt?.excludedCandidateIds.has(prefetched.entry.candidateId ?? "")) {
      return { url: prefetched.entry.url, headers: prefetched.entry.headers, song: prefetched.song, candidateId: prefetched.entry.candidateId };
    }
    // 1.1 同一首歌的预读解析正在进行中：直接 await 同一条链的结果，而不是
    // 另起一条重复的解析链——用户在预读进行中点下一首时，等的是已经跑了
    // 一半的那次解析，省掉重复链路的启动与网关配额。结果为 null（预读链
    // 失败）时继续走下方真实解析兜底。
    if (!options?.skipPrefetchInflight) {
      const inflight = prefetchInflight.get(buildPlaybackPrefetchKey(song, quality));
      if (inflight) {
        inflight.consumers += 1;
        try {
          const reused = await waitWithSignal(inflight.task, signal);
          if (reused && !attempt?.excludedUrls.has(reused.url) && !attempt?.excludedCandidateIds.has(reused.candidateId ?? "")) return reused;
        } finally {
          inflight.consumers -= 1;
          if (!inflight.retained && inflight.consumers === 0) inflight.controller.abort();
        }
      }
    }
    // 1.2 直接命中本地音频缓存文件：优先整曲落盘的 wy/tx 等可缓存音源，
    // 离线可播、省流量，不必依赖持久化 URL 缓存中的 file:// 条目（该条目可能被清理/过期）。
    // 候选×音质两层枚举：写盘用的是实际解析成功的实体与音质（可能是变体/降档），
    // 与持久化 URL 缓存的变体与降级语义一致，避免降级播放后下次播放查不到本地文件。
    for (const candidate of playbackCandidates) {
      if (!CACHEABLE_AUDIO_SOURCES.has(candidate.source)) continue;
      for (const qualityCandidate of cacheQualityOrder) {
        throwIfAborted(signal);
        const cachedAudioPath = await getCachedAudioFile(candidate, qualityCandidate);
        throwIfAborted(signal);
        if (!cachedAudioPath || attempt?.excludedUrls.has(cachedAudioPath)) continue;
        setCachedPrefetch(buildPlaybackPrefetchKey(candidate, qualityCandidate), {
          url: cachedAudioPath,
          headers: undefined,
          fetchedAt: Date.now(),
        });
        return { url: cachedAudioPath, headers: undefined, song: candidate };
      }
    }
    // 1.5 命中持久化 URL 缓存：冷启动/重启后免重新解析网关，对齐桌面端 persistentCache。
    // 命中直接使用、不再探活（2026-09 URL 信任策略）：
    // - wy/tx CDN 签名链接的实际有效期远短于 6h TTL，旧逻辑「探活失败→作废→重解析」
    //   让重听永远走完整解析链；且每次重解析得到新 URL，ExoPlayer SimpleCache 按 URL
    //   键永远 miss——重听既慢又费流量。信任缓存后重听直接复用旧 URL，SimpleCache
    //   按 URL 持续累积，常听的歌接近离线秒开。
    // - 死链（403/404 快速失败）交给 PlaybackError 恢复链路：清缓存 → 自动重播一次 →
    //   终局才判失败（playbackFailurePolicy）。
    // - 已知取舍：黑盒死代理（TCP 连上不返回数据）不触发 PlaybackError，重播该缓存
    //   条目会停在缓冲。该场景主要来自新解析（下方实际解析路径的探活继续挡住），
    //   缓存条目多为曾播通过的链接，风险可接受。
    const persisted = await getCachedPlaybackUrl(song, cacheQualityOrder, playbackCandidates);
    throwIfAborted(signal);
    if (persisted && !attempt?.excludedUrls.has(persisted.url)) {
      // legacy 条目可能没写 music：回退主条目
      const persistedSong = persisted.music ?? song;
      // 持久化缓存可能存的是本地音频文件（#2 媒体缓存）：校验文件未被清理策略回收
      if (persisted.url.startsWith("file://")) {
        if (await isLocalFilePlayable(persisted.url)) {
          setCachedPrefetch(buildPlaybackPrefetchKey(persistedSong, persisted.quality), {
            url: persisted.url,
            headers: undefined,
            fetchedAt: Date.now(),
          });
          return { url: persisted.url, headers: undefined, song: persistedSong };
        }
        void invalidateCachedPlaybackUrl(persistedSong, persisted.quality).catch(() => undefined);
      } else {
        // 旧持久化条目可能没存 headers（修复前写入）：按实际来源补齐防盗链头，避免命中旧缓存仍 403
        const persistedHeaders = persisted.headers ?? buildStreamHeaders(persistedSong.source);
        setCachedPrefetch(buildPlaybackPrefetchKey(persistedSong, persisted.quality), {
          url: persisted.url,
          headers: persistedHeaders,
          fetchedAt: Date.now(),
        });
        return { url: persisted.url, headers: persistedHeaders, song: persistedSong };
      }
    }
  }

  // 2. 实际解析
  let url!: string;
  let headers: Record<string, string> | undefined;
  let resolvedQuality: string | undefined;
  let resolvedSong = song;
  let resolvedCandidateId: string | undefined;
  if (song.isLocal && song.url) {
    url = song.url;
  } else if (song.wyCloud === true) {
    // 云盘曲：直接走官方直连，不参与网关/自定义源竞速，也不做试听判定。
    //
    // 为什么短路竞速：云盘文件不在任何第三方源里——网关缺 gateway 元数据必然失败，
    // 自定义源脚本只会白跑一轮（最多 1600ms 交错展开 + 10s 阶段预算）。而
    // resolveWySongUrl 的 weapi 分支带 Cookie 就能拿到账号自己的文件。
    //
    // 为什么跳过试听判定：云盘文件是账号自己的完整文件，不做转码、不可能是 30s 试听；
    // 且 resolvedQuality 是请求档位而文件是原码率，解析期按档位估算没有意义。
    // 详见 @lx/core sources/types.ts 中 MusicInfo.wyCloud 的说明。
    const directQuality = (qualityCandidates[0] ?? quality) as PlaybackQuality;
    resolvedCandidateId = `cloud:${buildSongKey(song)}:${directQuality}`;
    if (attempt?.excludedCandidateIds.has(resolvedCandidateId)) throw new Error("该云盘播放候选已被播放器拒绝");
    url = await resolveWySongUrl(song, directQuality, signal);
    headers = buildStreamHeaders(song.source);
    resolvedQuality = String(directQuality);
    resolvedSong = song;
  } else {
    // 候选×音质双层循环（对齐桌面端 backend 语义）：每个候选先按「不低于选定音质」的
    // 全部档位竞速，全败才逐档下调；一个候选的完整音质链失败后才轮到下一个候选——
    // 「宁可降音质也不换版本」优先于「换版本保音质」，变体只做真兜底。
    const resolveDeadline = attempt?.deadlineAt ?? Date.now() + RESOLVE_RACE_BUDGET_MS;
    // 隐藏兜底分两段：搜索可以提前并行（纯 HTTP、无副作用），取链必须等到常规
    // 链路真的失败。分开是为了不让「1s 就解析成功」的歌白唤醒 LX 脚本；同时搜索
    // 仍提前启动，避免自定义源慢回退耗完预算后才开始搜。
    let hiddenSearch: Promise<HiddenCandidateGroup[]> | null = null;
    const ensureHiddenSearch = (): Promise<HiddenCandidateGroup[]> => {
      throwIfAborted(signal);
      if (!hiddenSearch) {
        hiddenSearch = startHiddenSearch(song, resolveDeadline, signal).catch((error) => {
          logger.debug(`[hidden] 搜索失败: ${error instanceof Error ? error.message : String(error)}`);
          return [];
        });
      }
      return hiddenSearch;
    };
    let hiddenResolve: Promise<HiddenFallbackResult | null> | null = null;
    const ensureHiddenResolve = (): Promise<HiddenFallbackResult | null> => {
      throwIfAborted(signal);
      if (!hiddenResolve) {
        hiddenResolve = ensureHiddenSearch()
          .then((groups) => resolveHiddenFromGroups(groups, song, qualityCandidates, resolveDeadline, signal, attempt))
          .catch((error) => {
            logger.debug(`[hidden] 兜底失败: ${error instanceof Error ? error.message : String(error)}`);
            return null;
          });
      }
      return hiddenResolve;
    };
    // 预取（skipPrefetchInflight）不提前启动：预取下一首时同时拉起隐藏搜索，
    // 即使常规链路成功也白跑；预取只在真正失败时再启动。
    if (song.source === "tx" && !song.gateway?.source && options?.skipPrefetchInflight !== true) {
      void ensureHiddenSearch();
    }
    let lastTierError: unknown = null;
    let raced: RacedQualityResult | null = null;
    // 会员直连（preferOfficial）是否已经作为主源完整试过官方链（候选循环内赋值）
    let officialFirstUsed = false;
    candidateLoop: for (const candidate of playbackCandidates) {
      throwIfAborted(signal);
      // 自定义源按完整降级链只竞速一次,轮次间复用同一 promise(对齐桌面端
      // playbackResolver)。旧实现每轮次重新唤醒一遍全部音源,tx 场景第一轮
      // (无损)烧完预算后第二轮(320k)才从零开始,可用结果被轮次序列推过总 deadline。
      const officialFirst = candidate.source === "wy" && isVipOfficialFirst();
      // 只标记「主条目自己」：兜底重打的是主条目的官方链，变体试过与否不影响判断
      if (officialFirst && candidate.source === song.source && candidate.id === song.id) {
        officialFirstUsed = true;
      }
      let customAttemptPromise: Promise<RacedQualityResult> | null = null;
      const getCustomAttempt = () => {
        throwIfAborted(signal);
        if (!customAttemptPromise) {
          customAttemptPromise = resolveUrlWithCustomSource(candidate, qualityCandidates, resolveDeadline, signal, attempt).then(
            (result) => result,
            (error: unknown) => {
              const message = error instanceof Error ? error.message : String(error);
              throw new Error(`自定义音源解析失败：${message}`);
            },
          );
        }
        return customAttemptPromise;
      };
      for (const tier of qualityTiers) {
        throwIfAborted(signal);
        if (Date.now() >= resolveDeadline) {
          lastTierError = lastTierError ?? new Error(`解析播放地址超时，请重试`);
          void ensureHiddenResolve();
          break candidateLoop;
        }
        try {
          const racedResult = await raceQualityTier(
            candidate,
            tier,
            getCustomAttempt,
            normalizePlaybackQuality(quality),
            resolveDeadline,
            officialFirst,
            signal,
            attempt,
          );
          // 候选在进入竞速前已经完成探活与试听判定，提交时复用该结果。
          raced = racedResult;
          url = racedResult.url;
          headers = buildStreamHeaders(candidate.source);
          resolvedQuality = racedResult.quality;
          resolvedCandidateId = racedResult.candidateId;
          resolvedSong = candidate;
          break candidateLoop;
        } catch (error) {
          throwIfAborted(signal);
          lastTierError = error;
          void ensureHiddenResolve();
        }
      }
    }
    if (!raced) {
      // 竞速全败后的最后保险：wy 官方直连（对齐桌面端 2026-08 兜底语义；
      // tx 无官方直连可用，其兜底是网关同名搜索，已在音乐 API 层处理）。
      // 会员直连开启时官方链刚在主源位完整试过：再兜底一次只会原样重打
      // 同样的 weapi+eapi 请求（每档 2 个），只拉长报错时延——直接跳过。
      if (song.source === "wy" && !officialFirstUsed) {
        try {
          const directQuality = (qualityCandidates[0] ?? quality) as PlaybackQuality;
          const candidateId = `official:${buildSongKey(song)}:${directQuality}`;
          if (attempt?.excludedCandidateIds.has(candidateId)) throw new Error("官方播放来源已被播放器拒绝");
          const directUrl = await resolveWySongUrl(song, directQuality, signal);
          const evidence = await verifyPlaybackCandidate(directUrl, song, String(directQuality), resolveDeadline, signal, attempt);
          url = directUrl;
          headers = buildStreamHeaders(song.source);
          resolvedQuality = String(directQuality);
          resolvedCandidateId = candidateId;
          raced = { url: directUrl, quality: String(directQuality), candidateId, ...evidence };
        } catch (directError) {
          throwIfAborted(signal);
          const directMessage = directError instanceof Error ? directError.message : String(directError);
          const previous = lastTierError instanceof Error ? lastTierError.message : String(lastTierError ?? "");
          lastTierError = new Error(`${previous}；wy 官方直连也失败：${directMessage}`);
        }
      }
      if (!raced) {
        // 隐藏兜底：酷我/酷狗同名搜索 + 已装 LX 脚本取链。
        // 与桌面端同语义：明确拒绝或试听片段才放弃；超时/抖动下不了结论时仍采用地址。
        const hidden = await ensureHiddenResolve();
        if (hidden && !attempt?.excludedUrls.has(hidden.url)) {
          if (hidden.assessment.status !== "rejected") {
            logger.debug(`[hidden] 兜底成功 ${song.name} ${hidden.resolverName} (${hidden.quality})`);
            url = hidden.url;
            // 用 {} 而不是 undefined：持久化缓存读回时 `headers ?? buildStreamHeaders(原曲来源)`
            // 会把酷我/酷狗 CDN 误套上 wy/tx 的 Referer。空对象表示「明确不带防盗链头」。
            headers = {};
            resolvedQuality = hidden.quality;
            resolvedSong = song;
            resolvedCandidateId = hidden.candidateId;
            raced = hidden;
          } else {
            const previous = lastTierError instanceof Error ? lastTierError.message : String(lastTierError ?? "");
            lastTierError = new Error(
              `${previous}；隐藏音源兜底不可用（${hidden.assessment.reason}）`,
            );
          }
        }
      }
      if (!raced) {
        throw lastTierError instanceof Error
          ? lastTierError
          : new Error("无法获取播放地址");
      }
    }
  }
  if (!url) {
    throw new Error("无法获取播放地址");
  }
  if (attempt?.excludedUrls.has(url)) throw new Error("该播放地址已被播放器拒绝");

  const cacheQuality = resolvedQuality ?? qualityOverride ?? quality;
  throwIfAborted(signal);

  // 3. 写入预读缓存（以实际解析成功的实体为键，候选链查询自会命中）
  setCachedPrefetch(buildPlaybackPrefetchKey(resolvedSong, cacheQuality), { url, headers, fetchedAt: Date.now(), candidateId: resolvedCandidateId });

  // 3.5 写入持久化 URL 缓存（本地文件不缓存）
  if (!resolvedSong.isLocal && resolvedSong.source !== "local") {
    void saveCachedPlaybackUrl(resolvedSong, { url, quality: cacheQuality, headers }).catch(() => {});

    // 3.6 后台缓存音频文件到本地（仅 wy/tx，对齐桌面端 CACHEABLE_AUDIO_SOURCES），
    // 下载完成后把本地 file:// 写回持久化缓存与预读缓存，下次播放离线即开。
    if (CACHEABLE_AUDIO_SOURCES.has(resolvedSong.source) && /^https?:\/\//i.test(url)) {
      void cacheAudioFile(url, resolvedSong, cacheQuality, headers)
        .then((localPath) => {
          if (!localPath) return;
          setCachedPrefetch(buildPlaybackPrefetchKey(resolvedSong, cacheQuality), {
            url: localPath,
            headers: undefined,
            fetchedAt: Date.now(),
          });
          void saveCachedPlaybackUrl(resolvedSong, { url: localPath, quality: cacheQuality }).catch(() => undefined);
        })
        .catch(() => undefined);
    }
  }

  return { url, headers, song: resolvedSong, candidateId: resolvedCandidateId };
}

/**
 * 邻近歌曲预读窗口：只预读下一首。
 * 此前对齐桌面端为「上一首 + 下两首」[-1,1,2]，实测成本偏高：
 * 上一首多为听过的歌（持久化 URL 缓存即可命中）、下下首在快跳/随机场景最易作废，
 * 都在白耗网关配额（gdstudio 限流）；顺序听歌的丝滑由「下一首」保住，
 * 曲末 10s 兜底与「下一首播放」插入预热不变。
 */
const PREFETCH_OFFSETS = [1] as const;

function isQueueWrappingMode(playMode: PlayMode): boolean {
  return playMode === "list" || playMode === "shuffle";
}

/**
 * 计算当前曲周围需预读的候选索引（排除当前曲、按播放模式处理越界环绕）。
 * single 单曲循环无邻近预读。
 */
export function getNearbyQueueIndexes(
  queueLength: number,
  currentIndex: number,
  playMode: PlayMode,
): number[] {
  if (queueLength <= 0 || currentIndex < 0 || currentIndex >= queueLength) return [];
  if (playMode === "single") return [];
  const wrap = isQueueWrappingMode(playMode);
  const seen = new Set<number>([currentIndex]);
  const result: number[] = [];
  for (const offset of PREFETCH_OFFSETS) {
    const rawIndex = currentIndex + offset;
    let index: number | null = null;
    if (rawIndex >= 0 && rawIndex < queueLength) {
      index = rawIndex;
    } else if (wrap) {
      index = ((rawIndex % queueLength) + queueLength) % queueLength;
    }
    if (index == null || seen.has(index)) continue;
    seen.add(index);
    result.push(index);
  }
  return result;
}

// ── 随机模式预抽 ──
// 预读（切歌后邻近预读 + 曲末预读窗口）时提前抽定随机模式的下一首；
// playNext 真正切歌时消费同一结果（fixedNextIndex），保证预读预解析的就是接下来
// 要播的歌。此前预读的是顺序下一首，随机抽取几乎必 miss → 切歌必然现场走
// 整条解析链（内置网关/自定义音源竞速 + 探活），表现为「一切歌就在缓冲」。
// 校验失败（切歌/改队列/换模式后失效）时重新抽取，最坏退化为原先的现场解析。
let preDrawnShuffle: { fromKey: string; songKey: string; index: number } | null = null;


/** 消费（命中即清除）有效的随机预抽：返回预抽索引，无效返回 null。 */
function consumePreDrawnShuffleIndex(): number | null {
  if (!preDrawnShuffle) return null;
  const { playMode, queue, currentSong } = usePlayerStore.getState();
  const valid =
    playMode === "shuffle" &&
    !!currentSong &&
    preDrawnShuffle.fromKey === buildSongKey(currentSong) &&
    preDrawnShuffle.index >= 0 &&
    preDrawnShuffle.index < queue.length &&
    queue[preDrawnShuffle.index] != null &&
    buildSongKey(queue[preDrawnShuffle.index]) === preDrawnShuffle.songKey;
  const index = valid ? preDrawnShuffle.index : null;
  preDrawnShuffle = null;
  return index;
}

/** 取（无则抽取并缓存）随机模式预抽的下一首，供预读链路使用。 */
function getOrDrawPreDrawnShuffleSong(): MusicInfo | undefined {
  const { playMode, queue, currentIndex, currentSong, playedIndices } = usePlayerStore.getState();
  if (playMode !== "shuffle" || queue.length <= 1) return undefined;

  if (!preDrawnShuffle) {
    if (!currentSong) return undefined;
    // 只抽号不记账：shuffleHistory/playedIndices 仍由 playNext 消费时统一写回
    const drawn = getNextQueueNavigationState({
      queueLength: queue.length,
      currentIndex,
      playMode,
      shuffleHistory: [],
      playedIndices,
    });
    if (drawn.nextIndex == null) return undefined;
    const song = queue[drawn.nextIndex];
    if (!song) return undefined;
    preDrawnShuffle = {
      fromKey: buildSongKey(currentSong),
      songKey: buildSongKey(song),
      index: drawn.nextIndex,
    };
  }

  const valid =
    preDrawnShuffle.fromKey === (currentSong ? buildSongKey(currentSong) : "") &&
    preDrawnShuffle.index >= 0 &&
    preDrawnShuffle.index < queue.length &&
    queue[preDrawnShuffle.index] != null &&
    buildSongKey(queue[preDrawnShuffle.index]) === preDrawnShuffle.songKey;
  if (!valid) {
    preDrawnShuffle = null;
    return undefined;
  }
  return queue[preDrawnShuffle.index];
}

/** 取当前曲邻近需预读的歌曲列表。
 *  queue 上下文：队列下一首；
 *  personalFm：当前批次下一首 + 缓冲头部 2 首——FM 切歌同样需要预取 URL，
 *  否则每次「下一首」都实时走网关解析，正是 FM 切歌慢的根因。
 *  shuffle：预抽定的下一首（见 drawPreDrawnShuffleSong）——随机抽取若不预抽定，
 *  预读预解析的顺序下一首几乎必 miss，切歌只能现场走整条解析链（一切歌就缓冲的主因）。
 */
/**
 * 抢占在途解析后接手 loading：被抢占的请求在自己的 finally 里因「非当前请求」提前 return，
 * 它点亮的 loading 没人复位。这里是唯一的接手点——抢占方（手动上一首 / 下一首）已经
 * 持有 store，不需要让解析模块反过来依赖 store。
 */
function releaseSupersededLoading(): void {
  if (usePlayerStore.getState().loading) usePlayerStore.setState({ loading: false });
}

function getNearbySongs(): MusicInfo[] {
  const { playbackContext, queue, currentIndex, playMode } = usePlayerStore.getState();
  if (playbackContext.type === "personalFm") {
    const seen = new Set<string>();
    const result: MusicInfo[] = [];
    const push = (song: MusicInfo | undefined) => {
      if (!song) return;
      const key = buildSongKey(song);
      if (seen.has(key)) return;
      seen.add(key);
      result.push(song);
    };
    push(queue[currentIndex + 1]);
    push(playbackContext.buffer[0]);
    push(playbackContext.buffer[1]);
    return result;
  }
  if (playMode === "shuffle") {
    const drawn = getOrDrawPreDrawnShuffleSong();
    return drawn ? [drawn] : [];
  }
  return getNearbyQueueIndexes(queue.length, currentIndex, playMode)
    .map((index) => queue[index])
    .filter((song): song is MusicInfo => !!song);
}

/**
 * 预取单曲的歌词（缓存未命中时拉取并写入缓存），供切歌时秒开。
 * 已有缓存则直接跳过，不产生网络请求。
 */
function prefetchLyrics(song: MusicInfo): void {
  getCachedLyrics(song)
    .then((cached) => {
      if (cached && cached.length > 0) return;
      return getLyrics(song).then((lyrics) => {
        if (lyrics.length > 0) return cacheLyrics(song, lyrics);
      });
    })
    .catch(() => undefined);
}

/**
 * 预取单曲封面到本地缓存，供 CachedImage 直接命中。
 */
function prefetchCover(song: MusicInfo): void {
  const cover = song.picUrl || song.img;
  if (!cover) return;
  cacheCover(cover).catch(() => undefined);
}

/**
 * 异步预读邻近歌曲（下一首）：
 * 解析并缓存播放 URL、预取歌词与封面，使切歌时 URL/歌词/封面秒开。
 * 只做缓存预取，不写入 TrackPlayer 原生队列（原生始终保持单曲，切歌由 JS 调度）。
 *
 * 批内共享存活窗口：prefetchSong 入口会释放「不再被保留」的在途预读，
 * 不带批键时前一首刚启动的解析就会被本首的入口误 abort，整批只剩最后一首存活。
 */
function prefetchNearbySongs(): void {
  const nearby = getNearbySongs();
  const batchKeys = new Set<string>();
  for (const song of nearby) {
    if (!isLocalMediaSong(song)) {
      batchKeys.add(buildPlaybackPrefetchKey(
        song,
        resolveEffectivePlaybackQuality(song.quality, usePlaybackSettingsStore.getState().defaultQuality),
      ));
    }
  }
  for (const song of nearby) {
    prefetchSong(song, batchKeys);
  }
}

/**
 * 在途预读任务（按预读 key = 音源:id:音质 去重）。
 * 曲末预读由 0.25s 一次的进度事件驱动，没有这道锁会对同一首歌重复发起整条解析链。
 * 值为解析结果 Promise（失败记为 null、从不 reject）：真实切歌的 resolveSongUrl
 * 发现同一首歌正在预读时直接 await 此任务复用结果，不再起重复链。
 */
interface PrefetchTask {
  task: Promise<ResolvedSongPlayback | null>;
  controller: AbortController;
  consumers: number;
  retained: boolean;
}
const prefetchInflight = new Map<string, PrefetchTask>();

function releaseUnusedPrefetch(keepKeys: ReadonlySet<string>): void {
  for (const [key, entry] of prefetchInflight) {
    if (keepKeys.has(key)) continue;
    entry.retained = false;
    if (entry.consumers === 0) entry.controller.abort();
  }
}

/**
 * 预取单首歌曲的播放 URL/歌词/封面（幂等：各自内部跳过已命中项）。
 * 供「下一首播放/稍后播放」插入时立即预热，播到它时命中缓存秒开。
 * batchKeys 是同批预读共享的存活集合：批内互相豁免，只有批外的在途任务会被释放。
 */
export function prefetchSong(song: MusicInfo, batchKeys?: ReadonlySet<string>): void {
  // 本地补全只针对正在播放的歌曲，不预先上传邻近歌曲信息或解析本地 ID。
  if (isLocalMediaSong(song)) return;
  // 歌词/封面无论 URL 是否已缓存都尝试预取（各自内部会跳过已命中项）
  prefetchLyrics(song);
  prefetchCover(song);
  // 已有当前有效音质的新鲜 URL 缓存则跳过 URL 解析
  const quality = resolveEffectivePlaybackQuality(
    song.quality,
    usePlaybackSettingsStore.getState().defaultQuality,
  );
  // 同一「歌 + 音质」的解析已在途则复用，不再发起第二条解析链
  const inflightKey = buildPlaybackPrefetchKey(song, quality);
  releaseUnusedPrefetch(batchKeys ?? new Set([inflightKey]));
  if (getCachedPrefetch(buildPlaybackCandidates(song), quality)) return;
  if (prefetchInflight.has(inflightKey)) return;
  // 只解析并缓存播放 URL（成功后写入预读缓存，playNext/playPrevious 秒开），
  // 不写入 TrackPlayer 原生队列——原生始终保持单曲，切歌由 JS 调度。
  // skipPrefetchInflight：本条解析自身不得再复用在途任务（否则会等待自己死锁）。
  // 失败记为 null 并静默：预读失败不影响真实播放时的解析兜底。
  const controller = new AbortController();
  const task = runPlaybackResolution(signal => resolveSongUrl(song, undefined, { skipPrefetchInflight: true, signal }), undefined, controller.signal).then(
    (result) => result,
    () => null,
  );
  const entry: PrefetchTask = { task, controller, consumers: 0, retained: true };
  entry.task = task.finally(() => {
    if (prefetchInflight.get(inflightKey) === entry) prefetchInflight.delete(inflightKey);
  });
  prefetchInflight.set(inflightKey, entry);
}

/**
 * 取「即将播放的下一首」用于曲末提前预解析。只读 store，不写任何状态
 * （随机历史 / playedIndices 仍由 playNext 在真正切歌时更新）。
 *
 * 优先级与 playNext 一致：FM 当前批次下一首/缓冲头部 → 队列下一首。
 * single 单曲循环与「顺序播放已到队尾」返回 undefined，不产生任何预读副作用。
 */
function getNextSongForPrefetch(): MusicInfo | undefined {
  const { playbackContext, queue, currentIndex, playMode, shuffleHistory, playedIndices } =
    usePlayerStore.getState();
  if (playbackContext.type === "personalFm") {
    return queue[currentIndex + 1] ?? playbackContext.buffer[0];
  }
  if (playMode === "single") return undefined;
  // 随机模式：预抽定下一首（drawPreDrawnShuffleSong），playNext 消费同一首——
  // 预读与真实切歌指向同一目标后，随机模式切歌才能命中预读缓存秒开。
  if (playMode === "shuffle") {
    return getOrDrawPreDrawnShuffleSong();
  }
  const nextIndex = getNextQueueNavigationState({
    queueLength: queue.length,
    currentIndex,
    playMode,
    shuffleHistory,
    playedIndices,
  }).nextIndex;
  if (nextIndex == null || nextIndex === currentIndex) return undefined;
  return queue[nextIndex];
}

/** 曲末提前预解析窗口（秒）：剩余进入该窗口即预读下一首，留足整条解析链的时间。 */
const UPCOMING_PREFETCH_LEAD_SECONDS = 10;

/** 上一次触发曲末预读的「当前曲 → 下一首」组合，避免进度事件重复触发。 */
let lastUpcomingPrefetchKey: string | null = null;

/**
 * 曲末提前预解析入口（供进度事件调用）：剩余时间进入窗口时预读下一首。
 *
 * 三重去重：窗口外直接返回、同一「当前曲 → 下一首」组合只触发一次、
 * prefetchSong 内部按预读 key 命中缓存/在途即跳过。
 * 无下一首（顺序播放队尾、空队列）与 single 单曲循环不做任何事。
 */
export function prefetchUpcomingSongNearEnd(position: number, duration: number): void {
  if (!Number.isFinite(position) || !Number.isFinite(duration) || duration <= 0) return;
  const remaining = duration - position;
  if (remaining <= 0 || remaining > UPCOMING_PREFETCH_LEAD_SECONDS) return;
  const nextSong = getNextSongForPrefetch();
  if (!nextSong) return;
  const currentSong = usePlayerStore.getState().currentSong;
  const key = `${currentSong ? buildSongKey(currentSong) : "-"}->${buildSongKey(nextSong)}`;
  if (key === lastUpcomingPrefetchKey) return;
  lastUpcomingPrefetchKey = key;
  prefetchSong(nextSong);
}

/**
 * next/prev 的切歌串行化：会话本身由 switchStepSession 持有（见该模块说明）。
 *
 * 注意 playFromQueue / playQueue 不参与这套合并：队列内直选必须立刻生效，
 * 若也走合并，用户点的第 N 首会被降级成「当前曲的下一首」，播出来根本不是他点的那首。
 */

/** 当前切换完成后消费连点补跳（只补一次，防止循环）。 */
async function completeQueuedSwitchStep(session: SwitchStepSession): Promise<void> {
  if (session !== getSwitchStepSession()) return;
  const superseded = session.intent !== null && !isCurrentPlaybackRequest(session.intent);
  const finished = finishSwitchStep(session.state);
  session.state = finished.nextState;
  session.intent = null;
  // 切歌期间用户已经点了别的歌/别的列表：本次补跳会把他的选择覆盖成「下一首」。
  if (superseded || !finished.shouldStep) return;
  void (finished.direction === "prev" ? playPrevious() : playNext()).catch(error => logger.warn("补跳播放失败", error));
}

/**
 * 网易云曲目解析失败时的跨源接管：去 QQ 音乐找同名曲，取第一个能解析出地址的顶上。
 *
 * 静默降级（用户确认的交互）：找到就直接播，不弹窗打断。
 * 但绝不静默地“播错版本”：候选经 isSameSong（歌名规整相等 + 歌手重合 + 时长差 ≤ 5s）
 * 严格校验，且全失败时抛出带结论的错误，让用户知道是没脚本而不是没版权以外的莫名其妙原因。
 *
 * 接管成功后会把 currentSong 换成 QQ 音乐曲目（而非沿用网易云元数据）：
 * 否则会出现历史上那个被移除的实现同样的问题——用户看到网易云的歌名，
 * 实际听的是另一平台的音频，歌词与音质都对不上。
 *
 * @throws 无可用替代时抛出错误，文案已合并原始失败原因与跨源结论
 */
async function resolveCrossSourceSubstitute(
  song: MusicInfo,
  intent: number,
  primaryMessage: string,
  signal?: AbortSignal,
  attempt?: PlaybackAttemptContext,
): Promise<ResolvedSongPlayback> {
  // 仅接手网易云源：反向降级与「用户明确选了 QQ 曲目」的预期冲突，且网易云侧已有官方兜底。
  //
  // 云盘曲（wyCloud）明确排除：那是账号私有的上传文件，QQ 侧的同名曲是另一份录音，
  // 替过去等于播错歌；未匹配到在线曲目的上传（实测占 75%）靠歌名/歌手匹配尤其不可靠。
  // 云盘解析失败就如实失败，让用户看到「登录过期 / 文件不可用」而不是悄悄换一首歌。
  if (song.source !== "wy" || song.wyCloud === true) throw new Error(primaryMessage);

  const candidates = await findTxVariants(song, signal);
  throwIfAborted(signal);
  // 搜索期间用户可能已改点其它歌曲，结果作废
  if (!isCurrentPlaybackRequest(intent)) throw new Error(primaryMessage);

  for (const candidate of candidates) {
    throwIfAborted(signal);
    if (!isCurrentPlaybackRequest(intent)) throw new Error(primaryMessage);
    let resolved: ResolvedSongPlayback;
    try {
      resolved = await resolveSongUrl(candidate, undefined, { signal, attempt });
    } catch (error) {
      throwIfAborted(signal);
      // 该候选解析不出来（多数是没导入可用的 QQ 音源脚本）：继续试下一条，
      // 全部失败才判终局，避免只因排序第一的候选恰是付费曲就放弃整首歌。
      // 失败原因逐个留档：线上要能区分「网络抖动」与「没有可用脚本」。
      logger.warn("跨源替代候选解析失败", {
        song: buildSongKey(candidate),
        reason: error instanceof Error ? error.message : String(error),
      });
      continue;
    }
    if (!isCurrentPlaybackRequest(intent)) throw new Error(primaryMessage);
    return resolved;
  }
  throw new Error(`${primaryMessage}（${describeCrossSourceFailure(candidates)}）`);
}

function rejectPlaybackResult(attempt: ActivePlaybackAttempt, resolved: ResolvedSongPlayback): void {
  attempt.context.excludedUrls.add(resolved.url);
  if (resolved.candidateId) attempt.context.excludedCandidateIds.add(resolved.candidateId);
}

/** 已持续解码的歌曲可在之后的网络故障开启新的恢复窗口。 */
export function notePlaybackCandidateHealthy(songKey: string, position: number): void {
  const attempt = activePlaybackAttempt;
  if (!attempt?.committed || !attempt.resolved || !isCurrentPlaybackRequest(attempt.requestId)
    || buildSongKey(attempt.resolved.song) !== songKey || !Number.isFinite(position)) return;
  const seekRevision = getPlaybackSeekRevision();
  const advance = attempt.previousPosition === null ? 0 : position - attempt.previousPosition;
  if (attempt.seekRevision !== seekRevision || advance < 0 || advance > MAX_CONTINUOUS_PROGRESS_STEP_SECONDS) {
    attempt.healthyProgress = 0;
    attempt.healthy = false;
  } else {
    attempt.healthyProgress += advance;
    if (attempt.healthyProgress >= HEALTHY_CANDIDATE_PROGRESS_SECONDS) attempt.healthy = true;
  }
  attempt.previousPosition = position;
  attempt.seekRevision = seekRevision;
}

/** 原生拒收后继续同首歌的候选；新播放意图和自动跳歌不会复用这份状态。 */
export async function recoverCurrentSongPlayback(requestId: number, options?: { rejectPreview?: boolean; hasPlaybackIntent?: () => Promise<boolean> }): Promise<void> {
  if (!isCurrentPlaybackRequest(requestId)) return;
  const state = usePlayerStore.getState();
  const song = state.currentSong;
  if (!song) throw new Error("没有可恢复的歌曲");
  const previous = activePlaybackAttempt?.requestId === requestId ? activePlaybackAttempt : null;
  const previousHealthy = previous?.healthy && previous.seekRevision === getPlaybackSeekRevision();
  const context = previous && !previousHealthy ? previous.context : {
    deadlineAt: Date.now() + PLAYBACK_RESOLUTION_BUDGET_MS,
    excludedUrls: new Set<string>(),
    excludedCandidateIds: new Set<string>(),
  };
  const failed = previous?.resolved ?? (state.currentUrl ? { url: state.currentUrl, song } : undefined);
  if (!failed) throw new Error("当前歌曲没有可排除的失败播放地址");
  context.excludedUrls.add(failed.url);
  if (failed.candidateId) context.excludedCandidateIds.add(failed.candidateId);
  if (Date.now() >= context.deadlineAt) throw new Error("同歌曲换源预算耗尽");
  const nextRequestId = beginPlaybackRequest();
  const silencing = options?.rejectPreview ? state.silenceCurrentTrack() : undefined;
  if (options?.rejectPreview) {
    usePlayerStore.setState({ loading: true, isPlaying: false, error: null });
  }
  const canContinue = await runPlaybackResolution(async signal => {
    await waitWithSignal(Promise.all([
      silencing,
      invalidateResolvedPlayback(failed.song, { includeDiskAudio: options?.rejectPreview || isLocalFilePlaybackUrl(failed.url) }),
    ]), signal);
    return options?.hasPlaybackIntent ? waitWithSignal(options.hasPlaybackIntent(), signal) : true;
  }, nextRequestId, undefined, context.deadlineAt);
  if (!canContinue || !isCurrentPlaybackRequest(nextRequestId)) return;
  await playSongCore(previous?.song ?? song, state.position, nextRequestId, context);
}

async function playSongCore(song: MusicInfo, startPosition?: number, requestId?: number, recoveryContext?: PlaybackAttemptContext): Promise<void> {
  if (requestId !== undefined && !isCurrentPlaybackRequest(requestId)) return;
  const { play, setLoading, setError } = usePlayerStore.getState();
  const intent = requestId ?? beginPlaybackRequest();
  const context = recoveryContext ?? {
    deadlineAt: Date.now() + PLAYBACK_RESOLUTION_BUDGET_MS,
    excludedUrls: new Set<string>(),
    excludedCandidateIds: new Set<string>(),
  };
  const playbackAttempt: ActivePlaybackAttempt = {
    requestId: intent, song, context, committed: false,
    previousPosition: null, healthyProgress: 0, seekRevision: getPlaybackSeekRevision(),
  };
  activePlaybackAttempt = playbackAttempt;
  // 真实播放认领自己的 key：批窗口失效，释放其它在途预读（保住本曲命中的那条）。
  releaseUnusedPrefetch(new Set([buildPlaybackPrefetchKey(song, resolveEffectivePlaybackQuality(
    song.quality, usePlaybackSettingsStore.getState().defaultQuality,
  ))]));
  // 实际发声的曲目：网易云无版权时会换成 QQ 音乐的同名曲
  let effectiveSong = song;
  try {
    // 先切 UI：封面/歌名立刻跟上手指，URL 解析在后台跑，避免「点了还播上一首」。
    usePlayerStore.setState({
      currentSong: song,
      currentUrl: null,
      localMedia: null,
      loading: true,
      error: null,
      position: startPosition && startPosition > 0 ? startPosition : 0,
      duration: song.interval || 0,
      lyrics: [],
    });
    logger.info("开始解析播放", { requestId: intent, song: buildSongKey(song) });
    // 点了就立刻有反馈：解析 + 装车这几百毫秒里先把上一首的声音压掉，
    // 否则「耳朵里还在放上一首」会让人以为没点上而重复点击（随后多跳一首）。
    // 只压原生音量、保留管线和前台服务；UI 播放态等待新曲提交。
    // 新曲起播时 store.play 会把音量恢复成目标值。
    await usePlayerStore.getState().silenceCurrentTrack();
    if (!isCurrentPlaybackRequest(intent)) return;
    usePlayerStore.setState({ isPlaying: false });
    let resolved: ResolvedSongPlayback;
    while (true) {
      if (Date.now() >= context.deadlineAt) throw new Error("同歌曲换源预算耗尽");
      resolved = await runPlaybackResolution(async signal => {
        try {
          return await resolveSongUrl(song, undefined, { signal, attempt: context });
        } catch (primaryError) {
          if (!isCurrentPlaybackRequest(intent)) throw primaryError;
          const message = primaryError instanceof Error ? primaryError.message : String(primaryError);
          throwIfAborted(signal);
          return resolveCrossSourceSubstitute(song, intent, message, signal, context);
        }
      }, intent, undefined, context.deadlineAt);
      if (!isCurrentPlaybackRequest(intent)) return;
      playbackAttempt.resolved = resolved;
      try {
        await play(resolved.song, resolved.url, resolved.headers, startPosition, intent);
        playbackAttempt.committed = true;
        break;
      } catch (error) {
        if (!isCurrentPlaybackRequest(intent)) return;
        rejectPlaybackResult(playbackAttempt, resolved);
        await runPlaybackResolution(signal => waitWithSignal(
          invalidateResolvedPlayback(resolved.song, { includeDiskAudio: isLocalFilePlaybackUrl(resolved.url) }), signal,
        ), intent, undefined, context.deadlineAt);
        if (!isCurrentPlaybackRequest(intent)) return;
        logger.warn("播放器拒收候选，继续同歌曲换源", error);
      }
    }
    effectiveSong = resolved.song;
    if (!isCurrentPlaybackRequest(intent)) return;
    // 接管成功：把 UI 也切到实际发声的 QQ 音乐版本，避免歌名/歌词与实际音频错位。
    // 队列仍保留原来的网易云条目（不原地改写队列），切上/下一首仍按原位置推进。
    if (effectiveSong !== song) {
      usePlayerStore.setState({
        currentSong: effectiveSong,
        duration: effectiveSong.interval || 0,
        lyrics: [],
      });
      // 透明化换源：用户听到的是 QQ 音乐版本，必须被告知（wy→tx 是唯一的自动接管方向）
      if (effectiveSong.source !== song.source && effectiveSong.source === "tx") {
        usePlayerStore.getState().notifyPlaybackNotice("已切换 QQ 音乐源");
      }
    }
    // 3. 播放统计由底层成功提交入口建立，歌词只更新仍在播的曲目。
    if (usePlayerStore.getState().currentSong === effectiveSong) {
      // 歌词同样以「本曲仍是在播曲」为前提加载，避免过期请求把别首歌的歌词
      // 写进 store 造成音词错位；intent 序号贯穿 loadLyrics 的每个 await 之后
      loadLyrics(effectiveSong, intent);
    }
    // 4. 异步缓存封面
    if (effectiveSong.picUrl || effectiveSong.img) {
      cacheCover(effectiveSong.picUrl || effectiveSong.img!).catch(() => undefined);
    }
    // 5. 异步预读邻近歌曲（下一首）：延迟 800ms 触发，将首帧 CPU 与带宽完全让给当前曲起播
    setTimeout(() => {
      // 必须比 effectiveSong：跨源接管后 currentSong 已换成 QQ 音乐版本，
      // 再比原 song 会永远不成立、预读彻底失效
      if (usePlayerStore.getState().currentSong === effectiveSong) {
        prefetchNearbySongs();
      }
    }, 800);
  } catch (error) {
    if (!isCurrentPlaybackRequest(intent)) return;
    const message = error instanceof Error ? error.message : "播放失败";
    resetListeningSession();
    usePlayerStore.setState({ currentUrl: null, isPlaying: false });
    setError(message);
    throw error;
  } finally {
    // 请求被更新的播放意图取代时，loading 归新请求所有，不提前清掉它的加载态
    if (isCurrentPlaybackRequest(intent)) {
      setLoading(false);
    }
  }
}

/**
 * 播放队列中的歌曲
 */
export async function playSong(song: MusicInfo): Promise<void> {
  usePlayerStore.getState().setQueuePlaybackContext();
  await playSongCore(song);
}

/**
 * 播放队列中的歌曲
 *
 * 队列内直选不参与 next/prev 那套「切换中合并」：用户点了第 N 首就必须播第 N 首，
 * 若也走合并，请求会被降级成「当前曲的下一首」，播出来根本不是他点的那首。
 * 每次调用都立刻改 UI / 队列指针，并让上一次尚未落地的播放请求作废
 * （intent 令牌贯穿 playSongCore 的每个 await）。
 */
export async function playFromQueue(
  index: number,
  startPosition?: number,
  requestId?: number,
): Promise<void> {
  // 过期意图直接丢弃（playNext/playPrevious 刚发出的意图不会被误杀）。
  if (requestId !== undefined && !isCurrentPlaybackRequest(requestId)) return;
  // 校验先于任何状态变更：越界点击不能留下「切换在途」的假象。
  const { playbackContext, queue } = usePlayerStore.getState();
  if (index < 0 || index >= queue.length) return;
  const intent = requestId ?? beginPlaybackRequest();
  const song = queue[index];
  if (playbackContext.type === "personalFm") {
    usePlayerStore.getState().setPersonalFmBatchIndex(index);
  } else {
    usePlayerStore.setState({ currentIndex: index });
  }
  await playSongCore(song, startPosition, intent);
}

/**
 * 继续播放（界面播放键、媒体按键共用）。
 *
 * 原生侧还留着当前曲时由 store 直接续播；没有可续播的轨道（快照恢复后尚未 setup、
 * 装载被暂停取消）时按 store 交还的目标重新取链装载。意图在 resumeTransport 的
 * 同步段就已认领，调用方可以在本函数返回 Promise 的同一拍读到新的请求代次。
 */
export async function resumePlayback(): Promise<void> {
  const previous = activePlaybackAttempt;
  const pending = usePlayerStore.getState().resumeTransport();
  const requestId = getCurrentPlaybackRequestId();
  const state = usePlayerStore.getState();
  if (previous?.committed && previous.resolved && state.currentSong
    && previous.resolved.url === state.currentUrl
    && buildSongKey(previous.resolved.song) === buildSongKey(state.currentSong)) {
    // 普通续播没有重新取链；新意图仍接管当前候选与已有失败记录。
    activePlaybackAttempt = { ...previous, requestId, previousPosition: null, healthyProgress: 0 };
  }
  const reload = await pending;
  if (!isCurrentPlaybackRequest(requestId)) return;
  if (!reload || !isCurrentPlaybackRequest(reload.requestId)) return;
  if (reload.queueIndex !== null) {
    await playFromQueue(reload.queueIndex, reload.startPosition, reload.requestId);
    return;
  }
  await playSong(reload.song);
}

/**
 * 「下一首播放」：插到当前曲之后，并立即预取它的播放 URL/歌词/封面，
 * 播到它时命中缓存秒开（避免插播时实时解析）。
 * 空队列 / 无当前曲时插入后立即开播，避免只改队列不出声（与桌面端一致）。
 */
export function queueSongToPlayNext(song: MusicInfo): void {
  const shouldStartNow = usePlayerStore.getState().playNextInQueue(song);
  if (shouldStartNow) void playFromQueue(0).catch(() => undefined);
  prefetchSong(song);
}

/**
 * 批量添加到队列并播放
 *
 * 与 playFromQueue 相同的手动语义：调用即生效，旧的在途请求由 intent 令牌作废。
 */
export async function playQueue(songs: MusicInfo[], startIndex = 0): Promise<void> {
  // 校验先于任何状态变更（空列表也要在开新意图之前退出）。
  if (songs.length === 0) return;
  if (startIndex < 0 || startIndex >= songs.length) {
    startIndex = 0;
  }
  const intent = beginPlaybackRequest();
  usePlayerStore.getState().setQueue(songs, startIndex);
  await playSongCore(songs[startIndex], undefined, intent);
}

/**
 * 随机排序后批量添加到队列并播放
 */
export async function playShuffledQueue(songs: MusicInfo[]): Promise<void> {
  if (songs.length === 0) return;
  const shuffledSongs = [...songs];
  for (let i = shuffledSongs.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffledSongs[i], shuffledSongs[j]] = [shuffledSongs[j], shuffledSongs[i]];
  }
  await playQueue(shuffledSongs, 0);
}

/**
 * 播放下一首
 *
 * auto=true 为「非用户点击」的自动跳过（playbackService 里播放失败后的有限跳过）：
 * 已有切换在途时直接放弃本次，也不排补跳——补跳是「用户连点要多跳一步」的语义，
 * 自动跳过排进去会在用户手动切歌完成后凭空多跳一首。
 */
export async function playNext(auto = false): Promise<void> {
  // 无导航目标时不能取消正在解析的队尾歌曲；预检不消费随机预抽或历史。
  const preview = usePlayerStore.getState();
  if (preview.playbackContext.type === "queue") {
    const next = getNextQueueNavigationState({
      queueLength: preview.queue.length, currentIndex: preview.currentIndex,
      playMode: preview.playMode, shuffleHistory: preview.shuffleHistory,
      playedIndices: preview.playedIndices, random: () => 0,
    });
    if (next.nextIndex === null) return;
  }
  if (!auto && interruptPlaybackResolution()) {
    resetSwitchStepSession();
    // 抢占成立：被抢占的请求不会走到自己的 finally，它点亮的 loading 由这里接手复位，
    // 否则 UI 钉死在加载态（媒体按键抢占解析的真实缺陷）。
    releaseSupersededLoading();
    logger.info("手动下一首取消旧解析");
  }
  const session = getSwitchStepSession();
  if (auto && session.state.switching) return;
  const step = applySwitchStepRequest(session.state, "next");
  session.state = step.nextState;
  if (!step.startNow) return;
  const intent = beginPlaybackRequest();
  session.intent = intent;
  try {
  const store = usePlayerStore.getState();
  const { playbackContext, queue, currentIndex, playMode, shuffleHistory, playedIndices } = store;

  // 「下一首播放」锚点：刚插进主队列的那首必须下一个播（与桌面端一致）。
  // 随机模式会现场抽号、FM 会去拉推荐，两条路径都会绕过插入位置。
  if (store.pinnedNextSong) {
    const pinned = store.pinnedNextSong;
    const pinnedKey = buildSongKey(pinned);
    const pinnedIndex = queue.findIndex((item) => buildSongKey(item) === pinnedKey);
    if (pinnedIndex >= 0) {
      // 插播即离开推荐流：playFromQueue 在 FM 上下文里只会改批次下标，不会切歌。
      usePlayerStore.setState({ pinnedNextSong: null, playbackContext: { type: "queue" } });
      await playFromQueue(pinnedIndex, undefined, intent);
      return;
    }
    // 锚点曲已被移出队列：清掉标记，按原逻辑继续找下一首。
    usePlayerStore.setState({ pinnedNextSong: null });
  }

  if (playbackContext.type === "personalFm") {
    await playNextPersonalFmSong(intent);
    return;
  }

  const next = getNextQueueNavigationState({
    queueLength: queue.length,
    currentIndex,
    playMode,
    shuffleHistory,
    playedIndices,
    // 随机模式消费预抽结果：预读预解析的就是这首歌，切歌命中预读缓存秒开
    // （无效时模型内部回退为现场随机抽取，行为与原先一致）
    fixedNextIndex: playMode === "shuffle" ? consumePreDrawnShuffleIndex() ?? undefined : undefined,
  });
  usePlayerStore.setState({ shuffleHistory: next.shuffleHistory, playedIndices: next.playedIndices });
  if (next.nextIndex == null) return;
  await playFromQueue(next.nextIndex, undefined, intent);
  } finally {
    await completeQueuedSwitchStep(session);
  }
}

/**
 * 播放上一首
 */
export async function playPrevious(): Promise<void> {
  if (usePlayerStore.getState().queue.length === 0) return;
  const interrupted = interruptPlaybackResolution();
  if (interrupted) {
    resetSwitchStepSession();
    releaseSupersededLoading();
    logger.info("手动上一首取消旧解析");
  }
  const session = getSwitchStepSession();
  const step = applySwitchStepRequest(session.state, "prev");
  session.state = step.nextState;
  if (!step.startNow) return;
  const intent = beginPlaybackRequest();
  session.intent = intent;
  try {
  const { playbackContext, queue, currentIndex, position, playMode, shuffleHistory } = usePlayerStore.getState();
  const restartCurrent = () => interrupted
    ? playFromQueue(Math.max(0, currentIndex), undefined, intent)
    : usePlayerStore.getState().seekTo(0);
  if (playbackContext.type === "personalFm") {
    if (position > 3) {
      await restartCurrent();
      return;
    }
    const prevIndex = currentIndex - 1;
    if (prevIndex < 0) {
      await restartCurrent();
      return;
    }
    usePlayerStore.getState().setPersonalFmBatchIndex(prevIndex);
    await playFromQueue(prevIndex, undefined, intent);
    return;
  }
  const previous = getPreviousQueueNavigationState({
    queueLength: queue.length,
    currentIndex,
    position,
    playMode,
    shuffleHistory,
  });
  usePlayerStore.setState({ shuffleHistory: previous.shuffleHistory });
  if (previous.shouldRestartCurrent) {
    await restartCurrent();
    return;
  }
  if (previous.previousIndex == null) return;
  await playFromQueue(previous.previousIndex, undefined, intent);
  } finally {
    await completeQueuedSwitchStep(session);
  }
}

/**
 * 启动私人 FM：拉一批可播歌曲并进入 FM 播放上下文。
 */
export async function startPersonalFm(): Promise<MusicInfo[]> {
  const { songs, hasMore } = await getPersonalFmSongs();
  return startPersonalFmWithSongs(songs, hasMore);
}

/**
 * 用已取回的歌曲列表直接启动私人 FM（预览与播放共享同一批结果，
 * 保证「开始 FM」后第一首真实歌曲与预览列表一致）。startIndex 默认从第一首
 * 开始；点击预览某一行时传该行索引，播放的就是那一首。
 */
export async function startPersonalFmWithSongs(
  songs: MusicInfo[],
  hasMore: boolean,
  startIndex = 0,
): Promise<MusicInfo[]> {
  if (songs.length === 0) {
    throw new Error("暂无可播放的私人 FM");
  }
  const safeIndex = Math.max(0, Math.min(startIndex, songs.length - 1));
  const currentSong = songs[safeIndex];
  const restSongs = songs.filter((_, index) => index !== safeIndex);
  usePlayerStore.getState().setPersonalFmContext({
    currentBatch: [currentSong],
    currentBatchIndex: 0,
    buffer: restSongs,
    hasMore,
  });
  await playSongCore(currentSong);
  return songs;
}

/** 续批也属于当前播放意图，不能让慢推荐请求永久占住切歌入口。 */
async function resolvePlaybackRefill<T>(load: () => Promise<T>, intent: number): Promise<{ value: T; requestId: number } | undefined> {
  if (!isCurrentPlaybackRequest(intent)) return undefined;
  usePlayerStore.setState({ loading: true, error: null });
  try {
    const value = await runPlaybackResolution(load, intent);
    return { value, requestId: intent };
  } catch (error) {
    if (!isCurrentPlaybackRequest(intent)) return undefined;
    throw error;
  } finally {
    if (isCurrentPlaybackRequest(intent)) usePlayerStore.setState({ loading: false });
  }
}

export async function playNextPersonalFmSong(requestId?: number): Promise<void> {
  const store = usePlayerStore.getState();
  const context = store.playbackContext;
  if (context.type !== "personalFm") {
    return;
  }
  if (requestId !== undefined && !isCurrentPlaybackRequest(requestId)) return;
  const intent = requestId ?? beginPlaybackRequest();
  // FM 的当前批次就是队列本身（见 PersonalFmContext）；与 context 同一时刻取，后面续批沿用。
  const { queue: currentBatch, currentIndex: currentBatchIndex } = store;
  const nextInBatchIndex = currentBatchIndex + 1;
  if (nextInBatchIndex < currentBatch.length) {
    usePlayerStore.getState().setPersonalFmContext({
      currentBatch,
      currentBatchIndex: nextInBatchIndex,
      buffer: context.buffer,
      hasMore: context.hasMore,
    });
    await playSongCore(currentBatch[nextInBatchIndex], undefined, intent);
    return;
  }
  let nextSong = store.shiftPersonalFmBuffer();
  if (!nextSong) {
    const refill = await resolvePlaybackRefill(getPersonalFmSongs, intent);
    if (!refill || !isCurrentPlaybackRequest(refill.requestId)) return;
    const result = refill.value;
    if (result.songs.length === 0) {
      throw new Error("暂无更多私人 FM");
    }
    const [firstSong, ...restSongs] = result.songs;
    usePlayerStore.getState().setPersonalFmContext({
      currentBatch: [firstSong],
      currentBatchIndex: 0,
      buffer: restSongs,
      hasMore: result.hasMore,
    });
    await playSongCore(firstSong, undefined, intent);
    return;
  }
  // FM 历史上限：追加后超过 50 条时截断保留最新 50 条（对齐桌面端 fmHistory 上限），
  // 防止批次随切歌无限增长（指针始终指向末尾，截断只丢最旧记录）。
  const nextBatch = [...currentBatch, nextSong].slice(-FM_HISTORY_MAX);
  const refreshedContext = usePlayerStore.getState().playbackContext;
  const nextBuffer = refreshedContext.type === "personalFm" ? refreshedContext.buffer : [];
  usePlayerStore.getState().setPersonalFmContext({
    currentBatch: nextBatch,
    currentBatchIndex: nextBatch.length - 1,
    buffer: nextBuffer,
    hasMore: context.hasMore,
  });
  await playSongCore(nextSong, undefined, intent);
  const latestContext = usePlayerStore.getState().playbackContext;
  if (latestContext.type === "personalFm" && latestContext.buffer.length < 2 && latestContext.hasMore) {
    // 预取不属于当前切歌的完成条件。只向发起时的同一上下文提交，旧批次不能污染新队列。
    void runPlaybackResolution(getPersonalFmSongs).then((refill) => {
      if (usePlayerStore.getState().playbackContext !== latestContext) return;
      usePlayerStore.getState().appendPersonalFmBuffer(refill.songs, refill.hasMore);
    }).catch((error) => logger.warn("FM 后台补拉失败", error));
  }
}

export async function dislikeCurrentPersonalFmSong(): Promise<void> {
  const store = usePlayerStore.getState();
  const { currentSong, playbackContext } = store;
  if (!currentSong || playbackContext.type !== "personalFm") {
    throw new Error("当前不是私人 FM 播放");
  }
  await trashPersonalFmSong(currentSong.id);
  store.markCurrentPersonalFmSongSkipped();
  await playNextPersonalFmSong();
}

/**
 * 加载当前曲歌词。
 * intent 为发起时的共享播放请求快照：歌词链路（缓存/网络）可达数秒，
 * 快速连切时旧请求的响应必须整体丢弃（含失败分支的 setLyrics([])），
 * 否则慢响应会覆盖新曲歌词造成音词错位。
 */
let localMediaSequence = 0;
let activeLocalMedia: { id: number; inputKey: string; promise: Promise<void> } | null = null;

async function loadLocalMedia(song: MusicInfo): Promise<void> {
  const songKey = localMediaSongKey(song);
  const inputKey = localMediaInputKey(song);
  const current = usePlayerStore.getState();
  if (localMediaSongKey(current.currentSong) !== songKey) return;
  if (activeLocalMedia && activeLocalMedia.id === current.localMedia?.requestId && activeLocalMedia.inputKey === inputKey) {
    return activeLocalMedia.promise;
  }
  const requestId = ++localMediaSequence;
  usePlayerStore.setState({ localMedia: { songKey, requestId, status: "loading", message: "正在读取本地资料", issues: [] } });
  // 暂停/继续不改变资料所有权；新曲、同曲重播、标签变化才让旧结果失效。
  const isCurrent = () => {
    const state = usePlayerStore.getState();
    return state.localMedia?.requestId === requestId && state.currentSong != null &&
      localMediaSongKey(state.currentSong) === songKey && localMediaInputKey(state.currentSong) === inputKey;
  };
  const promise = (async () => {
    try {
      const { resolveLocalMediaAssets } = await import("./localMediaRuntime");
      if (!isCurrent()) return;
      await resolveLocalMediaAssets(song, result => {
        if (!isCurrent()) return;
        const { lyrics, ...media } = result;
        usePlayerStore.setState({ lyrics, localMedia: { ...media, songKey, requestId } });
        if (result.status !== "loading" && result.issues.length) logger.warn("本地资料补全", { song: buildSongKey(song), issues: result.issues });
      }, isCurrent);
    } catch (error) {
      if (!isCurrent()) return;
      const message = error instanceof Error ? error.message : String(error);
      logger.warn("本地资料补全失败", message);
      usePlayerStore.setState({ localMedia: { songKey, requestId, status: "error", message: "资料读取失败，播放不受影响", issues: [message] } });
    } finally {
      if (activeLocalMedia?.id === requestId) activeLocalMedia = null;
      const state = usePlayerStore.getState();
      if (state.localMedia?.requestId === requestId && state.localMedia.status === "loading") usePlayerStore.setState({ localMedia: null });
    }
  })();
  activeLocalMedia = { id: requestId, inputKey, promise };
  return promise;
}

async function loadLyrics(song: MusicInfo, intent: number): Promise<void> {
  if (isLocalMediaSong(song)) {
    await loadLocalMedia(song);
    return;
  }
  try {
    const { setLyrics } = usePlayerStore.getState();
    // 1. 尝试从缓存加载
    const cachedLyrics = await getCachedLyrics(song);
    if (cachedLyrics && cachedLyrics.length > 0) {
      if (!isCurrentPlaybackRequest(intent)) return;
      setLyrics(cachedLyrics);
      return;
    }
    // 2. 从网络获取
    const lyrics = await getLyrics(song);
    if (!isCurrentPlaybackRequest(intent)) return;
    setLyrics(lyrics);
    // 3. 缓存歌词
    if (lyrics.length > 0) {
      await cacheLyrics(song, lyrics);
    }
  } catch (error) {
    if (!isCurrentPlaybackRequest(intent)) return;
    usePlayerStore.getState().setLyrics([]);
  }
}

/**
 * 快照恢复（重启后暂停态）补拉当前曲歌词。
 * 播放快照只持久化歌曲/队列/进度，不携带歌词；歌词只在 playSongCore 真正播放时加载，
 * 重启后的暂停态若不补拉，沉浸页歌词页与迷你歌词会一直显示「暂无歌词」直到下次播放。
 */
export async function loadLyricsForRestoredSong(song: MusicInfo): Promise<void> {
  const { currentSong } = usePlayerStore.getState();
  // 期间用户已切歌则放弃：切歌流程（playSongCore）会自己加载歌词
  if (!currentSong || currentSong.source !== song.source || currentSong.id !== song.id) return;
  await loadLyrics(song, getCurrentPlaybackRequestId());
}

/**
 * 格式化时间（秒 -> mm:ss）
 */
export function formatTime(seconds: number): string {
  if (!isFinite(seconds) || seconds < 0) return "00:00";
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
}

