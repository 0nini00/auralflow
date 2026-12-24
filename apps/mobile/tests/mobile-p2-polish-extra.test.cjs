const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { createLoader, mobileRequire, mobileRoot } = require('./helpers/loadTs.cjs');
const { React, renderer, host, createNativeRenderer } = require('./helpers/renderNative.cjs');
const { act } = renderer;
global.IS_REACT_ACT_ENVIRONMENT = true;

const noop = () => {};

test('M-P2-4: DownloadList 为非空分组展示分组标题，且不破坏已完成行稳定性并统一字号 token', async () => {
  let completedRenders = 0;
  const base = createNativeRenderer();
  const SectionList = ({ sections, renderItem, renderSectionHeader }) =>
    React.createElement(
      'SectionList',
      { sections },
      sections.map((section) =>
        React.createElement(
          React.Fragment,
          { key: section.kind },
          renderSectionHeader ? renderSectionHeader({ section }) : null,
          section.data.map((item, index) =>
            React.createElement(React.Fragment, { key: `${section.kind}:${index}` }, renderItem({ item, index, section })),
          ),
        ),
      ),
    );

  const h = createNativeRenderer({
    'react-native': { ...base.native, SectionList },
    '@/stores/downloadStore': {
      useDownloadStore: (selector) =>
        selector({
          removeDownloadRecord: noop,
          removeDownload: noop,
          cancelDownload: noop,
          pauseDownload: noop,
          resumeDownload: noop,
          downloadSong: noop,
          removeFailedDownload: noop,
          retryFailedDownloads: async () => {},
        }),
    },
    '@/stores/playerStore': { usePlayerStore: { getState: () => ({ play: noop }) } },
    '@/components/IconButton': { IconButton: host('IconButton') },
    '@/components/ActionButton': { ActionButton: host('ActionButton') },
    '@/components/PlaybackErrorState': { PlaybackErrorState: host('PlaybackErrorState') },
    '@/components/CachedImage': { CachedImage: host('Image') },
    '@/components/Touchable': { Touchable: host('Touchable') },
    '@/components/ui/Toast': { showToast: noop },
    '@/services/downloadListMetadataModel': {
      buildCompletedDownloadMetadata: () => {
        completedRenders++;
        return { titleMeta: '歌手', detailLabel: 'FLAC' };
      },
      buildDownloadingMetadata: () => ({ titleMeta: '歌手' }),
      buildFailedDownloadMetadata: () => ({ titleMeta: '歌手', detailLabel: '失败' }),
      formatDownloadSpeed: () => '1.2 MB/s',
    },
    '@/services/playbackUiAction': { runPlaybackUiAction: async (fn) => ({ ok: true, value: await fn() }) },
  });

  const { DownloadList } = h.load('src/components/DownloadList.tsx');
  const downloads = [
    { song: { id: '1', source: 'wy', name: '已完成1' }, quality: '320k', localPath: '/1.mp3' },
    { song: { id: '2', source: 'wy', name: '已完成2' }, quality: '320k', localPath: '/2.mp3' },
  ];
  const active = { song: { id: 'a', source: 'wy', name: '下载中1' }, quality: '320k', progress: 0.2 };

  let tree;
  try {
    await act(async () => {
      tree = renderer.create(
        React.createElement(DownloadList, { downloads, downloading: [active], failedDownloads: [], onNavigateToPlayer: noop }),
      );
    });
    const headers = tree.root
      .findAll((node) => node.type === 'Text' && node.props.accessibilityRole === 'header')
      .map((node) => node.props.children);
    assert.deepEqual(headers, ['下载中（1）', '已完成（2）']);

    const initialCompleted = completedRenders;
    await act(async () => {
      tree.update(
        React.createElement(DownloadList, {
          downloads,
          downloading: [{ ...active, progress: 0.8 }],
          failedDownloads: [],
          onNavigateToPlayer: noop,
        }),
      );
    });
    assert.equal(completedRenders, initialCompleted);
  } finally {
    if (tree) await act(async () => tree.unmount());
  }

  const src = fs.readFileSync(path.join(mobileRoot, 'src/components/DownloadList.tsx'), 'utf8');
  assert.doesNotMatch(src, /fontSize:\s*11\b/, 'DownloadList 不应再硬编码 11px 字号');
  assert.match(src, /downloadSongName:\s*\{[\s\S]*?fontSize:\s*typography\.body/);
});

test('M-P2-5: MvPlayerScreen 初始清晰度从 lastPreferredResolution 读取，避免切 MV 时档位闪烁', async () => {
  let pendingFetch;
  const fetchDeferred = () => {
    let resolve;
    const promise = new Promise((r) => { resolve = r; });
    return { promise, resolve };
  };
  let callCount = 0;

  const base = createNativeRenderer();
  const load = createLoader({
    react: React,
    'react-native': {
      ...base.native,
      StatusBar: host('StatusBar'),
      BackHandler: { addEventListener: () => ({ remove() {} }) },
      useWindowDimensions: () => ({ width: 390, height: 844 }),
    },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) },
    'react-native-video': { __esModule: true, default: host('Video') },
    'react-native-keep-awake': { __esModule: true, default: host('KeepAwake') },
    'lucide-react-native': new Proxy({}, { get: (_, prop) => host(String(prop)) }),
    '@/components/IconButton': { IconButton: host('IconButton') },
    '@/components/ChoiceChip': { ChoiceChip: host('ChoiceChip') },
    '@/services/logger': { logger: { error() {}, warn() {}, info() {} } },
    '@/services/playerService': { formatTime: String },
    '@/services/orientationService': { restoreOrientationPreference: async () => {}, setLandscapePreferred: async () => {} },
    '@/services/wyMvService': {
      fetchWyMvPlaybackSource: async (_mvId, preferred) => {
        callCount += 1;
        if (callCount === 3 && pendingFetch) {
          await pendingFetch.promise;
        }
        return { url: `https://example.com/${preferred}.mp4`, resolution: preferred };
      },
    },
    '@/services/mediaAudioSession': {
      createMediaAudioSession: () => ({ start: async () => true, close: async () => {} }),
    },
  });

  const { MvPlayerScreen } = load('src/screens/MvPlayerScreen.tsx');
  let tree;
  try {
    await act(async () => {
      tree = renderer.create(
        React.createElement(MvPlayerScreen, { mvId: '1', title: 'MV1', artist: 'A', onBack: noop }),
      );
    });
    // 手动切到 720p，更新会话级 lastPreferredResolution
    const chip720 = tree.root.findAllByType('ChoiceChip').find((n) => n.props.label === '720p');
    assert.ok(chip720);
    await act(async () => { chip720.props.onPress(); });
    await act(async () => tree.unmount());

    // 第二次挂载新 MV 且请求尚未返回：初始选中的清晰度芯片应直接为 720p
    pendingFetch = fetchDeferred();
    await act(async () => {
      tree = renderer.create(
        React.createElement(MvPlayerScreen, { mvId: '2', title: 'MV2', artist: 'B', onBack: noop }),
      );
    });
    const selectedChip = tree.root.findAllByType('ChoiceChip').find((n) => n.props.selected);
    assert.equal(selectedChip?.props.label, '720p');
    pendingFetch.resolve();
    await act(async () => { await Promise.resolve(); });
  } finally {
    if (tree) await act(async () => tree.unmount());
  }
});

