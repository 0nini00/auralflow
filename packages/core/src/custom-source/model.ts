import { parseDesktopUserApiInfo, type DesktopUserApiHeaderInfo } from "./script-header";
import type { CustomSourceDeepTestResult } from "./deep-test";

/**
 * 自定义源的数据模型与纯状态变换。
 *
 * 两端 store 的持久化方式不同（桌面走 library 命名空间，移动端走 AsyncStorage），
 * 但条目形状、读盘归一化与「瞬态不落盘」是同一套规则：WebDAV 在两端之间同步的
 * 正是这些条目，规则分叉会让一端写出的数据在另一端被解释成别的状态。
 */
export type CustomSourceTestStatus = "idle" | "testing" | "ok" | "failed";
export type CustomSourceUpdateStatus = "idle" | "checking" | "latest" | "available" | "failed";

export interface CustomSourceSourceInfo {
  type: "music";
  actions: string[];
  qualitys: string[];
}

export interface CustomSourceItem {
  id: string;
  name: string;
  description: string;
  script: string;
  enabled: boolean;
  allowShowUpdateAlert: boolean;
  author?: string;
  homepage?: string;
  version?: string;
  sources?: Record<string, CustomSourceSourceInfo>;
  testStatus: CustomSourceTestStatus;
  testMessage?: string;
  updateStatus?: CustomSourceUpdateStatus;
  updateMessage?: string;
  updateLog?: string;
  updateUrl?: string;
  updateCheckedAt?: number;
  createdAt: number;
  updatedAt: number;
}

/** 未初始化的能力保持待定；已有声明时只调度当前平台真正支持的取链档位。 */
export function getCustomSourcePlaybackQualities(
  source: Pick<CustomSourceItem, "sources">,
  platform: string,
  requested: readonly string[],
): string[] {
  if (source.sources === undefined) return [...requested];
  const capability = source.sources[platform];
  if (!capability?.actions.includes("musicUrl")) return [];
  return capability.qualitys.length
    ? requested.filter(quality => capability.qualitys.includes(quality))
    : [...requested];
}

/** 脚本经 `updateAlert` 事件或远端比对得出的更新提示。 */
export interface CustomSourceUpdateAlert {
  log: string;
  updateUrl?: string;
}

/** 远端更新检查节流间隔：同一源距上次远端检查不足 24 小时不再重复拉取。 */
export const CUSTOM_SOURCE_REMOTE_CHECK_MIN_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * 新导入条目的 id：`user_api_<随机段>_<毫秒时间戳>`。
 * id 同时是运行时缓存与更新检查去重的键，随机段取 8 位 base36，足以区分同一毫秒内的多次导入。
 */
export function createCustomSourceId(random: () => number = Math.random): string {
  return `user_api_${random().toString(36).slice(2, 10)}_${Date.now()}`;
}

export type CustomSourcePatch = Partial<CustomSourceItem> | ((current: CustomSourceItem) => Partial<CustomSourceItem>);

/** 按 id 更新。异步检查依赖的状态要在提交时读取，避免使用检查开始时的旧值。 */
export function patchCustomSource(
  sources: CustomSourceItem[],
  id: string,
  patch: CustomSourcePatch,
): CustomSourceItem[] {
  return sources.map((source) => {
    if (source.id !== id) return source;
    const changes = typeof patch === "function" ? patch(source) : patch;
    return { ...source, ...changes, updatedAt: Date.now() };
  });
}

export function customSourceInitErrorPrefix(source: Pick<CustomSourceItem, "name" | "id">): string {
  return `自定义音源 ${source.name} (${source.id}) 初始化失败: `;
}

/** 测试只验证取链。没有收到脚本提示时，不推断远端是否有更新。 */
export function buildCustomSourceTestPatch(current: CustomSourceItem, result: CustomSourceDeepTestResult): Partial<CustomSourceItem> {
  const test: Partial<CustomSourceItem> = {
    sources: result.sources,
    testStatus: result.ok ? "ok" : "failed",
    testMessage: result.message,
  };
  if (current.updateStatus === "checking") return test;
  if (result.updateAlert) return { ...test, ...buildCustomSourceUpdatePatch(result.updateAlert) };

  // 桌面端检查更新时会持久化初始化错误。重新收到平台声明即可确认初始化已恢复。
  if (result.sources && current.updateStatus === "failed" && current.updateMessage?.startsWith(customSourceInitErrorPrefix(current))) {
    return { ...test, updateStatus: "idle", updateMessage: undefined, updateCheckedAt: undefined,
      updateLog: undefined, updateUrl: undefined };
  }
  return test;
}

