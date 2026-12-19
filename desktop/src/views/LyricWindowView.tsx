import { LyricText, LyricRomanization } from '@/components/playerVisualizers/LyricAnnotations';
import type { LyricLine } from '@lx/core';
/**
 * 桌面歌词独立窗口的视图。
 * 透明背景 + 居中两行歌词 + 简易 mini 控件。
 * 状态来自 playerSync 接收主窗口广播；按钮通过 dispatchLyricAction 反向。
 */

import { memo, useEffect, useMemo, useRef, useState } from "react";
import { calculateLyricLineProgress } from "@lx/core";
import { usePlaybackMirrorStore } from "@/stores/playbackMirrorStore";
import { useLyrics } from "@/hooks/useLyrics";
import { useInterpolatedPlaybackProgress } from "@/hooks/useInterpolatedPlaybackProgress";
import {
  getLyricAnimationIntensityScale,
  normalizeLyricAnimationIntensity,
} from "@/services/lyrics/animationIntensity";
import { dispatchLyricAction, setupSecondaryPlayerSync } from "@/stores/playerSync";
import { subscribeAppearance } from "@/stores/appearanceSync";
import { applyAccentColor } from "@/stores/themeStore";
import { updateSettings, useLoadedSettings, useSettingsStore } from "@/stores/settingsStore";
import { logger } from "@/services/logger";
import {
  buildDesktopLyricLines,
  getDesktopLyricScrollDuration,
  getDesktopLyricScrollLayout,
  getDesktopLyricScrollTop,
  type DesktopLyricDisplayLine,
} from "@/utils/desktopLyric";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { TAURI_EVENTS, getLyricWindowState, listenTauriEvent, prepareLyricWindowLock, raiseLyricWindowIfPinned, setLyricWindowHeight, setLyricWindowPinned, setLyricWindowLocked, toggleLyricWindow } from "@lx/tauri-bridge";
import { Play, Pause, SkipBack, SkipForward, X, Pin, PinOff, Plus, Minus, Lock, Unlock } from "lucide-react";
import type { CSSProperties, MouseEvent } from "react";

/** 歌词区上下各 2px 内边距（见 .af-lyric-stage），算窗口高度时要算进去 */
const STAGE_VERTICAL_PADDING = 4;
/**
 * 歌词窗只在设置读到之后渲染歌词：字号、颜色、行数全部来自设置，没有可用的占位值。
 * 读取失败时把原因显示在窗口里，而不是用一套默认样式假装正常。
 */
export function LyricWindowView() {
  useEffect(() => setupSecondaryPlayerSync(), []);

  /**
   * 订阅主窗口的外观变更，把强调色重写进本窗口的 CSS 变量。
   *
   * 强调色存在 themeStore 的 persist（localStorage）里，而每个 WebView 的 localStorage
   * 独立——主窗口改强调色时本窗口的 --af-accent-primary 不会跟着变，表现为
   * 「跟随强调色」的歌词颜色必须关闭再打开才更新（重开时 applyInitialAppearance
   * 才重新读盘）。这里只改 CSS 变量，不改 React 状态：颜色由 CSS 消费，无需重渲染。
   */
  useEffect(() => subscribeAppearance(({ accentColor, effectiveTheme }) => {
    applyAccentColor(accentColor, effectiveTheme);
  }), []);

  const loaded = useSettingsStore((s) => s.settings !== null);
  const loadError = useSettingsStore((s) => s.loadError);
  if (loaded) return <LoadedLyricWindowView />;
  return loadError ? <div className="af-lyric-shell" role="alert">读取设置失败：{loadError}</div> : null;
}

