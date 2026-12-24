import { libraryLoad, librarySave } from "@lx/tauri-bridge";
import { readWebdavSnapshot, webdavWriteHeaders, checkWebdavPrecondition, retryWebdavMerge, type WebdavSnapshot } from "@lx/core";
import { ensureSettingsLoaded } from "@/stores/settingsStore";
import { buildUserApisSyncFile, parseDesktopUserApiInfo, parseUserApisSyncFile, type UserApiSyncSource, CloudDataStaleError, CloudSyncRefusalError, CloudUploadConflictError, historyEntryKey, isNumericPlaylistId, isUsablePlayedAt, isWebdavLocalPlaylistRef, selectHistoryForSync, type CustomSourceItem, type HistoryEntry, type MusicInfo } from "@lx/core";
import { outboundRequest, type OutboundResponse } from "@/services/outboundHttp";
import { favoritesPersistence, useFavoritesStore } from "@/stores/favoritesStore";
import { playlistPersistence, usePlaylistStore, type Playlist } from "@/stores/playlistStore";
import { historyPersistence, useHistoryStore } from "@/stores/historyStore";
import { useWyAccountStore } from "@/stores/wyAccountStore";
import { useCustomSourceStore } from "@/stores/customSourceStore";
import { requireCustomSourceAccess } from "@/services/customSourceGate";
import { awaitCustomSourceOperation, type CustomSourceOperation } from "@/services/customSourceAccess";
import { inflateBytes } from "@/utils/compression";
import { logger } from "@/services/logger";
import { PLAYBACK_HANDOFF_FILE, serializePlaybackHandoff, readPlaybackHandoff, type PlaybackHandoff } from '@lx/core';

const PROBE_FILE = "auralflow-probe.txt";
const USER_APIS_FILE = "user_apis.json";
const PLAYLISTS_FILE = "playlists.json";

/** 上传方向与 assertCloudNotStale 对称的冲突容差（毫秒）。 */
const UPLOAD_CONFLICT_TOLERANCE_MS = 1000;

/**
 * 上传前的冲突检查：远端在本地上次同步之后又被另一台设备写过时，PUT 会用本地视图
 * 静默覆盖那些修改。远端不存在（首次上传）或本地从无同步标记时放行；无法判断时
 * fail-closed 拒绝。`force` 跳过整个守卫（与下载方向、与移动端一致）：用户已明确确认
 * 覆盖时才传它——否则「云端时间无法解析」会让用户永远传不上去。
 */
function assertUploadNotConflicting(kind: "sources" | "playlists", remoteText: string | null): void {
  if (remoteText == null) return; // 远端没有文件：首次上传
  const localMeta = readLocalMeta(kind);
  if (localMeta == null) return; // 本地从未同步过：首次同步
  const remoteLm = extractRemoteLastModified(remoteText);
  if (remoteLm == null) {
    throw new CloudSyncRefusalError(
      `云端${kind === "sources" ? "音源" : "歌单"}文件无法确定更新状态（lastModified 缺失或无法解析），` +
        `无法判断是否会被覆盖，已停止上传。若确认要覆盖云端，请强制上传。`,
    );
  }
  if (remoteLm > localMeta.lastModified + UPLOAD_CONFLICT_TOLERANCE_MS) {
    const remoteAt = new Date(remoteLm).toLocaleString();
    const localAt = new Date(localMeta.lastModified).toLocaleString();
    throw new CloudUploadConflictError(
      `云端${kind === "sources" ? "音源" : "歌单"}已有其他设备的更新（云端 ${remoteAt}，本地标记 ${localAt}）。` +
        `直接上传将覆盖云端数据。若确认要覆盖，请强制上传。`,
    );
  }
}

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

interface WebdavConfig {
  url: string;
  username: string;
  password: string;
}

interface RemotePlaylistItem {
  id?: unknown;
  name?: unknown;
  source?: unknown;
  author?: unknown;
  description?: unknown;
  desc?: unknown;
  cover?: unknown;
  picUrl?: unknown;
  img?: unknown;
  list?: unknown;
  songs?: unknown;
  createdAt?: unknown;
  updatedAt?: unknown;
}

interface PlaylistsSyncFile {
  version: "2" | "3";
  lastModified: number;
  data: {
    defaultList: MusicInfo[];
    loveList: MusicInfo[];
    /** 本地歌单（桌面端自己写入）+ 移动端写入的云端歌单引用（原样透传） */
    userList: Array<(Omit<Playlist, "songs"> & { list: MusicInfo[] }) | RemotePlaylistItem>;
  };
  playHistory: PlayHistorySyncItem[];
}

