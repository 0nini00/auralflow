import { normalizeRubyLine, type LyricRubySegment } from './annotations';
export type { LyricRubySegment } from './annotations';
export { normalizeRubyLine };

export interface LyricWord {
  text: string;
  /** 仅来源明确标记的读音，不自动生成。 */
  reading?: string;
  ruby?: LyricRubySegment[];
  /** 绝对开始时间（秒） */
  start: number;
  /** 持续时长（秒） */
  dur: number;
}

export interface LyricLine {
  time: number;
  text: string;
  /** 逐字歌词：单词级时间戳；存在时启用卡拉OK 渲染 */
  words?: LyricWord[];
  /** 译文行 */
  tr?: string;
  /** 独立罗马音轨按时间对齐后的行。 */
  roma?: string;
  /** 完整有序注音片段，连接 text 等于本行 text。 */
  ruby?: LyricRubySegment[];
}

export interface LyricResponse {
  lines: LyricLine[];
  error?: string;
}

export type LyricSourceType = 'lrc' | 'enhanced-lrc' | 'yrc' | 'qrc' | 'krc' | 'vtt';

export interface RawLyricSource {
  type?: LyricSourceType | 'auto';
  content: string;
  translation?: string;
}

// 分钟位放宽到 3 位：eapi 富文本归一化会产出长音频（播客/合集）的 `[100:30.000]`，
// 旧正则 `\d{1,2}` 会把整行静默丢弃。三处正则必须一致，否则归一化产出仍会被另一处拒收。
const LRC_TIME_REGEX = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
const LRC_SINGLE_TIME_REGEX = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/;
const ANGLE_TIME_REGEX = /<(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?>/g;
const OFFSET_REGEX = /\[offset:([+-]?\d+)\]/i;
const METADATA_REGEX = /^\[(?:ti|ar|al|by|offset|length|tool|re):/i;
/**
 * 网易云 eapi 歌词把「作词 : 郑润泽」这类元信息单独写成富文本 JSON 行
 * (`{"t":0,"c":[{"tx":"作词: "},{"tx":"林夕"}]}`),标准 `[mm:ss]` 时间戳解析会
 * 整行丢弃 —— 于是作词/作曲/编曲/出品整批消失。tx 源返回的是标准 LRC,所以只有它完整。
 * 这里在进入各解析分支前把它归一成标准 `[mm:ss.mmm]` 行。
 */
const NETEASE_RICH_LINE_PREFIX = /^\s*\{\s*"t"\s*:/;

function parseTimestamp(minute: string, second: string, fraction = '0'): number {
  const milliseconds = Number.parseInt(fraction.padEnd(3, '0').slice(0, 3), 10);
  return Number.parseInt(minute, 10) * 60 + Number.parseInt(second, 10) + milliseconds / 1000;
}

function sortLines(lines: LyricLine[]): LyricLine[] {
  return lines.map(normalizeRubyLine).sort((a, b) => a.time - b.time);
}

function stripInlineTimeTags(value: string): string {
  return value.replace(LRC_TIME_REGEX, '').replace(ANGLE_TIME_REGEX, '');
}

/** 解析一条 eapi 富文本行;非该格式或非法 JSON 返回 null。 */
function parseNeteaseRichLine(line: string): { text: string; ms: number } | null {
  if (!NETEASE_RICH_LINE_PREFIX.test(line)) return null;
  try {
    const parsed = JSON.parse(line) as { t?: unknown; c?: unknown };
    if (!Array.isArray(parsed.c)) return null;
    const text = parsed.c
      .map((segment) => (segment && typeof segment === 'object' && typeof (segment as { tx?: unknown }).tx === 'string'
        ? (segment as { tx: string }).tx
        : ''))
      .join('')
      .trim();
    if (!text) return null;
    // t 是毫秒;非有限数字按 0 处理(与其它轨的兜底口径一致)
    const ms = typeof parsed.t === 'number' && Number.isFinite(parsed.t) ? Math.max(0, Math.round(parsed.t)) : 0;
    return { text, ms };
  } catch {
    // 不是合法 JSON(或截断)时按普通行处理,交给后面的分支
    return null;
  }
}

/** 把单行的 eapi 富文本 JSON 还原成 `[mm:ss.mmm]文本`;非该格式原样返回。 */
function normalizeNeteaseRichLine(line: string): string {
  const rich = parseNeteaseRichLine(line);
  if (rich === null) return line;
  // 全程整数运算:先按浮点算秒再乘回 1000,遇到 1999.9995ms 这类值会得到
  // fraction=1000,拼出解析器认不出的 `[00:01.1000]`,那一行照样丢。
  const totalMs = rich.ms;
  // 分钟上限 999（约 16.6 小时）：脏数据的天文数字级 ms 不应产出解析器之外无人能读的时间戳。
  // 解析正则分钟位最多 3 位，截断是两者的一致约定，不是静默回退。
  const minutes = Math.min(999, Math.floor(totalMs / 60000));
  const secs = Math.floor((totalMs % 60000) / 1000);
  const fraction = totalMs % 1000;
  const stamp = `${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(fraction).padStart(3, '0')}`;
  return `[${stamp}]${rich.text}`;
}

/**
 * 归一化整份歌词:逐行把 eapi 富文本 JSON 行转成标准 LRC 行。
 * 无富文本行时原样返回,避免无谓的字符串重建。
 */
function normalizeNeteaseRichLyric(content: string): string {
  if (!content.includes('{"t"') && !content.includes('{ "t"')) return content;
  return content
    .split(/\r?\n/)
    .map((line) => normalizeNeteaseRichLine(line))
    .join('\n');
}

export function normalizeLyricTextForCompare(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s"'`“”‘’.,，。!?！？;；:：、~～…·\-—_()[\]{}<>《》【】（）]/g, '');
}

export function isSameLyricText(a: string, b: string): boolean {
  const left = normalizeLyricTextForCompare(a);
  const right = normalizeLyricTextForCompare(b);
  return left.length > 0 && left === right;
}

export function parseLrc(input: string): LyricLine[] {
  const lrc = normalizeNeteaseRichLyric(input);
  const result: LyricLine[] = [];
  const offsetMatch = lrc.match(OFFSET_REGEX);
  const offsetSeconds = offsetMatch ? Number(offsetMatch[1]) / 1000 : 0;

  for (const rawLine of lrc.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || METADATA_REGEX.test(line)) continue;

    const text = stripInlineTimeTags(line).replace(OFFSET_REGEX, '').trim();
    if (!text) continue;
    let match: RegExpExecArray | null;
    LRC_TIME_REGEX.lastIndex = 0;
    while ((match = LRC_TIME_REGEX.exec(line)) !== null) {
      const time = Math.max(0, parseTimestamp(match[1], match[2], match[3]) + offsetSeconds);
      result.push({ time, text });
    }
  }

  return sortLines(result);
}

function parseEnhancedLine(line: string, offsetSeconds: number): LyricLine[] {
  const tagMatches = [...line.matchAll(LRC_TIME_REGEX)];
  if (tagMatches.length === 0) return [];

  const firstTag = tagMatches[0];
  const lineTime = Math.max(0, parseTimestamp(firstTag[1], firstTag[2], firstTag[3]) + offsetSeconds);
  const body = line.slice((firstTag.index ?? 0) + firstTag[0].length);
  const wordTags = [...body.matchAll(ANGLE_TIME_REGEX)];
  if (wordTags.length === 0) {
    const text = stripInlineTimeTags(body).trim();
    if (!text) return [];
    return tagMatches.map((match) => ({
      time: Math.max(0, parseTimestamp(match[1], match[2], match[3]) + offsetSeconds),
      text,
    }));
  }

  const words: LyricWord[] = [];
  let text = '';
  for (let index = 0; index < wordTags.length; index += 1) {
    const current = wordTags[index];
    const next = wordTags[index + 1];
    const start = Math.max(0, parseTimestamp(current[1], current[2], current[3]) + offsetSeconds);
    const contentStart = (current.index ?? 0) + current[0].length;
    const contentEnd = next?.index ?? body.length;
    const wordText = body.slice(contentStart, contentEnd).replace(ANGLE_TIME_REGEX, '');
    if (!wordText) continue;
    const nextStart = next ? Math.max(0, parseTimestamp(next[1], next[2], next[3]) + offsetSeconds) : start + 0.4;
    words.push({ text: wordText, start, dur: Math.max(0.05, nextStart - start) });
    text += wordText;
  }

  return [{ time: lineTime, text: text.trim(), words: words.length ? words : undefined }];
}

export function parseEnhancedLrc(input: string): LyricLine[] {
  const lrc = normalizeNeteaseRichLyric(input);
  const result: LyricLine[] = [];
  const offsetMatch = lrc.match(OFFSET_REGEX);
  const offsetSeconds = offsetMatch ? Number(offsetMatch[1]) / 1000 : 0;

  for (const rawLine of lrc.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || METADATA_REGEX.test(line)) continue;
    result.push(...parseEnhancedLine(line, offsetSeconds));
  }

  return sortLines(result);
}

const KRC_KEY = [0x40, 0x47, 0x61, 0x77, 0x5e, 0x32, 0x74, 0x47, 0x51, 0x76, 0x31, 0x32, 0x31, 0x65, 0x5b, 0x0a];
/** ms-word 格式行标记（`[绝对毫秒,时长]`），用于识别已解密的 krc/qrc 明文 */
const MS_WORD_LINE_RE = /^\[\d+,\d+\]/m;
/** krc 逐字标记 `<开始,时长[,...]>` */
const MS_WORD_KRC_TAG_RE = /<\d+,\d+(?:,\d+)?>/;

const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function decodeBase64ToBytes(input: string): Uint8Array {
  const clean = input.replace(/[^A-Za-z0-9+/=]/g, '');
  if (!clean.length) return new Uint8Array(0);
  const lookup = new Int32Array(256).fill(-1);
  for (let i = 0; i < BASE64_CHARS.length; i += 1) lookup[BASE64_CHARS.charCodeAt(i)] = i;
  lookup[61] = 0; // '='
  const length = clean.length;
  const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  const outLength = (length >> 2) * 3 - padding;
  const bytes = new Uint8Array(outLength);
  let index = 0;
  for (let i = 0; i < length; i += 4) {
    const c0 = lookup[clean.charCodeAt(i)];
    const c1 = lookup[clean.charCodeAt(i + 1)];
    const c2 = lookup[clean.charCodeAt(i + 2)];
    const c3 = lookup[clean.charCodeAt(i + 3)];
    if (c0 < 0 || c1 < 0 || c2 < 0 || c3 < 0) break;
    const triplet = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    if (index < outLength) bytes[index++] = (triplet >> 16) & 0xff;
    if (index < outLength) bytes[index++] = (triplet >> 8) & 0xff;
    if (index < outLength) bytes[index++] = triplet & 0xff;
  }
  return bytes;
}

function utf8Decode(bytes: Uint8Array): string {
  // 纯 JS UTF-8 解码，避免依赖 Hermes/RN 不确定的 TextDecoder。
  // krc 密文里可能混入坏字节：非法序列沿用截断序列的降级策略（保留原字节），
  // 绝不抛错——一首歌词不应因单个坏字节整首解析失败。
  let out = '';
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i];
    let codePoint: number;
    let extra: number;
    if (b0 < 0x80) {
      codePoint = b0;
      extra = 0;
    } else if (b0 >= 0xc2 && (b0 & 0xe0) === 0xc0) {
      // 起始字节下限 C2：C0/C1 只能编码 overlong 序列，按非法处理。
      codePoint = b0 & 0x1f;
      extra = 1;
    } else if ((b0 & 0xf0) === 0xe0) {
      codePoint = b0 & 0x0f;
      extra = 2;
    } else if ((b0 & 0xf8) === 0xf0) {
      codePoint = b0 & 0x07;
      extra = 3;
    } else {
      // F8-FF 与 C0/C1 等非法起始字节：逐字节降级，与截断序列同一策略。
      out += String.fromCharCode(b0);
      i += 1;
      continue;
    }
    if (i + extra >= bytes.length) {
      out += String.fromCharCode(b0);
      i += 1;
      continue;
    }
    let invalid = false;
    for (let j = 1; j <= extra; j += 1) {
      const byte = bytes[i + j];
      // 续字节必须是 10xxxxxx；不查前缀会把 ASCII 字节错并进码点（如 `41 E6 41 42` 产出错字）。
      if ((byte & 0xc0) !== 0x80) {
        invalid = true;
        break;
      }
      codePoint = (codePoint << 6) | (byte & 0x3f);
    }
    // 代理区（UTF-8 不允许，对应 CESU-8 孤立代理）、超出 U+10FFFF、以及 overlong 编码
    // （用多于必要的字节编码小码点，如 `E0 80 80` 编码 U+0000）按非法处理。
    // overlong 不能只靠起始字节下限 C2 拦：那只覆盖 2 字节形式，3/4 字节形式要靠码点下界。
    const minCodePoint = extra === 1 ? 0x80 : extra === 2 ? 0x800 : 0x10000;
    if (
      invalid
      || codePoint < minCodePoint
      || (codePoint >= 0xd800 && codePoint <= 0xdfff)
      || codePoint > 0x10ffff
    ) {
      out += String.fromCharCode(b0);
      i += 1;
      continue;
    }
    out += String.fromCodePoint(codePoint);
    i += extra + 1;
  }
  return out;
}

