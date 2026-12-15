import { readWebdavSnapshot, webdavWriteHeaders, checkWebdavPrecondition, retryWebdavMerge, type WebdavSnapshot } from "@lx/core";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { PLAYBACK_HANDOFF_FILE, serializePlaybackHandoff, readPlaybackHandoff, type PlaybackHandoff } from '@lx/core';
import { buildUserApisSyncFile, parseDesktopUserApiInfo, parseUserApisSyncFile, type UserApiSyncSource, CloudDataStaleError, CloudSyncRefusalError, CloudUploadConflictError, isWebdavLocalPlaylistRef, type CustomSourceItem, type MusicInfo } from "@lx/core";
import { buildSongKey, isUsablePlayedAt, selectHistoryForSync } from "@lx/core";
import { usePlaylistStore } from "../stores/playlistStore";
import { useFavoritesStore } from "../stores/favoritesStore";
import type { WyPlaylistInfo } from "./wyPlaylistService";
import type { LocalPlaylist } from "./localPlaylistModel";
import { useHistoryStore } from "../stores/historyStore";
import { hasRealPlayedAt, type HistoryEntry } from "./historyGroupModel";
import { useCustomSourceStore } from "../stores/customSourceStore";
import { atobSafe, btoaSafe } from "../utils/base64";
import { inflateBytes } from "../utils/compression";
import { fetchWithTimeout } from "@/utils/fetchWithTimeout";
import { getSecureItem, removeSecureItem, setSecureItem } from "@/services/secureStorageService";
import { migrateLegacySecret } from "@/services/secureStorageMigrationModel";
import { assertHttpsWebdavUrl } from "@/services/webdavUrlModel";
import { logger } from "@/services/logger";
import { backupCorruptStorageValue } from "@/services/corruptStorageBackup";
import { createCloudPlaylistSongsCache } from "./cloudPlaylistSongsCache";

/**
 * 移动端 WebDAV 同步服务。
 *
 * 与桌面端 src/services/webdavSyncService.ts 对应，使用原生 fetch 实现
 * WebDAV 操作（PROPFIND / MKCOL / GET / PUT / DELETE），配置持久化到
 * AsyncStorage，同步格式兼容 LX Music（loveList / userList / defaultList /
 * playHistory）。
 */

const CONFIG_KEY = "auralflow.mobile.webdavConfig";
const SECURE_PASSWORD_KEY = "auralflow.mobile.webdav.password.v1";
const PROBE_FILE = "auralflow-probe.txt";
const USER_APIS_FILE = "user_apis.json";
const PLAYLISTS_FILE = "playlists.json";

export function uploadPlaybackHandoff(value: PlaybackHandoff): Promise<void> {
  const body = serializePlaybackHandoff(value);
  return withSyncLock('上传播放接续', async () => {
    const cfg = await getConfig();
    if (!cfg) throw new Error('请先保存 WebDAV 配置');
    await ensureRemoteDirectory(cfg, REMOTE_ROOT_PATH);
    const response = await webdavRequest(cfg, joinRemotePath(REMOTE_ROOT_PATH, PLAYBACK_HANDOFF_FILE), {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body,
    });
    if (!response.ok) throw new Error(formatWriteFailure('上传播放接续', response.status, response.statusText));
  });
}

export function downloadPlaybackHandoff(): Promise<PlaybackHandoff> {
  return withSyncLock('读取播放接续', async () => {
    const cfg = await getConfig();
    if (!cfg) throw new Error('请先保存 WebDAV 配置');
    const raw = await readWebdavText(cfg, joinRemotePath(REMOTE_ROOT_PATH, PLAYBACK_HANDOFF_FILE));
    if (!raw) throw new Error('云端还没有播放接续，请先在另一台设备上传');
    return readPlaybackHandoff(raw);
  });
}
const REMOTE_ROOT_PATH = "/AuralFlow/";
/** 旧版远程根路径（lx-music 沿袭）。仅用于下载回读迁移：新路径 404 时
 * 回退读旧路径，避免老用户升级后云端数据“消失”。上传一律写新路径。 */
const LEGACY_REMOTE_ROOT_PATH = "/LX_Music/";

// ---------------------------------------------------------------------------
// 类型定义
// ---------------------------------------------------------------------------

export interface WebdavConfig {
  url: string;
  username: string;
  password: string;
  autoSyncPlaylists: boolean;
}

interface RemotePlaylistItem {
  id?: unknown;
  name?: unknown;
  description?: unknown;
  desc?: unknown;
  cover?: unknown;
  picUrl?: unknown;
  img?: unknown;
  list?: unknown;
  songs?: unknown;
  source?: unknown;
  author?: unknown;
  createdAt?: unknown;
  updatedAt?: unknown;
}

interface PlaylistsSyncFile {
  version: "2" | "3";
  lastModified: number;
  data: {
    defaultList: MusicInfo[];
    loveList: MusicInfo[];
    userList: Array<Record<string, unknown> & { list: MusicInfo[] }>;
  };
  playHistory: PlayHistorySyncItem[];
}

interface PlayHistorySyncItem {
  id: string;
  musicInfo: MusicInfo;
  /**
   * 真实播放时间戳（毫秒）。**0 表示时间未知**：本地只有合成占位时间（云端原本就没带时间、
   * 或旧格式数据从没记过时间）时只写 0，绝不用占位值冒充真实播放时间——与桌面端
   * `buildPlayHistorySync`（`desktop/src/services/webdavSyncService.ts:498`）口径一致。
   */
  playedAt: number;
  playTime: number;
  maxTime: number;
  listId: string | null;
  source: "Search" | "Rec" | "Detail" | "List";
}

type WebdavRequestInit = {
  method: string;
  headers?: Record<string, string>;
  body?: string;
};

// ---------------------------------------------------------------------------
// 串行锁（对齐桌面端 withSyncLock）：防止双击/并发操作竞争 PUT/GET。
// ---------------------------------------------------------------------------

let syncInFlight: Promise<unknown> | null = null;

