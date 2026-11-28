const assert = require('node:assert/strict');
const test = require('node:test');
const { createLoader, mobileRequire } = require('./helpers/loadTs.cjs');
const React = mobileRequire('react');
const { act, create } = mobileRequire('react-test-renderer');
global.IS_REACT_ACT_ENVIRONMENT = true;
const songs = [
  { id: 'a', source: 'local', name: 'Alpha', singer: 'Z', albumName: 'Night', isLocal: true, url: 'file:///a.mp3' },
  { id: 'b', source: 'local', name: 'Beta', singer: 'A', albumName: 'Day', isLocal: true, url: 'file:///b.mp3' },
  { id: 'a', source: 'tx', name: 'Alpha remix', singer: 'B', albumName: 'Night' },
];

async function renderScreen(t, kind) {
  const events = [], alerts = [];
  const remove = async targets => events.push(['remove', targets]);
  const player = Object.assign(select => select({ currentSong: songs[0] }), { getState: () => ({ addToQueue: song => events.push(['queue', song]) }) });
  const mocks = {
    react: React,
    'react-native': { View: 'View', Text: 'Text', Pressable: 'Pressable', TextInput: 'TextInput',
      FlatList: 'FlatList', StyleSheet: { create: x => x }, Alert: { alert: (...args) => alerts.push(args) } },
    'lucide-react-native': new Proxy({}, { get: (_, name) => name }),
    '@/stores/localMusicStore': { useLocalMusicStore: select => select({ localSongs: songs, loading: false, error: null, scanProgress: null,
      removeLocalSongs: remove, removeLocalSong: async song => remove([song]) }) },
    '@/stores/favoritesStore': { useFavoritesStore: select => select({ favorites: songs, loaded: true, loadFromStorage: async () => {}, removeFavorites: remove }) },
    '@/stores/playerStore': { usePlayerStore: player },
    '@/stores/historyStore': { useHistoryStore: select => select({ history: [], entries: [] }) },
    '@/stores/downloadStore': { useDownloadStore: select => select({ loading: false, error: null, loadDownloads() {} }) },
    '@/stores/librarySectionStore': { useLibrarySectionStore: select => select({ section: 'local', requestSection() {} }) },
    '@/stores/themeStore': { useThemeStore: select => select({}), getResolvedTheme: () => 'light', getThemePalette: () => ({}) },
    '@/services/playerService': { playQueue: async (queue, index) => events.push(['play', queue, index]) },
    '@/components/ui/Toast': { showToast: (...args) => events.push(['toast', ...args]) },
    '@/components/ScreenScaffold': { ScreenScaffold: 'ScreenScaffold', ScreenScrollView: 'ScreenScrollView' },
    '@/components/ScreenState': { ErrorState: 'ErrorState', LoadingState: 'LoadingState', EmptyState: 'EmptyState' },
    '@/components/SongList': { SongList: ({ ListHeaderComponent, ListFooterComponent, ...props }) =>
      React.createElement('SongList', props, ListHeaderComponent, ListFooterComponent) },
    '@/components/BatchActionBar': { BatchActionBar: 'BatchActionBar' },
  };
  for (const name of ['DownloadList', 'DownloadDirectoryRow', 'HistorySection', 'ActionButton', 'SegmentedChips',
    'PlaybackErrorState', 'PlaybackActionButtons', 'SectionHeader', 'AddToLocalPlaylistModal']) mocks['@/components/' + name] = { [name]: name };
  for (const name of ['FavoritesSection', 'PlaylistsSection']) mocks['@/components/library/' + name] = { [name]: name };
  const name = kind === 'local' ? 'LibraryScreen' : 'LikedSongsScreen';
  const Screen = createLoader(mocks)(`src/screens/${name}.tsx`)[name];
  let tree;
  await act(async () => { tree = create(React.createElement(Screen, { onBack() {}, onNavigateToPlayer() {} })); });
  t.after(() => act(() => tree.unmount()));
  return { tree, events, alerts, list: () => tree.root.findByType('SongList'),
    input: () => tree.root.findByType('TextInput'), bar: () => tree.root.findByType('BatchActionBar') };
}

for (const kind of ['local', 'favorites']) {
  test(`${kind}按关键词筛选、歌手排序，播放使用当前可见队列`, async t => {
    const h = await renderScreen(t, kind);
    act(() => h.input().props.onChangeText('  nIgHt  '));
    assert.deepEqual(h.list().props.songs.map(s => s.name), ['Alpha', 'Alpha remix']);
    const sort = h.tree.root.findByProps({ accessibilityLabel: '排序：歌手' });
    act(() => sort.props.onPress());
    assert.deepEqual(h.list().props.songs.map(s => s.name), ['Alpha remix', 'Alpha']);
    await act(async () => h.list().props.onPlay(h.list().props.songs[1], 1));
    const playing = h.events.find(e => e[0] === 'play');
    assert.deepEqual(playing[1].map(s => s.name), ['Alpha remix', 'Alpha']);
    assert.equal(playing[2], 1);
    assert.deepEqual(songs.map(s => s.name), ['Alpha', 'Beta', 'Alpha remix']);
  });

  test(`${kind}全选只作用于筛选结果，批量加入队列与歌单保持来源身份`, async t => {
    const h = await renderScreen(t, kind);
    act(() => h.input().props.onChangeText('night'));
    act(() => h.list().props.onLongPressSong(songs[0], 0));
    assert.equal(h.list().props.selectionMode, true);
    act(() => h.bar().props.onToggleSelectAll());
    assert.equal(h.list().props.selectedKeys.size, 2);
    act(() => h.bar().props.actions.find(action => action.key === 'playlist').onPress());
    const modal = h.tree.root.findByType('AddToLocalPlaylistModal');
    assert.equal(modal.props.visible, true);
    assert.deepEqual(modal.props.songs.map(s => `${s.source}:${s.id}`), ['local:a', 'tx:a']);
    act(() => modal.props.onClose());
    act(() => h.bar().props.actions.find(action => action.key === 'queue').onPress());
    assert.deepEqual(h.events.filter(e => e[0] === 'queue').map(e => `${e[1].source}:${e[1].id}`), ['local:a', 'tx:a']);
    assert.equal(h.list().props.selectionMode, false);
  });

  test(`${kind}切换筛选清除隐藏选择，移除确认明确保留设备文件`, async t => {
    const h = await renderScreen(t, kind);
    act(() => h.list().props.onLongPressSong(songs[0], 0));
    act(() => h.input().props.onChangeText('Beta'));
    assert.equal(h.list().props.selectedKeys.size, 0);
    act(() => h.bar().props.onToggleSelectAll());
    act(() => h.bar().props.actions.find(action => action.key === 'remove').onPress());
    assert.equal(h.events.filter(e => e[0] === 'remove').length, 0);
    assert.match(h.alerts[0][1], /不会删除设备.*文件/);
    await act(async () => h.alerts[0][2].find(button => button.style === 'destructive').onPress());
    assert.deepEqual(h.events.find(e => e[0] === 'remove')[1].map(s => s.id), ['b']);
    assert.equal(h.list().props.selectionMode, false);
  });
}
