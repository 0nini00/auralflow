/**
 * 自定义音源桥宿主（移动端 Android）。
 *
 * 优先使用基于 androidx.javascriptengine 的独立 V8 沙箱原生模块（LxJsEngine）：
 * 不依赖 View 树与渲染线程，避免 Android 锁屏/后台对不可见 WebView 的 JS 节流。
 * 在不支持 JavaScriptSandbox 的老旧设备或原生引擎启动失败时，自动回退至 1px 隐藏 WebView。
 *
 * 用法：<LxBridgeHost/> 挂在 App 根部一次；业务侧经 waitForBridge() 等就绪、
 * sendToWebView() 发消息、setLxBridgeHandlers() 注册回调。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { NativeEventEmitter, NativeModules, Platform, StyleSheet, View } from "react-native";
import WebView, { type WebViewMessageEvent } from "react-native-webview";
import { logger } from "@/services/logger";

/** 桥入站消息（字段见 lx_bridge/index.html 与 sandbox-entry.js 协议注释） */
export interface LxBridgeInbound {
  type: "ready" | "inited" | "updateAlert" | "error" | "http" | "request-response";
  rid?: string;
  sources?: unknown;
  updateAlert?: unknown;
  alert?: unknown;
  message?: string;
  id?: string;
  ownerId?: string;
  reusable?: boolean;
  url?: string;
  options?: Record<string, unknown>;
  result?: unknown;
  error?: string;
}

interface LxJsEngineNativeModule {
  isSupported(): Promise<boolean>;
  start(): Promise<boolean>;
  postMessage(json: string): void;
  stop(): void;
  addListener(eventName: string): void;
  removeListeners(count: number): void;
}

type BridgeMode = "probing" | "native" | "webview";

type BridgeHandlers = {
  onMessage: (msg: LxBridgeInbound) => void;
  onError: (message: string) => void;
};

let handlers: BridgeHandlers = {
  onMessage: () => undefined,
  onError: () => undefined,
};

let activeMode: BridgeMode = "probing";
let webviewRef: WebView<unknown> | null = null;
let bridgeReady = false;
let readyWaiters: Array<() => void> = [];

function getNativeEngine(): LxJsEngineNativeModule | null {
  if (Platform.OS !== "android") return null;
  const mod = NativeModules?.LxJsEngine as LxJsEngineNativeModule | undefined;
  if (!mod || typeof mod.isSupported !== "function" || typeof mod.start !== "function") {
    return null;
  }
  return mod;
}

function markBridgeReady(): void {
  if (bridgeReady) return;
  bridgeReady = true;
  const waiters = readyWaiters;
  readyWaiters = [];
  for (const w of waiters) w();
}

function handleInboundRaw(raw: string): void {
  let parsed: LxBridgeInbound | null = null;
  try {
    parsed = JSON.parse(raw) as LxBridgeInbound;
  } catch {
    return;
  }
  if (!parsed || typeof parsed !== "object") return;
  if (parsed.type === "ready") {
    markBridgeReady();
    return;
  }
  handlers.onMessage(parsed);
}

export function setLxBridgeHandlers(next: Partial<BridgeHandlers>): void {
  handlers = { ...handlers, ...next };
}

/** 等待桥就绪（ready 消息）；超时抛错 */
export function waitForBridge(timeoutMs = 12_000): Promise<void> {
  if (bridgeReady) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      readyWaiters = readyWaiters.filter((w) => w !== wrapped);
      reject(new Error("自定义音源桥加载超时"));
    }, timeoutMs);
    const wrapped = () => {
      clearTimeout(timer);
      resolve();
    };
    readyWaiters.push(wrapped);
  });
}