async function withSyncLock<T>(label: string, fn: () => Promise<T>): Promise<T> {
  if (syncInFlight) {
    throw new Error(`WebDAV 正在同步中（${label}），请稍后再试`);
  }
  const run = (async () => fn())();
  syncInFlight = run;
  try {
    return await run;
  } finally {
    if (syncInFlight === run) syncInFlight = null;
  }
}

// ---------------------------------------------------------------------------
// 配置管理
// ---------------------------------------------------------------------------

/**
 * 解析已保存的 WebDAV 配置。读不懂（不是 JSON 对象）时先备份原始值、落盘日志，再按「未配置」处理：
 * 配置坏了唯一的修复方式是用户在设置里重填，而重填必然覆盖原键，所以原始值必须先留一份。
 */
async function parseStoredWebdavConfig(raw: string): Promise<Partial<WebdavConfig>> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("WebDAV 配置数据格式错误");
    }
    return parsed as Partial<WebdavConfig>;
  } catch (error) {
    await backupCorruptStorageValue(CONFIG_KEY, raw, error);
    return {};
  }
}

export async function loadWebdavConfig(): Promise<WebdavConfig> {
  const raw = await AsyncStorage.getItem(CONFIG_KEY);
  // 键不存在 = 从未配置过，与「存在但读不懂」分开处理
  const parsed = raw === null ? {} : await parseStoredWebdavConfig(raw);

  const legacyPassword = typeof parsed.password === "string" ? parsed.password : "";
  const password = await migrateLegacySecret({
    readSecure: () => getSecureItem(SECURE_PASSWORD_KEY),
    readLegacy: async () => legacyPassword || null,
    writeSecure: (value) => setSecureItem(SECURE_PASSWORD_KEY, value),
    removeLegacy: () => AsyncStorage.setItem(
      CONFIG_KEY,
      JSON.stringify({
        url: parsed.url ?? "",
        username: parsed.username ?? "",
        autoSyncPlaylists: parsed.autoSyncPlaylists ?? false,
      }),
    ),
  });

  return {
    url: parsed.url ?? "",
    username: parsed.username ?? "",
    password: password ?? "",
    autoSyncPlaylists: parsed.autoSyncPlaylists ?? false,
  };
}

export async function saveWebdavConfig(cfg: WebdavConfig): Promise<void> {
  if (cfg.password) {
    await setSecureItem(SECURE_PASSWORD_KEY, cfg.password);
  } else {
    await removeSecureItem(SECURE_PASSWORD_KEY);
  }
  await AsyncStorage.setItem(
    CONFIG_KEY,
    JSON.stringify({
      url: cfg.url,
      username: cfg.username,
      autoSyncPlaylists: cfg.autoSyncPlaylists,
    }),
  );
}

async function getConfig(): Promise<WebdavConfig | null> {
  const cfg = await loadWebdavConfig();
  const url = cfg.url.trim().replace(/\/+$/, "");
  if (!url) return null;
  return {
    url,
    username: cfg.username,
    password: cfg.password,
    autoSyncPlaylists: cfg.autoSyncPlaylists,
  };
}

// ---------------------------------------------------------------------------
// Base64 编码（复用 utils/base64 的 btoaSafe，兼容 RN Hermes）
// ---------------------------------------------------------------------------

function authHeader(cfg: WebdavConfig): string {
  return `Basic ${btoaSafe(`${cfg.username}:${cfg.password}`)}`;
}

// ---------------------------------------------------------------------------
// 路径工具
// ---------------------------------------------------------------------------

function normalizeRemotePath(path: string): string {
  let targetPath = (path || "/").trim().replace(/\\/g, "/");
  if (!targetPath.startsWith("/")) targetPath = `/${targetPath}`;
  return targetPath.replace(/\/+/g, "/");
}

function joinRemotePath(...paths: string[]): string {
  return normalizeRemotePath(paths.join("/"));
}

function buildUrl(cfg: WebdavConfig, path: string): string {
  const encodedPath = normalizeRemotePath(path)
    .split("/")
    .map((part, index) => (index === 0 ? "" : encodeURIComponent(part)))
    .join("/");
  return `${cfg.url}${encodedPath}`;
}

function probePath(): string {
  return joinRemotePath(REMOTE_ROOT_PATH, PROBE_FILE);
}

function userApisPath(root: string = REMOTE_ROOT_PATH): string {
  return joinRemotePath(root, USER_APIS_FILE);
}

function playlistsPath(root: string = REMOTE_ROOT_PATH): string {
  return joinRemotePath(root, PLAYLISTS_FILE);
}

// ---------------------------------------------------------------------------
// 错误格式化
// ---------------------------------------------------------------------------

function formatWriteFailure(action: string, status: number, statusText: string): string {
  if (status === 401 || status === 403) {
    return `${action}失败：WebDAV 认证失败或目录没有写入权限。请确认用户名、应用密码正确，并且该目录已授权可写。`;
  }
  if (status === 404 || status === 409) {
    return `${action}失败：WebDAV 服务地址不可用或远端目录无法创建。请确认服务地址正确，例如坚果云 https://dav.jianguoyun.com/dav/。`;
  }
  return `${action}失败：HTTP ${status} ${statusText}`;
}

// ---------------------------------------------------------------------------
// 同步保护：本地 lastModified 标记 + 云端过旧拦截 + 下载前备份
// ---------------------------------------------------------------------------

const META_PREFIX = "auralflow.mobile.webdavMeta:";
const BACKUP_PREFIX = "auralflow.mobile.webdavBackup:";

type SyncKind = "sources" | "playlists";

interface LocalSyncMeta {
  lastModified: number;
  itemCount: number;
}

async function readLocalMeta(kind: SyncKind): Promise<LocalSyncMeta | null> {
  try {
    const raw = await AsyncStorage.getItem(META_PREFIX + kind);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as LocalSyncMeta;
    if (typeof parsed?.lastModified !== "number") return null;
    return parsed;
  } catch {
    return null;
  }
}

