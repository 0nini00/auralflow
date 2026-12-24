const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { createLoader, mobileRequire, mobileRoot } = require('./helpers/loadTs.cjs');
const { createNativeRenderer } = require('./helpers/renderNative.cjs');

const React = mobileRequire('react');
const { act, create } = mobileRequire('react-test-renderer');
global.IS_REACT_ACT_ENVIRONMENT = true;

function flattenStyle(style) {
  if (Array.isArray(style)) return Object.assign({}, ...style.map(flattenStyle));
  return style || {};
}

test('M-P1-1: SongList 稳定行键在删除首行后保持其余行 key 不变，并安全区分重复曲目', async () => {
  const noop = () => {};
  const h = createNativeRenderer({
    './CachedImage': { CachedImage: 'Image' },
    './DownloadQualityModal': { DownloadQualityModal: 'DQM' },
    './AddToLocalPlaylistModal': { AddToLocalPlaylistModal: 'ATPM' },
    './ActionMenuSheet': { ActionMenuSheet: 'AMS' },
    './VariantPickerSheet': { VariantPickerSheet: 'VPS' },
    './IconButton': { IconButton: 'IB' },
    './Touchable': { Touchable: 'T' },
    '@/stores/favoritesStore': { useFavoritesStore: s => s({ isFavorite: () => false }) },
    '@/stores/downloadStore': { useDownloadStore: s => s({ downloadSong: noop }) },
    '@/stores/playerStore': { usePlayerStore: s => s({ currentSong: null }) },
    '@/services/playerService': { queueSongToPlayNext: noop },
    '@/services/shareMusicService': {},
    '@/services/hapticService': {},
    '@/services/logger': { logger: { warn() {}, error() {}, info() {} } },
    '@/services/wyMvService': { getCachedWySongMvId: () => null, resolveWySongMvId: async () => null },
    '@/services/downloadService': { getLastSelectQuality: async () => null },
    '@/navigation/navigationRef': {},
    '@/utils/modalSequence': {},
  });
  const { SongList } = h.load('src/components/SongList.tsx');
  const a = { source: 'wy', id: '1', name: 'A', singer: 'S' };
  const b = { source: 'wy', id: '2', name: 'B', singer: 'S' };
  const bDup = { source: 'wy', id: '2', name: 'B', singer: 'S' };

  let tree;
  try {
    await act(async () => {
      tree = create(React.createElement(SongList, { songs: [a, b, bDup], virtualized: true, onPlay: noop }));
    });
    const listBefore = tree.root.findByType('FlatList');
    const keyB = listBefore.props.keyExtractor(b, 1);
    const keyBDup = listBefore.props.keyExtractor(bDup, 2);
    assert.notEqual(keyB, keyBDup, '重复歌曲必须有区分后缀');

    await act(async () => {
      tree.update(React.createElement(SongList, { songs: [b, bDup], virtualized: true, onPlay: noop }));
    });
    const listAfter = tree.root.findByType('FlatList');
    assert.equal(listAfter.props.keyExtractor(b, 0), keyB, '删除第 0 行后，剩余曲目的行键不得漂移');
    assert.equal(listAfter.props.keyExtractor(bDup, 1), keyBDup);
  } finally {
    if (tree) await act(async () => tree.unmount());
  }
});

test('M-P1-2: MiniProgressBar 在 active=false 时暂停 4Hz 进度重渲染，恢复 active=true 后立即对齐进度', async () => {
  const player = { position: 10, duration: 100, currentSong: { source: 'wy', id: '1' } };
  const listeners = new Set();
  const usePlayerStore = selector =>
    React.useSyncExternalStore(
      listener => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      () => selector(player),
    );
  const timingCalls = [];
  const setValueCalls = [];
  class AnimatedValue {
    constructor(v) { this.value = v; }
    setValue(v) { this.value = v; setValueCalls.push(v); }
    stopAnimation() {}
  }
  let barRenders = 0;
  const load = createLoader({
    react: React,
    'react-native': {
      Animated: {
        Value: AnimatedValue,
        View: 'Animated.View',
        timing: (val, cfg) => ({ start: () => { timingCalls.push(cfg); val.value = cfg.toValue; }, stop() {} }),
      },
      Easing: { linear: x => x },
      StyleSheet: { create: x => x },
      View: 'View',
    },
    '@/stores/playerStore': { usePlayerStore },
    '@/stores/themeStore': {
      useThemeStore: s => s({ mode: 'dark', systemTheme: 'dark', accentColor: '#229955' }),
      getResolvedTheme: () => 'dark',
      getThemePalette: () => {
        barRenders += 1;
        return { primary: '#229955', surfaceMuted: '#222' };
      },
    },
  });
  const { MiniProgressBar } = load('src/components/MiniProgressBar.tsx');
  let tree;
  try {
    act(() => { tree = create(React.createElement(MiniProgressBar, { active: false })); });
    const baselineTiming = timingCalls.length;
    const baselineRenders = barRenders;

    act(() => {
      player.position = 25;
      listeners.forEach(fn => fn());
    });
    act(() => {
      player.position = 50;
      listeners.forEach(fn => fn());
    });
    assert.equal(barRenders, baselineRenders, 'active=false 时 4Hz position 更新不得触发 MiniProgressBar 重渲染');
    assert.equal(timingCalls.length, baselineTiming, 'active=false 时不得启动动画');

    act(() => { tree.update(React.createElement(MiniProgressBar, { active: true })); });
    assert.equal(setValueCalls.at(-1), 0.5, '恢复 active=true 后应直接对齐到当前进度');
  } finally {
    if (tree) act(() => tree.unmount());
  }
});

