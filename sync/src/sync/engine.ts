import {
  GitHubApiError,
  GitHubClient,
  parseOwnerRepo,
  TreeUpdateEntry,
} from "../github/client";
import {
  ConflictChoice,
  ConflictContext,
  ConflictResolutionResult,
  PluginSettings,
  RemoteTreeEntry,
  SyncAction,
  SyncManifest,
  SyncMode,
  SyncSummary,
} from "../types";
import {
  computeGitBlobSha,
  isTextFile,
  utf8Decode,
  utf8Encode,
} from "../utils/hash";
import { IgnoreMatcher } from "../utils/ignore";
import { tryMergeJson } from "./json-merge";
import { threeWayMerge } from "./merge";
import { planSync } from "./planner";
import {
  ensureParentDirs,
  readSyncIgnore,
  scanVaultFiles,
  toArrayBuffer,
  VaultFileAdapter,
  VaultFileIndex,
} from "./vault-scanner";

export type ConflictResolver = (
  ctx: ConflictContext
) => Promise<ConflictChoice | ConflictResolutionResult>;

export interface SyncEngineCallbacks {
  onProgress?: (message: string) => void;
  resolveConflict: ConflictResolver;
}

const CONCURRENCY = 5;

export class SyncEngine {
  private adapter: VaultFileAdapter;
  private client: GitHubClient;
  private callbacks: SyncEngineCallbacks;
  private vaultIndex?: VaultFileIndex;
  private isRunning = false;

  constructor(
    adapter: VaultFileAdapter,
    client: GitHubClient,
    callbacks: SyncEngineCallbacks,
    vaultIndex?: VaultFileIndex
  ) {
    this.adapter = adapter;
    this.client = client;
    this.callbacks = callbacks;
    this.vaultIndex = vaultIndex;
  }

  get running(): boolean {
    return this.isRunning;
  }

  async runSync(
    settings: PluginSettings,
    manifest: SyncManifest,
    mode: SyncMode
  ): Promise<{ summary: SyncSummary; updatedManifest: SyncManifest }> {
    if (this.isRunning) {
      throw new Error("A sync is already in progress.");
    }
    this.isRunning = true;

    try {
      return await this.executeSyncWithRetry(settings, manifest, mode);
    } finally {
      this.isRunning = false;
    }
  }

