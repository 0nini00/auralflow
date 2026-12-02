export const WY_PLAYLIST_TRACKS_PATH = "/playlist/manipulate/tracks";

type WyPlaylistTrackPost = (
  path: string,
  payload: Record<string, unknown>,
  options: { pcCookie: false },
) => Promise<Record<string, unknown>>;

/** 曲目增删沿用登录时的原始会话。订阅歌单是另一种操作。 */
export async function changeWyPlaylistTracks(
  op: "add" | "del",
  playlistId: string,
  trackIds: readonly string[],
  post: WyPlaylistTrackPost,
): Promise<void> {
  const ids = trackIds.map(String).filter(Boolean);
  if (!ids.length) throw new Error("缺少网易云歌曲 ID");

  const submit = (targetIds: string[]) => post(WY_PLAYLIST_TRACKS_PATH, {
    op,
    pid: String(playlistId),
    trackIds: JSON.stringify(targetIds),
    imme: "true",
  }, { pcCookie: false });

  let result = await submit(ids);
  if (op === "add" && result.code === 512) {
    result = await submit([...ids, ...ids]);
  }
  if (result.code !== 200 && result.code !== 201) {
    throw new Error(String(result.message || `网易云歌单歌曲操作失败 (code=${String(result.code)})`));
  }
}
