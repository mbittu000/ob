import { App, Component, MarkdownRenderer, setIcon } from "obsidian";
import type { ToolCall } from "../../llm/types";
import type { SavedUiMessage } from "../../storage/chatHistoryStore";

export interface MessageListCallbacks {
  onCopy: (text: string) => void;
  onInsertAtCursor: (text: string) => void;
  onRegenerate: (index: number) => void;
  onDelete: (index: number) => void;
}

export type ToolCategory = "read" | "write" | "delete" | "command";

export function formatToolActivity(
  name: string,
  args: Record<string, unknown>
): { category: ToolCategory; label: string } {
  const str = (key: string) => (typeof args[key] === "string" ? args[key] : "");

  switch (name) {
    case "read_note":
      return { category: "read", label: `Read ${str("path") || "note"}` };
    case "search_vault":
      return { category: "read", label: `Searched "${str("query")}"` };
    case "list_files":
      return {
        category: "read",
        label: str("folder") ? `Listed ${str("folder")}` : "Listed vault files"
      };
    case "get_file_tree":
      return { category: "read", label: "Scanned vault tree" };
    case "get_tags":
      return { category: "read", label: "Listed vault tags" };
    case "query_dataview":
      return { category: "read", label: `Dataview: ${str("dql").slice(0, 44)}` };
    case "list_templates":
      return { category: "read", label: "Listed templates" };
    case "list_installed_plugins":
      return { category: "read", label: "Checked installed plugins" };
    case "list_commands":
      return {
        category: "read",
        label: str("filter") ? `Commands: "${str("filter")}"` : "Listed commands"
      };
    case "create_note":
      return { category: "write", label: `Created ${str("path") || "note"}` };
    case "edit_note":
      return { category: "write", label: `Edited ${str("path") || "note"}` };
    case "update_frontmatter":
      return { category: "write", label: `Updated properties in ${str("path") || "note"}` };
    case "move_or_rename":
      return { category: "write", label: `Moved ${str("fromPath")} → ${str("toPath")}` };
    case "create_template":
      return { category: "write", label: `Saved template ${str("name")}` };
    case "apply_template":
      return { category: "write", label: `Applied template → ${str("noteTitle")}` };
    case "manage_tasks":
      return str("action") === "list"
        ? { category: "read", label: `Checked tasks in ${str("path")}` }
        : { category: "write", label: `Updated tasks in ${str("path")}` };
    case "canvas_tool":
      return str("action") === "read"
        ? { category: "read", label: `Read canvas ${str("path")}` }
        : { category: "write", label: `Updated canvas ${str("path")}` };
    case "delete_note":
      return { category: "delete", label: `Trashed ${str("path") || "note"}` };
    case "execute_command":
      return { category: "command", label: `Ran command ${str("commandId")}` };
    case "run_quickadd":
      return { category: "command", label: `QuickAdd: ${str("choiceName")}` };
    case "skill_loaded":
      return { category: "command", label: `Skill #${str("slug")}` };
    default:
      return { category: "read", label: name };
  }
}

export class MessageListView {
  private readonly listEl: HTMLElement;
  private readonly streamingRowEl: HTMLElement;
  private readonly streamingBubbleEl: HTMLElement;
  private readonly thinkingEl: HTMLElement;
  private readonly thinkingTextEl: HTMLElement;
  private readonly approvalHostEl: HTMLElement;
  private readonly mdComponent = new Component();

  private streamTimer: number | null = null;
  private pendingStreamText = "";
  private activeToolCards = new Map<string, { el: HTMLElement; dotEl: HTMLElement; bodyEl: HTMLElement }>();
  private liveToolsWrapEl: HTMLElement | null = null;

