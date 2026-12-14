import { ItemView, Platform, WorkspaceLeaf } from "obsidian";
import { GO_PILOT_ICON_ID, type default as ObsidianPilotPlugin } from "../main";
import { ChatShellView } from "./chat/ChatShellView";

export const PILOT_VIEW_TYPE = "obsidian-pilot-chat-view";

export class AgentView extends ItemView {
  private readonly plugin: ObsidianPilotPlugin;
  private shell: ChatShellView | null = null;

  constructor(leaf: WorkspaceLeaf, plugin: ObsidianPilotPlugin) {
    super(leaf);
    this.plugin = plugin;
  }

  getViewType(): string {
    return PILOT_VIEW_TYPE;
  }

  getDisplayText(): string {
    return "Go Pilot";
  }

  getIcon(): string {
    return GO_PILOT_ICON_ID;
  }

  async onOpen(): Promise<void> {
    this.contentEl.empty();
    this.contentEl.addClass("pilot-view-container");
    this.shell = new ChatShellView(this.contentEl, this.plugin);

    if (Platform.isMobile) {
      const recordTop = () => {
        this.contentEl.setCssProps({
          "--pilot-view-top": `${this.contentEl.getBoundingClientRect().top}px`
        });
      };
      this.registerDomEvent(this.contentEl, "focusin", recordTop);
      window.requestAnimationFrame(recordTop);
    }
  }

  async onClose(): Promise<void> {
    this.shell?.destroy();
    this.shell = null;
  }
}
