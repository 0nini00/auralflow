// ─── 媒体缓存（歌曲音频 / 封面） ──────────────────────────────

use super::shared::{
    is_textual_content_type, looks_like_text_payload, unique_temp_suffix, SNIFF_BYTES,
    TempFileGuard,
};
use crate::net::MEDIA_CACHE_UA;
use reqwest::header::{ACCEPT, ACCEPT_LANGUAGE, CONTENT_TYPE, USER_AGENT};
use std::path::{Path, PathBuf};
use std::time::SystemTime;
use tauri::{AppHandle, Manager};
use tauri_plugin_log::log;
use tokio::io::AsyncWriteExt;

// ─── 常量：媒体缓存的全部可调参数集中在这一处 ─────────────────

const SONG_AUDIO_CACHE_DIR: &str = "song-audio";
const SONG_COVER_CACHE_DIR: &str = "song-covers";
/// 各缓存目录的容量上限（字节），超限后按修改时间从最旧开始淘汰。
/// 命中缓存会刷新 mtime，因此是真正的 LRU（常用的不会被先删）。
/// 当前固定值，可按需直接调整；如需用户可配，后续接 AppSettings。
const SONG_AUDIO_CACHE_MAX_BYTES: u64 = 2 * 1024 * 1024 * 1024;
/// 封面（含本地音乐内嵌封面落盘）体量小但数量多，单独给 512 MiB 上限。
const SONG_COVER_CACHE_MAX_BYTES: u64 = 512 * 1024 * 1024;

const AUDIO_CACHE_EXTS: &[&str] = &["mp3", "flac", "m4a", "aac", "ogg", "opus", "wav"];
const COVER_CACHE_EXTS: &[&str] = &["jpg", "jpeg", "png", "webp", "gif", "bmp"];

/// 音频缓存的最小可信体积。历史样本里出现过 74 字节的 mp3（下载中断的残包）；
/// 旧逻辑只要求「文件存在且非空」，于是查询会一次次命中它、播放器一加载就报错。
/// 24 KiB 远低于任何可播放音频（128k 的 1.5 秒也有约 24 KB），不会误伤正常文件。
const MIN_AUDIO_CACHE_BYTES: u64 = 24 * 1024;
/// 封面缓存的对应门槛：几十字节的「图片」同样只可能是残包。
const MIN_COVER_CACHE_BYTES: u64 = 512;
/// 单个缓存文件的大小上限（与用户下载的 MAX_DOWNLOAD_SIZE 同一量级）。
const MAX_CACHE_FILE_BYTES: u64 = 2 * 1024 * 1024 * 1024;

/// 启动清理的年龄门槛：只有「昨天之前」的临时文件才当作残片。
const STALE_TEMP_CACHE_AGE: std::time::Duration = std::time::Duration::from_secs(24 * 60 * 60);

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaCacheStats {
    pub audio_cache_size: u64,
    pub cover_cache_size: u64,
    pub total_size: u64,
}

fn ensure_remote_cache_url(url: &str, label: &str) -> Result<reqwest::Url, String> {
    crate::outbound::assert_public_url(url, &format!("{}缓存", label))
}

/// 只做字符净化（不提供回退）：查询侧用它判断调用方是否给了一个可用的 key。
fn sanitize_cache_key(raw: &str) -> String {
    raw.chars()
        .filter(|ch| ch.is_ascii_alphanumeric() || *ch == '-' || *ch == '_')
        .take(80)
        .collect()
}

fn song_audio_cache_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_cache_dir()
        .map_err(|err| format!("获取 app_cache_dir 失败: {}", err))?
        .join(SONG_AUDIO_CACHE_DIR))
}

fn song_cover_cache_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_cache_dir()
        .map_err(|err| format!("获取 app_cache_dir 失败: {}", err))?
        .join(SONG_COVER_CACHE_DIR))
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CachedAudioFile {
    key: String,
    path: String,
    bytes: u64,
    modified_at: u64,
}

fn list_audio_files(dir: &Path) -> Result<Vec<CachedAudioFile>, String> {
    if !dir.exists() {
        return Ok(Vec::new());
    }
    let mut files = Vec::new();
    for entry in std::fs::read_dir(dir).map_err(|err| format!("读取音频缓存目录失败: {}", err))?
    {
        // 单个条目的元数据异常只跳过它自己：整页离线库不该因为一个坏文件变成错误提示。
        let Ok(entry) = entry else { continue };
        let path = entry.path();
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if !file_type.is_file() {
            continue;
        }
        let ext = path
            .extension()
            .and_then(|value| value.to_str())
            .unwrap_or("");
        if !AUDIO_CACHE_EXTS.contains(&ext) {
            continue;
        }
        let Ok(meta) = entry.metadata() else { continue };
        if meta.len() < MIN_AUDIO_CACHE_BYTES {
            continue;
        }
        let Some(key) = path.file_stem().and_then(|value| value.to_str()) else {
            continue;
        };
        if sanitize_cache_key(key) != key {
            continue;
        }
        let Ok(modified) = meta.modified() else {
            continue;
        };
        let Ok(modified) = modified.duration_since(SystemTime::UNIX_EPOCH) else {
            continue;
        };
        files.push(CachedAudioFile {
            key: key.to_string(),
            path: path.to_string_lossy().to_string(),
            bytes: meta.len(),
            modified_at: modified.as_millis() as u64,
        });
    }
    files.sort_by(|a, b| b.modified_at.cmp(&a.modified_at).then(a.key.cmp(&b.key)));
    Ok(files)
}

