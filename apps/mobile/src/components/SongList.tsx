import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { View, Text, StyleSheet, ActivityIndicator, Alert, InteractionManager, useWindowDimensions, FlatList, type StyleProp, type ViewStyle, type RefreshControlProps, type NativeSyntheticEvent, type NativeScrollEvent } from "react-native";
import type { MusicInfo } from "@lx/core";
import { buildSongKey, getSongVariants } from "@lx/core";
import { AudioLines, CheckCircle2, Circle, Ellipsis, Heart, Music2 } from "lucide-react-native";
import { CachedImage } from "./CachedImage";
import { DownloadQualityModal } from "./DownloadQualityModal";
import { AddToLocalPlaylistModal } from "./AddToLocalPlaylistModal";
import { ActionMenuSheet, type ActionMenuAnchor, type ActionMenuItem } from "./ActionMenuSheet";
import { afterModalDismiss } from "@/utils/modalSequence";
import { VariantPickerSheet } from "./VariantPickerSheet";
import { IconButton } from "./IconButton";
import { Touchable } from "./Touchable";
import { useFavoritesStore } from "@/stores/favoritesStore";
import { useDownloadStore, type DownloadQuality } from "@/stores/downloadStore";
import { usePlayerStore } from "@/stores/playerStore";
import { queueSongToPlayNext } from "@/services/playerService";
import { getResolvedTheme, getThemePalette, useThemeStore } from "@/stores/themeStore";
import { shareMusic } from "@/services/shareMusicService";
import { logger } from "@/services/logger";
import { getCachedWySongMvId, resolveWySongMvId } from "@/services/wyMvService";
import { showToast } from "@/components/ui/Toast";
import { hapticLight } from "@/services/hapticService";
import {
  selectDownloadProgress,
  selectDownloadStatus,
} from "@/services/downloadRecordSelectors";
import { getLastSelectQuality, saveLastSelectQuality } from "@/services/downloadService";
import {
  buildSongListMetadata,
  shouldPromptDownloadQuality,
  shouldShowSongListDownloadAction,
} from "@/services/songListMetadataModel";
import { buildSongQueueActionLabels } from "@/services/songQueueActions";
import { spacing, radius, typography, layout } from "@/theme/tokens";
import { openMvPlayerScreen } from "@/navigation/navigationRef";

export interface SongListProps {
  songs: MusicInfo[];
  onPlay: (song: MusicInfo, index: number) => void;
  emptyText?: string;
  getExtraMetadata?: (song: MusicInfo, index: number) => string | undefined;
  /** 可选：向行尾「更多」菜单追加条目（云盘删除等场景） */
  getExtraMenuItems?: (song: MusicInfo) => ActionMenuItem[];
  /** 可选：每行末尾显示删除按钮（用于下载页等管理场景） */
  onDelete?: (song: MusicInfo, index: number) => void;
  highlightedIndex?: number | null;
  /** 可选：隐藏每行的来源小标签。详情页里所有歌曲同源，逐行显示来源是噪声 */
  hideSourceTag?: boolean;
  /** 是否显示封面图。false 时显示序号/播放中图标 */
  showCover?: boolean;
  showLikeAction?: boolean;
  showMoreAction?: boolean;
  isSongPressable?: (song: MusicInfo, index: number) => boolean;
  onLongPressSong?: (song: MusicInfo, index: number) => void;
  selectionMode?: boolean;
  selectedKeys?: ReadonlySet<string>;
  onToggleSelection?: (song: MusicInfo, index: number) => void;
  onPlayMv?: (song: MusicInfo) => void;
  /** 虚拟化渲染（FlatList）：长列表的独立宿主屏使用。默认 false 走增量挂载（嵌在 ScrollView 里的短列表宿主） */
  virtualized?: boolean;
  /** virtualized：列表头（详情页头部内容，随列表滚动、空态时仍然可见） */
  ListHeaderComponent?: React.ComponentType<unknown> | React.ReactElement | null;
  /** virtualized：列表尾（如空态卡片、相关内容区） */
  ListFooterComponent?: React.ComponentType<unknown> | React.ReactElement | null;
  /** virtualized：内容容器样式（页面左右 padding 等） */
  contentContainerStyle?: StyleProp<ViewStyle>;
  /** virtualized：暴露 FlatList 实例（scrollToIndex 定位歌曲等） */
  listRef?: React.MutableRefObject<FlatList<MusicInfo> | null>;
  /** virtualized：触底回调（分页加载） */
  onEndReached?: () => void;
  /** virtualized：下拉刷新控件 */
  refreshControl?: React.ReactElement<RefreshControlProps>;
  /**
   * virtualized:首次渲染时直接定位到的行索引(与 getItemLayout 配合,首帧即落位、
   * 无滚动动画)。用于打开详情页时直接显示当前播放曲。当前曲不在列表传 undefined。
   * 注意:仅在列表首次挂载时生效,后续数据变化不会触发二次滚动。
   */
  initialScrollIndex?: number;
  /** virtualized：滚动事件（详情页吸顶头部用） */
  onScroll?: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
  scrollEventThrottle?: number;
}

