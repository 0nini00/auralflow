import { useEffect } from "react";
import { usePlayerStore } from "@/stores/playerStore";
import { useFavoritesStore } from "@/stores/favoritesStore";
import { useUiStore } from "@/stores/uiStore";
import { showToast } from "@/components/ui/Toast";

/** 原生控件和 ARIA 交互组件保留自己的键盘语义，包括内部图标等后代。 */
function isInteractiveKeyboardTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(target.closest([
    'input', 'textarea', 'select', 'button', 'a[href]', 'summary',
    '[contenteditable]:not([contenteditable="false"])', '[tabindex]:not([tabindex="-1"])',
    '[role="button"]', '[role="link"]', '[role="tab"]', '[role="menuitem"]',
    '[role="menuitemcheckbox"]', '[role="menuitemradio"]', '[role="option"]',
    '[role="combobox"]', '[role="textbox"]', '[role="searchbox"]', '[role="listbox"]',
    '[role="slider"]', '[role="spinbutton"]', '[role="checkbox"]', '[role="radio"]',
    '[role="switch"]', '[role="treeitem"]', '[role="gridcell"]',
  ].join(', ')));
}

export function useKeyboardShortcuts() {
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      if (isInteractiveKeyboardTarget(e.target)) return;
      // 任意打开的 dialog（含无 aria-modal 的 HistoryCalendar 浮层）都退避，
      // 否则日历打开时空格/方向键仍会驱动播放器。
      if (document.querySelector('dialog[open], [role="dialog"], [role="alertdialog"]')) return;
      // 沉浸式播放页打开时放弃全局快捷键：空格/方向键在沉浸页内
      // 误触会暂停/拖动进度，导致退出后迷你栏进度看起来“不同步”。
      if (document.querySelector(".af-immersive-lyrics")) return;
      // 带 Ctrl/Meta/Alt 的组合键交给系统或其它绑定
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      // 每次按键都读最新 store，避免闭包里的 progress/volume 过期
      const {
        togglePlay,
        next,
        prev,
        setVolume,
        volume,
        setProgress,
        progress,
        duration,
        toggleMute,
      } = usePlayerStore.getState();

      switch (e.key) {
        case " ":
          e.preventDefault();
          togglePlay();
          break;

        case "ArrowLeft":
          e.preventDefault();
          if (e.shiftKey) {
            void prev();
          } else {
            setProgress(Math.max(0, progress - 5));
          }
          break;

        case "ArrowRight":
          e.preventDefault();
          if (e.shiftKey) {
            void next();
          } else {
            const max = Number.isFinite(duration) && duration > 0 ? duration : progress + 5;
            setProgress(Math.min(max, progress + 5));
          }
          break;

        case "ArrowUp":
          e.preventDefault();
          // store.volume 在静音期间仍是逻辑音量；setVolume 非 0 会自动解除静音
          setVolume(Math.min(1, volume + 0.1));
          break;

        case "ArrowDown":
          e.preventDefault();
          setVolume(Math.max(0, volume - 0.1));
          break;

        case "m":
        case "M":
          e.preventDefault();
          toggleMute();
          break;

        case "l":
        case "L": {
          const current = usePlayerStore.getState().current;
          if (!current) break;
          e.preventDefault();
          const favorites = useFavoritesStore.getState();
          const wasFavorite = favorites.isFavorite(current);
          favorites.toggleFavorite(current);
          showToast(wasFavorite ? "已从我的喜欢移除" : "已加入我的喜欢");
          break;
        }

        case "q":
        case "Q":
          e.preventDefault();
          useUiStore.getState().toggleNowPlaying();
          break;
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);
}
