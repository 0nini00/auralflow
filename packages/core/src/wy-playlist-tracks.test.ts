import { describe, expect, it, vi } from "vitest";
import { changeWyPlaylistTracks } from "./wy-playlist-tracks";
import { WyAuthExpiredError } from "./wy-request";

const snapshot = (ids: (string | number)[]) => ({
  code: 200,
  playlist: { id: 42, trackIds: ids.map((id) => ({ id })) },
});

describe("网易云歌单曲目写入确认", () => {
  it("写入后读取服务器完整 ID 列表，确认成功才返回远端顺序", async () => {
    const post = vi.fn().mockResolvedValueOnce({ code: 200 }).mockResolvedValueOnce(snapshot([99, 17]));

    await expect(changeWyPlaylistTracks("add", "42", ["17", "17"], post)).resolves.toEqual(["99", "17"]);
    expect(post).toHaveBeenNthCalledWith(1, "/api/playlist/manipulate/tracks", {
      op: "add", pid: "42", trackIds: '["17"]', imme: "true",
    });
    expect(post).toHaveBeenNthCalledWith(2, "/api/v6/playlist/detail", { id: "42", n: 100000, s: 0 });
  });

  it.each([200, 201])("返回 %s 但服务器没有新增歌曲时明确失败", async (code) => {
    const post = vi.fn().mockResolvedValueOnce({ code }).mockResolvedValueOnce(snapshot([99]));
    await expect(changeWyPlaylistTracks("add", "42", ["17"], post)).rejects.toThrow("未确认");
    expect(post).toHaveBeenCalledTimes(2);
  });

  it("批量只写入部分歌曲不能宣告全部成功", async () => {
    const post = vi.fn().mockResolvedValueOnce({ code: 200 }).mockResolvedValueOnce(snapshot([17]));
    await expect(changeWyPlaylistTracks("add", "42", ["17", "18"], post)).rejects.toThrow("1/2");
  });

  it("重复添加返回服务器原列表，调用者可直接使用真实数量", async () => {
    const post = vi.fn().mockResolvedValueOnce({ code: 201 }).mockResolvedValueOnce(snapshot([17, 99]));
    await expect(changeWyPlaylistTracks("add", "42", ["17"], post)).resolves.toEqual(["17", "99"]);
  });

  it("512 兼容请求后仍须确认远端成员，不能仅接受第二次返回码", async () => {
    const post = vi.fn().mockResolvedValueOnce({ code: 512 }).mockResolvedValueOnce({ code: 201 })
      .mockResolvedValueOnce(snapshot([]));
    await expect(changeWyPlaylistTracks("add", "42", ["17"], post)).rejects.toThrow("未确认");
    expect(post.mock.calls[1][1].trackIds).toBe('["17","17"]');
    expect(post).toHaveBeenCalledTimes(3);
  });

  it("删除后确认歌曲不再位于服务器列表", async () => {
    const post = vi.fn().mockResolvedValueOnce({ code: 200 }).mockResolvedValueOnce(snapshot([99]));
    await expect(changeWyPlaylistTracks("del", "42", ["17"], post)).resolves.toEqual(["99"]);
  });

  it("删除返回成功但服务器仍含歌曲时不能更新本地列表", async () => {
    const post = vi.fn().mockResolvedValueOnce({ code: 200 }).mockResolvedValueOnce(snapshot([17, 99]));
    await expect(changeWyPlaylistTracks("del", "42", ["17"], post)).rejects.toThrow("未确认");
  });

  it("服务器明确返回不完整的成员列表时，不能把缺少的歌曲解释为删除成功", async () => {
    const post = vi.fn().mockResolvedValueOnce({ code: 200 }).mockResolvedValueOnce({
      code: 200, playlist: { id: 42, trackCount: 2, trackIds: [{ id: 99 }] },
    });
    await expect(changeWyPlaylistTracks("del", "42", ["17"], post)).rejects.toThrow("完整");
  });

  it("服务器重复 ID 不得进入双端缓存并虚增歌曲数", async () => {
    const post = vi.fn().mockResolvedValueOnce({ code: 200 }).mockResolvedValueOnce(snapshot([17, 17]));
    await expect(changeWyPlaylistTracks("add", "42", ["17"], post)).rejects.toThrow("重复");
  });

  it.each([
    { code: 200, playlist: { id: 42, tracks: [{ id: 17 }] } },
    { code: 200, playlist: { id: 43, trackIds: [{ id: 17 }] } },
    { code: 200, playlist: { id: 42, trackIds: [{ id: null }] } },
  ])("确认响应缺失完整 ID 列表、歌单不符或含坏数据时不作成功解释", async (response) => {
    const post = vi.fn().mockResolvedValueOnce({ code: 200 }).mockResolvedValueOnce(response);
    await expect(changeWyPlaylistTracks("add", "42", ["17"], post)).rejects.toThrow("确认");
  });

  it("保留服务器拒绝原因，不重试写入或读取歌单", async () => {
    const post = vi.fn().mockResolvedValue({ code: 405, msg: "服务端拒绝写入" });
    await expect(changeWyPlaylistTracks("add", "42", ["17"], post)).rejects.toThrow("服务端拒绝写入");
    expect(post).toHaveBeenCalledTimes(1);
  });

  it.each([301, 401, 403])("写接口 %s 保留登录过期类型", async (code) => {
    const post = vi.fn().mockResolvedValue({ code });
    await expect(changeWyPlaylistTracks("add", "42", ["17"], post)).rejects.toBeInstanceOf(WyAuthExpiredError);
  });

  it("确认阶段登录过期或网络失败不能变成本地添加成功", async () => {
    const post = vi.fn().mockResolvedValueOnce({ code: 200 }).mockResolvedValueOnce({ code: 301 });
    await expect(changeWyPlaylistTracks("add", "42", ["17"], post)).rejects.toBeInstanceOf(WyAuthExpiredError);
    const failure = new Error("确认网络中断");
    post.mockResolvedValueOnce({ code: 200 }).mockRejectedValueOnce(failure);
    await expect(changeWyPlaylistTracks("add", "42", ["17"], post)).rejects.toBe(failure);
  });

  it.each([["", ["17"]], ["42", []], ["42", ["invalid"]]])("坏 ID 在网络边界前拒绝", async (playlistId, ids) => {
    const post = vi.fn();
    await expect(changeWyPlaylistTracks("add", playlistId as string, ids as string[], post)).rejects.toThrow("ID");
    expect(post).not.toHaveBeenCalled();
  });
});
