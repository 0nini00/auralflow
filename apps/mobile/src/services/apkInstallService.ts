import { NativeModules, Platform } from "react-native";
import RNFS from "react-native-fs";
import { commitDownloadedFile, createPartialDownloadPath, discardPartialDownload } from "./fileDownloadCommit";
import { logger } from "@/services/logger";
import { throwIfAborted, waitWithSignal } from "@/utils/cancellation";

/**
 * APK 应用内安装原生桥接（仅 Android）。
 *
 * 配合 updateService 使用：从 GitHub Releases 下载 APK 到缓存目录后，
 * 通过系统安装器完成安装。Android 8+ 需要用户授予「安装未知应用」权限。
 */
interface NativeApkInstallerModule {
  /** 设备支持的 ABI 列表，按系统偏好顺序（如 ["arm64-v8a", "armeabi-v7a", ...]） */
  getSupportedAbis(): Promise<string[]>;
  hasInstallPermission(): Promise<boolean>;
  openInstallPermissionSettings(): Promise<boolean>;
  /** 当前活跃网络是否为 Wi-Fi（用于仅 Wi-Fi 后台自动下载更新）。 */
  isWifiConnected?(): Promise<boolean>;
  /** 拉起系统安装器。文件不存在/过小时抛错。 */
  installApk(path: string): Promise<boolean>;
}

const nativeModule = (NativeModules as Record<string, unknown>).ApkInstallerModule as
  | NativeApkInstallerModule
  | undefined;

export function isApkInstallSupported(): boolean {
  return Platform.OS === "android" && nativeModule != null;
}

export async function getSupportedAbis(): Promise<string[]> {
  if (!nativeModule) return [];
  return nativeModule.getSupportedAbis();
}

export async function hasInstallPermission(): Promise<boolean> {
  if (!nativeModule) return false;
  return nativeModule.hasInstallPermission();
}

export async function openInstallPermissionSettings(): Promise<boolean> {
  if (!nativeModule) return false;
  return nativeModule.openInstallPermissionSettings();
}

export async function isWifiConnected(): Promise<boolean> {
  if (Platform.OS !== "android" || typeof nativeModule?.isWifiConnected !== "function") {
    return false;
  }
  return nativeModule.isWifiConnected();
}

export async function installApk(path: string): Promise<boolean> {
  if (!nativeModule) throw new Error("当前设备不支持应用内安装");
  return nativeModule.installApk(path);
}

const UPDATE_DIR = `${RNFS.CachesDirectoryPath}/updates`;
const DOWNLOAD_CONNECT_TIMEOUT_MS = 15_000;
const DOWNLOAD_READ_TIMEOUT_MS = 30_000;
const APK_ZIP_HEADER_BASE64 = "UEsDBA==";

export interface ApkIntegrity {
  size: number;
  sha256?: string;
}

class ApkIntegrityError extends Error {}

function requireIntegrity(expected: ApkIntegrity): void {
  if (!Number.isSafeInteger(expected.size) || expected.size <= 0) {
    throw new Error("安装包发布大小无效，请重新检查更新");
  }
  if (expected.sha256 !== undefined && !/^[a-f\d]{64}$/i.test(expected.sha256)) {
    throw new Error("安装包发布校验值无效，请重新检查更新");
  }
}

async function validateApk(path: string, expected: ApkIntegrity, signal?: AbortSignal): Promise<void> {
  throwIfAborted(signal);
  const size = Number((await RNFS.stat(path)).size);
  throwIfAborted(signal);
  if (size !== expected.size) {
    throw new ApkIntegrityError(`安装包下载不完整（应为 ${expected.size} 字节，实际 ${size} 字节），请重新下载`);
  }
  const header = await RNFS.read(path, 4, 0, "base64");
  throwIfAborted(signal);
  if (header !== APK_ZIP_HEADER_BASE64) throw new ApkIntegrityError("下载内容不是 APK 安装包，请重新下载");
  if (expected.sha256) {
    const digest = await RNFS.hash(path, "sha256");
    throwIfAborted(signal);
    if (digest.toLowerCase() !== expected.sha256.toLowerCase()) {
      throw new ApkIntegrityError("安装包 SHA-256 校验失败，请重新下载");
    }
  }
}

