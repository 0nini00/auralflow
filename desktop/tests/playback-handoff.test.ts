import { beforeEach, expect, it, vi } from 'vitest';
const deps = vi.hoisted(() => ({ state: {} as any, setState: vi.fn(), apply: vi.fn() }));
vi.mock('@/stores/playerStore', () => ({ usePlayerStore: { getState: () => deps.state, setState: deps.setState } }));
vi.mock('@/stores/playerPersistence', () => ({ applyPlaybackSession: deps.apply }));
import { capturePlaybackHandoff, restorePlaybackHandoff } from '../src/services/playbackHandoff';
const song = { id: 'a', source: 'wy', name: 'A', singer: 'S', albumName: '', interval: 180 };
beforeEach(() => {
  vi.clearAllMocks();
  deps.state = { queue: [song], current: song, currentIndex: 0, progress: 33, status: 'paused',
    repeatMode: 'all', isShuffle: false, playbackRate: 1, clearQueue: vi.fn() };
});
it('上传只快照队列，不调用播放动作；加载中拒绝错位进度', () => {
  expect(capturePlaybackHandoff().position).toBe(33);
  expect(deps.state.clearQueue).not.toHaveBeenCalled();
  deps.state.status = 'loading';
  expect(capturePlaybackHandoff).toThrow('尚未就绪');
});
it('确认接续后停止旧队列并复用暂停恢复路径，保留本机模式', () => {
  const value = capturePlaybackHandoff();
  restorePlaybackHandoff(value);
  expect(deps.state.clearQueue).toHaveBeenCalledOnce();
  expect(deps.apply).toHaveBeenCalledWith(expect.objectContaining({ progress: 33, queue: [song], repeatMode: 'all' }), deps.setState);
  expect(deps.setState).toHaveBeenCalledWith({ fmMode: false, fmHistory: [] });
});
it('无效接续在停止本机播放前失败', () => {
  expect(() => restorePlaybackHandoff({ ...capturePlaybackHandoff(), position: -1 })).toThrow();
  expect(deps.state.clearQueue).not.toHaveBeenCalled();
});
it('稳定跨源播放上传实际版本，不改变原队列', () => {
  deps.state.current = { ...song, id: 'qqmid', source: 'tx', txMeta: { strMediaMid: 'media' } };
  const snapshot = capturePlaybackHandoff();
  expect(snapshot.queue[0].source).toBe('tx');
  expect(snapshot.queue[0].txMeta?.strMediaMid).toBe('media');
  expect(deps.state.queue[0].source).toBe('wy');
});
