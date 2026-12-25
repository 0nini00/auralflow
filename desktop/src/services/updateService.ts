/**
 * 桌面端应用更新：检查 + 应用内安装。
 *
 * 走 Tauri 官方 updater 插件（Rust 侧）：检查与下载都读 GitHub Releases 上的静态
 * 清单 `latest.json`（地址见 `tauri.conf.json` 的 `plugins.updater.endpoints`），
 * 安装包签名由插件强制校验，**无法关闭**。
 *
 * 与旧实现的差别：旧版只拿 `api.github.com/repos/.../releases/latest` 比版本号，
 * 然后把用户丢到浏览器手动下载；且任何失败都 `return null`，与「已是最新」不可
 * 区分。现在结果分三态，失败就是失败。
 */

import { check, type Update } from "@tauri-apps/plugin-updater";
import { getVersion } from "@tauri-apps/api/app";
import { logger } from "@/services/logger";

/** 兜底跳转用：发布页 tag 地址 */
const RELEASE_TAG_BASE = "https://github.com/0nini00/auralflow/releases/tag/v";

export interface UpdateAvailable {
  kind: "available";
  currentVersion: string;
  latestVersion: string;
  /** 发布说明（latest.json 的 notes），可能是空串 */
  notes: string;
  /** 发布日期（RFC 3339），可能缺失 */
  date: string | null;
  /** 更新器不可用时的兜底入口 */
  releaseUrl: string;
}

export interface UpdateUpToDate {
  kind: "latest";
  currentVersion: string;
}

export interface UpdateCheckFailed {
  kind: "failed";
  currentVersion: string;
  reason: string;
}

export type UpdateCheckResult = UpdateAvailable | UpdateUpToDate | UpdateCheckFailed;

export interface UpdateProgress {
  downloaded: number;
  /** null 表示服务端没给 Content-Length */
  total: number | null;
  /** 下载与验签已完成，接下来把控制权交给安装器 */
  readyToInstall: boolean;
}

/** 已检出、等待下载或安装的更新资源；由 downloadPendingUpdate / installPendingUpdate 消费 */
let pendingUpdate: Update | null = null;
/** 已通过插件 download() 完成下载与验签的版本号（与 pendingUpdate 一一对应） */
let downloadedVersion: string | null = null;
/** 正在进行的下载任务（按具体 Update 实例绑定，防止重检误关正在下载的资源句柄） */
let inflightDownload: { target: Update; version: string; promise: Promise<void> } | null = null;
const downloadProgressListeners = new Set<(progress: UpdateProgress) => void>();

function closeUpdateSafely(target: Update | null): void {
  if (!target) return;
  if (inflightDownload?.target === target) {
    // 正在下载中的资源不能立刻 close，等本次下载结束再释放，避免 Rust ResourceTable 句柄失效。
    void inflightDownload.promise.finally(() => {
      void target.close?.().catch(() => undefined);
    });
    return;
  }
  void target.close?.().catch(() => undefined);
}

function notifyDownloadProgress(progress: UpdateProgress): void {
  for (const listener of downloadProgressListeners) {
    try {
      listener(progress);
    } catch {
      // 单个监听异常不影响下载主流程
    }
  }
}

export function isPendingUpdateDownloaded(version?: string): boolean {
  if (!pendingUpdate || !downloadedVersion) return false;
  if (version && downloadedVersion !== version) return false;
  return pendingUpdate.version === downloadedVersion;
}

export function __resetUpdateServiceForTests(): void {
  pendingUpdate = null;
  downloadedVersion = null;
  inflightDownload = null;
  downloadProgressListeners.clear();
}

/**
 * 读取真实的应用版本。Tauri 侧读的是打包配置里的版本号（`tauri.conf.json` / `Cargo.toml`），
 * 界面上不再自己写一份常量；设置页「关于」与更新检查共用这一个来源。
 */
export async function readAppVersion(): Promise<string> {
  try {
    return await getVersion();
  } catch {
    // 拿不到版本不当作致命：插件自己会把 current_version 报给清单
    return "";
  }
}

function describeError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  if (!raw) return "未知错误";
  // 清单缺失 / 签名不通过时插件抛的是原文，原样透出比吞成「检查失败」有用
  return raw.length > 300 ? `${raw.slice(0, 300)}…` : raw;
}

/**
 * 检查更新。永不抛错——失败作为 `kind: "failed"` 返回，由调用方决定怎么显示。
 */
