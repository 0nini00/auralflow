import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ImmersivePlayerControls, type ImmersivePlayerControlsProps } from '../src/components/ImmersivePlayerControls';

let renderer: ReactTestRenderer;
let props: ImmersivePlayerControlsProps;
const button = (label: string) => renderer.root.findByProps({ 'aria-label': label });
beforeEach(() => {
  vi.stubGlobal('document', { querySelector: () => null });
  vi.stubGlobal('window', { requestAnimationFrame: (fn: () => void) => { fn(); return 1; }, cancelAnimationFrame: vi.fn() });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  props = {
    playback: { isPlaying: true, volume: 0.5, isMuted: false, playbackRate: 1, mode: { id: 'sequence', label: '顺序播放' } },
    actions: { togglePlay: vi.fn(), toggleMute: vi.fn(), setVolume: vi.fn(), prev: vi.fn(), next: vi.fn(), cycleMode: vi.fn(), setPlaybackRate: vi.fn(), share: vi.fn() },
    timeline: { current: 25, duration: 120, onSeek: vi.fn(), onSeekStart: vi.fn(), onSeekEnd: vi.fn() },
    lyrics: { showTranslation: true, showRomanization: true, showRuby: true, pending: false, onToggle: vi.fn() },
    queue: { tracks: [{ source: 'wy', id: 'one', name: 'One', singer: 'Singer' }], currentIndex: 0, play: vi.fn(), remove: vi.fn() },
    desktopLyrics: { open: false, label: '打开桌面歌词', toggle: vi.fn() },
    onPanelOpenChange: vi.fn(),
  };
  act(() => { renderer = create(<ImmersivePlayerControls {...props} />, { createNodeMock: () => ({ focus: vi.fn(), scrollIntoView: vi.fn(), clientHeight: 0 }) }); });
});
afterEach(() => { act(() => renderer.unmount()); vi.unstubAllGlobals(); });
const update = () => act(() => renderer.update(<ImmersivePlayerControls {...props} />));

it('切歌时正按着进度条：旧草稿不显示在新歌上，也不提交给新歌', () => {
  const progress = button('播放进度');
  act(() => progress.props.onPointerDown());
  act(() => progress.props.onChange({ target: { value: '90' } }));
  // 切歌：队列换成另一首，时间线回到新歌进度
  props.queue = { ...props.queue, tracks: [{ source: 'wy', id: 'two', name: 'Two', singer: 'Singer' }], currentIndex: 0 };
  props.timeline = { ...props.timeline, current: 3 };
  update();
  // 切歌后 scrub 复位：显示新歌实时进度，而不是旧歌的拖动草稿
  expect(button('播放进度').props.value).toBe(3);
  // 残留手势的拖动被 trackKey 守卫拒绝
  act(() => progress.props.onChange({ target: { value: '95' } }));
  act(() => progress.props.onPointerUp());
  expect(props.timeline.onSeek).not.toHaveBeenCalled();
  // 新手势正常工作
  act(() => progress.props.onChange({ target: { value: '5' } }));
  act(() => progress.props.onPointerUp());
  expect(props.timeline.onSeek).toHaveBeenCalledWith(5);
});

it('抬起提交走共享 hook：一次 seek，且 onSeekStart/onSeekEnd 通知外层', () => {
  const progress = button('播放进度');
  act(() => progress.props.onPointerDown());
  act(() => progress.props.onChange({ target: { value: '42' } }));
  expect(props.timeline.onSeek).not.toHaveBeenCalled();
  act(() => progress.props.onPointerUp());
  expect(props.timeline.onSeek).toHaveBeenCalledWith(42);
  expect(props.timeline.onSeekStart).toHaveBeenCalledWith(25);
  expect(props.timeline.onSeekEnd).toHaveBeenCalledOnce();
});

it('取消/失焦不提交，且同样通知外层结束拖动', () => {
  const progress = button('播放进度');
  act(() => progress.props.onPointerDown());
  act(() => progress.props.onChange({ target: { value: '42' } }));
  act(() => progress.props.onPointerCancel());
  expect(props.timeline.onSeek).not.toHaveBeenCalled();
  expect(props.timeline.onSeekEnd).toHaveBeenCalledOnce();
  act(() => progress.props.onPointerDown());
  act(() => progress.props.onChange({ target: { value: '60' } }));
  act(() => progress.props.onBlur());
  expect(props.timeline.onSeek).not.toHaveBeenCalled();
  expect(props.timeline.onSeekEnd).toHaveBeenCalledTimes(2);
});
