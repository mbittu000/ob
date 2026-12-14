import { App, FuzzySuggestModal, TFile, TFolder, setIcon } from "obsidian";
import { filterPromptCommands, type PromptCommand } from "../../prompts/promptCommands";
import type { AgentMode, ModelChoice } from "../../settings";
import type { SkillDefinition } from "../../skills/skillsStore";

export interface AttachedContext {
  notes: TFile[];
  folders: string[];
  tags: string[];
  skills: string[];
}

interface MentionCandidate {
  kind: "note" | "folder" | "tool";
  label: string;
  sublabel?: string;
  file?: TFile;
  value: string;
}

class NotePickerModal extends FuzzySuggestModal<TFile> {
  constructor(app: App, private readonly onPick: (file: TFile) => void) {
    super(app);
    this.setPlaceholder("Pick a note to attach...");
  }
  getItems(): TFile[] {
    return this.app.vault.getMarkdownFiles();
  }
  getItemText(item: TFile): string {
    return item.path;
  }
  onChooseItem(item: TFile): void {
    this.onPick(item);
  }
}

export interface ComposerCallbacks {
  onSend: (text: string) => void;
  onStop: () => void;
  onModelChange: (key: string) => void;
  onModeChange: (mode: AgentMode) => void;
  getModelChoices: () => ModelChoice[];
  getActiveModelKey: () => string;
  getPrompts: () => PromptCommand[];
  loadSkills: () => Promise<SkillDefinition[]>;
}

export class ComposerView {
  private readonly wrapEl: HTMLElement;
  private readonly typeaheadEl: HTMLElement;
  private readonly modelMenuEl: HTMLElement;
  private readonly chipBarEl: HTMLElement;
  private readonly modelBtnEl: HTMLButtonElement;
  private readonly modeToggleBtn: HTMLButtonElement;
  private readonly textareaEl: HTMLTextAreaElement;
  private readonly actionBtnEl: HTMLButtonElement;

  private includeActiveNote = true;
  private activeFile: TFile | null = null;
  private attached: AttachedContext = { notes: [], folders: [], tags: [], skills: [] };
  private isGenerating = false;
  private selectedIndex = 0;
  private activeMode: AgentMode;
  private modelMenuOpen = false;
  private modelFilter = "";
  private activeTrigger:
    | { type: "mention"; items: MentionCandidate[] }
    | { type: "slash"; items: PromptCommand[] }
    | { type: "skill"; items: SkillDefinition[] }
    | null = null;

  constructor(
    parentEl: HTMLElement,
    private readonly app: App,
    initialMode: AgentMode,
    private readonly callbacks: ComposerCallbacks
  ) {
    this.activeMode = initialMode;
    this.wrapEl = parentEl.createDiv({ cls: "pilot-composer-wrap" });
    this.typeaheadEl = this.wrapEl.createDiv({ cls: "pilot-typeahead" });
    this.typeaheadEl.hide();

    this.modelMenuEl = this.wrapEl.createDiv({ cls: "pilot-model-menu" });
    this.modelMenuEl.hide();

    // Row 1: Single horizontally-scrollable chip bar (Mode + Model + Context)
    this.chipBarEl = this.wrapEl.createDiv({ cls: "pilot-chip-bar" });

    this.modeToggleBtn = this.chipBarEl.createEl("button", {
      cls: "pilot-chip pilot-mode-chip",
      attr: { type: "button", title: "Tap to switch Agent / Ask mode" }
    });
    this.modeToggleBtn.addEventListener("click", () => {
      this.setMode(this.activeMode === "agent" ? "ask" : "agent");
    });

    this.modelBtnEl = this.chipBarEl.createEl("button", {
      cls: "pilot-chip pilot-model-chip-btn",
      attr: { type: "button", title: "Choose AI model" }
    });
    this.modelBtnEl.addEventListener("click", (e) => {
      e.stopPropagation();
      this.toggleModelMenu();
    });

    document.addEventListener("click", (e) => {
      if (this.modelMenuOpen && !this.modelMenuEl.contains(e.target as Node) && e.target !== this.modelBtnEl) {
        this.closeModelMenu();
      }
    });

    // Row 2: Phone-first rounded input bar [ textarea | send ]
    const inputRow = this.wrapEl.createDiv({ cls: "pilot-input-pill" });
    this.textareaEl = inputRow.createEl("textarea", {
      cls: "pilot-composer-textarea",
      attr: {
        placeholder: "Ask Go Pilot…",
        rows: "1"
      }
    });

    this.textareaEl.addEventListener("input", () => {
      this.selectedIndex = 0;
      this.autoResizeTextarea();
      this.updateTypeahead();
      this.updateActionButton();
    });

    this.textareaEl.addEventListener("keydown", (e) => this.handleKeyDown(e));

    this.actionBtnEl = inputRow.createEl("button", {
      cls: "pilot-circle-btn is-send",
      attr: { type: "button", title: "Send message" }
    });
    this.actionBtnEl.addEventListener("click", () => {
      if (this.isGenerating) {
        this.callbacks.onStop();
      } else {
        this.triggerSend();
      }
    });

    this.activeFile = this.app.workspace.getActiveFile();
    this.syncModeButton();
    this.refreshModels();
    this.renderChipBarContext();
    this.updateActionButton();
  }