interface PlayHistorySyncItem {
  id: string;
  musicInfo: MusicInfo;
  /**
   * 真实播放时间戳（毫秒）。**0 表示时间未知**：旧桌面历史没有时间戳时只能写 0，
   * 绝不用 `now - index` 之类的假值冒充（移动端解析按 `playedAt > 0` 过滤，0 与缺失等价）。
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

/** 音源文件与普通同步互不阻塞；同类请求仍串行，防止远端覆盖竞态。 */
const syncInFlight = new Map<"sources" | "general", Promise<unknown>>();

async function withSyncLock<T>(
  label: string,
  fn: () => Promise<T>,
  operation?: CustomSourceOperation,
): Promise<T> {
  operation?.assertActive();
  const scope = operation ? "sources" : "general";
  if (syncInFlight.has(scope)) {
    throw new Error(`WebDAV 正在同步中（${label}），请稍后再试`);
  }
  const run = (async () => fn())();
  syncInFlight.set(scope, run);
  const completed = run.finally(() => {
    if (syncInFlight.get(scope) === run) syncInFlight.delete(scope);
  });
  // 关闭只取消应用侧等待。原请求结束前保留音源锁，避免重开后两个 PUT 互相覆盖。
  return operation ? awaitCustomSourceOperation(operation, completed) : completed;
}

const LOCAL_META_PREFIX = "auralflow:webdav:localMeta:";

interface LocalSyncMeta {
  lastModified: number;
  itemCount: number;
}

function readLocalMeta(kind: "sources" | "playlists"): LocalSyncMeta | null {
  try {
    const raw = localStorage.getItem(LOCAL_META_PREFIX + kind);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as LocalSyncMeta;
    if (typeof parsed?.lastModified !== "number") return null;
    return parsed;
  } catch {
    return null;
  }
}

const WEBDAV_BACKUP_NAMESPACE = "webdavBackup" as const;
const CLOUD_PLAYLIST_REFS_NAMESPACE = "webdavCloudRefs" as const;
const LEGACY_BACKUP_KEYS = [
  "auralflow:webdav:backup:sources",
  "auralflow:webdav:backup:playlists",
] as const;
const LEGACY_CLOUD_PLAYLIST_REFS_KEY = "auralflow:webdav:cloudPlaylistRefs";

interface WebdavBackupEntry {
  savedAt: number;
  payload: unknown;
}

interface WebdavBackupFile {
  version: 1;
  sources?: WebdavBackupEntry;
  playlists?: WebdavBackupEntry;
}

interface StoredCloudPlaylistRefsFile {
  version: 1;
  refs: RemotePlaylistItem[];
}

function removeLegacyLocalStorageKey(key: string): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.removeItem(key);
    }
  } catch {
    // ignore storage access errors
  }
}

/** 清理旧版误塞入 localStorage 的全量备份，释放 WebView ~5MB 配额。 */
function purgeLegacyWebdavBackups(): void {
  for (const key of LEGACY_BACKUP_KEYS) {
    removeLegacyLocalStorageKey(key);
  }
}

function writeLocalMeta(kind: "sources" | "playlists", meta: LocalSyncMeta): void {
  purgeLegacyWebdavBackups();
  try {
    localStorage.setItem(LOCAL_META_PREFIX + kind, JSON.stringify(meta));
  } catch {
    // ignore quota errors
  }
}

// 串行化对共享 webdavBackup.json 的 read-modify-write，避免 sources 与 playlists 并发同步时互相覆盖。
let localBackupWriteChain: Promise<void> = Promise.resolve();

