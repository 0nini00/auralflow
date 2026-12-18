const assert = require('node:assert/strict');
const test = require('node:test');
const { React, renderer, host, createNativeRenderer } = require('./helpers/renderNative.cjs');
const { act } = renderer;
global.IS_REACT_ACT_ENVIRONMENT = true;

const noop = () => {};

test('M-B7-1: PersonalFmScreen 未起播时喜欢与加歌单操作 activeSong，并提供相似歌曲快捷入口', async () => {
  const toggled = [];
  const similarCalls = [];
  const previewSong = { id: 'fm-1', source: 'wy', name: '电台首推', singer: '歌手A', albumName: '专辑A' };
  const otherCurrentSong = { id: 'other-9', source: 'tx', name: '站外正在播的歌', singer: '歌手B' };
  const base = createNativeRenderer();

  const checkStatus = async () => {};
  const toggleFavorite = async (song) => { toggled.push(song); };
  const pause = async () => {};
  const accountState = { isLoggedIn: true, user: { userId: '1', nickname: '乐迷' }, checkStatus };
  const playerState = {
    currentSong: otherCurrentSong,
    playbackContext: { type: 'queue' },
    queue: [otherCurrentSong],
    currentIndex: 0,
    isPlaying: true,
    loading: false,
    pause,
  };
  const favoritesState = {
    isFavorite: (song) => song?.id === previewSong.id,
    toggleFavorite,
  };

  const h = createNativeRenderer({
    'react-native': { ...base.native },
    '@/components/CachedImage': { CachedImage: host('CachedImage') },
    '@/components/AddToLocalPlaylistModal': { AddToLocalPlaylistModal: host('AddToLocalPlaylistModal') },
    '@/components/ScreenScaffold': {
      ScreenScaffold: host('ScreenScaffold'),
      ScreenScrollView: host('ScreenScrollView'),
    },
    '@/components/SectionHeader': { SectionHeader: host('SectionHeader') },
    '@/components/SongList': { SongList: host('SongList') },
    '@/components/Touchable': { Touchable: host('Touchable') },
    '@/components/ScreenState': {
      EmptyState: host('EmptyState'),
      ErrorState: host('ErrorState'),
      LoadingState: host('LoadingState'),
    },
    '@/navigation/navigationRef': {
      openSimilarSongsScreen: (params) => similarCalls.push(params),
    },
    '@/stores/accountStore': {
      useAccountStore: (sel) => sel(accountState),
    },
    '@/stores/playerStore': {
      usePlayerStore: (sel) => sel(playerState),
    },
    '@/stores/favoritesStore': {
      useFavoritesStore: (sel) => sel(favoritesState),
    },
    '@/services/personalFmMetaModel': { buildPersonalFmMeta: () => ({ title: '私人 FM', subtitle: '电台' }) },
    '@/services/appNavigation': { shouldShowNestedBackButton: () => false },
    '@/services/playerService': {
      dislikeCurrentPersonalFmSong: async () => {},
      playNext: async () => {},
      resumePlayback: async () => {},
      startPersonalFm: async () => {},
      startPersonalFmWithSongs: async () => {},
    },
    '@/services/wyPlaylistService': {
      getPersonalFmSongs: async () => ({ songs: [previewSong, { id: 'fm-2', source: 'wy', name: '第二首', singer: '歌手C' }] }),
    },
    '@/services/themePaletteModel': { withAlpha: () => '#eeeeee' },
    '@/services/hapticService': { hapticLight: noop },
  });

  const { PersonalFmScreen } = h.load('src/screens/PersonalFmScreen.tsx');
  let tree;
  try {
    await act(async () => {
      tree = renderer.create(React.createElement(PersonalFmScreen, { onNavigateToPlayer: noop }));
    });

    // isFavorite 必须按 previewSong 判定（而不是 otherCurrentSong），因此标签是「取消喜欢」
    const likeBtn = tree.root.findByProps({ accessibilityLabel: '取消喜欢' });
    await act(async () => { likeBtn.props.onPress(); });
    assert.equal(toggled.length, 1);
    assert.equal(toggled[0].id, previewSong.id);

    // AddToLocalPlaylistModal 传给的必须是 activeSong（previewSong）
    const addModal = tree.root.findByType('AddToLocalPlaylistModal');
    assert.equal(addModal.props.song.id, previewSong.id);

    // 网易云 FM 曲目显示「相似」入口并跳转相似歌曲页
    const similarBtn = tree.root.findByProps({ accessibilityLabel: '发现相似歌曲' });
    await act(async () => { similarBtn.props.onPress(); });
    assert.deepEqual(similarCalls, [{ songId: 'fm-1', songName: '电台首推' }]);
  } finally {
    if (tree) await act(async () => tree.unmount());
  }
});

