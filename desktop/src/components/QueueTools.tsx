import { useId, useRef, useState } from 'react';
import { GripVertical, Trash2 } from 'lucide-react';
import { createPortal } from 'react-dom';
import type { MusicInfo } from '@lx/core';
import { usePlayerStore } from '@/stores/playerStore';
import { useDialogFocus } from '@/hooks/useDialogFocus';
import { confirmAction } from './ui/ConfirmDialog';
import { showToast } from './ui/Toast';

export function ClearQueueButton() {
  const queueLength = usePlayerStore(state => state.queue.length);
  const clearQueue = usePlayerStore(state => state.clearQueue);

  const handleClear = async () => {
    if (queueLength === 0) return;
    const confirmed = await confirmAction({
      title: '清空播放队列',
      message: `确定清空当前播放队列中的 ${queueLength} 首歌曲并停止播放吗？`,
      confirmLabel: '清空',
      danger: true,
    });
    if (!confirmed) return;
    clearQueue();
    showToast('已清空播放队列');
  };

  return (
    <button
      type="button"
      className="af-btn-secondary af-queue-clear-btn"
      disabled={queueLength === 0}
      aria-label="清空队列"
      title="清空播放队列"
      onClick={() => { void handleClear(); }}
    >
      <Trash2 size={14} aria-hidden="true" />
      <span>清空队列</span>
    </button>
  );
}

export function SaveQueueButton() {
  const queue = usePlayerStore(state => state.queue);
  const [snapshot, setSnapshot] = useState<MusicInfo[] | null>(null);
  const [name, setName] = useState('播放队列');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const created = useRef(false);
  const dialog = useRef<HTMLDivElement>(null);
  const id = useId();
  useDialogFocus({ open: snapshot !== null, containerRef: dialog, onClose: () => { if (!saving.current) setSnapshot(null); } });
  const save = async () => {
    if (!snapshot || !name.trim() || saving.current) return;
    saving.current = true;
    setBusy(true); setError('');
    try {
      const { playlistPersistence, usePlaylistStore } = await import('@/stores/playlistStore');
      await playlistPersistence.ready;
      if (playlistPersistence.loadError) throw playlistPersistence.loadError;
      if (!created.current) {
        usePlaylistStore.getState().importPlaylist(name.trim(), undefined, snapshot);
        created.current = true;
      }
      await playlistPersistence.flush();
      setSnapshot(null);
      showToast(`已保存为「${name.trim()}」`);
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { saving.current = false; setBusy(false); }
  };
  return <>
    <button type="button" className="af-btn-secondary" disabled={!queue.length} onClick={() => { created.current = false; setError(''); setSnapshot([...queue]); }}>保存为歌单</button>
    {snapshot && createPortal(<div className="af-dialog-overlay af-queue-save-overlay"><div ref={dialog} className="af-dialog" role="dialog" aria-modal="true" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>保存播放队列</h2>
      <div className="af-dialog-body">
        <p className="af-settings-hint">保存打开时的 {snapshot.length} 首歌曲，不改变当前播放。</p>
        <div className="af-form-group" style={{ marginTop: 14, marginBottom: 0 }}>
          <label htmlFor={`${id}-name`}>歌单名称</label>
          <input id={`${id}-name`} className="af-settings-input" value={name} onChange={event => setName(event.target.value)} maxLength={100} disabled={busy || created.current} />
        </div>
        {error && <p className="af-settings-error" role="alert">{error}</p>}
      </div>
      <div className="af-dialog-actions"><button type="button" className="af-btn-secondary" disabled={busy} onClick={() => setSnapshot(null)}>取消</button>
        <button type="button" className="af-btn-primary" disabled={busy || !name.trim()} onClick={() => void save()}>{busy ? '保存中…' : '保存'}</button></div>
    </div></div>, document.body)}
  </>;
}

let drag: { queue: MusicInfo[]; index: number } | null = null;
export function dropQueueItem(index: number) {
  const source = drag;
  drag = null;
  if (!source) return;
  if (!usePlayerStore.getState().reorderQueue(source.queue, source.index, index)) {
    showToast('队列已变化，请重新排序', { kind: 'info' });
  }
}

export function QueueMoveHandle({ index, name }: { index: number; name: string }) {
  return <button type="button" className="af-icon-btn af-icon-btn-sm" draggable
    data-queue-move-index={index}
    aria-label={`调整 ${name} 的顺序`} title="拖动排序，或按 Alt+上下方向键移动"
    onDragStart={event => { drag = { queue: usePlayerStore.getState().queue, index }; event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', String(index)); }}
    onDragEnd={() => { drag = null; }} onKeyDown={event => {
      if (!event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
      event.preventDefault();
      const state = usePlayerStore.getState();
      const target = index + (event.key === 'ArrowUp' ? -1 : 1);
      if (target >= 0 && target < state.queue.length) {
        const scope = event.currentTarget.closest('.af-np-body, .af-immersive-queue-panel');
        state.reorderQueue(state.queue, index, target);
        requestAnimationFrame(() => scope?.querySelector<HTMLButtonElement>(`[data-queue-move-index="${target}"]`)?.focus());
      }
    }}><GripVertical size={14} /></button>;
}
