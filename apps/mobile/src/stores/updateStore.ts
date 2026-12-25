import AsyncStorage from "@react-native-async-storage/async-storage";
import { create } from "zustand";
import { showToast } from "@/components/ui/Toast";
import {
  downloadApk,
  getApkDownloadPath,
  getSupportedAbis,
  isApkDownloaded,
  isApkInstallSupported,
  isWifiConnected,
} from "@/services/apkInstallService";
import { logger } from "@/services/logger";
import { checkForUpdates, pickApkAssetForDevice, type ApkAsset, type UpdateInfo } from "@/services/updateService";

export const UPDATE_SETTINGS_KEY = "auralflow.mobile.updateSettings";

/**
 * 移动端后台自动下载更新策略：
 * - `wifi`（默认）：仅非计费 Wi-Fi 环境下自动静默下载并校验 APK；
 * - `always`：任意网络（含移动流量）自动静默下载；
 * - `off`：关闭后台自动下载，仅发现新版本时轻提示。
 */
export type AutoDownloadUpdateMode = "wifi" | "always" | "off";

export type MobileUpdateDownloadPhase = "idle" | "downloading" | "ready" | "failed";

export function normalizeAutoDownloadMode(value: unknown): AutoDownloadUpdateMode {
  if (value === "wifi" || value === "always" || value === "off") return value;
  return "wifi";
}

interface UpdateStoreState {
  autoDownloadMode: AutoDownloadUpdateMode;
  settingsLoaded: boolean;
  info: UpdateInfo | null;
  modalVisible: boolean;
  downloadPhase: MobileUpdateDownloadPhase;
  downloadedBytes: number;
  totalBytes: number;
  downloadError: string | null;
  loadSettings: () => Promise<void>;
  setAutoDownloadMode: (mode: AutoDownloadUpdateMode) => Promise<void>;
  openModal: (nextInfo?: UpdateInfo) => void;
  closeModal: () => void;
  cancelBackgroundDownload: () => void;
  startBackgroundCheck: () => Promise<void>;
}

/** 覆盖整个 startBackgroundCheck（含早期检查与下载阶段）的取消令牌，避免前台/后台竞态双写。 */
let backgroundController: AbortController | null = null;
let loadSettingsPromise: Promise<void> | null = null;
let settingsMutationSeq = 0;
let settingsWriteChain: Promise<void> = Promise.resolve();

function buildSources(asset: ApkAsset): string[] {
  if (!asset.fallbackUrl || asset.url === asset.fallbackUrl) return [asset.url];
  return [asset.url, asset.fallbackUrl];
}

function abortBackgroundTask(): void {
  if (backgroundController) {
    backgroundController.abort();
    backgroundController = null;
  }
}

export function __resetMobileUpdateStoreForTests(): void {
  abortBackgroundTask();
  loadSettingsPromise = null;
  settingsMutationSeq = 0;
  settingsWriteChain = Promise.resolve();
  useUpdateStore.setState({
    autoDownloadMode: "wifi",
    settingsLoaded: false,
    info: null,
    modalVisible: false,
    downloadPhase: "idle",
    downloadedBytes: 0,
    totalBytes: 0,
    downloadError: null,
  });
}

