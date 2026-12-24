const assert = require('node:assert/strict');
const test = require('node:test');
const { createLoader, mobileRequire } = require('./helpers/loadTs.cjs');

const React = mobileRequire('react');
const { act, create } = mobileRequire('react-test-renderer');
global.IS_REACT_ACT_ENVIRONMENT = true;

function flattenStyle(style) {
  if (Array.isArray(style)) return Object.assign({}, ...style.map(flattenStyle));
  return style || {};
}

test('M-P0-8: AddToLocalPlaylistModal 单曲模式提供「我喜欢的音乐」收藏与取消收藏入口', async () => {
  const song = { id: 's1', source: 'wy', name: '夜曲', singer: '周杰伦' };
  const toggled = [];
  let favs = [];
  const load = createLoader({
    react: React,
    'react-native': {
      Modal: ({ children }) => React.createElement('Modal', null, children),
      View: 'View', Text: 'Text', Pressable: 'Pressable', ScrollView: 'ScrollView',
      KeyboardAvoidingView: 'KeyboardAvoidingView',
      TextInput: 'TextInput', ActivityIndicator: 'ActivityIndicator',
      Alert: { alert() {} },
      StyleSheet: { create: x => x, hairlineWidth: 1, absoluteFill: {} },
      Platform: { OS: 'android' },
      useWindowDimensions: () => ({ height: 800 }),
    },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ bottom: 0 }) },
    'lucide-react-native': new Proxy({}, { get: (_, name) => name }),
    '@/components/CachedImage': { CachedImage: 'CachedImage' },
    '@/components/Touchable': { Touchable: props => React.createElement('Touchable', props) },
    '@/hooks/useWyPlaylistSongOptions': {
      useWyPlaylistSongOptions: () => ({ options: [], loading: false, error: null, loginRequired: false, retry() {} }),
    },
    '@/stores/playlistStore': {
      usePlaylistStore: selector => selector({
        localPlaylists: [],
        addSongsToLocalPlaylist: async () => ({ addedCount: 1, skippedCount: 0 }),
        addSongToWyPlaylist: async () => {},
        createLocalPlaylistWithSongs: async () => {},
      }),
    },
    '@/stores/favoritesStore': {
      useFavoritesStore: selector => selector({
        favorites: favs,
        isFavorite: target => favs.some(item => item.id === target?.id && item.source === target?.source),
        toggleFavorite: async target => {
          toggled.push(target);
          favs = favs.length ? [] : [target];
        },
      }),
    },
    '@/components/ui/Toast': { showToast() {} },
    '@/stores/themeStore': {
      useThemeStore: selector => selector({ mode: 'light', systemTheme: 'light', accentColor: '#17a34a' }),
      getResolvedTheme: () => 'light',
      getThemePalette: () => ({ text: '#111', textMuted: '#666', primaryInk: '#0d7a42', surface: '#fff', surfaceMuted: '#eee', border: '#ddd', actionFill: '#0d7a42', onActionFill: '#fff' }),
    },
    '@/services/themePaletteModel': { withAlpha: () => '#eee' },
    '@/services/hapticService': { hapticLight() {} },
    '@/services/localPlaylistModel': { resolveLocalPlaylistCover: () => undefined, getLocalPlaylistTrackCount: p => p.songs.length },
    '@/services/localPlaylistSelectionModel': createLoader({})('src/services/localPlaylistSelectionModel.ts'),
  });
  const { AddToLocalPlaylistModal } = load('src/components/AddToLocalPlaylistModal.tsx');
  let tree;
  act(() => {
    tree = create(React.createElement(AddToLocalPlaylistModal, { visible: true, song, onClose() {} }));
  });
  const favBtn = tree.root.findAll(
    node => node.type === 'Touchable' && String(node.props.accessibilityLabel ?? '').includes('我喜欢的音乐'),
  )[0];
  assert.ok(favBtn, '单曲模式必须渲染「我喜欢的音乐」切换行');
  await act(async () => { await favBtn.props.onPress(); });
  assert.equal(toggled.length, 1);
  assert.equal(toggled[0].id, 's1');
  act(() => tree.unmount());
});

