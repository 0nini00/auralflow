/**
 * @lx/tauri-bridge
 *
 * 所有 Tauri invoke 调用的类型化封装，以及 Rust 侧事件的名字与载荷类型（见文件末尾）。
 * 类型定义与 src-tauri/src/models.rs 严格对齐（#[serde(rename_all = "camelCase")]）。
 */

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

// ─── Rust 模型类型（camelCase 序列化） ─────────────────────

export interface RustAppSettings {
  theme: string;
  volume: number;
  defaultQuality: string;
  pauseOnExternalPlayback: boolean;
  playbackFailedAutoNext: boolean;
  /** 跟随系统媒体控制（SMTC）：键盘媒体键 / 系统媒体浮层 / 锁屏控制 */
  followSystemMediaControl: boolean;
  /** 任务栏缩略图按钮：悬停任务栏图标显示上一首 / 播放暂停 / 下一首 */
  taskbarThumbnails: boolean;
  wyCookie?: string | null;
  lyricPinned: boolean;
  lyricLocked: boolean;
  lyricPauseHide: boolean;
  lyricFontSize: number;
  lyricShowNextLine: boolean;
  lyricSingleLine: boolean;
  lyricMaxLineNum: number;
  lyricShowTranslation: boolean;
  lyricShowRomanization: boolean;
  lyricShowRuby: boolean;
  lyricAlign: string;
  lyricLineGap: number;
  lyricFontWeight: number;
  lyricManualOffsetMs: number;
  lyricActiveColor: string;
  /**
   * 当前行颜色是否跟随软件强调色。
   *
   * `null` = 设置文件里还没有这个字段（存量用户），由前端按旧默认色推断：
   * `lyricActiveColor` 仍是 `#ffffff` ⇒ 跟随；已被改成别的值 ⇒ 自定义。
   */
  lyricActiveColorFollowsAccent: boolean | null;
  lyricNextColor: string;
  lyricShadowColor: string;
  /** 文字描边开关（8 方向 text-shadow）。默认关，与现有光晕叠加。 */
  lyricStrokeEnabled: boolean;
  /** 下一行字号相对当前行的比例（0.4 ~ 1.0）。默认 0.78。 */
  lyricNextLineScale: number;
  /** 逐字卡拉OK 里未唱部分的颜色。 */
  lyricUnplayedColor: string;
  /** 翻译行字重（与当前行字重分开配）。 */
  lyricTranslationFontWeight: number;
  lyricTextOpacity: number;
  lyricBackgroundOpacity: number;
  lyricTextPositionX: number;
  lyricTextPositionY: number;
  lyricHoverHide: boolean;
  lyricEnableAnimation: boolean;
  lyricAnimationIntensity: string;
  immersiveLyricFontFamily: string;
  appBackgroundImagePath?: string | null;
  lyricWindowX?: number | null;
  lyricWindowY?: number | null;
  lyricWindowWidth?: number | null;
  lyricWindowHeight?: number | null;
  /** 主窗口：上次的 x（逻辑像素）。null=居中默认位置 */
  mainWindowX?: number | null;
  mainWindowY?: number | null;
  /** 侧边栏宽度（逻辑像素）。null/缺省=用默认 240 */
  sidebarWidth?: number | null;
  /** 侧边栏是否收起。缺省/false=展开 */
  sidebarCollapsed?: boolean | null;
  /** 主窗口：上次退出时是否最大化 */
  pactAccepted: boolean;
  cursorEffect: string;
  webdavUrl?: string | null;
  webdavUsername?: string | null;
  webdavPassword?: string | null;
  webdavAutoSyncPlaylists: boolean;
  customSourceAutoCheck: boolean;
  /** 关闭主窗口时最小化到托盘（false = 直接退出应用） */
  closeToTray: boolean;
  /** 启动时不显示主窗口，只保留托盘 */
  startMinimized: boolean;
  /** 是否已经回答过「关闭窗口后去哪」的首次提示（false = 下次关闭仍会问） */
  closePromptSeen: boolean;
  /** 隐藏到托盘时自动显示迷你播放器 */
  miniPlayerEnabled: boolean;
  /** 迷你播放器上次拖到的位置（逻辑像素），None = 默认右下角 */
  miniPlayerX?: number | null;
  miniPlayerY?: number | null;
}

