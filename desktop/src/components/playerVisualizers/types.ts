import type { MusicInfo, PlaybackProgressClock } from '@lx/core';
import type { LyricLine } from '@/services/lyricsService';

export interface PlayerVisualizerProps {
  currentTrack: MusicInfo | null;
  coverUrl: string;
  lyrics: LyricLine[];
  currentLyricIndex: number;
  currentTime: number;
  duration: number;
  progressPercent: number;
  isPlaying: boolean;
  showTranslation: boolean;
  showRomanization?: boolean;
  showRuby?: boolean;
  layoutKey: string;
  playbackClock?: PlaybackProgressClock;
  lyricOffsetSeconds?: number;
  /** 点击歌词行跳转到该句时间点（秒，歌词轴时间） */
  onSeek?: (lineTimeSeconds: number) => void;
}
