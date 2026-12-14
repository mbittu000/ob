import { App, Modal, Notice } from "obsidian";
import {
  GitHubClient,
  GitHubCommitSummary,
  parseOwnerRepo,
} from "../github/client";
import { toArrayBuffer } from "../sync/vault-scanner";

export class FileHistoryModal extends Modal {
  private client: GitHubClient;
  private repoStr: string;
  private branch: string;
  private filePath: string;
  private commits: GitHubCommitSummary[] = [];

  constructor(
    app: App,
    client: GitHubClient,
    repoStr: string,
    branch: string,
    filePath: string
  ) {
    super(app);
    this.client = client;
    this.repoStr = repoStr;
    this.branch = branch;
    this.filePath = filePath;
  }

  async onOpen(): Promise<void> {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h2", { text: `History: ${this.filePath}` });
    const statusEl = contentEl.createEl("p", {
      text: "Loading commit history from GitHub...",
    });

    try {
      const { owner, repo } = parseOwnerRepo(this.repoStr);
      this.commits = await this.client.getFileCommits(
        owner,
        repo,
        this.branch,
        this.filePath
      );
      statusEl.remove();

      if (this.commits.length === 0) {
        contentEl.createEl("p", {
          text: "No commits found for this file yet.",
        });
        return;
      }

      const listEl = contentEl.createDiv({ cls: "gvs-history-list" });
      for (const commit of this.commits) {
        const item = listEl.createDiv({ cls: "gvs-history-item" });
        const info = item.createDiv({ cls: "gvs-history-info" });
        info.createDiv({
          text: commit.commit.message.split("\n")[0],
          cls: "gvs-history-msg",
        });
        info.createDiv({
          text: `${commit.sha.slice(0, 7)} • ${new Date(commit.commit.author.date).toLocaleString()}`,
          cls: "gvs-history-sub",
        });

        const restoreBtn = item.createEl("button", { text: "Restore" });
        restoreBtn.addEventListener("click", async () => {
          restoreBtn.disabled = true;
          restoreBtn.setText("Restoring...");
          try {
            const bytes = await this.client.getFileContentAtCommit(
              owner,
              repo,
              commit.sha,
              this.filePath
            );
            await this.app.vault.adapter.writeBinary(
              this.filePath,
              toArrayBuffer(bytes)
            );
            new Notice(
              `Restored "${this.filePath}" to commit ${commit.sha.slice(0, 7)}.`
            );
            this.close();
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            new Notice(`Failed to restore: ${msg}`);
            restoreBtn.disabled = false;
            restoreBtn.setText("Restore");
          }
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      statusEl.setText(`Error loading history: ${msg}`);
    }
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