/** 从原始 krc 字节解码出明文歌词脚本（krc 魔数头 + 小端长度 + base64 + 异或 key + UTF-8）。 */
function krcDecodeBytes(fileBytes: Uint8Array): string {
  const hasMagic = fileBytes[0] === 0x6b && fileBytes[1] === 0x72 && fileBytes[2] === 0x63;
  const bodyStart = hasMagic ? 8 : 0; // 跳过 4 字节魔数 + 4 字节小端长度
  let b64 = '';
  for (let i = bodyStart; i < fileBytes.length; i += 1) {
    const code = fileBytes[i];
    const isB64Char =
      (code >= 0x41 && code <= 0x5a) ||
      (code >= 0x61 && code <= 0x7a) ||
      (code >= 0x30 && code <= 0x39) ||
      code === 0x2b ||
      code === 0x2f ||
      code === 0x3d;
    if (isB64Char) b64 += String.fromCharCode(code);
  }
  if (!b64) return '';
  const decoded = decodeBase64ToBytes(b64);
  if (!decoded.length) return '';
  const plainBytes = new Uint8Array(decoded.length);
  for (let i = 0; i < decoded.length; i += 1) plainBytes[i] = decoded[i] ^ KRC_KEY[i % KRC_KEY.length];
  return utf8Decode(plainBytes);
}