async function writeLocalBackup(
  kind: "sources" | "playlists",
  payload: unknown,
  operation?: CustomSourceOperation,
): Promise<void> {
  purgeLegacyWebdavBackups();
  const task = localBackupWriteChain.then(async () => {
    try {
      operation?.assertActive();
      let existing: Partial<WebdavBackupFile> = {};
      try {
        const loaded = await libraryLoad<WebdavBackupFile>(WEBDAV_BACKUP_NAMESPACE);
        if (isObject(loaded)) existing = loaded as Partial<WebdavBackupFile>;
      } catch {
        // 旧备份损坏不影响写入新备份
      }
      operation?.assertActive();
      const next: WebdavBackupFile = {
        version: 1,
        ...(isObject(existing.sources) ? { sources: existing.sources as WebdavBackupEntry } : {}),
        ...(isObject(existing.playlists) ? { playlists: existing.playlists as WebdavBackupEntry } : {}),
        [kind]: { savedAt: Date.now(), payload },
      };
      await librarySave(WEBDAV_BACKUP_NAMESPACE, next);
    } catch (err) {
      // 音源操作被关闭或取消时必须上抛，不能当成普通备份失败吞掉
      if (operation && !operation.isActive()) throw err;
      // 备份写入失败不影响同步主流程，留痕后继续
      logger.warn(`写入 WebDAV 同步备份(${kind})失败`, err);
    }
  });
  // 即使当前调用方因 operation 取消而抛出，也不能污染后续写入链。
  localBackupWriteChain = task.catch(() => undefined);
  await task;
}

function parseStoredCloudPlaylistRefs(value: unknown): RemotePlaylistItem[] {
  if (Array.isArray(value)) {
    return value.filter(isObject) as RemotePlaylistItem[];
  }
  if (isObject(value) && Array.isArray(value.refs)) {
    return value.refs.filter(isObject) as RemotePlaylistItem[];
  }
  return [];
}

function readLegacyCloudPlaylistRefs(): RemotePlaylistItem[] | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(LEGACY_CLOUD_PLAYLIST_REFS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed.filter(isObject) as RemotePlaylistItem[]) : [];
  } catch {
    return null;
  }
}

/**
 * 云端歌单引用（网易云 / QQ）透传存储（落盘至 Rust AppData/library/webdavCloudRefs.json）。
 *
 * 桌面端没有对应的云端歌单槽位，这些条目只是同步文件里的“引用”（歌曲按需拉取）。
 * 下载时以云端文件实际包含的集合为准收敛（移动端语义：删了就没有），上传时原样写回，
 * 既不在本地凭空造出 0 首歌曲的假歌单，也不会把已删除的云端歌单复活回同步文件。
 */
async function readStoredCloudPlaylistRefs(): Promise<RemotePlaylistItem[]> {
  purgeLegacyWebdavBackups();
  const stored = await libraryLoad<StoredCloudPlaylistRefsFile | RemotePlaylistItem[]>(
    CLOUD_PLAYLIST_REFS_NAMESPACE,
  );
  if (stored != null) {
    removeLegacyLocalStorageKey(LEGACY_CLOUD_PLAYLIST_REFS_KEY);
    return parseStoredCloudPlaylistRefs(stored);
  }

  // 一次性迁移旧版 localStorage 中的云端歌单引用到 Rust 本地文件
  const legacy = readLegacyCloudPlaylistRefs();
  if (legacy != null) {
    try {
      await librarySave(CLOUD_PLAYLIST_REFS_NAMESPACE, {
        version: 1,
        refs: legacy,
      } satisfies StoredCloudPlaylistRefsFile);
      removeLegacyLocalStorageKey(LEGACY_CLOUD_PLAYLIST_REFS_KEY);
    } catch (err) {
      logger.warn("迁移 WebDAV 云端歌单引用到本地文件失败", err);
    }
    return legacy;
  }
  return [];
}

async function writeStoredCloudPlaylistRefs(refs: RemotePlaylistItem[]): Promise<void> {
  purgeLegacyWebdavBackups();
  await librarySave(CLOUD_PLAYLIST_REFS_NAMESPACE, {
    version: 1,
    refs,
  } satisfies StoredCloudPlaylistRefsFile);
  removeLegacyLocalStorageKey(LEGACY_CLOUD_PLAYLIST_REFS_KEY);
}

/**
 * 修正被旧版桌面端污染成 `source: "local"` 的云端引用：纯数字 id 只可能是云端歌单，
 * 能对上本地网易云账号歌单就恢复成 wy，否则删掉伪造的 source，
 * 交给移动端按“数字 id ⇒ 云端”重新归类。
 */
function normalizeCloudPlaylistRefSource(ref: RemotePlaylistItem): RemotePlaylistItem {
  const source = getString(ref.source).toLowerCase();
  if (!isNumericPlaylistId(ref.id) || (source && source !== "local")) return ref;

  const wyId = getString(ref.id);
  const matchedWy = useWyAccountStore
    .getState()
    .playlists.some((playlist) => String(playlist.id) === wyId);
  if (matchedWy) return { ...ref, source: "wy" };

  const { source: _polluted, ...rest } = ref;
  return rest;
}

