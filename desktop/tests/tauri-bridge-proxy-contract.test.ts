import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 桥与测试解析到的是**同一份** @tauri-apps/api：pnpm 用符号链接把 store 里的包
 * 链到各 workspace 的 node_modules，按 realpath 归一后只有一份（实测
 * `packages/tauri-bridge/node_modules` 是指向 `.pnpm/@tauri-apps+api@2.12.5`
 * 的 symlink）。所以直接按包名 mock 即可，无需绝对路径。
 *
 * 历史故障：此前按 `packages/tauri-bridge/node_modules/@tauri-apps/api/core.js`
 * 的绝对路径 mock。vitest 的 `vi.mock` 按**路径字符串**匹配，而 pnpm 用**硬链接**
 * 落盘——两个不同路径指向同一个 inode（实测 ino 相同、内容逐字节相同），于是被
 * 当成两个模块，mock 落空、真实 `core.js` 被执行，它内部读 `window.__TAURI_INTERNALS__`
 * 而本仓库 `environment: "node"` 没有 `window` → 5 条用例全部
 * `ReferenceError: window is not defined`。
 *
 * 不用 jsdom 环境：本文件测的是桥的 IPC 契约（命令名与参数），不需要 DOM；给 window
 * 存在假象只会把「mock 是否生效」这个问题永久藏起来。
 *
 * （注意：本注释里**不能**出现 vitest 的环境指令字面量——vitest 会扫描文件头部的
 * docblock 并把它当指令执行，实测注释里写上就会把本文件静默切到 jsdom、
 * `typeof window === "object"`，从而把「mock 是否生效」彻底藏住。）
 */
const { mocks } = vi.hoisted(() => ({ mocks: { invoke: vi.fn(async () => null) } }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }));

import {
  cancelProxyHttpRequest,
  proxyHttpRequest,
  registerProxyHttpRequest,
  zlibDeflate,
  zlibInflate,
} from '@lx/tauri-bridge';
import { inflateBytes } from '../src/utils/compression';
import { outboundRequest } from '../src/services/outboundHttp';

beforeEach(() => {
  mocks.invoke.mockReset();
  mocks.invoke.mockResolvedValue(null);
});

describe('桥封装的 IPC 契约', () => {
  it('zlibInflate / zlibDeflate 带正确的命令名与参数', async () => {
    mocks.invoke.mockResolvedValue([1, 2, 3]);
    await zlibInflate([1], 'deflate-raw');
    expect(mocks.invoke).toHaveBeenNthCalledWith(1, 'zlib_inflate', { data: [1], format: 'deflate-raw' });
    await zlibDeflate([4], 'gzip');
    expect(mocks.invoke).toHaveBeenNthCalledWith(2, 'zlib_deflate', { data: [4], format: 'gzip' });
  });

  it('proxyHttpRequest 把选项整体作为 options 传给 Rust（camelCase）', async () => {
    mocks.invoke.mockResolvedValue({ status: 200, statusText: 'OK', headers: {}, body: 'hi' });
    const payload = await proxyHttpRequest({
      requestId: 'req-1', url: 'https://example.com', method: 'POST',
      body: 'x', timeoutMs: 1000, maxBytes: 64, responseType: 'base64',
    });
    expect(mocks.invoke).toHaveBeenCalledWith('proxy_http_request', {
      options: {
        requestId: 'req-1', url: 'https://example.com', method: 'POST',
        headers: undefined, body: 'x', timeoutMs: 1000, maxBytes: 64, responseType: 'base64',
      },
    });
    expect(payload.body).toBe('hi');
  });

  it('registerProxyHttpRequest / cancelProxyHttpRequest 带正确的命令名', async () => {
    await registerProxyHttpRequest('req-1');
    expect(mocks.invoke).toHaveBeenCalledWith('register_proxy_http_request', { requestId: 'req-1' });
    await cancelProxyHttpRequest('req-1');
    expect(mocks.invoke).toHaveBeenCalledWith('cancel_proxy_http_request', { requestId: 'req-1' });
  });

  it('compression.ts 经桥调用 zlib 命令（Web API 失败时走桥兜底）', async () => {
    // 非法 deflate 流：Web inflate 抛错 → 走桥兜底（node 24 的 CompressionStream 本身可用）
    mocks.invoke.mockResolvedValue([104, 105]);
    const bytes = await inflateBytes(new Uint8Array([9, 9, 9, 9, 9, 9, 9, 9]), 'deflate');
    expect(mocks.invoke).toHaveBeenCalledWith('zlib_inflate', expect.objectContaining({ format: 'deflate' }));
    expect(Array.from(bytes)).toEqual([104, 105]);
  });

  it('outboundHttp 经桥发起代理请求：带 signal 时注册、请求、取消全走桥封装', async () => {
    mocks.invoke.mockImplementation(async (command: string) => {
      if (command === 'proxy_http_request') return { status: 200, statusText: 'OK', headers: {}, body: 'ok' };
      return null;
    });

    // 带 signal（注册 requestId + abort 监听）与不带 signal（无注册）两种路径
    const controller = new AbortController();
    const response = await outboundRequest('https://example.com', { method: 'GET', signal: controller.signal });
    const commands = mocks.invoke.mock.calls.map((call) => call[0]);
    expect(commands).toContain('register_proxy_http_request');
    expect(commands).toContain('proxy_http_request');
    expect(commands).not.toContain('cancel_proxy_http_request');
    await expect(response.text()).resolves.toBe('ok');

    // 预先取消的请求按取消语义拒绝；取消命令经桥送达（mock 已被提前 abort 消费）
    mocks.invoke.mockClear();
    const controller2 = new AbortController();
    controller2.abort();
    await expect(outboundRequest('https://example.com', { signal: controller2.signal }))
      .rejects.toMatchObject({ name: 'AbortError' });
    expect(mocks.invoke.mock.calls.map((call) => call[0])).not.toContain('proxy_http_request');

    // 在途请求的 abort：取消命令经桥送达 Rust
    mocks.invoke.mockClear();
    mocks.invoke.mockImplementation(async (command: string) => {
      if (command === 'proxy_http_request') {
        return new Promise((_resolve, reject) => {
          setTimeout(() => reject(Object.assign(new Error('cancelled'), { name: 'AbortError' })), 50);
        });
      }
      return null;
    });
    const controller3 = new AbortController();
    const pending = outboundRequest('https://example.com', { signal: controller3.signal })
      .then(() => 'success', (error) => error.name);
    controller3.abort();
    expect(await pending).toBe('AbortError');
    expect(mocks.invoke.mock.calls.map((call) => call[0])).toContain('cancel_proxy_http_request');
  });
});