async function writeLocalMeta(kind: SyncKind, meta: LocalSyncMeta): Promise<void> {
  try {
    await AsyncStorage.setItem(META_PREFIX + kind, JSON.stringify(meta));
  } catch (error) {
    logger.warn(`保存 WebDAV ${kind} 元数据失败`, error);
  }
}

async function writeLocalBackup(kind: SyncKind, payload: unknown): Promise<void> {
  try {
    await AsyncStorage.setItem(
      BACKUP_PREFIX + kind,
      JSON.stringify({ savedAt: Date.now(), payload }),
    );
  } catch (error) {
    logger.warn(`保存 WebDAV ${kind} 本地备份失败`, error);
  }
}

/** 阻止用较旧的云端数据静默覆盖较新的本地数据。 */
async function assertCloudNotStale(
  kind: SyncKind,
  remoteText: string,
  localItemCount: number,
  force?: boolean,
): Promise<void> {
  if (force) return;
  if (localItemCount <= 0) return;
  // 解析远端 lastModified：缺失 / 0 / NaN / 非法 JSON 一律视为“未知”，
  // 无法可靠判断云端与本地哪个更新；进入下面的保守分支，而不是静默放行。
  let remoteLm: number | null = null;
  try {
    const parsed = JSON.parse(remoteText) as { lastModified?: unknown };
    const n = Number(parsed?.lastModified);
    remoteLm = Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    remoteLm = null;
  }
  if (remoteLm == null) {
    // 远端 lastModified 未知：无法判断云端是否比本地新。保守起见不再静默放行
    // “用未知的云端数据覆盖本地”，交由调用方决定——合并模式可继续（合并不覆盖本地数据），
    // 覆盖模式则中止；sources 无合并模式，直接中止，由 force 放行。
    // 未知时间不等于云端较旧；设置页按拒绝类型弹出强制确认。
    throw new CloudSyncRefusalError(
      `云端${kind === "playlists" ? "歌单" : "音源"}文件无法确定更新状态（lastModified 缺失或无法解析），` +
        `无法判断云端与本地哪个更新，无法安全地将云端数据下载覆盖到本地约 ${localItemCount} 项。` +
        `若确认以云端为准，请强制下载。`,
    );
  }
  const localMeta = await readLocalMeta(kind);
  if (localMeta == null) {
    // 本地从无同步标记：首次同步，或同步标记曾被静默写失败。
    // sources 的下载是整体替换，放行会丢掉本地独有音源 → 中止（与桌面端一致）；
    // playlists 保留既有首次覆盖下载规则；有本地标记时仍检查新旧。
    if (kind === "sources") {
      throw new CloudSyncRefusalError(
        `本地没有音源同步标记，无法判断云端与本地哪个更新，无法安全下载到本地约 ${localItemCount} 项。` +
          `若确认以云端为准，请强制下载。`,
      );
    }
    return;
  }
  if (remoteLm + 1000 < localMeta.lastModified) {
    const remoteAt = new Date(remoteLm).toLocaleString();
    const localAt = new Date(localMeta.lastModified).toLocaleString();
    throw new CloudDataStaleError(
      `云端数据较旧（云端 ${remoteAt}，本地标记 ${localAt}）。` +
        `继续下载将把云端较旧数据覆盖到本地约 ${localItemCount} 项。若确认以云端为准，请强制下载。`,
    );
  }
}

/** 上传冲突容忍窗（毫秒）：与桌面端 UPLOAD_CONFLICT_TOLERANCE_MS 一致，吸收双端时钟偏差。 */
const UPLOAD_CONFLICT_TOLERANCE_MS = 1000;

