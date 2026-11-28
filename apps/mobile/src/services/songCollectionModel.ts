import { buildSongKey, type MusicInfo } from "@lx/core";

export type SongCollectionSort = "original" | "name" | "singer";

export function filterSongCollection(songs: MusicInfo[], query: string, sort: SongCollectionSort): MusicInfo[] {
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const visible = terms.length ? songs.filter(song => {
    const searchable = `${song.name} ${song.singer} ${song.albumName ?? ""}`.toLocaleLowerCase();
    return terms.every(term => searchable.includes(term));
  }) : songs;
  if (sort === "original") return visible;
  return [...visible].sort((left, right) => (left[sort] ?? "").localeCompare(right[sort] ?? "", "zh-CN", { numeric: true, sensitivity: "base" }));
}

/** 按来源与歌曲身份移除，保留当前列表中的其它修改和原始顺序。 */
export function removeCollectionSongs<T extends Pick<MusicInfo, "source" | "id">>(
  current: T[], targets: ReadonlyArray<Pick<MusicInfo, "source" | "id">>,
): T[] {
  const keys = new Set(targets.map(buildSongKey));
  const next = current.filter(song => !keys.has(buildSongKey(song)));
  return next.length === current.length ? current : next;
}
