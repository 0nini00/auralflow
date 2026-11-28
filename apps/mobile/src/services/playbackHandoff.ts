import { parsePlaybackHandoff, type PlaybackHandoff } from '@lx/core';
import { usePlayerStore } from '@/stores/playerStore';
import { savePlaybackSnapshot } from './playbackSnapshot';

export function capturePlaybackHandoff(): PlaybackHandoff {
  const state = usePlayerStore.getState();
  const current = state.queue[state.currentIndex];
  if (!current || !state.currentSong || state.loading) {
    throw new Error('当前歌曲尚未就绪，请稍后再上传');
  }
  const queue = state.queue.map((song, index) => index === state.currentIndex ? state.currentSong! : song);
  return parsePlaybackHandoff({ version: 1, device: 'Android', savedAt: Date.now(), queue,
    currentIndex: state.currentIndex, position: state.position });
}

export async function restorePlaybackHandoff(value: PlaybackHandoff): Promise<void> {
  const session = parsePlaybackHandoff(value);
  const clearing = usePlayerStore.getState().clearQueue();
  const clearedQueue = usePlayerStore.getState().queue;
  await clearing;
  if (usePlayerStore.getState().queue !== clearedQueue || usePlayerStore.getState().currentSong !== null) {
    throw new Error('播放队列已变化，未覆盖新的播放操作，请重新读取接续');
  }
  usePlayerStore.setState({ queue: session.queue, currentIndex: session.currentIndex,
    currentSong: session.queue[session.currentIndex], position: session.position,
    duration: session.queue[session.currentIndex].interval ?? 0, currentUrl: null, isPlaying: false,
    playbackContext: { type: 'queue' }, shuffleHistory: [], playedIndices: [], pinnedNextSong: null });
  await savePlaybackSnapshot();
}
