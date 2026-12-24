const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { createLoader, deferred, mobileRequire, mobileRoot } = require('./helpers/loadTs.cjs');
const { React, renderer, host, createNativeRenderer } = require('./helpers/renderNative.cjs');
const { createImmersiveScreen } = require('./helpers/immersiveScreen.cjs');

const { act, create } = renderer;
global.IS_REACT_ACT_ENVIRONMENT = true;

function flattenStyle(style) {
  if (Array.isArray(style)) return Object.assign({}, ...style.map(flattenStyle));
  return style || {};
}

test('Item 7: ToastHost 叠加安全区 top/left/right，避免被状态栏或横屏挖孔遮挡', async () => {
  let insets = { top: 44, bottom: 34, left: 0, right: 0 };
  const origSetTimeout = global.setTimeout;
  const timers = [];
  global.setTimeout = (fn, ms) => {
    const id = origSetTimeout(() => {}, 0);
    timers.push(id);
    return id;
  };
  class AnimatedValue {
    constructor(v) { this.value = v; }
    interpolate() { return 0; }
  }
  let tree;
  try {
    const load = createLoader({
      react: React,
      'react-native': {
        Animated: {
          Value: AnimatedValue,
          View: host('Animated.View'),
          timing: () => ({ start() {} }),
        },
        Easing: { out: fn => fn, cubic: x => x },
        Pressable: host('Pressable'),
        StyleSheet: { create: x => x },
        Text: host('Text'),
        View: host('View'),
      },
      'react-native-safe-area-context': { useSafeAreaInsets: () => insets },
      'lucide-react-native': new Proxy({}, { get: (_, name) => host(String(name)) }),
      '@/stores/themeStore': {
        useThemeStore: s => s({ mode: 'light', systemTheme: 'light', accentColor: '#17a34a' }),
        getResolvedTheme: () => 'light',
        getThemePalette: () => ({ isDark: false }),
      },
    });
    const { ToastHost, showToast } = load('src/components/ui/Toast.tsx');
    await act(async () => {
      tree = create(React.createElement(ToastHost));
    });
    await act(async () => {
      showToast('已保存设置');
    });
    const hostView = tree.root.findAllByType('View')[0];
    const portraitStyle = flattenStyle(hostView.props.style);
    assert.equal(portraitStyle.top, 44 + 8, '竖屏 top 应为 insets.top + spacing.xs');
    assert.equal(portraitStyle.left, 16);
    assert.equal(portraitStyle.right, 16);

    insets = { top: 20, bottom: 21, left: 48, right: 44 };
    await act(async () => {
      tree.update(React.createElement(ToastHost));
    });
    const landscapeStyle = flattenStyle(tree.root.findAllByType('View')[0].props.style);
    assert.equal(landscapeStyle.top, 20 + 8);
    assert.equal(landscapeStyle.left, 48, '横屏挖孔侧应按 insets.left 让位');
    assert.equal(landscapeStyle.right, 44, '横屏挖孔侧应按 insets.right 让位');
  } finally {
    if (tree) await act(async () => tree.unmount());
    for (const id of timers) clearTimeout(id);
    global.setTimeout = origSetTimeout;
  }
});

