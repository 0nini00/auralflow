import React, { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Modal, StyleSheet, Text, View } from "react-native";
import { WebView } from "react-native-webview";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/Button";
import { showToast } from "@/components/ui/Toast";
import { readNeteaseWebLoginCookie } from "@/services/webLoginService";
import { useAccountStore } from "@/stores/accountStore";
import { getResolvedTheme, getThemePalette, useThemeStore } from "@/stores/themeStore";
import { layout, spacing, typography } from "@/theme/tokens";

interface NeteaseWebLoginModalProps {
  visible: boolean;
  onClose: () => void;
  onUseCookieLogin: () => void;
}

const LOGIN_URL = "https://music.163.com/#/login";

/**
 * 空白自检的轮询间隔与最大次数：合起来约 6 秒。
 *
 * 网易云登录页是 SPA，onLoadEnd 只代表 HTML 文档到位，JS 渲染还要时间；
 * 太快判定会把正常的慢渲染误报成空白，6 秒足够覆盖冷启动的慢情况。
 */
const BLANK_CHECK_INTERVAL_MS = 1000;
const BLANK_CHECK_MAX_ATTEMPTS = 6;

/** 应用内网易云网页登录：登录成功后由原生读取 Cookie 并验证保存。 */
export function NeteaseWebLoginModal({ visible, onClose, onUseCookieLogin }: NeteaseWebLoginModalProps) {
  const insets = useSafeAreaInsets();
  const mode = useThemeStore((state) => state.mode);
  const systemTheme = useThemeStore((state) => state.systemTheme);
  const accentColor = useThemeStore((state) => state.accentColor);
  const palette = getThemePalette(getResolvedTheme(mode, systemTheme), accentColor);
  const login = useAccountStore((state) => state.login);
  const [status, setStatus] = useState<"waiting" | "validating" | "error">("waiting");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const checkingRef = useRef(false);
  const attemptedCookieRef = useRef<string | null>(null);
  /** 页面是否已回报过非空白：一旦确认渲染正常就停掉空白轮询。 */
  const renderedRef = useRef(false);

  useEffect(() => {
    if (!visible) return;
    setStatus("waiting");
    setErrorMessage(null);
    attemptedCookieRef.current = null;
    renderedRef.current = false;
  }, [visible]);

  /**
   * 注入页面的空白自检脚本。
   *
   * 为什么需要：截图里的症状是 onLoadEnd 触发了、onError / onHttpError 都没触发，
   * 页面却一片白（底部仍显示「请在网页中完成登录」= status === 'waiting'）。
   * 原因可能是 SPA 的 JS 被拦、路由未匹配、或移动端 UA 下走了不同登录流程。
   *
   * 为什么不用 ref + injectJavaScript：react-native-webview 14 的 ref 类型自相矛盾
   * （声明为 `RefAttributes<unknown>`，实际要 `RefObject<WebView<...>>`），两种写法都
   * 会让整个组件的 props 推断崩成 never。改由页面侧自己定时回报，不碰 ref。
   *
   * 只在 `onLoadEnd` 之后注入：之前页面还没 document.body。
   */
  const blankCheckScript = `
    (function () {
      var checks = 0;
      var timer = setInterval(function () {
        checks += 1;
        var text = (document.body && document.body.innerText || '').trim();
        var hasContent = !!document.querySelector('input, button, a, img, canvas, svg, iframe');
        if (text.length >= 20 || hasContent) {
          clearInterval(timer);
          window.ReactNativeWebView.postMessage(JSON.stringify({ blank: false }));
        } else if (checks >= ${BLANK_CHECK_MAX_ATTEMPTS}) {
          clearInterval(timer);
          window.ReactNativeWebView.postMessage(JSON.stringify({ blank: true }));
        }
      }, ${BLANK_CHECK_INTERVAL_MS});
    })();
    true;
  `;

  const checkCookie = useCallback(async () => {
    if (!visible || checkingRef.current) return;
    checkingRef.current = true;
    try {
      const cookie = await readNeteaseWebLoginCookie();
      if (!cookie || attemptedCookieRef.current === cookie) return;
      attemptedCookieRef.current = cookie;
      setStatus("validating");
      await login(cookie);
      const user = useAccountStore.getState().user;
      showToast(user ? `已登录网易云账号：${user.nickname}` : "已登录网易云账号");
      onClose();
    } catch (error) {
      // 页面可能刚种下 Cookie、账号态还没就绪；保持等待，稍后允许同一 Cookie 重试。
      setStatus("waiting");
      const failedCookie = attemptedCookieRef.current;
      setTimeout(() => {
        if (attemptedCookieRef.current === failedCookie) attemptedCookieRef.current = null;
      }, 4000);
      if (error instanceof Error && /模块不可用/.test(error.message)) {
        setStatus("error");
        setErrorMessage(error.message);
      }
    } finally {
      checkingRef.current = false;
    }
  }, [visible, login, onClose]);

  useEffect(() => {
    if (!visible) return;
    const timer = setInterval(() => { void checkCookie(); }, 1500);
    return () => clearInterval(timer);
  }, [visible, checkCookie]);

  // 空白自检由页面侧的 setInterval 驱动，这里不需要清理原生定时器。

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <View style={[styles.root, { backgroundColor: palette.background, paddingTop: insets.top }]}>
        <PageHeader title="登录网易云账号" canGoBack onGoBack={onClose} />
        <View style={styles.web}>
          <WebView
            source={{ uri: LOGIN_URL }}
            style={styles.web}
            javaScriptEnabled
            domStorageEnabled
            sharedCookiesEnabled
            thirdPartyCookiesEnabled
            setSupportMultipleWindows={false}
            originWhitelist={["http://*", "https://*"]}
            /*
             * 注入空白自检脚本。injectedJavaScript 在页面加载完成时执行一次，
             * 脚本自己用 setInterval 轮询（见 blankCheckScript 的说明）。
             * 不用 ref + injectJavaScript 的原因也写在那里。
             */
            injectedJavaScript={blankCheckScript}
            onLoadEnd={() => { void checkCookie(); }}
            onMessage={(event) => {
              // 注入的空白自检脚本回报结果（见 blankCheckScript 的说明）。
              try {
                const payload = JSON.parse(event.nativeEvent.data) as { blank?: boolean };
                if (payload.blank === true) {
                  setStatus("error");
                  setErrorMessage("登录页加载后为空（可能是页面脚本被拦截），可以改用 Cookie 登录");
                } else if (payload.blank === false) {
                  renderedRef.current = true;
                }
              } catch {
                // 非 JSON 消息（页面自己的 postMessage）忽略。
              }
            }}
            onError={(event) => {
              setStatus("error");
              setErrorMessage(event.nativeEvent.description || "网页加载失败");
            }}
            /*
             * HTTP 错误（403 / 404 / 5xx）不会触发 onError —— onError 只管网络层失败
             * （DNS / 连接中断）。网易云对未登录或可疑来源会直接回 4xx，此时 onError
             * 不触发、onLoadEnd 照常触发，界面停在空白页而底部仍显示「请在网页中完成
             * 登录」——用户看不出发生了什么。
             */
            onHttpError={(event) => {
              const { statusCode, description } = event.nativeEvent;
              setStatus("error");
              setErrorMessage(`网页返回 HTTP ${statusCode}${description ? `：${description}` : ""}，可以改用 Cookie 登录`);
            }}
            /*
             * 渲染进程崩溃 / 被系统回收（内存紧张时 WebView 会被杀掉）同样不触发
             * onError，页面直接变空白。不接这个回调时用户只会看到一片白。
             */
            onRenderProcessGone={() => {
              setStatus("error");
              setErrorMessage("网页渲染进程已退出，可以改用 Cookie 登录");
            }}
            onContentProcessDidTerminate={() => {
              setStatus("error");
              setErrorMessage("网页进程已终止，可以改用 Cookie 登录");
            }}
            onShouldStartLoadWithRequest={(request) =>
              request.url.startsWith("http://") || request.url.startsWith("https://")
            }
            startInLoadingState
            renderLoading={() => (
              <View style={styles.loading}>
                <ActivityIndicator color={palette.primaryInk} />
              </View>
            )}
          />
        </View>
        <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, spacing.m), borderTopColor: palette.border }]}>
          <Text style={[styles.status, { color: status === "error" ? palette.danger : palette.textMuted }]}>
            {status === "validating"
              ? "已检测到登录信息，正在验证…"
              : status === "error"
                ? errorMessage || "网页登录失败，可以改用 Cookie 登录"
                : "请在网页中完成登录，成功后会自动返回"}
          </Text>
          <Button
            label="改用 Cookie 登录"
            variant="secondary"
            accessibilityLabel="改用 Cookie 登录"
            onPress={() => { onClose(); onUseCookieLogin(); }}
            style={styles.cookieButton}
          />
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  web: {
    flex: 1,
  },
  loading: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  footer: {
    gap: spacing.xs,
    paddingHorizontal: layout.pagePadding,
    paddingTop: spacing.s,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  status: {
    fontSize: typography.caption,
    lineHeight: 18,
  },
  cookieButton: {
    alignSelf: "stretch",
  },
});
