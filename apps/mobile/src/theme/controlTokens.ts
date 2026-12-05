export const control = {
  // labelSize 落在 TYPE_SCALE.mobile 的 meta(13) / body(15) / title(17) 上：
  // 原先的 13 / 14 / 16 里，medium(14) 与 large(16) 不在阶梯上，而 medium 是默认档
  // （ModalActions 的主次按钮都走它），等于所有弹层按钮文字都在阶梯外。
  button: {
    small: { height: 36, minWidth: 72, horizontalPadding: 12, radius: 999, labelSize: 13 },
    medium: { height: 44, minWidth: 88, horizontalPadding: 16, radius: 999, labelSize: 15 },
    large: { height: 52, minWidth: 112, horizontalPadding: 20, radius: 999, labelSize: 17 },
  },
  iconButton: {
    compact: { size: 36, icon: 18 },
    standard: { size: 44, icon: 20 },
    large: { size: 56, icon: 26 },
  },
  chip: {
    compact: { height: 32, horizontalPadding: 12, labelSize: 13 },
    standard: { height: 36, horizontalPadding: 16, labelSize: 13 },
  },
  listItem: {
    minHeight: 56,
    horizontalPadding: 16,
    verticalPadding: 12,
    titleSize: 15,
    subtitleSize: 13,
  },
  modalActions: {
    gap: 8,
    topPadding: 16,
  },
} as const;

export type ButtonSize = keyof typeof control.button;
export type ButtonVariant = "brand" | "primary" | "secondary" | "outline" | "danger" | "ghost";
export type IconButtonControlSize = keyof typeof control.iconButton;
export type IconButtonTone = "default" | "muted" | "inverse" | "danger" | "translucent" | "accent";
export type ChipSize = keyof typeof control.chip;

export function controlHitSlop(size: IconButtonControlSize, minTarget = 44) {
  const inset = Math.max(0, (minTarget - control.iconButton[size].size) / 2);
  return { top: inset, bottom: inset, left: inset, right: inset };
}