function LoadedLyricWindowView() {
  const current = usePlaybackMirrorStore((s) => s.current);
  const status = usePlaybackMirrorStore((s) => s.status);
  const progress = usePlaybackMirrorStore((s) => s.progress);
  const progressSampledAt = usePlaybackMirrorStore((s) => s.progressSampledAt);
  const duration = usePlaybackMirrorStore((s) => s.duration);
  const playbackRate = usePlaybackMirrorStore((s) => s.playbackRate);

  const lyricProgress = useInterpolatedPlaybackProgress({ status, progress, progressSampledAt, duration, playbackRate });
  const manualOffsetMs = useLoadedSettings((s) => s.lyricManualOffsetMs);
  const lyricTime = lyricProgress + manualOffsetMs / 1000;
  const { lyrics, currentLine } = useLyrics(current, lyricTime);
  const isPlaying = status === "playing";

  const pinned = useLoadedSettings((s) => s.lyricPinned);
  const pauseHide = useLoadedSettings((s) => s.lyricPauseHide);
  const fontSize = useLoadedSettings((s) => s.lyricFontSize);
  const showNextLine = useLoadedSettings((s) => s.lyricShowNextLine);
  const singleLine = useLoadedSettings((s) => s.lyricSingleLine);
  const maxLineNum = useLoadedSettings((s) => s.lyricMaxLineNum);
  const showTranslation = useLoadedSettings((s) => s.lyricShowTranslation);
  const showRomanization = useLoadedSettings((s) => s.lyricShowRomanization);
  const showRuby = useLoadedSettings((s) => s.lyricShowRuby);
  const align = useLoadedSettings((s) => s.lyricAlign);
  const lineGap = useLoadedSettings((s) => s.lyricLineGap);
  const fontWeight = useLoadedSettings((s) => s.lyricFontWeight);
  const activeColorSetting = useLoadedSettings((s) => s.lyricActiveColor);
  const followsAccentSetting = useLoadedSettings((s) => s.lyricActiveColorFollowsAccent);
  /**
   * 当前行（已唱部分）颜色：要么跟随软件强调色，要么用自定义色。
   *
   * 强调色由 themeStore 写在 documentElement 的 --af-accent-primary 上，歌词窗也走
   * main.tsx 的 applyInitialAppearance()，所以这个变量在本窗口可用。
   *
   * `followsAccentSetting === null` 是存量用户的迁移路径（设置文件里还没有这个字段）：
   * 颜色仍是旧默认值 `#ffffff` ⇒ 视为「跟随」；已被改成别的值 ⇒ 尊重用户的选择。
   * 不能直接当 true——否则把颜色改成非默认值的用户会被静默改回强调色。
   *
   * 只影响当前行：下一行与未唱部分保持各自的设置值，不跟强调色。
   */
  const customColor = typeof activeColorSetting === "string" ? activeColorSetting.trim() : "";
  const followsAccent = followsAccentSetting ?? (customColor === "" || customColor.toLowerCase() === "#ffffff");
  const activeColor = followsAccent ? "var(--af-accent-primary, #ffffff)" : (customColor || "#ffffff");
  const nextColor = useLoadedSettings((s) => s.lyricNextColor);
  const shadowColor = useLoadedSettings((s) => s.lyricShadowColor);
  const strokeEnabled = useLoadedSettings((s) => s.lyricStrokeEnabled);
  const nextLineScale = useLoadedSettings((s) => s.lyricNextLineScale);
  const unplayedColor = useLoadedSettings((s) => s.lyricUnplayedColor);
  const translationFontWeight = useLoadedSettings((s) => s.lyricTranslationFontWeight);
  const textOpacity = useLoadedSettings((s) => s.lyricTextOpacity);
  const backgroundOpacity = useLoadedSettings((s) => s.lyricBackgroundOpacity);
  const textPositionX = useLoadedSettings((s) => s.lyricTextPositionX);
  const textPositionY = useLoadedSettings((s) => s.lyricTextPositionY);
  const hoverHide = useLoadedSettings((s) => s.lyricHoverHide);
  const enableAnimation = useLoadedSettings((s) => s.lyricEnableAnimation);
  const animationIntensity = useLoadedSettings((s) => normalizeLyricAnimationIntensity(s.lyricAnimationIntensity));
  // 锁定是窗口的运行时状态，不是设置：以 Rust 为准（查询一次 + lyric-settings-changed 事件）。
  const [locked, setLocked] = useState(false);
  const [cursorHover, setCursorHover] = useState(false);

  useEffect(() => {
    let disposed = false;
    void getLyricWindowState()
      .then((runtimeState) => {
        if (!disposed) setLocked(runtimeState.locked);
      })
      .catch((error) => logger.warn("[桌面歌词] 读取窗口锁定状态失败，按未锁定显示", error));
    const unlistenPromise = listenTauriEvent(TAURI_EVENTS.lyricSettingsChanged, ({ lyricLocked }) => {
      if (!disposed) setLocked(lyricLocked);
    });
    unlistenPromise.catch((error) => logger.warn("[桌面歌词] 无法监听锁定状态变化", error));
    return () => {
      disposed = true;
      void unlistenPromise.then((unlisten) => unlisten()).catch(() => undefined);
    };
  }, []);

  // 只随「行 / 译文开关 / 有没有歌」重建：currentTime 每帧都在变，塞进来会让整篇
  // 歌词每帧重算 + 每行对象换新引用，KaraokeLine 的 memo 全部失活。
  const lyricBase = useMemo(
    () => buildDesktopLyricLines({
      lines: lyrics,
      currentLine,
      hasCurrentMusic: Boolean(current),
      showTranslation,
    }),
    [lyrics, currentLine, showTranslation, current],
  );
  const { lines: displayLines, currentIndex } = lyricBase;
  // 逐字/行进度只对当前行有意义，每帧只算这一行。
  const currentLineProgress = useMemo(
    () => (currentIndex >= 0
      ? calculateLyricLineProgress(lyrics, currentIndex, lyricTime)
      : 0),
    [lyrics, currentIndex, lyricTime],
  );

  /** 窗口一次显示几行：单行模式、或关掉「显示下一行」时固定 1 行 */
  const visibleLines = singleLine || !showNextLine ? 1 : Math.max(1, Math.min(4, Math.trunc(maxLineNum || 1)));
  /** 当前行落在第几行位（0 基）：偶数行时偏上一格，2 行窗口才与旧行为一致（当前行 + 下一行） */
  const currentRow = Math.floor((visibleLines - 1) / 2);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const scrollFrameRef = useRef<number | null>(null);
  /** 实测行高：留白与滚动位移共用同一个值 */
  const [lineHeight, setLineHeight] = useState(0);
  const { spacerTop, spacerBottom, step } = getDesktopLyricScrollLayout({
    visibleLines,
    currentRow,
    lineHeight,
    lineGap,
  });
  const animationScale = getLyricAnimationIntensityScale(animationIntensity);

  // 把当前行滚到固定行位：位置取该行的真实 offsetTop，首尾由 spacer 撑出余量，所以第一句和
  // 最后一句也能停在中间那一行，不再被容器边界夹住。
  useEffect(() => {
    const container = scrollRef.current;
    if (!container || !step || !displayLines.length) return;
    const index = Math.max(0, Math.min(currentIndex, displayLines.length - 1));
    const target = container.querySelectorAll<HTMLElement>(".af-lyric-line-slot")[index];
    if (!target) return;
    const top = getDesktopLyricScrollTop({
      lineTop: target.offsetTop,
      currentRow,
      step,
      maxScroll: container.scrollHeight - container.clientHeight,
    });
    if (scrollFrameRef.current !== null) cancelAnimationFrame(scrollFrameRef.current);
    scrollFrameRef.current = null;
    const reduceMotion =
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
        : false;
    // 原生 behavior:'smooth' 的时长不可控，「动效强度」自然影响不到滚动；这里按强度算时长自绘补间
    const duration = getDesktopLyricScrollDuration({
      enabled: enableAnimation,
      intensityScale: animationScale,
      reduceMotion,
    });
    const from = container.scrollTop;
    const delta = top - from;
    if (duration <= 0 || Math.abs(delta) < 1) {
      container.scrollTop = top;
      return;
    }
    const startedAt = performance.now();
    const tick = (now: number) => {
      const ratio = Math.min(1, (now - startedAt) / duration);
      const eased = 1 - (1 - ratio) ** 3;
      container.scrollTop = from + delta * eased;
      scrollFrameRef.current = ratio < 1 ? requestAnimationFrame(tick) : null;
    };
    scrollFrameRef.current = requestAnimationFrame(tick);
  }, [currentIndex, currentRow, visibleLines, displayLines.length, step, enableAnimation, animationScale]);

  // 卸载时收掉未完成的补间，避免继续往已卸载的容器写 scrollTop
  useEffect(() => () => {
    if (scrollFrameRef.current !== null) cancelAnimationFrame(scrollFrameRef.current);
  }, []);

  // 窗口高度跟着「字号 × 可见行数 × 行距」走：量一行的真实高度再乘，比按字体度量硬算稳
  useEffect(() => {
    const container = scrollRef.current;
    if (!container) return;
    const slots = container.querySelectorAll<HTMLElement>(".af-lyric-line-slot");
    // 量当前行所在 slot：第一个 slot 可能是上一行（字号更小），系统性低估行高。
    const sample = Array.from(slots).find((slot) => slot.dataset.lyricIndex === String(currentIndex)) ?? slots[0];
    if (!sample) return;
    const measured = sample.offsetHeight;
    if (!measured) return;
    // 行高同时喂给首尾留白与滚动位移，量一次就要和渲染共用，否则当前行会偏半格
    setLineHeight((current) => (current === measured ? current : measured));
    // 锁定态下工具栏被 `display: none` 隐藏（见 .af-lyric-locked .af-lyric-drag-band），
    // offsetHeight 读到 0，窗口高度自然少一块——之前没考虑 locked，锁定后仍按「有工具栏」
    // 算高，歌词区多出 36px 就多显示一行（两行变三行）。
    const band = document.querySelector<HTMLElement>(".af-lyric-drag-band");
    const bandHeight = band?.offsetHeight ?? 0;
    const desired =
      Math.ceil(visibleLines * measured + (visibleLines - 1) * lineGap + bandHeight + STAGE_VERTICAL_PADDING);
    void setLyricWindowHeight(desired).catch(() => undefined);
    // locked 必须在依赖里：切换锁定会改变 bandHeight，不重算窗口就一直保持错的高度。
  }, [currentIndex, visibleLines, lineGap, fontSize, showTranslation, showRomanization, showRuby, fontWeight, displayLines.length, locked]);

  useEffect(() => {
    const window = getCurrentWindow();
    if (pauseHide && current && status === "paused") {
      void window.hide().catch(() => undefined);
    } else {
      void window
        .show()
        .then(() => raiseLyricWindowIfPinned())
        .catch(() => undefined);
    }
  }, [current, pauseHide, status]);

  // 锁定态下 Rust 侧 emit 光标进出事件，用于悬浮解锁条的显隐
  useEffect(() => {
    let disposed = false;
    const unlisteners: Array<() => void> = [];
    void Promise.all([
      listenTauriEvent(TAURI_EVENTS.lyricCursorEnter, () => setCursorHover(true)),
      listenTauriEvent(TAURI_EVENTS.lyricCursorLeave, () => setCursorHover(false)),
    ]).then((fns) => {
      if (disposed) {
        fns.forEach((fn) => fn());
        return;
      }
      unlisteners.push(...fns);
    });
    return () => {
      disposed = true;
      unlisteners.forEach((fn) => fn());
    };
  }, []);

  const handleClose = () => {
    void toggleLyricWindow().catch(() => undefined);
  };

  // 置顶由 Rust 落到窗口上并写回设置，按钮等 settings-changed 刷新，不自己先改。
  const togglePinned = () => {
    setLyricWindowPinned(!pinned).catch((error) => logger.warn("[桌面歌词] 切换置顶失败", error));
  };

  const toggleLocked = async () => {
    const next = !locked;
    try {
      const lockEpoch = next ? await prepareLyricWindowLock() : undefined;
      // 生效后 Rust 会发 lyric-settings-changed，上面的监听负责更新 locked。
      await setLyricWindowLocked(next, lockEpoch, "lyric-window");
    } catch (error) {
      logger.warn("[桌面歌词] 切换锁定失败", error);
    }
  };

  const adjustFontSize = (delta: number) => {
    const next = Math.max(16, Math.min(52, fontSize + delta));
    updateSettings({ lyricFontSize: next }).catch((error) => logger.warn("[桌面歌词] 保存字号失败", error));
  };

  const startWindowDrag = (event: MouseEvent<HTMLDivElement>) => {
    if (locked) return;
    if (event.button !== 0) return;
    if ((event.target as HTMLElement).closest("button")) return;
    void getCurrentWindow().startDragging().catch(() => undefined);
  };

  return (
    <div
      className={`af-lyric-shell ${hoverHide ? "af-lyric-hover-hide" : ""} ${locked ? "af-lyric-locked" : ""}`}
      style={{
        // 工具栏容器底色：之前与「整窗背景」共用 --af-lyric-panel-opacity，而那个变量
        // 被 Math.min(..., 0.28) 硬封顶（当时怕深色底把透明窗变成一块黑板），结果
        // backgroundOpacity=0.55 也被砍到 0.28——深灰底在浅色背景上几乎看不见，按钮
        // 像浮在空中。整窗本身是 transparent，那个变量其实只服务于工具栏，已删除。
        // 工具栏需要足够底色才能把白色图标与背景隔开，所以这里不封顶、只保证下限。
        "--af-lyric-toolbar-opacity": Math.max(0.55, Math.min(backgroundOpacity, 0.92)),
        "--af-lyric-animation-intensity": animationScale,
        "--af-lyric-fade-offset": `${6 * animationScale}px`,
      } as CSSProperties}
      onMouseDown={startWindowDrag}
    >
      {/* 歌词区 + 工具栏：歌词在前，工具栏紧跟其后 */}
      <div
        className="af-lyric-stage"
        style={{
          opacity: textOpacity,
          transform: `translate(${textPositionX}%, ${textPositionY}%)`,
        }}
      >
        {/*
          整篇歌词铺进滚动容器，当前行被滚到固定行位（见 currentRow 的 effect）：
          这样上面能看到刚唱过的那句，下面的行数只由窗口高度决定。
        */}
        <div className="af-lyric-scroll" ref={scrollRef} style={{ gap: `${lineGap}px` }}>
          <div className="af-lyric-spacer" aria-hidden="true" style={{ height: spacerTop }} />
          {displayLines.map((line) => (
            <div className="af-lyric-line-slot" key={line.key} data-lyric-index={line.index}>
              {line.role === "current" && line.words?.length ? (
                <KaraokeLine
                  line={line}
                  sourceLine={line.index >= 0 ? lyrics[line.index] : undefined}
                  showRomanization={showRomanization}
                  showRuby={showRuby}
                  progress={lyricTime}
                  lineProgress={currentLineProgress}
                  align={align}
                  activeColor={activeColor}
                  unplayedColor={unplayedColor}
                  enableAnimation={enableAnimation}
                  fontSize={fontSize}
                  fontWeight={fontWeight}
                  shadowColor={shadowColor}
                  strokeEnabled={strokeEnabled}
                  translationFontWeight={translationFontWeight}
                />
              ) : (
                <LyricLineText
                  line={line}
                  lineProgress={line.role === "current" ? currentLineProgress : 0}
                  sourceLine={line.index >= 0 ? lyrics[line.index] : undefined}
                  showRomanization={showRomanization}
                  showRuby={showRuby}
                  align={align}
                  activeColor={activeColor}
                  unplayedColor={unplayedColor}
                  nextColor={nextColor}
                  enableAnimation={enableAnimation}
                  fontSize={fontSize}
                  nextLineScale={nextLineScale}
                  fontWeight={fontWeight}
                  shadowColor={shadowColor}
                  strokeEnabled={strokeEnabled}
                  translationFontWeight={translationFontWeight}
                />
              )}
            </div>
          ))}
          <div className="af-lyric-spacer" aria-hidden="true" style={{ height: spacerBottom }} />
        </div>
        {/* 工具栏：紧跟歌词下方，流式排列 */}
        <div className="af-lyric-drag-band">
          <div className="af-lyric-drag" data-tauri-drag-region>
            <div className="af-lyric-tools">
              <button
                type="button"
                className="af-lyric-tool"
                onClick={() => dispatchLyricAction("prev")}
                title="上一首"
                aria-label="上一首"
              >
                <SkipBack size={16} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="af-lyric-tool af-lyric-tool-primary"
                onClick={() => dispatchLyricAction("play-pause")}
                title={isPlaying ? "暂停" : "播放"}
                aria-label={isPlaying ? "暂停" : "播放"}
              >
                {isPlaying ? <Pause size={16} fill="currentColor" aria-hidden="true" /> : <Play size={16} fill="currentColor" aria-hidden="true" />}
              </button>
              <button
                type="button"
                className="af-lyric-tool"
                onClick={() => dispatchLyricAction("next")}
                title="下一首"
                aria-label="下一首"
              >
                <SkipForward size={16} aria-hidden="true" />
              </button>
            </div>

            <div className="af-lyric-tools">
              <button
                type="button"
                className="af-lyric-tool"
                onClick={() => adjustFontSize(-2)}
                title="减小字号"
                aria-label="减小字号"
                disabled={fontSize <= 16}
              >
                <Minus size={16} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="af-lyric-tool"
                onClick={() => adjustFontSize(2)}
                title="增大字号"
                aria-label="增大字号"
                disabled={fontSize >= 52}
              >
                <Plus size={16} aria-hidden="true" />
              </button>
              <button
                type="button"
                className={`af-lyric-tool ${pinned ? "af-lyric-tool-active" : ""}`}
                onClick={togglePinned}
                title={pinned ? "取消始终显示在其他窗口上方" : "始终显示在其他窗口上方"}
                aria-label={pinned ? "取消始终显示在其他窗口上方" : "始终显示在其他窗口上方"}
                aria-pressed={pinned}
              >
                {pinned ? <Pin size={16} aria-hidden="true" /> : <PinOff size={16} aria-hidden="true" />}
              </button>
              <button
                type="button"
                className={`af-lyric-tool ${locked ? "af-lyric-tool-active" : ""}`}
                onClick={toggleLocked}
                title={locked ? "解锁窗口" : "锁定窗口"}
                aria-label={locked ? "解锁窗口" : "锁定窗口"}
                aria-pressed={locked}
              >
                {locked ? <Lock size={16} aria-hidden="true" /> : <Unlock size={16} aria-hidden="true" />}
              </button>
              <button
                type="button"
                className="af-lyric-tool af-lyric-tool-danger"
                onClick={handleClose}
                title="关闭桌面歌词"
                aria-label="关闭桌面歌词"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* 锁定态光标悬停时的悬浮解锁条 */}
      {locked && (
        <div className={`af-lyric-tools af-lyric-unlock-bar ${cursorHover ? "af-lyric-unlock-bar-visible" : ""}`}>
          <button
            type="button"
            className="af-lyric-tool"
            onClick={toggleLocked}
            title="解锁窗口"
            aria-label="解锁窗口"
          >
            <Unlock size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="af-lyric-tool af-lyric-tool-danger"
            onClick={handleClose}
            title="关闭桌面歌词"
            aria-label="关闭桌面歌词"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      )}

      <style>{LYRIC_WINDOW_STYLE}</style>
    </div>
  );
}

