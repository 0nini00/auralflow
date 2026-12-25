import { create } from "zustand";
import {
  downloadPendingUpdate,
  isPendingUpdateDownloaded,
  type UpdateAvailable,
} from "@/services/updateService";
import { showToast } from "@/components/ui/Toast";

export type UpdateDownloadPhase = "idle" | "downloading" | "ready" | "failed";

/**
 * 桌面端应用更新状态中心。
 *
 * 支持「启动后后台静默下载 + 下载完成轻提示手动安装」与「设置页手动检查」两条路径：
 * - `available`：已检出的可用更新元数据（关闭弹窗后仍保留，便于随时从设置页安装）
 * - `modalOpen`：更新弹窗是否打开（后台自动下载时不打断用户）
 * - `downloadPhase`：全局统一的下载状态（idle / downloading / ready / failed）
 */
interface UpdateStoreState {
  available: UpdateAvailable | null;
  modalOpen: boolean;
  downloadPhase: UpdateDownloadPhase;
  downloaded: number;
  total: number | null;
  downloadError: string | null;
  /** 手动检查到更新或关闭弹窗时使用；传入非空值会立即打开弹窗，传入 null 只收起弹窗。 */
  setAvailable: (info: UpdateAvailable | null) => void;
  openModal: () => void;
  closeModal: () => void;
  /** 将前台弹窗触发的下载/就绪/失败态同步回全局 store，保持单一真相源。 */
  syncDownloadState: (patch: {
    version: string;
    downloadPhase: UpdateDownloadPhase;
    downloaded?: number;
    total?: number | null;
    downloadError?: string | null;
  }) => void;
  /** 启动发现新版本后静默下载，不主动弹窗；下好并验签完成后弹带「立即安装」按钮的轻提示。 */
  startBackgroundUpdate: (info: UpdateAvailable) => Promise<void>;
}

export const useUpdateStore = create<UpdateStoreState>()((set, get) => ({
  available: null,
  modalOpen: false,
  downloadPhase: "idle",
  downloaded: 0,
  total: null,
  downloadError: null,

  setAvailable: (info) => {
    if (!info) {
      set((state) => ({
        modalOpen: false,
        available:
          state.downloadPhase === "downloading" || state.downloadPhase === "ready"
            ? state.available
            : null,
      }));
      return;
    }
    const alreadyReady = isPendingUpdateDownloaded(info.latestVersion);
    set((state) => {
      const sameVersion = state.available?.latestVersion === info.latestVersion;
      // 仅保留进行中的下载态或已就绪态；上次后台下载失败的陈旧错误不应带进手动新开的弹窗。
      const keepActiveState =
        sameVersion && (state.downloadPhase === "downloading" || state.downloadPhase === "ready");
      return {
        available: info,
        modalOpen: true,
        downloadPhase: alreadyReady ? "ready" : keepActiveState ? state.downloadPhase : "idle",
        downloaded: keepActiveState ? state.downloaded : 0,
        total: keepActiveState ? state.total : null,
        downloadError: null,
      };
    });
  },

  openModal: () => {
    if (!get().available) return;
    set({ modalOpen: true });
  },

  closeModal: () => set({ modalOpen: false }),

  syncDownloadState: (patch) => {
    set((state) => {
      if (state.available?.latestVersion !== patch.version) return state;
      return {
        downloadPhase: patch.downloadPhase,
        downloaded: patch.downloaded ?? state.downloaded,
        total: patch.total !== undefined ? patch.total : state.total,
        downloadError: patch.downloadError !== undefined ? patch.downloadError : state.downloadError,
      };
    });
  },

  startBackgroundUpdate: async (info) => {
    const current = get();
    if (
      current.available?.latestVersion === info.latestVersion &&
      (current.downloadPhase === "downloading" || current.downloadPhase === "ready")
    ) {
      return;
    }

    const notifyReady = () => {
      showToast(`新版本 v${info.latestVersion} 已在后台下载就绪`, {
        kind: "info",
        duration: 10000,
        actionLabel: "立即安装",
        onAction: () => {
          useUpdateStore.getState().openModal();
        },
      });
    };

    if (isPendingUpdateDownloaded(info.latestVersion)) {
      set({
        available: info,
        downloadPhase: "ready",
        downloadError: null,
      });
      if (!get().modalOpen) {
        notifyReady();
      }
      return;
    }

    set({
      available: info,
      downloadPhase: "downloading",
      downloaded: 0,
      total: null,
      downloadError: null,
    });

    try {
      await downloadPendingUpdate((progress) => {
        if (get().available?.latestVersion !== info.latestVersion) return;
        // Finished 进度事件仅代表流接收完毕，此时插件尚未完成 minisign 验签，
        // 必须保持 downloading 直到 downloadPendingUpdate() 正常 resolve 后再切 ready。
        set({
          downloadPhase: "downloading",
          downloaded: progress.downloaded,
          total: progress.total,
        });
      });
      if (get().available?.latestVersion !== info.latestVersion) return;
      set({ downloadPhase: "ready", downloadError: null });
      if (!get().modalOpen) {
        notifyReady();
      }
    } catch (error) {
      if (get().available?.latestVersion !== info.latestVersion) return;
      const reason = error instanceof Error ? error.message : String(error);
      set({ downloadPhase: "failed", downloadError: reason });
    }
  },
}));
