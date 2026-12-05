// 沉浸页播放按钮：快照恢复与兜底 playFromQueue 双双失败时必须显式提示，不外抛 rejection。
const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { createLoader, mobileRoot, mobileRequire } = require("./helpers/loadTs.cjs");

const React = mobileRequire("react");
const { act, create } = mobileRequire("react-test-renderer");
global.IS_REACT_ACT_ENVIRONMENT = true;

function setup({ resumePlaybackError, playFromQueueError }) {
  const events = [];
  const alerts = [];
  const { buildThemePalette } = createLoader({})("src/services/themePaletteModel.ts");
  const load = createLoader({
    react: React,
    "react-native": {
      View: "View", Text: "Text", ScrollView: "ScrollView", Alert: { alert: (...args) => alerts.push(args) },
      StyleSheet: { create: value => value, hairlineWidth: 1, absoluteFill: {} },
      AppState: { addEventListener: () => ({ remove() {} }) },
      useWindowDimensions: () => ({ width: 390, height: 844 }),
    },
    "react-native-safe-area-context": { useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) },
    "react-native-gesture-handler": { Gesture: { Pan: () => gesture }, GestureDetector: "GestureDetector", GestureHandlerRootView: "GestureHandlerRootView" },
    "react-native-reanimated": {
      __esModule: true, default: { View: "Animated.View" }, FadeIn: { duration() { return this; }, delay() { return this; } },
      useSharedValue: value => React.useRef({ value }).current,
      useAnimatedStyle: build => build(), cancelAnimation() {}, withTiming: value => value,
      Easing: { out: value => value, in: value => value },
    },
    "react-native-pager-view": { __esModule: true, default: "PagerView" },
    "@/components/Touchable": { Touchable: props => React.createElement("Touchable", props) },
    "@/components/ui/Toast": { showToast: (...args) => events.push(["toast", ...args]) },
    "@/services/playerService": {
      resumePlayback: async () => { if (resumePlaybackError) throw resumePlaybackError; },
      playFromQueue: async () => { if (playFromQueueError) throw playFromQueueError; },
      playNext: async () => {}, playPrevious: async () => {}, loadLyricsForRestoredSong: async () => [],
    },
    "@/services/logger": { logger: { warn() {}, error() {}, info() {} } },
    "@/services/currentSongActions": { buildImmersiveCurrentSongActions: () => [] },
    "@/services/mobilePlayModeModel": { buildImmersivePlayModeControl: () => ({}) },
    "@/services/playerRateModel": { buildImmersivePlaybackRateModel: () => ({}) },
    "@/services/playerQueueModel": { buildImmersiveQueuePanelModel: () => ({}) },
    "@/services/playerVolumeModel": { buildImmersiveVolumeModel: () => ({}), buildImmersiveVolumeControlModel: () => ({}) },
    "@/services/songSleepTimerModel": { buildMobileSleepTimerControl: () => ({}), parseSleepTimerInput: () => null },
    "@/services/playerRateModel2": {},
    "@/services/shareMusicService": { shareMusic: async () => {} },
    "@/services/downloadService": { saveCoverToDownloads: async () => null },
    "@/services/lyricSettingsModel": {
      buildImmersiveTranslationControl: () => ({}),
      buildImmersiveChineseConversionControl: () => ({}),
    },
    "@/services/localMediaPlaybackModel": { selectPlaybackArtwork: () => null, selectLocalMediaMessage: () => null },
    "@/services/lyricOverlayService": { isLyricOverlaySupported: () => false },
    "@/services/hapticService": { hapticLight() {} },
    "@/services/musicApi": {},
    "@/navigation/navigationRef": {},
    "@/stores/lyricSettingsStore": { useLyricSettingsStore: selector => selector({ manualOffsetMs: 0, showTranslation: false, chineseConversion: "off", setShowTranslation() {}, setChineseConversion() {} }) },
    "@/stores/playerStore": {
      usePlayerStore: Object.assign(selector => selector(playerState), {
        getState: () => playerState,
        setState(patch) { Object.assign(playerState, patch); },
        subscribe() { return () => {}; },
      }),
    },
    "@/stores/lyricOverlayStore": { useLyricOverlayStore: selector => selector({ visible: false, syncVisibleFromNative: async () => {} }) },
    "@/stores/favoritesStore": { useFavoritesStore: selector => selector({ isFavorite: () => false, toggleFavorite() {} }) },
    "@/stores/downloadStore": { useDownloadStore: selector => selector({ downloadSong: async () => ({ status: "success" }) }) },
    "@/stores/themeStore": {
      useThemeStore: selector => selector({ mode: "dark", systemTheme: "dark", accentColor: "#229955" }),
      getResolvedTheme: mode => mode, getThemePalette: () => new Proxy({}, { get: () => "#123456" }),
    },
  });
  const gesture = {};
  for (const method of ["enabled", "maxPointers", "activeOffsetY", "failOffsetX", "onUpdate", "onEnd", "onFinalize"]) {
    gesture[method] = () => gesture;
  }
  const playerState = {
    currentSong: { id: "a", source: "wy", name: "Song", singer: "Artist" },
    isPlaying: false, loading: false, lyrics: [], playbackRate: 1, playMode: "list",
    volume: 1, isMuted: false, queue: [{ id: "a", source: "wy", name: "Song", singer: "Artist" }],
    currentIndex: 0, position: 10, sleepTimerMinutes: null, sleepTimerActive: false,
    sleepTimerSongCount: 0, sleepTimerSongActive: false,
    pause: async () => { events.push("pause"); },
    seekTo: async () => {}, togglePlayMode: async () => {}, setVolume: async () => {},
    toggleMute: async () => {}, setPlaybackRate: async () => {},
    removeFromQueue() {}, insertQueueAt() {}, clearQueue: async () => {},
    startSleepTimer() {}, startSongSleepTimer() {}, cancelSleepTimer() {},
  };
  const { useImmersiveController } = load(path.join(mobileRoot, "src/screens/immersive/useImmersiveController.ts"));
  let controller;
  const Host = () => {
    controller = useImmersiveController({ visible: true, onClose() {} });
    return null;
  };
  act(() => { create(React.createElement(Host)); });
  return { controller, alerts, events, playerState };
}

