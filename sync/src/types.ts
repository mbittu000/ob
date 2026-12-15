export type ConflictStrategy = "smart-merge-modal" | "conflict-copy" | "ask";

export type SyncMode = "bidirectional" | "pull_only" | "push_only" | "force_pull";

export interface PluginSettings {
  /** Name/ID of the secret stored in Obsidian's SecretStorage (never the raw PAT). */
  tokenSecretName: string;
  /** Auto-fetched GitHub username for display. */
  accountLogin: string;
  /** Target repository in "owner/repo" format. */
  repo: string;
  /** Target branch name (e.g. "main"). */
  branch: string;
  /** Automatically sync when Obsidian finishes loading. */
  syncOnOpen: boolean;
  /** Periodic auto-sync interval in minutes (0 disables periodic sync). */
  autoSyncIntervalMinutes: number;
  /** Debounce delay in seconds after local edits (0 disables edit-triggered sync). */
  debounceSeconds: number;
  /** Sync .obsidian/ plugins, themes, snippets, templates, and settings. */
  syncObsidianConfig: boolean;
  /** Delete local files if they were deleted on GitHub (on by default so deletions sync across devices). */
  deleteLocalOnRemoteDelete: boolean;
  /** How to resolve simultaneous local + remote edits. */
  conflictStrategy: ConflictStrategy;
  /** Friendly device identifier used in commit messages and conflict copies. */
  deviceName: string;
}

export const DEFAULT_SETTINGS: PluginSettings = {
  tokenSecretName: "",
  accountLogin: "",
  repo: "",
  branch: "main",
  syncOnOpen: true,
  autoSyncIntervalMinutes: 5,
  debounceSeconds: 15,
  syncObsidianConfig: true,
  deleteLocalOnRemoteDelete: true,
  conflictStrategy: "smart-merge-modal",
  deviceName: "Obsidian",
};

export interface SyncFileRecord {
  gitSha: string;
  mtime: number;
  size: number;
}

export interface SyncManifest {
  lastRemoteCommitSha: string | null;
  lastSyncTime: number | null;
  files: Record<string, SyncFileRecord>;
}

export const EMPTY_MANIFEST: SyncManifest = {
  lastRemoteCommitSha: null,
  lastSyncTime: null,
  files: {},
};

export interface LocalFileEntry {
  path: string;
  gitSha: string;
  mtime: number;
  size: number;
}

export interface RemoteTreeEntry {
  path: string;
  sha: string;
  size?: number;
  type: "blob" | "tree";
}

export type SyncActionType =
  | "pull"
  | "push"
  | "delete_local"
  | "delete_remote"
  | "merge"
  | "conflict";

export interface SyncAction {
  type: SyncActionType;
  path: string;
  baseSha?: string;
  localSha?: string;
  remoteSha?: string;
  localMtime?: number;
}

export type ConflictChoice = "local" | "remote" | "both" | "markers";

export interface ConflictResolutionResult {
  choice: ConflictChoice;
  applyToAll?: boolean;
}

export interface ConflictContext {
  path: string;
  isText: boolean;
  allowMarkers?: boolean;
  localText?: string;
  remoteText?: string;
  markerText?: string;
  localSize: number;
  remoteSize: number;
  localMtime: number;
}

export interface SyncSummary {
  pulled: number;
  pushed: number;
  merged: number;
  deletedLocal: number;
  deletedRemote: number;
  conflictsResolved: number;
  commitSha: string | null;
  configChanged: boolean;
  pluginCodeChanged: boolean;
  updatedPluginIds: string[];
  skippedLargeFiles: string[];
}

export type SyncState = "idle" | "syncing" | "error";
