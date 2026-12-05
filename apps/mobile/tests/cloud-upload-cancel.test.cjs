const test = require("node:test");
const assert = require("node:assert/strict");
const { createLoader } = require("./helpers/loadTs.cjs");

const FILE = {
  uri: "content://downloads/document/42",
  fileName: "晴天.flac", mimeType: "audio/flac", size: 1000,
  title: "晴天", artist: "周杰伦", album: "叶惠美", durationMs: 269_000,
};
const COOKIE = "MUSIC_U=FAKE";

// 取消必须在 weapi 请求途中生效（不再是阶段边界）：postWyWeapi 收到的 signal
// 在 isCancelled() 变真后被 abort。
function setup({ cancelAfter } = {}) {
  const requests = [];
  let cancelled = false;
  const native = {
    pickAudioFiles: async () => [FILE],
    computeMd5: async () => "0123456789abcdef0123456789abcdef",
    uploadFile: async () => null,
    cancelUpload: async () => true,
  };
  const load = createLoader({
    "react-native": { NativeModules: { CloudUploadModule: native }, Platform: { OS: "android" } },
    "@/utils/fetchWithTimeout": {
      fetchWithTimeout: async () => Response.json({ upload: ["https://nos.example/upload/"] }),
    },
    "./wyAccountService": { getWyCookie: async () => COOKIE },
    "./wyPlaylistService": {
      postWyWeapi: async (path, payload, cookie, options) => {
        requests.push({ path, signal: options?.signal });
        assert.ok(options?.signal instanceof AbortSignal, `${path} 必须携带取消 signal`);
        if (cancelAfter !== undefined && requests.length >= cancelAfter) cancelled = true;
        // 模拟慢请求：signal abort 时立即拒绝
        await new Promise((resolve, reject) => {
          if (options.signal.aborted) return reject(Object.assign(new Error("请求已取消"), { name: "AbortError" }));
          options.signal.addEventListener("abort", () => reject(Object.assign(new Error("请求已取消"), { name: "AbortError" })), { once: true });
          setTimeout(resolve, 200);
        });
        if (path === "/nos/token/alloc") {
          return { code: 200, result: { token: "t", objectKey: "k", resourceId: "r" } };
        }
        return { code: 200, needUpload: false, songId: "9001" };
      },
    },
  });
  return {
    api: load("src/services/cloudUploadService.ts"),
    requests,
    callbacks: () => ({
      uploadId: "u1", onPhase() {}, onProgress() {},
      isCancelled: () => cancelled,
    }),
  };
}

test("四个 weapi 请求全部携带取消 signal", async () => {
  const h = setup();
  const outcome = await h.api.uploadCloudAudio(FILE, h.callbacks());
  assert.deepEqual(h.requests.map(request => request.path), [
    "/cloud/upload/check", "/nos/token/alloc", "/upload/cloud/info/v2", "/cloud/pub/v2",
  ]);
  assert.deepEqual(outcome, { songId: "9001", needUpload: false });
});

test("请求途中取消会中断该请求并向上抛错", async () => {
  const h = setup({ cancelAfter: 1 });
  await assert.rejects(
    h.api.uploadCloudAudio(FILE, h.callbacks()),
    error => error.name === "AbortError" || /取消/.test(error.message),
  );
  // 请求发起后即被取消：后续阶段不再发新请求
  assert.equal(h.requests.length, 1);
});
