const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { createLoader, mobileRequire } = require('./helpers/loadTs.cjs');
const React = mobileRequire('react');
const { act, create } = mobileRequire('react-test-renderer');
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const nativeRoot = path.dirname(mobileRequire.resolve('@react-navigation/native/package.json'));
const { StackRouter, StackActions, CommonActions } = mobileRequire(
  mobileRequire.resolve('@react-navigation/routers', { paths: [nativeRoot] }),
);

test('从我的及设置进入历史使用独立栈页，返回保留原页面和曲库分区', () => {
  for (const fromSettings of [false, true]) {
    const router = StackRouter({ initialRouteName: 'MainTabs' });
    const options = { routeNames: ['MainTabs', 'Settings', 'History'], routeParamList: {}, routeGetIdList: {} };
    let state = router.getInitialState(options);
    const dispatch = action => { state = router.getStateForAction(state, action, options) ?? state; };
    dispatch(CommonActions.navigate('MainTabs', { screen: 'MyMusicTab' }));
    if (fromSettings) dispatch(StackActions.push('Settings'));
    const previous = state;
    let librarySection = 'downloads';
    const navigation = createLoader({
      '@react-navigation/native': { StackActions, createNavigationContainerRef: () => ({
        isReady: () => true, dispatch, navigate: (name, params) => dispatch(CommonActions.navigate(name, params)),
      }) },
      '@/stores/settingsCategoryStore': {},
      '@/stores/librarySectionStore': { useLibrarySectionStore: { getState: () => ({ requestSection: section => { librarySection = section; } }) } },
    })('src/navigation/navigationRef.ts');
    navigation.openHistoryScreen();
    assert.equal(state.routes.at(-1).name, 'History');
    assert.equal(librarySection, 'downloads');
    dispatch(CommonActions.goBack());
    assert.deepEqual(state.routes, previous.routes);
  }
});

async function mount(t, name, overrides = {}) {
  const events = [];
  const history = { history: [], entries: [], loading: false, error: null, loadHistory: async () => {}, ...overrides.history };
  const mocks = {
    react: React,
    'react-native': { View: 'View', Text: 'Text', StyleSheet: { create: x => x, hairlineWidth: 1 }, Alert: { alert: (...args) => events.push(['alert', ...args]) } },
    'lucide-react-native': { ChevronRight: 'ChevronRight', Cloud: 'Cloud', Code2: 'Code2', RefreshCw: 'RefreshCw', Settings: 'Settings' },
    '@/stores/themeStore': { useThemeStore: select => select({}), getResolvedTheme: () => 'light', getThemePalette: () => ({}) },
    '@/stores/accountStore': { useAccountStore: select => select({ checkStatus: async () => {} }) },
    '@/stores/favoritesStore': { useFavoritesStore: select => select({ favorites: [], loadFromStorage: async () => {} }) },
    '@/stores/listeningStatsStore': { useListeningStatsStore: select => select({ events: [], load: async () => {}, error: null, warning: null }), reportListeningStatsError() {} },
    '@/stores/historyStore': { useHistoryStore: select => select(history) },
    '@/stores/localMusicStore': { useLocalMusicStore: select => select({ localSongs: [], loading: false, error: null }) },
    '@/stores/downloadStore': { useDownloadStore: select => select({ downloads: [], downloading: [], failedDownloads: [], loading: false, error: null, loadDownloads() {} }) },
    '@/stores/librarySectionStore': { useLibrarySectionStore: select => select({ section: 'playlists', requestSection: value => events.push(['section', value]) }) },
    '@/services/playerService': { playQueue: async (...args) => events.push(['play', ...args]) },
    '@/services/logger': { logger: { warn: (...args) => events.push(['warn', ...args]) } },
    '@/navigation/navigationRef': Object.fromEntries(['openCloudDriveScreen', 'openHistoryScreen', 'openLikedSongsScreen', 'openListeningStatsScreen', 'openSearchScreen', 'openSettingsScreen']
      .map(key => [key, (...args) => events.push([key, ...args])])),
    '@/components/ScreenScaffold': { ScreenScaffold: 'ScreenScaffold', ScreenScrollView: 'ScreenScrollView' },
    '@/components/ScreenState': { ErrorState: 'ErrorState', LoadingState: 'LoadingState' },
    '@/components/settings/SettingsRow': { SettingsRow: 'SettingsRow' },
    '@/components/library/SongCollectionControls': { SongCollectionHeader: 'SongCollectionHeader', SongCollectionActions: 'SongCollectionActions' },
  };
  for (const component of ['AccountInfo', 'IconButton', 'LargeHeader', 'QuickActionCard', 'RecentlyPlayedSection', 'SectionHeader', 'Touchable',
    'DownloadList', 'DownloadDirectoryRow', 'HistorySection', 'ActionButton', 'SegmentedChips', 'PlaybackErrorState', 'SongList']) {
    mocks[`@/components/${component}`] = { [component]: component };
  }
  for (const component of ['FavoritesSection', 'PlaylistsSection']) mocks[`@/components/library/${component}`] = { [component]: component };
  const Screen = createLoader(mocks)(`src/screens/${name}.tsx`)[name];
  let tree;
  await act(async () => { tree = create(React.createElement(Screen, { onNavigateToPlayer() {} })); });
  t.after(async () => { await act(async () => tree.unmount()); });
  return { tree, events, updateHistory: async changes => {
    Object.assign(history, changes);
    await act(async () => tree.update(React.createElement(Screen, { onNavigateToPlayer() {} })));
  } };
}

