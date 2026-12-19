// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod atomic_file;
mod audio_session;
mod commands;
mod config;
mod library;
mod listening_stats;
mod logging;
mod lyric_window;
mod mini_player;
mod models;
mod net;
mod outbound;
mod secret_store;
mod smtc;
mod taskbar;
mod topmost;
mod tray;
mod window_state;

use logging::ResultExt;
use std::sync::atomic::{AtomicBool, Ordering};

/// 关闭确认框是否还在等前端答复。前端回话（resolve_close_request）会清掉它；
/// 超时仍为 true 说明渲染进程卡死/崩了，此时按默认行为关窗，避免「点叉没反应」的死局。
pub static CLOSE_PROMPT_PENDING: AtomicBool = AtomicBool::new(false);

/// 应用 AUMID：必须与 tauri.conf.json 的 identifier、主窗口 additionalBrowserArgs 里的
/// `--app-user-model-id`、以及安装器写入快捷方式的 AUMID 保持一致——音量合成器/任务栏
/// 按 AUMID 匹配「同名快捷方式」来取应用名与图标，对不上就退回默认占位图标。
#[cfg(target_os = "windows")]
const APP_USER_MODEL_ID: &str = "cn.chenle.auralflow";

/// 设置进程级 AppUserModelID：所有窗口（含歌词窗）与 WebView2 子进程由此归入同一个条目。
/// 必须在创建任何窗口之前调用：窗口一旦生成，之后再改 AUMID 不会重新归类。
/// 失败只降级记日志——退回系统默认标识，不影响其它功能。
#[cfg(target_os = "windows")]
fn set_app_user_model_id(app_id: &str) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    let wide: Vec<u16> = std::ffi::OsStr::new(app_id)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    #[link(name = "shell32")]
    extern "system" {
        fn SetCurrentProcessExplicitAppUserModelID(appid: *const u16) -> i32;
    }
    // 返回 HRESULT：负数即失败
    let hr = unsafe { SetCurrentProcessExplicitAppUserModelID(wide.as_ptr()) };
    if hr < 0 {
        return Err(format!(
            "SetCurrentProcessExplicitAppUserModelID({}) 返回 0x{:08X}",
            app_id, hr as u32
        ));
    }
    Ok(())
}