const LYRIC_WINDOW_STYLE = `
        html, body, #root {
          background: transparent !important;
          margin: 0;
          padding: 0;
          overflow: hidden;
        }
        .af-lyric-shell {
          position: fixed;
          inset: 0;
          display: flex;
          flex-direction: column;
          background: transparent;
          color: #fff;
          font-family: -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
          user-select: none;
          cursor: grab;
        }
        .af-lyric-shell:active {
          cursor: grabbing;
        }
        .af-lyric-shell.af-lyric-locked,
        .af-lyric-shell.af-lyric-locked:active {
          cursor: default;
        }
        .af-lyric-shell:hover .af-lyric-drag-band,
        .af-lyric-shell:focus-within .af-lyric-drag-band {
          opacity: 1;
        }
        .af-lyric-shell.af-lyric-hover-hide:hover {
          opacity: 0.08;
        }
        .af-lyric-locked .af-lyric-drag-band {
          display: none;
        }
        /* 工具栏：紧跟歌词下方，流式排列不脱离文档流 */
        .af-lyric-drag-band {
          z-index: 2;
          opacity: 0;
          transition: opacity 0.2s;
          pointer-events: none;
          align-self: center;
          margin-top: 0;
        }
        .af-lyric-drag {
          pointer-events: auto;
          width: fit-content;
          display: flex;
          align-items: center;
          gap: 4px;
          padding: 4px 8px;
          background: rgba(10, 12, 16, var(--af-lyric-toolbar-opacity, 0.62));
          border: 1px solid rgba(255, 255, 255, 0.12);
          border-radius: 8px;
          backdrop-filter: blur(16px) saturate(120%);
          -webkit-backdrop-filter: blur(16px) saturate(120%);
          box-shadow: 0 14px 32px rgba(0, 0, 0, 0.16);
          cursor: grab;
        }
        .af-lyric-drag:active {
          cursor: grabbing;
        }
        .af-lyric-tools {
          display: flex;
          align-items: center;
          gap: 4px;
        }
        /*
         * 按钮本身**不给底色**：外层胶囊已经有深色底 + 模糊，再给每个按钮一层
         * rgba(255,255,255,0.12) 会变成 8 个小方块挤在一起，视觉噪音很重。
         * 改成 lx-music 那种「一条底 + 裸图标」，hover 才提亮。
         *
         * 尺寸 22 → 28：22px 命中区对指针设备偏小（Windows 建议 ≥32px 命中区，
         * 28px + 4px 间距已是整条 36px 高，再大会抢歌词的注意力）。
         *
         * 强调色全部去掉：原先播放键常驻 accent、置顶/锁定激活态 accent、
         * 关闭键 hover 变红——三个强调色同时抢注意力。改为全部白，
         * 只靠「激活态更亮」表达状态。
         */
        .af-lyric-tool {
          width: 28px;
          height: 28px;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          border: none;
          background: transparent;
          color: rgba(255, 255, 255, 0.78);
          border-radius: var(--af-radius-sm);
          cursor: pointer;
          transition: background 0.15s, color 0.15s;
        }
        .af-lyric-tool:hover:not(:disabled) {
          background: rgba(255, 255, 255, 0.1);
          color: #fff;
        }
        .af-lyric-tool:disabled {
          opacity: 0.35;
          cursor: default;
        }
        /* 激活态（置顶 / 锁定）：不换色，只提亮 + 淡底，避免与播放键抢注意力 */
        .af-lyric-tool-active {
          background: rgba(255, 255, 255, 0.14);
          color: #fff;
        }
        .af-lyric-tool-active:hover {
          background: rgba(255, 255, 255, 0.2);
        }
        /* 播放键：不再常驻强调色，尺寸与其他按钮一致 */
        .af-lyric-tool-primary {
          width: 28px;
          height: 28px;
          color: #fff;
        }
        .af-lyric-tool-primary:hover {
          background: rgba(255, 255, 255, 0.1);
        }
        /* 关闭键：hover 提示危险，但不用饱和红——与整条工具栏的白色调一致 */
        .af-lyric-tool-danger:hover {
          background: rgba(239, 68, 68, 0.22);
          color: #fca5a5;
        }
        .af-lyric-stage {
          flex: 1;
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: flex-start;
          min-height: 0;
          padding: 2px 8px;
          pointer-events: none;
        }
        /* 整篇歌词的滚动容器：overflow:hidden 不显滚动条，但仍可用 scrollTop 滚动 */
        .af-lyric-scroll {
          flex: 1 1 auto;
          min-height: 0;
          width: 100%;
          position: relative;
          overflow: hidden;
          display: flex;
          flex-direction: column;
          align-items: center;
        }
        .af-lyric-line-slot {
          width: 100%;
          flex: 0 0 auto;
        }
        /* 首尾留白：只用真实歌词行时，第一句/最后一句会被容器边界夹住，回不到当前行行位 */
        .af-lyric-spacer {
          width: 100%;
          flex: 0 0 auto;
        }
        .af-lyric-line {
          width: 100%;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
          letter-spacing: 0;
          /* 行切换时字号平滑过渡，而不是突变。font-size 可过渡（与 lx 的
             transition-property: font-size 一致），当前行与下一行比例不同时
             突变会显得生硬。 */
          transition: font-size 0.3s ease;
        }
        .af-lyric-line-main {
          display: inline-block;
          max-width: 100%;
          overflow: hidden;
          text-overflow: ellipsis;
          vertical-align: top;
          /* 避免渐变进度在 clip 失败时铺成整条色块框 */
          background-color: transparent;
        }
        .af-lyric-line-now .af-lyric-line-main {
          color: transparent;
          -webkit-text-fill-color: transparent;
          background-color: transparent;
          background-image: linear-gradient(
            90deg,
            var(--af-lyric-active-color) 0%,
            var(--af-lyric-active-color) var(--af-lyric-line-progress),
            var(--af-lyric-unplayed-color, rgba(255, 255, 255, 0.48)) var(--af-lyric-line-progress),
            var(--af-lyric-unplayed-color, rgba(255, 255, 255, 0.48)) 100%
          );
          background-clip: text;
          -webkit-background-clip: text;
        }
        /* 逐字卡拉OK：当前词用自身渐变，行级渐变关闭以免叠加串色 */
        .af-lyric-line-now .af-lyric-line-main.af-lyric-karaoke {
          background-image: none;
        }
        .af-lyric-karaoke-word {
          color: var(--af-lyric-unplayed-color, rgba(255, 255, 255, 0.48));
          /* 覆盖行级 -webkit-text-fill-color: transparent 的继承，否则未唱词不可见 */
          -webkit-text-fill-color: var(--af-lyric-unplayed-color, rgba(255, 255, 255, 0.48));
        }
        .af-lyric-karaoke-word-sung {
          color: var(--af-lyric-active-color);
          background: none;
          -webkit-text-fill-color: var(--af-lyric-active-color);
        }
        .af-lyric-karaoke-word-active {
          color: transparent;
          -webkit-text-fill-color: transparent;
          background-color: transparent;
          background-image: linear-gradient(
            90deg,
            var(--af-lyric-active-color) 0%,
            var(--af-lyric-active-color) var(--af-lyric-word-progress),
            var(--af-lyric-unplayed-color, rgba(255, 255, 255, 0.48)) var(--af-lyric-word-progress),
            var(--af-lyric-unplayed-color, rgba(255, 255, 255, 0.48)) 100%
          );
          background-clip: text;
          -webkit-background-clip: text;
        }
        .af-lyric-line-now.af-lyric-line-animated {
          animation: af-lyric-fade 0.35s ease-out;
        }
        .af-lyric-line-next {
          min-height: 22px;
        }
        .af-lyric-line-empty {
          color: rgba(255,255,255,0.78);
        }
        .af-lyric-line-translation {
          display: block;
          margin-top: 4px;
          font-size: 0.52em;
          /* 字重与当前行分开配（默认 500，比正文轻一档） */
          font-weight: var(--af-lyric-translation-weight, 500);
          opacity: 0.72;
        }
        .af-lyric-unlock-bar {
          position: absolute;
          top: 6px;
          left: 50%;
          transform: translateX(-50%);
          z-index: 3;
          padding: 5px 10px;
          opacity: 0;
          pointer-events: none;
          transition: opacity 0.2s;
          background: rgba(10, 12, 16, 0.55);
          border: 1px solid rgba(255, 255, 255, 0.12);
          border-radius: 8px;
          backdrop-filter: blur(16px) saturate(120%);
          -webkit-backdrop-filter: blur(16px) saturate(120%);
          box-shadow: 0 14px 32px rgba(0, 0, 0, 0.16);
        }
        .af-lyric-unlock-bar-visible {
          opacity: 1;
          pointer-events: auto;
        }
        @keyframes af-lyric-fade {
          from { opacity: 0; transform: translateY(var(--af-lyric-fade-offset, 6px)); }
          to { opacity: 1; transform: translateY(0); }
        }
        @media (prefers-reduced-motion: reduce) {
          .af-lyric-line-now.af-lyric-line-animated {
            animation: none;
          }
        }
      `;