test('曲库仅有歌单、喜欢、本地、下载四个分区', async t => {
  const { tree, events } = await mount(t, 'LibraryScreen');
  const chips = tree.root.findByType('SegmentedChips');
  assert.deepEqual(chips.props.items.map(item => item.label), ['歌单', '喜欢', '本地', '下载']);
  for (const item of chips.props.items) chips.props.onChange(item.key);
  assert.deepEqual(events, [['section', 'playlists'], ['section', 'favorites'], ['section', 'local'], ['section', 'downloads']]);
});

test('我的移除重复快捷卡，云盘紧随账号，统计整卡可点击', async t => {
  const { tree, events } = await mount(t, 'MyMusicScreen');
  assert.equal(tree.root.findAllByType('QuickActionCard').length, 0);
  const account = tree.root.findByType('AccountInfo');
  const cloud = tree.root.findAllByType('SettingsRow').find(node => node.props.title === '音乐云盘');
  assert.ok(cloud);
  assert.equal(account.parent, cloud.parent, '音乐云盘应与账号归在同一组');
  account.props.onAccountPress();
  cloud.props.onPress();
  const stats = tree.root.findAllByType('Touchable').filter(node => node.props.onPress && node.props.accessibilityRole === 'button');
  assert.equal(stats.length, 1);
  assert.ok(stats[0].findAllByType('Text').some(node => node.props.children === '收听时长'));
  stats[0].props.onPress();
  tree.root.findByType('RecentlyPlayedSection').props.onOpenAll();
  assert.deepEqual(events, [['openSettingsScreen', 'Account'], ['openCloudDriveScreen'], ['openListeningStatsScreen'], ['openHistoryScreen']]);
});

test('历史读取失败保留错误与重试，不显示没有播放记录', async t => {
  let reads = 0;
  const { tree } = await mount(t, 'MyMusicScreen', { history: {
    error: '历史文件损坏', loadHistory: async () => { reads++; throw new Error('历史文件损坏'); },
  } });
  assert.equal(tree.root.findAllByType('RecentlyPlayedSection').length, 0);
  const error = tree.root.findByType('ErrorState');
  assert.equal(error.props.message, '历史文件损坏');
  await act(async () => error.props.onRetry());
  assert.equal(reads, 2);
});

