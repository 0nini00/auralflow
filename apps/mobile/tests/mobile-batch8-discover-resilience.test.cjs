const assert = require('node:assert/strict');
const test = require('node:test');
const { createLoader, mobileRequire, deferred } = require('./helpers/loadTs.cjs');
const { React, renderer, host, createNativeRenderer } = require('./helpers/renderNative.cjs');
const { act } = renderer;
global.IS_REACT_ACT_ENVIRONMENT = true;

test('M-B8-1: PlaylistSquareScreen 分页去重且切分类到失败分类时清旧卡片并展示 ErrorState', async () => {
  const toasts = [];
  let flatListProps = null;
  let callIndex = 0;
  const page1 = [
    { id: '1', source: 'wy', name: '歌单1' },
    { id: '2', source: 'wy', name: '歌单2' },
  ];
  const page2WithDup = [
    { id: '2', source: 'wy', name: '歌单2' },
    { id: '3', source: 'wy', name: '歌单3' },
  ];

  const base = createNativeRenderer();
  const FlatList = (props) => {
    flatListProps = props;
    return React.createElement('FlatList', props, props.ListFooterComponent, props.refreshControl);
  };

  const load = createLoader({
    react: React,
    '@react-navigation/native': { useNavigation: () => ({ goBack() {} }) },
    'react-native': {
      ...base.native,
      FlatList,
      RefreshControl: host('RefreshControl'),
      ScrollView: host('ScrollView'),
      useWindowDimensions: () => ({ width: 400, height: 800 }),
    },
    'lucide-react-native': new Proxy({}, { get: (_, name) => host(String(name)) }),
    '@/components/CachedImage': { CachedImage: host('CachedImage') },
    '@/components/ScreenScaffold': { ScreenScaffold: host('ScreenScaffold') },
    '@/components/ScreenState': { ErrorState: host('ErrorState'), EmptyState: host('EmptyState') },
    '@/components/Touchable': { Touchable: host('Touchable') },
    '@/components/ui/Toast': { showToast: (msg) => toasts.push(msg) },
    '@/services/hapticService': { hapticLight() {} },
    '@/services/themePaletteModel': { withAlpha: () => '#ffffff' },
    '@/navigation/navigationRef': { openPlaylistDetailScreen() {} },
    '@/stores/themeStore': {
      useThemeStore: (sel) => sel({ mode: 'light', systemTheme: 'light', accentColor: '#17a34a' }),
      getResolvedTheme: () => 'light',
      getThemePalette: () => new Proxy({}, { get: () => '#123456' }),
    },
    '@/services/wyLeaderboardService': {
      WY_PLAYLIST_CATEGORIES: ['全部', '华语'],
      fetchWyPlaylistsByCategory: async (cat) => {
        callIndex += 1;
        if (cat === '华语') throw new Error('华语分类暂不可用');
        if (callIndex === 1) return { playlists: page1, hasMore: true };
        return { playlists: page2WithDup, hasMore: false };
      },
    },
  });

  const { PlaylistSquareScreen } = load('src/screens/PlaylistSquareScreen.tsx');
  let tree;
  try {
    await act(async () => { tree = renderer.create(React.createElement(PlaylistSquareScreen)); });
    assert.deepEqual(flatListProps.data.map((p) => p.id), ['1', '2']);

    // 触底加载第二页（含重复 id='2'），应自动去重为 ['1', '2', '3']
    await act(async () => { flatListProps.onEndReached(); });
    assert.deepEqual(flatListProps.data.map((p) => p.id), ['1', '2', '3']);

    // 切换到失败的「华语」分类：应清空旧列表并展示 ErrorState，而非留着旧歌单弹刷新失败 Toast
    const cnTab = tree.root
      .findAll((node) => node.props && node.props.accessibilityRole === 'radio')
      .find((node) => node.findAllByType('Text').some((t) => t.props.children === '华语'));
    assert.ok(cnTab);
    await act(async () => { cnTab.props.onPress(); });
    assert.equal(tree.root.findAllByType('ErrorState').length, 1);
    assert.equal(toasts.length, 0);
  } finally {
    if (tree) await act(async () => tree.unmount());
  }
});

