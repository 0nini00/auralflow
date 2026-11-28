import { createQueueUndo } from '@lx/core';
import { usePlayerStore } from '@/stores/playerStore';
import { showToast } from '@/components/ui/Toast';

/** 两个队列入口共用同一撤销规则，读取事件发生时的真实队列。 */
export function removeQueueItem(index: number): void {
  const state = usePlayerStore.getState();
  const song = state.queue[index];
  if (!song) return;
  state.removeFromQueue(index);
  if (index === state.currentIndex) return;
  const undo = createQueueUndo(usePlayerStore.getState().queue, () => usePlayerStore.getState().queue,
    () => usePlayerStore.getState().insertQueueAt(index, song));
  showToast(`已从队列移除「${song.name}」`, {
    actionLabel: '撤销',
    onAction: () => {
      if (!undo()) showToast('队列已变化，原移除操作无法撤销', { kind: 'info' });
    },
  });
}
