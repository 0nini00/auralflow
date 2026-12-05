package cn.chenle.auralflow.mobile;

import android.net.Uri;
import android.webkit.CookieManager;

import com.facebook.react.bridge.Promise;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReactMethod;

/** 读取内置网页登录后 WebView CookieManager 中的网易云 Cookie。 */
public class WebLoginModule extends ReactContextBaseJavaModule {
  private static final String MODULE_NAME = "WebLoginModule";

  public WebLoginModule(ReactApplicationContext reactContext) {
    super(reactContext);
  }

  @Override
  public String getName() {
    return MODULE_NAME;
  }

  /** 校验并返回网易云登录域名；其它域名一律拒绝，避免读写到无关站点的 Cookie。 */
  private static Uri requireNeteaseLoginUri(String url) {
    Uri uri = Uri.parse(url);
    String host = uri.getHost();
    if (!"https".equals(uri.getScheme()) && !"http".equals(uri.getScheme())) {
      throw new IllegalArgumentException("只支持 http(s) 地址");
    }
    if (host == null || !(host.equals("music.163.com") || host.endsWith(".music.163.com"))) {
      throw new IllegalArgumentException("只允许操作网易云登录域名的 Cookie");
    }
    return uri;
  }

  @ReactMethod
  public void readCookie(String url, Promise promise) {
    try {
      requireNeteaseLoginUri(url);
      CookieManager manager = CookieManager.getInstance();
      manager.flush();
      promise.resolve(manager.getCookie(url));
    } catch (Exception error) {
      promise.reject("WEB_LOGIN_COOKIE_FAILED", error.getMessage(), error);
    }
  }

  /**
   * 清除指定域名下网易云的 Cookie。
   *
   * 退出账号必须调用：安全存储与 AsyncStorage 里的 Cookie 被删掉后，WebView 的
   * CookieManager 仍持有 MUSIC_U，下次打开网页登录弹层时轮询会读到它并静默重新登录。
   * 过期时间置为 0 让 CookieManager 立刻丢弃该条目；flush 把变更落盘。
   */
  @ReactMethod
  public void clearCookie(String url, Promise promise) {
    try {
      Uri uri = requireNeteaseLoginUri(url);
      CookieManager manager = CookieManager.getInstance();
      String cookie = manager.getCookie(url);
      int cleared = 0;
      if (cookie != null) {
        for (String pair : cookie.split(";")) {
          String name = pair.split("=", 2)[0].trim();
          if (name.isEmpty()) continue;
          // 同名 Cookie 可能同时挂在多个路径下（/ 与 /api 等），逐个路径过期。
          for (String path : new String[] {uri.getPath(), "/", "/api", "/m"}) {
            if (path == null || path.isEmpty()) continue;
            String expiration = name + "=; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=0; Path=" + path;
            // host-only 与 Domain 条目在 CookieManager 里是两条独立记录：网易云常用
            // Domain=.music.163.com 写入 MUSIC_U，只过期 host-only 副本删不掉它。
            manager.setCookie(url, expiration);
            manager.setCookie(url, expiration + "; Domain=.music.163.com");
          }
          cleared += 1;
        }
      }
      manager.flush();
      promise.resolve(cleared);
    } catch (Exception error) {
      promise.reject("WEB_LOGIN_COOKIE_CLEAR_FAILED", error.getMessage(), error);
    }
  }
}
