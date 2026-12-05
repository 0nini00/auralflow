// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  });
});

import { useThemeStore } from "../src/stores/themeStore";

/**
 * 强调色出现在「文字 / 图标」上时必须可读（WCAG AA 4.5:1）。
 *
 * --af-accent-strong 由 themeStore.applyAccentColor 写入：浅色先按 58% 压深，
 * 不达标才继续迭代；深色直接用强调色，不达标才提亮。
 * 这里盯的是「写进根节点的那个值」在三种底色上都不低于 4.5:1。
 */

/** 与 theme.css 的 --af-bg-page / --af-bg-surface / --af-bg-elevated 逐值对应 */
const LIGHT_SURFACES = ["#fbfbf8", "#f0f0eb", "#ffffff"];
const DARK_SURFACES = ["#0d100e", "#101312", "#141816"];

function hexToRgb(color: string): [number, number, number] {
  const normalized = color.slice(1);
  return [
    parseInt(normalized.slice(0, 2), 16),
    parseInt(normalized.slice(2, 4), 16),
    parseInt(normalized.slice(4, 6), 16),
  ];
}

function relativeLuminance(color: string): number {
  const [red, green, blue] = hexToRgb(color).map((channel) => {
    const value = channel / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrastRatio(foreground: string, background: string): number {
  const a = relativeLuminance(foreground);
  const b = relativeLuminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** 设置页「外观 → 强调色」的全部预设（AppearanceSettingsSection.tsx 的 ACCENT_PRESETS） */
const ACCENT_PRESETS = [
  "#17a34a",
  "#3bd877",
  "#3b82f6",
  "#14b8a6",
  "#8b5cf6",
  "#ec4899",
  "#f59e0b",
  "#ef4444",
];

function readAccentStrong(): string {
  return document.documentElement.style.getPropertyValue("--af-accent-strong").trim();
}

beforeEach(() => {
  localStorage.clear();
  useThemeStore.getState().resetAppearance();
});

describe("强调色文字可读性", () => {
  it("浅色主题下每个预设的 --af-accent-strong 在三种底色上都达到 4.5:1", () => {
    useThemeStore.getState().patchAppearance({ theme: "light" });
    for (const preset of ACCENT_PRESETS) {
      useThemeStore.getState().setAccentColor(preset);
      const ink = readAccentStrong();
      for (const surface of LIGHT_SURFACES) {
        expect(
          contrastRatio(ink, surface),
          `浅色 ${preset} 的 accent-strong ${ink} 在 ${surface} 上`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("深色主题下每个预设的 --af-accent-strong 在三种底色上都达到 4.5:1", () => {
    useThemeStore.getState().patchAppearance({ theme: "dark" });
    for (const preset of ACCENT_PRESETS) {
      useThemeStore.getState().setAccentColor(preset);
      const ink = readAccentStrong();
      for (const surface of DARK_SURFACES) {
        expect(
          contrastRatio(ink, surface),
          `深色 ${preset} 的 accent-strong ${ink} 在 ${surface} 上`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("默认强调色在两个主题下的取值保持既有观感（浅色 #166931 / 深色原色）", () => {
    useThemeStore.getState().patchAppearance({ theme: "light" });
    useThemeStore.getState().resetAccentColor();
    // 58% 压深的结果：默认色本就达标，不应被迭代改动
    expect(readAccentStrong()).toBe("#166931");

    useThemeStore.getState().patchAppearance({ theme: "dark" });
    useThemeStore.getState().resetAccentColor();
    expect(readAccentStrong()).toBe("#17a34a");
  });

  it("已经达标的预设不被改动（只有不达标的才迭代）", () => {
    useThemeStore.getState().patchAppearance({ theme: "light" });
    // 这五个在 58% 压深后已达标，值必须与原公式一致
    const unchanged: Array<[string, string]> = [
      ["#17a34a", "#166931"],
      ["#3b82f6", "#2b5595"],
      ["#14b8a6", "#147567"],
      ["#8b5cf6", "#593f95"],
      ["#ec4899", "#92345f"],
      ["#ef4444", "#93322e"],
    ];
    for (const [preset, expected] of unchanged) {
      useThemeStore.getState().setAccentColor(preset);
      expect(readAccentStrong(), `浅色 ${preset}`).toBe(expected);
    }
  });

  it("深色主题下只有紫罗兰需要提亮，其余保持原色", () => {
    useThemeStore.getState().patchAppearance({ theme: "dark" });
    for (const preset of ACCENT_PRESETS) {
      useThemeStore.getState().setAccentColor(preset);
      const ink = readAccentStrong();
      if (preset === "#8b5cf6") {
        expect(ink).not.toBe(preset);
      } else {
        expect(ink, `深色 ${preset}`).toBe(preset);
      }
    }
  });

  it("任意自定义 hex 都能收敛到可读值（用户可手输任意颜色）", () => {
    const custom = ["#ffffff", "#ffff00", "#00ff00", "#ff00ff", "#808080", "#123456"];
    for (const theme of ["light", "dark"] as const) {
      useThemeStore.getState().patchAppearance({ theme });
      const surfaces = theme === "light" ? LIGHT_SURFACES : DARK_SURFACES;
      for (const color of custom) {
        useThemeStore.getState().setAccentColor(color);
        const ink = readAccentStrong();
        for (const surface of surfaces) {
          expect(
            contrastRatio(ink, surface),
            `${theme} 自定义 ${color} 的 accent-strong ${ink} 在 ${surface} 上`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });
});
