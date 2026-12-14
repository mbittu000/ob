import { LocalFileEntry, SyncManifest } from "../types";
import { computeGitBlobSha } from "../utils/hash";
import { IgnoreMatcher, normalizePath } from "../utils/ignore";

export interface VaultFileAdapter {
  exists(normalizedPath: string): Promise<boolean>;
  list(normalizedPath: string): Promise<{ files: string[]; folders: string[] }>;
  stat(
    normalizedPath: string
  ): Promise<{ type: "file" | "folder"; ctime: number; mtime: number; size: number } | null>;
  readBinary(normalizedPath: string): Promise<ArrayBuffer>;
  writeBinary(normalizedPath: string, data: ArrayBuffer): Promise<void>;
  remove(normalizedPath: string): Promise<void>;
  mkdir(normalizedPath: string): Promise<void>;
}

export interface VaultFileIndex {
  getFiles(): Array<{ path: string; stat: { mtime: number; size: number } }>;
}

const MAX_SYNC_FILE_BYTES = 50 * 1024 * 1024; // 50 MB

export async function readSyncIgnore(
  adapter: VaultFileAdapter
): Promise<string | null> {
  try {
    if (await adapter.exists(".syncignore")) {
      const buf = await adapter.readBinary(".syncignore");
      return new TextDecoder("utf-8").decode(buf);
    }
  } catch {
    // Ignore read errors for optional .syncignore
  }
  return null;
}

export async function scanVaultFiles(
  adapter: VaultFileAdapter,
  ignore: IgnoreMatcher,
  previousManifest?: SyncManifest,
  vaultIndex?: VaultFileIndex
): Promise<{ files: Map<string, LocalFileEntry>; skippedLargeFiles: string[] }> {
  const files = new Map<string, LocalFileEntry>();
  const skippedLargeFiles: string[] = [];

  const addFile = async (
    rawPath: string,
    knownStat?: { mtime: number; size: number }
  ): Promise<void> => {
    const normPath = normalizePath(rawPath);
    if (!normPath || ignore.isIgnored(normPath)) {
      return;
    }

    let mtime = knownStat?.mtime;
    let size = knownStat?.size;
    if (mtime === undefined || size === undefined) {
      const st = await adapter.stat(normPath);
      if (!st || st.type !== "file") return;
      mtime = st.mtime;
      size = st.size;
    }

    if (size > MAX_SYNC_FILE_BYTES) {
      skippedLargeFiles.push(normPath);
      return;
    }

    const cached = previousManifest?.files[normPath];
    if (cached && cached.mtime === mtime && cached.size === size) {
      files.set(normPath, {
        path: normPath,
        gitSha: cached.gitSha,
        mtime,
        size,
      });
      return;
    }

    const buf = await adapter.readBinary(normPath);
    const bytes = new Uint8Array(buf);
    const gitSha = await computeGitBlobSha(bytes);
    files.set(normPath, {
      path: normPath,
      gitSha,
      mtime,
      size,
    });
  };

  if (vaultIndex) {
    // Use Obsidian's native file index for all notes, templates, and attachments
    for (const f of vaultIndex.getFiles()) {
      await addFile(f.path, f.stat);
    }
    // Also scan .obsidian/ config, plugins, themes, and snippets
    if (await adapter.exists(".obsidian")) {
      await scanFolderRecursive(adapter, ".obsidian", ignore, addFile);
    }
  } else {
    await scanFolderRecursive(adapter, "", ignore, addFile);
  }

  return { files, skippedLargeFiles };
}

async function scanFolderRecursive(
  adapter: VaultFileAdapter,
  startFolder: string,
  ignore: IgnoreMatcher,
  onFile: (path: string) => Promise<void>
): Promise<void> {
  const queue: string[] = [startFolder];
  while (queue.length > 0) {
    const folder = queue.shift()!;
    let listed: { files: string[]; folders: string[] };
    try {
      listed = await adapter.list(folder);
    } catch {
      continue;
    }

    for (const subFolder of listed.folders) {
      const normFolder = normalizePath(subFolder);
      if (!normFolder || ignore.isIgnored(normFolder)) {
        continue;
      }
      queue.push(normFolder);
    }

    for (const filePath of listed.files) {
      await onFile(filePath);
    }
  }
}

export async function ensureParentDirs(
  adapter: VaultFileAdapter,
  filePath: string
): Promise<void> {
  const parts = normalizePath(filePath).split("/");
  if (parts.length <= 1) return;

  let current = "";
  for (let i = 0; i < parts.length - 1; i++) {
    current = current ? `${current}/${parts[i]}` : parts[i];
    if (!(await adapter.exists(current))) {
      await adapter.mkdir(current);
    }
  }
}

export function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength
  ) as ArrayBuffer;
}
