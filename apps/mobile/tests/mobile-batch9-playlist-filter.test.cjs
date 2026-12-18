const assert = require('node:assert/strict');
const test = require('node:test');
const { createLoader } = require('./helpers/loadTs.cjs');
const { React, renderer, host, createNativeRenderer } = require('./helpers/renderNative.cjs');
const { act } = renderer;
global.IS_REACT_ACT_ENVIRONMENT = true;

test('M-B9-1: PlaylistDetailScreen 支持歌单内实时筛选且播放对齐筛选结果', async () => {
  const playCalls = [];
  let lastSongs = [];
  let lastPlay = null;
  const songs = [
    { id: '1', source: 'wy', name: '晴天', singer: '周杰伦', albumName: '叶惠美' },
    { id: '2', source: 'wy', name: '夜曲', singer: '周杰伦', albumName: '十一月的萧邦' },
  ];
  const base = createNativeRenderer();
  const playlistStoreState = {
    currentPlaylistSongs: songs,
    loading: false,
    error: null,
    removeSongFromWyPlaylist: async () => {},
    fetchPlaylistDetail: async () => {},
    deleteWyPlaylist: async () => {},
    setWyPlaylistSubscribed: async () => {},
  };
  const accountStoreState = { isLoggedIn: true, user: { userId: '1' } };
  const playerStoreState = { currentSong: songs[0] };
  const downloadStoreState = { downloadSong: async () => ({ status: 'completed' }) };
  const themeStoreState = { mode: 'light', systemTheme: 'light', accentColor: '#17a34a' };
  const paletteProxy = new Proxy({}, { get: () => '#123456' });
  const load = createLoader({
    react: React,
    '@react-navigation/native': { useFocusEffect: () => {} },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) },
    'react-native': {
      ...base.native,
      RefreshControl: host('RefreshControl'),
      TextInput: host('TextInput'),
    },
    'lucide-react-native': new Proxy({}, { get: (_, name) => host(String(name)) }),
    '@/hooks/useHeaderReveal': { useHeaderReveal: () => ({ reveal: 0, onScroll: () => {} }) },
    '@/stores/themeStore': {
      useThemeStore: (sel) => sel(themeStoreState),
      getResolvedTheme: () => 'light',
      getThemePalette: () => paletteProxy,
    },
    '@/stores/playlistStore': {
      usePlaylistStore: (sel) => sel(playlistStoreState),
    },
    '@/stores/accountStore': {
      useAccountStore: (sel) => sel(accountStoreState),
    },
    '@/stores/playerStore': {
      usePlayerStore: (sel) => sel(playerStoreState),
    },
    '@/stores/downloadStore': {
      useDownloadStore: (sel) => sel(downloadStoreState),
    },
    '@/services/playerService': {
      playQueue: async (list, index) => { playCalls.push({ ids: list.map((s) => s.id), index }); },
    },
    '@/components/batchPlayNext': { queueSongsToPlayNext: () => {} },
    '@/services/playbackUiAction': { runPlaybackUiAction: async (fn) => { await fn(); return { ok: true }; } },
    '@/components/Touchable': { Touchable: host('Touchable') },
    '@/services/themePaletteModel': { withAlpha: () => '#ffffff' },
    '@/services/hapticService': { hapticLight: () => {} },
    '@/components/PlaybackActionButtons': { PlaybackActionButtons: host('PlaybackActionButtons') },
    '@/components/BatchActionBar': {
      BatchActionBar: host('BatchActionBar'),
      batchToolbarPositionStyle: () => ({}),
      batchToolbarReservedHeight: () => 60,
    },
    '@/components/SongList': {
      SongList: (props) => {
        lastSongs = props.songs;
        lastPlay = props.onPlay;
        return React.createElement('SongList', props, props.ListHeaderComponent, props.ListFooterComponent);
      },
    },
    '@/components/AddToLocalPlaylistModal': { AddToLocalPlaylistModal: host('AddToLocalPlaylistModal') },
    '@/components/DownloadQualityModal': { DownloadQualityModal: host('DownloadQualityModal') },
    '@/components/DetailHero': { DetailHero: host('DetailHero') },
    '@/components/ScreenScaffold': { ScreenScaffold: host('ScreenScaffold') },
    '@/components/ScreenState': { EmptyState: host('EmptyState'), ErrorState: host('ErrorState') },
    '@/components/PlaylistDetailSkeleton': { PlaylistDetailSkeleton: host('PlaylistDetailSkeleton') },
    '@/components/PlaybackErrorState': { PlaybackErrorState: host('PlaybackErrorState') },
    '@/components/SectionHeader': { SectionHeader: host('SectionHeader') },
    '@/components/FloatingDetailHeader': { FloatingDetailHeader: host('FloatingDetailHeader') },
  });

  const { PlaylistDetailScreen } = load('src/screens/PlaylistDetailScreen.tsx');
  let tree;
  try {
    await act(async () => {
      tree = renderer.create(React.createElement(PlaylistDetailScreen, {
        playlist: { id: 'p1', source: 'wy', name: '周杰伦精选' },
        onBack: () => {},
        onNavigateToPlayer: () => {},
      }));
    });
    assert.deepEqual(lastSongs.map((s) => s.id), ['1', '2']);

    const input = tree.root.findByProps({ accessibilityLabel: '筛选歌单歌曲' });
    await act(async () => { input.props.onChangeText('萧邦'); });
    assert.deepEqual(lastSongs.map((s) => s.id), ['2']);

    await act(async () => { await lastPlay(lastSongs[0], 0); });
    assert.deepEqual(playCalls, [{ ids: ['2'], index: 0 }]);

    const clearBtn = tree.root.findByProps({ accessibilityLabel: '清空歌单筛选' });
    await act(async () => { clearBtn.props.onPress(); });
    assert.deepEqual(lastSongs.map((s) => s.id), ['1', '2']);
  } finally {
    if (tree) await act(async () => tree.unmount());
  }
});