export interface RustLyricWindowPlayerToggleResult {
  action: "opened" | "closed" | "unlocked";
  open: boolean;
  locked: boolean;
  message: string;
}

export interface RustLyricWindowPlayerUnlockResult {
  unlocked: boolean;
  open: boolean;
  locked: boolean;
}

export interface RustLyricWindowState {
  open: boolean;
  locked: boolean;
}

export interface RustAudioFile {
  id: string;
  path: string;
  title: string;
  artist: string;
  album: string;
  duration: number;
  format: string;
  size: number;
  coverData?: string | null;
  /** 封面在本地缓存中的文件路径（由 scan_directory/get_audio_info 落盘），前端用 convertFileSrc 显示 */
  coverPath?: string | null;
  lyrics?: string | null;
}

export interface RustCloudFileDigest {
  md5: string;
  size: number;
}

export interface RustCloudUploadProgressEvent {
  taskId: string;
  uploaded: number;
  total: number;
  progress: number;
}

export interface RustDownloadProgressEvent {
  taskId: string;
  downloaded: number;
  total?: number | null;
  progress: number;
  speed: number;
}

export interface RustDownloadCompletedEvent {
  taskId: string;
  savedPath: string;
  total: number;
}

export interface RemoteMediaCacheOptions {
  url: string;
  cacheKey: string;
}

export interface MediaCacheStats {
  audioCacheSize: number;
  coverCacheSize: number;
  totalSize: number;
}

// ─── 类型化 invoke 封装 ─────────────────────────────────

/** 加载设置 */
export async function loadSettings(): Promise<RustAppSettings> {
  return invoke<RustAppSettings>("load_settings");
}

/** 部分更新设置 */
export async function patchSettings(patch: Partial<RustAppSettings>): Promise<RustAppSettings> {
  return invoke<RustAppSettings>("patch_settings", { patch });
}

/**
 * 把 `keys` 列出的顶层字段恢复成默认值。默认值只在 Rust 的 `AppSettings::default()` 定义，
 * 前端只说恢复哪些字段、不带值；字段名不存在会被 Rust 拒绝。
 */
export async function resetSettings(keys: ReadonlyArray<keyof RustAppSettings>): Promise<RustAppSettings> {
  return invoke<RustAppSettings>("reset_settings", { keys });
}

/** 主窗口完成退出前持久化后应答；错误会取消本次退出。 */
export async function completeAppQuit(requestId: string, error: string | null): Promise<void> {
  await invoke<void>('complete_app_quit', { requestId, error });
}

/**
 * 回答「关闭窗口后去哪」：`tray` 最小化到托盘，`quit` 退出应用。
 * `remember` 为 true 时同时写入 closeToTray 与 closePromptSeen（之后不再提问）。
 */
export async function resolveCloseRequest(
  action: "tray" | "quit",
  remember: boolean,
): Promise<void> {
  await invoke("resolve_close_request", { action, remember });
}

/**
 * 报告「确认框已经画出来了」，让 Rust 侧取消「无人应答就关到托盘」的兜底。
 * 弹窗一出现就调用：用户要在框里读多久、想多久都不该让窗口自己消失。
 */
export async function ackCloseRequest(): Promise<void> {
  await invoke("ack_close_request");
}

// ─── 迷你播放器 ─────────────────────────────────────────────

/** 切换迷你播放器显隐，返回切换后是否显示 */
export async function toggleMiniPlayer(): Promise<boolean> {
  return invoke<boolean>("toggle_mini_player");
}

/** 收起迷你播放器（右键菜单「关闭迷你播放器」走 Rust，前端也可主动调） */
export async function hideMiniPlayer(): Promise<void> {
  await invoke<void>("hide_mini_player");
}

/** 显示主窗口并聚焦，同时收起迷你播放器（双击迷你条 / 托盘左键） */
export async function showMainWindow(): Promise<void> {
  await invoke<void>("show_main_window");
}