test('Item 8: SearchScreen 点击清空（x）终止在途会话并完整重置回初始风格浏览视图', async () => {
  const empty = () => ({ songs: [], artists: [], albums: [], playlists: [] });
  const pure = createLoader({ './musicApi': { emptySearchResults: empty } });
  const { createSearchResultCollector } = pure('src/services/searchSession.ts');
  let notify;
  let disposed = 0;
  const startGate = deferred();
  const readyState = {
    source: { category: 'songs', platform: 'wy' },
    status: 'ready',
    result: { ...empty(), songs: [{ id: '1', name: '晴天', singer: '周杰伦', source: 'wy' }] },
    hasMore: false,
  };
  const base = createNativeRenderer();
  const results = name => ({ ListHeaderComponent, ListFooterComponent, ...props }) =>
    React.createElement(name, props, ListHeaderComponent, ListFooterComponent);
  const setLastKeyword = () => {};
  const mocks = {
    'react-native': { ...base.native, TextInput: host('TextInput') },
    'react-native-linear-gradient': { LinearGradient: host('Gradient') },
    '@/components/ScreenScaffold': { ScreenScaffold: host('Scaffold'), ScreenScrollView: host('ScrollView') },
    '@/components/LargeHeader': { LargeHeader: host('LargeHeader') },
    '@/components/SectionHeader': { SectionHeader: host('SectionHeader') },
    '@/components/SummaryCardGrid': { SummaryCardGrid: host('SummaryCardGrid') },
    '@/components/ui/Toast': { showToast() {} },
    '@/components/ScreenState': { EmptyState: host('Empty'), ErrorState: host('Error'), LoadingState: host('Loading') },
    '@/components/PlaybackErrorState': { PlaybackErrorState: host('PlaybackError') },
    '@/components/SongList': { SongList: results('SongList') },
    '@/components/SearchResultSections': { ArtistResultList: results('Artists'), AlbumResultList: results('Albums'), PlaylistResultList: results('Playlists') },
    '@/services/searchSession': {
      createSearchResultCollector,
      createMobileSearchSession: (_query, onChange) => {
        notify = onChange;
        return {
          start: async () => {
            onChange([readyState]);
            await startGate.promise;
          },
          dispose: () => { disposed += 1; },
        };
      },
    },
    '@/services/playerService': {},
    '@/services/playbackUiAction': {},
    '@/services/searchSuggestionService': { getSearchSuggestions: async () => [] },
    '@/services/searchHistoryService': { getSearchHistory: async () => ['旧搜索'], addSearchHistory: async () => {} },
    '@/services/logger': { logger: { error() {}, warn() {} } },
    '@/navigation/navigationRef': {},
    '@/services/searchDetailNavigation': {},
    '@/services/searchFallbackDetailModel': {},
    '@/stores/searchQueryStore': { useSearchQueryStore: select => select({ setLastKeyword }) },
  };
  const { SearchScreen } = createNativeRenderer(mocks).load('src/screens/SearchScreen.tsx');
  let tree;
  try {
    await act(async () => {
      tree = create(React.createElement(SearchScreen, { onNavigateToPlayer() {} }));
    });
    const input = tree.root.findByProps({ accessibilityLabel: '搜索关键词' });
    await act(async () => { input.props.onChangeText('晴天'); });
    await act(async () => { void input.props.onSubmitEditing(); await Promise.resolve(); });
    assert.equal(tree.root.findAllByType('SongList').length, 1, '提交后应展示搜索结果');

    const clearBtn = tree.root.findByProps({ accessibilityLabel: '清空搜索词' });
    await act(async () => { clearBtn.props.onPress(); });
    assert.equal(disposed, 1, '清空必须释放进行中的搜索会话');
    assert.equal(tree.root.findByProps({ accessibilityLabel: '搜索关键词' }).props.value, '');
    assert.equal(tree.root.findAllByType('SongList').length, 0, '清空后不得残留搜索结果列表');
    assert.equal(tree.root.findAllByType('Loading').length, 0);
    assert.equal(
      tree.root.findAllByType('SectionHeader').some(n => n.props.title === '按风格浏览'),
      true,
      '清空后应回到「按风格浏览」初始视图',
    );
    assert.equal(
      tree.root.findAllByType('SectionHeader').some(n => n.props.title === '搜索历史'),
      true,
      '清空后应恢复搜索历史视图',
    );

    // 迟到的旧会话回包与结束不得复活搜索结果
    await act(async () => {
      notify([readyState]);
      startGate.resolve();
      await Promise.resolve();
    });
    assert.equal(tree.root.findAllByType('SongList').length, 0, '旧会话迟到回调不得污染已清空状态');
  } finally {
    if (tree) await act(async () => tree.unmount());
  }
});

