// 搜索历史写入/读取失败必须降级为日志告警，不得把成功的搜索标成整体失败。
const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { createLoader, mobileRequire, mobileRoot } = require("./helpers/loadTs.cjs");

const React = mobileRequire("react");
const { act, create } = mobileRequire("react-test-renderer");
global.IS_REACT_ACT_ENVIRONMENT = true;

async function fixture({ historyError }) {
  const warns = [];
  const errors = [];
  const empty = () => ({ songs: [], artists: [], albums: [], playlists: [] });
  const themePalette = { text: "#123456", primary: "#229955", border: "#eee", danger: "#c00", surface: "#fff", surfaceMuted: "#f5f5f5", primaryInk: "#0a0" };
  const sessionState = {
    source: { category: "songs", platform: "wy" }, status: "ready",
    result: { ...empty(), songs: [{ id: "1", name: "Song", singer: "A", source: "wy" }] },
    hasMore: false,
  };
  const load = createLoader({
    react: React,
    "react-native": {
      View: "View", Text: "Text", Pressable: "Pressable", ScrollView: "ScrollView",
      TextInput: "TextInput", FlatList: "FlatList", ActivityIndicator: "ActivityIndicator",
      Platform: { OS: "android", select: v => v.android, Version: 34 },
      Appearance: { getColorScheme: () => "light" },
      StyleSheet: { create: v => v, hairlineWidth: 1, absoluteFill: {} },
      NativeModules: {},
    },
    zustand: mobileRequire("zustand"),
    "zustand/middleware": mobileRequire("zustand/middleware"),
    "react-native-track-player": {},
    "react-native-safe-area-context": { useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) },
    "react-native-device-info": { getTotalMemory: async () => 0 },
    "react-native-webview": { default: "WebView" },
    "@react-navigation/native": { createNavigationContainerRef: () => ({}), StackActions: { push() {}, replace() {} } },
    "lucide-react-native": new Proxy({}, { get: (_, name) => String(name) }),
    "react-native-linear-gradient": { LinearGradient: "Gradient" },
    "@/stores/themeStore": {
      useThemeStore: selector => selector({ mode: "light", systemTheme: "light", accentColor: "green" }),
      getResolvedTheme: () => "light",
      getThemePalette: () => themePalette,
    },
    "@/theme/tokens": new Proxy({}, { get: (t, k) => t[k] ?? { interaction: { pressedOpacity: 0.7, disabledOpacity: 0.4 } } }),
    "@/components/CachedImage": { CachedImage: "CachedImage" },
    "@d11/react-native-fast-image": { default: "FastImage" },
    "react-native-fs": {},
    "@react-native-async-storage/async-storage": { getItem: async () => null, setItem: async () => {} },
    "crypto-js": {},
    "node-forge": {},
    "@/components/ScreenScaffold": { ScreenScaffold: ({ children }) => React.createElement("Scaffold", null, children), ScreenScrollView: "ScrollView" },
    "@/components/LargeHeader": { LargeHeader: "LargeHeader" },
    "@/components/SectionHeader": { SectionHeader: "SectionHeader" },
    "@/components/SummaryCardGrid": { SummaryCardGrid: "SummaryCardGrid" },
    "@/components/ui/Toast": { showToast: () => 1 },
    "@/components/ScreenState": { EmptyState: "EmptyState", ErrorState: "ErrorState", LoadingState: "LoadingState" },
    "@/components/PlaybackErrorState": { PlaybackErrorState: "PlaybackErrorState" },
    "@/components/SongList": { SongList: props => React.createElement("SongList", props) },
    "@/components/SearchResultSections": {
      ArtistResultList: "Artists", AlbumResultList: "Albums", PlaylistResultList: "Playlists",
    },
    "@/services/searchSession": {
      createSearchResultCollector: () => states => states.find(s => s.source.category === "songs").result,
      createMobileSearchSession: (_query, onChange) => ({
        start: async () => { onChange([sessionState]); },
        dispose() {},
      }),
    },
    "@/services/playerService": {}, "@/services/playbackUiAction": {},
    "@/services/searchSuggestionService": { getSearchSuggestions: async () => [] },
    "@/services/searchHistoryService": {
      getSearchHistory: async () => { if (historyError.load) throw historyError.load; return []; },
      addSearchHistory: async () => { if (historyError.add) throw historyError.add; },
    },
    "@/services/logger": { logger: { warn: (...a) => warns.push(a), error: (...a) => errors.push(a), info() {} } },
    "@/navigation/navigationRef": {
      openAlbumDetailScreen() {}, openArtistDetailScreen() {}, openPlaylistDetailScreen() {},
      openSearchFallbackDetailScreen() {},
    },
    "@/services/searchDetailNavigation": {}, "@/services/searchFallbackDetailModel": {},
    "@/stores/searchQueryStore": { useSearchQueryStore: select => select({ setLastKeyword: () => {} }) },
  });
  const { SearchScreen } = load(path.join(mobileRoot, "src/screens/SearchScreen.tsx"));
  let tree;
  act(() => {
    tree = create(React.createElement(SearchScreen, { onInitialKeywordConsumed() {} }));
  });
  // 通过真实提交入口触发搜索：输入框 onChangeText + onSubmitEditing
  const input = tree.root.find(node => node.props.accessibilityLabel === "搜索关键词");
  await act(async () => input.props.onChangeText("song"));
  await act(async () => input.props.onSubmitEditing());
  return { tree, warns, errors };
}

test("历史写入失败：搜索结果仍渲染，无错误横幅，只记 warn 日志", async () => {
  const h = await fixture({ add: new Error("history write failed") });
  await act(async () => {});
  assert.equal(h.tree.root.findAllByType("ErrorState").length, 0, "搜索成功不得显示整体失败");
  assert.equal(h.tree.root.findAllByType("SongList").length > 0, true, "结果列表应正常渲染");
  assert.ok(h.warns.length > 0, "历史写入失败应降级为 warn 日志");
  assert.ok(h.warns.some(args => String(args[0]).includes("搜索历史")), "日志应标明是搜索历史问题");
  await act(async () => h.tree.unmount());
});

test("历史读取失败同样只降级告警，不污染搜索结果态", async () => {
  const h = await fixture({ load: new Error("history read failed") });
  await act(async () => {});
  assert.equal(h.tree.root.findAllByType("ErrorState").length, 0);
  await act(async () => h.tree.unmount());
});
