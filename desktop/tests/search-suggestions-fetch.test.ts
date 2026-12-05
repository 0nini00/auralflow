import { beforeEach, expect, it, vi } from 'vitest';

const deps = vi.hoisted(() => ({ tauriFetch: vi.fn() }));
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: deps.tauriFetch }));

import { fetchWySearchSuggestions } from '../src/services/search/searchSuggestions';

beforeEach(() => {
  vi.resetAllMocks();
});

function response(overrides: Partial<{ ok: boolean; status: number; json: () => Promise<unknown> }> = {}) {
  return { ok: true, status: 200, json: async () => ({ result: {} }), ...overrides };
}

it('联想请求只走 Tauri 通道，不再先试 window.fetch', async () => {
  deps.tauriFetch.mockResolvedValue(response({
    json: async () => ({ result: { songs: [{ name: '晴天', artists: [{ name: '周杰伦' }] }] } }),
  }));

  const suggestions = await fetchWySearchSuggestions('晴');
  expect(deps.tauriFetch).toHaveBeenCalledTimes(1);
  expect(deps.tauriFetch.mock.calls[0][0]).toContain('music.163.com/api/search/suggest/web');
  expect(suggestions.map((item) => item.value)).toContain('晴天');
});

it('HTTP 非 2xx 时错误信息如实报告状态码，不再拼 browser= 段', async () => {
  deps.tauriFetch.mockResolvedValue(response({ ok: false, status: 503, json: async () => ({}) }));
  await expect(fetchWySearchSuggestions('晴')).rejects.toThrow('HTTP 503');
  await expect(fetchWySearchSuggestions('晴')).rejects.not.toThrow(/browser=/);
});

it('Tauri 通道本身失败时错误信息不含 browser= 前缀', async () => {
  deps.tauriFetch.mockRejectedValue(new Error('network unreachable'));
  await expect(fetchWySearchSuggestions('晴')).rejects.toThrow('network unreachable');
  await expect(fetchWySearchSuggestions('晴')).rejects.not.toThrow(/browser=/);
});
