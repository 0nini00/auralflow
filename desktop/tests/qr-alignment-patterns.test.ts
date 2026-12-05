import { describe, expect, it } from 'vitest';
import { createQrSvgDataUri } from '../src/services/qrCode';

/**
 * QR v5（37x37）的校正图形结构断言（未做真机扫码验证）。
 *
 * 读码后修正了审核结论：v5 位置集 {6,30} 的四个组合中，(6,6) 与左上 finder 重叠，
 * (6,30)/(30,6) 的 5x5 区域同样与左下/右上 finder 重叠——QR 规范规定与 finder
 * 重叠的校正图形不绘制（Nayuki qrcodegen 等参考实现对 v2–v6 也只画右下一处）。
 * timing pattern 行 y=6 / 列 x=6 只画 8..size-9，并不穿过 (6,30)/(30,6)。
 * 因此正确行为是恰好一处校正图形 (30,30)，而非三处。
 */
const SIZE = 37; // v5: 5*4 + 17

function decodeMatrix(text: string): boolean[][] {
  const uri = decodeURIComponent(text);
  const darkPath = uri.match(/fill="#111827" d="([^"]+)"/)![1];
  const matrix = Array.from({ length: SIZE }, () => Array<boolean>(SIZE).fill(false));
  const re = /M(\d+),(\d+)h1v1h-1z/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(darkPath)) !== null) {
    matrix[Number(match[2]) - 4][Number(match[1]) - 4] = true;
  }
  return matrix;
}

function isAlignmentCenterAt(matrix: boolean[][], cx: number, cy: number): boolean {
  // 5x5：中心与四角为暗，菱形环为亮
  for (let dy = -2; dy <= 2; dy += 1) {
    for (let dx = -2; dx <= 2; dx += 1) {
      const dark = Math.max(Math.abs(dx), Math.abs(dy)) !== 1;
      if (matrix[cy + dy][cx + dx] !== dark) return false;
    }
  }
  return true;
}

describe('QR 校正图形结构', () => {
  const matrix = decodeMatrix(createQrSvgDataUri('https://music.163.com/login?codekey=test-key'));

  it('唯一合法的校正图形出现在 (30,30)，与 finder 重叠的三处不画', () => {
    expect(isAlignmentCenterAt(matrix, 30, 30)).toBe(true);
    expect(isAlignmentCenterAt(matrix, 6, 30)).toBe(false);
    expect(isAlignmentCenterAt(matrix, 30, 6)).toBe(false);
    expect(isAlignmentCenterAt(matrix, 6, 6)).toBe(false);
  });

  it('三个 finder 本体完整：7x7 外环全暗、内部白圈与中心块保留', () => {
    for (const [fx, fy] of [[0, 0], [30, 0], [0, 30]] as const) {
      for (let i = 0; i <= 6; i += 1) {
        expect(matrix[fy][fx + i]).toBe(true);
        expect(matrix[fy + 6][fx + i]).toBe(true);
        expect(matrix[fy + i][fx]).toBe(true);
        expect(matrix[fy + i][fx + 6]).toBe(true);
      }
      expect(matrix[fy + 3][fx + 3]).toBe(true);
      expect(matrix[fy + 1][fx + 1]).toBe(false);
    }
  });

  it('timing pattern 在 y=6 / x=6 的 8..size-9 区间连续交替', () => {
    for (let i = 8; i < SIZE - 8; i += 1) {
      const dark = i % 2 === 0;
      expect(matrix[6][i]).toBe(dark);
      expect(matrix[i][6]).toBe(dark);
    }
  });
});
