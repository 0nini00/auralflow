import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * CSS 里引用了从未定义的 --af-* 变量，整条声明会被浏览器丢弃 —— 样式静默失效，
 * 不报错也不告警。历史上踩过三次：
 *   · --af-bg-tertiary（路由骨架屏，骨架条是透明的）
 *   · --af-danger（播放条错误提示，靠 var() 兜底写死一个不跟主题的红）
 *   · --af-primary / --af-danger（PlaylistsView 的提示色）
 *
 * 这张测试把「声明集合」与「引用集合」对账。运行时由 JS 写入根节点的变量
 * （--af-accent-*、--af-border-focus、--af-app-bg-*、--af-ambience-* 等）
 * 在 themeStore / useArtworkAmbience / ImmersiveLyricsOverlay 里 setProperty，
 * 这里从源码里扫出这些写入点并视为已声明。
 */

const SRC = resolve(__dirname, "../src");

/**
 * 运行时由 JS 写入的变量：扫 setProperty("--af-xxx" 与内联 style 对象的 '--af-xxx' 键。
 *
 * 变量名也可能存在模块级常量里再传给 setProperty（artworkColor.ts 的
 * AMBIENCE_RGB_VAR / IMMERSIVE_RGB_VAR / ARTWORK_ON_COLOR_VAR 就是这样），
 * 所以还要把 `const X = '--af-xxx'` 形式的常量一并收进来，否则会误报。
 */
function collectRuntimeWritten(): Set<string> {
  const written = new Set<string>();
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) {
        walk(full);
        continue;
      }
      if (!/\.tsx?$/.test(entry)) continue;
      const text = readFileSync(full, "utf8");
      for (const match of text.matchAll(/setProperty\(\s*["'`](--af-[a-z0-9-]+)/g)) {
        written.add(match[1]);
      }
      // 内联 style 对象里的自定义属性键：'--af-xxx': ...
      for (const match of text.matchAll(/["'`](--af-[a-z0-9-]+)["'`]\s*:/g)) {
        written.add(match[1]);
      }
      // 模块级常量：const SOME_VAR = '--af-xxx'
      for (const match of text.matchAll(/const\s+[A-Z0-9_]+\s*=\s*["'`](--af-[a-z0-9-]+)["'`]/g)) {
        written.add(match[1]);
      }
    }
  };
  walk(SRC);
  return written;
}

function collectCss(): { declared: Set<string>; referenced: Map<string, string[]> } {
  const declared = new Set<string>();
  const referenced = new Map<string, string[]>();
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.endsWith(".css")) continue;
      const text = readFileSync(full, "utf8");
      const relative = full.slice(SRC.length + 1).replace(/\\/g, "/");
      for (const match of text.matchAll(/(--af-[a-z0-9-]+)\s*:/g)) {
        declared.add(match[1]);
      }
      for (const match of text.matchAll(/var\(\s*(--af-[a-z0-9-]+)/g)) {
        const list = referenced.get(match[1]) ?? [];
        list.push(relative);
        referenced.set(match[1], list);
      }
    }
  };
  walk(SRC);
  return { declared, referenced };
}

describe("CSS 自定义属性引用完整性", () => {
  const { declared, referenced } = collectCss();
  const runtimeWritten = collectRuntimeWritten();
  const known = new Set([...declared, ...runtimeWritten]);

  it("CSS 里引用的每个 --af-* 变量都有声明（CSS 或运行时写入）", () => {
    const dangling = [...referenced.entries()]
      .filter(([name]) => !known.has(name))
      .map(([name, files]) => `${name} <- ${[...new Set(files)].join(", ")}`);
    expect(dangling, `引用了但从未定义：\n${dangling.join("\n")}`).toEqual([]);
  });

  it("CSS 里没有依赖 var() 兜底值来救未定义的变量", () => {
    // var(--x, 兜底) 会让「变量不存在」这件事彻底无声：--af-danger 就是这样，
    // 实际生效的是写死的 #e5484d，不跟主题走。
    // 判据是「既没有 CSS 声明、也没有运行时写入」—— 运行时写入的变量（--af-accent-* 等）
    // 用 var() 兜底是有意的降级路径（取不到封面主色时回退强调色），不算违规。
    const orphan = [...referenced.entries()]
      .filter(([name]) => !known.has(name))
      .map(([name, files]) => `${name} <- ${[...new Set(files)].join(", ")}`);
    expect(orphan, `无主变量却带兜底引用：\n${orphan.join("\n")}`).toEqual([]);
  });
});
