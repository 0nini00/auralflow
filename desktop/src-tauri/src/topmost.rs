//! 窗口置顶（always-on-top）的 Win32 强化
//!
//! ## 为什么不能只用 `WebviewWindow::set_always_on_top`
//!
//! tao 把 ALWAYS_ON_TOP 记在 `WindowState::window_flags` 里，`set_window_flags`
//! 只有在**标志位真的变化**时才落到系统调用上 —— `window_state.rs::apply_diff`
//! 开头就是 `if diff == WindowFlags::empty() { return; }`。所以对一个已经置顶的
//! 窗口再调 `set_always_on_top(true)` 是彻底的空操作。桌面歌词里旧版「每 1.5s
//! 重申一次置顶」的巡检循环因此从来没重申过任何东西，只在窗口**首次**置顶时
//! 起过作用。
//!
//! 而 Windows 的 z 序里，同属 topmost 层（`WS_EX_TOPMOST`）的窗口按激活先后排队：
//! 后激活的 topmost 窗口压在上面。无边框全屏又把自己设成置顶的游戏（以及部分
//! 启动器/录屏工具）就落在这一层，激活一次就压住歌词 —— 空操作救不回来，
//! 必须真的把窗口重新插到 topmost 层顶部。这就是 [`raise_topmost`]。
//!
//! ## 两段式重申：前台事件钩子 + 巡检状态机
//!
//! 1. **即时响应（0ms）**：在 Windows 主线程挂 `SetWinEventHook(EVENT_SYSTEM_FOREGROUND)`
//!    （带 `WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS`）。只要前台切到任意外部
//!    窗口，回调函数不经 Tauri 通道、直接用原子缓存的 `HWND` 调 `SetWindowPos(HWND_TOPMOST)`
//!    把可见歌词窗插回顶层。
//! 2. **稳态兜底（400ms 观察 + 2s 心跳）**：部分游戏会在获得前台之后的 `WM_ACTIVATEAPP`
//!    或下一帧再次重申自己的 topmost，或周期性自抢置顶。[`TopmostWatchState`] 跟踪真实
//!    前台句柄（区分「浏览器 → 游戏」这类外部窗口间切换）以及「暂停隐藏 → 恢复显示」，
//!    在切换后补一次重申，并按 2s 心跳保底。本进程在前台时跳过，避免压住主窗右键菜单。
//!
//! ## 真独占全屏：系统边界
//!
//! 真正绕过 DWM 桌面合成器直接输出画面的独占全屏游戏（常见于旧版 D3D9/D3D11
//! 勾选了「禁用全屏优化」或 OpenGL/Vulkan 独占模式），任何普通窗口（哪怕是 topmost）
//! 都不会被合成上去 —— 能压在上面的只有注入游戏渲染管线的覆盖层（Discord / Steam /
//! NVIDIA 那一类）。（Win10/11 常规的无边框全屏与 Flip Model 在有 topmost 透明窗覆盖时
//! 会由 DWM 正常合成或走 MPO，可以被歌词盖住。）
//!
//! [`is_topmost_blocked`] 只认 `QUNS_RUNNING_D3D_FULL_SCREEN`（不再把会误命中无边框游戏、
//! 全屏视频与 NVIDIA 覆盖层的 `QUNS_BUSY` 算进来），并保留短时宽限期，让单屏用户从
//! 真独占全屏游戏切回设置页时仍能看到提示。

use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, WebviewWindow};

/// 单屏用户从真独占全屏游戏 Alt-Tab 回设置页时，前台已不再是游戏；保留最近一次命中
/// `QUNS_RUNNING_D3D_FULL_SCREEN` 的短时记忆，避免提示一回到设置页就瞬间消失。
const EXCLUSIVE_FULLSCREEN_GRACE: Duration = Duration::from_secs(30);

static LAST_EXCLUSIVE_FULLSCREEN_AT: Mutex<Option<Instant>> = Mutex::new(None);