/// 给主窗口补上「大图标」（WM_SETICON / ICON_BIG）：
/// 框架只设了 ICON_SMALL，窗口类也没有登记图标，因此 WM_GETICON(ICON_BIG) 与
/// GetClassLongPtr(GCLP_HICON) 都是 0——只认窗口图标的老式界面（音量合成器）
/// 会把它画成空白。图标取自自身 exe 的资源（打包时按 bundle.icon 写入），
/// 不依赖外部文件，便携运行同样有效。
#[cfg(target_os = "windows")]
fn set_main_window_big_icon(window: &tauri::WebviewWindow) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use std::ptr::null_mut;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
    use windows::Win32::UI::Shell::ExtractIconExW;
    use windows::Win32::UI::WindowsAndMessaging::{SendMessageW, HICON, ICON_BIG, WM_SETICON};

    let raw = window
        .hwnd()
        .map_err(|err| format!("取窗口句柄失败: {}", err))?;
    let exe = std::env::current_exe().map_err(|err| format!("取 exe 路径失败: {}", err))?;
    let wide: Vec<u16> = exe
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();

    let mut big = HICON(null_mut());
    let count = unsafe {
        ExtractIconExW(
            PCWSTR(wide.as_ptr()),
            0,
            Some(&mut big as *mut HICON),
            None,
            1,
        )
    };
    // 取不到图标时返回 (UINT)-1；句柄为空同样视为失败
    if count == 0 || count == u32::MAX || big.0.is_null() {
        return Err("exe 资源里没有可用图标".to_string());
    }
    // 句柄交给窗口长期持有（系统只在使用期间引用它），随进程结束释放，这里不 DestroyIcon。
    let _ = unsafe {
        SendMessageW(
            HWND(raw.0),
            WM_SETICON,
            Some(WPARAM(ICON_BIG as usize)),
            Some(LPARAM(big.0 as isize)),
        )
    };
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // 音量合成器/任务栏显示正确的应用名与图标：WebView2 进程默认归类为
    // "Microsoft Edge WebView2"，必须在创建任何窗口之前显式设置 AUMID（见函数注释）。
    #[cfg(target_os = "windows")]
    if let Err(err) = set_app_user_model_id(APP_USER_MODEL_ID) {
        eprintln!(
            "[app] 设置 AppUserModelID 失败，音量合成器/任务栏将退回默认图标: {}",
            err
        );
    }
    let result = tauri::Builder::default()
        // 单实例锁：重复启动时聚焦已有主窗口，而不是开一个新进程新窗口。
        // 二次启动携带的深链 URL 由 single-instance 的 deep-link feature 自动转发给
        // deep-link 插件（见 Cargo.toml 的 features 与 tauri.conf.json 的 schemes 配置），
        // 这里不再手工解析 argv——旧实现发的 `deep-link-url` 事件前端从未监听。
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            use tauri::Manager;
            if let Some(main) = app.get_webview_window("main") {
                main.show().log_warn("[app] 二次启动时显示主窗口失败");
                main.unminimize().log_warn("[app] 二次启动时还原主窗口失败");
                main.set_focus().log_warn("[app] 二次启动时聚焦主窗口失败");
            }
        }))
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_deep_link::init())
        // 开机自启：Windows 走注册表，macOS 走 LaunchAgent。
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        // 应用内自更新（Tauri updater）。
        // 检查/下载/验签/静默安装全部在 Rust 侧完成，因此不受 capabilities 里
        // http:default 出站白名单的约束；前端只拿 downloadAndInstall 的进度事件。
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            // 运行日志落盘（失败只记 stderr，不阻断启动）
            match logging::init(app.handle()) {
                Ok(dir) => logging::announce_log_dir(&dir),
                Err(err) => eprintln!("[log] 初始化失败，本次运行不落盘: {}", err),
            }
            // 音量合成器/任务栏图标：框架只设了 ICON_SMALL，这里补上 ICON_BIG。
            // 失败只记日志降级——图标缺失不影响其它功能。
            #[cfg(target_os = "windows")]
            {
                use tauri::Manager;
                use tauri_plugin_log::log;
                if let Some(main) = app.get_webview_window("main") {
                    if let Err(err) = set_main_window_big_icon(&main) {
                        log::warn!("[app] 设置主窗口大图标失败，音量合成器可能显示空白图标: {}", err);
                    }
                }
            }
            // 主窗口几何持久化：恢复上次的尺寸/位置/最大化状态，之后监听变化落盘。
            // 失败只记日志——窗口照旧按 tauri.conf.json 的默认尺寸居中显示。
            window_state::attach(app.handle());
            // 系统托盘
            if let Err(err) = tray::setup(app.handle()) {
                tauri_plugin_log::log::warn!("[app] 托盘初始化失败，托盘图标与菜单不可用: {}", err);
            }
            // Windows 系统媒体控制（SMTC）：键盘媒体键 / 系统媒体浮层 / 锁屏控制。
            // 会话必须绑在有 HWND 的主线程上，这里只排队；失败只记日志，不阻断启动。
            smtc::setup(app.handle());
            // Windows 任务栏缩略图按钮 / 悬浮预览封面：只做登记与准备，
            // 真正的窗口过程子类化要等设置开关确认打开（taskbar::set_enabled）。
            taskbar::setup(app.handle());
            // 音量合成器里的应用身份：音频由 WebView2 的音频服务进程播放，那个进程不带
            // 本应用的 AUMID，系统会把它显示成「Microsoft Edge WebView2」。这里起一个后台
            // 线程，在播放期间把会话名称/图标改写成 AuralFlow + 本应用图标。
            // 失败只记日志，播放不受影响。
            audio_session::setup();
            // 缓存容量守卫：写入时已经会淘汰，但「上次运行写超上限、之后没再写」的
            // 目录会一直超着（移动端有等价的启动清理，桌面端此前没有）。放后台线程，
            // 不拖慢启动。
            let sweep_app = app.handle().clone();
            // 丢弃的是 JoinHandle（不是 Result）：任务分离到后台，不等它跑完。
            let _ = tauri::async_runtime::spawn_blocking(move || {
                crate::commands::sweep_caches(&sweep_app);
            });
            // 注册深链 scheme（Windows 运行时写入注册表）
            #[cfg(target_os = "windows")]
            {
                use tauri_plugin_deep_link::DeepLinkExt;
                app.deep_link()
                    .register_all()
                    .log_warn("[app] 注册深链 scheme 失败，auralflow:// 链接将无法唤起应用");
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            use tauri::{Emitter, Manager};
            if window.label() != "main" {
                return;
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                // 关窗一律先拦下来自己处理：隐藏到托盘 / 退出 / 问一次
                api.prevent_close();
                // 读不到设置时按「没回答过」处理（下面会问一次）；失败原因必须留痕。
                let settings = crate::config::load_settings(window.app_handle())
                    .inspect_err(|err| {
                        tauri_plugin_log::log::warn!(
                            "[app] 关窗时读取设置失败，按未回答过关闭确认处理: {}",
                            err
                        )
                    })
                    .ok();
                let close_prompt_seen = settings
                    .as_ref()
                    .map(|settings| settings.close_prompt_seen)
                    .unwrap_or(false);
                if !close_prompt_seen {
                    // 首次关闭（或用户在设置里要求再问一次）：把选择权交给前端确认框。
                    // 这里绝不能顺手 hide——窗口一藏，前端弹窗还没来得及出现，
                    // 用户看到的就是「点了叉就没了、托盘里多一个图标」的迷惑体验。
                    CLOSE_PROMPT_PENDING.store(true, Ordering::SeqCst);
                    window
                        .app_handle()
                        .emit("app-close-requested", ())
                        .log_warn("[app] 通知前端弹出关闭确认失败");
                    // 兜底：渲染进程卡死/崩了没人回话时，1.5s 后按默认行为关到托盘，
                    // 否则用户会陷入「点叉没反应、又不敢强杀」的死局。
                    let handle = window.app_handle().clone();
                    std::thread::spawn(move || {
                        std::thread::sleep(std::time::Duration::from_millis(1500));
                        if CLOSE_PROMPT_PENDING.swap(false, Ordering::SeqCst) {
                            if let Some(window) = handle.get_webview_window("main") {
                                window
                                    .hide()
                                    .log_warn("[app] 关闭确认无人应答，兜底隐藏主窗口失败");
                            }
                            // 兜底也走「关到托盘」的完整语义：迷你播放器该出现就出现。
                            crate::mini_player::show_on_tray_hide(&handle);
                        }
                    });
                    return;
                }
                // 已经回答过：按设置里的固定行为执行（默认最小化到托盘）。
                let close_to_tray = settings
                    .map(|settings| settings.close_to_tray)
                    .unwrap_or(true);
                if close_to_tray {
                    window.hide().log_warn("[app] 关闭到托盘时隐藏主窗口失败");
                    // 隐藏到托盘后由迷你播放器接着显示「还在放什么」，
                    // 否则用户只看到窗口消失、并不确定应用还活着。
                    crate::mini_player::show_on_tray_hide(window.app_handle());
                    return;
                }
                crate::tray::request_quit(window.app_handle());
            }
        })
        // 迷你播放器右键弹出菜单（原生菜单项，窗口装不下 HTML 菜单）
        .on_menu_event(|app, event| match event.id().as_ref() {
            "mini-show-main" => crate::tray::show_main_window(app),
            "mini-hide" => {
                crate::mini_player::hide(app).log_warn("[mini-player] 菜单收起迷你播放器失败");
            }
            "mini-quit" => crate::tray::request_quit(app),
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            commands::complete_app_quit,
            // 配置管理
            commands::load_settings,
            commands::patch_settings,
            commands::reset_settings,
            commands::resolve_close_request,
            commands::ack_close_request,
            commands::debug_log,
            commands::open_log_dir,
            commands::read_recent_log,
            // 迷你播放器
            commands::toggle_mini_player,
            commands::hide_mini_player,
            commands::show_main_window,
            commands::show_mini_player_menu,
            // 压缩/解压 fallback
            commands::zlib_inflate,
            commands::zlib_deflate,
            // 运行时可配置目标的出站代理（WebDAV / 自定义音源）
            outbound::proxy_http_request,
            outbound::register_proxy_http_request,
            outbound::cancel_proxy_http_request,
            commands::cache_remote_audio,
            commands::cache_remote_image,
            commands::lookup_cached_media,
            commands::lookup_first_cached_audio,
            commands::get_media_cache_stats,
            commands::list_cached_audio,
            commands::clear_media_cache,
            // 媒体缓存按 key 定向失效（试听片段 / 坏链）
            commands::remove_cached_media,
            // Windows 系统媒体控制（SMTC）
            commands::smtc_set_enabled,
            commands::smtc_update_track,
            commands::smtc_update_progress,
            // Windows 任务栏缩略图按钮与悬浮预览封面
            commands::taskbar_set_enabled,
            commands::taskbar_update_track,
            // 下载
            commands::download_file,
            commands::cancel_download,
            commands::write_download_text_file,
            // 云盘上传
            commands::cloud_upload_lbs,
            commands::cloud_file_md5,
            commands::cloud_upload_file,
            commands::cancel_cloud_upload,
            // 本地音频
            commands::scan_directory,
            commands::get_audio_info,
            commands::set_audio_metadata,
            commands::set_audio_cover,
            commands::set_audio_lyrics,
            // 用户数据持久化（B-mid）
            commands::library_load,
            listening_stats::listening_stats_load,
            listening_stats::listening_stats_save_month,
            commands::library_save,
            commands::library_reset,
            // 桌面歌词窗口
            commands::toggle_lyric_window,
            commands::toggle_lyric_window_from_player,
            commands::unlock_lyric_window_from_player,
            commands::get_lyric_window_state,
            commands::prepare_lyric_window_lock,
            commands::is_lyric_window_open,
            commands::set_lyric_window_pinned,
            commands::set_lyric_window_locked,
            commands::set_lyric_window_height,
            commands::raise_lyric_window_if_pinned,
            commands::get_lyric_topmost_blocked,
        ])
        .run(tauri::generate_context!());

    if let Err(err) = result {
        // 启动失败必须留下痕迹：此前这里直接 exit(1)，日志里什么都没有，用户只看到
        // 「窗口没起来」。日志插件这时可能还没装上，所以同时写 stderr。
        tauri_plugin_log::log::error!("[app] 启动失败: {}", err);
        eprintln!("[auralflow] 启动失败: {err}");
        std::process::exit(1);
    }
}

