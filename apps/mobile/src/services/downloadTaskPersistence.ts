import AsyncStorage from "@react-native-async-storage/async-storage";
import type { MusicInfo } from "@lx/core";
import type { DownloadQuality } from "./downloadService";

export const DOWNLOAD_TASKS_KEY = "auralflow.mobile.downloadTasks.v1";

export interface DownloadTaskMetadata {
  song: MusicInfo;
  quality: DownloadQuality;
  status: "pending" | "paused" | "failed";
  updatedAt: number;
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("下载任务记录格式错误");
  return value as Record<string, unknown>;
}

function text(value: unknown): string {
  if (typeof value !== "string") throw new Error("下载任务歌曲信息格式错误");
  return value;
}

/** 只保留重新取链需要的身份；不保存 URL、封面地址、请求头、凭证或原始错误文本。 */
function songMetadata(value: unknown): MusicInfo {
  const input = object(value);
  const id = text(input.id);
  if (!id || !["wy", "tx", "local"].includes(text(input.source))) throw new Error("下载任务歌曲身份无效");
  const song: MusicInfo = {
    id, source: input.source as MusicInfo["source"], name: text(input.name ?? ""),
    singer: text(input.singer ?? ""), albumName: text(input.albumName ?? ""),
  };
  if (input.interval !== undefined) {
    if (typeof input.interval !== "number" || !Number.isFinite(input.interval) || input.interval < 0) throw new Error("下载任务时长无效");
    song.interval = input.interval;
  }
  if (input.isLocal === true) song.isLocal = true;
  if (input.wyCloud === true) song.wyCloud = true;
  if (input.txMeta !== undefined) {
    const meta = object(input.txMeta);
    song.txMeta = {};
    for (const key of ["strMediaMid", "albumMid", "songId"] as const) {
      if (meta[key] !== undefined) song.txMeta[key] = text(meta[key]);
    }
  }
  if (input.gateway !== undefined) {
    const gateway = object(input.gateway);
    song.gateway = { source: text(gateway.source), trackId: text(gateway.trackId) };
    for (const key of ["lyricId", "picId"] as const) {
      if (gateway[key] !== undefined) song.gateway[key] = text(gateway[key]);
    }
  }
  return song;
}

function taskMetadata(value: unknown): DownloadTaskMetadata {
  const input = object(value);
  if (!["128k", "192k", "320k", "flac", "flac24bit"].includes(text(input.quality))) throw new Error("下载任务音质无效");
  if (!["pending", "paused", "failed"].includes(text(input.status))) throw new Error("下载任务状态无效");
  if (typeof input.updatedAt !== "number" || !Number.isFinite(input.updatedAt) || input.updatedAt < 0) throw new Error("下载任务时间无效");
  return { song: songMetadata(input.song), quality: input.quality as DownloadQuality,
    status: input.status as DownloadTaskMetadata["status"], updatedAt: input.updatedAt };
}

export async function loadDownloadTasks(): Promise<DownloadTaskMetadata[]> {
  const raw = await AsyncStorage.getItem(DOWNLOAD_TASKS_KEY);
  if (raw === null) return [];
  const saved = object(JSON.parse(raw));
  if (saved.version !== 1 || !Array.isArray(saved.tasks)) throw new Error("下载任务记录版本或格式错误");
  const tasks = saved.tasks.map(taskMetadata);
  const keys = tasks.map(task => `${task.song.source}:${task.song.id}:${task.quality}`);
  if (new Set(keys).size !== keys.length) throw new Error("下载任务记录包含重复任务");
  return tasks;
}

export async function saveDownloadTasks(tasks: DownloadTaskMetadata[]): Promise<void> {
  await AsyncStorage.setItem(DOWNLOAD_TASKS_KEY, JSON.stringify({ version: 1, tasks: tasks.map(taskMetadata) }));
}