/// 当前前台窗口的身份快照。
///
/// 保留外部窗口句柄而不只返回 `bool`：巡检需要区分「从 A 外部窗口切到 B 外部窗口」
/// （例如浏览器 → 游戏），只记 `is_ours` 会把外部间切换误判为“前台没变”，白等 2s 心跳。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ForegroundWindow {
    /// 取不到前台窗口（例如刚点桌面空白处、Alt-Tab 过渡瞬间）。
    None,
    /// 前台窗口属于本进程（主窗/设置页/右键菜单等）。
    Ours,
    /// 前台窗口属于外部进程，携带句柄值用于区分窗口切换。
    External(usize),
}

/// 置顶巡检决策状态机（纯逻辑，不依赖真实窗口句柄，便于单测验证边界）。
#[derive(Debug)]
pub struct TopmostWatchState {
    last_foreground: Option<ForegroundWindow>,
    last_visible: Option<bool>,
    last_raise: Option<Instant>,
    heartbeat: Duration,
}

impl TopmostWatchState {
    pub fn new(heartbeat: Duration) -> Self {
        Self {
            last_foreground: None,
            last_visible: None,
            last_raise: None,
            heartbeat,
        }
    }

    /// 决定这一轮巡检是否需要重申置顶。
    pub fn should_raise(
        &mut self,
        foreground: ForegroundWindow,
        visible: bool,
        now: Instant,
    ) -> bool {
        let was_visible = self.last_visible;
        self.last_visible = Some(visible);

        let prev_foreground = self.last_foreground;
        self.last_foreground = Some(foreground);

        // 暂停隐藏等不可见状态下不去动窗口 Z 序；等重新可见那一刻立刻重申。
        if !visible {
            return false;
        }

        // 本进程（主窗/设置页/右键菜单）在前台时跳过，避免把歌词压到主窗右键菜单上。
        if foreground == ForegroundWindow::Ours {
            return false;
        }

        let became_visible = was_visible == Some(false);
        let foreground_changed = prev_foreground != Some(foreground);
        let heartbeat_due = self
            .last_raise
            .map(|at| now.saturating_duration_since(at) >= self.heartbeat)
            .unwrap_or(true);

        if became_visible || foreground_changed || heartbeat_due {
            self.last_raise = Some(now);
            true
        } else {
            false
        }
    }
}

/// 把窗口重新插入 topmost 层顶部。
///
/// `SWP_NOACTIVATE`：不抢焦点（歌词窗本来 `focusable(false)`，抢焦点会打断游戏输入）；
/// `SWP_NOMOVE | SWP_NOSIZE`：不动几何，位置/尺寸仍归 `set_size` / 拖动逻辑管；
/// `SWP_NOOWNERZORDER`：不去动 owner 的层序，避免连带影响主窗；
/// `SWP_ASYNCWINDOWPOS`：调用方可能不在窗口所在线程上，交给系统排进目标线程队列
/// （同一线程调用时系统会直接同步执行，tao 自己重申置顶时也是这么做的）。
///
/// 失败只记日志：置顶巡检会周期运行，写不进日志的失败不该刷屏，更不能打断播放。
pub fn raise_topmost(window: &WebviewWindow) {
    #[cfg(windows)]
    {
        match window.hwnd() {
            Ok(hwnd) => raise_raw_hwnd(hwnd.0 as usize),
            Err(err) => {
                tauri_plugin_log::log::warn!("[topmost] 取窗口句柄失败，跳过置顶重申: {}", err);
            }
        }
    }

    // 非 Windows 没有这个问题：GTK/AppKit 的 above 语义不受「同样置顶的窗口
    // 按激活先后排队」影响，沿用 tao 的接口就够（也是唯一可用的一条路）。
    #[cfg(not(windows))]
    if let Err(err) = window.set_always_on_top(true) {
        tauri_plugin_log::log::warn!("[topmost] 重申窗口置顶失败: {}", err);
    }
}

/// 置顶开着时把窗口插到 topmost 层顶部；关着时什么都不做（保留 `set_always_on_top(false)`
/// 已经把 `WS_EX_TOPMOST` 摘掉的结果）。单独抽出这一层只为让调用点不带分支。
pub fn raise_if_pinned(window: &WebviewWindow, pinned: bool) {
    if pinned {
        raise_topmost(window);
    }
}