test('M-P0-8: ImmersiveLyricsScreen 本地曲目不向控制栏暴露下载入口', async t => {
  const { createImmersiveScreen } = require('./helpers/immersiveScreen.cjs');
  const localSong = { id: 'local-1', source: 'local', name: '本地音频', singer: '本地歌手', url: 'file:///a.mp3' };
  const h = await createImmersiveScreen(t, {
    controller: { currentSong: localSong, openCoverSongDownload: () => {} },
  });
  assert.equal(h.props('ImmersiveTransport').onOpenDownload, undefined);
});

test('M-P0-9: PlaylistDetailScreen 向 SongList 传递页面水平内边距与顶栏让位 paddingTop', async () => {
  const playlist = { id: 'p1', source: 'wy', name: '测试歌单', trackCount: 1 };
  const song = { id: '1', source: 'wy', name: 'Song', singer: 'Singer' };
  const playlistStoreState = {
    playlists: [playlist],
    localPlaylists: [],
    currentPlaylistSongs: [song],
    loading: false,
    error: null,
    fetchPlaylistDetail: async () => {},
    refreshPlaylistDetail: async () => {},
    addSongsToLocalPlaylist: async () => ({ addedCount: 1, skippedCount: 0 }),
    removeSongFromWyPlaylist: async () => {},
    deleteWyPlaylist: async () => {},
    setWyPlaylistSubscribed: async () => {},
  };
  const accountStoreState = { isLoggedIn: false, user: null };
  const playerStoreState = { currentSong: null, queue: [], currentIndex: -1 };
  const downloadStoreState = { downloadSong: async () => ({ status: 'completed' }) };
  const themeStoreState = { mode: 'light', systemTheme: 'light', accentColor: '#17a34a' };
  const headerRevealValue = { headerReveal: {}, handleScroll() {} };
  const mocks = {
    react: React,
    '@react-navigation/native': { useFocusEffect() {} },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 24, bottom: 16, left: 0, right: 0 }) },
    'react-native': {
      Alert: { alert() {} },
      Animated: { Value: class { constructor(v) { this.v = v; } }, timing: () => ({ start() {} }) },
      Platform: { OS: 'android' },
      Pressable: 'Pressable', RefreshControl: 'RefreshControl', ScrollView: 'ScrollView',
      StyleSheet: { create: x => x, hairlineWidth: 1 },
      Text: 'Text', TextInput: 'TextInput', View: 'View',
    },
    'lucide-react-native': new Proxy({}, { get: (_, name) => name }),
    '@/hooks/useHeaderReveal': { useHeaderReveal: () => headerRevealValue },
    '@/stores/playlistStore': {
      usePlaylistStore: selector => selector(playlistStoreState),
    },
    '@/stores/accountStore': { useAccountStore: selector => selector(accountStoreState) },
    '@/stores/playerStore': { usePlayerStore: selector => selector(playerStoreState) },
    '@/stores/downloadStore': { useDownloadStore: selector => selector(downloadStoreState) },
    '@/stores/themeStore': {
      useThemeStore: selector => selector(themeStoreState),
      getResolvedTheme: () => 'light',
      getThemePalette: () => ({ text: '#111', textMuted: '#666', primary: '#17a34a', primaryInk: '#0d7a42', surface: '#fff', border: '#ddd' }),
    },
    '@/services/playerService': { playQueue: async () => {}, queueSongToPlayNext: async () => {} },
    '@/components/batchPlayNext': { queueSongsToPlayNext: async () => {} },
    '@/services/playbackUiAction': { runPlaybackUiAction: async fn => fn() },
    '@/services/downloadService': { getLastSelectQuality: async () => null, saveLastSelectQuality: async () => {} },
    '@/services/playlistDetailActions': {
      buildPlaylistDetailActions: () => ({ playAllLabel: '播放全部' }),
      canRemoveSongsFromPlaylistDetail: () => false,
      findPlaylistCurrentSongIndex: () => -1,
      shufflePlaylistSongs: list => list,
    },
    '@/services/wyPlaylistOwnership': { isOwnedWyPlaylist: () => false },
    '@/services/localPlaylistSelectionModel': { isPlaylistSavedLocally: () => false },
    '@/services/songCollectionModel': { buildSongCollectionKeySet: () => new Set() },
    '@/utils/modalSequence': { afterModalDismiss: fn => fn() },
    '@/components/ui/Toast': { showToast() {} },
    '@/components/SongList': { SongList: 'SongList' },
    '@/components/DetailHero': { DetailHero: 'DetailHero' },
    '@/components/PlaybackActionButtons': { PlaybackActionButtons: 'PlaybackActionButtons' },
    '@/components/BatchActionBar': {
      BatchActionBar: 'BatchActionBar',
      batchToolbarPositionStyle: () => ({}),
      batchToolbarReservedHeight: bottom => 80 + bottom,
    },
  };
  for (const name of ['ActionButton', 'Touchable', 'AddToLocalPlaylistModal', 'DownloadQualityModal', 'ScreenScaffold',
    'PlaylistDetailSkeleton', 'PlaybackErrorState', 'SectionHeader', 'FloatingDetailHeader']) {
    mocks['@/components/' + name] = { [name]: name };
  }
  const { PlaylistDetailScreen } = createLoader(mocks)('src/screens/PlaylistDetailScreen.tsx');
  let tree;
  await act(async () => {
    tree = create(React.createElement(PlaylistDetailScreen, { playlistId: 'p1', source: 'wy', playlist, onBack() {} }));
  });
  const songList = tree.root.findByType('SongList');
  const style = flattenStyle(songList.props.contentContainerStyle);
  assert.equal(style.paddingHorizontal, 20);
  assert.ok(style.paddingTop >= 56, `paddingTop 应为 FloatingDetailHeader 留位（>=56），实际=${style.paddingTop}`);
  act(() => tree.unmount());
});

