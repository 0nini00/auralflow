import React from "react";
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  MoreHorizontal,
  Palette,
  SlidersHorizontal,
  Sparkles,
  Timer,
  Video,
  X,
  type LucideIcon,
} from "lucide-react-native";
import { Touchable } from "@/components/Touchable";
import type { ThemePalette } from "@/stores/themeStore";
import { radius, spacing, typography } from "@/theme/tokens";
import { withAlpha } from "@/services/themePaletteModel";
import { hapticLight } from "@/services/hapticService";
import { sheet } from "@/theme/sheetTokens";
import { afterModalDismiss } from "@/utils/modalSequence";

interface MenuItem {
  icon: LucideIcon;
  label: string;
  onPress?: () => void;
  active?: boolean;
}

export interface ImmersiveMoreMenuProps {
  visible: boolean;
  onClose: () => void;
  palette: ThemePalette;
  sleepLabel: string;
  sleepActive: boolean;
  onOpenSleep: () => void;
  onOpenPlaySetting: () => void;
  onPlayMv?: () => void;
  canShowSimilarSongs?: boolean;
  onOpenSimilarSongs?: () => void;
}

export function ImmersiveMoreMenu({
  visible,
  onClose,
  palette,
  sleepLabel,
  sleepActive,
  onOpenSleep,
  onOpenPlaySetting,
  onPlayMv,
  canShowSimilarSongs,
  onOpenSimilarSongs,
}: ImmersiveMoreMenuProps) {
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const pendingAction = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  React.useEffect(() => () => {
    // 退出播放器后不能再由菜单的延迟回调打开其它页面。
    if (pendingAction.current !== null) clearTimeout(pendingAction.current);
  }, []);

  // 高频动作已移到播放控制区下方的小按钮行，这里只保留低频设置项。
  const menuItems = [
    {
      icon: Timer,
      label: sleepActive ? `睡眠定时：${sleepLabel}` : "睡眠定时",
      onPress: onOpenSleep,
      active: sleepActive,
    },
    {
      icon: SlidersHorizontal,
      label: "播放设置",
      onPress: onOpenPlaySetting,
    },
    onPlayMv
      ? {
          icon: Video,
          label: "播放 MV",
          onPress: onPlayMv,
        }
      : undefined,
    canShowSimilarSongs
      ? {
          icon: Sparkles,
          label: "相似歌曲推荐",
          onPress: onOpenSimilarSongs,
        }
      : undefined,
  ].filter(Boolean) as MenuItem[];

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <View style={styles.overlay}>
        <Pressable
          style={styles.backdrop}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="关闭更多菜单"
        />
        <View
          style={[
            styles.sheet,
            {
              backgroundColor: palette.surface,
              maxHeight: windowHeight * 0.75,
              paddingBottom: Math.max(insets.bottom, spacing.m),
            },
          ]}
        >
          {/* 顶部胶囊拉手 */}
          <View style={styles.handleContainer}>
            <View style={[styles.handle, { backgroundColor: palette.border }]} />
          </View>

          {/* 标题栏 */}
          <View style={[styles.header, { borderBottomColor: palette.border }]}>
            <View style={styles.titleWithIcon}>
              <MoreHorizontal size={18} color={palette.primaryInk} />
              <Text style={[styles.title, { color: palette.text }]}>更多选项</Text>
            </View>
            <Touchable
              style={[styles.closeIconButton, { backgroundColor: palette.surfaceMuted }]}
              onPress={onClose}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="关闭"
            >
              <X size={18} color={palette.textMuted} />
            </Touchable>
          </View>

          {/* 选项列表 */}
          <ScrollView
            style={styles.scrollArea}
            contentContainerStyle={styles.scrollContent}
            showsVerticalScrollIndicator={false}
            bounces={false}
          >
            {menuItems.map((item, index) => (
              <Touchable
                key={index}
                style={[
                  styles.item,
                  item.active && { backgroundColor: withAlpha(palette.primaryInk, 0.08) },
                ]}
                activeScale={0.99}
                activeOpacity={0.65}
                onPress={() => {
                  if (pendingAction.current !== null) return;
                  hapticLight();
                  onClose();
                  // 先收菜单，再执行动作：菜单项大多会唤起另一个 Modal，
                  // Android 上同一帧挂载会让新弹层收不到触摸（点空白关不掉）。
                  const action = item.onPress;
                  if (action) {
                    pendingAction.current = afterModalDismiss(() => {
                      pendingAction.current = null;
                      action();
                    });
                  }
                }}
                accessibilityRole="button"
                accessibilityLabel={item.label}
                accessibilityState={{ selected: item.active === true }}
              >
                <View
                  style={[
                    styles.iconCircle,
                    {
                      backgroundColor: item.active
                        ? withAlpha(palette.primaryInk, 0.14)
                        : palette.surfaceMuted,
                    },
                  ]}
                >
                  <item.icon
                    size={18}
                    color={item.active ? palette.primaryInk : palette.text}
                  />
                </View>
                <Text
                  style={[
                    styles.itemLabel,
                    { color: item.active ? palette.primaryInk : palette.text },
                  ]}
                >
                  {item.label}
                </Text>
              </Touchable>
            ))}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    justifyContent: "flex-end",
    backgroundColor: sheet.scrim,
  },
  backdrop: {
    ...StyleSheet.absoluteFill,
  },
  sheet: {
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    overflow: "hidden",
    shadowColor: "#000",
    shadowOpacity: 0.2,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: -4 },
    elevation: 20,
  },
  handleContainer: {
    alignItems: "center",
    paddingVertical: 10,
  },
  handle: {
    width: 36,
    height: 4,
    borderRadius: 2,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: spacing.l,
    paddingBottom: spacing.s,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  titleWithIcon: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
  },
  title: {
    fontSize: typography.title,
    fontWeight: "700",
  },
  closeIconButton: {
    width: 32,
    height: 32,
    borderRadius: 16,
    justifyContent: "center",
    alignItems: "center",
  },
  scrollArea: {
    flexGrow: 0,
  },
  scrollContent: {
    paddingHorizontal: spacing.m,
    paddingVertical: spacing.s,
  },
  item: {
    minHeight: 50,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.m,
    paddingHorizontal: spacing.m,
    borderRadius: radius.md,
    marginVertical: 1,
  },
  iconCircle: {
    width: 36,
    height: 36,
    borderRadius: 18,
    justifyContent: "center",
    alignItems: "center",
  },
  itemLabel: {
    fontSize: typography.body,
    fontWeight: "500",
    flex: 1,
  },
});
