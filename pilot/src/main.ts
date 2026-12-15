import { Notice, Plugin, addIcon, requestUrl } from "obsidian";
import { ToolRegistry } from "./agent/toolRegistry";
import { LlmClient } from "./llm/client";
import type { HttpTransport } from "./llm/types";
import { BUILTIN_PROMPTS } from "./prompts/promptCommands";
import { DEFAULT_PROVIDERS, DEFAULT_SETTINGS, type PilotSettings } from "./settings";
import { SkillsStore } from "./skills/skillsStore";
import { HiddenChatHistoryStore, type ChatSessionRecord } from "./storage/chatHistoryStore";
import { createPluginBridgeTools } from "./tools/pluginBridgeTools";
import { createTemplateTools } from "./tools/templateTools";
import { createVaultTools } from "./tools/vaultTools";
import { AgentView, PILOT_VIEW_TYPE } from "./ui/AgentView";
import { PilotSettingsTab } from "./ui/SettingsTab";
import { checkForPluginUpdate, downloadPluginFiles } from "./updater";

interface PersistedData {
  settings?: Partial<PilotSettings>;
  chatHistory?: ChatSessionRecord[];
}

const obsidianHttpTransport: HttpTransport = async (req) => {
  const res = await requestUrl({
    url: req.url,
    method: req.method,
    headers: req.headers,
    body: req.body,
    throw: false
  });
  return {
    status: res.status,
    text: res.text,
    json: res.json
  };
};

export const GO_PILOT_ICON_ID = "go-pilot-logo";

const GO_PILOT_ICON_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21 3L10 14"/><path d="M21 3L14.5 21L10 14L3 9.5L21 3Z"/></svg>`;

export default class ObsidianPilotPlugin extends Plugin {
  settings!: PilotSettings;
  llmClient!: LlmClient;
  toolRegistry!: ToolRegistry;
  skillsStore!: SkillsStore;
  private historyStore!: HiddenChatHistoryStore;
  private settingsListeners = new Set<() => void>();

  async onload(): Promise<void> {
    await this.loadSettings();

    addIcon(GO_PILOT_ICON_ID, GO_PILOT_ICON_SVG);

    this.llmClient = new LlmClient(obsidianHttpTransport);
    this.toolRegistry = new ToolRegistry();
    this.toolRegistry.registerAll(createVaultTools());
    this.toolRegistry.registerAll(createTemplateTools());
    this.toolRegistry.registerAll(createPluginBridgeTools());
    this.historyStore = new HiddenChatHistoryStore(this.app, () => this.settings.hiddenHistoryFolder);
    this.skillsStore = new SkillsStore(this.app, () => this.settings.skillsFolder);

    await this.migrateLegacyHistoryIfNeeded();

    this.registerView(PILOT_VIEW_TYPE, (leaf) => new AgentView(leaf, this));

    this.addRibbonIcon(GO_PILOT_ICON_ID, "Open Go Pilot", () => {
      void this.activateRightPanelView();
    });

    this.addCommand({
      id: "open-obsidian-pilot",
      name: "Open Go Pilot in right panel",
      callback: () => {
        void this.activateRightPanelView();
      }
    });

    this.addCommand({
      id: "check-for-update",
      name: "Check for plugin update",
      callback: () => {
        void this.checkAndInstallUpdate(false);
      }
    });

    this.addSettingTab(new PilotSettingsTab(this.app, this));

    this.app.workspace.onLayoutReady(() => {
      if (this.settings.openOnStartup) {
        void this.activateRightPanelView();
      }
    });
  }

  async activateRightPanelView(): Promise<void> {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(PILOT_VIEW_TYPE)[0];

    if (!leaf) {
      const rightLeaf = workspace.getRightLeaf(false);
      if (rightLeaf) {
        leaf = rightLeaf;
        await leaf.setViewState({ type: PILOT_VIEW_TYPE, active: true });
      }
    }

    if (leaf) {
      workspace.revealLeaf(leaf);
    }
  }

  openPluginSettings(): void {
    const appWithSettings = this.app as unknown as {
      setting?: { open?: () => void; openTabById?: (id: string) => void };
    };
    appWithSettings.setting?.open?.();
    appWithSettings.setting?.openTabById?.(this.manifest.id);
  }

  subscribeSettings(listener: () => void): () => void {
    this.settingsListeners.add(listener);
    return () => this.settingsListeners.delete(listener);
  }

  getChatHistory(): Promise<ChatSessionRecord[]> {
    return this.historyStore.listSessions();
  }

  saveChatSession(record: ChatSessionRecord): Promise<void> {
    return this.historyStore.saveSession(record);
  }

  deleteChatSession(id: string): Promise<void> {
    return this.historyStore.deleteSession(id);
  }

  async loadSettings(): Promise<void> {
    const raw = (await this.loadData()) as (PersistedData & Partial<PilotSettings>) | null;
    const savedSettings = raw?.settings ?? raw ?? {};

    this.settings = {
      ...DEFAULT_SETTINGS,
      ...savedSettings,
      providers:
        Array.isArray(savedSettings.providers) ? savedSettings.providers : DEFAULT_PROVIDERS,
      disabledSkillIds: Array.isArray(savedSettings.disabledSkillIds)
        ? savedSettings.disabledSkillIds
        : [],
      customPrompts:
        Array.isArray(savedSettings.customPrompts) && savedSettings.customPrompts.length > 0
          ? savedSettings.customPrompts
          : BUILTIN_PROMPTS
    };
  }

  async saveSettings(): Promise<void> {
    await this.saveData({ settings: this.settings });
    for (const listener of this.settingsListeners) {
      listener();
    }
  }

  private async migrateLegacyHistoryIfNeeded(): Promise<void> {
    const raw = (await this.loadData()) as PersistedData | null;
    if (raw && Array.isArray(raw.chatHistory) && raw.chatHistory.length > 0) {
      for (const session of raw.chatHistory) {
        await this.historyStore.saveSession(session);
      }
      await this.saveData({ settings: this.settings });
    }
  }

  async checkAndInstallUpdate(silentIfUpToDate = false): Promise<void> {
    try {
      const check = await checkForPluginUpdate(this.manifest.version);
      if (!check.hasUpdate) {
        if (!silentIfUpToDate) {
          new Notice(`Go Pilot is up to date (v${check.currentVersion}).`);
        }
        return;
      }

      new Notice(`Updating Go Pilot from v${check.currentVersion} to v${check.latestVersion}...`);
      const files = await downloadPluginFiles(check.zipUrl);
      const pluginDir = this.manifest.dir ?? `.obsidian/plugins/${this.manifest.id}`;
      const adapter = this.app.vault.adapter;
      if (!(await adapter.exists(pluginDir))) {
        await adapter.mkdir(pluginDir);
      }

      await Promise.all([
        adapter.writeBinary(`${pluginDir}/manifest.json`, files.manifest),
        adapter.writeBinary(`${pluginDir}/main.js`, files.mainJs),
        adapter.writeBinary(`${pluginDir}/styles.css`, files.stylesCss)
      ]);

      this.manifest.version = check.latestVersion;

      new Notice(`Go Pilot updated to v${check.latestVersion}! Reloading plugin...`, 6000);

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
      new Notice(`Go Pilot update failed: ${msg}`);
    }
  }
}
