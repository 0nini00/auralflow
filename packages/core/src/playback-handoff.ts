import type { MusicInfo } from './sources';

export const PLAYBACK_HANDOFF_FILE = 'playback-session.json';
export const PLAYBACK_HANDOFF_MAX_CHARS = 1024 * 1024;
export interface PlaybackHandoff {
  version: 1;
  device: string;
  savedAt: number;
  queue: MusicInfo[];
  currentIndex: number;
  position: number;
}
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('播放接续数据格式无效');
  return value as Record<string, unknown>;
}
function text(value: unknown, max = 500): string {
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u001f]/u.test(value)) throw new Error('播放接续文字无效');
  return value;
}
function number(value: unknown, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > max) throw new Error('播放接续数值无效');
  return value;
}
function portableSong(value: unknown): MusicInfo {
  const item = object(value);
  if (!['wy', 'tx'].includes(String(item.source)) || item.isLocal || item.wyCloud) {
    throw new Error('接续仅支持网易云和 QQ 在线歌曲；本地文件及账号云盘请从队列移出后再上传');
  }
  const id = text(item.id, 128);
  if (!id || !/^[\w-]+$/.test(id)) throw new Error('播放接续歌曲 ID 无效');
  const song: MusicInfo = { id, source: item.source as 'wy' | 'tx', name: text(item.name),
    singer: text(item.singer), albumName: text(item.albumName ?? '') };
  if (item.interval !== undefined) song.interval = number(item.interval, 86400);
  if (item.gateway !== undefined) {
    const meta = object(item.gateway);
    const fields: Record<string, string> = {};
    for (const key of ['source', 'trackId', 'lyricId', 'picId']) {
      if (meta[key] !== undefined) {
        const value = text(meta[key], 128);
        if (!/^[\w-]+$/.test(value)) throw new Error('接续平台元数据无效');
        fields[key] = value;
      }
    }
    if (!fields.source || !fields.trackId) throw new Error('接续平台元数据不完整');
    song.gateway = { source: fields.source, trackId: fields.trackId, lyricId: fields.lyricId, picId: fields.picId };
  }
  if (item.txMeta !== undefined && song.source === 'tx') {
    const meta = object(item.txMeta);
    song.txMeta = {};
    for (const key of ['strMediaMid', 'albumMid', 'songId'] as const) {
      if (meta[key] !== undefined) {
        const idValue = text(meta[key], 128);
        if (!/^[\w-]+$/.test(idValue)) throw new Error('QQ 接续元数据无效');
        song.txMeta[key] = idValue;
      }
    }
  }
  // 不传临时音频 URL、歌词、设备路径、账号或凭证，接收端重新解析播放。
  return song;
}
export function parsePlaybackHandoff(value: unknown): PlaybackHandoff {
  const data = object(value);
  if (data.version !== 1) throw new Error('不支持的播放接续版本');
  if (!Array.isArray(data.queue) || !data.queue.length || data.queue.length > 1000) throw new Error('接续队列需包含 1–1000 首歌曲');
  const currentIndex = number(data.currentIndex, data.queue.length - 1);
  if (!Number.isInteger(currentIndex)) throw new Error('播放接续位置无效');
  const queue = data.queue.map(portableSong);
  const position = number(data.position, 86400);
  const duration = queue[currentIndex].interval;
  if (duration && position > duration) throw new Error('接续进度超过歌曲时长');
  return { version: 1, device: text(data.device, 80), savedAt: number(data.savedAt, Number.MAX_SAFE_INTEGER),
    queue, currentIndex, position };
}
export function readPlaybackHandoff(text: string): PlaybackHandoff {
  if (text.length > PLAYBACK_HANDOFF_MAX_CHARS) throw new Error('播放接续文件过大');
  return parsePlaybackHandoff(JSON.parse(text));
}

/** 上传与读取共用大小契约，超限时在网络写入前失败。 */
export function serializePlaybackHandoff(value: unknown): string {
  const text = JSON.stringify(parsePlaybackHandoff(value));
  if (text.length > PLAYBACK_HANDOFF_MAX_CHARS) throw new Error('播放接续文件过大');
  return text;
}