  private async executeSyncWithRetry(
    settings: PluginSettings,
    manifest: SyncManifest,
    mode: SyncMode,
    retriesLeft = 1
  ): Promise<{ summary: SyncSummary; updatedManifest: SyncManifest }> {
    const { owner, repo } = parseOwnerRepo(settings.repo);
    const branch = settings.branch.trim() || "main";

    this.callbacks.onProgress?.("Scanning vault...");
    let syncIgnoreText = await readSyncIgnore(this.adapter);
    let ignore = IgnoreMatcher.fromSyncIgnoreText(
      syncIgnoreText,
      settings.syncObsidianConfig
    );

    const { files: localFiles, skippedLargeFiles } = await scanVaultFiles(
      this.adapter,
      ignore,
      manifest,
      this.vaultIndex
    );

    this.callbacks.onProgress?.("Fetching remote tree...");
    let headCommitSha = await this.client.getBranchHeadSha(
      owner,
      repo,
      branch
    );
    let baseTreeSha: string | null = null;
    const remoteEntries = new Map<string, RemoteTreeEntry>();

    if (headCommitSha) {
      baseTreeSha = await this.client.getCommitTreeSha(
        owner,
        repo,
        headCommitSha
      );
      const treeRes = await this.client.getRecursiveTree(
        owner,
        repo,
        baseTreeSha
      );

      // On a fresh device/reinstall without a local .syncignore yet,
      // apply the remote .syncignore before planning so ignored UI/theme files aren't pulled.
      if (syncIgnoreText === null) {
        const remoteIgnoreEntry = treeRes.entries.find(
          (e) => e.path === ".syncignore"
        );
        if (remoteIgnoreEntry) {
          try {
            const bytes = await this.client.getBlob(
              owner,
              repo,
              remoteIgnoreEntry.sha
            );
            syncIgnoreText = utf8Decode(bytes);
            ignore = IgnoreMatcher.fromSyncIgnoreText(
              syncIgnoreText,
              settings.syncObsidianConfig
            );
            for (const path of Array.from(localFiles.keys())) {
              if (ignore.isIgnored(path)) {
                localFiles.delete(path);
              }
            }
          } catch {
            // Fall back to default ignore patterns if .syncignore fetch fails
          }
        }
      }

      for (const entry of treeRes.entries) {
        if (!ignore.isIgnored(entry.path)) {
          remoteEntries.set(entry.path, entry);
        }
      }
    }

    const actions = planSync(
      manifest,
      localFiles,
      remoteEntries,
      ignore,
      mode,
      { deleteLocalOnRemoteDelete: settings.deleteLocalOnRemoteDelete }
    );

    const summary: SyncSummary = {
      pulled: 0,
      pushed: 0,
      merged: 0,
      deletedLocal: 0,
      deletedRemote: 0,
      conflictsResolved: 0,
      commitSha: headCommitSha,
      configChanged: false,
      pluginCodeChanged: false,
      updatedPluginIds: [],
      skippedLargeFiles,
    };

    const nextFiles: Record<string, { gitSha: string; mtime: number; size: number }> = {};
    for (const [path, lf] of localFiles.entries()) {
      nextFiles[path] = { gitSha: lf.gitSha, mtime: lf.mtime, size: lf.size };
    }

    if (actions.length === 0) {
      return {
        summary,
        updatedManifest: {
          lastRemoteCommitSha: headCommitSha,
          lastSyncTime: Date.now(),
          files: nextFiles,
        },
      };
    }

    // Handle empty repository initialization if we have pushes and no head commit
    if (!headCommitSha) {
      const firstPush = actions.find((a) => a.type === "push");
      if (firstPush) {
        this.callbacks.onProgress?.("Initializing empty GitHub repository...");
        const initBuf = await this.adapter.readBinary(firstPush.path);
        const initBytes = new Uint8Array(initBuf);
        headCommitSha = await this.client.initializeEmptyRepoWithFile(
          owner,
          repo,
          branch,
          firstPush.path,
          initBytes,
          `Initial vault sync (${settings.deviceName})`
        );
        baseTreeSha = await this.client.getCommitTreeSha(
          owner,
          repo,
          headCommitSha
        );
        summary.pushed++;
        summary.commitSha = headCommitSha;
        const idx = actions.indexOf(firstPush);
        actions.splice(idx, 1);
      }
    }

    const treeUpdates: TreeUpdateEntry[] = [];
    const pullActions = actions.filter((a) => a.type === "pull");
    const deleteLocalActions = actions.filter(
      (a) => a.type === "delete_local"
    );
    const pushActions = actions.filter((a) => a.type === "push");
    const deleteRemoteActions = actions.filter(
      (a) => a.type === "delete_remote"
    );
    const mergeOrConflictActions = actions.filter(
      (a) => a.type === "merge" || a.type === "conflict"
    );

    // 1. Pull remote-only changes
    if (pullActions.length > 0) {
      this.callbacks.onProgress?.(`Pulling ${pullActions.length} file(s)...`);
      await runPool(pullActions, CONCURRENCY, async (action) => {
        if (!action.remoteSha) return;
        const bytes = await this.client.getBlob(owner, repo, action.remoteSha);
        // Guard against overwriting edits made by the user while downloading
        if (await this.adapter.exists(action.path)) {
          const diskBytes = new Uint8Array(
            await this.adapter.readBinary(action.path)
          );
          const diskSha = await computeGitBlobSha(diskBytes);
          const scannedSha = localFiles.get(action.path)?.gitSha;
          if (diskSha !== scannedSha) {
            return;
          }
        }
        await ensureParentDirs(this.adapter, action.path);
        await this.adapter.writeBinary(action.path, toArrayBuffer(bytes));
        const st = await this.adapter.stat(action.path);
        nextFiles[action.path] = {
          gitSha: action.remoteSha,
          mtime: st?.mtime ?? Date.now(),
          size: bytes.byteLength,
        };
        summary.pulled++;
        markConfigFlags(action.path, summary);
      });
    }

    // 2. Delete local files removed remotely
    for (const action of deleteLocalActions) {
      if (await this.adapter.exists(action.path)) {
        await this.adapter.remove(action.path);
      }
      delete nextFiles[action.path];
      summary.deletedLocal++;
      markConfigFlags(action.path, summary);
    }

    // 3. Resolve merges and conflicts (with automatic version-aware resolution for plugin code files)
    const pluginWinners = await this.resolvePluginVersionWinners(
      owner,
      repo,
      mergeOrConflictActions,
      remoteEntries
    );
    let bulkConflictChoice: ConflictChoice | null = null;
    for (const action of mergeOrConflictActions) {
      this.callbacks.onProgress?.(`Resolving ${action.path}...`);
      bulkConflictChoice = await this.handleMergeOrConflict(
        owner,
        repo,
        action,
        settings,
        treeUpdates,
        nextFiles,
        summary,
        bulkConflictChoice,
        pluginWinners
      );
    }

    // 4. Push local-only changes
    if (pushActions.length > 0) {
      this.callbacks.onProgress?.(`Uploading ${pushActions.length} file(s)...`);
      await runPool(pushActions, CONCURRENCY, async (action) => {
        const buf = await this.adapter.readBinary(action.path);
        const bytes = new Uint8Array(buf);
        const blobSha = await this.client.createBlob(owner, repo, bytes);
        treeUpdates.push({
          path: action.path,
          mode: "100644",
          type: "blob",
          sha: blobSha,
        });
        const st = await this.adapter.stat(action.path);
        nextFiles[action.path] = {
          gitSha: blobSha,
          mtime: st?.mtime ?? Date.now(),
          size: bytes.byteLength,
        };
        summary.pushed++;
      });
    }

    // 5. Stage remote deletions
    for (const action of deleteRemoteActions) {
      treeUpdates.push({
        path: action.path,
        mode: "100644",
        type: "blob",
        sha: null,
      });
      delete nextFiles[action.path];
      summary.deletedRemote++;
    }

    // 6. Create atomic commit if any remote tree updates exist
    if (treeUpdates.length > 0) {
      this.callbacks.onProgress?.("Creating GitHub commit...");
      const newTreeSha = await this.client.createTree(
        owner,
        repo,
        baseTreeSha,
        treeUpdates
      );
      const parents = headCommitSha ? [headCommitSha] : [];
      const msg = buildCommitMessage(settings.deviceName, summary);
      const newCommitSha = await this.client.createCommit(
        owner,
        repo,
        msg,
        newTreeSha,
        parents
      );
      try {
        if (headCommitSha) {
          await this.client.updateBranchRef(owner, repo, branch, newCommitSha);
        } else {
          await this.client.createBranchRef(owner, repo, branch, newCommitSha);
        }
      } catch (err) {
        // Retry once if another device pushed concurrently (422 non-fast-forward)
        if (
          err instanceof GitHubApiError &&
          err.status === 422 &&
          retriesLeft > 0
        ) {
          const intermediateManifest: SyncManifest = {
            lastRemoteCommitSha: headCommitSha,
            lastSyncTime: Date.now(),
            files: nextFiles,
          };
          return await this.executeSyncWithRetry(
            settings,
            intermediateManifest,
            mode,
            retriesLeft - 1
          );
        }
        throw err;
      }
      headCommitSha = newCommitSha;
      summary.commitSha = newCommitSha;
    }

    return {
      summary,
      updatedManifest: {
        lastRemoteCommitSha: headCommitSha,
        lastSyncTime: Date.now(),
        files: nextFiles,
      },
    };
  }