#[tauri::command]
pub async fn list_cached_audio(app: AppHandle) -> Result<Vec<CachedAudioFile>, String> {
    let directory = song_audio_cache_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || list_audio_files(&directory))
        .await
        .map_err(|err| err.to_string())?
}

#[cfg(test)]
mod offline_listing_tests {
    use super::*;

    #[test]
    fn lookup_first_respects_order_and_rejects_stubs() {
        let dir = std::env::temp_dir().join(format!("af-batch-{}", unique_temp_suffix()));
        std::fs::create_dir_all(&dir).unwrap();
        let keys = ["missing", "stub", "first", "later"].map(String::from);
        std::fs::write(dir.join("stub.mp3"), [0u8; 1]).unwrap();
        std::fs::write(dir.join("first.mp3"), [0u8; 10]).unwrap();
        std::fs::write(dir.join("later.mp3"), [0u8; 1]).unwrap();
        let hit = inspect_first_audio(&dir, &keys, &["mp3"], 5).unwrap().unwrap();
        assert_eq!(hit.0, 2);
        assert_eq!(hit.1.bytes, 10);
        assert!(!dir.join("stub.mp3").exists());
        assert!(dir.join("later.mp3").exists());
        std::fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn lists_only_complete_audio_files_without_touching_or_removing_them() {
        let dir = std::env::temp_dir().join(format!("auralflow-offline-{}", unique_temp_suffix()));
        std::fs::create_dir_all(&dir).unwrap();
        let good = dir.join("wy-1-audio-builtinNetease-320k.mp3");
        std::fs::write(&good, vec![1; MIN_AUDIO_CACHE_BYTES as usize]).unwrap();
        std::fs::write(
            dir.join("pending.mp3.download"),
            vec![1; MIN_AUDIO_CACHE_BYTES as usize],
        )
        .unwrap();
        std::fs::write(dir.join("empty.flac"), []).unwrap();
        std::fs::create_dir(dir.join("directory.mp3")).unwrap();
        let files = list_audio_files(&dir).unwrap();
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].key, "wy-1-audio-builtinNetease-320k");
        assert_eq!(files[0].bytes, MIN_AUDIO_CACHE_BYTES);
        assert!(dir.join("pending.mp3.download").exists());
        assert!(dir.join("empty.flac").exists());
        std::fs::remove_dir_all(dir).unwrap();
    }
}

fn path_size(path: &Path) -> Result<u64, String> {
    if !path.exists() {
        return Ok(0);
    }

    let metadata = std::fs::metadata(path).map_err(|err| format!("读取缓存大小失败: {}", err))?;
    if metadata.is_file() {
        return Ok(metadata.len());
    }
    if !metadata.is_dir() {
        return Ok(0);
    }

    let mut size = 0u64;
    for entry in walkdir::WalkDir::new(path).follow_links(false) {
        let entry = entry.map_err(|err| format!("遍历缓存目录失败: {}", err))?;
        let entry_metadata = entry
            .metadata()
            .map_err(|err| format!("读取缓存文件大小失败: {}", err))?;
        if entry_metadata.is_file() {
            size = size.saturating_add(entry_metadata.len());
        }
    }
    Ok(size)
}

fn extension_from_url(url: &reqwest::Url, allowed: &[&str], fallback: &str) -> String {
    let ext = Path::new(url.path())
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if allowed.contains(&ext.as_str()) {
        ext
    } else {
        fallback.to_string()
    }
}

fn extension_from_content_type(
    content_type: Option<&str>,
    allowed: &[&str],
    fallback: &str,
) -> String {
    let normalized = content_type
        .unwrap_or_default()
        .split(';')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();

    let ext = match normalized.as_str() {
        "audio/mpeg" | "audio/mp3" => "mp3",
        "audio/flac" | "audio/x-flac" => "flac",
        "audio/mp4" | "audio/x-m4a" => "m4a",
        "audio/aac" | "audio/aacp" => "aac",
        "audio/ogg" | "application/ogg" => "ogg",
        "audio/opus" => "opus",
        "audio/wav" | "audio/x-wav" => "wav",
        "image/jpeg" | "image/jpg" => "jpg",
        "image/png" => "png",
        "image/webp" => "webp",
        "image/gif" => "gif",
        "image/bmp" => "bmp",
        _ => fallback,
    };

    if allowed.contains(&ext) {
        ext.to_string()
    } else {
        fallback.to_string()
    }
}

/// kind → 缓存目录 / 扩展名白名单 / 残包门槛。查询与删除共用，避免两份 match 各自漂移。
fn media_kind_config(
    app: &AppHandle,
    kind: &str,
) -> Result<(PathBuf, &'static [&'static str], u64), String> {
    match kind {
        "audio" => Ok((
            song_audio_cache_dir(app)?,
            AUDIO_CACHE_EXTS,
            MIN_AUDIO_CACHE_BYTES,
        )),
        "cover" => Ok((
            song_cover_cache_dir(app)?,
            COVER_CACHE_EXTS,
            MIN_COVER_CACHE_BYTES,
        )),
        other => Err(format!("未知的媒体缓存类型: {}", other)),
    }
}

