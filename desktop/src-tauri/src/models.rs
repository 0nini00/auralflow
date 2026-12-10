//! AuralFlow Tauri IPC 数据模型

use serde::{Deserialize, Serialize};

fn default_true() -> bool {
    true
}

fn default_lyric_animation_intensity() -> String {
    "normal".to_string()
}

/// 下一行字号相对当前行的比例。
///
/// 历史值 0.62 在多行显示时跳动明显（一行大一行小），提到 0.78 让层次更均匀。
/// 存 f64 而不是比例字符串：设置页给的是滑块，不需要枚举校验。
fn default_lyric_next_line_scale() -> f64 {
    0.78
}

/// 未唱部分（逐字卡拉OK里还没唱到的字）的颜色。
///
/// 此前是 CSS 里写死的 `rgba(255,255,255,0.48)`，用户改不了；提成设置项后
/// 与 activeColor / nextColor 一致可配。
fn default_lyric_unplayed_color() -> String {
    "rgba(255, 255, 255, 0.48)".to_string()
}

/// 翻译行字重。默认 500：比正文轻一档，与之前写死的值一致。
fn default_lyric_translation_font_weight() -> u32 {
    500
}

// ============================================================
// 配置模型
// ============================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AppSettings {
    /// 主题: "light" / "dark" / "auto"
    pub theme: String,
    /// 音量 (0-100)
    pub volume: u32,
    /// 默认音质: "128k" / "320k" / "flac"
    pub default_quality: String,
    /// 其他媒体开始播放时，是否接受系统/浏览器触发的自动暂停
    pub pause_on_external_playback: bool,
    /// 播放失败时是否自动跳到下一首（FM 模式不受影响，始终连播）
    pub playback_failed_auto_next: bool,
    /// 跟随系统媒体控制（SMTC）：键盘媒体键 / 系统媒体浮层 / 锁屏控制
    #[serde(default = "default_true")]
    pub follow_system_media_control: bool,
    /// 任务栏缩略图按钮与封面预览：悬停任务栏图标可上一首 / 播放暂停 / 下一首，
    /// 并把窗口快照预览换成当前曲目封面（关闭时不安装窗口过程子类化钩子）
    #[serde(default = "default_true")]
    pub taskbar_thumbnails: bool,
    /// 网易云 Cookie
    pub wy_cookie: Option<String>,
    /// 桌面歌词窗口：是否始终置顶
    pub lyric_pinned: bool,
    /// 桌面歌词窗口：锁定后鼠标穿透，防止误拖动/误点击
    pub lyric_locked: bool,
    /// 桌面歌词窗口：暂停播放时隐藏窗口
    pub lyric_pause_hide: bool,
    /// 桌面歌词窗口：字号（px）
    pub lyric_font_size: u32,
    /// 桌面歌词窗口：是否显示下一行
    pub lyric_show_next_line: bool,
    /// 桌面歌词窗口：单行模式
    pub lyric_single_line: bool,
    /// 桌面歌词窗口：最多显示行数
    pub lyric_max_line_num: u32,
    /// 桌面歌词窗口：是否显示歌词翻译
    pub lyric_show_translation: bool,
    pub lyric_show_romanization: bool,
    pub lyric_show_ruby: bool,
    /// 桌面歌词窗口：文本对齐 left / center / right
    pub lyric_align: String,
    /// 桌面歌词窗口：两行歌词间距（px）
    pub lyric_line_gap: u32,
    /// 桌面歌词窗口：当前行字重
    pub lyric_font_weight: u32,
    /// 桌面歌词窗口：手动歌词偏移校准（毫秒），正=提前显示，负=延后
    pub lyric_manual_offset_ms: i32,
    /// 桌面歌词窗口：当前行颜色是否跟随软件强调色
    ///
    /// 显式开关而非靠「空串 = 跟随」隐式表达：用户需要一眼看出当前是哪种模式，
    /// 也需要能在两种模式间来回切而不丢已选的颜色（自定义色始终存在 lyric_active_color 里）。
    ///
    /// `None` = 设置文件里还没有这个字段（存量用户），此时由前端迁移推断：
    /// `lyric_active_color` 仍是旧默认值 `#ffffff` ⇒ 跟随强调色；已被改成别的值
    /// ⇒ 尊重用户的选择。这个推断不能写在 serde default 里——default 看不到另一个字段的值。
    #[serde(default)]
    pub lyric_active_color_follows_accent: Option<bool>,
    /// 桌面歌词窗口：当前行颜色
    ///
    /// 仅在「自定义」模式下生效。跟随时本字段仍会被写入选中的颜色，切回「跟随」不会丢它。
    pub lyric_active_color: String,
    /// 桌面歌词窗口：下一行颜色
    pub lyric_next_color: String,
    /// 桌面歌词窗口：文字阴影颜色
    pub lyric_shadow_color: String,
    /// 桌面歌词窗口：是否给文字加描边（8 方向 text-shadow），保证复杂背景上可读
    ///
    /// 默认关闭：现有默认是柔光晕（`0 1px 8px`），当初刻意不加重描边（「重描边会让
    /// 当前行看起来像套了框」）。描边与光晕可叠加，开关只控制描边那一层。
    #[serde(default)]
    pub lyric_stroke_enabled: bool,
    /// 桌面歌词窗口：下一行字号相对当前行的比例（0.4 ~ 1.0）
    #[serde(default = "default_lyric_next_line_scale")]
    pub lyric_next_line_scale: f64,
    /// 桌面歌词窗口：逐字卡拉OK里未唱部分的颜色
    #[serde(default = "default_lyric_unplayed_color")]
    pub lyric_unplayed_color: String,
    /// 桌面歌词窗口：翻译行字重（与当前行字重分开配）
    #[serde(default = "default_lyric_translation_font_weight")]
    pub lyric_translation_font_weight: u32,
    /// 桌面歌词窗口：文字透明度
    pub lyric_text_opacity: f64,
    /// 桌面歌词窗口：背景透明度
    pub lyric_background_opacity: f64,
    /// 桌面歌词窗口：文字横向偏移百分比
    pub lyric_text_position_x: f64,
    /// 桌面歌词窗口：文字纵向偏移百分比
    pub lyric_text_position_y: f64,
    /// 桌面歌词窗口：鼠标悬停时隐藏，减少遮挡
    pub lyric_hover_hide: bool,
    /// 桌面歌词窗口：是否启用切换动画
    pub lyric_enable_animation: bool,
    /// 歌词动画强度: "reduced" / "normal" / "enhanced"
    #[serde(default = "default_lyric_animation_intensity")]
    pub lyric_animation_intensity: String,
    /// 沉浸式歌词：字体族 CSS 值
    pub immersive_lyric_font_family: String,
    /// 主界面背景图片路径。None=使用主题背景
    pub app_background_image_path: Option<String>,
    /// 桌面歌词窗口：上次的 x（逻辑像素）。None=居中默认位置
    pub lyric_window_x: Option<f64>,
    /// 桌面歌词窗口：上次的 y
    pub lyric_window_y: Option<f64>,
    /// 桌面歌词窗口：上次的宽
    pub lyric_window_width: Option<f64>,
    /// 桌面歌词窗口：上次的高
    pub lyric_window_height: Option<f64>,
    /// 主窗口：上次的 x（逻辑像素）。None=居中默认位置
    pub main_window_x: Option<f64>,
    /// 主窗口：上次的 y
    pub main_window_y: Option<f64>,
    // 刻意不持久化窗口宽高与最大化状态：窗口形状每次启动都按设计尺寸重建，
    // 留在设置里的旧尺寸只会误导（见 window_state.rs 的恢复逻辑）。
    /// 侧边栏宽度（逻辑像素）。None=从未拖过，前端用默认 240
    #[serde(default)]
    pub sidebar_width: Option<f64>,
    /// 侧边栏是否收起。收起后只留一条 16px 窄条 + 展开按钮，内容区拿回整列宽度
    #[serde(default)]
    pub sidebar_collapsed: bool,
    /// 用户协议是否已同意
    pub pact_accepted: bool,
    /// 鼠标特效: "off" / "trail"
    pub cursor_effect: String,
    /// WebDAV 同步地址（目录 URL）
    pub webdav_url: Option<String>,
    /// WebDAV 用户名
    pub webdav_username: Option<String>,
    /// WebDAV 密码
    pub webdav_password: Option<String>,
    /// WebDAV 启动时自动同步歌单与历史
    #[serde(default)]
    pub webdav_auto_sync_playlists: bool,
    /// 自定义音源：启动后自动检测更新
    #[serde(default = "default_true")]
    pub custom_source_auto_check: bool,
    /// 关闭主窗口时最小化到托盘（false = 直接退出应用）
    #[serde(default = "default_true")]
    pub close_to_tray: bool,
    /// 是否已经回答过「关闭窗口后去哪」的首次提示。
    /// false = 下次关闭窗口仍弹确认框（用户勾了「记住我的选择」才置 true）。
    #[serde(default)]
    pub close_prompt_seen: bool,
    /// 启动时不显示主窗口，只保留托盘
    #[serde(default)]
    pub start_minimized: bool,
    /// 隐藏到托盘时自动显示迷你播放器
    #[serde(default = "default_true")]
    pub mini_player_enabled: bool,
    /// 迷你播放器上次拖到的位置（逻辑像素）；None = 用默认位置（右下角）
    #[serde(default)]
    pub mini_player_x: Option<f64>,
    #[serde(default)]
    pub mini_player_y: Option<f64>,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            theme: "dark".to_string(),
            volume: 80,
            default_quality: "320k".to_string(),
            pause_on_external_playback: true,
            playback_failed_auto_next: false,
            // 默认跟随：媒体键直接可用是用户预期，关掉才需要用户主动操作
            follow_system_media_control: true,
            // 默认开：悬停任务栏就能看到曲目封面是用户预期，关掉才需要用户主动操作
            taskbar_thumbnails: true,
            wy_cookie: None,
            lyric_pinned: true,
            lyric_locked: false,
            lyric_pause_hide: false,
            lyric_font_size: 28,
            lyric_show_next_line: true,
            lyric_single_line: false,
            lyric_max_line_num: 3,
            lyric_show_translation: true,
            lyric_show_romanization: false,
            lyric_show_ruby: false,
            lyric_align: "center".to_string(),
            lyric_line_gap: 8,
            lyric_font_weight: 700,
            lyric_manual_offset_ms: 0,
            // None = 让前端按旧默认色推断（存量用户没有这个字段）。不能写死 true：
            // 已把颜色改成非默认值的用户会被静默改回强调色。
            lyric_active_color_follows_accent: None,
            // 跟随强调色时本字段不生效；保留旧默认值，切回「自定义」时有颜色可用。
            lyric_active_color: "#ffffff".to_string(),
            lyric_next_color: "#d1d5db".to_string(),
            lyric_shadow_color: "#000000".to_string(),
            lyric_stroke_enabled: false,
            lyric_next_line_scale: default_lyric_next_line_scale(),
            lyric_unplayed_color: default_lyric_unplayed_color(),
            lyric_translation_font_weight: default_lyric_translation_font_weight(),
            lyric_text_opacity: 0.95,
            lyric_background_opacity: 0.55,
            lyric_text_position_x: 0.0,
            lyric_text_position_y: 0.0,
            lyric_hover_hide: false,
            lyric_enable_animation: true,
            lyric_animation_intensity: default_lyric_animation_intensity(),
            immersive_lyric_font_family:
                "\"Inter\", \"Noto Sans CJK SC\", \"PingFang SC\", \"Microsoft YaHei\", sans-serif"
                    .to_string(),
            app_background_image_path: None,
            lyric_window_x: None,
            lyric_window_y: None,
            lyric_window_width: None,
            lyric_window_height: None,
            main_window_x: None,
            main_window_y: None,
            // 侧边栏宽度：None 表示从未拖过，前端回落到默认 240
            sidebar_width: None,
            // 侧边栏默认展开
            sidebar_collapsed: false,
            pact_accepted: false,
            cursor_effect: "off".to_string(),
            webdav_url: None,
            webdav_username: None,
            webdav_password: None,
            webdav_auto_sync_playlists: false,
            custom_source_auto_check: true,
            close_to_tray: true,
            // 首次关闭窗口时先问一次「最小化到托盘还是退出」
            close_prompt_seen: false,
            start_minimized: false,
            // 隐藏到托盘时默认给一个迷你播放器，避免「以为退出了」
            mini_player_enabled: true,
            mini_player_x: None,
            mini_player_y: None,
        }
    }
}