/** 在迷你播放器上右键：弹出原生菜单（显示主窗口 / 关闭迷你播放器 / 退出） */
export async function showMiniPlayerMenu(): Promise<void> {
  await invoke<void>("show_mini_player_menu");
}

/** 追加一行诊断日志到 app_data_dir/debug.log（失败静默忽略） */
export function debugLog(message: string): void {
  void invoke("debug_log", { message }).catch(() => undefined);
}

/** 用系统文件管理器打开运行日志目录（app_log_dir，与 tauri-plugin-log 落盘位置一致） */
export async function openLogDir(): Promise<void> {
  await invoke<void>("open_log_dir");
}

export async function readRecentLog(): Promise<string> {
  return invoke<string>("read_recent_log");
}

/** 扫描本地目录 */
export async function scanDirectory(path: string): Promise<RustAudioFile[]> {
  return invoke<RustAudioFile[]>("scan_directory", { path });
}

/** 获取单个音频文件信息 */
export async function getAudioInfo(path: string): Promise<RustAudioFile> {
  return invoke<RustAudioFile>("get_audio_info", { path });
}

/** 写入音频元数据（标题/艺术家/专辑），未传字段保持不变 */
export async function setAudioMetadata(
  path: string,
  fields: { title?: string; artist?: string; album?: string },
): Promise<void> {
  await invoke<void>("set_audio_metadata", {
    path,
    title: fields.title ?? null,
    artist: fields.artist ?? null,
    album: fields.album ?? null,
  });
}

/** 写入封面图片，coverData 为 data URL（data:image/...;base64,...） */
export async function setAudioCover(path: string, coverData: string): Promise<void> {
  await invoke<void>("set_audio_cover", { path, coverData });
}

/** 写入内嵌歌词（LRC/纯文本），空串清除 */
export async function setAudioLyrics(path: string, lyrics: string): Promise<void> {
  await invoke<void>("set_audio_lyrics", { path, lyrics });
}

/** 下载远程文件到本地目录，返回保存路径 */
/**
 * 下载远端音频到本地。
 *
 * `headers` 只用于防盗链相关的请求头（Rust 侧按 referer / origin / user-agent
 * 白名单过滤），wy/tx 的 CDN 缺 Referer 会直接 403。
 */
export async function downloadFile(
  taskId: string,
  url: string,
  directory: string,
  fileName: string,
  headers?: Record<string, string>,
): Promise<string> {
  return invoke<string>("download_file", { taskId, url, directory, fileName, headers });
}

export async function cancelDownload(taskId: string): Promise<boolean> {
  return invoke<boolean>("cancel_download", { taskId });
}

/** 流式计算本地音频文件的 MD5 与实际大小。 */
export async function cloudFileMd5(path: string): Promise<RustCloudFileDigest> {
  return invoke<RustCloudFileDigest>("cloud_file_md5", { path });
}

/** 解析 NOS 上传服务器；返回的 base 由前端用共享模型拼完整地址。 */
export async function cloudUploadLbs(bucket: string): Promise<string> {
  return invoke<string>("cloud_upload_lbs", { bucket });
}

/** 把本地文件流式直传到 NOS，进度通过 cloud-upload-progress 事件上报。 */
export async function cloudUploadFile(
  taskId: string,
  path: string,
  uploadUrl: string,
  token: string,
  md5: string,
  mimeType: string,
  fileSize: number,
): Promise<void> {
  await invoke<void>("cloud_upload_file", {
    taskId,
    path,
    uploadUrl,
    token,
    md5,
    mimeType,
    fileSize,
  });
}

export async function cancelCloudUpload(taskId: string): Promise<boolean> {
  return invoke<boolean>("cancel_cloud_upload", { taskId });
}


/** 写入下载目录里的文本文件，用于同名 LRC 等下载附属文件 */
export async function writeDownloadTextFile(
  directory: string,
  fileName: string,
  contents: string,
): Promise<string> {
  return invoke<string>("write_download_text_file", { directory, fileName, contents });
}

/** 下载普通在线歌曲音频到本地缓存，返回缓存文件路径 */
export async function cacheRemoteAudio(options: RemoteMediaCacheOptions): Promise<string> {
  return invoke<string>("cache_remote_audio", {
    url: options.url,
    cacheKey: options.cacheKey,
  });
}

