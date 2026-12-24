import React, { useCallback, useEffect, useRef, useState, type ElementRef, type MutableRefObject } from "react";
import { ActivityIndicator, BackHandler, Pressable, StatusBar, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Video, { type OnBufferData, type OnProgressData } from "react-native-video";
import KeepAwake from "react-native-keep-awake";
import { ArrowLeft, Maximize2, Minimize2, Pause, Play, RotateCcw } from "lucide-react-native";

import { IconButton } from "@/components/IconButton";
import { ChoiceChip } from "@/components/ChoiceChip";
import { fetchWyMvPlaybackSource, type MvPlaybackSource, type MvResolution } from "@/services/wyMvService";
import { createMediaAudioSession, type MediaAudioSession } from "@/services/mediaAudioSession";
import { logger } from "@/services/logger";
import { setLandscapePreferred, restoreOrientationPreference } from "@/services/orientationService";
import { formatTime } from "@/services/playerService";

const QUALITY_OPTIONS: MvResolution[] = [1080, 720, 480];

// 会话级清晰度记忆：上次手动选择的档位作为下一条 MV 的首选（取链失败会自动降档）
let lastPreferredResolution: MvResolution = 1080;

export interface MvPlayerScreenProps {
  mvId: string;
  title: string;
  artist: string;
  posterUrl?: string;
  onBack: () => void;
}

interface ResolvedMvSource extends MvPlaybackSource {
  requestId: number;
}

/** 播放页向进度条叶子组件单向转发的高频事件通道（见 MvProgressBar）。 */
interface MvProgressListenerBag {
  onProgress?: (data: OnProgressData) => void;
  onDuration?: (duration: number) => void;
}

/**
 * 进度控制（叶子组件，独占高频状态）。
 *
 * position/duration/buffered 以最高 4Hz 到达：若挂在页面 state 上会带动
 * Video、头部、清晰度 chips 整树重渲染。这里通过 listenersRef 反向注册
 * 事件处理，高频数据只重渲染本组件；父组件仅持 positionRef 供切清晰度/
 * 重试时读取当前进度。
 *
 * 交互：点按定位 + 按住拖动擦洗（松手才真正 seek），4px 轨道外扩出 20px+
 * 的触控区，缓冲进度单独一层展示。
 */
function MvProgressBar({
  videoRef,
  listenersRef,
  positionRef,
  onInteract,
  onScrubStateChange,
}: {
  videoRef: MutableRefObject<ElementRef<typeof Video> | null>;
  listenersRef: MutableRefObject<MvProgressListenerBag | null>;
  positionRef: MutableRefObject<number>;
  onInteract?: () => void;
  onScrubStateChange?: (scrubbing: boolean) => void;
}) {
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(0);
  const [buffered, setBuffered] = useState(0);
  // 拖动中的目标比例（0..1）；非 null 时显示以拖动位置为准，不跟随播放进度
  const [scrubFraction, setScrubFraction] = useState<number | null>(null);
  const trackWidthRef = useRef(0);

  useEffect(() => {
    listenersRef.current = {
      onProgress: (data) => {
        setPosition(data.currentTime);
        if (data.seekableDuration > 0) setDuration((current) => Math.max(current, data.seekableDuration));
        if (data.playableDuration > 0) setBuffered(data.playableDuration);
      },
      onDuration: (value) => {
        if (value > 0) setDuration(value);
      },
    };
    return () => {
      listenersRef.current = null;
    };
  }, [listenersRef]);

  const fractionFromX = (locationX: number) => {
    const width = trackWidthRef.current;
    if (width <= 0) return 0;
    return Math.max(0, Math.min(1, locationX / width));
  };

  const commitSeek = (fraction: number) => {
    if (duration <= 0) return;
    const target = fraction * duration;
    positionRef.current = target;
    setPosition(target);
    videoRef.current?.seek(target);
  };

  const displayFraction = duration > 0 ? Math.min(1, (scrubFraction ?? position) / duration) : 0;
  const bufferedFraction = duration > 0 ? Math.min(1, buffered / duration) : 0;
  const displayTime = scrubFraction != null && duration > 0 ? scrubFraction * duration : position;

  const handleAccessibilityAction = (event: { nativeEvent: { actionName: string } }) => {
    if (duration <= 0) return;
    const step = 10;
    const delta = event.nativeEvent.actionName === "increment"
      ? step
      : event.nativeEvent.actionName === "decrement"
        ? -step
        : 0;
    if (delta === 0) return;
    onInteract?.();
    const targetFraction = Math.max(0, Math.min(1, (positionRef.current + delta) / duration));
    commitSeek(targetFraction);
  };

  return (
    <View style={styles.progressRow}>
      <Text style={styles.time}>{formatTime(displayTime)}</Text>
      <View
        style={styles.trackTouch}
        accessible
        onLayout={(event) => {
          trackWidthRef.current = event.nativeEvent.layout.width;
        }}
        onStartShouldSetResponder={() => duration > 0}
        onMoveShouldSetResponder={() => duration > 0}
        onResponderGrant={(event) => {
          onScrubStateChange?.(true);
          onInteract?.();
          setScrubFraction(fractionFromX(event.nativeEvent.locationX));
        }}
        onResponderMove={(event) => {
          setScrubFraction(fractionFromX(event.nativeEvent.locationX));
        }}
        onResponderRelease={(event) => {
          const fraction = fractionFromX(event.nativeEvent.locationX);
          setScrubFraction(null);
          onScrubStateChange?.(false);
          onInteract?.();
          commitSeek(fraction);
        }}
        onResponderTerminate={() => {
          setScrubFraction(null);
          onScrubStateChange?.(false);
          onInteract?.();
        }}
        accessibilityRole="adjustable"
        accessibilityLabel="视频进度"
        accessibilityValue={{
          min: 0,
          max: Math.round(duration),
          now: Math.round(displayTime),
          text: `${formatTime(displayTime)} / ${formatTime(duration)}`,
        }}
        accessibilityActions={
          duration > 0
            ? [
                { name: "increment", label: "快进 10 秒" },
                { name: "decrement", label: "后退 10 秒" },
              ]
            : undefined
        }
        onAccessibilityAction={handleAccessibilityAction}
      >
        <View style={styles.track}>
          <View style={[styles.bufferedFill, { width: `${bufferedFraction * 100}%` }]} />
          <View style={[styles.fill, { width: `${displayFraction * 100}%` }]} />
          <View style={[styles.thumb, { left: `${displayFraction * 100}%` }]} />
        </View>
      </View>
      <Text style={styles.time}>{formatTime(duration)}</Text>
    </View>
  );
}

export function MvPlayerScreen({ mvId, title, artist, posterUrl, onBack }: MvPlayerScreenProps) {
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const isLandscape = windowWidth > windowHeight;
  const [chromeVisible, setChromeVisible] = useState(true);
  const [chromeInteractionToken, setChromeInteractionToken] = useState(0);
  const [scrubbingProgress, setScrubbingProgress] = useState(false);
  // 全屏意图(用户请求的方向),与布局实际方向(isLandscape)解耦:
  // 旋转动画期间布局未更新,快速操作以意图为准,避免重复发同向请求。
  const fullscreenIntentRef = useRef(false);
  // 旋转切换进行中:期间忽略再次点击,防抖动。
  const rotationPendingRef = useRef(false);
  // 是否进入过全屏(供卸载时决定是否需要恢复方向)。
  const everEnteredFullscreenRef = useRef(false);
  const videoRef = useRef<ElementRef<typeof Video> | null>(null);
  const sessionRef = useRef<MediaAudioSession | null>(null);
  const closingSessionRef = useRef<Promise<void> | null>(null);
  const mountedRef = useRef(false);
  const [sessionReady, setSessionReady] = useState(false);
  const requestIdRef = useRef(0);
  const pendingSeekRef = useRef<{ requestId: number; position: number } | null>(null);
  const progressListenersRef = useRef<MvProgressListenerBag | null>(null);
  // 高频进度只写 ref：切清晰度/失败重试需要当前进度，不为此订阅 4Hz state
  const positionRef = useRef(0);
  const [source, setSource] = useState<ResolvedMvSource | null>(null);
  const [quality, setQuality] = useState<MvResolution>(lastPreferredResolution);
  const [paused, setPaused] = useState(true);
  const [ended, setEnded] = useState(false);
  const [buffering, setBuffering] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const reportMediaError = useCallback((value: unknown, message: string) => {
    logger.error(message, value);
    if (!mountedRef.current) return;
    setLoading(false);
    setError(value instanceof Error ? value.message : message);
  }, []);

  const stopMedia = useCallback((resume = true): Promise<void> => {
    requestIdRef.current += 1;
    videoRef.current?.pause();
    setPaused(true);
    setSessionReady(false);
    setBuffering(false);
    setLoading(false);
    const session = sessionRef.current;
    sessionRef.current = null;
    if (!session) return closingSessionRef.current ?? Promise.resolve();
    const closing = session.close(resume);
    closingSessionRef.current = closing;
    const clearClosing = () => {
      if (closingSessionRef.current === closing) closingSessionRef.current = null;
    };
    void closing.then(clearClosing, clearClosing);
    return closing;
  }, []);

  const interruptMedia = useCallback(() => {
    void stopMedia(false).catch((error) => reportMediaError(error, "MV 中断清理失败"));
  }, [stopMedia, reportMediaError]);

  const resolve = useCallback(async (preferred: MvResolution, seekPosition?: number) => {
    const requestId = ++requestIdRef.current;
    setLoading(true);
    setError(null);
    try {
      const next = await fetchWyMvPlaybackSource(mvId, preferred);
      if (requestId !== requestIdRef.current || !mountedRef.current) return false;
      pendingSeekRef.current = seekPosition == null ? null : { requestId, position: seekPosition };
      setSource({ ...next, requestId });
      setQuality(next.resolution);
      setLoading(false);
      return true;
    } catch (value) {
      if (requestId !== requestIdRef.current || !mountedRef.current) return false;
      reportMediaError(value, "MV 播放地址获取失败");
      videoRef.current?.pause();
      setPaused(true);
      return false;
    }
  }, [mvId, reportMediaError]);

  const startMedia = useCallback(async () => {
    if (sessionRef.current) {
      const retrySession = sessionRef.current;
      if (await resolve(lastPreferredResolution, positionRef.current) && sessionRef.current === retrySession) setPaused(false);
      return;
    }
    const requestId = ++requestIdRef.current;
    let startingSession: MediaAudioSession | null = null;
    setLoading(true);
    setError(null);
    try {
      if (closingSessionRef.current) await closingSessionRef.current;
      if (!mountedRef.current || requestId !== requestIdRef.current) return;
      const session = createMediaAudioSession(() => {
        if (sessionRef.current === session) interruptMedia();
      });
      startingSession = session;
      sessionRef.current = session;
      setSource(null);
      if (!await session.start() || sessionRef.current !== session || !mountedRef.current) return;
      setSessionReady(true);
      setPaused(false);
      setEnded(false);
      await resolve(lastPreferredResolution, positionRef.current);
    } catch (value) {
      if (!mountedRef.current || (startingSession ? sessionRef.current !== startingSession : requestId !== requestIdRef.current)) {
        logger.error("已取消的 MV 音频会话失败", value);
        return;
      }
      reportMediaError(value, "无法开始 MV 音频会话");
      await stopMedia(false).catch((error) => reportMediaError(error, "MV 会话清理失败"));
    }
  }, [interruptMedia, reportMediaError, resolve, stopMedia]);

  useEffect(() => {
    mountedRef.current = true;
    positionRef.current = 0;
    setSource(null);
    void startMedia();
    return () => {
      mountedRef.current = false;
      void stopMedia().catch((error) => reportMediaError(error, "退出 MV 后恢复歌曲失败"));
    };
  }, [startMedia, stopMedia, reportMediaError]);

  const handleQuality = useCallback(async (nextQuality: MvResolution) => {
    if (nextQuality === quality) return;
    lastPreferredResolution = nextQuality;
    setQuality(nextQuality);
    if (ended) {
      positionRef.current = 0;
    }
    // 清晰度只换媒体资源，不释放或新建音频会话；若会话尚未建立或已中断，则按新档位重新启动。
    const activeSession = sessionRef.current;
    if (!activeSession) {
      await startMedia();
      return;
    }
    // session.start() 尚未完成时只记录新档位，待 startMedia() 完成后按最新 lastPreferredResolution 统一取链，避免并发双重 resolve。
    if (!sessionReady) return;
    if (await resolve(nextQuality, positionRef.current) && sessionRef.current === activeSession && mountedRef.current) {
      setEnded(false);
      setPaused(false);
    }
  }, [ended, quality, resolve, sessionReady, startMedia]);

  const enterFullscreen = useCallback(async () => {
    if (rotationPendingRef.current) return;
    rotationPendingRef.current = true;
    try {
      await setLandscapePreferred(true);
      fullscreenIntentRef.current = true;
      everEnteredFullscreenRef.current = true;
    } catch {
      // 进入失败:意图不置位,允许用户再次点击
    } finally {
      rotationPendingRef.current = false;
    }
  }, []);

  const exitFullscreen = useCallback(async () => {
    if (rotationPendingRef.current) return;
    rotationPendingRef.current = true;
    try {
      await setLandscapePreferred(false);
      fullscreenIntentRef.current = false;
    } catch {
      // 退出失败(原生无 Activity 等):意图保持,仍显示「退出全屏」可重试
    } finally {
      rotationPendingRef.current = false;
    }
  }, []);

  const toggleFullscreen = useCallback(() => {
    if (rotationPendingRef.current) return;
    // 以用户意图为基准,而非布局(布局在旋转动画期间滞后)
    if (fullscreenIntentRef.current || isLandscape) {
      void exitFullscreen();
    } else {
      void enterFullscreen();
    }
  }, [isLandscape, enterFullscreen, exitFullscreen]);

  // 全屏时系统返回键先退出全屏(而非直接退出页面),避免方向未恢复就离开
  useEffect(() => {
    if (!isLandscape) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (!fullscreenIntentRef.current) return false;
      void exitFullscreen();
      return true; // 拦截:本次返回只退全屏
    });
    return () => sub.remove();
  }, [isLandscape, exitFullscreen]);

  // 卸载归还方向控制:仅当确实进入过全屏时恢复,失败补一次重试
  useEffect(() => {
    return () => {
      if (!everEnteredFullscreenRef.current) return;
      void restoreOrientationPreference()
        .catch(() => restoreOrientationPreference())
        .catch(() => undefined);
    };
  }, []);

  // 中断或播放结束后须由用户重新点击，重新取得播放权；不自动抢回焦点。
  const handlePlayPause = useCallback(() => {
    if (loading) return;
    if (!sessionRef.current) {
      if (ended) positionRef.current = 0;
      void startMedia();
      return;
    }
    if (ended) {
      videoRef.current?.seek(0);
      positionRef.current = 0;
      setEnded(false);
      setPaused(false);
      return;
    }
    setPaused((value) => !value);
  }, [ended, loading, startMedia]);

  const close = useCallback(() => {
    void stopMedia().catch((error) => reportMediaError(error, "退出 MV 后恢复歌曲失败"));
    onBack();
  }, [onBack, stopMedia, reportMediaError]);

  const keepChromeAwake = useCallback(() => {
    setChromeVisible(true);
    setChromeInteractionToken((token) => token + 1);
  }, []);

  const toggleLandscapeChrome = useCallback(() => {
    if (!isLandscape) return;
    setChromeVisible((visible) => {
      if (!visible) setChromeInteractionToken((token) => token + 1);
      return !visible;
    });
  }, [isLandscape]);

  // 横屏播放中 3.5 秒无操作自动收起悬浮顶/底栏；竖屏、暂停、拖动进度条、加载或出错时始终保持可见。
  useEffect(() => {
    if (!isLandscape || paused || scrubbingProgress || loading || Boolean(error) || ended) {
      setChromeVisible(true);
      return;
    }
    if (!chromeVisible) return;
    const timer = setTimeout(() => {
      setChromeVisible(false);
    }, 3500);
    return () => clearTimeout(timer);
  }, [isLandscape, paused, scrubbingProgress, loading, error, ended, chromeVisible, chromeInteractionToken]);

  const showChrome = !isLandscape || chromeVisible;
  const headerInsetStyle = isLandscape
    ? {
        paddingTop: Math.max(12, insets.top),
        paddingLeft: Math.max(16, insets.left),
        paddingRight: Math.max(16, insets.right),
      }
    : {
        paddingTop: insets.top + 12,
        paddingLeft: Math.max(16, insets.left),
        paddingRight: Math.max(16, insets.right),
      };
  const controlsInsetStyle = isLandscape
    ? {
        paddingBottom: Math.max(12, insets.bottom),
        paddingLeft: Math.max(20, insets.left),
        paddingRight: Math.max(20, insets.right),
      }
    : {
        paddingBottom: Math.max(20, insets.bottom),
        paddingLeft: Math.max(20, insets.left),
        paddingRight: Math.max(20, insets.right),
      };

  return (
    <View style={styles.root}>
      <KeepAwake />
      <StatusBar hidden={isLandscape} />
      {showChrome ? (
        <View style={[styles.header, isLandscape && styles.headerFloating, headerInsetStyle]}>
          <IconButton
            onPress={close}
            tone="onImage"
            accessibilityLabel="返回"
            render={({ size, color }) => <ArrowLeft color={color} size={size} />}
          />
          <View style={styles.heading}>
            <Text numberOfLines={1} style={styles.title}>{title}</Text>
            <Text numberOfLines={1} style={styles.artist}>{artist}</Text>
          </View>
        </View>
      ) : null}
      {/* 竖屏 16:9 固定框；横屏全屏铺满（按钮全屏 / 系统旋转均走此布局） */}
      <View style={isLandscape ? styles.videoFrameLandscape : styles.videoFrame}>
        {source && sessionReady ? <Video
          key={source.requestId}
          ref={videoRef}
          source={{ uri: source.url, headers: { Referer: "https://music.163.com/" } }}
          poster={posterUrl}
          posterResizeMode="contain"
          resizeMode="contain"
          paused={paused}
          playInBackground={false}
          playWhenInactive={false}
          onAudioBecomingNoisy={() => {
            if (source.requestId === requestIdRef.current) interruptMedia();
          }}
          onAudioFocusChanged={({ hasAudioFocus }) => {
            if (!hasAudioFocus && source.requestId === requestIdRef.current) interruptMedia();
          }}
          style={StyleSheet.absoluteFill}
          onLoad={(data) => {
            if (source.requestId !== requestIdRef.current) return;
            progressListenersRef.current?.onDuration?.(data.duration);
            const pendingSeek = pendingSeekRef.current;
            if (pendingSeek?.requestId === source.requestId) {
              pendingSeekRef.current = null;
              videoRef.current?.seek(pendingSeek.position);
            }
          }}
          onProgress={(data) => {
            if (source.requestId !== requestIdRef.current) return;
            positionRef.current = data.currentTime;
            progressListenersRef.current?.onProgress?.(data);
          }}
          onBuffer={(event: OnBufferData) => {
            if (source.requestId === requestIdRef.current) setBuffering(event.isBuffering);
          }}
          onEnd={() => {
            if (source.requestId !== requestIdRef.current) return;
            setEnded(true);
            setPaused(true);
          }}
          progressUpdateInterval={250}
          onError={(event) => {
            if (source.requestId !== requestIdRef.current) return;
            reportMediaError(event, "视频播放失败，请重试或切换清晰度");
            videoRef.current?.pause();
            setPaused(true);
          }}
        /> : null}
        {isLandscape ? (
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={toggleLandscapeChrome}
            accessibilityRole="button"
            accessibilityLabel={chromeVisible ? "隐藏播放控制栏" : "显示播放控制栏"}
          />
        ) : null}
        {loading ? <View style={styles.overlay}><ActivityIndicator color="#fff" /><Text style={styles.message}>正在解析视频</Text></View> : null}
        {error ? <View style={styles.overlay}><Text style={styles.message}>{error}</Text><IconButton onPress={() => void startMedia()} tone="onImage" accessibilityLabel="重试" render={({ size, color }) => <RotateCcw color={color} size={size} />} /></View> : null}
        {!loading && !error && buffering && !paused ? (
          <View style={styles.bufferingBadge} pointerEvents="none">
            <ActivityIndicator color="#fff" size="small" />
          </View>
        ) : null}
      </View>
      {showChrome ? (
        <View style={[styles.controls, isLandscape && styles.controlsFloating, controlsInsetStyle]}>
          <MvProgressBar
            videoRef={videoRef}
            listenersRef={progressListenersRef}
            positionRef={positionRef}
            onInteract={keepChromeAwake}
            onScrubStateChange={setScrubbingProgress}
          />
          <View style={[styles.actionRow, isLandscape && styles.actionRowLandscape]}>
            {/* 常驻深色场景：白底黑图标，尺寸走统一 md 档 */}
            <IconButton
              onPress={() => {
                keepChromeAwake();
                handlePlayPause();
              }}
              accessibilityLabel={ended ? "重播" : paused ? "播放" : "暂停"}
              style={styles.playButton}
              render={({ size }) =>
                ended ? <RotateCcw color="#000" size={size} /> : paused ? <Play color="#000" size={size} /> : <Pause color="#000" size={size} />
              }
            />
            <View style={styles.qualities}>{QUALITY_OPTIONS.map((item) => <ChoiceChip key={item} label={`${item}p`} selected={item === quality} onPress={() => { keepChromeAwake(); void handleQuality(item); }} onImage accessibilityLabel={`${item}P 清晰度`} />)}</View>
            <IconButton
              onPress={() => {
                keepChromeAwake();
                toggleFullscreen();
              }}
              tone="onImage"
              accessibilityLabel={isLandscape ? "退出全屏" : "全屏"}
              render={({ size, color }) =>
                isLandscape ? <Minimize2 color={color} size={size} /> : <Maximize2 color={color} size={size} />
              }
            />
          </View>
        </View>
      ) : null}
    </View>
  );
}