test("resumePlayback 与兜底 playFromQueue 双双失败：Alert 提示且不向外抛", async () => {
  const failure = new Error("兜底也失败了");
  const { controller, alerts } = setup({ resumePlaybackError: new Error("恢复失败"), playFromQueueError: failure });
  await controller.handleTogglePlay();
  assert.equal(alerts.length, 1, "双重失败必须显式提示");
  assert.match(String(alerts[0][1]), /兜底也失败了/);
});

test("只有兜底路径成功时不提示（正常恢复路径）", async () => {
  const { controller, alerts, playerState } = setup({ resumePlaybackError: new Error("恢复失败") });
  playerState.isPlaying = true;
  await controller.handleTogglePlay();
  assert.equal(alerts.length, 0);
});

test("ImmersiveTransport 的 onTogglePlay 调用点对 rejection 兜底", async () => {
  const events = [];
  const animatedValue = { value: 0 };
  const { buildThemePalette } = createLoader({})("src/services/themePaletteModel.ts");
  const load = createLoader({
    react: React,
    "react-native": {
      View: "View", Text: "Text", ActivityIndicator: "ActivityIndicator", Pressable: "Pressable",
      StyleSheet: { create: value => value, hairlineWidth: 1, absoluteFill: {} },
      useWindowDimensions: () => ({ width: 390, height: 844 }),
      Animated: {
        Value: class { constructor() { return animatedValue; } },
        View: "Animated.View",
        timing: () => ({ start: (callback) => callback?.(), stop() {} }),
      },
    },
    "lucide-react-native": new Proxy({}, { get: (_, name) => name }),
    "@/components/Touchable": { Touchable: props => React.createElement("Touchable", props) },
    "@/components/ProgressBar": { ProgressBar: "ProgressBar" },
    "@/components/IconButton": { IconButton: props => React.createElement("IconButton", props) },
    "@/components/ui/IconButton": { IconButton: props => React.createElement("IconButton", props) },
    "@/theme/tokens": {
      control: { iconButton: { compact: { size: 36, icon: 18 }, standard: { size: 44, icon: 20 }, large: { size: 56, icon: 26 } } },
      controlHitSlop: {}, interaction: { disabledOpacity: 0.4, pressedOpacity: 0.8 },
      radius: { sm: 4, md: 8, lg: 16 }, touch: { minTarget: 44 },
      typography: { body: 15, caption: 12, meta: 11, title: 17 },
      spacing: { xs: 4, s: 8, m: 12, l: 16, xl: 24 },
    },
    "@/screens/immersive/Marquee": { Marquee: "Marquee" },
    "@/stores/themeStore": {
      useThemeStore: selector => selector({ mode: "dark", systemTheme: "dark", accentColor: "#229955" }),
      getResolvedTheme: mode => mode, getThemePalette: buildThemePalette,
    },
    "@/stores/playerStore": { usePlayerStore: selector => selector({ position: 0, duration: 100, buffered: 0 }) },
    "@/services/playerService": { formatTime: value => `${value}` },
    "@/services/hapticService": { hapticLight() {} },
  });
  const { ImmersiveTransport } = load(path.join(mobileRoot, "src/screens/immersive/ImmersiveTransport.tsx"));
  let tree;
  await act(async () => {
    tree = create(React.createElement(ImmersiveTransport, {
      palette: buildThemePalette("dark"), insetsBottom: 0, compact: false, position: 0, duration: 100,
      onSeek: async () => {}, playMode: "list", playModeControl: {},
      onTogglePlayMode() {}, onPrevious() {}, onNext() {},
      onTogglePlay: async () => { events.push("play"); throw new Error("boom"); },
      isPlaying: false, loading: false, onOpenQueue() {}, queueLabel: "队列",
      isLiked: false, onToggleLike() {}, canShowComments: false, onOpenComments() {},
    }));
  });
  const playButton = tree.root.findAll(node => node.props.accessibilityLabel === "播放")[0];
  // 不应产生 unhandled rejection：onPress 内部已兜住
  await act(async () => playButton.props.onPress());
  assert.deepEqual(events, ["play"]);
  await act(async () => tree.unmount());
});
