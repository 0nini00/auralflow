/**
 * 账号服务需要的「清掉内置 WebView 里网易云 Cookie」能力。
 *
 * 平台实现（`webLoginService.ts`，依赖 react-native 与原生模块）由 app 启动时注入；
 * 这里只声明接口，账号服务不直接 import 平台模块——否则账号相关的纯逻辑测试
 * （不 mock react-native）会因为多出一条平台依赖而全部失败。
 */
export interface WebLoginCookieCleaner {
  clearNeteaseWebLoginCookie(): Promise<boolean>;
}

let cleaner: WebLoginCookieCleaner | null = null;

export function setWebLoginCookieCleaner(next: WebLoginCookieCleaner | null): void {
  cleaner = next;
}

/**
 * 清除内置 WebView 里网易云的 Cookie。
 *
 * 未注入实现时返回 false：退出账号的流程照常完成（安全存储与 AsyncStorage 里的 Cookie
 * 仍会被删掉），调用方据此提示「网页登录弹层可能自动登录回刚退出的账号」。
 */
export function clearNeteaseWebLoginCookie(): Promise<boolean> {
  return cleaner ? cleaner.clearNeteaseWebLoginCookie() : Promise.resolve(false);
}
