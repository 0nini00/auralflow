import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, FlatList, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { useHeaderReveal } from "@/hooks/useHeaderReveal";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { buildSongKey, type MusicInfo } from "@lx/core";
import {
  Download,
  FolderPlus,
  ListMusic,
  ListStart,
  Search,
  SquareCheckBig,
  Trash2,
  X,
} from "lucide-react-native";

import { ActionButton } from "@/components/ActionButton";
import { SongList } from "@/components/SongList";
import { DetailHero } from "@/components/DetailHero";
import { FloatingDetailHeader } from "@/components/FloatingDetailHeader";
import { ScreenScaffold } from "@/components/ScreenScaffold";
import { EmptyState } from "@/components/ScreenState";
import { PlaybackErrorState } from "@/components/PlaybackErrorState";
import { SectionHeader } from "@/components/SectionHeader";
import { BatchActionBar, batchToolbarPositionStyle, batchToolbarReservedHeight } from "@/components/BatchActionBar";
import { AddToLocalPlaylistModal } from "@/components/AddToLocalPlaylistModal";
import { DownloadQualityModal } from "@/components/DownloadQualityModal";
import { Touchable } from "@/components/Touchable";

import { playQueue } from "@/services/playerService";
import { queueSongsToPlayNext } from "@/components/batchPlayNext";
import { runPlaybackUiAction } from "@/services/playbackUiAction";
import { buildPlaylistDetailActions, findPlaylistCurrentSongIndex } from "@/services/playlistDetailActions";
import { resolveLocalPlaylistCover } from "@/services/localPlaylistModel";
import { usePlaylistStore } from "@/stores/playlistStore";
import { usePlayerStore } from "@/stores/playerStore";
import { useDownloadStore, type DownloadQuality, type DownloadSongResult } from "@/stores/downloadStore";
import { getResolvedTheme, getThemePalette, useThemeStore } from "@/stores/themeStore";
import { withAlpha } from "@/services/themePaletteModel";
import { hapticLight } from "@/services/hapticService";
import { layout, radius, spacing, typography } from "@/theme/tokens";

interface LocalPlaylistDetailScreenProps {
  playlistId: string;
  onBack: () => void;
  onNavigateToPlayer: () => void;
  onOpenPlaylist?: (playlistId: string) => void;
}