/**
 * 增量挂载参数（legacy 路径）：
 * SongList 默认嵌在各屏的 ScrollView 里（首页预览/搜索/FM/每日推荐等短列表），
 * 换 FlatList 会触发 VirtualizedList 嵌套失效。因此 legacy 用「首屏少量 + 交互
 * 空闲后分批挂载」消除冷打开的同步渲染卡顿；行组件 memo + 稳定回调保证挂载完成后
 * 的切歌/选择等更新只重渲染受影响的行。
 *
 * virtualized 路径（FlatList）：长列表详情页（歌单/专辑/歌手/收藏/本地曲库）
 * 以 SongList 本体作为滚动容器，头部内容经 ListHeaderComponent 随列表滚动——
 * 只有可视区行在树上，几千首的歌单滚动也保持跟手。
 */
const INITIAL_MOUNT_COUNT = 60;
// 一批是一次同步 setMountedCount：100 行会顶出一个 100+ms 的长帧，千首列表
// 快速滚动时表现为周期性顿挫；25 行把单帧控制在 ~16ms 量级。
const MOUNT_BATCH_SIZE = 25;

const SOURCE_LABELS: Record<string, string> = {
  wy: "网易云",
  tx: "QQ音乐",
  local: "本地",
};

export function SongList({
  songs,
  onPlay,
  emptyText,
  getExtraMetadata,
  getExtraMenuItems,
  onDelete,
  highlightedIndex,
  hideSourceTag = false,
  showCover = true,
  showLikeAction = true,
  showMoreAction = true,
  isSongPressable,
  onLongPressSong,
  selectionMode = false,
  selectedKeys,
  onToggleSelection,
  onPlayMv,
  virtualized = false,
  ListHeaderComponent,
  ListFooterComponent,
  contentContainerStyle,
  listRef,
  onEndReached,
  refreshControl,
  initialScrollIndex,
  onScroll,
  scrollEventThrottle,
}: SongListProps) {
  const mode = useThemeStore((state) => state.mode);
  const systemTheme = useThemeStore((state) => state.systemTheme);
  const accentColor = useThemeStore((state) => state.accentColor);
  const palette = getThemePalette(getResolvedTheme(mode, systemTheme), accentColor);
  const { width } = useWindowDimensions();
  const showDuration = width >= 380;
  const downloadSong = useDownloadStore((state) => state.downloadSong);
  const currentSong = usePlayerStore((state) => state.currentSong);

  // 三个操作弹窗提升到列表根部作为单例，避免每行都实例化 Modal 组件树。
  const [actionSong, setActionSong] = useState<MusicInfo | null>(null);
  // 「其他版本」面板同样单例化：只对携带跨源变体的歌曲开放入口
  const [variantPickerSong, setVariantPickerSong] = useState<MusicInfo | null>(null);
  const [menuAnchor, setMenuAnchor] = useState<ActionMenuAnchor | null>(null);
  const [menuVisible, setMenuVisible] = useState(false);
  const [resolvedMvEntry, setResolvedMvEntry] = useState<{
    songId: string;
    mvId: string | null;
  } | null>(null);
  const [addToPlaylistVisible, setAddToPlaylistVisible] = useState(false);
  const [qualityModalVisible, setQualityModalVisible] = useState(false);
  const [pendingQuality, setPendingQuality] = useState<DownloadQuality | null>(null);
  const [downloading, setDownloading] = useState(false);
  // 上次选择的下载音质
  const [defaultQuality, setDefaultQuality] = useState<DownloadQuality | null>(null);

  // virtualized：ListHeaderComponent 实际渲染高度，用于 getItemLayout 修正 scrollToIndex 定位。
  // 头部（Hero + 简介/分区头）默认 0，onLayout 后更新；描述区展开/收起等高度变化会再次触发更新。
  const [headerHeight, setHeaderHeight] = useState(0);

  // 仅短列表的 legacy 宿主需要分批挂载；虚拟列表由 FlatList 控制窗口。
  const [mountedCount, setMountedCount] = useState(INITIAL_MOUNT_COUNT);
  useEffect(() => {
    if (!virtualized) setMountedCount(INITIAL_MOUNT_COUNT);
  }, [songs, virtualized]);
  useEffect(() => {
    if (virtualized || mountedCount >= songs.length) return;
    const task = InteractionManager.runAfterInteractions(() => {
      setMountedCount((count) => Math.min(count + MOUNT_BATCH_SIZE, songs.length));
    });
    return () => task.cancel();
  }, [mountedCount, songs.length, virtualized]);

  // 稳定行键：唯一曲目直接使用 source:id（增删其他行时不破坏单元格复用），
  // 同歌重复出现时按出现序号追加后缀保证唯一性。
  const songKeys = useMemo(() => {
    const counts = new Map<string, number>();
    const keys: string[] = new Array(songs.length);
    for (let i = 0; i < songs.length; i += 1) {
      const base = buildSongKey(songs[i]!);
      const seen = counts.get(base) ?? 0;
      counts.set(base, seen + 1);
      keys[i] = seen === 0 ? base : `${base}#${seen}`;
    }
    return keys;
  }, [songs]);

  // ---- 稳定回调：让 memo 行组件在父级重渲染（切歌/选择）时真正跳过 ----
  const handleRowPress = useCallback(
    (song: MusicInfo, index: number) => {
      if (selectionMode) onToggleSelection?.(song, index);
      else onPlay(song, index);
    },
    [selectionMode, onPlay, onToggleSelection],
  );
  const handleRowLongPress = useCallback(
    (song: MusicInfo, index: number) => {
      if (!selectionMode && onLongPressSong) onLongPressSong(song, index);
    },
    [selectionMode, onLongPressSong],
  );
  const handleRowDelete = useCallback(
    (song: MusicInfo, index: number) => onDelete?.(song, index),
    [onDelete],
  );
  const handleOpenMenu = useCallback(
    (song: MusicInfo, anchor: ActionMenuAnchor) => {
      setActionSong(song);
      setMenuAnchor(anchor);
      setMenuVisible(true);
    },
    [],
  );
  const openAddToPlaylist = useCallback((song: MusicInfo) => {
    setActionSong(song);
    setAddToPlaylistVisible(true);
  }, []);
  const openDownload = useCallback((song: MusicInfo) => {
    setActionSong(song);
    // 云盘曲没有档位可选：直接下载原文件，不弹音质选择。
    if (!shouldPromptDownloadQuality(song)) {
      void (async () => {
        try {
          const result = await useDownloadStore.getState().downloadSong(song);
          if (result.status === "failed") {
            Alert.alert("下载失败", result.error ?? "下载失败");
          }
        } catch (error) {
          Alert.alert("下载失败", error instanceof Error ? error.message : String(error));
        }
      })();
      return;
    }
    // 记住上次选择的音质，异步读取后回填为默认选中
    void getLastSelectQuality().then((last) => {
      if (last) setDefaultQuality(last);
    });
    setQualityModalVisible(true);
  }, []);

  // ── virtualized 路径：FlatList 虚拟化，SongList 本体即滚动容器 ──
  // （钩子声明在 legacy 空态早退之前，保证两条路径 hook 顺序一致）
  const flatListRef = useRef<FlatList<MusicInfo> | null>(null);
  // onScrollToIndexFailed 的补偿重试定时器：卸载时清理，避免悬挂回调
  const scrollRetryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (scrollRetryTimer.current) {
      clearTimeout(scrollRetryTimer.current);
      scrollRetryTimer.current = null;
    }
  }, []);
  const renderSongRow = useCallback(
    ({ item: song, index }: { item: MusicInfo; index: number }) => {
      const key = buildSongKey(song);
      return (
        <SongItem
          index={index}
          song={song}
          onRowPress={handleRowPress}
          onRowLongPress={handleRowLongPress}
          onRowDelete={onDelete ? handleRowDelete : undefined}
          onOpenMenu={handleOpenMenu}
          getExtraMetadata={getExtraMetadata}
          pressable={selectionMode || (isSongPressable?.(song, index) ?? true)}
          isPlaying={currentSong?.source === song.source && currentSong?.id === song.id}
          showCover={showCover}
          highlighted={highlightedIndex === index}
          hideSourceTag={hideSourceTag}
          selectionMode={selectionMode}
          selected={selectedKeys?.has(key) ?? false}
          showLikeAction={showLikeAction}
          showMoreAction={showMoreAction}
          showDuration={showDuration}
        />
      );
    },
    [
      handleRowPress,
      handleRowLongPress,
      handleRowDelete,
      handleOpenMenu,
      getExtraMetadata,
      selectionMode,
      isSongPressable,
      currentSong,
      showCover,
      highlightedIndex,
      hideSourceTag,
      selectedKeys,
      showLikeAction,
      showMoreAction,
      showDuration,
      onDelete,
    ],
  );

  // 首帧 header 还没 onLayout，getItemLayout 的 offset 会少算整个头部高度；
  // initialScrollIndex 一旦此刻生效就永久偏一段。等 headerHeight 就绪后再补一次定位。
  const hasListHeader = Boolean(ListHeaderComponent);
  const pendingInitialScrollRef = useRef<number | null>(
    hasListHeader && initialScrollIndex != null && initialScrollIndex > 0 ? initialScrollIndex : null,
  );
  useEffect(() => {
    if (!hasListHeader || headerHeight <= 0) return;
    const index = pendingInitialScrollRef.current;
    if (index == null) return;
    pendingInitialScrollRef.current = null;
    flatListRef.current?.scrollToIndex({ index, animated: false, viewPosition: 0 });
  }, [hasListHeader, headerHeight]);

  // 打开单曲更多菜单时，若网易云旧曲目缺少 mvId 则静默补查一次并缓存。
  const menuSong = menuVisible ? actionSong : null;
  const menuSongSource = menuSong?.source;
  const menuSongId = menuSong?.id;
  const menuSongMvId = menuSong?.mvId;
  useEffect(() => {
    if (!menuSong || menuSongSource !== "wy" || !menuSongId) return;
    const cached = getCachedWySongMvId({
      source: menuSongSource,
      id: menuSongId,
      mvId: menuSongMvId,
    });
    if (cached !== undefined) {
      setResolvedMvEntry(cached ? { songId: menuSongId, mvId: cached } : null);
      return;
    }
    let cancelled = false;
    void resolveWySongMvId({
      source: menuSongSource,
      id: menuSongId,
      mvId: menuSongMvId,
    })
      .then((mvId) => {
        if (!cancelled) {
          setResolvedMvEntry({ songId: menuSongId, mvId });
        }
      })
      .catch((error) => {
        if (!cancelled) {
          logger.warn("[SongList] 补查网易云歌曲 MV ID 失败", error);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [menuSong, menuSongSource, menuSongId, menuSongMvId]);

  // legacy（嵌 ScrollView）路径的空态提前返回；virtualized 路径的空态由
  // ListEmptyComponent 呈现，保证详情页头部（ListHeaderComponent）在空态下仍可见
  // （virtualized 的 useRef/useCallback 钩子必须全部在此早退之前执行，避免 hook 顺序违规）
  if (!virtualized && songs.length === 0) {
    return (
      <View style={styles.emptyContainer}>
        <Text style={[styles.emptyText, { color: palette.textMuted }]}>{emptyText || "暂无歌曲"}</Text>
      </View>
    );
  }

  const handleDownloadSelected = async (quality: DownloadQuality) => {
    if (!actionSong || downloading) return;
    setPendingQuality(quality);
    setDownloading(true);
    try {
      // 记住本次选择，下次默认选中
      void saveLastSelectQuality(quality);
      const result = await downloadSong(actionSong, quality);
      if (result.status === "completed" || result.status === "skipped") {
        setQualityModalVisible(false);
      } else if (result.status === "failed") {
        setQualityModalVisible(false);
        Alert.alert("下载失败", result.error ?? "下载失败");
      }
    } finally {
      setDownloading(false);
      setPendingQuality(null);
    }
  };

  const menuItems = (song: MusicInfo): ActionMenuItem[] => {
    const showDownloadAction = shouldShowSongListDownloadAction(song);
    const downloadStatus = useDownloadStore.getState();
    const status = selectDownloadStatus(downloadStatus, song);
    const progress = selectDownloadProgress(downloadStatus, song);
    const downloadLabel =
      status === "completed"
        ? "已下载"
        : status === "downloading"
        ? `${Math.round(progress * 100)}%`
        : status === "failed"
        ? "重试"
        : "下载";
    const items: ActionMenuItem[] = [
      { label: buildSongQueueActionLabels().playNextLabel, icon: "playNext", onPress: () => {
        queueSongToPlayNext(song);
        showToast("已设为下一首播放", { kind: "success" });
      } },
      // 这三个都会在菜单关闭的同帧挂载另一个 Modal；Android 上二级弹层会点不穿，
      // 必须等一级收完动画（与 QueueModal / ImmersiveMoreMenu 的处理一致）。
      { label: "收藏到歌单", icon: "playlist", onPress: () => afterModalDismiss(() => openAddToPlaylist(song)) },
    ];
    // 跨源变体存在时才给「其他版本」入口（无变体时该面板无从选择）
    if (getSongVariants(song).length > 0) {
      items.push({ label: "其他版本", icon: "variant", onPress: () => afterModalDismiss(() => setVariantPickerSong(song)) });
    }
    if (showDownloadAction) {
      items.push({
        label: downloadLabel,
        icon: "download",
        onPress: () => afterModalDismiss(() => openDownload(song)),
        disabled: status === "completed",
      });
    }
    const knownMvId = getCachedWySongMvId(song);
    const mvId =
      knownMvId ??
      (resolvedMvEntry && song.source === "wy" && resolvedMvEntry.songId === song.id
        ? resolvedMvEntry.mvId
        : null) ??
      undefined;
    if (mvId) {
      items.push({
        label: "播放 MV",
        icon: "mv",
        onPress: () => {
          if (onPlayMv) {
            onPlayMv(song.mvId ? song : { ...song, mvId });
            return;
          }
          openMvPlayerScreen({
            mvId,
            title: song.name,
            artist: song.singer,
            posterUrl: song.img || song.picUrl,
          });
        },
      });
    }
    items.push({ label: "分享", icon: "share", onPress: () => void shareMusic(song).catch(() => undefined) });
    if (getExtraMenuItems) items.push(...getExtraMenuItems(song));
    if (onDelete) {
      const songIndex = songs.indexOf(song);
      // indexOf 失败说明 songs 与 song 不再出自同一渲染闭包，此时删第 0 行会误删别的歌：
      // 显式提示并不执行，而不是兜底索引 0。
      items.push({
        label: "移除",
        icon: "delete",
        danger: true,
        onPress: () => {
          if (songIndex < 0) {
            showToast("移除失败：歌曲已不在当前列表中", { kind: "info" });
            return;
          }
          onDelete(song, songIndex);
        },
      });
    }
    return items;
  };

  if (virtualized) {
    return (
      <View style={[styles.virtualizedRoot]}>
        <FlatList
          ref={(node) => {
            flatListRef.current = node;
            if (listRef) listRef.current = node;
          }}
          data={songs}
          initialScrollIndex={hasListHeader && headerHeight <= 0 ? undefined : initialScrollIndex}
          getItemLayout={(_data, index) => ({
            length: layout.songRowMinHeight,
            offset: headerHeight + layout.songRowMinHeight * index,
            index,
          })}
          keyExtractor={(item, index) => songKeys[index] ?? `${item.source}-${item.id}-${index}`}
          renderItem={renderSongRow}
          keyboardShouldPersistTaps="handled"
          ListHeaderComponent={
            ListHeaderComponent ? (
              <View
                onLayout={(event) => {
                  const height = event.nativeEvent.layout.height;
                  setHeaderHeight((current) => (current === height ? current : height));
                }}
              >
                {typeof ListHeaderComponent === "function"
                  ? <ListHeaderComponent />
                  : ListHeaderComponent}
              </View>
            ) : null
          }
          ListFooterComponent={ListFooterComponent ?? null}
          ListEmptyComponent={
            emptyText ? (
              <View style={styles.emptyContainer}>
                <Text style={[styles.emptyText, { color: palette.textMuted }]}>{emptyText}</Text>
              </View>
            ) : null
          }
          contentContainerStyle={[styles.listContent, contentContainerStyle]}
          onEndReached={onEndReached}
          onEndReachedThreshold={0.5}
          onScroll={onScroll}
          scrollEventThrottle={scrollEventThrottle}
          refreshControl={refreshControl}
          initialNumToRender={12}
          maxToRenderPerBatch={24}
          windowSize={9}
          removeClippedSubviews
          onScrollToIndexFailed={(info) => {
            // 远端索引尚未测量时先按平均行高滚到估算位置，渲染后再精确对齐
            const offset = headerHeight + info.averageItemLength * info.index;
            flatListRef.current?.scrollToOffset({ offset, animated: true });
            if (scrollRetryTimer.current) clearTimeout(scrollRetryTimer.current);
            scrollRetryTimer.current = setTimeout(() => {
              scrollRetryTimer.current = null;
              flatListRef.current?.scrollToIndex({ index: info.index, animated: true, viewPosition: 0 });
            }, 60);
          }}
        />
        {/* 单例弹窗与 legacy 路径共用：菜单 / 加入歌单 / 下载音质 */}
        <ActionMenuSheet
          visible={menuVisible}
          song={actionSong}
          title={actionSong?.name ?? ""}
          items={actionSong ? menuItems(actionSong) : []}
          anchor={menuAnchor}
          onClose={() => {
            setMenuVisible(false);
            setMenuAnchor(null);
          }}
        />
        {actionSong ? (
          <AddToLocalPlaylistModal
            visible={addToPlaylistVisible}
            song={actionSong}
            onClose={() => setAddToPlaylistVisible(false)}
          />
        ) : null}
        <DownloadQualityModal
          visible={qualityModalVisible}
          song={actionSong}
          pendingQuality={pendingQuality}
          defaultQuality={defaultQuality}
          onClose={() => setQualityModalVisible(false)}
          onDownload={handleDownloadSelected}
        />
        {/* 单例弹窗：其他版本（跨源变体选择与本机首选） */}
        <VariantPickerSheet
          visible={variantPickerSong !== null}
          song={variantPickerSong}
          onClose={() => setVariantPickerSong(null)}
        />
      </View>
    );
  }

  return (
    <View style={styles.listContent}>
      {songs.slice(0, mountedCount).map((song, index) => {
        const key = buildSongKey(song);
        return (
          <SongItem
            key={songKeys[index] ?? `${song.source}-${song.id}-${index}`}
            index={index}
            song={song}
            onRowPress={handleRowPress}
            onRowLongPress={handleRowLongPress}
              onRowDelete={onDelete ? handleRowDelete : undefined}
            onOpenMenu={handleOpenMenu}
            getExtraMetadata={getExtraMetadata}
            pressable={selectionMode || (isSongPressable?.(song, index) ?? true)}
            isPlaying={currentSong?.source === song.source && currentSong?.id === song.id}
            showCover={showCover}
            highlighted={highlightedIndex === index}
            hideSourceTag={hideSourceTag}
            selectionMode={selectionMode}
            selected={selectedKeys?.has(key) ?? false}
            showLikeAction={showLikeAction}
            showMoreAction={showMoreAction}
            showDuration={showDuration}
          />
        );
      })}
      {mountedCount < songs.length ? (
        <View style={styles.mountingFooter}>
          <ActivityIndicator size="small" color={palette.primaryInk} />
          <Text style={[styles.mountingText, { color: palette.textSubtle }]}>
            正在载入 {mountedCount}/{songs.length} 首
          </Text>
        </View>
      ) : null}

      {/* 单例弹窗：菜单 */}
      <ActionMenuSheet
        visible={menuVisible}
        song={actionSong}
        title={actionSong?.name ?? ""}
        items={actionSong ? menuItems(actionSong) : []}
        anchor={menuAnchor}
        onClose={() => {
          setMenuVisible(false);
          setMenuAnchor(null);
        }}
      />
      {/* 单例弹窗：加入歌单 */}
      {actionSong ? (
        <AddToLocalPlaylistModal
          visible={addToPlaylistVisible}
          song={actionSong}
          onClose={() => setAddToPlaylistVisible(false)}
        />
      ) : null}
      {/* 单例弹窗：选择音质下载 */}
      <DownloadQualityModal
        visible={qualityModalVisible}
        song={actionSong}
        pendingQuality={pendingQuality}
        defaultQuality={defaultQuality}
        onClose={() => setQualityModalVisible(false)}
        onDownload={handleDownloadSelected}
      />
      {/* 单例弹窗：其他版本（跨源变体选择与本机首选） */}
      <VariantPickerSheet
        visible={variantPickerSong !== null}
        song={variantPickerSong}
        onClose={() => setVariantPickerSong(null)}
      />
    </View>
  );
}

interface SongItemProps {
  song: MusicInfo;
  index: number;
  /** 稳定回调（useCallback），避免父级重渲染击穿行组件 memo */
  onRowPress: (song: MusicInfo, index: number) => void;
  onRowLongPress?: (song: MusicInfo, index: number) => void;
  onRowDelete?: (song: MusicInfo, index: number) => void;
  /** 点击“更多”时打开列表根部的单一菜单弹窗（参数为点击点坐标，用于锚定菜单）。 */
  onOpenMenu?: (song: MusicInfo, anchor: ActionMenuAnchor) => void;
  /** 稳定的元数据取值函数，行内调用（保持 prop 引用稳定以配合 memo） */
  getExtraMetadata?: (song: MusicInfo, index: number) => string | undefined;
  pressable?: boolean;
  /** 是否为当前正在播放的歌曲（主色标题 + 浅色背景高亮） */
  isPlaying?: boolean;
  /** 当前播放行的强调方式：fill=浅色背景（默认），text=只给歌名主色加粗 */
  activeStyle?: "fill" | "text";
  /** false 时左侧显示序号/播放图标 */
  showCover?: boolean;
  /** 无封面时是否保留左侧序号列；false 时歌名直接顶到行首 */
  showIndexColumn?: boolean;
  /** 隐藏歌名下方的歌手/专辑/来源整行 */
  hideMeta?: boolean;
  highlighted?: boolean;
  hideSourceTag?: boolean;
  selectionMode?: boolean;
  selected?: boolean;
  showLikeAction?: boolean;
  showMoreAction?: boolean;
  showDuration?: boolean;
}

/** 同行连点防抖窗口：两次点击间隔小于该值视为误触双击。 */
const SONG_ROW_REPRESS_GUARD_MS = 600;

export const SongItem = memo(function SongItem({  song,
  index,
  onRowPress,
  onRowLongPress,
  onRowDelete,
  onOpenMenu,
  getExtraMetadata,
  pressable = true,
  isPlaying = false,
  activeStyle = "fill",
  showCover = true,
  showIndexColumn = true,
  hideMeta = false,
  highlighted,
  hideSourceTag,
  selectionMode = false,
  selected = false,
  showLikeAction = true,
  showMoreAction = true,
  showDuration = true,
}: SongItemProps) {
  const artwork = song.picUrl || song.img;
  const metadata = buildSongListMetadata(song);
  // 心形 = 本地收藏（对齐桌面端 favoritesStore）：不调用网易云接口，任意音源可收藏
  const isLiked = useFavoritesStore((state) => state.isFavorite(song));
  const toggleFavorite = useFavoritesStore((state) => state.toggleFavorite);
  const mode = useThemeStore((state) => state.mode);
  const systemTheme = useThemeStore((state) => state.systemTheme);
  const accentColor = useThemeStore((state) => state.accentColor);
  const palette = getThemePalette(getResolvedTheme(mode, systemTheme), accentColor);
  const suppressNextPressRef = useRef(false);
  const clearSuppressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 同行连点防抖：点歌在途（URL 解析/播放器加载）时快速双击会重复触发完整播放
  // 链路——同曲从头「重启」+ 双倍取链请求。600ms 内对同一行的再次点击忽略。
  const lastPressRef = useRef<{ key: string; at: number } | null>(null);

  const onPress = () => onRowPress(song, index);
  const onLongPress = onRowLongPress ? () => onRowLongPress(song, index) : undefined;

  useEffect(() => {
    return () => {
      if (clearSuppressTimerRef.current) clearTimeout(clearSuppressTimerRef.current);
    };
  }, []);

  const handlePressIn = () => {
    if (clearSuppressTimerRef.current) {
      clearTimeout(clearSuppressTimerRef.current);
      clearSuppressTimerRef.current = null;
    }
    suppressNextPressRef.current = false;
  };

  const handlePress = () => {
    if (suppressNextPressRef.current) {
      suppressNextPressRef.current = false;
      if (clearSuppressTimerRef.current) {
        clearTimeout(clearSuppressTimerRef.current);
        clearSuppressTimerRef.current = null;
      }
      return;
    }
    const pressKey = buildSongKey(song);
    const now = Date.now();
    if (lastPressRef.current && lastPressRef.current.key === pressKey && now - lastPressRef.current.at < SONG_ROW_REPRESS_GUARD_MS) {
      return;
    }
    lastPressRef.current = { key: pressKey, at: now };
    onPress();
  };

  const handleLongPress = () => {
    if (!onLongPress) return;
    suppressNextPressRef.current = true;
    hapticLight();
    onLongPress();
  };

  const handlePressOut = () => {
    if (!suppressNextPressRef.current) return;
    if (clearSuppressTimerRef.current) clearTimeout(clearSuppressTimerRef.current);
    clearSuppressTimerRef.current = setTimeout(() => {
      suppressNextPressRef.current = false;
      clearSuppressTimerRef.current = null;
    }, 0);
  };

  const handleLike = (e: any) => {
    e.stopPropagation();
    void toggleFavorite(song).catch((error) => {
      Alert.alert("收藏失败", error instanceof Error ? error.message : "无法保存收藏");
    });
  };

  const isSelectedRow = selectionMode && selected;
  const isActive = isPlaying || highlighted;
  // text 模式只强调歌名，整行底色由队列等列表宿主绘制。
  const activeBackground = isSelectedRow
    ? withAlpha(palette.primaryInk, 0.1)
    : isActive && activeStyle === "fill"
    ? withAlpha(palette.primaryInk, 0.08)
    : "transparent";
  const extraMetadata = getExtraMetadata?.(song, index);

  return (
    <Touchable
      style={[styles.item, { backgroundColor: activeBackground }]}
      activeScale={pressable ? 0.99 : 1}
      activeOpacity={pressable ? 0.92 : 1}
      onPressIn={pressable ? handlePressIn : undefined}
      onPressOut={pressable ? handlePressOut : undefined}
      onPress={pressable ? handlePress : undefined}
      onLongPress={pressable && onLongPress ? handleLongPress : undefined}
      disabled={!pressable}
      accessibilityRole={selectionMode ? "checkbox" : pressable ? "button" : undefined}
      accessibilityState={selectionMode ? { checked: selected } : pressable ? undefined : { disabled: true }}
      accessibilityLabel={selectionMode ? `${selected ? "取消选择" : "选择"}${song.name}` : undefined}
    >
      {selectionMode ? (
        <View style={styles.selectionIcon}>
          {selected ? (
            <CheckCircle2 size={22} color={palette.primaryInk} fill={withAlpha(palette.primaryInk, 0.2)} />
          ) : (
            <Circle size={22} color={palette.textSubtle} strokeWidth={1.5} />
          )}
        </View>
      ) : null}

      {showCover ? (
        <View style={styles.coverColumn}>
          {artwork ? (
            <CachedImage
              uri={artwork}
              style={styles.artwork}
              fallback={
                <View style={[styles.artwork, styles.artworkFallback, { backgroundColor: palette.surfaceStrong }]}>
                  <Music2 size={20} color={palette.primaryInk} />
                </View>
              }
            />
          ) : (
            <View style={[styles.artwork, styles.artworkFallback, { backgroundColor: palette.surfaceStrong }]}>
              <Music2 size={20} color={palette.primaryInk} />
            </View>
          )}
        </View>
      ) : !selectionMode && showIndexColumn ? (
        <View style={styles.indexColumn}>
          {isPlaying ? (
            <AudioLines size={16} color={palette.primaryInk} />
          ) : (
            <Text style={[styles.indexText, { color: isActive ? palette.primaryInk : palette.textSubtle }]}>
              {index + 1}
            </Text>
          )}
        </View>
      ) : null}

      <View style={styles.info}>
        <Text
          style={[
            styles.songName,
            { color: isActive ? palette.primaryInk : palette.text },
            isActive && activeStyle === "text" && styles.songNameActive,
          ]}
          numberOfLines={1}
          maxFontSizeMultiplier={1.3}
        >
          {song.name}
        </Text>
        {!hideMeta ? <View style={styles.meta}>
          {metadata.metaParts.map((part, partIndex) => (
            <React.Fragment key={`${part}-${partIndex}`}>
              {partIndex > 0 ? (
                <Text style={[styles.separator, { color: palette.textSubtle }]}>·</Text>
              ) : null}
              <Text
                style={[
                  styles.metaText,
                  { color: palette.textMuted },
                  partIndex === 0 && styles.metaTextPrimary,
                ]}
                numberOfLines={1}
              >
                {part}
              </Text>
            </React.Fragment>
          ))}
          {song.source && hideSourceTag === false && (
            <>
              <Text style={[styles.separator, { color: palette.textSubtle }]}>·</Text>
              <Text
                style={[
                  styles.source,
                  { color: palette.textMuted, backgroundColor: palette.surfaceStrong },
                ]}
              >
                {SOURCE_LABELS[song.source] || song.source}
              </Text>
            </>
          )}
        </View> : null}
        {!hideMeta && extraMetadata ? (
          <Text style={[styles.extraMetaText, { color: palette.textSubtle }]} numberOfLines={1}>
            {extraMetadata}
          </Text>
        ) : null}
      </View>
      {!selectionMode ? <View style={styles.actions}>
        {showDuration && metadata.durationLabel ? (
          <Text
            style={[styles.duration, { color: isActive ? palette.primaryInk : palette.textSubtle }]}
            numberOfLines={1}
          >
            {metadata.durationLabel}
          </Text>
        ) : null}
        {showLikeAction ? (
          <IconButton
            size="sm"
            tone={isLiked ? "danger" : "default"}
            selected={isLiked}
            onPress={handleLike}
            accessibilityLabel={isLiked ? "取消喜欢" : "喜欢"}
            render={({ size, color }) => (
              <Heart size={size} color={color} fill={isLiked ? color : "none"} />
            )}
          />
        ) : null}

        {showMoreAction && onOpenMenu ? (
          <IconButton
            size="sm"
            onPress={(e) => {
              e.stopPropagation();
              onOpenMenu(song, {
                x: e.nativeEvent?.pageX ?? 0,
                y: e.nativeEvent?.pageY ?? 0,
              });
            }}
            accessibilityLabel="更多操作"
            render={({ size, color }) => <Ellipsis size={size} color={color} />}
          />
        ) : null}
      </View> : null}
    </Touchable>
  );
});

/** 把 #rrggbb 转成带透明度的 rgba（用于播放中高亮背景） */
function withAlpha(hexColor: string, alpha: number): string {
  const match = /^#?([0-9a-f]{6})$/i.exec(hexColor.trim());
  if (!match) return hexColor;
  const [red, green, blue] = [0, 2, 4].map((offset) => parseInt(match[1].slice(offset, offset + 2), 16));
  return `rgba(${red}, ${green}, ${blue}, ${alpha})`;
}

const styles = StyleSheet.create({
  virtualizedRoot: {
    flex: 1,
  },
  listContent: {
    gap: 0,
  },
  emptyContainer: {
    paddingVertical: 40,
    alignItems: "center",
  },
  emptyText: {
    fontSize: typography.meta,
  },
  item: {
    minHeight: layout.songRowMinHeight,
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 6,
    paddingHorizontal: 2,
    // 无卡片边框/圆角/行间距，纯色行 + 播放高亮
  },
  selectionIcon: {
    width: 30,
    alignItems: "center",
    justifyContent: "center",
  },
  coverColumn: {
    width: 62,
    alignItems: "center",
    justifyContent: "center",
  },
  indexColumn: {
    width: 40,
    alignItems: "center",
    justifyContent: "center",
  },
  indexText: {
    fontSize: typography.caption,
    fontWeight: "400",
  },
  artwork: {
    width: 52,
    height: 52,
    borderRadius: radius.sm,
  },
  artworkFallback: {
    justifyContent: "center",
    alignItems: "center",
  },
  info: {
    flex: 1,
    minWidth: 96,
    justifyContent: "center",
    gap: 2,
    paddingRight: 2,
  },
  songName: {
    // 正文档是 15；14 是 2026-10 把 body 从 14 调到 15 时漏掉的一处，
    // 而它恰好是列表里最重要的那行字。
    fontSize: typography.body,
    fontWeight: "500",
  },
  songNameActive: {
    fontWeight: "700",
  },
  meta: {
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xxs,
  },
  metaText: {
    // 11px 在暖底 + 次要色上几乎不可读；caption(12) 是阶梯里最小的可读档
    fontSize: typography.caption,
    minWidth: 0,
    flexShrink: 1,
  },
  // 歌手与专辑紧凑排列（不再 flex:1 把专辑推到行尾）
  metaTextPrimary: {
    flexShrink: 1,
  },
  separator: {
    fontSize: typography.caption,
    flexShrink: 0,
  },
  source: {
    fontSize: typography.caption,
    paddingHorizontal: spacing.xs,
    paddingVertical: 2,
    borderRadius: radius.sm,
    flexShrink: 0,
  },
  extraMetaText: {
    fontSize: typography.caption,
  },
  actions: {
    flexShrink: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xxs,
  },
  duration: {
    width: 40,
    fontSize: typography.caption,
    textAlign: "right",
    marginLeft: 2,
  },
  mountingFooter: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.s,
    paddingVertical: spacing.m,
  },
  mountingText: {
    fontSize: typography.caption,
  },
});
