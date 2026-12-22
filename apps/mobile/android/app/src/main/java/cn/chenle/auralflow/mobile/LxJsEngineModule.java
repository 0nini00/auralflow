package cn.chenle.auralflow.mobile;

import android.content.res.AssetManager;
import android.os.Build;
import android.util.Log;

import androidx.annotation.NonNull;
import androidx.javascriptengine.JavaScriptConsoleCallback;
import androidx.javascriptengine.JavaScriptIsolate;
import androidx.javascriptengine.JavaScriptSandbox;

import com.facebook.react.bridge.Promise;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReactMethod;
import com.facebook.react.modules.core.DeviceEventManagerModule;
import com.google.common.util.concurrent.ListenableFuture;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;

/**
 * 基于 androidx.javascriptengine (独立 V8 沙箱进程) 的自定义音源桥。
 *
 * 与 1px 隐藏 WebView 相比，不依赖 View 树与渲染线程，避免 Android 锁屏/后台
 * 对不可见 WebView 的 JS 线程节流；在不支持 JavaScriptSandbox 的老旧设备上，
 * isSupported() 返回 false，JS 侧自动回退至隐藏 WebView 桥。
 */
public class LxJsEngineModule extends ReactContextBaseJavaModule {
  private static final String TAG = "LxJsEngineModule";
  private static final String EVENT_MESSAGE = "LxJsEngineMessage";
  private static final String EVENT_ERROR = "LxJsEngineError";

  private static final String MSG_PREFIX = "__LX_BRIDGE_MSG__";
  private static final String TIMER_SET_PREFIX = "__LX_BRIDGE_TIMER_SET__";
  private static final String TIMER_CLEAR_PREFIX = "__LX_BRIDGE_TIMER_CLEAR__";

  private final ReactApplicationContext reactContext;
  private final ExecutorService executor = Executors.newSingleThreadExecutor();
  private final ScheduledExecutorService scheduler = Executors.newSingleThreadScheduledExecutor();
  private final Map<Integer, ScheduledFuture<?>> timers = new ConcurrentHashMap<>();

  private volatile JavaScriptSandbox sandbox;
  private volatile JavaScriptIsolate isolate;
  private volatile boolean started = false;

  public LxJsEngineModule(ReactApplicationContext reactContext) {
    super(reactContext);
    this.reactContext = reactContext;
  }

  @NonNull
  @Override
  public String getName() {
    return "LxJsEngine";
  }

  @ReactMethod
  public void addListener(String eventName) {
    // RN NativeEventEmitter required stub
  }

  @ReactMethod
  public void removeListeners(Integer count) {
    // RN NativeEventEmitter required stub
  }

  @ReactMethod
  public void isSupported(Promise promise) {
    try {
      boolean supported = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
          && JavaScriptSandbox.isSupported();
      promise.resolve(supported);
    } catch (Throwable t) {
      Log.w(TAG, "JavaScriptSandbox.isSupported() failed", t);
      promise.resolve(false);
    }
  }