test('M-P0-11: Marquee 暴露可读曲名、切换短标题复位 translateX，且尊重减弱动效', async () => {
  let setValues = [];
  let loopStarts = 0;
  let reduceMotion = false;
  const load = createLoader({
    react: React,
    'react-native': {
      View: 'View', Text: 'Text', ScrollView: 'ScrollView',
      AccessibilityInfo: {
        isReduceMotionEnabled: async () => reduceMotion,
        addEventListener: () => ({ remove() {} }),
      },
      Easing: { linear: x => x },
      Animated: {
        Value: class {
          constructor(v) { this.value = v; }
          setValue(v) { this.value = v; setValues.push(v); }
        },
        View: 'Animated.View',
        timing: () => ({ start() {}, stop() {} }),
        delay: () => ({ start() {}, stop() {} }),
        sequence: () => ({ start() {}, stop() {} }),
        loop: () => ({ start() { loopStarts += 1; }, stop() {} }),
      },
    },
  });
  const { Marquee } = load('src/screens/immersive/Marquee.tsx');
  let tree;
  await act(async () => {
    tree = create(React.createElement(Marquee, { text: '一首非常非常非常长的歌名用于触发跑马灯滚动', width: 120 }));
  });
  const outer = tree.root.findAllByType('View')[0];
  assert.equal(outer.props.accessible, true);
  assert.equal(outer.props.accessibilityLabel, '一首非常非常非常长的歌名用于触发跑马灯滚动');

  // 触发容器和文本测量：超长文本启动滚动
  await act(async () => {
    outer.props.onLayout({ nativeEvent: { layout: { width: 120 } } });
    tree.root.findByType('Text').props.onLayout({ nativeEvent: { layout: { width: 260 } } });
  });
  assert.equal(loopStarts, 1);

  // 切回短标题后必须复位 translateX(0) 且不再滚动
  setValues = [];
  await act(async () => {
    tree.update(React.createElement(Marquee, { text: '短歌名', width: 120 }));
    tree.root.findByType('Text').props.onLayout({ nativeEvent: { layout: { width: 50 } } });
  });
  assert.ok(setValues.includes(0), '切回短标题后必须重置 translateX 到 0');
  act(() => tree.unmount());

  // 系统开启减弱动效时不得启动滚动动画
  reduceMotion = true;
  loopStarts = 0;
  await act(async () => {
    tree = create(React.createElement(Marquee, { text: '减弱动效长标题', width: 120 }));
    await Promise.resolve();
  });
  const outer2 = tree.root.findAllByType('View')[0];
  await act(async () => {
    outer2.props.onLayout({ nativeEvent: { layout: { width: 120 } } });
    tree.root.findByType('Text').props.onLayout({ nativeEvent: { layout: { width: 260 } } });
  });
  assert.equal(loopStarts, 0);
  act(() => tree.unmount());
});