export const useUpdateStore = create<UpdateStoreState>()((set, get) => ({
  autoDownloadMode: "wifi",
  settingsLoaded: false,
  info: null,
  modalVisible: false,
  downloadPhase: "idle",
  downloadedBytes: 0,
  totalBytes: 0,
  downloadError: null,

  loadSettings: async () => {
    if (get().settingsLoaded) return;
    if (!loadSettingsPromise) {
      const seqAtStart = settingsMutationSeq;
      loadSettingsPromise = (async () => {
        try {
          const raw = await AsyncStorage.getItem(UPDATE_SETTINGS_KEY);
          if (settingsMutationSeq !== seqAtStart) return;
          if (raw) {
            const parsed = JSON.parse(raw) as { autoDownloadMode?: unknown };
            set({
              autoDownloadMode: normalizeAutoDownloadMode(parsed?.autoDownloadMode),
              settingsLoaded: true,
            });
            return;
          }
        } catch (error) {
          if (settingsMutationSeq !== seqAtStart) return;
          logger.warn("[更新设置] 读取自动下载配置失败，回退默认仅 Wi-Fi", error);
        }
        if (settingsMutationSeq !== seqAtStart) return;
        set({ autoDownloadMode: "wifi", settingsLoaded: true });
      })().finally(() => {
        loadSettingsPromise = null;
      });
    }
    await loadSettingsPromise;
  },

  setAutoDownloadMode: async (mode) => {
    const normalized = normalizeAutoDownloadMode(mode);
    const previous = get().autoDownloadMode;
    const mutationSeq = ++settingsMutationSeq;
    set({ autoDownloadMode: normalized, settingsLoaded: true });
    if (normalized === "off") {
      get().cancelBackgroundDownload();
    }
    const writeTask = settingsWriteChain.then(async () => {
      try {
        await AsyncStorage.setItem(
          UPDATE_SETTINGS_KEY,
          JSON.stringify({ v: 1, autoDownloadMode: normalized }),
        );
      } catch (error) {
        logger.error("[更新设置] 保存自动下载策略失败", error);
        // 仅当仍是最新一次修改时回滚，避免覆盖用户之后的新选择。
        if (settingsMutationSeq === mutationSeq) {
          set({ autoDownloadMode: previous });
        }
        const detail = error instanceof Error ? error.message : String(error);
        showToast(`保存自动更新设置失败：${detail}`, { kind: "error" });
      }
    });
    settingsWriteChain = writeTask.catch(() => undefined);
    await writeTask;
  },

  openModal: (nextInfo) => {
    const prev = get();
    const targetInfo = nextInfo ?? prev.info;
    if (!targetInfo) return;
    const versionChanged =
      prev.info != null && prev.info.latestVersion !== targetInfo.latestVersion;
    if (versionChanged) {
      // 切到新版本时必须立刻中止旧版本的后台下载，避免旧任务完成反写新版本为 ready。
      abortBackgroundTask();
    }
    set({
      info: targetInfo,
      modalVisible: true,
      ...(versionChanged
        ? {
            downloadPhase: "idle" as const,
            downloadedBytes: 0,
            totalBytes: 0,
            downloadError: null,
          }
        : {}),
    });
  },

  closeModal: () => set({ modalVisible: false }),

  cancelBackgroundDownload: () => {
    abortBackgroundTask();
    if (get().downloadPhase === "downloading") {
      set({ downloadPhase: "idle", downloadedBytes: 0, totalBytes: 0 });
    }
  },

  startBackgroundCheck: async () => {
    // 入口即建立取消令牌，覆盖所有 await 窗口：前台一旦开始安装调 cancelBackgroundDownload() 可随时截断。
    abortBackgroundTask();
    const controller = new AbortController();
    backgroundController = controller;
    const isActive = () => backgroundController === controller && !controller.signal.aborted;

    try {
      await get().loadSettings();
      if (!isActive()) return;

      let info: UpdateInfo;
      try {
        info = await checkForUpdates();
      } catch (error) {
        if (isActive()) logger.error("[启动更新] 检查更新失败", error);
        return;
      }
      if (!isActive() || !info.hasUpdate) return;

      const prev = get();
      const sameVersion = prev.info?.latestVersion === info.latestVersion;
      if (sameVersion && (prev.downloadPhase === "downloading" || prev.downloadPhase === "ready")) {
        return;
      }
      // 若用户当前已打开同版本弹窗（可能正在前台下载），不再覆盖 info 或另起后台下载。
      if (sameVersion && prev.modalVisible) {
        return;
      }

      if (!sameVersion) {
        set({
          info,
          downloadPhase: "idle",
          downloadedBytes: 0,
          totalBytes: 0,
          downloadError: null,
        });
      } else {
        set({ info, downloadError: null });
      }

      const isCurrentVersionActive = () =>
        isActive() && get().info?.latestVersion === info.latestVersion;

      const notifyAvailable = (suffix?: string) => {
        if (!isCurrentVersionActive() || get().modalVisible) return;
        showToast(`发现新版本 v${info.latestVersion}${suffix ? `（${suffix}）` : ""}`, {
          kind: "info",
          duration: 7000,
          actionLabel: "查看更新",
          onAction: () => useUpdateStore.getState().openModal(info),
        });
      };

      const notifyReady = () => {
        if (!isCurrentVersionActive() || get().modalVisible) return;
        showToast(`新版本 v${info.latestVersion} 已下载就绪`, {
          kind: "info",
          duration: 9000,
          actionLabel: "立即安装",
          onAction: () => useUpdateStore.getState().openModal(info),
        });
      };

      if (!isApkInstallSupported()) {
        notifyAvailable();
        return;
      }

      let asset: ApkAsset | null = null;
      try {
        asset = pickApkAssetForDevice(info.apkAssets, await getSupportedAbis());
      } catch (error) {
        if (isCurrentVersionActive()) {
          logger.warn("[启动更新] 读取设备 ABI 失败", error);
          notifyAvailable();
        }
        return;
      }
      if (!isCurrentVersionActive()) return;

      if (!asset) {
        notifyAvailable();
        return;
      }

      const integrity = { size: asset.size, sha256: asset.sha256 };
      const path = getApkDownloadPath(asset.name);

      // 已经下好并校验通过的包直接提醒安装，不再重复下载。
      try {
        if (await isApkDownloaded(path, integrity, controller.signal)) {
          if (!isCurrentVersionActive()) return;
          set({
            downloadPhase: "ready",
            downloadedBytes: asset.size,
            totalBytes: asset.size,
            downloadError: null,
          });
          notifyReady();
          return;
        }
      } catch (error) {
        if (!isCurrentVersionActive()) return;
        logger.warn("[启动更新] 校验本地更新包失败", error);
      }
      if (!isCurrentVersionActive()) return;

      const mode = get().autoDownloadMode;
      if (mode === "off") {
        notifyAvailable();
        return;
      }
      if (mode === "wifi") {
        let wifi = false;
        try {
          wifi = await isWifiConnected();
        } catch (error) {
          logger.warn("[启动更新] 检测 Wi-Fi 状态失败，跳过自动下载", error);
        }
        if (!isCurrentVersionActive()) return;
        if (!wifi) {
          notifyAvailable("当前非 Wi-Fi");
          return;
        }
      }

      set({
        downloadPhase: "downloading",
        downloadedBytes: 0,
        totalBytes: asset.size,
        downloadError: null,
      });

      const sources = buildSources(asset);
      let lastError: unknown = null;
      for (const url of sources) {
        if (!isCurrentVersionActive()) return;
        try {
          await downloadApk(
            url,
            path,
            integrity,
            ({ bytesWritten, contentLength }) => {
              if (!isCurrentVersionActive()) return;
              set({
                downloadedBytes: bytesWritten,
                totalBytes: contentLength > 0 ? contentLength : asset!.size,
              });
            },
            controller.signal,
          );
          if (!isCurrentVersionActive()) return;
          set({
            downloadPhase: "ready",
            downloadedBytes: asset.size,
            totalBytes: asset.size,
            downloadError: null,
          });
          notifyReady();
          return;
        } catch (error) {
          if (!isCurrentVersionActive()) return;
          lastError = error;
          logger.warn("[启动更新] 后台下载源失败，尝试下一个源", error);
        }
      }

      if (!isCurrentVersionActive()) return;
      const message = lastError instanceof Error ? lastError.message : "后台下载失败";
      set({ downloadPhase: "failed", downloadError: message });
      logger.warn("[启动更新] 后台自动下载失败", lastError);
    } finally {
      if (backgroundController === controller) {
        backgroundController = null;
      }
    }
  },
}));