// ============================================================
// 本地音频文件模型（沿用原 main.rs 中的 AudioFile，更丰富）
// ============================================================

/// 本地音频文件 — 包含完整元数据、封面 Base64、内嵌歌词
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioFile {
    /// 文件路径的 MD5 值作为 ID
    pub id: String,
    /// 文件路径
    pub path: String,
    /// 标题（从标签读取，fallback 为文件名）
    pub title: String,
    /// 艺术家
    pub artist: String,
    /// 专辑
    pub album: String,
    /// 时长（秒）
    pub duration: u32,
    /// 格式（扩展名）
    pub format: String,
    /// 文件大小（字节）
    pub size: u64,
    /// Base64 编码的封面图片，格式 "data:image/png;base64,..."。
    ///
    /// 仅单文件查询（get_audio_info）会填充；整目录扫描（scan_directory）留空，
    /// 否则一次 IPC 就要搬运整库封面的 base64。
    pub cover_data: Option<String>,
    /// 内嵌封面落盘后的文件路径（封面缓存目录），前端用 asset 协议显示。
    ///
    /// 封面以文件形式存在，持久化库里只留这个短路径，避免库文件随曲目数膨胀。
    pub cover_path: Option<String>,
    /// 内嵌歌词（LRC 格式）。同样只在单文件查询时填充。
    pub lyrics: Option<String>,
}

