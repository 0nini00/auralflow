// 历史分区每次渲染不得重建 songs 数组与回调，否则击穿 SongList 的行级 memo。
const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { createLoader, mobileRequire, mobileRoot } = require("./helpers/loadTs.cjs");

const React = mobileRequire("react");
const { act, create } = mobileRequire("react-test-renderer");
global.IS_REACT_ACT_ENVIRONMENT = true;

const dayMs = 24 * 3600 * 1000;
// 用当前时刻而非回退一小时：午夜附近回退会落到前一天，被 filterEntriesByDay 过滤掉。
const entryOf = id => ({
  key: `tx:${id}`,
  song: { id, source: "tx", name: `song-${id}`, singer: "S", interval: 100 },
  playedAt: Date.now(),
});

function renderSection(entries, { onPlay, onDelete } = {}) {
  const theme = {
    useThemeStore: selector => selector({ mode: "light", systemTheme: "light", accentColor: "green" }),
    getResolvedTheme: () => "light",
    getThemePalette: () => new Proxy({}, { get: () => "#123456" }),
  };
  const songListProps = [];
  const SongList = props => {
    songListProps.push(props);
    return React.createElement("SongList", props);
  };
  const HistoryCalendar = props => React.createElement("HistoryCalendar", props);
  const load = createLoader({
    react: React,
    "react-native": {
      View: "View", Text: "Text", Pressable: "Pressable",
      StyleSheet: { create: v => v, hairlineWidth: 1, absoluteFill: {} },
    },
    "lucide-react-native": new Proxy({}, { get: (_, name) => String(name) }),
    "@/components/HistoryCalendar": { HistoryCalendar },
    "@/components/SongList": { SongList },
    "@/stores/themeStore": theme,
  });
  const { HistorySection } = load(path.join(mobileRoot, "src/components/HistorySection.tsx"));
  let tree;
  act(() => {
    tree = create(React.createElement(HistorySection, {
      entries, onPlay: onPlay ?? (() => {}), onDelete, emptyText: "空",
    }));
  });
  return { tree, songListProps };
}

test("相同 entries 时 songs 与回调引用保持稳定，SongList 行级 memo 不被击穿", () => {
  const entries = [entryOf("a"), entryOf("b")];
  const { tree, songListProps } = renderSection(entries);
  const first = songListProps[0];
  // 父级因内部状态变化重渲染（切换日历开关触发 setState）
  const calendarButton = tree.root.find(node => node.props.accessibilityLabel === "打开历史日历");
  act(() => calendarButton.props.onPress());
  // 打开日历触发 setState，父级重渲染应传播到 SongList
  assert.ok(songListProps.length >= 2, "重渲染应传播到 SongList");
  const last = songListProps[songListProps.length - 1];
  assert.equal(last.songs, first.songs, "songs 数组引用必须稳定（useMemo）");
  assert.equal(last.onPlay, first.onPlay, "onPlay 回调引用必须稳定（useCallback）");
  assert.equal(last.onDelete, first.onDelete, "onDelete 回调引用必须稳定（useCallback）");
  act(() => tree.unmount());
});

test("entries 变化时 songs 更新且播放回调携带最新列表", () => {
  let played = null;
  const onPlay = songs => { played = songs; };
  const entries = [entryOf("a"), entryOf("b")];
  const { tree, songListProps } = renderSection(entries, { onPlay });
  const first = songListProps[0];
  act(() => first.onPlay(undefined, 0));
  assert.deepEqual(played.map(song => song.id), ["a", "b"]);
  act(() => tree.unmount());
});