/// 查询/删除/写入共用的空 key 校验：sanitize 后为空一律报错。
///
/// 写入侧若静默回退 `md5(url)`，文件会以另一个名字落盘、之后永远查不到——
/// 与其产生「写成功但永不可用」的条目，不如在入口 fail fast。
fn sanitized_cache_key(cache_key: &str) -> Result<String, String> {
    let key = sanitize_cache_key(cache_key);
    if key.is_empty() {
        return Err("缓存 key 无效：不能为空".to_string());
    }
    Ok(key)
}

/// 找出 key 对应的缓存文件。`min_bytes` 是「可用文件」的体积门槛：低于它的文件按未命中
/// 处理并当场清掉——门槛只在这一处判，写入路径与查询路径共用，避免出现「查询会清残包、
/// 写入却把残包当命中」的第二个真相源。
fn find_cached_file(
    cache_dir: &Path,
    key: &str,
    allowed: &[&str],
    min_bytes: u64,
    touch: bool,
) -> Result<Option<PathBuf>, String> {
    for ext in allowed {
        let path = cache_dir.join(format!("{}.{}", key, ext));
        // metadata 失败（含 NotFound）跳过该扩展名：查询与残包清理/容量淘汰并发时，
        // 文件可能在 exists 与 stat 之间刚被删——按未命中处理，不放大成查询错误。
        let Ok(meta) = std::fs::metadata(&path) else {
            continue;
        };
        if meta.len() < min_bytes {
            // 残包留在磁盘上只会让每次查询都再命中一次；清理失败也不改变「按未命中返回」的结论。
            let _ = std::fs::remove_file(&path);
            tauri_plugin_log::log::warn!(
                "[cache] 清理不可用的缓存残包 {}（{} 字节，门槛 {} 字节）",
                path.display(),
                meta.len(),
                min_bytes
            );
            continue;
        }
        // 命中即刷新 mtime，让容量淘汰变成真正的 LRU（否则常用文件反而先被删）；
        // 删除路径传 touch=false，删之前刷新毫无意义。
        if touch {
            touch_cache_file(&path);
        }
        return Ok(Some(path));
    }
    Ok(None)
}

/// 把本地音乐的内嵌封面写入封面缓存目录，返回文件路径。
///
/// 扫描整库时把封面 base64 塞进 IPC 载荷、再持久化进 library.json，会让内存与
/// 库文件体积随曲目数线性膨胀（几千首即数百 MB）。落盘后前端只持有一个 asset
/// 短路径，且文件名带内容哈希，重复扫描不重复写盘、换了封面也不会命中旧图。
pub(super) fn persist_local_cover(
    app: &AppHandle,
    source_path: &Path,
    data: &[u8],
    ext: &str,
) -> Option<String> {
    if data.is_empty() {
        return None;
    }
    let dir = song_cover_cache_dir(app)
        .inspect_err(|err| log::warn!("[cache] 本地封面落盘失败：{}", err))
        .ok()?;
    let path_hash = format!(
        "{:x}",
        md5::compute(source_path.to_string_lossy().as_bytes())
    );
    let data_hash = format!("{:x}", md5::compute(data));
    let file_name = format!("{}-{}.{}", path_hash, &data_hash[..8], ext);
    let cover_path = dir.join(&file_name);

    if cover_path.exists() {
        return Some(cover_path.to_string_lossy().to_string());
    }
    std::fs::create_dir_all(&dir)
        .inspect_err(|err| {
            log::warn!(
                "[cache] 本地封面落盘失败：创建封面缓存目录 {} 失败: {}",
                dir.display(),
                err
            )
        })
        .ok()?;

    // 原子落盘：半截文件会被当成有效封面长期沿用
    let temp_path = dir.join(format!("{}.{}.tmp", file_name, unique_temp_suffix()));
    if let Err(err) = std::fs::write(&temp_path, data) {
        log::warn!(
            "[cache] 本地封面落盘失败：写入 {} 失败: {}",
            temp_path.display(),
            err
        );
        // 尽力清理半截临时文件：它可能根本没建出来，删不掉也由启动清理兜底。
        let _ = std::fs::remove_file(&temp_path);
        return None;
    }
    if let Err(err) = std::fs::rename(&temp_path, &cover_path) {
        log::warn!(
            "[cache] 本地封面落盘失败：提交 {} 失败: {}",
            cover_path.display(),
            err
        );
        // 同上：尽力清理。
        let _ = std::fs::remove_file(&temp_path);
        return None;
    }
    Some(cover_path.to_string_lossy().to_string())
}

