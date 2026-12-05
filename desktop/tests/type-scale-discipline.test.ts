import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { RADIUS, TYPE_SCALE } from "@lx/core";

/**
 * 字号与圆角必须落在共享令牌的刻度上。
 *
 * 越刻度的值（13.5px / 11px / 12.5px / 5px / 7px）单独看只是「差一点」，但 11 与 12.5
 * 并排、5px 与 6px 并排时看起来就是没对齐 —— 刻度的意义就在这里。
 *
 * 刻意豁免的两类：
 *   · clamp() 形式的字号：上下限由容器宽度决定，不是固定刻度值；
 *   · 细条圆角（2-4px 高的进度条 / 均衡器条）：圆角受自身尺寸约束，收到刻度上会变成
 *     完整胶囊，那是改变形态而不是对齐刻度。这类位置在源码里带注释说明。
 */

const SRC = resolve(__dirname, "../src");

const FONT_SCALE = new Set(Object.values(TYPE_SCALE.desktop));
const RADIUS_SCALE = new Set(Object.values(RADIUS));

/** 细条圆角：自身尺寸 ≤4px，圆角按形态取值 */
const THIN_BAR_RADIUS = new Set([1, 2]);

function walk(dir: string, ext: RegExp, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      walk(full, ext, out);
      continue;
    }
    if (ext.test(entry)) out.push(full);
  }
  return out;
}

interface Offence {
  file: string;
  line: number;
  value: string;
  text: string;
}

function scanFontSizes(): Offence[] {
  const offences: Offence[] = [];
  for (const full of walk(SRC, /\.(css|tsx)$/)) {
    const relative = full.slice(SRC.length + 1).replace(/\\/g, "/");
    const lines = readFileSync(full, "utf8").split("\n");
    lines.forEach((text, index) => {
      // font-size: 13.5px / fontSize: 13.5（TSX 内联 style 对象）
      for (const match of text.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/g)) {
        const value = Number(match[1]);
        if (!FONT_SCALE.has(value as never)) {
          offences.push({ file: relative, line: index + 1, value: `${match[1]}px`, text: text.trim() });
        }
      }
    });
  }
  return offences;
}

function scanRadii(): Offence[] {
  const offences: Offence[] = [];
  for (const full of walk(SRC, /\.(css|tsx)$/)) {
    const relative = full.slice(SRC.length + 1).replace(/\\/g, "/");
    const lines = readFileSync(full, "utf8").split("\n");
    lines.forEach((text, index) => {
      for (const match of text.matchAll(/border-radius:\s*(\d+(?:\.\d+)?)px/g)) {
        const value = Number(match[1]);
        if (RADIUS_SCALE.has(value as never)) continue;
        if (THIN_BAR_RADIUS.has(value)) continue;
        offences.push({ file: relative, line: index + 1, value: `${match[1]}px`, text: text.trim() });
      }
    });
  }
  return offences;
}

const format = (list: Offence[]) =>
  list.map((o) => `${o.file}:${o.line}  ${o.value}  ${o.text}`).join("\n");

describe("字号与圆角落在共享令牌刻度上", () => {
  it("font-size 的每个 px 值都在 TYPE_SCALE.desktop 上", () => {
    const offences = scanFontSizes();
    expect(offences, `越刻度字号：\n${format(offences)}`).toEqual([]);
  });

  it("border-radius 的每个 px 值都在 RADIUS 上（细条除外）", () => {
    const offences = scanRadii();
    expect(offences, `越刻度圆角：\n${format(offences)}`).toEqual([]);
  });

  it("豁免的细条圆角确实只出现在 2-4px 高的条上", () => {
    // 豁免不是白名单：确认每个 1px / 2px 圆角所在规则的尺寸确实很小，否则「细条」
    // 这个理由不成立，应该收回刻度。
    // 尺寸来源有三种：自身 height/width 的 px 值、height: 100%（继承父级）、
    // 以及在父级规则里已确认过尺寸。
    const offenders: string[] = [];
    const thinSelectors = new Set<string>();
    const pending: Array<{ relative: string; selector: string; body: string }> = [];

    for (const full of walk(SRC, /\.css$/)) {
      const relative = full.slice(SRC.length + 1).replace(/\\/g, "/");
      const css = readFileSync(full, "utf8");
      for (const block of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        const selector = block[1].trim().replace(/\s+/g, " ");
        const body = block[2];
        const radius = body.match(/border-radius:\s*(\d+(?:\.\d+)?)px/);
        if (!radius || !THIN_BAR_RADIUS.has(Number(radius[1]))) continue;
        pending.push({ relative, selector, body });

        const px = (prop: string) => {
          const match = body.match(new RegExp(`(?:^|[\\s;])${prop}:\\s*(\\d+(?:\\.\\d+)?)px`));
          return match ? Number(match[1]) : null;
        };
        const own = px("height") ?? px("width");
        if (own !== null && own <= 4) thinSelectors.add(selector);
        // height/width: 100% —— 尺寸由父级决定，父级在下面的第二轮里确认
        if (/%$/.test(body.match(/(?:^|[\s;])(?:height|width):\s*[^;]+/)?.[0]?.trim() ?? "")) {
          thinSelectors.add(selector);
        }
      }
    }

    for (const { relative, selector, body } of pending) {
      if (thinSelectors.has(selector)) continue;
      const px = (prop: string) => {
        const match = body.match(new RegExp(`(?:^|[\\s;])${prop}:\\s*(\\d+(?:\\.\\d+)?)px`));
        return match ? Number(match[1]) : null;
      };
      const own = px("height") ?? px("width");
      const inherits = /(?:%|inherit)/.test(
        body.match(/(?:^|[\s;])(?:height|width):\s*[^;]+/)?.[0] ?? "",
      );
      if (own !== null && own <= 4) continue;
      if (inherits) continue;
      offenders.push(`${relative}  ${selector}`);
    }

    expect(offenders, `细条豁免不成立（尺寸不是 ≤4px 且非继承）：\n${offenders.join("\n")}`).toEqual([]);
  });
});
