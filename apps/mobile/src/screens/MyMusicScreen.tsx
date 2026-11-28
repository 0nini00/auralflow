import React, { useCallback, useEffect, useMemo } from "react";
import { Alert, StyleSheet, Text, View } from "react-native";
import { ChevronRight, Cloud, Code2, RefreshCw, Settings } from "lucide-react-native";

import { SettingsRow } from "@/components/settings/SettingsRow";
import { Touchable } from "@/components/Touchable";

import { addDays, aggregateListeningEvents, buildSongKey, dayStartOf, type MusicInfo } from "@lx/core";

import { AccountInfo } from "@/components/AccountInfo";
import { IconButton } from "@/components/IconButton";
import { LargeHeader } from "@/components/LargeHeader";
import { RecentlyPlayedSection } from "@/components/RecentlyPlayedSection";
import { ScreenScaffold, ScreenScrollView } from "@/components/ScreenScaffold";
import { ErrorState, LoadingState } from "@/components/ScreenState";
import { SectionHeader } from "@/components/SectionHeader";
import {
  openCloudDriveScreen,
  openHistoryScreen,
  openListeningStatsScreen,
  openSearchScreen,
  openSettingsScreen,
} from "@/navigation/navigationRef";
import { logger } from "@/services/logger";
import { playQueue } from "@/services/playerService";
import { runPlaybackUiAction } from "@/services/playbackUiAction";
import { useAccountStore } from "@/stores/accountStore";
import { useHistoryStore } from "@/stores/historyStore";
import { reportListeningStatsError, useListeningStatsStore } from "@/stores/listeningStatsStore";
import { getResolvedTheme, getThemePalette, useThemeStore } from "@/stores/themeStore";
import { radius, spacing, typography } from "@/theme/tokens";

/**
 * 我的负责账号、收听记录与服务；喜欢和歌单统一留在音乐库。
 * 统计卡只展示概览，完整趋势和榜单从卡片进入。
 */
