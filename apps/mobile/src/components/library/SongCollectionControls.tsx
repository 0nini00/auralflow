import React, { useEffect, useRef, useState } from "react";
import { Alert, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { FolderPlus, ListEnd, Trash2 } from "lucide-react-native";
import type { MusicInfo } from "@lx/core";
import type { SongCollectionController } from "@/hooks/useSongCollection";
import { BatchActionBar } from "@/components/BatchActionBar";
import { AddToLocalPlaylistModal } from "@/components/AddToLocalPlaylistModal";
import { ActionButton } from "@/components/ActionButton";
import { showToast } from "@/components/ui/Toast";
import { usePlayerStore } from "@/stores/playerStore";
import { getResolvedTheme, getThemePalette, useThemeStore } from "@/stores/themeStore";
import { radius, spacing, touch, typography } from "@/theme/tokens";

const SORT_OPTIONS = [{ key: "original", label: "原顺序" }, { key: "name", label: "歌名" }, { key: "singer", label: "歌手" }] as const;

export function SongCollectionHeader({ collection, label }: { collection: SongCollectionController; label: string }) {
  const mode = useThemeStore(state => state.mode);
  const systemTheme = useThemeStore(state => state.systemTheme);
  const accentColor = useThemeStore(state => state.accentColor);
  const palette = getThemePalette(getResolvedTheme(mode, systemTheme), accentColor);
  return <View style={styles.header}>
    <TextInput accessibilityLabel={`搜索${label}`} placeholder="搜索歌曲、歌手或专辑"
      placeholderTextColor={palette.textSubtle} value={collection.query} onChangeText={collection.setQuery}
      autoCorrect={false} clearButtonMode="while-editing" style={[styles.input, { color: palette.text, backgroundColor: palette.surfaceMuted }]} />
    <View style={styles.row}>
      {SORT_OPTIONS.map(option => <Pressable key={option.key} accessibilityRole="radio"
        accessibilityLabel={`排序：${option.label}`} accessibilityState={{ selected: collection.sort === option.key }}
        onPress={() => collection.setSort(option.key)}
        style={[styles.sort, { backgroundColor: collection.sort === option.key ? palette.surfaceStrong : palette.surface }]}>
        <Text style={{ color: collection.sort === option.key ? palette.primaryInk : palette.textMuted }}>{option.label}</Text>
      </Pressable>)}
      {!collection.selectionMode ? <ActionButton small label="多选" accessibilityLabel={`批量管理${label}`}
        disabled={collection.visibleSongs.length === 0} onPress={() => collection.startSelection()} /> : null}
    </View>
    <Text style={{ color: palette.textMuted }}>{collection.visibleSongs.length} / {collection.total} 首</Text>
  </View>;
}

export function SongCollectionActions({ collection, label, onRemove, applyBottomInset = true }: {
  collection: SongCollectionController; label: string; onRemove: (songs: MusicInfo[]) => Promise<void>; applyBottomInset?: boolean;
}) {
  const [playlistSongs, setPlaylistSongs] = useState<MusicInfo[] | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const addToQueue = () => {
    const targets = collection.selectedSongs;
    if (!targets.length) return;
    targets.forEach(song => usePlayerStore.getState().addToQueue(song));
    showToast(`已将 ${targets.length} 首歌曲加入队列`);
    collection.exitSelection();
  };
  const removeSelected = () => {
    const targets = [...collection.selectedSongs];
    if (!targets.length || busyRef.current) return;
    Alert.alert(`移除${label}记录`, `从${label}中移除选中的 ${targets.length} 首歌曲，不会删除设备上的文件。`, [
      { text: "取消", style: "cancel" },
      { text: "移除", style: "destructive", onPress: async () => {
        if (busyRef.current || !mounted.current) return;
        busyRef.current = true; setBusy(true);
        try {
          await onRemove(targets);
          if (mounted.current) { collection.exitSelection(); showToast(`已移除 ${targets.length} 首记录`); }
        } catch (error) {
          if (mounted.current) Alert.alert("移除失败", error instanceof Error ? error.message : String(error));
        } finally {
          busyRef.current = false;
          if (mounted.current) setBusy(false);
        }
      } },
    ]);
  };
  return <>
    {collection.selectionMode ? <BatchActionBar headerText={`已选 ${collection.selectedSongs.length} 首`}
      selectAllLabel="全选筛选结果" allSelected={collection.allSelected} onToggleSelectAll={collection.toggleSelectAll}
      onExit={collection.exitSelection} busy={busy} applyBottomInset={applyBottomInset} actions={[
        { key: "playlist", label: "加入歌单", icon: <FolderPlus />, disabled: !collection.selectedSongs.length,
          onPress: () => setPlaylistSongs([...collection.selectedSongs]) },
        { key: "queue", label: "加入队列", icon: <ListEnd />, disabled: !collection.selectedSongs.length, onPress: addToQueue },
        { key: "remove", label: "移除记录", icon: <Trash2 />, disabled: !collection.selectedSongs.length, onPress: removeSelected },
      ]} /> : null}
    {playlistSongs ? <AddToLocalPlaylistModal visible songs={playlistSongs} onClose={() => setPlaylistSongs(null)} /> : null}
  </>;
}

const styles = StyleSheet.create({
  header: { gap: spacing.xs, marginBottom: spacing.m },
  row: { flexDirection: "row", flexWrap: "wrap", gap: spacing.xs, alignItems: "center" },
  input: { minHeight: touch.minTarget, paddingHorizontal: spacing.s, borderRadius: radius.md, fontSize: typography.body },
  sort: { minHeight: touch.minTarget, paddingHorizontal: spacing.s, justifyContent: "center", borderRadius: radius.md },
});
