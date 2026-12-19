//! 桌面歌词独立窗口
//!
//! 方案：复用 frontend dist，前端通过窗口 label `lyric` 路由到歌词视图。
//! 窗口属性：始终置顶（可切换）、无装饰、透明、不显示在任务栏、可拖动可调整大小。
//! 位置/尺寸/字号/置顶状态持久化到 AppSettings。

use crate::logging::ResultExt;
use serde_json::json;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tauri::{
    async_runtime::{spawn, JoinHandle},
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, PhysicalPosition, PhysicalSize,
    WebviewUrl, WebviewWindowBuilder, WindowEvent,
};

const LYRIC_LABEL: &str = "lyric";
const LYRIC_UNLOCK_LABEL: &str = "lyric-unlock";
/// 与 tauri.conf.json 主窗口 additionalBrowserArgs 逐字一致。
/// WebView2 要求同一用户数据目录的所有实例使用相同的浏览器附加参数，
/// 否则第二个 WebView2 环境（歌词窗/解锁按钮窗）会静默创建失败，
/// 表现为"点击桌面歌词无反应"。
/// 末尾三个开关关掉「被遮挡/后台」时的渲染节流：Chromium 对最小化或被完全遮挡的
/// 窗口会暂停渲染，恢复时可能只画出黑帧，要再操作一下才刷新。
pub(crate) const ADDITIONAL_BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,CalculateNativeWinOcclusion --disable-backgrounding-occluded-windows --disable-renderer-backgrounding --app-user-model-id=cn.chenle.auralflow";
const PERSIST_DEBOUNCE_MS: u64 = 300;
const DEFAULT_WIDTH: f64 = 380.0;
const DEFAULT_HEIGHT: f64 = 76.0;
const MIN_WIDTH: f64 = 280.0;
const MIN_HEIGHT: f64 = 44.0;
/// 恢复窗口尺寸时的上限——挡住旧版本保存的 900×150 之类异常值；
/// 同时也是「高度按字号自适应」的上限（4 行 × 52px 字号 + 译文 + 工具栏仍有余量）。
const MAX_RESTORE_WIDTH: f64 = 720.0;
const MAX_RESTORE_HEIGHT: f64 = 560.0;
const UNLOCK_WINDOW_SIZE: f64 = 46.0;
/// 置顶巡检里轮询真实前台句柄的间隔。Windows 主线程另有 `EVENT_SYSTEM_FOREGROUND`
/// 钩子在切换瞬间 0ms 拉起，这里作为「游戏获得前台后再自抢 topmost」的补救与兜底。
const TOPMOST_WATCH_MS: u64 = 400;
/// 前台一直是别的程序时的无条件重申间隔。有的全屏程序会自己反复重申置顶却不换
/// 前台，靠这个心跳把歌词重新插回 topmost 层顶部。
const TOPMOST_HEARTBEAT_MS: u64 = 2000;
// 锁定态下光标轮询间隔：在窗口内时临时解除穿透以支持 hover 工具栏
const LOCK_CURSOR_POLL_MS: u64 = 150;
const LOCK_TOKEN_SEQUENCE_MASK: u64 = 0xffff_ffff;

