export function buildImportedPlaylistMarker(playlist: { source: string; id: string }): string {
  return `[af-imported-playlist:${playlist.source}:${playlist.id}]`;
}

/**
 * 从歌单描述里提取导入标记（与 buildImportedPlaylistMarker 同一格式）。
 * SearchView 与 PlaylistDetailView 各有一份歌单列表，用 useMemo 各自调用一次。
 */
export function extractImportedPlaylistMarkers(
  playlists: ReadonlyArray<{ description?: string }>,
): Set<string> {
  return new Set(
    playlists
      .map((playlist) => playlist.description?.match(/\[af-imported-playlist:[^\]]+\]/)?.[0])
      .filter((marker): marker is string => Boolean(marker)),
  );
}
