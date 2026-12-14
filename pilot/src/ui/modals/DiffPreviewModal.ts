import { diffLines } from "diff";
import { App, Modal } from "obsidian";

export interface DiffPreviewOptions {
  filePath: string;
  originalContent: string;
  newContent: string;
  onAutoAcceptToggle?: (enabled: boolean) => void;
}

export function openDiffPreviewModal(app: App, options: DiffPreviewOptions): Promise<boolean> {
  return new Promise((resolve) => {
    const modal = new DiffPreviewModal(app, options, resolve);
    modal.open();
  });
}

class DiffPreviewModal extends Modal {
  private resolved = false;

  constructor(
    app: App,
    private readonly options: DiffPreviewOptions,
    private readonly onResolve: (accepted: boolean) => void
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("pilot-diff-modal");

    contentEl.createEl("h3", { text: `Review changes: ${this.options.filePath}` });

    const diffBox = contentEl.createDiv({ cls: "pilot-diff-box" });
    const parts = diffLines(this.options.originalContent, this.options.newContent);

    for (const part of parts) {
      const cls = part.added
        ? "pilot-diff-line is-added"
        : part.removed
          ? "pilot-diff-line is-removed"
          : "pilot-diff-line";
      const prefix = part.added ? "+ " : part.removed ? "- " : "  ";
      const lines = part.value.replace(/\n$/, "").split("\n");
      for (const line of lines) {
        diffBox.createDiv({ cls, text: `${prefix}${line}` });
      }
    }

    const footer = contentEl.createDiv({ cls: "pilot-diff-footer" });

    if (this.options.onAutoAcceptToggle) {
      const autoLabel = footer.createEl("label", { cls: "pilot-diff-auto-label" });
      const cb = autoLabel.createEl("input", { type: "checkbox" });
      cb.addEventListener("change", () => this.options.onAutoAcceptToggle?.(cb.checked));
      autoLabel.createSpan({ text: "Auto-accept future edits" });
    }

    const actions = footer.createDiv({ cls: "pilot-diff-actions" });
    const rejectBtn = actions.createEl("button", { text: "Reject" });
    const acceptBtn = actions.createEl("button", { text: "Accept Changes", cls: "mod-cta" });

    rejectBtn.addEventListener("click", () => this.finish(false));
    acceptBtn.addEventListener("click", () => this.finish(true));
  }

  private finish(accepted: boolean): void {
    if (this.resolved) return;
    this.resolved = true;
    this.close();
    this.onResolve(accepted);
  }

  onClose(): void {
    if (!this.resolved) {
      this.resolved = true;
      this.onResolve(false);
    }
  }
}
