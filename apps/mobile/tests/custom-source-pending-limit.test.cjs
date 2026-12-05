const test = require("node:test");
const assert = require("node:assert/strict");
const { createLoader, mobileRequire } = require("./helpers/loadTs.cjs");

// RN 侧（customSourceRuntime）的在途 HTTP 行为：正常负载全部代理、无一被上限误伤。
// WebView 侧 httpPending 封顶与回调抛错由 bridge-http-response-callback-throw.test.cjs 覆盖。
const song = { id: "1", source: "wy", name: "测试曲", singer: "歌手", albumName: "专辑" };
const header = "/*\n * @name 测试源\n * @version 1.0.0\n */\n";
const wy = () => ({ wy: { type: "music", actions: ["musicUrl"], qualitys: ["128k"] } });
const api = { id: "pending-limit", name: "测试源", description: "", script: `${header}// fixture`, enabled: true,
  allowShowUpdateAlert: true, testStatus: "idle", updateStatus: "idle", createdAt: 1, updatedAt: 1 };

function fixture() {
  const sent = [];
  let handlers;
  // 默认 fetch 直接成功返回小响应；单测可覆盖为挂起或超大响应
  globalThis.fetch = async () => ({
    url: "https://example.com/data",
    status: 200,
    statusText: "OK",
    headers: new Headers(),
    text: async () => "{}",
  });
  const load = createLoader({
    "crypto-js": mobileRequire("crypto-js"),
    "@/services/customSourceWebViewBridge": {
      setLxBridgeHandlers: next => { handlers = next; },
      waitForBridge: async () => {},
      sendToWebView: msg => {
        sent.push(msg);
        if (msg.type === "run") {
          handlers.onMessage({ type: "inited", rid: msg.rid, sources: { sources: wy() }, updateAlert: undefined });
        }
        if (msg.type === "request") {
          // 脚本发起 lx.request → 桥路由 http → RN fetch 立即返回 → 回 request-response 结束取链
          handlers.onMessage({ type: "http", rid: msg.rid, id: `http-${msg.id}`, ownerId: msg.id, url: "https://example.com/data", options: {} });
          handlers.onMessage({
            type: "http-response", rid: msg.rid, id: `http-${msg.id}`,
            response: { statusCode: 200, statusMessage: "OK", headers: {}, bytes: 0, raw: "{}", body: {} }, body: {},
          });
          handlers.onMessage({ type: "request-response", rid: msg.rid, id: msg.id, result: "https://example.com/song.mp3" });
        }
      },
    },
    "@/utils/fetchWithTimeout": { fetchWithTimeout: async () => { throw new Error("unused"); } },
    "./hiddenSourceSearchers": { hiddenSourceSearchers: [] },
    "./streamProbe": { probeStreamUrl: async () => ({ ok: true }) },
  });
  const runtime = load("src/services/customSourceRuntime.ts");
  return { runtime, sent };
}

test("RN 侧正常负载走代理且不被上限误伤", async () => {
  const h = fixture();
  const result = await h.runtime.requestCustomSourceMusicUrl(api, song, "128k");
  assert.equal(result.url, "https://example.com/song.mp3");
  // 夹具把 request 直接折成 http-response：正常取链必有 request 消息且无拒绝
  const proxied = h.sent.filter(msg => msg.type === "request");
  const rejected = h.sent.filter(msg => msg.type === "http-response" && /并发请求过多/.test(msg.error ?? ""));
  assert.ok(proxied.length >= 1, "正常取链应发出 request");
  assert.equal(rejected.length, 0, "正常负载远低于 64 条上限，不应触发拒绝");
  h.runtime.invalidateRuntimeCache(api.id);
});

test("RN 侧响应体超过大小上限时代理拒绝并回传可读错误", async () => {
  // 超大响应 + 不自动完成取链的夹具：请求 settle 会 abort 在途 fetch，掩盖超限错误
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    url: "https://example.com/big",
    status: 200,
    statusText: "OK",
    headers: new Headers({ "content-length": String(9 * 1024 * 1024) }),
    text: async () => "",
  });
  const sent = [];
  let handlers;
  const load = createLoader({
    "crypto-js": mobileRequire("crypto-js"),
    "@/services/customSourceWebViewBridge": {
      setLxBridgeHandlers: next => { handlers = next; },
      waitForBridge: async () => {},
      sendToWebView: msg => {
        sent.push(msg);
        if (msg.type === "run") handlers.onMessage({ type: "inited", rid: msg.rid, sources: { sources: wy() }, updateAlert: undefined });
        if (msg.type === "request") {
          handlers.onMessage({ type: "http", rid: msg.rid, id: `http-${msg.id}`, ownerId: msg.id, url: "https://example.com/data", options: {} });
        }
      },
    },
    "@/utils/fetchWithTimeout": { fetchWithTimeout: async () => { throw new Error("unused"); } },
    "./hiddenSourceSearchers": { hiddenSourceSearchers: [] },
    "./streamProbe": { probeStreamUrl: async () => ({ ok: true }) },
  });
  const runtime = load("src/services/customSourceRuntime.ts");
  try {
    await new Promise(setImmediate);
    await new Promise(setImmediate);
    const pending = runtime.requestCustomSourceMusicUrl(api, song, "128k");
    await new Promise(resolve => setTimeout(resolve, 50));
    const rejected = sent.filter(msg => msg.type === "http-response" && /响应过大/.test(msg.error ?? ""));
    assert.equal(rejected.length, 1, `超限应回传错误，实际：${JSON.stringify(sent.map(m => [m.type, m.error]))}`);
    runtime.invalidateRuntimeCache(api.id);
    await assert.rejects(pending, /取链超时|取消|响应过大|已释放/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