export async function checkForUpdate(): Promise<UpdateCheckResult> {
  const currentVersion = await readAppVersion();
  try {
    const update = await check();
    if (!update) {
      closeUpdateSafely(pendingUpdate);
      pendingUpdate = null;
      downloadedVersion = null;
      return { kind: "latest", currentVersion };
    }
    // 同版本且正在下载或已下载就绪：保留既有 Update 实例（Rust 字节资源绑定在具体实例上），关闭多余的新实例。
    const reuseExisting =
      pendingUpdate != null &&
      pendingUpdate.version === update.version &&
      (downloadedVersion === update.version || inflightDownload?.target === pendingUpdate);
    if (reuseExisting) {
      if (update !== pendingUpdate) {
        void update.close?.().catch(() => undefined);
      }
    } else {
      if (pendingUpdate && pendingUpdate !== update) {
        closeUpdateSafely(pendingUpdate);
      }
      pendingUpdate = update;
      downloadedVersion = null;
    }
    logger.info("[更新] 发现新版本", update.version);
    return {
      kind: "available",
      currentVersion: currentVersion || update.currentVersion,
      latestVersion: update.version,
      notes: (update.body ?? "").trim(),
      date: update.date ?? null,
      releaseUrl: `${RELEASE_TAG_BASE}${update.version}`,
    };
  } catch (error) {
    const reason = describeError(error);
    logger.warn("[更新] 检查更新失败", reason);
    return { kind: "failed", currentVersion, reason };
  }
}

/**
 * 后台静默下载并验签已检出的更新包（不自动安装，完成后等待用户手动触发安装）。
 * 同一 Update 实例并发调用共享同一下载任务；已下载完成时直接幂等返回。
 */
export async function downloadPendingUpdate(
  onProgress?: (progress: UpdateProgress) => void,
): Promise<void> {
  const target = pendingUpdate;
  if (!target) throw new Error("没有待下载的更新，请先检查更新");

  if (downloadedVersion === target.version) {
    onProgress?.({ downloaded: 0, total: null, readyToInstall: true });
    return;
  }

  if (onProgress) downloadProgressListeners.add(onProgress);
  try {
    let active = inflightDownload;
    if (!active || active.target !== target) {
      let downloaded = 0;
      let total: number | null = null;
      logger.info("[更新] 开始后台下载新版本", target.version);
      const promise = target
        .download((event) => {
          switch (event.event) {
            case "Started":
              total = event.data.contentLength ?? null;
              notifyDownloadProgress({ downloaded: 0, total, readyToInstall: false });
              break;
            case "Progress":
              downloaded += event.data.chunkLength;
              notifyDownloadProgress({ downloaded, total, readyToInstall: false });
              break;
            case "Finished":
              notifyDownloadProgress({ downloaded, total, readyToInstall: true });
              break;
            default:
              break;
          }
        })
        .then(() => {
          if (pendingUpdate === target) {
            downloadedVersion = target.version;
          }
          logger.info("[更新] 后台下载与验签完成", target.version);
        })
        .catch((error) => {
          logger.error("[更新] 后台下载失败", error);
          throw error;
        })
        .finally(() => {
          if (inflightDownload?.target === target) {
            inflightDownload = null;
          }
        });
      active = { target, version: target.version, promise };
      inflightDownload = active;
    }
    await active.promise;
  } finally {
    if (onProgress) downloadProgressListeners.delete(onProgress);
  }
}

/**
 * 下载（若尚未下载）并安装已检出的更新（进度经回调上报）。
 *
 * Windows 上这个 Promise 通常不会正常返回：插件调起安装器后立即
 * `std::process::exit(0)`（见 tauri-plugin-updater 的 updater.rs），随后 NSIS
 * 安装器以 passive 模式静默装完，并把应用重新拉起来。所以调用方必须先把
 * 「安装中」当成终态画出来，不要指望拿到返回值再更新界面。
 *
 * 调用前请先落盘未保存的持久化数据（Rust 侧 exit(0) 不会走 JS 的 pagehide）。
 */
export async function installPendingUpdate(
  onProgress: (progress: UpdateProgress) => void,
): Promise<void> {
  const target = pendingUpdate;
  if (!target) throw new Error("没有待安装的更新，请先检查更新");

  if (downloadedVersion !== target.version) {
    await downloadPendingUpdate(onProgress);
  } else {
    onProgress({ downloaded: 0, total: null, readyToInstall: true });
  }

  if (pendingUpdate !== target || downloadedVersion !== target.version) {
    throw new Error("更新包状态已变更，请重新检查更新");
  }

  logger.info("[更新] 开始安装已就绪的新版本", target.version);
  try {
    await target.install();
  } catch (error) {
    logger.error("[更新] 安装失败", error);
    throw error;
  }
}
