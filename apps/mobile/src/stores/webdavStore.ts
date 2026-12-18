import { create } from "zustand";
import { CloudSyncRefusalError } from "@lx/core";
import { showToast } from "@/components/ui/Toast";
import { logger } from "@/services/logger";
import {
  loadWebdavConfig,
  saveWebdavConfig,
  testSync as testSyncService,
  uploadPlaylistsSync,
  downloadPlaylistsSync,
  uploadSourcesSync,
  downloadSourcesSync,
  autoSyncPlaylistsOnce as autoSyncPlaylistsService,
  type WebdavConfig,
} from "../services/webdavSyncService";

/** 云端新旧/无法判定的拒绝是同步策略结果，不是网络故障。 */
function formatSyncFailure(error: unknown, action: "上传" | "下载"): string {
  const detail = error instanceof Error ? error.message : String(error);
  return error instanceof CloudSyncRefusalError ? detail : `WebDAV 网络${action}失败：${detail}`;
}

interface WebdavState {
  url: string;
  username: string;
  password: string;
  autoSyncPlaylists: boolean;
  loaded: boolean;
  /** 同步操作进行中 */
  syncing: boolean;
  /** 最近一次操作的消息（成功/失败提示） */
  message: string;
  /** 最近一次操作的消息语义，避免界面靠子串匹配判断成功/失败 */
  messageKind: "success" | "error" | null;
}

interface WebdavActions {
  loadConfig: () => Promise<void>;
  setConfig: (cfg: Partial<Pick<WebdavConfig, "url" | "username" | "password">>) => Promise<void>;
  setAutoSyncPlaylists: (enabled: boolean) => Promise<void>;
  autoSyncPlaylistsOnce: () => Promise<void>;
  clearMessage: () => void;
  testSync: () => Promise<void>;
  /** force=true 时跳过“云端较新”拦截，强制上传（对齐桌面端）。 */
  uploadPlaylists: (force?: boolean) => Promise<void>;
  /** force=true 时跳过“云端较旧”拦截，强制下载（对齐桌面端）。 */
  downloadPlaylists: (force?: boolean) => Promise<void>;
  /** force=true 时跳过“云端较新”拦截，强制上传（对齐桌面端）。 */
  uploadSources: (force?: boolean) => Promise<void>;
  /** force=true 时跳过“云端较旧”拦截，强制下载（对齐桌面端）。 */
  downloadSources: (force?: boolean) => Promise<void>;
}

type WebdavStore = WebdavState & WebdavActions;

let autoSyncPromise: Promise<void> | null = null;
/**
 * 启动自动同步失败只提示一次：离线冷启动每次都弹会变成噪音，
 * 但完全不提示等于「静默不同步」——之前正是这样，界面上没有任何反馈。
 */
let autoSyncFailureNotified = false;
let loadConfigPromise: Promise<void> | null = null;

