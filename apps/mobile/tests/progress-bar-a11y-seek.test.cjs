// 无障碍快捷键 seek 失败必须与拖动路径共用同一处理：回滚动画值 + 日志，不能悬挂未处理拒绝。
const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { createLoader, mobileRequire, mobileRoot } = require("./helpers/loadTs.cjs");

const React = mobileRequire("react");
const { act, create } = mobileRequire("react-test-renderer");
global.IS_REACT_ACT_ENVIRONMENT = true;

const palette = { text: "#ffffff", primary: "#58a87a" };

function createAnimatedMock() {
  const setValueCalls = [];
  const value = {
    setValue(v) { setValueCalls.push(v); },
    stopAnimation() {},
    interpolate() { return value; },
  };
  return {
    setValueCalls,
    value,
    module: {
      Value: function () { return value; },
      timing: () => ({ start() {}, stop() {} }),
      View: "Animated.View",
    },
  };
}

function renderBar({ onSeek }) {
  const animated = createAnimatedMock();
  const load = createLoader({
    react: React,
    "react-native": {
      View: "View", Text: "Text",
      Animated: animated.module, Easing: { linear: v => v },
      StyleSheet: { create: v => v, hairlineWidth: 1, absoluteFill: {} },
    },
    "@/stores/themeStore": {
      useThemeStore: selector => selector({ mode: "light", systemTheme: "light", accentColor: "green" }),
      getResolvedTheme: () => "light",
      getThemePalette: () => palette,
    },
    "@/services/themePaletteModel": { withAlpha: () => "#fff" },
    "@/services/logger": { logger: { warn: (...args) => logs.push(args), error() {}, info() {} } },
  });
  const logs = [];
  const { ProgressBar } = load(path.join(mobileRoot, "src/components/ProgressBar.tsx"));
  let tree;
  act(() => {
    tree = create(React.createElement(ProgressBar, {
      position: 30, duration: 100, trackKey: "t1", onSeek,
    }));
  });
  // onLayout 提供轨道宽度，使 canSeek 成立
  const container = tree.root.findAll(node => typeof node.props.onLayout === "function")[0];
  act(() => container.props.onLayout({ nativeEvent: { layout: { width: 200 } } }));
  return { tree, animated, logs: () => logs };
}

function fireAccessibilitySeek(tree, actionName) {
  const node = tree.root.find(item => item.props.onAccessibilityAction !== undefined);
  assert.ok(node, "ProgressBar 必须声明 onAccessibilityAction");
  act(() => node.props.onAccessibilityAction({ nativeEvent: { actionName } }));
}

test("无障碍 seek 失败：回滚动画值并记录日志，不产生未处理拒绝", async () => {
  const failure = new Error("seek failed");
  let rejectSeek;
  const onSeek = () => new Promise((_, reject) => { rejectSeek = reject; });
  const { tree, animated, logs } = renderBar({ onSeek });
  fireAccessibilitySeek(tree, "increment");
  await act(async () => { rejectSeek(failure); await Promise.resolve(); await Promise.resolve(); });
  assert.ok(logs().length > 0, "失败必须写日志");
  assert.ok(logs()[0][0].includes("ProgressBar"), "日志应来自 ProgressBar");
  assert.ok(animated.setValueCalls.length > 0, "失败后应回滚动画值");
  await act(async () => tree.unmount());
});

test("无障碍 seek 成功：不回滚也不写日志", async () => {
  let resolveSeek;
  const onSeek = () => new Promise(resolve => { resolveSeek = resolve; });
  const { tree, animated, logs } = renderBar({ onSeek });
  fireAccessibilitySeek(tree, "increment");
  await act(async () => { resolveSeek(); await Promise.resolve(); });
  assert.equal(logs().length, 0);
  assert.equal(animated.setValueCalls.length, 0, "成功不应回滚动画值");
  await act(async () => tree.unmount());
});

test("无障碍 seek 目标值正确（increment +5 / decrement -5，并做边界钳制）", async () => {
  const seeks = [];
  const onSeek = target => { seeks.push(target); return Promise.resolve(); };
  const { tree } = renderBar({ onSeek });
  fireAccessibilitySeek(tree, "increment");
  fireAccessibilitySeek(tree, "decrement");
  assert.deepEqual(seeks, [35, 25]);
  await act(async () => tree.unmount());
});
