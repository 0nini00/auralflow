import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import type { MusicInfo } from "@lx/core";

import { CachedImage } from "@/components/CachedImage";
import { ScreenScaffold, ScreenScrollView } from "@/components/ScreenScaffold";
import { SectionHeader } from "@/components/SectionHeader";
import { CalendarDays, Search, X } from "lucide-react-native";

import { EmptyState, ErrorState, LoadingState } from "@/components/ScreenState";
import { PlaybackErrorState } from "@/components/PlaybackErrorState";
import { SongList } from "@/components/SongList";
import { useAccountStore } from "@/stores/accountStore";
import { usePlayerStore } from "@/stores/playerStore";
import {
  getDailyRecommendSongs,
  type DailyRecommendResult,
} from "@/services/wyPlaylistService";
import { playQueue, playShuffledQueue } from "@/services/playerService";
import { ActionButton } from "@/components/ActionButton";
import { runPlaybackUiAction } from "@/services/playbackUiAction";
import { buildDailyRecommendMeta } from "@/services/dailyRecommendMetaModel";
import { getResolvedTheme, getThemePalette, useThemeStore } from "@/stores/themeStore";
import { radius, spacing, typography } from "@/theme/tokens";

interface DailyRecommendScreenProps {
  onNavigateToPlayer: () => void;
}

