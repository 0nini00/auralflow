import React, { useRef, useEffect, useState } from "react";
import {
  AccessibilityInfo,
  Animated,
  Easing,
  ScrollView,
  Text,
  View,
  type LayoutChangeEvent,
  type StyleProp,
  type TextStyle,
} from "react-native";

export interface MarqueeProps {
  text: string;
  width: number;
  style?: StyleProp<TextStyle>;
  duration?: number;
  pauseDuration?: number;
}

/**
 * 超长文本跑马灯：文本宽度超过容器时滚动，否则静止居中/截断。
 *
 * 1. 使用不可手滑的横向 ScrollView 测量文本真实宽度，避免 Text 被父级 width + numberOfLines={1}
 *    提前截断导致 textWidth <= containerWidth 无法触发滚动。
 * 2. 切回短标题或开启系统减弱动效时立刻复位 translateX(0)，防止文字停留在屏幕外。
 * 3. 外层容器显式暴露 accessible + accessibilityLabel={text}，确保 TalkBack 正常播报当前曲名。
 */
export function Marquee({
  text,
  width,
  style,
  duration = 6000,
  pauseDuration = 1200,
}: MarqueeProps) {
  const translateX = useRef(new Animated.Value(0)).current;
  const [measuredText, setMeasuredText] = useState<{ text: string; width: number }>({
    text,
    width: 0,
  });
  const [containerWidthState, setContainerWidthState] = useState(width);
  const [reduceMotion, setReduceMotion] = useState(false);

  useEffect(() => {
    let active = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((enabled) => {
        if (active) setReduceMotion(Boolean(enabled));
      })
      .catch(() => {
        if (active) setReduceMotion(true);
      });
    const sub = AccessibilityInfo.addEventListener("reduceMotionChanged", (enabled) => {
      if (active) setReduceMotion(Boolean(enabled));
    });
    return () => {
      active = false;
      sub?.remove?.();
    };
  }, []);

  const containerWidth = containerWidthState > 0 ? containerWidthState : width;
  // 切歌后在最新文本完成 onLayout 测量前不使用上一首的旧宽度，防止两首长标题互切时滚距错位。
  const textWidth = measuredText.text === text ? measuredText.width : 0;
  const scrolling = textWidth > containerWidth;

  const onTextLayout = (e: LayoutChangeEvent) => {
    const nextWidth = e.nativeEvent.layout.width;
    setMeasuredText((prev) =>
      prev.text === text && prev.width === nextWidth ? prev : { text, width: nextWidth },
    );
  };

  const onContainerLayout = (e: LayoutChangeEvent) => {
    const nextWidth = e.nativeEvent.layout.width;
    setContainerWidthState((prev) => (prev === nextWidth ? prev : nextWidth));
  };

  useEffect(() => {
    // 无论本次是否滚动（包括切到短歌名或开启减弱动效），都必须先归零避免旧偏移残留。
    translateX.setValue(0);
    if (reduceMotion || !scrolling || containerWidth <= 0) return;
    const distance = textWidth - containerWidth + 40; // 40 = 首尾间隔
    if (distance <= 0) return;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(translateX, {
          toValue: -distance,
          duration,
          easing: Easing.linear,
          useNativeDriver: true,
        }),
        Animated.timing(translateX, {
          toValue: 0,
          duration: 0,
          useNativeDriver: true,
        }),
        Animated.delay(pauseDuration),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [scrolling, reduceMotion, text, textWidth, containerWidth, duration, pauseDuration, translateX]);

  return (
    <View
      style={{ width, overflow: "hidden" }}
      onLayout={onContainerLayout}
      accessible
      accessibilityRole="header"
      accessibilityLabel={text}
    >
      <ScrollView
        horizontal
        scrollEnabled={false}
        showsHorizontalScrollIndicator={false}
        pointerEvents="none"
        contentContainerStyle={{ minWidth: width }}
      >
        <Animated.View style={{ transform: [{ translateX }] }}>
          <Text
            style={style}
            numberOfLines={1}
            onLayout={onTextLayout}
            accessible={false}
          >
            {text}
          </Text>
        </Animated.View>
      </ScrollView>
    </View>
  );
}