/// 单条缓存写入结果：`(路径, 是否本次新写入)`。命中（false）时调用方不必再跑容量清理。
async fn cache_remote_file(
    url: String,
    cache_key: String,
    cache_dir: PathBuf,
    allowed_exts: &[&str],
    min_bytes: u64,
    fallback_ext: &str,
    label: &str,
) -> Result<(String, bool), String> {
    let url = ensure_remote_cache_url(&url, label)?;
    let key = sanitized_cache_key(&cache_key)?;

    if let Some(path) = find_cached_file(&cache_dir, &key, allowed_exts, min_bytes, true)? {
        return Ok((path.to_string_lossy().to_string(), false));
    }

    std::fs::create_dir_all(&cache_dir)
        .map_err(|err| format!("创建{}缓存目录失败: {}", label, err))?;

    let client = crate::net::media_client(MEDIA_CACHE_UA, "媒体缓存")
        .map_err(|err| format!("创建{}下载客户端失败: {}", label, err))?;

    let mut response = client
        .get(url.clone())
        .header(USER_AGENT, MEDIA_CACHE_UA)
        .header(ACCEPT, "*/*")
        .header(ACCEPT_LANGUAGE, "zh-CN,zh;q=0.9,en;q=0.8")
        .send()
        .await
        .map_err(|err| format!("请求{}失败: {}", label, err))?;

    if !response.status().is_success() {
        return Err(format!("{}下载失败: HTTP {}", label, response.status()));
    }

    let fallback = extension_from_url(&url, allowed_exts, fallback_ext);
    let content_type = response
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok());
    // 与 downloads.rs 同一判定：文本类 Content-Type 直接拒绝，别让几十字节的
    // 200 错误页落盘成 .mp3 再靠查询侧体积门槛事后清（那是第二道防线，不是守门员）。
    if is_textual_content_type(content_type.unwrap_or("")) {
        return Err(format!(
            "{}返回的不是媒体文件（Content-Type: {}），可能已失效或无版权",
            label,
            content_type.unwrap_or("")
        ));
    }
    let ext = extension_from_content_type(content_type, allowed_exts, &fallback);
    let path = cache_dir.join(format!("{}.{}", key, ext));
    // 每个下载任务写自己的临时文件：并发任务之间不会互相踩写字节。
    let temp_path = cache_dir.join(format!("{}.{}.download", key, unique_temp_suffix()));
    let mut temp_guard = TempFileGuard::new(temp_path.clone());

    // 用 tokio 的异步文件：异步 fn 里每个 chunk 都做同步 write_all 会占住
    // tokio worker（多首并发预缓存时其它 IPC 一起变慢）。
    let mut writer = tokio::io::BufWriter::with_capacity(
        1024 * 1024,
        tokio::fs::File::create(&temp_path)
            .await
            .map_err(|err| format!("创建{}缓存文件失败: {}", label, err))?,
    );
    let mut downloaded = 0u64;
    // 内容嗅探与 downloads.rs 一致：判定前攒够 SNIFF_BYTES（CDN 可能把错误页拆成小片），
    // 嗅探命中即在写盘前失败，TempFileGuard 清掉残片。
    let mut sniff_buffer: Vec<u8> = Vec::new();
    let mut sniffed = false;
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|err| format!("读取{}数据失败: {}", label, err))?
    {
        if !sniffed {
            sniff_buffer.extend_from_slice(&chunk);
            if sniff_buffer.len() >= SNIFF_BYTES {
                sniffed = true;
                if looks_like_text_payload(&sniff_buffer) {
                    return Err(format!("{}返回的是网页/文本而不是媒体文件", label));
                }
            }
        }
        writer
            .write_all(&chunk)
            .await
            .map_err(|err| format!("写入{}缓存失败: {}", label, err))?;
        downloaded += chunk.len() as u64;
        // 出站地址已被 assert_public_url 限定公网，但失控 CDN / 误配音源仍可能
        // 返回超大响应。写循环里累计检查（与 downloads.rs 的 MAX_DOWNLOAD_SIZE 同量级），
        // 超限即失败，TempFileGuard 负责清掉残片。
        if downloaded > MAX_CACHE_FILE_BYTES {
            return Err(format!("{}超过单个缓存文件大小上限", label));
        }
    }

    if downloaded == 0 {
        return Err(format!("{}下载为空", label));
    }
    // 整个响应比 SNIFF_BYTES 还短：提交前再嗅探一次。
    if !sniffed && looks_like_text_payload(&sniff_buffer) {
        return Err(format!("{}返回的是网页/文本而不是媒体文件", label));
    }
    writer
        .flush()
        .await
        .map_err(|err| format!("保存{}缓存失败: {}", label, err))?;
    drop(writer);
    // rename 仍是阻塞 IO，放线程池收尾。
    let temp_for_rename = temp_path.clone();
    let final_for_rename = path.clone();
    let label_owned = label.to_string();
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        // 直接 rename 覆盖（Windows 上等价于 MOVEFILE_REPLACE_EXISTING）：
        // 先 remove 会制造「目标已删、新文件未就位」的空窗，并发下载时还会
        // 误删另一个任务刚提交的文件。
        std::fs::rename(&temp_for_rename, &final_for_rename)
            .map_err(|err| format!("完成{}缓存失败: {}", label_owned, err))
    })
    .await
    .map_err(|err| format!("{}缓存收尾任务失败: {}", label, err))??;
    temp_guard.disarm();

    Ok((path.to_string_lossy().to_string(), true))
}

fn media_cache_stats(app: &AppHandle) -> Result<MediaCacheStats, String> {
    let audio_cache_size = path_size(&song_audio_cache_dir(app)?)?;
    let cover_cache_size = path_size(&song_cover_cache_dir(app)?)?;
    Ok(MediaCacheStats {
        audio_cache_size,
        cover_cache_size,
        total_size: audio_cache_size.saturating_add(cover_cache_size),
    })
}

#[tauri::command]
pub async fn get_media_cache_stats(app: AppHandle) -> Result<MediaCacheStats, String> {
    // 全目录 walkdir（音频 2GiB + 封面 512MiB 上限）是重 IO：放进阻塞线程池，
    // 否则同步 command 在主线程执行，打开设置页就能卡住 UI。
    tauri::async_runtime::spawn_blocking(move || media_cache_stats(&app))
        .await
        .map_err(|err| format!("统计任务失败: {}", err))?
}