  private async resolvePluginVersionWinners(
    owner: string,
    repo: string,
    mergeOrConflictActions: SyncAction[],
    remoteEntries: Map<string, RemoteTreeEntry>
  ): Promise<Map<string, "local" | "remote">> {
    const pluginIds = new Set<string>();
    for (const action of mergeOrConflictActions) {
      const pid = getPluginCodeId(action.path);
      if (pid) pluginIds.add(pid);
    }

    const winners = new Map<string, "local" | "remote">();
    for (const pid of pluginIds) {
      const manifestPath = `.obsidian/plugins/${pid}/manifest.json`;
      const localVer = await this.readLocalManifestVersion(manifestPath);
      const remoteEntry = remoteEntries.get(manifestPath);
      const remoteVer = remoteEntry
        ? await this.readRemoteManifestVersion(owner, repo, remoteEntry.sha)
        : null;

      if (localVer && remoteVer) {
        const cmp = compareSemver(localVer, remoteVer);
        winners.set(pid, cmp > 0 ? "local" : "remote");
      } else if (localVer && !remoteVer) {
        winners.set(pid, "local");
      } else {
        // Default to remote so devices converge to the repo's plugin build
        winners.set(pid, "remote");
      }
    }
    return winners;
  }

  private async readLocalManifestVersion(path: string): Promise<string | null> {
    try {
      if (!(await this.adapter.exists(path))) return null;
      const buf = await this.adapter.readBinary(path);
      const parsed = JSON.parse(utf8Decode(new Uint8Array(buf))) as {
        version?: unknown;
      };
      return typeof parsed?.version === "string" ? parsed.version : null;
    } catch {
      return null;
    }
  }