  private setMode(mode: AgentMode): void {
    this.activeMode = mode;
    this.syncModeButton();
    this.callbacks.onModeChange(mode);
  }

  private syncModeButton(): void {
    this.modeToggleBtn.empty();
    setIcon(this.modeToggleBtn.createSpan(), this.activeMode === "agent" ? "sparkles" : "message-square");
    this.modeToggleBtn.createSpan({ text: this.activeMode === "agent" ? "Agent" : "Ask" });
    this.modeToggleBtn.toggleClass("is-active", this.activeMode === "agent");
  }

  private autoResizeTextarea(): void {
    this.textareaEl.style.height = "auto";
    this.textareaEl.style.height = `${Math.min(this.textareaEl.scrollHeight, 110)}px`;
  }

  setActiveFile(file: TFile | null): void {
    this.activeFile = file;
    this.renderChipBarContext();
  }

  getContext(): { includeActiveNote: boolean; activeFile: TFile | null; attached: AttachedContext } {
    return {
      includeActiveNote: this.includeActiveNote,
      activeFile: this.activeFile,
      attached: this.attached
    };
  }

  clearAttached(): void {
    this.attached = { notes: [], folders: [], tags: [], skills: [] };
    this.renderChipBarContext();
  }

  setGenerating(generating: boolean): void {
    this.isGenerating = generating;
    this.updateActionButton();
  }

  refreshModels(): void {
    const choices = this.callbacks.getModelChoices();
    const activeKey = this.callbacks.getActiveModelKey();
    const active = choices.find((c) => c.key === activeKey) ?? choices[0];

    this.modelBtnEl.empty();
    setIcon(this.modelBtnEl.createSpan(), "cpu");
    const shortName = active ? active.model.split("/").pop() || active.model : "Select model";
    this.modelBtnEl.createSpan({ cls: "pilot-model-chip-label", text: shortName });
    setIcon(this.modelBtnEl.createSpan(), "chevron-down");

    if (this.modelMenuOpen) {
      this.renderModelMenu();
    }
  }

  private toggleModelMenu(): void {
    if (this.modelMenuOpen) {
      this.closeModelMenu();
    } else {
      this.modelMenuOpen = true;
      this.modelFilter = "";
      this.renderModelMenu();
      this.modelMenuEl.show();
    }
  }

  private closeModelMenu(): void {
    this.modelMenuOpen = false;
    this.modelMenuEl.hide();
  }

