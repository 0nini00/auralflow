import React from "react";
import { Text, type StyleProp, type TextStyle, type ViewStyle } from "react-native";

import { Button, getButtonColors } from "@/components/ui/Button";
import { getResolvedTheme, getThemePalette, useThemeStore } from "@/stores/themeStore";
import { control } from "@/theme/tokens";

export interface ActionButtonProps {
  label: string;
  count?: string;
  variant?: "brand" | "primary" | "secondary" | "danger";
  disabled?: boolean;
  loading?: boolean;
  onPress?: () => void;
  accessibilityLabel?: string;
  grow?: boolean;
  shrink?: boolean;
  small?: boolean;
  /** 紧凑排布：允许压到 88dp 以下，用于四个动作挤在一行 */
  dense?: boolean;
  style?: StyleProp<ViewStyle>;
}

/** 旧详情页动作按钮的兼容接口，视觉和状态由共享 Button 提供。 */
export function ActionButton({
  label,
  count,
  variant = "secondary",
  disabled = false,
  loading = false,
  onPress,
  accessibilityLabel,
  grow = false,
  shrink = false,
  small = false,
  dense = false,
  style,
}: ActionButtonProps) {
  const mode = useThemeStore((state) => state.mode);
  const systemTheme = useThemeStore((state) => state.systemTheme);
  const accentColor = useThemeStore((state) => state.accentColor);
  const palette = getThemePalette(getResolvedTheme(mode, systemTheme), accentColor);
  const mappedVariant = variant === "danger" ? "danger" : variant;
  const size = small || dense ? "small" : "medium";
  const colors = getButtonColors(mappedVariant, palette);
  const spec = control.button[size];

  return (
    <Button
      label={label}
      variant={mappedVariant}
      size={size}
      disabled={disabled}
      loading={loading}
      onPress={onPress}
      accessibilityLabel={accessibilityLabel}
      style={[grow && styles.grow, shrink && styles.shrink, dense && styles.dense, style]}
      trailing={
        count ? (
          <Text style={[styles.count, { color: colors.textColor, fontSize: spec.labelSize }]}>
            {count}
          </Text>
        ) : undefined
      }
    />
  );
}

const styles = {
  grow: { flexGrow: 1 } satisfies ViewStyle,
  shrink: { flexGrow: 1, flexShrink: 1, flexBasis: 0 } satisfies ViewStyle,
  dense: { minWidth: 0, paddingHorizontal: 10 } satisfies ViewStyle,
  count: { opacity: 0.72 } satisfies TextStyle,
};
