import type { MusicInfo, PlaylistInfo } from "@lx/core";

function asFiniteNumber(value: unknown): number | undefined {
  if (value == null || value === "") return undefined;
  const numberValue = Number(value);
  return Number.isFinite(numberValue) ? numberValue : undefined;
}

function formatWanPlayCount(playCount: number): string {
  const wanCount = playCount / 10000;
  const rounded = playCount >= 10000
    ? Math.round(wanCount)
    : Math.round(wanCount * 10) / 10;
  return `${rounded}万播放`;
}

export function formatPlaylistSearchMeta(playlist: {
  trackCount?: number | null;
  playCount?: number | null;
}): string {
  const parts: string[] = [];
  const trackCount = asFiniteNumber(playlist.trackCount);
  const playCount = asFiniteNumber(playlist.playCount);

  if (trackCount != null) {
    parts.push(`${Math.max(0, Math.trunc(trackCount))}首歌`);
  }
  if (playCount != null) {
    parts.push(formatWanPlayCount(Math.max(0, playCount)));
  }

  return parts.length > 0 ? parts.join(" · ") : "--";
}

export function normalizeWyMvId(value: unknown): string | undefined {
  if (value == null) return undefined;
  const mvId = String(value).trim();
  return mvId && mvId !== "0" ? mvId : undefined;
}

export function mapWySong(item: any): MusicInfo {
  const album = item.al ?? item.album ?? {};
  const artists = item.ar ?? item.artists ?? [];
  const privilege = item.privilege ?? {};
  const maxBr = privilege.maxbr ?? item.maxbr ?? 128000;
  let quality = "128k";
  if (privilege.maxBrLevel === "hires" || privilege.maxBrLevel === "lossless" || maxBr >= 999000) {
    quality = "flac";
  } else if (maxBr >= 320000) {
    quality = "320k";
  }

  const picUrl = album.picUrl ?? "";
  const mvId = normalizeWyMvId(item.mv ?? item.mvid ?? item.mvId);
  return {
    id: String(item.id),
    name: item.name ?? "",
    singer: artists
      .map((artist: any) => artist?.name ?? "")
      .filter(Boolean)
      .join("、"),
    albumName: album.name ?? "",
    source: "wy",
    interval: Math.round((item.dt ?? item.duration ?? 0) / 1000),
    quality,
    picUrl,
    img: picUrl,
    ...(mvId ? { mvId } : {}),
  };
}

export function mapWyPlaylist(item: any): PlaylistInfo {
  return {
    id: String(item.id),
    name: item.name ?? "",
    author: item.creator?.nickname ?? "",
    picUrl: item.coverImgUrl,
    desc: item.description,
    playCount: asFiniteNumber(item.playCount),
    trackCount: asFiniteNumber(item.trackCount),
    source: "wy",
  };
}

function extractTrackIds(playlist: any): number[] {
  return ((playlist?.trackIds as any[]) ?? [])
    .map((item) => Number(item?.id))
    .filter((trackId) => Number.isFinite(trackId));
}

export async function resolveWyPlaylistTracks(
  playlist: any,
  fetchSongDetails: (ids: number[]) => Promise<any[]>,
): Promise<any[]> {
  const previewTracks = Array.isArray(playlist?.tracks) ? playlist.tracks : [];
  const trackIds = extractTrackIds(playlist);

  if (trackIds.length <= previewTracks.length) {
    return previewTracks;
  }

  return fetchSongDetails(trackIds);
}