/** 解析远端文件顶层 lastModified：缺失 / 0 / NaN / 非法 JSON 一律视为「未知」（null）。 */
function extractRemoteLastModified(text: string): number | null {
  try {
    const parsed = JSON.parse(text) as { lastModified?: unknown };
    const n = Number(parsed?.lastModified);
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

/**
 * 上传前冲突检测：云端在本地上次同步之后又被另一台设备写过时，PUT 会用本地视图
 * 静默覆盖那些修改。与下载方向的 assertCloudNotStale 互为镜像（那个防「云端旧盖本地」，
 * 这个防「本地旧盖云端」）。
 *
 * `remoteText` 必须由调用方在上传前现读：只靠「本会话下载过」的记忆会漏掉
 * 「从未下载直接手动上传」这条最危险的路径——它恰好是覆盖其他设备修改最容易发生的地方。
 * 远端不存在（首次上传）或本地从无同步标记时放行；远端时间无法解析时 fail-closed 拒绝。
 * 只有用户明确确认覆盖时，才跳过检查。
 */
async function assertUploadNotConflicting(
  kind: SyncKind,
  remoteText: string | null,
  force?: boolean,
): Promise<void> {
  if (force) return;
  if (remoteText == null) return; // 远端没有文件：首次上传
  const localMeta = await readLocalMeta(kind);
  if (localMeta == null) return; // 本地从未同步过：首次同步
  const remoteLm = extractRemoteLastModified(remoteText);
  if (remoteLm == null) {
    throw new CloudSyncRefusalError(
      `云端${kind === "playlists" ? "歌单" : "音源"}文件无法确定更新状态（lastModified 缺失或无法解析），` +
        `无法判断是否会被覆盖，已停止上传。若确认要覆盖云端，请强制上传。`,
    );
  }
  if (remoteLm > localMeta.lastModified + UPLOAD_CONFLICT_TOLERANCE_MS) {
    const remoteAt = new Date(remoteLm).toLocaleString();
    const localAt = new Date(localMeta.lastModified).toLocaleString();
    throw new CloudUploadConflictError(
      `云端${kind === "playlists" ? "歌单" : "音源"}已有其他设备的更新（云端 ${remoteAt}，本地标记 ${localAt}）。` +
        `直接上传将覆盖云端数据。若确认要覆盖，请强制上传。`,
    );
  }
}

// ---------------------------------------------------------------------------
// WebDAV 请求
// ---------------------------------------------------------------------------

async function webdavRequest(cfg: WebdavConfig, path: string, init: WebdavRequestInit): Promise<Response> {
  const url = buildUrl(cfg, path);
  // Basic 认证包含用户凭据，WebDAV 仅允许 HTTPS，并继续执行公共出站地址校验。
  assertHttpsWebdavUrl(url);
  return fetchWithTimeout(url, {
    method: init.method,
    headers: {
      Authorization: authHeader(cfg),
      ...(init.headers ?? {}),
    },
    body: init.body,
  });
}

async function readSnapshot(cfg: WebdavConfig, path: string): Promise<WebdavSnapshot> {
  return readWebdavSnapshot(await webdavRequest(cfg, path, { method: "GET" }));
}

async function readWebdavText(cfg: WebdavConfig, path: string): Promise<string | null> {
  return (await readSnapshot(cfg, path)).text;
}

async function remotePathExists(cfg: WebdavConfig, path: string): Promise<boolean> {
  const resp = await webdavRequest(cfg, path, {
    method: "PROPFIND",
    headers: { Depth: "0" },
  });
  if (resp.ok) return true;
  if (resp.status === 404 || resp.status === 409) return false;
  throw new Error(formatWriteFailure("检查", resp.status, resp.statusText));
}

async function ensureRemoteDirectory(cfg: WebdavConfig, path: string): Promise<void> {
  const segments = normalizeRemotePath(path).split("/").filter(Boolean);
  let currentPath = "";

  for (const segment of segments) {
    currentPath = joinRemotePath(currentPath, segment);
    if (await remotePathExists(cfg, currentPath)) continue;

    const resp = await webdavRequest(cfg, currentPath, { method: "MKCOL" });
    if (!resp.ok && resp.status !== 405) {
      throw new Error(formatWriteFailure("创建目录", resp.status, resp.statusText));
    }
  }
}

// ---------------------------------------------------------------------------
// 数据转换工具
// ---------------------------------------------------------------------------

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function getString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function getId(value: unknown, fallback: string): string {
  if (typeof value === "string" && value.trim()) return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return fallback;
}

function getNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function stableHash(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

function buildStablePlaylistId(
  prefix: "local" | "cloud",
  source: string,
  name: string,
  songs: MusicInfo[],
): string {
  const songKeys = songs.map(buildSongKey).join("|");
  return `webdav-${prefix}-${stableHash(`${source}\n${name}\n${songKeys}`)}`;
}

function getTimestamp(value: unknown, fallback: number): number {
  const timestamp = getNumber(value, fallback);
  return timestamp >= 0 ? timestamp : fallback;
}

function normalizeMusicSource(value: unknown): MusicInfo["source"] | null {
  switch (getString(value).trim().toLowerCase()) {
    case "wy":
    case "netease":
    case "163":
      return "wy";
    case "tx":
    case "qq":
      return "tx";
    case "local":
      return "local";
    case "kg":
    case "kugou":
    case "kw":
    case "kuwo":
    default:
      return null;
  }
}

function toMusicInfo(value: unknown): MusicInfo | null {
  if (!isObject(value)) return null;
  const id = getId(value.id ?? value.songmid ?? value.songId, "");
  const name = getString(value.name);
  if (!id || !name) return null;

  const source = normalizeMusicSource(value.source);
  if (!source) {
    return null;
  }
  const picUrl = getString(value.picUrl ?? value.img ?? value.pic);
  const music: MusicInfo = {
    id,
    name,
    singer: getString(value.singer ?? value.artist),
    albumName: getString(value.albumName ?? value.album),
    source,
  };

  const artistId = getString(value.artistId);
  if (artistId) music.artistId = artistId;
  const interval = getNumber(value.interval, Number.NaN);
  if (!Number.isNaN(interval)) music.interval = interval;
  const quality = getString(value.quality);
  if (quality) music.quality = quality;
  const mvId = getString(value.mvId).trim();
  if (source === "wy" && mvId && mvId !== "0") music.mvId = mvId;
  if (picUrl) {
    music.picUrl = picUrl;
    music.img = picUrl;
  }
  const url = getString(value.url);
  if (url) music.url = url;
  if (typeof value.isLocal === "boolean") music.isLocal = value.isLocal;
  if (isObject(value.gateway)) {
    music.gateway = {
      source: getString(value.gateway.source),
      trackId: getString(value.gateway.trackId),
      lyricId: getString(value.gateway.lyricId) || undefined,
      picId: getString(value.gateway.picId) || undefined,
    };
  }
  return music;
}

function toMusicList(value: unknown): MusicInfo[] {
  if (!Array.isArray(value)) return [];
  return value.map(toMusicInfo).filter((music): music is MusicInfo => music != null);
}

// ---------------------------------------------------------------------------
// 歌单同步文件构建与解析
// ---------------------------------------------------------------------------

function buildPlayHistorySync(entries: HistoryEntry[]): PlayHistorySyncItem[] {
  // 使用分时间记录的条目：跨天多次播放会各保留一条。
  // 只有**真实**播放时间才写出；合成占位时间写 0（未知哨兵，与桌面端同一口径），
  // 否则本地占位值会被当成真实播放时间回写云端，并在两端互相污染。
  // 本地可以留一年，上传只带最近 180 天 / 最多 2000 条：控制每次同步的体积。
  return selectHistoryForSync(entries)
    .filter((entry) => entry.song?.id)
    .map((entry) => {
      const playedAt = hasRealPlayedAt(entry) ? entry.playedAt : 0;
      return {
        // 时间未知的条目 id 不带时间后缀（同桌面端），避免出现 `_0` 这种像时间戳的尾巴。
        id: playedAt > 0 ? `${entry.key}_${playedAt}` : entry.key,
        musicInfo: entry.song,
        playedAt,
        playTime: 0,
        maxTime: entry.song.interval ?? 0,
        listId: null,
        source: "List" as const,
      };
    });
}

async function buildPlaylistsSyncFile(): Promise<PlaylistsSyncFile> {
  const { playlists, localPlaylists, currentPlaylist, currentPlaylistSongs } = usePlaylistStore.getState();
  const cachedSongs = new Map(await Promise.all(playlists.map(async playlist => {
    const key = cloudPlaylistKey(playlist.source, playlist.id);
    return [key, await cloudSongsCache.get(key)] as const;
  })));
  // loveList = 本地收藏（对齐桌面端 favoritesStore），双端同一数据槽互通
  const favorites = useFavoritesStore.getState().favorites;

  return {
    version: "3",
    lastModified: Date.now(),
    data: {
      defaultList: [],
      loveList: favorites,
      userList: [
        ...localPlaylists.map((playlist) => ({
          id: playlist.id,
          name: playlist.name,
          description: playlist.description ?? "",
          cover: "",
          source: "local",
          author: "",
          list: playlist.songs,
          createdAt: playlist.createdAt,
          updatedAt: playlist.updatedAt,
        })),
        ...playlists.map((playlist) => ({
          id: playlist.id,
          name: playlist.name,
          description: playlist.desc ?? "",
          cover: playlist.picUrl ?? playlist.coverImgUrl ?? "",
          source: playlist.source,
          author: playlist.author ?? "",
          // 移动端云端歌单只同步引用、歌曲按需拉取；但若从远端下载过真实歌曲列表
          // （如桌面端写入的），上传时重新挂载，避免用空列表覆盖云端数据。
          // 优先使用当前已加载/编辑过的本地真实歌曲列表，仅当本地未加载为空时
          // 才回退到上次下载的缓存快照，避免“本地删除被旧快照回滚”。
          list: cloudPlaylistUploadSongs(playlist, currentPlaylist, currentPlaylistSongs, cachedSongs),
          createdAt: Date.now(),
          updatedAt: playlist.updatedAt ?? Date.now(),
        })),
      ],
    },
    playHistory: buildPlayHistorySync(useHistoryStore.getState().entries),
  };
}

function parsePlayHistory(value: unknown): HistoryEntry[] {
  const entries: HistoryEntry[] = [];
  if (!Array.isArray(value)) return entries;
  for (const item of value) {
    // 两种方言都收：桌面端写的 `{ musicInfo, playedAt }` 包装条目，以及旧版/裸 `MusicInfo`。
    const music = isObject(item) && "musicInfo" in item ? toMusicInfo(item.musicInfo) : toMusicInfo(item);
    if (!music) continue;
    // 只认正的有限数（0 = 未知哨兵）：缺失 / 0 / 非法值都算「时间未知」，与桌面端同口径。
    // 这里不合成任何时间——本地要不要补内部占位时间由 historyStore 决定并打标记。
    const playedAt = isObject(item) ? getNumber(item.playedAt, 0) : 0;
    entries.push({
      key: buildSongKey(music),
      song: music,
      playedAt: isUsablePlayedAt(playedAt) ? playedAt : 0,
    });
  }
  return entries;
}

// ---------------------------------------------------------------------------
// 云端歌单歌曲缓存
//
// 移动端云端歌单只保存引用（歌曲按需拉取），但若直接把 `list: []` 上传覆盖，
// 会把桌面端/其它设备写入的真实歌曲列表从云端抹掉。因此下载时把云端携带的
// 歌曲缓存下来，上传时重新挂载，避免上传方向的数据丢失。
// ---------------------------------------------------------------------------

const cloudSongsCache = createCloudPlaylistSongsCache(AsyncStorage);

function cloudPlaylistKey(source: string, id: string): string {
  return `${source}:${id}`;
}

function cloudPlaylistUploadSongs(
  playlist: WyPlaylistInfo,
  currentPlaylist: WyPlaylistInfo | null,
  currentPlaylistSongs: MusicInfo[],
  cachedSongs: ReadonlyMap<string, MusicInfo[] | undefined>,
): MusicInfo[] {
  // 缓存事务已等待本地编辑落盘，也可能接纳了其后显式下载的新快照；旧详情不能再次盖回去。
  const cached = cachedSongs.get(cloudPlaylistKey(playlist.source, playlist.id));
  if (cached !== undefined) return cached;
  // 服务订阅建立前已存在的详情尚无缓存记录，仍保留这份真实歌曲数据。
  if (
    currentPlaylist != null &&
    String(currentPlaylist.id) === String(playlist.id) &&
    (currentPlaylist.source ?? "wy") === (playlist.source ?? "wy")
  ) {
    return currentPlaylistSongs;
  }
  return [];
}

/** 保存空记录，跨重启区分“已清空”和“尚未加载”，自动同步不能重新补入旧歌曲。 */
export async function forgetCloudSongs(source: string, id: string): Promise<void> {
  await cloudSongsCache.setLocal(cloudPlaylistKey(source, id), []);
}

/**
 * 让上传反映“真实的当前本地歌单内容”：
 *
 * 移动端云端歌单只保存引用，歌曲列表缓存在 cloudSongsCache；上传用该缓存挂载歌曲。
 * 若用户在本地删除/新增了云端歌单的歌曲，缓存仍是上次下载的快照，下次上传会按旧快照
 * 重新挂载，导致本地删除被“回滚”（删除没生效）或新增丢失。
 *
 * 这里订阅歌单 store：当前打开的云端歌单一旦发生歌曲编辑（增/删），立即把它的当前
 * 歌曲列表同步回 cloudSongsCache，确保下次上传用的是编辑后的真实内容。
 * 只观察详情引用变化；加载新详情时 currentPlaylist 为 null，不会清掉旧缓存。
 */
function syncOpenCloudPlaylistSongs(state: {
  currentPlaylist: WyPlaylistInfo | null;
  currentPlaylistSongs: MusicInfo[];
}, previous: { currentPlaylist: WyPlaylistInfo | null; currentPlaylistSongs: MusicInfo[] }): void {
  if (state.currentPlaylist === previous.currentPlaylist && state.currentPlaylistSongs === previous.currentPlaylistSongs) return;
  const cp = state.currentPlaylist;
  if (!cp || cp.source === "local") return;
  const songs = state.currentPlaylistSongs;
  const key = cloudPlaylistKey(cp.source, cp.id);
  void cloudSongsCache.setLocal(key, songs).catch(error => {
    logger.error("保存 WebDAV 云端歌曲缓存失败", error);
    usePlaylistStore.setState({ error: error instanceof Error ? error.message : String(error) });
  });
}

usePlaylistStore.subscribe(syncOpenCloudPlaylistSongs);

function remoteItemToWyPlaylist(remote: RemotePlaylistItem, index: number): WyPlaylistInfo {
  const songs = toMusicList(remote.list ?? remote.songs);
  const cover = getString(remote.cover ?? remote.picUrl ?? remote.img);
  const name = getString(remote.name, `歌单 ${index + 1}`);
  const source = getString(remote.source, "wy") || "wy";
  return {
    id: getId(remote.id, buildStablePlaylistId("cloud", source, name, songs)),
    name,
    author: getString(remote.author),
    picUrl: cover || undefined,
    desc: getString(remote.description ?? remote.desc) || undefined,
    playCount: 0,
    trackCount: songs.length,
    source: source as WyPlaylistInfo["source"],
    coverImgUrl: cover || undefined,
    updatedAt: getTimestamp(remote.updatedAt, 0),
  };
}

function remoteItemToLocalPlaylist(
  remote: RemotePlaylistItem,
  index: number,
  fallbackTimestamp: number,
): LocalPlaylist {
  const songs = toMusicList(remote.list ?? remote.songs);
  const name = getString(remote.name, `歌单 ${index + 1}`);
  const createdAt = getTimestamp(remote.createdAt, fallbackTimestamp);
  return {
    id: getId(remote.id, buildStablePlaylistId("local", "local", name, songs)),
    name,
    description: getString(remote.description ?? remote.desc) || undefined,
    cover: getString(remote.cover ?? remote.picUrl ?? remote.img) || undefined,
    songs,
    createdAt,
    updatedAt: getTimestamp(remote.updatedAt, createdAt),
  };
}

function parsePlaylistsSyncFile(text: string): {
  favorites: MusicInfo[];
  playlists: WyPlaylistInfo[];
  localPlaylists: LocalPlaylist[];
  historyEntries: HistoryEntry[];
  cloudSongs: Map<string, MusicInfo[]>;
} {
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new Error("云端歌单文件已损坏或不是有效的 JSON");
  }
  if (!isObject(payload) || ("data" in payload && !isObject(payload.data))) {
    throw new Error("云端歌单文件结构无效，未执行合并或覆盖");
  }
  const data = isObject(payload.data) ? payload.data : payload;
  // 时间未知的旧格式可以合并，但不能把不认识的结构当作空备份再上传覆盖。
  const listKeys = ["loveList", "favorites", "defaultList", "userList", "playlists"];
  const presentLists = listKeys.filter(key => key in data);
  if (presentLists.length === 0 || presentLists.some(key => !Array.isArray(data[key]))) {
    throw new Error("云端歌单文件格式无效：缺少有效的歌曲或歌单列表");
  }
  const favorites = toMusicList(data.loveList ?? data.favorites);
  const playlists: WyPlaylistInfo[] = [];
  const localPlaylists: LocalPlaylist[] = [];
  const cloudSongs = new Map<string, MusicInfo[]>();
  const fallbackTimestamp = getTimestamp(payload.lastModified, 0);

  const defaultList = toMusicList(data.defaultList);
  if (defaultList.length) {
    const name = "默认列表";
    localPlaylists.push({
      id: buildStablePlaylistId("local", "local", name, defaultList),
      name,
      description: "从桌面端同步的默认列表",
      songs: defaultList,
      createdAt: fallbackTimestamp,
      updatedAt: fallbackTimestamp,
    });
  }

  const userList = Array.isArray(data.userList) ? data.userList : data.playlists;
  if (Array.isArray(userList)) {
    for (const [index, item] of userList.entries()) {
      if (!isObject(item)) continue;
      const remote = item as RemotePlaylistItem;
      // 本地/云端归类统一走 core 的判定（与桌面端同一套规则）：
      // 纯数字 id 必为云端歌单，source 非 local 亦为云端，其余按本地兜底。
      // 既避免桌面端本地歌单（playlist_xxx id）被误识别为网易云云端歌单，
      // 也避免被旧版桌面端污染成 source:"local" 的云端引用回流成本地歌单。
      const isLocal = isWebdavLocalPlaylistRef(remote);
      if (isLocal) {
        localPlaylists.push(remoteItemToLocalPlaylist(remote, index, fallbackTimestamp));
      } else {
        const playlist = remoteItemToWyPlaylist(remote, index);
        const songs = toMusicList(remote.list ?? remote.songs);
        if (songs.length) {
          cloudSongs.set(cloudPlaylistKey(playlist.source, playlist.id), songs);
        }
        playlists.push(playlist);
      }
    }
  }

  const historyEntries = parsePlayHistory(
    payload.playHistory ?? data.playHistory ?? payload.history ?? data.history,
  );
  return { favorites, playlists, localPlaylists, historyEntries, cloudSongs };
}

// ---------------------------------------------------------------------------
// 自定义音源同步文件构建与解析
// ---------------------------------------------------------------------------

async function inflateDesktopScript(script: string): Promise<string> {
  const trimmed = script.trim();
  if (!trimmed.startsWith("gz_")) return script;

  const binary = atobSafe(trimmed.slice(3));
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  const inflated = await inflateBytes(bytes, "deflate");
  return new TextDecoder().decode(inflated);
}

async function convertUserApiToCustomSource(
  api: UserApiSyncSource,
  scriptMap: Record<string, string>,
  index: number,
): Promise<CustomSourceItem | null> {
  const explicitId = getId(api.id, "");
  const rawScript = getString(api.script) || (explicitId ? scriptMap[explicitId] : "");
  if (!rawScript.trim()) return null;

  const script = await inflateDesktopScript(rawScript);
  const info = parseDesktopUserApiInfo(script);
  const id = explicitId || `user_api_${stableHash(`${getString(api.name, info.name)}\n${script}\n${index}`)}`;
  const now = Date.now();
  return {
    id,
    name: getString(api.name, info.name),
    description: getString(api.description, info.description),
    script,
    enabled: true,
    allowShowUpdateAlert: typeof api.allowShowUpdateAlert === "boolean" ? api.allowShowUpdateAlert : true,
    author: getString(api.author, info.author) || undefined,
    homepage: getString(api.homepage, info.homepage) || undefined,
    version: getString(api.version, info.version) || undefined,
    testStatus: "idle",
    updateStatus: "idle",
    createdAt: now,
    updatedAt: now,
  };
}

// ---------------------------------------------------------------------------
// 公开 API
// ---------------------------------------------------------------------------

/** 上传自定义音源到 WebDAV（覆盖远端 user_apis.json）。force=true 跳过云端较新检查。 */
export async function uploadSourcesSync(options?: { force?: boolean }): Promise<void> {
  return withSyncLock("上传音源", async () => {
    await useCustomSourceStore.getState().loadFromStorage();
    const cfg = await getConfig();
    if (!cfg) throw new Error("请先填写 WebDAV 地址");
    await ensureRemoteDirectory(cfg, REMOTE_ROOT_PATH);
    const remote = options?.force ? undefined : await readSnapshot(cfg, userApisPath());
    await assertUploadNotConflicting("sources", remote?.text ?? null, options?.force);

    const sources = useCustomSourceStore.getState().sources;
    const body = JSON.stringify(buildUserApisSyncFile(sources), null, 2);
    const resp = await webdavRequest(cfg, userApisPath(), {
      method: "PUT",
      headers: await webdavWriteHeaders(remote, () => readSnapshot(cfg, userApisPath())),
      body,
    });
    checkWebdavPrecondition(resp.status);
    if (!resp.ok) {
      throw new Error(formatWriteFailure("上传音源", resp.status, resp.statusText));
    }
    await writeLocalMeta("sources", {
      lastModified: Date.now(),
      itemCount: sources.length,
    });
  });
}

/** 从 WebDAV 下载自定义音源（自动备份本地，阻止云端旧数据覆盖）。 */
/** 读同步文件：优先新路径 /AuralFlow/，404/409 时回退旧 /LX_Music/（迁移）。 */
async function readSyncFileWithLegacyFallback(
  cfg: WebdavConfig,
  fileName: (root?: string) => string,
): Promise<string | null> {
  const primary = await readWebdavText(cfg, fileName());
  if (primary != null) return primary;
  return readWebdavText(cfg, fileName(LEGACY_REMOTE_ROOT_PATH));
}

export async function downloadSourcesSync(options?: { force?: boolean }): Promise<void> {
  return withSyncLock("下载音源", async () => {
    await useCustomSourceStore.getState().loadFromStorage();
    const cfg = await getConfig();
    if (!cfg) throw new Error("请先填写 WebDAV 地址");

    const text = await readSyncFileWithLegacyFallback(cfg, userApisPath);
    if (!text) throw new Error("云端没有音源文件");
    const localSources = useCustomSourceStore.getState().sources;
    await assertCloudNotStale("sources", text, localSources.length, options?.force);
    await writeLocalBackup("sources", localSources);

    const customSources = await parseUserApisSyncFile(text, convertUserApiToCustomSource);
    if (!customSources.length) throw new Error("云端音源缺少有效脚本内容，无法初始化");
    await useCustomSourceStore.getState().replaceAll(customSources);
    // 下载成功后刷新本地同步标记：后续上传以本次下载为本地基线。
    await writeLocalMeta("sources", {
      lastModified: Date.now(),
      itemCount: customSources.length,
    });
  });
}

/**
 * 上传前补拉云端歌单歌曲：移动端云端歌单只持有引用，cloudSongsCache 只在
 * 「本设备下载过远端文件」时才有内容。新设备登录后直接手动上传，会让每个
 * 云端歌单以 list: [] 覆盖远端真实歌曲列表（autoSync 先下载后上传，没有这个
 * 问题）。只要有云端歌单还没挂上缓存歌曲，就先拉一次远端文件补齐；远端存在
 * 但拉取失败时抛错中止上传——数据安全优先于上传便利。
 */
async function primeCloudSongsCacheForUpload(cfg: WebdavConfig, remote: { text: string | null } | null): Promise<void> {
  const { playlists } = usePlaylistStore.getState();
  const cached = await Promise.all(playlists.filter(p => p.source !== "local")
    .map(p => cloudSongsCache.get(cloudPlaylistKey(p.source, p.id))));
  const needsPrime = cached.some(songs => songs === undefined);
  if (!needsPrime) return;
  const cacheRevision = cloudSongsCache.revision();
  // 调用方已读过云端（冲突检查）就直接复用——包括「读过、远端不存在」（text 为 null）；
  // 只有 force 路径没读，这里才拉。用 `??` 会把「远端不存在」误当成「没读」而重复 GET。
  const text = remote ? remote.text : await readSyncFileWithLegacyFallback(cfg, playlistsPath);
  // 云端没有歌单文件：没有任何可被覆盖的数据，直接放行
  if (!text) return;
  const { cloudSongs } = parsePlaylistsSyncFile(text);
  await cloudSongsCache.mergeRemote(cloudSongs, { sinceRevision: cacheRevision, onlyMissing: true });
}

async function loadLocalPlaylistSyncData(): Promise<void> {
  await Promise.all([
    usePlaylistStore.getState().loadLocalPlaylists(),
    useFavoritesStore.getState().loadFromStorage(),
    useHistoryStore.getState().loadHistory(),
  ]);
}

async function playlistConfig(): Promise<WebdavConfig> {
  await loadLocalPlaylistSyncData();
  const cfg = await getConfig();
  if (!cfg) throw new Error("请先填写 WebDAV 地址");
  return cfg;
}

interface PlaylistSnapshot {
  target: WebdavSnapshot;
  text: string | null;
}

async function readPlaylists(cfg: WebdavConfig): Promise<PlaylistSnapshot> {
  const target = await readSnapshot(cfg, playlistsPath());
  const text = target.text ?? await readWebdavText(cfg, playlistsPath(LEGACY_REMOTE_ROOT_PATH));
  return { target, text };
}

async function putPlaylists(cfg: WebdavConfig, remote?: PlaylistSnapshot): Promise<void> {
  await ensureRemoteDirectory(cfg, REMOTE_ROOT_PATH);
  await primeCloudSongsCacheForUpload(cfg, remote ?? null);
  const body = await buildPlaylistsSyncFile();

  const resp = await webdavRequest(cfg, playlistsPath(), {
    method: "PUT",
    headers: await webdavWriteHeaders(remote?.target, () => readSnapshot(cfg, playlistsPath())),
    body: JSON.stringify(body, null, 2),
  });
  checkWebdavPrecondition(resp.status);
  if (!resp.ok) {
    throw new Error(formatWriteFailure("上传歌单", resp.status, resp.statusText));
  }
  // 本地标记必须在 PUT 成功后再写：若上传失败而 meta 已推进，
  // 下次下载会被 assertCloudNotStale 误判为“云端较旧”而拦截（对齐 uploadSourcesSync）。
  await writeLocalMeta("playlists", {
    lastModified: body.lastModified,
    itemCount:
      (body.data.loveList?.length ?? 0) +
      (body.data.userList?.length ?? 0) +
      (body.playHistory?.length ?? 0),
  });
}

export function uploadPlaylistsSync(options?: { force?: boolean }): Promise<void> {
  return withSyncLock("上传歌单", async () => {
    const cfg = await playlistConfig();
    const remote = options?.force ? undefined : await readPlaylists(cfg);
    await assertUploadNotConflicting("playlists", remote?.text ?? null, options?.force);
    await putPlaylists(cfg, remote);
  });
}

interface PlaylistDownloadOptions {
  allowMissing?: boolean;
  force?: boolean;
  merge?: boolean;
}

async function downloadAndApply(cfg: WebdavConfig, options?: PlaylistDownloadOptions): Promise<PlaylistSnapshot> {
  const cacheRevision = cloudSongsCache.revision();
  const remote = await readPlaylists(cfg);
  const { text } = remote;
  if (!text) {
    if (options?.allowMissing) return remote;
    throw new Error("云端没有歌单文件");
  }
  const shouldMerge = options?.merge ?? true;
  // 文件较旧也可能含有本地缺失的数据；并集合并不应受整份文件的新旧判定阻断。
  if (!shouldMerge) {
    const localStore = usePlaylistStore.getState();
    const historyStore = useHistoryStore.getState();
    const totalLocal =
      useFavoritesStore.getState().favorites.length +
      localStore.playlists.length +
      localStore.localPlaylists.length +
      historyStore.entries.length;
    await assertCloudNotStale("playlists", text, totalLocal, options?.force);
  }

  const {
    favorites,
    playlists,
    localPlaylists,
    historyEntries,
    cloudSongs,
  } = parsePlaylistsSyncFile(text);
  await cloudSongsCache.mergeRemote(cloudSongs, {
    sinceRevision: cacheRevision,
    // 自动同步保留本地编辑（含清空）；用户显式下载允许重新采用远端内容。
    overwriteLocal: !options?.allowMissing,
  });

  const playlistStore = usePlaylistStore.getState();
  const favoritesStore = useFavoritesStore.getState();
  if (shouldMerge) {
    await favoritesStore.mergeAll(favorites);
    await playlistStore.mergeFromSync({
      cloudPlaylists: playlists,
      localPlaylists,
    });
    // 与桌面端一致：按 key + 本地日求并集，同曲不同天各自保留。
    await useHistoryStore.getState().mergeHistory(historyEntries);
    return remote;
  }

  await favoritesStore.replaceAll(favorites);
  playlistStore.replaceAllFromSync(playlists);
  await playlistStore.replaceLocalPlaylists(localPlaylists);
  await useHistoryStore.getState().replaceAllHistory(historyEntries);
  return remote;
}

export function downloadPlaylistsSync(options?: PlaylistDownloadOptions): Promise<void> {
  return withSyncLock("下载歌单", async () => {
    await downloadAndApply(await playlistConfig(), options);
  });
}

let autoPlaylistsSyncPromise: Promise<void> | null = null;

export function autoSyncPlaylistsOnce(): Promise<void> {
  if (autoPlaylistsSyncPromise) return autoPlaylistsSyncPromise;
  autoPlaylistsSyncPromise = withSyncLock("自动同步歌单", async () => {
    const cfg = await playlistConfig();
    await retryWebdavMerge(async () => {
      const remote = await downloadAndApply(cfg, { allowMissing: true, merge: true });
      await putPlaylists(cfg, remote);
    });
  }).finally(() => { autoPlaylistsSyncPromise = null; });
  return autoPlaylistsSyncPromise;
}

/** 探测 WebDAV：检查远端目录并尝试 PUT 一个探测文件再删除。 */
export async function testSync(): Promise<string> {
  const cfg = await getConfig();
  if (!cfg) return "未配置 WebDAV 地址";
  try {
    return await withSyncLock("测试连接", async () => {
      await ensureRemoteDirectory(cfg, REMOTE_ROOT_PATH);
      const putResp = await webdavRequest(cfg, probePath(), {
        method: "PUT",
        headers: { "Content-Type": "text/plain" },
        body: "probe",
      });
      if (!putResp.ok) {
        return formatWriteFailure("写入", putResp.status, putResp.statusText);
      }
      await webdavRequest(cfg, probePath(), { method: "DELETE" }).catch((error) => {
        logger.warn("清理 WebDAV 探测文件失败", error);
      });
      return "连接正常";
    });
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}