  private async readRemoteManifestVersion(
    owner: string,
    repo: string,
    sha: string
  ): Promise<string | null> {
    try {
      const bytes = await this.client.getBlob(owner, repo, sha);
      const parsed = JSON.parse(utf8Decode(bytes)) as { version?: unknown };
      return typeof parsed?.version === "string" ? parsed.version : null;
    } catch {
      return null;
    }
  }

  private async handleMergeOrConflict(
    owner: string,
    repo: string,
    action: SyncAction,
    settings: PluginSettings,
    treeUpdates: TreeUpdateEntry[],
    nextFiles: Record<string, { gitSha: string; mtime: number; size: number }>,
    summary: SyncSummary,
    bulkChoice: ConflictChoice | null,
    pluginWinners?: Map<string, "local" | "remote">
  ): Promise<ConflictChoice | null> {
    if (!action.remoteSha) return bulkChoice;

    const localBuf = await this.adapter.readBinary(action.path);
    const localBytes = new Uint8Array(localBuf);
    const remoteBytes = await this.client.getBlob(owner, repo, action.remoteSha);

    const pluginId = getPluginCodeId(action.path);
    const pluginWinner = pluginId ? pluginWinners?.get(pluginId) : undefined;
    if (pluginWinner) {
      await this.applyConflictChoice(
        owner,
        repo,
        action.path,
        action.remoteSha,
        localBytes,
        remoteBytes,
        undefined,
        pluginWinner,
        settings.deviceName,
        treeUpdates,
        nextFiles,
        summary,
        false
      );
      return bulkChoice;
    }

    const textFile = isTextFile(action.path);
    const isJson = action.path.toLowerCase().endsWith(".json");

    if (textFile && action.type === "merge") {
      const localText = utf8Decode(localBytes);
      const remoteText = utf8Decode(remoteBytes);
      const baseText = action.baseSha
        ? utf8Decode(await this.client.getBlob(owner, repo, action.baseSha))
        : "";

      let hasConflict = false;
      let mergedText = "";
      let markerText: string | undefined;

      if (isJson) {
        const jsonRes = tryMergeJson(baseText, localText, remoteText);
        if (jsonRes.handled && !jsonRes.hasConflict) {
          mergedText = jsonRes.mergedText;
        } else if (jsonRes.handled) {
          hasConflict = true;
        } else {
          const fallback = threeWayMerge(
            baseText,
            localText,
            remoteText,
            settings.deviceName,
            "GitHub"
          );
          hasConflict = fallback.hasConflict;
          mergedText = fallback.mergedText;
        }
      } else {
        const mergeResult = threeWayMerge(
          baseText,
          localText,
          remoteText,
          settings.deviceName,
          "GitHub"
        );
        hasConflict = mergeResult.hasConflict;
        mergedText = mergeResult.mergedText;
        markerText = mergeResult.mergedText;
      }

      if (!hasConflict) {
        // Re-check disk before writing in case user kept typing during network fetch
        const latestBuf = await this.adapter.readBinary(action.path);
        const latestBytes = new Uint8Array(latestBuf);
        const [initialSha, latestSha] = await Promise.all([
          computeGitBlobSha(localBytes),
          computeGitBlobSha(latestBytes),
        ]);
        if (latestSha !== initialSha) {
          const latestText = utf8Decode(latestBytes);
          if (isJson) {
            const retryJson = tryMergeJson(baseText, latestText, remoteText);
            if (!retryJson.handled || retryJson.hasConflict) {
              return bulkChoice;
            }
            mergedText = retryJson.mergedText;
          } else {
            const retryMerge = threeWayMerge(
              baseText,
              latestText,
              remoteText,
              settings.deviceName,
              "GitHub"
            );
            if (retryMerge.hasConflict) {
              return bulkChoice;
            }
            mergedText = retryMerge.mergedText;
          }
        }

        const mergedBytes = utf8Encode(mergedText);
        await ensureParentDirs(this.adapter, action.path);
        await this.adapter.writeBinary(action.path, toArrayBuffer(mergedBytes));
        const blobSha = await this.client.createBlob(owner, repo, mergedBytes);
        treeUpdates.push({
          path: action.path,
          mode: "100644",
          type: "blob",
          sha: blobSha,
        });
        const st = await this.adapter.stat(action.path);
        nextFiles[action.path] = {
          gitSha: blobSha,
          mtime: st?.mtime ?? Date.now(),
          size: mergedBytes.byteLength,
        };
        summary.merged++;
        markConfigFlags(action.path, summary);
        return bulkChoice;
      }

      // Overlapping conflict in text/JSON file
      const resolution = await this.chooseConflictResolution(
        settings,
        {
          path: action.path,
          isText: true,
          allowMarkers: !isJson,
          localText,
          remoteText,
          markerText,
          localSize: localBytes.byteLength,
          remoteSize: remoteBytes.byteLength,
          localMtime: action.localMtime ?? Date.now(),
        },
        bulkChoice
      );

      const chosen =
        resolution.choice === "markers" && isJson ? "both" : resolution.choice;

      await this.applyConflictChoice(
        owner,
        repo,
        action.path,
        action.remoteSha,
        localBytes,
        remoteBytes,
        markerText,
        chosen,
        settings.deviceName,
        treeUpdates,
        nextFiles,
        summary
      );
      return resolution.applyToAll ? chosen : bulkChoice;
    }

    // Binary or non-mergeable conflict
    const resolution = await this.chooseConflictResolution(
      settings,
      {
        path: action.path,
        isText: textFile,
        allowMarkers: !isJson,
        localText: textFile ? utf8Decode(localBytes) : undefined,
        remoteText: textFile ? utf8Decode(remoteBytes) : undefined,
        localSize: localBytes.byteLength,
        remoteSize: remoteBytes.byteLength,
        localMtime: action.localMtime ?? Date.now(),
      },
      bulkChoice
    );

    await this.applyConflictChoice(
      owner,
      repo,
      action.path,
      action.remoteSha,
      localBytes,
      remoteBytes,
      undefined,
      resolution.choice,
      settings.deviceName,
      treeUpdates,
      nextFiles,
      summary
    );
    return resolution.applyToAll ? resolution.choice : bulkChoice;
  }