/// 缓存目录容量清理：目录总大小超上限时按 modified time 从最旧开始删，直到回到上限内。
/// 单个文件删除失败（被占用/权限不足）跳过继续，不影响下载主流程。
/// 命中缓存时会刷新 mtime（见 `touch_cache_file`），因此这里的“最旧”是真正的 LRU。
/// 写入一律走「临时文件 + rename」，这里跳过 `.download` / `.tmp`，不会误删进行中的写入。
/// 容量清理是整目录遍历 + 逐个删除：放进阻塞池，别占住 tokio worker。
/// 清理失败不能影响已经成功的缓存写入，只记日志。
async fn sweep_cache_async(cache_dir: PathBuf, max_bytes: u64) {
    if let Err(err) =
        tauri::async_runtime::spawn_blocking(move || enforce_cache_limit(&cache_dir, max_bytes))
            .await
    {
        log::warn!("缓存容量清理任务失败（不影响本次写入）: {}", err);
    }
}

/// 逐项删除缓存目录内容。
///
/// remove_dir_all 在 Windows 上撞到正在写入的文件会整体失败，目录停在删了一半的状态，
/// 设置页直接报错。改成 best-effort：删不掉的跳过（进行中的写入由 TempFileGuard 与
/// 启动清理收口），绝不把整次清理变成失败。
fn clear_cache_dir_best_effort(cache_dir: &Path) {
    let Ok(entries) = std::fs::read_dir(cache_dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let result = if path.is_dir() {
            std::fs::remove_dir_all(&path)
        } else {
            std::fs::remove_file(&path)
        };
        if let Err(err) = result {
            log::warn!("清理缓存项失败（跳过）{}: {}", path.display(), err);
        }
    }
}

fn enforce_cache_limit(cache_dir: &Path, max_bytes: u64) {
    let Ok(entries) = std::fs::read_dir(cache_dir) else {
        return; // 目录不存在视为缓存为空
    };

    let mut files: Vec<(PathBuf, u64, SystemTime)> = Vec::new();
    let mut total_size = 0u64;
    for entry in entries.flatten() {
        let Ok(metadata) = entry.metadata() else {
            continue;
        };
        if !metadata.is_file() {
            continue;
        }
        let path = entry.path();
        if is_temp_cache_file(&path) {
            continue;
        }
        let size = metadata.len();
        let modified = metadata.modified().unwrap_or(SystemTime::UNIX_EPOCH);
        total_size = total_size.saturating_add(size);
        files.push((path, size, modified));
    }

    if total_size <= max_bytes {
        return;
    }

    // oldest first，从最旧开始淘汰
    files.sort_by_key(|&(_, _, modified)| modified);
    for (path, size, _) in files {
        if total_size <= max_bytes {
            break;
        }
        if std::fs::remove_file(&path).is_ok() {
            total_size = total_size.saturating_sub(size);
        }
    }
}

/// 写入中的临时文件（下载 / 封面落盘），不能被容量清理当成完整文件删掉。
fn is_temp_cache_file(path: &Path) -> bool {
    matches!(
        path.extension().and_then(|ext| ext.to_str()),
        Some("download") | Some("tmp")
    )
}

/// 启动时清理「写入中断」留下的临时文件（`.download` / `.tmp`）。
///
/// 正常失败路径由 `TempFileGuard` 清掉临时文件，但进程被强杀、断电、蓝屏时 Drop
/// 不会执行，残片就永久留在缓存目录里：`enforce_cache_limit` 会跳过它们（避免误删
/// 正在写入的文件），于是既不参与淘汰、又计入「资源缓存已用体积」——用户看到的上限
/// 被一批永远用不上的半截文件占着。
///
/// 24 小时门槛是安全边界：本次启动刚创建的临时文件可能正在写入，绝不能动；
/// 一天前的临时文件不可能还有活的写入者（下载任务不会跨进程存活）。
/// 返回删掉的文件数，供调用方决定是否记日志。
fn sweep_stale_temp_files(cache_dir: &Path, max_age: std::time::Duration) -> u64 {
    let Ok(entries) = std::fs::read_dir(cache_dir) else {
        return 0;
    };
    let cutoff = SystemTime::now()
        .checked_sub(max_age)
        .unwrap_or(SystemTime::UNIX_EPOCH);
    let mut removed = 0u64;
    for entry in entries.flatten() {
        let path = entry.path();
        if !is_temp_cache_file(&path) {
            continue;
        }
        let Ok(metadata) = entry.metadata() else {
            continue;
        };
        if !metadata.is_file() {
            continue;
        }
        let modified = metadata.modified().unwrap_or(SystemTime::UNIX_EPOCH);
        if modified > cutoff {
            continue;
        }
        if std::fs::remove_file(&path).is_ok() {
            removed = removed.saturating_add(1);
        }
    }
    removed
}

/// 命中缓存时刷新 mtime，让按时间淘汰成为真正的 LRU。
/// 失败无所谓（被占用 / 无写权限），淘汰退化为 FIFO，不影响本次命中。
fn touch_cache_file(path: &Path) {
    let Ok(file) = std::fs::File::options().write(true).open(path) else {
        return;
    };
    let _ = file.set_modified(SystemTime::now());
}

