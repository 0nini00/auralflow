// CachedImage 的 onError 必须触发时解引用最新处理器闭包：
// 错误事件经原生桥异步到达，晚于同次提交的 effect；错误的闭包会把新 uri 的错误
// 当成旧 uri 的错误处理（或不处理）。
const test = require("node:test");
const assert = require("node:assert/strict");
const { React, renderer, host, createNativeRenderer } = require("./helpers/renderNative.cjs");

test("uri 切换后到达的错误事件走新 uri 的处理器（不使用过期闭包）", async () => {
  const FastImage = host("FastImage");
  FastImage.cacheControl = { immutable: "immutable" };
  FastImage.transition = { fade: "fade" };
  let remoteCover = null;
  const h = createNativeRenderer({
    "@d11/react-native-fast-image": FastImage,
    "@/services/cacheService": {
      cacheCover: async () => "file:///new-cached",
      getCachedCover: async () => remoteCover,
    },
    "@/services/logger": { logger: { warn() {} } },
  });
  const { CachedImage } = h.load("src/components/CachedImage.tsx");
  let tree;
  try {
    await renderer.act(async () => { tree = renderer.create(React.createElement(CachedImage, { uri: "https://img.example/first.jpg" })); });
    const firstError = tree.root.findByType("FastImage").props.onError;
    assert.equal(typeof firstError, "function");

    // 切换 uri：effect 重建处理器闭包；第一个 uri 的错误事件此刻才从原生桥到达
    await renderer.act(async () => tree.update(React.createElement(CachedImage, { uri: "https://img.example/second.jpg" })));
    remoteCover = "file:///new-cached";
    await renderer.act(async () => firstError());

    // 新 uri 的离线回退被正确触发（查的是当前 uri 的缓存，回退到其本地文件）
    assert.equal(
      tree.root.findByType("FastImage").props.source.uri,
      "file:///new-cached",
      "迟到错误必须由最新 uri 的处理器处理",
    );
  } finally { if (tree) await renderer.act(async () => tree.unmount()); }
});