test('独立历史页保留所选日期的播放队列与移除参数，并展示移除失败', async t => {
  const removed = [];
  const { tree, events } = await mount(t, 'HistoryScreen', { history: {
    removeFromHistory: async (...args) => { removed.push(args); throw new Error('存储空间不足'); },
  } });
  const section = tree.root.findByType('HistorySection');
  const song = { id: 'same', source: 'wy', name: '歌曲' };
  const day = new Date(2026, 10, 27).getTime();
  await act(async () => section.props.onPlay([song], 0));
  await act(async () => section.props.onDelete(song, day));
  assert.deepEqual(removed, [['same', 'wy', day]]);
  assert.deepEqual(events, [['play', [song], 0], ['alert', '移除历史失败', '存储空间不足']]);
});

test('历史页读取失败提供重试，重试后显示日期浏览', async t => {
  let reads = 0;
  const history = { error: '读取失败', loadHistory: async () => { reads++; } };
  const { tree, updateHistory } = await mount(t, 'HistoryScreen', { history });
  assert.equal(tree.root.findAllByType('HistorySection').length, 0);
  const error = tree.root.findByType('ErrorState');
  assert.equal(error.props.message, '读取失败');
  await act(async () => error.props.onRetry());
  assert.equal(reads, 2);
  await updateHistory({ error: null });
  assert.equal(tree.root.findAllByType('ErrorState').length, 0);
  assert.equal(tree.root.findAllByType('HistorySection').length, 1);
});

test('历史存储拒绝移除时保持原记录，并向页面报告失败', async () => {
  const song = { id: 'same', source: 'wy', name: '歌曲', singer: '歌手', albumName: '' };
  const entry = { key: 'wy:same', song, playedAt: Date.now() };
  const errors = [];
  const load = createLoader({
    zustand: mobileRequire('zustand'),
    '@react-native-async-storage/async-storage': {
      multiGet: async () => [['history', JSON.stringify([entry])], ['timestamps', '{}']],
      multiSet: async () => { throw new Error('disk full'); },
    },
    '@/services/logger': { logger: { warn: (...args) => errors.push(args) } },
  });
  const store = load('src/stores/historyStore.ts').useHistoryStore;
  await store.getState().loadHistory();
  await assert.rejects(store.getState().removeFromHistory(song.id, song.source, entry.playedAt), /disk full/);
  assert.equal(store.getState().entries.length, 1);
  assert.equal(errors.length, 1);
});

test('历史独立页面有标题、返回按钮和迷你播放器', async t => {
  let backs = 0;
  const mocks = {
    react: React,
    'react-native': { View: 'View', StatusBar: 'StatusBar', StyleSheet: { create: x => x },
      BackHandler: { addEventListener: () => ({ remove() {} }) },
      Keyboard: { addListener: () => ({ remove() {} }) } },
    'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView', useSafeAreaInsets: () => ({ bottom: 16 }) },
    '@/stores/themeStore': { useThemeStore: select => select({}), getResolvedTheme: () => 'light', getThemePalette: () => ({}) },
    '@/stores/playerStore': { usePlayerStore: select => select({ currentSong: { id: '1', source: 'wy', name: 'Song', singer: 'S' } }) },
    '@/navigation/navigationRef': { navigationRef: {
      getRootState: () => ({ index: 1, routes: [{ name: 'MainTabs' }, { name: 'History' }] }),
      isReady: () => true, canGoBack: () => true, goBack: () => { backs++; }, addListener: () => () => {},
    }, openPlayerScreen() {} },
    '@/components/ui/Toast': { ToastHost: 'ToastHost' },
  };
  for (const name of ['AppBackground', 'BackgroundPlaybackGuard', 'PageHeader', 'PlayerBar']) mocks[`@/components/${name}`] = { [name]: name };
  const { AppShell } = createLoader(mocks)('src/components/AppShell.tsx');
  let tree;
  await act(async () => { tree = create(React.createElement(AppShell, null, 'history')); });
  t.after(async () => { await act(async () => tree.unmount()); });
  const header = tree.root.findByType('PageHeader');
  assert.equal(header.props.title, '播放历史');
  assert.equal(header.props.canGoBack, true);
  header.props.onGoBack();
  assert.equal(backs, 1);
  assert.equal(tree.root.findAllByType('PlayerBar').length, 1);
});
