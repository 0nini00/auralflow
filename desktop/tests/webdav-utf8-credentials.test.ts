import { afterEach, beforeEach, expect, it, vi } from "vitest";

const f = vi.hoisted(() => ({ load: vi.fn(), save: vi.fn(), request: vi.fn() }));
vi.mock("@lx/tauri-bridge", () => ({ libraryLoad: f.load, librarySave: f.save }));
vi.mock("@/stores/settingsStore", () => ({
  ensureSettingsLoaded: vi.fn(async () => ({ webdavUrl: "https://webdav.example.test", webdavUsername: "user", webdavPassword: "pässwörd中文" })),
}));
vi.mock("@/services/outboundHttp", () => ({ outboundRequest: f.request }));
vi.mock("@/services/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/stores/wyAccountStore", () => ({ useWyAccountStore: { getState: () => ({ playlists: [] }) } }));
vi.mock("@/stores/customSourceStore", () => ({
  useCustomSourceStore: { getState: () => ({ featureEnabled: false, sources: [] }) },
  customSourcePersistence: { ready: Promise.resolve() },
  customSourceAccess: {},
}));

beforeEach(() => { vi.resetModules(); vi.clearAllMocks(); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

/** Node 内置等价实现：RFC 7617 要求 Basic 凭据按 UTF-8 编码。 */
function expectedBasic(user: string, pass: string): string {
  return `Basic ${Buffer.from(`${user}:${pass}`, "utf8").toString("base64")}`;
}

it("密码含非 Latin1 字符时 Basic 凭据按 UTF-8 编码且请求正常发出", async () => {
  f.load.mockResolvedValue(null);
  f.save.mockResolvedValue(undefined);
  let capturedAuth: string | undefined;
  f.request.mockImplementation(async (_url: string, init: { headers?: Record<string, string> }) => {
    capturedAuth = init.headers?.Authorization;
    return { ok: true, status: 200, statusText: "OK", headers: {}, text: async () => "" };
  });
  const { testSync } = await import("@/services/webdavSyncService");
  const result = await testSync();
  expect(result).toBe("连接正常");
  expect(capturedAuth).toBe(expectedBasic("user", "pässwörd中文"));
});
