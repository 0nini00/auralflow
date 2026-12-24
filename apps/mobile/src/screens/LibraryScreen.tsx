import React, { useCallback, useState, useEffect } from "react";
import { StyleSheet, View, Alert } from "react-native";
import { layout, spacing } from "@/theme/tokens";
import type { MusicInfo } from "@lx/core";

import { useLocalMusicStore } from "@/stores/localMusicStore";
import { useDownloadStore } from "@/stores/downloadStore";
import { playQueue } from "@/services/playerService";
import { runPlaybackUiAction } from "@/services/playbackUiAction";
import { SongList } from "@/components/SongList";
import { DownloadList } from "@/components/DownloadList";
import { DownloadDirectoryRow } from "@/components/DownloadDirectoryRow";
import { ActionButton } from "@/components/ActionButton";
import { ScreenScaffold, ScreenScrollView } from "@/components/ScreenScaffold";
import { ErrorState } from "@/components/ScreenState";
import { SegmentedChips } from "@/components/SegmentedChips";
import { FavoritesSection } from "@/components/library/FavoritesSection";
import { PlaylistsSection } from "@/components/library/PlaylistsSection";
import { SongCollectionActions, SongCollectionHeader } from "@/components/library/SongCollectionControls";
import { useSongCollection } from "@/hooks/useSongCollection";
import { PlaybackErrorState } from "@/components/PlaybackErrorState";
import { useLibrarySectionStore, type LibrarySection } from "@/stores/librarySectionStore";

interface LibraryScreenProps {
  onNavigateToPlayer: () => void;
}

const LIBRARY_SEGMENTS: readonly { key: LibrarySection; label: string }[] = [
  { key: "playlists", label: "歌单" },
  { key: "favorites", label: "喜欢" },
  { key: "local", label: "本地" },
  { key: "downloads", label: "下载" },
] as const;