/** RN→桥：优先走原生 V8 沙箱引擎，回退时经 WebView injectJavaScript 派发 */
export function sendToWebView(msg: Record<string, unknown>): void {
  if (!bridgeReady) {
    logger.warn("[lx-bridge] 桥未就绪，丢弃消息", { type: msg.type, mode: activeMode });
    return;
  }
  if (activeMode === "native") {
    const nativeEngine = getNativeEngine();
    if (nativeEngine) {
      nativeEngine.postMessage(JSON.stringify(msg));
      return;
    }
  }
  if (!webviewRef) {
    logger.warn("[lx-bridge] WebView 桥未挂载，丢弃消息", { type: msg.type });
    return;
  }
  const json = JSON.stringify(JSON.stringify(msg));
  webviewRef.injectJavaScript(
    `try{window.dispatchEvent(new MessageEvent('message',{data:${json}}));}catch(e){};true;`,
  );
}

/**
 * 桥宿主组件：App 根部挂载一次。
 * 优先启动原生 V8 沙箱（不渲染 WebView）；仅在不支持或启动失败时挂载 1px 隐藏 WebView。
 */
export function LxBridgeHost(): React.ReactElement | null {
  const ref = useRef<WebView<unknown> | null>(null);
  const [mode, setMode] = useState<BridgeMode>(() => (Platform.OS === "android" ? "probing" : "webview"));

  useEffect(() => {
    if (Platform.OS !== "android") return;
    let cancelled = false;
    const nativeEngine = getNativeEngine();

    if (!nativeEngine) {
      activeMode = "webview";
      setMode("webview");
      return;
    }

    const emitter = new NativeEventEmitter(nativeEngine);
    const msgSub = emitter.addListener("LxJsEngineMessage", (raw: string) => {
      handleInboundRaw(raw);
    });
    const errSub = emitter.addListener("LxJsEngineError", (message: string) => {
      logger.warn("[lx-bridge] 原生 V8 沙箱异常退出，准备回退 WebView", { message });
      bridgeReady = false;
      handlers.onError(message || "自定义音源 V8 沙箱进程已退出");
      if (!cancelled) {
        activeMode = "webview";
        setMode("webview");
      }
    });

    void (async () => {
      try {
        const supported = await nativeEngine.isSupported();
        if (cancelled) return;
        if (!supported) {
          logger.info("[lx-bridge] 设备不支持 JavaScriptSandbox，回退隐藏 WebView");
          activeMode = "webview";
          setMode("webview");
          return;
        }
        activeMode = "native";
        setMode("native");
        await nativeEngine.start();
        if (cancelled) return;
        markBridgeReady();
        logger.info("[lx-bridge] 原生 V8 沙箱引擎已就绪");
      } catch (error) {
        if (cancelled) return;
        logger.warn("[lx-bridge] 原生 V8 沙箱启动失败，回退隐藏 WebView", {
          error: error instanceof Error ? error.message : String(error),
        });
        bridgeReady = false;
        activeMode = "webview";
        setMode("webview");
      }
    })();

    return () => {
      cancelled = true;
      msgSub.remove();
      errSub.remove();
      bridgeReady = false;
      activeMode = "probing";
      nativeEngine.stop();
    };
  }, []);

  useEffect(() => {
    if (mode !== "webview") {
      webviewRef = null;
      return;
    }
    webviewRef = ref.current;
    return () => {
      webviewRef = null;
      bridgeReady = false;
    };
  }, [mode]);

  const handleMessage = useCallback((event: WebViewMessageEvent) => {
    handleInboundRaw(event.nativeEvent.data);
  }, []);

  const handleError = useCallback((e: { nativeEvent: { description?: string } }) => {
    handlers.onError(e.nativeEvent?.description ?? "WebView 桥加载失败");
  }, []);

  if (Platform.OS !== "android" || mode !== "webview") return null;
  return (
    <View style={styles.host} pointerEvents="none">
      <WebView
        ref={ref}
        source={{ uri: "file:///android_asset/lx_bridge/index.html" }}
        style={styles.webview}
        javaScriptEnabled
        originWhitelist={["*"]}
        mixedContentMode="always"
        allowFileAccessFromFileURLs
        onMessage={handleMessage}
        onError={handleError}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  host: { position: "absolute", top: 0, left: 0, width: 1, height: 1, opacity: 0 },
  webview: { width: 1, height: 1, opacity: 0 },
});