fn main() {
    run();
}

#[cfg(all(test, target_os = "windows"))]
mod launch_contract_tests {
    use super::APP_USER_MODEL_ID;

    /// AUMID 散落在四处：本文件的常量、`tauri.conf.json` 的 `identifier`、主窗口
    /// `additionalBrowserArgs` 里的 `--app-user-model-id`，以及歌词窗那份**必须逐字
    /// 相同**的 `additionalBrowserArgs`。任何一处单独改了都不会报错，只表现为
    /// 「音量合成器/任务栏退回默认占位图标」或「点桌面歌词没反应」，所以钉在这里。
    #[test]
    fn aumid_and_browser_args_stay_in_sync_with_tauri_conf() {
        let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json"))
            .expect("tauri.conf.json 必须是合法 JSON");

        assert_eq!(
            conf["identifier"].as_str(),
            Some(APP_USER_MODEL_ID),
            "tauri.conf.json 的 identifier 必须等于 main.rs 的 APP_USER_MODEL_ID"
        );

        let expected_flag = format!("--app-user-model-id={}", APP_USER_MODEL_ID);
        assert!(
            crate::lyric_window::ADDITIONAL_BROWSER_ARGS.contains(&expected_flag),
            "歌词窗的 additionalBrowserArgs 必须带上 {expected_flag}"
        );

        // 第一个窗口没有显式 label，Tauri 默认就叫 main。
        let main_window = conf["app"]["windows"]
            .as_array()
            .expect("tauri.conf.json 的 app.windows 必须是数组")
            .iter()
            .find(|window| window["label"].as_str().unwrap_or("main") == "main")
            .expect("tauri.conf.json 必须有主窗口（label 缺省为 main）");

        assert_eq!(
            main_window["additionalBrowserArgs"].as_str(),
            Some(crate::lyric_window::ADDITIONAL_BROWSER_ARGS),
            "主窗与歌词窗的 additionalBrowserArgs 必须逐字相同：第二份 WebView2 环境参数不一致会静默创建失败"
        );
    }

    /// 深链 scheme 是两处约定：tauri.conf.json 的 `plugins.deep-link.desktop.schemes`
    /// （`register_all()` 据此写 Windows 注册表、插件据此识别 CLI 参数）与前端
    /// `DeepLinkHandler` 解析的 `auralflow:` 协议。配置一旦丢失，注册表不再注册
    /// 该协议、二次启动的 URL 也会被插件忽略——表现为点深链静默无反应。
    #[test]
    fn deep_link_scheme_stays_configured_in_tauri_conf() {
        let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json"))
            .expect("tauri.conf.json 必须是合法 JSON");

        let schemes = conf["plugins"]["deep-link"]["desktop"]["schemes"]
            .as_array()
            .expect("tauri.conf.json 必须配置 plugins.deep-link.desktop.schemes");
        assert!(
            schemes.iter().any(|scheme| scheme.as_str() == Some("auralflow")),
            "深链 scheme 必须包含 auralflow（前端 DeepLinkHandler 按该协议解析）"
        );
    }
}
