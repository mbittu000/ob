import { App, Modal, Notice, Setting } from "obsidian";
import { fetchProviderModels, type DiscoveredModel } from "../../llm/modelDiscovery";
import type { ApiStyle, ProviderConfig } from "../../llm/types";
import type ObsidianPilotPlugin from "../../main";
import { PROVIDER_PRESETS, makeModelKey, type ProviderPreset } from "../../settings";

export function openAddProviderModal(app: App, plugin: ObsidianPilotPlugin, onDone: () => void): void {
  new AddProviderModal(app, plugin, onDone).open();
}

export function openConfigureProviderModal(
  app: App,
  plugin: ObsidianPilotPlugin,
  target: { mode: "new"; preset: ProviderPreset } | { mode: "edit"; provider: ProviderConfig },
  onDone: () => void
): void {
  new ConfigureProviderModal(app, plugin, target, onDone).open();
}

function attachKeyboardSafeFocus(container: HTMLElement): void {
  container.addEventListener("focusin", (e) => {
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT")) {
      window.setTimeout(() => {
        target.scrollIntoView({ block: "center", behavior: "smooth" });
      }, 250);
    }
  });
}

class AddProviderModal extends Modal {
  constructor(
    app: App,
    private readonly plugin: ObsidianPilotPlugin,
    private readonly onDone: () => void
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl, modalEl } = this;
    modalEl.addClass("pilot-modal-shell");
    contentEl.empty();
    contentEl.addClass("pilot-modal-scroll");
    contentEl.createEl("h3", { text: "Add Model Provider" });

    const grid = contentEl.createDiv({ cls: "pilot-preset-grid" });
    for (const preset of PROVIDER_PRESETS) {
      const card = grid.createEl("button", { cls: "pilot-preset-card", attr: { type: "button" } });
      card.createDiv({ cls: "pilot-preset-name", text: preset.name });
      card.createDiv({ cls: "pilot-preset-desc", text: preset.description });
      card.createSpan({ cls: "pilot-badge", text: preset.apiStyle });

      card.addEventListener("click", () => {
        this.close();
        openConfigureProviderModal(this.app, this.plugin, { mode: "new", preset }, this.onDone);
      });
    }
  }
}

class ConfigureProviderModal extends Modal {
  private draft: ProviderConfig;
  private readonly isNew: boolean;
  private discovered: DiscoveredModel[] = [];
  private selectedModels: Set<string>;
  private filterText = "";
  private modelsListEl!: HTMLElement;
  private selectedCountEl!: HTMLElement;

  constructor(
    app: App,
    private readonly plugin: ObsidianPilotPlugin,
    target: { mode: "new"; preset: ProviderPreset } | { mode: "edit"; provider: ProviderConfig },
    private readonly onDone: () => void
  ) {
    super(app);
    this.isNew = target.mode === "new";
    this.draft =
      target.mode === "new"
        ? {
            id: `${target.preset.id}-${Date.now()}`,
            name: target.preset.name,
            apiStyle: target.preset.apiStyle,
            baseUrl: target.preset.baseUrl,
            apiKey: "",
            models: [],
            useStreaming: true,
            maxTokens: 4096,
            temperature: 0.3
          }
        : { ...target.provider, models: [...target.provider.models] };
    this.selectedModels = new Set(this.draft.models);
    this.discovered = this.draft.models.map((id) => ({ id, name: id }));
  }

