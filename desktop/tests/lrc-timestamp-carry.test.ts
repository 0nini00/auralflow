import { beforeEach, describe, expect, it, vi } from 'vitest';

const deps = vi.hoisted(() => ({ getSource: vi.fn(), getCachedLyrics: vi.fn(), saveCachedLyrics: vi.fn(), fetch: vi.fn() }));
vi.mock('@/services/sources/sourceService', () => ({ getSource: deps.getSource }));
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: deps.fetch }));
vi.mock('@/services/persistentCache', () => ({
  getCachedLyrics: deps.getCachedLyrics,
  saveCachedLyrics: deps.saveCachedLyrics,
  isCacheableEmptyLyricResult: () => false,
}));

import { formatLyricsAsLrc } from '../src/services/lyricsService';
import type { LyricLine } from '@lx/core';

function line(time: number, text = '词'): LyricLine {
  return { time, text } as LyricLine;
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe('LRC 时间戳的毫秒进位', () => {
  it('小数部分 >= 0.9995 时整秒进位，不得输出 .1000', () => {
    const lrc = formatLyricsAsLrc([line(11.9996)]);
    expect(lrc).toBe('[00:12.000]词');
  });

  it('常规取整保持毫秒精度', () => {
    expect(formatLyricsAsLrc([line(12.3456)])).toBe('[00:12.346]词');
    expect(formatLyricsAsLrc([line(0)])).toBe('[00:00.000]词');
    expect(formatLyricsAsLrc([line(75.5)])).toBe('[01:15.500]词');
  });

  it('负值与非有限值按 0 处理', () => {
    expect(formatLyricsAsLrc([line(-1)])).toBe('[00:00.000]词');
    expect(formatLyricsAsLrc([line(NaN)])).toBe('[00:00.000]词');
  });
});
