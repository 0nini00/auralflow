import { isWyAuthExpiredCode, WyAuthExpiredError } from "./wy-request";

type WyPlaylistPost = (
  path: string,
  payload: Record<string, unknown>,
  options: { pcCookie: true },
) => Promise<Record<string, unknown>>;

interface WyPlaylistOwnership {
  creator?: { userId: string };
  subscribed?: boolean;
  specialType?: number;
}

export function isOwnedWyPlaylist(playlist: WyPlaylistOwnership, userId: string | undefined): boolean {
  return Boolean(userId) && playlist.creator?.userId === userId && playlist.subscribed !== true;
}

export function canDeleteWyPlaylist(playlist: WyPlaylistOwnership, userId: string | undefined): boolean {
  // 默认“我喜欢的音乐”由网易云维护，可以增删歌曲，但不能删除歌单本身。
  return isOwnedWyPlaylist(playlist, userId) && playlist.specialType !== 5;
}

function requirePlaylistId(playlistId: string): string {
  if (!/^[1-9]\d*$/.test(playlistId)) throw new Error("网易云歌单 ID 无效");
  return playlistId;
}

async function postPlaylistMutation(
  path: string,
  payload: Record<string, unknown>,
  post: WyPlaylistPost,
): Promise<void> {
  const result = await post(path, payload, { pcCookie: true });
  if (result.code === 200) return;
  if (isWyAuthExpiredCode(result.code)) throw new WyAuthExpiredError();
  throw new Error(String(result.message || result.msg || `网易云歌单操作失败 (code=${String(result.code)})`));
}

export async function changeWyPlaylistSubscription(
  playlistId: string,
  subscribe: boolean,
  post: WyPlaylistPost,
): Promise<void> {
  // t 是第三方 API 网关的参数；直连网易云时通过不同路径表达收藏和取消收藏。
  await postPlaylistMutation(
    subscribe ? "/playlist/subscribe" : "/playlist/unsubscribe",
    { id: requirePlaylistId(playlistId) },
    post,
  );
}

export async function deleteWyPlaylistRemote(playlistId: string, post: WyPlaylistPost): Promise<void> {
  // ID 先校验再拼 JSON 数组，既避免批量删除注入，也保留大整数精度。
  await postPlaylistMutation("/playlist/remove", { ids: `[${requirePlaylistId(playlistId)}]` }, post);
}