/** 兼容 Hermes / RN：输入可能已是明文，也可能仍是 krc 密文（二进制串或 base64 串）。 */
function decodeKrc(content: string): string {
  if (MS_WORD_LINE_RE.test(content) || MS_WORD_KRC_TAG_RE.test(content)) return content;
  const toBytes = (text: string): Uint8Array => {
    const bytes = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i += 1) bytes[i] = text.charCodeAt(i) & 0xff;
    return bytes;
  };
  const direct = krcDecodeBytes(toBytes(content));
  if (direct && MS_WORD_LINE_RE.test(direct) && MS_WORD_KRC_TAG_RE.test(direct)) return direct;
  const asBytes = decodeBase64ToBytes(content);
  if (asBytes.length) {
    const viaB64 = krcDecodeBytes(asBytes);
    if (viaB64 && MS_WORD_LINE_RE.test(viaB64) && MS_WORD_KRC_TAG_RE.test(viaB64)) return viaB64;
  }
  return content;
}

function parseMsWordFormat(content: string, tagRegex: RegExp): LyricLine[] {
  const result: LyricLine[] = [];
  const lineTimeRe = /^\[(\d+),(\d+)\](.*)/;
  const offsetMatch = content.match(OFFSET_REGEX);
  const offsetSeconds = offsetMatch ? Number(offsetMatch[1]) / 1000 : 0;

  for (const raw of content.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    // 逐字轨(yrc)里元信息行同样是富文本 JSON,且没有逐字标签:
    // 直接按行级时间收下,否则作词/作曲/编曲会随整行一起被丢弃。
    const rich = parseNeteaseRichLine(line);
    if (rich !== null) {
      result.push({ time: Math.max(0, rich.ms / 1000 + offsetSeconds), text: rich.text });
      continue;
    }
    if (line.startsWith('{"')) continue;
    const lineMatch = lineTimeRe.exec(line);
    if (!lineMatch) continue;

    const lineStartMs = Number.parseInt(lineMatch[1], 10);
    const body = lineMatch[3];
    const marks: Array<{ start: number; dur: number; tagStart: number; begin: number }> = [];
    let match: RegExpExecArray | null;
    tagRegex.lastIndex = 0;
    while ((match = tagRegex.exec(body)) !== null) {
      marks.push({
        start: Math.max(0, Number.parseInt(match[1], 10) / 1000 + offsetSeconds),
        dur: Number.parseInt(match[2], 10) / 1000,
        tagStart: match.index,
        begin: match.index + match[0].length,
      });
    }

    const words: LyricWord[] = [];
    let text = '';
    for (let index = 0; index < marks.length; index += 1) {
      const end = marks[index + 1]?.tagStart ?? body.length;
      const wordText = body.slice(marks[index].begin, end).replace(tagRegex, '');
      if (!wordText) continue;
      words.push({ text: wordText, start: marks[index].start, dur: marks[index].dur });
      text += wordText;
    }

    const lineText = text.trim();
    if (!lineText && words.length === 0) continue;
    result.push({
      time: Math.max(0, lineStartMs / 1000 + offsetSeconds),
      text: lineText,
      words: words.length > 0 ? words : undefined,
    });
  }

  return sortLines(result);
}

