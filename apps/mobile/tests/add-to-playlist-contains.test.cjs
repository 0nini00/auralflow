// 批量"已添加"判定：按 buildSongKey 去重后求交集，
// 歌单内重复歌曲不能让判定虚高，也不能把已添加的歌单显示为可再加。
const test = require('node:test');
const assert = require('node:assert/strict');
const { mobileRequire } = require('./helpers/loadTs.cjs');
const React = mobileRequire('react');
const { act, create } = mobileRequire('react-test-renderer');
global.IS_REACT_ACT_ENVIRONMENT = true;

const song = (id, source = 'wy') => ({ source, id, name: `song-${id}`, singer: 'S' });

function createPlaylistStore(playlists) {
  return {
    usePlaylistStore: selector => selector({
      localPlaylists: playlists,
      addSongsToLocalPlaylist: async () => ({ addedCount: 1, skippedCount: 0 }),
      addSongToWyPlaylist: async () => {},
      createLocalPlaylistWithSongs: async () => {},
    }),
  };
}

function renderModal(targetSongs, playlists) {
  const loader = require('./helpers/loadTs.cjs').createLoader({
    react: React,
    'react-native': {
      Modal: ({ children }) => React.createElement('Modal', null, children),
      View: 'View', Text: 'Text', Pressable: 'Pressable', ScrollView: 'ScrollView',
      KeyboardAvoidingView: 'KeyboardAvoidingView',
      TextInput: 'TextInput', ActivityIndicator: 'ActivityIndicator',
      StyleSheet: { create: x => x, hairlineWidth: 1, absoluteFill: {} },
      Platform: { OS: 'android' },
      useWindowDimensions: () => ({ height: 800 }),
    },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ bottom: 0 }) },
    'lucide-react-native': new Proxy({}, { get: (_, name) => name }),
    '@/components/CachedImage': { CachedImage: 'CachedImage' },
    '@/components/Touchable': { Touchable: props => React.createElement('Touchable', props) },
    '@/hooks/useWyPlaylistSongOptions': { useWyPlaylistSongOptions: () => ({ options: [], loading: false, error: null, loginRequired: false, retry() {} }) },
    '@/stores/playlistStore': createPlaylistStore(playlists),
    '@/stores/favoritesStore': { useFavoritesStore: selector => selector({ favorites: [], toggleFavorite: async () => {} }) },
    '@/components/ui/Toast': { showToast() {} },
    '@/stores/themeStore': { useThemeStore: selector => selector({ mode: 'light', systemTheme: 'light', accentColor: 'green' }), getResolvedTheme: () => 'light', getThemePalette: () => ({}) },
    '@/services/themePaletteModel': { withAlpha: () => '#fff' },
    '@/services/hapticService': { hapticLight() {} },
    '@/services/localPlaylistModel': {
      resolveLocalPlaylistCover: () => undefined,
      getLocalPlaylistTrackCount: playlist => playlist.songs.length,
    },
    '@/services/localPlaylistSelectionModel': require('./helpers/loadTs.cjs').createLoader({})('src/services/localPlaylistSelectionModel.ts'),
  });
  const { AddToLocalPlaylistModal } = loader('src/components/AddToLocalPlaylistModal.tsx');
  let tree;
  act(() => { tree = create(React.createElement(AddToLocalPlaylistModal, { visible: true, songs: targetSongs, onClose() {} })); });
  return tree;
}

/** 按"歌单名，N 首歌曲"的 accessibilityLabel 读取歌单项的 disabled。 */
function optionState(tree, playlistName) {
  const node = tree.root.find(node => String(node.props.accessibilityLabel ?? '').startsWith(`${playlistName}，`));
  assert.ok(node, `未找到歌单项 ${playlistName}`);
  return node.props.disabled;
}

test('歌单有重复歌曲 [A,A] 且目标为 {A,B} 时不能误判为已添加', () => {
  const playlist = { id: 'p1', name: '重复歌单', songs: [song('A'), song('A')] };
  const tree = renderModal([song('A'), song('B')], [playlist]);
  assert.equal(optionState(tree, '重复歌单'), false, '交集 1/2，应仍可添加');
  act(() => tree.unmount());
});

test('单目标 A、歌单已有两个 A 时必须判定为已添加', () => {
  // 加一个不含 A 的歌单，让列表渲染（全部歌单都含目标歌时 modal 显示空态文案）。
  const playlists = [
    { id: 'p1', name: '重复歌单', songs: [song('A'), song('A')] },
    { id: 'p2', name: '其他歌单', songs: [] },
  ];
  const tree = renderModal([song('A')], playlists);
  assert.equal(optionState(tree, '重复歌单'), true, '交集 1/1，重复歌曲不能让判定失效');
  act(() => tree.unmount());
});

test('目标全部在歌单中（去重后）才禁用', () => {
  const playlists = [
    { id: 'p1', name: '全有歌单', songs: [song('A'), song('B'), song('B')] },
    { id: 'p2', name: '缺歌单', songs: [] },
  ];
  const tree = renderModal([song('A'), song('B')], playlists);
  assert.equal(optionState(tree, '全有歌单'), true);
  assert.equal(optionState(tree, '缺歌单'), false);
  act(() => tree.unmount());
});
