import { NativeModules, Platform } from "react-native";

interface WebLoginNativeModule {
  readCookie(url: string): Promise<string | null>;
  clearCookie?(url: string): Promise<number>;
}

const nativeModule = NativeModules.WebLoginModule as WebLoginNativeModule | undefined;

/** 网页登录页所在的网易云域名：读取与清除 Cookie 都只针对它。 */
const NETEASE_LOGIN_URLS = ["https://music.163.com", "http://music.163.com"] as const;

/** 读取内置网页登录后 WebView CookieManager 里的网易云登录 Cookie。 */
export async function readNeteaseWebLoginCookie(): Promise<string | null> {
  if (Platform.OS !== "android") return null;
  if (!nativeModule?.readCookie) {
    throw new Error("网页登录模块不可用，请安装包含 WebLoginModule 的新版应用");
  }
  for (const url of NETEASE_LOGIN_URLS) {
    const cookie = await nativeModule.readCookie(url);
    if (cookie && /(?:^|;\s*)MUSIC_U=/.test(cookie)) return cookie;
  }
  return null;
}

/**
 * 清除内置 WebView 里网易云的 Cookie。
 *
 * 退出账号必须调用：只删安全存储与 AsyncStorage 里的 Cookie 不够，CookieManager 仍持有
 * MUSIC_U，下次打开网页登录弹层时轮询会读到它并静默重新登录。
 * 旧版 APK 没有 clearCookie，此时返回 false，调用方据此提示用户重新登录。
 */
export async function clearNeteaseWebLoginCookie(): Promise<boolean> {
  if (Platform.OS !== "android") return true;
  if (!nativeModule?.clearCookie) return false;
  for (const url of NETEASE_LOGIN_URLS) {
    await nativeModule.clearCookie(url);
  }
  return true;
}