test('M-B9-2: LocalPlaylistDetailScreen 支持歌单内筛选与无匹配空态', async () => {
  let lastSongs = [];
  const songs = [
    { id: '1', source: 'wy', name: '稻香', singer: '周杰伦', albumName: '魔杰座' },
    { id: '2', source: 'wy', name: '七里香', singer: '周杰伦', albumName: '七里香' },
  ];
  const base = createNativeRenderer();
  const localPlaylistStoreState = {
    localPlaylists: [{ id: 'lp1', name: '本地歌单', songs }],
    deleteLocalPlaylist: async () => {},
    removeSongFromLocalPlaylist: async () => {},
    removeSongsFromLocalPlaylist: async () => {},
  };
  const playerStoreState = { currentSong: songs[0] };
  const downloadStoreState = { downloadSong: async () => ({ status: 'completed' }) };
  const themeStoreState = { mode: 'dark', systemTheme: 'dark', accentColor: '#58a87a' };
  const paletteProxy = new Proxy({}, { get: () => '#123456' });
  const load = createLoader({
    react: React,
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) },
    'react-native': {
      ...base.native,
      TextInput: host('TextInput'),
    },
    'lucide-react-native': new Proxy({}, { get: (_, name) => host(String(name)) }),
    '@/hooks/useHeaderReveal': { useHeaderReveal: () => ({ reveal: 0, onScroll: () => {} }) },
    '@/stores/themeStore': {
      useThemeStore: (sel) => sel(themeStoreState),
      getResolvedTheme: () => 'dark',
      getThemePalette: () => paletteProxy,
    },
    '@/stores/playlistStore': {
      usePlaylistStore: (sel) => sel(localPlaylistStoreState),
    },
    '@/stores/playerStore': {
      usePlayerStore: (sel) => sel(playerStoreState),
    },
    '@/stores/downloadStore': {
      useDownloadStore: (sel) => sel(downloadStoreState),
    },
    '@/services/playerService': { playQueue: async () => {} },
    '@/components/batchPlayNext': { queueSongsToPlayNext: () => {} },
    '@/services/playbackUiAction': { runPlaybackUiAction: async (fn) => { await fn(); return { ok: true }; } },
    '@/services/localPlaylistModel': { resolveLocalPlaylistCover: () => undefined },
    '@/components/ActionButton': { ActionButton: host('ActionButton') },
    '@/components/SongList': {
      SongList: (props) => {
        lastSongs = props.songs;
        return React.createElement('SongList', props, props.ListHeaderComponent, props.ListFooterComponent);
      },
    },
    '@/components/DetailHero': { DetailHero: host('DetailHero') },
    '@/components/FloatingDetailHeader': { FloatingDetailHeader: host('FloatingDetailHeader') },
    '@/components/ScreenScaffold': { ScreenScaffold: host('ScreenScaffold') },
    '@/components/ScreenState': { EmptyState: host('EmptyState') },
    '@/components/PlaybackErrorState': { PlaybackErrorState: host('PlaybackErrorState') },
    '@/components/SectionHeader': { SectionHeader: host('SectionHeader') },
    '@/components/BatchActionBar': {
      BatchActionBar: host('BatchActionBar'),
      batchToolbarPositionStyle: () => ({}),
      batchToolbarReservedHeight: () => 60,
    },
    '@/components/AddToLocalPlaylistModal': { AddToLocalPlaylistModal: host('AddToLocalPlaylistModal') },
    '@/components/DownloadQualityModal': { DownloadQualityModal: host('DownloadQualityModal') },
    '@/components/Touchable': { Touchable: host('Touchable') },
    '@/services/themePaletteModel': { withAlpha: () => '#ffffff' },
    '@/services/hapticService': { hapticLight: () => {} },
  });

  const { LocalPlaylistDetailScreen } = load('src/screens/LocalPlaylistDetailScreen.tsx');
  let tree;
  try {
    await act(async () => {
      tree = renderer.create(React.createElement(LocalPlaylistDetailScreen, {
        playlistId: 'lp1',
        onBack: () => {},
        onNavigateToPlayer: () => {},
      }));
    });
    assert.deepEqual(lastSongs.map((s) => s.id), ['1', '2']);

    const input = tree.root.findByProps({ accessibilityLabel: '筛选本地歌单歌曲' });
    await act(async () => { input.props.onChangeText('不存在的歌'); });
    assert.deepEqual(lastSongs, []);
    const empty = tree.root.findByType('EmptyState');
    assert.equal(empty.props.title, '没有匹配的歌曲');
  } finally {
    if (tree) await act(async () => tree.unmount());
  }
});

