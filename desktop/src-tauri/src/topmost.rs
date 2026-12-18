//! 窗口置顶（always-on-top）的 Win32 强化
//!
//! ## 为什么不能只用 `WebviewWindow::set_always_on_top`
//!
//! tao 把 ALWAYS_ON_TOP 记在 `WindowState::window_flags` 里，`set_window_flags`
//! 只有在**标志位真的变化**时才落到系统调用上 —— `window_state.rs::apply_diff`
//! 开头就是 `if diff == WindowFlags::empty() { return; }`。所以对一个已经置顶的
//! 窗口再调 `set_always_on_top(true)` 是彻底的空操作。桌面歌词里那个「每 1.5s
//! 重申一次置顶」的巡检循环因此从来没重申过任何东西，只在窗口**首次**置顶时
//! 起过作用。
//!
//! 而 Windows 的 z 序里，同属 topmost 层（`WS_EX_TOPMOST`）的窗口按激活先后排队：
//! 后激活的 topmost 窗口压在上面。无边框全屏又把自己设成置顶的游戏（以及部分
//! 启动器/录屏工具）就落在这一层，激活一次就压住歌词 —— 空操作救不回来，
//! 必须真的把窗口重新插到 topmost 层顶部。这就是 [`raise_topmost`]。
//!
//! ## 独占全屏：这里修不了的那一半
//!
//! 真正独占全屏（D3D 独占全屏 / DWM 独立翻转）的游戏会绕过桌面合成器直接出画，
//! 普通窗口（哪怕是 topmost）不会被合成上去 —— 能压在上面的只有注入进游戏进程、
//! 挂到自己 present 链上的覆盖层（Discord / Steam / NVIDIA 那一类）。这是系统
//! 边界而不是我们的 bug，[`foreground_blocks_overlay`] 负责把这个状态如实报出来，
//! 让界面能给出「把游戏改成无边框窗口模式」这个唯一可行的动作。

use tauri::WebviewWindow;

/// 把窗口重新插入 topmost 层顶部。
///
/// `SWP_NOACTIVATE`：不抢焦点（歌词窗本来 `focusable(false)`，抢焦点会打断游戏输入）；
/// `SWP_NOMOVE | SWP_NOSIZE`：不动几何，位置/尺寸仍归 `set_size` / 拖动逻辑管；
/// `SWP_NOOWNERZORDER`：不去动 owner 的层序，避免连带影响主窗；
/// `SWP_ASYNCWINDOWPOS`：调用方可能不在窗口所在线程上，交给系统排进目标线程队列
/// （tao 自己重申置顶时也是这么做的）。
///
/// 失败只记日志：置顶巡检每秒都在跑，写不进日志的失败也不该刷屏，更不能打断播放。
pub fn raise_topmost(window: &WebviewWindow) {
    #[cfg(windows)]
    {
        use windows::Win32::UI::WindowsAndMessaging::{
            SetWindowPos, HWND_TOPMOST, SWP_ASYNCWINDOWPOS, SWP_NOACTIVATE, SWP_NOMOVE,
            SWP_NOOWNERZORDER, SWP_NOSIZE,
        };

        let hwnd = match window.hwnd() {
            Ok(hwnd) => hwnd,
            Err(err) => {
                tauri_plugin_log::log::warn!("[topmost] 取窗口句柄失败，跳过置顶重申: {}", err);
                return;
            }
        };
        let flags =
            SWP_ASYNCWINDOWPOS | SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER;
        if let Err(err) = unsafe { SetWindowPos(hwnd, Some(HWND_TOPMOST), 0, 0, 0, 0, flags) } {
            tauri_plugin_log::log::warn!("[topmost] 重申窗口置顶失败: {}", err);
        }
    }

    // 非 Windows 没有这个问题：GTK/AppKit 的 above 语义不受「同样置顶的窗口
    // 按激活先后排队」影响，沿用 tao 的接口就够（也是唯一可用的一条路）。
    #[cfg(not(windows))]
    if let Err(err) = window.set_always_on_top(true) {
        tauri_plugin_log::log::warn!("[topmost] 重申窗口置顶失败: {}", err);
    }
}

/// 前台是否属于本进程。
///
/// 用来决定「要不要重申置顶」：我们自己（主窗/设置页/菜单）在前台时，歌词窗本来就是
/// topmost、已经压在上面，再插一次只会跑去抢别的 topmost 窗口的位置 —— 比如把歌词
/// 压到主窗右键菜单（系统菜单本身是 topmost 窗口）上面，看起来像菜单缺了一块。
pub fn foreground_is_ours() -> bool {
    #[cfg(windows)]
    {
        use windows::Win32::UI::WindowsAndMessaging::{
            GetForegroundWindow, GetWindowThreadProcessId,
        };

        let hwnd = unsafe { GetForegroundWindow() };
        if hwnd.0.is_null() {
            return false;
        }
        let mut pid = 0u32;
        unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
        // pid 取不到（0）按「不是我们」处理：宁可多插一次，也别把真正的前台让给别人。
        pid != 0 && pid == std::process::id()
    }

    #[cfg(not(windows))]
    false
}

/// 置顶开着时把窗口插到 topmost 层顶部；关着时什么都不做（保留 `set_always_on_top(false)`
/// 已经把 `WS_EX_TOPMOST` 摘掉的结果）。单独抽出这一层只为让调用点不带分支。
pub fn raise_if_pinned(window: &WebviewWindow, pinned: bool) {
    if pinned {
        raise_topmost(window);
    }
}

/// 前台是否处于「独占全屏 / DWM 独立翻转」——这种状态下任何普通窗口都压不上去。
///
/// 依据 `SHQueryUserNotificationState`：Windows 只有在**确实**有全屏程序独占输出时
/// 才返回 `QUNS_BUSY` / `QUNS_RUNNING_D3D_FULL_SCREEN`，普通最大化窗口不会命中，
/// 所以它不会把「浏览器全屏看视频」误判成不可覆盖。查询失败按「未受限」处理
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

/// `QUERY_USER_NOTIFICATION_STATE` → 「无法覆盖」。
///
/// 单独抽成函数是为了能在没有前台窗口的测试里断言映射关系；`QUNS_PRESENTATION_MODE`
/// （演示模式）刻意不算：那时窗口**能**画上去，只是系统建议别弹通知。
#[cfg(windows)]
fn blocks_overlay_for_notification_state(
    state: windows::Win32::UI::Shell::QUERY_USER_NOTIFICATION_STATE,
) -> bool {
    use windows::Win32::UI::Shell::{QUNS_BUSY, QUNS_RUNNING_D3D_FULL_SCREEN};

    state == QUNS_BUSY || state == QUNS_RUNNING_D3D_FULL_SCREEN
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use windows::Win32::UI::Shell::{
        QUNS_ACCEPTS_NOTIFICATIONS, QUNS_APP, QUNS_BUSY, QUNS_NOT_PRESENT, QUNS_PRESENTATION_MODE,
        QUNS_QUIET_TIME, QUNS_RUNNING_D3D_FULL_SCREEN,
    };

    #[test]
    fn d3d_fullscreen_and_busy_block_the_overlay() {
        assert!(blocks_overlay_for_notification_state(
            QUNS_RUNNING_D3D_FULL_SCREEN
        ));
        assert!(blocks_overlay_for_notification_state(QUNS_BUSY));
    }

    #[test]
    fn ordinary_states_do_not_block_the_overlay() {
        for state in [
            QUNS_ACCEPTS_NOTIFICATIONS,
            QUNS_APP,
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