export function getApkDownloadPath(fileName: string): string {
  if (!fileName || /[/\\:\u0000-\u001f]/.test(fileName) || !fileName.toLowerCase().endsWith(".apk")) {
    throw new Error("安装包文件名无效");
  }
  return `${UPDATE_DIR}/${fileName}`;
}

/** 只复用完整安装包；旧版直接写入正式路径留下的半成品在这里移除。 */
export async function isApkDownloaded(path: string, expected: ApkIntegrity, signal?: AbortSignal): Promise<boolean> {
  requireIntegrity(expected);
  throwIfAborted(signal);
  const exists = await RNFS.exists(path);
  throwIfAborted(signal);
  if (!exists) return false;
  try {
    await validateApk(path, expected, signal);
    return true;
  } catch (error) {
    if (!(error instanceof ApkIntegrityError)) throw error;
    throwIfAborted(signal);
    await RNFS.unlink(path);
    logger.warn("已清除未通过校验的更新安装包", error);
    return false;
  }
}

export interface ApkDownloadProgress {
  bytesWritten: number;
  contentLength: number;
}

export async function downloadApk(
  url: string,
  path: string,
  expected: ApkIntegrity,
  onProgress: (progress: ApkDownloadProgress) => void,
  signal?: AbortSignal,
): Promise<void> {
  requireIntegrity(expected);
  throwIfAborted(signal);
  await RNFS.mkdir(UPDATE_DIR);
  throwIfAborted(signal);
  const partialPath = createPartialDownloadPath(path);
  const job = RNFS.downloadFile({
    fromUrl: url,
    toFile: partialPath,
    connectionTimeout: DOWNLOAD_CONNECT_TIMEOUT_MS,
    readTimeout: DOWNLOAD_READ_TIMEOUT_MS,
    progressInterval: 300,
    progress: (res) => {
      if (signal?.aborted) return;
      onProgress({ bytesWritten: res.bytesWritten, contentLength: res.contentLength });
    },
  });
  const abort = () => {
    try {
      RNFS.stopDownload(job.jobId);
    } catch (error) {
      logger.warn("停止更新包下载失败", error);
    }
  };
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) abort();
  let nativeSettled = false;
  let cleanup: Promise<void> | undefined;
  const discardOwnFile = () => cleanup ??= discardPartialDownload(partialPath);
  // 取消等待后，原生任务可能仍在写入；它只能清理自己的临时文件。
  const discardCancelled = async () => {
    nativeSettled = true;
    if (signal?.aborted) await discardOwnFile();
  };
  void job.promise.then(discardCancelled, discardCancelled).catch((error) => {
    logger.warn("清理已取消的更新包下载失败", error);
  });
  try {
    const result = await waitWithSignal(job.promise, signal);
    throwIfAborted(signal);
    if (result.statusCode !== 200) throw new Error(`安装包下载失败（HTTP ${result.statusCode}）`);
    if (result.bytesWritten !== expected.size) throw new ApkIntegrityError("安装包下载不完整，请重新下载");
    await validateApk(partialPath, expected, signal);
    await commitDownloadedFile(partialPath, path, result.bytesWritten, signal);
    throwIfAborted(signal);
  } catch (error) {
    // 原生仍在写的取消任务由结算回调清理；其他失败已经结束，可以立即清理。
    if (!signal?.aborted || nativeSettled) {
      try {
        await discardOwnFile();
      } catch (cleanupError) {
        logger.warn("清理失败的更新包下载失败", cleanupError);
      }
    }
    throw error;
  } finally {
    signal?.removeEventListener("abort", abort);
  }
}
