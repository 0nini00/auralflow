import React from "react";
import { Alert, SectionList, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import { Pause, Play, RotateCcw, X } from "lucide-react-native";
import type { MusicInfo } from "@lx/core";

import type { DownloadQuality } from "@/stores/downloadStore";
import { useDownloadStore } from "@/stores/downloadStore";
import { usePlayerStore } from "@/stores/playerStore";
import { IconButton } from "@/components/IconButton";
import { PlaybackErrorState } from "@/components/PlaybackErrorState";
import { CachedImage } from "@/components/CachedImage";
import { Touchable } from "@/components/Touchable";
import { ActionButton } from "@/components/ActionButton";
import { showToast } from "@/components/ui/Toast";
import { getResolvedTheme, getThemePalette, useThemeStore } from "@/stores/themeStore";
import { layout, radius, spacing, typography } from "@/theme/tokens";
import {
  buildCompletedDownloadMetadata,
  buildDownloadingMetadata,
  buildFailedDownloadMetadata,
  formatDownloadSpeed,
} from "@/services/downloadListMetadataModel";
import { runPlaybackUiAction } from "@/services/playbackUiAction";

interface DownloadListProps {
  downloads: ReturnType<typeof useDownloadStore.getState>["downloads"];
  downloading: ReturnType<typeof useDownloadStore.getState>["downloading"];
  failedDownloads?: ReturnType<typeof useDownloadStore.getState>["failedDownloads"];
  onNavigateToPlayer: () => void;
  ListHeaderComponent?: React.ReactElement | null;
  contentContainerStyle?: StyleProp<ViewStyle>;
}

/**
 * 下载管理列表：
 * - 列表项不再提供「播放」按键，点击歌名行即播放（与全 app 列表交互一致）
 * - 已完成任务的两个删除动作必须带文字：「移除记录」只删记录不动文件
 *   （重新下载按文件名约定秒完成），「删除文件」连本地
 *   文件一起删——两个纯图标按钮（X/垃圾桶）用户无法区分，已回归为文字按钮
 * - 进行中任务提供 暂停/继续/取消（图标按常规语义：暂停=Pause，取消=X）；
 *   失败任务提供 重试/移除
 */
type DownloadState = ReturnType<typeof useDownloadStore.getState>;
type DownloadItem = DownloadState["downloads"][number] | DownloadState["downloading"][number] | DownloadState["failedDownloads"][number];
type DownloadKind = "active" | "failed" | "completed";
type DownloadSection = { kind: DownloadKind; data: readonly DownloadItem[] };
const EMPTY_FAILED: DownloadState["failedDownloads"] = [];
const SECTION_TITLES: Record<DownloadKind, string> = {
  active: "下载中",
  failed: "下载失败",
  completed: "已完成",
};

export function DownloadList({ downloads, downloading, failedDownloads = EMPTY_FAILED, onNavigateToPlayer, ListHeaderComponent, contentContainerStyle }: DownloadListProps) {
  const mode = useThemeStore((state) => state.mode);
  const systemTheme = useThemeStore((state) => state.systemTheme);
  const accentColor = useThemeStore((state) => state.accentColor);
  const palette = getThemePalette(getResolvedTheme(mode, systemTheme), accentColor);
  const [playbackError, setPlaybackError] = React.useState<string | null>(null);
  const [retrying, setRetrying] = React.useState(false);
  const retryFailedDownloads = useDownloadStore(state => state.retryFailedDownloads);
  const retryAll = async () => {
    if (retrying) return;
    setRetrying(true);
    try { await retryFailedDownloads(); }
    finally { setRetrying(false); }
  };
  const handlePlay = React.useCallback(async (song: MusicInfo, localPath: string) => {
    setPlaybackError(null);
    const result = await runPlaybackUiAction(() =>
      usePlayerStore.getState().play(song, localPath),
    );
    if (!result.ok) {
      setPlaybackError(result.message);
      return;
    }
    onNavigateToPlayer();
  }, [onNavigateToPlayer]);

  const sections = React.useMemo<DownloadSection[]>(() => [
    { kind: "active", data: downloading },
    { kind: "failed", data: failedDownloads },
    { kind: "completed", data: downloads },
  ], [downloading, failedDownloads, downloads]);
  const renderItem = React.useCallback(({ item, section }: { item: DownloadItem; section: DownloadSection }) =>
    <DownloadRow item={item} kind={section.kind} onPlay={handlePlay} />, [handlePlay]);
  const renderSectionHeader = React.useCallback(({ section }: { section: DownloadSection }) => {
    if (section.data.length === 0) return null;
    return (
      <View style={styles.sectionHeader}>
        <Text
          style={[styles.sectionHeaderText, { color: palette.textMuted }]}
          accessibilityRole="header"
        >
          {`${SECTION_TITLES[section.kind]}（${section.data.length}）`}
        </Text>
      </View>
    );
  }, [palette.textMuted]);
  const empty = sections.every(section => section.data.length === 0);
  return <SectionList<DownloadItem, DownloadSection>
    style={styles.list}
    sections={sections}
    keyExtractor={item => [item.song.source, item.song.id, item.quality ?? item.song.quality ?? "320k"].join(":")}
    renderItem={renderItem}
    renderSectionHeader={renderSectionHeader}
    ListHeaderComponent={<>{ListHeaderComponent}<PlaybackErrorState message={playbackError} onDismiss={() => setPlaybackError(null)} />
      {failedDownloads.length > 0 ? <ActionButton label={`重试失败或中断任务（${failedDownloads.length}）`}
        accessibilityLabel="重试全部失败或中断下载" onPress={() => void retryAll()} loading={retrying} /> : null}
      {empty && <View style={styles.emptyContainer}><Text style={[styles.emptyText, { color: palette.textMuted }]}>还没有下载记录</Text></View>}</>}
    contentContainerStyle={[styles.downloadList, contentContainerStyle]}
    initialNumToRender={12}
    maxToRenderPerBatch={12}
    windowSize={7}
    stickySectionHeadersEnabled={false}
  />;
}

const DownloadRow = React.memo(function DownloadRow({ item: entry, kind, onPlay: handlePlay }: {
  item: DownloadItem; kind: DownloadKind; onPlay: (song: MusicInfo, path: string) => Promise<void>;
}) {
  const removeDownloadRecord = useDownloadStore((state) => state.removeDownloadRecord);
  const removeDownload = useDownloadStore((state) => state.removeDownload);
  const cancelDownload = useDownloadStore((state) => state.cancelDownload);
  const pauseDownload = useDownloadStore((state) => state.pauseDownload);
  const resumeDownload = useDownloadStore((state) => state.resumeDownload);
  const downloadSong = useDownloadStore((state) => state.downloadSong);
  const removeFailedDownload = useDownloadStore((state) => state.removeFailedDownload);
  const mode = useThemeStore((state) => state.mode);
  const systemTheme = useThemeStore((state) => state.systemTheme);
  const accentColor = useThemeStore((state) => state.accentColor);
  const palette = getThemePalette(getResolvedTheme(mode, systemTheme), accentColor);
  const coverFor = (song: MusicInfo) => song.picUrl || song.img;
  if (kind === "active") {
    const item = entry as DownloadState["downloading"][number];
    const key = `${item.song.source}:${item.song.id}:${item.quality}`;
    const metadata = buildDownloadingMetadata(item);
    const isPaused = item.status === "paused";
    const isWaiting = item.status === "waiting";
    const speedLabel = formatDownloadSpeed(item.speed);
    return (
      <View key={key} style={[styles.downloadItem, { backgroundColor: palette.surface }]}>
        <View style={styles.cover}>
          <CachedImage
            uri={coverFor(item.song) || ""}
            style={styles.coverImage}
            fallback={<View style={[styles.coverFallback, { backgroundColor: palette.surfaceStrong }]} />}
          />
        </View>
        <View style={styles.downloadInfo}>
          <Text style={[styles.downloadSongName, { color: palette.text }]} numberOfLines={1}>
            {item.song.name}
          </Text>
          <Text style={[styles.downloadMeta, { color: palette.textMuted }]} numberOfLines={1}>
            {metadata.titleMeta}
          </Text>
          {isWaiting ? (
            <Text style={[styles.downloadStatus, { color: palette.textMuted }]}>等待中…</Text>
          ) : isPaused ? (
            <Text style={[styles.downloadStatus, { color: palette.textMuted }]}>已暂停</Text>
          ) : (
            <View style={styles.progressBlock}>
              <View style={[styles.progressTrack, { backgroundColor: palette.surfaceStrong }]}>
                <View
                  style={[
                    styles.progressFill,
                    {
                      width: `${Math.max(0, Math.min(100, Math.round((item.progress || 0) * 100)))}%`,
                      backgroundColor: palette.primary,
                    },
                  ]}
                />
              </View>
              <View style={styles.progressMetaRow}>
                <Text style={[styles.downloadDetail, { color: palette.textSubtle }]} numberOfLines={1}>
                  {metadata.detailLabel}
                </Text>
                {speedLabel ? (
                  <Text style={[styles.speedText, { color: palette.primaryInk }]} numberOfLines={1}>
                    {speedLabel}
                  </Text>
                ) : null}
              </View>
            </View>
          )}
        </View>
        <View style={styles.downloadActions}>
          {isPaused ? (
            <IconButton
              size="sm"
              tone="default"
              accessibilityLabel="继续下载"
              onPress={() => resumeDownload(item.song, item.quality)}
              render={({ color, size }) => <Play color={color} size={size} />}
            />
          ) : (
            <IconButton
              size="sm"
              tone="default"
              accessibilityLabel="暂停下载"
              onPress={() => pauseDownload(item.song, item.quality)}
              render={({ color, size }) => <Pause color={color} size={size} />}
            />
          )}
          <IconButton
            size="sm"
            tone="danger"
            accessibilityLabel="取消下载"
            onPress={() => cancelDownload(item.song, item.quality)}
            render={({ color, size }) => <X color={color} size={size} />}
          />
        </View>
      </View>
    );
  }
  if (kind === "failed") {
    const item = entry as DownloadState["failedDownloads"][number];
    const key = `${item.song.source}:${item.song.id}:${item.quality}`;
    const metadata = buildFailedDownloadMetadata(item);
    return (
      <View key={key} style={[styles.downloadItem, { backgroundColor: palette.surface }]}>
        <View style={styles.cover}>
          <CachedImage
            uri={coverFor(item.song) || ""}
            style={styles.coverImage}
            fallback={<View style={[styles.coverFallback, { backgroundColor: palette.surfaceStrong }]} />}
          />
        </View>
        <View style={styles.downloadInfo}>
          <Text style={[styles.downloadSongName, { color: palette.text }]} numberOfLines={1}>
            {item.song.name}
          </Text>
          <Text style={[styles.downloadMeta, { color: palette.textMuted }]} numberOfLines={1}>
            {metadata.titleMeta}
          </Text>
          <Text style={[styles.downloadStatus, { color: palette.danger }]} numberOfLines={2}>
            {metadata.detailLabel}
          </Text>
        </View>
        <View style={styles.downloadActions}>
          <IconButton
            size="sm"
            tone="default"
            accessibilityLabel="重试下载"
            onPress={() => void downloadSong(item.song, item.quality)}
            render={({ color, size }) => <RotateCcw color={color} size={size} />}
          />
          <IconButton
            size="sm"
            tone="danger"
            accessibilityLabel="移除失败记录"
            onPress={() => removeFailedDownload(item.song, item.quality)}
            render={({ color, size }) => <X color={color} size={size} />}
          />
        </View>
      </View>
    );
  }
  const item = entry as DownloadState["downloads"][number];
  const quality = (item.quality ?? item.song.quality ?? "320k") as DownloadQuality;
  const key = `${item.song.source}:${item.song.id}:${quality}`;
  const metadata = buildCompletedDownloadMetadata(item);
  return (
    <Touchable
      key={key}
      style={[styles.downloadItem, styles.completedDownloadItem, { backgroundColor: palette.surface }]}
      onPress={() => void handlePlay(item.song, item.localPath)}
      accessibilityRole="button"
      accessibilityLabel={`播放 ${item.song.name}`}
    >
      <View style={styles.completedMainRow}>
        <View style={styles.cover}>
          <CachedImage
            uri={coverFor(item.song) || ""}
            style={styles.coverImage}
            fallback={<View style={[styles.coverFallback, { backgroundColor: palette.surfaceStrong }]} />}
          />
        </View>
        <View style={styles.downloadInfo}>
          <Text style={[styles.downloadSongName, { color: palette.text }]} numberOfLines={1}>
            {item.song.name}
          </Text>
          <Text style={[styles.downloadMeta, { color: palette.textMuted }]} numberOfLines={1}>
            {metadata.titleMeta} · {metadata.detailLabel}
          </Text>
          {metadata.warningLabel ? (
            <Text
              style={[styles.downloadDetail, { color: palette.danger }]}
              numberOfLines={1}
            >
              {metadata.warningLabel}
            </Text>
          ) : null}
        </View>
      </View>
      <View style={styles.downloadActionsRow}>
        {/* 两个删除动作语义不同：移除记录只清列表项；删除文件连本地文件一起删 */}
        <Touchable
          style={[
            styles.completedActionButton,
            { backgroundColor: palette.surfaceMuted, borderColor: palette.border },
          ]}
          hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
          accessibilityRole="button"
          accessibilityLabel="移除记录，保留本地文件"
          onPress={(e) => {
            e?.stopPropagation?.();
            void Promise.resolve(removeDownloadRecord(item.song, quality))
              .then((result) => {
                if (result && result.ok === false) {
                  showToast(`移除记录失败：${result.error || "未知错误"}`, { kind: "error" });
                  return;
                }
                showToast("已移除下载记录，本地文件已保留", { kind: "info" });
              })
              .catch((error) => {
                showToast(
                  `移除记录失败：${error instanceof Error ? error.message : String(error)}`,
                  { kind: "error" },
                );
              });
          }}
        >
          <Text style={[styles.completedActionText, { color: palette.textMuted }]} numberOfLines={1}>移除记录</Text>
        </Touchable>
        <Touchable
          style={[
            styles.completedActionButton,
            { backgroundColor: palette.dangerSurface, borderColor: palette.danger },
          ]}
          hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
          accessibilityRole="button"
          accessibilityLabel="删除文件并移除记录"
          onPress={(e) => {
            e?.stopPropagation?.();
            Alert.alert(
              "删除下载文件",
              "将同时删除本地文件与下载记录，此操作不可恢复。确定删除？",
              [
                { text: "取消", style: "cancel" },
                {
                  text: "删除",
                  style: "destructive",
                  onPress: () => void removeDownload(item.song, quality),
                },
              ],
            );
          }}
        >
          <Text style={[styles.completedActionText, { color: palette.dangerInk }]} numberOfLines={1}>删除文件</Text>
        </Touchable>
      </View>
    </Touchable>
  );
});

const styles = StyleSheet.create({
  emptyContainer: {
    padding: 24,
    alignItems: "center",
  },
  emptyText: {
    fontSize: typography.meta,
  },
  // 列表本体必须占满屏幕剩余空间，否则 SectionList 会按内容测量高度。
  list: {
    flex: 1,
    minWidth: 0,
  },
  downloadList: {
    gap: spacing.xs,
  },
  sectionHeader: {
    paddingTop: spacing.s,
    paddingBottom: spacing.xxs,
    paddingHorizontal: spacing.xxs,
  },
  sectionHeaderText: {
    fontSize: typography.caption,
    fontWeight: "600",
  },
  downloadItem: {
    width: "100%",
    minHeight: layout.songRowMinHeight,
    flexDirection: "row",
    alignItems: "center",
    borderRadius: radius.sm,
    padding: spacing.s,
    gap: spacing.s,
  },
  // 封面固定尺寸只由外层容器保证，图片本体不再参与行高计算。
  cover: {
    width: layout.compactArtworkSize,
    height: layout.compactArtworkSize,
    borderRadius: radius.sm,
    overflow: "hidden",
    flexShrink: 0,
  },
  coverImage: {
    width: "100%",
    height: "100%",
  },
  coverFallback: {
    width: "100%",
    height: "100%",
    borderRadius: radius.sm,
  },
  downloadInfo: {
    flex: 1,
    minWidth: 0,
    gap: spacing.xxs,
  },
  downloadSongName: {
    fontSize: typography.body,
    fontWeight: "600",
  },
  downloadMeta: {
    fontSize: typography.caption,
  },
  downloadStatus: {
    fontSize: typography.caption,
  },
  downloadDetail: {
    fontSize: typography.caption,
  },
  progressBlock: {
    gap: 4,
    marginTop: 2,
  },
  progressTrack: {
    height: 3,
    borderRadius: 2,
    overflow: "hidden",
  },
  progressFill: {
    height: "100%",
    borderRadius: 2,
  },
  progressMetaRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.xs,
  },
  speedText: {
    fontSize: typography.caption,
    fontWeight: "600",
  },
  downloadActions: {
    gap: spacing.xxs,
    alignItems: "flex-end",
    flexShrink: 0,
  },
  completedDownloadItem: {
    flexDirection: "column",
    alignItems: "stretch",
    gap: spacing.xs,
  },
  completedMainRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.s,
  },
  downloadActionsRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: spacing.s,
    flexShrink: 0,
  },
  completedActionButton: {
    minHeight: 32,
    paddingHorizontal: spacing.s,
    paddingVertical: 6,
    borderRadius: radius.sm,
    borderWidth: StyleSheet.hairlineWidth,
    justifyContent: "center",
    alignItems: "center",
  },
  completedActionText: {
    fontSize: typography.caption,
    fontWeight: "600",
  },
});
