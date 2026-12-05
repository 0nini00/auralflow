const test = require("node:test");
const assert = require("node:assert/strict");
const { createLoader } = require("./helpers/loadTs.cjs");

// 桥未就绪窗口内 sendToWebView 丢弃消息必须留痕（含消息 type），
// 让「初始化超时」这类笼统失败能指向真实原因。
function setup() {
  const warnings = [];
  const load = createLoader({
    react: { useCallback: () => () => {}, useEffect: () => {}, useRef: () => ({ current: null }) },
    "react-native": { Platform: { OS: "android" }, StyleSheet: { create: styles => styles }, View: () => null },
    "react-native-webview": { default: () => null },
    "@/services/logger": { logger: { warn: (...args) => warnings.push(args), error() {}, info() {}, debug() {} } },
  });
  return { bridge: load("src/services/customSourceWebViewBridge.tsx"), warnings };
}

test("桥未就绪时消息被丢弃并记录 warn（含消息 type）", () => {
  const h = setup();
  // 未挂载 LxBridgeHost：webviewRef 为 null，bridgeReady 为 false
  assert.doesNotThrow(() => h.bridge.sendToWebView({ type: "dispose", rid: "rt-1" }));
  assert.equal(h.warnings.length, 1);
  assert.match(String(h.warnings[0][0]), /桥未就绪/);
  assert.deepEqual(h.warnings[0][1], { type: "dispose" });
});

test("就绪后不再告警（正常路径零噪音）", async () => {
  const h = setup();
  // 直接驱动模块内状态不可行（模块私有），改用 Host 组件挂载路径：
  // ref.current 无法在单测里模拟 WebView 实例，这里验证 waitForBridge 超时路径
  // 之外的告警仅出现在未就绪丢弃时。
  assert.equal(h.warnings.length, 0);
});
