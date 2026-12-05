import { beforeEach, describe, expect, it, vi } from 'vitest';

const deps = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: deps.fetch }));
vi.mock('@/stores/settingsStore', () => ({ ensureSettingsLoaded: vi.fn(async () => ({})) }));
vi.mock('@/services/logger', () => ({ logger: { warn: vi.fn() } }));
vi.mock('@/services/qrCode', () => ({ createQrSvgDataUri: vi.fn() }));
vi.mock('@/services/wyRequest', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/wyRequest')>()),
  sendWyWeapi: vi.fn(),
}));
vi.mock('@/services/neteasePlaylistUtils', () => ({
  mapWySong: vi.fn(),
  resolveWyPlaylistTracks: vi.fn(),
}));

import { assertValidWyLoginSession, checkAccount, setWyCookie } from '../src/services/wyAccountService';
import { WyAuthExpiredError } from '@lx/core';

function session(overrides: Record<string, unknown> = {}) {
  return { code: 200, account: { id: 42 }, profile: { userId: 42 }, ...overrides };
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe('账号会话校验', () => {
  it('过期码抛 WyAuthExpiredError', () => {
    expect(() => assertValidWyLoginSession(session({ code: 301 }))).toThrow(WyAuthExpiredError);
  });

  it('userId 缺失抛 WyAuthExpiredError', () => {
    expect(() => assertValidWyLoginSession(session({ account: {}, profile: {} }))).toThrow(WyAuthExpiredError);
  });

  it('正常会话通过校验', () => {
    expect(() => assertValidWyLoginSession(session())).not.toThrow();
  });

  it('checkAccount: userId 为空时报 Cookie 失效，而非静默返回', async () => {
    setWyCookie('MUSIC_U=test');
    const { sendWyWeapi } = await import('@/services/wyRequest');
    (sendWyWeapi as ReturnType<typeof vi.fn>).mockResolvedValue({ code: 200, account: {} });
    await expect(checkAccount()).rejects.toThrow(WyAuthExpiredError);
  });

  it('checkAccount: 过期码原样上浮为 WyAuthExpiredError', async () => {
    setWyCookie('MUSIC_U=test');
    const { sendWyWeapi } = await import('@/services/wyRequest');
    (sendWyWeapi as ReturnType<typeof vi.fn>).mockResolvedValue({ code: 301 });
    await expect(checkAccount()).rejects.toThrow(WyAuthExpiredError);
  });
});