test('M-REV-1: 双歌单页多选后输入筛选不丢弃已选歌曲，筛选态点定位清空筛选后真实滚动到目标行', async () => {
  const songs = [
    { id: '1', source: 'wy', name: '晴天', singer: '周杰伦', albumName: '叶惠美' },
    { id: '2', source: 'wy', name: '夜曲', singer: '周杰伦', albumName: '十一月的萧邦' },
    { id: '3', source: 'wy', name: '花海', singer: '周杰伦', albumName: '魔杰座' },
  ];
  const scrollCalls = [];
  let songListProps = null;
  let batchBarProps = null;
  const base = createNativeRenderer();
  const paletteProxy = new Proxy({}, { get: () => '#123456' });
  const themeState = { mode: 'light', systemTheme: 'light', accentColor: '#17a34a' };
  const accountState = { isLoggedIn: true, user: { userId: '1' } };
  const playerState = { currentSong: songs[2] };
  const downloadState = { downloadSong: async () => ({ status: 'completed' }) };
  const sharedMocks = {
    react: React,
    '@react-navigation/native': { useFocusEffect: () => {} },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 0, bottom: 16, left: 0, right: 0 }) },
    'react-native': { ...base.native, RefreshControl: host('RefreshControl'), TextInput: host('TextInput') },
    'lucide-react-native': new Proxy({}, { get: (_, name) => host(String(name)) }),
    '@/hooks/useHeaderReveal': { useHeaderReveal: () => ({ reveal: 0, onScroll: () => {} }) },
    '@/stores/themeStore': {
      useThemeStore: (sel) => sel(themeState),
      getResolvedTheme: () => 'light',
      getThemePalette: () => paletteProxy,
    },
    '@/stores/accountStore': { useAccountStore: (sel) => sel(accountState) },
    '@/stores/playerStore': { usePlayerStore: (sel) => sel(playerState) },
    '@/stores/downloadStore': { useDownloadStore: (sel) => sel(downloadState) },
    '@/services/playerService': { playQueue: async () => {} },
    '@/components/batchPlayNext': { queueSongsToPlayNext: () => {} },
    '@/services/playbackUiAction': { runPlaybackUiAction: async (fn) => { await fn(); return { ok: true }; } },
    '@/services/localPlaylistModel': { resolveLocalPlaylistCover: () => undefined },
    '@/components/ActionButton': { ActionButton: host('ActionButton') },
    '@/components/PlaybackActionButtons': { PlaybackActionButtons: host('PlaybackActionButtons') },
    '@/components/Touchable': { Touchable: host('Touchable') },
    '@/services/themePaletteModel': { withAlpha: () => '#ffffff' },
    '@/services/hapticService': { hapticLight: () => {} },
    '@/components/BatchActionBar': {
      BatchActionBar: (props) => {
        batchBarProps = props;
        return React.createElement('BatchActionBar', props);
      },
      batchToolbarPositionStyle: () => ({}),
      batchToolbarReservedHeight: () => 60,
    },
    '@/components/SongList': {
      SongList: (props) => {
        songListProps = props;
        if (props.listRef) {
          props.listRef.current = { scrollToIndex: (opts) => scrollCalls.push(opts) };
        }
        return React.createElement('SongList', props, props.ListHeaderComponent, props.ListFooterComponent);
      },
    },
    '@/components/AddToLocalPlaylistModal': { AddToLocalPlaylistModal: host('AddToLocalPlaylistModal') },
    '@/components/DownloadQualityModal': { DownloadQualityModal: host('DownloadQualityModal') },
    '@/components/DetailHero': { DetailHero: (props) => React.createElement('DetailHero', props, props.actions) },
    '@/components/ScreenScaffold': { ScreenScaffold: host('ScreenScaffold') },
    '@/components/ScreenState': { EmptyState: host('EmptyState'), ErrorState: host('ErrorState') },
    '@/components/PlaylistDetailSkeleton': { PlaylistDetailSkeleton: host('PlaylistDetailSkeleton') },
    '@/components/PlaybackErrorState': { PlaybackErrorState: host('PlaybackErrorState') },
    '@/components/SectionHeader': { SectionHeader: (props) => React.createElement('SectionHeader', props, props.action) },
    '@/components/FloatingDetailHeader': { FloatingDetailHeader: host('FloatingDetailHeader') },
  };

  // 1) LocalPlaylistDetailScreen
  const localPlaylistState = {
    localPlaylists: [{ id: 'lp1', name: '本地歌单', songs }],
    deleteLocalPlaylist: async () => {},
    removeSongFromLocalPlaylist: async () => {},
    removeSongsFromLocalPlaylist: async () => {},
  };
  const loadLocal = createLoader({
    ...sharedMocks,
    '@/stores/playlistStore': {
      usePlaylistStore: (sel) => sel(localPlaylistState),
    },
  });
  const { LocalPlaylistDetailScreen } = loadLocal('src/screens/LocalPlaylistDetailScreen.tsx');
  let tree;
  try {
    await act(async () => {
      tree = renderer.create(React.createElement(LocalPlaylistDetailScreen, {
        playlistId: 'lp1', onBack: () => {}, onNavigateToPlayer: () => {},
      }));
    });
    // 进入多选并勾选第 1、3 首
    await act(async () => { songListProps.onLongPressSong(songs[0]); });
    await act(async () => { songListProps.onToggleSelection(songs[2]); });
    assert.equal(batchBarProps.headerText, '已选 2 首');

    // 输入筛选词只显示第 2 首，已勾选的第 1、3 首不得丢失
    const localInput = tree.root.findByProps({ accessibilityLabel: '筛选本地歌单歌曲' });
    await act(async () => { localInput.props.onChangeText('夜曲'); });
    assert.equal(batchBarProps.headerText, '已选 2 首');
    assert.equal(batchBarProps.allSelected, false);

    // 筛选态点「全选」增量勾选可见项（总计 3 首），不丢弃隐藏已选
    await act(async () => { batchBarProps.onToggleSelectAll(); });
    assert.equal(batchBarProps.headerText, '已选 3 首');
    assert.equal(batchBarProps.allSelected, true);

    // 筛选态点「定位」当前播放（songs[2]，被隐藏），应清空筛选并真实调用 scrollToIndex(2)
    scrollCalls.length = 0;
    const locateBtn = tree.root.findByProps({ label: '定位' });
    await act(async () => { locateBtn.props.onPress(); });
    assert.deepEqual(scrollCalls.map((c) => c.index), [2]);
  } finally {
    if (tree) await act(async () => tree.unmount());
  }

  // 2) PlaylistDetailScreen（同样验证多选保留、定位滚动及单层底部留白）
  scrollCalls.length = 0;
  const onlinePlaylistState = {
    currentPlaylistSongs: songs,
    loading: false,
    error: null,
    removeSongFromWyPlaylist: async () => {},
    fetchPlaylistDetail: async () => {},
    deleteWyPlaylist: async () => {},
    setWyPlaylistSubscribed: async () => {},
  };
  const onlinePlaylistProp = { id: 'p1', source: 'wy', name: '在线歌单' };
  const loadOnline = createLoader({
    ...sharedMocks,
    '@/stores/playlistStore': {
      usePlaylistStore: (sel) => sel(onlinePlaylistState),
    },
  });
  const { PlaylistDetailScreen } = loadOnline('src/screens/PlaylistDetailScreen.tsx');
  try {
    await act(async () => {
      tree = renderer.create(React.createElement(PlaylistDetailScreen, {
        playlist: onlinePlaylistProp, onBack: () => {}, onNavigateToPlayer: () => {},
      }));
    });
    await act(async () => { songListProps.onLongPressSong(songs[0]); });
    await act(async () => { songListProps.onToggleSelection(songs[2]); });
    assert.equal(batchBarProps.headerText, '已选 2 首');
    // 多选态 contentContainerStyle 不再重复叠 batchToolbarReservedHeight
    assert.equal(Array.isArray(songListProps.contentContainerStyle), false);

    const onlineInput = tree.root.findByProps({ accessibilityLabel: '筛选歌单歌曲' });
    await act(async () => { onlineInput.props.onChangeText('夜曲'); });
    assert.equal(batchBarProps.headerText, '已选 2 首');

    const actions = tree.root.findByType('PlaybackActionButtons');
    await act(async () => { actions.props.onLocate(); });
    assert.deepEqual(scrollCalls.map((c) => c.index), [2]);
  } finally {
    if (tree) await act(async () => tree.unmount());
  }
});

