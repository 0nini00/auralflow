import React, { useState, useCallback, useEffect, useMemo } from "react";
import {
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  Alert,
} from "react-native";
import type { MusicInfo } from "@lx/core";
import { buildSongKey, groupHasSource, groupSongResults, normalizeSearchKeyword, withSongVariants } from "@lx/core";
import { layout, radius, spacing, touch, typography } from "@/theme/tokens";

import { ScreenScaffold, ScreenScrollView } from "@/components/ScreenScaffold";
import { LargeHeader } from "@/components/LargeHeader";
import { SectionHeader } from "@/components/SectionHeader";
import { SummaryCardGrid } from "@/components/SummaryCardGrid";
import { showToast } from "@/components/ui/Toast";
import { SearchX, X } from "lucide-react-native";
import { LinearGradient } from "react-native-linear-gradient";

import { EmptyState, ErrorState, LoadingState } from "@/components/ScreenState";
import { PlaybackErrorState } from "@/components/PlaybackErrorState";
import { SongList } from "@/components/SongList";
import {
  AlbumResultList,
  ArtistResultList,
  PlaylistResultList,
} from "@/components/SearchResultSections";
import {
  type SearchCategory,
  type SearchAlbumResult,
  type SearchArtistResult,
  type SearchPlaylistResult,
  type SearchResults,
} from "@/services/musicApi";
import { createMobileSearchSession, createSearchResultCollector, type MobileSearchState } from "@/services/searchSession";
import { LatestRequestGate } from "@/services/latestRequestGate";
import { playQueue } from "@/services/playerService";
import { runPlaybackUiAction } from "@/services/playbackUiAction";
import { getSearchSuggestions, type SearchSuggestion } from "@/services/searchSuggestionService";
import {
  getSearchHistory,
  addSearchHistory,
  removeSearchHistory,
  clearSearchHistory,
  replaceSearchHistory,
} from "@/services/searchHistoryService";
import { logger } from "@/services/logger";
import {
  openAlbumDetailScreen,
  openArtistDetailScreen,
  openPlaylistDetailScreen,
  openSearchFallbackDetailScreen,
} from "@/navigation/navigationRef";
import {
  openSearchAlbumDetail,
  openSearchArtistDetail,
  openSearchPlaylistDetail,
  type SearchDetailRoute,
} from "@/services/searchDetailNavigation";
import {
  buildAlbumFallbackDetail,
  buildArtistFallbackDetail,
} from "@/services/searchFallbackDetailModel";

import { getResolvedTheme, getThemePalette, useThemeStore } from "@/stores/themeStore";
import { useSearchQueryStore } from "@/stores/searchQueryStore";

interface SearchScreenProps {
  onNavigateToPlayer: () => void;
  initialKeyword?: string | null;
  onInitialKeywordConsumed?: () => void;
  /**
   * 深链直达搜索详情:auralflow://searchDetail/... 会解析为一个 route,
   * 在 Search 屏挂载后立即派发到 Artist/Album/Playlist 详情屏。
   */
  initialDetailRoute?: SearchDetailRoute | null;
  onInitialDetailRouteConsumed?: () => void;
}

type SearchTab = "all" | "songs" | "artists" | "albums" | "playlists";

const SEARCH_TABS: Array<{ key: SearchTab; label: string }> = [
  { key: "all", label: "综合" },
  { key: "songs", label: "单曲" },
  { key: "artists", label: "歌手" },
  { key: "albums", label: "专辑" },
  { key: "playlists", label: "歌单" },
];

type SongSourceFilter = "all" | "wy" | "tx";

/** 单曲来源筛选：只过滤已聚合的结果列表，不触发重搜（对齐桌面端）。 */
const SONG_SOURCE_FILTERS: Array<{ id: SongSourceFilter; label: string }> = [
  { id: "all", label: "全部" },
  { id: "wy", label: "网易云" },
  { id: "tx", label: "QQ" },
];

const EMPTY_RESULTS: SearchResults = {
  songs: [],
  artists: [],
  albums: [],
  playlists: [],
};