export function parseYrc(yrc: string): LyricLine[] {
  // 刻意用与 parseQrc 相同的宽容正则（第三参可有可无）：detectLyricSourceType 对
  // 两参/三参括号标记都判成 'yrc'，qrc 明文经 auto 路径也会走到这里——
  // 若这里只认三参，qrc 整首会一行都解析不出来、静默变成「没有歌词」。
  return parseMsWordFormat(yrc, /\((\d+),(\d+)(?:,\d+)?\)/g);
}

export function parseQrc(qrc: string): LyricLine[] {
  return parseMsWordFormat(qrc, /\((\d+),(\d+)(?:,\d+)?\)/g);
}

export function parseKrc(krc: string): LyricLine[] {
  const plaintext = decodeKrc(krc);
  return parseMsWordFormat(plaintext, /<(\d+),(\d+)(?:,\d+)?>/g);
}

function parseVttTimestamp(value: string): number {
  const parts = value.trim().split(':').map(Number);
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return Number(value) || 0;
}

export function parseVtt(vtt: string): LyricLine[] {
  const normalized = vtt.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').trim();
  const result: LyricLine[] = [];
  const timingRe = /^((?:\d{2}:)?\d{2}:\d{2}\.\d{3})\s*-->\s*((?:\d{2}:)?\d{2}:\d{2}\.\d{3})(?:\s+.*)?$/;

  for (const block of normalized.split(/\n{2,}/)) {
    const lines = block.split('\n').map((line) => line.trim()).filter(Boolean);
    if (lines[0]?.toUpperCase() === 'WEBVTT') continue;
    const timingIndex = lines.findIndex((line) => timingRe.test(line));
    if (timingIndex < 0) continue;
    const timing = timingRe.exec(lines[timingIndex]);
    if (!timing) continue;
    const text = lines.slice(timingIndex + 1).join(' ').replace(/<(?!\/?(?:ruby|rt|rb|rp)(?:\s|>))[^>]+>/gi, '').trim();
    if (!text) continue;
    result.push({ time: parseVttTimestamp(timing[1]), text });
  }

  return sortLines(result);
}