/** 下载远程封面图到本地缓存，返回缓存文件路径 */
export async function cacheRemoteImage(options: RemoteMediaCacheOptions): Promise<string> {
  return invoke<string>("cache_remote_image", {
    url: options.url,
    cacheKey: options.cacheKey,
  });
}

/** 命中的本地媒体缓存：文件路径与体积（体积用于判定试听片段与残包） */
export interface CachedMedia {
  path: string;
  bytes: number;
}

export interface CachedAudioFile extends CachedMedia { key: string; modifiedAt: number }
export async function listCachedAudio(): Promise<CachedAudioFile[]> {
  return invoke<CachedAudioFile[]>('list_cached_audio');
}

/** 只查本地媒体缓存，不发起下载；未命中返回 null */
export async function lookupCachedMedia(
  kind: "audio" | "cover",
  cacheKey: string,
): Promise<CachedMedia | null> {
  return invoke<CachedMedia | null>("lookup_cached_media", { kind, cacheKey });
}

export function lookupFirstCachedAudio(cacheKeys: string[]): Promise<[number, CachedMedia] | null> {
  return invoke("lookup_first_cached_audio", { cacheKeys });
}

/** 按 key 删除单条媒体缓存；返回是否真的删掉了文件 */
export async function removeCachedMedia(
  kind: "audio" | "cover",
  cacheKey: string,
): Promise<boolean> {
  return invoke<boolean>("remove_cached_media", { kind, cacheKey });
}

/** 获取媒体资源缓存占用（音频 + 封面） */
export async function getMediaCacheStats(): Promise<MediaCacheStats> {
  return invoke<MediaCacheStats>("get_media_cache_stats");
}

/** 清空媒体资源缓存（音频 + 封面），保留播放地址与歌词等元信息缓存 */
export async function clearMediaCache(): Promise<MediaCacheStats> {
  return invoke<MediaCacheStats>("clear_media_cache");
}

// ─── zlib 压缩 / 出站 HTTP 代理 ────────────────────

export type ZlibFormat = "deflate" | "deflate-raw" | "gzip";

/** Rust 侧 zlib_inflate / zlib_deflate（commands/compression.rs），Web API 不可用时的兜底。 */
export async function zlibInflate(data: number[], format: ZlibFormat): Promise<number[]> {
  return invoke<number[]>("zlib_inflate", { data, format });
}

export async function zlibDeflate(data: number[], format: ZlibFormat): Promise<number[]> {
  return invoke<number[]>("zlib_deflate", { data, format });
}

/** proxy_http_request 的选项（对应 Rust 的 ProxyRequestOptions，camelCase）。 */
export interface ProxyHttpRequestOptions {
  requestId?: string | null;
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  maxBytes?: number;
  /** `text`（默认）或 `base64`：二进制响应必须用 base64。 */
  responseType?: "text" | "base64";
}

/** proxy_http_request 的响应（对应 Rust 的 ProxyResponse，camelCase）。 */
export interface ProxyHttpResponse {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  body: string;
}

/**
 * 运行时可配置目标的出站 HTTP（outbound.rs）：WebDAV / 自定义音源的任意目标
 * 无法用 plugin-http 的静态白名单表达。SSRF 判定与重定向校验都在 Rust 侧完成。
 */
export async function proxyHttpRequest(options: ProxyHttpRequestOptions): Promise<ProxyHttpResponse> {
  return invoke<ProxyHttpResponse>("proxy_http_request", { options });
}

/** 请求发出前登记 requestId；若请求最终没带这个 id 发出，条目由 Rust 侧 TTL 清理。 */
export async function registerProxyHttpRequest(requestId: string): Promise<void> {
  await invoke<void>("register_proxy_http_request", { requestId });
}

/** abort 时通知 Rust 侧取消在途请求。 */
export async function cancelProxyHttpRequest(requestId: string): Promise<void> {
  await invoke<void>("cancel_proxy_http_request", { requestId });
}

// ─── 用户数据持久化（B-mid） ────────────────────