static ALWAYS_ON_TOP_LOOP_RUNNING: AtomicBool = AtomicBool::new(false);
/// 循环实例代号：clear 时递增，使旧任务醒来后能识别自己已被取代。
static ALWAYS_ON_TOP_LOOP_GENERATION: AtomicU64 = AtomicU64::new(0);
static LYRIC_LOCKED: AtomicBool = AtomicBool::new(false);
static LYRIC_LOCK_RUNTIME_KNOWN: AtomicBool = AtomicBool::new(false);
static LYRIC_CREATE_PENDING: AtomicBool = AtomicBool::new(false);
static LYRIC_LOCK_EPOCH: AtomicU64 = AtomicU64::new(0);
static LYRIC_WINDOW_EPOCH: AtomicU64 = AtomicU64::new(0);
static LYRIC_PENDING_LOCK_TOKEN: AtomicU64 = AtomicU64::new(0);
static LOCK_CURSOR_POLL_RUNNING: AtomicBool = AtomicBool::new(false);
/// 同 ALWAYS_ON_TOP_LOOP_GENERATION。
static LOCK_CURSOR_POLL_GENERATION: AtomicU64 = AtomicU64::new(0);
// 锁定态下当前是否“光标在窗口内”（false = 穿透中）
static LYRIC_CURSOR_INSIDE: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LyricWindowPlayerToggleResult {
    pub action: String,
    pub open: bool,
    pub locked: bool,
    pub message: String,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LyricWindowPlayerUnlockResult {
    pub unlocked: bool,
    pub open: bool,
    pub locked: bool,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LyricWindowState {
    pub open: bool,
    pub locked: bool,
}

/// 切换桌面歌词窗口：不存在则创建，存在则销毁
pub fn toggle(app: &AppHandle) -> Result<bool, String> {
    if let Some(existing) = app.get_webview_window(LYRIC_LABEL) {
        LYRIC_CREATE_PENDING.store(false, Ordering::SeqCst);
        set_locked(app, false, None, "toggle-close")?;
        invalidate_lyric_window_epoch("toggle-close");
        close_unlock_window(app);
        clear_always_on_top_loop(app);
        clear_lock_cursor_poll();
        existing
            .close()
            .map_err(|e| format!("关闭歌词窗口失败: {}", e))?;
        emit_open_changed(app, false);
        Ok(false)
    } else if LYRIC_CREATE_PENDING.swap(true, Ordering::SeqCst) {
        LYRIC_CREATE_PENDING.store(false, Ordering::SeqCst);
        invalidate_lyric_window_epoch("toggle-cancel-create");
        emit_open_changed(app, false);
        Ok(false)
    } else {
        emit_open_changed(app, true);
        schedule_create(app);
        Ok(true)
    }
}

/// 通知前端歌词窗的开关状态。发不出去只记日志：状态以后端为准，
/// 前端随时可以用 `get_lyric_window_state` 再查。
fn emit_open_changed(app: &AppHandle, open: bool) {
    app.emit("lyric-window-open-changed", json!({ "open": open }))
        .log_warn("[lyric-window] 通知前端歌词窗开关状态失败");
}

/// 查询桌面歌词窗口是否已存在
pub fn is_open(app: &AppHandle) -> bool {
    app.get_webview_window(LYRIC_LABEL).is_some()
        || LYRIC_CREATE_PENDING.load(Ordering::SeqCst)
        || has_runtime_lock_target()
        || app.get_webview_window(LYRIC_UNLOCK_LABEL).is_some()
}

fn has_runtime_lock_target() -> bool {
    LYRIC_LOCKED.load(Ordering::SeqCst)
}

fn has_pending_lock_request() -> bool {
    let token = LYRIC_PENDING_LOCK_TOKEN.load(Ordering::SeqCst);
    token != 0 && token_window_epoch(token) == LYRIC_WINDOW_EPOCH.load(Ordering::SeqCst)
}

fn consume_pending_lock_token(prepared_lock_token: u64) -> Result<(), u64> {
    LYRIC_PENDING_LOCK_TOKEN
        .compare_exchange(prepared_lock_token, 0, Ordering::SeqCst, Ordering::SeqCst)
        .map(|_| ())
}

fn make_lock_token(window_epoch: u64, lock_epoch: u64) -> u64 {
    (window_epoch << 32) | (lock_epoch & LOCK_TOKEN_SEQUENCE_MASK)
}

fn token_window_epoch(token: u64) -> u64 {
    token >> 32
}

fn invalidate_pending_lock_token(_reason: &str) {
    LYRIC_LOCK_EPOCH.fetch_add(1, Ordering::SeqCst);
    LYRIC_PENDING_LOCK_TOKEN.store(0, Ordering::SeqCst);
}

fn invalidate_lyric_window_epoch(_reason: &str) -> u64 {
    let window_epoch = LYRIC_WINDOW_EPOCH.fetch_add(1, Ordering::SeqCst) + 1;
    LYRIC_PENDING_LOCK_TOKEN.store(0, Ordering::SeqCst);
    window_epoch
}

pub fn state(app: &AppHandle) -> LyricWindowState {
    // is_open 已经包含 create_pending、LYRIC_LOCKED 和 unlock 窗口三项，
    // 这里不再重复析取：locked 为真时 is_open 必然为真。
    LyricWindowState {
        open: is_open(app),
        locked: LYRIC_LOCKED.load(Ordering::SeqCst)
            || app.get_webview_window(LYRIC_UNLOCK_LABEL).is_some(),
    }
}

/// 置顶状态的内存镜像。
///
/// 置顶巡检（每 1.5s）与解锁按钮位置同步（歌词窗**每个** Moved/Resized 事件、
/// 不经 debounce）都要读这个布尔；此前每次都走 `load_settings`（读盘 + JSON +
/// 凭据解密），拖动窗口时等于在事件回调里高频做磁盘 IO。唯一写入口是
/// `set_pinned` 命令与 `create` 的启动初始化，内存镜像不会与设置漂移。
static LYRIC_PINNED: AtomicBool = AtomicBool::new(false);

fn lyric_pinned() -> bool {
    LYRIC_PINNED.load(Ordering::SeqCst)
}

fn store_lyric_pinned(pinned: bool) {
    LYRIC_PINNED.store(pinned, Ordering::SeqCst);
}

/// 切换置顶状态；同时写回 settings.lyric_pinned
pub fn set_pinned(app: &AppHandle, pinned: bool) -> Result<(), String> {
    store_lyric_pinned(pinned);
    for (label, error) in [
        (LYRIC_LABEL, "设置置顶失败"),
        (LYRIC_UNLOCK_LABEL, "设置解锁按钮置顶失败"),
    ] {
        let Some(window) = app.get_webview_window(label) else {
            continue;
        };
        // 取消置顶必须走这个接口：它把 WS_EX_TOPMOST 从窗口样式里摘掉。
        window
            .set_always_on_top(pinned)
            .map_err(|e| format!("{}: {}", error, e))?;
        // 置顶时不能只靠上一行：tao 只在标志位变化时才落到 SetWindowPos，
        // 标志位已经是 true（重复点开关、或设置里一直是开）时它是空操作。
        crate::topmost::raise_if_pinned(&window, pinned);
    }
    crate::config::patch_settings(app, json!({ "lyricPinned": pinned }))?;
    if pinned {
        ensure_always_on_top_loop(app);
    } else {
        clear_always_on_top_loop(app);
    }
    Ok(())
}

/// 置顶开启时立即把可见的歌词窗与解锁窗插回 topmost 层顶部。
///
/// 供「暂停时隐藏」恢复显示后调用：不写磁盘设置、也不改窗口标志位，
/// 只补一次真置顶，避免恢复后等下一次巡检才压过游戏窗口。
pub fn raise_if_pinned(app: &AppHandle) {
    if !lyric_pinned() {
        return;
    }
    if let Some(window) = app.get_webview_window(LYRIC_LABEL) {
        if window.is_visible().unwrap_or(true) {
            crate::topmost::raise_topmost(&window);
        }
    }
    if let Some(unlock) = app.get_webview_window(LYRIC_UNLOCK_LABEL) {
        if unlock.is_visible().unwrap_or(true) {
            crate::topmost::raise_topmost(&unlock);
        }
    }
}

/// 只改高度、宽度沿用当前值：歌词行数/字号变了，窗口要跟着长高或收窄。
/// 目标高度由前端按「实测行高 × 可见行数」算好再调进来，避免在 Rust 侧重复算字体度量。
pub fn set_height(app: &AppHandle, height: f64) -> Result<(), String> {
    let Some(window) = app.get_webview_window(LYRIC_LABEL) else {
        // 窗口没开就不用改尺寸
        return Ok(());
    };
    let inner = window
        .inner_size()
        .map_err(|e| format!("读取歌词窗口尺寸失败: {}", e))?;
    let scale = window
        .scale_factor()
        .map_err(|e| format!("读取歌词窗口缩放失败: {}", e))?;
    let width = inner.width as f64 / scale;
    let clamped = height.clamp(MIN_HEIGHT, MAX_RESTORE_HEIGHT);
    window
        .set_size(LogicalSize::new(width, clamped))
        .map_err(|e| format!("设置歌词窗口高度失败: {}", e))?;
    Ok(())
}

/// 切换锁定状态；锁定后主歌词窗口鼠标穿透，右上角保留悬停解锁键。
pub fn set_locked(
    app: &AppHandle,
    locked: bool,
    prepared_lock_epoch: Option<u64>,
    source: &str,
) -> Result<bool, String> {
    if locked && source != "lyric-window" {
        return Ok(false);
    }

    if locked {
        if let Some(prepared_lock_token) = prepared_lock_epoch {
            let token_window_epoch = token_window_epoch(prepared_lock_token);
            let current_window_epoch = LYRIC_WINDOW_EPOCH.load(Ordering::SeqCst);
            if token_window_epoch != current_window_epoch {
                return Ok(false);
            }

            if consume_pending_lock_token(prepared_lock_token).is_err() {
                return Ok(false);
            }
        } else {
            return Ok(false);
        }
    } else {
        invalidate_pending_lock_token(source);
    }

    LYRIC_LOCKED.store(locked, Ordering::SeqCst);
    LYRIC_LOCK_RUNTIME_KNOWN.store(true, Ordering::SeqCst);
    app.emit("lyric-settings-changed", json!({ "lyricLocked": locked }))
        .log_warn("[lyric-window] 通知前端歌词锁定状态失败");

    schedule_apply_locked_window_state(app, locked);
    Ok(true)
}

pub fn prepare_lock_intent(_app: &AppHandle) -> u64 {
    let lock_epoch = LYRIC_LOCK_EPOCH.fetch_add(1, Ordering::SeqCst) + 1;
    let window_epoch = LYRIC_WINDOW_EPOCH.load(Ordering::SeqCst);
    let token = make_lock_token(window_epoch, lock_epoch);
    LYRIC_PENDING_LOCK_TOKEN.store(token, Ordering::SeqCst);
    token
}

pub fn unlock_from_player(app: &AppHandle) -> Result<LyricWindowPlayerUnlockResult, String> {
    let current = state(app);
    let pending_lock = has_pending_lock_request();

    if current.locked || pending_lock {
        set_locked(app, false, None, "player-unlock-first")?;
        return Ok(LyricWindowPlayerUnlockResult {
            unlocked: true,
            open: true,
            locked: false,
        });
    }

    Ok(LyricWindowPlayerUnlockResult {
        unlocked: false,
        open: current.open,
        locked: current.locked,
    })
}

fn apply_locked_window_state(app: &AppHandle, locked: bool) -> Result<(), String> {
    let Some(window) = app.get_webview_window(LYRIC_LABEL) else {
        if !locked {
            close_unlock_window(app);
        }
        return Ok(());
    };

    if !locked {
        close_unlock_window(app);
    }
    if locked {
        // 重新锁定时窗口已恢复穿透，重置光标状态后启动轮询
        LYRIC_CURSOR_INSIDE.store(false, Ordering::SeqCst);
        ensure_lock_cursor_poll(app);
    } else {
        clear_lock_cursor_poll();
        LYRIC_CURSOR_INSIDE.store(false, Ordering::SeqCst);
    }

    window.set_ignore_cursor_events(locked).map_err(|err| {
        if locked {
            format!("设置桌面歌词锁定失败: {}", err)
        } else {
            format!("设置桌面歌词解锁失败: {}", err)
        }
    })?;

    if locked {
        schedule_create_unlock_window(app);
    } else {
        close_unlock_window(app);
    }
    Ok(())
}

fn schedule_apply_locked_window_state(app: &AppHandle, locked: bool) {
    let app = app.clone();
    spawn(async move {
        tokio::time::sleep(Duration::from_millis(1)).await;
        if has_runtime_lock_target() != locked {
            return;
        }
        // 解锁失败时窗口仍处于鼠标穿透、unlock 按钮已关闭、光标轮询已停止的状态，
        // 用户没有任何解锁入口。必须把错误暴露到前端而不是静默丢弃。
        if let Err(message) = apply_locked_window_state(&app, locked) {
            tauri_plugin_log::log::warn!(
                "[lyric-window] 应用锁定状态失败（locked={}）: {}",
                locked,
                message
            );
            app.emit(
                "lyric-window-lock-failed",
                json!({ "locked": locked, "message": message }),
            )
            .log_warn("[lyric-window] 通知前端锁定失败事件失败");
        }
    });
}

/// 播放器按钮专用切换：未打开则打开；已打开未锁则关闭；已打开已锁则先解锁。
pub fn toggle_from_player(app: &AppHandle) -> Result<LyricWindowPlayerToggleResult, String> {
    let current = state(app);
    let open = current.open;
    let locked = current.locked;
    let pending_lock = has_pending_lock_request();

    // locked 为真时 open 必然为真（见 state），故无需再用 open 做门控。
    if locked || (open && pending_lock) {
        set_locked(app, false, None, "player-toggle-unlock")?;
        return Ok(LyricWindowPlayerToggleResult {
            action: "unlocked".to_string(),
            open: true,
            locked: false,
            message: "桌面歌词已解锁".to_string(),
        });
    }

    // 窗口没开却留有待用加锁 token：清掉，避免下次开窗直接以穿透态启动。
    if !open && pending_lock {
        set_locked(app, false, None, "player-toggle-clear-stale")?;
    }

    let next_open = toggle(app)?;
    Ok(LyricWindowPlayerToggleResult {
        action: if next_open { "opened" } else { "closed" }.to_string(),
        open: next_open,
        locked: false,
        message: if next_open {
            "桌面歌词已打开"
        } else {
            "桌面歌词已关闭"
        }
        .to_string(),
    })
}

fn create(app: &AppHandle) -> Result<(), String> {
    let settings = crate::config::load_settings(app)?;

    let url = lyric_webview_url("#/lyric")?;
    let width = restore_window_length(
        settings.lyric_window_width,
        DEFAULT_WIDTH,
        MIN_WIDTH,
        MAX_RESTORE_WIDTH,
    );
    let height = restore_window_length(
        settings.lyric_window_height,
        DEFAULT_HEIGHT,
        MIN_HEIGHT,
        MAX_RESTORE_HEIGHT,
    );
    let pinned = settings.lyric_pinned;
    store_lyric_pinned(pinned);
    invalidate_lyric_window_epoch("create");

    let window = WebviewWindowBuilder::new(app, LYRIC_LABEL, url)
        .title("AuralFlow 桌面歌词")
        .additional_browser_args(ADDITIONAL_BROWSER_ARGS)
        .inner_size(width, height)
        .min_inner_size(MIN_WIDTH, MIN_HEIGHT)
        .always_on_top(pinned)
        .decorations(false)
        .resizable(true)
        .skip_taskbar(true)
        .transparent(true)
        .shadow(false)
        .focusable(false)
        .focused(false)
        .build()
        .map_err(|e| format!("创建歌词窗口失败: {}", e))?;

    window
        .show()
        .map_err(|e| format!("显示歌词窗口失败: {}", e))?;
    // 建窗时 always_on_top(pinned) 只把 WS_EX_TOPMOST 写进样式，窗口可能落在
    // topmost 层的后半段（被已存在的置顶窗口压住），这里直接插到层顶。
    crate::topmost::raise_if_pinned(&window, pinned);
    LYRIC_CREATE_PENDING.store(false, Ordering::SeqCst);
    invalidate_lyric_window_epoch("create");
    let runtime_known = LYRIC_LOCK_RUNTIME_KNOWN.load(Ordering::SeqCst);
    let runtime_target = has_runtime_lock_target();
    let initial_locked = if runtime_known { runtime_target } else { false };
    LYRIC_LOCKED.store(initial_locked, Ordering::SeqCst);
    LYRIC_LOCK_RUNTIME_KNOWN.store(true, Ordering::SeqCst);
    schedule_apply_locked_window_state(app, initial_locked);
    if pinned {
        ensure_always_on_top_loop(app);
    } else {
        clear_always_on_top_loop(app);
    }

    // 设置位置/尺寸：上次保存的 → 屏幕底部居中；同时夹回当前屏幕，避免坏配置导致窗口“打开但不可见”。
    let saved_monitor = window.available_monitors().ok().and_then(|monitors| {
        let (Some(x), Some(y)) = (settings.lyric_window_x, settings.lyric_window_y) else {
            return None;
        };
        monitors.into_iter().find(|monitor| {
            let area = monitor_area(monitor);
            x >= area.x && x < area.x + area.width && y >= area.y && y < area.y + area.height
        })
    });
    if let Some(monitor) = saved_monitor.or_else(|| window.current_monitor().ok().flatten()) {
        let geometry = resolve_window_geometry(
            settings.lyric_window_x,
            settings.lyric_window_y,
            settings.lyric_window_width,
            settings.lyric_window_height,
            monitor_area(&monitor),
        );
        // 首次创建仍可能使用主屏 DPI；按目标显示器直接提交物理坐标与尺寸。
        let scale = monitor.scale_factor();
        window
            .set_position(LogicalPosition::new(geometry.x, geometry.y).to_physical::<i32>(scale))
            .log_warn("[lyric-window] 恢复歌词窗位置失败");
        window
            .set_size(LogicalSize::new(geometry.width, geometry.height).to_physical::<u32>(scale))
            .log_warn("[lyric-window] 恢复歌词窗尺寸失败");
    } else if let (Some(x), Some(y)) = (settings.lyric_window_x, settings.lyric_window_y) {
        if x.is_finite() && y.is_finite() {
            window
                .set_position(LogicalPosition::new(x, y))
                .log_warn("[lyric-window] 恢复歌词窗位置失败");
        }
    }

    emit_open_changed(app, true);

    // 监听 move/resize → 写回 settings（debounce 300ms 限频，避免拖动期间频繁写盘）
    let app_for_event = app.clone();
    let position_pending: Mutex<Option<JoinHandle<()>>> = Mutex::new(None);
    let size_pending: Mutex<Option<JoinHandle<()>>> = Mutex::new(None);
    window.on_window_event(move |event| match event {
        WindowEvent::Moved(pos) => {
            schedule_persist_position(&app_for_event, *pos, &position_pending);
            sync_unlock_window_position(&app_for_event);
        }
        WindowEvent::Resized(size) => {
            schedule_persist_size(&app_for_event, *size, &size_pending);
            sync_unlock_window_position(&app_for_event);
        }
        WindowEvent::Destroyed => {
            LYRIC_CREATE_PENDING.store(false, Ordering::SeqCst);
            invalidate_lyric_window_epoch("destroyed");
            set_locked(&app_for_event, false, None, "window-destroyed")
                .log_warn("[lyric-window] 窗口销毁后复位锁定状态失败");
            close_unlock_window(&app_for_event);
            clear_always_on_top_loop(&app_for_event);
            clear_lock_cursor_poll();
            emit_open_changed(&app_for_event, false);
        }
        _ => {}
    });

    Ok(())
}

fn schedule_create(app: &AppHandle) {
    let app = app.clone();
    spawn(async move {
        // Let the IPC command return before WebView2 starts creating another webview.
        tokio::time::sleep(Duration::from_millis(1)).await;
        if !LYRIC_CREATE_PENDING.load(Ordering::SeqCst) {
            return;
        }
        if app.get_webview_window(LYRIC_LABEL).is_some() {
            LYRIC_CREATE_PENDING.store(false, Ordering::SeqCst);
            return;
        }
        if let Err(err) = create(&app) {
            tauri_plugin_log::log::warn!("[lyric-window] 创建歌词窗口失败: {}", err);
            LYRIC_CREATE_PENDING.store(false, Ordering::SeqCst);
            emit_open_changed(&app, false);
        }
    });
}

fn create_unlock_window(app: &AppHandle) -> Result<(), String> {
    let pinned = lyric_pinned();
    if let Some(unlock) = app.get_webview_window(LYRIC_UNLOCK_LABEL) {
        unlock
            .set_always_on_top(pinned)
            .log_warn("[lyric-window] 设置解锁按钮置顶失败");
        unlock.show().log_warn("[lyric-window] 显示解锁按钮失败");
        crate::topmost::raise_if_pinned(&unlock, pinned);
        if pinned {
            crate::topmost::set_unlock_hook_hwnd(Some(&unlock));
        }
        return Ok(());
    }

    let unlock = WebviewWindowBuilder::new(
        app,
        LYRIC_UNLOCK_LABEL,
        lyric_webview_url("#/lyric-unlock")?,
    )
    .title("解锁桌面歌词")
    .additional_browser_args(ADDITIONAL_BROWSER_ARGS)
    .inner_size(UNLOCK_WINDOW_SIZE, UNLOCK_WINDOW_SIZE)
    .always_on_top(pinned)
    .decorations(false)
    .resizable(false)
    .skip_taskbar(true)
    .transparent(true)
    .shadow(false)
    .focusable(false)
    .focused(false)
    .build()
    .map_err(|e| format!("创建桌面歌词解锁按钮失败: {}", e))?;

    unlock
        .set_always_on_top(pinned)
        .log_warn("[lyric-window] 设置解锁按钮置顶失败");
    unlock
        .show()
        .map_err(|e| format!("显示桌面歌词解锁按钮失败: {}", e))?;
    crate::topmost::raise_if_pinned(&unlock, pinned);
    if pinned {
        crate::topmost::set_unlock_hook_hwnd(Some(&unlock));
    }
    Ok(())
}

fn schedule_create_unlock_window(app: &AppHandle) {
    let app = app.clone();
    spawn(async move {
        if !has_runtime_lock_target() {
            return;
        }
        if let Err(err) = create_unlock_window(&app) {
            tauri_plugin_log::log::warn!("[lyric-window] {}", err);
            return;
        }
        if !has_runtime_lock_target() {
            close_unlock_window(&app);
            return;
        }
        sync_unlock_window_position(&app);
        schedule_unlock_window_sync(&app);
    });
}

fn close_unlock_window(app: &AppHandle) {
    crate::topmost::set_unlock_hook_hwnd(None);
    if let Some(unlock) = app.get_webview_window(LYRIC_UNLOCK_LABEL) {
        unlock
            .close()
            .log_warn("[lyric-window] 关闭解锁按钮窗口失败");
    }
}

fn sync_unlock_window_position(app: &AppHandle) {
    let Some(lyric) = app.get_webview_window(LYRIC_LABEL) else {
        close_unlock_window(app);
        return;
    };
    let Some(unlock) = app.get_webview_window(LYRIC_UNLOCK_LABEL) else {
        return;
    };

    let scale = lyric.scale_factor().unwrap_or(1.0);
    let Ok(position) = lyric.outer_position() else {
        return;
    };
    let Ok(size) = lyric.inner_size() else {
        return;
    };

    let pinned = lyric_pinned();
    unlock
        .set_position(unlock_position(position, size, scale))
        .log_warn("[lyric-window] 同步解锁按钮位置失败");
    unlock
        .set_always_on_top(pinned)
        .log_warn("[lyric-window] 设置解锁按钮置顶失败");
    unlock.show().log_warn("[lyric-window] 显示解锁按钮失败");
    crate::topmost::raise_if_pinned(&unlock, pinned);
    if pinned {
        crate::topmost::set_unlock_hook_hwnd(Some(&unlock));
    }
}

fn unlock_position(
    position: PhysicalPosition<i32>,
    size: PhysicalSize<u32>,
    scale: f64,
) -> PhysicalPosition<i32> {
    PhysicalPosition::new(
        position.x + size.width as i32 - ((UNLOCK_WINDOW_SIZE + 10.0) * scale).round() as i32,
        position.y + (8.0 * scale).round() as i32,
    )
}

fn schedule_unlock_window_sync(app: &AppHandle) {
    let app = app.clone();
    spawn(async move {
        tokio::time::sleep(Duration::from_millis(180)).await;
        sync_unlock_window_position(&app);
    });
}

fn sync_topmost_hook_targets(app: &AppHandle) {
    let lyric = app.get_webview_window(LYRIC_LABEL);
    let unlock = app.get_webview_window(LYRIC_UNLOCK_LABEL);
    crate::topmost::set_lyric_hook_hwnd(lyric.as_ref());
    crate::topmost::set_unlock_hook_hwnd(unlock.as_ref());
}

/// 置顶巡检循环。用 generation 而非单个 bool 做互斥：
/// sleep 不可取消，旧任务醒来时可能已经有新任务在跑，单个 bool 无法区分
/// "该停下" 和 "别人在跑"，旧任务退出时会清掉新任务的守卫。
/// 每次 clear 递增 generation，任务只在自己那一代仍是当前代时继续。
///
/// 巡检不能走 `window.set_always_on_top(true)`：tao 只在标志位真的变化时才落到
/// `SetWindowPos`，对已置顶的窗口再调一次是**空操作**（详见 `crate::topmost` 的模块注释）。
/// 这里同时挂 Windows 前台切换钩子（0ms 即时拉起）并用 `TopmostWatchState` 跟踪真实
/// 前台句柄（区分外部窗口间切换与暂停恢复可见）+ 2s 心跳兜底。
fn ensure_always_on_top_loop(app: &AppHandle) {
    sync_topmost_hook_targets(app);
    crate::topmost::enable_foreground_hook(app);
    if ALWAYS_ON_TOP_LOOP_RUNNING.swap(true, Ordering::SeqCst) {
        return;
    }
    let generation = ALWAYS_ON_TOP_LOOP_GENERATION.load(Ordering::SeqCst);

    let app = app.clone();
    spawn(async move {
        let mut watch_state =
            crate::topmost::TopmostWatchState::new(Duration::from_millis(TOPMOST_HEARTBEAT_MS));
        loop {
            tokio::time::sleep(Duration::from_millis(TOPMOST_WATCH_MS)).await;
            if ALWAYS_ON_TOP_LOOP_GENERATION.load(Ordering::SeqCst) != generation {
                break;
            }

            if !lyric_pinned() {
                clear_always_on_top_loop(&app);
                break;
            }

            let Some(window) = app.get_webview_window(LYRIC_LABEL) else {
                clear_always_on_top_loop(&app);
                break;
            };

            let visible = window.is_visible().unwrap_or(true);
            let foreground = crate::topmost::current_foreground();
            if !watch_state.should_raise(foreground, visible, Instant::now()) {
                continue;
            }

            crate::topmost::record_exclusive_fullscreen_probe();
            crate::topmost::raise_topmost(&window);
            if let Some(unlock) = app.get_webview_window(LYRIC_UNLOCK_LABEL) {
                if unlock.is_visible().unwrap_or(true) {
                    crate::topmost::raise_topmost(&unlock);
                }
            }
        }
    });
}

fn clear_always_on_top_loop(app: &AppHandle) {
    ALWAYS_ON_TOP_LOOP_GENERATION.fetch_add(1, Ordering::SeqCst);
    ALWAYS_ON_TOP_LOOP_RUNNING.store(false, Ordering::SeqCst);
    crate::topmost::disable_foreground_hook(app);
    crate::topmost::clear_exclusive_fullscreen_record();
}

/// 锁定态光标轮询：借鉴 LX Music 的穿透+hover 方案。
/// Tauri 2 的 set_ignore_cursor_events 不支持 forward 参数，
/// 改为轮询光标位置动态切换穿透：光标在窗口内时临时解除穿透
/// （让渲染层能收到 hover 显示工具栏/解锁按钮），移出后恢复穿透。
/// 仅在状态翻转时才调 set_ignore_cursor_events 并通知前端，避免频繁刷新。
fn ensure_lock_cursor_poll(app: &AppHandle) {
    if LOCK_CURSOR_POLL_RUNNING.swap(true, Ordering::SeqCst) {
        return;
    }
    // 同 ensure_always_on_top_loop：用 generation 区分任务实例，
    // 避免 "解锁后立即重新加锁" 时旧任务与新任务并存互相清守卫。
    let generation = LOCK_CURSOR_POLL_GENERATION.load(Ordering::SeqCst);

    let app = app.clone();
    spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_millis(LOCK_CURSOR_POLL_MS)).await;
            if LOCK_CURSOR_POLL_GENERATION.load(Ordering::SeqCst) != generation
                || !has_runtime_lock_target()
            {
                break;
            }

            let Some(window) = app.get_webview_window(LYRIC_LABEL) else {
                break;
            };

            let inside = cursor_inside_window(&window);
            let was_inside = LYRIC_CURSOR_INSIDE.swap(inside, Ordering::SeqCst);
            if inside == was_inside {
                continue;
            }

            // 进入窗口：临时解除穿透；移出窗口：恢复穿透
            if let Err(err) = window.set_ignore_cursor_events(!inside) {
                tauri_plugin_log::log::warn!(
                    "[lyric-window] 切换鼠标穿透失败（inside={}）: {}",
                    inside,
                    err
                );
                continue;
            }
            app.emit(
                if inside {
                    "lyric-cursor-enter"
                } else {
                    "lyric-cursor-leave"
                },
                json!({}),
            )
            .log_warn("[lyric-window] 通知前端光标进出事件失败");
        }
        // 只在自己仍是当前代时释放守卫，否则会把后继任务的守卫误清。
        if LOCK_CURSOR_POLL_GENERATION.load(Ordering::SeqCst) == generation {
            LOCK_CURSOR_POLL_RUNNING.store(false, Ordering::SeqCst);
        }
    });
}

