import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MusicInfo } from "@lx/core";

const f = vi.hoisted(() => ({ load: vi.fn(), save: vi.fn(), request: vi.fn() }));
vi.mock("@lx/tauri-bridge", () => ({ libraryLoad: f.load, librarySave: f.save }));
vi.mock("@/stores/settingsStore", () => ({
  ensureSettingsLoaded: vi.fn(async () => ({ webdavUrl: "https://webdav.example.test", webdavUsername: "u", webdavPassword: "p" })),
}));
vi.mock("@/services/outboundHttp", () => ({ outboundRequest: f.request }));
vi.mock("@/services/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/stores/wyAccountStore", () => ({ useWyAccountStore: { getState: () => ({ playlists: [] }) } }));
vi.mock("@/stores/customSourceStore", () => ({
  useCustomSourceStore: { getState: () => ({ featureEnabled: false, sources: [] }) },
  customSourcePersistence: { ready: Promise.resolve() },
  customSourceAccess: {},
}));

function response(body: string, status = 200) {
  return { ok: status >= 200 && status < 300, status, statusText: String(status), headers: {}, text: async () => body };
}

const song: MusicInfo = { id: "a", source: "wy", name: "Song", singer: "Artist", albumName: "" };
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
  const { favoritesPersistence, useFavoritesStore } = await import("@/stores/favoritesStore");
  const { playlistPersistence, usePlaylistStore } = await import("@/stores/playlistStore");
  const { historyPersistence, useHistoryStore } = await import("@/stores/historyStore");
  await Promise.all([favoritesPersistence.ready, playlistPersistence.ready, historyPersistence.ready]);
  return { useFavoritesStore, usePlaylistStore, useHistoryStore };
}

function cloudRef(id: string, name: string) {
  return { id, source: "wy", name, description: "", cover: "", author: "", list: [] };
}

async function runSync() {
  const { downloadPlaylistsSync, uploadPlaylistsSync } = await import("@/services/webdavSyncService");
  return { downloadPlaylistsSync, uploadPlaylistsSync };
}

it("云端文件不再包含的引用从本地删除，不会随上传复活", async () => {
  const stores = await loadStores();
  const { downloadPlaylistsSync, uploadPlaylistsSync } = await runSync();
  // 第一次下载：云端有引用 ref-1
  f.request.mockImplementation(async (_url: string, init: { method: string }) =>
    response(init.method === "GET"
      ? JSON.stringify({ version: "3", lastModified: 1000, data: { loveList: [], userList: [cloudRef("ref-1", "歌单一")] } })
      : ""));
  await downloadPlaylistsSync({ force: true });
  expect(storage.get("auralflow:webdav:cloudPlaylistRefs")).toContain("ref-1");

  // 第二次下载：云端只剩 ref-2（ref-1 已在移动端删除）
  f.request.mockImplementation(async (_url: string, init: { method: string }) =>
    response(init.method === "GET"
      ? JSON.stringify({ version: "3", lastModified: 2000, data: { loveList: [], userList: [cloudRef("ref-2", "歌单二")] } })
      : ""));
  await downloadPlaylistsSync({ force: true });

  const stored = JSON.parse(storage.get("auralflow:webdav:cloudPlaylistRefs") ?? "[]");
  expect(stored.map((ref: { id: string }) => ref.id)).toEqual(["ref-2"]);

  // 随后的上传文件里也不能再有 ref-1
  let putBody = "";
  f.request.mockImplementation(async (_url: string, init: { method: string; body?: string }) => {
    if (init.method === "PUT") putBody = init.body ?? "";
    return response("");
  });
  await uploadPlaylistsSync();
  const uploaded = JSON.parse(putBody);
  expect(uploaded.data.userList.some((item: { id: string }) => item.id === "ref-1")).toBe(false);
  expect(uploaded.data.userList.some((item: { id: string }) => item.id === "ref-2")).toBe(true);
});

it("云端文件没有 userList 字段（旧格式）时本地引用保持原样", async () => {
  await loadStores();
  const { downloadPlaylistsSync } = await runSync();
  // 先放入一条本地引用
  f.request.mockImplementation(async (_url: string, init: { method: string }) =>
    response(init.method === "GET"
      ? JSON.stringify({ version: "3", lastModified: 1000, data: { loveList: [], userList: [cloudRef("ref-1", "歌单一")] } })
      : ""));
  await downloadPlaylistsSync({ force: true });
  expect(storage.get("auralflow:webdav:cloudPlaylistRefs")).toContain("ref-1");

  // 旧格式（没有 userList 字段）：引用不能被清掉
  f.request.mockImplementation(async (_url: string, init: { method: string }) =>
    response(init.method === "GET"
      ? JSON.stringify({ version: "2", lastModified: 2000, data: { loveList: [], playlists: [] } })
      : ""));
  await downloadPlaylistsSync({ force: true });
  expect(storage.get("auralflow:webdav:cloudPlaylistRefs")).toContain("ref-1");
});

it("云端文件包含空 userList 时本地引用被清空（明确删除语义）", async () => {
  const stores = await loadStores();
  const { downloadPlaylistsSync } = await runSync();
  // 先放入本地引用
  f.request.mockImplementation(async (_url: string, init: { method: string }) =>
    response(init.method === "GET"
      ? JSON.stringify({ version: "3", lastModified: 1000, data: { loveList: [], userList: [cloudRef("ref-1", "歌单一")] } })
      : ""));
  await downloadPlaylistsSync({ force: true });
  expect(storage.get("auralflow:webdav:cloudPlaylistRefs")).toContain("ref-1");

  // 云端明确删光了引用（userList 为空数组）
  f.request.mockImplementation(async (_url: string, init: { method: string }) =>
    response(init.method === "GET"
      ? JSON.stringify({ version: "3", lastModified: 2000, data: { loveList: [], userList: [] } })
      : ""));
  await downloadPlaylistsSync({ force: true });
  expect(JSON.parse(storage.get("auralflow:webdav:cloudPlaylistRefs") ?? "[]")).toEqual([]);
  void stores;
});
