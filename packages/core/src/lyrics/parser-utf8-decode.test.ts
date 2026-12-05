import { describe, expect, it } from 'vitest';
import { parseKrc } from './parser';

/**
 * krc 密文里混入坏字节不应产出错字或孤立代理，也不应让整首歌词解析失败：
 * utf8Decode 按标准 UTF-8 校验（续字节 10xxxxxx、禁代理区/超范围/overlong），
 * 非法序列沿用既有「截断序列逐字节降级」策略（保留原字节），绝不抛错。
 * 通过 parseKrc 的密文路径触发 utf8Decode：明文字节 XOR KRC_KEY 后 base64 编码，
 * 坏字节直接以原始字节注入，不经过字符串编码。
 */
const KRC_KEY = [0x40, 0x47, 0x61, 0x77, 0x5e, 0x32, 0x74, 0x47, 0x51, 0x76, 0x31, 0x32, 0x31, 0x65, 0x5b, 0x0a];

const ascii = (text: string): number[] => Array.from(text, (ch) => ch.charCodeAt(0));

function parseKrcBytes(plainBytes: number[]) {
  const xored = plainBytes.map((byte, i) => byte ^ KRC_KEY[i % KRC_KEY.length]);
  return parseKrc(Buffer.from(xored).toString('base64'));
}

describe('utf8Decode 续字节与代理区校验', () => {
  it('ASCII 混入坏多字节序列不再产出错字（41 E6 41 42 不含 恂）', () => {
    // 旧实现把 E6 后面的 ASCII 'A'（0x41）错当续字节并进三字节序列，产出 U+6042（恂）。
    // 降级后 E6 保留原字节，A/B 正常解码，且不抛错。
    const lines = parseKrcBytes([...ascii('[0,1000]<0,500>A'), 0xe6, ...ascii('AB<2000,500>C')]);
    expect(lines).toHaveLength(1);
    expect(lines[0].text).not.toContain('恂');
    expect(lines[0].text).toContain('ABC');
  });

  it('孤立代理字节序列（ED A0 80）不产出 \ud800', () => {
    const lines = parseKrcBytes([...ascii('[0,1000]<0,500>'), 0xed, 0xa0, 0x80, ...ascii('X')]);
    expect(lines).toHaveLength(1);
    expect(lines[0].text).not.toContain('\ud800');
    // 降级保留原字节，后续正常字符不丢
    expect(lines[0].text).toContain('X');
  });

  it('overlong 编码（C0 80）与非法起始字节（F8-FF）按非法处理且不抛错', () => {
    const lines = parseKrcBytes([...ascii('[0,1000]<0,500>'), 0xc0, 0x80, 0xf8, ...ascii('Y')]);
    expect(lines).toHaveLength(1);
    // overlong 不产出 U+0000
    expect(lines[0].text).not.toContain('\0');
    expect(lines[0].text).toContain('Y');
  });

  it('合法 UTF-8 多字节文本经密文路径正常解码', () => {
    const body = '[0,1000]<0,500>你说的话';
    const lines = parseKrcBytes([...Buffer.from(body, 'utf8')]);
    expect(lines).toHaveLength(1);
    expect(lines[0].text).toBe('你说的话');
  });
});
