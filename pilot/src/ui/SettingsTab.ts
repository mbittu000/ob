import { App, PluginSettingTab } from "obsidian";
import type ObsidianPilotPlugin from "../main";
import { SettingsView } from "./settings/SettingsView";

export class PilotSettingsTab extends PluginSettingTab {
  private readonly plugin: ObsidianPilotPlugin;

  constructor(app: App, plugin: ObsidianPilotPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    this.containerEl.empty();
    new SettingsView(this.containerEl, this.plugin).render();
  }
}
