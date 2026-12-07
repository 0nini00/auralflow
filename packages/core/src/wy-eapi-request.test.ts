import { describe, expect, it, vi } from "vitest";
import { buildWyAuthenticatedEapiRequest, parseWyAuthenticatedEapiResponse } from "./wy-eapi-request";
import { WyAuthExpiredError } from "./wy-request";

describe("网易云登录态客户端请求", () => {
  const input = {
    path: "/api/playlist/manipulate/tracks", data: { op: "add", pid: "42", trackIds: '["17"]' },
    cookie: "MUSIC_U=session%2Btoken; __csrf=csrf; os=android; appver=9.1.0; deviceId=test-device",
    requestId: "123_0042",
  };

  it("加密内容和 HTTP Cookie 使用同一登录身份，并保留客户端字段", () => {
    const encrypt = vi.fn(() => "encrypted+params");
    const request = buildWyAuthenticatedEapiRequest(input, encrypt);
    expect(request.url).toBe("https://interface.music.163.com/eapi/playlist/manipulate/tracks");
    expect(request.method).toBe("POST");
    const [path, payload] = encrypt.mock.calls[0] as unknown as [string, Record<string, unknown>];
    expect(path).toBe(input.path);
    expect(payload).toMatchObject({ ...input.data, e_r: false, header: {
      MUSIC_U: "session+token", __csrf: "csrf", os: "android", appver: "9.1.0", deviceId: "test-device", requestId: input.requestId,
    } });
    const cookie = Object.fromEntries(request.headers.Cookie.split("; ").map((entry) => {
      const [key, ...value] = entry.split("=");
      return [key, decodeURIComponent(value.join("="))];
    }));
    expect(cookie).toEqual(payload.header);
    expect(request.body).toBe("params=encrypted%2Bparams");
    expect(input.data).not.toHaveProperty("header");
  });

  it("没有客户端字段时使用 PC 协议，兼容 csrf 键名", () => {
    const encrypt = vi.fn(() => "params");
    buildWyAuthenticatedEapiRequest({ ...input, cookie: "MUSIC_U=session; __csrf_token=csrf" }, encrypt);
    expect(encrypt).toHaveBeenCalledWith(input.path, expect.objectContaining({ header: expect.objectContaining({
      os: "pc", MUSIC_U: "session", __csrf: "csrf",
    }) }));
  });

  it("缺失真实登录 Cookie、错误路径和换行注入在加密与网络之前失败", () => {
    const encrypt = vi.fn(() => "params");
    expect(() => buildWyAuthenticatedEapiRequest({ ...input, cookie: "NOT_MUSIC_U=session" }, encrypt)).toThrow(WyAuthExpiredError);
    expect(() => buildWyAuthenticatedEapiRequest({ ...input, path: "/weapi/playlist" }, encrypt)).toThrow("/api/");
    expect(() => buildWyAuthenticatedEapiRequest({ ...input, cookie: "MUSIC_U=session\r\nInjected=x" }, encrypt)).toThrow("Cookie");
    expect(encrypt).not.toHaveBeenCalled();
  });

  it("HTTP 失败、非 JSON 和登录失效保留失败，不把业务 200 当成功", () => {
    const context = { path: input.path, status: 403 };
    expect(() => parseWyAuthenticatedEapiResponse('{"code":200}', context)).toThrow("HTTP 403");
    expect(() => parseWyAuthenticatedEapiResponse('<html>blocked</html>', context)).toThrow("非 JSON");
    expect(() => parseWyAuthenticatedEapiResponse('{"code":301}', { ...context, status: 200 })).toThrow(WyAuthExpiredError);
    expect(parseWyAuthenticatedEapiResponse('{"code":512}', { ...context, status: 200 })).toEqual({ code: 512 });
  });
});
