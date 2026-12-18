// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { StrictMode, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { LyricLine } from '../src/services/lyricsService';
import { useLyricAutoScroll } from '../src/hooks/useLyricAutoScroll';

const playerStyles = readFileSync(path.join(__dirname, '../src/styles/player.css'), 'utf8');

const deps = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  lines: [] as LyricLine[],
  pending: null as Promise<{ lines: LyricLine[] }> | null,
  resize: null as (() => void) | null,
  height: 200,
}));
vi.mock('@/stores/playerStore', () => ({ usePlayerStore: (select: (state: Record<string, unknown>) => unknown) => select(deps.state) }));
vi.mock('@/stores/uiStore', () => ({ useUiStore: (select: (state: unknown) => unknown) => select({ setNowPlayingOpen: vi.fn() }) }));
vi.mock('@/services/lyricsService', () => ({
  getLocalLyricsOverride: () => null,
  peekCachedLyrics: () => deps.pending ? null : deps.lines,
  getLyrics: () => deps.pending ?? Promise.resolve({ lines: deps.lines }),
}));
vi.mock('@/services/queueEditing', () => ({ removeQueueItem: vi.fn() }));
vi.mock('@/components/SongAddMenuButton', () => ({ SongAddMenuButton: () => null }));
vi.mock('@/components/DownloadQualityButton', () => ({ DownloadQualityButton: () => null }));
vi.mock('@/components/VirtualList', () => ({ VirtualList: () => null }));
vi.mock('../src/components/QueueTools', () => ({ SaveQueueButton: () => null, ClearQueueButton: () => null, QueueMoveHandle: () => null, dropQueueItem: vi.fn() }));

import { NowPlayingPanel } from '../src/components/NowPlayingPanel';

let root: Root;
const container = () => document.querySelector<HTMLDivElement>('.af-np-lyrics')!;
const target = (index: number) => Math.max(0, 4 + index * 40 + 20 - deps.height * 0.38);
const render = async () => { await act(async () => { root.render(<StrictMode><NowPlayingPanel /></StrictMode>); }); };
const advance = (milliseconds: number) => act(() => { vi.advanceTimersByTime(milliseconds); });
const tab = (text: string) => act(() => {
  [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((button) => button.textContent === text)!.click();
});
async function openLyrics() { await render(); tab('歌词'); await act(async () => {}); advance(32); }
async function progress(seconds: number) { deps.state.progress = seconds; await render(); }

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 16));
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { deps.resize = callback; }
    observe() {}
    disconnect() { deps.resize = null; }
  });
  deps.height = 200;
  deps.lines = Array.from({ length: 40 }, (_, index) => ({ time: index * 5, text: `第 ${index} 行歌词` }));
  deps.pending = null;
  deps.state = { current: { id: 'track', source: 'wy', name: '当前曲', singer: '歌手' }, progress: 51, status: 'playing', queue: [], currentIndex: -1 };
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('af-np-lyrics') ? deps.height : 800;
  });
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(1624);
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(40);
  vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (this: HTMLElement) {
    return 4 + [...(this.parentElement?.children ?? [])].indexOf(this) * 40;
  });
  document.head.innerHTML = '';
  const style = document.createElement('style');
  style.textContent = playerStyles;
  document.head.append(style);
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById('root')!);
});
afterEach(() => {
  act(() => root.unmount());
  document.head.innerHTML = '';
  vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers();
});

it('已有歌词的滚动控制器在 StrictMode effect 重放后仍能首次定位', async () => {
  function ReadyLyrics() {
    const bindings = useLyricAutoScroll<HTMLParagraphElement>({ currentLineIndex: 10, contentKey: 'ready', layoutKey: 'ready', isPlaying: true });
    return <div ref={bindings.containerRef} className="af-np-lyrics">
      {deps.lines.map((line, index) => <p key={line.time} ref={bindings.setLineRef(index)}>{line.text}</p>)}
    </div>;
  }
  await act(async () => { root.render(<StrictMode><ReadyLyrics /></StrictMode>); }); advance(32);
  expect(container().scrollTop).toBe(target(10));
});

it('打开右栏歌词立即定位当前行，StrictMode 重挂载后仍然跟随播放', async () => {
  await openLyrics();
  expect(document.querySelector('.af-np-lyric.af-active')?.textContent).toBe('第 10 行歌词');
  expect(container().scrollTop).toBe(target(10));
  expect(getComputedStyle(container()).position).toBe('relative');
  await progress(56); advance(1250);
  expect(container().scrollTop).toBe(target(11));
  expect(document.querySelector('aside')!.scrollTop).toBe(0);
});

it('向前和向后拖动进度都重新定位，切换标签后直接跟上当前行', async () => {
  await openLyrics();
  await progress(126); advance(32);
  expect(container().scrollTop).toBe(target(25));
  await progress(26); advance(32);
  expect(container().scrollTop).toBe(target(5));
  tab('播放队列');
  await progress(101);
  tab('歌词'); await act(async () => {}); advance(32);
  expect(container().scrollTop).toBe(target(20));
});

it('异步歌词加载完成后按当前进度定位，切歌时重置到新歌', async () => {
  let resolve!: (result: { lines: LyricLine[] }) => void;
  deps.pending = new Promise((done) => { resolve = done; });
  await openLyrics();
  expect(document.body.textContent).toContain('正在加载歌词');
  await act(async () => { resolve({ lines: deps.lines }); }); advance(32);
  expect(container().scrollTop).toBe(target(10));
  deps.pending = null;
  deps.state.current = { id: 'new-track', source: 'wy', name: '新歌', singer: '歌手' };
  await progress(0); advance(32);
  expect(container().scrollTop).toBe(0);
});

it('手动翻词时暂停追随，停止操作三秒后回到播放行', async () => {
  await openLyrics();
  act(() => { container().dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -300 })); container().scrollTop = 40; });
  await progress(66); advance(2999);
  expect(container().scrollTop).toBe(40);
  advance(1);
  expect(container().scrollTop).toBe(target(13));
});

it('歌词视口高度变化后重新定位，卸载时清掉滚动计时器', async () => {
  await openLyrics();
  deps.height = 300;
  act(() => deps.resize?.());
  expect(container().scrollTop).toBe(target(10));
  await progress(56);
  tab('播放队列');
  expect(vi.getTimerCount()).toBe(0);
});