  onOpen(): void {
    const { contentEl, modalEl } = this;
    modalEl.addClass("pilot-modal-shell");
    contentEl.empty();
    contentEl.addClass("pilot-modal-scroll");
    attachKeyboardSafeFocus(contentEl);

    contentEl.createEl("h3", {
      text: this.isNew ? `Setup ${this.draft.name}` : `Edit ${this.draft.name}`
    });

    new Setting(contentEl).setName("Name").addText((t) =>
      t.setValue(this.draft.name).onChange((v) => {
        this.draft.name = v;
      })
    );

    new Setting(contentEl).setName("Base URL").addText((t) =>
      t
        .setPlaceholder("https://api.openai.com/v1")
        .setValue(this.draft.baseUrl)
        .onChange((v) => {
          this.draft.baseUrl = v.trim();
        })
    );

    new Setting(contentEl).setName("API key").addText((t) => {
      t.inputEl.type = "password";
      t.setPlaceholder("Paste API key (blank for Ollama)")
        .setValue(this.draft.apiKey)
        .onChange((v) => {
          this.draft.apiKey = v.trim();
        });
    });

    const advDetails = contentEl.createEl("details", { cls: "pilot-advanced-details" });
    advDetails.createEl("summary", { text: "Advanced (API Style & Streaming)" });

    new Setting(advDetails)
      .setName("API style")
      .addDropdown((d) =>
        d
          .addOption("openai", "OpenAI (/chat/completions)")
          .addOption("gemini", "Gemini (:generateContent)")
          .addOption("anthropic", "Anthropic (/messages)")
          .setValue(this.draft.apiStyle)
          .onChange((v) => {
            this.draft.apiStyle = v as ApiStyle;
          })
      );

    new Setting(advDetails)
      .setName("SSE streaming")
      .setDesc("Auto-falls back to requestUrl if CORS blocks fetch.")
      .addToggle((t) =>
        t.setValue(this.draft.useStreaming).onChange((v) => {
          this.draft.useStreaming = v;
        })
      );

    // Compact Fetch & Multi-Select Models Section
    const modelsHeader = contentEl.createDiv({ cls: "pilot-models-fetch-bar" });
    const fetchBtn = modelsHeader.createEl("button", {
      text: "Fetch Models",
      cls: "mod-cta",
      attr: { type: "button" }
    });
    this.selectedCountEl = modelsHeader.createSpan({
      cls: "pilot-badge",
      text: `${this.selectedModels.size} selected`
    });

    const filterRow = contentEl.createDiv({ cls: "pilot-models-filter-row" });
    const searchInput = filterRow.createEl("input", {
      cls: "pilot-models-search",
      attr: { type: "text", placeholder: "Search or type custom model ID…" }
    });
    const selectAllBtn = filterRow.createEl("button", { text: "All", attr: { type: "button" } });
    const clearAllBtn = filterRow.createEl("button", { text: "Clear", attr: { type: "button" } });

    searchInput.addEventListener("input", () => {
      this.filterText = searchInput.value.trim();
      this.renderModelsChecklist();
    });
    selectAllBtn.addEventListener("click", () => {
      for (const m of this.getFilteredModels()) {
        this.selectedModels.add(m.id);
      }
      this.renderModelsChecklist();
    });
    clearAllBtn.addEventListener("click", () => {
      this.selectedModels.clear();
      this.renderModelsChecklist();
    });

    this.modelsListEl = contentEl.createDiv({ cls: "pilot-models-checklist" });
    this.renderModelsChecklist();

    fetchBtn.addEventListener("click", async () => {
      fetchBtn.disabled = true;
      fetchBtn.setText("Fetching...");
      try {
        const fetched = await fetchProviderModels(
          this.draft.apiStyle,
          this.draft.baseUrl,
          this.draft.apiKey
        );
        const existingIds = new Set(fetched.map((m) => m.id));
        for (const sel of this.selectedModels) {
          if (!existingIds.has(sel)) {
            fetched.unshift({ id: sel, name: sel });
          }
        }
        this.discovered = fetched;
        this.renderModelsChecklist();
        new Notice(`Loaded ${fetched.length} models.`);
      } catch (err) {
        new Notice(err instanceof Error ? err.message : String(err));
      } finally {
        fetchBtn.disabled = false;
        fetchBtn.setText("Fetch Models");
      }
    });

    const footer = contentEl.createDiv({ cls: "pilot-modal-actions" });
    const testBtn = footer.createEl("button", { text: "Test", attr: { type: "button" } });
    testBtn.addEventListener("click", async () => {
      const testModel = Array.from(this.selectedModels)[0];
      if (!testModel) {
        new Notice("Select at least one model to test.");
        return;
      }
      testBtn.disabled = true;
      testBtn.setText("Testing...");
      try {
        const res = await this.plugin.llmClient.complete(
          {
            id: this.draft.id,
            name: this.draft.name,
            apiStyle: this.draft.apiStyle,
            baseUrl: this.draft.baseUrl,
            apiKey: this.draft.apiKey,
            model: testModel,
            maxTokens: 512,
            temperature: 0,
            useStreaming: false
          },
          [{ role: "user", content: "Reply with OK" }],
          []
        );
        new Notice(`Connected (${testModel}): ${res.content.slice(0, 40) || "OK"}`);
      } catch (err) {
        new Notice(`Test failed: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        testBtn.disabled = false;
        testBtn.setText("Test");
      }
    });

    const rightBtns = footer.createDiv({ cls: "pilot-modal-actions-right" });
    const cancelBtn = rightBtns.createEl("button", { text: "Cancel", attr: { type: "button" } });
    cancelBtn.addEventListener("click", () => this.close());

    const saveBtn = rightBtns.createEl("button", {
      text: "Save",
      cls: "mod-cta",
      attr: { type: "button" }
    });
    saveBtn.addEventListener("click", async () => {
      if (!this.draft.baseUrl.trim()) {
        new Notice("Base URL is required.");
        return;
      }
      const models = Array.from(this.selectedModels);
      if (models.length === 0) {
        new Notice("Fetch and select at least one model.");
        return;
      }
      const cfg: ProviderConfig = {
        ...this.draft,
        name: this.draft.name.trim() || "Custom Provider",
        baseUrl: this.draft.baseUrl.trim(),
        apiKey: this.draft.apiKey.trim(),
        models
      };
      if (this.isNew) {
        this.plugin.settings.providers.push(cfg);
        this.plugin.settings.activeModelKey = makeModelKey(cfg.id, cfg.models[0]);
      } else {
        const idx = this.plugin.settings.providers.findIndex((p) => p.id === cfg.id);
        if (idx !== -1) this.plugin.settings.providers[idx] = cfg;
        if (!this.plugin.settings.activeModelKey) {
          this.plugin.settings.activeModelKey = makeModelKey(cfg.id, cfg.models[0]);
        }
      }
      await this.plugin.saveSettings();
      this.close();
      this.onDone();
    });
  }

  private getFilteredModels(): DiscoveredModel[] {
    const q = this.filterText.toLowerCase();
    const list = this.discovered.filter(
      (m) => !q || m.id.toLowerCase().includes(q) || (m.name && m.name.toLowerCase().includes(q))
    );
    // Selected models float to the top when not searching
    if (!q) {
      return [...list].sort((a, b) => Number(this.selectedModels.has(b.id)) - Number(this.selectedModels.has(a.id)));
    }
    return list;
  }

  private renderModelsChecklist(): void {
    this.modelsListEl.empty();
    this.selectedCountEl.setText(`${this.selectedModels.size} selected`);

    const filtered = this.getFilteredModels();
    const typed = this.filterText.trim();
    if (typed && !this.discovered.some((m) => m.id === typed)) {
      const addCustomBtn = this.modelsListEl.createEl("button", {
        cls: "pilot-add-custom-model-btn",
        text: `+ Add "${typed}"`,
        attr: { type: "button" }
      });
      addCustomBtn.addEventListener("click", () => {
        this.discovered.unshift({ id: typed, name: typed });
        this.selectedModels.add(typed);
        this.renderModelsChecklist();
      });
    }

    if (filtered.length === 0 && !typed) {
      this.modelsListEl.createDiv({
        cls: "pilot-setting-desc",
        text: "Tap 'Fetch Models' to load models from your API."
      });
      return;
    }

    for (const m of filtered.slice(0, 120)) {
      const row = this.modelsListEl.createEl("label", { cls: "pilot-model-check-row" });
      const cb = row.createEl("input", { type: "checkbox" });
      cb.checked = this.selectedModels.has(m.id);
      cb.addEventListener("change", () => {
        if (cb.checked) this.selectedModels.add(m.id);
        else this.selectedModels.delete(m.id);
        this.selectedCountEl.setText(`${this.selectedModels.size} selected`);
      });
      row.createSpan({ cls: "pilot-model-check-id", text: m.id });
    }
  }
}