/** 用户数据命名空间 */
export type LibraryNamespace =
  | "favorites"
  | "playlists"
  | "library"
  | "customSources"
  | "recent"
  | "cache"
  | "dailyRecommend"
  | "playback"
  // 云盘列表缓存（只存列表与容量，带保鲜期；见 services/cloudDriveCache）。
  | "cloudDrive"
  | "audioIndex"
  | "listeningStats"
  // WebDAV 同步大数据（云端歌单引用与同步前本地备份），落盘规避 WebView localStorage 配额。
  | "webdavCloudRefs"
  | "webdavBackup";

/** 读取某个 namespace；文件不存在或为空返回 null */
export async function libraryLoad<T = unknown>(
  namespace: LibraryNamespace,
): Promise<T | null> {
  const value = await invoke<T | null>("library_load", { namespace });
  return value ?? null;
}

/** 写入某个 namespace（整体覆盖） */
export async function librarySave(
  namespace: LibraryNamespace,
  value: unknown,
): Promise<void> {
  await invoke<void>("library_save", { namespace, value });
}

export interface ListeningStatsArchive {
  months: Record<string, unknown>;
  legacy: unknown;
}

export async function loadListeningStats(): Promise<ListeningStatsArchive> {
  return invoke<ListeningStatsArchive>("listening_stats_load");
}

export async function saveListeningStatsMonth(month: string, events: unknown): Promise<void> {
  await invoke<void>("listening_stats_save_month", { month, events });
}

/** 重置单个 namespace */
export async function libraryReset(namespace: LibraryNamespace): Promise<void> {
  await invoke<void>("library_reset", { namespace });
}

// ─── 桌面歌词窗口 ────────────────────

/** 切换桌面歌词窗口；返回 true=已打开，false=已关闭 */
export async function toggleLyricWindow(): Promise<boolean> {
  return invoke<boolean>("toggle_lyric_window");
}

/** 播放器按钮专用切换：未开则开，已开未锁则关，已开已锁则先解锁 */
export async function toggleLyricWindowFromPlayer(): Promise<RustLyricWindowPlayerToggleResult> {
  return invoke<RustLyricWindowPlayerToggleResult>("toggle_lyric_window_from_player");
}

/** 播放器按钮第一步：如果桌面歌词已锁定则只解锁，不关闭 */
export async function unlockLyricWindowFromPlayer(): Promise<RustLyricWindowPlayerUnlockResult> {
  return invoke<RustLyricWindowPlayerUnlockResult>("unlock_lyric_window_from_player");
}

/** 查询桌面歌词窗口状态，以 Rust 后端运行时状态为准 */
export async function getLyricWindowState(): Promise<RustLyricWindowState> {
  return invoke<RustLyricWindowState>("get_lyric_window_state");
}

/** 标记桌面歌词即将锁定，供播放器按钮处理后端状态滞后 */
export async function prepareLyricWindowLock(): Promise<number> {
  return invoke<number>("prepare_lyric_window_lock");
}

/** 查询桌面歌词窗口是否已打开 */
export async function isLyricWindowOpen(): Promise<boolean> {
  return invoke<boolean>("is_lyric_window_open");
}

/** 设置桌面歌词窗口的置顶状态（持久化） */
export async function setLyricWindowPinned(pinned: boolean): Promise<void> {
  await invoke<void>("set_lyric_window_pinned", { pinned });
}

/** 按内容高度调整桌面歌词窗口（宽度保持不变）；行数/字号变化时由渲染层调用 */
export async function setLyricWindowHeight(height: number): Promise<void> {
  await invoke<void>("set_lyric_window_height", { height });
}

/** 置顶开启时立即把可见歌词窗插回 topmost 层顶部（例如「暂停时隐藏」恢复显示后） */
export async function raiseLyricWindowIfPinned(): Promise<void> {
  await invoke<void>("raise_lyric_window_if_pinned");
}

/**
 * 当前（或刚切出的短时宽限期内）是否存在真「独占全屏」（D3D 独占全屏）程序。
 *
 * 这种状态下窗口连置顶都压不上去——系统绕过桌面合成器直接出画，只有注入进
 * 游戏进程的覆盖层能画在上面。设置页用它在置顶开关下方给出实话。
 */
