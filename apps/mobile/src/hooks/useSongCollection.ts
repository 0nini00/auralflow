import { useCallback, useMemo, useState } from "react";
import { buildSongKey, type MusicInfo } from "@lx/core";
import { filterSongCollection, type SongCollectionSort } from "@/services/songCollectionModel";

export function useSongCollection(songs: MusicInfo[]) {
  const [query, updateQuery] = useState("");
  const [sort, setSort] = useState<SongCollectionSort>("original");
  const [selectionMode, setSelectionMode] = useState(false);
  const [selection, setSelection] = useState<Set<string>>(new Set());
  const visibleSongs = useMemo(() => filterSongCollection(songs, query, sort), [songs, query, sort]);
  const selectedSongs = useMemo(() => visibleSongs.filter(song => selection.has(buildSongKey(song))), [visibleSongs, selection]);
  const selectedKeys = useMemo(() => new Set(selectedSongs.map(buildSongKey)), [selectedSongs]);
  const allSelected = visibleSongs.length > 0 && selectedSongs.length === visibleSongs.length;
  const setQuery = useCallback((value: string) => {
    updateQuery(value);
    // 不让筛选隐藏的歌曲继续参与后续批量移除。
    setSelection(new Set());
  }, []);
  const startSelection = useCallback((song?: MusicInfo) => {
    setSelectionMode(true);
    setSelection(new Set(song ? [buildSongKey(song)] : []));
  }, []);
  const exitSelection = useCallback(() => {
    setSelectionMode(false);
    setSelection(new Set());
  }, []);
  const toggleSelection = useCallback((song: MusicInfo) => {
    const key = buildSongKey(song);
    setSelection(current => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  }, []);
  const toggleSelectAll = useCallback(() => {
    setSelection(new Set(allSelected ? [] : visibleSongs.map(buildSongKey)));
  }, [allSelected, visibleSongs]);
  return { query, setQuery, sort, setSort, visibleSongs, total: songs.length, selectionMode, selectedSongs, selectedKeys,
    allSelected, startSelection, exitSelection, toggleSelection, toggleSelectAll };
}

export type SongCollectionController = ReturnType<typeof useSongCollection>;
