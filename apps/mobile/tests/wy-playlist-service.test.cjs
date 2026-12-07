const assert = require("node:assert/strict");
const test = require("node:test");
const { createLoader } = require("./helpers/loadTs.cjs");

const COOKIE = "MUSIC_U=FAKE_SESSION; __csrf=FAKE_CSRF; os=android";
const RISK_MESSAGE = "检测到您的网络环境存在风险，请稍后再试";
const snapshot = (ids) => ({ code: 200, playlist: { id: 42, trackIds: ids.map((id) => ({ id })) } });

function setup(responses, cookie = COOKIE) {
  const requests = [];
  const payloads = [];
  const load = createLoader({
    "./wyAccountService": { getWyCookie: async () => cookie },
    "./logger": { logger: { warn: () => {} } },
    "@/services/weapi": {
      weapi: async (payload) => {
        payloads.push(payload);
        return { params: "encrypted+params", encSecKey: "test-key" };
      },
    },
    "./wyEapi": {
      eapiEncrypt: (_path, payload) => {
        payloads.push(payload);
        return "encrypted+params";
      },
    },
    "@/utils/fetchWithTimeout": {
      fetchWithTimeout: async (url, init) => {
        const index = requests.length;
        requests.push({ url, ...init });
        assert.ok(index < responses.length, "不得发出未预期的重试请求");
        const response = responses[index];
        if (response instanceof Error) throw response;
        return response instanceof Response ? response : Response.json(response);
      },
    },
  });
  return { api: load("src/services/wyPlaylistService.ts"), requests, payloads };
}

for (const [method, op] of [["addPlaylistTracks", "add"], ["removePlaylistTracks", "del"]]) {
  for (const cookie of [COOKIE, "MUSIC_U=FAKE_SESSION; __csrf=FAKE_CSRF"]) {
    test(`${method} 客户端写入和远端确认沿用同一登录身份：${cookie.includes("os=") ? "已有 os" : "无 os"}`, async () => {
      const confirmed = op === "add" ? ["17", "18"] : [];
      const h = setup([{ code: 200 }, snapshot(confirmed)], cookie);
      assert.deepEqual(await h.api[method]("42", ["17", "18"]), confirmed);
      assert.equal(h.requests.length, 2);
      assert.equal(h.requests[0].url, "https://interface.music.163.com/eapi/playlist/manipulate/tracks");
      assert.equal(h.requests[1].url, "https://interface.music.163.com/eapi/v6/playlist/detail");
      assert.equal(h.requests[0].method, "POST");
      for (let i = 0; i < 2; i++) {
        assert.match(h.requests[i].headers.Cookie, /MUSIC_U=FAKE_SESSION/);
        assert.equal(h.payloads[i].header.MUSIC_U, "FAKE_SESSION");
        assert.equal(h.payloads[i].header.__csrf, "FAKE_CSRF");
        assert.equal(h.payloads[i].header.os, cookie.includes("os=") ? "android" : "pc");
      }
      assert.equal(h.requests[0].headers["Content-Type"], "application/x-www-form-urlencoded");
      assert.deepEqual(Object.fromEntries(new URLSearchParams(h.requests[0].body)), {
        params: "encrypted+params",
      });
      const { header: _header, ...payload } = h.payloads[0];
      assert.deepEqual(payload, { op, pid: "42", trackIds: '["17","18"]', imme: "true", e_r: false });
    });
  }
}

test("添加歌曲的 512 兼容重试沿用同一登录会话并仅重复一次歌曲 ID", async () => {
  const h = setup([{ code: 512 }, { code: 201 }, snapshot([17, 18])]);
  assert.deepEqual(await h.api.addPlaylistTracks("42", ["17", "18"]), ["17", "18"]);
  assert.equal(h.requests.length, 3);
  assert.ok(h.payloads.every((payload) => payload.header.MUSIC_U === "FAKE_SESSION"));
  assert.deepEqual(h.payloads.slice(0, 2).map((payload) => JSON.parse(payload.trackIds)), [
    ["17", "18"], ["17", "18", "17", "18"],
  ]);
  assert.ok(h.payloads.slice(0, 2).every((payload) => payload.op === "add" && payload.header.__csrf === "FAKE_CSRF"));
});

test("接口返回成功但服务器列表仍没有歌曲时，拒绝发布本地添加结果", async () => {
  const h = setup([{ code: 200 }, snapshot([])]);
  await assert.rejects(h.api.addPlaylistTracks("42", ["17"]), /未确认添加/);
  assert.equal(h.requests.length, 2);
});

for (const subscribe of [true, false]) {
  test(`歌单${subscribe ? "订阅" : "取消订阅"}调用对应网易云接口`, async () => {
    const h = setup([{ code: 200 }]);
    await h.api.subscribePlaylist("12345", subscribe);
    assert.equal(h.requests.length, 1);
    assert.equal(h.requests[0].url, `https://music.163.com/weapi/playlist/${subscribe ? "subscribe" : "unsubscribe"}`);
    assert.equal(h.requests[0].headers.Cookie, "MUSIC_U=FAKE_SESSION; __csrf=FAKE_CSRF; os=pc");
    assert.deepEqual(h.payloads, [{ id: "12345", csrf_token: "FAKE_CSRF" }]);
  });
}