export function MyMusicScreen() {
  const mode = useThemeStore((state) => state.mode);
  const systemTheme = useThemeStore((state) => state.systemTheme);
  const accentColor = useThemeStore((state) => state.accentColor);
  const palette = useMemo(
    () => getThemePalette(getResolvedTheme(mode, systemTheme), accentColor),
    [mode, systemTheme, accentColor],
  );

  const checkStatus = useAccountStore((state) => state.checkStatus);
  const statsEntries = useListeningStatsStore((state) => state.events);
  const loadStats = useListeningStatsStore((state) => state.load);
  const statsError = useListeningStatsStore((state) => state.error);
  const statsWarning = useListeningStatsStore((state) => state.warning);
  const history = useHistoryStore((state) => state.history);
  const loadHistory = useHistoryStore((state) => state.loadHistory);
  const historyLoading = useHistoryStore((state) => state.loading);
  const historyError = useHistoryStore((state) => state.error);
  const reloadHistory = useCallback(() => {
    void loadHistory().catch(error => logger.warn("[历史] 读取最近播放失败", error));
  }, [loadHistory]);
  useEffect(() => { void loadStats().catch(reportListeningStatsError); }, [loadStats]);
  useEffect(reloadHistory, [reloadHistory]);

  const weekStats = useMemo(() => {
    // 按自然日对齐：和下面的 7 根柱子用同一个起点，避免「统计 8 天、图只画 7 天」。
    const cutoff = addDays(dayStartOf(Date.now()), -6);
    const recent = statsEntries.filter(
      (entry) => entry.startedAt >= cutoff,
    );
    return aggregateListeningEvents(recent);
  }, [statsEntries]);

  const weekBars = useMemo(() => {
    const byDay = new Map(weekStats.byDay.map((day) => [day.dayStart, day.totalMs]));
    const today = dayStartOf(Date.now());
    return Array.from({ length: 7 }, (_, index) => {
      const dayStart = addDays(today, index - 6);
      const date = new Date(dayStart);
      return {
        dayStart,
        ms: byDay.get(dayStart) ?? 0,
        label: "日一二三四五六"[date.getDay()],
      };
    });
  }, [weekStats.byDay]);

  const weekPeakMs = Math.max(...weekBars.map((bar) => bar.ms));
  const weekMaxMs = Math.max(1, weekPeakMs);

  const recentSongs = useMemo(() => {
    const seen = new Set<string>();
    const list: MusicInfo[] = [];
    for (const song of history) {
      const key = buildSongKey(song);
      if (seen.has(key)) continue;
      seen.add(key);
      list.push(song);
      if (list.length >= 8) break;
    }
    return list;
  }, [history]);

  useEffect(() => {
    void checkStatus();
  }, [checkStatus]);

  const handlePlayRecent = (index: number) => {
    void runPlaybackUiAction(() => playQueue(recentSongs, index)).then((result) => {
      if (!result.ok) Alert.alert("播放失败", result.message);
    });
  };

  return (
    <ScreenScaffold>
      <ScreenScrollView>
        <LargeHeader
          title="我的"
          style={styles.pageHeader}
          right={(
            <IconButton
              size="sm"
              tone="strong"
              accessibilityLabel="设置"
              onPress={() => openSettingsScreen()}
              render={({ size, color }) => <Settings size={size} color={color} />}
            />
          )}
        />

        <View style={[styles.account, { backgroundColor: palette.surface, borderColor: palette.border }]}>
          <AccountInfo onAccountPress={() => openSettingsScreen("Account")} />
          <View style={[styles.accountDivider, { backgroundColor: palette.border }]} />
          <SettingsRow
            icon={Cloud}
            title="音乐云盘"
            description="网易云账号中的音乐"
            onPress={openCloudDriveScreen}
            divider={false}
          />
        </View>

        {historyError ? <View style={styles.section}><SectionHeader title="最近播放" />
          <ErrorState message={historyError} onRetry={reloadHistory} /></View>
          : historyLoading && recentSongs.length === 0 ? <LoadingState label="正在读取最近播放" />
          : <RecentlyPlayedSection
            songs={recentSongs}
            onPlay={handlePlayRecent}
            onOpenAll={openHistoryScreen}
            onEmptyAction={openSearchScreen}
            style={styles.section}
          />}

        <View style={styles.section}>
          <Touchable
            onPress={openListeningStatsScreen}
            activeScale={0.99}
            accessibilityRole="button"
            accessibilityLabel={`查看听歌统计，近 7 天收听 ${formatWeekDuration(weekStats.totalMs)}，播放 ${weekStats.totalPlays} 次`}
            style={[styles.statsCard, { backgroundColor: palette.surface, borderColor: palette.border }]}
          >
            <View style={styles.statsHeader}>
              <Text style={[styles.statsTitle, { color: palette.text }]}>近 7 天听歌</Text>
              <ChevronRight size={18} color={palette.textMuted} />
            </View>
            <View style={styles.statsRow}>
              <View style={styles.statsCol}>
                <Text style={[styles.statsValue, { color: palette.text }]}>
                  {formatWeekDuration(weekStats.totalMs)}
                </Text>
                <Text style={[styles.statsLabel, { color: palette.textMuted }]}>收听时长</Text>
              </View>
              <View style={[styles.statsDivider, { backgroundColor: palette.border }]} />
              <View style={styles.statsCol}>
                <Text style={[styles.statsValue, { color: palette.text }]}>{weekStats.totalPlays}</Text>
                <Text style={[styles.statsLabel, { color: palette.textMuted }]}>播放次数</Text>
              </View>
            </View>
            <View
              style={styles.weekChart}
              accessible={false}
            >
              {weekBars.map((bar) => {
                const height = bar.ms > 0 ? Math.max(4, Math.round((bar.ms / weekMaxMs) * 24)) : 2;
                return (
                  <View key={bar.dayStart} style={styles.weekBarCol}>
                    <View style={[styles.weekBarTrack, { backgroundColor: palette.surfaceMuted }]}>
                      <View
                        style={[
                          styles.weekBarFill,
                          { height, backgroundColor: bar.ms > 0 ? palette.primaryInk : palette.border },
                        ]}
                      />
                    </View>
                    <Text style={[styles.weekBarLabel, { color: palette.textMuted }]}>{bar.label}</Text>
                  </View>
                );
              })}
            </View>
          </Touchable>
          {statsError && <Text accessibilityRole="alert" style={{ color: palette.dangerInk }}>统计保存或读取失败：{statsError}</Text>}
          {statsWarning && <Text accessibilityRole="alert" style={{ color: palette.textMuted }}>{statsWarning}</Text>}
        </View>

        <SectionHeader title="服务与同步" style={styles.section} />
        <View style={[styles.settingsCard, { backgroundColor: palette.surface, borderColor: palette.border }]}>
          <SettingsRow
            icon={Code2}
            title="自定义音源"
            description="导入 LX 脚本，扩展歌曲解析"
            onPress={() => openSettingsScreen("Sources")}
          />
          <SettingsRow
            icon={RefreshCw}
            title="WebDAV 同步"
            description="把歌单与设置备份到 WebDAV"
            onPress={() => openSettingsScreen("Sync")}
            divider={false}
          />
        </View>

      </ScreenScrollView>
    </ScreenScaffold>
  );
}

function formatWeekDuration(totalMs: number): string {
  if (!Number.isFinite(totalMs) || totalMs <= 0) return "0m";
  const hours = totalMs / 3_600_000;
  if (hours >= 1) return `${hours.toFixed(1)}h`;
  return `${Math.max(1, Math.round(totalMs / 60_000))}m`;
}

const styles = StyleSheet.create({
  pageHeader: {
    paddingHorizontal: 0,
    paddingBottom: spacing.s,
  },
  section: {
    marginBottom: spacing.m,
  },
  account: {
    marginBottom: spacing.l,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  accountDivider: {
    height: StyleSheet.hairlineWidth,
    marginHorizontal: spacing.m,
  },
  statsCard: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.xl,
    padding: spacing.m,
    gap: spacing.s,
  },
  statsHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  statsTitle: {
    fontSize: typography.body,
    fontWeight: "700",
    letterSpacing: -0.2,
  },
  weekChart: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: spacing.xs,
  },
  weekBarCol: {
    flex: 1,
    alignItems: "center",
    gap: 4,
  },
  weekBarTrack: {
    width: "100%",
    height: 24,
    justifyContent: "flex-end",
    borderRadius: 4,
    overflow: "hidden",
  },
  weekBarFill: {
    width: "100%",
    borderRadius: 4,
  },
  weekBarLabel: {
    fontSize: typography.micro,
  },
  statsRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  statsCol: {
    flex: 1,
    minWidth: 0,
    alignItems: "center",
  },
  statsDivider: {
    width: StyleSheet.hairlineWidth,
    height: 28,
  },
  statsValue: {
    fontSize: 20,
    lineHeight: 26,
    fontWeight: "700",
    letterSpacing: -0.3,
    fontVariant: ["tabular-nums"],
  },
  statsLabel: {
    marginTop: 2,
    fontSize: typography.micro,
  },
  settingsCard: {
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
    marginBottom: spacing.l,
  },
});