export function detectLyricSourceType(content: string): LyricSourceType {
  const trimmed = content.trimStart();
  if (/^WEBVTT/i.test(trimmed)) return 'vtt';
  if (/^\[\d+,\d+\]/m.test(trimmed)) {
    if (/<\d+,\d+(?:,\d+)?>/.test(trimmed)) return 'krc';
    if (/\(\d+,\d+(?:,\d+)?\)/.test(trimmed)) return 'yrc';
  }
  if (ANGLE_TIME_REGEX.test(trimmed)) {
    ANGLE_TIME_REGEX.lastIndex = 0;
    return 'enhanced-lrc';
  }
  ANGLE_TIME_REGEX.lastIndex = 0;
  // 明文 lrc 都会有 `[mm:ss]` 时间戳；若完全没有，则可能是 krc 密文，尝试解码后判型。
  if (!LRC_SINGLE_TIME_REGEX.test(trimmed)) {
    const decoded = decodeKrc(content);
    if (decoded !== content && MS_WORD_LINE_RE.test(decoded) && MS_WORD_KRC_TAG_RE.test(decoded)) {
      return 'krc';
    }
  }
  return 'lrc';
}

export function parseLyricSource(source: RawLyricSource): LyricLine[] {
  if (!source.content.trim()) return [];
  const type = source.type && source.type !== 'auto' ? source.type : detectLyricSourceType(source.content);
  switch (type) {
    case 'enhanced-lrc':
      return parseEnhancedLrc(source.content);
    case 'yrc':
      return parseYrc(source.content);
    case 'qrc':
      return parseQrc(source.content);
    case 'krc':
      return parseKrc(source.content);
    case 'vtt':
      return parseVtt(source.content);
    case 'lrc':
    default:
      return parseLrc(source.content);
  }
}

