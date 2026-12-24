// SongList 的"移除"菜单：indexOf 找不到歌曲时不得兜底删第 0 行。
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { createLoader, mobileRequire, mobileRoot } = require("./helpers/loadTs.cjs");
const React = mobileRequire("react");
const { act, create } = mobileRequire("react-test-renderer");
global.IS_REACT_ACT_ENVIRONMENT = true;
const noop = () => {};

function setup({ loggerWarns }) {
  let sheetProps = null;
  const toasts = [];
  const load = createLoader({
    react: React,
    "react-native": { View: "View", Text: "Text", Pressable: "Pressable", ActivityIndicator: "ActivityIndicator",
      Alert: { alert() {} }, InteractionManager: { runAfterInteractions: f => f() },
      useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1 }),
      FlatList: "FlatList", StyleSheet: { create: v => v, hairlineWidth: 1, absoluteFill: {} }, Platform: { OS: "android" } },
    "lucide-react-native": new Proxy({}, { get: (_, n) => n }),
    "@react-native-async-storage/async-storage": { getItem: async () => null, setItem: async () => {} },
    "./CachedImage": { CachedImage: "Image" },
    "./DownloadQualityModal": { DownloadQualityModal: "DQM" },
    "./AddToLocalPlaylistModal": { AddToLocalPlaylistModal: "ATPM" },
    "./ActionMenuSheet": { ActionMenuSheet: props => { if (props.visible) sheetProps = props; return null; } },
    "./VariantPickerSheet": { VariantPickerSheet: "VPS" },
    "./IconButton": { IconButton: "IB" }, "./Touchable": { Touchable: "T" },
    "@/stores/favoritesStore": { useFavoritesStore: selector => selector({ isFavorite: () => false }) },
    "@/stores/downloadStore": { useDownloadStore: Object.assign(selector => selector({ downloadSong: noop }), { getState: () => ({ downloadSong: async () => ({ status: "success" }) }) }) },
    "@/stores/playerStore": { usePlayerStore: selector => selector({ currentSong: null }) },
    "@/stores/themeStore": { useThemeStore: selector => selector({ mode: "light", systemTheme: "light", accentColor: "#229955" }),
      getResolvedTheme: () => "light", getThemePalette: () => new Proxy({}, { get: () => "#123456" }) },
    "@/services/playerService": { queueSongToPlayNext: noop },
    "@/services/songQueueActions": { buildSongQueueActionLabels: () => ({ playNextLabel: "下一首播放" }) },
    "@/services/shareMusicService": {}, "@/services/hapticService": {},
    "@/services/downloadService": { getLastSelectQuality: async () => null },
    "@/services/downloadRecordSelectors": { selectDownloadProgress: () => null, selectDownloadStatus: () => null },
    "@/services/logger": { logger: { warn: (...args) => loggerWarns.push(args), info() {}, error() {} } },
    "@/services/wyMvService": { getCachedWySongMvId: () => null, resolveWySongMvId: async () => null },
    "@/navigation/navigationRef": {}, "@/utils/modalSequence": { afterModalDismiss: fn => fn() },
    "@/components/ui/Toast": { showToast: (...args) => toasts.push(args) },
  });
  const { SongList } = load(path.join(mobileRoot, "src/components/SongList.tsx"));
  return { SongList, sheet: () => sheetProps, toasts };
}

async function mount(SongList, props) {
  let tree;
  await act(async () => { tree = create(React.createElement(SongList, props)); });
  return tree;
}

test("移除菜单携带正确索引调用 onDelete", async () => {
  const warns = [];
  const { SongList, sheet } = setup({ loggerWarns: warns });
  const songs = Array.from({ length: 3 }, (_, id) => ({ source: "wy", id: String(id), name: `Song ${id}`, singer: "Artist" }));
  const removed = [];
  let tree;
  try {
    tree = await mount(SongList, { songs, onPlay: noop, onDelete: (song, index) => removed.push({ song, index }) });
    const moreButtons = tree.root.findAll(node => node.props.accessibilityLabel === "更多操作");
    assert.ok(moreButtons.length > 0, "行上应有菜单按钮");
    await act(async () => moreButtons[1].props.onPress({ stopPropagation() {}, nativeEvent: {} }));
    const removeItem = sheet().items.find(item => item.label === "移除");
    assert.ok(removeItem, "菜单里应有移除项");
    await act(async () => removeItem.onPress());
    assert.deepEqual(removed, [{ song: songs[1], index: 1 }], "正常路径应删除正确的行");
    assert.equal(warns.length, 0);
  } finally { if (tree) await act(async () => tree.unmount()); }
});

test("songs 数组被重建后（菜单闭包持旧 song 引用），移除不删第 0 行且失败可见", async () => {
  const warns = [];
  const { SongList, sheet, toasts } = setup({ loggerWarns: warns });
  const songs = Array.from({ length: 3 }, (_, id) => ({ source: "wy", id: String(id), name: `Song ${id}`, singer: "Artist" }));
  const removed = [];
  let tree;
  try {
    tree = await mount(SongList, { songs, onPlay: noop, onDelete: (song, index) => removed.push({ song, index }) });
    const moreButtons = tree.root.findAll(node => node.props.accessibilityLabel === "更多操作");
    // 先打开菜单（闭包捕获旧 songs 里的 song），再把数组整体换成重建引用
    await act(async () => moreButtons[1].props.onPress({ stopPropagation() {}, nativeEvent: {} }));
    const rebuilt = songs.map(song => ({ ...song }));
    await act(async () => tree.update(React.createElement(SongList, { songs: rebuilt, onPlay: noop, onDelete: (song, index) => removed.push({ song, index }) })));
    const removeItem = sheet().items.find(item => item.label === "移除");
    await act(async () => removeItem.onPress());
    assert.deepEqual(removed, [], "找不到索引时绝不能兜底调用 onDelete(0)");
    assert.equal(toasts.length, 1, "失败必须显式提示用户");
  } finally { if (tree) await act(async () => tree.unmount()); }
});
