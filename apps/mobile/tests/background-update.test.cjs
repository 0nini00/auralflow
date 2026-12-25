const assert = require("node:assert/strict");
const test = require("node:test");
const { createLoader, deferred, mobileRequire } = require("./helpers/loadTs.cjs");

const makeAsset = (version) => ({
  name: `AuralFlow-v${version}-arm64-v8a.apk`,
  url: `https://mirror.invalid/AuralFlow-v${version}-arm64-v8a.apk`,
  fallbackUrl: `https://github.invalid/AuralFlow-v${version}-arm64-v8a.apk`,
  size: 1024 * 1024,
  sha256: "b".repeat(64),
});

const makeInfo = (version) => ({
  hasUpdate: true,
  currentVersion: "1.2.5",
  latestVersion: version,
  releaseUrl: `https://github.invalid/releases/tag/v${version}`,
  releaseName: `AuralFlow v${version}`,
  changelog: `更新至 ${version}`,
  apkAssets: [makeAsset(version)],
});

function setup(options = {}) {
  const storage = new Map(Object.entries(options.storage ?? {}));
  const toasts = [];
  const downloads = [];
  let wifi = options.wifi ?? true;
  let cached = options.cached ?? false;

  const load = createLoader({
    zustand: mobileRequire("zustand"),
    "@react-native-async-storage/async-storage": {
      __esModule: true,
      default: {
        getItem: async (key) => {
          if (options.getItemImpl) return options.getItemImpl(key, storage);
          return storage.get(key) ?? null;
        },
        setItem: async (key, value) => {
          if (options.setItemImpl) return options.setItemImpl(key, value, storage);
          storage.set(key, value);
        },
      },
    },
    "@/components/ui/Toast": {
      showToast: (message, opts) => {
        toasts.push({ message, opts });
        return toasts.length;
      },
    },
    "@/services/logger": {
      logger: { info() {}, warn() {}, error() {}, debug() {} },
    },
    "@/services/updateService": {
      checkForUpdates: async () => {
        if (options.checkImpl) return options.checkImpl();
        return options.updateInfo ?? makeInfo("1.2.6");
      },
      pickApkAssetForDevice: (assets) => assets[0] ?? null,
    },
    "@/services/apkInstallService": {
      isApkInstallSupported: () => true,
      getSupportedAbis: async () => ["arm64-v8a"],
      getApkDownloadPath: (name) => `/cache/updates/${name}`,
      isApkDownloaded: async () => cached,
      isWifiConnected: async () => wifi,
      downloadApk: async (url, path, integrity, onProgress, signal) => {
        downloads.push({ url, path, integrity, signal });
        if (options.downloadImpl) {
          return options.downloadImpl(url, path, integrity, onProgress, signal);
        }
        onProgress({ bytesWritten: integrity.size, contentLength: integrity.size });
        cached = true;
      },
    },
  });

  const mod = load("src/stores/updateStore.ts");
  mod.__resetMobileUpdateStoreForTests();
  return {
    ...mod,
    storage,
    toasts,
    downloads,
    setWifi: (next) => { wifi = next; },
    setCached: (next) => { cached = next; },
  };
}

test("默认仅 Wi-Fi 策略：Wi-Fi 下静默后台下载并轻提示立即安装，非 Wi-Fi 下不消耗流量", async () => {
  const hWifi = setup({ wifi: true });
  await hWifi.useUpdateStore.getState().startBackgroundCheck();
  assert.equal(hWifi.useUpdateStore.getState().autoDownloadMode, "wifi");
  assert.equal(hWifi.downloads.length, 1);
  assert.equal(hWifi.useUpdateStore.getState().downloadPhase, "ready");
  assert.equal(hWifi.useUpdateStore.getState().modalVisible, false);
  assert.equal(hWifi.toasts.length, 1);
  assert.equal(hWifi.toasts[0].opts.actionLabel, "立即安装");
  hWifi.toasts[0].opts.onAction();
  assert.equal(hWifi.useUpdateStore.getState().modalVisible, true);

  const hCell = setup({ wifi: false });
  await hCell.useUpdateStore.getState().startBackgroundCheck();
  assert.equal(hCell.downloads.length, 0, "默认仅 Wi-Fi 时移动网络不得自动下载");
  assert.equal(hCell.useUpdateStore.getState().downloadPhase, "idle");
  assert.equal(hCell.toasts.length, 1);
  assert.match(hCell.toasts[0].message, /非 Wi-Fi/);
  assert.equal(hCell.toasts[0].opts.actionLabel, "查看更新");
});