#[tauri::command]
pub async fn cache_remote_audio(
    app: AppHandle,
    url: String,
    cache_key: String,
) -> Result<String, String> {
    let dir = song_audio_cache_dir(&app)?;
    let (path, written) = cache_remote_file(
        url,
        cache_key,
        dir.clone(),
        AUDIO_CACHE_EXTS,
        MIN_AUDIO_CACHE_BYTES,
        "mp3",
        "歌曲音频",
    )
    .await?;
    // 容量清理是一次全目录遍历：只有真的写了新文件才值得跑，命中缓存的播放请求不走这里。
    if written {
        sweep_cache_async(dir, SONG_AUDIO_CACHE_MAX_BYTES).await;
    }
    Ok(path)
}

/// 启动时的缓存守卫（由 `main.rs` 的 setup 在后台线程调用）。
///
/// `enforce_cache_limit` 只在写入新缓存后调用，所以「上次运行写超上限、之后没再写」
/// 的目录会一直超着；移动端有等价的启动清理（`autoCleanCache`），桌面端此前没有。
/// 命中缓存会刷新 mtime，因此这里淘汰掉的确实是最不常访问的那些。
///
/// 顺序：先清掉过期临时文件（它们不参与容量统计，也不该占着磁盘），再按容量淘汰。
pub fn sweep_caches(app: &AppHandle) {
    let (Ok(audio_dir), Ok(cover_dir)) = (song_audio_cache_dir(app), song_cover_cache_dir(app))
    else {
        return; // 目录取不到就跳过：缓存守卫不该影响启动
    };
    let stale_removed = sweep_stale_temp_files(&audio_dir, STALE_TEMP_CACHE_AGE)
        .saturating_add(sweep_stale_temp_files(&cover_dir, STALE_TEMP_CACHE_AGE));
    if stale_removed > 0 {
        tauri_plugin_log::log::info!(
            "[cache] 启动清理：删除 {} 个超过 {} 小时的下载残片",
            stale_removed,
            STALE_TEMP_CACHE_AGE.as_secs() / 3600
        );
    }
    enforce_cache_limit(&audio_dir, SONG_AUDIO_CACHE_MAX_BYTES);
    enforce_cache_limit(&cover_dir, SONG_COVER_CACHE_MAX_BYTES);
}

/// 命中的媒体缓存条目：文件路径 + 体积。
///
/// 前端要靠 `bytes` 做两件事：判断落盘的是不是「试听片段」（见 @lx/core stream-integrity），
/// 以及配合下面的体积门槛把残包挡在播放器之外。
#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CachedMedia {
    pub path: String,
    pub bytes: u64,
}

#[tauri::command]
pub async fn cache_remote_image(
    app: AppHandle,
    url: String,
    cache_key: String,
) -> Result<String, String> {
    let dir = song_cover_cache_dir(&app)?;
    let (path, written) = cache_remote_file(
        url,
        cache_key,
        dir.clone(),
        COVER_CACHE_EXTS,
        MIN_COVER_CACHE_BYTES,
        "jpg",
        "封面图片",
    )
    .await?;
    // 封面缓存此前无上限，长期使用会无限增长（本地音乐的内嵌封面也落在这里）
    if written {
        sweep_cache_async(dir, SONG_COVER_CACHE_MAX_BYTES).await;
    }
    Ok(path)
}

/// 只查缓存、不发起下载。
///
/// 播放路径用它区分「已缓存 → 直接放本地文件」与「未缓存 → 先播远端、后台落盘」，
/// 避免把整首歌下载完才开始播放。
/// 查询侧的统一判定：先找文件，再按体积门槛校验；残包（体积不够）直接清掉并按未命中返回。
///
/// 抽成纯函数是为了能在单测里用临时目录同时覆盖「来不及下完的残包」与正常文件两种情况。
fn inspect_cached_file(
    cache_dir: &Path,
    key: &str,
    allowed: &[&str],
    min_bytes: u64,
) -> Result<Option<CachedMedia>, String> {
    let Some(path) = find_cached_file(cache_dir, key, allowed, min_bytes, true)? else {
        return Ok(None);
    };
    let bytes = match std::fs::metadata(&path) {
        Ok(meta) => meta.len(),
        // 与残包清理 / 容量淘汰并发时，文件可能刚在 find 与 stat 之间被删：
        // 按未命中处理而不是把一次播放误判成失败
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(format!("读取缓存文件失败: {}", err)),
    };
    Ok(Some(CachedMedia {
        path: path.to_string_lossy().to_string(),
        bytes,
    }))
}

/// 查询已落盘的媒体缓存（不发起下载）。
///
/// 播放路径用它区分「已缓存 → 直接放本地文件」与「未缓存 → 先播远端、后台落盘」，
/// 避免把整首歌下载完才开始播放；返回的体积供前端判断「这是不是一个试听片段」。
#[tauri::command]
pub fn lookup_cached_media(
    app: AppHandle,
    kind: String,
    cache_key: String,
) -> Result<Option<CachedMedia>, String> {
    let (cache_dir, allowed, min_bytes) = media_kind_config(&app, &kind)?;
    let key = sanitized_cache_key(&cache_key)?;
    inspect_cached_file(&cache_dir, &key, allowed, min_bytes)
}