test('M-P1-3: DraggableQueueList 拖动把手暴露 TalkBack moveUp/moveDown 无障碍排序动作', () => {
  const queue = [
    { source: 'wy', id: 'a', name: '歌A', singer: '歌手A' },
    { source: 'wy', id: 'b', name: '歌B', singer: '歌手B' },
  ];
  const reordered = [];
  const gesture = {};
  for (const name of ['enabled', 'activateAfterLongPress', 'maxPointers', 'blocksExternalGesture', 'onStart', 'onUpdate', 'onFinalize']) {
    gesture[name] = () => gesture;
  }
  const FlatList = React.forwardRef(({ data, renderItem, ...props }, ref) =>
    React.createElement('FlatList', { ...props, ref }, data.map((item, index) =>
      React.createElement(React.Fragment, { key: item.key }, renderItem({ item, index })))),
  );
  const load = createLoader({
    react: React,
    'react-native': {
      AccessibilityInfo: { announceForAccessibility() {} },
      Alert: { alert() {} },
      AppState: { addEventListener: () => ({ remove() {} }) },
      FlatList,
      StyleSheet: { create: v => v, hairlineWidth: 1 },
      Text: 'Text',
      View: 'View',
    },
    'react-native-gesture-handler': { Gesture: { Native: () => ({}), Pan: () => gesture }, GestureDetector: 'GestureDetector' },
    'react-native-reanimated': {
      __esModule: true,
      default: { View: 'AnimatedView', FlatList },
      runOnJS: cb => cb,
      scrollTo() {},
      useAnimatedRef: () => React.useRef(null),
      useAnimatedScrollHandler: cb => cb,
      useAnimatedStyle: cb => cb(),
      useFrameCallback() {},
      useSharedValue: value => React.useRef({ value }).current,
      withTiming: value => value,
    },
    'lucide-react-native': { X: 'X', GripVertical: 'GripVertical' },
    '@/stores/playerStore': {
      usePlayerStore: {
        getState: () => ({
          queue,
          reorderQueue: (_q, from, to) => { reordered.push([from, to]); return true; },
        }),
      },
    },
    '@/components/SongList': { SongItem: 'SongItem' },
    '@/components/Touchable': { Touchable: 'Touchable' },
    '@/services/hapticService': { hapticLight() {} },
  });
  const { DraggableQueueList } = load('src/components/queue/DraggableQueueList.tsx');
  let tree;
  try {
    act(() => {
      tree = create(React.createElement(DraggableQueueList, {
        queue,
        currentIndex: 0,
        palette: { primaryInk: '#22aa66', textSubtle: '#888', surface: '#111', border: '#333', text: '#fff' },
        height: 300,
        enabled: true,
        onPlayItem() {},
        onRemoveItem() {},
      }));
    });
    const handles = tree.root.findAll(node => node.props.accessibilityRole === 'adjustable');
    assert.equal(handles.length, 2);
    assert.deepEqual(handles[0].props.accessibilityActions.map(a => a.name), ['moveDown']);
    assert.deepEqual(handles[1].props.accessibilityActions.map(a => a.name), ['moveUp']);
    act(() => handles[1].props.onAccessibilityAction({ nativeEvent: { actionName: 'moveUp' } }));
    assert.deepEqual(reordered, [[1, 0]]);
  } finally {
    if (tree) act(() => tree.unmount());
  }
});