export function DailyRecommendScreen({ onNavigateToPlayer: _onNavigateToPlayer }: DailyRecommendScreenProps) {
  const isLoggedIn = useAccountStore((state) => state.isLoggedIn);
  const checkStatus = useAccountStore((state) => state.checkStatus);
  const currentSong = usePlayerStore((state) => state.currentSong);
  const themeMode = useThemeStore((state) => state.mode);
  const systemTheme = useThemeStore((state) => state.systemTheme);
  const accentColor = useThemeStore((state) => state.accentColor);
  const palette = useMemo(
    () => getThemePalette(getResolvedTheme(themeMode, systemTheme), accentColor),
    [themeMode, systemTheme, accentColor],
  );
  const styles = useMemo(() => makeStyles(palette), [palette]);
  const dailyMeta = buildDailyRecommendMeta();

  const [songs, setSongs] = useState<MusicInfo[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [playbackError, setPlaybackError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [filterQuery, setFilterQuery] = useState("");
  const mountedRef = useRef(true);
  const dailyCoverUrl = songs[0]?.img || songs[0]?.picUrl;

  const trimmedQuery = filterQuery.trim().toLowerCase();
  const visibleSongs = useMemo(() => {
    if (!trimmedQuery) return songs;
    return songs.filter((song) =>
      song.name.toLowerCase().includes(trimmedQuery)
      || song.singer.toLowerCase().includes(trimmedQuery)
      || (song.albumName ?? "").toLowerCase().includes(trimmedQuery),
    );
  }, [songs, trimmedQuery]);

  const currentSongIndex = useMemo(() => {
    if (!currentSong) return -1;
    return visibleSongs.findIndex(
      (song) => song.source === currentSong.source && song.id === currentSong.id,
    );
  }, [visibleSongs, currentSong]);

  useEffect(() => {
    mountedRef.current = true;

    const load = async (isLoggedInNow: boolean, isRefresh = false) => {
      if (!isLoggedInNow) {
        if (mountedRef.current) {
          setSongs([]);
          setHasMore(false);
          setError(null);
          setLoading(false);
          setRefreshing(false);
        }
        return;
      }

      if (mountedRef.current) {
        if (isRefresh) {
          setRefreshing(true);
        } else {
          setLoading(true);
        }
        setError(null);
      }

      try {
        const result: DailyRecommendResult = await getDailyRecommendSongs();
        if (mountedRef.current) {
          setSongs(result.songs);
          setHasMore(result.hasMore);
        }
      } catch (err) {
        if (mountedRef.current) {
          setSongs([]);
          setHasMore(false);
          setError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (mountedRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    };

    // 合并加载入口：先 checkStatus（可能重设 isLoggedIn），再据此加载一次，
    // 避免 checkStatus 重置 isLoggedIn 触发 isLoggedIn 依赖重跑导致重复加载。
    void (async () => {
      await checkStatus();
      if (!mountedRef.current) return;
      await load(useAccountStore.getState().isLoggedIn);
    })();

    return () => {
      mountedRef.current = false;
    };
  }, [checkStatus]);

  const handleRefresh = useCallback(async () => {
    if (!isLoggedIn) return;

    setRefreshing(true);
    setError(null);
    try {
      const result = await getDailyRecommendSongs();
      if (mountedRef.current) {
        setSongs(result.songs);
        setHasMore(result.hasMore);
      }
    } catch (err) {
      if (mountedRef.current) {
        // 刷新失败时保留已展示的推荐列表，仅展示错误提示以便重试，不清空界面。
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (mountedRef.current) {
        setRefreshing(false);
      }
    }
  }, [isLoggedIn]);

  const runPlayback = useCallback(async (action: () => Promise<void>) => {
    setPlaybackError(null);
    const result = await runPlaybackUiAction(action);
    if (!result.ok) {
      setPlaybackError(result.message);
      return;
    }
  }, []);

  const handlePlay = useCallback(async (_song: MusicInfo, index: number) => {
    await runPlayback(() => playQueue(visibleSongs, index));
  }, [runPlayback, visibleSongs]);

  const handlePlayAll = useCallback(async () => {
    if (visibleSongs.length === 0) return;
    await runPlayback(() => playQueue(visibleSongs, 0));
  }, [runPlayback, visibleSongs]);

  const handleShufflePlay = useCallback(async () => {
    if (visibleSongs.length === 0) return;
    await runPlayback(() => playShuffledQueue(visibleSongs));
  }, [runPlayback, visibleSongs]);

  return (
    <ScreenScaffold>
      <ScreenScrollView
        contentContainerStyle={styles.container}
        refreshControl={
          isLoggedIn ? (
            <RefreshControl
              refreshing={refreshing}
              tintColor={palette.primary}
              colors={[palette.primary]}
              onRefresh={() => void handleRefresh()}
            />
          ) : undefined
        }
      >
        <PlaybackErrorState
          message={playbackError}
          onDismiss={() => setPlaybackError(null)}
        />
        <View style={styles.header}>
        {dailyCoverUrl ? (
          <CachedImage
            uri={dailyCoverUrl}
            style={styles.cover}
            fallback={
              <View
                style={[styles.cover, styles.coverFallback, { backgroundColor: palette.surface }]}
              >
                <Text style={[styles.coverFallbackText, { color: palette.primaryInk }]}>推荐</Text>
              </View>
            }
          />
        ) : (
          <View style={[styles.cover, styles.coverFallback, { backgroundColor: palette.surface }]}>
            <Text style={[styles.coverFallbackText, { color: palette.primaryInk }]}>推荐</Text>
          </View>
        )}
        <View style={styles.headerText}>
          <Text style={[styles.title, { color: palette.text }]}>{dailyMeta.title}</Text>
          <Text style={[styles.subtitle, { color: palette.textMuted }]}>{isLoggedIn ? dailyMeta.subtitle : "登录网易云后查看每日推荐。"}</Text>
        </View>
        </View>

        {isLoggedIn && songs.length > 0 && (
          <View style={styles.actions}>
          <ActionButton
            shrink
            small
            variant="primary"
            accessibilityLabel="播放全部每日推荐"
            onPress={handlePlayAll}
            label="播放全部"
          />
          <ActionButton
            shrink
            small
            accessibilityLabel="随机播放每日推荐"
            onPress={handleShufflePlay}
            label="随机播放"
          />
          </View>
        )}

        {isLoggedIn && (
          <SectionHeader
            title="歌曲列表"
            description={
              trimmedQuery
                ? `匹配 ${visibleSongs.length} / ${songs.length} 首`
                : `${songs.length} 首${hasMore ? "，还有更多" : ""}`
            }
            action={(
              <ActionButton
                small
                accessibilityLabel="刷新每日推荐"
                onPress={handleRefresh}
                loading={refreshing}
                disabled={loading}
                label="刷新"
              />
            )}
            style={styles.listHeader}
          />
        )}

        {isLoggedIn && !loading && songs.length > 0 && (
          <View style={[styles.searchRow, { backgroundColor: palette.surface, borderColor: palette.border }]}>
            <Search size={16} color={palette.textMuted} />
            <TextInput
              value={filterQuery}
              onChangeText={setFilterQuery}
              placeholder="筛选每日推荐歌曲、歌手或专辑"
              placeholderTextColor={palette.textSubtle}
              accessibilityLabel="筛选每日推荐歌曲"
              returnKeyType="search"
              autoCapitalize="none"
              autoCorrect={false}
              style={[styles.searchInput, { color: palette.text }]}
            />
            {filterQuery.length > 0 && (
              <Pressable
                onPress={() => setFilterQuery("")}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel="清空每日推荐筛选"
                style={styles.clearButton}
              >
                <X size={16} color={palette.textMuted} />
              </Pressable>
            )}
          </View>
        )}

        {!isLoggedIn && !loading && (
          <View style={styles.stateWithAction}>
            <EmptyState
              title="未登录网易云账号"
              description="请在「设置 → 账号与服务」中登录网易云账号后查看每日推荐。"
            />
          </View>
        )}


        {loading && <LoadingState label="正在加载每日推荐" />}

        {!!error && !loading && <ErrorState message={error} onRetry={() => void handleRefresh()} />}

        {!loading && isLoggedIn && !error && songs.length === 0 && (
          <EmptyState icon={CalendarDays} title="今天还没有推荐歌曲" description="稍后刷新再试。" />
        )}

        {!loading && isLoggedIn && songs.length > 0 && (
          <View style={styles.section}>
            <SongList
              songs={visibleSongs}
              onPlay={handlePlay}
              highlightedIndex={currentSongIndex}
              emptyText={trimmedQuery ? "没有匹配的每日推荐歌曲" : "今日推荐为空"}
            />
          </View>
        )}
      </ScreenScrollView>
    </ScreenScaffold>
  );
}

function makeStyles(palette: ReturnType<typeof getThemePalette>) {
  return StyleSheet.create({
  container: {
    gap: spacing.l,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: spacing.l,
    gap: spacing.s,
  },
  cover: {
    width: 96,
    height: 96,
    borderRadius: radius.md,
  },
  coverFallback: {
    alignItems: "center",
    justifyContent: "center",
  },
  coverFallbackText: {
    fontSize: typography.body,
    fontWeight: "700",
  },
  headerText: {
    flex: 1,
    gap: 6,
  },
  title: {
    fontSize: typography.display,
    fontWeight: "700",
    color: palette.text,
  },
  subtitle: {
    fontSize: typography.body,
    lineHeight: 20,
    color: palette.textMuted,
  },
  actions: {
    flexDirection: "row",
    gap: spacing.xs,
    marginBottom: spacing.m,
  },
  listHeader: {
    marginTop: 4,
  },
  searchRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    minHeight: 44,
    paddingHorizontal: spacing.s,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
  },
  searchInput: {
    flex: 1,
    minHeight: 40,
    fontSize: typography.body,
    paddingVertical: 0,
  },
  clearButton: {
    padding: spacing.xxs,
  },
  section: {
    marginBottom: spacing.l,
  },
  stateWithAction: {
    gap: 8,
  },
  });
}