test('Item 9: LyricSettingsScreen 在浅色主题下预览区固定采用深色底板与暗色排版调色板', () => {
  const paletteModel = createLoader({})('src/services/themePaletteModel.ts');
  const darkPalette = paletteModel.buildThemePalette('dark', '#17a34a');
  const lightPalette = paletteModel.buildThemePalette('light', '#17a34a');
  const lyricState = {
    fontSize: 18, lineGap: 8, textOpacity: 0.7, activeColor: '#ffffff', inactiveColor: '',
    fontFamily: '', textAlign: 'center', fontWeight: 700, manualOffsetMs: 0,
    coverSpin: true, showLyricProgress: true, enableAnimation: false,
    animationIntensity: 'normal', showTranslation: true,
    setShowTranslation() {}, setActiveColor() {}, setInactiveColor() {}, setFontFamily() {},
    setCoverSpin() {}, setShowLyricProgress() {}, setTextOpacity() {}, setEnableAnimation() {},
    setAnimationIntensity() {},
  };
  const load = createLoader({
    react: React,
    'opencc-js': mobileRequire('opencc-js'),
    'react-native': {
      View: 'View', Text: 'Text', Pressable: 'Pressable', Switch: 'Switch',
      StyleSheet: { create: x => x, hairlineWidth: 1 },
      Platform: { OS: 'android', select: o => o.android ?? o.default },
    },
    '@/stores/themeStore': {
      useThemeStore: select => select({ mode: 'light', systemTheme: 'light', accentColor: '#17a34a' }),
      getResolvedTheme: () => 'light',
      getThemePalette: (resolved, accent) => paletteModel.buildThemePalette(resolved, accent),
    },
    '@/stores/lyricSettingsStore': {
      useLyricSettingsStore: select => select(lyricState),
      FONT_OPTIONS: [], ACTIVE_COLOR_PRESETS: [], INACTIVE_COLOR_PRESETS: [],
    },
    '@/stores/playerStore': { usePlayerStore: select => select({ lyrics: [] }) },
    '@/hooks/useLyricLineIndex': { useLyricLineIndex: () => -1 },
    '@/services/lyricOverlayAppearance': { syncLyricOverlayTextAppearance: async () => {} },
    '@/components/settings/SettingsCard': { SettingsCard: host('SettingsCard') },
    '@/components/settings/PaletteSlider': { PaletteSlider: host('PaletteSlider') },
  });
  const { LyricSettingsContent } = load('src/screens/LyricSettingsScreen.tsx');
  let tree;
  try {
    act(() => { tree = create(React.createElement(LyricSettingsContent)); });
    const activePreviewText = tree.root.findAllByType('Text').find(n => n.props.children === '长亭外 古道边 芳草碧连天');
    const inactivePreviewText = tree.root.findAllByType('Text').find(n => n.props.children === '晚风拂柳笛声残 夕阳山外山');
    assert.ok(activePreviewText && inactivePreviewText);
    const previewBox = activePreviewText.parent;
    const boxStyle = flattenStyle(previewBox.props.style);
    assert.equal(boxStyle.backgroundColor, darkPalette.background, '浅色主题下预览底板应为深色');
    assert.notEqual(boxStyle.backgroundColor, lightPalette.surfaceMuted);
    assert.equal(boxStyle.borderColor, darkPalette.border);
    assert.equal(flattenStyle(inactivePreviewText.props.style).color, darkPalette.textMuted, '默认非当前行预览色应取暗色调色板');
  } finally {
    if (tree) act(() => tree.unmount());
  }
});

