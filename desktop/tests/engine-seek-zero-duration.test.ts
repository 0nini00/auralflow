import { afterEach, beforeEach, expect, it, vi } from "vitest";

const audios: FakeAudio[] = [];
class FakeAudio {
  src = "";
  volume = 1;
  currentTime = 0;
  duration = 0;
  paused = true;
  ended = false;
  playbackRate = 1;
  private handlers = new Map<string, Array<() => void>>();
  constructor() { audios.push(this); }
  addEventListener(name: string, fn: () => void) {
    this.handlers.set(name, [...(this.handlers.get(name) ?? []), fn]);
  }
  emit(name: string) { this.handlers.get(name)?.forEach((fn) => fn()); }
  play = vi.fn(async () => { this.paused = false; this.emit("play"); });
  pause = vi.fn(() => { this.paused = true; this.emit("pause"); });
  load = vi.fn(() => { this.currentTime = 0; this.paused = true; });
}

const music = { id: "t", name: "曲目", singer: "歌手", albumName: "专辑", source: "wy", isLocal: false };
const engine = async () => (await import("../src/services/playerEngine")).playerEngine;

beforeEach(() => {
  vi.resetModules();
  // 必须用 fake timers：rAF 被 stub 成真实 setTimeout，而 afterEach 的
  // `vi.clearAllTimers()` **只追踪 fake timers**，清不掉已排队的真实 timer。
  // 真实 16ms 回调若在 `vi.unstubAllGlobals()` 之后才触发，就会撞上
  // 「requestAnimationFrame is not defined」的未捕获错误（实测 4 条）。
  // 其余三个 engine 测试（playback-player-engine / local-audio-engine /
  // listening-playback）都是这么写的，只有本文件漏了。
  vi.useFakeTimers();
  audios.length = 0;
  vi.stubGlobal("Audio", FakeAudio);
  vi.stubGlobal("AudioContext", undefined);
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 16));
  vi.stubGlobal("cancelAnimationFrame", (handle: ReturnType<typeof setTimeout>) => clearTimeout(handle));
});
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it("duration 为 0 时 seek 被忽略：不写 currentTime 也不推状态", async () => {
  const player = await engine();
  await player.play(music, "https://example.com/song.mp3");
  // 尚未 loadedmetadata：duration 仍为 0（加载中）
  expect(player.getState().duration).toBe(0);
  const before = player.getState();
  const audio = audios[0];
  player.seek(30);
  expect(audio.currentTime).toBe(0);
  const after = player.getState();
  expect(after.currentTime).toBe(before.currentTime);
  expect(after.currentTimeSampledAt).toBe(before.currentTimeSampledAt);
});

it("duration 就绪后 seek 正常钳制到时长内", async () => {
  const player = await engine();
  await player.play(music, "https://example.com/song.mp3");
  const audio = audios[0];
  audio.duration = 120;
  audio.emit("loadedmetadata");
  expect(player.getState().duration).toBe(120);
  player.seek(30);
  expect(audio.currentTime).toBe(30);
  expect(player.getState().currentTime).toBe(30);
  player.seek(500);
  expect(audio.currentTime).toBe(120);
});
