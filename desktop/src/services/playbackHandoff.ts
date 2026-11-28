import { parsePlaybackHandoff, type PlaybackHandoff } from '@lx/core';
import { usePlayerStore } from '@/stores/playerStore';
import { applyPlaybackSession } from '@/stores/playerPersistence';

export function capturePlaybackHandoff(): PlaybackHandoff {
  const state = usePlayerStore.getState();
  const current = state.queue[state.currentIndex];
  if (!current || !state.current || state.status === 'loading') {
    throw new Error('当前歌曲尚未就绪，请稍后再上传');
  }
  // 自动换源可能只更新实际发声曲目；快照的当前槽位必须携带该版本及其进度。
  const queue = state.queue.map((song, index) => index === state.currentIndex ? state.current! : song);
  return parsePlaybackHandoff({ version: 1, device: 'Windows', savedAt: Date.now(), queue,
    currentIndex: state.currentIndex, position: state.progress });
}

export function restorePlaybackHandoff(value: PlaybackHandoff): void {
  const session = parsePlaybackHandoff(value);
  const previous = usePlayerStore.getState();
  previous.clearQueue();
  usePlayerStore.setState({ fmMode: false, fmHistory: [] });
  applyPlaybackSession({ music: session.queue[session.currentIndex], queue: session.queue,
    currentIndex: session.currentIndex, progress: session.position, duration: session.queue[session.currentIndex].interval ?? 0,
    repeatMode: previous.repeatMode, isShuffle: previous.isShuffle, playbackRate: previous.playbackRate, savedAt: session.savedAt }, usePlayerStore.setState);
}