export const useWebdavStore = create<WebdavStore>((set, get) => ({
  url: "",
  username: "",
  password: "",
  autoSyncPlaylists: false,
  loaded: false,
  syncing: false,
  message: "",
  messageKind: null,

  loadConfig: async () => {
    if (loadConfigPromise) return loadConfigPromise;
    const run = (async () => {
      try {
        const cfg = await loadWebdavConfig();
        const autoSyncPlaylists =
          cfg.autoSyncPlaylists &&
          Boolean(cfg.url.trim()) &&
          Boolean(cfg.username.trim()) &&
          Boolean(cfg.password);
        set({
          url: cfg.url,
          username: cfg.username,
          password: cfg.password,
          autoSyncPlaylists,
          loaded: true,
        });
        if (cfg.autoSyncPlaylists !== autoSyncPlaylists) {
          await saveWebdavConfig({ ...cfg, autoSyncPlaylists });
        }
      } catch (error) {
        // 读配置失败不拦启动（WebDAV 是可选功能），但必须留痕：
        // 以前这里什么都不记，表现只是「配置莫名其妙空了」。
        logger.error("[WebDAV] 读取配置失败，本次按未配置处理", error);
        set({ loaded: true });
      } finally {
        loadConfigPromise = null;
      }
    })();
    loadConfigPromise = run;
    return run;
  },

  setConfig: async (cfg) => {
    if (!get().loaded) {
      await get().loadConfig();
    }
    const state = get();
    const url = cfg.url ?? state.url;
    const username = cfg.username ?? state.username;
    const password = cfg.password ?? state.password;
    const next = {
      url,
      username,
      password,
      autoSyncPlaylists:
        state.autoSyncPlaylists &&
        Boolean(url.trim()) &&
        Boolean(username.trim()) &&
        Boolean(password),
    };
    await saveWebdavConfig(next);
    set(next);
  },

  setAutoSyncPlaylists: async (enabled) => {
    const state = get();
    const hasCompleteConfig =
      Boolean(state.url.trim()) &&
      Boolean(state.username.trim()) &&
      Boolean(state.password);
    if (enabled && !hasCompleteConfig) {
      set({ autoSyncPlaylists: false, message: "请先填写 WebDAV 地址、用户名和密码", messageKind: "error" });
      return;
    }

    const next = {
      url: state.url,
      username: state.username,
      password: state.password,
      autoSyncPlaylists: enabled,
    };
    await saveWebdavConfig(next);
    set({ autoSyncPlaylists: enabled });
  },

  autoSyncPlaylistsOnce: () => {
    if (autoSyncPromise) return autoSyncPromise;
    autoSyncPromise = (async () => {
      set({ syncing: true, message: "", messageKind: null });
      let message = "歌单历史自动同步成功";
      let messageKind: "success" | "error" = "success";
      try {
        await autoSyncPlaylistsService();
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        message = `WebDAV 网络同步失败：${detail}`;
        messageKind = "error";
        if (!autoSyncFailureNotified) {
          autoSyncFailureNotified = true;
          showToast(message, { kind: "error" });
        }
      } finally {
        // 完成后重置单飞缓存：仅防并发重入；首次失败（如启动时离线）后允许下次重试
        autoSyncPromise = null;
        set({ syncing: false, message, messageKind });
      }
    })();
    return autoSyncPromise;
  },

  clearMessage: () => set({ message: "", messageKind: null }),

  testSync: async () => {
    set({ syncing: true, message: "", messageKind: null });
    try {
      const result = await testSyncService();
      const ok = result === "连接正常";
      set({
        syncing: false,
        message: ok ? result : `WebDAV 网络连接测试失败：${result}`,
        messageKind: ok ? "success" : "error",
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      set({
        syncing: false,
        message: `WebDAV 网络连接测试失败：${detail}`,
        messageKind: "error",
      });
    }
  },

  uploadPlaylists: async (force) => {
    set({ syncing: true, message: "", messageKind: null });
    try {
      await uploadPlaylistsSync({ force });
      set({ syncing: false, message: "歌单上传成功", messageKind: "success" });
    } catch (error) {
      set({
        syncing: false,
        message: formatSyncFailure(error, "上传"),
        messageKind: "error",
      });
      // 重新抛出，供 UI 识别“云端较新”并引导强制上传
      throw error;
    }
  },

  downloadPlaylists: async (force) => {
    set({ syncing: true, message: "", messageKind: null });
    try {
      await downloadPlaylistsSync({ force });
      set({ syncing: false, message: "歌单下载成功", messageKind: "success" });
    } catch (error) {
      set({
        syncing: false,
        message: formatSyncFailure(error, "下载"),
        messageKind: "error",
      });
      // 重新抛出，供 UI 识别“云端较旧”并引导强制下载
      throw error;
    }
  },

  uploadSources: async (force) => {
    set({ syncing: true, message: "", messageKind: null });
    try {
      await uploadSourcesSync({ force });
      set({ syncing: false, message: "音源上传成功", messageKind: "success" });
    } catch (error) {
      set({
        syncing: false,
        message: formatSyncFailure(error, "上传"),
        messageKind: "error",
      });
      // 重新抛出，供 UI 识别“云端较新”并引导强制上传
      throw error;
    }
  },

  downloadSources: async (force) => {
    set({ syncing: true, message: "", messageKind: null });
    try {
      await downloadSourcesSync({ force });
      set({ syncing: false, message: "音源下载成功", messageKind: "success" });
    } catch (error) {
      set({
        syncing: false,
        message: formatSyncFailure(error, "下载"),
        messageKind: "error",
      });
      // 重新抛出，供 UI 识别“云端较旧”并引导强制下载
      throw error;
    }
  },
}));
