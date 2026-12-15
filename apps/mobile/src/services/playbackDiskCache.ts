import type { MusicInfo } from "@lx/core";
import { throwIfAborted } from "@/utils/cancellation";
import { CACHEABLE_AUDIO_SOURCES, getCachedAudioFile } from "./cacheService";

/** 同一版本的文件查询一起启动，按音质优先级取值，命中后无需等待更低档。 */
export async function findPlaybackFile(
  candidates: readonly MusicInfo[],
  qualities: readonly string[],
  excluded?: ReadonlySet<string>,
  signal?: AbortSignal,
) {
  for (const song of candidates) {
    if (!CACHEABLE_AUDIO_SOURCES.has(song.source)) continue;
    throwIfAborted(signal);
    const lookups = qualities.map(quality => getCachedAudioFile(song, quality));
    for (const [index, lookup] of lookups.entries()) {
      const url = await lookup;
      throwIfAborted(signal);
      if (url && !excluded?.has(url)) return { song, quality: qualities[index], url };
    }
  }
  return null;
}