fn inspect_first_audio(
    dir: &Path,
    keys: &[String],
    allowed: &[&str],
    min_bytes: u64,
) -> Result<Option<(usize, CachedMedia)>, String> {
    for (index, key) in keys.iter().enumerate() {
        let key = sanitized_cache_key(key)?;
        if let Some(hit) = inspect_cached_file(dir, &key, allowed, min_bytes)? {
            return Ok(Some((index, hit)));
        }
    }
    Ok(None)
}

/// 顺序由播放策略决定。只刷新首个命中的访问时间。
#[tauri::command]
pub async fn lookup_first_cached_audio(
    app: AppHandle,
    cache_keys: Vec<String>,
) -> Result<Option<(usize, CachedMedia)>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (dir, allowed, min_bytes) = media_kind_config(&app, "audio")?;
        inspect_first_audio(&dir, &cache_keys, allowed, min_bytes)
    })
    .await
    .map_err(|err| format!("批量查询缓存失败: {}", err))?
}

/// 按 key 删除单条媒体缓存，返回是否真的删掉了文件。
///
/// 存在的理由：`clear_media_cache` 只能整体清空，而试听片段 / 坏链需要「按曲定向失效」——
/// 只清前端 URL 缓存不够，磁盘上的音频文件还在，
/// 而 `lookup_cached_media` 命中它就直接返回，下次播放仍会命中同一个试听片段。
#[tauri::command]
pub fn remove_cached_media(
    app: AppHandle,
    kind: String,
    cache_key: String,
) -> Result<bool, String> {
    let (cache_dir, allowed, _min_bytes) = media_kind_config(&app, &kind)?;
    let key = sanitized_cache_key(&cache_key)?;
    // 同一个 key 可能因为不同 Content-Type 落成多个扩展名（.mp3 / .flac ...）。
    // 只删第一个会让残留文件在下次 lookup 时复活，前端以为「已删除」其实还在播旧文件。
    let mut removed = false;
    for ext in allowed {
        let path = cache_dir.join(format!("{}.{}", key, ext));
        match std::fs::remove_file(&path) {
            Ok(()) => removed = true,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
            Err(err) => return Err(format!("删除媒体缓存失败: {}", err)),
        }
    }
    Ok(removed)
}

/// 只清理资源缓存（音频与封面文件），保留播放地址 / 歌词等元信息缓存。
///
/// 与设置页的两组缓存一一对应：这里对应「资源缓存」；播放地址与歌词由前端
/// 各自的清理入口处理（都在 `library` 的 `cache` 命名空间内），互不影响。
#[tauri::command]
pub async fn clear_media_cache(app: AppHandle) -> Result<MediaCacheStats, String> {
    // remove_dir_all 与随后的统计都是重 IO，理由同 get_media_cache_stats
    tauri::async_runtime::spawn_blocking(move || {
        for cache_dir in [song_audio_cache_dir(&app)?, song_cover_cache_dir(&app)?] {
            clear_cache_dir_best_effort(&cache_dir);
        }
        media_cache_stats(&app)
    })
    .await
    .map_err(|err| format!("清理任务失败: {}", err))?
}

#[cfg(test)]
mod cache_lookup_tests {
    use super::*;

    /// 缓存写入路径与 downloads.rs 共用同一份文本判定：文本类 Content-Type 与
    /// 文本负载都必须被拒。这些判定在 `cache_remote_file` 的写盘路径里先于落盘生效，
    /// 200 错误页不会变成 `.mp3` 再靠查询侧体积门槛事后清。
    #[test]
    fn textual_content_is_rejected_by_the_shared_payload_checks() {
        use super::super::shared::{is_textual_content_type, looks_like_text_payload};

        // 文本类 Content-Type 一律拒绝（cache_remote_file 在写盘前先查响应头）。
        for content_type in [
            "text/html",
            "text/plain; charset=utf-8",
            "application/json",
            "application/xml",
            "text/html;charset=UTF-8",
        ] {
            assert!(
                is_textual_content_type(content_type),
                "{} 必须判为文本",
                content_type
            );
        }
        // 媒体类型与缺省不拒绝。
        assert!(!is_textual_content_type("audio/mpeg"));
        assert!(!is_textual_content_type("application/octet-stream"));
        assert!(!is_textual_content_type(""));

        // 内容嗅探兜住 Content-Type 缺失或谎报的情况。
        assert!(looks_like_text_payload(b"<!doctype html><html><body>404</body></html>"));
        assert!(looks_like_text_payload(b"\xEF\xBB\xBF<html><body>error</body></html>"));
        assert!(looks_like_text_payload(b"{\"code\":403}"));
        // 短于 SNIFF_BYTES 的整段响应同样能被提交前嗅探拦住。
        assert!(looks_like_text_payload(b"<?xml version=\"1.0\"?><error/>"));
        // 正常音频开头（含 ID3/自定义头）不误杀。
        assert!(!looks_like_text_payload(b"ID3\x04\x00\x00\x00\x00\x00\x00...."));
        assert!(!looks_like_text_payload(&[0u8; 64]));
        assert!(!looks_like_text_payload(b""));
    }

