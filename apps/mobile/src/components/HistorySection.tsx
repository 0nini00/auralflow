import React, { useCallback, useMemo, useState } from "react";
import { StyleSheet, Text, View, Pressable } from "react-native";
import type { MusicInfo } from "@lx/core";
import { ChevronDown, ChevronLeft, ChevronRight } from "lucide-react-native";

import { HistoryCalendar } from "@/components/HistoryCalendar";
import { SongList } from "@/components/SongList";
import {
  addDays,
  dayStartOf,
  filterEntriesByDay,
  formatHistoryDayTitle,
  type HistoryEntry,
} from "@/services/historyGroupModel";
import { getResolvedTheme, getThemePalette, useThemeStore } from "@/stores/themeStore";
import { spacing, touch, typography } from "@/theme/tokens";

const noopPlay = () => undefined;

interface HistorySectionProps {
  /** 分时间记录的条目（按播放时间倒序）。 */
  entries: HistoryEntry[];
  /** 播放一组歌曲：songs 为组内列表，index 为组内序号。 */
  onPlay: (songs: MusicInfo[], index: number) => void;
  onDelete?: (song: MusicInfo, dayStart: number) => void;
  emptyText?: string;
  hideSourceTag?: boolean;
}

/**
 * 播放历史（单日视图）：
 * 一次只展示某一天的历史，顶部 ‹ 日期 › 前后调节；
 * 空日期保留导航，可继续翻到有记录的日子。
 */
export function HistorySection({
  entries,
  onPlay,
  onDelete,
  emptyText = "当天没有播放记录",
  hideSourceTag,
}: HistorySectionProps) {
  const mode = useThemeStore((state) => state.mode);
  const systemTheme = useThemeStore((state) => state.systemTheme);
  const accentColor = useThemeStore((state) => state.accentColor);
  const palette = getThemePalette(getResolvedTheme(mode, systemTheme), accentColor);

  const [selectedDay, setSelectedDay] = useState(() => dayStartOf(Date.now()));
  const [calendarOpen, setCalendarOpen] = useState(false);

  // SongList 依赖 songs 与回调的引用稳定性做行级 memo；
  // 每次渲染重建数组/回调会击穿 SongItem 的 memo，必须缓存。
  const songs = useMemo(
    () => filterEntriesByDay(entries, selectedDay).map((entry) => entry.song),
    [entries, selectedDay],
  );
  const handlePlay = useCallback(
    (_song: MusicInfo, index: number) => {
      onPlay(songs, index);
    },
    [onPlay, songs],
  );
  const handleRowDelete = useCallback(
    (song: MusicInfo) => onDelete?.(song, selectedDay),
    [onDelete, selectedDay],
  );

  const canGoNext = selectedDay < dayStartOf(Date.now());
  const goPrev = () => setSelectedDay((day) => addDays(day, -1));
  const goNext = () => {
    if (canGoNext) setSelectedDay((day) => addDays(day, 1));
  };

  return (
    <View style={styles.root}>
      <View style={styles.navigationRow}>
        <Pressable
          onPress={goPrev}
          accessibilityRole="button"
          accessibilityLabel="前一天"
          style={({ pressed }) => [
            styles.navButton,
            { borderColor: palette.border },
            pressed && styles.navButtonPressed,
          ]}
        >
          <ChevronLeft size={22} color={palette.text} />
        </Pressable>

        <Pressable
          onPress={() => setCalendarOpen(true)}
          accessibilityRole="button"
          accessibilityLabel="打开历史日历"
          accessibilityValue={{ text: formatHistoryDayTitle(selectedDay) }}
          accessibilityState={{ expanded: calendarOpen }}
          style={({ pressed }) => [styles.dayButton, pressed && styles.navButtonPressed]}
        >
          <Text style={[styles.dayTitle, { color: palette.text }]} numberOfLines={1}>
            {formatHistoryDayTitle(selectedDay)}
          </Text>
          <ChevronDown size={16} color={palette.textMuted} />
        </Pressable>

        <Pressable
          onPress={goNext}
          accessibilityRole="button"
          accessibilityLabel="后一天"
          accessibilityState={{ disabled: !canGoNext }}
          disabled={!canGoNext}
          style={({ pressed }) => [
            styles.navButton,
            { borderColor: palette.border },
            !canGoNext && styles.navButtonDisabled,
            pressed && canGoNext && styles.navButtonPressed,
          ]}
        >
          <ChevronRight size={22} color={palette.text} />
        </Pressable>
      </View>

      {calendarOpen && (
        <HistoryCalendar
          entries={entries}
          selectedDay={selectedDay}
          palette={palette}
          onSelect={setSelectedDay}
          onClose={() => setCalendarOpen(false)}
        />
      )}

      <SongList
        songs={songs}
        onPlay={songs.length > 0 ? handlePlay : noopPlay}
        onDelete={onDelete ? handleRowDelete : undefined}
        emptyText={emptyText}
        hideSourceTag={hideSourceTag}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    gap: spacing.s,
  },
  navigationRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.s,
  },
  navButton: {
    width: touch.minTarget,
    height: touch.minTarget,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: touch.minTarget / 2,
  },
  navButtonPressed: {
    opacity: 0.7,
  },
  navButtonDisabled: {
    opacity: 0.35,
  },
  dayButton: {
    flex: 1,
    minHeight: touch.minTarget,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.xxs,
  },
  dayTitle: {
    flexShrink: 1,
    textAlign: "center",
    fontSize: typography.body,
    fontWeight: "700",
  },
});
