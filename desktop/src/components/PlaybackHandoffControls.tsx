import { useEffect, useRef } from 'react';
import { confirmAction } from './ui/ConfirmDialog';
export function PlaybackHandoffControls({ run, disabled }: {
  run: (label: string, action: () => Promise<void | string>) => Promise<void>; disabled: boolean;
}) {
  const lifetime = useRef(new AbortController());
  const pending = useRef(false);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, []);
  const runHandoff = async (label: string, action: (signal: AbortSignal) => Promise<void | string>) => {
    const signal = lifetime.current.signal;
    if (signal.aborted || pending.current || disabled) return;
    pending.current = true;
    try { await run(label, () => signal.aborted ? Promise.resolve() : action(signal)); }
    finally { pending.current = false; }
  };
  const upload = () => runHandoff('上传播放接续', async signal => {
    const { capturePlaybackHandoff } = await import('@/services/playbackHandoff');
    const { uploadPlaybackHandoff } = await import('@/services/webdavSyncService');
    if (signal.aborted) return;
    await uploadPlaybackHandoff(capturePlaybackHandoff());
    return '当前队列与进度已上传，可在另一台设备读取';
  });
  const download = () => runHandoff('读取播放接续', async signal => {
    const { downloadPlaybackHandoff } = await import('@/services/webdavSyncService');
    if (signal.aborted) return;
    const session = await downloadPlaybackHandoff();
    if (signal.aborted) return;
    const song = session.queue[session.currentIndex];
    const ok = await confirmAction({ title: '接续另一台设备', signal,
      message: `${session.device} · ${new Date(session.savedAt).toLocaleString()}\n${song.name} · ${Math.floor(session.position)} 秒\n共 ${session.queue.length} 首。确认后替换当前队列，保持暂停，点击播放继续。`, confirmLabel: '恢复队列' });
    if (!ok || signal.aborted) return '已取消接续';
    const { restorePlaybackHandoff } = await import('@/services/playbackHandoff');
    if (signal.aborted) return;
    restorePlaybackHandoff(session);
    return '队列与进度已恢复，点击播放继续';
  });
  return <div className="af-settings-action-group"><span className="af-settings-label">跨设备接着听</span>
    <p className="af-settings-hint">手动传递在线歌曲队列与进度，不上传音频。读取后先确认，保持暂停；本地文件与账号云盘暂不支持。</p>
    <div className="af-settings-input-group"><button className="af-settings-small-button" disabled={disabled} onClick={() => void upload()}>上传播放接续</button>
      <button className="af-settings-small-button" disabled={disabled} onClick={() => void download()}>读取播放接续</button></div></div>;
}