    /// 残包（下载中断留下的几十字节文件）必须按未命中处理并顺手清掉；
    /// 正常体积的文件要带出字节数，前端据此判定「落盘的试听片段」。
    #[test]
    fn rejects_stub_files_and_reports_bytes() {
        let dir =
            std::env::temp_dir().join(format!("auralflow-cache-lookup-{}", unique_temp_suffix()));
        std::fs::create_dir_all(&dir).unwrap();

        let stub = dir.join("wy-1-audio-flac.mp3");
        std::fs::write(&stub, vec![0u8; 74]).unwrap();
        let hit =
            inspect_cached_file(&dir, "wy-1-audio-flac", &["mp3"], MIN_AUDIO_CACHE_BYTES).unwrap();
        assert!(hit.is_none(), "74 字节的残包不能算命中");
        assert!(!stub.exists(), "残包应当被清掉，否则每次查询都会再命中一次");

        let good = dir.join("wy-2-audio-builtinNetease-320k.mp3");
        std::fs::write(&good, vec![0u8; (MIN_AUDIO_CACHE_BYTES + 10) as usize]).unwrap();
        let hit = inspect_cached_file(
            &dir,
            "wy-2-audio-builtinNetease-320k",
            &["mp3"],
            MIN_AUDIO_CACHE_BYTES,
        )
        .unwrap()
        .expect("正常体积的文件应当命中");
        assert_eq!(hit.bytes, MIN_AUDIO_CACHE_BYTES + 10);
        assert!(hit.path.ends_with("wy-2-audio-builtinNetease-320k.mp3"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 体积门槛只在一处判：写入路径（`cache_remote_file` 的命中分支）与查询路径
    /// （`inspect_cached_file`）走同一个 `find_cached_file`，残包在两边都按未命中处理并清掉。
    /// 此前写入路径只判 `len > 0`，几十字节的非文本错误页会被当成有效缓存长期命中。
    #[test]
    fn write_path_treats_stub_as_miss_and_removes_it() {
        let dir =
            std::env::temp_dir().join(format!("auralflow-cache-write-{}", unique_temp_suffix()));
        std::fs::create_dir_all(&dir).unwrap();

        let stub = dir.join("wy-3-audio-flac.mp3");
        std::fs::write(&stub, vec![0u8; 74]).unwrap();
        let hit = find_cached_file(
            &dir,
            "wy-3-audio-flac",
            &["mp3"],
            MIN_AUDIO_CACHE_BYTES,
            true,
        )
        .unwrap();
        assert!(hit.is_none(), "写入路径不能把残包当成命中");
        assert!(!stub.exists(), "写入路径命中判定时也要清掉残包");

        // 0 字节文件同样按未命中处理，且不会被删除路径之外的逻辑当成有效缓存。
        let empty = dir.join("wy-4-audio-flac.mp3");
        std::fs::write(&empty, Vec::new()).unwrap();
        let hit = find_cached_file(
            &dir,
            "wy-4-audio-flac",
            &["mp3"],
            MIN_AUDIO_CACHE_BYTES,
            true,
        )
        .unwrap();
        assert!(hit.is_none(), "0 字节文件不能算命中");

        let good = dir.join("wy-5-audio-flac.mp3");
        std::fs::write(&good, vec![0u8; MIN_AUDIO_CACHE_BYTES as usize]).unwrap();
        let hit = find_cached_file(
            &dir,
            "wy-5-audio-flac",
            &["mp3"],
            MIN_AUDIO_CACHE_BYTES,
            true,
        )
        .unwrap();
        assert_eq!(hit.as_deref(), Some(good.as_path()), "达标体积的文件必须命中");

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 启动清理只动「昨天之前」的临时文件：正在写入的 `.download`、以及任何正式音频
    /// 都不能被误删。断点续传/并发下载不会跨进程存活，24 小时前的残片必然是死的。
    #[test]
    fn sweeps_only_stale_temp_files() {
        let dir =
            std::env::temp_dir().join(format!("auralflow-cache-sweep-{}", unique_temp_suffix()));
        std::fs::create_dir_all(&dir).unwrap();
        let long_ago = SystemTime::now()
            .checked_sub(std::time::Duration::from_secs(48 * 60 * 60))
            .unwrap();
        let age = |path: &std::path::Path| {
            let file = std::fs::File::options().write(true).open(path).unwrap();
            file.set_modified(long_ago).unwrap();
        };

        let stale_audio = dir.join("wy-1-audio-flac.flac.123-0-1.download");
        std::fs::write(&stale_audio, vec![0u8; 4096]).unwrap();
        age(&stale_audio);

        let stale_cover = dir.join("0123456789abcdef-abcdef12.jpg.123-1-2.tmp");
        std::fs::write(&stale_cover, vec![0u8; 512]).unwrap();
        age(&stale_cover);

        let active_download = dir.join("wy-2-audio-flac.flac.123-3-4.download");
        std::fs::write(&active_download, vec![0u8; 4096]).unwrap();

        let complete = dir.join("wy-3-audio-builtinNetease-flac.flac");
        std::fs::write(&complete, vec![0u8; 4096]).unwrap();
        age(&complete);

        assert_eq!(sweep_stale_temp_files(&dir, STALE_TEMP_CACHE_AGE), 2);
        assert!(!stale_audio.exists(), "48 小时前的音频残片应当被清掉");
        assert!(!stale_cover.exists(), "48 小时前的封面临时文件应当被清掉");
        assert!(active_download.exists(), "正在写入的临时文件不能删");
        assert!(complete.exists(), "正式缓存文件永远不归这个清理管");

        let _ = std::fs::remove_dir_all(&dir);
    }
}
