import {
  LocalFileEntry,
  RemoteTreeEntry,
  SyncAction,
  SyncManifest,
  SyncMode,
} from "../types";
import { isTextFile } from "../utils/hash";
import { IgnoreMatcher } from "../utils/ignore";

export interface PlanOptions {
  deleteLocalOnRemoteDelete?: boolean;
}

/**
 * Pure 3-way sync planner comparing:
 *  - base: last synced manifest
 *  - local: current vault + .obsidian files
 *  - remote: current GitHub tree blobs
 */
export function planSync(
  manifest: SyncManifest,
  localFiles: Map<string, LocalFileEntry>,
  remoteEntries: Map<string, RemoteTreeEntry>,
  ignore: IgnoreMatcher,
  mode: SyncMode,
  options: PlanOptions = {}
): SyncAction[] {
  const deleteLocalOnRemoteDelete = Boolean(options.deleteLocalOnRemoteDelete);
  const allPaths = new Set<string>();
  for (const p of Object.keys(manifest.files)) allPaths.add(p);
  for (const p of localFiles.keys()) allPaths.add(p);
  for (const p of remoteEntries.keys()) allPaths.add(p);

  const actions: SyncAction[] = [];

  for (const path of Array.from(allPaths).sort()) {
    if (ignore.isIgnored(path)) {
      continue;
    }

    const base = manifest.files[path];
    const local = localFiles.get(path);
    const remote = remoteEntries.get(path);

    const baseSha = base?.gitSha;
    const localSha = local?.gitSha;
    const remoteSha = remote?.sha;

    if (mode === "force_pull") {
      if (remote && (!local || localSha !== remoteSha)) {
        actions.push({ type: "pull", path, remoteSha, baseSha });
      } else if (!remote && local) {
        actions.push({ type: "delete_local", path, localSha, baseSha });
      }
      continue;
    }

    if (mode === "pull_only") {
      if (remote && !local) {
        if (!baseSha) {
          actions.push({ type: "pull", path, remoteSha });
        } else if (remoteSha !== baseSha) {
          actions.push({ type: "pull", path, remoteSha, baseSha });
        }
      } else if (remote && local && localSha !== remoteSha) {
        if (baseSha && localSha === baseSha) {
          // Local untouched since last sync -> safe to pull remote update
          actions.push({ type: "pull", path, remoteSha, baseSha });
        } else {
          // Local was also modified or has no common base -> never overwrite blindly
          actions.push({
            type: isTextFile(path) ? "merge" : "conflict",
            path,
            baseSha,
            localSha,
            remoteSha,
            localMtime: local.mtime,
          });
        }
      } else if (
        deleteLocalOnRemoteDelete &&
        !remote &&
        local &&
        baseSha &&
        localSha === baseSha
      ) {
        actions.push({ type: "delete_local", path, localSha, baseSha });
      }
      continue;
    }

    if (mode === "push_only") {
      if (local && (!remote || localSha !== remoteSha)) {
        actions.push({
          type: "push",
          path,
          localSha,
          remoteSha,
          localMtime: local.mtime,
        });
      } else if (!local && remote && baseSha) {
        actions.push({ type: "delete_remote", path, remoteSha, baseSha });
      }
      continue;
    }

    // Bidirectional 3-way sync
    if (local && remote) {
      if (localSha === remoteSha) {
        continue; // Already identical
      }
      if (!baseSha) {
        // Both sides created the same path independently
        actions.push({
          type: isTextFile(path) ? "merge" : "conflict",
          path,
          localSha,
          remoteSha,
          localMtime: local.mtime,
        });
      } else if (localSha === baseSha && remoteSha !== baseSha) {
        actions.push({ type: "pull", path, remoteSha, baseSha });
      } else if (remoteSha === baseSha && localSha !== baseSha) {
        actions.push({
          type: "push",
          path,
          localSha,
          remoteSha,
          localMtime: local.mtime,
        });
      } else {
        // Both local and remote changed since last sync
        actions.push({
          type: isTextFile(path) ? "merge" : "conflict",
          path,
          baseSha,
          localSha,
          remoteSha,
          localMtime: local.mtime,
        });
      }
    } else if (local && !remote) {
      if (!baseSha) {
        actions.push({
          type: "push",
          path,
          localSha,
          localMtime: local.mtime,
        });
      } else if (localSha === baseSha) {
        // Deleted remotely, untouched locally
        if (deleteLocalOnRemoteDelete) {
          actions.push({ type: "delete_local", path, localSha, baseSha });
        }
      } else {
        // Modified locally, deleted remotely -> keep local by pushing (no data loss)
        actions.push({
          type: "push",
          path,
          localSha,
          localMtime: local.mtime,
        });
      }
    } else if (!local && remote) {
      if (!baseSha) {
        actions.push({ type: "pull", path, remoteSha });
      } else if (remoteSha === baseSha) {
        // Deleted locally, untouched remotely
        actions.push({ type: "delete_remote", path, remoteSha, baseSha });
      } else {
        // Deleted locally, modified remotely -> pull remote (no data loss)
        actions.push({ type: "pull", path, remoteSha, baseSha });
      }
    }
  }

  return actions;
}