test('M-P2-6: HomeScreen 在 AppState 回到 active 时刷新日期与时段问候语', async () => {
  const listeners = new Set();
  const base = createNativeRenderer();
  const RealDate = Date;
  let currentMs = new RealDate(2026, 4, 10, 9, 0, 0).getTime(); // 早上 09:00

  class MockDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(currentMs);
      else super(...args);
    }
    static now() { return currentMs; }
  }
  global.Date = MockDate;

  let tree;
  try {
    const h = createNativeRenderer({
      'react-native': {
        ...base.native,
        RefreshControl: host('RefreshControl'),
        AppState: {
          addEventListener: (_type, cb) => {
            listeners.add(cb);
            return { remove: () => listeners.delete(cb) };
          },
        },
      },
      '@/components/HomeFeedSections': {
        AlbumRail: host('AlbumRail'),
        HomeQuickActions: host('HomeQuickActions'),
        HomeSectionError: host('HomeSectionError'),
        PlaylistRail: host('PlaylistRail'),
      },
      '@/components/ActionButton': { ActionButton: host('ActionButton') },
      '@/components/CachedImage': { CachedImage: host('CachedImage') },
      '@/components/LargeHeader': { LargeHeader: host('LargeHeader') },
      '@/components/PlaybackErrorState': { PlaybackErrorState: host('PlaybackErrorState') },
      '@/components/ScreenScaffold': {
        ScreenScaffold: host('ScreenScaffold'),
        ScreenScrollView: host('ScreenScrollView'),
      },
      '@/components/SectionHeader': { SectionHeader: host('SectionHeader') },
      '@/components/SongList': { SongList: host('SongList') },
      '@/components/Touchable': { Touchable: host('Touchable') },
      '@/navigation/navigationRef': {
        openDailyRecommendScreen: noop,
        openDownloadsScreen: noop,
        openLeaderboardScreen: noop,
        openLibrarySection: noop,
        openPlaylistDetailScreen: noop,
        openPlaylistSquareScreen: noop,
        openMyMusicTab: noop,
        openPlayerScreen: noop,
      },
      '@/services/homeFeedModels': { getHomeFeedScope: () => 'guest' },
      '@/services/wyLeaderboardService': { fetchWyLeaderboardBoards: async () => [] },
      '@/services/wyPlaylistService': { getPlaylistDetail: async () => [] },
      '@/services/playerService': { playFromQueue: noop, playQueue: noop, resumePlayback: noop },
      '@/services/playbackUiAction': { runPlaybackUiAction: async () => ({ ok: true }) },
      '@/services/localMediaPlaybackModel': { selectPlaybackArtwork: () => '' },
      '@/stores/accountStore': {
        useAccountStore: (sel) => sel({ isLoggedIn: false, user: null }),
      },
      '@/stores/homeFeedStore': {
        useHomeFeedStore: (sel) =>
          sel({
            sections: [],
            loaded: true,
            refreshing: false,
            sectionLoading: {},
            load: async () => {},
            refreshAll: async () => {},
            refreshSection: async () => {},
          }),
      },
      '@/stores/playerStore': {
        usePlayerStore: (sel) =>
          sel({
            currentSong: null,
            queue: [],
            currentIndex: -1,
            isPlaying: false,
            position: 0,
            duration: 0,
          }),
      },
    });

    const { HomeScreen } = h.load('src/screens/HomeScreen.tsx');
    await act(async () => {
      tree = renderer.create(
        React.createElement(HomeScreen, { onNavigateToSearch: noop, onNavigateToFm: noop, active: true }),
      );
    });

    const headerBefore = tree.root.findByType('LargeHeader');
    assert.equal(headerBefore.props.title, '早上好');
    assert.equal(headerBefore.props.eyebrow, '周日 · 5 月 10 日');

    // 模拟跨天到次日晚上 21:00 并切回前台
    currentMs = new RealDate(2026, 4, 11, 21, 0, 0).getTime();
    await act(async () => {
      for (const cb of listeners) cb('active');
    });

    const headerAfter = tree.root.findByType('LargeHeader');
    assert.equal(headerAfter.props.title, '晚上好');
    assert.equal(headerAfter.props.eyebrow, '周一 · 5 月 11 日');
  } finally {
    if (tree) await act(async () => tree.unmount());
    global.Date = RealDate;
  }
});
