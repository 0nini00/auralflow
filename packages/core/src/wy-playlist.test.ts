import { describe, expect, it, vi } from "vitest";
import { canDeleteWyPlaylist, changeWyPlaylistSubscription, deleteWyPlaylistRemote } from "./wy-playlist";
import { WyAuthExpiredError } from "./wy-request";

describe("网易云歌单写入边界", () => {
  it.each(["", "0", "-1", "1,2", "1]", "1e5", " 1", "abc"])("无效 ID %j 不得提交", async (id) => {
    const post = vi.fn();
    await expect(changeWyPlaylistSubscription(id, false, post)).rejects.toThrow("ID 无效");
    await expect(deleteWyPlaylistRemote(id, post)).rejects.toThrow("ID 无效");
    expect(post).not.toHaveBeenCalled();
  });

  it("删除 ID 不经浮点转换，不丢精度或变成批量删除", async () => {
    const post = vi.fn().mockResolvedValue({ code: 200 });
    await deleteWyPlaylistRemote("9007199254740993", post);
    expect(post).toHaveBeenCalledExactlyOnceWith("/playlist/remove", { ids: "[9007199254740993]" }, { pcCookie: true });
  });

  it.each([201, 501, 502, undefined])("未明确成功的响应 code=%s 不能抹成成功", async (code) => {
    const post = vi.fn().mockResolvedValue({ code });
    await expect(changeWyPlaylistSubscription("42", false, post)).rejects.toThrow(`code=${code}`);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("保留网络错误对象和登录过期类型", async () => {
    const failure = new Error("连接中断");
    await expect(deleteWyPlaylistRemote("42", vi.fn().mockRejectedValue(failure))).rejects.toBe(failure);
    await expect(deleteWyPlaylistRemote("42", vi.fn().mockResolvedValue({ code: 301 }))).rejects.toBeInstanceOf(WyAuthExpiredError);
  });
});

it("只有当前账号创建的普通歌单可删除，喜欢歌单和归属不明的引用不可删", () => {
  const owned = { creator: { userId: "A" }, subscribed: false };
  expect(canDeleteWyPlaylist(owned, "A")).toBe(true);
  expect(canDeleteWyPlaylist({ ...owned, subscribed: undefined }, "A")).toBe(true);
  for (const playlist of [
    { ...owned, specialType: 5 }, { ...owned, subscribed: true },
    { ...owned, creator: { userId: "B" } }, {}, { subscribed: false },
  ]) expect(canDeleteWyPlaylist(playlist, "A")).toBe(false);
  expect(canDeleteWyPlaylist(owned, undefined)).toBe(false);
});
