import AsyncStorage from "@react-native-async-storage/async-storage";
import { create } from "zustand";
import { backupCorruptStorageValue } from "@/services/corruptStorageBackup";
import {
  DEFAULT_PLAYBACK_QUALITY,
  normalizePlaybackQuality,
  type PlaybackQuality,
} from "@/services/playbackQualityModel";
import { normalizePauseOnExternalPlayback } from "@/services/audioInterruptionPolicy";
import { normalizeAutoSkipOnPlaybackError } from "@/services/playbackFailurePolicy";

export const PLAYBACK_SETTINGS_KEY = "auralflow.mobile.playbackSettings";

interface PersistedPlaybackSettings {
  v?: number;
  defaultQuality?: string;
  pauseOnExternalPlayback?: boolean;
  autoSkipOnPlaybackError?: boolean;
  enableScrobble?: boolean;
}

/** 键存在但不是 JSON 对象时按损坏处理：与 themeStore 同一门槛，触发备份 + 默认值路径。 */
function parsePersistedSettings(raw: string): PersistedPlaybackSettings {
  const parsed = JSON.parse(raw) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("播放设置数据格式错误");
  }
  return parsed as PersistedPlaybackSettings;
}

interface PlaybackSettingsState {
  defaultQuality: PlaybackQuality;
  pauseOnExternalPlayback: boolean;
  autoSkipOnPlaybackError: boolean;
  enableScrobble: boolean;
  loaded: boolean;
}

interface PlaybackSettingsActions {
  loadFromStorage: () => Promise<void>;
  setDefaultQuality: (quality: string) => Promise<void>;
  setPauseOnExternalPlayback: (enabled: boolean) => Promise<void>;
  setAutoSkipOnPlaybackError: (enabled: boolean) => Promise<void>;
  setEnableScrobble: (enabled: boolean) => Promise<void>;
}

type PlaybackSettingsStore = PlaybackSettingsState & PlaybackSettingsActions;

/**
 * 按整体状态落盘：字段增多后位置参数容易错位，改为取当前状态的快照序列化。
 * version 固定 1：新增字段用「缺省即安全默认」兼容旧数据，无需版本迁移。
 */
function serialize(state: PlaybackSettingsState): string {
  return JSON.stringify({
    v: 1,
    defaultQuality: state.defaultQuality,
    pauseOnExternalPlayback: state.pauseOnExternalPlayback,
    autoSkipOnPlaybackError: state.autoSkipOnPlaybackError,
    enableScrobble: state.enableScrobble,
  });
}

export const usePlaybackSettingsStore = create<PlaybackSettingsStore>((set, get) => ({
  defaultQuality: DEFAULT_PLAYBACK_QUALITY,
  // 默认「不暂停」：其他应用播放音频时保持播放，而非暂停。
  pauseOnExternalPlayback: false,
  // 默认「暂停」：播放失败重试仍不通时停在错误态，由用户决定重试/切歌，不自动往下翻。
  autoSkipOnPlaybackError: false,
  enableScrobble: true,
  loaded: false,

  loadFromStorage: async () => {
    if (get().loaded) return;
    let raw: string | null = null;
    try {
      raw = await AsyncStorage.getItem(PLAYBACK_SETTINGS_KEY);
      const data = raw ? parsePersistedSettings(raw) : {};
      // pauseOnExternalPlayback：true 为暂停，false 为不暂停。
      // 对从未显式选择过的存量用户（无 v 标记），统一迁移到默认 false（不暂停）；已显式选择过的用户保留其选择。
      let pauseOnExternalPlayback = normalizePauseOnExternalPlayback(data.pauseOnExternalPlayback);
      if (data.pauseOnExternalPlayback == null || data.v !== 1) {
        pauseOnExternalPlayback = false;
      }
      set({
        defaultQuality: normalizePlaybackQuality(data.defaultQuality),
        pauseOnExternalPlayback,
        // 缺省即 false（失败即停）：旧数据没有该字段时落到安全默认，无需版本迁移
        autoSkipOnPlaybackError: normalizeAutoSkipOnPlaybackError(data.autoSkipOnPlaybackError),
        enableScrobble: data.enableScrobble !== false,
        loaded: true,
      });
      await AsyncStorage.setItem(PLAYBACK_SETTINGS_KEY, serialize(get()));
    } catch (error) {
      // 与 themeStore 同一处置：这是启动必经的配置，抛错应用走不下去。
      // 键存在但读不懂时先备份原始值（备份失败则继续抛，不允许无备份覆盖），
      // 再按默认值启动；否则用户随后改任意一项会把损坏原值静默覆盖成默认。
      if (raw !== null) {
        await backupCorruptStorageValue(PLAYBACK_SETTINGS_KEY, raw, error);
      }
      set({
        defaultQuality: DEFAULT_PLAYBACK_QUALITY,
        pauseOnExternalPlayback: false,
        autoSkipOnPlaybackError: false,
        enableScrobble: true,
        loaded: true,
      });
    }
  },

  setDefaultQuality: async (quality: string) => {
    set({ defaultQuality: normalizePlaybackQuality(quality), loaded: true });
    await AsyncStorage.setItem(PLAYBACK_SETTINGS_KEY, serialize(get()));
  },

  setPauseOnExternalPlayback: async (enabled: boolean) => {
    set({ pauseOnExternalPlayback: normalizePauseOnExternalPlayback(enabled), loaded: true });
    await AsyncStorage.setItem(PLAYBACK_SETTINGS_KEY, serialize(get()));
  },

  setAutoSkipOnPlaybackError: async (enabled: boolean) => {
    set({ autoSkipOnPlaybackError: normalizeAutoSkipOnPlaybackError(enabled), loaded: true });
    await AsyncStorage.setItem(PLAYBACK_SETTINGS_KEY, serialize(get()));
  },

  setEnableScrobble: async (enabled: boolean) => {
    set({ enableScrobble: Boolean(enabled), loaded: true });
    await AsyncStorage.setItem(PLAYBACK_SETTINGS_KEY, serialize(get()));
  },
}));