/** 按毫秒取整的时间 key 与容差。 */
const STRICT_LINE_TIME_TOLERANCE_MS = 150;

/**
 * 取 Map 中距 key 最近且在容差内的条目。
 * 必须遍历全表取最近：密集翻译轨（相邻行差 < 容差）下，命中即 break 会取到
 * Map 插入序第一条而配错行。mergeTranslation 与 mergeRomanization 共用此语义。
 */
function nearestToleranceEntry(trMap: Map<number, string>, key: number): string | undefined {
  let nearest: string | undefined;
  let distance = STRICT_LINE_TIME_TOLERANCE_MS + 1;
  for (const [candidateKey, value] of trMap) {
    const drift = Math.abs(candidateKey - key);
    if (drift <= STRICT_LINE_TIME_TOLERANCE_MS && drift < distance) {
      nearest = value;
      distance = drift;
    }
  }
  return nearest;
}

export function mergeTranslation(lines: LyricLine[], tlyric?: string): LyricLine[] {
  if (!tlyric) return lines;
  const trMap = new Map<number, string>();
  for (const raw of tlyric.split(/\r?\n/)) {
    const match = LRC_SINGLE_TIME_REGEX.exec(raw);
    if (!match) continue;
    const text = raw.replace(LRC_SINGLE_TIME_REGEX, '').trim();
    if (!text) continue;
    trMap.set(Math.round(parseTimestamp(match[1], match[2], match[3]) * 1000), text);
  }
  if (trMap.size === 0) return lines;

  return lines.map((line) => {
    const key = Math.round(line.time * 1000);
    const tr = trMap.get(key) ?? nearestToleranceEntry(trMap, key);
    return tr && !isSameLyricText(line.text, tr) ? { ...line, tr } : line;
  });
}

/** 仅合并独立罗马音轨；不从原文的同时间多行推断读音。 */
export function mergeRomanization(lines: LyricLine[], romaLyric?: string): LyricLine[] {
  if (!romaLyric?.trim()) return lines;
  const readings = parseLyricSource({ type: 'auto', content: romaLyric });
  const readingMap = new Map<number, string>();
  for (const reading of readings) {
    // 同时间戳重复行保持「先出现者胜」：原实现用严格小于比较距离，第一条不会被后来者顶掉。
    // Map 构造会对重复 key 后者覆盖前者，所以这里显式跳过已存在的 key。
    const key = Math.round(reading.time * 1000);
    if (!readingMap.has(key)) readingMap.set(key, reading.text);
  }
  return lines.map(line => {
    const nearest = nearestToleranceEntry(readingMap, Math.round(line.time * 1000));
    return nearest ? { ...line, roma: nearest } : line;
  });
}
