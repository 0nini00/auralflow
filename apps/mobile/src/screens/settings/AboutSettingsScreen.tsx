import React, { useEffect, useState } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";

import { ChoiceChip } from "@/components/ChoiceChip";
import { SettingsCard } from "@/components/settings/SettingsCard";
import { SettingsLinkRow } from "@/components/settings/SettingsLinkRow";
import { SettingsPage } from "@/components/settings/SettingsPage";
import { getUpdateCheckStatus } from "@/services/updateCheckModel";
import { CURRENT_VERSION, checkForUpdates } from "@/services/updateService";
import { getResolvedTheme, getThemePalette, useThemeStore } from "@/stores/themeStore";
import {
  useUpdateStore,
  type AutoDownloadUpdateMode,
} from "@/stores/updateStore";
import { spacing, typography } from "@/theme/tokens";

const AUTO_DOWNLOAD_OPTIONS: Array<{
  value: AutoDownloadUpdateMode;
  label: string;
  hint: string;
}> = [
  { value: "wifi", label: "仅 Wi-Fi", hint: "仅在连接 Wi-Fi 时后台静默下载，下好后轻提示安装" },
  { value: "always", label: "所有网络", hint: "Wi-Fi 与移动网络均在后台静默下载，下好后轻提示安装" },
  { value: "off", label: "关闭", hint: "不自动下载，仅发现新版本时提醒手动下载" },
];

export function AboutSettingsScreen() {
  const mode = useThemeStore((state) => state.mode);
  const systemTheme = useThemeStore((state) => state.systemTheme);
  const accentColor = useThemeStore((state) => state.accentColor);
  const palette = getThemePalette(getResolvedTheme(mode, systemTheme), accentColor);
  const autoDownloadMode = useUpdateStore((state) => state.autoDownloadMode);
  const loadUpdateSettings = useUpdateStore((state) => state.loadSettings);
  const setAutoDownloadMode = useUpdateStore((state) => state.setAutoDownloadMode);
  const updateInfo = useUpdateStore((state) => state.info);
  const downloadPhase = useUpdateStore((state) => state.downloadPhase);
  const downloadedBytes = useUpdateStore((state) => state.downloadedBytes);
  const totalBytes = useUpdateStore((state) => state.totalBytes);
  const downloadError = useUpdateStore((state) => state.downloadError);
  const openUpdateModal = useUpdateStore((state) => state.openModal);

  const [checking, setChecking] = useState(false);
  const [status, setStatus] = useState("");

  useEffect(() => {
    void loadUpdateSettings();
  }, [loadUpdateSettings]);

  const handleCheck = async () => {
    if (updateInfo && (downloadPhase === "ready" || downloadPhase === "downloading")) {
      openUpdateModal();
      return;
    }
    setChecking(true);
    setStatus("检查中…");
    try {
      const info = await checkForUpdates();
      setStatus(getUpdateCheckStatus(info));
      if (info.hasUpdate) openUpdateModal(info);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    } finally {
      setChecking(false);
    }
  };

  const progressPercent =
    downloadPhase === "downloading" && totalBytes > 0
      ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100))
      : null;

  const updateRowSubtitle =
    updateInfo && downloadPhase === "ready"
      ? `新版本 v${updateInfo.latestVersion} 已下载就绪，点击安装`
      : updateInfo && downloadPhase === "downloading"
        ? `正在后台下载 v${updateInfo.latestVersion}${progressPercent != null ? `（${progressPercent}%）` : "…"}`
        : updateInfo && downloadPhase === "failed" && downloadError
          ? `v${updateInfo.latestVersion} 后台下载失败：${downloadError}`
          : status || "检查最新版本";

  const activeModeHint =
    AUTO_DOWNLOAD_OPTIONS.find((item) => item.value === autoDownloadMode)?.hint ??
    AUTO_DOWNLOAD_OPTIONS[0].hint;

  return (
    <SettingsPage title="关于" description="应用版本与软件更新">
      <SettingsCard style={styles.card}>
        <View style={styles.row}>
          <View style={styles.copy}>
            <Text style={[styles.title, { color: palette.text }]}>当前版本</Text>
            <Text style={[styles.subtitle, { color: palette.textMuted }]}>AuralFlow Mobile {CURRENT_VERSION}</Text>
          </View>
        </View>
      </SettingsCard>
      <SettingsCard style={styles.card}>
        <View style={styles.settingBlock}>
          <Text style={[styles.title, { color: palette.text }]}>后台自动下载更新</Text>
          <Text style={[styles.subtitle, { color: palette.textMuted }]}>{activeModeHint}</Text>
          <View style={styles.chipRow}>
            {AUTO_DOWNLOAD_OPTIONS.map((option) => (
              <ChoiceChip
                key={option.value}
                label={option.label}
                selected={autoDownloadMode === option.value}
                accessibilityLabel={`后台自动下载更新：${option.label}`}
                onPress={() => void setAutoDownloadMode(option.value)}
              />
            ))}
          </View>
        </View>
      </SettingsCard>
      <SettingsLinkRow
        title="软件更新"
        subtitle={updateRowSubtitle}
        subtitleAccent={Boolean(status) || (Boolean(updateInfo) && (downloadPhase === "ready" || downloadPhase === "downloading"))}
        onPress={() => void handleCheck()}
        disabled={checking}
        trailing={
          checking ? <ActivityIndicator color={palette.primaryInk} /> : undefined
        }
      />
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  card: {
    paddingVertical: spacing.xs,
    gap: 0,
  },
  row: {
    minHeight: 56,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: spacing.xxs,
    gap: spacing.xs,
  },
  settingBlock: {
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.xxs,
    gap: spacing.xs,
  },
  chipRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.xs,
    marginTop: spacing.xxs,
  },
  copy: { flex: 1, minWidth: 0, gap: spacing.xxs },
  title: { fontSize: typography.body, fontWeight: "700" },
  subtitle: { fontSize: typography.caption },
});
