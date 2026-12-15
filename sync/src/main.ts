import { Notice, Platform, Plugin, TAbstractFile } from "obsidian";
import { GitHubClient } from "./github/client";
import {
  checkForPluginUpdate,
  downloadPluginFiles,
} from "./github/updater";
import { SyncEngine } from "./sync/engine";
import { ensureParentDirs, toArrayBuffer } from "./sync/vault-scanner";
import { utf8Decode, utf8Encode } from "./utils/hash";
import { isDeviceOffline, isOfflineOrNetworkError } from "./utils/network";
import {
  DEFAULT_SETTINGS,
  EMPTY_MANIFEST,
  PluginSettings,
  SyncManifest,
  SyncMode,
  SyncState,
} from "./types";
import { promptConflictResolution } from "./ui/conflict-modal";
import { FileHistoryModal } from "./ui/history-modal";
import { GitHubSyncSettingTab } from "./ui/settings-tab";
import { SyncStatusModal } from "./ui/status-modal";

const MANIFEST_STORAGE_KEY = "onsync-manifest-v1";
const FALLBACK_TOKEN_KEY = "onsync-token-fallback-v1";

export default class GitHubVaultSyncPlugin extends Plugin {
  settings: PluginSettings = { ...DEFAULT_SETTINGS };
  manifestState: SyncManifest = { ...EMPTY_MANIFEST, files: {} };
  client!: GitHubClient;
  engine!: SyncEngine;

  private syncState: SyncState = "idle";
  private lastError: string | null = null;
  private statusBarEl: HTMLElement | null = null;
  private statusDotEl: HTMLElement | null = null;
  private statusTextEl: HTMLElement | null = null;
  private intervalTimerId: number | null = null;
  private debounceTimerId: number | null = null;
  private pendingOfflineSync = false;

  async onload(): Promise<void> {
    await this.loadSettings();
    await this.loadManifestState();

    this.client = new GitHubClient(() => this.getTokenFromSecretStorage());
    this.engine = new SyncEngine(
      this.app.vault.adapter,
      this.client,
      {
        onProgress: (msg) => this.updateStatusBar("syncing", msg),
        resolveConflict: (ctx) => promptConflictResolution(this.app, ctx),
      },
      this.app.vault
    );

    this.addSettingTab(new GitHubSyncSettingTab(this.app, this));

    // Status bar (Desktop & supported views)
    this.statusBarEl = this.addStatusBarItem();
    this.statusBarEl.addClass("gvs-status-bar");
    this.statusDotEl = this.statusBarEl.createSpan({
      cls: "gvs-status-dot is-idle",
    });
    this.statusTextEl = this.statusBarEl.createSpan({ text: "Sync: Idle" });
    this.statusBarEl.addEventListener("click", () => this.openStatusModal());

    // Ribbon button (works on Android & Desktop)
    this.addRibbonIcon("refresh-cw", "onsync: Sync now", () => {
      void this.triggerSync("bidirectional", true);
    });

    // Commands
    this.addCommand({
      id: "sync-now",
      name: "Sync now (pull & push)",
      callback: () => {
        void this.triggerSync("bidirectional", true);
      },
    });

    this.addCommand({
      id: "pull-from-github",
      name: "Pull from GitHub",
      callback: () => {
        void this.triggerSync("pull_only", true);
      },
    });

    this.addCommand({
      id: "push-to-github",
      name: "Push to GitHub",
      callback: () => {
        void this.triggerSync("push_only", true);
      },
    });

    this.addCommand({
      id: "force-pull-from-github",
      name: "Force pull from GitHub (overwrite local changes)",
      callback: () => {
        void this.triggerSync("force_pull", true);
      },
    });

    this.addCommand({
      id: "view-sync-status",
      name: "View sync status",
      callback: () => this.openStatusModal(),
    });

    this.addCommand({
      id: "view-active-file-history",
      name: "View active file history (GitHub)",
      callback: () => this.openActiveFileHistory(),
    });

    this.addCommand({
      id: "check-for-update",
      name: "Check for plugin update",
      callback: () => {
        void this.checkAndInstallUpdate(false);
      },
    });

    // Debounced auto-sync on vault edits
    const onVaultChange = (file: TAbstractFile) => {
      if (file.path === ".obsidian/workspace.json") return;
      this.scheduleDebouncedSync();
    };
    this.registerEvent(this.app.vault.on("modify", onVaultChange));
    this.registerEvent(this.app.vault.on("create", onVaultChange));
    this.registerEvent(this.app.vault.on("delete", onVaultChange));
    this.registerEvent(this.app.vault.on("rename", onVaultChange));

    this.resetTimers();

    // Auto-sync when connectivity returns after offline edits
    if (typeof window !== "undefined") {
      this.registerDomEvent(window, "offline", () => {
        this.updateStatusBar("idle", "Offline");
      });
      this.registerDomEvent(window, "online", () => {
        if (
          this.pendingOfflineSync &&
          this.isConfigured() &&
          !this.engine.running &&
          this.debounceTimerId === null
        ) {
          this.pendingOfflineSync = false;
          void this.triggerSync("bidirectional", false);
        }
      });
    }

    // Sync on Obsidian open
    this.app.workspace.onLayoutReady(() => {
      if (this.settings.syncOnOpen && this.isConfigured()) {
        void this.triggerSync("bidirectional", false);
      }
    });
  }

