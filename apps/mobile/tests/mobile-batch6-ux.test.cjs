const assert = require('node:assert/strict');
const test = require('node:test');
const { React, renderer, host, createNativeRenderer } = require('./helpers/renderNative.cjs');
const { act } = renderer;
global.IS_REACT_ACT_ENVIRONMENT = true;

const noop = () => {};

test('M-B6-1: CloudDriveScreen 支持云盘歌曲实时筛选、当前曲高亮及过滤后队列正确播放', async () => {
  const playQueueCalls = [];
  const songs = [
    { id: 'c1', source: 'wy', name: '晴天（Live）', singer: '周杰伦', albumName: '叶惠美', wyCloud: true },
    { id: 'c2', source: 'wy', name: '夜曲（Demo）', singer: '周杰伦', albumName: '十一月的萧邦', wyCloud: true },
  ];

  const base = createNativeRenderer();
  let lastSongListProps = null;
  const SongList = (props) => {
    lastSongListProps = props;
    return React.createElement('SongList', props, props.ListHeaderComponent, props.ListFooterComponent);
  };

  const h = createNativeRenderer({
    'react-native': {
      ...base.native,
      RefreshControl: host('RefreshControl'),
      TextInput: host('TextInput'),
    },
    '@lx/core': { cloudQualityLabel: () => 'FLAC' },
    '@/components/ActionButton': { ActionButton: host('ActionButton') },
    '@/components/CachedImage': { CachedImage: host('CachedImage') },
    '@/components/CloudUploadPanel': { CloudUploadPanel: host('CloudUploadPanel') },
    '@/components/PlaybackErrorState': { PlaybackErrorState: host('PlaybackErrorState') },
    '@/components/ScreenScaffold': { ScreenScaffold: host('ScreenScaffold') },
    '@/components/ScreenState': {
      EmptyState: host('EmptyState'),
      ErrorState: host('ErrorState'),
      LoadingState: host('LoadingState'),
    },
    '@/components/SectionHeader': { SectionHeader: host('SectionHeader') },
    '@/components/SongList': { SongList },
    '@/components/ui/Toast': { showToast: noop },
    '@/services/cloudUploadService': { deleteCloudSong: async () => {}, pickCloudAudioFiles: async () => [] },
    '@/services/playerService': {
      playQueue: async (list, idx) => { playQueueCalls.push({ list, idx }); },
      playShuffledQueue: async () => {},
    },
    '@/services/playbackUiAction': { runPlaybackUiAction: async (fn) => ({ ok: true, value: await fn() }) },
    '@/stores/accountStore': {
      useAccountStore: Object.assign(
        (sel) => sel({ isLoggedIn: true, user: { userId: 'u1' }, checkStatus: async () => {} }),
        { getState: () => ({ isLoggedIn: true, user: { userId: 'u1' } }) },
      ),
    },
    '@/stores/cloudDriveStore': {
      useCloudDriveStore: (sel) =>
        sel({
          songs,
          count: 2,
          usedBytes: 1024 * 1024 * 120,
          maxBytes: 1024 * 1024 * 1024 * 100,
          hasMore: false,
          loading: false,
          loadingMore: false,
          error: null,
          loaded: true,
          initialize: async () => {},
          loadMore: async () => {},
          refresh: async () => {},
        }),
    },
    '@/stores/cloudUploadStore': { useCloudUploadStore: (sel) => sel({ running: false }) },
    '@/stores/playerStore': {
      usePlayerStore: (sel) => sel({ currentSong: songs[1] }),
    },
    '@/utils/modalSequence': { afterModalDismiss: (fn) => fn() },
  });

  const { CloudDriveScreen } = h.load('src/screens/CloudDriveScreen.tsx');
  let tree;
  try {
    await act(async () => {
      tree = renderer.create(React.createElement(CloudDriveScreen, { onNavigateToPlayer: noop }));
    });

    assert.equal(lastSongListProps.songs.length, 2);
    assert.equal(lastSongListProps.highlightedIndex, 1);

    // 输入筛选词「夜曲」
    const input = tree.root.findByProps({ accessibilityLabel: '筛选云盘歌曲' });
    await act(async () => { input.props.onChangeText('夜曲'); });

    assert.equal(lastSongListProps.songs.length, 1);
    assert.equal(lastSongListProps.songs[0].id, 'c2');
    assert.equal(lastSongListProps.highlightedIndex, 0);

    const header = tree.root.findByType('SectionHeader');
    assert.equal(header.props.description, '匹配 1 / 2 首');

    // 播放筛选后的第 0 首，应传入过滤后的队列与索引
    await act(async () => { await lastSongListProps.onPlay(songs[1], 0); });
    assert.equal(playQueueCalls.length, 1);
    assert.equal(playQueueCalls[0].list.length, 1);
    assert.equal(playQueueCalls[0].list[0].id, 'c2');
    assert.equal(playQueueCalls[0].idx, 0);

    // 点击清空筛选，恢复全部 2 首
    const clearBtn = tree.root.findByProps({ accessibilityLabel: '清空云盘筛选' });
    await act(async () => { clearBtn.props.onPress(); });
    assert.equal(lastSongListProps.songs.length, 2);
  } finally {
    if (tree) await act(async () => tree.unmount());
  }
});
