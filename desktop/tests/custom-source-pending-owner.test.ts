import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCustomSourceAccess } from "../src/services/customSourceAccess";
import type { CustomSourceItem, MusicInfo } from "@lx/core";

const network = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("../src/services/outboundHttp", () => ({ outboundRequest: network.request }));
vi.mock("../src/utils/compression", () => ({
  deflateBytes: vi.fn(), inflateBytes: vi.fn(), zlibFormatFromOptions: vi.fn(() => "deflate"),
}));
import { requestCustomSourceMusicUrl, invalidateRuntimeCache } from "../src/services/customSourceRuntime";

const song: MusicInfo = { id: "1", source: "wy", name: "测试曲", singer: "歌手" };
const initialized = `
  lx.send(lx.EVENT_NAMES.inited, { sources: { wy: { type: 'music', actions: ['musicUrl'], qualitys: ['128k'] } } });
`;
function api(script: string): CustomSourceItem {
  return { id: "pending-owner-test", name: "测试源", description: "", script, enabled: true,
    allowShowUpdateAlert: true, createdAt: 1, updatedAt: 1, testStatus: "idle", updateStatus: "idle" };
}
let enabled: boolean;
let access: ReturnType<typeof createCustomSourceAccess>;
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("window", globalThis);
  network.request.mockReset();
  enabled = true;
  access = createCustomSourceAccess(() => enabled);
});
afterEach(() => {
  access.invalidate();
  invalidateRuntimeCache("pending-owner-test");
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/**
 * 永不结束的出站请求：绑定到 runtime 传入的取消信号上，runtime dispose 时随之中止。
 * 不绑定的话它会一直占着 httpLimiter 的名额（上限 3），让后续用例 acquire 不到许可而挂住。
 */
function pendingUntilAborted() {
  return (_url: string, options?: { signal?: AbortSignal }) => new Promise((_resolve, reject) => {
    options?.signal?.addEventListener(
      "abort",
      () => reject(Object.assign(new Error("cancelled"), { name: "AbortError" })),
      { once: true },
    );
  });
}

function okResponse() {
  return { status: 200, statusText: "OK", headers: {}, base64: () => "", text: async () => "" };
}

describe("取链结束的 runtime 驱逐判定", () => {
  it("脚本的后台长请求不算取链在途：取链完成后 runtime 保留在缓存中复用", async () => {
    // 初始化时脚本发起的 background 请求永不结束（直到 runtime 被 dispose）；取链不再发 HTTP
    network.request.mockImplementation(pendingUntilAborted());
    const source = api(`${initialized}
      lx.request('https://example.com/background', {}, () => {});
      lx.on(lx.EVENT_NAMES.request, () => Promise.resolve('https://example.com/song.mp3'));
    `);

    const first = await requestCustomSourceMusicUrl(source, song, "128k", access.capture());
    expect(first.url).toBe("https://example.com/song.mp3");
    expect(network.request).toHaveBeenCalledTimes(1);

    // 第二次播放命中缓存的 runtime：不重新执行脚本（后台请求仍在途也不驱逐）
    const second = await requestCustomSourceMusicUrl(source, song, "128k", access.capture());
    expect(second.url).toBe("https://example.com/song.mp3");
    expect(network.request).toHaveBeenCalledTimes(1);
  });

  it("取链正常完成但本次取链发起的 HTTP 仍在途：runtime 被驱逐（判定必须在清除 owner 之前）", async () => {
    // 脚本先发起一个取链 HTTP（直到 runtime 被 dispose 才结束），随后 resolve 取链结果：
    // 取链成功返回时它发起的 HTTP 仍在途，runtime 不能回空闲池。
    network.request.mockImplementation(pendingUntilAborted());
    const source = api(`${initialized}
      lx.on(lx.EVENT_NAMES.request, () => {
        lx.request('https://example.com/chain-still-pending', {}, () => {});
        return Promise.resolve('https://example.com/song.mp3');
      });
    `);

    const first = await requestCustomSourceMusicUrl(source, song, "128k", access.capture());
    expect(first.url).toBe("https://example.com/song.mp3");
    expect(network.request).toHaveBeenCalledTimes(1);

    // 第二次播放：runtime 已被逐出，脚本重新执行并再次发起 HTTP
    const second = await requestCustomSourceMusicUrl(source, song, "128k", access.capture());
    expect(second.url).toBe("https://example.com/song.mp3");
    expect(network.request).toHaveBeenCalledTimes(2);
  });

  it("取链请求本身在途时 runtime 被驱逐：下一次播放重新执行脚本", async () => {
    // 取链请求挂着不完成（真实 outboundRequest 在 abort 时会拒绝，mock 保持一致）
    network.request.mockImplementation((_url, options) => new Promise((_resolve, reject) => {
      (options.signal as AbortSignal | undefined)?.addEventListener(
        "abort", () => reject(Object.assign(new Error("cancelled"), { name: "AbortError" })), { once: true },
      );
    }));
    const source = api(`${initialized}
      lx.on(lx.EVENT_NAMES.request, () => new Promise(resolve => lx.request('https://example.com/chain', {}, () => resolve('https://example.com/song.mp3'))));
    `);
    const controller = new AbortController();
    const outcome = requestCustomSourceMusicUrl(source, song, "128k", access.capture(), undefined, undefined, controller.signal)
      .then(() => "success", (error) => error.name);
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(await outcome).toBe("AbortError");

    // abort 后 runtime 被逐出：下一次播放重新初始化脚本、再次发起 HTTP
    network.request.mockImplementation(async () => ({ status: 200, statusText: "OK", headers: {}, base64: () => "", text: async () => "" }));
    await requestCustomSourceMusicUrl(source, song, "128k", access.capture());
    expect(network.request).toHaveBeenCalledTimes(2);
  });
});
