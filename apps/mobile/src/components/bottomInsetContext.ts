import { createContext } from "react";

export interface BottomInsetOwnership {
  /** AppShell 当前是否由内容区承担底部安全区（push 页无 playerDock 且软键盘未弹出） */
  canClaimBottomInset: boolean;
  /** 底部贴边工具栏认领安全区：AppShell 释放内容区 paddingBottom，避免双重留白与底边悬空 */
  claimBottomInset: () => () => void;
}

export const BottomInsetOwnershipContext = createContext<BottomInsetOwnership | null>(null);
