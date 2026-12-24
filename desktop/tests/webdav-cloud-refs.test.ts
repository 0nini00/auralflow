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
let libraryFiles: Map<string, unknown>;

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  storage = new Map();
  libraryFiles = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  f.load.mockImplementation(async (namespace: string) => libraryFiles.get(namespace) ?? null);
  f.save.mockImplementation(async (namespace: string, value: unknown) => {
    libraryFiles.set(namespace, structuredClone(value));
  });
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
  const { downloadPlaylistsSync, uploadPlaylistsSync, autoSyncPlaylistsOnce } = await import("@/services/webdavSyncService");
  return { downloadPlaylistsSync, uploadPlaylistsSync, autoSyncPlaylistsOnce };
}

function getStoredCloudRefs(): Array<{ id: string }> {
  const file = libraryFiles.get("webdavCloudRefs") as { refs?: Array<{ id: string }> } | undefined;
  return file?.refs ?? [];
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
  expect(getStoredCloudRefs().map((ref) => ref.id)).toEqual(["ref-1"]);
  expect(storage.has("auralflow:webdav:cloudPlaylistRefs")).toBe(false);

  // 第二次下载：云端只剩 ref-2（ref-1 已在移动端删除）
  f.request.mockImplementation(async (_url: string, init: { method: string }) =>
    response(init.method === "GET"
      ? JSON.stringify({ version: "3", lastModified: 2000, data: { loveList: [], userList: [cloudRef("ref-2", "歌单二")] } })
      : ""));
  await downloadPlaylistsSync({ force: true });

  expect(getStoredCloudRefs().map((ref) => ref.id)).toEqual(["ref-2"]);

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
  void stores;
  void song;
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
  expect(getStoredCloudRefs().map((ref) => ref.id)).toEqual(["ref-1"]);

  // 旧格式（没有 userList 字段）：引用不能被清掉
  f.request.mockImplementation(async (_url: string, init: { method: string }) =>
    response(init.method === "GET"
      ? JSON.stringify({ version: "2", lastModified: 2000, data: { loveList: [], playlists: [] } })
      : ""));
  await downloadPlaylistsSync({ force: true });
  expect(getStoredCloudRefs().map((ref) => ref.id)).toEqual(["ref-1"]);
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
  expect(getStoredCloudRefs().map((ref) => ref.id)).toEqual(["ref-1"]);

  // 云端明确删光了引用（userList 为空数组）
  f.request.mockImplementation(async (_url: string, init: { method: string }) =>
    response(init.method === "GET"
      ? JSON.stringify({ version: "3", lastModified: 2000, data: { loveList: [], userList: [] } })
      : ""));
  await downloadPlaylistsSync({ force: true });
  expect(getStoredCloudRefs()).toEqual([]);
  void stores;
});

it("旧版 localStorage 中的云端引用会自动迁移到 Rust 文件并清理旧备份键", async () => {
  await loadStores();
  const { uploadPlaylistsSync } = await runSync();
  storage.set("auralflow:webdav:cloudPlaylistRefs", JSON.stringify([cloudRef("legacy-1", "旧引用")]));
  storage.set("auralflow:webdav:backup:playlists", JSON.stringify({ savedAt: 1, payload: { huge: true } }));
  storage.set("auralflow:webdav:backup:sources", JSON.stringify({ savedAt: 1, payload: { huge: true } }));

  let putBody = "";
  f.request.mockImplementation(async (_url: string, init: { method: string; body?: string }) => {
    if (init.method === "GET") return response("", 404);
    if (init.method === "PUT") putBody = init.body ?? "";
    return response("");
  });
  await uploadPlaylistsSync();

  const uploaded = JSON.parse(putBody);
  expect(uploaded.data.userList.some((item: { id: string }) => item.id === "legacy-1")).toBe(true);
  expect(getStoredCloudRefs().map((ref) => ref.id)).toEqual(["legacy-1"]);
  expect(storage.has("auralflow:webdav:cloudPlaylistRefs")).toBe(false);
  expect(storage.has("auralflow:webdav:backup:playlists")).toBe(false);
  expect(storage.has("auralflow:webdav:backup:sources")).toBe(false);
});

it("即使 localStorage 已满抛 QuotaExceededError，自动同步与云端引用落盘仍正常完成", async () => {
  await loadStores();
  const { autoSyncPlaylistsOnce } = await runSync();
  vi.spyOn(localStorage, "setItem").mockImplementation(() => {
    throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
  });

  let putBody = "";
  f.request.mockImplementation(async (_url: string, init: { method: string; body?: string }) => {
    if (init.method === "GET") {
      return response(JSON.stringify({
        version: "3",
        lastModified: 3000,
        data: { loveList: [], userList: [cloudRef("ref-quota", "配额测试歌单")] },
      }));
    }
    if (init.method === "PUT") putBody = init.body ?? "";
    return response("");
  });

  await autoSyncPlaylistsOnce();
  expect(getStoredCloudRefs().map((ref) => ref.id)).toEqual(["ref-quota"]);
  expect(JSON.parse(putBody).data.userList.some((item: { id: string }) => item.id === "ref-quota")).toBe(true);
  expect(libraryFiles.has("webdavBackup")).toBe(true);
});
