// ─── 运行日志 ────────────────────────────────────────────────

use tauri::AppHandle;

/// 用系统文件管理器打开日志目录（`app_log_dir`，与 tauri-plugin-log 的落盘位置一致）。
///
/// 只有在 Windows 上才有实现；目录不存在时先建出来 —— 日志插件初始化失败（fail-soft）
/// 时目录可能还没被创建，此时按钮仍应能打开一个空目录而不是报错。
#[tauri::command]
pub fn open_log_dir(app: AppHandle) -> Result<(), String> {
    let dir = crate::logging::log_dir(&app)?;
    crate::logging::open_in_file_manager(&dir)
}

fn recent_log_from(dir: &std::path::Path) -> Result<String, String> {
    use std::io::{Read, Seek, SeekFrom};
    let mut files = Vec::new();
    for entry in std::fs::read_dir(dir).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let name = entry.file_name().to_string_lossy().to_string();
        if !entry.file_type().map_err(|e| e.to_string())?.is_file()
            || !name.starts_with("auralflow") || !name.ends_with(".log") { continue; }
        let modified = entry.metadata().and_then(|m| m.modified()).map_err(|e| e.to_string())?;
        files.push((modified, entry.path()));
    }
    files.sort_by_key(|item| item.0);
    let Some((_, path)) = files.last() else { return Ok("暂无运行日志".into()); };
    let mut file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let start = file.metadata().map_err(|e| e.to_string())?.len().saturating_sub(64 * 1024);
    file.seek(SeekFrom::Start(start)).map_err(|e| e.to_string())?;
    let mut bytes = Vec::new();
    file.take(64 * 1024).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    let text = String::from_utf8_lossy(&bytes);
    Ok(if start > 0 { text.split_once('\n').map_or("", |(_, tail)| tail).to_string() } else { text.into_owned() })
}

/// 仅读取本应用最新日志的有界尾部，不接受前端提供的任意路径。
#[tauri::command]
pub fn read_recent_log(app: AppHandle) -> Result<String, String> {
    recent_log_from(&crate::logging::log_dir(&app)?)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn diagnostic_log_is_bounded_and_ignores_other_files() {
        let dir = std::env::temp_dir().join(format!("auralflow-diagnostic-{}", std::process::id()));
        std::fs::create_dir(&dir).unwrap();
        std::fs::write(dir.join("credentials.txt"), "never read").unwrap();
        assert_eq!(recent_log_from(&dir).unwrap(), "暂无运行日志");
        std::fs::write(dir.join("auralflow.log"), format!("{}\nrecent error", "a".repeat(70_000))).unwrap();
        assert_eq!(recent_log_from(&dir).unwrap(), "recent error");
        std::fs::remove_file(dir.join("credentials.txt")).unwrap();
        std::fs::remove_file(dir.join("auralflow.log")).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }
}
