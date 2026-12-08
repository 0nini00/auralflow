const assert = require('node:assert/strict');
const test = require('node:test');
const { createLoader, mobileRequire, deferred } = require('./helpers/loadTs.cjs');

const React = mobileRequire('react');
const { act, create } = mobileRequire('react-test-renderer');
global.IS_REACT_ACT_ENVIRONMENT = true;

const asset = {
  name: 'auralflow-arm64-v8a.apk', size: 1000, sha256: 'a'.repeat(64),
  url: 'https://mirror.invalid/app.apk', fallbackUrl: 'https://release.invalid/app.apk',
};
const info = {
  hasUpdate: true, currentVersion: '1.0.0', latestVersion: '1.1.0',
  releaseName: '更新', releaseUrl: 'https://release.invalid', changelog: '修复下载', apkAssets: [asset],
};

async function fixture(t, options = {}) {
  const downloads = [], installs = [], cacheChecks = [], permissionCalls = [], warnings = [];
  const listeners = new Set();
  let closes = 0, settings = 0, mounted = true;
  const appState = {
    currentState: options.appState ?? 'active',
    addEventListener: (_event, callback) => {
      listeners.add(callback);
      return { remove: () => listeners.delete(callback) };
    },
  };
  const service = {
    getSupportedAbis: async () => ['arm64-v8a'],
    isApkInstallSupported: () => true,
    getApkDownloadPath: name => `/cache/updates/${name}`,
    hasInstallPermission: () => { permissionCalls.push(true); return options.permission?.() ?? Promise.resolve(true); },
    openInstallPermissionSettings: async () => { settings += 1; },
    isApkDownloaded: async (...args) => { cacheChecks.push(args); return options.cached ?? false; },
    installApk: async path => { installs.push(path); if (options.install) await options.install(); return true; },
    downloadApk: (url, path, expected, onProgress, signal) => {
      const pending = deferred();
      downloads.push({ url, path, expected, onProgress, signal, pending });
      return pending.promise;
    },
  };
  const load = createLoader({
    react: React,
    'react-native': {
      AppState: appState, Modal: 'Modal', View: 'View', Text: 'Text', ScrollView: 'ScrollView',
      Pressable: 'Pressable', ActivityIndicator: 'ActivityIndicator', Linking: { openURL: async () => {} },
      StyleSheet: { create: value => value, absoluteFill: {} },
    },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ bottom: 0 }) },
    'lucide-react-native': new Proxy({}, { get: (_, name) => name }),
    '@/components/ui/Button': { Button: 'Button' },
    '@/services/apkInstallService': service,
    '@/services/updateService': { pickApkAssetForDevice: assets => assets[0] ?? null },
    '@/services/logger': { logger: { warn: (...args) => warnings.push(args) } },
    '@/services/themePaletteModel': { withAlpha: () => '#123456' },
    '@/stores/themeStore': {
      useThemeStore: selector => selector({ mode: 'light', systemTheme: 'light', accentColor: 'green' }),
      getResolvedTheme: () => 'light', getThemePalette: () => new Proxy({}, { get: () => '#123456' }),
    },
  });
  const { UpdateModal } = load('src/components/UpdateModal.tsx');
  let props = { visible: true, info, onClose: () => { closes += 1; } };
  let tree;
  await act(async () => { tree = create(React.createElement(UpdateModal, props)); });
  const unmount = async () => {
    if (!mounted) return;
    mounted = false;
    await act(async () => tree.unmount());
  };
  t.after(unmount);
  return {
    tree, downloads, installs, cacheChecks, permissionCalls, warnings, listeners,
    primary: () => tree.root.findAllByType('Button')[0],
    secondary: () => tree.root.findAllByType('Button')[1],
    start: async () => { await act(async () => tree.root.findAllByType('Button')[0].props.onPress()); },
    cancel: async () => { await act(async () => tree.root.findAllByType('Button')[1].props.onPress()); },
    update: async changes => {
      props = { ...props, ...changes };
      await act(async () => tree.update(React.createElement(UpdateModal, props)));
    },
    emitAppState: async state => {
      appState.currentState = state;
      await act(async () => { for (const listener of [...listeners]) listener(state); });
    },
    text: () => JSON.stringify(tree.toJSON()),
    closes: () => closes, settings: () => settings, unmount,
  };
}

test('取消后立即重试，旧完成和旧进度不能安装或覆盖新任务', async t => {
  const h = await fixture(t);
  await h.start();
  const old = h.downloads[0];
  await h.cancel();
  await h.start();
  const current = h.downloads[1];
  await act(async () => current.onProgress({ bytesWritten: 200, contentLength: 1000 }));
  await act(async () => { old.onProgress({ bytesWritten: 900, contentLength: 1000 }); old.pending.resolve(); });
  assert.equal(h.primary().props.label, '下载中 20%');
  assert.deepEqual(h.installs, []);
  assert.equal(old.signal?.aborted, true);
  assert.equal(current.signal?.aborted, false);
  assert.equal(current.expected, asset);
  assert.equal(h.cacheChecks[1][1], asset);
  await act(async () => current.pending.resolve());
  assert.equal(h.installs.length, 1);
  assert.equal(h.primary().props.label, '已交给系统安装器');
});

