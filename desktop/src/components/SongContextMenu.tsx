import { lazy, Suspense, useCallback, useEffect, useId, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ChevronRight, CornerDownRight, Download, Film, Layers, ListPlus, Plus } from "lucide-react";
import { cloudQualityLabel, getSongVariants, type MusicInfo } from "@lx/core";
import { getContextMenuPosition } from "@/utils/menuPosition";
import { SongAddMenu } from "@/components/SongAddMenuButton";
import { DownloadQualityMenu } from "@/components/DownloadQualityButton";
import { showToast } from "@/components/ui/Toast";
import { useSongMvId } from "@/hooks/useSongMvId";
import { useDownloadStore } from "@/stores/downloadStore";

const LazyVariantPickerMenu = lazy(() =>
  import("@/components/VariantPickerButton").then((mod) => ({ default: mod.VariantPickerMenu })),
);
const LazyMvPlayerModal = lazy(() =>
  import("@/components/MvPlayerModal").then((mod) => ({ default: mod.MvPlayerModal })),
);

export interface SongContextExtraAction {
  key: string;
  label: string;
  icon: ReactNode;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
}

export interface SongContextMenuOptions {
  song: MusicInfo;
  onPlayNext?: () => void;
  onAddToQueue?: () => void;
  showAdd?: boolean;
  showDownload?: boolean;
  showVariants?: boolean;
  showMv?: boolean;
  extraActions?: SongContextExtraAction[];
}

export interface SongContextMenuState extends SongContextMenuOptions {
  x: number;
  y: number;
  anchor: HTMLElement;
}

interface SubMenuTarget {
  kind: "add" | "download" | "variants";
  song: MusicInfo;
  anchor: HTMLElement;
  anchorRect: { right: number; top: number; bottom: number };
}

const MENU_WIDTH = 216;
const ITEM_HEIGHT_ESTIMATE = 40;
const MENU_PADDING_ESTIMATE = 20;

export function useSongContextMenu() {
  const [menuState, setMenuState] = useState<SongContextMenuState | null>(null);

  const openContextMenu = useCallback(
    (event: ReactMouseEvent<HTMLElement>, options: SongContextMenuOptions) => {
      event.preventDefault();
      event.stopPropagation();
      setMenuState({
        ...options,
        x: event.clientX,
        y: event.clientY,
        anchor: event.currentTarget,
      });
    },
    [],
  );

  const closeContextMenu = useCallback(() => {
    setMenuState(null);
  }, []);

  return { menuState, openContextMenu, closeContextMenu };
}

/**
 * 桌面端歌曲列表统一的右键上下文菜单。
 *
 * 收口所有歌曲行操作（下一首播放、加入队列、添加到喜欢/歌单、下载选音质、
 * 其他版本、播放 MV 以及各列表特有操作如移除/编辑），使歌曲行保持
 * 「左键单击即播放，右键弹出全部操作」的干净交互。
 */
