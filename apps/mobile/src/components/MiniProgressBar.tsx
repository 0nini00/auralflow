import React, { useEffect, useRef } from "react";
import { Animated, Easing, StyleSheet, View } from "react-native";
import { usePlayerStore } from "@/stores/playerStore";
import { useThemeStore, getResolvedTheme, getThemePalette } from "@/stores/themeStore";

export function MiniProgressBar({ active = true }: { active?: boolean } = {}) {
  // 隐藏/失焦时不再订阅 4Hz 进度变化（selector 返回恒定 0），避免堆叠页面下重复渲染。
  const position = usePlayerStore((state) => (active ? state.position : 0));
  const duration = usePlayerStore((state) => (active ? state.duration : 0));
  const trackKey = usePlayerStore((state) =>
    state.currentSong ? `${state.currentSong.source}:${state.currentSong.id}` : "",
  );
  const themeMode = useThemeStore((state) => state.mode);
  const systemTheme = useThemeStore((state) => state.systemTheme);
  const accentColor = useThemeStore((state) => state.accentColor);
  const palette = getThemePalette(getResolvedTheme(themeMode, systemTheme), accentColor);

  const progress = duration > 0 ? Math.min(1, Math.max(0, position / duration)) : 0;
  const progressAnim = useRef(new Animated.Value(progress)).current;
  // 跳变比较只需最近的播放 tick，无需让原生动画逐帧回传 JS。
  const progressRef = useRef(progress);
  const lastTrackKeyRef = useRef(trackKey);
  const wasActiveRef = useRef(active);

  useEffect(() => {
    if (!active) {
      wasActiveRef.current = false;
      progressAnim.stopAnimation();
      return;
    }
    const resumed = !wasActiveRef.current;
    wasActiveRef.current = true;
    // 切歌或从后台恢复直接归位：上一首停在中间或刚回到前台时，不从旧位置滑行。
    if (resumed || lastTrackKeyRef.current !== trackKey) {
      lastTrackKeyRef.current = trackKey;
      progressAnim.stopAnimation();
      progressAnim.setValue(progress);
      progressRef.current = progress;
      return;
    }
    // 与 lx 一致：seek 跳变用 200ms 快速追赶，正常播放用 1000ms 平滑推进。
    // scaleX + native driver：width 百分比插值的 JS 动画每帧都过 JS 线程，
    // 播放期间常驻 60fps；缩放动画走 UI 线程，JS 只在每个进度 tick 启动一次。
    const isJump = Math.abs(progress - progressRef.current) > 0.05;
    progressRef.current = progress;
    const animation = Animated.timing(progressAnim, {
      toValue: progress,
      duration: isJump ? 200 : 1000,
      easing: Easing.linear,
      useNativeDriver: true,
    });
    animation.start();
    return () => animation.stop();
  }, [active, progress, trackKey, progressAnim]);

  return (
    <View
      style={[styles.container, { backgroundColor: palette.surfaceMuted }]}
      accessibilityRole="progressbar"
      accessibilityValue={{
        min: 0,
        max: 100,
        now: Math.round(progress * 100),
      }}
    >
      <Animated.View
        style={[
          styles.progress,
          {
            backgroundColor: palette.primary,
            transform: [{ scaleX: progressAnim }],
            transformOrigin: "left",
          },
        ]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    height: 2,
    overflow: "hidden",
  },
  progress: {
    height: "100%",
    width: "100%",
  },
});