/// 读取当前前台窗口快照。
pub fn current_foreground() -> ForegroundWindow {
    #[cfg(windows)]
    {
        use windows::Win32::UI::WindowsAndMessaging::{
            GetForegroundWindow, GetWindowThreadProcessId,
        };

        let hwnd = unsafe { GetForegroundWindow() };
        if hwnd.0.is_null() {
            return ForegroundWindow::None;
        }
        let mut pid = 0u32;
        unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
        // pid 取不到（0）按外部处理：宁可多插一次，也别把真正的前台让给别人。
        if pid != 0 && pid == std::process::id() {
            ForegroundWindow::Ours
        } else {
            ForegroundWindow::External(hwnd.0 as usize)
        }
    }

    #[cfg(not(windows))]
    ForegroundWindow::None
}

/// 当前前台是否处于真「独占全屏」（D3D 独占全屏）——这种状态下任何普通窗口都压不上去。
///
/// 只认 `QUNS_RUNNING_D3D_FULL_SCREEN`，查询失败按「未受限」处理
/// （宁可不提示，也不要给一个假的限制说明）。
pub fn foreground_blocks_overlay() -> bool {
    #[cfg(windows)]
    {
        use windows::Win32::UI::Shell::SHQueryUserNotificationState;

        match unsafe { SHQueryUserNotificationState() } {
            Ok(state) => blocks_overlay_for_notification_state(state),
            Err(_) => false,
        }
    }

    #[cfg(not(windows))]
    false
}

/// 供置顶巡检在外部窗口位于前台时采样：命中真独占全屏就刷新最近命中时间戳。
pub fn record_exclusive_fullscreen_probe() {
    if foreground_blocks_overlay() {
        record_exclusive_fullscreen_at(Instant::now());
    }
}

/// 取消置顶或关闭歌词窗时清掉历史记录，避免重新开启后还残留旧提示。
pub fn clear_exclusive_fullscreen_record() {
    if let Ok(mut slot) = LAST_EXCLUSIVE_FULLSCREEN_AT.lock() {
        *slot = None;
    }
}

/// 设置页查询入口：当前正处于真独占全屏，或刚从真独占全屏切回（宽限期内）。
pub fn is_topmost_blocked() -> bool {
    let now = Instant::now();
    let currently_blocked = foreground_blocks_overlay();
    if currently_blocked {
        record_exclusive_fullscreen_at(now);
        return true;
    }
    let last_blocked = LAST_EXCLUSIVE_FULLSCREEN_AT
        .lock()
        .ok()
        .and_then(|slot| *slot);
    is_topmost_blocked_with_grace(false, last_blocked, now, EXCLUSIVE_FULLSCREEN_GRACE)
}

fn record_exclusive_fullscreen_at(now: Instant) {
    if let Ok(mut slot) = LAST_EXCLUSIVE_FULLSCREEN_AT.lock() {
        *slot = Some(now);
    }
}

fn is_topmost_blocked_with_grace(
    currently_blocked: bool,
    last_blocked: Option<Instant>,
    now: Instant,
    grace: Duration,
) -> bool {
    if currently_blocked {
        return true;
    }
    last_blocked
        .map(|at| now.saturating_duration_since(at) < grace)
        .unwrap_or(false)
}

/// 登记歌词主窗句柄，供 Windows 前台切换钩子零延迟重申置顶（无锁读取，不会在主线程死锁）。
pub fn set_lyric_hook_hwnd(window: Option<&WebviewWindow>) {
    #[cfg(windows)]
    win_hook::set_lyric_hwnd(window);
    #[cfg(not(windows))]
    let _ = window;
}

/// 登记解锁按钮窗口句柄，供 Windows 前台切换钩子零延迟重申置顶。
pub fn set_unlock_hook_hwnd(window: Option<&WebviewWindow>) {
    #[cfg(windows)]
    win_hook::set_unlock_hwnd(window);
    #[cfg(not(windows))]
    let _ = window;
}

/// 启用外部前台切换钩子（仅 Windows 生效）。
pub fn enable_foreground_hook(app: &AppHandle) {
    #[cfg(windows)]
    win_hook::set_enabled(app, true);
    #[cfg(not(windows))]
    let _ = app;
}

