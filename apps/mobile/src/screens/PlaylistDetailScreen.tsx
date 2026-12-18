import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useFocusEffect } from "@react-navigation/native";
import { layout, radius, spacing, typography } from "@/theme/tokens";
import {
  Alert,
  FlatList,
  RefreshControl,
  StyleSheet,
  Text,
  TextInput,
  View,
  Pressable,
} from "react-native";
import { useHeaderReveal } from "@/hooks/useHeaderReveal";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { buildSongKey, canDeleteWyPlaylist, type MusicInfo } from "@lx/core";
import { Download, FolderPlus, ListStart, Music2, Search, SquareCheckBig, X } from "lucide-react-native";
import type { WyPlaylistInfo } from "@/services/wyPlaylistService";

import { getResolvedTheme, getThemePalette, useThemeStore } from "@/stores/themeStore";
import { usePlaylistStore } from "@/stores/playlistStore";
import { useAccountStore } from "@/stores/accountStore";
import { usePlayerStore } from "@/stores/playerStore";
import {
  useDownloadStore,
  type DownloadQuality,
  type DownloadSongResult,
} from "@/stores/downloadStore";
import { playQueue } from "@/services/playerService";
import { queueSongsToPlayNext } from "@/components/batchPlayNext";
import { runPlaybackUiAction } from "@/services/playbackUiAction";
import {
  buildPlaylistDetailActions,
  canRemoveSongsFromPlaylistDetail,
  findPlaylistCurrentSongIndex,
  shufflePlaylistSongs,
} from "@/services/playlistDetailActions";
import { Touchable } from "@/components/Touchable";
import { withAlpha } from "@/services/themePaletteModel";
import { hapticLight } from "@/services/hapticService";
import { PlaybackActionButtons } from "@/components/PlaybackActionButtons";
import { BatchActionBar, batchToolbarPositionStyle, batchToolbarReservedHeight } from "@/components/BatchActionBar";
import { SongList } from "@/components/SongList";
import { AddToLocalPlaylistModal } from "@/components/AddToLocalPlaylistModal";
import { DownloadQualityModal } from "@/components/DownloadQualityModal";
import { DetailHero } from "@/components/DetailHero";
import { ScreenScaffold } from "@/components/ScreenScaffold";
import { EmptyState, ErrorState } from "@/components/ScreenState";
import { PlaylistDetailSkeleton } from "@/components/PlaylistDetailSkeleton";
import { PlaybackErrorState } from "@/components/PlaybackErrorState";
import { SectionHeader } from "@/components/SectionHeader";
import { FloatingDetailHeader } from "@/components/FloatingDetailHeader";

interface PlaylistDetailScreenProps {
  playlist: WyPlaylistInfo;
  onBack: () => void;
  onNavigateToPlayer: () => void;
}