/// 光标是否落在歌词窗口矩形内（外框位置 + 内部尺寸，均为物理像素）
fn cursor_inside_window(window: &tauri::WebviewWindow) -> bool {
    let Ok(cursor) = window.cursor_position() else {
        return false;
    };
    let Ok(position) = window.outer_position() else {
        return false;
    };
    let Ok(size) = window.inner_size() else {
        return false;
    };
    cursor.x >= position.x as f64
        && cursor.x <= (position.x + size.width as i32) as f64
        && cursor.y >= position.y as f64
        && cursor.y <= (position.y + size.height as i32) as f64
}

fn clear_lock_cursor_poll() {
    LOCK_CURSOR_POLL_GENERATION.fetch_add(1, Ordering::SeqCst);
    LOCK_CURSOR_POLL_RUNNING.store(false, Ordering::SeqCst);
}

fn lyric_webview_url(hash: &str) -> Result<WebviewUrl, String> {
    #[cfg(debug_assertions)]
    {
        let url = format!("http://localhost:1420/{}", hash)
            .parse()
            .map_err(|e| format!("解析歌词窗口 dev URL 失败: {}", e))?;
        Ok(WebviewUrl::External(url))
    }

    #[cfg(not(debug_assertions))]
    {
        let app_url = format!("index.html{}", hash);
        Ok(WebviewUrl::App(app_url.into()))
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct LyricWindowGeometry {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

fn sanitize_window_length(value: Option<f64>, fallback: f64, min: f64) -> f64 {
    match value {
        Some(v) if v.is_finite() && v >= min => v,
        _ => fallback,
    }
}

/// 恢复持久化尺寸时 clamp 到 [min, max]，防止旧版本保存的超大值恢复后窗口过大。
fn restore_window_length(value: Option<f64>, fallback: f64, min: f64, max: f64) -> f64 {
    let raw = sanitize_window_length(value, fallback, min);
    raw.clamp(min, max)
}

fn clamp_to_range(value: f64, min: f64, max: f64) -> f64 {
    if max <= min {
        min
    } else {
        value.clamp(min, max)
    }
}

#[derive(Clone, Copy)]
struct ScreenArea {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

fn monitor_area(monitor: &tauri::Monitor) -> ScreenArea {
    let scale = monitor.scale_factor();
    let area = monitor.work_area();
    ScreenArea {
        x: area.position.x as f64 / scale,
        y: area.position.y as f64 / scale,
        width: area.size.width as f64 / scale,
        height: area.size.height as f64 / scale,
    }
}

fn resolve_window_geometry(
    saved_x: Option<f64>,
    saved_y: Option<f64>,
    saved_width: Option<f64>,
    saved_height: Option<f64>,
    screen: ScreenArea,
) -> LyricWindowGeometry {
    let screen_width = screen.width.max(MIN_WIDTH);
    let screen_height = screen.height.max(MIN_HEIGHT);
    let width = restore_window_length(saved_width, DEFAULT_WIDTH, MIN_WIDTH, MAX_RESTORE_WIDTH);
    let height =
        restore_window_length(saved_height, DEFAULT_HEIGHT, MIN_HEIGHT, MAX_RESTORE_HEIGHT);

    let default_x = screen.x + ((screen_width - width) / 2.0).max(0.0);
    let default_y = screen.y + (screen_height - height - 60.0).max(0.0);
    let max_x = screen.x + (screen_width - width).max(0.0);
    let max_y = screen.y + (screen_height - height).max(0.0);

    let x = match saved_x {
        Some(v) if v.is_finite() => clamp_to_range(v, screen.x, max_x),
        _ => default_x,
    };
    let y = match saved_y {
        Some(v) if v.is_finite() => clamp_to_range(v, screen.y, max_y),
        _ => default_y,
    };

    LyricWindowGeometry {
        x,
        y,
        width,
        height,
    }
}

/// 取 debounce 句柄锁。锁只保护一个 JoinHandle，中毒不会让数据本身失去意义，
/// 所以沿用内部值继续工作；静默 return 会让位置/尺寸持久化永久失效且无任何迹象。
fn lock_pending(pending: &Mutex<Option<JoinHandle<()>>>) -> MutexGuard<'_, Option<JoinHandle<()>>> {
    pending.lock().unwrap_or_else(|err| err.into_inner())
}

fn schedule_persist_position(
    app: &AppHandle,
    pos: PhysicalPosition<i32>,
    pending: &Mutex<Option<JoinHandle<()>>>,
) {
    let app = app.clone();
    let mut guard = lock_pending(pending);
    if let Some(handle) = guard.take() {
        handle.abort();
    }
    *guard = Some(spawn(async move {
        tokio::time::sleep(Duration::from_millis(PERSIST_DEBOUNCE_MS)).await;
        persist_position(&app, pos);
    }));
}

fn schedule_persist_size(
    app: &AppHandle,
    size: PhysicalSize<u32>,
    pending: &Mutex<Option<JoinHandle<()>>>,
) {
    let app = app.clone();
    let mut guard = lock_pending(pending);
    if let Some(handle) = guard.take() {
        handle.abort();
    }
    *guard = Some(spawn(async move {
        tokio::time::sleep(Duration::from_millis(PERSIST_DEBOUNCE_MS)).await;
        persist_size(&app, size);
    }));
}

/// 当前歌词窗的缩放系数。必须每次实时读取：窗口被拖到不同 DPI 的显示器后
/// 缩放会变，用创建时的旧值换算会把逻辑坐标算错，下次开窗位置偏移。
fn current_scale(app: &AppHandle) -> f64 {
    app.get_webview_window(LYRIC_LABEL)
        .and_then(|w| w.scale_factor().ok())
        .unwrap_or(1.0)
}

fn persist_position(app: &AppHandle, pos: PhysicalPosition<i32>) {
    let scale = current_scale(app);
    let x = pos.x as f64 / scale;
    let y = pos.y as f64 / scale;
    // 失败只记日志（同 `window_state`）：静默失败会让「下次开窗位置不对」无从排查。
    if let Err(err) =
        crate::config::patch_settings(app, json!({ "lyricWindowX": x, "lyricWindowY": y }))
    {
        tauri_plugin_log::log::warn!("[lyric-window] 歌词窗位置落盘失败: {}", err);
    }
}

fn persist_size(app: &AppHandle, size: PhysicalSize<u32>) {
    let scale = current_scale(app);
    let w = size.width as f64 / scale;
    let h = size.height as f64 / scale;
    // 失败只记日志（同 `window_state`）：尺寸丢失不该打断交互，但静默失败会让
    // 「下次开窗尺寸不对」无从排查。
    if let Err(err) = crate::config::patch_settings(
        app,
        json!({ "lyricWindowWidth": w, "lyricWindowHeight": h }),
    ) {
        tauri_plugin_log::log::warn!("[lyric-window] 歌词窗尺寸落盘失败: {}", err);
    }
}

#[cfg(test)]
mod geometry_tests {
    use super::*;

    #[test]
    fn negative_monitor_origin_preserves_saved_lyrics_position() {
        let geometry = resolve_window_geometry(
            Some(-1600.0),
            Some(-700.0),
            Some(600.0),
            Some(160.0),
            ScreenArea {
                x: -1920.0,
                y: -1080.0,
                width: 1920.0,
                height: 1080.0,
            },
        );
        assert_eq!((geometry.x, geometry.y), (-1600.0, -700.0));
    }

    #[test]
    fn unlock_button_stays_with_lyrics_on_negative_monitor() {
        let position = unlock_position(
            PhysicalPosition::new(-1800, -600),
            PhysicalSize::new(900, 240),
            1.5,
        );
        assert_eq!(
            position,
            PhysicalPosition::new(-900 - ((UNLOCK_WINDOW_SIZE + 10.0) * 1.5) as i32, -588)
        );
    }
}
