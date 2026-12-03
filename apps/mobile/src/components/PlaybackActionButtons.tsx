import React from "react";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";

import { ActionButton } from "@/components/ActionButton";
import { spacing } from "@/theme/tokens";

/** 额外行动按钮（如「下载全部」） */
export interface PlaybackExtraAction {
  label: string;
  onPress: () => void;
  variant?: "secondary" | "danger";
  loading?: boolean;
  disabled?: boolean;
}

export interface PlaybackActionButtonsProps {
  /**
   * 播放三键组是否可见；歌单管理等 extraActions 不受歌曲数影响。
   */
  show: boolean;
  playAllLabel: string;
  /** 主按钮行尾计数，如 `(30)`；不传则不显示 */
  playAllCount?: string;
  shuffleLabel: string;
  locateLabel: string;
  /** 定位按钮是否可用（当前歌曲在该列表中） */
  canLocateCurrentSong: boolean;
  /** 播放全部 loading（防重复触发） */
  playAllBusy?: boolean;
  /** 随机播放 loading */
  shuffleBusy?: boolean;
  onPlayAll?: () => void;
  onShuffle?: () => void;
  onLocate?: () => void;
  /** 额外的行动按钮（如「下载全部」），渲染在行尾 */
  extraActions?: PlaybackExtraAction[];
  /** 紧凑模式：四个动作压在一行，不再出现「三个小按钮 + 一个大按钮」 */
  dense?: boolean;
  /** 行级样式（独立渲染时控制外边距等） */
  style?: StyleProp<ViewStyle>;
}

/**
 * 详情页 Hero 的「播放全部 / 随机播放 / 定位当前播放」三键组。
 * 统一 Album / Artist / Playlist / Local / Liked 五处原本各自实现的按钮样式，
 * 消除尺寸与颜色漂移。布局为可换行的 pill 按钮行，主行动撑满剩余空间。
 */
export function PlaybackActionButtons({
  show,
  playAllLabel,
  playAllCount,
  shuffleLabel,
  locateLabel,
  canLocateCurrentSong,
  playAllBusy = false,
  shuffleBusy = false,
  onPlayAll,
  onShuffle,
  onLocate,
  extraActions = [],
  dense = false,
  style,
}: PlaybackActionButtonsProps) {
  if (!show && extraActions.length === 0) return null;

  return (
    <View style={[styles.row, dense && styles.rowDense, style]}>
      {show && (
        <>
          <ActionButton
            label={playAllLabel}
            count={playAllCount}
            variant="brand"
            shrink
            dense={dense}
            loading={playAllBusy}
            onPress={onPlayAll}
            accessibilityLabel={playAllLabel}
          />
          <ActionButton
            label={shuffleLabel}
            variant="secondary"
            shrink
            dense={dense}
            loading={shuffleBusy}
            onPress={onShuffle}
            accessibilityLabel={shuffleLabel}
          />
          <ActionButton
            label={locateLabel}
            variant="secondary"
            shrink
            dense={dense}
            disabled={!canLocateCurrentSong}
            onPress={onLocate}
            accessibilityLabel={locateLabel}
          />
        </>
      )}
      {extraActions.map((action) => (
        <ActionButton
          key={action.label}
          label={action.label}
          shrink
          dense={dense}
          variant={action.variant ?? "secondary"}
          loading={action.loading}
          disabled={action.disabled}
          onPress={action.onPress}
          accessibilityLabel={action.label}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    minWidth: 0,
    flexGrow: 1,
    flexDirection: "row",
    // 窄屏放不下时允许换行，避免把最后一个动作挤出屏幕
    flexWrap: "wrap",
    alignItems: "center",
    gap: spacing.xs,
  },
  rowDense: {
    gap: spacing.xxs,
  },
});