test('旧请求失败不会切换下载源或清空新任务的互斥标记', async t => {
  const h = await fixture(t);
  await h.start();
  await h.cancel();
  await h.start();
  await act(async () => h.downloads[0].pending.reject(new Error('旧任务失败')));
  await h.start();
  assert.equal(h.downloads.length, 2);
  assert.equal(h.warnings.length, 0);
  assert.match(h.primary().props.label, /下载中/);
  assert.deepEqual(h.installs, []);
});

test('权限检查尚未返回时双击只创建一次尝试，取消后不能打开系统权限页', async t => {
  const permission = deferred();
  const h = await fixture(t, { permission: () => permission.promise });
  const press = h.primary().props.onPress;
  await act(async () => { press(); press(); });
  assert.equal(h.permissionCalls.length, 1);
  await h.cancel();
  await act(async () => permission.resolve(false));
  assert.equal(h.settings(), 0);
  assert.equal(h.downloads.length, 0);
  assert.equal(h.installs.length, 0);
});

for (const transition of ['unmount', 'hidden', 'new-info', 'close']) {
  test(`${transition} 后迟到下载不得换源、写状态或安装`, async t => {
    const h = await fixture(t);
    await h.start();
    const old = h.downloads[0];
    if (transition === 'unmount') await h.unmount();
    if (transition === 'hidden') await h.update({ visible: false });
    if (transition === 'new-info') await h.update({ info: { ...info, latestVersion: '1.2.0' } });
    if (transition === 'close') await act(async () => h.tree.root.findByType('Modal').props.onRequestClose());
    await act(async () => { old.onProgress({ bytesWritten: 800, contentLength: 1000 }); old.pending.resolve(); });
    assert.equal(old.signal?.aborted, true);
    assert.deepEqual(h.installs, []);
    assert.equal(h.downloads.length, 1);
    if (transition === 'new-info') assert.match(h.primary().props.label, /^下载并安装/);
  });
}

test('后台下载完成保持待安装，回到前台只打开一次系统安装器', async t => {
  const h = await fixture(t);
  await h.start();
  await h.emitAppState('background');
  await act(async () => h.downloads[0].pending.resolve());
  assert.deepEqual(h.installs, []);
  assert.match(h.text(), /已下载/);
  assert.equal(h.listeners.size, 1);
  await h.emitAppState('active');
  await h.emitAppState('active');
  assert.equal(h.installs.length, 1);
  assert.equal(h.listeners.size, 0);
  assert.equal(h.primary().props.label, '已交给系统安装器');
});

test('等待前台时取消，解绑监听且以后回前台不再安装', async t => {
  const h = await fixture(t, { appState: 'background' });
  await h.start();
  await act(async () => h.downloads[0].pending.resolve());
  await h.cancel();
  await h.emitAppState('active');
  assert.deepEqual(h.installs, []);
  assert.equal(h.listeners.size, 0);
});

for (const transition of ['unmount', 'hidden', 'new-info']) {
  test(`等待前台期间 ${transition} 后必须解绑监听且不能安装`, async t => {
    const h = await fixture(t, { appState: 'background', cached: true });
    await h.start();
    assert.equal(h.listeners.size, 1);
    assert.deepEqual(h.downloads, []);
    if (transition === 'unmount') await h.unmount();
    if (transition === 'hidden') await h.update({ visible: false });
    if (transition === 'new-info') await h.update({ info: { ...info, latestVersion: '1.2.0' } });
    await h.emitAppState('active');
    assert.equal(h.listeners.size, 0);
    assert.deepEqual(h.installs, []);
  });
}

test('镜像失败可改用直连，但旧源进度不能回写当前源', async t => {
  const h = await fixture(t);
  await h.start();
  await act(async () => h.downloads[0].onProgress({ bytesWritten: 800, contentLength: 1000 }));
  await act(async () => h.downloads[0].pending.reject(new Error('镜像不可用')));
  assert.equal(h.downloads.length, 2);
  assert.equal(h.downloads[1].url, asset.fallbackUrl);
  assert.equal(h.primary().props.label, '下载中 0%');
  await act(async () => h.downloads[1].onProgress({ bytesWritten: 200, contentLength: 1000 }));
  await act(async () => h.downloads[0].onProgress({ bytesWritten: 900, contentLength: 1000 }));
  assert.equal(h.primary().props.label, '下载中 20%');
  await act(async () => h.downloads[1].pending.resolve());
  await act(async () => h.downloads[0].onProgress({ bytesWritten: 100, contentLength: 1000 }));
  assert.equal(h.installs.length, 1);
  assert.equal(h.primary().props.label, '已交给系统安装器');
});

test('旧安装器应答晚到不能结束重新打开弹窗后的下载', async t => {
  const install = deferred();
  const h = await fixture(t, { install: () => install.promise });
  await h.start();
  await act(async () => h.downloads[0].pending.resolve());
  assert.equal(h.installs.length, 1);
  await h.update({ visible: false });
  await h.update({ visible: true });
  await h.start();
  await act(async () => { install.resolve(); h.downloads[1].onProgress({ bytesWritten: 300, contentLength: 1000 }); });
  assert.equal(h.primary().props.label, '下载中 30%');
  await h.start();
  assert.equal(h.downloads.length, 2);
});
