const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { createLoader, mobileRequire, mobileRoot } = require('./helpers/loadTs.cjs');

const React = mobileRequire('react');
const { act, create } = mobileRequire('react-test-renderer');
global.IS_REACT_ACT_ENVIRONMENT = true;

test('M-P2-1: webdavStore 使用结构化 messageKind，不依赖中文子串推断成功/失败', async () => {
  let testResult = '连接正常';
  let uploadError = null;
  const load = createLoader({
    zustand: mobileRequire('zustand'),
    '@/components/ui/Toast': { showToast() {} },
    '@/services/logger': { logger: { error() {}, warn() {}, info() {} } },
    '../services/webdavSyncService': {
      loadWebdavConfig: async () => ({ url: 'https://dav.example.com/', username: 'u', password: 'p', autoSyncPlaylists: false }),
      saveWebdavConfig: async () => {},
      testSync: async () => testResult,
      uploadPlaylistsSync: async () => { if (uploadError) throw uploadError; },
      downloadPlaylistsSync: async () => {},
      uploadSourcesSync: async () => {},
      downloadSourcesSync: async () => {},
      autoSyncPlaylistsOnce: async () => {},
    },
  });
  const { useWebdavStore } = load('src/stores/webdavStore.ts');

  await useWebdavStore.getState().testSync();
  assert.equal(useWebdavStore.getState().messageKind, 'success');

  testResult = '未成功但文字含成功字样';
  await useWebdavStore.getState().testSync();
  assert.equal(useWebdavStore.getState().messageKind, 'error', '非连接正常结果必须显式标记为 error');

  uploadError = new Error('网络超时');
  await assert.rejects(() => useWebdavStore.getState().uploadPlaylists());
  assert.equal(useWebdavStore.getState().messageKind, 'error');
});

test('M-P2-2: QueueModal 提供「定位当前歌曲」入口并调用列表 scrollToCurrent', () => {
  const calls = [];
  const songA = { source: 'wy', id: 'a', name: '甲', singer: '歌手' };
  const songB = { source: 'wy', id: 'b', name: '乙', singer: '歌手' };
  const DraggableQueueList = React.forwardRef((props, ref) => {
    React.useImperativeHandle(ref, () => ({
      cancelDrag: () => calls.push('cancelDrag'),
      scrollToCurrent: () => calls.push('scrollToCurrent'),
    }));
    return React.createElement('DraggableQueueList', { height: props.height });
  });
  const load = createLoader({
    react: React,
    'react-native': {
      View: 'View', Text: 'Text',
      StyleSheet: { create: x => x, hairlineWidth: 1 },
      useWindowDimensions: () => ({ width: 390, height: 844 }),
    },
    'lucide-react-native': { X: 'X' },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ bottom: 0 }) },
    '@/stores/playerStore': { usePlayerStore: s => s({ currentSong: songB, currentIndex: 1 }) },
    '@/components/queue/DraggableQueueList': { DraggableQueueList },
    '@/components/BottomSheet': { BottomSheet: ({ children }) => React.createElement('BottomSheet', null, children) },
    '@/components/Touchable': { Touchable: 'Touchable' },
  });
  const { QueueModal } = load('src/components/QueueModal.tsx');
  let tree;
  try {
    act(() => {
      tree = create(React.createElement(QueueModal, {
        visible: true,
        queue: [songA, songB],
        queueModel: {
          title: '播放队列',
          closeLabel: '关闭',
          summary: '共 2 首',
          items: [
            { key: 'a', index: 0, title: '甲', subtitle: '歌手', isCurrent: false },
            { key: 'b', index: 1, title: '乙', subtitle: '歌手', isCurrent: true },
          ],
          management: { canClearQueue: true, clearLabel: '清空队列' },
        },
        palette: { surface: '#111', border: '#333', text: '#fff', textMuted: '#aaa', surfaceMuted: '#222', primaryInk: '#4c8', dangerInk: '#f66' },
        onClose() {},
        onPlayItem() {},
        onRemoveItem() {},
        onClear() {},
      }));
    });
    const locate = tree.root.find(node => node.type === 'Touchable' && node.props.accessibilityLabel === '定位当前歌曲');
    act(() => locate.props.onPress());
    assert.deepEqual(calls, ['cancelDrag', 'scrollToCurrent']);
  } finally {
    if (tree) act(() => tree.unmount());
  }
});

test('M-P2-3: WebDavSyncScreen 密码显隐、独立 loading 与弹窗统一使用 sheet.scrim', () => {
  const webdavSrc = fs.readFileSync(path.join(mobileRoot, 'src/screens/WebDavSyncScreen.tsx'), 'utf8');
  assert.doesNotMatch(webdavSrc, /includes\("成功"\)/, '不得用中文子串推断成功态');
  assert.match(webdavSrc, /activeAction === "test"/);
  assert.match(webdavSrc, /activeAction === "downloadPlaylists"/);
  assert.match(webdavSrc, /accessibilityLabel=\{showPassword \? "隐藏密码" : "显示密码"\}/);

  for (const rel of [
    'src/components/DiagnosticReport.tsx',
    'src/components/SaveQueueButton.tsx',
    'src/components/PlaybackHandoffControls.tsx',
  ]) {
    const src = fs.readFileSync(path.join(mobileRoot, rel), 'utf8');
    assert.match(src, /sheet\.scrim/, `${rel} 应使用统一 sheet.scrim`);
    assert.doesNotMatch(src, /rgba\(0,0,0,0\.45\)/, `${rel} 不得硬编码 rgba(0,0,0,0.45)`);
  }

  const scrobbleSrc = fs.readFileSync(path.join(mobileRoot, 'src/components/settings/ScrobbleSettings.tsx'), 'utf8');
  assert.doesNotMatch(scrobbleSrc, /thumbColor="#FFFFFF"/);

  const accountSrc = fs.readFileSync(path.join(mobileRoot, 'src/components/AccountInfo.tsx'), 'utf8');
  assert.doesNotMatch(accountSrc, /#ff9800|#f57c00/);
});