export async function getLyricTopmostBlocked(): Promise<boolean> {
  return invoke<boolean>("get_lyric_topmost_blocked");
}

/** 设置桌面歌词窗口锁定状态（鼠标穿透，持久化） */
export async function setLyricWindowLocked(
  locked: boolean,
  lockEpoch?: number,
  lockSource?: string,
): Promise<boolean> {
  return invoke<boolean>("set_lyric_window_locked", { locked, lockEpoch, lockSource });
}

// ─── 系统媒体控制（SMTC） ────────────────────

/** 系统媒体控制能回传的动作 */
export type SmtcActionName = "play" | "pause" | "stop" | "next" | "previous" | "seek";

/** 系统媒体控制反向控制事件载荷（对应 Rust 的 `SmtcActionEvent`） */
export interface SmtcActionEvent {
  action: SmtcActionName;
  /** seek 目标位置（秒），仅 action === "seek" 时存在 */
  position?: number;
}

/** 推给系统的曲目信息（对应 Rust 的 `SmtcTrack`） */
export interface SmtcTrackPayload {
  /** playerStore.status：idle / loading / playing / paused / error */
  status: string;
  title: string;
  artist: string;
  album: string;
  /** 总时长（秒） */
  duration: number;
  /** 当前播放位置（秒） */
  position: number;
  /** 本地封面缓存文件路径；缺失时系统侧只更新文字 */
  coverPath?: string | null;
}

/** 应用「跟随系统媒体控制」开关（关闭时 Rust 侧清空并释放会话） */
export async function smtcSetEnabled(enabled: boolean): Promise<void> {
  await invoke<void>("smtc_set_enabled", { enabled });
}

/** 推送当前曲目 / 播放状态（切歌、暂停恢复、seek 后调用） */
export async function smtcUpdateTrack(track: SmtcTrackPayload): Promise<void> {
  await invoke<void>("smtc_update_track", { track });
}

/** 推送播放进度（Rust 侧按 ≥500ms 节流） */
export async function smtcUpdateProgress(position: number, duration: number): Promise<void> {
  await invoke<void>("smtc_update_progress", { position, duration });
}

// ─── 任务栏缩略图按钮 ──────────────────────────────────

/** 任务栏缩略图按钮能回传的动作 */
export type TaskbarActionName = "previous" | "playPause" | "next";

/** 任务栏缩略图按钮点击事件载荷（对应 Rust 的 `TaskbarActionEvent`） */
export interface TaskbarActionEvent {
  action: TaskbarActionName;
}

/** 推给任务栏的播放快照（对应 Rust 的 `TaskbarTrack`） */
export interface TaskbarTrackPayload {
  /** playerStore.status：idle / loading / playing / paused / error */
  status: string;
}

/** 应用「任务栏缩略图按钮」开关（关闭时 Rust 侧卸载窗口过程子类化钩子） */
export async function taskbarSetEnabled(enabled: boolean): Promise<void> {
  await invoke<void>("taskbar_set_enabled", { enabled });
}

/** 推送当前播放状态（切歌、暂停恢复等） */
export async function taskbarUpdateTrack(track: TaskbarTrackPayload): Promise<void> {
  await invoke<void>("taskbar_update_track", { track });
}

// ─── Rust → WebView 事件 ──────────────────────────────

/**
 * Rust 侧 emit 的全部事件名，唯一出处。
 *
 * 命令名靠上面的包装函数集中，事件名此前却是散在各文件里的字符串字面量：同一个名字
 * 写两遍，拼错只表现为「事件永远不来」。新增事件时在这里登记名字，并在
 * `TauriEventPayloads` 写明载荷；两者都要对着 Rust 源码核对（当前出处：main.rs、
 * config.rs、tray.rs、smtc.rs、taskbar.rs、commands/downloads.rs、lyric_window.rs）。
 *
 * 不在此列：`auralflow-player-sync` 是窗口之间互发的应用层通道，Rust 不参与，载荷是
 * 业务模型（PlaybackSnapshot）而桥不依赖业务代码，名字与类型都留在 stores/playerSync.ts。
 */