function extractRemoteLastModified(text: string): number | null {
  try {
    const parsed = JSON.parse(text) as { lastModified?: unknown };
    const n = Number(parsed?.lastModified);
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

/** Guard against silently overwriting newer local data with older cloud data. */
function assertCloudNotStale(
  kind: "sources" | "playlists",
  remoteText: string,
  localItemCount: number,
  force?: boolean,
): void {
  if (force) return;
  if (localItemCount <= 0) return;

  // 云端 lastModified 未知（缺失 / 0 / 非数字 / 非法 JSON / 顶层不是对象）：
  // 无法判断云端与本地哪个更新。fail-closed 中止，而不是静默放行「用状态未知的
  // 云端数据覆盖本地」——放行等于允许丢数据。与移动端一致，由 force 放行。
  const remoteLm = extractRemoteLastModified(remoteText);
  if (remoteLm == null) {
    throw new CloudSyncRefusalError(
      `云端${kind === "sources" ? "音源" : "歌单"}文件无法确定更新状态（lastModified 缺失或无法解析），` +
        `无法判断云端与本地哪个更新，无法安全下载到本地约 ${localItemCount} 项。` +
        `若确认以云端为准，请强制下载。`,
    );
  }

  const localMeta = readLocalMeta(kind);
  if (localMeta == null) {
    // 本地从无同步标记：首次同步，或 writeLocalMeta 曾被静默写失败。
    // sources 的下载是整体替换（replaceAll），放行会丢掉本地独有音源 → 中止；
    // playlists 的下载是加法合并，不丢本地实体 → 放行，避免每次全新安装都被拦。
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
        `下载将覆盖本地约 ${localItemCount} 项。若确认要用云端覆盖，请强制下载。`,
    );
  }
}

async function getConfig(): Promise<WebdavConfig | null> {
  const s = await ensureSettingsLoaded();
  const url = (s.webdavUrl ?? "").trim().replace(/\/+$/, "");
  if (!url) return null;
  return {
    url,
    username: s.webdavUsername ?? "",
    password: s.webdavPassword ?? "",
  };
}

function authHeader(cfg: WebdavConfig): string {
  // RFC 7617：Basic 凭据按 UTF-8 编码。btoa 只接受 Latin1，密码含非 Latin1 字符
  // （中文等）会直接抛错导致同步整体不可用，必须先编成 UTF-8 字节再逐字节转 binary string。
  const credentials = `${cfg.username}:${cfg.password}`;
  const bytes = new TextEncoder().encode(credentials);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `Basic ${btoa(binary)}`;
}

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

function formatWriteFailure(action: string, status: number, statusText: string): string {
  if (status === 401 || status === 403) {
    return `${action}失败：WebDAV 认证失败或目录没有写入权限。请确认用户名、应用密码正确，并且该目录已授权可写。`;
  }
  if (status === 404 || status === 409) {
    return `${action}失败：WebDAV 服务地址不可用或远端目录无法创建。请确认服务地址正确，例如坚果云 https://dav.jianguoyun.com/dav/。`;
  }
  return `${action}失败: HTTP ${status} ${statusText}`;
}

// 出站代理不支持 AbortSignal：令牌只阻止后续步骤，已发送的远端请求无法撤回。
// 歌单和连接测试不传音源令牌，保持各自的同步行为。
async function webdavRequest(
  cfg: WebdavConfig,
  path: string,
  init: WebdavRequestInit,
  operation?: CustomSourceOperation,
): Promise<OutboundResponse> {
  operation?.assertActive();
  const response = await outboundRequest(buildUrl(cfg, path), {
    ...init,
    headers: {
      Authorization: authHeader(cfg),
      ...(init.headers ?? {}),
    },
  });
  operation?.assertActive();
  return response;
}

async function readSnapshot(cfg: WebdavConfig, path: string, operation?: CustomSourceOperation): Promise<WebdavSnapshot> {
  const snapshot = await readWebdavSnapshot(await webdavRequest(cfg, path, { method: "GET" }, operation));
  operation?.assertActive();
  return snapshot;
}

async function readWebdavText(cfg: WebdavConfig, path: string, operation?: CustomSourceOperation): Promise<string | null> {
  return (await readSnapshot(cfg, path, operation)).text;
}

async function remotePathExists(cfg: WebdavConfig, path: string, operation?: CustomSourceOperation): Promise<boolean> {
  const resp = await webdavRequest(cfg, path, {
    method: "PROPFIND",
    headers: { Depth: "0" },
  }, operation);
  if (resp.ok) return true;
  if (resp.status === 404 || resp.status === 409) return false;
  throw new Error(formatWriteFailure("检查", resp.status, resp.statusText));
}

async function ensureRemoteDirectory(cfg: WebdavConfig, path: string, operation?: CustomSourceOperation): Promise<void> {
  const segments = normalizeRemotePath(path).split("/").filter(Boolean);
  let currentPath = "";

  for (const segment of segments) {
    currentPath = joinRemotePath(currentPath, segment);
    if (await remotePathExists(cfg, currentPath, operation)) continue;

    const resp = await webdavRequest(cfg, currentPath, { method: "MKCOL" }, operation);
    if (!resp.ok && resp.status !== 405) {
      throw new Error(formatWriteFailure("创建目录", resp.status, resp.statusText));
    }
  }
}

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

function toMusicInfo(value: unknown): MusicInfo | null {
  if (!isObject(value)) return null;
  const id = getId(value.id ?? value.songmid ?? value.songId, "");
  const name = getString(value.name);
  if (!id || !name) return null;

  const source = getString(value.source, "wy") as MusicInfo["source"];
  const picUrl = getString(value.picUrl ?? value.img ?? value.pic);
  const music: MusicInfo = {
    id,
    name,
    singer: getString(value.singer ?? value.artist),
    albumName: getString(value.albumName ?? value.album),
    source,
  };

  const interval = getNumber(value.interval, Number.NaN);
  if (!Number.isNaN(interval)) music.interval = interval;
  const quality = getString(value.quality);
  if (quality) music.quality = quality;
  if (picUrl) {
    music.picUrl = picUrl;
    music.img = picUrl;
  }
  const url = getString(value.url);
  if (url) music.url = url;
  const mvId = getString(value.mvId).trim();
  if (source === "wy" && mvId && mvId !== "0") music.mvId = mvId;
  if (typeof value.isLocal === "boolean") music.isLocal = value.isLocal;
  return music;
}

function toMusicList(value: unknown): MusicInfo[] {
  if (!Array.isArray(value)) return [];
  return value.map(toMusicInfo).filter((music): music is MusicInfo => music != null);
}

async function inflateDesktopScript(script: string): Promise<string> {
  const trimmed = script.trim();
  if (!trimmed.startsWith("gz_")) return script;

  const bytes = Uint8Array.from(atob(trimmed.slice(3)), (char) => char.charCodeAt(0));
  const inflated = await inflateBytes(bytes, "deflate");
  return new TextDecoder().decode(inflated);
}

async function convertUserApiToCustomSource(
  api: UserApiSyncSource,
  scriptMap: Record<string, string>,
  index: number,
): Promise<CustomSourceItem | null> {
  const id = getId(api.id, `user_api_${index}_${Date.now()}`);
  const rawScript = getString(api.script) || scriptMap[id];
  if (!rawScript?.trim()) return null;

  const script = await inflateDesktopScript(rawScript);
  const info = parseDesktopUserApiInfo(script);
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

function buildPlayHistorySync(entries: HistoryEntry[]): PlayHistorySyncItem[] {
  // 本地可以留一年，上传只带最近 180 天 / 最多 2000 条：控制每次同步的体积。
  return selectHistoryForSync(entries)
    .filter((entry) => entry?.song?.id)
    .map(({ song, playedAt }) => {
      // 只写真实记录过的播放时间；未知写 0，不编造时间（移动端按 `playedAt > 0` 过滤）。
      const time = isUsablePlayedAt(playedAt) ? playedAt : 0;
      return {
        id: time > 0 ? `${song.source}_${song.id}_${time}` : `${song.source}_${song.id}`,
        musicInfo: song,
        playedAt: time,
        playTime: 0,
        maxTime: song.interval ?? 0,
        listId: null,
        source: "List",
      } satisfies PlayHistorySyncItem;
    });
}

async function buildPlaylistsSyncFile(): Promise<PlaylistsSyncFile> {
  const cloudRefs = (await readStoredCloudPlaylistRefs())
    .filter((ref) => !isWebdavLocalPlaylistRef(ref))
    .map(normalizeCloudPlaylistRefSource);

  return {
    version: "3",
    lastModified: Date.now(),
    data: {
      defaultList: [],
      loveList: useFavoritesStore.getState().favorites,
      userList: [
        ...usePlaylistStore.getState().playlists.map((playlist) => {
          const { songs, ...info } = playlist;
          return {
            ...info,
            // 桌面端歌单均为本地歌单，显式标记 source 供移动端正确归类（避免被识别为云端歌单）
            source: "local",
            list: songs,
          };
        }),
        // 移动端写入的云端歌单引用原样带回，桌面端不解释、不落地成本地歌单
        ...cloudRefs,
      ],
    },
    playHistory: buildPlayHistorySync(useHistoryStore.getState().entries),
  };
}

interface ParsedPlayHistory {
  /** 云端历史条目（含重复歌曲的不同天记录）；时间未知的 `playedAt` 为 0 */
  entries: HistoryEntry[];
}

function parsePlayHistory(value: unknown): ParsedPlayHistory {
  const entries: HistoryEntry[] = [];
  if (!Array.isArray(value)) return { entries };

  for (const item of value) {
    const music = isObject(item) && "musicInfo" in item ? toMusicInfo(item.musicInfo) : toMusicInfo(item);
    if (!music) continue;

    // 只认正的有限数：0 是「时间未知」哨兵，字段缺失也不补值。
    const playedAt = isObject(item) ? item.playedAt : undefined;
    entries.push({
      key: historyEntryKey(music),
      song: music,
      playedAt: isUsablePlayedAt(playedAt) ? playedAt : 0,
    });
  }
  return { entries };
}

interface ParsedPlaylistsSyncFile {
  favorites: MusicInfo[];
  playlists: Playlist[];
  /** 云端历史条目（按天保留），供 historyStore 合并 */
  historyEntries: HistoryEntry[];
  /**
   * userList 里的云端歌单引用（网易云 / QQ），原样透传不做本地化。
   * null 表示本次云端文件里**没有** userList 字段（旧格式）：无法区分
   * “旧格式没有该字段”和“新格式里确实删光了引用”，此时不能收敛本地引用。
   */
  cloudRefs: RemotePlaylistItem[] | null;
}

function parsePlaylistsSyncFile(text: string): ParsedPlaylistsSyncFile {
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new Error("云端歌单文件已损坏或不是有效的 JSON");
  }
  const data = isObject(payload.data) ? payload.data : payload;
  const favorites = toMusicList(data.loveList ?? data.favorites);
  const playlists: Playlist[] = [];
  const now = Date.now();

  const defaultList = toMusicList(data.defaultList);
  if (defaultList.length) {
    playlists.push({
      id: "desktop_default_list",
      name: "默认列表",
      songs: defaultList,
      createdAt: now,
      updatedAt: now,
    });
  }

  const cloudRefs: RemotePlaylistItem[] | null = Array.isArray(data.userList) ? [] : null;
  const userList = Array.isArray(data.userList) ? data.userList : data.playlists;
  if (Array.isArray(userList)) {
    for (const [index, item] of userList.entries()) {
      if (!isObject(item)) continue;
      const remote = item as RemotePlaylistItem;
      // 云端歌单（移动端只写引用，歌曲按需拉取）绝不是本地歌单：
      // 旧版此处照单全收，导致网易云歌单被物化成 0 首歌曲的“本地歌单”并回写污染双端数据。
      if (cloudRefs && !isWebdavLocalPlaylistRef(remote)) {
        cloudRefs.push(remote);
        continue;
      }
      const songs = toMusicList(remote.list ?? remote.songs);
      const name = getString(remote.name, `歌单 ${index + 1}`);
      playlists.push({
        id: getId(remote.id, `playlist_${now}_${index}`),
        name,
        description: getString(remote.description ?? remote.desc) || undefined,
        cover: getString(remote.cover ?? remote.picUrl ?? remote.img) || undefined,
        songs,
        createdAt: getNumber(remote.createdAt, now),
        updatedAt: getNumber(remote.updatedAt, now),
      });
    }
  }

  const { entries: historyEntries } = parsePlayHistory(
    payload.playHistory ?? data.playHistory ?? payload.history ?? data.history,
  );
  return { favorites, playlists, historyEntries, cloudRefs };
}

/** 上传自定义音源到 WebDAV（覆盖远端 user_apis.json）。 */
export async function uploadSourcesSync(options?: { force?: boolean }): Promise<void> {
  const operation = await requireCustomSourceAccess();
  return withSyncLock("上传音源", async () => {
    const cfg = await getConfig();
    operation.assertActive();
    if (!cfg) throw new Error("请先在设置中填写 WebDAV 地址");

    await ensureRemoteDirectory(cfg, REMOTE_ROOT_PATH, operation);

    const path = userApisPath();
    const remote = options?.force ? undefined : await readSnapshot(cfg, path, operation);
    if (remote) assertUploadNotConflicting("sources", remote.text);
    operation.assertActive();

    const sources = useCustomSourceStore.getState().sources;
    const body = buildUserApisSyncFile(sources);
    const sourcesLm = body.lastModified ?? Date.now();

    operation.assertActive();
    const resp = await webdavRequest(cfg, path, {
      method: "PUT",
      headers: await webdavWriteHeaders(remote, () => readSnapshot(cfg, path, operation)),
      body: JSON.stringify(body, null, 2),
    }, operation);
    operation.assertActive();
    checkWebdavPrecondition(resp.status);
    if (!resp.ok) {
      throw new Error(formatWriteFailure("上传音源", resp.status, resp.statusText));
    }
    // 本地标记必须在 PUT 成功后再写（与歌单上传一致），避免失败误拦后续下载。
    writeLocalMeta("sources", {
      lastModified: sourcesLm,
      itemCount: sources.length,
    });
  }, operation);
}

/** 读同步文件：优先新路径 /AuralFlow/，404/409 时回退旧 /LX_Music/（迁移）。 */
async function readSyncFileWithLegacyFallback(
  cfg: WebdavConfig,
  fileName: (root?: string) => string,
  operation?: CustomSourceOperation,
): Promise<string | null> {
  const primary = await readWebdavText(cfg, fileName(), operation);
  if (primary != null) return primary;
  // readWebdavText 只对 404/409 返回 null，其余错误会抛出：旧路径上的 401/网络故障
  // 必须原样上抛，不能被迁移兼容逻辑吞成“云端没有文件”。
  return readWebdavText(cfg, fileName(LEGACY_REMOTE_ROOT_PATH), operation);
}

export async function downloadSourcesSync(options?: { force?: boolean }): Promise<void> {
  const operation = await requireCustomSourceAccess();
  return withSyncLock("下载音源", async () => {
    const cfg = await getConfig();
    operation.assertActive();
    if (!cfg) throw new Error("请先在设置中填写 WebDAV 地址");

    const text = await readSyncFileWithLegacyFallback(cfg, userApisPath, operation);
    operation.assertActive();
    if (!text) throw new Error("云端没有音源文件");

    const localSources = useCustomSourceStore.getState().sources;
    assertCloudNotStale("sources", text, localSources.length, options?.force);

    const customSources = await parseUserApisSyncFile(text, convertUserApiToCustomSource);
    operation.assertActive();
    // 文件没有有效脚本时不能整体替换，否则会清空本地音源并在后续上传空文件。
    // 与移动端一致：0 项视为异常直接中止。
    if (customSources.length === 0) {
      throw new Error("云端音源缺少有效脚本内容，无法初始化");
    }
    // 解析可能异步解压；确认操作仍有效后才备份和替换，关闭期间不写本地数据。
    await writeLocalBackup("sources", localSources, operation);
    operation.assertActive();
    useCustomSourceStore.getState().replaceAll(customSources);

    operation.assertActive();
    const remoteLm = extractRemoteLastModified(text) ?? Date.now();
    writeLocalMeta("sources", {
      lastModified: remoteLm,
      itemCount: customSources.length,
    });
  }, operation);
}

async function awaitPlaylistData(): Promise<void> {
  const controllers = [favoritesPersistence, playlistPersistence, historyPersistence];
  await Promise.all(controllers.map((controller) => controller.ready));
  for (const controller of controllers) {
    if (controller.loadError) throw controller.loadError;
  }
}

async function playlistConfig(): Promise<WebdavConfig> {
  await awaitPlaylistData();
  const cfg = await getConfig();
  if (!cfg) throw new Error("请先在设置中填写 WebDAV 地址");
  return cfg;
}

async function putPlaylists(cfg: WebdavConfig, remote?: WebdavSnapshot): Promise<void> {
  await ensureRemoteDirectory(cfg, REMOTE_ROOT_PATH);
  const body = await buildPlaylistsSyncFile();

  const resp = await webdavRequest(cfg, playlistsPath(), {
    method: "PUT",
    headers: await webdavWriteHeaders(remote, () => readSnapshot(cfg, playlistsPath())),
    body: JSON.stringify(body, null, 2),
  });
  checkWebdavPrecondition(resp.status);
  if (!resp.ok) {
    throw new Error(formatWriteFailure("上传歌单", resp.status, resp.statusText));
  }
  // 本地标记必须在 PUT 成功后再写：若上传失败而 meta 已推进，
  // 下次下载会被 assertCloudNotStale 误判为“云端较旧”而拦截（与移动端修复一致）。
  writeLocalMeta("playlists", {
    lastModified: body.lastModified,
    itemCount:
      (body.data?.loveList?.length ?? 0) +
      (body.data?.userList?.length ?? 0) +
      (body.playHistory?.length ?? 0),
  });
}

export function uploadPlaylistsSync(options?: { force?: boolean }): Promise<void> {
  return withSyncLock("上传歌单", async () => {
    const cfg = await playlistConfig();
    const remote = options?.force ? undefined : await readSnapshot(cfg, playlistsPath());
    if (remote) assertUploadNotConflicting("playlists", remote.text);
    await putPlaylists(cfg, remote);
  });
}

async function mergePlaylists(text: string, options: { force?: boolean; automatic?: boolean; skipBackup?: boolean }): Promise<void> {
  const favorites = useFavoritesStore.getState().favorites;
  const playlists = usePlaylistStore.getState().playlists;
  const historyEntries = useHistoryStore.getState().entries;
  const totalLocal = favorites.length + playlists.length + historyEntries.length;

  try {
    assertCloudNotStale("playlists", text, totalLocal, options.force);
  } catch (error) {
    // 自动合并保留双方独有记录，设备时钟有偏差时仍需吸收远端新增项。
    if (!options.automatic || !(error instanceof CloudDataStaleError)) throw error;
  }

  const parsed = parsePlaylistsSyncFile(text);
  if (!options.skipBackup) await writeLocalBackup("playlists", { favorites, playlists, historyEntries });
  // 云端歌单引用以本次云端文件实际包含的集合为准收敛本地存储：
  // 移动端的语义是“从当前 store 生成引用，删了就没有”——云端文件里不存在的引用
  // 必须从本地删除，否则桌面端上传时会把已删除的歌单复活回云端。
  // cloudRefs 为 null 表示云端文件没有 userList 字段（旧格式），无从判断哪些引用
  // 已被删除，保持本地引用原样（归并去重，不新增也不删除）。
  if (parsed.cloudRefs != null) {
    await writeStoredCloudPlaylistRefs(parsed.cloudRefs);
  }
  // 合并而非覆盖：本地与远端收藏/歌单/历史并集,保留双端数据不丢失。
  useFavoritesStore.getState().mergeAll(parsed.favorites);
  usePlaylistStore.getState().mergeAll(parsed.playlists);
  useHistoryStore.getState().mergeAll(parsed.historyEntries);

  if (options.automatic) return; // 自动同步以最后一次 PUT 成功为准。
  const remoteLm = extractRemoteLastModified(text) ?? Date.now();
  writeLocalMeta("playlists", {
    lastModified: remoteLm,
    itemCount: parsed.favorites.length + parsed.playlists.length + parsed.historyEntries.length,
  });
}

export function downloadPlaylistsSync(options?: { force?: boolean; allowMissing?: boolean }): Promise<void> {
  return withSyncLock("下载歌单", async () => {
    const text = await readSyncFileWithLegacyFallback(await playlistConfig(), playlistsPath);
    if (text) return mergePlaylists(text, { force: options?.force });
    if (!options?.allowMissing) throw new Error("云端没有歌单文件");
  });
}

let autoPlaylistsSyncPromise: Promise<void> | null = null;

export function autoSyncPlaylistsOnce(): Promise<void> {
  if (autoPlaylistsSyncPromise) return autoPlaylistsSyncPromise;
  autoPlaylistsSyncPromise = withSyncLock("自动同步歌单", async () => {
    const cfg = await playlistConfig();
    let backedUp = false;
    await retryWebdavMerge(async () => {
      const remote = await readSnapshot(cfg, playlistsPath());
      const text = remote.text ?? await readWebdavText(cfg, playlistsPath(LEGACY_REMOTE_ROOT_PATH));
      if (text) {
        await mergePlaylists(text, { automatic: true, skipBackup: backedUp });
        backedUp = true;
      }
      await putPlaylists(cfg, remote);
    });
  }).finally(() => { autoPlaylistsSyncPromise = null; });
  return autoPlaylistsSyncPromise;
}

export async function testSync(): Promise<string> {
  try {
    return await withSyncLock("测试连接", async () => {
      const cfg = await getConfig();
      if (!cfg) return "未配置 WebDAV 地址";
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