  onunload(): void {
    this.clearTimers();
  }

  hasNativeSecretStorage(): boolean {
    const ss = (this.app as unknown as { secretStorage?: { getSecret?: unknown } })
      .secretStorage;
    return Boolean(ss && typeof ss.getSecret === "function");
  }

  getTokenFromSecretStorage(): string | null {
    if (this.hasNativeSecretStorage()) {
      const secretName = this.settings.tokenSecretName;
      if (!secretName) return null;
      return this.app.secretStorage.getSecret(secretName);
    }
    const localToken = this.readDeviceStorage(FALLBACK_TOKEN_KEY);
    return localToken || null;
  }

  setFallbackToken(token: string): void {
    this.writeDeviceStorage(FALLBACK_TOKEN_KEY, token.trim() || null);
  }

  getFallbackToken(): string {
    return this.readDeviceStorage(FALLBACK_TOKEN_KEY) ?? "";
  }

  isConfigured(): boolean {
    return Boolean(
      this.settings.repo.includes("/") && this.getTokenFromSecretStorage()
    );
  }

  async loadSettings(): Promise<void> {
    const loaded = (await this.loadData()) as Partial<PluginSettings> | null;
    const defaultDevice = Platform.isMobile ? "Android" : "Desktop";
    this.settings = Object.assign(
      {},
      DEFAULT_SETTINGS,
      { deviceName: defaultDevice },
      loaded ?? {}
    );
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  private readDeviceStorage(key: string): string | null {
    try {
      const appAny = this.app as unknown as {
        loadLocalStorage?: (k: string) => unknown;
      };
      if (typeof appAny.loadLocalStorage === "function") {
        const val = appAny.loadLocalStorage(key);
        return typeof val === "string" ? val : null;
      }
      const vaultKey = `${this.app.vault.getName()}:${key}`;
      return window.localStorage.getItem(vaultKey);
    } catch {
      return null;
    }
  }

  private writeDeviceStorage(key: string, value: string | null): void {
    try {
      const appAny = this.app as unknown as {
        saveLocalStorage?: (k: string, v: unknown) => void;
      };
      if (typeof appAny.saveLocalStorage === "function") {
        appAny.saveLocalStorage(key, value);
        return;
      }
      const vaultKey = `${this.app.vault.getName()}:${key}`;
      if (value === null) {
        window.localStorage.removeItem(vaultKey);
      } else {
        window.localStorage.setItem(vaultKey, value);
      }
    } catch {
      // Ignore storage write errors
    }
  }

  private getStateFilePath(): string {
    const pluginDir = this.manifest.dir ?? ".obsidian/plugins/onsync";
    return `${pluginDir}/sync-state.json`;
  }

  private async loadManifestState(): Promise<void> {
    const statePath = this.getStateFilePath();
    try {
      if (await this.app.vault.adapter.exists(statePath)) {
        const buf = await this.app.vault.adapter.readBinary(statePath);
        const raw = utf8Decode(new Uint8Array(buf));
        const parsed = JSON.parse(raw) as SyncManifest;
        if (parsed && typeof parsed === "object" && parsed.files) {
          this.manifestState = parsed;
          return;
        }
      }
    } catch {
      // Fall through to legacy localStorage migration
    }

    try {
      const raw = this.readDeviceStorage(MANIFEST_STORAGE_KEY);
      if (typeof raw === "string" && raw.length > 0) {
        const parsed = JSON.parse(raw) as SyncManifest;
        if (parsed && typeof parsed === "object" && parsed.files) {
          this.manifestState = parsed;
          await this.saveManifestState();
          return;
        }
      }
    } catch {
      // Fallback to empty manifest if corrupted
    }
    this.manifestState = { ...EMPTY_MANIFEST, files: {} };
  }

  private async saveManifestState(): Promise<void> {
    const statePath = this.getStateFilePath();
    const json = JSON.stringify(this.manifestState);
    try {
      await ensureParentDirs(this.app.vault.adapter, statePath);
      await this.app.vault.adapter.writeBinary(
        statePath,
        toArrayBuffer(utf8Encode(json))
      );
    } catch {
      // Fallback to localStorage if file write fails
      this.writeDeviceStorage(MANIFEST_STORAGE_KEY, json);
    }
  }

  resetTimers(): void {
    this.clearTimers();
    if (this.settings.autoSyncIntervalMinutes > 0) {
      const ms = this.settings.autoSyncIntervalMinutes * 60 * 1000;
      this.intervalTimerId = window.setInterval(() => {
        if (
          this.isConfigured() &&
          !this.engine.running &&
          this.debounceTimerId === null
        ) {
          void this.triggerSync("bidirectional", false);
        }
      }, ms);
      this.registerInterval(this.intervalTimerId);
    }
  }

  private clearTimers(): void {
    if (this.intervalTimerId !== null) {
      window.clearInterval(this.intervalTimerId);
      this.intervalTimerId = null;
    }
    if (this.debounceTimerId !== null) {
      window.clearTimeout(this.debounceTimerId);
      this.debounceTimerId = null;
    }
  }

  private scheduleDebouncedSync(): void {
    if (this.settings.debounceSeconds <= 0 || !this.isConfigured()) return;
    if (this.debounceTimerId !== null) {
      window.clearTimeout(this.debounceTimerId);
    }
    this.debounceTimerId = window.setTimeout(() => {
      this.debounceTimerId = null;
      if (isDeviceOffline()) {
        this.pendingOfflineSync = true;
        this.updateStatusBar("idle", "Offline");
        return;
      }
      if (!this.engine.running) {
        void this.triggerSync("bidirectional", false);
      }
    }, this.settings.debounceSeconds * 1000);
  }

  async triggerSync(mode: SyncMode, showNotice: boolean): Promise<void> {
    if (!this.isConfigured()) {
      if (showNotice) {
        new Notice(
          "onsync: Please select your token secret and repository in settings."
        );
      }
      return;
    }

    if (this.engine.running) {
      if (showNotice) new Notice("Sync is already in progress.");
      return;
    }

    if (isDeviceOffline()) {
      this.pendingOfflineSync = true;
      this.updateStatusBar("idle", "Offline");
      if (showNotice) {
        new Notice("onsync: Offline — changes will sync when back online.");
      }
      return;
    }

    this.updateStatusBar("syncing", "Syncing...");
    this.lastError = null;

    try {
      const { summary, updatedManifest } = await this.engine.runSync(
        this.settings,
        this.manifestState,
        mode
      );
      this.manifestState = updatedManifest;
      await this.saveManifestState();
      this.pendingOfflineSync = false;

      const totalChanges =
        summary.pulled +
        summary.pushed +
        summary.merged +
        summary.deletedLocal +
        summary.deletedRemote +
        summary.conflictsResolved;

      this.updateStatusBar("idle", "Synced");

      if (showNotice || totalChanges > 0) {
        const parts: string[] = [];
        if (summary.pulled) parts.push(`↓${summary.pulled}`);
        if (summary.pushed) parts.push(`↑${summary.pushed}`);
        if (summary.merged) parts.push(`⇄${summary.merged}`);
        if (summary.deletedLocal || summary.deletedRemote) {
          parts.push(`✕${summary.deletedLocal + summary.deletedRemote}`);
        }
        if (summary.conflictsResolved) {
          parts.push(`⚠${summary.conflictsResolved}`);
        }
        const detail = parts.length > 0 ? parts.join(" ") : "Up to date";
        new Notice(`GitHub Sync: ${detail}`);
      }

      if (summary.skippedLargeFiles.length > 0) {
        new Notice(
          `Skipped ${summary.skippedLargeFiles.length} file(s) over 50 MB: ${summary.skippedLargeFiles.join(", ")}`,
          8000
        );
      }

      if (summary.pluginCodeChanged) {
        await this.reloadUpdatedPlugins(summary.updatedPluginIds);
      }
    } catch (err) {
      if (isOfflineOrNetworkError(err)) {
        this.pendingOfflineSync = true;
        this.updateStatusBar("idle", "Offline");
        if (showNotice) {
          new Notice(
            "onsync: Offline — could not reach GitHub. Will sync when online."
          );
        }
        return;
      }
      const msg = err instanceof Error ? err.message : String(err);
      this.lastError = msg;
      this.updateStatusBar("error", "Sync error");
      new Notice(`GitHub Sync failed: ${msg}`, 8000);
    }
  }

  private async reloadUpdatedPlugins(updatedPluginIds: string[]): Promise<void> {
    const pluginsManager = (
      this.app as unknown as {
        plugins?: {
          enabledPlugins?: Set<string>;
          loadManifests?: () => Promise<void>;
          disablePlugin?: (id: string) => Promise<void>;
          enablePlugin?: (id: string) => Promise<void>;
        };
      }
    ).plugins;

    if (
      !pluginsManager ||
      typeof pluginsManager.disablePlugin !== "function" ||
      typeof pluginsManager.enablePlugin !== "function"
    ) {
      new Notice(
        "Plugin files were updated from GitHub. Reload Obsidian to apply plugin code changes.",
        8000
      );
      return;
    }

    const selfId = this.manifest.id;
    const otherIds = updatedPluginIds.filter((id) => id !== selfId);
    const reloaded: string[] = [];

    for (const id of otherIds) {
      if (pluginsManager.enabledPlugins && !pluginsManager.enabledPlugins.has(id)) {
        continue;
      }
      try {
        await pluginsManager.disablePlugin(id);
        await pluginsManager.loadManifests?.();
        await pluginsManager.enablePlugin(id);
        reloaded.push(id);
      } catch {
        // Ignore individual plugin reload errors
      }
    }

    if (updatedPluginIds.includes(selfId)) {
      new Notice("onsync updated from GitHub! Reloading plugin...", 5000);
      window.setTimeout(async () => {
        try {
          await pluginsManager.disablePlugin!(selfId);
          await pluginsManager.loadManifests?.();
          await pluginsManager.enablePlugin!(selfId);
        } catch {
          new Notice("Please restart Obsidian to finish loading the onsync update.");
        }
      }, 250);
    } else if (reloaded.length > 0) {
      new Notice(`Updated & reloaded plugin(s): ${reloaded.join(", ")}`, 6000);
    } else {
      new Notice(
        "Plugin files were updated from GitHub. Reload Obsidian to apply plugin code changes.",
        8000
      );
    }
  }

  private updateStatusBar(state: SyncState, text: string): void {
    this.syncState = state;
    if (this.statusDotEl) {
      this.statusDotEl.removeClass("is-idle", "is-syncing", "is-error");
      this.statusDotEl.addClass(`is-${state}`);
    }
    if (this.statusTextEl) {
      this.statusTextEl.setText(`Sync: ${text}`);
    }
  }

  private openStatusModal(): void {
    new SyncStatusModal(
      this.app,
      this.settings,
      this.manifestState,
      this.syncState,
      this.lastError,
      (mode) => this.triggerSync(mode, true)
    ).open();
  }

  private openActiveFileHistory(): void {
    if (!this.isConfigured()) {
      new Notice("Configure onsync in settings first.");
      return;
    }
    const active = this.app.workspace.getActiveFile();
    if (!active) {
      new Notice("Open a note first to view its GitHub history.");
      return;
    }
    new FileHistoryModal(
      this.app,
      this.client,
      this.settings.repo,
      this.settings.branch || "main",
      active.path
    ).open();
  }

  async checkAndInstallUpdate(silentIfUpToDate = false): Promise<void> {
    try {
      const check = await checkForPluginUpdate(this.manifest.version);
      if (!check.hasUpdate) {
        if (!silentIfUpToDate) {
          new Notice(`onsync is up to date (v${check.currentVersion}).`);
        }
        return;
      }

      new Notice(
        `Updating onsync from v${check.currentVersion} to v${check.latestVersion}...`
      );
      const files = await downloadPluginFiles(
        check.assetUrls,
        undefined,
        check.zipUrl
      );
      const pluginDir = this.manifest.dir ?? ".obsidian/plugins/onsync";
      const adapter = this.app.vault.adapter;
      if (!(await adapter.exists(pluginDir))) {
        await adapter.mkdir(pluginDir);
      }

      await Promise.all([
        adapter.writeBinary(`${pluginDir}/manifest.json`, files.manifest),
        adapter.writeBinary(`${pluginDir}/main.js`, files.mainJs),
        adapter.writeBinary(`${pluginDir}/styles.css`, files.stylesCss),
      ]);

      this.manifest.version = check.latestVersion;

      new Notice(
        `onsync updated to v${check.latestVersion}! Reloading plugin...`,
        6000
      );

      const pluginsManager = (
        this.app as unknown as {
          plugins?: {
            manifests?: Record<string, { version?: string }>;
            loadManifests?: () => Promise<void>;
            disablePlugin?: (id: string) => Promise<void>;
            enablePlugin?: (id: string) => Promise<void>;
          };
        }
      ).plugins;

      if (
        pluginsManager &&
        typeof pluginsManager.disablePlugin === "function" &&
        typeof pluginsManager.enablePlugin === "function"
      ) {
        const pluginId = this.manifest.id;
        window.setTimeout(async () => {
          try {
            await pluginsManager.disablePlugin!(pluginId);
            await pluginsManager.loadManifests?.();
            if (pluginsManager.manifests?.[pluginId]) {
              pluginsManager.manifests[pluginId].version = check.latestVersion;
            }
            await pluginsManager.enablePlugin!(pluginId);
          } catch {
            new Notice("Please restart Obsidian to finish loading the update.");
          }
        }, 250);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      new Notice(`onsync update failed: ${msg}`, 8000);
    }
  }
}
