import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { StreamFile } from "./convert";
import { KinoError } from "./errors";
import type { Keys } from "./keys";

const PARALLEL_UPLOADS = 8;
const ATTEMPTS = 6;
const REQUEST_TIMEOUT_MS = 120_000;

export const CONTENT_TYPES: Record<string, string> = {
  ".m3u8": "application/vnd.apple.mpegurl",
  ".ts": "video/mp2t",
  ".vtt": "text/vtt; charset=utf-8",
};

type RemoteFile = { length: number; checksum: string | null };

export type LocalFile = StreamFile & { length: number; checksum: string };

export async function describeFiles(files: StreamFile[]): Promise<LocalFile[]> {
  const described: LocalFile[] = [];
  for (const file of files) {
    const bytes = await readFile(file.localPath);
    described.push({
      ...file,
      length: bytes.length,
      checksum: createHash("sha256").update(bytes).digest("hex").toUpperCase(),
    });
  }
  return described;
}

export type StorageClient = ReturnType<typeof createStorageClient>;

export function createStorageClient(
  keys: Keys,
  { retryDelayMs = 1000 }: { retryDelayMs?: number } = {},
) {
  const root = `${keys.BUNNY_STORAGE_HOST}/${encodeURIComponent(keys.BUNNY_STORAGE_ZONE)}`;

  async function request(url: string, init: RequestInit): Promise<Response> {
    let problem = "";
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      if (attempt > 0) {
        await sleep(Math.min(30_000, retryDelayMs * 2 ** (attempt - 1)));
      }
      try {
        const response = await fetch(url, {
          ...init,
          headers: {
            ...(init.headers as Record<string, string>),
            AccessKey: keys.BUNNY_STORAGE_PASSWORD,
          },
          redirect: "error",
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        if (response.ok || response.status === 404) {
          return response;
        }
        await response.body?.cancel();
        if (response.status === 401 || response.status === 403) {
          throw new KinoError(
            "Bunny Storage refused the key. Check BUNNY_STORAGE_ZONE, BUNNY_STORAGE_PASSWORD (not the read-only one) and BUNNY_STORAGE_HOST in the keys file.",
          );
        }
        problem = `status ${response.status}`;
      } catch (error) {
        if (error instanceof KinoError) {
          throw error;
        }
        problem = "no connection";
      }
    }
    throw new KinoError(
      `Bunny Storage did not answer properly (${problem}). Run the same command again to continue.`,
    );
  }

  /** `dir` is relative to the zone, without slashes at the ends. */
  async function list(dir: string): Promise<Map<string, RemoteFile>> {
    const response = await request(`${root}/${dir ? `${dir}/` : ""}`, {
      headers: { Accept: "application/json" },
    });
    if (response.status === 404) {
      await response.body?.cancel();
      return new Map();
    }
    const entries = (await response.json()) as Array<{
      ObjectName: string;
      Length: number;
      IsDirectory: boolean;
      Checksum?: string | null;
    }>;
    return new Map(
      entries
        .filter((entry) => !entry.IsDirectory)
        .map((entry) => [
          entry.ObjectName,
          { length: entry.Length, checksum: entry.Checksum || null },
        ]),
    );
  }

  /** Files of this version that Bunny does not have, or has differently. */
  async function findMissing(
    remoteDir: string,
    files: LocalFile[],
  ): Promise<LocalFile[]> {
    const folders = new Map<string, Map<string, RemoteFile>>();
    for (const { remotePath } of files) {
      const folder = path.posix.dirname(`${remoteDir}/${remotePath}`);
      if (!folders.has(folder)) {
        folders.set(folder, await list(folder));
      }
    }
    return files.filter((file) => {
      const fullPath = `${remoteDir}/${file.remotePath}`;
      const remote = folders
        .get(path.posix.dirname(fullPath))
        ?.get(path.posix.basename(fullPath));
      return !(
        remote?.length === file.length &&
        (!remote.checksum || remote.checksum.toUpperCase() === file.checksum)
      );
    });
  }

  async function upload(remoteDir: string, file: LocalFile): Promise<void> {
    const response = await request(`${root}/${remoteDir}/${file.remotePath}`, {
      method: "PUT",
      headers: {
        // Bunny refuses the file if it does not arrive with this checksum.
        Checksum: file.checksum,
        "Content-Type":
          CONTENT_TYPES[path.extname(file.remotePath)] ??
          "application/octet-stream",
      },
      body: new Uint8Array(await readFile(file.localPath)),
    });
    await response.body?.cancel();
    if (!response.ok) {
      throw new KinoError(
        "Bunny Storage does not know this storage zone. Check BUNNY_STORAGE_ZONE and BUNNY_STORAGE_HOST in the keys file.",
      );
    }
  }

  async function uploadAll(
    remoteDir: string,
    files: LocalFile[],
    onProgress: (uploadedBytes: number) => void,
  ): Promise<void> {
    // Pieces before playlists before the master, so a half-finished upload is
    // never a film that looks complete.
    const rank = ({ remotePath }: LocalFile) =>
      remotePath === "master.m3u8" ? 2 : remotePath.endsWith(".m3u8") ? 1 : 0;
    let uploadedBytes = 0;
    for (const wanted of [0, 1, 2]) {
      const queue = files.filter((file) => rank(file) === wanted);
      let failed = false;
      await Promise.all(
        Array.from({ length: PARALLEL_UPLOADS }, async () => {
          for (
            let file = queue.shift();
            file && !failed;
            file = queue.shift()
          ) {
            try {
              await upload(remoteDir, file);
            } catch (error) {
              failed = true;
              throw error;
            }
            uploadedBytes += file.length;
            onProgress(uploadedBytes);
          }
        }),
      );
    }
  }

  return { list, findMissing, upload, uploadAll };
}
