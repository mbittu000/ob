import { App, Modal } from "obsidian";
import { PluginSettings, SyncManifest, SyncMode, SyncState } from "../types";

export class SyncStatusModal extends Modal {
  private settings: PluginSettings;
  private manifest: SyncManifest;
  private state: SyncState;
  private lastError: string | null;
  private onTriggerSync: (mode: SyncMode) => Promise<void>;

  constructor(
    app: App,
    settings: PluginSettings,
    manifest: SyncManifest,
    state: SyncState,
    lastError: string | null,
    onTriggerSync: (mode: SyncMode) => Promise<void>
  ) {
    super(app);
    this.settings = settings;
    this.manifest = manifest;
    this.state = state;
    this.lastError = lastError;
    this.onTriggerSync = onTriggerSync;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();

    contentEl.createEl("h2", { text: "onsync Status" });

    const grid = contentEl.createDiv({ cls: "gvs-status-grid" });
    this.addRow(grid, "Status", this.state.toUpperCase());
    this.addRow(
      grid,
      "Account",
      this.settings.accountLogin ? `@${this.settings.accountLogin}` : "Not verified"
    );
    this.addRow(grid, "Repository", this.settings.repo || "Not configured");
    this.addRow(grid, "Branch", this.settings.branch || "main");
    this.addRow(grid, "Device", this.settings.deviceName);
    this.addRow(
      grid,
      "Last Sync",
      this.manifest.lastSyncTime
        ? new Date(this.manifest.lastSyncTime).toLocaleString()
        : "Never"
    );
    this.addRow(
      grid,
      "Last Commit",
      this.manifest.lastRemoteCommitSha
        ? this.manifest.lastRemoteCommitSha.slice(0, 7)
        : "None"
    );
    this.addRow(
      grid,
      "Tracked Files",
      String(Object.keys(this.manifest.files).length)
    );

    if (this.lastError) {
      const errEl = contentEl.createEl("p", {
        text: `Last error: ${this.lastError}`,
      });
      errEl.style.color = "var(--color-red)";
    }

    const btnRow = contentEl.createDiv({ cls: "gvs-button-row" });

    const syncBtn = btnRow.createEl("button", {
      text: "Sync Now",
      cls: "mod-cta",
    });
    syncBtn.addEventListener("click", () => {
      this.close();
      void this.onTriggerSync("bidirectional");
    });

    const pullBtn = btnRow.createEl("button", { text: "Pull" });
    pullBtn.addEventListener("click", () => {
      this.close();
      void this.onTriggerSync("pull_only");
    });

    const pushBtn = btnRow.createEl("button", { text: "Push" });
    pushBtn.addEventListener("click", () => {
      this.close();
      void this.onTriggerSync("push_only");
    });
  }

  private addRow(grid: HTMLElement, label: string, value: string): void {
    grid.createDiv({ text: label, cls: "gvs-status-label" });
    grid.createDiv({ text: value });
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
