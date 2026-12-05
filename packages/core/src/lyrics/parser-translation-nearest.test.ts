import { describe, expect, it } from 'vitest';
import { mergeRomanization, mergeTranslation, type LyricLine } from './parser';

/**
 * ±150ms 容差匹配必须取「最近」的候选，而不是 Map 插入序第一条。
 * 密集翻译轨（相邻行差 < 容差）下命中即 break 会配错行。
 */
const line = (time: number, text = 'main'): LyricLine => ({ time, text });

describe('mergeTranslation 取容差内最近的译文', () => {
  it('主行 10:00.090 在 10:00.000 与 10:00.100 两条译文里选 10:00.100', () => {
    const tlyric = '[10:00.000]早的译文\n[10:00.100]近的译文';
    const merged = mergeTranslation([line(600.09)], tlyric);
    expect(merged[0].tr).toBe('近的译文');
  });

  it('精确命中优先于容差内其它候选', () => {
    const tlyric = '[00:10.000]容差内\n[00:10.020]精确';
    const merged = mergeTranslation([line(10.02)], tlyric);
    expect(merged[0].tr).toBe('精确');
  });

  it('无容差内候选时保持原行不变', () => {
    const merged = mergeTranslation([line(10)], '[20.000]很远');
    expect(merged[0].tr).toBeUndefined();
  });

  it('与 mergeRomanization 同语义：罗马音也取最近候选', () => {
    const roma = '[10:00.000]roma early\n[10:00.100]roma near';
    const merged = mergeRomanization([line(600.09)], roma);
    expect(merged[0].roma).toBe('roma near');
  });
});
