import {
  App,
  Notice,
  PluginSettingTab,
  SecretComponent,
  Setting,
  TFile,
} from "obsidian";
import { GitHubRepoSummary, parseOwnerRepo } from "../github/client";
import { UPDATE_REPO } from "../github/updater";
import type GitHubVaultSyncPlugin from "../main";
import { ConflictStrategy } from "../types";
import { BranchSuggestModal, RepoSuggestModal } from "./suggest-modals";

export class GitHubSyncSettingTab extends PluginSettingTab {
  plugin: GitHubVaultSyncPlugin;
  private accountBadgeEl: HTMLElement | null = null;
  private cachedRepos: GitHubRepoSummary[] | null = null;

  constructor(app: App, plugin: GitHubVaultSyncPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    containerEl.createEl("h2", { text: "onsync" });

    // 1. Account Status Badge (auto-fetched from token)
    this.accountBadgeEl = containerEl.createDiv({ cls: "gvs-account-badge" });
    this.renderAccountBadgeText(
      this.plugin.settings.accountLogin
        ? `Signed in as @${this.plugin.settings.accountLogin}`
        : "Select a GitHub token secret below to connect",
      Boolean(this.plugin.settings.accountLogin)
    );

    // 2. Obsidian SecretStorage Token Selector (with fallback for Obsidian < 1.11.4)
    const canUseSecretComponent =
      typeof SecretComponent === "function" &&
      this.plugin.hasNativeSecretStorage();

    if (canUseSecretComponent) {
      const tokenSetting = new Setting(containerEl)
        .setName("GitHub token secret")
        .setDesc(
          "Select an Obsidian Secret containing your GitHub Personal Access Token (repo scope). The raw token is never saved in plugin settings."
        );

      const secretComp = new SecretComponent(this.app, tokenSetting.controlEl);
      secretComp
        .setValue(this.plugin.settings.tokenSecretName)
        .onChange(async (value) => {
          this.plugin.settings.tokenSecretName = value ?? "";
          this.cachedRepos = null;
          await this.plugin.saveSettings();
          await this.fetchAndDisplayAccount(true);
        });

      if (this.plugin.settings.tokenSecretName) {
        void this.fetchAndDisplayAccount(false);
      }
    } else {
      new Setting(containerEl)
        .setName("GitHub Personal Access Token")
        .setDesc(
          "Obsidian SecretStorage (v1.11.4+) is unavailable on this version. Token is stored locally on this device only (never in data.json)."
        )
        .addText((text) => {
          text.inputEl.type = "password";
          text
            .setPlaceholder("ghp_... or github_pat_...")
            .setValue(this.plugin.getFallbackToken())
            .onChange(async (value) => {
              this.plugin.setFallbackToken(value);
              this.cachedRepos = null;
              await this.fetchAndDisplayAccount(false);
            });
        });

      if (this.plugin.getFallbackToken()) {
        void this.fetchAndDisplayAccount(false);
      }
    }

    // 3. Repository with Auto-Suggest
    let repoTextComponent: { setValue: (v: string) => void } | null = null;
    let branchTextComponent: { setValue: (v: string) => void } | null = null;

    new Setting(containerEl)
      .setName("Repository")
      .setDesc("Target GitHub repository (owner/repo).")
      .addText((text) => {
        repoTextComponent = text;
        text
          .setPlaceholder("username/my-obsidian-vault")
          .setValue(this.plugin.settings.repo)
          .onChange(async (value) => {
            this.plugin.settings.repo = value.trim();
            await this.plugin.saveSettings();
          });
      })
      .addButton((btn) =>
        btn
          .setButtonText("Browse repos")
          .setTooltip("Fetch and auto-suggest your GitHub repositories")
          .onClick(async () => {
            btn.setDisabled(true);
            btn.setButtonText("Loading...");
            try {
              const repos =
                this.cachedRepos ?? (await this.plugin.client.listUserRepos());
              this.cachedRepos = repos;
              if (repos.length === 0) {
                new Notice("No repositories found for this GitHub account.");
                return;
              }
              new RepoSuggestModal(this.app, repos, async (picked) => {
                this.plugin.settings.repo = picked.full_name;
                this.plugin.settings.branch = picked.default_branch || "main";
                await this.plugin.saveSettings();
                repoTextComponent?.setValue(this.plugin.settings.repo);
                branchTextComponent?.setValue(this.plugin.settings.branch);
                new Notice(
                  `Selected ${picked.full_name} (branch: ${this.plugin.settings.branch})`
                );
              }).open();
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              new Notice(`Failed to load repositories: ${msg}`);
            } finally {
              btn.setDisabled(false);
              btn.setButtonText("Browse repos");
            }
          })
      );

    // 4. Branch with Auto-Suggest
    new Setting(containerEl)
      .setName("Branch")
      .setDesc("Git branch to sync with (defaults to repository default branch).")
      .addText((text) => {
        branchTextComponent = text;
        text
          .setPlaceholder("main")
          .setValue(this.plugin.settings.branch)
          .onChange(async (value) => {
            this.plugin.settings.branch = value.trim() || "main";
            await this.plugin.saveSettings();
          });
      })
      .addButton((btn) =>
        btn
          .setButtonText("Browse branches")
          .setTooltip("Fetch and auto-suggest branches for this repository")
          .onClick(async () => {
            btn.setDisabled(true);
            btn.setButtonText("Loading...");
            try {
              const { owner, repo } = parseOwnerRepo(this.plugin.settings.repo);
              const branches = await this.plugin.client.listRepoBranches(
                owner,
                repo
              );
              if (branches.length === 0) {
                new Notice(
                  "No branches yet (repository is empty — first sync will create the branch)."
                );
                return;
              }
              new BranchSuggestModal(this.app, branches, async (picked) => {
                this.plugin.settings.branch = picked.name;
                await this.plugin.saveSettings();
                branchTextComponent?.setValue(picked.name);
              }).open();
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              new Notice(`Failed to load branches: ${msg}`);
            } finally {
              btn.setDisabled(false);
              btn.setButtonText("Browse branches");
            }
          })
      );

    containerEl.createEl("h3", { text: "Sync Behavior" });

    new Setting(containerEl)
      .setName("Sync on Obsidian open")
      .setDesc("Automatically sync when Obsidian finishes loading.")
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.syncOnOpen)
          .onChange(async (value) => {
            this.plugin.settings.syncOnOpen = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Auto-sync interval (minutes)")
      .setDesc("Periodically sync in the background (0 to disable).")
      .addText((text) =>
        text
          .setValue(String(this.plugin.settings.autoSyncIntervalMinutes))
          .onChange(async (value) => {
            const num = Math.max(0, Number(value) || 0);
            this.plugin.settings.autoSyncIntervalMinutes = num;
            await this.plugin.saveSettings();
            this.plugin.resetTimers();
          })
      );

    new Setting(containerEl)
      .setName("Auto-sync debounce after edit (seconds)")
      .setDesc("Wait this long after editing a note before syncing (0 to disable).")
      .addText((text) =>
        text
          .setValue(String(this.plugin.settings.debounceSeconds))
          .onChange(async (value) => {
            const num = Math.max(0, Number(value) || 0);
            this.plugin.settings.debounceSeconds = num;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Sync .obsidian/ plugins, themes, snippets & settings")
      .setDesc(
        "Keep community plugins, templates, themes, CSS snippets, hotkeys, and settings identical across PC and Android (workspace layouts are always excluded)."
      )
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.syncObsidianConfig)
          .onChange(async (value) => {
            this.plugin.settings.syncObsidianConfig = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Delete local files when deleted on GitHub")
      .setDesc(
        "On by default so deletions sync across devices. Turn off if you want files deleted on GitHub to be kept locally."
      )
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.deleteLocalOnRemoteDelete)
          .onChange(async (value) => {
            this.plugin.settings.deleteLocalOnRemoteDelete = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Conflict resolution")
      .setDesc("How to handle simultaneous edits on two devices.")
      .addDropdown((dd) =>
        dd
          .addOption(
            "smart-merge-modal",
            "Smart 3-way merge + Conflict Modal (Recommended)"
          )
          .addOption("conflict-copy", "Always keep both (create conflict copy)")
          .addOption("ask", "Ask every time")
          .setValue(this.plugin.settings.conflictStrategy)
          .onChange(async (value) => {
            this.plugin.settings.conflictStrategy = value as ConflictStrategy;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Device name")
      .setDesc("Used in commit messages and conflict copy filenames.")
      .addText((text) =>
        text
          .setValue(this.plugin.settings.deviceName)
          .onChange(async (value) => {
            this.plugin.settings.deviceName = value.trim() || "Obsidian";
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Exclusions (.syncignore)")
      .setDesc("Create or open .syncignore in your vault root to exclude custom files.")
      .addButton((btn) =>
        btn.setButtonText("Edit .syncignore").onClick(async () => {
          await this.openOrCreateSyncIgnore();
        })
      );

    containerEl.createEl("h3", { text: "Plugin Updates" });

    new Setting(containerEl)
      .setName(`Update onsync (current: v${this.plugin.manifest.version})`)
      .setDesc(
        `Check github.com/${UPDATE_REPO} for a newer version and install it automatically without manual unzipping.`
      )
      .addButton((btn) =>
        btn
          .setButtonText("Check & update")
          .setCta()
          .onClick(async () => {
            btn.setDisabled(true);
            btn.setButtonText("Checking...");
            try {
              await this.plugin.checkAndInstallUpdate(false);
              this.display();
            } finally {
              btn.setDisabled(false);
              btn.setButtonText("Check & update");
            }
          })
      );
  }

  private async fetchAndDisplayAccount(notifyOnSuccess: boolean): Promise<void> {
    if (!this.plugin.getTokenFromSecretStorage()) {
      this.plugin.settings.accountLogin = "";
      await this.plugin.saveSettings();
      this.renderAccountBadgeText(
        "Configure your GitHub token below to connect",
        false
      );
      return;
    }

    this.renderAccountBadgeText("Verifying GitHub token...", false);
    try {
      const user = await this.plugin.client.getAuthenticatedUser();
      this.plugin.settings.accountLogin = user.login;
      await this.plugin.saveSettings();
      const label = user.name ? `@${user.login} (${user.name})` : `@${user.login}`;
      this.renderAccountBadgeText(`Signed in as ${label}`, true);
      if (notifyOnSuccess) {
        new Notice(`Connected to GitHub as @${user.login}`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.plugin.settings.accountLogin = "";
      await this.plugin.saveSettings();
      this.renderAccountBadgeText(`Auth failed: ${msg}`, false, true);
    }
  }

  private renderAccountBadgeText(
    text: string,
    isOk: boolean,
    isError = false
  ): void {
    if (!this.accountBadgeEl) return;
    this.accountBadgeEl.setText(text);
    this.accountBadgeEl.removeClass("is-ok", "is-err");
    if (isOk) {
      this.accountBadgeEl.addClass("is-ok");
    } else if (isError) {
      this.accountBadgeEl.addClass("is-err");
    }
  }

  private async openOrCreateSyncIgnore(): Promise<void> {
    const path = ".syncignore";
    if (!(await this.app.vault.adapter.exists(path))) {
      const starter = [
        "# Custom exclusions for onsync (gitignore syntax)",
        "# .obsidian/workspace.json and .obsidian/workspace-mobile.json are already excluded.",
        "*.tmp",
        "",
      ].join("\n");
      await this.app.vault.create(path, starter);
    }
    const file = this.app.vault.getAbstractFileByPath(path);
    if (file instanceof TFile) {
      await this.app.workspace.getLeaf(false).openFile(file);
    } else {
      new Notice("Created .syncignore at vault root.");
    }
  }
}
