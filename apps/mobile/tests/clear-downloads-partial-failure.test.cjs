const test = require("node:test");
const assert = require("node:assert/strict");
const { createLoader } = require("./helpers/loadTs.cjs");

const DIRECTORY = "/mock/doc/auralflow/downloads";

// clearDownloadedFiles 的失败路径：部分文件删除失败必须显式上抛（含文件名清单），
// 不能伪装成清空成功；store 侧的调用方（clearDownloads）能承受 reject 并展示 error。

function loadService(files, failUnlink) {
  const load = createLoader({
    "react-native": { NativeModules: {}, Platform: { OS: "android" } },
    "@react-native-async-storage/async-storage": { getItem: async () => null, setItem: async () => {} },
    "react-native-fs": {
      DocumentDirectoryPath: "/mock/doc",
      exists: async raw => {
        const p = raw.replace(/^file:\/\//, "");
        return p === DIRECTORY || files.has(p);
      },
      readDir: async dir => [...files.keys()].filter(p => p.startsWith(`${dir}/`))
        .map(p => ({ name: p.split("/").at(-1), path: p, isFile: () => true })),
      unlink: async p => {
        if (failUnlink?.(p)) throw new Error("Mock unlink denied");
        if (!files.delete(p)) throw new Error("ENOENT");
      },
    },
    "./musicApi": { parseUrl: async () => ({ url: "https://x", quality: "320k" }), buildStreamHeaders: () => ({}) },
    "./playerService": {
      resolveUrlWithCustomSource: async () => { throw new Error("unused"); },
      resolveCloudSongUrl: async () => ({ url: "https://x", quality: "320k" }),
    },
    "./hiddenFallbackService": { resolveHiddenFallback: async () => null },
    "./streamProbe": { probeStreamUrl: async () => ({ ok: true }) },
  });
  return load("src/services/downloadService.ts");
}

test("全部删除成功时不抛错且目录清空", async () => {
  const files = new Map([
    [`${DIRECTORY}/wy-1-320k.mp3`, "a"],
    [`${DIRECTORY}/wy-1-320k.lrc`, "l"],
  ]);
  const service = loadService(files, null);
  await service.clearDownloadedFiles();
  assert.equal(files.size, 0);
});

test("部分文件删除失败时显式抛错并列出残留文件", async () => {
  const files = new Map([
    [`${DIRECTORY}/wy-1-320k.mp3`, "a"],
    [`${DIRECTORY}/wy-2-320k.mp3`, "b"],
    [`${DIRECTORY}/wy-3-320k.mp3`, "c"],
  ]);
  const service = loadService(files, p => p.includes("wy-2"));
  await assert.rejects(service.clearDownloadedFiles(), error => {
    assert.match(error.message, /wy-2-320k\.mp3/);
    assert.match(error.message, /Mock unlink denied/);
    // 其余文件不受影响：能删的仍然删掉
    assert.equal(files.size, 1);
    assert.ok(files.has(`${DIRECTORY}/wy-2-320k.mp3`));
    return true;
  });
});

test("目录不存在时直接返回", async () => {
  const files = new Map();
  const service = loadService(files, null);
  await service.clearDownloadedFiles();
  assert.equal(files.size, 0);
});