export function LocalPlaylistDetailScreen({
  playlistId,
  onBack,
  onNavigateToPlayer: _onNavigateToPlayer,
  onOpenPlaylist: _onOpenPlaylist,
}: LocalPlaylistDetailScreenProps) {
  const listRef = useRef<FlatList<MusicInfo> | null>(null);
  const mountedRef = useRef(true);
  const insets = useSafeAreaInsets();
  const batchRunningRef = useRef(false);

  const mode = useThemeStore((state) => state.mode);
  const systemTheme = useThemeStore((state) => state.systemTheme);
  const accentColor = useThemeStore((state) => state.accentColor);
  const palette = getThemePalette(getResolvedTheme(mode, systemTheme), accentColor);
  const { reveal: headerReveal, onScroll: handleScroll } = useHeaderReveal();

  const playlist = usePlaylistStore((state) =>
    state.localPlaylists.find((item) => item.id === playlistId),
  );
  const deleteLocalPlaylist = usePlaylistStore((state) => state.deleteLocalPlaylist);
  const removeSongFromLocalPlaylist = usePlaylistStore((state) => state.removeSongFromLocalPlaylist);
  const removeSongsFromLocalPlaylist = usePlaylistStore((state) => state.removeSongsFromLocalPlaylist);
  const currentSong = usePlayerStore((state) => state.currentSong);
  const downloadSong = useDownloadStore((state) => state.downloadSong);

  const [locatedSongIndex, setLocatedSongIndex] = useState<number | null>(null);
  const pendingLocateIndexRef = useRef<number | null>(null);
  const [playbackError, setPlaybackError] = useState<string | null>(null);
  const [filterQuery, setFilterQuery] = useState("");

  // 批量选择状态
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [addToPlaylistVisible, setAddToPlaylistVisible] = useState(false);
  const [downloadVisible, setDownloadVisible] = useState(false);
  const [pendingQuality, setPendingQuality] = useState<DownloadQuality | null>(null);
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchDownloadProgress, setBatchDownloadProgress] = useState<{ processed: number; total: number } | null>(null);

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const songs = useMemo(() => playlist?.songs ?? [], [playlist]);
  const trimmedQuery = filterQuery.trim().toLowerCase();
  const visibleSongs = useMemo(() => {
    if (!trimmedQuery) return songs;
    return songs.filter((song) =>
      song.name.toLowerCase().includes(trimmedQuery)
      || song.singer.toLowerCase().includes(trimmedQuery)
      || (song.albumName ?? "").toLowerCase().includes(trimmedQuery),
    );
  }, [songs, trimmedQuery]);

  useEffect(() => {
    setFilterQuery("");
    setLocatedSongIndex(null);
    pendingLocateIndexRef.current = null;
  }, [playlistId]);

  // 裁剪基准始终是全量歌单 songs，而非筛选结果 visibleSongs：
  // 多选期间输入筛选词不能永久丢弃被暂时隐藏的已选歌曲。
  useEffect(() => {
    const availableKeys = new Set(songs.map(buildSongKey));
    setSelectedKeys((prev) => {
      if (prev.size === 0) return prev;
      const next = new Set([...prev].filter((key) => availableKeys.has(key)));
      return next.size === prev.size ? prev : next;
    });
  }, [songs]);

  useEffect(() => {
    if (!trimmedQuery && pendingLocateIndexRef.current != null) {
      const targetIndex = pendingLocateIndexRef.current;
      pendingLocateIndexRef.current = null;
      if (targetIndex >= 0 && targetIndex < visibleSongs.length) {
        setLocatedSongIndex(targetIndex);
        listRef.current?.scrollToIndex({ index: targetIndex, animated: true, viewPosition: 0 });
      }
      return;
    }
    setLocatedSongIndex(null);
  }, [trimmedQuery, visibleSongs.length]);

  const selectedSongs = useMemo(() => {
    if (selectedKeys.size === 0) return [];
    return songs.filter((song) => selectedKeys.has(buildSongKey(song)));
  }, [songs, selectedKeys]);

  const allSelected = visibleSongs.length > 0 && visibleSongs.every((song) => selectedKeys.has(buildSongKey(song)));

  const toggleSelectSong = useCallback((song: MusicInfo) => {
    const key = buildSongKey(song);
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  }, []);

  const toggleSelectAll = useCallback(() => {
    const visibleKeys = visibleSongs.map(buildSongKey);
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (allSelected) {
        for (const key of visibleKeys) next.delete(key);
      } else {
        for (const key of visibleKeys) next.add(key);
      }
      return next;
    });
  }, [allSelected, visibleSongs]);

  const exitSelectionMode = useCallback(() => {
    if (batchRunningRef.current) return;
    setSelectionMode(false);
    setSelectedKeys(new Set());
  }, []);

  const enterSelectionMode = useCallback((song: MusicInfo) => {
    hapticLight();
    setSelectionMode(true);
    setSelectedKeys(new Set([buildSongKey(song)]));
  }, []);

  const runPlayback = useCallback(async (action: () => Promise<void>) => {
    setPlaybackError(null);
    const result = await runPlaybackUiAction(action);
    if (!result.ok) {
      setPlaybackError(result.message);
      return;
    }
  }, []);

  const handlePlay = useCallback(async (_song: MusicInfo, index: number) => {
    if (selectionMode) {
      const target = visibleSongs[index];
      if (target) toggleSelectSong(target);
      return;
    }
    await runPlayback(() => playQueue(visibleSongs, index));
  }, [selectionMode, visibleSongs, toggleSelectSong, runPlayback]);

  const handleRemoveSong = useCallback((song: MusicInfo) => {
    if (!playlist) return;
    void removeSongFromLocalPlaylist(playlist.id, song).catch((error) => {
      Alert.alert("移除失败", error instanceof Error ? error.message : String(error));
    });
  }, [playlist, removeSongFromLocalPlaylist]);

  const detailActions = buildPlaylistDetailActions(visibleSongs.length);
  const currentSongIndex = playlist ? findPlaylistCurrentSongIndex(visibleSongs, currentSong) : -1;
  const currentSongInAllIndex = playlist ? findPlaylistCurrentSongIndex(songs, currentSong) : -1;

  if (!playlist) {
    return (
      <ScreenScaffold>
        <FloatingDetailHeader title="歌单" onBack={onBack} />
        <View style={styles.missingState}>
          <EmptyState
            icon={ListMusic}
            title="本地歌单不存在"
            description="歌单可能已被删除，返回曲库查看其他歌单。"
          />
        </View>
      </ScreenScaffold>
    );
  }

  // 封面智能解析：无显式封面时自动回退取第一首歌曲的封面
  const coverUrl = resolveLocalPlaylistCover(playlist);

  const handlePlayAll = async () => {
    if (visibleSongs.length === 0) return;
    await runPlayback(() => playQueue(visibleSongs, 0));
  };

  const handleLocateCurrentSong = () => {
    if (currentSongIndex >= 0) {
      pendingLocateIndexRef.current = null;
      setLocatedSongIndex(currentSongIndex);
      listRef.current?.scrollToIndex({ index: currentSongIndex, animated: true, viewPosition: 0 });
      return;
    }
    if (currentSongInAllIndex >= 0 && trimmedQuery) {
      pendingLocateIndexRef.current = currentSongInAllIndex;
      setFilterQuery("");
    }
  };

  const handleDeletePlaylist = () => {
    Alert.alert("删除本地歌单", `确定删除「${playlist.name}」吗？`, [
      { text: "取消", style: "cancel" },
      {
        text: "删除",
        style: "destructive",
        onPress: () => {
          void deleteLocalPlaylist(playlist.id)
            .then(onBack)
            .catch((error) =>
              Alert.alert("删除失败", error instanceof Error ? error.message : String(error)),
            );
        },
      },
    ]);
  };

  // 批量操作处理
  const handleBatchPlayNext = () => {
    if (selectedSongs.length === 0) return;
    queueSongsToPlayNext(selectedSongs);
    Alert.alert("已设置下一首", `已将 ${selectedSongs.length} 首歌曲设为下一首播放`);
    exitSelectionMode();
  };

  const handleBatchRemove = () => {
    if (selectedSongs.length === 0) return;
    Alert.alert(
      "移除歌曲",
      `确定从歌单「${playlist.name}」中移除选中的 ${selectedSongs.length} 首歌曲吗？`,
      [
        { text: "取消", style: "cancel" },
        {
          text: "移除",
          style: "destructive",
          onPress: () => {
            void removeSongsFromLocalPlaylist(playlist.id, selectedSongs)
              .then(() => {
                exitSelectionMode();
              })
              .catch((error) => {
                Alert.alert("移除失败", error instanceof Error ? error.message : String(error));
              });
          },
        },
      ],
    );
  };

  const handleBatchDownload = async (quality: DownloadQuality) => {
    if (batchRunningRef.current || selectedSongs.length === 0) return;
    batchRunningRef.current = true;
    setBatchBusy(true);
    const targets = [...selectedSongs];
    const counts: Record<DownloadSongResult["status"], number> = {
      completed: 0,
      skipped: 0,
      inProgress: 0,
      cancelled: 0,
      failed: 0,
    };
    const failures: string[] = [];
    setPendingQuality(quality);
    setBatchDownloadProgress({ processed: 0, total: targets.length });

    try {
      for (let index = 0; index < targets.length; index += 1) {
        if (!mountedRef.current) return;
        const song = targets[index]!;
        const result = await downloadSong(song, quality);
        if (!mountedRef.current) return;
        counts[result.status] += 1;
        if (result.status === "failed") failures.push(song.name);
        if (mountedRef.current) {
          setBatchDownloadProgress({ processed: index + 1, total: targets.length });
        }
      }
    } finally {
      batchRunningRef.current = false;
      if (mountedRef.current) setBatchBusy(false);
    }

    if (!mountedRef.current) return;
    setPendingQuality(null);
    setBatchDownloadProgress(null);
    setDownloadVisible(false);
    exitSelectionMode();

    const summary = [
      `成功 ${counts.completed} 首`,
      `已下载跳过 ${counts.skipped} 首`,
      `下载中 ${counts.inProgress} 首`,
      `已取消 ${counts.cancelled} 首`,
      `失败 ${counts.failed} 首`,
    ];
    if (failures.length > 0) {
      const preview = failures.slice(0, 5).join("、");
      const suffix = failures.length > 5 ? ` 等 ${failures.length} 首` : "";
      summary.push(`失败歌曲：${preview}${suffix}`);
    }
    Alert.alert("批量下载结果", summary.join("\n"));
  };

  return (
    <ScreenScaffold>
      <FloatingDetailHeader title={playlist.name} onBack={onBack} reveal={headerReveal} />
      <SongList
        virtualized
        onScroll={handleScroll}
        scrollEventThrottle={16}
        listRef={listRef}
        songs={visibleSongs}
        onPlay={handlePlay}
        onDelete={handleRemoveSong}
        onLongPressSong={enterSelectionMode}
        highlightedIndex={locatedSongIndex ?? (currentSongIndex >= 0 ? currentSongIndex : null)}
        hideSourceTag
        selectionMode={selectionMode}
        selectedKeys={selectedKeys}
        onToggleSelection={toggleSelectSong}
        contentContainerStyle={selectionMode ? styles.selectionScrollContent : styles.listContent}
        ListHeaderComponent={
          <>
            <PlaybackErrorState
              message={playbackError}
              onDismiss={() => setPlaybackError(null)}
            />
            <DetailHero
              actionsFullBleed
              imageUrl={coverUrl}
              title={playlist.name}
              subtitle={playlist.description}
              metadata={[`${songs.length} 首歌曲`]}
              actions={
                <View style={styles.heroActions}>
                  <ActionButton
                    grow
                    variant="brand"
                    label={detailActions.playAllLabel}
                    onPress={() => void handlePlayAll()}
                  />
                  <ActionButton
                    grow
                    variant="secondary"
                    label="定位"
                    disabled={currentSongInAllIndex < 0}
                    onPress={handleLocateCurrentSong}
                  />
                  <ActionButton
                    grow
                    variant="danger"
                    label="删除"
                    onPress={handleDeletePlaylist}
                  />
                </View>
              }
            />

            <View style={styles.songSection}>
              <SectionHeader
                title="歌曲"
                description={trimmedQuery ? `匹配 ${visibleSongs.length} / ${songs.length} 首` : `${songs.length} 首`}
                action={
                  visibleSongs.length > 0 && !selectionMode ? (
                    <Touchable
                      style={[
                        styles.selectButton,
                        {
                          backgroundColor: withAlpha(palette.primaryInk, 0.08),
                          borderColor: withAlpha(palette.primaryInk, 0.2),
                        },
                      ]}
                      onPress={() => {
                        hapticLight();
                        setSelectionMode(true);
                      }}
                      activeScale={0.96}
                      hitSlop={9}
                      accessibilityRole="button"
                      accessibilityLabel="批量选择歌曲"
                    >
                      <SquareCheckBig size={14} color={palette.primaryInk} />
                      <Text style={[styles.selectButtonText, { color: palette.primaryInk }]}>多选</Text>
                    </Touchable>
                  ) : undefined
                }
              />
              {songs.length > 0 ? (
                <View style={[styles.filterBar, { backgroundColor: palette.surface, borderColor: palette.border }]}>
                  <Search size={15} color={palette.textMuted} />
                  <TextInput
                    style={[styles.filterInput, { color: palette.text }]}
                    value={filterQuery}
                    onChangeText={setFilterQuery}
                    placeholder="搜索歌单内歌曲、歌手或专辑"
                    placeholderTextColor={palette.textMuted}
                    accessibilityLabel="筛选本地歌单歌曲"
                    returnKeyType="search"
                  />
                  {filterQuery.length > 0 ? (
                    <Pressable
                      onPress={() => setFilterQuery("")}
                      hitSlop={10}
                      accessibilityRole="button"
                      accessibilityLabel="清空本地歌单筛选"
                    >
                      <X size={15} color={palette.textMuted} />
                    </Pressable>
                  ) : null}
                </View>
              ) : null}
            </View>
          </>
        }
        ListFooterComponent={
          <>
            {visibleSongs.length > 0 ? null : songs.length > 0 && trimmedQuery ? (
              <EmptyState
                icon={Search}
                title="没有匹配的歌曲"
                description="换个关键词试试，或清空筛选条件。"
              />
            ) : (
              <EmptyState
                title="还没有歌曲"
                description="在歌曲列表或播放页点击「添加到歌单」即可收藏到这里。"
              />
            )}
            {/* 选择模式下让出底部工具栏的高度 —— 同 PlaylistDetailScreen，
                必须用 ListFooterComponent：getItemLayout 不把 paddingBottom 计入 contentSize。 */}
            {selectionMode ? <View style={{ height: batchToolbarReservedHeight(currentSong ? 0 : insets.bottom) }} /> : null}
          </>
        }
      />

      {selectionMode ? (
        <BatchActionBar
          style={batchToolbarPositionStyle()}
          applyBottomInset={!currentSong}
          headerText={
            batchDownloadProgress
              ? `已处理 ${batchDownloadProgress.processed}/${batchDownloadProgress.total}`
              : `已选 ${selectedSongs.length} 首`
          }
          selectAllLabel="全选"
          allSelected={allSelected}
          onToggleSelectAll={toggleSelectAll}
          onExit={exitSelectionMode}
          busy={batchBusy}
          actions={[
            {
              key: "next",
              label: "下一首",
              icon: <ListStart />,
              disabled: selectedSongs.length === 0,
              onPress: handleBatchPlayNext,
            },
            {
              key: "playlist",
              label: "收藏",
              icon: <FolderPlus />,
              disabled: selectedSongs.length === 0,
              onPress: () => setAddToPlaylistVisible(true),
            },
            {
              key: "remove",
              label: "移除",
              icon: <Trash2 />,
              disabled: selectedSongs.length === 0,
              onPress: handleBatchRemove,
            },
            {
              key: "download",
              label: "下载",
              icon: <Download />,
              disabled: selectedSongs.length === 0,
              onPress: () => setDownloadVisible(true),
            },
          ]}
        />
      ) : null}

      {/* 批量收藏到其他歌单弹窗 */}
      <AddToLocalPlaylistModal
        visible={addToPlaylistVisible}
        songs={selectedSongs}
        onClose={() => setAddToPlaylistVisible(false)}
      />

      {/* 批量下载音质弹窗 */}
      <DownloadQualityModal
        visible={downloadVisible}
        song={null}
        summaryText={`已选择 ${selectedSongs.length} 首歌曲`}
        progressText={
          batchDownloadProgress
            ? `已处理 ${batchDownloadProgress.processed}/${batchDownloadProgress.total}`
            : null
        }
        pendingQuality={pendingQuality}
        onClose={() => { if (!batchRunningRef.current) setDownloadVisible(false); }}
        onDownload={handleBatchDownload}
      />
    </ScreenScaffold>
  );
}

const styles = StyleSheet.create({
  missingState: {
    flex: 1,
    justifyContent: "center",
    padding: 20,
  },
  heroActions: {
    flexGrow: 1,
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.xs,
  },
  songSection: {
    gap: spacing.s,
    marginBottom: spacing.xs,
  },
  filterBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    minHeight: 40,
    paddingHorizontal: spacing.s,
    borderRadius: radius.md,
    borderWidth: 1,
  },
  filterInput: {
    flex: 1,
    minHeight: 36,
    paddingVertical: 6,
    fontSize: typography.body,
  },
  selectButton: {
    height: 30,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    paddingHorizontal: 10,
    borderRadius: 15,
    borderWidth: 1,
  },
  selectButtonText: {
    fontSize: typography.caption,
    fontWeight: "600",
  },
  selectionScrollContent: {
    paddingHorizontal: layout.pagePadding,
    paddingTop: layout.headerHeight,
  },
  listContent: {
    paddingHorizontal: layout.pagePadding,
    paddingTop: layout.headerHeight,
    paddingBottom: spacing.l,
  },
});