/// 停用外部前台切换钩子并清空已登记句柄（仅 Windows 生效）。
pub fn disable_foreground_hook(app: &AppHandle) {
    #[cfg(windows)]
    win_hook::set_enabled(app, false);
    #[cfg(not(windows))]
    let _ = app;
}

#[cfg(windows)]
fn raise_raw_hwnd(raw: usize) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        SetWindowPos, HWND_TOPMOST, SWP_ASYNCWINDOWPOS, SWP_NOACTIVATE, SWP_NOMOVE,
        SWP_NOOWNERZORDER, SWP_NOSIZE,
    };

    if raw == 0 {
        return;
    }
    let hwnd = HWND(raw as *mut core::ffi::c_void);
    let flags =
        SWP_ASYNCWINDOWPOS | SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER;
    if let Err(err) = unsafe { SetWindowPos(hwnd, Some(HWND_TOPMOST), 0, 0, 0, 0, flags) } {
        tauri_plugin_log::log::warn!("[topmost] 重申窗口置顶失败: {}", err);
    }
}

/// Windows 前台窗口切换钩子（`EVENT_SYSTEM_FOREGROUND`）。
///
/// 钩子必须安装在有 Win32 消息循环的主线程上，卸载也必须在同一线程。
/// 回调函数运行在主线程上，因此绝不能调用会经 Tauri 事件循环通道同步回主线程的
/// `WebviewWindow` getter（否则直接死锁），只读原子缓存的 `HWND` 并直接调 Win32 API。
#[cfg(windows)]
mod win_hook {
    use super::{current_foreground, raise_raw_hwnd, ForegroundWindow};
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use tauri::{AppHandle, WebviewWindow};
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::Accessibility::{SetWinEventHook, UnhookWinEvent, HWINEVENTHOOK};
    use windows::Win32::UI::WindowsAndMessaging::{
        GetWindowThreadProcessId, IsWindow, IsWindowVisible, EVENT_SYSTEM_FOREGROUND,
        WINEVENT_OUTOFCONTEXT, WINEVENT_SKIPOWNPROCESS,
    };

    static HOOK_WANTED: AtomicBool = AtomicBool::new(false);
    static HOOK_HANDLE: AtomicUsize = AtomicUsize::new(0);
    static LYRIC_HWND: AtomicUsize = AtomicUsize::new(0);
    static UNLOCK_HWND: AtomicUsize = AtomicUsize::new(0);

    pub(super) fn set_lyric_hwnd(window: Option<&WebviewWindow>) {
        LYRIC_HWND.store(extract_hwnd(window), Ordering::SeqCst);
    }

    pub(super) fn set_unlock_hwnd(window: Option<&WebviewWindow>) {
        UNLOCK_HWND.store(extract_hwnd(window), Ordering::SeqCst);
    }

    fn extract_hwnd(window: Option<&WebviewWindow>) -> usize {
        window
            .and_then(|w| w.hwnd().ok())
            .map(|hwnd| hwnd.0 as usize)
            .unwrap_or(0)
    }

    pub(super) fn set_enabled(app: &AppHandle, enabled: bool) {
        HOOK_WANTED.store(enabled, Ordering::SeqCst);
        if !enabled {
            LYRIC_HWND.store(0, Ordering::SeqCst);
            UNLOCK_HWND.store(0, Ordering::SeqCst);
        }
        if let Err(err) = app.run_on_main_thread(sync_hook_on_main_thread) {
            tauri_plugin_log::log::warn!(
                "[topmost] 调度前台窗口钩子同步失败（enabled={}）: {}",
                enabled,
                err
            );
        }
    }

    fn sync_hook_on_main_thread() {
        let wanted = HOOK_WANTED.load(Ordering::SeqCst);
        let current = HOOK_HANDLE.load(Ordering::SeqCst);
        if wanted && current == 0 {
            let hook = unsafe {
                SetWinEventHook(
                    EVENT_SYSTEM_FOREGROUND,
                    EVENT_SYSTEM_FOREGROUND,
                    None,
                    Some(foreground_win_event_proc),
                    0,
                    0,
                    WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS,
                )
            };
            if hook.is_invalid() {
                tauri_plugin_log::log::warn!("[topmost] 安装前台窗口监听钩子失败，将退回轮询兜底");
            } else {
                HOOK_HANDLE.store(hook.0 as usize, Ordering::SeqCst);
            }
        } else if !wanted && current != 0 {
            HOOK_HANDLE.store(0, Ordering::SeqCst);
            let _ = unsafe { UnhookWinEvent(HWINEVENTHOOK(current as *mut core::ffi::c_void)) };
        }
    }

