import { afterEach, beforeEach, expect, it, vi } from "vitest";

const f = vi.hoisted(() => ({ load: vi.fn(), save: vi.fn(), request: vi.fn() }));
vi.mock("@lx/tauri-bridge", () => ({ libraryLoad: f.load, librarySave: f.save }));
vi.mock("@/stores/settingsStore", () => ({
  ensureSettingsLoaded: vi.fn(async () => ({ webdavUrl: "https://webdav.example.test", webdavUsername: "u", webdavPassword: "p" })),
}));
vi.mock("@/services/outboundHttp", () => ({ outboundRequest: f.request }));
vi.mock("@/services/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/stores/wyAccountStore", () => ({ useWyAccountStore: { getState: () => ({ playlists: [] }) } }));
vi.mock("@/stores/customSourceStore", () => ({
  useCustomSourceStore: {
    getState: () => ({
      featureEnabled: true, sources: [{ id: 's1', name: '源', script: '// script body', enabled: true, allowShowUpdateAlert: true, testStatus: 'idle', updateStatus: 'idle', createdAt: 1, updatedAt: 1 }],
    }),
  },
  customSourcePersistence: { ready: Promise.resolve() },
  // requireCustomSourceAccess 会调 customSourceAccess.capture()，给一个真实现。
  customSourceAccess: {
    capture: () => ({
      signal: new AbortController().signal,
      assertActive: () => undefined,
      isActive: () => true,
    }),
  },
}));

function response(body: string, status = 200) {
  return { ok: status >= 200 && status < 300, status, statusText: String(status), headers: {}, text: async () => body };
}

let storage: Map<string, string>;
beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  storage = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  f.load.mockResolvedValue(null);
  f.save.mockResolvedValue(undefined);
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

async function loadStores() {
  const { favoritesPersistence } = await import("@/stores/favoritesStore");
  const { playlistPersistence } = await import("@/stores/playlistStore");
  const { historyPersistence } = await import("@/stores/historyStore");
  await Promise.all([favoritesPersistence.ready, playlistPersistence.ready, historyPersistence.ready]);
}

it("远端比本地新时上传歌单抛 CloudUploadConflictError 且不发 PUT，force 时放行", async () => {
  await loadStores();
  const mod = await import("@/services/webdavSyncService");
  const { uploadPlaylistsSync } = mod;
  const { CloudUploadConflictError: ConflictError } = await import("@lx/core");
  // 先建立本地 meta（lastModified 1000）：走一次假上传
  f.request.mockImplementation(async (_url: string, init: { method: string }) => {
    if (init.method === "GET") return response("", 404);
    return response("");
  });
  vi.spyOn(Date, "now").mockReturnValue(1000);
  await uploadPlaylistsSync();

  // 远端 lastModified 5000，明显比本地 meta 新
  f.request.mockImplementation(async (_url: string, init: { method: string }) =>
    response(init.method === "GET"
      ? JSON.stringify({ version: "3", lastModified: 5000, data: { loveList: [], userList: [] } })
      : ""));
  await expect(uploadPlaylistsSync()).rejects.toBeInstanceOf(ConflictError);
  expect(f.request.mock.calls.filter(([, init]) => init.method === "PUT")).toHaveLength(1);

  // force 放行
  await uploadPlaylistsSync({ force: true });
  expect(f.request.mock.calls.filter(([, init]) => init.method === "PUT")).toHaveLength(2);
  vi.restoreAllMocks();
});

it("远端文件不存在（404）时首次上传直接放行", async () => {
  await loadStores();
  const { uploadPlaylistsSync } = await import("@/services/webdavSyncService");
  f.request.mockImplementation(async (_url: string, init: { method: string }) =>
    response(init.method === "GET" ? "" : "", init.method === "GET" ? 404 : 200));
  await uploadPlaylistsSync();
  expect(f.request.mock.calls.find(([, init]) => init.method === "PUT")?.[1].headers["If-None-Match"]).toBe("*");
});