test('Item 10: wyMvService resolveWySongMvId 支持匿名补查、并发去重、结果缓存、200条上限与错误不缓存', async () => {
  const calls = [];
  let handler = async () => ({ code: 200, songs: [{ id: 1001, mv: 556677 }] });
  const load = createLoader({
    './wyAccountService': { getWyCookie: async () => '' },
    './wyPlaylistService': {
      postWyWeapi: async (...args) => {
        calls.push(args);
        return handler(...args);
      },
    },
  });
  const mv = load('src/services/wyMvService.ts');
  mv.__clearWyMvIdCacheForTests();

  // 非网易云与自带 mvId 零网络
  assert.equal(mv.getCachedWySongMvId({ source: 'tx', id: '1' }), null);
  assert.equal(await mv.resolveWySongMvId({ source: 'tx', id: '1' }), null);
  assert.equal(mv.getCachedWySongMvId({ source: 'wy', id: '10', mvId: '888' }), '888');
  assert.equal(await mv.resolveWySongMvId({ source: 'wy', id: '10', mvId: '888' }), '888');
  assert.equal(calls.length, 0);

  // 并发去重 + 匿名 /v3/song/detail + 缓存命中
  const gate = deferred();
  handler = async () => {
    await gate.promise;
    return { code: 200, songs: [{ id: 1001, mv: 556677 }] };
  };
  assert.equal(mv.getCachedWySongMvId({ source: 'wy', id: '1001' }), undefined);
  const p1 = mv.resolveWySongMvId({ source: 'wy', id: '1001' });
  const p2 = mv.resolveWySongMvId({ source: 'wy', id: '1001' });
  gate.resolve();
  assert.deepEqual(await Promise.all([p1, p2]), ['556677', '556677']);
  assert.equal(calls.length, 1, '并发补查同一曲目必须去重');
  assert.equal(calls[0][0], '/v3/song/detail');
  assert.deepEqual(calls[0][1], { c: '[{"id":1001}]', ids: '[1001]' });
  assert.equal(calls[0][2], '');
  assert.equal(calls[0][3].pcCookie, false);
  assert.equal(mv.getCachedWySongMvId({ source: 'wy', id: '1001' }), '556677');
  assert.equal(await mv.resolveWySongMvId({ source: 'wy', id: '1001' }), '556677');
  assert.equal(calls.length, 1, '命中缓存后不应再发起网络请求');

  // 明确无 MV (mv=0) 缓存为 null；网络错误不缓存以便后续重试
  handler = async () => ({ code: 200, songs: [{ id: 1002, mv: 0 }] });
  assert.equal(await mv.resolveWySongMvId({ source: 'wy', id: '1002' }), null);
  assert.equal(mv.getCachedWySongMvId({ source: 'wy', id: '1002' }), null);
  assert.equal(await mv.resolveWySongMvId({ source: 'wy', id: '1002' }), null);
  assert.equal(calls.length, 2);

  handler = async () => { throw new Error('network down'); };
  await assert.rejects(() => mv.resolveWySongMvId({ source: 'wy', id: '1003' }), /network down/);
  assert.equal(mv.getCachedWySongMvId({ source: 'wy', id: '1003' }), undefined, '网络错误不得缓存');

  // 200 条上限淘汰最旧条目
  mv.__clearWyMvIdCacheForTests();
  calls.length = 0;
  for (let i = 1; i <= 205; i += 1) {
    await mv.resolveWySongMvId({ source: 'wy', id: String(i), mvId: String(9000 + i) });
  }
  assert.equal(mv.getCachedWySongMvId({ source: 'wy', id: '1' }), undefined, '超过 200 条后最旧条目应被淘汰');
  assert.equal(mv.getCachedWySongMvId({ source: 'wy', id: '205' }), '9205');
});