test("切换为所有网络（always）时移动网络也会后台静默下载；切换为关闭（off）时不自动下载且配置持久化", async () => {
  const hAlways = setup({ wifi: false });
  await hAlways.useUpdateStore.getState().setAutoDownloadMode("always");
  assert.match(hAlways.storage.get(hAlways.UPDATE_SETTINGS_KEY), /"always"/);
  await hAlways.useUpdateStore.getState().startBackgroundCheck();
  assert.equal(hAlways.downloads.length, 1);
  assert.equal(hAlways.useUpdateStore.getState().downloadPhase, "ready");
  assert.equal(hAlways.toasts[0].opts.actionLabel, "立即安装");

  const hOff = setup({
    wifi: true,
    storage: {
      [hAlways.UPDATE_SETTINGS_KEY]: JSON.stringify({ v: 1, autoDownloadMode: "off" }),
    },
  });
  await hOff.useUpdateStore.getState().startBackgroundCheck();
  assert.equal(hOff.useUpdateStore.getState().autoDownloadMode, "off");
  assert.equal(hOff.downloads.length, 0);
  assert.equal(hOff.toasts[0].opts.actionLabel, "查看更新");
});

test("本地已存在通过校验的完整安装包时，即使非 Wi-Fi 或关闭自动下载也直接轻提示立即安装", async () => {
  const h = setup({
    wifi: false,
    cached: true,
    storage: {
      "auralflow.mobile.updateSettings": JSON.stringify({ v: 1, autoDownloadMode: "off" }),
    },
  });
  await h.useUpdateStore.getState().startBackgroundCheck();
  assert.equal(h.downloads.length, 0);
  assert.equal(h.useUpdateStore.getState().downloadPhase, "ready");
  assert.equal(h.toasts[0].opts.actionLabel, "立即安装");
});

test("startBackgroundCheck 早期 await 阶段被 cancelBackgroundDownload 取消后不得启动并发下载", async () => {
  const checkGate = deferred();
  const h = setup({
    wifi: true,
    checkImpl: () => checkGate.promise,
  });

  const task = h.useUpdateStore.getState().startBackgroundCheck();
  await Promise.resolve();
  // 在 checkForUpdates 尚未返回时前台取消后台任务
  h.useUpdateStore.getState().cancelBackgroundDownload();
  checkGate.resolve(makeInfo("1.2.6"));
  await task;

  assert.equal(h.downloads.length, 0, "取消后不得启动后台 downloadApk");
  assert.equal(h.toasts.length, 0);
});