test('M-P0-10: AppTabBar 键盘弹出时一并隐藏底部 TabBar', () => {
  const { AppTabBar } = createLoader({
    react: React,
    'react-native': { View: 'View' },
    '@react-navigation/bottom-tabs': { BottomTabBar: 'BottomTabBar' },
    '@/components/PlayerBar': { PlayerBar: 'PlayerBar' },
    '@/navigation/tabLayout': { MINI_PLAYER_GAP: 6 },
    '@/navigation/navigationRef': { openPlayerScreen() {} },
    '@/stores/playerStore': { usePlayerStore: selector => selector({ currentSong: { id: '1', source: 'wy' } }) },
  })('src/components/AppTabBar.tsx');

  let tree;
  act(() => { tree = create(React.createElement(AppTabBar, { keyboardVisible: true })); });
  assert.equal(tree.toJSON(), null, '键盘弹出时整个底部栏（含 TabBar）应隐藏');
  act(() => { tree.update(React.createElement(AppTabBar, { keyboardVisible: false })); });
  assert.equal(tree.root.findAllByType('BottomTabBar').length, 1);
  assert.equal(tree.root.findAllByType('PlayerBar').length, 1);
  act(() => tree.unmount());
});

test('M-P0-10: AppShell 在 MV 路由取消左右安全区留边，且无歌时不空占 playerDock', async () => {
  let routeName = 'MvPlayer';
  let currentSong = null;
  const mocks = {
    react: React,
    'react-native': {
      View: 'View', StatusBar: 'StatusBar', StyleSheet: { create: x => x },
      BackHandler: { addEventListener: () => ({ remove() {} }) },
      Keyboard: { addListener: () => ({ remove() {} }) },
    },
    'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView', useSafeAreaInsets: () => ({ top: 24, bottom: 20, left: 0, right: 0 }) },
    '@/stores/themeStore': { useThemeStore: s => s({}), getResolvedTheme: () => 'light', getThemePalette: () => ({ background: '#fff', statusBar: 'dark-content' }) },
    '@/stores/playerStore': { usePlayerStore: s => s({ currentSong }) },
    '@/navigation/navigationRef': {
      navigationRef: {
        getRootState: () => ({ index: 0, routes: [{ name: routeName }] }),
        isReady: () => true, canGoBack: () => true, goBack() {}, addListener: () => () => {},
      },
      openPlayerScreen() {},
    },
    '@/components/ui/Toast': { ToastHost: 'ToastHost' },
  };
  for (const name of ['AppBackground', 'BackgroundPlaybackGuard', 'PageHeader', 'PlayerBar']) {
    mocks[`@/components/${name}`] = { [name]: name };
  }
  const { AppShell } = createLoader(mocks)('src/components/AppShell.tsx');

  let tree;
  await act(async () => { tree = create(React.createElement(AppShell, null, 'mv')); });
  assert.deepEqual(tree.root.findByType('SafeAreaView').props.edges, [], 'MV 全屏路由不应被左右安全区裁出黑边');
  act(() => tree.unmount());

  routeName = 'History';
  currentSong = null;
  await act(async () => { tree = create(React.createElement(AppShell, null, 'history')); });
  assert.equal(tree.root.findAllByType('PlayerBar').length, 0, '无当前歌曲时不应渲染空 playerDock');
  act(() => tree.unmount());
});

