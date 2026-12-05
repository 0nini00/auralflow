import { beforeEach, expect, it, vi } from 'vitest';
const api = vi.hoisted(() => ({ recommended: vi.fn(), boards: vi.fn(), preview: vi.fn() }));
vi.mock('@/services/wyDiscoverService', () => ({ fetchWyRecommendedPlaylists: vi.fn(), fetchWyLeaderboardBoards: api.boards }));
vi.mock('@/services/wyAccountService', () => ({ getPersonalizedPlaylists: api.recommended }));
vi.mock('@lx/tauri-bridge', () => ({ debugLog: vi.fn() }));
vi.mock('@/services/sources/sourceService', () => ({ getSource: () => ({ getPlaylistDetail: api.preview }) }));
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }
beforeEach(() => { vi.resetModules(); vi.resetAllMocks(); });

it('在途请求未完成时 force 触发新一轮而不是静默复用旧请求', async () => {
  const first = deferred<unknown[]>(); api.recommended.mockReturnValue(first.promise);
  api.boards.mockResolvedValue({ boards: [{ id: 'b', name: 'B', group: 'official' }], degraded: false });
  api.preview.mockResolvedValue([{ id: 'song' }]);
  const { useDiscoverFeedStore } = await import('../src/stores/discoverFeedStore');
  void useDiscoverFeedStore.getState().load();
  await new Promise(setImmediate);
  // 第一轮仍在途（recommended 挂起）
  expect(useDiscoverFeedStore.getState().recommendedStatus).toBe('loading');
  const second = deferred<unknown[]>(); api.recommended.mockReturnValue(second.promise);
  void useDiscoverFeedStore.getState().load({ force: true });
  // force 起了新轮：recommended 请求被第二次调用
  expect(api.recommended.mock.calls.length).toBe(2);
  // 迟到的第一轮结果不能写进 store：先让第一轮兑现，再让第二轮兑现为不同数据
  first.resolve([{ id: 'stale' }]);
  await new Promise(setImmediate);
  expect(useDiscoverFeedStore.getState().recommended).toEqual([]);
  second.resolve([{ id: 'fresh' }]);
  await new Promise(setImmediate);
  expect(useDiscoverFeedStore.getState().recommended.map((item: { id: string }) => item.id)).toEqual(['fresh']);
  expect(useDiscoverFeedStore.getState().recommendedStatus).toBe('ready');
});

it('新轮结束时 inFlight 清理不被被作废的旧轮抹掉', async () => {
  const first = deferred<unknown[]>();
  api.recommended.mockImplementation(() => (api.recommended.mock.calls.length === 1 ? first.promise : Promise.resolve([{ id: 'latest' }])));
  api.boards.mockResolvedValue({ boards: [], degraded: false });
  api.preview.mockResolvedValue([{ id: 'song' }]);
  const { useDiscoverFeedStore } = await import('../src/stores/discoverFeedStore');
  void useDiscoverFeedStore.getState().load();
  await new Promise(setImmediate);
  await useDiscoverFeedStore.getState().load({ force: true });
  expect(useDiscoverFeedStore.getState().recommendedStatus).toBe('ready');
  expect(useDiscoverFeedStore.getState().recommended.map((item: { id: string }) => item.id)).toEqual(['latest']);
  // 被作废的第一轮迟到结束，不得覆盖新轮数据
  first.resolve([{ id: 'stale' }]);
  await new Promise(setImmediate);
  expect(useDiscoverFeedStore.getState().recommended.map((item: { id: string }) => item.id)).toEqual(['latest']);
});