test("发现更新版本或 openModal 切换版本时重置旧 ready 态并中止旧后台下载", async () => {
  const downloadGate = deferred();
  let abortedSignal = null;
  let currentInfo = makeInfo("1.2.6");
  const h = setup({
    wifi: true,
    checkImpl: async () => currentInfo,
    downloadImpl: async (_url, _path, _integrity, _onProgress, signal) => {
      abortedSignal = signal;
      await downloadGate.promise;
    },
  });

  // 启动 v1.2.6 后台下载（挂起）
  const bgTask = h.useUpdateStore.getState().startBackgroundCheck();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(h.useUpdateStore.getState().downloadPhase, "downloading");

  // 手动打开 v1.2.7 弹窗：必须立即中止旧下载并重置状态
  h.useUpdateStore.getState().openModal(makeInfo("1.2.7"));
  assert.equal(abortedSignal?.aborted, true);
  assert.equal(h.useUpdateStore.getState().downloadPhase, "idle");
  assert.equal(h.useUpdateStore.getState().info?.latestVersion, "1.2.7");

  // 旧下载晚到完成不得把 v1.2.7 误写为 ready
  downloadGate.resolve();
  await bgTask;
  assert.equal(h.useUpdateStore.getState().downloadPhase, "idle");

  // 即使先前某版本是 ready，重新 startBackgroundCheck 发现更高版本且当前非 Wi-Fi 时必须清掉旧 ready 态
  h.useUpdateStore.setState({ info: makeInfo("1.2.6"), modalVisible: false, downloadPhase: "ready" });
  h.setWifi(false);
  currentInfo = makeInfo("1.2.8");
  await h.useUpdateStore.getState().startBackgroundCheck();
  assert.equal(h.useUpdateStore.getState().info?.latestVersion, "1.2.8");
  assert.equal(h.useUpdateStore.getState().downloadPhase, "idle");
});

test("loadSettings 迟到不覆盖用户刚切换的策略；持久化失败时回滚并弹错误 Toast；切 off 中止在途下载", async () => {
  const readGate = deferred();
  const h = setup({
    getItemImpl: () => readGate.promise,
  });

  const loading = h.useUpdateStore.getState().loadSettings();
  await h.useUpdateStore.getState().setAutoDownloadMode("always");
  readGate.resolve(JSON.stringify({ v: 1, autoDownloadMode: "off" }));
  await loading;
  assert.equal(h.useUpdateStore.getState().autoDownloadMode, "always", "旧读盘结果不得覆盖用户新选择");

  // 写入失败回滚并弹错误 Toast
  const hFail = setup({
    setItemImpl: async () => { throw new Error("disk full"); },
  });
  await hFail.useUpdateStore.getState().setAutoDownloadMode("always");
  assert.equal(hFail.useUpdateStore.getState().autoDownloadMode, "wifi");
  assert.equal(hFail.toasts.length, 1);
  assert.equal(hFail.toasts[0].opts.kind, "error");
  assert.match(hFail.toasts[0].message, /disk full/);

  // 切到 off 时中止在途后台下载
  const dlGate = deferred();
  let dlSignal = null;
  const hOffCancel = setup({
    wifi: true,
    downloadImpl: async (_url, _path, _integrity, _onProgress, signal) => {
      dlSignal = signal;
      await dlGate.promise;
    },
  });
  const bg = hOffCancel.useUpdateStore.getState().startBackgroundCheck();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(hOffCancel.useUpdateStore.getState().downloadPhase, "downloading");
  await hOffCancel.useUpdateStore.getState().setAutoDownloadMode("off");
  assert.equal(dlSignal?.aborted, true);
  assert.equal(hOffCancel.useUpdateStore.getState().downloadPhase, "idle");
  dlGate.resolve();
  await bg;
});

test("镜像源失败自动回退直连成功；全源失败正确落入 failed 并记录错误原因", async () => {
  const hFallback = setup({
    wifi: true,
    downloadImpl: async (url, _path, integrity, onProgress) => {
      if (url.includes("mirror.invalid")) throw new Error("mirror 502");
      onProgress({ bytesWritten: integrity.size, contentLength: integrity.size });
    },
  });
  await hFallback.useUpdateStore.getState().startBackgroundCheck();
  assert.equal(hFallback.downloads.length, 2);
  assert.equal(hFallback.useUpdateStore.getState().downloadPhase, "ready");

  const hAllFail = setup({
    wifi: true,
    downloadImpl: async () => { throw new Error("network down"); },
  });
  await hAllFail.useUpdateStore.getState().startBackgroundCheck();
  assert.equal(hAllFail.downloads.length, 2);
  assert.equal(hAllFail.useUpdateStore.getState().downloadPhase, "failed");
  assert.equal(hAllFail.useUpdateStore.getState().downloadError, "network down");
  assert.equal(hAllFail.toasts.length, 0);
});