  constructor(
    parentEl: HTMLElement,
    private readonly app: App,
    private readonly callbacks: MessageListCallbacks
  ) {
    this.mdComponent.load();
    this.listEl = parentEl.createDiv({ cls: "pilot-messages" });

    this.liveToolsWrapEl = this.listEl.createDiv({ cls: "pilot-tool-list" });
    this.liveToolsWrapEl.hide();

    this.approvalHostEl = this.listEl.createDiv();
    this.approvalHostEl.hide();

    this.streamingRowEl = this.listEl.createDiv({ cls: "pilot-msg-row is-assistant" });
    this.streamingBubbleEl = this.streamingRowEl.createDiv({
      cls: "pilot-msg-bubble is-assistant pilot-md-body markdown-rendered"
    });
    this.streamingBubbleEl.hide();

    this.thinkingEl = this.streamingRowEl.createDiv({ cls: "pilot-thinking-card" });
    const waveEl = this.thinkingEl.createDiv({ cls: "pilot-wave" });
    waveEl.createSpan({ cls: "pilot-wave-bar" });
    waveEl.createSpan({ cls: "pilot-wave-bar" });
    waveEl.createSpan({ cls: "pilot-wave-bar" });
    waveEl.createSpan({ cls: "pilot-wave-bar" });
    this.thinkingTextEl = this.thinkingEl.createSpan({ cls: "pilot-thinking-shimmer", text: "Thinking..." });
    this.streamingRowEl.hide();
  }

  show(): void {
    this.listEl.show();
  }

  hide(): void {
    this.listEl.hide();
  }

  destroy(): void {
    if (this.streamTimer !== null) {
      window.clearTimeout(this.streamTimer);
    }
    this.mdComponent.unload();
  }

  renderMessages(messages: SavedUiMessage[]): void {
    const liveNodes = new Set<Element>([this.liveToolsWrapEl!, this.approvalHostEl, this.streamingRowEl]);
    for (const child of Array.from(this.listEl.children)) {
      if (!liveNodes.has(child)) {
        child.remove();
      }
    }

    messages.forEach((msg, idx) => {
      const row = document.createElement("div");
      row.className = `pilot-msg-row is-${msg.role}`;

      if (msg.toolEvents && msg.toolEvents.length > 0) {
        const toolList = row.createDiv({ cls: "pilot-tool-list" });
        for (const ev of msg.toolEvents) {
          this.buildToolLine(toolList, ev.name, ev.args, ev.status, ev.result);
        }
      }

      if (msg.content) {
        const bubble = row.createDiv({ cls: `pilot-msg-bubble is-${msg.role}` });
        if (msg.role === "user") {
          bubble.createDiv({ cls: "pilot-user-text", text: msg.content });
        } else if (msg.role === "error") {
          bubble.createDiv({ cls: "pilot-error-text", text: msg.content });
          const actions = bubble.createDiv({ cls: "pilot-msg-actions" });
          this.addActionButton(actions, "rotate-ccw", "Retry", () => this.callbacks.onRegenerate(idx));
          this.addActionButton(actions, "trash-2", "Delete", () => this.callbacks.onDelete(idx));
        } else {
          const mdEl = bubble.createDiv({ cls: "pilot-md-body markdown-rendered" });
          void MarkdownRenderer.render(this.app, msg.content, mdEl, "", this.mdComponent);

          const actions = bubble.createDiv({ cls: "pilot-msg-actions" });
          this.addActionButton(actions, "copy", "Copy", () => this.callbacks.onCopy(msg.content));
          this.addActionButton(actions, "corner-down-left", "Insert", () =>
            this.callbacks.onInsertAtCursor(msg.content)
          );
          this.addActionButton(actions, "rotate-ccw", "Retry", () => this.callbacks.onRegenerate(idx));
          this.addActionButton(actions, "trash-2", "Delete", () => this.callbacks.onDelete(idx));
        }
      }

      this.listEl.insertBefore(row, this.liveToolsWrapEl!);
    });

    this.scrollToBottom();
  }

  startTurn(status = "Thinking..."): void {
    this.activeToolCards.clear();
    this.liveToolsWrapEl?.empty();
    this.liveToolsWrapEl?.hide();
    this.pendingStreamText = "";
    this.streamingBubbleEl.empty();
    this.streamingBubbleEl.hide();
    this.thinkingTextEl.setText(status);
    this.thinkingEl.show();
    this.streamingRowEl.show();
    this.scrollToBottom();
  }

  setStatus(status: string): void {
    this.thinkingTextEl.setText(status);
  }

