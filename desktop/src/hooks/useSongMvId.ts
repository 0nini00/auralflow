import { useEffect, useState } from "react";
import type { MusicInfo } from "@lx/core";
import { getCachedWySongMvId, resolveWySongMvId } from "@/services/wyMvService";

/**
 * 解析歌曲可用的官方 MV ID，用于决定桌面端各入口是否展示「播放 MV」按钮：
 * - 歌曲自带 mvId 或缓存命中：同步返回，零网络请求；
 * - 网易云歌曲缺失 mvId（如旧收藏/历史/旧同步数据）：在 enabled 时静默补查一次并缓存。
 */
export function useSongMvId(
  song: Pick<MusicInfo, "source" | "id" | "mvId"> | null | undefined,
  enabled = true,
): string | null {
  const songId = song?.id ?? "";
  const songSource = song?.source ?? "";
  const songMvId = song?.mvId;

  const syncMvId = getCachedWySongMvId(
    songId ? { id: songId, source: songSource as MusicInfo["source"], mvId: songMvId } : null,
  );

  const [resolved, setResolved] = useState<{ key: string; mvId: string | null } | null>(null);
  const lookupKey = songId ? `${songSource}:${songId}:${songMvId ?? ""}` : "";

  useEffect(() => {
    if (!enabled || !songId || songSource !== "wy" || syncMvId !== undefined) return;
    let active = true;
    const controller = new AbortController();

    resolveWySongMvId({ id: songId, source: "wy", mvId: songMvId }, controller.signal)
      .then((mvId) => {
        if (active) setResolved({ key: lookupKey, mvId });
      })
      .catch(() => {
        if (active) setResolved({ key: lookupKey, mvId: null });
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [enabled, songId, songSource, songMvId, syncMvId, lookupKey]);

  if (syncMvId !== undefined) return syncMvId;
  if (resolved?.key === lookupKey) return resolved.mvId;
  return null;
}