interface LyricLineTextProps {
  line: DesktopLyricDisplayLine;
  /** 当前行的播放进度（0..1）。只有当前行需要逐帧变，单独传避免整篇重建。 */
  lineProgress: number;
  sourceLine?: LyricLine;
  showRomanization: boolean;
  showRuby: boolean;
  align: string;
  activeColor: string;
  /** 普通 LRC 当前行未唱部分颜色（与逐字卡拉OK共用同一设置项）。 */
  unplayedColor: string;
  nextColor: string;
  enableAnimation: boolean;
  fontSize: number;
  /** 下一行字号相对当前行的比例（0.4 ~ 1.0） */
  nextLineScale: number;
  fontWeight: number;
  shadowColor: string;
  strokeEnabled: boolean;
  translationFontWeight: number;
}

const LyricLineText = memo(function LyricLineText({
  line,
  lineProgress: lineProgressValue,
  sourceLine,
  showRomanization,
  showRuby,
  align,
  activeColor,
  unplayedColor,
  nextColor,
  enableAnimation,
  fontSize,
  nextLineScale,
  fontWeight,
  shadowColor,
  strokeEnabled,
  translationFontWeight,
}: LyricLineTextProps) {
  const isCurrent = line.role === "current";
  const isEmpty = line.role === "empty";
  // 比例来自设置（默认 0.78）；空行占位用当前行字号，否则窗口高度会随空行缩水
  const size = isCurrent || isEmpty ? fontSize : Math.round(fontSize * nextLineScale);
  const lineProgress = `${Math.round(lineProgressValue * 1000) / 10}%`;

  return (
    <div
      className={[
        "af-lyric-line",
        isCurrent ? "af-lyric-line-now" : "af-lyric-line-next",
        isEmpty ? "af-lyric-line-empty" : "",
        enableAnimation && isCurrent ? "af-lyric-line-animated" : "",
      ].filter(Boolean).join(" ")}
      style={{
        "--af-lyric-active-color": activeColor,
        "--af-lyric-unplayed-color": unplayedColor,
        "--af-lyric-line-progress": lineProgress,
        color: isCurrent ? activeColor : nextColor,
        "--af-ruby-color": isCurrent ? activeColor : nextColor,
        fontSize: `${size}px`,
        fontWeight: isCurrent ? fontWeight : 500,
        textAlign: align as "left" | "center" | "right",
        textShadow: buildLineShadow(shadowColor, isCurrent, strokeEnabled),
        "--af-lyric-translation-weight": translationFontWeight,
      } as CSSProperties}
    >
      <span className="af-lyric-line-main"><LyricText text={line.text} ruby={sourceLine?.ruby} showRuby={showRuby} /></span>
      <LyricRomanization text={sourceLine?.roma} show={showRomanization} />
      {line.translation && (
        <span className="af-lyric-line-translation">{line.translation}</span>
      )}
    </div>
  );
});