export function LibraryScreen({ onNavigateToPlayer }: LibraryScreenProps) {
  const section = useLibrarySectionStore((state) => state.section);
  const requestSection = useLibrarySectionStore((state) => state.requestSection);

  const localSongs = useLocalMusicStore((state) => state.localSongs);
  const localCollection = useSongCollection(localSongs);
  const visibleLocalSongs = localCollection.visibleSongs;
  const scanMusic = useLocalMusicStore((state) => state.scanMusic);
  const importLocalFiles = useLocalMusicStore((state) => state.importLocalFiles);
  const removeLocalSong = useLocalMusicStore((state) => state.removeLocalSong);
  const removeLocalSongs = useLocalMusicStore((state) => state.removeLocalSongs);
  const localLoading = useLocalMusicStore((state) => state.loading);
  const localError = useLocalMusicStore((state) => state.error);
  const scanProgress = useLocalMusicStore((state) => state.scanProgress);

  const downloadError = useDownloadStore((state) => state.error);
  const loadDownloads = useDownloadStore((state) => state.loadDownloads);
  // downloads/downloading 数组的进度订阅下沉到 LibraryDownloadsSection：
  // 下载期间每个进度 tick（约每 5%）都会 set 一次数组，
  // 在此整屏订阅会让曲库列表跟着反复 reconcile
  const [playbackError, setPlaybackError] = useState<string | null>(null);

  useEffect(() => {
    loadDownloads();
  }, [loadDownloads]);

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
      await runPlayback(() => playQueue(visibleLocalSongs, index));
    },
    [visibleLocalSongs, runPlayback],
  );

  const handleDeleteLocalSong = useCallback((song: MusicInfo) => {
    Alert.alert("移除本地音乐", `确定从本地音乐列表中移除「${song.name}」？不会删除设备上的文件。`, [
      { text: "取消", style: "cancel" },
      {
        text: "移除",
        style: "destructive",
        onPress: () => {
          void removeLocalSong(song).catch((error) => {
            Alert.alert("移除失败", error instanceof Error ? error.message : String(error));
          });
        },
      },
    ]);
  }, [removeLocalSong]);

  const handleScanLocal = async () => {
    // 扫描期间重复点击会排起多次完整扫描；按钮已禁用，这里再兜一层。
    if (localLoading) return;
    try {
      const previousCount = localSongs.length;
      const result = await scanMusic();
      const nextSongs = useLocalMusicStore.getState().localSongs;
      if (nextSongs.length === 0) {
        Alert.alert("提示", "未找到本地音乐文件");
      } else if (previousCount === 0) {
        requestSection("local");
      }
      if (result.warnings.length) {
        const details = result.warnings.slice(0, 5).map(warning => `${warning.name}：${warning.message}`).join("\n");
        const more = result.warnings.length > 5 ? `\n另有 ${result.warnings.length - 5} 项，详见运行日志。` : "";
        Alert.alert("扫描完成，部分标签未读取", `已更新 ${result.total} 首本地歌曲。\n${details}${more}`);
      }
    } catch (error) {
      Alert.alert("扫描失败", error instanceof Error ? error.message : String(error));
    }
  };

  const handleImportLocalFiles = async () => {
    if (localLoading) return;
    try {
      const previousCount = localSongs.length;
      const result = await importLocalFiles();
      if (result.added === 0) {
        Alert.alert("提示", previousCount === result.total ? "未选择新文件，或所选文件已在曲库中" : "未选择文件");
        return;
      }
      requestSection("local");
      Alert.alert("导入完成", `新增 ${result.added} 首，当前共 ${result.total} 首本地歌曲`);
    } catch (error) {
      Alert.alert("导入失败", error instanceof Error ? error.message : String(error));
    }
  };

  // 本地曲库可达上千首：走虚拟化列表（SongList 本体即滚动容器），头部内容进 ListHeaderComponent；
  // 歌单与喜欢保留各自容器；下载拥有独立虚拟列表。
  const playbackErrorNode = (
    <PlaybackErrorState
      message={playbackError}
      onDismiss={() => setPlaybackError(null)}
    />
  );
  const sectionActionsNode = (
    <View style={styles.sectionActions}>
      <View style={styles.actionButtonItem}>
        <ActionButton
          small
          grow
          accessibilityLabel="扫描本地音乐"
          onPress={handleScanLocal}
          label={scanProgress
            ? (scanProgress.total > 0 ? `扫描中 ${scanProgress.scanned}/${scanProgress.total}` : "扫描中…")
            : "扫描本地"}
          disabled={localLoading}
          loading={localLoading}
        />
      </View>
      <View style={styles.actionButtonItem}>
        <ActionButton
          small
          grow
          accessibilityLabel="添加本地音乐文件"
          onPress={() => { void handleImportLocalFiles(); }}
          label="添加文件"
          disabled={localLoading}
        />
      </View>
    </View>
  );

  return (
    <ScreenScaffold>
      <SegmentedChips items={LIBRARY_SEGMENTS} value={section} onChange={requestSection} />
      {section === "playlists" ? (
        <ScreenScrollView>
          <PlaylistsSection />
        </ScreenScrollView>
      ) : section === "favorites" ? (
        <ScreenScrollView>
          <FavoritesSection />
        </ScreenScrollView>
      ) : section === "downloads" ? (
        <LibraryDownloadsSection onNavigateToPlayer={onNavigateToPlayer}
          ListHeaderComponent={<><DownloadDirectoryRow />{downloadError ? <ErrorState message={downloadError} onRetry={() => void loadDownloads()} /> : null}</>} />
      ) : (
        <SongList
          virtualized
          songs={visibleLocalSongs}
          onPlay={handlePlay}
          selectionMode={localCollection.selectionMode}
          selectedKeys={localCollection.selectedKeys}
          onToggleSelection={localCollection.toggleSelection}
          onLongPressSong={localCollection.startSelection}
          emptyText={localCollection.query.trim() ? "没有匹配的本地歌曲" : "还没有扫描本地音乐"}
          hideSourceTag
          onDelete={handleDeleteLocalSong}
          ListHeaderComponent={
            <>
              {playbackErrorNode}
              {sectionActionsNode}
              <SongCollectionHeader collection={localCollection} label="本地音乐" />
              {localError ? <ErrorState message={localError} /> : null}
            </>
          }
          contentContainerStyle={styles.listContent}
        />
      )}
      {section === "local" ? <SongCollectionActions collection={localCollection} label="本地音乐" onRemove={removeLocalSongs} applyBottomInset={false} /> : null}
    </ScreenScaffold>
  );
}

/** 下载区叶子组件：进度数组的订阅隔离在此，进度 tick 不再波及整屏 */
function LibraryDownloadsSection({ onNavigateToPlayer, ListHeaderComponent }: {
  onNavigateToPlayer: () => void; ListHeaderComponent: React.ReactElement;
}) {
  const downloads = useDownloadStore((state) => state.downloads);
  const downloading = useDownloadStore((state) => state.downloading);
  const failedDownloads = useDownloadStore((state) => state.failedDownloads);
  return (
    <DownloadList
      downloads={downloads}
      downloading={downloading}
      failedDownloads={failedDownloads}
      onNavigateToPlayer={onNavigateToPlayer}
      ListHeaderComponent={ListHeaderComponent}
      contentContainerStyle={styles.listContent}
    />
  );
}

const styles = StyleSheet.create({
  // 对齐 ScreenScrollView 的页面内边距约定（本地曲库虚拟化列表本体即滚动容器）
  listContent: {
    paddingHorizontal: layout.pagePadding,
    paddingTop: spacing.xs,
    paddingBottom: spacing.l,
  },
  // 扫描与添加文件独立成行，避免挤占筛选和排序的位置。
  sectionActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    marginBottom: spacing.m,
  },
  // 两个文件操作平分行宽。
  actionButtonItem: {
    flex: 1,
  },
});