  private renderModelMenu(): void {
    this.modelMenuEl.empty();
    const choices = this.callbacks.getModelChoices();
    const activeKey = this.callbacks.getActiveModelKey();

    if (choices.length === 0) {
      this.modelMenuEl.createDiv({
        cls: "pilot-model-menu-empty",
        text: "No models yet. Add a provider in Settings."
      });
      return;
    }

    if (choices.length > 5) {
      const search = this.modelMenuEl.createEl("input", {
        cls: "pilot-model-menu-search",
        attr: { type: "text", placeholder: "Search models…" }
      });
      search.value = this.modelFilter;
      search.addEventListener("input", () => {
        this.modelFilter = search.value.trim().toLowerCase();
        renderRows();
      });
    }

    const listEl = this.modelMenuEl.createDiv({ cls: "pilot-model-menu-list" });
    const renderRows = () => {
      listEl.empty();
      const filtered = choices.filter(
        (c) =>
          !this.modelFilter ||
          c.model.toLowerCase().includes(this.modelFilter) ||
          c.providerName.toLowerCase().includes(this.modelFilter)
      );

      for (const c of filtered) {
        const isCurrent = c.key === activeKey;
        const row = listEl.createEl("button", {
          cls: `pilot-model-menu-item ${isCurrent ? "is-selected" : ""}`,
          attr: { type: "button" }
        });
        const info = row.createDiv({ cls: "pilot-model-menu-info" });
        info.createSpan({ cls: "pilot-model-menu-name", text: c.model });
        info.createSpan({ cls: "pilot-model-menu-provider", text: c.providerName });
        if (isCurrent) {
          const check = row.createSpan({ cls: "pilot-model-menu-check" });
          setIcon(check, "check");
        }
        row.addEventListener("click", () => {
          this.callbacks.onModelChange(c.key);
          this.closeModelMenu();
          this.refreshModels();
        });
      }
    };
    renderRows();
  }

  private updateActionButton(): void {
    this.actionBtnEl.empty();
    if (this.isGenerating) {
      this.actionBtnEl.removeClass("is-send");
      this.actionBtnEl.addClass("is-stop");
      this.actionBtnEl.disabled = false;
      this.actionBtnEl.title = "Stop generating";
      setIcon(this.actionBtnEl, "square");
    } else {
      this.actionBtnEl.removeClass("is-stop");
      this.actionBtnEl.addClass("is-send");
      this.actionBtnEl.disabled = !this.textareaEl.value.trim();
      this.actionBtnEl.title = "Send message";
      setIcon(this.actionBtnEl, "arrow-up");
    }
  }

  private renderChipBarContext(): void {
    for (const el of Array.from(this.chipBarEl.children)) {
      if (el !== this.modeToggleBtn && el !== this.modelBtnEl) {
        el.remove();
      }
    }

    const addBtn = this.chipBarEl.createEl("button", {
      cls: "pilot-chip",
      attr: { type: "button", title: "Attach note to context" }
    });
    setIcon(addBtn.createSpan(), "plus");
    addBtn.createSpan({ text: "Note" });
    addBtn.addEventListener("click", () => {
      new NotePickerModal(this.app, (file) => {
        if (!this.attached.notes.some((n) => n.path === file.path)) {
          this.attached.notes.push(file);
          this.renderChipBarContext();
        }
      }).open();
    });

    if (this.activeFile) {
      const pill = this.chipBarEl.createEl("button", {
        cls: `pilot-chip ${this.includeActiveNote ? "is-active" : "is-muted"}`,
        attr: {
          type: "button",
          title: this.includeActiveNote ? "Tap to exclude active note" : "Tap to include active note"
        }
      });
      setIcon(pill.createSpan(), "file-text");
      pill.createSpan({ text: this.activeFile.basename });
      pill.addEventListener("click", () => {
        this.includeActiveNote = !this.includeActiveNote;
        this.renderChipBarContext();
      });
    }

    for (const file of this.attached.notes) {
      const pill = this.chipBarEl.createSpan({ cls: "pilot-chip is-active" });
      setIcon(pill.createSpan(), "file-text");
      pill.createSpan({ text: file.basename });
      const removeBtn = pill.createEl("button", { cls: "pilot-ctx-remove", attr: { type: "button" } });
      setIcon(removeBtn, "x");
      removeBtn.addEventListener("click", () => {
        this.attached.notes = this.attached.notes.filter((n) => n.path !== file.path);
        this.renderChipBarContext();
      });
    }

    for (const folder of this.attached.folders) {
      const pill = this.chipBarEl.createSpan({ cls: "pilot-chip is-active" });
      setIcon(pill.createSpan(), "folder");
      pill.createSpan({ text: folder });
      const removeBtn = pill.createEl("button", { cls: "pilot-ctx-remove", attr: { type: "button" } });
      setIcon(removeBtn, "x");
      removeBtn.addEventListener("click", () => {
        this.attached.folders = this.attached.folders.filter((f) => f !== folder);
        this.renderChipBarContext();
      });
    }

    for (const slug of this.attached.skills) {
      const pill = this.chipBarEl.createSpan({ cls: "pilot-chip is-active pilot-skill-chip" });
      setIcon(pill.createSpan(), "wand-2");
      pill.createSpan({ text: `#${slug}` });
      const removeBtn = pill.createEl("button", { cls: "pilot-ctx-remove", attr: { type: "button" } });
      setIcon(removeBtn, "x");
      removeBtn.addEventListener("click", () => {
        this.attached.skills = this.attached.skills.filter((s) => s !== slug);
        this.renderChipBarContext();
      });
    }
  }