export const TAURI_EVENTS = {
  /** 首次点关闭：Rust 拦下 close，请前端弹确认框 */
  appCloseRequested: "app-close-requested",
  /** 退出前请主窗口落盘，前端用 completeAppQuit(requestId) 应答 */
  appBeforeQuit: "app-before-quit",
  /** 等待落盘应答超时，退出已取消 */
  appQuitFailed: "app-quit-failed",
  /**
   * 设置落盘且确有字段变化之后，发给所有窗口（config.rs 的 SETTINGS_CHANGED_EVENT）。
   * 不论是谁写的——任一窗口的 patchSettings，还是 Rust 自己（歌词窗置顶/几何、窗口位置、关闭确认）。
   */
  settingsChanged: "settings-changed",
  /** 托盘菜单的播放控制 */
  nativeAction: "native-action",
  /** 系统媒体控制反向控制（Rust 侧 smtc.rs 的 ACTION_EVENT 必须一致） */
  smtcAction: "smtc-action",
  /** 任务栏缩略图按钮点击（Rust 侧 taskbar.rs 的 ACTION_EVENT 必须一致） */
  taskbarAction: "taskbar-action",
  downloadProgress: "download-progress",
  downloadCompleted: "download-completed",
  cloudUploadProgress: "cloud-upload-progress",
  lyricWindowOpenChanged: "lyric-window-open-changed",
  /** Rust 只在锁定状态变化时发，载荷只有 lyricLocked */
  lyricSettingsChanged: "lyric-settings-changed",
  /** 应用鼠标穿透状态失败，message 包含操作和原生错误原因。 */
  lyricWindowLockFailed: "lyric-window-lock-failed",
  /** 锁定态下光标进出歌词窗口 */
  lyricCursorEnter: "lyric-cursor-enter",
  lyricCursorLeave: "lyric-cursor-leave",
} as const;

/** 托盘菜单能派给前端的动作（tray.rs 里未被 Rust 自己消化的菜单项 id） */
export type NativeActionName = "play-pause" | "prev" | "next";

/** 事件名 → Rust 实际发送的载荷（serde 序列化后的形状）。 */
export interface TauriEventPayloads {
  /** Rust 发的是 `()`，序列化为 null */
  [TAURI_EVENTS.appCloseRequested]: null;
  [TAURI_EVENTS.appBeforeQuit]: { requestId: string };
  /** 给用户看的失败说明 */
  [TAURI_EVENTS.appQuitFailed]: string;
  /**
   * 只有变化了的顶层字段名，**没有值**：事件发给所有窗口，而设置里有 wyCookie /
   * webdavPassword。要值的窗口自己调 loadSettings。
   */
  [TAURI_EVENTS.settingsChanged]: { changedKeys: Array<keyof RustAppSettings> };
  [TAURI_EVENTS.nativeAction]: NativeActionName;
  [TAURI_EVENTS.smtcAction]: SmtcActionEvent;
  [TAURI_EVENTS.taskbarAction]: TaskbarActionEvent;
  [TAURI_EVENTS.downloadProgress]: RustDownloadProgressEvent;
  [TAURI_EVENTS.downloadCompleted]: RustDownloadCompletedEvent;
  [TAURI_EVENTS.cloudUploadProgress]: RustCloudUploadProgressEvent;
  [TAURI_EVENTS.lyricWindowOpenChanged]: { open: boolean };
  [TAURI_EVENTS.lyricSettingsChanged]: { lyricLocked: boolean };
  [TAURI_EVENTS.lyricWindowLockFailed]: { locked: boolean; message: string };
  [TAURI_EVENTS.lyricCursorEnter]: Record<string, never>;
  [TAURI_EVENTS.lyricCursorLeave]: Record<string, never>;
}

export type TauriEventName = keyof TauriEventPayloads;

/**
 * 订阅 Rust 事件：载荷类型由事件名推导，调用方不再手写 `listen<T>("...")` 里那个
 * 没人核对的泛型。只做转发，不吞错——订阅失败由调用方决定怎么暴露。
 */
export function listenTauriEvent<K extends TauriEventName>(
  name: K,
  handler: (payload: TauriEventPayloads[K]) => void,
): Promise<UnlistenFn> {
  return listen<TauriEventPayloads[K]>(name, (event) => handler(event.payload));
}