// LX 的 updateAlert 没有状态码。仅识别已知的整条连接失败通知，避免误判提到故障的版本说明。
function manualUpdateFailure(log: unknown) {
  if (typeof log !== "string" || log.trim() !== "无法连接到服务器，请手动查看更新") return undefined;
  return {
    updateStatus: "failed" as const,
    updateMessage: `更新检查失败：${log.trim()}`,
    updateLog: undefined,
  };
}

/** 检查本身抛错时，没有本次可供手动查看的地址。 */
export function buildCustomSourceUpdateFailurePatch(message: string): Partial<CustomSourceItem> {
  return {
    updateStatus: "failed",
    updateMessage: message,
    updateLog: undefined,
    updateUrl: undefined,
    updateCheckedAt: Date.now(),
  };
}

/** 仅在完整检查结束时将无提示记为最新，测试或播放期间只处理脚本实际发出的提示。 */
export function buildCustomSourceUpdatePatch(
  updateAlert?: CustomSourceUpdateAlert,
): Partial<CustomSourceItem> {
  const updateCheckedAt = Date.now();
  if (!updateAlert) {
    return {
      updateStatus: "latest",
      updateMessage: undefined,
      updateLog: undefined,
      updateUrl: undefined,
      updateCheckedAt,
    };
  }
  return {
    ...(manualUpdateFailure(updateAlert.log) ?? {
      updateStatus: "available",
      updateMessage: "发现更新",
      updateLog: updateAlert.log,
    }),
    updateUrl: updateAlert.updateUrl,
    updateCheckedAt,
  };
}

/** 更新地址的唯一判定：只接受不超长的 http(s)，供脚本上报、远端比对与读盘归一化共用。 */
export function isAllowedCustomSourceUpdateUrl(value: unknown): value is string {
  return typeof value === "string" && /^https?:\/\//.test(value) && value.length <= 1024;
}

function mergeHeaderInfo(source: CustomSourceItem): CustomSourceItem {
  let info: DesktopUserApiHeaderInfo;
  try {
    info = parseDesktopUserApiInfo(source.script);
  } catch {
    // 头部无法解析的历史条目保留原字段：读盘归一化不能因为一条坏脚本丢掉整份列表。
    return source;
  }

  return {
    ...source,
    name: info.name || source.name,
    description: info.description || source.description,
    author: info.author || undefined,
    homepage: info.homepage || undefined,
    version: info.version || undefined,
  };
}

/**
 * 读盘 / 云端替换时的归一化：以脚本头部为准重算展示字段，
 * 并把上次进程遗留的进行中状态（testing / checking）复位成 idle。
 *
 * `updateUrl` 在这里一并按脚本上报同一套规则校验：WebDAV 同步的 `replaceAll`
 * 直接用本函数归一化云端条目，不校验就会让恶意同步数据把 `intent://`、`javascript:`
 * 之类的地址写进 store，随后被界面直接交给系统打开。
 */
export function normalizeCustomSourceForStore(source: CustomSourceItem): CustomSourceItem {
  const normalized = mergeHeaderInfo(source);
  return {
    ...normalized,
    updateUrl: isAllowedCustomSourceUpdateUrl(normalized.updateUrl) ? normalized.updateUrl : undefined,
    testStatus:
      normalized.testStatus === "testing" ? "idle" : normalized.testStatus ?? "idle",
    testMessage: normalized.testStatus === "testing" ? undefined : normalized.testMessage,
    updateStatus:
      normalized.updateStatus === "checking" ? "idle" : normalized.updateStatus ?? "idle",
    updateMessage: normalized.updateStatus === "checking" ? undefined : normalized.updateMessage,
    // 旧版把连接失败保存成了可更新。沿用实际检查时间及上面校验过的手动地址。
    ...(normalized.updateStatus === "available" && manualUpdateFailure(normalized.updateLog)),
    allowShowUpdateAlert: normalized.allowShowUpdateAlert ?? true,
  };
}

/**
 * 写盘前剔除瞬态：测试结果不落盘，进行中的更新检查落盘为 idle。
 * 已得出结论的更新状态（latest / available / failed）保留，供下次启动节流判断。
 */
export function stripCustomSourceTransientState(sources: CustomSourceItem[]): CustomSourceItem[] {
  return sources.map((source) => ({
    ...source,
    testStatus: "idle",
    testMessage: undefined,
    updateStatus: source.updateStatus === "checking" ? "idle" : source.updateStatus,
    updateMessage: source.updateStatus === "checking" ? undefined : source.updateMessage,
  }));
}
