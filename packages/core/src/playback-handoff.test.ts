import { expect, it } from 'vitest';
import * as core from './index';

const input = { version: 1, device: 'Windows', savedAt: 1795824000000, currentIndex: 1, position: 42,
  queue: [{ id: '1', source: 'wy', name: 'A', singer: 'S', albumName: '' },
    { id: 'mid2', source: 'tx', name: 'B', singer: 'T', albumName: '', txMeta: { strMediaMid: 'media2', songId: '22' } }] };
it('接续只传可移植元数据，保留重复顺序和QQ取链字段', () => {
  const result = core.parsePlaybackHandoff({ ...input, password: 'private', queue: input.queue.map(song => ({ ...song,
    url: 'https://audio.invalid/?token=private', localPath: 'C:\\private', cookie: 'private' })) });
  expect(result.currentIndex).toBe(1);
  expect(result.queue[1].txMeta?.strMediaMid).toBe('media2');
  expect(JSON.stringify(result)).not.toContain('private');
  expect(core.parsePlaybackHandoff(JSON.parse(JSON.stringify(result)))).toEqual(result);
});
it('拒绝不支持版本、局部坏数据、本地曲目、越界指针与非法进度', () => {
  for (const patch of [{ version: 2 }, { currentIndex: 3 }, { position: -1 }, { position: Infinity },
    { queue: [] }, { queue: [input.queue[0], { ...input.queue[1], source: 'local' }] },
    { queue: [input.queue[0], { ...input.queue[1], wyCloud: true }] }]) {
    expect(() => core.parsePlaybackHandoff({ ...input, ...patch })).toThrow();
  }
});

it('上传序列化也执行读取大小上限，拒绝自己无法读取的快照', () => {
  const large = { ...input, currentIndex: 0, queue: Array.from({ length: 1000 }, (_, index) => ({ ...input.queue[0],
    id: String(index), name: 'a'.repeat(500), singer: 'b'.repeat(500), albumName: 'c'.repeat(500) })) };
  expect(() => core.serializePlaybackHandoff(large)).toThrow('播放接续文件过大');
  expect(core.readPlaybackHandoff(core.serializePlaybackHandoff(input))).toEqual(core.parsePlaybackHandoff(input));
});
