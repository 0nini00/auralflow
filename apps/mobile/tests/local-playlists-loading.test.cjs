const assert = require('node:assert/strict');
const test = require('node:test');
const { createLoader, deferred, mobileRequire } = require('./helpers/loadTs.cjs');
const React = mobileRequire('react');
const { act, create } = mobileRequire('react-test-renderer');

global.IS_REACT_ACT_ENVIRONMENT = true;

async function renderSection(t, playlists = []) {
  const requests = [], logs = [];
  const state = { localPlaylists: playlists, playlists: [], playlistsLoading: false, playlistsError: null,
    loadLocalPlaylists() { const gate = deferred(); requests.push(gate); return gate.promise; } };
  const host = name => ({ children, ...props }) => React.createElement(name, props, children);
  const load = createLoader({
    react: React,
    'react-native': { View: 'View', Text: 'Text', ActivityIndicator: 'ActivityIndicator', Pressable: 'Pressable',
      Modal: ({ visible, children }) => visible ? React.createElement('Modal', {}, children) : null,
      StyleSheet: { create: value => value }, Platform: { OS: 'android' } },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ bottom: 24 }) },
    'lucide-react-native': new Proxy({}, { get: (_, name) => host(name) }),
    '@/stores/themeStore': { useThemeStore: select => select({}), getResolvedTheme: () => 'light', getThemePalette: () => ({}) },
    '@/stores/accountStore': { useAccountStore: select => select({ isLoggedIn: false, user: null }) },
    '@/stores/playlistStore': { usePlaylistStore: select => select(state) },
    '@/components/SectionHeader': { SectionHeader: ({ action, ...props }) => React.createElement('SectionHeader', props, action) },
    '@/components/ActionButton': { ActionButton: 'ActionButton' },
    '@/components/CachedImage': { CachedImage: 'CachedImage' },
    '@/components/ImportPlaylistLinkModal': { ImportPlaylistLinkModal: 'ImportPlaylistLinkModal' },
    '@/components/Touchable': { Touchable: 'Touchable' },
    '@/components/ui/Toast': { showToast() {} },
    '@/navigation/navigationRef': {}, '@/services/playlistTransferService': {},
    '@/services/logger': { logger: { error: (...args) => logs.push(args) } },
  });
  const { PlaylistsSection } = load('src/components/library/PlaylistsSection.tsx');
  let renderer;
  await act(async () => { renderer = create(React.createElement(PlaylistsSection)); });
  t.after(() => act(() => renderer.unmount()));
  return {
    renderer, requests, logs,
    text: () => renderer.root.findAllByType('Text').flatMap(node => node.children.filter(child => typeof child === 'string')).join(' '),
    buttons: label => renderer.root.findAll(node => node.props.accessibilityLabel === label),
  };
}

test('首次读取显示加载，不提前显示空库新建卡；成功后才进入空态', async t => {
  const h = await renderSection(t);
  assert.match(h.text(), /正在读取本地歌单/);
  assert.equal(h.buttons('新建歌单').length, 0);
  assert.equal(h.buttons('新建本地歌单')[0].props.disabled, true);
  await act(async () => h.requests[0].resolve());
  assert.doesNotMatch(h.text(), /正在读取/);
  assert.equal(h.buttons('新建歌单').length, 1);
  assert.equal(h.buttons('新建本地歌单')[0].props.disabled, false);
});

test('读取失败显示原因与重试，重试成功后清除错误', async t => {
  const h = await renderSection(t);
  await act(async () => h.requests[0].reject(new Error('storage unavailable')));
  assert.match(h.text(), /storage unavailable/);
  assert.equal(h.logs.length, 1);
  assert.equal(h.buttons('新建歌单').length, 0);
  const retry = h.buttons('重试读取本地歌单')[0];
  assert.ok(retry);
  await act(async () => retry.props.onPress());
  assert.equal(h.requests.length, 2);
  assert.match(h.text(), /正在读取本地歌单/);
  await act(async () => h.requests[1].resolve());
  assert.doesNotMatch(h.text(), /storage unavailable/);
  assert.equal(h.buttons('新建歌单').length, 1);
});

test('重新读取期间及失败后保留已显示的歌单', async t => {
  const h = await renderSection(t, [{ id: 'kept', name: '保留歌单', songs: [], createdAt: 1, updatedAt: 1 }]);
  assert.match(h.text(), /保留歌单/);
  await act(async () => h.requests[0].reject(new Error('read failed')));
  assert.match(h.text(), /保留歌单/);
  assert.match(h.text(), /read failed/);
});