test('Item 10: ImmersiveLyricsScreen 与 SongList 在缺少 mvId 时自动补查并展示「播放 MV」', async t => {
  // 1) ImmersiveLyricsScreen 激活时补查
  const openedMvs = [];
  const resolveGate = deferred();
  let lookupCount = 0;
  const h = await createImmersiveScreen(t, {
    controller: {
      currentSong: { id: '2001', source: 'wy', name: '旧曲目', singer: '歌手' },
    },
    navigation: {
      openMvPlayerScreen: params => openedMvs.push(params),
      openSimilarSongsScreen() {},
    },
    wyMvService: {
      getCachedWySongMvId: () => undefined,
      resolveWySongMvId: async () => {
        lookupCount += 1;
        return resolveGate.promise;
      },
    },
  });
  assert.equal(lookupCount, 1);
  assert.equal(h.props('ImmersiveMoreMenu').onPlayMv, undefined);
  await act(async () => {
    resolveGate.resolve('778899');
    await Promise.resolve();
  });
  const onPlayMv = h.props('ImmersiveMoreMenu').onPlayMv;
  assert.equal(typeof onPlayMv, 'function', '补查到 mvId 后应立即可用「播放 MV」');
  onPlayMv();
  assert.equal(openedMvs[0]?.mvId, '778899');

  // 2) SongList 打开更多菜单时补查
  let sheetProps = null;
  const listOpenedMvs = [];
  let listLookups = 0;
  const listGate = deferred();
  const noop = () => {};
  const songListRenderer = createNativeRenderer({
    './CachedImage': { CachedImage: host('Image') },
    './DownloadQualityModal': { DownloadQualityModal: host('DQM') },
    './AddToLocalPlaylistModal': { AddToLocalPlaylistModal: host('ATPM') },
    './ActionMenuSheet': { ActionMenuSheet: props => { if (props.visible) sheetProps = props; return null; } },
    './VariantPickerSheet': { VariantPickerSheet: host('VPS') },
    './IconButton': { IconButton: host('IB') },
    './Touchable': { Touchable: host('T') },
    '@/stores/favoritesStore': { useFavoritesStore: s => s({ isFavorite: () => false }) },
    '@/stores/downloadStore': { useDownloadStore: Object.assign(s => s({ downloadSong: noop }), { getState: () => ({ downloads: [], downloading: [], failedDownloads: [] }) }) },
    '@/stores/playerStore': { usePlayerStore: s => s({ currentSong: null }) },
    '@/services/playerService': { queueSongToPlayNext: noop },
    '@/services/shareMusicService': {},
    '@/services/hapticService': {},
    '@/services/logger': { logger: { warn() {}, error() {}, info() {} } },
    '@/services/downloadService': { getLastSelectQuality: async () => null },
    '@/services/wyMvService': {
      getCachedWySongMvId: () => undefined,
      resolveWySongMvId: async () => {
        listLookups += 1;
        return listGate.promise;
      },
    },
    '@/navigation/navigationRef': { openMvPlayerScreen: params => listOpenedMvs.push(params) },
    '@/utils/modalSequence': { afterModalDismiss: fn => fn() },
    '@/components/ui/Toast': { showToast: noop },
  });
  const { SongList } = songListRenderer.load('src/components/SongList.tsx');
  const song = { id: '3001', source: 'wy', name: '旧歌单曲', singer: '歌手' };
  let tree;
  try {
    await act(async () => {
      tree = create(React.createElement(SongList, { songs: [song], onPlay: noop }));
    });
    assert.equal(listLookups, 0, '未打开菜单前不应触发补查');
    const moreBtn = tree.root.findByProps({ accessibilityLabel: '更多操作' });
    await act(async () => { moreBtn.props.onPress({ stopPropagation() {}, nativeEvent: {} }); });
    assert.equal(listLookups, 1, '打开菜单后应静默补查一次');
    await act(async () => {
      listGate.resolve('665544');
      await Promise.resolve();
    });
    const mvItem = sheetProps.items.find(item => item.label === '播放 MV');
    assert.ok(mvItem, '补查到 mvId 后菜单应显示「播放 MV」');
    mvItem.onPress();
    assert.equal(listOpenedMvs[0]?.mvId, '665544');
  } finally {
    if (tree) await act(async () => tree.unmount());
  }
});

