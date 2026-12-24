import React from "react";
import { useIsFocused } from "@react-navigation/native";
import {
  AccessibilityInfo,
  AppState,
  BackHandler,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from "react-native";
import { Gesture, GestureDetector, GestureHandlerRootView } from "react-native-gesture-handler";
import Animated, {
  cancelAnimation,
  Easing,
  FadeInDown,
  FadeIn,
  interpolate,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import PagerView from "react-native-pager-view";
import KeepAwake from "react-native-keep-awake";
import { COVER_SIZE_LARGE, type MusicInfo } from "@lx/core";

import { LyricView } from "@/components/LyricView";
import { ImmersiveBackground } from "@/components/ImmersiveBackground";
import { SheetFrame } from "@/components/SheetFrame";
import { Touchable } from "@/components/Touchable";
import { CachedImage } from "@/components/CachedImage";
import { MiniLyric } from "@/components/MiniLyric";
import { DownloadQualityModal } from "@/components/DownloadQualityModal";
import { AddToLocalPlaylistModal } from "@/components/AddToLocalPlaylistModal";
import { ImmersiveTopBar } from "@/screens/immersive/ImmersiveTopBar";
import { ImmersiveTransport } from "@/screens/immersive/ImmersiveTransport";
import { ImmersiveMoreMenu } from "@/screens/immersive/ImmersiveMoreMenu";
import { ImmersiveCommentsSheet } from "@/screens/immersive/ImmersiveCommentsSheet";
import { ImmersiveModals } from "@/screens/immersive/ImmersiveModals";
import { ImmersivePlaySettingSheet } from "@/screens/immersive/ImmersivePlaySettingSheet";
import { ImmersiveCoverPage } from "@/screens/immersive/ImmersiveCoverPage";
import { styles } from "@/screens/immersive/immersiveStyles";
import { useImmersiveController } from "@/screens/immersive/useImmersiveController";
import {
  getImmersiveFlySource,
  type ImmersiveFlyRect,
} from "@/screens/immersive/immersiveFlySource";
import { resolveImmersiveCoverLayout, resolveImmersiveLayout } from "@/services/immersiveLayoutModel";
import { logger } from "@/services/logger";
import { getCachedWySongMvId, resolveWySongMvId } from "@/services/wyMvService";
import { useLyricSettingsStore } from "@/stores/lyricSettingsStore";
import { openMvPlayerScreen, openSimilarSongsScreen } from "@/navigation/navigationRef";
import { sheet } from "@/theme/sheetTokens";
import { radius, spacing, typography } from "@/theme/tokens";

export interface ImmersiveLyricsScreenProps {
  visible: boolean;
  onClose: () => void;
}

interface FlyOverlayProps {
  artwork: string;
  source: ImmersiveFlyRect;
  target: (ImmersiveFlyRect & { radius: number }) | null;
  progress: SharedValue<number>;
  opacity: SharedValue<number>;
}

/**
 * 封面飞入/飞回的浮层：
 * 迷你栏封面（source）与沉浸页封面框（target）之间插值位置/尺寸/圆角。
 * target 未测到前静止停在 source（入场等待期）；progress 0↔1 驱动双向飞行。
 *
 * 实现：布局静态锚定 target 满尺寸，飞行用 transform（translate+scale）插值。
 * 不再逐帧插值 left/top/width/height——那会每帧触发原生 relayout（含内部大图
 * 重排）加 elevation 阴影重算，中低端机 360ms 飞行内明显掉帧；transform 走
 * 合成层，bounds 不变、阴影只算一次。内层 CachedImage 按 target 尺寸解码，
 * 飞行起点是缩小显示（降采样），起点与终点都清晰。
 */
const FlyOverlay = React.memo(function FlyOverlay({
  artwork,
  source,
  target,
  progress,
  opacity,
}: FlyOverlayProps) {
  const fromCx = source.x + source.width / 2;
  const fromCy = source.y + source.height / 2;
  const toCx = target ? target.x + target.width / 2 : fromCx;
  const toCy = target ? target.y + target.height / 2 : fromCy;
  // 缩放比按宽度换算（双端封面均为正方形）；target 未测到或异常为 0 时退化为不缩放
  const targetScale = target && target.width > 0 ? target.width / source.width : 1;
  const animatedStyle = useAnimatedStyle(() => {
    return {
      position: "absolute" as const,
      left: target ? target.x : source.x,
      top: target ? target.y : source.y,
      width: target ? target.width : source.width,
      height: target ? target.height : source.height,
      borderRadius: interpolate(progress.value, [0, 1], [8, target ? target.radius : 8]),
      transform: [
        { translateX: interpolate(progress.value, [0, 1], [fromCx - toCx, 0]) },
        { translateY: interpolate(progress.value, [0, 1], [fromCy - toCy, 0]) },
        { scale: interpolate(progress.value, [0, 1], [1 / targetScale, 1]) },
      ],
      opacity: opacity.value,
      zIndex: 100,
      elevation: 24,
      overflow: "hidden" as const,
    };
  });

  return (
    <Animated.View style={animatedStyle} pointerEvents="none">
      <CachedImage
        uri={artwork}
        size={COVER_SIZE_LARGE}
        style={{ width: "100%", height: "100%" }}
        fallback={
          <View
            style={{
              width: "100%",
              height: "100%",
              backgroundColor: "#00000022",
            }}
          />
        }
      />
    </Animated.View>
  );
});

/**
 * 播放页：
 * - 状态/操作 → useImmersiveController
 * - UI → TopBar / PagerView(封面|歌词) / Transport / Modals
 * - 转场：Modal 不再整体滑动（animationType="none"），封面从迷你栏位置飞入；
 *   顶栏/控制区错落淡入；关闭时封面飞回 + 整页淡出后再 goBack
 * - 可用宽度充足时封面/控制与歌词并列；下拉仅绑定封面区域
 */
export function ImmersiveLyricsScreen({ visible, onClose }: ImmersiveLyricsScreenProps) {
  const focused = useIsFocused();
  const active = visible && focused;
  const showLyricProgress = useLyricSettingsStore((s) => s.showLyricProgress);
  const coverSpin = useLyricSettingsStore((s) => s.coverSpin);
  // 播放页恒定深色（方案 Q2）：不再跟随系统主题
  const isDark = true;
  const pagerViewRef = React.useRef<PagerView>(null);
  const { width: windowWidth, height: windowHeight, fontScale } = useWindowDimensions();
  const lyricFontSize = useLyricSettingsStore((s) => s.fontSize);
  const [viewport, setViewport] = React.useState({ width: windowWidth, height: windowHeight });
  const viewportMeasured = React.useRef(false);
  const [mediaViewport, setMediaViewport] = React.useState({ width: 0, height: 0 });
  const [moreMenuVisible, setMoreMenuVisible] = React.useState(false);
  const [playlistSong, setPlaylistSong] = React.useState<MusicInfo | null>(null);
  const [backgroundError, setBackgroundError] = React.useState("");

  React.useEffect(() => {
    if (!active) setPlaylistSong(null);
  }, [active]);

  const {
    insets,
    palette,
    chromePalette,
    currentSong,
    isPlaying,
    loading,
    playMode,
    lyrics,
    currentLyricIndex,
    artwork,
    localMediaMessage,
    currentPage,
    setCurrentPage,
    isLyricsPage,
    handleOpenArtist,
    canOpenArtist,
    playModeControl,
    rateModel,
    volumeModel,
    queue,
    queueModel,
    sleepTimerControl,
    sleepTimerMinutes,
    sleepTimerActive,
    sleepTimerSongCount,
    sleepTimerSongActive,
    customMinutes,
    customSongCount,
    setCustomMinutes,
    setCustomSongCount,
    rateModalVisible,
    setRateModalVisible,
    queueModalVisible,
    setQueueModalVisible,
    volumeModalVisible,
    setVolumeModalVisible,
    playSettingVisible,
    setPlaySettingVisible,
    sleepModalVisible,
    setSleepModalVisible,
    showTranslation,

    handleTogglePlay,
    handlePrevious,
    handleNext,
    handleTogglePlayMode,
    handleSeek,
    handleToggleMute,
    handleSetPlaybackRate,
    handleSetVolume,
    handlePlayQueueItem,
    handleRemoveQueueItem,
    handleClearQueue,
    handleStartSleepTimer,
    handleStartSongSleepTimer,
    handleCancelSleepTimer,
    handleStartCustomSleepTimer,
    handleStartCustomSongSleepTimer,
    floatingLyricActive,
    handleToggleFloatingLyric,
    coverMenuVisible,
    openCoverMenu,
    closeCoverMenu,
    coverSongDownloadVisible,
    openCoverSongDownload,
    closeCoverSongDownload,
    handleCoverSongDownload,
    handleCoverDownload,
    commentsVisible,
    setCommentsVisible,
    handleLike,
    isLiked,
  } = useImmersiveController({ visible: active, onClose });

  // 标题和控制区按原生固有高度排布；实测媒体视口仅用于封面及迷你歌词预算。
  const miniLyricHeight = showLyricProgress
    ? Math.ceil((Math.max(14, lyricFontSize * 0.7) * 1.4 + (showTranslation ? 18 : 0)) * fontScale + 24)
    : 0;
  const layout = resolveImmersiveLayout({
    ...viewport, insets, fontScale,
  });
  const isSplit = layout.mode === "split";
  const isLandscape = viewport.width > viewport.height;
  const media = resolveImmersiveCoverLayout({
    ...mediaViewport, miniLyricHeight: isSplit ? 0 : miniLyricHeight,
  });
  const overlayVisible = queueModalVisible || commentsVisible || playSettingVisible || sleepModalVisible
    || rateModalVisible || volumeModalVisible || coverMenuVisible
    || coverSongDownloadVisible || moreMenuVisible || playlistSong !== null;

  // ── 封面飞入/飞回转场 ──
  // 起点在挂载前一次性捕获（渲染期读取，首帧就能停在迷你栏封面位置）。
  const flySource = React.useRef<ImmersiveFlyRect | null>(getImmersiveFlySource()).current;
  const geometryKey = [windowWidth, windowHeight,
    insets.top, insets.bottom, insets.left, insets.right, fontScale].join(":");
  const [reduceMotion, setReduceMotion] = React.useState(false);
  React.useEffect(() => {
    if (typeof AccessibilityInfo?.isReduceMotionEnabled !== "function") return;
    let alive = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((enabled) => { if (alive) setReduceMotion(Boolean(enabled)); })
      .catch(() => {});
    const sub = AccessibilityInfo.addEventListener?.("reduceMotionChanged", (enabled) => {
      if (alive) setReduceMotion(Boolean(enabled));
    });
    return () => {
      alive = false;
      sub?.remove?.();
    };
  }, []);

  const flightGeometry = React.useRef(geometryKey).current;
  const [flightInvalidated, setFlightInvalidated] = React.useState(false);
  // 宽屏或系统减弱动态效果时采用静态呈现；旋转后迷你栏坐标已失效，本次打开不再飞回旧位置。
  const flightEnabled = !reduceMotion && !!(flySource && artwork) && !isSplit && !flightInvalidated
    && geometryKey === flightGeometry;
  const [targetRect, setTargetRect] = React.useState<(ImmersiveFlyRect & { radius: number }) | null>(null);
  const [flightDone, setFlightDone] = React.useState(!flightEnabled);
  const [overlayGone, setOverlayGone] = React.useState(false);
  const [closing, setClosing] = React.useState(false);
  const closingRef = React.useRef(false);
  const flightStartedRef = React.useRef(false);

  const onCloseRef = React.useRef(onClose);
  React.useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);
  const closeNow = React.useCallback(() => {
    onCloseRef.current();
  }, []);

  const flyProgress = useSharedValue(0);
  const flyOverlayOpacity = useSharedValue(1);
  // 有转场时整页先透明（封面浮层独自可见），无转场时直接静态呈现
  const rootOpacity = useSharedValue(flightEnabled ? 0 : 1);
  // 真实封面在飞行完成前隐藏（避免与浮层双重显示），完成时与浮层交叉淡换
  const realCoverOpacity = useSharedValue(flightEnabled ? 0 : 1);
  const contentTranslateY = useSharedValue(0);

  // 入场：拿到封面框终点坐标后启动飞行
  React.useEffect(() => {
    if (!flightEnabled || !targetRect || flightStartedRef.current) return;
    flightStartedRef.current = true;
    rootOpacity.value = withTiming(1, { duration: 200, easing: Easing.out(Easing.quad) });
    flyProgress.value = withTiming(1, { duration: 360, easing: Easing.out(Easing.cubic) }, (finished) => {
      if (!finished) return;
      runOnJS(setFlightDone)(true);
      realCoverOpacity.value = withTiming(1, { duration: 160 });
      flyOverlayOpacity.value = withTiming(0, { duration: 170 }, (done) => {
        if (done) runOnJS(setOverlayGone)(true);
      });
    });
  }, [flightEnabled, targetRect, rootOpacity, flyProgress, realCoverOpacity, flyOverlayOpacity]);

  React.useEffect(() => {
    if (geometryKey !== flightGeometry) setFlightInvalidated(true);
    if (flightEnabled) return;
    cancelAnimation(flyProgress);
    cancelAnimation(flyOverlayOpacity);
    cancelAnimation(realCoverOpacity);
    cancelAnimation(rootOpacity);
    cancelAnimation(contentTranslateY);
    if (closingRef.current) {
      closeNow();
      return;
    }
    rootOpacity.value = 1;
    realCoverOpacity.value = 1;
    contentTranslateY.value = 0;
    setFlightDone(true);
    setOverlayGone(true);
  }, [flightEnabled, geometryKey, flightGeometry, flyProgress, flyOverlayOpacity,
    realCoverOpacity, rootOpacity, contentTranslateY, closeNow]);

  // 入场兜底：封面框迟迟测量不到（列表页直接进播放页、封面被回收等）时转场不会启动，
  // 整页会一直停在 opacity 0，看起来就是白屏。700ms 后强制回到可见态，
  // 宁可少一段飞入动画，也不能留一张白页。
  React.useEffect(() => {
    if (!flightEnabled || flightDone || targetRect) return;
    const timer = setTimeout(() => {
      if (closingRef.current) return;
      cancelAnimation(flyProgress);
      cancelAnimation(flyOverlayOpacity);
      rootOpacity.value = 1;
      realCoverOpacity.value = 1;
      setFlightDone(true);
      setOverlayGone(true);
    }, 700);
    return () => clearTimeout(timer);
  }, [flightEnabled, flightDone, targetRect, rootOpacity, realCoverOpacity, flyProgress, flyOverlayOpacity]);

  // 打开任意覆盖层（队列/评论/设置等）前确保整页可见：转场未完成时 rootOpacity 可能
  // 仍是 0，覆盖层收起后就会露出一张白页。
  React.useEffect(() => {
    if (!overlayVisible || closingRef.current) return;
    if (rootOpacity.value !== 1) rootOpacity.value = 1;
    if (realCoverOpacity.value !== 1) realCoverOpacity.value = 1;
    if (!flightDone) setFlightDone(true);
    if (!overlayGone) setOverlayGone(true);
  }, [overlayVisible, rootOpacity, realCoverOpacity, flightDone, overlayGone]);

  // 关闭编排：封面飞回迷你栏 + 整页淡出，动画结束后才真正 goBack
  const requestClose = React.useCallback(() => {
    if (closingRef.current) return;
    closingRef.current = true;
    setClosing(true);
    contentTranslateY.value = withTiming(0, { duration: 100 });
    if (flightEnabled && targetRect) {
      rootOpacity.value = withTiming(0, { duration: 260, easing: Easing.in(Easing.quad) });
      realCoverOpacity.value = 0;
      setOverlayGone(false);
      flyOverlayOpacity.value = 1;
      flyProgress.value = 1;
      flyProgress.value = withTiming(0, { duration: 300, easing: Easing.in(Easing.cubic) }, (finished) => {
        if (finished) runOnJS(closeNow)();
      });
    } else {
      rootOpacity.value = withTiming(0, { duration: 200, easing: Easing.in(Easing.quad) }, (finished) => {
        if (finished) runOnJS(closeNow)();
      });
    }
  }, [flightEnabled, targetRect, closeNow, contentTranslateY, rootOpacity, realCoverOpacity, flyOverlayOpacity, flyProgress]);

  // 接管系统物理/手势返回键：先播飞回动画再真正返回
  React.useEffect(() => {
    if (!active) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (overlayVisible) return false;
      requestClose();
      return true;
    });
    return () => sub.remove();
  }, [active, requestClose, overlayVisible]);

  // 从后台恢复前台时的状态保护：长时间后台挂起后唤醒，确保不透明度与位移处于可见态，杜绝白屏/假死
  React.useEffect(() => {
    const sub = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active" && !closingRef.current) {
        if (rootOpacity.value !== 1) rootOpacity.value = 1;
        if (contentTranslateY.value !== 0) contentTranslateY.value = 0;
        if (realCoverOpacity.value !== 1) realCoverOpacity.value = 1;
        setFlightDone(true);
        setOverlayGone(true);
      }
    });
    return () => sub.remove();
  }, [rootOpacity, contentTranslateY, realCoverOpacity]);

  // 歌曲丢失兜底：若后台切歌异常导致 currentSong 被清空，自动退出沉浸页
  React.useEffect(() => {
    if (active && !currentSong && !closingRef.current) {
      onCloseRef.current();
    }
  }, [active, currentSong]);

  // 下拉返回只在封面区域启用；任何弹层打开时停用，避免与弹层滚动竞争。
  const pullDownGestureEnabled = active && (isSplit || !isLyricsPage) && !closing && flightDone && !overlayVisible;
  const markClosing = React.useCallback(() => {
    closingRef.current = true;
    setClosing(true);
  }, []);
  const panGesture = React.useMemo(
    () =>
      Gesture.Pan()
        .enabled(pullDownGestureEnabled)
        .maxPointers(1)
        .activeOffsetY(14)
        .failOffsetX(16)
        .onUpdate((event) => {
          // 只跟手下移；上移给少量阻尼，避免页面被拽出顶部
          contentTranslateY.value =
            event.translationY > 0 ? event.translationY : event.translationY * 0.12;
        })
        .onEnd((event) => {
          const dy = event.translationY;
          const shouldDismiss = dy > 120 || (event.velocityY > 900 && dy > 48);
          if (!shouldDismiss) {
            contentTranslateY.value = withSpring(0, { stiffness: 340, damping: 30 });
            return;
          }
          runOnJS(markClosing)();
          // 下拉路径不做封面飞回（整页已跟手位移），滑出屏幕后直接关闭
          contentTranslateY.value = withTiming(
            windowHeight + 120,
            { duration: 250, easing: Easing.in(Easing.quad) },
            (finished) => {
              if (finished) runOnJS(closeNow)();
            },
          );
        })
        .onFinalize((_event, success) => {
          if (!success) contentTranslateY.value = withSpring(0, { stiffness: 340, damping: 30 });
        }),
    [pullDownGestureEnabled, windowHeight, contentTranslateY, closeNow, markClosing],
  );

  const rootAnimatedStyle = useAnimatedStyle(() => ({
    opacity: rootOpacity.value,
    transform: [{ translateY: contentTranslateY.value }],
  }));
  const coverRevealStyle = useAnimatedStyle(() => ({ opacity: realCoverOpacity.value }));
  const handleCoverMeasured = React.useCallback((rect: ImmersiveFlyRect) => {
    setTargetRect({ ...rect, radius: coverSpin ? rect.height / 2 : 8 });
  }, [coverSpin]);

  // 网易云历史收藏/本地歌单中的旧曲目可能缺少 mvId，在沉浸页激活时静默补查一次并缓存。
  const [resolvedMvEntry, setResolvedMvEntry] = React.useState<{
    songId: string;
    mvId: string | null;
  } | null>(null);
  const currentSongSource = currentSong?.source;
  const currentSongId = currentSong?.id;
  const currentSongMvId = currentSong?.mvId;

  React.useEffect(() => {
    if (!active || currentSongSource !== "wy" || !currentSongId) return;
    const cached = getCachedWySongMvId({
      source: currentSongSource,
      id: currentSongId,
      mvId: currentSongMvId,
    });
    if (cached !== undefined) {
      setResolvedMvEntry(cached ? { songId: currentSongId, mvId: cached } : null);
      return;
    }
    let cancelled = false;
    void resolveWySongMvId({
      source: currentSongSource,
      id: currentSongId,
      mvId: currentSongMvId,
    })
      .then((mvId) => {
        if (!cancelled) {
          setResolvedMvEntry({ songId: currentSongId, mvId });
        }
      })
      .catch((error) => {
        if (!cancelled) {
          logger.warn("[ImmersiveLyricsScreen] 补查网易云歌曲 MV ID 失败", error);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [active, currentSongSource, currentSongId, currentSongMvId]);

  if (!currentSong) {
    return null;
  }

  const knownMvId = getCachedWySongMvId(currentSong);
  const currentMvId =
    knownMvId ??
    (resolvedMvEntry && currentSong.source === "wy" && resolvedMvEntry.songId === currentSong.id
      ? resolvedMvEntry.mvId
      : null) ??
    undefined;
  const lyricContent = (
    <View style={styles.flexFill}>
      <LyricView
        active={active && (isSplit || isLyricsPage)}
        lyrics={lyrics}
        emptyText={localMediaMessage}
        currentLineIndex={currentLyricIndex}
        showTranslation={showTranslation}
        palette={palette}
        onSeek={handleSeek}
        style={styles.pagerLyricList}
      />
    </View>
  );
  // 下拉只绑定封面，歌词滚动/捏合、进度拖动及控制区滚动不参与关闭手势。
  const coverContent = (
    <GestureDetector gesture={panGesture}>
      <View style={styles.flexFill} collapsable={false}>
        <Animated.View style={[styles.coverRevealHost, coverRevealStyle]}>
          <ImmersiveCoverPage
            artwork={artwork}
            coverSize={media.coverSize}
            bottomSpace={media.coverBottomSpace}
            isPlaying={active && isPlaying}
            palette={palette}
            onLongPress={openCoverMenu}
            onCoverMeasured={handleCoverMeasured}
          />
        </Animated.View>
        {media.showMiniLyric ? (
          <MiniLyric
            lyrics={lyrics}
            currentLineIndex={currentLyricIndex}
            palette={palette}
            onPress={() => pagerViewRef.current?.setPage(1)}
          />
        ) : null}
      </View>
    </GestureDetector>
  );

  return (
    <View style={styles.flexFill}>
      {active && <StatusBar
        translucent
        backgroundColor="transparent"
        barStyle={isDark ? "light-content" : "dark-content"}
      />}
      <GestureHandlerRootView style={styles.flexFill}>
          <Animated.View
            style={[styles.root, {
              backgroundColor: palette.background,
              paddingTop: insets.top, paddingBottom: insets.bottom,
              paddingLeft: insets.left, paddingRight: insets.right,
            }, rootAnimatedStyle]}
            onLayout={(e) => {
              const { width, height } = e.nativeEvent.layout;
              // 首次测量不是旋转；只在已测容器再次改变时废弃旧飞行坐标。
              if (viewportMeasured.current && (width !== viewport.width || height !== viewport.height)) {
                setFlightInvalidated(true);
              }
              viewportMeasured.current = true;
              setViewport({ width, height });
            }}
          >
            {visible ? (
              <ImmersiveBackground
                color={palette.primary}
                accent={palette.primary}
                playing={isPlaying}
                active={active && !closing && !overlayVisible}
                onError={setBackgroundError}
              />
            ) : null}
            <ScrollView
              style={styles.headerViewport}
              contentInsetAdjustmentBehavior="never"
              automaticallyAdjustContentInsets={false}
              bounces={false}
            >
              <Animated.View
                entering={reduceMotion ? undefined : FadeInDown.duration(280).delay(140)}
              >
                <ImmersiveTopBar
                  insetsTop={0}
                  songName={currentSong.name}
                  artist={currentSong.singer || "未知歌手"}
                  palette={palette}
                  onClose={requestClose}
                  onOpenMore={isLandscape ? () => setMoreMenuVisible(true) : undefined}
                  moreMenuVisible={moreMenuVisible}
                  onPressArtist={canOpenArtist ? handleOpenArtist : undefined}
                />
                {backgroundError ? (
                  <Text
                    accessibilityRole="alert"
                    style={{ color: palette.textMuted, paddingHorizontal: 24, paddingBottom: 8 }}
                  >
                    柔光背景无法显示：{backgroundError}
                  </Text>
                ) : null}
              </Animated.View>
            </ScrollView>

            <View style={[
              styles.playbackBody,
              { paddingHorizontal: layout.horizontalPadding, gap: layout.columnGap },
            ]}>
              <View style={[styles.primaryColumn, { width: layout.primaryWidth }]}>
                <View
                  style={styles.mediaViewport}
                  onLayout={(e) => {
                    const { width, height } = e.nativeEvent.layout;
                    setMediaViewport({ width, height });
                  }}
                >
                  {isSplit ? coverContent : (
                    <PagerView
                      ref={pagerViewRef}
                      style={styles.pagerView}
                      initialPage={currentPage}
                      overScrollMode="never"
                      onPageSelected={(e) => setCurrentPage(e.nativeEvent.position)}
                    >
                      <View key="cover" style={styles.pagerPage} collapsable={false}>{coverContent}</View>
                      <View key="lyrics" style={styles.pagerPage} collapsable={false}>{lyricContent}</View>
                    </PagerView>
                  )}
                </View>
                {!isSplit ? (
                  <View style={styles.pageDots} accessibilityRole="tablist">
                    {[0, 1].map((index) => (
                      <Pressable
                        key={index}
                        onPress={() => pagerViewRef.current?.setPage(index)}
                        hitSlop={14}
                        accessibilityRole="tab"
                        accessibilityLabel={index === 0 ? "封面页" : "歌词页"}
                        accessibilityState={{ selected: index === currentPage }}
                        style={({ pressed }) => [
                          styles.pageDot,
                          index === currentPage && styles.pageDotActive,
                          {
                            backgroundColor: index === currentPage
                              ? palette.text
                              : palette.textSubtle,
                          },
                          pressed && { opacity: 0.7 },
                        ]}
                      />
                    ))}
                  </View>
                ) : null}
                <ScrollView
                  style={styles.transportViewport}
                  contentInsetAdjustmentBehavior="never"
                  automaticallyAdjustContentInsets={false}
                  bounces={false}
                  nestedScrollEnabled
                >
                  <Animated.View
                    entering={reduceMotion ? undefined : FadeIn.duration(300).delay(200)}
                  >
                    <ImmersiveTransport
                      insetsBottom={0}
                      compact={layout.compact}
                      onSeek={handleSeek}
                      playMode={playMode}
                      playModeControl={playModeControl}
                      onTogglePlayMode={handleTogglePlayMode}
                      onPrevious={handlePrevious}
                      onNext={handleNext}
                      onTogglePlay={handleTogglePlay}
                      isPlaying={isPlaying}
                      loading={loading}
                      palette={palette}
                      onOpenQueue={() => setQueueModalVisible(true)}
                      queueLabel={queueModel.triggerLabel}
                      isLiked={isLiked}
                      onToggleLike={() => void handleLike()}
                      onAddToPlaylist={isLandscape ? undefined : () => setPlaylistSong(currentSong)}
                      canShowComments={currentSong.source === "wy"}
                      onOpenComments={() => setCommentsVisible(true)}
                      onOpenDownload={currentSong.source === "local" ? undefined : openCoverSongDownload}
                      floatingLyricActive={floatingLyricActive}
                      onToggleFloatingLyric={handleToggleFloatingLyric}
                      onOpenMore={() => setMoreMenuVisible(true)}
                    />
                  </Animated.View>
                </ScrollView>
              </View>
              {isSplit ? <View style={{ width: layout.lyricsWidth }}>{lyricContent}</View> : null}
            </View>

            {active && (isSplit || isLyricsPage) && <KeepAwake />}
            <ImmersiveMoreMenu
              visible={active && moreMenuVisible}
              onClose={() => setMoreMenuVisible(false)}
              palette={chromePalette}
              onPlayMv={currentMvId ? () => {
                openMvPlayerScreen({
                  mvId: currentMvId,
                  title: currentSong.name,
                  artist: currentSong.singer,
                  posterUrl: currentSong.img || currentSong.picUrl,
                });
              } : undefined}
              canShowSimilarSongs={currentSong.source === "wy"}
              onOpenSimilarSongs={() => {
                openSimilarSongsScreen({ songId: currentSong.id, songName: currentSong.name });
              }}
              sleepLabel={sleepTimerControl.label}
              sleepActive={!!sleepTimerControl.active}
              onOpenSleep={() => setSleepModalVisible(true)}
              onOpenPlaySetting={() => setPlaySettingVisible(true)}
            />
            <ImmersivePlaySettingSheet
              visible={active && playSettingVisible}
              onClose={() => setPlaySettingVisible(false)}
              palette={chromePalette}
            />

            <SheetFrame
              visible={active && coverMenuVisible}
              onClose={closeCoverMenu}
              palette={chromePalette}
              title={currentSong.name}
              subtitle="封面与歌曲操作"
              closeLabel="关闭封面菜单"
              scroll={false}
            >
              <View style={coverMenuStyles.list}>
                <Touchable
                  style={[coverMenuStyles.row, { backgroundColor: chromePalette.surfaceMuted }]}
                  onPress={() => void handleCoverDownload()}
                  accessibilityRole="button"
                  accessibilityLabel="下载封面"
                >
                  <Text style={[coverMenuStyles.rowText, { color: chromePalette.text }]}>下载封面</Text>
                </Touchable>
              </View>
            </SheetFrame>

            <DownloadQualityModal
              visible={active && coverSongDownloadVisible}
              song={currentSong}
              onClose={closeCoverSongDownload}
              onDownload={handleCoverSongDownload}
            />

            {active && playlistSong ? (
              <AddToLocalPlaylistModal
                visible
                song={playlistSong}
                onClose={() => setPlaylistSong(null)}
              />
            ) : null}

            <ImmersiveCommentsSheet
              visible={active && commentsVisible}
              onClose={() => setCommentsVisible(false)}
              song={currentSong}
              insetsBottom={insets.bottom}
              palette={chromePalette}
            />
          </Animated.View>

          <ImmersiveModals
            customMinutes={customMinutes}
            customSongCount={customSongCount}
            handleCancelSleepTimer={handleCancelSleepTimer}
            handleClearQueue={handleClearQueue}
            handlePlayQueueItem={handlePlayQueueItem}
            handleRemoveQueueItem={handleRemoveQueueItem}
            handleSetPlaybackRate={handleSetPlaybackRate}
            handleSetVolume={handleSetVolume}
            handleStartCustomSleepTimer={handleStartCustomSleepTimer}
            handleStartCustomSongSleepTimer={handleStartCustomSongSleepTimer}
            handleStartSleepTimer={handleStartSleepTimer}
            handleStartSongSleepTimer={handleStartSongSleepTimer}
            handleToggleMute={handleToggleMute}
            management={queueModel.management}
            palette={chromePalette}
            queue={queue}
            queueModalVisible={active && queueModalVisible}
            queueModel={queueModel}
            rateModalVisible={active && rateModalVisible}
            rateModel={rateModel}
            setCustomMinutes={setCustomMinutes}
            setCustomSongCount={setCustomSongCount}
            setQueueModalVisible={setQueueModalVisible}
            setRateModalVisible={setRateModalVisible}
            setSleepModalVisible={setSleepModalVisible}
            setVolumeModalVisible={setVolumeModalVisible}
            sleepModalVisible={active && sleepModalVisible}
            sleepTimerActive={sleepTimerActive}
            sleepTimerControl={sleepTimerControl}
            sleepTimerMinutes={sleepTimerMinutes ?? 0}
            sleepTimerSongActive={sleepTimerSongActive}
            sleepTimerSongCount={sleepTimerSongCount ?? 0}
            volumeModalVisible={active && volumeModalVisible}
            volumeModel={volumeModel}
          />


        {/* 封面飞行浮层：盖在整页内容之上，入场/出场期间可见 */}
        {flightEnabled && artwork && !overlayGone ? (
          <FlyOverlay
            artwork={artwork}
            source={flySource}
            target={targetRect}
            progress={flyProgress}
            opacity={flyOverlayOpacity}
          />
        ) : null}
      </GestureHandlerRootView>
    </View>
  );
}

const coverMenuStyles = StyleSheet.create({
  list: {
    paddingHorizontal: spacing.l,
    paddingTop: spacing.xxs,
    paddingBottom: spacing.xs,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.s,
    minHeight: 52,
    paddingHorizontal: spacing.m,
    borderRadius: radius.md,
  },
  rowText: {
    fontSize: typography.body,
    fontWeight: "600",
  },
});