/** 空态「按风格浏览」：点击直接以风格词发起真实搜索，不做假数据热搜 */
const SEARCH_GENRES: readonly {
  key: string;
  label: string;
  query: string;
  colors: readonly [string, string];
}[] = [
  { key: "pop", label: "流行", query: "流行", colors: ["#1e3a8a", "#3b82f6"] },
  { key: "electronic", label: "电子", query: "电子", colors: ["#0f766e", "#2dd4bf"] },
  { key: "rock", label: "摇滚", query: "摇滚", colors: ["#7c2d12", "#ea580c"] },
  { key: "folk", label: "民谣", query: "民谣", colors: ["#4c1d95", "#8b5cf6"] },
  { key: "rap", label: "说唱", query: "说唱", colors: ["#831843", "#ec4899"] },
  { key: "classical", label: "古典", query: "古典", colors: ["#1f2937", "#64748b"] },
  { key: "jazz", label: "爵士", query: "爵士", colors: ["#713f12", "#d97706"] },
  { key: "ost", label: "影视", query: "影视原声", colors: ["#164e63", "#0891b2"] },
] as const;


export function SearchScreen({
  onNavigateToPlayer,
  initialKeyword = null,
  onInitialKeywordConsumed,
  initialDetailRoute = null,
  onInitialDetailRouteConsumed,
}: SearchScreenProps) {
  const [keyword, setKeyword] = useState("");
  const [submittedQuery, setSubmittedQuery] = useState("");
  const [results, setResults] = useState<SearchResults>(EMPTY_RESULTS);
  const [activeTab, setActiveTab] = useState<SearchTab>("all");
  const [songSourceFilter, setSongSourceFilter] = useState<SongSourceFilter>("all");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [playbackError, setPlaybackError] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<SearchSuggestion[]>([]);
  const [history, setHistory] = useState<string[]>([]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const themeMode = useThemeStore((state) => state.mode);
  const systemTheme = useThemeStore((state) => state.systemTheme);
  const accentColor = useThemeStore((state) => state.accentColor);
  const palette = getThemePalette(getResolvedTheme(themeMode, systemTheme), accentColor);
  // 标记当前搜索结果是否来自缓存
  const [searchStates, setSearchStates] = useState<MobileSearchState[]>([]);
  const sessionRef = React.useRef<ReturnType<typeof createMobileSearchSession> | null>(null);
  // 竞态保护：快速连续搜索只保留最新一次结果
  const searchRequestSeqRef = React.useRef(0);
  const suggestionRequestGateRef = React.useRef(new LatestRequestGate());
  const setLastSearchKeyword = useSearchQueryStore((s) => s.setLastKeyword);
  useEffect(() => () => { sessionRef.current?.dispose(); }, []);

  const loadHistory = useCallback(async () => {
    try {
      const h = await getSearchHistory();
      setHistory(h);
    } catch (error) {
      logger.error("[搜索历史] 加载搜索历史失败", error);
      setHistory([]);
    }
  }, []);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  useEffect(() => {
    const requestGate = suggestionRequestGateRef.current;
    const requestId = requestGate.begin();
    const timer = setTimeout(async () => {
      const trimmed = keyword.trim();
      // 已提交搜索的关键词不再弹出建议：点建议/历史会 setKeyword(新词) 触发本防抖，
      // 若不比较 submittedQuery，建议面板会在结果上方“复活”
      if (trimmed.length > 0 && trimmed !== submittedQuery) {
        const sugs = await getSearchSuggestions(trimmed);
        if (!requestGate.isCurrent(requestId)) return;
        setSuggestions(sugs);
        setShowSuggestions(true);
      } else {
        setSuggestions([]);
        setShowSuggestions(false);
      }
    }, 300);

    return () => {
      clearTimeout(timer);
      requestGate.invalidate();
    };
  }, [keyword, submittedQuery]);


  const runSearch = useCallback(
    async (rawKeyword: string) => {
      const query = normalizeSearchKeyword(rawKeyword);
      if (!query) return;
      setLastSearchKeyword(query);
      setSubmittedQuery(query);

      const requestId = ++searchRequestSeqRef.current;

      setShowSuggestions(false);
      setLoading(true);
      setError(null);
      setActiveTab("all");
      setSongSourceFilter("all");
      sessionRef.current?.dispose();
      setResults(EMPTY_RESULTS);
      setSearchStates([]);
      const collectResults = createSearchResultCollector();
      const session = createMobileSearchSession(query, (states) => {
        if (requestId !== searchRequestSeqRef.current) return;
        setSearchStates(states);
        setResults(collectResults(states));
        setLoading(states.some(state => state.status === 'idle' || state.status === 'loading'));
      });
      sessionRef.current = session;

      try {
        // 只有搜索本身失败才算搜索失败；历史写入/读取失败只降级为告警，
        // 否则成功的搜索结果上方会叠加"搜索失败"的错误横幅。
        await session.start();
        if (requestId !== searchRequestSeqRef.current) return;
        try {
          await addSearchHistory(query);
          await loadHistory();
        } catch (historyError) {
          logger.warn("[SearchScreen] 搜索历史写入失败", historyError);
        }
      } catch (err) {
        if (requestId !== searchRequestSeqRef.current) return;
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (requestId === searchRequestSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [loadHistory, setLastSearchKeyword]
  );

  useEffect(() => {
    if (!initialKeyword?.trim()) return;
    setKeyword(initialKeyword);
    void runSearch(initialKeyword);
    onInitialKeywordConsumed?.();
  }, [initialKeyword, onInitialKeywordConsumed, runSearch]);

  // 深链直达搜索详情:进 Search 屏后立即派发到对应 Artist/Album/Playlist 详情
  useEffect(() => {
    if (!initialDetailRoute) return;
    switch (initialDetailRoute.type) {
      case "artist":
        openArtistDetailScreen(initialDetailRoute.artist);
        break;
      case "album":
        openAlbumDetailScreen(initialDetailRoute.album, initialDetailRoute.parentArtist);
        break;
      case "playlist":
        openPlaylistDetailScreen(initialDetailRoute.playlist);
        break;
    }
    onInitialDetailRouteConsumed?.();
  }, [initialDetailRoute, onInitialDetailRouteConsumed]);

  const handleSearch = useCallback(async () => {
    await runSearch(keyword);
  }, [keyword, runSearch]);

  // 清空搜索词时同步终止在途会话并归零搜索态，回到初始「按风格浏览」+ 搜索历史视图。
  const handleClearSearch = useCallback(() => {
    searchRequestSeqRef.current += 1;
    suggestionRequestGateRef.current.invalidate();
    sessionRef.current?.dispose();
    sessionRef.current = null;
    setKeyword("");
    setSubmittedQuery("");
    setResults(EMPTY_RESULTS);
    setSearchStates([]);
    setActiveTab("all");
    setSongSourceFilter("all");
    setLoading(false);
    setError(null);
    setPlaybackError(null);
    setSuggestions([]);
    setShowSuggestions(false);
  }, []);

  // 跨源去重：同名同歌手歌曲合并为一行
  const songGroups = useMemo(() => groupSongResults(results.songs), [results.songs]);
  const songSourceCounts = useMemo(
    () => ({
      wy: songGroups.filter((group) => groupHasSource(group, "wy")).length,
      tx: songGroups.filter((group) => groupHasSource(group, "tx")).length,
    }),
    [songGroups]
  );
  const filteredSongGroups = useMemo(
    () =>
      songSourceFilter === "all"
        ? songGroups
        : songGroups.filter((group) => groupHasSource(group, songSourceFilter)),
    [songGroups, songSourceFilter]
  );
  // 变体随主条目进入队列与解析链：播放时主版本解析失败会自动尝试 QQ 版本（不再只是徽标）
  const dedupedSongs = useMemo(
    () => filteredSongGroups.map((g) => withSongVariants(g.primary, g.variants)),
    [filteredSongGroups]
  );

  const runPlayback = useCallback(async (action: () => Promise<void>) => {
    setPlaybackError(null);
    const result = await runPlaybackUiAction(action);
    if (!result.ok) {
      setPlaybackError(result.message);
      return;
    }
  }, []);

  const handlePlay = useCallback(
    async (_song: MusicInfo, index: number) => {
      await runPlayback(() => playQueue(dedupedSongs, index));
    },
    [runPlayback, dedupedSongs],
  );

  // 多源标记预建 Map：SongItem 是 memo 组件，行回调必须稳定引用，
  // 且逐行 songGroups.find 是 O(行数×分组数)，打字期间每次渲染全量重扫
  const sourceLabelByKey = useMemo(() => {
    const map = new Map<string, string>();
    for (const group of songGroups) {
      if (group.variants.length <= 1) continue;
      const sources = [...new Set(group.variants.map((v) => v.source.toUpperCase()))];
      map.set(buildSongKey(group.primary), sources.join(" / "));
    }
    return map;
  }, [songGroups]);

  /** 去重后显示多源标记，如 "wy / tx" */
  const getSongSourceLabel = useCallback(
    (song: MusicInfo): string | undefined => sourceLabelByKey.get(buildSongKey(song)),
    [sourceLabelByKey],
  );

  const handleSuggestionPress = (suggestion: SearchSuggestion) => {
    setKeyword(suggestion.keyword);
    setShowSuggestions(false);
    void runSearch(suggestion.keyword);
  };

  const handleHistoryPress = (item: string) => {
    setKeyword(item);
    setShowSuggestions(false);
    void runSearch(item);
  };

  const handleRemoveHistory = async (item: string) => {
    await removeSearchHistory(item);
    await loadHistory();
  };

  const handleClearHistory = async () => {
    const previous = history;
    if (previous.length === 0) return;
    await clearSearchHistory();
    await loadHistory();
    showToast("已清空搜索历史", {
      actionLabel: "撤销",
      onAction: () => {
        void replaceSearchHistory(previous).then(loadHistory);
      },
    });
  };

  const summaryItems = useMemo(
    () => [
      { key: "songs", label: "单曲", count: dedupedSongs.length },
      { key: "artists", label: "歌手", count: results.artists.length },
      { key: "albums", label: "专辑", count: results.albums.length },
      { key: "playlists", label: "歌单", count: results.playlists.length },
    ].filter(item => item.count > 0),
    [results, dedupedSongs.length]
  );

  const hasResults =
    results.songs.length > 0 ||
    results.artists.length > 0 ||
    results.albums.length > 0 ||
    results.playlists.length > 0;
  const hasSearchErrors = searchStates.some(state => state.status === 'error');
  const showResults = Boolean(submittedQuery) && hasResults;
  const showEmptyResults = Boolean(submittedQuery) && !loading && !error && !hasSearchErrors && !hasResults;
  // 「全部」页实际展示的是单曲列表，底部分页只跟随单曲；
  // 歌手/专辑/歌单进入对应标签后再显示各自的「加载更多」。
  // 之前这里四个分类同时参与渲染，四类都有下一页时会堆出四个按钮。
  const visibleCategories = SEARCH_TABS.filter(tab =>
    tab.key !== 'all' && (activeTab === 'all' ? tab.key === 'songs' : activeTab === tab.key)
  );



  const handleArtistPress = (artist: SearchArtistResult) => {
    const route = openSearchArtistDetail(artist);
    if (route) {
      openArtistDetailScreen(route.artist);
      return;
    }
    // 非网易云：降级为当前搜索结果里的相关歌曲列表，避免“点了没反应”
    openSearchFallbackDetailScreen(buildArtistFallbackDetail(artist, results.songs));
  };

  const handleAlbumPress = (album: SearchAlbumResult) => {
    const route = openSearchAlbumDetail(album, null);
    if (route) {
      openAlbumDetailScreen(route.album, route.parentArtist);
      return;
    }
    openSearchFallbackDetailScreen(buildAlbumFallbackDetail(album, results.songs));
  };

  const handlePlaylistPress = (playlist: SearchPlaylistResult) => {
    const route = openSearchPlaylistDetail(playlist);
    if (route) openPlaylistDetailScreen(route.playlist);
  };

  // 搜索结果页的歌单卡片只负责进入详情：收藏/导入功能在歌单详情页内。

  const header = <View style={styles.container}>
        <LargeHeader title="搜索" style={styles.pageHeader} />
        <PlaybackErrorState
          message={playbackError}
          onDismiss={() => setPlaybackError(null)}
        />

        <View style={styles.searchBox}>
        <View style={[styles.searchInputWrap, { backgroundColor: palette.surface }]}>
          <TextInput
            accessibilityLabel="搜索关键词"
            value={keyword}
            onChangeText={setKeyword}
            onSubmitEditing={handleSearch}
            placeholder="搜索歌曲、歌手、专辑…"
            placeholderTextColor={palette.textMuted}
            style={[styles.searchInput, { color: palette.text }]}
            returnKeyType="search"
          />
          {keyword.length > 0 ? (
            <Pressable
              onPress={handleClearSearch}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="清空搜索词"
              style={({ pressed }) => [styles.clearButton, pressed && { opacity: 0.65 }]}
            >
              <X size={16} color={palette.textMuted} />
            </Pressable>
          ) : null}
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="搜索"
          style={({ pressed }) => [
            styles.searchButton,
            { backgroundColor: palette.surface, borderColor: palette.border, borderWidth: 1 },
            pressed && { opacity: 0.72 },
          ]}
          onPress={handleSearch}
        >
          <Text style={[styles.searchButtonText, { color: palette.primaryInk }]}>搜索</Text>
        </Pressable>
        </View>

        {Boolean(submittedQuery) && (
          <View style={styles.tabList}>
            {SEARCH_TABS.map((tab) => (
              <Pressable
                key={tab.key}
                style={({ pressed }) => [
                  styles.tabButton,
                  { backgroundColor: palette.surface },
                  activeTab === tab.key && { backgroundColor: palette.surfaceStrong, borderColor: palette.primaryInk, borderWidth: 1 },
                  pressed && { opacity: 0.75 },
                ]}
                onPress={() => setActiveTab(tab.key)}
                hitSlop={{ top: 6, bottom: 6 }}
                accessibilityRole="tab"
                accessibilityState={{ selected: activeTab === tab.key }}
              >
                <Text style={[styles.tabText, { color: palette.textMuted }, activeTab === tab.key && { color: palette.text }]}>
                  {tab.label}
                </Text>
              </Pressable>
            ))}
          </View>
        )}

        {showResults && (activeTab === "all" || activeTab === "songs") && songGroups.length > 0 && (
          <View style={styles.sourceFilterRow}>
            {SONG_SOURCE_FILTERS.map((filter) => {
              // 无该来源匹配时置灰：点进去只会看到空列表，不如提前说明
              const disabled = filter.id !== "all" && songSourceCounts[filter.id] === 0;
              const active = songSourceFilter === filter.id;
              return (
                <Pressable
                  key={filter.id}
                  style={[
                    styles.sourceFilterChip,
                    { borderColor: palette.border, backgroundColor: palette.surface },
                    active && { borderColor: palette.primaryInk, backgroundColor: palette.surfaceStrong },
                    disabled && styles.sourceFilterChipDisabled,
                  ]}
                  onPress={() => setSongSourceFilter(filter.id)}
                  hitSlop={{ top: 4, bottom: 4 }}
                  disabled={disabled}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active, disabled }}
                  accessibilityLabel={`筛选${filter.label}来源`}
                >
                  <Text style={[styles.sourceFilterText, { color: palette.textMuted }, active && { color: palette.text }]}>
                    {filter.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        )}

        {!keyword && history.length > 0 && (
          <View style={styles.historySection}>
            <SectionHeader
              title="搜索历史"
              action={(
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="清空搜索历史"
                  style={styles.headerAction}
                  onPress={handleClearHistory}
                >
                  <Text style={[styles.clearHistoryText, { color: palette.textMuted }]}>清空</Text>
                </Pressable>
              )}
              style={styles.historyHeader}
            />
          <View style={styles.historyList}>
            {history.map((item) => (
              <Pressable
                key={item}
                accessibilityRole="button"
                accessibilityLabel={`搜索 ${item}`}
                style={[styles.historyItem, { backgroundColor: palette.surface, borderColor: palette.border }]}
                onPress={() => handleHistoryPress(item)}
              >
                <Text style={[styles.historyItemText, { color: palette.text }]}>{item}</Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`删除搜索历史 ${item}`}
                  hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                  style={styles.historyItemDelete}
                  onPress={() => void handleRemoveHistory(item)}
                >
                  <X size={14} color={palette.textMuted} strokeWidth={2.5} />
                </Pressable>
              </Pressable>
            ))}
          </View>
          </View>
        )}

        {!keyword && !submittedQuery && (
          <View style={styles.genreSection}>
            <SectionHeader title="按风格浏览" style={styles.suggestionsHeader} />
            <View style={styles.genreGrid}>
              {SEARCH_GENRES.map((genre) => (
                <Pressable
                  key={genre.key}
                  accessibilityRole="button"
                  accessibilityLabel={`浏览${genre.label}音乐`}
                  onPress={() => {
                    setKeyword(genre.query);
                    void runSearch(genre.query);
                  }}
                  style={({ pressed }) => [styles.genreTile, { opacity: pressed ? 0.78 : 1 }]}
                >
                  <LinearGradient
                    colors={[...genre.colors]}
                    start={{ x: 0, y: 0 }}
                    end={{ x: 1, y: 1 }}
                    style={StyleSheet.absoluteFill}
                  />
                  <Text style={styles.genreLabel}>{genre.label}</Text>
                </Pressable>
              ))}
            </View>
          </View>
        )}

        {showSuggestions && suggestions.length > 0 && (
          <View style={styles.suggestionsSection}>
            <SectionHeader title="搜索建议" style={styles.suggestionsHeader} />
          <View style={styles.suggestionsList}>
            {suggestions.map((suggestion, index) => (
              <Pressable
                key={index}
                accessibilityRole="button"
                accessibilityLabel={`搜索建议 ${suggestion.keyword}`}
                style={[styles.suggestionItem, { backgroundColor: palette.surface }]}
                onPress={() => handleSuggestionPress(suggestion)}
              >
                <Text style={[styles.suggestionText, { color: palette.text }]}>{suggestion.keyword}</Text>
                <Text style={[styles.suggestionType, { color: palette.textMuted, backgroundColor: palette.surfaceStrong }]}>
                  {suggestion.type === "song"
                    ? "单曲"
                    : suggestion.type === "artist"
                      ? "歌手"
                      : suggestion.type === "album"
                        ? "专辑"
                        : suggestion.type === "playlist"
                          ? "歌单"
                          : ""}
                </Text>
              </Pressable>
            ))}
          </View>
          </View>
        )}

        {loading && !hasResults && <LoadingState label="正在搜索" />}

        {error && <ErrorState message={error} onRetry={() => void runSearch(submittedQuery)} />}

        {showEmptyResults && (            <EmptyState
              icon={SearchX}
              title="没有找到相关内容"
              description={`没有找到与「${submittedQuery}」匹配的歌曲、歌手、专辑或歌单。`}
            />
        )}

        {showResults && activeTab === "all" && (
          <SummaryCardGrid items={summaryItems} onPress={(key) => setActiveTab(key as SearchTab)} />
        )}

        {showResults && activeTab === "all" && (
        <View style={styles.resultStack}>
          {results.artists.length > 0 && (
            <View style={styles.resultSection}>
              <SectionHeader
                title="歌手"
                action={(
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="查看全部歌手"
                    style={styles.headerAction}
                    onPress={() => setActiveTab("artists")}
                  >
                    <Text style={[styles.resultSectionAction, { color: palette.primaryInk }]}>查看全部</Text>
                  </Pressable>
                )}
              />
              <ArtistResultList artists={results.artists.slice(0, 3)} onPress={handleArtistPress} />
            </View>
          )}

          {results.albums.length > 0 && (
            <View style={styles.resultSection}>
              <SectionHeader
                title="专辑"
                action={(
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="查看全部专辑"
                    style={styles.headerAction}
                    onPress={() => setActiveTab("albums")}
                  >
                    <Text style={[styles.resultSectionAction, { color: palette.primaryInk }]}>查看全部</Text>
                  </Pressable>
                )}
              />
              <AlbumResultList albums={results.albums.slice(0, 3)} onPress={handleAlbumPress} />
            </View>
          )}

          {results.playlists.length > 0 && (
            <View style={styles.resultSection}>
              <SectionHeader
                title="歌单"
                action={(
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="查看全部歌单"
                    style={styles.headerAction}
                    onPress={() => setActiveTab("playlists")}
                  >
                    <Text style={[styles.resultSectionAction, { color: palette.primaryInk }]}>查看全部</Text>
                  </Pressable>
                )}
              />
              <PlaylistResultList
                playlists={results.playlists.slice(0, 3)}
                onPress={handlePlaylistPress}
              />
            </View>
          )}

        </View>
        )}
        {showResults && activeTab === "all" && <SectionHeader title="单曲" action={results.songs.length > 0 ? (
          <Pressable accessibilityRole="button" accessibilityLabel="查看全部单曲" style={styles.headerAction}
            onPress={() => setActiveTab("songs")}>
            <Text style={[styles.resultSectionAction, { color: palette.primaryInk }]}>查看全部</Text>
          </Pressable>
        ) : undefined} />}
  </View>;
  const footer = <View style={styles.container}>
        {Boolean(submittedQuery) && visibleCategories.map(tab => {
          const states = searchStates.filter(state => state.source.category === tab.key);
          const busy = states.some(state => state.status === 'loading' || state.status === 'idle');
          const failed = states.filter(state => state.status === 'error');
          const more = states.some(state => state.status === 'ready' && state.hasMore);
          return <View key={tab.key} style={styles.resultSection}>
            {busy && <Text accessibilityRole="text" style={{ color: palette.textMuted }}>正在加载{tab.label}…</Text>}
            {failed.length > 0 && <ErrorState
              message={`${tab.label}：${failed.map(state => `${state.source.platform === 'wy' ? '网易云' : 'QQ'} ${state.error}`).join('；')}`}
              onRetry={() => { void sessionRef.current?.retry(tab.key); }} />}
            {more && <Pressable accessibilityRole="button" accessibilityLabel={`加载更多${tab.label}`} disabled={busy}
              style={[styles.searchButton, { backgroundColor: palette.surface, opacity: busy ? 0.5 : 1 }]}
              onPress={() => { void sessionRef.current?.loadMore(tab.key as SearchCategory); }}>
              <Text style={{ color: palette.primaryInk }}>加载更多{tab.label}</Text>
            </Pressable>}
          </View>;
        })}
  </View>;
  const listProps = {
    virtualized: true,
    ListHeaderComponent: header,
    ListFooterComponent: footer,
    contentContainerStyle: styles.virtualContent,
  };
  let content: React.ReactNode;
  if (!showResults) {
    content = <ScreenScrollView keyboardShouldPersistTaps="handled">{header}{footer}</ScreenScrollView>;
  } else if (activeTab === "all" || activeTab === "songs") {
    content = <SongList {...listProps} songs={dedupedSongs} onPlay={handlePlay}
      getExtraMetadata={getSongSourceLabel} emptyText="没有找到单曲" />;
  } else if (activeTab === "artists") {
    content = <ArtistResultList {...listProps} artists={results.artists} onPress={handleArtistPress} />;
  } else if (activeTab === "albums") {
    content = <AlbumResultList {...listProps} albums={results.albums} onPress={handleAlbumPress} />;
  } else {
    content = <PlaylistResultList {...listProps} playlists={results.playlists} onPress={handlePlaylistPress} />;
  }
  return <ScreenScaffold>{content}</ScreenScaffold>;
}

const styles = StyleSheet.create({
  virtualContent: {
    paddingHorizontal: layout.pagePadding,
    paddingTop: spacing.xs,
    paddingBottom: spacing.l,
  },
  container: {
    gap: spacing.l,
  },
  pageHeader: {
    paddingHorizontal: 0,
    paddingBottom: spacing.xs,
  },
  section: {
    marginBottom: spacing.m,
  },
  searchBox: {
    flexDirection: "row",
    gap: spacing.s,
    marginBottom: spacing.m,
  },
  searchInputWrap: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    minHeight: touch.minTarget,
    borderRadius: radius.sm,
    paddingLeft: 16,
    paddingRight: 8,
  },
  searchInput: {
    flex: 1,
    minHeight: touch.minTarget,
    paddingVertical: 12,
    fontSize: typography.body,
  },
  clearButton: {
    width: 32,
    height: 32,
    alignItems: "center",
    justifyContent: "center",
  },
  searchButton: {
    minHeight: touch.minTarget,
    paddingHorizontal: 24,
    paddingVertical: 12,
    borderRadius: radius.sm,
    justifyContent: "center",
  },
  searchButtonText: {
    fontSize: typography.body,
    fontWeight: "600",
  },
  tabList: {
    width: "100%",
    flexDirection: "row",
    gap: spacing.xxs,
  },
  tabButton: {
    flex: 1,
    minWidth: 0,
    minHeight: layout.compactControlHeight,
    borderRadius: radius.sm,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: spacing.xxs,
    alignItems: "center",
    justifyContent: "center",
  },
  tabText: {
    fontSize: typography.meta,
    fontWeight: "500",
  },
  sourceFilterRow: {
    flexDirection: "row",
    gap: spacing.xs,
  },
  sourceFilterChip: {
    minHeight: layout.compactControlHeight,
    paddingHorizontal: spacing.m,
    borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
  },
  sourceFilterChipDisabled: {
    opacity: 0.45,
  },
  sourceFilterText: {
    fontSize: typography.meta,
    fontWeight: "500",
  },
  resultStack: {
    gap: spacing.l,
  },
  resultSection: {
    gap: spacing.s,
  },
  resultSectionAction: {
    fontSize: typography.meta,
  },
  historySection: {
    marginBottom: spacing.l,
  },
  historyHeader: {
    marginBottom: spacing.s,
  },
  headerAction: {
    minHeight: touch.minTarget,
    minWidth: touch.minTarget,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 8,
  },
  clearHistoryText: {
    fontSize: typography.meta,
  },
  historyList: {
    // 对齐桌面端：多列换行的圆角标签布局，不再一条占一行
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.xs,
  },
  historyItem: {
    // 桌面端样式移植：圆角胶囊（radius-full）+ 左词右 ×
    minHeight: touch.minTarget,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 14,
    paddingLeft: 12,
    paddingVertical: 2,
    borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
  },
  historyItemText: {
    fontSize: typography.body,
    maxWidth: 220,
  },
  historyItemDelete: {
    // 紧凑 X 图标：32×32 + 6px hitSlop = 44px 触控标准
    width: 32,
    height: 32,
    alignItems: "center",
    justifyContent: "center",
  },
  suggestionsSection: {
    marginBottom: spacing.l,
  },
  suggestionsHeader: {
    marginBottom: spacing.s,
  },
  genreSection: {
    gap: spacing.xs,
  },
  genreGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
    rowGap: spacing.xs,
  },
  genreTile: {
    width: "48.5%",
    height: 54,
    borderRadius: radius.lg,
    overflow: "hidden",
    justifyContent: "flex-end",
    padding: spacing.s,
  },
  genreLabel: {
    color: "#ffffff",
    fontSize: typography.body,
    fontWeight: "700",
    letterSpacing: 0.2,
  },
  suggestionsList: {
    gap: spacing.xs,
  },
  suggestionItem: {
    minHeight: touch.minTarget,
    flexDirection: "row",
    alignItems: "center",
    padding: spacing.s,
    borderRadius: radius.sm,
    gap: spacing.s,
  },
  suggestionText: {
    flex: 1,
    fontSize: typography.body,
  },
  suggestionType: {
    fontSize: typography.caption,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: radius.sm,
  },
});