  appendStreamText(fullText: string): void {
    this.pendingStreamText = fullText;
    this.thinkingEl.hide();
    this.streamingBubbleEl.show();

    if (this.streamTimer === null) {
      this.streamTimer = window.setTimeout(() => {
        this.streamTimer = null;
        this.streamingBubbleEl.setText(this.pendingStreamText);
        this.scrollToBottom();
      }, 65);
    }
  }

  addLiveToolCall(toolCall: ToolCall): void {
    if (!this.liveToolsWrapEl) return;
    this.liveToolsWrapEl.show();
    const refs = this.buildToolLine(this.liveToolsWrapEl, toolCall.name, toolCall.arguments, "running");
    this.activeToolCards.set(toolCall.id, refs);
    this.scrollToBottom();
  }

  updateLiveToolResult(toolCallId: string, result: string, isError: boolean): void {
    const refs = this.activeToolCards.get(toolCallId);
    if (!refs) return;
    refs.dotEl.removeClass("is-running");
    if (isError) {
      refs.el.addClass("is-failed");
    }
    refs.bodyEl.createEl("pre", { text: result.slice(0, 1200) });
    this.scrollToBottom();
  }

  promptApproval(toolCall: ToolCall): Promise<boolean> {
    return new Promise((resolve) => {
      this.approvalHostEl.empty();
      this.approvalHostEl.show();

      const card = this.approvalHostEl.createDiv({ cls: "pilot-approval-card" });
      const title = card.createDiv({ cls: "pilot-approval-title" });
      title.createSpan({ text: "Allow " });
      title.createEl("strong", { text: toolCall.name });
      title.createSpan({ text: "?" });

      card.createEl("pre", {
        cls: "pilot-approval-args",
        text: JSON.stringify(toolCall.arguments, null, 2)
      });

      const btns = card.createDiv({ cls: "pilot-approval-btns" });
      const rejectBtn = btns.createEl("button", { cls: "pilot-btn-secondary", text: "Reject" });
      const approveBtn = btns.createEl("button", { cls: "mod-cta", text: "Approve" });

      const finish = (decision: boolean) => {
        this.approvalHostEl.empty();
        this.approvalHostEl.hide();
        resolve(decision);
      };

      rejectBtn.addEventListener("click", () => finish(false));
      approveBtn.addEventListener("click", () => finish(true));
      this.scrollToBottom();
    });
  }

  endTurn(): void {
    if (this.streamTimer !== null) {
      window.clearTimeout(this.streamTimer);
      this.streamTimer = null;
    }
    this.liveToolsWrapEl?.empty();
    this.liveToolsWrapEl?.hide();
    this.streamingBubbleEl.empty();
    this.streamingBubbleEl.hide();
    this.streamingRowEl.hide();
  }

  private buildToolLine(
    parent: HTMLElement,
    name: string,
    args: Record<string, unknown>,
    status: "running" | "done" | "error",
    result?: string
  ): { el: HTMLElement; dotEl: HTMLElement; bodyEl: HTMLElement } {
    const info = formatToolActivity(name, args);
    const details = parent.createEl("details", {
      cls: `pilot-tool-line is-${info.category} ${status === "error" ? "is-failed" : ""}`
    });
    const summary = details.createEl("summary", { cls: "pilot-tool-line-summary" });
    const dotEl = summary.createSpan({
      cls: `pilot-tool-dot ${status === "running" ? "is-running" : ""}`
    });
    summary.createSpan({ cls: "pilot-tool-line-text", text: info.label });

    const bodyEl = details.createDiv({ cls: "pilot-tool-body" });
    bodyEl.createEl("pre", { text: JSON.stringify(args, null, 2) });
    if (result) {
      bodyEl.createEl("pre", { text: result.slice(0, 1200) });
    }

    return { el: details, dotEl, bodyEl };
  }

  private addActionButton(parent: HTMLElement, iconName: string, title: string, onClick: () => void): void {
    const btn = parent.createEl("button", {
      cls: "pilot-action-btn",
      attr: { type: "button", "aria-label": title, title }
    });
    setIcon(btn, iconName);
    btn.addEventListener("click", onClick);
  }

  private scrollToBottom(): void {
    this.listEl.scrollTop = this.listEl.scrollHeight;
  }
}
