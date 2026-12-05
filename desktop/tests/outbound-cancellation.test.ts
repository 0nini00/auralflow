import { beforeEach, expect, it, vi } from 'vitest';
const bridge = vi.hoisted(() => ({
  register: vi.fn(async () => undefined),
  proxy: vi.fn(async () => ({ status: 200, statusText: 'OK', headers: {}, body: '' })),
  cancel: vi.fn(async () => undefined),
}));
vi.mock('@lx/tauri-bridge', () => ({
  registerProxyHttpRequest: bridge.register,
  proxyHttpRequest: bridge.proxy,
  cancelProxyHttpRequest: bridge.cancel,
}));
import { outboundRequest } from '../src/services/outboundHttp';

beforeEach(() => {
  bridge.register.mockClear();
  bridge.proxy.mockClear().mockImplementation(async () => ({ status: 200, statusText: 'OK', headers: {}, body: '' }));
  bridge.cancel.mockClear();
});

it('取消真正送达 Rust，等待请求退出后才释放调用方', async () => {
  let finish!: (value: unknown) => void;
  bridge.proxy.mockImplementation(async () => new Promise(resolve => { finish = resolve; }));
  const controller = new AbortController();
  const pending = outboundRequest('https://example.com', { signal: controller.signal });
  const outcome = pending.then(() => 'success', error => error.name);
  await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
  controller.abort();
  expect(bridge.cancel).toHaveBeenCalledWith(expect.any(String));
  expect(await Promise.race([outcome, Promise.resolve('pending')])).toBe('pending');
  finish({ status: 200, statusText: 'OK', headers: {}, body: '' });
  expect(await outcome).toBe('AbortError');
});

it('预先取消的请求不进入 IPC', async () => {
  const controller = new AbortController();
  controller.abort();
  await expect(outboundRequest('https://example.com', { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
  expect(bridge.register).not.toHaveBeenCalled();
  expect(bridge.proxy).not.toHaveBeenCalled();
});

it('注册尚未返回时取消，必须在注册后送达取消再结束请求', async () => {
  let releaseRegister!: () => void;
  bridge.register.mockImplementationOnce(() => new Promise<void>(resolve => { releaseRegister = resolve; }));
  bridge.proxy.mockImplementation(async () => new Promise((_resolve, reject) => reject(new Error('出站请求已取消'))));
  const controller = new AbortController();
  const pending = outboundRequest('https://example.com', { signal: controller.signal });
  const rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  controller.abort();
  releaseRegister();
  await rejected;
  expect(bridge.cancel).toHaveBeenCalledWith(expect.any(String));
});
