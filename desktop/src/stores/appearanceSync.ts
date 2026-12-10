/**
 * 外观（强调色 / 主题）的主窗口 → 副窗口同步。
 *
 * 为什么需要它：强调色存在 themeStore 的 zustand `persist`（localStorage）里，**不在
 * Rust 设置里**，所以 `settings-changed` 事件带不了它。而每个 WebView 有自己独立的
 * localStorage——主窗口改强调色时，歌词窗的 `--af-accent-primary` 不会跟着变，表现为
 * 「桌面歌词颜色必须关闭再打开才更新」（重开时 applyInitialAppearance() 重新读盘）。
 *
 * 与 playerSync 的分工：playerSync 同步播放状态（快照 + 动作），本模块只同步外观，
 * 两者互不依赖。副窗口加载本模块**不得**引入 playerStore 等主窗口专属模块
 * （tests/window-dependency.test.ts 按导入边锁着）。
 *
 * 只同步「强调色 + 有效主题」两项：副窗口（歌词窗 / 迷你窗）只需要这两个来重写
 * documentElement 上的 CSS 变量；背景图、氛围光、渐变等只对主窗口有意义。
 */
import { emit, listen } from "@tauri-apps/api/event";

/** 跨 WebView 的外观变更事件。载荷只含两项 CSS 变量需要的值，不含任何凭证。 */
export const APPEARANCE_SYNC_EVENT = "auralflow-appearance-sync";

export interface AppearanceSyncPayload {
  accentColor: string;
  effectiveTheme: "light" | "dark";
}

/**
 * 主窗口在外观变化时调用。
 *
 * 走 Tauri 事件而非 BroadcastChannel：外观变更频率极低（用户手动选色），不需要
 * 双通道；Tauri 事件是全局广播，歌词窗 / 迷你窗 / 解锁窗都能收到，且不受
 * WebView 同源策略影响。
 */
export function broadcastAppearance(payload: AppearanceSyncPayload): void {
  void emit(APPEARANCE_SYNC_EVENT, payload).catch((error) => {
    // 不能静默：发不出去时副窗口会停在旧强调色，而症状从界面上看不出原因。
    console.error("[appearance-sync] 广播外观变更失败", error);
  });
}

/**
 * 副窗口在启动时调用一次，订阅主窗口的外观变更。
 *
 * 返回取消订阅函数；调用方通常不需要它（窗口生命周期与进程一致）。
 */
export function subscribeAppearance(
  handler: (payload: AppearanceSyncPayload) => void,
): () => void {
  let disposed = false;
  let unlisten: (() => void) | null = null;
  void listen<AppearanceSyncPayload>(APPEARANCE_SYNC_EVENT, (event) => {
    if (disposed) return;
    handler(event.payload);
  })
    .then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    })
    .catch((error) => {
      console.error("[appearance-sync] 订阅外观变更失败", error);
    });
  return () => {
    disposed = true;
    unlisten?.();
    unlisten = null;
  };
}