test('M-P1-4: LyricView 尊重系统减弱动态效果、歌词行带无障碍语义且不硬截断，捏合除零安全', async () => {
  const timingCalls = [];
  const setFontSizeCalls = [];
  let pinchHandlers = null;
  class AnimatedValue {
    constructor(v) { this.value = v; }
    setValue(v) { this.value = v; }
    stopAnimation() {}
    interpolate(config) { return { config }; }
  }
  const FlatList = React.forwardRef((props, ref) => {
    React.useImperativeHandle(ref, () => ({ scrollToIndex() {}, scrollToOffset() {} }), []);
    return React.createElement('FlatList', props, props.data.map((item, index) =>
      React.createElement(React.Fragment, { key: props.keyExtractor(item, index) }, props.renderItem({ item, index }))));
  });
  const load = createLoader({
    react: React,
    'react-native': {
      AccessibilityInfo: {
        isReduceMotionEnabled: async () => true,
        addEventListener: () => ({ remove() {} }),
      },
      Animated: {
        Value: AnimatedValue,
        View: 'Animated.View',
        createAnimatedComponent: () => 'AnimatedView',
        timing: (val, cfg) => ({ start: () => { timingCalls.push(cfg); val.value = cfg.toValue; }, stop() {} }),
      },
      FlatList, View: 'View', Pressable: 'Pressable', Text: 'Text',
      PanResponder: { create: handlers => { pinchHandlers = handlers; return { panHandlers: handlers }; } },
      StyleSheet: { create: v => v },
    },
    '@/stores/lyricSettingsStore': {
      useLyricSettingsStore: select => select({
        fontSize: 20, showTranslation: true, activeColor: '', inactiveColor: '', lineGap: 4,
        fontFamily: '', textAlign: 'center', fontWeight: 700, textOpacity: 0.5,
        enableAnimation: true, animationIntensity: 'normal', chineseConversion: 'off',
        setFontSize: v => setFontSizeCalls.push(v),
      }),
      LYRIC_FONT_SIZE_MIN: 12,
      LYRIC_FONT_SIZE_MAX: 48,
    },
    '@/services/chineseConversionService': { convertChineseText: t => t },
    '@/services/logger': { logger: { warn() {} } },
  });
  const { LyricView } = load('src/components/LyricView.tsx');
  const lyrics = [
    { time: 0, text: '这是一句非常长的歌词内容不应该被强制截断', tr: 'Very long translation line' },
    { time: 5, text: '第二句歌词' },
  ];
  let tree;
  try {
    await act(async () => {
      tree = create(React.createElement(LyricView, {
        lyrics,
        currentLineIndex: 0,
        showTranslation: true,
        palette: { text: '#fff', textMuted: '#aaa', primaryInk: '#4c8' },
        onSeek() {},
      }));
    });
    timingCalls.length = 0;
    await act(async () => {
      tree.update(React.createElement(LyricView, {
        lyrics,
        currentLineIndex: 1,
        showTranslation: true,
        palette: { text: '#fff', textMuted: '#aaa', primaryInk: '#4c8' },
        onSeek() {},
      }));
    });
    assert.equal(timingCalls.length, 0, '系统开启减弱动态效果后不得启动行缩放动画');

    const lineButtons = tree.root.findAll(node => node.type === 'Pressable' && node.props.accessibilityRole === 'button');
    assert.equal(lineButtons.length, 2);
    assert.equal(lineButtons[1].props.accessibilityState.selected, true);
    const texts = tree.root.findAllByType('Text');
    assert.ok(texts.every(node => node.props.numberOfLines === undefined), '歌词行不应强制 numberOfLines 截断');

    // 捏合起始距离为 0 时不得产生 NaN
    act(() => {
      pinchHandlers.onPanResponderMove({ nativeEvent: { touches: [{ pageX: 10, pageY: 10 }, { pageX: 10, pageY: 10 }] } }, { numberActiveTouches: 2 });
      pinchHandlers.onPanResponderMove({ nativeEvent: { touches: [{ pageX: 0, pageY: 0 }, { pageX: 50, pageY: 0 }] } }, { numberActiveTouches: 2 });
      pinchHandlers.onPanResponderRelease();
    });
    assert.ok(setFontSizeCalls.every(size => Number.isFinite(size)), '捏合除零后不得写入 NaN 字号');
  } finally {
    if (tree) await act(async () => tree.unmount());
  }
});