  private async chooseConflictResolution(
    settings: PluginSettings,
    ctx: ConflictContext,
    bulkChoice: ConflictChoice | null
  ): Promise<ConflictResolutionResult> {
    if (bulkChoice) {
      return { choice: bulkChoice, applyToAll: true };
    }
    if (settings.conflictStrategy === "conflict-copy") {
      return { choice: "both" };
    }
    const res = await this.callbacks.resolveConflict(ctx);
    return typeof res === "string" ? { choice: res } : res;
  }

  private async applyConflictChoice(
    owner: string,
    repo: string,
    path: string,
    remoteSha: string,
    localBytes: Uint8Array,
    remoteBytes: Uint8Array,
    markerText: string | undefined,
    choice: ConflictChoice,
    deviceName: string,
    treeUpdates: TreeUpdateEntry[],
    nextFiles: Record<string, { gitSha: string; mtime: number; size: number }>,
    summary: SyncSummary,
    countAsConflict = true
  ): Promise<void> {
    if (choice === "remote") {
      await ensureParentDirs(this.adapter, path);
      await this.adapter.writeBinary(path, toArrayBuffer(remoteBytes));
      const st = await this.adapter.stat(path);
      nextFiles[path] = {
        gitSha: remoteSha,
        mtime: st?.mtime ?? Date.now(),
        size: remoteBytes.byteLength,
      };
      markConfigFlags(path, summary);
    } else if (choice === "local") {
      const blobSha = await this.client.createBlob(owner, repo, localBytes);
      treeUpdates.push({
        path,
        mode: "100644",
        type: "blob",
        sha: blobSha,
      });
      const st = await this.adapter.stat(path);
      nextFiles[path] = {
        gitSha: blobSha,
        mtime: st?.mtime ?? Date.now(),
        size: localBytes.byteLength,
      };
    } else if (choice === "markers" && markerText !== undefined) {
      const markerBytes = utf8Encode(markerText);
      await ensureParentDirs(this.adapter, path);
      await this.adapter.writeBinary(path, toArrayBuffer(markerBytes));
      const blobSha = await this.client.createBlob(owner, repo, markerBytes);
      treeUpdates.push({
        path,
        mode: "100644",
        type: "blob",
        sha: blobSha,
      });
      const st = await this.adapter.stat(path);
      nextFiles[path] = {
        gitSha: blobSha,
        mtime: st?.mtime ?? Date.now(),
        size: markerBytes.byteLength,
      };
      markConfigFlags(path, summary);
    } else {
      // "both": keep local file at original path (and push to GitHub),
      // save remote as a local-only conflict copy (ignored by sync so deleting it is permanent).
      const conflictPath = buildConflictCopyPath(path, "remote");
      await ensureParentDirs(this.adapter, conflictPath);
      await this.adapter.writeBinary(conflictPath, toArrayBuffer(remoteBytes));

      // Push local version to the original path so local changes are preserved
      const localBlobSha = await this.client.createBlob(
        owner,
        repo,
        localBytes
      );
      treeUpdates.push({
        path,
        mode: "100644",
        type: "blob",
        sha: localBlobSha,
      });
      const st = await this.adapter.stat(path);
      nextFiles[path] = {
        gitSha: localBlobSha,
        mtime: st?.mtime ?? Date.now(),
        size: localBytes.byteLength,
      };
    }

    if (countAsConflict) {
      summary.conflictsResolved++;
    } else if (choice === "remote") {
      summary.pulled++;
    } else if (choice === "local") {
      summary.pushed++;
    }
  }
}