export function PlaylistDetailScreen({
  playlist,
  onBack,
  onNavigateToPlayer,
}: PlaylistDetailScreenProps) {
  const listRef = useRef<FlatList<MusicInfo> | null>(null);
  const { reveal: headerReveal, onScroll: handleScroll } = useHeaderReveal();
  const insets = useSafeAreaInsets();
  const mountedRef = useRef(true);
  // 批量下载同步锁：batchDownloadQuality 是异步 state，同帧双击都会通过 batchBusy 检查
  const batchRunningRef = useRef(false);
  const themeMode = useThemeStore((state) => state.mode);
  const systemTheme = useThemeStore((state) => state.systemTheme);
  const accentColor = useThemeStore((state) => state.accentColor);
  const palette = getThemePalette(getResolvedTheme(themeMode, systemTheme), accentColor);
  const [removingSongKey, setRemovingSongKey] = useState<string | null>(null);
  const [deletingPlaylist, setDeletingPlaylist] = useState(false);
  const deletingPlaylistRef = useRef(false);
  const playlistActionRef = useRef<object | null>(null);
  const [playbackError, setPlaybackError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [filterQuery, setFilterQuery] = useState("");
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [addToLocalVisible, setAddToLocalVisible] = useState(false);
  const [downloadModalVisible, setDownloadModalVisible] = useState(false);
  const [batchDownloadQuality, setBatchDownloadQuality] = useState<DownloadQuality | null>(null);
  const [batchDownloadProgress, setBatchDownloadProgress] = useState<{ processed: number; total: number } | null>(null);
  const currentPlaylistSongs = usePlaylistStore((state) => state.currentPlaylistSongs);
  const loading = usePlaylistStore((state) => state.loading);
  const error = usePlaylistStore((state) => state.error);
  const removeSongFromWyPlaylist = usePlaylistStore((state) => state.removeSongFromWyPlaylist);
  const fetchPlaylistDetail = usePlaylistStore(
    (state) => state.fetchPlaylistDetail
  );
  const deleteWyPlaylist = usePlaylistStore((state) => state.deleteWyPlaylist);
  // 网易云登录态：未登录时不渲染任何"写入云端歌单"的操作（收藏歌单 / 移除歌曲 / 删除歌单），
  // 本地收藏、下载、批量操作等本地能力不受影响。
  const isLoggedIn = useAccountStore((state) => state.isLoggedIn);
  const wyUser = useAccountStore((state) => state.user);
  const downloadSong = useDownloadStore((state) => state.downloadSong);

  useFocusEffect(useCallback(() => {
    playlistActionRef.current = { id: playlist.id, source: playlist.source, userId: wyUser?.userId };
    deletingPlaylistRef.current = false;
    setDeletingPlaylist(false);
    return () => { playlistActionRef.current = null; };
  }, [playlist.id, playlist.source, wyUser?.userId]));

  // "我喜欢"已改为本地收藏独立页（LikedSongsScreen），本页只服务真实歌单
  const songs = currentPlaylistSongs;
  const trimmedQuery = filterQuery.trim().toLowerCase();
  const visibleSongs = useMemo(() => {
    if (!trimmedQuery) return songs;
    return songs.filter((song) =>
      song.name.toLowerCase().includes(trimmedQuery)
      || song.singer.toLowerCase().includes(trimmedQuery)
      || (song.albumName ?? "").toLowerCase().includes(trimmedQuery),
    );
  }, [songs, trimmedQuery]);
  const displayPlaylist = playlist;
  const selectedSongs = useMemo(
    () => songs.filter((song) => selectedKeys.has(buildSongKey(song))),
    [selectedKeys, songs],
  );
  const allSelected = visibleSongs.length > 0 && visibleSongs.every((song) => selectedKeys.has(buildSongKey(song)));
  const batchBusy = batchDownloadQuality !== null;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    fetchPlaylistDetail(playlist.id, playlist.source, playlist);
    setFilterQuery("");
    setLocatedSongIndex(null);
    pendingLocateIndexRef.current = null;
    setSelectionMode(false);
    setSelectedKeys(new Set());
    // 切换歌单时重置本地收藏覆写，避免上一个歌单的覆写状态污染当前歌单
    setWySubscribeOverride(null);
  }, [playlist, fetchPlaylistDetail]);

  // 裁剪基准始终是全量歌单 songs，而非筛选结果 visibleSongs，避免筛选时丢弃已勾选歌曲。
  useEffect(() => {
    const availableKeys = new Set(songs.map(buildSongKey));
    setSelectedKeys((current) => {
      const next = new Set([...current].filter((key) => availableKeys.has(key)));
      if (next.size !== current.size) return next;
      return [...next].every((key) => current.has(key)) ? current : next;
    });
  }, [songs]);

  const runPlayback = useCallback(async (action: () => Promise<void>) => {
    setPlaybackError(null);
    const result = await runPlaybackUiAction(action);
    if (!result.ok) {
      setPlaybackError(result.message);
      return;
    }
  }, []);

  // useCallback：SongList 的 memo 行依赖 onPlay，引用不稳定会让全部行失去 memo 意义
  const handlePlay = useCallback(
    async (_song: MusicInfo, index: number) => {
      await runPlayback(() => playQueue(visibleSongs, index));
    },
    [visibleSongs, runPlayback],
  );

  // 下拉刷新：重新拉取歌单详情（对齐桌面端刷新按钮）。
  // 刷新期间保留列表不闪骨架屏（skeleton 仅首载显示），失败时展示错误态
  const handleRefreshPlaylist = useCallback(async () => {
    if (refreshing || loading) return;
    setRefreshing(true);
    try {
      await fetchPlaylistDetail(playlist.id, playlist.source, playlist);
    } finally {
      setRefreshing(false);
    }
  }, [fetchPlaylistDetail, playlist, refreshing, loading]);

  const handlePlayAll = async () => {
    if (visibleSongs.length === 0) return;
    await runPlayback(() => playQueue(visibleSongs, 0));
  };

  const handleShuffle = async () => {
    if (visibleSongs.length === 0) return;
    await runPlayback(() => playQueue(shufflePlaylistSongs(visibleSongs), 0));
  };

  const detailActions = buildPlaylistDetailActions(visibleSongs.length, {
    source: displayPlaylist.source,
  });
  // 移除歌曲 = 写回网易云云端歌单，需要账号：未登录时不展示删除入口（本地收藏/下载照旧）
  const canRemoveSongs = isLoggedIn && canRemoveSongsFromPlaylistDetail(displayPlaylist, wyUser?.userId);

  const toggleSelection = useCallback((song: MusicInfo) => {
    const key = buildSongKey(song);
    setSelectedKeys((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const enterSelectionMode = useCallback((song: MusicInfo) => {
    setSelectionMode(true);
    setSelectedKeys(new Set([buildSongKey(song)]));
  }, []);

  const exitSelectionMode = () => {
    if (batchBusy) return;
    setSelectionMode(false);
    setSelectedKeys(new Set());
    setAddToLocalVisible(false);
    setDownloadModalVisible(false);
  };

  const toggleSelectAll = () => {
    const visibleKeys = visibleSongs.map(buildSongKey);
    setSelectedKeys((current) => {
      const next = new Set(current);
      if (allSelected) {
        for (const key of visibleKeys) next.delete(key);
      } else {
        for (const key of visibleKeys) next.add(key);
      }
      return next;
    });
  };

  const handleBatchPlayNext = () => {
    if (selectedSongs.length === 0) return;
    queueSongsToPlayNext(selectedSongs);
    Alert.alert("已设置下一首", `${selectedSongs.length} 首歌曲设为稍后播放`);
  };

  const handleBatchDownload = async (quality: DownloadQuality) => {
    if (batchRunningRef.current || selectedSongs.length === 0) return;
    batchRunningRef.current = true;
    const targets = [...selectedSongs];
    const counts: Record<DownloadSongResult["status"], number> = {
      completed: 0,
      skipped: 0,
      inProgress: 0,
      cancelled: 0,
      failed: 0,
    };
    const failures: string[] = [];
    setBatchDownloadQuality(quality);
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
    }

    if (!mountedRef.current) return;
    setBatchDownloadQuality(null);
    setBatchDownloadProgress(null);
    setDownloadModalVisible(false);
    // 批量下载结束：直接重置选择状态退出选择模式（exitSelectionMode 依赖 batchBusy 闭包旧值会空转）
    setSelectionMode(false);
    setSelectedKeys(new Set());
    setAddToLocalVisible(false);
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

  const handleRemoveWySong = useCallback((song: MusicInfo) => {
    if (!canRemoveSongs || removingSongKey) return;
    Alert.alert("移除歌曲", `确定从「${displayPlaylist.name}」移除「${song.name}」吗？`, [
      { text: "取消", style: "cancel" },
      {
        text: "移除",
        style: "destructive",
        onPress: () => {
          const key = buildSongKey(song);
          setRemovingSongKey(key);
          removeSongFromWyPlaylist(displayPlaylist.id, song)
            .catch((err) => {
              Alert.alert("移除失败", err instanceof Error ? err.message : String(err));
            })
            .finally(() => setRemovingSongKey(null));
        },
      },
    ]);
  }, [canRemoveSongs, removingSongKey, displayPlaylist.id, displayPlaylist.name, removeSongFromWyPlaylist]);

  const coverUrl = displayPlaylist.coverImgUrl || displayPlaylist.picUrl;

  const currentSong = usePlayerStore((state) => state.currentSong);
  const currentSongIndex = findPlaylistCurrentSongIndex(visibleSongs, currentSong);
  const currentSongInAllIndex = findPlaylistCurrentSongIndex(songs, currentSong);
  const [locatedSongIndex, setLocatedSongIndex] = useState<number | null>(null);
  const pendingLocateIndexRef = useRef<number | null>(null);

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
    if (deletingPlaylistRef.current) return;
    const page = playlistActionRef.current;
    const isCurrentPage = () => page !== null && playlistActionRef.current === page;
    Alert.alert("删除歌单", `确定删除「${displayPlaylist.name}」吗？此操作无法撤销。`, [
      { text: "取消", style: "cancel" },
      {
        text: "删除",
        style: "destructive",
        onPress: () => {
          if (!isCurrentPage() || deletingPlaylistRef.current) return;
          deletingPlaylistRef.current = true;
          setDeletingPlaylist(true);
          deleteWyPlaylist(displayPlaylist.id)
            .then(() => { if (isCurrentPage()) onBack(); })
            .catch((error) => {
              if (isCurrentPage()) Alert.alert("删除失败", error instanceof Error ? error.message : String(error));
            })
            .finally(() => {
              if (!isCurrentPage()) return;
              deletingPlaylistRef.current = false;
              setDeletingPlaylist(false);
            });
        },
      },
    ]);
  };

  // 收藏/取消收藏网易云歌单（此前 store action 已实现但无 UI 入口）。
  // 仅对"非本人创建"的 wy 歌单开放；收藏状态以本地覆写为准（服务端成功后才切换）。
  const setWyPlaylistSubscribed = usePlaylistStore((state) => state.setWyPlaylistSubscribed);
  const [wySubscribeOverride, setWySubscribeOverride] = useState<boolean | null>(null);
  const [subscribingWyPlaylist, setSubscribingWyPlaylist] = useState(false);
  const isOwnWyPlaylist =
    displayPlaylist.source === "wy" &&
    displayPlaylist.creator?.userId != null &&
    displayPlaylist.creator.userId === wyUser?.userId;
  const canSubscribeWyPlaylist =
    isLoggedIn && displayPlaylist.source === "wy" && wyUser != null && !isOwnWyPlaylist;
  const canDeletePlaylist = isLoggedIn && displayPlaylist.source === "wy"
    && canDeleteWyPlaylist(displayPlaylist, wyUser?.userId);
  const isWyPlaylistSubscribed =
    wySubscribeOverride ?? displayPlaylist.subscribed === true;

  const handleToggleWySubscribe = () => {
    if (!wyUser || subscribingWyPlaylist) return;
    setSubscribingWyPlaylist(true);
    const nextSubscribed = !isWyPlaylistSubscribed;
    setWyPlaylistSubscribed(wyUser.userId, displayPlaylist, nextSubscribed)
      .then(() => setWySubscribeOverride(nextSubscribed))
      .catch((error) =>
        Alert.alert("操作失败", error instanceof Error ? error.message : String(error)),
      )
      .finally(() => setSubscribingWyPlaylist(false));
  };

  // 初次加载(数据未到)先整页骨架:确保 FlatList 首次挂载时数据已齐,
  // initialScrollIndex 才能首帧定位到当前播放曲(先挂空列表再塞数据会失效)
  if (loading && songs.length === 0 && !error) {
    return (
      <ScreenScaffold>
        <FloatingDetailHeader title="歌单" onBack={onBack} />
        <PlaylistDetailSkeleton />
      </ScreenScaffold>
    );
  }

  return (
    <ScreenScaffold>
      <FloatingDetailHeader
        title={displayPlaylist.name}
        onBack={onBack}
        reveal={headerReveal}
      />
      <SongList
        virtualized
        listRef={listRef}
        initialScrollIndex={currentSongIndex >= 0 ? currentSongIndex : undefined}
        songs={error ? [] : visibleSongs}
        onPlay={handlePlay}
        highlightedIndex={locatedSongIndex ?? (currentSongIndex >= 0 ? currentSongIndex : null)}
        onDelete={canRemoveSongs && !removingSongKey ? handleRemoveWySong : undefined}
        hideSourceTag
        onLongPressSong={enterSelectionMode}
        selectionMode={selectionMode}
        selectedKeys={selectedKeys}
        onToggleSelection={toggleSelection}
        contentContainerStyle={styles.listContent}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void handleRefreshPlaylist()}
            tintColor={palette.primary}
            colors={[palette.primary]}
            progressBackgroundColor={palette.surface}
          />
        }
        onScroll={handleScroll}
        scrollEventThrottle={16}
        ListHeaderComponent={
          <>
            <PlaybackErrorState
              message={playbackError}
              onDismiss={() => setPlaybackError(null)}
            />
            <DetailHero
              compact
              actionsFullBleed
              imageUrl={coverUrl}
              title={displayPlaylist.name}
              subtitle={displayPlaylist.desc}
              coverBadge={
                displayPlaylist.playCount && displayPlaylist.playCount > 0
                  ? formatPlayCount(displayPlaylist.playCount)
                  : undefined
              }
              actions={(!loading || refreshing) && !error ? (
                <PlaybackActionButtons
                  show={detailActions.show}
                  dense
                  playAllLabel={detailActions.playAllLabel}
                  shuffleLabel={detailActions.shuffleLabel}
                  locateLabel="定位"
                  canLocateCurrentSong={currentSongInAllIndex >= 0}
                  onPlayAll={() => void handlePlayAll()}
                  onShuffle={() => void handleShuffle()}
                  onLocate={handleLocateCurrentSong}
                  extraActions={[
                    ...(canSubscribeWyPlaylist ? [{
                      label: isWyPlaylistSubscribed ? "已收藏" : "收藏",
                      loading: subscribingWyPlaylist,
                      disabled: subscribingWyPlaylist,
                      onPress: handleToggleWySubscribe,
                    }] : []),
                    // 收藏歌单属于他人创建，"删除"只对自建歌单有意义；未登录时整项不渲染。
                    ...(canDeletePlaylist ? [{
                      label: "删除",
                      variant: "danger" as const,
                      loading: deletingPlaylist,
                      disabled: deletingPlaylist,
                      onPress: handleDeletePlaylist,
                    }] : []),
                  ]}
                />
              ) : undefined}
            />

            <View style={styles.section}>
              <SectionHeader
                title="歌曲"
                description={trimmedQuery ? `匹配 ${visibleSongs.length} / ${songs.length} 首` : `${songs.length} 首`}
                action={visibleSongs.length > 0 && !selectionMode ? (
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
                    hitSlop={7}
                    activeScale={0.96}
                    accessibilityRole="button"
                    accessibilityLabel="批量选择歌曲"
                  >
                    <SquareCheckBig size={14} color={palette.primaryInk} />
                    <Text style={[styles.selectButtonText, { color: palette.primaryInk }]}>多选</Text>
                  </Touchable>
                ) : undefined}
              />
              {songs.length > 0 && !error ? (
                <View style={[styles.filterBar, { backgroundColor: palette.surface, borderColor: palette.border }]}>
                  <Search size={15} color={palette.textMuted} />
                  <TextInput
                    style={[styles.filterInput, { color: palette.text }]}
                    value={filterQuery}
                    onChangeText={setFilterQuery}
                    placeholder="搜索歌单内歌曲、歌手或专辑"
                    placeholderTextColor={palette.textMuted}
                    accessibilityLabel="筛选歌单歌曲"
                    returnKeyType="search"
                  />
                  {filterQuery.length > 0 ? (
                    <Pressable
                      onPress={() => setFilterQuery("")}
                      hitSlop={10}
                      accessibilityRole="button"
                      accessibilityLabel="清空歌单筛选"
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
            {loading && !refreshing ? (
              <PlaylistDetailSkeleton />
            ) : error ? (
              <ErrorState
                message={error}
                onRetry={() => void fetchPlaylistDetail(playlist.id, playlist.source, playlist)}
              />
            ) : visibleSongs.length > 0 ? null : songs.length > 0 && trimmedQuery ? (
              <EmptyState icon={Search} title="没有匹配的歌曲" description="换个关键词试试，或清空筛选条件。" />
            ) : (
              <EmptyState icon={Music2} title="暂无歌曲" description="该歌单还没有收录歌曲，去首页逛逛其他歌单吧。" />
            )}
            {/*
              选择模式下让出底部工具栏的高度。必须用 ListFooterComponent 而不是
              contentContainerStyle 的 paddingBottom：列表用了 getItemLayout（按固定行高
              推算 offset），paddingBottom 不计入它推导的 contentSize，列表滚不到那段空白。
              工具栏高度跟着设备底部安全区变，写死数字在全面屏上会不够。
            */}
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
              key: "collect",
              label: "收藏",
              icon: <FolderPlus />,
              disabled: selectedSongs.length === 0,
              onPress: () => setAddToLocalVisible(true),
            },
            {
              key: "download",
              label: "下载",
              icon: <Download />,
              disabled: selectedSongs.length === 0,
              onPress: () => setDownloadModalVisible(true),
            },
          ]}
        />
      ) : null}
      <AddToLocalPlaylistModal
        visible={addToLocalVisible}
        songs={selectedSongs}
        onClose={() => setAddToLocalVisible(false)}
      />
      <DownloadQualityModal
        visible={downloadModalVisible}
        song={null}
        summaryText={`已选择 ${selectedSongs.length} 首歌曲`}
        progressText={batchDownloadProgress ? `已处理 ${batchDownloadProgress.processed}/${batchDownloadProgress.total}` : null}
        pendingQuality={batchDownloadQuality}
        onClose={() => {
          if (!batchBusy) {
            setDownloadModalVisible(false);
            setBatchDownloadProgress(null);
          }
        }}
        onDownload={(quality) => void handleBatchDownload(quality)}
      />
    </ScreenScaffold>
  );
}

function formatPlayCount(count: number): string {
  if (count >= 100000000) {
    return `${(count / 100000000).toFixed(1)}亿次`;
  }
  if (count >= 10000) {
    return `${(count / 10000).toFixed(1)}万次`;
  }
  return `${count}次`;
}

const styles = StyleSheet.create({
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
  // 对齐 ScreenScrollView 的页面内边距约定，并为 FloatingDetailHeader 预留顶部空间避免压盖封面
  listContent: {
    paddingHorizontal: layout.pagePadding,
    paddingTop: layout.headerHeight,
    paddingBottom: spacing.l,
  },
  section: {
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
});
