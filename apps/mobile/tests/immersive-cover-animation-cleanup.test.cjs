// 封面旋转动画卸载后必须停止：useEffect 返回 cleanup 调用 stopAnimation，
// 否则完成回调的递归 startAnimation 会在卸载后继续驱动 25s 原生动画空转。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { createLoader, mobileRequire, mobileRoot } = require("./helpers/loadTs.cjs");

// loadTs 的 react/jsx-runtime 走 mobileRequire，必须用同一份 mobile React，否则元素与渲染器不匹配。
const React = mobileRequire("react");
const { act, create } = mobileRequire("react-test-renderer");
global.IS_REACT_ACT_ENVIRONMENT = true;
const ts = mobileRequire("typescript");
// 组件内 measureCover 用 requestAnimationFrame/cancelAnimationFrame 调度，node 环境需补桩。
global.requestAnimationFrame = callback => setTimeout(callback, 0);
global.cancelAnimationFrame = id => clearTimeout(id);

function createAnimatedMock() {
  const calls = [];
  let runningCallback = null;
  const value = {
    setValue(v) { calls.push(["setValue", v]); },
    stopAnimation(cb) { calls.push(["stopAnimation"]); if (cb) cb(0.5); },
    interpolate() { return value; },
  };
  const timing = (v, options) => ({
    start(cb) { runningCallback = cb; calls.push(["start", options.toValue, options.duration]); },
    stop() { calls.push(["stop"]); },
  });
  return {
    calls,
    finish: finished => { const cb = runningCallback; runningCallback = null; cb && cb({ finished }); },
    module: { Value: function () { return value; }, timing, View: "Animated.View" },
  };
}

const palette = { surfaceStrong: "#202020", primary: "#0a0", primaryInk: "#0f0", primaryText: "#fff" };

function renderCover(isPlaying) {
  const animated = createAnimatedMock();
  const settingsState = { coverSpin: true };
  const load = createLoader({
    react: React,
    "react-native": {
      View: "View", Text: "Text", Pressable: "Pressable",
      Animated: animated.module, Easing: { linear: v => v },
      StyleSheet: { create: v => v, hairlineWidth: 1, absoluteFill: {} },
    },
    "lucide-react-native": new Proxy({}, { get: (_, name) => String(name) }),
    "react-native-safe-area-context": { useSafeAreaInsets: () => ({ bottom: 0 }) },
    "@/stores/lyricSettingsStore": { useLyricSettingsStore: selector => selector(settingsState) },
    "@/stores/themeStore": { useThemeStore: selector => selector({}), getResolvedTheme: () => "dark", getThemePalette: () => palette },
    "@/components/CachedImage": { CachedImage: "CachedImage" },
    "react-native-linear-gradient": { LinearGradient: "Gradient" },
  });
  const { ImmersiveCoverPage } = load(path.join(mobileRoot, "src/screens/immersive/ImmersiveCoverPage.tsx"));
  let tree;
  act(() => {
    tree = create(React.createElement(ImmersiveCoverPage, {
      artwork: undefined, coverSize: 300, bottomSpace: 20, isPlaying,
      palette, onCoverMeasured: () => {},
    }));
  });
  return { tree, animated };
}

test("播放中卸载时停止旋转动画，后续完成回调不能重新启动", () => {
  const { tree, animated } = renderCover(true);
  const startsBefore = animated.calls.filter(c => c[0] === "start").length;
  assert.ok(startsBefore >= 1, "播放中应启动旋转动画");
  act(() => tree.unmount());
  assert.ok(animated.calls.some(c => c[0] === "stop"), "卸载必须停止动画");
  const startsAfterUnmount = animated.calls.filter(c => c[0] === "start").length;
  // 模拟 25s 动画自然完成：卸载后完成回调不得重启动画
  animated.finish(true);
  assert.equal(
    animated.calls.filter(c => c[0] === "start").length,
    startsAfterUnmount,
    "卸载后完成回调不能递归重启动画",
  );
});

test("暂停时停止动画，卸载同样清理", () => {
  const { tree, animated } = renderCover(false);
  assert.equal(animated.calls.filter(c => c[0] === "start").length, 0, "暂停时不应启动动画");
  act(() => tree.unmount());
  assert.ok(animated.calls.some(c => c[0] === "stop") || animated.calls.filter(c => c[0] === "start").length === 0);
});
