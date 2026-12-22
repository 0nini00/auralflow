import type { MusicInfo } from "@lx/core";
import { buildSongKey, buildVariantSearchKeyword, matchVariantCandidates } from "@lx/core";
import { getSource } from "@/services/sources/sourceService";
import { throwIfAborted } from "./cancellation";

/**
 * 桌面端双向跨源降级服务（wy ↔ tx）：
 * 当网易云或 QQ 音乐曲目因版权/无源无法播放时，自动到对端平台检索并严格校验同名曲接管播放。
 *
 * 匹配规则统一由 @lx/core（song-variant）提供：歌名规整相同 + 歌手重叠 + 时长差 ≤ 5 秒。
 */

const variantCache = new Map<string, MusicInfo[]>();

export function getCrossSourceFallbackTarget(source: MusicInfo["source"]): "wy" | "tx" | null {
  if (source === "wy") return "tx";
  if (source === "tx") return "wy";
  return null;
}

export function getCrossSourceTargetLabel(target: "wy" | "tx"): string {
  return target === "tx" ? "QQ 音乐" : "网易云音乐";
}

/**
 * 为网易云或 QQ 音乐曲目寻找对端平台的同名版本，按匹配置信度排序（最优在前）。
 */
export async function findCrossSourceVariants(song: MusicInfo, signal?: AbortSignal): Promise<MusicInfo[]> {
  throwIfAborted(signal);
  const target = getCrossSourceFallbackTarget(song.source);
  if (!target) return [];
  const key = `${target}:${buildSongKey(song)}`;
  const cached = variantCache.get(key);
  if (cached !== undefined) return cached;
  if (!song.name.trim()) return [];

  const keyword = buildVariantSearchKeyword(song);
  const targetSource = getSource(target);
  if (!targetSource) return [];

  const searchRes = await targetSource.search(keyword, "song", 1, signal);
  throwIfAborted(signal);
  const results = searchRes.songs || [];

  const matched = matchVariantCandidates(song, results, target);
  variantCache.set(key, matched);
  return matched;
}

/** 兼容旧调用名：同时支持 wy ↔ tx 双向跨源同名曲匹配 */
export async function findTxVariants(song: MusicInfo, signal?: AbortSignal): Promise<MusicInfo[]> {
  return findCrossSourceVariants(song, signal);
}

/** 格式化降级失败说明，引导用户配置音源 */
export function describeCrossSourceFailure(candidates: MusicInfo[], target: "wy" | "tx" = "tx"): string {
  const label = getCrossSourceTargetLabel(target);
  if (candidates.length === 0) {
    return `${label}未找到匹配的同名曲目`;
  }
  return `已找到 ${candidates.length} 个 ${label}候选版本但均无法获取播放链接，建议导入或切换音源`;
}

/** 清理匹配缓存（音源脚本集合变更时调用，强制下次重新匹配） */
export function clearCrossSourceVariantCache(): void {
  variantCache.clear();
}
