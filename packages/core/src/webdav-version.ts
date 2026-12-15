import { CloudUploadConflictError } from "./webdav-sync-error";

export interface WebdavSnapshot {
  text: string | null;
  /** 只记录写入目标的版本，旧目录的 ETag 不适用于新文件。 */
  version: string | null;
}

interface ReadResponse {
  status: number;
  ok: boolean;
  statusText: string;
  text(): Promise<string>;
  headers: Record<string, string> | { get(name: string): string | null };
}

export async function readWebdavSnapshot(response: ReadResponse): Promise<WebdavSnapshot> {
  if (response.status === 404 || response.status === 409) return { text: null, version: "missing" };
  if (!response.ok) throw new Error("下载失败: HTTP " + response.status + " " + response.statusText);
  const { headers } = response;
  const raw = typeof headers?.get === "function"
    ? headers.get("etag")
    : Object.entries(headers ?? {}).find(([name]) => name.toLowerCase() === "etag")?.[1];
  const tag = raw?.trim();
  const text = await response.text();
  return { text: text.trim() ? text : null, version: tag && /^"[\x21\x23-\x7e\x80-\xff]*"$/.test(tag) ? tag : null };
}

function conflict(): CloudUploadConflictError {
  return new CloudUploadConflictError("上传前云端内容已变化，请重新同步后再试");
}

/** 无强版本标记的服务只能在提交前复读，不能消除复读与 PUT 之间的竞争。 */
export async function webdavWriteHeaders(
  snapshot: WebdavSnapshot | undefined,
  read: () => Promise<WebdavSnapshot>,
): Promise<Record<string, string>> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (!snapshot) return headers; // 用户确认强制覆盖
  let { version } = snapshot;
  if (version === null) {
    const latest = await read();
    if (latest.text !== snapshot.text || latest.version === "missing") throw conflict();
    version = latest.version;
  }
  if (version === "missing") headers["If-None-Match"] = "*";
  else if (version) headers["If-Match"] = version;
  return headers;
}

export function checkWebdavPrecondition(status: number): void {
  if (status === 412) throw conflict();
}

/** 仅自动合并允许重试一次。必须从重新读取开始，不能重发旧请求体。 */
export async function retryWebdavMerge(sync: () => Promise<void>): Promise<void> {
  try {
    await sync();
  } catch (error) {
    if (!(error instanceof CloudUploadConflictError)) throw error;
    await sync();
  }
}