test('M-REV-2: ImmersiveTransport 在 loading 期间不禁用上一首/下一首/播放按钮，支持切歌抢占', () => {
  const calls = [];
  const base = createNativeRenderer();
  const load = createLoader({
    react: React,
    'react-native': {
      ...base.native,
      ActivityIndicator: host('ActivityIndicator'),
      Animated: {
        Value: class { constructor(v) { this.v = v; } },
        View: host('AnimatedView'),
        timing: () => ({ start() {} }),
      },
    },
    'lucide-react-native': new Proxy({}, { get: (_, name) => host(String(name)) }),
    '@/components/IconButton': { IconButton: host('IconButton') },
    '@/components/ProgressBar': { ProgressBar: host('ProgressBar') },
    '@/services/playerService': { formatTime: String },
    '@/services/themePaletteModel': { withAlpha: () => '#fff' },
    '@/services/hapticService': { hapticLight: () => {} },
    '@/services/mobilePlayModeModel': {
      getNextMobilePlayMode: () => 'single',
      getMobilePlayModeLabel: () => '单曲循环',
    },
    '@/stores/themeStore': { useThemeStore: () => ({}), getResolvedTheme: () => 'dark', getThemePalette: () => new Proxy({}, { get: () => '#fff' }) },
    '@/stores/playerStore': { usePlayerStore: (sel) => sel({ position: 0, duration: 100 }) },
    '@/screens/immersive/immersiveStyles': { styles: new Proxy({}, { get: () => ({}) }) },
  });
  const { ImmersiveTransport } = load('src/screens/immersive/ImmersiveTransport.tsx');
  let tree;
  act(() => {
    tree = renderer.create(React.createElement(ImmersiveTransport, {
      insetsBottom: 0,
      compact: false,
      onSeek: () => {},
      palette: new Proxy({}, { get: () => '#fff' }),
      playMode: 'sequence',
      playModeControl: { label: '列表循环', active: false },
      onTogglePlayMode: () => {},
      loading: true,
      isPlaying: false,
      onPrevious: () => calls.push('prev'),
      onTogglePlay: () => calls.push('toggle'),
      onNext: () => calls.push('next'),
      onOpenQueue: () => {},
      queueLabel: '队列',
      isLiked: false,
      onToggleLike: () => {},
      canShowComments: false,
      onOpenComments: () => {},
      floatingLyricActive: false,
      onToggleFloatingLyric: () => {},
      onOpenMore: () => {},
    }));
  });
  const prevBtn = tree.root.findByProps({ accessibilityLabel: '上一首' });
  const nextBtn = tree.root.findByProps({ accessibilityLabel: '下一首' });
  const playBtn = tree.root.findByProps({ accessibilityLabel: '播放' });
  assert.notEqual(prevBtn.props.disabled, true);
  assert.notEqual(nextBtn.props.disabled, true);
  assert.notEqual(playBtn.props.disabled, true);
  act(() => {
    prevBtn.props.onPress();
    nextBtn.props.onPress();
    playBtn.props.onPress();
  });
  assert.deepEqual(calls, ['prev', 'next', 'toggle']);
  act(() => tree.unmount());
});