test('Item 11: AppShell 与 BatchActionBar 协作消除双重底部安全区与无歌底边悬空', async () => {
  let currentSong = null;
  let routeState = { index: 0, routes: [{ name: 'PlaylistDetail' }] };
  const load = createLoader({
    react: React,
    'react-native': {
      View: host('View'),
      Text: host('Text'),
      StatusBar: host('StatusBar'),
      StyleSheet: { create: x => x, hairlineWidth: 1 },
      BackHandler: { addEventListener: () => ({ remove() {} }) },
      Keyboard: { addListener: () => ({ remove() {} }) },
    },
    'react-native-safe-area-context': {
      SafeAreaView: host('SafeAreaView'),
      useSafeAreaInsets: () => ({ top: 24, bottom: 34, left: 0, right: 0 }),
    },
    '@react-navigation/native': { NavigationContext: React.createContext(undefined) },
    'lucide-react-native': { Check: host('Check'), X: host('X') },
    '@/components/Touchable': { Touchable: host('Touchable') },
    '@/components/AppBackground': { AppBackground: host('AppBackground') },
    '@/components/BackgroundPlaybackGuard': { BackgroundPlaybackGuard: host('Guard') },
    '@/components/PageHeader': { PageHeader: host('PageHeader') },
    '@/components/PlayerBar': { PlayerBar: host('PlayerBar') },
    '@/components/ui/Toast': { ToastHost: host('ToastHost') },
    '@/stores/themeStore': {
      useThemeStore: s => s({ mode: 'dark', systemTheme: 'dark', accentColor: '#22aa66' }),
      getResolvedTheme: () => 'dark',
      getThemePalette: () => ({
        background: '#0b0f0d', surface: '#121815', border: '#26312c', text: '#fff',
        textMuted: '#aaa', textSubtle: '#777', surfaceMuted: '#19211d', primaryInk: '#6fe7ac',
        statusBar: 'light-content',
      }),
    },
    '@/stores/playerStore': { usePlayerStore: s => s({ currentSong }) },
    '@/services/themePaletteModel': { withAlpha: c => c },
    '@/services/hapticService': { hapticLight() {} },
    '@/navigation/navigationRef': {
      navigationRef: {
        getRootState: () => routeState,
        isReady: () => true,
        canGoBack: () => true,
        goBack() {},
        addListener: () => () => {},
      },
      openPlayerScreen() {},
    },
  });
  const { AppShell } = load('src/components/AppShell.tsx');
  const { BatchActionBar } = load('src/components/BatchActionBar.tsx');

  let tree;
  try {
    // 1) 无歌 + push 页未开启多选：AppShell 内容区保留 34dp 底部安全区
    await act(async () => {
      tree = create(React.createElement(AppShell, null, React.createElement('View', { testID: 'screen' })));
    });
    const contentBefore = tree.root.findByType('AppBackground').children[0];
    assert.equal(flattenStyle(contentBefore.props.style).paddingBottom, 34);

    // 2) 无歌 + push 页开启多选：BatchActionBar 认领安全区，AppShell 释放 paddingBottom（不悬空也不叠加）
    await act(async () => {
      tree.update(
        React.createElement(
          AppShell,
          null,
          React.createElement(BatchActionBar, {
            headerText: '已选 1 首',
            onExit() {},
            applyBottomInset: true,
            actions: [],
          }),
        ),
      );
    });
    const contentDuring = tree.root.findByType('AppBackground').children[0];
    assert.equal(flattenStyle(contentDuring.props.style).paddingBottom, undefined, 'BatchActionBar 挂载时 AppShell 不得再垫底');
    const barDuring = flattenStyle(tree.root.findByType(BatchActionBar).findAllByType('View')[0].props.style);
    assert.equal(barDuring.paddingBottom, 34 + 8, 'BatchActionBar 自身只加一次 insets.bottom');

    // 3) 有歌（存在 playerDock）：BatchActionBar 不加 insets.bottom
    currentSong = { id: '1', source: 'wy', name: 'A', singer: 'S' };
    await act(async () => {
      tree.update(
        React.createElement(
          AppShell,
          null,
          React.createElement(BatchActionBar, {
            headerText: '已选 1 首',
            onExit() {},
            applyBottomInset: true,
            actions: [],
          }),
        ),
      );
    });
    const barWithPlayer = flattenStyle(tree.root.findByType(BatchActionBar).findAllByType('View')[0].props.style);
    assert.ok(barWithPlayer.paddingBottom < 34, 'playerDock 已消费底部安全区时 BatchActionBar 不得重复叠加');
  } finally {
    if (tree) await act(async () => tree.unmount());
  }
});

