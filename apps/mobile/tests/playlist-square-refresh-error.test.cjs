// 已有数据时下拉刷新失败必须显式暴露（Toast），不能依赖列表为空的错误分支。
const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { createLoader, mobileRequire, mobileRoot } = require("./helpers/loadTs.cjs");

const React = mobileRequire("react");
const { act, create } = mobileRequire("react-test-renderer");
global.IS_REACT_ACT_ENVIRONMENT = true;

const playlistsOf = category => Array.from({ length: 20 }, (_, index) => ({
  id: `${category}-${index}`,
  name: `歌单 ${index}`,
  coverImgUrl: "",
  picUrl: "",
  playCount: 1000 + index,
}));

function fixture({ fetchFailure }) {
  const toasts = [];
  let currentCategory = "全部";
  const load = createLoader({
    react: React,
    "react-native": {
      View: "View", Text: "Text", Pressable: "Pressable", ScrollView: "ScrollView",
      FlatList: ({ ListFooterComponent, ListHeaderComponent, renderItem, refreshControl, ...props }) =>
        React.createElement("FlatList", props, ListFooterComponent, refreshControl),
      RefreshControl: props => React.createElement("RefreshControl", props),
      ActivityIndicator: "ActivityIndicator",
      StyleSheet: { create: v => v, hairlineWidth: 1, absoluteFill: {} },
      useWindowDimensions: () => ({ width: 400, height: 800 }),
    },
    "@react-navigation/native": { useNavigation: () => ({ goBack() {} }) },
    "lucide-react-native": new Proxy({}, { get: (_, name) => String(name) }),
    "@/components/CachedImage": { CachedImage: "CachedImage" },
    "@/components/ScreenScaffold": { ScreenScaffold: ({ children }) => React.createElement("Scaffold", null, children) },
    "@/components/ScreenState": { ErrorState: "ErrorState", EmptyState: "EmptyState" },
    "@/components/Touchable": { Touchable: props => React.createElement("Touchable", props) },
    "@/components/ui/Toast": { showToast: (message) => { toasts.push(message); return 1; } },
    "@/services/hapticService": { hapticLight() {} },
    "@/services/themePaletteModel": { withAlpha: () => "#fff" },
    "@/navigation/navigationRef": { openPlaylistDetailScreen() {} },
    "@/stores/themeStore": {
      useThemeStore: selector => selector({ mode: "light", systemTheme: "light", accentColor: "green" }),
      getResolvedTheme: () => "light",
      getThemePalette: () => new Proxy({}, { get: () => "#123456" }),
    },
    "@/services/wyLeaderboardService": {
      WY_PLAYLIST_CATEGORIES: ["全部", "华语"],
      fetchWyPlaylistsByCategory: async (category) => {
        if (category === fetchFailure.category) throw fetchFailure.error;
        return { playlists: playlistsOf(category), hasMore: true };
      },
    },
  });
  const { PlaylistSquareScreen } = load(path.join(mobileRoot, "src/screens/PlaylistSquareScreen.tsx"));
  let tree;
  act(() => { tree = create(React.createElement(PlaylistSquareScreen)); });
  const refreshControl = () => tree.root.findByType("RefreshControl");
  return { tree, toasts, refreshControl, category: () => currentCategory };
}

test("首屏加载失败（列表为空）仍走 ErrorState 重试，不走 Toast", async () => {
  const h = fixture({ category: "全部", error: new Error("network down") });
  await act(async () => {});
  assert.equal(h.tree.root.findAllByType("ErrorState").length, 1, "空列表失败应显示错误态");
  assert.equal(h.toasts.length, 0, "首屏失败不应重复 Toast");
  await act(async () => h.tree.unmount());
});

test("已有数据时下拉刷新失败：列表保留并弹出 Toast 显式暴露", async () => {
  // 首屏"全部"成功已有数据；下拉刷新触发的仍是"全部"分类——为让刷新失败，
  // 让 fetch 第一次成功、之后固定失败。
  let firstCall = true;
  const toasts = [];
  const failure = { category: "__never__", error: new Error("refresh down") };
  const load = createLoader({
    react: React,
    "react-native": {
      View: "View", Text: "Text", Pressable: "Pressable", ScrollView: "ScrollView",
      FlatList: ({ ListFooterComponent, ListHeaderComponent, renderItem, refreshControl, ...props }) =>
        React.createElement("FlatList", props, ListFooterComponent, refreshControl),
      RefreshControl: props => React.createElement("RefreshControl", props),
      ActivityIndicator: "ActivityIndicator",
      StyleSheet: { create: v => v, hairlineWidth: 1, absoluteFill: {} },
      useWindowDimensions: () => ({ width: 400, height: 800 }),
    },
    "@react-navigation/native": { useNavigation: () => ({ goBack() {} }) },
    "lucide-react-native": new Proxy({}, { get: (_, name) => String(name) }),
    "@/components/CachedImage": { CachedImage: "CachedImage" },
    "@/components/ScreenScaffold": { ScreenScaffold: ({ children }) => React.createElement("Scaffold", null, children) },
    "@/components/ScreenState": { ErrorState: "ErrorState", EmptyState: "EmptyState" },
    "@/components/Touchable": { Touchable: props => React.createElement("Touchable", props) },
    "@/components/ui/Toast": { showToast: (message) => { toasts.push(message); return 1; } },
    "@/services/hapticService": { hapticLight() {} },
    "@/services/themePaletteModel": { withAlpha: () => "#fff" },
    "@/navigation/navigationRef": { openPlaylistDetailScreen() {} },
    "@/stores/themeStore": {
      useThemeStore: selector => selector({ mode: "light", systemTheme: "light", accentColor: "green" }),
      getResolvedTheme: () => "light",
      getThemePalette: () => new Proxy({}, { get: () => "#123456" }),
    },
    "@/services/wyLeaderboardService": {
      WY_PLAYLIST_CATEGORIES: ["全部", "华语"],
      fetchWyPlaylistsByCategory: async () => {
        if (firstCall) { firstCall = false; return { playlists: playlistsOf("全部"), hasMore: true }; }
        throw failure.error;
      },
    },
  });
  const { PlaylistSquareScreen } = load(path.join(mobileRoot, "src/screens/PlaylistSquareScreen.tsx"));
  let tree;
  await act(async () => { tree = create(React.createElement(PlaylistSquareScreen)); });
  await act(async () => {});
  assert.ok(tree.root.findAll(node => node.props && node.props.onRefresh !== undefined).length > 0, "首屏成功后应渲染 RefreshControl");
  const refresh = tree.root.find(node => node.props && node.props.onRefresh !== undefined);
  await act(async () => refresh.props.onRefresh());
  assert.equal(toasts.length, 1, "已有数据时刷新失败必须弹 Toast");
  assert.match(toasts[0], /refresh down/);
  // 错误态不渲染（列表保留），FlatList 仍在
  assert.equal(tree.root.findAllByType("ErrorState").length, 0);
  await act(async () => tree.unmount());
});

test("空列表首屏失败走 ErrorState 不弹 Toast", async () => {
  const h = fixture({ category: "全部", error: new Error("network down") });
  await act(async () => {});
  assert.equal(h.tree.root.findAllByType("ErrorState").length, 1);
  assert.equal(h.toasts.length, 0);
  await act(async () => h.tree.unmount());
});