test('M-REV-3: Marquee 连续切换两首不同长度的长歌名时按新文本宽度更新滚动距离', async () => {
  const startedToValues = [];
  class AnimatedValue {
    constructor(v) { this.value = v; }
    setValue(v) { this.value = v; }
  }
  const load = createLoader({
    react: React,
    'react-native': {
      AccessibilityInfo: {
        isReduceMotionEnabled: async () => false,
        addEventListener: () => ({ remove() {} }),
      },
      Animated: {
        Value: AnimatedValue,
        View: 'Animated.View',
        loop: (seq) => ({ start: () => seq.start(), stop() {} }),
        sequence: (steps) => ({ start: () => steps.forEach((s) => s.start?.()) }),
        timing: (_val, cfg) => ({ start: () => { if (cfg.toValue < 0) startedToValues.push(cfg.toValue); } }),
        delay: () => ({ start() {} }),
      },
      Easing: { linear: (x) => x },
      ScrollView: 'ScrollView',
      Text: 'Text',
      View: 'View',
    },
  });
  const { Marquee } = load('src/screens/immersive/Marquee.tsx');
  let tree;
  try {
    await act(async () => {
      tree = renderer.create(React.createElement(Marquee, { text: '长标题A——非常长的歌名', width: 200 }));
    });
    const textA = tree.root.findByType('Text');
    await act(async () => { textA.props.onLayout({ nativeEvent: { layout: { width: 400 } } }); });
    assert.equal(startedToValues.at(-1), -(400 - 200 + 40));

    // 切到另一首更长的歌名 B，在 B 的 onLayout 到达前不得复用 A 的 400px 宽度启动滚动
    const beforeSwitchCount = startedToValues.length;
    await act(async () => {
      tree.update(React.createElement(Marquee, { text: '长标题B——比上一首还要长很多很多的歌名', width: 200 }));
    });
    assert.equal(startedToValues.length, beforeSwitchCount, '新标题测量完成前不得复用上一首的旧宽度启动滚动');

    const textB = tree.root.findByType('Text');
    await act(async () => { textB.props.onLayout({ nativeEvent: { layout: { width: 600 } } }); });
    assert.equal(startedToValues.at(-1), -(600 - 200 + 40), '新标题测量完成后应按新宽度 600px 启动滚动');
  } finally {
    if (tree) await act(async () => tree.unmount());
  }
});
