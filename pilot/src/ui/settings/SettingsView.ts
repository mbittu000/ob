import { FuzzySuggestModal, Notice, Setting, setIcon } from "obsidian";
import type ObsidianPilotPlugin from "../../main";
import { listAllModelChoices, type AgentMode, type ModelChoice } from "../../settings";
import {
  discoverRemoteSkills,
  installDiscoveredSkill,
  type DiscoveredRemoteSkill
} from "../../skills/skillInstaller";
import { openAddProviderModal, openConfigureProviderModal } from "./ProviderModals";
import { UPDATE_REPO } from "../../updater";

class ModelSuggestModal extends FuzzySuggestModal<ModelChoice> {
  constructor(
    app: import("obsidian").App,
    private readonly choices: ModelChoice[],
    private readonly onPick: (choice: ModelChoice) => void
  ) {
    super(app);
    this.setPlaceholder("Search and select default model...");
  }
  getItems(): ModelChoice[] {
    return this.choices;
  }
  getItemText(item: ModelChoice): string {
    return `${item.model} (${item.providerName})`;
  }
  onChooseItem(item: ModelChoice): void {
    this.onPick(item);
  }
}

type TabId = "basic" | "models" | "skills" | "prompts" | "plugins";

export class SettingsView {
  private activeTab: TabId = "models";

  constructor(
    private readonly containerEl: HTMLElement,
    private readonly plugin: ObsidianPilotPlugin
  ) {}