interface KaraokeLineProps {
  line: DesktopLyricDisplayLine;
  /** 当前行的播放进度（0..1）。只有当前行需要逐帧变，单独传避免整篇重建。 */
  lineProgress: number;
  sourceLine?: LyricLine;
  showRomanization: boolean;
  showRuby: boolean;
  /** 当前行播放进度（秒，已含手动偏移） */
  progress: number;
  align: string;
  activeColor: string;
  /** 未唱部分的颜色（此前是 CSS 里写死的 rgba(255,255,255,0.48)） */
  unplayedColor: string;
  enableAnimation: boolean;
  fontSize: number;
  fontWeight: number;
  shadowColor: string;
  strokeEnabled: boolean;
  translationFontWeight: number;
}

/** word.start 可能是绝对时间，也可能相对行首，按行起始时间归一（与 playbackSync 判定一致） */
function getWordAbsoluteStart(lineStart: number, wordStart: number) {
  return wordStart >= lineStart ? wordStart : lineStart + wordStart;
}

/**
 * 文字描边：8 方向 text-shadow，半径用 em（跟随字号缩放）。
 *
 * 为什么需要它：桌面歌词浮在任意背景上（视频、壁纸、亮色窗口），只有光晕时白字会
 * 直接糊进背景。描边保证任何背景下都可读。
 *
 * 为什么是 8 个方向而不是 lx 的 32 个：lx 试出 32 层（8 方向 × 4 半径）才能把字形
 * 完全包住，但 32 层 text-shadow 在每帧重绘的逐字行上开销明显。这里取 8 方向 1 半径
 * ——实测已足够托住笔画，且开销是 1/4。
 *
 * 注意与逐字渐变的关系：当前行用的是 `-webkit-text-fill-color: transparent` +
 * `background-clip: text`，此时 text-shadow 画在**文字背后**，仍然可见（shadow
 * 不受 text-fill-color 影响），所以不需要 lx 那种独立 `.shadow` 层。
 */