test('Item 11: DownloadList 已完成项展示「移除记录」「删除文件」文字按钮，移除记录弹出 Toast；5 个透明 Modal 具备 statusBarTranslucent', async () => {
  const toasts = [];
  const removedRecords = [];
  const removedFiles = [];
  const alerts = [];
  const noop = () => {};
  const base = createNativeRenderer();
  const SectionList = ({ sections, renderItem }) =>
    React.createElement(
      'SectionList',
      { sections },
      sections.flatMap(section =>
        section.data.map((item, index) =>
          React.createElement(React.Fragment, { key: `${section.kind}:${index}` }, renderItem({ item, index, section })),
        ),
      ),
    );
  const h = createNativeRenderer({
    'react-native': {
      ...base.native,
      SectionList,
      Alert: { alert: (...args) => alerts.push(args) },
    },
    '@/stores/downloadStore': {
      useDownloadStore: selector => selector({
        removeDownloadRecord: async (song, q) => { removedRecords.push([song.id, q]); },
        removeDownload: async (song, q) => { removedFiles.push([song.id, q]); },
        cancelDownload: noop,
        pauseDownload: noop,
        resumeDownload: noop,
        downloadSong: noop,
        removeFailedDownload: noop,
        retryFailedDownloads: async () => {},
      }),
    },
    '@/stores/playerStore': { usePlayerStore: { getState: () => ({ play: noop }) } },
    '@/components/IconButton': { IconButton: host('IconButton') },
    '@/components/ActionButton': { ActionButton: host('ActionButton') },
    '@/components/PlaybackErrorState': { PlaybackErrorState: host('PlaybackErrorState') },
    '@/components/CachedImage': { CachedImage: host('Image') },
    '@/components/Touchable': { Touchable: host('Touchable') },
    '@/components/ui/Toast': { showToast: (...args) => toasts.push(args) },
    '@/services/downloadListMetadataModel': {
      buildCompletedDownloadMetadata: () => ({ titleMeta: '歌手', detailLabel: 'FLAC' }),
      buildDownloadingMetadata: () => ({ titleMeta: '歌手' }),
      buildFailedDownloadMetadata: () => ({ titleMeta: '歌手', detailLabel: '失败' }),
      formatDownloadSpeed: () => '',
    },
    '@/services/playbackUiAction': { runPlaybackUiAction: async fn => ({ ok: true, value: await fn() }) },
  });
  const { DownloadList } = h.load('src/components/DownloadList.tsx');
  let tree;
  try {
    await act(async () => {
      tree = create(React.createElement(DownloadList, {
        downloads: [{ song: { id: '1', source: 'wy', name: '已完成歌曲' }, quality: 'flac', localPath: '/a.flac' }],
        downloading: [],
        failedDownloads: [],
        onNavigateToPlayer: noop,
      }));
    });
    const texts = tree.root.findAllByType('Text').map(n => n.props.children);
    assert.ok(texts.includes('移除记录'), '已完成项应显示「移除记录」文字按钮');
    assert.ok(texts.includes('删除文件'), '已完成项应显示「删除文件」文字按钮');

    const removeRecBtn = tree.root.findByProps({ accessibilityLabel: '移除记录，保留本地文件' });
    await act(async () => {
      removeRecBtn.props.onPress({ stopPropagation() {} });
      await Promise.resolve();
    });
    assert.deepEqual(removedRecords, [['1', 'flac']]);
    assert.equal(toasts.length, 1, '点击「移除记录」后必须给出 Toast 反馈');
    assert.match(toasts[0][0], /移除.*记录/);

    const deleteFileBtn = tree.root.findByProps({ accessibilityLabel: '删除文件并移除记录' });
    await act(async () => {
      deleteFileBtn.props.onPress({ stopPropagation() {} });
    });
    assert.equal(alerts.length, 1);
    await act(async () => {
      alerts[0][2].find(btn => btn.style === 'destructive').onPress();
    });
    assert.deepEqual(removedFiles, [['1', 'flac']]);
  } finally {
    if (tree) await act(async () => tree.unmount());
  }

  for (const rel of [
    'src/screens/CustomSourceScreen.tsx',
    'src/components/CustomSourceUpdateModal.tsx',
    'src/components/DiagnosticReport.tsx',
    'src/components/MobilePactModal.tsx',
    'src/components/PlaybackHandoffControls.tsx',
  ]) {
    const src = fs.readFileSync(path.join(mobileRoot, rel), 'utf8');
    assert.match(src, /<Modal[\s\S]*?transparent[\s\S]*?statusBarTranslucent/, `${rel} 的透明 Modal 必须开启 statusBarTranslucent`);
  }
});
