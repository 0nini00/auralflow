import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WyAuthExpiredError } from '@lx/core';
import { addPlaylistTracks, removePlaylistTracks, deleteWyPlaylist, getUserPlaylists, setWyCookie, subscribePlaylist } from '../src/services/wyAccountService';

const api = vi.hoisted(() => ({ fetch: vi.fn(), encrypt: vi.fn(), eapi: vi.fn() }));
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: api.fetch }));
vi.mock('@lx/tauri-bridge', () => ({ debugLog: vi.fn() }));
vi.mock('@/lib/crypto/weapi', () => ({ weapi: api.encrypt, eapi: api.eapi }));

function respond(body: unknown) {
  api.fetch.mockResolvedValue({ status: 200, text: async () => JSON.stringify(body) });
}
beforeEach(() => {
  vi.clearAllMocks();
  setWyCookie('MUSIC_U=test-session; os=android; __csrf=test-token');
  api.encrypt.mockResolvedValue({ params: 'encrypted', encSecKey: 'test-key' });
  api.eapi.mockReturnValue('eapi-params');
  respond({ code: 200 });
});
afterEach(() => setWyCookie(''));

describe('网易云歌单操作真实服务通道', () => {
  it.each([['添加', addPlaylistTracks, [17, 99]], ['删除', removePlaylistTracks, [99]]] as const)(
    '%s曲目由客户端接口写入，远端确认后返回真实成员', async (_name, change, ids) => {
      api.fetch.mockResolvedValueOnce({ status: 200, text: async () => '{"code":200}' })
        .mockResolvedValueOnce({ status: 200, text: async () => JSON.stringify({
          code: 200, playlist: { id: 42, trackIds: ids.map((id) => ({ id })) },
        }) });
      await expect(change('42', ['17'])).resolves.toEqual(ids.map(String));
      expect(api.fetch.mock.calls.map(([url]) => url)).toEqual([
        'https://interface.music.163.com/eapi/playlist/manipulate/tracks',
        'https://interface.music.163.com/eapi/v6/playlist/detail',
      ]);
      expect(api.encrypt).not.toHaveBeenCalled();
      expect(api.eapi.mock.calls[0][1].header).toMatchObject({ MUSIC_U: 'test-session', __csrf: 'test-token', os: 'android' });
      expect(api.eapi.mock.calls[1][1].header).toMatchObject({ MUSIC_U: 'test-session', __csrf: 'test-token', os: 'android' });
    },
  );

  it('200 不能掩盖服务器未落库，不会宣告添加成功', async () => {
    api.fetch.mockResolvedValueOnce({ status: 200, text: async () => '{"code":200}' })
      .mockResolvedValueOnce({ status: 200, text: async () => JSON.stringify({ code: 200, playlist: { id: 42, trackIds: [] } }) });
    await expect(addPlaylistTracks('42', ['17'])).rejects.toThrow('未确认添加');
    expect(api.fetch).toHaveBeenCalledTimes(2);
  });

  it('写入期间切换账号，读回仍确认原会话的歌单', async () => {
    api.fetch.mockImplementationOnce(async () => {
      setWyCookie('MUSIC_U=another-session; __csrf=another-token');
      return { status: 200, text: async () => '{"code":200}' };
    }).mockResolvedValueOnce({ status: 200, text: async () => JSON.stringify({ code: 200, playlist: { id: 42, trackIds: [{ id: 17 }] } }) });
    await expect(addPlaylistTracks('42', ['17'])).resolves.toEqual(['17']);
    expect(api.eapi.mock.calls[1][1].header.MUSIC_U).toBe('test-session');
  });

  it.each([true, false])('收藏状态 %s 使用对应的服务端路径，不发送网关参数 t', async (subscribe) => {
    await subscribePlaylist('12345', subscribe);
    expect(api.fetch).toHaveBeenCalledTimes(1);
    const [url, init] = api.fetch.mock.calls[0];
    expect(url).toBe(`https://music.163.com/weapi/playlist/${subscribe ? 'subscribe' : 'unsubscribe'}`);
    expect(init.method).toBe('POST');
    expect(init.headers.Cookie).toBe('MUSIC_U=test-session; __csrf=test-token; os=pc');
    expect(api.encrypt).toHaveBeenCalledWith({ id: '12345', csrf_token: 'test-token' });
  });

  it('删除在线自建歌单发送 remove 和单个 ID 数组', async () => {
    await deleteWyPlaylist('12345');
    expect(api.fetch).toHaveBeenCalledTimes(1);
    expect(api.fetch.mock.calls[0][0]).toBe('https://music.163.com/weapi/playlist/remove');
    expect(api.encrypt).toHaveBeenCalledWith({ ids: '[12345]', csrf_token: 'test-token' });
  });

  for (const [name, run] of [
    ['取消收藏', () => subscribePlaylist('12345', false)],
    ['删除', () => deleteWyPlaylist('12345')],
  ] as const) {
    it(`${name} 的 501 明确失败且只请求一次`, async () => {
      respond({ code: 501 });
      await expect(run()).rejects.toThrow('code=501');
      expect(api.fetch).toHaveBeenCalledTimes(1);
    });
    it(`${name} 保留登录失效类型和服务器原因`, async () => {
      respond({ code: 301 });
      await expect(run()).rejects.toBeInstanceOf(WyAuthExpiredError);
      respond({ code: 500, msg: '无权操作此歌单' });
      await expect(run()).rejects.toThrow('无权操作此歌单');
    });
  }

  it('用户列表保留创建者及默认喜欢歌单标识供删除入口使用', async () => {
    respond({ code: 200, playlist: [
      { id: 1, creator: { userId: 42, nickname: '本人' }, specialType: 5 },
      { id: 2, creator: { userId: 99, nickname: '他人' }, subscribed: null },
    ] });
    const playlists = await getUserPlaylists('42');
    expect(playlists[0]).toMatchObject({ id: '1', creator: { userId: '42', nickname: '本人' }, specialType: 5, subscribed: false });
    expect(playlists[1]).toMatchObject({ id: '2', creator: { userId: '99', nickname: '他人' }, subscribed: true });
  });
});