function buildStrokeShadow(color: string): string {
  const r = "0.04em";
  const rs = "0.03em";
  return [
    `${r} ${r} 0 ${color}`,
    `${r} -${rs} 0 ${color}`,
    `-${r} -${rs} 0 ${color}`,
    `-${r} ${r} 0 ${color}`,
    `${r} 0 0 ${color}`,
    `-${r} 0 0 ${color}`,
    `0 ${r} 0 ${color}`,
    `0 -${rs} 0 ${color}`,
  ].join(", ");
}

/**
 * 行的 text-shadow：光晕（现有默认）+ 可选描边。
 *
 * 光晕保持原样：当前行 `0 1px 8px`、其余行 `0 1px 4px`——当初刻意用柔光晕而不是
 * 重描边（「重描边会让当前行看起来像套了框」），所以描边做成开关且默认关。
 */
function buildLineShadow(color: string, isCurrent: boolean, strokeEnabled: boolean): string {
  const glow = `0 1px ${isCurrent ? 8 : 4}px ${color}`;
  return strokeEnabled ? `${buildStrokeShadow(color)}, ${glow}` : glow;
}

/** 当前行的逐字卡拉OK 渲染：外层结构复用 LyricLineText 的当前行样式 */
const KaraokeLine = memo(function KaraokeLine({
  line,
  lineProgress: lineProgressValue,
  sourceLine,
  showRomanization,
  showRuby,
  progress,
  align,
  activeColor,
  unplayedColor,
  enableAnimation,
  fontSize,
  fontWeight,
  shadowColor,
  strokeEnabled,
  translationFontWeight,
}: KaraokeLineProps) {
  const karaokeWords = (line.words ?? []).filter((word) => word.text.trim().length > 0);
  const lineStart = line.time ?? 0;
  const lineProgress = `${Math.round(lineProgressValue * 1000) / 10}%`;

  return (
    <div
      className={[
        "af-lyric-line",
        "af-lyric-line-now",
        enableAnimation ? "af-lyric-line-animated" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      style={{
        "--af-lyric-active-color": activeColor,
        "--af-lyric-line-progress": lineProgress,
        color: activeColor,
        "--af-ruby-color": activeColor,
        "--af-lyric-unplayed-color": unplayedColor,
        fontSize: `${fontSize}px`,
        fontWeight,
        textAlign: align as "left" | "center" | "right",
        textShadow: buildLineShadow(shadowColor, true, strokeEnabled),
        "--af-lyric-translation-weight": translationFontWeight,
      } as CSSProperties}
    >
      {karaokeWords.length > 0 ? (
        <span className="af-lyric-line-main af-lyric-karaoke">
          {karaokeWords.map((word, index) => {
            const start = getWordAbsoluteStart(lineStart, word.start);
            const end = start + Math.max(0, word.dur);
            if (progress >= end) {
              return (
                <span key={index} className="af-lyric-karaoke-word af-lyric-karaoke-word-sung">
                  <LyricText {...word} showRuby={showRuby} />
                </span>
              );
            }
            if (progress < start) {
              return (
                <span key={index} className="af-lyric-karaoke-word">
                  <LyricText {...word} showRuby={showRuby} />
                </span>
              );
            }
            const wordProgress = word.dur > 0 ? (progress - start) / word.dur : 1;
            const wordPercent = `${Math.min(100, Math.max(0, Math.round(wordProgress * 1000) / 10))}%`;
            return (
              <span
                key={index}
                className="af-lyric-karaoke-word af-lyric-karaoke-word-active"
                style={{ "--af-lyric-word-progress": wordPercent } as CSSProperties}
              >
                <LyricText {...word} showRuby={showRuby} />
              </span>
            );
          })}
        </span>
      ) : (
        <span className="af-lyric-line-main"><LyricText text={line.text} ruby={sourceLine?.ruby} showRuby={showRuby} /></span>
      )}
      <LyricRomanization text={sourceLine?.roma} show={showRomanization} />
      {line.translation && (
        <span className="af-lyric-line-translation">{line.translation}</span>
      )}
    </div>
  );
});