export function SongContextMenu({
  state,
  onClose,
}: {
  state: SongContextMenuState | null;
  onClose: () => void;
}) {
  const menuId = useId();
  const menuRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  const [subMenu, setSubMenu] = useState<SubMenuTarget | null>(null);
  const [mvSong, setMvSong] = useState<MusicInfo | null>(null);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  const mvId = useSongMvId(state?.song ?? null, Boolean(state) && state?.showMv !== false);

  // 打开新的主右键菜单时清理遗留子菜单
  useEffect(() => {
    if (state) setSubMenu(null);
  }, [state]);

  useEffect(() => {
    if (!state || typeof window === "undefined") return;
    const anchor = state.anchor;
    const hasAriaAttrs =
      typeof anchor?.getAttribute === "function" &&
      typeof anchor?.setAttribute === "function" &&
      typeof anchor?.removeAttribute === "function";
    const previousControls = hasAriaAttrs ? anchor.getAttribute("aria-controls") : null;
    if (hasAriaAttrs) {
      anchor.setAttribute("aria-controls", previousControls ? `${previousControls} ${menuId}` : menuId);
    }
    // 先向触发元素声明 aria-controls 归属，再聚焦 portal 菜单，避免弹窗焦点陷阱把焦点拉回。
    menuRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onCloseRef.current();
      anchor?.focus?.();
    };
    const onResize = () => onCloseRef.current();
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", onResize);
      if (hasAriaAttrs) {
        if (previousControls === null) anchor.removeAttribute("aria-controls");
        else anchor.setAttribute("aria-controls", previousControls);
      }
    };
  }, [state, menuId]);

  const showAdd = state?.showAdd !== false;
  const showDownload = Boolean(state && state.showDownload !== false && state.song.source !== "local");
  const isCloudDownload = Boolean(state?.song.wyCloud === true);
  const cloudDownloadQuality = isCloudDownload ? cloudQualityLabel(state?.song.cloudMeta?.bitrate) : "";
  const cloudDownloadLabel = cloudDownloadQuality ? `下载云盘原文件（${cloudDownloadQuality}）` : "下载云盘原文件";
  const showVariants = Boolean(state?.showVariants && getSongVariants(state.song).length > 1);
  const showMv = Boolean(state && state.showMv !== false && mvId);
  const extraActions = state?.extraActions ?? [];

  const itemCount =
    (state?.onPlayNext ? 1 : 0) +
    (state?.onAddToQueue ? 1 : 0) +
    (showAdd ? 1 : 0) +
    (showDownload ? 1 : 0) +
    (showVariants ? 1 : 0) +
    (showMv ? 1 : 0) +
    extraActions.length;

  const viewportWidth = typeof window !== "undefined" ? window.innerWidth : 1280;
  const viewportHeight = typeof window !== "undefined" ? window.innerHeight : 800;

  const position = state
    ? getContextMenuPosition(
        { x: state.x, y: state.y },
        { width: MENU_WIDTH, height: Math.max(1, itemCount) * ITEM_HEIGHT_ESTIMATE + MENU_PADDING_ESTIMATE },
        { width: viewportWidth, height: viewportHeight },
      )
    : null;

  const openSubMenu = (kind: SubMenuTarget["kind"]) => {
    if (!state) return;
    const anchorRect = {
      right: Math.min(viewportWidth - 8, state.x + MENU_WIDTH),
      top: state.y,
      bottom: state.y,
    };
    const target: SubMenuTarget = {
      kind,
      song: state.song,
      anchor: state.anchor,
      anchorRect,
    };
    onClose();
    setSubMenu(target);
  };

  const handleCloudDownload = () => {
    if (!state) return;
    const targetSong = state.song;
    onClose();
    void (async () => {
      try {
        await useDownloadStore.getState().addDownload(targetSong);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        showToast(message ? `下载失败：${message}` : "下载失败");
      }
    })();
  };

  const handleOpenMv = () => {
    if (!state || !mvId) return;
    const songWithMv: MusicInfo = { ...state.song, mvId };
    onClose();
    setMvSong(songWithMv);
  };

  const mainMenu = state && position ? (
    <>
      <div
        className="af-add-menu-backdrop"
        onClick={onClose}
        onContextMenu={(event) => {
          event.preventDefault();
          onClose();
        }}
        aria-hidden="true"
      />
      <div
        ref={menuRef}
        id={menuId}
        className="af-dropdown-menu af-song-context-menu"
        role="menu"
        aria-label={`${state.song.name} 的操作菜单`}
        style={{ position: "fixed", top: position.top, left: position.left, width: MENU_WIDTH, zIndex: 9999 }}
        onClick={(event) => event.stopPropagation()}
        onContextMenu={(event) => event.preventDefault()}
      >
        {state.onPlayNext && (
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              state.onPlayNext?.();
              onClose();
            }}
          >
            <CornerDownRight size={15} aria-hidden="true" />
            <span>下一首播放</span>
          </button>
        )}
        {state.onAddToQueue && (
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              state.onAddToQueue?.();
              onClose();
            }}
          >
            <Plus size={15} aria-hidden="true" />
            <span>加入播放队列</span>
          </button>
        )}
        {showAdd && (
          <button
            type="button"
            role="menuitem"
            aria-haspopup="menu"
            onClick={() => openSubMenu("add")}
          >
            <ListPlus size={15} aria-hidden="true" />
            <span className="af-context-menu-label">添加到我的喜欢或歌单</span>
            <ChevronRight size={14} className="af-context-menu-chevron" aria-hidden="true" />
          </button>
        )}
        {showDownload && (
          isCloudDownload ? (
            <button
              type="button"
              role="menuitem"
              onClick={handleCloudDownload}
            >
              <Download size={15} aria-hidden="true" />
              <span className="af-context-menu-label">{cloudDownloadLabel}</span>
            </button>
          ) : (
            <button
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              onClick={() => openSubMenu("download")}
            >
              <Download size={15} aria-hidden="true" />
              <span className="af-context-menu-label">下载</span>
              <ChevronRight size={14} className="af-context-menu-chevron" aria-hidden="true" />
            </button>
          )
        )}
        {showVariants && (
          <button
            type="button"
            role="menuitem"
            aria-haspopup="menu"
            onClick={() => openSubMenu("variants")}
          >
            <Layers size={15} aria-hidden="true" />
            <span className="af-context-menu-label">其他版本</span>
            <ChevronRight size={14} className="af-context-menu-chevron" aria-hidden="true" />
          </button>
        )}
        {showMv && (
          <button
            type="button"
            role="menuitem"
            onClick={handleOpenMv}
          >
            <Film size={15} aria-hidden="true" />
            <span>播放 MV</span>
          </button>
        )}
        {extraActions.length > 0 && <div className="af-context-menu-divider" role="separator" />}
        {extraActions.map((action) => (
          <button
            key={action.key}
            type="button"
            role="menuitem"
            className={action.danger ? "af-menu-danger" : undefined}
            disabled={action.disabled}
            onClick={() => {
              action.onSelect();
              onClose();
            }}
          >
            {action.icon}
            <span>{action.label}</span>
          </button>
        ))}
      </div>
    </>
  ) : null;

  return (
    <>
      {mainMenu && typeof HTMLElement !== "undefined" && document.body instanceof HTMLElement
        ? createPortal(mainMenu, document.body)
        : mainMenu}
      {subMenu?.kind === "add" && (
        <SongAddMenu
          key={`add:${subMenu.song.source}:${subMenu.song.id}`}
          song={subMenu.song}
          anchor={subMenu.anchor}
          anchorRect={subMenu.anchorRect}
          onClose={() => setSubMenu(null)}
        />
      )}
      {subMenu?.kind === "download" && (
        <DownloadQualityMenu
          key={`dl:${subMenu.song.source}:${subMenu.song.id}`}
          song={subMenu.song}
          anchor={subMenu.anchor}
          anchorRect={subMenu.anchorRect}
          onClose={() => setSubMenu(null)}
        />
      )}
      {subMenu?.kind === "variants" && (
        <Suspense fallback={null}>
          <LazyVariantPickerMenu
            key={`var:${subMenu.song.source}:${subMenu.song.id}`}
            song={subMenu.song}
            anchor={subMenu.anchor}
            anchorRect={subMenu.anchorRect}
            onClose={() => setSubMenu(null)}
          />
        </Suspense>
      )}
      {mvSong !== null && (
        <Suspense fallback={null}>
          <LazyMvPlayerModal
            open
            song={mvSong}
            onClose={() => setMvSong(null)}
          />
        </Suspense>
      )}
    </>
  );
}