test('M-P0-10: SettingsPage 与 SettingsHomeScreen 为底部导航条留出 insets.bottom', () => {
  const mocks = {
    react: React,
    'react-native': { ScrollView: 'ScrollView', StyleSheet: { create: x => x, hairlineWidth: 1 }, Text: 'Text', View: 'View' },
    'react-native-reanimated': { useSharedValue: value => ({ value }) },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 0, bottom: 34, left: 0, right: 0 }) },
    '@/components/ScreenScaffold': { ScreenScaffold: 'ScreenScaffold', ScreenScrollView: 'ScreenScrollView' },
    '@/components/settings/SettingsRow': { SettingsRow: 'SettingsRow' },
    '@/components/settings/SettingsScrollContext': { SettingsScrollContext: React.createContext(null) },
    '@/navigation/settingsRouteModel': { SETTINGS_CATEGORIES: [], SETTINGS_CATEGORY_ICONS: {} },
    '@/stores/settingsCategoryStore': { useSettingsCategoryStore: s => s({ requestCategory() {} }) },
    '@/stores/themeStore': {
      useThemeStore: s => s({ mode: 'light', systemTheme: 'light', accentColor: '#17a34a' }),
      getResolvedTheme: () => 'light',
      getThemePalette: () => ({ textMuted: '#666', surface: '#fff', border: '#ddd' }),
    },
  };
  const load = createLoader(mocks);
  const { SettingsPage } = load('src/components/settings/SettingsPage.tsx');
  const { SettingsHomeScreen } = load('src/screens/settings/SettingsHomeScreen.tsx');

  let tree;
  act(() => { tree = create(React.createElement(SettingsPage, { title: '外观', description: '说明' }, 'body')); });
  const pageStyle = flattenStyle(tree.root.findByType('ScreenScrollView').props.contentContainerStyle);
  assert.ok(pageStyle.paddingBottom >= 12 + 34, `SettingsPage paddingBottom 应含 insets.bottom，实际=${pageStyle.paddingBottom}`);
  act(() => tree.unmount());

  act(() => { tree = create(React.createElement(SettingsHomeScreen)); });
  const homeStyle = flattenStyle(tree.root.findByType('ScreenScrollView').props.contentContainerStyle);
  assert.ok(homeStyle.paddingBottom >= 32 + 34, `SettingsHomeScreen paddingBottom 应含 insets.bottom，实际=${homeStyle.paddingBottom}`);
  act(() => tree.unmount());
});

