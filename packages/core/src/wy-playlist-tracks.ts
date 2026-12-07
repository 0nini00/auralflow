import { isWyAuthExpiredCode, WyAuthExpiredError } from "./wy-request";

export const WY_PLAYLIST_TRACKS_PATH = "/api/playlist/manipulate/tracks";
const WY_PLAYLIST_DETAIL_PATH = "/api/v6/playlist/detail";
const PLAYLIST_TRACK_LIMIT = 100000;

type WyPlaylistTrackPost = (
  path: string,
  payload: Record<string, unknown>,
) => Promise<Record<string, unknown>>;

function requireId(value: unknown): string {
  if (typeof value !== "string" && !(typeof value === "number" && Number.isSafeInteger(value))) {
    throw new Error("网易云歌曲或歌单 ID 无效");
  }
  const id = String(value);
  if (!/^[1-9]\d*$/.test(id)) throw new Error("网易云歌曲或歌单 ID 无效");
  return id;
}

function assertResponse(result: Record<string, unknown>, allowExisting = false): void {
  if (result.code === 200 || (allowExisting && result.code === 201)) return;
  if (isWyAuthExpiredCode(result.code)) throw new WyAuthExpiredError();
  throw new Error(String(result.message || result.msg || `网易云歌单歌曲操作失败 (code=${String(result.code)})`));
}

function readConfirmedTrackIds(result: Record<string, unknown>, playlistId: string): string[] {
  assertResponse(result);
  const playlist = result.playlist as { id?: unknown; trackIds?: unknown; trackCount?: unknown } | null;
  if (!playlist || String(playlist.id) !== playlistId || !Array.isArray(playlist.trackIds)) {
    throw new Error("网易云歌单确认失败：服务器未返回对应歌单的完整曲目 ID 列表");
  }
  if (playlist.trackCount !== undefined && playlist.trackCount !== playlist.trackIds.length) {
    throw new Error("网易云歌单确认失败：服务器曲目 ID 列表不完整或数量不一致");
  }
  const ids = playlist.trackIds.map((track: unknown) => {
    const id = typeof track === "object" && track !== null ? (track as { id?: unknown }).id : undefined;
    try {
      return requireId(id);
    } catch {
      throw new Error("网易云歌单确认失败：服务器返回了无效的曲目 ID");
    }
  });
  if (new Set(ids).size !== ids.length) throw new Error("网易云歌单确认失败：服务器返回了重复曲目 ID");
  return ids;
}

/** 客户端写接口的应答不等于持久化成功；返回经远端完整成员表确认的顺序与数量。 */
export async function changeWyPlaylistTracks(
  op: "add" | "del",
  playlistId: string,
  trackIds: readonly string[],
  post: WyPlaylistTrackPost,
): Promise<string[]> {
  const pid = requireId(playlistId);
  const ids = [...new Set(trackIds.map(requireId))];
  if (!ids.length) throw new Error("缺少网易云歌曲 ID");

  const submit = (targetIds: string[]) => post(WY_PLAYLIST_TRACKS_PATH, {
    op,
    pid,
    trackIds: JSON.stringify(targetIds),
    imme: "true",
  });

  let result = await submit(ids);
  if (op === "add" && result.code === 512) {
    // 沿用上游对 512 的一次兼容提交，第二次应答仍必须经过远端成员确认。
    result = await submit([...ids, ...ids]);
  }
  assertResponse(result, true);

  // 直接读协议层 trackIds；歌曲详情可能只有预览或包含不可播放条目，不能用于确认成员。
  const confirmedIds = readConfirmedTrackIds(await post(WY_PLAYLIST_DETAIL_PATH, {
    id: pid, n: PLAYLIST_TRACK_LIMIT, s: 0,
  }), pid);
  const confirmed = new Set(confirmedIds);
  const matched = ids.filter((id) => confirmed.has(id) === (op === "add")).length;
  if (matched !== ids.length) {
    throw new Error(`网易云未确认${op === "add" ? "添加" : "删除"}全部歌曲（已确认 ${matched}/${ids.length} 首），请刷新歌单后核对`);
  }
  return confirmedIds;
}
