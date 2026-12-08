const assert = require('node:assert/strict');
const test = require('node:test');
const { createLoader } = require('./helpers/loadTs.cjs');

const asset = { name: 'app-arm64-v8a.apk', size: 2048, browser_download_url: 'https://github.com/0nini00/auralflow/releases/download/v9/app.apk' };
function check(assets) {
  return createLoader({
    './mobileVersion': { CURRENT_VERSION: '1.0.0' },
    '@/utils/fetchWithTimeout': { fetchWithTimeout: async () => Response.json({ tag_name: 'v9', assets }) },
  })('src/services/updateService.ts').checkForUpdates();
}

test('Release资产SHA256传给下载链路，直连与镜像共享同一校验值', async () => {
  const result = await check([{ ...asset, digest: `sha256:${'AB'.repeat(32)}` }]);
  assert.equal(result.apkAssets[0].sha256, 'ab'.repeat(32));
  assert.equal(result.apkAssets[0].size, 2048);
  assert.equal(result.apkAssets[0].fallbackUrl, asset.browser_download_url);
});
test('旧发布无摘要保持大小校验，非APK资产不参与解析', async () => {
  const result = await check([{ ...asset, digest: null }, { name: 'desktop.exe', digest: 'not-an-apk-digest' }]);
  assert.equal(result.apkAssets.length, 1);
  assert.equal(result.apkAssets[0].sha256, undefined);
});
test('错误摘要不得静默丢弃并降级为无校验下载', async () => {
  await assert.rejects(check([{ ...asset, digest: 'sha256:invalid' }]), /SHA-256/);
});