  @ReactMethod
  public void start(Promise promise) {
    executor.execute(() -> {
      try {
        if (started && isolate != null) {
          promise.resolve(true);
          return;
        }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || !JavaScriptSandbox.isSupported()) {
          promise.reject("UNSUPPORTED", "当前设备不支持 JavaScriptSandbox");
          return;
        }

        ListenableFuture<JavaScriptSandbox> sandboxFuture =
            JavaScriptSandbox.createConnectedInstanceAsync(reactContext.getApplicationContext());
        JavaScriptSandbox sb = sandboxFuture.get(10, TimeUnit.SECONDS);
        JavaScriptIsolate iso = sb.createIsolate();

        iso.setConsoleCallback(executor, new JavaScriptConsoleCallback() {
          @Override
          public void onConsoleMessage(@NonNull ConsoleMessage message) {
            handleConsoleMessage(message.getMessage());
          }
        });

        iso.addOnTerminatedCallback(executor, terminationInfo -> {
          Log.w(TAG, "V8 isolate terminated: " + terminationInfo.getMessage());
          cleanupTimers();
          started = false;
          isolate = null;
          emitEvent(EVENT_ERROR, "自定义音源 V8 沙箱进程已退出");
        });

        // 为 UMD 依赖提供 window / self 别名
        iso.evaluateJavaScriptAsync("globalThis.window = globalThis; globalThis.self = globalThis;")
            .get(5, TimeUnit.SECONDS);

        // 按与 index.html 相同的顺序注入运行时资产
        String[] assets = new String[] {
            "lx_bridge/prepare-runtime.js",
            "lx_bridge/ses.umd.min.js",
            "lx_bridge/vendor.js",
            "lx_bridge/forge.min.js",
            "lx_bridge/sandbox-entry.js"
        };
        for (String assetPath : assets) {
          String code = readAssetText(assetPath);
          iso.evaluateJavaScriptAsync(code).get(10, TimeUnit.SECONDS);
        }

        this.sandbox = sb;
        this.isolate = iso;
        this.started = true;
        promise.resolve(true);
      } catch (Throwable t) {
        Log.e(TAG, "Failed to start LxJsEngine", t);
        shutdownInternal();
        promise.reject("START_FAILED", t.getMessage() != null ? t.getMessage() : t.toString(), t);
      }
    });
  }

  @ReactMethod
  public void postMessage(String json) {
    executor.execute(() -> {
      JavaScriptIsolate iso = this.isolate;
      if (iso == null || !started) {
        return;
      }
      try {
        String quoted = JSONObject.quote(json);
        iso.evaluateJavaScriptAsync("globalThis.__lxReceive(" + quoted + ");");
      } catch (Throwable t) {
        Log.w(TAG, "postMessage failed", t);
      }
    });
  }

  @ReactMethod
  public void stop() {
    executor.execute(this::shutdownInternal);
  }

  @Override
  public void invalidate() {
    super.invalidate();
    executor.execute(this::shutdownInternal);
  }

  private void handleConsoleMessage(String raw) {
    if (raw == null) return;
    if (raw.startsWith(MSG_PREFIX)) {
      String payload = raw.substring(MSG_PREFIX.length());
      emitEvent(EVENT_MESSAGE, payload);
      return;
    }
    if (raw.startsWith(TIMER_SET_PREFIX)) {
      try {
        JSONObject obj = new JSONObject(raw.substring(TIMER_SET_PREFIX.length()));
        int id = obj.getInt("id");
        long delay = Math.max(0L, obj.optLong("delay", 0L));
        boolean repeating = obj.optBoolean("repeating", false);
        Runnable task = () -> {
          if (!repeating) {
            timers.remove(id);
          }
          JavaScriptIsolate iso = this.isolate;
          if (iso != null && started) {
            iso.evaluateJavaScriptAsync("globalThis.__lxFireTimer(" + id + ");");
          }
        };
        ScheduledFuture<?> future = repeating
            ? scheduler.scheduleAtFixedRate(task, delay, Math.max(10L, delay), TimeUnit.MILLISECONDS)
            : scheduler.schedule(task, delay, TimeUnit.MILLISECONDS);
        timers.put(id, future);
      } catch (Throwable t) {
        Log.w(TAG, "Failed to schedule timer", t);
      }
      return;
    }
    if (raw.startsWith(TIMER_CLEAR_PREFIX)) {
      try {
        int id = Integer.parseInt(raw.substring(TIMER_CLEAR_PREFIX.length()).trim());
        ScheduledFuture<?> future = timers.remove(id);
        if (future != null) {
          future.cancel(false);
        }
      } catch (Throwable ignored) {
      }
    }
  }

  private void emitEvent(String eventName, String data) {
    if (!reactContext.hasActiveReactInstance()) return;
    try {
      reactContext
          .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter.class)
          .emit(eventName, data);
    } catch (Throwable t) {
      Log.w(TAG, "emitEvent failed: " + eventName, t);
    }
  }

  private String readAssetText(String path) throws IOException {
    AssetManager am = reactContext.getAssets();
    try (InputStream is = am.open(path);
         ByteArrayOutputStream out = new ByteArrayOutputStream()) {
      byte[] buf = new byte[8192];
      int n;
      while ((n = is.read(buf)) != -1) {
        out.write(buf, 0, n);
      }
      return out.toString(StandardCharsets.UTF_8.name());
    }
  }

  private void cleanupTimers() {
    for (ScheduledFuture<?> future : timers.values()) {
      future.cancel(false);
    }
    timers.clear();
  }

  private void shutdownInternal() {
    started = false;
    cleanupTimers();
    JavaScriptIsolate iso = this.isolate;
    this.isolate = null;
    if (iso != null) {
      try {
        iso.close();
      } catch (Throwable ignored) {
      }
    }
    JavaScriptSandbox sb = this.sandbox;
    this.sandbox = null;
    if (sb != null) {
      try {
        sb.close();
      } catch (Throwable ignored) {
      }
    }
  }
}