test('M-P0-10: MvPlayerScreen 适配安全区并支持横屏点击显隐悬浮控制栏', async () => {
  const load = createLoader({
    react: React,
    'react-native': {
      ActivityIndicator: 'ActivityIndicator',
      BackHandler: { addEventListener: () => ({ remove() {} }) },
      Pressable: 'Pressable',
      StatusBar: 'StatusBar',
      StyleSheet: { create: x => x, absoluteFill: {} },
      Text: 'Text',
      View: 'View',
      useWindowDimensions: () => ({ width: 844, height: 390 }),
    },
    'react-native-safe-area-context': {
      useSafeAreaInsets: () => ({ top: 18, right: 44, bottom: 21, left: 44 }),
    },
    'react-native-video': { __esModule: true, default: 'Video' },
    'react-native-keep-awake': { __esModule: true, default: 'KeepAwake' },
    'lucide-react-native': new Proxy({}, { get: (_, name) => name }),
    '@/components/IconButton': { IconButton: 'IconButton' },
    '@/components/ChoiceChip': { ChoiceChip: 'ChoiceChip' },
    '@/services/logger': { logger: { error() {} } },
    '@/services/playerService': { formatTime: String },
    '@/services/orientationService': { restoreOrientationPreference: async () => {}, setLandscapePreferred: async () => {} },
    '@/services/wyMvService': { fetchWyMvPlaybackSource: async () => ({ url: 'https://example.invalid/mv.mp4', resolution: 1080 }) },
    '@/services/mediaAudioSession': {
      createMediaAudioSession: () => ({ start: async () => true, close: async () => {} }),
    },
  });
  const { MvPlayerScreen } = load('src/screens/MvPlayerScreen.tsx');
  let tree;
  await act(async () => {
    tree = create(React.createElement(MvPlayerScreen, { mvId: '1', title: 'MV', artist: 'Artist', onBack() {} }));
    for (let i = 0; i < 6; i++) await Promise.resolve();
  });
  // 横屏初始可见控制栏，点击画面即可隐藏，再次点击重新显示
  const hideToggle = tree.root.findByProps({ accessibilityLabel: '隐藏播放控制栏' });
  assert.equal(tree.root.findAllByProps({ accessibilityLabel: '返回' }).length, 1);
  act(() => { hideToggle.props.onPress(); });
  assert.equal(tree.root.findAllByProps({ accessibilityLabel: '返回' }).length, 0);
  const showToggle = tree.root.findByProps({ accessibilityLabel: '显示播放控制栏' });
  act(() => { showToggle.props.onPress(); });
  assert.equal(tree.root.findAllByProps({ accessibilityLabel: '返回' }).length, 1);

  // 横屏播放中拖动进度条期间，满 3.5s 定时器不得自动收起控制栏，松手后才重新开始倒计时
  const origSetTimeout = global.setTimeout;
  const origClearTimeout = global.clearTimeout;
  const scheduled = [];
  let nextTimerId = 1;
  global.setTimeout = (fn, ms) => {
    const id = nextTimerId++;
    scheduled.push({ id, fn, ms, cleared: false });
    return id;
  };
  global.clearTimeout = (id) => {
    const item = scheduled.find(t => t.id === id);
    if (item) item.cleared = true;
  };
  try {
    const video = tree.root.findByType('Video');
    act(() => {
      video.props.onLoad({ duration: 120 });
      video.props.onReadyForDisplay?.();
    });
    const progressTrack = tree.root.findByProps({ accessibilityLabel: '视频进度' });
    act(() => {
      progressTrack.props.onLayout({ nativeEvent: { layout: { width: 200 } } });
      progressTrack.props.onResponderGrant({ nativeEvent: { locationX: 40 } });
    });
    // 拖动开始后，之前挂起的 3500ms 自动收起定时器应全部被取消
    const activeTimersWhileScrubbing = scheduled.filter(t => t.ms === 3500 && !t.cleared);
    assert.equal(activeTimersWhileScrubbing.length, 0, '拖动进度条期间不应存在待触发的自动收起定时器');
    assert.equal(tree.root.findAllByProps({ accessibilityLabel: '返回' }).length, 1);

    act(() => {
      progressTrack.props.onResponderRelease({ nativeEvent: { locationX: 100 } });
    });
    const timersAfterRelease = scheduled.filter(t => t.ms === 3500 && !t.cleared);
    assert.ok(timersAfterRelease.length >= 1, '松手后应重新启动 3.5s 自动收起定时器');
  } finally {
    global.setTimeout = origSetTimeout;
    global.clearTimeout = origClearTimeout;
  }

  act(() => tree.unmount());
});