test("删除自建歌单调用 remove 且仅提交指定 ID", async () => {
  const h = setup([{ code: 200 }]);
  await h.api.deleteWyPlaylist("12345");
  assert.equal(h.requests.length, 1);
  assert.equal(h.requests[0].url, "https://music.163.com/weapi/playlist/remove");
  assert.deepEqual(h.payloads, [{ ids: "[12345]", csrf_token: "FAKE_CSRF" }]);
});

for (const method of ["subscribePlaylist", "deleteWyPlaylist"]) {
  test(`${method} 无说明的 501 必须报告业务码，不重试或当作成功`, async () => {
    const h = setup([{ code: 501 }]);
    await assert.rejects(h.api[method]("12345", false), /code=501/);
    assert.equal(h.requests.length, 1);
  });
  test(`${method} 保留服务端拒绝原因`, async () => {
    const h = setup([{ code: 500, msg: "无权操作此歌单" }]);
    await assert.rejects(h.api[method]("12345", false), /无权操作此歌单/);
    assert.equal(h.requests.length, 1);
  });
}

for (const method of ["addPlaylistTracks", "removePlaylistTracks"]) {
  test(`${method} 原样报告服务端风控且不自动重试`, async () => {
    const h = setup([{ code: 405, message: RISK_MESSAGE }]);
    await assert.rejects(h.api[method]("42", ["17"]), { message: RISK_MESSAGE });
    assert.equal(h.requests.length, 1);
  });
}

test("删除歌曲收到 512 时直接失败，不执行添加专用的兼容重试", async () => {
  const h = setup([{ code: 512, message: "删除失败" }]);
  await assert.rejects(h.api.removePlaylistTracks("42", ["17"]), { message: "删除失败" });
  assert.equal(h.requests.length, 1);
});

test("添加歌曲兼容重试仍被风控拒绝时保留失败", async () => {
  const h = setup([{ code: 512 }, { code: 405, message: RISK_MESSAGE }]);
  await assert.rejects(h.api.addPlaylistTracks("42", ["17"]), { message: RISK_MESSAGE });
  assert.equal(h.requests.length, 2);
});

test("301 保留登录过期错误类型且不重试", async () => {
  const h = setup([{ code: 301 }]);
  await assert.rejects(h.api.addPlaylistTracks("42", ["17"]), {
    name: "WyAuthExpiredError", message: "网易云登录已过期，请重新登录",
  });
  assert.equal(h.requests.length, 1);
});

test("HTTP 拒绝不能因为响应体含成功码而变成本地成功", async () => {
  const h = setup([Response.json({ code: 200, message: RISK_MESSAGE }, { status: 403 })], "MUSIC_U=PRIVATE_SESSION");
  await assert.rejects(h.api.addPlaylistTracks("42", ["17"]), { message: RISK_MESSAGE });
  assert.equal(h.requests.length, 1);
});

test("HTTP 风控失败原样报告服务端消息", async () => {
  const h = setup([Response.json({ code: 403, message: RISK_MESSAGE }, { status: 403 })]);
  await assert.rejects(h.api.addPlaylistTracks("42", ["17"]), { message: RISK_MESSAGE });
  assert.equal(h.requests.length, 1);
});

test("网络异常保持原错误对象且不重试", async () => {
  const error = new Error("网络请求中断");
  const h = setup([error]);
  await assert.rejects(h.api.addPlaylistTracks("42", ["17"]), (actual) => actual === error);
  assert.equal(h.requests.length, 1);
});

test("非 JSON 响应明确失败且不重试", async () => {
  const h = setup([new Response("<html>blocked</html>")]);
  await assert.rejects(h.api.addPlaylistTracks("42", ["17"]), /非 JSON 响应/);
  assert.equal(h.requests.length, 1);
});

test("用户歌单保留远端数量及创建者，并通过创建者区分缺失 subscribed 的歌单", async () => {
  const h = setup([{ code: 200, playlist: [
    { id: 1, name: "自己的歌单", trackCount: 369, creator: { userId: 42, nickname: "本人" } },
    { id: 2, name: "收藏的歌单", trackCount: 81, subscribed: null, creator: { userId: 99, nickname: "作者" } },
    { id: 3, name: "明确收藏", trackCount: 12, subscribed: true, creator: { userId: 42, nickname: "本人" } },
  ] }]);
  const playlists = await h.api.getUserPlaylists("42");
  assert.equal(h.requests[0].headers.Cookie, COOKIE);
  assert.deepEqual(playlists.map(({ trackCount, creator, subscribed }) => ({ trackCount, creator, subscribed })), [
    { trackCount: 369, creator: { userId: "42", nickname: "本人" }, subscribed: false },
    { trackCount: 81, creator: { userId: "99", nickname: "作者" }, subscribed: true },
    { trackCount: 12, creator: { userId: "42", nickname: "本人" }, subscribed: true },
  ]);
});