// 视频播放器为「始终深色」的沉浸场景（无论主题如何都保持深色底，避免字幕/进度条被浅色背景破坏），
// 故颜色不走 themePalette，但圆角/尺寸统一走设计 token。
const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#000" },
  header: { flexDirection: "row", alignItems: "center", paddingHorizontal: 16, paddingTop: 12, paddingBottom: 10 },
  // 横屏：视频铺满全屏，头部/控制区悬浮在视频上层（半透明底保证可读）
  headerFloating: { position: "absolute", top: 0, right: 0, left: 0, zIndex: 30, backgroundColor: "rgba(0,0,0,0.35)" },
  heading: { flex: 1, marginLeft: 8 },
  title: { color: "#fff", fontSize: 17, fontWeight: "700" },
  artist: { color: "#a6a6a6", fontSize: 13, marginTop: 3 },
  videoFrame: { width: "100%", aspectRatio: 16 / 9, backgroundColor: "#090909" },
  videoFrameLandscape: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, zIndex: 10, backgroundColor: "#090909" },
  overlay: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, alignItems: "center", justifyContent: "center", gap: 12, padding: 24 },
  bufferingBadge: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, alignItems: "center", justifyContent: "center" },
  message: { color: "#fff", textAlign: "center" },
  controls: { padding: 20 },
  controlsFloating: { position: "absolute", right: 0, bottom: 0, left: 0, zIndex: 30, backgroundColor: "rgba(0,0,0,0.35)", paddingBottom: 12 },
  progressRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  time: { color: "#aaa", fontSize: 12, minWidth: 42 },
  trackTouch: { flex: 1, minHeight: 44, justifyContent: "center" },
  track: { height: 4, backgroundColor: "#333", borderRadius: 2 },
  bufferedFill: { position: "absolute", top: 0, bottom: 0, left: 0, backgroundColor: "#555", borderRadius: 2 },
  fill: { position: "absolute", top: 0, bottom: 0, left: 0, backgroundColor: "#fff", borderRadius: 2 },
  thumb: { position: "absolute", top: -4, width: 12, height: 12, marginLeft: -6, borderRadius: 6, backgroundColor: "#fff" },
  actionRow: { flexDirection: "row", alignItems: "center", marginTop: 24, gap: 8 },
  actionRowLandscape: { marginTop: 12 },
  playButton: { backgroundColor: "#fff" },
  qualities: { flexDirection: "row", marginLeft: "auto", gap: 8 },
});
