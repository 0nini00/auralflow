import type { MusicInfo } from "@lx/core";
import { logger } from "@/services/logger";
import { parseUrl, buildStreamHeaders } from "./musicApi";
import { resolveWySongUrl } from "./wyDirectProvider";
import { useCustomSourceStore } from "../stores/customSourceStore";
import { requestCustomSourceMusicUrl } from "./customSourceRuntime";
import {
  buildSongKey,
  CANDIDATE_PROBE_TIMEOUT_MS,
  getChildPlaybackDeadline,
  CUSTOM_SOURCE_MIN_ATTEMPT_MS,
  CUSTOM_SOURCE_PROBE_RESERVE_MS,
  CUSTOM_SOURCE_RESOLVE_BUDGET_MS,
  CUSTOM_SOURCE_SPREAD_MS,
  MAX_INFLIGHT_CUSTOM_SOURCE_REQUESTS,
  PRIMARY_BUDGET_MS,
  withBudget,
  assessPlaybackCandidate,
  createPlaybackRequestScheduler,
  type PlaybackCandidateAssessment,
  getCustomSourcePlaybackQualities,
} from "@lx/core";
import { normalizePlaybackQuality, normalizeSourceQualityLabel, type PlaybackQuality } from "@/services/playbackQualityModel";
import { DEFAULT_QUALITY_UPGRADE_WINDOW_MS, DEFAULT_SOURCE_STAGGER_MS, raceForBestQuality, raceStaggeredPriority } from "@lx/core";
import { probeStreamUrl, type StreamProbeResult } from "./streamProbe";
import { hydrateTxTrackMeta } from "./txMetaService";
import { createCancellationScope, throwIfAborted, waitWithSignal } from "@/utils/cancellation";

export interface PlaybackAttemptContext {
  deadlineAt: number;
  excludedUrls: Set<string>;
  excludedCandidateIds: Set<string>;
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

/** 移动端探活快切上限：正常流 100~400ms 即返首字节，超过 1.2s 不再阻塞起播，判无结论放行给播放器。 */
const MOBILE_PROBE_FAST_TIMEOUT_MS = 1_200;

/** 已启用自定义源的非会员场景，免费网关先行窗口从 2.5s 压缩到 600ms：秒回仍零唤醒，慢网关不再白等 2.5s。 */
const MOBILE_PRIMARY_BUDGET_WITH_CUSTOM_MS = 600;

function hasEnabledCustomSourceForPlatform(platform: string): boolean {
  try {
    const sources = useCustomSourceStore?.getState?.()?.sources;
    if (!Array.isArray(sources)) return false;
    return sources.some((source) => {
      if (!source?.enabled) return false;
      const info = source.sources?.[platform];
      return !info || !Array.isArray(info.actions) || info.actions.includes("musicUrl");
    });
  } catch {
    return false;
  }
}

/** 候选先检查死链与试听，再按已验证/无结论进入竞速。 */
export async function verifyPlaybackCandidate(
  url: string,
  music: MusicInfo,
  quality: string,
  deadlineAt: number,
  signal?: AbortSignal,
  attempt?: PlaybackAttemptContext,
): Promise<{ probe: StreamProbeResult; assessment: PlaybackCandidateAssessment }> {
  if (attempt?.excludedUrls.has(url)) throw new Error("该播放地址已被拒绝");
  const budget = Math.min(CANDIDATE_PROBE_TIMEOUT_MS, MOBILE_PROBE_FAST_TIMEOUT_MS, getChildPlaybackDeadline(deadlineAt) - Date.now());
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

export type RacedQualityResult = CustomSourceResolution;

/** 主源先行，未达标时再与同一轮解析复用的自定义源任务竞速。 */
export async function raceQualityTier(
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

  const remainingRaceBudget = () => Math.max(0, deadlineAt - Date.now() - CUSTOM_SOURCE_PROBE_RESERVE_MS);
  const hasCustomSource = !preferOfficial && hasEnabledCustomSourceForPlatform(song.source);
  const primaryBudgetMs = hasCustomSource
    ? Math.min(PRIMARY_BUDGET_MS, MOBILE_PRIMARY_BUDGET_WITH_CUSTOM_MS)
    : PRIMARY_BUDGET_MS;

  // 会员直连（preferOfficial）或未配置自定义源时，主源先行 2.5s，达标即定稿；
  // 已启用自定义源的非会员场景压缩免费网关先行窗口到 600ms，秒回零唤醒，慢网关快速切入自定义源。
  const primaryHit = await waitWithSignal(withBudget(primaryAttempt, Math.min(primaryBudgetMs, remainingRaceBudget())), signal);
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
