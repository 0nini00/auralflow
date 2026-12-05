import { queueSongToPlayNext } from "@/services/playerService";
import type { MusicInfo } from "@lx/core";

/**
 * 批量"下一首"插入的唯一入口。
 * queueSongToPlayNext 每次都插在当前曲目之后，按勾选顺序逐首插入会把
 * A、B、C 变成 C、B、A；批量插入必须倒序，该不变量只在此处表达。
 */
export function queueSongsToPlayNext(songs: MusicInfo[]): void {
  for (let index = songs.length - 1; index >= 0; index -= 1) {
    queueSongToPlayNext(songs[index]!);
  }
}