  private updateTypeahead(): void {
    const val = this.textareaEl.value;
    const slashMatch = val.match(/^\/([^\s]*)$/);
    if (slashMatch) {
      const items = filterPromptCommands(this.callbacks.getPrompts(), slashMatch[1]).slice(0, 8);
      if (items.length > 0) {
        this.activeTrigger = { type: "slash", items };
        this.renderTypeahead();
        return;
      }
    }

    const skillMatch = val.match(/(?:^|\s)#([^\s]*)$/);
    if (skillMatch) {
      const q = skillMatch[1].toLowerCase();
      void this.callbacks.loadSkills().then((allSkills) => {
        // Ensure user is still typing this #skill trigger
        if (!/(?:^|\s)#([^\s]*)$/.test(this.textareaEl.value)) return;
        const items = allSkills
          .filter((s) => !q || s.slug.includes(q) || s.name.toLowerCase().includes(q))
          .slice(0, 10);
        if (items.length > 0) {
          this.activeTrigger = { type: "skill", items };
          this.renderTypeahead();
        } else {
          this.activeTrigger = null;
          this.typeaheadEl.hide();
        }
      });
      return;
    }

    const atMatch = val.match(/(?:^|\s)@([^\s]*)$/);
    if (atMatch) {
      const q = atMatch[1].toLowerCase();
      const items: MentionCandidate[] = [];
      const toolShortcuts = [
        { label: "dataview", sublabel: "Query vault via Dataview DQL" },
        { label: "templater", sublabel: "Create or apply templates" },
        { label: "tasks", sublabel: "List, add, or toggle tasks" },
        { label: "canvas", sublabel: "Read or create .canvas boards" },
        { label: "commands", sublabel: "Run Obsidian / plugin commands" }
      ];
      for (const t of toolShortcuts) {
        if (!q || t.label.includes(q)) {
          items.push({ kind: "tool", label: `@${t.label}`, sublabel: t.sublabel, value: `@${t.label}` });
        }
      }
      for (const file of this.app.vault.getMarkdownFiles()) {
        if (!q || file.path.toLowerCase().includes(q)) {
          items.push({ kind: "note", label: file.basename, sublabel: file.path, file, value: file.path });
        }
        if (items.length >= 14) break;
      }
      for (const af of this.app.vault.getAllLoadedFiles()) {
        if (af instanceof TFolder && af.path && (!q || af.path.toLowerCase().includes(q))) {
          items.push({ kind: "folder", label: af.name, sublabel: af.path, value: af.path });
        }
        if (items.length >= 20) break;
      }

      const trimmed = items.slice(0, 12);
      if (trimmed.length > 0) {
        this.activeTrigger = { type: "mention", items: trimmed };
        this.renderTypeahead();
        return;
      }
    }

    this.activeTrigger = null;
    this.typeaheadEl.hide();
  }

  private renderTypeahead(): void {
    this.typeaheadEl.empty();
    if (!this.activeTrigger) {
      this.typeaheadEl.hide();
      return;
    }

    if (this.activeTrigger.type === "slash") {
      this.activeTrigger.items.forEach((cmd, idx) => {
        const row = this.typeaheadEl.createEl("button", {
          cls: `pilot-typeahead-item ${idx === this.selectedIndex % this.activeTrigger!.items.length ? "is-selected" : ""}`,
          attr: { type: "button" }
        });
        row.createSpan({ cls: "pilot-typeahead-label", text: `/${cmd.trigger}` });
        row.createSpan({ cls: "pilot-typeahead-sub", text: cmd.title });
        row.addEventListener("mousedown", (e) => {
          e.preventDefault();
          this.applySlash(cmd);
        });
      });
    } else if (this.activeTrigger.type === "skill") {
      this.activeTrigger.items.forEach((skill, idx) => {
        const row = this.typeaheadEl.createEl("button", {
          cls: `pilot-typeahead-item ${idx === this.selectedIndex % this.activeTrigger!.items.length ? "is-selected" : ""}`,
          attr: { type: "button" }
        });
        setIcon(row.createSpan(), "wand-2");
        row.createSpan({ cls: "pilot-typeahead-label", text: `#${skill.slug}` });
        if (skill.description) {
          row.createSpan({ cls: "pilot-typeahead-sub", text: skill.description });
        }
        row.addEventListener("mousedown", (e) => {
          e.preventDefault();
          this.applySkill(skill);
        });
      });
    } else {
      this.activeTrigger.items.forEach((item, idx) => {
        const row = this.typeaheadEl.createEl("button", {
          cls: `pilot-typeahead-item ${idx === this.selectedIndex % this.activeTrigger!.items.length ? "is-selected" : ""}`,
          attr: { type: "button" }
        });
        const iconEl = row.createSpan();
        setIcon(iconEl, item.kind === "note" ? "file-text" : item.kind === "folder" ? "folder" : "wrench");
        row.createSpan({ cls: "pilot-typeahead-label", text: item.label });
        if (item.sublabel) {
          row.createSpan({ cls: "pilot-typeahead-sub", text: item.sublabel });
        }
        row.addEventListener("mousedown", (e) => {
          e.preventDefault();
          this.applyMention(item);
        });
      });
    }

    this.typeaheadEl.show();
  }

  private applyMention(item: MentionCandidate): void {
    const replaced = this.textareaEl.value.replace(/@([^\s]*)$/, "");
    if (item.kind === "note" && item.file) {
      if (!this.attached.notes.some((n) => n.path === item.file!.path)) {
        this.attached.notes.push(item.file);
        this.renderChipBarContext();
      }
      this.textareaEl.value = replaced;
    } else if (item.kind === "folder") {
      if (!this.attached.folders.includes(item.value)) {
        this.attached.folders.push(item.value);
        this.renderChipBarContext();
      }
      this.textareaEl.value = replaced;
    } else {
      this.textareaEl.value = `${replaced}${item.value} `;
    }
    this.activeTrigger = null;
    this.typeaheadEl.hide();
    this.autoResizeTextarea();
    this.updateActionButton();
    this.textareaEl.focus();
  }

  private applySlash(cmd: PromptCommand): void {
    this.textareaEl.value = cmd.template;
    this.activeTrigger = null;
    this.typeaheadEl.hide();
    this.autoResizeTextarea();
    this.updateActionButton();
    this.textareaEl.focus();
  }

  private applySkill(skill: SkillDefinition): void {
    this.textareaEl.value = this.textareaEl.value.replace(/#([^\s]*)$/, "");
    if (!this.attached.skills.includes(skill.slug)) {
      this.attached.skills.push(skill.slug);
      this.renderChipBarContext();
    }
    this.activeTrigger = null;
    this.typeaheadEl.hide();
    this.autoResizeTextarea();
    this.updateActionButton();
    this.textareaEl.focus();
  }

  private handleKeyDown(e: KeyboardEvent): void {
    if (this.activeTrigger && this.activeTrigger.items.length > 0) {
      const len = this.activeTrigger.items.length;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        this.selectedIndex = (this.selectedIndex + 1) % len;
        this.renderTypeahead();
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        this.selectedIndex = (this.selectedIndex - 1 + len) % len;
        this.renderTypeahead();
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        const idx = this.selectedIndex % len;
        if (this.activeTrigger.type === "slash") {
          this.applySlash(this.activeTrigger.items[idx]);
        } else if (this.activeTrigger.type === "skill") {
          this.applySkill(this.activeTrigger.items[idx]);
        } else {
          this.applyMention(this.activeTrigger.items[idx]);
        }
        return;
      }
    }

    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (!this.isGenerating && this.textareaEl.value.trim()) {
        this.triggerSend();
      }
    }
  }

  private triggerSend(): void {
    const text = this.textareaEl.value.trim();
    if (!text || this.isGenerating) return;
    this.textareaEl.value = "";
    this.textareaEl.style.height = "auto";
    this.activeTrigger = null;
    this.typeaheadEl.hide();
    this.updateActionButton();
    this.callbacks.onSend(text);
  }
}
