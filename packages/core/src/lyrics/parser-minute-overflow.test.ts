import { describe, expect, it } from 'vitest';
import { parseLyricSource } from './parser';

/**
 * eapi 富文本行的归一化会产出长音频（播客/合集）的 `[100:30.000]` 时间戳。
 * 此前解析正则分钟位是 `\d{1,2}`，归一化产出又被另一处拒收，整行被静默丢弃。
 * 断言行为：100 分钟以上的行必须能被 parseLrc / parseEnhancedLrc 完整解析出来。
 */
describe('富文本行分钟数超过两位', () => {
  it('100 分钟的富文本行归一化后能被 parseLrc 解析出来', () => {
    const lrc = [
      '{"t":6030000,"c":[{"tx":"第一百分钟"}]}',
      '{"t":6102000,"c":[{"tx":"第一百四十二分钟"}]}',
      '[00:05.000]普通行',
    ].join('\n');
    const lines = parseLyricSource({ type: 'lrc', content: lrc });
    expect(lines.map((line) => line.text)).toEqual(['普通行', '第一百分钟', '第一百四十二分钟']);
    expect(lines[1].time).toBeCloseTo(6030, 3);
    expect(lines[2].time).toBeCloseTo(6102, 3);
  });

  it('100 分钟的富文本行归一化后能被 parseEnhancedLrc 解析出来', () => {
    const lrc = [
      '{"t":6030000,"c":[{"tx":"长音频行"}]}',
      '[01:00.000]<01:00.000>字<01:02.000>级',
    ].join('\n');
    const lines = parseLyricSource({ type: 'enhanced-lrc', content: lrc });
    expect(lines.map((line) => line.text)).toEqual(['字级', '长音频行']);
    expect(lines[1].time).toBeCloseTo(6030, 3);
    expect(lines[0].words?.map((word) => word.text)).toEqual(['字', '级']);
  });

  it('标准 LRC 的三位分钟时间戳直接可解析，普通两位标签不受影响', () => {
    const lines = parseLyricSource({
      type: 'lrc',
      content: '[99:59.500]三位分钟\n[12:30]两位分钟',
    });
    expect(lines[0].time).toBeCloseTo(12 * 60 + 30, 3);
    expect(lines[1].time).toBeCloseTo(99 * 60 + 59.5, 3);
  });

  it('归一化的分钟数上限为 999，天文数字级 ms 不产出四位数分钟', () => {
    // 约 16.6 小时以上的脏数据（ms 溢出到 8 位数分钟）会被截断到 999 分钟，
    // 而不是产出解析器之外无人能读的时间戳。
    const lines = parseLyricSource({
      type: 'lrc',
      content: '{"t":720000000,"c":[{"tx":"脏数据"}]}',
    });
    expect(lines).toHaveLength(1);
    expect(lines[0].time).toBeCloseTo(999 * 60, 3);
  });
});
