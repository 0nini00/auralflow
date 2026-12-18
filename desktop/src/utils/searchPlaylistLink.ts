import { parsePlaylistLink, type ParsedPlaylistLink } from "@lx/core";

/**
 * 搜索框场景下的歌单链接识别：仅识别带有网易云 / QQ 音乐域名的完整分享链接，
 * 避免把纯数字歌名或年份（如 "1973"、"2002"）误判为歌单 ID。
 */
export function parseSearchPlaylistLink(raw: string): ParsedPlaylistLink | null {
  const text = raw.trim();
  if (!/(?:music\.163\.com|\.qq\.com)/i.test(text)) return null;
  return parsePlaylistLink(text);
}