test('M-B7-2: DailyRecommendScreen 支持下拉刷新、失败保留旧列表、当前曲高亮及实时筛选', async () => {
  const songs = [
    { id: 'd1', source: 'wy', name: '七里香', singer: '周杰伦', albumName: '七里香' },
    { id: 'd2', source: 'wy', name: '晴天', singer: '周杰伦', albumName: '叶惠美' },
  ];
  let shouldFailRefresh = false;
  let lastSongListProps = null;
  const playQueueCalls = [];
  const base = createNativeRenderer();

  const SongList = (props) => {
    lastSongListProps = props;
    return React.createElement('SongList', props);
  };

  const checkStatus = async () => {};
  const accountState = { isLoggedIn: true, checkStatus };
  const playerState = { currentSong: songs[1] };

  const h = createNativeRenderer({
    'react-native': {
      ...base.native,
      RefreshControl: host('RefreshControl'),
      TextInput: host('TextInput'),
    },
    '@/components/CachedImage': { CachedImage: host('CachedImage') },
    '@/components/ScreenScaffold': {
      ScreenScaffold: host('ScreenScaffold'),
      ScreenScrollView: host('ScreenScrollView'),
    },
    '@/components/SectionHeader': { SectionHeader: host('SectionHeader') },
    '@/components/ScreenState': {
      EmptyState: host('EmptyState'),
      ErrorState: host('ErrorState'),
      LoadingState: host('LoadingState'),
    },
    '@/components/PlaybackErrorState': { PlaybackErrorState: host('PlaybackErrorState') },
    '@/components/SongList': { SongList },
    '@/components/ActionButton': { ActionButton: host('ActionButton') },
    '@/stores/accountStore': {
      useAccountStore: Object.assign(
        (sel) => sel(accountState),
        { getState: () => accountState },
      ),
    },
    '@/stores/playerStore': {
      usePlayerStore: (sel) => sel(playerState),
    },
    '@/services/wyPlaylistService': {
      getDailyRecommendSongs: async () => {
        if (shouldFailRefresh) throw new Error('网络繁忙');
        return { songs, hasMore: false };
      },
    },
    '@/services/playerService': {
      playQueue: async (list, idx) => { playQueueCalls.push({ list, idx }); },
      playShuffledQueue: async () => {},
    },
    '@/services/playbackUiAction': { runPlaybackUiAction: async (fn) => ({ ok: true, value: await fn() }) },
    '@/services/dailyRecommendMetaModel': { buildDailyRecommendMeta: () => ({ title: '每日推荐', subtitle: '今日推荐' }) },
  });

  const { DailyRecommendScreen } = h.load('src/screens/DailyRecommendScreen.tsx');
  let tree;
  try {
    await act(async () => {
      tree = renderer.create(React.createElement(DailyRecommendScreen, { onNavigateToPlayer: noop }));
    });

    assert.equal(lastSongListProps.songs.length, 2);
    assert.equal(lastSongListProps.highlightedIndex, 1);

    // 挂有 RefreshControl，刷新失败后仍保留既有 2 首歌曲不清空界面
    const scrollView = tree.root.findByType('ScreenScrollView');
    assert.ok(scrollView.props.refreshControl, 'ScreenScrollView 应挂载 RefreshControl');
    shouldFailRefresh = true;
    await act(async () => { await scrollView.props.refreshControl.props.onRefresh(); });
    assert.equal(lastSongListProps.songs.length, 2);
    assert.equal(tree.root.findByType('ErrorState').props.message, '网络繁忙');

    // 筛选「晴天」后只保留 1 首，高亮索引更新为 0，播放传入过滤队列
    const input = tree.root.findByProps({ accessibilityLabel: '筛选每日推荐歌曲' });
    await act(async () => { input.props.onChangeText('晴天'); });
    assert.equal(lastSongListProps.songs.length, 1);
    assert.equal(lastSongListProps.songs[0].id, 'd2');
    assert.equal(lastSongListProps.highlightedIndex, 0);

    await act(async () => { await lastSongListProps.onPlay(songs[1], 0); });
    assert.equal(playQueueCalls.length, 1);
    assert.equal(playQueueCalls[0].list.length, 1);
    assert.equal(playQueueCalls[0].list[0].id, 'd2');
  } finally {
    if (tree) await act(async () => tree.unmount());
  }
});
