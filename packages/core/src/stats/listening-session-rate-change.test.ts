import { describe, expect, it } from 'vitest';
import type { MusicInfo } from '../sources';
import { createListeningSession, sampleListeningSession, seekListeningSession } from './listening-session';

const song = { id: '1', source: 'wy', name: 'Song', singer: 'Artist', interval: 300 } as MusicInfo;
const sample = (at: number, position: number, playing = true, rate = 1) => ({ at, position, playing, rate });

/**
 * 变速瞬间 audio position 是连续的，变速后第一拍的 progress 已按新 rate 推进。
 * 连续性必须用本拍 rate 复核：用旧 rate 判会把 1x→2x 后的第一拍误判为跳变，
 * 真实收听被丢出统计；seek 造成的跳变在新 rate 下依然超界，仍不计入。
 */
describe('变速后第一个采样区间', () => {
  it('1x→2x 后的第一个区间计入收听时长', () => {
    let state = createListeningSession('rate', song, 1000, sample(0, 0, true, 1));
    // 变速发生在两拍之间：这一拍 progress=10s 对应 elapsed=5s * 2x
    state = sampleListeningSession(state, sample(5_000, 10, true, 2));
    expect(state.event.listenedMs).toBe(5_000);
    // 继续以 2x 采样仍正常
    state = sampleListeningSession(state, sample(10_000, 20, true, 2));
    expect(state.event.listenedMs).toBe(10_000);
  });

  it('seek 造成的跳变在变速采样下仍不计入', () => {
    let state = createListeningSession('seek', song, 1000, sample(0, 0, true, 1));
    state = seekListeningSession(state, sample(5_000, 100, true, 1));
    // 未显式 seek、但位置跳了 200s（如换轨残留）：任何 rate 下都超界，不计
    state = sampleListeningSession(state, sample(6_000, 300, true, 2));
    expect(state.event.listenedMs).toBe(0);
  });

  it('暂停后恢复的第一拍不因 rate 变化被误收', () => {
    let state = createListeningSession('pause', song, 1000, sample(0, 0, true, 1));
    state = sampleListeningSession(state, sample(3_000, 3, false, 1));
    expect(state.event.listenedMs).toBe(3_000);
    // 暂停期间位置不动，恢复时仍是旧 rate
    state = sampleListeningSession(state, sample(10_000, 3, false, 1));
    expect(state.event.listenedMs).toBe(3_000);
    state = sampleListeningSession(state, sample(12_000, 5, true, 1));
    // 暂停→播放的过渡拍沿用既有语义不计（previous.playing=false）
    expect(state.event.listenedMs).toBe(3_000);
    state = sampleListeningSession(state, sample(14_000, 7, true, 1));
    expect(state.event.listenedMs).toBe(5_000);
  });
});
