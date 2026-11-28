import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const deps = vi.hoisted(() => ({ confirm: vi.fn(), upload: vi.fn(), download: vi.fn(), capture: vi.fn(), restore: vi.fn() }));
vi.mock('@/components/ui/ConfirmDialog', () => ({ confirmAction: deps.confirm }));
vi.mock('@/services/webdavSyncService', () => ({ uploadPlaybackHandoff: deps.upload, downloadPlaybackHandoff: deps.download }));
vi.mock('@/services/playbackHandoff', () => ({ capturePlaybackHandoff: deps.capture, restorePlaybackHandoff: deps.restore }));
import { PlaybackHandoffControls } from '../src/components/PlaybackHandoffControls';
let view: ReactTestRenderer;
const session = { device: 'Android', savedAt: Date.now(), queue: [{ name: 'Remote' }], currentIndex: 0, position: 42 };
beforeEach(() => { vi.clearAllMocks(); deps.download.mockResolvedValue(session); deps.capture.mockReturnValue(session); });
afterEach(() => act(() => view?.unmount()));
const run = async (_label: string, action: () => Promise<void | string>) => { await action(); };
async function click(label: string) {
  await act(async () => view.root.findAllByType('button').find(node => node.children.join('') === label)!.props.onClick());
}
it('读取接续先预览，取消不影响当前队列', async () => {
  deps.confirm.mockResolvedValue(false);
  act(() => { view = create(<PlaybackHandoffControls run={run} disabled={false} />); });
  await click('读取播放接续');
  expect(deps.confirm).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('Remote') }));
  expect(deps.restore).not.toHaveBeenCalled();
  deps.confirm.mockResolvedValue(true);
  await click('读取播放接续');
  expect(deps.restore).toHaveBeenCalledExactlyOnceWith(session);
});
it('上传仅在用户点击后发生', async () => {
  act(() => { view = create(<PlaybackHandoffControls run={run} disabled={false} />); });
  expect(deps.upload).not.toHaveBeenCalled();
  await click('上传播放接续');
  expect(deps.upload).toHaveBeenCalledExactlyOnceWith(session);
});

it('离开同步页后迟到的读取结果不弹窗、不替换当前队列', async () => {
  let resolve!: (value: typeof session) => void;
  deps.download.mockReturnValue(new Promise(yes => { resolve = yes; }));
  act(() => { view = create(<PlaybackHandoffControls run={run} disabled={false} />); });
  await click('读取播放接续');
  act(() => view.unmount());
  await act(async () => resolve(session));
  expect(deps.confirm).not.toHaveBeenCalled();
  expect(deps.restore).not.toHaveBeenCalled();
});

it('确认框等待期间卸载页面，旧确认不能恢复队列', async () => {
  let resolve!: (ok: boolean) => void;
  deps.confirm.mockReturnValue(new Promise(yes => { resolve = yes; }));
  act(() => { view = create(<PlaybackHandoffControls run={run} disabled={false} />); });
  await click('读取播放接续');
  expect(deps.confirm).toHaveBeenCalledOnce();
  act(() => view.unmount());
  await act(async () => resolve(true));
  expect(deps.restore).not.toHaveBeenCalled();
});