function buildConflictCopyPath(path: string, deviceName: string): string {
  const safeDevice = deviceName.replace(/[^a-zA-Z0-9_-]/g, "") || "device";
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const lastSlash = path.lastIndexOf("/");
  const dir = lastSlash === -1 ? "" : path.slice(0, lastSlash + 1);
  const name = lastSlash === -1 ? path : path.slice(lastSlash + 1);
  const dot = name.lastIndexOf(".");
  if (dot <= 0) {
    return `${dir}${name} (conflict ${safeDevice} ${stamp})`;
  }
  return `${dir}${name.slice(0, dot)} (conflict ${safeDevice} ${stamp})${name.slice(dot)}`;
}

function getPluginCodeId(path: string): string | null {
  const match = path.match(
    /^\.obsidian\/plugins\/([^/]+)\/(main\.js|manifest\.json|styles\.css)$/
  );
  return match ? match[1] : null;
}

function compareSemver(a: string, b: string): number {
  const parse = (v: string) => {
    const clean = v.trim().replace(/^v/i, "");
    const [core, pre = ""] = clean.split("-", 2);
    const parts = core.split(".").map((n) => parseInt(n, 10) || 0);
    return { parts, pre };
  };
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.parts.length, pb.parts.length, 3);
  for (let i = 0; i < len; i++) {
    const diff = (pa.parts[i] ?? 0) - (pb.parts[i] ?? 0);
    if (diff !== 0) return diff;
  }
  if (pa.pre === pb.pre) return 0;
  if (!pa.pre) return 1;
  if (!pb.pre) return -1;
  return pa.pre.localeCompare(pb.pre);
}

function markConfigFlags(path: string, summary: SyncSummary): void {
  if (path.startsWith(".obsidian/")) {
    summary.configChanged = true;
    if (
      path.startsWith(".obsidian/plugins/") ||
      path === ".obsidian/community-plugins.json"
    ) {
      summary.pluginCodeChanged = true;
      const pid = getPluginCodeId(path);
      if (pid && !summary.updatedPluginIds.includes(pid)) {
        summary.updatedPluginIds.push(pid);
      }
    }
  }
}

function buildCommitMessage(deviceName: string, summary: SyncSummary): string {
  const parts: string[] = [];
  if (summary.pushed > 0) parts.push(`${summary.pushed} updated`);
  if (summary.merged > 0) parts.push(`${summary.merged} merged`);
  if (summary.deletedRemote > 0) parts.push(`${summary.deletedRemote} deleted`);
  if (summary.conflictsResolved > 0) {
    parts.push(`${summary.conflictsResolved} conflict(s) resolved`);
  }
  const detail = parts.length > 0 ? parts.join(", ") : "vault sync";
  return `Vault sync from ${deviceName}: ${detail}`;
}

async function runPool<T>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<void>
): Promise<void> {
  let index = 0;
  const workers = Array.from(
    { length: Math.min(concurrency, items.length) },
    async () => {
      while (index < items.length) {
        const current = items[index++];
        await worker(current);
      }
    }
  );
  await Promise.all(workers);
}