    fn is_own_window(hwnd: HWND) -> bool {
        if hwnd.0.is_null() {
            return false;
        }
        let mut pid = 0u32;
        unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
        pid != 0 && pid == std::process::id()
    }

    fn raise_own_visible_hwnd(raw: usize) {
        if raw == 0 {
            return;
        }
        let hwnd = HWND(raw as *mut core::ffi::c_void);
        if !unsafe { IsWindow(Some(hwnd)).as_bool() } {
            return;
        }
        if !is_own_window(hwnd) {
            return;
        }
        if !unsafe { IsWindowVisible(hwnd).as_bool() } {
            return;
        }
        raise_raw_hwnd(raw);
    }

    unsafe extern "system" fn foreground_win_event_proc(
        _hook: HWINEVENTHOOK,
        event: u32,
        hwnd: HWND,
        _id_object: i32,
        _id_child: i32,
        _id_event_thread: u32,
        _event_time: u32,
    ) {
        if event != EVENT_SYSTEM_FOREGROUND || !HOOK_WANTED.load(Ordering::SeqCst) {
            return;
        }
        // 二次确认：既过滤本进程事件句柄，也避免事件排队期间前台已回到本进程（如右键菜单）。
        if is_own_window(hwnd) || matches!(current_foreground(), ForegroundWindow::Ours) {
            return;
        }
        raise_own_visible_hwnd(LYRIC_HWND.load(Ordering::SeqCst));
        raise_own_visible_hwnd(UNLOCK_HWND.load(Ordering::SeqCst));
    }
}