  render(): void {
    this.containerEl.empty();
    const root = this.containerEl.createDiv({ cls: "pilot-settings-root" });

    // Scroll focused inputs into view when mobile keyboard opens
    root.addEventListener("focusin", (e) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT")) {
        window.setTimeout(() => {
          target.scrollIntoView({ block: "center", behavior: "smooth" });
        }, 250);
      }
    });

    const header = root.createDiv({ cls: "pilot-settings-header" });
    header.createEl("h2", { text: "Go Pilot" });
    header.createSpan({ cls: "pilot-badge", text: `v${this.plugin.manifest.version}` });

    const tabBar = root.createDiv({ cls: "pilot-settings-tabs" });
    const tabs: Array<{ id: TabId; label: string; icon: string }> = [
      { id: "models", label: "Models", icon: "cpu" },
      { id: "skills", label: "Skills (.md)", icon: "wand-2" },
      { id: "prompts", label: "Prompts", icon: "sparkles" },
      { id: "plugins", label: "Plugins", icon: "plug" },
      { id: "basic", label: "Basic", icon: "cog" }
    ];

    for (const t of tabs) {
      const btn = tabBar.createEl("button", {
        cls: `pilot-settings-tab-btn ${this.activeTab === t.id ? "is-active" : ""}`,
        attr: { type: "button" }
      });
      setIcon(btn.createSpan(), t.icon);
      btn.createSpan({ text: t.label });
      btn.addEventListener("click", () => {
        this.activeTab = t.id;
        this.render();
      });
    }

    const body = root.createDiv({ cls: "pilot-settings-section" });
    if (this.activeTab === "basic") this.renderBasic(body);
    else if (this.activeTab === "models") this.renderModels(body);
    else if (this.activeTab === "skills") void this.renderSkills(body);
    else if (this.activeTab === "prompts") this.renderPrompts(body);
    else this.renderPlugins(body);
  }

  private renderBasic(container: HTMLElement): void {
    new Setting(container)
      .setName("Open Go Pilot in right panel on startup")
      .setDesc("Off by default: open manually via ribbon icon or command palette when needed.")
      .addToggle((t) =>
        t.setValue(this.plugin.settings.openOnStartup).onChange(async (v) => {
          this.plugin.settings.openOnStartup = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(container)
      .setName("Default chat mode")
      .setDesc("Agent mode uses vault & plugin tools; Ask mode is pure chat.")
      .addDropdown((d) =>
        d
          .addOption("agent", "Agent")
          .addOption("ask", "Ask")
          .setValue(this.plugin.settings.defaultMode)
          .onChange(async (v) => {
            this.plugin.settings.defaultMode = v as AgentMode;
            await this.plugin.saveSettings();
          })
      );

    new Setting(container)
      .setName("Auto-accept note edits")
      .setDesc("Off (recommended): opens a Diff Preview modal before modifying notes.")
      .addToggle((t) =>
        t.setValue(this.plugin.settings.autoApproveEdits).onChange(async (v) => {
          this.plugin.settings.autoApproveEdits = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(container)
      .setName("Auto-approve plugin commands")
      .setDesc("Off (recommended): asks before running Command Palette or QuickAdd actions.")
      .addToggle((t) =>
        t.setValue(this.plugin.settings.autoApproveCommands).onChange(async (v) => {
          this.plugin.settings.autoApproveCommands = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(container)
      .setName("Hidden chat history folder")
      .setDesc("Dot-folder inside your vault where chat history JSON files are stored.")
      .addText((t) =>
        t
          .setPlaceholder(".obsidian-pilot/chats")
          .setValue(this.plugin.settings.hiddenHistoryFolder)
          .onChange(async (v) => {
            this.plugin.settings.hiddenHistoryFolder = v.trim() || ".obsidian-pilot/chats";
            await this.plugin.saveSettings();
          })
      );

    new Setting(container)
      .setName("Save chat as note folder")
      .setDesc("Visible vault folder used when clicking 'Save chat as note'.")
      .addText((t) =>
        t
          .setPlaceholder("Pilot Chats")
          .setValue(this.plugin.settings.chatSaveFolder)
          .onChange(async (v) => {
            this.plugin.settings.chatSaveFolder = v.trim() || "Pilot Chats";
            await this.plugin.saveSettings();
          })
      );

    new Setting(container)
      .setName("Vault instructions")
      .setDesc("Rules the agent always follows (folder structure, tag conventions, tone).")
      .addTextArea((a) => {
        a.setPlaceholder("e.g. Put meeting notes in Meetings/ and tag projects with #project");
        a.setValue(this.plugin.settings.customSystemPrompt);
        a.inputEl.rows = 4;
        a.onChange(async (v) => {
          this.plugin.settings.customSystemPrompt = v;
          await this.plugin.saveSettings();
        });
      });

    container.createEl("h3", { text: "Plugin Updates" });

    const updateSetting = new Setting(container)
      .setName(`Update Go Pilot (current: v${this.plugin.manifest.version})`)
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
              updateSetting.setName(`Update Go Pilot (current: v${this.plugin.manifest.version})`);
            } finally {
              btn.setDisabled(false);
              btn.setButtonText("Check & update");
            }
          })
      );
  }

  private renderModels(container: HTMLElement): void {
    const choices = listAllModelChoices(this.plugin.settings);

    if (choices.length > 0) {
      const current = choices.find((c) => c.key === this.plugin.settings.activeModelKey) ?? choices[0];
      new Setting(container)
        .setName("Default chat model")
        .setDesc(current ? `${current.model} (${current.providerName})` : "None selected")
        .addButton((b) =>
          b.setButtonText("Change Model").onClick(() => {
            new ModelSuggestModal(this.plugin.app, choices, async (picked) => {
              this.plugin.settings.activeModelKey = picked.key;
              await this.plugin.saveSettings();
              this.render();
            }).open();
          })
        );
    }

    new Setting(container)
      .setName("Model Providers")
      .setDesc("Add a provider, enter Base URL + API Key, and fetch models automatically.")
      .addButton((b) =>
        b
          .setButtonText("+ Add Provider")
          .setCta()
          .onClick(() => openAddProviderModal(this.plugin.app, this.plugin, () => this.render()))
      );

    const listEl = container.createDiv({ cls: "pilot-provider-list" });
    if (this.plugin.settings.providers.length === 0) {
      listEl.createDiv({
        cls: "pilot-provider-card pilot-setting-desc",
        text: "No providers configured yet. Click '+ Add Provider' to connect your API key and fetch models."
      });
      return;
    }

    for (const provider of this.plugin.settings.providers) {
      const hasKey =
        Boolean(provider.apiKey.trim()) ||
        provider.baseUrl.includes("localhost") ||
        provider.baseUrl.includes("127.0.0.1");

      const card = listEl.createDiv({ cls: "pilot-provider-card" });
      const top = card.createDiv({ cls: "pilot-provider-card-top" });

      const titleGroup = top.createDiv({ cls: "pilot-provider-title-group" });
      titleGroup.createEl("strong", { text: provider.name });
      titleGroup.createSpan({ cls: "pilot-badge", text: provider.apiStyle });

      const status = titleGroup.createSpan({ cls: hasKey ? "pilot-status-ok" : "pilot-status-warn" });
      setIcon(status.createSpan(), hasKey ? "check-circle-2" : "x-circle");
      status.createSpan({ text: hasKey ? "Ready" : "Needs API key" });

      const actions = top.createDiv({ cls: "pilot-provider-actions" });
      const cfgBtn = actions.createEl("button", { cls: "pilot-btn-secondary", attr: { type: "button" } });
      setIcon(cfgBtn.createSpan(), "settings-2");
      cfgBtn.createSpan({ text: "Configure" });
      cfgBtn.addEventListener("click", () =>
        openConfigureProviderModal(
          this.plugin.app,
          this.plugin,
          { mode: "edit", provider },
          () => this.render()
        )
      );

      const delBtn = actions.createEl("button", {
        cls: "pilot-action-btn",
        attr: { type: "button", title: "Delete provider" }
      });
      setIcon(delBtn, "trash-2");
      delBtn.addEventListener("click", async () => {
        this.plugin.settings.providers = this.plugin.settings.providers.filter(
          (p) => p.id !== provider.id
        );
        if (this.plugin.settings.activeModelKey.startsWith(`${provider.id}::`)) {
          const first = this.plugin.settings.providers[0];
          this.plugin.settings.activeModelKey = first ? `${first.id}::${first.models[0]}` : "";
        }
        await this.plugin.saveSettings();
        this.render();
      });

      const chips = card.createDiv({ cls: "pilot-model-chips" });
      const previewCount = 3;
      const shown = provider.models.slice(0, previewCount);
      for (const m of shown) {
        chips.createSpan({ cls: "pilot-model-chip", text: m });
      }
      if (provider.models.length > previewCount) {
        const moreBtn = chips.createEl("button", {
          cls: "pilot-model-chip pilot-more-chip",
          text: `+${provider.models.length - previewCount} more`,
          attr: { type: "button" }
        });
        moreBtn.addEventListener("click", () => {
          chips.empty();
          for (const m of provider.models) {
            chips.createSpan({ cls: "pilot-model-chip", text: m });
          }
        });
      }
    }
  }

  private async renderSkills(container: HTMLElement): Promise<void> {
    container.createEl("p", {
      cls: "pilot-setting-desc",
      text: "Skills are never auto-loaded by default. Invoke any installed skill on-demand in chat using #skill-name."
    });

    new Setting(container)
      .setName("Skills folder (.md files)")
      .setDesc("Folder containing .md skills and SKILL.md bundles.")
      .addText((t) =>
        t
          .setPlaceholder(".obsidian-pilot/skills")
          .setValue(this.plugin.settings.skillsFolder)
          .onChange(async (v) => {
            this.plugin.settings.skillsFolder = v.trim() || ".obsidian-pilot/skills";
            await this.plugin.saveSettings();
          })
      );

    // Install from GitHub URL / owner/repo / npm / npx skills add ...
    const installCard = container.createDiv({ cls: "pilot-provider-card" });
    installCard.createEl("h4", { text: "Install from GitHub or npm" });
    installCard.createDiv({
      cls: "pilot-setting-desc",
      text: "Paste a GitHub repo (e.g. https://github.com/obsidianmd/obsidian-skills), npx skills add command, or npm package name."
    });

    const sourceRow = installCard.createDiv({ cls: "pilot-models-filter-row" });
    const sourceInput = sourceRow.createEl("input", {
      cls: "pilot-models-search",
      attr: {
        type: "text",
        placeholder: "https://github.com/obsidianmd/obsidian-skills"
      }
    });
    const fetchBtn = sourceRow.createEl("button", {
      text: "Fetch",
      cls: "mod-cta",
      attr: { type: "button" }
    });
    const remoteListEl = installCard.createDiv();

    fetchBtn.addEventListener("click", async () => {
      const raw = sourceInput.value.trim();
      if (!raw) {
        new Notice("Enter a GitHub URL, owner/repo, or npm package.");
        return;
      }
      fetchBtn.disabled = true;
      fetchBtn.setText("Fetching...");
      remoteListEl.empty();
      try {
        const discovered = await discoverRemoteSkills(raw);
        if (discovered.length === 0) {
          remoteListEl.createDiv({
            cls: "pilot-setting-desc",
            text: "No SKILL.md files found in this source."
          });
          return;
        }
        this.renderRemoteSkillsPicker(remoteListEl, discovered);
      } catch (err) {
        new Notice(err instanceof Error ? err.message : String(err));
      } finally {
        fetchBtn.disabled = false;
        fetchBtn.setText("Fetch");
      }
    });

    const skills = await this.plugin.skillsStore.listSkills();

    const listEl = container.createDiv({ cls: "pilot-provider-list" });
    if (skills.length === 0) {
      listEl.createDiv({
        cls: "pilot-provider-card pilot-setting-desc",
        text: `No skills installed in ${this.plugin.settings.skillsFolder} yet.`
      });
    } else {
      for (const skill of skills) {
        const card = listEl.createDiv({ cls: "pilot-provider-card" });
        const top = card.createDiv({ cls: "pilot-provider-card-top" });

        const info = top.createDiv({ cls: "pilot-provider-title-group" });
        info.createSpan({ cls: "pilot-badge pilot-skill-tag", text: `#${skill.slug}` });
        info.createEl("strong", { text: skill.name });
        if (skill.referencePaths.length > 0) {
          info.createSpan({
            cls: "pilot-badge",
            text: `+${skill.referencePaths.length} refs`
          });
        }

        const actions = top.createDiv({ cls: "pilot-provider-actions" });
        const delBtn = actions.createEl("button", {
          cls: "pilot-action-btn",
          attr: { type: "button", title: "Delete skill" }
        });
        setIcon(delBtn, "trash-2");
        delBtn.addEventListener("click", async () => {
          await this.plugin.skillsStore.deleteSkill(skill);
          this.render();
        });

        if (skill.description) {
          card.createDiv({ cls: "pilot-setting-desc", text: skill.description });
        }
      }
    }

    const addCard = container.createDiv({ cls: "pilot-provider-card" });
    addCard.createEl("h4", { text: "Create Custom Skill (.md)" });
    const form = addCard.createDiv({ cls: "pilot-modal-form" });

    const nameInput = form.createEl("input", { attr: { type: "text", placeholder: "Skill name (e.g. daily-planner)" } });
    const descInput = form.createEl("input", { attr: { type: "text", placeholder: "Short description (optional)" } });
    const bodyInput = form.createEl("textarea", {
      attr: { rows: "4", placeholder: "Markdown instructions for the AI agent..." }
    });

    const createBtn = form.createEl("button", {
      text: "Save Skill .md",
      cls: "mod-cta",
      attr: { type: "button" }
    });
    createBtn.addEventListener("click", async () => {
      if (!nameInput.value.trim() || !bodyInput.value.trim()) {
        new Notice("Skill name and instructions are required.");
        return;
      }
      const savedPath = await this.plugin.skillsStore.saveSkill(
        nameInput.value,
        descInput.value,
        bodyInput.value
      );
      new Notice(`Saved skill: ${savedPath}`);
      this.render();
    });
  }

  private renderRemoteSkillsPicker(hostEl: HTMLElement, discovered: DiscoveredRemoteSkill[]): void {
    hostEl.empty();
    const selected = new Set<string>(discovered.map((d) => d.slug));

    const listBox = hostEl.createDiv({ cls: "pilot-models-checklist" });
    for (const item of discovered) {
      const row = listBox.createEl("label", { cls: "pilot-model-check-row" });
      const cb = row.createEl("input", { type: "checkbox" });
      cb.checked = true;
      cb.addEventListener("change", () => {
        if (cb.checked) selected.add(item.slug);
        else selected.delete(item.slug);
      });
      const meta = row.createDiv({ cls: "pilot-history-meta" });
      meta.createSpan({ cls: "pilot-model-check-id", text: `#${item.slug} — ${item.name}` });
      if (item.description) {
        meta.createSpan({ cls: "pilot-setting-desc", text: item.description.slice(0, 120) });
      }
    }

    const btnRow = hostEl.createDiv({ cls: "pilot-modal-actions" });
    const installBtn = btnRow.createEl("button", {
      text: `Install Selected (${selected.size})`,
      cls: "mod-cta",
      attr: { type: "button" }
    });
    installBtn.addEventListener("click", async () => {
      const toInstall = discovered.filter((d) => selected.has(d.slug));
      if (toInstall.length === 0) {
        new Notice("Select at least one skill.");
        return;
      }
      installBtn.disabled = true;
      installBtn.setText("Installing...");
      let installedCount = 0;
      for (const skill of toInstall) {
        try {
          await installDiscoveredSkill(skill, this.plugin.skillsStore);
          installedCount++;
        } catch {
          // Continue remaining skills
        }
      }
      new Notice(`Installed ${installedCount} skill(s). Use #skill-name in chat to invoke.`);
      this.render();
    });
  }

  private renderPrompts(container: HTMLElement): void {
    container.createEl("p", {
      cls: "pilot-setting-desc",
      text: "Type / in the chat box to trigger these reusable prompt commands."
    });

    const listEl = container.createDiv({ cls: "pilot-prompts-list" });
    for (const cmd of this.plugin.settings.customPrompts) {
      const card = listEl.createDiv({ cls: "pilot-provider-card" });
      const top = card.createDiv({ cls: "pilot-provider-card-top" });
      const label = top.createDiv();
      label.createEl("strong", { text: `/${cmd.trigger}` });
      label.createSpan({ text: ` — ${cmd.title}` });

      const delBtn = top.createEl("button", { cls: "pilot-action-btn", attr: { type: "button" } });
      setIcon(delBtn, "trash-2");
      delBtn.addEventListener("click", async () => {
        this.plugin.settings.customPrompts = this.plugin.settings.customPrompts.filter(
          (c) => c.id !== cmd.id
        );
        await this.plugin.saveSettings();
        this.render();
      });

      card.createDiv({ cls: "pilot-setting-desc", text: cmd.template });
    }

    const addCard = container.createDiv({ cls: "pilot-provider-card" });
    addCard.createEl("h4", { text: "Add New Slash Command" });
    const form = addCard.createDiv({ cls: "pilot-modal-form" });

    const trigInput = form.createEl("input", {
      attr: { type: "text", placeholder: "Trigger (e.g. weekly)" }
    });
    const titleInput = form.createEl("input", {
      attr: { type: "text", placeholder: "Title (e.g. Weekly Review)" }
    });
    const tplInput = form.createEl("textarea", {
      attr: { rows: "3", placeholder: "Prompt text..." }
    });

    const addBtn = form.createEl("button", {
      text: "Add Prompt",
      cls: "mod-cta",
      attr: { type: "button" }
    });
    addBtn.addEventListener("click", async () => {
      const trigger = trigInput.value.trim().replace(/^\//, "");
      const template = tplInput.value.trim();
      if (!trigger || !template) {
        new Notice("Trigger and prompt text are required.");
        return;
      }
      this.plugin.settings.customPrompts.push({
        id: `p_${Date.now()}`,
        trigger,
        title: titleInput.value.trim() || trigger,
        template
      });
      await this.plugin.saveSettings();
      this.render();
    });
  }

  private renderPlugins(container: HTMLElement): void {
    new Setting(container)
      .setName("Default templates folder")
      .setDesc("Fallback when Templater or Core Templates has no folder set.")
      .addText((t) =>
        t
          .setPlaceholder("Templates")
          .setValue(this.plugin.settings.defaultTemplateFolder)
          .onChange(async (v) => {
            this.plugin.settings.defaultTemplateFolder = v.trim() || "Templates";
            await this.plugin.saveSettings();
          })
      );

    container.createEl("h3", { text: "Detected Vault Plugins" });
    const internal = this.plugin.app as unknown as {
      plugins?: { enabledPlugins?: Set<string> };
    };
    const enabled = internal.plugins?.enabledPlugins ?? new Set<string>();

    const integrations = [
      { id: "templater-obsidian", label: "Templater", desc: "Dynamic template creation & instantiation" },
      { id: "dataview", label: "Dataview", desc: "Live DQL queries across your vault" },
      { id: "quickadd", label: "QuickAdd", desc: "Execute QuickAdd choices & macros" },
      { id: "obsidian-tasks-plugin", label: "Tasks", desc: "Task querying & checkbox management" },
      { id: "obsidian-kanban", label: "Kanban", desc: "Board & task manipulation" },
      { id: "obsidian-excalidraw-plugin", label: "Excalidraw", desc: "Trigger via Command Palette bridge" }
    ];

    const listEl = container.createDiv({ cls: "pilot-provider-list" });
    for (const item of integrations) {
      const active = enabled.has(item.id);
      const row = listEl.createDiv({ cls: "pilot-provider-card pilot-plugin-row" });
      const info = row.createDiv();
      info.createEl("strong", { text: item.label });
      info.createDiv({ cls: "pilot-setting-desc", text: item.desc });
      row.createSpan({
        cls: active ? "pilot-status-ok" : "pilot-setting-desc",
        text: active ? "Active" : "Via Commands / Markdown"
      });
    }
  }
}
