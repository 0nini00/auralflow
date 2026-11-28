// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
const deps = vi.hoisted(() => ({ queue: [{ id: 'a', source: 'wy', name: 'A' }], save: vi.fn(), flush: vi.fn(), toast: vi.fn() }));
vi.mock('@/stores/playerStore', () => ({ usePlayerStore: (select: any) => select({ queue: deps.queue }) }));
vi.mock('@/stores/playlistStore', () => ({ playlistPersistence: { ready: Promise.resolve(), loadError: null, flush: deps.flush },
  usePlaylistStore: { getState: () => ({ importPlaylist: deps.save }) } }));
vi.mock('@/components/ui/Toast', () => ({ showToast: deps.toast }));
import { SaveQueueButton } from '../src/components/QueueTools';
it('保存打开时的队列；写盘失败后重试不重复创建歌单', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  const click = async (label: string) => { const button = [...document.querySelectorAll('button')].find(e => e.textContent === label)!;
    await act(async () => button.click()); };
  try {
    await act(async () => root.render(<SaveQueueButton />));
    await click('保存为歌单');
    deps.queue = [{ id: 'b', source: 'wy', name: 'B' }];
    deps.flush.mockRejectedValueOnce(new Error('disk full')).mockResolvedValueOnce(undefined);
    await click('保存');
    expect(document.querySelector('[role="alert"]')?.textContent).toBe('disk full');
    await click('保存');
    expect(deps.save).toHaveBeenCalledTimes(1);
    expect(deps.save.mock.calls[0][2][0].id).toBe('a');
    expect(deps.toast).toHaveBeenCalledOnce();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  } finally { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); }
});
