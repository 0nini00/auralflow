const assert = require('node:assert/strict');
const test = require('node:test');
const { createLoader, mobileRequire, deferred } = require('./helpers/loadTs.cjs');
const React = mobileRequire('react');
const { act, create } = mobileRequire('react-test-renderer');
global.IS_REACT_ACT_ENVIRONMENT = true;

const owned = { id: '42', source: 'wy', name: '空歌单', subscribed: false, creator: { userId: 'A' } };

async function render(t, playlist, { remove = async () => {}, subscribe = async () => {}, loggedIn = true } = {}) {
  const alerts = [], calls = [];
  let returns = 0;
  let focused = true;
  const state = { currentPlaylist: playlist, currentPlaylistSongs: [], loading: false, error: null,
    fetchPlaylistDetail: async () => {},
    deleteWyPlaylist: async (...args) => { calls.push(['delete', ...args]); await remove(); },
    setWyPlaylistSubscribed: async (...args) => { calls.push(['subscribe', ...args]); await subscribe(); },
  };
  const mocks = {
    react: React,
    '@react-navigation/native': { useFocusEffect: callback => React.useEffect(() => focused ? callback() : undefined, [callback, focused]) },
    'react-native': { View: 'View', Text: 'Text', FlatList: 'FlatList', Pressable: 'Pressable', RefreshControl: 'RefreshControl',
      StyleSheet: { create: x => x }, Alert: { alert: (...args) => alerts.push(args) } },
    'lucide-react-native': new Proxy({}, { get: (_, name) => name }),
    // 详情页在选择模式下按设备底部安全区留出工具栏高度
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) },
    '@/hooks/useHeaderReveal': { useHeaderReveal: () => ({ reveal: 0, onScroll() {} }) },
    '@/stores/playlistStore': { usePlaylistStore: select => select(state) },
    '@/stores/accountStore': { useAccountStore: select => select({ isLoggedIn: loggedIn, user: loggedIn ? { userId: 'A' } : null }) },
    '@/stores/playerStore': { usePlayerStore: select => select({ currentSong: null }) },
    '@/stores/downloadStore': { useDownloadStore: select => select({}) },
    '@/stores/themeStore': { useThemeStore: select => select({}), getResolvedTheme: () => 'light', getThemePalette: () => ({}) },
    '@/services/playerService': {},
    '@/services/hapticService': { hapticLight() {} },
    '@/services/themePaletteModel': { withAlpha: () => '#ffffff' },
    '@/components/SongList': { SongList: props => React.createElement('SongList', props, props.ListHeaderComponent, props.ListFooterComponent) },
    '@/components/DetailHero': { DetailHero: props => React.createElement('DetailHero', props, props.actions) },
    '@/components/BatchActionBar': { BatchActionBar: 'BatchActionBar' },
    '@/components/ScreenState': { ErrorState: 'ErrorState', EmptyState: 'EmptyState' },
  };
  for (const name of ['ActionButton', 'Touchable', 'AddToLocalPlaylistModal', 'DownloadQualityModal', 'ScreenScaffold',
    'PlaylistDetailSkeleton', 'PlaybackErrorState', 'SectionHeader', 'FloatingDetailHeader']) {
    mocks[`@/components/${name}`] = { [name]: name };
  }
  const Screen = createLoader(mocks)('src/screens/PlaylistDetailScreen.tsx').PlaylistDetailScreen;
  const props = { playlist, onBack: () => returns++, onNavigateToPlayer() {} };
  let tree;
  await act(async () => { tree = create(React.createElement(Screen, props)); });
  t.after(() => act(() => tree.unmount()));
  return { tree, alerts, calls, returns: () => returns,
    focus: value => { focused = value; tree.update(React.createElement(Screen, props)); },
    buttons: () => tree.root.findAllByType('ActionButton'),
    button: label => tree.root.findByProps({ accessibilityLabel: label }),
  };
}

test('空自建歌单可删除，确认前不请求，成功前不返回，等待期间禁用重复删除', async t => {
  const pending = deferred();
  const h = await render(t, owned, { remove: () => pending.promise });
  assert.deepEqual(h.buttons().map(b => b.props.label), ['删除']);
  act(() => h.button('删除').props.onPress());
  assert.deepEqual(h.calls, []);
  const confirmation = h.alerts[0][2].find(button => button.style === 'destructive');
  await act(async () => { confirmation.onPress(); });
  assert.deepEqual(h.calls, [['delete', '42']]);
  assert.equal(h.returns(), 0);
  assert.equal(h.button('删除').props.disabled, true);
  await act(async () => { pending.resolve(); });
  assert.equal(h.returns(), 1);
});

test('空歌单删除失败显示错误，留在当前页面并可重试', async t => {
  const h = await render(t, owned, { remove: async () => { throw new Error('code=501'); } });
  act(() => h.button('删除').props.onPress());
  await act(async () => { h.alerts[0][2].find(button => button.style === 'destructive').onPress(); });
  assert.equal(h.returns(), 0);
  assert.deepEqual(h.alerts.at(-1).slice(0, 2), ['删除失败', 'code=501']);
  assert.equal(h.button('删除').props.disabled, false);
});

test('删除等待期间离开页面，迟到成功不能再次返回导航', async t => {
  const pending = deferred();
  const h = await render(t, owned, { remove: () => pending.promise });
  act(() => h.button('删除').props.onPress());
  await act(async () => { h.alerts[0][2].find(button => button.style === 'destructive').onPress(); });
  act(() => h.tree.unmount());
  await act(async () => { pending.resolve(); });
  assert.equal(h.returns(), 0);
});

test('打开新页面但旧详情仍在导航栈时，迟到删除不得关闭新页面', async t => {
  const pending = deferred();
  const h = await render(t, owned, { remove: () => pending.promise });
  act(() => h.button('删除').props.onPress());
  await act(async () => { h.alerts[0][2].find(button => button.style === 'destructive').onPress(); });
  act(() => h.focus(false));
  await act(async () => { pending.resolve(); });
  assert.equal(h.returns(), 0);
});

test('失焦后再返回同一歌单，旧删除失败不污染当前页面', async t => {
  const pending = deferred();
  const h = await render(t, owned, { remove: () => pending.promise });
  act(() => h.button('删除').props.onPress());
  await act(async () => { h.alerts[0][2].find(button => button.style === 'destructive').onPress(); });
  act(() => h.focus(false));
  act(() => h.focus(true));
  await act(async () => { pending.reject(new Error('旧页面错误')); });
  assert.equal(h.alerts.length, 1);
  assert.equal(h.button('删除').props.disabled, false);
});

test('空收藏歌单可取消收藏，成功后切换状态', async t => {
  const playlist = { ...owned, subscribed: true, creator: { userId: 'B' } };
  const h = await render(t, playlist);
  assert.deepEqual(h.buttons().map(b => b.props.label), ['已收藏']);
  await act(async () => { h.button('已收藏').props.onPress(); });
  assert.deepEqual(h.calls, [['subscribe', 'A', playlist, false]]);
  assert.deepEqual(h.buttons().map(b => b.props.label), ['收藏']);
});

for (const playlist of [{ ...owned, specialType: 5 }, { ...owned, source: 'tx' }, { ...owned, creator: undefined }]) {
  test(`歌单 ${JSON.stringify(playlist)} 不提供错误的删除入口`, async t => {
    const h = await render(t, playlist);
    assert.equal(h.buttons().some(b => b.props.label === '删除'), false);
  });
}

test('未登录不显示在线管理按钮', async t => {
  const h = await render(t, owned, { loggedIn: false });
  assert.deepEqual(h.buttons(), []);
});
