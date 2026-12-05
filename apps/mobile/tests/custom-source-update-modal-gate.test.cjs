// 已关闭过的音源更新弹窗在启动时不得闪现：AsyncStorage 读盘完成前不渲染 Modal。
const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { createLoader, mobileRequire, mobileRoot, deferred } = require("./helpers/loadTs.cjs");

const React = mobileRequire("react");
const { act, create } = mobileRequire("react-test-renderer");
global.IS_REACT_ACT_ENVIRONMENT = true;

const SOURCE = {
  name: "测试音源",
  version: "2.0",
  updateStatus: "available",
  updateLog: "修复若干问题",
  updateUrl: "https://example.com/source.js",
};
// 用真实模型生成关闭键，避免与实现的双份真相
const DISMISS_KEY = require("./helpers/loadTs.cjs").createLoader({})(
  "src/services/customSourceUpdateNoticeModel.ts",
).buildCustomSourceUpdateDismissKey(SOURCE);

function fixture(storage, { noticeKey = deferred() } = {}) {
  const storageCalls = [];
  const storeState = { sources: [SOURCE] };
  const load = createLoader({
    react: React,
    "react-native": {
      Modal: ({ visible, children, ...props }) => React.createElement("Modal", { visible, ...props }, children),
      View: "View", Text: "Text", ScrollView: "ScrollView", Linking: {},
      StyleSheet: { create: v => v, hairlineWidth: 1, absoluteFill: {} },
    },
    "@react-native-async-storage/async-storage": {
      getItem: key => { storageCalls.push(["get", key]); return noticeKey.promise; },
      setItem: async (key, value) => { storageCalls.push(["set", key, value]); },
    },
    "@/components/ActionButton": { ActionButton: props => React.createElement("ActionButton", props) },
    "@/stores/customSourceStore": { useCustomSourceStore: selector => selector(storeState) },
    "@/stores/themeStore": {
      useThemeStore: selector => selector({ mode: "light", systemTheme: "light", accentColor: "green" }),
      getResolvedTheme: () => "light",
      getThemePalette: () => new Proxy({}, { get: () => "#123456" }),
    },
    "@/services/logger": { logger: { warn: (...args) => storageCalls.push(["warn", ...args]), error() {}, info() {} } },
    "@/theme/sheetTokens": { sheet: { scrim: "#000" } },
    "@/theme/tokens": { radius: { sm: 4, md: 8, pill: 99 } },
  });
  const { CustomSourceUpdateModal } = load(path.join(mobileRoot, "src/components/CustomSourceUpdateModal.tsx"));
  let tree;
  act(() => { tree = create(React.createElement(CustomSourceUpdateModal)); });
  return { tree, storageCalls, noticeKey, modals: () => tree.root.findAllByType("Modal") };
}

test("读盘完成前不渲染弹窗，读回已关闭记录后弹窗不再出现", async () => {
  const gate = deferred();
  const h = fixture(null, { noticeKey: gate });
  assert.equal(h.modals().length, 0, "未读盘前不得渲染 Modal（否则已关闭过的弹窗会闪现）");
  await act(async () => { gate.resolve(JSON.stringify([DISMISS_KEY])); await h.noticeKey.promise; });
  assert.equal(h.modals().length, 0, "读回已关闭记录后弹窗不应出现");
  await act(async () => h.tree.unmount());
});

test("读盘失败时按空集合降级放行渲染，并保留告警日志", async () => {
  const gate = deferred();
  const h = fixture(null, { noticeKey: gate });
  assert.equal(h.modals().length, 0);
  await act(async () => { gate.reject(new Error("storage unavailable")); await Promise.resolve(); });
  assert.equal(h.modals().length, 1, "读盘失败必须放行渲染，弹窗不能永远被挡住");
  assert.ok(h.storageCalls.some(call => call[0] === "warn"), "读盘失败应记日志");
  await act(async () => h.tree.unmount());
});

test("未关闭过时读盘完成后弹窗正常显示", async () => {
  const gate = deferred();
  const h = fixture(null, { noticeKey: gate });
  await act(async () => { gate.resolve(JSON.stringify([])); await h.noticeKey.promise; });
  assert.equal(h.modals().length, 1);
  await act(async () => h.tree.unmount());
});