it("自动同步只重试一次，持续冲突时保留云端版本并报错", async () => {
  await loadStores();
  const save = vi.spyOn(localStorage, "setItem");
  const { autoSyncPlaylistsOnce } = await import("@/services/webdavSyncService");
  const versions: string[] = [];
  f.request.mockImplementation(async (_url, init) => {
    if (init.method === "GET") return {
      ...response(JSON.stringify({ version: "3", lastModified: 5000, data: { loveList: [], userList: [] } })),
      headers: { etag: versions.length ? '"b"' : '"a"' },
    };
    if (init.method !== "PUT") return response("");
    versions.push(init.headers["If-Match"]);
    return response("", 412);
  });
  await expect(autoSyncPlaylistsOnce()).rejects.toMatchObject({ name: "CloudUploadConflictError" });
  expect(versions).toEqual(['"a"', '"b"']);
  expect(save.mock.calls.filter(([key]) => key === "auralflow:webdav:backup:playlists")).toHaveLength(1);
  expect(storage.has("auralflow:webdav:localMeta:playlists")).toBe(false);
});

it("云端歌单引用写入失败时不上传旧引用", async () => {
  await loadStores();
  const { autoSyncPlaylistsOnce } = await import("@/services/webdavSyncService");
  vi.spyOn(localStorage, "setItem").mockImplementation((key, value) => {
    if (key.endsWith("cloudPlaylistRefs")) throw new Error("quota");
    storage.set(key, value);
  });
  f.request.mockImplementation(async () => response(JSON.stringify({
    version: "3", lastModified: 5000, data: { loveList: [], userList: [{ id: "123", name: "cloud", source: "wy", list: [] }] },
  })));
  await expect(autoSyncPlaylistsOnce()).rejects.toThrow("quota");
  expect(f.request.mock.calls.some(([, init]) => init.method === "PUT")).toBe(false);
});

it("远端 lastModified 缺失时 fail-closed 拒绝上传", async () => {
  await loadStores();
  const { uploadPlaylistsSync } = await import("@/services/webdavSyncService");
  // 建立本地 meta
  f.request.mockImplementation(async (_url: string, init: { method: string }) =>
    response(init.method === "GET" ? "" : "", init.method === "GET" ? 404 : 200));
  await uploadPlaylistsSync();
  // 远端文件存在但没有 lastModified
  f.request.mockImplementation(async (_url: string, init: { method: string }) =>
    response(init.method === "GET" ? JSON.stringify({ version: "3", data: { loveList: [], userList: [] } }) : ""));
  await expect(uploadPlaylistsSync()).rejects.toBeInstanceOf(Error);
  expect(f.request.mock.calls.filter(([, init]) => init.method === "PUT")).toHaveLength(1);
});

it("远端比本地新时上传音源抛 CloudUploadConflictError，force 放行", async () => {
  const { uploadSourcesSync } = await import("@/services/webdavSyncService");
  const { CloudUploadConflictError: ConflictError } = await import("@lx/core");
  // 建立本地 meta
  f.request.mockImplementation(async (_url: string, init: { method: string }) =>
    response(init.method === "GET" ? "" : "", init.method === "GET" ? 404 : 200));
  vi.spyOn(Date, "now").mockReturnValue(1000);
  await uploadSourcesSync();

  f.request.mockImplementation(async (_url: string, init: { method: string }) =>
    response(init.method === "GET"
      ? JSON.stringify({ version: "2", lastModified: 5000, data: [] })
      : ""));
  const putsBeforeConflict = f.request.mock.calls.filter(([, init]) => init.method === "PUT").length;
  await expect(uploadSourcesSync()).rejects.toBeInstanceOf(ConflictError);
  expect(f.request.mock.calls.filter(([, init]) => init.method === "PUT").length).toBe(putsBeforeConflict);
  await uploadSourcesSync({ force: true });
  expect(f.request.mock.calls.filter(([, init]) => init.method === "PUT").length).toBe(putsBeforeConflict + 1);
  vi.restoreAllMocks();
});