/// 支持的音频格式扩展名
pub const SUPPORTED_FORMATS: &[&str] = &[
    "mp3", "flac", "wav", "aac", "m4a", "ogg", "opus", "ape", "aiff",
];

#[cfg(test)]
mod desktop_media_settings_tests {
    use super::*;

    #[test]
    fn advertised_audio_formats_are_supported_by_the_tag_reader() {
        for extension in SUPPORTED_FORMATS {
            assert!(
                lofty::file::FileType::from_ext(extension).is_some(),
                "不应宣称支持无法解析的格式: {}",
                extension
            );
        }
    }

    #[test]
    fn new_media_features_default_off() {
        let settings = serde_json::to_value(AppSettings::default()).unwrap();
        assert!(settings.get("replayGainEnabled").is_none());
        assert_eq!(settings["lyricShowRomanization"], false);
        assert_eq!(settings["lyricShowRuby"], false);
    }

    #[test]
    fn legacy_audio_file_discards_replay_gain() {
        let file: AudioFile = serde_json::from_value(serde_json::json!({
            "id":"1", "path":"song.flac", "title":"song", "artist":"artist", "album":"album",
            "duration":10, "format":"flac", "size":100,
            "replayGain":{"gainDb":-6.0,"peak":0.8}
        }))
        .unwrap();
        let value = serde_json::to_value(file).unwrap();
        assert!(value.get("replayGain").is_none());
        assert_eq!(value["title"], "song");
    }
}

#[cfg(test)]
mod legacy_playback_settings_tests {
    use super::AppSettings;

    #[test]
    fn legacy_enabled_replay_gain_is_ignored_and_not_saved() {
        let settings: AppSettings = serde_json::from_value(serde_json::json!({
            "replayGainEnabled": true,
            "volume": 37,
            "pauseOnExternalPlayback": false
        }))
        .unwrap();
        assert_eq!(settings.volume, 37);
        assert!(!settings.pause_on_external_playback);
        let value = serde_json::to_value(settings).unwrap();
        assert!(value.get("replayGainEnabled").is_none());
        assert_eq!(value["volume"], 37);
    }
}