test('M-P1-5: ImmersiveLyricsScreen 指示点为可交互 tab，封面菜单使用 chromePalette', async t => {
  const { createImmersiveScreen } = require('./helpers/immersiveScreen.cjs');
  const h = await createImmersiveScreen(t, {
    controller: {
      palette: { background: '#000', primary: '#5a8', text: '#ffffff', textMuted: '#aaa', surfaceMuted: '#222222' },
      chromePalette: { background: '#fff', surface: '#fff', surfaceMuted: '#f1f5f9', border: '#ddd', primary: '#5a8', text: '#111111', textMuted: '#666' },
    },
  });
  const tabs = h.root.root.findAll(node => node.type === 'Pressable' && node.props.accessibilityRole === 'tab');
  assert.deepEqual(tabs.map(n => n.props.accessibilityLabel), ['封面页', '歌词页']);
  assert.equal(tabs[0].props.accessibilityState.selected, true);

  const downloadCover = h.root.root.find(node => node.props.accessibilityLabel === '下载封面');
  assert.equal(flattenStyle(downloadCover.props.style).backgroundColor, '#f1f5f9');
});

test('M-P1-6: BatchActionBar 支持关闭底部双重 inset，且 Android 触控热区与深色边框规范一致', () => {
  const { controlHitSlop } = createLoader({})('src/theme/controlTokens.ts');
  const compactSlop = controlHitSlop('compact');
  assert.equal(36 + compactSlop.top + compactSlop.bottom, 48, 'compact IconButton 热区应达到 Android 48dp');

  const load = createLoader({
    react: React,
    'react-native': {
      View: 'View', Text: 'Text',
      StyleSheet: { create: x => x, hairlineWidth: 1 },
    },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ bottom: 34 }) },
    '@react-navigation/native': { NavigationContext: React.createContext(undefined) },
    'lucide-react-native': { Check: 'Check', X: 'X' },
    '@/components/Touchable': { Touchable: 'Touchable' },
    '@/stores/themeStore': {
      useThemeStore: s => s({ mode: 'dark', systemTheme: 'dark', accentColor: '#22aa66' }),
      getResolvedTheme: () => 'dark',
      getThemePalette: () => ({ surface: '#111', border: '#333', text: '#fff', textMuted: '#aaa', textSubtle: '#777', surfaceMuted: '#222', primaryInk: '#4c8' }),
    },
    '@/services/themePaletteModel': { withAlpha: c => c },
    '@/services/hapticService': { hapticLight() {} },
  });
  const { BatchActionBar } = load('src/components/BatchActionBar.tsx');
  let tree;
  try {
    act(() => {
      tree = create(React.createElement(BatchActionBar, {
        headerText: '已选 1 首',
        selectAllLabel: '全选',
        onToggleSelectAll() {},
        onExit() {},
        applyBottomInset: false,
        actions: [],
      }));
    });
    const rootStyle = flattenStyle(tree.root.findAllByType('View')[0].props.style);
    assert.ok(rootStyle.paddingBottom < 34, `applyBottomInset=false 时不应叠加 34dp insets.bottom，实际=${rootStyle.paddingBottom}`);
  } finally {
    if (tree) act(() => tree.unmount());
  }

  for (const rel of [
    'src/screens/immersive/ImmersiveMoreMenu.tsx',
    'src/components/AddToLocalPlaylistModal.tsx',
    'src/components/ImportPlaylistLinkModal.tsx',
    'src/components/library/PlaylistsSection.tsx',
  ]) {
    const src = fs.readFileSync(path.join(mobileRoot, rel), 'utf8');
    assert.doesNotMatch(src, /borderBottomColor:\s*["']rgba\(0,\s*0,\s*0,\s*0\.06\)["']/, `${rel} 不得硬编码浅色专用黑透明边框`);
  }

  const mvSrc = fs.readFileSync(path.join(mobileRoot, 'src/screens/MvPlayerScreen.tsx'), 'utf8');
  assert.match(mvSrc, /accessibilityActions=\{/);
  assert.match(mvSrc, /accessibilityValue=\{\{/);
  assert.match(mvSrc, /minHeight:\s*44/);

  const commentsSrc = fs.readFileSync(path.join(mobileRoot, 'src/screens/immersive/ImmersiveCommentsSheet.tsx'), 'utf8');
  assert.match(commentsSrc, /accessibilityLabel="发表评论"/);
  assert.match(commentsSrc, /insetsBottom/);
});
