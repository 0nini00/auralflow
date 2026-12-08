/**
 * 移动端应用更新检查服务。
 *
 * 检查 GitHub Releases 是否有新版本，供 UpdateModal 展示。
 */

import { toMirroredGithubUrl } from "@lx/core";
import { fetchWithTimeout } from "@/utils/fetchWithTimeout";
import { CURRENT_VERSION } from "./mobileVersion";

export interface UpdateInfo {
  hasUpdate: boolean;
  currentVersion: string;
  latestVersion: string;
  releaseUrl: string;
  releaseName: string;
  changelog: string;
  /** 发布日期（GitHub `published_at` 原样保留，可能缺失） */
  publishedAt?: string;
  /** Release 里的 APK 安装包资产（已过滤 exe/msi 等桌面端产物） */
  apkAssets: ApkAsset[];
}

export interface ApkAsset {
  name: string;
  url: string;
  /**
   * GitHub 直连地址（未改写）。镜像不可用时按它重试——镜像站是第三方，随时可能挂，
   * 而国内直连虽然慢，至少是官方来源。
   */
  fallbackUrl: string;
  /** 字节数 */
  size: number;
  /** GitHub Release 资产提供的 SHA-256；旧资产可能没有 digest。 */
  sha256?: string;
}

const REPO_API = "https://api.github.com/repos/0nini00/auralflow/releases/latest";
export { CURRENT_VERSION } from "./mobileVersion";

interface GithubAsset {
  name?: unknown;
  browser_download_url?: unknown;
  size?: unknown;
  digest?: unknown;
}

function readAssetSha256(digest: unknown): string | undefined {
  if (digest == null) return undefined;
  if (typeof digest !== "string" || !/^sha256:[a-f\d]{64}$/i.test(digest)) {
    throw new Error("检查更新失败：安装包 SHA-256 信息无效");
  }
  return digest.slice("sha256:".length).toLowerCase();
}

/** 从 Release 资产里挑出与设备 ABI 匹配的 APK（abis 按系统偏好顺序） */
export function pickApkAssetForDevice(assets: ApkAsset[], abis: string[]): ApkAsset | null {
  if (assets.length === 0) return null;
  for (const abi of abis) {
    const match = assets.find((asset) => asset.name.toLowerCase().includes(abi.toLowerCase()));
    if (match) return match;
  }
  return assets[0] ?? null;
}

/** 比较单个 prerelease 标识：数字段按数值，字母段按字典序（rc2 < rc10）。 */
function comparePrereleaseIdentifier(a: string, b: string): number {
  const left = a.match(/\d+|\D+/g) ?? [a];
  const right = b.match(/\d+|\D+/g) ?? [b];
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const va = left[i];
    const vb = right[i];
    if (va === undefined) return -1;
    if (vb === undefined) return 1;
    const aNumeric = /^\d+$/.test(va);
    const bNumeric = /^\d+$/.test(vb);
    if (aNumeric && bNumeric) {
      const delta = Number(va) - Number(vb);
      if (delta !== 0) return delta > 0 ? 1 : -1;
    } else if (aNumeric !== bNumeric) {
      return aNumeric ? -1 : 1;
    } else if (va !== vb) {
      return va < vb ? -1 : 1;
    }
  }
  return 0;
}

/** prerelease 按 . 分段逐段比较。 */
function comparePrerelease(a: string, b: string): number {
  const left = a.split(".");
  const right = b.split(".");
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    if (left[i] === undefined) return -1;
    if (right[i] === undefined) return 1;
    const compared = comparePrereleaseIdentifier(left[i], right[i]);
    if (compared !== 0) return compared;
  }
  return 0;
}

/**
 * 语义化版本比较。prerelease 后缀（-rc1/-beta/-alpha 等）单独识别：
 * 同主版本下 prerelease 小于正式版（1.2.0-rc1 < 1.2.0），不同主版本仍按数字比较。
 * 项目 tag 目前是纯数字，此分支是防御性的，但 `parseInt(...)||0` 会把 rc1 归零
 * 导致 rc 与正式版判等，不能依赖。
 */
function compareVersions(a: string, b: string): number {
  const parse = (version: string): { core: number[]; prerelease: string | null } => {
    const normalized = version.replace(/^v/, "");
    const dash = normalized.indexOf("-");
    const core = (dash === -1 ? normalized : normalized.slice(0, dash))
      .split(".").map((seg) => parseInt(seg, 10) || 0);
    return { core, prerelease: dash === -1 ? null : normalized.slice(dash + 1) };
  };
  const left = parse(a);
  const right = parse(b);
  for (let i = 0; i < Math.max(left.core.length, right.core.length); i++) {
    const va = left.core[i] ?? 0;
    const vb = right.core[i] ?? 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  // 主版本号相同：有 prerelease 的一侧更小；两边都有则逐段比较（rc2 < rc10）。
  if (left.prerelease && !right.prerelease) return -1;
  if (!left.prerelease && right.prerelease) return 1;
  if (left.prerelease && right.prerelease) {
    return comparePrerelease(left.prerelease, right.prerelease);
  }
  return 0;
}

export async function checkForUpdates(): Promise<UpdateInfo> {
  const resp = await fetchWithTimeout(REPO_API, {
    headers: {
      Accept: "application/vnd.github+json",
      "User-Agent": "AuralFlowMobile/0.1",
    },
  });
  if (!resp.ok) throw new Error(`检查更新失败，请稍后重试`);
  const data = await resp.json() as Record<string, unknown>;
  const tagName = String(data.tag_name ?? "");
  const htmlUrl = String(data.html_url ?? `https://github.com/0nini00/auralflow/releases/latest`);
  const releaseName = String(data.name ?? tagName);
  const body = String(data.body ?? "");
  if (!tagName) throw new Error("检查更新失败: GitHub Releases 缺少版本号");
  const rawAssets = Array.isArray(data.assets) ? (data.assets as GithubAsset[]) : [];
  const apkAssets: ApkAsset[] = rawAssets
    .filter((asset) => typeof asset.name === "string" && asset.name.toLowerCase().endsWith(".apk"))
    .map((asset) => ({
      name: String(asset.name ?? ""),
      url: toMirroredGithubUrl(String(asset.browser_download_url ?? "")),
      fallbackUrl: String(asset.browser_download_url ?? ""),
      size: typeof asset.size === "number" ? asset.size : 0,
      sha256: readAssetSha256(asset.digest),
    }))
    .filter((asset) => asset.name.toLowerCase().endsWith(".apk") && asset.url);
  const hasUpdate = compareVersions(tagName, CURRENT_VERSION) > 0;
  return {
    hasUpdate,
    currentVersion: CURRENT_VERSION,
    latestVersion: tagName,
    releaseUrl: htmlUrl,
    releaseName,
    publishedAt: typeof data.published_at === "string" ? data.published_at : undefined,
    changelog: body.slice(0, 4000),
    apkAssets,
  };
}