/// `QUERY_USER_NOTIFICATION_STATE` → 「无法覆盖」。
///
/// 单独抽成函数是为了能在没有前台窗口的测试里断言映射关系：
/// - 只有 `QUNS_RUNNING_D3D_FULL_SCREEN` 表示旧版 D3D 独占全屏绕过了桌面合成器；
/// - `QUNS_BUSY` 会命中无边框全屏游戏、浏览器 F11 / 全屏视频、甚至常驻的 NVIDIA
///   透明覆盖层，而这些场景都能正常显示置顶歌词，不能算成无法覆盖；
/// - `QUNS_PRESENTATION_MODE`（演示模式）只建议不弹通知，同样不阻止窗口覆盖。
#[cfg(windows)]
fn blocks_overlay_for_notification_state(
    state: windows::Win32::UI::Shell::QUERY_USER_NOTIFICATION_STATE,
) -> bool {
    use windows::Win32::UI::Shell::QUNS_RUNNING_D3D_FULL_SCREEN;

    state == QUNS_RUNNING_D3D_FULL_SCREEN
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn switching_between_external_windows_raises_immediately_without_waiting_for_heartbeat() {
        let mut watch = TopmostWatchState::new(Duration::from_millis(2000));
        let t0 = Instant::now();

        assert!(watch.should_raise(ForegroundWindow::External(0x1001), true, t0));
        // 同一个浏览器窗口保持前台：未到心跳不重复插队。
        assert!(!watch.should_raise(
            ForegroundWindow::External(0x1001),
            true,
            t0 + Duration::from_millis(400)
        ));
        // 从浏览器切进游戏（两个不同的外部 HWND）：下一 tick 立即重申，不等 2s 心跳。
        assert!(watch.should_raise(
            ForegroundWindow::External(0x2002),
            true,
            t0 + Duration::from_millis(800)
        ));
    }

    #[test]
    fn external_window_raises_again_when_heartbeat_expires() {
        let mut watch = TopmostWatchState::new(Duration::from_millis(2000));
        let t0 = Instant::now();

        assert!(watch.should_raise(ForegroundWindow::External(0x2002), true, t0));
        assert!(!watch.should_raise(
            ForegroundWindow::External(0x2002),
            true,
            t0 + Duration::from_millis(1600)
        ));
        assert!(watch.should_raise(
            ForegroundWindow::External(0x2002),
            true,
            t0 + Duration::from_millis(2000)
        ));
    }

    #[test]
    fn own_foreground_skips_raise_and_leaving_to_game_raises_immediately() {
        let mut watch = TopmostWatchState::new(Duration::from_millis(2000));
        let t0 = Instant::now();

        assert!(!watch.should_raise(ForegroundWindow::Ours, true, t0));
        assert!(!watch.should_raise(
            ForegroundWindow::Ours,
            true,
            t0 + Duration::from_millis(3000)
        ));
        assert!(watch.should_raise(
            ForegroundWindow::External(0x3003),
            true,
            t0 + Duration::from_millis(3400)
        ));
    }

    #[test]
    fn hidden_window_skips_raise_and_becoming_visible_raises_immediately() {
        let mut watch = TopmostWatchState::new(Duration::from_millis(2000));
        let t0 = Instant::now();

        assert!(watch.should_raise(ForegroundWindow::External(0x2002), true, t0));
        // 暂停时隐藏期间不重申。
        assert!(!watch.should_raise(
            ForegroundWindow::External(0x2002),
            false,
            t0 + Duration::from_millis(400)
        ));
        // 恢复播放重新可见：即使还在同一个游戏窗口且未满 2s 心跳，也要立即拉回顶层。
        assert!(watch.should_raise(
            ForegroundWindow::External(0x2002),
            true,
            t0 + Duration::from_millis(800)
        ));
    }

    #[test]
    fn unknown_foreground_does_not_spam_and_switching_to_external_raises() {
        let mut watch = TopmostWatchState::new(Duration::from_millis(2000));
        let t0 = Instant::now();

        assert!(watch.should_raise(ForegroundWindow::None, true, t0));
        assert!(!watch.should_raise(
            ForegroundWindow::None,
            true,
            t0 + Duration::from_millis(400)
        ));
        assert!(watch.should_raise(
            ForegroundWindow::External(0x4004),
            true,
            t0 + Duration::from_millis(800)
        ));
    }

    #[test]
    fn grace_window_keeps_blocked_status_after_single_monitor_alt_tab() {
        let grace = Duration::from_secs(30);
        let t0 = Instant::now();

        assert!(is_topmost_blocked_with_grace(true, None, t0, grace));
        assert!(is_topmost_blocked_with_grace(
            false,
            Some(t0),
            t0 + Duration::from_secs(15),
            grace
        ));
        assert!(!is_topmost_blocked_with_grace(
            false,
            Some(t0),
            t0 + Duration::from_secs(30),
            grace
        ));
        assert!(!is_topmost_blocked_with_grace(false, None, t0, grace));
    }

    #[cfg(windows)]
    #[test]
    fn only_d3d_exclusive_fullscreen_blocks_the_overlay() {
        use windows::Win32::UI::Shell::{QUNS_BUSY, QUNS_RUNNING_D3D_FULL_SCREEN};

        assert!(blocks_overlay_for_notification_state(
            QUNS_RUNNING_D3D_FULL_SCREEN
        ));
        assert!(
            !blocks_overlay_for_notification_state(QUNS_BUSY),
            "QUNS_BUSY 会命中无边框游戏、全屏视频与常驻透明覆盖层，不应误报为不可覆盖"
        );
    }

    #[cfg(windows)]
    #[test]
    fn ordinary_states_do_not_block_the_overlay() {
        use windows::Win32::UI::Shell::{
            QUNS_ACCEPTS_NOTIFICATIONS, QUNS_APP, QUNS_BUSY, QUNS_NOT_PRESENT,
            QUNS_PRESENTATION_MODE, QUNS_QUIET_TIME,
        };

        for state in [
            QUNS_ACCEPTS_NOTIFICATIONS,
            QUNS_APP,
            QUNS_BUSY,
            QUNS_NOT_PRESENT,
            QUNS_PRESENTATION_MODE,
            QUNS_QUIET_TIME,
        ] {
            assert!(
                !blocks_overlay_for_notification_state(state),
                "状态 {:?} 不该判定为无法覆盖",
                state
            );
        }
    }
}