test('M-B8-2: LeaderboardScreen 已有榜单时下拉刷新失败保留页面并弹 Toast', async () => {
  const toasts = [];
  let shouldFail = false;
  const base = createNativeRenderer();

  const h = createNativeRenderer({
    'react-native': {
      ...base.native,
      RefreshControl: host('RefreshControl'),
    },
    '@/components/CachedImage': { CachedImage: host('CachedImage') },
    '@/components/ScreenScaffold': {
      ScreenScaffold: host('ScreenScaffold'),
      ScreenScrollView: host('ScreenScrollView'),
    },
    '@/components/ScreenState': {
      ErrorState: host('ErrorState'),
      LoadingState: host('LoadingState'),
    },
    '@/components/Touchable': { Touchable: host('Touchable') },
    '@/components/ui/Toast': { showToast: (msg) => toasts.push(msg) },
    '@/navigation/navigationRef': { openPlaylistDetailScreen() {} },
    '@/services/themePaletteModel': { withAlpha: () => '#ffffff' },
    '@/services/hapticService': { hapticLight() {} },
    '@/services/wyLeaderboardService': {
      WY_BOARD_GROUPS: [{ key: 'official', title: '官方榜', boards: [{ id: 'b1', name: '飙升榜' }] }],
      boardToPlaylistInfo: (b) => b,
      fetchWyLeaderboardBoards: async () => {
        if (shouldFail) throw new Error('榜单刷新超时');
        return [{ id: 'b1', name: '飙升榜', group: 'official', topSongs: [{ title: '晴天', artist: '周杰伦' }] }];
      },
    },
  });

  const { LeaderboardScreen } = h.load('src/screens/LeaderboardScreen.tsx');
  let tree;
  try {
    await act(async () => { tree = renderer.create(React.createElement(LeaderboardScreen)); });
    assert.equal(tree.root.findAllByType('ErrorState').length, 0);
    assert.ok(tree.root.findByProps({ accessibilityLabel: '飙升榜，官方排行榜' }));

    shouldFail = true;
    const scrollView = tree.root.findByType('ScreenScrollView');
    await act(async () => { await scrollView.props.refreshControl.props.onRefresh(); });

    // 刷新失败后仍保留已渲染榜单，并通过 Toast 显式提示
    assert.equal(tree.root.findAllByType('ErrorState').length, 0);
    assert.ok(tree.root.findByProps({ accessibilityLabel: '飙升榜，官方排行榜' }));
    assert.equal(toasts.length, 1);
    assert.match(toasts[0], /榜单刷新超时/);
  } finally {
    if (tree) await act(async () => tree.unmount());
  }
});

test('M-B8-3: SimilarSongsScreen 切换 songId 时丢弃晚到的旧请求响应', async () => {
  const firstReq = deferred();
  const secondReq = deferred();
  let lastSongs = [];

  const mocks = {
    react: React,
    'react-native': { FlatList: 'FlatList', View: 'View', Text: 'Text', StyleSheet: { create: (v) => v } },
    'lucide-react-native': { ChevronLeft: 'ChevronLeft', Sparkles: 'Sparkles' },
    '@/stores/themeStore': {
      useThemeStore: (sel) => sel({ mode: 'dark', systemTheme: 'dark', accentColor: '#58a87a' }),
      getResolvedTheme: () => 'dark',
      getThemePalette: () => ({}),
    },
    '@/stores/playerStore': { usePlayerStore: (sel) => sel({ currentSong: null }) },
    '@/services/wyAssetService': {
      getSimilarSongs: (id) => (id === 'song-1' ? firstReq.promise : secondReq.promise),
    },
    '@/services/playerService': { playQueue: async () => {} },
    '@/components/ScreenState': { LoadingState: 'LoadingState', ErrorState: 'ErrorState', EmptyState: 'EmptyState' },
    '@/components/SongList': {
      SongList: (props) => {
        lastSongs = props.songs;
        return React.createElement('SongList', props, props.ListHeaderComponent);
      },
    },
  };
  for (const name of ['IconButton', 'PlaybackActionButtons', 'PlaybackErrorState', 'ScreenScaffold']) {
    mocks[`@/components/${name}`] = { [name]: name };
  }

  const { SimilarSongsScreen } = createLoader(mocks)('src/screens/SimilarSongsScreen.tsx');
  let tree;
  try {
    await act(async () => {
      tree = renderer.create(React.createElement(SimilarSongsScreen, { songId: 'song-1', songName: '第一首' }));
    });
    await act(async () => {
      tree.update(React.createElement(SimilarSongsScreen, { songId: 'song-2', songName: '第二首' }));
    });
    // 第二次请求先返回
    await act(async () => {
      secondReq.resolve([{ id: 'new-1', source: 'wy', name: '新相似曲', singer: 'S' }]);
      await Promise.resolve();
    });
    assert.deepEqual(lastSongs.map((s) => s.id), ['new-1']);

    // 第一次请求晚到，必须被丢弃，不能覆盖当前列表
    await act(async () => {
      firstReq.resolve([{ id: 'stale-1', source: 'wy', name: '旧相似曲', singer: 'S' }]);
      await Promise.resolve();
    });
    assert.deepEqual(lastSongs.map((s) => s.id), ['new-1']);
  } finally {
    if (tree) await act(async () => tree.unmount());
  }
});
